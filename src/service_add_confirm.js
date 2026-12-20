'use strict';

// ── Adding sections ───────────────────────────────────────────────────────
// Actually commit a drafted item into a (possibly non-active) playlist.
// Every item, however it was created — file/clipboard import, hymn bank,
// manual song/slides/scripture, manual image — archives a copy into
// Default first (see archiveImportToDefault); archiveImportToDefault
// itself no-ops when `playlist` already IS Default, so this is safe to
// call unconditionally rather than needing every call site to flag its
// own origin.
// stay: added from the song library, where the operator may be preparing the next song while a slide is up. The song
// goes into its playlist and the library stays open, with a note to open it there; nothing is sent to the screens.
function commitItem(playlist, item, stay) {
  archiveImportToDefault(item, playlist);
  playlist.items.push(item);
  saveService();
  if (stay) { if (playlist.id === activePlaylistId) { renderSidebar(); renderStack(); } noteSongAdded(playlist, item); markAdded(playlist, item); return; }
  if (playlist.id !== activePlaylistId) switchPlaylist(playlist.id);
  focusInStack(item.id);
}

const MAKERS = {
  slides:    () => ({ id: uid('slides'), type: 'slides', title: 'New slides', blocks: [{ label: 'Slide 1', text: '' }] }),
  scripture: () => ({ id: uid('scr'), type: 'scripture', title: '', ref: '', text: '' }),
};

// File → New Slides: a new deck, asked about the way the Slides row of the Add menu does.
function newSlidesDeck() { openAddConfirm(MAKERS.slides(), { showDelimiter: false }); }

// ── Add / import confirmation ────────────────────────────────────────────
// Every path that creates a new section — hymn bank, the add-menu, a file
// or clipboard import — routes through here so the operator picks the
// destination playlist, the theme, and (for text content) how it splits
// into slides, in one step instead of three.
let acDraft = null;   // { item, showDelimiter, isImportBlocks, rawBlocks }
// 'paragraph' = each imported block/stanza is kept as one slide as-is
// (delimiter n=0); 'lines' = re-flow by the numeric "lines per slide"
// input. A named toggle instead of a bare "0 means keep-as-is" number —
// set by setAcStructureMode(), read by confirmAddConfirm().
let acStructureMode = 'lines';
let pendingExtraImages = [];   // remaining files from a multi-select image add
let pendingExtraBlockItems = [];   // remaining presentations from a multi-item playlist import
// Set by flowRow's "Replace image…" button just before it clicks the
// hidden #svc-image-file input, so the input's change handler knows
// whether this is a direct in-place swap (and on which block, for a
// 'slides'-type item's own image block — it can now hold several) rather
// than adding a brand-new image item.
let replaceImageTarget = null;   // { item, blockIndex: number|null } | null

const NEW_PLAYLIST = '__new-playlist__';
let acNewPlaylistName = '';
// The playlist the add dialog chose: a new one (made now) or an existing one.
function chosenPlaylist() {
  const v = document.getElementById('ac-playlist')?.value;
  if (v === NEW_PLAYLIST && acNewPlaylistName) return createPlaylist(acNewPlaylistName);
  return playlists.find(p => p.id === v) || service;
}

