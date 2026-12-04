const test = require('node:test');
const assert = require('node:assert');
const P = require('./test_patterns.js');

test('clean keeps known ids and drops the rest', () => {
  assert.strictEqual(P.clean('grid'), 'grid');
  assert.strictEqual(P.clean('nope'), null);
  assert.strictEqual(P.clean(null), null);
});

test('off or a bad size draws nothing', () => {
  for (const args of [[null, 1920, 1080], ['grid', 0, 1080], ['grid', 'x', 10]]) {
    const p = P.plan(...args);
    assert.strictEqual(p.rects.length + p.lines.length + p.labels.length, 0);
  }
});

test('white and black fill the whole frame', () => {
  const p = P.plan('white', 3840, 2160);
  assert.deepStrictEqual(p.rects, [{ x: 0, y: 0, w: 3840, h: 2160, fill: '#ffffff' }]);
  assert.strictEqual(P.plan('black', 10, 10).rects[0].fill, '#000000');
});

test('bars are eight equal columns that add up to the width', () => {
  const p = P.plan('bars', 1920, 1080);
  assert.strictEqual(p.rects.length, 8);
  assert.ok(Math.abs(p.rects.reduce((s, r) => s + r.w, 0) - 1920) < 1e-9);
  assert.strictEqual(p.labels[0].text, '1920 × 1080');
});

test('grid has a line every 100 px, both diagonals, a frame and the size', () => {
  const p = P.plan('grid', 1920, 1080);
  const verticals = p.lines.filter(l => l.x1 === l.x2 && l.width === 1);
  assert.strictEqual(verticals.length, 20);
  assert.strictEqual(p.lines.filter(l => l.width === 2).length, 2);
  assert.strictEqual(p.lines.filter(l => l.width === 4).length, 4);
  assert.strictEqual(p.labels[0].text, '1920 × 1080');
});

test('tiles number from 1 left to right then down', () => {
  const { cols, rows } = P.tileCounts(1920, 1080);
  assert.deepStrictEqual([cols, rows], [8, 5]);
  const p = P.plan('tiles', 1920, 1080);
  const nums = p.labels.filter(l => /^\d+$/.test(l.text)).map(l => Number(l.text));
  assert.strictEqual(nums.length, 40);
  assert.strictEqual(nums[0], 1);
  assert.strictEqual(nums[39], 40);
});

test('tile counts stay between 2 and 12', () => {
  assert.deepStrictEqual(P.tileCounts(100, 100), { cols: 2, rows: 2 });
  assert.deepStrictEqual(P.tileCounts(16000, 9000), { cols: 12, rows: 12 });
});
