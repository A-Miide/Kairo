'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');

// The slides model with the page's own pieces it leans on.
const ctx = vm.createContext({ window: {}, console, setTimeout, document: { addEventListener() {} }, localStorage: { getItem: () => null, setItem() {} }, DEFAULT_LINES_PER_SLIDE: 2, liveSlideOf: () => -1 });
let n = 0;
ctx.uid = (p) => `${p}-${++n}`;
ctx.looks = [
  { id: 'red', layers: [{ id: 'canvas', type: 'background', color: 'red' }, { id: 'v', type: 'text', binding: 'verse', color: 'white', font: { family: 'Inter', weight: 700 } }] },
  { id: 'blue', layers: [{ id: 'canvas', type: 'background', color: 'blue' }, { id: 'v', type: 'text', binding: 'verse', color: 'black', font: { family: 'Inter', weight: 700 } }] },
];
vm.runInContext(fs.readFileSync(`${__dirname}/pp_boxes.js`, 'utf8'), ctx);
vm.runInContext(fs.readFileSync(`${__dirname}/service_slides_model.js`, 'utf8') + ';Object.assign(globalThis, { setLinesPerSlide, linesPerSlideValue, slidesFor, shortOf, pictureWithShort, saveThemedScene, themedSceneOf });', ctx);
const flow = fs.readFileSync(`${__dirname}/service_flow_view.js`, 'utf8');
vm.runInContext(flow.slice(flow.indexOf('function sceneBlockWithText'), flow.indexOf('function commitSlideText')), ctx);
const plain = (v) => JSON.parse(JSON.stringify(v));

const imported = (text, i = 1) => ({ label: `Slide ${i}`, text, canvasSize: { w: 1920, h: 1080 }, layers: [
  { id: 'bg', type: 'background', color: 'wine' },
  { id: `t${i}`, type: 'text', imported: true, binding: 'custom', customText: text, color: 'gold', font: { family: 'Georgia' }, pos: { x: 1, y: 1, w: 9, h: 9 } },
] });

test('cutting an imported deck into shorter slides keeps its design, and 0 puts it back', () => {
  const item = { type: 'slides', blocks: [imported('a\nb\nc\nd'), imported('e', 2), { label: 'Picture', image: 'x.jpg' }] };
  ctx.setLinesPerSlide(item, 2);
  assert.equal(item.type, 'slides');
  assert.equal(ctx.linesPerSlideValue(item), 2);
  assert.deepEqual(plain(item.blocks.map((b) => b.text ?? null)), ['a\nb', 'c\nd', 'e', null]);
  assert.deepEqual(plain(item.blocks[1].layers.map((l) => [l.color, l.customText ?? null])), [['wine', null], ['gold', 'c\nd']]);
  ctx.setLinesPerSlide(item, 1);
  assert.deepEqual(plain(item.blocks.map((b) => b.text ?? null)), ['a', 'b', 'c', 'd', 'e', null], 'cut again from the whole slides');
  ctx.setLinesPerSlide(item, 0);
  assert.equal(ctx.linesPerSlideValue(item), 0);
  assert.deepEqual(plain(item.blocks), [imported('a\nb\nc\nd'), imported('e', 2), { label: 'Picture', image: 'x.jpg' }]);
});

test('a deck of plain words still becomes a song and back', () => {
  const item = { type: 'slides', blocks: [{ label: 'One', text: 'a\nb\nc' }] };
  ctx.setLinesPerSlide(item, 2);
  assert.equal(item.type, 'song');
  ctx.setLinesPerSlide(item, 0);
  assert.deepEqual(plain(item), { type: 'slides', blocks: [{ label: 'One', text: 'a\nb\nc' }] });
});

test('an imported slide in a theme is edited as it shows, and another theme still applies', () => {
  const item = { type: 'slides', themeId: 'red', blocks: [imported('a')] };
  const b = item.blocks[0];
  const shown = plain(ctx.slidesFor(item)[0].layers);
  assert.deepEqual(shown.map((l) => l.color), ['red', 'white']);
  shown[0].color = 'green'; shown[1].customText = 'edited';
  shown.push({ id: 'added', type: 'text', binding: 'custom', customText: 'new box', color: 'pink' });
  ctx.saveThemedScene(item, b, shown);
  assert.deepEqual(plain(ctx.slidesFor(item)[0].layers), shown, 'the change shows');
  assert.equal(b.text, 'edited');
  item.themeId = 'blue';
  assert.deepEqual(plain(ctx.slidesFor(item)[0].layers.map((l) => [l.color, l.customText ?? null])), [['blue', null], ['black', 'edited'], ['black', 'new box']]);
  item.themeId = null;
  assert.deepEqual(plain(ctx.slidesFor(item)[0].layers.map((l) => l.color)), ['wine', 'gold', 'pink'], 'the imported design comes back');
});

