// KAIRO — the small UI pieces every panel builds with, in one place (main window).
//
// el(tag, cls, text)          an element; text 0 or '' shows as given (null/undefined: none)
// toggle(checked, title, onChange, { stopClicks })
//                             the pill switch (same look as the output switches)
// headSwitch(label, checked, onChange)
//                             a section's main on/off switch with its label, for the top right of
//                             .settings-section-head (primary functions sit top right)
// icon(name, size)            the markup of a small line icon: close, grip, more, plus, minus, pencil or trash
// ownSelects(root)            every <select> under root, now and drawn later, becomes Kairo's own dropdown
//                             (buildCustomSelect, app_settings.js), never the system one
// popover(anchor, content, { cls, label, role, width, onClose })
//                             a panel under a button (above it when there is no room below):
//                             closes on a click outside or Escape (focus goes back to the
//                             button), stays on screen at the right edge, placed after it is drawn. Returns { el, close, isOpen }.
//
// These were copied into each panel (macros, sound mixer, replay, streaming, overlays) and had
// drifted: one popover had no Escape, one showed nothing for 0, one went off screen.
'use strict';
(function () {
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  const LINE = 'viewBox="0 0 24 24" fill="none" stroke="currentColor"';
  const ICONS = {
    close: ['viewBox="0 0 16 16"', '<path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'],
    grip: [`${LINE} stroke-linecap="round"`, '<line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/>'],
    more: [`${LINE} stroke-width="2" stroke-linecap="round"`, '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'],
    plus: [`${LINE} stroke-width="2" stroke-linecap="round"`, '<path d="M12 5v14M5 12h14"/>'],
    minus: [`${LINE} stroke-width="2" stroke-linecap="round"`, '<path d="M5 12h14"/>'],
    pencil: [`${LINE} stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"`, '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>'],
    trash: [`${LINE} stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"`, '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>'],
  };
  function icon(name, size) {
    const [frame, shapes] = ICONS[name];
    return `<svg width="${size}" height="${size}" ${frame}>${shapes}</svg>`;
  }

  function toggle(checked, title, onChange, opts = {}) {
    const wrap = el('label', 'output-toggle');
    wrap.title = title || '';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !!checked;
    input.addEventListener('change', () => onChange(input.checked));
    wrap.append(input, el('span', 'output-toggle-track'));
    // Inside a clickable row the switch is its own control, not a click on the row.
    if (opts.stopClicks) wrap.addEventListener('click', (e) => e.stopPropagation());
    return wrap;
  }

  function headSwitch(label, checked, onChange) {
    const wrap = el('div', 'kui-head-switch');
    wrap.append(el('span', '', label), toggle(checked, label, onChange));
    return wrap;
  }

  // One popover open at a time, like a menu.
  let open = null;
  function popover(anchor, content, opts = {}) {
    if (open) open.close();
    const pop = el('div', 'kui-pop' + (opts.cls ? ' ' + opts.cls : ''));
    pop.setAttribute('role', opts.role || 'dialog');
    if (opts.label) pop.setAttribute('aria-label', opts.label);
    if (opts.width) pop.style.width = typeof opts.width === 'number' ? `${opts.width}px` : opts.width;
    if (content) pop.appendChild(content);
    document.body.appendChild(pop);
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const w = pop.offsetWidth;
      const h = pop.offsetHeight;
      // Beside it, when what it is about must stay in sight as the panel grows.
      const left = r.right + 6 + w <= window.innerWidth - 8 ? r.right + 6 : r.left - 6 - w;
      if (opts.beside && left >= 8) {
        pop.style.top = `${Math.round(Math.max(8, Math.min(r.top, window.innerHeight - 8 - h)))}px`;
        pop.style.left = `${Math.round(left)}px`;
        return;
      }
      // Below the button, or above it when it doesn't fit below and does above (a row near the
      // bottom of a list); otherwise as low as it stays on screen.
      const top = r.bottom + 6 + h <= window.innerHeight - 8 ? r.bottom + 6 : r.top - 6 - h >= 8 ? r.top - 6 - h : Math.max(8, window.innerHeight - 8 - h);
      pop.style.top = `${Math.round(top)}px`;
      pop.style.left = `${Math.round(Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w)))}px`;
    };
    place();
    const outside = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) close(); };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); close(); try { anchor.focus({ preventScroll: true }); } catch {} } };
    const onResize = () => place();
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', esc, true);
    window.addEventListener('resize', onResize);
    let closed = false;
    function close() {
      if (closed) return;
      closed = true;
      pop.remove();
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('keydown', esc, true);
      window.removeEventListener('resize', onResize);
      if (open && open.el === pop) open = null;
      if (typeof opts.onClose === 'function') opts.onClose();
    }
    open = { el: pop, close, isOpen: () => !closed, place };
    return open;
  }

  const style = document.createElement('style');
  style.textContent = `
    .kui-head-switch { display: inline-flex; align-items: center; gap: 8px; font-size: var(--fs-xs); color: var(--text-secondary); }
    .kui-pop { position: fixed; z-index: 2000; max-width: calc(100vw - 16px); max-height: 70vh; overflow: auto; border-radius: 12px; border: 1px solid var(--border); background: var(--bg-elevated, #1b1b1f); box-shadow: 0 16px 40px rgba(0,0,0,.45); }
  `;
  document.head.appendChild(style);

  // One rule for the whole app: every <select>, now and drawn later, becomes Kairo's own dropdown.
  function ownSelects(root) {
    let queued = false;
    const run = () => {
      queued = false;
      if (typeof buildCustomSelect !== 'function') return;
      root.querySelectorAll('select:not([data-customized])').forEach(buildCustomSelect);
    };
    run();
    new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(run); } }).observe(root, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => ownSelects(document.body));
  else ownSelects(document.body);

  // Undo and Redo for a workspace (undo_steps.js track): its two buttons, and ⌘Z / Ctrl+Z with Shift (or Ctrl+Y) to do it
  // again while `isOpen()`. A field being typed in keeps its own undo.
  const MAC = /Mac/.test(navigator.platform);
  function undoButtons(steps) {
    const box = el('div', 'ss-bar-left');
    const add = (name, key, d, can, fn) => {
      const b = el('button', 'ls-icon-btn ss-undo'); b.type = 'button'; b.title = `${name} (${key})`; b.setAttribute('aria-label', name); b.disabled = !can;
      b.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
      b.addEventListener('click', fn);
      box.appendChild(b);
    };
    add('Undo', MAC ? '⌘Z' : 'Ctrl+Z', '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>', steps.canUndo(), steps.undo);
    add('Redo', MAC ? '⇧⌘Z' : 'Ctrl+Y', '<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>', steps.canRedo(), steps.redo);
    return box;
  }
  // What is being typed and not kept yet. Once it is (Enter, or a box that keeps every letter: data-live), the undo is the editor's.
  let typing = null;
  document.addEventListener('input', (e) => { typing = e.target; }, true);
  document.addEventListener('change', () => { typing = null; }, true);
  const typingIn = (t) => !!window.KairoShortcuts?.isTextField(t) && (t.tagName !== 'INPUT' || (typing === t && !('live' in t.dataset)));
  // Undo or redo inside the box being typed in. False: there is nothing of its own to take back, so the undo is the editor's.
  function undoTyping(t, redo) {
    if (!typingIn(t)) return false;
    const was = t.value;
    document.execCommand(redo ? 'redo' : 'undo');
    if (t.tagName !== 'INPUT' || t.value !== was) return true;
    typing = null;
    return false;
  }
  function undoKeys(isOpen, steps) {
    document.addEventListener('keydown', (e) => {
      const k = e.key.toLowerCase();
      if (!isOpen() || !(e.metaKey || e.ctrlKey) || e.altKey || (k !== 'z' && k !== 'y')) return;
      if (typingIn(document.activeElement) || document.querySelector('.modal:not(.hidden)')) return;
      e.preventDefault(); e.stopPropagation();
      if (k === 'y' || e.shiftKey) steps.redo(); else steps.undo();
    }, true);
  }

  // Enter finishes a field in a properties panel: what was typed is kept at once, as by clicking away.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && !e.defaultPrevented && e.target.matches?.('.ls-props input[type="text"]')) e.target.blur();
  });

  // Escape closes the dialog on top, as its Cancel does, and reaches nothing behind it: one guard for the dialogs in index.html
  // without an Escape of their own, the one that opens over the others first. A menu open in the dialog closes before it, and
  // in a box of many words the first press only leaves the box, so typed words are not lost to one key. Settings has no Cancel:
  // its × closes it, and everything in it has saved. A search box with words in it, and a guided tour on screen, take the
  // first Escape themselves.
  const DIALOG_CANCEL = { 'generic-confirm-modal': 'gc-cancel', 'add-confirm-modal': 'ac-cancel', 'import-modal': 'close-import', 'sermon-notes-modal': 'sn-cancel', 'sermon-slides-modal': 'ss-cancel', 'settings-modal': 'close-settings' };
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    const id = Object.keys(DIALOG_CANCEL).find((x) => { const m = document.getElementById(x); return m && !m.classList.contains('hidden'); });
    if (!id || document.querySelector('#svc-popover:not(.hidden), .kui-pop')) return;
    if (document.querySelector('.kt-card')?.style.display === 'block') return;
    if (e.target.matches?.('input[type="search"]') && e.target.value) return;
    e.preventDefault(); e.stopPropagation();
    const menu = document.querySelector('.cs-select-dropdown.open');
    if (menu) menu.closest('.cs-select-wrapper')?.querySelector('.cs-select-trigger')?.click();
    else if (e.target.tagName === 'TEXTAREA') e.target.blur();
    else document.getElementById(DIALOG_CANCEL[id]).click();
  }, true);

  // Leaving a field keeps what was typed, and many panels are drawn again when that happens: between the press and the release
  // of the very click that left it. The button or field pressed is gone by then and the browser drops the click, so it is given to
  // the same one in its place.
  const FIELD = 'input, textarea';
  const PRESSED = `${FIELD}, button, [role=button], [role=tab], [role=menuitem], [role=option], [role=switch], summary, a[href]`;
  const sameControl = (a, b) => a.tagName === b.tagName && a.type === b.type && a.id === b.id && a.textContent === b.textContent
    && a.getAttribute('aria-label') === b.getAttribute('aria-label') && a.title === b.title;
  let pressed = null;
  document.addEventListener('mousedown', (e) => {
    const control = e.button === 0 && e.target.closest?.(PRESSED);
    pressed = control ? { control, x: e.clientX, y: e.clientY } : null;
  }, true);
  document.addEventListener('mouseup', (e) => {
    const was = pressed;
    pressed = null;
    if (!was || was.control.isConnected || Math.hypot(e.clientX - was.x, e.clientY - was.y) > 4) return;
    setTimeout(() => {
      const now = document.elementFromPoint(e.clientX, e.clientY)?.closest(PRESSED);
      // detail 1, as a mouse's click has: a button that acts on the press itself tells the two apart by it.
      if (!now || now.disabled || !sameControl(now, was.control)) return;
      if (now.matches(FIELD)) now.focus();
      now.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, detail: 1, clientX: e.clientX, clientY: e.clientY }));
    }, 0);
  }, true);

  // The app's segmented switch (.toggle-group, styles.css): `options` [[value, label]].
  function segmented(options, value, onChange, label) {
    const g = el('div', 'toggle-group me-toggle');
    g.setAttribute('role', 'group'); g.setAttribute('aria-label', label);
    options.forEach(([v, l]) => {
      const b = el('button', 'toggle-btn' + (v === value ? ' active' : ''), l);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(v === value));
      b.addEventListener('click', () => onChange(v));
      g.appendChild(b);
    });
    return g;
  }
  window.KairoUI = { el, icon, toggle, segmented, headSwitch, popover, ownSelects, undoButtons, undoKeys, typingIn, undoTyping };
})();
