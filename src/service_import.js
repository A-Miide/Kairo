'use strict';

// ── Import (file / clipboard / paste-textarea fallback) ──────────────────
// Default representation is 'slides' (one imported block = one fixed slide);
// openAddConfirm's delimiter choice may rebuild this as a chunked 'song'
// instead — the raw {label, lines} blocks travel alongside for that.
function importedAsIs(blocks) {
  // A block carrying `.layers` is a real ProPresenter scene (position/
  // font/color/images preserved as-authored — see slide_import.js's
  // decodeCueSceneLayers and slidesFor's 'slides' branch). This used to
  // fall through to the plain-text branch below, silently discarding
  // every bit of that real layout the moment the raw import result
  // became an actual playlist item — the one place all of it needs to
  // survive into. A pure-image block (no lines, no layers) from an
  // older-format ProPresenter import carries its own `image` — kept as
  // an image-only block rather than forced into a text slide.
  return blocks.map(b => b.layers
    ? { label: b.label, layers: b.layers, canvasSize: b.canvasSize, text: b.text || '' }
    : b.image
    ? { label: b.label, image: b.image }
    : { label: b.label, text: (b.lines || []).join('\n') });
}
function toBlocksItem(blocks, title) {
  const item = {
    id: uid('slides'), type: 'slides', title: title || 'Imported slides',
    blocks: importedAsIs(blocks),
  };
  // Imported ProPresenter elements become Kairo's own text boxes (pp_boxes.js).
  window.KairoPPBoxes?.convertItem(item);
  return item;
}

// Song Library records always store {label, lines} blocks — every
// consumer (slidesFor's 'song' case, the hymn-bank "Add to playlist"
// flow) reads .lines, never .text. A Paragraph-mode import build
// {label, text} blocks instead (see confirmAddConfirm's n===0 branch) —
// the shape a 'slides'-type PLAYLIST item needs there, where slidesFor's
// 'slides' case reads .text correctly. Library records are never
// 'slides'-type, so that shape gets normalized right here, at the one
// place it's actually persisted, rather than threading a destination-
// aware branch back into confirmAddConfirm's delimiter logic (which
// still has to produce {label,text} for the playlist-destination case).
function toLibraryBlocks(blocks) {
  return (blocks || []).map(b => b.image
    ? { label: b.label, image: b.image }
    : { label: b.label, lines: b.lines || (b.text ? b.text.split('\n') : []) });
}

// Imported words cut to `n` lines a slide: one run of lines for each part of a song the text names ("Chorus x2", marked by the
// server, import.rs), else one run in all. "2 lines" is two rows on the screen, so a line too long for two is broken at its
// punctuation, and `longAlone` gives a line of two rows its own slide.
function importedInLines(blocks, n) {
  const runs = [];
  (blocks || []).filter(b => !b.image).forEach((b) => {
    const label = b.section ? b.label : '', lines = Array.isArray(b.own) ? b.own : (b.lines || []);
    const last = runs[runs.length - 1];
    if (last && (b.section ? b.more : !last.label)) last.lines.push(...lines);
    else runs.push({ label, lines: [...lines] });
  });
  if (!runs.length) runs.push({ label: '', lines: [] });
  return { type: 'song', linesPerSlide: n, longAlone: true, blocks: runs.map(r => ({ label: r.label, lines: window.KairoSongLookup.withLines(r.lines.join('\n')).split('\n') })) };
}

// A song's own facts, carried from the file to the item made of it.
const SONG_FACTS = ['author', 'ccli', 'copyright'];
function aboutSong(item, from) {
  SONG_FACTS.forEach((k) => { if (from[k]) item[k] = from[k]; });
  return item;
}
// The presentations or songs an import holds: { blocks, title, author, ccli, copyright }. What a song sheet says above and below its
// words is read as the song's facts (song_sheet.js), never as slides; slides someone laid out are left as they are.
function importParts(d, title, library = false) {
  if (d.items && d.items.length) return d.items.map(x => aboutSong({ blocks: x.blocks || [], title: x.name || title }, x));
  if (/^(pro|pptx$|easyworship$)/.test(d.format || '')) return [{ blocks: d.blocks || [], title }];
  const sheet = window.KairoSongSheet.read(d.blocks, { library });
  return [aboutSong({ blocks: sheet.blocks, title: sheet.title || title }, sheet)];
}