test('a line too long for one row has a slide to itself on two rows, in songs added since', () => {
  const lines = ['Is anyone worthy? Is anyone whole?', 'Is anyone able to break the seal and open the scroll?', 'The Lion of Judah', 'Who conquered the grave'];
  const song = (more) => ({ type: 'song', title: 'x', linesPerSlide: 2, blocks: [{ label: 'Chorus', lines }], ...more });
  assert.deepEqual(plain(ctx.slidesFor(song()).map((s) => s.lines.length)), [2, 2], 'a song already set up keeps its slides');
  const slides = plain(ctx.slidesFor(song({ longAlone: true })));
  assert.deepEqual(slides.map((s) => [s.lineStart, s.lineEnd]), [[0, 1], [1, 2], [2, 4]]);
  assert.equal(slides[1].text, lines[1], 'the words keep their own line');
  assert.equal(slides[1].rows, 'Is anyone able to break the\nseal and open the scroll?');
  assert.ok(slides.every((s) => (s.rows || s.text).split('\n').length <= 2));
});

test('a slide\'s short version stays with it, and a picture with one is sent as layers while it stays a picture', () => {
  ctx.window.KairoServiceLogic = require('./service_logic.js');
  Object.assign(ctx, { DESIGN_W: 1920, DESIGN_H: 1080 });
  const item = { type: 'slides', blocks: [{ label: 'One', text: 'a' }, { label: 'Two', image: 'x.jpg', short: ' Come along ' }] };
  assert.deepEqual([ctx.shortOf(item, 0), plain(ctx.shortOf(item, 1))], [null, { __short: 'Come along' }]);
  assert.deepEqual(plain(ctx.pictureWithShort(item, 1).layers.map((l) => l.type)), ['background', 'image']);
  assert.equal(ctx.slidesFor(item)[1].image, 'x.jpg');
  assert.equal(item.blocks[1].layers, undefined);
  item.blocks.reverse();
  assert.equal(ctx.shortOf(item, 0).__short, 'Come along');
  assert.equal(ctx.shortOf({ type: 'song', blocks: item.blocks }, 0), null);
});

test('imported words set to 2 lines never show more than 2 rows, and keep the parts they name', () => {
  ctx.window.KairoSongLookup = require('./song_lookup.js');
  const imports = fs.readFileSync(`${__dirname}/service_import.js`, 'utf8');
  vm.runInContext(imports.slice(imports.indexOf('function importedInLines'), imports.indexOf('// ProPresenter\'s own source images')), ctx);
  const rows = (item) => plain(ctx.slidesFor(item)).map((s) => (s.rows || s.text).split('\n').length);
  const long = 'A line with a good many more words in it than one row holds', prose = `${long}, and then it keeps on going well past the end of a second row, until the thought is done.`;
  for (const lines of [['a', 'b', 'c', 'd'], [long, long], [prose, 'a', prose]]) {
    const item = { title: 'x', ...ctx.importedInLines([{ label: 'Slide 1', lines, own: lines }], 2) };
    assert.ok(rows(item).every((r) => r <= 2), JSON.stringify(rows(item)));
    assert.equal(plain(item.blocks).flatMap((b) => b.lines).join(' '), lines.join(' '), 'no word is lost');
    assert.ok(plain(ctx.slidesFor(item)).every((s) => s.lines.every((l) => l.length <= 90)));
  }
  const part = (label, own, more) => ({ label, section: true, own, lines: own, ...(more && { more }) });
  const song = ctx.importedInLines([part('Verse 1', ['a', 'b', 'c', 'd']), part('Verse 1', ['e'], true), part('Chorus x2', ['f']), { label: 'Slide 4', lines: ['g'] }, { label: 'Slide 5', lines: ['h'] }], 2);
  assert.deepEqual(plain(song.blocks), [{ label: 'Verse 1', lines: ['a', 'b', 'c', 'd', 'e'] }, { label: 'Chorus x2', lines: ['f'] }, { label: '', lines: ['g', 'h'] }]);
  // …and Lines per slide typed later cuts by rows too, on a song and on a designed deck.
  const old = { type: 'song', title: 'x', linesPerSlide: 4, blocks: [{ label: 'Chorus', lines: [long, long] }] };
  ctx.setLinesPerSlide(old, 2);
  assert.deepEqual(rows(old), [2, 2]);
  const deck = { type: 'slides', blocks: [imported(`${long}\n${long}\na\nb`)] };
  ctx.setLinesPerSlide(deck, 2);
  assert.deepEqual(plain(deck.blocks.map((b) => b.text)), [long, long, 'a\nb']);
});
