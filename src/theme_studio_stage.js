// ── Render preview ────────────────────────────────────────────────────────
const PREVIEW_TEXT_SAMPLE = 'For God so loved the world, that he gave his only begotten Son.';
// A call-and-response theme (a text layer with role colours) shows one exchange.
const ROLES_SAMPLE = 'Leader: The Lord be with you.\nPeople: And also with you.\nAll: Amen.';
const NOTES_SAMPLE = 'The heart of worship\nCome with thanksgiving\nGive Him your whole attention\nLeave ready to serve';
const PREVIEW_REF_SAMPLE  = 'John 3:16 (KJV)';
const PREVIEW_TIMER_SAMPLE = '12:34'; // static placeholder while editing — the real value only ever exists live on the actual output
const SCALE = 0.14; // preview is ~14% of full display size

// Same John 3:16 the left panel previews, in each supported language — real
// bundled-Bible wording (databases/i18n/*.json), not a placeholder, so a
// Multi-Language theme's right panel can actually be designed against text
// of the length/shape it will really show, not "[Custom Text]".
const TS_TRANSLATE_SAMPLES = {
  fr: "Car Dieu a tant aimé le monde, qu'il a donné son Fils unique, afin que quiconque croit en lui ne périsse point, mais qu'il ait la vie éternelle.",
  es: 'Porque de tal manera amó Dios al mundo, que haya dado a su Hijo unigénito; para que todo aquel que en él creyere, no se pierda, mas tenga vida eterna.',
  pt: 'Porque Deus amou ao mundo de tal maneira, que deu o seu Filho unigênito; para que todo aquele que nele crê não pereça, mas tenha a vida eterna.',
};

// The sample reference, with the translation chosen in the toolbar after it unless the layer turns it off.
function referenceSample(layer) {
  if (layer.showVersion === false) return PREVIEW_REF_SAMPLE.replace(/\s*\(.*\)$/, '');
  return PREVIEW_REF_SAMPLE.replace(/\(.*\)$/, `(${document.getElementById('translation-select')?.value || 'KJV'})`);
}

// The words a numbered theme is laid out for here: the slide's own while one is edited, else a sample point.
function numberedContent() {
  const slide = tsMode === 'item' && tsItemCtx ? (window.KairoService?.slidesFor?.(tsItemCtx.item) || [])[tsItemCtx.slideIndex] : null;
  if (tsMode === 'item' && tsItemCtx) return { verse: slide?.text || '', reference: slide?.reference || '', song: tsItemCtx.item.type === 'song' };
  return { verse: KairoNumbered.SAMPLE, reference: '' };
}

// The open theme or slide laid out by its number, heading and words, or null for any other theme.
let tsNumbered = null;
function numberedStage() {
  // A box moved on this slide is the slide's own, and stays where it was put (display.html is given the same as its style).
  const base = tsMode === 'item' && tsItemCtx ? tsItemCtx.baseLook?.layers || [] : [], own = {};
  for (const l of base) {
    const now = activeLook.layers.find(x => x.id === l.id);
    if (now?.pos && l.pos && ['x', 'y', 'w', 'h'].some(k => now.pos[k] !== l.pos[k])) own[l.id] = { pos: now.pos };
  }
  return KairoNumbered.prepare(activeLook, numberedContent(), own);
}
// Where a slide's words or heading are really shown, which a drag starts from: with no number they take its room.
function tsDrawnBox(layer) {
  const shown = tsMode === 'item' && tsNumbered?.from.get(layer);
  return (shown && shown[0]?.region) || {};
}
// The part of the slide's text a layer shows, for typing into it on the canvas: null where it isn't typed (a Bible verse's).
function tsPartTyped(layer) {
  if (tsMode !== 'item' || !tsItemCtx || tsItemCtx.item.type === 'scripture' || !KairoNumbered.used(activeLook)) return null;
  return { verse: 'words', number: 'number', heading: 'heading' }[layer.binding] || null;
}

// The slides either side of the one shown, for a theme that sets the song as one column.
function tsWordsAround() {
  if (tsMode === 'item' && tsItemCtx) return window.KairoService?.wordsAround?.(tsItemCtx.item, tsItemCtx.slideIndex);
  return window.KairoLyricLayout?.FLOW_SAMPLE;
}
function layerTextContent(layer) {
  if (layer.shownText !== undefined) return layer.shownText;
  // Item mode edits a REAL slide's layout — the canvas has to show that
  // slide's actual text, not Theme Studio's generic sample, or positioning/
  // auto-fit decisions made here wouldn't match what's really being edited.
  if (tsMode === 'item' && tsItemCtx) {
    const slides = window.KairoService?.slidesFor?.(tsItemCtx.item) || [];
    const s = slides[tsItemCtx.slideIndex];
    if (s) {
      if (layer.binding === 'verse') return s.text || 'Double-click to type';
      if (layer.binding === 'reference') return s.reference || '';
      if (layer.binding === 'timer') return s.timerText || configuredTimerText(tsItemCtx.item) || PREVIEW_TIMER_SAMPLE;
      if (/^timer-[hms]$/.test(layer.binding || '')) return timerPartText(layer.binding, s.timerText || configuredTimerText(tsItemCtx.item) || PREVIEW_TIMER_SAMPLE, activeLook?.layers);
      if (layer.binding === 'verse_translated') {
        return TS_TRANSLATE_SAMPLES[tsItemCtx.item.translateTo] || '[No translation language set for this item]';
      }
      if (layer.binding === 'custom' && typeof layer.customText === 'string' && layer.customText.includes('{timer}')) {
        return layer.customText.replace('{timer}', s.timerText || configuredTimerText(tsItemCtx.item) || PREVIEW_TIMER_SAMPLE);
      }
      return layer.customText || 'Double-click to type';
    }
  }
  if (layer.binding === 'mon-next-group') return (layer.prefix || '') + MONITOR_SAMPLES['mon-next-group'];
  if (layer.binding === 'mon-clock') return { hms: '10:42:08', h24: '14:42', h24s: '14:42:08' }[layer.clockFormat] || MONITOR_SAMPLES['mon-clock'];
  if (MONITOR_SAMPLES[layer.binding]) return MONITOR_SAMPLES[layer.binding];
  if (layer.binding === 'verse')     return layer.roles ? ROLES_SAMPLE : layer.notes ? NOTES_SAMPLE : PREVIEW_TEXT_SAMPLE;
  if (layer.binding === 'reference') return referenceSample(layer);
  if (layer.binding === 'timer')     return PREVIEW_TIMER_SAMPLE;
  if (layer.binding === 'timer-h')   return '00';
  if (layer.binding === 'timer-m')   return '12';
  if (layer.binding === 'timer-s')   return '34';
  if (layer.binding === 'verse_translated') {
    return TS_TRANSLATE_SAMPLES[activeLook?.translateTo] || '[Pick a language below]';
  }
  // "{timer}" placeholder — lets an operator weave the live countdown INTO a
  // sentence (e.g. "We begin in {timer}") instead of it only existing as its
  // own separate element. Mirrors the same substitution in display.html's
  // buildLayerDOM and service.js's paintLookLayers.
  if (layer.binding === 'custom' && typeof layer.customText === 'string' && layer.customText.includes('{timer}')) {
    return layer.customText.replace('{timer}', PREVIEW_TIMER_SAMPLE);
  }
  return layer.customText || 'Double-click to type';
}

