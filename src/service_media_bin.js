'use strict';

// ── Views: Bible ⇄ stack ⇄ full-edit ⇄ Slides library ⇄ Songs library ───
// One dispatcher for every top-level body view so exactly one is ever
// visible and the top-bar tab buttons stay in sync with it — previously
// each view function toggled its own `.hidden` classes independently,
// which is how new views kept getting left showing behind one another.
const CENTER_VIEWS = {
  bible:      'live-queue-section',
  stack:      'svc-stack-view',
  fullscreen: 'svc-fullscreen',
  timer:      'timer-view',
  songs:      'songs-library-view',
  media:      'media-library-view',
};
let currentCenterView = 'bible';
function showCenterView(view) {
  // The top nav is the one master controller for the whole body — Theme
  // Studio included. Switching to any of these views has to close it out
  // (autosaved already, so there's nothing to lose) rather than leaving it
  // showing underneath.
  window.KairoThemeStudio?.close?.();
  window.KairoItemStyleEditor?.close?.();
  // Screens and Lights too: a playlist item clicked in the left column opens over them.
  window.KairoShow?.close?.();
  window.KairoLightsStudio?.close?.();
  // Leaving the slide text editor with a change the screens have not got: ask once (live_edit.js).
  if (currentCenterView === 'fullscreen' && view !== 'fullscreen') window.KairoLiveEdit.askToSave(document.getElementById('svc-back-to-stack'), 'slide');
  currentCenterView = view;
  Object.entries(CENTER_VIEWS).forEach(([key, id]) => {
    document.getElementById(id)?.classList.toggle('hidden', key !== view);
  });
  // The scripture search bar only makes sense on the Bible view itself.
  // Used to also show on the Slides stack/full-edit (a leftover from
  // before Slides had its own content search) — now that Slides has its
  // own "find a word across all slides" search bar right below this one
  // (a completely different thing: looking up scripture to ADD, vs.
  // finding text already IN the deck), stacking both was confusing
  // rather than useful (owner feedback, live). Adding to a playlist from
  // the Bible tab is unaffected — Send/Add still works the same way it
  // always did; this only controls whether the search INPUT itself
  // shows on views where it was never the point.
  document.querySelector('.cs-lookup')?.classList.toggle('hidden', view !== 'bible');
  document.querySelectorAll('#bible-btn, #slides-btn, #timer-btn, #songs-btn, #media-btn').forEach(b => b?.classList.remove('active'));
  // The stack (running order) and full-edit are both reached by drilling
  // into a playlist's slides — "Slides" is the right tab to show active
  // there, since the Slides nav button itself just re-opens the current
  // playlist's stack (there's no separate library view to land on).
  const btnId = { bible: 'bible-btn', songs: 'songs-btn', media: 'media-btn', timer: 'timer-btn', stack: 'slides-btn', fullscreen: 'slides-btn' }[view];
  if (btnId) document.getElementById(btnId)?.classList.add('active');
  updateMediaBinVisibility();
}

// ── Media Bin — always-reachable background shelf ───
// Under Bible/Slides/Timer/Songs, so a picture or video goes up without leaving
// the tab; the Media tab is the full library itself. Independent of
// the Media *tab*'s own bin/folders browsing (that sends to the separate
// media output layer); this sets item.slideStyles[i].bgMedia /
// segment.slideStyles[0].bgMedia / the Bible theme override instead —
// see applyBgMediaOverride in app.js/service.js/display.html.
const MEDIA_BIN_VIEWS = new Set(['bible', 'stack', 'fullscreen', 'timer', 'songs']);
let mediaBinUserHidden = false;
try { mediaBinUserHidden = localStorage.getItem('kairo-media-bin-hidden') === '1'; } catch {}
let mediaBinLoaded = false;

