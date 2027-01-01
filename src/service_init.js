'use strict';

// ── Grid/List + scale, applied to expanded card previews ─────────────────
// Grid (thumbnails) or Text (every slide's words as plain rows). The old List view (the same thumbnails in a
// single column) is gone: a saved 'list' reads as the grid.
function slideView() {
  return localStorage.getItem('kairo-svc-view') === 'text' ? 'text' : 'grid';
}
// Until the size slider is moved, slides sit three to a row whatever the panel's width (owner, 19 Nov 2026): the
// card width that fits three, kept up to date as the panel resizes.
function threeAcross() {
  const g = document.querySelector('#svc-stack-list .svc-slides-grid');
  if (!g || !g.clientWidth) return 190;
  const cs = getComputedStyle(g);
  const inner = g.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const gap = parseFloat(cs.columnGap) || 12;
  return Math.max(90, Math.floor((inner - 2 * gap) / 3) - 1);
}
let threeAcrossWatch = null;
function watchThreeAcross() {
  if (threeAcrossWatch || typeof ResizeObserver === 'undefined') return;
  const list = document.getElementById('svc-stack-list');
  if (!list) return;
  let last = 0, queued = false;
  threeAcrossWatch = new ResizeObserver(() => {
    if (localStorage.getItem('kairo-svc-scale') || queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      // Another tab has taken the place of the slides: they keep their size, or each would be painted again now and on the way back.
      if (!list.querySelector('.svc-slides-grid')?.clientWidth) return;
      const now = threeAcross();
      if (now !== last) { last = now; applyView(); }
    });
  });
  threeAcrossWatch.observe(list);
}
// Switching Grid and Text keeps the slide being worked on where it is: the selected slide, else the live one, else the
// first in view is found before the switch, and the list is scrolled afterwards so that slide sits at the same height.
function slideAnchor() {
  const host = document.getElementById('svc-stack-list');
  if (!host) return null;
  const hr = host.getBoundingClientRect();
  const inView = (el) => { const r = el.getBoundingClientRect(); return r.bottom > hr.top && r.top < hr.bottom; };
  const all = [...host.querySelectorAll('.svc-slide')];
  const el = all.find(c => c.classList.contains('selected') && inView(c)) || all.find(c => c.classList.contains('live') && inView(c))
    || all.find(inView) || all.find(c => c.classList.contains('selected')) || all.find(c => c.classList.contains('live'));
  const card = el && el.closest('.svc-card');
  if (!el || !card) return null;
  return { id: card.dataset.id, index: el.dataset.index, offset: el.getBoundingClientRect().top - hr.top };
}
function restoreSlideAnchor(a) {
  const host = document.getElementById('svc-stack-list');
  if (!a || !host) return;
  const card = [...host.querySelectorAll('.svc-card')].find(c => c.dataset.id === a.id);
  const el = card && [...card.querySelectorAll('.svc-slide')].find(c => c.dataset.index === a.index);
  if (!el) return;
  host.scrollTop += el.getBoundingClientRect().top - host.getBoundingClientRect().top - a.offset;
}
function applyView(paint = true) {
  const saved = localStorage.getItem('kairo-svc-scale');
  const size = saved ? parseInt(saved, 10) : threeAcross();
  if (!saved) watchThreeAcross();
  const view = slideView();
  document.getElementById('svc-stack-view')?.setAttribute('data-view', view);
  document.querySelectorAll('#svc-stack-list .svc-slides-grid').forEach(g => {
    g.style.setProperty('--svc-card', size + 'px');
  });
  document.querySelectorAll('#svc-view-chips .ts-chip').forEach(b =>
    b.classList.toggle('active', b.dataset.view === view));
  // One slider, two jobs: the thumbnail width in Grid, the text size in Text.
  const textSize = parseInt(localStorage.getItem('kairo-svc-text') || '15', 10);
  document.querySelectorAll('#svc-stack-list .svc-slides-text').forEach(t => t.style.setProperty('--svc-text', textSize + 'px'));
  const slider = document.getElementById('svc-scale');
  if (slider) {
    const text = view === 'text';
    slider.min = text ? '11' : '90';
    slider.max = text ? '30' : '360';
    slider.step = text ? '1' : '10';
    slider.title = text ? 'Text size' : 'Slide size';
    slider.setAttribute('aria-label', slider.title);
    const want = text ? textSize : size;
    if (Number(slider.value) !== want) slider.value = want;
  }
  // paintLookLayers bakes its scale calc into fixed pixel values at paint
  // time — it doesn't stay relative to --svc-card afterward. Without this,
  // dragging the slider resized every card's box but left already-painted
  // thumbnail text at whatever size it was first painted at, so text and
  // card size drifted out of sync instead of the text scaling WITH the
  // slider like the rest of the thumbnail. Repainting here (not just after
  // a fresh renderStack rebuild) is what makes that live.
  if (paint) repaintSlidePreviews();
}

