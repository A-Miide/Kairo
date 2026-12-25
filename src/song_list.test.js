// The one song put to the operator: when it is shown, and when it is known already.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, 'service_follower.js'), 'utf8');
const load = () => {
  const ctx = vm.createContext({ window: { KairoSongIdentify: require('./song_identify.js'), KairoSongChoice: require('./song_choice.js') } });
  vm.runInContext(`${src.slice(src.indexOf('const SONG_KNOWN_MS'), src.indexOf('let likelySong'))}\nthis.added = (t, at) => { addedSong = t; addedAt = knownHeardAt = at; };`, ctx);
  return { ...ctx, offer: (title, o) => ctx.songToOffer({ song: title && { title }, sure: !!(o && o.sure) }, { live: '', following: false, offered: '', now: 100000, ...o })?.title || null };
};

test('the answer is offered; no answer, nothing', () => {
  assert.equal(load().offer('Way Maker'), 'Way Maker');
  assert.equal(load().offer(null), null);
});
test('nothing is offered while the live song is the one heard, and a moment after', () => {
  const s = load();
  assert.equal(s.offer('Way Maker', { live: 'Waymaker' }), null);
  assert.equal(s.offer('Goodness of God', { live: 'Waymaker', now: 105000 }), null, 'a misheard line of it offers nothing');
  assert.equal(s.offer('Goodness of God', { live: 'Waymaker', now: 111000 }), 'Goodness of God', 'the next song does');
});
test('nothing is offered while the live song is being followed', () => {
  assert.equal(load().offer('Holy Forever', { live: 'Way Maker', following: true }), null);
});
test('a song added from its card is known, though another song is still live', () => {
  const s = load();
  s.added('Goodness of God', 100000);
  assert.equal(s.offer('Holy Forever', { live: 'Way Maker', now: 104000 }), null);
  assert.equal(s.offer('Goodness of God', { live: 'Way Maker', now: 120000 }), null);
  assert.equal(s.offer('Goodness of God', { live: 'Way Maker', now: 3700000 }), 'Goodness of God', 'sung again an hour later');
});
test('beside a song on its own offer card, only another it can only be is offered', () => {
  assert.equal(load().offer('Way Maker', { offered: 'Waymaker', sure: true }), null);
  assert.equal(load().offer('Way Maker', { offered: 'Goodness of God' }), null);
  assert.equal(load().offer('Way Maker', { offered: 'Goodness of God', sure: true }), 'Way Maker');
});
