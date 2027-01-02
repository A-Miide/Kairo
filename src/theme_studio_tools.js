// ── Tools ─────────────────────────────────────────────────────────────────
// The editor works the way other design editors do, and Compositor (MIT,
// github.com/robbietilton/Compositor) in particular, so a designer's hands
// already know it: a tool is
// picked by its key or from the float centred over the top of the canvas
// (.ts-tool-float in index.html). Each key's behaviour is on its button's
// own title (hover for the detail); the panel on the right holds what it
// edits — Transform, the type, a shape's kind (transformControls,
// renderTextProps, renderBgProps).
//   Move (V)  — select, drag, resize, turn.
//   Type (T)  — drag a text box, or click for one, and type; click text to
//               edit it.
//   Shape (U) — drag a shape on a new layer: Shift for a square or circle,
//               Option from its centre; Shift-U steps through the shapes.
// With nothing of the tool's kind selected, its options are what the next
// text box or shape is made with.
const TS_TOOLS = { move: { key: 'v' }, type: { key: 't' }, shape: { key: 'u' } };
let tsTool = 'move';
const tsTypeDefaults = { family: 'Manrope', size: 72, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 0, transform: 'none', color: '#ffffff', align: 'left' };
// New text takes the colour and typeface of the design's own words: fixed white was invisible on a light one.
function tsNewType() {
  const words = (activeLook?.layers || []).filter(l => l.type === 'text' && l.font);
  const like = words.find(l => l.binding === 'verse') || words[0];
  return { ...tsTypeDefaults, color: like?.color || tsTypeDefaults.color, family: like?.font.family || tsTypeDefaults.family };
}
const tsShapeDefaults = { shape: 'rect', color: '#ed1c24', radius: 0 };

// showShapes: chosen by hand (a click, or U) — the Shape tool then opens its
// list of shapes (tsShapeFlyout, below).
function selectTool(tool, { showShapes = false } = {}) {
  if (!TS_TOOLS[tool]) return;
  tsTool = tool;
  // The tools float over the canvas (.ts-tool-float), not in the bar under
  // it any more — unscoped, since there's only ever the one set of them.
  document.querySelectorAll('.ts-tool-btn').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));
  const wrap = document.querySelector('.ts-preview-wrap');
  wrap?.classList.toggle('ts-tool-type', tool === 'type');
  wrap?.classList.toggle('ts-tool-shape', tool === 'shape');
  if (tool !== 'shape') tsShapeFlyout.close();
  else if (showShapes) tsShapeFlyout.open();
}
document.querySelectorAll('.ts-tool-btn').forEach(b => b.addEventListener('click', () => {
  if (b.dataset.tool === 'shape' && tsShapeFlyout.isOpen()) { tsShapeFlyout.close(); return; }
  selectTool(b.dataset.tool, { showShapes: true });
}));

// A quick name-only label on hover, instantly, for every tool (including
// Image) — not left to the OS's own title tooltip, which is slow and easy
// to never actually trigger while just passing the pointer over the bar
// (2026-09-30: "hover state on tools should show the names of what they
// do"). The longer title= detail is still there underneath it for whoever
// keeps hovering past that.
{
  const tip = document.getElementById('ts-tool-tooltip');
  if (tip) {
    document.querySelectorAll('.ts-tool-btn[data-tool-name]').forEach(b => {
      b.addEventListener('mouseenter', () => {
        tip.textContent = b.dataset.toolName;
        tip.classList.add('visible');
      });
      b.addEventListener('mouseleave', () => tip.classList.remove('visible'));
    });
  }
}

