// ── Item-mode save/undo (mirrors scheduleThemeAutosave/themeUndo/themeRedo
// below, but diffs the synthetic look's text layers against the base theme
// and writes only the differences into item.slideStyles, instead of
// persisting a whole theme to `looks`) ──────────────────────────────────────
function diffSubObject(base, cur, keys) {
  if (!cur) return undefined;
  const out = {};
  let any = false;
  keys.forEach(k => {
    if (cur[k] !== undefined && cur[k] !== base?.[k]) { out[k] = cur[k]; any = true; }
  });
  return any ? out : undefined;
}
function diffLayerOverride(baseLayer, curLayer) {
  const ov = {};
  if (curLayer.pos && JSON.stringify(curLayer.pos) !== JSON.stringify(baseLayer?.pos)) ov.pos = { ...curLayer.pos };
  const fontDiff = diffSubObject(baseLayer?.font, curLayer.font, ['size', 'family', 'weight', 'italic', 'lineHeight', 'letterSpacing', 'transform']);
  if (fontDiff) ov.font = fontDiff;
  if (curLayer.align !== baseLayer?.align) ov.align = curLayer.align;
  if (curLayer.color !== baseLayer?.color) ov.color = curLayer.color;
  if (curLayer.opacity !== baseLayer?.opacity) ov.opacity = curLayer.opacity;
  const shadowDiff = diffSubObject(baseLayer?.shadow, curLayer.shadow, ['enabled', 'color', 'opacity', 'blur', 'x', 'y']);
  if (shadowDiff) ov.shadow = shadowDiff;
  const outlineDiff = diffSubObject(baseLayer?.outline, curLayer.outline, ['enabled', 'color', 'width']);
  if (outlineDiff) ov.outline = outlineDiff;
  // fit/radius — image and image-cycle layers only (undefined on a text
  // layer either side, so this stays a no-op for those).
  if (curLayer.fit !== undefined && curLayer.fit !== baseLayer?.fit) ov.fit = curLayer.fit;
  if (curLayer.radius !== undefined && curLayer.radius !== baseLayer?.radius) ov.radius = curLayer.radius;
  // A motion graphic's settings travel whole: its colours, counts and speeds
  // only make sense together. Compared normalized — key order and filled-in
  // defaults aren't a change.
  if (curLayer.graphic && !sameGraphic(curLayer.graphic, baseLayer?.graphic)) ov.graphic = deepClone(curLayer.graphic);
  // Rotation, accent colour and photo look, plus a background's fill (its
  // kind, colours, picture and darkening) — merged back by every renderer
  // through layer_geometry.js's withLayerOverride. null records a setting
  // the slide took away.
  const keys = [...overrideKeysOf(curLayer), ...(curLayer.type === 'background' ? FILL_OVERRIDE_KEYS : [])];
  keys.forEach(k => {
    if (k === 'color' || k === 'opacity' || k === 'pos' || k === 'fit' || k === 'radius') return;   // covered above
    const cur = curLayer[k] ?? null, base = baseLayer?.[k] ?? null;
    if (JSON.stringify(cur) !== JSON.stringify(base)) ov[k] = cur && typeof cur === 'object' ? deepClone(cur) : cur;
  });
  // Build-in and idle motion (the Animate tab), same way.
  ['build', 'idle'].forEach(k => {
    const cur = curLayer[k] ?? null, base = baseLayer?.[k] ?? null;
    if (JSON.stringify(cur) !== JSON.stringify(base)) ov[k] = cur ? deepClone(cur) : null;
  });
  if (curLayer.visible === false) ov.visible = false; // only the hidden case is ever stored; visible is the assumed default
  if (baseLayer && curLayer.name !== baseLayer.name) ov.name = curLayer.name;   // renamed on this slide
  if (curLayer.locked) ov.locked = true;              // likewise a lock on this slide's copy of a theme layer
  return ov;
}
function sameGraphic(a, b) {
  const M = window.KairoMotion;
  if (!a || !b || !M) return JSON.stringify(a) === JSON.stringify(b);
  return JSON.stringify(M.normalize(a)) === JSON.stringify(M.normalize(b));
}
// Recomputes item.slideStyles[slideIndex] from scratch by diffing the
// synthetic look's current text layers against tsItemCtx.baseLook's
// originals — sparse at both levels per the data-model rules (see plan):
// an unchanged layer or slide with zero overrides simply isn't stored. Any
// layer with no id match in baseLook wasn't part of the theme at all — an
// item/slide-specific layer the operator added here — so there's nothing to
// diff it against; it's stored whole under __customLayers instead. A layer
// removed from activeLook (deleted via the Layers panel) simply isn't seen
// by this pass, so it drops out with no separate tombstone needed.
function writeItemSlideStyleFromSynthetic() {
  if (!tsItemCtx || !activeLook) return;
  const { item, slideIndex } = tsItemCtx;
  const before = buildSyntheticLook(item, slideIndex).layers;
  writeSlideFromSynthetic();
  // A sermon deck's and a timer's shared parts have their own offer, made in there; every other text has this one.
  offerSameText(item, slideIndex, before, activeLook.layers);
}
function writeSlideFromSynthetic() {
  const { item, slideIndex, baseLook } = tsItemCtx;
  // Scenes save whole, not diffed — see buildSyntheticLook's matching
  // branch for why (no base theme to diff against at all). Persisting
  // itself is service.js's saveTimerScenes, same as every other scene
  // mutation (add/delete/reorder/duration) already goes through.
  if (item.type === 'timer' && item.scenes && item.scenes.length) {
    if (item.scenes[slideIndex]) {
      const S = window.KairoSermonSlides;
      const before = item.scenes[slideIndex].layers || [];
      const next = deepClone(activeLook.layers || []);
      // Parts the other slides share (background, text look) offer to go on them too.
      const changes = S ? S.offerChanges(item, before, next, slideIndex) : [];
      item.scenes[slideIndex].layers = next;
      if (activeLook.canvasSize) item.scenes[slideIndex].canvasSize = { ...activeLook.canvasSize };
      if (changes.length) offerApplyToAll(item, slideIndex, changes);
    }
    // resend:false — scheduleItemStyleAutosave's caller already re-pushes the
    // live segment right after this returns (resendLiveForSlideStyleEdit);
    // saveTimerScenes's own resend would otherwise double-fire the broadcast.
    window.KairoService?.saveTimerScenes?.(item, { resend: false });
    return;
  }
  // Same whole-save idea for a 'slides' item's own scene blocks (a
  // ProPresenter import preserved as-authored) — see buildSyntheticLook's
  // matching read branch. Without this, editing an imported slide would
  // fall through to the diff-against-base-theme path below, which makes
  // no sense for a slide with no base theme to diff against — the real
  // imported layers would silently never actually update.
  if (item.type === 'slides' && item.blocks?.[slideIndex]?.layers) {
    const block = item.blocks[slideIndex];
    const next = deepClone(activeLook.layers || []);
    if (activeLook.canvasSize) block.canvasSize = { ...activeLook.canvasSize };
    // Shown in a theme: what is edited is the slide in that theme, as the playlist and the screens show it.
    if (window.KairoService?.isThemedScene?.(item, block)) {
      window.KairoService.saveThemedScene(item, block, next);
      window.KairoService.saveService?.();
      return;
    }
    // A sermon slide changed by hand keeps its own styling when its deck's look changes; a change
    // to a part every slide shares (footer, label, number, rule, background) offers to go on all.
    if (block.gen && JSON.stringify(next) !== JSON.stringify(block.layers)) {
      block.gen.edited = true;
      const S = window.KairoSermonSlides;
      // Only parts that other slides have too are offered.
      const changes = item.sermon && S ? S.offerChanges(item, block.layers, next, slideIndex) : [];
      if (changes.length) offerApplyToAll(item, slideIndex, changes);
    }
    if (!block.gen && window.KairoPPBoxes?.applyEditedLayers) window.KairoPPBoxes.applyEditedLayers(block, next); else block.layers = next;
    if (block.gen && window.KairoSermonSlides?.syncText) Object.assign(block, window.KairoSermonSlides.syncText(block));
    window.KairoService?.saveService?.();
    return;
  }
  writeSlideStyle(item, slideIndex, baseLook, activeLook);
}
// Another slide of the item, not the one open, saved with the look it now has (theme_studio_item_mode.js offerSameText).
function writeSlideLook(item, i, look) {
  if (item.type === 'timer' && item.scenes?.[i]) { item.scenes[i].layers = look.layers; return; }
  const block = item.type === 'slides' ? item.blocks?.[i] : null;
  if (!block?.layers) { writeSlideStyle(item, i, resolveItemBaseLook(item, i), look); return; }
  if (window.KairoService.isThemedScene(item, block)) window.KairoService.saveThemedScene(item, block, look.layers);
  else if (block.gen) { block.layers = look.layers; block.gen.edited = true; }
  else window.KairoPPBoxes.applyEditedLayers(block, look.layers);
}
// What `look` changes of its base theme, kept on this one slide.
function writeSlideStyle(item, slideIndex, baseLook, look) {
  const overrides = {};
  // Media Bin background (bgMedia) — buildSyntheticLook prepends a synthetic
  // '__bg-media' layer for it via applyBgMediaOverride, purely for this
  // canvas to render; it's not a real theme/custom layer and was never part
  // of activeLook before that injection, so the diff pass below must skip
  // it entirely (never store it as a "custom layer", never let its id throw
  // off the z-order comparison) and this carries the actual field forward
  // untouched instead, so an unrelated edit here doesn't silently clear it.
  // isItemCustomLayer treats it as deletable like any operator-added layer
  // (nothing in baseLook.layers shares its id) — the operator's own "remove
  // it" affordance is deleting it from the Layers panel, so its absence
  // from activeLook.layers here is read as exactly that, not preserved.
  const stillPresent = (look.layers || []).some(l => l.id === '__bg-media');
  const existingBgMedia = item.slideStyles?.[slideIndex]?.bgMedia;
  if (existingBgMedia && stillPresent) overrides.bgMedia = existingBgMedia;
  const customLayers = [];
  (look.layers || []).forEach(layer => {
    if (layer.id === '__bg-media') return;
    const baseLayer = (baseLook.layers || []).find(l => l.id === layer.id);
    if (!baseLayer) { customLayers.push(deepClone(layer)); return; }
    // Used to only diff text layers — a base theme's own image/image-cycle/
    // background layer could never have its position/fit/etc. overridden
    // per-slide at all, only per-slide text. That's the "the background
    // isn't editable" gap: dragging/resizing an Image Cycle layer (now
    // allowed in item mode, see tsDecorateLayerEl's call site) had nowhere
    // to actually persist to. diffLayerOverride already computes pos/
    // opacity/fit/radius/visible generically (only font/shadow/outline are
    // text-specific, and those diff to nothing when a layer has none of
    // those fields), so the type check here was the only thing narrowing
    // it to text.
    const ov = diffLayerOverride(baseLayer, layer);
    if (Object.keys(ov).length) overrides[layer.id] = ov;
  });
  if (customLayers.length) overrides.__customLayers = customLayers;
  // The canvas's own size, when this slide has one other than its base theme's.
  if (look.canvasSize && (look.canvasSize.w !== themeCanvasSize(baseLook).w || look.canvasSize.h !== themeCanvasSize(baseLook).h)) overrides.__canvasSize = { ...look.canvasSize };
  // Layer order (z-order — see reorderLayer) is per-slide too. Sparse like
  // everything else here: only stored when it actually differs from the
  // natural order (base theme layers in their original order, then custom
  // layers in the order they were added), so a slide nobody reordered
  // carries no override at all.
  const naturalOrder = [...(baseLook.layers || []).map(l => l.id), ...customLayers.map(l => l.id)];
  const currentOrder = (look.layers || []).filter(l => l.id !== '__bg-media').map(l => l.id);
  if (currentOrder.join('|') !== naturalOrder.join('|')) overrides.__layerOrder = currentOrder;
  if (Object.keys(overrides).length) {
    item.slideStyles = item.slideStyles || {};
    item.slideStyles[slideIndex] = overrides;
  } else if (item.slideStyles) {
    delete item.slideStyles[slideIndex];
  }
}
// One history for the whole item, so undo still works after moving between slides: every slide's words and styling,
// with the slide that was open.
// What a sermon deck's next slides are made with goes back with its slides.
const DECK_LOOK = ['kit', 'colors', 'layout', 'style', 'common'];
const itemHistory = createHistory({
  capture: () => {
    if (!tsItemCtx) return null;
    const { item, slideIndex } = tsItemCtx;
    return { at: slideIndex, data: deepClone({ slideStyles: item.slideStyles || {}, blocks: item.blocks || null, scenes: item.scenes || null, text: item.text ?? null, linesPerSlide: item.linesPerSlide ?? null, deck: item.sermon ? Object.fromEntries(DECK_LOOK.map((k) => [k, item.sermon[k]])) : null }) };
  },
  // The edits live on the canvas look until written into item.slideStyles.
  flush: () => { if (tsItemCtx) writeItemSlideStyleFromSynthetic(); },
  restore: (snap) => {
    const { item } = tsItemCtx;
    const { slideStyles, blocks, scenes, text, linesPerSlide, deck } = deepClone(snap.data);
    if (item.sermon && deck) for (const k of DECK_LOOK) if (deck[k] === undefined) delete item.sermon[k]; else item.sermon[k] = deck[k];
    if (linesPerSlide == null) delete item.linesPerSlide; else item.linesPerSlide = linesPerSlide;
    Object.assign(item, { slideStyles }, blocks && { blocks }, scenes && { scenes }, text !== null && { text });
    if (item.type === 'timer' && item.scenes) window.KairoService?.saveTimerScenes?.(item, { resend: false });
    else window.KairoService?.saveService?.();
    const slides = window.KairoService.slidesFor(item);
    tsItemCtx.slideIndex = Math.max(0, Math.min(snap.at, slides.length - 1));
    hideApplyToAll();   // what it offered was undone
    activeLook = buildSyntheticLook(item, tsItemCtx.slideIndex);
    activeLayer = null; multiSelectedLayerIds.clear();
    renderItemSlidesList(); renderLayersList(); renderPreview(); renderProps();
    if (item.type === 'timer') renderItemTimerControls();   // its slides' colours
    window.KairoService?.holdLiveSlideEdit?.(item.id, tsItemCtx.slideIndex);
    window.KairoService?.refreshThumbnails?.();
  },
  settle: () => {
    window.KairoService?.saveService?.();
    // If the slide being restyled is the one live on the output, it waits for Save.
    if (tsItemCtx) window.KairoService?.holdLiveSlideEdit?.(tsItemCtx.item.id, tsItemCtx.slideIndex);
    // The Stack/Timer views underneath this modal don't rebuild on their
    // own until next opened — without this, a Full-scale edit looked saved
    // but its thumbnail stayed stale until the operator switched views
    // away and back.
    window.KairoService?.refreshThumbnails?.();
  },
});
function scheduleItemStyleAutosave() {
  if (tsMode !== 'item' || !tsItemCtx) return;
  itemHistory.edited();
}
// Before the slide or the item changes: what was edited on this one is written to it.
function settleItemEdits() { if (tsItemCtx) itemHistory.settle(); }
function resetItemHistory() { itemHistory.reset(); }
function recordItemChange() { if (tsItemCtx) itemHistory.changed(); }
function rebaseItemHistory() { if (tsItemCtx) itemHistory.rebase(); }
// The edits waiting to be saved are saved now.
function tsSettleEdits() { if (tsMode === 'item') settleItemEdits(); else if (activeLook) themeHistory.settle(); }
// The same, with the words still being typed.
function tsFinishEdits() { tsCommitActiveEdit(null); tsSettleEdits(); }
window.kairoFinishEdits = tsFinishEdits;
// Undo and Redo put back what was there, not what was picked: the same layers stay picked.
// A copy that goes gives way to what it was copied from.
const tsCopiedFrom = new Map();
function tsKeepPicked(draw) {
  const one = activeLayer?.id, many = [...multiSelectedLayerIds], had = new Set(activeLook?.layers.map(l => l.id));
  draw();
  // What comes back (a deleted layer, a copy made again) is what is picked, so the next key acts on it.
  const back = activeLook?.layers.filter(l => !had.has(l.id)) || [];
  if (back.length) {
    multiSelectedLayerIds = new Set(back.length > 1 ? back.map(l => l.id) : []);
    activeLayer = back[back.length - 1];
    renderLayersList(); renderPreview(); renderProps();
    return;
  }
  const find = (id) => activeLook?.layers.find(l => l.id === id), here = (id) => find(id) || find(tsCopiedFrom.get(id));
  multiSelectedLayerIds = new Set(many.map(here).filter(Boolean).map(l => l.id));
  activeLayer = here(one) || here([...multiSelectedLayerIds][0]) || null;
  if (multiSelectedLayerIds.size < 2) multiSelectedLayerIds = new Set();
  renderLayersList(); renderPreview(); renderProps();
}
// A value set in the panel is one undo step of its own, however soon the next one follows.
if (typeof document !== 'undefined') document.getElementById('ts-props-col')?.addEventListener('change', () => queueMicrotask(tsSettleEdits));
// And what came before it is a step of its own too: the panel being used, or a key of another kind, saves what was waiting.
// A run of arrow keys, and the two digits of an opacity, stay one step.
let tsLastKeyKind = '';
if (typeof document !== 'undefined') {
  document.getElementById('ts-props-col')?.addEventListener('pointerdown', tsSettleEdits, true);
  document.addEventListener('keydown', (e) => {
    if (looksModal?.classList.contains('hidden') || ['Shift', 'Alt', 'Meta', 'Control'].includes(e.key) || e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    const kind = /^Arrow/.test(e.key) ? 'arrow' : /^[0-9]$/.test(e.key) ? 'digit' : '';
    if (!kind || kind !== tsLastKeyKind) tsSettleEdits();
    tsLastKeyKind = kind;
  }, true);
}
function itemUndo() { if (tsItemCtx) tsKeepPicked(itemHistory.undo); }
function itemRedo() { if (tsItemCtx) tsKeepPicked(itemHistory.redo); }

// ── Undo / redo ────────────────────────────────────────────────────────────
// Scoped to whichever theme is currently open — switching themes, creating
// one, or deleting one all reset this, since "undo" across two different
// themes' edit histories wouldn't mean anything coherent.

function resetThemeHistory() { themeHistory.reset(); }

// Replaces activeLook's contents in place (same object reference — other
// code holds onto `activeLook`/`looks[idx]` as that exact reference) rather
// than swapping in a new object, so nothing downstream goes stale.
function restoreLookSnapshot(snapshot) {
  const idx = looks.findIndex(l => l.id === activeLook.id);
  Object.keys(activeLook).forEach(k => delete activeLook[k]);
  Object.assign(activeLook, deepClone(snapshot));
  if (idx >= 0) looks[idx] = activeLook;
  activeLayer = null; multiSelectedLayerIds.clear();
  saveLooks();
  renderLooksList(); renderLayersList(); renderThemeCanvasSizeSelect(); renderPreview(); renderProps();
}

function themeUndo() { if (activeLook) tsKeepPicked(themeHistory.undo); }
function themeRedo() { if (activeLook) tsKeepPicked(themeHistory.redo); }


// Cmd/Ctrl+Z and Cmd/Ctrl+Shift+Z (or Ctrl+Y) — only while Theme Studio is
// open, and not while words are being typed in a box (its own native undo
// takes that instead, ui_kit.js typingIn).
document.addEventListener('keydown', (e) => {
  if (looksModal?.classList.contains('hidden')) return;
  const t = e.target;
  // A box being typed in keeps its own undo; sliders, colour pickers and numbers use the theme's.
  if (window.KairoUI.typingIn(t)) return;
  const mod = e.metaKey || e.ctrlKey;
  // Item mode reuses this same modal but has its own, separately-scoped
  // undo/redo stack (item.slideStyles, not a whole theme) — route there
  // instead whenever it's the one open.
  const undo = tsMode === 'item' ? itemUndo : themeUndo;
  const redo = tsMode === 'item' ? itemRedo : themeRedo;
  if (!mod || e.key.toLowerCase() !== 'z') {
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    return;
  }
  e.preventDefault();
  if (e.shiftKey) redo(); else undo();
});
