'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');

// The quick editor's changes to the slides themselves (split, add, undo), without a page: the field is its words.
const ctx = vm.createContext({ window: {}, console, setTimeout: () => 0, document: { addEventListener() {}, getElementById: () => null, querySelector: () => null }, localStorage: { getItem: () => null, setItem() {} },
  DEFAULT_LINES_PER_SLIDE: 2, saveService() {}, renderSidebar() {}, renderFullEdit() {}, refreshAfterSlideEdit() {}, holdLiveSlideEdit() {},
  live: -1, liveSlideOf: () => ctx.live, moveLiveTo: (item, i) => { if (i >= 0) ctx.live = i; } });
const read = (f) => fs.readFileSync(`${__dirname}/${f}`, 'utf8');
ctx.KairoKeyedList = require('./keyed_list.js');
const state = read('service_state.js');
vm.runInContext(state.slice(state.indexOf('const slideDeletions = [];'), state.indexOf('function bulkDeleteSlides')), ctx);
for (const f of ['pp_boxes.js', 'service_slides_model.js']) vm.runInContext(read(f), ctx);
vm.runInContext(`${read('service_flow_view.js')}\n${read('service_words_page.js')};Object.assign(globalThis, { slidesFor, reshape, undoReshape, splitSlide, addSlideAfter, joinSlideWithPrevious, commitSlideText, reorderFlowSlide, keepingSlideDesigns, cutSlide, splitSlideInto, setLinesPerSlide, undoSlides, changeSlides, recordSlideDeletion, moveSlideTo, replaceWords, blockWithParts, pickedWords, followDesign });`, ctx);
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

// The pencil on a slide's card: its cut is undone with the deleted slides' ⌘Z, which is service_state.js's.
test('a slide cut from its card comes back whole, unless it was changed since', () => {
  const deck = { id: 'd', type: 'slides', blocks: [{ label: 'Slide 1', text: 'One. Two.', themeId: 'red' }, { label: 'Slide 2', text: 'End' }] };
  const sent = [];
  Object.assign(ctx, { playlists: [{ items: [deck] }], clearSlideSelection() {}, holdLiveSlideEdit: (id, i) => sent.push(i) });
  ctx.window.KairoLiveEdit = { commit() {} };
  vm.runInContext(`${read('service_card_edit.js')};Object.assign(globalThis, { cutFromCard, undoSlideDelete, canUndoSlideDelete, slideUndoName });`, ctx);
  ctx.cutFromCard(deck, 0, ['One.', 'Two.']);
  assert.deepEqual(words(deck), ['One.', 'Two.', 'End']);
  assert.equal(deck.blocks[1].themeId, 'red');
  assert.equal(ctx.slideUndoName(), 'Undo split');
  ctx.undoSlideDelete();
  assert.deepEqual(words(deck), ['One. Two.', 'End']);
  assert.deepEqual(sent, [0, 0], 'the screen follows the cut and its undo');
  ctx.cutFromCard(deck, 0, ['One.', 'Two.']);
  deck.blocks[1].text = 'Two, typed on.';
  ctx.undoSlideDelete();
  assert.deepEqual(words(deck), ['One.', 'Two, typed on.', 'End']);
});

test('joining song slides keeps every line, in a section and across two', () => {
  const join = (item, i) => ctx.reshape(item, i, () => (ctx.joinSlideWithPrevious(item, i, ctx.slidesFor(item)[i]) ? [i - 1, 0] : null));
  const one = song();
  join(one, 1);
  assert.deepEqual(words(one), ['one two\nthree\nfour\nfive', 'six']);
  assert.ok(ctx.undoReshape(one));
  assert.deepEqual(words(one), ['one two\nthree', 'four\nfive', 'six']);
  const two = song();
  join(two, 2);
  assert.deepEqual(words(two), ['one two\nthree', 'four\nfive\nsix']);
  assert.deepEqual(plain(two.blocks.map((b) => b.label)), ['Verse 1']);
});

