'use strict';
// Undo in Screens and Lights over random edits: all the way back is exactly the start, all the way forward exactly the end.
const test = require('node:test');
const assert = require('node:assert/strict');
const { track, copy } = require('./undo_steps.js');

function random(seed) {
  let x = (seed * 2654435761) >>> 0 || 1;
  return (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
}

test('every edit is undone and done again exactly', () => {
  for (let run = 1; run <= 400; run++) {
    const r = random(run), log = [];
    let id = 2, state = { screens: [{ id: 's1', name: 'Main', pos: { x: 0, y: 0 }, tags: [] }, { id: 's2', name: 'Side', pos: { x: 5, y: 5 }, tags: ['a'] }], moods: {}, on: true };
    const steps = track({ read: () => copy(state), write: (next) => { state = copy(next); }, changed() {} });
    steps.start();
    const states = [copy(state)];
    for (let i = 0; i < 25; i++) {
      const what = r(9), s = state.screens[r(state.screens.length || 1)], was = JSON.stringify(state);
      log.push(what);
      if (what === 0) state.screens.splice(r(state.screens.length + 1), 0, { id: `s${++id}`, name: `N${id}`, pos: { x: r(9), y: r(9) }, tags: [] });
      else if (what === 1) state.screens.splice(r(state.screens.length || 1), 1);
      else if (what === 2 && s) s.pos.x = r(100);
      else if (what === 3 && s) s.name = `R${r(100)}`;
      else if (what === 4 && s) s.tags.push(r(5));
      else if (what === 5) state.screens.reverse();
      else if (what === 6) state.moods[`m${r(4)}`] = { bg: r(9), lights: [r(3)] };
      else if (what === 7) delete state.moods[`m${r(4)}`];
      else state.on = r(3) ? !state.on : undefined;
      if (r(4) === 0 && steps.canUndo()) { steps.touched(); steps.undo(); steps.redo(); }   // back and forth on the way
      if (JSON.stringify(state) === was) continue;
      steps.touched();
      steps.undo(); steps.redo();   // closes the step, as the pause between two edits does
      states.push(copy(state));
    }
    const end = copy(state), at = `run ${run}: ${log.join(' ')}`;
    while (steps.canUndo()) steps.undo();
    assert.deepEqual(copy(state), states[0], `${at}: back to the start`);
    while (steps.canRedo()) steps.redo();
    assert.deepEqual(copy(state), end, `${at}: forward to the end`);
    steps.end();
  }
});
