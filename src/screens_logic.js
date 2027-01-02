// KAIRO — the room's screens as one list, with no page in it so it can be tested in Node.
//
// Today a screen is spread over five settings lists (the main display, extra displays and the Monitor, NDI, Syphon/Spout,
// DeckLink) and over a dozen per-output maps (theme, layers, text only, keying, fit, frame, monitor look, layout). This
// module reads all of that into ONE list, without changing it: a screen keeps the id its output already has, so every
// per-output setting still finds it. What is new is kept apart in settings.screenSetup[id] (kind, shape, place on the
// stage plan) and in the way a physical display is recognised (by its name and size, not by where it sits).
//
// Three questions stay apart, for every screen:
//   what it is   → kind, size, shape, place            (id, name, kind, size, shape, plan)
//   what it shows → the output's own switches          (shows)
//   where it goes → a display, NDI, Syphon, DeckLink   (goes)
// See docs/SCREENS_ECOSYSTEM_PLAN.md.

(function (root) {
  'use strict';
  const MC = typeof module !== 'undefined' && module.exports ? require('./mood_colors.js') : root.KairoMoodColors;

  const KINDS = [
    { id: 'audience', name: 'Audience screen' },
    { id: 'wall', name: 'LED wall' },
    { id: 'stage', name: 'Stage monitor' },
    { id: 'stream', name: 'Stream or recording' },
  ];
  const KIND_IDS = KINDS.map(k => k.id);
  const GOES = ['none', 'display', 'ndi', 'syphon', 'decklink'];
  const MAX_SIDE = 16384;
  const NAME_MAX = 40;

  const str = (v) => (typeof v === 'string' && v ? v : null);
  const tidy = (s, fallback) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) || fallback;
  const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const pixels = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 16 && n <= MAX_SIDE ? n : null; };

  // ── The new, per-screen settings (settings.screenSetup) ──

  // A shape (the reference's ScreenShape, Render/ScreenShaping.swift): rounded corners (0 to 0.5 of the shorter side), a mask
  // picture for an odd-shaped wall (white or opaque shows, black or clear hides), and edge blend widths (0 to 0.5 of the
  // width or height) with the projectors' gamma, so two overlapping projectors add up to even light. Which part of the
  // picture a screen shows is its canvas part, not its shape.
  const FLAT = Object.freeze({ radius: 0, corners: null, mask: null, blend: Object.freeze({ left: 0, top: 0, right: 0, bottom: 0 }), gamma: 2.2 });
  const mediaUrl = (v) => (typeof v === 'string' && /^\/api\/media\//.test(v) ? v : null);
  function cleanShape(raw) {
    const s = obj(raw);
    const b = obj(s.blend);
    return {
      radius: num(s.radius, 0, 0.5, 0),
      // Each corner on its own (top left, top right, bottom right, bottom left), or null when all four share `radius`.
      corners: Array.isArray(s.corners) && s.corners.length === 4 ? s.corners.map(c => num(c, 0, 0.5, 0)) : null,
      mask: mediaUrl(s.mask),
      blend: { left: num(b.left, 0, 0.5, 0), top: num(b.top, 0, 0.5, 0), right: num(b.right, 0, 0.5, 0), bottom: num(b.bottom, 0, 0.5, 0) },
      gamma: num(s.gamma, 0.5, 4, 2.2),
    };
  }
  const isFlat = (shape) => { const s = cleanShape(shape); return !s.radius && !(s.corners && s.corners.some(Boolean)) && !s.mask && Object.values(s.blend).every(v => !v); };

  // The shape as CSS mask layers for a box W by H, every layer multiplied with the others (intersect), or null for a flat
  // screen. `urlOf` turns the mask's media path into one the page can load. The blend falls off so the light (the signal
  // to the power gamma) falls off in a straight line across the overlap, as the reference's ramp does.
  function maskLayers(shape, W, H, urlOf) {
    const s = cleanShape(shape);
    if (isFlat(s)) return null;
    const w = Math.max(1, Math.round(W || 1920)), h = Math.max(1, Math.round(H || 1080));
    const layers = [];
    const add = (image, mode) => layers.push({ image, mode });
    if (s.corners && s.corners.some(Boolean)) {
      const [tl, tr, br, bl] = s.corners.map(c => Math.round(c * Math.min(w, h)));
      const d = `M${tl} 0H${w - tr}A${tr} ${tr} 0 0 1 ${w} ${tr}V${h - br}A${br} ${br} 0 0 1 ${w - br} ${h}H${bl}A${bl} ${bl} 0 0 1 0 ${h - bl}V${tl}A${tl} ${tl} 0 0 1 ${tl} 0Z`;
      add(`url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${w} ${h}' preserveAspectRatio='none'><path d='${d}'/></svg>`)}")`, 'alpha');
    } else if (s.radius) {
      const r = Math.round(s.radius * Math.min(w, h));
      add(`url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${w} ${h}' preserveAspectRatio='none'><rect width='${w}' height='${h}' rx='${r}' ry='${r}'/></svg>`)}")`, 'alpha');
    }
    if (s.mask) add(`url("${(urlOf || (u => u))(s.mask)}")`, 'luminance');
    const STEPS = 12;
    const ramp = (dir, width) => {
      const stops = [];
      for (let i = 0; i <= STEPS; i++) {
        const t = i / STEPS;
        stops.push(`rgba(0,0,0,${Math.pow(t, 1 / s.gamma).toFixed(3)}) ${(t * width * 100).toFixed(2)}%`);
      }
      return `linear-gradient(${dir}, ${stops.join(', ')}, #000 ${(width * 100).toFixed(2)}%)`;
    };
    [['left', 'to right'], ['right', 'to left'], ['top', 'to bottom'], ['bottom', 'to top']].forEach(([k, dir]) => { if (s.blend[k]) add(ramp(dir, s.blend[k]), 'alpha'); });
    return {
      image: layers.map(l => l.image).join(', '),
      mode: layers.map(l => l.mode).join(', '),
      size: layers.map(() => '100% 100%').join(', '),
      position: layers.map(() => '0 0').join(', '),
      repeat: layers.map(() => 'no-repeat').join(', '),
      composite: layers.map(() => 'intersect').join(', '),
      webkitComposite: layers.map(() => 'source-in').join(', '),
    };
  }
  // Puts the mask on an element (an output page's body, a screen on the Screens stage), or takes it off.
  function applyMask(elStyle, m) {
    const set = (k, v) => elStyle.setProperty(k, v || '');
    set('mask-image', m && m.image); set('-webkit-mask-image', m && m.image);
    set('mask-mode', m && m.mode);
    set('mask-size', m && m.size); set('-webkit-mask-size', m && m.size);
    set('mask-position', m && m.position); set('-webkit-mask-position', m && m.position);
    set('mask-repeat', m && m.repeat); set('-webkit-mask-repeat', m && m.repeat);
    set('mask-composite', m && m.composite); set('-webkit-mask-composite', m && m.webkitComposite);
  }

  // Where a screen sits on the stage plan (the same plan the Lights tab draws): 0 to 1 across and down, or not placed.
  function cleanPlan(raw) {
    const p = obj(raw);
    return Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)) && raw ? { x: num(p.x, 0, 1, 0.5), y: num(p.y, 0, 1, 0.5) } : null;
  }

  // Where a screen (or screens joined into one picture) stands on the stage, seen from the seats: its left edge, top
  // edge and width, in stage units (1 is the width the stage was first drawn at). Its height follows its pixel shape.
  function cleanStage(raw) {
    const p = obj(raw);
    if (!raw || ![p.x, p.y, p.w].every(v => Number.isFinite(Number(v)))) return null;
    const out = { x: num(p.x, -20, 20, 0), y: num(p.y, -20, 20, 0), w: num(p.w, 0.01, 20, 0.3) };
    // Found in a photo: the screen's real height there, and which parts of that box are lit (a "[" bracket).
    if (Number.isFinite(Number(p.h)) && Number(p.h) > 0) out.h = num(p.h, 0.01, 20, out.w);
    const c = obj(p.cells);
    const cw = Math.round(Number(c.w)), ch = Math.round(Number(c.h));
    if (cw >= 1 && ch >= 1 && cw <= 48 && ch <= 48 && typeof c.bits === 'string' && c.bits.length === cw * ch && /^[01]+$/.test(c.bits)) out.cells = { w: cw, h: ch, bits: c.bits };
    return out;
  }
  // A stage box's height: its own (from a photo), or its width at the screen's shape.
  const stageHeight = (st, i) => (st.h ? st.h : st.w * i.h / i.w);

  // ── Panels ──
  // An LED processor takes one feed and sends parts of it to pieces of LED that stand apart on the stage (a "[" bracket
  // of three bars, two side towers). Each panel is one such part: `out`, where it sits in this screen's picture (0 to 1
  // across and down), and `stage`, where it stands. The video spans all the panels as they stand; the words go in one.
  const MAX_PANELS = 64;
  function cleanPanels(raw) {
    const seen = new Set();
    return (Array.isArray(raw) ? raw : []).slice(0, MAX_PANELS).map((r, i) => {
      const p = obj(r);
      let id = typeof p.id === 'string' && /^[\w-]{1,40}$/.test(p.id) ? p.id : `panel-${i + 1}`;
      while (seen.has(id)) id += 'x';
      seen.add(id);
      const o = cleanPart(p.out);
      o.w = Math.max(0.001, Math.min(o.w, 1 - o.x)); o.h = Math.max(0.001, Math.min(o.h, 1 - o.y));
      return { id, name: (typeof p.name === 'string' && p.name.trim() ? p.name.trim() : `Panel ${i + 1}`).slice(0, 40), out: o, stage: cleanStage(p.stage) };
    });
  }
  // A new panel: the next free column of a row of equal panels across the picture.
  function addPanel(panels, name) {
    const list = cleanPanels(panels);
    if (list.length >= MAX_PANELS) return list;
    const n = list.length + 1;
    let k = n;
    const ids = new Set(list.map(p => p.id));
    while (ids.has(`panel-${k}`)) k++;
    // Otherwise into the space right of the panels, or below them, or a corner when the picture is full.
    const right = list.length ? Math.max(...list.map(p => p.out.x + p.out.w)) : 0;
    const bottom = list.length ? Math.max(...list.map(p => p.out.y + p.out.h)) : 0;
    const fresh = !list.length ? { x: 0, y: 0, w: 1, h: 1 }
      : right < 0.98 ? { x: right, y: 0, w: 1 - right, h: 1 }
      : bottom < 0.98 ? { x: 0, y: bottom, w: 1, h: 1 - bottom }
      : { x: 0, y: 0, w: 0.25, h: 0.25 };
    // Re-cut a plain row (as made here) into n equal columns; panels the operator moved keep their place.
    const plain = list.every((p, i) => Math.abs(p.out.x - i / list.length) < 1e-6 && Math.abs(p.out.w - 1 / list.length) < 1e-6 && p.out.y === 0 && p.out.h === 1);
    const out = plain ? list.map((p, i) => Object.assign({}, p, { out: { x: i / n, y: 0, w: 1 / n, h: 1 } })) : list;
    const last = plain ? { x: (n - 1) / n, y: 0, w: 1 / n, h: 1 } : fresh;
    out.push({ id: `panel-${k}`, name: name || `Panel ${n}`, out: last, stage: null });
    return cleanPanels(out);
  }
  // The feed cut into equal pieces, `across` by `down`, in reading order.
  function gridPanels(across, down) {
    const a = Math.max(1, Math.min(MAX_PANELS, Math.round(across) || 1)), d = Math.max(1, Math.min(Math.floor(MAX_PANELS / a), Math.round(down) || 1));
    return cleanPanels(Array.from({ length: a * d }, (_, i) => ({ id: `panel-${i + 1}`, name: `Piece ${i + 1}`, out: { x: (i % a) / a, y: Math.floor(i / a) / d, w: 1 / a, h: 1 / d } })));
  }
  // Room in the feed for one more piece of `w` by `h` pixels: the first free spot, along the top and down, beside or under the
  // pieces there. Parts of the feed (0 to 1), or null when there is none.
  function freeSpot(panels, w, h, W, H) {
    const px = cleanPanels(panels).map(p => ({ x: Math.round(p.out.x * W), y: Math.round(p.out.y * H), w: Math.round(p.out.w * W), h: Math.round(p.out.h * H) }));
    const xs = [0, ...px.map(p => p.x + p.w)].sort((a, b) => a - b), ys = [0, ...px.map(p => p.y + p.h)].sort((a, b) => a - b);
    for (const y of ys) for (const x of xs) {
      if (x + w <= W && y + h <= H && !px.some(p => x < p.x + p.w && p.x < x + w && y < p.y + p.h && p.y < y + h)) return { x: x / W, y: y / H, w: w / W, h: h / H };
    }
    return null;
  }
  // The pieces put in the feed afresh, in their order, each in its first free spot; null when they don't all fit.
  function packPanels(panels, W, H) {
    const out = [];
    for (const p of cleanPanels(panels)) {
      const spot = freeSpot(out, Math.round(p.out.w * W), Math.round(p.out.h * H), W, H);
      if (!spot) return null;
      out.push(Object.assign({}, p, { out: spot }));
    }
    return out;
  }
  // The size the words are laid out for: the screen's, or that of the one piece of an LED wall they go on. `own`: the screen's setup.
  function wordsSize(own, w, h) {
    const o = obj(own), p = cleanPanels(o.panels).find(x => x.id === o.wordsPanel);
    return p ? { w: Math.round(p.out.w * w), h: Math.round(p.out.h * h), piece: true } : { w, h };
  }
  // Which pieces share pixels of the feed (the processor would show the same picture on both): their ids.
  function panelClashes(panels, W, H) {
    const px = cleanPanels(panels).map(p => ({ id: p.id, x: p.out.x * W, y: p.out.y * H, r: (p.out.x + p.out.w) * W, b: (p.out.y + p.out.h) * H }));
    return px.filter(a => px.some(b => b !== a && Math.min(a.r, b.r) - Math.max(a.x, b.x) > 0.5 && Math.min(a.b, b.b) - Math.max(a.y, b.y) > 0.5)).map(p => p.id);
  }
  // Every piece with a place on the stage, for the Map LED wall window: those with none go beside the ones placed, at the same
  // size a pixel; with none placed they stand as they sit in the feed. `seed`: where the screen stands, { x, y, w } in stage units.
  function wallPlaces(panels, W, H, seed) {
    const list = cleanPanels(panels), placed = list.filter(p => p.stage);
    const k = placed.length ? placed[0].stage.w / Math.max(1, placed[0].out.w * W) : (seed && seed.w > 0 ? seed.w : 0.6) / W;
    const at = seed || { x: 0, y: 0 };
    let x = placed.length ? Math.max(...placed.map(p => p.stage.x + p.stage.w)) : 0;
    const top = placed.length ? Math.min(...placed.map(p => p.stage.y)) : 0;
    return list.map((p) => {
      if (p.stage) return p;
      const w = p.out.w * W * k;
      if (!placed.length) return Object.assign({}, p, { stage: cleanStage({ x: at.x + p.out.x * W * k, y: at.y + p.out.y * H * k, w }) });
      const st = cleanStage({ x, y: top, w });
      x += w;
      return Object.assign({}, p, { stage: st });
    });
  }
  // Each panel's piece of the picture that spans them all on the stage. W, H: the screen's pixels (a panel's shape on stage,
  // when not set, is its shape in the feed). -> [{ id, out, part }], part 0 to 1 of the area the panels cover; null part
  // for a panel not placed yet (it gets the whole picture).
  function panelParts(panels, W, H) {
    const list = cleanPanels(panels);
    const boxes = list.map(p => {
      const st = p.stage;
      if (!st) return null;
      return { x: st.x, y: st.y, w: st.w, h: st.h ? st.h : st.w * (p.out.h * H) / Math.max(1e-6, p.out.w * W) };
    });
    const placed = boxes.filter(Boolean);
    if (!placed.length) return list.map(p => ({ id: p.id, out: p.out, part: null }));
    const x0 = Math.min(...placed.map(b => b.x)), y0 = Math.min(...placed.map(b => b.y));
    const bw = Math.max(...placed.map(b => b.x + b.w)) - x0, bh = Math.max(...placed.map(b => b.y + b.h)) - y0;
    return list.map((p, i) => {
      const b = boxes[i];
      return { id: p.id, out: p.out, part: b ? { x: (b.x - x0) / bw, y: (b.y - y0) / bh, w: b.w / bw, h: b.h / bh } : null };
    });
  }

  // A picture on an LED wall's pieces, by its Fit: what to take from it (sx, sy, sw, sh) and where it goes in the feed (x, y, w, h),
  // all 0 to 1. `shape`: the picture's width over height; `plan`: panelPlan; W, H: the feed. Cover fills the wall, contain shows all
  // of it across the wall, fill stretches it, and repeat shows the whole of it on each piece.
  function wallCuts(fit, shape, plan, W, H) {
    const inside = (a) => (shape > a ? { w: 1, h: a / shape } : { w: shape / a, h: 1 });
    const cover = (a) => (shape > a ? { w: shape / a, h: 1 } : { w: 1, h: a / shape });
    const full = { x: 0, y: 0, w: 1, h: 1 }, wall = Number(plan.aspect) > 0 ? Number(plan.aspect) : W / H;
    return plan.panels.map(({ out: o, part }) => {
      const p = fit === 'repeat' ? full : part, a = fit === 'repeat' ? (o.w * W) / (o.h * H) : wall;
      const r = fit === 'fill' ? { w: 1, h: 1 } : fit === 'cover' ? cover(a) : inside(a);
      const rx = (1 - r.w) / 2, ry = (1 - r.h) / 2;
      const x = Math.max(p.x, rx), y = Math.max(p.y, ry), w = Math.min(p.x + p.w, rx + r.w) - x, h = Math.min(p.y + p.h, ry + r.h) - y;
      if (!(w > 1e-6 && h > 1e-6)) return null;
      return { sx: (x - rx) / r.w, sy: (y - ry) / r.h, sw: w / r.w, sh: h / r.h, x: o.x + ((x - p.x) / p.w) * o.w, y: o.y + ((y - p.y) / p.h) * o.h, w: (w / p.w) * o.w, h: (h / p.h) * o.h };
    }).filter(Boolean);
  }

  // What one output is sent for its panels: each panel's place in the feed and its piece of the picture, the shape of
  // the area they cover on the stage (width over height, for fitting the video), and where the words go.
  function panelPlan(panels, words, W, H) {
    const parts = panelParts(panels, W, H);
    if (!parts.length) return null;
    const list = cleanPanels(panels);
    const boxes = list.map(p => (p.stage ? { x: p.stage.x, y: p.stage.y, w: p.stage.w, h: p.stage.h ? p.stage.h : p.stage.w * (p.out.h * H) / Math.max(1e-6, p.out.w * W) } : null)).filter(Boolean);
    let aspect = null;
    if (boxes.length) {
      const x0 = Math.min(...boxes.map(b => b.x)), y0 = Math.min(...boxes.map(b => b.y));
      aspect = (Math.max(...boxes.map(b => b.x + b.w)) - x0) / Math.max(1e-6, Math.max(...boxes.map(b => b.y + b.h)) - y0);
    }
    const full = { x: 0, y: 0, w: 1, h: 1 };
    const w = list.find(p => p.id === words);
    return {
      panels: parts.map(p => ({ out: p.out, part: p.part || full, alone: !p.part })),
      aspect,
      words: w ? w.out : null,
    };
  }

  function cleanSetup(raw) {
    const out = {};
    Object.entries(obj(raw)).forEach(([id, e]) => {
      if (!id || typeof e !== 'object' || !e) return;
      out[id] = {
        kind: KIND_IDS.includes(e.kind) ? e.kind : null,
        shape: cleanShape(e.shape),
        plan: cleanPlan(e.plan),
        stage: cleanStage(e.stage),
        canvas: cleanAttach(e.canvas),
        media: cleanMedia(e.media), // this screen's own video or picture, whatever is sent elsewhere
        panels: cleanPanels(e.panels),
        wordsPanel: null,
        mediaAcross: false,   // sent videos and pictures play across every piece, not only the one with the words
      };
      const ps = out[id].panels;
      out[id].wordsPanel = ps.some(p => p.id === e.wordsPanel) ? e.wordsPanel : null;
      out[id].mediaAcross = ps.length > 0 && e.mediaAcross === true;
      if (ps.length) out[id].kind = 'wall';   // only an LED wall is split into pieces
    });
    return out;
  }

  // ── Groups ──
  // Screens put together by hand under a name of the operator's own, to set them in one go. A screen is in one group at most;
  // a group down to one screen is gone. Kept in settings.screenGroups as [{ id, name, ids }].
  function cleanGroups(raw, known) {
    const used = new Set();
    return (Array.isArray(raw) ? raw : []).map((g, i) => {
      const ids = (Array.isArray(obj(g).ids) ? g.ids : []).filter(x => (!known || known.includes(x)) && !used.has(x) && used.add(x));
      return { id: str(obj(g).id) || `group-${i + 1}`, name: tidy(obj(g).name, 'Group'), ids };
    }).filter(g => g.ids.length > 1);
  }
  // The groups with these screens in a new one, taken out of any they were in.
  const addGroup = (groups, id, name, ids) => cleanGroups([{ id, name, ids }].concat(groups)).sort((a, b) => (a.id === id) - (b.id === id));

  // ── Canvases ──
  // Ported from an open-source reference (Apache 2.0). A canvas is one picture of any
  // size across several screens (LED walls side by side, blended projectors). Each screen on it shows its part, 0 to 1 of
  // the canvas across and down. Only the media layer comes from the canvas; words, overlays and alerts stay per screen.
  // A canvas follows the main media (the cue's background) and spans its screens; with spanning off each screen shows its
  // own media as if it were on no canvas. Kept in settings.screenCanvases; a screen's canvas in screenSetup[id].canvas.
  function cleanCanvas(raw, i) {
    const c = obj(raw);
    const side = (v, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(16, Math.min(MAX_SIDE, n)) : d; };
    return {
      id: str(c.id) || `canvas-${(i || 0) + 1}`,
      name: tidy(c.name, 'Canvas').replace(/^Joined (\d+)$/, 'Canvas $1'),   // the name a canvas got while they were called joined screens
      width: side(c.width, 5760),
      height: side(c.height, 1080),
      followsMain: c.followsMain !== false,
      spans: c.spans !== false,
      shares: c.shares !== false,   // the theme, words and overlays are laid out once across it too
      media: cleanMedia(c.media),
      overlap: num(c.overlap, 0, 0.5, 0),
      stage: cleanStage(c.stage),
    };
  }
  // A canvas's own media (the reference's canvasMedia): a video or picture from the Media Bin, played across its screens
  // in place of the cue's background. None: the canvas follows the cue's background, or shows nothing.
  // `tint`: the mood colours it is drawn in (mood_colors.js).
  function cleanMedia(raw) {
    const m = obj(raw);
    const src = mediaUrl(m.src);
    if (!src || (m.kind !== 'file' && m.kind !== 'picture')) return null;
    const at = Number(m.at);
    return { kind: m.kind, src, name: tidy(m.name, 'Media'), loop: m.loop !== false, at: Number.isFinite(at) && at > 0 ? at : null, ...(MC.cleanTint(m.tint) ? { tint: MC.cleanTint(m.tint) } : {}) };
  }
  const cleanCanvases = (raw) => (Array.isArray(raw) ? raw : []).map(cleanCanvas).filter((c, i, a) => a.findIndex(x => x.id === c.id) === i);
  // The part of its canvas a screen shows; a part given in pieces keeps the rest whole (the reference decodes {"w": 0.5}
  // as x 0, y 0, w 0.5, h 1).
  function cleanPart(raw) {
    const p = obj(raw);
    const v = (k, d) => (Number.isFinite(Number(p[k])) ? Math.max(0, Math.min(1, Number(p[k]))) : d);
    return { x: v('x', 0), y: v('y', 0), w: v('w', 1), h: v('h', 1) };
  }
  // The n-th of `count` equal slices across.
  function slice(i, count) {
    const n = Math.max(1, count);
    return { x: Math.min(i, n - 1) / n, y: 0, w: 1 / n, h: 1 };
  }
  function cleanAttach(raw) {
    const a = obj(raw);
    return str(a.id) ? { id: a.id, part: cleanPart(a.part) } : null;
  }
  // The canvas a screen's media comes from now: none when it is on none, or its canvas is not spanning.
  function mediaCanvas(canvases, screen) {
    const a = screen && screen.canvas;
    const c = a ? (canvases || []).find(x => x.id === a.id) : null;
    return c && c.spans ? c : null;
  }
  // The screens of each canvas that spans them, left to right: { canvasId: [screen ids] }. `ids` are the screens there are.
  function canvasMembers(settings, ids) {
    const s = obj(settings), setup = cleanSetup(s.screenSetup), canvases = cleanCanvases(s.screenCanvases);
    const out = {};
    ids.forEach(id => { const c = mediaCanvas(canvases, setup[id]); if (c) (out[c.id] = out[c.id] || []).push(id); });
    const at = (id) => setup[id].canvas.part;
    Object.values(out).forEach(list => list.sort((a, b) => at(a).x - at(b).x || at(a).y - at(b).y));
    return out;
  }
  // The screens that show one picture, words and all: { screenId: { canvas, lead, members } }. The lead (the leftmost) gives
  // the theme. A screen with a background of its own, or drawn in panels, stands on its own; so does the last one left, whose
  // words would otherwise run off onto a screen that isn't showing them.
  function acrossMap(settings, ids) {
    const s = obj(settings), setup = cleanSetup(s.screenSetup), canvases = cleanCanvases(s.screenCanvases);
    const out = {};
    Object.entries(canvasMembers(s, ids)).forEach(([cid, list]) => {
      const canvas = canvases.find(c => c.id === cid);
      const members = list.filter(id => !setup[id].media && !(setup[id].panels || []).length);
      if (canvas.shares && members.length > 1) members.forEach(id => { out[id] = { canvas, lead: members[0], members }; });
    });
    return out;
  }
  // The words style and shade screens on one canvas share: the first one found, left to right. rows: { screenId: { words, overlay } }.
  function sharedStyle(rows, members) {
    const first = (k) => { const id = members.find(x => rows && rows[x] && rows[x][k]); return id ? rows[id][k] : null; };
    return { words: first('words'), overlay: first('overlay') };
  }
  // The picture a screen has now, as a key: its own, else its canvas's, else the main background.
  function pictureKey(settings, id) {
    const s = obj(settings), sc = cleanSetup(s.screenSetup)[id] || {};
    if (sc.media) return sc.media.src;
    const c = mediaCanvas(cleanCanvases(s.screenCanvases), sc);
    return !c ? 'main' : c.media ? c.media.src : c.followsMain ? 'main' : 'none';
  }
  // A screen's own style, kept until it is changed by hand: its text style and shade over its theme, which overlays it may
  // show (null: all of them), and its background (`media`; a canvas keeps one under its own id). A mood never changes it.
  function cleanScreenStyle(raw) {
    const o = obj(raw), words = cleanWords(o.words), overlay = cleanShade(o.overlay);
    const overlays = Array.isArray(o.overlays) ? [...new Set(o.overlays.filter(str))].slice(0, 100) : null;
    const media = cleanMedia(o.media);
    return words || overlay || overlays || media ? Object.assign({}, words && { words }, overlay && { overlay }, overlays && { overlays }, media && { media }) : null;
  }
  // What a screen's own style changes, in plain words ("Smaller words, reference only"); '' when it changes nothing. The
  // background chosen by hand is not part of it: a mood replaces that.
  function ownStyleText(raw) {
    const o = cleanScreenStyle(raw);
    if (!o) return '';
    const w = o.words || {}, parts = [];
    if (w.size) parts.push(w.size < 100 ? 'smaller words' : w.size > 100 ? 'larger words' : '');
    if (w.font) parts.push(`${w.font} words`);
    if (w.color || w.gradient) parts.push('own text colour');
    if (w.weight) parts.push('own text weight');
    if (w.upper !== undefined) parts.push(w.upper ? 'capitals' : 'no capitals');
    if (w.shadow !== undefined) parts.push(w.shadow ? 'text shadow' : 'no text shadow');
    if (w.align) parts.push(`words aligned ${w.align}`);
    if (w.box || w.place) parts.push('words in their own place');
    if (w.way) parts.push(`slides: ${SLIDE_WAYS.find(x => x.id === w.way).name.toLowerCase()}`);
    const areas = cleanAreas(w.areas).map(a => (AREA_SHOWS.find(x => x.id === a.shows) || {}).name).filter(Boolean);
    if (areas.length) parts.push(`extra text areas (${areas.join(', ').toLowerCase()})`);
    if (o.overlay) parts.push('a shade over the background');
    if (Array.isArray(o.overlays)) parts.push(o.overlays.length ? `only ${o.overlays.length} overlay${o.overlays.length === 1 ? '' : 's'}` : 'no overlays');
    const text = parts.filter(Boolean).join(', ');
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
  // The own-style description of a screen, or of its canvas's screens: the first one that has any.
  function ownStyleOf(settings, ids) {
    const mine = cleanScreenStyles(obj(settings).screenStyles);
    return (ids || []).map(id => ownStyleText(mine[id])).find(Boolean) || '';
  }
  function cleanScreenStyles(raw) {
    return Object.fromEntries(Object.entries(obj(raw)).map(([id, v]) => [id, cleanScreenStyle(v)]).filter(([, v]) => v));
  }
  function withScreenStyle(settings, ids, change) {
    const all = cleanScreenStyles(obj(settings).screenStyles), over = hasBackground(settings, ids);
    ids.forEach((id) => {
      const was = (all[id] || {}).words, words = change.words && laidOut(cleanWords(change.words), was, over);
      const next = cleanScreenStyle(Object.assign({}, all[id], change, change.words && { words }));
      if (next) all[id] = next; else delete all[id];
    });
    return all;
  }
  // Where a screen's words were put by hand (box, place, align) goes with what was behind them. Put there over a background, a
  // mood's or the screen's own, it holds while there is one; without it the theme's layout is back (owner, 23 Dec 2026). Put there
  // over the theme itself (`onTheme`), it always holds.
  const LAYOUT = ['box', 'place', 'align'];
  const hasLayout = (w) => LAYOUT.some(k => w && w[k] !== undefined);
  // A mood that is up says which screens have none all the same (`bare`): left out of it, or it only sets the lights.
  function hasBackground(settings, ids) {
    const s = obj(settings), up = s.moodUp, bare = (up && up.bare) || [], setup = cleanSetup(s.screenSetup), canvases = cleanCanvases(s.screenCanvases);
    return ids.some((id) => { const sc = setup[id] || {}, c = mediaCanvas(canvases, sc); return !!(sc.media || (c && c.media) || (up && !bare.includes(id))); });
  }
  function wordsHere(words, over) {
    if (!words) return null;
    const out = Object.assign({}, words);
    if (!over && !out.onTheme) LAYOUT.forEach(k => { delete out[k]; });
    delete out.onTheme;
    return Object.keys(out).length ? out : null;
  }
  // Words being saved: marked with what they were put over. A place that isn't in use now is kept for when its background is back.
  function laidOut(words, was, over) {
    const w = Object.assign({}, words), away = hasLayout(was) && !was.onTheme && !over;
    delete w.onTheme;
    if (away && !hasLayout(w)) LAYOUT.forEach(k => { if (was[k] !== undefined) w[k] = was[k]; });
    else if (hasLayout(w)) {
      const same = was && LAYOUT.every(k => JSON.stringify(w[k]) === JSON.stringify(was[k]));
      if (same ? was.onTheme : !over) w.onTheme = true;
    }
    return w;
  }
  // How a screen shows slides (owner, 25 Dec 2026): the slide as designed without its background, over the one behind it;
  // the whole slide, covering it; or its words only, in the screen's own layout. Set once in Style this screen; a mood never changes it (owner, 26 Dec 2026).
  const SLIDE_WAYS = [{ id: 'design', name: 'No background' }, { id: 'full', name: 'Full slide' }, { id: 'screen', name: 'Screen layout' }];
  const isWay = (v) => SLIDE_WAYS.some(x => x.id === v);
  const SCRIPTURE_ONLY = ['reference', 'translation'];
  const slideKinds = (hide) => (hide || []).filter(k => !SCRIPTURE_ONLY.includes(k));
  // How a screen shows slides, from its own style, with a mood up or not. With none chosen, one with a place of its own for text
  // (an LED strip), or with some of a slide hidden, starts on its own layout.
  function wayFor(words) {
    const w = obj(words);
    return isWay(w.way) ? w.way : w.slideBack ? 'full' : w.plain || w.box || w.place || slideKinds(w.hide).length || (w.off || []).length ? 'screen' : 'design';
  }
  // A screen's text style with that chosen. `plain` and `slideBack` say the same where the choice alone isn't read (display.html).
  // It starts with the whole slide: single layers hidden or shown before are an override of the choice before (owner, 26 Dec 2026).
  function withWay(words, way) {
    const hide = (obj(words).hide || []).filter(k => SCRIPTURE_ONLY.includes(k));
    return Object.assign({}, words, { way, plain: way === 'screen' || undefined, slideBack: way === 'full' || undefined, eyes: undefined, off: undefined, show: undefined, hide: hide.length ? hide : undefined });
  }
  // What an output draws over its theme: the screen's own style, { words, overlay, overlays } (`overlays`: the ones it may
  // show). `members`: the screens it shares a picture with. Null: nothing.
  function outputStyle(settings, id, members) {
    const ids = members || [id], mine = cleanScreenStyles(obj(settings).screenStyles);
    const { words: set, overlay } = sharedStyle(mine, ids), first = ids.find(x => mine[x] && mine[x].overlays);
    const words = wordsHere(set, hasBackground(settings, ids));
    const slides = wayFor(set);
    if (!words && !overlay && !first && slides === 'design') return null;   // as an output starts
    return Object.assign({ overlay, words, slides }, first && { overlays: mine[first].overlays });
  }
  // The backgrounds to put back when a mood, or a part without one, says nothing about a screen's or canvas's picture: what was
  // chosen for it by hand, where something else is up now. One with nothing chosen by hand keeps what it has.
  // `said`: the ids of the screens and canvases whose picture the mood does set.
  function ownBack(settings, ids, said) {
    const s = obj(settings), mine = cleanScreenStyles(s.screenStyles), setup = cleanSetup(s.screenSetup), skip = new Set(said || []);
    const other = (id, now) => mine[id] && mine[id].media && !skip.has(id) && JSON.stringify([mine[id].media.src, mine[id].media.tint || null]) !== JSON.stringify(now ? [now.src, now.tint || null] : null);
    const pick = (list, now) => Object.fromEntries(list.filter(id => other(id, now(id))).map(id => [id, mine[id].media]));
    const canvases = cleanCanvases(s.screenCanvases);
    return { screens: pick(ids, id => (setup[id] || {}).media), canvases: pick(canvases.map(c => c.id), id => canvases.find(c => c.id === id).media) };
  }
  // The ids of the screens and canvases playing a picture of their own now.
  function withPicture(settings) {
    const s = obj(settings), setup = cleanSetup(s.screenSetup);
    return Object.keys(setup).filter(id => setup[id].media).concat(cleanCanvases(s.screenCanvases).filter(c => c.media).map(c => c.id));
  }
  // The overlays a screen may show, of the ones there are.
  const overlaysHere = (items, ids) => (Array.isArray(ids) ? (items || []).filter(o => o && ids.includes(o.id)) : items || []);
  // A mood's "every screen" (the reference app's "every screen plays"): the picture goes on the main background, which every
  // screen follows, with one set of content switches for all. A screen or canvas the mood names has its own instead, or
  // is left as it is (`leave`). Screens added later are covered. Monitors take none of it: callers leave them out of `ids`.
  // Null: a mood that only sets the screens it names.
  function everyRow(mood) {
    const m = obj(mood);
    if (!m.every) return null;
    const e = obj(m.every), bg = obj(m.cells).background;
    return Object.assign({ built: true, every: true, layers: obj(e.layers) }, bg && ['file', 'picture', 'none'].includes(bg.kind) && { media: 'main' });
  }
  // What a mood plays on a canvas: what it says for the canvas, else the picture it gives one of its screens, else null (keeps it).
  function canvasPlay(mood, canvasId, members) {
    const said = obj(obj(mood).canvases)[canvasId];
    if (said && said.leave) return null;
    if (said && said.plays) return said;
    const all = everyRow(mood), main = all && all.media ? { plays: 'main' } : null;
    if (said && said.built) return main;   // set up in the mood with no picture of its own
    const rows = obj(obj(mood).screens), id = (members || []).find(x => rows[x] && rows[x].media !== undefined);
    if (!id) return (members || []).some(x => !(rows[x] && rows[x].leave)) ? main : null;
    return rows[id].media === 'main' ? { plays: 'main' } : { plays: 'media', media: rows[id].media };
  }
  // What a mood does on a canvas whose screens show one picture: its own entry, else (a mood made before they joined) what it
  // says for the first of its screens. Null: the canvas is not in the mood.
  function moodCanvas(mood, a) {
    const said = obj(obj(mood).canvases)[a.canvas.id];
    if (said && said.leave) return null;
    const play = canvasPlay(mood, a.canvas.id, a.members);
    if (said && said.built) return Object.assign({}, said, play);
    const rows = obj(obj(mood).screens), first = a.members.find(id => rows[id] && !rows[id].leave);
    const all = everyRow(mood);
    if (all && !first) {
      if (a.members.every(id => rows[id])) return null;   // each one is left as it is
      const { media, ...rest } = all;
      return Object.assign(rest, play);
    }
    if (!first && !play) return null;
    return Object.assign({ built: true, layers: Object.assign({}, first && rows[first].layers) }, play);
  }
  // What a mood does on one screen, its canvas's entry included. `across` is acrossMap's. Null: not in the mood.
  function moodRow(mood, id, across) {
    const a = across[id];
    if (!a) {
      const own = obj(obj(mood).screens)[id] || null, all = everyRow(mood);
      if (own && own.leave) return null;
      if (!own) return all;
      return all && all.media && own.media === undefined ? Object.assign({}, own, { media: all.media }) : own;
    }
    const c = moodCanvas(mood, a);
    if (!c) return null;
    // `words` and `overlay` are only ever on the row Style this screen builds for a canvas of its own (mood_editor.js).
    return Object.assign({ built: true, layers: c.layers || {} }, c.every && { every: true }, c.words && { words: c.words }, c.overlay && { overlay: c.overlay });
  }
  // Every screen a mood sets when it goes up: { screenId: row }.
  function moodRows(mood, ids, across) {
    const out = Object.fromEntries(Object.entries(obj(obj(mood).screens)).filter(([, r]) => !r.leave));
    ids.forEach(id => { const r = moodRow(mood, id, across); if (r) out[id] = r; });
    return out;
  }
  // Overlays on a canvas keep the size they have on one screen of its height: their width is a share of the width.
  function overlaysAcross(items, width, height) {
    const k = Math.min(1, (16 / 9) / (width / height));
    return (items || []).map(o => Object.assign({}, o, { w: o.w * k }));
  }
  // Every screen on a canvas gets an equal slice, left to right, in list order.
  function split(setup, list, canvasId) {
    const cur = cleanSetup(setup);
    const on = (list || []).filter(sc => cur[sc.id] && cur[sc.id].canvas && cur[sc.id].canvas.id === canvasId);
    on.forEach((sc, n) => { cur[sc.id].canvas.part = slice(n, on.length); });
    return cur;
  }
  // Where the picture sits so this screen's part fills it, for a screen W by H: the whole canvas is drawn at the size
  // that makes the part fill the screen, and moved so the part is in view (the reference's CanvasPartView).
  function partFrame(W, H, part) {
    const p = cleanPart(part);
    const cw = W / Math.max(0.01, p.w), ch = H / Math.max(0.01, p.h);
    return { left: -p.x * cw, top: -p.y * ch, width: cw, height: ch };
  }
  // The order screens sit in the room: screens on a canvas left to right, other audience screens, stage screens, then the
  // feeds (NDI, Syphon, DeckLink). Ties keep the order they were added in. (The reference's roomOrder.)
  function roomOrder(list) {
    const rank = (sc) => {
      if (sc.goes && (sc.goes.type === 'ndi' || sc.goes.type === 'syphon' || sc.goes.type === 'decklink')) return [3, 0];
      if (sc.kind === 'stage') return [2, 0];
      if (sc.canvas) return [0, sc.canvas.part ? sc.canvas.part.x : 0];
      return [1, 0];
    };
    return (list || []).map((sc, i) => ({ sc, i, r: rank(sc) }))
      .sort((a, b) => (a.r[0] !== b.r[0] ? a.r[0] - b.r[0] : a.r[1] !== b.r[1] ? a.r[1] - b.r[1] : a.i - b.i)).map(x => x.sc);
  }
  // The suggestion an easy setup makes: two or more audience screens or walls on no canvas can become one picture.
  // The canvas is as wide as their widths together and as tall as the tallest (1920 by 1080 when a size is unknown).
  function wallFrom(list) {
    const free = (list || []).filter(sc => !sc.canvas && (sc.kind === 'audience' || sc.kind === 'wall') && (!sc.goes || sc.goes.type !== 'ndi'));
    if (free.length < 2) return null;
    return Object.assign({ ids: free.map(sc => sc.id) }, sideBySide(free));
  }
  // Screens side by side at their own sizes, centred top to bottom, so none is stretched: the canvas that fits them and
  // each one's part of it.
  function sideBySide(list) {
    const on = (list || []).filter(Boolean);
    const w = (sc) => (sc.size && sc.size.width) || 1920, h = (sc) => (sc.size && sc.size.height) || 1080;
    const total = on.reduce((n, sc) => n + w(sc), 0), tall = on.length ? Math.max(...on.map(h)) : 1080;
    let x = 0;
    const parts = {};
    on.forEach(sc => { parts[sc.id] = cleanPart({ x: x / total, y: (tall - h(sc)) / 2 / tall, w: w(sc) / total, h: h(sc) / tall }); x += w(sc); });
    return { width: Math.min(MAX_SIDE, Math.max(16, total)), height: Math.min(MAX_SIDE, tall), parts };
  }

  // The size chosen for a new screen: 'own' (the connected screen's), '1920x1080', or 'custom' with its two numbers.
  // Null is the screen's own size; undefined is not a size. A sender (NDI, Syphon) has smaller limits than a display.
  function sizeFor(choice, width, height, sender) {
    if (choice === 'own') return null;
    const [w, h] = choice === 'custom' ? [width, height] : String(choice).split('x');
    const side = (v, lo, hi) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : 0; };
    const W = side(w, sender ? 160 : 16, sender ? 7680 : MAX_SIDE), H = side(h, sender ? 90 : 16, sender ? 4320 : MAX_SIDE);
    return W && H ? { width: W, height: H } : undefined;
  }

  // Where a looping video should be now so every window showing it is in step (the reference shares one player; each
  // output page here plays its own copy, held to the time it was started): seconds into the clip, or null.
  function phaseAt(at, now, duration, rate) {
    if (!(at > 0) || !(duration > 0)) return null;
    const t = ((now - at) / 1000) * (rate > 0 ? rate : 1);
    return t < 0 ? 0 : t % duration;
  }

  // Projectors (or walls) in a row that overlap by `overlap` of a screen's width (the reference's "left of two projectors",
  // for any number): equal parts, each neighbour sharing that much, the shared edges blended. The canvas is as wide as
  // the row less the overlaps. No overlap packs them side by side again and takes the side blends off.
  function blendRow(setup, list, canvasId, overlap) {
    const cur = cleanSetup(setup);
    const on = (list || []).filter(sc => cur[sc.id] && cur[sc.id].canvas && cur[sc.id].canvas.id === canvasId)
      .sort((a, b) => cur[a.id].canvas.part.x - cur[b.id].canvas.part.x);
    const o = num(overlap, 0, 0.5, 0), n = on.length;
    if (!n) return { setup: cur, width: null, height: null };
    if (!o || n < 2) {
      const fit = sideBySide(on);
      on.forEach(sc => { cur[sc.id].canvas.part = fit.parts[sc.id]; cur[sc.id].shape.blend.left = 0; cur[sc.id].shape.blend.right = 0; });
      return { setup: cur, width: fit.width, height: fit.height };
    }
    const span = n - (n - 1) * o;   // the row's width in screens
    const w = 1 / span;
    on.forEach((sc, i) => {
      cur[sc.id].canvas.part = cleanPart({ x: i * (1 - o) * w, y: 0, w, h: 1 });
      cur[sc.id].shape.blend.left = i > 0 ? o : 0;
      cur[sc.id].shape.blend.right = i < n - 1 ? o : 0;
    });
    const sw = (on[0].size && on[0].size.width) || 1920, sh = (on[0].size && on[0].size.height) || 1080;
    return { setup: cur, width: Math.min(MAX_SIDE, Math.round(sw * span)), height: Math.min(MAX_SIDE, sh) };
  }

  // ── Recognising a physical display ──
  // The OS gives a name ("LG TV") and a size, never a serial number. A screen is matched by name and size first, so
  // swapping or re-arranging two different monitors keeps each picture on its own monitor. Two identical monitors
  // cannot be told apart that way; those are matched by the nearest saved position.

  const keyOf = (d) => `${String(d.name || '').trim().toLowerCase()}|${d.width}x${d.height}`;

  // What to remember when a screen is pointed at a detected display.

  // The detected display a saved choice means, or null when it is not connected. `taken` are indexes already given to
  // another screen in this pass.
  function matchDisplay(saved, detected, taken) {
    if (!saved || !Array.isArray(detected)) return null;
    const used = taken || new Set();
    const free = detected.filter(d => !used.has(d.index));
    const dist = (d) => Math.abs(d.left - (saved.left || 0)) + Math.abs(d.top - (saved.top || 0));
    const nearest = (xs) => xs.slice().sort((a, b) => dist(a) - dist(b))[0] || null;
    // Saved before names were kept: same size, nearest position (what the app did until now).
    if (!saved.name && !saved.key) return nearest(free.filter(d => d.width === saved.width && d.height === saved.height));
    return nearest(free.filter(d => keyOf(d) === (saved.key || keyOf(saved))));
  }

  // ── What a screen shows: the app's own defaults ──
  // Every layer is on unless switched off, except Video input (off until switched on) and Alerts (on for a stage monitor,
  // off for an audience screen). This is the rule the output code applies, so what is said here is what goes out.
  const LAYERS = [
    { id: 'bible', name: 'Scripture' }, { id: 'slide', name: 'Slides and songs' }, { id: 'timer', name: 'Timer' },
    { id: 'media', name: 'Media' }, { id: 'overlay', name: 'Overlays' }, { id: 'message', name: 'Alerts' }, { id: 'video', name: 'Video input' },
  ];
  // `waits`: Media is off on this screen until switched on (mediaWaits: keyed, or a background of its own).
  function effectiveLayers(entry, stage, waits = false) {
    const e = obj(entry);
    return { bible: e.bible !== false, slide: e.slide !== false, timer: e.timer !== false, media: waits ? e.media === true : e.media !== false, overlay: e.overlay !== false, message: stage ? e.message !== false : e.message === true, video: e.video === true };
  }
  // A screen keyed over a camera: a key is set for it (For a video mixer). A Stream with no key is a full picture of its own.
  function keyingOn(settings, id) {
    const k = obj(obj(settings).outputKeying)[id];
    return typeof k === 'string' && k !== 'none';
  }
  // Where Media waits to be switched on: a keyed screen (it would hide the camera) and a screen with a background of its
  // own, as an LED wall mostly is (owner, 19 Dec 2026). Picture slides go with Media there.
  function mediaWaits(settings, id) {
    const s = obj(settings);
    return keyingOn(s, id) || !!(cleanSetup(s.screenSetup)[id] || {}).media || !!(cleanScreenStyles(s.screenStyles)[id] || {}).media;
  }
  const layersOn = (screen) => LAYERS.filter(l => screen.shows.layers[l.id]);

  // ── Reading today's settings into one list ──

  // `settings` is the app's settings object; `detected` is list_monitors' answer (or []); `primaryId` the main display's id.
  function fromSettings(settings, detected, primaryId) {
    const s = obj(settings);
    const mons = Array.isArray(detected) ? detected : [];
    const setup = cleanSetup(s.screenSetup);
    const maps = {
      theme: obj(s.outputThemes), layers: obj(s.outputLayers), textOnly: obj(s.outputTextOnly), keying: obj(s.outputKeying),
      fit: obj(s.outputFit), frame: obj(s.outputFrames), look: obj(s.monitorLooks), layout: obj(s.outputLayouts),
    };
    const screenOf = obj(s.outputScreens);
    const taken = new Set();
    const list = [];

    const shows = (id, stage) => ({
      theme: str(maps.theme[id]), layers: effectiveLayers(maps.layers[id], stage, mediaWaits(s, id)), textOnly: maps.textOnly[id] === true, keying: str(maps.keying[id]),
      fit: str(maps.fit[id]), frame: str(maps.frame[id]), monitorLook: str(maps.look[id]), layout: str(maps.layout[id]),
    });
    const add = (base) => {
      const own = setup[base.id] || {};
      const kind = own.kind || base.kind;
      list.push(Object.assign({ shape: own.shape || cleanShape(null), plan: own.plan || null, canvas: own.canvas || null, shows: shows(base.id, base.monitor === true) }, base, { kind }));
    };
    // A display output: points at a physical display when it has been given one.
    const display = (id, name, kind, order, monitor) => {
      const saved = screenOf[id];
      const own = obj(s.outputResolutions)[id];   // a resolution set in Screens wins over the screen's own
      const found = saved ? matchDisplay(saved, mons, taken) : null;
      if (found) taken.add(found.index);
      add({
        id, name: tidy(name, 'Screen'), kind, order, monitor: monitor === true,
        size: own && pixels(own.width) && pixels(own.height) ? { width: pixels(own.width), height: pixels(own.height) }
          : saved ? { width: pixels(saved.width), height: pixels(saved.height) } : { width: null, height: null },
        goes: { type: saved ? 'display' : 'none', display: saved ? { name: String(saved.name || ''), width: saved.width, height: saved.height, left: saved.left, top: saved.top } : null, connected: !!found, index: found ? found.index : null },
      });
    };
    const native = (type, e, order) => add({
      id: String(e.id), name: tidy(e.name, type.toUpperCase()), kind: 'stream', order,
      size: { width: pixels(e.width), height: pixels(e.height) },
      goes: Object.assign({ type, enabled: e.enabled !== false }, type === 'decklink' ? { device: str(e.device), deviceName: str(e.deviceName), mode: str(e.mode), fps: Number(e.fps) || null } : { sourceName: str(e.sourceName) }),
    });

    let order = 0;
    if (primaryId) display(primaryId, s.primaryDisplayName || 'External Display', 'audience', order++);
    (Array.isArray(s.extraDisplays) ? s.extraDisplays : []).forEach(d => { if (d && str(d.id)) display(d.id, d.name, d.kind === 'monitor' ? 'stage' : 'audience', order++, d.kind === 'monitor'); });
    (Array.isArray(s.ndiOutputs) ? s.ndiOutputs : []).forEach(e => { if (e && str(e.id)) native('ndi', e, order++); });
    (Array.isArray(s.syphonOutputs) ? s.syphonOutputs : []).forEach(e => { if (e && str(e.id)) native('syphon', e, order++); });
    (Array.isArray(s.decklinkOutputs) ? s.decklinkOutputs : []).forEach(e => { if (e && str(e.id)) native('decklink', e, order++); });
    return list;
  }

  // ── Questions a page asks ──

  const byId = (list, id) => list.find(x => x.id === id) || null;
  const kindName = (id) => (KINDS.find(k => k.id === id) || KINDS[0]).name;
  const sizeText = (screen) => (screen && screen.size && screen.size.width && screen.size.height ? `${screen.size.width} × ${screen.size.height}` : 'Size follows the display');
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  // "16:9", "32:9" and so on; a shape that is not a tidy ratio is said as a decimal.
  function ratioText(screen) {
    const w = screen && screen.size && screen.size.width, h = screen && screen.size && screen.size.height;
    if (!w || !h) return '';
    const g = gcd(w, h), a = w / g, b = h / g;
    return a <= 64 && b <= 64 ? `${a}:${b}` : `${(w / h).toFixed(2)}:1`;
  }

  // Problems an operator should hear about before service, one line each.
  function check(list) {
    const problems = [];
    const names = new Map();
    list.forEach(sc => {
      const k = sc.name.toLowerCase();
      if (names.has(k)) problems.push(`Two screens are called “${sc.name}”.`);
      names.set(k, true);
      if (sc.goes.type === 'display' && !sc.goes.connected) problems.push(`“${sc.name}” points at a display that is not connected.`);
    });
    const used = new Map();
    list.forEach(sc => {
      if (sc.goes.type === 'display' && sc.goes.connected) {
        const prev = used.get(sc.goes.index);
        if (prev) problems.push(`“${sc.name}” and “${prev}” are on the same display.`);
        used.set(sc.goes.index, sc.name);
      }
    });
    return problems;
  }

  // The patch for settings when a screen's new fields change; everything else is left alone.
  function withSetup(settings, id, change) {
    const cur = cleanSetup(obj(settings).screenSetup);
    const own = cur[id] || { kind: null, shape: cleanShape(null), plan: null, stage: null, canvas: null, media: null, panels: [], wordsPanel: null, mediaAcross: false };
    cur[id] = cleanSetup({ [id]: Object.assign({}, own, change) })[id];
    return cur;
  }

  // An LED wall's pieces put back into one picture, standing where they stood.
  function joinPanels(settings, id) {
    const own = cleanSetup(obj(settings).screenSetup)[id] || {}, at = (own.panels || []).map(p => p.stage).filter(Boolean);
    const x = Math.min(...at.map(s => s.x)), y = Math.min(...at.map(s => s.y));
    const stage = own.stage || (at.length ? { x, y, w: Math.max(...at.map(s => s.x + s.w)) - x } : null);
    return withSetup(settings, id, { panels: [], wordsPanel: null, stage });
  }
  // What kind of screen it is. Anything but an LED wall has no pieces, so its split goes with the old kind.
  function setKind(settings, id, kind) {
    return withSetup(kind === 'wall' ? settings : { screenSetup: joinPanels(settings, id) }, id, { kind });
  }

  // The stage: every screen to scale (one scale for all, so a 20 ft wall and a portrait side screen keep their true
  // proportions), as large as the box allows. Screens go in one row or are split into rows, whichever gives the biggest
  // picture; each row is centred. A screen placed on the stage plan goes by its place left to right; the rest keep list
  // order. items: [{ id, w, h, plan }] -> [{ id, x, y, w, h }].
  function stageLayout(items, width, height, gap) {
    const list = (Array.isArray(items) ? items : []).filter(i => i && i.w > 0 && i.h > 0);
    const W = Number(width), H = Number(height), g = Number.isFinite(Number(gap)) ? Math.max(0, Number(gap)) : 12;
    if (!list.length || !(W > 0) || !(H > 0)) return [];
    const placed = list.every(i => cleanPlan(i.plan));
    const ordered = placed ? list.slice().sort((a, b) => cleanPlan(a.plan).x - cleanPlan(b.plan).x) : list;
    // Every way of breaking the screens into rows, keeping their order (equal-sized rows past ten screens).
    const n = ordered.length;
    const splits = [];
    if (n <= 10) {
      for (let mask = 0; mask < 1 << (n - 1); mask++) {
        const groups = [[ordered[0]]];
        for (let i = 1; i < n; i++) { if (mask & (1 << (i - 1))) groups.push([]); groups[groups.length - 1].push(ordered[i]); }
        splits.push(groups);
      }
    } else {
      for (let rows = 1; rows <= n; rows++) {
        const per = Math.ceil(n / rows), groups = [];
        for (let i = 0; i < n; i += per) groups.push(ordered.slice(i, i + per));
        splits.push(groups);
      }
    }
    let best = null;
    for (const groups of splits) {
      const widthScale = Math.min(...groups.map(r => (W - g * (r.length - 1)) / r.reduce((n, i) => n + i.w, 0)));
      const heightScale = (H - g * (groups.length - 1)) / groups.reduce((n, r) => n + Math.max(...r.map(i => i.h)), 0);
      const scale = Math.min(widthScale, heightScale);
      if (scale > 0 && (!best || scale > best.scale + 1e-9)) best = { scale, groups };
    }
    if (!best) return [];
    const { scale, groups } = best;
    const tall = groups.map(r => Math.max(...r.map(i => i.h)) * scale);
    let y = (H - (tall.reduce((n, t) => n + t, 0) + g * (groups.length - 1))) / 2;
    const out = [];
    groups.forEach((r, k) => {
      let x = (W - (r.reduce((n, i) => n + i.w * scale, 0) + g * (r.length - 1))) / 2;
      r.forEach(i => { out.push({ id: i.id, x, y: y + (tall[k] - i.h * scale) / 2, w: i.w * scale, h: i.h * scale }); x += i.w * scale + g; });
      y += tall[k] + g;
    });
    return out;
  }

  // The stage as placed by hand: every item where it was put, the whole drawn as large as the box allows (W by H, `pad`
  // spare round it). Items not placed yet stand in rows under the others, to the same scale as them. Null while nothing is placed (then
  // stageLayout arranges them). items: [{ id, w, h (pixels), stage }] -> { places: [{ id, x, y, w, h }], k, ox, oy },
  // where a place is ox + units * k.
  function stagePlaces(items, W, H, pad) {
    const list = (Array.isArray(items) ? items : []).filter(i => i && i.w > 0 && i.h > 0);
    if (!list.some(i => cleanStage(i.stage)) || !(W > 0) || !(H > 0)) return null;
    const boxes = [];
    list.forEach(i => { const st = cleanStage(i.stage); if (st) boxes.push({ id: i.id, x: st.x, y: st.y, w: st.w, h: stageHeight(st, i) }); });
    const left = Math.min(...boxes.map(b => b.x)), right = Math.max(...boxes.map(b => b.x + b.w)), gap = 0.05;
    let x = left, y = Math.max(...boxes.map(b => b.y + b.h)) + gap * 2, low = y;   // room for the names over them
    const scales = list.filter(i => i.id !== 'photo' && cleanStage(i.stage)).map(i => cleanStage(i.stage).w / i.w).sort((a, b) => a - b), scale = scales[scales.length >> 1];
    list.forEach(i => {
      if (cleanStage(i.stage)) return;
      const w = scale ? i.w * scale : 0.3, h = w * i.h / i.w;
      if (x > left && x + w > right + 1e-9) { x = left; y = low + gap * 2; }
      boxes.push({ id: i.id, x, y, w, h });
      x += w + gap; low = Math.max(low, y + h);
    });
    const minX = Math.min(...boxes.map(b => b.x)), minY = Math.min(...boxes.map(b => b.y));
    const bw = Math.max(...boxes.map(b => b.x + b.w)) - minX, bh = Math.max(...boxes.map(b => b.y + b.h)) - minY;
    const p = Math.max(0, Number(pad) || 0);
    const k = Math.min((W - p * 2) / bw, (H - p * 2) / bh);
    if (!(k > 0)) return null;
    const ox = (W - bw * k) / 2 - minX * k, oy = (H - bh * k) / 2 - minY * k;
    return { k, ox, oy, places: boxes.map(b => ({ id: b.id, x: ox + b.x * k, y: oy + b.y * k, w: b.w * k, h: b.h * k })) };
  }
  // Where every screen stands on the black floor of Room, Moods and Stage setup: as placed by hand, else in rows. W, H: the part
  // of the floor in view. A room too full to fit at a readable size gets a taller floor, which scrolls. `photo`: the stage photo
  // { w, h } they were placed on, or null. -> { places (the photo's id is 'photo'), fit: { k, ox, oy } or null, height }.
  const FLOOR = { side: 40, top: 12, foot: 40, gap: 48, least: 240 };   // foot: room for the name and the line under a screen
  function floorPlan(items, W, H, photo) {
    const list = Array.isArray(items) ? items : [], all = photo ? list.concat([{ id: 'photo', w: photo.w, h: photo.h, stage: { x: 0, y: 0, w: 1 } }]) : list;
    const at = (height) => {
      const w = W - FLOOR.side * 2, h = height - FLOOR.top - FLOOR.foot, fit = stagePlaces(all, w, h, 0);
      const places = (fit ? fit.places : stageLayout(list, w, h, FLOOR.gap)).map(p => Object.assign({}, p, { x: p.x + FLOOR.side, y: p.y + FLOOR.top }));
      return { places, fit: fit && { k: fit.k, ox: fit.ox + FLOOR.side, oy: fit.oy + FLOOR.top }, height, widest: Math.max(0, ...places.filter(p => p.id !== 'photo').map(p => p.w)) };
    };
    let best = at(H);
    for (let h = H * 1.1; list.length && H > 0 && best.widest < FLOOR.least && h < H * 12; h *= 1.1) { const next = at(h); if (next.widest > best.widest * 1.01) best = next; }
    return { places: best.places, fit: best.fit, height: Math.round(best.height) };
  }
  // The box a screen takes on that floor: its own, its part of a canvas, or the one round its LED pieces. `whole`: the canvas itself.
  function floorSpot(plan, items, id, whole) {
    const boxes = (items || []).map(i => {
      const p = plan.places.find(x => x.id === i.id);
      if (!p) return null;
      if (i.screen) return i.screen.id === id ? p : null;
      const sc = (i.members || []).find(x => x.id === id), part = sc && !whole ? sc.canvas.part : { x: 0, y: 0, w: 1, h: 1 };
      return sc ? { x: p.x + part.x * p.w, y: p.y + part.y * p.h, w: part.w * p.w, h: part.h * p.h } : null;
    }).filter(Boolean);
    if (!boxes.length) return null;
    const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
    return { x, y, w: Math.max(...boxes.map(b => b.x + b.w)) - x, h: Math.max(...boxes.map(b => b.y + b.h)) - y };
  }
  // How much of a screen's caption fits under it without running into the next one: 2 the name and the line under it, 1 the
  // name, 0 neither (a narrow piece). places: [{ id, x, y, w, h }] in pixels -> { id: 0 | 1 | 2 }.
  function captionLines(places) {
    const out = {};
    places.forEach(p => {
      const foot = p.y + p.h;
      const under = places.filter(q => q !== p && q.x < p.x + p.w && q.x + q.w > p.x && q.y >= foot - 2).map(q => q.y - foot);
      const room = Math.min(Infinity, ...under);
      out[p.id] = p.w < 70 || room < 20 ? 0 : room < 38 ? 1 : 2;
    });
    return out;
  }
  // The boxes a dragged rectangle touches (a box whose edge only grazes it counts). rect: two opposite corners
  // { x1, y1, x2, y2 } in any order; boxes: [{ id, x, y, w, h }] -> their ids, in the order given.
  function marqueeHits(rect, boxes) {
    const r = obj(rect), left = Math.min(r.x1, r.x2), right = Math.max(r.x1, r.x2), top = Math.min(r.y1, r.y2), bottom = Math.max(r.y1, r.y2);
    if (![left, right, top, bottom].every(Number.isFinite)) return [];
    return (Array.isArray(boxes) ? boxes : []).filter(b => b && b.x <= right && b.x + b.w >= left && b.y <= bottom && b.y + b.h >= top).map(b => b.id);
  }
  // A name for screens joined into one picture: "Screens 1 + 2" when they share a name that ends in a number, else the
  // names themselves.
  function joinName(names) {
    const list = (Array.isArray(names) ? names : []).map(n => String(n == null ? '' : n).trim()).filter(Boolean);
    const parts = list.map(n => /^(.*?)\s*(\d+)$/.exec(n));
    if (list.length > 1 && parts.every(Boolean) && parts.every(m => m[1] === parts[0][1] && m[1])) return tidy(`${parts[0][1]}s ${parts.map(m => m[2]).join(' + ')}`, 'Screens');
    return tidy(list.join(' + '), 'Screens');
  }
  // Where a box being dragged should land: its edges and centre pulled onto another's within `near` pixels, across and
  // down apart. box: { x, y, w, h }; others: the same. -> { x, y, lines: [{ axis: 'x' | 'y', at }] }.
  function snap(box, others, near) {
    const d = Number.isFinite(Number(near)) ? Number(near) : 6;
    const pick = (axis, pos, size) => {
      let best = null;
      (others || []).forEach(o => {
        const op = axis === 'x' ? o.x : o.y, os = axis === 'x' ? o.w : o.h;
        [op, op + os / 2, op + os].forEach(t => [0, size / 2, size].forEach(off => {
          const gap = Math.abs(pos + off - t);
          if (gap <= d && (!best || gap < best.gap)) best = { gap, pos: t - off, at: t };
        }));
      });
      return best;
    };
    const bx = pick('x', box.x, box.w), by = pick('y', box.y, box.h);
    const lines = [];
    if (bx) lines.push({ axis: 'x', at: bx.at });
    if (by) lines.push({ axis: 'y', at: by.at });
    return { x: bx ? bx.pos : box.x, y: by ? by.pos : box.y, lines };
  }

  // A box on a screen (parts of it, 0 to 1) moved, or sized by one of its handles (`dir`: n, se, w…; '' moves it), by dx, dy.
  // What moves catches on the screen's edges and centre within nearX, nearY → { box, lines } with the lines it caught on.
  function shapeBox(from, dir, dx, dy, nearX, nearY) {
    const least = 0.05, lines = [];
    const catchAt = (points, near) => {
      let best = null;
      points.forEach(p => [0, 0.5, 1].forEach(at => { const gap = Math.abs(p - at); if (gap <= near && (!best || gap < best.gap)) best = { gap, by: at - p, at }; }));
      return best;
    };
    const along = (axis, pos, size, d, low, high, near) => {
      const done = (hit) => { if (hit) lines.push({ axis, at: hit.at }); return hit ? hit.by : 0; };
      if (!dir) { const p = Math.max(-0.5, Math.min(1, pos + d)); return [p + done(catchAt([p, p + size / 2, p + size], near)), size]; }
      if (low) { const end = pos + size, p = Math.max(-0.5, Math.min(end - least, pos + d)), hit = catchAt([p], near); return hit && hit.at <= end - least ? (done(hit), [hit.at, end - hit.at]) : [p, end - p]; }
      if (high) { const end = Math.min(pos + 1.5, Math.max(pos + least, pos + size + d)), hit = catchAt([end], near); return hit && hit.at >= pos + least ? (done(hit), [pos, hit.at - pos]) : [pos, end - pos]; }
      return [pos, size];
    };
    const [x, w] = along('x', from.x, from.w, dx, dir.includes('w'), dir.includes('e'), nearX);
    const [y, h] = along('y', from.y, from.h, dy, dir.includes('n'), dir.includes('s'), nearY);
    return { box: { x, y, w, h }, lines };
  }

  // ── Looks across the room ──
  // A Look (the Director's Looks, settings.directorLooks) says which layers are on. Every screen follows it unless its
  // own row says otherwise; a stage monitor keeps its own unless told. settings.screenLayouts holds only the exceptions:
  // { [layoutId]: { [screenId]: preset } }.
  const LAYOUT_KEYS = ['bible', 'slide', 'media', 'timer', 'video'];
  const PRESETS = [
    { id: 'follow', name: 'Follows the look' },
    { id: 'keep', name: 'Keeps its own' },
    { id: 'all', name: 'Everything' },
    { id: 'words', name: 'Words only' },
    { id: 'media', name: 'Media only' },
    { id: 'off', name: 'Nothing' },
  ];
  const PRESET_IDS = PRESETS.map(p => p.id);
  const ON = {
    all: { bible: true, slide: true, media: true, timer: true, video: true },
    words: { bible: true, slide: true, media: false, timer: true, video: false },
    media: { bible: false, slide: false, media: true, timer: false, video: false },
    off: { bible: false, slide: false, media: false, timer: false, video: false },
  };
  const presetDefault = (screen) => (screen && screen.kind === 'stage' ? 'keep' : 'follow');
  function presetFor(map, layoutId, screen) {
    const p = map && map[layoutId] && map[layoutId][screen.id];
    return PRESET_IDS.includes(p) ? p : presetDefault(screen);
  }
  // The layers a screen gets from a Look, or null: the screen is left as it is.
  function layoutLayers(preset, layout) {
    if (preset === 'keep') return null;
    if (preset === 'follow') {
      const l = (layout && layout.layers) || {};
      const out = {}; LAYOUT_KEYS.forEach(k => { out[k] = l[k] !== false; }); return out;
    }
    return Object.assign({}, ON[preset] || ON.all);
  }
  // In words, for the row: "Everything", "Words only", "Scripture, Media"...
  function layersText(layers) {
    if (!layers) return 'Kept as it is';
    const hit = Object.keys(ON).find(k => LAYOUT_KEYS.every(x => !!layers[x] === ON[k][x]));
    if (hit) return PRESETS.find(p => p.id === hit).name;
    const names = { bible: 'Scripture', slide: 'Slides', media: 'Media', timer: 'Timer', video: 'Video' };
    return LAYOUT_KEYS.filter(k => layers[k]).map(k => names[k]).join(', ');
  }
  // The exceptions map with one row changed: the default is not stored, a Look with no exceptions is dropped.
  function withPreset(map, layoutId, screen, preset) {
    const next = {};
    Object.keys(obj(map)).forEach(id => { next[id] = Object.assign({}, map[id]); });
    const row = next[layoutId] || {};
    if (!PRESET_IDS.includes(preset) || preset === presetDefault(screen)) delete row[screen.id]; else row[screen.id] = preset;
    if (Object.keys(row).length) next[layoutId] = row; else delete next[layoutId];
    return next;
  }

  // Has the layer words typed into it: its own text, or an imported box's paragraphs.
  const typed = (l) => (l.type === 'text' ? !!String(l.customText || '').trim() : ((l.text || {}).paragraphs || []).some(p => (p.runs || []).some(r => String(r.t || '').trim())));
  // A design's trimmings, no words to read: a big word cropped on purpose, a line run up the slide's side.
  const isTrim = (l) => !!l.decor || Math.abs(Number(l.rotation) || 0) % 180 === 90;
  // A slide with several text boxes of its own (a title, a prayer, its reference) in a screen's text area: they go there
  // as one block of words, as a scripture and its reference do: in reading order, at their own sizes, made smaller together only
  // when the block is too tall (layer_geometry.js flowTexts lays it out from `flow`); the design's trimmings are left out.
  // When the main words sit on a card or a small picture, or the design has trimmings round them, the boxes are moved
  // and scaled together instead, as designed.
  // Returns a Map of layer to moved layer (null: left out), or null when the slide is not one of these.
  // Boxes side by side (a verse's number beside it, two columns) stay side by side in a text area: each goes to its own share of
  // it, however wide or low the area is, its words sized for that share (layer_geometry.js clearTexts makes them fit). Returns
  // the moved layers, or null when the boxes run down the slide.
  function boxesBeside(own, area, place, W, H) {
    const box = (l) => { const x = Math.max(0, l.pos.x), y = Math.max(0, l.pos.y); return { x, y, w: Math.min(W, l.pos.x + l.pos.w) - x, h: Math.min(H, l.pos.y + l.pos.h) - y }; };
    const boxes = own.map(box), short = own.map(l => String(l.customText).length <= 40 && !String(l.customText).includes('\n'));
    const apart = (a, b) => (a.x + a.w <= b.x + W * 0.02 || b.x + b.w <= a.x + W * 0.02) && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) >= Math.min(a.h, b.h) * 0.6;
    if (boxes.some(b => b.w <= 0 || b.h <= 0) || !boxes.some((a, i) => boxes.some((b, k) => k > i && !(short[i] && short[k]) && apart(a, b)))) return null;
    const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
    const kx = area.w / (Math.max(...boxes.map(b => b.x + b.w)) - x), ky = area.h / (Math.max(...boxes.map(b => b.y + b.h)) - y), k = Math.sqrt(kx * ky);
    return own.map((l, i) => {
      const n = Object.assign({}, l, { within: place, pos: { x: Math.round(area.x + (boxes[i].x - x) * kx), y: Math.round(area.y + (boxes[i].y - y) * ky), w: Math.round(boxes[i].w * kx), h: Math.round(boxes[i].h * ky) } });
      n.font = Object.assign({}, l.font, l.font && l.font.size && { size: Math.round(l.font.size * k) }, l.font && l.font.letterSpacing && { letterSpacing: l.font.letterSpacing * k });
      n.customText = joined(l.customText);
      delete n.follows;
      return n;
    });
  }
  const SMALLEST = 34;   // of 1080: a designed slide's small lines get no smaller in a text area
  // A line broken mid-sentence was broken for the slide's width.
  const joined = (text) => String(text).replace(/[ \t]*\n[ \t]*(?=\p{Ll})/gu, ' ');
  // How tall a text box is: one as tall as its words keeps no height of its own, so its lines are counted.
  function textTall(l) {
    if (l.pos.h > 0) return l.pos.h;
    const f = l.font || {}, size = f.size || 60, across = Math.max(1, Math.floor(l.pos.w / (size * 0.5)));
    return String(l.customText || '').split('\n').reduce((n, t) => n + Math.max(1, Math.ceil(t.length / across)), 0) * size * (f.lineHeight || 1.2);
  }
  function groupInto(layers, area, W, H) {
    const there = layers.filter(l => l && l.visible !== false && l.pos);
    if (layers.some(l => l && l.visible !== false && (l.type === 'text' || l.type === 'pp') && l.binding === 'verse')) return null;
    const own = there.filter(l => (l.type === 'text' || l.type === 'pp') && !TIMER_BINDINGS.test(l.binding || '') && l.binding !== 'reference' && l.binding !== 'verse_translated' && typed(l));
    if (own.length < 2) return null;
    const holds = (p, q) => { const x = q.x + q.w / 2, y = q.y + q.h / 2; return x >= p.x && x <= p.x + p.w && y >= p.y && y <= p.y + p.h; };
    const behind = there.filter(l => !own.includes(l) && ['image', 'background', 'pp'].includes(l.type) && !(l.pos.w >= W * 0.95 && l.pos.h >= H * 0.95) && own.some(t => holds(l.pos, t.pos)));
    const place = { x: area.x / W, y: area.y / H, w: area.w / W, h: area.h / H };
    // The main words are the longest; what is faint beside them (a ghosted number, a footer) is the design's trimmings.
    const opacity = (l) => (l.opacity == null ? 100 : l.opacity), sizeOf = (l) => (l.font && l.font.size) || 0;
    const main = own.filter(l => opacity(l) >= 30 && !isTrim(l)).sort((a, b) => String(b.customText || '').length - String(a.customText || '').length)[0];
    const onPlate = (t) => behind.some(p => holds(p.pos, t.pos));
    const head = own.find(l => l.id === 'ss-headline');
    if (head) {
      const all = own.filter(l => !isTrim(l)).concat(behind).map(l => l.pos), span = (at, size) => Math.max(...all.map(p => p[at] + p[size])) - Math.min(...all.map(p => p[at]));
      if ((area.h < H / 2 && !onPlate(head)) || Math.min(area.w / span('x', 'w'), area.h / span('y', 'h')) < 0.75) return sermonInto(own, there, onPlate, area, place, W, H);
    }
    if (main && !own.some(isTrim) && own.every(l => l.type === 'text') && behind.every(l => l.type === 'background') && !onPlate(main)) {
      const faint = (l) => l !== main && (opacity(l) < 30 || (opacity(l) < 70 && sizeOf(l) < sizeOf(main) * 0.4));
      const mid = (l) => l.pos.y + l.pos.h / 2, short = (l) => l !== main && String(l.customText).length <= 40 && !String(l.customText).includes('\n');
      const rows = [];   // short texts side by side (two references) share a line
      own.filter(l => !faint(l)).sort((a, b) => mid(a) - mid(b) || a.pos.x - b.pos.x).forEach((l) => {
        const last = rows[rows.length - 1];
        if (last && short(l) && last.every(short) && Math.abs(mid(last[0]) - mid(l)) < Math.min(last[0].pos.h, l.pos.h) / 2) last.push(l); else rows.push([l]);
      });
      const out = new Map();
      own.concat(there.filter(l => l.type === 'background' && l.role !== 'backdrop' && !(l.pos.w >= W * 0.95 && l.pos.h >= H * 0.95))).forEach(l => out.set(l, null));   // left out, shapes with them
      const shown = own.filter(l => !faint(l)), beside = boxesBeside(shown, area, place, W, H);
      if (beside) { shown.forEach((l, i) => out.set(l, beside[i])); return out; }
      rows.forEach((row, n) => {
        const l = row[0], text = row.sort((a, b) => a.pos.x - b.pos.x).map(x => x.customText).join('  ·  ');
        const made = Object.assign({}, l, { pos: { x: Math.round(area.x), y: Math.round(area.y), w: Math.round(area.w), h: Math.round(area.h) }, within: row.length > 1 || l.flow !== undefined ? place : Object.assign({ own: { w: l.pos.w / W, h: l.pos.h / H } }, place), flow: n,
          customText: joined(text) }, main.align && { align: main.align }, onPlate(l) && { color: main.color });
        // Small lines are sized for a slide read up close: in an area they are as big as a scripture's reference.
        if (made.font && sizeOf(l) < sizeOf(main) * 0.42) made.font = Object.assign({}, made.font, { size: Math.round(sizeOf(main) * 0.42) });
        delete made.follows;
        out.set(l, made);
      });
      return out;
    }
    // The words fill the area; the trimmings keep their place around them (church, 25 Dec 2026: counted in, they made the words tiny).
    const words = own.filter(l => !isTrim(l)), all = (words.length ? words : own).concat(behind).map(l => Object.assign({}, l.pos, { h: textTall(l) }));
    const x = Math.min(...all.map(p => p.x)), y = Math.min(...all.map(p => p.y));
    const w = Math.max(...all.map(p => p.x + p.w)) - x, h = Math.max(...all.map(p => p.y + p.h)) - y;
    if (!(w > 0 && h > 0)) return null;
    const k = Math.min(area.w / w, area.h / h);
    const dx = area.x + (area.w - w * k) / 2, dy = area.y + (area.h - h * k) / 2;
    const moved = new Map();
    own.concat(behind).forEach((l) => {
      const n = Object.assign({}, l, { pos: { x: Math.round(dx + (l.pos.x - x) * k), y: Math.round(dy + (l.pos.y - y) * k), w: Math.round(l.pos.w * k), h: Math.round(l.pos.h * k) } });
      if (!isTrim(l)) n.within = place;   // its words stay in the area (layer_geometry.js clearTexts)
      if (l.type === 'text') n.font = Object.assign({}, l.font, l.font && l.font.size && { size: Math.max(Math.round(l.font.size * k), !isTrim(l) && own.some(isTrim) ? Math.min(l.font.size, SMALLEST) : 0) }, l.font && l.font.letterSpacing && { letterSpacing: l.font.letterSpacing * k });
      if (l.type === 'pp') n.slideSize = Object.assign({}, l.slideSize, { h: ((l.slideSize && l.slideSize.h) || H) / k });   // pp_render.js sizes its text by this
      if (l.radius) n.radius = l.radius * k;
      delete n.follows;
      moved.set(l, n);
    });
    return moved;
  }
  // A sermon slide in a low or narrow area (a strip across an LED wall): its design would be too small to read there, so its words go
  // in the area as big as they fit, in its own lettering, without what is drawn around them (church, 25 Dec 2026).
  function sermonInto(own, there, onPlate, area, place, W, H) {
    const out = new Map(own.concat(there.filter(l => ['background', 'image'].includes(l.type) && l.role !== 'backdrop' && !(l.pos.w >= W * 0.95 && l.pos.h >= H * 0.95))).map(l => [l, null]));
    const head = own.find(l => l.id === 'ss-headline'), size = (head.font && head.font.size) || 100;
    sermonRows(wordRows(own, {}, H), '').forEach((r, n) => {
      const share = r.part === 'heading' ? 0.5 : r.part === 'from' ? 0.4 : 0;
      // Dark words were on a card, which stays behind.
      const dark = onPlate(r.l) && HEX.test(r.l.color || '') && MC.contrast(r.l.color, '#ffffff') > 4.5;
      const made = Object.assign({}, r.l, { customText: joined(r.text), pos: { x: Math.round(area.x), y: Math.round(area.y), w: Math.round(area.w), h: Math.round(area.h) }, within: place, flow: n,
        align: head.align || 'center', rotation: 0, font: Object.assign({}, r.l.font, share && { size: Math.round(size * share) }) }, dark && { color: '#ffffff' });
      delete made.follows;
      out.set(r.l, made);
    });
    return out;
  }
  // A slide's layers on a screen that has a background of its own: what fills the slide behind its words (a picture, a loop of
  // pictures, motion graphics, a ProPresenter media element) is the slide's background, and would cover the screen's.
  // A slide with no words to show (a flyer) keeps it: there the picture is what the slide says. Pictures over the words stay.
  // `words`: { verse, reference, translated }. `off`: the ids this slide hides. `dropAll`: leave the picture out even where no words
  // are left to show: the slide has words that this screen hides (it is no flyer), or pictures wait for Media here (owner, 19 Dec 2026).
  function withoutBackdrop(layers, words, W, H, off, dropAll = false) {
    const said = { verse: words.verse, reference: words.reference, verse_translated: words.translated };
    const seen = (l) => l && l.visible !== false && !(off || []).includes(l.id);
    // Words filled in from the slide, or typed into the layer itself: `customText`, or an imported box's own paragraphs.
    const hasWords = (l) => (l.type === 'text' || l.type === 'pp') && !!(l.binding in said ? said[l.binding] : !TIMER_BINDINGS.test(l.binding || '') && typed(l));
    const covers = (l) => ['image', 'image-cycle', 'motion', 'pp'].includes(l.type) && (!l.pos || (l.pos.w >= W * 0.95 && l.pos.h >= H * 0.95));
    const first = layers.findIndex(l => seen(l) && hasWords(l));
    if (first < 0) return dropAll ? layers.filter(l => !l || !covers(l)) : layers;
    return layers.map((l, i) => {
      if (!l || i > first || !covers(l)) return l;
      return l.type === 'pp' && hasWords(l) ? Object.assign({}, l, { fill: { enable: false } }) : null;   // the words' own box: only its fill goes
    }).filter(Boolean);
  }

  // The picture in a layer: its file, and whether it fills the slide.
  const pictureSrc = (l) => (l.type === 'image' ? l.src : l.type === 'pp' && l.fill && l.fill.enable && l.fill.media ? l.fill.media.src : '') || '';
  const fillsSlide = (l, W, H) => !l.pos || (l.pos.x <= W * 0.05 && l.pos.y <= H * 0.05 && l.pos.x + l.pos.w >= W * 0.95 && l.pos.y + l.pos.h >= H * 0.95);
  const solid = (l) => l.opacity == null || l.opacity >= (l.type === 'pp' ? 0.95 : 95);
  const shownIn = (l, style) => l && l.visible !== false && !(((style || {})[l.id] || {}).visible === false);
  // A slide with a picture filling it: it covers the media under it, also where a screen leaves that picture out for its own background.
  function fullPicture(look, style, W, H) {
    return (((look || {}).layers) || []).some(l => shownIn(l, style) && pictureSrc(l) && solid(l) && fillsSlide(l, W, H));
  }
  // Words under a photo that fills the slide (a flyer with its text typed beneath) are seen on no screen, so a screen that moves or
  // keeps only the words must not bring them up. A JPEG only: a PNG there may be a see-through frame. Returns { look, words }:
  // `words` false when none are left to see, and the slide is its picture.
  function withoutBuried(look, style, W, H) {
    const layers = ((look || {}).layers) || [];
    const top = layers.reduce((at, l, i) => (shownIn(l, style) && /\.jpe?g(\?|$)/i.test(pictureSrc(l)) && solid(l) && !l.rotation && fillsSlide(l, W, H) ? i : at), -1);
    const isWords = (l) => l && (l.type === 'text' || (l.type === 'pp' && (typed(l) || l.binding === 'verse'))) && !TIMER_BINDINGS.test(l.binding || '');
    if (top < 0 || !layers.some((l, i) => i < top && isWords(l))) return { look, words: true };
    const left = layers.filter((l, i) => i > top || !isWords(l));
    return { look: Object.assign({}, look, { layers: left }), words: left.some(l => shownIn(l, style) && isWords(l)) };
  }

  // A theme's words over a screen's own background, which takes the place of the theme's (its panels and shapes too, so the
  // colour the words had for those no longer counts). `over` (mood_colors.js overOf): 'white' for a picture in the mood's
  // colours, where all the words are white; its average colour, where only dark words too close to it turn white; null: as
  // the theme has them. A colour picked for the screen or the mood is laid on after (styleLook). Words on a picture of the
  // theme's own keep their colour.
  function wordsOver(look, over, W, H) {
    if (!over || !look || !Array.isArray(look.layers)) return look;
    const plates = look.layers.filter(l => l && l.type === 'image' && !l.beside && l.visible !== false && l.pos && !(l.pos.w >= W * 0.95 && l.pos.h >= H * 0.95));
    const onPlate = (p) => p && plates.some(l => { const x = p.x + p.w / 2, y = p.y + p.h / 2; return x >= l.pos.x && x <= l.pos.x + l.pos.w && y >= l.pos.y && y <= l.pos.y + l.pos.h; });
    const lost = (l) => HEX.test(l.color || '') && (!l.colorFill || l.colorFill === 'solid') && MC.contrast(l.color, over) < 3 && MC.contrast('#ffffff', over) > 3;
    return Object.assign({}, look, { layers: look.layers.map((l) => {
      if (!l || l.type !== 'text' || TIMER_BINDINGS.test(l.binding || '') || onPlate(l.pos) || (over !== 'white' && !lost(l))) return l;
      const n = Object.assign({}, l, { color: '#ffffff' });
      delete n.colorFill;
      return n;
    }) });
  }
  // A theme that keeps its words to one side does it to clear the picture on the other. On a screen with a background of its own
  // that picture is gone, so the words go to the middle (owner, 23 Dec 2026). Left as they are: a theme with no picture, one with
  // words of its own or anything else beside them, and words already across most of the slide.
  // A flyer: a picture that takes up most of the slide, added to it by hand, or in an imported deck with no words left to see but its
  // own. It goes up whole wherever slides do. A theme's own picture is a background.
  const ADDED = /^(image|picture)-/;
  const isWordsOn = (l, own) => shownIn(l, own) && (l.type === 'text' || l.type === 'pp') && !TIMER_BINDINGS.test(l.binding || '') && (['verse', 'reference', 'verse_translated'].includes(l.binding) || typed(l));
  function isFlyer(look, style, W, H) {
    if ((style || {}).__short) return false;   // it has words of its own for a screen's layout
    const own = style || {}, added = own.__customLayers || [], seen = (withoutBuried(look, own, W, H).look || {}).layers || [];
    const wordless = !seen.concat(added).some(l => isWordsOn(l, own));
    return seen.concat(added).some((l) => {
      if (!shownIn(l, own) || !pictureSrc(l) || !solid(l) || !(l.type === 'pp' ? wordless : ADDED.test(l.id))) return false;
      const p = (own[l.id] && own[l.id].pos) || l.pos;
      return !p || p.w >= W * 0.9 || p.h >= H * 0.9;
    });
  }
  // A slide as designed, without its background, to go over the screen's: { look, style }. What fills the slide goes, and a panel from
  // its top to its bottom; cards, bars, small pictures and flyers stay. Dark text that would be lost on `over` turns white, but not on a card.
  function withoutBack(look, style, over, W, H) {
    const own = style || {}, layers = ((look || {}).layers) || [], posOf = (l) => (own[l.id] && own[l.id].pos) || l.pos;
    const fills = (l) => { const p = posOf(l); return !p || (p.w >= W * 0.95 && p.h >= H * 0.95); };
    const covers = (l) => shownIn(l, own) && ['image', 'image-cycle', 'motion', 'pp'].includes(l.type) && !ADDED.test(l.id) && fills(l);
    const panel = (l) => { const p = posOf(l); return l.type === 'background' && (l.role === 'backdrop' || fills(l) || (p.h >= H * 0.95 && p.w >= W * 0.1)); };
    const isWords = (l) => isWordsOn(l, own);
    const first = layers.findIndex(isWords), pictures = layers.concat(own.__customLayers || []).filter(l => shownIn(l, own) && pictureSrc(l));
    // With no words, the one picture is the slide itself; the lowest of several is behind the others.
    const behind = (l, i) => covers(l) && (first >= 0 ? i <= first : pictures.length > 1 && l === pictures[0]);
    const left = layers.map((l, i) => {
      if (!l || panel(l)) return null;
      if (!behind(l, i)) return l;
      return l.type === 'pp' && isWords(l) ? Object.assign({}, l, { fill: { enable: false } }) : null;
    }).filter(Boolean);
    const plates = left.concat(own.__customLayers || []).filter(l => shownIn(l, own) && ['image', 'background'].includes(l.type) && posOf(l) && (l.opacity == null || l.opacity >= 50) && !['none', 'transparent'].includes(l.fill)).map(posOf);
    // On a card: the middle of the words, not of their box, which can run on under a picture beside them.
    const onPlate = (l) => {
      const p = posOf(l), font = Object.assign({}, l.font, (own[l.id] || {}).font), align = (own[l.id] || {}).align || l.align;
      if (!p) return false;
      const w = Math.min(p.w, (String(l.customText || '').length * (font.size || 60) * 0.5) || p.w);
      const x = align === 'left' ? p.x + w / 2 : align === 'right' ? p.x + p.w - w / 2 : p.x + p.w / 2, y = p.y + p.h / 2;
      return plates.some(q => x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h);
    };
    const next = Object.assign({}, own);
    delete next.bgMedia;
    const seen = (l) => {
      const set = own[l.id] || {}, color = set.color || l.color, fill = set.colorFill || (set.color ? 'solid' : l.colorFill);
      if (!over || l.type !== 'text' || l.decor || !HEX.test(color || '') || (fill && fill !== 'solid') || onPlate(l)) return l;
      if (!(over === 'white' ? MC.contrast(color, '#ffffff') > 4.5 : MC.contrast(color, over) < 3 && MC.contrast('#ffffff', over) > 3)) return l;
      if (set.color) next[l.id] = Object.assign({}, set, { color: '#ffffff' });
      return Object.assign({}, l, { color: '#ffffff' });
    };
    const out = left.map(seen);
    if (own.__customLayers) next.__customLayers = own.__customLayers.map(l => (l ? seen(l) : l));
    const gone = layers.filter(l => l && panel(l) && shownIn(l, own));
    return slideCentred({ look: Object.assign({}, look, { layers: out }), style: next }, gone, posOf, W);
  }
  // Words kept to one side to leave room for a picture or a panel (the Burst themes) go to the middle once it is gone, as
  // wordsCentred does for scripture. Everything left moves together, so the slide keeps its arrangement.
  function slideCentred(made, gone, posOf, W) {
    if (!gone.some(l => l.type === 'background' && l.src)) return made;
    const { look, style } = made, added = style.__customLayers || [];
    const seen = look.layers.concat(added).filter(l => l && shownIn(l, style));
    if (!seen.length || !seen.every(posOf) || !seen.some(l => l.type === 'text')) return made;
    const left = Math.min(...seen.map(l => posOf(l).x)), right = Math.max(...seen.map(l => posOf(l).x + posOf(l).w));
    const by = Math.round(W / 2 - (left + right) / 2);
    if (right - left > W * 0.65 || Math.abs(by) < W * 0.02) return made;
    const across = (l) => (l && l.pos ? Object.assign({}, l, { pos: Object.assign({}, l.pos, { x: l.pos.x + by }) }) : l);
    const next = Object.assign({}, style);
    look.layers.concat(added).forEach((l) => { if (l && style[l.id] && style[l.id].pos) next[l.id] = across(style[l.id]); });
    if (style.__customLayers) next.__customLayers = added.map(across);
    const themed = (l) => (l && l.type === 'text' && ['verse', 'reference'].includes(l.binding) ? Object.assign({}, l, { align: 'center' }) : l);
    return { look: Object.assign({}, look, { layers: look.layers.map(l => themed(across(l))) }), style: next };
  }
  // One slide as a screen draws it over a background, for the previews (display.html buildLayerDOM is the output's own):
  // { look, style, verse, back }. `back`: with its own background. `theme`: the screen's; `over`: what the background asks of the words.
  function slideOver(slide, way, words, theme, over, W, H) {
    const made = { look: slide.look || theme, style: slide.style || {}, verse: slide.verseText || '' };
    const as = way === 'screen' && isFlyer(made.look, made.style, W, H) ? 'design' : way;
    if (as === 'screen') {
      const bare = wordsOnly({ look: made.look, style: made.style, verse: made.verse, reference: slide.referenceText, translated: slide.translatedText }, theme, words, W, H);
      if (bare) return { look: styleLook(wordsOver(bare.look, over, W, H), words, W, H, true, false, bare.style), style: bare.style, verse: bare.verse, back: false };
    }
    const next = as === 'full' ? made : withoutBack(withoutBuried(made.look, made.style, W, H).look, made.style, over, W, H), eyes = eyesOnly(words), wordless = !made.verse.trim();
    const style = next.style.__customLayers ? Object.assign({}, next.style, { __customLayers: styleAdded(next.style.__customLayers, eyes, wordless) }) : next.style;
    return { look: styleLook(next.look, eyes, W, H, true, wordless, style), style, verse: made.verse, back: as === 'full' };
  }
  // A screen's words style for a slide that keeps its own formatting: only what this screen hides or shows, not how its text looks.
  function eyesOnly(words) {
    const w = obj(words), out = {};
    const hide = slideKinds(w.hide);
    if (hide.length) out.hide = hide;
    if (w.show) out.show = w.show;
    const off = (w.off || []).filter(k => k !== 'backdrop');
    if (off.length) out.off = off;
    return Object.keys(out).length ? out : null;
  }
  function wordsCentred(look, W, H) {
    const seen = ((look || {}).layers || []).filter(l => l && l.visible !== false);
    const words = seen.filter(l => l.type === 'text');
    if (!words.length || !words.every(l => l.pos && ['verse', 'reference'].includes(l.binding)) || seen.some(l => l.type !== 'text' && l.type !== 'background')) return look;
    if (!seen.some(l => l.type === 'background' && l.src)) return look;
    const left = Math.min(...words.map(l => l.pos.x)), right = Math.max(...words.map(l => l.pos.x + l.pos.w));
    const by = Math.round(W / 2 - (left + right) / 2);
    if (right - left > W * 0.65 || Math.abs(by) < W * 0.02) return look;
    return Object.assign({}, look, { layers: look.layers.map(l => (words.includes(l) ? Object.assign({}, l, { align: 'center', pos: Object.assign({}, l.pos, { x: l.pos.x + by }) }) : l)) });
  }

  // ── A screen's own style (Style this screen): a shade over its background and the style of its words ──
  // The theme stays the screen's own (Screens → Room); a screen can lay a tint over its video and restyle the words: font,
  // size, colour, case, and where they sit (the top quarter keeps them clear of the preacher's head). A mood never does.
  const HEX = /^#[0-9a-f]{6}$/i;
  // The shade over a background. Not the overlays in Settings.
  const OVERLAYS = [
    { id: 'none', name: 'None' },
    { id: 'tint', name: 'Tint' },
    { id: 'fade', name: 'Fade from the bottom' },
    { id: 'top', name: 'Fade from the top' },
    { id: 'vignette', name: 'Dark edges' },
  ];
  const PLACES = [
    { id: 'theme', name: 'Where the theme puts them' },
    { id: 'upper', name: 'Top quarter' },
    { id: 'top', name: 'Top' },
    { id: 'middle', name: 'Middle' },
    { id: 'lower', name: 'Lower half' },
    { id: 'bottom', name: 'Bottom' },
  ];
  // Where each place puts the words, as parts of the screen: [top, bottom].
  const PLACE_BAND = { upper: [0.03, 0.25], top: [0.05, 0.36], middle: [0.3, 0.7], lower: [0.55, 0.9], bottom: [0.7, 0.95] };
  const ALIGNS = ['left', 'center', 'right'];
  function cleanShade(raw) {
    const o = obj(raw);
    if (!OVERLAYS.some(x => x.id === o.kind) || o.kind === 'none') return null;
    return { kind: o.kind, color: HEX.test(o.color) ? o.color.toLowerCase() : '#000000', opacity: Math.round(num(o.opacity, 0, 100, 50)) };
  }
  // Only what was set is kept: anything left out is the theme's own.
  // Extra text areas beside the verse or song: what each shows and its box, as parts of the screen. One each of the
  // reference, the countdown and the time; as many lines of text of its own as fit (6 areas in all).
  const AREA_SHOWS = [{ id: 'timer', name: 'Countdown' }, { id: 'clock', name: 'Time of day' }, { id: 'reference', name: 'Reference' }, { id: 'text', name: 'Your own text' }];
  const AREA_BOX = { timer: { x: 0.78, y: 0.04, w: 0.19, h: 0.12 }, clock: { x: 0.03, y: 0.04, w: 0.19, h: 0.12 }, reference: { x: 0.06, y: 0.86, w: 0.88, h: 0.09 }, text: { x: 0.2, y: 0.88, w: 0.6, h: 0.08 } };
  function cleanBox(raw) {
    const b = obj(raw);
    if (!['x', 'y', 'w', 'h'].every(k => b[k] !== null && Number.isFinite(Number(b[k])))) return null;
    return { x: round4(num(b.x, -0.5, 1, 0)), y: round4(num(b.y, -0.5, 1, 0)), w: round4(num(b.w, 0.02, 1, 1)), h: round4(num(b.h, 0.02, 1, 1)) };
  }
  function cleanAreas(raw) {
    const seen = new Set(), out = [];
    (Array.isArray(raw) ? raw : []).map(obj).forEach((a) => {
      if (!AREA_BOX[a.shows] || (a.shows !== 'text' && seen.has(a.shows)) || out.length >= 6) return;
      seen.add(a.shows);
      out.push(Object.assign({ shows: a.shows, box: cleanBox(a.box) || Object.assign({}, AREA_BOX[a.shows]) },
        a.off === true && { off: true },   // hidden, its place kept
        a.shows === 'text' && { text: typeof a.text === 'string' ? a.text.slice(0, 200) : '' },
        HEX.test(a.color) && { color: a.color.toLowerCase() }, ALIGNS.includes(a.align) && { align: a.align }));
    });
    return out;
  }
  // The areas an output draws, in the font its words have.
  function areasOf(style) {
    const w = obj(obj(style).words), areas = cleanAreas(w.areas).filter(a => !a.off);
    return areas.map(a => (w.font ? Object.assign(a, { font: w.font }) : a));
  }
  function cleanWords(raw) {
    const w = obj(raw), out = {};
    if (typeof w.font === 'string' && w.font.trim() && w.font.length <= 60) out.font = w.font.trim();
    if (w.size !== undefined && Number.isFinite(Number(w.size))) out.size = Math.round(num(w.size, 40, 250, 100));
    if (HEX.test(w.color)) out.color = w.color.toLowerCase();
    if ([300, 400, 500, 600, 700, 800, 900].includes(w.weight)) out.weight = w.weight;
    if (w.upper === true || w.upper === false) out.upper = w.upper;
    if (ALIGNS.includes(w.align)) out.align = w.align;
    if (PLACES.some(p => p.id === w.place) && w.place !== 'theme') out.place = w.place;
    if (w.shadow === true || w.shadow === false) out.shadow = w.shadow;
    // The text box, as parts of the screen (0 to 1), so it fits a screen of any size.
    const b = cleanBox(w.box);
    if (b) { out.box = b; delete out.place; }
    if (w.onTheme === true && hasLayout(out)) out.onTheme = true;
    const areas = cleanAreas(w.areas);
    if (areas.length) out.areas = areas;
    // No background and Full slide send every layer (owner, 26 Dec 2026): only an eye set in Advanced under that same choice
    // (`eyes`) leaves one off, never one left from before.
    const exact = isWay(w.way) && w.way !== 'screen' && w.eyes !== w.way;
    const hide = HIDEABLE.filter(r => (Array.isArray(w.hide) ? w.hide : []).includes(r) && !(exact && !SCRIPTURE_ONLY.includes(r)));
    if (hide.length) out.hide = hide;
    if (w.ownFonts === true) out.ownFonts = true;     // in the screen's own layout, a slide's texts keep their fonts
    if (w.slideBack === true) out.slideBack = true;   // a slide's own background shows over the screen's
    else if (w.plain === true) out.plain = true;      // slides are their words only here, with or without a background (wordsOnly)
    if (isWay(w.way)) out.way = w.way;
    if (isWay(w.way) && w.eyes === w.way) out.eyes = w.eyes;
    // Single layers of a slide switched off or on here, by layerKeys: one eye each (owner, 23 Dec 2026). They count over the kinds in `hide`.
    ['off', 'show'].forEach((k) => {
      const keys = [...new Set((Array.isArray(w[k]) ? w[k] : []).filter(x => typeof x === 'string' && x && x.length <= 80))].slice(-80);
      if (keys.length && !exact) out[k] = keys;
    });
    const parts = {};
    HIDEABLE.forEach((r) => {
      const p = obj(obj(w.parts)[r]), n = {};
      if (SLIDE_ONLY.includes(r)) return;
      if (p.size !== undefined && Number.isFinite(Number(p.size)) && Number(p.size) !== 100) n.size = Math.round(num(p.size, 40, 250, 100));
      if (HEX.test(p.color)) n.color = p.color.toLowerCase();
      if (Object.keys(n).length) parts[r] = n;
    });
    if (Object.keys(parts).length) out.parts = parts;
    // A gradient fill for the text, as the theme editor makes one: 2 to 8 stops and an angle.
    const g = obj(w.gradient);
    const stops = Array.isArray(g.stops) ? g.stops.map(obj).filter(x => STOP_COLOR.test(x.color) && Number.isFinite(Number(x.pos))).slice(0, 8) : [];
    if (stops.length >= 2) out.gradient = { stops: stops.map(x => ({ pos: Math.round(num(x.pos, 0, 100, 0)), color: x.color })).sort((a, z) => a.pos - z.pos), angle: Math.round(num(g.angle, -360, 360, 135)) };
    return Object.keys(out).length ? out : null;
  }
  const round4 = (n) => Math.round(n * 10000) / 10000;
  // The box a place (Top, Lower third…) stands for, as parts of the screen.
  function placeBox(place) {
    const band = PLACE_BAND[place];
    return band ? { x: 0.06, y: band[0], w: 0.88, h: round4(band[1] - band[0]) } : null;
  }
  const STOP_COLOR = /^(#[0-9a-f]{6}([0-9a-f]{2})?|rgba?\([\d\s.,%]+\))$/i;
  // The CSS that draws an overlay over the whole screen, or null.
  function overlayCss(raw) {
    const o = cleanShade(raw);
    if (!o) return null;
    const c = o.color;
    const background = o.kind === 'tint' ? c
      : o.kind === 'fade' ? `linear-gradient(to top, ${c} 0%, ${c}00 75%)`
      : o.kind === 'top' ? `linear-gradient(to bottom, ${c} 0%, ${c}00 75%)`
      : `radial-gradient(ellipse at center, ${c}00 40%, ${c} 100%)`;
    return { background, opacity: o.opacity / 100 };
  }
  const TIMER_BINDINGS = /^timer/;
  // What each layer of a theme or slide is to the people in the room, whatever the slide is made of, so one screen's style can hide
  // or restyle it on every slide: { layer -> 'reference' | 'translation' | 'title' | 'small' | 'pictures' | 'shapes' }. The verse and a slide's
  // main words are in none: they are the words themselves. A shape filling the slide is its background, and so is a picture filling it behind the words; with no
  // words (a flyer), the lowest of several, unless it was added by hand. Any other picture is the slide's picture, whatever its size.
  const HIDEABLE = ['reference', 'translation', 'title', 'small', 'pictures', 'shapes', 'words'];
  const SLIDE_ONLY = ['pictures', 'shapes', 'words'];   // a verse keeps its theme's
  function layerRoles(layers, W, H) {
    const out = new Map(), seen = (layers || []).filter(l => l && l.visible !== false);
    const full = (l) => !l.pos || (l.pos.w >= W * 0.95 && l.pos.h >= H * 0.95);
    const isPicture = (l) => l.type === 'image' || l.type === 'image-cycle' || (l.type === 'pp' && !typed(l) && l.fill && l.fill.enable && l.fill.media);
    const said = seen.findIndex(l => (l.type === 'text' || l.type === 'pp') && !TIMER_BINDINGS.test(l.binding || '') && (l.binding === 'verse' || typed(l)));
    const pictures = seen.filter(isPicture), low = pictures.find(full), alone = said < 0 && pictures.length > 1 && low === pictures[0] && !/^(image|picture)-/.test(low.id) ? low : null;
    const behind = (l, i) => full(l) && (i < said || l === alone);
    seen.forEach((l, i) => {
      if (l.type === 'text' && l.binding === 'reference') out.set(l, 'reference');
      else if (l.type === 'text' && l.binding === 'verse_translated') out.set(l, 'translation');
      else if (isPicture(l)) { if (!behind(l, i)) out.set(l, 'pictures'); }
      else if (l.type === 'motion' || ((l.type === 'background' || (l.type === 'pp' && !typed(l))) && l.role !== 'backdrop' && !full(l))) out.set(l, 'shapes');
    });
    const own = seen.filter(l => (l.type === 'text' || l.type === 'pp') && l.pos && !out.has(l) && !TIMER_BINDINGS.test(l.binding || '') && l.binding !== 'verse' && typed(l));
    if (own.length < 2) return out;
    const sizeOf = (l) => (l.font && l.font.size) || 0, faint = (l) => l.opacity != null && l.opacity < (l.type === 'pp' ? 0.3 : 30);
    const length = (l) => (l.type === 'text' ? String(l.customText).length : l.text.paragraphs.reduce((n, p) => n + (p.runs || []).reduce((m, r) => m + String(r.t || '').length, 0), 0));
    const main = own.slice().sort((a, b) => faint(a) - faint(b) || length(b) - length(a))[0];
    const mid = (l) => l.pos.y + l.pos.h / 2;
    own.forEach((l) => { if (l !== main) out.set(l, !faint(l) && mid(l) < mid(main) && (sizeOf(l) >= sizeOf(main) * 0.55 || !sizeOf(l)) ? 'title' : 'small'); });
    return out;
  }
  // What a layer of a slide is called when its eye is set: what it is and its name, so the same layer on a deck's other slides (the
  // verse's number, its reference) goes with it. 'backdrop': all that fills the slide behind its words. `added`: put on by hand.
  function layerKeys(layers, roles, W, H, added = false) {
    const out = new Map(), used = {};
    (layers || []).filter(l => l && l.visible !== false && !TIMER_BINDINGS.test(l.binding || '')).forEach((l) => {
      const role = roles.get(l), words = l.type === 'text' || (l.type === 'pp' && (typed(l) || l.binding === 'verse'));
      if (!words && !role && !added) { if (l.type !== 'background') out.set(l, 'backdrop'); return; }
      const what = added ? 'added' : words ? (role ? 'part' : 'words') : role;
      const key = `${what}:${String(l.name || l.binding || l.type).replace(/[|\s]+/g, ' ').trim().toLowerCase().slice(0, 50)}`;
      used[key] = (used[key] || 0) + 1;
      out.set(l, used[key] > 1 ? `${key}#${used[key]}` : key);
    });
    return out;
  }
  // A look without the parts a screen hides, and without the shapes that only sat behind them (a reference's pill). `eyes`: single
  // layers switched { off, show } by their `keys`; one shown over the screen's own background is marked `shownHere`.
  function withoutHidden(look, hide, roles, W, H, eyes = {}) {
    const off = eyes.off || [], show = eyes.show || [], keyOfLayer = (l) => (eyes.keys ? eyes.keys.get(l) : undefined);
    if (!hide.length && !off.length && !show.length) return look;
    const said = (l) => !roles.has(l) && (l.type === 'text' || l.type === 'pp') && !TIMER_BINDINGS.test(l.binding || '') && (l.binding === 'verse' || typed(l));
    const gone = (l) => off.includes(keyOfLayer(l)) || (!show.includes(keyOfLayer(l)) && (hide.includes(roles.get(l)) || (hide.includes('words') && said(l)))), holds = (p, l) => l.pos && l.pos.x + l.pos.w / 2 >= p.x && l.pos.x + l.pos.w / 2 <= p.x + p.w && l.pos.y + l.pos.h / 2 >= p.y && l.pos.y + l.pos.h / 2 <= p.y + p.h;
    const words = look.layers.filter(l => l && l.type === 'text' && l.visible !== false);
    return Object.assign({}, look, { layers: look.layers.filter((l) => {
      if (!l) return false;
      if (gone(l)) return false;
      if (show.includes(keyOfLayer(l))) return true;
      if (l.type !== 'background' || l.role === 'backdrop' || !l.pos || (l.pos.w >= W * 0.95 && l.pos.h >= H * 0.95)) return true;
      const on = words.filter(t => holds(l.pos, t));
      return !on.length || !on.every(gone);
    }) });
  }
  // What a screen's Images switch hides: pictures beside words. A slide with no words (a flyer) is its picture, and shows
  // (owner, 19 Dec 2026).
  const hiddenHere = (hide, wordless) => (wordless ? hide.filter(r => r !== 'pictures') : hide);
  // The layers added to one slide by hand, less the kinds its screen hides. `wordless`: the slide has no words.
  function styleAdded(added, raw, wordless = false) {
    const hide = hiddenHere(obj(raw).hide || [], wordless), off = obj(raw).off || [], show = obj(raw).show || [];
    const kind = (l) => (['image', 'image-cycle'].includes(l.type) ? 'pictures' : ['background', 'motion'].includes(l.type) ? 'shapes' : 'words');
    if (!Array.isArray(added) || !(hide.length || off.length || show.length)) return added;
    const keys = layerKeys(added, new Map(), 0, 0, true);
    return added.filter(l => l && !off.includes(keys.get(l)) && (show.includes(keys.get(l)) || !hide.includes(kind(l)))).map(l => (show.includes(keys.get(l)) ? Object.assign({}, l, { shownHere: true }) : l));
  }
  // A look with a slide's own changes to its text made part of the layers, which are marked `ownIn` so they are not laid on again
  // (look_layer.js describe). `area`: the words go to a text area, where they always shrink to fit. `maps`: by layer, kept in step.
  function withOwnText(look, own, area, maps) {
    if (!own || !look.layers.some(l => l && l.type === 'text' && own[l.id])) return look;
    return Object.assign({}, look, { layers: look.layers.map((l) => {
      const o = l && l.type === 'text' && own[l.id];
      if (!o) return l;
      const n = Object.assign({}, l, { ownIn: true });
      ['font', 'shadow', 'outline'].forEach(k => { if (o[k]) n[k] = Object.assign({}, l[k], o[k]); });
      ['pos', 'align', 'valign', 'color'].forEach(k => { if (o[k]) n[k] = o[k]; });
      if (o.color) delete n.colorFill;   // a slide's own colour is plain
      ['colorFill', 'color2', 'gradientStops', 'gradientGlows', 'angle'].forEach(k => { if (o[k] === null) delete n[k]; else if (o[k] !== undefined) n[k] = o[k]; });
      if (o.opacity != null) n.opacity = o.opacity;
      if (o.shrink != null && !area) n.shrink = o.shrink;
      maps.forEach(m => { if (m && m.has(l)) m.set(n, m.get(l)); });
      return n;
    }) });
  }
  // A theme with a screen's words style laid on its text layers (a new object; the theme itself is never changed).
  // W, H: the design size the layers are placed in. `slide`: it is a slide or song, where Words, Images and Shapes can be hidden.
  // `wordless`: the slide has no words, so its pictures are what it shows and Images does not hide them.
  // `own`: the slide's own changes by layer id (item.slideStyles). They are part of the design the screen's style is laid on: a
  // slide moved or resized by hand still goes into this screen's text area (church, 25 Dec 2026: it ran out of it).
  function styleLook(given, raw, W, H, slide = false, wordless = false, own = null) {
    const w = cleanWords(raw);
    if (!given || !Array.isArray(given.layers) || !w) return given;
    // A countdown's design stays as it was made: its "Welcome" is no scripture, to be moved into the screen's text area.
    if (!slide && given.layers.some(l => shownIn(l) && /^timer/.test(l.binding || '')) && !given.layers.some(l => l && l.binding === 'verse')) return given;
    const hide = hiddenHere((w.hide || []).filter(r => slide || !SLIDE_ONLY.includes(r)), slide && wordless);
    const roles = layerRoles(given.layers, W, H), keys = slide ? layerKeys(given.layers, roles, W, H) : null, show = (slide && w.show) || [];
    const band = w.place ? PLACE_BAND[w.place] : null, kept = withoutHidden(given, hide, roles, W, H, { keys, show, off: (slide && w.off) || [] });
    const look = withOwnText(kept, own, !!(w.box || band), [roles, keys]);
    // What is left is placed on its own: a hidden layer's space goes to the others (owner, 23 Dec 2026).
    const text = look.layers.filter(l => l && l.type === 'text' && !l.beside && l.visible !== false && !TIMER_BINDINGS.test(l.binding || ''));
    const main = text.find(l => l.binding === 'verse') || text.find(l => l.binding !== 'reference' && l.binding !== 'verse_translated') || null;
    const ref = text.find(l => l.binding === 'reference') || null;
    const refArea = (w.areas || []).find(a => a.shows === 'reference');   // the reference has a place of its own
    const area = w.box ? { x: W * w.box.x, y: H * w.box.y, w: W * w.box.w, h: H * w.box.h } : band ? { x: W * 0.06, y: H * band[0], w: W * 0.88, h: H * (band[1] - band[0]) } : null;
    const group = area && groupInto(look.layers.filter(l => l && !l.beside), area, W, H);
    // A slide's header over its words (a point's title) goes at the top of the screen's text area, the words under it,
    // so a long slide's words never run into a header left where the design had it (owner, 19 Dec 2026: six-layer test).
    const heads = area && !group && main && main.binding === 'verse'
      ? text.filter(l => l !== main && l !== ref && roles.get(l) === 'title' && l.type === 'text' && typed(l) && l.pos).sort((a, b) => a.pos.y - b.pos.y) : [];
    const partSize = (w.parts && w.parts.title && w.parts.title.size) || 100;
    const headRow = (l) => Math.round(((l.font && l.font.size) || 40) * (w.size || 100) / 100 * partSize / 100 * (((l.font && l.font.lineHeight) || 1.2) + 0.35));
    const headTall = Math.min(heads.reduce((t, l) => t + headRow(l), 0), area ? area.h * 0.35 : 0);
    const layers = look.layers.filter(l => !(group && group.get(l) === null)).map((was) => {
      const l = (group && group.get(was)) || was;
      if (!text.includes(was)) return show.length && show.includes(keys.get(was)) ? Object.assign({}, l, { shownHere: true }) : l;
      const n = Object.assign({}, l, { font: Object.assign({}, l.font || {}) });
      if (w.font && !l.ownFont) n.font.family = w.font;
      if (w.size && n.font.size) n.font.size = Math.round(n.font.size * w.size / 100);
      if (w.weight && !l.ownFont) n.font.weight = w.weight;
      if (w.upper !== undefined) n.font.transform = w.upper ? 'uppercase' : 'none';
      if (w.color) { n.color = w.color; if (!w.gradient) delete n.colorFill; }   // a plain colour over a theme's gradient
      if (w.align) n.align = w.align;
      if (w.shadow !== undefined) n.shadow = Object.assign({ color: '#000000', opacity: 70, blur: 24, x: 0, y: 4 }, l.shadow || {}, { enabled: w.shadow });
      if (w.gradient) { n.colorFill = 'gradient'; n.gradientStops = w.gradient.stops.map(x => Object.assign({}, x)); n.angle = w.gradient.angle; delete n.gradientGlows; }
      const own = w.parts && w.parts[roles.get(was)];
      if (own && own.size && n.font.size) n.font.size = Math.round(n.font.size * own.size / 100);
      if (own && own.color) { n.color = own.color; delete n.colorFill; }
      if (group && group.has(was)) return n;
      if (heads.includes(was)) {
        const above = heads.slice(0, heads.indexOf(was)).reduce((t, h) => t + headRow(h), 0);
        n.pos = { x: Math.round(area.x), y: Math.round(area.y + above), w: Math.round(area.w), h: headRow(was) };
        if (!w.align && main.align) n.align = main.align;
        delete n.follows;
        return n;
      }
      if (refArea && l === ref) {
        const b = refArea.box;
        n.pos = { x: Math.round(W * b.x), y: Math.round(H * b.y), w: Math.round(W * b.w), h: Math.round(H * b.h) };
        if (n.font.size) n.font.size = Math.min(n.font.size, Math.round(H * b.h * 0.8));
        if (refArea.color) { n.color = refArea.color; delete n.colorFill; }
        if (refArea.align) n.align = refArea.align;
        delete n.follows;
      } else if (w.box && (l === main || l === ref)) {
        // The verse fills the box; the reference sits in its lowest quarter.
        const x = Math.round(W * w.box.x), wd = Math.round(W * w.box.w);
        const top = H * w.box.y + headTall, tall = H * w.box.h - headTall;
        const split = ref && main && !refArea ? 0.76 : 1;
        n.pos = l === ref && main
          ? { x, y: Math.round(top + tall * split), w: wd, h: Math.round(tall * (1 - split)) }
          : { x, y: Math.round(top), w: wd, h: Math.round(tall * split) };
        if (n.binding === 'custom') { n.customText = joined(n.customText); n.within = { x: x / W, y: top / H, w: wd / W, h: tall / H }; }   // its words are made to fit there
        delete n.follows;
      } else if (band && (l === main || l === ref)) {
        const x = Math.round(W * 0.06), wd = Math.round(W * 0.88);
        const top = H * band[0] + headTall, tall = H * (band[1] - band[0]) - headTall;
        const split = ref && main && !refArea ? 0.76 : 1;
        n.pos = l === ref && main
          ? { x, y: Math.round(top + tall * split), w: wd, h: Math.round(tall * (1 - split)) }
          : { x, y: Math.round(top), w: wd, h: Math.round(tall * split) };
        if (n.binding === 'custom') { n.customText = joined(n.customText); n.within = { x: x / W, y: top / H, w: wd / W, h: tall / H }; }   // its words are made to fit there
        delete n.follows;
      }
      return n;
    });
    return Object.assign({}, look, { layers });
  }

  // ── Words while a Look's screen theme is on ──
  // The theme says where the words go, so this screen's own place for them gives way: its text area, its alignment and the
  // reference's own area. The rest of its style (font, colour, size, what it hides) stays. `card`: the words are drawn as a
  // small screen inside the theme's content zone, and a screen with a text area lets them use the whole of it.
  const CARD_BOX = { x: 0.04, y: 0.06, w: 0.92, h: 0.88 };
  function wordsInFrame(raw, card) {
    const w = cleanWords(raw);
    if (!w) return null;
    const placed = w.box || w.place, areas = (w.areas || []).filter(a => a.shows !== 'reference');
    delete w.box; delete w.place; delete w.areas;
    if (areas.length) w.areas = areas;
    if (card) { if (placed) w.box = Object.assign({}, CARD_BOX); } else delete w.align;
    return w;
  }
  // A slide's words for a theme that draws them itself (a lower third): the slide's boxes in reading order, whatever places
  // they have. The long ones are the main words; a short line before them (a title) goes on a line above, one after them (where
  // it is from) on the theme's reference line. `said`: { verse, reference, translated }. `raw`: this screen's style, for what
  // it hides. Returns { look, verse, reference } to draw with no style of the slide's own.
  const SHORT_WORDS = 48;
  // What a slide says, box by box from the top down: [{ l, text, at }]. Its trimmings and what is too faint to read say nothing.
  // A slide's words in the order a person reads them, whatever its structure: a heading across the top, then one side from top to bottom,
  // then the other, then a footer. Boxes may overlap by a third, as text boxes are larger than their words.
  function inReadingOrder(rows) {
    if (rows.length < 2) return rows;
    const span = (r, k, size) => { const p = r.l.pos; return p ? [p[k], p[k] + (p[size] || 0)] : [0, 0]; };
    const apart = (a, b, k, size) => { const [s, e] = span(a, k, size), [t, f] = span(b, k, size); return Math.min(e, f) - Math.max(s, t) <= Math.min(e - s, f - t) / 3; };
    const cut = (list, n, k, size) => list.slice(0, n).every(a => list.slice(n).every(b => apart(a, b, k, size)));
    const down = rows.slice().sort((a, b) => a.at - b.at || a.x - b.x || a.i - b.i), across = rows.slice().sort((a, b) => a.mid - b.mid || a.at - b.at);
    const split = (list, n) => inReadingOrder(list.slice(0, n)).concat(inReadingOrder(list.slice(n)));
    const last = rows.length - 1, cuts = Array.from({ length: last }, (_, i) => i + 1);
    if (cut(down, 1, 'y', 'h')) return split(down, 1);
    if (cut(down, last, 'y', 'h')) return split(down, last);
    const sides = cuts.filter(n => cut(across, n, 'x', 'w')), side = sides.find(n => n > 1 && n < last), level = cuts.find(n => cut(down, n, 'y', 'h'));
    if (side) return split(across, side);
    if (level) return split(down, level);
    return sides.length ? split(across, sides[0]) : down;
  }
  // A number standing beside its words (a verse's, a point's) goes in front of them.
  function numbersIn(rows) {
    const beside = (n, r) => { const a = n.l.pos, b = r.l.pos; return a && b ? Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) : 0; };
    const left = rows.map(r => Object.assign({}, r));
    return left.filter((r) => {
      if (!r.l.pos || !/^\d{1,3}[.):]?$/.test(r.text)) return true;
      const to = left.filter(x => x !== r && x.l.pos && x.x > r.x && /\D{3}/.test(x.text)).sort((a, b) => beside(r, b) - beside(r, a))[0];
      if (!to || beside(r, to) < Math.min(r.l.pos.h, to.l.pos.h) / 2) return true;
      to.text = `${r.text} ${to.text}`;
      return false;
    });
  }
  function wordRows(layers, said, H) {
    const wordsOf = (l) => {
      if (l.binding === 'verse') return said.verse;
      if (l.binding === 'reference') return said.reference;
      if (l.binding === 'verse_translated') return said.translated;
      return l.type === 'text' ? l.customText : ((l.text || {}).paragraphs || []).map(p => (p.runs || []).map(r => r.t || '').join('')).join('\n');
    };
    const rows = [];
    layers.filter(l => (l.type === 'text' || l.type === 'pp') && !/^(timer|clock)/.test(l.binding || '') && !/\{timer\}/.test(l.customText || '') && !isTrim(l))
      .map((l, i) => ({ l, i, text: String(wordsOf(l) || '').trim(), at: l.pos ? l.pos.y + (l.pos.h || 0) / 2 : H / 2, x: l.pos ? l.pos.x : 0, mid: l.pos ? l.pos.x + (l.pos.w || 0) / 2 : 0 }))
      .filter(r => r.text && !(r.l.opacity != null && r.l.opacity < (r.l.type === 'pp' ? 0.3 : 30)))
      .sort((a, b) => a.at - b.at || a.x - b.x || a.i - b.i)
      .forEach((r) => { if (!rows.some(x => x.text === r.text)) rows.push(r); });   // words drawn twice for their look (an ink under them) are said once
    return rows;
  }
  // A sermon slide says the same things in the same order whatever design it has: its heading, its words, then its scriptures on one
  // line (church, 25 Dec 2026: each design sent its texts in an order of its own, and a last word set in script as a text apart).
  // What only counts or signs the slide (its number, "Point 2 of 9", the church's name) is the design's. Boxes added by hand keep
  // their place over or under the words. Any other slide's rows are returned as they are.
  const COUNTS = /^(?:point|part)(?:\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:\s+of\s+\d+)?)?$/i;
  function sermonRows(rows, verse) {
    const head = rows.find(r => r.l.id === 'ss-headline');
    if (!head) return rows;
    const texts = (ids) => rows.filter(r => ids.test(r.l.id)).sort((a, b) => a.l.id.localeCompare(b.l.id));
    const script = texts(/^ss-script$/)[0], flat = (t) => String(t || '').replace(/\*([^*\n]+)\*/g, '$1').replace(/\s+/g, ' ').trim();
    let words = head.text;
    if (script) {
      // The script word is drawn with a capital: in the sentence it is as it was written.
      words = `${flat(words)} ${flat(script.text)}`;
      const whole = flat(verse), from = whole.toLowerCase().indexOf(words.toLowerCase());
      if (from >= 0) words = whole.slice(from, from + words.length);
    }
    const heading = texts(/^ss-(?:label|tag-text)$/), under = texts(/^ss-(?:chip-\d+-text|refs|subtitle)$/);
    // A label drawn as two pieces is what the slide's own words begin with: a design adds a word to a short one ("Theme series").
    const first = flat(String(verse || '').split('\n')[0]), pieces = heading.map(r => flat(r.text));
    const title = pieces.length > 1 && first.toLowerCase().startsWith(pieces[0].toLowerCase()) ? first : pieces.join(' '), last = [...new Set(under.flatMap(r => flat(r.text).split(/\s*·\s*/)))].filter(t => t && !COUNTS.test(t)).join('  ·  ');
    const added = rows.filter(r => !/^ss-/.test(r.l.id));
    return [].concat(title && !COUNTS.test(title) ? { ...heading[0], text: title, part: 'heading' } : [], added.filter(r => r.at < head.at),
      { ...head, text: words, part: 'words' }, added.filter(r => r.at >= head.at), last ? { ...under[0], text: last, part: 'from' } : []);
  }
  function slideInFrame(frame, look, style, said, raw, W, H) {
    const plain = { look: frame, verse: said.verse || '', reference: said.reference || '' };
    const own = style || {}, verse = frame.layers.find(l => l.binding === 'verse' && l.visible !== false);
    if (!look || !Array.isArray(look.layers) || !verse || !verse.pos) return plain;
    const hide = (cleanWords(raw) || {}).hide || [];
    const shown = withoutBuried(look, own, W, H).look.layers.concat(styleAdded(own.__customLayers || [], raw))
      .filter(l => shownIn(l, own)).map(l => (own[l.id] && own[l.id].pos ? Object.assign({}, l, { pos: own[l.id].pos }) : l));
    const roles = layerRoles(shown, W, H), eyes = cleanWords(raw) || {};
    const layers = withoutHidden({ layers: shown }, hide.filter(r => r !== 'words'), roles, W, H, { keys: layerKeys(shown, roles, W, H), off: eyes.off, show: eyes.show }).layers;
    const rows = sermonRows(wordRows(layers, said, H), said.verse);
    if (!rows.length) return Object.assign(plain, { verse: '', reference: '' });
    const longest = rows.reduce((a, b) => (b.text.length > a.text.length ? b : a));
    const main = rows.map(r => r === longest || r.text.length > SHORT_WORDS || r.text.includes('\n'));
    let from = main.indexOf(true), to = main.lastIndexOf(true) + 1;
    const line = (list) => list.map(r => r.text).join('  ·  ');
    if (line(rows.slice(0, from)).length > SHORT_WORDS * 1.5) from = 0;
    if (line(rows.slice(to)).length > SHORT_WORDS * 1.5) to = rows.length;
    const above = line(rows.slice(0, from)), below = line(rows.slice(to)) || plain.reference;
    const ref = frame.layers.find(l => l.type === 'text' && l.binding === 'reference' && l.visible !== false);
    const small = ref || Object.assign({}, verse, { font: Object.assign({}, verse.font, { size: Math.round(verse.font.size / 2) }) });
    const tall = above ? Math.round(small.font.size * (small.font.lineHeight || 1.2) * 1.4) : 0;
    const accent = longest.l.accentColor;
    return {
      look: Object.assign({}, frame, { layers: frame.layers.flatMap((l) => {
        if (l === ref) return below ? [Object.assign({}, l, { binding: 'custom', customText: below })] : [];
        if (l !== verse) return [l];
        const words = Object.assign({}, l, { pos: Object.assign({}, l.pos, { y: l.pos.y + tall, h: l.pos.h ? l.pos.h - tall : 0 }) }, accent && { accentColor: accent });
        return above ? [Object.assign({}, small, { id: l.id + '-above', name: 'Title', binding: 'custom', customText: above, pos: Object.assign({}, l.pos, { h: 0 }) }), words] : [words];
      }) }),
      verse: rows.slice(from, to).map(r => r.text).join('\n') + (ref || !below ? '' : '\n' + below),
      reference: '',
    };
  }

  // ── A slide's words without its design ──
  // On a mood's background, or on a screen set to Words only, a slide is its words: its background, pictures, shapes and
  // lettering stay behind, and its text boxes go one under another in the order they have on the slide, in `theme`'s text style
  // and place (owner, 25 Dec 2026). A layer switched on for this screen by its own eye still shows. `slide`: { look, style (its
  // own changes, by layer id), verse, reference, translated }; `raw`: the screen's words style, laid on after this (styleLook).
  // Returns { look, style, verse }, or null for what keeps its design: a scripture, a countdown, a slide with no words (a flyer).
  const PLAIN = { type: 'text', visible: true, binding: 'verse', color: '#ffffff', opacity: 100, align: 'center',
    font: { family: 'Manrope', size: 72, weight: 700, italic: false, lineHeight: 1.25, letterSpacing: 0, transform: 'none' } };
  // Words in a screen's own layout are bold unless that screen says otherwise (owner, 26 Dec 2026); a theme that is heavier stays so.
  const inBold = (l) => Object.assign({}, l, { font: Object.assign({}, l.font, { weight: Math.max(700, Number((l.font || {}).weight) || 0) }) });
  // The font a slide's text was made in, one text apart from the next: its face, weight and case, with its spacing for the size `px`.
  function slideFont(l, own, px) {
    const text = l.text || {}, run = ((text.paragraphs || []).flatMap(p => p.runs || []).find(x => String(x.t || '').trim())) || {}, face = run.font || (text.font || {}).name;
    const f = l.type === 'pp' ? { family: (text.font || {}).family, ps: face, weight: /bold|black|heavy/i.test(face || '') ? 700 : 400 } : Object.assign({}, l.font, own && own.font, own && own.font && own.font.family ? { ps: undefined } : null);
    return { family: f.family || 'Manrope', ps: f.ps, weight: f.weight || 400, italic: !!f.italic, transform: f.transform || 'none', letterSpacing: f.letterSpacing && f.size ? f.letterSpacing * px / f.size : 0 };
  }
  // The words an operator gave the slide for screens like this one, in place of all of its own: in the theme's verse style.
  function shortVersion(text, theme, W, H) {
    const look = wordsCentred(theme, W, H) || {}, verse = (look.layers || []).find(l => l && l.type === 'text' && l.visible !== false && l.binding === 'verse') || PLAIN;
    return { look: Object.assign({}, look, { layers: [Object.assign(inBold(verse), { id: 'short-version', name: 'Short version' })] }), style: {}, verse: text };
  }
  // What stays off there until its own eye is switched on: lettering drawn as decoration, a slide's own count or signature, and a
  // card whose words have moved off it, a panel from its top to its bottom (its background). All the other layers go up, pictures too (owner, 26 Dec 2026).
  const SAID = /^ss-(?:headline|script|label|tag-text|chip-\d+-text|refs|subtitle)$/;
  function waitsHere(l, layers, W, H) {
    const text = (x) => x && x.visible !== false && (x.type === 'text' || (x.type === 'pp' && typed(x)));
    if (text(l)) return isTrim(l) || (layers.some(x => x.id === 'ss-headline') && /^ss-/.test(l.id) && (!SAID.test(l.id) || COUNTS.test(String(l.customText || '').trim())));
    const p = l.pos;
    return !!l.decor || (l.type === 'background' && !!p && ((p.h >= H * 0.95 && p.w >= W * 0.1) || layers.some(t => text(t) && t.pos && t.pos.x + t.pos.w / 2 >= p.x && t.pos.x + t.pos.w / 2 <= p.x + p.w && t.pos.y + t.pos.h / 2 >= p.y && t.pos.y + t.pos.h / 2 <= p.y + p.h)));
  }
  // A layer of the slide beside its words (`beside`: styleLook leaves it be), in the same part of this screen's text area as it has of the slide.
  function besideWords(l, raw, W, H) {
    const w = obj(raw), b = cleanBox(w.box) || (w.place ? placeBox(w.place) : null), n = Object.assign({}, l, { beside: true, shownHere: true });
    if (!b || !l.pos) return n;
    const k = Math.min(b.w, b.h), wide = l.type === 'background' ? l.pos.w * b.w : l.pos.w * k, tall = l.type === 'background' ? l.pos.h * b.h : l.pos.h * k;
    n.pos = { x: Math.round(W * b.x + (l.pos.x + l.pos.w / 2) * b.w - wide / 2), y: Math.round(H * b.y + (l.pos.y + l.pos.h / 2) * b.h - tall / 2), w: Math.round(wide), h: Math.max(1, Math.round(tall)) };
    if (l.type === 'text' && l.font && l.font.size) n.font = Object.assign({}, l.font, { size: Math.round(l.font.size * k) });
    return n;
  }
  function wordsOnly(slide, theme, raw, W, H) {
    const own = slide.style || {}, mine = ((slide.look || {}).layers) || [], show = obj(raw).show || [];
    const said = { verse: slide.verse, reference: slide.reference, translated: slide.translated };
    if (own.__short) return shortVersion(own.__short, theme, W, H);
    const bare = withoutBuried(slide.look, own, W, H);
    if (!bare.words || !mine.length) return null;
    const base = bare.look.layers.filter(l => shownIn(l, own)), added = (styleAdded(own.__customLayers || [], raw) || []).filter(l => shownIn(l, own));
    if (base.concat(added).some(l => TIMER_BINDINGS.test(l.binding || '') || /\{timer\}/.test(l.customText || ''))) return null;
    if (said.reference && base.some(l => l.binding === 'verse')) return null;
    const placed = (l) => (own[l.id] && own[l.id].pos ? Object.assign({}, l, { pos: own[l.id].pos }) : l);
    const all = wordRows(base.concat(added).map(placed), said, H);
    const rows = all.some(r => r.l.id === 'ss-headline') ? sermonRows(all, said.verse) : inReadingOrder(numbersIn(all));
    if (!rows.length) return null;
    const look = wordsCentred(theme, W, H) || {}, text = (look.layers || []).filter(l => l && l.type === 'text' && l.visible !== false);
    const verse = text.find(l => l.binding === 'verse') || PLAIN, ref = text.find(l => l.binding === 'reference');
    const keys = layerKeys(base, layerRoles(base, W, H), W, H), off = obj(raw).off || [], isWords = (l) => l.type === 'text' || (l.type === 'pp' && typed(l));
    const sent = (l) => { const key = keys.get(l); return !!key && key !== 'backdrop' && !off.includes(key) && !rows.some(r => r.l.id === l.id) && (show.includes(key) || (!isWords(l) && !waitsHere(l, base, W, H))); };
    // Where the slide's words go to the middle, what is beside them goes along.
    const over = withoutBack(bare.look, own, null, W, H), moved = new Map(over.look.layers.concat(over.style.__customLayers || []).filter(Boolean).map(l => [l.id, (over.style[l.id] && over.style[l.id].pos) || l.pos]));
    const beside = (l) => besideWords(moved.get(l.id) ? Object.assign({}, l, { pos: moved.get(l.id) }) : placed(l), raw, W, H), kept = base.filter(sent).map(beside);
    const addedOn = added.filter(l => l.type !== 'text' && (l.shownHere || !l.pos || (placed(l).pos.w < W * 0.9 && placed(l).pos.h < H * 0.9))).map(beside);   // one that fills the slide is a flyer
    const plain = (t) => t.replace(/\*([^*\n]+)\*/g, '$1');   // a word marked for the design's second colour
    const setSize = (l) => ((own[l.id] || {}).font || {}).size, sizeOf = (l) => setSize(l) || (l.font && l.font.size) || 0;
    const main = rows.find(r => r.part === 'words') || rows.reduce((a, b) => (b.text.length > a.text.length ? b : a)), size = (verse.font && verse.font.size) || PLAIN.font.size;
    const byHand = setSize(main.l) && main.l.font && main.l.font.size ? setSize(main.l) / main.l.font.size : 1;   // made bigger or smaller on this slide
    const done = (layers, words) => ({ look: Object.assign({}, look, { layers: kept.concat(addedOn, layers) }), style: {}, verse: words });
    const styled = (l, from, px) => Object.assign({}, from, { id: l.id, name: l.name, font: Object.assign({}, inBold(from).font, obj(raw).ownFonts && slideFont(l, own[l.id], px), { size: Math.round(px) }) }, obj(raw).ownFonts && { ownFont: true });
    if (rows.length === 1 && main.l.binding === 'verse') return done([styled(main.l, verse, size * byHand)], plain(main.text));
    const on = [verse, ref].map(l => l && l.pos).filter(p => p && p.w > 0 && p.h > 0);
    const x = on.length ? Math.min(...on.map(p => p.x)) : W * 0.08, y = on.length ? Math.min(...on.map(p => p.y)) : H * 0.12;
    const w = on.length ? Math.max(...on.map(p => p.x + p.w)) - x : W * 0.84, h = on.length ? Math.max(...on.map(p => p.y + p.h)) - y : H * 0.76;
    return done(rows.map((r, n) => {
      const ratio = r.part === 'heading' ? 0.6 : r.part === 'from' ? 0.5 : r === main || !sizeOf(main.l) || !sizeOf(r.l) ? 1 : sizeOf(r.l) / sizeOf(main.l), title = r.at < main.at && ratio >= 0.55;
      // A line far smaller than the words is where they are from: it has the reference's style.
      const small = ratio < 0.55 && ref, from = small ? Object.assign({}, verse, { font: ref.font, color: ref.color, colorFill: ref.colorFill, opacity: ref.opacity }) : verse;
      const made = styled(r.l, from, size * byHand * (title ? Math.min(1.25, Math.max(0.6, ratio)) : Math.min(1, Math.max(0.42, ratio))));
      ['fitLines', 'follows', 'showWith', 'scroll', 'roles', 'notes', 'accentColor', 'noNumber', 'shrink', 'rotation'].forEach(k => delete made[k]);
      // Each its own place down the area, so the order holds wherever the screen puts them (groupInto).
      return Object.assign(made, { binding: 'custom', customText: joined(plain(r.text)), flow: n, within: { x: x / W, y: y / H, w: w / W, h: h / H },
        pos: { x: Math.round(x), y: Math.round(y + h * n / rows.length), w: Math.round(w), h: Math.round(h / rows.length) } });
    }), rows.map(r => plain(r.text)).join('\n'));
  }

  // ── The sides of a picture shown whole on a wider canvas ──
  // Softens `px` (RGBA, w by h) in place until nothing in it can be read, and dims it. Its colours and darks lead,
  // not its white: a flyer is mostly paper, and paper dimmed is a grey wall. Done once on a picture this small, so a screen only has
  // to enlarge it. False for a picture with see-through parts (a logo): what is behind it shows there.
  const SIDES = { width: 96, soft: 0.17, light: 0.6 };   // soft: how far colours spread, of the width and of the height
  function soften(px, w, h) {
    for (let i = 3; i < px.length; i += 4) if (px[i] < 250) return false;
    const f = new Float32Array(px.length), line = new Float32Array(Math.max(w, h));
    for (let i = 0; i < px.length; i += 4) {   // each pixel counts by how colourful or dark it is; the fourth number keeps that count
      const hi = Math.max(px[i], px[i + 1], px[i + 2]) / 255, c = hi - Math.min(px[i], px[i + 1], px[i + 2]) / 255;
      const n = f[i + 3] = 0.005 + c * c + 0.5 * (1 - hi) ** 2;
      for (let k = 0; k < 3; k++) f[i + k] = px[i + k] * n;
    }
    const pass = (start, step, n) => {   // a running average along a row or a column; past the ends, the end's colour
      const r = Math.max(1, Math.round(n * SIDES.soft)), at = (i) => f[start + Math.max(0, Math.min(n - 1, i)) * step];
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += at(i);
      for (let i = 0; i < n; i++) { line[i] = sum / (2 * r + 1); sum += at(i + r + 1) - at(i - r); }
      for (let i = 0; i < n; i++) f[start + i * step] = line[i];
    };
    for (let c = 0; c < 4; c++) for (let k = 0; k < 3; k++) {
      for (let y = 0; y < h; y++) pass(y * w * 4 + c, 4, w);
      for (let x = 0; x < w; x++) pass(x * 4 + c, w * 4, h);
    }
    for (let i = 0; i < px.length; i += 4) for (let k = 0; k < 3; k++) px[i + k] = f[i + k] / f[i + 3] * SIDES.light;
    return true;
  }
  // The copy itself: the whole picture, drawn out to the canvas's shape. Null when it has none.
  function softCopy(img, shape) {
    const c = document.createElement('canvas'), w = c.width = SIDES.width, h = c.height = Math.max(8, Math.round(w / shape));
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h);
    if (!soften(d.data, w, h)) return null;
    g.putImageData(d, 0, 0);
    return c;
  }

  // ── Adding a screen: one list of types and one set of words, for Settings → Outputs and Room → Screens ──

  // `sender` is what this system calls its picture-sharing sender ("Syphon" on a Mac, "Spout" on Windows), or null where there is none.
  const ADD_TYPES = [
    { id: 'display', name: 'Projector or screen', about: 'A projector, TV or LED wall plugged into this computer.' },
    { id: 'monitor', name: 'Stage monitor', about: 'Clock, countdown and what is next, for the people on stage.' },
    { id: 'ndi', name: 'NDI', about: 'A picture other computers can take over the network.' },
    { id: 'syphon', name: 'Syphon', about: 'A picture other apps on this computer can take.' },
    { id: 'decklink', name: 'DeckLink', about: 'A Blackmagic card output.' },
    { id: 'obs', name: 'OBS', about: 'One link that shows any of your screens in OBS. It is already here: this takes you to it.' },
  ];
  function addTypes(sender) {
    return ADD_TYPES.filter(t => t.id !== 'syphon' || sender).map(t => (t.id === 'syphon' ? Object.assign({}, t, { name: sender }) : t));
  }
  // The name of a kind of output, as every list, card and menu says it.
  function typeName(type, sender) {
    const t = ADD_TYPES.find(x => x.id === type);
    return t ? (type === 'syphon' && sender ? sender : t.name) : String(type || '');
  }
  // The one connected screen that can be filled without asking: not this computer's own (an output opened there would cover
  // the operator's window) and not one another output already has. `taken` lists the places outputs are on ({ left, top }).
  function freeScreen(detected, taken) {
    const used = Array.isArray(taken) ? taken : [];
    const free = (Array.isArray(detected) ? detected : []).filter(s => s && !s.isPrimary && !used.some(t => t && t.left === s.left && t.top === s.top));
    return free.length === 1 ? free[0] : null;
  }

  // ⌘1 / ⌘2 remember, per group, which screens were on and which physical screen each was on, so switching them back on returns
  // each to its own screen. `raw` is the stored JSON text. An older save held only ids: those come back with no screen.
  function keptScreens(raw, group) {
    let all; try { all = JSON.parse(raw || '{}'); } catch { return []; }
    const list = all && Array.isArray(all[group]) ? all[group] : [];
    return list.map(e => (typeof e === 'string' ? { id: e, screen: null } : e && typeof e.id === 'string' ? { id: e.id, screen: e.screen || null } : null)).filter(Boolean);
  }
  function withKeptScreens(raw, group, entries) {
    let all; try { all = JSON.parse(raw || '{}'); } catch { all = {}; }
    if (!all || typeof all !== 'object' || Array.isArray(all)) all = {};
    return JSON.stringify({ ...all, [group]: entries.map(e => ({ id: e.id, screen: e.screen || null })) });
  }

  // `settings` as the screens last got it, for screens whose "Style this screen" change is held for Save (live_edit.js): each hold
  // is { ids, canvasIds, before }, `before` being screenStyles, outputLayers, screenSetup, outputThemes and screenCanvases from before the first
  // held edit. Everything else is as it is now.
  function withoutHeld(settings, holds) {
    const out = Object.assign({}, obj(settings));
    holds.forEach(({ ids, canvasIds, before }) => {
      ['screenStyles', 'outputLayers', 'screenSetup', 'outputThemes'].forEach(key => {
        if (!(key in out) && !(key in obj(before))) return;
        const was = obj(before)[key] || {}, next = Object.assign({}, out[key]);
        ids.forEach(id => { if (id in was) next[id] = was[id]; else delete next[id]; });
        out[key] = next;
      });
      const thenCanvases = Array.isArray(obj(before).screenCanvases) ? before.screenCanvases : [];
      let list = Array.isArray(out.screenCanvases) ? out.screenCanvases.slice() : [];
      (canvasIds || []).forEach(cid => {
        const old = thenCanvases.find(c => c && c.id === cid), at = list.findIndex(c => c && c.id === cid);
        if (old && at >= 0) list[at] = old; else if (old) list.push(old); else if (at >= 0) list.splice(at, 1);
      });
      out.screenCanvases = list;
    });
    return out;
  }

  const api = { wallCuts, textTall, SLIDE_WAYS, wayFor, withWay, slideKinds, waitsHere, isFlyer, withoutBack, eyesOnly, slideOver, wordsOnly, isTrim, hasBackground, wordsHere, wordsCentred, withPicture, gridPanels, MAX_PANELS, withoutHeld, keptScreens, withKeptScreens, joinPanels, setKind, HIDEABLE, layerRoles, layerKeys, freeSpot, wordsSize, packPanels, panelParts, snap, panelClashes, wallPlaces, stageHeight, addTypes, typeName, freeScreen, soften, softCopy, AREA_SHOWS, AREA_BOX, cleanAreas, areasOf, cleanScreenStyle, cleanScreenStyles, ownStyleText, ownStyleOf, withScreenStyle, outputStyle, ownBack, overlaysHere, cleanGroups, addGroup, everyRow, OVERLAYS, PLACES, placeBox, cleanShade, cleanWords, overlayCss, styleLook, wordsInFrame, slideInFrame, styleAdded, withoutBackdrop, withoutBuried, fullPicture, wordsOver, cleanPanels, addPanel, panelParts, panelPlan, MAX_PANELS, cleanCanvas, cleanCanvases, cleanMedia, phaseAt, maskLayers, applyMask, blendRow, cleanPart, slice, cleanAttach, mediaCanvas, canvasMembers, acrossMap, sharedStyle, pictureKey, canvasPlay, moodCanvas, moodRow, moodRows, overlaysAcross, split, partFrame, roomOrder, wallFrom, sideBySide, sizeFor, stageLayout, floorPlan, floorSpot, captionLines, stagePlaces, marqueeHits, joinName, snap, shapeBox, cleanStage, LAYERS, effectiveLayers, keyingOn, mediaWaits, layersOn, KINDS, KIND_IDS, GOES, FLAT, cleanShape, isFlat, cleanPlan, cleanSetup, keyOf, matchDisplay, fromSettings, byId, kindName, sizeText, ratioText, check, withSetup, PRESETS, presetFor, layoutLayers, layersText, withPreset };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoScreens = api;
})(typeof window !== 'undefined' ? window : globalThis);
