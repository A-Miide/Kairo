// The one place that decides what goes up by itself (auto_show.js), and the page's one way of asking it (service_follower.js autoShow).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { decide } = require('./auto_show.js');

const NOW = 1e9, CLEAR = { listening: true, master: true, live: null, following: null, singing: false, movedAt: 0, byHand: false, now: NOW };
const heard = (e, screen) => decide({ kind: 'slide', itemId: 'a', index: 2, armed: true, strength: 1, ...e }, { ...CLEAR, ...screen }).act;
const KINDS = ['slide', 'opening', 'sung', 'title', 'follow', 'cue'];

test('with Auto-Deploy off nothing goes up, whatever was heard; what was found is offered', () => {
  assert.deepEqual(KINDS.map((kind) => heard({ kind }, { master: false })), ['offer', 'offer', 'offer', 'offer', 'ignore', 'ignore']);
});
test('a file whose switch is off is offered and never put up; a called section needs no switch', () => {
  assert.deepEqual(KINDS.map((kind) => heard({ kind, armed: false })), ['offer', 'offer', 'offer', 'offer', 'ignore', 'show']);
});
test('what is up already is left alone', () => assert.deepEqual(KINDS.map((kind) => heard({ kind }, { live: 'a:2' })), KINDS.map(() => 'ignore')));
test('a title only offers its song; a line of it sung puts it up', () => {
  assert.equal(heard({ kind: 'title' }), 'offer');
  assert.equal(heard({ kind: 'sung' }), 'show');
});
test('a slide goes up when it is sure, and only offers when another fits as well', () => {
  assert.equal(heard({ strength: 0.75 }), 'show');
  assert.equal(heard({ strength: 0.65 }), 'offer');
  assert.equal(heard({ ambiguous: true }), 'offer');
});
test('a deck being followed is left only for a surer match, and not soon after it moved', () => {
  const following = { live: 'b:0', following: 'b' };
  assert.equal(heard({ strength: 0.75 }, following), 'offer');
  assert.equal(heard({ strength: 0.9 }, following), 'show');
  assert.equal(heard({}, { ...following, movedAt: NOW - 15000 }), 'offer');
  assert.equal(heard({ kind: 'follow', itemId: 'b' }, { ...following, movedAt: NOW - 1000 }), 'show', 'its own next slide goes up at once');
});
test('a song still being sung is not left for another; once it is over the next goes up at once', () => {
  const song = { live: 'b:3', following: 'b', movedAt: NOW - 3000 };
  assert.equal(heard({ kind: 'sung' }, { ...song, singing: true }), 'offer');
  assert.equal(heard({ kind: 'sung' }, { ...song, singing: false }), 'show');
});
test('what the operator has just put up stays, except for the deck’s own next slide', () => {
  const clicked = { live: 'b:0', byHand: true, movedAt: NOW - 4000 };
  assert.equal(heard({}, clicked), 'offer');
  assert.equal(heard({ kind: 'sung' }, clicked), 'offer');
  assert.equal(heard({}, { ...clicked, movedAt: NOW - 11000 }), 'show');
  assert.equal(heard({ itemId: 'b', index: 1, kind: 'follow' }, clicked), 'show');
});

// ── the page's side ──
const src = fs.readFileSync(path.join(__dirname, 'service_follower.js'), 'utf8');
function page(over) {
  const sent = [], log = [];
  const item = { id: 'a', auto: true };
  const ctx = vm.createContext({
    window: { KairoAutoShow: require('./auto_show.js') }, autoFollow: true, autoDeployMasterOn: () => true, liveSlideKey: null, follower: null, followItemId: null, followingSong: () => false,
    lastSlideMoveAt: 0, lastMoveByHand: false, playlists: [{ id: 'p', items: [item] }], followerAdvancing: false, debugLog: (_, d) => log.push(d.act),
    sendSlide: (it, i, how) => { sent.push([i, how.source || 'follow']); }, openFound: (r) => sent.push([r.index, 'find', r.playlistId]), ...over,
  });
  vm.runInContext(src.slice(src.indexOf('const screenNow'), src.indexOf('// The slide of a part that shows a line of it')), ctx);
  return { item, sent, log, show: (e) => ctx.autoShow(item, e) };
}
test('the page sends what the decider shows, by its own route, and nothing else', () => {
  const p = page();
  assert.deepEqual([p.show({ kind: 'slide', index: 1, strength: 1 }), p.show({ kind: 'follow', index: 2 }), p.show({ kind: 'cue', index: 3 })], ['show', 'show', 'show']);
  assert.deepEqual(p.sent, [[1, 'find', 'p'], [2, 'follow'], [3, 'cue']]);
  assert.equal(p.show({ kind: 'title', index: 0 }), 'offer');
  assert.equal(p.sent.length, 3);
});
test('the same answer about the same slide is logged once', () => {
  const p = page();
  for (let i = 0; i < 5; i++) p.show({ kind: 'title', index: 0 });
  assert.deepEqual(p.log, ['offer']);
});
test('no other code in the page puts a slide up by itself', () => {
  const dir = __dirname, at = [];
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.js') && !n.endsWith('.test.js'))) {
    fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((l) => { if (/sendSlide\([^)]*auto: true/.test(l) && !l.includes("'refresh'")) at.push(f); });
  }
  assert.deepEqual(at.sort(), ['service_api.js', 'service_follower.js', 'service_follower.js'], 'openFound, and autoShow for a followed slide and a called section');
});