function openAddConfirm(item, opts = {}) {
  const destination = opts.destination || 'playlist';
  acDraft = {
    item, showDelimiter: !!opts.showDelimiter, isImportBlocks: !!opts.isImportBlocks, rawBlocks: opts.rawBlocks || null,
    destination, libraryId: opts.libraryId || null, onDone: opts.onDone || null, alsoPlaylist: opts.alsoPlaylist || null,
    stay: !!opts.stay,
  };
  // A block carrying `.layers` is a real ProPresenter scene (position/
  // font/color/images preserved as-authored — see slide_import.js's
  // decodeCueSceneLayers). Neither the theme picker nor the slide-
  // structure choice below has any effect on it at all (isScene slides
  // never consult item.themeId, and re-flowing would destroy the real
  // per-slide layout) — hidden in favor of one clear line saying so,
  // rather than showing two controls that quietly do nothing.
  const isSceneImport = !!(acDraft.rawBlocks && acDraft.rawBlocks.some(b => b.layers));
  // A sermon outline offers its designed deck (only into a playlist, not the Song Library).
  acDraft.outline = destination === 'playlist' && window.KairoSermonSlides?.newDeck ? opts.outline || null : null;
  document.getElementById('ac-sermon')?.classList.toggle('hidden', !acDraft.outline);
  // One primary button: the sermon deck's, while it is offered; the plain Add steps back.
  const addBtn = document.getElementById('ac-confirm');
  addBtn?.classList.toggle('primary', !acDraft.outline);
  addBtn?.classList.toggle('secondary', !!acDraft.outline);
  if (acDraft.outline) {
    // How the document was read, so a loose reading says so and the operator knows to check it.
    const how = acDraft.outline.how || { mode: 'points', points: acDraft.outline.items.filter(i => i.kind === 'point').length };
    const heading = document.querySelector('#ac-sermon .ac-sermon-head b');
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    if (heading) heading.textContent = how.mode === 'points' || how.mode === 'roles' ? 'This reads as a sermon outline' : 'Kairo can make this into sermon slides';
    document.getElementById('ac-sermon-detail').textContent = how.mode === 'roles'
      ? `${plural(how.points, 'point')}${how.sections ? `, ${plural(how.sections, 'section heading')}` : ''}${how.withRefs ? `, ${how.withRefs} with scriptures` : ''}${how.verses ? ` and ${plural(how.verses, 'typed verse')} (${how.versesOn ? 'each on its own slide after its point' : 'listed in the editor, off until you pick them'})` : ''}. Check them in the editor.`
      : how.mode === 'points'
      ? `${plural(how.points, 'point')}${how.withRefs ? `, ${how.withRefs} with scriptures,` : ''} made into designed slides you can edit.`
      : how.mode === 'headings'
        ? `No numbered points, so each of the ${plural(how.points, 'heading')} became a point, with the scriptures found under it. Check them in the editor.`
        : 'No numbered points or headings, so each paragraph became a slide. Choose what stays in the editor.';
    renderSermonLayouts(acDraft.outline);
  }
  document.getElementById('ac-scene-notice')?.classList.toggle('hidden', !isSceneImport);
  // What the import left out or couldn't find (a hidden slide, media that isn't in the file).
  const noteEl = document.getElementById('ac-import-note');
  if (noteEl) {
    const text = importNoteText(opts.note, opts.warnings);
    noteEl.classList.toggle('hidden', !text);
    document.getElementById('ac-import-note-text').textContent = text;
  }
  document.getElementById('ac-theme-group')?.classList.toggle('hidden', isSceneImport);

  const titleInp = document.getElementById('ac-title');
  if (titleInp) titleInp.value = item.title || '';
  acDraft.scripture = item.type === 'scripture';
  setupAddScripture(acDraft.scripture);

  // Adding to the Song Library has nowhere for a playlist pick to go
  // (it's not landing in one) — a category pick replaces it instead.
  document.getElementById('ac-playlist-group')?.classList.toggle('hidden', destination === 'library');
  const folderGroup = document.getElementById('ac-folder-group');
  folderGroup?.classList.toggle('hidden', destination !== 'library');
  if (destination === 'library') {
    const folderSel = document.getElementById('ac-folder');
    if (folderSel) {
      folderSel.innerHTML = '';
      const none = document.createElement('option');
      none.value = ''; none.textContent = 'Uncategorized';
      folderSel.appendChild(none);
      SONG_CATEGORIES.forEach(cat => {
        const o = document.createElement('option');
        o.value = cat.id; o.textContent = cat.name;
        folderSel.appendChild(o);
      });
      // A library entry's own stored category wins (editing an existing
      // song); otherwise default to whichever category rail chip the
      // operator currently has selected (see activeSongCategory) rather
      // than always resetting to Uncategorized — importing while browsing
      // "Worship" should land the new song in Worship without an extra
      // click, same as Slides' import defaulting to whichever playlist is
      // currently open.
      folderSel.value = item.category || activeSongCategory || '';
    }
  } else {
    const playlistSel = document.getElementById('ac-playlist');
    if (playlistSel) {
      playlistSel.innerHTML = '';
      // A ProPresenter file holding several presentations is a playlist of its own (owner,
      // 22 Nov 2026): offered first and chosen, named after the file.
      acNewPlaylistName = opts.newPlaylistName || '';
      if (acNewPlaylistName) {
        const o = document.createElement('option');
        o.value = NEW_PLAYLIST; o.textContent = `New playlist: ${acNewPlaylistName}`; o.selected = true;
        playlistSel.appendChild(o);
      }
      // `playlistId`: the playlist chosen before the step opened (the cloud folder's Add to).
      const preset = !acNewPlaylistName && playlists.some(p => p.id === opts.playlistId) ? opts.playlistId : null;
      playlists.forEach(p => {
        const o = document.createElement('option');
        o.value = p.id; o.textContent = p.name;
        if (!acNewPlaylistName && p.id === (preset || activePlaylistId)) o.selected = true;
        playlistSel.appendChild(o);
      });
    }
  }

  const themeSel = document.getElementById('ac-theme');
  if (themeSel) {
    themeSel.innerHTML = '';
    const dflt = document.createElement('option');
    dflt.value = ''; dflt.textContent = 'Output default';
    themeSel.appendChild(dflt);
    const all = (typeof looks !== 'undefined' && Array.isArray(looks)) ? looks : [];
    all.forEach(l => {
      const o = document.createElement('option');
      o.value = l.id; o.textContent = l.name;
      themeSel.appendChild(o);
    });
    // Songs default to the lyrics theme when one exists — the common case.
    if (item.type === 'song') {
      const lyrics = all.find(l => l.id === 'lyrics-block');
      if (lyrics) themeSel.value = lyrics.id;
    }
    // A library song's own stored default (set on a previous add/edit)
    // wins over the generic lyrics-theme guess — round-trips correctly
    // when editing an existing library entry.
    if (item.themeId && all.some(l => l.id === item.themeId)) themeSel.value = item.themeId;
    // Scene import: no theme applies, so no theme should be recorded on
    // the item either (item.themeId isn't read for rendering an isScene
    // slide, but leaving a stale value from a previous dialog use around
    // for no reason is its own small confusion to avoid).
    if (isSceneImport) themeSel.value = '';
    // Shown as the same thumbnail dropdown as every other theme picker;
    // the hidden <select> stays the value store confirmAddConfirm reads.
    if (typeof buildThemeDropdown === 'function') {
      themeSel.hidden = true;
      let pick = themeSel.parentElement.querySelector('.theme-pick');
      if (!pick) {
        pick = buildThemeDropdown({
          value: () => themeSel.value,
          onPick: (id) => { themeSel.value = id; },
          defaultLabel: 'Output default',
        });
        themeSel.after(pick);
      }
      pick.refresh();
    }
  }

  const delimGroup = document.getElementById('ac-delim-group');
  if (delimGroup) delimGroup.style.display = (acDraft.showDelimiter && !isSceneImport) ? '' : 'none';
  const delimInput = document.getElementById('ac-delim-input');
  if (delimInput) delimInput.value = DEFAULT_LINES_PER_SLIDE;
  setAcStructureMode(opts.defaultKeepAsIs ? 'paragraph' : 'lines');

  // A library song being typed or edited: its writer and its words, as Quick edit's Text view writes them.
  acDraft.editWords = !!opts.newSong || (!!acDraft.libraryId && !(item.blocks || []).some(b => b.image || b.layers));
  document.querySelectorAll('.ac-song-part').forEach(g => g.classList.toggle('hidden', !acDraft.editWords));
  if (acDraft.editWords) {
    document.getElementById('ac-author').value = item.author || '';
    document.getElementById('ac-words').value = itemToText(item);
  }
  document.getElementById('ac-confirm').textContent = acDraft.libraryId || opts.newSong ? 'Save' : 'Add';

  document.getElementById('add-confirm-heading').textContent = destination === 'library'
    ? (acDraft.libraryId ? 'Edit song' : opts.newSong ? 'New song' : 'Add to Song Library')
    : (opts.isImportBlocks ? 'Import into playlist' : 'Add to playlist');
  document.getElementById('add-confirm-modal')?.classList.remove('hidden');
  (acDraft.scripture ? document.getElementById('ac-ref') : titleInp)?.focus();
}

// ── Sermon slides from notes (+ Add content, first row) ───────────────────
// Notes pasted or read from a file, made into the designed sermon deck in the open playlist with the
// last-used style. Read whatever the notes look like: with no points or headings each paragraph is a slide.
let ssFile = null;   // { outline, title } of a chosen Word file; typing in the box lets it go

