// KAIRO — One description of a look layer
//
// What a layer of a look is on a slide: whether it shows, its box, its turn, its fill or fit, its text style. Decided here
// once for the output (display.html), the previews and thumbnails (service_look_paint.js) and imported elements
// (pp_render.js); each of them only builds its own elements from the answer. The Theme Studio canvas
// (theme_studio_stage.js) still decides for itself.
// Sizes are pixels of the 1920 × 1080 design, and a renderer that draws smaller passes its scale. Uses the helpers in
// layer_geometry.js, color_utils.js and client_common.js when called, so only the calls need those files loaded.
'use strict';

(function (root) {
  const W = root.KAIRO_DESIGN_W || 1920, H = root.KAIRO_DESIGN_H || 1080;
  const percent = (part, whole) => (part / whole * 100) + '%';

  // A box as CSS. One with no height is as tall as its words, when `auto`.
  function boxCss(pos, auto = false) {
    const css = { left: percent(pos.x, W), top: percent(pos.y, H), width: percent(pos.w, W), right: 'auto', bottom: 'auto' };
    if (!auto || pos.h > 0) css.height = percent(pos.h, H);
    return css;
  }
  const wholeCanvas = () => ({ x: 0, y: 0, w: W, h: H });
  // Where a layer sits and how strongly it shows. An imported element's opacity is 0 to 1, every other layer's 0 to 100.
  function placeOf(layer, pos = layer.pos || wholeCanvas()) {
    return {
      pos, box: boxCss(pos),
      rotate: layer.rotation ? `rotate(${layer.rotation}deg)` : '',
      opacity: layer.type === 'pp' ? layer.opacity ?? 1 : (layer.opacity ?? 100) / 100,
    };
  }

  // A look's layers as one slide has them, bottom to top: the slide's own layers on top of the theme's, in the slide's own
  // order, on the picture or video the Media Bin set as its background.
  function slideLayers(look, style) {
    const own = style || {};
    let layers = [...((look && look.layers) || []), ...(own.__customLayers || [])];
    if (own.__layerOrder) layers = applyLayerOrder(layers, own.__layerOrder);
    if (!(own.bgMedia && own.bgMedia.src)) return layers;
    const media = { id: '__bg-media', type: 'image', name: 'Background (Media Bin)', visible: true,
      src: own.bgMedia.src, fit: 'cover', opacity: 100, radius: 0, pos: wholeCanvas() };
    return [media, ...layers.filter(l => l.type !== 'background')];
  }

  const hasVerse = (layers) => layers.some(l => (l.type === 'text' || l.type === 'pp') && l.binding === 'verse' && l.visible !== false);

  // A reference or translation is a caption of the verse: in a look with a verse layer it waits until there is a verse. In a
  // look with only a reference it always shows.
  function waitsForVerse(layer, slide) {
    if (!slide.hasVerse || (layer.type !== 'text' && layer.type !== 'pp')) return false;
    if (layer.type === 'pp') return layer.binding === 'reference' && !slide.verse;
    return (layer.binding === 'reference' || layer.binding === 'verse_translated') && !String(slide.verse || '').trim();
  }

  // Where a layout puts a canvas background that has no box of its own.
  const LAYOUT_BACKDROPS = {
    'lower-third': { inset: 'auto 0 0 0', height: '40%' },
    ticker: { inset: 'auto 0 0 0', height: '18%' },
    'lower-third-card': { inset: 'auto auto 6% 4%', width: '64%', height: '32%', borderRadius: '12px', overflow: 'hidden' },
    'corner-card': { inset: '6% 4% auto auto', width: '38%', height: '24%', borderRadius: '10px', overflow: 'hidden' },
    'side-rail': { inset: '0 auto 0 0', width: '32%' },
    'split-left': { inset: '0 auto 0 0', width: '50%' },
    'split-right': { inset: '0 0 0 auto', width: '50%' },
  };

  // How a layout draws a text layer, and where. A layer with a box of its own goes there instead, and keeps the rest (a
  // ticker's one line).
  const middle = (shift) => ({ top: '50%', transform: `translateY(${shift}%)` });
  const TIMER_CORNER = { left: 'auto', right: '4%', top: '5%', bottom: 'auto' };
  function layoutText(layout, layer) {
    const by = (places, other) => places[layer.binding] || other;
    if (layout === 'fullscreen') {
      return { left: '0', right: '0', padding: '0 8%',
        ...by({ verse: { ...middle(-65), maxWidth: '100%' }, reference: middle(40), timer: TIMER_CORNER }, middle(-50)) };
    }
    if (layout === 'lower-third') {
      return { left: '0', right: '0', padding: '0 6%', ...by({ verse: { bottom: '14%' }, reference: { bottom: '5%' }, timer: TIMER_CORNER }, { bottom: '10%' }) };
    }
    if (layout === 'ticker') {
      return { left: '0', right: '0', bottom: '3%', padding: '0 3%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
    }
    // Scrolling words over the whole screen.
    if (layout === 'scroll-fill') {
      return { left: '0', right: '0', top: '0', bottom: '0', padding: '0', alignItems: 'center', whiteSpace: 'nowrap', overflow: 'hidden' };
    }
    if (layout === 'lower-third-card') {
      return { left: '4%', width: '64%', padding: '0 3%', bottom: by({ verse: '14%', reference: '32%' }, '20%') };
    }
    if (layout === 'corner-card') {
      return { right: '4%', width: '38%', padding: '0 3%', top: by({ reference: '8%', verse: '15%' }, '11%') };
    }
    if (layout === 'side-rail') {
      return { left: '0', width: '32%', padding: '0 3%', ...middle(by({ verse: -40, reference: 60 }, -50)) };
    }
    // Two languages share one frame: the layer, not the layout, says which half is its own.
    if (layout === 'multi-language') {
      const right = layer.binding === 'verse_translated' || layer.id === 'ref-translated';
      return { [right ? 'right' : 'left']: '0', width: '50%', padding: '0 4%', ...middle(by({ verse: -58, verse_translated: -58 }, 120)) };
    }
    if (layout === 'split-left' || layout === 'split-right') {
      return { [layout === 'split-left' ? 'left' : 'right']: '0', width: '50%', padding: '0 4%',
        ...by({ verse: middle(-58), reference: middle(120), timer: { top: '5%' } }, middle(-50)) };
    }
    return {};
  }

  // A picture layer: `size` is the fit as a background picture's size, `fit` as a video's object-fit.
  function pictureOf(layer, src, fallbackFit) {
    const fit = layer.fit || fallbackFit;
    return { src, video: isVideoLayerSrc(src), fit, size: fit === 'fill' ? '100% 100%' : fit, kenBurns: layer.motion === 'kenburns', radius: layer.radius || 0 };
  }

  // A canvas colour, picture or shape. `background` is null when the layer is not painted at all; `clear` when that leaves
  // the canvas see-through (a shape with no fill is only invisible).
  function fillOf(layer, slide) {
    const css = {
      solid: () => hexOpacity(layer.color, layer.opacity),
      blur: () => hexOpacity(layer.color, layer.opacity),
      gradient: () => gradientCss(layer, c => hexOpacity(c, layer.opacity)),
      image: () => imageFillCss(layer, { small: !!slide.small }),
    }[layer.fill];
    // A clear canvas (its eye is off) paints no full-screen background either.
    const cleared = !!layer.pos && isFullScreenFill(layer, W, H) && lookCanvasClear(slide.look, slide.style);
    const unpainted = cleared || layer.fill === 'none' || layer.fill === 'transparent';
    return {
      background: unpainted ? null : css ? css() : '',
      clear: cleared || (layer.fill === 'transparent' && !layer.pos),
      blurred: layer.fill === 'blur',
      // A picture fades as a whole; the other fills carry the opacity in their colours.
      opacity: layer.fill === 'image' ? (layer.opacity ?? 100) / 100 : 1,
      place: layer.pos ? null : LAYOUT_BACKDROPS[(slide.look && slide.look.layout) || 'fullscreen'] || null,
    };
  }

  // A text layer with the slide's own changes over the theme's, setting by setting: a change of size keeps the theme's font.
  function textOf(layer, ov, slide) {
    const font = { ...layer.font, ...(ov.font || {}) };
    const shadow = { ...(layer.shadow || {}), ...(ov.shadow || {}) };
    const outline = { ...(layer.outline || {}), ...(ov.outline || {}) };
    const opacity = ov.opacity ?? layer.opacity;
    const shade = (hex) => hexOpacity(hex, opacity);
    const pos = ov.pos || layer.pos || null;
    return {
      font, pos, box: pos ? boxCss(pos, true) : null,
      place: layoutText((slide.look && slide.look.layout) || 'fullscreen', layer),
      align: ov.align || layer.align,
      justify: textVAlignCss(layer, ov),
      // A colour set on the slide is plain, unless the slide has a gradient of its own: it wins over the theme's gradient as it does over the theme's colour.
      color: layer.colorFill === 'gradient' && (!ov.color || ov.colorFill === 'gradient')
        ? { background: gradientCss(layer, shade), webkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' }
        : { color: shade(ov.color || layer.color) },
      // The countdown's colours as it runs, at the layer's own opacity so a faded one stays faded.
      states: /^timer(-[hms])?$/.test(layer.binding || '')
        ? { base: shade(ov.color || layer.color), warn: shade(ov.warnColor || layer.warnColor || '#ff9130'), overtime: shade(ov.overtimeColor || layer.overtimeColor || '#ed1c24') }
        : null,
      // The outline and the shadow, as one text-shadow (outlineShadows says why) drawn at `scale`.
      shadowCss: (scale = 1) => [
        ...(outline.enabled ? outlineShadows(outline.width * scale, outline.color) : []),
        ...(shadow.enabled ? [`${shadow.x * scale}px ${shadow.y * scale}px ${shadow.blur * scale}px ${hexOpacity(shadow.color, shadow.opacity)}`] : []),
      ].join(', ') || 'none',
    };
  }

  // The frame and drop shadow of a zone, as a box-shadow drawn at `scale`; '' for none.
  function zoneShadowCss(layer, scale = 1) {
    const px = (n) => (n * scale) + 'px', shadows = [];
    if (layer.frameWidth > 0) shadows.push(`0 0 0 ${px(layer.frameWidth)} ${layer.frameColor || '#ffffff'}`);
    if (Number(layer.shadow) > 0) shadows.push(`0 ${px(layer.shadow * 0.3)} ${px(layer.shadow)} rgba(0,0,0,${(layer.shadowOpacity ?? 60) / 100})`);
    return shadows.join(',');
  }

  // A slide's own changes to a layer, less the ones a screen's style has already made part of it (screens_logic.js withOwnText).
  function ownLeft(layer, ov) {
    if (!layer.ownIn) return ov;
    const { pos, font, align, valign, color, shadow, outline, opacity, shrink, colorFill, color2, gradientStops, gradientGlows, angle, ...rest } = ov;
    return rest;
  }

  // The layer as `slide` shows it, or null when it is not on it. `slide`: { look, style (the slide's own changes, by layer
  // id), hasVerse, verse (the words), words (false: no words at all are up; leave out where that is not known), small }.
  // Answers { layer (with the slide's changes), box, rotate, opacity (0 to 1), waiting (for a verse) } and, by kind of layer,
  // `picture`, `fill`, `text`, `graphic` or `radius`.
  function describe(layer, slide = {}) {
    if (!layer.visible) return null;
    if (layer.showWith === 'words' && slide.words === false) return null;
    const ov = ownLeft(layer, (slide.style || {})[layer.id] || {});
    const own = withLayerOverride(layer, ov);
    const shown = (more, place = placeOf(own)) => ({ layer: own, ...place, waiting: waitsForVerse(own, slide), ...more });
    switch (own.type) {
      case 'image': return shown({ picture: pictureOf(own, own.src, 'contain') });
      case 'image-cycle': return shown({ picture: pictureOf(own, (own.sources || [])[0], 'cover') });
      case 'pp': return shown();
      case 'motion': {
        if (ov.visible === false) return null;
        return shown({ graphic: ov.graphic || own.graphic, opacity: (ov.opacity ?? own.opacity ?? 100) / 100 }, placeOf(own, ov.pos || own.pos));
      }
      case 'background': {
        if (ov.visible === false) return null;
        const layer = withFillOverride(own, ov), fill = fillOf(layer, slide);
        return shown(layer.pos ? { layer, fill } : { layer, fill, pos: null, box: null });
      }
      case 'text': {
        if (ov.visible === false) return null;
        const text = textOf(own, ov, slide);
        // A box from ProPresenter is drawn as it was made there, with this slide's changes on it.
        const made = own.imported && root.KairoPPBoxes && root.KairoPPBoxes.asImported({ ...own, font: text.font, pos: text.pos, align: text.align,
          valign: ov.valign || own.valign, color: ov.color || own.color, opacity: ov.opacity ?? own.opacity, shadow: { ...own.shadow, ...ov.shadow }, outline: { ...own.outline, ...ov.outline } });
        if (made) return { layer: made, ...placeOf(made), waiting: false };
        return shown({ text, pos: text.pos, box: text.box });
      }
      default: return shown({ radius: own.radius || 0 });   // a zone
    }
  }

  // Two looks (or styles, or any plain values) with the same content. What the server passes on comes back with its keys in
  // another order, so their text can't be compared.
  function same(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(k => k in b && same(a[k], b[k]));
  }

  const api = { same, describe, placeOf, slideLayers, hasVerse, boxCss, zoneShadowCss };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoLookLayer = api;
})(typeof window !== 'undefined' ? window : globalThis);
