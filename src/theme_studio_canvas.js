// ── Free-canvas machinery ─────────────────────────────────────────────────
// Layers may carry `pos: {x, y, w, h}` in 1920×1080 design-space pixels (same
// convention as the live renderer in display.html). A layer without pos follows
// its layout preset; the first drag (or a Position/Dimension edit) converts it
// by measuring where the preset actually put it, so nothing jumps.
// Shared with service.js/display.html — see design_space.js.
const TS_DESIGN_W = window.KAIRO_DESIGN_W, TS_DESIGN_H = window.KAIRO_DESIGN_H;

function tsStageEl() { return document.getElementById('looks-preview-stage'); }

// Current design-space box of a layer: explicit pos, or measured from the DOM.
function measurePos(layer) {
  if (layer.pos) return { ...layer.pos };
  const stage = tsStageEl();
  const el = stage?.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
  if (!el || !stage || !stage.clientWidth) {
    return { x: 560, y: 800, w: 800, h: layer.type === 'background' ? 120 : 0 };
  }
  const s = stage.getBoundingClientRect(), r = el.getBoundingClientRect();
  return {
    x: Math.round((r.left - s.left) / s.width  * TS_DESIGN_W),
    y: Math.round((r.top  - s.top)  / s.height * TS_DESIGN_H),
    w: Math.round(r.width  / s.width  * TS_DESIGN_W),
    h: layer.type === 'background' ? Math.round(r.height / s.height * TS_DESIGN_H) : 0,
  };
}

function ensurePos(layer) {
  if (!layer.pos) layer.pos = measurePos(layer);
  return layer.pos;
}

// Rendered height in design px — for vertical alignment of auto-height text.
// Confirmed root cause of the Align buttons producing garbage (Y:-1398 for
// a "Middle" click, from Math.round((1080 - 3876) / 2) — 3876 is exactly
// what this returned): `stage` and `el` are queried independently, and if
// ANYTHING transient makes `stage`'s measured box shorter than it actually
// is relative to `el` at that exact instant — a stale/duplicate element
// still matching #looks-preview-stage from a just-torn-down previous
// editor, a layout not yet settled — the ratio explodes silently and gets
// written straight into layer.pos.y. A text layer's real rendered height
// can NEVER legitimately exceed the canvas itself, so that's the one
// invariant this can safely clamp to regardless of what caused a bad read.
function tsEffectiveH(layer, p) {
  if (p.h > 0) return layer.type === 'image' ? p.h : Math.min(p.h, TS_DESIGN_H);   // a picture may be larger than the canvas
  const stage = tsStageEl();
  const el = stage?.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
  if (!el || !stage || !stage.clientHeight) return 100;
  const raw = Math.round(el.getBoundingClientRect().height / stage.getBoundingClientRect().height * TS_DESIGN_H);
  return Math.min(Math.max(raw, 10), TS_DESIGN_H);
}

let tsDrag = null;   // { layer, mode:'move'|'resize', dir, startX, startY, start, stageRect }

// Active alignment guide, in design px along each axis — null when that axis
// isn't currently snapped. Read by renderPreview() to draw the guide lines;
// only ever non-null while tsDrag is set.
let tsSnapGuides = { x: null, y: null };

// How near an edge catches, in design px: the same few pixels on screen at any zoom.
function tsSnapReach() { return 5 * TS_DESIGN_W / Math.max(1, tsStageEl()?.clientWidth || 690); }

// The ONE set of align icons, shared by transformControls' single-layer
// "align to canvas" row and the multi-select Align panel (renderProps) —
// those used to be two different controls (one icon-based, one plain text
// chips), which read as two different features instead of the same one
// applied to a bigger selection.
const TS_ALIGN_ICONS = {
  left:     { title: 'Left',   svg: '<line x1="4" y1="4" x2="4" y2="20"/><rect x="8" y="9" width="12" height="6"/>' },
  'h-center': { title: 'Center', svg: '<line x1="12" y1="4" x2="12" y2="20"/><rect x="5" y="9" width="14" height="6"/>' },
  right:    { title: 'Right',  svg: '<line x1="20" y1="4" x2="20" y2="20"/><rect x="4" y="9" width="12" height="6"/>' },
  top:      { title: 'Top',    svg: '<line x1="4" y1="4" x2="20" y2="4"/><rect x="9" y="8" width="6" height="12"/>' },
  'v-center': { title: 'Middle', svg: '<line x1="4" y1="12" x2="20" y2="12"/><rect x="9" y="5" width="6" height="14"/>' },
  bottom:   { title: 'Bottom', svg: '<line x1="4" y1="20" x2="20" y2="20"/><rect x="9" y="4" width="6" height="12"/>' },
};
function tsAlignIconBtn(kind, onClick) {
  const { title, svg } = TS_ALIGN_ICONS[kind];
  const btn = document.createElement('button');
  btn.className = 'ts-align-btn';
  btn.type = 'button';
  btn.title = title;
  btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round">${svg}</svg>`;
  btn.addEventListener('click', onClick);
  return btn;
}

// Breakpoints every theme gets for free: canvas edges, quarters, and center —
// the marks a slide deck's safe margins and balanced layouts actually land on.
const TS_BREAKPOINT_FRACTIONS = [0, 0.25, 0.5, 0.75, 1];

