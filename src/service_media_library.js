'use strict';

// ── Media library ──────────────────────────────────────────────────────
// Independent of playlists entirely — media is sent to the output's own
// media layer (see display.html), not into a playlist item. Two sources:
// the general "bin" (direct uploads/drops with no folder chosen) and
// "smart folders" — a saved reference to a real folder on disk that KAIRO
// watches and reflects live, never owning a copy of what's in it.
let mediaFolders = [];
let activeMediaFolderId = null; // null = the bin
let mediaSeeking = false;       // true while the operator is dragging the seek slider
// Session-only: once the operator opts into the plain bin on first run,
// stop leading with the "add a folder" prompt for the rest of the session.

function showMediaLibrary() {
  showCenterView('media');
  loadMediaFolders();
}

async function loadMediaFolders() {
  try {
    const d = await fetchWithTimeout(`${SERVER}/api/media/folders`).then(kairoReply);
    mediaFolders = d.folders || [];
  } catch (err) {
    // The folders already here stay: not being able to read them is not having none.
    console.warn('[Media] Could not load folders:', err);
  }
  renderMediaFolderRail();
  renderMediaGrid();
  refreshMediaBinIfVisible();   // folder linked/unlinked → bin mirrors it
}

function renderMediaFolderRail() {
  const rail = document.getElementById('media-folder-rail');
  if (!rail) return;
  renderChipRail(rail, {
    items: [{ id: 'kairo', name: 'Kairo backgrounds', path: 'Backgrounds that come with Kairo, in the colours you choose', builtIn: true }, ...mediaFolders],
    getId: f => f.id,
    getLabel: f => f.name,
    chipTitle: f => f.path,
    activeId: activeMediaFolderId,
    allLabel: 'All Media',
    onSelect: (id) => { activeMediaFolderId = id; renderMediaFolderRail(); renderMediaGrid(); },
    // Unlike Songs' fixed categories, a folder chip is deletable — a
    // real <button> here would nest inside `chip` (also a <button>),
    // which is an invalid HTML content model, so this is a span with
    // role="button" + tabindex for keyboard/screen-reader access instead.
    buildExtra: (chip, f) => {
      if (f.builtIn) return;   // comes with Kairo: nothing to unlink
      const del = document.createElement('span');
      del.className = 'media-folder-chip-del';
      del.textContent = '×';
      del.title = 'Unlink folder (does not delete the files)';
      del.setAttribute('role', 'button');
      del.tabIndex = 0;
      del.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); del.click(); }
      });
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          const r = await fetchWithTimeout(`${SERVER}/api/media/folders/${f.id}`, { method: 'DELETE' });
          // The server answers an error when the folder list couldn't be saved (media.rs save).
          if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(kairoErrorText(d, `the server answered ${r.status}`)); }
        } catch (err) {
          if (typeof toast === 'function') toast('Could not unlink folder: ' + err.message, 'error');
          loadMediaFolders();   // the rail shows what the server has
          return;
        }
        if (activeMediaFolderId === f.id) activeMediaFolderId = null;
        loadMediaFolders();
      });
      chip.appendChild(del);
    },
  });

  const addChip = document.createElement('button');
  addChip.id = 'media-add-folder-btn-inline';
  addChip.className = 'media-folder-chip media-folder-chip-add';
  addChip.textContent = '+';
  addChip.title = 'Choose a media folder';
  addChip.addEventListener('click', (e) => pickMediaFolder(e.currentTarget));
  rail.appendChild(addChip);
}

// Native folder picker — pick any folder on disk (the OS dialog's own
// "New Folder" button covers "create one anywhere"). Falls back to the
// name-only popover in a plain-browser dev context with no Tauri bridge.
async function pickMediaFolder(anchorForFallback) {
  const dlg = window.__TAURI__?.dialog;
  if (!dlg?.open) { openAddMediaFolderPopover(anchorForFallback || document.getElementById('media-add-folder-btn-inline')); return; }
  let dir;
  try {
    dir = await dlg.open({ directory: true, multiple: false, title: 'Choose a media folder', canCreateDirectories: true });
  } catch (err) { debugLog('folder-dialog-failed', { msg: String((err && err.message) || err).slice(0, 200) }); return; }
  if (!dir) return;
  const dirPath = Array.isArray(dir) ? dir[0] : dir;
  const name = String(dirPath).split(/[/\\]+/).filter(Boolean).pop() || 'Media';
  try {
    const r = await fetchWithTimeout(`${SERVER}/api/media/folders`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, dirPath }),
    });
    const d = await r.json();
    if (!r.ok || d.error) throw new Error(kairoErrorText(d, 'Could not link that folder'));
    activeMediaFolderId = d.folder?.id || null;
    loadMediaFolders();
  } catch (e) {
    if (typeof toast === 'function') toast(e.message, 'error');
  }
}