// Choosing the Shape tool opens every shape it draws, by icon and name, the
// way a tool flyout lists its shape tools — not left behind a
// sliver of a caret on the button's corner (2026-09-30: "when a shape tool is
// selected, it should bring out all the options so the user can select the
// one they want, not just a small secondary button"). Picking one closes it,
// as do Esc, a second click on the tool, and starting to draw. The tool's own
// icon is the shape picked. TS_SHAPE_KINDS/tsShapeIconSvg are shared with the
// Shape section's own picker (shapeKindPicker) so a shape reads the same icon
// everywhere it's chosen.
const tsShapeFlyout = (() => {
  const toolBtn = document.getElementById('ts-tool-shape-btn');
  let flyout = null;
  function syncIcon() {
    if (!toolBtn) return;
    const kind = TS_SHAPE_KINDS.find(k => k.id === tsShapeDefaults.shape) || TS_SHAPE_KINDS[0];
    toolBtn.innerHTML = tsShapeIconSvg(kind.id, 17) + '<span class="ts-tool-label">Shape</span>';
    toolBtn.dataset.toolName = `${kind.label} · U`;
  }
  function close() {
    if (!flyout) return;
    flyout.remove(); flyout = null;
    toolBtn?.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
  }
  function onOutside(e) { if (!flyout.contains(e.target) && !toolBtn?.contains(e.target)) close(); }
  function onKey(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault(); e.stopPropagation();
    close();
  }
  function open() {
    if (flyout || !toolBtn) return;
    flyout = document.createElement('div');
    flyout.className = 'ts-shape-flyout';
    flyout.setAttribute('role', 'menu');
    TS_SHAPE_KINDS.forEach(k => {
      const item = document.createElement('button');
      item.type = 'button';
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', String(k.id === tsShapeDefaults.shape));
      item.className = 'ts-shape-flyout-item' + (k.id === tsShapeDefaults.shape ? ' active' : '');
      item.innerHTML = `${tsShapeIconSvg(k.id, 18)}<span>${k.label}</span>`;
      item.addEventListener('click', () => { tsShapeDefaults.shape = k.id; syncIcon(); close(); });
      flyout.appendChild(item);
    });
    document.body.appendChild(flyout);
    const r = toolBtn.getBoundingClientRect();
    flyout.style.left = Math.max(8, Math.min(r.left + r.width / 2 - flyout.offsetWidth / 2, window.innerWidth - flyout.offsetWidth - 8)) + 'px';
    flyout.style.top = (r.bottom + 6) + 'px';
    toolBtn.setAttribute('aria-expanded', 'true');
    document.getElementById('ts-tool-tooltip')?.classList.remove('visible');
    // Straight away, not a tick later: the click that opened it is past its
    // mousedown already, and an Esc pressed at once must close this list —
    // ahead of the studio's own Esc (bubbling), which would close the studio.
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
  }
  syncIcon();
  return { open, close, syncIcon, isOpen: () => !!flyout };
})();

// Move, Type and Shape are chosen here and pick the canvas's interaction —
// drag to move/resize/turn, drag out a text box, drag out a shape (below).
// Their PROPERTIES (Transform, the type, a shape's kind) live in the panel
// on the right, the one surface for what's selected, whichever tool picked
// it — see transformControls, renderTextProps and renderBgProps.

