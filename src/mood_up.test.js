'use strict';
// show_studio.js in a page-like sandbox: whether a mood still counts as up. The screens put words in the place made for its
// background, so once that is gone the mood has to be too.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILES = ['mood_colors.js', 'screens_logic.js', 'service_table_logic.js', 'mood_logic.js', 'clip_grid_logic.js', 'undo_steps.js', 'show_studio.js'];
const box = { x: 0.05, y: 0.04, w: 0.9, h: 0.26 };
const clip = { kind: 'file', src: '/api/media/folders/kairo/file/Blades.mp4' };

// Any element or browser object: everything on it can be read, called and set.
const anything = () => new Proxy(function () {}, { get: (t, k) => (k in t ? t[k] : k === Symbol.toPrimitive ? () => '' : k === Symbol.iterator ? function* () {} : (t[k] = anything())), apply: () => anything(), construct: () => anything() });

function page(more) {
  const settings = {
    clipGrid: { columns: [{ id: 'm', name: 'Mood 1', cells: { background: { kind: 'file', path: clip.src } }, screens: {}, canvases: {} }] },
    screenStyles: { tv: { words: { box, way: 'screen', plain: true } } }, moodLast: 'm', serviceMoods: false, ...more,
  };
  const saved = [], window = { addEventListener() {}, KairoUI: anything(), KairoLiveEdit: anything() };
  const ctx = vm.createContext({ window, settings, document: anything(), localStorage: { getItem: () => null, setItem() {} }, console, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0,
    fetch: async () => ({ ok: true }), AbortSignal, MutationObserver: anything(), ResizeObserver: anything(), SERVER: '', kairoLogFailure: () => () => {}, paintPreviewEmpty() {}, applyOutputStyles() {}, saveSettingsPatch: (p) => saved.push(p) });
  FILES.forEach(f => vm.runInContext(fs.readFileSync(path.join(__dirname, f), 'utf8'), ctx, { filename: f }));
  const S = window.KairoScreens;
  return { live: window.KairoLiveEdit, parts: (list) => { ctx.segmentList = list; }, show: window.KairoShow, settings, saved, words: (id = 'tv') => (S.outputStyle(settings, id) || {}).words || {}, screens: () => S.fromSettings(settings, [], null).filter(x => x.kind !== 'stage').map(x => x.id) };
}
const up = { moodUp: { id: 'm', before: { screens: { tv: null }, canvases: {} } } };

test('Kairo opened again with a mood left up: it is off, and words are where the theme has them', () => {
  const p = page(up);
  assert.ok(p.words().box, 'as it was left');
  p.show.lentBack();
  assert.equal(p.settings.moodUp, null);
  assert.equal(p.saved.at(-1).moodUp, null, 'and it is saved');
  assert.equal(p.words().box, undefined);
  assert.equal(p.show.moodCtx().running('m'), false);
});

test('Clear All takes the mood down with its background', () => {
  const p = page(up);
  p.show.clipsNow({ '*': { background: clip } });
  p.show.lentBack();
  assert.equal(p.show.moodCtx().running('m'), true, 'its background is up, so it is');
  p.show.clipsCleared();
  assert.equal(p.settings.moodUp, null);
  assert.equal(p.words().box, undefined);
});

test('only the window opened again: the mood on the screens is still up, whichever is heard first', () => {
  const p = page(up);
  p.show.lentBack();
  p.show.clipsNow({ '*': { background: clip } });
  assert.equal(p.show.moodCtx().running('m'), true);
  assert.ok(p.words().box);
});

test('a mood turned on by hand and off again: the order of service goes on with its own', () => {
  const p = page({ serviceMoods: true });
  const own = p.settings.clipGrid.columns[0], ctx = () => p.show.moodCtx();
  ctx().fire(own);
  assert.equal(p.settings.serviceMoods, false, 'the parts wait while it is up');
  ctx().takeDown();
  assert.equal(p.settings.moodUp, null);
  assert.equal(p.settings.serviceMoods, true);
  // Turned off everywhere (in words), they stay off.
  ctx().fire(own);
  p.show.setMoods(false);
  assert.equal(p.settings.serviceMoods, false);
  // Off to begin with, they are still off after it.
  ctx().fire(own); ctx().takeDown();
  assert.equal(p.settings.serviceMoods, false);
  // Clear All takes it down too, and the next part has its mood.
  p.settings.serviceMoods = true; ctx().fire(own); p.show.clipsCleared();
  assert.equal(p.settings.serviceMoods, true);
});

