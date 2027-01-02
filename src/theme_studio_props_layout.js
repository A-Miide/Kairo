// ── Layout (free-canvas) props — Alignment / Position / Dimension ─────────
// Chain-link state for the W/H fields (transformControls) — whether typing
// one dimension scales the other proportionally, same idea as corner-drag
// already locking aspect ratio for an image (tsDragMove), just extended to
// the numeric fields. Transient UI preference, not theme data, so it's
// tracked here by layer id rather than adding a field to the layer object
// itself (which would bloat every saved/exported theme with UI state).
// Defaults locked — unlinking is the deliberate opt-out for "scale just
// this one dimension".
const layerAspectLock = new Map();

// What a number box's edit starts from, kept from when it is picked until its value is set. Each digit typed is worked out from
// this: from the one before, the 9 of 900 would squash the box for good.
function whereItStarted(field, read) {
  let start = null;
  const keep = () => { start = read(); };
  field.querySelector('input').addEventListener('focus', keep);
  field.querySelector('input').addEventListener('change', keep);
  field.querySelector('.ts-field-label')?.addEventListener('pointerdown', keep);
  return () => start;
}

// A layer's Position: align to the canvas, X / Y / W / H with the W–H link,
// the angle and Reset to layout — every one kept in step while the layer is
// dragged, resized or turned on the canvas (tsSyncPosInputs). The fields
// themselves; renderLayoutProps below lays them out as the Position section,
// and the multi-select Align/Transform panel (renderProps) builds its own
// group equivalent from the same idea for several layers at once.
function transformControls(layer) {
  const cur = measurePos(layer);
  const isText = layer.type === 'text';

  // X / Y / W / H as design tools show them: compact boxes, two to a line.
  // (A text box's height of 0 means "as tall as its text": shown as auto.)
  const posField = (key, label, min, max, { aspect = false } = {}) => {
    const autoH = key === 'h' && isText;
    const f = numField(label, autoH && !cur.h ? '' : Math.round(cur[key]), {
      min, max, placeholder: autoH ? 'auto' : '',
      title: autoH ? 'Height — leave empty to fit the text' : '',
      onChange: (v) => {
        const p = ensurePos(layer), was = from() || { ...p };
        p[key] = Math.round(v ?? 0);
        if (aspect) {
          const linked = (layerAspectLock.get(layer.id) ?? true) && was.w > 0 && was.h > 0;
          const other = key === 'w' ? 'h' : 'w';
          p[other] = linked && p[key] > 0 ? Math.max(1, Math.round(was[other] * p[key] / was[key])) : was[other];
          tsSyncPosInputs(layer);
        }
        up();
      },
    });
    const from = whereItStarted(f, () => ({ ...tsBoxNow(layer) }));
    f.querySelector('input').dataset.posInput = key;
    // A layer following its verse is placed under it, not at its own Y.
    if (key === 'y' && layer.follows) {
      const inp = f.querySelector('input');
      inp.disabled = true;
      inp.value = '';
      inp.placeholder = 'under the verse';
      inp.title = 'Placed just under the verse — turn off "Follows the verse", or drag it, to set its own position';
    }
    return f;
  };

  // Alignment: snap the box to canvas edges/center.
  const alignWrap = document.createElement('div');
  alignWrap.className = 'ts-align-group';
  [
    ['left',     p => { p.x = 0; }],
    ['h-center', p => { p.x = Math.round((TS_DESIGN_W - p.w) / 2); }],
    ['right',    p => { p.x = TS_DESIGN_W - p.w; }],
    ['top',      p => { p.y = 0; }],
    ['v-center', p => { p.y = Math.round((TS_DESIGN_H - tsEffectiveH(layer, p)) / 2); }],
    ['bottom',   p => { p.y = TS_DESIGN_H - tsEffectiveH(layer, p); }],
  ].forEach(([kind, act]) => {
    alignWrap.appendChild(tsAlignIconBtn(kind, () => {
      const p = ensurePos(layer);
      act(p);
      renderPreview();
      tsSyncPosInputs(layer);
      tsSave();
    }));
  });

  // Chain link — locked (default) means typing W or H scales the other
  // dimension to keep the box's current proportions; unlinked scales just
  // that one field. Per-layer, not persisted (see layerAspectLock's own
  // comment above).
  const linked = layerAspectLock.get(layer.id) ?? true;
  const linkBtn = document.createElement('button');
  linkBtn.type = 'button';
  linkBtn.className = 'ts-aspect-link ts-row-icon ts-link-mid' + (linked ? ' active' : '');
  linkBtn.title = linked ? 'Width/Height are linked — click to unlink' : 'Width/Height are unlinked — click to link';
  linkBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 15l6-6"/><path d="M11 6l1.5-1.5a3.54 3.54 0 0 1 5 5L16 11"/><path d="M13 18l-1.5 1.5a3.54 3.54 0 0 1-5-5L8 13"/></svg>';
  linkBtn.addEventListener('click', () => {
    const now = !(layerAspectLock.get(layer.id) ?? true);
    layerAspectLock.set(layer.id, now);
    linkBtn.classList.toggle('active', now);
    linkBtn.title = now ? 'Width/Height are linked — click to unlink' : 'Width/Height are unlinked — click to link';
  });
  const far = layer.type === 'image' ? 4 : 1;   // a picture may be larger than the canvas and hang over its edges
  const parts = {
    align: alignWrap,
    x: posField('x', 'X', -TS_DESIGN_W * far, TS_DESIGN_W * far), y: posField('y', 'Y', -TS_DESIGN_H * far, TS_DESIGN_H * far),
    w: posField('w', 'W', 40, TS_DESIGN_W * far, { aspect: true }), h: posField('h', 'H', 0, TS_DESIGN_H * far, { aspect: true }),
    link: linkBtn, rotation: null, reset: null,
  };

  // Rotation, about the layer's own centre — a countdown running up the side
  // of the screen, a tilted photo, a slanted headline. Turned with the handle
  // under the box on the canvas, as in any editor; this is the exact angle,
  // kept in step while the handle turns (tsSyncPosInputs). Only for a layer
  // with its own box: a layout-preset text layer centres itself with a
  // transform, and the canvas fill is always the whole screen.
  const isCanvasFill = layer.type === 'background' && !layer.pos;
  if ((layer.pos || !isText) && !isCanvasFill) {
    const rot = numField('↻', Math.round(layer.rotation || 0), {
      min: -180, max: 180, unit: '°', title: 'Rotation — or turn it with the round handle under the box',
      onChange: (v) => { layer.rotation = v || 0; if (isText) ensurePos(layer); up(); },
    });
    rot.querySelector('input').dataset.posInput = 'rotation';
    parts.rotation = rot;
  }
  // Escape hatch back to the layout preset once a layer has been freed — an
  // icon in the row's icon column, as a design tool's small actions are. Not for a shape: without its box it
  // would become a second canvas.
  if (layer.pos && layer.type !== 'background') {
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'ts-aspect-link ts-row-icon';
    reset.title = 'Reset to layout — put this layer back where the theme\'s layout places it';
    reset.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>';
    reset.addEventListener('click', () => {
      delete layer.pos;
      up();
      renderProps();
    });
    parts.reset = reset;
  }
  return parts;
}
// The Transform section itself, in the panel on the right: align on its own
// row, X/Y, then W/H with the link, then angle and reset sharing a row — the
// same layout every layer type with a box gets (renderBgProps, renderImageProps,
// renderImageCycleProps, renderMotionProps, renderTextProps).
function renderLayoutProps(panel, layer) {
  const t = transformControls(layer);
  const kids = [
    fieldRow([t.align]),
    fieldRow([t.x, t.y]),
    fieldRow([t.w, t.h, t.link]),
  ];
  const rotRow = [t.rotation, t.reset].filter(Boolean);
  if (rotRow.length) kids.push(fieldRow(rotRow, { cols: 2 }));
  panel.appendChild(section('props', 'Transform', ...kids));
}

