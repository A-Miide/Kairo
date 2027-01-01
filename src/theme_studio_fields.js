// ── Render properties panel ───────────────────────────────────────────────
// The panel is one list of sections, as image editors have it: what the thing picked is, then Transform, then how it
// looks. Animate is its own tab.
// Persists across layer switches within one Edit/Theme Studio session
// (picking a different layer doesn't jump you back from Animate every time) —
// reset only when it lands on a tab the newly-selected layer doesn't have.
// 'item' is the first tab when editing a playlist item or a countdown: the
// whole thing being edited (#ts-props-item-pane — its theme, or its timer
// and slides). Theme Studio has no such tab: the theme's own settings are
// the slide's (renderSlideLayout) and its verse layer's (revealRows).
let activePropsTab = 'props';

// Which layer renderProps last drew the panel for — lets it tell "a new
// layer just got selected" apart from "the same layer's props panel is
// re-rendering for some other reason" (an edit, a tab switch), so the
// text-layer tab jump below fires exactly once per selection, not on
// every render.
let lastPropsLayerId = null;

// The panel follows what is selected, the same for every editor that uses it (a theme, a slide, a timer): a layer shows
// its own Properties and Animate; nothing, or the Canvas, shows the whole thing — a theme's layout, design and size,
// or a playlist item's Look / Timer.
function propsIsDesignSelection() {
  return !multiSelectedLayerIds.size && (!activeLayer || activeLayer === baseBgLayer());
}
// The panel for several layers picked at once: align them, and place or size them together.
function renderSeveralProps(panel) {
  const count = tsSelectedLayers().length;
  panel.appendChild(kindHeader('several', `${count} layers`));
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
  const bounds = tsGroupBounds(tsSelectedLayers(), { measureOnly: true });
  const groupLinked = layerAspectLock.get('__group__') ?? true;
  const groupBoxes = {};
  const groupField = (label, key, min, max, change) => {
    const f = groupBoxes[key] = numField(label, Math.round(bounds[key]), {
      min, max, onChange: (v) => {
        const layers = tsSelectedLayers(), was = from();
        if (was) layers.forEach(l => { if (was.at.has(l.id)) l.pos = { ...was.at.get(l.id) }; });
        const b = tsGroupBounds(layers);
        tsTransformSelection(layers, b, change(v ?? b[key], b));
        const now = tsGroupBounds(layers);
        Object.entries(groupBoxes).forEach(([k, box]) => { const inp = box.querySelector('input'); if (inp !== document.activeElement) inp.value = Math.round(now[k]); });
        up();
      },
    });
    const from = whereItStarted(f, () => ({ at: new Map(tsSelectedLayers().map(l => [l.id, { ...tsBoxNow(l) }])) }));
    return f;
  };
  const linkBtn = document.createElement('button');
  linkBtn.type = 'button';
  linkBtn.className = 'ts-aspect-link ts-row-icon ts-link-mid' + (groupLinked ? ' active' : '');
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
      groupField('X', 'x', -TS_DESIGN_W, TS_DESIGN_W, (v, b) => ({ dx: v - b.x })),
      groupField('Y', 'y', -TS_DESIGN_H, TS_DESIGN_H, (v, b) => ({ dy: v - b.y })),
    ]),
    fieldRow([
      groupField('W', 'w', 4, TS_DESIGN_W, (v, b) => { const sx = v / Math.max(1, b.w); return { sx, sy: linked() ? sx : 1 }; }),
      groupField('H', 'h', 4, TS_DESIGN_H, (v, b) => { const sy = v / Math.max(1, b.h); return { sy, sx: linked() ? sy : 1 }; }),
      linkBtn,
    ])));
}