// Snap targets along one axis: this theme's breakpoints and guides, plus
// every other visible layer's near/center/far edge — so a box can also line
// up with a sibling (e.g. the reference sitting flush under the verse), not
// just the canvas itself.
function tsSnapTargetsX(moving) {
  const targets = [...TS_BREAKPOINT_FRACTIONS.map(f => f * TS_DESIGN_W), ...tsGuideSnapTargets('vertical')];
  (activeLook?.layers || []).forEach(l => {
    if (moving.includes(l) || !l.pos || l.visible === false) return;
    targets.push(l.pos.x, l.pos.x + l.pos.w, l.pos.x + l.pos.w / 2);
  });
  return targets;
}
function tsSnapTargetsY(moving) {
  const targets = [...TS_BREAKPOINT_FRACTIONS.map(f => f * TS_DESIGN_H), ...tsGuideSnapTargets('horizontal')];
  (activeLook?.layers || []).forEach(l => {
    if (moving.includes(l) || !l.pos || l.visible === false) return;
    const h = l.pos.h > 0 ? l.pos.h : tsEffectiveH(l, l.pos);
    targets.push(l.pos.y, l.pos.y + h, l.pos.y + h / 2);
  });
  return targets;
}

// Nearest target within tolerance, or null if nothing is close enough.
function tsClosestSnap(value, targets, tol) {
  let best = null, bestDist = tol;
  for (const t of targets) {
    const d = Math.abs(value - t);
    if (d < bestDist) { bestDist = d; best = t; }
  }
  return best;
}

// Best snap across several candidate edges of the same box (e.g. left/center/
// right while moving) — picks whichever candidate lands closest to any
// target, not just the first one checked, so the box always locks onto the
// single most relevant guide.
function tsBestSnap(candidates, targets, tol) {
  let best = null, bestDist = tol;
  for (const c of candidates) {
    for (const t of targets) {
      const d = Math.abs(c.edge - t);
      if (d < bestDist) { bestDist = d; best = { snap: t, offset: c.offset }; }
    }
  }
  return best;
}

// Where a layer that follows another is drawn now, in design px: null for one that stands by itself.
function tsFollowY(layer) {
  const el = layer.follows && layer.pos && tsStageEl()?.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
  const top = el ? parseFloat(el.style.top) : NaN;
  return Number.isFinite(top) ? Math.round(top / 100 * TS_DESIGN_H) : null;
}
// A layer's box as it is drawn, height included, without changing the layer.
function tsBoxNow(layer) {
  const pos = { ...measurePos(layer), ...tsDrawnBox(layer) }, y = tsFollowY(layer);
  if (y != null) pos.y = y;
  return pos;
}
function tsHeightNow(layer, pos) {
  // A turned layer's own height, not that of the box round it on screen.
  const el = pos.h > 0 || !layer.rotation ? null : tsStageEl()?.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
  return el?.offsetHeight ? Math.round(el.offsetHeight / tsStageEl().offsetHeight * TS_DESIGN_H) : tsEffectiveH(layer, pos);
}

// How narrow a box of words can go: its longest word, in design px. Narrower, the word would stick out of it on the screens.
function tsLongestWord(layer) {
  const el = layer.type === 'text' && !layer.scroll?.enabled && tsStageEl().querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
  if (!el) return undefined;
  const probe = el.cloneNode(true);
  probe.querySelectorAll('.ts-handle').forEach(h => h.remove());
  Object.assign(probe.style, { width: 'min-content', visibility: 'hidden', transform: 'none', animation: 'none' });
  el.after(probe);
  const w = probe.scrollWidth;
  probe.remove();
  return Math.ceil(w / tsStageEl().clientWidth * TS_DESIGN_W) + 4;
}

// Every drag on the canvas goes through here: move, resize, rotate, and a selection's own corner. Pressing only picks the
// layer; nothing about it changes until the pointer has really moved (tsArmDrag), and letting go is one step to undo.
//   Corner  scales: a picture, a shape, or words with their box. While the words are being typed it sizes the box round them.
//   Shift  move: keeps to one line. Corner: frees the proportions (for words: the box alone). Rotate: 15° steps.
//   Alt    move: drags a copy. Resize: from the centre.
//   ⌘/Ctrl move and resize: no snapping. Corner while typing: the words scale with the box.
//   Escape puts it back.
function tsBeginDrag(e, layer, mode, dir, onClick = null) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  // Covers resize handles, which call this directly (bypassing
  // tsDecorateLayerEl's own mousedown) — grabbing a DIFFERENT layer's
  // handle while one is being edited must still commit that edit first.
  // A box's handle taken while its words are being typed: the typing goes on after.
  const typing = mode === 'resize' && tsActiveEdit?.layerId === layer.id ? tsPauseTyping() : null;
  tsCommitActiveEdit(null);
  // Drawn again only when the SELECTION changes: a second press on the same layer must find the same element, or a
  // double-click could never be told from two clicks.
  if (activeLayer !== layer) { activeLayer = layer; renderLayersList(); renderProps(); renderPreview(); }
  const stage = tsStageEl();
  if (!stage) return;
  const start = tsBoxNow(layer), h = tsHeightNow(layer, start);
  const group = mode === 'move' ? tsSelectedLayers().filter(l => l !== layer).map(l => ({ layer: l, start: tsBoxNow(l) })) : [];
  tsDrag = {
    layer, mode, dir: dir || 'se', start, h, group, typing, onClick,
    minW: mode === 'resize' ? tsLongestWord(layer) : undefined,
    copy: mode === 'move' && e.altKey,
    // What snaps while moving is the outside of everything that moves.
    box: KairoBoxDrag.around([{ ...start, h }, ...group.map(g => ({ ...g.start, h: tsHeightNow(g.layer, g.start) }))]),
    startX: e.clientX, startY: e.clientY, stageRect: stage.getBoundingClientRect(),
    startFont: layer.font ? { size: layer.font.size, letterSpacing: layer.font.letterSpacing || 0 } : null,
  };
  if (mode === 'rotate') {
    // Rotation turns about the layer's centre, measured on screen.
    const el = stage.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
    const r = (el || stage).getBoundingClientRect();
    tsDrag.cx = r.left + r.width / 2;
    tsDrag.cy = r.top + r.height / 2;
    tsDrag.startAngle = Math.atan2(e.clientY - tsDrag.cy, e.clientX - tsDrag.cx) * 180 / Math.PI;
    tsDrag.startRot = layer.rotation || 0;
    // The rotate cursor for the whole turn, wherever the pointer goes.
    document.documentElement.classList.add('ts-rotating');
  }
  tsListenToDrag(true);
}

