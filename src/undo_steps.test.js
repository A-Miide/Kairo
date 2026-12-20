const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('./undo_steps.js');

const room = { setup: { a: { kind: 'led', media: null }, b: { kind: 'stage' } }, canvases: [{ id: 'c1', name: 'One', media: 'x' }, { id: 'c2', name: 'Two' }] };
const change = (fn) => { const n = U.copy(room); fn(n); return n; };

test('a step holds only what changed, and goes back and forward', () => {
  const after = change(r => { r.setup.a.kind = 'tv'; r.canvases[0].name = 'Wall'; });
  const step = U.diff(room, after);
  assert.deepEqual(step.map(c => c.path.join('.')), ['setup.a.kind', 'canvases.c1.name']);
  assert.deepEqual(U.apply(after, step, true), room);
  assert.deepEqual(U.apply(room, step, false), after);
});
test('taking a step back keeps what changed since', () => {
  const step = U.diff(room, change(r => { r.canvases[0].name = 'Wall'; }));
  const later = change(r => { r.canvases[0].name = 'Wall'; r.canvases[0].media = 'live'; });
  assert.deepEqual(U.apply(later, step, true).canvases[0], { id: 'c1', name: 'One', media: 'live' });
});
test('something added goes, something removed comes back', () => {
  const added = change(r => { r.canvases.push({ id: 'c3' }); r.setup.z = { kind: 'tv' }; });
  assert.deepEqual(U.apply(added, U.diff(room, added), true), room);
  const gone = change(r => { r.canvases.shift(); delete r.setup.b; });
  assert.deepEqual(U.apply(gone, U.diff(room, gone), true), room);
  assert.deepEqual(U.apply({}, U.diff({}, { groups: [] }), false), { groups: [] });
});
test('a change to something removed since does nothing', () => {
  const step = U.diff(room, change(r => { r.canvases[0].name = 'Wall'; r.setup.a.kind = 'tv'; }));
  const later = { setup: { b: { kind: 'stage' } }, canvases: [{ id: 'c2', name: 'Two' }] };
  assert.deepEqual(U.apply(later, step, true), later);
});

test('a shared history undoes and redoes edits, and leaves what went live on its own alone', () => {
  let state = { looks: [{ id: 'a', name: 'One' }], live: null };
  const t = U.track({ read: () => U.copy(state), write: (next) => { state = next; }, changed() {} });
  t.start();
  state.looks[0].name = 'Two'; t.touched();
  t.aside(() => { state.live = 'a'; }, (c) => c.path[0] === 'live');
  assert.equal(t.canUndo(), true);
  t.undo();
  assert.deepEqual(state, { looks: [{ id: 'a', name: 'One' }], live: 'a' });
  assert.equal(t.canUndo(), false);
  t.redo();
  assert.equal(state.looks[0].name, 'Two');
  t.end();
});
