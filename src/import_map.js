// KAIRO — the import step's preview of its slides, and "What goes where": which of the text's lines goes to which text layer of
// the chosen theme.
//
// What goes where is shown when the theme has a text layer besides its words and reference (a heading, a date, a title of the church's own). Each
// row is one of those layers by its name in Theme Studio, with what fills it; the same choice fills every slide. A line that
// starts with a layer's name ("Date: Friday 7 PM") goes to that layer. The choice is kept for the theme's next import.
// A filled slide is an ordinary designed slide (block.layers, and block.themed for its look in this theme), so the editor, Quick
// edit and every output treat it as they do an imported one. A theme with a Number layer fills itself (numbered_slide.js).
(function (root) {
  'use strict';
  const FILLS = new Set(['verse', 'reference', 'heading', 'custom']);
  const token = (s) => /\{\w+\}/.test(s || '');
  const said = (s) => String(s || '').trim();

  // The theme's text layers that take words from the text, top to bottom. `main`: the one for the slide's words.
  function rowsOf(look) {
    const layers = ((look && look.layers) || []).filter(l => l.type === 'text' && l.visible !== false && !l.decor);
    if (layers.some(l => /^(?:number|timer|mon-|svc-)/.test(l.binding || ''))) return [];   // it fills itself, or is for a countdown or a monitor
    const rows = layers.filter(l => FILLS.has(l.binding || 'custom') && !token(l.customText));
    if (rows.length < 2 || !rows.some(l => l.binding !== 'verse' && l.binding !== 'reference')) return [];
    const area = (l) => ((l.pos && l.pos.w) || 0) * ((l.pos && l.pos.h) || 0);
    const main = rows.find(l => l.binding === 'verse') || rows.reduce((a, l) => (area(l) > area(a) ? l : a));
    const top = (l) => (l.pos && l.pos.y) || 0;
    return [...rows].sort((a, b) => top(a) - top(b)).map(l => ({ id: l.id, name: said(l.name) || 'Text', main: l === main, own: (l.binding || 'custom') === 'custom' ? said(l.customText) : '' }));
  }

  // The words of a line that starts with the layer's name, or null.
  function namedWords(line, name) {
    const at = line.indexOf(':');
    return at > 0 && said(line.slice(0, at)).toLowerCase() === name.toLowerCase() && said(line.slice(at + 1)) ? said(line.slice(at + 1)) : null;
  }
  const linesOf = (slide) => (slide.lines || []).map(said).filter(Boolean);
  const isNamed = (row, slides) => slides.some(s => linesOf(s).some(l => namedWords(l, row.name) !== null));

  // What fills each layer until the operator says otherwise: lines that carry its name, else the first lines above the words and
  // the last one below them, as far as the slides have lines for it.
  function guess(rows, slides) {
    const map = {}, counts = slides.map(s => linesOf(s).length).sort((a, b) => a - b), at = rows.findIndex(r => r.main);
    let spare = (counts[Math.floor(counts.length / 2)] || 0) - 1;
    const free = (list, words) => list.forEach((r) => { map[r.id] = { from: spare > 0 && words.length ? (spare--, words.shift()) : r.own ? 'own' : 'none' }; });
    const open = rows.filter((r) => {
      if (r.main) map[r.id] = { from: 'rest' }; else if (isNamed(r, slides)) map[r.id] = { from: 'named' };
      return !map[r.id];
    });
    free(open.filter(r => rows.indexOf(r) < at), ['first', 'second']);
    free(open.filter(r => rows.indexOf(r) > at), ['last']);
    return map;
  }

  // One slide's words for each layer, by layer id. No line is used twice, and one no layer takes is never dropped unseen: `left`.
  function wordsFor(slide, rows, map) {
    const from = (r) => (map[r.id] || {}).from, out = {}, named = {};
    const lines = linesOf(slide).filter((line) => {
      const row = rows.find(r => from(r) === 'named' && namedWords(line, r.name) !== null);
      if (row) (named[row.id] = named[row.id] || []).push(namedWords(line, row.name));
      return !row;
    });
    const used = new Set(), take = (i) => { if (i < 0 || i >= lines.length || used.has(i)) return ''; used.add(i); return lines[i]; };
    const one = { first: () => take(0), second: () => take(1), last: () => take(lines.length - 1) };
    for (const [how, get] of Object.entries(one)) {
      const takers = rows.filter(r => from(r) === how), words = takers.length ? get() : '';
      takers.forEach((r) => { out[r.id] = words; });
    }
    const rest = lines.filter((_, i) => !used.has(i)).join('\n');
    rows.forEach((r) => {
      const how = from(r);
      if (how === 'rest') out[r.id] = rest;
      else if (how === 'named') out[r.id] = (named[r.id] || []).join('\n');
      else if (how === 'part') out[r.id] = /^slide \d+$/i.test(slide.label || '') ? '' : said(slide.label).replace(/ · \d+$/, '');
      else if (how === 'same') out[r.id] = said(map[r.id].text);
      else if (how === 'own') out[r.id] = r.own;
      else if (!(r.id in out)) out[r.id] = '';
    });
    return { words: out, left: rows.some(r => from(r) === 'rest') ? '' : rest };
  }

  // The slide in the theme, each layer with its words.
  function fillSlide(slide, look, rows, map) {
    const { words } = wordsFor(slide, rows, map), rest = rows.find(r => (map[r.id] || {}).from === 'rest');
    const copy = JSON.parse(JSON.stringify(look.layers)).map((l) => (l.id in words
      ? { ...l, binding: 'custom', boundByName: undefined, imported: true, customText: words[l.id], ...(rest && rest.id === l.id && { main: true }) } : l));
    const main = rest || rows.filter(r => words[r.id]).sort((a, b) => words[b.id].length - words[a.id].length)[0];
    return {
      label: slide.label, text: main ? words[main.id] : '', canvasSize: look.canvasSize || { w: 1920, h: 1080 },
      // Its own boxes and background; the theme's other shapes come with the theme, so another theme brings its own.
      layers: copy.filter(l => l.type === 'background' || l.type === 'text'),
      themed: { id: look.id, layers: copy },
    };
  }

  const logic = { rowsOf, guess, wordsFor, fillSlide, isNamed };
  if (typeof module !== 'undefined' && module.exports) { module.exports = logic; return; }

  // ── The import step ──
  const KEPT = 'kairo-import-map';
  const kept = () => { try { return JSON.parse(localStorage.getItem(KEPT)) || {}; } catch { return {}; } };
  const $ = (id) => document.getElementById(id);
  const { el } = root.KairoUI;
  let step = null;   // { blocks, count, maps, look, rows, map, shown }: the import being set up; `count()` is its lines per slide

  // The import's words as the structure chosen cuts them, pictures left out.
  function wordsOf(blocks, n) {
    if (!n) return blocks.filter(b => !b.image).map(b => ({ label: b.label, lines: b.lines || [] }));
    return slidesFor({ title: '', ...importedInLines(blocks, n) }).map(s => ({ label: s.label, lines: s.lines }));
  }

  // The step opened (`blocks` null: not an import; `maps`: its words can be matched to layers), or its theme or structure changed.
  function open(blocks, count, maps) { step = blocks && blocks.length ? { blocks, count, maps: maps && blocks.some(b => !b.image) } : null; themed(); }
  function themed() {
    const look = step && step.maps && looks.find(l => l.id === $('ac-theme').value), rows = look ? rowsOf(look) : [];
    if (step) Object.assign(step, { look, rows, map: null, shown: 0 });
    if (rows.length) setAcStructureMode('paragraph');   // a layer takes lines of a whole slide, not of two
    redraw();
  }
  function redraw() {
    $('add-confirm-modal').querySelector('.modal-content').classList.toggle('previewing', !!step);
    $('ac-map').classList.toggle('hidden', !(step && step.rows.length));
    if (!step) return;
    if (step.rows.length) {
      const slides = wordsOf(step.blocks, step.count());
      if (!step.map) {
        step.map = guess(step.rows, slides);
        const was = kept()[step.look.id] || {};
        step.rows.forEach((r) => { if (was[r.id] && (was[r.id].from !== 'named' || isNamed(r, slides)) && step.map[r.id].from !== 'named') step.map[r.id] = { ...was[r.id] }; });
      }
      $('ac-map-rows').replaceChildren(...step.rows.map(r => rowEl(r, slides)));
    }
    preview();
  }

  function rowEl(r, slides) {
    const mine = step.map[r.id], row = el('div', 'ac-map-row'), pick = el('select', 'setting-input');
    const options = [isNamed(r, slides) && ['named', `Lines that start “${r.name}:”`], ['first', 'First line'], ['second', 'Second line'], ['last', 'Last line'], ['rest', 'Everything else'],
      ['part', 'Part name (Chorus, Verse 2)'], ['same', 'Same words on every slide'], r.own && ['own', `“${r.own.replace(/\s+/g, ' ').slice(0, 28)}”`], ['none', 'Leave empty']].filter(Boolean);
    pick.append(...options.map(([value, text]) => new Option(text, value, false, value === mine.from)));
    pick.setAttribute('aria-label', r.name);
    pick.addEventListener('change', () => { step.map[r.id] = { from: pick.value }; redraw(); if (pick.value === 'same') $('ac-map-rows').querySelector(`[data-layer="${CSS.escape(r.id)}"]`)?.focus(); });
    const name = el('span', 'ac-map-name', r.name);
    name.title = r.name;
    row.append(name, pick);
    if (mine.from === 'same') {
      const words = el('input', 'setting-input ac-map-same');
      words.type = 'text'; words.value = mine.text || ''; words.placeholder = 'Words for every slide'; words.dataset.layer = r.id;
      words.setAttribute('aria-label', `${r.name}: words for every slide`);
      words.addEventListener('input', () => { mine.text = words.value; preview(); });
      row.append(words);
    }
    return row;
  }

  // The slides as Add will make them.
  function preview() {
    const n = step.count(), item = { title: '', themeId: $('ac-theme').value || null, ...importedAs(step.blocks, n) }, slides = slidesFor(item);
    const strip = $('ac-preview-thumbs'), at = strip.scrollTop, pics = [];
    const big = el('div', 'ac-preview-pic');
    const show = (i) => {
      step.shown = Math.max(0, Math.min(i, slides.length - 1));
      strip.querySelectorAll('.ac-preview-thumb').forEach((b, k) => b.classList.toggle('on', k === step.shown));
      big.removeAttribute('style');
      if (slides.length) { paintSlideThumb(big, item, slides[step.shown], step.shown); markClipped(big); }
    };
    $('ac-preview-slide').replaceChildren(big);
    strip.replaceChildren(...slides.map((s, i) => {
      const b = el('button', 'ac-preview-thumb'), pic = el('div', 'ac-preview-pic');
      b.type = 'button'; b.setAttribute('aria-label', `Slide ${i + 1}`);
      b.append(pic);
      b.addEventListener('click', () => show(i));
      pics.push(pic);
      return b;
    }));
    strip.scrollTop = at;
    // Once the step is on screen and has a size.
    requestAnimationFrame(() => {
      if (!big.isConnected) return;
      show(step ? step.shown : 0);
      paintNearView(strip, pics, (pic) => { const i = pics.indexOf(pic); paintSlideThumb(pic, item, slides[i], i); });
    });
    const lost = step.rows.length ? wordsOf(step.blocks, n).filter(s => wordsFor(s, step.rows, step.map).left).length : 0;
    const more = pendingExtraBlockItems.length, count = `${slides.length} ${slides.length === 1 ? 'slide' : 'slides'}`;
    $('ac-preview-note').textContent = lost ? `${lost === 1 ? 'One slide has' : `${lost} slides have`} lines that go nowhere. Set a layer to “Everything else” to keep them.`
      : more ? `${count} in the first of ${more + 1} presentations.` : `${count}.`;
  }

  // Imported blocks as slides with their layers filled, or null when there is nothing to match.
  function filled(blocks, n) {
    if (!step || !step.rows.length || blocks.some(b => b.layers)) return null;
    const fill = (s) => fillSlide(s, step.look, step.rows, step.map), picture = (b) => ({ label: b.label, image: b.image });
    // Cut by lines, the words run on over the original slides, so the pictures between them come after.
    return { type: 'slides', blocks: n ? [...wordsOf(blocks, n).map(fill), ...blocks.filter(b => b.image).map(picture)] : blocks.map(b => (b.image ? picture(b) : fill(wordsOf([b], 0)[0]))) };
  }
  // Added: the theme's next import starts from these choices.
  function keep() {
    if (!step || !step.rows.length) return;
    try { localStorage.setItem(KEPT, JSON.stringify({ ...kept(), [step.look.id]: step.map })); } catch (e) { kairoLogFailure('import-map-keep')(e); }
  }

  $('ac-delim-input').addEventListener('input', redraw);
  root.KairoImportMap = { open, themed, redraw, filled, keep };
})(typeof window !== 'undefined' ? window : globalThis);