function tsBeginGroupScale(e, dir) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const layers = tsSelectedLayers();
  const stage = tsStageEl();
  if (layers.length < 2 || !stage) return;
  tsDrag = {
    mode: 'group-scale', dir, layer: layers[0], group: layers.slice(1).map(l => ({ layer: l, start: tsBoxNow(l) })), start: tsBoxNow(layers[0]),
    startX: e.clientX, startY: e.clientY, stageRect: stage.getBoundingClientRect(),
    bounds: tsGroupBounds(layers, { measureOnly: true }), items: layers.map(l => ({ layer: l, pos: tsBoxNow(l), font: l.font ? { ...l.font } : null })),
  };
  tsListenToDrag(true);
}

function tsListenToDrag(on) {
  const set = on ? 'addEventListener' : 'removeEventListener';
  document[set]('mousemove', tsDragMove);
  document[set]('mouseup', tsDragEnd);
  document[set]('keydown', tsDragKey, true);
  document[set]('keyup', tsDragKey, true);
}

// A key during a drag belongs to the drag: Escape puts everything back, and Shift, Alt or ⌘ takes effect at once.
function tsDragKey(e) {
  if (!tsDrag) return;
  e.preventDefault(); e.stopImmediatePropagation();
  if (e.key === 'Escape' && e.type === 'keydown') { tsPutBack(); return; }
  const at = tsDrag.at;
  if (at && ['Shift', 'Alt', 'Meta', 'Control'].includes(e.key)) tsDragTo({ clientX: at.x, clientY: at.y, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey });
}

// The pointer has really moved: from here the layers change. What they were is kept for Escape.
function tsArmDrag() {
  tsSettleEdits();   // so this drag is a step of its own to undo
  tsDrag.armed = true;
  tsLastLayerClickId = null;   // a drag and then another press is no double-click
  if (tsDrag.copy) {
    const all = [{ layer: tsDrag.layer, start: tsDrag.start }, ...tsDrag.group].sort((a, b) => activeLook.layers.indexOf(a.layer) - activeLook.layers.indexOf(b.layer));
    const first = tsDrag.layer;
    const copies = all.map(({ layer, start }, i) => ({ of: layer, start, layer: Object.assign(deepClone(layer), { id: `layer-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}` }) }));
    activeLook.layers.push(...copies.map(c => c.layer));
    tsDrag.copies = copies.map(c => c.layer);
    copies.forEach(c => tsCopiedFrom.set(c.layer.id, c.of.id));
    tsDrag.layer = copies.find(c => c.of === first).layer;
    tsDrag.group = copies.filter(c => c.of !== first);
    multiSelectedLayerIds = new Set(copies.length > 1 ? tsDrag.copies.map(l => l.id) : []);
    activeLayer = tsDrag.layer;
    renderLayersList();
  }
  const moving = [{ layer: tsDrag.layer, start: tsDrag.start }, ...tsDrag.group];
  tsDrag.was = moving.map(({ layer: l }) => ({ layer: l, kept: deepClone({ pos: l.pos, font: l.font, follows: l.follows, rotation: l.rotation }) }));
  tsDrag.moving = moving.map(m => m.layer);
  // A layer still on a preset, or following another, is placed by hand from now on: it starts from where it shows.
  moving.forEach(({ layer: l, start }) => {
    if (!l.pos) l.pos = { ...start };
    if (l.follows && !tsDrag.moving.some(o => o.id === l.follows) && tsDrag.mode !== 'rotate') { l.pos.y = start.y; delete l.follows; }
  });
  renderProps();
}
function tsPutBack() {
  const d = tsDrag;
  tsCancelDrag();
  if (!d.armed) return;
  d.was.forEach(({ layer, kept }) => Object.entries(kept).forEach(([k, v]) => { if (v === undefined) delete layer[k]; else layer[k] = v; }));
  if (d.copies) {
    activeLook.layers = activeLook.layers.filter(l => !d.copies.includes(l));
    activeLayer = null; multiSelectedLayerIds = new Set();
  }
  renderLayersList(); renderProps(); renderPreview();
  d.typing?.();
}

function tsDragMove(e) {
  if (!tsDrag) return;
  if (!e.buttons) { tsDragEnd(); return; }   // let go outside the window
  tsDragTo(e);
}
function tsDragTo(e) {
  tsDrag.at = { x: e.clientX, y: e.clientY };
  // A small dead zone, so a click or a double-click never nudges the layer.
  if (!tsDrag.armed) {
    if (Math.hypot(e.clientX - tsDrag.startX, e.clientY - tsDrag.startY) < 3) return;
    tsArmDrag();
  }
  const dx = (e.clientX - tsDrag.startX) / tsDrag.stageRect.width  * TS_DESIGN_W;
  const dy = (e.clientY - tsDrag.startY) / tsDrag.stageRect.height * TS_DESIGN_H;
  tsSnapGuides = { x: null, y: null };
  ({ move: tsDragLayers, resize: tsDragHandle, rotate: tsDragTurn, 'group-scale': tsDragGroupCorner })[tsDrag.mode](e, dx, dy);
  // Drawn once a frame, however fast the pointer goes: the canvas is rebuilt each time, which cannot keep up with every event.
  tsScheduleDragRender(tsDrag.layer);
}