function openSermonSlidesDialog() {
  const box = document.getElementById('ss-notes');
  if (!box) return;
  ssFile = null;
  box.value = '';
  box.disabled = false;
  setSermonSlidesHint();
  document.getElementById('sermon-slides-modal').classList.remove('hidden');
  box.focus();
}

function closeSermonSlidesDialog() {
  document.getElementById('sermon-slides-modal')?.classList.add('hidden');
  ssFile = null;
}

function setSermonSlidesHint(text) {
  document.getElementById('ss-hint').textContent = text
    || 'Each numbered point becomes a slide, with its scriptures. Notes without points get one slide for each paragraph.';
}

async function chooseSermonNotesFile(file) {
  const S = window.KairoSermonSlides;
  const title = file.name.replace(/\.[^.]+$/, '');
  const box = document.getElementById('ss-notes');
  try {
    if (/\.docx$/i.test(file.name)) {
      const outline = await S.readDocx(await file.arrayBuffer());
      if (!outline) { setSermonSlidesHint('That Word file has no text Kairo can read.'); return; }
      ssFile = { outline, title };
      box.value = '';
      setSermonSlidesHint(`${file.name}: ${outline.how.slides} ${outline.how.slides === 1 ? 'slide' : 'slides'} found. Press Make slides.`);
    } else {
      ssFile = { outline: null, title };
      box.value = await file.text();
      setSermonSlidesHint();
    }
  } catch (err) {
    setSermonSlidesHint(`Couldn’t read that file: ${err && err.message ? err.message : err}`);
  }
}

function makeSermonSlidesFromNotes() {
  const S = window.KairoSermonSlides;
  const box = document.getElementById('ss-notes');
  const outline = ssFile && ssFile.outline ? ssFile.outline : S.readNotes(box.value);
  if (!outline) { setSermonSlidesHint('Paste your notes first, or choose a file.'); box.focus(); return; }
  const { sermon, blocks } = S.newDeck(outline, S.lastChoice());
  S.remember?.(sermon);
  const item = { id: uid('slides'), type: 'slides', title: S.notesTitle(outline) || (ssFile && ssFile.title) || 'Sermon slides', blocks, sermon, themeId: null };
  closeSermonSlidesDialog();
  commitItem(service, item);
}

// The sermon deck's style and colours, chosen before it's made: the same Style button and
// pop-out as the slide editor (look, then layout, then background), and the four colours.
function renderSermonLayouts(outline) {
  const host = document.getElementById('ac-sermon-layouts');
  const S = window.KairoSermonSlides;
  if (!host || !S?.styleButton) return;
  const choice = S.lastChoice();
  acDraft.layout = S.LAYOUTS.some(l => l.id === choice.layout) ? choice.layout : 'left';
  acDraft.kit = S.kitById(choice.kit).id;
  acDraft.style = S.BACKGROUNDS.some(b => b.id === choice.style) ? choice.style : 'glow';
  acDraft.colors = choice.colors && Object.keys(choice.colors).length ? { ...choice.colors } : undefined;
  host.replaceChildren();

  const styleSlot = document.createElement('div');
  styleSlot.className = 'ac-style-slot';
  const palette = document.createElement('div');
  palette.className = 'ac-palette';
  palette.setAttribute('role', 'group');
  palette.setAttribute('aria-label', 'Colours');
  const KEYS = [['bg', 'Background'], ['bg2', 'Second tone'], ['text', 'Text'], ['accent', 'Accent']];
  const inputs = KEYS.map(([key, name]) => {
    const lab = document.createElement('label');
    lab.className = 'ac-palette-swatch';
    lab.title = name;
    const inp = document.createElement('input');
    inp.type = 'color';
    inp.setAttribute('aria-label', name);
    inp.addEventListener('input', () => { acDraft.colors = { ...(acDraft.colors || {}), [key]: inp.value }; drawSoon(); });
    lab.appendChild(inp);
    palette.appendChild(lab);
    return [key, inp];
  });
  const colourGroup = document.createElement('div');
  colourGroup.className = 'ac-choice';
  colourGroup.append(Object.assign(document.createElement('span'), { className: 'ac-choice-label', textContent: 'Colours' }), palette);
  const styleGroup = document.createElement('div');
  styleGroup.className = 'ac-choice ac-style-group';
  styleGroup.append(Object.assign(document.createElement('span'), { className: 'ac-choice-label', textContent: 'Style' }), styleSlot);
  const photoSlot = document.createElement('div');
  const photoGroup = document.createElement('div');
  photoGroup.className = 'ac-choice';
  photoGroup.append(Object.assign(document.createElement('span'), { className: 'ac-choice-label', textContent: 'Opening and closing photo' }), photoSlot);
  const row = document.createElement('div');
  row.className = 'ac-colours';
  row.append(styleGroup, colourGroup);
  host.append(row, photoGroup);

  // The Style button for the current choices; Apply in its pop-out updates it in place.
  const draw = () => {
    if (!acDraft) return;
    const kit = S.withColors(S.kitById(acDraft.kit), acDraft.colors);
    inputs.forEach(([key, inp]) => { inp.value = kit[key]; inp.parentElement.style.background = kit[key]; });
    const state = { outline, kit: acDraft.kit, colors: acDraft.colors, layout: acDraft.layout, style: acDraft.style, photo: acDraft.photo };
    photoSlot.replaceChildren(S.photoField(acDraft.photo, (ph) => { acDraft.photo = ph; draw(); }));
    // The same button is given the new choices, so it is drawn once.
    if (styleSlot.firstElementChild?.update) { styleSlot.firstElementChild.update(state); return; }
    styleSlot.replaceChildren(S.styleButton(state,
      (c) => {
        if (c.kit) { acDraft.kit = c.kit; acDraft.colors = undefined; }
        if (c.layout) acDraft.layout = c.layout;
        if (c.style) acDraft.style = c.style;
        draw();
      }));
  };
  let timer = null;
  const drawSoon = () => { clearTimeout(timer); timer = setTimeout(draw, 150); };
  draw();
}

function closeAddConfirm() {
  document.getElementById('add-confirm-modal')?.classList.add('hidden');
  acDraft = null;
}

// ── Scripture in the add dialog ───────────────────────────────────────────
// The reference box takes what the Bible tab's search takes (a reference, a range, or words from the verse),
// asks the server the same question (/api/search/lookup, which puts nothing on the screens), and the verses it
// finds become one scripture item each.
let acVerses = [];        // what the box resolved to
let acMatches = [];       // verses that contain the typed words, until one is picked
let acTitleAuto = '';     // the title the dialog filled in itself; a title the operator typed is never replaced
let acRefSeq = 0, acRefTimer = null;
const AC_MAX_VERSES = 40;   // the same cap as the assistant's add-to-playlist