function openAddMediaFolderPopover(anchor) {
  openPopover(anchor, (pop) => {
    pop.classList.add('svc-popover-wide');
    const title = document.createElement('div');
    title.className = 'svc-popover-hint';
    title.textContent = 'Name it and KAIRO creates a real folder under Documents › Kairo › Media — anything you add, remove, or rename in it (from Finder, another app, anywhere) shows up here automatically.';
    pop.appendChild(title);

    const nameInput = document.createElement('input');
    nameInput.type = 'text'; nameInput.className = 'setting-input';
    nameInput.placeholder = 'Folder name';
    nameInput.style.marginTop = '6px';
    pop.appendChild(nameInput);

    const err = document.createElement('div');
    err.style.cssText = 'color:var(--red);font-size:11px;margin-top:6px;display:none;';
    pop.appendChild(err);

    const addBtn = document.createElement('button');
    addBtn.className = 'modal-btn primary';
    addBtn.style.cssText = 'width:100%;justify-content:center;margin-top:8px;';
    addBtn.textContent = 'Create folder';
    addBtn.addEventListener('click', async () => {
      const name = nameInput.value.trim();
      if (!name) return;
      try {
        const r = await fetchWithTimeout(`${SERVER}/api/media/folders`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        });
        const d = await r.json();
        if (!r.ok || d.error) throw new Error(kairoErrorText(d, 'Could not create folder'));
        closePopover();
        loadMediaFolders();
      } catch (e2) {
        err.textContent = e2.message;
        err.style.display = '';
      }
    });
    pop.appendChild(addBtn);
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') addBtn.click(); });
    requestAnimationFrame(() => nameInput.focus());
  });
}

async function fetchActiveMediaItems() {
  // "All Media" is the same list as the Media Bin's: the bin and every linked folder.
  if (!activeMediaFolderId) return fetchAllMediaItemsForBin();
  if (activeMediaFolderId === 'kairo') return fetchKairoBackgrounds();
  try {
    const url = `${SERVER}/api/media/folders/${activeMediaFolderId}/items`;
    const d = await kairoReply(await fetchWithTimeout(url));
    const items = d.items || [];
    items.truncated = !!d.truncated;
    items.unreachable = d.ok === false && !!d.unreachable;
    return items;
  } catch (err) {
    // Same reasoning as loadMediaFolders — an unreachable server used to
    // render identically to "this folder is empty".
    console.warn('[Media] Could not load items:', err);
    return Object.assign([], { unreachable: true });
  }
}

// Only load a thumbnail's bytes once the card is near the viewport — a
// linked folder can hold hundreds of images (esp. an existing Google
// Drive / Photos folder), and loading them all at once, some of them
// large or cloud-backed, is what locked the app up. A video thumbnail
// deliberately stays PAUSED on its first frame once loaded, same as an
// image — playing every visible video thumbnail at once (a grid can show
// a dozen+ cards) is real, ongoing decode work for media nobody picked
// yet, purely for a shelf/grid preview. It plays for real once actually
// selected — sendMediaItem's target (the independent media layer /
// display.html) is a real autoplaying <video>.
const lazyMediaObserver = (typeof IntersectionObserver === 'function')
  ? new IntersectionObserver((entries, obs) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        const el = e.target;
        if (el.dataset.src) { el.src = el.dataset.src; delete el.dataset.src; }
        obs.unobserve(el);
      }
    }, { rootMargin: '300px' })
  : { observe(el) { if (el.dataset.src) { el.src = el.dataset.src; delete el.dataset.src; } }, unobserve() {} };