// Drawing on the canvas with Type or Shape: a drag (or, for type, a click)
// makes a new layer there. Captured ahead of the layers' own handlers.
function tsDrawBox(a, b, square, fromCentre) {
  let w = b.x - a.x, h = b.y - a.y;
  if (square) { const m = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m; }
  let x = a.x, y = a.y;
  if (fromCentre) { x -= w; y -= h; w *= 2; h *= 2; }
  if (w < 0) { x += w; w = -w; }
  if (h < 0) { y += h; h = -h; }
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}
const TS_TEXT_PLACEHOLDER = 'Type here';
let tsFreshTextId = null;   // the text box just made, until its first typing ends
function addTextBox(box, clicked) {
  const d = tsNewType();
  const layer = {
    id: 'layer-' + Date.now(), type: 'text', name: 'Text', visible: true, binding: 'custom', customText: TS_TEXT_PLACEHOLDER,
    font: { family: d.family, size: d.size, weight: d.weight, italic: d.italic, lineHeight: d.lineHeight, letterSpacing: d.letterSpacing, transform: d.transform },
    color: d.color, opacity: 100, align: d.align,
    shadow: { enabled: false, color: '#000000', opacity: 70, blur: 8, x: 0, y: 2 },
    outline: { enabled: false, color: '#000000', width: 2 },
    // A click is a box as wide as a line needs; a drag is the box drawn. Height
    // 0 is "as tall as the text".
    pos: clicked ? { x: box.x, y: box.y, w: Math.min(900, TS_DESIGN_W - box.x), h: 0 } : { ...box, h: 0 },
  };
  activeLook.layers.push(layer);
  activeLayer = layer; multiSelectedLayerIds.clear();
  selectTool('move');
  // Saved once its first typing ends (beginInlineTextEdit), so the placeholder never reaches a slide.
  renderPreview(); renderLayersList(); renderProps();
  // Straight into typing, the placeholder selected so the first key replaces it.
  const div = tsStageEl()?.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
  if (!div) return;
  tsFreshTextId = layer.id;
  beginInlineTextEdit(div, layer);
  const r = document.createRange(); r.selectNodeContents(div);
  const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
}
function addShape(box) {
  const d = tsShapeDefaults;
  const label = (TS_SHAPE_KINDS.find(k => k.id === d.shape) || {}).label || 'Shape';
  const layer = {
    id: 'shape-' + Date.now(), type: 'background', name: label, visible: true, shape: d.shape,
    fill: 'solid', color: d.color, opacity: 100, color2: d.color, angle: 135, radius: d.radius, pos: box,
  };
  activeLook.layers.push(layer);
  activeLayer = layer; multiSelectedLayerIds.clear();
  // Back to Move, so what was just drawn can be dragged.
  selectTool('move');
  up(); renderProps();
}
// A right-click on the canvas gives the same menu as the layer's row in the list.
document.querySelector('.ts-preview-wrap')?.addEventListener('contextmenu', (e) => {
  if (!activeLook || tsActiveEdit || e.target.closest?.('.ts-rulers')) return;
  const id = e.target.closest?.('[data-layer-id]')?.dataset.layerId;
  const layer = activeLook.layers.find(l => l.id === id) || baseBgLayer();
  if (!layer) return;
  e.preventDefault();
  if (layer !== baseBgLayer() && !multiSelectedLayerIds.has(layer.id)) {
    activeLayer = layer; multiSelectedLayerIds.clear();
    renderLayersList(); renderProps(); renderPreview();
  }
  tsOpenLayerMenu(layer, e.clientX, e.clientY);
});
document.querySelector('.ts-preview-wrap')?.addEventListener('mousedown', (e) => {
  if (tsTool === 'move' || e.button !== 0 || !activeLook) return;
  const stage = tsStageEl();
  // A box's own handles still resize and turn it; the rulers lay guides; the toolbar picks another tool.
  if (!stage || e.target.closest?.('.ts-handle, .ts-rulers, .ts-tools')) return;
  const hit = e.target.closest?.('[data-layer-id]');
  const hitLayer = hit && activeLook.layers.find(l => l.id === hit.dataset.layerId);
  if (tsActiveEdit) {
    // Placing the caret in the text being typed; anywhere else, the click
    // finishes the typing (as in image editors) — the next one draws.
    if (hitLayer && tsActiveEdit.layerId === hitLayer.id) return;
    if (!(tsTool === 'type' && hitLayer?.type === 'text')) {
      e.preventDefault(); e.stopPropagation();
      tsCommitActiveEdit(null);
      return;
    }
  }
  const pick = () => { activeLayer = hitLayer; multiSelectedLayerIds.clear(); renderLayersList(); renderProps(); };
  // Words Kairo fills in (the verse, its reference) can't be typed in: a click picks them, and a drag over them draws a box.
  const filledIn = tsTool === 'type' && hitLayer?.type === 'text' && !(hitLayer.binding === 'custom' || (hitLayer.binding === 'verse' && tsMode === 'item'));
  if (tsTool === 'type' && hitLayer?.type === 'text' && !filledIn) {
    e.preventDefault(); e.stopPropagation();
    tsCommitActiveEdit(null);
    pick();
    const div = tsStageEl()?.querySelector(`[data-layer-id="${CSS.escape(hitLayer.id)}"]`);
    if (div) beginInlineTextEdit(div, hitLayer, { x: e.clientX, y: e.clientY });
    return;
  }
  e.preventDefault(); e.stopPropagation();
  const geo = tsCanvasGeometry();
  const at = (ev) => tsDesignPoint(ev, geo);
  const start = at(e);
  const startPx = { x: e.clientX, y: e.clientY };
  const band = document.createElement('div');
  band.className = 'ts-draw-band' + (tsTool === 'shape' ? ' is-' + tsShapeDefaults.shape : '');
  stage.appendChild(band);
  let box = null;
  const move = (ev) => {
    box = tsDrawBox(start, at(ev), ev.shiftKey, ev.altKey);
    Object.assign(band.style, {
      left: box.x / TS_DESIGN_W * 100 + '%', top: box.y / TS_DESIGN_H * 100 + '%',
      width: box.w / TS_DESIGN_W * 100 + '%', height: box.h / TS_DESIGN_H * 100 + '%',
    });
  };
  const finish = (ev, cancelled) => {
    document.removeEventListener('mousemove', move);
    document.removeEventListener('mouseup', onUp);
    document.removeEventListener('keydown', onKey, true);
    band.remove();
    if (cancelled) return;
    const clicked = Math.hypot(ev.clientX - startPx.x, ev.clientY - startPx.y) < 4;
    if (clicked && filledIn) { pick(); renderPreview(); return; }
    // A click off the canvas is no place for words: they would be out of sight.
    if (clicked && (start.x < 0 || start.y < 0 || start.x >= TS_DESIGN_W || start.y >= TS_DESIGN_H)) return;
    if (tsTool === 'type') addTextBox(!clicked && box ? box : { x: Math.round(start.x), y: Math.round(start.y), w: 0, h: 0 }, clicked || !box || box.w < 40);
    else if (box && box.w >= 4 && box.h >= 4) addShape(box);
  };
  const onUp = (ev) => finish(ev, false);
  const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(ev, true); } };
  document.addEventListener('mousemove', move);
  document.addEventListener('mouseup', onUp);
  document.addEventListener('keydown', onKey, true);
}, true);

