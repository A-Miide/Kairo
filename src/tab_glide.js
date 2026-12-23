'use strict';
// The highlight that slides between tabs: one pill behind a row (or column) of tabs, drawn over whichever is lit. The tabs keep
// their own `active` / `on` class; this only follows it. A tab row without it fills its lit tab itself (motion.css: `.glides`).
(() => {
  // A click slides it; a keyboard shortcut, the first drawing and a resize put it straight there.
  let clickedAt = -Infinity;
  document.addEventListener('pointerdown', () => { clickedAt = performance.now(); }, true);
  const clicked = () => performance.now() - clickedAt < 1000;
  const lastOf = new Map();   // a row that is drawn again on every change (Room's) carries on from where its last copy was

  // group: the tabs' box. tabs: their selector. lit: finds the lit one. key: a name, for a row that is redrawn.
  function attach(group, { tabs, lit, key }) {
    if (!group || group.classList.contains('glides')) return;
    const all = [...group.querySelectorAll(tabs)];
    if (!all.length) return;
    const pill = document.createElement('span');
    pill.className = 'glide-pill';
    pill.setAttribute('aria-hidden', 'true');
    group.prepend(pill);
    group.classList.add('glides');
    let last = '';
    // Layout sizes, not the drawn ones: a tab is a little smaller while it is pressed.
    const boxOf = (tab) => {
      let x = 0, y = 0;
      for (let e = tab; e && e !== group; e = e.offsetParent) { x += e.offsetLeft; y += e.offsetTop; }
      return { x, y, w: tab.offsetWidth, h: tab.offsetHeight };
    };
    const place = () => {
      const tab = lit();
      if (!tab) { pill.style.opacity = '0'; last = ''; return; }
      const b = boxOf(tab);
      if (!b.w) return;
      const boxes = all.map(boxOf);
      const w = Math.max(...boxes.map(o => o.x + o.w)), h = Math.max(...boxes.map(o => o.y + o.h));
      const round = getComputedStyle(tab).borderTopLeftRadius;
      const want = `inset(${b.y}px ${w - b.x - b.w}px ${h - b.y - b.h}px ${b.x}px round ${round})`;
      if (want === last) return;
      const from = last || (key && lastOf.get(key)) || '';
      pill.style.width = `${w}px`;
      pill.style.height = `${h}px`;
      pill.style.opacity = '1';
      if (!last && from && clicked()) { pill.classList.remove('is-sliding'); pill.style.clipPath = from; void pill.offsetWidth; }
      pill.classList.toggle('is-sliding', !!from && clicked());
      pill.style.clipPath = want;
      last = want;
      if (key) lastOf.set(key, want);
    };
    const classes = new MutationObserver(place);
    const sizes = new ResizeObserver(place);
    all.forEach(t => { classes.observe(t, { attributes: true, attributeFilter: ['class'] }); sizes.observe(t); });
    place();
  }
  window.KairoGlide = { attach };

  // Theme Studio, Lights and Screens open over a tab, so they win over the tab waiting underneath.
  const dock = document.querySelector('.top-bar-center .tb-group');
  attach(dock, {
    tabs: ':scope > .tb-studio-btn, .tb-room-btn',
    lit: () => dock.querySelector('#looks-btn.active') || dock.querySelector('.tb-room-btn.active') || dock.querySelector(':scope > .tb-studio-btn.active'),
  });
  document.querySelectorAll('.toggle-group').forEach(g => attach(g, { tabs: ':scope > .toggle-btn', lit: () => g.querySelector(':scope > .toggle-btn.active') }));
})();
