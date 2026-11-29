// ── Render properties panel ───────────────────────────────────────────────
// Which of the tabs a layer type actually has content for. Shadow/Outline/
// Scroll are Style's too — not a separate "Effects" tab (the owner's call:
// they're the same kind of thing as the rest of Style, and splitting them
// off just cost a click to reach what's still right there).
const PROPS_TABS_BY_LAYER_TYPE = {
  background:  ['layout', 'style', 'animate'],
  image:       ['layout', 'style', 'animate'],
  'image-cycle': ['layout', 'style', 'animate'],
  motion:      ['layout', 'style', 'animate'],
  text:        ['layout', 'style', 'animate'],
};
// Persists across layer switches within one Edit/Theme Studio session
// (picking a different layer doesn't jump you back to Layout every time) —
// reset only when it lands on a tab the newly-selected layer doesn't have.
// 'item' is the first tab when editing a playlist item or a countdown: the
// whole thing being edited (#ts-props-item-pane — its theme, or its timer
// and slides). Theme Studio has no such tab: the theme's own settings are
// the slide's (renderSlideLayout) and its verse layer's (revealRows).
let activePropsTab = 'layout';

// Which layer renderProps last drew the panel for — lets it tell "a new
// layer just got selected" apart from "the same layer's props panel is
// re-rendering for some other reason" (an edit, a tab switch), so the
// text-layer tab jump below fires exactly once per selection, not on
// every render.
let lastPropsLayerId = null;

