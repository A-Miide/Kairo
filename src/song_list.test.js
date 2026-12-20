// The short list of songs it could be, from the first few sung words: which are listed, and when none are.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, 'service_follower.js'), 'utf8');
const from = src.indexOf('const SONG_KNOWN_MS'), to = src.indexOf('function listSongs(');
const load = () => {
  const ctx = vm.createContext({ window: { KairoSongIdentify: require('./song_identify.js') } });
  vm.runInContext(`${src.slice(from, to)}\nthis.added = (t, at) => { addedSong = t; knownHeardAt = at; };`, ctx);
  return { ...ctx, list: (songs, o) => [...ctx.songsToList(songs, { live: '', following: false, offered: '', now: 100000, ...o })].map((s) => s.title) };
};
const A = { title: 'Way Maker', score: 9 }, B = { title: 'Goodness of God', score: 6 }, C = { title: 'Holy Forever', score: 4 };

test('with no song known, every song heard is listed, in the engine’s order', () => {
  assert.deepEqual(load().list([B, A, C]), ['Goodness of God', 'Way Maker', 'Holy Forever']);
});
test('nothing is listed while the live song is the one heard, and a moment after', () => {
  const s = load();
  assert.deepEqual(s.list([A, B], { live: 'Waymaker' }), []);
  assert.deepEqual(s.list([B, C], { live: 'Waymaker', now: 105000 }), [], 'a misheard line of it lists nothing');
  assert.deepEqual(s.list([B, C], { live: 'Waymaker', now: 111000 }), ['Goodness of God', 'Holy Forever'], 'the next song does');
});
test('the next song is listed although the last one is still live, without the last one', () => {
  assert.deepEqual(load().list([{ ...A, score: 5 }, B], { live: 'Way Maker' }), ['Goodness of God']);
});
test('nothing is listed while the live song is being followed', () => {
  assert.deepEqual(load().list([B, C], { live: 'Way Maker', following: true }), []);
});
test('a song added from the list is known, though another song is still live', () => {
  const s = load();
  s.added('Goodness of God', 100000);
  assert.deepEqual(s.list([C], { live: 'Way Maker', now: 104000 }), []);
  assert.deepEqual(s.list([B, C], { live: 'Way Maker', now: 120000 }), []);
});
test('the song on its own offer card is not listed again; the others are, unless it is the likeliest', () => {
  assert.deepEqual(load().list([A, B], { offered: 'waymaker' }), []);
  assert.deepEqual(load().list([A, B, C], { offered: 'goodnessofgod' }), ['Way Maker', 'Holy Forever']);
});
