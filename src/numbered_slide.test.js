'use strict';
const test = require('node:test');
const assert = require('node:assert');
const N = require('./numbered_slide.js');

// Every letter half as wide as the size, capitals 70 high.
N.measureWith((text) => ({ w: text.length * 50, left: 0, right: text.length * 50, up: 70, down: 0, over: 90, under: 20 }));

const three = (text, reference, opts) => { const { number, heading, words } = N.partsOf(text, reference, opts); return [number, heading, words]; };
const text = (id, binding, pos, size, more) => ({ id, type: 'text', binding, visible: true, pos, font: { family: 'X', size, weight: 600, lineHeight: 1.12, letterSpacing: 0 }, color: '#ffffff', align: 'left', valign: 'top', ...more });
const LOOK = { id: 'n', layers: [
  { id: 'bg', type: 'background', visible: true, fill: 'solid', color: '#000000' },
  text('number', 'number', { x: 84, y: 250, w: 560, h: 580 }, 580, { numeral: { style: 'column', stop: true } }),
  text('heading', 'heading', { x: 714, y: 84, w: 1122, h: 120 }, 104, { noNumber: { dx: -630, dw: 630 } }),
  { id: 'line', type: 'background', visible: true, showWith: 'heading', fill: 'solid', color: '#ffffff', pos: { x: 714, y: 210, w: 1122, h: 4 }, noNumber: { dx: -630, dw: 630 } },
  text('words', 'verse', { x: 714, y: 224, w: 1122, h: 772 }, 210, { fitLines: 5, noNumber: { dx: -630, dw: 630 }, noHeading: { dy: -140, dh: 140 } }),
] };
const on = (p, id) => p.look.layers.find(l => l.id === id);
const LONG = 'Then were the king’s scribes called at that time in the third month, and it was written according to all that Mordecai commanded unto the Jews, and to the lieutenants, and the deputies and rulers of the provinces. '.repeat(2).trim();

test('a pasted point: its number, its heading and its words', () => {
  for (const start of ['1. Grace comes first\n', '1) Grace comes first\n', '1.\nGrace comes first\n', '1\nGrace comes first\n']) assert.deepEqual(three(start + 'We love because he first loved us.'), ['1', 'Grace comes first', 'We love because he first loved us.'], start);
  assert.deepEqual(three('12. Give thanks always'), ['12', '', 'Give thanks always']);
  assert.deepEqual(three('3\nGive thanks always'), ['3', '', 'Give thanks always']);
  assert.deepEqual(three('Grace comes first\n\nWe love him.'), ['', 'Grace comes first', 'We love him.']);
});

test('nothing is made up: no number, a list, a date, a lyric', () => {
  assert.deepEqual(three('Give thanks always'), ['', '', 'Give thanks always']);
  assert.deepEqual(three('3 ways to pray'), ['', '', '3 ways to pray']);
  assert.deepEqual(three('2026 is the year'), ['', '', '2026 is the year']);
  assert.deepEqual(three('1. Pray\n2. Fast\n3. Give'), ['', '', '1. Pray\n2. Fast\n3. Give']);
  assert.deepEqual(three('Amazing grace, how sweet the sound\nThat saved a wretch like me'), ['', '', 'Amazing grace, how sweet the sound\nThat saved a wretch like me']);
  assert.deepEqual(three('Amazing grace\nhow sweet the sound that saved a wretch like me', '', { song: true }), ['', '', 'Amazing grace\nhow sweet the sound that saved a wretch like me']);
  assert.deepEqual(three('1. Grace\nWe love him', '', { song: true }), ['1', 'Grace', 'We love him']);
  assert.deepEqual(three(''), ['', '', '']);
});

test('a Bible verse fills all three', () => {
  assert.deepEqual(three('Jesus wept.', 'John 11:35'), ['35', 'John 11', 'Jesus wept.']);
  assert.deepEqual(three('Thy word is a lamp', 'Psalms 119:105 (KJV)'), ['105', 'Psalm 119', 'Thy word is a lamp']);
  assert.deepEqual(three('For God hath not', '2 Timothy 1:7'), ['7', '2 Timothy 1', 'For God hath not']);
  assert.deepEqual(three('Two verses', 'John 3:16-17'), ['', 'John 3:16-17', 'Two verses']);
  assert.deepEqual(three('Our notes', 'Sunday notes'), ['', '', 'Our notes']);
});

test('one part changed leaves the others', () => {
  assert.deepEqual(three(N.withPart('1. Grace\nWe love him', 'words', 'He loved us')), ['1', 'Grace', 'He loved us']);
  assert.deepEqual(three(N.withPart('1. Grace\nWe love him', 'heading', 'Mercy')), ['1', 'Mercy', 'We love him']);
  assert.deepEqual(three(N.withPart('1. Grace\nWe love him', 'number', '2')), ['2', 'Grace', 'We love him']);
  assert.deepEqual(three(N.withPart('1. Grace\nWe love him', 'number', '')), ['', 'Grace', 'We love him']);
});

