// Tests for src/look_layer.js, the one description of a look layer that the output, the previews
// and imported elements all draw from. It leans on three plain browser scripts, so all four run here in one sandbox.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sandbox = { window: {} };
vm.createContext(sandbox);
const common = fs.readFileSync(path.join(__dirname, 'client_common.js'), 'utf8');
// client_common.js talks to the page as it loads; only its rules about full-screen backgrounds are needed.
const rules = common.slice(common.indexOf('function layerAsShown('), common.indexOf('function lookHasNoBackdrop('))
  + common.slice(common.indexOf('function isFullScreenFill(')).split('\n}\n')[0] + '\n}';
for (const code of ['color_utils.js', 'layer_geometry.js', 'look_layer.js'].map(f => fs.readFileSync(path.join(__dirname, f), 'utf8')).concat(rules)) vm.runInContext(code, sandbox);
const { describe, slideLayers, hasVerse, placeOf, boxCss, zoneShadowCss } = sandbox.window.KairoLookLayer;
const plain = (o) => JSON.parse(JSON.stringify(o));

const FONT = { family: 'Manrope', size: 80, weight: 700, italic: false, lineHeight: 1.2, letterSpacing: 0, transform: 'none' };
const text = (o) => ({ id: 't', type: 'text', binding: 'verse', visible: true, color: '#ffffff', opacity: 100, align: 'center', font: FONT,
  shadow: { enabled: false, color: '#000000', opacity: 50, x: 1, y: 2, blur: 3 }, pos: { x: 192, y: 108, w: 960, h: 540 }, ...o });
const shape = (o) => ({ id: 's', type: 'background', visible: true, fill: 'solid', color: '#ff0000', opacity: 50, pos: { x: 0, y: 0, w: 480, h: 270 }, ...o });
const picture = (o) => ({ id: 'p', type: 'image', visible: true, src: 'a.jpg', pos: { x: 0, y: 0, w: 960, h: 540 }, ...o });

test('a box is percentages of the design, and one with no height is as tall as its words', () => {
  assert.deepEqual(plain(boxCss({ x: 192, y: 108, w: 960, h: 540 })), { left: '10%', top: '10%', width: '50%', right: 'auto', bottom: 'auto', height: '50%' });
  assert.equal('height' in describe(text({ pos: { x: 0, y: 0, w: 960, h: 0 } })).box, false);
  assert.equal(describe(picture({ pos: { x: 0, y: 0, w: 960, h: 0 } })).box.height, '0%');
});

test('a layer that is off, by the theme or by the slide, is not on the slide', () => {
  assert.equal(describe(text({ visible: false })), null);
  for (const layer of [text(), shape(), { id: 'm', type: 'motion', visible: true, graphic: {} }]) {
    assert.equal(describe(layer, { style: { [layer.id]: { visible: false } } }), null);
  }
});

test('a band made for words waits for words, where it is known whether there are any', () => {
  const band = shape({ showWith: 'words' });
  assert.equal(describe(band, { words: false }), null);
  assert.ok(describe(band, { words: true }));
  assert.ok(describe(band));
});

test('a caption waits for its verse, and a reference with no verse layer never waits', () => {
  const waits = (o, slide) => describe(text(o), slide).waiting;
  assert.equal(waits({ binding: 'reference' }, { hasVerse: true, verse: ' ' }), true);
  assert.equal(waits({ binding: 'verse_translated' }, { hasVerse: true, verse: '' }), true);
  assert.equal(waits({ binding: 'reference' }, { hasVerse: true, verse: 'Jesus wept' }), false);
  assert.equal(waits({ binding: 'reference' }, { hasVerse: false, verse: '' }), false);
  assert.equal(waits({ binding: 'custom' }, { hasVerse: true, verse: '' }), false);
  assert.equal(describe({ id: 'e', type: 'pp', binding: 'reference', visible: true }, { hasVerse: true, verse: '' }).waiting, true);
  assert.equal(hasVerse([text({ visible: false })]), false);
  assert.equal(hasVerse([{ type: 'pp', binding: 'verse' }]), true);
});

