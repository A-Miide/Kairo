// A song it can only be adds itself to the playlist, once, and is never put on screen by it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, 'service_follower.js'), 'utf8');
const code = src.slice(src.indexOf('const songsHeard ='), src.indexOf('// The line of a suggested song that is being sung'));

function load(over = {}) {
  const ctx = vm.createContext({
    window: { KairoSongChoice: require('./song_choice.js'), KairoSlideOffer: (o) => ctx.offered.push(o.itemTitle), KairoSongAdded() {}, KairoLikelySong: (s) => { ctx.card = s && s.title; } },
    SONG_KNOWN_MS: 10000, SONG_OFFERED_MS: 45000, autoFollow: true, autoDeployMasterOn: () => true, settings: {}, playlists: [], added: [], offered: [], card: null,
    debugLog() {}, followingSong: () => false, sungLineOf: () => '', playlistSong: () => ctx.held || null, addHymnToPlaylist() {}, kairoLogFailure: () => () => { ctx.failed = true; },
    addPackSong: async (id, title) => { if (ctx.offline) throw new Error('no lyrics'); const item = { id: 'n', title }; ctx.playlists.push({ id: 'p', name: 'P', items: [item] }); ctx.added.push(title); return item; }, ...over,
  });
  vm.runInContext(code, ctx);
  ctx.hear = async (sure, title = 'Way Maker') => { ctx.offerLikelySong({ song: { id: title, title, source: 'pack' }, sure }, null, []); await new Promise((r) => setImmediate(r)); };
  return ctx;
}

test('an answer it is not sure of is shown and not added; once sure it is added, once', async () => {
  const s = load();
  await s.hear(false);
  assert.equal(s.card, 'Way Maker');
  assert.deepEqual(s.added, []);
  await s.hear(true);
  await s.hear(true);
  assert.deepEqual(s.added, ['Way Maker']);
  assert.deepEqual(s.offered, ['Way Maker'], 'shown as added');
  assert.equal(s.card, null, 'and its own card is gone');
});
test('not with Auto-Deploy off, a song already there, or an online song where looking online is off', async () => {
  for (const over of [{ autoDeployMasterOn: () => false }, { autoFollow: false }, { held: { playlist: { id: 'p' }, item: { id: 'i' } } }, { settings: { songLookupOnline: false } }]) {
    const s = load(over);
    await s.hear(true);
    assert.deepEqual(s.added, []);
    assert.equal(s.card, 'Way Maker', 'it is still there to add by hand');
  }
});
test('words that do not come leave it to be added by hand', async () => {
  const s = load({ offline: true });
  await s.hear(true);
  assert.equal(s.failed, true);
  assert.equal(s.card, 'Way Maker');
});
