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

// ── Songs the library lacks, under its own ────────────────────────────────────────────────────────────────────────────────
// What is typed, a title or any part of a song's words, is looked up twice. First in Kairo's own list of worship songs, on this
// computer: at once, whatever the internet does. Then, when the typing has stopped, in the lyrics site, which finds titles and
// artists only but has the newest songs. Worship songs only, each with buttons to add it to the open playlist (it is kept in the
// library too) or only to the library. Nothing is looked up when the church switched "Look up unknown worship songs online" off
// (Settings → Integrations): the words of a song come from the site.
// The site refuses more than about ten requests in a row, and sung songs need it too: one search is one request for titles and one
// for the words of the first song; another song's words are fetched when it is pointed at or added.
const GLOBE_ICON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.6 2.6 4 5.6 4 9s-1.4 6.4-4 9c-2.6-2.6-4-5.6-4-9s1.4-6.4 4-9z"/></svg>';
const ONLINE_MIN_CHARS = 3, PACK_DELAY_MS = 120, ONLINE_DELAY_MS = 600;
const PACK_SHOWN = 8;   // the rest behind "Show more"
const onlineSearch = { query: '', state: 'idle', pack: [], online: [], all: false, seq: 0, timer: null };

// Songs of Kairo's own list for a typed title or line, best first: { id, title, author, sure }, without their words. Those that only
// resemble it (a word misheard or misspelt, or no such song in the list) are not `sure`.
const SURE_SCORE = 0.7;
async function packSongsFor(q) {
  if (q.trim().length < 3) return [];
  try {
    const r = await fetchWithTimeout(`${SERVER}/api/songs/find`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: q }) }, 6000);
    return ((await kairoReply(r)).results || []).map((h) => ({ id: h.id, title: h.title, author: h.author, sure: h.score >= SURE_SCORE, lyrics: '' }));
  } catch (err) { kairoLogFailure('song-list-search')(err); return []; }
}
// The words of a song found, once: they stay with the entry.
async function wordsOf(r) {
  if (!r.lyrics) r.lyrics = (await lrclibLyricsById(r.id)).trim();
  if (!r.lyrics) throw new Error('no lyrics');
  return r.lyrics;
}

const onlineSong = (r) => ({ title: r.title, author: r.author, text: r.lyrics });
const librarySong = (h) => ({ title: h.title, author: h.author, text: (h.blocks || []).flatMap((b) => b.lines || []).join(' ') });

async function runOnlineSearch(q) {
  const SL = window.KairoSongLookup, SI = window.KairoSongIdentify;
  const seq = ++onlineSearch.seq, current = () => seq === onlineSearch.seq;
  const pack = SI.uniqueSongs(await packSongsFor(q), onlineSong);
  if (!current()) return;
  onlineSearch.pack = pack;
  renderHymnList(hymnListQuery);
  await new Promise((r) => { onlineSearch.timer = setTimeout(r, ONLINE_DELAY_MS - PACK_DELAY_MS); });
  if (!current()) return;
  try {
    const found = await SL.searchTitle((url) => SL.lyricsJson(url, { wait: true }), q, 6, { titleOnly: pack.some((r) => r.sure) });
    if (!current()) return;
    // Not the ones already listed above: by id, or the same title by the same artist (their words are mostly not here yet).
    const named = (x) => ({ title: x.title, author: x.author, text: '' });
    onlineSearch.online = found.filter((f) => !pack.some((p) => p.id === f.id || SI.sameSong(named(p), named(f))));
    onlineSearch.state = 'done';
  } catch (err) {
    if (!current()) return;
    onlineSearch.state = err?.busy ? 'busy-site' : 'error';
    if (!err?.busy) kairoLogFailure('song-online-search')(err);
  }
  renderHymnList(hymnListQuery);
}

