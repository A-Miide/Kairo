// KAIRO — slides that take three colours, the same three a mood has (mood_colors.js): main, second and light.
//
// Kairo's own grey pictures (backgrounds/pre-* and num-*) are drawn in them, and a text layer can take one: `takes` names which, and
// `tint` on every such layer says the three it wears now. Everything stays an ordinary layer: a layer given a colour of its
// own keeps it (it no longer wears what `takes` asks for), and a picture of the church's own shows as it is.
// While a mood's background is up in the mood's colours, the output draws these slides in them (display.html).
(function (root) {
  'use strict';
  const MC = (typeof module !== 'undefined' && module.exports) ? require('./mood_colors.js') : root.KairoMoodColors;

  const FIRST = MC.WEARS.Silk;   // the three these slides come in

  const rgb = (hex) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const hex = (c) => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  // What a text layer can take. `ink` is for words on a lit part of the picture, `glow` for the time and small accents.
  const TAKES = {
    light: ([, , c]) => c,
    ink: ([a]) => hex(rgb(a).map(v => v * 0.22)),
    glow: ([, b, c]) => { const x = rgb(b), y = rgb(c); return hex(x.map((v, i) => (v + y[i]) / 2)); },
  };
  const colourOf = (takes, tint) => (TAKES[takes] ? TAKES[takes](tint) : null);

  const OWN = /^backgrounds\/(pre|num)-[\w-]+\.(jpg|webp)$/;
  const wears = (layer) => (layer && layer.type === 'image' && OWN.test(layer.src || '') ? MC.cleanTint(layer.tint) : null);

  // The layers in three other colours; the ones that wear none are left as they are.
  function recolour(layers, tint) {
    const to = MC.cleanTint(tint);
    if (!to) return layers;
    return (layers || []).map((l) => {
      if (wears(l)) return { ...l, tint: to };
      const from = l.type === 'text' && l.takes ? MC.cleanTint(l.tint) : null, was = from && colourOf(l.takes, from);
      if (!was) return l;
      const now = colourOf(l.takes, to), out = { ...l, tint: to };
      for (const k of ['color', 'warnColor']) if (String(l[k] || '').toLowerCase() === was) out[k] = now;
      return out;
    });
  }
  // The three colours a timer's slides wear, or null when they take none.
  function tintOfScenes(scenes) {
    for (const s of scenes || []) for (const l of s.layers || []) { const t = wears(l); if (t) return t; }
    return null;
  }
  const recolourScenes = (scenes, tint) => (scenes || []).map(s => ({ ...s, layers: recolour(s.layers, tint) }));

  // A brightness table for an SVG filter: 26 even steps, so the bends of inColors (0.4 and 0.72) fall on a step.
  function table(tint) {
    const t = tint.map(rgb), steps = Array.from({ length: 26 }, (_, i) => MC.inColors(i / 25, t));
    return [0, 1, 2].map(k => steps.map(c => (c[k] / 255).toFixed(4)).join(' '));
  }

  const api = { FIRST, colourOf, wears, recolour, recolourScenes, tintOfScenes, table };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // The CSS filter that draws a layer's grey picture in its colours, or '' for a layer that wears none. The filter itself is
  // kept once on the page for each set of colours.
  api.filterFor = (layer) => {
    const tint = wears(layer);
    if (!tint) return '';
    const id = 'kairo-tint-' + tint.map(h => h.slice(1)).join('-');
    if (!document.getElementById(id)) {
      const holder = document.createElement('div'), [r, g, b] = table(tint);
      holder.setAttribute('aria-hidden', 'true');
      holder.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;';
      holder.innerHTML = `<svg width="0" height="0"><filter id="${id}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feComponentTransfer>`
        + `<feFuncR type="table" tableValues="${r}"/><feFuncG type="table" tableValues="${g}"/><feFuncB type="table" tableValues="${b}"/></feComponentTransfer></filter></svg>`;
      document.body.appendChild(holder);
    }
    return `url(#${id})`;
  };
  root.KairoSlideColors = api;
})(typeof window !== 'undefined' ? window : globalThis);