// The one shared thumbnail builder for every "media item as a card" grid
// in the app (Media tab's own grid via buildMediaCard, the Media Bin via
// buildMediaBinCard below) — was two near-identical copies that could
// silently drift.
const MEDIA_THUMB_WIDTH = 640;   // the server rounds to a multiple of 160; wide enough for a card at twice the pixel density
function buildMediaThumb(item) {
  // Still in the cloud: the server is downloading the whole folder, and the card is redrawn when
  // this file lands (a click moves it to the front).
  if (item.cloud) {
    const ph = document.createElement('div');
    ph.className = 'media-cloud-thumb';
    ph.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 10a4 4 0 0 1 0 8H7z"/></svg><span></span>';
    ph.lastElementChild.textContent = `Downloading from ${item.cloudName || 'iCloud'}…`;
    return ph;
  }
  // One of Kairo's own backgrounds: a still of it in its colours.
  if (item.tint && window.KairoMoodColors) {
    const still = document.createElement('img');
    still.className = 'media-poster'; still.alt = '';
    window.KairoMoodColors.stillIn(item.url, item.tint).then(url => { if (url) still.src = url; });
    return still;
  }
  if (item.kind === 'video') {
    // A card shows one frame the server cut once (a picture), not a video element: with a few dozen clips in
    // a folder the page held 59 of them at once, 160 MB of decoded frames, each with a decoder of its own
    // (church PC, 15 Nov 2026). Where the server can't cut one (no ffmpeg, a file it can't read) the card
    // falls back to the video element, as before.
    const poster = document.createElement('img');
    poster.loading = 'lazy';
    poster.decoding = 'async';
    poster.className = 'media-poster';
    poster.dataset.src = authedMediaUrl(item.url + (item.url.includes('?') ? '&' : '?') + 'poster=' + MEDIA_THUMB_WIDTH);
    poster.addEventListener('error', () => { poster.replaceWith(buildVideoThumb(item)); }, { once: true });
    lazyMediaObserver.observe(poster);
    return poster;
  }
  return buildImageThumb(item);
}
function buildVideoThumb(item) {
  {
    const v = document.createElement('video');
    // preload:'metadata' (not 'none') + lazy src, and deliberately never
    // played — see lazyMediaObserver's own comment on why a shelf/grid
    // full of thumbnails stays paused until something is actually
    // selected. 'metadata' only fetches enough to know duration/
    // dimensions — nowhere near the cost of decoding the whole file — but
    // whether that alone also paints a first frame is browser/codec-
    // dependent, which is why some cards showed a real frame and others
    // sat solid black with just the VIDEO badge. The explicit seek below
    // is the standard cross-browser fix: forcing currentTime to a hair
    // past 0 makes every browser decode and paint that one frame, same
    // lightweight cost either way.
    v.muted = true; v.preload = 'metadata';
    v.addEventListener('loadedmetadata', () => {
      try { v.currentTime = Math.min(0.1, (v.duration || 1) / 2); } catch {}
    }, { once: true });
    // A file the web view can't play: have the server convert it, then show that.
    let retried = false;
    v.addEventListener('error', async () => {
      if (retried) return;
      retried = true;
      const badge = v.closest('.media-card')?.querySelector('.media-card-badge');
      const was = badge?.textContent;
      const out = await playableVideoUrl(item.url, { force: true, onProgress: p => { if (badge) badge.textContent = `Preparing ${p}%`; } });
      if (badge && was) badge.textContent = out ? was : 'CAN\u2019T PLAY';
      if (out && out !== item.url) v.src = authedMediaUrl(out);
    });
    v.dataset.src = authedMediaUrl(item.url);
    lazyMediaObserver.observe(v);
    return v;
  }
}
function buildImageThumb(item) {
  const img = document.createElement('img');
  img.loading = 'lazy';
  img.decoding = 'async';
  // A picture that can't be read (a cloud drive's broken copy, a file that isn't really a picture) shows a broken-picture
  // symbol in Kairo's own style, not the browser's "?" icon. A busy moment is not a broken picture: it is asked for twice more
  // first (the bin keeps its cards for the whole service, so one miss stayed on screen while the Media tab was fine).
  const again = [2000, 8000];
  img.dataset.again = '1';   // it will be asked for again if it fails
  img.addEventListener('error', () => {
    if (again.length) {
      const src = img.src, wait = again.shift();
      img.removeAttribute('src');
      setTimeout(() => { if (!again.length) delete img.dataset.again; img.src = src; }, wait);
      return;
    }
    const broken = document.createElement('span');
    broken.className = 'media-thumb-broken';
    broken.setAttribute('role', 'img');
    broken.setAttribute('aria-label', 'This picture can\u2019t be opened');
    broken.title = 'This picture can\u2019t be opened';
    broken.innerHTML = '<svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9l3-3 4 4"/><path d="M3 18v1a2 2 0 0 0 2 2h7"/><circle cx="9" cy="8" r="1.5"/><path d="M15 15l6 6M21 15l-6 6"/></svg>';
    img.replaceWith(broken);
  });
  // A card is small: it shows a small copy the server made once, never the original (a 4800×2700 PNG is 52 MB
  // once decoded). The picture sent to the output is still the original, by its own address.
  img.dataset.src = item.url + (item.url.includes('?') ? '&' : '?') + 'w=' + MEDIA_THUMB_WIDTH;
  lazyMediaObserver.observe(img);
  return img;
}

