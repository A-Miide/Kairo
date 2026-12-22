'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('./camera_control_logic.js');

const on = { id: 'a', name: 'Pulpit' };
const cam = { id: 'a', control: true };

test('what shows follows the camera on Preview', () => {
  const v = (o) => C.view({ on, live: false, unlocked: false, cameras: [cam], inputs: 2, ...o }).kind;
  assert.equal(v({}), 'ready');
  assert.equal(v({ live: true }), 'locked', 'a camera on a screen is not moved by accident');
  assert.equal(v({ live: true, unlocked: true }), 'ready');
  assert.equal(v({ cameras: [{ id: 'a', control: false }] }), 'away');
  assert.equal(v({ on: { id: 'b' } }), 'pick');
  assert.equal(v({ on: null }), 'pick');
  assert.equal(v({ cameras: [] }), 'none', 'with cameras but none to move, the way in shows');
  assert.equal(v({ cameras: [], tipOff: true }), 'hidden');
  assert.equal(v({ cameras: [], inputs: 0 }), 'hidden');
});

test('saving one camera leaves the others as they are', () => {
  const config = { cameras: [{ id: 'a', host: '192.168.1.2', shots: [1] }, { id: 'b', host: '192.168.1.3' }] };
  assert.deepEqual(C.withCamera(config, { id: 'b', host: '192.168.1.9' }), { cameras: [{ id: 'a' }, { id: 'b', host: '192.168.1.9' }] });
  assert.deepEqual(C.withoutCamera(config, 'a'), { cameras: [{ id: 'b' }] });
});

test('the stop is never overtaken by an earlier order', async () => {
  const got = [], open = [];
  const send = C.sender((o) => { got.push(o); return new Promise((r) => open.push(r)); });
  send('left'); send('left again'); send('stop');
  assert.deepEqual(got, ['left'], 'one on its way at a time');
  open.shift()(); await new Promise(setImmediate);
  assert.deepEqual(got, ['left', 'stop'], 'the newest is what follows');
});

function held(may = () => true) {
  const orders = []; let tick = null, t = 0; const later = [];
  const h = C.hold({ order: (o) => orders.push(o.action), may, setTimer: (f) => { tick = f; return 1; }, clearTimer: () => { tick = null; }, later: (f, ms) => later.push([f, ms]), now: () => t });
  return { h, orders, tick: () => tick && tick(), at: (ms) => { t = ms; }, later };
}

test('a held direction repeats and stops on letting go', () => {
  const x = held();
  x.h.start('left'); x.tick(); x.tick(); x.at(700); x.h.end();
  assert.deepEqual(x.orders, ['move', 'move', 'move', 'stop']);
  x.h.end();
  assert.equal(x.orders.length, 4, 'let go once');
});

test('a tap moves for a moment, then stops', () => {
  const x = held();
  x.h.start('in'); x.at(50); x.h.end();
  assert.deepEqual(x.orders, ['zoom']);
  assert.equal(x.later[0][1], 150);
  x.later[0][0]();
  assert.deepEqual(x.orders, ['zoom', 'stop']);
});

test('a camera that goes live while held is stopped', () => {
  let ok = true;
  const x = held(() => ok);
  x.h.start('up'); ok = false; x.at(400); x.tick();
  assert.deepEqual(x.orders, ['move', 'stop']);
  x.h.start('up');
  assert.equal(x.orders.length, 2, 'and does not start again');
});

test('a search offers cameras only, with their kind', () => {
  const f = C.cameraFinds([{ kind: 'switcher' }, { kind: 'canon-camera', name: 'CR-N300' }, { kind: 'ndi-source', name: 'BirdDog P200' }, { kind: 'web-page' }, { kind: 'ndi-source', name: 'PTZOptics' }]);
  assert.deepEqual(f.map(C.kindOf), ['canon', 'visca-udp', 'visca-tcp']);
});
