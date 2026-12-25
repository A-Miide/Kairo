'use strict';
// A list that got shorter while it was still gliding from a flick (another folder picked in the Media Bin) keeps the old position
// in WebKit: far below its last row, so it looks empty until it is scrolled again (church iMac, 25 Dec 2026). Any list caught
// past its own end once it has stopped moving is put back on its rows.
(() => {
  const REST_MS = 180;   // longer than between two steps of a glide, and of the bounce at the end of a list
  const moved = new Set();       // lists that scrolled since the last look
  let at = null, timer = 0;      // where the wheel or the trackpad last was

  const past = (el) => el.scrollTop > Math.max(0, el.scrollHeight - el.clientHeight) + 1;

  // Setting scrollTop alone changes nothing while WebKit still holds the old position: it lets go when the box stops scrolling.
  function settle(el, top = el.scrollHeight) {
    const was = el.style.overflowY;
    el.style.overflowY = 'hidden';
    el.scrollTop = top;
    void el.offsetHeight;
    requestAnimationFrame(() => { el.style.overflowY = was; });
  }

  function look() {
    // A list pushed on at its end sends no more scroll events: it is found under the pointer.
    for (let el = at && document.elementFromPoint(at.x, at.y); el; el = el.parentElement) if (el.scrollTop > 0) moved.add(el);
    moved.forEach(el => { if (el.isConnected && past(el)) settle(el); });
    moved.clear();
    at = null;
  }
  const soon = () => { clearTimeout(timer); timer = setTimeout(look, REST_MS); };

  document.addEventListener('scroll', (e) => { if (e.target instanceof HTMLElement) { moved.add(e.target); soon(); } }, { capture: true, passive: true });
  document.addEventListener('wheel', (e) => { at = { x: e.clientX, y: e.clientY }; soon(); }, { capture: true, passive: true });

  window.KairoScroll = { settle };
})();
