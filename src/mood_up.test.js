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
  const saved = [], window = { addEventListener() {}, KairoUI: anything() };
  const ctx = vm.createContext({ window, settings, document: anything(), localStorage: { getItem: () => null, setItem() {} }, console, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0,
    fetch: async () => ({ ok: true }), AbortSignal, MutationObserver: anything(), ResizeObserver: anything(), SERVER: '', kairoLogFailure: () => () => {}, paintPreviewEmpty() {}, saveSettingsPatch: (p) => saved.push(p) });
  FILES.forEach(f => vm.runInContext(fs.readFileSync(path.join(__dirname, f), 'utf8'), ctx, { filename: f }));
  const S = window.KairoScreens;
  return { show: window.KairoShow, settings, saved, words: () => S.outputStyle(settings, 'tv').words };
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
