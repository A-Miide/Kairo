
'use strict';

// ── Monitor: what the screens are showing ─────────────────────────────────
// Every picture here is a live copy of a screen's own page — display.html?output=<id>&monitor=1, the exact page that
// screen runs, so its theme and its own layers (e.g. a screen that only carries the timer) are what you see — drawn at
// the screen's real resolution and scaled down. The preview is one copy: Main, or the screen picked in its dropdown; to see
// and change every screen, its Screens button opens Room → Screens. A copy is loaded only while it can be seen.
const MONITOR_MAIN = { id: 'main', type: 'main', name: 'Main' };
// The page key the Main copy shows: the main screen's own output, so its theme and Output Control
// switches are what it shows ('main' is no output and showed every layer on).
const monitorPageKey = (o) => (o.type === 'main' ? PRIMARY_DISPLAY : o.id);

// The screens the preview's dropdown lists (monitor_logic.js): every screen, on or off, Monitors last.
const monitorTiles = () => window.KairoMonitor.tiles(allConfiguredOutputs(), { primaryId: PRIMARY_DISPLAY, isOn: isOutputEnabled });
const monitorOutput = (t) => (t.key === window.KairoMonitor.MAIN ? MONITOR_MAIN : t.output);

// The output's real resolution — what its page lays itself out for.
function monitorResolution(o) {
  if (o.type === 'display' || o.type === 'main') {
    const scr = (typeof outputScreenMap === 'function') ? outputScreenMap()[o.type === 'main' ? PRIMARY_DISPLAY : o.id] : null;
    if (scr?.width && scr?.height) return { w: scr.width, h: scr.height };
  }
  if (o.raw?.width && o.raw?.height) return { w: o.raw.width, h: o.raw.height };
  return { w: 1920, h: 1080 };
}

// A scaled live copy of one output. Rebuilt only when the output (or its
// resolution) changes, so it isn't reloaded on every refresh.
const _monitorScaleObservers = new WeakMap();
// The copy fits the room its box has, width and height, keeping the output's shape.
function buildMonitorFrame(o) {
  const { w, h } = monitorResolution(o);
  const fit = document.createElement('div');
  fit.className = 'monitor-frame-fit';
  const box = document.createElement('div');
  box.className = 'monitor-frame';
  box.dataset.key = `${o.id}|${w}x${h}`;
  const frame = document.createElement('iframe');
  frame.src = `/display.html?output=${encodeURIComponent(monitorPageKey(o))}&monitor=1`;
  frame.title = `${o.name} — live`;
  frame.setAttribute('tabindex', '-1');
  frame.addEventListener('load', () => frame.classList.add('loaded'), { once: true });
  frame.style.width = `${w}px`;
  frame.style.height = `${h}px`;
  box.appendChild(frame);
  fit.appendChild(box);
  const ro = new ResizeObserver(() => {
    const scale = Math.min(fit.clientWidth / w, fit.clientHeight / h) || 0;
    box.style.width = `${Math.floor(w * scale)}px`;
    box.style.height = `${Math.floor(h * scale)}px`;
    frame.style.transform = `scale(${scale})`;
  });
  ro.observe(fit);
  _monitorScaleObservers.set(box, ro);
  return fit;
}

function disposeMonitorFrames(container) {
  container?.querySelectorAll('.monitor-frame').forEach(box => { _monitorScaleObservers.get(box)?.disconnect(); });
}

// ── A copy is loaded only while it can be seen ──
// Each copy is a whole page running, so its slot is watched: out of sight (the preview collapsed or on another tab, Director
// mode, the window hidden) its page is unloaded, and it loads again when it comes back.
// The slot keeps its size, so nothing jumps.
const copySlots = new Set();
const copySeen = new WeakMap();
let copyWatcher = null;
function settleCopy(slot) {
  const want = copySeen.get(slot) === true && !document.hidden && !!slot._screen;
  const has = slot.querySelector('.monitor-frame-fit');
  if (want && !has) slot.appendChild(buildMonitorFrame(slot._screen));
  else if (!want && has) { disposeMonitorFrames(slot); has.remove(); }
}
function watchCopy(slot) {
  if (!copyWatcher) {
    copyWatcher = new IntersectionObserver(list => list.forEach(e => { copySeen.set(e.target, e.isIntersecting); settleCopy(e.target); }));
    document.addEventListener('visibilitychange', () => copySlots.forEach(s => { if (s.isConnected) settleCopy(s); else unwatchCopy(s); }));
  }
  copySlots.add(slot);
  copyWatcher.observe(slot);
}
function unwatchCopy(slot) {
  copyWatcher?.unobserve(slot);
  copySlots.delete(slot);
  disposeMonitorFrames(slot);
}
// The screen a slot shows: its old copy goes, and the new one loads as soon as the slot can be seen.
function setCopyScreen(slot, o) {
  disposeMonitorFrames(slot);
  slot.querySelector('.monitor-frame-fit')?.remove();
  slot._screen = o;
  settleCopy(slot);
}