function setupAddScripture(on) {
  document.getElementById('ac-scripture-group')?.classList.toggle('hidden', !on);
  const title = document.getElementById('ac-title');
  if (title) title.placeholder = on ? 'Fills in from the reference' : '';
  clearTimeout(acRefTimer);
  acRefSeq++;
  acVerses = []; acMatches = []; acTitleAuto = '';
  const add = document.getElementById('ac-confirm');
  if (add) add.disabled = on;
  if (!on) return;
  const ref = document.getElementById('ac-ref');
  if (ref) ref.value = '';
  // The operator's own Bible version leads; the choices are the toolbar's.
  const toolbar = document.getElementById('translation-select');
  const version = document.getElementById('ac-version');
  if (version && toolbar) {
    version.replaceChildren(...[...toolbar.options].map(o => new Option(o.textContent, o.value)));
    version.value = toolbar.value;
  }
  showAddScriptureResult();
}

// What the box holds now: the verses (or the choices) listed under it, the hint, the title, the Add button.
function showAddScriptureResult(note) {
  const box = document.getElementById('ac-ref-matches');
  const hint = document.getElementById('ac-ref-hint');
  const title = document.getElementById('ac-title');
  const rows = acVerses.length ? acVerses : acMatches;
  if (box) {
    box.hidden = !rows.length;
    box.replaceChildren(...rows.map((v) => {
      const pick = !acVerses.length;
      const row = document.createElement(pick ? 'button' : 'div');
      if (pick) { row.type = 'button'; row.addEventListener('click', () => pickAddScripture(v)); }
      row.className = 'cs-suggest-item';
      const head = document.createElement('div'); head.className = 'cs-suggest-head';
      const ref = document.createElement('span'); ref.className = 'cs-suggest-ref'; ref.textContent = v.reference;
      const text = document.createElement('div'); text.className = 'cs-suggest-text'; text.textContent = cleanVerseText(v.text);
      head.append(ref);
      row.append(head, text);
      return row;
    }));
  }
  const n = acVerses.length;
  if (hint) {
    hint.textContent = note
      || (n ? `${n} ${n === 1 ? 'verse' : 'verses, one slide each'}${n >= AC_MAX_VERSES ? ` (the first ${AC_MAX_VERSES})` : ''}.`
        : acMatches.length ? 'Choose a verse, or press Enter for the first.' : 'Type a reference, e.g. John 3:16-18');
  }
  if (title && (!title.value.trim() || title.value === acTitleAuto)) {
    acTitleAuto = KairoServiceLogic.scriptureTitle(acVerses);
    title.value = acTitleAuto;
  }
  const add = document.getElementById('ac-confirm');
  if (add) add.disabled = !n;
}

function pickAddScripture(v) {
  acVerses = [v]; acMatches = [];
  const ref = document.getElementById('ac-ref');
  if (ref) { ref.value = v.reference; ref.focus(); }
  showAddScriptureResult();
}

