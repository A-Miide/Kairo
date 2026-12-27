// Tests for src/pp_boxes.js: an imported ProPresenter element as Kairo's own text box.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

globalThis.window = globalThis.window || {};
require('./pp_boxes.js');
const { toKairo, convertItem, mainBox, wordsInEmptyBox, applyEditedLayers } = window.KairoPPBoxes;

const run = (t, extra = {}) => ({ t, font: 'APOLLO-Regular', size: 75, color: [1, 1, 1, 1], ...extra });
const ppBox = (name, pos, paragraphs, extra = {}) => ({
  id: 'pp-' + name, type: 'pp', name, binding: 'custom', visible: true, opacity: 1, rotation: 0, pos,
  fill: { enable: false }, stroke: { enable: false }, feather: { enable: false },
  text: { font: { family: 'APOLLO', name: 'APOLLO-Regular', size: 75 }, paragraph: { align: 'center', lineMult: 1 }, valign: 'middle',
    shadow: { enable: true, angle: 315, offset: 5, radius: 5, opacity: 0.95, color: [0, 0, 0, 1] }, strokeWidth: 0, caps: 'none',
    paragraphs: paragraphs.map(runs => ({ align: 'center', runs })) },
  ...extra,
});

test('a worded element becomes a text box in the same place, with its words and look', () => {
  const ref = ppBox('Reference', { x: 240, y: 905, w: 1440, h: 154 }, [[], [run('Ezk. 37: 12')], []]);
  const [box] = toKairo(ref, { w: 1920, h: 1080 });
  assert.equal(box.type, 'text');
  assert.equal(box.binding, 'custom');
  assert.equal(box.customText, 'Ezk. 37: 12', 'empty lines around the words are left out');
  assert.deepEqual(box.pos, { x: 240, y: 905, w: 1440, h: 154 });
  assert.equal(box.font.ps, 'APOLLO-Regular');
  assert.equal(box.font.size, 75);
  assert.equal(box.align, 'center');
  assert.equal(box.valign, 'middle');
  assert.equal(box.color, '#ffffff');
  assert.equal(box.shadow.enabled, true);
  assert.equal(box.shadow.y > 0, true, 'a shadow at 315° falls below the words');
  assert.equal(box.imported.layer, ref, 'the element as imported is kept, for export');
});

test('an element without words, and one that draws a box, keep their shape', () => {
  const bg = ppBox('Shape', { x: 0, y: 0, w: 1920, h: 1080 }, [[]], { binding: 'none' });
  assert.equal(toKairo(bg), null);
  const boxed = ppBox('Boxed', { x: 100, y: 100, w: 400, h: 100 }, [[run('Hello')]], { fill: { enable: true, color: [0, 0, 1, 1] } });
  const out = toKairo(boxed);
  assert.deepEqual(out.map(l => l.type), ['pp', 'text']);
  assert.equal(out[0].text.paragraphs.length, 0, 'the shape keeps no words of its own');
});

test('a deck converts once, and its slide words are its main box', () => {
  const item = { type: 'slides', blocks: [{ canvasSize: { w: 1920, h: 1080 }, text: 'PRAYER 4\n\nEzk. 37: 12\nFather, let every form of grave', layers: [
    ppBox('Shape', { x: 0, y: 0, w: 1920, h: 1080 }, [[]], { binding: 'none' }),
    ppBox('Text', { x: 64, y: 16, w: 1792, h: 132 }, [[run('PRAYER 4', { size: 135 })]]),
    ppBox('Reference', { x: 240, y: 905, w: 1440, h: 154 }, [[run('Ezk. 37: 12')]]),
    ppBox('Text and verse', { x: 35, y: 50, w: 1850, h: 767 }, [[run('Father, let every form of grave', { size: 100 })], [run('holding your people hostage be opened')]]),
  ] }] };
  assert.equal(convertItem(item), true);
  assert.equal(convertItem(item), false, 'a second load changes nothing');
  const b = item.blocks[0];
  assert.deepEqual(b.layers.map(l => l.type), ['pp', 'text', 'text', 'text']);
  assert.equal(mainBox(b.layers).name, 'Text and verse');
  assert.equal(b.text, 'Father, let every form of grave\nholding your people hostage be opened');
  assert.equal(b.layers[1].pos.y, 16, 'the title stays at the top');
  assert.equal(b.layers[2].pos.y, 905, 'the reference stays in the footer');
});

test('a slide saved from the full editor: its main box is the slide\'s words again, even when typed short', () => {
  const words = ppBox('Text and verse', { x: 240, y: 300, w: 1440, h: 400 }, [[run('But nothing validates a revival like the manifestation of signs and wonders')]]);
  const ref = ppBox('Reference', { x: 240, y: 905, w: 1440, h: 154 }, [[run('Ezk. 37: 12')]]);
  const block = { text: 'old', layers: [toKairo(words, { w: 1920, h: 1080 })[0], toKairo(ref, { w: 1920, h: 1080 })[0]].map(l => ({ ...l, imported: true })) };
  const edited = JSON.parse(JSON.stringify(block.layers));
  edited.find(l => l.id === 'pp-Text and verse').customText = 'new';
  applyEditedLayers(block, edited);
  assert.equal(block.text, 'new');
  assert.equal(mainBox(block.layers).id, 'pp-Text and verse', 'still the main box, though the reference is now longer');
});

test('a slide edited in the full editor before the words were tied to its main box is made whole again on load', () => {
  const words = toKairo(ppBox('Text and verse', { x: 240, y: 300, w: 1440, h: 400 }, [[run('new')]]), { w: 1920, h: 1080 })[0];
  const ref = toKairo(ppBox('Reference', { x: 240, y: 905, w: 1440, h: 154 }, [[run('Ezk. 37: 12')]]), { w: 1920, h: 1080 })[0];
  const item = { type: 'slides', blocks: [{ text: 'But nothing validates a revival', layers: [words, ref].map(l => ({ ...l, imported: true })) }] };
  assert.equal(convertItem(item), true);
  assert.equal(item.blocks[0].text, 'new');
  assert.equal(convertItem(item), false, 'once made whole it is left alone');
});

test('words for a blank slide go into its empty box, in the font it was given, and never into its picture', () => {
  const empty = (id, w, fill) => ({ id, type: 'pp', binding: 'none', pos: { x: 0, y: 0, w, h: 1080 }, fill: { enable: fill }, text: { font: { family: 'Orbiga', name: 'Orbiga-Regular', size: 120 }, paragraphs: [{ runs: [] }] } });
  const layers = [{ type: 'background' }, empty('pic', 1920, true), empty('words', 1600, false)];
  const out = wordsInEmptyBox(layers, 'Hello', { w: 1920, h: 1080 });
  assert.equal(out.length, 3);
  assert.equal(out[1], layers[1]);
  assert.deepEqual([out[2].type, out[2].customText, out[2].main, out[2].font.family, out[2].font.size], ['text', 'Hello', true, 'Orbiga', 120]);
  assert.equal(wordsInEmptyBox(layers, '  ', null), null);
  assert.equal(wordsInEmptyBox([{ type: 'background' }], 'Hello', null), null);
});