// ── Animate tab ───────────────────────────────────────────────────────────
// How a layer arrives when its slide goes live (build-in: its own animation,
// delay and duration, so a slide's pieces arrive one after another — a text
// layer can come in word by word or letter by letter) and what it keeps
// doing once it's there (idle: float, drift, breathe, sway, pulse). Play
// replays the whole slide's build-ins on the canvas.
function renderAnimateProps(panel, layer) {
  const M = window.KairoMotion;
  if (!M) return;

  const b = M.normalizeBuild(layer.build);
  const isText = layer.type === 'text';
  const builds = M.BUILDS.filter(x => !x.text || isText).map(x => ({ label: x.label, value: x.id }));
  const setBuild = (patch) => {
    layer.build = { ...M.normalizeBuild(layer.build), ...patch };
    if (layer.build.type === 'none') delete layer.build;
    up();
  };
  const arrives = [fieldRow([makeSelect(builds, b.type, v => { setBuild({ type: v }); renderProps(); })])];
  if (b.type !== 'none') arrives.push(fieldRow([
    numField('Delay', b.delay, { min: 0, max: 10, step: 0.1, unit: 's', title: 'How long after the slide appears', onChange: v => setBuild({ delay: v ?? 0 }) }),
    numField('Length', b.duration, { min: 0.1, max: 5, step: 0.1, unit: 's', title: 'How long the animation takes', onChange: v => setBuild({ duration: v ?? 0.8 }) }),
  ]));
  panel.appendChild(section('animate', 'Arrives', ...arrives));

  const m = M.normalizeIdle(layer.idle);
  const setIdle = (patch) => {
    layer.idle = { ...M.normalizeIdle(layer.idle), ...patch };
    if (layer.idle.type === 'none') delete layer.idle;
    up();
  };
  // One list of motions for every layer. A picture's slow zoom (layer.motion,
  // the renderers' own Ken Burns animation) is one of them, so a picture never
  // has a second motion control somewhere else.
  const isPicture = layer.type === 'image' || layer.type === 'image-cycle';
  const motions = M.IDLES.map(x => ({ label: x.label, value: x.id }));
  if (isPicture) motions.splice(1, 0, { label: 'Slow zoom', value: 'kenburns' });
  // A text layer can also scroll across its box like a news ticker (the Ticker and Scroll — Fill Screen presets use it,
  // and it works on a free-canvas box just as well). It is one of the motions, not a switch of its own: choosing it
  // turns the others off, and its speed is the seconds one full loop takes.
  if (isText) motions.push({ label: 'Scroll', value: 'scroll' });
  const scrolling = isText && !!layer.scroll?.enabled;
  const current = scrolling ? 'scroll' : (isPicture && layer.motion === 'kenburns' ? 'kenburns' : m.type);
  const moving = [fieldRow([makeSelect(motions, current, v => {
    if (isText) layer.scroll = { enabled: v === 'scroll', speed: layer.scroll?.speed || 15 };
    if (isPicture) layer.motion = v === 'kenburns' ? 'kenburns' : 'none';
    setIdle({ type: v === 'kenburns' || v === 'scroll' ? 'none' : v });
    renderProps();
  })])];
  if (current === 'scroll') moving.push(fieldRow([
    numField('One loop', layer.scroll.speed, { min: 3, max: 60, unit: 's', title: 'Seconds for one full loop — lower is faster', onChange: v => { layer.scroll.speed = v ?? 15; up(); } }),
  ], { cols: 2 }));
  else if (current !== 'none' && current !== 'kenburns') moving.push(fieldRow([
    numField('Amount', m.amount, { min: 1, max: 100, unit: '%', onChange: v => setIdle({ amount: v ?? 20 }) }),
    numField('Speed', m.speed, { min: 0.1, max: 3, step: 0.05, unit: '×', onChange: v => setIdle({ speed: v ?? 1 }) }),
  ]));
  panel.appendChild(section('animate', 'Keeps moving', ...moving));

  // A theme from before build-ins may still carry the old fade-and-rise entrance, shown so it can be switched off.
  if (isText && (layer.entrance || 'none') !== 'none') {
    const header = toggleField('Entrance (fade + rise)', true, () => { layer.entrance = 'none'; up(); renderProps(); });
    panel.appendChild(section('animate', null, header));
  }

  // Last, after every setting it plays: replays the whole slide's Arrives, every layer in turn, as a real transition onto it.
  const preview = fieldBtn('▶  Preview', () => tsPlayAnimations(), 'Replay this slide\'s animations, every layer in turn');
  panel.appendChild(section('animate', null, fieldRow([preview])));
}

