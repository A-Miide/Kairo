'use strict';

// ── Saving: a file on disk, a copy in the page's storage when it fits ──────
// The page's storage is capped at a few megabytes; a 151-slide ProPresenter deck with its
// pictures filled it and every change after that was lost on restart (church PC, 22 Nov 2026).
// The playlists now go to the server's playlists.json (playlists.rs), each picture once: a
// background on every slide is one entry in `media`, referred to as MEDIA_REF + its index.
const MEDIA_REF = '\u0000kairo-media:';
let playlistsSavedAt = 0;
// Nothing is written to disk until the disk copy has been read (syncPlaylistsFromDisk): an empty
// first start must never replace the playlists saved there.
let diskReady = false, diskPending = false;
// Every change counts one up; the count the disk last took tells the close flush whether anything is unsaved.
let editSeq = 0, diskSeq = 0;
// Each save carries one more than the last revision the page knows of (its own last save, or the
// disk's when it read it), so the server refuses a slower, older save that arrives after a newer
// one, and a save that would overwrite a change the page hasn't read yet: an assistant's addition
// is stamped with the time (playlists.rs update), always past this count.
let saveRevision = 0;
// What the page last saved or read from disk (playlistKeys): an assistant's addition is what the
// disk has beyond it (mergeAddedPlaylists).
let knownPlaylistKeys = new Set();
// A save is due (saveToDisk); the disk has a change the page hasn't read in yet.
let putWanted = false, mergeWanted = false;
// What the page's own stored copy said it had last saved or read (loadAll): on start, a disk copy
// that lost to the page's newer one still brings in what an assistant added that the page never read.
let storedKnownKeys = null;
// The page's own copy, with what it knows of the disk, so an addition it never read can be told apart
// from something it deleted (syncPlaylistsFromDisk).
function localCopy() {
  return JSON.stringify({ playlists, activePlaylistId, savedAt: playlistsSavedAt, known: [...knownPlaylistKeys] });
}
function packPlaylists() {
  const media = [], seen = new Map();
  saveRevision += 1;
  const json = JSON.stringify({ v: 2, savedAt: playlistsSavedAt, revision: saveRevision, activePlaylistId, playlists }, (k, v) => {
    if (typeof v !== 'string' || v.length < 2048 || !v.startsWith('data:')) return v;
    let i = seen.get(v);
    if (i === undefined) { i = media.length; media.push(v); seen.set(v, i); }
    return MEDIA_REF + i;
  });
  // `media` is filled while the rest is written, so it goes in last.
  return json.slice(0, -1) + ',"media":' + JSON.stringify(media) + '}';
}
function unpackPlaylists(text) {
  const raw = JSON.parse(text);
  const media = Array.isArray(raw.media) ? raw.media : [];
  if (!media.length) return raw;
  const expand = (v) => {
    if (typeof v === 'string') return v.startsWith(MEDIA_REF) ? (media[+v.slice(MEDIA_REF.length)] ?? '') : v;
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) v[i] = expand(v[i]); return v; }
    if (v && typeof v === 'object') { for (const k of Object.keys(v)) v[k] = expand(v[k]); return v; }
    return v;
  };
  return expand(raw);
}

// Pictures live on disk, not in the page (owner, 24 Nov 2026): one still held inline (a deck saved
// before, a picture added by hand) is kept as a file by the server and replaced by its address.
// Each picture is sent once; one the server can't keep stays inline and is tried again next save.
async function picturesToDisk() {
  const found = new Map();
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach((x, i) => visit(x, (n) => { v[i] = n; }));
    else if (v && typeof v === 'object') Object.keys(v).forEach(k => visit(v[k], (n) => { v[k] = n; }));
  };
  const visit = (x, set) => {
    if (typeof x === 'string') {
      if (x.length >= 2048 && x.startsWith('data:image/')) { if (!found.has(x)) found.set(x, []); found.get(x).push(set); }
    } else walk(x);
  };
  walk(playlists);
  let moved = 0;
  for (const [dataUrl, setters] of found) {
    try {
      const res = await fetchWithTimeout(`${SERVER}/api/pp-assets`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dataUrl }),
      }, 60000);
      const d = await res.json();
      if (res.ok && d.ok && typeof d.url === 'string') { setters.forEach(set => set(d.url)); moved++; }
    } catch { /* stays inline until the next save */ }
  }
  return moved > 0;
}

