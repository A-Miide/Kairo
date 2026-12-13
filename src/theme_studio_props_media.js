// ── Background pool ───────────────────────────────────────────────────────
// The bundled backgrounds (src/backgrounds, listed by backgrounds.js) — any
// background layer can be filled with one, by path, so the pictures ship with
// the app, stay out of the saved themes, and one picture serves any number
// of themes and slides.
// ── Gradient points, as in image editors' gradient tools ──────────────────
// A bar with the live gradient across it and a marker for every stop along
// its bottom edge: click the bar to add one where you clicked, drag a
// marker to move it, click one to edit its exact colour and position, and
// a stop can come off again (at least two always stay — a gradient needs
// both ends). Shared by a shape/the canvas's Fill and a text layer's
// Color (gradientStops/gradientCss, layer_geometry.js, do the actual
// rendering everywhere this shows up).
function lerpHexColor(c1, c2, t) {
  const a = hexToRgb(c1), b = hexToRgb(c2);
  const mix = (x, y) => Math.round(x + (y - x) * t);
  return '#' + [mix(a.r, b.r), mix(a.g, b.g), mix(a.b, b.b)].map(v => v.toString(16).padStart(2, '0')).join('');
}
function colorAtStop(stops, pos) {
  const sorted = stops.slice().sort((a, b) => a.pos - b.pos);
  if (pos <= sorted[0].pos) return sorted[0].color;
  if (pos >= sorted[sorted.length - 1].pos) return sorted[sorted.length - 1].color;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (pos >= a.pos && pos <= b.pos) {
      const t = b.pos === a.pos ? 0 : (pos - a.pos) / (b.pos - a.pos);
      return lerpHexColor(a.color, b.color, t);
    }
  }
  return sorted[0].color;
}
// `getLayer`/`onChange` read and write wherever the stops actually live —
// layer.gradientStops/.angle for a fill, the same fields under a different
// name for text (renderTextProps passes its own pair) — so this one editor
// serves both without knowing which it's editing.
function gradientEditorRows(layer, onChange) {
  const bar = document.createElement('div');
  bar.className = 'ts-gradient-bar';
  let selected = 0;

  // The bundled gradients (gradients.js), as preset swatches: one
  // click sets the stops, the angle and any glows, all editable after.
  const sameStops = (a, b) => a.length === b.length && a.every((s, i) => s.pos === b[i].pos && s.color === b[i].color);
  const presets = document.createElement('div');
  presets.className = 'ts-gradient-presets';
  const markPreset = () => {
    const now = gradientStops(layer);
    presets.querySelectorAll('.ts-gradient-preset').forEach(b => {
      const p = (window.KairoGradients || []).find(x => x.id === b.dataset.id);
      b.classList.toggle('active', !!p && sameStops(now, p.stops) && (layer.angle ?? 135) === p.angle);
    });
  };
  (window.KairoGradients || []).forEach(p => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ts-gradient-preset';
    b.dataset.id = p.id;
    b.title = p.name;
    b.setAttribute('aria-label', p.name);
    b.style.background = gradientCss({ angle: p.angle, gradientStops: p.stops, gradientGlows: p.glows });
    b.addEventListener('click', () => {
      layer.gradientStops = p.stops.map(st => ({ ...st }));
      layer.angle = p.angle;
      if (p.glows) layer.gradientGlows = p.glows.map(gl => ({ ...gl })); else delete layer.gradientGlows;
      selected = 0;
      const angleInput = angleField.querySelector('input');
      if (angleInput) angleInput.value = p.angle;
      paint(); renderFields(); renderGlows(); markPreset(); onChange();
    });
    presets.appendChild(b);
  });

  const paint = () => {
    const stops = gradientStops(layer);
    markPreset();
    bar.style.background = `linear-gradient(90deg, ${stops.map(s => `${s.color} ${s.pos}%`).join(', ')})`;
    bar.querySelectorAll('.ts-gradient-stop').forEach(el => el.remove());
    stops.forEach((s, i) => {
      const m = document.createElement('div');
      m.className = 'ts-gradient-stop' + (i === selected ? ' active' : '');
      m.style.left = s.pos + '%';
      m.style.setProperty('--stop-color', s.color);
      m.title = s.color + ' at ' + Math.round(s.pos) + '%';
      m.addEventListener('mousedown', (e) => {
        e.preventDefault(); e.stopPropagation();
        bar.focus({ preventScroll: true });
        selected = i;
        paint(); renderFields();
        const startX = e.clientX;
        const barRect = bar.getBoundingClientRect();
        const startPos = s.pos;
        // A stable copy, sorted once — re-deriving via gradientStops() (it
        // always sorts) on every tick would swap which INDEX is "this"
        // stop the moment a drag carries it past a neighbour, moving the
        // wrong one from then on. Mutate the one real object directly
        // instead, and sort only once the drag actually ends.
        const working = gradientStops(layer);
        const stop = working[i];
        let moved = false;
        const move = (ev) => {
          const dx = ev.clientX - startX;
          if (Math.abs(dx) > 2) moved = true;
          stop.pos = Math.max(0, Math.min(100, startPos + (dx / barRect.width) * 100));
          layer.gradientStops = working;
          paint(); onChange();
        };
        const up_ = () => {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up_);
          if (moved) {
            working.sort((a, b) => a.pos - b.pos);
            selected = working.indexOf(stop);
            layer.gradientStops = working;
            paint(); renderFields();
          }
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up_);
      });
      bar.appendChild(m);
    });
  };
  bar.addEventListener('mousedown', (e) => {
    if (e.target !== bar) return; // a stop's own handler already ran
    bar.focus({ preventScroll: true });
    const r = bar.getBoundingClientRect();
    const pos = Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100));
    const stops = gradientStops(layer);
    const color = colorAtStop(stops, pos);
    layer.gradientStops = [...stops, { pos, color }].sort((a, b) => a.pos - b.pos);
    selected = layer.gradientStops.findIndex(s => s.pos === pos && s.color === color);
    paint(); renderFields(); onChange();
  });

  // With the bar focused (after clicking it or a stop), Delete takes off the selected stop — and only that,
  // never the layer behind the panel.
  bar.tabIndex = 0;
  bar.addEventListener('keydown', (e) => {
    if (e.key !== 'Delete' && e.key !== 'Backspace') return;
    e.preventDefault(); e.stopPropagation();
    removeSelected();
  });
  // A gradient keeps at least its two ends.
  function removeSelected() {
    const stops = gradientStops(layer);
    if (stops.length <= 2) return;
    layer.gradientStops = stops.filter((_, i) => i !== selected);
    selected = Math.max(0, selected - 1);
    paint(); renderFields(); onChange();
  }

  const fieldsRow = document.createElement('div');
  fieldsRow.className = 'ts-field-row';
  fieldsRow.style.setProperty('--cols', 3);
  function renderFields() {
    fieldsRow.innerHTML = '';
    const stops = gradientStops(layer);
    const s = stops[selected] || stops[0];
    fieldsRow.append(
      colorField(s.color, v => {
        layer.gradientStops = gradientStops(layer);
        layer.gradientStops[selected] = { ...layer.gradientStops[selected], color: v };
        paint(); onChange();
      }, 'This stop\'s colour'),
      numField('At', Math.round(s.pos), { min: 0, max: 100, unit: '%', title: 'This stop\'s position', onChange: v => {
        const arr = gradientStops(layer);
        const updated = { ...arr[selected], pos: v ?? 0 };
        arr[selected] = updated;
        arr.sort((a, b) => a.pos - b.pos);
        selected = arr.indexOf(updated);
        layer.gradientStops = arr;
        paint(); renderFields(); onChange();
      } }),
    );
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'ts-row-icon';
    del.title = 'Remove this stop';
    del.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>';
    del.disabled = stops.length <= 2;
    del.addEventListener('click', removeSelected);
    fieldsRow.appendChild(del);
  }
  // A mesh gradient's glows (the soft spots of colour over the base): each
  // one's colour, and a way to drop them for a plain sweep.
  const glowsRow = document.createElement('div');
  glowsRow.className = 'ts-gradient-glows';
  function renderGlows() {
    glowsRow.innerHTML = '';
    const glows = Array.isArray(layer.gradientGlows) ? layer.gradientGlows : [];
    glowsRow.hidden = !glows.length;
    if (!glows.length) return;
    const label = document.createElement('span');
    label.className = 'ts-gradient-glows-label';
    label.textContent = 'Glows';
    glowsRow.appendChild(label);
    glows.forEach((gl, i) => {
      const sw = makeColor(gl.color, v => {
        layer.gradientGlows = layer.gradientGlows.map((x, j) => (j === i ? { ...x, color: v } : x));
        onChange();
      });
      sw.className = 'ts-swatch-mini';
      sw.title = 'This glow\'s colour';
      glowsRow.appendChild(sw);
    });
    const off = document.createElement('button');
    off.type = 'button';
    off.className = 'ts-row-icon';
    off.title = 'Remove the glows — a plain sweep';
    off.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    off.addEventListener('click', () => { delete layer.gradientGlows; renderGlows(); markPreset(); onChange(); });
    glowsRow.appendChild(off);
  }

  const angleField = numField('Angle', layer.angle ?? 135, { min: 0, max: 360, unit: '°', onChange: v => { layer.angle = v ?? 0; markPreset(); onChange(); } });
  paint(); renderFields(); renderGlows(); markPreset();
  return [
    presets,
    fieldRow([bar]),
    fieldsRow,
    glowsRow,
    fieldRow([angleField], { cols: 2 }),
  ];
}

