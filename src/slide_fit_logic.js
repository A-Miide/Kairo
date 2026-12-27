// KAIRO — is this slide built so that every screen can show it? Works out, without drawing it, where its parts run into each other
// and what each screen does to it (its text area, its shape, words only), and says in plain words where that goes wrong. Words that
// are only too long for their box are the card's own "Text doesn't fit" tag (service_init.js clipCheck), not this. The slide cards show it as an attention icon
// (service_stack.js). The sizes follow screens_logic.js styleLook and layer_geometry.js flowTexts; widths come from `measure`.
(function (root) {
  'use strict';
  const S = typeof module !== 'undefined' && module.exports ? require('./screens_logic.js') : root.KairoScreens;
  const READABLE = 38;   // of 1080: below about a thirtieth of the screen's height, the back rows can't read it
  const TIMER = /^(timer|clock)/;

  // How tall `text` is at `size` in `width`, wrapped at words as a browser does. `wordWidth(word, font)` is for a 100 px font.
  function heightOf(text, font, size, width, wordWidth) {
    const k = size / 100, space = wordWidth(' ', font) * k;
    let lines = 0, widest = 0;
    String(text).split('\n').forEach((line) => {
      let x = 0; lines++;
      line.split(/\s+/).filter(Boolean).forEach((word) => {
        const w = wordWidth(word, font) * k + (font.letterSpacing || 0) * word.length;
        if (x && x + space + w > width) { lines++; x = w; } else x += (x ? space : 0) + w;
        widest = Math.max(widest, x);
      });
    });
    return { h: lines * size * (font.lineHeight || 1.2), w: widest };
  }
  // How much the rows are made smaller together to fit the room: 1 when they fit as they are.
  function shrinkTo(rows, room, wordWidth) {
    let k = 1;
    for (let i = 0; i < 60; i++, k *= 0.95) {
      const made = rows.map(r => heightOf(r.text, r.font, r.font.size * k, room.w, wordWidth));
      const gaps = rows.slice(1).reduce((sum, r, n) => sum + Math.max(r.font.size, rows[n].font.size) * k * 0.35, 0);
      if (made.reduce((sum, m) => sum + m.h, 0) + gaps <= room.h && made.every(m => m.w <= room.w + 1)) break;
    }
    return k;
  }

  // Where a text box's words are drawn, as the output lays them: in the middle of the box unless it says otherwise.
  function drawnAt(r, size, wordWidth) {
    const d = heightOf(r.text, r.font, size, r.pos.w, wordWidth), boxH = r.pos.h || d.h;
    const x = r.pos.x + (r.align === 'left' ? 0 : r.align === 'right' ? r.pos.w - d.w : (r.pos.w - d.w) / 2);
    const y = r.pos.y + (r.valign === 'top' ? 0 : r.valign === 'bottom' ? boxH - d.h : (boxH - d.h) / 2);
    return { x, y, w: d.w, h: d.h };
  }
  // Whether two drawn things run into each other by more than a sliver: `by` is the share of the smaller one's height.
  const collide = (a, b, by) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 8 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > Math.min(a.h, b.h) * by;

  // Boxes that overlap are moved apart by the app (layer_geometry.js clearTexts): this follows it, and is true only when that isn't
  // enough: words still run together, or a box's words end at under two thirds of their size.
  function runTogether(rows, wordWidth, W, H) {
    const all = rows.map((r) => {
      const size = r.font.size * (r.bound ? shrinkTo([r], { w: r.pos.w, h: r.pos.h || H }, wordWidth) : 1);
      return { r, size, at: drawnAt(r, size, wordWidth) };
    });
    if (!all.some((a, i) => all.slice(i + 1).some(b => collide(a.at, b.at, 0.2)))) return false;
    const area = (x) => x.at.w * x.at.h;
    return all.filter(x => !x.r.bound).sort((a, b) => area(b) - area(a)).some((x) => {
      const room = root.textRoom(x.r.pos, x.at, all.filter(o => o !== x).map(o => o.at), { x: 0, y: 0, w: W, h: H });
      if (!room) return false;
      const k = shrinkTo([{ text: x.r.text, font: Object.assign({}, x.r.font, { size: x.size }) }], room, wordWidth);
      x.at = drawnAt(Object.assign({}, x.r, { pos: room }), x.size * k, wordWidth);
      return k < 0.66;
    }) || all.some((a, i) => all.slice(i + 1).some(b => collide(a.at, b.at, 0.2)));
  }

  // Whether a slide's short version comes out too small to read in a screen's text area.
  function tooLong(text, sc, wordWidth, W, H) {
    const made = S.wordsOnly({ look: null, style: { __short: text } }, null, sc.words, W, H), row = S.styleLook(made.look, sc.words, W, H, true, false, {}).layers[0];
    const box = row.pos || { w: W * 0.84, h: H * 0.72 };
    return row.font.size * shrinkTo([{ text, font: row.font }], { w: box.w, h: box.h }, wordWidth) < READABLE;
  }

  // `slide`: { look, style, content: { verseText, referenceText, translatedText } }. `screens`: [{ name, words, textOnly, cover, w, h }].
  // Returns [{ screen, why }]: `screen` is null for what is wrong with the slide itself, on any screen.
  function check(slide, screens, wordWidth, W = 1920, H = 1080) {
    const style = slide.style || {}, c = slide.content || {}, out = [];
    const said = { verse: c.verseText, reference: c.referenceText, verse_translated: c.translatedText };
    const textOf = (l) => (l.binding in said ? said[l.binding] : l.customText) || '';
    const wordsOf = (look) => ((look && look.layers) || []).filter(l => l && l.type === 'text' && l.visible !== false && !(style[l.id] && style[l.id].visible === false) && !TIMER.test(l.binding || '') && String(textOf(l)).trim())
      .map(l => ({ id: l.id, text: String(textOf(l)), bound: l.binding in said, faint: l.opacity != null && l.opacity < 30, set: !!l.decor || !!(Number(l.rotation) || 0), align: l.align, valign: l.valign, follows: l.follows, font: Object.assign({ size: 48 }, l.font, !l.ownIn && style[l.id] && style[l.id].font), pos: (!l.ownIn && style[l.id] && style[l.id].pos) || l.pos, flow: l.flow }));
    // Small pictures only: one that fills the slide is its background.
    const pictures = ((slide.look && slide.look.layers) || []).filter(l => l && l.visible !== false && (l.opacity == null || l.opacity > (l.type === 'pp' ? 0.3 : 30)) && l.pos && !(l.pos.w >= W * 0.95 && l.pos.h >= H * 0.95) && (l.type === 'image' || (l.type === 'pp' && l.fill && l.fill.enable && l.fill.media)));
    const longest = (rows) => rows.reduce((a, b) => (b.text.length > a.text.length ? b : a));
    const picture = !!slide.image || ((slide.look && slide.look.layers) || []).some(l => l && l.visible !== false && (l.type === 'image' || l.type === 'pp'));
    const asMade = wordsOf(slide.look);
    const solid = asMade.filter(r => r.pos && !r.faint && !r.set && !r.follows);   // `set`: at an angle or cropped, so it lies over the others on purpose
    if (runTogether(solid, wordWidth, W, H)) out.push({ screen: null, why: 'Text boxes overlap, so some words are made much smaller or run into each other. Give each box its own space' });
    screens.forEach((sc) => {
      const tell = (why) => out.push({ screen: sc.name, why });
      if (sc.short && style.__short) { if (tooLong(style.__short, sc, wordWidth, W, H)) tell('its short version is too long to read there'); return; }
      if (!asMade.length) { if (sc.textOnly && picture) tell('shows words only, so this picture won’t appear'); return; }
      const styled = S.styleLook(slide.look, sc.words, W, H, true, false, style), rows = wordsOf(styled);
      if (!rows.length) return;
      const main = longest(rows), flows = rows.filter(r => r.flow !== undefined), made = (asMade.find(r => r.id === main.id) || main).font.size;
      const box = main.pos || { x: W * 0.08, y: H * 0.14, w: W * 0.84, h: H * 0.72 };
      // Typed words keep their size until they would run off the slide; a verse keeps to its box.
      const room = { w: box.w, h: flows.length || main.bound ? box.h || H - box.y : Math.max(box.h || 0, H) };
      const k = shrinkTo(flows.length ? flows.sort((a, b) => a.flow - b.flow) : [main], room, wordWidth), size = main.font.size * k;
      const area = sc.words && (sc.words.box || sc.words.place);
      if (area && size < READABLE && size < made * 0.95) { tell('the design is squeezed into its text area, too small to read'); return; }
      // The words went to the text area; a small picture stayed where the slide has it.
      if (area && pictures.length) {
        const block = flows.length ? blockOf(flows, k, wordWidth) : drawnAt(main, size, wordWidth);
        const placed = ((styled.layers) || []).filter(l => l && pictures.some(p => p.id === l.id && p.pos === l.pos));
        if (placed.some(l => collide(block, l.pos, 0.15))) { tell('a picture on the slide runs into the words in its text area'); return; }
      }
      if (!sc.cover || !(sc.w > 0 && sc.h > 0)) return;
      // Filling a screen of another shape crops the slide: are the words still inside?
      const shape = (sc.w / sc.h) / (W / H), seen = { w: W * Math.min(1, shape), h: H * Math.min(1, 1 / shape) };
      const cut = rows.some((r) => {
        if (!r.pos) return false;
        const d = heightOf(r.text, r.font, r.font.size * k, r.pos.w, wordWidth), midX = r.pos.x + r.pos.w / 2, midY = r.pos.y + (r.pos.h || d.h) / 2;
        return Math.abs(midX - W / 2) + d.w / 2 > seen.w / 2 + 8 || Math.abs(midY - H / 2) + d.h / 2 > seen.h / 2 + 8;
      });
      if (cut) tell('its shape cuts off some of the words');
    });
    return out;
  }
  // A slide's boxes as one block in a text area (layer_geometry.js flowTexts): in the middle of it, top to bottom.
  function blockOf(flows, k, wordWidth) {
    const made = flows.map(r => heightOf(r.text, r.font, r.font.size * k, r.pos.w, wordWidth)), p = flows[0].pos;
    const h = made.reduce((sum, m) => sum + m.h, 0), w = Math.max(...made.map(m => m.w)), align = flows[0].align;
    return { x: p.x + (align === 'left' ? 0 : align === 'right' ? p.w - w : (p.w - w) / 2), y: p.y + (p.h - h) / 2, w, h };
  }
  // The words of a slide that is too full, as pieces that each fit (`fits(words)` says so). Each takes as much as it can and
  // ends at a line or a sentence when there is one in its second half, else between two words. A song ends at a line if any fits.
  function splitToFit(words, fits, song) {
    const pieces = [];
    let rest = String(words || '').trim();
    while (rest && pieces.length < 40 && !fits(rest)) {
      const ends = [...rest.matchAll(/\s+/g)].map(m => m.index);
      let lo = 0, hi = ends.length - 1;   // the last end that fits; the first when none does
      while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (fits(rest.slice(0, ends[mid]))) lo = mid; else hi = mid - 1; }
      if (!ends.length) break;
      const half = ends.slice(0, lo + 1).filter(e => e >= ends[lo] / 2).reverse(), lines = song ? ends.slice(0, lo + 1).reverse() : half;
      const at = lines.find(e => /^[^\S\n]*\n/.test(rest.slice(e))) ?? half.find(e => /[.!?;:]["'”’)]*$/.test(rest.slice(0, e))) ?? ends[lo];
      pieces.push(rest.slice(0, at));
      rest = rest.slice(at).trim();
    }
    if (rest) pieces.push(rest);
    return pieces;
  }
  // A slide's words with the line breaks taken out of the middle of its sentences, so they fill their box as they change. Decks from
  // other programs keep the breaks of the box they were typed in ("…and cause you" / "to come up out of your graves"). A line that
  // starts with a capital, a number or a bullet stays its own, and so do a few big words set out by hand or in small letters.
  function flowing(words) {
    const text = String(words || ''), count = (t) => t.split(/\s+/).filter(Boolean).length;
    if (count(text) < 8 || /^\s*["'“‘(]?\p{Ll}/u.test(text)) return text;
    const runsOn = (a, b) => count(a) > 2 && !/[.!?:…]["'”’)]*\s*$/.test(a) && /^\s*["'“‘(]?\p{Ll}/u.test(b);
    return text.split('\n').reduce((lines, line) => {
      const last = lines.length - 1;
      if (last >= 0 && runsOn(lines[last], line)) lines[last] = `${lines[last].trimEnd()} ${line.trimStart()}`; else lines.push(line);
      return lines;
    }, []).join('\n');
  }
  const api = { check, splitToFit, flowing, heightOf, shrinkTo, READABLE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.KairoSlideFit = api;
})(typeof window !== 'undefined' ? window : globalThis);
