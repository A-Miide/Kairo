'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');

// The quick editor's changes to the slides themselves (split, add, undo), without a page: the field is its words.
const ctx = vm.createContext({ window: {}, console, setTimeout: () => 0, document: { addEventListener() {}, getElementById: () => null }, localStorage: { getItem: () => null, setItem() {} },
  DEFAULT_LINES_PER_SLIDE: 2, saveService() {}, renderSidebar() {}, refreshAfterSlideEdit() {}, holdLiveSlideEdit() {} });
const read = (f) => fs.readFileSync(`${__dirname}/${f}`, 'utf8');
ctx.KairoKeyedList = require('./keyed_list.js');
for (const f of ['pp_boxes.js', 'service_slides_model.js']) vm.runInContext(read(f), ctx);
vm.runInContext(`${read('service_flow_view.js')};Object.assign(globalThis, { slidesFor, reshape, undoReshape, splitSlide, addSlideAfter, joinSlideWithPrevious, commitSlideText, keepingSlideDesigns });`, ctx);
const plain = (v) => JSON.parse(JSON.stringify(v));
const words = (item) => plain(ctx.slidesFor(item).map((s) => s.text));
const field = (text) => ({ innerText: text, dataset: { startWords: text } });
const split = (item, i, before) => { const s = ctx.slidesFor(item)[i]; return ctx.reshape(item, i, () => ctx.splitSlide(item, i, s, field(s.text), before)); };
const add = (item, i) => ctx.reshape(item, i, () => ctx.addSlideAfter(item, i, ctx.slidesFor(item)[i]));
const song = () => ({ id: 's', type: 'song', title: 'T', linesPerSlide: 2, blocks: [{ label: 'Verse 1', lines: ['one two', 'three', 'four', 'five'] }, { label: 'Chorus', lines: ['six'] }] });

test('a deck slide splits in the middle of a line and both halves keep its look', () => {
  const item = { id: 'd', type: 'slides', blocks: [{ label: 'Slide 1', text: 'Faith comes by hearing', themeId: 'red' }, { label: 'Slide 2', text: 'End' }] };
  split(item, 0, 'Faith comes ');
  assert.deepEqual(words(item), ['Faith comes', 'by hearing', 'End']);
  assert.deepEqual(plain(item.blocks.map((b) => b.themeId || null)), ['red', 'red', null]);
  assert.ok(ctx.undoReshape(item));
  assert.deepEqual(words(item), ['Faith comes by hearing', 'End']);
});

test('split at the very start does nothing; at the very end it gives an empty slide', () => {
  const item = { id: 'd', type: 'slides', blocks: [{ label: 'Slide 1', text: 'Faith' }] };
  assert.equal(split(item, 0, ''), false);
  split(item, 0, 'Faith');
  assert.deepEqual(words(item), ['Faith', '']);
});

test('a lyric line splits at the caret', () => {
  const item = song();
  split(item, 0, 'one ');
  assert.deepEqual(words(item), ['one', 'two\nthree', 'four\nfive', 'six']);
});

test('a slide added to a song shows at once, right after the one it was added from, and keeps the words typed in it', () => {
  const item = song();
  add(item, 0);
  assert.deepEqual(words(item), ['one two\nthree', '', 'four\nfive', 'six']);
  ctx.commitSlideText(item, null, ctx.slidesFor(item)[1], 'new words');
  assert.deepEqual(words(item), ['one two\nthree', 'new words', 'four\nfive', 'six']);
  assert.equal(item.blocks[1].open, undefined);
  assert.deepEqual(plain(item.blocks.map((b) => b.label)), ['Verse 1', 'Verse 3', 'Verse 1', 'Chorus']);
});

test('a step is not undone once the slides changed after it', () => {
  const item = song();
  add(item, 0);
  ctx.commitSlideText(item, null, ctx.slidesFor(item)[1], 'typed since');
  assert.equal(ctx.undoReshape(item), false);
  assert.equal(words(item)[1], 'typed since');
});

test('a song slide keeps its own theme and design when slides before it change', () => {
  const item = { ...song(), slideThemes: { 2: 'blue' }, slideStyles: { 0: { verse: { size: 9 } }, 2: { verse: { size: 5 } } } };
  split(item, 0, 'one two');   // adds an empty slide after the first line's words
  const at = () => words(item).indexOf('six');
  assert.equal(item.slideThemes[at()], 'blue');
  assert.deepEqual(plain(item.slideStyles[at()]), { verse: { size: 5 } });
  ctx.undoReshape(item);
  assert.deepEqual(plain([item.slideThemes, item.slideStyles[0]]), [{ 2: 'blue' }, { verse: { size: 9 } }]);
  ctx.keepingSlideDesigns(item, () => { item.blocks[0].lines.splice(0, 2); });
  assert.deepEqual(plain(item.slideThemes), { 1: 'blue' }, 'a deleted slide takes its own look with it, not its neighbour’s');
  assert.deepEqual(plain(item.slideStyles), { 1: { verse: { size: 5 } } });
});