async function putPlaylists() {
  putWanted = false;
  const seq = editSeq;
  // Known from the moment it is sent: a save that lands and whose answer is lost is on disk all the same, and what the page
  // deletes after must not come back as an assistant's addition.
  const keys = playlistKeys(playlists);
  keys.forEach(k => knownPlaylistKeys.add(k));
  const res = await fetchWithTimeout(`${SERVER}/api/playlists`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: packPlaylists(),
  }, 60000);
  if (res.status === 409) {
    // The disk holds a change this page hasn't read (an assistant's addition): read it in first,
    // then save what is on screen with it, numbered past it.
    const d = await res.json().catch(() => ({}));
    if (typeof d.revision === 'number') saveRevision = Math.max(saveRevision, d.revision);
    mergeWanted = true;
    putWanted = true;
    return;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  diskSeq = seq;
  knownPlaylistKeys = keys;
}

// An assistant's additions (mcp.rs, hub 'playlists-changed'), read from disk into the page's own
// playlists: added, never replacing what the page has, so an edit not saved yet stays. Runs inside
// diskSave, so no save of this page is on its way meanwhile.
async function mergePlaylistsFromDisk() {
  const res = await fetchWithTimeout(`${SERVER}/api/playlists`, {}, 30000);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const disk = unpackPlaylists(await res.text());
  mergeWanted = false;
  if (!disk || disk.none || !Array.isArray(disk.playlists)) return;
  if (typeof disk.revision === 'number') saveRevision = Math.max(saveRevision, disk.revision);
  playlistsSavedAt = Math.max(playlistsSavedAt, disk.savedAt || 0);
  const added = mergeAddedPlaylists(playlists, disk.playlists, knownPlaylistKeys);
  // What the disk holds is known now: something the page removes later isn't brought back.
  playlistKeys(disk.playlists).forEach(k => knownPlaylistKeys.add(k));
  if (!added) return;
  if (ensureDefaultPlaylist()) putWanted = true;
  try { localStorage.setItem(PLAYLISTS_KEY, localCopy()); } catch {}
  if (!playlists.some(p => p.id === activePlaylistId)) activePlaylistId = playlists[0]?.id || null;
  service = playlists.find(p => p.id === activePlaylistId) || null;
  markSlidesDirty();
  syncFollowerToPlaylists();
  renderPlaylistSwitcher(); renderSidebar(); renderStack();
}

// The playlists go to disk first, so the last edit is kept even if Kairo closes while pictures
// are still moving to disk; when pictures moved, the playlists go again with their addresses.
// A change on disk the page hasn't read (mergeWanted) comes in before any save goes.
let saveFailures = 0;   // in a row
const diskSave = serialSaves(async () => {
  try {
    for (let tries = 0; (mergeWanted || putWanted) && tries < 3; tries++) {
      if (mergeWanted) await mergePlaylistsFromDisk();
      if (putWanted) await putPlaylists();
    }
    if (!putWanted && !mergeWanted && await picturesToDisk()) {
      try { localStorage.setItem(PLAYLISTS_KEY, localCopy()); } catch {}
      renderStack();
      await putPlaylists();
    }
    // Still refused after a merge (the disk changed again meanwhile): another go shortly.
    if (putWanted || mergeWanted) { setTimeout(diskSave, 1000); return; }
    saveFailures = 0;
    if (diskSeq === editSeq) window.kairoProblemCleared?.('playlists-save');
  } catch (err) {
    // The disk is the copy that always holds: if it can't be written, the operator must know, and it is tried again until it
    // can. An assistant's addition that couldn't be read in is only logged.
    if (!saveFailures) debugLog('playlists-save-failed', { error: String(err && err.message || err) });
    if (diskSeq !== editSeq) putWanted = true;
    if (putWanted || mergeWanted) setTimeout(diskSave, diskRetryDelay(saveFailures++));
    if (diskSeq !== editSeq) window.kairoProblem?.('Playlist changes couldn’t be saved to this computer. Check its free disk space.', 'playlists-save');
  }
});
let diskSaveTimer = null;
function saveToDisk() {
  putWanted = true;
  clearTimeout(diskSaveTimer);
  diskSaveTimer = setTimeout(diskSave, 400);
}

