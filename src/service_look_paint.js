'use strict';

// Paint a look's layers into `host` (must be position:relative and sized).
// Percentages keep this resolution-independent — the exact same math works
// for the full-size editing canvas, a small grid thumbnail, or the top-bar
// live preview, just by rendering into containers of different pixel size.
// `style` is a per-layer-id override map (item.slideStyles[slideIndex]) —
// any text layer (verse, reference, translated line) can have its own
// pos/font/align/color/opacity/shadow/outline/visibility overridden for
// this specific slide, independent of the theme it otherwise inherits.
// `opts.onCommit`/`opts.onSplit` wire the verse-text layer up for in-place
// editing (full-edit canvas only) — omit both to get a read-only render,
// which is what thumbnails and previews want.
// What each layer is (shown or not, box, fill, fit, text style) comes from
// src/look_layer.js, the same answer the output draws from.

// A theme with a number and a heading of its own takes them out of the words, as on the output (numbered_slide.js); any other
// theme as it is. Drawn again once its fonts are here.
function asNumbered(frameHost, look, style, content, opts) {
  const numbered = KairoNumbered.prepare(look, { verse: content?.verseText, reference: content?.referenceText, song: content?.song }, style);
  delete frameHost.__numberedPaint;
  delete frameHost.dataset.over;
  if (!numbered) return { look, style, content };
  const paint = frameHost.__numberedPaint = {};
  if (!KairoNumbered.ready(look)) KairoNumbered.whenReady(look).then(() => { if (frameHost.__numberedPaint === paint && frameHost.isConnected) paintLookLayers(frameHost, look, style, content, opts); });
  if (numbered.over) frameHost.dataset.over = '1';   // more words than the slide holds at a size to read (clipCheck)
  return { look: numbered.look, style: numbered.style, content: { ...content, verseText: numbered.verse } };
}