function useBackground(layer, bg) {
  layer.fill = 'image';
  layer.src = bg.src;
  if (bg.color) layer.color = bg.color;
}
// A picture fill picks from the operator's own media, not bundled stock — the
// same bin + smart folders as the "Library" add-image button and the Media
// Bin strip during a live service. Off entirely when the Media Bin itself is
// hidden (kairo-media-bin-hidden — service.js's own toggle): the owner's
// "if the user has media bin toggled on" (2026-09-30) reads it as consent to
// browse that media from Theme Studio too, not just as a live-service shortcut.
// Cached briefly so switching fields/undo-redo doesn't refetch on every
// render; fetchAllMediaItems' own comment already notes the round trips are
// cheap, this just keeps them off the common case entirely.
let tsMediaBinCache = null, tsMediaBinCacheAt = 0;
const TS_MEDIA_BIN_CACHE_MS = 15000;
async function fetchMediaBinImages() {
  const now = Date.now();
  if (tsMediaBinCache && now - tsMediaBinCacheAt < TS_MEDIA_BIN_CACHE_MS) return tsMediaBinCache;
  const items = (await fetchAllMediaItems()).filter(it => it.kind === 'image');
  tsMediaBinCache = items; tsMediaBinCacheAt = now;
  return items;
}
function makeMediaBinGrid(currentSrc, onPick) {
  const grid = document.createElement('div');
  grid.className = 'ts-bg-grid';
  let hidden = false;
  try { hidden = localStorage.getItem('kairo-media-bin-hidden') === '1'; } catch {}
  if (hidden) {
    grid.innerHTML = '<div class="svc-empty">Media Bin is hidden — turn it on to pick from your own pictures here.</div>';
    return grid;
  }
  grid.innerHTML = '<div class="svc-empty">Loading…</div>';
  fetchMediaBinImages().then(items => {
    grid.innerHTML = '';
    if (!items.length) { grid.innerHTML = '<div class="svc-empty">No images in your Media Bin yet.</div>'; return; }
    items.forEach(item => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ts-bg-swatch' + (item.url === currentSrc ? ' active' : '');
      b.title = item.name;
      b.setAttribute('aria-label', item.name);
      b.style.backgroundImage = cssUrl(item.url);
      b.addEventListener('click', () => {
        grid.querySelectorAll('.ts-bg-swatch').forEach(x => x.classList.toggle('active', x === b));
        onPick(item);
      });
      grid.appendChild(b);
    });
  }).catch(() => { grid.innerHTML = '<div class="svc-empty">Couldn\'t load your media right now.</div>'; });
  return grid;
}
// Asks for one image file and hands back what loadImageFile makes of it.
function pickImageFile(onLoaded) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'image/*';
  inp.addEventListener('change', async () => {
    const file = inp.files && inp.files[0];
    if (!file) return;
    let img;
    try { img = await loadImageFile(file); } catch { toast('Could not load that image', 'error'); return; }
    onLoaded(img);
  });
  inp.click();
}
function pickOwnBackground(layer, after) {
  pickImageFile(({ src }) => {
    layer.fill = 'image'; layer.src = src;
    up(); renderProps();
    if (after) after();
  });
}

