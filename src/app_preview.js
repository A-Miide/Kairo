'use strict';

// ── Monitor: what the outputs are showing ─────────────────────────────────
// Main — the operator's own composite preview (#slide-preview) — or, with the
// grid on, Main plus every output that's ON (an output that's off shows
// nothing, so it isn't monitored). An output is shown by a live copy of its
// real page — display.html?output=<id>&monitor=1, the exact page its screen
// runs, so its theme and its own layers (e.g. a screen that only carries the
// timer) are what you see — rendered at the output's real resolution and
// scaled down. Nothing to pick: the pop-out window always shows the grid.
const MONITOR_MAIN = { id: 'main', type: 'main', name: 'Main' };
// The page key the Main tile shows: the main screen's own output, so its theme and Output Control
// switches are what the tile shows ('main' is no output and showed every layer on).
const monitorPageKey = (o) => (o.type === 'main' ? PRIMARY_DISPLAY : o.id);

function monitorTargets() {
  const outputs = (typeof allConfiguredOutputs === 'function') ? allConfiguredOutputs() : [];
  const on = outputs.filter(o => o.type !== 'obs' && (typeof isOutputEnabled !== 'function' || isOutputEnabled(o)));
  return [MONITOR_MAIN, ...on];
}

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
// The copy fits the room its tile has, width and height, keeping the output's shape: the grid
// keeps the single preview's footprint whatever the number of outputs (owner, 2026-11-05).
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

// Keeps the Monitor in step with the configured outputs (a screen assigned or
// changed, an output turned on or off).
function refreshMonitor() {
  applyLivePreviewAspect();
  if (monitorGridActive) renderMonitorGrid();
}

function disposeMonitorFrames(container) {
  container?.querySelectorAll('.monitor-frame').forEach(box => { _monitorScaleObservers.get(box)?.disconnect(); });
}

// Grid: Main plus every output that's on, each a live copy.
let monitorGridActive = false;
// One row fills the box; with three outputs or more each row is half of it and the rest scroll.
function sizeMonitorGridRows(host) {
  const gap = parseFloat(getComputedStyle(host).rowGap) || 0;
  host.style.gridAutoRows = host.dataset.rows === 'two' ? `${Math.max(0, (host.clientHeight - gap) / 2)}px` : `${host.clientHeight}px`;
}
function renderMonitorGrid() {
  const host = document.getElementById('outputs-monitor-grid');
  if (!host) return;
  const targets = monitorTargets();
  // The same box as the single preview (owner, 2026-11-05): two tiles across at most, two rows
  // filling it, and more outputs scroll inside the box rather than shrinking the tiles.
  const preview = document.getElementById('slide-preview');
  if (preview) host.style.aspectRatio = getComputedStyle(preview).aspectRatio;
  host.style.gridTemplateColumns = targets.length > 1 ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)';
  host.dataset.rows = targets.length > 2 ? 'two' : 'one';
  sizeMonitorGridRows(host);
  if (!host._rowsObserver) { host._rowsObserver = new ResizeObserver(() => sizeMonitorGridRows(host)); host._rowsObserver.observe(host); }
  const existing = new Map([...host.children].map(tile => [tile.dataset.key, tile]));
  const tiles = targets.map(t => {
    const { w, h } = monitorResolution(t);
    const key = `${t.id}|${w}x${h}`;
    if (existing.has(key)) return existing.get(key);
    const tile = document.createElement('div');
    tile.className = 'monitor-grid-tile';
    tile.dataset.key = key;
    const header = document.createElement('div');
    header.className = 'monitor-grid-tile-header';
    header.textContent = t.name;
    tile.appendChild(header);
    tile.appendChild(buildMonitorFrame(t));
    return tile;
  });
  [...host.children].filter(t => !tiles.includes(t)).forEach(disposeMonitorFrames);
  host.replaceChildren(...tiles);
}

