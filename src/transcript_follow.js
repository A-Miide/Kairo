// KAIRO — a log that keeps its latest line in view until someone scrolls up to read, and again once they are back at the end. What
// they did is remembered, not measured when words arrive: text that grew under a scroll, a label on a line or a smaller panel is not
// someone scrolling away.
(function (root) {
  'use strict';
  const NEAR = 40;   // px from the end that count as the end
  // `log`: { scrollTop, scrollHeight, clientHeight }.
  function follow(log) {
    let on = true, top = log.scrollTop, height = log.scrollHeight, before = height, room = log.clientHeight;
    return {
      get on() { return on; },
      // Its content or its size changed. True when it should go to the end.
      grew() {
        if (log.scrollHeight !== height) { before = Math.min(height, log.scrollHeight); height = log.scrollHeight; }
        if (height <= log.clientHeight) on = true;   // all of it shows
        return on;
      },
      scrolled() {
        const now = log.scrollTop, end = now + log.clientHeight, up = now < top - 1;
        // Going down, the end is where it was when they set off: words that came meanwhile don't leave them short of it.
        if (end >= log.scrollHeight - NEAR || (now > top && end >= before - NEAR)) on = true;
        // Fewer lines or a taller panel move it up by themselves.
        else if (up && log.scrollHeight >= height && log.clientHeight <= room) on = false;
        top = now; room = log.clientHeight;
        return on;
      },
    };
  }
  const api = { follow };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KairoTranscriptFollow = api;
})(typeof window !== 'undefined' ? window : globalThis);
