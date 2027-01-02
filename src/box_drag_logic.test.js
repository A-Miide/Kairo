const test = require('node:test');
const assert = require('node:assert');
const D = require('./box_drag_logic.js');

const BOX = { x: 100, y: 200, w: 400, h: 100 };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
// A corner or side of a box on the canvas, turned about its middle.
const point = (b, sx, sy, deg = 0) => {
  const r = deg * Math.PI / 180, px = sx * b.w / 2, py = sy * b.h / 2;
  return [b.x + b.w / 2 + px * Math.cos(r) - py * Math.sin(r), b.y + b.h / 2 + px * Math.sin(r) + py * Math.cos(r)];
};
const SIDES = { nw: [-1, -1], n: [0, -1], ne: [1, -1], e: [1, 0], se: [1, 1], s: [0, 1], sw: [-1, 1], w: [-1, 0] };

test('a side handle moves its own side by what the pointer moved, and nothing else', () => {
  assert.deepEqual(D.resize(BOX, 's', 70, 30), { x: 100, y: 200, w: 400, h: 130 });
  assert.deepEqual(D.resize(BOX, 'n', 70, 30), { x: 100, y: 230, w: 400, h: 70 });
  assert.deepEqual(D.resize(BOX, 'e', 30, 70), { x: 100, y: 200, w: 430, h: 100 });
  assert.deepEqual(D.resize(BOX, 'w', 30, 70), { x: 130, y: 200, w: 370, h: 100 });
});

test('a free corner follows the pointer both ways', () => {
  assert.deepEqual(D.resize(BOX, 'se', 50, 40), { x: 100, y: 200, w: 450, h: 140 });
  assert.deepEqual(D.resize(BOX, 'nw', 50, 40), { x: 150, y: 240, w: 350, h: 60 });
});

test('the point opposite the handle stays put, on a turned box too', () => {
  for (const [dir, [sx, sy]] of Object.entries(SIDES)) for (const rotation of [0, 30, 90, -135]) {
    const out = D.resize(BOX, dir, 37, -21, { rotation });
    const was = point(BOX, -sx, -sy, rotation), now = point(out, -sx, -sy, rotation);
    near(now[0], was[0]); near(now[1], was[1]);
  }
});

test('a handle dragged on a turned box stays under the pointer', () => {
  const out = D.resize(BOX, 'se', 25, 15, { rotation: 20 });
  const was = point(BOX, 1, 1, 20), now = point(out, 1, 1, 20);
  near(now[0] - was[0], 25); near(now[1] - was[1], 15);
});

test('from the centre, the middle stays put and both sides move', () => {
  assert.deepEqual(D.resize(BOX, 'e', 20, 0, { centre: true }), { x: 80, y: 200, w: 440, h: 100 });
});

test('kept proportions stay kept, and a box never turns inside out', () => {
  const out = D.resize(BOX, 'se', 90, 10, { aspect: 4 });
  near(out.w / out.h, 4);
  const small = D.resize(BOX, 'se', -900, -900);
  assert.ok(small.w >= 40 && small.h >= 24);
  assert.equal(small.x, 100); assert.equal(small.y, 200);
});

test('a box of words stops at its longest word, the far side still in place', () => {
  assert.deepEqual(D.resize(BOX, 'e', -390, 0, { minW: 150 }), { x: 100, y: 200, w: 150, h: 100 });
  assert.deepEqual(D.resize(BOX, 'w', 390, 0, { minW: 150 }), { x: 350, y: 200, w: 150, h: 100 });
  assert.equal(D.resize({ ...BOX, w: 90 }, 's', 0, 10, { minW: 150 }).w, 90, 'a side that is not dragged is left as it is');
});

test('Shift keeps a move straight, and a group is measured round all of it', () => {
  assert.deepEqual(D.straight(30, -8), { dx: 30, dy: 0 });
  assert.deepEqual(D.straight(3, -8), { dx: 0, dy: -8 });
  assert.deepEqual(D.around([BOX, { x: 50, y: 250, w: 100, h: 200 }]), { x: 50, y: 200, w: 450, h: 250 });
});

test('the resize arrow turns with the box', () => {
  assert.equal(D.cursor('se'), 'nwse-resize');
  assert.equal(D.cursor('ne'), 'nesw-resize');
  assert.equal(D.cursor('n'), 'ns-resize');
  assert.equal(D.cursor('e', 90), 'ns-resize');
  assert.equal(D.cursor('se', 45), 'ns-resize');
});
