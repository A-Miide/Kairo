// ── Render layers list ────────────────────────────────────────────────────
// Whether `layer` is an item/slide-specific layer the operator added in
// Full-scale edit — i.e. it has no id match in the item's actual base theme
// — as opposed to a real theme layer (text, always overridable per-slide;
// background/image, fixed and read-only per-slide). Only meaningful in item
// mode; always false in theme mode, where every layer belongs to the theme.
function isItemCustomLayer(layer) {
  if (tsMode !== 'item' || !tsItemCtx) return false;
  return !(tsItemCtx.baseLook.layers || []).some(l => l.id === layer.id);
}

// Shared by the layers-list row's own delete button and the keyboard
// Delete/Backspace shortcut (see the keydown handler near selectAllLayers)
// so there's one implementation of "can this layer even be deleted" instead
// of two that could drift. Same guard as the button always had: the base
// canvas background never goes (every theme needs one), and in item mode
// only this slide's own custom layers can be removed, never a theme layer.
function deleteLayer(layer) {
  if (!layer) return;
  const isBg = layer.type === 'background' && !layer.pos;
  const isCustom = isItemCustomLayer(layer);
  if (isBg) return;
  // A theme's layer can't leave the theme from one slide: Delete hides it on this slide only.
  if (tsMode === 'item' && !isCustom) {
    if (layer.visible === false) return;
    layer.visible = false;
    if (activeLayer?.id === layer.id) activeLayer = null;
    renderLayersList(); renderPreview(); renderProps();
    tsSave();
    toast('Removed from this slide. Its eye in Layers brings it back.', 'success');
    return;
  }
  const wasActive = activeLayer?.id === layer.id;
  const idx = activeLook.layers.findIndex(l => l.id === layer.id);
  activeLook.layers = activeLook.layers.filter(l => l.id !== layer.id);
  // Auto-select whatever's left in its place — deleting used to just drop
  // the selection entirely, leaving the props panel empty until the
  // operator clicked something again. Whatever now sits at the deleted
  // layer's own index IS "the next one" (everything after it shifted up
  // one slot); falls back to the new last layer if it was the last one,
  // or null once the list is genuinely empty.
  if (wasActive) {
    activeLayer = activeLook.layers[Math.min(idx, activeLook.layers.length - 1)] || null;
  }
  renderLayersList();
  renderPreview();
  renderProps();
  if (tsMode === 'item') tsSave(); else scheduleThemeAutosave();
}

// The selected layer's blend mode and opacity, above the layer list — where
// design editors keep them: Blend (the usual modes, in their
// groups), then Opacity (a draggable name and the exact %). The
// canvas has nothing under it to blend with, so it shows Opacity alone.
// Rebuilt only when the selection changes, so typing in it is
// never torn down midway; otherwise its values just follow.
function renderLayerAppearance() {
  const host = document.getElementById('ts-layer-appearance');
  if (!host) return;
  const layer = activeLook && !multiSelectedLayerIds.size ? activeLayer : null;
  host.classList.toggle('hidden', !layer);
  if (!layer) { host.innerHTML = ''; delete host.dataset.layerId; return; }
  const whole = layer.type === 'pp' ? 1 : 100;   // an imported layer keeps its opacity as 0 to 1
  if (host.dataset.layerId === layer.id && host.firstChild) {
    const sel = host.querySelector('select');
    if (sel) sel.value = layer.blendMode || 'Normal';
    host.querySelectorAll('input').forEach(i => { if (document.activeElement !== i) i.value = Math.round((layer.opacity ?? whole) / whole * 100); });
    return;
  }
  host.innerHTML = '';
  host.dataset.layerId = layer.id;
  if (layer !== baseBgLayer()) {
    const sel = document.createElement('select');
    sel.className = 'ts-select';
    BLEND_MODE_GROUPS.forEach((group, gi) => {
      if (gi) sel.add(Object.assign(new Option('──────────', ''), { disabled: true }));
      group.forEach(([name]) => sel.add(new Option(name, name, false, (layer.blendMode || 'Normal') === name)));
    });
    sel.addEventListener('change', () => { setLayerBlend(layer, sel.value); });
    host.appendChild(prop('Blend', sel));
  }
  host.appendChild(fieldRow([numField('Opacity', Math.round((layer.opacity ?? whole) / whole * 100), {
    min: 0, max: 100, unit: '%', onChange: v => { layer.opacity = (v ?? 100) / 100 * whole; up(); },
  })]));
}
// Normal is no blend mode at all, so a layer without one stays as it was.
function setLayerBlend(layer, mode) {
  if (!mode || mode === 'Normal') delete layer.blendMode; else layer.blendMode = mode;
  up();
  renderLayerAppearance();
}

