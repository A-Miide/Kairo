// What the transcript shows while a song is on the screen: the slide's words and nothing misheard; talk still as heard.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, 'service_follower.js'), 'utf8');
const from = src.indexOf('let liveSongWords'), to = src.indexOf('// A song the operator switched to Auto-Deploy needn');
const SONG = { id: 'a', type: 'song', title: 'Amazing Grace', blocks: [{ lines: ['Amazing grace! how sweet the sound', 'That saved a wretch like me!'] }, { lines: ['Through many dangers, toils and snares,', 'I have already come;'] }] };

function load({ following = true, singing = true } = {}) {
  const clock = { now: 1000000 };
  const ctx = vm.createContext({
    Date: { now: () => clock.now }, window: { KairoLyricsWords: require('./lyrics_words.js'), KairoSinging: { active: singing, at: 1 } }, followItemId: 'a', likelySong: null, liveItemAnywhere: () => ctx.live, followKey: () => 'k', liveSlideKey: 'a:0',
    slidesFor: () => SONG.blocks, singingNow: () => singing, lastFinalAt: 0, live: SONG, follower: { slides: null, snapshot: () => ({ frozen: !ctx.following }) }, following,
  });
  vm.runInContext(src.slice(from, to), ctx);
  // What shows of words that took `secs` to be heard; null: all of it, as heard.
  ctx.show = (text, secs) => {
    ctx.lastFinalAt = clock.now;
    clock.now += secs * 1000;
    const parts = ctx.asLyrics(text);
    return parts && parts.map((p) => (p.lyric ? `[${p.text}]` : p.text)).join(' ');
  };
  return ctx;
}
const GARBLED = 'yellow summer ribbons to the piano', TALK = 'everybody lift your hands and tell the Lord thank you for this day';

test('while it is sung nothing misheard shows, however long, alone or beside a line', () => {
  const s = load();
  assert.equal(s.show(GARBLED, 8), '');
  assert.equal(s.show(`${GARBLED} amazing race how sweet the sound`, 12), '[Amazing grace! how sweet the sound]');
});
test('someone talking over the band, or with no music, shows as heard', () => {
  assert.equal(load().show(TALK, 4), TALK);
  assert.equal(load({ singing: false }).show(TALK, 8), TALK);
});
test('a song that isn’t followed: once its words are heard, nothing misheard shows until the singing stops or another song is named', () => {
  const s = load({ following: false });
  assert.equal(s.show(GARBLED, 8), null, 'nothing says this song is being sung');
  assert.equal(s.show('through many danger toys and snails', 5), '[Through many dangers, toils and snares,]');
  assert.equal(s.show(GARBLED, 40), '', 'after a long break too');
  s.likelySong = { title: 'Way Maker' };
  assert.equal(s.show(GARBLED, 8), null);
  s.likelySong = null;
  s.window.KairoSinging.at = 2000000;   // it stopped, and something else is sung now
  assert.equal(s.show(GARBLED, 8), null);
});
test('with no song on the screen everything shows as heard', () => {
  const s = load();
  s.live = { id: 'd', type: 'slides' };
  assert.equal(s.show('amazing grace how sweet the sound', 5), null);
});
