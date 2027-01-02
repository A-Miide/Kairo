// KAIRO — slides with a number, a heading and words, each in a place of its own in the theme.
//
// Made for points pasted from notes ("1. Grace comes first" and what is said about it). The theme's Number and Heading layers
// (binding 'number' and 'heading') take theirs from the slide's own text, and its Words layer (binding 'verse') what is left. A
// Bible verse fills them by itself: its verse number, its book and chapter, its words. Nothing is made up: a slide with no
// number shows none, and what stood beside it takes the room.
//
// prepare() turns such a theme into ordinary layers for one slide, before anything is drawn: the output (display.html), the
// previews (service_look_paint.js), the editor (theme_studio_stage.js) and the exports all draw what it answers.
(function (root) {
  'use strict';
  const W = 1920, H = 1080;
  const SAMPLE = '1.\nGrace comes first\nWe love because he first loved us.';

  // ── Reading a slide ──
  const NUMBERED = /^\s*(\d{1,3})(?:[.)]?[^\S\n]*(?:\n|$)|[.)][^\S\n]+(?=\S))/;
  const VERSE = /^((?:[1-3]\s)?\p{L}[\p{L}\p{M} .'’-]*?)\s+(\d{1,3}):(\d{1,3})(\s*[-–,]\s*\d[\d:,–\s-]*)?(?:\s*\([^)]*\))?$/u;
  const HEADING_MAX = 70;

  // { number, heading, words, head }: `head` is what stands before the words, as it was typed, so head + words is the slide.
  function partsOf(text, reference = '', { song = false } = {}) {
    const all = String(text || '').replace(/\r\n?/g, '\n'), plain = { number: '', heading: '', words: all.trim(), head: '' };
    if (!all.trim()) return plain;
    const found = NUMBERED.exec(all), rest = found ? all.slice(found[0].length) : all;
    // Several points on one slide are a list, not one numbered point.
    const list = found && rest.split('\n').some(l => /^\s*\d{1,3}[.)]\s+\S/.test(l));
    // Lyrics have no headings to find; a pasted point can be in a song, which is how Kairo keeps text cut every few lines.
    if (song && !found) return plain;
    if (!found) {
      const said = VERSE.exec(String(reference || '').trim());
      if (said) {
        const chapter = `${said[1] === 'Psalms' ? 'Psalm' : said[1]} ${said[2]}`;
        // Several verses on one slide have no one number: the heading says which they are.
        return { number: said[4] ? '' : said[3], heading: said[4] ? `${chapter}:${said[3]}${said[4].replace(/\s+/g, '')}` : chapter, words: all.replace(/\s+/g, ' ').trim(), head: '' };
      }
    }
    if (list) return plain;
    const number = found ? found[1] : '', lines = /^(\s*)(\S[^\n]*)\n([\s\S]*\S)\s*$/.exec(rest);
    if (lines) {
      const [, lead, first, after] = lines, words = after.trim(), line = first.trim();
      const apart = /^\s*\n/.test(after);
      const heads = line.length <= HEADING_MAX && (number || apart || (!/[.,;]$/.test(line) && words.length >= line.length * 1.5));
      if (heads) return { number, heading: line, words, head: all.slice(0, all.length - rest.length) + lead + first + '\n' + (apart ? '\n' : '') };
    }
    return number ? { number, heading: '', words: rest.trim(), head: all.slice(0, all.length - rest.length) } : plain;
  }
  // The slide's text with one of its parts changed.
  function withPart(text, part, value) {
    const p = partsOf(text), said = String(value || '').trim();
    if (part === 'words') return p.head + said;
    const next = { ...p, [part]: said.replace(/\s+/g, ' ') };
    const top = [next.number ? (/\D/.test(next.number) ? next.number : next.number + '.') : '', next.heading].filter(Boolean).join('\n');
    return top + (top ? (next.heading && !next.number ? '\n\n' : '\n') : '') + next.words;
  }
  // What one more slide with the rest of the words starts with: the same number and heading.
  function headFor(parts) {
    if (!parts.head || parts.number) return parts.head;
    return parts.heading + '\n\n';
  }

  const isPart = (l) => !!l && l.type === 'text' && (l.binding === 'number' || l.binding === 'heading');
  const used = (look) => !!look && (look.layers || []).some(l => isPart(l) && l.visible !== false);

  // ── Measuring ──
  // Sizes are of a 100 px font: { w, left, right, up, down } of the ink, and { over, under } of the font's own line.
  let pen = null, measured = new Map(), measure = (text, face) => {
    if (!pen) pen = document.createElement('canvas').getContext('2d');
    pen.font = face;
    const m = pen.measureText(text);
    return { w: m.width, left: m.actualBoundingBoxLeft, right: m.actualBoundingBoxRight, up: m.actualBoundingBoxAscent, down: m.actualBoundingBoxDescent, over: m.fontBoundingBoxAscent, under: m.fontBoundingBoxDescent };
  };
  const faceOf = (font, size = 100) => `${font.italic ? 'italic ' : ''}${font.weight || 400} ${size}px "${font.family}"`;
  function inkOf(text, font) {
    const face = faceOf(font), key = face + '|' + text;
    let m = measured.get(key);
    if (!m) {
      if (measured.size > 40000) measured.clear();
      measured.set(key, m = measure(text, face));
    }
    return m;
  }
  const cased = (text, font) => (font.transform === 'uppercase' ? text.toUpperCase() : font.transform === 'lowercase' ? text.toLowerCase() : text);
  const spacing = (font) => (font.letterSpacing || 0) / (font.size || 100);   // of the letters' size
  const widthOf = (text, font, size) => inkOf(cased(text, font), font).w * size / 100 + spacing(font) * size * text.length;

  // The fonts a look is drawn in: true when they are here. Asks for them otherwise, and forgets what was measured without them.
  const facesOf = (look) => [...new Set((look.layers || []).filter(l => l.type === 'text' && l.font && (isPart(l) || l.binding === 'verse')).map(l => faceOf(l.font, 40)))];
  const here = new Set();
  const ready = (look) => typeof document === 'undefined' || !document.fonts || facesOf(look).every(f => here.has(f));
  const whenReady = (look) => Promise.all(facesOf(look).map(f => document.fonts.load(f, 'A1').catch(() => {}).then(() => here.add(f)))).then(() => { measured.clear(); laid.clear(); cuts.clear(); });

  // ── Laying the words out ──
  const BEFORE = /^(are|is|was|unto|of|with|and|that|who|from|shall|be|in|to|for|but|as|upon|on|his|my|thy|our|their|us|the|a|by)$/i;
  const WEAK = /(^| )(a|an|the|and|of|unto|to|in|if|be|is|are|on|with|my|his|her|our|thy|their|upon|who|that|not|hath|shall|was|for)$/i;
  const PAUSE = /[,;:.?!]["'”’)\]]*$/, STOP = /[;:.?!]["'”’)\]]*$/;
  const BIG = 210, SMALL = 60, FEW = 340;   // the sizes tried, for words set at BIG; four words or fewer may go to FEW

  // The words as phrases, each ending at a pause.
  function phrases(line) {
    const out = [[]];
    for (const w of line.split(/\s+/).filter(Boolean)) { out[out.length - 1].push(w); if (PAUSE.test(w)) out.push([]); }
    return out.filter(p => p.length).map(p => p.join(' '));
  }
  function layout(box, font, maxLines) {
    const room = box.w, tall = box.h, lh = font.lineHeight || 1.15, cap = inkOf('H', font).up / 100;
    const wide = (s, z) => widthOf(s, font, z), below = (z) => Math.max(0, 0.2 * z - 26);
    const ink = (n, z) => z * ((n - 1) * lh + cap), rows = (z) => Math.max(1, Math.min(maxLines, Math.floor(((tall - below(z)) / z - cap) / lh) + 1));
    // One phrase over as many even lines as it needs, not leaving a small word at a line's end.
    function share(phrase, z) {
      const w = phrase.split(' '), n = w.length, memo = [];
      const go = (i) => {
        if (i === n) return { c: 0, l: [] };
        if (memo[i]) return memo[i];
        let best = null;
        for (let j = i + 1; j <= n; j++) {
          const s = w.slice(i, j).join(' '), q = wide(s, z);
          if (q > room && j > i + 1) break;
          const after = go(j), slack = (room - q) / room, last = j === n;
          const c = after.c + slack * slack * 0.3 + (last ? 0 : 0.35 + (BEFORE.test(w[j]) ? 0 : 0.35) + (WEAK.test(s) ? 0.5 : 0) + (slack > 0.55 ? 0.4 : 0)) + (j - i === 1 && n > 1 ? 0.6 : 0);
          if (!best || c < best.c) best = { c, l: [s, ...after.l] };
        }
        return (memo[i] = best);
      };
      return go(0);
    }
    function set(text, z) {
      const out = [];
      let c = 0;
      for (const line of text.split('\n')) {
        const from = out.length;
        for (const p of phrases(line)) {
          const l = out.length > from ? out[out.length - 1] : '';
          if (l && l.split(' ').length + p.split(' ').length <= 5 && wide(l + ' ' + p, z) <= room) { out[out.length - 1] = l + ' ' + p; continue; }
          const f = share(p, z);
          out.push(...f.l);
          c += f.c;
        }
      }
      return { l: out, c, wide: out.some(x => wide(x, z) > room) };
    }
    return { set, ink, rows, below, tall };
  }
  // Words left whole when they need more than a page: smaller, until they are all in.
  function squeezed(text, L) {
    let f = null, z = SMALL;
    for (; z >= 16; z -= 2) { f = L.set(text, z); if (!f.wide && L.ink(f.l.length, z) <= L.tall - L.below(z)) break; }
    return { size: Math.max(16, z), pages: [f.l] };
  }
  // { size, pages: [[line, …], …] } of the words in a box: as big as they go in `maxLines` lines, broken where a reader would
  // pause. More than fit at a size a room can read go over more pages.
  function paged(text, L) {
    if (text.split(/\s+/).length <= 4) for (let z = FEW; z > 150; z -= 4) { const f = L.set(text, z); if (!f.wide && L.ink(f.l.length, z) <= L.tall - L.below(z)) return { size: z, pages: [f.l] }; }
    let best = null;
    const keep = (score, size, pages) => { if (!best || score > best.score) best = { score, size, pages }; };
    for (let z = BIG; z >= 94; z -= 2) { const f = L.set(text, z); if (f.l.length <= L.rows(z) && !f.wide) keep(z - 42 * f.c, z, [f.l]); }
    if (best) return best;
    for (let z = 150; z >= SMALL; z -= 2) {
      const f = L.set(text, z);
      if (f.wide || (z < 88 && best)) continue;
      const left = [...f.l], pages = [];
      while (left.length) {
        let m = Math.min(L.rows(z), left.length);
        if (m < left.length) for (const stop of [STOP, PAUSE]) { let q = m; while (q > 2 && !stop.test(left[q - 1])) q--; if (q > 2) { m = q; break; } }
        pages.push(left.splice(0, m));
      }
      const n = pages.map(p => p.length);
      keep(z - 60 * n.length - 20 * f.c - 6 * (Math.max(...n) - Math.min(...n)), z, pages);
    }
    return best;
  }
  const laid = new Map();
  function lay(words, box, font, maxLines, whole) {
    const text = String(words || '').trim();
    if (!text) return { size: BIG, pages: [[]] };
    const key = JSON.stringify([text, box.w, box.h, font, maxLines]), sure = laid.get(key);
    const L = layout(box, font, maxLines), made = sure || paged(text, L) || squeezed(text, L);
    if (!sure) { if (laid.size > 400) laid.clear(); laid.set(key, made); }
    return whole && made.pages.length > 1 ? { ...squeezed(text, L), over: true } : made;
  }

  // ── The number ──
  // Each style answers { layers, left }: the ordinary layers that draw it, and where it starts from the left. A digit is put by
  // its ink, not by the space the font keeps around it.
  function digits(layer, text, size, inkLeft, base) {
    const font = layer.font, m = inkOf(text, font), k = size / 100, over = m.over * k, under = m.under * k;
    return { ...layer, binding: 'custom', customText: text, align: 'left', valign: 'top', shrink: false, decor: true,
      font: { ...font, size, lineHeight: 1, letterSpacing: spacing(font) * size, transform: 'none' },
      pos: { x: inkLeft + m.left * k, y: base - (size - over - under) / 2 - over, w: (m.right + 4) * k, h: size } };
  }
  // Fills its box; in a box with no height of its own (text typed on the canvas) it has the font's size, and stands where the text did.
  function column(layer, text) {
    const p = layer.pos, said = text + (layer.numeral && layer.numeral.stop ? '.' : ''), m = inkOf(said, layer.font), gaps = spacing(layer.font) * 100 * (said.length - 1);
    const font = layer.font, auto = !(p.h > 0), h = auto ? font.size * (font.lineHeight || 1.15) : p.h, side = auto ? { left: 0, right: 1 }[layer.align] ?? 0.5 : 0.5;
    const size = Math.min(auto ? font.size : 100 * h / m.up, 100 * p.w / (m.left + m.right + gaps)), k = size / 100;
    return { layers: [digits(layer, said, size, p.x + (p.w - (m.left + m.right + gaps) * k) * side, p.y + h / 2 + (m.up - m.down) * k / 2)], left: p.x };
  }
  // A number that is a drawing, as big as the slide: `draw(scale)` answers a canvas.
  const drawn = (layer, draw) => ({ ...layer, type: 'image', binding: undefined, src: '', draw, fit: 'fill', pos: { x: 0, y: 0, w: W, h: H }, rotation: 0 });
  // The colours a number is painted in, and how far along each is: its gradient's points, or its own colour.
  const inksOf = (layer) => {
    if (layer.colorFill !== 'gradient') return [[0, layer.color]];
    if ((layer.gradientStops || []).length) return layer.gradientStops.map(s => [Math.max(0, Math.min(1, s.pos / 100)), s.color]);
    return [[0, layer.color], [1, layer.color2 || layer.color]];
  };
  // One digit runs from top to bottom and off the right edge; two or three stand on each other.
  function stacked(layer, text) {
    const p = layer.pos, n = text.length, gap = n > 2 ? 20 : 26, past = n > 2 ? 22 : n > 1 ? 44 : 75, out = n > 2 ? 37 : n > 1 ? 67 : text === '1' ? 340 : 280;
    const tall = (p.h + 2 * past - gap * (n - 1)) / n;
    const each = [...text].map((t) => { const m = inkOf(t, layer.font), k = tall / (m.up + m.down); return { t, m, k, w: (m.left + m.right) * k }; });
    const wide = Math.max(...each.map(d => d.w)), mid = p.x + p.w + out - wide / 2, top = p.y - past;
    const draw = (scale = 1) => {
      const c = canvas(scale), x = c.getContext('2d'), fade = x.createLinearGradient(p.x + p.w - 1220, p.y + 200, p.x + p.w, p.y + p.h);
      inksOf(layer).forEach(([at, color]) => fade.addColorStop(at, color));
      x.scale(scale, scale);
      x.fillStyle = fade; x.shadowColor = 'rgba(0,0,0,0.7)'; x.shadowBlur = 70 * scale; x.shadowOffsetX = -14 * scale; x.shadowOffsetY = 22 * scale;
      each.forEach((d, i) => { x.font = faceOf(layer.font, 100 * d.k); x.fillText(d.t, mid - d.w / 2 + d.m.left * d.k, top + i * (tall + gap) + d.m.up * d.k); });
      return c;
    };
    return { left: mid - wide / 2, layers: [drawn(layer, draw)] };
  }
  // A raised panel with the number cut through it. A 1 at the front is the panel's own edge, with its flag over the words.
  function cutIn(layer, text) {
    const p = layer.pos, key = JSON.stringify([text, p, layer.font, layer.color, layer.numeral]);
    let c = cuts.get(key);
    if (!c) { if (cuts.size > 24) cuts.clear(); cuts.set(key, c = cutShape(layer, text)); }
    return { left: c.left, under: c.under, layers: [drawn(layer, (scale) => cutPicture(layer, c, scale))] };
  }
  const cuts = new Map();
  const canvas = (scale = 1) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(W * scale)); c.height = Math.max(1, Math.round(H * scale)); return c; };
  function cutShape(layer, text) {
    const p = layer.pos, v = p.h / H, right = p.x + p.w, between = 26, side = 56, c = canvas(), x = c.getContext('2d', { willReadFrequently: true });
    const at = (size) => { x.font = faceOf(layer.font, size); }, out = (f) => { x.globalCompositeOperation = 'destination-out'; f(); x.globalCompositeOperation = 'source-over'; };
    const tall = inkOf('1', layer.font).up;
    let left = p.x, under = 0;
    x.fillStyle = '#fff';
    if (text[0] === '1' && text.length < 3) {
      const base = p.y + 1105 * v;
      at(113000 * v / tall);
      const m = x.measureText('1');
      // Where the 1's stem starts and ends when its ink starts at `l`.
      const stem = (l) => {
        x.fillText('1', l + m.actualBoundingBoxLeft, base);
        const row = x.getImageData(0, Math.min(H - 1, Math.max(0, Math.round(p.y + 800 * v))), W, 1).data;
        let a = 0, b = W - 1;
        while (a < W - 1 && !row[a * 4 + 3]) a++;
        while (b > 0 && !row[b * 4 + 3]) b--;
        return [a, b];
      };
      const [try0] = stem(700);
      x.clearRect(0, 0, W, H);
      const edge = text.length > 1 ? p.x : Math.max(p.x, right - 580), l = edge - (try0 - 700), end = stem(l)[1], wide = Math.max(1, Math.floor(edge - 12));
      left = edge;
      const px = x.getImageData(0, 0, wide, H).data;
      let foot = false;
      for (let q = 0; q < H; q++) for (let i = Math.max(0, Math.floor(l)); i < wide; i += 4) if (px[(q * wide + i) * 4 + 3]) { if (q < p.y + 700 * v) under = q; else foot = true; break; }
      if (foot) left = l;
      if (text.length > 1) {
        x.fillRect(end - 30, p.y, right + 30 - end, p.h);
        const q = x.measureText(text[1]);
        out(() => x.fillText(text[1], end + 60 + q.actualBoundingBoxLeft, base));
      }
    } else {
      x.fillRect(p.x, p.y, p.w, p.h);
      const each = [...text].map(t => ({ t, m: inkOf(t, layer.font) })), w = each.reduce((n, d) => n + d.m.left + d.m.right, 0), gaps = between * (text.length - 1);
      const k = Math.min((p.w - 2 * side - gaps) / w, (text.length > 1 ? 1010 : 1130) * v / tall), base = p.y + p.h + tall * k * 0.02;
      let l = p.x + (p.w - w * k - gaps) / 2;
      at(100 * k);
      out(() => each.forEach((d) => { x.fillText(d.t, l + d.m.left * k, base); l += (d.m.left + d.m.right) * k + between; }));
    }
    return { shape: c, left, under };
  }
  const rgb = (hex) => [1, 3, 5].map(i => parseInt(String(hex || '#ffffff').slice(i, i + 2), 16) || 0);
  let plaster = null;
  // The panel as a picture: its shadow, its lit edge, and its face in the layer's colour with the plaster's light and grain.
  function cutPicture(layer, cut, scale = 1) {
    const to = canvas(scale), color = rgb(layer.color), style = layer.numeral || {}, strength = (style.shadow ?? 75) / 100;
    const cover = (fill) => { const c = canvas(scale), x = c.getContext('2d'); x.drawImage(cut.shape, 0, 0, c.width, c.height); x.globalCompositeOperation = 'source-in'; fill(x, c); return c; };
    const paint = () => {
      const x = to.getContext('2d'), lit = color.map(v => Math.round(v + (255 - v) * 0.6));
      const edge = cover((g, c) => { g.fillStyle = `rgb(${lit})`; g.fillRect(0, 0, c.width, c.height); });
      const face = cover((g, c) => {
        g.fillStyle = `rgb(${color})`; g.fillRect(0, 0, c.width, c.height);
        if (!style.texture || !plaster.naturalWidth) return;
        // The picture's middle grey (184) leaves the colour as it is.
        g.fillStyle = `rgb(${color.map(v => Math.min(255, Math.round(v * 255 / 184)))})`; g.fillRect(0, 0, c.width, c.height);
        g.globalCompositeOperation = 'multiply'; g.drawImage(plaster, 0, 0, c.width, c.height);
        g.globalCompositeOperation = 'destination-in'; g.drawImage(cut.shape, 0, 0, c.width, c.height);
      });
      x.clearRect(0, 0, to.width, to.height);
      for (const [off, blur, dark] of [[46, 70, 0.73], [16, 22, 0.8]]) {
        x.shadowColor = `rgba(0,0,0,${dark * strength})`; x.shadowBlur = blur * scale; x.shadowOffsetX = x.shadowOffsetY = off * scale;
        x.drawImage(edge, 0, 0);
      }
      x.shadowColor = 'transparent';
      x.drawImage(edge, -3 * scale, -3 * scale);
      x.drawImage(face, 0, 0);
    };
    if (style.texture && !plaster) { plaster = new Image(); plaster.src = 'backgrounds/num-plaster.jpg'; }
    paint();
    if (style.texture && !plaster.complete) plaster.addEventListener('load', paint, { once: true });
    return to;
  }
  const NUMERALS = { column, stacked, cut: cutIn };

  // ── One slide ──
  const moved = (pos, by) => (by ? { x: pos.x + (by.dx || 0), y: pos.y + (by.dy || 0), w: pos.w + (by.dw || 0), h: pos.h + (by.dh || 0) } : pos);
  const ownInk = (ov) => Object.fromEntries(['colorFill', 'color2', 'gradientStops', 'angle', 'numeral'].filter(k => ov[k] !== undefined).map(k => [k, ov[k] === null ? undefined : ov[k]]));
  // The layer with the slide's own changes in it, and the changes that are left to make.
  function settled(layer, ov) {
    if (!ov) return { layer, own: false };
    return { layer: { ...layer, ...(ov.pos ? { pos: ov.pos } : {}), ...(ov.color ? { color: ov.color, colorFill: 'solid' } : {}), ...ownInk(ov), font: { ...layer.font, ...(ov.font || {}) } }, own: !!ov.pos };
  }
  // The heading on one line, smaller when it is long; over two when that would make it too small to read.
  function headed(layer, text) {
    const font = layer.font, one = Math.min(1, 0.98 * layer.pos.w / widthOf(text, font, font.size));   // a small preview rounds letters up
    const w = text.split(' ');
    if (one >= 0.6 || w.length < 2) return { layer: sized(layer, font.size * one), extra: 0 };
    const cut = w.slice(1).map((_, i) => [w.slice(0, i + 1).join(' '), w.slice(i + 1).join(' ')]).map(l => ({ l, w: Math.max(...l.map(s => widthOf(s, font, font.size))) })).sort((a, b) => a.w - b.w)[0];
    const size = font.size * Math.min(0.8, 0.98 * layer.pos.w / cut.w), high = size * (font.lineHeight || 1.15);
    return { layer: { ...sized(layer, size), customText: cut.l.join('\n'), pos: { ...layer.pos, h: 2 * high } }, extra: Math.max(0, 2 * high - (layer.pos.h || 0)) };
  }
  const sized = (layer, size) => ({ ...layer, font: { ...layer.font, size, letterSpacing: spacing(layer.font) * size } });

  // A theme with a number or a heading, as one slide shows it: { look, style, verse, parts, page, pages, over }, all of it
  // ordinary layers. `content`: { verse, reference, song }. `style` is the slide's own changes, and says which part of a long
  // verse is up (`__part`). `plain`: the number stands as digits, not as a picture (a screen that shows no pictures).
  function prepare(look, content, style, { plain = false } = {}) {
    if (!used(look)) return null;
    const parts = partsOf(content.verse, content.reference, content), own = style || {}, left = { ...own }, seen = (l) => l.visible !== false && (own[l.id] || {}).visible !== false;
    const bible = !parts.head && !!parts.heading, base = look.layers;
    let edge = Infinity, under = 0, extra = 0;
    const settle = (l) => { const s = settled(l, own[l.id]); if (own[l.id]) { const { pos, font, ...rest } = own[l.id]; left[l.id] = rest; } return s; };
    const placed = (l, s) => (s.own ? s.layer.pos : moved(parts.heading ? s.layer.pos : moved(s.layer.pos, l.noHeading), parts.number ? null : l.noNumber));
    const made = new Map();
    for (const l of base) {
      if (!isPart(l) || !seen(l)) continue;
      if (!parts[l.binding]) { made.set(l, []); continue; }
      const s = settle(l);
      if (l.binding === 'heading') continue;
      const kind = plain ? column : NUMERALS[(l.numeral || {}).style] || column, at = s.layer.pos;
      const n = kind(kind === column || at.h > 0 ? s.layer : { ...s.layer, pos: { ...at, h: H - at.y } }, parts.number);   // a drawn number runs to the foot
      made.set(l, n.layers);
      edge = n.left; under = n.under || 0;
    }
    // Words and headings keep clear of a number whose edge moves with its digits.
    const clear = (l, pos) => (l.beside != null && edge < Infinity && edge > pos.x ? { ...pos, w: Math.max(420, Math.min(pos.w, edge - l.beside - pos.x)) } : pos);
    for (const l of base) {
      if (made.has(l) || l.binding !== 'heading' || l.type !== 'text' || !seen(l)) continue;
      const s = settled(l, own[l.id]), region = clear(l, placed(l, s)), h = headed({ ...s.layer, binding: 'custom', customText: parts.heading, pos: region, region, shrink: false }, parts.heading);
      extra = Math.max(extra, h.extra);
      made.set(l, [h.layer]);
    }
    let words = parts.words, page = 0, pages = 1, over = false;
    for (const l of base) {
      if (made.has(l)) continue;
      if (l.showWith === 'heading') { made.set(l, parts.heading ? [{ ...l, showWith: undefined, pos: clear(l, l.pos && { ...placed(l, { layer: l }), y: l.pos.y + extra }) }] : []); continue; }
      if (l.type !== 'text' || l.binding !== 'verse' || !l.fitLines || !l.pos || !seen(l)) {
        made.set(l, [l.pos && l.noNumber && !(own[l.id] || {}).pos ? { ...l, pos: placed(l, { layer: l }) } : l]);
        continue;
      }
      const s = settle(l), pos = clear(l, placed(l, s)), top = Math.max(pos.y + extra, s.own || !under ? 0 : under + 50), box = { ...pos, y: top, h: Math.max(80, pos.y + pos.h - top) };
      const font = s.layer.font, r = lay(parts.words, box, font, l.fitLines, !bible), size = r.size * font.size / BIG;
      pages = r.pages.length; page = Math.min(Math.max(0, own.__part || 0), pages - 1); over = !!r.over;
      words = r.pages[page].join('\n');
      // The box is grown by the space a line keeps above and below its letters, so the letters themselves meet its edges.
      const m = inkOf('H', font), k = size / 100, lead = (size * (font.lineHeight || 1.15) - (m.over + m.under) * k) / 2, above = lead + (m.over - m.up) * k, beneath = lead + m.under * k;
      const drop = Math.max(0, 0.2 * size - 26), align = (own[l.id] || {}).align || l.align, slack = 12;
      made.set(l, [{ ...sized(s.layer, size), region: box, pos: { x: box.x - (align === 'center' ? slack / 2 : align === 'right' ? slack : 0), y: box.y - above, w: box.w + slack, h: box.h - drop + above + beneath } }]);
    }
    delete left.__part;
    return { look: { ...look, layers: base.flatMap(l => made.get(l) || [l]) }, style: left, verse: words, parts, page, pages, over, from: made };
  }
  // The same for a slide as the previews and exports pass it on: { look, style, content: { verseText, referenceText, song } }.
  function slideOf(slide, opts) {
    const c = slide.content || {}, p = prepare(slide.look, { verse: c.verseText, reference: c.referenceText, song: c.song }, slide.style, opts);
    return p ? { ...slide, look: p.look, style: p.style, content: { ...c, verseText: p.verse } } : slide;
  }
  // How many parts a verse goes up in, in this theme: 1 for any other theme.
  function pagesOf(look, content, style) {
    const p = prepare(look, content, style);
    return p ? p.pages : 1;
  }
  // The slide's text as the slides it needs, each with its number and heading: one when it fits, null for any other theme.
  function split(look, text, style, song = false) {
    if (!used(look) || typeof root.KairoSlideFit === 'undefined') return null;
    const p = partsOf(text, '', { song }), head = headFor(p), fits = (words) => !prepare(look, { verse: head + words, reference: '', song }, style).over;
    if (fits(p.words)) return [text];
    return root.KairoSlideFit.splitToFit(p.words, fits, song).map(words => head + words);
  }

  const api = { SAMPLE, partsOf, withPart, used, prepare, slideOf, pagesOf, split, ready, whenReady, lay, measureWith: (fn) => { measure = fn; measured = new Map(); laid.clear(); } };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; root.KairoSlideFit = root.KairoSlideFit || require('./slide_fit_logic.js'); }
  else root.KairoNumbered = api;
})(typeof window !== 'undefined' ? window : globalThis);
