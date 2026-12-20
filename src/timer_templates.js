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

  function restyleScenes(scenes, sources) {
    return scenes.map((sc, i) => {
      const src = sources[Math.min(i, sources.length - 1)] || { layers: [] };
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

  const api = { restyleScenes };
  root.KairoTimerTemplates = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
