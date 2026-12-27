'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
global.window = {};   // layer_geometry.js is a plain browser script
require('./layer_geometry.js');
const F = require('./slide_fit_logic.js');
const wide = (word) => word.length * 55;   // every letter 0.55 of the size
const typed = (id, text, y, h, size, more) => Object.assign({ id, type: 'text', binding: 'custom', customText: text, pos: { x: 100, y, w: 1720, h }, font: { size, lineHeight: 1.2 } }, more);
const words = (n) => Array.from({ length: n }, () => 'kingdom').join(' ');
const band = { name: 'LED', words: { box: { x: 0, y: 0, w: 1, h: 0.3 } } }, plain = { name: 'Projector' };
const slide = (n) => ({ look: { layers: [typed('t', 'Good news', 20, 130, 90), typed('b', words(n), 160, 800, 80)] } });

test('a short slide suits every screen; a long one is told about only where it gets too small', () => {
  assert.deepEqual(F.check(slide(8), [band, plain], wide), []);
  assert.deepEqual(F.check(slide(70), [band, plain], wide).filter(x => x.screen), [{ screen: 'LED', why: 'the design is squeezed into its text area, too small to read' }]);
});
test('a short version settles a slide that is too long for a screen in its own layout, unless it is too long itself', () => {
  const wall = { ...band, short: true }, long = (short) => ({ ...slide(70), style: { __short: short } });
  assert.deepEqual(F.check(long('Good news for you'), [wall, plain], wide).filter(x => x.screen), []);
  assert.deepEqual(F.check(long(words(90)), [wall], wide).filter(x => x.screen), [{ screen: 'LED', why: 'its short version is too long to read there' }]);
});
test('long words alone are not this icon\'s business', () => {
  assert.deepEqual(F.check({ look: { layers: [typed('b', words(330), 0, 1080, 80)] } }, [plain], wide), []);
});
test('text boxes that overlap are told about once, and only when moving them apart is not enough; a ghosted number is not', () => {
  const look = { layers: [typed('t', 'Operation living sacrifice', 0, 130, 90), typed('b', words(110), 0, 1080, 100)] };
  const apart = { layers: [look.layers[0], typed('b', words(40), 0, 1080, 100)] };   // room enough once moved
  assert.deepEqual(F.check({ look: apart }, [plain], wide), []);
  const found = F.check({ look }, [plain, { name: 'NDI' }], wide);
  assert.equal(found.length, 1);
  assert.equal(found[0].screen, null);
  const ghost = { layers: [typed('n', '01', 100, 800, 480, { opacity: 7 }), typed('b', words(6), 300, 400, 80)] };
  assert.deepEqual(F.check({ look: ghost }, [plain], wide), []);
  const script = { layers: [typed('b', words(12), 200, 470, 150), typed('w', 'Welcome', 480, 260, 230, { rotation: -6 }), typed('g', 'Light', 200, 800, 560, { decor: true })] };
  assert.deepEqual(F.check({ look: script }, [plain], wide), [], 'a word set across the others at an angle');
});
test('a small picture the words land on in a screen\'s text area', () => {
  const look = (x) => ({ layers: [{ id: 'p', type: 'image', pos: { x, y: 20, w: 400, h: 300 } }, typed('a', 'Welcome to church', 500, 130, 90), typed('b', words(6), 640, 300, 80)] });
  assert.equal(F.check({ look: look(760) }, [band, plain], wide)[0].screen, 'LED');
  assert.deepEqual(F.check({ look: { layers: look(760).layers.map(l => (l.id === 'p' ? Object.assign({}, l, { pos: { x: 760, y: 700, w: 400, h: 300 } }) : l)) } }, [band], wide).filter(x => x.screen), []);
});
test('a screen of words only leaves a picture slide out', () => {
  const flyer = { look: { layers: [{ id: 'p', type: 'image', src: 'x' }] } };
  assert.deepEqual(F.check(flyer, [plain, { name: 'Captions', textOnly: true }], wide).map(x => x.screen), ['Captions']);
});
test('a wide screen filled edge to edge cuts words near the top; shown whole it does not', () => {
  const strip = { name: 'Strip', w: 3840, h: 1080 };
  assert.deepEqual(F.check(slide(8), [strip], wide), []);
  assert.deepEqual(F.check(slide(8), [Object.assign({ cover: true }, strip)], wide), [{ screen: 'Strip', why: 'its shape cuts off some of the words' }]);
});
test('a verse is measured with its own words and a slide\'s own changes', () => {
  const look = { layers: [{ id: 'v', type: 'text', binding: 'verse', pos: { x: 100, y: 100, w: 1720, h: 800 }, font: { size: 80 } }] };
  assert.deepEqual(F.check({ look, content: { verseText: words(10) } }, [band], wide), []);
  assert.equal(F.check({ look, content: { verseText: words(90) } }, [band], wide).length, 1);
  assert.deepEqual(F.check({ look, style: { v: { visible: false } }, content: { verseText: words(90) } }, [band], wide), []);
});

test('breaks left in the middle of a sentence are taken out, and the ones set on purpose stay', () => {
  const verse = 'Therefore prophesy and say unto\nthem, Thus saith the Lord; I will open your graves, and cause you\nto come up out of your graves.';
  assert.equal(F.flowing(verse), verse.replace(/\n/g, ' '));
  for (const kept of [
    'Father, thank you for this great and wonderful day in your house.\n\nAmen and amen',      // a sentence that ended, a blank line
    'Sunday service at eight in the morning\nBible study on Wednesday at seven\n2 services in all',  // a list
    'Welcome\nto the house of God',                                                            // a few words set by hand
    'all small letters is how this one was made\nand its lines are its own design to keep here', // no capitals to go by
    'With God all things are possible for everyone who will believe:\nfaith comes by hearing',     // a line that opens another
  ]) assert.equal(F.flowing(kept), kept);
  assert.equal(F.flowing('Then the proud waters had gone over our\nsoul.'), 'Then the proud waters had gone over our soul.');
  assert.equal(F.flowing(''), '');
});

test('too many words are split to fit: at a line or a sentence when one is near, else between words', () => {
  const upTo = (n) => (t) => t.length <= n;
  assert.deepEqual(F.splitToFit('short', upTo(20)), ['short']);
  assert.deepEqual(F.splitToFit('God is good. All the time he is', upTo(20)), ['God is good.', 'All the time he is']);
  assert.deepEqual(F.splitToFit('one two three four five six', upTo(10)), ['one two', 'three four', 'five six']);
  assert.deepEqual(F.splitToFit('line one\nline two\nline three', upTo(18), true), ['line one\nline two', 'line three']);
  assert.deepEqual(F.splitToFit('one\ntwo is far too long', upTo(8), true), ['one', 'two is', 'far too', 'long'], 'a song ends at a line if one fits');
  assert.deepEqual(F.splitToFit('unbreakable', upTo(3)), ['unbreakable']);
});