function paintLookLayers(frameHost, look, style, content, opts = {}) {
  frameHost.classList.remove('is-alpha');
  frameHost.innerHTML = '';
  if (typeof lookHasNoBackdrop === 'function' && lookHasNoBackdrop(look, style)) frameHost.classList.add('is-alpha');
  // A design of another shape than this preview (a portrait slide in a 16:9 card) is drawn in a box of its
  // own shape, contained and centred, the way an output set to Contain shows it (layer_geometry.js canvasFitRect).
  const hw = frameHost.clientWidth || 640, hh = frameHost.clientHeight || hw * DESIGN_H / DESIGN_W;
  const fitBox = canvasFitRect(hw, hh, look && look.canvasSize, 'contain');
  let host = frameHost;
  if (Math.abs(fitBox.w - hw) > 1 || Math.abs(fitBox.h - hh) > 1) {
    host = document.createElement('div');
    host.className = 'look-canvas';
    host.style.cssText = `position:absolute;left:${fitBox.left}px;top:${fitBox.top}px;width:${fitBox.w}px;height:${fitBox.h}px;overflow:hidden;`;
    frameHost.appendChild(host);
  }
  // Text, corners and shadows: pixels of a canvas 1080 high, as on the outputs.
  const scale = fitBox.h / DESIGN_H;
  ({ look, style, content } = asNumbered(frameHost, look, style, content, opts));
  const layers = KairoLookLayer.slideLayers(look, style);
  // Theme cards and slide lists are small: they take a bundled picture's thumbnail.
  const slide = { look, style, hasVerse: KairoLookLayer.hasVerse(layers), verse: content?.verseText, small: scale * DESIGN_W <= 360 };
  // opts.motion: 'live' animates motion layers (the operator's Live
  // Preview and timer monitor); anything else — thumbnails, slide lists,
  // timer cards — shows them paused. opts.builds plays each layer's
  // build-in, for content that has just arrived.
  const motionMode = opts.motion === 'live' ? 'live' : 'still';
  const animOf = (layer) => animOverride(layer, (style || {})[layer.id]);
  const paintOne = (layer) => {
    // Whether it shows, its box, fill, fit and text style: the same answer the output draws from.
    const desc = KairoLookLayer.describe(layer, slide);
    if (!desc || desc.waiting) return;
    layer = desc.layer;
    const placed = (css) => {
      const el = document.createElement('div');
      el.style.cssText = 'position:absolute;' + css;
      Object.assign(el.style, desc.box, { transform: desc.rotate });
      return el;
    };

    // An element imported from ProPresenter, drawn exactly (pp_render.js).
    if (layer.type === 'pp') {
      const c = content || {};
      const ref = c.versionText && c.referenceText && layer.showVersion !== false ? `${c.referenceText} (${c.versionText})` : c.referenceText;
      host.appendChild(window.KairoPP.render(layer, { ...c, referenceText: ref }, { motion: motionMode, scale: (host.clientWidth || fitBox.w) / DESIGN_W, small: true }));
      return;
    }

    if (layer.type === 'background') {
      // Any see-through fill marks the preview, positioned or not; a cleared full-screen one returned above the line.
      if (layer.fill === 'transparent' && !(layer.pos && desc.fill.clear)) frameHost.classList.add('is-alpha');
      if (desc.fill.background === null) return;
      const d = placed(layer.pos ? '' : 'inset:0;');
      if (layer.binding === 'svc-progress') { d.dataset.binding = layer.binding; d.style.transformOrigin = 'left center'; d.style.transform = 'scaleX(0.6)'; }   // a Monitor's progress bar: the editor shows it part filled
      d.style.background = desc.fill.background;
      if (desc.fill.opacity < 1) d.style.opacity = String(desc.fill.opacity);
      applyShapeGeometry(d, layer, scale);
      host.appendChild(d);
      return;
    }
    // A content zone: where slides and verses show. Thumbnails mark it with a soft panel.
    if (layer.type === 'contentzone' || layer.type === 'slidezone' || layer.type === 'mediazone' || layer.type === 'timerzone') {
      const d = placed('background:rgba(255,255,255,0.12);');
      d.style.borderRadius = (desc.radius * scale).toFixed(1) + 'px';
      host.appendChild(d);
      return;
    }
    // A video zone: the live picture's window (see display.html applyVideoZone).
    // Previews and theme cards show it as a dark box with the same corners and frame.
    if (layer.type === 'videozone') {
      const d = placed('background:#000;');
      d.style.borderRadius = (desc.radius * scale).toFixed(1) + 'px';
      if (layer.frameWidth > 0) d.style.boxShadow = `0 0 0 ${(layer.frameWidth * scale).toFixed(1)}px ${layer.frameColor || '#ffffff'}`;
      d.style.transform = '';   // a preview keeps the window level, with no drop shadow
      host.appendChild(d);
      return;
    }
    // Motion graphic (motion_graphics.js) — the same renderer the real
    // output uses, so this preview matches it.
    if (layer.type === 'motion') {
      if (!window.KairoMotion) return;
      const d = placed('');
      d.style.opacity = desc.opacity;
      const delay = opts.builds ? window.KairoMotion.normalizeBuild(animOf(layer).build).delay : 0;
      d.appendChild(window.KairoMotion.build(desc.graphic, { mode: motionMode, box: { w: desc.pos.w, h: desc.pos.h }, delay }));
      host.appendChild(d);
      return;
    }
    const placePicture = (el) => Object.assign(el.style, desc.box, { transform: desc.rotate });   // previews show a picture square and solid
    if (layer.type === 'image') {
      const { fit, video: moving } = desc.picture;
      // An "image" layer whose src is actually a video (Theme Studio's
      // file picker doesn't hard-block it, drag-and-drop never respected
      // accept="image/*") can't play at all through background-image —
      // same fix as display.html's buildLayerDOM, so the monitoring
      // preview agrees with what the real output now does instead of
      // showing a permanently frozen frame.
      if (moving) {
        // Only a live preview (motion 'live': the main window's preview of the screen, a live timer)
        // plays it. A thumbnail shows one still frame, as the media bin's do: each playing thumbnail
        // is a video decoder of its own, and a playlist or Theme Studio full of them pushed the page
        // past macOS's memory limit, which reloads it (4.7.1 on the owner's Mac, 21 Nov 2026).
        const plays = opts.motion === 'live';
        const place = (el) => {
          el.style.cssText = 'position:absolute;background:transparent;';
          el.style.objectFit = fit;
          placePicture(el);
          applyImageLook(el, layer);
          return el;
        };
        const video = () => {
          const v = place(document.createElement('video'));
          v.muted = true; v.playsInline = true;
          if (plays) { v.autoplay = true; v.loop = true; window.KairoVideoCopies.preview(v, layer.src); return v; }
          v.preload = 'metadata';
          v.addEventListener('loadedmetadata', () => {
            try { v.currentTime = Math.min(0.1, (v.duration || 1) / 2); } catch {}
          }, { once: true });
          v.src = authedMediaUrl(layer.src);
          return v;
        };
        // The thumbnail's frame is a small picture the server cut; the video itself only when it has none.
        const still = plays ? null : window.KairoVideoCopies?.still(layer.src);
        if (still) {
          const img = place(document.createElement('img'));
          img.alt = ''; img.decoding = 'async';
          img.addEventListener('error', () => (layer.crop ? img.closest('div[data-cropped]') || img : img).replaceWith(croppedBox(video(), layer, fit)), { once: true });
          img.src = still;
          host.appendChild(croppedBox(img, layer, fit));
          return;
        }
        const v = video();
        host.appendChild(croppedBox(v, layer, fit));
        if (plays) v.play().catch(() => {});
        return;
      }
      const d = layer.draw ? layer.draw(Math.min(1, scale * (window.devicePixelRatio || 1))) : document.createElement('div');
      d.style.cssText = 'position:absolute;background-position:center;background-repeat:no-repeat;';
      d.style.backgroundSize = desc.picture.size;
      placePicture(d);
      // Ken Burns (layer.motion) is a continuous 1.0x→1.12x drift on the
      // real output — this thumbnail is a static snapshot with no per-
      // tick refresh, so it can't replay that, but pinning it to the
      // animation's exact starting frame (scale 1, its LEAST zoomed
      // point) meant the live output almost always looked more zoomed in
      // than the thumbnail promised, since most of the time it's
      // somewhere past that starting point. A fixed mid-drift scale
      // approximates what a glance at the real output usually looks like
      // instead of its one least-zoomed instant.
      if (desc.picture.kenBurns) {
        d.style.transform = desc.rotate + ' scale(1.06)';
        d.style.transformOrigin = 'center';
      }
      if (layer.src) d.style.backgroundImage = cssUrl(layer.src);
      applyImageLook(d, layer);
      host.appendChild(croppedBox(d, layer, fit));
      return;
    }
    if (layer.type === 'image-cycle') {
      // Same "always frame 0" rule as app.js's canvas — this preview
      // mirror doesn't get a live per-second countdown tick at all, only
      // the real output (display.html's handleTimerTick) does.
      const sources = layer.sources || [];
      if (!sources.length) return;
      const d = document.createElement('div');
      d.style.cssText = 'position:absolute;background-position:center;background-repeat:no-repeat;';
      d.style.backgroundSize = desc.picture.size;
      placePicture(d);
      d.style.backgroundImage = cssUrl(sources[0]);
      applyImageLook(d, layer);
      host.appendChild(d);
      return;
    }
    if (layer.type !== 'text') return;
    const t = desc.text;

    const isVerse = layer.binding === 'verse';
    const isTranslated = layer.binding === 'verse_translated';
    const isReference = layer.binding === 'reference';
    const isTimer = layer.binding === 'timer';
    // Individual hour/minute/second parts (see display.html's timeParts)
    // — the piece of the preview's own time, same as isTimer's content
    // pick below; this preview mirror never ticks live either way.
    const isTimerPart = layer.binding === 'timer-h' || layer.binding === 'timer-m' || layer.binding === 'timer-s';
    // Thumbnails (the accordion's slide-preview grid) skip the reference/
    // title caption — at that size it just overlaps the verse text rather
    // than reading as a separate line, and the verse text is the whole
    // point of the preview anyway.
    if (opts.hideReference && isReference) return;

    const d = document.createElement('div');
    d.className = 'svc-canvas-text' + (isVerse ? ' is-verse' : '');
    // Tag the binding so the live countdown can find this element after
    // paint — app.js's onTimerAction writes each tick into
    // [data-binding="timer"], mirroring display.html's real output.
    if (layer.binding) d.dataset.binding = layer.binding;
    d.dataset.layerId = layer.id || '';
    if (layer.decor || layer.rotation) d.dataset.decor = '1';   // cropped on purpose (or turned on its side, like the big ghost countdown): markClipped skips it
    if (layer.follows) d.dataset.follows = layer.follows; // stackFollowers, below
    d.style.position = 'absolute';
    d.style.display = 'flex';
    d.style.flexDirection = 'column';
    d.style.justifyContent = t.justify;
    // A layer placed by an old layout preset has no box of its own: a preview gives it one across the middle.
    Object.assign(d.style, t.box || KairoLookLayer.boxCss({ x: 100, y: 400, w: DESIGN_W - 200, h: 0 }, true), { transform: desc.rotate });
    // Entrance (layer.entrance, renderTextProps' Effects tab) — this
    // painter always positions via plain left/top (no layout-preset
    // centering transform to conflict with, unlike app.js's canvas), so
    // it's safe to apply unconditionally.
    if (layer.entrance === 'fade-up') d.style.animation = 'kairo-text-in 700ms ease-out both';
    // A preview stays a clean, contained picture whatever its words do: they are cut a little past their box, which leaves room for
    // a slanted or script letter leaning out of it, as on the output (church, 25 Dec 2026: the F of "OF" was cut).
    d.style.clipPath = 'inset(-0.2em -0.4em)';
    if (layer.within) d.dataset.within = JSON.stringify(layer.within);
    if (layer.flow !== undefined) d.dataset.flow = layer.flow;
    // Shrink to fit off: the words run past the box, as on the output.
    if (layer.shrink === false) { d.dataset.noShrink = '1'; d.style.clipPath = ''; }

    // The family set on this slide counts over the exact face an imported box asks for (font.ps).
    d.style.fontFamily = textFontFamilyCss((style || {})[layer.id]?.font?.family ? { ...t.font, ps: null } : t.font);
    // To a hundredth, and with `pre-line` no room for the space at a line's end (typing needs it): lines break as on the output.
    Object.assign(d.style, { fontSize: (t.font.size * scale).toFixed(2) + 'px', fontWeight: t.font.weight, whiteSpace: isVerse && opts.onCommit ? '' : 'pre-line' });
    d.style.fontStyle = t.font.italic ? 'italic' : 'normal';
    d.style.lineHeight = t.font.lineHeight;
    d.style.letterSpacing = (t.font.letterSpacing * scale).toFixed(2) + 'px';
    d.style.textTransform = t.font.transform;
    d.style.textAlign = t.align;
    Object.assign(d.style, t.color, { textShadow: t.shadowCss(scale), fontVariantNumeric: evenDigits(t.font) });
    if (t.states) {
      // Timer state colours (see display.html buildLayerDOM) — onTimerAction
      // recolours the element as the countdown enters warning / overtime.
      d.dataset.baseColor = t.states.base;
      d.dataset.warnColor = t.states.warn;
      d.dataset.overtimeColor = t.states.overtime;
    }
    // Lyrics — Motion's per-word/per-character reveal only applies to the
    // verse text, and only when this painter isn't also being used as a
    // live contentEditable field (Full-scale edit's in-place editing) —
    // typing into individual word/character spans would fight normal
    // caret/selection behavior, so that case stays plain text regardless
    // of animation.
    const editable = isVerse && !!opts.onCommit;
    if (content.song && isVerse && !editable && !window.KairoWordSplit?.isPerElementMotion(look?.textAnimation)) d.dataset.songLines = '1';
    if (isVerse && !editable && window.KairoWordSplit?.applyMotionText(d, look?.textAnimation, window.KairoSongTranslations ? window.KairoSongTranslations.stripMarks(content.verseText) : content.verseText, look?.textAnimationSpeed || 1, { color: layer.secondColor || look?.textHighlightColor, intensity: look?.textAnimationIntensity, still: !!opts.still, accentColor: layer.accentColor, around: content.around })) {
      // handled
    } else {
      const hasTimerTemplate = layer.binding === 'custom' && typeof layer.customText === 'string' && layer.customText.includes('{timer}');
      const text = isVerse ? content.verseText
        : isTranslated ? (content.translatedText || '')
        : isReference ? (content.versionText && content.referenceText && layer.showVersion !== false ? `${content.referenceText} (${content.versionText})` : (content.referenceText || ''))
        : isTimer ? (content.timerText || '')
        : isTimerPart ? timerPartText(layer.binding, content.timerText, look.layers)
        : hasTimerTemplate ? layer.customText.replace('{timer}', content.timerText || '0:00')
        : (window.KAIRO_MONITOR_SAMPLES || {})[layer.binding] || (layer.customText || '');
      // "*word*" in the accent colour — not while the text is being typed
      // into in place, where the markup must stay visible.
      if (isVerse && !editable && window.KairoSongTranslations?.hasMarks(text)) d.innerHTML = window.KairoSongTranslations.subHtml(text);   // a song with English under each line
      else if (!editable && hasRoleLines(text, layer.roles)) d.innerHTML = rolesHtml(text, layer.roles);   // call and response
      else if (!editable && hasNotes(text, layer.notes)) d.innerHTML = notesHtml(text, layer.notes);   // sermon notes
      else if (!editable && !isTimer && !isTimerPart && !hasTimerTemplate && hasAccentMarkup(text, layer.accentColor)) d.innerHTML = accentHtml(text, layer.accentColor);
      else d.textContent = text;
      if (hasTimerTemplate) d.dataset.timerTemplate = layer.customText;
    }

    if (isVerse && opts.onCommit) {
      d.contentEditable = 'true';
      d.spellcheck = false;
      d.addEventListener('blur', () => opts.onCommit(d.innerText));
      d.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); d.blur(); return; }
        // Plain Enter = new line, same slide (default contentEditable
        // behaviour). Shift+Enter = break into a new slide at the caret —
        // right-click gives the same action for anyone who reaches for a
        // mouse instead.
        if (e.key === 'Enter' && e.shiftKey) {
          e.preventDefault();
          opts.onSplit?.(d);
        }
      });
      d.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        opts.onSplit?.(d);
      });
      d.addEventListener('mousedown', (e) => e.stopPropagation());
    }
    host.appendChild(d);
  };
  // Idle motion only where things move at all (motionMode 'live'); one
  // percent of this host's height is the unit, so a float covers the same
  // share of the screen as on the output.
  const unit = ((host.clientHeight || DESIGN_H * scale) / 100).toFixed(2) + 'px';
  host.style.isolation = 'isolate';   // blend modes stay inside this slide
  layers.forEach(layer => {
    const before = host.childNodes.length;
    paintOne(layer);
    for (let i = before; i < host.childNodes.length; i++) applyBlendMode(host.childNodes[i], layer, (style || {})[layer.id]);
    if (!window.KairoMotion || motionMode !== 'live') return;
    const anim = animOf(layer);
    for (let i = before; i < host.childNodes.length; i++) window.KairoMotion.animateLayer(host.childNodes[i], anim, { builds: !!opts.builds, unit });
  });
  // Long verses and times shrink to their box as on the output; then a reference following its
  // verse is placed (again next frame, for a host only now being attached or sized).
  const fitAndStack = () => {
    host.querySelectorAll('[data-binding="timer"]').forEach(fitTime);
    host.querySelectorAll('[data-binding="verse"],[data-binding="verse_translated"]').forEach(el => {
      if (el.isContentEditable || el.dataset.noShrink) return;
      if (el.dataset.songLines) {
        if (!el.dataset.designedSize) el.dataset.designedSize = el.style.fontSize;
        el.style.fontSize = el.dataset.designedSize;
        fitSongLines(el, scale);
      }
      if (el.style.height) fitTextToBox(el);
    });
    stackFollowers(host);
    clearTexts(host);
  };
  fitAndStack();
  requestAnimationFrame(fitAndStack);
  // A song's lines are sized by their width, so they are sized again once their own font is in.
  const line = host.querySelector('[data-song-lines]');
  const face = line && `${line.style.fontWeight} ${line.style.fontSize} ${line.style.fontFamily}`;
  if (face && document.fonts && !document.fonts.check(face)) document.fonts.load(face).then(() => { if (line.isConnected) fitAndStack(); }, () => {});
}

