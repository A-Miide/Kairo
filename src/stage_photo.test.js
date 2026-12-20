'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('./stage_photo.js');

// A made-up stage photo: dark room, a red centre wall, a green "[" bracket, a blue screen that is not on, specks.
function photo() {
  const w = 200, h = 100, d = new Uint8ClampedArray(w * h * 4);
  const put = (x, y, r, g, b) => { const i = (y * w + x) * 4; d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(x, y, 20 + (x % 7), 18, 25);        // dim, noisy room
  for (let y = 20; y < 70; y++) for (let x = 60; x < 140; x++) put(x, y, 230, 40, 30);            // centre: red
  for (let y = 10; y < 80; y++) for (let x = 20; x < 45; x++) {                                     // "[": green
    if (x < 28 || y < 18 || y >= 72) put(x, y, 40, 220, 60);
  }
  put(170, 50, 30, 40, 230); put(171, 50, 30, 40, 230);                                              // a blue speck
  return { w, h, d };
}

test('each colour is found where it stands', () => {
  const { w, h, d } = photo();
  const [red, green, blue] = P.detect(d, w, h, ['#ff0000', '#00ff00', '#0000ff']);
  assert.ok(red.found && green.found);
  assert.deepEqual(red.box, { x: 0.3, y: 0.2, w: 0.4, h: 0.5 });
  assert.deepEqual(green.box, { x: 0.1, y: 0.1, w: 0.125, h: 0.7 });
  assert.equal(blue.found, false, 'a speck is not a screen');
});

test('a full rectangle has no cut-out; a bracket keeps its shape', () => {
  const { w, h, d } = photo();
  const [red, green] = P.detect(d, w, h, ['#ff0000', '#00ff00']);
  assert.equal(red.cells.bits, null);
  const g = green.cells, at = (c, r) => g.bits[r * g.w + c];
  assert.ok(g.h > g.w, 'taller than wide');
  assert.equal(at(0, Math.floor(g.h / 2)), '1', 'the upright is lit');
  assert.equal(at(g.w - 1, Math.floor(g.h / 2)), '0', 'the open side is not');
  assert.equal(at(g.w - 1, 0), '1', 'the top bar is lit');
});

test('colours that look alike in hue but are grey or dark are not screens', () => {
  const d = new Uint8ClampedArray(4 * 4 * 4).fill(0);
  for (let i = 0; i < 16; i++) { d[i * 4] = 120; d[i * 4 + 1] = 110; d[i * 4 + 2] = 110; d[i * 4 + 3] = 255; }
  assert.equal(P.detect(d, 4, 4, ['#ff0000'], { speck: 0 })[0].found, false);
});

test('bright areas are found without any colours: the screens, not the specks', () => {
  const { w, h, d } = photo();
  const r = P.regions(d, w, h);
  assert.ok(r.length >= 2);
  assert.deepEqual(r[0].box, { x: 0.3, y: 0.2, w: 0.4, h: 0.5 }, 'the wall, largest first');
  assert.ok(r.some(a => Math.abs(a.box.x - 0.1) < 0.02 && a.cells.bits), 'the bracket, with its shape');
  assert.ok(!r.some(a => a.box.x > 0.8), 'no speck');
});

test('a screen with dark text in it stays one area', () => {
  const w = 60, h = 40, d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, on = x >= 10 && x < 50 && y >= 10 && y < 30, text = on && y === 20 && x % 3 === 0;
    const c = on && !text ? 240 : 15; d[i] = d[i + 1] = d[i + 2] = c; d[i + 3] = 255;
  }
  const r = P.regions(d, w, h);
  assert.equal(r.length, 1);
});

test('areas: lit colours named first, other bright areas offered once', () => {
  const { w, h, d } = photo();
  const a = P.areas(d, w, h, ['#00ff00']);
  assert.equal(a[0].screen, 0);
  assert.equal(a.filter(x => x.screen === -1 && Math.abs(x.box.x - 0.1) < 0.02).length, 0, 'the bracket is not offered twice');
  assert.ok(a.some(x => x.screen === -1 && Math.abs(x.box.x - 0.3) < 0.01));
});
