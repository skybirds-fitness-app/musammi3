// musammi3 on-device integration — wires MusammiEngine into the live page UI.
// Loaded after the page's own scripts; reuses their globals (state, setTok, beep,
// finishRec, toggleStreaming, ...). Engine choice persists in localStorage; the
// server engine stays as the fallback.
(function () {
  'use strict';
  if (!window.MusammiEngine || !window.MusammiAlign) return;
  var $ = function (id) { return document.getElementById(id); };
  var ENGINE_KEY = 'musammi-engine';
  var engine = 'device';
  try { engine = localStorage.getItem(ENGINE_KEY) || 'device'; } catch (e) {}

  var dev = null; // {st, ctx, src, proc}
  var hq = [];
  var QUERY = location.search + location.hash;
  var TEST = /[?#&]test=1/.test(QUERY);
  var STUB = /[?#&]stub=1/.test(QUERY);
  var stubHook = STUB ? function (s) { return s.replace(/احد|حد/, 'اثنين'); } : null;

  // ---------- UI: engine toggle + download progress ----------
  var ui = document.createElement('div');
  ui.innerHTML =
    '<div class="seg" id="engineSeg" style="margin:10px 0">' +
      '<button data-e="device">على جهازي — سريع وبلا إنترنت</button>' +
      '<button data-e="server">الخادم</button>' +
    '</div>' +
    '<div class="note" style="text-align:center;opacity:.55;font-size:12px;margin-top:6px">إصدار ١٣</div>' +
    '<div id="dlWrap" class="hidden" style="margin:8px 0">' +
      '<div class="note" id="dlTxt">جاري تحميل نموذج التعرف على جهازك (أول مرة فقط)...</div>' +
      '<div style="background:var(--card2);border:1px solid var(--line);border-radius:999px;height:12px;overflow:hidden">' +
        '<div id="dlBar" style="background:var(--gold);height:100%;width:0%;transition:width .2s"></div>' +
      '</div>' +
    '</div>';
  var micNote = $('micNote');
  micNote.parentNode.insertBefore(ui, micNote.nextSibling);
  var noteDevice = 'الكلمات متخفية وتظهر أول بأول وأنت بتقرأ. التعرف بيتم على جهازك بنموذج ذكاء اصطناعي متدرب على القرآن — صوتك لا يغادر موبايلك ولا يُحفظ، ويشتغل حتى لو النت قطع بعد أول تحميل. الكلمة الصح بتظهر والغلط بتتحمر في ثانية من نطقها.';
  var noteServer = micNote.textContent;

  function updateEngineUI() {
    document.querySelectorAll('#engineSeg button').forEach(function (b) {
      b.classList.toggle('on', b.dataset.e === engine);
    });
    micNote.textContent = engine === 'device' ? noteDevice : noteServer;
    $('rttLine').textContent = '';
  }
  document.querySelectorAll('#engineSeg button').forEach(function (b) {
    b.onclick = function () {
      engine = b.dataset.e;
      try { localStorage.setItem(ENGINE_KEY, engine); } catch (e) {}
      updateEngineUI();
    };
  });
  updateEngineUI();

  function dlProgress(l, t, cached) {
    var w = $('dlWrap');
    if (cached) { w.classList.add('hidden'); return; }
    w.classList.remove('hidden');
    var pct = Math.min(100, Math.round(l / t * 100));
    $('dlBar').style.width = pct + '%';
    $('dlTxt').textContent = 'جاري تحميل نموذج التعرف على جهازك (أول مرة فقط): ' + pct + '٪ — ' + (l / 1048576).toFixed(0) + ' / ' + (t / 1048576).toFixed(0) + ' ميجا';
  }

  // ---------- shared event application ----------
  function heardPush(t) {
    if (!t) return;
    hq.push(t);
    hq = hq.slice(-8);
    $('heardLive').textContent = (state.isQuran ? 'سمعت: ' : 'نتيجة المطابقة: ') + hq.join(' ');
    window.__lastHeard = $('heardLive').textContent;
  }
  function applyEvents(evs) {
    var last = -1;
    evs.forEach(function (e) {
      if (e.type === 'punct') {
        // Punctuation is visible but is not a spoken word or a scoring error.
        state.tokens[e.index].state = 'punct';
        var el = $('w' + e.index);
        if (el) el.className = 'w rev';
      } else if (e.type === 'rev') {
        setTok(e.index, 'rev');
        heardPush(state.tokens[e.index].w.replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, ''));
        last = e.index;
      } else {
        setTok(e.index, 'wrong', e.heard || '');
        heardPush(e.heard);
        if (state.tokens[e.index].state !== 'hint') beep();
        last = e.index;
      }
    });
    if (last >= 0) {
      var el = $('w' + last);
      if (el) { var r = el.getBoundingClientRect(); if (r.top < 60 || r.bottom > innerHeight - 60) el.scrollIntoView({ block: 'center' }); }
    }
    var st = MusammiEngine.state();
    if (st) $('recStatus').innerHTML = 'جاري الاستماع... وصلت للكلمة <b>' + toAr(st.ptr) + '</b> من <b>' + toAr(state.tokens.length) + '</b>';
  }

  // ---------- device-mode recitation ----------
  var starting = false;
  var recovery = document.createElement('div');
  recovery.className = 'hidden';
  recovery.innerHTML = '<button type="button" class="btn ghost" id="retryCurrent">كمّل من الكلمة الحالية</button>' +
    '<details id="decodeDetails" class="note" style="margin-top:8px;text-align:start"><summary>عرض مخرجات النموذج على الجهاز</summary>' +
    '<p id="decodeTail" dir="auto" style="overflow-wrap:anywhere"></p></details>';
  $('rttLine').after(recovery);
  $('retryCurrent').onclick = function () {
    if (!dev || state.isQuran || !MusammiEngine.retryCurrent()) return;
    dev.carry = new Float32Array(0);
    lastLevelAt = lastSpeechAt = lastAdvanceAt = Date.now();
    rawText = captureHint = '';
    recovery.classList.add('hidden');
    $('decodeDetails').open = false;
    $('decodeTail').textContent = '';
    var word = $('w' + MusammiEngine.state().ptr);
    if (word) word.scrollIntoView({ block: 'center' });
    $('rttLine').textContent = 'أعد من الكلمة ' + toAr(MusammiEngine.state().ptr + 1) + '. لو محتاج تفتكرها، دوس عليها.';
  };
  var lastLevelAt = 0, lastSpeechAt = 0, lastAdvanceAt = 0, rawText = '', captureHint = '';
  function noteCapture() {
    if (!dev || state.isQuran) return;
    var now = Date.now(), delta = now - lastLevelAt, hint = '';
    if (dev.st.getAudioTracks().some(function (t) { return t.muted || t.readyState !== 'live'; }) || delta > 6000) {
      hint = 'إشارة المايك ضعيفة أو توقفت. لو بتقرأ، قرّب من المايك أو أنهِ التسميع وابدأ تاني.';
    } else if (now - lastSpeechAt > 7000) {
      hint = 'فيه صوت، لكن النموذج ما قدرش يميّز كلام جديد. جرّب تقرأ بوضوح أكتر.';
    } else if (now - lastAdvanceAt > 6000 && now - lastSpeechAt < 3500 && MusammiEngine.state().ptr < state.tokens.length) {
      hint = 'النموذج سامع كلام، لكن ما قدرش يطابقه بالنص. اضغط «كمّل من الكلمة الحالية» وأعد من الكلمة اللي وقف عندها التسميع.';
    }
    var stalled = !!hint && MusammiEngine.state().ptr < state.tokens.length;
    recovery.classList.toggle('hidden', !stalled);
    $('decodeDetails').classList.toggle('hidden', !rawText);
    $('decodeTail').textContent = stalled && rawText ? (rawText.length > 90 ? '…' : '') + rawText.slice(-90) : '';
    if (hint !== captureHint) {
      captureHint = hint;
      $('rttLine').textContent = hint || 'المعالجة على جهازك، لا يحتاج إنترنت';
    }
  }
  function startDevice() {
    if (starting) return;
    starting = true;
    state.tokens.forEach(function (t) { t.state = 'hid'; t.heard = ''; t.counted = false; });
    state.ptr = 0; state.tptr = 0; hq = [];
    $('heardLive').textContent = '';
    applyMode('hide');
    document.querySelectorAll('#hideSeg button').forEach(function (x) { x.classList.toggle('on', x.dataset.m === 'hide'); });

    var btn = $('recBtn');
    btn.disabled = true;
    MusammiEngine.load({ onProgress: dlProgress }).then(function () {
      $('dlWrap').classList.add('hidden');
      btn.disabled = false;
      MusammiEngine.start(state.tokens.map(function (t) { return t.w; }), { skeletonHook: stubHook, custom: !state.isQuran });
      return navigator.mediaDevices.getUserMedia({ audio: true });
    }).then(function (st) {
      starting = false;
      var AC = window.AudioContext || window.webkitAudioContext;
      var ctx = new AC();
      var srcN = ctx.createMediaStreamSource(st);
      var proc = ctx.createScriptProcessor(4096, 1, 1);
      dev = { st: st, ctx: ctx, src: srcN, proc: proc, rate: ctx.sampleRate, carry: new Float32Array(0) };
      lastLevelAt = lastSpeechAt = lastAdvanceAt = Date.now(); rawText = captureHint = '';
      if (!state.isQuran) dev.monitor = setInterval(noteCapture, 1000);
      proc.onaudioprocess = function (e) {
        if (!dev) return;
        var d = e.inputBuffer.getChannelData(0);
        if (!state.isQuran) {
          for (var j = 0; j < d.length; j += 16) if (Math.abs(d[j]) > 0.004) { lastLevelAt = Date.now(); break; }
        }
        // resample ctx rate -> 16k (linear) into Float32
        var target = Math.round(d.length * 16000 / dev.rate);
        var out = new Float32Array(target);
        for (var i = 0; i < target; i++) {
          var pos = i * dev.rate / 16000, idx = Math.floor(pos), fr = pos - idx;
          var a = d[Math.min(idx, d.length - 1)] || 0, b = d[Math.min(idx + 1, d.length - 1)] || 0;
          out[i] = a + (b - a) * fr;
        }
        // join with carry, feed in 100ms (1600-sample) chunks
        var joined = new Float32Array(dev.carry.length + out.length);
        joined.set(dev.carry, 0); joined.set(out, dev.carry.length);
        var off = 0;
        while (off + 1600 <= joined.length) {
          var r = MusammiEngine.feed(joined.subarray(off, off + 1600));
          applyEvents(r.events);
          if (!state.isQuran) {
            var raw = MusammiEngine.text();
            if (raw !== rawText) { rawText = raw; lastSpeechAt = Date.now(); }
            if (r.events.some(function (ev) { return ev.type === 'rev'; })) lastAdvanceAt = Date.now();
          }
          off += 1600;
        }
        dev.carry = joined.subarray(off);
      };
      srcN.connect(proc); proc.connect(ctx.destination);
      if (ctx.state === 'suspended') ctx.resume();
      btn.textContent = 'إنهاء التسميع'; btn.classList.add('rec');
      $('recStatus').innerHTML = 'جاري الاستماع على جهازك... اقرأ من حفظك، الكلمات هتظهر خلال ثانية من نطقها';
      $('rttLine').textContent = 'المعالجة على جهازك — لا يحتاج إنترنت';
    }).catch(function (err) {
      starting = false;
      btn.disabled = false;
      $('dlWrap').classList.add('hidden');
      if (err && err.name === 'NotAllowedError') showErr('الميكروفون محتاج إذن. اسمح بالوصول للمايك وحاول تاني.');
      else showErr('نموذج الجهاز ما اتحملش. جرب محرك الخادم أو حاول تاني.');
    });
  }

  function stopDevice() {
    if (!dev) return;
    var d = dev; dev = null;
    if (d.monitor) clearInterval(d.monitor);
    recovery.classList.add('hidden');
    $('decodeDetails').open = false;
    $('decodeTail').textContent = '';
    if (captureHint) $('rttLine').textContent = '';
    captureHint = '';
    try { d.proc.disconnect(); } catch (e) {}
    try { d.src.disconnect(); } catch (e) {}
    d.st.getTracks().forEach(function (t) { t.stop(); });
    var fin = MusammiEngine.finish();
    applyEvents(fin.events);
    try { d.ctx.close(); } catch (e) {}
    $('recBtn').textContent = 'ابدأ التسميع'; $('recBtn').classList.remove('rec');
    finishRec('record');
  }

  function toggleDevice() { if (dev) stopDevice(); else startDevice(); }

  // route the record buttons by engine choice
  $('recBtn').onclick = function () { if (engine === 'device') toggleDevice(); else toggleStreaming(); };
  $('rec2Btn').onclick = $('recBtn').onclick;

  // stop device recitation when the text changes / page resets
  var _stopRec = window.stopRec;
  window.stopRec = function () { if (dev) stopDevice(); if (_stopRec) _stopRec(); };

  // ---------- test protocol rig (?test=1, &stub=1) ----------
  function runTest() {
    var demoAy = [
      { number: 6222, numberInSurah: 1, text: 'بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ قُلْ هُوَ ٱللَّهُ أَحَدٌ' },
      { number: 6223, numberInSurah: 2, text: 'ٱللَّهُ ٱلصَّمَدُ' },
      { number: 6224, numberInSurah: 3, text: 'لَمْ يَلِدْ وَلَمْ يُولَدْ' },
      { number: 6225, numberInSurah: 4, text: 'وَلَمْ يَكُن لَّهُۥ كُفُوًا أَحَدٌۢ' }
    ];
    loadData(demoAy, 'سُورَةُ الإِخۡلَاصِ (١ - ٤)', true);
    applyMode('hide');
    var t0 = performance.now();
    MusammiEngine.load({ onProgress: dlProgress }).then(function () {
      $('dlWrap').classList.add('hidden');
      var loadS = (performance.now() - t0) / 1000;
      MusammiEngine.start(state.tokens.map(function (t) { return t.w; }), { skeletonHook: stubHook });
      return fetch((window.MUSAMMI_ONDEVICE_BASE ? window.MUSAMMI_ONDEVICE_BASE.replace(/\/?$/, '/') + '../' : '../') + 'test-audio.wav').then(function (r) { return r.arrayBuffer(); }).then(function (wb) {
        var ac = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
        return ac.decodeAudioData(wb);
      }).then(function (abuf) {
        var samples = abuf.getChannelData(0);
        var tCross = [], lags = [], reveals = 0, wrongs = [];
        var feedStart = performance.now();
        var i = 0;
        function step() {
          var chunk = samples.subarray(i, Math.min(i + 1600, samples.length));
          var r = MusammiEngine.feed(chunk);
          i += 1600;
          var now = performance.now();
          for (var k = (r.streamLen - 30 < 0 ? 0 : r.streamLen - 30); k <= r.streamLen; k++) if (!tCross[k]) tCross[k] = now;
          r.events.forEach(function (e) {
            var lag = now - (tCross[e.end] || now);
            lags.push(Math.round(lag));
            if (e.type === 'rev') reveals++;
            else wrongs.push({ index: e.index, heard: e.heard });
          });
          applyEvents(r.events);
          if (i < samples.length) { setTimeout(step, 100); }
          else {
            var fr = MusammiEngine.finish();
            var now2 = performance.now();
            fr.events.forEach(function (e) {
              var lag = now2 - (tCross[e.end] || now2);
              lags.push(Math.round(lag));
              if (e.type === 'rev') reveals++;
              else wrongs.push({ index: e.index, heard: e.heard });
            });
            applyEvents(fr.events);
            finishRec('record');
            var ls = lags.slice().sort(function (a, b) { return a - b; });
            window.__testResults = {
              stub: STUB,
              modelLoadS: +loadS.toFixed(1),
              audioS: +(samples.length / 16000).toFixed(1),
              revealed: reveals,
              wrong: wrongs,
              totalWords: state.tokens.length,
              lagMs: { p50: ls[Math.floor(ls.length * 0.5)], p90: ls[Math.floor(ls.length * 0.9)], max: ls[ls.length - 1] },
              heardLine: window.__lastHeard || '',
              done: true
            };
          }
        }
        step();
      });
    }).catch(function (e) {
      window.__testResults = { error: String(e && e.message || e), done: true };
    });
  }
  if (TEST) {
    if (document.readyState === 'complete' || document.readyState === 'interactive') setTimeout(runTest, 400);
    else window.addEventListener('DOMContentLoaded', function () { setTimeout(runTest, 400); });
  }
})();
