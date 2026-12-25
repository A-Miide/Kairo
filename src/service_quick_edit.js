'use strict';

// ── Quick edit ────────────────────────────────────────────────────────────
// Flow is the one quick-text editing surface for every item type — a text
// field per slide, stacked and editable at once. Layout/position styling
// lives in Full-scale edit (the Theme-Studio-style canvas) instead — see
// the header's "Full-scale edit" button, wired in renderFullEditHeader.
function renderFullEdit() {
  const item = activeItem();
  if (!item) return;
  renderFullEditHeader();
  if (flowMode === 'text' && textEditable(item)) renderTextView(item);
  else renderFlowView(item);
}

// ── Quick edit's Text view (reflow) ──
// The whole song or deck as one document: a blank line starts a new slide, and a line
// like [Chorus] starts a group (a song's stanza; a deck's slide label). Typing re-flows
// the slides as you go; Slides goes back to a field per slide.
let flowMode = 'slides';
// Songs and decks: a picture slide has no text to edit here. An imported slide does (owner,
// 2026-10-18: no reflow for an imported hymn); one whose words change keeps its design (sceneBlockWithText).
function textEditable(item) {
  if (!item) return false;
  if (item.type === 'song') return true;
  // Sermon slides are edited a slide at a time: as one document they would lose their design.
  if (item.type === 'slides') return !(item.blocks || []).some(b => b.image || b.gen);
  return false;
}
const GROUP_LINE = /^\s*\[([^\]\n]{1,40})\]\s*$/;
function itemToText(item, everySlide = false) {
  const out = [];
  if (item.type === 'song') {
    // `everySlide`: those cut by Lines per slide are set apart too.
    const starts = (item.blocks || []).map(b => (everySlide ? [] : b.breaks || []));
    if (everySlide) slidesFor(item).forEach(s => starts[s.blockIndex].push(s.lineStart));
    (item.blocks || []).forEach((b, bi) => {
      const lines = (b.lines || []).map(l => String(l ?? '').trim());
      if (!lines.some(Boolean) && !b.label) return;
      if (out.length) out.push('');
      const realLabel = b.label && b.label.trim().toLowerCase() !== String(item.title || '').trim().toLowerCase();
      if (realLabel || bi > 0) out.push(`[${(b.label || `Part ${bi + 1}`).trim()}]`);
      const brk = new Set(starts[bi]);
      lines.forEach((l, i) => { if (brk.has(i) && i > 0) out.push(''); if (l) out.push(l); });
    });
  } else {
    (item.blocks || []).forEach((b, i) => {
      if (out.length) out.push('');
      const auto = !b.label || /^slide \d+$/i.test(b.label.trim());
      if (!auto) out.push(`[${b.label.trim()}]`);
      const lines = String(b.text || '').split('\n').map(l => l.trim()).filter(Boolean);
      // A slide that is empty on purpose keeps its place.
      out.push(...(lines.length ? lines : ['-']));
    });
  }
  return out.join('\n');
}
// Text → the item's blocks. Songs: [Label] starts a stanza, a blank line inside one is a
// forced slide break. Decks: a blank line ends a slide; [Label] names the next slide; a
// lone "-" is a slide left empty on purpose. Each slide keeps its own theme by position.
function textToBlocks(item, text) {
  const rows = String(text || '').replace(/\r/g, '').split('\n').map(l => l.trim());
  if (item.type === 'song') {
    const blocks = [];
    let cur = null, gap = false;
    const start = (label) => { cur = { label, lines: [], breaks: [] }; blocks.push(cur); gap = false; };
    rows.forEach(l => {
      const g = l.match(GROUP_LINE);
      if (g) { start(g[1].trim()); return; }
      if (!l) { gap = true; return; }
      if (!cur) start(blocks.length ? `Part ${blocks.length + 1}` : (item.blocks?.[0]?.label || ''));
      if (gap && cur.lines.length) cur.breaks.push(cur.lines.length);
      gap = false;
      cur.lines.push(l);
    });
    // Each part keeps whatever else it had: only its words and breaks change.
    const kept = keepOldBlocks(item.blocks || [], blocks.filter(b => b.lines.length).map(b => b.lines.join('\n')), b => (b.lines || []).join('\n'));
    return blocks.filter(b => b.lines.length).map((b, i) => {
      const next = { ...kept[i], label: b.label, lines: b.lines };
      if (b.breaks.length) next.breaks = b.breaks; else delete next.breaks;
      return next;
    });
  }
  const old = item.blocks || [];
  const slides = [];
  let cur = null, label = null;
  const flush = () => { if (cur) { slides.push(cur); cur = null; } };
  rows.forEach(l => {
    const g = l.match(GROUP_LINE);
    if (g) { flush(); label = g[1].trim(); return; }
    if (!l) { flush(); return; }
    if (!cur) { cur = { label: label || '', lines: [] }; label = null; }
    cur.lines.push(l === '-' ? '' : l);
  });
  flush();
  const kept = keepOldBlocks(old, slides.map(sl => sl.lines.join('\n').trim()), b => String(b.text || '').trim());
  return slides.map((sl, i) => {
    const text = sl.lines.join('\n').trim();
    const b = { ...kept[i], label: sl.label || `Slide ${i + 1}`, text };
    // An imported slide whose words changed (or that took another's place) shows the new words in its design.
    return b.layers && String(kept[i].text || '').trim() !== text ? sceneBlockWithText(b) : b;
  });
}
// What each new slide keeps of the old ones (its theme and the like): the old slide with
// the same words, else the one in its place if that wasn't kept elsewhere, else nothing.
// So adding or removing a slide never moves the others' settings onto their neighbours.
function keepOldBlocks(old, texts, textOf) {
  const used = new Set();
  const out = texts.map((t) => {
    const j = old.findIndex((b, k) => !used.has(k) && textOf(b) === t);
    if (j < 0) return null;
    used.add(j);
    return { ...old[j] };
  });
  return out.map((o, i) => {
    if (o) return o;
    if (old[i] && !used.has(i)) { used.add(i); return { ...old[i] }; }
    return {};
  });
}
function renderTextView(item) {
  const host = document.getElementById('svc-flow');
  if (!host) return;
  // Typing here re-flows the slides; the editor itself is kept, never rebuilt under the caret.
  const existing = host.querySelector('.svc-text-editor');
  if (existing && existing.dataset.item === item.id) { updateTextCount(host, item); return; }
  host.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'svc-text-wrap';
  const ta = document.createElement('textarea');
  ta.className = 'svc-text-editor';
  ta.dataset.item = item.id;
  ta.spellcheck = true;
  ta.value = itemToText(item, true);
  ta.setAttribute('aria-label', 'All the slides as text');
  let t = null, typed = false;
  const apply = () => {
    // Only what was typed changes anything: opening and leaving the text never does.
    if (!typed) return;
    const blocks = textToBlocks(item, ta.value);
    if (!blocks.length) return;   // never leave a section with no slides
    if (JSON.stringify(blocks) === JSON.stringify(item.blocks)) return;
    keepingSlideDesigns(item, () => { item.blocks = blocks; if (item.type === 'song') item.linesPerSlide = 0; });
    saveService(); renderSidebar();
    holdLiveSlideEdit(item.id);
    updateTextCount(host, item);
  };
  ta.addEventListener('input', () => { typed = true; clearTimeout(t); t = setTimeout(apply, 350); });
  ta.addEventListener('blur', () => { clearTimeout(t); apply(); });
  // As in Slides: a new slide at the caret.
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); newSlideInText(ta, ta.selectionStart); }
  });
  // Tab inserts nothing odd: it moves focus as everywhere else.
  wrap.appendChild(ta);
  const side = document.createElement('div');
  side.className = 'svc-text-side';
  wrap.appendChild(side);
  host.appendChild(wrap);
  const hint = document.createElement('div');
  hint.className = 'svc-flow-hint';
  const KS = window.KairoShortcuts;
  hint.textContent = KS.platformText(item.type === 'song'
    ? 'A blank line (or ⌘Enter) starts a new slide · [Verse 2] or [Chorus] on its own line starts a part'
    : 'A blank line (or ⌘Enter) starts a new slide · [Name] on its own line names the next slide · a lone - keeps an empty slide', KS.isMac());
  host.appendChild(hint);
  updateTextCount(host, item);
}
// A new slide in the text: a blank line at `at`, with the caret after it. Between two slides, it opens an empty one there.
// Typed in as the keyboard would, so ⌘Z takes it back.
function newSlideInText(ta, at) {
  const gap = newSlideGap(ta.value, at);
  ta.focus();
  ta.setSelectionRange(gap.from, gap.to);
  if (!document.execCommand('insertText', false, gap.text)) { ta.setRangeText(gap.text); ta.dispatchEvent(new Event('input')); }
  ta.setSelectionRange(gap.caret, gap.caret);
}
function newSlideGap(value, at) {
  const from = value.slice(0, at).trimEnd().length, rest = value.slice(at).trimStart(), to = value.length - rest.length;
  const between = /\n/.test(value.slice(at, to)) || /\n\s*\n/.test(value.slice(from, at));
  const lead = from ? '\n\n' : '';
  return { from, to, text: lead + (rest && (between || !from) ? '\n\n' : ''), caret: from + lead.length };
}
// The end of the slide the caret is in, where the header's button adds the next.
function slideEndIn(value, at) {
  const next = value.slice(at).search(/\n[ \t]*\n/);
  return next < 0 ? value.length : at + next;
}
// Beside the text: the slides it makes, as the screen will get them.
function updateTextCount(host, item) {
  const side = host.querySelector('.svc-text-side');
  if (!side) return;
  const slides = slidesFor(item);
  side.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'svc-text-count';
  head.textContent = `${slides.length} slide${slides.length === 1 ? '' : 's'}`;
  side.appendChild(head);
  slides.forEach((sl, i) => {
    const row = document.createElement('div');
    row.className = 'svc-text-slide' + (liveSlideKey === `${item.id}:${i}` ? ' live' : '');
    const n = document.createElement('span'); n.className = 'svc-text-n'; n.textContent = sl.label || String(i + 1);
    const tx = document.createElement('span'); tx.className = 'svc-text-first'; tx.textContent = (sl.text || '').split('\n')[0] || '(empty)';
    row.append(n, tx);
    side.appendChild(row);
  });
}
function setFlowMode(mode) {
  keepTypedWords();
  flowMode = mode === 'text' ? 'text' : 'slides';
  try { localStorage.setItem('kairo-quick-edit-mode', flowMode); } catch {}
  const host = document.getElementById('svc-flow');
  if (host) host.innerHTML = '';
  renderFullEdit();
}
try { if (localStorage.getItem('kairo-quick-edit-mode') === 'text') flowMode = 'text'; } catch {}
function renderFullEditHeader() {
  const item = activeItem();
  const titleEl = document.getElementById('svc-fs-title');
  if (titleEl) { titleEl.textContent = item?.title || ''; titleEl.title = item?.title || ''; }
  // One slide at a time, or all the words as one page. Only where the second is possible.
  const view = document.getElementById('svc-flow-view'), can = textEditable(item);
  const add = document.getElementById('svc-new-slide'), KS = window.KairoShortcuts;
  if (add) {
    add.hidden = !(item?.type === 'song' || item?.type === 'slides');
    add.title = KS.platformText('Start a new slide after this one (⌘Enter)', KS.isMac());
    add.onmousedown = (e) => e.preventDefault();   // the caret stays in the words, which say where the slide goes
    add.onclick = () => {
      const ta = document.querySelector('#svc-flow .svc-text-editor');
      if (ta) newSlideInText(ta, slideEndIn(ta.value, ta.selectionStart)); else newSlideHere(item);
    };
  }
  if (!view) return;
  view.hidden = !can;
  view.querySelectorAll('.toggle-btn').forEach(b => {
    const on = b.dataset.view === (can ? flowMode : 'slides');
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
    b.onclick = () => setFlowMode(b.dataset.view);
  });
}