// What an import becomes with the import step set to `n` lines a slide (0: Paragraph). The step's preview draws this too.
function importedAs(blocks, n) {
  return window.KairoImportMap.filled(blocks, n) || (n === 0 ? { type: 'slides', blocks: importedAsIs(blocks) } : importedInLines(blocks, n));
}

// ProPresenter's own source images routinely come in far above the fixed
// 1920x1080 canvas every Kairo slide actually renders at (real incident:
// a 4800x2700 PNG background, 15MB as base64) — every one of those bytes
// gets re-sent on EVERY single click-to-send (the live "look" payload is
// sent fresh each time, not cached/referenced), which is exactly what
// turned into the reported "tiny delay" the moment a click sent that
// slide. Same canvas-based downscale `readImage`/`readImageFromUrl`
// already use for a manually-imported image, just sourced from a data URI
// already in memory instead of a File/URL.
function resizeDataUriIfOversized(src) {
  return new Promise(resolve => {
    const m = typeof src === 'string' && /^data:(image\/\w+);base64,/.exec(src);
    if (!m) return resolve(src); // not an image data URI — leave untouched
    const img = new Image();
    img.onerror = () => resolve(src); // never lose the image over a decode failure
    img.onload = () => {
      const scale = Math.min(1, 1920 / img.naturalWidth);
      if (scale >= 1) return resolve(src); // already within the real canvas size
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * scale);
      c.height = Math.round(img.naturalHeight * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL(/png|webp/i.test(m[1]) ? 'image/png' : 'image/jpeg', 0.86));
    };
    img.src = src;
  });
}

// Server dedupes repeated images across an import (one file's background reused
// across many slides/layers) into a single `media` array plus `srcRef`/`imageRef`
// indices on each block/layer, to avoid a multi-hundred-MB response. Expand those
// references back into real `src`/`image` values here so nothing downstream
// (beginImportResult, toBlocksItem, confirmAddConfirm) needs to know about the wire format.
// Downscales each UNIQUE media entry once here too (see resizeDataUriIfOversized) —
// the natural, cheap place to do it, since `media` already holds each real
// image exactly once no matter how many slides/layers reference it.
async function rehydrateMedia(d) {
  const media = d && d.media;
  if (!Array.isArray(media) || !media.length) return d;
  for (let i = 0; i < media.length; i++) media[i] = await resizeDataUriIfOversized(media[i]);
  const rehydrateBlocks = (blocks) => {
    for (const b of blocks || []) {
      if (b.imageRef !== undefined) { b.image = media[b.imageRef]; delete b.imageRef; }
      for (const l of (b.layers || [])) {
        if (l.srcRef !== undefined) { l.src = media[l.srcRef]; delete l.srcRef; }
      }
    }
  };
  if (Array.isArray(d.items)) { for (const item of d.items) rehydrateBlocks(item.blocks); }
  else if (Array.isArray(d.blocks)) rehydrateBlocks(d.blocks);
  return d;
}

// A text file's words, in whichever encoding its program wrote them (import.rs reads imported files by the same rule).
async function fileWords(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : '';
  if (wide) return new TextDecoder(wide).decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }   // not UTF-8: a Windows text file
}

async function fileBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

// A PDF is read in the page (pdf_read.js): one of slides comes in page by page as it looks, one of notes as its words.
// `notes`: its words are wanted whatever it looks like (a song for the library).
async function importPdf(file, { notes = false } = {}) {
  const read = await window.KairoPdf.read(await file.arrayBuffer(), { notes });
  if (read.blocks) return { format: 'pdf', blocks: read.blocks };
  const d = await importTextViaServer(read.paras.map(p => (p.gap ? '\n' : '') + p.text).join('\n'));
  return { ...d, outline: window.KairoSermonSlides?.readParagraphs(read.paras) };
}