// Paints the thumbnails on view now, those a screenful either side over the next frames, and the rest as they scroll near:
// painting a screenful either side in the click that opened a deck held the window for 50 to 70 ms. One watcher and one
// line of waiting thumbnails per scrolling list, replaced at each repaint.
const paintWaits = new WeakMap();
const PAINT_MS = 5;   // of each frame, so what is moving on screen stays smooth
function paintNearView(list, thumbs, paint) {
  paintWaits.get(list)?.stop();
  if (typeof IntersectionObserver !== 'function') return thumbs.forEach(paint);
  const line = [];
  let frame = 0;
  const step = () => {
    frame = 0;
    for (const t0 = performance.now(); line.length && performance.now() - t0 < PAINT_MS;) paint(line.shift());
    if (line.length) frame = requestAnimationFrame(step);
  };
  const soon = (t) => { line.push(t); frame ||= requestAnimationFrame(step); };
  const watch = new IntersectionObserver(entries => entries.forEach(e => {
    if (!e.isIntersecting) return;
    watch.unobserve(e.target);
    soon(e.target);
  }), { root: list, rootMargin: '100% 0px' });
  paintWaits.set(list, { stop: () => { watch.disconnect(); cancelAnimationFrame(frame); } });
  // Every place is read before anything is painted, so the page is laid out once.
  const view = list.getBoundingClientRect();
  const places = thumbs.map(t => {
    const r = t.getBoundingClientRect();
    const near = (by) => r.height > 0 && r.bottom > view.top - by && r.top < view.bottom + by;
    return near(0) ? paint : near(view.height) ? soon : (el) => watch.observe(el);
  });
  thumbs.forEach((t, k) => places[k](t));
}

// Actually invokes paintLookLayers for every thumbnail slideCard tagged
// with pending paint info (see its own comment) — split out from
// renderStack so applyView can also call it live when the size slider or
// Grid/List toggle changes, not just once per full rebuild.
//
// ROOT CAUSE of the top-bar-disappearing bug (see the diagnostic block in
// app.js and the .top-bar comment in styles.css): this used to call the
// FULL renderStack() here once a translation resolved. A playlist whose
// many slides all need a first-time translation gets that many separate
// async completions, each firing independently — and renderStack() tears
// down and rebuilds the ENTIRE stack (every expanded card, every slide)
// just to update the one thumbnail whose translation actually arrived.
// With 181 slides open, real logs showed 40+ full rebuilds in under two
// seconds, ~100-160ms of blocking main-thread work each, back-to-back —
// long enough to starve the compositor and leave .top-bar's GPU layer
// stuck mid-paint. repaintSlidePreviews() re-paints every existing
// thumbnail in place (no teardown/rebuild) and is what applyView() already
// uses for the same "just refresh what's visible" case — cheap enough to
// call on every single translation as it trickles in.
function repaintSlidePreviews() {
  const list = document.getElementById('svc-stack-list');
  if (list) paintNearView(list, [...list.querySelectorAll('.svc-slide-preview')].filter(p => p.__pendingPaint), paintSlidePreview);
}
// The design a slide is drawn with: its own when it was made whole (a scene), else its theme.
function slideLook(item, s, i) {
  return s.isScene ? { layers: s.layers || [], ...(s.canvasSize ? { canvasSize: s.canvasSize } : {}) } : withOwnCanvas(slideThemeLook(s, item) || themeForItem(item), item, i);
}
// What a slide's thumbnail shows, for any size: its design, this slide's own changes to it, and its words.
function slidePicture(item, s, i) {
  // A scene slide (s.layers — a ProPresenter import preserved
  // as-authored, see slidesFor's 'slides' case) has no shared item
  // theme to apply at all; themeForItem(item) would be either the
  // wrong theme or nothing. Same convention Full-scale Edit's own
  // thumbnail painter already uses for this (renderItemSlidesList).
  return {
    look: slideLook(item, s, i), style: s.isScene ? {} : (item.slideStyles?.[i] || {}),
    verseText: shownText(s), referenceText: s.reference || '', song: item.type === 'song',
  };
}
// A thumbnail already painted with the same picture at the same size is left as it is: painting one takes several
// milliseconds, and a redraw of the stack asks for every one on view.
let fontsArrived = 0;
function paintSlidePreview(preview) {
  const { item, s, i, label } = preview.__pendingPaint;
  const { look, style, ...content } = slidePicture(item, s, i);
  content.translatedText = getTranslatedText(item, s, () => repaintSlidePreviews());
  const painted = KairoKeyedList.text([preview.clientWidth, preview.clientHeight, fontsArrived, look, style, content]);
  if (preview.__painted === painted) return;
  preview.__painted = painted;
  paintLookLayers(preview, look, style, content, { hideReference: true, still: true }); // a slide card shows the slide as it settles, not its reveal
  // Its words are fitted once more on the next frame: hidden by then, they were measured with no size.
  requestAnimationFrame(() => { if (!preview.clientWidth) preview.__painted = null; });
  if (label) preview.appendChild(label);
  markClipped(preview);
}

