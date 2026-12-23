'use strict';

// Songs found online are offered only when the worship pack holds them (song_lookup.js, setPackCheck).
window.KairoSongLookup?.setPackCheck(async (songs) => {
  const r = await fetchWithTimeout(`${SERVER}/api/songs/in-pack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ songs }) }).then(kairoReply);
  return r && r.pack ? new Set(songs.filter((_, i) => r.held && r.held[i]).map((s) => s.id)) : null;
});

// ── Recently used (Songs/Media pickers) ─────────────────────────────────
// Small localStorage-backed MRU list per content kind — same idiom as
// `kairo-output-themes` (app.js). Stores enough of the item to re-render
// a row/card without a second fetch; a `key` field is the dedupe/lookup
// handle (song id, media item URL, etc.). Entries pointing at something
// that no longer exists are left for the caller to filter at render
// time rather than pruned proactively here.
const RECENTS_MAX = 8;
function recentsStorageKey(kind) { return `kairo-recent-${kind}`; }
function pushRecent(kind, key, data) {
  let list = getRecents(kind);
  list = list.filter(e => e.key !== key);
  list.unshift({ key, ts: Date.now(), ...data });
  list = list.slice(0, RECENTS_MAX);
  try { localStorage.setItem(recentsStorageKey(kind), JSON.stringify(list)); } catch {}
}
function getRecents(kind) {
  try { return JSON.parse(localStorage.getItem(recentsStorageKey(kind)) || '[]'); } catch { return []; }
}

// ── Song bank + persistent Song Library ─────────────────────────────────
// The bundled/imported-JSON hymn bank (src/hymns.js) is read-only and has
// no category — this is the operator's own persistent collection on top
// of it. It merges into the same search/list via hymns.js's
// setLibrarySongs(), so searchHymns() already includes it; librarySongs
// itself is only kept here to know which rows are ours to edit/delete and
// to drive the category-chip filter (bundled hymns never carry a
// category, so they always show under "All Songs").
const SONG_CATEGORIES = [
  { id: 'worship', name: 'Worship' },
  { id: 'praise', name: 'Praise' },
  { id: 'hymn', name: 'Hymn' },
];
let librarySongs = [];
let activeSongCategory = null; // null = "All Songs"
let hymnListQuery = '';

function isLibrarySong(id) { return librarySongs.some(s => s.id === id); }

function syncLibraryIntoHymnBank() {
  if (typeof setLibrarySongs === 'function') setLibrarySongs(librarySongs);
  window.KairoService?.syncSongsToEngine?.(true);   // the engine hears the songs as they are now
}

async function loadSongLibrary() {
  try {
    const r = await fetchWithTimeout(`${SERVER}/api/songs`).then(kairoReply);
    librarySongs = r.songs || [];
    syncLibraryIntoHymnBank();
  } catch (err) { kairoLogFailure('songs-load')(err); }   // the songs already here stay, on the page and in the engine
}

// An assistant added a song to the library (hub 'songs-changed', mcp.rs).
async function onSongsChanged() {
  await loadSongLibrary();
  markSlidesDirty();
  renderHymnList(hymnListQuery);
}

// The same song imported twice (same title and words) isn't added again.
function inLibraryAlready(record) {
  const words = (s) => (s.blocks || []).map(b => (b.lines || []).join('\n') || b.text || '').join('\n\n').trim();
  const title = String(record.title || '').trim().toLowerCase();
  const text = words(record);
  return librarySongs.some(s => String(s.title || '').trim().toLowerCase() === title && words(s) === text);
}

async function addLibrarySong(record) {
  const r = await fetchWithTimeout(`${SERVER}/api/songs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(record),
  }).then(r => r.json());
  if (r.song) { librarySongs.push(r.song); syncLibraryIntoHymnBank(); }
  return r.song || null;
}

