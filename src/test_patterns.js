// KAIRO — test patterns for a screen: the geometry only, so it can be tested in Node. The output page draws the plan.
// A pattern is drawn over everything on that screen at its real pixel size, so the same picture goes out through
// a display, NDI, Syphon or DeckLink. See docs/SCREENS_ECOSYSTEM_PLAN.md (phase 4).

(function (root) {
  'use strict';

  const PATTERNS = [
    { id: 'grid', name: 'Grid and size' },
    { id: 'bars', name: 'Colour bars' },
    { id: 'tiles', name: 'Numbered tiles' },
    { id: 'white', name: 'Full white' },
    { id: 'black', name: 'Full black' },
  ];
  const IDS = PATTERNS.map(p => p.id);
  const BARS = ['#ffffff', '#ffff00', '#00ffff', '#00ff00', '#ff00ff', '#ff0000', '#0000ff', '#000000'];
  const MAX_SIDE = 16384;
  const GRID_STEP = 100;

  const side = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_SIDE) : null; };
  // The pattern id for an output, or null for "off" and anything unknown.
  const clean = (id) => (IDS.includes(id) ? id : null);

  // Tile columns and rows: about 240 px a tile, at least 2 each way, at most 12.
  function tileCounts(w, h) {
    const n = (len) => Math.max(2, Math.min(12, Math.round(len / 240)));
    return { cols: n(w), rows: n(h) };
  }

  // The drawing as plain pieces: { rects:[{x,y,w,h,fill}], lines:[{x1,y1,x2,y2,color,width}], labels:[{x,y,text,size,color,align}] }.
  function plan(id, width, height) {
    const w = side(width), h = side(height), out = { rects: [], lines: [], labels: [] };
    const kind = clean(id);
    if (!kind || !w || !h) return out;
    const size = Math.max(14, Math.round(Math.min(w, h) / 18));
    const box = (x, y, bw, bh, fill) => out.rects.push({ x, y, w: bw, h: bh, fill });
    if (kind === 'white') { box(0, 0, w, h, '#ffffff'); return out; }
    if (kind === 'black') { box(0, 0, w, h, '#000000'); return out; }
    if (kind === 'bars') {
      const bw = w / BARS.length;
      BARS.forEach((c, i) => box(i * bw, 0, bw, h, c));
      out.labels.push({ x: w / 2, y: h / 2, text: `${w} × ${h}`, size, color: '#808080', align: 'center' });
      return out;
    }
    box(0, 0, w, h, '#101010');
    if (kind === 'grid') {
      for (let x = 0; x <= w; x += GRID_STEP) out.lines.push({ x1: x, y1: 0, x2: x, y2: h, color: x % 500 === 0 ? '#ffffff' : '#555555', width: 1 });
      for (let y = 0; y <= h; y += GRID_STEP) out.lines.push({ x1: 0, y1: y, x2: w, y2: y, color: y % 500 === 0 ? '#ffffff' : '#555555', width: 1 });
      // Edge frame and diagonals show cropping, stretching and the true aspect.
      const e = 2;
      out.lines.push({ x1: e, y1: e, x2: w - e, y2: e, color: '#ff0000', width: 4 }, { x1: w - e, y1: e, x2: w - e, y2: h - e, color: '#ff0000', width: 4 },
        { x1: w - e, y1: h - e, x2: e, y2: h - e, color: '#ff0000', width: 4 }, { x1: e, y1: h - e, x2: e, y2: e, color: '#ff0000', width: 4 },
        { x1: 0, y1: 0, x2: w, y2: h, color: '#00ff00', width: 2 }, { x1: w, y1: 0, x2: 0, y2: h, color: '#00ff00', width: 2 });
      out.labels.push({ x: w / 2, y: h / 2, text: `${w} × ${h}`, size, color: '#ffffff', align: 'center' });
      return out;
    }
    // tiles: each tile numbered from 1, left to right then down, so a wall's pieces can be told apart.
    const { cols, rows } = tileCounts(w, h);
    const tw = w / cols, th = h / rows;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const n = r * cols + c + 1;
      box(c * tw + 1, r * th + 1, tw - 2, th - 2, (r + c) % 2 ? '#1c3a5e' : '#2d5a8c');
      out.labels.push({ x: c * tw + tw / 2, y: r * th + th / 2, text: String(n), size: Math.max(14, Math.round(Math.min(tw, th) / 3)), color: '#ffffff', align: 'center' });
    }
    out.labels.push({ x: w / 2, y: size, text: `${w} × ${h}`, size, color: '#ffffff', align: 'center' });
    return out;
  }

  const api = { PATTERNS, IDS, clean, side, tileCounts, plan };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoTestPatterns = api;
})(typeof window !== 'undefined' ? window : globalThis);
