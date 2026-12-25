// Jobs on slides and on where a deck is kept, and what must be left for something else.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('./helper_slides_logic.js');
const read = (t) => L.read(t, ['Default', 'Midweek', 'Sunday']);

test('lines on each slide, and a deck that moves by itself', () => {
  for (const t of ['put 2 lines on each slide', '2 lines per slide', 'split it into two lines']) assert.deepEqual(read(t), { slides: 'lines', n: 2, name: '' }, t);
  assert.deepEqual(read('split way maker into 4 lines'), { slides: 'lines', n: 4, name: 'way maker' });
  assert.deepEqual(read('move the slides on every 10 seconds'), { slides: 'every', sec: 10, name: '' });
  assert.deepEqual(read('stop the slides moving by themselves'), { slides: 'every', sec: 0, name: '' });
});
test('one slide by its number', () => {
  assert.deepEqual(read('duplicate slide 2'), { slides: 'duplicate', slide: 2, name: '' });
  assert.deepEqual(read('delete the last slide of Test B'), { slides: 'delete', slide: -1, name: 'Test B' });
  assert.deepEqual(read('edit the words on slide 2'), { slides: 'edit', slide: 2, name: '' });
  assert.deepEqual(read('add text saying Hello to slide 1'), { slides: 'put', what: 'text', says: 'Hello', slide: 1, name: '' });
  assert.deepEqual(read('add a circle to the slide').what, 'ellipse');
  assert.equal(read('bring back the deleted slide').slides, 'undelete');
});
test('where a deck is kept, and exports', () => {
  assert.deepEqual(read('copy Test B to the Midweek playlist'), { slides: 'to', name: 'Test B', playlist: 'Midweek', move: false });
  assert.deepEqual(read('move way maker to the top'), { slides: 'place', name: 'way maker', at: 'top', by: '' });
  assert.deepEqual(read('put way maker after yeshua'), { slides: 'place', name: 'way maker', at: 'below', by: 'yeshua' });
  assert.deepEqual(read('export Test B'), { slides: 'export', name: 'Test B' });
  assert.deepEqual(read('export the whole playlist'), { slides: 'export', playlist: '' });
  assert.deepEqual(read('find the slide that says holy'), { slides: 'find', text: 'holy' });
});
test('other requests are left alone', () => {
  for (const t of ['remove Test B', 'add John 3:16', 'add a picture to the projector', 'export the theme', 'change slide 3 to midnight theme', 'make the font size 72 on slide 3', 'how do I duplicate slide 2', 'move the lights to 50', 'delete all slides']) assert.equal(read(t), null, t);
});
