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

const KairoLookLayer = require('./look_layer.js');
const T1 = () => ({ id: 't1', layers: [{ id: 'v', type: 'text' }] }), T1_REORDERED = () => ({ layers: [{ type: 'text', id: 'v' }], id: 't1' }), T2 = () => ({ id: 't2', layers: [] });

test('this output\'s theme sent again is not drawn again, whichever way it came', () => {
  const box = { KairoLookLayer, assignedLook: T1(), drawn: 0, newTheme: () => { box.drawn++; } };
  vm.createContext(box);
  vm.runInContext(fn('assignLook'), box);
  const up = box.assignedLook;
  box.assignLook(T1());
  box.assignLook(T1_REORDERED());   // the server's copy
  assert.equal(box.drawn, 0);
  assert.equal(box.assignedLook, up);   // the slides already drawn in it still match it
  box.assignLook(T2());
  assert.equal(box.drawn, 1);
});

test('another screen\'s theme never shows on a screen with a theme of its own', () => {
  assert.match(page, /if \(!\(readJson\('kairo-output-themes', null\) \|\| \{\}\)\[OUTPUT_KEY\]\) assignLook\(JSON\.parse\(e\.newValue\)\);/);
});

test('the next slide of a deck in its own design changes only its words', () => {
  const box = { KairoLookLayer, lastContentLook: null, activeLook: null, assigned: T2(), frameDictates: false, drawn: 0, frameBaseLook: () => box.assigned,
    applyLook: (look) => { box.activeLook = look; box.drawn++; } };
  vm.createContext(box);
  vm.runInContext(fn('applyContentLook'), box);
  box.applyContentLook(T1());
  box.applyContentLook(T1());
  box.applyContentLook(T1_REORDERED());
  assert.equal(box.drawn, 1);
  box.applyContentLook(null);           // a slide with no design of its own: the output's theme
  box.applyContentLook(T1());
  assert.equal(box.drawn, 3);
});

test('several reasons to draw the words again in one change draw them once', () => {
  const timers = [];
  const box = { drawn: 0, activeLook: {}, applyLook: () => { box.drawn++; }, eachLayer: f => f(), setTimeout: f => timers.push(f) };
  vm.createContext(box);
  vm.runInContext(page.match(/^ {4}let repaintDue = [\s\S]*?^ {4}const repaintWords = .*$/m)[0].replace('const repaintWords', 'var repaintWords'), box);
  const run = () => timers.splice(0).forEach(f => f());
  box.repaintWords(); box.repaintWords(); run();
  assert.equal(box.drawn, 1);
  box.repaintWords(); run();   // a later change is drawn too
  assert.equal(box.drawn, 2);
});