// Image layer properties: the picture (with Replace…), how it fits its box,
// its corners and opacity, and a slow zoom; then its photo look.
const IMAGE_FITS = [
  { label: 'Fill the box (crop)', value: 'cover' },
  { label: 'Fit inside the box', value: 'contain' },
  { label: 'Stretch to the box', value: 'fill' },
];
function layerNameSection(panel, layer) {
  const nameInp = document.createElement('input');
  nameInp.type = 'text'; nameInp.className = 'ts-prop-input';
  nameInp.value = layer.name; nameInp.placeholder = 'Layer name';
  nameInp.addEventListener('input', () => { layer.name = nameInp.value; renderLayersList(); });
  panel.appendChild(section('layer', 'Layer', prop('Name', nameInp)));
}
// A video zone: where the live picture shows inside a screen theme.
function renderVideoZoneProps(panel, layer) {
  layerNameSection(panel, layer);
  renderLayoutProps(panel, layer);
  const hint = document.createElement('p');
  hint.className = 'setting-hint';
  hint.textContent = ZONE_INFO[layer.type].hint;
  const isVideo = layer.type === 'videozone';
  const rows = [];
  // Video: fill the zone (cropping the picture) or fit the whole picture inside it.
  if (isVideo) rows.push(prop('Picture', makeSelect([{ label: 'Fill the zone', value: 'cover' }, { label: 'Fit inside', value: 'contain' }], layer.fit === 'contain' ? 'contain' : 'cover', v => { layer.fit = v; up(); })));
  rows.push(fieldRow([numField('Corners', layer.radius || 0, { min: 0, max: 200, unit: 'px', onChange: v => { layer.radius = v ?? 0; up(); } })]));
  rows.push(fieldRow([
    numField('Frame', layer.frameWidth || 0, { min: 0, max: 60, unit: 'px', title: 'A coloured border around it', onChange: v => { layer.frameWidth = v ?? 0; up(); } }),
    swatchField('Frame colour', layer.frameColor || '#ffffff', v => { layer.frameColor = v; up(); }),
  ], { cols: 2 }));
  rows.push(fieldRow([
    numField('Shadow', layer.shadow || 0, { min: 0, max: 120, unit: 'px', title: 'A soft drop shadow under it (0: none)', onChange: v => { layer.shadow = v ?? 0; up(); } }),
    numField('Strength', layer.shadowOpacity ?? 60, { min: 0, max: 100, unit: '%', onChange: v => { layer.shadowOpacity = v ?? 60; up(); } }),
  ], { cols: 2 }));
  // Content areas: a card behind what shows there, and padding to keep it in from the edges.
  if (!isVideo) {
    rows.push(fieldRow([
      numField('Card', layer.cardOpacity || 0, { min: 0, max: 100, unit: '%', title: 'A coloured card behind the content (0: none)', onChange: v => { layer.cardOpacity = v ?? 0; up(); } }),
      swatchField('Card colour', layer.cardColor || '#000000', v => { layer.cardColor = v; up(); }),
    ], { cols: 2 }));
    rows.push(fieldRow([numField('Padding', layer.padding || 0, { min: 0, max: 200, unit: 'px', title: 'Keeps the content in from the zone\u2019s edges', onChange: v => { layer.padding = v ?? 0; up(); } })]));
  }
  rows.push(hint);
  panel.appendChild(section('style', ZONE_INFO[layer.type].name, ...rows));
}
// The areas a screen theme (a Layout's screen, Director mode) can place. Each is optional: a Layout with no
// area for something shows none of it (owner, 2026-10-19). The content zone holds anything with no area of its own.
const ZONE_INFO = {
  videozone:   { name: 'Video zone',   canvas: 'Video',  hint: 'The live picture from the video input shows here when this theme is on the screen.' },
  contentzone: { name: 'Content zone', canvas: 'Slides and verses', hint: 'Slides, Bible verses, media and the countdown show here, each with its own theme and branding, unless the theme has an area of its own for them. To style the verse text from this theme instead, add a verse text layer to it.' },
  slidezone:   { name: 'Slide zone',   canvas: 'Slide',  hint: 'Slides and Bible verses show here, each with its own theme and branding. Without a Slide zone they use the Content zone.' },
  mediazone:   { name: 'Media zone',   canvas: 'Media',  hint: 'Pictures and video from the Media Bin show here. Without a Media zone they use the Content zone; with neither, none show.' },
  timerzone:   { name: 'Timer zone',   canvas: 'Timer',  hint: 'The countdown shows here. Without a Timer zone it uses the Content zone; with neither, no countdown shows.' },
};
const isZoneType = (t) => Object.prototype.hasOwnProperty.call(ZONE_INFO, t);
function addZone(type) {
  if (!activeLook || !isZoneType(type) || type === 'videozone') return;
  const sameKind = activeLook.layers.filter(l => l.type === type).length;
  const layer = {
    id: type + '-' + Date.now(), type, name: ZONE_INFO[type].name, visible: true,
    radius: 36, frameWidth: 0, frameColor: '#ffffff', opacity: 100,
    pos: { x: 960 + sameKind * 40, y: 160 + sameKind * 40, w: 900, h: 760 },
  };
  activeLook.layers.push(layer);
  activeLayer = layer; multiSelectedLayerIds.clear();
  up(); renderProps();
}
// Adds a content zone (screen themes, Director mode): where slides and verses show.
function addContentZone() {
  if (!activeLook) return;
  const layer = {
    id: 'content-' + Date.now(), type: 'contentzone', name: 'Content zone', visible: true,
    radius: 36, frameWidth: 0, frameColor: '#ffffff', opacity: 100,
    pos: { x: 960, y: 160, w: 900, h: 760 },
  };
  activeLook.layers.push(layer);
  activeLayer = layer; multiSelectedLayerIds.clear();
  up(); renderProps();
}
// Adds a video zone (screen themes, Director mode). Half the screen to start with.
function addVideoZone() {
  if (!activeLook) return;
  const layer = {
    id: 'videozone-' + Date.now(), type: 'videozone', name: 'Video zone', visible: true,
    radius: 24, frameWidth: 0, frameColor: '#ffffff', opacity: 100,
    pos: { x: 120, y: 160, w: 760, h: 760 },
  };
  activeLook.layers.push(layer);
  activeLayer = layer; multiSelectedLayerIds.clear();
  up(); renderProps();
}

