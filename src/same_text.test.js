// Tests for src/same_text.js: a text's new look offered to the texts on other slides that looked the same.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const T = require('./same_text.js');

const text = (id, more = {}, font = {}) => ({ id, type: 'text', visible: true, customText: `Words of ${id}`, color: '#FFFFFF', pos: { x: 60, y: 100, w: 1800, h: 700 }, font: { family: 'Lora', size: 96, weight: 400, ...font }, ...more });
const title = (id) => text(id, { pos: { x: 60, y: 10, w: 1800, h: 120 } }, { family: 'Anton', size: 135 });

test('a new font, size or weight goes to the texts that looked the same, whatever their ids, and to no others', () => {
  const change = T.changes([title('a1'), text('a2')], [title('a1'), text('a2', {}, { size: 80, weight: 700 })]);
  assert.deepEqual(change.map(c => [c.id, c.props]), [['a2', { font: { size: 80, weight: 700 } }]]);
  const other = [title('b1'), text('b2', { color: '#ffffff' }, { lineHeight: 1.4 }), text('b3', {}, { size: 60 }), text('b4', { color: '#ff0000' }), text('b5', { visible: false })];
  assert.equal(T.matches(other, change), true);
  assert.equal(T.matches([title('c1'), { id: 'p', type: 'image' }], change), false);
  T.put(other, change);
  assert.deepEqual(other.map(l => [l.font.size, l.font.weight]), [[135, 400], [80, 700], [60, 400], [96, 400], [96, 400]]);
  assert.deepEqual([other[1].customText, other[1].font.lineHeight], ['Words of b2', 1.4], 'its own words and line spacing stay');
});
test('words alone are no change of look, a size dragged in steps is one change, and one put back is none', () => {
  assert.deepEqual(T.changes([text('a')], [text('a', { customText: 'Other words' })]), []);
  const first = T.changes([text('a')], [text('a', {}, { size: 90 })]);
  const second = T.changes([text('a', {}, { size: 90 })], [text('a', {}, { size: 70 })], first);
  assert.deepEqual([second[0].was.font.size, second[0].props], [96, { font: { size: 70 } }]);
  assert.deepEqual(T.changes([text('a', {}, { size: 70 })], [text('a')], second), []);
});
test('a moved box goes only to a text in the same place; a colour or font taken away is taken away there too', () => {
  const to = { x: 0, y: 0, w: 900, h: 400 }, moved = T.changes([text('a')], [text('a', { pos: to })]);
  assert.deepEqual([T.matches([text('b')], moved), T.matches([text('b', { pos: { x: 5, y: 5, w: 10, h: 10 } })], moved)], [true, false]);
  const both = T.changes([text('a', {}, { ps: 'Lora-Regular' })], [text('a', { pos: to, color: '#00ff00' }, { family: 'Inter' })]);
  const [near, far] = T.put([text('b', {}, { ps: 'Lora-Regular' }), text('c', { pos: { x: 5, y: 5, w: 10, h: 10 } }, { ps: 'Lora-Regular' })], both);
  assert.deepEqual([near.pos, near.color, near.font], [to, '#00ff00', { family: 'Inter', size: 96, weight: 400 }]);
  assert.deepEqual([far.pos.x, far.color, far.font.family], [5, '#00ff00', 'Inter']);
});
test('line and letter spacing changed on one slide go to the texts that looked the same, whatever spacing they had', () => {
  const change = T.changes([text('a', {}, { lineHeight: 1.2 })], [text('a', {}, { lineHeight: 1.6, letterSpacing: 3 })]);
  assert.deepEqual(change[0].props, { font: { lineHeight: 1.6, letterSpacing: 3 } });
  const [near, other] = T.put([text('b', {}, { lineHeight: 1 }), title('c')], change);
  assert.deepEqual([near.font.lineHeight, near.font.letterSpacing, near.font.size], [1.6, 3, 96]);
  assert.equal(other.font.lineHeight, undefined);
});
test('a deck that fits its words slide by slide: the same text at another size takes the change and keeps its size', () => {
  const body = (id, size, more = {}) => text(id, { name: 'Body', ...more }, { size });
  const spaced = T.changes([title('a1'), body('a', 96)], [title('a1'), { ...body('a', 96), font: { ...body('a', 96).font, lineHeight: 1.4 } }]);
  for (const size of [76, 90, 110]) assert.deepEqual(T.put([title('b1'), body('b', size)], spaced).map(l => [l.font.size, l.font.lineHeight]), [[135, undefined], [size, 1.4]]);
  const smaller = T.changes([body('a', 96)], [body('a', 80)]);
  assert.deepEqual([T.matches([body('b', 96)], smaller), T.matches([body('b', 100)], smaller)], [true, false], 'a new size goes only where the old one was');
});
test('a heading or a small line in the same font is not the body, and one written with another name for its font is still it', () => {
  const at = { x: 60, y: 10, w: 1800, h: 120 }, slide = (s) => [text(`h${s}`, { pos: at }, { size: 135 }), text(`b${s}`, {}, { size: 96 })];
  const [a1, a2] = slide('a'), change = T.changes([a1, a2], [a1, { ...a2, color: '#00ff00' }]);
  assert.equal(T.matches([text('h', { pos: at }, { size: 135 })], change), false);
  assert.equal(T.matches([text('t', { pos: { x: 60, y: 1000, w: 300, h: 40 } }, { size: 60 })], change), false);
  const named = T.changes([text('a', {}, { ps: 'Lora-Regular' })], [text('a', { align: 'left' }, { ps: 'Lora-Regular' })]);
  assert.equal(T.matches([text('b', {}, { family: 'Lora-Regular', ps: 'Lora-Regular' })], named), true);
});
