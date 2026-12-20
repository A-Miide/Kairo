// KAIRO — finding the screens in a photo of the stage. Each screen is lit in its own colour (test_patterns.js FIND);
// in one photo from the seats, the pixels of a colour show where that screen stands and its real shape (a "[" bracket
// lights as a "["). No page in it, so it can be tested in Node: it takes the photo's pixels, already made small.
(function (root) {
  'use strict';

  const hexHue = (hex) => {
    const n = parseInt(String(hex).slice(1), 16);
    return hsv((n >> 16) & 255, (n >> 8) & 255, n & 255).h;
  };
  function hsv(r, g, b) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60; if (h < 0) h += 360;
    }
    return { h, s: max ? d / max : 0, v: max / 255 };
  }
  const hueGap = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

  // Every screen's colour found in the photo. data: RGBA bytes, w by h. colors: '#rrggbb', one per screen.
  // -> [{ found, box: { x, y, w, h } (0 to 1 of the photo), cells: { w, h, bits } (which parts of the box are lit,
  // '1' lit, row by row), share (of the photo) }]. Specks smaller than `speck` of the photo are ignored.
  function detect(data, w, h, colors, opts) {
    const o = Object.assign({ tolerance: 25, minS: 0.4, minV: 0.3, speck: 0.0005, grid: 24 }, opts);
    const hues = (colors || []).map(hexHue);
    const label = new Int8Array(w * h).fill(-1);
    for (let i = 0; i < w * h; i++) {
      const p = hsv(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
      if (p.s < o.minS || p.v < o.minV) continue;
      let best = -1, gap = o.tolerance + 1;
      hues.forEach((hu, k) => { const g = hueGap(p.h, hu); if (g < gap) { gap = g; best = k; } });
      if (best >= 0 && gap <= o.tolerance) label[i] = best;
    }
    // Specks (reflections, stage lights) are dropped: lit areas smaller than `speck` of the photo.
    const seen = new Uint8Array(w * h), keep = new Uint8Array(w * h), min = Math.max(4, Math.round(w * h * o.speck));
    const stack = [];
    for (let i = 0; i < w * h; i++) {
      if (label[i] < 0 || seen[i]) continue;
      const k = label[i], part = [];
      stack.push(i); seen[i] = 1;
      while (stack.length) {
        const j = stack.pop(); part.push(j);
        const x = j % w, y = (j - x) / w;
        [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].forEach(([a, b]) => {
          if (a < 0 || b < 0 || a >= w || b >= h) return;
          const n = b * w + a;
          if (!seen[n] && label[n] === k) { seen[n] = 1; stack.push(n); }
        });
      }
      if (part.length >= min) part.forEach(j => { keep[j] = 1; });
    }
    return hues.map((_, k) => {
      let x0 = w, y0 = h, x1 = -1, y1 = -1, count = 0;
      for (let i = 0; i < w * h; i++) {
        if (!keep[i] || label[i] !== k) continue;
        const x = i % w, y = (i - x) / w;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        count++;
      }
      if (!count) return { found: false, box: null, cells: null, share: 0 };
      const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      const gw = bw >= bh ? o.grid : Math.max(1, Math.round(o.grid * bw / bh)), gh = bh >= bw ? o.grid : Math.max(1, Math.round(o.grid * bh / bw));
      let bits = '';
      for (let r = 0; r < gh; r++) for (let c = 0; c < gw; c++) {
        const ax = x0 + Math.floor(c * bw / gw), bx = x0 + Math.max(Math.floor((c + 1) * bw / gw), Math.floor(c * bw / gw) + 1);
        const ay = y0 + Math.floor(r * bh / gh), by = y0 + Math.max(Math.floor((r + 1) * bh / gh), Math.floor(r * bh / gh) + 1);
        let lit = 0, all = 0;
        for (let y = ay; y < by; y++) for (let x = ax; x < bx; x++) { all++; if (keep[y * w + x] && label[y * w + x] === k) lit++; }
        bits += all && lit / all >= 0.4 ? '1' : '0';
      }
      return { found: true, box: { x: x0 / w, y: y0 / h, w: bw / w, h: bh / h }, cells: { w: gw, h: gh, bits: bits.includes('0') ? bits : null }, share: count / (w * h) };
    });
  }

  // Every bright area in the photo that could be a screen, whatever it shows (a lit LED wall, a projector's picture, a
  // drawing's screen). Lit: brighter than most of the photo. Small gaps (text, a dark line in a video) are closed first.
  // -> [{ box, cells, share }] like detect's, largest first, at most `max`.
  function regions(data, w, h, opts) {
    const o = Object.assign({ minV: 0.5, speck: 0.002, grid: 24, max: 16, close: 1 }, opts);
    const v = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) v[i] = Math.max(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) / 255;
    const thr = Math.max(o.minV, otsu(v));
    let lit = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) lit[i] = v[i] >= thr ? 1 : 0;
    // Close: grow then shrink by `close` pixels, so a screen with dark text in it stays one area.
    const grow = (src, on) => {
      const out = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let hit = on ? 0 : 1;
        for (let dy = -o.close; dy <= o.close; dy++) for (let dx = -o.close; dx <= o.close; dx++) {
          const a = x + dx, b = y + dy;
          const val = a < 0 || b < 0 || a >= w || b >= h ? 0 : src[b * w + a];
          if (on && val) hit = 1;
          if (!on && !val) hit = 0;
        }
        out[y * w + x] = hit;
      }
      return out;
    };
    if (o.close > 0) lit = grow(grow(lit, true), false);
    const seen = new Uint8Array(w * h), min = Math.max(4, Math.round(w * h * o.speck)), found = [];
    for (let i = 0; i < w * h; i++) {
      if (!lit[i] || seen[i]) continue;
      const part = [], stack = [i]; seen[i] = 1;
      while (stack.length) {
        const j = stack.pop(); part.push(j);
        const x = j % w, y = (j - x) / w;
        if (x > 0 && lit[j - 1] && !seen[j - 1]) { seen[j - 1] = 1; stack.push(j - 1); }
        if (x < w - 1 && lit[j + 1] && !seen[j + 1]) { seen[j + 1] = 1; stack.push(j + 1); }
        if (y > 0 && lit[j - w] && !seen[j - w]) { seen[j - w] = 1; stack.push(j - w); }
        if (y < h - 1 && lit[j + w] && !seen[j + w]) { seen[j + w] = 1; stack.push(j + w); }
      }
      if (part.length < min) continue;
      found.push(part);
    }
    return found.sort((a, b) => b.length - a.length).slice(0, o.max).map(part => {
      const mine = new Set(part);
      let x0 = w, y0 = h, x1 = 0, y1 = 0;
      part.forEach(j => { const x = j % w, y = (j - x) / w; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; });
      return shapeOf(mine, x0, y0, x1, y1, w, h, o.grid, part.length);
    });
  }
  // The brightness that best splits the photo in two (Otsu's method): the lit screens from the room around them.
  function otsu(v) {
    const bins = new Float64Array(64);
    v.forEach(x => { bins[Math.min(63, Math.floor(x * 64))]++; });
    const n = v.length;
    let sum = 0; for (let i = 0; i < 64; i++) sum += i * bins[i];
    let wB = 0, sB = 0, best = 0, at = 32;
    for (let i = 0; i < 64; i++) {
      wB += bins[i]; if (!wB) continue;
      const wF = n - wB; if (!wF) break;
      sB += i * bins[i];
      const between = wB * wF * (sB / wB - (sum - sB) / wF) ** 2;
      if (between > best) { best = between; at = i; }
    }
    return (at + 1) / 64;
  }
  // The box and lit cells of one area (shared by detect and regions).
  function shapeOf(mine, x0, y0, x1, y1, w, h, grid, count) {
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const gw = bw >= bh ? grid : Math.max(1, Math.round(grid * bw / bh)), gh = bh >= bw ? grid : Math.max(1, Math.round(grid * bh / bw));
    let bits = '';
    for (let r = 0; r < gh; r++) for (let c = 0; c < gw; c++) {
      const ax = x0 + Math.floor(c * bw / gw), bx = Math.max(x0 + Math.floor((c + 1) * bw / gw), ax + 1);
      const ay = y0 + Math.floor(r * bh / gh), by = Math.max(y0 + Math.floor((r + 1) * bh / gh), ay + 1);
      let n = 0, all = 0;
      for (let y = ay; y < by; y++) for (let x = ax; x < bx; x++) { all++; if (mine.has(y * w + x)) n++; }
      bits += all && n / all >= 0.4 ? '1' : '0';
    }
    return { found: true, box: { x: x0 / w, y: y0 / h, w: bw / w, h: bh / h }, cells: { w: gw, h: gh, bits: bits.includes('0') ? bits : null }, share: count / (w * h) };
  }
  // How much two boxes overlap, over the smaller one (0 to 1).
  function overlap(a, b) {
    const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return (x * y) / Math.max(1e-9, Math.min(a.w * a.h, b.w * b.h));
  }
  // The areas to offer: each lit colour's screen (already known), then any other bright area not already one of them.
  // -> [{ box, cells, screen: index into colors or -1 }].
  function areas(data, w, h, colors, opts) {
    const known = (colors && colors.length ? detect(data, w, h, colors) : []).map((d, k) => (d.found ? { box: d.box, cells: d.cells.bits ? d.cells : null, screen: k } : null)).filter(Boolean);
    const more = regions(data, w, h, opts).filter(r => !known.some(k => overlap(k.box, r.box) > 0.3)).map(r => ({ box: r.box, cells: r.cells.bits ? r.cells : null, screen: -1 }));
    return known.concat(more);
  }

  const api = { detect, regions, areas, overlap, hsv };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoStagePhoto = api;
})(typeof window !== 'undefined' ? window : globalThis);