// ── The big preview ──
// The screen it shows: Main, or the one picked in the dropdown. Kept for this session only.
let monitorShown = window.KairoMonitor.MAIN;
// The layers and overlays up now (the server's layer-state and overlays messages), for "Nothing on screen".
let screenLayers = {};
let screenOverlays = 0;

function paintPreviewEmpty() {
  const preview = document.getElementById('slide-preview');
  if (!preview) return;
  const stage = preview.dataset.stage === '1', id = preview.dataset.output;
  preview.classList.toggle('is-empty', window.KairoMonitor.nothingOnScreen(screenLayers, screenOverlays, { stage }, !!window.KairoShow?.clipsPlaying?.(id)));
  // What is up but switched off for this screen, so it isn't missing there with no reason.
  const sent = typeof sentSettings === 'function' ? sentSettings() : settings;   // as the screens have it, not an edit waiting for Save
  const style = id && !stage ? window.KairoScreens?.outputStyle(sent, id) : null;
  const layers = typeof outputLayerMap === 'function' ? outputLayerMap(sent)[id] : (sent.outputLayers || {})[id];   // with their defaults
  // Where Media waits to be switched on (an LED wall on its own background, a keyed feed): a switch for it, right here.
  const waits = !!id && !stage && !!window.KairoScreens?.mediaWaits(sent, id);
  const sw = document.getElementById('slide-preview-media-switch');
  if (sw) {
    sw.hidden = !waits;
    sw.textContent = layers?.media ? 'Hide media here' : 'Show media here';
    sw.setAttribute('aria-pressed', layers?.media ? 'true' : 'false');
  }
  const off = window.KairoMonitor.offHere(screenLayers, layers, style?.words?.hide, { stage }).filter(x => !(waits && x === 'Media'));
  const note = document.getElementById('slide-preview-off');
  if (note) { note.hidden = !off.length; note.textContent = off.length ? `Off on this screen: ${off.join(', ')}` : ''; }
}
document.getElementById('slide-preview-media-switch')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const id = document.getElementById('slide-preview')?.dataset.output;
  if (!id || typeof setOutputLayer !== 'function') return;
  setOutputLayer(id, 'media', !outputLayerMap()[id]?.media);
});
function noteLayersOnScreen(on) { screenLayers = on || {}; paintPreviewEmpty(); }
function noteOverlaysOnScreen(items) { screenOverlays = (items || []).filter(o => o && o.live).length; paintPreviewEmpty(); }

// The dropdown lists every screen; one that was taken away falls back to Main, as the picture does.
function paintScreenPicker(list, t) {
  const sel = document.getElementById('monitor-view-select');
  if (!sel) return;
  const opts = window.KairoMonitor.options(list);
  if (opts.map(o => `${o.value}|${o.label}`).join() !== [...sel.options].map(o => `${o.value}|${o.textContent}`).join()) sel.replaceChildren(...opts.map(o => new Option(o.label, o.value)));
  sel.value = t.key;
}

// Keeps the preview in step with the configured outputs (a screen assigned or changed, turned on or off).
function refreshMonitor() {
  const preview = document.getElementById('slide-preview');
  const slot = document.getElementById('slide-preview-copy');
  if (!preview || !slot) return;
  const list = monitorTiles(), t = window.KairoMonitor.bigScreen(list, monitorShown), o = monitorOutput(t), { w, h } = monitorResolution(o);
  preview.style.aspectRatio = `${w} / ${h}`;
  preview.dataset.stage = t.stage ? '1' : '';
  preview.dataset.output = monitorPageKey(o);
  // LIVE only when the picture goes somewhere: the picked screen is on, or for Main, any screen is.
  preview.dataset.off = (t.key === window.KairoMonitor.MAIN ? allConfiguredOutputs().some(isOutputEnabled) : t.live) ? '' : '1';
  const key = `${t.key}|${w}x${h}`;
  if (!slot._watched) { slot._watched = true; watchCopy(slot); }
  if (slot._key !== key) { slot._key = key; setCopyScreen(slot, o); }
  paintScreenPicker(list, t);
  paintPreviewEmpty();
}
document.getElementById('monitor-view-select')?.addEventListener('change', (e) => { monitorShown = e.target.value; refreshMonitor(); });
document.getElementById('monitor-screens-btn')?.addEventListener('click', () => window.KairoShow?.openRoom());



// Song section annotation — mirrors slide_import.js's
// own SECTION_LABEL_RE (server-side, applied at import time) so a block's
// label ("Verse 1", "Chorus", "Bridge · 2" when split across multiple
// slides) maps onto the same CSS color classes here. Kept as a separate,
// looser client-side match (not shared code with the server) since this
// only needs to classify an ALREADY-derived label for display, not detect
// one from raw scanned text.
// Cycling the label itself needs playlists/activeItemId/liveSlideKey/
// slidesFor/sendSlide, all private to service.js's own IIFE closure — this
// file (app.js) runs as a separate top-level script and can't reach into
// them directly. window.KairoService is the existing, established bridge
// for exactly this (see its own definition at the bottom of service.js —
// slidesFor/sendSlide/renderStack and friends are already exposed there
// for other app.js callers); the real implementation lives there, this is
// just the click entry point.


