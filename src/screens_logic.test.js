'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('./screens_logic.js');

const mon = (index, name, width, height, left, top) => ({ index, name, width, height, left, top, isPrimary: index === 0 });
const base = () => ({
  primaryDisplayName: 'Main screen',
  extraDisplays: [{ id: 'display-2', name: 'Side left' }, { id: 'monitor-1', name: 'Monitor', kind: 'monitor' }],
  ndiOutputs: [{ id: 'ndi-1', name: 'NDI Output', sourceName: 'KAIRO', width: 1920, height: 1080, enabled: true }],
  syphonOutputs: [],
  decklinkOutputs: [{ id: 'dl-1', name: 'Wall feed', device: 'card0', deviceName: 'Quad', mode: '4K', width: 3840, height: 2160, fps: 30 }],
});

test('every output becomes one screen with its own id, in a steady order', () => {
  const list = S.fromSettings(base(), [], 'display-1');
  assert.deepStrictEqual(list.map(x => x.id), ['display-1', 'display-2', 'monitor-1', 'ndi-1', 'dl-1']);
  assert.deepStrictEqual(list.map(x => x.kind), ['audience', 'audience', 'stage', 'stream', 'stream']);
  assert.strictEqual(list[0].name, 'Main screen');
});

test('the per-output switches come along unchanged, so the id still finds them', () => {
  const st = base();
  st.outputThemes = { 'display-2': 'theme-a' };
  st.outputLayers = { 'display-2': { bible: false } };
  st.outputTextOnly = { 'monitor-1': true };
  st.outputFit = { 'ndi-1': 'cover' };
  const list = S.fromSettings(st, [], 'display-1');
  const side = S.byId(list, 'display-2');
  assert.strictEqual(side.shows.theme, 'theme-a');
  assert.strictEqual(side.shows.layers.bible, false);
  assert.strictEqual(side.shows.layers.slide, true);
  assert.strictEqual(S.byId(list, 'monitor-1').shows.textOnly, true);
  assert.strictEqual(S.byId(list, 'ndi-1').shows.fit, 'cover');
  assert.strictEqual(side.shows.keying, null);
});

test('a new screen goes nowhere until it is patched', () => {
  const list = S.fromSettings(base(), [mon(0, 'Built-in', 1440, 900, 0, 0)], 'display-1');
  assert.strictEqual(list[0].goes.type, 'none');
});

test('a display is recognised by name and size, so swapping two monitors keeps each picture', () => {
  const st = base();
  st.outputScreens = {
    'display-1': { name: 'LG TV', width: 1920, height: 1080, left: 0, top: 0 },
    'display-2': { name: 'Epson', width: 1920, height: 1080, left: 1920, top: 0 },
  };
  // the OS now lists them the other way round
  const detected = [mon(0, 'Epson', 1920, 1080, 0, 0), mon(1, 'LG TV', 1920, 1080, 1920, 0)];
  const list = S.fromSettings(st, detected, 'display-1');
  assert.strictEqual(list[0].goes.index, 1);
  assert.strictEqual(list[1].goes.index, 0);
  assert.ok(list[0].goes.connected && list[1].goes.connected);
});

test('two identical monitors are told apart by the nearest saved position, each used once', () => {
  const st = base();
  st.outputScreens = {
    'display-1': { name: 'Same', width: 1920, height: 1080, left: 0, top: 0 },
    'display-2': { name: 'Same', width: 1920, height: 1080, left: 1920, top: 0 },
  };
  const detected = [mon(0, 'Same', 1920, 1080, 1920, 0), mon(1, 'Same', 1920, 1080, 0, 0)];
  const list = S.fromSettings(st, detected, 'display-1');
  assert.strictEqual(list[0].goes.index, 1);
  assert.strictEqual(list[1].goes.index, 0);
});

test('a screen saved before names were kept still finds its display by size and position', () => {
  const st = base();
  st.outputScreens = { 'display-1': { width: 1920, height: 1080, left: 0, top: 0 } };
  const list = S.fromSettings(st, [mon(0, 'LG TV', 1920, 1080, 0, 0)], 'display-1');
  assert.strictEqual(list[0].goes.index, 0);
  assert.ok(list[0].goes.connected);
});

test('a display that is unplugged is said so, and check() reports it', () => {
  const st = base();
  st.outputScreens = { 'display-2': { name: 'Epson', width: 1920, height: 1080, left: 1920, top: 0 } };
  const list = S.fromSettings(st, [mon(0, 'LG TV', 1920, 1080, 0, 0)], 'display-1');
  const side = S.byId(list, 'display-2');
  assert.strictEqual(side.goes.connected, false);
  assert.ok(S.check(list).some(p => /not connected/.test(p)));
});

test('check() warns about two screens on one display and about repeated names', () => {
  const st = base();
  st.extraDisplays[0].name = 'Main screen';
  st.outputScreens = {
    'display-1': { name: 'A', width: 1920, height: 1080, left: 0, top: 0 },
    'display-2': { name: 'A', width: 1920, height: 1080, left: 0, top: 0 },
  };
  const list = S.fromSettings(st, [mon(0, 'A', 1920, 1080, 0, 0)], 'display-1');
  const problems = S.check(list);
  assert.ok(problems.some(p => /called/.test(p)));
  assert.strictEqual(list[1].goes.connected, false);   // the one display is taken by the first screen
});

test('sizes and ratios are said plainly; a wide wall reads as a ratio', () => {
  const st = base();
  st.ndiOutputs[0].width = 3840; st.ndiOutputs[0].height = 1080;
  const list = S.fromSettings(st, [], 'display-1');
  const wall = S.byId(list, 'ndi-1');
  assert.strictEqual(S.sizeText(wall), '3840 × 1080');
  assert.strictEqual(S.ratioText(wall), '32:9');
  assert.strictEqual(S.sizeText(list[0]), 'Size follows the display');
  assert.strictEqual(S.ratioText({ size: { width: 1920, height: 1080 } }), '16:9');
});

test('shape is cleaned: blend and gamma capped, a mask only from the Media Bin', () => {
  const sh = S.cleanShape({ radius: 9, mask: 'https://x/y.png', blend: { left: 0.4, right: 3, top: -1 }, gamma: 40 });
  assert.strictEqual(sh.radius, 0.5);
  assert.strictEqual(sh.gamma, 4);
  assert.strictEqual(S.cleanShape(null).gamma, 2.2);
  assert.strictEqual(sh.mask, null);
  assert.deepStrictEqual(sh.blend, { left: 0.4, top: 0, right: 0.5, bottom: 0 });
  assert.ok(S.isFlat(S.cleanShape(null)));
  assert.ok(!S.isFlat({ radius: 0.1 }));
  assert.strictEqual(S.cleanShape({ mask: '/api/media/walls/shape.png' }).mask, '/api/media/walls/shape.png');
});

test('corners can be set one by one; one value keeps the plain rounded rectangle', () => {
  const sh = S.cleanShape({ corners: [0.2, 0, 9, -1] });
  assert.deepStrictEqual(sh.corners, [0.2, 0, 0.5, 0]);
  assert.strictEqual(S.cleanShape({ radius: 0.1 }).corners, null);
  assert.ok(!S.isFlat({ corners: [0, 0.1, 0, 0] }));
  assert.ok(S.isFlat({ corners: [0, 0, 0, 0] }));
  const own = S.maskLayers({ corners: [0.2, 0, 0, 0] }, 100, 50);
  assert.ok(decodeURIComponent(own.image).includes('<path'));
  assert.ok(decodeURIComponent(S.maskLayers({ radius: 0.2 }, 100, 50).image).includes('<rect'));
});

test('kind, shape and place saved in screenSetup are applied; junk is dropped', () => {
  const st = base();
  st.screenSetup = { 'display-2': { kind: 'wall', shape: { radius: 0.1 }, plan: { x: 2, y: 0.25 } }, bad: 5, 'ndi-1': { kind: 'nonsense' } };
  const list = S.fromSettings(st, [], 'display-1');
  const side = S.byId(list, 'display-2');
  assert.strictEqual(side.kind, 'wall');
  assert.strictEqual(side.shape.radius, 0.1);
  assert.deepStrictEqual(side.plan, { x: 1, y: 0.25 });
  assert.strictEqual(S.byId(list, 'ndi-1').kind, 'stream');   // unknown kind falls back to what the output is
  assert.strictEqual(S.byId(list, 'display-1').plan, null);
});

test('withSetup changes one screen and leaves the others', () => {
  const st = base();
  st.screenSetup = { 'display-2': { kind: 'wall', shape: { radius: 0.1 }, plan: null } };
  const next = S.withSetup(st, 'display-1', { kind: 'stage' });
  assert.strictEqual(next['display-1'].kind, 'stage');
  assert.strictEqual(next['display-2'].kind, 'wall');
  assert.strictEqual(next['display-2'].shape.radius, 0.1);
});

test('nothing in the settings breaks it', () => {
  assert.deepStrictEqual(S.fromSettings(null, null, null), []);
  assert.deepStrictEqual(S.fromSettings({ extraDisplays: [null, {}, { id: 5 }], ndiOutputs: 'x' }, [], 'display-1').map(x => x.id), ['display-1']);
  assert.deepStrictEqual(S.check([]), []);
});

test('describing where a screen goes covers every kind', () => {
  const list = S.fromSettings(base(), [], 'display-1');
  assert.strictEqual(S.kindName('wall'), 'LED wall');
  assert.strictEqual(S.byId(list, 'dl-1').goes.fps, 30);
});

test('what a screen shows follows the app\'s own defaults: video input off, alerts on only for a stage monitor', () => {
  const list = S.fromSettings(base(), [], 'display-1');
  const main = S.byId(list, 'display-1'), stage = S.byId(list, 'monitor-1');
  assert.deepStrictEqual(main.shows.layers, { bible: true, slide: true, timer: true, media: true, overlay: true, message: false, video: false });
  assert.strictEqual(stage.shows.layers.message, true);
  assert.deepStrictEqual(S.layersOn(main).map(l => l.id), ['bible', 'slide', 'timer', 'media', 'overlay']);
});

test('stageLayout keeps true proportions on one scale and fits the box', () => {
  const r = S.stageLayout([{ id: 'wall', w: 1920, h: 1080 }, { id: 'side', w: 1080, h: 1920 }], 1000, 400, 10);
  assert.strictEqual(r.length, 2);
  assert.ok(Math.abs(r[0].w / r[0].h - 1920 / 1080) < 1e-9);
  assert.ok(Math.abs(r[1].w / r[1].h - 1080 / 1920) < 1e-9);
  assert.ok(Math.abs(r[0].h / r[1].h - 1080 / 1920) < 1e-9, 'one scale for all');
  assert.ok(r[1].x + r[1].w <= 1000 + 1e-9 && r[1].h <= 400 + 1e-9);
});

test('stageLayout goes by plan position when every screen has one', () => {
  const r = S.stageLayout([{ id: 'b', w: 100, h: 100, plan: { x: 0.9, y: 0.5 } }, { id: 'a', w: 100, h: 100, plan: { x: 0.1, y: 0.5 } }], 500, 100, 0);
  assert.deepStrictEqual(r.map(x => x.id), ['a', 'b']);
});

test('stageLayout draws nothing without screens or room', () => {
  assert.deepStrictEqual(S.stageLayout([], 100, 100), []);
  assert.deepStrictEqual(S.stageLayout([{ id: 'a', w: 10, h: 10 }], 0, 100), []);
});

test('stageLayout splits four wide screens into two rows when that makes them bigger', () => {
  const four = ['a', 'b', 'c', 'd'].map(id => ({ id, w: 1920, h: 1080 }));
  const r = S.stageLayout(four, 800, 400, 10);
  assert.strictEqual(new Set(r.map(x => Math.round(x.y))).size, 2, 'two rows');
  assert.ok(r.every(x => x.x >= -1e-9 && x.x + x.w <= 800 + 1e-9 && x.y >= -1e-9 && x.y + x.h <= 400 + 1e-9));
  assert.ok(r[0].w > 800 / 4, 'bigger than four in a row');
});

// ── Canvases (ported from the reference app's Engine/Canvases.swift and its self-tests) ──
test('a canvas decodes with the reference defaults', () => {
  assert.deepStrictEqual(S.cleanCanvas({ name: 'Wide' }, 0), { id: 'canvas-1', name: 'Wide', width: 5760, height: 1080, followsMain: true, spans: true, shares: true, media: null, overlap: 0, stage: null });
  assert.strictEqual(S.cleanCanvas({ width: 3 }).width, 16, 'at least 16');
  assert.strictEqual(S.cleanCanvas({}).name, 'Canvas');
});

test('14.canvasPart.partial: a part given in pieces keeps the rest whole', () => {
  assert.deepStrictEqual(S.cleanPart({ w: 0.5 }), { x: 0, y: 0, w: 0.5, h: 1 });
});

test('slices are equal parts left to right, and an index past the end is the last', () => {
  assert.deepStrictEqual(S.slice(0, 3), { x: 0, y: 0, w: 1 / 3, h: 1 });
  assert.deepStrictEqual(S.slice(5, 2), { x: 0.5, y: 0, w: 0.5, h: 1 });
  assert.deepStrictEqual(S.slice(0, 0), { x: 0, y: 0, w: 1, h: 1 });
});

test('split gives the screens on a canvas equal slices in list order, and leaves the rest', () => {
  const setup = { a: { canvas: { id: 'c' } }, b: { canvas: { id: 'c' } }, d: { kind: 'stage' } };
  const out = S.split(setup, [{ id: 'b' }, { id: 'a' }, { id: 'd' }], 'c');
  assert.deepStrictEqual(out.b.canvas.part, { x: 0, y: 0, w: 0.5, h: 1 });
  assert.deepStrictEqual(out.a.canvas.part, { x: 0.5, y: 0, w: 0.5, h: 1 });
  assert.strictEqual(out.d.canvas, null);
});

test('the media comes from a canvas only while it spans', () => {
  const cs = [S.cleanCanvas({ id: 'c' }), S.cleanCanvas({ id: 'off', spans: false })];
  assert.strictEqual(S.mediaCanvas(cs, { canvas: { id: 'c' } }).id, 'c');
  assert.strictEqual(S.mediaCanvas(cs, { canvas: { id: 'off' } }), null);
  assert.strictEqual(S.mediaCanvas(cs, { canvas: null }), null);
});

test('a slice fills its screen: the whole canvas drawn larger and moved', () => {
  assert.deepStrictEqual(S.partFrame(1920, 1080, { x: 1 / 3, w: 1 / 3 }), { left: -1920, top: -0, width: 5760, height: 1080 });
  assert.deepStrictEqual(S.partFrame(1920, 1080, null), { left: -0, top: -0, width: 1920, height: 1080 });
});

test('room order: canvas screens by their slice, then audience, stage, then feeds', () => {
  const list = [
    { id: 'ndi', kind: 'stream', goes: { type: 'ndi' } }, { id: 'stage', kind: 'stage', goes: {} }, { id: 'side', kind: 'audience', goes: {} },
    { id: 'right', kind: 'wall', goes: {}, canvas: { part: { x: 0.5 } } }, { id: 'left', kind: 'wall', goes: {}, canvas: { part: { x: 0 } } },
  ];
  assert.deepStrictEqual(S.roomOrder(list).map(s => s.id), ['left', 'right', 'side', 'stage', 'ndi']);
});

test('a wall is offered for two or more screens on no canvas', () => {
  const sc = (id, w, h, extra) => Object.assign({ id, kind: 'audience', size: { width: w, height: h }, goes: { type: 'display' }, canvas: null }, extra);
  const two = S.wallFrom([sc('a', 1920, 1080), sc('b', null, null)]);
  assert.deepStrictEqual([two.ids, two.width, two.height], [['a', 'b'], 3840, 1080]);
  assert.deepStrictEqual(two.parts.b, { x: 0.5, y: 0, w: 0.5, h: 1 });
  // A wall between two portrait screens: each keeps its own shape, side by side, centred top to bottom.
  const room = S.wallFrom([sc('l', 1080, 1920), sc('w', 3840, 2304), sc('r', 1080, 1920)]);
  assert.deepStrictEqual([room.width, room.height], [6000, 2304]);
  assert.deepStrictEqual(room.parts.w, { x: 0.18, y: 0, w: 0.64, h: 1 });
  assert.ok(Math.abs(room.parts.r.x - 0.82) < 1e-9 && Math.abs(room.parts.r.h - 1920 / 2304) < 1e-9 && Math.abs(room.parts.r.y - 192 / 2304) < 1e-9);
  assert.strictEqual(S.wallFrom([sc('a', 1920, 1080), sc('b', 1920, 1080, { kind: 'stage' })]), null);
});

