// KAIRO — cropping a picture in the slide editor and Theme Studio. The Crop tool (or a double-click on a picture) shows
// the whole picture: the part that is kept stays bright, the edges trim it, and dragging inside moves the picture under the
// frame. Enter, ✓ or a click outside keeps it; Escape or × leaves the picture as it was. The layer keeps its whole picture
// and `crop` says what is cut (layer_geometry.js croppedBox draws it), so a crop can always be opened again.
'use strict';

// ── The arithmetic ───────────────────────────────────────────────────
// In pixels of the design's canvas: F is the frame (what is kept), P the whole picture, O the point the layer turns about.
const CROP_MIN = 24;
const cropClamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// `layer` ready to crop; `natural` is the picture's own size, `canvas` the design's.
function cropOpen(layer, natural, canvas) {
  const ux = canvas.w / 1920, uy = canvas.h / 1080, p = layer.pos || { x: 0, y: 0, w: 1920, h: 1080 };
  const B = { x: p.x * ux, y: p.y * uy, w: p.w * ux, h: p.h * uy };
  const c = { l: 0, t: 0, r: 0, b: 0, ...(layer.crop || {}) };
  const keepW = 1 - c.l - c.r, keepH = 1 - c.t - c.b;
  const ratio = (natural.w * keepW) / (natural.h * keepH);
  const fit = layer.fit || 'contain';
  let w = B.w, h = B.h;
  if (fit === 'cover') { w = Math.max(B.w, B.h * ratio); h = w / ratio; }
  else if (fit !== 'fill') { w = Math.min(B.w, B.h * ratio); h = w / ratio; }
  const R = { x: B.x + (B.w - w) / 2, y: B.y + (B.h - h) / 2, w, h };   // where the kept part is drawn
  const P = { x: R.x - c.l / keepW * w, y: R.y - c.t / keepH * h, w: w / keepW, h: h / keepH };
  return { F: fit === 'cover' ? B : R, P, O: { x: B.x + B.w / 2, y: B.y + B.h / 2 } };
}
// A handle dragged by (dx, dy): its edges follow, never past the picture. `ratio` keeps the frame's shape.
function cropDrag(st, dir, dx, dy, ratio = 0) {
  const { F, P } = st;
  const sx = dir.includes('e') ? 1 : dir.includes('w') ? -1 : 0, sy = dir.includes('s') ? 1 : dir.includes('n') ? -1 : 0;
  const right = F.x + F.w, bottom = F.y + F.h;
  // The room from the edge that stays put (or, for a side kept in shape, evenly from the middle).
  const roomW = sx > 0 ? P.x + P.w - F.x : sx < 0 ? right - P.x : 2 * Math.min(F.x + F.w / 2 - P.x, P.x + P.w - F.x - F.w / 2);
  const roomH = sy > 0 ? P.y + P.h - F.y : sy < 0 ? bottom - P.y : 2 * Math.min(F.y + F.h / 2 - P.y, P.y + P.h - F.y - F.h / 2);
  let w = F.w + sx * dx, h = F.h + sy * dy;
  if (ratio > 0) {
    if (!sx) w = h * ratio;
    else if (sy && Math.abs(dy) * ratio > Math.abs(dx)) w = h * ratio;
    w = cropClamp(w, Math.max(CROP_MIN, CROP_MIN * ratio), Math.min(roomW, roomH * ratio));
    h = w / ratio;
  } else {
    w = sx ? cropClamp(w, CROP_MIN, roomW) : F.w;
    h = sy ? cropClamp(h, CROP_MIN, roomH) : F.h;
  }
  const x = sx < 0 ? right - w : sx > 0 ? F.x : F.x + (F.w - w) / 2;
  const y = sy < 0 ? bottom - h : sy > 0 ? F.y : F.y + (F.h - h) / 2;
  return { ...st, F: { x, y, w, h } };
}
// The picture moved under the frame, always filling it.
function cropPan(st, dx, dy) {
  const { F, P } = st;
  return { ...st, P: { ...P, x: cropClamp(P.x + dx, F.x + F.w - P.w, F.x), y: cropClamp(P.y + dy, F.y + F.h - P.h, F.y) } };
}
// The largest frame of a shape that fits the picture, about where the frame was.
function cropPreset(st, ratio) {
  const { F, P } = st;
  const w = Math.min(P.w, P.h * ratio), h = w / ratio;
  return { ...st, F: { w, h, x: cropClamp(F.x + F.w / 2 - w / 2, P.x, P.x + P.w - w), y: cropClamp(F.y + F.h / 2 - h / 2, P.y, P.y + P.h - h) } };
}
// What the layer keeps: { pos, crop } (crop null when nothing is cut).
function cropClose(st, natural, canvas, rotation = 0) {
  const { F, P, O } = st, ux = canvas.w / 1920, uy = canvas.h / 1080;
  // The frame was drawn turned about O; the layer turns about its own middle, so the middle is where it was seen.
  const a = rotation * Math.PI / 180, cx = F.x + F.w / 2 - O.x, cy = F.y + F.h / 2 - O.y;
  const mx = O.x + cx * Math.cos(a) - cy * Math.sin(a), my = O.y + cx * Math.sin(a) + cy * Math.cos(a);
  const pos = { x: Math.round((mx - F.w / 2) / ux), y: Math.round((my - F.h / 2) / uy), w: Math.round(F.w / ux), h: Math.round(F.h / uy) };
  const part = (v) => Math.round(Math.max(0, v) * 1e5) / 1e5;
  const crop = { l: part((F.x - P.x) / P.w), t: part((F.y - P.y) / P.h), r: part((P.x + P.w - F.x - F.w) / P.w), b: part((P.y + P.h - F.y - F.h) / P.h) };
  if (Math.max(crop.l, crop.t, crop.r, crop.b) < 0.002) return { pos, crop: null };
  crop.ar = Math.round((natural.w * (1 - crop.l - crop.r)) / (natural.h * (1 - crop.t - crop.b)) * 1e4) / 1e4;
  return { pos, crop };
}