// The canvas's size — W/H and the connected displays, in the layout tab. The same panel in every editor (theme, slide,
// timer): what the canvas is, not what any one design puts on it. Saved on the design itself.
// The smallest and largest canvas a size can be typed as.
const TS_CANVAS_MIN = 240, TS_CANVAS_MAX = 7680;
let tsSizeBase = null;   // the layers as they were when the size began changing (see setSize)
function renderCanvasSize(panel) {
  if (!activeLook) return;
  // Size — was a plain preset dropdown off in the tool bar under the canvas;
  // here with the rest of the slide's own layout, and a real W/H a size the
  // presets don't cover can be typed into directly, not just picked from a
  // synthesized "(Custom)" option nothing ever actually offered a way to
  // reach.
  const size = themeCanvasSize(activeLook);
  // Changing the shape scales every layer with it (scaleLayerToCanvas) so nothing is stretched. Each change is worked out
  // from the layers as they were when the size began changing, not from the last step: typing 2560 passes through 256,
  // and scaling there and back would round the layers away from where they started.
  const setSize = (w, h) => {
    if (!tsSizeBase || tsSizeBase.look !== activeLook) {
      tsSizeBase = { look: activeLook, size: { ...themeCanvasSize(activeLook) }, layers: new Map(activeLook.layers.map(l => [l, JSON.parse(JSON.stringify(l))])) };
    }
    const to = { w, h };
    for (const layer of activeLook.layers) {
      const was = tsSizeBase.layers.get(layer);
      if (!was) continue;
      const scaled = scaleLayerToCanvas(was, tsSizeBase.size, to);
      for (const key of ['pos', 'font', 'radius', 'shadow', 'outline']) if (scaled[key] !== undefined) layer[key] = scaled[key];
    }
    activeLook.canvasSize = to;
    renderPreview(); tsSave();
  };
  const sizeOptions = [{ label: '1920 × 1080 (Default)', value: '1920x1080' }];
  if (typeof displayOutputs === 'function' && typeof outputScreenMap === 'function') {
    const screens = outputScreenMap();
    displayOutputs().forEach(d => {
      const s = screens[d.id];
      if (s) sizeOptions.push({ label: `${d.name}: ${s.width} × ${s.height}`, value: `${s.width}x${s.height}` });
    });
  }
  const wantValue = `${size.w}x${size.h}`;
  if (!sizeOptions.some(o => o.value === wantValue)) sizeOptions.push({ label: `${size.w} × ${size.h} (Custom)`, value: wantValue });
  const sizeSel = makeSelect(sizeOptions, wantValue, v => {
    const [w, h] = v.split('x').map(Number);
    if (w && h) { setSize(w, h); tsSizeBase = null; renderProps(); }
  });
  sizeSel.title = 'A configured output\'s resolution — or type your own below';
  // Typed digit by digit: a half-typed "2" of 2560 must not be forced up to the smallest size (numField would clamp it)
  // or rebuild the panel under the cursor. So the fields take no limits of their own; a size in range is applied as it
  // is typed, and the panel (the preset list's "Custom" entry) is refreshed, and a size out of range corrected, once the
  // field is left.
  const sizeField = (label, axis) => {
    const f = numField(label, size[axis], { unit: 'px', onChange: v => {
      if (!v || v < TS_CANVAS_MIN || v > TS_CANVAS_MAX) return;
      const now = themeCanvasSize(activeLook);
      setSize(axis === 'w' ? v : now.w, axis === 'h' ? v : now.h);
    } });
    f.querySelector('input').addEventListener('change', e => {
      const v = Math.round(parseFloat(e.target.value));
      const now = themeCanvasSize(activeLook);
      const fixed = Number.isFinite(v) ? Math.max(TS_CANVAS_MIN, Math.min(TS_CANVAS_MAX, v)) : now[axis];
      setSize(axis === 'w' ? fixed : now.w, axis === 'h' ? fixed : now.h);
      tsSizeBase = null;
      renderProps();
    });
    return f;
  };
  panel.appendChild(section('props', 'Canvas', fieldRow([sizeSel]), fieldRow([sizeField('W', 'w'), sizeField('H', 'h')])));
}

