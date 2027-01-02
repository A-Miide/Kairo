// KAIRO — a mood's three colours: which pictures take them, the blends suggested from a picture, and the drawing of a
// picture or video in them (docs/MOOD_COLOURS_PLAN.md).
//
// A mood keeps `colors` { main, second, light } and each of its pictures says `tint: true` to use them. When the mood goes
// up, the picture carries the colours themselves (`tint: [main, second, light]`), so a screen left as it was keeps what it
// had. Dark parts of the picture take main (nearly black at the darkest), middle parts second, bright parts light.
(function (root) {
  'use strict';
  const HEX = /^#[0-9a-f]{6}$/i;
  const KEYS = ['main', 'second', 'light'];

  function clean(raw) {
    if (!raw || typeof raw !== 'object' || !KEYS.every(k => HEX.test(raw[k]))) return null;
    return Object.fromEntries(KEYS.map(k => [k, raw[k].toLowerCase()]));
  }
  // The colours a picture on a screen carries: three, or null for the picture as filmed.
  const cleanTint = (t) => (Array.isArray(t) && t.length === 3 && t.every(x => HEX.test(x)) ? t.map(x => x.toLowerCase()) : null);
  // What a picture is drawn in, for a mood's picture (`tint: true`) or one already on a screen.
  function tintOf(media, colors) {
    if (!media || typeof media !== 'object') return null;
    const c = media.tint === true ? clean(colors) : null;
    return c ? KEYS.map(k => c[k]) : cleanTint(media.tint);
  }
  // A mood's picture as it goes up: with the colours themselves, or none.
  function dressed(media, colors) {
    if (!media || typeof media !== 'object') return media;
    const { tint, ...rest } = media, t = tintOf(media, colors);
    return t ? Object.assign(rest, { tint: t }) : rest;
  }
  // A new picture in place of another keeps using the mood's colours, unless it says otherwise.
  const carry = (next, prev) => (next && typeof next === 'object' && next.tint === undefined && prev && prev.tint === true ? Object.assign({}, next, { tint: true }) : next);

  // ── Colour sums ──
  const rgbOf = (hex) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  function hslToHex(h, s, l) {
    const k = (n) => (n + (((h % 360) + 360) % 360) / 30) % 12, a = s * Math.min(l, 1 - l);
    return '#' + [0, 8, 4].map(n => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)))).toString(16).padStart(2, '0')).join('');
  }

  // ── Suggestions ──
  // Three blends for a picture, from its pixels (RGBA bytes): its own two strongest colours, the same softened, and its
  // strongest with the opposite colour. A picture with no colour to speak of gets three general ones.
  const GENERAL = [
    { name: 'Cool', colors: { main: '#1d4ed8', second: '#38bdf8', light: '#e0f2fe' } },
    { name: 'Warm', colors: { main: '#b4341c', second: '#f28c4b', light: '#ffe8d6' } },
    { name: 'Deep', colors: { main: '#4c1d95', second: '#c04a9c', light: '#fce7f3' } },
  ];
  // The backgrounds that come with Kairo are grey, light and dark only, so they take any colours exactly. What each one wears
  // until other colours are chosen:
  const BUILT_IN = '/api/media/folders/kairo/file/';
  const WARM = ['#a83a00', '#ff8a12', '#fff0a8'], BLUE = ['#0a3bd0', '#2f86ff', '#e4eeff'], VIOLET = ['#4a12b8', '#9a5cff', '#f0e2ff'];
  const TEAL = ['#00625e', '#16b8a6', '#d8fff4'], ROSE = ['#8a0f4e', '#e8488e', '#ffe0ec'], RED = ['#8f0500', '#e0220c', '#ff9a6a'], GOLD = ['#9a1206', '#f2a032', '#fff0b8'];
  const WEARS = { Pillars: WARM, Lines: RED, Horizon: WARM, Blades: TEAL, Arches: BLUE, Drift: VIOLET, Grain: BLUE,
    Halo: WARM, Curtain: ROSE, Rays: BLUE, Silk: TEAL, Molten: WARM, Fold: BLUE, Hall: VIOLET,
    Fan: WARM, Lanes: RED, Wall: WARM, Swell: WARM,
    Zoom: WARM, Glass: WARM, Spokes: BLUE, Coils: RED, Burst: BLUE, Ribbon: WARM, Sparks: GOLD };
  function ownColors(src) {
    if (typeof src !== 'string' || !src.startsWith(BUILT_IN)) return null;
    const file = decodeURIComponent(src.slice(BUILT_IN.length));
    if (!/\.mp4$/i.test(file)) return null;   // the loops are grey and wear colours; a picture (Starfield) has its own
    return WEARS[file.replace(/\.[^.]+$/, '')] || WARM;
  }
  const named = (t) => Object.fromEntries(KEYS.map((k, i) => [k, t[i]]));
  // A picture picked for a mood. One that comes with Kairo takes the mood's colours, and gives the mood its own when it has none.
  function forMood(media, colors) {
    const own = media && typeof media === 'object' ? ownColors(media.src) : null;
    return own ? { media: Object.assign({}, media, { tint: true }), colors: clean(colors) || named(own) } : { media, colors: clean(colors) };
  }
  // How bright a pixel is (0 to 255), as FS reads it below.
  const brightness = (r, g, b) => Math.min(255, Math.round((r * 0.2126 + g * 0.7152 + b * 0.0722) * 0.3 + Math.max(r, g, b) * 0.7));
  // One pixel's brightness (0 to 1) in three colours, as the page and the app's own player draw it.
  function inColors(l, t) {
    const [a, b, c] = t, mix = (x, y, k) => x.map((v, i) => Math.round(v + (y[i] - v) * k));
    return l < 0.4 ? mix(a.map(v => v * 0.08), a, l / 0.4) : l < 0.72 ? mix(a, b, (l - 0.4) / 0.32) : mix(b, c, Math.min(1, (l - 0.72) / 0.28));
  }
  const BINS = 36;
  function strongest(px) {
    const weight = new Array(BINS).fill(0), sat = new Array(BINS).fill(0);
    let total = 0, n = 0;
    for (let i = 0; i + 3 < px.length; i += 4) {
      const r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255, hi = Math.max(r, g, b), c = hi - Math.min(r, g, b);
      n++;
      if (c < 0.04) continue;
      const h = (hi === r ? ((g - b) / c + 6) % 6 : hi === g ? (b - r) / c + 2 : (r - g) / c + 4) * 60, at = Math.floor(h / 10) % BINS;
      weight[at] += c; sat[at] += c * (c / hi); total += c;
    }
    if (!n || total / n < 0.02) return null;
    // Neighbours count too, so a colour that falls across two bins is not split in half.
    const near = weight.map((w, i) => w + 0.5 * (weight[(i + BINS - 1) % BINS] + weight[(i + 1) % BINS]));
    const apart = (a, b) => { const d = Math.abs(a - b); return Math.min(d, BINS - d) * 10; };
    const top = near.indexOf(Math.max(...near));
    let other = -1;
    near.forEach((w, i) => { if (apart(i, top) >= 40 && w > near[top] * 0.12 && (other < 0 || w > near[other])) other = i; });
    const hue = (i) => i * 10 + 5;
    return { hue: hue(top), sat: Math.max(0.5, Math.min(0.9, weight[top] ? sat[top] / weight[top] : 0.6)), other: other < 0 ? null : hue(other) };
  }
  function suggest(px) {
    const s = px && px.length ? strongest(px) : null;
    if (!s) return GENERAL.map(x => ({ name: x.name, colors: Object.assign({}, x.colors) }));
    const second = s.other === null ? s.hue + 25 : s.other, across = s.hue + 180;
    return [
      { name: 'Matched', colors: { main: hslToHex(s.hue, s.sat, 0.4), second: hslToHex(second, s.sat, 0.58), light: hslToHex(second, 0.7, 0.9) } },
      { name: 'Soft', colors: { main: hslToHex(s.hue, 0.32, 0.38), second: hslToHex(s.hue + 20, 0.34, 0.62), light: hslToHex(s.hue + 20, 0.4, 0.93) } },
      { name: 'Contrast', colors: { main: hslToHex(s.hue, s.sat, 0.4), second: hslToHex(across, 0.68, 0.58), light: hslToHex(across, 0.75, 0.91) } },
    ];
  }

  // ── One colour, or a slide look ──
  function hslOf(hex) {
    const [r, g, b] = rgbOf(hex).map(v => v / 255), hi = Math.max(r, g, b), lo = Math.min(r, g, b), c = hi - lo, l = (hi + lo) / 2;
    const h = !c ? 0 : (hi === r ? ((g - b) / c + 6) % 6 : hi === g ? (b - r) / c + 2 : (r - g) / c + 4) * 60;
    return { h, s: c ? c / (1 - Math.abs(2 * l - 1)) : 0, l };
  }
  // The three colours from the one chosen: it stays as it is, as Main when it is dark enough, else as Second with a deeper Main
  // under it; Light is a pale tint of it.
  function fromOne(hex) {
    if (!HEX.test(hex)) return null;
    const c = hex.toLowerCase(), { h, s, l } = hslOf(c), sat = Math.max(s, 0.45);
    const light = hslToHex(h + 5, Math.min(0.85, sat), 0.92);
    return l <= 0.5 ? { main: c, second: hslToHex(h + 8, sat, Math.min(0.66, l + 0.2)), light }
      : { main: hslToHex(h - 5, sat, 0.36), second: c, light };
  }
  // A slide look's colours ({ bg, bg2, text, accent }) as the three: lightest last, its darkest (the near-black backdrop) left out.
  function fromLook(kit) {
    const four = kit ? [kit.bg, kit.bg2, kit.accent, kit.text].filter(x => HEX.test(x || '')) : [];
    if (four.length < 4) return null;
    const [, main, second, light] = four.map(x => x.toLowerCase()).sort((a, b) => hslOf(a).l - hslOf(b).l);
    return { main, second, light };
  }

  // WCAG contrast of two hex colours, 1 to 21.
  function contrast(a, b) {
    const lum = (hex) => { const [r, g, l] = rgbOf(hex).map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * l; };
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }
  // The average colour of RGBA pixels, or null with none to read.
  function averageOf(px) {
    const sum = [0, 0, 0];
    let n = 0;
    for (let i = 0; i + 3 < px.length; i += 4) { if (px[i + 3] < 128) continue; sum.forEach((_, k) => { sum[k] += px[i + k]; }); n++; }
    return n ? '#' + sum.map(v => Math.round(v / n).toString(16).padStart(2, '0')).join('') : null;
  }
  const api = { contrast, averageOf, KEYS, WEARS, brightness, clean, cleanTint, tintOf, dressed, carry, suggest, ownColors, forMood, inColors, fromOne, fromLook };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  root.KairoMoodColors = api;

  // ── In the page ──
  // The pixels of a Media Bin picture or video, small: a still, or three frames through the video. Empty when it cannot be read.
  const SW = 48, SH = 27, sampled = new Map();
  function pixels(media) {
    if (!sampled.has(media.src)) sampled.set(media.src, read(media).catch((err) => { console.warn('[Colours] Not read:', media.src, err && err.message); sampled.delete(media.src); return []; }));
    return sampled.get(media.src);
  }
  const once = (el, good) => new Promise((ok, bad) => {
    const t = setTimeout(() => bad(new Error('timed out')), 8000);
    el.addEventListener(good, () => { clearTimeout(t); ok(); }, { once: true });
    el.addEventListener('error', () => { clearTimeout(t); bad(new Error('did not load')); }, { once: true });
  });
  async function read(media) {
    const cv = document.createElement('canvas'); cv.width = SW; cv.height = SH;
    const g = cv.getContext('2d', { willReadFrequently: true }), out = [];
    const take = (el) => { g.drawImage(el, 0, 0, SW, SH); out.push(...g.getImageData(0, 0, SW, SH).data); };
    const src = root.authedMediaUrl ? root.authedMediaUrl(media.src) : media.src;
    if (media.kind !== 'file') { const i = new Image(), loaded = once(i, 'load'); i.src = src; await loaded; take(i); return out; }
    const v = document.createElement('video'), loaded = once(v, 'loadeddata');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = src;
    try {
      await loaded;
      for (const at of [0.1, 0.5, 0.9]) {
        if (Number.isFinite(v.duration)) { const there = once(v, 'seeked'); v.currentTime = v.duration * at; await there; }
        take(v);
      }
    } finally { v.removeAttribute('src'); v.load(); }
    return out;
  }
  // The colours a background that comes with Kairo wears, by name; none for any other.
  api.ownBlend = (media) => { const own = media && ownColors(media.src); return own ? [{ name: 'Original', colors: named(own) }] : []; };
  api.suggestFor = async (media) => {
    const own = api.ownBlend(media);
    return own.length ? [...own, ...suggest([])] : suggest(media ? await pixels(media) : []);
  };
  // What a screen's background asks of the words over it (screens_logic.js wordsOver): 'white' for one in the mood's colours,
  // else its average colour, or null while that is not known; `ready` is called once when it is.
  const tones = new Map();
  api.overOf = (media, colors, ready) => {
    if (!media || !media.src) return null;
    if (tintOf(media, colors)) return 'white';
    if (!tones.has(media.src)) tones.set(media.src, { tone: null, read: readTone(media).catch((err) => { console.warn('[Colours] Not read:', media.src, err && err.message); return null; }) });
    const t = tones.get(media.src);
    if (!t.tone && ready) t.read.then((tone) => { if (tone) { t.tone = tone; ready(); } });
    return t.tone;
  };
  // A video by its still: a second copy of it is not loaded beside the one playing.
  async function readTone(media) {
    const i = new Image(), loaded = once(i, 'load');
    i.src = media.kind === 'file' ? root.KairoVideoCopies.still(media.src) : root.authedMediaUrl ? root.authedMediaUrl(media.src) : media.src;
    await loaded;
    const cv = document.createElement('canvas'); cv.width = cv.height = 16;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(i, 0, 0, 16, 16);
    return averageOf(g.getImageData(0, 0, 16, 16).data);
  }
  // A frame of a background that comes with Kairo, in colours, for a thumbnail: drawn once and kept.
  const stills = new Map(), drawnStills = new Map();
  const stillKey = (src, tint) => `${src}|${tint}`;
  api.stillIn = (src, tint) => {
    const key = stillKey(src, tint);
    if (!stills.has(key)) stills.set(key, drawStill(src, tint, 320).then(({ src: url }) => { drawnStills.set(key, url); return url; }).catch((err) => { stills.delete(key); console.warn('[Colours] No thumbnail:', src, err && err.message); return null; }));
    return stills.get(key);
  };
  // The same, as an img: with its picture already in it when it has been drawn before, so nothing blinks.
  api.stillImg = (src, tint) => {
    const i = document.createElement('img'), url = drawnStills.get(stillKey(src, tint));
    i.alt = ''; i.decoding = 'sync';
    if (url) i.src = url; else api.stillIn(src, tint).then(u => { if (u) i.src = u; });
    return i;
  };
  // The same as a picture for a slide: { src, w, h }.
  api.pictureIn = (src, tint) => drawStill(src, tint, 1920);
  async function drawStill(src, tint, width) {
    const i = new Image(), loaded = once(i, 'load');
    i.src = root.KairoVideoCopies.still(src, Math.max(640, width));
    await loaded;
    const cv = document.createElement('canvas'); cv.width = width; cv.height = Math.round(width * i.naturalHeight / i.naturalWidth);
    const g = cv.getContext('2d');
    g.drawImage(i, 0, 0, cv.width, cv.height);
    const d = g.getImageData(0, 0, cv.width, cv.height), px = d.data, ramp = Array.from({ length: 256 }, (_, l) => inColors(l / 255, tint.map(rgbOf)));
    for (let n = 0; n < px.length; n += 4) { const c = ramp[brightness(px[n], px[n + 1], px[n + 2])]; px[n] = c[0]; px[n + 1] = c[1]; px[n + 2] = c[2]; }
    g.putImageData(d, 0, 0);
    return { src: cv.toDataURL('image/jpeg', 0.9), w: cv.width, h: cv.height };
  }

  // ── Drawing ──
  // One WebGL canvas a page draws every recoloured picture, each copied to its own canvas on the page: a browser allows only
  // a few WebGL canvases at once. (A CSS filter does the same on the processor: 1080p video took over two whole cores, against
  // under one for this, 16 Dec 2026.)
  const VS = 'attribute vec2 p;varying vec2 u;void main(){u=vec2(p.x*.5+.5,.5-p.y*.5);gl_Position=vec4(p,0.,1.);}';
  // How bright a part is leans on its strongest channel: by luminance alone a full red or blue light counts as dark, and the
  // second colour would never show in most worship footage.
  const FS = `precision mediump float;varying vec2 u;uniform sampler2D t;uniform vec3 a,b,c;
    void main(){vec4 x=texture2D(t,u);float l=mix(dot(x.rgb,vec3(.2126,.7152,.0722)),max(x.r,max(x.g,x.b)),.7);
    vec3 k=l<.4?mix(a*.08,a,l/.4):l<.72?mix(a,b,(l-.4)/.32):mix(b,c,(l-.72)/.28);gl_FragColor=vec4(k,1.);}`;
  let gl = null;
  function glPage() {
    if (gl && !gl.isContextLost()) return gl;
    const cv = document.createElement('canvas');
    gl = cv.getContext('webgl', { alpha: false, antialias: false, depth: false });
    if (!gl) return null;
    const shader = (type, text) => { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); return s; };
    const p = gl.createProgram();
    gl.attachShader(p, shader(gl.VERTEX_SHADER, VS)); gl.attachShader(p, shader(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(p); gl.useProgram(p);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const at = gl.getAttribLocation(p, 'p');
    gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
    gl.kairoAt = ['a', 'b', 'c'].map(k => gl.getUniformLocation(p, k));
    return gl;
  }
  const EASE = 1.5;   // seconds, as the lights ease to a new colour (kairo-lighting engine.rs FOLLOW_EASE)

  // Draws `el` (an img or a video) in three colours on a canvas of its own, to put where `el` would show. `to(tint)` eases to
  // new colours; `stop()` ends it. `onFrame` runs once, when the first picture is on the canvas. Null where WebGL is missing.
  api.paint = function (el, tint, onFrame) {
    if (!glPage()) return null;
    const canvas = document.createElement('canvas'), g2 = canvas.getContext('2d');
    const isVideo = () => el.tagName === 'VIDEO';
    let now = tint.map(rgbOf), want = now, tex = null, texOf = null, stopped = false, easing = 0, shown = false, last = 0, drawn = 0, waiting = 0;
    function draw(fresh) {
      const vw = el.videoWidth || el.naturalWidth, vh = el.videoHeight || el.naturalHeight;
      if (stopped || !vw || !vh || (isVideo() && el.readyState < 2)) return;
      const g = glPage();
      if (!g) return;
      // No more pixels than it is shown at.
      const k = Math.min(1, Math.max(64, (canvas.clientWidth || vw) * (root.devicePixelRatio || 1)) / vw), w = Math.round(vw * k), h = Math.round(vh * k);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      if (g.canvas.width < w) g.canvas.width = w;
      if (g.canvas.height < h) g.canvas.height = h;
      if (texOf !== g) {
        tex = g.createTexture(); texOf = g; fresh = true;
        g.bindTexture(g.TEXTURE_2D, tex);
        [g.TEXTURE_MIN_FILTER, g.TEXTURE_MAG_FILTER].forEach(x => g.texParameteri(g.TEXTURE_2D, x, g.LINEAR));
        [g.TEXTURE_WRAP_S, g.TEXTURE_WRAP_T].forEach(x => g.texParameteri(g.TEXTURE_2D, x, g.CLAMP_TO_EDGE));
      } else g.bindTexture(g.TEXTURE_2D, tex);
      if (fresh) g.texImage2D(g.TEXTURE_2D, 0, g.RGB, g.RGB, g.UNSIGNED_BYTE, el);
      now.forEach((c, i) => g.uniform3f(g.kairoAt[i], c[0] / 255, c[1] / 255, c[2] / 255));
      g.viewport(0, g.canvas.height - h, w, h);
      g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
      g2.drawImage(g.canvas, 0, 0, w, h, 0, 0, w, h);
      drawn++;
      if (api.onDraw) api.onDraw();
      if (!shown) { shown = true; if (onFrame) onFrame(); }
    }
    function ease(t) {
      easing = 0;
      if (stopped) return;
      const a = 1 - Math.exp(-Math.min(0.1, last ? (t - last) / 1000 : 0.016) / EASE);
      last = t;
      let far = 0;
      now = now.map((c, i) => c.map((v, j) => { const d = want[i][j] - v; far = Math.max(far, Math.abs(d)); return v + d * a; }));
      if (far < 0.5) { now = want; last = 0; } else easing = requestAnimationFrame(ease);
      draw(false);
    }
    // Each new frame once: without requestVideoFrameCallback, only when the video has moved on.
    function follow() {
      const mine = ++waiting, byFrame = !!el.requestVideoFrameCallback && !document.documentElement.classList.contains('is-capture');   // a hidden window gets no frames
      let at = -1;
      const next = () => (byFrame ? el.requestVideoFrameCallback(tick) : requestAnimationFrame(tick));
      const tick = () => {
        if (stopped || mine !== waiting) return;
        next();   // first, so one frame that fails to draw does not end the rest
        if (byFrame || el.currentTime !== at) { at = el.currentTime; draw(true); }
      };
      el.addEventListener('loadeddata', () => { if (mine === waiting) draw(true); }, { once: true });
      next();
    }
    function start() {
      const it = el;
      if (isVideo()) follow();
      else if (el.complete && el.naturalWidth) requestAnimationFrame(() => draw(true));
      else el.addEventListener('load', () => { if (it === el) draw(true); }, { once: true });
    }
    // The graphics card was reset (a screen unplugged and back): a still picture has no next frame to draw itself with.
    canvas.addEventListener('contextrestored', () => draw(true));
    start();
    return {
      canvas,
      drawn: () => drawn,
      // The same clip from something else (a lighter copy, its still): drawn from that from now on, with no gap.
      use(other) { el = other; waiting++; start(); },
      to(t) { want = t.map(rgbOf); if (!easing) easing = requestAnimationFrame(ease); },
      stop() { stopped = true; cancelAnimationFrame(easing); canvas.remove(); if (tex && texOf && !texOf.isContextLost()) texOf.deleteTexture(tex); tex = null; },
    };
  };
  // A small preview in the app: `el` (showing `src`) in `holder`, with its recoloured canvas over it. `el` itself is never seen: the
  // ones that come with Kairo are grey files. Until the first frame, a still in the colours stands in. Stops by itself once
  // taken off the page.
  api.preview = function (holder, el, tint, src) {
    const still = src && root.KairoVideoCopies.still(src) ? api.stillImg(src, tint) : null;
    const p = api.paint(el, tint, () => { if (still) still.remove(); });
    if (!p) return;
    [still, p.canvas].forEach((n) => { if (!n) return; n.className = el.className; n.style.cssText = el.style.cssText; holder.appendChild(n); });
    el.style.opacity = '0';
    const watch = setInterval(() => { if (!p.canvas.isConnected) { clearInterval(watch); p.stop(); } }, 1000);
  };
})(typeof window !== 'undefined' ? window : globalThis);
