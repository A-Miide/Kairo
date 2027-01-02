// KAIRO — Theme Studio (theme + item editing: layers, canvas, properties, undo/redo,
// image layers, theme import/export). Split out of app.js; loaded right after it and
// sharing its global scope, in the same top-level order as before the split.

// ── Theme Studio ──────────────────────────────────────────────────────────

const FONTS = [
  { label: 'Manrope',            value: 'Manrope',            google: true  },
  { label: 'Inter',              value: 'Inter',              google: true  },
  { label: 'Montserrat',         value: 'Montserrat',         google: true  },
  { label: 'Raleway',            value: 'Raleway',            google: true  },
  { label: 'Open Sans',          value: 'Open Sans',          google: true  },
  { label: 'Playfair Display',   value: 'Playfair Display',   google: true  },
  { label: 'Cormorant Garamond', value: 'Cormorant Garamond', google: true  },
  { label: 'EB Garamond',        value: 'EB Garamond',        google: true  },
  { label: 'Cinzel',             value: 'Cinzel',             google: true  },
  { label: 'Bebas Neue',         value: 'Bebas Neue',         google: true  },
  { label: 'Anton',              value: 'Anton',              google: true  },
  { label: 'Archivo Black',      value: 'Archivo Black',      google: true  },
  { label: 'Source Serif 4',     value: 'Source Serif 4',     google: true  },
  { label: 'Bricolage Grotesque', value: 'Bricolage Grotesque', google: true },
  { label: 'Barlow Semi Condensed', value: 'Barlow Semi Condensed', google: true },
  { label: 'Plus Jakarta Sans',  value: 'Plus Jakarta Sans',  google: true  },
  { label: 'Lexend',             value: 'Lexend',             google: true  },
  { label: 'Big Shoulders',      value: 'Big Shoulders',      google: true  },
  { label: 'Archivo Extra Condensed', value: 'Archivo Extra Condensed', google: true },
  { label: 'Fraunces Chunky',    value: 'Fraunces Chunky',    google: true  },
  { label: 'System UI',          value: 'system-ui',          google: false },
];


// Weights named the way a font names them, not raw numbers.
// The weights each built-in family really has (fonts/fonts.css); offering others drew a fake or nothing.
const FONT_WEIGHT_RANGES = {
  'Inter': [100, 900], 'Montserrat': [100, 900], 'Raleway': [100, 900], 'Fraunces': [100, 900], 'Manrope': [200, 800],
  'Space Grotesk': [300, 700], 'Cormorant Garamond': [300, 700], 'Playfair Display': [400, 900], 'EB Garamond': [400, 800],
  'Poppins': [400, 900], 'Anton': [400, 400], 'Bebas Neue': [400, 400], 'Archivo Black': [400, 400],
  'DM Serif Display': [400, 400], 'Yellowtail': [400, 400], 'Open Sans': [300, 800], 'Cinzel': [400, 900],
  'Source Serif 4': [200, 900], 'Bricolage Grotesque': [200, 800], 'Barlow Semi Condensed': [400, 800], 'Plus Jakarta Sans': [200, 800],
  'Lexend': [100, 900], 'Big Shoulders': [100, 900], 'Archivo Extra Condensed': [100, 900], 'Fraunces Chunky': [900, 900],
};
const FONT_WEIGHTS = [
  { label: 'Thin',        value: 100 },
  { label: 'Extra Light', value: 200 },
  { label: 'Light',       value: 300 },
  { label: 'Regular',     value: 400 },
  { label: 'Medium',      value: 500 },
  { label: 'Semi Bold',   value: 600 },
  { label: 'Bold',        value: 700 },
  { label: 'Extra Bold',  value: 800 },
  { label: 'Black',       value: 900 },
];


// Real, installed-on-this-machine font families (fonts.rs, macOS via Core
// Text) merged into the curated Google Fonts list above — an operator's
// own installed font (a church brand font, anything from a design pack)
// had no way to even show up in Theme Studio's font picker before this,
// even though the real output is just a WebKit view that would happily
// render it by name if it were only in the list. Runs once at boot;
// non-macOS (or this file open with no Tauri bridge at all, e.g. a plain
// browser tab for testing) just keeps the curated list exactly as it was.
// Retries with backoff rather than one attempt — same real bug as
// loadAuthToken's own comment above documents: on a fresh/cold launch the
// injected `window.__TAURI__` bridge can attach a tick or two after this
// script starts running, and the original single `if (!inv) return;` check
// treated that race as "not running in Tauri at all", giving up on system
// fonts forever for the rest of the session with nothing to explain why
// they'd sometimes show up and sometimes not, purely depending on load
// timing. That established retry pattern just never got applied here when
// this was added.
async function loadSystemFonts(attempts = 5, delayMs = 200) {
  // Visible outcome either way — this exact class of bug (a command that
  // silently returns nothing, with no error to explain why) is what the
  // display-lifecycle logging elsewhere in this file exists to catch; the
  // same blind spot applied here with no way to tell "the bridge never
  // came up" from "the command ran and genuinely found zero fonts" from
  // "it threw" apart, short of a debugger.
  const report = (outcome, extra) => window.kairoLog('system-fonts', { outcome, ...extra });
  for (let i = 0; i < attempts; i++) {
    const inv = window.__TAURI__?.core?.invoke || window.__TAURI__?.invoke;
    if (inv) {
      try {
        const names = await inv('list_system_fonts');
        if (Array.isArray(names) && names.length) {
          const known = new Set(FONTS.map(f => f.value));
          let added = 0;
          names.forEach(name => {
            if (!name || known.has(name)) return;
            known.add(name);
            FONTS.push({ label: name, value: name, google: false });
            added++;
          });
          FONTS.sort((a, b) => a.label.localeCompare(b.label));
          report('ok', { returned: names.length, added, attempt: i + 1 });
          // A font picker already open (sitting on the Style tab) just
          // missed these — refresh it in place instead of requiring a
          // re-select.
          if (typeof renderProps === 'function' && activeLayer?.type === 'text') renderProps();
          return;
        }
        report('empty-result', { attempt: i + 1, isArray: Array.isArray(names), length: names?.length });
      } catch (err) {
        report('invoke-threw', { attempt: i + 1, message: err?.message || String(err) });
      }
    } else {
      report('no-bridge-yet', { attempt: i + 1 });
    }
    await new Promise(r => setTimeout(r, delayMs * (i + 1)));
  }
  report('gave-up', { attempts });
}
loadSystemFonts();

// ── Canonical theme variants ──────────────────────────────────────────────
// Deliberately a short, purposeful set rather than a sprawl of near-duplicates:
//   1. Full — Background      opaque canvas, verse centred
//   2. Full — Transparent     same geometry, keyed canvas (chroma / alpha rigs)
//   3. Lower Third            independently coloured verse + reference bands
//   4/5. Split Left / Right   one half filled, the other fully transparent
// Every layer carries an explicit `pos` (1920×1080 design space) so the canvas
// is free-form from the start — drag anything, nothing is locked to a preset.
const LOOKS_KEY = 'kairo-looks-v3';
const TXT_SHADOW_SOFT = { enabled: true,  color: '#000000', opacity: 70, blur: 12, x: 0, y: 3 };
const TXT_SHADOW_NONE = { enabled: false, color: '#000000', opacity: 70, blur: 4,  x: 0, y: 1 };
const NO_OUTLINE      = { enabled: false, color: '#000000', width: 2 };

// A bundled picture's average colour: what a layer shows while it loads.
function poolColor(id) {
  return (window.KairoBackgrounds || []).find(b => b.id === id)?.color || '#0b0b0f';
}
// A built-in theme's canvas as a quiet two-colour gradient.
function shadeCanvas(color, color2, angle) {
  return { id: 'bg', type: 'background', name: 'Canvas', visible: true, fill: 'gradient', color, color2, opacity: 100, angle };
}

// A built-in theme's canvas filled with one of the bundled gradients
// (gradients.js) — its stops, angle and glows; color/color2 its ends, for
// the Solid fill and anything that only reads one colour.
function gradientCanvas(id) {
  const p = (window.KairoGradients || []).find(gr => gr.id === id);
  const stops = p ? p.stops.map(st => ({ ...st })) : [{ pos: 0, color: '#0b97df' }, { pos: 100, color: '#5a34ec' }];
  return { id: 'bg', type: 'background', name: 'Canvas', visible: true,
    fill: 'gradient', color: stops[0].color, color2: stops[stops.length - 1].color, opacity: 100, angle: p ? p.angle : 60,
    gradientStops: stops, ...(p?.glows ? { gradientGlows: p.glows.map(gl => ({ ...gl })) } : {}) };
}

