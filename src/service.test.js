// Tests for the plain rules in src/service_logic.js (KairoServiceLogic) — plain node:test, no DOM.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { slideForLine, diskRetryDelay, serialSaves, fitsKeepalive, followerChange, playlistKeys, mergeAddedPlaylists, KEEPALIVE_MAX_BYTES } = require('./service_logic.js');

const tick = () => new Promise((r) => setImmediate(r));

test('the server is tried again with a growing wait, at most 10 s, without end', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 50].map(diskRetryDelay), [1000, 2000, 4000, 8000, 10000, 10000, 10000]);
});

test('saves run one at a time, and one asked for meanwhile runs once after, with the latest state', async () => {
  let state = 'a', running = 0, most = 0;
  const landed = [];
  const gates = [];
  const save = serialSaves(async () => {
    running++; most = Math.max(most, running);
    const sent = state;
    await new Promise((r) => gates.push(r));
    landed.push(sent);
    running--;
  });
  save();
  state = 'b'; save();
  state = 'c'; save();
  await tick();
  assert.equal(gates.length, 1);
  gates[0]();
  await tick();
  assert.equal(gates.length, 2);
  gates[1]();
  await tick();
  assert.deepEqual(landed, ['a', 'c']);
  assert.equal(most, 1);
  assert.equal(gates.length, 2);
  save();
  await tick();
  assert.equal(gates.length, 3, 'a save after the others finished runs again');
  gates[2]();
});

test('a close flush fits only within the 64 KB keepalive limit, counted in bytes', () => {
  assert.equal(fitsKeepalive('x'.repeat(KEEPALIVE_MAX_BYTES)), true);
  assert.equal(fitsKeepalive('x'.repeat(KEEPALIVE_MAX_BYTES + 1)), false);
  assert.equal(fitsKeepalive('é'.repeat(KEEPALIVE_MAX_BYTES / 2 + 1)), false);
});

test('a follower stops when its item is gone and starts again when its slides changed', () => {
  const item = { id: 's1' };
  const started = { item, key: '["one","two"]' };
  assert.equal(followerChange(started, null, null), 'stop');
  assert.equal(followerChange(started, item, '["one","two"]'), null);
  assert.equal(followerChange(started, item, '["two","one"]'), 'restart');
  assert.equal(followerChange(started, { id: 's1' }, '["one","two"]'), 'restart', 'the item was replaced (disk copy loaded)');
});

// An assistant's additions (mcp.rs) are merged into the page's playlists, which may hold edits not saved yet.
const pl = (id, ...items) => ({ id, name: id, items: items.map(i => (typeof i === 'string' ? { id: i, title: i } : i)) });

test('an assistant\'s new items and playlists come in; the page\'s order and unsaved edits stay', () => {
  const saved = [pl('a', 's1', 's2'), pl('b', 'x')];
  const known = playlistKeys(saved);
  // The page since: reordered a, renamed s1, added its own item, not saved yet.
  const local = [pl('a', 's2', { id: 's1', title: 'Renamed' }, 'mine'), pl('b', 'x')];
  const a = local[0];
  // The disk: the assistant appended a scripture to a and made a new playlist.
  const disk = [pl('a', 's1', 's2', 'scr-new'), pl('b', 'x'), pl('c', 'song-1')];
  assert.equal(mergeAddedPlaylists(local, disk, known), 2);
  assert.deepEqual(local.map(p => p.id), ['a', 'b', 'c']);
  assert.equal(local[0], a, 'the page\'s own playlist object is kept');
  assert.deepEqual(a.items.map(i => i.id), ['s2', 's1', 'mine', 'scr-new']);
  assert.equal(a.items[1].title, 'Renamed');
  assert.deepEqual(local[2].items.map(i => i.id), ['song-1']);
  // Merging the same disk again adds nothing.
  assert.equal(mergeAddedPlaylists(local, disk, playlistKeys(local)), 0);
});

test('what the page removed since its last save isn\'t brought back by a merge', () => {
  const saved = [pl('a', 's1', 's2'), pl('gone', 'g1')];
  const known = playlistKeys(saved);
  const local = [pl('a', 's2')];   // s1 and the playlist "gone" deleted, not saved yet
  const disk = [pl('a', 's1', 's2', 'new'), pl('gone', 'g1', 'g2')];
  assert.equal(mergeAddedPlaylists(local, disk, known), 1);
  assert.deepEqual(local.map(p => p.id), ['a']);
  assert.deepEqual(local[0].items.map(i => i.id), ['s2', 'new']);
});

