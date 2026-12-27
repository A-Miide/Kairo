// KAIRO — a box imported from ProPresenter, as Kairo's own text box (docs/SLIDES_OUTPUT_FOUNDATIONS.md, rule 3).
//
// An imported slide used to keep each element as a `pp` layer, drawn by pp_render.js and nothing else: it couldn't be
// edited by double-click, and choosing a theme for the slide poured every box's words into the theme's one text box
// (church PC, 25 Nov 2026: "PRAYER 4", the prayer and "Ezk. 37:12" merged and centred). Here every element with words
// becomes a Kairo text box at the same place, with its words, font, size, colour, alignment, shadow and outline. An
// element's own shape (a filled or outlined box behind its words) stays a `pp` layer under it. The element as imported
// is kept on the text box (`imported`), for ProPresenter export.
(function () {
  'use strict';

  const hex = (c) => '#' + [0, 1, 2].map(i => Math.round(Math.max(0, Math.min(1, (c && c[i]) ?? 1)) * 255).toString(16).padStart(2, '0')).join('');
  const alpha = (c) => (c && c[3] != null ? c[3] : 1);

  function runsOf(t) {
    return (t && Array.isArray(t.paragraphs) ? t.paragraphs : []).map(p => (p.runs || []).filter(r => typeof r.t === 'string'));
  }

  // The words of an element, a paragraph a line. Empty lines before the first words and after the last are left out:
  // they only pushed the words out of their box ("Ezk. 37: 12" under three empty lines fell below the footer).
  function wordsOf(layer) {
    return runsOf(layer.text).map(rs => rs.map(r => r.t).join('')).join('\n').replace(/^\s*\n/, '').replace(/\s+$/, '');
  }

  // ProPresenter's shadow (angle in degrees, offset, radius) as Kairo's (x, y, blur).
  function shadowOf(s) {
    if (!s || !s.enable) return { enabled: false, color: '#000000', opacity: 70, blur: 4, x: 0, y: 1 };
    const a = (s.angle || 0) * Math.PI / 180, off = s.offset || 0;
    return { enabled: true, color: hex(s.color), opacity: Math.round((s.opacity ?? 1) * 100), blur: s.radius || 0, x: Math.round(Math.cos(a) * off), y: Math.round(-Math.sin(a) * off) };
  }

  const WEIGHTS = [[/thin|hairline/i, 100], [/extra.?light|ultra.?light/i, 200], [/light/i, 300], [/semi.?bold|demi.?bold/i, 600],
    [/extra.?bold|ultra.?bold/i, 800], [/black|heavy/i, 900], [/medium/i, 500], [/bold/i, 700]];
  function weightOf(ps, bold) {
    const face = (ps || '').split('-').slice(1).join('-');
    for (const [re, w] of WEIGHTS) if (re.test(face)) return w;
    return bold ? 700 : 400;
  }

  // An element's shape is seen: a fill or an outline, so it stays as a `pp` layer under the words.
  function shapeShows(layer) {
    return !!((layer.fill && layer.fill.enable) || (layer.stroke && layer.stroke.enable && layer.stroke.width > 0) || (layer.feather && layer.feather.enable && layer.fill && layer.fill.enable));
  }

  // One `pp` layer → the layers that replace it: [] unchanged when it has no words.
  function toKairo(layer, slideSize) {
    if (!layer || layer.type !== 'pp' || layer.binding !== 'custom') return null;
    const words = wordsOf(layer);
    if (!words.trim()) return null;
    const t = layer.text || {};
    const lead = runsOf(t).flat().find(r => r.t.trim()) || {};
    const base = t.font || {};
    const ps = lead.font || base.name || '';
    const scale = 1080 / ((slideSize && slideSize.h) || (layer.slideSize && layer.slideSize.h) || 1080);
    const para = t.paragraph || {};
    const text = {
      id: layer.id, type: 'text', name: layer.name || 'Text', visible: layer.visible !== false,
      binding: 'custom', customText: words,
      pos: { ...layer.pos }, rotation: layer.rotation || 0,
      font: {
        family: base.family || ps.split('-')[0] || 'system-ui', ps,
        size: Math.round((lead.size || base.size || 72) * scale),
        weight: weightOf(ps, lead.b || base.bold), italic: !!(lead.i || base.italic || /italic|oblique/i.test(ps)),
        lineHeight: para.lineMult && para.lineMult !== 1 ? para.lineMult : 1.15,
        letterSpacing: t.kerning || 0,
        transform: t.caps === 'all' ? 'uppercase' : t.caps === 'title' ? 'capitalize' : 'none',
      },
      color: hex(lead.color || t.fill), opacity: Math.round(alpha(lead.color || t.fill) * (layer.opacity ?? 1) * 100),
      align: ['left', 'right', 'center', 'justify'].includes(para.align) ? para.align : 'center',
      valign: t.valign === 'top' ? 'top' : t.valign === 'bottom' ? 'bottom' : 'middle',
      shadow: shadowOf(t.shadow),
      outline: { enabled: (t.strokeWidth || 0) > 0, color: hex(t.strokeColor), width: t.strokeWidth || 2 },
      imported: { from: 'propresenter', layer },
    };
    if (!shapeShows(layer)) return [text];
    const shape = { ...layer, id: layer.id + '-shape', name: (layer.name || 'Shape') + ' (shape)', binding: 'none', text: { ...t, paragraphs: [] } };
    return [shape, text];
  }

  // A slide's layers with every worded ProPresenter element as a Kairo text box. Unchanged layers are the same objects.
  function convertLayers(layers, slideSize) {
    if (!Array.isArray(layers)) return { layers, changed: false };
    let changed = false;
    const out = [];
    for (const l of layers) {
      const repl = toKairo(l, slideSize);
      if (repl) { out.push(...repl); changed = true; } else out.push(l);
    }
    return { layers: out, changed };
  }

  // An imported slide's main box: the one with the most words. Its words are the slide's words (quick edit, search,
  // following the speaker); the title and reference boxes keep their own.
  function mainBox(layers) {
    // The box marked as the slide's words stays them, whatever is typed in it (a short word would not be the longest).
    const marked = (layers || []).find(l => l.type === 'text' && l.imported && l.binding === 'custom' && l.main);
    if (marked) return marked;
    const boxes = (layers || []).filter(l => l.type === 'text' && l.imported && l.binding === 'custom' && String(l.customText || '').trim());
    return boxes.length ? boxes.reduce((a, l) => (String(l.customText).length > String(a.customText).length ? l : a)) : null;
  }

  // An imported slide saved from the full editor: its layers are replaced, and what the main box now says is the slide's
  // words again, so quick edit, search and following the speaker read what the output shows.
  function applyEditedLayers(block, next) {
    const prev = mainBox(block.layers);
    block.layers = next;
    const now = prev && next.find(l => l.id === prev.id && l.type === 'text');
    if (now) { now.main = true; block.text = String(now.customText || ''); }
    return block;
  }

  // Words for an imported slide that came with none: its largest empty box, one without a fill or an outline first, as a text
  // box in the font it was given there. null when the slide has no box for words.
  const emptyBoxes = (layers) => (layers || []).filter(l => l.type === 'pp' && l.text && l.pos && !wordsOf(l).trim());
  function wordsInEmptyBox(layers, words, slideSize) {
    const area = (l) => (shapeShows(l) ? 0 : 1e9) + l.pos.w * l.pos.h, boxes = emptyBoxes(layers);
    if (!boxes.length || !String(words || '').trim()) return null;
    const box = boxes.reduce((a, l) => (area(l) > area(a) ? l : a));
    const made = toKairo({ ...box, binding: 'custom', text: { ...box.text, paragraphs: [{ runs: [{ t: words }] }] } }, slideSize);
    return layers.flatMap(l => (l === box ? made.map(m => (m.type === 'text' ? { ...m, main: true } : m)) : l));
  }

  // A slide edited in the full editor before its main box was tied to the slide's words: no box says what the slide's
  // words do, so one was changed there. The largest box is the words, and what it says is the slide's words again.
  function reconcileText(b) {
    if (b.gen || !Array.isArray(b.layers) || typeof b.text !== 'string' || !b.text.trim()) return false;
    const boxes = b.layers.filter(l => l.type === 'text' && l.imported && l.binding === 'custom');
    if (!boxes.length || boxes.some(l => l.main || String(l.customText || '').trim() === b.text.trim())) return false;
    const area = (l) => ((l.pos && l.pos.w) || 0) * ((l.pos && l.pos.h) || 0);
    const words = boxes.reduce((a, l) => (area(l) > area(a) ? l : a));
    words.main = true;
    b.text = String(words.customText || '');
    return true;
  }

  // A 'slides' item's imported slides, converted in place; true when anything changed.
  function convertItem(item) {
    if (!item || item.type !== 'slides' || !Array.isArray(item.blocks)) return false;
    let changed = false;
    for (const b of item.blocks) {
      if (!Array.isArray(b.layers)) continue;
      const r = convertLayers(b.layers, b.canvasSize);
      if (r.changed) {
        b.layers = r.layers;
        const main = mainBox(b.layers);
        if (main) b.text = main.customText;
        changed = true;
      } else if (reconcileText(b)) changed = true;
    }
    return changed;
  }

  window.KairoPPBoxes = { toKairo, convertLayers, convertItem, mainBox, emptyBoxes, wordsInEmptyBox, wordsOf, applyEditedLayers };
})();