// `companions`: other files picked with it (an EasyWorship song library is two files).
async function importArrayBufferAsFile(file, companions = [], destination = 'playlist') {
  if (/\.doc$/i.test(file.name)) {   // an older Word file is read in the page (doc_read.js)
    const buf = await file.arrayBuffer();
    return window.KairoDoc.isZip(buf) ? importArrayBufferAsFile(new File([buf], `${file.name}x`), companions, destination) : importTextViaServer(window.KairoDoc.read(buf).text);
  }
  if (/\.pdf$/i.test(file.name)) return importPdf(file, { notes: destination === 'library' });
  const extra = await Promise.all(companions.map(async f => ({ filename: f.name, dataBase64: await fileBase64(f) })));
  const r = await fetchWithTimeout(`${SERVER}/api/service/import`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: file.name, dataBase64: await fileBase64(file), ...(extra.length ? { companions: extra } : {}) }),
  }, MEDIA_UPLOAD_TIMEOUT_MS);
  const d = await r.json();
  if (!r.ok || d.error) throw new Error(kairoErrorText(d, 'import failed'));
  // A Word file laid out like a sermon outline: read here as one too (sermon_slides.js).
  if (/\.docx$/i.test(file.name) && window.KairoSermonSlides) d.outline = await window.KairoSermonSlides.readDocx(await file.arrayBuffer());
  // Notes in a plain text or rich text file are offered the same deck as the same words pasted.
  if (/\.(?:txt|md|rtf)$/i.test(file.name) && window.KairoSermonSlides) d.outline = window.KairoSermonSlides.readText(/\.rtf$/i.test(file.name) ? window.KairoDoc.read(await file.arrayBuffer()).text : await fileWords(file));
  return rehydrateMedia(d);
}

async function importTextViaServer(text) {
  const r = await fetchWithTimeout(`${SERVER}/api/service/import`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  const d = await r.json();
  if (d.error) throw new Error(kairoErrorText(d, 'import failed'));
  if (window.KairoSermonSlides) d.outline = window.KairoSermonSlides.readText(text);
  return rehydrateMedia(d);
}

// A .proplaylist import resolves to multiple presentations (one per item
// in the playlist) rather than one flat block list. Confirm the first like
// any other import; the rest ride along on the same playlist/theme choice
// once confirmed, via pendingExtraBlockItems (mirrors pendingExtraImages).
// ProPresenter source files arrive already segmented into slides by
// whoever built them there — re-chunking by line count would undo that
// work, so these default the delimiter to "keep as-is" (0) instead of the
// plain-text default. A PowerPoint deck arrives the same way, a slide per slide
// (a deck imported as 2-line slides lost its own). Freeform text/.docx has no such
// boundaries to preserve, so it keeps defaulting to DEFAULT_LINES_PER_SLIDE.
// One line for the dialog: the importer's note, then its distinct warnings (a few, and a count).
function importNoteText(note, warnings) {
  const distinct = [...new Set((warnings || []).map(String))];
  const shown = distinct.slice(0, 3).join(' ');
  const more = distinct.length > 3 ? ` (and ${distinct.length - 3} more)` : '';
  return [note ? `${note}` : '', shown ? shown + more : ''].filter(Boolean).join(' ');
}

// `opts.onDone`: called once the operator adds it (not when the step is closed without adding).
// Into the Song Library: `opts.category` picks the category and `opts.alsoPlaylist`
// ({ playlistId } or { newPlaylistName }) adds the song to that playlist too.
function beginImportResult(d, fallbackTitle, opts = {}) {
  const destination = opts.destination || 'playlist';
  const onDone = opts.onDone || null;
  // Slides someone already laid out (ProPresenter, PowerPoint, EasyWorship) keep their breaks.
  const keepAsIs = /^(pro|pptx$|pdf$|easyworship$)/.test(d.format || '');
  // A ProPresenter file with several presentations is a playlist: it becomes one named after the file, offered
  // first and chosen (owner, 22 and 24 Nov 2026: it all landed in Default). One presentation is a single deck, and
  // the step asks which playlist it joins (owner, 26 Nov 2026). A playlist chosen before the step opened
  // (`playlistId` or `newPlaylistName`) wins.
  const severalDecks = (d.items || []).length > 1;
  const ownPlaylist = opts.playlistId ? '' : opts.newPlaylistName || (/^pro/.test(d.format || '') && severalDecks ? fallbackTitle || 'ProPresenter playlist' : '');
  const playlistId = opts.playlistId || null;
  const [first] = importParts(d, fallbackTitle, destination === 'library');
  if (d.items && d.items.length) {
    pendingExtraBlockItems = d.items.slice(1);
    const firstItem = aboutSong(toBlocksItem(first.blocks, first.title), first);
    if (opts.category) firstItem.category = opts.category;
    openAddConfirm(firstItem, { showDelimiter: true, isImportBlocks: true, rawBlocks: first.blocks, defaultKeepAsIs: keepAsIs, destination, note: d.note, warnings: d.warnings, newPlaylistName: ownPlaylist, playlistId, alsoPlaylist: opts.alsoPlaylist, onDone, stay: destination === 'playlist' });
  } else {
    const item = aboutSong(toBlocksItem(first.blocks, first.title), first);
    if (opts.category) item.category = opts.category;
    openAddConfirm(item, { showDelimiter: true, isImportBlocks: true, rawBlocks: first.blocks, defaultKeepAsIs: keepAsIs, destination, note: d.note, warnings: d.warnings, outline: d.outline, newPlaylistName: ownPlaylist, playlistId, alsoPlaylist: opts.alsoPlaylist, onDone, stay: destination === 'playlist' });
  }
}

// Direct path from the add-menu: pick a file, import, add as a section —
// no confirmation dialog beyond the shared Add-to-playlist/Song-Library
// step, since a folder should be quick to fill. `destination` ('playlist'
// or 'library') is the one thing that varies between the Slides add-menu
// and the Songs tab's own "+ Add song" — see openSongImportPopover.
// A Kairo deck (.kairo, kairoDeckFile): its pictures go into the Media Bin, and the item lands in the
// playlist exactly as it was made, with no re-flowing of its slides. Answers whether it was added.
async function importKairoDeck(file, target = service) {
  try {
    const { item, media } = window.KairoDeck.unpack(await file.text());
    const addresses = [];
    for (const m of media) {
      try {
        const r = await fetchWithTimeout(`${SERVER}/api/media/bin/upload`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename: m.name, dataBase64: m.dataBase64 }),
        }, MEDIA_UPLOAD_TIMEOUT_MS);
        const d = await r.json().catch(() => ({}));
        addresses.push(r.ok && d.name ? `/api/media/bin/file/${encodeURIComponent(d.name)}` : null);
      } catch { addresses.push(null); }
    }
    const opened = window.KairoDeck.relink(item, addresses);
    opened.id = uid(opened.type);
    if (opened.themeId && typeof looks !== 'undefined' && Array.isArray(looks) && !looks.some(l => l.id === opened.themeId)) delete opened.themeId;
    archiveImportToDefault(opened, target);
    target.items.push(opened);
    saveService();
    // It stays where the operator is (they may be preparing while something is up); the new item is marked in its list.
    if (target.id === activePlaylistId) { renderSidebar(); renderStack(); }
    markAdded(target, opened);
    if (addresses.some(a => a === null)) window.kairoProblem?.(`“${opened.title || file.name}” opened, but some of its pictures couldn’t be added to the Media Bin.`, 'import-pictures');
    refreshMediaBinIfVisible();
    return true;
  } catch (err) {
    importFailed(file, err);
    return false;
  }
}