test('a screen with a background of its own keeps the mood\'s while it is up: a part starts without one, or the window opens again', () => {
  const teal = { kind: 'file', src: '/api/media/folders/kairo/file/Teal.mp4', name: 'Teal' }, shown = (p) => ((p.settings.screenSetup || {}).tv || {}).media || null;
  const before = { screens: { tv: teal }, canvases: {} };
  const own = { screenSetup: { tv: { media: null } }, screenStyles: { tv: { media: teal } }, extraDisplays: [{ id: 'tv', name: 'TV' }] };
  const again = page({ ...own, moodUp: { id: 'm', before, paused: true } });
  again.show.lentBack();
  assert.equal(again.settings.serviceMoods, true);
  again.show.clipsNow({ '*': { background: clip } });
  assert.equal(shown(again), null, 'the mood is still up, so its background is');
  assert.equal(again.settings.serviceMoods, false);
  const p = page({ ...own, moodUp: { id: 'm', before } });
  p.show.clipsNow({ '*': { background: clip } });
  p.parts([{ id: 'a', status: 'live' }]); p.show.segmentsChanged();
  p.parts([{ id: 'b', status: 'live' }]); p.show.segmentsChanged();
  assert.equal(shown(p), null);
  p.show.moodCtx().takeDown();
  assert.equal(shown(p).src, teal.src);
});

test('a screen that joins a canvas while a mood has it left as it was plays the canvas\'s picture', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, 'show_studio.js'), 'utf8');
  const body = src.slice(src.indexOf('function playTogether('), src.indexOf('// New canvas: its name,'));
  const run = (held, ids) => { let sent = 0; new Function('clipHeld', 'postClips', `${body}; playTogether(${JSON.stringify(ids)})`)(held, () => { sent++; }); return [Object.keys(held), sent]; };
  assert.deepEqual(run({ b: {}, c: {} }, ['a', 'b']), [['c'], 1]);
  assert.deepEqual(run({ a: {}, b: {} }, ['a', 'b']), [['a', 'b'], 0], 'all left as they were: they still match');
  assert.deepEqual(run({}, ['a', 'b']), [[], 0]);
});

test('a screen left out of the mood that is up has its words where the theme has them; the others keep the place made for its background', () => {
  const column = (screens) => ({ id: 'm', name: 'Mood 1', every: { layers: {} }, cells: { background: { kind: 'file', path: clip.src } }, screens, canvases: {} });
  const room = (screens, more) => page({ clipGrid: { columns: [column(screens)] }, ndiOutputs: [{ id: 'hall', name: 'Hall' }, { id: 'ndi-a', name: 'Wall' }], screenStyles: { 'hall': { words: { box } }, 'ndi-a': { words: { box } } }, ...more });
  const placed = (p) => ['hall', 'ndi-a'].map(id => !!p.words(id).box);
  const all = room({});
  assert.deepEqual([...all.screens()].sort(), ['hall', 'ndi-a']);
  all.show.moodCtx().fire(all.settings.clipGrid.columns[0]);
  assert.deepEqual(placed(all), [true, true]);
  const one = room({ 'hall': { leave: true } });
  one.show.moodCtx().fire(one.settings.clipGrid.columns[0]);
  assert.deepEqual(placed(one), [false, true]);
  // Put up by a Kairo that did not note it: put right as the window hears what is playing.
  const old = room({ 'hall': { leave: true } }, up);
  assert.deepEqual(placed(old), [true, true]);
  old.show.clipsNow({ '*': { background: clip }, 'hall': { background: null } });
  assert.deepEqual(placed(old), [false, true]);
});

// Two moods: 'm' is the operator's own, 'p' is the Prayer part's.
const service = (more) => {
  const fold = '/api/media/folders/kairo/file/Fold.mp4', col = (id, src, cells = { background: { kind: 'file', path: src } }) => ({ id, name: id, every: { layers: {} }, cells, screens: {}, canvases: {} });
  const p = page({ serviceMoods: true, clipGrid: { columns: [col('m', clip.src), col('p', fold), col('c', '', {})] }, extraDisplays: [{ id: 'tv', name: 'TV' }], ...more });
  const mood = (id) => p.settings.clipGrid.columns.find(c => c.id === id);
  return { ...p, mood, fire: (id, server) => p.show.moodCtx().fire(mood(id), server), off: () => p.show.moodCtx().takeDown(), up: () => (p.settings.moodUp || {}).id || null };
};