test('an item moved to another playlist by the page isn\'t copied back to where it was', () => {
  const known = playlistKeys([pl('a', 'm'), pl('b')]);
  const local = [pl('a'), pl('b', 'm')];
  assert.equal(mergeAddedPlaylists(local, [pl('a', 'm'), pl('b')], known), 0);
  assert.deepEqual(local.map(p => p.items.map(i => i.id)), [[], ['m']]);
});

test('playlist keys name every playlist and item, and skip what has no id', () => {
  assert.deepEqual([...playlistKeys([pl('a', 'x'), { name: 'no id' }, { id: 'b' }])], ['p:a', 'i:a/x', 'p:b']);
});

test('a verse cut into slides is followed slide by slide, forward only', () => {
  const key = (t) => t.toLowerCase().replace(/[^a-z]/g, '');
  const slides = [
    { blockIndex: 0, lines: ['Amazing grace how sweet', 'That saved a wretch'] },
    { blockIndex: 0, lines: ['I once was lost', 'But now am found'] },
    { blockIndex: 1, lines: ['Twas grace that taught'] },
  ];
  assert.equal(slideForLine(slides, 0, 0, key('But now am found'), key), 1, 'the second slide of the verse');
  assert.equal(slideForLine(slides, 0, 0, key('That saved a wretch'), key), -1, 'the slide already up');
  assert.equal(slideForLine(slides, 1, 0, key('Amazing grace how sweet'), key), -1, 'never back');
  assert.equal(slideForLine(slides, 0, 0, key('Twas grace that taught'), key), -1, "a line of another verse is the block follower's to move");
  assert.equal(slideForLine(slides, 0, 0, '', key), -1);
});

test('driven through a hymn line by line, the follower and the slide mapping keep the screen on the line sung', () => {
  const fs = require('fs'), path = require('path');
  const { LyricsFollower, tokenizeKeys } = require('./lyrics_follow.js');
  const hymn = JSON.parse(fs.readFileSync(path.join(__dirname, 'hymn-bank.json'), 'utf8')).find((h) => h.title === 'Amazing Grace');
  const clean = (l) => String(l).replace(/\*\s*/g, '').replace(/\uFFFD/g, "'");
  const blocks = hymn.blocks.map((b) => ({ label: b.label, lines: (b.lines || []).map(clean) }));
  const slides = [];   // slides of two lines, as the page cuts a song
  blocks.forEach((b, bi) => { for (let i = 0; i < b.lines.length; i += 2) slides.push({ blockIndex: bi, lines: b.lines.slice(i, i + 2) }); });
  let live = 0, moves = 0;
  const f = new LyricsFollower({ blocks }, {
    onAdvance: (e) => { live = slides.findIndex((s) => s.blockIndex === e.toBlockIdx); moves++; },
    onPosition: (s) => {
      const line = f.lines[s.lineIdx];
      const t = line ? slideForLine(slides, live, s.blockIdx, line.s, (x) => tokenizeKeys(x, f.lang).join('')) : -1;
      if (t >= 0) { live = t; moves++; }
    },
  });
  const fold = (x) => tokenizeKeys(x, f.lang).join('');
  let now = 1000, right = 0, total = 0;
  blocks.forEach((b, bi) => b.lines.forEach((l) => {
    const words = l.split(/\s+/);
    for (let k = 1; k <= words.length; k++) { now += 3000 / words.length; f.ingest(words.slice(0, k).join(' '), { isFinal: k === words.length, now }); }
    now += 400;
    total++;
    if (slides[live].blockIndex === bi && slides[live].lines.some((x) => fold(x) === fold(l))) right++;   // the screen holds the line just sung
  }));
  console.log(`screen held the line sung ${right}/${total}, moves ${moves} for ${slides.length} slides`);
  assert.ok(right / total >= 0.85, `the screen held the line sung ${right} of ${total} times`);
  assert.ok(moves >= slides.length - 2, `moved ${moves} times for ${slides.length} slides`);
});