// The tools' keys, and the usual ones for layers and the view: V / T / U pick a tool
// (Shift-U the next shape); 1–9 set the layer's opacity to 10–90% and 0 to
// 100% (two quick digits for an exact value); Shift + and Shift − step
// through the blend modes; ⌘] and ⌘[ move a layer up or down the stack (⌘J, duplicate,
// and ⌘D, deselect, are in theme_studio_item_mode.js). Never while typing.
let tsOpacityDigits = '';
let tsOpacityDigitsAt = 0;
document.addEventListener('keydown', (e) => {
  if (looksModal?.classList.contains('hidden') || !activeLook) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  // ⌘R or Shift-R: the rulers. ⌘;: the guides.
  if ((mod && key === 'r' && !e.shiftKey && !e.altKey) || (!mod && !e.altKey && e.shiftKey && key === 'r')) { e.preventDefault(); setShowRulers(!tsShowRulers); return; }
  if (mod && e.key === ';') { e.preventDefault(); setShowGuides(!tsShowGuides); return; }
  if (!mod && !e.altKey) {
    if (key === 'u' && e.shiftKey) {
      e.preventDefault();
      const i = TS_SHAPE_KINDS.findIndex(k => k.id === tsShapeDefaults.shape);
      tsShapeDefaults.shape = TS_SHAPE_KINDS[(i + 1) % TS_SHAPE_KINDS.length].id;
      tsShapeFlyout.syncIcon();
      // An open list follows along: it shows the shape now picked.
      if (tsShapeFlyout.isOpen()) { tsShapeFlyout.close(); tsShapeFlyout.open(); }
      selectTool('shape');
      return;
    }
    const tool = Object.keys(TS_TOOLS).find(k => TS_TOOLS[k].key === key);
    if (tool && !e.shiftKey) { e.preventDefault(); selectTool(tool, { showShapes: true }); return; }
    const layer = !multiSelectedLayerIds.size ? activeLayer : null;
    if (/^[0-9]$/.test(e.key) && layer) {
      e.preventDefault();
      const now = Date.now();
      tsOpacityDigits = now - tsOpacityDigitsAt < 600 && tsOpacityDigits.length === 1 ? tsOpacityDigits + e.key : e.key;
      tsOpacityDigitsAt = now;
      const n = parseInt(tsOpacityDigits, 10);
      layer.opacity = tsOpacityDigits.length === 2 ? Math.max(1, n) : (n === 0 ? 100 : n * 10);
      up(); renderLayerAppearance();
      return;
    }
    if ((e.key === '+' || e.key === '_' || (e.shiftKey && (key === '=' || key === '-'))) && layer && layer !== baseBgLayer()) {
      e.preventDefault();
      const i = Math.max(0, BLEND_MODES.indexOf(layer.blendMode || 'Normal'));
      const dir = (e.key === '+' || key === '=') ? 1 : -1;
      setLayerBlend(layer, BLEND_MODES[(i + dir + BLEND_MODES.length) % BLEND_MODES.length]);
      return;
    }
  }
  // ⌘] / ⌘[ one step up or down the stack, with Shift to the top or bottom.
  // The canvas stays at the bottom.
  if (mod && (e.code === 'BracketRight' || e.code === 'BracketLeft') && activeLayer && !multiSelectedLayerIds.size) {
    e.preventDefault();
    const canvas = baseBgLayer();
    if (activeLayer === canvas) return;
    const list = activeLook.layers.filter(l => l !== canvas);
    const i = list.indexOf(activeLayer);
    const raise = e.code === 'BracketRight';
    const target = e.shiftKey ? list[raise ? list.length - 1 : 0] : list[raise ? i + 1 : i - 1];
    if (target && target !== activeLayer) reorderLayer(activeLayer.id, target.id, !raise);
  }
});