// Small live preview of a look's layers, shared by every theme picker in
// the app (Theme Studio's own list in app.js, and the Slides/Bible theme
// popovers below) so they all show the same thumbnail for the same theme
// rather than app.js and service.js drifting into two implementations.
// Reuses paintLookLayers unchanged — laying the real content out at full
// 1920x1080 in an absolutely-positioned inner div, then shrinking the
// whole thing with a CSS transform, means every shadow/radius/letter-
// spacing px value computes correctly at full scale before being
// uniformly scaled down, same as it would look rendered at full size and
// then visually shrunk. Also flags a genuinely-transparent canvas (the
// 'is-alpha' class paintLookLayers itself sets) with a checkerboard
// background instead of leaving it a flat, indistinguishable black box.
const THUMB_W = 56;
function paintLookThumbnail(container, look) {
  container.innerHTML = '';
  const inner = document.createElement('div');
  const scale = THUMB_W / DESIGN_W;
  inner.style.cssText = `position:absolute;top:0;left:0;width:${DESIGN_W}px;height:${DESIGN_H}px;transform:scale(${scale});transform-origin:top left;`;
  container.appendChild(inner);
  paintLookLayers(inner, look, {}, { verseText: KairoNumbered.used(look) ? KairoNumbered.SAMPLE : 'Sample text', around: window.KairoLyricLayout?.FLOW_SAMPLE, referenceText: 'Reference', translatedText: '' }, { still: true });
  container.classList.toggle('is-transparent-thumb', inner.classList.contains('is-alpha'));
}

