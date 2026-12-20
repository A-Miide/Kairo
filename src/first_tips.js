'use strict';
// KAIRO — one-time tips on the tabs the first-run tour no longer explains (Songs and slides, Production).
// A tip shows the first time its tab opens, can be dismissed, and is never shown again: it is marked seen as it
// appears (settings.tipsSeen, which only a first run creates; see onboarding_logic.js). Nothing here saves a
// setting of its own: what the old steps offered is still in Settings.
(() => {
  const O = window.KairoOnboarding;
  const { el } = window.KairoUI;

  function markSeen(id) {
    const tipsSeen = O.tipsAfter(settings, id);
    settings = { ...settings, tipsSeen };
    saveSettingsPatch({ tipsSeen });
  }

  // The tip's own box, with an optional button that does the thing it names, and a close.
  function build(text, action) {
    const box = el('div', 'first-tip');
    box.setAttribute('role', 'note');
    box.append(el('p', 'first-tip-text', text));
    const close = el('button', 'first-tip-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Dismiss this tip');
    close.addEventListener('click', () => box.remove());
    if (action) {
      const go = el('button', 'modal-btn secondary set-btn', action.label);
      go.type = 'button';
      go.addEventListener('click', () => { box.remove(); action.run(); });
      box.append(go);
    }
    box.append(close);
    return box;
  }

  function showTip(id, place, text, action) {
    if (!O.tipPending(settings, id)) return;
    markSeen(id);
    place(build(text, action));
  }

  // Songs tab: the library holds the church's own songs and slides as well as the built-in hymns.
  document.getElementById('songs-btn')?.addEventListener('click', () => {
    showTip('songs', (tip) => document.querySelector('#songs-library-view .svc-header')?.after(tip),
      'Bring what you already have: songs, schedules and slides from ProPresenter, EasyWorship, PowerPoint or Word come in looking as they did. 286 hymns are built in.',
      { label: 'Import now', run: () => window.KairoImport?.open() });
  });

  // Room menu: the production tools, all off until turned on.
  document.getElementById('room-btn')?.addEventListener('click', () => {
    showTip('production', (tip) => document.getElementById('room-menu')?.append(tip),
      'Lights and Screens are here. Cameras, streaming, Linked PCs and overlays are in Settings. All of it stays off until you turn it on.');
  });
})();
