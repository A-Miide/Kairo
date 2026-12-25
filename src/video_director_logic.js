// KAIRO — Video director mode: the decisions that need no screen (tested in video_director_logic.test.js).
// video_director.js asks here who Space belongs to, what an Undo may take off the Output, which camera a
// Look brings and why Send is grey.
'use strict';
(function () {
  const TEXTLESS = ['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file'];
  // Somewhere words are typed: the Director's keys stay out of it.
  function isTyping(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    const tag = String(el.tagName || '').toLowerCase();
    return tag === 'textarea' || tag === 'select' || (tag === 'input' && !TEXTLESS.includes(String(el.type || 'text').toLowerCase()));
  }
  // Does what has the focus keep its own Space? A control reached with Tab does. One that was clicked doesn't: Space is
  // Send there. (The browser's :focus-visible can't tell: it turns true on the first key after a click.)
  function keepsSpace(el, byPointer) {
    if (isTyping(el)) return true;
    if (byPointer || !el || !el.closest) return false;
    return !!el.closest('button, input, [role="button"]');
  }

  // What an Undo puts on each output: the source it had before. A camera is never taken off an output that would be
  // left with no picture, unless the operator had cleared it (`cleared`) before that send.
  // now, before: { outputId: sourceId | null }. usable(id): can that source still be shown.
  // hasOther(outputId): something else (words, media) will be on that output after the Undo.
  // Returns { live: { outputId: sourceId | null }, kept: [outputId] }.
  function undoLive({ now, before, cleared, usable, hasOther }) {
    const live = {}, kept = [];
    for (const out of Object.keys(before)) {
      const cur = now[out] || null, was = before[out] || null;
      const back = was && usable(was) ? was : null;
      if (!back && cur && !(cleared && !was) && !hasOther(out)) { live[out] = cur; kept.push(out); } else live[out] = back;
    }
    return { live, kept };
  }

  // The camera a Look brings. '@first' is no camera in particular: the one in use stays (on Preview, else on the
  // Output), and only with none in use is it the first that is ready.
  function lookCamera({ videoId, preview, live, first, usable }) {
    if (videoId !== '@first') return videoId || null;
    return [preview, live].find(id => id && usable(id)) || first || null;
  }

  // Layers Looks switched off on the outputs and that are still off: what goes back on when no Look is wanted.
  // baseline: settings.directorBaseline.layers. Returns [[outputId, key]].
  function layersToGiveBack(baseline, now, ids) {
    const out = [];
    for (const id of ids) {
      const entries = (baseline && baseline[id]) || {};
      for (const k of ['bible', 'slide', 'media', 'timer', 'video']) {
        const e = entries[k];
        if (e && e.was === true && e.set === false && now[id] && now[id][k] === false) out.push([id, k]);
      }
    }
    return out;
  }

  // Why Send is grey, in words beside it; '' when it is ready. `over`: the verse on the Output that sits over the slide being sent.
  function sendWhy({ ready, black, over, cameraWaiting, onPreview, needsWords, undoKey }) {
    if (over && !black) return `${over} covers the slide. Click Bible \u00d7 above the Output.`;
    if (needsWords && !black) return `${needsWords} needs words: click a verse or slide.`;
    if (ready) return '';
    if (cameraWaiting) return 'Turn cameras on for the Output first.';
    if (black) return 'The Output is faded to black.';
    if (!onPreview) return 'Preview is empty.';
    return undoKey ? `Sent. ${undoKey} takes it back.` : 'Preview matches the Output.';
  }

  const API = { isTyping, keepsSpace, undoLive, lookCamera, layersToGiveBack, sendWhy };
  if (typeof window !== 'undefined') window.KairoDirectorLogic = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
