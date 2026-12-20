// KAIRO — Settings on the page: the "Saved" beside a setting that just changed, and the "· Change" link that
// takes you to a shared setting's home. The rules are in settings_logic.js.
//
// Nothing in Settings has a Save button. A change the operator makes (a switch, a dropdown, a typed value
// that is left) saves by itself through saveSettingsPatch; when the server answers, the control that was
// changed gets a small green "Saved" for a moment, or a red line saying it could not be saved.
(function () {
  'use strict';
  const modal = document.getElementById('settings-modal');
  const L = window.KairoSettingsLogic;
  if (!modal || !L) return;

  // ── The note beside a changed setting ──
  let touched = null;   // { el, at }: the control last changed in Settings
  let note = null;
  let hideTimer = 0;

  // The control as drawn: a dropdown is its own button, a switch its track.
  const drawn = (el) => {
    if (el.matches('select')) return el.nextElementSibling?.classList.contains('cs-select-wrapper') ? el.nextElementSibling : el;
    return el.closest('.output-toggle, .toggle-btn') || el;
  };
  const touch = (e) => {
    const el = e.target instanceof Element ? e.target : null;
    if (!el || !el.matches('input, select, textarea, .toggle-btn, .toggle-btn *, .output-toggle, .output-toggle *')) return;
    // A change the page makes to a control nobody can see (a list that holds a value for code) is not the operator's.
    if (!drawn(el).getClientRects().length) return;
    touched = { el, at: Date.now() };
  };
  modal.addEventListener('change', touch, true);
  modal.addEventListener('click', (e) => { if (e.target instanceof Element && e.target.closest('.toggle-btn, .output-toggle')) touch(e); }, true);

  function show(el, ok) {
    const anchor = drawn(el);
    if (modal.classList.contains('hidden') || !anchor.isConnected || !anchor.getClientRects().length) return;
    if (!note) {
      note = document.createElement('span');
      note.className = 'set-saved';
      note.setAttribute('role', 'status');
      modal.querySelector('.modal-content').appendChild(note);
    }
    const n = L.saveNote(ok, el.id === 'deepgram-key' ? 'the key' : '');
    note.textContent = n.text;
    note.classList.toggle('is-bad', n.kind === 'bad');
    note.hidden = false;
    const r = anchor.getBoundingClientRect();
    const b = modal.querySelector('.modal-content').getBoundingClientRect();
    const mine = note.getBoundingClientRect();
    const at = L.place({ left: r.left, top: r.top, width: r.width, height: r.height }, { left: b.left, top: b.top, width: b.width, height: b.height }, { width: mine.width, height: mine.height }, anchor.matches('.toggle-btn'));
    note.style.left = `${at.left}px`;
    note.style.top = `${at.top}px`;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { note.hidden = true; }, n.ms);
  }
  window.addEventListener('kairo:settings-result', (e) => {
    if (!touched || !L.fresh(touched.at, Date.now())) return;
    show(touched.el, !!e.detail.ok);
  });

  // ── "Engine: Offline · Change": a shared setting shown where it is only read ──
  // The home is the one place it is changed: its page opens, scrolled to the field, which is ringed and focused.
  function goHome(kind) {
    const home = L.homeOf(kind);
    if (!home) return;
    showSettingsPane(home.pane);
    const field = document.getElementById(home.field);
    if (!field) return;
    const focusable = field.matches('select') ? (field.nextElementSibling?.querySelector('.cs-select-trigger') || field)
      : field.querySelector('.toggle-btn.active, button, input, select');
    // The pane is only just shown: let it lay out before scrolling to the field.
    requestAnimationFrame(() => {
      field.scrollIntoView({ block: 'center', behavior: 'smooth' });
      field.classList.remove('set-found');
      void field.offsetWidth;
      field.classList.add('set-found');
      setTimeout(() => field.classList.remove('set-found'), 2400);
      focusable?.focus({ preventScroll: true });
    });
  }
  // A short row: the setting and its value, then the link. `extra` is more words after the value.
  function homeLine(kind, value, extra) {
    const line = document.createElement('p');
    line.className = 'set-home';
    line.append(`${L.homeLine(kind, value)}${extra ? ` · ${extra}` : ''} · `);
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'lang-link';
    link.textContent = 'Change';
    link.addEventListener('click', () => goHome(kind));
    line.append(link);
    return line;
  }
  window.KairoSettingsHome = { go: goHome, homeLine };
})();
