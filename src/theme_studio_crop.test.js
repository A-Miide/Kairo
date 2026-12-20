// The crop tool's arithmetic (theme_studio_crop.js).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pictureAsBox, cropOpen, cropDrag, cropPan, cropPreset, cropClose } = require('./theme_studio_crop.js');

const HD = { w: 1920, h: 1080 };
const near = (a, b, msg) => Object.keys(b).forEach(k => assert.ok(Math.abs(a[k] - b[k]) < 0.6, `${msg || ''} ${k}: ${a[k]} is not ${b[k]}`));
const square = { w: 1000, h: 1000 };
const full = { x: 0, y: 0, w: 1920, h: 1080 };

test('a fitted picture opens at the shape it is drawn, the frame round all of it', () => {
  const st = cropOpen({ pos: full, fit: 'contain' }, square, HD);
  near(st.F, { x: 420, y: 0, w: 1080, h: 1080 });
  near(st.P, st.F);
});
test('a picture that fills its box opens with the cut-off part outside the frame', () => {
  const st = cropOpen({ pos: full, fit: 'cover' }, square, HD);
  near(st.F, full);
  near(st.P, { x: 0, y: -420, w: 1920, h: 1920 });
});
test('a side trims, never past the picture nor to nothing', () => {
  const st = cropOpen({ pos: full, fit: 'contain' }, square, HD);
  near(cropDrag(st, 'w', 270, 0).F, { x: 690, y: 0, w: 810, h: 1080 });
  near(cropDrag(st, 'w', -500, 0).F, st.F);
  assert.ok(cropDrag(st, 'e', -5000, 0).F.w >= 20);
});
test('a kept shape holds from a corner and from a side', () => {
  const st = cropPreset(cropOpen({ pos: full, fit: 'contain' }, square, HD), 16 / 9);
  for (const [dir, dx, dy] of [['se', -200, -10], ['nw', 90, 200], ['e', -300, 0], ['n', 0, 100]]) {
    const { F } = cropDrag(st, dir, dx, dy, 16 / 9);
    assert.ok(Math.abs(F.w / F.h - 16 / 9) < 0.001, dir);
  }
});
test('moving the picture always leaves the frame filled', () => {
  const st = cropPreset(cropOpen({ pos: full, fit: 'contain' }, square, HD), 16 / 9);
  const { F, P } = cropPan(st, 0, 9999);
  near({ top: P.y }, { top: F.y });
  near({ b: cropPan(st, 0, -9999).P.y + P.h }, { b: F.y + F.h });
});
test('what is kept opens again exactly as it was left', () => {
  const layer = { pos: full, fit: 'contain' };
  let st = cropDrag(cropOpen(layer, square, HD), 'nw', 200, 300);
  const kept = cropClose(st, square, HD);
  const again = cropOpen({ ...layer, ...kept }, square, HD);
  near(again.F, st.F); near(again.P, st.P);
  assert.ok(Math.abs(kept.crop.ar - kept.pos.w / kept.pos.h) < 0.01);
});
test('the whole picture is no crop, and turned or on a portrait canvas it stays where it was', () => {
  assert.equal(cropClose(cropOpen({ pos: full, fit: 'contain' }, square, HD), square, HD).crop, null);
  const tall = { w: 1080, h: 1920 }, layer = { pos: full, fit: 'contain' };
  const st = cropDrag(cropOpen(layer, square, tall), 's', 0, -300);
  near(cropOpen({ ...layer, ...cropClose(st, square, tall) }, square, tall).F, st.F);
  // Turned a quarter, the bottom third cut: the middle of what is left moves to the right, not up.
  const turned = cropDrag(cropOpen(layer, square, HD), 's', 0, -300);
  const { pos } = cropClose(turned, square, HD, 90);
  near({ cx: pos.x + pos.w / 2, cy: pos.y + pos.h / 2 }, { cx: 960 + 150, cy: 540 });
});
test('a picture fitted or covering becomes one that fills its box, looking the same', () => {
  const fitted = pictureAsBox({ pos: full, fit: 'contain' }, square, HD);
  assert.deepEqual(fitted, { pos: { x: 420, y: 0, w: 1080, h: 1080 }, crop: null, fit: 'fill' });
  const covering = pictureAsBox({ pos: full, fit: 'cover' }, square, HD);
  assert.deepEqual(covering.pos, full);
  near(covering.crop, { l: 0, r: 0 });
  assert.ok(Math.abs(covering.crop.t - 420 / 1920) < 0.001 && Math.abs(covering.crop.b - 420 / 1920) < 0.001);
  // One already cropped keeps its crop.
  const cropped = { pos: { x: 0, y: 0, w: 500, h: 1000 }, fit: 'contain', crop: { l: 0.5, t: 0, r: 0, b: 0, ar: 0.5 } };
  assert.equal(pictureAsBox(cropped, square, HD).crop.l, 0.5);
});