// ── Rulers and guides ─────────────────────────────────────────────────────
// Rulers along the top and left of the canvas area, in the design pixels X,
// Y, W and H are in, 0 at the canvas's corner: numbered ticks about 70
// points apart on a 1–2–5 scale, a tenth between, and a mark where the
// pointer is. Drag out of a ruler to lay a guide; with Move, drag a guide to
// move it, or back onto a ruler to take it away. Guides are the theme's,
// saved with it (in a playlist item's editor, only for as long as it's
// open), and layers snap to them. ⌘R shows or hides the rulers, ⌘; the
// guides.
const TS_RULER = 18;       // px
const TS_GUIDE_HIT = 4;    // px either side of a guide that picks it up
let tsShowRulers = true, tsShowGuides = true;
try {
  tsShowRulers = localStorage.getItem('kairo-ts-rulers') !== '0';
  tsShowGuides = localStorage.getItem('kairo-ts-guides') !== '0';
} catch {}   // no storage: both shown
let tsGuideDrag = null;    // the guide being laid or moved: { id, axis, position }

// Guides as shown: the theme's, with one being dragged in place of its own.
// A 'vertical' guide stands at an X, a 'horizontal' one at a Y.
function tsShownGuides() {
  if (!tsShowGuides && !tsGuideDrag) return [];
  const saved = (Array.isArray(activeLook?.guides) ? activeLook.guides : []).filter(g => g.id !== tsGuideDrag?.id);
  return tsGuideDrag ? [...saved, tsGuideDrag] : saved;
}
function tsGuideSnapTargets(axis) {
  return tsShownGuides().filter(g => g.axis === axis && g !== tsGuideDrag).map(g => g.position);
}