// ── Export: each slide as export items ───────────────────────────────────────────────────────────────────────
// Each slide as the app draws it (its look, its own changes, its words) in layers, then export_pptx.js
// makes real PowerPoint shapes of them: editable text, shapes and pictures.
function slideForExport(item, s, i, opts) {
  const R = window.KairoPptx;
  if (s.image) {
    return { items: [
      { kind: 'shape', x: 0, y: 0, w: DESIGN_W, h: DESIGN_H, fill: { kind: 'solid', color: R.parseColor('#000000') } },
      { kind: 'image', x: 0, y: 0, w: DESIGN_W, h: DESIGN_H, src: s.image, fit: item.fit === 'fill' ? 'fill' : (item.fit || 'contain') },
    ], notes: [], fonts: [] };
  }
  const { look, style, content } = KairoNumbered.slideOf({
    look: s.isScene ? { layers: s.layers || [], ...(s.canvasSize ? { canvasSize: s.canvasSize } : {}) } : withOwnCanvas(slideThemeLook(s, item) || themeForItem(item), item, i),
    style: s.isScene ? {} : (item.slideStyles?.[i] || {}),
    content: { song: item.type === 'song', verseText: s.text, referenceText: s.reference || '', translatedText: getTranslatedText(item, s, () => {}) },
  });
  let layers = [...(look?.layers || []), ...(style.__customLayers || [])];
  if (style.__layerOrder) layers = applyLayerOrder(layers, style.__layerOrder);
  if (style.bgMedia?.src) {
    layers = [{ id: '__bg-media', type: 'image', visible: true, src: style.bgMedia.src, fit: 'cover', opacity: 100, pos: { x: 0, y: 0, w: DESIGN_W, h: DESIGN_H } },
      ...layers.filter(l => l.type !== 'background')];
  }
  return R.itemsFromLayers(layers, style, content, opts || {});
}
// One slide as a picture: painted off screen at 1920 × 1080 exactly as the thumbnail and the output paint it.
async function slidePictureForExport(item, s, i, { withoutIds = null } = {}) {
  const R = window.KairoDomRaster;
  if (!R) throw new Error('Pictures are not available in this build.');
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:-20000px;top:0;width:${DESIGN_W}px;height:${DESIGN_H}px;overflow:hidden;`;
  document.body.appendChild(host);
  try {
    if (s.image) {
      host.style.background = '#000';
      const img = document.createElement('div');
      img.style.cssText = `position:absolute;inset:0;background:center / ${item.fit === 'fill' ? '100% 100%' : (item.fit || 'contain')} no-repeat url("${String(s.image).replace(/"/g, '%22')}")`;
      host.appendChild(img);
    } else {
      let look = s.isScene ? { layers: s.layers || [], ...(s.canvasSize ? { canvasSize: s.canvasSize } : {}) } : withOwnCanvas(slideThemeLook(s, item) || themeForItem(item), item, i);
      let style = s.isScene ? {} : (item.slideStyles?.[i] || {});
      // The main words stay real text in the file (editable there), so the picture is everything but them: the
      // background, the shapes, and the small decorative text (a faint numeral, the footer, the label), drawn
      // exactly as Kairo draws it, in its own fonts.
      if (withoutIds && withoutIds.size) {
        const isMain = (l) => withoutIds.has(l.id);
        look = { ...look, layers: (look.layers || []).filter(l => !isMain(l)) };
        style = { ...style, __customLayers: (style.__customLayers || []).filter(l => !isMain(l)) };
      }
      const content = { song: item.type === 'song', verseText: s.text, referenceText: s.reference || '', translatedText: getTranslatedText(item, s, () => {}) };
      paintLookLayers(host, look, style, content, { builds: false, still: true });
    }
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    await new Promise(ok => setTimeout(ok, 30));   // not requestAnimationFrame: it never fires while the window is hidden
    const pic = await R.elementToPicture(host, DESIGN_W, DESIGN_H, 1);
    return { bytes: pic.bytes, ext: pic.ext, w: pic.w, h: pic.h };
  } finally { host.remove(); }
}
// A Kairo deck (.kairo): the item exactly as Kairo keeps it, with the pictures it uses from this computer packed in.
async function kairoDeckFile(item) {
  const files = {};
  await Promise.all(window.KairoDeck.mediaAddresses(item).map(async (address) => {
    try {
      const res = await fetch(typeof authedMediaUrl === 'function' ? authedMediaUrl(address) : address);
      if (!res.ok) return;
      const blob = await res.blob();
      files[address] = { type: blob.type, dataBase64: await fileToBase64(blob) };
    } catch { /* left out: the slide keeps the address, and the picture won't show on another computer */ }
  }));
  return { bytes: new TextEncoder().encode(window.KairoDeck.pack(item, files)), ext: 'kairo' };
}
// The file for `format`: { bytes, ext }. PowerPoint and ProPresenter get each slide as one picture of
// what Kairo shows, with the slide's own words on top as real, editable text: rebuilding every effect
// from the other program's shapes never looked the same there (owner, 18 Nov 2026). A ProPresenter
// export is a .probundle, the presentation with its pictures packed beside it, as ProPresenter packs one.
// A text that stays real text in an export: big and not faint. A numeral at 7%, a footer, a label or a scripture
// pill's words are decoration and are drawn into the picture instead, so they look as they do in Kairo.
const MAIN_WORDS_MIN_PX = 60;
function isMainWords(it) {
  if (it.kind !== 'text' || it.layerId == null) return false;
  const c = it.fill && it.fill.kind === 'solid' && it.fill.color;
  return Number((it.font && it.font.size) || 0) >= MAIN_WORDS_MIN_PX && (c ? c.a : 1) >= 0.6;
}
async function buildExportFile(item, format, base, places, onProgress) {
  if (format === 'kairo') return kairoDeckFile(item);
  const all = slidesFor(item);
  if (!all.length) throw new Error('There are no slides to export.');
  const images = {}, slides = [];
  for (let i = 0; i < all.length; i++) {
    const key = `slide:${i}`;
    if (onProgress) onProgress(i + 1, all.length);
    // Real, editable text for the main words only (large and strong); the rest is part of the picture.
    const words = all[i].image ? [] : slideForExport(item, all[i], i, { keepTextAlpha: true }).items.filter(isMainWords);
    try { images[key] = await slidePictureForExport(item, all[i], i, { withoutIds: new Set(words.map(w => w.layerId)) }); }
    catch (err) { throw new Error(`Slide ${i + 1} couldn’t be drawn as a picture (${err && err.message ? err.message : err}).`); }
    slides.push({ items: [{ kind: 'image', x: 0, y: 0, w: DESIGN_W, h: DESIGN_H, src: key, fit: 'fill' }, ...words] });
  }
  if (format === 'pptx') return { bytes: window.KairoPptx.buildPptx(slides, images, { title: item.title }), ext: 'pptx' };
  const out = window.KairoProPresenter.buildPro(slides, { title: item.title, images, mediaDir: places && places.proMedia });
  const files = [{ name: `${base}.pro`, data: out.bytes }, ...out.media.map(m => ({ name: m.rel, data: m.data }))];
  return { bytes: window.KairoPptx.zip(files), ext: 'probundle' };
}

