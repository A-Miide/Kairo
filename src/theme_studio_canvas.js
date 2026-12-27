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

const TS_SNAP_TOLERANCE = 14; // design px — same feel as the old center-only snap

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
function tsSnapTargetsX(excludeId) {
  const targets = [...TS_BREAKPOINT_FRACTIONS.map(f => f * TS_DESIGN_W), ...tsGuideSnapTargets('vertical')];
  (activeLook?.layers || []).forEach(l => {
    if (l.id === excludeId || !l.pos || l.visible === false) return;
    targets.push(l.pos.x, l.pos.x + l.pos.w, l.pos.x + l.pos.w / 2);
  });
  return targets;
}
function tsSnapTargetsY(excludeId) {
  const targets = [...TS_BREAKPOINT_FRACTIONS.map(f => f * TS_DESIGN_H), ...tsGuideSnapTargets('horizontal')];
  (activeLook?.layers || []).forEach(l => {
    if (l.id === excludeId || !l.pos || l.visible === false) return;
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

function tsBeginDrag(e, layer, mode, dir) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  // Covers resize handles, which call this directly (bypassing
  // tsDecorateLayerEl's own mousedown) — grabbing a DIFFERENT layer's
  // handle while one is being edited must still commit that edit first.
  tsCommitActiveEdit(layer.id);
  // Option/Alt+drag duplicates first, then drags the copy — same gesture
  // as in other design tools. Duplicates the WHOLE current
  // selection when dragging a layer that's already part of one, otherwise
  // just this one layer. The clone starts stacked exactly on top of its
  // original (same position/layout-preset either way — deepClone copies
  // `pos` too, or its absence) and this same drag gesture continues on
  // it, so the very next mousemove pulls it away from the original.
  if (e.altKey && mode === 'move') {
    const toDuplicate = (multiSelectedLayerIds.size && multiSelectedLayerIds.has(layer.id))
      ? tsSelectedLayers() : [layer];
    const clones = toDuplicate.map((l, i) => {
      const clone = deepClone(l);
      clone.id = `layer-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`;
      return clone;
    });
    activeLook.layers.push(...clones);
    layer = clones[toDuplicate.indexOf(layer)];
    multiSelectedLayerIds = clones.length > 1 ? new Set(clones.map(c => c.id)) : new Set();
    activeLayer = layer;
    renderLayersList();
    renderProps();
    renderPreview();
    if (tsMode === 'item') tsSave();
  }
  // renderPreview() tears down and rebuilds every layer's DOM element from
  // scratch — only actually needed here when the SELECTION changes (a
  // freshly-selected layer has no resize handles in the DOM yet). Calling
  // it unconditionally on every mousedown, including a second click on a
  // layer that's already selected, was destroying that exact element mid-
  // gesture — which silently broke double-click-to-edit (beginInlineTextEdit/
  // wireDoubleClickSend): the SECOND click's mousedown fired first, wiped
  // out the div the first click's listener lived on, and replaced it with a
  // brand-new element whose own double-click timer had never seen a first
  // click at all, so the two clicks could never be recognized as a pair.
  if (activeLayer !== layer) { activeLayer = layer; renderLayersList(); renderProps(); renderPreview(); }
  const stage = tsStageEl();
  if (!stage) return;
  // Moving or resizing a layer that follows another places it yourself: it keeps the spot it's showing
  // at, and stops following. Only once the pointer really drags (tsDragMove), never on a click that
  // just selects it: selecting must not move anything.
  let followY = null;
  if (layer.follows) {
    const el = stage.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
    const top = el ? parseFloat(el.style.top) : NaN;
    if (layer.pos && Number.isFinite(top)) followY = Math.round(top / 100 * TS_DESIGN_H);
  }
  const pos = ensurePos(layer);
  // Moving (not resizing — group-resize isn't supported) a layer that's
  // part of the current multi-selection drags every OTHER selected layer
  // along with it, by the same delta. Each one's own starting position is
  // captured up front (ensurePos forces free-canvas positioning for any
  // that were still on a layout preset) so the whole group tracks the
  // cursor together regardless of where each one started from.
  const group = mode === 'move'
    ? tsSelectedLayers().filter(l => l !== layer).map(l => ({ layer: l, start: { ...ensurePos(l), ...tsDrawnBox(l) } }))
    : [];
  tsDrag = {
    layer, mode, dir: dir || 'se', followY,
    startX: e.clientX, startY: e.clientY,
    start: { ...pos, ...tsDrawnBox(layer), ...(followY != null ? { y: followY } : {}) },
    stageRect: stage.getBoundingClientRect(),
    group,
    // A corner scales a text layer's type with its box (see tsDragMove).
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
    tsDrag.armed = true;
    // The rotate cursor for the whole turn, wherever the pointer goes.
    document.documentElement.classList.add('ts-rotating');
  }
  document.addEventListener('mousemove', tsDragMove);
  document.addEventListener('mouseup', tsDragEnd);
}

function tsBeginGroupScale(e, dir) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const layers = tsSelectedLayers();
  const stage = tsStageEl();
  if (layers.length < 2 || !stage) return;
  const bounds = tsGroupBounds(layers);
  tsDrag = {
    mode: 'group-scale', dir, layer: layers[0],
    startX: e.clientX, startY: e.clientY, stageRect: stage.getBoundingClientRect(),
    bounds, items: layers.map(l => ({ layer: l, pos: { ...l.pos }, font: l.font ? { ...l.font } : null })),
  };
  document.addEventListener('mousemove', tsDragMove);
  document.addEventListener('mouseup', tsDragEnd);
}

function tsDragMove(e) {
  if (!tsDrag) return;
  // Every mousedown on a draggable layer starts a drag session, even the
  // second click of a double-click — real hands never hold the exact same
  // pixel between two clicks, so that sub-pixel jitter was being applied
  // as an actual position change (a visible flicker/shift) right as
  // beginInlineTextEdit was about to take over. A small dead zone (screen
  // px, before any TS_DESIGN_W/H scaling) means a click — or a double-
  // click — never nudges the layer; a real drag still starts the instant
  // it crosses this, same threshold every design tool uses to tell "click"
  // from "drag" apart.
  if (!tsDrag.armed) {
    if (Math.hypot(e.clientX - tsDrag.startX, e.clientY - tsDrag.startY) < 3) return;
    tsDrag.armed = true;
    if (tsDrag.followY != null) {
      tsDrag.layer.pos.y = tsDrag.followY;
      delete tsDrag.layer.follows;
      tsDrag.followY = null;
      renderProps();
    }
  }
  const { layer, mode, start, stageRect } = tsDrag;
  const dx = (e.clientX - tsDrag.startX) / stageRect.width  * TS_DESIGN_W;
  const dy = (e.clientY - tsDrag.startY) / stageRect.height * TS_DESIGN_H;
  if (mode === 'group-scale') {
    // A multi-selection's own corner: everything in it scales together from
    // the opposite corner — positions, sizes and type sizes — like dragging
    // the corner of a group in other design tools.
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
    tsSnapGuides = { x: null, y: null };
    tsScheduleDragRender(layer);
    return;
  }
  const xTargets = tsSnapTargetsX(layer.id);
  const yTargets = tsSnapTargetsY(layer.id);
  let snappedX = null, snappedY = null;

  if (mode === 'move') {
    let nx = Math.round(start.x + dx);
    let ny = Math.round(start.y + dy);
    const eh = tsEffectiveH(layer, layer.pos);

    // Left edge, center, and right edge are all candidate snap points while
    // moving — whichever is closest to a target wins ("smart
    // guides"), not just the box's center like the old behavior.
    const xBest = tsBestSnap([
      { edge: nx, offset: 0 },
      { edge: nx + start.w / 2, offset: -start.w / 2 },
      { edge: nx + start.w, offset: -start.w },
    ], xTargets, TS_SNAP_TOLERANCE);
    if (xBest) { nx = Math.round(xBest.snap + xBest.offset); snappedX = xBest.snap; }

    const yBest = tsBestSnap([
      { edge: ny, offset: 0 },
      { edge: ny + eh / 2, offset: -eh / 2 },
      { edge: ny + eh, offset: -eh },
    ], yTargets, TS_SNAP_TOLERANCE);
    if (yBest) { ny = Math.round(yBest.snap + yBest.offset); snappedY = yBest.snap; }

    layer.pos.x = nx; layer.pos.y = ny;

    // Carry the rest of the multi-selection along by the SAME final delta
    // (post-snap, so the whole group still snaps together as one unit
    // rather than each member re-snapping independently against the
    // others' new positions).
    if (tsDrag.group.length) {
      const appliedDx = nx - start.x;
      const appliedDy = ny - start.y;
      tsDrag.group.forEach(({ layer: gl, start: gs }) => {
        gl.pos.x = Math.round(gs.x + appliedDx);
        gl.pos.y = Math.round(gs.y + appliedDy);
      });
    }
  } else if (mode === 'rotate') {
    // Round the centre, like any design tool: the angle follows the pointer;
    // Shift steps in 15°, and it settles onto 0/45/90… when within 3°.
    const a = Math.atan2(e.clientY - tsDrag.cy, e.clientX - tsDrag.cx) * 180 / Math.PI;
    let r = tsDrag.startRot + (a - tsDrag.startAngle);
    if (e.shiftKey) r = Math.round(r / 15) * 15;
    else { const near = Math.round(r / 45) * 45; if (Math.abs(r - near) < 3) r = near; }
    r = ((((r + 180) % 360) + 360) % 360) - 180;
    layer.rotation = Math.round(r);
  } else {
    // Resize from whichever handle was grabbed, the way an artboard
    // does it: the point opposite the handle stays put; a corner scales a
    // picture or shape with its proportions kept; a text box's corner or side
    // only sizes the box (⌘ on a corner scales the type too). A side handle stretches one
    // dimension (a text box just gets wider or narrower and re-wraps). Shift
    // frees a corner; Alt/Option resizes from the centre. A rotated layer
    // resizes along its own sides: the pointer's movement is measured in the
    // layer's axes, and the anchor is held in place in the canvas's.
    const d = tsDrag.dir;
    const MIN_W = 40, MIN_H = 24;
    const baseH = start.h > 0 ? start.h : tsEffectiveH(layer, start);
    const sx = d.includes('e') ? 1 : d.includes('w') ? -1 : 0;
    const sy = d.includes('s') ? 1 : d.includes('n') ? -1 : 0;
    const rot = (layer.rotation || 0) * Math.PI / 180;
    const cos = Math.cos(rot), sin = Math.sin(rot);
    const lx = dx * cos + dy * sin;
    const ly = -dx * sin + dy * cos;
    const k = e.altKey ? 2 : 1;
    // A text box's corner sizes the box; the type keeps its size (⌘ or Ctrl scales both together).
    const corner = sx !== 0 && sy !== 0;
    const scalesType = layer.type === 'text' && corner && (e.metaKey || e.ctrlKey);
    const proportional = corner && (layer.type === 'text' ? scalesType : !e.shiftKey);
    let nw = sx ? start.w + sx * lx * k : start.w;
    let nh = sy ? baseH + sy * ly * k : baseH;
    if (proportional) {
      // How far the corner moved along the box's own diagonal.
      const diag = Math.hypot(start.w, baseH) || 1;
      const along = (sx * lx * start.w + sy * ly * baseH) / diag;
      const scale = Math.max(MIN_W / start.w, 1 + (along * k) / diag);
      const aspect = layer.type === 'image' && layer.naturalW && layer.naturalH && layer.fit !== 'fill' ? layer.naturalW / layer.naturalH : start.w / baseH;
      nw = start.w * scale;
      nh = nw / aspect;
    }
    nw = Math.max(MIN_W, nw);
    nh = Math.max(MIN_H, nh);

    // The anchor (opposite point, or the centre with Alt) stays where it was.
    const c0x = start.x + start.w / 2, c0y = start.y + baseH / 2;
    const ax0 = e.altKey ? 0 : -sx * start.w / 2, ay0 = e.altKey ? 0 : -sy * baseH / 2;
    const ax1 = e.altKey ? 0 : -sx * nw / 2, ay1 = e.altKey ? 0 : -sy * nh / 2;
    const wx = c0x + ax0 * cos - ay0 * sin, wy = c0y + ax0 * sin + ay0 * cos;
    let nx = wx - (ax1 * cos - ay1 * sin) - nw / 2;
    let ny = wy - (ax1 * sin + ay1 * cos) - nh / 2;

    // Snap the dragged edge(s) onto guides — for a straight, free stretch
    // only (snapping one edge of a proportional scale would bend it).
    if (!rot && !proportional && !e.altKey) {
      if (sx > 0) {
        const snap = tsClosestSnap(nx + nw, xTargets, TS_SNAP_TOLERANCE);
        if (snap != null) { nw = snap - nx; snappedX = snap; }
      } else if (sx < 0) {
        const right = start.x + start.w;
        const snap = tsClosestSnap(nx, xTargets, TS_SNAP_TOLERANCE);
        if (snap != null) { nx = snap; nw = right - snap; snappedX = snap; }
      }
      if (sy > 0) {
        const snap = tsClosestSnap(ny + nh, yTargets, TS_SNAP_TOLERANCE);
        if (snap != null) { nh = snap - ny; snappedY = snap; }
      } else if (sy < 0) {
        const bottom = start.y + baseH;
        const snap = tsClosestSnap(ny, yTargets, TS_SNAP_TOLERANCE);
        if (snap != null) { ny = snap; nh = bottom - snap; snappedY = snap; }
      }
    }

    if (scalesType && tsDrag.startFont) {
      const scale = nw / start.w;
      layer.font.size = Math.max(6, Math.round(tsDrag.startFont.size * scale));
      layer.font.letterSpacing = +(tsDrag.startFont.letterSpacing * scale).toFixed(2);
    }
    layer.pos.x = Math.round(nx);
    layer.pos.y = Math.round(ny);
    layer.pos.w = Math.round(nw);
    // An auto-height text box stays auto unless it's stretched vertically.
    layer.pos.h = start.h > 0 || (sy && !(layer.type === 'text' ? sx : proportional)) ? Math.round(nh) : 0;
  }
  tsSnapGuides = { x: snappedX, y: snappedY };
  // The position/size math above runs synchronously on every mousemove (it
  // has to — each event's numbers depend on that exact cursor position),
  // but the render it feeds was ALSO running synchronously on every one of
  // those events — a full teardown-and-rebuild of every layer's DOM node
  // and every listener on it, dozens of times a second during a fast drag.
  // That's the "wonky corner controls" feeling: the browser can't keep a
  // full canvas rebuild pinned to every mousemove, so the handle visibly
  // lags and stutters behind the actual cursor. Coalescing to one render
  // per animation frame (still picks up whichever mousemove was most
  // recent when the frame paints) fixes the visual lag without touching
  // the drag math itself.
  tsScheduleDragRender(layer);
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
  document.removeEventListener('mousemove', tsDragMove);
  document.removeEventListener('mouseup', tsDragEnd);
  document.documentElement.classList.remove('ts-rotating');
  if (tsDrag) {
    tsDrag = null;
    tsSnapGuides = { x: null, y: null };
    renderProps();
    renderPreview();
    // A move/resize drag never called scheduleThemeAutosave() in THEME mode
    // (only item mode did) — every other kind of edit (color, font, a
    // slider) checkpoints itself via up()/tsSave(), but the mutation a drag
    // makes happens entirely inside tsDragMove, with nothing calling tsSave()
    // once the gesture ends. Real, reported consequence: "sometimes when I
    // resize something, undo doesn't work" — the resize itself was never
    // pushed to themeUndoStack, so undo had nothing to revert TO; it only
    // *seemed* to work intermittently when some LATER, properly-checkpointed
    // edit's snapshot happened to capture the state right after an untracked
    // resize, and undoing THAT edit coincidentally looked like it also
    // undid something, while the resize itself silently stuck around. Was
    // previously deliberately left alone here as "out of scope" for an
    // earlier, narrower plan — the owner's own report supersedes that.
    // tsSave() already routes correctly by mode (item vs theme), matching
    // every other mutation's own call site.
    tsSave();
  }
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
    // Shift/Cmd/Ctrl+click toggles this layer into the multi-selection
    // instead of replacing it — the standard modifier across every design
    // tool. Never starts a drag by
    // itself; a plain click-and-drag right after is a separate gesture.
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      e.preventDefault(); e.stopPropagation();
      tsToggleMultiSelect(layer);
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
  const CORNER_RESIZE_R = 7; // px — the visible dot's own radius
  const cornerDist = (h, e) => {
    const r = h.getBoundingClientRect();
    return Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
  };
  ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].forEach(dir => {
    const h = document.createElement('div');
    h.className = `ts-handle ts-handle-${dir}`;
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
  // Locked layers are never moved, nudged, resized or aligned.
  if (multiSelectedLayerIds.size) {
    return (activeLook.layers || []).filter(l => multiSelectedLayerIds.has(l.id) && !l.locked);
  }
  return activeLayer && !activeLayer.locked ? [activeLayer] : [];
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
  document.removeEventListener('mousemove', tsDragMove);
  document.removeEventListener('mouseup', tsDragEnd);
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
function beginInlineTextEdit(div, layer, at = null) {
  // A 'verse' layer in item mode is that specific slide's real lyric/text
  // line (backed by commitSlideText — see the wireDoubleClickSend call
  // site above), not a customText string on the layer itself. Everything
  // else (single-line customText, revert-on-Escape) only applies to the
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
  // An empty slide shows a placeholder, which is not words to type into.
  if (isVerseSlide && (part || !original)) div.textContent = original;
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
    if (isVerseSlide) {
      // A slide's own text is legitimately multi-line (2+ lines per slide
      // is normal — see the "Lines per slide" delimiter), so line breaks
      // are kept, not collapsed. Writes back through the exact same
      // commitSlideText the Flow view's own editable field already uses —
      // a second SURFACE for that one mechanism, not a parallel one.
      const slides = window.KairoService?.slidesFor?.(tsItemCtx.item) || [];
      const slide = slides[tsItemCtx.slideIndex];
      if (slide) {
        settleItemEdits();
        window.KairoService?.commitSlideText?.(tsItemCtx.item, tsItemCtx.slideIndex, slide, part ? KairoNumbered.withPart(slide.text || '', part, div.innerText) : div.innerText);
        recordItemChange();
      }
      window.KairoService?.refreshThumbnails?.();
      renderPreview();
    } else {
      // Line breaks are meant: every output keeps them.
      layer.customText = div.innerText.replace(/\r\n/g, '\n').trim();
      up();
      // A text box made and left as it was comes away again; one typed in is
      // named after its words — both as in image editors.
      const untyped = !layer.customText || layer.customText === TS_TEXT_PLACEHOLDER;
      if (tsFreshTextId === layer.id && !(toPanel && untyped)) {
        tsFreshTextId = null;
        if (untyped) { deleteLayer(layer); return; }
        const words = layer.customText.replace(/\s+/g, ' '), nameField = document.querySelector('#ts-props-col input[placeholder="Layer name"]');
        layer.name = words.length > 28 ? words.slice(0, 27).trimEnd() + '…' : words;
        if (nameField) nameField.value = layer.name;   // the panel being used isn't drawn again
        renderLayersList();
      }
    }
    if (!toPanel) renderProps();
  };
  const cancel = () => {
    if (settled) return;
    settled = true;
    tsActiveEdit = null;
    div.removeEventListener('paste', onPaste);
    div.contentEditable = 'false';
    div.classList.remove('ts-el-editing');
    if (!isVerseSlide) layer.customText = original;
    if (tsFreshTextId === layer.id) { tsFreshTextId = null; deleteLayer(layer); return; }
    renderPreview();
    renderProps();
  };
  // Registered so every OTHER entry point that starts a new selection/drag
  // (tsDecorateLayerEl, tsBeginDrag) can force this to commit first — see
  // tsCommitActiveEdit and the comment on tsActiveEdit's declaration for
  // why the blur event below can't be relied on alone.
  tsActiveEdit = { layerId: layer.id, commit };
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
    if (isVerseSlide) {
      // Matches the Flow view's own contentEditable convention exactly
      // (renderFlowView/commitSlideText): plain Enter is a new line on
      // THIS slide, not a commit — there's no single-line assumption for
      // real lyric text. Escape commits and exits; there's no "revert" for
      // multi-line text here either, same as the Flow view.
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); commit(); }
      return;
    }
    // Shift+Enter is a new line in the box; Enter alone finishes.
    if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); e.stopPropagation(); document.execCommand('insertLineBreak'); }
    else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); div.blur(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); div.removeEventListener('blur', commit); cancel(); }
  });
}