function renderProps() {
  const empty = document.getElementById('ts-props-empty');
  const panel = document.getElementById('ts-props-panel');
  const tabs = document.getElementById('ts-props-tabs');
  const itemPane = document.getElementById('ts-props-item-pane');
  if (!panel || !empty) return;
  // The tabs are always at the top, and nothing sits above them. Editing a
  // playlist item or a countdown, the first names it (its theme, its timer
  // and slides); the layer tabs follow.
  const inItem = tsMode === 'item';
  const itemTab = document.getElementById('ts-props-tab-item');
  if (itemTab) itemTab.textContent = inItem && tsItemCtx?.item?.type === 'timer' ? 'Timer' : 'Look';
  if (!inItem && activePropsTab === 'item') activePropsTab = 'layout';
  const showTabs = (available) => {
    tabs?.classList.remove('hidden');
    tabs?.querySelectorAll('.ts-tab-btn').forEach(btn => {
      btn.classList.toggle('hidden', !available.includes(btn.dataset.tab));
      btn.classList.toggle('active', btn.dataset.tab === activePropsTab);
    });
  };
  const onItemTab = () => {
    itemPane?.classList.toggle('ts-tab-hidden', activePropsTab !== 'item');
    return activePropsTab === 'item';
  };

  // The slide itself — its Canvas selected, or nothing: where the text sits
  // and how the background keys under Layout, the canvas's fill under Style.
  // Same panel shape as any other layer's — Layout/Style/Animate, never a
  // different one (the owner's call, 2026-09-30: "we don't have multiple
  // sidebars, just the one") — Style gets the Text/Color a text layer would,
  // greyed out (it isn't one), not just Fill on its own.
  const canvas = baseBgLayer();
  // The canvas selected in a slide or timer: the same canvas panel the theme editor has (its size), not a different editor.
  if (inItem && canvas && activeLayer === canvas && !multiSelectedLayerIds.size) {
    lastPropsLayerId = activeLayer.id;
    if (!['item', 'layout'].includes(activePropsTab)) activePropsTab = 'layout';
    showTabs(['item', 'layout']);
    empty.style.display = 'none';
    panel.innerHTML = '';
    renderCanvasSize(panel);
    panel.style.display = onItemTab() ? 'none' : 'block';
    panel.querySelectorAll('[data-tab]').forEach(el => el.classList.toggle('ts-tab-hidden', el.dataset.tab !== activePropsTab));
    return;
  }
  if (!inItem && !multiSelectedLayerIds.size && (!activeLayer || activeLayer === canvas)) {
    lastPropsLayerId = activeLayer?.id ?? null;
    activePropsTab = 'layout';
    showTabs(['layout']);
    itemPane?.classList.add('ts-tab-hidden');
    empty.style.display = 'none';
    panel.innerHTML = '';
    renderSlideLayout(panel);
    panel.style.display = 'block';
    panel.querySelectorAll('[data-tab]').forEach(el => el.classList.toggle('ts-tab-hidden', el.dataset.tab !== activePropsTab));
    return;
  }

  if (!activeLayer) {
    lastPropsLayerId = null;
    if (!['item', 'layout', 'style', 'animate'].includes(activePropsTab)) activePropsTab = 'item';
    showTabs(['item', 'layout', 'style', 'animate']);
    const item = onItemTab();
    empty.style.display = item ? 'none' : 'flex';
    panel.style.display = 'none';
    panel.innerHTML = '';
    return;
  }

  // Multiple layers selected (Shift/Cmd/Ctrl+click — multiSelectedLayerIds) —
  // show the Align toolbar instead of one layer's own props. Per-layer
  // editing (font, color, exact position) still only makes sense one at a
  // time; lining several layers up against each other is the one thing
  // that's actually about the GROUP, so it gets its own panel state rather
  // than being squeezed into the single-layer one.
  if (multiSelectedLayerIds.size) {
    empty.style.display = 'none';
    panel.style.display = 'block';
    panel.innerHTML = '';
    tabs?.classList.add('hidden');
    itemPane?.classList.add('ts-tab-hidden');
    lastPropsLayerId = null;
    const count = tsSelectedLayers().length;
    const header = document.createElement('div');
    header.className = 'ts-props-section-label';
    header.textContent = `${count} layers selected`;
    panel.appendChild(header);
    // Same icon set and behavior as a single layer's own "align to canvas"
    // row (transformControls/TS_ALIGN_ICONS) — this used to be a separate
    // plain-text-chip control, which read as a different feature instead
    // of the same alignment tool just given more than one layer to work on.
    const alignWrap = document.createElement('div');
    alignWrap.className = 'ts-align-group';
    ['left', 'h-center', 'right', 'top', 'v-center', 'bottom'].forEach(kind => {
      alignWrap.appendChild(tsAlignIconBtn(kind, () => tsAlignSelection(kind)));
    });
    panel.appendChild(section(null, 'Align', fieldRow([alignWrap])));

    // Transform — the group's own bounding box as one X/Y/W/H, the same
    // fields a single layer gets. X/Y moves every selected layer by the same
    // delta (same as dragging one of them). W/H, with the chain link locked
    // (default), SCALES every layer's position and size together relative to
    // the group's own top-left, instead of only ever being able to resize
    // members one at a time.
    const bounds = tsGroupBounds(tsSelectedLayers());
    const groupLinked = layerAspectLock.get('__group__') ?? true;
    const groupField = (label, key, min, max, apply) => numField(label, Math.round(bounds[key]), {
      min, max, onChange: (v) => { apply(v ?? 0, tsGroupBounds(tsSelectedLayers())); up(); },
    });
    const linkBtn = document.createElement('button');
    linkBtn.type = 'button';
    linkBtn.className = 'ts-aspect-link ts-row-icon' + (groupLinked ? ' active' : '');
    linkBtn.title = groupLinked ? 'Width/Height are linked — click to unlink' : 'Width/Height are unlinked — click to link';
    linkBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 15l6-6"/><path d="M11 6l1.5-1.5a3.54 3.54 0 0 1 5 5L16 11"/><path d="M13 18l-1.5 1.5a3.54 3.54 0 0 1-5-5L8 13"/></svg>';
    linkBtn.addEventListener('click', () => {
      const now = !(layerAspectLock.get('__group__') ?? true);
      layerAspectLock.set('__group__', now);
      linkBtn.classList.toggle('active', now);
      linkBtn.title = now ? 'Width/Height are linked — click to unlink' : 'Width/Height are unlinked — click to link';
    });
    const linked = () => layerAspectLock.get('__group__') ?? true;
    panel.appendChild(section(null, 'Transform',
      fieldRow([
        groupField('X', 'x', -TS_DESIGN_W, TS_DESIGN_W, (v, b) => tsTransformSelection(tsSelectedLayers(), b, { dx: v - b.x })),
        groupField('Y', 'y', -TS_DESIGN_H, TS_DESIGN_H, (v, b) => tsTransformSelection(tsSelectedLayers(), b, { dy: v - b.y })),
      ]),
      fieldRow([
        groupField('W', 'w', 4, TS_DESIGN_W, (v, b) => { const sx = v / Math.max(1, b.w); tsTransformSelection(tsSelectedLayers(), b, { sx, sy: linked() ? sx : 1 }); renderProps(); }),
        groupField('H', 'h', 4, TS_DESIGN_H, (v, b) => { const sy = v / Math.max(1, b.h); tsTransformSelection(tsSelectedLayers(), b, { sy, sx: linked() ? sy : 1 }); renderProps(); }),
        linkBtn,
      ])));
    return;
  }

  // Text is what an operator almost always opens Full-scale edit/Theme
  // Studio to actually change (a font, a color, a size) — landing on
  // Layout for a freshly-selected text layer meant an extra click to get
  // anywhere useful nearly every time; and a layer picked while the first
  // tab was showing opens on its own Style. Only fires on an actual NEW
  // selection, not every re-render of the panel for the layer already open.
  if (activeLayer.id !== lastPropsLayerId && (activeLayer.type === 'text' || activePropsTab === 'item')) activePropsTab = 'style';
  lastPropsLayerId = activeLayer.id;

  empty.style.display = 'none';
  panel.innerHTML = '';

  if (activeLayer.type === 'background') {
    renderBgProps(panel, activeLayer);
  } else if (activeLayer.type === 'image') {
    renderImageProps(panel, activeLayer);
  } else if (activeLayer.type === 'image-cycle') {
    renderImageCycleProps(panel, activeLayer);
  } else if (activeLayer.type === 'motion') {
    renderMotionProps(panel, activeLayer);
  } else if (isZoneType(activeLayer.type)) {
    renderVideoZoneProps(panel, activeLayer);
  } else if (activeLayer.type === 'pp') {
    renderPPProps(panel, activeLayer);
  } else {
    renderTextProps(panel, activeLayer);
  }
  // The canvas fill itself doesn't arrive or move — everything on it can.
  const isCanvasFill = activeLayer.type === 'background' && !activeLayer.pos;
  if (!isCanvasFill) renderAnimateProps(panel, activeLayer);

  let available = PROPS_TABS_BY_LAYER_TYPE[activeLayer.type] || PROPS_TABS_BY_LAYER_TYPE.text;
  // The canvas fill is always the whole screen: nothing to place, nothing to animate.
  if (isCanvasFill) available = available.filter(t => t !== 'animate' && t !== 'layout');
  // …and a tab with nothing in it for this layer isn't offered.
  available = available.filter(t => panel.querySelector(`[data-tab="${t}"]`));
  if (activePropsTab !== 'item' && !available.includes(activePropsTab)) activePropsTab = available[0];
  showTabs(inItem ? ['item', ...available] : available);
  panel.style.display = onItemTab() ? 'none' : 'block';
  // A class, not a direct style write — see the .ts-tab-hidden comment in
  // styles.css for why this has to compose with, not clobber, each
  // section's own enabled/disabled inline display (Shadow/Outline/Scroll).
  panel.querySelectorAll('[data-tab]').forEach(el => {
    el.classList.toggle('ts-tab-hidden', el.dataset.tab !== activePropsTab);
  });
}