function setMonitorGrid(on) {
  monitorGridActive = on;
  const btn = document.getElementById('monitor-grid-toggle-btn');
  btn?.classList.toggle('active', on);
  btn?.setAttribute('aria-pressed', String(on));
  document.getElementById('outputs-monitor-grid')?.classList.toggle('hidden', !on);
  document.getElementById('slide-preview')?.classList.toggle('hidden', on);
  const showing = document.getElementById('monitor-showing');
  if (showing) showing.textContent = on ? 'All outputs' : 'Main';
  if (on) renderMonitorGrid();
  else { const g = document.getElementById('outputs-monitor-grid'); disposeMonitorFrames(g); g?.replaceChildren(); }   // stop the copies while hidden
}
document.getElementById('monitor-grid-toggle-btn')?.addEventListener('click', () => setMonitorGrid(!monitorGridActive));

// Pop the monitor out: every output that's on, Main included, as the grid
// (monitor.html) in its own normal window — title bar, resizable, movable to
// any screen. Each is the same live copy of its output's page the in-app grid
// uses, laid out at the output's resolution and scaled into its tile, so it
// looks right at any window size. One pop-out at a time.
const MONITOR_WINDOW_LABEL = 'kairo-monitor';
async function openMonitorWindow() {
  // About the size of the Settings panel (880 wide, 78% of the app's height),
  // resizable. It opens in front without taking focus, so the operator keeps
  // working in the main window; it's a normal window, not always-on-top, so
  // clicking the app brings the app forward.
  const width = Math.min(880, Math.round(window.screen.availWidth * 0.9));
  const height = Math.max(420, Math.round(window.innerHeight * 0.78));
  const tiles = monitorTargets().map(t => { const { w, h } = monitorResolution(t); return { id: monitorPageKey(t), name: t.name, w, h }; });
  const path = `/monitor.html?tiles=${encodeURIComponent(JSON.stringify(tiles))}`;
  const title = 'KAIRO Monitor';
  const WebviewWindow = window.__TAURI__?.webviewWindow?.WebviewWindow;
  if (!WebviewWindow) { window.open(path, MONITOR_WINDOW_LABEL, `width=${width},height=${height}`); return; }
  try {
    const existing = await WebviewWindow.getByLabel(MONITOR_WINDOW_LABEL);
    if (existing) { await existing.close(); await new Promise(r => setTimeout(r, 150)); }
    new WebviewWindow(MONITOR_WINDOW_LABEL, {
      url: location.origin + path, title, width, height, minWidth: 320, minHeight: 200, center: true,
      resizable: true, decorations: true, focus: false, fullscreen: false,
    });
  } catch (err) { console.warn('[KAIRO] Monitor window failed:', err); }
}
document.getElementById('monitor-popout-btn')?.addEventListener('click', openMonitorWindow);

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

let lastPreviewPaintSig = null;
// Everything renderPreviewScreen last painted, so an output-look change can
// repaint it faithfully (translation, image, timer, label) — see
// repaintPreviewWithOutputLook. Null after a clear.
let lastPreviewArgs = null;

// Long strings (embedded data-URI images, long translations) enter the paint
// signature as a full-content hash instead of verbatim: cheap to compare, and
// memoized per string so an unchanged multi-MB look costs a Map lookup rather
// than a rescan on every render.
const previewStrHash = new Map();
function hashLongString(v) {
  let h = previewStrHash.get(v);
  if (h === undefined) {
    let x = 0x811c9dc5;
    for (let i = 0; i < v.length; i++) { x ^= v.charCodeAt(i); x = Math.imul(x, 0x01000193); }
    h = `${v.length}:${(x >>> 0).toString(36)}`;
    if (previewStrHash.size > 64) previewStrHash.clear();
    previewStrHash.set(v, h);
  }
  return h;
}

// Re-apply the output's default look to whatever the preview is showing (the
// operator switched which output it monitors, or that output's theme changed).
// Content sent with its own theme stays exactly as sent.
function repaintPreviewWithOutputLook() {
  if (lastPreviewHadOwnLook || !lastPreviewArgs) return;
  const a = lastPreviewArgs;
  renderPreviewScreen(a.text, a.reference, null, a.translatedText, a.image, a.fit, a.styleByLayerId, a.timerText, a.sectionLabel);
}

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