function renderImageProps(panel, layer) {
  layerNameSection(panel, layer);
  renderLayoutProps(panel, layer);

  // The picture itself, and Replace… — swaps the picture and keeps
  // everything else: its box, fade, animation.
  const thumb = document.createElement('div');
  thumb.className = 'ts-image-thumb';
  thumb.style.backgroundImage = cssUrl(layer.src);
  if (layer.qr) renderQrProps(panel, layer);
  const replace = fieldBtn('Replace…', () => pickImageFile(({ src, w, h }) => {
    // A picture in its place is a picture, not a QR code any more.
    layer.src = src; layer.naturalW = w; layer.naturalH = h; delete layer.qr;
    up(); renderProps();
  }));
  // (Its slow zoom is under Animate → Keeps moving, with every other motion.)
  panel.appendChild(section('style', 'Image',
    fieldRow([thumb, replace]),
    fieldRow([makeSelect(IMAGE_FITS, layer.fit || 'contain', v => { layer.fit = v; up(); })]),
    fieldRow([numField('Corners', layer.radius || 0, { min: 0, max: 200, unit: 'px', onChange: v => { layer.radius = v ?? 0; up(); } })], { cols: 2 })));
  renderPhotoLookProps(panel, layer);

  // The color-key "Remove background" cutout used to live here — pulled per
  // operator report that it doesn't key cleanly (a flat-color-tolerance
  // keyer can't handle a real photo background, only a true flat backdrop),
  // so it did more harm than good. removeImageBackground() itself is gone
  // too; if a real cutout tool comes back, it should be an actual
  // segmentation model, not this.
}

