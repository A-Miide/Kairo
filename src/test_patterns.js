// KAIRO — test patterns for a screen, ported from an open-source reference (Apache 2.0). Same kinds and the same drawing: it is drawn in the 1920 by 1080 picture
// every screen shows and stretched to the screen, over everything on it, so a display, NDI, Syphon and DeckLink
// all carry it. This file is the geometry only, so it can be tested in Node; display.html draws the plan.

(function (root) {
  'use strict';

  const W = 1920, H = 1080;   // the picture every screen shows (the reference's canvasSize)
  const PATTERNS = [
    { id: 'grid', name: 'Alignment grid' },
    { id: 'bars', name: 'Colour bars' },
    { id: 'ramp', name: 'Grey ramp' },
    { id: 'white', name: 'White' },
    { id: 'black', name: 'Black' },
    { id: 'name', name: 'Screen name' },
  ];
  const IDS = PATTERNS.map(p => p.id);
  // Finding the screens in a photo (stage_photo.js): each screen lit in one of these, as far apart in hue as six can be.
  // Not in the Test pattern menu; 'find-0' to 'find-5'.
  const FIND = ['#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff'];
  const findColor = (id) => { const m = /^find-([0-5])$/.exec(String(id || '')); return m ? FIND[Number(m[1])] : null; };
  // The reference's bars: white, yellow, cyan, green, magenta, red, blue. Its yellow, cyan, green, red and blue are the
  // system colours of a dark Mac; magenta is pure (1, 0, 1).
  const BARS = ['#ffffff', '#ffd60a', '#64d2ff', '#30d158', '#ff00ff', '#ff453a', '#0a84ff'];

  // The pattern for an output, or null for off and anything unknown.
  // 'wall' numbers the pieces of an LED wall (Map LED wall, led_wall.js); not in the menu, as it needs the pieces.
  const clean = (id) => (IDS.includes(id) || findColor(id) || id === 'wall' ? id : null);
  const grey = (v) => { const n = Math.round(v * 255); return `rgb(${n},${n},${n})`; };

  // Each piece filled in its own colour with its number, name and pixel size, its edge and corners marked. `pieces`:
  // [{ name, x, y, w, h (0 to 1 of the feed), pw, ph (pixels) }]. The numbers are the window's, in its order.
  const WALL = ['#b3261e', '#1b5fb4', '#1e7d3c', '#7a3bb0', '#a65a00', '#00727a'];
  function wall(pieces) {
    const out = { rects: [{ x: 0, y: 0, w: W, h: H, fill: '#000000' }], lines: [], strokes: [], circles: [], texts: [], label: null };
    (Array.isArray(pieces) ? pieces : []).slice(0, 24).forEach((p, i) => {
      const n = (v) => Math.max(0, Math.min(1, Number(v) || 0)), x = n(p.x) * W, y = n(p.y) * H, w = n(p.w) * W, h = n(p.h) * H;
      if (w < 2 || h < 2) return;
      out.rects.push({ x, y, w, h, fill: WALL[i % WALL.length] });
      out.strokes.push({ x: x + 2, y: y + 2, w: w - 4, h: h - 4, color: '#ffffff', width: 4 });
      out.lines.push({ x1: x, y1: y, x2: x + w, y2: y + h, color: 'rgba(255,255,255,0.25)', width: 2 }, { x1: x + w, y1: y, x2: x, y2: y + h, color: 'rgba(255,255,255,0.25)', width: 2 });
      const big = Math.min(h * 0.5, w * 0.6), small = Math.max(10, Math.min(big * 0.22, w / 12));
      out.texts.push({ text: String(i + 1), x: x + w / 2, y: y + h * 0.42, size: big, weight: 800 },
        { text: String(p.name || '').slice(0, 40), x: x + w / 2, y: y + h * 0.42 + big * 0.6 + small * 0.4, size: small, weight: 700 },
        { text: `${Math.round(p.pw)} × ${Math.round(p.ph)}`, x: x + w / 2, y: y + h * 0.42 + big * 0.6 + small * 1.8, size: small, weight: 500 });
    });
    return out;
  }

  // The drawing as plain pieces, in the 1920 by 1080 picture:
  // { rects:[{x,y,w,h,fill}], lines:[{x1,y1,x2,y2,color,width}], strokes:[{x,y,w,h,color,width,dash?}],
  //   circles:[{cx,cy,r,color,width}], label:{lines:[{text,size,weight,alpha}], gap, pad, back} | null }
  function plan(id, screenName) {
    const out = { rects: [], lines: [], strokes: [], circles: [], label: null };
    const kind = clean(id);
    if (!kind) return out;
    const box = (x, y, w, h, fill) => out.rects.push({ x, y, w, h, fill });
    if (findColor(kind)) { box(0, 0, W, H, findColor(kind)); return out; }
    if (kind === 'white') { box(0, 0, W, H, '#ffffff'); return out; }
    if (kind === 'black') { box(0, 0, W, H, '#000000'); return out; }
    if (kind === 'bars') { const bw = W / BARS.length; BARS.forEach((c, i) => box(i * bw, 0, bw, H, c)); return out; }
    if (kind === 'ramp') { const bw = W / 11; for (let i = 0; i < 11; i++) box(i * bw, 0, bw, H, grey(i / 10)); return out; }
    // grid and name: a line every 120, the middle cross, the frame, the 5% safe area and a circle that should look round.
    box(0, 0, W, H, '#000000');
    const gridColor = `rgba(255,255,255,${kind === 'name' ? 0.15 : 0.55})`;
    for (let x = 0; x <= W; x += 120) out.lines.push({ x1: x, y1: 0, x2: x, y2: H, color: gridColor, width: 2 });
    for (let y = 0; y <= H; y += 120) out.lines.push({ x1: 0, y1: y, x2: W, y2: y, color: gridColor, width: 2 });
    out.lines.push({ x1: W / 2, y1: 0, x2: W / 2, y2: H, color: '#ffd60a', width: 4 }, { x1: 0, y1: H / 2, x2: W, y2: H / 2, color: '#ffd60a', width: 4 });
    out.strokes.push({ x: 3, y: 3, w: W - 6, h: H - 6, color: '#ff453a', width: 6 });
    out.strokes.push({ x: W * 0.05, y: H * 0.05, w: W * 0.9, h: H * 0.9, color: '#30d158', width: 3, dash: [16, 10] });
    out.circles.push({ cx: W / 2, cy: H / 2, r: H * 0.42, color: '#64d2ff', width: 4 });
    out.label = {
      lines: [{ text: String(screenName || ''), size: kind === 'name' ? 160 : 72, weight: 700, alpha: 1 }, { text: `${W} × ${H} canvas`, size: 36, weight: 500, alpha: 0.7 }],
      gap: 10, pad: 30, back: 'rgba(0,0,0,0.6)',
    };
    return out;
  }

  const api = { W, H, PATTERNS, IDS, BARS, FIND, findColor, clean, plan, wall, WALL };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoTestPatterns = api;
})(typeof window !== 'undefined' ? window : globalThis);