// A file that couldn't be read: the import window says which one and why, beside the ways to try again.
function importFailed(file, err, destination = 'playlist') {
  window.KairoImport.open({ destination, status: `“${file.name}” wasn’t imported. ${err.message}` });
}

// `more`: { playlistId } when the file was dropped on a playlist, so the add step starts on it.
async function quickImportFile(file, destination = 'playlist', companions = [], more = {}) {
  try {
    const d = await importArrayBufferAsFile(file, companions, destination);
    beginImportResult(d, file.name.replace(/\.[^.]+$/, ''), { destination, playlistId: more.playlistId || null });
  } catch (err) {
    importFailed(file, err, destination);
  }
}

// Reads the OS clipboard directly — window.__TAURI__.clipboardManager
// (tauri-plugin-clipboard-manager, see its own Cargo.toml/lib.rs comment)
// when running as the real app, since a Tauri webview never grants the
// plain web Clipboard API used below without it; navigator.clipboard is
// kept only as a fallback for the rare case this runs outside Tauri.
async function readClipboardText() {
  if (window.__TAURI__?.clipboardManager?.readText) {
    return await window.__TAURI__.clipboardManager.readText();
  }
  if (navigator.clipboard?.readText) return await navigator.clipboard.readText();
  throw new Error('clipboard unavailable');
}