// Computes the largest box matching a w:h ratio that fits inside
// .ts-preview-wrap's real padded content area, and sets it as explicit px
// inline styles on the stage. Two pure-CSS auto-sizing techniques were tried
// first and each failed differently: `position:absolute; inset:0; margin:auto`
// with width/height:auto measured as stretching to fill one axis exactly
// regardless of aspect-ratio/max-width (confirmed via getBoundingClientRect —
// a real 0px gap on that axis, not just visually looking full); switching to
// a single-point anchor (top:50%;left:50%;transform) to avoid that removed
// the stretch but ALSO removed anything driving the box to actually grow —
// with no intrinsic content size (every layer inside renders position:absolute,
// contributing nothing to auto-sizing), it collapsed to near-zero. Measuring
// the real available space and setting explicit pixel dimensions sidesteps
// both failure modes entirely.
function fitPreviewStage(stage, w, h) {
  const wrap = stage.parentElement;
  if (!wrap) return;
  const cs = getComputedStyle(wrap);
  const availW = wrap.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const availH = wrap.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  if (availW <= 0 || availH <= 0) return;
  const ratio = w / h;
  let stageW = availW, stageH = stageW / ratio;
  if (stageH > availH) { stageH = availH; stageW = stageH * ratio; }
  [stageW, stageH] = tsViewSize(stageW, stageH, w);
  stage.style.width  = Math.round(stageW) + 'px';
  stage.style.height = Math.round(stageH) + 'px';
  tsPlaceView(stage);
}
// Re-fit on window resize — the stage's size is now computed once per
// render, not left to the browser to keep recomputing on its own the way a
// pure-CSS approach would.
window.addEventListener('resize', () => {
  const stage = document.getElementById('looks-preview-stage');
  if (stage && activeLook) fitPreviewStage(stage, themeCanvasSize(activeLook).w, themeCanvasSize(activeLook).h);
});

// isVideoLayerSrc, applyShapeGeometry — see src/layer_geometry.js for the
// shared implementation (loaded via index.html before this script). Was a
// byte-identical copy-paste across this file, service.js, and
// display.html; applyShapeGeometry's `scale` here is a px scale factor
// (this canvas's own coordinate system) — see that file's own comment for
// how display.html's vh-based coordinate system uses the same function.

// An image layer's picture inside its box in the editor canvas: clipped to
// the box (so Ken Burns can zoom inside it) and carrying the photo look —
// kept off the layer's own element, whose children include the selection
// and rotate handles.
function tsImageArt(layer, src, fit, kenBurns) {
  const clip = document.createElement('div');
  clip.style.cssText = 'position:absolute;inset:0;overflow:hidden;border-radius:inherit;';
  const art = document.createElement('div');
  art.style.cssText = `position:absolute;inset:0;background-repeat:no-repeat;background-position:center;background-image:${cssUrl(src)};background-size:${fit === 'fill' ? '100% 100%' : fit};`
    + (kenBurns ? 'animation:kairo-kenburns 18s ease-in-out infinite alternate;' : '');
  clip.appendChild(croppedBox(art, layer, fit));
  applyImageLook(clip, layer);
  return clip;
}

// A sheet over the canvas, the same size, that cuts nothing off.
function tsBleedSide(stage) {
  const side = document.createElement('div');
  side.className = 'ts-bleed';
  side.style.cssText = `left:${stage.offsetLeft + stage.clientLeft}px;top:${stage.offsetTop + stage.clientTop}px;width:${stage.clientWidth}px;height:${stage.clientHeight}px;`;
  return side;
}
// Several picked layers' own frame, with corner handles to scale them together.
function tsPaintGroupFrame(stage) {
  const sel = tsSelectedLayers();
  if (sel.length < 2) return;
  const b = tsGroupBounds(sel, { measureOnly: true });
  const f = document.createElement('div');
  f.className = 'ts-group-frame';
  f.style.left = (b.x / TS_DESIGN_W * 100) + '%';
  f.style.top = (b.y / TS_DESIGN_H * 100) + '%';
  f.style.width = (b.w / TS_DESIGN_W * 100) + '%';
  f.style.height = (b.h / TS_DESIGN_H * 100) + '%';
  ['nw', 'ne', 'se', 'sw'].forEach(dir => {
    const h = document.createElement('div');
    h.className = `ts-handle ts-handle-${dir}`;
    h.addEventListener('mousedown', (e) => tsBeginGroupScale(e, dir));
    f.appendChild(h);
  });
  if (tsDrag && tsDrag.mode === 'group-scale' && tsDrag.scale) {
    const badge = document.createElement('div');
    badge.className = 'ts-drag-badge';
    badge.textContent = `${Math.round(tsDrag.scale * 100)}%`;
    badge.style.left = '50%';
    badge.style.top = 'calc(100% + 14px)';
    f.appendChild(badge);
  }
  const side = tsBleedSide(stage);
  side.appendChild(f);
  stage.after(side);
}
// The frame and handles of a selected layer are drawn over the canvas, not in it: the canvas cuts off what passes its edge,
// and with it the rotate handle of a layer near the bottom. A picture larger than the canvas also shows faintly round it.
// The canvas, every output and every export still end at the edge.
function tsHangsOver(layer) {
  return !!layer?.pos && !layer.locked && layer.visible !== false;
}
function tsPaintBleed() {
  document.querySelectorAll('.ts-bleed').forEach(el => el.remove());
  const stage = document.getElementById('looks-preview-stage'), layer = activeLayer;
  if (stage && activeLook && multiSelectedLayerIds.size >= 2) { tsPaintGroupFrame(stage); return; }
  if (!stage || !activeLook || !activeLook.layers.includes(layer) || !tsHangsOver(layer)) return;
  const drawn = stage.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
  if (!drawn) return;
  const p = { ...layer.pos, h: layer.pos.h && !drawn.isContentEditable ? layer.pos.h : drawn.offsetHeight / stage.clientHeight * TS_DESIGN_H };
  if (layer.follows) p.y = drawn.offsetTop / stage.clientHeight * TS_DESIGN_H;
  const box = () => {
    const side = tsBleedSide(stage);
    const el = document.createElement('div');
    el.style.cssText = `left:${p.x / TS_DESIGN_W * 100}%;top:${p.y / TS_DESIGN_H * 100}%;width:${p.w / TS_DESIGN_W * 100}%;height:${p.h / TS_DESIGN_H * 100}%;`
      + (layer.rotation ? `transform:rotate(${layer.rotation}deg);` : '');
    side.appendChild(el);
    return { side, el };
  };
  const front = box();
  front.el.className = 'ts-bleed-frame';
  tsAddHandles(front.el, layer, true);
  stage.after(front.side);
  const over = p.x < 0 || p.y < 0 || p.x + p.w > TS_DESIGN_W || p.y + p.h > TS_DESIGN_H;
  if (layer.type !== 'image' || (!over && !layer.rotation)) return;
  const behind = box();
  behind.el.className = 'ts-bleed-pic';
  behind.el.dataset.layerId = layer.id;
  if (!isVideoLayerSrc(layer.src)) behind.el.appendChild(tsImageArt(layer, layer.src, layer.fit || 'contain', false));
  behind.el.addEventListener('mousedown', (e) => { if (tsTool === 'move') tsBeginDrag(e, layer, 'move'); });
  stage.before(behind.side);
}

