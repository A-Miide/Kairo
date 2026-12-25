'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');

// The quick editor's changes to the slides themselves (split, add, undo), without a page: the field is its words.
const ctx = vm.createContext({ window: {}, console, setTimeout: () => 0, document: { addEventListener() {}, getElementById: () => null }, localStorage: { getItem: () => null, setItem() {} },
  DEFAULT_LINES_PER_SLIDE: 2, saveService() {}, renderSidebar() {}, renderFullEdit() {}, refreshAfterSlideEdit() {}, holdLiveSlideEdit() {},
  live: -1, liveSlideOf: () => ctx.live, moveLiveTo: (item, i) => { if (i >= 0) ctx.live = i; } });
const read = (f) => fs.readFileSync(`${__dirname}/${f}`, 'utf8');
ctx.KairoKeyedList = require('./keyed_list.js');
for (const f of ['pp_boxes.js', 'service_slides_model.js']) vm.runInContext(read(f), ctx);
vm.runInContext(`${read('service_flow_view.js')};Object.assign(globalThis, { slidesFor, reshape, undoReshape, splitSlide, addSlideAfter, joinSlideWithPrevious, commitSlideText, reorderFlowSlide, keepingSlideDesigns, splitSlideInto, setLinesPerSlide });`, ctx);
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

test('a slide that is too full becomes several in its own look; a song breaks between its lines', () => {
  const deck = { id: 'd', type: 'slides', blocks: [{ label: 'Slide 1', text: 'a b c', themeId: 'red' }, { label: 'Slide 2', text: 'End' }] };
  ctx.splitSlideInto(deck, 0, ctx.slidesFor(deck)[0], ['a', 'b', 'c']);
  assert.deepEqual(words(deck), ['a', 'b', 'c', 'End']);
  assert.deepEqual(plain(deck.blocks.map((b) => b.themeId || null)), ['red', 'red', 'red', null]);
  const s = { ...song(), linesPerSlide: 0 };
  ctx.splitSlideInto(s, 0, ctx.slidesFor(s)[0], ['one two', 'three\nfour', 'five']);
  assert.deepEqual(words(s), ['one two', 'three\nfour', 'five', 'six']);
});

vm.runInContext(`${read('service_quick_edit.js').match(/function newSlideGap[\s\S]*?\n}\n/)[0]}${read('service_quick_edit.js').match(/function slideEndIn[\s\S]*?\n}\n/)[0]};Object.assign(globalThis, { newSlideGap, slideEndIn });`, ctx);
const typedAt = (text) => { const at = text.indexOf('|'), v = text.replace('|', ''), g = ctx.newSlideGap(v, at), out = v.slice(0, g.from) + g.text + v.slice(g.to); return `${out.slice(0, g.caret)}|${out.slice(g.caret)}`; };
test('a new slide in the text view: cut at the caret, opened between two slides, or added at the end', () => {
  assert.equal(typedAt('one| two'), 'one\n\n|two');
  assert.equal(typedAt('one|\n\ntwo'), 'one\n\n|\n\ntwo');
  assert.equal(typedAt('one|'), 'one\n\n|');
  assert.equal(typedAt('one\n|two'), 'one\n\n|two');
  assert.equal(typedAt('one\n\n|two'), 'one\n\n|\n\ntwo');
  assert.equal(ctx.slideEndIn('one\ntwo\n\nthree', 1), 7);
  assert.equal(ctx.slideEndIn('one', 1), 3);
});

const paste = (item, i, text) => ctx.commitSlideText(item, i, ctx.slidesFor(item)[i], text);
test('a song edits as a deck does: pasted words stay on their slide and the others stay as they were', () => {
  const item = { ...song(), linesPerSlide: undefined };
  paste(item, 1, 'a\nb\nc\n\nd');
  assert.deepEqual(words(item), ['one two\nthree', 'a\nb\nc\n\nd', 'six']);
  paste(item, 0, 'x\ny\nz');
  assert.deepEqual(words(item), ['x\ny\nz', 'a\nb\nc\n\nd', 'six']);
  paste(item, 1, '');
  assert.deepEqual(words(item), ['x\ny\nz', '', 'six'], 'emptied, it keeps its place');
  paste(item, 1, 'back');
  assert.deepEqual(plain(ctx.slidesFor(item).map((s) => [s.label, s.text])), [['Verse 1 · 1', 'x\ny\nz'], ['Verse 1 · 2', 'back'], ['Chorus', 'six']]);
  ctx.setLinesPerSlide(item, 0);
  assert.equal(item.type, 'song');
  assert.equal(words(item).length, 3, 'already as made by hand');
  ctx.setLinesPerSlide(item, 1);
  assert.deepEqual(words(item), ['x', 'y', 'z', 'back', 'six'], 'a number cuts it afresh');
});
test('a song splits, joins and undoes like a deck, whatever Lines per slide was', () => {
  const item = song();
  split(item, 0, 'one two\n');
  assert.deepEqual(words(item), ['one two', 'three', 'four\nfive', 'six']);
  assert.ok(ctx.undoReshape(item));
  assert.deepEqual(words(item), ['one two\nthree', 'four\nfive', 'six']);
  assert.ok(ctx.joinSlideWithPrevious(item, 1, ctx.slidesFor(item)[1], 'four\nfive'));
  assert.deepEqual(words(item), ['one two\nthree\nfour\nfive', 'six']);
});

test('the slide on screen stays the live one when slides are added, taken out, moved, split or joined', () => {
  const deck = () => ({ id: 'd', type: 'slides', blocks: ['', '', 'a b', 'c', 'c', 'd'].map((text, i) => (text ? { label: text, text } : { label: '', text, image: `p${i}` })) });
  const after = (live, change, item = deck()) => { ctx.live = live; change(item); const at = ctx.live; ctx.live = -1; return at; };
  assert.equal(after(5, (it) => ctx.keepingSlideDesigns(it, () => { it.blocks.splice(1, 1); })), 4, 'a slide before it is deleted');
  assert.equal(after(1, (it) => ctx.keepingSlideDesigns(it, () => { it.blocks.splice(0, 0, { text: 'new' }); })), 2, 'one is added before it');
  assert.equal(after(1, (it) => ctx.keepingSlideDesigns(it, () => { it.blocks.push({ text: 'new' }); })), 1);
  assert.equal(after(3, (it) => ctx.keepingSlideDesigns(it, () => { it.blocks.splice(0, 1); })), 2, 'of two with the same words, the right one');
  assert.equal(after(3, (it) => split(it, 2, 'a')), 4, 'one before it is split');
  assert.equal(after(2, (it) => split(it, 2, 'a')), 2, 'split itself, its first half');
  assert.equal(after(5, (it) => ctx.reshape(it, 5, () => (ctx.joinSlideWithPrevious(it, 5, ctx.slidesFor(it)[5]) ? [4, 0] : null))), 4, 'joined to the one before');
  assert.equal(after(5, (it) => { split(it, 2, 'a'); ctx.undoReshape(it); }), 5, 'and back');
  assert.equal(after(5, (it) => ctx.reorderFlowSlide(it, 0, 5, true)), 4, 'another is dragged past it');
  assert.equal(after(0, (it) => ctx.reorderFlowSlide(it, 0, 5, true)), 5, 'it is dragged itself');
  assert.equal(after(2, (it) => split(it, 0, 'one two'), { ...song(), linesPerSlide: 1 }), 3, 'a song too');
});
