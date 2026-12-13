'use strict';

// ── Doxology ────────────────────────────────────────────────────────────────────────────────
// The church's own doxology, creed or call and response: ordinary slides, kept apart from the service in a hidden
// playlist. The sidebar line opens them in the stack like any deck; they edit, send and follow speech as slides do.
// See docs/READINGS.md.
(function () {
  const items = () => doxologyPlaylist()?.items || [];

  // The doxology whose slide is up now, else the pinned one.
  const current = () => items().find(i => liveSlideKey?.startsWith(`${i.id}:`)) || pinnedDoxology();
  const slideLayerOn = () => !!document.getElementById('clear-slide-layer-btn')?.classList.contains('is-on');
  const isLive = () => slideLayerOn() && items().some(i => liveSlideKey?.startsWith(`${i.id}:`));

  // ⇧⌘E: show the doxology, or take it off if it is up.
  function toggleCurrent() {
    if (isLive()) { document.getElementById('clear-slide-layer-btn')?.click(); return; }
    const item = current();
    if (item && slidesFor(item).length) sendSlide(item, 0, { direct: true });
    else openDoxology();
  }

  function markLive() {
    const tag = document.getElementById('dox-live');
    if (tag) tag.hidden = !isLive();
  }

  function init() {
    document.getElementById('dox-line')?.addEventListener('click', openDoxology);
    markLive();
  }
  window.KairoDoxology = { open: openDoxology, add: newDoxology, toggleCurrent };
  setInterval(markLive, 700);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