function renderProps() {
  const empty = document.getElementById('ts-props-empty');
  const panel = document.getElementById('ts-props-panel');
  const tabs = document.getElementById('ts-props-tabs');
  const itemPane = document.getElementById('ts-props-item-pane');
  if (!panel || !empty) return;
  const inItem = tsMode === 'item';
  if (typeof tsContentMenu !== 'undefined') tsContentMenu.sync();
  if (typeof tsCrop !== 'undefined') tsCrop.sync();
  const designState = propsIsDesignSelection();
  const layerHost = document.getElementById('ts-props-layer');
  if (layerHost) layerHost.textContent = '';
  const hideAll = () => {
    tabs?.classList.add('hidden');
    itemPane?.classList.add('ts-tab-hidden');
    empty.style.display = 'none';
    panel.style.display = 'none';
    panel.innerHTML = '';
  };

  // The tabs are always there. With nothing selected (or the Canvas) the first holds the canvas — its size, and a
  // playlist item's own Look / Timer — and the others say what to do.
  const showTabs = (available) => {
    tabs?.classList.remove('hidden');
    tabs?.querySelectorAll('.ts-tab-btn').forEach(btn => {
      btn.classList.toggle('hidden', !available.includes(btn.dataset.tab));
      btn.classList.toggle('active', btn.dataset.tab === activePropsTab);
    });
  };
  if (designState) {
    hideAll();
    if (lastPropsLayerId !== null) activePropsTab = 'props';
    lastPropsLayerId = null;
    if (activePropsTab === 'item') activePropsTab = 'props';
    renderSlideLayout(panel);
    const hint = (tab, text) => {
      const p = document.createElement('div');
      p.className = 'ts-props-hint';
      p.textContent = text;
      panel.appendChild(section(tab, null, p));
    };
    hint('animate', 'Select a layer to animate it.');
    layerHost?.appendChild(kindHeader('canvas', 'Canvas'));
    showTabs(['props', 'animate']);
    itemPane?.classList.toggle('ts-tab-hidden', !(inItem && activePropsTab === 'props'));
    panel.style.display = 'block';
    panel.querySelectorAll('[data-tab]').forEach(el => el.classList.toggle('ts-tab-hidden', el.dataset.tab !== activePropsTab));
    return;
  }

  // A layer is selected: the tabs belong to it, so they follow it.
  if (activePropsTab === 'item') activePropsTab = 'props';
  itemPane?.classList.add('ts-tab-hidden');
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
    renderSeveralProps(panel);
    return;
  }

  // A layer just picked opens on its own Properties.
  if (activeLayer.id !== lastPropsLayerId && activeLayer.type === 'text') activePropsTab = 'props';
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
  // The layer's name and what it shows sit under the tabs, not in one of them.
  if (layerHost) {
    layerHost.appendChild(kindHeader(...layerKind(activeLayer)));
    panel.querySelectorAll('[data-tab="layer"]').forEach(s => layerHost.appendChild(s));
  }
  // The canvas fill itself doesn't arrive or move — everything on it can.
  const isCanvasFill = activeLayer.type === 'background' && !activeLayer.pos;
  if (!isCanvasFill) renderAnimateProps(panel, activeLayer);

  // A tab with nothing in it for this layer isn't offered.
  const available = ['props', 'animate'].filter(t => panel.querySelector(`[data-tab="${t}"]`));
  if (!available.includes(activePropsTab)) activePropsTab = available[0];
  showTabs(available);
  panel.style.display = 'block';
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

// The top of the panel: a picture and a name for what is picked.
const KIND_ICONS = {
  text: '<path d="M5 7V5h14v2M12 5v14M9 19h6"/>',
  shape: '<rect x="4" y="4" width="16" height="16" rx="2"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 18 5-5 3 3 4-5 5 6"/>',
  motion: '<path d="M3 12c3-8 6-8 9 0s6 8 9 0"/>',
  video: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3z"/>',
  canvas: '<path d="M6 2v16h16M2 6h16v16"/>',
  several: '<rect x="3" y="3" width="13" height="13" rx="2"/><path d="M20 8v10a2 2 0 0 1-2 2H8"/>',
  light: '<path d="M8 3h8l1 8H7z"/><path d="M9 11v3a3 3 0 0 0 6 0v-3M12 17v4M8 21h8"/>',
  screen: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
};
function kindHeader(kind, name) {
  const h = document.createElement('div');
  h.className = 'ts-kind';
  h.innerHTML = fieldIcon(KIND_ICONS[kind], 16);
  h.appendChild(Object.assign(document.createElement('span'), { textContent: name }));
  return h;
}
function layerKind(layer) {
  if (layer.type === 'background') return ['shape', 'Shape layer'];
  if (layer.type === 'image') return ['image', layer.qr ? 'QR code' : 'Picture layer'];
  if (layer.type === 'image-cycle') return ['image', 'Slideshow layer'];
  if (layer.type === 'motion') return ['motion', 'Motion layer'];
  if (isZoneType(layer.type)) return ['video', ZONE_INFO[layer.type].name];
  if (layer.type === 'pp') return ['shape', 'Imported layer'];
  return ['text', 'Text layer'];
}