test('a theme without the parts is left as it is', () => {
  const look = { layers: [text('words', 'verse', { x: 0, y: 0, w: 900, h: 500 }, 80)] };
  assert.equal(N.prepare(look, { verse: '1. Grace\nWe love him' }), null);
  assert.equal(N.split(look, 'a', {}), null);
  assert.equal(N.pagesOf(look, { verse: LONG }), 1);
});

test('each part is drawn in its place, and an absent one gives its room away', () => {
  const all = N.prepare(LOOK, { verse: '1. Grace\nWe love because he first loved us.' });
  assert.equal(on(all, 'number').customText, '1.');
  assert.equal(on(all, 'heading').customText, 'Grace');
  assert.equal(all.verse.replace(/\n/g, ' '), 'We love because he first loved us.');
  assert.ok(on(all, 'line') && on(all, 'words').pos.x === 714);
  const bare = N.prepare(LOOK, { verse: 'We love because he first loved us.' });
  assert.deepEqual(['number', 'heading', 'line'].map(id => on(bare, id)), [undefined, undefined, undefined]);
  assert.equal(on(bare, 'words').pos.x, 84);
  assert.ok(on(bare, 'words').pos.y < on(all, 'words').pos.y);
  assert.ok(on(bare, 'words').pos.w > on(all, 'words').pos.w + 600);
});

test('no word is lost, broken or run past its box', () => {
  for (const verse of ['Jesus wept.', 'Bring 1,000 at 3:16 (see “Luke”).', LONG, 'one\ntwo\nthree']) {
    const p = N.prepare(LOOK, { verse, reference: 'Esther 8:9' }), shown = Array.from({ length: p.pages }, (_, n) => N.prepare(LOOK, { verse, reference: 'Esther 8:9' }, { __part: n }).verse);
    assert.equal(shown.join(' ').replace(/\s+/g, ' '), verse.replace(/\s+/g, ' '));
    const w = on(p, 'words');
    for (const line of shown.join('\n').split('\n')) assert.ok(line.length * 0.5 * w.font.size <= w.pos.w, line);
    for (const page of shown) assert.ok(page.split('\n').length <= 5);
  }
});

test('a long verse goes up in parts; a long slide stays whole and says it is too long', () => {
  assert.ok(N.pagesOf(LOOK, { verse: LONG, reference: 'Esther 8:9' }) > 1);
  assert.notEqual(N.prepare(LOOK, { verse: LONG, reference: 'Esther 8:9' }, { __part: 1 }).verse, N.prepare(LOOK, { verse: LONG, reference: 'Esther 8:9' }).verse);
  const slide = N.prepare(LOOK, { verse: '1. Grace\n' + LONG });
  assert.equal(slide.pages, 1);
  assert.ok(slide.over);
  assert.equal(slide.verse.replace(/\s+/g, ' '), LONG);
});

test('the rest moves on with its number and heading', () => {
  for (const [head, number, heading] of [['4. Grace\n', '4', 'Grace'], ['4. ', '4', ''], ['Grace\n\n', '', 'Grace'], ['', '', '']]) {
    const pieces = N.split(LOOK, head + LONG, {});
    assert.ok(pieces.length > 1);
    for (const p of pieces) { assert.deepEqual(three(p).slice(0, 2), [number, heading]); assert.equal(N.prepare(LOOK, { verse: p }).over, false); }
    assert.equal(pieces.map(p => N.partsOf(p).words).join(' '), LONG);
  }
  assert.deepEqual(N.split(LOOK, '4. Grace\nShort words', {}), ['4. Grace\nShort words']);
});

test("the slide's own place, size and colour win", () => {
  const style = { words: { pos: { x: 100, y: 500, w: 900, h: 400 }, color: '#ff0000' }, number: { color: '#00ff00' }, heading: { visible: false } };
  const p = N.prepare(LOOK, { verse: '1. Grace\nWe love him' }, style);
  assert.equal(on(p, 'words').pos.x, 100);
  assert.equal(p.style.words.color, '#ff0000');
  assert.equal(p.style.words.pos, undefined);
  assert.equal(on(p, 'number').color, '#00ff00');
  assert.equal(p.style.heading.visible, false);
});

test('a number in a box with no height has the size of its font', () => {
  const at = (more) => on(N.prepare({ layers: [text('number', 'number', { x: 100, y: 200, w: 900 }, 80, more)] }, { verse: '1. Grace\nWe love him.' }), 'number');
  assert.equal(at().font.size, 80);
  assert.ok(at().pos.h > 0 && at().pos.y >= 190 && at().pos.y < 230);
  assert.ok(at({ align: 'right' }).pos.x > at().pos.x);
});
