// Tests for src/walkthrough.js — where the card goes, and that every step says something short.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const W = require('./walkthrough.js');

const view = { w: 1400, h: 850 }, card = { w: 300, h: 160 };
const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });

test('the card goes right of the ring when it fits, centred on it', () => {
  const p = W.place(box(100, 300, 200, 100), card, view);
  assert.deepStrictEqual(p, { x: 314, y: 270, side: 'right' });
});

test('then left, below, above; and it never leaves the window', () => {
  assert.strictEqual(W.place(box(1100, 300, 280, 100), card, view).side, 'left');
  assert.strictEqual(W.place(box(0, 100, 1400, 200), card, view).side, 'below');
  assert.strictEqual(W.place(box(0, 600, 1400, 200), card, view).side, 'above');
  const over = W.place(box(0, 0, 1400, 850), card, view);
  assert.strictEqual(over.side, 'over');
  assert.ok(over.x >= 12 && over.x + card.w <= view.w - 12 && over.y >= 12 && over.y + card.h <= view.h - 12);
  const top = W.place(box(100, 0, 100, 20), card, view);
  assert.ok(top.y >= 12, 'a ring at the top edge keeps the card inside');
});

test('every walkthrough opens its screen first, and every step is short', () => {
  for (const [id, t] of Object.entries(W.TOURS)) {
    assert.ok(t.steps.length >= 3, id);
    assert.strictEqual(typeof t.steps[0].before, 'function', `${id} opens its screen`);
    t.steps.forEach((s, i) => {
      assert.ok(s.title && s.title.length <= 32, `${id} ${i} title`);
      assert.ok(s.text && s.text.split(/\s+/).length <= 32, `${id} ${i} text is short`);
      assert.strictEqual(typeof s.at, 'function');
    });
  }
});
