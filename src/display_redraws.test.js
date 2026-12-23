'use strict';
// What is on a screen is drawn again only when it changed, and a redraw never hides it (display.html, read out of the page and
// run on its own).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const page = fs.readFileSync(path.join(__dirname, 'display.html'), 'utf8');
const fn = (name) => (page.match(new RegExp(`^ {4}function ${name}\\(.*\\}$`, 'm')) || page.match(new RegExp(`^ {4}function ${name}\\([\\s\\S]*?\\n {4}\\}$`, 'm')))[0];

test('a redraw that cuts a fade short leaves the words in view', () => {
  const timers = [];
  const layer = { style: {}, innerHTML: '', offsetHeight: 0 };
  const box = { renderGen: 0, activeLook: {}, FALLBACK_LOOK: {}, frameMode: false, frameLook: null, frameDictates: false, slideLayer: layer, L: { isBible: false, s: {} }, slideCtx: null,
    window: {}, countdownText: '', DESIGN_W: 1920, DESIGN_H: 1080, currentSlideIsBible: false, outputAnimation: 'fade', outputAnimationSpeed: 1, QUICK_OUT_MS: 90, drawn: 0,
    bound: f => f, picturesShown: () => new Map(), keepPictures() {}, syncTransparent() {}, hasVideoZone: () => false, applyVideoZone() {}, fitVerse() {}, lookCoversScreen: () => false,
    buildLayerDOM: () => ({ frag: {}, isTransparent: false }), mountCanvas: () => { box.drawn++; }, setTimeout: f => timers.push(f) };
  vm.createContext(box);
  vm.runInContext(fn('renderStage'), box);
  box.renderStage('Line 1', '', true);
  assert.equal(layer.style.opacity, '0');   // fading out what was there
  box.renderStage('Line 1', '', false);     // the mood's background changed meanwhile
  timers.forEach(f => f());
  assert.equal(layer.style.opacity, '1');
  assert.equal(box.drawn, 1);
});
