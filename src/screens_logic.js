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

  function cleanSetup(raw) {
    const out = {};
    Object.entries(obj(raw)).forEach(([id, e]) => {
      if (!id || typeof e !== 'object' || !e) return;
      out[id] = {
        kind: KIND_IDS.includes(e.kind) ? e.kind : null,
        shape: cleanShape(e.shape),
        plan: cleanPlan(e.plan),
        canvas: cleanAttach(e.canvas),
      };
    });
    return out;
  }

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
      name: tidy(c.name, 'Canvas'),
      width: side(c.width, 5760),
      height: side(c.height, 1080),
      followsMain: c.followsMain !== false,
      spans: c.spans !== false,
      media: cleanMedia(c.media),
      overlap: num(c.overlap, 0, 0.5, 0),
    };
  }
  // A canvas's own media (the reference's canvasMedia): a video or picture from the Media Bin, played across its screens
  // in place of the cue's background. None: the canvas follows the cue's background, or shows nothing.
  function cleanMedia(raw) {
    const m = obj(raw);
    const src = mediaUrl(m.src);
    if (!src || (m.kind !== 'file' && m.kind !== 'picture')) return null;
    const at = Number(m.at);
    return { kind: m.kind, src, name: tidy(m.name, 'Media'), loop: m.loop !== false, at: Number.isFinite(at) && at > 0 ? at : null };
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
  function effectiveLayers(entry, stage) {
    const e = obj(entry);
    return { bible: e.bible !== false, slide: e.slide !== false, timer: e.timer !== false, media: e.media !== false, overlay: e.overlay !== false, message: stage ? e.message !== false : e.message === true, video: e.video === true };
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
      theme: str(maps.theme[id]), layers: effectiveLayers(maps.layers[id], stage), textOnly: maps.textOnly[id] === true, keying: str(maps.keying[id]),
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
      const found = saved ? matchDisplay(saved, mons, taken) : null;
      if (found) taken.add(found.index);
      add({
        id, name: tidy(name, 'Screen'), kind, order, monitor: monitor === true,
        size: saved ? { width: pixels(saved.width), height: pixels(saved.height) } : { width: null, height: null },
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
    const own = cur[id] || { kind: null, shape: cleanShape(null), plan: null, canvas: null };
    cur[id] = cleanSetup({ [id]: Object.assign({}, own, change) })[id];
    return cur;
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

  const api = { cleanCanvas, cleanCanvases, cleanMedia, phaseAt, maskLayers, applyMask, blendRow, cleanPart, slice, cleanAttach, mediaCanvas, split, partFrame, roomOrder, wallFrom, sideBySide, stageLayout, LAYERS, effectiveLayers, layersOn, KINDS, KIND_IDS, GOES, FLAT, cleanShape, isFlat, cleanPlan, cleanSetup, keyOf, matchDisplay, fromSettings, byId, kindName, sizeText, ratioText, check, withSetup, PRESETS, presetFor, layoutLayers, layersText, withPreset };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoScreens = api;
})(typeof window !== 'undefined' ? window : globalThis);