// One grouped theme list for every theme picker (per-item, Bible, outputs):
// each parent (Bible, Lyrics, Slides, an imported bundle) is a row with a
// chevron that opens its themes, each with its small preview. Themes that
// belong to no group stay as plain rows. The group holding the current
// theme starts open; the rest start closed.
// The theme groups made for an item's kind of content: listed first (none: no order).
function themeSectionsFor(item) {
  if (!item) return null;
  if (item.type === 'timer') return ['grp-timer'];
  if (item.type === 'song') return ['grp-lyrics'];
  if (item.type === 'scripture') return ['grp-bible', 'grp-numbered'];
  if (item.type === 'slides') return ['grp-slides', 'grp-warm', 'grp-numbered'];
  return null;
}
function buildThemeTree(allLooks, buildRow, currentId, opts = {}) {
  // Screen themes (a video zone and the verse side by side) belong to Director mode's Layouts,
  // which pick them in their own list: as a slide's or an output's theme one stayed after
  // Director mode was off, showing an empty video zone on the normal screen.
  allLooks = allLooks.filter(l => l.groupId !== 'grp-screen');
  // Monitor layouts are only for Monitor outputs; everywhere else they aren't themes.
  allLooks = allLooks.filter(l => (l.groupId === 'grp-monitor') === !!opts.monitor);
  // A theme Kairo no longer offers shows only where it is the one in use.
  allLooks = allLooks.filter(l => l.id === currentId || !window.isRetiredTheme?.(l));
  // Picking a theme for one kind of content (opts.sections: its groups) lists those first, then every other section: any
  // theme can be used for anything. All closed, the one in use named on its section, so every section is in sight at once.
  if (opts.sections && opts.sections.length) {
    const first = (l) => !!l.groupId && opts.sections.includes(l.groupId);
    allLooks = [...allLooks.filter(first), ...allLooks.filter(l => !first(l))];
  }
  const root = document.createElement('div');
  root.className = 'thm-tree';
  const seen = new Set();
  allLooks.forEach(l => {
    if (!l.groupId) { root.appendChild(buildRow(l)); return; }
    if (seen.has(l.groupId)) return;
    seen.add(l.groupId);
    const kids = allLooks.filter(g => g.groupId === l.groupId);
    const group = document.createElement('div');
    group.className = 'thm-group';
    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'thm-group-head';
    const used = kids.find(k => k.id === currentId);
    head.setAttribute('aria-expanded', 'false');
    const thumb = document.createElement('div');
    thumb.className = 'ts-theme-thumb';
    paintLookThumbnail(thumb, used || kids[0]);
    const name = document.createElement('span');
    name.className = 'thm-group-name';
    name.textContent = l.groupName || 'Theme';
    const count = document.createElement('span');
    count.className = 'thm-group-count';
    count.textContent = used ? used.name.replace(`${l.groupName} — `, '') : String(kids.length);
    const chev = document.createElement('span');
    chev.className = 'thm-group-chev';
    chev.setAttribute('aria-hidden', 'true');
    chev.textContent = '›';
    head.append(thumb, name, count, chev);
    head._flyout = (panel) => kids.forEach(k => panel.appendChild(buildRow(k)));   // beside the row (service_popovers.js)
    group.append(head);
    root.appendChild(group);
  });
  return root;
}