// ── Export: one dialog for every kind of file (owner, 15 Nov 2026) ─────────────────────────────
// The format, a name the operator can change, and the folder it goes in (Documents/Kairo/Exports
// unless another was picked; the last choice is remembered). Saved there by the server, never
// replacing a file of the same name without asking. A good export just closes the dialog.
const EXPORT_PREFS = 'kairo.export';
const exportPrefs = () => { try { return JSON.parse(localStorage.getItem(EXPORT_PREFS) || '{}') || {}; } catch { return {}; } };
const saveExportPrefs = (p) => { try { localStorage.setItem(EXPORT_PREFS, JSON.stringify(p)); } catch { /* not kept */ } };
const exportBaseName = (t) => String(t || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '');
const saveExportBytes = (dir, name, bytes, replace) => fetchWithTimeout(`${SERVER}/api/export/save?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(name)}${replace ? '&replace=true' : ''}`,
  { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes }, MEDIA_UPLOAD_TIMEOUT_MS);
async function openExportDialog(item) {
  const modal = document.getElementById('export-modal');
  if (!modal || !slidesFor(item).length) { window.kairoProblem?.('There are no slides to export.', 'export-empty'); return; }
  const $ = (id) => document.getElementById(id);
  const nameIn = $('ex-name'), dirEl = $('ex-dir'), extEl = $('ex-ext'), errEl = $('ex-error'), go = $('ex-go'), change = $('ex-change');
  const places = await fetchWithTimeout(`${SERVER}/api/export/places`).then(r => r.json()).catch(() => ({}));
  const prefs = exportPrefs();
  let format = ['pro', 'kairo'].includes(prefs.format) ? prefs.format : 'pptx';
  // A remembered folder from before Documents held one Kairo folder: its contents moved, so it is the new place now.
  let dir = prefs.dir && !/[\\/]Documents[\\/]Kairo Exports$/.test(prefs.dir) ? prefs.dir : (places.exports || '');
  nameIn.value = exportBaseName(item.title) || 'Kairo slides';
  const draw = () => {
    $('ex-format').querySelectorAll('.toggle-btn').forEach(b => b.classList.toggle('active', b.dataset.format === format));
    extEl.textContent = { pptx: '.pptx', pro: '.probundle', kairo: '.kairo' }[format];
    dirEl.textContent = dir || 'No folder chosen';
    dirEl.title = dir;
    errEl.hidden = true;
  };
  const dlg = window.__TAURI__?.dialog;
  change.hidden = !dlg?.open;
  const onFormat = (e) => { const b = e.target.closest('.toggle-btn'); if (b) { format = b.dataset.format; draw(); } };
  const onChange = async () => {
    let picked;
    try { picked = await dlg.open({ directory: true, multiple: false, title: 'Choose where exports go', defaultPath: dir || undefined, canCreateDirectories: true }); } catch (err) { debugLog('folder-dialog-failed', { msg: String((err && err.message) || err).slice(0, 200) }); return; }
    if (picked) { dir = Array.isArray(picked) ? picked[0] : picked; draw(); }
  };
  const fail = (msg) => { errEl.textContent = msg; errEl.hidden = false; go.disabled = false; go.textContent = 'Export'; };
  const save = (name, bytes, replace) => saveExportBytes(dir, name, bytes, replace);
  const onGo = async () => {
    const base = exportBaseName(nameIn.value);
    if (!base) { fail('Give the file a name.'); nameIn.focus(); return; }
    if (!dir) { fail('Choose a folder for the file.'); return; }
    go.disabled = true; go.textContent = 'Exporting…'; errEl.hidden = true;
    try {
      const file = await buildExportFile(item, format, base, places, (n, of) => { go.textContent = `Exporting ${n} of ${of}…`; });
      const name = `${base}.${file.ext}`;
      let r = await save(name, file.bytes, false);
      if (r.status === 409) {
        close();
        const replace = typeof confirmDialog === 'function' && await confirmDialog(`“${name}” is already in this folder. Replace it?`, { title: 'Replace file?', confirmLabel: 'Replace', cancelLabel: 'Cancel' });
        if (!replace) { openExportDialog(item); return; }
        r = await save(name, file.bytes, true);
      }
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.error) throw new Error(kairoErrorText(d, 'The file couldn’t be saved.'));
      saveExportPrefs({ format, dir });
      close();
    } catch (err) {
      console.warn('[Export] failed:', err);
      if (modal.classList.contains('hidden')) window.kairoProblem?.(`Couldn’t export: ${err && err.message ? err.message : err}`, 'export-failed');
      else fail(err && err.message ? err.message : String(err));
    }
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); else if (e.key === 'Enter' && e.target === nameIn) onGo(); };
  function close() {
    modal.classList.add('hidden');
    $('ex-format').removeEventListener('click', onFormat);
    change.removeEventListener('click', onChange);
    go.removeEventListener('click', onGo);
    $('ex-cancel').removeEventListener('click', close);
    modal.querySelector('.modal-overlay').removeEventListener('click', close);
    modal.removeEventListener('keydown', onKey);
  }
  $('ex-format').addEventListener('click', onFormat);
  change.addEventListener('click', onChange);
  go.addEventListener('click', onGo);
  $('ex-cancel').addEventListener('click', close);
  modal.querySelector('.modal-overlay').addEventListener('click', close);
  modal.addEventListener('keydown', onKey);
  go.disabled = false; go.textContent = 'Export';
  draw();
  modal.classList.remove('hidden');
  nameIn.focus();
  nameIn.select();
}