function buildMediaCard(item, { isRecent } = {}) {
  const card = document.createElement('button');
  card.className = 'media-card' + (item.url === liveMediaSrc ? ' is-live' : '');
  card.dataset.url = item.url;
  card.appendChild(buildMediaThumb(item));
  if (item.kind === 'video') {
    const badge = document.createElement('span');
    badge.className = 'media-card-badge';
    badge.textContent = 'VIDEO';
    card.appendChild(badge);
  }
  // A "Recently Used" entry is a denormalized snapshot, not a live
  // listing — if the underlying file's been moved/deleted since, the
  // thumbnail just won't load. Self-heal instead of leaving a dead
  // tile around: drop it from the card, its recent entry, and re-check.
  if (isRecent) {
    // (A video card's poster failing only means the server couldn't cut a frame: the card then shows the video.)
    card.addEventListener('error', (e) => {
      if (e.target?.classList?.contains('media-poster') || e.target?.dataset?.again) return;
      let list = getRecents('media').filter(e => e.key !== item.url);
      try { localStorage.setItem(recentsStorageKey('media'), JSON.stringify(list)); } catch {}
      card.remove();
    }, true);
  }
  const label = document.createElement('div');
  label.className = 'media-card-label';
  label.textContent = mediaLabel(item);
  card.appendChild(label);
  window.KairoBackgroundDownloads?.decorate(card, item);
  card.title = `Send "${mediaLabel(item)}" to the media layer`;
  card.addEventListener('click', () => sendMediaItem(item));
  card.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    // "Add to slide" lives in Theme Studio / Full-scale edit's own "Library" button instead of here: switching to the
    // Media tab closes whichever slide editor was open, so there is never a live slide to add into from this side.
    const sections = mediaMenuSections(card, item, { noDelete: isRecent });   // a recent pick is a remembered copy, not the file
    openContextMenu(e.clientX, e.clientY, sections);
  });
  if (!isRecent) addMediaDelete(card, item); // a recent pick is a remembered copy, not the file
  return card;
}

// What a slide takes of a library item: { src, w, h }. A picture is copied into it; a video plays from the library; one of
// Kairo's own backgrounds is a still picture, in its colours.
async function libraryMediaFor(item) {
  if (isKairoBackground(item)) return window.KairoMoodColors.pictureIn(item.url, item.tint);
  if (item.kind !== 'video') return loadImageFromUrl(item.url);
  const src = await playableVideoUrl(item.url) || item.url;
  return new Promise((ok) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.onloadedmetadata = () => { ok({ src, w: v.videoWidth, h: v.videoHeight }); v.removeAttribute('src'); };
    v.onerror = () => ok({ src, w: 0, h: 0 });   // still usable without a known shape
    v.src = authedMediaUrl(src);
  });
}

// "Add from Media Library": what the Media tab holds (the bin, the linked folders, then Kairo's own backgrounds) over whatever is
// open (a deck, Theme Studio). onPick(item, close) adds the one clicked, and closes the picker when one is all there is to
// pick; a card waits while it does. `pictures`: no videos, for a slideshow.
async function openMediaPicker(onPick, { pictures = false } = {}) {
  document.querySelector('.ts-media-picker-overlay.is-library')?.remove();
  const el = window.KairoUI.el;
  const overlay = el('div', 'ts-media-picker-overlay is-library');
  const close = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  const closeBtn = el('button', 'modal-close-btn');
  closeBtn.innerHTML = `${window.KairoUI.icon('close', 14)}<span>Close</span>`;
  closeBtn.addEventListener('click', close);
  const header = el('div', 'ts-media-picker-header');
  header.append(el('span', '', 'Add from Media Library'), closeBtn);
  const grid = el('div', 'ts-media-picker-grid');
  const say = (text) => grid.replaceChildren(el('div', 'svc-empty', text));
  say('Loading…');
  const panel = el('div', 'ts-media-picker-panel');
  panel.append(header, grid);
  overlay.append(panel);
  document.body.append(overlay);

  const [own, kairo] = await Promise.all([fetchAllMediaItemsForBin(), fetchKairoBackgrounds()]);
  const items = [...own.filter(it => it.kind === 'image' || (it.kind === 'video' && !pictures)), ...kairo];
  if (!items.length) { say('Nothing in your Media Library yet.'); return; }
  grid.replaceChildren(...items.map((item) => {
    const card = el('button', 'media-card');
    card.append(buildMediaThumb(item), el('div', 'media-card-label', mediaLabel(item)));
    if (item.kind === 'video' && !isKairoBackground(item)) card.append(el('span', 'media-card-badge', 'VIDEO'));
    card.disabled = !!item.cloud;   // still in the cloud: it is coming down
    card.addEventListener('click', async () => {
      card.disabled = true;
      try { await onPick(item, close); } catch (err) {
        kairoLogFailure('library-pick-failed')(err);
        toast(`Couldn't add "${mediaLabel(item)}"`, 'error');
      }
      card.disabled = false;
    });
    return card;
  }));
}

