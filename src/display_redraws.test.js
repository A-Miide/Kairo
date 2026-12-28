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
  const box = { KairoNumbered: require('./numbered_slide.js'), renderGen: 0, activeLook: {}, FALLBACK_LOOK: {}, frameMode: false, frameLook: null, frameDictates: false, slideLayer: layer, L: { isBible: false, s: {} }, slideCtx: null,
    window: {}, countdownText: '', currentAround: null, shownAt: undefined, DESIGN_W: 1920, DESIGN_H: 1080, currentSlideIsBible: false, outputAnimation: 'fade', outputAnimationSpeed: 1, QUICK_OUT_MS: 90, drawn: 0,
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

test('words sent while a slide is fading out are drawn, not put in a layer nobody can see', () => {
  const timers = [], drawn = [];
  const layer = { style: {}, innerHTML: '', offsetHeight: 0, querySelector: () => ({}), querySelectorAll: () => [] }, L = { isBible: false, s: {} };
  const box = { KairoNumbered: require('./numbered_slide.js'), renderGen: 0, activeLook: {}, FALLBACK_LOOK: {}, frameMode: false, frameLook: null, frameDictates: false, slideLayer: layer, L, slideCtx: null, stage: {}, lastContentLook: null, currentVersion: '', shownVersion: '',
    window: {}, countdownText: '', currentAround: null, shownAt: undefined, DESIGN_W: 1920, DESIGN_H: 1080, currentSlideIsBible: false, outputAnimation: 'fade', outputAnimationSpeed: 1, QUICK_OUT_MS: 90, currentVerseText: 'A', currentVerseRef: '', currentTranslatedText: '', currentStyleByLayerId: {}, currentTimerText: '',
    bound: f => f, picturesShown: () => new Map(), keepPictures() {}, syncTransparent() {}, hasVideoZone: () => false, applyVideoZone() {}, fitVerse() {}, lookCoversScreen: () => false, lookHasPpText: () => false, updateTextContent() {}, setRangeActive() {},
    buildLayerDOM: (look, text) => { drawn.push(text); return { frag: {}, isTransparent: false }; }, mountCanvas() {}, setTimeout: f => timers.push(f) };
  vm.createContext(box);
  vm.runInContext(fn('renderStage') + fn('showVerse'), box);
  const own = { v: { size: 9 } };
  box.showVerse('B', '', false, '', own);   // a slide of another look: the layer fades out
  box.showVerse('C', '', false, '', own);   // the next, before B was drawn
  timers.splice(0).forEach(f => f());
  assert.deepEqual(drawn, ['C']);
  assert.equal(layer.style.opacity, '1');
});

test('in a theme that shows the song as one column, a chorus sung again moves on, though its words are the same', () => {
  const swapped = [];
  const layer = { style: {}, querySelector: () => ({}), querySelectorAll: () => [] }, L = { isBible: false, s: {} };
  const box = { KairoNumbered: require('./numbered_slide.js'), renderGen: 0, activeLook: { textAnimation: 'flow' }, frameLook: null, frameDictates: false, slideLayer: layer, L, window: {}, currentSlideIsBible: false,
    outputAnimation: 'fade', outputAnimationSpeed: 1, currentVerseText: 'Chorus', currentVerseRef: '', currentTranslatedText: '', currentStyleByLayerId: {}, currentTimerText: '', currentVersion: '', shownVersion: '', currentAround: { at: 4 }, shownAt: 2,
    fitVerse() {}, lookHasPpText: () => false, updateTextContent: (t) => swapped.push(t), setTimeout() { throw new Error('faded out first'); } };
  vm.createContext(box);
  vm.runInContext(fn('showVerse'), box);
  box.showVerse('Chorus', '');
  assert.deepEqual(swapped, ['Chorus']);
  box.showVerse('Chorus', '');   // the same slide sent again
  assert.equal(swapped.length, 1);
  box.activeLook = {}; box.currentAround = { at: 5 };
  box.showVerse('Chorus', '');   // any other theme: the same words are not a change
  assert.equal(swapped.length, 1);
});

const KairoLookLayer = require('./look_layer.js');
const T1 = () => ({ id: 't1', layers: [{ id: 'v', type: 'text' }] }), T1_REORDERED = () => ({ layers: [{ type: 'text', id: 'v' }], id: 't1' }), T2 = () => ({ id: 't2', layers: [] });

test('this output\'s theme sent again is not drawn again, whichever way it came', () => {
  const box = { KairoNumbered: require('./numbered_slide.js'), KairoLookLayer, assignedLook: T1(), drawn: 0, newTheme: () => { box.drawn++; } };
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
  const box = { KairoNumbered: require('./numbered_slide.js'), KairoLookLayer, lastContentLook: null, activeLook: null, assigned: T2(), frameDictates: false, drawn: 0, frameBaseLook: () => box.assigned,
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
  const box = { KairoNumbered: require('./numbered_slide.js'), drawn: 0, activeLook: {}, applyLook: () => { box.drawn++; }, eachLayer: f => f(), setTimeout: f => timers.push(f) };
  vm.createContext(box);
  vm.runInContext(page.match(/^ {4}let repaintDue = [\s\S]*?^ {4}const repaintWords = .*$/m)[0].replace('const repaintWords', 'var repaintWords'), box);
  const run = () => timers.splice(0).forEach(f => f());
  box.repaintWords(); box.repaintWords(); run();
  assert.equal(box.drawn, 1);
  box.repaintWords(); run();   // a later change is drawn too
  assert.equal(box.drawn, 2);
});

test('a screen whose connection dropped keeps its video playing and its countdown where it is', () => {
  const calls = [];
  const video = {}, mediaLayer = { up: null, querySelector: () => mediaLayer.up }, timerLayer = { innerHTML: '', childElementCount: 0 };
  const box = { KairoNumbered: require('./numbered_slide.js'), outputLayers: { media: true, timer: true }, mediaLayer, timerLayer, lastLiveMedia: null, timerScenes: null, layoutBlocksTimer: () => false, repaintSceneForMedia() {}, syncTimerOverSlide() {},
    transitionMedia: (src) => { calls.push(['media', src]); mediaLayer.up = src ? video : null; }, applyMediaControl: (...a) => calls.push(a),
    renderTimerLayer: () => { calls.push(['timer']); timerLayer.childElementCount = 1; } };
  vm.createContext(box);
  vm.runInContext(page.match(/^ {4}const sentAgain = .*$/m)[0] + '\nlet lastTimerSlide = null;\n' + fn('handleMessage'), box);
  const media = (timestamp, more) => box.handleMessage({ type: 'media', target: 'viewer', src: '/a.mp4', kind: 'video', loop: true, timestamp, ...more });
  const timer = (timestamp) => box.handleMessage({ type: 'timer-slide', look: {}, timestamp });
  media(1); timer(2);
  calls.length = 0;
  media(1); timer(2);                 // told again on reconnecting
  assert.deepEqual(calls, []);
  media(1, { loop: false });          // Repeat was switched off meanwhile
  assert.deepEqual(calls, [['loop', false]]);
  calls.length = 0;
  media(3); timer(4);                 // the operator sends the same ones again: they start over
  assert.deepEqual(calls, [['media', '/a.mp4'], ['timer']]);
  calls.length = 0;
  video.error = { code: 2 };          // one that broke is started again
  media(3);
  mediaLayer.up = null; timerLayer.childElementCount = 0;
  media(3); timer(4);                 // nothing of them is up here any more
  assert.deepEqual(calls, [['media', '/a.mp4'], ['media', '/a.mp4'], ['timer']]);
});

test('a screen\'s own style and a Monitor\'s design, sent again as the server passes them on, change nothing', () => {
  const calls = [];
  const box = { KairoNumbered: require('./numbered_slide.js'), KairoLookLayer, styleNow: null, areas: [], assignedLook: {}, activeLook: {}, monitorLook: null, window: {}, document: { getElementById: () => null, body: { classList: { toggle() {} } } },
    drawAreas() {}, drawOverlays: () => calls.push('overlays'), eachLayer: f => f(), applyLook: () => calls.push('words'), syncBoardFeed() {}, renderMonitorLook: () => calls.push('monitor') };
  vm.createContext(box);
  vm.runInContext(fn('applyStyle') + '\n' + fn('setMonitorLook'), box);
  box.applyStyle({ words: { size: 90, hide: [] }, overlay: null }, true);
  box.applyStyle({ overlay: null, words: { hide: [], size: 90 } }, true);
  assert.deepEqual(calls.splice(0), ['words']);
  box.applyStyle({ words: { hide: [], size: 90 }, overlay: { color: '#000000' } }, true);   // the shade alone: the words stay as they are
  assert.deepEqual(calls.splice(0), []);
  box.setMonitorLook(T1()); box.setMonitorLook(T1_REORDERED());
  assert.deepEqual(calls.splice(0), ['monitor']);
  box.setMonitorLook(null);
  assert.deepEqual(calls.splice(0), ['monitor']);
});

test('a Monitor fits again only the texts that changed', () => {
  const fitted = [];
  const el = (binding, textContent) => ({ dataset: { binding }, textContent, classList: { toggle() {} } });
  const texts = [el('mon-clock', '10:00'), el('timer', '4:59'), el('verse', 'In the beginning')];
  const box = { KairoNumbered: require('./numbered_slide.js'), monitorLook: { layers: [] }, outputMode: 'confidence', boardPoll: null, monitorTimer: { text: '4:59' }, monitorLookEl: { querySelectorAll: () => texts },
    isMonitorBinding: b => b === 'mon-clock', monitorBindingText: () => '10:00', fitMonitorText: (e) => fitted.push(e.dataset.binding) };
  vm.createContext(box);
  vm.runInContext(fn('refreshMonitorLook'), box);
  box.refreshMonitorLook();
  assert.deepEqual(fitted, []);
  box.monitorTimer.text = '4:58';
  box.refreshMonitorLook();
  assert.deepEqual(fitted, ['timer']);
  assert.equal(texts[1].textContent, '4:58');
});

test('a layer cleared while this screen was away comes down when it connects again', () => {
  const box = { KairoNumbered: require('./numbered_slide.js'), catchingUp: false, lastLiveMedia: { src: 'a.mp4' }, bibleCtx: { s: { lastLiveSlide: {} } }, slideCtx: { s: { lastLiveSlide: {} } }, timerLayer: { childElementCount: 0 }, cleared: [], handleMessage: (m) => box.cleared.push(m.layer) };
  vm.createContext(box);
  vm.runInContext(fn('dropCleared'), box);
  const now = { bible: false, slide: true, media: false, timer: false };
  box.dropCleared(now);                 // connected all along: the clears came by themselves
  assert.deepEqual(box.cleared, []);
  box.catchingUp = true;
  box.dropCleared(now);
  assert.deepEqual(box.cleared, ['bible', 'media']);   // no countdown was up here
  box.dropCleared(now);
  assert.equal(box.cleared.length, 2, 'once for each connection');
});

// The media layer: what is up stays under the next picture or video until that one covers it.
function mediaPage(animation = 'fade') {
  const timers = [], frames = [];
  const layer = () => { const el = { id: 'media-layer', style: {}, kids: [], classes: [], up: true, offsetHeight: 0,
    hasChildNodes: () => el.kids.length > 0, cloneNode: () => Object.assign(layer(), { style: { ...el.style } }), removeAttribute: () => { el.id = ''; }, classList: { add: c => el.classes.push(c) },
    after() {}, remove: () => { el.up = false; } }; return el; };
  const box = { MONITOR: false, CAPTURE: false, outputAnimationSpeed: 1, mediaPaint: null, mediaAnimation: () => animation, decodedPicture: async src => ({ src }), currentMediaVideo: () => null, setTimeout: f => timers.push(f) };
  vm.createContext(box);
  vm.runInContext(`var mediaGen = 0, mediaLayer; ${page.match(/^ {4}let mediaLeaving = [\s\S]*?mediaWaiting = false; .*$/m)[0].replace(/let /g, 'var ')}\n${fn('settleMedia')}\n${fn('nextMediaLayer')}\n${fn('transitionMedia')}`, box);
  box.mediaLayer = layer();
  box.renderMediaStage = (src) => { if (!src) box.settleMedia(); box.mediaLayer.kids = src ? [src] : []; };
  box.firstFrame = () => new Promise(r => frames.push(r));
  const tick = () => new Promise(r => setImmediate(r));
  return { box, tick, frame: async () => { frames.splice(0).forEach(f => f()); await tick(); }, run: () => timers.splice(0).forEach(f => f()) };
}

test('one picture or video takes over from another without the mood showing between them', async () => {
  for (const animation of ['fade', 'slide-up', 'cut']) {
    const { box, tick, frame, run } = mediaPage(animation);
    box.transitionMedia('/a.jpg', 'image'); await tick(); await frame(); run();
    const a = box.mediaLayer;
    assert.deepEqual([a.kids, a.style.opacity], [['/a.jpg'], '1']);
    box.transitionMedia('/b.mp4', 'video'); await tick();
    const b = box.mediaLayer;
    assert.notEqual(a, b);
    assert.deepEqual([a.up, a.style.opacity, b.style.opacity], [true, '1', '0'], animation);   // b has nothing to show yet
    await frame();
    assert.equal(b.style.opacity, '1');
    if (animation !== 'cut') assert.deepEqual([a.up, a.style.opacity], [true, '1']);   // it is covered, not faded away
    run();
    assert.deepEqual([a.up, box.mediaLeaving.length], [false, 0]);
  }
});

test('several sent in a row keep what is up until the last one is ready, and leave nothing behind', async () => {
  const { box, tick, frame, run } = mediaPage();
  box.transitionMedia('/a.jpg', 'image'); await tick(); await frame(); run();
  const a = box.mediaLayer;
  box.transitionMedia('/b.mp4', 'video'); await tick();
  box.transitionMedia('/c.mp4', 'video'); await tick();   // b never had a frame
  assert.deepEqual([a.up, a.style.opacity, box.mediaLayer.kids, box.mediaLeaving.length], [true, '1', ['/c.mp4'], 1]);
  await frame(); run();
  assert.deepEqual([a.up, box.mediaLayer.style.opacity, box.mediaLeaving.length], [false, '1', 0]);
});

test('a clear takes down the one coming in and the one under it', async () => {
  const { box, tick, frame, run } = mediaPage();
  box.transitionMedia('/a.jpg', 'image'); await tick(); await frame(); run();
  const a = box.mediaLayer;
  box.transitionMedia('/b.mp4', 'video'); await tick();
  box.transitionMedia(null);
  assert.equal(a.style.opacity, '0');
  await frame(); run();
  assert.deepEqual([a.up, box.mediaLayer.kids, box.mediaLeaving.length], [false, [], 0]);
});

test('nothing is put in a corner of the screen by itself: a time there is one the church placed', () => {
  assert.doesNotMatch(page, /(?:timer|clock)-badge/);
  assert.match(page, /A\.render\(/);
});