// Where the canvas is inside its area, and how many screen pixels a design
// pixel is along each axis (a canvas shaped other than 16:9 stretches).
function tsCanvasGeometry() {
  const wrap = document.querySelector('.ts-preview-wrap'), stage = tsStageEl();
  if (!wrap || !stage || !stage.clientWidth || !stage.clientHeight) return null;
  const w = wrap.getBoundingClientRect(), s = stage.getBoundingClientRect();
  return {
    wrap: w,
    x0: s.left - w.left + stage.clientLeft, y0: s.top - w.top + stage.clientTop,
    sx: stage.clientWidth / TS_DESIGN_W, sy: stage.clientHeight / TS_DESIGN_H,
  };
}
// A pointer's place on the canvas, in design pixels.
function tsDesignPoint(ev, g = tsCanvasGeometry()) {
  return g ? { x: (ev.clientX - g.wrap.left - g.x0) / g.sx, y: (ev.clientY - g.wrap.top - g.y0) / g.sy } : { x: 0, y: 0 };
}

function tsRulerStep(pxPerUnit) {
  const target = 70 / Math.max(pxPerUnit, 0.0001);
  return [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000].find(n => n >= target) || 25000;
}
function tsPaintRuler(canvas, horizontal, g) {
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const W = horizontal ? Math.round(g.wrap.width) : TS_RULER, H = horizontal ? TS_RULER : Math.round(g.wrap.height);
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#333333';
  ctx.fillRect(0, 0, W, H);
  const scale = horizontal ? g.sx : g.sy, origin = horizontal ? g.x0 : g.y0;
  const minor = tsRulerStep(scale) / 10;
  const hair = 1 / dpr;
  ctx.font = '8px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.textBaseline = 'top';
  // Counted in tenths of a step from 0, so the numbered ticks never drift.
  const first = Math.floor(-origin / scale / minor), last = Math.ceil(((horizontal ? W : H) - origin) / scale / minor);
  for (let i = first; i <= last; i++) {
    const at = origin + i * minor * scale;
    const major = i % 10 === 0, mid = !major && i % 5 === 0;
    const len = major ? 8 : mid ? 5 : 3;
    ctx.fillStyle = '#9e9e9e';
    if (horizontal) ctx.fillRect(at - hair / 2, H - len, hair, len);
    else ctx.fillRect(W - len, at - hair / 2, len, hair);
    if (!major) continue;
    const text = String(Math.round(i * minor));
    ctx.fillStyle = '#c7c7c7';
    if (horizontal) ctx.fillText(text, at + 2, 1);
    else {
      // Along the tick, turned to read up the ruler.
      ctx.save();
      ctx.translate(1, at + 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText(text, -ctx.measureText(text).width, 0);
      ctx.restore();
    }
  }
  ctx.fillStyle = '#141414';
  if (horizontal) ctx.fillRect(0, H - hair, W, hair); else ctx.fillRect(W - hair, 0, hair, H);
}
function tsPaintRulers() {
  tsPaintGuides();
  const host = document.getElementById('ts-rulers');
  if (!host) return;
  host.classList.toggle('hidden', !tsShowRulers);
  const g = tsShowRulers && activeLook ? tsCanvasGeometry() : null;
  if (!g) return;
  tsPaintRuler(document.getElementById('ts-ruler-h'), true, g);
  tsPaintRuler(document.getElementById('ts-ruler-v'), false, g);
}
function tsPaintGuides() {
  const host = document.getElementById('ts-guides');
  if (!host) return;
  host.innerHTML = '';
  const g = activeLook ? tsCanvasGeometry() : null;
  if (!g) return;
  tsShownGuides().forEach(gd => {
    const el = document.createElement('div');
    el.className = 'ts-user-guide ' + (gd.axis === 'vertical' ? 'is-v' : 'is-h');
    if (gd.axis === 'vertical') el.style.left = Math.round(g.x0 + gd.position * g.sx) + 'px';
    else el.style.top = Math.round(g.y0 + gd.position * g.sy) + 'px';
    host.appendChild(el);
  });
}
// No visible toggle for this — ⌘R/Shift-R (below) is the only switch, so it
// doesn't compete with the canvas for a button.
function setShowRulers(on) {
  tsShowRulers = on;
  try { localStorage.setItem('kairo-ts-rulers', on ? '1' : '0'); } catch {}
  document.querySelector('.ts-preview-wrap')?.classList.toggle('ts-has-rulers', on);
  // The canvas takes the room the rulers leave, or give back.
  if (activeLook) renderPreview(); else tsPaintRulers();
}
function setShowGuides(on) {
  tsShowGuides = on;
  try { localStorage.setItem('kairo-ts-guides', on ? '1' : '0'); } catch {}
  tsPaintGuides();
}
document.querySelector('.ts-preview-wrap')?.classList.toggle('ts-has-rulers', tsShowRulers);

// The guide within reach of a point on the screen, if any.
function tsGuideAt(clientX, clientY) {
  const g = tsCanvasGeometry();
  if (!g) return null;
  const x = clientX - g.wrap.left, y = clientY - g.wrap.top;
  let best = null, bestD = TS_GUIDE_HIT + 0.5;
  tsShownGuides().forEach(gd => {
    const d = gd.axis === 'vertical' ? Math.abs(x - (g.x0 + gd.position * g.sx)) : Math.abs(y - (g.y0 + gd.position * g.sy));
    if (d < bestD) { bestD = d; best = gd; }
  });
  return best;
}
// Lay a new guide (from a ruler) or move one. It snaps to the canvas's edges,
// quarters and centre, the layers' edges and centres, and the other guides;
// let go over a ruler, or outside the canvas area, and it's gone.
function tsDragGuide(e, axis, guide) {
  e.preventDefault(); e.stopPropagation();
  tsCommitActiveEdit(null);
  const original = guide ? guide.position : null;
  tsGuideDrag = { id: guide ? guide.id : 'guide-' + Date.now().toString(36), axis, position: original ?? 0 };
  const cls = axis === 'vertical' ? 'ts-dragging-guide-v' : 'ts-dragging-guide-h';
  document.body.classList.add(cls);
  const place = (ev) => {
    const p = tsDesignPoint(ev);
    const raw = axis === 'vertical' ? p.x : p.y;
    const targets = axis === 'vertical' ? tsSnapTargetsX([]) : tsSnapTargetsY([]);
    tsGuideDrag.position = Math.round(tsClosestSnap(raw, targets, tsSnapReach()) ?? raw);
    tsPaintGuides();
  };
  const gone = (ev) => {
    const g = tsCanvasGeometry();
    if (!g) return true;
    const x = ev.clientX - g.wrap.left, y = ev.clientY - g.wrap.top;
    return x < 0 || y < 0 || x > g.wrap.width || y > g.wrap.height || (tsShowRulers && (x < TS_RULER || y < TS_RULER));
  };
  const end = (ev, cancelled) => {
    document.removeEventListener('mousemove', place);
    document.removeEventListener('mouseup', onUp);
    document.removeEventListener('keydown', onKey, true);
    document.body.classList.remove(cls);
    const drag = tsGuideDrag;
    tsGuideDrag = null;
    if (!cancelled && activeLook) {
      const list = Array.isArray(activeLook.guides) ? activeLook.guides : (activeLook.guides = []);
      if (gone(ev)) {
        if (guide) { activeLook.guides = list.filter(x => x.id !== guide.id); tsSave(); }
      } else if (!guide) {
        list.push(drag);
        if (!tsShowGuides) setShowGuides(true);
        tsSave();
      } else if (drag.position !== original) {
        guide.position = drag.position;
        tsSave();
      }
    }
    tsPaintGuides();
  };
  const onUp = (ev) => end(ev, false);
  const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end(ev, true); } };
  place(e);
  document.addEventListener('mousemove', place);
  document.addEventListener('mouseup', onUp);
  document.addEventListener('keydown', onKey, true);
}
document.getElementById('ts-ruler-h')?.addEventListener('mousedown', (e) => { if (e.button === 0 && activeLook) tsDragGuide(e, 'horizontal', null); });
document.getElementById('ts-ruler-v')?.addEventListener('mousedown', (e) => { if (e.button === 0 && activeLook) tsDragGuide(e, 'vertical', null); });
{
  const wrap = document.querySelector('.ts-preview-wrap');
  const markX = document.querySelector('.ts-ruler-mark-x'), markY = document.querySelector('.ts-ruler-mark-y');
  // With Move, a guide under the pointer is picked up ahead of the layers.
  wrap?.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !activeLook || tsTool !== 'move' || e.target.closest?.('.ts-rulers, .ts-handle')) return;
    const gd = tsGuideAt(e.clientX, e.clientY);
    if (gd) tsDragGuide(e, gd.axis, activeLook.guides.find(x => x.id === gd.id));
  }, true);
  // Where the pointer is, on both rulers; and over a guide, the cursor that
  // says it can be moved.
  wrap?.addEventListener('mousemove', (e) => {
    const r = wrap.getBoundingClientRect();
    if (markX) { markX.style.transform = `translateX(${Math.round(e.clientX - r.left)}px)`; markX.classList.add('on'); }
    if (markY) { markY.style.transform = `translateY(${Math.round(e.clientY - r.top)}px)`; markY.classList.add('on'); }
    const gd = tsTool === 'move' && !tsDrag && !tsGuideDrag && !e.buttons ? tsGuideAt(e.clientX, e.clientY) : null;
    wrap.classList.toggle('ts-guide-hover-v', gd?.axis === 'vertical');
    wrap.classList.toggle('ts-guide-hover-h', gd?.axis === 'horizontal');
  });
  wrap?.addEventListener('mouseleave', () => { markX?.classList.remove('on'); markY?.classList.remove('on'); });
  // Kept in step with the canvas area as the window or the panels change size.
  if (wrap && window.ResizeObserver) {
    let queued = false;
    new ResizeObserver(() => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; if (!looksModal?.classList.contains('hidden')) tsPaintRulers(); });
    }).observe(wrap);
  }
}