// A picture that fills its own box, so every handle transforms it freely: corners keep its shape, sides stretch it. One that was
// fitted inside a box (`contain`) takes the box it was drawn in; one that covered its box (`cover`) keeps that box, the hidden
// edges cropped. It looks as it did.
function pictureAsBox(layer, natural, canvas) {
  return { ...cropClose(cropOpen(layer, natural, canvas), natural, canvas, layer.rotation || 0), fit: 'fill' };
}

if (typeof module !== 'undefined' && module.exports) module.exports = { pictureAsBox, cropOpen, cropDrag, cropPan, cropPreset, cropClose };

// ── The tool ─────────────────────────────────────────────────────────
// A picture's own size: kept on the layer since it was added, else read from the file.
function tsPictureSize(layer) {
  if (layer.naturalW > 0 && layer.naturalH > 0) return Promise.resolve({ w: layer.naturalW, h: layer.naturalH });
  return new Promise((ok, no) => {
    const video = isVideoLayerSrc(layer.src), el = document.createElement(video ? 'video' : 'img');
    el.onerror = () => no(new Error('unreadable picture'));
    el[video ? 'onloadedmetadata' : 'onload'] = () => {
      const w = video ? el.videoWidth : el.naturalWidth, h = video ? el.videoHeight : el.naturalHeight;
      if (w && h) ok({ w, h }); else no(new Error('picture with no size'));
    };
    if (video) el.preload = 'metadata';
    el.src = typeof authedMediaUrl === 'function' ? authedMediaUrl(layer.src) : layer.src;
  });
}

function tsTakeBox(layer, natural) {
  const { pos, crop, fit } = pictureAsBox(layer, natural, themeCanvasSize(activeLook));
  Object.assign(layer, { pos, fit, naturalW: natural.w, naturalH: natural.h });
  if (crop) layer.crop = crop; else delete layer.crop;
}
// A picture saved with a fit of its own, when it is selected. Saved with the operator's next change, not by looking at it.
function tsFreePicture(layer) {
  const fits = () => layer.type === 'image' && layer.src && layer.fit !== 'fill' && !layer.qr && !layer.locked && layer !== baseBgLayer() && activeLook?.layers.includes(layer);
  if (!fits()) return;
  if (layer.naturalW > 0 && layer.naturalH > 0) { tsTakeBox(layer, { w: layer.naturalW, h: layer.naturalH }); return; }
  const look = activeLook;
  const later = (size) => {
    if (activeLook !== look || !fits()) return;
    if (tsDrag) { setTimeout(() => later(size), 200); return; }   // mid-gesture: after it
    tsTakeBox(layer, size);
    renderPreview();
    if (activeLayer === layer) renderProps();
  };
  tsPictureSize(layer).then(later).catch(() => {});   // unreadable: it stays as it is
}