document.querySelectorAll('#ts-props-tabs .ts-tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    if (btn.classList.contains('hidden')) return;
    activePropsTab = btn.dataset.tab;
    renderProps();
  });
});

// A control with its name inside the same box ("Shows  The verse or lyrics ⌄",
// "Name  Verse"), on its own line of the grid — the way the number fields
// carry theirs, so a labelled row lines up with every other row.
function prop(label, content, { cols } = {}) {
  return fieldRow([labeledField(label, content)], { cols });
}
function labeledField(label, content) {
  const f = document.createElement('label');
  f.className = 'ts-field ts-labeled-field';
  const l = document.createElement('span');
  l.className = 'ts-field-label';
  l.textContent = label;
  f.append(l, content);
  return f;
}

// `tab` groups this section under one of the props panel's tabs (see
// PROPS_TABS / renderProps below) — every render*Props function tags each
// section it builds so the panel can show one tab's worth at a time instead
// of every section stacked in one long scroll, which is what "the edit
// controls feel very cluttered" was describing.
// A section's open/closed state survives the panel being rebuilt (renderProps
// runs on every selection), so a section the operator closed stays closed.
const closedSections = new Set();
function section(tab, label, ...children) {
  const s = document.createElement('div');
  s.className = 'ts-props-section';
  s.dataset.tab = tab;
  const body = document.createElement('div');
  body.className = 'ts-props-section-body';
  children.forEach(c => body.appendChild(c));
  if (label) {
    const key = `${tab}/${label}`;
    const l = document.createElement('button');
    l.type = 'button';
    l.className = 'ts-props-section-label';
    l.setAttribute('aria-expanded', String(!closedSections.has(key)));
    const t = document.createElement('span');
    t.textContent = label;
    const chev = document.createElement('span');
    chev.className = 'ts-props-chevron';
    chev.setAttribute('aria-hidden', 'true');
    l.append(t, chev);
    l.addEventListener('click', () => {
      const closed = !s.classList.contains('closed');
      s.classList.toggle('closed', closed);
      l.setAttribute('aria-expanded', String(!closed));
      if (closed) closedSections.add(key); else closedSections.delete(key);
    });
    if (closedSections.has(key)) s.classList.add('closed');
    s.appendChild(l);
  }
  s.appendChild(body);
  return s;
}