// Runs alongside the library search, waiting only long enough to skip the keystrokes of a word still being typed.
function scheduleOnlineSearch(q) {
  if (!window.KairoSongLookup || q.length < ONLINE_MIN_CHARS || settings.songLookupOnline === false || onlineSearch.query === q) return;
  clearTimeout(onlineSearch.timer);
  onlineSearch.seq++;
  Object.assign(onlineSearch, { query: q, state: 'busy', pack: [], online: [], all: false });
  onlineSearch.timer = setTimeout(() => { if (String(hymnListQuery || '').trim() === q) runOnlineSearch(q); }, PACK_DELAY_MS);
}

function onlineRow(text, className) {
  const row = document.createElement('div');
  row.className = `svc-empty svc-online-note ${className || ''}`.trim();
  row.textContent = text;
  return row;
}

// The line of the song that holds what was typed, or the two it runs across, to show why it is listed; '' when none does.
function typedLine(lyrics, typed) {
  const { plainText } = window.KairoSongIdentify, want = plainText(typed);
  if (!want) return '';
  const lines = window.KairoSongLookup.withLines(lyrics).split('\n').filter(Boolean);
  const holds = (text) => ` ${plainText(text)}`.includes(` ${want}`);
  const across = lines.slice(1).map((l, i) => `${lines[i]} / ${l}`);
  return lines.find(holds) || across.find(holds) || '';
}

// A row like the library's own: "Add to playlist", and the rest behind ⋯.
function buildOnlineResult(r, first) {
  const row = document.createElement('div');
  row.className = 'hymn-row online';
  row.innerHTML =
    `<div class="hymn-row-main"><div class="hymn-title">${escapeHtml(r.title)}</div>` +
    `<div class="hymn-sub"><span class="cand-globe" role="img" aria-label="Found online" title="The words come from a free lyrics database. Check them before they go up.">${GLOBE_ICON}</span><span class="hymn-by"></span></div></div>` +
    `<button type="button" class="hymn-add modal-btn secondary set-btn" title="Add to ${escapeHtml(service?.name || 'the playlist')}, and keep it in the song library">Add to playlist</button>` +
    `<button type="button" class="hymn-more modal-btn secondary set-btn" aria-label="More for ${escapeHtml(r.title)}" aria-haspopup="menu" title="More">${MORE_ICON}</button>`;
  const by = row.querySelector('.hymn-by'), add = row.querySelector('.hymn-add');
  // The artist, and a line of the song once its words are here: the one that was typed, else its first.
  const describe = () => {
    const line = r.lyrics && (typedLine(r.lyrics, onlineSearch.query) || window.KairoSongLookup.previewLines(r.lyrics));
    by.textContent = [r.author, line].filter(Boolean).join(' · ');
    if (line) row.title = window.KairoSongLookup.withLines(r.lyrics);
  };
  describe();
  if (!r.lyrics) {
    let asked = false, pointed = null;
    const ask = () => {
      if (asked) return;
      asked = true;
      wordsOf(r).then(describe).catch((err) => { asked = false; kairoLogFailure('song-words')(err); });
    };
    row.addEventListener('pointerenter', () => { pointed = setTimeout(ask, 250); });
    row.addEventListener('pointerleave', () => clearTimeout(pointed));
    row.addEventListener('focusin', ask);
    if (first) ask();
  }
  const save = async (toPlaylist) => {
    if (add.disabled) return;
    const playlist = service;   // the one open when it was pressed
    const failed = (say, key) => { add.disabled = false; add.textContent = 'Add to playlist'; window.kairoProblem?.(say, key); };
    add.disabled = true;
    add.textContent = 'Adding…';
    let words;
    try { words = await wordsOf(r); } catch (err) {
      kairoLogFailure('song-words')(err);
      return failed(`The words of ${r.title} couldn’t be fetched. Check the internet connection and try again.`, 'song-words');
    }
    const record = { title: r.title, author: r.author, year: null, themeId: null, category: activeSongCategory || null, blocks: window.KairoSongLookup.lyricsToBlocks(words) };
    await window.KairoSongTranslations?.tag(record.blocks, r.id);
    const saved = await addLibrarySong(record).catch(() => null);
    if (!saved) return failed(`${r.title} couldn’t be saved to the library.`, 'song-library-save');
    // Now a song of the library: its row there shows Open, to go to it in the playlist.
    if (toPlaylist) {
      pushRecent('song', saved.id, { title: saved.title, author: saved.author, year: saved.year });
      noteSongAdded(playlist, addHymnToPlaylist(saved, playlist), saved.id);
    }
    renderHymnList(hymnListQuery);   // the library holds it now, so it leaves these results (appendOnlineBlock)
  };
  add.addEventListener('click', () => save(true));
  const menu = () => [[{ label: 'Add to library only', onClick: () => save(false) }]];
  row.addEventListener('contextmenu', (e) => { e.preventDefault(); openContextMenu(e.clientX, e.clientY, menu()); });
  row.querySelector('.hymn-more').addEventListener('click', (e) => openPopover(e.currentTarget, (pop) => buildContextMenu(pop, menu())));
  return row;
}

