'use strict';
// show_studio.js in a page-like sandbox: whether a mood still counts as up. The screens put words in the place made for its
// background, so once that is gone the mood has to be too.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILES = ['mood_colors.js', 'screens_logic.js', 'mood_logic.js', 'clip_grid_logic.js', 'undo_steps.js', 'show_studio.js'];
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
  return { parts: (list) => { ctx.segmentList = list; }, show: window.KairoShow, settings, saved, words: () => S.outputStyle(settings, 'tv').words };
}
const up = { moodUp: { id: 'm', before: { screens: { tv: null }, canvases: {} } } };

test('Kairo opened again with a mood left up: it is off, and words are where the theme has them', () => {
  const p = page(up);
  assert.ok(p.words().box, 'as it was left');
  p.show.lentBack();
  assert.equal(p.settings.moodUp, null);
  assert.equal(p.saved.at(-1).moodUp, null, 'and it is saved');
  assert.equal(p.words().box, undefined);
  assert.equal(p.show.moodState().up, null);
});

test('Clear All takes the mood down with its background', () => {
  const p = page(up);
  p.show.clipsNow({ '*': { background: clip } });
  p.show.lentBack();
  assert.equal(p.show.moodState().up, 'Mood 1', 'its background is up, so it is');
  p.show.clipsCleared();
  assert.equal(p.settings.moodUp, null);
  assert.equal(p.words().box, undefined);
});

test('only the window opened again: the mood on the screens is still up, whichever is heard first', () => {
  const p = page(up);
  p.show.lentBack();
  p.show.clipsNow({ '*': { background: clip } });
  assert.equal(p.show.moodState().up, 'Mood 1');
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
  // Turned off everywhere (the card), they stay off.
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
