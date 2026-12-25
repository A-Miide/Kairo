// KAIRO — the helper's fine edits: what "make the verse text a bit bigger" or "gradient, navy to purple" asks for, and the change
// it makes to a design's layers. No model and no DOM: a fixed list of what can be changed, each with the words people use for it.
// helper_edit.js finds the design, shows it and saves it.
(function (root) {
  'use strict';

  // Colours by name. The first of each is what the bare word means; `dark` and `light` shades come from shade().
  const NAMED = {
    white: '#ffffff', black: '#000000', grey: '#8a8d93', gray: '#8a8d93', silver: '#c4c8ce', charcoal: '#26282c', cream: '#f6eedc', beige: '#e6d9c0', brown: '#6b4226',
    red: '#d3222a', crimson: '#a5142a', burgundy: '#5e1224', maroon: '#6a1520', orange: '#f0641e', amber: '#f59e1b', gold: '#d9a520', golden: '#d9a520', yellow: '#f7cf1d',
    green: '#1f8f4e', emerald: '#0c8a5f', lime: '#8fd11f', olive: '#6b7029', teal: '#127c80', turquoise: '#1fb8b0', mint: '#9ee6c5', cyan: '#18b6dc',
    blue: '#1f56d8', navy: '#0f1f4d', royal: '#2742c7', sky: '#5cb4f2', indigo: '#3b2fa8', purple: '#6a2bc2', violet: '#7a3be0', lavender: '#b9a5ee', lilac: '#c6a4e0',
    pink: '#e8509a', magenta: '#d11f8f', rose: '#d9486e', peach: '#fbb48a', coral: '#f26a5a',
  };
  const DARK = /^(?:dark|deep|darker|deeper)$/, LIGHT = /^(?:light|pale|soft|lighter|bright)$/;
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const hexOf = (c) => `#${c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;
  const mix = (a, b, k) => hexOf(rgb(a).map((v, i) => v + (rgb(b)[i] - v) * k));
  // by < 0 towards black, > 0 towards white.
  const shade = (hex, by) => mix(hex, by < 0 ? '#000000' : '#ffffff', Math.abs(by));
  const lum = (hex) => { const [r, g, b] = rgb(hex).map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

  // The colours a request names, in its order: names, "dark green", hex codes.
  function colours(text) {
    const out = [], words = String(text || '').toLowerCase().replace(/[’\x27]/g, '').match(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b|[a-z]+/g) || [];
    words.forEach((w, i) => {
      if (w[0] === '#') { out.push(w.length === 4 ? `#${[...w.slice(1)].map((c) => c + c).join('')}` : w); return; }
      if (!Object.hasOwn(NAMED, w) || (w === 'sky' && words[i + 1] === 'blue') || (w === 'royal' && words[i + 1] === 'blue')) return;
      const before = words[i - 1] || '', hex = w === 'blue' && NAMED[before] ? NAMED[before] : NAMED[w];
      out.push(DARK.test(before) ? shade(hex, -0.5) : LIGHT.test(before) ? shade(hex, 0.4) : hex);
    });
    return out;
  }

  const TOWARDS = [[/\b(?:left to right|sideways|horizontal(?:ly)?|across)\b/, 90], [/\bright to left\b/, 270], [/\b(?:top to bottom|vertical(?:ly)?|downwards?)\b/, 180], [/\b(?:bottom to top|upwards?)\b/, 0], [/\b(?:diagonal(?:ly)?|corner to corner)\b/, 135]];
  const NOT = /\b(?:no|not|without|remove|delete|take (?:off|away)|turn off|un)\b/;
  const PARTS = [['reference', /\breferences?\b/], ['translation', /\b(?:translation|translated|second language)\b/], ['all', /\b(?:all (?:the |of the )?(?:text|words)|everything)\b/]];
  const PLACES = [['song', /\b(?:songs?|lyrics?|hymns?|worship)\b/], ['slides', /\b(?:slides?|decks?|presentation|titles?|headings?|headlines?|points?)\b/], ['bible', /\b(?:bible|verses?|scriptures?|passages?)\b/]];
  // Not about a design: moods, timers, the playlist, the stream and the rest have their own jobs and buttons.
  const ELSEWHERE = /\b(?:moods?|sermon|notes|playlists?|timers?|countdown|clock|streams?|streaming|lights?ing|lighting|lights|volume|microphone|audio|sound|camera|library|alert)\b/;

  const GOES_ON = /^(?:\d+(?:\.\d+)?(?:%|px|pt)?|percent|pixels|points|a|an|the|and|please|now|even|still|just|bit|little|slightly|touch|tad|much|lot|way|far|more|less|make|set|change|put|it|them|to|at|by|is|size|sized|big|bigger|large|larger|small|smaller|tiny|huge|increase|reduce|decrease|enlarge|shrink|grow|double|twice|half|halve|too|no|actually|instead|try|again|that|as)$/;
  // How far "bigger" goes: an exact number, a percentage, or how the person put it.
  function amount(t, up) {
    const pc = /(\d+(?:\.\d+)?)\s*(?:%|percent)/.exec(t);
    if (pc) return up ? 1 + pc[1] / 100 : Math.max(0.1, 1 - pc[1] / 100);
    if (/\b(?:double|twice)\b/.test(t)) return 2;
    if (/\b(?:half|halve)\b/.test(t)) return 0.5;
    const step = /\b(?:bit|little|slightly|touch|tad)\b/.test(t) ? 1.1 : /\b(?:much|lot|way|huge|far)\b/.test(t) ? 1.5 : 1.25;
    return up ? step : 1 / step;
  }
  function sizeAsked(t, loose) {
    t = t.replace(/\bslide (?:number )?\d+\b/g, 'slide');
    const n = /\b(\d{2,3})\s*(?:px|pt|pixels|points)\b/.exec(t) || (/\bsize\b/.test(t) || loose ? /(?:\b(?:to|at|size|of|it|is)\s+|^)(\d{2,3})\b(?!\s*(?:%|percent))/.exec(t) : null);
    if (n) return { what: 'size', to: Math.max(12, Math.min(400, Number(n[1]))) };
    if (/\b(?:bigger|larger|increase|enlarge|grow|double|twice|big|large)\b/.test(t)) return { what: 'size', by: amount(t, true) };
    if (/\b(?:smaller|reduce|decrease|shrink|half|halve|small|tiny)\b/.test(t)) return { what: 'size', by: amount(t, false) };
    return /\bsize\b/.test(t) ? { what: 'size' } : null;
  }

  // What a request changes, or null when it isn't an edit. `fonts`: the font names there are. `last`: the edit made just before,
  // which short follow-ups build on ("a bit bigger", "darker", "blue instead").
  function understand(text, given = {}) {
    const { fonts = [], last = null } = given;
    const t = String(text || '').toLowerCase().replace(/[’\x27]/g, '').replace(/[“”\x22?!,;]/g, ' ').replace(/\.(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
    // "Show the second half of the verse" is about what is up, not how it looks.
    if (!t || t.length > 160 || ELSEWHERE.test(t) || /^(?:please )?(?:show|display|play|open|go|send|read)\b/.test(t)) return null;
    const what = whatOf(t, fonts, last);
    if (!what || (/^(?:please )?(?:add|put)\b/.test(t) && ['size', 'color', 'font'].includes(what.what))) return null;
    const part = (PARTS.find(([, re]) => re.test(t)) || [])[0] || null, where = (PLACES.find(([, re]) => re.test(t)) || [])[0] || null;
    return { ...what, part, where, one: /\b(?:this|that|current|selected) slide\b/.test(t), slide: Number((/\bslide (?:number )?(\d{1,3})\b/.exec(t) || [])[1]) || null };
  }
  function whatOf(t, fonts, last) {
    const cols = colours(t), about = /\b(?:text|words?|letters?|letter|fonts?|verses?|scriptures?|references?|titles?|headings?|headlines?|lyrics|points?|translation|writing)\b/.test(t);
    const angle = (TOWARDS.find(([re]) => re.test(t)) || [])[1];
    if (/\bgradients?\b/.test(t)) return { what: 'gradient', on: /\b(?:text|words|letters|font|lettering)\b/.test(t) && !/\bbackground\b/.test(t) ? 'text' : 'background', colours: cols, ...(angle != null && { angle }) };
    const al = /\b(left|right|centre|center|middle)(?:ed)?[ -]align|\balign\w*\s+(?:[a-z]+\s+){0,4}?(left|right|centre|center|middle)\b|^(?:please )?(centre|center)\b/.exec(t);
    if (al) { const side = al[1] || al[2] || al[3]; return { what: 'align', to: side === 'left' || side === 'right' ? side : 'center' }; }
    if (/\b(?:upper ?case|all caps|capitals?|caps)\b/.test(t)) return { what: 'case', to: NOT.test(t) ? 'none' : 'uppercase' };
    if (/\b(?:lower ?case|sentence case|normal case)\b/.test(t)) return { what: 'case', to: 'none' };
    for (const w of ['shadow', 'outline', 'italic']) if (new RegExp(`\\b${w}s?\\b`).test(t)) return { what: w, on: !NOT.test(t), ...(w !== 'italic' && cols[0] && { color: cols[0] }) };
    if (/\bbold(?:er)?\b|\b(?:thicker|thinner)\b/.test(t)) return { what: 'bold', on: !NOT.test(t) && !/\bthinner\b/.test(t) };
    if (/\bline (?:spacing|height)\b|\bspac\w* (?:between|of) (?:the )?lines\b|\blines? (?:closer|further|apart)\b/.test(t)) return { what: 'lines', by: /\b(?:less|closer|tighter|reduce|smaller|decrease)\b/.test(t) ? -0.15 : 0.15 };
    if (/\bbackgrounds?\b|\bbackdrop\b/.test(t)) {
      if (cols.length > 1) return { what: 'gradient', on: 'background', colours: cols, ...(angle != null && { angle }) };
      if (cols.length) return { what: 'fill', color: cols[0] };
      if (/\b(?:darker|darken|dark|dim|dimmer)\b/.test(t)) return { what: 'shade', on: 'background', by: -0.25 };
      return /\b(?:lighter|lighten|brighter|brighten)\b/.test(t) ? { what: 'shade', on: 'background', by: 0.2 } : { what: 'background' };
    }
    const font = fonts.slice().sort((a, b) => b.length - a.length).find((f) => new RegExp(`(^| )${f.toLowerCase().replace(/[^a-z0-9 ]/g, '.')}( |$)`).test(t));
    if (font && (about || /\b(?:use|in|to|try|change|set|make)\b/.test(t) || last)) return { what: 'font', to: font };
    // Straight after an edit, "to 60" or "a bit bigger" goes on with it; "set the frame rate to 60" is about something else.
    const size = about || (last && t.split(' ').every((w) => GOES_ON.test(w))) ? sizeAsked(t, !!last) : null;
    if (size) return size;
    if (/\bfonts?\b/.test(t) && !cols.length && !/\bcolou?rs?\b/.test(t)) return { what: 'font', to: null };
    if (cols.length && (about || (/\bcolou?rs?\b/.test(t) && !last))) return cols.length > 1 ? { what: 'gradient', on: 'text', colours: cols } : { what: 'color', color: cols[0] };
    if (about && /\bcolou?rs?\b/.test(t)) return { what: 'color', color: null };
    return last ? followOf(t, cols, angle, last) : null;
  }
  // Words that only mean something after an edit.
  function followOf(t, cols, angle, last) {
    const ground = ['gradient', 'fill', 'shade', 'background'].includes(last.what) && last.on !== 'text';
    if (cols.length) return cols.length > 1 || last.what === 'gradient' ? { what: 'gradient', on: ground ? 'background' : 'text', colours: cols } : { what: ground ? 'fill' : 'color', color: cols[0] };
    if (angle != null && last.what === 'gradient') return { what: 'angle', on: last.on, to: angle };
    if (/\b(?:darker|darken|dimmer)\b/.test(t)) return { what: 'shade', on: ground ? 'background' : 'text', by: -0.25 };
    if (/\b(?:lighter|lighten|brighter|brighten)\b/.test(t)) return { what: 'shade', on: ground ? 'background' : 'text', by: 0.2 };
    if (/^(?:(?:a )?(?:bit|little|lot|even) )?(?:more|again|same again|keep going)$/.test(t)) return last.by || last.to == null ? { ...last } : null;
    if (/\b(?:too|as well|also|same)\b/.test(t) && (PARTS.some(([, re]) => re.test(t)) || PLACES.some(([, re]) => re.test(t)))) return { ...last, again: true };
    return null;
  }

  // ── The change itself, on a copy of a design's layers ──
  const isGround = (l) => l.type === 'background' && (l.role === 'backdrop' || !l.pos || (l.pos.w >= 1900 && l.pos.h >= 1060));
  const ground = (layers) => layers.find((l) => l.role === 'backdrop') || layers.find(isGround) || null;
  const smallPart = (l) => l.binding === 'reference' || /(?:^|-)(?:ref|reference|chip|footer|number|label)/.test(l.id || '');
  function words(layers, part) {
    const all = layers.filter((l) => l.type === 'text' && l.font && !l.decor && l.visible !== false && !/^(?:timer|clock)/.test(l.binding || ''));
    if (part === 'all') return all;
    if (part === 'reference') return all.filter((l) => l.binding === 'reference' || /(?:ref|chip)/.test(l.id || ''));
    if (part === 'translation') return all.filter((l) => l.binding === 'verse_translated');
    const main = all.filter((l) => l.binding === 'verse' || l.id === 'ss-headline');
    if (main.length) return main;
    const rest = all.filter((l) => !smallPart(l)), from = rest.length ? rest : all;
    return from.length ? [from.reduce((a, b) => (b.font.size > a.font.size ? b : a))] : [];
  }
  const stopsOf = (l) => (Array.isArray(l.gradientStops) && l.gradientStops.length > 1 ? l.gradientStops : [{ pos: 0, color: l.color || '#ffffff' }, { pos: 100, color: l.color2 || '#1a1a2e' }]);
  const spread = (list) => list.map((color, i) => ({ pos: Math.round((i / (list.length - 1)) * 100), color }));
  // One colour as a gradient: itself into its own dark.
  const stopsFrom = (list) => spread(list.length > 1 ? list : [shade(list[0], 0.12), shade(list[0], -0.6)]);
  function paintGradient(l, edit) {
    const stops = edit.stops || stopsFrom(edit.colours);
    l.gradientStops = stops.map((s) => ({ ...s }));
    l.color = stops[0].color; l.color2 = stops[stops.length - 1].color;
    if (edit.angle != null || l.angle == null) l.angle = edit.angle == null ? 135 : edit.angle;
    if (edit.glows) l.gradientGlows = edit.glows.map((g) => ({ ...g })); else delete l.gradientGlows;
  }
  function shadeLayer(l, by, gradient) {
    if (gradient) {
      l.gradientStops = stopsOf(l).map((s) => ({ ...s, color: shade(s.color, by) }));
      if (l.gradientGlows) l.gradientGlows = l.gradientGlows.map((g) => ({ ...g, color: shade(g.color, by) }));
    }
    if (l.color) l.color = shade(l.color, by);
    if (l.color2) l.color2 = shade(l.color2, by);
  }
  function editGround(layers, edit) {
    let g = ground(layers);
    if (!g) {
      if (!edit.addGround) return 0;
      g = { id: 'canvas', type: 'background', role: 'backdrop', name: 'Background', visible: true, opacity: 100, fill: 'solid', color: '#000000' };
      layers.unshift(g);
    }
    if (edit.what === 'shade' && (g.fill === 'image' || g.fill === 'video')) { g.dim = Math.max(0, Math.min(90, (Number(g.dim) || 0) - edit.by * 80)); return 1; }
    if (edit.what === 'shade') { shadeLayer(g, edit.by, g.fill === 'gradient'); return 1; }
    if (edit.what === 'angle') { g.angle = edit.to; return 1; }
    g.visible = true; g.opacity = 100; delete g.src; delete g.dim;
    if (edit.what === 'fill') { g.fill = 'solid'; g.color = edit.color; delete g.gradientStops; delete g.gradientGlows; } else { g.fill = 'gradient'; paintGradient(g, edit); }
    return 1;
  }
  const TEXT = {
    size: (l, e) => { l.font.size = Math.max(12, Math.min(400, Math.round(e.to || l.font.size * e.by))); },
    font: (l, e) => { l.font.family = e.to; delete l.font.ps; },
    color: (l, e) => { l.color = e.color; delete l.colorFill; },
    gradient: (l, e) => { l.colorFill = 'gradient'; paintGradient(l, e); },
    angle: (l, e) => { l.angle = e.to; },
    shade: (l, e) => shadeLayer(l, e.by, l.colorFill === 'gradient'),
    align: (l, e) => { l.align = e.to; },
    case: (l, e) => { l.font.transform = e.to; },
    bold: (l, e) => { l.font.weight = e.on ? 700 : 400; },
    italic: (l, e) => { l.font.italic = e.on; },
    lines: (l, e) => { l.font.lineHeight = Math.round(Math.max(0.8, Math.min(3, (Number(l.font.lineHeight) || 1.2) + e.by)) * 100) / 100; },
    shadow: (l, e) => { l.shadow = { color: '#000000', opacity: 60, blur: 12, x: 0, y: 4, ...l.shadow, enabled: e.on, ...(e.color && { color: e.color }) }; },
    outline: (l, e) => { l.outline = { color: '#000000', width: 2, ...l.outline, enabled: e.on, ...(e.color && { color: e.color }) }; if (e.on && !l.outline.width) l.outline.width = 2; },
  };
  const onGround = (e) => ['fill', 'background'].includes(e.what) || e.on === 'background';
  // Changes `layers` in place; returns how many parts changed (0: there is nothing of that kind here).
  function apply(layers, edit) {
    if (onGround(edit)) return editGround(layers, edit);
    const list = edit.layerId ? layers.filter((l) => l.id === edit.layerId && l.type === 'text') : words(layers, edit.part);
    list.forEach((l) => { l.font = { ...l.font }; TEXT[edit.what](l, edit); });
    return list.length;
  }

  // The colours words sit on, or null when a picture or nothing is behind them.
  function groundColours(layers) {
    const g = ground(layers);
    if (!g || g.visible === false || g.fill === 'image' || g.fill === 'video') return null;
    return g.fill === 'gradient' ? [...stopsOf(g).map((s) => s.color), ...(g.gradientGlows || []).map((x) => x.color)] : g.color ? [g.color] : null;
  }
  // Words too close to their background to read: the colour that would work, or null when they read well.
  function betterWords(layers) {
    const behind = groundColours(layers), l = words(layers)[0];
    if (!behind || !l || !/^#[0-9a-f]{6}$/i.test(l.color || '')) return null;
    const worst = (c) => Math.min(...behind.map((b) => contrast(c, b)));
    const inks = l.colorFill === 'gradient' ? stopsOf(l).map((s) => s.color) : [l.color];
    if (Math.min(...inks.map(worst)) >= 3) return null;
    const best = worst('#ffffff') >= worst('#111111') ? '#ffffff' : '#111111';
    return worst(best) > Math.min(...inks.map(worst)) + 0.5 ? best : null;
  }

  // Gradients to choose from for the colours asked for: the bundled ones that fit first, then ones made from the colours.
  // `family(hex)`: a name for a colour's family. No colour asked: one of each family.
  function choices(asked, bundled, family) {
    const as = (p) => ({ name: p.name, angle: p.angle, stops: p.stops, glows: p.glows });
    if (!asked.length) {
      const seen = new Set();
      const varied = bundled.filter((p) => { const f = family(p.stops[0].color); return seen.has(f) ? false : seen.add(f); });
      return [...varied, ...bundled.filter((p) => !varied.includes(p))].map(as);
    }
    const made = (name, list, angle = 135) => ({ name, angle, stops: spread(list) });
    if (asked.length > 1) return [made('Diagonal', asked), made('Top to bottom', asked, 180), made('Left to right', asked, 90), made('Reversed', asked.slice().reverse()), made('Deeper', asked.map((c) => shade(c, -0.4))), made('Softer', asked.map((c) => shade(c, 0.3)))];
    const c = asked[0], fam = family(c);
    return [made('Classic', [shade(c, 0.12), shade(c, -0.6)]), made('Into black', [c, '#050506'], 180), made('Soft', [shade(c, 0.45), c]),
      ...bundled.filter((p) => fam && family(p.stops[0].color) === fam).map(as), made('Deep', [shade(c, -0.35), shade(c, -0.8)], 180), made('Lit middle', [shade(c, -0.7), c, shade(c, -0.7)], 90)];
  }

  const api = { colours, understand, apply, words, ground, stopsOf, stopsFrom, shade, contrast, betterWords, choices, NAMED };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.KairoHelperEditLogic = api;
})(typeof window !== 'undefined' ? window : null);