function renderLayersList() {
  const el = document.getElementById('ts-layers-list');
  if (!el) return;
  el.innerHTML = '';
  renderLayerAppearance();
  if (!activeLook) return;
  // Render in reverse so background is at bottom visually (like PP). Used
  // to filter to text-only (+ custom layers) in item mode, from back when
  // a base theme's own background/image had no drag/resize wiring there
  // at all (nothing to show them for) — now that those persist properly
  // per-slide too (see writeItemSlideStyleFromSynthetic/buildSyntheticLook
  // and tsDecorateLayerEl's call sites), every layer belongs in this list
  // in item mode exactly the same as theme mode, or "the background isn't
  // editable" just moves one step over into "the background isn't even
  // visible in Layers to select".
  const rev = [...activeLook.layers].reverse();
  rev.forEach(layer => {
    const row = document.createElement('div');
    row.className = 'ts-layer-row' + (layer.id === activeLayer?.id ? ' active' : '') + (multiSelectedLayerIds.has(layer.id) ? ' multi-selected' : '');
    row.dataset.layerId = layer.id;

    const isText = layer.type === 'text';
    const isBg   = layer.type === 'background' && !layer.pos;   // base canvas only

    // Visibility icon. The dimmed state uses 'is-off', NOT the app-wide
    // 'hidden' utility class (display:none !important) — that collision
    // used to make the toggle button itself vanish the moment a layer was
    // switched off, leaving no way to turn it back on.
    // The canvas is the artboard, and its eye is the transparency switch (as in design tools): on = opaque, off = clear, so no
    // full-screen background paints and a video mixer can key the output out.
    if (isBg) layer.visible = true;
    const canvasOn = isBg ? layer.fill !== 'transparent' : layer.visible;
    const visBtn = document.createElement('button');
    visBtn.className = 'ts-layer-vis' + (canvasOn ? '' : ' is-off');
    visBtn.title = isBg ? (canvasOn ? 'Make the canvas transparent' : 'Make the canvas opaque') : (layer.visible ? 'Hide' : 'Show');
    visBtn.innerHTML = canvasOn
      ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`
      : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;
    visBtn.addEventListener('click', e => {
      e.stopPropagation();
      if (isBg) {
        layer.fill = layer.fill === 'transparent' ? 'none' : 'transparent';
        renderLayersList();
        renderPreview();
        if (tsMode === 'item') tsSave(); else scheduleThemeAutosave();
        return;
      }
      layer.visible = !layer.visible;
      renderLayersList();
      renderPreview();
      // Pre-existing gap in theme mode: visibility toggles never called
      // scheduleThemeAutosave() either — out of scope to fix here (see
      // plan's "don't touch theme mode's behavior" note). Item mode needs
      // this, though — it's how a slide's visible:false override gets set.
      if (tsMode === 'item') tsSave();
    });

    // Type icon
    const typeIcon = document.createElement('div');
    typeIcon.className = 'ts-layer-type-icon';
    typeIcon.textContent = layer.type === 'pp' ? (layer.text && layer.binding !== 'none' ? 'T' : layer.fill && layer.fill.media ? '▣' : '◆')
                         : layer.type === 'image' ? '▣'
                         : layer.type === 'image-cycle' ? '▤'
                         : layer.type === 'motion' ? '✺'
                         : layer.type === 'videozone' ? '▶'
                         : layer.type === 'contentzone' ? '▤'
                         : layer.type === 'slidezone' ? '▤'
                         : layer.type === 'mediazone' ? '▣'
                         : layer.type === 'timerzone' ? '◷'
                         : layer.type === 'background' ? '■'
                         : 'T';

    // Name
    const name = Object.assign(document.createElement('div'), { className: 'ts-layer-name', textContent: layer.name, title: isBg ? '' : 'Double-click to rename' });
    if (!isBg) renameOnDoubleClick(name, () => startRenamingLayer(layer.id));

    // Delete (text layers only)
    const delBtn = document.createElement('button');
    delBtn.className = 'ts-layer-del';
    delBtn.title = 'Delete layer';
    delBtn.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;
    // No add/delete/reorder of a theme's own layers in item mode — an
    // override slide can only ever restyle EXISTING theme layers, never
    // restructure the theme's layer stack. A custom layer the operator
    // added to this slide is the exception — it's the operator's own, not
    // the theme's, so it can be deleted here.
    const isCustom = isItemCustomLayer(layer);
    if (isBg || (tsMode === 'item' && !isCustom)) delBtn.style.display = 'none';
    delBtn.addEventListener('click', e => {
      e.stopPropagation();
      deleteLayer(layer);
    });

    // Drag handle — reordering changes paint order (top of the list paints
    // last / in front, matching how the rows are shown). Works in item mode
    // too — every layer shows as a row there now (see the note above where
    // the old text-only filter used to live), and any reorder there is
    // persisted per-slide via __layerOrder (see writeItemSlideStyleFromSynthetic/
    // buildSyntheticLook) rather than touching the theme's own order.
    // The canvas is the artboard: always at the bottom, never dragged — a lock
    // where its grip would be (2026-10-01: "canvas should always be locked in
    // the layer panel, users shouldn't be able to turn off or reorder the
    // canvas").
    const grip = document.createElement('div');
    grip.className = 'ts-layer-grip' + (isBg ? ' is-locked' : '');
    grip.title = isBg ? 'The canvas stays at the bottom — it\'s the artboard' : 'Drag to reorder';
    grip.innerHTML = isBg
      ? `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`
      : window.KairoUI.icon('grip', 11);

    // The padlock: shown on a locked layer, and on hover for the rest.
    const lockBtn = document.createElement('button');
    lockBtn.type = 'button';
    lockBtn.className = 'ts-layer-lock' + (layer.locked ? ' is-on' : '');
    lockBtn.title = window.KairoShortcuts.platformText(layer.locked ? 'Unlock (⇧⌘L)' : 'Lock: the canvas leaves it alone (⇧⌘L)', window.KairoShortcuts.isMac());
    lockBtn.setAttribute('aria-label', `${layer.locked ? 'Unlock' : 'Lock'} ${layer.name || 'layer'}`);
    lockBtn.setAttribute('aria-pressed', String(!!layer.locked));
    lockBtn.innerHTML = layer.locked ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>' : '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/></svg>';
    if (isBg) lockBtn.style.visibility = 'hidden';
    lockBtn.addEventListener('click', e => { e.stopPropagation(); if (!isBg) setLayersLocked([layer], !layer.locked); });

    row.appendChild(grip);
    row.appendChild(visBtn);
    row.appendChild(lockBtn);
    row.appendChild(typeIcon);
    row.appendChild(name);
    row.appendChild(delBtn);

    row.draggable = !isBg;
    row.addEventListener('dragstart', (e) => {
      if (isBg) { e.preventDefault(); return; }
      tsDragLayerId = layer.id;
      row.classList.add('ts-layer-dragging');
      e.dataTransfer.effectAllowed = 'move';
      // Firefox requires data to be set for a drag to start.
      try { e.dataTransfer.setData('text/plain', layer.id); } catch {}
    });
    row.addEventListener('dragend', () => {
      tsDragLayerId = null;
      document.querySelectorAll('.ts-layer-row').forEach(r =>
        r.classList.remove('ts-layer-dragging', 'ts-layer-drop-before', 'ts-layer-drop-after'));
    });
    row.addEventListener('dragover', (e) => {
      if (!tsDragLayerId || tsDragLayerId === layer.id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const r = row.getBoundingClientRect();
      // Onto the canvas row: always just above it — nothing goes under the artboard.
      const after = !isBg && (e.clientY - r.top) > r.height / 2;
      row.classList.toggle('ts-layer-drop-after', after);
      row.classList.toggle('ts-layer-drop-before', !after);
    });
    row.addEventListener('dragleave', () => {
      row.classList.remove('ts-layer-drop-before', 'ts-layer-drop-after');
    });
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      const after = row.classList.contains('ts-layer-drop-after');
      row.classList.remove('ts-layer-drop-before', 'ts-layer-drop-after');
      reorderLayer(tsDragLayerId, layer.id, after);
    });

    row.addEventListener('click', (e) => {
      tsCommitActiveEdit(layer.id);
      // Same modifier convention as the canvas itself (tsToggleMultiSelect)
      // — the Layers list is a second place to build the same selection,
      // not a separate mechanism with its own rules.
      if (e.shiftKey || e.metaKey || e.ctrlKey) {
        tsToggleMultiSelect(layer);
        return;
      }
      activeLayer = layer;
      multiSelectedLayerIds = new Set(); // a plain click always narrows back to one
      renderLayersList();
      renderProps();
      renderPreview();
    });
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); tsOpenLayerMenu(layer, e.clientX, e.clientY); });

    el.appendChild(row);
  });
  tsMarkOverflowRows();
}

// A layer's name, changed in its row: the same as in the Name field of its panel.
function startRenamingLayer(id) {
  const layer = activeLook?.layers.find(l => l.id === id);
  if (!layer) return;
  if (layer !== activeLayer) { activeLayer = layer; multiSelectedLayerIds.clear(); renderLayersList(); renderProps(); renderPreview(); }
  const row = document.querySelector(`#ts-layers-list .ts-layer-row[data-layer-id="${CSS.escape(id)}"]`);
  row.draggable = false;   // so its words can be picked with the mouse
  renameInPlace(row.querySelector('.ts-layer-name'), layer.name || '', (name) => {
    layer.name = name;
    applyNameBinding(layer);
    up();
    renderProps();
  }, renderLayersList);
}

// The right-click menu for a layer, from its row or from the canvas: the same actions as the keys.
function tsOpenLayerMenu(layer, x, y) {
  const isBg = layer === baseBgLayer();
  const many = multiSelectedLayerIds.size > 1 && multiSelectedLayerIds.has(layer.id);
  const pick = () => { if (!many) { activeLayer = layer; multiSelectedLayerIds.clear(); } };
  const edit = [{ label: 'Select All', onClick: selectAllLayers }];
  if (!isBg && !many) edit.push({ label: 'Rename', onClick: () => startRenamingLayer(layer.id) });
  if (!isBg) edit.push({ label: 'Copy', onClick: () => { pick(); copyLayers(); } });
  if (layerClipboard.length) edit.push({ label: 'Paste', onClick: pasteLayers });
  const sections = [edit];
  if (!isBg) {
    edit.push({ label: 'Duplicate', onClick: () => { pick(); duplicateLayers(); } });
    edit.push({ label: 'Delete', danger: true, disabled: layer.locked, onClick: () => {
      const ids = many ? [...multiSelectedLayerIds] : [layer.id];
      multiSelectedLayerIds.clear();
      ids.map(id => activeLook.layers.find(l => l.id === id)).filter(l => l && !l.locked).forEach(deleteLayer);
    } });
    const style = [{ label: 'Copy style', onClick: () => copyStyle(layer) }];
    if (styleClipboard && styleClipboard.type === layer.type) style.push({ label: 'Paste style', onClick: () => { activeLayer = layer; pasteStyle(layer); } });
    sections.push(style, [{ label: layer.locked ? 'Unlock' : 'Lock', onClick: () => setLayersLocked([layer], !layer.locked) }]);
  }
  if (!many && layer.type === 'image' && !layer.qr && !layer.locked) sections.unshift([{ label: 'Crop', onClick: () => tsCrop.open(layer) }]);
  window.KairoService.openContextMenu(x, y, sections);
}

let tsDragLayerId = null;

// Move `draggedId` next to `targetId`. The list is rendered reversed (front
// layer on top), so a drop "after" a row in the list means *below* it visually,
// i.e. earlier in the underlying paint array.
function reorderLayer(draggedId, targetId, after) {
  if (!activeLook || !draggedId || draggedId === targetId) return;
  const canvas = baseBgLayer();
  if (canvas && draggedId === canvas.id) return;   // the artboard never moves
  const layers = activeLook.layers;
  const from = layers.findIndex(l => l.id === draggedId);
  const to   = layers.findIndex(l => l.id === targetId);
  if (from < 0 || to < 0) return;

  const [moved] = layers.splice(from, 1);
  // Recompute the target index after removal, then convert the visual
  // before/after into array position (array order is back-to-front).
  let idx = layers.findIndex(l => l.id === targetId);
  if (!after) idx += 1;          // visually above → later in paint order
  layers.splice(Math.max(0, Math.min(layers.length, idx)), 0, moved);
  // …and stays the bottom of the paint order, whatever was dropped where.
  if (canvas && layers.indexOf(canvas) > 0) { layers.splice(layers.indexOf(canvas), 1); layers.unshift(canvas); }

  renderLayersList();
  renderPreview();
  // Was a silent no-op before — mutated activeLook.layers in place but never
  // told either save path about it, so a reorder with no other edit
  // afterward quietly reverted on reload/theme-switch. tsSave() routes to
  // scheduleItemStyleAutosave (which now also records __layerOrder, see
  // writeItemSlideStyleFromSynthetic) in item mode, scheduleThemeAutosave otherwise.
  tsSave();
}

// applyLayerOrder — used by buildSyntheticLook to replay a per-slide
// reorder recorded in item.slideStyles[slideIndex].__layerOrder. See
// src/layer_geometry.js for the shared implementation (loaded via
// index.html before this script) — was a byte-identical copy-paste across
// this file, service.js, and display.html.