// Pasted text is named after its first line when that is short ("5 Keys to Answered Prayer"), else its first three words ("Amazing
// Grace How"), not a part's name on top of them ("Verse 1").
function pastedTitle(text) {
  const lines = String(text || '').split('\n').map(l => l.trim()).filter(l => l && !window.KairoSectionCues.partName(l));
  if (lines.length > 1 && lines[0].length <= 50 && lines[0].split(/\s+/).length <= 6) return lines[0].replace(/[\s:;,.–—-]+$/, '') || 'Pasted content';
  const words = lines.join('\n').replace(/[^\p{L}\p{N}'’\s-]/gu, ' ').split(/\s+/).filter(Boolean).slice(0, 3);
  return words.length ? words.join(' ') : 'Pasted content';
}

async function quickImportClipboard(destination = 'playlist') {
  try {
    const text = await readClipboardText();
    if (!text || !text.trim()) throw new Error('Clipboard is empty');
    const d = await importTextViaServer(text);
    // Routed through the same beginImportResult every other import path
    // uses (not a direct openAddConfirm call) — keeps imported files'
    // "keep as-is" defaulting and multi-item (.proplaylist) handling
    // consistent regardless of which of the three entry points (quick
    // file, quick clipboard, or the paste-dialog fallback) was used.
    beginImportResult(d, pastedTitle(text), { destination });
  } catch (err) {
    // Permission denied or nothing to read — fall back to the paste dialog.
    openImport({ destination });
  }
}

// Fallback dialog (manual paste when clipboard read is blocked) — also
// reused as-is by the Songs tab's "+ Add song" button, just tagged with
// a different destination so confirmImport() routes the result into the
// Song Library instead of a playlist.
let importPending = null;
let importDestination = 'playlist';
// Bumped every time the dialog opens (fresh or reopened for a different
// destination) — importFileIntoDialog captures this before its async parse
// and checks it again on resolve, so a slow parse from a cancelled/
// superseded dialog session can't land in a LATER session's importPending
// (and get imported to whatever destination that later session was for).
let importGeneration = 0;
function openImport(opts = {}) {
  importGeneration++;
  importPending = null;
  importDestination = opts.destination || 'playlist';
  const ta = document.getElementById('import-text');
  const st = document.getElementById('import-status');
  if (ta) ta.value = '';
  if (st) st.textContent = '';
  // Same modal either way (see this section's own header comment) — just
  // relabeled so a Songs-tab operator isn't told they're "Import slides"-
  // ing into a heading/button that never mentions songs.
  const heading = document.getElementById('import-heading');
  if (heading) heading.textContent = importDestination === 'library' ? 'Import song' : 'Import slides';
  const confirmBtn = document.getElementById('import-confirm');
  if (confirmBtn) confirmBtn.textContent = importDestination === 'library' ? 'Add song' : 'Add slides';
  document.getElementById('import-modal')?.classList.remove('hidden');
  ta?.focus();
}
function closeImport() { document.getElementById('import-modal')?.classList.add('hidden'); }

// Words typed or pasted after a file was chosen are what gets imported: the last thing given wins.
function typedOverImport() {
  importGeneration++;
  importPending = null;
  document.getElementById('import-status').textContent = '';
}

async function importFileIntoDialog(file) {
  const myGeneration = importGeneration;
  const st = document.getElementById('import-status');
  if (st) st.textContent = `Reading ${file.name}…`;
  try {
    const d = await importArrayBufferAsFile(file, [], importDestination);
    // The dialog was closed and reopened (fresh or for a different
    // destination) while this parse was in flight — that session's own
    // openImport() already reset importPending; don't resurrect this
    // stale result over it.
    if (myGeneration !== importGeneration) return;
    importPending = d;
    d.__title = file.name.replace(/\.[^.]+$/, '');
    const count = d.items ? d.items.length : d.blocks.length;
    const label = d.items ? `presentation${count === 1 ? '' : 's'}` : `slide${count === 1 ? '' : 's'}`;
    if (st) st.textContent = `${count} ${label} found in ${file.name}${d.note ? ` (${d.note})` : ''} — press “${document.getElementById('import-confirm').textContent}”.`;
  } catch (err) {
    if (myGeneration !== importGeneration) return;
    importPending = null;
    if (st) st.textContent = err.message;
  }
}

async function confirmImport() {
  const ta = document.getElementById('import-text');
  const st = document.getElementById('import-status');
  let d = importPending;
  if (!d && ta && ta.value.trim()) {
    try { d = await importTextViaServer(ta.value); }
    // Same dead-toast bug as quickImportFile's own comment — the dialog
    // is already open right here, #import-status is right there. No
    // reason this path alone should still funnel through a no-op.
    catch (err) { if (st) st.textContent = err.message; return; }
  }
  const hasContent = d && ((d.items && d.items.length) || (d.blocks && d.blocks.length));
  if (!hasContent) {
    if (st) st.textContent = 'Nothing to import';
    return;
  }
  closeImport();
  beginImportResult(d, (importPending === d && d.__title) || pastedTitle(ta?.value), { destination: importDestination });
}
