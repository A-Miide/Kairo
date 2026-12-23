// KAIRO — redraws a list by changing only what changed. Each entry says what it is (`id`), what it is drawn from (`of`, the
// same object as last time, and `key`, a text of everything it shows) and how to draw it (`make`). An element whose entry
// says the same as last time stays exactly as it is: its focus, its painted picture, a menu opened from it.
(function (root) {
  'use strict';

  // entries: [{ id, of, key, make(was, spare) }], in order. `was` is the element this id had, `spare` every element about to go:
  // make may take parts from them. Anything else in the host is removed. Returns the elements in order.
  function draw(host, entries) {
    const byId = new Map(), spare = new Set(host.children);
    for (const el of host.children) if (el.__drawn && !byId.has(el.__drawn.id)) byId.set(el.__drawn.id, el);
    const same = (el, e) => el && spare.has(el) && el.__drawn.of === e.of && el.__drawn.key === e.key;
    const els = entries.map(e => {
      const el = byId.get(e.id);
      if (!same(el, e)) return null;
      spare.delete(el);
      return el;
    });
    entries.forEach((e, k) => {
      if (els[k]) return;
      const was = byId.get(e.id);
      els[k] = e.make(spare.has(was) ? was : null, spare);
      els[k].__drawn = { id: e.id, of: e.of, key: e.key };
    });
    spare.forEach(el => el.remove());
    // Only what is out of place moves: moving an element drops its focus.
    els.forEach((el, k) => { if (host.children[k] !== el) host.insertBefore(el, host.children[k] || null); });
    return els;
  }

  // A value as text, to tell whether it changed. A picture kept inside a slide is a very long string: it goes in as its
  // length and letters taken evenly along it, so a deck of pictures isn't copied whole on every redraw.
  const LONG = 2000, TAKEN = 200;
  function brief(s) {
    let out = `${s.length}:`;
    for (let i = 0; i < TAKEN; i++) out += s[Math.floor(i * (s.length - 1) / (TAKEN - 1))];
    return out;
  }
  const text = (value) => JSON.stringify(value, (_k, v) => (typeof v === 'string' && v.length > LONG && v.startsWith('data:') ? brief(v) : v));
  // A copy that can be kept while the original goes on changing. Strings are shared, not copied.
  const copy = (v) => (Array.isArray(v) ? v.map(copy) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)])) : v);

  const api = { draw, text, copy };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoKeyedList = api;
})(typeof window !== 'undefined' ? window : globalThis);