// The Bible version of the verse in the preview (display.html currentVersion), set as it's shown.
let previewVersion = '';
// Whether the preview shows Scripture (not a slide or song): NDI/Syphon's text fallback follows each output's
// Scripture switch by it (app_startup.js wireNdiBridge).
let previewIsBible = false;
const isBibleVerse = (v) => !!(v && v.book && v.chapter && v.verse);

function renderPreviewScreen(text, reference, look, translatedText = '', image = null, fit = 'contain', styleByLayerId = {}, timerText = '', sectionLabel = '') {
  queueMicrotask(() => markLiveInQueue(reference));   // after showInViewer has placed the card
  const effectiveLook = look || primaryOutputLook();
  const newPreviewKey = `${reference || ''} ${text || ''}`;
  // Identical content + look already painted: re-running paint() tears down
  // and rebuilds the themed layers (and restarts any text animation), which
  // reads as a flicker on a verse that is already on screen. This happens on
  // every duplicate broadcast for the same send (interim + final, range
  // established then activated, acknowledged). Returns BEFORE bumping
  // previewRenderGen so an in-flight transition of the same content isn't
  // cancelled. lastPreviewKey is reset to ' ' by the clear path, so a
  // clear-then-resend of the same verse still repaints.
  const paintSig = JSON.stringify(
    [translatedText, image, fit, styleByLayerId, timerText, sectionLabel, effectiveLook],
    (_k, v) => (typeof v === 'string' && v.length > 256 ? hashLongString(v) : v));
  // Recorded even when the paint is skipped: they describe the latest request.
  lastPreviewHadOwnLook = !!look;
  lastPreviewArgs = { text, reference, translatedText, image, fit, styleByLayerId, timerText, sectionLabel };
  if (newPreviewKey === lastPreviewKey && paintSig === lastPreviewPaintSig) return;
  lastPreviewPaintSig = paintSig;
  const myGen = ++previewRenderGen;
  // This panel (the sidebar Live Preview, not a separate display.html output
  // window) is what an operator watches while testing right in the main
  // window — it used to repaint instantly on every send regardless of the
  // theme's own animation/animationSpeed, which is exactly why a theme like
  // Lyrics — Motion looked completely inert unless you had a real output
  // window open elsewhere. Mirrors the same cut/fade/slide-up + speed
  // handling display.html's renderStage/showVerse already do.
  const contentChanged = newPreviewKey !== lastPreviewKey;
  lastPreviewKey = newPreviewKey;
  const themed = document.getElementById('slide-preview-themed');
  const plain  = document.querySelector('#slide-preview .live-screen-inner');
  // Keep the plain text nodes current even in themed mode (just hidden) — the
  // NDI/Syphon output bridge (wireNdiBridge, above) watches them via
  // MutationObserver to know what to render on those outputs, which have no
  // concept of theme layers of their own. An image slide has no text to
  // bind (mirrors display.html's renderImageStage), so blank it here too.
  if (previewVerseText) { previewVerseText.dataset.bible = previewIsBible ? '1' : ''; previewVerseText.textContent = image ? '' : text; }
  if (previewVerseRef)  previewVerseRef.textContent  = reference || '';

  // Display-level Transition now (this file's own outputAnimation/
  // outputAnimationSpeed, kept live off the 'output-transition' broadcast —
  // see handleServerMessage), not read off the theme anymore. This used to
  // read effectiveLook.animation/animationSpeed, which is why a song's own
  // (older, per-theme) Lyrics look kept animating here exactly as it always
  // had regardless of what the Transition picker was set to.
  const animType = outputAnimation;
  const speedMs = Math.round(300 * outputAnimationSpeed);
  // Only animate an actual slide-to-slide change, on an already-painted
  // panel, when the theme asks for it — not the first paint (nothing to
  // transition from), not a same-content re-broadcast, not 'cut'. Text
  // Animation (Word/Activate/Karaoke/etc — a separate field from this
  // Transition, see KairoWordSplit's file header) runs independently
  // inside paintLookLayers regardless of what happens here; a theme is
  // free to combine a real Transition with a Text Animation on top.
  const shouldAnimate = contentChanged && animType !== 'cut' && themed && themed.hasChildNodes();

  const paint = () => {
    // Image slides bypass the theme's text layers entirely, full-frame — same
    // rule display.html's handleMessage applies before calling renderImageStage.
    // This preview panel never had that branch: it only ever called
    // paintLookLayers with the (empty, for an image slide) verse text, so a
    // sent image never appeared here even though the real output showed it.
    if (image && themed) {
      plain?.classList.add('hidden');
      themed.classList.remove('hidden');
      themed.innerHTML = '';
      const img = document.createElement('img');
      img.src = window.kairoSmall(image, 1280);
      img.style.cssText = `position:absolute;inset:0;width:100%;height:100%;object-fit:${fit};`;
      themed.appendChild(img);
    } else if (effectiveLook && themed && window.KairoService?.paintLookLayers) {
      plain?.classList.add('hidden');
      themed.classList.remove('hidden');
      // Motion layers move here as on the output; build-ins play when the
      // content is new, not on a repaint of what's already showing.
      window.KairoService.paintLookLayers(themed, effectiveLook, styleByLayerId, { verseText: text, referenceText: reference || '', versionText: previewVersion, translatedText, timerText }, { motion: 'live', builds: contentChanged });
    } else {
      themed?.classList.add('hidden');
      plain?.classList.remove('hidden');
    }
  };

  if (!shouldAnimate) {
    paint();
    // Guards against a real, intermittent bug: if a PRIOR call was mid-fade
    // (opacity already animating toward 0, see below) and got preempted by
    // THIS one before its own setTimeout fired, that prior call's callback
    // bails via the myGen check below and never gets to restore opacity —
    // leaving it stuck at 0 forever, since paint() itself never touches
    // opacity. Content is correctly painted underneath, it's just invisible.
    // Only reproduces when a fast second send interrupts an in-flight themed
    // transition and the second one *doesn't* itself animate (e.g. a 'cut'
    // theme, or unchanged content) — intermittent by nature, which matches
    // "the preview sometimes goes blank" exactly. Cheap and always correct
    // to force opacity back to 1 here regardless of whether it was actually
    // orphaned.
    if (themed) themed.style.opacity = '1';
    return;
  }

  themed.style.transition = `opacity ${speedMs}ms ease, transform ${speedMs}ms ease`;
  themed.style.opacity    = '0';
  if (animType === 'slide-up') themed.style.transform = 'translateY(-10px)';

  setTimeout(() => {
    // A newer renderPreviewScreen() call landed while this one was still
    // mid-transition — that call already painted (or scheduled) the current
    // content; applying this stale one now would flash it back briefly.
    if (myGen !== previewRenderGen) return;
    paint();
    if (animType === 'slide-up') {
      // Double-rAF instead of a synchronous offsetHeight read to commit the
      // "jump to start" state before animating back to place. A forced
      // synchronous layout read here (the previous approach) is a documented
      // WebKit trigger for stale-compositor-layer bugs on unrelated stacked
      // siblings in the same document — this panel lives in the same page as
      // .top-bar (z-index:20), which is exactly the bug that kept reproducing
      // regardless of any CSS mitigation tried on .top-bar itself. rAF waits
      // for an actual committed frame instead of forcing one synchronously.
      themed.style.transition = 'none';
      themed.style.transform  = 'translateY(10px)';
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          themed.style.transition = `opacity ${speedMs}ms ease, transform ${speedMs}ms ease`;
          themed.style.transform  = 'none';
          themed.style.opacity    = '1';
        });
      });
    } else {
      themed.style.opacity = '1';
    }
  }, speedMs + 10);
}