function updateMediaBinVisibility() {
  const bin = document.getElementById('media-bin');
  if (!bin) return;
  const shouldShow = MEDIA_BIN_VIEWS.has(currentCenterView) && !mediaBinUserHidden;
  const wasShowing = !bin.classList.contains('hidden') && mediaBinLoaded;
  bin.classList.toggle('hidden', !shouldShow);
  // Same .active treatment the nav tabs above it already use (red pill) —
  // the toggle button otherwise looked identical whether the bin was
  // actually showing or not, on top of/instead of just Bible/Slides/
  // Timer/Songs/Media each having their own separate .active state.
  document.getElementById('media-bin-toggle-btn')?.classList.toggle('active', shouldShow);
  // The Media tab is the whole library already, so its button goes there; its place stays, or every tab would move sideways.
  document.getElementById('media-bin-toggle-btn')?.classList.toggle('is-away', currentCenterView === 'media');
  // Re-fetch every time it's revealed (not just the first time) — the bin
  // is a live shortcut of the Media tab, so a folder added or a watched
  // folder's contents changing while the bin was hidden must show up the
  // moment it's shown again. It's a few small HTTP calls, cheap enough. Already showing (moving
  // between views that both have the bin): left alone, so it doesn't redraw under the operator.
  if (shouldShow && !wasShowing) { mediaBinLoaded = true; renderMediaBinStrip(); }
}

// The Media Bin mirrors the Media tab — so anything that changes the Media
// tab's contents (a smart folder added/removed, a watched folder's files
// changing on disk, an upload) must refresh the bin too if it's visible.
function refreshMediaBinIfVisible() {
  const bin = document.getElementById('media-bin');
  if (bin && !bin.classList.contains('hidden')) renderMediaBinStrip();
}

function toggleMediaBin() {
  mediaBinUserHidden = !mediaBinUserHidden;
  try { localStorage.setItem('kairo-media-bin-hidden', mediaBinUserHidden ? '1' : '0'); } catch {}
  updateMediaBinVisibility();
  // Owner: hiding the bin should take its transport bar with it, even if
  // a video happens to still be playing out live — the bar sits right
  // above the bin (see index.html's own comment on why it's a sibling,
  // not nested), so leaving it behind reads as an orphaned control once
  // its bin is gone. If a video really is still playing, the next real
  // onMediaStatus update (timeupdate fires continuously during playback)
  // brings it straight back once the bin — and the bar with it — is shown
  // again, so this only ever hides it, never needs to restore it here.
  if (mediaBinUserHidden) setMediaTransportVisible(false);
}

// The backgrounds that come with Kairo (read-only, media.rs BUILT_IN): a folder of their own, in their own colours.
async function fetchKairoBackgrounds() {
  try {
    const d = await fetchWithTimeout(`${SERVER}/api/media/built-in`).then(r => r.json());
    window.KairoBackgroundDownloads?.take(d.items);
    return (d.items || []).map(it => ({ ...it, name: it.name.replace(/\.[^.]+$/, ''), binSource: 'kairo', binSourceName: 'Kairo backgrounds', tint: window.KairoMoodColors?.ownColors(it.url) || undefined }));
  } catch { return Object.assign([], { missed: true }); }
}
const isKairoBackground = (item) => item && item.binSource === 'kairo';

// All bin + smart-folder media in one flat list, for every picker, the bin and the search.
// The list's own `missed`: what could not be read just now ('bin', 'folders' or a folder's id), so it is not taken for empty.
async function fetchAllMediaItemsForBin() {
  // The bin's, then each folder's: in that order however the answers arrive.
  let binItems = [], folderItems = [];
  const unreachable = [];
  const missed = new Set();
  // The bin itself failing to load looked like an empty bin (files "gone"): it is said.
  const binP = fetchWithTimeout(`${SERVER}/api/media/bin`).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then(bin => { binItems = (bin.items || []).map(it => ({ ...it, binSource: 'bin' })); window.kairoProblemCleared?.('media-bin'); })
    .catch((err) => { missed.add('bin'); window.kairoLog?.('media-bin-load-failed', { error: String(err && err.message || err) }); });
  // Smart folders are fetched in parallel, not one round-trip per folder
  // in sequence — the Media Bin's first paint used to wait on N serial
  // requests for N watched folders.
  const foldersP = fetchWithTimeout(`${SERVER}/api/media/folders`).then(r => r.json())
    .then(foldersRes => Promise.all((foldersRes.folders || []).map(folder =>
      fetchWithTimeout(`${SERVER}/api/media/folders/${folder.id}/items`).then(r => r.json())
        .then(res => {
          if (res.ok === false && res.unreachable) unreachable.push(folder.name);
          return (res.items || []).map(it => ({ ...it, binSource: folder.id, binSourceName: folder.name }));
        })
        .catch(() => { unreachable.push(folder.name); missed.add(folder.id); return []; })
    )))
    .then(lists => { folderItems = lists.flat(); })
    .catch(() => missed.add('folders'));   // problems.js retries and reports the folder listing (load-media)
  await Promise.all([binP, foldersP]);
  mediaBinUnreachable = unreachable;
  return Object.assign([...binItems, ...folderItems], { missed });
}