const DEFAULT_LOOKS = [
  {
    // The default Bible theme (first, so a fresh install's outputs start on
    // it): Kairo's own red into its darker shade (2026-10-12: the brand
    // colours, chosen over the logo's exact orange gradient so white verse
    // text stays readable on a projector).
    id: 'full-bg', name: 'Full — Background', layout: 'fullscreen', animation: 'fade',
    groupId: 'grp-bible', groupName: 'Bible',
    layers: [
      gradientCanvas('kairo'),
      // h bumped 440 -> 700 (y unchanged) — owner: "for full screen or block
      // themes, the text area should use a sizable height by default so
      // that text don't cut off due to the constraint." A fixed-height text
      // box centers short verses fine but visibly overflows/clips a long
      // one against the canvas edge once wrapped content exceeds it — this
      // just gives real headroom before that risk, without going fully
      // unconstrained (h:0) and losing the vertical-centering short verses
      // rely on. Reference line's own y moved down to match (was directly
      // under the old, shorter box).
      { id: 'verse', type: 'text', name: 'Verse', visible: true, binding: 'verse', customText: '',
        pos: { x: 210, y: 190, w: 1500, h: 610 },
        font: { family: 'Manrope', size: 64, weight: 500, italic: false, lineHeight: 1.35, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
      { id: 'ref', type: 'text', name: 'Reference', visible: true, binding: 'reference', customText: '',
        pos: { x: 210, y: 820, w: 1500, h: 0 },
        font: { family: 'Manrope', size: 28, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 4, transform: 'uppercase' },
        color: '#ffffff', opacity: 90, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // A cool gradient from the bundled set — Blue Hour, cyan into blue and
    // violet with a violet glow, dark enough under white verse text (the
    // default from 2026-10-01 until Full — Background on Crimson replaced
    // it). Same text layout as Full — Background.
// Stacked blue edges on near-black, the words in the clear half (owner, 23 Dec 2026: the flat blue gradient needed a rework).
    id: 'full-gradient', name: 'Full — Blue', layout: 'fullscreen', animation: 'fade',
    groupId: 'grp-bible', groupName: 'Bible',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true, fill: 'image', src: 'backgrounds/blue-edges.jpg',
        color: '#050b30', color2: '#0f35d0', opacity: 100, angle: 0 },
      { id: 'verse', type: 'text', name: 'Verse', visible: true, binding: 'verse', customText: '',
        pos: { x: 130, y: 190, w: 900, h: 610 },
        font: { family: 'Manrope', size: 64, weight: 500, italic: false, lineHeight: 1.35, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'left',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
      { id: 'ref', type: 'text', name: 'Reference', visible: true, binding: 'reference', customText: '',
        pos: { x: 130, y: 820, w: 900, h: 0 },
        font: { family: 'Manrope', size: 28, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 4, transform: 'uppercase' },
        color: '#a8dcff', opacity: 100, align: 'left',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // Identical geometry to Full — Background, but the canvas is keyed out.
    // Heavier shadow + outline so the text survives over any live source.
    id: 'full-alpha', name: 'Full — Transparent', layout: 'fullscreen', animation: 'fade',
    groupId: 'grp-bible', groupName: 'Bible',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#1c1c30', angle: 160 },
      // Same h/ref-y adjustment as Full — Background, see its own comment.
      { id: 'verse', type: 'text', name: 'Verse', visible: true, binding: 'verse', customText: '',
        pos: { x: 210, y: 190, w: 1500, h: 610 },
        font: { family: 'Manrope', size: 64, weight: 600, italic: false, lineHeight: 1.35, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 85, blur: 18, x: 0, y: 4 },
        outline: { enabled: true, color: '#000000', width: 2 } },
      { id: 'ref', type: 'text', name: 'Reference', visible: true, binding: 'reference', customText: '',
        pos: { x: 210, y: 820, w: 1500, h: 0 },
        font: { family: 'Manrope', size: 28, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 4, transform: 'uppercase' },
        color: '#ffffff', opacity: 90, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 85, blur: 10, x: 0, y: 2 },
        outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // Two independent bands so the verse section and the reference section can
    // be recoloured separately — select either band layer and change its fill.
    id: 'lower-third', name: 'Lower Third', layout: 'lower-third', animation: 'slide-up',
    groupId: 'grp-bible', groupName: 'Bible',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#000000', angle: 0 },
      { id: 'band-verse', type: 'background', name: 'Verse Band', visible: true,
        fill: 'solid', color: '#0a0e14', opacity: 95, color2: '#0a0e14', angle: 0, radius: 0,
        pos: { x: 0, y: 754, w: 1920, h: 206 } },
      { id: 'band-ref', type: 'background', name: 'Reference Band', visible: true,
        fill: 'solid', color: '#ed1c24', opacity: 100, color2: '#8a2128', angle: 90, radius: 0,
        pos: { x: 0, y: 960, w: 1920, h: 76 } },
      { id: 'verse', type: 'text', name: 'Verse', visible: true, binding: 'verse', customText: '',
        pos: { x: 96, y: 784, w: 1728, h: 150 },
        font: { family: 'Manrope', size: 44, weight: 500, italic: false, lineHeight: 1.3, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
      { id: 'ref', type: 'text', name: 'Reference', visible: true, binding: 'reference', customText: '',
        pos: { x: 96, y: 980, w: 1728, h: 0 },
        font: { family: 'Manrope', size: 22, weight: 800, italic: false, lineHeight: 1.2, letterSpacing: 6, transform: 'uppercase' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // Lyrics default. Transparent canvas so it keys straight over camera or
    // motion backgrounds, and a heavy block face sized for the two-line chunks
    // the playlist produces — big, centred, no panel behind it. The reference
    // line doubles as the song title.
    id: 'lyrics-block', name: 'Lyrics — Block', layout: 'fullscreen', animation: 'fade',
    groupId: 'grp-lyrics', groupName: 'Lyrics',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#000000', angle: 0 },
      // h bumped 380 -> 600, grown symmetrically around its old vertical
      // center (still leaves a real gap before the Song Title line below)
      // — same "sizable height by default" fix as Full — Background/
      // Transparent above; this heavy 96px block face was the tightest of
      // the three named directly ("Lyrics — Block") in the owner's report.
      { id: 'verse', type: 'text', name: 'Lyrics', visible: true, binding: 'verse', customText: '',
        pos: { x: 140, y: 250, w: 1640, h: 600 },
        font: { family: 'Montserrat', size: 96, weight: 800, italic: false, lineHeight: 1.22, letterSpacing: 0, transform: 'uppercase' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 85, blur: 22, x: 0, y: 4 },
        outline: { enabled: true, color: '#000000', width: 2 } },
      { id: 'ref', type: 'text', name: 'Song Title', visible: false, binding: 'reference', customText: '',
        pos: { x: 140, y: 880, w: 1640, h: 0 },
        font: { family: 'Montserrat', size: 26, weight: 600, italic: false, lineHeight: 1.2, letterSpacing: 6, transform: 'uppercase' },
        color: '#ffffff', opacity: 55, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 80, blur: 10, x: 0, y: 2 },
        outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // Filled left half, fully transparent right half — the right side keys out
    // so a camera / lyric feed shows through on a chroma or alpha rig. For keying in a
    // vision mixer in normal mode; Director mode's own splits are the
    // "Screen —" themes. The name says so (2026-10-18).
    id: 'split-left', name: 'Split — Left, for keying', layout: 'split-left', animation: 'slide-up',
    groupId: 'grp-bible', groupName: 'Bible',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#000000', angle: 0 },
      // The camera half, dimmed a little so the brand panel reads as the
      // focus (2026-10-12) — still see-through.
      { id: 'shade', type: 'background', name: 'Other Half', visible: true,
        fill: 'solid', color: '#000000', opacity: 35, color2: '#000000', angle: 0, radius: 0,
        pos: { x: 960, y: 0, w: 960, h: 1080 } },
      { id: 'panel', type: 'background', name: 'Filled Half', visible: true,
        fill: 'gradient', color: '#F5301A', color2: '#9E1608', opacity: 100, angle: 160, gradientStops: [{ pos: 0, color: '#F5301A' }, { pos: 100, color: '#9E1608' }], radius: 0,
        pos: { x: 0, y: 0, w: 960, h: 1080 } },
      { id: 'verse', type: 'text', name: 'Verse', visible: true, binding: 'verse', customText: '',
        pos: { x: 88, y: 325, w: 784, h: 430 },
        font: { family: 'Manrope', size: 44, weight: 500, italic: false, lineHeight: 1.4, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
      { id: 'ref', type: 'text', name: 'Reference', visible: true, binding: 'reference', customText: '',
        pos: { x: 88, y: 762, w: 784, h: 0 },
        font: { family: 'Manrope', size: 22, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 5, transform: 'uppercase' },
        color: '#ffffff', opacity: 90, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // Mirror of Split — Left: filled right half, transparent left half.
    id: 'split-right', name: 'Split — Right, for keying', layout: 'split-right', animation: 'slide-up',
    groupId: 'grp-bible', groupName: 'Bible',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#000000', angle: 0 },
      // The camera half, dimmed a little so the brand panel reads as the
      // focus (2026-10-12) — still see-through.
      { id: 'shade', type: 'background', name: 'Other Half', visible: true,
        fill: 'solid', color: '#000000', opacity: 35, color2: '#000000', angle: 0, radius: 0,
        pos: { x: 0, y: 0, w: 960, h: 1080 } },
      { id: 'panel', type: 'background', name: 'Filled Half', visible: true,
        fill: 'gradient', color: '#F5301A', color2: '#9E1608', opacity: 100, angle: 160, gradientStops: [{ pos: 0, color: '#F5301A' }, { pos: 100, color: '#9E1608' }], radius: 0,
        pos: { x: 960, y: 0, w: 960, h: 1080 } },
      { id: 'verse', type: 'text', name: 'Verse', visible: true, binding: 'verse', customText: '',
        pos: { x: 1048, y: 325, w: 784, h: 430 },
        font: { family: 'Manrope', size: 44, weight: 500, italic: false, lineHeight: 1.4, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
      { id: 'ref', type: 'text', name: 'Reference', visible: true, binding: 'reference', customText: '',
        pos: { x: 1048, y: 762, w: 784, h: 0 },
        font: { family: 'Manrope', size: 22, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 5, transform: 'uppercase' },
        color: '#ffffff', opacity: 90, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // Same left/right split geometry as Split — Left/Right, but both halves
    // are filled (one screen, two languages) instead of one side keying out.
    // One picture runs across the screen; the right panel darkens it more —
    // that's the only visual difference between the two sides, by design —
    // so the source language (left) and translation (right) read as two
    // distinct panels at a glance. Right side text uses the 'verse_translated'
    // / (shared) 'reference' bindings; the item's `translateTo` language code
    // decides what actually fills that binding — see getTranslatedText() in
    // service.js for the resolution + caching logic.
    id: 'multi-language', name: 'Multi-Language', layout: 'multi-language', animation: 'fade',
    groupId: 'grp-bible', groupName: 'Bible',
    layers: [
      shadeCanvas('#070a18', '#101a3a', 160),
      { id: 'panel-left', type: 'background', name: 'Left Panel', visible: true,
        fill: 'solid', color: '#000000', opacity: 10, color2: '#1c1c30', angle: 160, radius: 0,
        pos: { x: 0, y: 0, w: 960, h: 1080 } },
      { id: 'panel-right', type: 'background', name: 'Right Panel (darker)', visible: true,
        fill: 'solid', color: '#000000', opacity: 45, color2: '#0a0a12', angle: 160, radius: 0,
        pos: { x: 960, y: 0, w: 960, h: 1080 } },
      { id: 'verse', type: 'text', name: 'Verse (source)', visible: true, binding: 'verse', customText: '',
        pos: { x: 88, y: 325, w: 784, h: 430 },
        font: { family: 'Manrope', size: 40, weight: 500, italic: false, lineHeight: 1.4, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
      { id: 'ref', type: 'text', name: 'Reference (source)', visible: true, binding: 'reference', customText: '',
        pos: { x: 88, y: 762, w: 784, h: 0 },
        font: { family: 'Manrope', size: 20, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 5, transform: 'uppercase' },
        color: '#ffffff', opacity: 90, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
      { id: 'verse-translated', type: 'text', name: 'Verse (translated)', visible: true, binding: 'verse_translated', customText: '',
        pos: { x: 1048, y: 325, w: 784, h: 430 },
        font: { family: 'Manrope', size: 40, weight: 500, italic: false, lineHeight: 1.4, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
      { id: 'ref-translated', type: 'text', name: 'Reference (translated)', visible: true, binding: 'reference', customText: '',
        pos: { x: 1048, y: 762, w: 784, h: 0 },
        font: { family: 'Manrope', size: 20, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 5, transform: 'uppercase' },
        color: '#ffffff', opacity: 90, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // Transparent lower-third for keying over a live camera/backdrop, stacked
    // two-language reading: up to two lines of the source language on top,
    // one line of the translated language directly beneath it. Unlike
    // Multi-Language's side-by-side split, both languages share one lower
    // band so a single congregation display can read both at once. The
    // translated line only ever populates when the item's own Multi-Language
    // translateTo is set (see themeNeedsTranslation/getTranslatedText in
    // service.js) — with no target language chosen it just renders empty.
    id: 'lyrics-bilingual', name: 'Lyrics — Bilingual', layout: 'lower-third', animation: 'slide-up',
    groupId: 'grp-lyrics', groupName: 'Lyrics',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#000000', angle: 0 },
      { id: 'verse', type: 'text', name: 'Lyrics (source)', visible: true, binding: 'verse', customText: '',
        pos: { x: 96, y: 750, w: 1728, h: 180 },
        font: { family: 'Manrope', size: 44, weight: 600, italic: false, lineHeight: 1.3, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 85, blur: 18, x: 0, y: 4 },
        outline: { enabled: true, color: '#000000', width: 2 } },
      { id: 'verse-translated', type: 'text', name: 'Lyrics (translated)', visible: true, binding: 'verse_translated', customText: '',
        pos: { x: 96, y: 945, w: 1728, h: 90 },
        font: { family: 'Manrope', size: 32, weight: 500, italic: false, lineHeight: 1.25, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 85, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 85, blur: 14, x: 0, y: 3 },
        outline: { enabled: true, color: '#000000', width: 2 } },
    ],
  },
  {
    // News-style scrolling banner along the bottom — for announcements/
    // prayer requests running continuously under whatever else is on
    // screen, same idea as a news channel's chyron. The band and text sit
    // at the same free-canvas box; speed lives on the text layer itself
    // (Properties panel → Scroll), not the theme, so it's tunable per
    // service without duplicating the whole theme.
    id: 'ticker', name: 'Ticker', layout: 'ticker', animation: 'cut',
    groupId: 'grp-slides', groupName: 'Slides',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#000000', angle: 0 },
      { id: 'band', type: 'background', name: 'Ticker Band', visible: true,
        fill: 'solid', color: '#c0272d', opacity: 100, color2: '#c0272d', angle: 0, radius: 0,
        pos: { x: 0, y: 990, w: 1920, h: 90 } },
      { id: 'text', type: 'text', name: 'Ticker Text', visible: true, binding: 'custom', customText: 'Type your announcement here…',
        pos: { x: 0, y: 990, w: 1920, h: 90 },
        font: { family: 'Manrope', size: 36, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 1, transform: 'uppercase' },
        color: '#ffffff', opacity: 100, align: 'left',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE },
        scroll: { enabled: true, speed: 20 } },
    ],
  },
  {
    // Large scrolling text filling most of the screen — a bigger, more
    // dramatic marquee than Ticker's thin strip, for a single bold
    // announcement/alert meant to dominate the display rather than run
    // quietly under something else.
    id: 'scroll-fill', name: 'Scroll — Fill Screen', layout: 'scroll-fill', animation: 'cut',
    groupId: 'grp-slides', groupName: 'Slides',
    layers: [
      shadeCanvas('#111214', '#1c1e22', 165),
      { id: 'text', type: 'text', name: 'Scroll Text', visible: true, binding: 'custom', customText: 'Type your announcement here…',
        font: { family: 'Manrope', size: 140, weight: 800, italic: false, lineHeight: 1, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'left',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE },
        scroll: { enabled: true, speed: 14 } },
    ],
  },
  {
    // The animated/dynamic lyrics option — same transparent, keyable design
    // as Lyrics — Block, but each word of the verse leans in individually,
    // bold and punchy (see word_split.js's buildWordSpans and the
    // @keyframes kairo-word-in reveal in styles.css), instead of the plain
    // whole-block Fade/Slide/Cut every other theme uses — a broadcast/LED-
    // wall style cascade rather than a lower-third-style transition. Speed
    // is adjustable per-theme via the slider next to the Transition chips
    // (scales both each word's own reveal duration and the stagger between
    // words). Multi-part lyrics (verse/chorus/bridge…) need nothing special
    // here — they're just successive sends through the same binding:'verse'
    // text every other lyrics theme already uses, so each new part gets the
    // same word-by-word treatment automatically.
    id: 'lyrics-motion', name: 'Lyrics — Motion', layout: 'fullscreen', animation: 'cut', animationSpeed: 1, textAnimation: 'word-in', textAnimationSpeed: 1,
    groupId: 'grp-lyrics', groupName: 'Lyrics',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#000000', angle: 0 },
      { id: 'verse', type: 'text', name: 'Lyrics', visible: true, binding: 'verse', customText: '',
        pos: { x: 160, y: 700, w: 1600, h: 280 },
        font: { family: 'Manrope', size: 58, weight: 700, italic: false, lineHeight: 1.3, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 80, blur: 16, x: 0, y: 4 },
        outline: { enabled: true, color: '#000000', width: 2 } },
      { id: 'ref', type: 'text', name: 'Song Title', visible: false, binding: 'reference', customText: '',
        pos: { x: 160, y: 980, w: 1600, h: 0 },
        font: { family: 'Manrope', size: 24, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 4, transform: 'uppercase' },
        color: '#ffffff', opacity: 70, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 70, blur: 8, x: 0, y: 2 },
        outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // LED-wall preset: the verse box spans nearly the entire 1920×1080
    // canvas (not Lyrics — Motion's lower-anchored band) — for a video wall
    // where the whole screen IS the lyric display, not a caption over a
    // camera feed. Pairs that full-bleed geometry with 'activate' (see
    // @keyframes kairo-word-activate in styles.css): each word flashes from
    // dim to fully lit with a brief glow, inspired by Final Cut Pro's
    // "Activate" title.
    id: 'lyrics-activate', name: 'Lyrics — Activate', layout: 'fullscreen', animation: 'cut', animationSpeed: 1, textAnimation: 'activate', textAnimationSpeed: 1,
    groupId: 'grp-lyrics', groupName: 'Lyrics',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#000000', angle: 0 },
      { id: 'verse', type: 'text', name: 'Lyrics', visible: true, binding: 'verse', customText: '',
        pos: { x: 80, y: 60, w: 1760, h: 900 },
        font: { family: 'Manrope', size: 72, weight: 800, italic: false, lineHeight: 1.25, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 80, blur: 20, x: 0, y: 4 },
        outline: { enabled: true, color: '#000000', width: 2 } },
      { id: 'ref', type: 'text', name: 'Song Title', visible: false, binding: 'reference', customText: '',
        pos: { x: 80, y: 990, w: 1760, h: 0 },
        font: { family: 'Manrope', size: 22, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 4, transform: 'uppercase' },
        color: '#ffffff', opacity: 65, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 70, blur: 8, x: 0, y: 2 },
        outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // LED-wall preset, same full-bleed geometry as Lyrics — Activate, paired
    // with 'karaoke' (see @keyframes kairo-word-karaoke in styles.css): each
    // word sits dim ("unsung") until its turn, then snaps instantly to
    // fully lit and stays that way — the classic sing-along chase. Gold
    // reads as the traditional karaoke color at both the dim and lit ends
    // of that opacity range, unlike white (which would look closer to grey
    // scrim than "not yet sung" at 32% opacity).
    id: 'lyrics-karaoke', name: 'Lyrics — Karaoke', layout: 'fullscreen', animation: 'cut', animationSpeed: 1, textAnimation: 'karaoke', textAnimationSpeed: 1,
    groupId: 'grp-lyrics', groupName: 'Lyrics',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#000000', angle: 0 },
      { id: 'verse', type: 'text', name: 'Lyrics', visible: true, binding: 'verse', customText: '',
        pos: { x: 80, y: 60, w: 1760, h: 900 },
        font: { family: 'Manrope', size: 72, weight: 800, italic: false, lineHeight: 1.25, letterSpacing: 0, transform: 'none' },
        color: '#ffd23f', opacity: 100, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 80, blur: 20, x: 0, y: 4 },
        outline: { enabled: true, color: '#000000', width: 2 } },
      { id: 'ref', type: 'text', name: 'Song Title', visible: false, binding: 'reference', customText: '',
        pos: { x: 80, y: 990, w: 1760, h: 0 },
        font: { family: 'Manrope', size: 22, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 4, transform: 'uppercase' },
        color: '#ffffff', opacity: 65, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 70, blur: 8, x: 0, y: 2 },
        outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // LED-wall preset, same full-bleed geometry again, paired with
    // 'typewriter' (see @keyframes kairo-char-type/kairo-caret-blink in
    // styles.css): one character at a time, finishing with a blinking
    // caret. Courier Prime (a real monospace Google Font, not just a system
    // fallback) sells the "being typed" read far better than Manrope would —
    // proportional fonts visibly reflow width as each character lands.
    id: 'lyrics-typewriter', name: 'Lyrics — Typewriter', layout: 'fullscreen', animation: 'cut', animationSpeed: 1, textAnimation: 'typewriter', textAnimationSpeed: 1,
    groupId: 'grp-lyrics', groupName: 'Lyrics',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#000000', angle: 0 },
      { id: 'verse', type: 'text', name: 'Lyrics', visible: true, binding: 'verse', customText: '',
        pos: { x: 80, y: 60, w: 1760, h: 900 },
        font: { family: 'Courier Prime', size: 62, weight: 700, italic: false, lineHeight: 1.3, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 80, blur: 16, x: 0, y: 4 },
        outline: { enabled: true, color: '#000000', width: 2 } },
      { id: 'ref', type: 'text', name: 'Song Title', visible: false, binding: 'reference', customText: '',
        pos: { x: 80, y: 990, w: 1760, h: 0 },
        font: { family: 'Manrope', size: 22, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 4, transform: 'uppercase' },
        color: '#ffffff', opacity: 65, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 70, blur: 8, x: 0, y: 2 },
        outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // LED-wall preset, same full-bleed geometry again, paired with 'impact'
    // (see @keyframes kairo-word-in / .kairo-word-impact-hit in styles.css)
    // — the fast word-by-word dynamic-caption look: most words pop in
    // at normal size, a handful of keyword words (picked by isImpactHit in
    // word_split.js) run bigger, bolder, and gold. Base size is smaller
    // than the other Lyrics — * presets since hit words scale up ~1.22×
    // from it — sized so even the enlarged words stay comfortably inside
    // the verse box instead of needing headroom baked into every layout.
    id: 'lyrics-impact', name: 'Lyrics — Impact', layout: 'fullscreen', animation: 'cut', animationSpeed: 1, textAnimation: 'impact', textAnimationSpeed: 1, textHighlightColor: '#ffd23f', textAnimationIntensity: 1,
    groupId: 'grp-lyrics', groupName: 'Lyrics',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#000000', angle: 0 },
      { id: 'verse', type: 'text', name: 'Lyrics', visible: true, binding: 'verse', customText: '',
        pos: { x: 80, y: 60, w: 1760, h: 900 },
        font: { family: 'Manrope', size: 60, weight: 800, italic: false, lineHeight: 1.35, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 80, blur: 20, x: 0, y: 4 },
        outline: { enabled: true, color: '#000000', width: 2 } },
      { id: 'ref', type: 'text', name: 'Song Title', visible: false, binding: 'reference', customText: '',
        pos: { x: 80, y: 990, w: 1760, h: 0 },
        font: { family: 'Manrope', size: 22, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 4, transform: 'uppercase' },
        color: '#ffffff', opacity: 65, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 70, blur: 8, x: 0, y: 2 },
        outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // LED-wall preset, same full-bleed geometry again, paired with
    // 'bold-caption' (see @keyframes kairo-word-boldcap-in / .kairo-word-
    // boldcap in styles.css) — the bold-caption style from viral short-form
    // editing: verse text breaks into short stacked lines, every word runs
    // at a flat heavy weight, and an occasional word explodes much bigger
    // with tight kerning. Base size (64px, bigger than the other
    // Lyrics — * presets' ~52-60px) plus buildBoldCapSpans' own
    // space-evenly vertical distribution across the full verse box is what
    // makes this "fill" the box regardless of a verse's length, rather
    // than sitting as a small cluster in the middle. Weight is left at the
    // layer's own default since .kairo-word-boldcap hardcodes 900 anyway.
    id: 'lyrics-bold-caption', name: 'Lyrics — Bold Caption', layout: 'fullscreen', animation: 'cut', animationSpeed: 1, textAnimation: 'bold-caption', textAnimationSpeed: 1, textAnimationIntensity: 1,
    groupId: 'grp-lyrics', groupName: 'Lyrics',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#000000', angle: 0 },
      { id: 'verse', type: 'text', name: 'Lyrics', visible: true, binding: 'verse', customText: '',
        pos: { x: 80, y: 60, w: 1760, h: 900 },
        font: { family: 'Manrope', size: 64, weight: 800, italic: false, lineHeight: 1.35, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 80, blur: 20, x: 0, y: 4 },
        outline: { enabled: true, color: '#000000', width: 2 } },
      { id: 'ref', type: 'text', name: 'Song Title', visible: false, binding: 'reference', customText: '',
        pos: { x: 80, y: 990, w: 1760, h: 0 },
        font: { family: 'Manrope', size: 22, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 4, transform: 'uppercase' },
        color: '#ffffff', opacity: 65, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 70, blur: 8, x: 0, y: 2 },
        outline: { ...NO_OUTLINE } },
    ],
  },
  // ── Call and response themes ──────────────────────────────────────────────────
  // A call and response on one slide (owner, 6 Dec 2026): the deck's title as a header, then each voice in its own
  // colour with its name small above (the text layer's `roles`, layer_geometry.js). Behind it a real photograph under a
  // dark wash, or a deep green; Clear has none, for keying. Words at 60 px or more.
  ...[
    { id: 'dox-harbour', name: 'Call and response — Lake', photo: 'highlands-3', wash: '#050c18', washOpacity: 52, family: 'Manrope', weight: 600, size: 60,
      roles: { caller: '#ffffff', responder: '#ffb38a', both: '#9fd0ff' } },
    { id: 'dox-ridge', name: 'Call and response — Ridge', photo: 'highlands-4', wash: '#070a0e', washOpacity: 55, family: 'EB Garamond', weight: 600, size: 66,
      roles: { caller: '#f5f1ea', responder: '#f0b48c', both: '#a9dcbc' } },
    { id: 'dox-chapel', name: 'Call and response — Emerald', shade: ['#03110b', '#0f3d26'], family: 'Manrope', weight: 600, size: 60,
      roles: { caller: '#ffffff', responder: '#ffc9a3', both: '#b5f0d0' } },
    { id: 'dox-clear', name: 'Call and response — Clear', photo: null, family: 'Manrope', weight: 700, size: 60,
      roles: { caller: '#ffffff', responder: '#ffb38a', both: '#9fd0ff' } },
  ].map(t => ({
    id: t.id, name: t.name, layout: 'fullscreen', animation: 'fade',
    groupId: 'grp-slides', groupName: 'Slides',
    layers: [
      t.shade
        ? shadeCanvas(...t.shade, 165)
        : t.photo
        ? { id: 'bg', type: 'background', name: 'Canvas', visible: true, fill: 'image', src: `backgrounds/${t.photo}.jpg`, color: t.wash, color2: t.wash, opacity: 100, angle: 0 }
        : { id: 'bg', type: 'background', name: 'Canvas', visible: true, fill: 'transparent', fillBefore: 'solid', color: '#000000', color2: '#000000', opacity: 100, angle: 0 },
      ...(t.photo ? [{ id: 'wash', type: 'background', name: 'Wash', visible: true, fill: 'solid', color: t.wash, color2: t.wash, opacity: t.washOpacity, angle: 0, radius: 0, pos: { x: 0, y: 0, w: 1920, h: 1080 } }] : []),
      { id: 'ref', type: 'text', name: 'Header', visible: true, binding: 'reference', customText: '',
        pos: { x: 260, y: 96, w: 1400, h: 0 },
        font: { family: 'Manrope', size: 30, weight: 800, italic: false, lineHeight: 1.2, letterSpacing: 6, transform: 'uppercase' },
        color: t.roles.responder, opacity: 100, align: 'center',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
      { id: 'rule', type: 'background', name: 'Header rule', visible: true, fill: 'solid', color: t.roles.responder, color2: t.roles.responder, opacity: 80, angle: 0, radius: 2, pos: { x: 920, y: 150, w: 80, h: 4 } },
      { id: 'verse', type: 'text', name: 'Words', visible: true, binding: 'verse', customText: '', roles: { ...t.roles },
        pos: { x: 260, y: 200, w: 1400, h: 790 },
        font: { family: t.family, size: t.size, weight: t.weight, italic: false, lineHeight: 1.25, letterSpacing: 0, transform: 'none' },
        color: t.roles.caller, opacity: 100, align: 'center',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
    ],
  })),
  // ── Timer themes ──────────────────────────────────────────────────────
  // No background (owner, 6 Dec 2026: "timers do not need bg, they just need to be tastefully done"): the canvas is
  // empty, so a timer sends transparent over whatever is behind it. Only the clock itself is drawn.
  {
    // The default look every timer segment falls back to until an operator
    // assigns something else — the whole point is that opening "Edit" on a
    // brand-new segment (themeId still null) shows a real, centered
    // countdown right away instead of an empty canvas with no text layer
    // to explain what the number will look like (see resolveItemBaseLook's
    // timer-specific branch, which reaches for this by id rather than
    // falling through to whatever the output's own default theme is).
    id: 'timer-big', name: 'Timer — Big Countdown', layout: 'fullscreen', animation: 'cut',
    groupId: 'grp-timer', groupName: 'Timer',
    layers: [
      { id: 'timer', type: 'text', name: 'Countdown', visible: true, binding: 'timer', customText: '',
        pos: { x: 160, y: 380, w: 1600, h: 320 },
        font: { family: 'Manrope', size: 200, weight: 700, italic: false, lineHeight: 1, letterSpacing: -4, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center', warnColor: '#ffd60a', overtimeColor: '#ff453a',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // A flip clock: minutes and seconds on two dark tiles, each split across its middle. Each piece is its own layer
    // (timer-m / timer-s bindings), so the tiles, digits and labels move and recolour separately.
    id: 'timer-stacked-min-sec', name: 'Timer — Flip', layout: 'fullscreen', animation: 'cut',
    groupId: 'grp-timer', groupName: 'Timer',
    layers: [
      { id: 'tile-m', type: 'background', name: 'Minute tile', visible: true, fill: 'solid', color: '#111111', color2: '#111111', opacity: 100, angle: 0, radius: 36, pos: { x: 330, y: 290, w: 610, h: 500 } },
      { id: 'tile-s', type: 'background', name: 'Second tile', visible: true, fill: 'solid', color: '#111111', color2: '#111111', opacity: 100, angle: 0, radius: 36, pos: { x: 980, y: 290, w: 610, h: 500 } },
      { id: 'minute', type: 'text', name: 'Minute', visible: true, binding: 'timer-m', customText: '',
        pos: { x: 330, y: 290, w: 610, h: 500 },
        font: { family: 'Bebas Neue', size: 560, weight: 400, italic: false, lineHeight: 1, letterSpacing: 0, transform: 'none' },
        color: '#c4c4c4', opacity: 100, align: 'center', warnColor: '#ffd60a', overtimeColor: '#ff453a',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
      { id: 'second', type: 'text', name: 'Second', visible: true, binding: 'timer-s', customText: '',
        pos: { x: 980, y: 290, w: 610, h: 500 },
        font: { family: 'Bebas Neue', size: 560, weight: 400, italic: false, lineHeight: 1, letterSpacing: 0, transform: 'none' },
        color: '#c4c4c4', opacity: 100, align: 'center', warnColor: '#ffd60a', overtimeColor: '#ff453a',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
      { id: 'split-m', type: 'background', name: 'Minute split', visible: true, fill: 'solid', color: '#000000', color2: '#000000', opacity: 100, angle: 0, radius: 0, pos: { x: 330, y: 538, w: 610, h: 4 } },
      { id: 'split-s', type: 'background', name: 'Second split', visible: true, fill: 'solid', color: '#000000', color2: '#000000', opacity: 100, angle: 0, radius: 0, pos: { x: 980, y: 538, w: 610, h: 4 } },
      { id: 'label-m', type: 'text', name: 'Minute label', visible: true, binding: 'custom', customText: 'MIN',
        pos: { x: 372, y: 326, w: 200, h: 44 },
        font: { family: 'Manrope', size: 30, weight: 700, italic: false, lineHeight: 1, letterSpacing: 2, transform: 'uppercase' },
        color: '#c4c4c4', opacity: 100, align: 'left',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
      { id: 'label-s', type: 'text', name: 'Second label', visible: true, binding: 'custom', customText: 'SEC',
        pos: { x: 1022, y: 326, w: 200, h: 44 },
        font: { family: 'Manrope', size: 30, weight: 700, italic: false, lineHeight: 1, letterSpacing: 2, transform: 'uppercase' },
        color: '#c4c4c4', opacity: 100, align: 'left',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // A hairline ring that runs down with the countdown, light numerals inside it.
    id: 'timer-ring', name: 'Timer — Thin Ring', layout: 'fullscreen', animation: 'cut',
    groupId: 'grp-timer', groupName: 'Timer',
    layers: [
      { id: 'ring', type: 'motion', name: 'Progress Ring', visible: true, opacity: 100, pos: { x: 600, y: 180, w: 720, h: 720 },
        graphic: { kind: 'ring', colors: ['#ffffff', '#ffffff', '#ffd60a', '#ff453a'], thickness: 1.5, trackOpacity: 18, direction: 'deplete', caps: 'round', glow: 0, stateColors: true, seed: 1 } },
      { id: 'timer', type: 'text', name: 'Countdown', visible: true, binding: 'timer', customText: '',
        pos: { x: 600, y: 440, w: 720, h: 200 },
        font: { family: 'Manrope', size: 150, weight: 300, italic: false, lineHeight: 1, letterSpacing: -2, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center', warnColor: '#ffd60a', overtimeColor: '#ff453a',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // Quiet pre-service: the time large on the left, a short heading and a line under it on the right.
    id: 'timer-rays', name: 'Timer — Ambient', layout: 'fullscreen', animation: 'cut',
    groupId: 'grp-timer', groupName: 'Timer',
    layers: [
      { id: 'timer', type: 'text', name: 'Countdown', visible: true, binding: 'timer', customText: '',
        pos: { x: 200, y: 400, w: 900, h: 280 },
        font: { family: 'Space Grotesk', size: 230, weight: 700, italic: false, lineHeight: 1, letterSpacing: -6, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'right', warnColor: '#ffd60a', overtimeColor: '#ff453a',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
      { id: 'rule', type: 'background', name: 'Divider', visible: true, fill: 'solid', color: '#ffffff', color2: '#ffffff', opacity: 35, angle: 0, radius: 0, pos: { x: 1160, y: 440, w: 2, h: 200 } },
      { id: 'label', type: 'text', name: 'Heading', visible: true, binding: 'custom', customText: 'Service begins',
        pos: { x: 1220, y: 452, w: 560, h: 60 },
        font: { family: 'Manrope', size: 44, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'left',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
      { id: 'note', type: 'text', name: 'Line', visible: true, binding: 'custom', customText: 'Find a seat, we start soon.',
        pos: { x: 1220, y: 520, w: 560, h: 110 },
        font: { family: 'Manrope', size: 38, weight: 400, italic: false, lineHeight: 1.3, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 65, align: 'left',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // Editorial: the time very large and grey on the right, a faint upside-down ghost of the minutes behind a spaced,
    // bracketed label on the left, a small line with chevrons above.
    id: 'timer-editorial', name: 'Timer — Editorial', layout: 'fullscreen', animation: 'cut',
    groupId: 'grp-timer', groupName: 'Timer',
    layers: [
      { id: 'ghost', type: 'text', name: 'Ghost minutes', visible: true, binding: 'timer-m', customText: '', decor: true, rotation: 180,
        pos: { x: 170, y: 330, w: 520, h: 420 },
        font: { family: 'Bebas Neue', size: 440, weight: 400, italic: false, lineHeight: 1, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 14, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
      { id: 'timer', type: 'text', name: 'Countdown', visible: true, binding: 'timer', customText: '',
        pos: { x: 720, y: 230, w: 1100, h: 700 },
        font: { family: 'Bebas Neue', size: 560, weight: 400, italic: false, lineHeight: 1, letterSpacing: 0, transform: 'none' },
        color: '#b8b8b8', opacity: 100, align: 'right', warnColor: '#ffd60a', overtimeColor: '#ff453a',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
      { id: 'label', type: 'text', name: 'Label', visible: true, binding: 'custom', customText: '{ Countdown }',
        pos: { x: 120, y: 505, w: 760, h: 70 },
        font: { family: 'Manrope', size: 46, weight: 300, italic: false, lineHeight: 1, letterSpacing: 22, transform: 'uppercase' },
        color: '#ffffff', opacity: 100, align: 'left',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
      { id: 'kicker', type: 'text', name: 'Kicker', visible: true, binding: 'custom', customText: 'Service begins  ›››',
        pos: { x: 820, y: 150, w: 800, h: 60 },
        font: { family: 'Manrope', size: 36, weight: 400, italic: false, lineHeight: 1, letterSpacing: 8, transform: 'uppercase' },
        color: '#ffffff', opacity: 100, align: 'left',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // Minutes and seconds side by side with their names under them, small square colon between.
    id: 'timer-units', name: 'Timer — Labelled', layout: 'fullscreen', animation: 'cut',
    groupId: 'grp-timer', groupName: 'Timer',
    layers: [
      { id: 'minute', type: 'text', name: 'Minutes', visible: true, binding: 'timer-m', customText: '',
        pos: { x: 500, y: 380, w: 420, h: 260 },
        font: { family: 'Inter', size: 250, weight: 500, italic: false, lineHeight: 1, letterSpacing: -6, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center', warnColor: '#ffd60a', overtimeColor: '#ff453a',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
      { id: 'colon', type: 'text', name: 'Colon', visible: true, binding: 'custom', customText: ':',
        pos: { x: 920, y: 380, w: 80, h: 230 },
        font: { family: 'Inter', size: 150, weight: 800, italic: false, lineHeight: 1, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
      { id: 'second', type: 'text', name: 'Seconds', visible: true, binding: 'timer-s', customText: '',
        pos: { x: 1000, y: 380, w: 420, h: 260 },
        font: { family: 'Inter', size: 250, weight: 500, italic: false, lineHeight: 1, letterSpacing: -6, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center', warnColor: '#ffd60a', overtimeColor: '#ff453a',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
      { id: 'label-m', type: 'text', name: 'Minutes label', visible: true, binding: 'custom', customText: 'Minutes',
        pos: { x: 500, y: 660, w: 420, h: 50 },
        font: { family: 'Inter', size: 30, weight: 500, italic: false, lineHeight: 1, letterSpacing: 1, transform: 'uppercase' },
        color: '#ffffff', opacity: 85, align: 'center',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
      { id: 'label-s', type: 'text', name: 'Seconds label', visible: true, binding: 'custom', customText: 'Seconds',
        pos: { x: 1000, y: 660, w: 420, h: 50 },
        font: { family: 'Inter', size: 30, weight: 500, italic: false, lineHeight: 1, letterSpacing: 1, transform: 'uppercase' },
        color: '#ffffff', opacity: 85, align: 'center',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // Full — Background's layout over slow-moving light.
    id: 'full-aurora', name: 'Full — Aurora', layout: 'fullscreen', animation: 'fade',
    groupId: 'grp-bible', groupName: 'Bible',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'gradient', color: '#07070c', opacity: 100, color2: '#10101c', angle: 160 },
      { id: 'light', type: 'motion', name: 'Aurora', visible: true, opacity: 100, pos: { x: 0, y: 0, w: 1920, h: 1080 },
        graphic: { kind: 'aurora', colors: ['#6d28d9', '#0ea5e9', '#db2777'], count: 4, size: 90, intensity: 42, speed: 0.45, blend: 'glow', seed: 5 } },
      { id: 'verse', type: 'text', name: 'Verse', visible: true, binding: 'verse', customText: '',
        pos: { x: 210, y: 190, w: 1500, h: 610 },
        font: { family: 'Manrope', size: 64, weight: 500, italic: false, lineHeight: 1.35, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
      { id: 'ref', type: 'text', name: 'Reference', visible: true, binding: 'reference', customText: '',
        pos: { x: 210, y: 820, w: 1500, h: 0 },
        font: { family: 'Manrope', size: 28, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 4, transform: 'uppercase' },
        color: '#ffffff', opacity: 90, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
    ],
  },
  {
    // A night sky of twinkling stars behind the lyrics.
    id: 'lyrics-starlight', name: 'Lyrics — Starlight', layout: 'fullscreen', animation: 'fade',
    groupId: 'grp-lyrics', groupName: 'Lyrics',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true,
        fill: 'gradient', color: '#020412', opacity: 100, color2: '#0b1030', angle: 180 },
      { id: 'stars', type: 'motion', name: 'Sparkles', visible: true, opacity: 100, pos: { x: 0, y: 0, w: 1920, h: 1080 },
        graphic: { kind: 'sparkles', colors: ['#ffffff', '#c7d2fe'], count: 90, size: 3, intensity: 90, speed: 0.8, seed: 8 } },
      { id: 'verse', type: 'text', name: 'Lyrics', visible: true, binding: 'verse', customText: '',
        pos: { x: 160, y: 250, w: 1600, h: 600 },
        font: { family: 'Manrope', size: 76, weight: 700, italic: false, lineHeight: 1.25, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { enabled: true, color: '#000000', opacity: 70, blur: 18, x: 0, y: 4 }, outline: { ...NO_OUTLINE } },
      { id: 'ref', type: 'text', name: 'Song Title', visible: false, binding: 'reference', customText: '',
        pos: { x: 160, y: 880, w: 1600, h: 0 },
        font: { family: 'Manrope', size: 24, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 4, transform: 'uppercase' },
        color: '#ffffff', opacity: 60, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
    ],
  },
];

// Screen themes (Director mode): a whole screen in one theme. The live picture shows in
// the video zone, the verse or slide fills the other side, over a background. Listed only
// while Director mode is on (groupId 'grp-screen').
// The Screens' backdrop: a deep navy, dark enough for white text and a camera picture to stand out.
function screenCanvas() {
  const stops = [{ pos: 0, color: '#050b1f' }, { pos: 55, color: '#0a1a45' }, { pos: 100, color: '#13266b' }];
  return { id: 'bg', type: 'background', name: 'Canvas', visible: true,
    fill: 'gradient', color: stops[0].color, color2: stops[2].color, opacity: 100, angle: 150,
    gradientStops: stops, gradientGlows: [{ x: 100, y: 100, rx: 55, ry: 45, color: '#1f3fb8' }] };
}
function screenTheme(id, name, videoLeft, videoW) {
  const gap = 40, margin = 60, top = 120, h = 840;
  const W = window.KAIRO_DESIGN_W || 1920;
  const textW = W - margin * 2 - videoW - gap;
  const vx = videoLeft ? margin : W - margin - videoW;
  const tx = videoLeft ? margin + videoW + gap : margin;
  const inset = 60;
  return {
    id, name, layout: 'fullscreen', animation: 'fade',
    groupId: 'grp-screen', groupName: 'Screens (Director mode)',
    layers: [
      screenCanvas(),
      { id: 'zone', type: 'videozone', name: 'Video zone', visible: true, radius: 36, frameWidth: 8, frameColor: '#ffffff', opacity: 100,
        pos: { x: vx, y: top, w: videoW, h } },
      // Where slides and Bible verses show. They keep their own theme and branding here; add text
      // layers bound to the verse to this theme and it styles the text itself instead.
      { id: 'content', type: 'contentzone', name: 'Content zone', visible: true, radius: 36, frameWidth: 0, frameColor: '#ffffff', opacity: 100,
        pos: { x: tx, y: top, w: textW, h } },
    ],
  };
}
// The camera full screen, the words on a band across the bottom third (owner, 2026-10-18: over live
// video it is a lower third or a split). The verse and reference are this theme's own text layers, not
// a content zone: a zone scales a whole 16:9 theme into its box, and in a band that leaves tiny words.
function screenLowerThird() {
  return {
    id: 'screen-lower-third', name: 'Screen — Lower third', layout: 'fullscreen', animation: 'fade',
    groupId: 'grp-screen', groupName: 'Screens (Director mode)',
    layers: [
      screenCanvas(),
      { id: 'zone', type: 'videozone', name: 'Video zone', visible: true, radius: 0, frameWidth: 0, frameColor: '#ffffff', opacity: 100,
        pos: { x: 0, y: 0, w: 1920, h: 1080 } },
      // Shown only while a verse or slide is up (display.html paintLayer showWith).
      { id: 'band', type: 'background', name: 'Band', visible: true, showWith: 'words',
        fill: 'gradient', color: '#050b1f', color2: '#0a1a45', opacity: 88, angle: 90, radius: 0,
        pos: { x: 0, y: 760, w: 1920, h: 260 } },
      { id: 'verse', type: 'text', name: 'Verse', visible: true, binding: 'verse', customText: '',
        pos: { x: 120, y: 790, w: 1680, h: 150 },
        font: { family: 'Manrope', size: 44, weight: 500, italic: false, lineHeight: 1.3, letterSpacing: 0, transform: 'none' },
        color: '#ffffff', opacity: 100, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
      { id: 'ref', type: 'text', name: 'Reference', visible: true, binding: 'reference', customText: '',
        pos: { x: 120, y: 958, w: 1680, h: 0 },
        font: { family: 'Manrope', size: 22, weight: 800, italic: false, lineHeight: 1.2, letterSpacing: 6, transform: 'uppercase' },
        color: '#ffffff', opacity: 90, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
    ],
  };
}
DEFAULT_LOOKS.push(
  screenTheme('screen-split-left', 'Screen — Video left', true, 640),
  screenTheme('screen-split-right', 'Screen — Video right', false, 640),
  screenTheme('screen-split-half', 'Screen — Half and half', true, 900),
  screenLowerThird(),
);

// Lyric presets (groupId 'grp-lyrics'): ready-made looks for song lyrics, over a transparent canvas so they key
// over a camera or motion background. Each is one style of type; the words, size and place can all be changed
// after picking one, like any theme.
function lyricCanvas() {
  return { id: 'bg', type: 'background', name: 'Canvas', visible: true, fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#000000', angle: 0 };
}
function lyricText(id, name, o) {
  return { id, type: 'text', name, visible: true, binding: 'verse', customText: '',
    pos: o.pos || { x: 140, y: 250, w: 1640, h: 580 },
    font: { family: o.family, size: o.size, weight: o.weight, italic: !!o.italic, lineHeight: o.lineHeight, letterSpacing: o.spacing || 0, transform: o.transform || 'none' },
    color: o.color || '#ffffff', opacity: o.opacity == null ? 100 : o.opacity, align: o.align || 'center',
    shadow: o.shadow || { ...TXT_SHADOW_NONE }, outline: o.outline || { ...NO_OUTLINE } };
}
function lyricLook(id, name, layers, { canvas, ...extra } = {}) {
  return { id, name, layout: 'fullscreen', animation: 'fade', groupId: 'grp-lyrics', groupName: 'Lyrics', ...extra,
    layers: [{ ...lyricCanvas(), ...canvas }, ...layers,
      { id: 'ref', type: 'text', name: 'Song Title', visible: false, binding: 'reference', customText: '', pos: { x: 140, y: 900, w: 1640, h: 0 },
        font: { family: 'Inter', size: 26, weight: 600, italic: false, lineHeight: 1.2, letterSpacing: 6, transform: 'uppercase' },
        color: '#ffffff', opacity: 55, align: 'center', shadow: { enabled: true, color: '#000000', opacity: 80, blur: 10, x: 0, y: 2 }, outline: { ...NO_OUTLINE } }] };
}
const LYRIC_SOFT = (blur, opacity, color) => ({ enabled: true, color: color || '#000000', opacity, blur, x: 0, y: 4 });
DEFAULT_LOOKS.push(
  // Big, tight, left-aligned and in sentence case: modern and confident.
  lyricLook('lyrics-clean-left', 'Lyrics — Clean, left', [
    lyricText('verse', 'Lyrics', { family: 'Inter', size: 124, weight: 800, lineHeight: 1.02, spacing: -3, align: 'left', pos: { x: 120, y: 250, w: 1500, h: 580 }, shadow: LYRIC_SOFT(26, 55) })]),
  // Caps with a soft shadow: works over almost anything.
  lyricLook('lyrics-caps-soft', 'Lyrics — Caps, soft shadow', [
    lyricText('verse', 'Lyrics', { family: 'Inter', size: 108, weight: 800, lineHeight: 1.1, spacing: -1, transform: 'uppercase', shadow: LYRIC_SOFT(28, 70) })]),
  // A heavy face with a blurry dark halo, so the words lift off bright, busy video.
  lyricLook('lyrics-busy-video', 'Lyrics — For busy video', [
    lyricText('verse', 'Lyrics', { family: 'Inter', size: 112, weight: 900, lineHeight: 1.08, transform: 'uppercase', shadow: LYRIC_SOFT(44, 95), outline: { enabled: true, color: '#000000', width: 3 } })]),
  // Condensed poster caps, tight and tall, like a lyric video.
  lyricLook('lyrics-poster', 'Lyrics — Poster', [
    lyricText('verse', 'Lyrics', { family: 'Anton', size: 170, weight: 400, lineHeight: 0.98, transform: 'uppercase', pos: { x: 200, y: 200, w: 1520, h: 680 }, shadow: LYRIC_SOFT(20, 45) })]),
  // Huge condensed caps that stay big and wrap onto more lines.
  lyricLook('lyrics-condensed', 'Lyrics — Huge condensed', [
    lyricText('verse', 'Lyrics', { family: 'Bebas Neue', size: 250, weight: 400, lineHeight: 0.9, spacing: 2, transform: 'uppercase', pos: { x: 160, y: 140, w: 1600, h: 800 }, shadow: LYRIC_SOFT(18, 35) })]),
  // Screen-printed: warm ink a little off register behind cream caps.
  lyricLook('lyrics-printed', 'Lyrics — Screen-printed', [
    lyricText('ink', 'Ink', { family: 'Archivo Black', size: 112, weight: 400, lineHeight: 1.06, transform: 'uppercase', color: '#E8803C', opacity: 88, pos: { x: 150, y: 256, w: 1640, h: 580 } }),
    lyricText('verse', 'Lyrics', { family: 'Archivo Black', size: 112, weight: 400, lineHeight: 1.06, transform: 'uppercase', color: '#FBF1E1', opacity: 100 })]),
  // Soft, glowing caps with a wide track.
  lyricLook('lyrics-glow', 'Lyrics — Soft glow', [
    lyricText('verse', 'Lyrics', { family: 'Inter', size: 100, weight: 700, lineHeight: 1.18, spacing: 5, transform: 'uppercase', color: '#FFF1F4', shadow: LYRIC_SOFT(42, 95, '#FF9AB8') })]),
  // One block of heavy capitals: every line sized to the same width, so short lines run big, one even gap apart
  // (lyric_layout.js). Two-tone puts the last part in the highlight colour.
  lyricLook('lyrics-stacked', 'Lyrics — Stacked', [
    lyricText('verse', 'Lyrics', { family: 'Inter', size: 100, weight: 900, lineHeight: 1, transform: 'uppercase', pos: { x: 140, y: 110, w: 1640, h: 860 }, shadow: LYRIC_SOFT(30, 75) })],
    { textAnimation: 'stacked' }),
  lyricLook('lyrics-stacked-two-tone', 'Lyrics — Stacked, two-tone', [
    lyricText('verse', 'Lyrics', { family: 'Inter', size: 100, weight: 900, lineHeight: 1, transform: 'uppercase', pos: { x: 140, y: 110, w: 1640, h: 860 }, shadow: LYRIC_SOFT(30, 75) })],
    { textAnimation: 'stacked-two-tone', textHighlightColor: '#FFE11A' }),
  // The slide's lines come in from alternate sides and stop to be read; at the next slide they carry on out.
  lyricLook('lyrics-slide-in', 'Lyrics — Slide in', [
    lyricText('verse', 'Lyrics', { family: 'Inter', size: 100, weight: 900, lineHeight: 1, transform: 'uppercase', pos: { x: 140, y: 110, w: 1640, h: 860 }, shadow: LYRIC_SOFT(30, 75) })],
    { textAnimation: 'slide-in', textHighlightColor: '#FFE11A' }),
  // The slide's own lines, one to a row, all one size, whatever the screen's shape (lyric_layout.js planRows).
  lyricLook('lyrics-fit-rows', 'Lyrics — Fit lines', [
    lyricText('verse', 'Lyrics', { family: 'Inter', size: 100, weight: 800, lineHeight: 1.05, pos: { x: 120, y: 90, w: 1680, h: 900 }, shadow: LYRIC_SOFT(18, 80) })],
    { textAnimation: 'fit-rows' }),
  // The song as one column to follow along: the lines being sung lit, the ones around them dimmed, over deep blue.
  lyricLook('lyrics-flow', 'Lyrics — Flow', [
    lyricText('verse', 'Lyrics', { family: 'Inter', size: 96, weight: 700, lineHeight: 1.12, spacing: -1, pos: { x: 150, y: 0, w: 1620, h: 1080 } })],
    { textAnimation: 'flow', canvas: { fill: 'gradient', color: '#0b1f52', color2: '#050916', angle: 170,
      gradientStops: [{ pos: 0, color: '#0b1f52' }, { pos: 55, color: '#0a1638' }, { pos: 100, color: '#050916' }],
      gradientGlows: [{ x: 80, y: 18, rx: 50, ry: 62, color: '#2f6bdc' }, { x: 8, y: 78, rx: 42, ry: 55, color: '#1b3fa8' }, { x: 52, y: 104, rx: 50, ry: 38, color: '#0f7fa8' }] } }),
  // Smaller lines low on the screen, for camera shots and the stream.
  lyricLook('lyrics-lower-third', 'Lyrics — Lower third', [
    lyricText('verse', 'Lyrics', { family: 'Inter', size: 58, weight: 700, lineHeight: 1.18, align: 'left', pos: { x: 120, y: 840, w: 1500, h: 150 }, shadow: LYRIC_SOFT(14, 85) })]),
);

// Monitor layouts (groupId 'grp-monitor'): what a Monitor output shows, for whoever is up
// front. Text layers can show what is on screen now (the verse binding), its reference, the
// next slide, the time of day, the countdown and the message from the booth. Picked per
// Monitor under Room → Screens; never offered as a theme for slides or verses.
// The next line on a Monitor is yellow, so it reads apart from what is on screen now (owner, 2026-10-17).
const MONITOR_NEXT_YELLOW = '#ffd23f';
function monitorText(id, name, binding, pos, size, opts = {}) {
  return { id, type: 'text', name, visible: true, binding, customText: opts.text || '',
    pos, font: { family: 'Manrope', size, weight: opts.weight || 600, italic: false, lineHeight: opts.lineHeight || 1.22, letterSpacing: opts.spacing || 0, transform: opts.transform || 'none' },
    color: opts.color || '#ffffff', opacity: opts.opacity || 100, align: opts.align || 'left',
    shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } };
}
function monitorCanvas() {
  return { id: 'bg', type: 'background', name: 'Canvas', visible: true, fill: 'solid', color: '#000000', color2: '#000000', opacity: 100, angle: 160 };
}
const MONITOR_GROUP = { groupId: 'grp-monitor', groupName: 'Monitor' };
DEFAULT_LOOKS.push(
  { id: 'monitor-classic', name: 'Monitor — Now and next', layout: 'fullscreen', animation: 'cut', ...MONITOR_GROUP,
    layers: [
      monitorCanvas(),
      monitorText('clock', 'Time', 'mon-clock', { x: 77, y: 40, w: 600, h: 100 }, 80, { weight: 800 }),
      monitorText('timer', 'Countdown', 'timer', { x: 1243, y: 40, w: 600, h: 100 }, 80, { weight: 800, align: 'right' }),
      monitorText('ref', 'Reference', 'reference', { x: 77, y: 190, w: 1766, h: 50 }, 36, { weight: 700, spacing: 3, transform: 'uppercase', color: '#f5b74e' }),
      monitorText('verse', 'On screen now', 'verse', { x: 77, y: 250, w: 1766, h: 520 }, 96),
      monitorText('message', 'Message', 'mon-message', { x: 77, y: 790, w: 1766, h: 80 }, 48, { weight: 700, color: '#f5b74e' }),
      monitorText('next-ref', 'Next (reference)', 'mon-next-ref', { x: 77, y: 890, w: 1766, h: 40 }, 26, { weight: 700, spacing: 3, transform: 'uppercase', color: MONITOR_NEXT_YELLOW }),
      monitorText('next', 'Next', 'mon-next', { x: 77, y: 935, w: 1766, h: 110 }, 42, { weight: 500, color: MONITOR_NEXT_YELLOW }),
    ] },
  { id: 'monitor-words', name: 'Monitor — Big words', layout: 'fullscreen', animation: 'cut', ...MONITOR_GROUP,
    layers: [
      monitorCanvas(),
      monitorText('verse', 'On screen now', 'verse', { x: 77, y: 60, w: 1766, h: 820 }, 120, { align: 'center' }),
      monitorText('message', 'Message', 'mon-message', { x: 77, y: 890, w: 1766, h: 70 }, 44, { weight: 700, color: '#f5b74e', align: 'center' }),
      monitorText('clock', 'Time', 'mon-clock', { x: 77, y: 975, w: 600, h: 80 }, 56, { weight: 800, opacity: 70 }),
      monitorText('timer', 'Countdown', 'timer', { x: 1243, y: 975, w: 600, h: 80 }, 56, { weight: 800, align: 'right' }),
    ] },
);
// A boxed Monitor (owner's reference photo, 2026-10-17): time and countdown small across
// the top, the booth's message in its own box top right, the words now in a ruled box
// and the next line in the box under it. Every part is a layer: move or resize any of
// them in Theme Studio to put the message (or anything) somewhere else.
// A ruled box: a light shape, and the box's own colour 4 px inside it (two shapes, so
// the rule's width and colour are edited like any shape).
function monitorBox(id, name, pos, color) {
  const shape = (sid, sname, c, p) => ({ id: sid, type: 'background', name: sname, visible: true, fill: 'solid', color: c, color2: c, opacity: 100, angle: 0, radius: 0, pos: p });
  return [
    shape(`${id}-rule`, `${name} rule`, '#e8ecf5', pos),
    shape(id, name, color, { x: pos.x + 4, y: pos.y + 4, w: pos.w - 8, h: pos.h - 8 }),
  ];
}
DEFAULT_LOOKS.push(
  { id: 'monitor-boxed', name: 'Monitor — Boxed', layout: 'fullscreen', animation: 'cut', ...MONITOR_GROUP,
    layers: [
      { ...monitorCanvas(), color: '#0d1530', color2: '#0d1530' },
      monitorText('clock-label', 'Time label', 'custom', { x: 60, y: 28, w: 520, h: 30 }, 22, { weight: 800, spacing: 3, transform: 'uppercase', opacity: 60, text: 'Time of day' }),
      monitorText('clock', 'Time', 'mon-clock', { x: 60, y: 62, w: 520, h: 80 }, 56, { weight: 800 }),
      monitorText('timer-label', 'Countdown label', 'custom', { x: 620, y: 28, w: 520, h: 30 }, 22, { weight: 800, spacing: 3, transform: 'uppercase', opacity: 60, text: 'Part countdown' }),
      monitorText('timer', 'Countdown', 'timer', { x: 620, y: 62, w: 520, h: 80 }, 56, { weight: 800 }),
      ...monitorBox('message-box', 'Message box', { x: 1180, y: 24, w: 680, h: 136 }, '#3b4fb8'),
      monitorText('message', 'Message', 'mon-message', { x: 1204, y: 40, w: 632, h: 104 }, 40, { weight: 800, align: 'center' }),
      ...monitorBox('now-box', 'Now box', { x: 60, y: 184, w: 1800, h: 560 }, '#0d1530'),
      monitorText('verse', 'On screen now', 'verse', { x: 96, y: 210, w: 1728, h: 510 }, 104, { weight: 700, align: 'center', lineHeight: 1.12 }),
      ...monitorBox('next-box', 'Next box', { x: 60, y: 744, w: 1800, h: 300 }, '#0d1530'),
      monitorText('next-ref', 'Next (reference)', 'mon-next-ref', { x: 96, y: 760, w: 1728, h: 36 }, 24, { weight: 800, spacing: 3, transform: 'uppercase', color: MONITOR_NEXT_YELLOW }),
      monitorText('next', 'Next', 'mon-next', { x: 96, y: 800, w: 1728, h: 220 }, 76, { weight: 600, align: 'center', color: MONITOR_NEXT_YELLOW }),
    ] },
);

// A stage Monitor for a band or choir (the owner's reference, 11 Dec 2026): the words now and the next words on the left, the
// group's name, the next group, the time, the countdown and the booth's message stacked on the right. Positions are the
// reference image measured; every part is a layer, so a team moves, resizes or restyles it like any theme.
const STAGE_PALE = '#d0e6f7';
DEFAULT_LOOKS.push(
  { id: 'monitor-stage', name: 'Monitor — Stage', layout: 'fullscreen', animation: 'cut', ...MONITOR_GROUP,
    layers: [
      monitorCanvas(),
      monitorText('verse', 'On screen now', 'verse', { x: 40, y: 40, w: 1180, h: 640 }, 72, { weight: 500 }),
      monitorText('next', 'Next', 'mon-next', { x: 40, y: 700, w: 1180, h: 340 }, 48, { weight: 500, color: STAGE_PALE }),
      monitorText('group', 'Group', 'mon-group', { x: 1260, y: 40, w: 620, h: 100 }, 54, { weight: 500, color: STAGE_PALE }),
      { ...monitorText('next-group', 'Next group', 'mon-next-group', { x: 1260, y: 150, w: 620, h: 80 }, 38, { weight: 500, color: '#e6e7e8' }), prefix: 'Next: ' },
      monitorText('clock', 'Time', 'mon-clock', { x: 1260, y: 260, w: 620, h: 140 }, 96, { weight: 500, align: 'center' }),
      monitorText('timer-label', 'Countdown name', 'mon-timer-label', { x: 1260, y: 424, w: 620, h: 50 }, 38, { weight: 500, align: 'center', color: '#b8bcc0', transform: 'uppercase', spacing: 1 }),
      monitorText('timer', 'Countdown', 'timer', { x: 1260, y: 474, w: 620, h: 100 }, 96, { weight: 500, align: 'center', color: STAGE_PALE }),
      monitorText('message', 'Message', 'mon-message', { x: 1260, y: 600, w: 620, h: 440 }, 54, { weight: 500, align: 'center', color: STAGE_PALE }),
    ] },
);

// The order of service on a Monitor (owner, 29 Nov 2026: "an airport screen showing what's going on and what is next"),
// built from the same parts as any Monitor theme: the svc- texts (the part running, its countdown, what is next) and a
// shape that fills with the segment's progress. Move, resize, restyle or delete any of them in Theme Studio.
const SVC_GREY = '#8c8c8c';
function monitorProgressBar(pos) {
  const shape = (id, name, color, binding) => ({ id, type: 'background', name, visible: true, fill: 'solid', color, color2: color, opacity: 100, angle: 0, radius: 0, pos, ...(binding ? { binding } : {}) });
  return [shape('bar-track', 'Progress track', '#ffffff'), shape('bar-fill', 'Progress', '#3baa5c', 'svc-progress')];
}
function serviceHeader() {
  return [
    monitorCanvas(),
    monitorText('title', 'Title', 'custom', { x: 96, y: 56, w: 900, h: 50 }, 34, { weight: 600, spacing: 6, opacity: 55, text: 'ORDER OF SERVICE' }),
    monitorText('clock', 'Time', 'mon-clock', { x: 1124, y: 44, w: 700, h: 80 }, 64, { weight: 700, opacity: 75, align: 'right' }),
    ...monitorProgressBar({ x: 96, y: 150, w: 1728, h: 26 }),
  ];
}
DEFAULT_LOOKS.push(
  { id: 'monitor-service-focus', name: 'Monitor — Order of service, focus', layout: 'fullscreen', animation: 'cut', ...MONITOR_GROUP,
    layers: [
      ...serviceHeader(),
      monitorText('now-label', 'Now or next up', 'svc-now-label', { x: 96, y: 270, w: 800, h: 50 }, 40, { weight: 700, spacing: 5, color: '#f5421a' }),
      monitorText('now', 'Part running', 'svc-now', { x: 96, y: 330, w: 800, h: 300 }, 110, { weight: 700, lineHeight: 1.02 }),
      monitorText('now-sub', 'Its line', 'svc-now-sub', { x: 96, y: 650, w: 800, h: 60 }, 46, { weight: 500, color: SVC_GREY }),
      monitorText('time', 'Countdown', 'svc-time', { x: 900, y: 320, w: 924, h: 360 }, 250, { weight: 700, align: 'right', lineHeight: 0.9 }),
      monitorText('next-label', 'Next and its time', 'svc-next-label', { x: 1020, y: 870, w: 804, h: 44 }, 36, { weight: 600, spacing: 4, color: MONITOR_NEXT_YELLOW, opacity: 75, align: 'right' }),
      monitorText('next', 'Next part', 'svc-next', { x: 1020, y: 920, w: 804, h: 110 }, 86, { weight: 700, color: MONITOR_NEXT_YELLOW, align: 'right' }),
    ] },
  { id: 'monitor-service-stacked', name: 'Monitor — Order of service, stacked', layout: 'fullscreen', animation: 'cut', ...MONITOR_GROUP,
    layers: [
      ...serviceHeader(),
      monitorText('now-label', 'Now or next up', 'svc-now-label', { x: 96, y: 240, w: 800, h: 50 }, 40, { weight: 700, spacing: 5, color: '#f5421a' }),
      monitorText('now', 'Part running', 'svc-now', { x: 96, y: 295, w: 1050, h: 200 }, 92, { weight: 700, lineHeight: 1.02 }),
      monitorText('now-sub', 'Its line', 'svc-now-sub', { x: 96, y: 505, w: 1100, h: 60 }, 46, { weight: 500, color: SVC_GREY }),
      monitorText('time', 'Countdown', 'svc-time', { x: 1200, y: 270, w: 624, h: 280 }, 190, { weight: 700, align: 'right', lineHeight: 0.9 }),
      monitorText('next-label', 'Next and its time', 'svc-next-label', { x: 96, y: 650, w: 1100, h: 44 }, 36, { weight: 600, spacing: 4, color: MONITOR_NEXT_YELLOW, opacity: 75 }),
      monitorText('next', 'Next part', 'svc-next', { x: 96, y: 700, w: 1100, h: 130 }, 96, { weight: 700, color: MONITOR_NEXT_YELLOW }),
      monitorText('next-in', 'When the next one starts', 'svc-next-in', { x: 1200, y: 720, w: 624, h: 100 }, 70, { weight: 600, color: MONITOR_NEXT_YELLOW, opacity: 80, align: 'right' }),
      monitorText('later', 'The ones after', 'svc-later', { x: 96, y: 950, w: 1728, h: 60 }, 42, { weight: 500, color: '#737373' }),
    ] },
);

// Warm, a theme for slides: scripture, lyrics and sermon notes in one set of colours (owner, 19 Dec 2026): cream,
// amber, burnt orange and deep brown. Every shape, size, colour and font is editable in Theme Studio.
const WARM = { cream: '#fbf1de', sand: '#f3d6a4', amber: '#f2a03d', orange: '#d9661f', rust: '#a8401a', brown: '#3a1d0c', night: '#1f0f06' };
const WARM_GROUP = { groupId: 'grp-warm', groupName: 'Warm' };
function warmCanvas(stops, angle) {
  return { id: 'bg', type: 'background', name: 'Canvas', visible: true, fill: 'gradient', color: stops[0], color2: stops[stops.length - 1],
    opacity: 100, angle, gradientStops: stops.map((c, i) => ({ pos: Math.round(i * 100 / (stops.length - 1)), color: c })) };
}
// A bundled photo (src/backgrounds) as its own layer, under a warm tint layer: swap the
// picture or change the tint's strength in Theme Studio.
function warmPhoto(id, name, photo, pos) {
  return { id, type: 'background', name, visible: true, fill: 'image', src: `backgrounds/${photo}.jpg`, color: poolColor(photo), color2: '#1c1c30', opacity: 100, angle: 0, radius: 0,
    ...(pos ? { pos } : {}) };
}
function warmShape(id, name, pos, from, to, angle = 90, opacity = 100) {
  return { id, type: 'background', name, visible: true, fill: from === to ? 'solid' : 'gradient', color: from, color2: to, opacity, angle, radius: 0,
    ...(from === to ? {} : { gradientStops: [{ pos: 0, color: from }, { pos: 100, color: to }] }), pos };
}
function warmText(id, name, binding, pos, family, size, weight, color, opts = {}) {
  return { id, type: 'text', name, visible: true, binding, customText: opts.text || '', ...(opts.follows ? { follows: opts.follows } : {}),
    pos, font: { family, size, weight, italic: false, lineHeight: opts.lineHeight || 1.15, letterSpacing: opts.spacing || 0, transform: opts.transform || 'none' },
    color, opacity: opts.opacity || 100, align: opts.align || 'left',
    shadow: opts.shadow ? { ...TXT_SHADOW_SOFT } : { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } };
}
DEFAULT_LOOKS.push(
  { id: 'warm-scripture', name: 'Warm — Scripture', layout: 'fullscreen', animation: 'fade', ...WARM_GROUP,
    layers: [
      warmCanvas([WARM.cream, WARM.sand, WARM.amber], 170),
      warmText('verse', 'Verse', 'verse', { x: 210, y: 220, w: 1500, h: 560 }, 'Bebas Neue', 96, 400, WARM.rust, { align: 'center', lineHeight: 1.08, spacing: 1 }),
      warmText('ref', 'Reference', 'reference', { x: 210, y: 820, w: 1500, h: 50 }, 'Montserrat', 32, 700, WARM.brown, { align: 'center', transform: 'uppercase', spacing: 5 }),
    ] },
  { id: 'warm-lower-third', name: 'Warm — Lower third', layout: 'lower-third', animation: 'slide-up', ...WARM_GROUP,
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true, fill: 'transparent', fillBefore: 'solid', color: '#000000', opacity: 100, color2: '#000000', angle: 0 },
      warmShape('band-verse', 'Verse band', { x: 0, y: 770, w: 1920, h: 200 }, WARM.brown, WARM.rust, 90, 94),
      warmShape('band-ref', 'Reference band', { x: 0, y: 970, w: 1920, h: 70 }, WARM.amber, WARM.orange, 90),
      warmText('verse', 'Verse', 'verse', { x: 96, y: 796, w: 1728, h: 150 }, 'Montserrat', 42, 600, WARM.cream, { align: 'center', lineHeight: 1.3 }),
      warmText('ref', 'Reference', 'reference', { x: 96, y: 988, w: 1728, h: 0 }, 'Montserrat', 24, 800, WARM.night, { align: 'center', transform: 'uppercase', spacing: 6 }),
    ] },
  { id: 'warm-lyrics', name: 'Warm — Lyrics', layout: 'fullscreen', animation: 'fade', ...WARM_GROUP,
    layers: [
      warmCanvas([WARM.night, WARM.brown, WARM.orange], 160),
      { ...warmShape('tint', 'Warm tint', { x: 0, y: 0, w: 1920, h: 1080 }, WARM.rust, WARM.amber, 160, 100), blendMode: 'Multiply' },
      warmShape('shade', 'Text shade', { x: 0, y: 0, w: 1920, h: 1080 }, WARM.night, WARM.night, 0, 20),
      warmText('verse', 'Lyrics', 'verse', { x: 160, y: 260, w: 1600, h: 560 }, 'Montserrat', 76, 700, WARM.cream, { align: 'center', lineHeight: 1.25, shadow: true }),
    ] },
  // The slide's first line is its heading, the lines under it are its points (notesHtml, layer_geometry.js).
  { id: 'warm-notes', name: 'Warm — Sermon notes', layout: 'fullscreen', animation: 'fade', ...WARM_GROUP,
    layers: [
      warmCanvas([WARM.night, WARM.brown, WARM.rust], 135),
      { ...warmText('body', 'Slide words', 'verse', { x: 140, y: 110, w: 1640, h: 800 }, 'Montserrat', 60, 600, WARM.cream, { lineHeight: 1.3 }),
        notes: { font: 'Bebas Neue', color: WARM.sand, marker: WARM.amber } },
      warmText('ref', 'Reference', 'reference', { x: 140, y: 950, w: 1640, h: 50 }, 'Montserrat', 30, 700, WARM.amber, { transform: 'uppercase', spacing: 4 }),
    ] },
  // No longer offered: greeting slides with their words typed in, not themes (RETIRED_THEME_IDS).
  { id: 'warm-title-dark', name: 'Warm — Title, dark', layout: 'fullscreen', animation: 'fade', ...WARM_GROUP,
    layers: [
      warmCanvas([WARM.night, WARM.brown, WARM.rust], 135),
      warmPhoto('photo', 'Photo', 'stage', { x: 0, y: 0, w: 1920, h: 1080 }),
      { ...warmShape('tint', 'Warm tint', { x: 0, y: 0, w: 1920, h: 1080 }, WARM.rust, WARM.amber, 120, 100), blendMode: 'Multiply' },
      warmShape('shade', 'Text shade', { x: 0, y: 0, w: 1920, h: 1080 }, WARM.night, WARM.night, 0, 25),
      warmShape('rule', 'Accent rule', { x: 146, y: 262, w: 120, h: 10 }, WARM.amber, WARM.amber),
      warmText('title', 'Title', 'custom', { x: 140, y: 330, w: 1400, h: 260 }, 'Bebas Neue', 230, 400, WARM.sand, { text: 'WELCOME', lineHeight: 0.95, spacing: 2 }),
      warmText('subtitle', 'Subtitle', 'custom', { x: 146, y: 600, w: 1400, h: 60 }, 'Montserrat', 40, 600, WARM.cream, { text: "We're glad you're here", transform: 'uppercase', spacing: 6, opacity: 85 }),
      warmText('body', 'Slide words', 'verse', { x: 146, y: 720, w: 1300, h: 220 }, 'Montserrat', 34, 500, WARM.cream, { opacity: 75, lineHeight: 1.4 }),
    ] },
  { id: 'warm-title-light', name: 'Warm — Title, light', layout: 'fullscreen', animation: 'fade', ...WARM_GROUP,
    layers: [
      warmCanvas([WARM.cream, WARM.sand, WARM.amber], 160),
      warmText('title', 'Title', 'custom', { x: 140, y: 300, w: 1700, h: 190 }, 'Bebas Neue', 170, 400, WARM.rust, { text: 'SERVICE BEGINS', lineHeight: 0.95, spacing: 2 }),
      warmText('subtitle', 'Subtitle', 'custom', { x: 146, y: 500, w: 1400, h: 60 }, 'Montserrat', 44, 600, WARM.brown, { text: 'In a moment', transform: 'uppercase', spacing: 6 }),
      warmText('body', 'Slide words', 'verse', { x: 146, y: 620, w: 1400, h: 220 }, 'Montserrat', 34, 500, WARM.brown, { opacity: 80, lineHeight: 1.4 }),
    ] },
  { id: 'warm-split', name: 'Warm — Split panel', layout: 'fullscreen', animation: 'fade', ...WARM_GROUP,
    layers: [
      warmCanvas([WARM.cream, WARM.sand], 180),
      warmPhoto('photo', 'Panel photo', 'stage', { x: 0, y: 0, w: 860, h: 1080 }),
      { ...warmShape('panel', 'Panel tint', { x: 0, y: 0, w: 860, h: 1080 }, WARM.rust, WARM.amber, 160, 100), blendMode: 'Multiply' },
      warmShape('panel-shade', 'Text shade', { x: 0, y: 0, w: 860, h: 1080 }, WARM.night, WARM.night, 0, 25),
      warmShape('edge', 'Panel edge', { x: 860, y: 0, w: 14, h: 1080 }, WARM.amber, WARM.orange, 180),
      warmText('title', 'Title', 'custom', { x: 100, y: 240, w: 680, h: 600 }, 'Bebas Neue', 140, 400, WARM.sand, { text: 'FIRST TIME WITH US?', lineHeight: 0.95, spacing: 2 }),
      warmText('body', 'Slide words', 'verse', { x: 980, y: 300, w: 840, h: 480 }, 'Montserrat', 46, 600, WARM.brown, { lineHeight: 1.35 }),
      warmText('ref', 'Reference', 'reference', { x: 980, y: 800, w: 840, h: 50 }, 'Montserrat', 28, 700, WARM.rust, { transform: 'uppercase', spacing: 4 }),
    ] },
);

// No longer offered (RETIRED_THEME_IDS): a deck or screen already using it keeps it.
// Numbered, a theme for points pasted from notes, and for scripture: the number, the heading and the words each have a place of
// their own (numbered_slide.js). Four layouts, to mix through one deck (owner, 24 Dec 2026). `noNumber` and `noHeading` say how
// far a layer moves into the room of a part the slide hasn't got; `beside` keeps it that far clear of the number.
const NUMBERED_GROUP = { groupId: 'grp-numbered', groupName: 'Numbered' };
// The slide generator's Ember (sermon_slides.js), its second tone the wall and a lighter step of it where the light falls.
const NUMBERED_EMBER = { dark: '#160A08', middle: '#6B2313', light: '#A5431F', number: '#F4A85F', words: '#FBF1E6' };
const NUMBERED_STONE = { dark: '#0e0b0c', middle: '#473e3b', light: '#7f7065', number: '#b8b29b' };
const NUMBERED_TEAL = { dark: '#005f61', middle: '#72a4a2', light: '#e3e8e2' };
const numberedPicture = (name, src, c) => ({ id: 'picture', type: 'image', name, visible: true, src: `backgrounds/${src}.jpg`, fit: 'cover', opacity: 100, radius: 0, tint: [c.dark, c.middle, c.light], pos: { x: 0, y: 0, w: 1920, h: 1080 } });
function numberedText(id, name, binding, pos, family, size, weight, color, opts = {}) {
  const { spacing = 0, lineHeight = 1.16, transform = 'none', align = 'left', valign = 'top', ...own } = opts;
  return { id, type: 'text', name, visible: true, binding, customText: '', pos, font: { family, size, weight, italic: false, lineHeight, letterSpacing: spacing, transform },
    color, opacity: 100, align, valign, shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE }, ...own };
}
DEFAULT_LOOKS.push(
  { id: 'numbered-olive', name: 'Numbered — Olive', layout: 'fullscreen', animation: 'fade', ...NUMBERED_GROUP,
    layers: [
      numberedPicture('Olive shadows', 'num-olive', NUMBERED_EMBER),
      numberedText('number', 'Number', 'number', { x: 84, y: 250, w: 560, h: 580 }, 'Source Serif 4', 580, 900, NUMBERED_EMBER.number, { spacing: -23, numeral: { style: 'column', stop: true } }),
      numberedText('heading', 'Heading', 'heading', { x: 714, y: 55, w: 1122, h: 121 }, 'Source Serif 4', 104, 800, NUMBERED_EMBER.words, { spacing: -1.6, transform: 'uppercase', align: 'center', noNumber: { dx: -630, dw: 630 } }),
      numberedText('words', 'Words', 'verse', { x: 714, y: 222, w: 1122, h: 774 }, 'Source Serif 4', 210, 600, NUMBERED_EMBER.words, { spacing: -3.15, lineHeight: 1.12, align: 'center', valign: 'middle', fitLines: 5, noNumber: { dx: -630, dw: 630 }, noHeading: { dy: -138, dh: 138 } }),
    ] },
  { id: 'numbered-tall', name: 'Numbered — Tall', layout: 'fullscreen', animation: 'fade', ...NUMBERED_GROUP,
    layers: [
      numberedPicture('Ribbed glass', 'num-ribs', NUMBERED_STONE),
      numberedText('number', 'Number', 'number', { x: 1120, y: 0, w: 800, h: 1080 }, 'Fraunces Chunky', 900, 900, NUMBERED_STONE.number, { colorFill: 'gradient', color2: '#8a8370', angle: 126, numeral: { style: 'stacked' } }),
      numberedText('heading', 'Heading', 'heading', { x: 96, y: 75, w: 1728, h: 97 }, 'Bricolage Grotesque', 84, 600, '#ffffff', { spacing: -1.3, beside: 64 }),
      numberedText('words', 'Words', 'verse', { x: 96, y: 247, w: 1728, h: 737 }, 'Bricolage Grotesque', 210, 600, '#ffffff', { spacing: 2.1, lineHeight: 1.13, valign: 'middle', fitLines: 6, beside: 64, noHeading: { dy: -151, dh: 151 } }),
    ] },
  { id: 'numbered-cut', name: 'Numbered — Cut out', layout: 'fullscreen', animation: 'fade', ...NUMBERED_GROUP,
    layers: [
      numberedPicture('Dark wall', 'num-wall', NUMBERED_STONE),
      numberedText('number', 'Number', 'number', { x: 1010, y: 0, w: 910, h: 1080 }, 'Big Shoulders', 900, 900, NUMBERED_STONE.number, { numeral: { style: 'cut', shadow: 75, texture: true } }),
      numberedText('heading', 'Heading', 'heading', { x: 96, y: 73, w: 1728, h: 97 }, 'Barlow Semi Condensed', 84, 600, '#ffffff', { spacing: -1.3, beside: 60 }),
      numberedText('words', 'Words', 'verse', { x: 96, y: 225, w: 1728, h: 759 }, 'Barlow Semi Condensed', 210, 600, '#ffffff', { spacing: -2.1, lineHeight: 1.12, valign: 'bottom', fitLines: 6, beside: 60, noHeading: { dy: -129, dh: 129 } }),
    ] },
  { id: 'numbered-card', name: 'Numbered — Card', layout: 'fullscreen', animation: 'fade', ...NUMBERED_GROUP,
    layers: [
      numberedPicture('Palm shadows', 'num-palm', NUMBERED_TEAL),
      numberedText('number', 'Number', 'number', { x: 64, y: 230, w: 488, h: 620 }, 'Archivo Extra Condensed', 620, 900, '#040404', { spacing: 7, numeral: { style: 'column' } }),
      { id: 'card', type: 'background', name: 'Card', visible: true, fill: 'gradient', color: '#005f61', color2: '#040404', opacity: 100, angle: 180, radius: 56, gradientStops: [{ pos: 0, color: '#005f61' }, { pos: 88, color: '#040404' }],
        drop: { enabled: true, color: '#00141a', opacity: 45, x: 0, y: 36, blur: 80 }, pos: { x: 616, y: 64, w: 1240, h: 952 }, noNumber: { dx: -552, dw: 552 } },
      numberedText('heading', 'Heading', 'heading', { x: 696, y: 117, w: 1080, h: 123 }, 'Lexend', 106, 400, '#ffffff', { spacing: -1.6, noNumber: { dx: -552, dw: 552 } }),
      { id: 'line', type: 'background', name: 'Line', visible: true, showWith: 'heading', fill: 'solid', color: '#8fc2c0', color2: '#8fc2c0', opacity: 100, angle: 0, radius: 0, pos: { x: 696, y: 288, w: 1080, h: 4 }, noNumber: { dx: -552, dw: 552 } },
      numberedText('words', 'Words', 'verse', { x: 696, y: 342, w: 1080, h: 594 }, 'Plus Jakarta Sans', 193, 800, '#ffffff', { spacing: -3.9, fitLines: 5, noNumber: { dx: -552, dw: 552 }, noHeading: { dy: -198, dh: 198 } }),
    ] },
);

// Burst (owner, 2026-10-29: a conference title slide as reference): a pale panel holding the
// verse and reference laid out as in Full — Background, and a right panel of accent rays on a
// deep tone — one sunburst cut into three rings, each ring turned a little, so the rays step.
// A theme set in three colours (blue, Kairo's brand red, green); each rays picture is
// src/backgrounds/burst-<name>.svg, a layer of its own you can swap or resize in Theme Studio.
const BURST_INK = '#0b0b0f';
const BURST_SETS = [
  { key: 'blue',  name: 'Blue',  paper: '#D9DFEB', accent: '#5E4CF2', deep: '#241B4A' },
  { key: 'brand', name: 'Brand', paper: '#E8E3E1', accent: '#F5301A', deep: '#2A0B07' },
  { key: 'green', name: 'Green', paper: '#DDE8E1', accent: '#1FA35A', deep: '#0B2A1A' },
];
function burstTheme(c) {
  return { id: `burst-${c.key}`, name: `Burst — ${c.name}`, layout: 'fullscreen', animation: 'fade',
    groupId: 'grp-burst', groupName: 'Burst',
    layers: [
      { id: 'bg', type: 'background', name: 'Canvas', visible: true, fill: 'solid', color: c.paper, color2: c.paper, opacity: 100, angle: 0 },
      { id: 'burst-bg', type: 'background', name: 'Burst base', visible: true, fill: 'solid', color: c.deep, color2: c.deep,
        opacity: 100, angle: 0, radius: 0, pos: { x: 1320, y: 0, w: 600, h: 1080 } },
      { id: 'burst', type: 'background', name: 'Burst rays', visible: true, fill: 'image', src: `backgrounds/burst-${c.key}.svg`,
        color: '#00000000', color2: c.deep, opacity: 100, angle: 0, radius: 0, pos: { x: 1320, y: 0, w: 600, h: 1080 } },
      // Full — Background's verse and reference, fitted to the pale panel (0-1320).
      { id: 'verse', type: 'text', name: 'Verse', visible: true, binding: 'verse', customText: '',
        pos: { x: 150, y: 190, w: 1020, h: 610 },
        font: { family: 'Manrope', size: 64, weight: 500, italic: false, lineHeight: 1.35, letterSpacing: 0, transform: 'none' },
        color: BURST_INK, opacity: 100, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
      { id: 'ref', type: 'text', name: 'Reference', visible: true, binding: 'reference', customText: '',
        pos: { x: 150, y: 820, w: 1020, h: 0 },
        font: { family: 'Manrope', size: 28, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 4, transform: 'uppercase' },
        color: c.accent, opacity: 100, align: 'center',
        shadow: { ...TXT_SHADOW_NONE }, outline: { ...NO_OUTLINE } },
    ] };
}
DEFAULT_LOOKS.push(...BURST_SETS.map(burstTheme));
// The theme an output uses until one is picked for it (owner, 2026-12-04: the orange Burst).
const DEFAULT_THEME_ID = 'burst-brand';
function defaultLook() { return looks.find(l => l.id === DEFAULT_THEME_ID) || looks[0]; }

// Everything a Monitor theme can show, in one list. The "Shows" menu, the Components panel and the preview words all read it,
// so a new kind of content is one entry here (and the words for it on the display page). `base` ones are in every theme's
// menu already; the rest are Monitor-only. `name` is the layer it makes; `sample` the preview words; size, w and h its start.
const MONITOR_COMPONENTS = [
  { group: 'On screen', binding: 'verse', base: true, name: 'On screen now', label: 'The words on screen', size: 72, w: 1766, h: 520 },
  { group: 'On screen', binding: 'reference', base: true, name: 'Reference', label: 'The reference', size: 36, w: 900, h: 50, weight: 700, spacing: 3, transform: 'uppercase', color: '#d0e6f7' },
  { group: 'On screen', binding: 'mon-group', name: 'Group', label: 'The group on screen (the song or section)', sample: 'Amazing Grace', size: 54, w: 620, h: 100 },
  { group: 'Next', binding: 'mon-next', name: 'Next', label: 'The next slide', sample: 'And the next slide waits here', size: 48, w: 1180, h: 300, color: '#d0e6f7' },
  { group: 'Next', binding: 'mon-next-ref', name: 'Next (reference)', label: 'The next slide’s reference', sample: 'Next · Verse 2', size: 26, w: 900, h: 40, weight: 700, spacing: 3, transform: 'uppercase', color: '#d0e6f7' },
  { group: 'Next', binding: 'mon-next-group', name: 'Next group', label: 'The next slide’s group', sample: 'Offering', prefix: 'Next: ', size: 38, w: 620, h: 80, color: '#e6e7e8' },
  { group: 'Time', binding: 'mon-clock', name: 'Time', label: 'The time of day', sample: '10:42', size: 96, w: 620, h: 140, weight: 700, align: 'center' },
  { group: 'Time', binding: 'timer', base: true, name: 'Countdown', label: 'The countdown', size: 96, w: 620, h: 120, weight: 700, align: 'center' },
  { group: 'Time', binding: 'mon-timer-label', name: 'Countdown name', label: 'The countdown’s name', sample: 'Sermon', size: 38, w: 620, h: 50, align: 'center', transform: 'uppercase', spacing: 1, color: '#b8bcc0' },
  { group: 'Booth', binding: 'mon-message', name: 'Message', label: 'The message from the booth', sample: 'Five minutes left', size: 54, w: 1766, h: 120, weight: 700, align: 'center', color: '#d0e6f7' },
  // The order of service (the Timer tab's plan): what is running, its countdown, what is next.
  { group: 'Order of service', binding: 'svc-now-label', name: 'NOW label', label: 'Order of service: NOW or NEXT UP', sample: 'NOW', size: 36, w: 400, h: 50, weight: 800, spacing: 3 },
  { group: 'Order of service', binding: 'svc-now', name: 'Part running', label: 'Order of service: the part running', sample: 'Welcome and worship', size: 96, w: 1766, h: 130, weight: 800 },
  { group: 'Order of service', binding: 'svc-now-sub', name: 'Part line', label: 'Order of service: its line (left · ends 7:35 PM)', sample: 'left · ends 7:35 PM', size: 36, w: 1766, h: 50, color: '#b8bcc0' },
  { group: 'Order of service', binding: 'svc-time', name: 'Part countdown', label: 'Order of service: its countdown', sample: '12:34', size: 160, w: 900, h: 200, weight: 800 },
  { group: 'Order of service', binding: 'svc-next-label', name: 'NEXT label', label: 'Order of service: NEXT and its time', sample: 'NEXT · 7:35 PM · 20 min', size: 34, w: 1000, h: 45, weight: 800, spacing: 2, color: '#b8bcc0' },
  { group: 'Order of service', binding: 'svc-next', name: 'Next part', label: 'Order of service: the next part', sample: 'The message', size: 72, w: 1766, h: 100, weight: 700 },
  { group: 'Order of service', binding: 'svc-next-in', name: 'Next starts in', label: 'Order of service: when the next one starts', sample: 'in 12:34', size: 48, w: 600, h: 70, color: '#b8bcc0' },
  { group: 'Order of service', binding: 'svc-later', name: 'Then', label: 'Order of service: the ones after', sample: 'Then: Offering · Closing song', size: 36, w: 1766, h: 50, color: '#b8bcc0' },
];
// Sample words for the Monitor-only bindings, in Theme Studio and thumbnails.
const MONITOR_SAMPLES = Object.fromEntries(MONITOR_COMPONENTS.filter(c => c.sample).map(c => [c.binding, c.sample]));
window.KAIRO_MONITOR_SAMPLES = MONITOR_SAMPLES;

function deepClone(o) { return JSON.parse(JSON.stringify(o)); }

// Built-in themes no longer offered (owner, 19 Dec 2026; Numbered, 1 Jan 2027). They stay in Kairo so a deck or screen already using one keeps
// its look; the theme lists leave them out (theme_studio_state.js, buildThemeTree in service_look_paint.js). One a church
// renamed, restyled or gave its own picture is theirs, and stays listed.
const RETIRED_THEME_IDS = new Set(['dox-harbour', 'dox-ridge', 'dox-chapel', 'dox-clear', 'warm-title-dark', 'warm-title-light', 'warm-split',
  'numbered-olive', 'numbered-tall', 'numbered-cut', 'numbered-card']);
function isRetiredTheme(look) {
  if (!RETIRED_THEME_IDS.has(look.id)) return false;
  const shipped = DEFAULT_LOOKS.find(d => d.id === look.id);
  const words = (l) => JSON.stringify((l.layers || []).filter(ly => ly.type === 'text'));
  const ownPicture = (look.layers || []).some(ly => ly.src && !String(ly.src).startsWith('backgrounds/'));
  return look.name === shipped.name && words(look) === words(shipped) && !ownPicture;
}
window.isRetiredTheme = isRetiredTheme;

// The blue gradient theme as it shipped before 23 Dec 2026: same name, colours and text style, nothing added.
function isOldBlueGradient(look) {
  if (look.id !== 'full-gradient' || look.name !== 'Full — Gradient') return false;
  const layers = (look.layers || []).filter(ly => ly.id !== 'canvas');
  const [bg, verse, ref] = ['bg', 'verse', 'ref'].map(id => layers.find(ly => ly.id === id));
  const plain = (ly, size, weight) => ly?.color === '#ffffff' && ly.align === 'center' && ly.pos?.x === 210 && ly.pos?.w === 1500
    && ly.font?.family === 'Manrope' && ly.font.size === size && ly.font.weight === weight;
  return layers.length === 3 && bg?.fill === 'gradient' && bg.color === '#0b97df' && bg.color2 === '#5a34ec' && !bg.src
    && plain(verse, 64, 500) && plain(ref, 28, 700);
}

// Once: a saved copy of it still as it shipped takes the new design, Full — Blue. A restyled one stays the church's own.
function redrawBlueGradient(stored) {
  const KEY = 'kairo-migrated-blue-edges';
  if (localStorage.getItem(KEY)) return stored;
  localStorage.setItem(KEY, '1');
  const at = stored.findIndex(isOldBlueGradient);
  if (at < 0) return stored;
  stored[at] = deepClone(DEFAULT_LOOKS.find(d => d.id === 'full-gradient'));
  localStorage.setItem(LOOKS_KEY, JSON.stringify(stored));
  return stored;
}

// Load saved looks from localStorage and back-fill any NEW default-look IDs
// the user doesn't have yet (so adding new built-in lower-third designs in
// future releases shows up for existing users without nuking their custom themes).
// Ids of the retired v2 built-ins. v3 replaced the sprawling preset list with
// the canonical set above; on first v3 load we drop these stock themes but keep
// anything the operator actually made or imported.
const LEGACY_BUILTIN_IDS = new Set([
  'default', 'lower-third', 'lower-third-broadcast', 'lower-third-ribbon',
  'lower-third-bold', 'lower-third-whisper', 'lower-third-brand',
  'card-bottom-left', 'corner-pop', 'side-rail-rail', 'no-bg',
  'split-left', 'split-right',
]);

let looks = (function loadLooks() {
  // A damaged value is kept aside (not lost) and Kairo starts from the built-in themes.
  let stored = null;
  const storedText = localStorage.getItem(LOOKS_KEY);
  try { stored = JSON.parse(storedText || 'null'); } catch (err) {
    try { localStorage.setItem(`${LOOKS_KEY}-damaged-${Date.now()}`, storedText); } catch {}
    setTimeout(() => window.kairoProblem?.('Your themes couldn’t be read, so a copy was kept and the built-in themes are in use.', 'themes-damaged'), 0);
  }
  if (Array.isArray(stored) && stored.length) {
    // The Bokeh lyrics theme was removed from Kairo (owner, 19 Nov 2026), and the Scroll look a test build had became
    // Slide in: a saved copy of either goes too. So does the old Studio Clock timer (owner, 6 Dec 2026)
    // and the built-in Announcements themes (owner, 7 Dec 2026).
    stored = stored.filter(l => l && l.id !== 'lyrics-bokeh' && l.id !== 'lyrics-scroll' && l.id !== 'timer-studio-clock' && !String(l.id).startsWith('ann-'));
    // Renamed BEFORE knownIds/missing below are computed from stored's ids —
    // otherwise the new id ('lyrics-bold-caption') still reads as entirely
    // missing at that point and the back-fill appends a second, fresh copy
    // alongside this renamed one instead of this being an in-place rename.
    stored.forEach(l => {
      // The Golden Bokeh picture was removed from Kairo (owner, 19 Nov 2026): a layer still pointing at it would show nothing.
      if (Array.isArray(l.layers)) l.layers = l.layers.filter(ly => !String((ly && ly.src) || '').includes('backgrounds/golden-bokeh'));
      if (l.id === 'lyrics-collage') { l.id = 'lyrics-bold-caption'; l.name = 'Lyrics — Bold Caption'; }
      if (l.groupId === 'grp-monitor') l.groupName = 'Monitor';   // named like its neighbours: Bible, Lyrics, Slides, Timer
      // The Doxology section is gone: its themes are slide themes, under the name they are for.
      if (l.groupId === 'grp-doxology') {
        l.groupId = 'grp-slides'; l.groupName = 'Slides';
        if (String(l.name).startsWith('Doxology — ')) l.name = l.name.replace('Doxology', 'Call and response');
      }
      // The keying splits say what they are for (2026-10-18); a name the user changed stays.
      if (l.id === 'split-left' && l.name === 'Split — Left') l.name = 'Split — Left, for keying';
      if (l.id === 'split-right' && l.name === 'Split — Right') l.name = 'Split — Right, for keying';
      // The Lower third's band shows only with words (saved by a build before that existed).
      if (l.id === 'screen-lower-third') (l.layers || []).forEach(ly => { if (ly.id === 'band' && !ly.showWith) ly.showWith = 'words'; });
    });
    // The timer themes were redrawn without backgrounds (6 Dec 2026). Once, a saved built-in timer whose layers are
    // still the ones it shipped with (none added or taken out) takes the new design; one the operator rebuilt keeps theirs.
    const TIMER_REDRAW_KEY = 'kairo-migrated-timers-no-background';
    if (!localStorage.getItem(TIMER_REDRAW_KEY)) {
      localStorage.setItem(TIMER_REDRAW_KEY, '1');
      const SHIPPED = { 'timer-big': 'bg timer', 'timer-stacked-min-sec': 'bg minute sep second', 'timer-ring': 'bg light ring timer', 'timer-rays': 'bg rays sparkles label timer bar' };
      let redrawn = false;
      stored = stored.map(l => {
        const ids = (l.layers || []).map(ly => ly.id).filter(id => id !== 'canvas').join(' ');
        const fresh = SHIPPED[l.id] === ids && DEFAULT_LOOKS.find(d => d.id === l.id);
        if (fresh) redrawn = true;
        return fresh ? deepClone(fresh) : l;
      });
      if (redrawn) localStorage.setItem(LOOKS_KEY, JSON.stringify(stored));
    }
    const knownIds = new Set(redrawBlueGradient(stored).map(l => l.id));
    const missing  = DEFAULT_LOOKS.filter(d => !knownIds.has(d.id));
    // Built-in themes saved before category grouping (Lyrics/Bible/Slides)
    // was introduced won't carry a groupId/groupName of their own — the
    // back-fill above only adds ids that are entirely missing, so an
    // existing stored copy of e.g. 'lyrics-block' needs those two fields
    // retrofitted from its current DEFAULT_LOOKS entry. Idempotent: once set,
    // this is a no-op on every later load.
    const defaultsById = new Map(DEFAULT_LOOKS.map(d => [d.id, d]));
    const SONGTITLE_MIGRATION_KEY = 'kairo-migrated-songtitle-default-off';
    const runSongTitleMigration = !localStorage.getItem(SONGTITLE_MIGRATION_KEY);
    if (runSongTitleMigration) localStorage.setItem(SONGTITLE_MIGRATION_KEY, '1');
    // split-left/split-right/multi-language's verse+reference used to default
    // to left-aligned (matching their filled half being a narrower column) —
    // now centered under each other, matching full-bg/full-alpha's own
    // convention, so the reference reads as centered under the verse across
    // most Bible themes rather than only the fullscreen ones. Gated (like
    // the Song Title migration above) so a later deliberate operator choice
    // to go back to left-aligned isn't fought forever — but ALSO force-
    // persisted immediately (unlike that migration, which only actually
    // writes back the next time something else happens to call saveLooks()
    // — a real gap: an install that never edits an unrelated theme keeps the
    // old value in storage forever even though the gate key is already set,
    // so the in-memory fix silently never re-applies on the next launch).
    const ALIGN_MIGRATION_KEY = 'kairo-migrated-bible-center-align';
    const runAlignMigration = !localStorage.getItem(ALIGN_MIGRATION_KEY);
    if (runAlignMigration) localStorage.setItem(ALIGN_MIGRATION_KEY, '1');
    let alignMigrated = false;
    // Full — Background/Transparent and Lyrics — Block's verse text box grew
    // (440->700, 380->600) — owner: "the text area should use a sizable
    // height by default so that text don't cut off due to the constraint."
    // Same idiom as the align migration above: gated so it runs exactly
    // once, and only touches a stored theme whose verse box is STILL
    // sitting at the exact old shipped default — an operator who already
    // deliberately resized it keeps their own choice untouched.
    // References now sit just under their verse, bolder, with the verse box
    // centred on the screen; Lower Third's text is centred (2026-10-12). Only a
    // stored built-in still at its shipped layout changes — gated and
    // force-persisted like the migrations above.
    // A reference keeps the place its theme gives it (owner, 25 Nov 2026: "needs to hug the position and not move"):
    // "Follows the verse" is the operator's choice in Theme Studio, never on by itself. Stored themes have it switched off
    // once; a full-screen built-in still at its shipped boxes gets the verse box that now ends above its reference.
    const KEEP_PLACE_KEY = 'kairo-migrated-reference-keeps-place';
    const runKeepPlace = !localStorage.getItem(KEEP_PLACE_KEY);
    if (runKeepPlace) localStorage.setItem(KEEP_PLACE_KEY, '1');
    let keepPlaceMigrated = false;
    const FOLLOW_MIGRATION_KEY = 'kairo-migrated-reference-follows-verse';
    const runFollowMigration = !localStorage.getItem(FOLLOW_MIGRATION_KEY);
    if (runFollowMigration) localStorage.setItem(FOLLOW_MIGRATION_KEY, '1');
    let followMigrated = false;
    const TEXTHEIGHT_MIGRATION_KEY = 'kairo-migrated-fullscreen-text-height';
    const runTextHeightMigration = !localStorage.getItem(TEXTHEIGHT_MIGRATION_KEY);
    if (runTextHeightMigration) localStorage.setItem(TEXTHEIGHT_MIGRATION_KEY, '1');
    let textHeightMigrated = false;
    // Built-in themes that shipped on a flat default gradient now ship on a
    // bundled background picture (src/backgrounds). A stored copy whose
    // fills are all STILL exactly the old shipped ones takes the new
    // defaults; a theme the operator recoloured keeps its own. Gated and
    // force-persisted, same as the align migration above.
    const NEXTYELLOW_MIGRATION_KEY = 'kairo-migrated-monitor-next-yellow';
    const runNextYellowMigration = !localStorage.getItem(NEXTYELLOW_MIGRATION_KEY);
    if (runNextYellowMigration) localStorage.setItem(NEXTYELLOW_MIGRATION_KEY, '1');
    let nextYellowMigrated = false;
    const BACKGROUND_MIGRATION_KEY = 'kairo-migrated-builtin-backgrounds';
    const runBackgroundMigration = !localStorage.getItem(BACKGROUND_MIGRATION_KEY);
    if (runBackgroundMigration) localStorage.setItem(BACKGROUND_MIGRATION_KEY, '1');
    let backgroundMigrated = false;
    const OLD_GRADIENT = { fill: 'gradient', color: '#0b0b0f', color2: '#1c1c30', angle: 160, opacity: 100 };
    const OLD_FILLS = {
      'full-bg': { bg: OLD_GRADIENT }, 'scroll-fill': { bg: OLD_GRADIENT },
      'split-left': { panel: OLD_GRADIENT }, 'split-right': { panel: OLD_GRADIENT },
      'multi-language': { bg: OLD_GRADIENT, 'panel-left': OLD_GRADIENT,
        'panel-right': { ...OLD_GRADIENT, color: '#020203', color2: '#0a0a12' } },
    };
    stored.forEach(l => {
      const def = defaultsById.get(l.id);
      const oldFills = runBackgroundMigration && def && OLD_FILLS[l.id];
      if (oldFills) {
        const pairs = Object.keys(oldFills).map(id => [
          (l.layers || []).find(ly => ly.id === id && ly.type === 'background'),
          def.layers.find(ly => ly.id === id && ly.type === 'background'),
          oldFills[id],
        ]);
        const untouched = pairs.every(([ly, shipped, was]) => ly && shipped && Object.keys(was).every(k => ly[k] === was[k]));
        if (untouched) {
          pairs.forEach(([ly, shipped]) => {
            ['fill', 'src', 'color', 'color2', 'angle', 'opacity'].forEach(k => {
              if (shipped[k] === undefined) delete ly[k]; else ly[k] = shipped[k];
            });
          });
          backgroundMigrated = true;
        }
      }
      if (def && def.groupId && !l.groupId) { l.groupId = def.groupId; l.groupName = def.groupName; }
      // The first Screens had their own verse text; they now use a content zone, so slides and
      // verses keep their own theme. Saved copies still on the old layers take the new ones.
      if (def && def.groupId === 'grp-screen' && (l.layers || []).some(ly => ly.id === 'panel') && !(l.layers || []).some(ly => ly.type === 'contentzone')) {
        l.layers = deepClone(def.layers);
        backgroundMigrated = true;
      }
      // The first Screens shipped on bright Blue Hour; their backdrop is now a darker navy.
      if (def && def.groupId === 'grp-screen') {
        const cv = (l.layers || []).find(ly => ly.id === 'bg' && ly.type === 'background' && !ly.pos);
        if (cv && cv.gradientStops && cv.gradientStops[0]?.color === '#0b97df') {
          Object.assign(cv, deepClone(def.layers.find(ly => ly.id === 'bg')));
          backgroundMigrated = true;
        }
      }
      // Word/Activate/Karaoke/Typewriter/Impact/Bold Caption/Bounce/Highlight Box/
      // Shimmer used to be crammed into the same `animation` field as the
      // real Fade/Slide/Cut transitions — every install saved before that
      // was split into its own `textAnimation` field still has one of those
      // values sitting in `animation`. Migrate in place: move it to
      // textAnimation, carry the old animationSpeed over as
      // textAnimationSpeed (that field WAS controlling the text reveal's
      // pace for these themes), and reset animation to 'cut' — the
      // no-redundant-container-fade pairing every Lyrics — * preset above
      // already uses. Only touches looks that still have the OLD shape; an
      // operator who's since picked a real transition keeps that choice.
      if (window.KairoWordSplit?.isPerElementMotion(l.animation)) {
        l.textAnimation = l.animation;
        l.textAnimationSpeed = l.animationSpeed ?? 1;
        l.animation = 'cut';
        l.animationSpeed = 1;
      }
      // Renamed from 'collage' once the actual chaotic-rotation design was
      // reworked into the bold-caption style it is now — an install saved
      // under the old name during that redesign still needs to resolve.
      if (l.textAnimation === 'collage') l.textAnimation = 'bold-caption';
      // The built-in Lyrics presets' "Song Title" layer used to default on,
      // so it could paint alone (just the song title, no lyric line) on an
      // otherwise-empty canvas — e.g. before any stanza is sent. Now off by
      // default in DEFAULT_LOOKS; an install saved before that still has its
      // own copy of the layer with the old visible:true baked in, so this
      // in-place flip is needed too. Gated on SONGTITLE_MIGRATION_KEY below
      // (checked once, outside this per-look loop) so it runs exactly once —
      // without that gate this would re-run on every load and stomp an
      // operator's own later choice to turn the layer back on.
      if (runSongTitleMigration && def?.groupId === 'grp-lyrics') {
        const ref = (l.layers || []).find(ly => ly.id === 'ref' && ly.binding === 'reference');
        if (ref) ref.visible = false;
      }
      if (runAlignMigration && (l.id === 'split-left' || l.id === 'split-right' || l.id === 'multi-language')) {
        (l.layers || []).forEach(ly => {
          if (ly.type === 'text' && (ly.binding === 'verse' || ly.binding === 'verse_translated' || ly.binding === 'reference') && ly.align === 'left') {
            ly.align = 'center';
            alignMigrated = true;
          }
        });
      }
      if (runTextHeightMigration && (l.id === 'full-bg' || l.id === 'full-alpha')) {
        const verse = (l.layers || []).find(ly => ly.id === 'verse');
        const ref   = (l.layers || []).find(ly => ly.id === 'ref');
        if (verse?.pos?.h === 440) { verse.pos.h = 700; textHeightMigrated = true; }
        if (ref?.pos?.y === 560)   { ref.pos.y = 820;   textHeightMigrated = true; }
      }
      if (runKeepPlace) {
        for (const ly of l.layers || []) {
          if (!ly.follows) continue;
          const lead = (l.layers || []).find(x => x.id === ly.follows);
          delete ly.follows;
          // The full-screen layout as shipped: its verse box reached past the reference's place (the reference used to
          // be moved under the words); now it ends above it.
          if (lead?.pos && ly.pos && lead.pos.y === 190 && lead.pos.h === 700 && ly.pos.y === 820) lead.pos.h = 610;
          keepPlaceMigrated = true;
        }
      }
      if (runFollowMigration && def) {
        const byId = id => (l.layers || []).find(ly => ly.id === id);
        const pairs = { verse: 'ref', 'verse-translated': 'ref-translated' };
        for (const [vId, rId] of Object.entries(pairs)) {
          const verse = byId(vId), ref = byId(rId);
          const shippedV = def.layers.find(ly => ly.id === vId), shippedR = def.layers.find(ly => ly.id === rId);
          if (!verse?.pos || !ref?.pos || !shippedV?.pos || !shippedR?.follows || ref.follows) continue;
          const wasFull  = verse.pos.y === 80 && verse.pos.h === 700 && ref.pos.y === 820;
          const wasSplit = verse.pos.y === 300 && verse.pos.h === 430 && ref.pos.y === 762;
          if (wasFull || wasSplit) {
            verse.pos.y = shippedV.pos.y;
            ref.follows = shippedR.follows;
            // Bolder, for contrast (2026-10-12) — unless already restyled heavier.
            if (ref.font && shippedR.font && (ref.font.weight ?? 0) < shippedR.font.weight) ref.font.weight = shippedR.font.weight;
            if ((ref.opacity ?? 100) < shippedR.opacity) ref.opacity = shippedR.opacity;
            followMigrated = true;
          }
        }
        if (l.id === 'lower-third') {
          (l.layers || []).forEach(ly => {
            if (ly.type === 'text' && (ly.binding === 'verse' || ly.binding === 'reference') && ly.align === 'left') { ly.align = 'center'; followMigrated = true; }
          });
        }
      }
      // The Monitor layouts' next line turns yellow: only where it is still the shipped white.
      if (runNextYellowMigration && (l.id === 'monitor-boxed' || l.id === 'monitor-classic')) {
        (l.layers || []).forEach(ly => {
          if ((ly.id === 'next' || ly.id === 'next-ref') && (ly.color || '').toLowerCase() === '#ffffff') {
            ly.color = MONITOR_NEXT_YELLOW; ly.opacity = 100; nextYellowMigrated = true;
          }
        });
      }
      if (runTextHeightMigration && l.id === 'lyrics-block') {
        const verse = (l.layers || []).find(ly => ly.id === 'verse');
        if (verse?.pos?.h === 380 && verse?.pos?.y === 360) {
          verse.pos.y = 250; verse.pos.h = 600; textHeightMigrated = true;
        }
      }
    });
    const result = missing.length ? [...stored, ...missing] : stored;
    // Persist the cycle-sample and align fixes directly (can't call
    // saveLooks() here — it reads the module-level `looks` binding, which
    // doesn't exist yet: this whole function is still IN THE MIDDLE of
    // computing the value that assignment is waiting on). Every other
    // migration above already gets written back out the ordinary way, the
    // next time anything calls saveLooks() for an unrelated reason — these
    // are the two migrations that need to survive even if nothing else ever
    // does (the align one is gated, so without a forced write here it would
    // silently never actually persist on an install that never happens to
    // save an unrelated theme edit — the gate key alone doesn't get you that).
    if (alignMigrated || textHeightMigrated || backgroundMigrated || followMigrated || nextYellowMigrated || keepPlaceMigrated) {
      try { localStorage.setItem(LOOKS_KEY, JSON.stringify(result)); } catch {}   // full: the next save writes it (saveLooks says when it can't)
    }
    return result;
  }
  // First run on v3 — carry over the operator's own themes from v2, if any.
  // Also mark the Song Title AND align migrations as already applied:
  // DEFAULT_LOOKS already ships with both fixes baked in, so a genuinely
  // fresh install has nothing to retroactively flip — without this, the
  // FIRST save an operator makes (e.g. deliberately choosing left-align)
  // would look like a pre-migration install on the next launch and get
  // silently reverted by the migration above.
  localStorage.setItem('kairo-migrated-songtitle-default-off', '1');
  localStorage.setItem('kairo-migrated-bible-center-align', '1');
  localStorage.setItem('kairo-migrated-fullscreen-text-height', '1');
  localStorage.setItem('kairo-migrated-builtin-backgrounds', '1');
  localStorage.setItem('kairo-migrated-reference-follows-verse', '1');
  localStorage.setItem('kairo-migrated-monitor-next-yellow', '1');
  let legacy = null;
  try { legacy = JSON.parse(localStorage.getItem('kairo-looks-v2') || 'null'); } catch { /* unreadable: start from the built-in looks */ }
  const custom = Array.isArray(legacy) ? legacy.filter(l => l && !LEGACY_BUILTIN_IDS.has(l.id)) : [];
  return [...DEFAULT_LOOKS, ...custom];
})();