function makeToggle(checked, onChange) {
  const label = document.createElement('label');
  label.className = 'ts-toggle';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = checked;
  cb.addEventListener('change', () => onChange(cb.checked));
  const track = document.createElement('span');
  track.className = 'ts-toggle-track';
  label.appendChild(cb);
  label.appendChild(track);
  return label;
}

function makeColor(val, onChange) {
  const inp = document.createElement('input');
  inp.type = 'color'; inp.className = 'ts-prop-color';
  inp.value = val;
  inp.addEventListener('input', () => onChange(inp.value));
  return inp;
}

// ── Design-tool fields ────────────────────────────────────────────────────
// The way design tools lay out an inspector: a number is a compact box with
// its name inside ("X 140", "Delay 0.4 s"), two or three to a line, rather
// than a whole row — label, slider, value — for each one.
function numField(label, value, { min = -Infinity, max = Infinity, step = 1, unit = '', title = '', placeholder = '', onChange }) {
  const wrap = document.createElement('label');
  wrap.className = 'ts-field';
  if (title) wrap.title = title;
  if (label) {
    const l = document.createElement('span');
    l.className = 'ts-field-label';
    l.textContent = label;
    wrap.appendChild(l);
  }
  const inp = document.createElement('input');
  inp.type = 'number'; inp.step = step;
  if (Number.isFinite(min)) inp.min = min;
  if (Number.isFinite(max)) inp.max = max;
  inp.value = value ?? '';
  if (placeholder) inp.placeholder = placeholder;
  if (label || title) inp.setAttribute('aria-label', title || label);
  inp.addEventListener('input', () => {
    const v = parseFloat(inp.value);
    if (inp.value === '') onChange(null);
    else if (Number.isFinite(v)) onChange(Math.max(min, Math.min(max, v)));
  });
  wrap.appendChild(inp);
  if (unit) {
    const u = document.createElement('span');
    u.className = 'ts-field-unit';
    u.textContent = unit;
    wrap.appendChild(u);
  }
  const nameEl = wrap.querySelector('.ts-field-label');
  if (nameEl) scrubbable(nameEl, inp, { min, max, step });
  return wrap;
}
// Drag a number's name sideways to change it, as in image editors (the
// NumericScrub idea): a whole-number field moves one per pixel, a finer one a step
// per two; Shift is ten times faster, Option ten times finer. Dragged values
// snap to the field's step and stay in its range; a click that doesn't move
// still just puts the cursor in the field. The field's own input event does
// the rest, so a drag is one edit (one undo), however long.
function scrubbable(nameEl, inp, { min = -Infinity, max = Infinity, step = 1 }) {
  const stepN = Number(step) || 1;
  const perPx = Number.isInteger(stepN) ? 1 : stepN / 2;
  const decimals = (String(stepN).split('.')[1] || '').length;
  let justScrubbed = false;
  nameEl.classList.add('ts-scrub');
  nameEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || inp.disabled) return;
    const startX = e.clientX;
    const start = parseFloat(inp.value) || 0;
    let moved = false;
    const move = (ev) => {
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) < 1) return;
      if (!moved) { moved = true; document.body.classList.add('ts-scrubbing'); }
      const speed = ev.shiftKey ? 10 : ev.altKey ? 0.1 : 1;
      let v = start + dx * perPx * speed;
      v = Math.round(v / stepN) * stepN;
      v = Math.min(max, Math.max(min, v));
      const shown = Number(v.toFixed(decimals));
      if (String(shown) === inp.value) return;
      inp.value = shown;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('ts-scrubbing');
      if (moved) { justScrubbed = true; inp.dispatchEvent(new Event('change', { bubbles: true })); }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });
  // The label wraps the field, so a click on the name would focus it — not
  // after a drag.
  nameEl.addEventListener('click', (e) => { if (justScrubbed) { e.preventDefault(); justScrubbed = false; } });
}
// Controls side by side on one line of the inspector's grid, sharing it
// equally (`cols` keeps a lone field to its share of a wider line); a control
// marked .ts-row-icon (the W/H link, Play, Italic) takes the row's icon column
// on the right, so every field lines up with the ones above and below.
function fieldRow(children, { cols } = {}) {
  const r = document.createElement('div');
  r.className = 'ts-field-row';
  const kids = children.filter(Boolean);
  r.style.setProperty('--cols', cols || Math.max(1, kids.filter(c => !c.classList.contains('ts-row-icon')).length));
  kids.forEach(c => r.appendChild(c));
  return r;
}
// A button the size of a field, filling its column.
function fieldBtn(text, onClick, title = '') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ts-field-btn';
  b.textContent = text;
  if (title) b.title = title;
  b.addEventListener('click', onClick);
  return b;
}
// A small on/off button (Italic), pressed when on.
function iconToggle(text, on, title, onChange, { italic = false } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ts-icon-toggle' + (on ? ' active' : '');
  b.textContent = text;
  if (italic) b.style.fontStyle = 'italic';
  b.title = title;
  b.setAttribute('aria-pressed', String(!!on));
  b.addEventListener('click', () => {
    const now = !b.classList.contains('active');
    b.classList.toggle('active', now);
    b.setAttribute('aria-pressed', String(now));
    onChange(now);
  });
  return b;
}
// A colour with its name, field-sized ("Overtime ■").
function swatchField(label, color, onChange, title = '') {
  const wrap = document.createElement('label');
  wrap.className = 'ts-field ts-swatch-field';
  if (title) wrap.title = title;
  const l = document.createElement('span');
  l.className = 'ts-field-label';
  l.textContent = label;
  const c = makeColor(color, onChange);
  c.className = 'ts-swatch-mini';
  wrap.append(l, c);
  return wrap;
}
// A switch with its name, field-sized ("Finale ●").
function followVerseToggle(layer) {
  // The verse in the same column (Multi-Language has one each side).
  const x = layer.pos?.x ?? 0;
  const lead = (activeLook.layers || [])
    .filter(l => l.type === 'text' && (l.binding === 'verse' || l.binding === 'verse_translated') && l.id !== layer.id)
    .sort((a, b) => Math.abs((a.pos?.x ?? 0) - x) - Math.abs((b.pos?.x ?? 0) - x))[0];
  if (!lead) return null;
  return toggleField('Follows the verse', layer.follows === lead.id, on => {
    if (on) layer.follows = lead.id; else delete layer.follows;
    up();
  }, 'Sits just under the verse, wherever its text ends — moving it places it yourself');
}

