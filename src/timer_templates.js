// KAIRO — applying a timer template to a timer that already has slides.
//
// A template is a whole design: each slide's layers in their order (a cut-out subject listed after the big words stands
// in front of them), with their places, sizes and fonts. Choosing one gives the timer that design; what the church typed
// stays: a template's text layer takes the words of the timer's matching layer (same binding and name), and a picture the
// church added itself (not one of Kairo's built-in backgrounds) is kept just above the new backdrop.
(function (root) {
  'use strict';

  const copy = (v) => JSON.parse(JSON.stringify(v));
  const ownPicture = (l) => l.type === 'image' && l.src && !/^backgrounds\//.test(l.src) && !String(l.id || '').startsWith('ss-');

  // Slides still as a template made them: the same slides, in order, with its own words. Nothing of the church's is in them,
  // so another template can take their place whole.
  const words = (s) => (s.layers || []).filter(l => l.type === 'text' && l.binding === 'custom').map(l => l.customText || '');
  const said = (scenes) => JSON.stringify((scenes || []).map(s => [s.name || '', ...words(s)]));
  const untouched = (scenes, templates) => !(scenes || []).some(s => (s.layers || []).some(ownPicture))
    && (templates || []).some(t => said(t.scenes) === said(scenes));

  function restyleScenes(scenes, sources) {
    const end = sources[sources.length - 1];
    return scenes.map((sc, i) => {
      // A slide that holds the final minute takes the template's slide made for it.
      const last = sc.finale && end && end.finale && i === scenes.length - 1;
      // A slide the template has under the same name takes that one, wherever it stands; any other goes by its place.
      const src = (last ? end : sources.find(x => x.name && x.name === sc.name) || sources[Math.min(i, sources.length - 1)]) || { layers: [] };
      const oldText = (sc.layers || []).filter(l => l.type === 'text');
      const used = new Set();
      const layers = copy(src.layers || []).map(l => {
        if (l.type !== 'text' || l.binding !== 'custom') return l;
        const m = oldText.find(x => !used.has(x) && x.binding === l.binding && x.name === l.name);
        if (!m) return l;
        used.add(m);
        return { ...l, customText: m.customText };
      });
      const own = (sc.layers || []).filter(ownPicture);
      const base = layers.findIndex(l => l.type === 'background');
      layers.splice(base + 1, 0, ...copy(own));
      const { durationSec, name, id } = sc;
      return { ...src, id: id ?? src.id, name: name ?? src.name, durationSec: durationSec ?? src.durationSec, layers };
    });
  }

  const api = { restyleScenes, untouched };
  root.KairoTimerTemplates = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
