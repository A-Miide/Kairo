'use strict';
// An error is said where the thing was done: a line at the foot of the dialog, settings section or panel the operator
// was working in (owner, 13 Dec 2026). toast(msg, 'error') comes here; a caller with no click behind it (the
// listening engine, say) names its own place. The next action in that place takes the line away.
(function () {
  // Nearest first: the smallest box that reads as "where I was".
  const HOSTS = '.modal-content, [role="dialog"], #svc-popover, .settings-section, .settings-pane, .out-card, ' +
    '.ts-props-section, .ls-props, .ls-transcript-section, .media-bin, aside, .center-stage';
  // A menu row closes its menu, so the line goes where the menu was opened from.
  const MENU_ROW = '.svc-popover-item, .svc-submenu, .app-menu';

  const shownOn = (el) => !!el && el.isConnected && el.getClientRects().length > 0;

  // The place for a line, from the control asked for, else the open dialog, else the main panel.
  function hostFor(anchor, doc = document) {
    let host = shownOn(anchor) ? anchor.closest(HOSTS) : null;
    if (!host) {
      const open = [...doc.querySelectorAll('.modal-content, [role="dialog"]')].filter(shownOn);
      host = open[open.length - 1] || doc.querySelector('.center-stage');
    }
    // Some dialogs are the whole dimmed window with a card inside: the line belongs in the card.
    const box = host?.getBoundingClientRect?.();
    if (box && box.width >= window.innerWidth && box.height >= window.innerHeight) host = host.firstElementChild || host;
    // The helper's panel is as tall as it gets: the line goes into its conversation.
    return host?.querySelector?.(':scope > .kh-log') || host;
  }

  let last = null;   // the control last used

  function show(message, where) {
    const text = String(message || '').trim();
    const host = text && hostFor(typeof where === 'string' ? document.querySelector(where) : where || last);
    if (!host) return;
    let line = host.querySelector(':scope > .inline-error');
    if (!line) {
      line = document.createElement('div');
      line.className = 'inline-error';
      line.setAttribute('role', 'alert');
      host.insertBefore(line, host.querySelector(':scope > .modal-footer'));
    }
    line.textContent = text;
    line.scrollIntoView({ block: 'nearest' });
  }

  function used(e) {
    const target = e.target?.closest ? e.target : null;
    if (!target) return;
    document.querySelectorAll('.inline-error').forEach((line) => {
      if (line !== target && (line.parentElement.contains(target) || !shownOn(line.parentElement))) line.remove();
    });
    if (!target.closest(MENU_ROW)) last = target;
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', used, true);
    document.addEventListener('drop', used, true);
    document.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') used(e); }, true);
    window.KairoInlineError = { show };
  }
  if (typeof module !== 'undefined') module.exports = { hostFor };
})();
