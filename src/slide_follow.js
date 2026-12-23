// KAIRO — Where a live slide deck is, on the page's side.
//
// The detection engine moves the deck on the words heard and on the scripture a slide carries (kairo-detect engine/deck.rs).
// This keeps the slide it is on, what each slide carries (its verses, its number), and one thing the engine doesn't listen for: a
// numbered point ("point three"), which goes to the slide with that number. Forward only.
//
// Runs client-side (service_follower.js feeds it every transcript event).
'use strict';

(function (root) {

  const SM = (typeof window !== 'undefined' && window.KairoSlideMarkers)
    || (typeof require === 'function' ? require('./slide_markers.js') : null);

  const UNITS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
    eighteen: 18, nineteen: 19 };
  const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  const ORDINAL = { first: 1, second: 2, third: 3 };

  // "point three", "slide 3", "step two": the number a speaker puts on a point in their talk, or
  // null. Not "numbers 6" (the book), not "number six verse 24" (a citation: "verse"/"chapter" after
  // it), and a bare number or ordinal alone is never one.
  // Not "key", "thing", "lesson" or "secret": in ordinary talk they meet a number all the time ("a
  // key, one that opened", "the lesson one learns") and the deck would move on its own (review, 2026-10-18).
  const INDEX_WORDS = new Set(['point', 'number', 'step', 'reason', 'slide', 'item', 'principle']);
  function indexCall(text) {
    const lower = String(text || '').toLowerCase().replace(/[’']/g, '');
    const ws = lower.split(/[^a-z0-9]+/).filter(Boolean);
    for (let i = 0; i + 1 < ws.length; i++) {
      if (!INDEX_WORDS.has(ws[i])) continue;
      // "the number of", "our number one priority", "the reason one prays": a word that belongs to the sentence.
      if (i > 0 && /^(the|a|an|of|our|my|your|his|her|their|its|this|that)$/.test(ws[i - 1])) continue;
      let n = null, used = 1;
      const w = ws[i + 1];
      if (/^\d{1,2}$/.test(w)) n = Number(w);
      else if (TENS[w] != null) { n = TENS[w]; if (UNITS[ws[i + 2]] > 0 && UNITS[ws[i + 2]] < 10) { n += UNITS[ws[i + 2]]; used = 2; } }
      else if (UNITS[w] != null && UNITS[w] > 0) n = UNITS[w];
      else if (ORDINAL[w] != null) n = ORDINAL[w];
      if (n == null) continue;
      const after = ws[i + 1 + used];
      if (after === 'verse' || after === 'verses' || after === 'chapter' || after === 'of') continue;
      // "number one priority is prayer": "number" calls a point only when the number ends the phrase.
      if (ws[i] === 'number' && after != null && !new RegExp(`\\bnumber\\s+${ws.slice(i + 1, i + 1 + used).join('\\s+')}\\s*[,.:;!?\\u2014-]`).test(lower)) continue;
      return n;
    }
    return null;
  }

  // slides: [text] or [{ text, refs: [{ book, chapter, verse, verseEnd, raw }] }] (refs from /api/slides/scripture).
  function buildDeck(slides) {
    return slides.map((s, idx) => {
      const text = typeof s === 'string' ? s : (s && s.text) || '';
      // The slide's own verse number (the big "48." of a scripture slide) or list index.
      const m = SM ? SM.parse(text) : { marker: null };
      return { idx, refs: (s && Array.isArray(s.refs)) ? s.refs : [], text, marker: m.marker, markerEnd: m.markerEnd, markerKind: m.kind };
    });
  }

  function SlideFollower(deck, opts) {
    opts = opts || {};
    this.slides = buildDeck((deck && deck.slides) || []);
    this.index = 0;
    this.confidence = 0;
    this.onAdvance = opts.onAdvance || function () {};
    this.onPosition = opts.onPosition || function () {};
    this._lastEmitAt = 0;
  }

  // Scripture references for each slide arrive after the deck goes live
  // (src/service.js asks the server for them); the position is kept.
  SlideFollower.prototype.setRefs = function (refs) {
    if (!Array.isArray(refs)) return;
    this.slides = buildDeck(this.slides.map((s, i) => ({ text: s.text, refs: refs[i] || [] })));
  };

  SlideFollower.prototype.resync = function (index) {
    if (this.slides[index]) this.index = index;
  };

  SlideFollower.prototype.snapshot = function () {
    return { index: this.index, confidence: Math.round(this.confidence * 100) / 100, frozen: false };
  };

  // The speaker numbered a point ("point three"): the deck moves to the slide that carries that
  // number as its own index. Forward only, like everything the follower does on its own.
  SlideFollower.prototype.noteIndex = function (n) {
    const k = this.slides.findIndex((s, i) => i > this.index && s.markerKind === 'index' && s.marker === n);
    if (k < 0) return false;
    this.index = k;
    this.confidence = 1;
    this.onAdvance({ toIndex: k, confidence: 1, by: 'index' });
    return true;
  };

  SlideFollower.prototype.ingest = function (text, meta) {
    const now = (meta && meta.now) || Date.now();
    // A numbered point is only acted on once the sentence is final, and never while scripture is
    // being read (then a number is a verse, not a point).
    if (meta && meta.isFinal && !meta.scriptureActive) {
      const n = indexCall(text);
      if (n != null && this.noteIndex(n)) return;
    }
    if (now - this._lastEmitAt >= 200) { this._lastEmitAt = now; this.onPosition(this.snapshot()); }
  };

  const API = { SlideFollower, indexCall };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.KairoSlideFollow = API;

})(typeof window !== 'undefined' ? window : null);