function toggleField(label, on, onChange, title = '') {
  const wrap = document.createElement('div');
  wrap.className = 'ts-field ts-toggle-field';
  if (title) wrap.title = title;
  const l = document.createElement('span');
  l.className = 'ts-field-label';
  l.textContent = label;
  wrap.append(l, makeToggle(on, onChange));
  return wrap;
}
// A colour as design tools show one: its swatch and hex code in one field.
function colorField(color, onChange, title = '') {
  const f = document.createElement('label');
  f.className = 'ts-field ts-color-field';
  if (title) f.title = title;
  const hex = document.createElement('span');
  hex.className = 'ts-hex';
  const show = (v) => { hex.textContent = String(v || '').replace('#', '').toUpperCase(); };
  const c = makeColor(color, v => { show(v); onChange(v); });
  c.className = 'ts-swatch-mini';
  show(color);
  f.append(c, hex);
  return f;
}
// A colour, and its opacity beside it — a design tool's fill line.
function colorOpacityRow(color, onColor, opacity, onOpacity) {
  return fieldRow([
    colorField(color, onColor),
    numField('Opacity', Math.round(opacity ?? 100), { min: 0, max: 100, unit: '%', onChange: v => onOpacity(v ?? 100) }),
  ]);
}

// Chip buttons, one pressed — still used by the Timer tab's own popovers
// (service.js shares this page's globals). The inspector uses dropdowns.
function makeChips(options, current, onChange) {
  const wrap = document.createElement('div');
  wrap.className = 'ts-chip-group';
  options.forEach(({ label, value }) => {
    const btn = document.createElement('button');
    btn.className = 'ts-chip' + (current === value ? ' active' : '');
    btn.textContent = label;
    btn.addEventListener('click', () => {
      wrap.querySelectorAll('.ts-chip').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      onChange(value);
    });
    wrap.appendChild(btn);
  });
  return wrap;
}

function makeFillSelect(current, onChange) {
  return makeSelect([
    { label: 'Solid colour', value: 'solid' },
    { label: 'Gradient', value: 'gradient' },
    { label: 'Picture', value: 'image' },
    { label: 'Blur what\'s behind', value: 'blur' },
    { label: 'None (transparent)', value: 'transparent' },
  ], current || 'solid', onChange);
}