// Appends the online part of the list for the query now in the box.
function appendOnlineBlock(host, q) {
  if (!window.KairoSongLookup || q.length < ONLINE_MIN_CHARS) return;
  scheduleOnlineSearch(q);
  if (onlineSearch.query !== q) return;                         // online lookup is off
  // Not the ones the library already holds.
  const SI = window.KairoSongIdentify, titles = new Map(), { state } = onlineSearch;
  (window.allHymns?.() || []).forEach((h) => { const k = SI.normTitle(h.title); titles.set(k, (titles.get(k) || []).concat(h)); });
  const fresh = (list) => list.filter((r) => !(titles.get(SI.normTitle(r.title)) || []).some((h) => SI.sameSong(librarySong(h), onlineSong(r))));
  // Songs that only resemble what was typed wait for the online search, and show only if it finds nothing: a new song is not lost among guesses.
  const pack = fresh(onlineSearch.pack.filter((r) => r.sure)), online = fresh(onlineSearch.online);
  const alike = state === 'busy' || onlineSearch.online.length ? [] : fresh(onlineSearch.pack.filter((r) => !r.sure)).slice(0, PACK_SHOWN);
  const group = (name, list) => {
    if (!list.length) return;
    const label = document.createElement('div');
    label.className = 'svc-section-label';
    label.textContent = name;
    host.append(label, ...list);
  };
  const shown = onlineSearch.all ? pack : pack.slice(0, PACK_SHOWN);
  const rows = shown.map((r, i) => buildOnlineResult(r, i === 0));
  if (shown.length < pack.length) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'modal-btn secondary set-btn';
    more.textContent = `Show ${pack.length - shown.length} more`;
    more.addEventListener('click', () => { onlineSearch.all = true; renderHymnList(hymnListQuery); });
    rows.push(more);
  }
  group('Worship songs', rows);
  group(pack.length ? 'More online' : 'Online', online.map((r) => buildOnlineResult(r)));
  group('Similar songs', alike.map((r, i) => buildOnlineResult(r, i === 0 && !pack.length)));
  const found = pack.length + online.length + alike.length, held = onlineSearch.pack.length + onlineSearch.online.length;
  if (state === 'busy' && !found) host.appendChild(onlineRow('Searching…'));
  else if (state === 'busy-site') host.appendChild(onlineRow('The online lyrics site is busy, so the newest songs may be missing. Try again shortly.'));
  else if (state === 'error') host.appendChild(onlineRow('Couldn’t reach the online lyrics site, so the newest songs may be missing.'));
  else if (state === 'done' && !held) host.appendChild(onlineRow('No worship songs found online.'));
  else if (state === 'done' && !found) host.appendChild(onlineRow('Nothing new online: those songs are in your library.'));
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
    if (onlineSearch.query !== q || (onlineSearch.state !== 'busy' && !onlineSearch.pack.length && !onlineSearch.online.length)) {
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
