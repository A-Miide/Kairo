// What was sung, in the song's own words, and only where the words clearly follow it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { songWords, asLyrics, onlyLyrics, sungLine } = require('./lyrics_words.js');

const GRACE = songWords(['Amazing grace! how sweet the sound', 'That saved a wretch like me!', 'I once was lost, but now am found,', 'Was blind, but now I see.',
  'Through many dangers, toils and snares,', 'I have already come;', "'Tis grace hath brought me safe thus far,", 'And grace will lead me home.']);
const show = (t) => asLyrics(GRACE, t).map((p) => (p.lyric ? `[${p.text}]` : p.text)).join(' ');

test('misheard words of a line show as the line', () => {
  assert.equal(show('through many danger toys and snails'), '[Through many dangers, toils and snares,]');
  assert.equal(show('amazing race how sweet the sound'), '[Amazing grace! how sweet the sound]');
});
test('only the part of a line that was sung shows, so the next words don’t repeat it', () => {
  assert.equal(show('but now am found was blind'), '[but now am found, Was blind,]');
});
test('two lines in one go, and a line sung twice', () => {
  assert.equal(show('I once was lost but now am found was blind but now I see'), '[I once was lost, but now am found, Was blind, but now I see.]');
  assert.equal(show('and grace will lead me home and grace will lead me home'), '[And grace will lead me home.] [And grace will lead me home.]');
});
test('an ad-lib around the line stays as heard', () => {
  assert.equal(show('somebody shout hallelujah tonight amazing grace how sweet the sound'), 'somebody shout hallelujah tonight [Amazing grace! how sweet the sound]');
});
test('prayer, preaching and tongues stay as heard', () => {
  for (const t of ['Father we thank you for your grace', 'the Lord is good', 'I have come to tell you that God is able', 'ribo so to ra ba ka ta', 'now I see', 'turn with me to John chapter three verse sixteen', '']) {
    assert.ok(asLyrics(GRACE, t).every((p) => !p.lyric), t);
  }
});
test('what was heard is kept beside it', () => {
  assert.equal(asLyrics(GRACE, 'amazing race how sweet the sound')[0].heard, 'amazing race how sweet the sound');
});
test('the line being sung, in full; the last one when two are heard', () => {
  assert.equal(sungLine(GRACE, 'grace had brought me safe'), "'Tis grace hath brought me safe thus far,");
  assert.equal(sungLine(GRACE, 'praise the name'), '');
});
test('the words on the screen now need less: badly heard, or all everyday words', () => {
  const song = songWords(['What can wash away my sin?', 'What can make me whole again?', 'Is anyone able to break the seal and open the scroll?']);
  const up = (line) => songWords([line], song.lang), show2 = (t, near) => asLyrics(song, t, near).map((p) => (p.lyric ? `[${p.text}]` : p.text)).join(' ');
  assert.equal(show2('what can make me hole again', up('What can make me whole again?')), '[What can make me whole again?]');
  assert.equal(show2('is anyone neighbor to braid the break in the sea and not on the scroll', up('Is anyone able to break the seal and open the scroll?')), '[Is anyone able to break the seal and open the scroll?]');
  assert.equal(show2('one more time everybody sing it', up('What can make me whole again?')), 'one more time everybody sing it');
});
test('misheard by sound, with hardly a whole word right: the line on the screen, but not what only happens to be said', () => {
  const song = songWords(['Is He worthy? Is He worthy?', 'Of all blessing and honor and glory', 'Who was slain and seated on the throne']);
  const near = songWords(['Is He worthy? Is He worthy?', 'Of all blessing and honor and glory'], song.lang);
  const show2 = (t, n) => asLyrics(song, t, n).map((p) => (p.lyric ? `[${p.text}]` : p.text)).join(' ');
  assert.match(show2('he sworthy easy worthy', near), /^\[.*worthy.*\]$/);
  assert.equal(show2('Easy worthy', near), '[Is He worthy?]');
  assert.equal(show2('he sworthy easy worthy'), 'he sworthy easy worthy', 'only for the words on the screen');
  for (const t of ['somebody open your mouth', 'lift your hands tonight', 'turn with me to the book of Romans']) assert.equal(show2(t, near), t);
});

test('while the song is followed only its words are left: a word of the slide too, a short mishearing not, someone talking as heard', () => {
  const near = songWords(['Amazing grace how sweet the sound'], GRACE.lang), only = (t) => onlyLyrics(GRACE, t, near).map((p) => (p.lyric ? `[${p.text}]` : p.text)).join(' ');
  assert.equal(only('sweet'), '[sweet]');
  assert.equal(only('sambapome'), '');
  assert.equal(only('yellow amazing race how sweet the sound'), '[Amazing grace! how sweet the sound]');
  assert.equal(only('everybody lift your hands and shout tonight'), 'everybody lift your hands and shout tonight');
  assert.deepEqual(onlyLyrics(GRACE, 'everybody lift your hands and shout tonight', near, true), [], 'while it is surely singing, that is misheard too');
  assert.ok(only(`${'everybody lift your hands and shout tonight '.repeat(9)}amazing grace how sweet the sound`).endsWith('[Amazing grace! how sweet the sound]'), 'also after a long stretch');
});