async function lookUpAddScripture() {
  const query = document.getElementById('ac-ref')?.value.trim() || '';
  const seq = ++acRefSeq;
  if (!query) { acVerses = []; acMatches = []; showAddScriptureResult(); return; }
  try {
    const r = await fetch(`${SERVER}/api/search/lookup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, limit: AC_MAX_VERSES, translation: document.getElementById('ac-version')?.value || '' }),
    });
    const d = await r.json();
    if (seq !== acRefSeq || !acDraft) return;   // the operator kept typing
    acVerses = d.reference ? d.results || [] : [];
    acMatches = d.reference ? [] : (d.results || []).slice(0, 8);
    showAddScriptureResult(acVerses.length || acMatches.length ? '' : `Nothing found for "${query}"`);
  } catch {
    if (seq !== acRefSeq) return;
    acVerses = []; acMatches = [];
    showAddScriptureResult('Cannot reach Kairo to look that up.');
  }
}

function onAddScriptureInput() {
  // Nothing counts as found until the new words are looked up.
  acVerses = []; acMatches = [];
  showAddScriptureResult();
  clearTimeout(acRefTimer);
  acRefTimer = setTimeout(lookUpAddScripture, 220);
}

// Enter adds what the box found; with only word matches listed, it first takes the top one.
async function onAddScriptureEnter() {
  clearTimeout(acRefTimer);
  if (!acVerses.length && !acMatches.length) await lookUpAddScripture();
  if (!acVerses.length && acMatches.length) { pickAddScripture(acMatches[0]); return; }
  confirmAddConfirm();
}

// The found verses as one item, into the chosen playlist, shown and sent like any other.
function commitScripture() {
  const item = KairoServiceLogic.scriptureItem(acVerses, uid, acDraft.item.themeId, document.getElementById('ac-title').value.trim());
  const target = chosenPlaylist();
  closeAddConfirm();
  if (!item) return;
  commitItem(target, item);
  saveService(); renderStack(); renderSidebar();
}

// Toggles the add-confirm modal's "Slide structure" pair (Paragraph vs
// Custom lines) — Paragraph hides the numeric input entirely (it's the
// n=0 case, "keep each imported block/stanza as one slide"); Custom lines
// shows it so the operator can set a lines-per-slide count.
function setAcStructureMode(mode) {
  acStructureMode = mode;
  const paraBtn = document.getElementById('ac-structure-paragraph');
  const linesBtn = document.getElementById('ac-structure-lines');
  const delimInput = document.getElementById('ac-delim-input');
  const hint = document.getElementById('ac-delim-hint');
  paraBtn?.classList.toggle('primary', mode === 'paragraph');
  paraBtn?.classList.toggle('secondary', mode !== 'paragraph');
  linesBtn?.classList.toggle('primary', mode === 'lines');
  linesBtn?.classList.toggle('secondary', mode !== 'lines');
  if (delimInput) delimInput.style.display = mode === 'paragraph' ? 'none' : '';
  if (hint) hint.textContent = mode === 'paragraph'
    ? 'One slide for each verse or chorus.'
    : 'Lines per slide.';
}

function confirmAddConfirm() {
  if (!acDraft) return;
  if (acDraft.scripture && !acVerses.length) { document.getElementById('ac-ref')?.focus(); return; }
  // A new song needs a name and words before it can be saved.
  if (acDraft.editWords && !acDraft.libraryId) {
    const empty = ['ac-title', 'ac-words'].map(id => document.getElementById(id)).find(f => !f.value.trim());
    if (empty) { empty.focus(); return; }
  }
  // Told where it went: the playlist, or the Song Library and its category.
  if (acDraft.onDone) {
    const v = document.getElementById(acDraft.destination === 'library' ? 'ac-folder' : 'ac-playlist')?.value;
    acDraft.onDone({ to: acDraft.destination === 'library'
      ? ['Song Library', SONG_CATEGORIES.find(c => c.id === v)?.name].filter(Boolean).join(' · ')
      : v === NEW_PLAYLIST ? acNewPlaylistName : (playlists.find(p => p.id === v) || service).name });
  }
  const { item, showDelimiter, isImportBlocks, rawBlocks, destination, libraryId, alsoPlaylist, editWords, stay } = acDraft;

  const titleInp = document.getElementById('ac-title');
  if (titleInp?.value.trim()) item.title = titleInp.value.trim();

  const themeSel = document.getElementById('ac-theme');
  item.themeId = themeSel?.value || null;
  if (acDraft.scripture) { commitScripture(); return; }
  if (editWords) {
    item.author = document.getElementById('ac-author').value.trim();
    const blocks = textToBlocks(item, document.getElementById('ac-words').value);
    if (blocks.length) item.blocks = blocks;   // all the words wiped out: the song keeps the ones it had
  }

  if (showDelimiter) {
    const delimInput = document.getElementById('ac-delim-input');
    const n = acStructureMode === 'paragraph'
      ? 0
      : (delimInput ? Math.max(0, Math.floor(Number(delimInput.value)) || 0) : DEFAULT_LINES_PER_SLIDE);
    if (isImportBlocks && rawBlocks) {
      if (n === 0) {
        // Keep each imported block as its own fixed slide. A block
        // carrying `.layers` is a real ProPresenter scene (position/
        // font/color/images preserved as-authored) — same gap as
        // toBlocksItem's own copy of this mapping (see its comment):
        // this is the actual FINAL commit path (toBlocksItem only
        // builds the dialog's initial preview item), so losing .layers
        // here specifically would have silently thrown away everything
        // slide_import.js just extracted, right at the moment the
        // operator clicks "Add slides."
        item.type = 'slides';
        item.blocks = rawBlocks.map(b => b.layers
          ? { label: b.label, layers: b.layers, canvasSize: b.canvasSize, text: b.text || '' }
          : b.image
          ? { label: b.label, image: b.image }
          : { label: b.label, text: (b.lines || []).join('\n') });
        delete item.linesPerSlide;
      } else {
        // Re-flow ALL the imported text as ONE continuous stream of
        // lines, ignoring the original paragraph breaks — that's the
        // whole point of Custom-lines mode (see its own hint text just
        // above: "ignoring the original paragraph breaks"). Chunking
        // each imported block (paragraph) separately, the previous
        // behavior, meant this delimiter silently did nothing whenever
        // a pasted stanza already had <= n lines — which looks exactly
        // like Paragraph mode, with nothing to explain why "Custom
        // lines: 2" didn't actually re-split anything.
        item.type = 'song';
        item.linesPerSlide = n;
        // A text import carries the document's own lines (`own`: a long Word
        // paragraph is one line however many slides Paragraph mode cuts it into);
        // "2 lines" is the first two of those.
        const allLines = rawBlocks.filter(b => !b.image).flatMap(b => Array.isArray(b.own) ? b.own : (b.lines || []));
        // No real section name for this synthetic block — it's just the
        // deck's own title, which slidesFor() would otherwise repeat on
        // every single chunked slide (owner: "title in all slide is not
        // required, slide numbers are more important"). Blank it and let
        // slidesFor's own fallback show a bare slide number instead.
        item.blocks = [{ label: '', lines: allLines }];
      }
    } else {
      item.linesPerSlide = n;
    }
  }

  // Song Library entries aren't playlist items — no playlist target, no
  // songBank/uid churn, just a persisted record (create or update).
  if (destination === 'library') {
    const folderSel = document.getElementById('ac-folder');
    const record = {
      title: item.title, author: item.author || '', year: item.year || null,
      themeId: item.themeId, category: folderSel?.value || null, blocks: libraryId || editWords ? item.blocks : toLibraryBlocks(item.blocks),
      ...(item.ccli ? { ccli: item.ccli } : {}), ...(item.copyright ? { copyright: item.copyright } : {}),
    };
    const extras = pendingExtraBlockItems; pendingExtraBlockItems = [];
    // "Custom lines" re-flows every song of the import, not just the first.
    const reflow = isImportBlocks && item.linesPerSlide > 0;
    // Chosen before the step opened (the cloud folder's Import): the song goes into a playlist too.
    if (alsoPlaylist && !libraryId) commitItem(playlistForChoice(alsoPlaylist), item);
    closeAddConfirm();
    (async () => {
      if (libraryId) await updateLibrarySong(libraryId, record);
      else if (!inLibraryAlready(record)) await addLibrarySong(record);
      // A multi-item playlist import's remaining presentations ride along
      // into the library too, same as the playlist-destination case below.
      for (const extra of extras) {
        const blocks = reflow
          ? [{ label: '', lines: (extra.blocks || []).filter(b => !b.image).flatMap(b => Array.isArray(b.own) ? b.own : (b.lines || [])) }]
          : toLibraryBlocks(extra.blocks);
        const song = { title: extra.name || 'Imported song', author: extra.author || '', year: null, themeId: item.themeId, category: record.category, blocks, ...(extra.ccli ? { ccli: extra.ccli } : {}), ...(extra.copyright ? { copyright: extra.copyright } : {}) };
        if (!inLibraryAlready(song)) await addLibrarySong(song);
      }
      renderHymnList(hymnListQuery);
    })();
    return;
  }

  const target = chosenPlaylist();
  commitItem(target, item, stay);
  closeAddConfirm();

  // A multi-select image add confirms once, then the rest ride along with
  // the same playlist/theme rather than reopening the dialog per file.
  if (item.type === 'image' && pendingExtraImages.length) {
    const extras = pendingExtraImages; pendingExtraImages = [];
    (async () => {
      for (const f of extras) {
        const src = await readImage(f);
        if (!src) continue;
        const extraImg = { id: uid('img'), type: 'image', title: f.name.replace(/\.[^.]+$/, ''), src, themeId: item.themeId };
        archiveImportToDefault(extraImg, target);
        target.items.push(extraImg);
      }
      saveService(); renderStack(); renderSidebar();
    })();
  }

  // A playlist import confirms its first presentation once, then the rest
  // ride along with the same playlist/theme/delimiter choice — same pattern
  // as the multi-select image add above, just for imported blocks instead.
  if (isImportBlocks && pendingExtraBlockItems.length) {
    const extras = pendingExtraBlockItems; pendingExtraBlockItems = [];
    // Same n derivation as the primary item above (acStructureMode wins over
    // the raw delimiter input) — real incident: a 4-presentation ProPresenter
    // playlist import kept its FIRST presentation's scene layout correctly
    // (via the primary branch above) but the other 3 showed "0 slides",
    // because this block read the delimiter input directly instead of
    // acStructureMode, silently landing on a nonzero n even for a scene
    // import (whose delimiter group is hidden, not zeroed), which then fed
    // every block — none of which have `.lines` (they're `.layers` scenes)
    // — into `.flatMap(b => b.lines || [])`, producing one block with zero
    // lines.
    const delimInput = document.getElementById('ac-delim-input');
    const n = acStructureMode === 'paragraph'
      ? 0
      : (delimInput ? Math.max(0, Math.floor(Number(delimInput.value)) || 0) : DEFAULT_LINES_PER_SLIDE);
    for (const extra of extras) {
      const extraItem = n === 0
        ? { id: uid('slides'), type: 'slides', title: extra.name || 'Imported slides', themeId: item.themeId,
            // Mirrors the primary item's own `.layers`-first mapping above —
            // see its comment for why dropping `.layers` here specifically
            // would silently discard everything slide_import.js extracted.
            blocks: extra.blocks.map(b => b.layers
              ? { label: b.label, layers: b.layers, canvasSize: b.canvasSize, text: b.text || '' }
              : b.image
              ? { label: b.label, image: b.image }
              : { label: b.label, text: (b.lines || []).join('\n') }) }
        // Same flatten-across-blocks reflow as the primary item above —
        // Custom-lines mode ignores the original paragraph breaks. Blank
        // label, same reasoning as the primary item's own block above:
        // no real section name here, just noise if repeated per slide.
        : { id: uid('song'), type: 'song', title: extra.name || 'Imported slides', themeId: item.themeId, linesPerSlide: n,
            blocks: [{ label: '', lines: extra.blocks.filter(b => !b.image).flatMap(b => b.lines || []) }] };
      archiveImportToDefault(extraItem, target);
      target.items.push(extraItem);
    }
    saveService(); renderStack(); renderSidebar();
  }
}

// The playlist a choice made before importing names: `{ playlistId }` or `{ newPlaylistName }`
// (made now). Falls back to the open playlist when that one is gone.
function playlistForChoice(choice = {}) {
  const name = String(choice.newPlaylistName || '').trim();
  if (name) return createPlaylist(name);
  return playlists.find(p => p.id === choice.playlistId) || service;
}

// An import added without the import step (several cloud-folder files at once): each
// presentation lands as the step would have made it with its own defaults (laid-out slides kept
// as they are, text in slides of DEFAULT_LINES_PER_SLIDE lines), archived into Default too.
function addImportResult(d, title, target) {
  const keepAsIs = /^(pro|pptx$|easyworship$)/.test(d.format || '');
  const parts = d.items && d.items.length ? d.items.map(x => ({ blocks: x.blocks || [], title: x.name || title, author: x.author, ccli: x.ccli, copyright: x.copyright })) : [{ blocks: d.blocks || [], title }];
  const made = parts.filter(x => x.blocks.length).map(x => {
    const item = keepAsIs || x.blocks.some(b => b.layers)
      ? toBlocksItem(x.blocks, x.title)
      : { id: uid('song'), type: 'song', title: x.title || 'Imported slides', linesPerSlide: DEFAULT_LINES_PER_SLIDE,
          blocks: [{ label: '', lines: x.blocks.filter(b => !b.image).flatMap(b => Array.isArray(b.own) ? b.own : (b.lines || [])) }] };
    if (x.author) item.author = x.author;
    if (x.ccli) item.ccli = x.ccli;
    if (x.copyright) item.copyright = x.copyright;
    return item;
  });
  made.forEach(item => { archiveImportToDefault(item, target); target.items.push(item); });
  if (!made.length) return 0;
  saveService();
  if (target.id !== activePlaylistId) switchPlaylist(target.id);
  else { renderStack(); renderSidebar(); }
  return made.length;
}

// A picture from the cloud folder as a playlist item of its own (the item the add menu's Picture
// makes), through the add step: `opts` { playlistId } or { newPlaylistName }, and `onDone`.
async function beginPictureImport(url, title, opts = {}) {
  const src = await readImageFromUrl(url);
  openAddConfirm({ id: uid('img'), type: 'image', title, src }, { playlistId: opts.playlistId, newPlaylistName: opts.newPlaylistName, onDone: opts.onDone });
}

// …and several at once, straight into `target`, archived into Default too.
async function addPictureResult(url, title, target) {
  const item = { id: uid('img'), type: 'image', title, src: await readImageFromUrl(url) };
  archiveImportToDefault(item, target);
  target.items.push(item);
  saveService();
  if (target.id !== activePlaylistId) switchPlaylist(target.id);
  else { renderStack(); renderSidebar(); }
  return true;
}

// Several cloud-folder files as songs, without the step: each into the Song Library under
// `category` (the same song twice isn't added again) and, with a `target`, into that playlist too.
// Answers how many songs it made.
async function addImportToLibrary(d, title, category, target) {
  const parts = d.items && d.items.length ? d.items.map(x => ({ blocks: x.blocks || [], title: x.name || title, author: x.author, ccli: x.ccli, copyright: x.copyright })) : [{ blocks: d.blocks || [], title }];
  let made = 0;
  for (const x of parts) {
    const blocks = toLibraryBlocks(x.blocks.filter(b => !b.image && !b.layers)).filter(b => b.lines.length);
    if (!blocks.length) continue;
    const record = { title: x.title || 'Imported song', author: x.author || '', year: null, themeId: null, category: category || null, blocks, ...(x.ccli ? { ccli: x.ccli } : {}), ...(x.copyright ? { copyright: x.copyright } : {}) };
    if (!inLibraryAlready(record) && !(await addLibrarySong(record))) throw new Error('The song couldn’t be saved.');
    if (target) {
      const item = { id: uid('song'), type: 'song', title: record.title, linesPerSlide: DEFAULT_LINES_PER_SLIDE, blocks: blocks.map(b => ({ label: b.label, lines: [...b.lines] })) };
      if (x.author) item.author = x.author;
      if (x.ccli) item.ccli = x.ccli;
      if (x.copyright) item.copyright = x.copyright;
      archiveImportToDefault(item, target);
      target.items.push(item);
    }
    made++;
  }
  if (target && made) {
    saveService();
    if (target.id !== activePlaylistId) switchPlaylist(target.id);
    else { renderStack(); renderSidebar(); }
  }
  renderHymnList(hymnListQuery);
  return made;
}

function readImage(file) {
  return new Promise(resolve => {
    const fr = new FileReader();
    fr.onerror = () => resolve(null);
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(null);
      img.onload = () => {
        const scale = Math.min(1, 1920 / img.naturalWidth);
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * scale);
        c.height = Math.round(img.naturalHeight * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(encodePicture(c, file.type));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}

// Same fetch+canvas re-encode readImage() does for a File, just sourced
// from an existing Media Bin/smart-folder URL instead — for pulling an
// already-organized announcement image straight into a slide deck
// (openSlideMediaLibraryPicker below) without a redundant re-upload
// through the OS file picker.
function readImageFromUrl(url) {
  return fetch(url).then(r => {
    if (!r.ok) throw new Error('fetch failed');
    return r.blob();
  }).then(blob => new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('decode failed')); };
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const scale = Math.min(1, 1920 / img.naturalWidth);
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      resolve(encodePicture(c, blob.type));
    };
    img.src = objectUrl;
  }));
}

// Local mirror of app.js's own fetchAllMediaItems (Theme Studio's Library
// picker) — same cross-file duplication convention used elsewhere in this
// pair of files (see SECTION_CYCLE/sectionTypeClass) rather than reaching
// into app.js's closure, which service.js's own IIFE has no access to.
async function fetchAllMediaItemsForPicker() {
  // A listing that fails is retried and reported by problems.js (load-media); the picker shows what did load.
  const items = [];
  try {
    const bin = await fetch(`${SERVER}/api/media/bin`).then(r => r.json());
    (bin.items || []).forEach(it => items.push(it));
  } catch {}
  try {
    const foldersRes = await fetch(`${SERVER}/api/media/folders`).then(r => r.json());
    for (const folder of (foldersRes.folders || [])) {
      try {
        const res = await fetch(`${SERVER}/api/media/folders/${folder.id}/items`).then(r => r.json());
        (res.items || []).forEach(it => items.push(it));
      } catch {}
    }
  } catch {}
  return items;
}

// A picture as a new slide of a deck at `index` (service_logic.js newPictureSlide), measured first.
function pictureSlide(item, index, src, name) {
  return new Promise((ok, no) => {
    const img = new Image();
    img.onload = () => ok(window.KairoServiceLogic.newPictureSlide(index + 1, src, name, img.naturalWidth, img.naturalHeight, DESIGN_W, DESIGN_H, deckBackdropAt(item, index)));
    img.onerror = () => no(new Error(`unreadable picture: ${name}`));
    img.src = src;
  });
}

// Drag-and-drop of a picture onto a 'slides' item's slides (the grid, the Text view's list, or an empty
// deck's placeholder), from the Media Bin strip (buildMediaBinCard) or from a folder in Finder / Explorer. A line in the app's colour marks the slot the
// picture will land in (between two slides, or before the first / after the last), and the drop copies
// the picture into the deck itself (a data URL in the block, as a paste does), so the slide keeps it even
// if the file later leaves the Media Bin.
let mediaDropLine = null;
function showMediaDropLine(rect) {
  if (!mediaDropLine) {
    mediaDropLine = document.createElement('div');
    mediaDropLine.className = 'svc-media-drop-line';
    document.body.appendChild(mediaDropLine);
  }
  Object.assign(mediaDropLine.style, { left: rect.x + 'px', top: rect.y + 'px', width: rect.w + 'px', height: rect.h + 'px' });
}
function hideMediaDropLine() { mediaDropLine?.remove(); mediaDropLine = null; }
// Where a drop at (x, y) lands among `el`'s cards (its children matching `selector`): the insert index
// (a position among those cards) and the line to draw for it. Cards side by side (a grid) split
// left/right with an upright line in the gap; cards stacked one per row (the Text view) split
// top/bottom with a flat line between rows.
function dropSlot(el, selector, x, y) {
  const cards = [...el.querySelectorAll(`:scope > ${selector}`)];
  if (!cards.length) { const r = el.getBoundingClientRect(); return { index: 0, line: { x: r.left + 8, y: r.top + r.height / 2 - 1.5, w: Math.max(0, r.width - 16), h: 3 } }; }
  const rects = cards.map(c => c.getBoundingClientRect());
  const stacked = rects.length < 2 ? rects[0].width > el.getBoundingClientRect().width * 0.7 : Math.abs(rects[0].left - rects[1].left) < 2;
  let best = 0, bestD = Infinity;
  rects.forEach((r, i) => {
    const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
    const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    const d = dy * 4 + dx;   // the row the pointer is on wins over a nearer card in the next row
    if (d < bestD) { bestD = d; best = i; }
  });
  const r = rects[best];
  const after = stacked ? y > r.top + r.height / 2 : x > r.left + r.width / 2;
  const index = best + (after ? 1 : 0);
  if (stacked) {
    const nb = rects[best + (after ? 1 : -1)];
    const edge = after ? (nb ? (r.bottom + nb.top) / 2 : r.bottom + 3) : (nb ? (nb.bottom + r.top) / 2 : r.top - 3);
    return { index, card: cards[best], after, line: { x: r.left, y: edge - 1.5, w: r.width, h: 3 } };
  }
  const nb = rects[best + (after ? 1 : -1)];
  const sameRow = nb && Math.abs(nb.top - r.top) < 2;
  const edge = after ? (sameRow ? (r.right + nb.left) / 2 : r.right + 4) : (sameRow ? (nb.right + r.left) / 2 : r.left - 4);
  return { index, card: cards[best], after, line: { x: edge - 1.5, y: r.top, w: 3, h: r.height } };
}
// Moves slide `from` of a deck to slot `to` (a position before the move), keeping what is live on it.
function moveDeckSlide(item, from, to) {
  if (from === to || from + 1 === to || !item.blocks[from]) return;
  const liveIndex = liveSlideKey && liveSlideKey.startsWith(`${item.id}:`) ? Number(liveSlideKey.slice(item.id.length + 1)) : -1;
  const order = item.blocks.map((_, k) => k);
  const [moved] = item.blocks.splice(from, 1); order.splice(from, 1);
  const at = to > from ? to - 1 : to;
  item.blocks.splice(at, 0, moved); order.splice(at, 0, from);
  if (liveIndex >= 0) {
    const now = order.indexOf(liveIndex);
    liveSlideKey = `${item.id}:${now}`;
    // An edit held for the live slide moves with it, or Save would send the slide that now stands at the old place.
    window.KairoLiveEdit.rekey('slide', `${item.id}:${liveIndex}`, `${item.id}:${now}`, slideEditPush(item.id, now));
  }
  if (selectedSlideIndices.size) clearSlideSelection();
  saveService(); renderStack();
  if (activeItemId === item.id) renderFullEdit();
}
function wireMediaBinDropTarget(el, item) {
  el.addEventListener('dragover', (e) => {
    const slide = e.dataTransfer.types.includes(SLIDE_DRAG_MIME);
    if (slide ? slideDragFrom !== item.id : !e.dataTransfer.types.includes(MEDIA_DRAG_MIME) && !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = slide ? 'move' : 'copy';
    const slot = dropSlot(el, '.svc-slide', e.clientX, e.clientY);
    showMediaDropLine(slot.line);
  });
  el.addEventListener('dragleave', (e) => {
    // WebKit gives dragleave no relatedTarget, so judge by where the pointer is.
    if (el.contains(e.relatedTarget)) return;
    const r = el.getBoundingClientRect();
    if (e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom) return;
    hideMediaDropLine();
  });
  el.addEventListener('drop', async (e) => {
    const slideRaw = e.dataTransfer.getData(SLIDE_DRAG_MIME);
    if (slideRaw) {
      e.preventDefault();
      const at = dropSlot(el, '.svc-slide', e.clientX, e.clientY).index;
      hideMediaDropLine();
      let d; try { d = JSON.parse(slideRaw); } catch { return; }
      if (d.itemId === item.id) moveDeckSlide(item, d.index, at);   // a slide moves within its own deck
      return;
    }
    const raw = e.dataTransfer.getData(MEDIA_DRAG_MIME);
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/'));
    if (!raw && !files.length) return;
    e.preventDefault();
    let at = dropSlot(el, '.svc-slide', e.clientX, e.clientY).index;
    hideMediaDropLine();
    let pictures = files.map((f) => ({ name: f.name, read: () => readImage(f) }));
    if (raw) {
      try { const mi = JSON.parse(raw); pictures = [{ name: mi.name, read: () => readImageFromUrl(mi.url) }]; } catch { return; }
    }
    let added = false;
    for (const picture of pictures) {
      try {
        const src = await picture.read();
        if (!src) throw new Error(`unreadable picture: ${picture.name}`);   // readImage answers null: no blank slide
        const index = Math.max(0, Math.min(at, item.blocks.length));
        item.blocks.splice(index, 0, await pictureSlide(item, index, src, picture.name));
        at = index + 1;
        added = true;
      } catch (err) {
        kairoLogFailure('image-drop-failed')(err);
      }
    }
    if (added) refreshAfterSlideEdit(item);
  });
}
// A drag that ends anywhere else (Esc, dropped outside) leaves no line behind.
document.addEventListener('dragend', hideMediaDropLine);
document.addEventListener('drop', hideMediaDropLine);

// A file let go anywhere that doesn't take files would otherwise be opened by the window, in place of Kairo.
document.addEventListener('dragover', (e) => {
  if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'none';
});
document.addEventListener('drop', (e) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });

// "Add from Media Library" for an actual SLIDE (not a Theme Studio decor
// layer — see app.js's openMediaLibraryPicker/addMediaToCurrentSlide,
// which pushes into activeLook.layers, a different thing entirely).
// Appends a real new block to a 'slides' item, filename captured so the
// slide follower (imageTriggerPhrase)
// has something to match on even before the operator names it. The
// click-based bridge (dragging works too now — wireMediaBinDropTarget
// above — but only from the Media Bin strip, which is the one place
// Media content is visible alongside another view; this stays as the
// reachable path from the Media tab itself, where dragging isn't
// physically possible).
let slideMediaPickerEl = null;
function closeSlideMediaLibraryPicker() { slideMediaPickerEl?.remove(); slideMediaPickerEl = null; }
async function openSlideMediaLibraryPicker(item) {
  closeSlideMediaLibraryPicker();
  const overlay = document.createElement('div');
  overlay.className = 'ts-media-picker-overlay';
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeSlideMediaLibraryPicker(); });
  const panel = document.createElement('div');
  panel.className = 'ts-media-picker-panel';
  const header = document.createElement('div');
  header.className = 'ts-media-picker-header';
  header.innerHTML = '<span>Add from Media Library</span>';
  const closeBtn = document.createElement('button');
  closeBtn.className = 'modal-close-btn';
  closeBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg><span>Close</span>';
  closeBtn.addEventListener('click', closeSlideMediaLibraryPicker);
  header.appendChild(closeBtn);
  panel.appendChild(header);
  const grid = document.createElement('div');
  grid.className = 'ts-media-picker-grid';
  grid.innerHTML = '<div class="svc-empty">Loading…</div>';
  panel.appendChild(grid);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
  slideMediaPickerEl = overlay;

  const items = (await fetchAllMediaItemsForPicker()).filter(it => it.kind === 'image');
  grid.innerHTML = '';
  if (!items.length) {
    grid.innerHTML = '<div class="svc-empty">No images in your Media Library yet.</div>';
    return;
  }
  items.forEach(mi => {
    const card = document.createElement('button');
    card.className = 'media-card';
    const img = document.createElement('img');
    img.src = mi.url;
    card.appendChild(img);
    const label = document.createElement('div');
    label.className = 'media-card-label';
    label.textContent = mi.name;
    card.appendChild(label);
    card.addEventListener('click', async () => {
      card.disabled = true;
      try {
        const src = await readImageFromUrl(mi.url);
        item.blocks.push(await pictureSlide(item, item.blocks.length, src, mi.name));
        refreshAfterSlideEdit(item);
        closeSlideMediaLibraryPicker();
      } catch {
        if (typeof toast === 'function') toast('Could not load that image', 'error');
        card.disabled = false;
      }
    });
    grid.appendChild(card);
  });
}