// A box from ProPresenter is drawn as on the output (pp_boxes.js asImported). `div`, over it, is what is dragged, and shows its
// words only while they are typed.
function tsPaintImported(stage, layer, div) {
  const made = window.KairoPPBoxes.asImported(layer);
  if (!made) return false;
  stage.appendChild(window.KairoPP.render(made, {}, { motion: 'still', scale: (stage.clientWidth / TS_DESIGN_W) || SCALE }));
  div.classList.add('ts-as-imported');
  return true;
}

// The canvas, then the rulers and guides around it (tsPaintRulers).
// Words being typed are never drawn over: whatever changed is drawn once the typing ends, which draws the canvas again.
function renderPreview() {
  if (tsActiveEdit?.div.isConnected) return;
  renderStage(); tsHeldWords.paint(); tsPaintBleed(); tsPaintRulers(); tsMarkOverflowRows();
  if (typeof refreshItemSlideThumb === 'function') refreshItemSlideThumb();
}
// A text layer whose words run past its box gets a small yellow warning on its row in Layers, so it can be found at a
// glance. Measured on the drawn canvas; the rows are marked in place (the list isn't rebuilt).
const TS_WARN_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
function tsMarkOverflowRows() {
  const stage = document.getElementById('looks-preview-stage');
  const list = document.getElementById('ts-layers-list');
  if (!stage || !list || !activeLook) return;
  // Not laid out yet (hidden, or drawn a moment ago): every box would read as zero wide, and everything as overflowing.
  if (!stage.clientWidth) { setTimeout(tsMarkOverflowRows, 300); return; }
  const bad = new Set();
  for (const layer of activeLook.layers || []) {
    // A layer marked decor (a ghost word, a quote mark) is cropped on purpose, so it never warns.
    // Nor a slide's number, which is sized to its box by its ink. (A rotated layer, like the big ghost countdown, is a design choice that runs past its box on purpose.)
    if (layer.type !== 'text' || layer.visible === false || layer.decor || layer.binding === 'number' || layer.rotation) continue;
    const el = stage.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
    if (el && el.clientWidth && tsWithoutHandles(el, () => el.scrollWidth > el.clientWidth * 1.08 + 2 || el.scrollHeight > el.clientHeight * 1.08 + 2)) bad.add(layer.id);
  }
  list.querySelectorAll('.ts-layer-row').forEach(row => {
    const on = bad.has(row.dataset.layerId);
    let warn = row.querySelector('.ts-layer-warn');
    if (on && !warn) {
      warn = document.createElement('span');
      warn.className = 'ts-layer-warn';
      warn.title = "Text doesn't fit";
      warn.innerHTML = TS_WARN_ICON;
      const name = row.querySelector('.ts-layer-name');
      if (name) name.after(warn); else row.appendChild(warn);
    } else if (!on && warn) warn.remove();
  });
}
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => tsMarkOverflowRows()).catch(kairoLogFailure('ts-overflow-marks-failed'));
// Video zone (Director mode screen themes): a window for the live picture.
// Here it is a striped placeholder you can move and resize like any box.
function tsPaintZone(stage, layer, made, pxScale) {
  const p = layer.pos || { x: 0, y: 0, w: TS_DESIGN_W, h: TS_DESIGN_H };
  const div = document.createElement('div');
  div.className = 'ts-videozone' + (layer.type !== 'videozone' ? ' is-content' : '');
  div.style.cssText = `
    position:absolute;
    left:${(p.x / TS_DESIGN_W * 100)}%;
    top:${(p.y / TS_DESIGN_H * 100)}%;
    width:${(p.w / TS_DESIGN_W * 100)}%;
    height:${(p.h / TS_DESIGN_H * 100)}%;
    border-radius:${((layer.radius || 0) * pxScale).toFixed(1)}px;
    ${(() => { const v = n => (n * pxScale).toFixed(1) + 'px'; const sh = []; if (layer.frameWidth > 0) sh.push(`0 0 0 ${v(layer.frameWidth)} ${layer.frameColor || '#ffffff'}`); if (layer.shadow > 0) sh.push(`0 ${v(layer.shadow * 0.3)} ${v(layer.shadow)} rgba(0,0,0,${(layer.shadowOpacity ?? 60) / 100})`); return sh.length ? `box-shadow:${sh.join(',')};` : ''; })()}
    ${layer.type !== 'videozone' && layer.cardOpacity > 0 ? `background:${hexOpacity(layer.cardColor || '#000000', layer.cardOpacity)};` : ''}
  `;
  div.textContent = ZONE_INFO[layer.type].canvas;
  stage.appendChild(div);
  tsDecorateLayerEl(div, made, true);
}
// A numbered theme's number that is a drawing.
function tsPaintDrawn(stage, layer, made, pxScale) {
  const p = layer.pos, div = document.createElement('div'), art = layer.draw(Math.min(1, pxScale * (window.devicePixelRatio || 1)));
  // The drawing is as big as the slide; its handles are on the layer's own box.
  div.style.cssText = `position:absolute;left:${made.pos.x / TS_DESIGN_W * 100}%;top:${made.pos.y / TS_DESIGN_H * 100}%;width:${made.pos.w / TS_DESIGN_W * 100}%;height:${made.pos.h / TS_DESIGN_H * 100}%;opacity:${(layer.opacity ?? 100) / 100};` +
    // Its digits while they are typed.
    `display:flex;align-items:center;justify-content:center;font:${made.font.weight} ${(made.pos.h * 0.5 * pxScale).toFixed(1)}px/1 ${textFontFamilyCss(made.font)};color:${made.color};`;
  art.style.cssText = `position:absolute;pointer-events:none;left:${(p.x - made.pos.x) / made.pos.w * 100}%;top:${(p.y - made.pos.y) / made.pos.h * 100}%;width:${p.w / made.pos.w * 100}%;height:${p.h / made.pos.h * 100}%;`;
  div.appendChild(art);
  stage.appendChild(div);
  tsDecorateLayerEl(div, made, true);
  if (tsPartTyped(made)) div.addEventListener('mousedown', (e) => tsHandleLayerDblClick(e, div, made));
}

