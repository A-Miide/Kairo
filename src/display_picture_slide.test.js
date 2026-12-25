'use strict';
// A picture slide stays up when the look under it changes (display.html's applyLook, read out of the page and run on its own).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const page = fs.readFileSync(path.join(__dirname, 'display.html'), 'utf8');
const src = page.match(/^ {4}function applyLook\(look, animate = true\) \{[\s\S]*?\n {4}\}$/m)[0];

function run(currentImageSlide) {
  const calls = [];
  const box = { KairoNumbered: require('./numbered_slide.js'), currentImageSlide, activeLook: null, currentVerseText: 'words', currentVerseRef: '', currentTranslatedText: '', currentStyleByLayerId: {}, currentTimerText: '',
    renderImageStage: (...a) => calls.push(['picture', ...a]), renderStage: (text) => calls.push(['words', text]) };
  vm.runInNewContext(`${src}\napplyLook({ id: 'new' });`, box);
  return { calls, look: box.activeLook.id };
}

test('a new theme, background or video leaves a picture slide showing its picture', () => {
  assert.deepEqual(run({ src: '/flyer.png', fit: 'contain' }), { calls: [['picture', '/flyer.png', false, 'contain']], look: 'new' });
});

test('a slide with words is drawn again in the new look', () => {
  assert.deepEqual(run(null), { calls: [['words', 'words']], look: 'new' });
});