// The theme as a whole, shown with the Canvas or nothing selected: a Layout's zones (Director mode) and the canvas size.
// Keying the background out for a video mixer is each output's (Room → Screens), not the theme's: one theme serves
// the projector and the stream overlay alike.
function renderSlideLayout(panel) {
  if (!activeLook) return;
  // A Layout's screen (Director mode): its zones are placed from here, not from the tools over the canvas
  // (owner, 2026-10-19). Each zone is optional; a Layout with none for something shows none of it.
  if (activeLook.groupId === 'grp-screen') {
    const rows = ['videozone', 'contentzone', 'slidezone', 'mediazone', 'timerzone'].map(type => {
      const zone = activeLook.layers.find(l => l.type === type);
      const label = ZONE_INFO[type].name;
      if (!zone) {
        return fieldRow([fieldBtn(`Add ${label}`, () => {
          if (type === 'videozone') addVideoZone();
          else if (type === 'contentzone') addContentZone();
          else addZone(type);
        }, ZONE_INFO[type].hint)]);
      }
      // A zone that is there: its own controls (position, frame, shadow, card…) one click away, or take it out.
      return fieldRow([
        fieldBtn(label, () => { activeLayer = zone; multiSelectedLayerIds.clear(); activePropsTab = 'props'; renderLayersList(); renderProps(); renderPreview(); }, `Edit the ${label}: where it sits, its frame, shadow${type === 'videozone' ? ' and how the picture fits' : ', card and padding'}`),
        fieldBtn('Remove', () => { activeLook.layers = activeLook.layers.filter(l => l.type !== type); if (activeLayer && activeLayer.type === type) activeLayer = null; up(); renderProps(); }, `Take the ${label} out of this Layout`),
      ], { cols: 2 });
    });
    panel.appendChild(section('props', 'Zones', ...rows));
  }
  renderCanvasSize(panel);
  if (tsMode !== 'item') renderThemeBackgroundAndText(panel);
}

