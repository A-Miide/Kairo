// The Monitor: which screens the preview's dropdown lists, which one is the big preview, and the empty state.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('./monitor_logic.js');

const outputs = [
  { id: 'ext', type: 'display', name: 'External Display' },
  { id: 'stage', type: 'display', name: 'Stage', monitor: true },
  { id: 'd2', type: 'display', name: 'Side wall' },
  { id: 'ndi1', type: 'ndi', name: 'NDI 1' },
  { id: 'obs', type: 'obs', name: 'OBS' },
];
const env = (on) => ({ primaryId: 'ext', isOn: o => on.includes(o.id) });

test('Main first, the main screen not listed twice, OBS left out, Monitors last', () => {
  const t = M.tiles(outputs, env(['ext', 'stage', 'd2']));
  assert.deepEqual(t.map(x => x.name), ['Main', 'Side wall', 'NDI 1', 'Stage']);
  assert.equal(t[0].key, 'main');
  assert.equal(t[3].stage, true);
});

test('the dropdown lists every screen, an off one marked Off', () => {
  const t = M.tiles(outputs, env(['d2']));
  assert.deepEqual(M.options(t).map(o => o.label), ['Main', 'Side wall', 'NDI 1 · Off', 'Stage · Off']);
  assert.deepEqual(M.options(t).map(o => o.value), ['main', 'd2', 'ndi1', 'stage']);
});

test('the big preview is the picked screen, on or off, else Main', () => {
  const t = M.tiles(outputs, env(['d2']));
  assert.equal(M.bigScreen(t, 'd2').name, 'Side wall');
  assert.equal(M.bigScreen(t, 'ndi1').key, 'ndi1', 'an off screen can be looked at before it is turned on');
  assert.equal(M.bigScreen(t, 'gone').key, 'main');
  assert.equal(M.bigScreen(t, undefined).key, 'main');
});

test('nothing on screen only when no layer and no overlay is up; never on a Monitor', () => {
  assert.equal(M.nothingOnScreen({ media: false, slide: false, timer: false, bible: false }, 0), true);
  assert.equal(M.nothingOnScreen({}, 0), true);
  assert.equal(M.nothingOnScreen({ timer: true }, 0), false);
  assert.equal(M.nothingOnScreen({}, 2), false);
  assert.equal(M.nothingOnScreen({}, 0, { stage: true }), false);
  assert.equal(M.nothingOnScreen({}, 0, {}, true), false);   // a background is playing
  assert.equal(M.nothingOnScreen({}, 0, {}, false), true);
});

test('the preview names what is up but switched off for the screen shown', () => {
  assert.deepEqual(M.offHere({ media: true, slide: true }, { media: false }, []), ['Media']);
  assert.deepEqual(M.offHere({ bible: true, timer: true }, { bible: false, timer: false }, []), ['Scripture', 'Timer']);
  // Switched off but nothing there: nothing to say.
  assert.deepEqual(M.offHere({ slide: true }, { media: false, bible: false }, []), []);
  // Images or words hidden in Style this screen, while a slide is up.
  assert.deepEqual(M.offHere({ slide: true }, {}, ['pictures', 'reference']), ['Images']);
  assert.deepEqual(M.offHere({ slide: true }, {}, ['words', 'pictures']), ['Words', 'Images']);
  assert.deepEqual(M.offHere({ bible: true }, {}, ['pictures']), []);
  // The whole slide layer off says that once, not its parts too.
  assert.deepEqual(M.offHere({ slide: true }, { slide: false }, ['pictures']), ['Slides and songs']);
  // Monitors show their own design.
  assert.deepEqual(M.offHere({ media: true }, { media: false }, [], { stage: true }), []);
  assert.deepEqual(M.offHere(null, null, null), []);
});