// Said where a linked folder couldn't be opened.
const unreachableNote = (names) => {
  const note = document.createElement('div');
  note.className = 'svc-empty media-unreachable';
  note.textContent = `Can't open ${names.map(n => `"${n}"`).join(', ')} right now. If it's a cloud folder (iCloud, OneDrive, Dropbox, Google Drive), check its app is running and signed in.`;
  return note;
};

// Drag-and-drop mime for a Media Bin card → a slide grid drop. Custom
// type (not a bare string on 'text/plain') so a drop target can tell
// "this is a Kairo media pick" apart from an ordinary text/file drag
// without guessing from content.
const MEDIA_DRAG_MIME = 'application/x-kairo-media';
// A slide of a deck being dragged to a new place in it, and a Media Bin card being dragged to a new
// place in the bin.
const SLIDE_DRAG_MIME = 'application/x-kairo-slide';
const BIN_DRAG_MIME = 'application/x-kairo-bin';
let slideDragFrom = null;   // the deck a slide is being dragged from (drag data is unreadable until the drop)

function buildMediaBinCard(item) {
  const card = document.createElement('button');
  card.className = 'media-card' + (item.url === liveMediaSrc ? ' is-live' : '');
  card.dataset.url = item.url;
  // Owner: "add a dropzone highlight for where the user wants to drag
  // from media bin directly to slides grid." The Media Bin strip is the
  // one place Media content is ever visible AT THE SAME TIME as another
  // view (Bible/Slides/Timer) — see this function's own header comment
  // and renderMediaBinStrip's — unlike the full Media tab, which closes
  // whatever editor was open (buildMediaCard's own comment), so this is
  // the only surface a real cross-panel drag is even physically possible
  // from. Video isn't draggable here — a 'slides' block's own shape only
  // ever holds a static image (see slidesFor's 'slides' case), so a
  // dropped video would have nowhere valid to land.
  //
  // draggable is only switched on for the actual duration of a mouse
  // press, never left permanently true — same fix already applied to the
  // sidebar row/stack card's own reorder-drag (see their comments): a
  // permanently-draggable element that's ALSO an ordinary click target
  // (this card sends the item on click) let a hair of mouse/trackpad
  // drift silently start a real native drag session, which a confirmed
  // WebKit/macOS bug turned into the unrelated top bar going stale — even
  // when the drag was never actually completed.
  card.draggable = false;
  card.addEventListener('mousedown', () => { card.draggable = true; });
  card.addEventListener('mouseup', () => { card.draggable = false; });
  card.addEventListener('dragstart', (e) => {
    // Any card can move within the bin; a picture can also be dropped into a deck.
    e.dataTransfer.setData(BIN_DRAG_MIME, item.url);
    if (item.kind === 'image') e.dataTransfer.setData(MEDIA_DRAG_MIME, JSON.stringify({ url: item.url, name: item.name }));
    e.dataTransfer.effectAllowed = 'copyMove';
    card.classList.add('svc-item-dragging');
  });
  // Belt-and-suspenders: mouseup won't fire if the drag ends outside
  // the window/over a drop target that swallows it — dragend always
  // fires exactly once a drag session concludes, however it ends.
  card.addEventListener('dragend', () => { card.draggable = false; card.classList.remove('svc-item-dragging'); });
  // Same shared thumbnail builder the Media tab's own grid uses
  // (buildMediaThumb, defined further down with buildMediaCard) — was
  // its own separate copy that never autoplayed a video thumbnail at
  // all, which is exactly "frozen, like an image" for a video the same
  // way the Timer layer's own bug was.
  card.appendChild(buildMediaThumb(item));
  if (item.kind === 'video') {
    const badge = document.createElement('span');
    badge.className = 'media-card-badge';
    badge.textContent = 'VIDEO';
    card.appendChild(badge);
  }
  const label = document.createElement('div');
  label.className = 'media-card-label';
  label.textContent = mediaLabel(item);
  card.appendChild(label);
  window.KairoBackgroundDownloads?.decorate(card, item);
  card.title = `Send "${mediaLabel(item)}" to the media layer`;
  // Same call the Media tab's own grid uses (buildMediaCard, above) — the
  // Media Bin is just a second, always-reachable place to trigger it from
  // Bible/Slides/Timer, not a different mechanism. An earlier version of
  // this tried to inject the pick as a background layer into the current
  // item/segment/theme instead; that path had real bugs and, more
  // fundamentally, never reached Kairo's fully-automatic live-detection
  // sends at all (they broadcast straight from the server with no look
  // attached) — sendMediaItem's independent media layer has neither
  // problem, since it's a separate compositing layer the slide paints
  // over, not something threaded through the slide/theme's own data.
  card.addEventListener('click', () => sendMediaItem(item));
  // Same Fit Mode menu as the Media tab's own grid (buildMediaCard,
  // above) — was missing here entirely, so there was no way to pick
  // Cover/Stretch from the bin at all, only from the Media tab itself.
  card.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const sections = mediaMenuSections(card, item);
    openContextMenu(e.clientX, e.clientY, sections);
  });
  addMediaDelete(card, item);
  return card;
}

