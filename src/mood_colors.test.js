const test = require('node:test');
const assert = require('node:assert/strict');
const MC = require('./mood_colors.js');
const G = require('./clip_grid_logic.js');
const S = require('./screens_logic.js');
const T = require('./service_table_logic.js');

const COLORS = { main: '#102080', second: '#c04040', light: '#ffe0c0' };
const TINT = ['#102080', '#c04040', '#ffe0c0'];
const A = { kind: 'file', src: '/api/media/bin/file/a.mp4', name: 'A' };
const px = (...colors) => colors.flatMap(([r, g, b, n]) => Array.from({ length: n }, () => [r, g, b, 255]).flat());
const hue = (hex) => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)), hi = Math.max(r, g, b), c = hi - Math.min(r, g, b);
  return 60 * (hi === r ? ((g - b) / c + 6) % 6 : hi === g ? (b - r) / c + 2 : (r - g) / c + 4);
};
const near = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b)) <= 12;

test('three blends come from the picture: its own colours, softer, and with the opposite colour', () => {
  const [matched, soft, contrast] = MC.suggest(px([20, 40, 200, 70], [200, 40, 30, 30]));
  assert.ok(near(hue(matched.colors.main), 232), matched.colors.main);
  assert.ok(near(hue(matched.colors.second), 4), matched.colors.second);
  assert.ok(near(hue(soft.colors.main), 232));
  assert.ok(near(hue(contrast.colors.second), 52), contrast.colors.second);
});
test('a picture with no colour, or none that can be read, gets three general blends', () => {
  [px([90, 90, 90, 50]), []].forEach(p => {
    const list = MC.suggest(p);
    assert.equal(list.length, 3);
    list.forEach(b => assert.ok(MC.clean(b.colors), b.name));
  });
});
test('colours are kept only when all three are real', () => {
  assert.equal(MC.clean({ main: '#102080', second: 'red', light: '#ffffff' }), null);
  assert.deepEqual(MC.clean(Object.assign({ other: 1 }, COLORS)), COLORS);
});
test('only backgrounds that ask for them go up in the mood\'s colours', () => {
  const grid = G.normalize({ columns: [{ id: 'm', name: 'M', colors: COLORS, every: {}, cells: { background: { kind: 'file', path: A.src, name: 'A', tint: true } },
    screens: { own: { built: true, media: A }, dyed: { built: true, media: Object.assign({ tint: true }, A) } }, canvases: { c: { built: true, plays: 'media', media: Object.assign({ tint: true }, A) } } }] });
  const plan = G.columnPlan(grid.columns[0]);
  assert.deepEqual(plan.clips.background.tint, TINT);
  assert.equal(plan.screens.own.media.tint, undefined);
  assert.deepEqual(plan.screens.dyed.media.tint, TINT);
  assert.deepEqual(S.cleanMedia(plan.canvases.c.media).tint, TINT, 'the canvas keeps them');
});
test('a mood with no colours shows its files as they are', () => {
  const grid = G.normalize({ columns: [{ id: 'm', name: 'M', every: {}, cells: { background: { kind: 'file', path: A.src, name: 'A', tint: true } } }] });
  assert.equal(G.columnPlan(grid.columns[0]).clips.background.tint, undefined);
});
test('a new picture chosen in the service table keeps using the mood\'s colours', () => {
  const B = { kind: 'file', src: '/api/media/bin/file/b.mp4', name: 'B' };
  const c = { every: { layers: {} }, cells: { background: { kind: 'file', path: A.src, name: 'A', tint: true } } };
  assert.equal(T.setCell(c, T.EVERY, { media: B }).cells.background.tint, true);
  assert.ok(!T.setCell(c, T.EVERY, { media: Object.assign({ tint: false }, B) }).cells.background.tint);
});
test('a background that comes with Kairo takes the mood\'s colours, or gives it its own', () => {
  const pick = { kind: 'file', src: '/api/media/folders/kairo/file/Halo.mp4', name: 'Halo', tint: MC.WEARS.Halo };
  const fresh = MC.forMood(pick, null);
  assert.equal(fresh.media.tint, true);
  assert.deepEqual(MC.KEYS.map(k => fresh.colors[k]), MC.WEARS.Halo);
  const mine = { main: '#112233', second: '#445566', light: '#778899' };
  assert.deepEqual(MC.forMood(pick, mine).colors, mine);
  assert.equal(MC.forMood(A, null).media, A, 'any other file is left as it is');
  assert.equal(MC.forMood('none', mine).media, 'none');
  assert.equal(MC.ownColors('/api/media/bin/file/Halo.mp4'), null);
  assert.equal(MC.ownColors('/api/media/folders/kairo/file/Starfield.jpg'), null);
});
test('every background that comes with Kairo has colours of its own, a still, and every set has its entry', () => {
  const fs = require('fs'), path = require('path');
  const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'crates', 'kairo-server', 'data', 'background_catalog.json'), 'utf8'));
  const names = catalog.map(e => e.name.replace('.mp4', '')).sort();
  assert.deepEqual(names, Object.keys(MC.WEARS).sort());
  names.forEach(n => assert.ok(fs.existsSync(path.join(__dirname, '..', 'backgrounds', 'stills', `${n}.jpg`)), `${n} has no still`));
  Object.values(MC.WEARS).forEach(t => assert.ok(MC.cleanTint(t)));
});
test('a thumbnail is coloured as the screens are', () => {
  const t = [[100, 0, 0], [0, 100, 0], [0, 0, 100]];
  assert.deepEqual(MC.inColors(0, t), [8, 0, 0]);
  assert.deepEqual(MC.inColors(0.4, t), [100, 0, 0]);
  assert.deepEqual(MC.inColors(0.72, t), [0, 100, 0]);
  assert.deepEqual(MC.inColors(1, t), [0, 0, 100]);
});

test('one colour gives three: kept as it is, a deeper main under a bright one', () => {
  const dark = MC.fromOne('#1D4ED8');
  assert.equal(dark.main, '#1d4ed8');
  assert.ok(near(hue(dark.second), hue('#1d4ed8')) && near(hue(dark.light), hue('#1d4ed8')));
  const bright = MC.fromOne('#ff8a12');
  assert.equal(bright.second, '#ff8a12');
  assert.ok(near(hue(bright.main), hue('#ff8a12')), bright.main);
  assert.equal(MC.fromOne('orange'), null);
});

test('a slide look gives its three colours, dark backdrop left out, lightest last', () => {
  assert.deepEqual(MC.fromLook({ bg: '#160A08', bg2: '#6B2313', text: '#FBF1E6', accent: '#F4A85F' }), { main: '#6b2313', second: '#f4a85f', light: '#fbf1e6' });
  assert.deepEqual(MC.fromLook({ bg: '#F5EEE4', bg2: '#E8CDB7', text: '#2A1C15', accent: '#A9432A' }), { main: '#a9432a', second: '#e8cdb7', light: '#f5eee4' });
  assert.equal(MC.fromLook({ bg: '#000000' }), null);
});

test('a grey pixel keeps its brightness, and a full colour does not count as dark', () => {
  for (const v of [0, 1, 127, 254, 255]) assert.equal(MC.brightness(v, v, v), v);
  assert.ok(MC.brightness(0, 0, 255) > 180);
});
