// Reading a PDF's words back into paragraphs (src/pdf_read.js), from pieces of text at places on a page as PDF.js gives them.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('./pdf_read.js');
const S = require('./sermon_slides.js');

// Lines ([text, { x, y, h, bold }]) as a page; a letter is half as wide as it is tall.
const page = (lines, size = { width: 612, height: 792 }) => ({ ...size, items: lines.map(([str, o = {}]) => { const h = o.h || 12; return { str, x: o.x ?? 72, y: o.y, w: str.length * h * 0.5, h, bold: !!o.bold }; }) });
const texts = (...pages) => R.paragraphsOf(pages).map(p => p.text);
const full = 'Every believer will walk through a valley at some point in this life, yes';   // fills the line

test('a line that ran out of room goes on into the next; one that stopped short does not', () => {
  assert.deepEqual(texts(page([[full, { y: 700 }], ['and the Shepherd walks with us.', { y: 686 }], ['Keep walking.', { y: 672 }]])),
    [`${full} and the Shepherd walks with us.`, 'Keep walking.']);
});

test('a paragraph runs on over the page', () => {
  assert.deepEqual(texts(page([[full, { y: 100 }]]), page([['and the Shepherd walks with us.', { y: 700 }]])), [`${full} and the Shepherd walks with us.`]);
});

test('page numbers and repeated headings are left out, a repeated heading kept once', () => {
  const one = (n) => page([['Winter Conference', { y: 760 }], [`Words of page ${n}.`, { y: 500 }], [`Page ${n} of 2`, { y: 30 }]]);
  assert.deepEqual(texts(one(1), one(2)), ['Winter Conference', 'Words of page 1.', 'Words of page 2.']);
});

test('headings at the top of a page that differ only in their number are kept', () => {
  assert.deepEqual(texts(page([['Point 1', { y: 760 }], ['Abide.', { y: 500 }]]), page([['Point 2', { y: 760 }], ['Grow.', { y: 500 }]])), ['Point 1', 'Abide.', 'Point 2', 'Grow.']);
  assert.deepEqual(texts(...[1, 2].map(n => page([[`Grace – page ${n}`, { y: 760 }], [`Words ${n}.`, { y: 500 }]]))), ['Grace – page 1', 'Words 1.', 'Words 2.']);
});

test('symbol-font bullets and joined letters read as they look', () => {
  const lines = R.linesOf(page([['\uF0B7', { x: 72, y: 700 }], ['Bring the ﬁrst fruits', { x: 90, y: 700 }], ['o', { x: 72, y: 680 }], ['Believe', { x: 90, y: 680 }]]));
  assert.deepEqual(lines.map(l => l.text), ['• Bring the first fruits', '• Believe']);
});

test('a scripture reference cut at the end of a line is put back together', () => {
  assert.deepEqual(texts(page([['• He leads us beside the still waters – Ps. 23:2/ Matt.', { y: 700 }], ['11:28.', { x: 90, y: 686 }], [full, { y: 660 }]])),
    ['• He leads us beside the still waters – Ps. 23:2/ Matt. 11:28.', full]);
});

test('points whose bullets were drawn are the list; the verses typed under them are not', () => {
  const paras = R.paragraphsOf([page([
    ['The Good Shepherd', { y: 740, h: 20, bold: true }],
    ['He knows His sheep (John 10:14)', { x: 108, y: 700 }], ['John 10:14', { x: 108, y: 680 }], ['14 I am the good shepherd.', { x: 108, y: 660 }],
    ['He lays down His life (John 10:11)', { x: 108, y: 640 }],
    [full, { y: 600 }],
  ])]);
  assert.deepEqual(paras.filter(p => p.text.startsWith('• ')).map(p => p.text), ['• He knows His sheep (John 10:14)', '• He lays down His life (John 10:11)']);
});

test('a numbered outline becomes the same sermon deck its text would', () => {
  const lines = ['Rooted in Christ', '1. We draw life from Him (John 15:5)', '2. We grow together (Ephesians 2:21-22)', '3. We give thanks (1 Thessalonians 5:18)'];
  const deck = (o) => S.build(o, {}).map(b => [b.gen.label || b.gen.kind, b.gen.lines.join(' / '), b.gen.refs.join('; ')]);
  assert.deepEqual(deck(S.readParagraphs(R.paragraphsOf([page(lines.map((t, i) => [t, { y: 700 - i * 20 }]))]))), deck(S.readNotes(lines.join('\n'))));
});

test('a page with no words has no paragraphs', () => assert.deepEqual(R.paragraphsOf([page([])]), []));