test('a screen keeps its canvas through the settings', () => {
  const setup = S.cleanSetup({ a: { canvas: { id: 'c', part: { w: 0.5 } } }, b: { canvas: { part: {} } } });
  assert.deepStrictEqual(setup.a.canvas, { id: 'c', part: { x: 0, y: 0, w: 0.5, h: 1 } });
  assert.strictEqual(setup.b.canvas, null, 'no canvas id, no canvas');
});

test('stageLayout puts a wide wall on its own row and the smaller screens together under it', () => {
  const items = [{ id: 'wall', w: 7920, h: 2304 }, { id: 'a', w: 1920, h: 1080 }, { id: 'b', w: 1920, h: 1080 }, { id: 'c', w: 1920, h: 1080 }];
  const r = S.stageLayout(items, 700, 560, 24);
  const y = Object.fromEntries(r.map(p => [p.id, Math.round(p.y)]));
  assert.ok(y.a > y.wall, 'the small screens sit under the wall');
  assert.strictEqual(y.a, y.b); assert.strictEqual(y.b, y.c);
});

test('screens side by side keep their own shapes and the canvas fits them', () => {
  const sc = (id, w, h) => ({ id, size: { width: w, height: h } });
  const fit = S.sideBySide([sc('a', 1920, 1080), sc('b', 1080, 1920)]);
  assert.deepStrictEqual([fit.width, fit.height], [3000, 1920]);
  assert.ok(Math.abs(fit.parts.a.w * fit.width - 1920) < 1e-6 && Math.abs(fit.parts.a.h * fit.height - 1080) < 1e-6);
  assert.ok(Math.abs(fit.parts.b.x - 0.64) < 1e-9 && fit.parts.b.h === 1);
});

test('a flat screen has no mask; a shaped one gets one layer per part, all intersected', () => {
  assert.strictEqual(S.maskLayers(null, 1920, 1080), null);
  const m = S.maskLayers({ radius: 0.1, mask: '/api/media/wall.png', blend: { right: 0.25 } }, 1920, 1080, u => u + '?t=1');
  assert.strictEqual(m.mode, 'alpha, luminance, alpha');
  assert.strictEqual(m.composite, 'intersect, intersect, intersect');
  assert.ok(m.image.includes(encodeURIComponent("rx='108'")));
  assert.ok(m.image.includes('url("/api/media/wall.png?t=1")'));
  assert.ok(m.image.includes('linear-gradient(to left'));
});

test('an edge blend falls off by one over gamma, so the light falls off in a straight line', () => {
  const m = S.maskLayers({ blend: { left: 0.2 }, gamma: 2 }, 1920, 1080);
  const stops = [...m.image.matchAll(/rgba\(0,0,0,([\d.]+)\) ([\d.]+)%/g)].map(x => [Number(x[1]), Number(x[2])]);
  assert.strictEqual(stops[0][0], 0);
  assert.strictEqual(stops[stops.length - 1][0], 1);
  assert.strictEqual(stops[stops.length - 1][1], 20);
  const mid = stops[6];   // half way across: light 0.5, so the signal is 0.5 ** (1 / 2)
  assert.ok(Math.abs(mid[0] - Math.sqrt(0.5)) < 0.001);
  assert.ok(m.image.endsWith('#000 20.00%)'));
});

test('a canvas keeps its own media only from the Media Bin', () => {
  assert.deepStrictEqual(S.cleanCanvas({ media: { kind: 'file', src: '/api/media/loop.mp4', name: 'Loop' } }).media, { kind: 'file', src: '/api/media/loop.mp4', name: 'Loop', loop: true, at: null });
  assert.strictEqual(S.cleanCanvas({ media: { kind: 'file', src: 'file:///etc/passwd' } }).media, null);
  assert.strictEqual(S.cleanCanvas({ media: { kind: 'input', src: '/api/media/a.mp4' } }).media, null);
  assert.strictEqual(S.cleanCanvas({}).media, null);
});

test('projectors in a row overlap evenly and blend only their shared edges', () => {
  const list = [{ id: 'a', size: { width: 1920, height: 1080 } }, { id: 'b', size: { width: 1920, height: 1080 } }, { id: 'c', size: { width: 1920, height: 1080 } }];
  const setup = { a: { canvas: { id: 'k', part: { x: 0 } } }, b: { canvas: { id: 'k', part: { x: 0.4 } } }, c: { canvas: { id: 'k', part: { x: 0.8 } } } };
  const r = S.blendRow(setup, list, 'k', 0.25);
  const p = id => r.setup[id].canvas.part, bl = id => r.setup[id].shape.blend;
  assert.strictEqual(r.width, 1920 * 2.5);
  assert.ok(Math.abs(p('a').w - 0.4) < 1e-9);
  assert.ok(Math.abs(p('b').x - 0.3) < 1e-9);   // starts a quarter screen before a ends
  assert.ok(Math.abs(p('c').x + p('c').w - 1) < 1e-9);
  assert.deepStrictEqual([bl('a').left, bl('a').right, bl('b').left, bl('b').right, bl('c').left, bl('c').right], [0, 0.25, 0.25, 0.25, 0.25, 0]);
  const back = S.blendRow(r.setup, list, 'k', 0);
  assert.strictEqual(back.width, 5760);
  assert.deepStrictEqual([back.setup.b.shape.blend.left, back.setup.b.shape.blend.right], [0, 0]);
  assert.ok(Math.abs(back.setup.b.canvas.part.x - 1 / 3) < 1e-9);
});

test('every window holds a looping video to the time it started', () => {
  assert.strictEqual(S.phaseAt(null, 5000, 10, 1), null);
  assert.strictEqual(S.phaseAt(1000, 5000, 0, 1), null);
  assert.strictEqual(S.phaseAt(1000, 5000, 10, 1), 4);
  assert.strictEqual(S.phaseAt(1000, 13000, 10, 1), 2);
  assert.strictEqual(S.phaseAt(1000, 5000, 10, 2), 8);
  assert.strictEqual(S.phaseAt(9000, 5000, 10, 1), 0, 'a clock a little behind starts at the beginning');
});

test('a Layout reaches every screen by default; a stage monitor keeps its own', () => {
  const front = { id: 'a', kind: 'audience' }, stage = { id: 's', kind: 'stage' };
  const layout = { id: 'L', layers: { bible: true, slide: true, media: false, timer: true, video: false } };
  assert.strictEqual(S.presetFor({}, 'L', front), 'follow');
  assert.strictEqual(S.presetFor(undefined, 'L', stage), 'keep');
  assert.deepStrictEqual(S.layoutLayers('follow', layout), layout.layers);
  assert.strictEqual(S.layoutLayers('keep', layout), null);
  assert.strictEqual(S.layersText(S.layoutLayers('follow', layout)), 'Words only');
  assert.strictEqual(S.layersText(S.layoutLayers('off', layout)), 'Nothing');
  assert.strictEqual(S.layersText({ bible: true, video: true }), 'Scripture, Video');
});

test('only the exceptions are kept', () => {
  const front = { id: 'a', kind: 'audience' }, stage = { id: 's', kind: 'stage' };
  let m = S.withPreset({}, 'L', front, 'media');
  assert.deepStrictEqual(m, { L: { a: 'media' } });
  assert.strictEqual(S.presetFor(m, 'L', front), 'media');
  m = S.withPreset(m, 'L', stage, 'follow');
  assert.deepStrictEqual(m, { L: { a: 'media', s: 'follow' } });
  m = S.withPreset(m, 'L', front, 'follow');
  m = S.withPreset(m, 'L', stage, 'keep');
  assert.deepStrictEqual(m, {});
  assert.strictEqual(S.presetFor({ L: { a: 'nonsense' } }, 'L', front), 'follow');
});

test('a stage place is kept and checked', () => {
  assert.deepStrictEqual(S.cleanStage({ x: 0.1, y: 0, w: 0.5 }), { x: 0.1, y: 0, w: 0.5 });
  assert.equal(S.cleanStage({ x: 'a', y: 0, w: 1 }), null);
  assert.equal(S.cleanStage(null), null);
  assert.deepStrictEqual(S.cleanSetup({ a: { stage: { x: 1, y: 2, w: 0 } } }).a.stage, { x: 1, y: 2, w: 0.01 });
  assert.deepStrictEqual(S.cleanCanvas({ id: 'c', stage: { x: 0, y: 0, w: 1 } }).stage, { x: 0, y: 0, w: 1 });
});

test('stagePlaces keeps hand-placed screens where they were put, fitted to the box', () => {
  assert.equal(S.stagePlaces([{ id: 'a', w: 1920, h: 1080 }], 1000, 500, 0), null);
  const r = S.stagePlaces([
    { id: 'left', w: 1080, h: 1920, stage: { x: 0, y: 0, w: 0.2 } },
    { id: 'wall', w: 1920, h: 1080, stage: { x: 0.25, y: 0.1, w: 0.5 } },
  ], 750, 1000, 0);
  const left = r.places.find(p => p.id === 'left'), wall = r.places.find(p => p.id === 'wall');
  assert.ok(Math.abs(left.h / left.w - 1920 / 1080) < 1e-9);   // true shape
  assert.ok(Math.abs((wall.x - left.x) / r.k - 0.25) < 1e-9);  // same spacing as placed
  assert.ok(Math.abs(wall.x + wall.w - 750) < 1e-6);          // the whole fills the width
});

test('the floor fits a few screens and grows, to scroll, when there are more', () => {
  const room = (n) => Array.from({ length: n }, (_, i) => ({ id: `s:${i}`, w: 1920, h: 1080, screen: { id: String(i) } }));
  const few = S.floorPlan(room(4), 791, 670, null);
  assert.equal(few.height, 670);
  const many = S.floorPlan(room(14), 791, 670, null);
  assert.ok(many.height > 670 && many.places[0].w >= 240);
  assert.ok(many.places.every(p => p.y >= 12 - 1e-6 && p.y + p.h <= many.height - 40 + 1 && p.x >= 40 - 1e-6 && p.x + p.w <= 751 + 1e-6));
  const narrow = S.floorPlan(room(3), 250, 670, null);
  assert.equal(narrow.height, 670, 'a narrow window is no reason to scroll');
});
test('a screen\u2019s box on the floor: its own, its part of a canvas, or round its pieces', () => {
  const part = { x: 0.5, y: 0, w: 0.5, h: 1 };
  const items = [{ id: 's:a', screen: { id: 'a' } }, { id: 'c:1', members: [{ id: 'b', canvas: { part } }] }, { id: 'p:w:1', screen: { id: 'w' } }, { id: 'p:w:2', screen: { id: 'w' } }];
  const plan = { places: [{ id: 's:a', x: 1, y: 2, w: 3, h: 4 }, { id: 'c:1', x: 10, y: 0, w: 20, h: 5 }, { id: 'p:w:1', x: 0, y: 20, w: 5, h: 9 }, { id: 'p:w:2', x: 8, y: 22, w: 5, h: 9 }] };
  const at = (id, whole) => { const b = S.floorSpot(plan, items, id, whole); return b && [b.x, b.y, b.w, b.h]; };
  assert.deepEqual([at('a'), at('b'), at('b', true), at('w'), at('gone')], [[1, 2, 3, 4], [20, 0, 10, 5], [10, 0, 20, 5], [0, 20, 13, 11], null]);
});

test('an LED wall goes back to one picture, and any other kind has no pieces', () => {
  const piece = (id, x) => ({ id, name: id, out: { x: 0, y: 0, w: 0.5, h: 1 }, stage: { x, y: 0.1, w: 0.2 } });
  const settings = { screenSetup: { a: { panels: [piece('p1', 0.1), piece('p2', 0.6)], wordsPanel: 'p2' }, b: { kind: 'stage' } } };
  assert.equal(S.cleanSetup(settings.screenSetup).a.kind, 'wall');   // pieces make it an LED wall
  const joined = S.joinPanels(settings, 'a');
  assert.deepStrictEqual([joined.a.kind, joined.a.panels, joined.a.wordsPanel], ['wall', [], null]);
  assert.ok(Math.abs(joined.a.stage.x - 0.1) < 1e-9 && Math.abs(joined.a.stage.w - 0.7) < 1e-9);   // where they stood
  const plain = S.setKind(settings, 'a', 'audience');
  assert.deepStrictEqual([plain.a.kind, plain.a.panels.length, plain.b.kind], ['audience', 0, 'stage']);
  assert.equal(S.setKind(settings, 'a', 'wall').a.panels.length, 2);
});

test('screens not placed yet stand in rows under the placed ones', () => {
  const r = S.stagePlaces([{ id: 'a', w: 100, h: 100, stage: { x: 0, y: 0, w: 0.3 } }, { id: 'z', w: 100, h: 100, stage: { x: 0.7, y: 0, w: 0.3 } }, ...['b', 'c', 'd', 'e'].map(id => ({ id, w: 100, h: 100 }))], 1000, 1000, 0);
  const at = (id) => r.places.find(p => p.id === id), a = at('a'), z = at('z');
  assert.ok(at('b').y > a.y + a.h);
  assert.equal(at('b').x, a.x);
  assert.equal(at('d').y, at('b').y);               // three to a row here
  assert.ok(at('d').x + at('d').w <= z.x + z.w + 1e-6);
  assert.ok(at('e').y > at('b').y + at('b').h);     // the fourth starts the next
  assert.equal(at('e').x, a.x);
});

test('snap pulls an edge or centre onto another within reach', () => {
  const other = [{ x: 100, y: 50, w: 200, h: 100 }];
  const s = S.snap({ x: 304, y: 47, w: 50, h: 50 }, other, 6);
  assert.equal(s.x, 300);   // left edge to its right edge
  assert.equal(s.y, 50);    // top to its top
  assert.equal(s.lines.length, 2);
  assert.deepStrictEqual(S.snap({ x: 500, y: 500, w: 10, h: 10 }, other, 6), { x: 500, y: 500, lines: [] });
});

test('a stage place from a photo keeps its own height and lit cells', () => {
  const st = S.cleanStage({ x: 0, y: 0, w: 0.1, h: 0.4, cells: { w: 2, h: 3, bits: '111011' } });
  assert.deepStrictEqual(st, { x: 0, y: 0, w: 0.1, h: 0.4, cells: { w: 2, h: 3, bits: '111011' } });
  assert.equal(S.cleanStage({ x: 0, y: 0, w: 0.1, cells: { w: 2, h: 2, bits: '11' } }).cells, undefined);
  const fit = S.stagePlaces([{ id: 'a', w: 1920, h: 1080, stage: { x: 0, y: 0, w: 1, h: 2 } }], 100, 200, 0);
  assert.equal(Math.round(fit.places[0].h / fit.places[0].w), 2);
});

test('panels: cleaned, added as equal columns, kept where moved', () => {
  assert.deepStrictEqual(S.cleanPanels(null), []);
  let ps = S.addPanel([], 'Left');
  assert.deepStrictEqual(ps.map(p => p.out), [{ x: 0, y: 0, w: 1, h: 1 }]);
  ps = S.addPanel(S.addPanel(ps), 'Right');
  assert.deepStrictEqual(ps.map(p => +p.out.x.toFixed(3)), [0, 0.333, 0.667]);
  assert.equal(ps[2].name, 'Right');
  ps[0].out = { x: 0, y: 0.5, w: 0.2, h: 0.5 };
  const more = S.addPanel(ps);
  assert.deepStrictEqual(more[0].out, { x: 0, y: 0.5, w: 0.2, h: 0.5 }, 'a moved panel stays');
  const free = S.addPanel([{ id: 'a', out: { x: 0, y: 0, w: 0.5, h: 1 } }, { id: 'b', out: { x: 0.5, y: 0, w: 0.2, h: 1 } }]);
  assert.ok(Math.abs(free[2].out.x - 0.7) < 1e-9 && Math.abs(free[2].out.w - 0.3) < 1e-9, 'a new panel goes in the free space');
  assert.equal(new Set(more.map(p => p.id)).size, 4);
  const out = S.cleanPanels([{ out: { x: 0.9, y: 0, w: 0.5, h: 1 } }])[0].out;
  assert.ok(Math.abs(out.w - 0.1) < 1e-9, 'kept inside the picture');
});

test('panels: each gets its piece of the picture across them, gaps kept', () => {
  const ps = [
    { id: 'l', out: { x: 0, y: 0, w: 0.25, h: 1 }, stage: { x: 0, y: 0, w: 1, h: 4 } },
    { id: 'r', out: { x: 0.25, y: 0, w: 0.25, h: 1 }, stage: { x: 5, y: 0, w: 1, h: 4 } },
    { id: 'n', out: { x: 0.5, y: 0, w: 0.5, h: 1 } },
  ];
  const parts = S.panelParts(ps, 1920, 1080);
  assert.deepStrictEqual(parts[0].part, { x: 0, y: 0, w: 1 / 6, h: 1 });
  assert.deepStrictEqual(parts[1].part, { x: 5 / 6, y: 0, w: 1 / 6, h: 1 });
  assert.equal(parts[2].part, null);
  assert.equal(S.panelParts([{ id: 'a', out: {} }], 100, 100)[0].part, null);
});