// A named control on its own line: the name on the left, outside the box, and the box holding only the value
// ("Shows  [The main words ⌄]"). Every inspector draws its dropdowns and text fields with this (Theme Studio,
// the slide editor, Screens). `bare` is for a control that is its own box or none (a switch, a slider, a swatch):
// it sits on the right, and the name takes the rest of the line.
function prop(label, content, { cols } = {}) {
  return fieldRow([labeledField(label, content)], { cols });
}
// The same line for a control that has a box of its own (a number, a colour, a tick).
function propField(label, field) {
  const line = labeledField(label, []);
  line.lastChild.replaceWith(field);
  return fieldRow([line]);
}
function labeledField(label, content, { bare = false } = {}) {
  const line = document.createElement('div');
  line.className = 'ts-line' + (bare ? ' ts-line-bare' : '');
  const l = document.createElement('span');
  l.className = 'ts-line-label';
  l.textContent = label;
  const nodes = Array.isArray(content) ? content : [content];
  if (bare) { line.append(l, ...nodes); return line; }
  const box = document.createElement('label');
  box.className = 'ts-field ts-labeled-field';
  box.append(...nodes);
  line.append(l, box);
  return line;
}

// `tab` is the panel tab a section sits under: 'props' or 'animate' ('layer' goes above them, under the header).
// A section's open/closed state survives the panel being rebuilt (renderProps
// runs on every selection), so a section the operator closed stays closed.
const closedSections = new Set();
function section(tab, label, ...children) {
  const s = document.createElement('div');
  s.className = 'ts-props-section';
  s.dataset.tab = tab;
  const body = document.createElement('div');
  body.className = 'ts-props-section-body';
  children.forEach(c => { if (c) body.appendChild(c); });   // `x && row`: no row when it doesn't apply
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
// The settings that image editors show as a picture: the picture stands for the name, which is in the tip and read aloud.
const FIELD_ICONS = {
  Size: '<path d="M2 8V5h11v3M7.5 5v14M5 19h5"/><path d="M14 13v-2h8v2M18 11v8M16.5 19h3" stroke-width="1.8"/>',
  Line: '<path d="M10 6h11M10 12h11M10 18h11"/><path d="M4 5v14M2 7.5 4 5l2 2.5M2 16.5 4 19l2-2.5" stroke-width="1.8"/>',
  Letter: '<path d="M7 14 12 3l5 11M8.8 10h6.4"/><path d="M3 20h18M5.5 17.5 3 20l2.5 2.5M18.5 17.5 21 20l-2.5 2.5" stroke-width="1.8"/>',
  Angle: '<path d="M20 19H4L16 5"/><path d="M12 19a8 8 0 0 0-2.7-6"/>',
  Corners: '<path d="M4 20v-7a9 9 0 0 1 9-9h7"/>',
};
const FIELD_ICON_NAMES = { Line: 'Line spacing', Letter: 'Letter spacing' };
const fieldIcon = (inner, size = 14) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
// Four numbers around a chain, as image editors set corners: each box has a picture of its corner or edge, and with the
// chain on, one number sets all four. Boxes are in reading order (top left, top right, bottom left, bottom right).
// `make(name, value, title, onChange)` builds a box; `onChange(values, linked)` gets all four.
function linkedFields({ icons, names, values, linked, make, onLink, onChange }) {
  const grid = document.createElement('div');
  grid.className = 'ts-linked';
  let now = values.slice();
  const boxes = names.map((name, i) => {
    const f = make(name, values[i], linked ? `${name}: changes all four` : name, (v) => {
      now = linked ? now.map(() => v) : now.map((x, k) => (k === i ? v : x));
      if (linked) boxes.forEach((b, k) => { if (k !== i) b.querySelector('input').value = v; });
      onChange(now.slice(), linked);
    });
    f.querySelector('.ts-field-label').innerHTML = fieldIcon(icons[i]);
    grid.appendChild(f);
    return f;
  });
  const chain = document.createElement('button');
  chain.type = 'button';
  chain.className = 'ts-aspect-link ts-row-icon' + (linked ? ' active' : '');
  chain.title = linked ? 'All four change together. Click to set each on its own.' : 'Each on its own. Click to change all four together.';
  chain.setAttribute('aria-pressed', String(linked));
  chain.setAttribute('aria-label', 'Change all four together');
  chain.innerHTML = fieldIcon('<path d="M9 15l6-6"/><path d="M11 6l1.5-1.5a3.54 3.54 0 0 1 5 5L16 11"/><path d="M13 18l-1.5 1.5a3.54 3.54 0 0 1-5-5L8 13"/>', 13);
  chain.addEventListener('click', () => onLink(!linked));
  grid.appendChild(chain);
  return grid;
}
const CORNER_BOXES = {
  names: ['Top left corner', 'Top right corner', 'Bottom left corner', 'Bottom right corner'],
  icons: ['<path d="M6 18v-5a7 7 0 0 1 7-7h5"/>', '<path d="M6 6h5a7 7 0 0 1 7 7v5"/>', '<path d="M18 18h-5a7 7 0 0 1-7-7V6"/>', '<path d="M18 6v5a7 7 0 0 1-7 7H6"/>'],
};

// numField for a panel that redraws on every save (Screens, Lights): saved when typing ends or a drag lets go, not on every step.
function numBox(label, value, { min, max, step = 1, unit = '', title = '', onChange }) {
  let now = value;
  const f = numField(label, value, { min, max, step, unit, title, onChange: (v) => { now = v; } });
  const commit = () => { if (now != null && now !== value) onChange(now); };
  f.querySelector('input').addEventListener('change', commit);
  f.querySelector('.ts-field-label')?.addEventListener('pointerdown', () => window.addEventListener('pointerup', () => setTimeout(commit), { once: true }));
  return f;
}

function numField(label, value, { min = -Infinity, max = Infinity, step = 1, unit = '', title = '', placeholder = '', onChange }) {
  const wrap = document.createElement('label');
  wrap.className = 'ts-field';
  if (title) wrap.title = title;
  if (label) {
    const l = document.createElement('span');
    l.className = 'ts-field-label';
    if (FIELD_ICONS[label]) { l.innerHTML = fieldIcon(FIELD_ICONS[label]); if (!title) title = wrap.title = FIELD_ICON_NAMES[label] || label; }
    else l.textContent = label;
    wrap.appendChild(l);
  }
  const inp = document.createElement('input');
  inp.type = 'number'; inp.step = step;
  inp.dataset.live = '';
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
  // Once left, the box shows the number that was kept: 640 typed past a 300 limit reads 300.
  inp.addEventListener('blur', () => {
    const v = parseFloat(inp.value);
    if (Number.isFinite(v)) inp.value = Math.max(min, Math.min(max, v));
  });
  // Shift with the up and down arrows goes ten steps at a time.
  inp.addEventListener('keydown', (e) => {
    if (!e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const by = (Number(step) || 1) * (e.key === 'ArrowUp' ? 10 : -10), decimals = (String(step).split('.')[1] || '').length;
    inp.value = Math.max(min, Math.min(max, (parseFloat(inp.value) || 0) + by)).toFixed(decimals);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  });
  // The name stands outside, to the left; the box holds the number and its unit.
  const box = document.createElement('span');
  box.className = 'ts-field-box';
  box.appendChild(inp);
  wrap.appendChild(box);
  if (unit) {
    const u = document.createElement('span');
    u.className = 'ts-field-unit';
    u.textContent = unit;
    box.appendChild(u);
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
// Controls side by side on one line, sharing it equally (`cols` keeps a lone field to its share of a wider line). The
// W/H chain (.ts-link-mid) sits between its two; another small button (.ts-row-icon: Reset, Remove) at the line's end.
function fieldRow(children, { cols } = {}) {
  const r = document.createElement('div');
  r.className = 'ts-field-row';
  const kids = children.filter(Boolean);
  r.style.setProperty('--cols', cols || Math.max(1, kids.filter(c => !c.classList.contains('ts-row-icon')).length));
  if (r.style.getPropertyValue('--cols') === '2') r.classList.add('is-pair');
  if (kids.some(c => c.classList.contains('ts-row-icon') && !c.classList.contains('ts-link-mid'))) r.classList.add('has-end');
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
  const wrap = document.createElement('label');
  wrap.className = 'ts-tick';
  if (title) wrap.title = title;
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = !!on;
  cb.addEventListener('change', () => onChange(cb.checked));
  wrap.append(cb, Object.assign(document.createElement('span'), { textContent: label }));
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

function makeWeightSelect(current, onChange, family) {
  const sel = document.createElement('select');
  sel.className = 'ts-select';
  const [lo, hi] = FONT_WEIGHT_RANGES[family] || [100, 900];
  // The one already set stays listed, so opening a theme never changes it.
  FONT_WEIGHTS.filter(w => (w.value >= lo && w.value <= hi) || w.value === Number(current)).forEach(w => {
    const opt = document.createElement('option');
    opt.value = w.value;
    opt.textContent = w.label;
    if (Number(w.value) === Number(current)) opt.selected = true;
    sel.appendChild(opt);
  });
  sel.addEventListener('change', () => onChange(parseInt(sel.value, 10)));
  return sel;
}

// A picked font takes the place of the exact face an imported box asks for (font.ps), which would be drawn before it.
function setFontFamily(layer, family) { layer.font.family = family; delete layer.font.ps; }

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
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  setBtnLabel(current);
  wrap.appendChild(btn);

  let panel = null;
  function closePanel() {
    panel?.remove();
    panel = null;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutside, true);
  }
  function onOutside(e) {
    if (panel && !panel.contains(e.target) && e.target !== btn) closePanel();
  }
  function openPanel() {
    if (panel) { closePanel(); return; }
    panel = document.createElement('div');
    panel.className = 'ts-font-picker-panel';
    btn.setAttribute('aria-expanded', 'true');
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
      // Every font on the device, drawn a screenful at a time: a long list is added to as the end comes into view.
      const CHUNK = 120;
      let shown = 0;
      const addRow = (f) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'ts-font-picker-row' + (f.value === current ? ' active' : '');
        // Only the specimen: the name drawn in the font itself. The plain name stays as the row's tooltip and
        // accessible name, for a symbol or display font whose specimen is not legible text.
        const sample = document.createElement('span');
        sample.className = 'ts-font-picker-row-sample';
        sample.style.fontFamily = f.value;
        sample.textContent = f.label;
        row.title = f.label;
        row.setAttribute('aria-label', f.label);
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
      };
      const more = () => { matches.slice(shown, shown + CHUNK).forEach(addRow); shown = Math.min(matches.length, shown + CHUNK); };
      more();
      list.onscroll = () => { if (shown < matches.length && list.scrollTop + list.clientHeight > list.scrollHeight - 200) more(); };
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
  const same = (s) => JSON.stringify(s?.data ?? s);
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
      // A click that changed nothing is not a step to undo.
      if (pending && same(pending) === same(capture())) pending = null;
      if (pending) {
        undo.push(pending);
        if (undo.length > max) undo.shift();
        pending = null;
      }
      baseline = capture();
      if (settle && wasPending) settle();
    },
    // A change made outside the canvas (a slide's words, a slide added or removed): what was there before it is kept.
    changed() {
      if (pending) { h.settle(); return; }
      const now = capture();
      if (baseline && same(baseline) !== same(now)) {
        undo.push(baseline);
        if (undo.length > max) undo.shift();
        redo = [];
      }
      baseline = now;
    },
    // Another slide is shown and nothing changed: an undo from here returns to it.
    rebase() { if (!pending) baseline = capture(); },
    undo() {
      clearTimeout(timer); timer = null;
      if (flush && pending) flush();
      let prev;
      if (pending && same(pending) !== same(capture())) { prev = pending; pending = null; }
      else { pending = null; if (!undo.length) return false; prev = undo.pop(); }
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
    if (!themeHeldBack()) resendLiveTheme(themeEditedId);
  },
});
function scheduleThemeAutosave() {
  if (!activeLook) return;
  themeEditedId = activeLook.id;
  themeHistory.edited();
}

function up() { renderPreview(); renderLayersList(); tsSave(); }
function tsSave() { if (tsMode === 'item') { scheduleItemStyleAutosave(); if (typeof refreshItemSlideThumb === 'function') refreshItemSlideThumb(); } else scheduleThemeAutosave(); }