function tsDragGroupCorner(e, dx, dy) {
  // A multi-selection's own corner: everything in it scales together from
  // the opposite corner — positions, sizes and type sizes.
  const { bounds: b, dir: d, items } = tsDrag;
  const sx = d.includes('e') ? 1 : -1, sy = d.includes('s') ? 1 : -1;
  const diag = Math.hypot(b.w, b.h) || 1;
  const scale = Math.max(0.1, 1 + ((sx * dx * b.w + sy * dy * b.h) / diag) / diag);
  const ax = sx > 0 ? b.x : b.x + b.w, ay = sy > 0 ? b.y : b.y + b.h;
  items.forEach(({ layer: l, pos: p0, font: f0 }) => {
    l.pos.x = Math.round(ax + (p0.x - ax) * scale);
    l.pos.y = Math.round(ay + (p0.y - ay) * scale);
    l.pos.w = Math.max(4, Math.round(p0.w * scale));
    if (p0.h > 0) l.pos.h = Math.max(4, Math.round(p0.h * scale));
    if (l.font && f0) {
      l.font.size = Math.max(6, Math.round(f0.size * scale));
      l.font.letterSpacing = +((f0.letterSpacing || 0) * scale).toFixed(2);
    }
  });
  tsDrag.scale = scale;
}

function tsDragLayers(e, dx, dy) {
  const { box } = tsDrag;
  if (e.shiftKey) ({ dx, dy } = KairoBoxDrag.straight(dx, dy));
  if (!e.metaKey && !e.ctrlKey) {
    // Either edge or the middle catches, whichever is nearest to something.
    const edges = (at, size) => [0, size / 2, size].map(o => ({ edge: at + o, offset: -o }));
    const x = e.shiftKey && !dx ? null : tsBestSnap(edges(box.x + dx, box.w), tsSnapTargetsX(tsDrag.moving), tsSnapReach());
    const y = e.shiftKey && !dy ? null : tsBestSnap(edges(box.y + dy, box.h), tsSnapTargetsY(tsDrag.moving), tsSnapReach());
    if (x) { dx = x.snap + x.offset - box.x; tsSnapGuides.x = x.snap; }
    if (y) { dy = y.snap + y.offset - box.y; tsSnapGuides.y = y.snap; }
  }
  [{ layer: tsDrag.layer, start: tsDrag.start }, ...tsDrag.group].forEach(({ layer: l, start }) => {
    l.pos.x = Math.round(start.x + dx);
    l.pos.y = Math.round(start.y + dy);
  });
}

function tsDragTurn(e) {
  // Round the centre, like any design tool: the angle follows the pointer;
  // Shift steps in 15°, and it settles onto 0/45/90… when within 3°.
  const a = Math.atan2(e.clientY - tsDrag.cy, e.clientX - tsDrag.cx) * 180 / Math.PI;
  let r = tsDrag.startRot + (a - tsDrag.startAngle);
  if (e.shiftKey) r = Math.round(r / 15) * 15;
  else { const near = Math.round(r / 45) * 45; if (Math.abs(r - near) < 3) r = near; }
  r = ((((r + 180) % 360) + 360) % 360) - 180;
  tsDrag.layer.rotation = Math.round(r);
}

function tsDragHandle(e, dx, dy) {
  // A side moves that side only, and words wrap again inside it.
  const { layer, dir, start, h } = tsDrag, text = layer.type === 'text', corner = dir.length === 2, free = e.metaKey || e.ctrlKey;
  const scalesType = text && corner && (tsDrag.typing ? free : !e.shiftKey), keeps = corner && (text ? scalesType : !e.shiftKey);
  const aspect = !keeps ? 0 : layer.type === 'image' && layer.naturalW && layer.naturalH && layer.fit !== 'fill' ? layer.naturalW / layer.naturalH : start.w / h;
  const box = KairoBoxDrag.resize({ ...start, h }, dir, dx, dy, { rotation: layer.rotation || 0, centre: e.altKey, aspect, minW: scalesType ? undefined : tsDrag.minW });
  // The side being dragged catches on guides, for a straight stretch only (one side of a kept proportion would bend it).
  if (!layer.rotation && !keeps && !e.altKey && !free) {
    const catchSide = (at, size, before, after, targets) => {
      if (!before && !after) return null;
      const snap = tsClosestSnap(before ? box[at] : box[at] + box[size], targets(tsDrag.moving), tsSnapReach());
      if (snap == null) return null;
      if (before) { box[size] += box[at] - snap; box[at] = snap; } else box[size] = snap - box[at];
      return snap;
    };
    tsSnapGuides = { x: catchSide('x', 'w', dir.includes('w'), dir.includes('e'), tsSnapTargetsX), y: catchSide('y', 'h', dir.includes('n'), dir.includes('s'), tsSnapTargetsY) };
  }
  if (text && tsDrag.startFont) {
    const scale = scalesType ? box.w / start.w : 1;
    layer.font.size = scale === 1 ? tsDrag.startFont.size : Math.max(6, Math.floor(tsDrag.startFont.size * scale));   // never a hair too big for its box
    layer.font.letterSpacing = +(tsDrag.startFont.letterSpacing * scale).toFixed(2);
  }
  // A box as tall as its words stays so until its height is dragged, or while the words grow with it.
  const auto = text && !(start.h > 0) && (scalesType || dir === 'e' || dir === 'w');
  Object.assign(layer.pos, { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: auto ? 0 : Math.round(box.h) });
}

let tsDragRenderQueued = false;
function tsScheduleDragRender(layer) {
  if (tsDragRenderQueued) return;
  tsDragRenderQueued = true;
  requestAnimationFrame(() => {
    tsDragRenderQueued = false;
    if (!tsDrag) return; // drag ended before this frame painted
    renderPreview();
    tsSyncPosInputs(layer);
  });
}

function tsDragEnd() {
  const armed = !!tsDrag?.armed, { typing, onClick } = tsDrag || {};
  tsCancelDrag();
  tsSnapGuides = { x: null, y: null };
  if (!armed) { typing?.(); onClick?.(); return; }   // a click: nothing was changed, so there is nothing to save
  renderProps();
  renderPreview();
  tsSave();
  tsSettleEdits();
  typing?.();
}