// Background layer properties — a shape, or the canvas itself (always the
// whole screen: its layout is the slide's, see renderSlideLayout).
// What is behind everything, and the type: the two things most often changed on a whole theme, kept right under the
// Canvas. The background is the theme's Background shape (a colour, or a picture chosen from the gallery); the type is
// the typeface (every text layer) and the verse's size and colour. Anything finer is that layer's own Style.
function renderThemeBackgroundAndText(panel) {
  if (!activeLook) return;
  const back = activeLook.layers.find(l => l.role === 'backdrop');
  const pic = back && back.fill === 'image';
  const bgRows = [];
  const backOpacity = back && numField('Opacity', back.opacity ?? 100, { min: 0, max: 100, unit: '%', title: 'How see-through the background is', onChange: v => { back.opacity = v ?? 100; up(); } });
  if (back && back.fill === 'solid') {
    bgRows.push(fieldRow([colorField(back.color, v => { back.color = v; back.color2 = v; uncoverBackground(back); up(); }, 'The background colour'), backOpacity], { cols: 2 }));
  } else if (back && back.fill === 'gradient') {
    bgRows.push(...gradientEditorRows(back, () => { uncoverBackground(back); up(); }, backOpacity));
  } else if (pic) {
    bgRows.push(fieldRow([fieldBtn('Select the picture', () => { activeLayer = back; multiSelectedLayerIds.clear(); renderLayersList(); renderProps(); renderPreview(); }, 'Its crop, darkening and colour are in the layer\'s own Style'), backOpacity], { cols: 2 }));
  }
  bgRows.push(fieldRow([fieldBtn(pic ? 'Change background…' : 'Choose a background…', () => { if (activeLook) openDesignGallery(); }, 'The bundled backgrounds, your own picture, or none')]));
  panel.appendChild(section('props', 'Background', ...bgRows));

  const texts = activeLook.layers.filter(l => l.type === 'text' && l.font);
  const verse = texts.find(l => l.binding === 'verse');
  if (!verse) return;
  panel.appendChild(section('props', 'Text',
    fieldRow([makeFontSelect(verse.font.family, v => { texts.forEach(l => setFontFamily(l, v)); up(); })]),
    fieldRow([
      numField('Size', verse.font.size, { min: 8, max: 300, unit: 'px', title: 'The verse\'s size', onChange: v => { verse.font.size = v ?? verse.font.size; up(); } }),
      colorField(verse.color, v => { verse.color = v; up(); }, 'The verse\'s colour'),
    ])));
}