// A file the bin stored as "<time>-<random>-crimson.jpg" (so two uploads
// of one name never collide) is shown by the name it was added with.
const mediaLabel = (item) => String(item.name || '').replace(/^\d{10,}-[0-9a-f]{8}-/, '');

// Rename, from a Media Bin card's menu: a field over the card's name (not inside the card, which is a button). The
// file itself is renamed on disk (the extension stays); the card keeps its place in the bin.
function renameMediaItem(card, item) {
  const label = card.querySelector('.media-card-label');
  if (!label || document.querySelector('.media-rename-input')) return;
  // The card's own width, no wider: the field stays over the card it renames.
  const c = card.getBoundingClientRect();
  const r = { left: c.left, top: label.getBoundingClientRect().top - 2, width: c.width };
  const original = mediaLabel(item).replace(/\.[^./\\]+$/, '');
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'media-rename-input';
  input.value = original;
  input.spellcheck = false;
  input.setAttribute('aria-label', `New name for ${mediaLabel(item)}`);
  Object.assign(input.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', boxSizing: 'border-box' });
  document.body.appendChild(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (commit) => {
    if (done) return;
    done = true;
    const typed = input.value.trim();
    input.remove();
    if (!commit || !typed || typed === original) return;
    await applyMediaRename(item, typed);
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}
async function applyMediaRename(item, label) {
  const was = mediaLabel(item);
  try {
    // A cloud folder's sync app may have to be started first (the server does that and waits for it).
    const r = await fetchWithTimeout(renameUrlFor(item), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ label }),
    }, 70_000);
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(kairoErrorText(d, `the server answered ${r.status}`));
    window.kairoProblemCleared?.('media-rename');
    // The same file under its new address: its place in the bin, its fit and what is on air follow it.
    const old = item.url;
    try {
      const order = JSON.parse(readPref(MEDIA_BIN_ORDER_KEY) || '[]');
      if (Array.isArray(order) && order.includes(old)) writePref(MEDIA_BIN_ORDER_KEY, JSON.stringify(order.map(u => (u === old ? d.url : u))));
    } catch { /* the order is a convenience */ }
    if (mediaFitPrefs.has(old)) { setMediaFit(d.url, mediaFitPrefs.get(old)); setMediaFit(old); }
    if (!mediaLoops(old)) { setMediaLoops(d.url, false); setMediaLoops(old, true); }   // Repeat off follows the file too
    if (liveMediaSrc === old) liveMediaSrc = d.url;
    const entry = mediaBinItems.find(x => x.url === old);
    if (entry) { entry.name = d.name; entry.url = d.url; }
    paintMediaBin();
    renderMediaGrid();
  } catch (err) {
    window.kairoProblem?.(`"${was}" couldn't be renamed (${err.message}).`, 'media-rename');
  }
}

