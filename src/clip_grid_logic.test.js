// Tests for src/clip_grid_logic.js — the clip grid's rules.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const G = require('./clip_grid_logic.js');

const layout = (id, extra = {}) => ({ id, name: id, videoId: '@first', layers: { bible: true, slide: true, media: true, timer: true, video: true }, overlays: null, themeId: null, ...extra });

test('a Layout becomes a column and comes back as the same Layout', () => {
  const cases = [
    layout('a'),
    layout('b', { videoId: null, layers: { bible: false, slide: true, media: false, timer: true, video: false }, overlays: ['logo'], themeId: 'screen-lower-third' }),
    layout('c', { videoId: 'cam-2', overlays: [] }),
  ];
  const grid = G.fromLayouts(cases);
  assert.equal(grid.columns.length, 3);
  cases.forEach((l, i) => assert.deepEqual(G.toLayout(grid.columns[i]), l));
});

test('nothing a Layout set is lost: video off, each words layer, the overlays and the theme', () => {
  const l = layout('x', { layers: { bible: false, slide: true, media: false, timer: true, video: false }, overlays: ['a', 'b'], themeId: 't1' });
  const c = G.fromLayouts([l]).columns[0];
  assert.deepEqual(c.cells.background, { kind: 'off' });
  assert.deepEqual(c.cells.words.layers, { bible: false, slide: true, media: false, timer: true });
  assert.deepEqual(c.cells.overlay, { kind: 'overlays', ids: ['a', 'b'] });
  assert.equal(c.themeId, 't1');
});

test('an empty cell leaves its layer as it was: a column with no clips changes nothing', () => {
  const col = G.newColumn(G.normalize(null), 'Prayer').columns[0];
  const plan = G.columnPlan(col);
  assert.deepEqual(plan.patch, { layers: {} });
  assert.equal(plan.light, null);
  assert.equal(plan.midi, null);
  assert.deepEqual(plan.skipped, []);
});

test('taking a clip out of a cell makes it empty again', () => {
  let grid = G.newColumn(G.normalize(null), 'Prayer');
  const id = grid.columns[0].id;
  grid = G.setClip(grid, id, 'words', { kind: 'words', layers: { bible: true, slide: true, media: true, timer: true } });
  assert.ok(grid.columns[0].cells.words);
  grid = G.setClip(grid, id, 'words', null);
  assert.equal(grid.columns[0].cells.words, undefined);
  assert.equal(G.setClip(grid, id, 'nonsense', { kind: 'off' }), grid);
});

test('a column fires its layers, its lights look and its MIDI together', () => {
  let grid = G.newColumn(G.normalize(null), 'Worship');
  const id = grid.columns[0].id;
  grid = G.setClip(grid, id, 'background', { kind: 'input', videoId: 'cam-1' });
  grid = G.setClip(grid, id, 'words', { kind: 'words', layers: { bible: false, slide: true, media: true, timer: true } });
  grid.columns[0].light = 'mood-worship';
  grid.columns[0].midi = { note: 60 };
  const plan = G.columnPlan(grid.columns[0]);
  assert.equal(plan.patch.videoId, 'cam-1');
  assert.deepEqual(plan.patch.layers, { video: true, bible: false, slide: true, media: true, timer: true });
  assert.equal(plan.light, 'mood-worship');
  assert.deepEqual(plan.midi, { note: 60 });
});

test('clips the Director cannot play yet are kept and reported, never fired', () => {
  let grid = G.newColumn(G.normalize(null), 'Altar call');
  const id = grid.columns[0].id;
  grid = G.setClip(grid, id, 'motion', { kind: 'motion', id: 'embers' });
  grid = G.setClip(grid, id, 'background', { kind: 'file', path: '/v/loop.mp4' });
  const col = grid.columns[0];
  assert.equal(col.cells.motion.id, 'embers');
  assert.equal(col.cells.background.path, '/v/loop.mp4');
  const plan = G.columnPlan(col);
  assert.deepEqual(plan.skipped.sort(), ['background', 'motion']);
  assert.deepEqual(plan.patch, { layers: {} });
  assert.equal(G.canPlay('background', { kind: 'file' }), false);
  assert.equal(G.canPlay('background', { kind: 'input' }), true);
});

