'use strict';
// app_outputs.js ocChipState: which of a screen's content switches can do anything there. Settings and Screens → Room both ask it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, 'app_outputs.js'), 'utf8');
const KEYS = ['bible', 'slide', 'timer', 'media', 'overlay', 'message', 'video'];
// The switches that are dimmed on an output, with everything switched on.
function dimmed(o, { director = true, words = {} } = {}) {
  const ctx = vm.createContext({ isDirectorOn: () => director, outputSupportsVideo: () => o.type === 'display', outputTypeLabel: (t) => t, DIRECTOR_ONLY_NOTE: 'director', VIDEO_NATIVE_NOTE: 'native' });
  vm.runInContext(src.slice(src.indexOf('function ocChipState('), src.indexOf('// Sets one kind of content on or off')), ctx);
  const on = Object.fromEntries(KEYS.map(k => [k, true]));
  const all = KEYS.map(key => [key, ctx.ocChipState({ key }, o, { [o.id]: on }, words)]).filter(([, st]) => st.disabled);
  all.forEach(([key, st]) => assert.ok(st.why, `${key} says why`));
  return Object.fromEntries(all.map(([key, st]) => [key, st.why]));
}
const tv = { id: 'tv', type: 'display' };

test('a display takes everything in Director mode, and no camera outside it', () => {
  assert.deepEqual(dimmed(tv), {});
  assert.deepEqual(dimmed(tv, { director: false }), { video: 'director' });
});
test('a Monitor shows words only: no media, overlays or camera', () => {
  assert.deepEqual(Object.keys(dimmed({ ...tv, monitor: true })), ['media', 'overlay', 'video']);
});
test('a display set to words only shows no media or overlays', () => {
  assert.deepEqual(Object.keys(dimmed(tv, { words: { tv: true } })), ['media', 'overlay']);
});
test('NDI takes no camera, and is not told that Director mode would help', () => {
  assert.deepEqual(dimmed({ id: 'n', type: 'ndi' }, { director: false }), { video: 'native' });
});
