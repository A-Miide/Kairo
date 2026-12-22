// Tests for the per-file Repeat choice in service_media_library.js (kept by file, default on).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function load(stored) {
  const store = stored ? { 'kairo-media-loops': stored } : {};
  const src = fs.readFileSync(require.resolve('./service_media_library.js'), 'utf8');
  const code = src.slice(src.indexOf("const MEDIA_LOOPS_KEY"), src.indexOf('// The Fit Mode menu of a file.'));
  const patches = [];
  const sandbox = { localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    saveSettingsPatch: (p) => patches.push(p), fetchServerSettings: () => new Promise(() => {}), kairoLogFailure: () => () => {} };
  vm.createContext(sandbox);
  vm.runInContext(code + '\nthis.api = { mediaLoops, setMediaLoops };', sandbox);
  return { ...sandbox.api, store, patches };
}

test('a video repeats until Repeat is turned off for that file', () => {
  const { mediaLoops, setMediaLoops, store, patches } = load();
  assert.equal(mediaLoops('/a.mp4'), true);
  setMediaLoops('/a.mp4', false);
  assert.equal(mediaLoops('/a.mp4'), false);
  assert.equal(mediaLoops('/b.mp4'), true);
  assert.equal(store['kairo-media-loops'], '["/a.mp4"]');
  assert.equal(JSON.stringify(patches.at(-1)), JSON.stringify({ mediaLoopOff: ['/a.mp4'] }));   // saved in Kairo's settings too, so a restart keeps it
  setMediaLoops('/a.mp4', true);
  assert.equal(store['kairo-media-loops'], '[]');
});

test('the choice is read back from what was kept, and a damaged value falls back to repeating', () => {
  assert.equal(load('["/a.mp4"]').mediaLoops('/a.mp4'), false);
  assert.equal(load('not json').mediaLoops('/a.mp4'), true);
});

test('a file\'s Fit Mode is saved in Kairo\'s settings, and Contain (the default) is not kept', () => {
  const store = {}, patches = [];
  const src = fs.readFileSync(require.resolve('./service_media_library.js'), 'utf8');
  const code = src.slice(src.indexOf('const MEDIA_FITS_KEY'), src.indexOf('const MEDIA_LOOPS_KEY'));
  const sandbox = { localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } }, saveSettingsPatch: (p) => patches.push(p) };
  vm.createContext(sandbox);
  vm.runInContext(code + '\nthis.api = { mediaFitPrefs, setMediaFit };', sandbox);
  sandbox.api.setMediaFit('/a.png', 'cover');
  assert.equal(JSON.stringify(patches.at(-1)), JSON.stringify({ mediaFits: { '/a.png': 'cover' } }));
  sandbox.api.setMediaFit('/a.png', 'contain');
  assert.equal(JSON.stringify(patches.at(-1)), JSON.stringify({ mediaFits: {} }));
});
