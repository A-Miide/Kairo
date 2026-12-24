// The one song being sung: an answer when one is well ahead over what was heard, else none.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { listener, sameSong } = require('./song_choice.js');
const s = (title, score) => ({ id: title, title, score });
// Plays lists 3 s apart and gives the last answer.
const play = (lists, l = listener()) => { let out; lists.forEach((list, i) => { out = l.hear(list, 1000 + i * 3000); }); return [out.song && out.song.title, out.sure]; };

test('one good list is not enough, the same song again is, and a longer run makes it sure', () => {
  const list = [s('Holy Forever', 4), s('Way Maker', 9)];
  assert.deepEqual(play([list]), [null, false]);
  assert.deepEqual(play([list, list]), ['Way Maker', false]);
  assert.deepEqual(play(Array(20).fill([s('Way Maker', 12)])), ['Way Maker', true]);
});
test('a song whose title was just sung is the answer at once, if nothing else is near', () => {
  const titled = { ...s('This Kind God', 9), titled: true };
  assert.deepEqual(play([[titled, s('Come On Glorify', 4)]]), ['This Kind God', false]);
  assert.deepEqual(play([[titled, s('Come On Glorify', 8)]]), [null, false]);
  assert.deepEqual(play([[{ ...titled, score: 5 }]]), [null, false]);
});
test('songs that cannot be told apart give no answer, however long they go on', () => {
  assert.deepEqual(play(Array(20).fill([s('Way Maker', 9), s('Always', 7)])), [null, false]);
});
test('one misheard line does not change the answer, another song sung does', () => {
  const l = listener(), a = [s('Way Maker', 9)], b = [s('Always', 9)];
  assert.deepEqual(play([a, a, a, a, a, b], l), ['Way Maker', false]);
  const m = listener();
  assert.deepEqual(play([a, a, a, ...Array(8).fill(b)], m), ['Always', false]);
});
test('the answer goes when nothing more is heard of it', () => {
  const l = listener();
  l.hear([s('Way Maker', 9)], 1000);
  assert.equal(l.hear([s('Way Maker', 9)], 4000).song.title, 'Way Maker');
  assert.equal(l.hear([], 60000).song, null);
});
test('recordings of one song count as one, by the one that fits best', () => {
  const list = [s('Is He Worthy/ Agnus Dei / Worthy Is the Lamb', 8), s('Is He Worthy?', 9), s('Scroll', 4)];
  assert.deepEqual(play([list, list]), ['Is He Worthy?', false]);
});
test('a title with and without "The" is one song, not two that hold each other back', () => {
  const list = [s('Little Drummer Boy', 8.5), s('The Little Drummer Boy', 7.8)];
  assert.deepEqual(play([list, list]), ['Little Drummer Boy', false]);
  assert.equal(sameSong('A Mighty Fortress', 'Mighty Fortress'), true);
  assert.equal(sameSong('The', 'Then'), false);
  assert.equal(sameSong('Ọlọ́run Àgbàyé', 'Olorun Agbaye'), true);
});
test('titles that only look alike are different songs', () => {
  assert.equal(sameSong('Monarch of the Universe', 'Monarch Of The Univers'), true);
  assert.equal(sameSong('Glorious', 'Glorious Day'), false);
  assert.equal(sameSong('Holy', 'Holly'), false);
});

test('a planned song that never fits strongly is still named once it has been the only one for a while', () => {
  const p = require('./song_choice.js').planned(), song = (id, score) => ({ id, title: id, score });
  assert.equal(p.hear([song('a', 2.8)], 1000), null);
  assert.equal(p.hear([song('a', 2.6), song('b', 0.9)], 10000), null);
  assert.equal(p.hear([song('a', 2.7)], 16500).id, 'a');
  const q = require('./song_choice.js').planned();
  q.hear([song('a', 2.8)], 1000);
  q.hear([song('a', 2.8), song('b', 2.5)], 9000);
  assert.equal(q.hear([song('a', 2.8)], 16500), null, 'another song came near in between');
});
