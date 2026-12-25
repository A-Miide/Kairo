'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('./camera_follow_logic.js');

test('a click lands on the same spot of the picture however Preview crops it', () => {
  const box = { left: 100, top: 50, width: 320, height: 180 };
  const whole = F.pictureIn(box, 1920, 1080, 'cover');
  assert.deepEqual(F.shareOf(260, 140, whole), [0.5, 0.5]);
  assert.deepEqual(F.shareOf(100, 50, whole), [0, 0]);
  // A 4:3 camera filling a wide box is cut at the top and bottom: the box's top edge is lower in the picture.
  const cut = F.pictureIn(box, 640, 480, 'cover');
  assert.deepEqual(F.shareOf(100, 50, cut), [0, 0.125]);
  // Shown whole it has bars at the sides, and a click on a bar is on nobody.
  const bars = F.pictureIn(box, 640, 480, 'contain');
  assert.equal(F.shareOf(101, 100, bars), null);
  assert.deepEqual(F.shareOf(140, 50, bars), [0, 0]);
  assert.equal(F.pictureIn(box, 0, 0, 'cover'), null, 'a camera that has not started');
  assert.equal(F.shareOf(1, 1, null), null);
});

test('the outline goes back where the click was', () => {
  const pic = F.pictureIn({ left: 10, top: 20, width: 200, height: 100 }, 640, 480, 'cover');
  const b = F.boxOf({ x: 0.25, y: 0.5, w: 0.1, h: 0.2 }, pic);
  const [x, y] = F.shareOf(b.left, b.top, pic);
  assert.ok(Math.abs(x - 0.25) < 1e-9 && Math.abs(y - 0.5) < 1e-9);
});

test('it says what the camera does', () => {
  const said = [['following'], ['starting'], ['searching'], ['lost'], ['lost', true]].map(([phase, nobody]) => F.words({ phase, nobody: !!nobody }));
  assert.equal(new Set(said).size, 5);
  assert.match(said[2], /still/);
});

test('one picture at a time, ten a second, until the camera stops following', async () => {
  let at = 0, sent = 0, waits = [], next = null;
  const step = async () => { const f = next; next = null; await f(); };
  const later = (f, ms) => { waits.push(ms); next = f; };
  const answers = [true, true, false];
  F.pump({ take: async () => 'jpeg', send: async () => { at += 30; return answers[sent++]; }, later, now: () => at });
  await new Promise(setImmediate);
  await step(); await step();
  assert.deepEqual([sent, waits, next], [3, [70, 70], null]);
});

test('a camera with no picture is asked again after a rest, and a stopped one is not', async () => {
  const waits = []; let next = null;
  const later = (f, ms) => { waits.push(ms); next = f; };
  const stop = F.pump({ take: async () => null, send: () => assert.fail('nothing to send'), later, now: () => 0 });
  await new Promise(setImmediate);
  assert.deepEqual(waits, [1000]);
  stop(); await next();
  assert.equal(waits.length, 1);
});