// Live-update the Position/Dimension inputs during a drag without a full
// (focus-stealing) renderProps rebuild.
function tsSyncPosInputs(layer) {
  if (!layer.pos) return;
  document.querySelectorAll('#ts-props-panel [data-pos-input]').forEach(inp => {
    const k = inp.dataset.posInput;
    if (document.activeElement === inp) return;
    if (k === 'rotation') inp.value = Math.round(layer.rotation || 0);
    else inp.value = k === 'h' && layer.type === 'text' && !layer.pos.h ? '' : Math.round(layer.pos[k]);
  });
}

// Selection outline + drag/resize wiring for a rendered preview element.
function tsDecorateLayerEl(div, layer, draggable) {
  div.dataset.layerId = layer.id;
  // Locked: the canvas can't select, drag or resize it; clicks go through to what's under it. It
  // can still be chosen in Layers (shown with a dashed outline, no handles) and changed in the panel.
  if (layer.locked) {
    div.style.pointerEvents = 'none';
    if (activeLayer === layer || multiSelectedLayerIds.has(layer.id)) div.classList.add('ts-el-locked');
    return;
  }
  div.style.cursor = draggable ? 'move' : 'pointer';
  div.addEventListener('mousedown', (e) => {
    if (e.target.classList && e.target.classList.contains('ts-handle')) return;
    // A click landing INSIDE the layer currently being edited (beginInlineTextEdit)
    // is normal text interaction — placing the caret, extending a selection
    // to retype a word — not a new canvas selection/drag. Let it through
    // untouched instead of hijacking it into tsBeginDrag, which would both
    // start a pointless drag session AND (via e.preventDefault()) block the
    // browser's own native caret placement.
    if (tsActiveEdit && tsActiveEdit.layerId === layer.id) return;
    // Clicking anywhere ELSE while a DIFFERENT layer is being edited must
    // commit that edit first — see tsActiveEdit's declaration for why the
    // field's own blur event can't be trusted to fire on its own once this
    // handler's own e.preventDefault() runs below.
    tsCommitActiveEdit(layer.id);
    // Shift/Cmd/Ctrl+click adds this layer to the selection, or takes it out. Dragged instead, what is selected moves, with
    // Shift keeping it straight: a layer already selected is only taken out if the pointer never moves.
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      e.preventDefault(); e.stopPropagation();
      const picked = multiSelectedLayerIds.size ? multiSelectedLayerIds.has(layer.id) : activeLayer === layer;
      if (!picked) tsToggleMultiSelect(layer);
      if (draggable) tsBeginDrag(e, layer, 'move', null, picked ? () => tsToggleMultiSelect(layer) : null);
      else if (picked) tsToggleMultiSelect(layer);
      return;
    }
    // A plain click on a layer not already part of the current selection
    // collapses back to single-select, same as everywhere else — only a
    // modifier click extends a selection. Clicking one that's ALREADY
    // in the selection leaves the group intact (so it can be dragged as a
    // group — see tsBeginDrag's own group capture below).
    if (multiSelectedLayerIds.size && !multiSelectedLayerIds.has(layer.id)) {
      multiSelectedLayerIds = new Set();
    }
    if (draggable) {
      tsBeginDrag(e, layer, 'move');
    } else {
      // The canvas background: drag across it to select a box of layers; a
      // plain click selects the background itself.
      tsBeginMarquee(e, layer);
    }
  });
  // multiSelectedLayerIds is the COMPLETE selection whenever 2+ layers are
  // selected (see tsToggleMultiSelect) — every member gets the same
  // outline and NONE get resize handles while in that state (group-resize
  // isn't supported; click one layer alone, with no modifier, to resize
  // it). Below that, it's plain single-select: activeLayer gets the
  // outline + the eight-point resize frame as it always did.
  if (multiSelectedLayerIds.size >= 2) {
    if (multiSelectedLayerIds.has(layer.id)) div.classList.add('ts-el-multi-selected');
    return;
  }
  if (activeLayer === layer) {
    div.classList.add('ts-el-selected');
    if (!tsHangsOver(layer)) tsAddHandles(div, layer, draggable);   // past the edge they go outside the canvas (tsPaintBleed)
  } else if (tsClicksThrough(layer)) {
    // A layer filling the whole canvas (film grain, a moving background)
    // would sit over everything and catch every click: it clicks through
    // until it's picked in the Layers panel.
    div.style.pointerEvents = 'none';
  }
}
// Its eight handles and the rotate handle, on the element that is its box.
function tsAddHandles(div, layer, draggable) {
  // Eight-point selection frame: four corners (scale, proportions kept) +
  // four edge midpoints (stretch), each from the opposite anchor — and a
  // rotate handle under the layer, for anything with its own box. Every
  // corner ALSO rotates, the way slide editors do it: land on
  // its dot and it resizes, land in the ring just outside — a wide one,
  // its hit area reaching well past the dot (.ts-handle-nw::after etc.) —
  // and it rotates instead, cursor already showing which as the pointer
  // crosses the boundary, so there's no need to hunt for the one small
  // rotate handle specifically (2026-09-30: the first version of this
  // ring was only a few px wide with no way to feel where it was, so
  // landing in it reliably enough to notice it working was pure luck).
  const CORNER_RESIZE_R = 9; // px — the dot and a little round it
  const cornerDist = (h, e) => {
    const r = h.getBoundingClientRect();
    return Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
  };
  ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].forEach(dir => {
    const h = document.createElement('div');
    h.className = `ts-handle ts-handle-${dir}`;
    if (layer.rotation) h.style.cursor = KairoBoxDrag.cursor(dir, layer.rotation);
    const isCorner = dir.length === 2;
    if (isCorner) {
      h.addEventListener('mousemove', (e) => {
        if (tsDrag) return; // mid-gesture already — don't fight its own cursor
        h.classList.toggle('ts-handle-rotatable', cornerDist(h, e) > CORNER_RESIZE_R);
      });
      h.addEventListener('mouseleave', () => h.classList.remove('ts-handle-rotatable'));
    }
    h.addEventListener('mousedown', (e) => {
      if (isCorner && cornerDist(h, e) > CORNER_RESIZE_R) { tsBeginDrag(e, layer, 'rotate'); return; }
      tsBeginDrag(e, layer, 'resize', dir);
    });
    div.appendChild(h);
  });
  if (draggable) {
    const rot = document.createElement('div');
    rot.className = 'ts-handle ts-handle-rot';
    rot.title = 'Rotate (Shift: 15° steps)';
    rot.innerHTML = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/></svg>';
    rot.addEventListener('mousedown', (e) => tsBeginDrag(e, layer, 'rotate'));
    div.appendChild(rot);
  }
}
// A picture the operator added always takes the click, even one that fills the canvas: it is what they see there.
function tsClicksThrough(layer) {
  return tsCoversCanvas(layer) && !(layer.type === 'image' && /^(image|picture)-/.test(layer.id));
}
function tsCoversCanvas(layer) {
  const p = layer.pos;
  return !!p && p.x <= 0 && p.y <= 0 && p.x + p.w >= TS_DESIGN_W && p.y + p.h >= TS_DESIGN_H;
}