async function updateLibrarySong(id, record) {
  const r = await fetchWithTimeout(`${SERVER}/api/songs/${id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(record),
  }).then(r => r.json());
  if (r.song) {
    const idx = librarySongs.findIndex(s => s.id === id);
    if (idx >= 0) librarySongs[idx] = r.song;
    syncLibraryIntoHymnBank();
  }
  return r.song || null;
}

async function deleteLibrarySong(id) {
  await fetchWithTimeout(`${SERVER}/api/songs/${id}`, { method: 'DELETE' });
  librarySongs = librarySongs.filter(s => s.id !== id);
  syncLibraryIntoHymnBank();
  renderHymnList(hymnListQuery);
}

function showSongsLibrary() {
  showCenterView('songs');
  renderSongFolderRail();
  renderHymnList('');
  document.getElementById('hymn-search')?.focus();
}

// "Folder rail" name kept for the DOM id/CSS class (mirrors Media's own
// chip rail exactly) even though these are 3 fixed preset categories, not
// creatable/deletable folders — no add/remove chip, just a filter.
function renderSongFolderRail() {
  renderChipRail(document.getElementById('song-folder-rail'), {
    items: SONG_CATEGORIES,
    getId: cat => cat.id,
    getLabel: cat => cat.name,
    activeId: activeSongCategory,
    allLabel: 'All Songs',
    onSelect: (id) => { activeSongCategory = id; renderSongFolderRail(); renderHymnList(hymnListQuery); },
  });
}

// A song from the bank, through the same "add to playlist" confirm the
// Songs list opens on click (also the global search's Add).
function addHymnViaConfirm(h) {
  pushRecent('song', h.id, { title: h.title, author: h.author, year: h.year });
  addingSong = h.id;
  openAddConfirm(songItem(h), { showDelimiter: true, stay: true });
}

// Songs added to a playlist from here this session, by song: the row then shows Open beside Add, to go to it in its
// playlist. Opening only shows the deck: a slide goes up when the operator clicks it.
const addedSongs = new Map();
let addingSong = null;   // the song whose Add step is open
function noteSongAdded(playlist, item, songId = addingSong) {
  addingSong = null;
  if (songId == null || !item) return;
  addedSongs.set(songId, { playlistId: playlist.id, itemId: item.id });
  // Only the rows of this song change: redrawing the list would move the rows under the pointer while adding the next.
  document.querySelectorAll('#hymn-list .hymn-row').forEach(row => { if (row.songId === songId && !row.querySelector('.hymn-open')) row.querySelector('.hymn-add')?.before(openButton(songId)); });
}
function openButton(songId) {
  const b = document.createElement('span');
  b.className = 'hymn-open modal-btn secondary set-btn'; b.title = 'Open it in its playlist'; b.textContent = 'Open';
  b.addEventListener('click', (e) => { e.stopPropagation(); openAddedSong(songId); });
  return b;
}
function openAddedSong(songId) {
  const at = addedSongs.get(songId);
  const playlist = at && playlists.find(p => p.id === at.playlistId);
  if (!playlist || !playlist.items.some(i => i.id === at.itemId)) { addedSongs.delete(songId); renderHymnList(hymnListQuery); return; }
  if (playlist.id !== activePlaylistId) switchPlaylist(playlist.id);
  focusInStack(at.itemId);
}

const MORE_ICON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';
function buildHymnRow(h) {
  const isLib = isLibrarySong(h.id);
  const row = document.createElement('button');
  row.className = 'hymn-row';
  // Library songs commonly have no author/year (unlike bundled hymns,
  // which always carry both) — omit each blank part instead of printing
  // an empty string or literal "null".
  const subParts = [h.author, h.year, `${h.blocks.length} ${h.blocks.length === 1 ? 'section' : 'sections'}`].filter(Boolean);
  row.innerHTML =
    `<div class="hymn-row-main"><div class="hymn-title">${escapeHtml(h.title)}</div>` +
    `<div class="hymn-sub">${escapeHtml(subParts.join(' · '))}</div></div>` +
    `<span class="hymn-add modal-btn secondary set-btn" title="Add to ${escapeHtml(service?.name || 'the playlist')}">Add to playlist</span>` +
    `<span class="hymn-more modal-btn secondary set-btn" role="button" aria-label="More for ${escapeHtml(h.title)}" aria-haspopup="menu" title="More">${MORE_ICON}</span>`;
  // Add puts it in the open playlist at once and stays here, to add the next one; the rest of the row opens the
  // step that also chooses the playlist, the theme and the lines per slide.
  row.title = 'Choose the playlist, theme and lines per slide';
  row.addEventListener('click', () => addHymnViaConfirm(h));
  row.songId = h.id;
  if (addedSongs.has(h.id)) row.querySelector('.hymn-add').before(openButton(h.id));
  const add = row.querySelector('.hymn-add');
  add.addEventListener('click', (e) => {
    e.stopPropagation();
    if (add.classList.contains('is-added')) return;   // the second click of a double-click adds nothing more
    pushRecent('song', h.id, { title: h.title, author: h.author, year: h.year });
    noteSongAdded(service, addHymnToPlaylist(h), h.id);
    add.textContent = 'Added';
    add.classList.add('is-added');
    setTimeout(() => { add.textContent = 'Add to playlist'; add.classList.remove('is-added'); }, 1600);
  });
  // ⋯ and right-click open the same menu. A bundled hymn can't be edited or deleted, but a copy of it is a song of the library.
  const edit = () => openAddConfirm({ ...songItem(h), category: h.category || null }, { destination: 'library', libraryId: h.id });
  const menu = () => [
    [
      ...(isLib ? [{ label: 'Edit', onClick: edit }] : []),
      { label: 'Choose playlist and theme…', onClick: () => addHymnViaConfirm(h) },
      { label: 'Duplicate', onClick: async () => { await addLibrarySong({ title: `${h.title} copy`, author: h.author, year: h.year, category: h.category || null, blocks: h.blocks }); renderHymnList(hymnListQuery); } },
    ],
    ...(isLib ? [[{ label: 'Delete', danger: true, onClick: () => confirmDeletePopover(row, `Delete "${h.title}" from your Song Library?`, () => deleteLibrarySong(h.id)) }]] : []),
  ];
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); openContextMenu(e.clientX, e.clientY, menu()); });
  row.querySelector('.hymn-more').addEventListener('click', (e) => {
    e.stopPropagation();
    openPopover(e.currentTarget, (pop) => buildContextMenu(pop, menu()));
  });
  return row;
}

// ── Online results, under the library's own ───────────────────────────────────────────────────────────────────────────────
// A typed title, or a line of a song's words, is also looked up (song_lookup.js, the worship pack): worship songs only, one version of each, each with buttons to
// add it to the open playlist (it is kept in the library too) or only to the library. It searches by itself half a second after typing stops, unless the church switched "Look up
// unknown worship songs online" off (Settings → Integrations): then nothing is searched.
// The lyrics site limits how often it is asked, and sung songs need it too: a search waits for a pause in the typing.
const ONLINE_MIN_CHARS = 3, ONLINE_DELAY_MS = 400;
const onlineSearch = { query: '', state: 'idle', results: [], seq: 0, timer: null };

// A typed line of a song's words ("anywhere your name is glorified"), or a song's title ("Oluwatosin"), is found in the worship
// pack, an index of the lines and titles of thousands of worship songs kept by the server (no network for that part); the words of
// the few best are then fetched by id.
async function packSongsFor(q) {
  if (q.trim().length < 3) return [];
  try {
    const r = await fetchWithTimeout(`${SERVER}/api/songs/find`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: q }) }, 6000);
    const hits = (await kairoReply(r)).results || [];
    const got = await Promise.all(hits.map(async (h) => {
      try { const lyrics = await lrclibLyricsById(h.id); return lyrics && lyrics.trim() ? { id: h.id, title: h.title, author: h.author, lyrics } : null; } catch { return null; }
    }));
    return got.filter(Boolean);
  } catch { return []; }
}

const onlineSong = (r) => ({ title: r.title, author: r.author, text: r.lyrics });
const librarySong = (h) => ({ title: h.title, author: h.author, text: (h.blocks || []).flatMap((b) => b.lines || []).join(' ') });

async function runOnlineSearch(q) {
  const SL = window.KairoSongLookup;
  const seq = ++onlineSearch.seq;
  onlineSearch.query = q; onlineSearch.state = 'busy'; onlineSearch.results = []; onlineSearch.why = '';
  // Both lookups start together and each shows as soon as it lands: the pack's songs first, then the ones found online that are
  // not the same song by their words (song_identify.js sameSong), whoever sings it.
  let fromPack = [], byTitle = [], titleFailed = false, busy = false;
  const show = () => {
    if (seq !== onlineSearch.seq) return;
    onlineSearch.results = window.KairoSongIdentify.uniqueSongs([...fromPack, ...byTitle], onlineSong, null, true);
    renderHymnList(hymnListQuery);
  };
  await Promise.all([
    packSongsFor(q).then((r) => { fromPack = r; show(); }),
    SL.searchTitle(SL.lyricsJson, q, 6).then((r) => { byTitle = r || []; show(); }).catch((err) => {
      titleFailed = true;
      busy = !!err?.busy;
      onlineSearch.why = String((err && err.message) || err || '');
      if (!busy && typeof kairoLogFailure === 'function') kairoLogFailure('song-online-search')(err);
    }),
  ]);
  if (seq !== onlineSearch.seq) return;
  onlineSearch.state = titleFailed && !onlineSearch.results.length ? (busy ? 'busy-site' : 'error') : 'done';
  renderHymnList(hymnListQuery);
}

// Runs alongside the library search, waiting only long enough to skip the keystrokes of a word still being typed.
function scheduleOnlineSearch(q) {
  if (!window.KairoSongLookup || q.length < ONLINE_MIN_CHARS || settings.songLookupOnline === false || onlineSearch.query === q) return;
  clearTimeout(onlineSearch.timer);
  onlineSearch.seq++;
  onlineSearch.query = q; onlineSearch.state = 'busy'; onlineSearch.results = [];
  onlineSearch.timer = setTimeout(() => { if (String(hymnListQuery || '').trim() === q) runOnlineSearch(q); }, ONLINE_DELAY_MS);
}

function onlineRow(text, className) {
  const row = document.createElement('div');
  row.className = `svc-empty svc-online-note ${className || ''}`.trim();
  row.textContent = text;
  return row;
}

function buildOnlineResult(r) {
  const card = document.createElement('div');
  card.className = 'svc-online-row';
  const head = document.createElement('div');
  head.className = 'svc-online-head';
  const title = document.createElement('span');
  title.className = 'svc-online-title';
  title.textContent = r.author ? `${r.title} · ${r.author}` : r.title;
  const globe = document.createElement('span');
  globe.className = 'cand-globe';
  globe.title = 'Found online, in a free lyrics database. Check the words before they go up.';
  globe.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.6 2.6 4 5.6 4 9s-1.4 6.4-4 9c-2.6-2.6-4-5.6-4-9s1.4-6.4 4-9z"/></svg>';
  head.append(title, globe);
  const text = document.createElement('div');
  text.className = 'svc-online-text';
  text.textContent = window.KairoSongLookup.previewLines(r.lyrics);
  const actions = document.createElement('div');
  actions.className = 'svc-online-actions';
  const button = (label, title, toPlaylist) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'modal-btn secondary set-btn';
    b.textContent = label; b.title = title;
    b.addEventListener('click', () => save(toPlaylist));
    actions.appendChild(b);
  };
  const busy = (on) => actions.querySelectorAll('button').forEach((b) => { b.disabled = on; });
  const save = async (toPlaylist) => {
    busy(true);
    const playlist = service;   // the one open when it was pressed
    const record = { title: r.title, author: r.author, year: null, themeId: null, category: activeSongCategory || null, blocks: window.KairoSongLookup.lyricsToBlocks(r.lyrics) };
    await window.KairoSongTranslations?.tag(record.blocks, r.id);
    const saved = await addLibrarySong(record).catch(() => null);
    if (!saved) { busy(false); window.kairoProblem?.(`${r.title} couldn’t be saved to the library.`, 'song-library-save'); return; }
    // Now a song of the library: its row there shows Open, to go to it in the playlist.
    if (toPlaylist) {
      pushRecent('song', saved.id, { title: saved.title, author: saved.author, year: saved.year });
      noteSongAdded(playlist, addHymnToPlaylist(saved, playlist), saved.id);
    }
    renderHymnList(hymnListQuery);   // the library holds it now, so it leaves the online results (appendOnlineBlock)
  };
  button('Add to library', 'Keep it in the song library only', false);
  button('Add to playlist', `Add to ${service?.name || 'the playlist'}, and keep it in the song library`, true);
  card.append(head, text, actions);
  return card;
}

// Appends the online part of the list for the query now in the box.
function appendOnlineBlock(host, q) {
  if (!window.KairoSongLookup || q.length < ONLINE_MIN_CHARS) return;
  scheduleOnlineSearch(q);
  if (onlineSearch.query !== q) return;                         // online lookup is off
  if (onlineSearch.state === 'busy' && !onlineSearch.results.length) host.appendChild(onlineRow('Searching online…'));
  else if (onlineSearch.state === 'busy-site') host.appendChild(onlineRow('Online lyrics are paused for a moment (too many searches). Try again shortly.'));
  else if (onlineSearch.state === 'error') host.appendChild(onlineRow(`Couldn’t reach the lyrics database${onlineSearch.why ? ` (${onlineSearch.why.replace(/^TypeError:\s*/, '').slice(0, 80)})` : ''}.`));
  else if (onlineSearch.state === 'done' && !onlineSearch.results.length) host.appendChild(onlineRow('No worship songs found online.'));
  if (onlineSearch.results.length) {
    // Not the ones the library already holds.
    const SI = window.KairoSongIdentify, titles = new Map();
    (window.allHymns?.() || []).forEach((h) => { const k = SI.normTitle(h.title); titles.set(k, (titles.get(k) || []).concat(h)); });
    const fresh = onlineSearch.results.filter((r) => !(titles.get(SI.normTitle(r.title)) || []).some((h) => SI.sameSong(librarySong(h), onlineSong(r))));
    if (!fresh.length) host.appendChild(onlineRow('Nothing new online: those songs are in your library.'));
    fresh.forEach((r) => host.appendChild(buildOnlineResult(r)));
  }
}

function renderHymnList(query) {
  hymnListQuery = query || '';
  const host = document.getElementById('hymn-list');
  if (!host || typeof searchHymns !== 'function') return;
  let results = uniqueHymns(searchHymns(query));
  // Nothing typed: the church's own songs first, the newest on top, then the hymn bank.
  if (!hymnListQuery) results = [...results.filter(h => isLibrarySong(h.id)).reverse(), ...results.filter(h => !isLibrarySong(h.id))];
  if (activeSongCategory != null) {
    results = results.filter(h => {
      // The bundled 286-hymn bank has no per-song category (it's a
      // read-only import, not the operator's own tagged library) — but
      // every one of those songs genuinely IS a hymn by origin, so the
      // "Hymn" chip specifically must include all of them, not just
      // library songs someone happened to tag category:'hymn'. Real
      // incident this fixes: selecting "Hymn" showed nothing from the
      // actual hymn bank at all — only the operator's own manually-
      // tagged library entries, which for most operators is empty.
      if (activeSongCategory === 'hymn' && !isLibrarySong(h.id)) return true;
      return isLibrarySong(h.id) && librarySongs.find(s => s.id === h.id)?.category === activeSongCategory;
    });
  }
  host.innerHTML = '';

  // "Recently Used" only makes sense as a view of the *unfiltered* bank —
  // under a category chip or an active search it'd just be confusing
  // noise ("why is this here, I filtered it out"), so it only shows when
  // both are cleared. Recent picks still also appear in the full list
  // below; this is a shortcut to the top, not a separate silo.
  if (activeSongCategory == null && !hymnListQuery) {
    const recentHymns = getRecents('song')
      .map(r => results.find(h => h.id === r.key))
      .filter(Boolean);
    renderRecentsSection(host, { items: recentHymns, buildItem: buildHymnRow, allLabel: 'All Songs' });
  }

  if (!results.length) {
    const q = String(hymnListQuery || '').trim();
    scheduleOnlineSearch(q);
    // Said only when the online lookup has nothing to show either.
    if (onlineSearch.query !== q || (onlineSearch.state !== 'busy' && !onlineSearch.results.length)) {
      host.insertAdjacentHTML('beforeend', '<div class="svc-empty">No songs match that search</div>');
    }
    // The sites added under Settings → Integrations, in order: a web link opens in the computer's browser (app.js).
    if (q && window.KairoLyricSources) {
      window.KairoLyricSources.links(q + ' lyrics').forEach((l) => {
        const a = document.createElement('a');
        a.className = 'svc-empty svc-web-link';
        a.target = '_blank'; a.rel = 'noopener'; a.href = l.url;
        a.textContent = `Search ${l.name} for “${q}”`;
        host.appendChild(a);
      });
    }
    appendOnlineBlock(host, q);
    return;
  }
  // The songs that hold the typed words, then the ones found online, then the library's that only resemble them.
  const q = String(hymnListQuery || '').trim(), sure = new Set(q.length >= ONLINE_MIN_CHARS ? surelyMeant(results, q) : results);
  results.filter(h => sure.has(h)).forEach(h => host.appendChild(buildHymnRow(h)));
  appendOnlineBlock(host, q);
  results.filter(h => !sure.has(h)).forEach(h => host.appendChild(buildHymnRow(h)));
}
