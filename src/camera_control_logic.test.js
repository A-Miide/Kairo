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

test('a search offers cameras only, with their kind', () => {
  const f = C.cameraFinds([{ kind: 'switcher' }, { kind: 'canon-camera', name: 'CR-N300' }, { kind: 'ndi-source', name: 'BirdDog P200' }, { kind: 'web-page' }, { kind: 'ndi-source', name: 'PTZOptics' }]);
  assert.deepEqual(f.map(C.kindOf), ['canon', 'visca-udp', 'visca-tcp']);
});