// Toggles one layer's multi-selection membership. activeLayer (the
// "primary") stays whatever every other single-target action already
// reads; this just tracks who else is riding along for group move/align.
function tsToggleMultiSelect(layer) {
  // multiSelectedLayerIds is always the COMPLETE selection when it's in
  // use (same contract Select-All already established) — activeLayer is
  // never a separate "primary" excluded from it. Starting a multi-select
  // from a plain single selection seeds the set with that layer first, so
  // it isn't silently dropped by Copy/Delete/Align the moment a second
  // layer joins.
  if (!multiSelectedLayerIds.size && activeLayer) {
    multiSelectedLayerIds = new Set([activeLayer.id]);
  }
  if (multiSelectedLayerIds.has(layer.id)) {
    multiSelectedLayerIds.delete(layer.id);
  } else {
    multiSelectedLayerIds.add(layer.id);
  }
  // activeLayer just needs to point at SOME member of the selection (the
  // props panel falls back to the Align view whenever 2+ are selected
  // anyway — see renderProps — so which one barely matters until the
  // selection collapses back down to exactly one).
  activeLayer = multiSelectedLayerIds.size
    ? (activeLook.layers || []).find(l => multiSelectedLayerIds.has(l.id)) || null
    : null;
  if (multiSelectedLayerIds.size === 1) multiSelectedLayerIds = new Set();
  renderLayersList();
  renderProps();
  renderPreview();
}

// Every currently-selected layer, in canvas (z-)order — used by group-drag
// and the Align toolbar. multiSelectedLayerIds is the complete selection
// whenever 2+ are selected; otherwise it's just activeLayer alone.
function tsSelectedLayers() {
  // Locked layers are never moved, nudged, resized or aligned, nor is the canvas itself.
  const canvas = baseBgLayer();
  if (multiSelectedLayerIds.size) {
    return (activeLook.layers || []).filter(l => multiSelectedLayerIds.has(l.id) && !l.locked && l !== canvas);
  }
  return activeLayer && !activeLayer.locked && activeLayer !== canvas ? [activeLayer] : [];
}
// Lock or unlock layers (the Layers row's padlock, its menu, ⇧⌘L).
function setLayersLocked(layers, locked) {
  layers.filter(l => l && l !== baseBgLayer()).forEach(l => { if (locked) l.locked = true; else delete l.locked; });
  up();
  renderLayersList();
  renderProps();
}

// Lines up every selected layer against the OUTER bounding box of the
// whole selection — 'left'/'h-center'/'right' set each layer's x, 'top'/
// 'v-center'/'bottom' set y, matching the convention every design tool
// uses for aligning a multi-selection (align to the group, not to
// whichever layer happens to be primary). ensurePos forces free-canvas
// positioning first — a layer still on a layout preset has no explicit
// box to compute or align against.
function tsAlignSelection(kind) {
  const layers = tsSelectedLayers();
  if (layers.length < 2) return;
  const boxes = layers.map(l => { const pos = ensurePos(l); return { layer: l, pos, h: tsEffectiveH(l, pos) }; });
  const minX = Math.min(...boxes.map(b => b.pos.x));
  const maxX = Math.max(...boxes.map(b => b.pos.x + b.pos.w));
  const minY = Math.min(...boxes.map(b => b.pos.y));
  const maxY = Math.max(...boxes.map(b => b.pos.y + b.h));
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  boxes.forEach(({ pos, h }) => {
    if (kind === 'left') pos.x = Math.round(minX);
    else if (kind === 'h-center') pos.x = Math.round(centerX - pos.w / 2);
    else if (kind === 'right') pos.x = Math.round(maxX - pos.w);
    else if (kind === 'top') pos.y = Math.round(minY);
    else if (kind === 'v-center') pos.y = Math.round(centerY - h / 2);
    else if (kind === 'bottom') pos.y = Math.round(maxY - h);
  });
  up();
}

