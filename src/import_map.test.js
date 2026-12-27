// "What goes where" in the import step (import_map.js).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rowsOf, guess, wordsFor, fillSlide } = require('./import_map.js');

const text = (id, name, binding, y, h = 100, more) => ({ id, name, type: 'text', binding, visible: true, pos: { x: 0, y, w: 1000, h }, ...more });
const look = { id: 'mine', layers: [{ id: 'bg', type: 'background' }, { id: 'line', type: 'shape' }, text('d', 'Date', 'custom', 900), text('w', 'Words', 'verse', 300, 500), text('h', 'Heading', 'heading', 50, 100, { boundByName: true })] };
const slides = [{ label: 'Slide 1', lines: ['Youth night', 'Games', 'Food', 'Friday'] }, { label: 'Slide 2', lines: ['Choir', 'All welcome', 'Monday'] }];

test('a theme with more than words and a reference lists its layers by name, top to bottom', () => {
  assert.deepEqual(rowsOf(look).map((r) => [r.name, r.main]), [['Heading', false], ['Words', true], ['Date', false]]);
  assert.deepEqual(rowsOf({ layers: [text('w', 'Words', 'verse', 0), text('r', 'Reference', 'reference', 5)] }), [], 'nothing to match');
  assert.deepEqual(rowsOf({ layers: [text('n', 'Number', 'number', 0), text('w', 'Words', 'verse', 0), text('c', 'More', 'custom', 0)] }), [], 'a numbered theme fills itself');
  assert.deepEqual(rowsOf({ layers: [text('t', 'Countdown', 'timer', 0), text('a', 'Heading', 'custom', 0), text('b', 'Line', 'custom', 5)] }), [], 'nor does a countdown');
  assert.deepEqual(rowsOf(null), []);
});

test('each layer gets its lines, and every line lands once', () => {
  const rows = rowsOf(look), map = guess(rows, slides);
  assert.deepEqual(map, { w: { from: 'rest' }, h: { from: 'first' }, d: { from: 'last' } });
  assert.deepEqual(wordsFor(slides[0], rows, map), { words: { h: 'Youth night', w: 'Games\nFood', d: 'Friday' }, left: '' });
  assert.deepEqual(wordsFor({ lines: ['Only this'] }, rows, map).words, { h: 'Only this', w: '', d: '' }, 'one line is not shown twice');
  assert.deepEqual(guess(rows, [{ lines: ['a', 'b'] }]).d, { from: 'none' }, 'too few lines for a third layer');
  assert.equal(wordsFor(slides[0], rows, { h: { from: 'first' } }).left, 'Games\nFood\nFriday', 'lines no layer takes are told');
});

test('a line that starts with a layer\'s name goes to it, wherever it stands', () => {
  const rows = rowsOf(look), named = [{ lines: ['date: Friday 7:30 PM', 'Youth night', 'Games'] }];
  const map = guess(rows, named);
  assert.equal(map.d.from, 'named');
  assert.deepEqual(wordsFor(named[0], rows, map).words, { d: 'Friday 7:30 PM', h: 'Youth night', w: 'Games' });
});

test('the part name, the same words on every slide, and the theme\'s own', () => {
  const rows = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C', own: 'WELCOME' }], map = { a: { from: 'part' }, b: { from: 'same', text: ' Sunday ' }, c: { from: 'own' } };
  assert.deepEqual(wordsFor({ label: 'Chorus x2 · 1', lines: [] }, rows, map).words, { a: 'Chorus x2', b: 'Sunday', c: 'WELCOME' });
  assert.equal(wordsFor({ label: 'Slide 3', lines: [] }, rows, map).words.a, '');
});

test('a filled slide keeps the theme\'s design and is edited like an imported one', () => {
  const rows = rowsOf(look), b = fillSlide(slides[0], look, rows, guess(rows, slides));
  assert.equal(b.text, 'Games\nFood');
  assert.equal(b.themed.id, 'mine');
  assert.deepEqual(b.themed.layers.map((l) => l.id), look.layers.map((l) => l.id), 'in the theme\'s order');
  assert.deepEqual(b.layers.map((l) => l.id), ['bg', 'd', 'w', 'h']);
  assert.deepEqual(b.layers.filter((l) => l.type === 'text').map((l) => [l.binding, l.imported, l.customText, !!l.main]), [['custom', true, 'Friday', false], ['custom', true, 'Games\nFood', true], ['custom', true, 'Youth night', false]]);
  assert.equal(look.layers[3].customText, undefined, 'the theme itself is left alone');
});
