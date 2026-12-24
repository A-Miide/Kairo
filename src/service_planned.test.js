// The planned songs (the open playlist's): which one is being sung, and what is done about it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { planned } = require('./song_choice.js');
const { decide } = require('./auto_show.js');

const s = (id, score) => ({ id, score, title: id });

test('a planned song well ahead is the answer at once; one close to another waits', () => {
  assert.equal(planned().hear([s('a', 5), s('b', 2)], 1000).id, 'a');
  assert.equal(planned().hear([s('a', 5), s('b', 4)], 1000), null);
  assert.equal(planned().hear([s('a', 3)], 1000), null, 'a weak fit says nothing');
});
test('it holds through a line that says nothing, and goes when another song is sung', () => {
  const p = planned();
  p.hear([s('a', 6)], 1000);
  p.hear([s('a', 6)], 4000);
  assert.equal(p.hear([], 5000).id, 'a');
  assert.equal(p.hear([s('b', 6)], 9000).id, 'b');
  assert.equal(p.hear([], 60000), null);
});

function load({ auto = false, live = null, following = false, locked = false } = {}) {
  const item = { id: 'i1', type: 'song', title: 'See How Far', author: 'Victoria Orenze', auto, blocks: [{ lines: ['See how far you’ve brought me'] }] };
  const other = { id: 'i2', type: 'song', title: 'Way Maker', blocks: [{ lines: ['Way maker'] }] }, service = { id: 'p', name: 'Sunday', items: [item, other, { id: 'd', type: 'slides', title: 'Notes' }] };
  const ctx = vm.createContext({
    window: { KairoSongChoice: require('./song_choice.js') }, service, playlists: [service], SERVER: '', justAdded: () => '', sent: [], shown: [], up: [], ok: true,
    fetchWithTimeout: (url, o) => { ctx.sent.push(JSON.parse(o.body).songs); return Promise.resolve(); }, debugLog() {},
    itemAnywhere: (id) => service.items.find((x) => x.id === id) || null, liveItemAnywhere: () => live, songLocked: () => locked, followingSong: () => following,
    slideIndexForLine: () => 0, showLikelySong() {},
    autoShow: (it, e) => {
      const { act } = decide({ itemId: it.id, armed: !!it.auto, ...e }, { listening: true, master: ctx.ok, live: live && `${live.id}:0`, following: following && live.id, singing: following, movedAt: 0, byHand: false, now: 1e9 });
      if (act === 'show') ctx.up.push(it.id);
      return act;
    },
    offerSong: (x) => ctx.shown.push(x.title),
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'service_planned.js'), 'utf8').replace("'use strict';", ''), ctx);
  return Object.assign(ctx, { other, hear: () => ctx.onPlannedHeard({ songs: [{ id: 'i1', title: 'See How Far', score: 6, line: 'See how far' }] }) });
}

test('the engine is given the playlist’s songs, and again only when they change', () => {
  const c = load();
  c.syncPlannedSongs();
  c.syncPlannedSongs();
  assert.deepEqual(c.sent.map((l) => l.map((x) => x.title)), [['See How Far', 'Way Maker']]);
  c.service.items.pop(); c.service.items.pop();
  c.syncPlannedSongs();
  assert.equal(c.sent.length, 2);
});
test('a planned song heard is offered, and goes up by itself only when switched on', () => {
  const off = load(), on = load({ auto: true });
  off.hear(); on.hear();
  assert.deepEqual([off.shown, off.up], [['See How Far'], []]);
  assert.deepEqual([on.shown, on.up], [[], ['i1']]);
});
test('it goes up once: taken down while still sung, it is offered and not put back', () => {
  const c = load({ auto: true });
  c.hear(); c.hear();
  assert.deepEqual([c.up, c.shown], [['i1'], ['See How Far']]);
});
test('when it isn’t safe to put up, it is offered', () => {
  const c = load({ auto: true });
  c.ok = false;
  c.hear();
  assert.deepEqual([c.up, c.shown], [[], ['See How Far']]);
});
test('the song on screen isn’t offered; the next planned one is, even while that one is still followed, but doesn’t replace it', () => {
  const same = load({ live: { id: 'x', type: 'song', title: 'See How Far' } });
  same.hear();
  assert.deepEqual([same.shown, same.up], [[], []]);
  const next = load({ auto: true, following: true, locked: true, live: { id: 'i2', type: 'song', title: 'Way Maker' } });
  next.hear();
  assert.deepEqual([next.shown, next.up], [['See How Far'], []]);
  const unplanned = load({ following: true, locked: true, live: { id: 'z', type: 'song', title: 'Holy Forever' } });
  unplanned.hear();
  assert.deepEqual(unplanned.shown, []);
});