// A whole playlist: each item that can be exported becomes its own file in one folder. The desktop app asks which
// folder; the browser build has no folder picker, so the files go to the remembered one (Documents/Kairo/Exports
// to begin with). A name already in the folder is never replaced: the file gets a number after it.
async function exportPlaylist(playlist, format) {
  const items = window.KairoServiceLogic.exportableItems(playlist).filter(i => slidesFor(i).length);
  if (!items.length) { window.kairoProblem?.('There are no slides to export.', 'export-empty'); return; }
  const places = await fetchWithTimeout(`${SERVER}/api/export/places`).then(r => r.json()).catch(() => ({}));
  const prefs = exportPrefs();
  let dir = prefs.dir && !/[\\/]Documents[\\/]Kairo Exports$/.test(prefs.dir) ? prefs.dir : (places.exports || '');
  const dlg = window.__TAURI__?.dialog;
  if (dlg?.open) {
    let picked;
    try { picked = await dlg.open({ directory: true, multiple: false, title: 'Choose where the files go', defaultPath: dir || undefined, canCreateDirectories: true }); } catch (err) { debugLog('folder-dialog-failed', { msg: String((err && err.message) || err).slice(0, 200) }); return; }
    if (!picked) return;
    dir = Array.isArray(picked) ? picked[0] : picked;
  }
  if (!dir) { window.kairoProblem?.('Choose a folder for the files.', 'export-failed'); return; }
  let saved = 0;
  const failed = [];
  for (const { item, name } of window.KairoServiceLogic.exportNames(items, exportBaseName)) {
    try {
      const file = await buildExportFile(item, format, name, places);
      let r = await saveExportBytes(dir, `${name}.${file.ext}`, file.bytes, false);
      for (let n = 2; r.status === 409 && n < 100; n++) r = await saveExportBytes(dir, `${name} ${n}.${file.ext}`, file.bytes, false);
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.error) throw new Error(kairoErrorText(d, 'The file couldn’t be saved.'));
      saved++;
    } catch (err) {
      console.warn('[Export] failed:', err);
      failed.push(item.title || '(untitled)');
    }
  }
  saveExportPrefs({ format, dir });
  if (saved) window.kairoNotice?.({ text: `Exported ${saved} ${saved === 1 ? 'file' : 'files'} from “${playlist.name}” to ${dir}.` });
  if (failed.length) window.kairoProblem?.(`Couldn’t export: ${failed.join(', ')}.`, 'export-failed');
}

const canExportPptx = (item) => !!item && ['slides', 'song', 'scripture', 'image'].includes(item.type);

// The Actions menu in Quick edit's header: the design canvas, lines per slide and the theme, all for this item.
function openFullEditActions(anchor) {
  const item = activeItem();
  if (!item) return;
  const multi = item.type === 'song' || item.type === 'slides';
  const sections = [];
  sections.push([
    { label: 'Design', onClick: () => window.KairoItemStyleEditor?.open?.(item.id, 0) },
    ...(multi ? [{ label: `Lines per slide: ${linesPerSlideValue(item)}`, beside: () => openLinesPopover(anchor, item) }] : []),
    ...(multi ? [{ label: timerLabel(item), beside: () => openTimerPopover(anchor, item) }] : []),
    { label: 'Theme', theme: true, beside: () => openThemePopover(anchor, item) },
  ]);
  if (canExportPptx(item)) sections.push([{ label: 'Export…', onClick: () => openExportDialog(item) }]);
  const r = anchor.getBoundingClientRect();
  openContextMenu(r.right, r.bottom + 2, sections);
}
