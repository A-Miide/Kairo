'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const KairoKeyedList = require('./keyed_list.js');
const { draw } = KairoKeyedList;

// The few parts of an element the list uses, counting what is moved.
function host(...els) {
  const h = { children: [], moves: 0 };
  h.insertBefore = (el, before) => {
    h.moves++;
    if (el.parent) el.remove();
    h.children.splice(before ? h.children.indexOf(before) : h.children.length, 0, el);
    el.parent = h;
  };
  els.forEach(el => h.insertBefore(el, null));
  h.moves = 0;
  return h;
}
const element = (name) => {
  const el = { name, remove() { el.parent.children.splice(el.parent.children.indexOf(el), 1); el.parent = null; } };
  return el;
};
const items = Object.fromEntries('abcdef'.split('').map(id => [id, { id, words: id }]));
let made = [];
const entry = (item, extra = {}) => ({ id: item.id, of: item, key: item.words, make: (was, spare) => { made.push({ id: item.id, was, spare: [...spare] }); return element(item.id); }, ...extra });
const show = (h, ids) => { made = []; h.moves = 0; return draw(h, [...ids].map(id => entry(items[id]))); };
const order = (h) => h.children.map(el => el.name).join('');

test('the same list again draws nothing and moves nothing', () => {
  const h = host();
  const first = show(h, 'abc');
  assert.equal(made.length, 3);
  const again = show(h, 'abc');
  assert.equal(made.length, 0);
  assert.equal(h.moves, 0);
  assert.deepEqual(again.map((el, i) => el === first[i]), [true, true, true]);
});

test('one entry changed: only its element is drawn, from the one it had', () => {
  const h = host();
  const [a, b, c] = show(h, 'abc');
  items.b.words = 'new';
  const now = show(h, 'abc');
  items.b.words = 'b';
  assert.deepEqual(made.map(m => [m.id, m.was]), [['b', b]]);
  assert.equal(now[0], a); assert.equal(now[2], c);
  assert.notEqual(now[1], b);
  assert.equal(order(h), 'abc');
});

test('a removed entry goes and the others are not moved', () => {
  const h = host();
  show(h, 'abcd');
  show(h, 'bcd');
  assert.equal(order(h), 'bcd');
  assert.equal(made.length + h.moves, 0);
});

test('an added or moved entry lands in its place, the rest keep their elements', () => {
  const h = host();
  const [a, b, c] = show(h, 'abc');
  show(h, 'adbc');
  assert.equal(order(h), 'adbc');
  assert.deepEqual(made.map(m => m.id), ['d']);
  assert.equal(h.moves, 1);
  const back = show(h, 'cdab');
  assert.equal(order(h), 'cdab');
  assert.equal(made.length, 0);
  assert.deepEqual([back[0], back[2], back[3]], [c, a, b]);
});

test('another object under the same id is drawn again: what the old element does belongs to the old one', () => {
  const h = host();
  const [a] = show(h, 'a');
  made = [];
  const [now] = draw(h, [entry({ ...items.a })]);
  assert.notEqual(now, a);
  assert.equal(order(h), 'a');
});

test('what the list did not draw is cleared away (the empty note)', () => {
  const h = host(element('note'));
  show(h, 'ab');
  assert.equal(order(h), 'ab');
  show(h, '');
  assert.equal(order(h), '');
});

test('make is offered the elements about to go, and never one that stays', () => {
  const h = host();
  const [a, b] = show(h, 'ab');
  show(h, 'bc');
  assert.deepEqual(made[0].spare, [a]);
  assert.ok(!made[0].spare.includes(b));
  assert.equal(made[0].was, null);
});

test('two entries with one id both show', () => {
  const h = host();
  show(h, 'aa');
  show(h, 'aa');
  assert.equal(order(h), 'aa');
});

test('a picture kept inside a slide is told apart without being copied whole', () => {
  const pic = (c) => `data:image/png;base64,${'abcdefgh'.repeat(50000)}${c}`;
  assert.ok(KairoKeyedList.text({ src: pic('x') }).length < 500);
  assert.notEqual(KairoKeyedList.text({ src: pic('x') }), KairoKeyedList.text({ src: pic('y') }));
  const words = 'w'.repeat(5000);
  assert.ok(KairoKeyedList.text({ words }).includes(words), 'long words are compared in full');
  const was = { a: [{ t: 'one' }] }, kept = KairoKeyedList.copy(was);
  was.a[0].t = 'two';
  assert.equal(kept.a[0].t, 'one');
});