async function renderMediaGrid() {
  const grid = document.getElementById('media-grid');
  if (!grid) return;

  // First run: no smart folder linked and nothing in the bin. Lead with a create-a-folder prompt: a smart
  // folder (synced with a real directory) is the intended way to keep media. Uploaded files are always shown.
  const items = await fetchActiveMediaItems();
  window.KairoBackgroundDownloads?.showAllIn(document.querySelector('#media-library-view .svc-header-right'), activeMediaFolderId === 'kairo', document.getElementById('media-add-folder-btn'));
  if (!mediaFolders.length && activeMediaFolderId === null && !items.length) {
    grid.innerHTML = '';
    const cta = document.createElement('div');
    cta.className = 'media-first-run';
    cta.innerHTML =
      '<div class="media-first-run-title">Choose a media folder</div>' +
      '<div class="media-first-run-body">Kairo keeps it in step with the folder on your computer.</div>';
    const btn = document.createElement('button');
    btn.className = 'modal-btn primary';
    btn.style.cssText = 'margin-top:14px;justify-content:center;';
    btn.textContent = 'Choose folder…';
    btn.addEventListener('click', pickMediaFolder);
    cta.appendChild(btn);
    grid.appendChild(cta);
    return;
  }

  grid.innerHTML = '';

  // Recents only shown against the bin ("All Media") — a smart folder is
  // already a filtered view, and a recent pick made in a different
  // folder has no obvious place to point back to from inside this one.
  if (activeMediaFolderId === null) {
    const recents = getRecents('media').map(r => ({ name: r.name, kind: r.kind, url: r.url }));
    renderRecentsSection(grid, {
      items: recents,
      buildItem: (item) => buildMediaCard(item, { isRecent: true }),
      allLabel: 'All Media',
    });
  }

  if (items.unreachable) {
    const folder = mediaFolders.find(f => f.id === activeMediaFolderId);
    grid.appendChild(unreachableNote([folder?.name || 'this folder']));
    return;
  }
  if (activeMediaFolderId === null && mediaBinUnreachable.length) grid.appendChild(unreachableNote(mediaBinUnreachable));
  if (!items.length) {
    grid.insertAdjacentHTML('beforeend', '<div class="svc-empty">Nothing here yet.<br>Drop an image or video, or use "+ Upload".</div>');
    return;
  }
  items.forEach(item => grid.appendChild(buildMediaCard(item)));
  if (items.truncated) {
    grid.insertAdjacentHTML('beforeend',
      `<div class="svc-empty" style="grid-column:1/-1">Showing the first ${items.length} files — ` +
      `this folder has more. Point KAIRO at a tighter folder for the full list.</div>`);
  }
}

// The Fit Mode picked for a file (right-click), by its address: a plain click keeps using it, after a restart too. Kept in
// this app only; the files themselves are just files on disk. Saved in Kairo's settings (this page's own storage can be lost when the
// app's address changes or its storage is cleared), with the page's copy read first so the menu is right before the settings arrive.
const MEDIA_FITS_KEY = 'kairo-media-fits';
const mediaFitPrefs = new Map((() => { try { return Object.entries(JSON.parse(localStorage.getItem(MEDIA_FITS_KEY)) || {}); } catch { return []; } })());
// Contain is what a file has until another is picked, so it isn't kept. `fit` undefined forgets the file.
function setMediaFit(url, fit) {
  if (fit && fit !== 'contain') mediaFitPrefs.set(url, fit); else mediaFitPrefs.delete(url);
  try { localStorage.setItem(MEDIA_FITS_KEY, JSON.stringify(Object.fromEntries(mediaFitPrefs))); } catch {}
  saveSettingsPatch({ mediaFits: Object.fromEntries(mediaFitPrefs) });
}

