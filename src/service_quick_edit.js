'use strict';

// ── Quick edit ────────────────────────────────────────────────────────────────
// The one place to edit words for every item type: all of an item's words as one
// page, with its slides beside them. Layout/position styling lives in Full-scale
// edit (the Theme-Studio-style canvas) instead.
function renderFullEdit() {
  const item = activeItem();
  if (!item) return;
  renderFullEditHeader();
  renderFlowView(item);
}

// ── A song's words as text ──
// For the library's song form: a blank line starts a new slide, and a line like [Chorus], or Chorus x2 on its own, starts a part.
const GROUP_LINE = /^\s*\[([^\]\n]{1,40})\]\s*$/;
function itemToText(item) {
  const out = [];
  if (item.type === 'song') {
    (item.blocks || []).forEach((b, bi) => {
      const lines = (b.lines || []).map(l => String(l ?? '').trim());
      if (!lines.some(Boolean) && !b.label) return;
      if (out.length) out.push('');
      const realLabel = b.label && b.label.trim().toLowerCase() !== String(item.title || '').trim().toLowerCase();
      if (realLabel || bi > 0) out.push(`[${(b.label || `Part ${bi + 1}`).trim()}]`);
      const brk = new Set(b.breaks || []);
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
      const g = l.match(GROUP_LINE), part = g ? g[1].trim() : window.KairoSectionCues.partName(l);
      if (part) { start(part); return; }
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
function renderFullEditHeader() {
  const item = activeItem();
  const titleEl = document.getElementById('svc-fs-title');
  if (titleEl) { titleEl.textContent = item?.title || ''; titleEl.title = item?.title || ''; }
  const add = document.getElementById('svc-new-slide'), KS = window.KairoShortcuts;
  if (add) {
    add.hidden = !(item?.type === 'song' || item?.type === 'slides');
    add.title = KS.platformText('Start a new slide after this one (⌘Enter)', KS.isMac());
    add.onmousedown = (e) => e.preventDefault();   // the caret stays in the words, which say where the slide goes
    add.onclick = () => newSlideHere(item);
  }
  const join = document.getElementById('svc-join-lines');
  if (join) {
    join.hidden = !hasBrokenLines(item);
    join.onclick = () => joinBrokenLines(item);
  }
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
      host.classList.remove('is-alpha');   // the checkers that mean "no background" in Kairo aren't part of the slide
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
// The texts of a slide that stay real text in an export: not faint, and big or a sentence. A slide with neither
// keeps its biggest text. A numeral at 7%, a footer, a label or a scripture pill's words are decoration and are
// drawn into the picture instead, so they look as they do in Kairo.
const MAIN_WORDS_MIN_PX = 60, SENTENCE_MIN_PX = 36, SENTENCE_MIN_WORDS = 4;
function mainWords(items) {
  const size = (it) => Number(it.font?.size || 0);
  const strong = items.filter((it) => it.kind === 'text' && it.layerId != null && (it.fill?.kind === 'solid' && it.fill.color ? it.fill.color.a : 1) >= 0.6);
  const main = strong.filter((it) => size(it) >= MAIN_WORDS_MIN_PX
    || (size(it) >= SENTENCE_MIN_PX && it.text.trim().split(/\s+/).length >= SENTENCE_MIN_WORDS));
  if (main.length || !strong.length) return main;
  return [strong.reduce((a, b) => (size(b) > size(a) ? b : a))];
}
async function buildExportFile(item, format, base, places, onProgress) {
  if (format === 'kairo') return kairoDeckFile(item);
  const all = slidesFor(item);
  if (!all.length) throw new Error('There are no slides to export.');
  const images = {}, slides = [];
  for (let i = 0; i < all.length; i++) {
    const key = `slide:${i}`;
    if (onProgress) onProgress(i + 1, all.length);
    // Real, editable text for the main words only; the rest is part of the picture.
    const words = all[i].image ? [] : mainWords(slideForExport(item, all[i], i, { keepTextAlpha: true }).items);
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