// A slide thumbnail whose words run past a text box's edges (cut off on screen) gets a small
// "Text doesn't fit" tag (top left, opposite the LIVE badge). Measured once drawn and again when fonts have loaded (a late font changes the fit).
const CLIP_ICON = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h7"/><path d="M17 15v6M14.5 18.5 17 21l2.5-2.5"/></svg>';
function clipCheck(host) {
  // Not laid out yet (a collapsed section, a card still sizing): nothing to measure.
  if (!host.isConnected || !host.clientWidth) return;
  const over = !!host.dataset.over || !!host.querySelector('[data-over]') || [...host.querySelectorAll('.svc-canvas-text:not([data-decor])')].some(t =>
    t.style.height && t.clientHeight > 0 && (t.scrollHeight > t.clientHeight * 1.08 + 2 || t.scrollWidth > t.clientWidth * 1.08 + 2));
  let tag = host.querySelector(':scope > .clip-tag');
  if (over && !tag) {
    tag = document.createElement('span');
    tag.className = 'clip-tag';
    tag.title = 'Some of this slide\u2019s words run past their box, so part of them won\u2019t show. Shorten the text or make it smaller.';
    tag.innerHTML = CLIP_ICON + '<span>Text doesn\u2019t fit</span>';
    host.appendChild(tag);
  } else if (!over) tag?.remove();
}
// Measured again whenever the thumbnail is shown or resized (a grid hidden behind the editor has
// no size to measure until it is back).
const clipSizes = typeof ResizeObserver === 'function' ? new ResizeObserver(entries => entries.forEach(e => {
  if (!e.target.isConnected) clipSizes.unobserve(e.target); else clipCheck(e.target);
})) : null;
function markClipped(host) {
  host.classList.add('clip-checked');
  clipSizes?.observe(host);
  requestAnimationFrame(() => clipCheck(host));
  // Again while the slide's fonts settle (a web font arriving late changes the fit).
  for (const ms of [600, 2000]) setTimeout(() => clipCheck(host), ms);
}
// A web font that arrives after the slides were drawn changes how the words fit: check again.
document.fonts?.addEventListener?.('loadingdone', () => {
  fontsArrived++;   // the next redraw paints the thumbnails again, in the font they were waiting for
  requestAnimationFrame(() => document.querySelectorAll('.clip-checked').forEach(clipCheck));
});

// One slide painted the way the slide grid paints it (the same look, per-slide
// styles and layers), for any host that is attached and sized. Used by
// Video director mode's media bin, so its tiles are real thumbnails.
function paintSlideThumb(host, item, s, i) {
  if (s.image) {
    host.innerHTML = '';
    host.style.backgroundImage = cssUrl(s.image);
    host.style.backgroundRepeat = 'no-repeat';
    host.style.backgroundPosition = 'center';
    host.style.backgroundSize = item.fit === 'fill' ? '100% 100%' : (item.fit || 'contain');
    return;
  }
  const look = s.isScene ? { layers: s.layers || [], ...(s.canvasSize ? { canvasSize: s.canvasSize } : {}) } : withOwnCanvas(slideThemeLook(s, item) || themeForItem(item), item, i);
  const style = s.isScene ? {} : (item.slideStyles?.[i] || {});
  paintLookLayers(host, look, style, {
    verseText: shownText(s), referenceText: s.reference || '', song: item.type === 'song',
    translatedText: getTranslatedText(item, s, () => { if (host.isConnected) paintSlideThumb(host, item, s, i); }),
  }, { hideReference: true, still: true }); // a slide card shows the slide as it settles, not its reveal
}

// ── Wiring ──────────────────────────────────────────────────────────────
let inited = false;
// Output transition (Fade/Slide/Cut + speed) — display-level, not per-
// theme (see display.html's outputAnimation and its own comment there),
// so this quick picker lives in the monitor's header (beside Main) instead
// of requiring a trip into Theme Studio to change how the WHOLE output
// transitions. Persisted through the existing /api/settings store; the
// POST there broadcasts live to display.html, so a change here takes
// effect on the real output immediately, no reload.
function initOutputTransitionPicker() {
  const picker = document.getElementById('rs-anim-picker');
  const speedInput = document.getElementById('rs-anim-speed');
  if (!picker || !speedInput) return;

  // Fade or Slide clicked: its length floats under it as chips, gone once one is picked (or on a
  // click elsewhere, Escape); a cut has none.
  const chips = document.getElementById('rs-anim-speed-row');
  const showChips = (show) => chips?.classList.toggle('hidden', !show);
  document.addEventListener('click', (e) => { if (chips && !chips.classList.contains('hidden') && !chips.contains(e.target) && !picker.contains(e.target)) showChips(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') showChips(false); });

  function setActive(anim) {
    picker.querySelectorAll('.ts-align-btn').forEach(b => b.classList.toggle('active', b.dataset.anim === anim));
    if (anim === 'cut') showChips(false);
  }
  // Quick / Normal / Slow; a value saved before (any length) shows as the nearest.
  const showDuration = (value) => {
    const opts = [...speedInput.querySelectorAll('[data-speed]')];
    const nearest = opts.reduce((a, b) => (Math.abs(b.dataset.speed - value) < Math.abs(a.dataset.speed - value) ? b : a), opts[0]);
    opts.forEach(o => o.classList.toggle('active', o === nearest));
  };
  showDuration(1);

  // If the operator touches the picker before this initial fetch
  // resolves, its own POST already applied the real change — the fetch
  // landing after that would otherwise visually revert the UI back to
  // the stale value it fetched at load, even though the persisted
  // setting itself is still correct.
  let userTouched = false;
  fetchServerSettings().then(s => {
    if (userTouched) return;
    setActive(s.outputAnimation || 'cut');
    if (typeof s.outputAnimationSpeed === 'number' && s.outputAnimationSpeed > 0) showDuration(s.outputAnimationSpeed);
  }).catch(() => { if (!userTouched) setActive('cut'); });

  picker.addEventListener('click', (e) => {
    const btn = e.target.closest('.ts-align-btn');
    if (!btn) return;
    userTouched = true;
    setActive(btn.dataset.anim);
    showChips(btn.dataset.anim !== 'cut');
    KairoTransitions.words({ animation: btn.dataset.anim });
  });

  speedInput.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-speed]');
    if (!btn) return;
    userTouched = true;
    const value = parseFloat(btn.dataset.speed);
    showDuration(value);
    showChips(false);
    KairoTransitions.words({ speed: value });
  });
}