selectTool('move');

// Deselect on a click that lands outside any layer — the grey margin around
// the stage, or empty space within the stage itself not covered by a layer
// (e.g. padding around a text box). .ts-preview-wrap is a static element
// (not recreated per render, only the stage's own children are), so this is
// wired once here rather than re-attached on every renderPreview() call.
// Checks the click's literal target rather than relying on stopPropagation
// timing — layer elements stop propagation on 'mousedown', not 'click', so
// a same-type 'mousedown' listener here would still fire (a separate click
// event isn't blocked by a mousedown-phase stopPropagation) unless gated on
// exactly which element was actually hit.
document.querySelector('.ts-preview-wrap')?.addEventListener('mousedown', (e) => {
  const stage = tsStageEl();
  if (!activeLook || (e.target !== e.currentTarget && e.target !== stage)) return;
  if (activeLayer || multiSelectedLayerIds.size || tsActiveEdit) {
    tsCommitActiveEdit(null);
    activeLayer = null;
    multiSelectedLayerIds = new Set();
    renderLayersList();
    renderProps();
    renderPreview();
  }
  // Dragged, it picks what the box touches: a design whose background is a layer has no canvas to start the drag on.
  if (tsTool === 'move') tsBeginMarquee(e, null);
});

// Keep the preview honest when the window resizes — pxScale is derived from
// the live stage width.
window.addEventListener('resize', () => {
  if (looksModal?.classList.contains('hidden')) return;
  const typing = tsPauseTyping();
  renderPreview();
  typing();
});