function saveAll() {
  editSeq++;
  if (diskReady) playlistsSavedAt = Date.now();
  try {
    localStorage.setItem(PLAYLISTS_KEY, localCopy());
  } catch {
    // Too big for the page's storage (picture-heavy decks): the disk copy holds them. An old
    // copy left here would be loaded first on the next start, so it goes, but only once the
    // disk has been reached: until then it is the only copy there is.
    if (diskReady) try { localStorage.removeItem(PLAYLISTS_KEY); } catch {}
  }
  if (diskReady) saveToDisk(); else diskPending = true;
  syncFollowerToPlaylists();
}

// Closing the window: what the disk doesn't have yet goes with the page as it closes. A request
// then carries at most 64 KB; a bigger set keeps the page's copy and the last save that landed.
let closeFlushedSeq = -1;
function flushOnClose() {
  try { localStorage.setItem(PLAYLISTS_KEY, localCopy()); } catch {}
  if (!diskReady || diskSeq === editSeq || closeFlushedSeq === editSeq) return;
  const body = packPlaylists();
  if (!fitsKeepalive(body)) return;
  closeFlushedSeq = editSeq;
  fetch(`${SERVER}/api/playlists`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});   // the window is closing: the copy in this window's storage is the fallback
}
window.addEventListener('pagehide', flushOnClose);
window.addEventListener('beforeunload', flushOnClose);

// On start: the disk copy wins when it is newer than the page's (or the page has none),
// and a first start with this version puts the page's playlists on disk.
async function syncPlaylistsFromDisk(attempt = 0) {
  let text;
  try {
    const res = await fetchWithTimeout(`${SERVER}/api/playlists`, {}, 30000);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    text = await res.text();
  } catch (err) {
    // The server not up yet: try again until it answers (changes meanwhile stay in the page and
    // go to disk after). After a minute or so the operator is told, so it never fails silently.
    if (attempt === 6) {
      debugLog('playlists-disk-unreachable', { error: String(err && err.message || err) });
      window.kairoProblem?.('Kairo’s server isn’t answering, so playlist changes aren’t saved to this computer yet. Kairo keeps trying.', 'playlists-save');
    }
    setTimeout(() => syncPlaylistsFromDisk(attempt + 1), diskRetryDelay(attempt));
    return;
  }
  if (attempt >= 6) window.kairoProblemCleared?.('playlists-save');
  let disk = null;
  try { disk = unpackPlaylists(text); } catch (err) { debugLog('playlists-disk-unreadable', { msg: String((err && err.message) || err).slice(0, 200), length: (text || '').length }); }
  diskReady = true;
  const usable = disk && !disk.none && Array.isArray(disk.playlists);
  if (usable && typeof disk.revision === 'number') saveRevision = Math.max(saveRevision, disk.revision);
  // Newer only for what an assistant added (pageSavedAt, playlists.rs update), it may lack the page's last edit.
  const unsaved = usable && storedKnownKeys && disk.pageSavedAt < playlistsSavedAt;
  if (!usable || (((disk.savedAt || 0) <= playlistsSavedAt || unsaved) && playlists.length)) {
    // The page's copy is the newest (or the disk has none yet): it goes to disk, with anything an
    // assistant added that the page never read in (Kairo quit just after it, with an edit unsaved).
    const added = usable && storedKnownKeys ? mergeAddedPlaylists(playlists, disk.playlists, storedKnownKeys) : 0;
    storedKnownKeys = null;
    knownPlaylistKeys = playlistKeys(playlists);
    if (usable) playlistKeys(disk.playlists).forEach(k => knownPlaylistKeys.add(k));
    if (added && ensureDefaultPlaylist()) diskPending = true;
    if (added) { markSlidesDirty(); syncFollowerToPlaylists(); renderPlaylistSwitcher(); renderSidebar(); renderStack(); }
    if (diskPending || !usable || added || unsaved) { diskPending = false; playlistsSavedAt = Date.now(); saveToDisk(); }
    else diskSeq = editSeq;
    return;
  }
  diskPending = false;
  diskSeq = editSeq;
  storedKnownKeys = null;
  knownPlaylistKeys = playlistKeys(disk.playlists);
  const moved = window.KairoServiceLogic.showHiddenPlaylists(disk.playlists);
  playlists = moved.playlists;
  playlistsSavedAt = disk.savedAt || 0;
  activePlaylistId = disk.activePlaylistId && playlists.some(p => p.id === disk.activePlaylistId)
    ? disk.activePlaylistId : (playlists[0]?.id || null);
  service = playlists.find(p => p.id === activePlaylistId) || null;
  if (ensureDefaultPlaylist()) saveAll();
  markSlidesDirty();
  syncFollowerToPlaylists();
  renderSidebar(); renderStack();
  // Saved by an earlier Kairo with its pictures inline: they move to disk now (picturesToDisk).
  if (moved.changed || text.includes('"data:image/')) saveToDisk();
}