test('stored junk is cleaned: unknown kinds, wrong rows, long names, duplicate ids, too many columns', () => {
  const raw = { columns: [
    { id: 'k', name: '  a   very  long name '.repeat(5), cells: { words: { kind: 'input' }, bogus: { kind: 'off' }, background: { kind: 'nope' }, overlay: { kind: 'overlays', ids: ['x', 3, 'y'] } } },
    { id: 'k', name: 'dup', cells: {} },
    null, 'x',
  ] };
  const g = G.normalize(raw);
  assert.equal(g.columns.length, 2);
  assert.notEqual(g.columns[0].id, g.columns[1].id);
  assert.ok(g.columns[0].name.length <= 40);
  assert.deepEqual(Object.keys(g.columns[0].cells), ['overlay']);
  assert.deepEqual(g.columns[0].cells.overlay.ids, ['x', 'y']);
  const many = G.normalize({ columns: Array.from({ length: 200 }, (_, i) => ({ id: 'c' + i, name: 'n' })) });
  assert.equal(many.columns.length, G.MAX_COLUMNS);
  assert.equal(G.normalize('x').columns.length, 0);
});

test('every grid has the normal screen and no LED wall unless one is added on purpose', () => {
  const g = G.normalize(null);
  assert.deepEqual(g.screens.map(s => s.kind), ['screen']);
  assert.equal(G.hasWall(g), false);
  const w = G.addWall(g, 'Main wall');
  assert.equal(G.hasWall(w), true);
  assert.equal(w.screens.length, 2);
  assert.equal(G.normalize({ screens: [{ id: 'main', kind: 'wall' }] }).screens.length, 1);
});

test('Layouts saved later appear as new columns; existing columns are left alone', () => {
  const first = G.fromLayouts([layout('a'), layout('b')]);
  const edited = G.setClip(first, 'a', 'background', { kind: 'off' });
  const next = G.addNewLayouts(edited, [layout('a'), layout('b'), layout('c')]);
  assert.deepEqual(next.columns.map(c => c.id), ['a', 'b', 'c']);
  assert.deepEqual(next.columns[0].cells.background, { kind: 'off' });
  assert.equal(G.addNewLayouts(edited, [layout('a')]), edited);
});

test('the app’s grid is the saved one, or the Layouts the first time, and nothing breaks with neither', () => {
  assert.equal(G.gridFor({ directorLooks: [layout('a')] }).columns.length, 1);
  assert.equal(G.gridFor({}).columns.length, 0);
  assert.equal(G.gridFor(null).columns.length, 0);
  const saved = G.fromLayouts([layout('a')]);
  assert.equal(G.gridFor({ clipGrid: saved, directorLooks: [layout('a'), layout('z')] }).columns.length, 2);
});

test('Alt+number and OSC reach the nth column, one to nine, and nothing past the end', () => {
  const g = G.fromLayouts([layout('a'), layout('b')]);
  assert.equal(G.columnAt(g, 1).id, 'a');
  assert.equal(G.columnAt(g, 2).id, 'b');
  assert.equal(G.columnAt(g, 3), null);
  assert.equal(G.columnAt(g, 0), null);
  assert.equal(G.columnAt(g, 1.5), null);
});

test('while the grid is the master the Layouts are its columns in order, so Layout N is column N', () => {
  const g = G.fromLayouts([layout('a'), layout('b', { videoId: null, layers: { bible: false, slide: true, media: true, timer: true, video: false } })]);
  const edited = G.setClip(g, 'a', 'words', { kind: 'words', layers: { bible: false, slide: true, media: true, timer: true } });
  const out = G.mirrorLayouts(edited);
  assert.deepEqual(out.map(l => l.id), ['a', 'b']);
  assert.equal(out[0].layers.bible, false);
  assert.equal(out[1].layers.video, false);
  assert.deepEqual(out[1], { id: 'b', name: 'b', videoId: null, layers: { bible: false, slide: true, media: true, timer: true, video: false }, overlays: null, themeId: null });
});