function renderBgProps(panel, layer) {
  // The canvas has no panel: its eye in the layer list is the transparency switch. Its colour is the Background shape (splitCanvasFill).
  if (!layer.pos) return;
  if (layer.pos) renderLayoutProps(panel, layer);

  // Appearance: the fill, the stroke, then the shape and its corners.
  const shapeRows = [];
  // Shape (a shape layer only — the canvas fill is always the whole screen):
  // which shape, drawn as its icon (shapeKindPicker, the same flyout the
  // Shape tool's own corner caret opens), and for a rectangle its corner
  // radius (the other shapes have their own edges and ignore it).
  if (layer.pos) {
    const isRect = (layer.shape || 'rect') === 'rect';
    const each = Array.isArray(layer.corners);
    shapeRows.push(fieldRow([
      shapeKindPicker(layer.shape || 'rect', v => { layer.shape = v; up(); renderProps(); }),
    ]));
    if (isRect) {
      const c = each ? layer.corners : [0, 1, 2, 3].map(() => layer.radius || 0);   // top left, top right, bottom right, bottom left
      shapeRows.push(linkedFields({
        ...CORNER_BOXES, values: [c[0], c[1], c[3], c[2]].map(v => v || 0), linked: !each,
        make: (name, v, title, onChange) => numField(name, v, { min: 0, max: 400, unit: 'px', title, onChange: n => onChange(n ?? 0) }),
        onLink: on => { if (on) { layer.radius = layer.corners[0] || 0; delete layer.corners; } else layer.corners = c.slice(); up(); renderProps(); },
        onChange: (v, linked) => { if (linked) layer.radius = v[0]; else layer.corners = [v[0], v[1], v[3], v[2]]; up(); },
      }));
    }
    // A Monitor theme's shape can be a progress bar: it fills, from the left, with how far the running part has got.
    if (activeLook && activeLook.groupId === 'grp-monitor') {
      shapeRows.push(fieldRow([prop('Shows', makeSelect([
        { label: 'Just the shape', value: '' },
        { label: 'Progress of the running part', value: 'svc-progress' },
      ], layer.binding || '', v => { if (v) layer.binding = v; else delete layer.binding; up(); renderProps(); }))]));
    }
  }

  // Fill: its kind, then what that kind needs — a colour and its opacity; a
  // gradient's two colours, angle and opacity; or a picture, darkened for
  // legible text. Picking Picture with none yet starts on a bundled one
  // (nothing else to show yet), so the canvas changes the moment it's
  // chosen — but the grid offered to pick from is the operator's OWN media
  // (the Media Bin's bin + smart folders), not bundled stock: a church
  // isn't going to use stock photos here (the owner's call, 2026-09-30).
  const rows = [fieldRow([makeFillSelect(layer.fill, v => {
    layer.fill = v;
    if (v === 'image' && !layer.src && (window.KairoBackgrounds || []).length) useBackground(layer, window.KairoBackgrounds[0]);
    up(); renderProps();
  })])];
  // The same opacity as the one above the layer list, here too: with the colour is where it is looked for.
  const setOpacity = v => { layer.opacity = v; up(); renderLayerAppearance(); };
  const opacityField = () => numField('Opacity', Math.round(layer.opacity ?? 100), { min: 0, max: 100, unit: '%', onChange: v => setOpacity(v ?? 100) });
  if (layer.fill === 'gradient') {
    rows.push(...gradientEditorRows(layer, () => up(), opacityField()));
  } else if (layer.fill === 'image') {
    rows.push(
      fieldRow([makeMediaBinGrid(layer.src, item => { layer.fill = 'image'; layer.src = item.url; up(); })]),
      fieldRow([fieldBtn('Your own image…', () => pickOwnBackground(layer))]),
      fieldRow([numField('Darken', layer.dim || 0, { min: 0, max: 80, unit: '%', title: 'Darken the picture so text on it reads', onChange: v => { layer.dim = v ?? 0; up(); } }), opacityField()], { cols: 2 }));
  } else if (layer.fill !== 'transparent') {
    rows.push(colorOpacityRow(layer.color, v => { layer.color = v; up(); }, layer.opacity, setOpacity));
  }

  // Stroke: a line around the shape, its colour and width.
  // A new stroke starts in a colour that shows against the fill (dark on a light shape, white on a dark one).
  const fillHex = /^#[0-9a-f]{6}$/i.test(layer.color || '') ? layer.color : '#000000';
  const fillLight = (parseInt(fillHex.slice(1, 3), 16) * 299 + parseInt(fillHex.slice(3, 5), 16) * 587 + parseInt(fillHex.slice(5, 7), 16) * 114) / 1000 > 150;
  const stroke = layer.stroke || { enabled: false, color: fillLight ? '#1B1B1F' : '#FFFFFF', width: 4 };
  panel.appendChild(section('props', 'Appearance', ...rows, ...[
    toggleField('Stroke', !!stroke.enabled, on => { layer.stroke = { ...stroke, enabled: on }; up(); renderProps(); }),
    stroke.enabled && fieldRow([
      colorField(stroke.color, v => { layer.stroke = { ...(layer.stroke || stroke), color: v }; up(); }, 'Stroke colour'),
      numField('Width', stroke.width, { min: 1, max: 60, unit: 'px', onChange: v => { layer.stroke = { ...(layer.stroke || stroke), width: v ?? 1 }; up(); } }),
    ])].filter(Boolean), ...shapeRows));

  // Shadow: a drop shadow under the shape — colour and strength, then blur and offset.
  const drop = layer.drop || { enabled: false, color: '#000000', opacity: 45, blur: 40, x: 0, y: 20 };
  const setDrop = (patch) => { layer.drop = { ...(layer.drop || drop), ...patch }; up(); };
  panel.appendChild(section('props', 'Effects', ...[
    toggleField('Shadow', !!drop.enabled, on => { layer.drop = { ...drop, enabled: on }; up(); renderProps(); }),
    drop.enabled && colorOpacityRow(drop.color, v => setDrop({ color: v }), drop.opacity, v => setDrop({ opacity: v })),
    drop.enabled && fieldRow([
      numField('Blur', drop.blur, { min: 0, max: 200, onChange: v => setDrop({ blur: v ?? 0 }) }),
      numField('X', drop.x, { min: -200, max: 200, title: 'Horizontal offset', onChange: v => setDrop({ x: v ?? 0 }) }),
      numField('Y', drop.y, { min: -200, max: 200, title: 'Vertical offset', onChange: v => setDrop({ y: v ?? 0 }) }),
    ]),
    // Liquid glass: what's behind shows frosted through the shape (its fill becomes a faint tint).
    toggleField('Liquid glass', !!layer.glass, on => { if (on) layer.glass = true; else delete layer.glass; up(); renderProps(); },
      'Frost what is behind the shape, with a bright edge and sheen'),
    layer.glass && fieldRow([numField('Frost', layer.glassBlur ?? 22, { min: 0, max: 80, unit: 'px', title: 'How much what is behind is blurred',
      onChange: v => { layer.glassBlur = v ?? 0; up(); } })], { cols: 2 })].filter(Boolean)));
}

