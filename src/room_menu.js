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
  const sync = () => btn.classList.toggle('active', items.some(i => i.classList.contains('active')));
  items.forEach(i => new MutationObserver(sync).observe(i, { attributes: true, attributeFilter: ['class'] }));
  sync();
})();
