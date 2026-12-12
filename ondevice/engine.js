// MusammiEngine — on-device streaming Quran ASR for the musammi3 page.
// Loads the sherpa-onnx WASM runtime + zipformer_p_arabic_v3 model (72.7MB, cached in
// IndexedDB after first download), feeds 16kHz mono audio, and aligns the recognized
// char stream onto the loaded words via MusammiAlign. No DOM here; the page owns UI.
window.MusammiEngine = (function () {
  'use strict';

  var BASE = window.MUSAMMI_ONDEVICE_BASE || '';
  if (BASE && BASE.charAt(BASE.length - 1) !== '/') BASE += '/';
  var MODEL_FILE = BASE + 'zipformer_p_arabic_v3.int8.onnx';
  var TOKENS_FILE = BASE + 'quran_tokens.txt';
  var WASM_MAIN = BASE + 'sherpa-onnx-wasm-main-asr.js';
  var MODEL_SIZE = 72705392;
  var DB_NAME = 'musammi-ondevice';
  var STORE = 'files';

  var rec = null, stream = null, aligner = null;
  var lastText = '', fedSamples = 0;

  // ---- IndexedDB cache ----
  function openDB() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = function (e) { resolve(e.target.result); };
      req.onerror = function (e) { reject(e.target.error); };
    });
  }
  function idbGet(key) {
    return openDB().then(function (db) {
      return new Promise(function (resolve) {
        var rq = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
        rq.onsuccess = function () { resolve(rq.result || null); };
        rq.onerror = function () { resolve(null); };
      });
    }).catch(function () { return null; });
  }
  function idbPut(key, buf) {
    return openDB().then(function (db) {
      db.transaction(STORE, 'readwrite').objectStore(STORE).put(buf, key);
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
    }).catch(function () {});
  }

  function isCached() {
    return idbGet(MODEL_FILE).then(function (b) { return !!(b && b.byteLength > MODEL_SIZE * 0.9); });
  }

  // ---- WASM runtime ----
  function loadWasm() {
    if (window.__mwWasmReady) return Promise.resolve();
    if (window.__mwWasmLoading) return window.__mwWasmLoading;
    window.Module = window.Module || {};
    Module.locateFile = function (p) { return BASE + p; }; // wasm asset URL honors BASE
    Module.printErr = function (t) { console.error('[wasm]', t); };
    window.__mwWasmLoading = new Promise(function (resolve, reject) {
      Module.onRuntimeInitialized = function () { window.__mwWasmReady = true; resolve(); };
      Module.onAbort = function (w) { reject(new Error('wasm aborted: ' + w)); };
      var s = document.createElement('script');
      s.src = WASM_MAIN;
      s.onerror = function () { reject(new Error('failed to load ' + WASM_MAIN)); };
      document.head.appendChild(s);
    });
    return window.__mwWasmLoading;
  }

  function writeVFS(path, bytes) {
    if (Module.FS && Module.FS.writeFile) { Module.FS.writeFile(path, bytes); return; }
    if (Module.FS_createDataFile) { Module.FS_createDataFile('/', path.replace(/^\//, ''), bytes, true, true, true); return; }
    if (typeof FS_createDataFile === 'function') { FS_createDataFile('/', path.replace(/^\//, ''), bytes, true, true, true); return; }
    throw new Error('no VFS write API');
  }

  // ---- model fetch with progress ----
  function fetchWithProgress(url, total, onProgress) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.responseType = 'arraybuffer';
      xhr.onprogress = function (e) { if (onProgress) onProgress(e.loaded, e.total || total); };
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300 && xhr.response.byteLength > 1000000) resolve(xhr.response);
        else reject(new Error('HTTP ' + xhr.status));
      };
      xhr.onerror = function () { reject(new Error('network error')); };
      xhr.send();
    });
  }

  // load({onProgress(loaded,total,cached)}) -> Promise<true> ; throws on failure
  function load(opts) {
    opts = opts || {};
    if (rec) return Promise.resolve(true);
    var onProgress = opts.onProgress || null;
    return loadWasm().then(function () {
      var tokP = fetch(TOKENS_FILE).then(function (r) {
        if (!r.ok) throw new Error('tokens HTTP ' + r.status);
        return r.arrayBuffer();
      });
      var modelP = idbGet(MODEL_FILE).then(function (cached) {
        if (cached && cached.byteLength > MODEL_SIZE * 0.9) {
          if (onProgress) onProgress(cached.byteLength, cached.byteLength, true);
          return cached;
        }
        return fetchWithProgress(MODEL_FILE, MODEL_SIZE, onProgress).then(function (buf) {
          idbPut(MODEL_FILE, buf);
          return buf;
        });
      });
      return Promise.all([tokP, modelP]);
    }).then(function (parts) {
      var mName = MODEL_FILE.split('/').pop(), tName = TOKENS_FILE.split('/').pop();
      writeVFS('/' + tName, new Uint8Array(parts[0]));
      writeVFS('/' + mName, new Uint8Array(parts[1]));
      Module.modelPath = '/' + mName;
      Module.tokensPath = '/' + tName;
      rec = createOnlineRecognizer(Module);
      if (!rec || !rec.handle) throw new Error('recognizer creation failed');
      // free the 72MB VFS copy; weights are in the C++ heap now
      try { if (Module.FS && Module.FS.unlink) Module.FS.unlink('/' + MODEL_FILE.split('/').pop()); } catch (e) {}
      return true;
    });
  }

  // ---- recognition session ----
  function prime() {
    stream.acceptWaveform(16000, new Float32Array(4800)); // 300ms silence
    var g = 0;
    while (rec.isReady(stream) && g++ < 200) rec.decode(stream);
  }

  // start(words, {skeletonHook}) — words: raw display words of the loaded text
  function start(words, opts) {
    if (!rec) throw new Error('engine not loaded');
    aligner = MusammiAlign.create(words, opts || {});
    if (stream) stream.free();
    stream = rec.createStream();
    lastText = '';
    fedSamples = 0;
    prime();
  }

  function poll(isFinal) {
    var t = rec.getResult(stream).text || '';
    var r = aligner.update(t, !!isFinal);
    lastText = t;
    return r;
  }

  // feed(Float32Array @16kHz mono) -> alignment events since last feed
  function feed(chunk) {
    if (!stream || !chunk || !chunk.length) return { events: [] };
    stream.acceptWaveform(16000, chunk);
    fedSamples += chunk.length;
    var g = 0;
    while (rec.isReady(stream) && g++ < 200) rec.decode(stream);
    return poll(false);
  }

  // finish(): trailing silence + flush, final alignment pass
  function finish() {
    if (!stream) return { events: [] };
    stream.acceptWaveform(16000, new Float32Array(8000)); // 500ms trailing
    var g = 0;
    while (rec.isReady(stream) && g++ < 400) rec.decode(stream);
    stream.inputFinished();
    g = 0;
    while (rec.isReady(stream) && g++ < 400) rec.decode(stream);
    return poll(true);
  }

  function reset() {
    if (rec && stream) { rec.reset(stream); prime(); }
    if (aligner) aligner = MusammiAlign.create(alignerWords(), alignerOpts());
    lastText = '';
    fedSamples = 0;
  }
  var _words = [], _opts = {};
  function alignerWords() { return _words; }
  function alignerOpts() { return _opts; }

  return {
    load: load,
    isCached: isCached,
    isLoaded: function () { return !!rec; },
    start: function (words, opts) { _words = words; _opts = opts || {}; start(words, opts); },
    feed: feed,
    finish: finish,
    reset: reset,
    retryCurrent: function () {
      if (!stream || !aligner || !_opts.custom) return false;
      var ptr = aligner.state().ptr;
      if (ptr >= _words.length) return false;
      start(_words, Object.assign({}, _opts, { startAt: ptr }));
      return true;
    },
    text: function () { return lastText; },
    fedSeconds: function () { return fedSamples / 16000; },
    state: function () { return aligner ? aligner.state() : null; }
  };
})();