function makeAlignBtns(current, onChange) {
  const wrap = document.createElement('div');
  wrap.className = 'ts-align-group';
  [
    { v: 'left',   icon: '<line x1="3" y1="6" x2="15" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="12" y2="18"/>' },
    { v: 'center', icon: '<line x1="3" y1="6" x2="21" y2="6"/><line x1="7" y1="12" x2="17" y2="12"/><line x1="5" y1="18" x2="19" y2="18"/>' },
    { v: 'right',  icon: '<line x1="3" y1="6" x2="21" y2="6"/><line x1="9" y1="12" x2="21" y2="12"/><line x1="12" y1="18" x2="21" y2="18"/>' },
  ].forEach(({ v, icon }) => {
    const btn = document.createElement('button');
    btn.className = 'ts-align-btn' + (current === v ? ' active' : '');
    btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">${icon}</svg>`;
    btn.title = 'Align ' + v;
    btn.addEventListener('click', () => {
      wrap.querySelectorAll('.ts-align-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      onChange(v);
    });
    wrap.appendChild(btn);
  });
  return wrap;
}

function makeWeightSelect(current, onChange) {
  const sel = document.createElement('select');
  sel.className = 'ts-select';
  FONT_WEIGHTS.forEach(w => {
    const opt = document.createElement('option');
    opt.value = w.value;
    opt.textContent = w.label;
    if (Number(w.value) === Number(current)) opt.selected = true;
    sel.appendChild(opt);
  });
  sel.addEventListener('change', () => onChange(parseInt(sel.value, 10)));
  return sel;
}

// A native <select>'s dropdown popup is OS-rendered in WebKit — per-option
// font-family CSS (which was already being set, correctly) is largely
// ignored once the list is actually open, so every row read in the same
// generic UI font regardless. That's "fonts don't render as what they
// look like": the intent was there, native select just can't deliver it.
// A plain HTML dropdown (real DOM rows, not an OS popup) respects it fully
// — and gets a search field for free, which matters once hundreds of real
// system fonts (loadSystemFonts, above) are merged into a list a native
// <select> would otherwise force scrolling through blind.
function makeFontSelect(current, onChange) {
  const wrap = document.createElement('div');
  wrap.className = 'ts-font-picker';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ts-font-picker-btn';
  const setBtnLabel = (value) => {
    btn.style.fontFamily = value || '';
    btn.textContent = (FONTS.find(f => f.value === value)?.label) || value || 'Choose a font…';
  };
  setBtnLabel(current);
  wrap.appendChild(btn);

  let panel = null;
  function closePanel() {
    panel?.remove();
    panel = null;
    document.removeEventListener('mousedown', onOutside, true);
  }
  function onOutside(e) {
    if (panel && !panel.contains(e.target) && e.target !== btn) closePanel();
  }
  function openPanel() {
    if (panel) { closePanel(); return; }
    panel = document.createElement('div');
    panel.className = 'ts-font-picker-panel';
    const rect = btn.getBoundingClientRect();
    panel.style.left = rect.left + 'px';
    panel.style.top = (rect.bottom + 4) + 'px';
    panel.style.width = Math.max(240, rect.width) + 'px';

    const search = document.createElement('input');
    search.type = 'text';
    search.placeholder = 'Search fonts';
    search.className = 'ts-font-picker-search cs-search-pad';
    const searchWrap = document.createElement('div');
    searchWrap.className = 'cs-search-wrap';
    searchWrap.innerHTML = '<svg class="cs-search-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="6.5" cy="6.5" r="5" stroke="currentColor" stroke-width="1.5"/><path d="M10.5 10.5L14 14" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
    searchWrap.appendChild(search);
    panel.appendChild(searchWrap);

    const list = document.createElement('div');
    list.className = 'ts-font-picker-list';
    panel.appendChild(list);

    function renderRows(filter) {
      list.innerHTML = '';
      const q = filter.trim().toLowerCase();
      const matches = FONTS.filter(f => !q || f.label.toLowerCase().includes(q));
      // A saved theme's font isn't necessarily in FONTS (loadSystemFonts
      // loads async and may not have resolved yet, or the font could since
      // have been uninstalled) — show the real stored value as its own row
      // rather than silently hiding what's actually set.
      if (current && !FONTS.some(f => f.value === current) && (!q || current.toLowerCase().includes(q))) {
        matches.unshift({ label: current, value: current, google: false });
      }
      matches.slice(0, 300).forEach(f => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'ts-font-picker-row' + (f.value === current ? ' active' : '');
        // A decorative/display/script font (most of what a real "fonts I have
        // way more than these" system list turns up — dafont.com-style
        // installs) can render its OWN NAME completely illegibly at 14px, and
        // a symbol/dingbat/braille font (Apple Braille, Wingdings-alikes)
        // doesn't draw its name as recognizable Latin text at all — neither
        // is a bug, that's genuinely how the font looks, but a picker that
        // ONLY shows the styled specimen makes such a row impossible to
        // identify. Always keep the plain, always-legible label alongside it
        // (font pickers elsewhere do the same) rather than
        // relying on the specimen alone to say what this row even is.
        const label = document.createElement('span');
        label.className = 'ts-font-picker-row-label';
        label.textContent = f.label;
        const sample = document.createElement('span');
        sample.className = 'ts-font-picker-row-sample';
        sample.style.fontFamily = f.value;
        sample.textContent = f.label;
        row.appendChild(label);
        row.appendChild(sample);
        // Fetched on hover, not for the whole list up front — only ever for
        // entries FONTS marked as a Google font; loadSystemFonts' entries
        // are already on the machine and need no network fetch at all.
        row.addEventListener('mouseenter', () => { if (f.google) loadGoogleFont(f.value); }, { once: true });
        row.addEventListener('click', () => {
          current = f.value;
          setBtnLabel(f.value);
          if (f.google) loadGoogleFont(f.value);
          onChange(f.value);
          closePanel();
        });
        list.appendChild(row);
      });
      if (!matches.length) {
        const empty = document.createElement('div');
        empty.className = 'ts-font-picker-empty';
        empty.textContent = 'No fonts match';
        list.appendChild(empty);
      }
    }
    renderRows('');
    search.addEventListener('input', () => renderRows(search.value));
    document.body.appendChild(panel);
    search.focus();
    // Deferred one tick — the SAME click that opened this would otherwise
    // immediately bubble into this listener and close it right back.
    setTimeout(() => document.addEventListener('mousedown', onOutside, true), 0);
  }
  btn.addEventListener('click', openPanel);
  return wrap;
}