// An assistant added to the saved playlists (hub 'playlists-changed', by: 'assistant'). Before the
// disk copy has been read, that read brings the addition in by itself.
function onPlaylistsChanged(msg) {
  if (!diskReady || (msg && msg.by && msg.by !== 'assistant')) return;
  mergeWanted = true;
  diskSave();
}
// Alias — the bulk of this file predates multi-playlist support and just
// wants "persist whatever changed", which is always the whole set now.
// Timer segments aren't playlist items (they live server-side, see
// segments.js), so Full-scale edit's normal "mutate item, call
// saveService()" autosave path (app.js's writeItemSlideStyleFromSynthetic)
// wouldn't actually persist anything for one — this is the one place
// that needs to know the difference and redirect to the server instead.
function saveService() {
  markSlidesDirty();
  // A pin for a theme the deck no longer uses goes (picking that theme
  // again later means the theme as it is then).
  let unpinned = false;
  allItems().forEach(it => {
    if (!it.themePins) return;
    const ids = themeIdsOf(it);
    Object.keys(it.themePins).forEach(id => { if (!ids.has(id)) { delete it.themePins[id]; unpinned = true; } });
    if (!Object.keys(it.themePins).length) delete it.themePins;
  });
  if (unpinned) saveThemeVersions();
  saveAll();
  if (window.KairoItemStyleEditor?.isOpen?.()) {
    const item = window.KairoItemStyleEditor.getItem();
    if (item?.type === 'timer') {
      fetchWithTimeout(`${SERVER}/api/segments/${item.id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ themeId: item.themeId ?? null, slideStyles: item.slideStyles || {} }),
      }).catch(() => {});   // problems.js reports a failed save (Save the timer)
    }
  }
}

// open: false where the caller opens the item it wants itself: the stack is drawn once, not twice.
function switchPlaylist(id, { open = true } = {}) {
  const p = playlists.find(x => x.id === id);
  if (!p) return;
  activePlaylistId = id;
  service = p;
  activeItemId = null;
  saveAll();
  renderPlaylistSwitcher();
  renderSidebar();
  // Entering a playlist is like opening a folder — it should actually show
  // its contents, not just quietly become the target of the next action.
  if (open) openStack();
}

function createPlaylist(name) {
  let fresh = 'New Playlist';
  for (let n = 2; playlists.some(x => x.name === fresh); n++) fresh = `New Playlist ${n}`;
  const p = { id: uid('pl'), name: name || fresh, items: [] };
  playlists.push(p);
  saveAll();
  return p;
}

// A copy right after the original, named "… copy" (then "… copy 2"); Default can't be copied.
function duplicatePlaylist(id) {
  const p = playlists.find(x => x.id === id);
  if (!p || p.isDefault) return null;
  let name = `${p.name} copy`;
  for (let n = 2; playlists.some(x => x.name === name); n++) name = `${p.name} copy ${n}`;
  const copy = window.KairoServiceLogic.copyPlaylist(p, uid, name);
  playlists.splice(playlists.indexOf(p) + 1, 0, copy);
  saveAll();
  renderPlaylistsBlock();
  return copy;
}

function renamePlaylist(id, name) {
  const p = playlists.find(x => x.id === id);
  if (!p || !name.trim() || p.isDefault) return;
  p.name = name.trim();
  saveAll();
  renderPlaylistSwitcher();
}

// The Media Bin files a playlist's items use (a linked folder's files are the church's own and are never listed here).
const BIN_FILE = /\/api\/media\/bin\/file\/([^"?\\]+)/g;
function binFilesOf(list) {
  const names = new Set();
  for (const m of JSON.stringify(list || []).matchAll(BIN_FILE)) { try { names.add(decodeURIComponent(m[1])); } catch { names.add(m[1]); } }
  return names;
}
// Files only this playlist uses: one that another playlist still shows is kept.
function binFilesOnlyIn(id) {
  const mine = binFilesOf(playlists.find(p => p.id === id)?.items);
  const others = binFilesOf(playlists.filter(p => p.id !== id).map(p => p.items));
  return [...mine].filter(n => !others.has(n));
}
async function deleteBinFiles(names) {
  let failed = 0;
  for (const name of names) {
    try {
      const r = await fetchWithTimeout(`${SERVER}/api/media/bin/${encodeURIComponent(name)}`, { method: 'DELETE' });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) failed++;
    } catch { failed++; }
  }
  if (failed && typeof toast === 'function') toast(`${failed} of ${names.length} files couldn't be deleted from the Media Bin`, 'error');
  else if (names.length && typeof toast === 'function') toast(`Deleted ${names.length} ${names.length === 1 ? 'file' : 'files'} from the Media Bin`, 'success');
  if (typeof refreshMediaBinIfVisible === 'function') refreshMediaBinIfVisible();
}

function deletePlaylist(id, { deleteFiles = false } = {}) {
  const target = playlists.find(p => p.id === id);
  if (target?.isDefault) {
    if (typeof toast === 'function') toast("Default can't be deleted", 'error');
    return;
  }
  if (deleteFiles) deleteBinFiles(binFilesOnlyIn(id));
  playlists = playlists.filter(p => p.id !== id);
  if (activePlaylistId !== id) { saveAll(); return; }
  // The active playlist was removed — hop to whatever's left, or fall back
  // to the same empty state a brand-new install starts in (the "create a
  // playlist" prompt already handles service === null everywhere it's read).
  if (playlists.length) {
    switchPlaylist(playlists[0].id);
  } else {
    activePlaylistId = null;
    service = null;
    activeItemId = null;
    saveAll();
    renderPlaylistSwitcher();
    renderSidebar();
  }
}

const uid = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const activeItem = () => findItem(activeItemId);
// "Song" is reserved for content actually picked from the Song/Hymn bank
// (songBank flag, set in renderHymnList's add handler) — imported/chunked
// text also uses type:'song' internally for its linesPerSlide machinery,
// but that's an implementation detail, not something the operator picked
// a song for, so it reads as "Slides" like everything else that isn't.
const typeLabel = item => {
  if (item.type === 'song' && !item.songBank) return 'Slides';
  return { song: 'Song', slides: 'Slides', image: 'Image', scripture: 'Scripture' }[item.type] || item.type;
};