// Black & white, and a soft fade into the slide from one edge — the washed-
// back photo half of an announcement slide. Rendered by applyImageLook
// (layer_geometry.js) everywhere the layer is shown.
function renderPhotoLookProps(panel, layer) {
  const side = layer.fade?.side || 'none';
  const fadeSel = makeSelect([
    { label: 'None', value: 'none' }, { label: 'Left', value: 'left' }, { label: 'Right', value: 'right' },
    { label: 'Top', value: 'top' }, { label: 'Bottom', value: 'bottom' },
  ], side, v => {
    if (v === 'none') delete layer.fade; else layer.fade = { side: v, amount: layer.fade?.amount ?? 45 };
    up(); renderProps();
  });
  fadeSel.title = 'The edge the picture fades in from';
  panel.appendChild(section('style', 'Photo look',
    fieldRow([numField('Black & white', layer.grayscale || 0, { min: 0, max: 100, unit: '%', onChange: v => { layer.grayscale = v ?? 0; up(); } })]),
    fieldRow([
      labeledField('Fade', fadeSel),
      side !== 'none' && numField('Length', layer.fade.amount ?? 45, { min: 5, max: 100, unit: '%', title: 'How much of the picture the fade covers', onChange: v => { layer.fade.amount = v ?? 45; up(); } }),
    ], { cols: 2 })));
}

