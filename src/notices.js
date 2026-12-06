// KAIRO — notifications (main window): the bell in the top bar.
//
// Recent changes worth knowing about but not worth interrupting for: a linked PC sent a segment, a newer
// version is waiting, a PC connected. Nothing pops up. The bell is hidden until there is something to
// show; it then shows how many are new, and a click opens the list in a modal (click outside, Esc or Close).
// The server sends each one over the live socket as { type: 'notice', source, kind, text, at }
// (link/mod.rs `log`); anything else in the page can add one with kairoNotice({ text, source, kind }).
// Problems that hurt a service stay in problems.js.
'use strict';
(function () {
  const { el } = window.KairoUI;
  const KEY = 'kairo.notices';
  const SEEN = 'kairo.notices.seen';
  const MAX = 50;
  // Where a notice from each source is dealt with.
  const OPENS = { link: () => openPane('linked') };

  let list = read(KEY, []);
  let seen = Number(read(SEEN, 0)) || 0;
  let modal = null;

  function read(k, fallback) {
    try { const v = JSON.parse(localStorage.getItem(k)); return v ?? fallback; } catch { return fallback; }
  }
  function keep() {
    try { localStorage.setItem(KEY, JSON.stringify(list)); localStorage.setItem(SEEN, String(seen)); } catch {}
  }

  function openPane(pane) {
    close();
    const settings = document.getElementById('settings-modal');
    if (settings?.classList.contains('hidden')) document.getElementById('settings-btn')?.click();
    document.querySelector(`.settings-nav-item[data-pane="${pane}"]`)?.click();
  }

  const btn = () => document.getElementById('notices-btn');
  const badge = () => document.getElementById('notices-count');

  function drawBadge() {
    const n = list.filter((x) => x.at > seen).length;
    const b = badge();
    if (b) { b.hidden = !n; b.textContent = n > 9 ? '9+' : String(n); }
    if (btn()) btn().hidden = !list.length;
    const t = n ? `Notifications, ${n} new` : 'Notifications';
    btn()?.setAttribute('aria-label', t);
    if (btn()) btn().title = t;
  }

  const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  function rowsOf() {
    if (!list.length) return el('p', 'ntf-empty', 'Nothing new.');
    const rows = el('div', 'ntf-rows');
    list.forEach((x) => {
      const go = OPENS[x.source];
      const row = el(go ? 'button' : 'div', `ntf-row${x.at > seen ? ' new' : ''}${x.kind === 'staged' || x.kind === 'rejected' ? ' act' : ''}`);
      if (go) { row.type = 'button'; row.addEventListener('click', go); }
      row.append(el('span', 'ntf-text', x.text), el('span', 'ntf-time', time(x.at)));
      rows.append(row);
    });
    return rows;
  }

  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  function close() {
    if (!modal) return;
    modal.remove();
    modal = null;
    document.removeEventListener('keydown', onKey, true);
    btn()?.focus({ preventScroll: true });
  }

  function open() {
    if (modal) { close(); return; }
    modal = el('div', 'modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-label', 'Recent changes');
    const overlay = el('div', 'modal-overlay');
    overlay.addEventListener('click', close);
    const box = el('div', 'modal-content ntf-modal');
    const head = el('div', 'modal-header');
    head.append(el('h2', '', 'Recent changes'));
    const clear = el('button', 'modal-btn secondary ntf-clear', 'Clear');
    clear.type = 'button';
    clear.addEventListener('click', () => { list = []; keep(); drawBadge(); close(); });
    const x = el('button', 'modal-close-btn');
    x.type = 'button';
    x.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
    x.append(el('span', '', 'Close'));
    x.addEventListener('click', close);
    head.append(clear, x);
    const body = el('div', 'modal-body ntf-body');
    body.append(rowsOf());
    box.append(head, body);
    modal.append(overlay, box);
    document.body.append(modal);
    document.addEventListener('keydown', onKey, true);
    x.focus({ preventScroll: true });
    // Opening the list is reading it.
    seen = Math.max(seen, ...list.map((n) => n.at));
    keep();
    drawBadge();
  }

  function kairoNotice(n) {
    const text = String((n && n.text) || '').trim();
    if (!text) return;
    const at = Number(n.at) || Date.now();
    list.unshift({ text: text.slice(0, 300), source: n.source || '', kind: n.kind || 'info', at });
    if (list.length > MAX) list.length = MAX;
    keep();
    drawBadge();
  }

  btn()?.addEventListener('click', open);
  drawBadge();
  window.kairoNotice = kairoNotice;
})();