// The selection's own outer bounding box (design px) — the multi-select
// Transform panel's X/Y/W/H fields (renderProps) read and write against
// this, same as a single layer's own X/Y/W/H reads/writes against its pos.
// opts.measureOnly: just look — a layer still on a layout preset is
// measured where it is instead of being pinned there (ensurePos), for
// drawing the selection's frame rather than acting on it.
function tsGroupBounds(layers, opts = {}) {
  if (!layers.length) return { x: 0, y: 0, w: 0, h: 0 };
  const boxes = layers.map(l => { const pos = opts.measureOnly ? (l.pos || measurePos(l)) : ensurePos(l); return { pos, h: tsEffectiveH(l, pos) }; });
  const minX = Math.min(...boxes.map(b => b.pos.x));
  const minY = Math.min(...boxes.map(b => b.pos.y));
  const maxX = Math.max(...boxes.map(b => b.pos.x + b.pos.w));
  const maxY = Math.max(...boxes.map(b => b.pos.y + b.h));
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

// Moves every selected layer by (dx, dy) and/or scales every layer's own
// position AND size by (sx, sy), all relative to `bounds`'s own top-left
// — the group's own resize handle, in effect: dragging W (or H, with the
// chain link scaling both together) grows or shrinks every member in
// place around the group's corner, instead of only ever being able to
// resize one layer at a time.
function tsTransformSelection(layers, bounds, { dx = 0, dy = 0, sx = 1, sy = 1 } = {}) {
  layers.forEach(l => {
    const p = ensurePos(l);
    const relX = p.x - bounds.x;
    const relY = p.y - bounds.y;
    p.x = Math.round(bounds.x + relX * sx + dx);
    p.y = Math.round(bounds.y + relY * sy + dy);
    if (sx !== 1) p.w = Math.max(4, Math.round(p.w * sx));
    if (sy !== 1 && p.h > 0) p.h = Math.max(4, Math.round(p.h * sy));
  });
}

// Detects two mousedowns on the SAME layer within 500ms — module-level
// state (not a per-div closure) on purpose: a re-render between the two
// clicks (renderPreview rebuilds every layer's DOM node from scratch)
// would otherwise throw away a closure-local timer along with the div it
// lived on, exactly the bug that made this not work at all before
// tsBeginDrag was changed to stop re-rendering an already-selected layer.
// Kept as its own mousedown listener rather than a native 'dblclick' or
// the 'click'-based wireDoubleClickSend helper — see the call site in
// renderPreview for why.
let tsLastLayerClickId = null;
let tsLastLayerClickAt = 0;
function tsHandleLayerDblClick(e, div, layer, onDouble = beginInlineTextEdit) {
  if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey) return;
  const now = Date.now();
  const isDouble = tsLastLayerClickId === layer.id && (now - tsLastLayerClickAt) < 500;
  tsLastLayerClickId = isDouble ? null : layer.id;
  tsLastLayerClickAt = isDouble ? 0 : now;
  if (isDouble) {
    // tsDecorateLayerEl's own mousedown listener (registered before this
    // one, same element/event) already ran tsBeginDrag for this exact
    // click, unconditionally — cancel that drag session before it can run
    // tsDragEnd's own re-render out from under the field this is about to
    // create and focus.
    tsCancelDrag();
    onDouble(div, layer, { x: e.clientX, y: e.clientY });
  }
}

function tsCancelDrag() {
  tsListenToDrag(false);
  document.documentElement.classList.remove('ts-rotating');
  tsDrag = null;
}

