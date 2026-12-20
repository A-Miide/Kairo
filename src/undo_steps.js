// KAIRO — what changed between two states, as steps that can be taken back or done again (undo in Screens and Lights).
// A step holds only what that change touched, so taking it back leaves everything changed since, or changed by the
// service itself, as it is. No DOM.
(function (root) {
  'use strict';
  const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const hasIds = (v) => Array.isArray(v) && v.length > 0 && v.every(x => isMap(x) && x.id);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

  // [{ path, from, to }]. Lists of things with ids are followed by id; one that gained, lost or moved a thing is one change.
  function diff(a, b, path = []) {
    if (same(a, b)) return [];
    if (isMap(a) && isMap(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => diff(a[k], b[k], path.concat(k)));
    if (hasIds(a) && hasIds(b) && same(a.map(x => x.id), b.map(x => x.id))) return a.flatMap((x, i) => diff(x, b[i], path.concat(x.id)));
    return [{ path, from: copy(a), to: copy(b) }];
  }
  // `state` with one value put in place. Where the way there is gone (that screen was removed since), nothing changes.
  function put(state, path, value) {
    if (!path.length) return copy(value);
    const [k, ...rest] = path;
    if (Array.isArray(state)) return state.some(x => x && x.id === k) ? state.map(x => (x && x.id === k ? put(x, rest, value) : x)) : state;
    if (!isMap(state)) return rest.length ? state : { [k]: copy(value) };
    const out = Object.assign({}, state);
    if (!rest.length && value === undefined) delete out[k];
    else if (rest.length && out[k] === undefined) return state;
    else out[k] = put(out[k], rest, value);
    return out;
  }
  const apply = (state, step, back) => step.reduce((s, c) => put(s, c.path, back ? c.from : c.to), state);

  // The steps of one workspace. `read()` gives a copy of everything undo covers, `write(next, was)` puts a state back,
  // `keep(step)` drops what is not an edit, `changed(moved)` redraws (moved: after an undo or redo). A burst of changes is
  // one step; the last hundred are kept.
  function track({ read, write, keep = (step) => step, changed }) {
    let undo = [], redo = [], base = null, timer = null, busy = false;
    function settle() {
      clearTimeout(timer); timer = null;
      if (!base) return;
      const after = read(), step = keep(diff(base, after));
      base = after;
      if (!step.length) return;
      undo.push(step); if (undo.length > 100) undo.shift();
      redo = [];
      changed(false);
    }
    function go(from, to, back) {
      settle();
      const step = from.pop();
      if (!step) return;
      busy = true;
      try { const was = read(); write(apply(was, step, back), was); } finally { busy = false; }
      to.push(step);
      base = read();
      changed(true);
    }
    return {
      start() { undo = []; redo = []; base = read(); },
      end() { clearTimeout(timer); timer = null; base = null; },
      touched() { if (!base || busy) return; clearTimeout(timer); timer = setTimeout(settle, 300); },
      // Around what goes live: the edits before it are kept as their own step, what it changes is not one, and no step
      // brings back what it replaced (`live` tells which changes those are).
      aside(fn, live) {
        if (!base || busy) return fn();
        settle(); busy = true;
        try { return fn(); } finally {
          busy = false; base = read();
          const still = (list) => list.map(step => step.filter(c => !live(c))).filter(step => step.length);
          undo = still(undo); redo = still(redo);
        }
      },
      undo() { go(undo, redo, true); },
      redo() { go(redo, undo, false); },
      canUndo: () => undo.length > 0, canRedo: () => redo.length > 0,
    };
  }

  root.KairoUndoSteps = { diff, apply, copy, track };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.KairoUndoSteps;
})(typeof window !== 'undefined' ? window : globalThis);