test('a slide from another program joins into the design above, and one without a box for words is left alone', () => {
  const box = (id, words) => ({ id, type: 'text', binding: 'custom', customText: words, imported: {}, pos: { x: 0, y: 0, w: 800, h: 400 } });
  const item = { id: 'd', type: 'slides', blocks: [{ text: 'one', layers: [box('a', 'one')] }, { text: 'two', layers: [box('b', 'two')] }, { image: 'x.png', text: '' }] };
  assert.ok(ctx.joinSlideWithPrevious(item, 1, ctx.slidesFor(item)[1]));
  assert.equal(item.blocks[0].layers[0].customText, 'one\ntwo');
  assert.equal(item.blocks[0].layers[0].id, 'a');
  assert.equal(ctx.joinSlideWithPrevious(item, 1, ctx.slidesFor(item)[1]), false);
  assert.equal(item.blocks.length, 2);
});

test('words written to one text of a slide stay out of the others', () => {
  const box = (id, words) => ({ id, type: 'text', binding: 'custom', customText: words, imported: {}, pos: { x: 0, y: 0, w: 800, h: 400 } });
  const block = { text: 'He healed me', layers: [box('head', 'Praise'), box('words', 'He healed me')] };
  const head = ctx.blockWithParts(block, { head: 'Testimonies of the week' });
  assert.deepEqual(plain(head.layers.map((l) => l.customText)), ['Testimonies of the week', 'He healed me']);
  assert.equal(head.text, 'He healed me');
  const both = ctx.blockWithParts(block, { '': 'He did', head: 'Praise God' });
  assert.deepEqual(plain(both.layers.map((l) => l.customText)), ['Praise God', 'He did']);
  assert.deepEqual(plain(block.layers.map((l) => l.customText)), ['Praise', 'He healed me'], 'the slide it came from is untouched');
});

test('a new slide after an imported one types into the same box, not into another empty one', () => {
  const box = { id: 'words', type: 'text', binding: 'custom', customText: 'Call to worship', imported: {}, pos: { x: 0, y: 0, w: 800, h: 400 } };
  const number = { id: 'number', type: 'pp', binding: 'none', pos: { x: 0, y: 0, w: 200, h: 200 }, text: { font: { family: 'Didot' }, paragraphs: [{ runs: [] }] } };
  const item = { id: 'd', type: 'slides', blocks: [{ text: 'Call to worship', layers: [number, box] }] };
  add(item, 0);
  item.blocks[1] = ctx.blockWithParts(item.blocks[1], { '': 'brand new' });
  assert.deepEqual(plain(item.blocks[1].layers.map((l) => [l.id, l.type, l.customText ?? null])), [['number', 'pp', null], ['words', 'text', 'brand new']]);
});

// A page of texts as the browser keeps them: one text node in each, and a selection from one place to another.
function pageOf(slides) {
  const texts = slides.flatMap((parts, i) => parts.map(([key, words]) => {
    const node = { nodeType: 3, data: words, get length() { return this.data.length; } };
    const text = { dataset: { layer: key, startWords: words }, firstChild: node, lastChild: node, childNodes: [node], closest: () => ({ dataset: { slide: String(i) } }),
      contains: (n) => n === text || n === node, get innerText() { return node.data; }, set textContent(w) { node.data = w; } };
    return text;
  }));
  const page = { contains: () => true, querySelectorAll: (q) => { const i = /data-slide="(\d+)"/.exec(q); return i ? texts.filter((t) => t.closest().dataset.slide === i[1]) : texts; } };
  return { page, texts };
}
function select(t, from, to) {
  const at = (n) => t.texts.findIndex((x) => x.contains(n));
  const range = { startContainer: from[0], startOffset: from[1], endContainer: to[0], endOffset: to[1], intersectsNode: (x) => t.texts.indexOf(x) >= at(range.startContainer) && t.texts.indexOf(x) <= at(range.endContainer) };
  const sel = { rangeCount: 1, isCollapsed: false, anchorNode: from[0], getRangeAt: () => range,
    setBaseAndExtent: (a, i, b, j) => Object.assign(range, { startContainer: a, startOffset: i, endContainer: b, endOffset: j }) };
  Object.assign(ctx.window, { getSelection: () => sel });
  Object.assign(ctx, { Node: { TEXT_NODE: 3 } });
  ctx.document.createRange = () => ({ selectNodeContents() {}, setEnd(n, i) { this.end = [n, i]; }, cloneContents() { return { childNodes: [{ nodeType: 3, data: this.end[0].nodeType === 3 ? this.end[0].data.slice(0, this.end[1]) : '' }] }; } });
  return range;
}

