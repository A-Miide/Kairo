// While the song on screen is being followed no other song is offered; what the engine named meanwhile is offered once the
// singing has left the song, since the engine won't name it again for five minutes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, 'service_follower.js'), 'utf8');
const from = src.indexOf('const SONG_LOCK_MS'), to = src.indexOf('function offerSongs(');
const LIVE = { id: 'a', type: 'song', title: 'Is He Worthy?' };

function load() {
  const clock = { now: 1000000 };
  const ctx = vm.createContext({
    Date: { now: () => clock.now }, window: { KairoSongIdentify: require('./song_identify.js'), KairoSongChoice: require('./song_choice.js') },
    debugLog() {}, songsNamed: new Map(), lastLibraryMatchAt: 0, songsHeard: require('./song_choice.js').listener(), liveSlideKey: 'a:0', follower: null, auto: [],
    liveItemAnywhere: () => LIVE, playlistSong: (t) => (ctx.auto.includes(t) ? { item: { auto: true } } : null),
    offerSongs: (m) => ctx.offered.push(...m.offers.map((o) => o.title)), offerLikelySong: (h) => { ctx.shown = h.song && h.song.title; }, showLikelySong: (x) => { ctx.shown = x; },
    offered: [], shown: undefined, plannedSong: null, plannedToOffer: () => null,
  });
  vm.runInContext(src.slice(from, to), ctx);
  ctx.following = (on) => { ctx.follower = { slides: null, snapshot: () => ({ frozen: !on }) }; };
  ctx.after = (ms) => { clock.now += ms; ctx.offerHeldSongs(clock.now); };
  ctx.hear = (title) => ctx.onSongHeard({ matched: true, offers: title ? [{ title }] : [], suggestions: [{ id: 's', title: 'Scroll', score: 15 }] });
  return ctx;
}

test('nothing else is offered or listed while the song is followed', () => {
  const s = load();
  s.following(true);
  s.hear('Magnify');
  s.after(20000);
  assert.deepEqual(s.offered, []);
  assert.equal(s.shown, null);
});
test('the next song named meanwhile is offered once the singing has left this one', () => {
  const s = load();
  s.following(true);
  s.hear('Goodness of God');
  s.following(false);
  s.after(5000);
  assert.deepEqual(s.offered, [], 'a misheard line isn’t the end of the song');
  s.after(8000);
  assert.deepEqual(s.offered, ['Goodness of God']);
  s.after(1000);
  assert.deepEqual(s.offered, ['Goodness of God'], 'once');
});
test('a song switched to Auto-Deploy needn’t wait once the singing has left', () => {
  const s = load();
  s.auto = ['Goodness of God'];
  s.following(true);
  s.hear('Goodness of God');
  assert.deepEqual(s.offered, []);
  s.following(false);
  s.after(1000);
  assert.deepEqual(s.offered, ['Goodness of God']);
});
test('an old offer is let go, and the song on screen is never offered', () => {
  const s = load();
  s.following(true);
  s.hear('Is He Worthy?');
  s.hear('Goodness of God');
  s.after(50000);
  s.following(false);
  s.after(13000);
  assert.deepEqual(s.offered, []);
});
test('taken down, or not followed, songs are offered as they are heard', () => {
  const s = load();
  s.hear('Goodness of God');
  assert.deepEqual(s.offered, ['Goodness of God']);
  assert.equal(s.shown, 'Scroll');
});
test('the song on screen is found although another playlist is open', () => {
  const at = src.indexOf('function itemAnywhere('), ctx = vm.createContext({ playlists: [{ items: [] }, {}, { items: [LIVE] }], liveSlideKey: 'a:3' });
  vm.runInContext(`${src.slice(at, src.indexOf('function playlistSong('))}\nthis.found = () => liveItemAnywhere();`, ctx);
  assert.equal(ctx.found(), LIVE);
  ctx.liveSlideKey = null;
  assert.equal(ctx.found(), null);
});