// Every shape a shape layer can be — the Shape tool's flyout and the Shape
// section's own picker both draw from this one list, so the icon a shape is
// picked by is the same icon it's later shown by.
const TS_SHAPE_KINDS = [
  { id: 'rect', label: 'Rectangle', icon: '<rect x="3.5" y="5.5" width="17" height="13" rx="1.5"/>' },
  { id: 'ellipse', label: 'Ellipse', icon: '<ellipse cx="12" cy="12" rx="8.5" ry="6.5"/>' },
  { id: 'pill', label: 'Pill', icon: '<rect x="2.5" y="7.5" width="19" height="9" rx="4.5"/>' },
  { id: 'triangle', label: 'Triangle', icon: '<path d="M12 4.5l8 15h-16z" stroke-linejoin="round"/>' },
  { id: 'diamond', label: 'Diamond', icon: '<path d="M12 3.5l8.5 8.5-8.5 8.5-8.5-8.5z" stroke-linejoin="round"/>' },
];
function tsShapeIconSvg(id, size = 15) {
  const kind = TS_SHAPE_KINDS.find(k => k.id === id) || TS_SHAPE_KINDS[0];
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">${kind.icon}</svg>`;
}
// A shape flyout: the current shape's icon, opening a row of
// every shape's icon to pick from — instead of a plain dropdown of names.
// Used both by the Shape tool (what the next one is drawn as) and by a
// selected shape's own Shape section (what it becomes).
function shapeKindPicker(current, onChange) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ts-shape-picker-btn';
  const setBtn = (id) => {
    const kind = TS_SHAPE_KINDS.find(k => k.id === id) || TS_SHAPE_KINDS[0];
    btn.innerHTML = tsShapeIconSvg(id) + `<span>${kind.label}</span>` +
      '<svg class="ts-add-caret" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
  };
  setBtn(current);

  let panel = null;
  function closePanel() { panel?.remove(); panel = null; document.removeEventListener('mousedown', onOutside, true); }
  function onOutside(e) { if (panel && !panel.contains(e.target) && e.target !== btn && !btn.contains(e.target)) closePanel(); }
  function openPanel() {
    if (panel) { closePanel(); return; }
    panel = document.createElement('div');
    panel.className = 'ts-shape-picker-panel';
    const rect = btn.getBoundingClientRect();
    panel.style.left = rect.left + 'px';
    panel.style.top = (rect.bottom + 4) + 'px';
    TS_SHAPE_KINDS.forEach(k => {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'ts-shape-picker-tile' + (k.id === current ? ' active' : '');
      tile.title = k.label;
      tile.innerHTML = tsShapeIconSvg(k.id, 20);
      tile.addEventListener('click', () => { current = k.id; setBtn(k.id); onChange(k.id); closePanel(); });
      panel.appendChild(tile);
    });
    document.body.appendChild(panel);
    setTimeout(() => document.addEventListener('mousedown', onOutside, true), 0);
  }
  btn.addEventListener('click', openPanel);
  return btn;
}