test('a screen keeps its panels and which one has the words', () => {
  const s = S.cleanSetup({ a: { panels: [{ id: 'p1' }, { id: 'p2' }], wordsPanel: 'p2' }, b: { wordsPanel: 'zz' } });
  assert.equal(s.a.panels.length, 2);
  assert.equal(s.a.wordsPanel, 'p2');
  assert.equal(s.b.wordsPanel, null);
});

test('the plan an output gets for its panels', () => {
  const ps = [
    { id: 'l', out: { x: 0, y: 0, w: 0.5, h: 1 }, stage: { x: 0, y: 0, w: 1, h: 1 } },
    { id: 'r', out: { x: 0.5, y: 0, w: 0.5, h: 1 }, stage: { x: 3, y: 0, w: 1, h: 1 } },
  ];
  const plan = S.panelPlan(ps, 'r', 1920, 1080);
  assert.equal(plan.aspect, 4);
  assert.deepStrictEqual(plan.words, { x: 0.5, y: 0, w: 0.5, h: 1 });
  assert.equal(plan.panels[1].part.x, 0.75);
  assert.equal(S.panelPlan([], null, 1920, 1080), null);
  assert.equal(S.panelPlan([{ id: 'a' }], 'zz', 100, 100).words, null);
});

test('a mood overlay keeps only a known kind, a colour and an opacity', () => {
  assert.equal(S.cleanShade({ kind: 'none' }), null);
  assert.equal(S.cleanShade({ kind: 'sparkles' }), null);
  assert.deepEqual(S.cleanShade({ kind: 'fade', color: '#ABCDEF', opacity: 150 }), { kind: 'fade', color: '#abcdef', opacity: 100 });
  assert.deepEqual(S.cleanShade({ kind: 'tint', color: 'red' }), { kind: 'tint', color: '#000000', opacity: 50 });
  assert.equal(S.overlayCss({ kind: 'tint', color: '#112233', opacity: 40 }).background, '#112233');
  assert.equal(S.overlayCss({ kind: 'tint', color: '#112233', opacity: 40 }).opacity, 0.4);
  assert.match(S.overlayCss({ kind: 'fade', color: '#000000', opacity: 60 }).background, /^linear-gradient\(to top/);
});

test('a mood words style keeps only what was set', () => {
  assert.equal(S.cleanWords({}), null);
  assert.equal(S.cleanWords({ place: 'theme' }), null);
  assert.deepEqual(S.cleanWords({ font: ' Anton ', size: 999, color: '#FFFFFF', weight: 650, upper: true, align: 'middle', place: 'upper', shadow: false }),
    { font: 'Anton', size: 250, color: '#ffffff', upper: true, place: 'upper', shadow: false });
});

test('a mood restyles the theme words without changing the theme', () => {
  const look = { id: 't', layers: [
    { id: 'bg', type: 'background' },
    { id: 'v', type: 'text', binding: 'verse', font: { family: 'Manrope', size: 60, weight: 500 }, color: '#ffffff', pos: { x: 0, y: 500, w: 1920, h: 400 } },
    { id: 'r', type: 'text', binding: 'reference', font: { family: 'Manrope', size: 30 }, follows: 'v' },
    { id: 't', type: 'text', binding: 'timer', font: { family: 'Manrope', size: 90 } },
  ] };
  const out = S.styleLook(look, { font: 'Anton', size: 50, color: '#ff0000', place: 'upper' }, 1920, 1080);
  assert.equal(look.layers[1].font.family, 'Manrope');
  assert.equal(out.layers[1].font.family, 'Anton');
  assert.equal(out.layers[1].font.size, 30);
  assert.equal(out.layers[1].color, '#ff0000');
  assert.equal(out.layers[3].font.family, 'Manrope');
  // The top quarter: the verse first, the reference under it, both above a quarter of the height.
  assert.ok(out.layers[1].pos.y < 60 && out.layers[2].pos.y > out.layers[1].pos.y);
  assert.ok(out.layers[2].pos.y + out.layers[2].pos.h <= 1080 * 0.25 + 1);
  assert.equal(out.layers[2].follows, undefined);
  assert.equal(S.styleLook(look, null, 1920, 1080), look);
});

test('a resolution set in Screens wins over the screen’s own size; a bad one is ignored', () => {
  const st = base();
  st.outputScreens = { 'display-2': { name: 'LED', width: 1920, height: 1080, left: 1440, top: 0 } };
  st.outputResolutions = { 'display-2': { width: 1536, height: 864 }, 'display-1': { width: 3, height: 'x' } };
  const list = S.fromSettings(st, [], 'display-1');
  assert.deepStrictEqual(S.byId(list, 'display-2').size, { width: 1536, height: 864 });
  assert.deepStrictEqual(S.byId(list, 'display-1').size, { width: null, height: null });
});

test('a mood text box and gradient: kept as parts of the screen, laid on the verse and its reference', () => {
  const w = S.cleanWords({ box: { x: 0.1, y: 0.05, w: 0.8, h: 0.4 }, place: 'top', gradient: { stops: [{ pos: 100, color: '#ffffff' }, { pos: 0, color: '#f5421a' }], angle: 90 } });
  assert.deepEqual(w.box, { x: 0.1, y: 0.05, w: 0.8, h: 0.4 });
  assert.equal(w.place, undefined, 'the box wins over a place');
  assert.deepEqual(w.gradient, { stops: [{ pos: 0, color: '#f5421a' }, { pos: 100, color: '#ffffff' }], angle: 90 });
  const look = { layers: [{ id: 'v', type: 'text', binding: 'verse', font: { size: 60 } }, { id: 'r', type: 'text', binding: 'reference', font: { size: 30 } }] };
  const out = S.styleLook(look, w, 1920, 1080);
  assert.deepEqual(out.layers[0].pos, { x: 192, y: 54, w: 1536, h: 328 });
  assert.equal(out.layers[1].pos.y, 54 + 328);
  assert.equal(out.layers[0].colorFill, 'gradient');
  assert.equal(S.cleanWords({ box: { x: 'a' }, gradient: { stops: [{ pos: 0, color: 'red' }] } }), null, 'a bad box or a one-stop gradient is dropped');
});

test('a text box catches on the centre and edges as it is moved or sized, and never turns inside out', () => {
  const from = { x: 0.1, y: 0.2, w: 0.5, h: 0.3 };
  const near = 0.01;
  const r = (b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Math.round(v * 1e6) / 1e6]));
  const mid = S.shapeBox(from, '', 0.145, 0.154, near, near);
  assert.deepStrictEqual(r(mid.box), { x: 0.25, y: 0.35, w: 0.5, h: 0.3 });
  assert.deepStrictEqual(mid.lines, [{ axis: 'x', at: 0.5 }, { axis: 'y', at: 0.5 }]);
  const free = S.shapeBox(from, '', 0.05, 0.05, near, near);
  assert.deepStrictEqual(r(free.box), { x: 0.15, y: 0.25, w: 0.5, h: 0.3 });
  assert.deepStrictEqual(free.lines, []);
  const corner = S.shapeBox(from, 'nw', -0.095, 0.05, near, near);
  assert.deepStrictEqual(r(corner.box), { x: 0, y: 0.25, w: 0.6, h: 0.25 });   // the opposite corner stays put
  assert.deepStrictEqual(corner.lines, [{ axis: 'x', at: 0 }]);
  assert.deepStrictEqual(r(S.shapeBox(from, 'e', 0.395, 0.4, near, near).box), { x: 0.1, y: 0.2, w: 0.9, h: 0.3 });
  assert.deepStrictEqual(r(S.shapeBox(from, 'w', 0.9, 0, near, near).box), { x: 0.55, y: 0.2, w: 0.05, h: 0.3 });
  assert.deepStrictEqual(r(S.shapeBox(from, 's', 0, -0.9, near, near).box), { x: 0.1, y: 0.2, w: 0.5, h: 0.05 });
});

test('the size chosen for a new screen', () => {
  assert.strictEqual(S.sizeFor('own'), null);
  assert.deepStrictEqual(S.sizeFor('3840x2160'), { width: 3840, height: 2160 });
  assert.deepStrictEqual(S.sizeFor('custom', '1536', '864.4'), { width: 1536, height: 864 });
  assert.strictEqual(S.sizeFor('custom', '', '864'), undefined);
  assert.strictEqual(S.sizeFor('custom', '99999', '864'), undefined);
  assert.deepStrictEqual(S.sizeFor('custom', 8000, 1000), { width: 8000, height: 1000 });
  assert.strictEqual(S.sizeFor('custom', 8000, 1000, true), undefined, 'too wide for a sender');
});

test('screens on a canvas share one picture, the leftmost leading', () => {
  const on = (x, more) => Object.assign({ canvas: { id: 'c', part: { x, y: 0, w: 0.5, h: 1 } } }, more);
  const st = { screenCanvases: [{ id: 'c', name: 'Joined 1', width: 3840, height: 1080 }], screenSetup: { right: on(0.5), left: on(0), gone: on(0) } };
  const a = S.acrossMap(st, ['right', 'left', 'other']);
  assert.deepStrictEqual(Object.keys(a).sort(), ['left', 'right'], 'not a screen that was removed');
  assert.strictEqual(a.right.lead, 'left');
  assert.deepStrictEqual(a.right.members, ['left', 'right']);
  assert.strictEqual(a.left.canvas.name, 'Canvas 1', 'the old automatic name');
  st.screenCanvases[0].shares = false;
  assert.deepStrictEqual(S.acrossMap(st, ['left', 'right']), {}, 'words on each screen');
  assert.deepStrictEqual(S.canvasMembers(st, ['left', 'right']), { c: ['left', 'right'] }, 'its video still goes across');
  st.screenCanvases[0].shares = true;
  st.screenSetup.left = on(0, { media: { kind: 'picture', src: '/api/media/bin/file/a.png' } });
  assert.deepStrictEqual(S.acrossMap(st, ['left', 'right']), {}, 'a screen with its own background stands alone, and so does the one left');
});
test('one words style for a shared picture', () => {
  const rows = { b: { words: { size: 90 } }, a: { overlay: { kind: 'full' } } };
  assert.deepStrictEqual(S.sharedStyle(rows, ['a', 'b']), { words: { size: 90 }, overlay: { kind: 'full' } });
  assert.deepStrictEqual(S.sharedStyle({}, ['a']), { words: null, overlay: null });
});
test('what a mood plays on a canvas', () => {
  const media = { kind: 'file', src: '/a.mp4' };
  assert.deepStrictEqual(S.canvasPlay({ canvases: { c: { plays: 'none' } }, screens: { a: { media } } }, 'c', ['a']), { plays: 'none' });
  assert.deepStrictEqual(S.canvasPlay({ screens: { a: { media } } }, 'c', ['b', 'a']), { plays: 'media', media }, 'set before the screen joined');
  assert.deepStrictEqual(S.canvasPlay({ screens: { a: { media: 'main' } } }, 'c', ['a']), { plays: 'main' });
  assert.strictEqual(S.canvasPlay({ screens: { a: {} } }, 'c', ['a']), null);
});
test('an overlay keeps its size on a wide canvas', () => {
  assert.strictEqual(S.overlaysAcross([{ w: 18 }], 3840, 1080)[0].w, 9);
  assert.strictEqual(S.overlaysAcross([{ w: 18 }], 1920, 1080)[0].w, 18);
});

test('the picture on a canvas counts for its screens', () => {
  const on = { canvas: { id: 'c', part: { x: 0, y: 0, w: 0.5, h: 1 } } };
  const st = { screenSetup: { a: on }, screenCanvases: [{ id: 'c', media: { kind: 'picture', src: '/api/media/bin/file/b.png' } }] };
  assert.strictEqual(S.pictureKey(st, 'a'), '/api/media/bin/file/b.png');
  st.screenCanvases[0] = { id: 'c', followsMain: false };
  assert.strictEqual(S.pictureKey(st, 'a'), 'none');
  assert.strictEqual(S.pictureKey(st, 'elsewhere'), 'main');
});
test('a mood sets a canvas as one, whichever screens are on it', () => {
  const a = { canvas: { id: 'c' }, lead: 'l', members: ['l', 'r'] }, across = { l: a, r: a };
  const mood = { screens: { r: { layers: { bible: false } }, solo: { layers: { slide: false } } }, canvases: { c: { built: true, layers: { timer: false }, plays: 'none' } } };
  const rows = S.moodRows(mood, ['l', 'r', 'solo'], across);
  assert.deepStrictEqual(rows.l, { built: true, layers: { timer: false } });
  assert.deepStrictEqual(rows.r, rows.l, 'the canvas wins over what the mood said for one of its screens');
  assert.deepStrictEqual(rows.solo.layers, { slide: false });
  assert.deepStrictEqual(S.moodRows(mood, ['l'], {}), mood.screens, 'off the canvas, each screen has its own');
  assert.strictEqual(S.canvasPlay({ canvases: { c: { built: true } }, screens: { l: { media: 'main' } } }, 'c', ['l']), null, 'picture kept');
});
test('a mood made before its screens joined a canvas still sets it', () => {
  const a = { canvas: { id: 'c' }, lead: 'l', members: ['l', 'r'] };
  const media = { kind: 'file', src: '/a.mp4' };
  const mood = { screens: { r: { layers: {}, media } } };
  assert.deepStrictEqual(S.moodCanvas(mood, a), { built: true, layers: {}, plays: 'media', media });
  assert.strictEqual(S.moodRow({ screens: {} }, 'l', { l: a }), null);
});

test('a screen is in one group at most, and a group down to one screen is gone', () => {
  const two = [{ id: 'g1', name: 'Sides', ids: ['a', 'b'] }];
  assert.deepStrictEqual(S.addGroup(two, 'g2', ' Stage ', ['b', 'c']), [{ id: 'g2', name: 'Stage', ids: ['b', 'c'] }]);
  assert.deepStrictEqual(S.addGroup(two, 'g2', 'Stage', ['c', 'd']).map(g => g.name), ['Sides', 'Stage']);
  assert.deepStrictEqual(S.cleanGroups(two, ['a']), [], 'the other screen was removed');
  assert.deepStrictEqual(S.cleanGroups(null), []);
});