// A video repeats until another is picked; turning Repeat off is kept per file the same way, so only the off ones are stored.
const MEDIA_LOOPS_KEY = 'kairo-media-loops';
const mediaLoopOff = new Set((() => { try { return JSON.parse(localStorage.getItem(MEDIA_LOOPS_KEY)) || []; } catch { return []; } })());
const mediaLoops = (url) => !mediaLoopOff.has(url);
function setMediaLoops(url, on) {
  if (on) mediaLoopOff.delete(url); else mediaLoopOff.add(url);
  try { localStorage.setItem(MEDIA_LOOPS_KEY, JSON.stringify([...mediaLoopOff])); } catch {}
  saveSettingsPatch({ mediaLoopOff: [...mediaLoopOff] });
}
// The saved choices come in once the settings are read: what Kairo saved wins; a choice only this page holds (made before this
// version) is saved with them.
fetchServerSettings().then((saved) => {
  const fits = saved.mediaFits && typeof saved.mediaFits === 'object' ? saved.mediaFits : null;
  const loops = Array.isArray(saved.mediaLoopOff) ? saved.mediaLoopOff : null;
  if (fits) Object.entries(fits).forEach(([url, fit]) => mediaFitPrefs.set(url, fit));
  if (loops) loops.forEach((url) => mediaLoopOff.add(url));
  const patch = {};
  if (mediaFitPrefs.size && Object.keys(fits || {}).length !== mediaFitPrefs.size) patch.mediaFits = Object.fromEntries(mediaFitPrefs);
  if (mediaLoopOff.size && (loops || []).length !== mediaLoopOff.size) patch.mediaLoopOff = [...mediaLoopOff];
  if (Object.keys(patch).length) saveSettingsPatch(patch);
}).catch(kairoLogFailure('media-prefs-load'));

// The Fit Mode menu of a file. Repeat (the whole of it on each screen of a canvas) is offered while there is a canvas.
function mediaFitMenu(item) {
  const modes = [['contain', 'Show all of it'], ['cover', 'Fill the screen'], ['fill', 'Stretch']];
  if ((settings.screenCanvases || []).some(c => c && c.spans !== false)) modes.push(['repeat', 'Repeat on each screen']);
  const kept = mediaFitPrefs.get(item.url), now = modes.some(([v]) => v === kept) ? kept : 'contain';
  return modes.map(([v, label]) => ({ label, selected: now === v, onClick: () => sendMediaItem(item, v) }));
}

// What the output is sent for a media item (a video that needs converting is made ready first).
async function prepareMedia(item, fit) {
  const resolvedFit = fit || mediaFitPrefs.get(item.url) || 'contain';
  if (fit) setMediaFit(item.url, fit);
  let src = item.url;
  if (item.kind === 'video' && window.KairoBackgroundDownloads?.missing(item.url)) {
    // One of Kairo's backgrounds not downloaded yet: it goes out at once, its still shows, and it comes down.
    window.KairoBackgroundDownloads.want(item.url);
  } else if (item.kind === 'video') {
    const badge = document.querySelector(`.media-card[data-url="${CSS.escape(item.url)}"] .media-card-badge`);
    const was = badge?.textContent;
    const out = await playableVideoUrl(item.url, { onProgress: p => { if (badge) badge.textContent = `Preparing ${p}%`; } });
    if (badge && was) badge.textContent = was;
    if (!out) {
      // A file kept online-only by a cloud folder can't be read: said as that, not as a broken video.
      const unreadable = !isBinFile(item) && !(await mediaReadable(item.url));
      if (badge) badge.textContent = unreadable ? 'NOT ON THIS MAC' : 'CAN\u2019T PLAY';
      return null;
    }
    src = out;
  }
  return { src, kind: item.kind, fit: resolvedFit, tint: item.tint, loop: mediaLoops(item.url) };
}

// A file still in the cloud (iCloud, Google Drive, OneDrive, Dropbox): asking for it has macOS download it; the folder is checked until it's
// here (up to 3 minutes), then the bin and Media tab show it like any other.
const cloudFetching = new Set();
async function downloadFromCloud(item) {
  if (cloudFetching.has(item.url)) return false;
  cloudFetching.add(item.url);
  document.querySelectorAll(`.media-card[data-url="${CSS.escape(item.url)}"] .media-cloud-thumb span`).forEach(el => { el.textContent = `Downloading from ${item.cloudName || 'iCloud'}…`; });
  try {
    await fetchWithTimeout(item.url);
    const folderUrl = item.url.replace(/\/file\/[^/]*$/, '/items');
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 3000));
      const d = await fetchWithTimeout(folderUrl).then(kairoReply).catch(() => null);
      const now = d?.items?.find(x => x.url === item.url);
      if (now && !now.cloud) {
        window.kairoProblemCleared?.('media-cloud');
        await renderMediaBinStrip();
        renderMediaGrid();
        return true;
      }
    }
    window.kairoProblem?.(`"${mediaLabel(item)}" isn't on this Mac yet. ${item.cloudName || 'iCloud'} may be offline or still downloading it; it appears here once it's on this Mac.`, 'media-cloud');
  } catch (err) {
    window.kairoProblem?.(`"${mediaLabel(item)}" couldn't be downloaded from ${item.cloudName || 'iCloud'} (${err.message}).`, 'media-cloud');
  } finally {
    cloudFetching.delete(item.url);
  }
  return false;
}

