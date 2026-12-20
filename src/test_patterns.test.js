// The reference's patterns (Render/TestPatterns.swift): kinds, order and drawing.
const test = require('node:test');
const assert = require('node:assert');
const P = require('./test_patterns.js');

test('the same six kinds, in the reference order', () => {
  assert.deepStrictEqual(P.IDS, ['grid', 'bars', 'ramp', 'white', 'black', 'name']);
  assert.strictEqual(P.clean('tiles'), null);
  assert.strictEqual(P.clean(null), null);
});

test('off draws nothing', () => {
  const p = P.plan(null, 'Front');
  assert.strictEqual(p.rects.length + p.lines.length + p.strokes.length + p.circles.length, 0);
  assert.strictEqual(p.label, null);
});

test('bars are seven equal columns, ramp eleven steps from black to white', () => {
  const b = P.plan('bars');
  assert.strictEqual(b.rects.length, 7);
  assert.ok(Math.abs(b.rects.reduce((s, r) => s + r.w, 0) - 1920) < 1e-9);
  assert.deepStrictEqual(b.rects.map(r => r.fill), P.BARS);
  const r = P.plan('ramp');
  assert.strictEqual(r.rects.length, 11);
  assert.strictEqual(r.rects[0].fill, 'rgb(0,0,0)');
  assert.strictEqual(r.rects[10].fill, 'rgb(255,255,255)');
});

test('grid: a line every 120, the cross, frame, dashed safe area, round circle and the label', () => {
  const g = P.plan('grid', 'Front');
  const grid = g.lines.filter(l => l.width === 2);
  assert.strictEqual(grid.filter(l => l.x1 === l.x2).length, 17);   // 0, 120 … 1920
  assert.strictEqual(grid.filter(l => l.y1 === l.y2).length, 10);   // 0, 120 … 1080
  assert.strictEqual(grid[0].color, 'rgba(255,255,255,0.55)');
  assert.strictEqual(g.lines.filter(l => l.width === 4).length, 2);
  assert.deepStrictEqual(g.strokes[1].dash, [16, 10]);
  assert.strictEqual(g.circles[0].r, 1080 * 0.42);
  assert.deepStrictEqual(g.label.lines.map(l => [l.text, l.size]), [['Front', 72], ['1920 × 1080 canvas', 36]]);
});

test('screen name: fainter grid and the name large', () => {
  const n = P.plan('name', 'Side left');
  assert.strictEqual(n.lines[0].color, 'rgba(255,255,255,0.15)');
  assert.strictEqual(n.label.lines[0].size, 160);
});

test('the find colours fill the screen and stay out of the menu', () => {
  assert.strictEqual(P.clean('find-2'), 'find-2');
  assert.strictEqual(P.clean('find-6'), null);
  assert.deepStrictEqual(P.plan('find-4').rects, [{ x: 0, y: 0, w: P.W, h: P.H, fill: '#0000ff' }]);
  assert.ok(!P.IDS.some(id => id.startsWith('find')));
});

test('an LED wall: each piece in its place with its number, name and size, and it is not in the menu', () => {
  const g = P.wall([{ name: 'Left', x: 0, y: 0, w: 0.25, h: 1, pw: 480, ph: 1080 }, { name: 'Right', x: 0.75, y: 0, w: 0.25, h: 0.5, pw: 480, ph: 540 }]);
  assert.deepStrictEqual(g.rects.slice(1).map(r => [r.x, r.y, r.w, r.h]), [[0, 0, 480, 1080], [1440, 0, 480, 540]]);
  assert.deepStrictEqual(g.texts.map(t => t.text), ['1', 'Left', '480 × 1080', '2', 'Right', '480 × 540']);
  assert.strictEqual(P.clean('wall'), 'wall');
  assert.ok(!P.IDS.includes('wall'));
  assert.deepStrictEqual(P.wall(null).texts, []);
});
