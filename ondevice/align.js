// MusammiAlign — streaming monotonic alignment of a no-space Arabic ASR char stream
// onto the words of the loaded text. Pure logic, no DOM. Works in browser (window.MusammiAlign)
// and node (module.exports) so the logic is unit-testable outside the browser.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MusammiAlign = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Same normalization as the live site (index.html norm()).
  function norm(s) {
    return s.replace(/[ً-ٰٟۖ-ۭـ]/g, '')
      .replace(/[أإآٱ]/g, 'ا').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
      .replace(/ء/g, '').replace(/ة/g, 'ه').replace(/ى/g, 'ي')
      .replace(/[^ء-ي ]/g, ' ').replace(/\s+/g, ' ').trim();
  }
  // Stream variant: no spaces in the CTC output, so drop any that normalization introduced.
  function normStream(s) { return norm(s).replace(/ /g, ''); }

  // The model transcribes phonetically: shadda comes out as doubled letters, wasla is
  // dropped, madd alefs are inserted. Collapsing consecutive duplicate letters on BOTH
  // sides makes the written text and the phonetic stream meet.
  function collapse(s) { return s.replace(/(.)\1+/g, '$1'); }
  function stripAl(s) { return s.slice(0, 2) === 'ال' && s.length > 3 ? s.slice(2) : s; }
  // The model systematically drops/inserts madd/hamza-carrier alefs (احد -> حد, الله -> لاه).
  // Alef-insensitive equality absorbs exactly that class without widening anything else.
  function dropA(s) { return s.replace(/\u0627/g, ''); }
  function matchStr(w, cand) { return sim(w, cand) || (dropA(w) === dropA(cand) && w !== cand); }

  function lev(a, b) {
    if (Math.abs(a.length - b.length) > 2) return 9;
    var m = a.length, n = b.length, i, j, d = [];
    for (i = 0; i <= m; i++) d[i] = [i];
    for (j = 0; j <= n; j++) d[0][j] = j;
    for (i = 1; i <= m; i++) for (j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i-1][j] + 1, d[i][j-1] + 1, d[i-1][j-1] + (a.charAt(i-1) === b.charAt(j-1) ? 0 : 1));
    return d[m][n];
  }

  // Same fuzzy match as the live site.
  function sim(a, b) {
    if (a === b) return true;
    if (a.length >= 3 && b.length >= 3) {
      if (a.slice(0, 2) === 'ال' && a.slice(2) === b) return true;
      if (b.slice(0, 2) === 'ال' && b.slice(2) === a) return true;
    }
    var d = lev(a, b), min = Math.min(a.length, b.length);
    if (d === 1) return min >= 3 || (min === 2 && (a.indexOf(b) === 0 || b.indexOf(a) === 0));
    if (d === 2) return min >= 7 || (min >= 4 && a.length !== b.length);
    return false;
  }

  // words: array of raw display words (with tashkeel). opts:
  //   margin: chars held back from the live tail before matching (tail instability). default 3
  //   lookahead: how many words ahead a match may skip (skipped words go red). default 2
  //   skeletonHook(skeleton): test hook, transforms the normalized stream before matching.
  function create(words, opts) {
    opts = opts || {};
    var MARGIN = opts.margin != null ? opts.margin : 3;
    var LOOKAHEAD = opts.lookahead != null ? opts.lookahead : 2;
    var hook = opts.skeletonHook || null;
    var custom = opts.custom === true;

    // Each word gets up to two target forms: collapsed skeleton, and its ال-stripped
    // variant (wasla/article is often silent in connected recitation).
    var nw = words.map(function (w) {
      var f = collapse(norm(w)), s = stripAl(f);
      return s !== f ? [f, s] : [f];
    });
    var punctuation = custom ? words.map(function (w) { return /^[\p{P}\p{S}]+$/u.test(w); }) : [];
    var consumed = 0, ptr = Math.max(0, Math.min(nw.length, opts.startAt | 0));
    var lastS = '', samePolls = 0;

    function matchWord(forms, S, pFrom, pTo, stable, tailOpen) {
      var best = null, p, l, fi;
      for (fi = 0; fi < forms.length; fi++) {
        var w = forms[fi], L = w.length;
        for (p = pFrom; p <= pTo; p++) {
          if (p < 0) continue;
          for (l = Math.max(1, L - 2); l <= L + 2; l++) {
            if (p + l > stable) break;
            var cand = S.substr(p, l);
            if (matchStr(w, cand)) {
              var d = Math.min(lev(w, cand), 1);
              // A fuzzy match that ends exactly at the live tail may just be an
              // incomplete word; require 1 char of headroom unless the tail is settled.
              if (d > 0 && tailOpen && p + l >= stable) continue;
              if (!best || d < best.d || (d === best.d && p < best.p)) best = { p: p, l: l, d: d };
            }
          }
        }
      }
      return best;
    }

    // Prose may contain omitted/rephrased words and print-only separators. If normal
    // matching stalls, require two neighboring, exact phonetic anchors before
    // resuming. Keep the search local and do not mark uncertain words correct.
    function proseAnchor(S, stable) {
      for (var j = ptr + 1; j <= Math.min(ptr + 8, nw.length - 2); j++) {
        if (!nw[j][0]) continue;
        var next = j + 1;
        while (next < nw.length && punctuation[next]) next++;
        if (next >= nw.length) break;
        for (var p = Math.max(0, consumed - 2); p <= Math.min(consumed + 36, stable - 6); p++) {
          for (var a = 0; a < nw[j].length; a++) {
            var first = dropA(nw[j][a]);
            if (first.length < 2) continue;
            for (var b = 0; b < nw[next].length; b++) {
              var second = dropA(nw[next][b]);
              if (second.length < 2 || first.length + second.length < 6) continue;
              for (var m = first.length; m <= first.length + 3 && p + m <= stable; m++) {
                if (dropA(S.slice(p, p + m)) !== first) continue;
                for (var n = second.length; n <= second.length + 3 && p + m + n <= stable; n++) {
                  if (dropA(S.slice(p + m, p + m + n)) === second) return { index: j, p: p, l: m };
                }
              }
            }
          }
        }
      }
      return null;
    }

    // Custom prose: the reader backed up and is repeating an earlier passage
    // (re-reading from memory after a stumble). Absorb the repeated region without
    // events so the forward continuation matches cleanly instead of condemning
    // words the reader actually said. Returns the stream offset through the end
    // of the repeated region, or 0 when there is no rewind.
    function nextWord(j) { j++; while (j < nw.length && punctuation[j]) j++; return j; }
    function exactAt(form, S, p, bound) {
      var f = dropA(form);
      if (f.length < 2) return 0;
      for (var m = form.length; m <= form.length + 3; m++) {
        if (p + m > bound) break;
        if (dropA(S.slice(p, p + m)) === f) return m;
      }
      return 0;
    }
    function exactWord(j, S, pFrom, pTo, bound) {
      for (var p = Math.max(0, pFrom); p <= Math.min(pTo, bound - 2); p++)
        for (var a = 0; a < nw[j].length; a++) {
          var m = exactAt(nw[j][a], S, p, bound);
          if (m) return { p: p, l: m };
        }
      return null;
    }
    function rewindAbsorb(S, stable, tailOpen) {
      var lo = Math.max(0, ptr - 12);
      for (var j0 = ptr - 1; j0 >= lo; j0--) {
        if (punctuation[j0] || !nw[j0][0]) continue;
        var j1 = nextWord(j0);
        // try every position of the first word: its tail may coincide with the
        // end of the last consumed word while the real repeat sits later
        for (var p0 = Math.max(0, consumed - 2); p0 <= Math.min(consumed + 14, stable - 2); p0++) {
          var m0 = 0;
          for (var a = 0; a < nw[j0].length && !m0; a++) m0 = exactAt(nw[j0][a], S, p0, stable);
          if (!m0) continue;
          var pos = p0 + m0, matched = 1;
          if (j1 < ptr) {
            var second = exactWord(j1, S, pos, pos + 3, S.length);
            if (second && dropA(nw[j0][0]).length + dropA(nw[j1][0]).length >= 6) {
              // confirmed rewind: greedily swallow the repeated earlier words
              pos = second.p + second.l; matched = 2;
              var j = j1, guard2 = 0;
              while (guard2++ < 60) {
                var jn = nextWord(j);
                if (jn >= ptr) break;
                var mm = matchWord(nw[jn], S, pos - 1, pos + 4, stable, tailOpen);
                if (!mm || mm.p + mm.l > stable) break;
                pos = mm.p + mm.l; j = jn;
              }
            }
          }
          if (matched < 2) {
            // a single leftover earlier word: absorb it only when the current
            // word follows it, so genuine misreads still flag red
            var cur = ptr < nw.length && matchWord(nw[ptr], S, pos, pos + 4, stable, tailOpen);
            if (!cur || cur.p + cur.l > stable) continue;
          }
          if (pos > consumed) return pos;
        }
      }
      return 0;
    }

    // A repeat may still be arriving: an earlier word matched exactly near the
    // pointer and either reaches the unstable tail or is followed by a partial
    // rendering of the next earlier word. While that holds, condemnation waits -
    // flagging red during a reader's backtrack pause is exactly the failure this
    // guards against. Checked on live polls only; isFinal always decides.
    function rewindPending(S, stable) {
      var lo = Math.max(0, ptr - 12);
      for (var j0 = ptr - 1; j0 >= lo; j0--) {
        if (punctuation[j0] || !nw[j0][0]) continue;
        for (var p = Math.max(0, consumed - 2); p <= Math.min(consumed + 14, S.length - 2); p++) {
          var m = 0;
          for (var a = 0; a < nw[j0].length && !m; a++) m = exactAt(nw[j0][a], S, p, S.length);
          if (!m) continue;
          var end = p + m;
          if (end >= stable) return true;
          var j1 = nextWord(j0);
          if (j1 < ptr && end < S.length) {
            var tail = dropA(S.slice(end));
            for (var b = 0; b < nw[j1].length; b++) {
              var f = dropA(nw[j1][b]);
              if (tail.length >= 1 && tail.length < f.length && f.indexOf(tail) === 0) return true;
            }
          }
        }
      }
      return false;
    }

    // Returns {events:[{type:'rev'|'wrong',index,heard?}], ptr, consumed, streamLen, stable}
    function update(rawText, isFinal) {
      // The ASR alphabet emits miniature ya/waw for long /i:/ and /u:/. Keep
      // the original normalization for Quran mode.
      var S = collapse(normStream(custom ? rawText.replace(/ۦ/g, 'ي').replace(/ۥ/g, 'و') : rawText));
      if (hook) S = hook(S);
      if (S === lastS) samePolls++; else { samePolls = 0; lastS = S; }
      // Tail promotes to fully stable when the text stops changing (natural pause / end).
      var stable = (isFinal || samePolls >= 2) ? S.length : Math.max(0, S.length - MARGIN);
      var tailOpen = stable < S.length;
      var events = [], guard = 0;

      while (ptr < nw.length && guard++ < 500) {
        if (punctuation[ptr]) {
          events.push({ type: 'punct', index: ptr, end: consumed });
          ptr++;
          continue;
        }
        // 1) current word, start may drift a little around consumed
        var m = matchWord(nw[ptr], S, consumed - 1, consumed + 2, stable, tailOpen);
        if (m) {
          events.push({ type: 'rev', index: ptr, heard: S.substr(m.p, m.l), end: m.p + m.l });
          consumed = m.p + m.l; ptr++;
          continue;
        }
        // 1.5) rewind absorption: a backed-up repeat of earlier words is not an error.
        if (custom) {
          var rw = rewindAbsorb(S, stable, tailOpen);
          if (rw > consumed) { consumed = rw; continue; }
        }
        // 1.6) a repeat still arriving at the tail: wait instead of condemning
        if (custom && !isFinal && rewindPending(S, stable)) break;
        // 2) lookahead: a later word matching condemns the skipped ones.
        //    Need the skipped word to have had its chance: enough stable stream beyond it,
        //    and the condemning match must end inside stable territory with 2 chars spare.
        var skipped = 0, condemned = null, cj = -1;
        for (var j = ptr + 1; j <= Math.min(ptr + LOOKAHEAD, nw.length - 1); j++) {
          skipped += nw[j - 1][0].length;
          if (punctuation[j]) continue;
          var pMin = consumed; // a fully skipped word may leave zero chars
          var pMax = consumed + skipped + 2;
          var mm = matchWord(nw[j], S, pMin, pMax, stable, tailOpen);
          // The condemning match must sit fully inside stable territory (2 chars spare)
          // unless the tail is settled — mirrors the live engine's wait-for-evidence vote.
          if (mm && (!tailOpen || mm.p + mm.l + 2 <= stable)) { condemned = mm; cj = j; break; }
        }
        if (!condemned && custom) {
          var anchor = proseAnchor(S, stable);
          if (anchor) { condemned = anchor; cj = anchor.index; }
        }
        if (!condemned) break;
        for (var k = ptr; k < cj; k++) {
          events.push({ type: punctuation[k] ? 'punct' : 'wrong', index: k, heard: S.slice(consumed, condemned.p), end: condemned.p });
        }
        events.push({ type: 'rev', index: cj, heard: S.substr(condemned.p, condemned.l), end: condemned.p + condemned.l });
        consumed = condemned.p + condemned.l;
        ptr = cj + 1;
      }
      return { events: events, ptr: ptr, consumed: consumed, streamLen: S.length, stable: stable };
    }

    return {
      update: update,
      state: function () { return { consumed: consumed, ptr: ptr }; },
      normalizedWords: nw
    };
  }

  return { create: create, norm: norm, normStream: normStream, sim: sim, lev: lev, collapse: collapse, stripAl: stripAl, dropA: dropA };
});