// Image Cycle layer properties — a slideshow of stills that advances on its
// own as a live Timer segment's countdown runs (see triggers.js's
// stage-timer totalMs/remainingMs and display.html's handleActionBadge),
// evenly spacing `sources.length` images across the whole countdown so the
// last one lands right as it hits zero. Built for the "image left / timer
// right" pre-service layout, but positioned/sized like any other layer
// (the Move tool's transform), so it isn't tied to one specific split. Editing here
// (and every static preview: the canvas below, paintLookLayers,
// buildLayerDOM's non-ticking initial paint) always shows sources[0] — the
// live advance only happens against a real running countdown on the actual
// output, not in any preview surface.
function renderImageCycleProps(panel, layer) {
  layerNameSection(panel, layer);
  renderLayoutProps(panel, layer);

  // Timing — "Each": seconds per picture, only meaningful for a scene's own
  // slideshow (a countdown's slides); blank spreads them evenly across the
  // whole countdown instead (see display.html's handleActionBadge for which
  // applies). A continuous slow zoom while each picture is up is the same
  // plain CSS animation the Image layer's has (display.html's
  // startCycleMotion), so it keeps running against a countdown that can be
  // re-timed at any moment.
  const cycleSettings = [
    fieldRow([makeSelect(IMAGE_FITS, layer.fit || 'cover', v => { layer.fit = v; up(); })]),
    fieldRow([
      numField('Each', layer.intervalSec || '', { min: 0, max: 600, unit: 's', placeholder: 'auto', title: 'Seconds per picture — empty spreads them over the countdown', onChange: v => { layer.intervalSec = v > 0 ? v : undefined; up(); } }),
      makeSelect([
        { label: 'Cut', value: 'cut' }, { label: 'Slide across', value: 'slide' }, { label: 'Crossfade', value: 'crossfade' },
      ], layer.transition || 'cut', v => { layer.transition = v; up(); }),
    ]),
    fieldRow([numField('Corners', layer.radius || 0, { min: 0, max: 200, unit: 'px', onChange: v => { layer.radius = v ?? 0; up(); } })], { cols: 2 }),
  ];

  const listWrap = document.createElement('div');
  listWrap.className = 'ts-cycle-list';
  const fileInp = document.createElement('input');
  fileInp.type = 'file'; fileInp.accept = 'image/*'; fileInp.multiple = true; fileInp.style.display = 'none';
  const uploadBtn = fieldBtn('Upload…', () => fileInp.click());
  const libBtn = fieldBtn('From Library…', () => openCycleImagePicker(layer));
  fileInp.addEventListener('change', async () => {
    for (const file of Array.from(fileInp.files || [])) {
      try {
        const { src } = await loadImageFile(file);
        layer.sources = layer.sources || [];
        layer.sources.push(src);
      } catch { toast('Could not load that image', 'error'); }
    }
    fileInp.value = '';
    up();
    renderProps();
  });
  listWrap.append(fieldRow([uploadBtn, libBtn]), fileInp);

  const grid = document.createElement('div');
  grid.className = 'ts-cycle-grid';
  (layer.sources || []).forEach((src, i) => {
    const card = document.createElement('div');
    card.className = 'ts-cycle-thumb';
    const img = document.createElement('img');
    img.src = src;
    card.appendChild(img);
    const badge = document.createElement('span');
    badge.className = 'ts-cycle-thumb-index';
    badge.textContent = String(i + 1);
    card.appendChild(badge);
    const rm = document.createElement('button');
    rm.className = 'ts-cycle-thumb-remove';
    rm.title = 'Remove';
    rm.innerHTML = '<svg width="10" height="10" viewBox="0 0 16 16"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
    rm.addEventListener('click', () => { layer.sources.splice(i, 1); up(); renderProps(); });
    card.appendChild(rm);
    grid.appendChild(card);
  });
  if (!(layer.sources || []).length) {
    const empty = document.createElement('div');
    empty.className = 'svc-empty';
    empty.textContent = 'No images yet — add at least 2 to cycle through.';
    grid.appendChild(empty);
  }
  listWrap.appendChild(grid);
  // The pictures first — they are the slideshow — then how they play.
  panel.appendChild(section('style', `Slideshow · ${(layer.sources || []).length} picture${(layer.sources || []).length === 1 ? '' : 's'}`, listWrap, ...cycleSettings));
  renderPhotoLookProps(panel, layer);
}