const tsCrop = typeof document === 'undefined' ? null : (() => {
  const RATIOS = [['Free', 0], ['16:9', 16 / 9], ['4:3', 4 / 3], ['1:1', 1]];
  let now = null;   // { layer, look, natural, canvas, st, ratio, host, ... } while cropping

  // The picture the tool works on: the one selected, else the only one there is.
  function target() {
    if (!activeLook || multiSelectedLayerIds.size > 1) return null;
    const can = (l) => l && l.type === 'image' && l.src && !l.qr && !l.locked && l.visible !== false;
    if (activeLayer && activeLayer !== baseBgLayer()) return can(activeLayer) ? activeLayer : null;
    const all = activeLook.layers.filter(can);
    return all.length === 1 ? all[0] : null;
  }

  async function open(layer = target()) {
    if (now || !layer) return;
    const look = activeLook;
    let natural;
    try { natural = await tsPictureSize(layer); } catch { toast('This picture can’t be opened to crop', 'error'); return; }
    if (now || activeLook !== look || !look.layers.includes(layer)) return;
    if (activeLayer !== layer) { activeLayer = layer; multiSelectedLayerIds.clear(); renderLayersList(); renderProps(); }
    ensurePos(layer);
    selectTool('move');
    const canvas = themeCanvasSize(look);
    now = { layer, look, natural, canvas, st: cropOpen(layer, natural, canvas), ratio: 0 };
    build();
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onOutside, true);
    window.addEventListener('resize', place);
    sync();
  }

  function build() {
    const wrap = document.querySelector('.ts-preview-wrap');
    const host = now.host = document.createElement('div');
    host.className = 'ts-crop';
    const turn = now.turn = document.createElement('div');
    turn.className = 'ts-crop-turn';
    const pic = now.pic = document.createElement('div');
    pic.className = 'ts-crop-pic';
    if (isVideoLayerSrc(now.layer.src)) {
      const v = document.createElement('video');
      v.muted = true; v.loop = true; v.autoplay = true; v.playsInline = true;
      window.KairoVideoCopies.preview(v, now.layer.src);
      pic.appendChild(v);
      v.play().catch(() => {});
    } else {
      const art = document.createElement('div');
      art.style.backgroundImage = cssUrl(now.layer.src);
      pic.appendChild(art);
    }
    const shade = now.shade = document.createElement('div');   // darkens the picture all round the frame
    shade.className = 'ts-crop-shade';
    pic.appendChild(shade);
    const frame = now.frame = document.createElement('div');
    frame.className = 'ts-crop-frame';
    ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].forEach(dir => {
      const h = document.createElement('div');
      h.className = `ts-handle ts-handle-${dir}`;
      h.addEventListener('mousedown', (e) => drag(e, dir));
      frame.appendChild(h);
    });
    frame.addEventListener('mousedown', (e) => drag(e, null));
    turn.append(pic, frame);
    host.appendChild(turn);

    const bar = now.bar = document.createElement('div');
    bar.className = 'ts-crop-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Crop');
    const button = (text, title, run, cls = '') => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ts-crop-btn' + (cls ? ' ' + cls : ''); b.title = title;
      if (text.startsWith('<')) { b.innerHTML = text; b.setAttribute('aria-label', title); } else b.textContent = text;
      b.addEventListener('click', run);
      bar.appendChild(b);
      return b;
    };
    const line = () => bar.appendChild(Object.assign(document.createElement('span'), { className: 'ts-tool-sep' }));
    now.shapes = RATIOS.map(([name, r]) => button(name, r ? `Keep the crop ${name}` : 'Any shape', () => {
      now.ratio = r;
      if (r) now.st = cropPreset(now.st, r);
      place();
    }));
    line();
    button('Reset', 'Show the whole picture', () => { now.ratio = 0; now.st = { ...now.st, F: { ...now.st.P } }; place(); });
    line();
    const icon = (d) => `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
    button(icon('<path d="M6 6l12 12M18 6L6 18"/>'), 'Cancel (Esc)', () => close(false));
    button(icon('<path d="M5 12.5l4.5 4.5L19 7.5"/>'), 'Crop (Enter)', () => close(true), 'is-done');
    wrap.append(host, bar);
    place();
  }

  const px = (el, r) => { el.style.left = r.x + 'px'; el.style.top = r.y + 'px'; el.style.width = r.w + 'px'; el.style.height = r.h + 'px'; };
  function place() {
    const stage = tsStageEl();
    if (!now || !stage) return;
    const { F, P, O } = now.st, k = now.k = stage.clientWidth / now.canvas.w;
    px(now.host, { x: stage.offsetLeft + stage.clientLeft, y: stage.offsetTop + stage.clientTop, w: stage.clientWidth, h: stage.clientHeight });
    now.turn.style.transformOrigin = `${O.x * k}px ${O.y * k}px`;
    now.turn.style.transform = `rotate(${now.layer.rotation || 0}deg)`;
    px(now.pic, { x: P.x * k, y: P.y * k, w: P.w * k, h: P.h * k });
    px(now.shade, { x: (F.x - P.x) * k, y: (F.y - P.y) * k, w: F.w * k, h: F.h * k });
    px(now.frame, { x: F.x * k, y: F.y * k, w: F.w * k, h: F.h * k });
    now.shapes.forEach((b, i) => b.setAttribute('aria-pressed', String(RATIOS[i][1] === now.ratio)));
    const own = stage.querySelector(`[data-layer-id="${CSS.escape(now.layer.id)}"]`);   // the layer itself, drawn here instead
    if (own) own.style.visibility = 'hidden';
    document.querySelectorAll('.ts-bleed').forEach(el => el.remove());
  }

  function drag(e, dir) {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const from = { x: e.clientX, y: e.clientY }, start = now.st, a = -(now.layer.rotation || 0) * Math.PI / 180;
    const move = (ev) => {
      if (!now) return;
      const sx = (ev.clientX - from.x) / now.k, sy = (ev.clientY - from.y) / now.k;
      const dx = sx * Math.cos(a) - sy * Math.sin(a), dy = sx * Math.sin(a) + sy * Math.cos(a);
      now.st = dir ? cropDrag(start, dir, dx, dy, now.ratio || (ev.shiftKey ? start.F.w / start.F.h : 0)) : cropPan(start, dx, dy);
      place();
    };
    const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  }

  // Every key is the crop's while it is open: Delete or an arrow must not reach the layer behind it.
  function onKey(e) {
    if (e.key === 'Enter' || e.key === 'Escape') {
      if (e.key === 'Enter' && now.bar.contains(document.activeElement)) return;   // the button in focus
      e.preventDefault(); e.stopImmediatePropagation();
      close(e.key === 'Enter');
    } else if (e.key !== 'Tab' && e.key !== ' ') e.stopImmediatePropagation();
  }
  function onOutside(e) { if (!now.host.contains(e.target) && !now.bar.contains(e.target) && !e.target.closest('#ts-crop-btn')) close(true); }

  function close(keep) {
    if (!now) return;
    const { layer, look, natural, canvas, st } = now;
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onOutside, true);
    window.removeEventListener('resize', place);
    now.host.remove(); now.bar.remove();
    now = null;
    if (activeLook !== look || !look.layers.includes(layer)) { sync(); return; }
    const was = cropOpen(layer, natural, canvas);
    const same = ['F', 'P'].every(k => ['x', 'y', 'w', 'h'].every(v => Math.abs(was[k][v] - st[k][v]) < 0.5));
    if (keep && !same) {
      const { pos, crop } = cropClose(st, natural, canvas, layer.rotation || 0);
      layer.pos = pos;
      if (crop) layer.crop = crop; else delete layer.crop;
      up();
    } else renderPreview();
    renderProps();
    sync();
  }

  const btn = document.getElementById('ts-crop-btn');
  btn?.addEventListener('click', () => (now ? close(true) : open()));
  function sync() {
    if (!btn) return;
    btn.disabled = !now && !target();
    if (!now) btn.blur();
    btn.classList.toggle('active', !!now);
    btn.setAttribute('aria-pressed', String(!!now));
  }
  return { open, close, sync, isOpen: () => !!now };
})();