// Delete, from a card's trash button (on hover), after a confirmation. Kairo's own Media Bin
// files only: a linked folder's files are the church's own, on its disk, and stay there.
const isBinFile = (item) => String(item.url || '').startsWith('/api/media/bin/file/');
// A file of the Media Bin or of a linked folder is renamed on disk; the server's address for it:
const FOLDER_FILE_URL = /^\/api\/media\/folders\/([^/]+)\/file\/([^/?]+)/;
const canRenameMedia = (item) => !isKairoBackground(item) && (isBinFile(item) || FOLDER_FILE_URL.test(String(item.url || '')));
const renameUrlFor = (item) => {
  const m = FOLDER_FILE_URL.exec(String(item.url || ''));
  return m ? `${SERVER}/api/media/folders/${m[1]}/file/${m[2]}/rename` : `${SERVER}/api/media/bin/${encodeURIComponent(item.name)}/rename`;
};
// Delete one file of the Media Bin, after a confirmation: from the card's trash button and from its right-click menu.
async function deleteMediaFile(item) {
  const name = mediaLabel(item);
  const live = item.url === liveMediaSrc ? ' It is on screen now and stays there until the media layer is cleared.' : '';
  const ok = await confirmDialog(`Delete "${name}" from the Media Bin?${live} Slides that use it will lose it. This can't be undone.`, { title: 'Delete media', confirmLabel: 'Delete', danger: true });
  if (!ok) return;
  try {
    const r = await fetchWithTimeout(`${SERVER}/api/media/bin/${encodeURIComponent(item.name)}`, { method: 'DELETE' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(kairoErrorText(d, r.ok ? 'not found' : `the server answered ${r.status}`));
    window.kairoProblemCleared?.('media-delete');
  } catch (err) {
    window.kairoProblem?.(`"${name}" couldn't be deleted (${err.message}).`, 'media-delete');
    return;
  }
  mediaBinItems = mediaBinItems.filter(x => x.url !== item.url);
  paintMediaBin();
  renderMediaGrid();
}

// The right-click menu of a media card, in the Media tab and in the Media Bin. A picture can be added to a playlist (a video
// cannot be an item of one); only Kairo's own Media Bin files can be renamed or deleted, a linked folder's stay on disk.
function mediaMenuSections(card, item, opts = {}) {
  const sections = [[{ label: 'Fit mode', submenu: mediaFitMenu(item) }]];
  if (item.kind !== 'video') {
    const add = (o) => beginPictureImport(item.url, mediaLabel(item), o);
    sections.push([{ label: 'Add to playlist', submenu: [
      ...playlists.filter(p => !p.isDefault).map(p => ({ label: p.name, onClick: () => add({ playlistId: p.id }) })),
      { label: '+ New playlist', onClick: () => add({ newPlaylistName: 'New playlist' }) },
    ] }]);
  }
  const own = [];
  if (canRenameMedia(item)) own.push({ label: 'Rename…', onClick: () => renameMediaItem(card, item) });
  if (isBinFile(item) && !opts.noDelete) own.push({ label: 'Delete', danger: true, onClick: () => deleteMediaFile(item) });
  if (own.length) sections.push(own);
  return sections;
}
function addMediaDelete(card, item) {
  if (!isBinFile(item)) return;
  card.classList.add('has-del');
  const del = document.createElement('span');
  del.className = 'media-card-del';
  del.setAttribute('role', 'button');
  del.tabIndex = 0;
  del.title = 'Delete from the Media Bin';
  del.setAttribute('aria-label', `Delete ${mediaLabel(item)}`);
  del.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/></svg>';
  const remove = (e) => {
    e.preventDefault();
    e.stopPropagation(); // not a send: the card underneath sends on click
    deleteMediaFile(item);
  };
  del.addEventListener('click', remove);
  del.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') remove(e); });
  del.addEventListener('mousedown', (e) => e.stopPropagation()); // no drag from the trash
  card.appendChild(del);
}

// What's on the media layer now — its card in the bin is outlined, so the
// operator can see what's on air (2026-10-12). Set from the same 'media'
// broadcast the output renders (app.js), cleared with the media layer.
// Videos the web view can't play are converted once by the server (video.rs):
// this resolves to an address that plays — the original when it already does.
const preparedVideo = new Map();   // original url -> converted url
const preparedOrigin = new Map();  // converted url -> original url
const playsAsIs = new Set();       // urls the server already said play as they are: asked once, not on every click
async function playableVideoUrl(url, { force = false, onProgress } = {}) {
  if (preparedVideo.has(url)) return preparedVideo.get(url);
  if (!force && playsAsIs.has(url)) return url;
  for (;;) {
    let r;
    try {
      const res = await fetchWithTimeout(`${SERVER}/api/media/prepare`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, force }),
      });
      r = await res.json();
    } catch (err) { debugLog('media-prepare-failed', { msg: String((err && err.message) || err).slice(0, 200) }); return null; }
    if (r.state === 'native') { playsAsIs.add(url); return url; }
    if (r.state === 'downloading') return url;   // one of Kairo's backgrounds: sent as it is, the screens show its still until it is here
    if (r.state === 'ready') { preparedVideo.set(url, r.url); preparedOrigin.set(r.url, url); return r.url; }
    if (r.state !== 'converting') return null;   // failed, or this install can't convert
    onProgress?.(r.progress || 0);
    await new Promise(res => setTimeout(res, 1000));
    force = true;
  }
}

