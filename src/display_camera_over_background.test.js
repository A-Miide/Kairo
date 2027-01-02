'use strict';
// A sent camera shows over a mood's or a screen's background, and the background is back when it comes off (display.html).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const page = fs.readFileSync(path.join(__dirname, 'display.html'), 'utf8');
const fn = (name) => page.match(new RegExp(`^ {4}function ${name}\\([\\s\\S]*?\\n {4}\\}$`, 'm'))[0];
const covers = page.match(/^ {4}const cameraCovers = .*$/m)[0].replace('const ', 'var ');

test('the camera lies over the background and an LED wall\'s pieces, under the shade and the words', () => {
  const at = (id) => page.indexOf(`id="${id}"`, page.indexOf('<body>'));
  const order = ['clip-layer', 'panel-layer', 'video-layer', 'screen-shade', 'stage'].map(at);
  assert.ok(order.every(n => n > 0));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test('the pieces fill the page in a copy in the app and at a set resolution, where vw is not the page\'s width', () => {
  assert.match(page, /^ *#panel-layer \{[^}]*width: 100%; height: 100%;/m);
});

test('the camera covers the background when it fills the screen, not in a split', () => {
  const run = (videoOn, zone) => vm.runInNewContext(`${covers}\ncameraCovers()`, { videoOn, document: { getElementById: () => ({ dataset: { zone } }) } });
  assert.equal(run(true, undefined), true);
  assert.equal(run(true, 'whole'), true);
  assert.equal(run(true, 'part'), false);
  assert.equal(run(false, undefined), false);
});

// One drawing of an LED wall's feed: which pictures went into its two pieces, in order.
function drawn({ zone, cameraOpacity = '1', clipReady = true, sent = null }) {
  const calls = [];
  let alpha = 1;
  const g = { clearRect() {}, set globalAlpha(v) { alpha = v; }, drawImage: (m, sx, sy, sw, sh, x) => calls.push([m.name, alpha, x]) };
  const camera = { name: 'camera', tagName: 'VIDEO', srcObject: {}, readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: 3, shown: cameraOpacity };
  const clip = { name: 'clip', tagName: 'VIDEO', readyState: clipReady ? 4 : 0, videoWidth: 1920, videoHeight: 1080, currentTime: 1 };
  const canvas = { width: 100, height: 100, getContext: () => g };
  const layer = { dataset: zone ? { zone } : {}, style: {}, querySelectorAll: () => [camera] };
  const media = sent && { m: { name: 'sent', tagName: 'VIDEO', readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: 2, __wall: 1 }, paint: null, fit: 'cover', ...sent };
  vm.runInNewContext(`${fn('drawWallMedia')}\n${fn('drawPanels')}\ndrawPanels()`, {
    wallMedia: () => (media ? [media] : []),
    window: { innerWidth: 100, innerHeight: 100, KairoMoodColors: {}, KairoScreens: require('./screens_logic.js') }, MONITOR: false, panelKey: 'k', panelDrawn: '', panelFrame: 0,
    panelPlan: { aspect: 16 / 9, panels: [{ out: { x: 0, y: 0, w: 0.4, h: 1 }, part: { x: 0, y: 0, w: 0.5, h: 1 } }, { out: { x: 0.6, y: 0, w: 0.4, h: 1 }, part: { x: 0.5, y: 0, w: 0.5, h: 1 } }] },
    clipSlots: { background: { key: 'c', opacity: '1', el: clip } }, requestAnimationFrame: () => 1,
    getComputedStyle: (e) => ({ opacity: e.shown }), document: { getElementById: (id) => (id === 'panel-layer' ? canvas : layer) },
  });
  return calls;
}

test('on an LED wall in pieces the camera goes over the background in the same pieces', () => {
  assert.deepEqual(drawn({}), [['clip', 1, 0], ['clip', 1, 60], ['camera', 1, 0], ['camera', 1, 60]]);
});

test('a camera fading out lets the background through', () => {
  assert.deepEqual(drawn({ cameraOpacity: '0.5' }).map(c => c.slice(0, 2)), [['clip', 1], ['clip', 1], ['camera', 0.5], ['camera', 0.5]]);
  assert.deepEqual(drawn({ cameraOpacity: '0' }).map(c => c[0]), ['clip', 'clip']);
});

test('a camera shows on the wall while the background is still loading', () => {
  assert.deepEqual(drawn({ clipReady: false }).map(c => c[0]), ['camera', 'camera']);
});

test('a camera in a split is not drawn into the pieces', () => {
  assert.deepEqual(drawn({ zone: 'part' }).map(c => c[0]), ['clip', 'clip']);
});

test('a sent video on the whole wall goes over the background and the camera, in every piece', () => {
  assert.deepEqual(drawn({ sent: { seen: 1 } }).slice(-2), [['sent', 1, 0], ['sent', 1, 60]]);
  assert.deepEqual(drawn({ sent: { seen: 0.4 } }).map(c => c[0]), ['clip', 'clip', 'camera', 'camera', 'sent', 'sent'], 'fading in, what is under it still shows');
});

test('the stream leaves the background out where its camera is', () => {
  const run = (zone, on) => {
    const cut = [], classes = {};
    vm.runInNewContext(`${fn('updateStreamHole')}\nupdateStreamHole(zone, on)`, { zone, on, cutHole: (el, z) => cut.push([el, !!z]),
      document: { body: { classList: { toggle: (c, v) => { classes[c] = v; } } }, getElementById: (id) => id } });
    return { below: classes['camera-below'], cut };
  };
  assert.equal(run(null, true).below, true);
  assert.equal(run(null, false).below, false);
  const split = run({ x: 60, y: 120, w: 640, h: 840 }, true);
  assert.equal(split.below, false);
  assert.deepEqual(split.cut, [['clip-layer', true], ['panel-layer', true], ['screen-shade', true], ['stage', true]]);
});

// The words drawn again as a layout goes up or comes down: [how often, whether they were then in its card].
function redrawnBy(frame, { videoOn, wasCard = false }) {
  const seen = [];
  const el = () => ({ style: { visibility: '' } });
  const context = {
    outputMode: 'theme', outputKeying: 'none', requestedFrame: null, lastFrame: undefined, frameLook: null, frameMode: wasCard, frameDictates: false,
    videoOn, styleNow: null, activeLook: { id: 'own' }, lastContentLook: null, assignedLook: { id: 'own' }, LAYERS: [{ el: el() }],
    screenLayerEl: { innerHTML: '', appendChild() {} }, KairoLookLayer: { same: () => false }, frameHasText: () => false,
    frameBaseLook: () => null, eachLayer: (f) => f(), resetContentBox() {}, applyVideoZone() {}, layoutContentBox() {}, syncTimerOverSlide() {},
    layoutBlocksTimer: () => false, clearTimerLayerForLayout() {}, buildLayerDOM: () => ({ frag: {} }), renderStage() {},
  };
  context.applyLook = () => seen.push(context.frameMode);
  vm.createContext(context);
  vm.runInContext(fn('setFrame'), context);
  context.setFrame(frame);
  return seen;
}

test('a verse over a full-screen camera gets its theme\'s background back in a split, and loses it again after', () => {
  const split = { layers: [{ type: 'videozone' }, { type: 'contentzone' }] };
  assert.deepEqual(redrawnBy(split, { videoOn: true }), [true]);
  assert.deepEqual(redrawnBy(null, { videoOn: true, wasCard: true }), [false]);
  assert.deepEqual(redrawnBy(split, { videoOn: false }), []);
});
