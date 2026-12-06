'use strict';
// The Room button in the top bar: a menu holding the Lights and Screens tabs. The tabs are the same buttons as before (their
// own scripts open and close their workspaces); this only shows and hides the menu, and lights Room while one of them is open.
(() => {
  const btn = document.getElementById('room-btn');
  const menu = document.getElementById('room-menu');
  if (!btn || !menu) return;
  const items = [...menu.querySelectorAll('.tb-studio-btn')];
  const setOpen = (open) => { menu.hidden = !open; btn.setAttribute('aria-expanded', String(open)); };
  btn.addEventListener('click', () => setOpen(menu.hidden));
  items.forEach(i => i.addEventListener('click', () => setOpen(false)));
  document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) setOpen(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { setOpen(false); btn.focus(); } });
  // The button says where you are: "Lights" or "Screens" with its icon while one is open, "Room" otherwise.
  const label = btn.querySelector(':scope > span');
  const icon = btn.querySelector(':scope > svg:not(.tb-room-caret)');
  const roomIcon = icon ? icon.outerHTML : '';
  const sync = () => {
    const on = items.find(i => i.classList.contains('active'));
    btn.classList.toggle('active', !!on);
    if (label) label.textContent = on ? on.querySelector('span').textContent : 'Room';
    const want = on ? on.querySelector('svg').outerHTML : roomIcon;
    const cur = btn.querySelector(':scope > svg:not(.tb-room-caret)');
    if (cur && cur.outerHTML !== want) cur.outerHTML = want;
  };
  items.forEach(i => new MutationObserver(sync).observe(i, { attributes: true, attributeFilter: ['class'] }));
  sync();
})();
