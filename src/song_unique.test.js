// Each song once in the Songs list and the online results, and a song found by any part of its words.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const SI = require('./song_identify.js');
const H = require('./hymns.js');

const words = 'the river runs beyond the silver hill and every morning finds me singing still a lantern burning in the window tall';
const song = (title, author, text) => ({ title, author, text });

test('one song under several artists, or with more words live, shows once', () => {
  const list = [song('Silver Hill', 'Ann Lee', words), song('Silver Hill', 'ANN LEE, Bo Ray', words), song('Silver Hill (Live)', 'Another Choir', `${words} oh sing it again now ${words}`)];
  assert.deepEqual(SI.uniqueSongs(list, (x) => x).map((x) => x.author), ['Ann Lee']);
});
test('two songs that share only a title both stay', () => {
  const other = song('Silver Hill', 'Cy Moss', 'down by the harbour where the grey boats lie we waited for the thunder and the rain to pass us by');
  assert.equal(SI.uniqueSongs([song('Silver Hill', 'Ann Lee', words), other], (x) => x).length, 2);
});
test('the same words under another title are one song', () => {
  assert.equal(SI.sameSong(song('Silver Hill', 'Ann Lee', words), song('Lantern Song', 'Bo Ray', words)), true);
});
test('the hymn list shows each hymn once, and never hides the church’s own copies', () => {
  const block = [{ label: 'Verse 1', lines: [words] }], own = (id) => ({ id, title: 'Silver Hill', author: 'Ann Lee', blocks: block });
  H.setLibrarySongs([own('lib-1'), own('lib-2')]);
  const shown = H.uniqueHymns(H.allHymns());
  assert.equal(shown.filter((h) => h.title === 'Silver Hill').length, 2);
  assert.equal(shown.filter((h) => h.title === 'Amazing Grace').length, 1);
  H.setLibrarySongs([]);
});
test('a song is found by words from the middle of a line, across two lines, and without its accents', () => {
  H.setLibrarySongs([{ id: 'lib-3', title: 'Orin', author: '', blocks: [{ label: '', lines: ['Olúwa ọba mi, ìwọ ni', 'I can’t stop — singing'] }] }]);
  for (const typed of ['oluwa oba', 'iwo ni i cant', 'cant stop singing', 'Stop, singing']) assert.ok(H.searchHymns(typed).some((h) => h.id === 'lib-3'), typed);
  H.setLibrarySongs([]);
});
test('of a song’s copies, the one with all the words is shown', () => {
  const L = require('./song_lookup.js');
  const verse = 'the river runs beyond the silver hill\nand every morning finds me singing still', more = `${verse}\na lantern burning in the window tall\nlord you were with me through the night of all`;
  const row = (id, artistName, plainLyrics) => ({ id, trackName: 'Silver Hill', artistName, plainLyrics });
  const got = L.candidates([row(1, 'Ann Lee', verse), row(2, 'Ann Lee', more)], 1, null, { versions: true });
  assert.deepEqual(got.map((c) => [c.id, c.lyrics]), [['lrclib:2', more]]);
  const shown = SI.uniqueSongs([song('Silver Hill', 'Ann Lee', verse), song('Silver Hill', 'Bo Ray', more)], (x) => x, null, true);
  assert.deepEqual(shown.map((x) => x.author), ['Bo Ray']);
  assert.equal(SI.isFuller(song('Silver Hill', '', 'other words\nmore other words\nand yet more'), song('Silver Hill', '', verse)), false);
});
test('a version mark, a second name or a medley does not make another song', () => {
  const list = [song('Silver Hill / Bright Water', 'Choir', `${words} bright water carry me`), song('Silver Hill - Single Version', 'Bo Ray', words), song('Silver Hill Live', 'Cy Moss', words)];
  assert.deepEqual(SI.uniqueSongs(list, (x) => x, null, true).map((x) => x.title), ['Silver Hill - Single Version']);
});
test('a library song that only resembles the typed words is told from one that holds them', () => {
  const sure = (q) => H.surelyMeant(H.searchHymns(q), q).map((h) => h.title);
  assert.ok(sure('amazin grace how swet the sound').includes('Amazing Grace'));
  assert.deepEqual(sure('god we believe fot'), []);
});