// ── A screen's own style ──
test('an output draws the screen’s own style and nothing a mood left', () => {
  const st = { screenSetup: {}, screenStyles: { a: { words: { size: 120 }, overlay: { kind: 'tint', color: '#000000', opacity: 40 }, overlays: ['logo'] } }, screenMoods: { a: { words: { color: '#ff0000' }, picture: 'main' } } };
  assert.deepStrictEqual(S.outputStyle(st, 'a'), { overlay: { kind: 'tint', color: '#000000', opacity: 40 }, words: { size: 120 }, slides: 'design', overlays: ['logo'] });
  assert.strictEqual(S.outputStyle(st, 'b'), null);
});
test('a screen’s own style is cleaned, changed one part at a time, and gone once empty', () => {
  const st = { screenStyles: { a: { words: { size: 120 } }, bad: { words: { size: 'x' } } } };
  const next = S.withScreenStyle(st, ['a', 'b'], { overlays: ['x', 'x', 4] });
  assert.deepStrictEqual(next, { a: { words: { size: 120 }, overlays: ['x'] }, b: { overlays: ['x'] } });
  assert.deepStrictEqual(S.withScreenStyle({ screenStyles: next }, ['b'], { overlays: null }), { a: next.a });
  assert.deepStrictEqual(S.cleanScreenStyle({ overlays: [] }), { overlays: [] }, 'none of them is a choice too');
});
test('words put in place over a background go back to the theme’s layout without it', () => {
  const box = { x: 0.07, y: 0.18, w: 0.85, h: 0.64 }, setup = { a: { media: { kind: 'file', src: '/api/media/folders/kairo/file/Glass.mp4' } } };
  const put = (st, words) => Object.assign({}, st, { screenStyles: S.withScreenStyle(st, ['a'], { words }) }), at = (st) => S.outputStyle(st, 'a');
  const mood = put({ moodUp: { id: 'm' } }, { box, size: 90, hide: ['title'] });
  assert.deepStrictEqual(at(mood).words, { box, size: 90, hide: ['title'] });
  const off = Object.assign({}, mood, { moodUp: null });
  assert.deepStrictEqual(at(off).words, { size: 90, hide: ['title'] }, 'the mood off: the theme’s place, the rest of the style stays');
  assert.deepStrictEqual(at(Object.assign({}, off, { screenSetup: setup })).words.box, box, 'a background of its own counts too');
  assert.deepStrictEqual(at({ screenStyles: { a: { words: { box } } } }).words, null, 'a place saved before this was known');
  const resized = put(off, { size: 120 });
  assert.deepStrictEqual([at(resized).words, at(Object.assign({}, resized, { moodUp: { id: 'm' } })).words.box], [{ size: 120 }, box], 'changed meanwhile, it is kept for the mood');
  const left = Object.assign({}, mood, { moodUp: { id: 'm', bare: ['a'] } });
  assert.deepStrictEqual(at(left).words, { size: 90, hide: ['title'] }, 'the mood still up, but this screen taken out of it');
  assert.deepStrictEqual(at(Object.assign({}, left, { screenSetup: setup })).words.box, box, 'then given a background of its own');
  const onTheme = put({}, { box });
  assert.deepStrictEqual(at(onTheme).words, { box }, 'put there over the theme itself: it stays');
  assert.deepStrictEqual(at(put(onTheme, { box, size: 110 })).words, { box, size: 110 });
  assert.strictEqual(put(off, null).screenStyles.a, undefined, 'the theme’s style: nothing is kept');
});
test('screens sharing one picture share one style', () => {
  const st = { screenSetup: {}, screenStyles: { r: { words: { size: 80 } } } };
  assert.deepStrictEqual(S.outputStyle(st, 'l', ['l', 'r']).words, { size: 80 });
});
test('only the overlays a screen may show', () => {
  const items = [{ id: 'logo' }, { id: 'badge' }];
  assert.deepStrictEqual(S.overlaysHere(items, ['badge']), [items[1]]);
  assert.deepStrictEqual(S.overlaysHere(items, null), items);
  assert.deepStrictEqual(S.overlaysHere(items, []), []);
});
test('a plain colour replaces a theme’s gradient', () => {
  const look = { layers: [{ type: 'text', binding: 'verse', colorFill: 'gradient', font: {} }] };
  assert.strictEqual(S.styleLook(look, { color: '#ff0000' }, 1920, 1080).layers[0].colorFill, undefined);
});
test('a background chosen by hand comes back where a mood sets none', () => {
  const own = { kind: 'picture', src: '/api/media/bin/file/own.png' }, mood = { kind: 'file', src: '/api/media/bin/file/mood.mp4' };
  const st = { screenSetup: { a: { media: mood }, b: { media: mood }, c: { media: own } }, screenStyles: { a: { media: own }, c: { media: own }, w: { media: own } }, screenCanvases: [{ id: 'w', name: 'Wall' }] };
  const back = S.ownBack(st, ['a', 'b', 'c'], []);
  assert.deepStrictEqual(Object.keys(back.screens), ['a'], 'b was never given one, c still shows its own');
  assert.strictEqual(back.screens.a.src, own.src);
  assert.deepStrictEqual(Object.keys(back.canvases), ['w']);
  assert.deepStrictEqual(S.ownBack(st, ['a'], ['a', 'w']), { screens: {}, canvases: {} }, 'the mood sets these');
});
test('the same background in other colours counts as another', () => {
  const pic = (tint) => ({ kind: 'picture', src: '/api/media/bin/file/own.png', ...(tint && { tint }) });
  const st = (t) => ({ screenSetup: { a: { media: pic(t) } }, screenStyles: { a: { media: pic() } } });
  assert.strictEqual(S.ownBack(st(['#000000', '#111111', '#222222']), ['a'], []).screens.a.tint, undefined);
  assert.deepStrictEqual(S.ownBack(st(), ['a'], []).screens, {});
});
test('extra text areas: one of each kind, in the box given', () => {
  const a = S.cleanAreas([{ shows: 'timer', box: { x: 0.7, y: 0, w: 0.3, h: 0.1 }, color: '#FF0000' }, { shows: 'timer' }, { shows: 'text', text: 'Welcome' }, { shows: 'text', text: 'Hi' }, { shows: 'weather' }]);
  assert.deepStrictEqual(a.map(x => x.shows), ['timer', 'text', 'text']);
  assert.deepStrictEqual(a[0], { shows: 'timer', box: { x: 0.7, y: 0, w: 0.3, h: 0.1 }, color: '#ff0000' });
  assert.deepStrictEqual(a[1].box, S.AREA_BOX.text);
  assert.deepStrictEqual(S.areasOf({ words: { areas: [{ shows: 'clock' }], font: 'Inter' } }).map(x => [x.shows, x.font]), [['clock', 'Inter']]);
  assert.deepStrictEqual(S.areasOf({ words: { color: '#ffffff' } }), []);
  assert.deepStrictEqual(S.areasOf(null), []);
});
test('a reference with its own area leaves the verse the whole box', () => {
  const look = { layers: [{ id: 'v', type: 'text', binding: 'verse', font: { size: 80 } }, { id: 'r', type: 'text', binding: 'reference', font: { size: 60 } }] };
  const r = S.styleLook(look, { box: { x: 0, y: 0, w: 1, h: 0.5 }, areas: [{ shows: 'reference', box: { x: 0.5, y: 0.9, w: 0.5, h: 0.05 }, align: 'right' }] }, 1920, 1080);
  assert.deepStrictEqual(r.layers[0].pos, { x: 0, y: 0, w: 1920, h: 540 });
  assert.deepStrictEqual(r.layers[1].pos, { x: 960, y: 972, w: 960, h: 54 });
  assert.strictEqual(r.layers[1].font.size, 43);
  assert.strictEqual(r.layers[1].align, 'right');
});

test('words over a picture in the mood’s colours are white, but not on a panel of the theme’s own', () => {
  const look = { layers: [
    { type: 'background' },
    { type: 'background', role: 'backdrop', pos: { x: 0, y: 0, w: 1920, h: 1080 } },
    { type: 'background', pos: { x: 0, y: 900, w: 900, h: 100 } },
    { type: 'text', binding: 'verse', color: '#111111', colorFill: 'gradient', pos: { x: 100, y: 200, w: 1700, h: 500 } },
    { type: 'text', binding: 'reference', color: '#222222', pos: { x: 50, y: 910, w: 800, h: 80 } },
  ] };
  const out = S.wordsOver(look, 'white', 1920, 1080);
  assert.strictEqual(out.layers[3].color, '#ffffff');
  assert.strictEqual(out.layers[3].colorFill, undefined);
  assert.strictEqual(out.layers[4].color, '#ffffff', 'the panel it was chosen for is not drawn over a background');
  const onPicture = S.wordsOver({ layers: [{ type: 'image', pos: { x: 0, y: 900, w: 900, h: 100 } }, look.layers[4]] }, 'white', 1920, 1080);
  assert.strictEqual(onPicture.layers[1].color, '#222222', 'a picture of the theme is');
  assert.strictEqual(look.layers[3].color, '#111111', 'the theme itself is not changed');
  assert.strictEqual(S.styleLook(out, { color: '#ffcc00' }, 1920, 1080).layers[3].color, '#ffcc00', 'a picked colour wins');
});
test('words over a picture in its own colours: only dark words lost on a dark picture turn white', () => {
  const words = (color, colorFill) => ({ layers: [{ type: 'text', binding: 'verse', color, colorFill, pos: { x: 100, y: 200, w: 1700, h: 500 } }] });
  const over = (color, tone, fill) => S.wordsOver(words(color, fill), tone, 1920, 1080).layers[0].color;
  assert.strictEqual(over('#0b0b0f', '#0e132f'), '#ffffff', 'the Burst theme over Starfield');
  assert.strictEqual(over('#ffcc00', '#0e132f'), '#ffcc00', 'a colour that can be read stays');
  assert.strictEqual(over('#0b0b0f', '#e8e3e1'), '#0b0b0f', 'dark words on a light picture stay');
  assert.strictEqual(over('#ffffff', '#f5f5f0'), '#ffffff', 'white words are never turned dark');
  assert.strictEqual(over('#0b0b0f', '#0e132f', 'gradient'), '#0b0b0f', 'a gradient is left as made');
  const plain = words('#0b0b0f');
  assert.strictEqual(S.wordsOver(plain, null, 1920, 1080), plain, 'nothing known about the picture: as the theme has it');
});
test('the sides of a picture on a canvas: nothing readable, the same colours, and none for a logo', () => {
  const w = 96, h = 27, px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set((i % w) % 4 ? [245, 245, 240, 255] : [200, 20, 30, 255], i * 4);   // red lines on white paper
  assert.equal(S.soften(px, w, h), true);
  for (let i = 4; i < w * 4; i += 4) assert.ok(Math.abs(px[i] - px[i - 4]) < 12, 'no line is left');
  assert.ok(px[200] > 80 && px[200] < 200 && px[201] < px[200] / 2, 'red, not the grey of dimmed paper');
  for (let i = 0; i < w * h; i++) px.set((i % w) % 4 ? [32, 0, 0, 255] : [200, 145, 45, 255], i * 4);   // gold on dark maroon
  S.soften(px, w, h);
  assert.ok(px[200] < 75, 'a dark picture keeps dark sides');
  const logo = new Uint8ClampedArray(w * h * 4).fill(200);
  assert.equal(S.soften(logo, w, h), false);
});

test('the add window lists every type once, with Syphon only where there is a sender', () => {
  assert.deepStrictEqual(S.addTypes('Syphon').map(t => t.id), ['display', 'monitor', 'ndi', 'syphon', 'decklink', 'obs']);
  assert.deepStrictEqual(S.addTypes(null).map(t => t.id), ['display', 'monitor', 'ndi', 'decklink', 'obs']);
  assert.strictEqual(S.addTypes('Spout').find(t => t.id === 'syphon').name, 'Spout');
  assert.strictEqual(S.addTypes('Syphon')[0].name, 'Projector or screen');
});
test('a type has one name wherever it is said', () => {
  assert.strictEqual(S.typeName('display'), 'Projector or screen');
  assert.strictEqual(S.typeName('monitor'), 'Stage monitor');
  assert.strictEqual(S.typeName('syphon', 'Spout'), 'Spout');
  assert.strictEqual(S.typeName('obs'), 'OBS');
});
test('one free connected screen is picked for the new output, and never this computer’s own', () => {
  const own = mon(0, 'Built-in', 1440, 900, 0, 0), a = mon(1, 'Projector', 1920, 1080, 1440, 0), b = mon(2, 'Wall', 1920, 1080, 3360, 0);
  assert.strictEqual(S.freeScreen([own, a], []), a);
  assert.strictEqual(S.freeScreen([own], []), null, 'only this computer’s screen: choose later');
  assert.strictEqual(S.freeScreen([own, a, b], []), null, 'two are free: the operator chooses');
  assert.strictEqual(S.freeScreen([own, a, b], [{ left: 1440, top: 0 }]), b, 'one is already used');
  assert.strictEqual(S.freeScreen([own, a], [{ left: 1440, top: 0 }]), null, 'the only one is used');
  assert.strictEqual(S.freeScreen(undefined, undefined), null);
});

test('marqueeHits: every box the rectangle touches, from any corner', () => {
  const boxes = [{ id: 'a', x: 0, y: 0, w: 100, h: 60 }, { id: 'b', x: 120, y: 0, w: 100, h: 60 }, { id: 'c', x: 0, y: 200, w: 100, h: 60 }];
  assert.deepStrictEqual(S.marqueeHits({ x1: 90, y1: 50, x2: 130, y2: 10 }, boxes), ['a', 'b'], 'a corner reaching into two');
  assert.deepStrictEqual(S.marqueeHits({ x1: 300, y1: 300, x2: 400, y2: 400 }, boxes), [], 'empty stage');
  assert.deepStrictEqual(S.marqueeHits({ x1: 100, y1: 0, x2: 110, y2: 5 }, boxes), ['a'], 'grazing an edge counts');
  assert.deepStrictEqual(S.marqueeHits({ x1: -5, y1: -5, x2: 500, y2: 500 }, boxes), ['a', 'b', 'c'], 'all of them');
  assert.deepStrictEqual(S.marqueeHits(null, boxes), []);
  assert.deepStrictEqual(S.marqueeHits({ x1: 0, y1: 0, x2: 9, y2: 9 }, undefined), []);
});

test('joinName: numbered screens read as one phrase', () => {
  assert.strictEqual(S.joinName(['Screen 1', 'Screen 2']), 'Screens 1 + 2');
  assert.strictEqual(S.joinName(['Screen 1', 'Screen 2', 'Screen 3']), 'Screens 1 + 2 + 3');
  assert.strictEqual(S.joinName(['Left wall', 'Right wall']), 'Left wall + Right wall');
  assert.strictEqual(S.joinName(['Screen 1', 'Panel 2']), 'Screen 1 + Panel 2');
  assert.strictEqual(S.joinName([]), 'Screens');
});

test('on a screen with its own background, what fills a slide behind its words is left out; a flyer is kept', () => {
  const full = { x: -6, y: 0, w: 1920, h: 1080 }, small = { x: 60, y: 60, w: 300, h: 200 };
  const red = { id: 'red', type: 'pp', binding: 'none', pos: full, fill: { enable: true } };
  const logo = { id: 'logo', type: 'image', pos: small };
  const words = { id: 'words', type: 'pp', binding: 'verse', pos: full, fill: { enable: true } };
  const front = { id: 'front', type: 'image', pos: full };
  const said = { verse: 'ENGAGING THE POWER', reference: '', translated: '' };
  const out = S.withoutBackdrop([red, logo, words, front], said, 1920, 1080);
  assert.deepEqual(out.map(l => l.id), ['logo', 'words', 'front']);
  assert.equal(out[1].fill.enable, false);
  assert.equal(words.fill.enable, true);   // the slide itself is not changed
  assert.deepEqual(S.withoutBackdrop([red, words], { verse: '', reference: '', translated: '' }, 1920, 1080).map(l => l.id), ['red', 'words']);
  // Words typed straight onto the slide count too.
  const none = { verse: '', reference: '', translated: '' };
  assert.deepEqual(S.withoutBackdrop([red, { id: 'title', type: 'text', binding: 'custom', customText: 'Ps. 118:23' }], none, 1920, 1080).map(l => l.id), ['title']);
  assert.deepEqual(S.withoutBackdrop([red, { id: 'box', type: 'pp', binding: 'none', text: { paragraphs: [{ runs: [{ t: 'Welcome' }] }] } }], none, 1920, 1080).map(l => l.id), ['box']);
  assert.deepEqual(S.withoutBackdrop([red, { id: 'empty', type: 'text', binding: 'custom', customText: '' }], none, 1920, 1080).map(l => l.id), ['red', 'empty']);
  assert.deepEqual(S.withoutBackdrop([red, words], said, 1920, 1080, ['words']).map(l => l.id), ['red', 'words']);
});

test('a slide\'s text boxes go into a screen\'s text area as one block, in reading order at their own sizes', () => {
  const t = (id, y, h, size) => ({ id, type: 'text', binding: 'custom', customText: id, pos: { x: 50, y, w: 1800, h }, font: { size } });
  const look = { layers: [t('reference', 950, 120, 75), t('prayer', 120, 800, 96), t('title', 30, 130, 135)] };
  const out = S.styleLook(look, { box: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } }, 1920, 1080).layers;
  assert.deepEqual(out.map(l => [l.id, l.flow, l.font.size]), [['reference', 2, 75], ['prayer', 1, 96], ['title', 0, 135]]);
  out.forEach(l => assert.deepEqual(l.pos, { x: 480, y: 270, w: 960, h: 540 }));
  const { own, ...area } = out[0].within;
  assert.deepEqual(area, { x: 0.25, y: 0.25, w: 0.5, h: 0.5 });
  assert.ok(own.w > 0 && own.h > 0, 'the box it was designed in goes along');
  const broken = { layers: [t('a', 0, 100, 50), Object.assign(t('b', 200, 500, 90), { customText: 'the Lord\'s doing; it is\nmarvellous in our eyes.\n\n1. Cheques\nAgency' })] };
  assert.equal(S.styleLook(broken, { place: 'middle' }, 1920, 1080).layers[1].customText, 'the Lord\'s doing; it is marvellous in our eyes.\n\n1. Cheques\nAgency');
});