let liveMediaSrc = null, liveMediaTint = null;   // the tint: the colours one of Kairo's own backgrounds was sent in
function onMediaLive(src, kind, loop = true, tint = null) {
  liveMediaTint = (src && tint) || null;
  liveMediaSrc = (src && preparedOrigin.get(src)) || src || null;
  document.getElementById('media-loop-btn')?.classList.toggle('active', loop !== false);
  // Under the Monitoring screen: the video controls, only while a video is on air.
  const strip = document.getElementById('media-transport');
  if (strip) {
    const isVideo = !!liveMediaSrc && kind === 'video';
    strip.classList.toggle('hidden', !isVideo);
    setMediaTransportVisible(isVideo);
  }
  document.querySelectorAll('.media-card[data-url]').forEach(c => c.classList.toggle('is-live', !!liveMediaSrc && c.dataset.url === liveMediaSrc));
}

// The bin shows one folder at a time when asked (or everything), and its
// thumbnails at the size the operator picks — both remembered.
const MEDIA_BIN_FOLDER_KEY = 'kairo-media-bin-folder';
const MEDIA_BIN_THUMB_KEY = 'kairo-media-bin-thumb';
let mediaBinItems = [];
// Linked folders that couldn't be opened on the last load (a cloud folder whose app isn't
// running, a drive unplugged), by name: said in the bin, not shown as empty.
let mediaBinUnreachable = [];
const readPref = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const writePref = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

function paintMediaBin() {
  const strip = document.getElementById('media-bin-strip');
  const folderSel = document.getElementById('media-bin-folder');
  if (!strip) return;
  // The folder menu, as the Media tab lists them: everything, Kairo's own, the bin's own items, then each folder.
  if (folderSel) {
    const want = readPref(MEDIA_BIN_FOLDER_KEY) || 'all';
    const folders = new Map();
    mediaBinItems.forEach(it => { if (it.binSource !== 'bin' && !isKairoBackground(it)) folders.set(it.binSource, it.binSourceName || 'Folder'); });
    const options = [['all', 'All media'], ['kairo', 'Kairo backgrounds'], ['bin', 'Media Bin'], ...folders];
    folderSel.innerHTML = '';
    options.forEach(([v, label]) => {
      const o = document.createElement('option');
      o.value = v; o.textContent = label;
      folderSel.appendChild(o);
    });
    folderSel.value = options.some(([v]) => v === want) ? want : 'all';
  }
  const source = folderSel?.value || 'all';
  window.KairoBackgroundDownloads?.showAllIn(folderSel?.parentElement, source === 'kairo', document.getElementById('media-bin-transition'));
  const all = orderedBinItems(mediaBinItems);
  const shown = source === 'all' ? all.filter(it => !isKairoBackground(it)) : all.filter(it => it.binSource === source);   // Kairo's own stay in their folder
  strip.innerHTML = '';
  const away = source === 'all' ? mediaBinUnreachable : mediaBinUnreachable.filter(n => folderSel?.selectedOptions?.[0]?.textContent === n);
  if (!shown.length && !away.length) {
    strip.innerHTML = mediaBinItems.length
      ? '<div class="svc-empty">Nothing in this folder yet.</div>'
      : '<div class="svc-empty">No media yet — add some from the Media tab.</div>';
    return;
  }
  shown.forEach(item => strip.appendChild(buildMediaBinCard(item)));
  if (away.length) strip.appendChild(unreachableNote(away));
}