// In-place text editing for a 'custom'-binding text layer — see the
// tsHandleLayerDblClick call site in renderPreview. Turns the on-canvas div
// itself into the input, instead of the separate "Text" field in the props
// panel — that field still exists and stays in sync (renderProps() below),
// it's just no longer the ONLY way to change the words.
// The place in `div`'s words nearest a point on screen: the line the point is on wins, then the nearest letter along it,
// and the caret goes before or after that letter by which half was clicked. Measured on the letters themselves, so
// whatever is drawn over the words (handles, guides) cannot throw it off.
function tsCaretSpotAt(div, x, y) {
  const walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
  const r = document.createRange();
  let best = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let i = 0; i < node.length; i++) {
      r.setStart(node, i); r.setEnd(node, i + 1);
      for (const b of r.getClientRects()) {
        if (!b.width) continue;
        const dy = y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0;
        const dx = x < b.left ? b.left - x : x > b.right ? x - b.right : 0;
        const score = dy * 1000 + dx;
        if (!best || score < best.score) best = { score, node, offset: i + (x > b.left + b.width / 2 ? 1 : 0) };
      }
    }
  }
  return best;
}
// The words in a box as they were typed. A theme that shows capitals only draws them so; read as drawn they would be kept so.
function tsTypedWords(div) {
  const drawn = div.style.textTransform;
  div.style.textTransform = 'none';
  const words = div.innerText.replace(/\r/g, '').replace(/\n+$/, '');
  div.style.textTransform = drawn;
  return words;
}
// Ends the typing for a moment, its words kept, so the canvas can be drawn again. Call what it returns to go on typing where
// the caret was.
function tsPauseTyping() {
  const edit = tsActiveEdit;
  if (!edit) return () => {};
  const spot = tsHeldWords.spot(edit.div);
  edit.commit();
  return () => {
    const layer = activeLook?.layers.find(l => l.id === edit.layerId);
    const div = layer && tsStageEl()?.querySelector(`[data-layer-id="${CSS.escape(edit.layerId)}"]`);
    if (div) beginInlineTextEdit(div, layer, spot && { range: tsHeldWords.rangeIn(div, spot) });
  };
}
function beginInlineTextEdit(div, layer, at = null) {
  // A 'verse' layer in item mode is that specific slide's real lyric/text
  // line (backed by commitSlideText — see the wireDoubleClickSend call
  // site above), not a customText string on the layer itself. Everything
  // else (single-line customText) only applies to the
  // plain 'custom' case.
  // In a numbered theme each part of the slide's text is typed in its own place.
  const part = tsPartTyped(layer), isVerseSlide = !!part || (layer.binding === 'verse' && tsMode === 'item' && !!tsItemCtx);
  const slideText = () => (window.KairoService?.slidesFor?.(tsItemCtx.item) || [])[tsItemCtx.slideIndex]?.text || '';
  const original = isVerseSlide
    ? (part ? KairoNumbered.partsOf(slideText(), '', { song: tsItemCtx.item.type === 'song' })[part] : slideText())
    : (layer.customText || '');
  div.contentEditable = 'true';
  div.spellcheck = false;
  div.classList.add('ts-el-editing');
  // Plain text only — an uncontrolled contentEditable can pick up rich
  // HTML from a paste; both customText and a slide's own text are always
  // plain strings everywhere else they're read/written.
  const onPaste = (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text/plain');
    document.execCommand('insertText', false, text);
  };
  div.addEventListener('paste', onPaste);
  div.addEventListener('input', checkOverspill);
  // A box of its own words grows with them, downwards; it never cuts them or lets them out.
  const grows = layer.binding === 'custom' && layer.pos?.h > 0 && !layer.scroll?.enabled;
  if (grows) Object.assign(div.style, { minHeight: div.style.height, height: 'auto' });
  div.addEventListener('input', tsPaintBleed);   // the frame keeps to the words
  // Empty words show a placeholder, which is not words to type into.
  if ((isVerseSlide && part) || !original) div.textContent = original;
  const before = tsTypedWords(div);
  div.focus();
  // Caret at the end, not a select-all — highlighting the whole line on
  // entry looked wrong (a jagged per-wrapped-line block, not a clean box)
  // and meant a single stray keystroke could wipe the entire line. Click
  // or arrow to reposition, the same as opening any other text field.
  // Opened by a click: the caret goes where it landed, in the words, as in any text editor.
  let range = null;
  if (at?.range) range = at.range;
  else if (at && typeof at.x === 'number') {
    const spot = tsCaretSpotAt(div, at.x, at.y);
    if (spot) { range = document.createRange(); range.setStart(spot.node, spot.offset); range.collapse(true); }
  }
  if (!range) { range = document.createRange(); range.selectNodeContents(div); range.collapse(false); }
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);

  let settled = false;
  const commit = () => {
    if (settled) return;
    settled = true;
    // Going to the panel beside it is part of the same edit: what is being clicked there stays, and so does the highlight.
    const toPanel = tsHeldWords.keep(div, layer);
    tsActiveEdit = null;
    div.removeEventListener('paste', onPaste);
    div.contentEditable = 'false';
    div.classList.remove('ts-el-editing');
    const tallNow = Math.round(div.offsetHeight / tsStageEl().clientHeight * TS_DESIGN_H);
    const words = tsTypedWords(div), fresh = tsFreshTextId === layer.id;
    if (words === before && !fresh) {
      renderPreview();   // looked at, not changed: nothing to save
    } else if (isVerseSlide) {
      // A slide's own text is legitimately multi-line (2+ lines per slide
      // is normal — see the "Lines per slide" delimiter), so line breaks
      // are kept, not collapsed. Writes back through the exact same
      // commitSlideText the Flow view's own editable field already uses —
      // a second SURFACE for that one mechanism, not a parallel one.
      const slides = window.KairoService?.slidesFor?.(tsItemCtx.item) || [];
      const slide = slides[tsItemCtx.slideIndex];
      if (slide) {
        settleItemEdits();
        window.KairoService?.commitSlideText?.(tsItemCtx.item, tsItemCtx.slideIndex, slide, part ? KairoNumbered.withPart(slide.text || '', part, words) : words);
        recordItemChange();
      }
      window.KairoService?.refreshThumbnails?.();
      renderPreview();
    } else {
      // Line breaks are meant: every output keeps them.
      const typed = words.trim(), untyped = !typed || typed === TS_TEXT_PLACEHOLDER;
      if (fresh && untyped && !toPanel) {
        // A text box made and left as it was comes away again. It was never saved, so there is nothing to undo.
        tsFreshTextId = null;
        activeLook.layers = activeLook.layers.filter(l => l !== layer);
        if (activeLayer === layer) activeLayer = null;
        renderLayersList(); renderPreview(); renderProps();
        return;
      }
      if (grows && tallNow > layer.pos.h + 2) layer.pos.h = tallNow;   // a pixel over is the screen's rounding, not more words
      layer.customText = typed;
      // One typed in is named after its words, as in image editors.
      if (fresh && !untyped) {
        tsFreshTextId = null;
        const name = typed.replace(/\s+/g, ' '), nameField = document.querySelector('#ts-props-col input[placeholder="Layer name"]');
        layer.name = name.length > 28 ? name.slice(0, 27).trimEnd() + '…' : name;
        if (nameField) nameField.value = layer.name;   // the panel being used isn't drawn again
      }
      up();
    }
    if (!toPanel) renderProps();
  };
  // Registered so every OTHER entry point that starts a new selection/drag
  // (tsDecorateLayerEl, tsBeginDrag) can force this to commit first — see
  // tsCommitActiveEdit and the comment on tsActiveEdit's declaration for
  // why the blur event below can't be relied on alone.
  tsActiveEdit = { layerId: layer.id, commit, div };
  div.addEventListener('blur', commit, { once: true });
  div.addEventListener('keydown', (e) => {
    // Escape/Enter here must never reach the DOCUMENT-level handlers that
    // also listen for them (Escape closes the whole Theme Studio/Full-
    // scale edit modal — see the keydown listener near closeThemeStudio/
    // closeItemStyleEditor). Without stopping it, exiting an edit with
    // Escape correctly committed/cancelled the text AND, in the same
    // keystroke, closed the entire editor out from under it — which reads
    // exactly like "the edit didn't save", since the panel vanishes before
    // there's any chance to see it did.
    // Escape finishes and keeps the words; Undo takes them back.
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); commit(); return; }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); e.stopPropagation(); window.getSelection().selectAllChildren(div); return; }   // the words, never the layers
    // Return is a new line in every box; ⌘ or Ctrl with it, or the number pad's Enter, finishes.
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault(); e.stopPropagation();
    if (e.metaKey || e.ctrlKey || e.code === 'NumpadEnter') commit();
    else document.execCommand('insertLineBreak');
  });
}