test('text boxes with a shape behind one keep their arrangement in a screen\'s text area, and a single verse goes as before', () => {
  const t = (id, x, y, w, h, size, more) => Object.assign({ id, type: 'text', binding: 'custom', customText: id, pos: { x, y, w, h }, font: { size } }, more);
  const look = { layers: [
    { id: 'bg', type: 'background', pos: { x: 0, y: 0, w: 1920, h: 1080 } },
    { id: 'logo', type: 'image', pos: { x: 1700, y: 20, w: 100, h: 60 } },
    { id: 'plate', type: 'background', pos: { x: 100, y: 100, w: 1600, h: 200 } },
    t('title', 100, 100, 1600, 200, 120), t('body', 100, 300, 1600, 500, 80), t('ref', 100, 800, 1600, 100, 60),
  ] };
  const style = { box: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } };
  const out = Object.fromEntries(S.styleLook(look, style, 1920, 1080).layers.map(l => [l.id, l]));
  ['title', 'body', 'ref', 'plate'].forEach((id) => {
    const p = out[id].pos;
    assert.ok(p.x >= 480 && p.y >= 270 && p.x + p.w <= 1441 && p.y + p.h <= 811, id + JSON.stringify(p));
  });
  assert.ok(out.title.pos.y + out.title.pos.h <= out.body.pos.y + 1 && out.body.pos.y + out.body.pos.h <= out.ref.pos.y + 1, 'the boxes do not overlap');
  assert.ok(Math.abs(out.title.font.size / out.body.font.size - 1.5) < 0.05);
  assert.deepEqual([out.bg.pos, out.logo.pos], [look.layers[0].pos, look.layers[1].pos]);
  assert.equal(look.layers[3].font.size, 120);   // the slide itself is not changed
  const one = { layers: [t('only', 0, 0, 1920, 1080, 90)] };
  assert.deepEqual(S.styleLook(one, style, 1920, 1080).layers[0].pos, { x: 480, y: 270, w: 960, h: 540 });
  const verse = { layers: [t('v', 0, 0, 1920, 900, 90, { binding: 'verse' }), t('church', 0, 1000, 400, 60, 30)] };
  assert.deepEqual(S.styleLook(verse, style, 1920, 1080).layers[1].pos, verse.layers[1].pos);
});

test('a designed slide in a text area: the headline leads, references share a line, trimmings are left out', () => {
  const x = (id, text, p, size, opacity) => ({ id, type: 'text', binding: 'custom', customText: text, pos: { x: p[0], y: p[1], w: p[2], h: p[3] }, font: { size }, opacity, color: id === 'head' ? '#ffffff' : '#112233', align: /chip/.test(id) ? 'center' : 'left' });
  const plate = (id, p) => ({ id, type: 'background', fill: 'solid', pos: { x: p[0], y: p[1], w: p[2], h: p[3] } });
  const look = { layers: [
    { id: 'bg', type: 'background', pos: { x: 0, y: 0, w: 1920, h: 1080 } },
    x('number', '01', [1080, 250, 740, 580], 480, 7), x('label', 'Point 1 of 28', [120, 230, 900, 48], 30, 100),
    x('head', 'Prophecy is the unveiling of God’s plan and purpose', [120, 300, 1180, 500], 88, 100),
    plate('p0', [120, 840, 406, 62]), x('chip0', 'Deuteronomy 18:21–22', [120, 852, 406, 44], 32, 100),
    plate('p1', [544, 840, 285, 62]), x('chip1', 'Ezekiel 12:25', [544, 852, 285, 44], 32, 100),
    x('footer', 'CHURCH NAME', [120, 990, 1100, 36], 22, 55),
  ] };
  const out = S.styleLook(look, { box: { x: 0.01, y: 0.02, w: 0.98, h: 0.31 } }, 1920, 1080).layers;
  assert.deepEqual(out.map(l => l.id), ['bg', 'label', 'head', 'chip0']);
  assert.equal(out[3].customText, 'Deuteronomy 18:21–22  ·  Ezekiel 12:25');
  assert.deepEqual([out[2].font.size, out[3].color, out[3].align, out[1].flow, out[3].flow], [88, '#ffffff', 'left', 0, 2]);
  assert.equal(out[3].font.size, 37);
});

const roleText = (id, text, y, size, more) => Object.assign({ id, type: 'text', binding: 'custom', customText: text, pos: { x: 100, y, w: 1700, h: 100 }, font: { size } }, more);
test('what each layer is: title, small lines, pictures, reference; the main words are in none', () => {
  const layers = [
    { id: 'bg', type: 'image', pos: { x: 0, y: 0, w: 1920, h: 1080 } }, { id: 'logo', type: 'image', pos: { x: 0, y: 0, w: 200, h: 200 } },
    roleText('t', 'PRAYER 1', 50, 90), roleText('b', 'Father, thank you for the great things you have done', 400, 120), roleText('f', 'Ps. 118:23', 900, 70), roleText('n', '01', 50, 480, { opacity: 7 }),
  ];
  const roles = S.layerRoles(layers, 1920, 1080);
  assert.deepEqual(layers.map(l => roles.get(l) || null), [null, 'pictures', 'title', null, 'small', 'small']);
  const verse = [{ id: 'v', type: 'text', binding: 'verse' }, { id: 'r', type: 'text', binding: 'reference' }, { id: 'tr', type: 'text', binding: 'verse_translated' }];
  const r2 = S.layerRoles(verse, 1920, 1080);
  assert.deepEqual(verse.map(l => r2.get(l) || null), [null, 'reference', 'translation']);
});
test('a screen hides a part on every slide, with the pill behind it, and restyles one part alone', () => {
  const look = { layers: [
    { id: 'pill', type: 'background', pos: { x: 90, y: 890, w: 1720, h: 120 } },
    roleText('t', 'PRAYER 1', 50, 90), roleText('b', 'Father, thank you for the great things you have done', 400, 120), roleText('f', 'Ps. 118:23', 900, 70),
  ] };
  assert.deepEqual(S.styleLook(look, { hide: ['small', 'nonsense'] }, 1920, 1080).layers.map(l => l.id), ['t', 'b']);
  const out = S.styleLook(look, { size: 50, color: '#ffffff', parts: { title: { size: 200, color: '#F5421A' } } }, 1920, 1080).layers;
  assert.deepEqual(out.filter(l => l.font).map(l => [l.font.size, l.color]), [[90, '#f5421a'], [60, '#ffffff'], [35, '#ffffff']]);
  assert.equal(look.layers.length, 4);
  const verse = { layers: [{ id: 'v', type: 'text', binding: 'verse', pos: { x: 0, y: 0, w: 1, h: 1 }, font: { size: 80 } }, { id: 'r', type: 'text', binding: 'reference', pos: { x: 0, y: 0, w: 1, h: 1 }, font: { size: 40 } }] };
  const boxed = S.styleLook(verse, { box: { x: 0, y: 0, w: 1, h: 0.5 }, hide: ['reference'] }, 1920, 1080).layers;
  assert.deepEqual(boxed.map(l => [l.id, l.pos.h]), [['v', 540]]);   // the verse has the whole box
});
test('a hidden layer gives its space to what is left of the slide', () => {
  const box = { x: 0.07, y: 0.04, w: 0.86, h: 0.3 };
  const t = (name, text, p, size) => ({ id: name, name, type: 'text', binding: 'custom', customText: text, pos: { x: p[0], y: p[1], w: p[2], h: p[3] }, font: { size } });
  const look = { layers: [t('verse', 'If it had not been the Lord who was on our side', [512, 238, 1331, 768], 120), t('number', '1.', [74, 130, 438, 877], 400), t('ref', 'Psalm 124', [569, 65, 1197, 173], 80)] };
  const verse = (off) => S.styleLook(look, { box, off }, 1920, 1080, true).layers.find(l => l.id === 'verse');
  assert.ok(verse([]).pos.w < 1920 * box.w * 0.8, 'beside its number');
  assert.equal(verse(['part:number']).pos.w, Math.round(1920 * box.w), 'the whole width without it');
  const alone = verse(['part:number', 'part:ref']);
  assert.deepEqual([alone.pos.w, alone.pos.h, alone.flow], [Math.round(1920 * box.w), Math.round(1080 * box.h), undefined], 'the whole area on its own');
});
test('a verse with its number beside it keeps that arrangement in a text area, at any shape of area', () => {
  const t = (id, text, p, size) => ({ id, type: 'text', binding: 'custom', customText: text, pos: { x: p[0], y: p[1], w: p[2], h: p[3] }, font: { size }, align: 'center' });
  const look = { layers: [
    t('verse', 'If it had not been the Lord who was on our\nside, now may Israel say;', [512, 238, 1331, 768], 120), t('number', '1.', [74, 130, 438, 877], 400), t('ref', 'Psalm 124', [569, 65, 1197, 173], 80),
  ] };
  [{ x: 0.07, y: 0.18, w: 0.85, h: 0.64 }, { x: 0.07, y: 0.04, w: 0.86, h: 0.3 }].forEach((box) => {
    const { verse, number, ref } = Object.fromEntries(S.styleLook(look, { box }, 1920, 1080, true).layers.map(l => [l.id, l]));
    assert.ok(number.pos.x + number.pos.w <= verse.pos.x + 2 && ref.pos.y + ref.pos.h <= verse.pos.y + 2, 'number on the left, reference above');
    [verse, number, ref].forEach(l => assert.ok(l.flow === undefined && l.pos.x >= 1920 * box.x - 1 && l.pos.y >= 1080 * box.y - 1 && l.pos.x + l.pos.w <= 1920 * (box.x + box.w) + 2 && l.pos.y + l.pos.h <= 1080 * (box.y + box.h) + 2, l.id));
    assert.equal(verse.customText, 'If it had not been the Lord who was on our side, now may Israel say;');
  });
});
test('every layer of a slide has its own eye, which goes for the same layer on the deck\'s other slides', () => {
  const t = (name, id, text, p, size) => ({ id, name, type: 'text', binding: 'custom', customText: text, pos: { x: p[0], y: p[1], w: p[2], h: p[3] }, font: { size } });
  const slide = (n) => ({ layers: [
    { id: 'pic' + n, name: 'Media', type: 'image', src: 'a.png', pos: { x: 0, y: 0, w: 1920, h: 1080 } }, { id: 'logo' + n, name: 'Logo', type: 'image', src: 'b.png', pos: { x: 50, y: 50, w: 100, h: 100 } },
    t('verse', 'v' + n, 'If it had not been the Lord who was on our side', [512, 238, 1331, 768], 120), t('number', 'n' + n, `${n}.`, [74, 130, 438, 877], 400), t('reference', 'r' + n, 'Psalm 124', [569, 65, 1197, 173], 80),
  ] });
  const look = slide(1), keys = S.layerKeys(look.layers, S.layerRoles(look.layers, 1920, 1080), 1920, 1080);
  assert.equal(new Set(keys.values()).size, 5);
  assert.equal(keys.get(look.layers[0]), 'backdrop');
  const off = [keys.get(look.layers[3])], ids = (l, words) => S.styleLook(l, words, 1920, 1080, true).layers.map(x => x.id);
  assert.deepEqual(ids(look, { off }), ['pic1', 'logo1', 'v1', 'r1'], 'the number only');
  assert.deepEqual(ids(slide(2), { off }), ['pic2', 'logo2', 'v2', 'r2']);
  assert.deepEqual(ids(look, { off: ['backdrop'] }), ['logo1', 'v1', 'n1', 'r1']);
  const out = S.styleLook(look, { hide: ['pictures', 'title', 'small'], show: [keys.get(look.layers[1]), keys.get(look.layers[4])] }, 1920, 1080, true).layers;
  assert.deepEqual(out.map(l => [l.id, !!l.shownHere]), [['pic1', false], ['logo1', true], ['v1', false], ['r1', false]], 'its own eye counts over the kind');
  assert.deepEqual(S.styleLook({ layers: [t('verse', 'v', 'x', [0, 0, 9, 9], 9)] }, { off: ['words:verse'] }, 1920, 1080).layers.length, 1, 'slides only');
  assert.deepEqual(S.cleanWords({ off: ['a', 'a', 3, ''], show: [] }), { off: ['a'] });
  const added = [{ id: 'x', name: 'Badge', type: 'background' }, { id: 'y', name: 'Note', type: 'text' }];
  assert.deepEqual(S.styleAdded(added, { off: ['added:note'], show: ['added:badge'] }).map(l => [l.id, l.shownHere]), [['x', true]]);
});
test('a slide’s own background can be switched on over a screen’s background', () => {
  assert.deepEqual(S.cleanWords({ slideBack: true }), { slideBack: true });
  assert.equal(S.cleanWords({ slideBack: 'yes' }), null);
  const st = { moodUp: null, screenStyles: S.withScreenStyle({ moodUp: { id: 'm' } }, ['a'], { words: { slideBack: true } }) };
  assert.deepEqual(S.outputStyle(st, 'a').words, { slideBack: true }, 'kept with the mood off, for when it is on again');
});
test('a hidden text area keeps its place and is not drawn', () => {
  const words = { areas: [{ shows: 'clock', off: true }, { shows: 'timer' }] };
  assert.deepEqual(S.cleanAreas(words.areas).map(a => [a.shows, !!a.off]), [['clock', true], ['timer', false]]);
  assert.deepEqual(S.areasOf({ words }).map(a => a.shows), ['timer']);
});
test('LED pieces: each goes in the first free spot of the feed, whole pixels, or nowhere', () => {
  const put = (list, w, h) => { const out = S.freeSpot(list, w, h, 1920, 1080); return out && list.concat({ id: 'p' + list.length, out }); };
  let list = put([], 512, 768);
  list = put(list, 1024, 512);
  list = put(list, 512, 512);
  const px = S.cleanPanels(list).map(p => [p.out.x * 1920, p.out.y * 1080, p.out.w * 1920, p.out.h * 1080].map(Math.round));
  assert.deepEqual(px, [[0, 0, 512, 768], [512, 0, 1024, 512], [512, 512, 512, 512]]);
  assert.deepEqual(S.packPanels(list, 1920, 1080).map(p => p.out), list.map(p => p.out));
  assert.deepEqual(S.panelClashes(list, 1920, 1080), []);
  assert.equal(S.freeSpot(list, 1900, 1000, 1920, 1080), null);
  assert.deepEqual(S.panelClashes([{ id: 'a', out: { x: 0, y: 0, w: 0.6, h: 1 } }, { id: 'b', out: { x: 0.5, y: 0, w: 0.5, h: 1 } }], 1920, 1080), ['a', 'b']);
});
test('LED pieces on the stage: as they sit in the feed, or beside the ones placed, the same size a pixel', () => {
  const two = [{ id: 'a', out: { x: 0, y: 0, w: 0.25, h: 1 } }, { id: 'b', out: { x: 0.25, y: 0, w: 0.5, h: 0.5 } }];
  const fresh = S.wallPlaces(two, 1000, 500, { x: 2, y: 1, w: 1 });
  assert.deepEqual(fresh.map(p => [p.stage.x, p.stage.y, p.stage.w]), [[2, 1, 0.25], [2.25, 1, 0.5]]);
  const beside = S.wallPlaces([Object.assign({}, two[0], { stage: { x: 0, y: 3, w: 0.5 } }), two[1]], 1000, 500, null);
  assert.deepEqual([beside[1].stage.x, beside[1].stage.y, beside[1].stage.w], [0.5, 3, 1]);
});
test('words are laid out for the piece they go on', () => {
  const panels = [{ id: 'a', out: { x: 0, y: 0, w: 0.2, h: 1 } }, { id: 'b', out: { x: 0.2, y: 0, w: 1 / 3, h: 480 / 1080 } }];
  assert.deepEqual(S.wordsSize({ panels, wordsPanel: 'b' }, 1920, 1080), { w: 640, h: 480, piece: true });
  assert.deepEqual(S.wordsSize({ panels, wordsPanel: null }, 1920, 1080), { w: 1920, h: 1080 });
  assert.deepEqual(S.wordsSize(undefined, 1920, 1080), { w: 1920, h: 1080 });
});

test('⌘1/⌘2 remember each screen with its physical screen, and read an older id-only save', () => {
  const screen = { name: 'HDMI', width: 1920, height: 1080, left: 1440, top: 0 };
  const raw = S.withKeptScreens('{"stage":["mon"]}', 'audience', [{ id: 'main', screen }, { id: 'ndi-1' }]);
  assert.deepEqual(S.keptScreens(raw, 'audience'), [{ id: 'main', screen }, { id: 'ndi-1', screen: null }]);
  assert.deepEqual(S.keptScreens(raw, 'stage'), [{ id: 'mon', screen: null }]);
  assert.deepEqual(S.keptScreens(raw, 'none'), []);
  assert.deepEqual(S.keptScreens('not json', 'audience'), []);
  assert.deepEqual(JSON.parse(S.withKeptScreens('not json', 'stage', [])), { stage: [] });
});