// The Live Queue card of what is on screen now is marked LIVE (none while a slide is up or the
// screen is clear), one verse at a time, however long its range; or, for a verse shown from a
// chapter open under its card (no card of its own), that card (owner, 2026-10-30).
function markLiveInQueue(reference) {
  currentDisplayCard?.querySelectorAll('.is-live').forEach(c => c.classList.remove('is-live'));
  if (!reference) return;
  const m = String(reference).match(/^(.+) (\d+):(\d+)$/);
  const card = currentDisplayCard?.querySelector(`[data-ref="${CSS.escape(reference)}"]`);
  if (card) card.classList.add('is-live');
  if (!card && m) currentDisplayCard?.querySelector(`.locked-verse-card.children-open[data-book="${CSS.escape(m[1])}"][data-chapter="${m[2]}"]`)?.classList.add('is-live');
}

// Whether the preview shows Scripture (not a slide or song): NDI/Syphon's text fallback follows each output's
// Scripture switch by it (app_startup.js wireNdiBridge).
let previewIsBible = false;
const isBibleVerse = (v) => !!(v && v.book && v.chapter && v.verse);

// What is on screen now as words, for the senders that draw it themselves (NDI, Syphon/Spout) and for the Live Queue's
// LIVE mark. The preview itself is a copy of the screen's own page, which gets the same message the screen does.
function noteWordsOnScreen(text, reference, image) {
  queueMicrotask(() => markLiveInQueue(reference));   // after showInViewer has placed the card
  window.KairoNativeOutputs.pushWords(image ? '' : text, reference || '', previewIsBible);
}


// The video sound: this window plays a sent video (picture and all, in the screens' own copies) so it can be heard on the
// chosen output device, and the transport bar under the preview drives it. Pictures are the copies' job.
function renderMediaPreview(src, kind, loop = true) {
  const host = document.getElementById('slide-preview-media');
  if (!host) return;
  host.innerHTML = '';
  // Output Looks — Media layer parity for NDI/Syphon (see wireNdiBridge's
  // own comment for why this call lives here specifically). `kind ===
  // 'video'` is silently skipped inside pushMedia itself (Phase 2, not this
  // change) rather than here, so a video clearing back to no-media still
  // correctly clears the native senders' Media layer too.
  window.KairoNativeOutputs?.pushMedia(kind === 'video' ? null : src);
  if (!src || kind !== 'video') return;
  const v = document.createElement('video');
  // It starts muted so autoplay is certain, then takes its sound as soon as it plays (you've just
  // clicked to send it), on the chosen output device and at the saved volume.
  const copies = window.KairoVideoCopies;
  const lighter = copies.known(src, 1280);   // it has the sound too, the small preview copy doesn't
  // One of Kairo's own backgrounds still coming down plays once it is here, over its still.
  const waits = !lighter && copies.mayWait(src);
  const coming = lighter ? null : copies.find(src, 1280);
  if (waits) { const still = copies.still(src); if (still) v.poster = still; coming.then(url => { if (v.isConnected) v.src = authedMediaUrl(url); }); }
  else { v.src = authedMediaUrl(lighter || src); if (coming) copies.lighten(v, src, coming); }
  v.autoplay = true; v.loop = loop !== false; v.muted = true; v.playsInline = true;
  try { const vol = parseInt(localStorage.getItem('kairo-media-volume') || '', 10); if (vol >= 0 && vol <= 100) v.volume = vol / 100; } catch {}
  applyMediaSink(v);
  if (!window.KairoService?.mediaMuted?.()) {
    v.addEventListener('playing', () => { v.muted = false; if (v.paused) v.muted = true; }, { once: true });
  }
  // The transport bar under the preview reads this video (see service.js's onMediaStatus).
  const report = () => window.KairoService?.onMediaStatus?.({
    kind: 'video', local: true, currentTime: v.currentTime || 0, duration: Number.isFinite(v.duration) ? v.duration : 0, paused: v.paused,
  });
  ['loadedmetadata', 'timeupdate', 'play', 'pause', 'seeked'].forEach(ev => v.addEventListener(ev, report));
  host.appendChild(v);
}

// The transport bar (mute/play/seek/volume) is normally only shown/hidden
// reactively via onMediaStatus's WS round-trip from the actual output
// display reporting what it's rendering (see service.js's setMediaTransportVisible).
// That round-trip only fires off real video events (timeupdate/play/pause/
// loadedmetadata) — clearing the layer produces none of those from a
// display that's just gone blank, so the bar was silently left showing,
// frozen at its last position, with nothing left to control. sendMediaItem
// already optimistically shows the bar the moment a video is sent, without
// waiting on that same round-trip; this is the symmetric optimistic hide.
function clearMediaPreview() {
  renderMediaPreview(null);
  window.KairoService?.setMediaTransportVisible?.(false);
}