test('a slide has its own layers on top, in its own order, over the background it was given', () => {
  const look = { layers: [shape({ id: 'bg', pos: undefined }), text({ id: 'v' })] };
  const ids = (style) => slideLayers(look, style).map(l => l.id);
  assert.deepEqual(plain(ids()), ['bg', 'v']);
  assert.deepEqual(plain(ids({ __customLayers: [text({ id: 'own' })] })), ['bg', 'v', 'own']);
  assert.deepEqual(plain(ids({ __customLayers: [text({ id: 'own' })], __layerOrder: ['own', 'v'] })), ['own', 'v', 'bg']);
  assert.deepEqual(plain(ids({ bgMedia: { src: 'x.jpg' } })), ['__bg-media', 'v']);
});

test('a turn and an opacity: 0 to 100 for a layer, 0 to 1 for an imported element', () => {
  assert.equal(describe(picture({ rotation: 20, opacity: 60 })).rotate, 'rotate(20deg)');
  assert.equal(describe(picture({ opacity: 60 })).opacity, 0.6);
  assert.equal(describe(picture()).opacity, 1);
  assert.equal(describe(shape({ rotation: 25 })).rotate, 'rotate(25deg)');
  assert.equal(placeOf({ type: 'pp', opacity: 0.7 }).opacity, 0.7);
  assert.equal(placeOf({ type: 'pp' }).opacity, 1);
});

test('a picture: its fit, the slide\'s own over the theme\'s, and a video told from a still', () => {
  const p = describe(picture({ fit: 'fill' })).picture;
  assert.deepEqual([p.fit, p.size, p.video, p.radius], ['fill', '100% 100%', false, 0]);
  assert.equal(describe(picture()).picture.fit, 'contain');
  assert.equal(describe({ ...picture(), type: 'image-cycle', sources: ['b.jpg'] }).picture.fit, 'cover');
  assert.equal(describe(picture({ src: 'clip.mp4' })).picture.video, true);
  const moved = describe(picture(), { style: { p: { fit: 'cover', radius: 9, pos: { x: 960, y: 0, w: 960, h: 540 } } } });
  assert.deepEqual([moved.picture.size, moved.picture.radius, moved.box.left], ['cover', 9, '50%']);
});

test('a fill: its colour at its opacity, and a picture faded as a whole', () => {
  assert.equal(describe(shape()).fill.background, 'rgba(255,0,0,0.50)');
  const pic = describe(shape({ fill: 'image', src: 'backgrounds/aurora.jpg' })).fill;
  assert.equal(pic.opacity, 0.5);
  assert.match(pic.background, /backgrounds\/aurora\.jpg/);
  assert.match(describe(shape({ fill: 'image', src: 'backgrounds/aurora.jpg' }), { small: true }).fill.background, /thumbs\/aurora\.jpg/);
  assert.equal(describe(shape(), { style: { s: { color: '#00ff00', opacity: 100 } } }).fill.background, 'rgba(0,255,0,1.00)');
  assert.equal(describe(shape({ fill: 'blur' })).fill.blurred, true);
});

test('nothing painted: a see-through canvas is clear, a shape with no fill is only invisible', () => {
  const canvas = shape({ fill: 'transparent', pos: undefined });
  assert.deepEqual([describe(canvas).fill.background, describe(canvas).fill.clear], [null, true]);
  assert.deepEqual([describe(shape({ fill: 'transparent' })).fill.background, describe(shape({ fill: 'transparent' })).fill.clear], [null, false]);
  assert.equal(describe(shape({ fill: 'none', pos: undefined })).fill.clear, false);
  // With the canvas clear, a full-screen background is not painted either, but a smaller shape is.
  const look = { layers: [{ ...canvas, id: 'c' }] };
  assert.equal(describe(shape({ pos: { x: 0, y: 0, w: 1920, h: 1080 } }), { look }).fill.background, null);
  assert.ok(describe(shape(), { look }).fill.background);
});

