// A mood's "every screen": one picture on every screen but the Monitors, with exceptions.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('./screens_logic.js');
const G = require('./clip_grid_logic.js');
const T = require('./service_table_logic.js');

const A = { kind: 'file', src: '/api/media/bin/file/a.mp4', name: 'a.mp4' };
const B = { kind: 'picture', src: '/api/media/bin/file/b.jpg', name: 'b.jpg' };
const clean = (c) => G.normalize({ columns: [Object.assign({ id: 'm', name: 'Worship' }, c)] }).columns[0];
const plan = (c) => G.columnPlan(clean(c));
const everyA = (more) => Object.assign({ every: { layers: { slide: false } }, cells: { background: { kind: 'file', path: A.src, name: A.name } } }, more);
const wall = { canvas: { id: 'w' }, lead: 'l', members: ['l', 'r'] };
const across = { l: wall, r: wall };

test('every screen follows the main background, one added later included', () => {
  const p = plan(everyA());
  assert.equal(p.clips.background.src, A.src);
  for (const ids of [['a', 'b'], ['a', 'b', 'added-later']]) {
    const rows = S.moodRows(p, ids, {});
    assert.deepEqual(Object.keys(rows), ids);
    ids.forEach(id => { assert.equal(rows[id].media, 'main'); assert.equal(rows[id].layers.slide, false); });
  }
});

test('a screen can have its own picture, or be left as it is', () => {
  const rows = S.moodRows(plan(everyA({ screens: { own: { built: true, media: B }, same: { built: true }, still: { leave: true } } })), ['own', 'same', 'still', 'rest'], {});
  assert.equal(rows.own.media.src, B.src);
  assert.equal(rows.same.media, 'main');
  assert.equal('still' in rows, false);
  assert.equal(rows.rest.layers.slide, false);
});

test('a canvas takes the main picture across its screens, has its own, or is left', () => {
  assert.deepEqual(S.canvasPlay(plan(everyA()), 'w', wall.members), { plays: 'main' });
  assert.equal(S.moodRow(plan(everyA()), 'r', across).layers.slide, false);
  const own = plan(everyA({ canvases: { w: { built: true, plays: 'media', media: B } } }));
  assert.equal(S.canvasPlay(own, 'w', wall.members).media.src, B.src);
  assert.equal(S.canvasPlay(plan(everyA({ canvases: { w: { built: true } } })), 'w', wall.members).plays, 'main');
  const left = plan(everyA({ canvases: { w: { leave: true } } }));
  assert.equal(S.canvasPlay(left, 'w', wall.members), null);
  assert.equal(S.moodRow(left, 'l', across), null);
});

test('with no picture chosen, the screens keep theirs; the theme’s background takes the last one down', () => {
  const kept = plan({ every: {} });
  assert.deepEqual(kept.clips, {});
  assert.equal(S.moodRow(kept, 'a', {}).media, undefined);
  assert.equal(S.canvasPlay(kept, 'w', wall.members), null);
  const theme = plan({ every: {}, cells: { background: { kind: 'none' } } });
  assert.equal(theme.clips.background, null);
  assert.deepEqual(theme.patch.layers, {});   // the camera is not touched
  assert.equal(S.moodRow(theme, 'a', {}).media, 'main');
});

test('a mood made before this sets only the screens it names', () => {
  const p = plan({ screens: { a: { built: true, media: A } }, cells: {} });
  assert.equal(p.every, null);
  assert.deepEqual(Object.keys(S.moodRows(p, ['a', 'b'], {})), ['a']);
  assert.equal(S.canvasPlay(p, 'w', wall.members), null);
  assert.notEqual(G.newColumn(G.normalize(null), 'New').columns[0].every, null);
});

test('the service table: every screen, then the exceptions', () => {
  const side = { key: 'screen:s', type: 'screen', id: 's', members: ['s'] };
  let c = T.setCell(clean({ every: { layers: { slide: false } } }), T.EVERY, { media: A });
  assert.deepEqual(T.cell(c, T.EVERY).media, A);
  assert.equal(T.cell(c, side).media, undefined);
  assert.deepEqual(T.shown(c, side).media, A);
  c = T.setCell(c, side, { media: B });
  assert.equal(T.shown(c, side).media.src, B.src);
  assert.equal(c.screens.s.layers.slide, false);   // its switches stay
  c = T.setCell(c, side, { media: undefined });
  assert.deepEqual(T.shown(c, side).media, A);
  assert.equal(T.shown(clean(Object.assign({}, c, { screens: { s: { leave: true } } })), side).media, undefined);
  assert.equal(T.cell(T.setCell(c, T.EVERY, { media: undefined }), T.EVERY).media, undefined);
});

test('several screens are set together: each becomes its own, the rest keep following', () => {
  const ML = require('./mood_logic.js');
  const screens = ['a', 'b', 'c'].map((id) => ({ id, name: id }));
  const mood = clean(T.setCell(clean({ every: { layers: { slide: false } } }), T.EVERY, { media: A }));
  const set = clean(Object.assign({}, mood, ML.withParts(mood, screens.slice(0, 2), { media: B }, {})));
  assert.deepEqual(screens.map((sc) => ML.partOf(set, sc, {})), ['own', 'own', 'every']);
  assert.deepEqual(screens.slice(0, 2).map((sc) => ML.pictureOf(set, sc).src), [B.src, B.src]);
  assert.equal(set.screens.a.layers.slide, false, 'starting from what all screens show');
  const words = clean(Object.assign({}, set, ML.withParts(set, screens, { layers: { slide: true } }, {})));
  assert.deepEqual(screens.map((sc) => words.screens[sc.id].layers.slide), [true, true, true]);
  assert.equal(ML.pictureOf(words, screens[0]).src, B.src, 'what was not set is kept');
  const back = clean(Object.assign({}, words, ML.setParts(words, screens, 'every', {})));
  assert.deepEqual(screens.map((sc) => ML.partOf(back, sc, {})), ['every', 'every', 'every']);
});