test('three clicks on a text type over that text only, and in place', () => {
  const t = pageOf([[['ss-label', 'Point 1 of 3'], ['', 'Faith comes by hearing'], ['ss-refs', 'Romans 10:17']]]);
  const range = select(t, [t.texts[1].firstChild, 0], [t.texts[2], 0]);   // the browser ends at the start of the next text
  const picked = ctx.pickedWords(t.page);
  assert.equal(picked.across, false, 'typing stays with the browser: the slide is not taken apart and drawn again');
  assert.deepEqual([range.startContainer === t.texts[1].firstChild, range.startOffset, range.endContainer === t.texts[1].firstChild, range.endOffset], [true, 0, true, 22]);
});

test('words picked over two texts are still taken as both', () => {
  const t = pageOf([[['', 'Faith comes by hearing'], ['ss-refs', 'Romans 10:17']]]);
  select(t, [t.texts[0].firstChild, 6], [t.texts[1].firstChild, 6]);
  const picked = ctx.pickedWords(t.page);
  assert.equal(picked.across, true);
  assert.deepEqual([picked.from.at, picked.to.at], [6, 6]);
});

test('a text the design writes from the words says what the slide says, once they are changed', () => {
  const box = (id, words) => ({ id, type: 'text', binding: 'custom', customText: words, imported: {}, pos: { x: 0, y: 0, w: 800, h: 400 } });
  const item = { id: 'd', type: 'slides', blocks: [{ text: 'Hearing brings faith', layers: [box('words', 'Hearing brings faith'), box('big', 'Brings')] }] };
  const t = pageOf([[['', 'Hearing brings faith'], ['big', 'Hearing']]]);
  select(t, [t.texts[0].firstChild, 0], [t.texts[0].firstChild, 0]);
  Object.assign(t.texts[0].firstChild, { parentElement: t.texts[0] });
  const was = ctx.document.querySelector, byId = ctx.document.getElementById;
  ctx.document.querySelector = () => t.page; ctx.document.getElementById = () => t.page;
  ctx.window.getSelection().focusNode = t.texts[0];
  ctx.slideLook = (_, s) => ({ layers: s.layers });
  ctx.KairoNumbered = require('./numbered_slide.js');
  try { ctx.followDesign(item, 0); } finally { ctx.document.querySelector = was; ctx.document.getElementById = byId; }
  assert.deepEqual(t.texts.map((x) => x.innerText), ['Hearing brings faith', 'Brings']);
  assert.equal(t.texts[1].dataset.startWords, 'Brings', 'and it does not count as typed');
});

test('slides moved, duplicated and added are undone one by one, with the words changed before and between them', () => {
  const deck = { id: 'u', type: 'slides', blocks: ['A one', 'B', 'C'].map((text, i) => ({ label: `Slide ${i + 1}`, text })) };
  Object.assign(ctx, { playlists: [{ items: [deck] }], clearSlideSelection() {} });
  const seen = [words(deck)], step = (change) => { change(); seen.push(words(deck)); };
  step(() => split(deck, 0, 'A '));
  step(() => ctx.reorderFlowSlide(deck, 0, 2, true));
  step(() => ctx.changeSlides(deck, 'Undo duplicate', (b) => b.splice(1, 0, { ...b[0] }), (b) => b.splice(1, 1)));
  step(() => split(deck, 4, ''));
  step(() => add(deck, 4));
  step(() => ctx.moveSlideTo(deck, 3, 0));
  const kept = seen.filter((w, i) => !i || w.join('|') !== seen[i - 1].join('|'));
  assert.deepEqual(kept[2], ['one', 'B', 'A', 'C']);
  for (kept.pop(); kept.length; ) {
    assert.ok(ctx.undoSlides(deck));
    assert.deepEqual(words(deck), kept.pop());
  }
  assert.equal(ctx.undoSlides(deck), false, 'nothing left');
});

test('a slide dropped where it was is no step', () => {
  const deck = { id: 'n', type: 'slides', blocks: [{ text: 'A' }, { text: 'B' }] };
  ctx.playlists = [{ items: [deck] }];
  ctx.reorderFlowSlide(deck, 0, 1, false);
  assert.equal(ctx.undoSlides(deck), false);
});
