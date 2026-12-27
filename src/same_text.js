// A text's look changed on one slide: which texts on the deck's other slides are the same text, and the change put on them.
// An imported deck gives every slide's boxes ids of their own, so they are matched by how they look: font, weight, case and
// colour (owner, 26 Dec 2026). Decks fit their words slide by slide, so the same text at another size still counts and keeps
// its size. Its words stay its own. The offer itself is in theme_studio_item_mode.js.
(function (root) {
  const FONT = ['family', 'ps', 'size', 'weight', 'italic', 'transform'];
  const STYLE = ['color', 'colorFill', 'gradientStops', 'gradientGlows', 'angle', 'opacity', 'align', 'valign', 'shadow', 'outline', 'accentColor'];
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const copy = (v) => (v === undefined || v === null ? null : JSON.parse(JSON.stringify(v)));
  const sizeOf = (l) => Number((l.font || {}).size) || 0;
  const lookOf = (l) => {
    const f = l.font || {};
    return JSON.stringify([f.ps || f.family || '', Number(f.weight) || 400, !!f.italic, f.transform || 'none', String(l.color || '').toLowerCase(), l.colorFill || 'solid']);
  };
  function diff(was, now) {
    const props = {}, a = was.font || {}, b = now.font || {}, font = {};
    [...new Set([...FONT, ...Object.keys(a), ...Object.keys(b)])].forEach((k) => { if (!same(a[k], b[k])) font[k] = copy(b[k]); });
    if (Object.keys(font).length) props.font = font;
    STYLE.concat('pos').forEach((k) => { if (!same(was[k], now[k])) props[k] = copy(now[k]); });
    return props;
  }
  // What changed between two versions of a slide's layers: [{ id, was, beside, props }]; `beside`: the sizes of its other texts in
  // that look (a heading in the body's font). `open`: changes already offered, which are counted from the look they started
  // from, so a size dragged in steps is one change and one put back is none.
  function changes(before, after, open = []) {
    return (after || []).filter(l => l && l.type === 'text').flatMap((l) => {
      const had = open.find(c => c.id === l.id), was = had ? had.was : (before || []).find(x => x && x.id === l.id);
      if (!was || was.type !== 'text') return [];
      const props = diff(was, l);
      const beside = had ? had.beside : (before || []).filter(x => x && x.type === 'text' && x.id !== l.id && lookOf(x) === lookOf(was)).map(sizeOf);
      return Object.keys(props).length ? [{ id: l.id, was: copy(was), beside, props }] : [];
    });
  }
  // Whether two boxes sit in the same part of the slide: they share over half of the smaller one.
  function near(a, b) {
    if (!a || !b) return false;
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > 0 && h > 0 && w * h > Math.min(a.w * a.h, b.w * b.h) / 2;
  }
  // The texts a change is for: those of its look and size; with none, the one nearest its size, in its place or by its name.
  function textsFor(layers, c) {
    const alike = (layers || []).filter(l => l && l.type === 'text' && l.visible !== false && lookOf(l) === lookOf(c.was)), size = sizeOf(c.was);
    const exact = alike.filter(l => sizeOf(l) === size);
    if (exact.length) return exact;
    const off = (l) => Math.abs(sizeOf(l) - size);
    return alike.filter(l => off(l) <= size / 2 && !c.beside.includes(sizeOf(l)) && (near(l.pos, c.was.pos) || (l.name && l.name === c.was.name))).sort((a, b) => off(a) - off(b)).slice(0, 1);
  }
  // What a text takes of it: a new size only when it had the old one, a new place only when it sat in the old one.
  function takes(l, c) {
    const { font, pos, ...rest } = c.props, { size, ...type } = font || {};
    if (size !== undefined && sizeOf(l) === sizeOf(c.was)) type.size = size;
    return { font: type, rest: pos && same(l.pos, c.was.pos) ? { ...rest, pos } : rest };
  }
  const aims = (layers, list) => list.flatMap(c => textsFor(layers, c).map(l => ({ l, ...takes(l, c) }))).filter(a => Object.keys(a.font).length || Object.keys(a.rest).length);
  const matches = (layers, list) => aims(layers, list).length > 0;
  // The changes on a slide's layers, in place.
  function put(layers, list) {
    const set = (to, from) => Object.entries(from).forEach(([k, v]) => { if (v === null) delete to[k]; else to[k] = copy(v); });
    aims(layers, list).forEach(({ l, font, rest }) => { l.font = { ...l.font }; set(l.font, font); set(l, rest); });
    return layers;
  }
  const api = { changes, matches, put };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoSameText = api;
})(typeof window !== 'undefined' ? window : globalThis);