// Whether the file's first bytes can be read now. A file kept online-only by Google Drive, OneDrive or Dropbox answers
// "found" and then gives nothing, so the output would stay empty with no word of why.
async function mediaReadable(url) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 10_000);
  try {
    const r = await fetch(url, { headers: { Range: 'bytes=0-0' }, signal: stop.signal });
    if (!r.ok) return false;
    const chunk = await r.body.getReader().read();
    stop.abort();
    return !!chunk.value?.length;
  } catch { return false; } finally { clearTimeout(timer); }
}

// The newest click wins. A video being made ready, or a picture in a slow folder, went up when it was done, over whatever had
// been sent or cleared since.
let mediaClicks = 0;
const forgetWaitingMedia = () => { mediaClicks++; };

async function sendMediaItem(item, fit, direct = false) {
  if (item.cloud) return downloadFromCloud(item); // not on this Mac yet: nothing to send
  // Staging in Preview leaves what is on its way to the screen alone.
  const click = !direct && window.KairoVideoDirector?.isShown?.() ? mediaClicks : ++mediaClicks;
  const overtaken = () => {
    if (click === mediaClicks) return false;
    debugLog('media-send', { file: mediaLabel(item), kind: item.kind, result: 'overtaken' });
    return true;
  };
  // A video is checked by its own preparation below; the extra read before every send was a pause after the click.
  if (item.kind !== 'video' && !isBinFile(item) && !(await mediaReadable(item.url))) {
    if (overtaken()) return false;
    window.kairoProblem?.(`"${mediaLabel(item)}" can't be read from its folder. If the folder is in Google Drive, OneDrive or Dropbox, make the file available offline there, then send it again.`, 'media-unreadable');
    return false;
  }
  window.kairoProblemCleared?.('media-unreadable');
  // Video director mode: a click stages it in Preview; Send to screen puts it on the Output.
  if (!direct && window.KairoVideoDirector?.stageMedia?.(item, fit, () => prepareMedia(item, fit))) return;
  const prepared = await prepareMedia(item, fit);
  if (!prepared || overtaken()) return false;
  try {
    const res = await fetchWithTimeout(`${SERVER}/api/service/send-media`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ src: prepared.src, kind: prepared.kind, fit: prepared.fit, tint: prepared.tint, loop: prepared.loop }),
    });
    debugLog('media-send', { file: mediaLabel(item), kind: item.kind, result: res.ok ? 'sent' : 'refused' });
    // Refused (reported by problems.js): not on screen, so not "recent" and no transport.
    if (!res.ok) return false;
  } catch (err) {
    debugLog('media-send', { file: mediaLabel(item), kind: item.kind, result: 'no answer' });
    return false;
  }
  pushRecent('media', item.url, { name: item.name, kind: item.kind, url: item.url });
  setMediaTransportVisible(item.kind === 'video');
  return true;
}

// ── Upload / drag-drop (both land on the same endpoint the active folder
// dictates — the bin if nothing's selected, otherwise straight into that
// folder's real directory) ────────────────────────────────────────────
async function fileToBase64(file) {
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

// Video uploads can be multi-hundred-MB, so this needs a much longer
// timeout than the 15s default — long enough to not abort a legitimate
// large upload, short enough to still eventually surface a truly stuck one.
const MEDIA_UPLOAD_TIMEOUT_MS = 120_000;

async function uploadMediaFiles(files) {
  const list = Array.from(files || []).filter(f => /^image\/|^video\//.test(f.type));
  if (!list.length) return;
  const url = activeMediaFolderId && activeMediaFolderId !== 'kairo'   // Kairo's own folder takes nothing: added files go in the bin
    ? `${SERVER}/api/media/folders/${activeMediaFolderId}/upload`
    : `${SERVER}/api/media/bin/upload`;
  for (const file of list) {
    try {
      const dataBase64 = await fileToBase64(file);
      await fetchWithTimeout(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, dataBase64 }),
      }, MEDIA_UPLOAD_TIMEOUT_MS);
    } catch (err) {
      if (typeof toast === 'function') toast(`Upload failed (${file.name}): ${err.message}`, 'error');
    }
  }
  // The bin has no watcher pushing change events (only smart folders do,
  // since only those are real external directories) — refresh directly.
  if (!activeMediaFolderId) renderMediaGrid();
  refreshMediaBinIfVisible();
}

