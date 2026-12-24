'use strict';
// The highlight that slides between tabs: one pill behind a row (or column) of tabs, drawn over whichever is lit. The tabs keep
// their own `active` / `on` class; this only follows it. A tab row without it
// fills its lit tab itself (motion.css: `.glides`). Only the pill's transform moves: the system runs that apart from the page's own
// work, so it stays smooth while the new tab is still being drawn. A clip-path stops until the page is free.
(() => {
  // A click slides it; a keyboard shortcut, the first drawing and a resize put it straight there.
  let clickedAt = -Infinity;
  document.addEventListener('pointerdown', () => { clickedAt = performance.now(); }, true);
  const clicked = () => performance.now() - clickedAt < 1000;
  const lastOf = new Map();   // a row that is drawn again on every change (Room's) carries on from where its last copy was

  // group: the tabs' box. tabs: their selector. lit: finds the lit one. key: a name, for a row that is redrawn.
  // early: the tabs that light on a plain press. The pill sets off when they are pressed, not once their page has loaded.
  function attach(group, { tabs, lit, key, early }) {
    if (!group || group.classList.contains('glides')) return;
    const all = [...group.querySelectorAll(tabs)];
    if (!all.length) return;
    const pill = document.createElement('span');
    pill.className = 'glide-pill';
    pill.setAttribute('aria-hidden', 'true');
    group.prepend(pill);
    group.classList.add('glides');
    let last = null, sliding = null;
    // Layout sizes, not the drawn ones: a tab is a little smaller while it is pressed.
    const boxOf = (tab) => {
      let x = 0, y = 0;
      for (let e = tab; e && e !== group; e = e.offsetParent) { x += e.offsetLeft; y += e.offsetTop; }
      return { x, y, w: tab.offsetWidth, h: tab.offsetHeight };
    };
    const same = (a, b) => !!a && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
    // Where the pill is seen now, part way through a slide included, so a second click carries on from there.
    const seen = () => {
      if (sliding?.playState !== 'running') return last;
      const g = group.getBoundingClientRect(), p = pill.getBoundingClientRect();
      return { x: p.left - g.left - group.clientLeft + group.scrollLeft, y: p.top - g.top - group.clientTop + group.scrollTop, w: p.width, h: p.height };
    };
    let pressed = null;
    const place = () => {
      const tab = pressed || lit();
      if (!tab) { pill.style.opacity = '0'; last = null; return; }
      const b = boxOf(tab);
      if (!b.w || same(last, b)) return;
      const from = seen() || (key && lastOf.get(key));
      sliding?.cancel();
      sliding = null;
      Object.assign(pill.style, { width: `${b.w}px`, height: `${b.h}px`, opacity: '1', transform: `translate(${b.x}px, ${b.y}px)`,
        borderRadius: getComputedStyle(tab).borderTopLeftRadius });
      if (from && clicked() && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        sliding = pill.animate([
          { transform: `translate(${from.x}px, ${from.y}px) scale(${from.w / b.w}, ${from.h / b.h})` },
          { transform: `translate(${b.x}px, ${b.y}px) scale(1, 1)` },
        ], { duration: 260, easing: 'cubic-bezier(0.65, 0, 0.18, 1)' });
      }
      last = b;
      if (key) lastOf.set(key, b);
    };
    const classes = new MutationObserver(place);
    const sizes = new ResizeObserver(place);
    all.forEach(t => { classes.observe(t, { attributes: true, attributeFilter: ['class'] }); sizes.observe(t); });
    if (early) {
      group.addEventListener('pointerdown', (e) => {
        const tab = e.target.closest(early);
        if (e.button !== 0 || !tab || tab.disabled) return;
        pressed = tab;
        place();
        // Let go: what is lit counts again. A press let go elsewhere takes the pill back.
        const done = () => { removeEventListener('pointerup', done); removeEventListener('pointercancel', done); setTimeout(() => { pressed = null; place(); }); };
        addEventListener('pointerup', done);
        addEventListener('pointercancel', done);
      });
    }
    place();
  }
  window.KairoGlide = { attach };

  // Theme Studio, Lights and Screens open over a tab, so they win over the tab waiting underneath.
  const dock = document.querySelector('.top-bar-center .tb-group');
  attach(dock, {
    tabs: ':scope > .tb-studio-btn, .tb-room-btn',
    early: '.tb-group > .tb-studio-btn',
    lit: () => dock.querySelector('#looks-btn.active') || dock.querySelector('.tb-room-btn.active') || dock.querySelector(':scope > .tb-studio-btn.active'),
  });
  document.querySelectorAll('.toggle-group').forEach(g => attach(g, { tabs: ':scope > .toggle-btn', lit: () => g.querySelector(':scope > .toggle-btn.active') }));
})();
