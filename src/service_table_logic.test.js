'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const T = require('./service_table_logic.js');
const G = require('./clip_grid_logic.js');

const main = { key: 'screen:main', type: 'screen', id: 'main', name: 'Main', members: ['main'] };
const wall = { key: 'canvas:c1', type: 'canvas', id: 'c1', name: 'LED wall', members: ['l', 'r'] };
const file = { kind: 'file', src: '/api/media/bin/file/a.mp4', name: 'a.mp4' };
const cue = () => ({ id: 'x', name: 'Worship', screens: {}, canvases: {}, cells: {} });

test('a box set and cleared, on a screen and on a canvas', () => {
  let c = T.setCell(cue(), main, { media: file, words: false });
  assert.deepEqual(T.cell(c, main), { media: file, words: false });
  c = T.setCell(c, wall, { media: file });
  assert.equal(T.cell(c, wall).media.src, file.src);
  c = T.setCell(T.setCell(c, main, { media: undefined, words: undefined }), wall, { media: undefined });
  assert.deepEqual(c.screens, {});
  assert.deepEqual(c.canvases, {});
});

test('what a mood writes survives the cue cleaner', () => {
  const c = T.setCell(T.setCell(cue(), main, { media: file, words: true }), wall, { media: 'main' });
  const back = G.normalize({ version: 1, columns: [c] }).columns[0];
  assert.equal(back.screens.main.media.src, file.src);
  assert.equal(back.screens.main.layers.bible, true);
  assert.equal(back.canvases.c1.plays, 'main');
  assert.equal(G.cleanScreens({ main: { media: { kind: 'file', src: 'http://evil/x.mp4' } } }).main, undefined);
});

test('a picture given to a screen before it joined a canvas is the canvas’s', () => {
  const col = { type: 'canvas', id: 'c', members: ['a', 'b'] };
  const media = { kind: 'file', src: '/a.mp4' };
  const cue = { screens: { a: { media, layers: { bible: false } } } };
  assert.deepEqual(T.cell(cue, col).media, media);
  const next = T.setCell(cue, col, { media: undefined });
  assert.equal(T.cell(next, col).media, undefined);
  assert.deepEqual(next.screens.a, { layers: { bible: false } });
});
test('a mood changes a canvas’s picture without losing its switches', () => {
  const col = { type: 'canvas', id: 'c', members: ['a', 'b'] };
  const cue = { screens: {}, canvases: { c: { built: true, layers: { slide: false }, plays: 'main' } } };
  assert.deepEqual(T.setCell(cue, col, { media: undefined }).canvases.c, { built: true, layers: { slide: false } });
  const off = T.setCell(cue, col, { words: false });
  assert.equal(T.cell(off, col).words, false);
  assert.deepEqual(off.screens, {});
});