// ── Transport bar (mute/play/volume/seek) — remote-controls whatever the
// display's media layer is currently showing; see display.html's
// applyMediaControl/reportMediaStatus and the server's WebSocket relay (kairo-server ws.rs). ─────────
// The video controls in the Monitoring card's media strip (onMediaLive
// shows the strip itself for any media).
function setMediaTransportVisible(visible) {
  document.getElementById('media-video-controls')?.classList.toggle('hidden', !visible);
}

// Resolves true when the output took the command. On a refusal or no answer (reported by the
// app's request watcher, problems.js) play/pause and mute are rolled back here, so the
// transport doesn't show a state the output isn't in; the mute button's caller rolls itself back.
function mediaControl(action, value) {
  // The preview is always silent (the output carries the sound), so only
  // play, pause and seek apply to it.
  const pv = previewVideo();
  const was = { paused: pv ? pv.paused : null, muted: pv ? pv.muted : null, mutedState: mediaMutedState };
  if (pv) {
    if (action === 'play') pv.play().catch(() => {});   // this window's preview only: the screen reports its own
    else if (action === 'pause') pv.pause();
    else if (action === 'seek' && typeof value === 'number') { try { pv.currentTime = value; } catch {} }
    else if (action === 'mute') pv.muted = true;
    else if (action === 'unmute') { pv.muted = false; pv.play().catch(() => {}); }
    else if (action === 'volume' && typeof value === 'number') pv.volume = Math.max(0, Math.min(1, value));
    else if (action === 'loop') {
      pv.loop = value !== false;
      if (pv.loop && pv.duration && pv.currentTime >= pv.duration) { pv.currentTime = 0; pv.play().catch(() => {}); }   // `ended` is false as soon as it loops
    }
  }
  if (action === 'mute') mediaMutedState = true;
  if (action === 'unmute') mediaMutedState = false;
  const rollback = () => {
    if (action === 'play' || action === 'pause') {
      if (pv) { if (was.paused) pv.pause(); else pv.play().catch(() => {}); }   // the preview's own events repaint the icon
    } else if (action === 'mute' || action === 'unmute') {
      mediaMutedState = was.mutedState;
      if (pv) pv.muted = was.muted;
    }
    return false;
  };
  return fetchWithTimeout(`${SERVER}/api/service/media-control`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, value }),
  }).then((r) => (r.ok ? true : rollback()), rollback);
}

function formatTime(s) {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60), sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
}

// Called from app.js's WS switch (see window.KairoService.onMediaStatus)
// whenever the display reports a timeupdate/play/pause/loadedmetadata —
// or, now, whenever the media layer's content changes at all (see
// display.html's renderMediaStage). `kind` says what's actually there:
// once it's anything but 'video' (cleared, or overwritten by a scene's
// own image — see renderTimerScene, which shares this same layer), the
// transport bar has nothing left to control and must hide instead of
// sitting there with a seek bar frozen at 0:00/0:00 looking broken.
// The video playing in the Monitor's own preview. It is what the transport
// bar shows and drives, so the controls work whether or not an output screen
// is open; the output gets the same commands through the server.
const previewVideo = () => document.querySelector('#slide-preview-media video');
let mediaMutedState = false; // the transport's mute button; a new video starts that way

function onMediaStatus({ currentTime, duration, paused, kind, local }) {
  // An output's own report only counts when there's no preview video to read.
  if (!local && previewVideo()) return;
  if (kind && kind !== 'video') { setMediaTransportVisible(false); window.KairoAudioLane?.duckFor(false); return; }
  window.KairoAudioLane?.duckFor(!paused);
  setMediaTransportVisible(true);
  const seek = document.getElementById('media-seek');
  const time = document.getElementById('media-time');
  const playIcon = document.getElementById('media-play-icon');
  if (seek && !mediaSeeking && duration > 0) {
    seek.value = String(Math.round((currentTime / duration) * 1000));
    seek.dataset.duration = String(duration);
  }
  if (time) time.textContent = `${formatTime(currentTime)} / ${formatTime(duration)}`;
  if (playIcon) playIcon.innerHTML = paused
    ? '<polygon points="5 3 19 12 5 21 5 3"/>'
    : '<rect x="5" y="4" width="5" height="16"/><rect x="14" y="4" width="5" height="16"/>';
}

// Folder contents changed on disk (fs.watch) — refresh the Media tab grid
// if it's the folder currently open, and the Media Bin unconditionally
// (it aggregates every folder, so any folder's change is relevant to it)
// whenever it's visible.
function onMediaFolderChanged(folderId) {
  if (!activeMediaFolderId || activeMediaFolderId === folderId) renderMediaGrid();
  refreshMediaBinIfVisible();
}