function renderStage() {
  const stage = document.getElementById('looks-preview-stage');
  if (!stage || !activeLook) return;

  stage.innerHTML = '';
  stage.className = 'ts-preview-stage';
  if (typeof lookHasNoBackdrop === 'function' && lookHasNoBackdrop(activeLook)) stage.classList.add('ts-transparent-bg');
  // Preview-shape only (see themeCanvasSize) — layer positions below still
  // work entirely in percentages of the fixed TS_DESIGN_W/H, unaffected by
  // whatever shape this box actually renders at.
  const size = themeCanvasSize(activeLook);
  stage.style.aspectRatio = `${size.w} / ${size.h}`;
  fitPreviewStage(stage, size.w, size.h);

  const layout = activeLook.layout;
  // Dynamic preview scale: text, corners and shadows are pixels of a canvas
  // 1080 high, the same unit the output draws them in (layer_geometry.js
  // canvasFitRect), so a portrait or square canvas shows its text at the size
  // the screen will. For a 16:9 canvas this equals width over 1920.
  const pxScale = (stage.clientHeight / TS_DESIGN_H) || SCALE;
  // "Play" (tsPlayBuilds) replays every layer's build-in once; any other
  // repaint — every edit is one — shows the finished slide.
  const playing = tsPlayBuilds;
  tsPlayBuilds = false;

  // `made`: the theme's own layer, which a click selects; `layer`: as this slide shows it (the same, but in a numbered theme).
  const paintLayer = (layer, made = layer) => {
    if (!layer.visible) return;

    // An element imported from ProPresenter: drawn exactly by pp_render.js,
    // with a plain box over it to select and move it by.
    if (layer.type === 'pp') {
      stage.appendChild(window.KairoPP.render(layer, { verseText: PREVIEW_TEXT_SAMPLE, referenceText: PREVIEW_REF_SAMPLE }, { motion: 'still', scale: (stage.clientWidth / TS_DESIGN_W) || SCALE }));   // imported boxes scale by width, as on the output (pp_render.js)
      const p = layer.pos || { x: 0, y: 0, w: TS_DESIGN_W, h: TS_DESIGN_H };
      const hit = document.createElement('div');
      hit.style.cssText = `position:absolute;left:${p.x / TS_DESIGN_W * 100}%;top:${p.y / TS_DESIGN_H * 100}%;width:${p.w / TS_DESIGN_W * 100}%;height:${p.h / TS_DESIGN_H * 100}%;` +
        (layer.rotation ? `transform:rotate(${layer.rotation}deg);` : '');
      stage.appendChild(hit);
      tsDecorateLayerEl(hit, made, true);
      return;
    }

    if (layer.type === 'background') {
      const div = document.createElement('div');
      div.style.cssText = 'position:absolute;inset:0;';
      if (layer.pos && isFullScreenFill(layer) && lookCanvasClear(activeLook)) { stage.classList.add('ts-transparent-bg'); return; }   // a clear canvas paints no full-screen background

      if (layer.fill === 'none') {
        // The canvas paints nothing (its colour is the Background shape), but stays the surface a click selects.
        if (!layer.pos) { stage.appendChild(div); tsDecorateLayerEl(div, made, false); }
        return;
      }
      if (layer.fill === 'transparent') {
        stage.classList.add('ts-transparent-bg');
        // Nothing to paint, but it's still the canvas's own surface: a click
        // selects the background and a drag across it draws a selection box,
        // the same as on a filled canvas.
        if (!layer.pos) { stage.appendChild(div); tsDecorateLayerEl(div, made, false); }
        return;
      }
      if (layer.fill === 'solid') {
        div.style.background = hexOpacity(layer.color, layer.opacity);
      } else if (layer.fill === 'gradient') {
        div.style.background = gradientCss(layer, c => hexOpacity(c, layer.opacity));
      } else if (layer.fill === 'image') {
        div.style.background = imageFillCss(layer);
        if ((layer.opacity ?? 100) < 100) div.style.opacity = String((layer.opacity ?? 100) / 100);
      } else if (layer.fill === 'blur') {
        div.style.background = hexOpacity(layer.color, layer.opacity);
        div.style.backdropFilter = 'blur(8px)';
        // For lower-third, only cover bottom portion
        if (layout === 'lower-third') {
          div.style.inset = 'auto 0 0 0';
          div.style.height = '38%';
        } else if (layout === 'ticker') {
          div.style.inset = 'auto 0 0 0';
          div.style.height = '18%';
        }
      }

      // Lower-third: bg only covers bottom strip
      if ((layout === 'lower-third' || layout === 'ticker') && layer.fill !== 'blur') {
        div.style.inset = 'auto 0 0 0';
        div.style.height = layout === 'ticker' ? '18%' : '38%';
      }

      // Split: bg covers one half, full height
      if (layout === 'split-left') {
        div.style.inset = '0 auto 0 0';
        div.style.width = '50%';
        div.style.height = '';
      } else if (layout === 'split-right') {
        div.style.inset = '0 0 0 auto';
        div.style.width = '50%';
        div.style.height = '';
      }

      // Free-canvas override (shapes / repositioned backgrounds)
      if (layer.pos) {
        div.style.inset  = '';
        div.style.left   = (layer.pos.x / TS_DESIGN_W * 100) + '%';
        div.style.top    = (layer.pos.y / TS_DESIGN_H * 100) + '%';
        div.style.width  = (layer.pos.w / TS_DESIGN_W * 100) + '%';
        div.style.height = (layer.pos.h / TS_DESIGN_H * 100) + '%';
        div.style.right  = 'auto';
        div.style.bottom = 'auto';
        applyShapeGeometry(div, layer, pxScale);
        if (layer.rotation) div.style.transform = `rotate(${layer.rotation}deg)`;
      }

      stage.appendChild(div);
      // Full-stage backgrounds are select-only; positioned shapes are
      // draggable, in item mode same as theme mode — repositioning a base
      // theme's own layer per-slide now actually persists (see
      // writeItemSlideStyleFromSynthetic/buildSyntheticLook, which used to
      // only diff text layers, the real reason this was item-mode-only
      // before: dragging something that couldn't be saved would just look
      // like it worked and silently revert).
      tsDecorateLayerEl(div, made, !!layer.pos);
      return;
    }

    if (layer.draw) { tsPaintDrawn(stage, layer, made, pxScale); return; }
    if (layer.type === 'image') {
      const p = layer.pos || { x: 0, y: 0, w: TS_DESIGN_W, h: TS_DESIGN_H };
      const fit = layer.fit === 'fill' ? 'fill' : (layer.fit || 'contain');
      const posCss = `
        position:absolute;
        left:${(p.x / TS_DESIGN_W * 100)}%;
        top:${(p.y / TS_DESIGN_H * 100)}%;
        width:${(p.w / TS_DESIGN_W * 100)}%;
        height:${(p.h / TS_DESIGN_H * 100)}%;
        opacity:${(layer.opacity ?? 100) / 100};
        border-radius:${((layer.radius || 0) * pxScale).toFixed(1)}px;
        ${layer.rotation ? `transform: rotate(${layer.rotation}deg);` : ''}
      `;
      // A theme "image" layer's src is occasionally an actual video file —
      // Theme Studio's own file picker doesn't hard-block it (native OS
      // dialogs don't strictly enforce accept="image/*") and drag-and-drop
      // never respected that hint either. background-image can't play a
      // video at all, so this showed as a permanently frozen frame with no
      // error to explain why — same fix as display.html/paintLookLayers.
      let div = isVideoLayerSrc(layer.src) ? document.createElement('video') : document.createElement('div');
      const video = div.tagName === 'VIDEO' ? div : null;
      if (video) {
        div.autoplay = true; div.loop = true; div.muted = true; div.playsInline = true;
        div.style.cssText = posCss + `object-fit:${fit};`;
        window.KairoVideoCopies.preview(div, layer.src);
        applyImageLook(div, layer);
        div = croppedBox(div, layer, fit);
      } else {
        // The picture is drawn one level in (tsImageArt): clipped for Ken
        // Burns, which moves here too — the whole point of a "does this feel
        // dynamic" judgment call is seeing the motion while picking colors/
        // copy — and carrying the photo look, since the selection and rotate
        // handles are children of `div` and a fade mask on `div` would hide
        // them too.
        div.style.cssText = posCss;
        div.appendChild(tsImageArt(layer, layer.src, fit, layer.motion === 'kenburns'));
      }
      stage.appendChild(div);
      if (video) video.play().catch(() => {});   // a still frame in the editor is enough
      // Same as the background branch above — full drag/resize in item
      // mode too, now that it actually persists.
      tsDecorateLayerEl(div, made, true);
      // A QR code opens the dialog that made it, the way text opens for editing (timed by hand,
      // like text's: see tsHandleLayerDblClick).
      if (layer.qr) div.addEventListener('mousedown', (e) => tsHandleLayerDblClick(e, div, made, () => openQrDialog(made)));
      else if (!layer.locked) div.addEventListener('mousedown', (e) => tsHandleLayerDblClick(e, div, made, () => tsCrop.open(made)));
      return;
    }

    // Image Cycle — editing always shows the first frame as a stand-in; the
    // live per-second advance (triggers.js's totalMs/remainingMs) only
    // happens on the real output, not in this canvas. See
    // renderImageCycleProps for the "Images" list that fills `sources`.
    if (layer.type === 'image-cycle') {
      const p = layer.pos || { x: 0, y: 0, w: TS_DESIGN_W, h: TS_DESIGN_H };
      const fit = layer.fit === 'fill' ? 'fill' : (layer.fit || 'cover');
      const first = (layer.sources || [])[0];
      const div = document.createElement('div');
      const kenBurns = layer.motion === 'kenburns' && !!first;
      div.style.cssText = `
        position:absolute;
        left:${(p.x / TS_DESIGN_W * 100)}%;
        top:${(p.y / TS_DESIGN_H * 100)}%;
        width:${(p.w / TS_DESIGN_W * 100)}%;
        height:${(p.h / TS_DESIGN_H * 100)}%;
        opacity:${(layer.opacity ?? 100) / 100};
        border-radius:${((layer.radius || 0) * pxScale).toFixed(1)}px;
        ${first ? '' : 'background:#1a1a1e;'}
        ${layer.rotation ? `transform: rotate(${layer.rotation}deg);` : ''}
      `;
      // The first frame, drawn one level in like the plain 'image' branch.
      if (first) div.appendChild(tsImageArt(layer, first, fit, kenBurns));
      if ((layer.sources || []).length > 1) {
        const badge = document.createElement('span');
        badge.style.cssText = 'position:absolute;top:6px;right:6px;background:rgba(0,0,0,0.6);color:#fff;font-size:10px;font-weight:700;padding:2px 6px;border-radius:4px;pointer-events:none;';
        badge.textContent = `1 / ${layer.sources.length}`;
        div.appendChild(badge);
      }
      stage.appendChild(div);
      // Full drag/resize in item mode too — this is exactly the "the
      // background isn't editable" gap: an Image Cycle layer is a base
      // theme layer, same as any image/background, and those used to have
      // no drag wiring at all in item mode because there was nowhere for
      // the change to persist to (see writeItemSlideStyleFromSynthetic).
      tsDecorateLayerEl(div, made, true);
      return;
    }

    if (isZoneType(layer.type)) { tsPaintZone(stage, layer, made, pxScale); return; }

    // Motion graphic (motion_graphics.js) — animated here too, and a timer
    // kind loops a sample countdown ('demo'), so its motion can be judged
    // while picking colours and speed rather than only on the live output.
    if (layer.type === 'motion') {
      const p = layer.pos || { x: 0, y: 0, w: TS_DESIGN_W, h: TS_DESIGN_H };
      const div = document.createElement('div');
      div.style.cssText = `
        position:absolute;
        left:${(p.x / TS_DESIGN_W * 100)}%;
        top:${(p.y / TS_DESIGN_H * 100)}%;
        width:${(p.w / TS_DESIGN_W * 100)}%;
        height:${(p.h / TS_DESIGN_H * 100)}%;
        opacity:${(layer.opacity ?? 100) / 100};
        ${layer.rotation ? `transform: rotate(${layer.rotation}deg);` : ''}
      `;
      if (window.KairoMotion) {
        const delay = playing ? window.KairoMotion.normalizeBuild(layer.build).delay : 0;
        // Held still while something is being dragged: every drag frame
        // repaints the canvas, which would rebuild and restart each moving
        // part on every frame.
        const busy = (tsDrag && tsDrag.armed) || (tsMarquee && tsMarquee.armed);
        div.appendChild(window.KairoMotion.build(layer.graphic, { mode: busy ? 'still' : 'demo', box: { w: p.w, h: p.h }, delay }));
      }
      stage.appendChild(div);
      tsDecorateLayerEl(div, made, true);
      return;
    }

    if (layer.type === 'text') {
      const div = document.createElement('div');
      const colorCss = layer.colorFill === 'gradient'
        ? `background: ${gradientCss(layer, c => hexOpacity(c, layer.opacity))}; -webkit-background-clip: text; background-clip: text; color: transparent;`
        : `color: ${hexOpacity(layer.color, layer.opacity)};`;
      div.style.cssText = `
        position: absolute;
        display: flex;
        flex-direction: column;
        justify-content: ${textVAlignCss(layer)};
        ${colorCss}
        font-family: ${textFontFamilyCss(layer.font)};
        font-size: ${(layer.font.size * pxScale).toFixed(1)}px;
        font-weight: ${layer.font.weight}; font-variant-numeric: ${evenDigits(layer.font)};
        font-style: ${layer.font.italic ? 'italic' : 'normal'};
        line-height: ${layer.font.lineHeight};
        letter-spacing: ${(layer.font.letterSpacing * pxScale).toFixed(2)}px;
        text-transform: ${layer.font.transform};
        text-align: ${layer.align};
        ${layer.binding === 'custom' ? 'white-space: pre-line;' : ''}
        padding: ${layout === 'fullscreen' ? '8%' : '3% 5%'};
      `;

      // Shadow
      if (layer.shadow.enabled) {
        const sc = hexOpacity(layer.shadow.color, layer.shadow.opacity);
        div.style.textShadow = `${layer.shadow.x}px ${(layer.shadow.y * pxScale).toFixed(1)}px ${(layer.shadow.blur * pxScale).toFixed(1)}px ${sc}`;
      }

      // Position based on layout and binding
      if (layout === 'fullscreen') {
        // Stack verse + ref centered
        div.style.left = '0'; div.style.right = '0';
        if (layer.binding === 'verse')     { div.style.top = '50%'; div.style.transform = 'translateY(-60%)'; }
        if (layer.binding === 'reference') { div.style.top = '50%'; div.style.transform = 'translateY(20%)'; }
        if (layer.binding === 'timer')     { div.style.top = '5%'; div.style.right = '4%'; div.style.left = 'auto'; }
        if (layer.align === 'left') { div.style.textAlign = 'left'; }
      } else if (layout === 'lower-third') {
        div.style.left = '0'; div.style.right = '0'; div.style.bottom = '0';
        if (layer.binding === 'verse')     { div.style.bottom = '10%'; }
        if (layer.binding === 'reference') { div.style.bottom = '3%'; }
        if (layer.binding === 'timer')     { div.style.top = '5%'; div.style.bottom = 'auto'; div.style.right = '4%'; div.style.left = 'auto'; }
        div.style.padding = '0 5%';
      } else if (layout === 'ticker') {
        div.style.left = '0'; div.style.right = '0'; div.style.bottom = '2%';
        div.style.whiteSpace = 'nowrap';
        div.style.overflow = 'hidden';
        div.style.textOverflow = 'ellipsis';
        div.style.padding = '0 3%';
      } else if (layout === 'scroll-fill') {
        // Large scrolling text that fills the whole screen — same marquee
        // mechanism as the ticker layer below, just a taller/bigger band
        // instead of a thin strip at the bottom.
        div.style.left = '0'; div.style.right = '0'; div.style.top = '0'; div.style.bottom = '0';
        div.style.display = 'flex'; div.style.alignItems = 'center';
        div.style.whiteSpace = 'nowrap';
        div.style.overflow = 'hidden';
        div.style.padding = '0';
      } else if (layout === 'split-left' || layout === 'split-right') {
        div.style.width = '50%';
        div.style.padding = '0 4%';
        if (layout === 'split-left') div.style.left = '0'; else div.style.right = '0';
        if (layer.binding === 'verse')     { div.style.top = '50%'; div.style.transform = 'translateY(-58%)'; }
        if (layer.binding === 'reference') { div.style.top = '50%'; div.style.transform = 'translateY(120%)'; }
        if (layer.binding === 'timer')     { div.style.top = '5%'; }
      }

      // Free-canvas override: explicit box wins over every layout rule.
      if (layer.pos) {
        div.style.left      = (layer.pos.x / TS_DESIGN_W * 100) + '%';
        div.style.top       = (layer.pos.y / TS_DESIGN_H * 100) + '%';
        div.style.width     = (layer.pos.w / TS_DESIGN_W * 100) + '%';
        div.style.right     = 'auto';
        div.style.bottom    = 'auto';
        div.style.transform = layer.rotation ? `rotate(${layer.rotation}deg)` : 'none';
        div.style.padding   = '0';
        if (layer.pos.h > 0) div.style.height = (layer.pos.h / TS_DESIGN_H * 100) + '%';
        // Entrance (layer.entrance) only applies to a free-positioned
        // layer — one of the layout presets above may already be using
        // `transform` for its own centering, and a CSS animation on the
        // same property would replace that (not compose with it) for as
        // long as the animation runs and permanently once it ends, which
        // would silently break that positioning. layer.pos always resets
        // transform to 'none' right above, so there's nothing to conflict
        // with here.
        if (layer.entrance === 'fade-up') div.style.animation = 'kairo-text-in 700ms ease-out both';
      }

      const imported = tsPaintImported(stage, layer, div);
      Object.assign(div.dataset, layer.binding ? { binding: layer.binding } : {}, { layerId: layer.id || '' }, layer.follows ? { follows: layer.follows } : {}); // follows: stackFollowers, end of renderStage
      div.dataset.baseSize = (layer.font.size * pxScale).toFixed(1);
      // Marquee scroll — an inner span pushed fully off the right edge
      // (padding-left:100%) and animated to translateX(-100%) so it crosses
      // the whole band and loops, without needing to measure text width.
      // Independent of layout: works on the Ticker preset's bottom strip or
      // a free-canvas "Scroll — Fill Screen" band just as well.
      if (layer.scroll?.enabled) {
        div.style.whiteSpace = 'nowrap';
        div.style.overflow = 'hidden';
        div.style.textOverflow = 'clip';
        const span = document.createElement('span');
        span.style.display = 'inline-block';
        span.style.paddingLeft = '100%';
        span.style.animation = `kairo-marquee ${Math.max(1, layer.scroll.speed || 15)}s linear infinite`;
        span.textContent = layerTextContent(layer);
        div.textContent = '';
        div.appendChild(span);
      } else if (layer.binding === 'verse' && window.KairoWordSplit?.applyMotionText(div, activeLook.textAnimation, layerTextContent(layer), activeLook.textAnimationSpeed || 1, { color: layer.secondColor || activeLook.textHighlightColor, intensity: activeLook.textAnimationIntensity, accentColor: layer.accentColor, quiet: canvasRevealShown(activeLook), around: tsWordsAround() })) {
        // Theme Studio's own canvas — same per-element motion rendering as
        // the real output (see display.html's
        // buildLayerDOM), so a Motion theme actually shows the effect while
        // it's being designed, not just once sent live.
      } else if (hasRoleLines(layerTextContent(layer), layer.roles)) {
        div.innerHTML = rolesHtml(layerTextContent(layer), layer.roles);
      } else if (hasNotes(layerTextContent(layer), layer.notes)) {
        div.innerHTML = notesHtml(layerTextContent(layer), layer.notes);
      } else if (hasAccentMarkup(layerTextContent(layer), layer.accentColor)) {
        div.innerHTML = accentHtml(layerTextContent(layer), layer.accentColor);
      } else {
        div.textContent = layerTextContent(layer);
        // As on the output: a line break typed into a slide is meant.
        if (div.style.whiteSpace !== 'nowrap') div.style.whiteSpace = 'pre-line';
      }
      stage.appendChild(div);

      // Auto-grow a free-canvas box the moment its content no longer fits
      // it — increasing font size (or weight, or letter-spacing, or just
      // typing more) previously left the box exactly as wide as it was,
      // so the text silently overflowed past it with no visual sign the
      // box and the actual rendered text had drifted apart, and no way to
      // tell from the resize handles either (they still framed the OLD,
      // now-wrong box). scrollWidth > clientWidth is specifically the
      // right signal here because normal wrapping doesn't trip it — a
      // genuinely multi-line wrapped block reports scrollWidth <=
      // clientWidth just fine. Only a single run of text that literally
      // can't break onto a new line (one long word, or any text at all
      // once the font is bigger than the box) does — exactly the case
      // that was reported.
      // (Not scrolling text: a marquee runs past its box on purpose — growing
      // it widened the box to the whole screen for good.)
      if (layer.pos && !imported && !layer.scroll?.enabled && div.scrollWidth > div.clientWidth + 1) {
        const stageRectNow = stage.getBoundingClientRect();
        if (stageRectNow.width > 40) {   // squeezed to nothing by a narrow window, every word is too wide
          // Capped at the canvas's own width — growing wasn't meant to be
          // unbounded, just enough to stop a normal size bump from quietly
          // drifting past its box. An absurd font size (some hundreds of
          // px) can still ask for more than 1920 design-px wide; letting
          // the box balloon past the canvas edge to chase that just moved
          // the same "silently wrong" problem onto the BOX instead of the
          // text, and dragged its own x off wherever centering happened to
          // land. Past this cap the box holds still and the text clips
          // (overflow:hidden below) with a warning outline instead —
          // visible and correct, rather than invisibly wrong in a new way.
          const neededW = Math.min(TS_DESIGN_W, Math.ceil(div.scrollWidth / stageRectNow.width * TS_DESIGN_W) + 4);
          if (neededW > layer.pos.w) {
            const grow = neededW - layer.pos.w;
            // Grow from the box's own CENTER for centered text (the
            // overwhelmingly common case), not just widening rightward —
            // pinning x and only extending w drags a centered line's
            // visual center off to the right as it grows, which read as
            // the box growing in a lopsided, unexpected direction. Left/
            // right-aligned text still anchors from its own edge, since
            // that's the edge the text is actually reading from.
            if (layer.align === 'center') layer.pos.x = Math.round(layer.pos.x - grow / 2);
            else if (layer.align === 'right') layer.pos.x = Math.round(layer.pos.x - grow);
            layer.pos.w = neededW;
            div.style.left = (layer.pos.x / TS_DESIGN_W * 100) + '%';
            div.style.width = (layer.pos.w / TS_DESIGN_W * 100) + '%';
          }
          // Still doesn't fit even at the cap — clip instead of spilling
          // past the canvas edge uncontained, and outline it red so it
          // reads as "needs a smaller size". Not a word cropped on purpose (`decor`).
          const stillOverflows = !layer.decor && div.scrollWidth > (layer.pos.w / TS_DESIGN_W * stageRectNow.width) + 1;
          div.style.overflow = stillOverflows ? 'hidden' : '';
          div.style.outline = stillOverflows ? '2px solid var(--red)' : '';
        }
      }

      tsDecorateLayerEl(div, made, true);

      // Double-click to type directly into the shape on the canvas —
      // matches every other design tool
      // instead of forcing a trip to the props panel's separate "Text"
      // field for a one-word edit. A 'custom' binding always qualifies
      // (customText is the one free-typed string a layer has); a 'verse'
      // binding ALSO qualifies, but only in item mode — there, "verse" is
      // that specific song/slide's own lyric line (real words, backed by
      // commitSlideText), not a live scripture auto-detection with nothing
      // of the operator's own to edit. reference/timer/timer-h/m/s stay
      // computed-only either way.
      const editableInPlace = made.binding === 'custom'
        || (made.binding === 'verse' && tsMode === 'item' && tsItemCtx) || !!tsPartTyped(made);
      if (editableInPlace) {
        // A SEPARATE mousedown listener, timed by hand (tsHandleLayerDblClick)
        // rather than a 'click'-based double-click helper — this element is
        // draggable, and tsDecorateLayerEl's OWN mousedown (registered just
        // above) always starts a real drag session first, regardless of
        // what this click turns out to be. Whichever listener runs second
        // still fires normally (stopPropagation only blocks bubbling to
        // ancestors, not sibling listeners on the same element/event), so
        // this can reliably detect "that was the second click" and cancel
        // the drag tsBeginDrag already started before handing off to
        // beginInlineTextEdit — without that cancellation, the pending
        // mouseup still fires tsDragEnd's own full re-render a moment
        // later, which destroyed the just-focused editable field before a
        // single keystroke could land (the "looks like it's calling a
        // transition" flash).
        div.addEventListener('mousedown', (e) => tsHandleLayerDblClick(e, div, made));
      }

      // Load font
      if (layer.font.family !== 'system-ui') loadGoogleFont(layer.font.family);
    }
  };
  // Idle motion runs here too, so it can be judged while editing; build-ins
  // only when Play asked for them.
  const unit = ((stage.clientHeight || TS_DESIGN_H * pxScale) / 100).toFixed(2) + 'px';
  const numbered = numberedStage();
  tsNumbered = numbered;
  if (numbered && !KairoNumbered.ready(activeLook)) KairoNumbered.whenReady(activeLook).then(() => { if (!tsDrag && !tsActiveEdit) renderPreview(); });
  activeLook.layers.forEach(layer => {
    const before = stage.childNodes.length;
    if (numbered) (numbered.from.get(layer) || []).forEach(l => paintLayer(l.binding === 'verse' ? { ...l, shownText: numbered.verse } : l, layer));
    else paintLayer(layer);
    for (let i = before; i < stage.childNodes.length; i++) applyBlendMode(stage.childNodes[i], layer);
    if (!window.KairoMotion) return;
    for (let i = before; i < stage.childNodes.length; i++) window.KairoMotion.animateLayer(stage.childNodes[i], layer, { builds: playing, unit });
  });

  // Auto-fit the verse in the preview so long verses (e.g. Esther 8:9) shrink to fit, as the live
  // renderer's fitVerse() does: the preview never lies about how a long verse lays out on the output.
  fitPreviewVerse(stage, layout);
  checkOverspill();

  // Alignment guides — only while actively dragging/resizing, so the operator
  // can see exactly what a snap locked onto (a breakpoint or another layer's
  // edge) instead of reading it off the Position/Dimension numbers.
  if (tsDrag) {
    if (tsSnapGuides.x != null) {
      const v = document.createElement('div');
      v.className = 'ts-guide ts-guide-v';
      v.style.left = (tsSnapGuides.x / TS_DESIGN_W * 100) + '%';
      stage.appendChild(v);
    }
    if (tsSnapGuides.y != null) {
      const h = document.createElement('div');
      h.className = 'ts-guide ts-guide-h';
      h.style.top = (tsSnapGuides.y / TS_DESIGN_H * 100) + '%';
      stage.appendChild(h);
    }
    // What the gesture is doing, in numbers, under the layer — position while
    // moving, size (and type size, for a text corner) while resizing, the
    // angle while rotating.
    const l = tsDrag.layer, p = l?.pos;
    if (tsDrag.armed && p && tsDrag.mode !== 'group-scale') {
      const badge = document.createElement('div');
      badge.className = 'ts-drag-badge';
      if (tsDrag.mode === 'move') badge.textContent = `X ${p.x}   Y ${p.y}`;
      else if (tsDrag.mode === 'rotate') badge.textContent = `${l.rotation || 0}°`;
      else {
        const h = p.h > 0 ? p.h : Math.round(tsEffectiveH(l, p));
        badge.textContent = `${p.w} × ${h}` + (l.type === 'text' && l.font && tsDrag.startFont && l.font.size !== tsDrag.startFont.size ? `   ${l.font.size} px type` : '');
      }
      const bottom = p.y + (p.h > 0 ? p.h : tsEffectiveH(l, p));
      badge.style.left = ((p.x + p.w / 2) / TS_DESIGN_W * 100) + '%';
      badge.style.top = (Math.min(bottom + 28, TS_DESIGN_H - 10) / TS_DESIGN_H * 100) + '%';
      stage.appendChild(badge);
    }
  }
  // A reference following its verse sits where the output will put it.
  stackFollowers(stage);
  // Drag-a-box selection in progress.
  if (tsMarquee && tsMarquee.armed) {
    const m = tsMarquee.box;
    const r = document.createElement('div');
    r.className = 'ts-marquee';
    r.style.left = (m.x / TS_DESIGN_W * 100) + '%';
    r.style.top = (m.y / TS_DESIGN_H * 100) + '%';
    r.style.width = (m.w / TS_DESIGN_W * 100) + '%';
    r.style.height = (m.h / TS_DESIGN_H * 100) + '%';
    stage.appendChild(r);
  }
}