// Mirrors the real output's independent media layer in this window's own
// preview — sending media had no feedback anywhere in the operator's own
// UI before this (nothing here ever changed on a media send), which made a
// working send look identical to a failed one.
// Media comes in and goes out with the output's Transition, like the output screen does.
let mediaPreviewGen = 0;
function renderMediaPreview(src, kind, fit) {
  const host = document.getElementById('slide-preview-media');
  if (!host) return;
  const gen = ++mediaPreviewGen;
  const ms = Math.round(300 * outputAnimationSpeed);
  const slide = outputAnimation === 'slide-up';
  const reset = () => { host.style.transition = 'none'; host.style.opacity = '1'; host.style.transform = 'none'; };
  const comeIn = () => {
    host.style.transition = 'none'; host.style.opacity = '0'; host.style.transform = slide ? 'translateY(10px)' : 'none';
    requestAnimationFrame(() => requestAnimationFrame(() => {
      host.style.transition = `opacity ${ms}ms ease, transform ${ms}ms ease`; host.style.opacity = '1'; host.style.transform = 'none';
    }));
  };
  if (outputAnimation === 'cut') { reset(); renderMediaPreviewNow(src, kind, fit); return; }
  if (host.hasChildNodes() && !host.classList.contains('hidden')) {
    host.style.transition = `opacity ${ms}ms ease, transform ${ms}ms ease`;
    host.style.opacity = '0'; host.style.transform = slide ? 'translateY(-10px)' : 'none';
    setTimeout(() => {
      if (gen !== mediaPreviewGen) return;
      renderMediaPreviewNow(src, kind, fit);
      if (src) comeIn(); else reset();
    }, ms + 10);
  } else {
    renderMediaPreviewNow(src, kind, fit);
    if (src) comeIn(); else reset();
  }
}
function renderMediaPreviewNow(src, kind, fit) {
  const host = document.getElementById('slide-preview-media');
  if (!host) return;
  host.innerHTML = '';
  // Output Looks — Media layer parity for NDI/Syphon (see wireNdiBridge's
  // own comment for why this call lives here specifically). `kind ===
  // 'video'` is silently skipped inside pushMedia itself (Phase 2, not this
  // change) rather than here, so a video clearing back to no-media still
  // correctly clears the native senders' Media layer too.
  window.KairoNativeOutputs?.pushMedia(kind === 'video' ? null : src);
  if (!src) {
    host.classList.add('hidden');
    // Restore the placeholder only if there's no real verse text either —
    // it's a stand-in for "nothing at all", not just "no media".
    if (previewVerseText && !previewVerseText.textContent) previewVerseText.textContent = PREVIEW_EMPTY;
    return;
  }
  host.classList.remove('hidden');
  // The placeholder was only ever covering for "nothing sent yet" — with
  // real media now showing, it would just sit as stray text over the
  // image/video. Actual verse text (if any is genuinely live) is untouched.
  if (previewVerseText?.textContent === PREVIEW_EMPTY) previewVerseText.textContent = '';
  // .live-screen-media's CSS hardcodes object-fit:contain — this mirror
  // never carried the actual chosen Fit Mode at all, so picking Cover or
  // Stretch (Fit Mode's fill) sent correctly to the real output (see
  // display.html's renderMediaStage, which always has) but never showed
  // that way here, which read as "Stretch doesn't actually stretch".
  const objectFit = fit === 'fill' ? 'fill' : (fit || 'contain');
  if (kind === 'video') {
    const v = document.createElement('video');
    // This is the video you hear: it starts muted so autoplay is certain, then takes
    // its sound as soon as it plays (you've just clicked to send it), on the chosen
    // output device and at the saved volume. The screens show the picture only.
    v.src = authedMediaUrl(src); v.autoplay = true; v.loop = true; v.muted = true; v.playsInline = true;
    v.style.objectFit = objectFit;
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
  } else {
    const img = document.createElement('img');
    img.src = window.kairoSmall(src, 1280);
    img.style.objectFit = objectFit;
    host.appendChild(img);
  }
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
