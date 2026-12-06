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
  assert.deepStrictEqual(S.cleanCanvas({ name: 'Wide' }, 0), { id: 'canvas-1', name: 'Wide', width: 5760, height: 1080, followsMain: true, spans: true, media: null, overlap: 0 });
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