// ── Drag-a-box selection ──────────────────────────────────────────────────
// Dragging across the canvas's own background (not on a layer) draws a
// selection box; every layer it touches is selected, ready to move, align or
// delete together — the usual artboard gesture. A plain
// click without dragging still selects the background, as before.
function tsBeginMarquee(e, bgLayer) {
  if (e.button !== 0) return;
  const stage = tsStageEl();
  if (!stage) return;
  e.preventDefault(); e.stopPropagation();
  tsCommitActiveEdit(null);
  tsMarquee = { startX: e.clientX, startY: e.clientY, stageRect: stage.getBoundingClientRect(), box: null, armed: false, bgLayer };
  document.addEventListener('mousemove', tsMarqueeMove);
  document.addEventListener('mouseup', tsMarqueeEnd);
}
function tsMarqueeMove(e) {
  if (!tsMarquee) return;
  const { startX, startY, stageRect } = tsMarquee;
  if (!tsMarquee.armed && Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return;
  tsMarquee.armed = true;
  const toX = (cx) => (cx - stageRect.left) / stageRect.width * TS_DESIGN_W;
  const toY = (cy) => (cy - stageRect.top) / stageRect.height * TS_DESIGN_H;
  const x0 = toX(startX), y0 = toY(startY), x1 = toX(e.clientX), y1 = toY(e.clientY);
  tsMarquee.box = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
  if (!tsMarquee.queued) {
    tsMarquee.queued = true;
    requestAnimationFrame(() => { if (tsMarquee) { tsMarquee.queued = false; renderPreview(); } });
  }
}
function tsMarqueeEnd() {
  document.removeEventListener('mousemove', tsMarqueeMove);
  document.removeEventListener('mouseup', tsMarqueeEnd);
  const m = tsMarquee;
  tsMarquee = null;
  if (!m) return;
  if (!m.armed) {
    // Just a click on the background: select it, as before.
    if (m.bgLayer && !m.bgLayer.locked && activeLayer !== m.bgLayer) { activeLayer = m.bgLayer; multiSelectedLayerIds = new Set(); renderLayersList(); renderProps(); }
    renderPreview();
    return;
  }
  const b = m.box;
  const hit = (activeLook?.layers || []).filter(l => {
    if (l.visible === false || l.locked || (l.type === 'background' && !l.pos) || tsCoversCanvas(l)) return false;
    const p = l.pos || measurePos(l);
    const h = p.h > 0 ? p.h : tsEffectiveH(l, p);
    return p.x < b.x + b.w && p.x + p.w > b.x && p.y < b.y + b.h && p.y + h > b.y;
  });
  multiSelectedLayerIds = hit.length > 1 ? new Set(hit.map(l => l.id)) : new Set();
  activeLayer = hit[0] || null;
  renderLayersList();
  renderProps();
  renderPreview();
}

// Preview-side counterpart to display.html's fitVerse(). Same per-layout height
// budget, scaled to the preview stage.
// A selected layer's handles hang outside its box; they are not text, so they're left out of any measurement.
function tsWithoutHandles(el, measure) {
  const handles = [...el.querySelectorAll(':scope > .ts-handle')];
  handles.forEach(h => { h.style.display = 'none'; });
  const result = measure();
  handles.forEach(h => { h.style.display = ''; });
  return result;
}

function fitPreviewVerse(stage, layout) {
  const el = stage.querySelector('[data-binding="verse"]');
  if (!el) return;
  const drawn = (activeLook?.layers || []).find(l => l.id === el.dataset.layerId);
  if (drawn?.shrink === false || tsNumbered) { tsShowShrunkSize(); return; }
  const stageH = stage.clientHeight || 0;
  if (stageH < 20) return;   // not laid out yet — skip
  const FRAC = {
    'lower-third': 0.30, 'lower-third-card': 0.24, 'corner-card': 0.20,
    'ticker': 0.16, 'side-rail': 0.80, 'split-left': 0.84, 'split-right': 0.84,
  };
  // Free-canvas verse box: budget is its own height, or space to stage bottom.
  const vLayer = (activeLook?.layers || []).find(l => l.type === 'text' && l.binding === 'verse' && l.visible !== false);
  const maxH = (vLayer && vLayer.pos)
    ? stageH * (vLayer.pos.h > 0 ? vLayer.pos.h / TS_DESIGN_H : Math.max(0.08, 1 - vLayer.pos.y / TS_DESIGN_H))
    : stageH * (FRAC[layout] || 0.72);
  el.style.fontSize = (parseFloat(el.dataset.baseSize) || parseFloat(el.style.fontSize) || 20) + 'px';
  const song = tsMode === 'item' && tsItemCtx?.item?.type === 'song' && !window.KairoWordSplit?.isPerElementMotion(activeLook?.textAnimation);
  if (song) el.dataset.songLines = '1'; else delete el.dataset.songLines;
  let size = tsWithoutHandles(el, () => fitSongLines(el, stageH / TS_DESIGN_H));
  // Measure unconstrained: a box with an explicit height reports scrollHeight
  // >= that height no matter how small the text gets, so comparing against it
  // would shrink the font to nothing. Release the height while measuring.
  const prevH = el.style.height;
  el.style.height = 'auto';
  let guard = 60;
  while (tsWithoutHandles(el, () => el.scrollHeight) > maxH && size > 6 && guard-- > 0) {
    size = Math.max(6, size * 0.94);
    el.style.fontSize = size.toFixed(1) + 'px';
  }
  el.style.height = prevH;
  tsShowShrunkSize();
}

// Under the Size box: the size the words are really drawn at, when shrinking to fit made it smaller than set.
function tsShowShrunkSize() {
  const note = document.getElementById('ts-shrunk-note');
  if (!note) return;
  const el = tsStageEl()?.querySelector(`[data-layer-id="${CSS.escape(note.dataset.layerId)}"]`);
  const layer = (activeLook?.layers || []).find(l => l.id === note.dataset.layerId);
  const set = layer?.font?.size;
  const drawn = el && set ? Math.round(parseFloat(el.style.fontSize) / parseFloat(el.dataset.baseSize) * set) : set;
  note.textContent = drawn < set ? `Showing at ${drawn} px so it fits the box.` : '';
}