test('withoutHeld gives a held screen the values from before its first held edit, and leaves the rest', () => {
  const now = {
    screenStyles: { a: { words: { size: 9 } }, b: { words: { size: 5 } } },
    outputLayers: { a: { slide: false }, b: { slide: true } },
    screenSetup: { a: { media: { src: 'new.mp4' } } },
    screenCanvases: [{ id: 'c1', name: 'new' }, { id: 'c2', name: 'x' }],
    outputThemes: { a: 'new', b: 'y' },
    other: 1,
  };
  const before = { outputThemes: { a: 'old', b: 'x' }, screenStyles: { b: { words: { size: 1 } } }, outputLayers: { a: { slide: true } }, screenSetup: {}, screenCanvases: [{ id: 'c1', name: 'old' }] };
  const out = S.withoutHeld(now, [{ ids: ['a'], canvasIds: ['c1'], before }]);
  assert.deepEqual(out.screenStyles, { b: { words: { size: 5 } } });   // a had none before; b is not held
  assert.deepEqual(out.outputLayers, { a: { slide: true }, b: { slide: true } });
  assert.deepEqual(out.screenSetup, {});
  assert.deepEqual(out.screenCanvases, [{ id: 'c1', name: 'old' }, { id: 'c2', name: 'x' }]);
  assert.deepEqual(out.outputThemes, { a: 'old', b: 'y' });
  assert.equal(out.other, 1);
  assert.equal(now.screenStyles.a.words.size, 9);   // the real settings are untouched
  assert.deepEqual(S.withoutHeld(now, []).screenStyles, now.screenStyles);
});

test('an LED feed splits into any grid of equal pieces, up to the most there can be', () => {
  const g = S.gridPanels(4, 2);
  assert.equal(g.length, 8);
  assert.deepEqual(g[5].out, { x: 0.25, y: 0.5, w: 0.25, h: 0.5 });
  assert.equal(S.panelClashes(g, 1920, 1080).length, 0);
  assert.equal(S.gridPanels(100, 9).length, S.MAX_PANELS);
});

test('a screen hides a kind of layer on every slide, set once', () => {
  const pic = (id, x = 0, w = 1920, h = 1080) => ({ id, type: 'image', pos: { x, y: 0, w, h } });
  const first = { layers: [{ id: 'bg', type: 'background' }, roleText('a', 'Welcome to church this morning', 400, 60), pic('one'), pic('two', 100, 400, 400)] };
  const next = { layers: [pic('three'), roleText('b', 'Another slide, made another way', 400, 60)] };
  const ids = (look, words, slide) => S.styleLook(look, words, 1920, 1080, slide).layers.map(l => l.id);
  assert.deepEqual(ids(first, { hide: ['pictures'] }, true), ['bg', 'a']);
  assert.deepEqual(ids(next, { hide: ['pictures'] }, true), ['three', 'b']);   // behind the words: its background
  assert.deepEqual(ids({ layers: [pic('pp-back'), pic('image-flyer')] }, { hide: ['pictures'] }, true), ['pp-back']);
  assert.deepEqual(ids({ layers: [pic('image-a'), pic('image-b')] }, { hide: ['pictures'] }, true), []);
  assert.deepEqual(ids({ layers: [pic('pp-only')] }, { hide: ['pictures'] }, true), []);
  assert.deepEqual(ids(first, { hide: ['words'] }, true), ['bg', 'one', 'two']);
  // A verse keeps its theme's pictures and its words.
  const verse = { layers: [pic('back'), { id: 'v', type: 'text', binding: 'verse' }, pic('logo', 0, 200, 200)] };
  assert.deepEqual(ids(verse, { hide: ['pictures', 'words'] }), ['back', 'v', 'logo']);
  // A song on that theme: its picture behind the words is the background, and stays.
  assert.deepEqual(ids(verse, { hide: ['pictures'] }, true), ['back', 'v']);
  assert.deepEqual(S.styleAdded([pic('x'), { id: 't', type: 'text' }], { hide: ['pictures'] }).map(l => l.id), ['t']);
  // A slide with no words is its picture: Images off leaves it on (owner, 19 Dec 2026); other hidden kinds still go.
  const flyer = (look, words) => S.styleLook(look, words, 1920, 1080, true, true).layers.map(l => l.id);
  assert.deepEqual(flyer({ layers: [pic('pp-only')] }, { hide: ['pictures'] }), ['pp-only']);
  assert.deepEqual(flyer({ layers: [pic('image-a'), pic('image-b')] }, { hide: ['pictures'] }), ['image-a', 'image-b']);
  assert.deepEqual(S.styleAdded([pic('x')], { hide: ['pictures'] }, true).map(l => l.id), ['x']);
  // A verse is never wordless in this sense.
  assert.deepEqual(S.styleLook(verse, { hide: ['pictures'] }, 1920, 1080, false, true).layers.map(l => l.id), ['back', 'v', 'logo']);
});

test('a caption gives way to the screen under it, and a narrow piece shows none', () => {
  const at = (id, x, y, w, h) => ({ id, x, y, w, h });
  assert.deepEqual(S.captionLines([at('a', 0, 0, 200, 100), at('b', 0, 130, 200, 100), at('c', 300, 0, 200, 100), at('d', 300, 110, 200, 100), at('e', 600, 0, 40, 100)]), { a: 1, b: 2, c: 0, d: 2, e: 0 });
});

test('a screen keyed over a camera shows Media only when switched on', () => {
  assert.equal(S.keyingOn({ outputKeying: { s: 'chroma' } }, 's'), true);
  assert.equal(S.keyingOn({ outputKeying: { s: 'none' } }, 's'), false);
  assert.equal(S.keyingOn({ screenSetup: { s: { kind: 'stream' } } }, 's'), false);   // a Stream with no key is a full picture
  assert.equal(S.effectiveLayers({}, false, true).media, false);
  assert.equal(S.effectiveLayers({ media: true }, false, true).media, true);
  assert.equal(S.effectiveLayers({}, false, false).media, true);
  const list = S.fromSettings({ extraDisplays: [{ id: 'k', name: 'Stream' }], outputKeying: { k: 'alpha' } }, [], null);
  assert.equal(S.byId(list, 'k').shows.layers.media, false);
});

test('a slide header goes at the top of a screen text box, the words under it', () => {
  const t = (id, binding, y, size, customText = '') => ({ id, type: 'text', binding, customText, visible: true, pos: { x: 260, y, w: 1400, h: 100 }, font: { size, lineHeight: 1.25 }, align: 'center' });
  const look = { layers: [t('header', 'custom', 110, 48, 'Point one'), t('verse', 'verse', 280, 64), t('footer', 'custom', 970, 28, 'Sunday Service')] };
  const out = S.styleLook(look, { box: { x: 0.1, y: 0.05, w: 0.8, h: 0.4 } }, 1920, 1080, true);
  const at = (id) => out.layers.find(l => l.id === id).pos;
  assert.equal(at('header').y, 54);
  assert.ok(at('verse').y >= at('header').y + at('header').h, 'the words start under the header');
  assert.ok(at('verse').y + at('verse').h <= Math.round(1080 * 0.45) + 1, 'and stay in the box');
  assert.equal(at('footer').y, 970);   // a footer keeps its place
});

test('a screen with a background of its own shows Media only when switched on', () => {
  assert.equal(S.mediaWaits({ screenStyles: { d: { media: { kind: 'file', src: '/api/media/folders/kairo/file/Pillars.mp4' } } } }, 'd'), true);
  assert.equal(S.mediaWaits({ screenSetup: { d: { media: { kind: 'file', src: '/api/media/folders/kairo/file/Pillars.mp4' } } } }, 'd'), true);
  assert.equal(S.mediaWaits({}, 'd'), false);
});

test('a slide whose words a screen hides keeps its background picture off', () => {
  const bg = { id: 'bg', type: 'image', visible: true, src: 'x.png', pos: { x: 0, y: 0, w: 1920, h: 1080 } };
  assert.equal(S.withoutBackdrop([bg], { verse: '' }, 1920, 1080, []).length, 1);         // a flyer keeps it
  assert.equal(S.withoutBackdrop([bg], { verse: '' }, 1920, 1080, [], true).length, 0);   // words hidden, or pictures wait: it goes
});

test('words under a photo that fills the slide are not brought up by a screen with its own background', () => {
  const words = { id: 'w', type: 'text', binding: 'custom', customText: 'Good News!', pos: { x: 60, y: 10, w: 1790, h: 160 } };
  const photo = (src, more) => Object.assign({ id: 'p', type: 'pp', binding: 'none', opacity: 1, pos: { x: -176, y: 0, w: 2272, h: 1080 }, fill: { enable: true, media: { kind: 'image', src } } }, more);
  const over = S.withoutBuried({ layers: [words, photo('/a.jpeg')] }, {}, 1920, 1080);
  assert.deepEqual([over.words, over.look.layers.map(l => l.id)], [false, ['p']]);
  const kept = (layers, style) => { const r = S.withoutBuried({ layers }, style || {}, 1920, 1080); return r.words && r.look.layers.length === layers.length; };
  assert.ok(kept([photo('/a.jpeg'), words]), 'the photo is behind the words');
  assert.ok(kept([words, photo('/frame.png')]), 'a PNG may be see-through');
  assert.ok(kept([words, photo('/a.jpeg', { opacity: 0.4 })]), 'a faint photo');
  assert.ok(kept([words, photo('/a.jpeg')], { p: { visible: false } }), 'a photo switched off');
  const title = Object.assign({}, words, { id: 't' });
  assert.equal(S.withoutBuried({ layers: [words, photo('/a.jpeg'), title] }, {}, 1920, 1080).words, true);
  assert.equal(S.fullPicture({ layers: [photo('/a.png'), words] }, {}, 1920, 1080), true);
  assert.equal(S.fullPicture({ layers: [words] }, {}, 1920, 1080), false);
});

test("a countdown's design keeps its own places on a screen with a text area", () => {
  const at = (x, y) => ({ x, y, w: 600, h: 80 });
  const look = { layers: [{ id: 'n', type: 'text', binding: 'timer', pos: at(300, 300) }, { id: 'a', type: 'text', binding: 'custom', customText: 'Welcome', pos: at(80, 800) }, { id: 'b', type: 'text', binding: 'custom', customText: 'Service begins in', pos: at(600, 90) }] };
  const words = { box: { x: 0.05, y: 0.05, w: 0.9, h: 0.4 } };
  assert.equal(S.styleLook(look, words, 1920, 1080), look);
  const verse = { layers: [{ id: 'v', type: 'text', binding: 'verse', pos: at(0, 500) }, ...look.layers] };
  assert.notEqual(S.styleLook(verse, words, 1920, 1080), verse, 'a theme with a verse still goes in the area');
});

test('once no mood is up, only the screens it borrowed have their own background back', () => {
  const own = { kind: 'file', src: '/api/media/bin/file/glass.mp4', name: 'Glass' }, moods = { kind: 'file', src: '/api/media/bin/file/fold.mp4', name: 'Fold' };
  const st = { screenStyles: { lent: { media: own }, named: { media: own } }, screenSetup: { lent: { media: null }, named: { media: moods }, plain: {} } };
  assert.deepStrictEqual(S.withPicture(st), ['named']);
  assert.deepStrictEqual(Object.keys(S.ownBack(st, ['lent', 'named', 'plain'], S.withPicture(st)).screens), ['lent']);
});

// ── Words while a Look's screen theme is on ──
const lowerThird = { id: 'screen-lower-third', layers: [
  { id: 'zone', type: 'videozone', visible: true, pos: { x: 0, y: 0, w: 1920, h: 1080 } },
  { id: 'verse', type: 'text', visible: true, binding: 'verse', customText: '', pos: { x: 120, y: 790, w: 1680, h: 150 }, font: { size: 44 }, opacity: 100 },
  { id: 'ref', type: 'text', visible: true, binding: 'reference', customText: '', pos: { x: 120, y: 958, w: 1680, h: 0 }, font: { size: 22, lineHeight: 1.2 }, opacity: 90 },
] };
const box = (id, y, text, more) => Object.assign({ id, type: 'text', visible: true, binding: 'custom', customText: text, pos: { x: 60, y, w: 1800, h: 130 }, font: { size: 90 }, opacity: 100 }, more);

test('a screen theme says where the words go: the screen\'s own text area gives way, its style and what it hides stay', () => {
  const words = { box: { x: 0.01, y: 0.02, w: 0.98, h: 0.31 }, align: 'left', color: '#ffcc00', hide: ['title'], areas: [{ shows: 'reference', box: { x: 0.5, y: 0.9, w: 0.5, h: 0.05 } }] };
  assert.deepEqual(S.wordsInFrame(words, false), { color: '#ffcc00', hide: ['title'] });
  const card = S.wordsInFrame(words, true);
  assert.ok(card.box.y < 0.1 && card.box.h > 0.8, 'in a content zone the words have the whole card');
  assert.equal(card.align, 'left');
  assert.equal(S.wordsInFrame({ color: '#ffcc00' }, true).box, undefined, 'a screen with no text area keeps the slide as designed');
  assert.equal(S.wordsInFrame(null, true), null);
});

test('a slide in a lower third: every box\'s words, in reading order, with their line breaks', () => {
  const look = { layers: [box('from', 955, 'Ps. 118:23'), box('title', 30, 'PRAYER 1'), box('words', 119, 'Father, thank you for the\ningathering of great multitudes.')] };
  const said = { verse: 'Father, thank you for the\ningathering of great multitudes.', reference: '', translated: '' };
  const out = S.slideInFrame(lowerThird, look, {}, said, null, 1920, 1080);
  assert.equal(out.verse, said.verse);
  const at = (id) => out.look.layers.find(l => l.id === id);
  assert.equal(at('verse-above').customText, 'PRAYER 1');
  assert.equal(at('ref').customText, 'Ps. 118:23');
  assert.ok(at('verse').pos.y > 790 && at('verse').pos.y + at('verse').pos.h === 940, 'the title takes its line from the words\' box');
  // What this screen hides stays hidden, and the theme's own box is whole again.
  const hidden = S.slideInFrame(lowerThird, look, {}, said, { box: { x: 0, y: 0, w: 1, h: 0.3 }, hide: ['title'] }, 1920, 1080);
  assert.equal(hidden.look.layers.some(l => l.customText === 'PRAYER 1'), false);
  assert.deepEqual(hidden.look.layers.find(l => l.id === 'verse').pos, lowerThird.layers[1].pos);
});

test('a slide in a lower third: a song, a plain slide, several long boxes and a picture', () => {
  const song = { layers: [box('ink', 200, '', { binding: 'verse' }), box('verse', 200, '', { binding: 'verse' })] };
  assert.equal(S.slideInFrame(lowerThird, song, { verse: { pos: { x: 0, y: 0, w: 900, h: 90 } } }, { verse: 'Holy\nforever' }, null, 1920, 1080).verse, 'Holy\nforever');
  assert.equal(S.slideInFrame(lowerThird, null, {}, { verse: 'Words', reference: 'Title' }, null, 1920, 1080).reference, 'Title');
  const long = (n) => `${n} `.repeat(30).trim();
  const two = S.slideInFrame(lowerThird, { layers: [box('b', 600, long('two')), box('a', 100, long('one'))] }, {}, { verse: long('two') }, null, 1920, 1080);
  assert.equal(two.verse, long('one') + '\n' + long('two'));
  const flyer = S.slideInFrame(lowerThird, { layers: [{ id: 'p', type: 'image', visible: true, src: '/a.png', pos: { x: 0, y: 0, w: 1920, h: 1080 } }] }, {}, { verse: '' }, null, 1920, 1080);
  assert.equal(flyer.verse + flyer.reference, '');
});

test('words set beside a theme\'s picture go to the middle once the screen has a background of its own', () => {
  const text = (binding, x, w, more) => ({ id: binding, type: 'text', visible: true, binding, align: 'left', pos: { x, y: 190, w, h: 610 }, ...more });
  const photo = { id: 'p', type: 'background', src: '/a.webp', pos: { x: 1320, y: 0, w: 600, h: 1080 } };
  const at = (layers) => S.wordsCentred({ layers }, 1920, 1080).layers.filter(l => l.type === 'text').map(l => [l.pos.x, l.align]);
  assert.deepEqual(at([photo, text('verse', 150, 1020), text('reference', 150, 1020)]), [[450, 'center'], [450, 'center']]);
  assert.deepEqual(at([{ id: 'b', type: 'background' }, text('verse', 120, 1000)]), [[120, 'left']], 'no picture to clear: left on purpose');
  assert.deepEqual(at([photo, text('verse', 120, 1500)]), [[120, 'left']], 'already across the slide');
  assert.deepEqual(at([photo, text('verse', 150, 1020), text('custom', 1300, 400)]), [[150, 'left'], [1300, 'left']], 'something beside them');
});