function initService() {
  if (inited) return;
  inited = true;
  initOutputTransitionPicker();

  loadAll();
  syncPlaylistsFromDisk();
  // English under native-language songs: the file is read once, and the slides drawn again when it arrives.
  window.KairoSongTranslations?.load().then((store) => { if (store && typeof renderStack === 'function') renderStack(); });
  loadInstalledMtLangs(); // fire-and-forget — warms effectiveTranslateTo's single-language fallback

  // Bible is the default landing view and nothing ever calls
  // showCenterView('bible') to arrive there (it's just already showing in
  // the static HTML) — so without this, updateMediaBinVisibility never
  // runs until the operator happens to switch tabs at least once, and the
  // Media Bin toggle button's very first click flips mediaBinUserHidden
  // from its already-correct default straight into "hidden", with no
  // visible change (it started hidden in the HTML either way) to explain
  // why nothing happened. Sync the real DOM state up front instead.
  updateMediaBinVisibility();

  // Double-click the open playlist's name to rename it; the Playlists block above switches between them.
  document.getElementById('playlist-switcher')?.addEventListener('dblclick', () => startRenamingSwitcher());
  renderPlaylistSwitcher();

  if (typeof loadHymnBank === 'function') {
    loadHymnBank().then(n => { if (n) console.log(`[Songs] imported bank loaded: ${n} songs`); });
  }
  loadSongLibrary();

  // The only way back to the Bible/Live Queue view once a playlist/slides
  // section is open was closing the whole playlist — no obvious exit while
  // actually inside one. Mirrors Slides/Songs/Theme Studio as an
  // always-visible top-bar control rather than something buried in the
  // playlist toolbar.
  document.getElementById('bible-btn')?.addEventListener('click', () => closeStack());
  document.getElementById('slides-btn')?.addEventListener('click', () => openStack());
  document.getElementById('timer-btn')?.addEventListener('click', showTimerLibrary);
  document.getElementById('songs-btn')?.addEventListener('click', showSongsLibrary);
  document.getElementById('media-btn')?.addEventListener('click', showMediaLibrary);
  document.getElementById('hymn-search')?.addEventListener('input', e => renderHymnList(e.target.value));
  // Each search box with a clear button: the button shows while there is text, and empties the box the way typing would.
  document.querySelectorAll('.cs-search-clear[data-clears]').forEach((btn) => {
    const input = document.getElementById(btn.dataset.clears);
    if (!input) return;
    const sync = () => { btn.style.display = input.value ? 'flex' : 'none'; };
    input.addEventListener('input', sync);
    btn.addEventListener('click', () => { input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); input.focus(); sync(); });
  });
  document.getElementById('song-import-btn')?.addEventListener('click', (e) => openSongImportPopover(e.currentTarget));
  document.getElementById('bible-theme-btn')?.addEventListener('click', (e) => openBibleThemePopover(e.currentTarget));

  // ── Media tab wiring ─────────────────────────────────────────────────
  document.getElementById('media-add-folder-btn')?.addEventListener('click', (e) => pickMediaFolder(e.currentTarget));
  const mediaUploadInput = document.getElementById('media-upload-file');
  document.getElementById('media-upload-btn')?.addEventListener('click', () => mediaUploadInput?.click());
  mediaUploadInput?.addEventListener('change', () => {
    uploadMediaFiles(mediaUploadInput.files);
    mediaUploadInput.value = '';
  });

  const mediaDropzone = document.getElementById('media-dropzone');
  const mediaDropHint = document.getElementById('media-dropzone-hint');
  if (mediaDropzone) {
    let dragDepth = 0;
    mediaDropzone.addEventListener('dragover', (e) => { e.preventDefault(); });
    mediaDropzone.addEventListener('dragenter', (e) => {
      e.preventDefault();
      if (!e.dataTransfer?.types?.includes('Files')) return;
      dragDepth++;
      mediaDropHint?.classList.remove('hidden');
    });
    mediaDropzone.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) mediaDropHint?.classList.add('hidden');
    });
    mediaDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      mediaDropHint?.classList.add('hidden');
      if (e.dataTransfer?.files?.length) uploadMediaFiles(e.dataTransfer.files);
    });
  }

  // Transport — remote-controls the display's media <video>; see
  // display.html's applyMediaControl and the server's /api/service/media-control.
  document.getElementById('media-play-btn')?.addEventListener('click', () => {
    const icon = document.getElementById('media-play-icon');
    // The icon already reflects real state via onMediaStatus; use its
    // current glyph to decide which way to toggle rather than tracking a
    // separate local "is playing" flag that could drift out of sync.
    const isPaused = icon?.innerHTML.includes('polygon');
    mediaControl(isPaused ? 'play' : 'pause');
  });
  let mediaMutedLocal = false;
  document.getElementById('media-mute-btn')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    mediaMutedLocal = !mediaMutedLocal;
    btn.classList.toggle('active', mediaMutedLocal);
    const asked = mediaMutedLocal;
    // Not taken by the output: the button goes back (unless it was pressed again meanwhile).
    mediaControl(asked ? 'mute' : 'unmute').then((ok) => {
      if (!ok && mediaMutedLocal === asked) { mediaMutedLocal = !asked; btn.classList.toggle('active', mediaMutedLocal); }
    });
  });
  // Repeat: applies to the video on screen now and is kept for that file (service_media_library.js).
  document.getElementById('media-loop-btn')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const on = !btn.classList.contains('active');
    btn.classList.toggle('active', on);
    if (liveMediaSrc) setMediaLoops(liveMediaSrc, on);
    mediaControl('loop', on);
  });
  const mediaSeekInput = document.getElementById('media-seek');
  mediaSeekInput?.addEventListener('mousedown', () => { mediaSeeking = true; });
  mediaSeekInput?.addEventListener('touchstart', () => { mediaSeeking = true; });
  mediaSeekInput?.addEventListener('change', () => {
    const duration = Number(mediaSeekInput.dataset.duration || 0);
    if (duration > 0) mediaControl('seek', (Number(mediaSeekInput.value) / 1000) * duration);
    mediaSeeking = false;
  });
  const mediaVolumeBar = document.getElementById('media-volume');
  try { const v = parseInt(localStorage.getItem('kairo-media-volume') || '', 10); if (v >= 0 && v <= 100 && mediaVolumeBar) mediaVolumeBar.value = String(v); } catch {}
  mediaVolumeBar?.addEventListener('input', (e) => {
    try { localStorage.setItem('kairo-media-volume', e.target.value); } catch {}
    mediaControl('volume', Number(e.target.value) / 100);
  });

  // Folder-level "+": creates a new playlist, Explorer-style — appears
  // immediately with an editable name rather than behind a naming dialog.
  // Jumps straight to its (empty) stack view afterward, ready for
  // "+ Add content", rather than staring at the Bible/Live Queue view.
  document.getElementById('svc-add-menu-btn')?.addEventListener('click', () => {
    const p = createPlaylist('New Playlist');
    switchPlaylist(p.id);
    openStack();
    startRenamingSwitcher();
  });

  // Content-level "+": adding songs/slides/scripture/images only makes
  // sense once you're inside a playlist, so it lives on the stack view's
  // own toolbar rather than duplicated at the folder level.
  document.getElementById('svc-add-section-btn')?.addEventListener('click', (e) => openAddContentPopover(e.currentTarget));

  // Keyword search across every slide's text in the current playlist —
  // see slideSearchQuery's own declaration and slideCard()'s use of it
  // for how the actual matching/highlighting works. This wiring just
  // owns the input itself: debounced re-render, auto-expand any section
  // with a match, scroll+flash the first one, keep the count/clear-button
  // in sync.
  {
    const searchInput = document.getElementById('svc-slide-search');
    const clearBtn    = document.getElementById('svc-slide-search-clear');
    const countEl     = document.getElementById('svc-slide-search-count');
    let searchDebounce = null;

    const runSearch = () => {
      slideSearchQuery = (searchInput.value || '').trim().toLowerCase();
      clearBtn.style.display = slideSearchQuery ? '' : 'none';
      if (!slideSearchQuery) { countEl.textContent = ''; renderStack(); return; }

      // A match inside a collapsed section is invisible until expanded.
      // Sections stay single-open by design elsewhere (expandOnly, see
      // its own comment on the re-render cost of more than one open card
      // at once) — auto-open only the FIRST item with a match, same as
      // clicking its chevron, rather than forcing every matching section
      // open at once.
      let matchCount = 0;
      let firstMatchItemId = null;
      (service?.items || []).forEach(item => {
        const n = slidesFor(item).filter(s =>
          (s.text || '').toLowerCase().includes(slideSearchQuery)).length;
        matchCount += n;
        if (n && firstMatchItemId == null) firstMatchItemId = item.id;
      });
      if (firstMatchItemId != null) expandOnly(firstMatchItemId);
      countEl.textContent = matchCount
        ? `${matchCount} match${matchCount === 1 ? '' : 'es'}`
        : 'No matches';

      renderStack();

      const first = document.querySelector('#svc-stack-list .svc-slide.search-match');
      if (first) {
        first.scrollIntoView({ block: 'center', behavior: 'smooth' });
        first.classList.add('search-match-flash');
        setTimeout(() => first.classList.remove('search-match-flash'), 900);
      }
    };

    searchInput?.addEventListener('input', () => {
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(runSearch, 150);
    });
    clearBtn?.addEventListener('click', () => {
      searchInput.value = '';
      runSearch();
      searchInput.focus();
    });
  }

  // Hidden input used for the quick "Import file…" path from the add-menu.
  let quickFileInput = document.getElementById('quick-import-file');
  if (!quickFileInput) {
    quickFileInput = document.createElement('input');
    quickFileInput.type = 'file';
    quickFileInput.id = 'quick-import-file';
    quickFileInput.accept = '.txt,.md,.rtf,.doc,.docx,.pdf,.pptx,.pro6,.pro,.pro7,.probundle,.proplaylist,.json';
    quickFileInput.style.display = 'none';
    document.body.appendChild(quickFileInput);
  }
  quickFileInput.addEventListener('change', () => {
    const f = quickFileInput.files?.[0];
    quickFileInput.value = '';
    // Set right before .click() by whichever quick-import trigger opened
    // the native file picker (Slides' add-menu, or the Songs tab's own
    // "+ Add song" — see openAddContentPopover/openSongImportPopover)
    // — one shared hidden input, so this is the only way its change
    // handler knows which destination the pick was actually for.
    if (f) quickImportFile(f, quickFileInput.dataset.destination || 'playlist');
  });

  const fileInput = document.getElementById('svc-image-file');
  fileInput?.addEventListener('change', async () => {
    const files = [...(fileInput.files || [])];
    fileInput.value = '';
    const target = replaceImageTarget; replaceImageTarget = null;
    // Replacing the current image (from the full-edit inspector's own
    // "Replace image…" button) is a direct in-place swap, not a new
    // section — no confirm dialog needed. `target` (set at click time)
    // says exactly which image to swap: an 'image'-type item's own `src`,
    // or one specific block within a 'slides'-type item (which can now
    // hold several image blocks from a ProPresenter import).
    const replacing = !!target;
    for (const f of files) {
      const src = await readImage(f);
      if (!src) continue;
      if (target && target.item.type === 'image') {
        target.item.src = src; saveService(); renderFullEdit(); renderStack();
      } else if (target && target.blockIndex != null) {
        const block = target.item.blocks[target.blockIndex];
        // imageFileName: the announcement-follower's fallback trigger
        // phrase when no custom label is set — see imageTriggerPhrase.
        if (block) { block.image = src; block.imageFileName = f.name; saveService(); renderFullEdit(); renderStack(); }
      } else {
        openAddConfirm({ id: uid('img'), type: 'image', title: f.name.replace(/\.[^.]+$/, ''), src }, {});
        break; // multi-select: confirm the first, add the rest after
      }
    }
    if (!replacing && files.length > 1) {
      // Remaining files get the same playlist/theme once the operator
      // confirms the first — queued so the dialog isn't shown N times.
      pendingExtraImages = files.slice(1);
    }
  });

  // Fallback import dialog
  document.getElementById('close-import')?.addEventListener('click', closeImport);
  document.getElementById('import-cancel')?.addEventListener('click', closeImport);
  document.querySelector('#import-modal .modal-overlay')?.addEventListener('click', closeImport);
  document.getElementById('import-file-btn')?.addEventListener('click', () => document.getElementById('import-file')?.click());
  document.getElementById('import-file')?.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) importFileIntoDialog(f);
  });
  document.getElementById('import-text')?.addEventListener('input', typedOverImport);
  document.getElementById('import-confirm')?.addEventListener('click', confirmImport);

  // Add / import confirmation dialog
  document.getElementById('close-add-confirm')?.addEventListener('click', cancelAddConfirm);
  document.getElementById('ac-cancel')?.addEventListener('click', cancelAddConfirm);
  document.querySelector('#add-confirm-modal .modal-overlay')?.addEventListener('click', cancelAddConfirm);
  document.getElementById('ac-confirm')?.addEventListener('click', confirmAddConfirm);
  document.getElementById('ac-ref')?.addEventListener('input', onAddScriptureInput);
  document.getElementById('ac-ref')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); onAddScriptureEnter(); } });
  document.getElementById('ac-version')?.addEventListener('change', () => { if (document.getElementById('ac-ref')?.value.trim()) lookUpAddScripture(); });
  document.getElementById('ac-title')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); confirmAddConfirm(); } });
  // Sermon slides from notes
  document.getElementById('close-sermon-slides')?.addEventListener('click', closeSermonSlidesDialog);
  document.getElementById('ss-cancel')?.addEventListener('click', closeSermonSlidesDialog);
  document.querySelector('#sermon-slides-modal .modal-overlay')?.addEventListener('click', closeSermonSlidesDialog);
  document.getElementById('ss-make')?.addEventListener('click', makeSermonSlidesFromNotes);
  document.getElementById('ss-file-btn')?.addEventListener('click', () => document.getElementById('ss-file')?.click());
  document.getElementById('ss-file')?.addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) chooseSermonNotesFile(f);
  });
  document.getElementById('ss-notes')?.addEventListener('input', () => { if (ssFile && ssFile.outline) { ssFile = null; setSermonSlidesHint(); } });
  // The outline as a sermon deck, into the chosen playlist and straight into the slide editor:
  // its slides on the left, its look and contents under the Look tab (sermon_slides_ui.js).
  document.getElementById('ac-sermon-make')?.addEventListener('click', () => {
    if (!acDraft || !acDraft.outline) return;
    acDraft.onDone?.();
    const { item, outline, layout, kit, colors, style, photo } = acDraft;
    // Named as typed; left as it came (the file's name, or its first words), the sermon's own title says more.
    const typed = document.getElementById('ac-title')?.value.trim();
    const title = (typed && typed !== item.title ? typed : window.KairoSermonSlides.notesTitle(outline)) || typed || item.title || 'Sermon slides';
    const target = chosenPlaylist();
    closeAddConfirm();
    const { sermon, blocks } = window.KairoSermonSlides.newDeck(outline, { ...window.KairoSermonSlides.lastChoice(), layout, kit, colors, style, photo });
    window.KairoSermonSlides.remember?.(sermon);
    item.title = title;
    item.type = 'slides';
    item.blocks = blocks;
    item.sermon = sermon;
    item.themeId = null;
    delete item.linesPerSlide;
    commitItem(target, item);
    if (typeof openItemStyleEditor === 'function') openItemStyleEditor(item.id, 0); else openFullEdit(item.id);
  });
  document.getElementById('ac-structure-paragraph')?.addEventListener('click', () => { setAcStructureMode('paragraph'); window.KairoImportMap.redraw(); });
  document.getElementById('ac-structure-lines')?.addEventListener('click', () => { setAcStructureMode('lines'); window.KairoImportMap.redraw(); });

  // Stack view
  document.getElementById('svc-view-chips')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.ts-chip');
    if (!btn) return;
    const before = slideView();
    // The control is a box of two buttons with a drawer under it. One click on either button switches to that
    // view and shows the size slider with it; a click on the view already chosen shows or hides the slider.
    const pop = document.getElementById('svc-size-pop');
    const chips = document.getElementById('svc-view-chips');
    const showDrawer = (on) => { if (pop) { pop.hidden = !on; chips.classList.toggle('drawer-open', on); } };
    if (btn.dataset.view === before) { showDrawer(!!pop && pop.hidden); return; }
    showDrawer(true);
    const anchor = slideAnchor();
    localStorage.setItem('kairo-svc-view', btn.dataset.view);
    if (slideView() !== before) {
      // Text view is for seeing everything at once: every file opens (each can still be closed).
      if (slideView() === 'text') (service?.items || []).forEach((i) => expanded.add(i.id));
      renderStack();
    }
    applyView();
    restoreSlideAnchor(anchor);
    requestAnimationFrame(() => restoreSlideAnchor(anchor));   // once the thumbnails have painted and settled
  });
  document.addEventListener('click', (e) => {
    const pop = document.getElementById('svc-size-pop');
    if (pop && !pop.hidden && !e.target.closest('#svc-view-chips')) { pop.hidden = true; document.getElementById('svc-view-chips')?.classList.remove('drawer-open'); }
  });
  document.getElementById('svc-scale')?.addEventListener('input', (e) => {
    localStorage.setItem(slideView() === 'text' ? 'kairo-svc-text' : 'kairo-svc-scale', e.target.value);
    applyView();
  });

  // Full-edit view
  document.getElementById('svc-back-to-stack')?.addEventListener('click', closeFullEdit);
  // Save for a slide that is up: at the right end of the header row, before Actions (live_edit.js).
  const flowSave = window.KairoLiveEdit.saveButton('slide');
  flowSave.id = 'svc-save-btn';
  document.querySelector('#svc-fullscreen .svc-header-right')?.prepend(flowSave);
  window.addEventListener('kairo-live-changed', () => window.KairoLiveEdit.drop('slide', (key) => { const [, id, at] = key.split(':'); return slideIsOnScreen(id, Number(at)); }));
  document.getElementById('svc-actions-btn')?.addEventListener('click', (e) => openFullEditActions(e.currentTarget));
  // On the Slides view Space and ↓ / ↑ also step the live slide (← and → do it from every tab: app_range.js). Only a slide
  // that is live moves: with nothing up they do nothing, as Next does.
  document.addEventListener('keydown', (e) => {
    const stackOpen = !document.getElementById('svc-stack-view')?.classList.contains('hidden');
    const fsOpen = !document.getElementById('svc-fullscreen')?.classList.contains('hidden');
    if (!stackOpen && !fsOpen) return;
    if (e.defaultPrevented || liveKeysBlocked(e.target)) return;
    // In Director mode Space is Send (the staged slide or input goes to the screen), here too:
    // the arrow keys still move the slides.
    if (e.key === ' ' && typeof isDirectorOn === 'function' && isDirectorOn()) return;
    const dir = e.key === 'ArrowDown' || e.key === ' ' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    if (liveSlideKey) advanceLiveSlide(dir);
  });

  // Multi-select for the playlist sidebar — Cmd/Ctrl+A selects every item
  // in the current playlist, Delete/Backspace removes whatever's selected
  // (one confirm for the whole batch, not one per item), Escape clears it.
  // Gated off while Theme Studio is open since it owns the same shortcuts
  // for its own layer list (see app.js) — only one "select all" makes
  // sense for whichever surface is actually in front.
  document.addEventListener('keydown', (e) => {
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.target.isContentEditable) return;
    if (window.KairoThemeStudio?.isOpen?.()) return;
    if (!service || !service.items.length) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      selectedItemIds = new Set(service.items.map(i => i.id));
      renderSidebar();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedItemIds.size) {
      e.preventDefault();
      const ids = [...selectedItemIds];
      const message = ids.length === 1
        ? `Remove "${service.items.find(i => i.id === ids[0])?.title || '(untitled)'}" from this playlist?`
        : `Remove ${ids.length} items from this playlist?`;
      confirmDeletePopover(document.getElementById('svc-items-list'), message, (o) => {
        removeItems(ids, o);
        selectedItemIds.clear();
      }, { offerDefault: ids.some(id => defaultCopyId(id)) });
    } else if (e.key === 'Escape' && selectedItemIds.size) {
      e.preventDefault();   // this Esc cleared the selection: Director mode's Esc must not also clear staging
      selectedItemIds.clear();
      renderSidebar();
    }
  });

  // Same select-all/copy/paste/delete gesture as the sidebar above, but for
  // slides within whichever of the three slide surfaces is currently
  // showing (Quick Edit, Full-scale edit/item mode, or the Stack view's
  // one expanded card — expanded is single-open, see expandOnly's comment,
  // so there's at most one to resolve here). Item mode is deliberately
  // included even though it shares Theme Studio's modal (window.
  // KairoThemeStudio.isOpen() would say "open" for both) — isOpen() here
  // is the item-mode-specific flag, so this never fires during normal
  // theme editing, only Full-scale edit.
  function slidesOnView() {
    if (window.KairoThemeStudio?.isOpen?.() || window.KairoItemStyleEditor?.isOpen?.()) return false;
    return ['svc-stack-view', 'svc-fullscreen'].some((id) => document.getElementById(id)?.checkVisibility());
  }
  function activeSlideSurfaceItem() {
    if (window.KairoItemStyleEditor?.isOpen?.()) return window.KairoItemStyleEditor.getItem?.() || null;
    const fsOpen = !document.getElementById('svc-fullscreen')?.classList.contains('hidden');
    if (fsOpen) return activeItem();
    const stackOpen = !document.getElementById('svc-stack-view')?.classList.contains('hidden');
    if (stackOpen && expanded.size) return service?.items.find(it => expanded.has(it.id)) || null;
    return null;
  }
  document.addEventListener('keydown', (e) => {
    // Guards against hijacking normal text copy/paste while actually
    // editing a Quick Edit slide's contenteditable — only engage when the
    // click/focus target is the row/thumbnail itself, not text inside it.
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.target.isContentEditable) return;
    // ⌘Z / Ctrl+Z puts back deleted slides, while the slides are what's on view (no open deck needed), and a removed item from any tab.
    const undoing = (e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z';
    if (undoing && (undoInQuickEdit() || (canUndoSlideDelete() && (canUndoRemoval() ? !window.KairoItemStyleEditor?.isOpen?.() : slidesOnView()) && (undoSlideDelete(), true)))) return e.preventDefault();
    const item = activeSlideSurfaceItem();
    if (!item) return;
    // The slide editor has its own keys (theme_studio_item_mode.js), so they don't fight its layers'.
    if (window.KairoItemStyleEditor?.isOpen?.() && e.key !== 'Escape') return;
    const mod = e.metaKey || e.ctrlKey;
    const slides = slidesFor(item);
    if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault();
      selectAllSlidesFor(item);
      rerenderActiveSlideSurface(item);
    } else if (mod && e.key.toLowerCase() === 'c' && selectedSlideIndices.size) {
      e.preventDefault();
      copySlides(item, selectedSlideIndices);
    } else if (mod && e.key.toLowerCase() === 'v' && slideClipboard) {
      e.preventDefault();
      const after = lastClickedSlideIndex ?? (slides.length - 1);
      pasteSlides(item, after);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedSlideIndices.size) {
      e.preventDefault();
      const indices = [...selectedSlideIndices];
      const message = indices.length === 1 ? 'Remove this slide?' : `Remove ${indices.length} slides?`;
      confirmDeletePopover(document.getElementById('svc-items-list'), message, () => bulkDeleteSlides(item, indices));
    } else if (e.key === 'Escape' && selectedSlideIndices.size) {
      e.preventDefault();   // this Esc cleared the selection: Director mode's Esc must not also clear staging
      clearSlideSelection();
      rerenderActiveSlideSurface(item);
    }
  });
  function rerenderActiveSlideSurface(item) {
    if (window.KairoItemStyleEditor?.isOpen?.()) window.KairoItemStyleEditor.refreshSlides?.(item.id);
    else if (!document.getElementById('svc-fullscreen')?.classList.contains('hidden')) renderFullEdit();
    else renderStack();
  }

  applyView();
  renderSidebar();
}
