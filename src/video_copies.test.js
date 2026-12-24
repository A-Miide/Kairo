const test = require('node:test');
const assert = require('node:assert/strict');
const { caughtUp } = require('./video_copies.js');

test('a looping preview comes back where the screen is', () => {
  assert.equal(caughtUp(2, 5, 1, 10, true), 7);
  assert.equal(caughtUp(8, 5, 1, 10, true), 3);
  assert.equal(caughtUp(0, 3, 2, 10, true), 6);
});
test('one that does not loop stops at its end, and an unknown length stays put', () => {
  assert.equal(caughtUp(8, 50, 1, 10, false), 10);
  assert.equal(caughtUp(4, 5, 1, NaN, true), 4);
});

test('a preview taken off the page while out of sight is let go', () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const looking = new Set();
  let tell = null;
  class IntersectionObserver { constructor(f) { tell = f; } observe(v) { looking.add(v); } unobserve(v) { looking.delete(v); } }
  const box = { IntersectionObserver, performance, document: { hidden: false, addEventListener() {} }, fetch: () => new Promise(() => {}), setTimeout, console };
  box.window = box;
  vm.createContext(box);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'video_copies.js'), 'utf8'), box);
  const video = () => ({ isConnected: true, paused: true, readyState: 4, addEventListener() {} });
  const gone = video(), stays = video(), fresh = { ...video(), isConnected: false };   // fresh: not put on the page yet
  box.KairoVideoCopies.onlySeen(gone);
  box.KairoVideoCopies.onlySeen(stays);
  tell([{ target: gone, isIntersecting: false }, { target: stays, isIntersecting: false }]);
  gone.isConnected = false;            // no word comes of this one: it was already out of sight
  box.KairoVideoCopies.onlySeen(fresh);
  box.KairoVideoCopies.onlySeen(video());
  assert.ok(!looking.has(gone));
  assert.ok(looking.has(stays));
  assert.ok(looking.has(fresh));
});

test('a lighter copy that will not play is asked for again, then the video itself plays', async () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  let asked = 0;
  const box = { performance, document: { hidden: false, addEventListener() {} }, setTimeout, console,
    fetch: async (url) => ({ ok: true, json: async () => (url === '/api/backgrounds' ? {} : { state: 'ready', url: `/copy-${++asked}` }) }) };
  box.window = box;
  vm.createContext(box);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'video_copies.js'), 'utf8'), box);
  const C = box.KairoVideoCopies, src = '/api/media/bin/file/a.mp4';
  assert.equal(await C.find(src, 1920), '/copy-1');
  C.failed(src, 1920);
  assert.equal(C.known(src, 1920), null);
  assert.equal(await C.find(src, 1920), '/copy-2');
  C.failed(src, 1920);
  assert.equal(C.known(src, 1920), src);
});