test('a slide moved, resized or recoloured by hand still follows its screen\'s words style', () => {
  const look = { layers: [{ id: 'v', name: 'Words', type: 'text', binding: 'verse', font: { size: 64, family: 'Anton' }, color: '#ffffff', colorFill: 'gradient', align: 'left', pos: { x: 150, y: 190, w: 1020, h: 610 } }] };
  const own = { v: { pos: { x: 200, y: 700, w: 1500, h: 900 }, font: { size: 90 }, color: '#ff0000', shrink: false } };
  const box = { x: 0.1, y: 0.05, w: 0.8, h: 0.3 };
  const [boxed] = S.styleLook(look, { box, size: 50 }, 1920, 1080, true, false, own).layers;
  assert.deepEqual(boxed.pos, { x: 192, y: 54, w: 1536, h: 324 });
  assert.deepEqual([boxed.font.size, boxed.font.family, boxed.shrink], [45, 'Anton', undefined], 'its own size, scaled by the screen, and shrunk to fit');
  // What the screen does not set stays as the slide has it, and is not laid on twice.
  const [tinted] = S.styleLook(look, { align: 'center' }, 1920, 1080, true, false, own).layers;
  assert.deepEqual([tinted.pos, tinted.align, tinted.color, tinted.colorFill, tinted.shrink], [own.v.pos, 'center', '#ff0000', undefined, false]);
  assert.equal(S.styleLook(look, { box }, 1920, 1080, true, false, {}).layers[0].ownIn, undefined);
});

test('a sermon slide in a text area keeps its design: its words fill the area, the cropped word and side lines stay around them', () => {
  const t = (id, customText, pos, size, more = {}) => ({ id, type: 'text', visible: true, binding: 'custom', customText, pos: { x: pos[0], y: pos[1], w: pos[2], h: pos[3] }, font: { size }, opacity: 100, ...more });
  const look = { layers: [
    t('ghost', 'Christmas', [60, 200, 2120, 800], 560, { name: 'Ghost word', opacity: 50, decor: true, rotation: -4 }),
    t('left', 'A church with a long name of its own, here', [-340, 522, 840, 36], 22, { opacity: 70, rotation: -90 }),
    t('right', 'A church with a long name of its own, here', [1420, 522, 840, 36], 22, { opacity: 70, rotation: 90 }),
    t('headline', 'Christmas is for all', [260, 200, 1400, 470], 150),
    t('script', 'Everyone', [300, 560, 1320, 260], 230, { rotation: -6 }),
    t('refs', 'John 1:1', [300, 860, 1320, 50], 34),
  ] };
  const box = { x: 0.1, y: 0.1, w: 0.5, h: 0.5 }, out = S.styleLook(look, { box }, 1920, 1080, true).layers;
  assert.deepEqual(out.map(l => l.id), ['ghost', 'left', 'right', 'headline', 'script', 'refs'], 'every layer that is on shows');
  const [ghost, , , head, script, refs] = out;
  [head, script, refs].forEach(l => assert.ok(l.pos.x >= 192 && l.pos.y >= 108 && l.pos.x + l.pos.w <= 1153 && l.pos.y + l.pos.h <= 649 && l.flow === undefined, l.id));
  assert.ok(head.font.size > 95 && Math.abs(script.font.size / head.font.size - 230 / 150) < 0.02 && refs.font.size === 34, 'large, in proportion, the small line still readable');
  assert.ok(Math.abs(ghost.font.size / head.font.size - 560 / 150) < 0.05 && !ghost.within);
  assert.deepEqual(S.styleLook(look, { box, off: ['part:ghost word'] }, 1920, 1080, true).layers.map(l => l.id), ['left', 'right', 'headline', 'script', 'refs'], 'its own eye off');
});

test('a slide as its words only: in the order they have on it, in the screen\'s style and place', () => {
  const t = (id, customText, pos, size, more = {}) => ({ id, name: id, type: 'text', visible: true, binding: 'custom', customText, pos: { x: pos[0], y: pos[1], w: pos[2], h: pos[3] }, font: { size, family: 'Anton', italic: true }, color: '#ddcc88', opacity: 100, ...more });
  const look = { layers: [
    { id: 'bg', name: 'Background', type: 'background', pos: { x: 0, y: 0, w: 1920, h: 1080 } }, { id: 'rule', name: 'Rule', type: 'background', pos: { x: 100, y: 500, w: 200, h: 5 } },
    { id: 'logo', name: 'Logo', type: 'image', src: 'l.png', pos: { x: 50, y: 50, w: 100, h: 100 } },
    t('refs', 'John 1:1  ·  Psalm 23:1', [300, 860, 1320, 50], 34), t('ghost', 'Light', [60, 200, 2120, 800], 560, { opacity: 50, decor: true, rotation: -4 }),
    t('headline', 'The *light* that shines in the middle of', [260, 200, 1400, 470], 150, { accentColor: '#ff0000' }), t('script', 'Winter', [300, 560, 1320, 260], 230, { rotation: -6 }),
  ] };
  const theme = { layers: [{ id: 'tb', type: 'background' }, { id: 'v', type: 'text', binding: 'verse', pos: { x: 200, y: 150, w: 1520, h: 700 }, font: { family: 'Manrope', size: 80, weight: 600 }, color: '#ffffff', align: 'center' },
    { id: 'r', type: 'text', binding: 'reference', pos: { x: 200, y: 870, w: 1520, h: 80 }, font: { family: 'Manrope', size: 40 }, color: '#eeeeee' }] };
  const alone = (raw, slide = {}) => S.wordsOnly({ look, style: {}, verse: '', reference: '', ...slide }, theme, raw, 1920, 1080);
  const all = alone(null).look.layers, out = all.filter(l => !l.beside);
  assert.deepEqual(all.filter(l => l.beside).map(l => l.id), ['rule', 'logo'], 'its pictures and shapes come too, not its background or the word drawn behind');
  assert.deepEqual(out.map(l => [l.id, l.flow]), [['headline', 0], ['script', 1], ['refs', 2]], 'the slide\'s words only, top to bottom');
  assert.deepEqual(out.map(l => [l.font.family, l.font.size, l.color, !!l.font.italic, l.rotation]), [['Manrope', 80, '#ffffff', false, undefined], ['Manrope', 80, '#ffffff', false, undefined], ['Manrope', 34, '#eeeeee', false, undefined]]);
  assert.equal(out[0].customText, 'The light that shines in the middle of');
  assert.deepEqual(out[0].within, { x: 200 / 1920, y: 150 / 1080, w: 1520 / 1920, h: 800 / 1080 });
  // In this screen's text area they keep the order, and its own style is laid on.
  const low = { box: { x: 0, y: 0.5, w: 1, h: 0.5 }, font: 'Inter' }, styled = S.styleLook(alone(low).look, low, 1920, 1080, true).layers, placed = styled.filter(l => !l.beside);
  assert.deepEqual(styled.filter(l => l.beside).map(l => l.pos), [{ x: 100, y: 790, w: 200, h: 3 }, { x: 75, y: 565, w: 50, h: 50 }], 'the rest in the same part of the area as of the slide');
  assert.deepEqual(placed.map(l => [l.id, l.flow, l.font.family, l.within.y]), [['headline', 0, 'Inter', 0.5], ['script', 1, 'Inter', 0.5], ['refs', 2, 'Inter', 0.5]]);
  // A layer switched on for this screen still shows; one hidden on the slide or here does not.
  assert.deepEqual(alone({ show: ['part:ghost'] }).look.layers.map(l => l.id), ['rule', 'logo', 'ghost', 'headline', 'script', 'refs']);
  assert.deepEqual(alone({ off: ['pictures:logo', 'shapes:rule'] }, { style: { refs: { visible: false } } }).look.layers.map(l => l.id), ['headline', 'script']);
  assert.equal(S.styleLook(alone(null).look, { off: ['part:refs'] }, 1920, 1080, true).layers.length, 4);
  // Words made bigger on the slide by hand stay bigger; a box moved by hand still goes to this screen's place.
  const hand = alone(null, { style: { headline: { font: { size: 300 }, pos: { x: 0, y: 0, w: 900, h: 400 } } } }).look.layers.find(l => l.id === 'headline');
  assert.deepEqual([hand.font.size, hand.pos.x], [160, 200]);
});
// Church, 25 Dec 2026: each sermon style reached the LED in an order of its own, some of it outside the text area.
const SermonSlides = require('./sermon_slides.js');
const LOW = { x: 86 / 1920, y: 44 / 1080, w: 1749 / 1920, h: 318 / 1080 };
const sermonStyles = () => {
  const outline = SermonSlides.readText('Grace Church\nTheme: The light that shines\n1. The light has come into the whole world – John 3:16; Rom. 6:23\n2. Walk in the light – 1 John 1:7');
  return [...new Set(SermonSlides.DESIGNS.map(d => d.layout))].map(layout => [layout, SermonSlides.newDeck(outline, { kit: 'royal', layout }).blocks[1]]);
};
test('every sermon style is the same words in the same order on a mood, in the screen\'s area and font', () => {
  const theme = { layers: [{ id: 'v', type: 'text', binding: 'verse', pos: { x: 160, y: 200, w: 1600, h: 560 }, font: { family: 'Manrope', size: 84 } }] };
  const raw = { box: LOW, font: 'Inter' };
  for (const [layout, b] of sermonStyles()) {
    // A headline given a place and a font on the slide itself changes nothing here.
    const style = { 'ss-headline': { font: { family: 'Anton', size: 120 }, pos: { x: 0, y: 600, w: 700, h: 400 } } };
    const bare = S.wordsOnly({ look: { layers: b.layers }, style, verse: b.text, reference: '' }, theme, raw, 1920, 1080);
    const out = S.styleLook(bare.look, raw, 1920, 1080, true, false, bare.style).layers.filter(l => l.type === 'text');
    assert.equal(out[0].customText, 'The light has come into the whole world', layout);
    assert.equal(out.length, 2, layout);
    assert.match(out[1].customText, /^John 3:16/, layout);
    assert.ok(out.every(l => l.font.family === 'Inter' && Math.abs(l.within.y - LOW.y) < 0.001 && Math.abs(l.within.h - LOW.h) < 0.001), layout);
  }
});
test('with no mood, a sermon slide in a low strip is its words in its own lettering, all inside the strip', () => {
  for (const [layout, b] of sermonStyles().filter(([l]) => l !== 'lower')) {
    const out = S.styleLook({ layers: b.layers }, { box: LOW }, 1920, 1080, true, false, {}).layers.filter(l => l.type === 'text');
    assert.equal(out.length, 2, layout);
    assert.ok(out.every(l => l.pos.y === 44 && l.pos.h === 318 && !l.rotation), layout);
    assert.equal(out[0].font.family, b.layers.find(l => l.id === 'ss-headline').font.family, layout);
  }
});
// Owner, 25 Dec 2026: one slide, three screens: without its background, as designed, and in the LED's own layout.
const announcement = () => ({ layers: [
  { id: 'bg', type: 'background', visible: true, fill: 'solid', color: '#ffffff' }, { id: 'photo', type: 'image', visible: true, src: 'a.jpg', pos: { x: 0, y: 0, w: 1920, h: 1080 } },
  { id: 'side', type: 'background', visible: true, fill: 'solid', color: '#222222', pos: { x: 1320, y: 0, w: 600, h: 1080 } }, { id: 'card', type: 'background', visible: true, fill: 'solid', color: '#ffffff', pos: { x: 100, y: 600, w: 900, h: 300 } },
  { id: 'head', type: 'text', binding: 'custom', visible: true, customText: 'Youth night', color: '#111111', pos: { x: 100, y: 100, w: 900, h: 120 }, font: { family: 'Anton', size: 90 } },
  { id: 'body', type: 'text', binding: 'custom', visible: true, customText: 'Friday at six in the main hall', color: '#111111', pos: { x: 140, y: 640, w: 800, h: 200 }, font: { family: 'Lora', size: 50 } },
] });
test('without its background a slide keeps its formatting, its cards and its places', () => {
  const { look, style } = S.withoutBack(announcement(), { head: { color: '#000000' } }, '#0b1a3a', 1920, 1080);
  assert.deepEqual(look.layers.map(l => l.id), ['card', 'head', 'body']);
  assert.deepEqual(look.layers.slice(1).map(l => [l.font.family, l.font.size, l.pos.x, l.pos.y]), [['Anton', 90, 100, 100], ['Lora', 50, 140, 640]]);
  assert.equal(style.head.color, '#ffffff', 'dark on a dark background, also when picked by hand');
  assert.equal(look.layers[2].color, '#111111', 'on its card it stays dark');
});
test('words that made room for a side picture go to the middle once a mood takes it away, with what was added to the slide', () => {
  const burst = (over) => ({ layers: [{ id: 'bg', type: 'background', visible: true, color: '#eeeeee' }, { id: 'rays', type: 'background', visible: true, src: 'rays.svg', pos: { x: 1320, y: 0, w: 600, h: 1080 } },
    Object.assign({ id: 'v', type: 'text', binding: 'verse', visible: true, color: '#ffffff', align: 'left', pos: { x: 150, y: 190, w: 1020, h: 610 } }, over)] });
  const added = { __customLayers: [{ id: 'c1', type: 'text', binding: 'custom', visible: true, customText: 'Welcome', color: '#ffffff', align: 'left', pos: { x: 177, y: 826, w: 500, h: 0 } }] };
  const { look, style } = S.withoutBack(burst(), added, null, 1920, 1080);
  assert.deepEqual([look.layers[0].pos.x, look.layers[0].align], [450, 'center']);
  assert.deepEqual([style.__customLayers[0].pos.x, style.__customLayers[0].align], [477, 'left'], 'it moves with the words, as it was typed');
  const placed = S.withoutBack(burst(), { v: { pos: { x: 100, y: 190, w: 1000, h: 610 } } }, null, 1920, 1080);
  assert.equal(placed.style.v.pos.x, 460, 'also where the words were moved by hand');
  const wide = S.withoutBack(burst({ pos: { x: 150, y: 190, w: 1500, h: 610 } }), {}, null, 1920, 1080);
  assert.equal(wide.look.layers[0].pos.x, 150, 'words across most of the screen stay');
});
test('dark words beside a flyer turn light even where their box runs under it, and a design\'s ghost words keep their colour', () => {
  const words = (id, more) => Object.assign({ id, type: 'text', binding: 'custom', visible: true, customText: 'Youth night', color: '#111111', align: 'left', pos: { x: 160, y: 60, w: 1100, h: 130 }, font: { family: 'Anton', size: 90 } }, more);
  const look = { layers: [{ id: 'image-abc', type: 'image', visible: true, src: 'f.png', pos: { x: 656, y: 0, w: 608, h: 1080 } }, words('beside'), words('under', { pos: { x: 700, y: 60, w: 500, h: 130 } }), words('ghost', { decor: true })] };
  assert.deepEqual(S.withoutBack(look, {}, '#0b1a3a', 1920, 1080).look.layers.slice(1).map(l => l.color), ['#ffffff', '#111111', '#111111']);
});
test('a flyer goes up whole however slides show, and a theme\'s own picture does not', () => {
  const flyer = { id: 'image-abc', type: 'image', visible: true, src: 'f.png', pos: { x: 656, y: 0, w: 608, h: 1080 } }, theme = { layers: [{ id: 'v', type: 'text', binding: 'verse', pos: { x: 160, y: 200, w: 1600, h: 560 }, font: { size: 84 } }] };
  assert.equal(S.isFlyer(announcement(), {}, 1920, 1080), false);
  const slide = { look: { layers: announcement().layers.concat(flyer) }, style: {}, verseText: '' };
  assert.equal(S.isFlyer(slide.look, {}, 1920, 1080), true);
  assert.equal(S.isFlyer(announcement(), { __customLayers: [flyer] }, 1920, 1080), true);
  const led = S.slideOver(slide, 'screen', { box: LOW }, theme, null, 1920, 1080);
  assert.deepEqual(led.look.layers.map(l => l.id), ['card', 'head', 'body', 'image-abc']);
  assert.deepEqual(led.look.layers[3].pos, flyer.pos);
});
test('an imported deck\'s flyer goes up whole too, over words typed beneath it, and its slides of words do not', () => {
  const pic = (id, src, pos) => ({ id, type: 'pp', name: 'Media', binding: 'none', visible: true, opacity: 1, pos: pos || { x: 0, y: 0, w: 1920, h: 1080 }, fill: { enable: true, media: { kind: 'image', src } } });
  const words = { id: 'w', type: 'text', binding: 'custom', visible: true, customText: 'Good news', color: '#ffffff', pos: { x: 60, y: 160, w: 1800, h: 800 }, font: { size: 80 } };
  const flyer = { layers: [pic('pp-1', 'back.png'), words, pic('pp-2', 'flyer.jpg')] }, text = { layers: [pic('pp-1', 'back.png'), words] };
  assert.deepEqual([S.isFlyer(flyer, {}, 1920, 1080), S.isFlyer(text, {}, 1920, 1080)], [true, false]);
  const on = (look) => S.slideOver({ look, style: {}, verseText: '' }, 'screen', { box: LOW }, { layers: [] }, null, 1920, 1080).look.layers.map(l => l.id);
  assert.deepEqual(on(flyer), ['pp-2']);
  assert.ok(!on(text).includes('pp-1'));
  assert.equal(S.isFlyer({ layers: [pic('pp-1', 'back.png'), Object.assign({}, words, { binding: 'verse', customText: '' })] }, {}, 1920, 1080), false, 'words the deck fills in');
});
test('the words of a slide are read in order whatever its structure: heading, one side, the other, footer', () => {
  const box = (text, x, y, w, h) => ({ id: text, type: 'text', binding: 'custom', visible: true, customText: text, color: '#ffffff', pos: { x, y, w, h }, font: { size: 60 } });
  const read = (...layers) => S.wordsOnly({ look: { layers }, style: {}, verse: '' }, { layers: [] }, null, 1920, 1080).verse.split('\n');
  const head = box('Heading', 100, 40, 1700, 120), foot = box('Footer', 100, 980, 1700, 60);
  assert.deepEqual(read(foot, box('Body', 100, 200, 1700, 700), head), ['Heading', 'Body', 'Footer']);
  assert.deepEqual(read(box('Right words', 1000, 330, 800, 300), box('Left words', 100, 420, 800, 400), box('Right title', 1000, 200, 800, 100), box('Left title', 100, 200, 800, 100), foot, head),
    ['Heading', 'Left title', 'Left words', 'Right title', 'Right words', 'Footer']);
  assert.deepEqual(read(box('Right side', 1000, 200, 800, 400), box('Left side', 100, 240, 800, 600)), ['Left side', 'Right side']);
  assert.deepEqual(read(box('Low', 1000, 700, 800, 200), box('High', 1000, 100, 800, 200)), ['High', 'Low']);
  assert.deepEqual(read(box('If it had not been', 512, 238, 1331, 768), box('1.', 74, 130, 438, 877), box('Psalm', 569, 65, 1197, 173)), ['Psalm', '1. If it had not been']);
});
test('a slide\'s short version is what a screen on Screen layout shows, over a flyer too, and nowhere else', () => {
  const theme = { layers: [{ id: 'v', type: 'text', binding: 'verse', pos: { x: 160, y: 200, w: 1600, h: 560 }, font: { family: 'Manrope', size: 84 } }] };
  const flyer = { id: 'image-abc', type: 'image', visible: true, src: 'f.png', pos: { x: 0, y: 0, w: 1920, h: 1080 } }, short = { __short: 'Youth night, Friday 6 pm' };
  for (const look of [announcement(), { layers: [flyer] }]) {
    const on = (way) => S.slideOver({ look, style: short, verseText: '' }, way, { font: 'Inter', box: LOW }, theme, null, 1920, 1080);
    const wall = on('screen'), [words] = wall.look.layers;
    assert.deepEqual([wall.verse, wall.look.layers.length, words.binding, words.font.family, words.pos.y], ['Youth night, Friday 6 pm', 1, 'verse', 'Inter', 44]);
    assert.ok(!JSON.stringify([on('design').look, on('full').look]).includes('short-version'));
  }
});
test('one slide on three screens, each its own way, and a screen\'s font only in its own layout', () => {
  const theme = { layers: [{ id: 'v', type: 'text', binding: 'verse', pos: { x: 160, y: 200, w: 1600, h: 560 }, font: { family: 'Manrope', size: 84 } }] };
  const slide = { look: announcement(), style: {}, verseText: '' }, words = { font: 'Inter', box: LOW };
  const on = (way) => S.slideOver(slide, way, words, theme, null, 1920, 1080), fonts = (d) => d.look.layers.filter(l => l.type === 'text').map(l => l.font.family);
  assert.deepEqual([fonts(on('design')), on('design').back], [['Anton', 'Lora'], false]);
  assert.deepEqual([fonts(on('full')), on('full').look.layers.length, on('full').back], [['Anton', 'Lora'], 6, true]);
  assert.deepEqual([fonts(on('screen')), on('screen').look.layers.map(l => l.pos.y)], [['Inter', 'Inter'], [44, 44]]);
});
test('how slides show is the screen\'s own: the way chosen holds with a mood or without, else each starts on what suits it', () => {
  assert.deepEqual([null, { font: 'Inter' }, { box: LOW }, { slideBack: true }, { way: 'design', box: LOW }].map(S.wayFor), ['design', 'design', 'screen', 'full', 'design']);
  assert.deepEqual([{ off: ['part:text'] }, { hide: ['title'] }, { hide: ['reference'] }].map(S.wayFor), ['screen', 'screen', 'design'], 'part of a slide hidden before there was a choice stays hidden');
  const screenStyles = { led: { words: { box: LOW } }, tv: { words: S.withWay({ font: 'Inter' }, 'full') }, wall: { words: { font: 'Inter' } } };
  [{ id: 'm' }, null].forEach(moodUp => assert.deepEqual(['led', 'tv', 'wall'].map(id => S.outputStyle({ screenStyles, moodUp }, id).slides), ['screen', 'full', 'design']));
});
test('the way chosen is kept with the screen, one at a time', () => {
  const full = S.withWay({ size: 120 }, 'full'), kept = (w) => S.withScreenStyle({}, ['a'], { words: w }).a.words;
  assert.deepEqual(kept(full), { size: 120, slideBack: true, way: 'full' });
  assert.deepEqual(kept(S.withWay(full, 'screen')), { size: 120, plain: true, way: 'screen' });
  assert.deepEqual(kept(S.withWay(full, 'design')), { size: 120, way: 'design' });
  assert.equal(kept({ way: 'other', size: 90 }).way, undefined);
});
test('No background and Full slide keep every layer of the slide, whatever was hidden here before (owner, 26 Dec 2026)', () => {
  const before = { size: 120, off: ['part:text', 'part:reference'], show: ['words:body'], hide: ['reference', 'title', 'pictures'] };
  ['design', 'full'].forEach((way) => {
    const now = S.withWay(before, way);
    assert.deepEqual([now.off, now.show, now.hide], [undefined, undefined, ['reference']], 'a verse\'s reference stays hidden');
    const ids = S.slideOver({ look: announcement(), style: {}, verseText: '' }, way, now, { layers: [] }, null, 1920, 1080).look.layers.map(l => l.id);
    ['card', 'head', 'body'].forEach(id => assert.ok(ids.includes(id), `${id} with ${way}`));
  });
  assert.equal(S.eyesOnly({ hide: ['reference'] }), null, 'and does not hide the slide\'s own');
  // Saved on the screen before that rule (Lab, 26 Dec 2026): it no longer takes anything off the slide.
  ['design', 'full'].forEach(way => assert.deepEqual(S.outputStyle({ screenStyles: { a: { words: { ...before, way } } } }, 'a').words, Object.assign({ size: 120, hide: ['reference'] }, { way })));
  assert.deepEqual(S.outputStyle({ screenStyles: { a: { words: { ...before, way: 'screen' } } } }, 'a').words.off, before.off, 'the screen\'s own layout keeps them');
  // An eye set in Advanced under the choice holds, until another is picked.
  const eyed = S.cleanWords({ way: 'design', eyes: 'design', off: ['part:text'] });
  assert.deepEqual(eyed.off, ['part:text']);
  assert.deepEqual([S.cleanWords({ ...eyed, way: 'full' }).off, S.cleanWords(S.withWay(eyed, 'design')).off], [undefined, undefined]);
});
test('words only leaves a scripture, a countdown and a flyer as they are, and one box of words is the theme\'s own', () => {
  const theme = { layers: [{ id: 'v', type: 'text', binding: 'verse', pos: { x: 0, y: 0, w: 1920, h: 900 }, font: { size: 80 } }] };
  const words = { id: 'w', type: 'text', binding: 'verse', pos: { x: 0, y: 0, w: 900, h: 500 }, font: { size: 120 } }, picture = { id: 'p', type: 'image', src: 'a.jpg', pos: { x: 0, y: 0, w: 1920, h: 1080 } };
  const alone = (layers, said) => S.wordsOnly({ look: { layers }, style: {}, ...said }, theme, null, 1920, 1080);
  assert.equal(alone([words], { verse: 'In the beginning', reference: 'Genesis 1:1' }), null);
  assert.equal(alone([words, { id: 't', type: 'text', binding: 'timer' }], { verse: 'Starting soon' }), null);
  assert.equal(alone([picture], { verse: '' }), null);
  const one = alone([picture, words], { verse: 'Welcome home' });
  assert.deepEqual([one.verse, one.look.layers.map(l => [l.id, l.binding, l.font.size, l.pos.w])], ['Welcome home', [['w', 'verse', 80, 1920]]]);
});
test('with Slide\'s own fonts, each text keeps its font in the screen\'s own place, whatever font the screen has (owner, 26 Dec 2026)', () => {
  const t = (id, y, size, font) => ({ id, type: 'text', visible: true, binding: 'custom', customText: `Words of ${id}`, pos: { x: 100, y, w: 1700, h: 200 }, font: { size, ...font } });
  const look = { layers: [t('title', 50, 120, { family: 'Apollo', ps: 'APOLLO-Regular', weight: 400 }), t('body', 400, 90, { family: 'Lora', weight: 500, italic: true, letterSpacing: 9 })] };
  const theme = { layers: [{ id: 'v', type: 'text', binding: 'verse', pos: { x: 160, y: 200, w: 1600, h: 560 }, font: { family: 'Manrope', size: 80, weight: 600 } }] };
  const on = (words) => S.slideOver({ look, style: { body: { font: { family: 'Anton' } } }, verseText: '' }, 'screen', { box: LOW, font: 'Inter', ...words }, theme, null, 1920, 1080).look.layers.map(l => [l.font.family, l.font.ps, l.font.weight, l.pos.y]);
  assert.deepEqual(on({ ownFonts: true, weight: 800 }), [['Apollo', 'APOLLO-Regular', 400, 44], ['Anton', undefined, 500, 44]]);
  assert.deepEqual(on({}), [['Inter', undefined, 700, 44], ['Inter', undefined, 700, 44]], 'without it, the screen\'s font, bold unless it says otherwise');
  assert.deepEqual(on({ weight: 500 }).map(x => x[2]), [500, 500]);
});
test('words only is kept with a screen\'s style, and the slide\'s own background switched on counts over it', () => {
  assert.deepEqual(S.cleanWords({ plain: true }), { plain: true });
  assert.deepEqual(S.cleanWords({ plain: true, slideBack: true }), { slideBack: true });
});