// Reuses fetchAllMediaItems (Theme Studio's own Media Library browser) but
// appends into layer.sources instead of setting a single image layer's src
// — a separate small overlay rather than generalizing openMediaLibraryPicker,
// since "pick one, replace src, close" and "pick any number, keep the
// picker open, append each" are different enough interactions.
let cycleImagePickerEl = null;
function closeCycleImagePicker() { cycleImagePickerEl?.remove(); cycleImagePickerEl = null; }
async function openCycleImagePicker(layer) {
  closeCycleImagePicker();
  const overlay = document.createElement('div');
  overlay.className = 'ts-media-picker-overlay';
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeCycleImagePicker(); });
  const panel = document.createElement('div');
  panel.className = 'ts-media-picker-panel';
  const header = document.createElement('div');
  header.className = 'ts-media-picker-header';
  header.innerHTML = '<span>Add from Media Library</span>';
  const closeBtn = document.createElement('button');
  closeBtn.className = 'modal-close-btn';
  closeBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg><span>Close</span>';
  closeBtn.addEventListener('click', closeCycleImagePicker);
  header.appendChild(closeBtn);
  panel.appendChild(header);
  const grid = document.createElement('div');
  grid.className = 'ts-media-picker-grid';
  grid.innerHTML = '<div class="svc-empty">Loading…</div>';
  panel.appendChild(grid);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
  cycleImagePickerEl = overlay;

  const items = (await fetchAllMediaItems()).filter(it => it.kind === 'image');
  grid.innerHTML = '';
  if (!items.length) {
    grid.innerHTML = '<div class="svc-empty">No images in your Media Library yet.</div>';
    return;
  }
  items.forEach(item => {
    const card = document.createElement('button');
    card.className = 'media-card';
    const img = document.createElement('img');
    img.src = item.url + (item.url.includes('?') ? '&' : '?') + 'w=640';   // a card shows the server's small copy, not the original
    card.appendChild(img);
    const label = document.createElement('div');
    label.className = 'media-card-label';
    label.textContent = item.name;
    card.appendChild(label);
    // Stays open — appending one image at a time is the whole point of
    // this picker being separate from the single-image one.
    card.addEventListener('click', async () => {
      try {
        const { src } = await loadImageFromUrl(item.url);
        layer.sources = layer.sources || [];
        layer.sources.push(src);
        up();
        renderProps();
      } catch { toast('Could not load that image', 'error'); }
    });
    grid.appendChild(card);
  });
}