// A real <select> for a small fixed set of choices — same shape as
// makeWeightSelect/makeFontSelect, generalized. Chips read fine for a
// handful of options with room to spare (Fit Mode, alignment), but for
// something like text Case, a dropdown reads as the more standard control
// (as in common design tools' text panels) and takes less width.
function makeSelect(options, current, onChange) {
  const sel = document.createElement('select');
  sel.className = 'ts-select';
  options.forEach(({ label, value, title }) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    if (title) opt.title = title;
    if (value === current) opt.selected = true;
    sel.appendChild(opt);
  });
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}
// The same, in labelled groups: [{ label, options: [{ label, value }] }].
function makeGroupedSelect(groups, current, onChange) {
  const sel = document.createElement('select');
  sel.className = 'ts-select';
  groups.forEach(g => {
    const og = document.createElement('optgroup');
    og.label = g.label;
    g.options.forEach(({ label, value }) => og.appendChild(new Option(label, value, false, value === current)));
    sel.appendChild(og);
  });
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}

// Autosave, debounced — edits already mutate activeLook in place (it's a
// direct reference into the `looks` array), so there's no separate "commit"
// step; this just needs to persist that to localStorage without hammering
// it on every slider-drag tick. Also where undo history gets its
// checkpoints: activeLook is mutated BEFORE this runs (every call site edits
// then calls up()/scheduleThemeAutosave()), so there's no "before" state left
// to grab at commit time — instead, whichever edit is first in a burst is
// captured by snapshotting once at the START of a fresh debounce window
// (see the `pendingCheckpoint` flag), then the checkpoint is pushed once the
// burst actually settles. That groups rapid changes (a slider drag, fast
// typing) into one undo step, the same granularity most editors use.
// One undo history, used by the theme editor and by item mode (one slide's own look). They
// were two copies that had drifted: item mode's undo straight after an edit undid two edits
// and the pending autosave then cleared Redo, and switching slide or theme within the 500 ms
// window dropped the last edit unsaved.
//   capture()  the state now, as a snapshot
//   restore(s) put a snapshot back
//   flush()    write edits still held elsewhere (item mode keeps them on the canvas look)
//   settle()   save and push out a settled burst
// A burst's checkpoint is the baseline taken before it started (every caller mutates first and
// only then says so), so even a single click has a real "before".
function createHistory({ capture, restore, flush, settle, delay = 500, max = 50 }) {
  let undo = [], redo = [], pending = null, timer = null, baseline = null;
  const h = {
    // Pending edits are settled first: switching away must never drop them.
    reset() {
      if (pending) h.settle();
      clearTimeout(timer); timer = null;
      undo = []; redo = []; pending = null;
      baseline = capture();
    },
    edited() {
      if (!pending) { pending = baseline || capture(); redo = []; }
      clearTimeout(timer);
      timer = setTimeout(() => h.settle(), delay);
    },
    // Only an edited burst is written: settling with nothing edited writes nothing (a slide
    // nobody touched gets no override).
    settle() {
      clearTimeout(timer); timer = null;
      const wasPending = !!pending;
      if (flush && pending) flush();
      if (pending) {
        undo.push(pending);
        if (undo.length > max) undo.shift();
        pending = null;
      }
      baseline = capture();
      if (settle && wasPending) settle();
    },
    undo() {
      clearTimeout(timer); timer = null;
      if (flush && pending) flush();
      let prev;
      if (pending) { prev = pending; pending = null; }
      else { if (!undo.length) return false; prev = undo.pop(); }
      redo.push(capture());
      restore(prev);
      baseline = capture();
      return true;
    },
    redo() {
      if (!redo.length) return false;
      clearTimeout(timer); timer = null;
      if (pending) h.settle();
      undo.push(capture());
      restore(redo.pop());
      baseline = capture();
      return true;
    },
  };
  return h;
}

// The theme being edited when the current burst started (its live output is re-pushed).
let themeEditedId = null;
const themeHistory = createHistory({
  capture: () => (activeLook ? deepClone(activeLook) : null),
  restore: (snap) => restoreLookSnapshot(snap),
  settle: () => {
    saveLooks();
    renderLooksList();
    // Live-update the output: if the theme being edited is what's on screen right now (a
    // playlist item's own theme, or the live timer), re-push it so the operator doesn't have to
    // hit Send again. saveLooks() already re-broadcasts look-update for the output-default case.
    try { window.KairoService?.resendLiveForThemeEdit?.(themeEditedId); } catch (err) { kairoLogFailure('theme-resend-failed')(err); }
  },
});
function scheduleThemeAutosave() {
  if (!activeLook) return;
  themeEditedId = activeLook.id;
  themeHistory.edited();
}

function up() { renderPreview(); renderLayersList(); tsSave(); }
function tsSave() { if (tsMode === 'item') { scheduleItemStyleAutosave(); if (typeof refreshItemSlideThumb === 'function') refreshItemSlideThumb(); } else scheduleThemeAutosave(); }