test('text: a slide\'s change to one setting keeps the rest of the theme\'s', () => {
  const t = describe(text({ outline: { enabled: true, width: 4, color: '#111111' } }), { style: { t: { font: { size: 40 }, shadow: { enabled: true, x: 9 }, align: 'left', color: '#00ff00' } } }).text;
  assert.deepEqual([t.font.size, t.font.weight, t.align, t.color.color], [40, 700, 'left', 'rgba(0,255,0,1.00)']);
  assert.match(t.shadowCss(), /9px 2px 3px rgba\(0,0,0,0\.50\)$/);
  assert.match(t.shadowCss(), /^4\.00px 0\.00px 0 #111111/);
  assert.match(t.shadowCss(0.5), /4\.5px 1px 1\.5px rgba\(0,0,0,0\.50\)$/);
  assert.equal(describe(text()).text.shadowCss(), 'none');
});

test('text: a colour set on the slide wins over the theme\'s gradient', () => {
  const layer = text({ colorFill: 'gradient', color2: '#0000ff' });
  assert.equal(describe(layer).text.color.color, 'transparent');
  assert.deepEqual(plain(describe(layer, { style: { t: { color: '#00ff00' } } }).text.color), { color: 'rgba(0,255,0,1.00)' });
});

test('a countdown carries its colours as it runs, at its own opacity', () => {
  assert.deepEqual(plain(describe(text({ binding: 'timer-m', opacity: 20 })).text.states),
    { base: 'rgba(255,255,255,0.20)', warn: 'rgba(255,145,48,0.20)', overtime: 'rgba(237,28,36,0.20)' });
  assert.equal(describe(text({ binding: 'custom' })).text.states, null);
});

test('a layer with no box goes where its layout puts it', () => {
  const at = (layout, o) => plain(describe(text({ pos: undefined, ...o }), { look: { layout } }));
  assert.equal(at('lower-third').box, null);
  assert.deepEqual(at('lower-third').text.place, { left: '0', right: '0', padding: '0 6%', bottom: '14%' });
  assert.equal(at('split-right').text.place.right, '0');
  assert.equal(at('multi-language', { binding: 'verse_translated' }).text.place.right, '0');
  assert.equal(at('multi-language', { binding: 'reference' }).text.place.transform, 'translateY(120%)');
  const canvas = shape({ pos: undefined });
  assert.equal(describe(canvas, { look: { layout: 'lower-third' } }).fill.place.height, '40%');
  assert.equal(describe(canvas, { look: { layout: 'fullscreen' } }).fill.place, null);
});

test('a motion graphic and a zone', () => {
  const motion = { id: 'm', type: 'motion', visible: true, graphic: { kind: 'rings' }, opacity: 50, pos: { x: 0, y: 0, w: 192, h: 108 } };
  const own = describe(motion, { style: { m: { graphic: { kind: 'bar' }, opacity: 20, pos: { x: 960, y: 0, w: 192, h: 108 } } } });
  assert.deepEqual([own.graphic.kind, own.opacity, own.box.left, own.pos.w], ['bar', 0.2, '50%', 192]);
  assert.equal(describe({ id: 'z', type: 'videozone', visible: true, radius: 30 }).radius, 30);
  assert.equal(zoneShadowCss({ frameWidth: 4, shadow: 10 }, 0.5), '0 0 0 2px #ffffff,0 1.5px 5px rgba(0,0,0,0.6)');
  assert.equal(zoneShadowCss({}), '');
});

test('two looks with the same content are the same, whatever order their keys came in', () => {
  const { same } = require('./look_layer.js');
  const a = { id: 'a', layers: [{ id: 'v', pos: { x: 1, y: 2 } }], canvasSize: null };
  assert.ok(same(a, { canvasSize: null, layers: [{ pos: { y: 2, x: 1 }, id: 'v' }], id: 'a' }));
  assert.ok(same(null, null));
  assert.ok(!same(a, null));
  assert.ok(!same(a, { ...a, layers: [{ id: 'v', pos: { x: 1, y: 3 } }] }));
  assert.ok(!same(a, { ...a, layers: [] }));
  assert.ok(!same(a, { ...a, name: 'more' }));
  assert.ok(!same([], {}));
});

test('changes a screen has already made part of a layer are not laid on again', () => {
  const layer = { id: 'v', type: 'text', visible: true, binding: 'verse', font: { size: 45 }, color: '#ffffff', pos: { x: 192, y: 54, w: 1536, h: 324 }, ownIn: true };
  const style = { v: { pos: { x: 200, y: 700, w: 1500, h: 900 }, font: { size: 90 }, rotation: 5, shrink: false } };
  const d = describe(layer, { look: { layers: [layer] }, style, verse: 'words' });
  assert.deepEqual(plain([d.pos, d.text.font.size, d.layer.rotation, d.layer.shrink]), [layer.pos, 45, 5, null]);   // null: no `shrink`
  assert.equal(describe({ ...layer, ownIn: undefined }, { look: { layers: [layer] }, style, verse: 'words' }).text.font.size, 90);
});
