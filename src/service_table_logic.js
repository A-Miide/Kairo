// KAIRO — the boxes of a mood: for a screen or a canvas, what it does when the mood goes up. A mood is kept as an ordinary cue
// (clip_grid_logic.js) that its segment calls, so the server's lights and every trigger keep working unchanged.
(function (root) {
  const WORDS = ['bible', 'slide'];
  const MC = typeof module !== 'undefined' && module.exports ? require('./mood_colors.js') : root.KairoMoodColors;
  const S = typeof module !== 'undefined' && module.exports ? require('./screens_logic.js') : root.KairoScreens;

  // The column for a mood's "every screen" (screens_logic.js everyRow): what each screen shows unless its own column says otherwise.
  const EVERY = { key: 'every', type: 'every', id: 'every', name: 'Every screen', members: [] };

  // What a cue says about a column. media: undefined = keep, 'main' = what is sent from the main window, or a file.
  // words: undefined = keep, true or false.
  function cell(cue, col) {
    const out = { media: undefined, words: undefined };
    if (!cue) return out;
    if (col.type === 'every') {
      const bg = (cue.cells || {}).background, e = cue.every;
      if (e && bg) out.media = bg.kind === 'none' ? 'none' : bg.path ? { kind: bg.kind, src: bg.path, name: bg.name, ...(bg.tint ? { tint: true } : {}) } : undefined;
      if (e && e.layers && typeof e.layers.bible === 'boolean') out.words = e.layers.bible;
      return out;
    }
    if (col.type === 'canvas') {
      const p = S.canvasPlay(Object.assign({}, cue, { every: null }), col.id, col.members);
      if (p) out.media = p.plays === 'media' ? p.media : p.plays;
    } else {
      const s = (cue.screens || {})[col.id];
      if (s && s.media !== undefined) out.media = s.media;
    }
    const whole = col.type === 'canvas' && (cue.canvases || {})[col.id];
    const first = whole && whole.built ? whole : (cue.screens || {})[col.members[0]];
    if (first && first.layers && typeof first.layers.bible === 'boolean') out.words = first.layers.bible;
    return out;
  }

  // Is a column left as it is while the cue covers every other screen?
  const left = (cue, col) => (col.type === 'canvas' && ((cue.canvases || {})[col.id] || {}).leave === true) || (col.members.length > 0 && col.members.every(id => ((cue.screens || {})[id] || {}).leave === true));
  // What a column shows when the cue goes up: its own box, else what the cue gives every screen.
  function shown(cue, col) {
    const own = cell(cue, col);
    if (!cue || !cue.every || col.type === 'every' || left(cue, col)) return own;
    const all = cell(cue, EVERY);
    return { media: own.media === undefined || own.media === 'main' ? all.media : own.media, words: own.words === undefined ? all.words : own.words };
  }

  // The cue with one box changed; `patch` holds media and/or words (undefined in the patch clears it: keep).
  function setCell(cue, col, patch) {
    if ('media' in patch) patch = Object.assign({}, patch, { media: MC.carry(patch.media, cell(cue, col).media) });
    if (col.type === 'every') {
      const next = Object.assign({}, cue, { every: Object.assign({ layers: {} }, cue.every), cells: Object.assign({}, cue.cells) });
      if ('media' in patch) {
        const m = patch.media;
        if (m === undefined) delete next.cells.background; else next.cells.background = m === 'none' ? { kind: 'none' } : { kind: m.kind, path: m.src, name: m.name, tint: m.tint };
      }
      if ('words' in patch) { next.every.layers = Object.assign({}, next.every.layers); WORDS.forEach(k => { if (patch.words === undefined) delete next.every.layers[k]; else next.every.layers[k] = patch.words; }); }
      return next;
    }
    const screens = Object.assign({}, cue.screens), canvases = Object.assign({}, cue.canvases);
    // A box set on a column that was left as it is puts it back in the cue.
    if (canvases[col.id] && canvases[col.id].leave) delete canvases[col.id];
    col.members.forEach(id => { if (screens[id] && screens[id].leave) delete screens[id]; });
    // A column with nothing of its own starts from what the cue gives every screen, so its switches stay.
    if (cue.every) {
      const from = () => ({ built: true, layers: Object.assign({}, cue.every.layers) });
      if (patch.media === undefined && patch.words === undefined) { /* nothing to set */ }
      else if (col.type === 'canvas') { if (!canvases[col.id] && !col.members.some(id => screens[id])) canvases[col.id] = from(); }
      else if (!screens[col.id]) screens[col.id] = from();
    }
    const edit = (id, fn) => {
      const e = Object.assign({}, screens[id]);
      e.layers = Object.assign({}, e.layers);
      fn(e);
      if (!Object.keys(e.layers).length && e.media === undefined && !e.built) delete screens[id]; else screens[id] = e;
    };
    if ('media' in patch) {
      if (col.type === 'canvas') {
        // The canvas says it now, so its screens keep no picture of their own.
        col.members.forEach(id => { if (screens[id] && screens[id].media !== undefined) { screens[id] = Object.assign({}, screens[id]); delete screens[id].media; } });
        const kept = Object.assign({}, canvases[col.id]); delete kept.plays; delete kept.media;
        if (patch.media !== undefined) canvases[col.id] = Object.assign(kept, typeof patch.media === 'string' ? { plays: patch.media } : { plays: 'media', media: patch.media });
        else if (kept.built) canvases[col.id] = kept;
        else delete canvases[col.id];
      } else edit(col.id, (e) => { if (patch.media === undefined) delete e.media; else e.media = patch.media; });
    }
    if ('words' in patch) {
      const setWords = (e) => WORDS.forEach(k => { if (patch.words === undefined) delete e.layers[k]; else e.layers[k] = patch.words; });
      const whole = col.type === 'canvas' && canvases[col.id];
      if (whole && whole.built) { canvases[col.id] = Object.assign({}, whole, { layers: Object.assign({}, whole.layers) }); setWords(canvases[col.id]); }
      else col.members.forEach(id => edit(id, setWords));
    }
    return Object.assign({}, cue, { screens, canvases });
  }

  const api = { EVERY, cell, shown, left, setCell };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoServiceTable = api;
})(typeof window !== 'undefined' ? window : globalThis);