// The bin's own order, once someone has dragged a card: saved on this computer as a list of urls.
// Pictures not in it yet (new ones) come first, newest first, as the server lists them.
const MEDIA_BIN_ORDER_KEY = 'kairo-media-bin-order';
function orderedBinItems(list) {
  let order = [];
  try { order = JSON.parse(readPref(MEDIA_BIN_ORDER_KEY) || '[]'); } catch {}
  const pos = new Map((Array.isArray(order) ? order : []).map((u, i) => [u, i]));
  const fresh = list.filter(it => !pos.has(it.url));
  const known = list.filter(it => pos.has(it.url)).sort((a, b) => pos.get(a.url) - pos.get(b.url));
  return [...fresh, ...known];
}
// Moves the card `url` to slot `index` of the cards on screen (which may be one folder of the bin).
function moveBinItem(url, index) {
  const strip = document.getElementById('media-bin-strip');
  const onScreen = [...(strip?.querySelectorAll(':scope > .media-card') || [])].map(c => c.dataset.url);
  const from = onScreen.indexOf(url);
  if (from < 0 || index === from || index === from + 1) return;
  const before = onScreen[index] ?? null;   // the card it goes in front of; null is after the last shown
  const urls = orderedBinItems(mediaBinItems).map(it => it.url).filter(u => u !== url);
  const lastShown = onScreen.filter(u => u !== url).pop();
  const at = before ? urls.indexOf(before) : urls.indexOf(lastShown) + 1;
  urls.splice(at < 0 ? urls.length : at, 0, url);
  writePref(MEDIA_BIN_ORDER_KEY, JSON.stringify(urls));
  paintMediaBin();
}
(function wireMediaBinReorder() {
  const strip = document.getElementById('media-bin-strip');
  if (!strip) return;
  strip.addEventListener('dragover', (e) => {
    if (!e.dataTransfer.types.includes(BIN_DRAG_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const slot = dropSlot(strip, '.media-card', e.clientX, e.clientY);
    showMediaDropLine(slot.line);
  });
  strip.addEventListener('dragleave', (e) => {
    if (strip.contains(e.relatedTarget)) return;
    // WebKit gives dragleave no relatedTarget: judge by where the pointer is.
    const r = strip.getBoundingClientRect();
    if (e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom) return;
    hideMediaDropLine();
  });
  strip.addEventListener('drop', (e) => {
    const url = e.dataTransfer.getData(BIN_DRAG_MIME);
    if (!url) return;
    e.preventDefault();
    const at = dropSlot(strip, '.media-card', e.clientX, e.clientY).index;
    hideMediaDropLine();
    moveBinItem(url, at);
  });
})();

let mediaBinRetry = null;
async function renderMediaBinStrip() {
  const strip = document.getElementById('media-bin-strip');
  if (!strip) return;
  if (!mediaBinItems.length) strip.innerHTML = '<div class="svc-empty">Loading…</div>';
  const before = JSON.stringify(mediaBinItems);
  const [mine, kairo] = await Promise.all([fetchAllMediaItemsForBin(), fetchKairoBackgrounds()]);
  // A busy moment is not an empty bin: what could not be read stays as it was, and is asked for again (church PC, 20 Dec 2026).
  const missed = mine.missed;
  const kept = (it) => missed.has(it.binSource) || (missed.has('folders') && it.binSource !== 'bin' && it.binSource !== 'kairo');
  mediaBinItems = [...mine, ...mediaBinItems.filter(kept), ...(kairo.missed ? mediaBinItems.filter(isKairoBackground) : kairo)];
  clearTimeout(mediaBinRetry);
  if (missed.size || kairo.missed) mediaBinRetry = setTimeout(refreshMediaBinIfVisible, 5000);
  // The same files as on screen: no repaint, so the thumbnails don't blink.
  if (before !== '[]' && before === JSON.stringify(mediaBinItems) && strip.childElementCount) return;
  paintMediaBin();
}

document.getElementById('media-bin-folder')?.addEventListener('change', (e) => {
  writePref(MEDIA_BIN_FOLDER_KEY, e.target.value);
  paintMediaBin();
});
(function initMediaBinThumbSize() {
  const slider = document.getElementById('media-bin-size');
  const strip = document.getElementById('media-bin-strip');
  if (!slider || !strip) return;
  const saved = parseInt(readPref(MEDIA_BIN_THUMB_KEY) || '', 10);
  if (saved > 0) slider.value = String(saved);
  const apply = () => strip.style.setProperty('--mb-thumb', slider.value + 'px');
  apply();
  slider.addEventListener('input', apply);
  slider.addEventListener('change', () => writePref(MEDIA_BIN_THUMB_KEY, slider.value));
})();

document.getElementById('media-bin-toggle-btn')?.addEventListener('click', toggleMediaBin);
document.getElementById('media-bin-hide-btn')?.addEventListener('click', toggleMediaBin);

// Drag-to-resize — deliberately NOT reusing app.js's initVerticalSplitter:
// that helper resizes a pane that sits ABOVE its splitter (dragging down
// grows it). Here the splitter is the bin's own top edge and the bin
// itself sits at the bottom of .center-stage, so it's the opposite
// relationship — dragging UP (mouse Y decreasing) has to grow it, and the
// element being resized (.media-bin) IS the splitter's own parent, not a
// separate sibling pane.
// The bin has its own height, apart from the left column's boxes. Its top edge drags it taller or
// shorter (dragging up grows it) and the height is kept, also after a restart; a double-click resets it.
const MEDIA_BIN_H_KEY = 'kairo-media-bin-h';
const MEDIA_BIN_H_DEFAULT = 240;
function initMediaBinResize() {
  const bin = document.getElementById('media-bin');
  const splitter = document.getElementById('media-bin-splitter');
  if (!bin) return;
  let own = parseInt(readPref(MEDIA_BIN_H_KEY) || '', 10) || 0;
  bin.style.height = (own || MEDIA_BIN_H_DEFAULT) + 'px';
  if (!splitter) return;
  let startY = 0, startH = 0;
  const onMove = (e) => {
    const room = bin.parentElement.clientHeight - 160;   // the view above keeps some room
    own = Math.round(Math.max(90, Math.min(room, startH - (e.clientY - startY))));
    bin.style.height = own + 'px';
  };
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    splitter.classList.remove('dragging');
    document.body.style.userSelect = '';
    writePref(MEDIA_BIN_H_KEY, String(own));
  };
  splitter.addEventListener('mousedown', (e) => {
    e.preventDefault();
    startY = e.clientY;
    startH = bin.offsetHeight;
    splitter.classList.add('dragging');
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
  splitter.addEventListener('dblclick', () => { own = 0; writePref(MEDIA_BIN_H_KEY, ''); bin.style.height = MEDIA_BIN_H_DEFAULT + 'px'; });
}
initMediaBinResize();

function openStack() {
  showCenterView('stack');
  renderStack();
}
function closeStack() {
  showCenterView('bible');
  activeItemId = null;
  renderSidebar();
}

// Sidebar click: open the stack (if not already) and expand + scroll to it.
// See expandOnly's own comment for why this is single-open rather than
// additive.
function focusInStack(id) {
  // Already the open item: nothing to redraw, only to scroll back to. Redrawing here took the title
  // out from under a double-click's second click, so renaming from the playlist never started.
  const stack = document.getElementById('svc-stack-view');
  const alreadyOpen = activeItemId === id && expanded.size === 1 && expanded.has(id) && stack && !stack.classList.contains('hidden');
  if (!alreadyOpen) {
    activeItemId = id;
    expandOnly(id);
    openStack();
    renderSidebar();
  }
  // Confirmed root cause of the top-bar-disappearing bug: element.scrollIntoView()
  // walks up the ancestor chain to find "the" scrollable container, and in
  // WebKit that walk can still reach body/html and shift the whole page
  // even with overflow:hidden set on both — which folds .top-bar (a normal-
  // flow element at the very top of body) up off the top of the viewport.
  // Fixed by scrolling the ONE container we actually mean (#svc-stack-list)
  // directly via scrollTop, with no ancestor walk that could ever touch
  // anything above that container. Always aligns the newly-focused card to
  // the top rather than just nudging it into view — switching to a
  // different item should start fresh, not land wherever renderStack's own
  // scroll-position restore (for the *previous* item) happened to leave it,
  // which read as "jumps to some random spot in the middle" after scrolling
  // deep into a long item and then picking a different one.
  requestAnimationFrame(() => {
    const card = document.querySelector(`.svc-card[data-id="${CSS.escape(id)}"]`);
    const container = document.getElementById('svc-stack-list');
    if (!card || !container) return;
    const cRect = container.getBoundingClientRect();
    const eRect = card.getBoundingClientRect();
    container.scrollTop += (eRect.top - cRect.top);
  });
}

function openFullEdit(id, slideIndex = 0) {
  activeItemId = id;
  showCenterView('fullscreen');
  renderFullEdit();
  renderSidebar();
  // Opened from a slide's own menu: that slide is the one in view. Only the list scrolls
  // (never the page, see focusInStack).
  if (slideIndex > 0) {
    const host = document.getElementById('svc-flow');
    const row = host && host.querySelectorAll('.svc-flow-row')[slideIndex];
    if (row) host.scrollTop = Math.max(0, row.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop - 8);
  }
}
function closeFullEdit() {
  if (activeItemId) focusInStack(activeItemId); else openStack();
}