test('an own mood on and off in a part without one: the mood that was up is back', () => {
  const p = service();
  p.parts([{ id: 'a', status: 'done', column: 'p' }, { id: 'b', status: 'live' }]);
  p.fire('p'); p.fire('m');
  assert.deepEqual([p.up(), p.settings.serviceMoods], ['m', false]);
  p.off();
  assert.deepEqual([p.up(), p.settings.serviceMoods], ['p', true]);
});

test('an own mood off in a part whose mood has colours only: that part\'s mood is up, over the background there was', () => {
  const p = service();
  p.parts([{ id: 'a', status: 'done', column: 'p' }, { id: 'b', status: 'live', column: 'c' }]);
  p.fire('p'); p.fire('m'); p.off();
  assert.equal(p.up(), 'c');
  assert.ok(!p.settings.moodUp.bare.includes('tv'));
});

test('a part\'s mood called over an own one: the order of service goes on with its moods', () => {
  const p = service();
  p.parts([{ id: 'a', status: 'live', column: 'p' }]);
  p.fire('m'); p.fire('p');
  assert.deepEqual([p.up(), p.settings.serviceMoods], ['p', true]);
});

test('the switch for the service\'s moods says what the server does, whichever mood is up', () => {
  const p = service();
  p.parts([{ id: 'a', status: 'live', column: 'p' }]); p.fire('p');
  p.parts([{ id: 'a', status: 'live', column: null }]);   // the part was given no mood while its own is up
  assert.equal(p.show.moodCtx().serviceMoods(), true);
});

test('a mood is not up for a picture it gave to a screen that has been removed', () => {
  const pic = { kind: 'file', src: '/x.mp4' }, column = { id: 'm', name: 'M', every: { layers: {} }, cells: { background: { kind: 'file', path: clip.src } }, screens: { gone: { layers: {}, media: pic } }, canvases: {} };
  const p = page({ clipGrid: { columns: [column] }, screenSetup: { gone: { media: pic } }, moodUp: { id: 'm', before: { screens: {}, canvases: {} } } });
  p.show.lentBack();
  assert.equal(p.settings.moodUp, null);
});

test('a screen removed from the room leaves its canvas, the moods and its settings', () => {
  const part = (x) => ({ canvas: { id: 'w', part: { x, y: 0, w: 0.5, h: 1 } } });
  const column = { id: 'm', name: 'M', every: { layers: {} }, cells: { background: { kind: 'file', path: clip.src } }, screens: { b: { layers: {}, media: { kind: 'file', src: '/x.mp4' } } }, canvases: { w: { leave: true } } };
  const p = page({ clipGrid: { columns: [column] }, ndiOutputs: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], screenSetup: { a: part(0), b: part(0.5) }, screenStyles: {}, screenCanvases: [{ id: 'w', name: 'Wall', width: 3840, height: 1080, spans: true, shares: true }] });
  p.show.screenRemoved('b');
  const mood = p.settings.clipGrid.columns[0];
  assert.equal(p.settings.screenSetup.b, undefined);
  assert.equal(mood.screens.b, undefined);
  assert.equal(mood.screens.a.leave, true, 'the canvas was left out of this mood, so the screen still on it is');
});

test('a canvas left out of the mood that is up has its own picture back once that is saved', () => {
  const part = (x) => ({ canvas: { id: 'w', part: { x, y: 0, w: 0.5, h: 1 } } }), own = { kind: 'file', src: '/api/media/folders/kairo/file/Fold.mp4' };
  const column = { id: 'm', name: 'M', every: { layers: {} }, cells: { background: { kind: 'file', path: clip.src } }, screens: {}, canvases: {} };
  const p = page({ clipGrid: { columns: [column] }, ndiOutputs: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], screenSetup: { a: part(0), b: part(0.5) }, screenStyles: {}, screenCanvases: [{ id: 'w', name: 'Wall', width: 3840, height: 1080, spans: true, shares: false, media: own }] });
  let send = null;
  p.live.edited = (key, seen, commit) => { send = commit; };
  const ctx = p.show.moodCtx(), picture = () => (p.settings.screenCanvases[0].media || {}).src;
  ctx.fire(ctx.mood('m'));
  assert.equal(picture(), undefined, 'the mood has its picture on it');
  ctx.edit('m', { screens: { a: { layers: {}, leave: true }, b: { layers: {}, leave: true } } });
  send();
  assert.equal(picture(), own.src);
});
