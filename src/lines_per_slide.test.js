'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');

// The slides model with the page's own pieces it leans on.
const ctx = vm.createContext({ window: {}, console, setTimeout, document: { addEventListener() {} }, localStorage: { getItem: () => null, setItem() {} }, DEFAULT_LINES_PER_SLIDE: 2 });
let n = 0;
ctx.uid = (p) => `${p}-${++n}`;
ctx.looks = [
  { id: 'red', layers: [{ id: 'canvas', type: 'background', color: 'red' }, { id: 'v', type: 'text', binding: 'verse', color: 'white', font: { family: 'Inter', weight: 700 } }] },
  { id: 'blue', layers: [{ id: 'canvas', type: 'background', color: 'blue' }, { id: 'v', type: 'text', binding: 'verse', color: 'black', font: { family: 'Inter', weight: 700 } }] },
];
vm.runInContext(fs.readFileSync(`${__dirname}/pp_boxes.js`, 'utf8'), ctx);
vm.runInContext(fs.readFileSync(`${__dirname}/service_slides_model.js`, 'utf8') + ';Object.assign(globalThis, { setLinesPerSlide, linesPerSlideValue, slidesFor, saveThemedScene, themedSceneOf });', ctx);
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
