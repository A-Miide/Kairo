// KAIRO — Shared layer-rendering helpers
//
// Previously copy-pasted byte-identically (apart from indentation) across
// app.js (Theme Studio's editing canvas), service.js (the operator's live
// preview/thumbnails), and display.html (the actual output window) — same
// problem color_utils.js already fixed for hexToRgb/hexOpacity: a fix to
// one copy silently didn't propagate to the others. Confirmed drift had
// already started (service.js's applyShapeGeometry omitted the .toFixed(1)
// rounding app.js's copy had). This is the single canonical version, loaded
// before app.js/service.js/display.html's inline script.
'use strict';

// A theme "image" layer's src is occasionally an actual video file — Theme
// Studio's file picker doesn't hard-block it (native OS dialogs don't
// strictly enforce accept="image/*") and drag-and-drop never respected
// that hint either. data: URIs carry their real MIME type; http(s)/blob
// URLs fall back to the file extension.
function isVideoLayerSrc(src) {
  if (!src) return false;
  if (/^data:video\//i.test(src)) return true;
  return /\.(mp4|webm|mov|m4v|ogv)(\?|#|$)/i.test(src);
}

// Shape rendering for free-canvas background/shape layers. `radius` is
// either a plain number (treated as a px scale factor, the editor
// canvas's and live-preview's own unit) or a function `(radius) => cssValue`
// for callers using a different unit system (display.html's output stage
// works in vh off its own DESIGN_H, not px, so it passes a closure instead).
function applyShapeGeometry(div, layer, radius) {
  const shape = layer.shape || 'rect';
  div.style.clipPath = '';
  if (shape === 'ellipse') {
    div.style.borderRadius = '50%';
  } else if (shape === 'pill') {
    div.style.borderRadius = '999px';
  } else if (shape === 'triangle') {
    div.style.borderRadius = '0';
    div.style.clipPath = 'polygon(50% 0%, 0% 100%, 100% 100%)';
  } else if (shape === 'diamond') {
    div.style.borderRadius = '0';
    div.style.clipPath = 'polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)';
  } else if (Array.isArray(layer.corners) && layer.corners.length === 4) {
    // Each corner its own rounding: top-left, top-right, bottom-right, bottom-left.
    div.style.borderRadius = layer.corners.map(r => (typeof radius === 'function' ? radius(r) : (r * radius).toFixed(1) + 'px')).join(' ');
  } else if (layer.radius) {
    div.style.borderRadius = typeof radius === 'function'
      ? radius(layer.radius)
      : (layer.radius * radius).toFixed(1) + 'px';
  }
  // A shape cut to its own outline: points as [x%, y%] of its box (a fold of light, a corner plane).
  if (Array.isArray(layer.clip) && layer.clip.length >= 3) {
    div.style.borderRadius = '0';
    div.style.clipPath = `polygon(${layer.clip.map(([x, y]) => `${x}% ${y}%`).join(', ')})`;
  }
  const px = (n) => (typeof radius === 'function' ? radius(n) : (n * radius).toFixed(1) + 'px');
  if (layer.glass) applyGlass(div, layer, radius);
  // Shadows under the shape: its own drop shadow (Style → Shadow), and a lifted card's.
  const shadows = [];
  const d = layer.drop;
  if (d && d.enabled) {
    const n = parseInt(String(d.color || '#000000').replace('#', '').slice(0, 6), 16) || 0;
    shadows.push(`${px(d.x || 0)} ${px(d.y || 0)} ${px(d.blur || 0)} rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${(d.opacity ?? 45) / 100})`);
  }
  if (layer.lift) shadows.push(`0 ${px(36)} ${px(80)} -${px(10)} rgba(0,0,0,0.45)`, `0 ${px(8)} ${px(20)} rgba(0,0,0,0.18)`);
  if (shadows.length) div.style.boxShadow = [div.style.boxShadow, ...shadows].filter(Boolean).join(', ');
  // A stroke: a line around the shape, inside its edge.
  const st = layer.stroke;
  if (st && st.enabled && st.width > 0) {
    div.style.boxSizing = 'border-box';
    div.style.border = `${px(st.width)} solid ${st.color || '#FFFFFF'}`;
  }
}

// Liquid glass: a shape that frosts what's behind it. Its colour becomes a faint tint (its opacity
// is how strong). The light follows the owner's CleanFrame glass: a top-left light catch and a 135°
// sheen, a bright refractive top rim over a fine all-round rim, a soft bounce along the bottom, an
// inner glow, and a faint cool halo. A light blur keeps words on it readable. Shared by the editor,
// the previews and the output, after each has set the shape's fill.
function applyGlass(div, layer, radius) {
  const px = (n) => (typeof radius === 'function' ? radius(n) : (n * radius).toFixed(1) + 'px');
  const n = parseInt(String(layer.color || '#FFFFFF').replace('#', '').slice(0, 6), 16) || 0xFFFFFF;
  const tint = `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.min(layer.opacity ?? 10, 40) / 100})`;
  div.style.opacity = '';
  div.style.background = 'linear-gradient(135deg, rgba(255,255,255,0.38), rgba(255,255,255,0) 42%), '
    + 'radial-gradient(120% 80% at 20% -10%, rgba(255,255,255,0.28), rgba(255,255,255,0) 55%), ' + tint;
  const blur = `blur(${px(layer.glassBlur ?? 22)}) saturate(1.5)`;
  div.style.backdropFilter = blur;
  div.style.webkitBackdropFilter = blur;
  div.style.border = '0';
  div.style.boxShadow = [
    `inset 0 ${px(2)} ${px(1)} rgba(255,255,255,0.78)`,
    `inset 0 0 0 ${px(1.5)} rgba(255,255,255,0.32)`,
    `inset 0 -${px(3)} ${px(6)} rgba(255,255,255,0.2)`,
    `inset 0 ${px(10)} ${px(22)} rgba(255,255,255,0.07)`,
    `0 ${px(3)} ${px(22)} rgba(150,190,255,0.18)`,
    `0 ${px(26)} ${px(64)} -${px(24)} rgba(6,10,14,0.5)`,
  ].join(', ');
}

// Reconciles a stored layer id order against the layers actually present —
// a layer deleted since the order was saved is simply skipped, and any
// layer not mentioned in `orderIds` (added after the order was last saved)
// keeps its original relative position, appended at the end.
function applyLayerOrder(layers, orderIds) {
  if (!orderIds || !orderIds.length) return layers;
  const byId = new Map(layers.map(l => [l.id, l]));
  const ordered = [];
  orderIds.forEach(id => {
    const l = byId.get(id);
    if (l) { ordered.push(l); byId.delete(id); }
  });
  layers.forEach(l => { if (byId.has(l.id)) ordered.push(l); });
  return ordered;
}

// Parses a loosely-typed clock-time string ("9", "930", "9:30", "9:30pm",
// "21:30") into a canonical "HH:MM" (24h). Returns null for anything it
// can't confidently resolve. A bare hour with no am/pm (e.g. "9:30") is
// disambiguated to whichever of the two 12h readings is soonest from now —
// the common case ("set the timer to end at 9:30") almost always means the
// next such time, not one that already passed twelve hours ago today.
function resolveFlexibleTime(raw) {
  // "9:30 a.m." (how some locales write it, and the editor shows it) reads
  // as "9:30am".
  const s = (raw || '').trim().toLowerCase().replace(/[\s.]+/g, '');
  const m = s.match(/^(\d{1,2}):?(\d{2})(am|pm)?$/);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  const ampm = m[3];
  if (min > 59) return null;
  const fmt = (hh) => `${String(hh).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  if (ampm) {
    if (h < 1 || h > 12) return null;
    if (ampm === 'pm' && h !== 12) h += 12;
    if (ampm === 'am' && h === 12) h = 0;
    return fmt(h);
  }
  if (h > 23) return null;
  if (h === 0 || h > 12) return fmt(h); // already unambiguous
  const now = new Date();
  const candidates = h === 12 ? [12, 0] : [h, h + 12];
  let best = null, bestDelta = Infinity;
  candidates.forEach(hh => {
    const d = new Date(now);
    d.setHours(hh, min, 0, 0);
    let delta = d.getTime() - now.getTime();
    if (delta < 0) delta += 24 * 60 * 60 * 1000; // that reading's already passed today — compare against tomorrow's instead
    if (delta < bestDelta) { bestDelta = delta; best = hh; }
  });
  return fmt(best);
}

// Simulates a text outline as a ring of sharp (0-blur) text-shadows instead
// of -webkit-text-stroke. Confirmed on real hardware: this WebKit build
// (macOS 27, a pre-release version) corrupts glyph rendering the moment
// -webkit-text-stroke is applied to bold/large text — fragments of the
// stroke's own triangulated outline bleed into the visible glyphs — even
// with NO text-shadow involved at all. A plain text-shadow (any blur, any
// count) renders perfectly clean on the same build, so this sidesteps the
// broken code path entirely rather than working around it. `steps` scales
// with width so a thicker outline still reads as a smooth ring rather than
// a visible octagon of dots.
function outlineShadows(width, color) {
  const steps = Math.max(8, Math.round(width * 6));
  const shadows = [];
  for (let i = 0; i < steps; i++) {
    const angle = (i / steps) * 2 * Math.PI;
    shadows.push(`${(Math.cos(angle) * width).toFixed(2)}px ${(Math.sin(angle) * width).toFixed(2)}px 0 ${color}`);
  }
  return shadows;
}

// A text layer with an accent colour shows "*word*" in that colour, without
// the asterisks — how a two-tone headline ("FIRST TIME / *WITH US?*") is
// written as one editable layer. Only when the layer has an accent colour
// and the text actually carries the markup; otherwise text renders as-is.
function hasAccentMarkup(text, color) {
  return !!color && typeof text === 'string' && /\*[^*\n]+\*/.test(text);
}
// One wrapping span: a text layer's box is a flex column, where loose runs of
// text and spans would each become a row of their own.
function accentHtml(text, color) {
  const esc = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safe = /^#[0-9a-f]{3,8}$/i.test(color || '') ? color : '#e3cf6c';
  return '<span class="kairo-rich" style="white-space:pre-line">'
    + esc.replace(/\*([^*\n]+)\*/g, (_, w) => `<span class="kairo-accent" style="color:${safe}">${w}</span>`)
    + '</span>';
}

// Call and response: a text layer with `roles` colours ({ caller, responder, both }) draws each line that starts with a
// speaker ("Leader:", "People:", "All:"…) in that speaker's colour, the name small above it. Lines with no speaker
// carry on the part above them. One slide holds the whole exchange, each voice told apart by colour.
const ROLE_WORDS = {
  caller: ['caller', 'leader', 'minister', 'pastor', 'reader', 'one', 'priest', 'celebrant'],
  responder: ['responder', 'people', 'congregation', 'response', 'church', 'many'],
  both: ['both', 'all', 'everyone', 'together', 'unison'],
};
function roleOfLine(line) {
  const m = /^\s*([A-Za-z][A-Za-z ]{0,18}):\s*(.*)$/.exec(String(line));
  if (!m) return null;
  const word = m[1].trim().toLowerCase();
  const role = Object.keys(ROLE_WORDS).find(r => ROLE_WORDS[r].includes(word));
  return role ? { role, label: m[1].trim(), text: m[2] } : null;
}
function hasRoleLines(text, roles) {
  return !!roles && typeof text === 'string' && text.split('\n').some(l => roleOfLine(l));
}
function rolesHtml(text, roles) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const colour = (c) => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : 'inherit');
  const parts = [];
  for (const line of String(text).split('\n')) {
    const r = roleOfLine(line);
    if (r) parts.push({ role: r.role, label: r.label, lines: r.text ? [r.text] : [] });
    else if (line.trim()) (parts.length ? parts[parts.length - 1].lines : (parts.push({ role: null, label: '', lines: [] }), parts[0].lines)).push(line.trim());
  }
  return '<span class="kairo-rich kairo-roles" style="display:block">' + parts.map((p, i) => {
    const c = colour(p.role && roles[p.role]);
    const tag = p.label ? `<span class="kairo-role-tag" style="display:block;font-size:0.4em;font-weight:800;letter-spacing:0.2em;text-transform:uppercase;line-height:1.4;margin-bottom:0.1em">${esc(p.label)}</span>` : '';
    return `<span class="kairo-role kairo-role-${p.role || 'none'}" style="display:block;color:${c};${p.role === 'both' ? 'font-weight:800;' : ''}${i ? 'margin-top:0.45em' : ''}">${tag}${esc(p.lines.join('\n')).replace(/\n/g, '<br>')}</span>`;
  }).join('') + '</span>';
}

// Sermon notes: a text layer with `notes` ({ font, color, marker }) draws the slide's first line as its heading and every
// line after it as a point. A point typed with its own number or bullet keeps the number; a bullet becomes the theme's
// mark. One short line on its own is a statement, drawn like a heading; a longer one (a verse) is drawn plainly.
const NOTES_HEADING_MAX = 70;   // a longer first line is a sentence, not a heading
function notesOf(text) {
  const lines = String(text).split('\n').map(l => l.trim()).filter(Boolean);
  if (!lines.length || (lines.length === 1 && lines[0].length > NOTES_HEADING_MAX)) return null;
  const pointOf = (l) => {
    const m = /^(?:([0-9]{1,2}[.)])|[•●▪◦‣–—-])\s+(\S.*)$/.exec(l);
    return m ? { mark: m[1] || '', text: m[2], marked: true } : { mark: '', text: l, marked: false };
  };
  const heading = !pointOf(lines[0]).marked && lines[0].length <= NOTES_HEADING_MAX ? lines.shift() : '';
  return { heading, points: lines.map(pointOf) };
}
function hasNotes(text, notes) { return !!notes && typeof text === 'string' && !!notesOf(text); }
function notesHtml(text, notes) {
  const colour = (c) => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : 'inherit');
  const words = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\*([^*\n]+)\*/g, (_, w) => `<span class="kairo-accent" style="color:${colour(notes.marker)}">${w}</span>`);
  const font = String(notes.font || '').replace(/[^\w \-]/g, '');
  const { heading, points } = notesOf(text);
  return '<span class="kairo-rich kairo-notes" style="display:block">'
    + (heading ? `<span class="kairo-notes-heading" style="display:block;font-size:2.3em;line-height:1;text-wrap:balance;font-weight:400;${points.length ? 'margin-bottom:0.35em;' : ''}color:${colour(notes.color)};${font ? `font-family:'${font}',sans-serif` : ''}">${words(heading)}</span>` : '')
    + points.map((p, i) => `<span class="kairo-notes-point" style="display:block;position:relative;padding-left:${p.mark ? '1.5em' : '0.95em'};${i ? 'margin-top:0.5em' : ''}">`
      + (p.mark ? `<span style="position:absolute;left:0;font-weight:800;color:${colour(notes.marker)}">${words(p.mark)}</span>`
        : `<span style="position:absolute;left:0;top:0.5em;width:0.34em;height:0.34em;background:${colour(notes.marker)}"></span>`)
      + `${words(p.text)}</span>`).join('') + '</span>';
}
window.hasNotes = hasNotes; window.notesHtml = notesHtml; window.notesOf = notesOf;

// Photo treatments for image and image-cycle layers: black & white
// (layer.grayscale, 0-100) and a soft fade into whatever is behind it from
// one edge (layer.fade: { side: 'left'|'right'|'top'|'bottom', amount: 0-100,
// the share of the image the fade covers}) — the washed-back photo half of an
// announcement slide. The grayscale also goes in --km-filter, which the
// animations that animate `filter` (motion_graphics.js: Blur in, Pulse) keep
// in their own filter lists — an animated filter replaces the element's own
// for as long as it runs.
function applyImageLook(el, layer) {
  if (!el || !layer) return;
  const gs = Math.max(0, Math.min(100, Number(layer.grayscale) || 0));
  // One of Kairo's grey pictures, drawn in its three colours (slide_colors.js).
  const tint = window.KairoSlideColors ? window.KairoSlideColors.filterFor(layer) : '';
  const look = [tint, gs > 0 ? `grayscale(${gs}%)` : ''].filter(Boolean).join(' ');
  if (look) {
    el.style.filter = look;
    el.style.setProperty('--km-filter', look);
  }
  const f = layer.fade;
  const dir = f && { left: 'to right', right: 'to left', top: 'to bottom', bottom: 'to top' }[f.side];
  const amount = Math.max(0, Math.min(100, Number(f && f.amount) || 0));
  if (dir && amount > 0) {
    const mask = `linear-gradient(${dir}, rgba(0,0,0,0) 0%, #000 ${amount}%)`;
    el.style.webkitMaskImage = mask;
    el.style.maskImage = mask;
  }
}

// A background layer (the canvas fill or a shape) can be filled with a
// picture: one of the bundled backgrounds (src 'backgrounds/<id>.jpg', listed
// in backgrounds/backgrounds.js) or the operator's own. `dim` (0-90) darkens
// it so white text stays legible; `color` shows while it loads. Small renders
// (theme cards, slide lists) take the bundled picture's thumbnail — WebKit
// decodes an image at full size however small it's drawn.
function imageFillCss(layer, opts = {}) {
  let src = String(layer.src || '');
  if (opts.small) src = src.replace(/^backgrounds\/([\w-]+)\.jpg$/, 'backgrounds/thumbs/$1.jpg');
  const url = 'url("' + src.replace(/["\\\n\r]/g, c => encodeURIComponent(c)) + '")';
  const dim = Math.max(0, Math.min(90, Number(layer.dim) || 0)) / 100;
  const shade = dim > 0 ? `linear-gradient(rgba(0,0,0,${dim}), rgba(0,0,0,${dim})), ` : '';
  const base = /^#[0-9a-f]{3,8}$/i.test(layer.color || '') ? layer.color : '#000';
  return `${shade}${url} center / cover no-repeat ${base}`;
}

// A slide's own values for some of a layer's settings (Full-scale edit stores
// them per slide, by layer id — app_theme_studio.js's diffLayerOverride),
// merged over its theme's, so the output and previews paint what the editor
// shows. null means the slide took the setting away (no build-in, say).
// FILL_OVERRIDE_KEYS: a background layer's fill. LAYER_OVERRIDE_KEYS: any
// layer's rotation, accent colour, photo look and blend mode. (Build-in and idle motion
// travel the same way — see animOverride.)
// gradientStops/gradientGlows too: a gradient is its points, not just its two
// end colours — without them a gradient changed on one slide or timer segment
// went back to the theme's as soon as it was saved (owner, 2026-10-01: "when
// you change the gradient, it doesn't save").
const FILL_OVERRIDE_KEYS = ['fill', 'color', 'color2', 'angle', 'opacity', 'src', 'dim', 'gradientStops', 'gradientGlows', 'corners', 'stroke', 'drop', 'glass', 'glassBlur', 'lift', 'clip'];  // incl. a shape's corners, stroke, shadow and glass
const LAYER_OVERRIDE_KEYS = ['rotation', 'accentColor', 'secondColor', 'grayscale', 'fade', 'blendMode', 'shrink', 'crop'];
// A picture is its file and its box as well: moved, resized, stretched or replaced on one slide, it is so on every output.
const PICTURE_OVERRIDE_KEYS = [...LAYER_OVERRIDE_KEYS, 'src', 'pos', 'fit', 'radius', 'opacity', 'naturalW', 'naturalH'];
// Text has its gradient and what the panel sets beside its font: left out, a gradient put on one song slide was gone once saved.
const TEXT_OVERRIDE_KEYS = [...LAYER_OVERRIDE_KEYS, 'colorFill', 'color2', 'gradientStops', 'gradientGlows', 'angle', 'fitLines', 'numeral', 'prefix', 'scroll', 'showVersion', 'clockFormat'];
const overrideKeysOf = (layer) => ({ image: PICTURE_OVERRIDE_KEYS, text: TEXT_OVERRIDE_KEYS })[layer && layer.type] || LAYER_OVERRIDE_KEYS;
function withLayerOverride(layer, ov, keys = overrideKeysOf(layer)) {
  if (!ov) return layer;
  let out = layer;
  keys.forEach(k => {
    if (ov[k] === undefined || ov[k] === layer[k]) return;
    if (out === layer) out = { ...layer };
    if (ov[k] === null) delete out[k]; else out[k] = ov[k];
  });
  return out;
}
function withFillOverride(layer, ov) { return withLayerOverride(layer, ov, FILL_OVERRIDE_KEYS); }
// A layer's build-in and idle motion, with the slide's own when it has one.
function animOverride(layer, ov) {
  const has = (k) => !!ov && ov[k] !== undefined;
  return { build: has('build') ? ov.build : layer.build, idle: has('idle') ? ov.idle : layer.idle };
}

// The usual blend modes, grouped and ordered as design editors
// list them — darkening, lightening, contrast, comparative, component — named
// as they and PSD files name them. Only the ones a browser draws (CSS
// mix-blend-mode); "Linear Dodge (Add)" is CSS's plus-lighter.
const BLEND_MODE_GROUPS = [
  [['Normal', 'normal']],
  [['Darken', 'darken'], ['Multiply', 'multiply'], ['Color Burn', 'color-burn']],
  [['Lighten', 'lighten'], ['Screen', 'screen'], ['Color Dodge', 'color-dodge'], ['Linear Dodge (Add)', 'plus-lighter']],
  [['Overlay', 'overlay'], ['Soft Light', 'soft-light'], ['Hard Light', 'hard-light']],
  [['Difference', 'difference'], ['Exclusion', 'exclusion']],
  [['Hue', 'hue'], ['Saturation', 'saturation'], ['Color', 'color'], ['Luminosity', 'luminosity']],
];
const BLEND_MODES = BLEND_MODE_GROUPS.flat().map(([name]) => name);
// Gives a layer's element its blend mode (the slide's own, when it has one).
// Every renderer calls it on each layer's top element; each isolates its
// slide, so layers blend with the slide under them and never with the page.
function applyBlendMode(el, layer, ov) {
  if (!el || el.nodeType !== 1) return;
  const mode = ov && ov.blendMode !== undefined ? ov.blendMode : layer && layer.blendMode;
  const css = (BLEND_MODE_GROUPS.flat().find(([name]) => name === mode) || [])[1];
  if (css && css !== 'normal') el.style.mixBlendMode = css;
}

window.BLEND_MODE_GROUPS = BLEND_MODE_GROUPS;
window.BLEND_MODES       = BLEND_MODES;
window.applyBlendMode    = applyBlendMode;
window.imageFillCss      = imageFillCss;
window.withFillOverride  = withFillOverride;
window.withLayerOverride = withLayerOverride;
window.animOverride      = animOverride;
window.FILL_OVERRIDE_KEYS = FILL_OVERRIDE_KEYS;
window.LAYER_OVERRIDE_KEYS = LAYER_OVERRIDE_KEYS;
window.overrideKeysOf   = overrideKeysOf;
window.hasAccentMarkup   = hasAccentMarkup;
window.accentHtml        = accentHtml;
window.applyImageLook    = applyImageLook;
window.isVideoLayerSrc   = isVideoLayerSrc;
window.applyShapeGeometry = applyShapeGeometry;
window.applyLayerOrder    = applyLayerOrder;
window.resolveFlexibleTime = resolveFlexibleTime;
window.outlineShadows     = outlineShadows;

// ── Gradients — several points, not just two colours ──────────────────────
// layer.gradientStops: [{pos, color}, …], pos 0–100. A layer never taken
// through the stops editor (every theme before 2026-09-30, or one whose
// gradient was only ever set via its two plain colour fields) has none —
// gradientStops() then synthesizes the same two-point gradient from
// layer.color/color2 it always rendered as, so nothing needs migrating and
// nothing already saved changes how it looks.
function gradientStops(layer) {
  if (Array.isArray(layer.gradientStops) && layer.gradientStops.length >= 2) {
    return layer.gradientStops.slice().sort((a, b) => a.pos - b.pos);
  }
  // The second stop is never just a repeat of the first (no visible
  // gradient at all the moment Gradient is switched on, until the operator
  // happens to go change it) — layer.color2 if this fill's had one before,
  // else the same dark-navy default a fresh shape/canvas gradient always
  // started from.
  return [{ pos: 0, color: layer.color || '#ffffff' }, { pos: 100, color: layer.color2 || '#1a1a2e' }];
}
// The CSS gradient string for a layer's fill or text colour — every stop in
// order, each colour run through `colorFn` (hexOpacity/hexA/…) so a caller
// keeps using its own existing opacity handling rather than this needing to
// know about it; plain passthrough when none is given.
function gradientCss(layer, colorFn) {
  const fn = colorFn || (c => c);
  const stops = gradientStops(layer).map(s => `${fn(s.color)} ${s.pos}%`).join(', ');
  const base = `linear-gradient(${layer.angle ?? 135}deg, ${stops})`;
  // Glows: soft spots of colour over the base — what a mesh gradient's blobs
  // are (the bundled mesh gradients, gradients.js), each fading out over its
  // own reach (rx/ry, % of the box) from its centre (x/y). Listed first, so
  // painted on top.
  const glows = Array.isArray(layer.gradientGlows) ? layer.gradientGlows : [];
  if (!glows.length) return base;
  return [
    ...glows.map(g => `radial-gradient(ellipse ${g.rx}% ${g.ry}% at ${g.x}% ${g.y}%, ${fn(g.color)} 0%, transparent 100%)`),
    base,
  ].join(', ');
}
window.gradientStops = gradientStops;
window.gradientCss   = gradientCss;

// A text layer can follow another (`follows: '<layer id>'` — a verse's
// reference): it sits just under the leader's text wherever that text ends,
// instead of at a fixed height far below a short verse. The leader stays
// where its own box puts it (a centred verse stays centred, 2026-10-12).
// Runs on laid-out elements, after any auto-fit (and again on resize): each
// text element carries data-layer-id, and a follower data-follows. Works in
// fractions of the stage, so it holds in a scaled-down preview as on the
// output.
const FOLLOW_GAP = 0.6; // of the follower's own height
function stackFollowers(root) {
  if (!root) return;
  root.querySelectorAll('[data-follows]').forEach(f => {
    const lead = root.querySelector(`[data-layer-id="${CSS.escape(f.dataset.follows)}"]`);
    if (!lead || lead.style.display === 'none' || f.style.display === 'none' || !lead.textContent.trim()) return;
    const stage = f.offsetParent || root;
    const box = stage.getBoundingClientRect();
    if (!box.height) return;
    const range = document.createRange();
    range.selectNodeContents(lead);
    const text = range.getBoundingClientRect();
    const fh = f.getBoundingClientRect().height;
    if (!text.height || !fh) return;
    f.style.top = ((text.bottom + fh * FOLLOW_GAP - box.top) / box.height * 100) + '%';
    f.style.bottom = 'auto';
  });
}
window.stackFollowers = stackFollowers;

// ── Typed text that does not fit ────────────────────────────────────────────
// A slide can have several text boxes, some of them as tall as the slide (a ProPresenter import). Words that sit clear are left
// exactly as designed. Words that run past `within` (the slide, or the screen's text area) or over another box's words get the
// part of their box that is free. Every rect is { x, y, w, h } in one unit. Returns the room, or null: nothing to do.
function textRoom(box, drawn, others, within) {
  const slack = within.h * 0.005, right = (r) => r.x + r.w, bottom = (r) => r.y + r.h;
  const out = drawn.x < within.x - slack || drawn.y < within.y - slack || right(drawn) > right(within) + slack || bottom(drawn) > bottom(within) + slack;
  const hits = others.filter(o => drawn.x < right(o) - slack && right(drawn) > o.x + slack && drawn.y < bottom(o) - slack && bottom(drawn) > o.y + slack);
  if (!out && !hits.length) return null;
  const x = Math.max(box.x, within.x), y = Math.max(box.y, within.y);
  const room = { x, y, w: Math.min(right(box), right(within)) - x, h: Math.min(bottom(box), bottom(within)) - y };
  if (!(room.w > 0 && room.h > 0)) return null;
  let top = room.y, end = bottom(room);
  const middle = room.y + room.h / 2, gap = within.h * 0.015;
  others.filter(o => o.x < right(room) && right(o) > room.x && o.y < end && bottom(o) > top).forEach((o) => {
    if (o.y + o.h / 2 < middle) top = Math.max(top, bottom(o) + gap); else end = Math.min(end, o.y - gap);
  });
  // Too little is left between the others: the box stays whole and its words are only made to fit it.
  return end - top >= room.h * 0.3 ? { x: room.x, y: top, w: room.w, h: end - top } : room;
}
window.textRoom = textRoom;
// The smallest these make words: a size on the slide, so a small preview of one is no fuller than the screen itself.
const leastPx = (on) => 4 * (on.offsetHeight || 1080) / 1080;
// Does it on a drawn slide: `root` is the output's layer or a preview. Starts from the design each time, so it can run again when
// the size or the words change. The biggest block of words gives way first.
function clearTexts(root) {
  if (!root) return;
  flowTexts(root);
  const typed = [...root.querySelectorAll('[data-binding="custom"]')].filter(el => el.dataset.flow === undefined && !el.dataset.noShrink && !el.isContentEditable && !el.dataset.timerTemplate && !/rotate\((?!0deg)/.test(el.style.transform) && el.style.top.endsWith('%') && el.textContent.trim());
  if (!typed.length) return;
  typed.forEach((el) => {
    if (!el.dataset.designed) { el.dataset.designed = JSON.stringify([el.style.top, el.style.height, el.style.fontSize]); return; }
    [el.style.top, el.style.height, el.style.fontSize] = JSON.parse(el.dataset.designed);
  });
  const host = typed[0].offsetParent || root, stage = host.getBoundingClientRect(), least = leastPx(host);
  if (stage.height < 20) return;
  const rectOf = (r) => ({ x: r.left - stage.left, y: r.top - stage.top, w: r.width, h: r.height });
  const drawnOf = (el) => { const r = document.createRange(); r.selectNodeContents(el); return rectOf(r.getBoundingClientRect()); };
  const all = [...root.querySelectorAll('[data-binding]')].filter(el => el.style.display !== 'none' && el.textContent.trim() && !/^(timer|clock)/.test(el.dataset.binding));
  const drawn = new Map(all.map(el => [el, drawnOf(el)]));
  const size = (r) => r.w * r.h;
  typed.sort((a, b) => size(drawn.get(b) || { w: 0, h: 0 }) - size(drawn.get(a) || { w: 0, h: 0 })).forEach((el) => {
    if (!drawn.has(el)) return;
    const area = el.dataset.within ? JSON.parse(el.dataset.within) : { x: 0, y: 0, w: 1, h: 1 };
    const within = { x: area.x * stage.width, y: area.y * stage.height, w: area.w * stage.width, h: area.h * stage.height };
    const room = textRoom(rectOf(el.getBoundingClientRect()), drawn.get(el), all.filter(o => o !== el).map(o => drawn.get(o)), within);
    if (!room) return;
    el.style.top = (room.y / stage.height * 100) + '%';
    el.style.height = (room.h / stage.height * 100) + '%';
    let px = parseFloat(el.style.fontSize) || 0, now = drawnOf(el);
    for (let i = 0; i < 50 && px > least && (now.h > room.h || now.w > room.w + 1); i++) { px *= 0.95; el.style.fontSize = px.toFixed(2) + 'px'; now = drawnOf(el); }
    drawn.set(el, now);
  });
}
window.clearTexts = clearTexts;
// A slide's text boxes as one block in a screen's text area (screens_logic.js groupInto): one under another in the middle of the
// area, at their own sizes, all made smaller together until the block fits.
function flowTexts(root) {
  const list = [...root.querySelectorAll('[data-flow]')].filter(el => el.textContent.trim()).sort((a, b) => a.dataset.flow - b.dataset.flow);
  if (!list.length) return;
  const on = list[0].offsetParent || root, stage = on.getBoundingClientRect(), area = JSON.parse(list[0].dataset.within);
  if (stage.height < 20) return;
  const least = leastPx(on), scale = stage.height / (on.offsetHeight || stage.height);   // an output draws the design scaled to its size: font sizes are the design's, heights measured the screen's
  list.forEach((el) => { if (!el.dataset.designed) el.dataset.designed = parseFloat(el.style.fontSize) || 16; el.style.height = 'auto'; });
  const measure = (el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); };
  const room = area.h * stage.height, wide = area.w * stage.width + 1;
  // Words too long for the box they were designed in are smaller on the slide than their size says: they start from what is seen.
  const base = list.map((el) => {
    const own = JSON.parse(el.dataset.within).own, width = el.style.width;
    let px = Number(el.dataset.designed);
    if (!own) return px;
    el.style.width = (own.w * 100) + '%';
    for (let i = 0; i < 50 && px > least; i++, px *= 0.95) { el.style.fontSize = px.toFixed(2) + 'px'; if (measure(el).height <= own.h * stage.height) break; }
    el.style.width = width;
    return px;
  });
  let k = 1, tall = [], gaps = [], sum = 0;
  for (let i = 0; i < 50; i++, k *= 0.95) {
    const px = base.map(b => b * k);
    list.forEach((el, n) => { el.style.fontSize = px[n].toFixed(2) + 'px'; });
    const drawn = list.map(measure);
    tall = drawn.map(r => r.height);
    gaps = px.slice(1).map((p, n) => Math.max(p, px[n]) * 0.35 * scale);
    sum = tall.concat(gaps).reduce((a, b) => a + b, 0);
    if ((sum <= room && drawn.every(r => r.width <= wide)) || Math.min(...px) < least) break;
  }
  let y = area.y * stage.height + Math.max(0, (room - sum) / 2);
  list.forEach((el, n) => {
    el.style.top = (y / stage.height * 100) + '%';
    el.style.height = (tall[n] / stage.height * 100) + '%';
    y += tall[n] + (gaps[n] || 0);
  });
}

// ── A text box's vertical alignment and font ───────────────────────────────
// Every text box renderer (display.html, service_look_paint.js, theme_studio_stage.js) lays a box out as a flex
// column; `valign` says where its words sit in it. Middle unless set: a box imported from ProPresenter keeps its own.
function textVAlignCss(layer, ov) {
  const v = (ov && ov.valign) || (layer && layer.valign);
  return v === 'top' ? 'flex-start' : v === 'bottom' ? 'flex-end' : 'center';
}
// The CSS font-family of a text box. `font.ps` is the exact installed face a box imported from ProPresenter asks
// for ("APOLLO-Regular"): asked for by that name first (pp_render.js's alias), then its family. A font this computer
// doesn't have falls back to Manrope, the font Kairo ships with (owner, 25 Nov 2026), not the system's.
function textFontFamilyCss(font) {
  const f = font || {};
  const alias = f.ps && window.KairoPP?.fontAlias ? window.KairoPP.fontAlias(f.ps) : null;
  return [alias && `"${alias}"`, f.family && `'${String(f.family).replace(/'/g, '')}'`, "'Manrope'", 'system-ui', 'sans-serif'].filter(Boolean).join(', ');
}
// A countdown with even digits (font.evenDigits) keeps still as it ticks: every digit is as wide as the others.
function evenDigits(font) { return font && font.evenDigits ? 'tabular-nums' : ''; }
// Such a countdown stays on one line in its box: over an hour ("1:05:00") it is drawn smaller. Measured only when the time gains or
// loses a digit.
function fitTime(el) {
  const n = el.textContent.length;
  if (!el.style.fontVariantNumeric || el.dataset.fitFor === String(n) || !el.clientWidth) return;
  el.dataset.fitFor = n;
  el.style.whiteSpace = 'nowrap';
  if (!el.dataset.timeSize) el.dataset.timeSize = el.style.fontSize;
  el.style.fontSize = el.dataset.timeSize;
  if (el.scrollWidth > el.clientWidth + 1) el.style.fontSize = parseFloat(el.dataset.timeSize) * el.clientWidth / el.scrollWidth + 'px';
}
// The hours, minutes or seconds of a countdown written "1:05:00", "9:30" or "+0:07", as one piece of it shows them. Minutes with no
// hours among `layers` count on past 59, or an hour would go missing.
function timerPartText(binding, timerText, layers) {
  const [s, m = '0', h = '0'] = String(timerText || '').replace(/[^\d:]/g, '').split(':').reverse();
  const alone = !(layers || []).some(l => l.binding === 'timer-h');
  return String({ 'timer-h': h, 'timer-m': alone ? Number(h) * 60 + Number(m) : m, 'timer-s': s }[binding] || '').padStart(2, '0');
}
window.timerPartText = timerPartText;
window.evenDigits = evenDigits;
window.fitTime = fitTime;
window.textVAlignCss = textVAlignCss;
window.textFontFamilyCss = textFontFamilyCss;

// "Lines per slide" counts rows on the screen: a song's line too wide for its box is made smaller so it stays on one row, rather
// than two lines showing as four. `natural` is the widest line's width at `size`, `room` the box's. Never under half the size set,
// nor under `floor`: a line that needs less than that wraps at its full size.
function songLineSize(size, natural, room, floor) {
  if (!(natural > room) || !(room > 0)) return size;
  const fits = size * room / natural * 0.985;
  return fits >= Math.max(size * 0.5, floor) ? fits : size;
}
window.songLineSize = songLineSize;
// The same for a drawn text box, at the size it has now. Returns the size it is left at. `unit` is one design pixel (of 1080).
const SONG_LINE_FLOOR = 44;
function fitSongLines(el, unit = 1) {
  const size = parseFloat(el.style.fontSize) || 0;
  if (el.dataset.songLines !== '1' || !size) return size;
  const was = el.style.whiteSpace, range = document.createRange();
  el.style.whiteSpace = 'pre';
  range.selectNodeContents(el);
  const natural = range.getBoundingClientRect().width;
  el.style.whiteSpace = was;
  const px = songLineSize(size, natural, el.getBoundingClientRect().width, SONG_LINE_FLOOR * unit);
  if (px !== size) el.style.fontSize = px.toFixed(2) + 'px';
  return px;
}
window.fitSongLines = fitSongLines;

// Shrinks a text element's font until its text fits its box — what the
// output window's auto-fit does for a long verse, for a preview, so the
// operator sees what the room sees rather than the verse cut at its box.
function fitTextToBox(el, minPx = 6) {
  const box = el.getBoundingClientRect();
  if (!box.height) return;
  const range = document.createRange();
  let size = parseFloat(el.style.fontSize) || 0;
  let guard = 40;
  while (size > minPx && guard-- > 0) {
    range.selectNodeContents(el);
    if (range.getBoundingClientRect().height <= box.height + 1) break;
    size *= 0.94;
    el.style.fontSize = size.toFixed(1) + 'px';
  }
}
window.fitTextToBox = fitTextToBox;

// ── A design's canvas on an output ─────────────────────────────────────────
// Where a design of canvas `size` ({w, h}; 16:9 when unset) sits on an output
// W×H, and how much it is scaled. Layer boxes are percentages of the canvas;
// text, corners and shadows are pixels of a canvas 1080 high (the unit the
// editor and the ProPresenter import share), so the design is laid out at
// uw×uh and scaled by k. 'contain' shows all of it (bands where the shapes
// differ), 'cover' fills the output and crops the design's edges. Never stretched.
function canvasFitRect(W, H, size, fit) {
  const a = size && size.w > 0 && size.h > 0 ? size.w / size.h : 1920 / 1080;
  W = W > 0 ? W : 1920; H = H > 0 ? H : 1080;
  const heightBound = (W / H > a) !== (fit === 'cover');
  const h = heightBound ? H : W / a, w = heightBound ? H * a : W;
  return { left: (W - w) / 2, top: (H - h) / 2, w, h, k: h / 1080, uw: 1080 * a, uh: 1080 };
}
window.canvasFitRect = canvasFitRect;

// ── Changing a design's canvas size ──────────────────────────────────
// The layer as it should be on a canvas `to` ({w, h}) when it was laid out on `from`: all of it scaled by one factor
// (the largest that still fits, so nothing is stretched or cut off) and kept centred, boxes and the pixel sizes that
// follow the canvas height alike (text, letter spacing, corners, shadow blur and drop, outline). A layer that filled the
// whole old canvas (a background, a wash) fills the new one. Returns a copy; the layer given is not changed.
function scaleLayerToCanvas(layer, from, to) {
  const out = JSON.parse(JSON.stringify(layer));
  const f = Math.min(to.w / from.w, to.h / from.h);
  // Pixel sizes are drawn times (canvas height / 1080), so what is stored is what, at the new height, gives the scaled size.
  const px = f * from.h / to.h;
  const sc = (v, min) => (typeof v === 'number' ? Math.max(min, Math.round(v * px * 10) / 10) : v);
  const p = out.pos;
  if (p) {
    const past = out.type === 'image' && (p.w > 1924 || p.h > 1084);   // larger than the canvas on purpose: it keeps its crop
    if (!past && p.x <= 2 && p.y <= 2 && p.x + p.w >= 1918 && p.y + p.h >= 1078) out.pos = { x: 0, y: 0, w: 1920, h: 1080 };
    else {
      const ox = from.w / 1920, oy = from.h / 1080;
      const cx = to.w / 2 + ((p.x + p.w / 2) * ox - from.w / 2) * f;
      const cy = to.h / 2 + ((p.y + p.h / 2) * oy - from.h / 2) * f;
      const w = p.w * ox * f, h = p.h * oy * f;
      out.pos = { ...p, x: Math.round((cx - w / 2) * 1920 / to.w), y: Math.round((cy - h / 2) * 1080 / to.h), w: Math.round(w * 1920 / to.w), h: Math.round(h * 1080 / to.h) };
    }
  }
  if (out.font) { out.font.size = sc(out.font.size, 1); out.font.letterSpacing = sc(out.font.letterSpacing, -Infinity); }
  if (typeof out.radius === 'number') out.radius = sc(out.radius, 0);
  if (out.shadow) { out.shadow.blur = sc(out.shadow.blur, 0); out.shadow.y = sc(out.shadow.y, -Infinity); }
  if (out.outline) out.outline.width = sc(out.outline.width, 0);
  return out;
}
window.scaleLayerToCanvas = scaleLayerToCanvas;

// ── A cropped picture ─────────────────────────────────────────────────
// layer.crop is what is cut off each side, as parts of the whole picture (l, t, r, b), and `ar`, the shape of what is left.
// `el` is the picture as it would be drawn uncropped (a background picture, a video or an img, already placed and styled);
// answered is the same box showing only the kept part, fitted the way the layer says. An uncropped layer gets `el` back.
function croppedBox(el, layer, fit) {
  const c = layer && layer.crop;
  if (!c || !(c.ar > 0)) return el;
  const w = 1 - (c.l || 0) - (c.r || 0), h = 1 - (c.t || 0) - (c.b || 0);
  if (!(w > 0 && h > 0)) return el;
  const box = document.createElement('div');
  box.className = el.className;
  box.style.cssText = el.style.cssText;
  ['background', 'objectFit'].forEach(p => { box.style[p] = ''; });
  box.style.overflow = 'hidden';
  box.dataset.cropped = '';
  // Measured by the box itself (container units), so it holds at any size it is drawn.
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;inset:0;container-type:size;';
  const region = document.createElement('div');
  const pick = fit === 'cover' ? 'max' : 'min';
  region.style.cssText = 'position:absolute;overflow:hidden;' + (fit === 'fill' ? 'inset:0;'
    : `left:50%;top:50%;transform:translate(-50%,-50%);width:${pick}(100cqw, ${100 * c.ar}cqh);height:${pick}(100cqh, ${100 / c.ar}cqw);`);
  const picture = el.style.backgroundImage;
  el.className = '';
  el.style.cssText = `position:absolute;left:${-100 * (c.l || 0) / w}%;top:${-100 * (c.t || 0) / h}%;width:${100 / w}%;height:${100 / h}%;max-width:none;object-fit:fill;background-size:100% 100%;background-repeat:no-repeat;`;
  if (picture) el.style.backgroundImage = picture;
  region.appendChild(el);
  host.appendChild(region);
  box.appendChild(host);
  return box;
}
window.croppedBox = croppedBox;

// ── The countdown among the other layers ─────────────────────────────
// Bottom to top an output is media, slide, timer, Bible, overlays. The countdown stays back only where that order would
// cost the words: a verse that fills the screen is over it, a countdown with a background of its own would cover them, and
// one that runs into them would make both unreadable. Boxes are {left, top, right, bottom} of what is drawn.
function timerStaysBack({ words, picture, timerFull, bibleFull, timerBoxes = [], wordBoxes = [], gap = 0 }) {
  if (!words) return false;
  if (picture || timerFull || bibleFull || !timerBoxes.length) return true;
  return timerBoxes.some(a => wordBoxes.some(b => a.left < b.right + gap && b.left < a.right + gap && a.top < b.bottom + gap && b.top < a.bottom + gap));
}
window.timerStaysBack = timerStaysBack;