test('a shape added to a slide stays behind its words in a screen layout, and goes along when they go to the middle', () => {
  const words = { id: 'verse', type: 'text', binding: 'verse', align: 'left', color: '#111111', font: { size: 64 }, pos: { x: 150, y: 190, w: 1020, h: 610 } };
  const burst = { id: 'burst', type: 'background', src: 'burst.svg', pos: { x: 1320, y: 0, w: 600, h: 1080 } };
  const shape = { id: 'shape-1', type: 'background', shape: 'rect', color: '#ed1c24', pos: { x: 160, y: 200, w: 1000, h: 200 } };
  const look = { layers: [burst, words] };
  const made = S.wordsOnly({ look, style: { __customLayers: [shape] }, verse: 'Great is thy faithfulness' }, look, { box: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } }, 1920, 1080);
  const ids = made.look.layers.map(l => l.id);
  assert.ok(ids.indexOf('shape-1') >= 0 && ids.indexOf('shape-1') < ids.indexOf('verse'));
  const p = made.look.layers.find(l => l.id === 'shape-1').pos;
  assert.ok(Math.abs(p.x + p.w / 2 - 960) <= 2, `centred: ${p.x + p.w / 2}`);
});

test('a text box as tall as its words is measured by its lines', () => {
  const l = { font: { size: 100, lineHeight: 1.2 }, customText: 'Welcome home\nfamily', pos: { x: 0, y: 0, w: 1000, h: 0 } };
  assert.equal(S.textTall(l), 240);
  assert.equal(S.textTall(Object.assign({}, l, { pos: { x: 0, y: 0, w: 1000, h: 411 } })), 411);
});

test('the output draws a shape this screen shows, also over a background of its own', () => {
  const page = require('node:fs').readFileSync(require('node:path').join(__dirname, 'display.html'), 'utf8');
  assert.match(page, /if \(skipBackground && !\(layer\.shownHere && layer\.pos\)\) return;/);
});

test('a screen or canvas not placed yet is drawn to the scale of the ones that are', () => {
  const S = require('./screens_logic.js');
  const placed = { id: 'a', w: 1920, h: 1080, stage: { x: 0, y: 0, w: 0.4 } }, photo = { id: 'photo', w: 4000, h: 3000, stage: { x: 0, y: 0, w: 1 } };
  const at = (items, id) => S.stagePlaces(items, 1000, 1000, 0).places.find(p => p.id === id);
  const items = [placed, { id: 'canvas', w: 3840, h: 1080 }];
  assert.ok(Math.abs(at(items, 'canvas').w - at(items, 'a').w * 2) < 1e-6);
  assert.ok(Math.abs(at(items, 'canvas').h - at(items, 'a').h) < 1e-6);
  const onPhoto = [photo, { id: 'b', w: 1920, h: 1080 }];
  assert.ok(Math.abs(at(onPhoto, 'b').w - at(onPhoto, 'photo').w * 0.3) < 1e-6);
});

test('words do not spread over a canvas when only one screen is left sharing it', () => {
  const S = require('./screens_logic.js');
  const on = (x) => ({ canvas: { id: 'c', part: { x, y: 0, w: 0.5, h: 1 } } }), half = (id, x) => ({ id, name: id, out: { x, y: 0, w: 0.5, h: 1 } });
  const settings = { screenCanvases: [{ id: 'c', name: 'Front', width: 3840, height: 1080, spans: true, shares: true }], screenSetup: { a: on(0), b: on(0.5) } };
  assert.deepStrictEqual(Object.keys(S.acrossMap(settings, ['a', 'b'])), ['a', 'b']);
  settings.screenSetup.b.panels = [half('p1', 0), half('p2', 0.5)];   // an LED wall in pieces shows its own picture
  assert.deepStrictEqual(S.acrossMap(settings, ['a', 'b']), {});
});

// Three equal pieces side by side, filling a 16:9 feed.
const thirds = { aspect: 16 / 9, panels: [0, 1, 2].map(i => ({ out: { x: i / 3, y: 0, w: 1 / 3, h: 1 }, part: { x: i / 3, y: 0, w: 1 / 3, h: 1 } })) };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not ${b}`);
test('a picture of the wall’s shape runs across its pieces, each showing its part', () => {
  for (const fit of ['cover', 'contain', 'fill']) {
    const cuts = S.wallCuts(fit, 16 / 9, thirds, 1920, 1080);
    assert.equal(cuts.length, 3);
    cuts.forEach((c, i) => { near(c.sx, i / 3); near(c.sw, 1 / 3); near(c.x, i / 3); near(c.w, 1 / 3); near(c.h, 1); });
  }
});
test('a tall picture on a wall: whole in the middle, or cropped to fill it', () => {
  const whole = S.wallCuts('contain', 9 / 16, thirds, 1920, 1080);
  assert.equal(whole.length, 1, 'only the middle piece has any of it');
  near(whole[0].sw, 1); near(whole[0].h, 1); near(whole[0].x + whole[0].w / 2, 0.5);
  const full = S.wallCuts('cover', 9 / 16, thirds, 1920, 1080);
  assert.equal(full.length, 3);
  near(full[0].h, 1); near(full[0].sh, (9 / 16) / (16 / 9));
});
test('repeat shows the whole picture on each piece', () => {
  const cuts = S.wallCuts('repeat', 16 / 9, thirds, 1920, 1080);
  assert.equal(cuts.length, 3);
  cuts.forEach(c => { near(c.sw, 1); near(c.sh, 1); near(c.w, 1 / 3); });
});
test('where sent media plays is kept with the wall, and goes with its pieces', () => {
  const wall = (mediaAcross, panels = [{ id: 'a' }, { id: 'b' }]) => S.cleanSetup({ w: { kind: 'wall', panels, wordsPanel: 'a', mediaAcross } }).w;
  assert.equal(wall(true).mediaAcross, true);
  assert.equal(wall(undefined).mediaAcross, false);
  assert.equal(wall(true, []).mediaAcross, false);
  assert.equal(S.withSetup({ screenSetup: { w: wall(true) } }, 'w', { wordsPanel: 'b' }).w.mediaAcross, true);
});
