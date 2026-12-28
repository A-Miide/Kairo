'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');

// Which texts of a slide stay editable in an exported file.
const src = fs.readFileSync(`${__dirname}/service_quick_edit.js`, 'utf8');
const ctx = vm.createContext({});
vm.runInContext(`${src.slice(src.indexOf('const MAIN_WORDS_MIN_PX'), src.indexOf('async function buildExportFile'))};globalThis.mainWords = mainWords;`, ctx);
const text = (words, size, a = 1) => ({ kind: 'text', layerId: words, text: words, font: { size }, fill: { kind: 'solid', color: { hex: 'FFFFFF', a } } });
const kept = (...items) => Array.from(ctx.mainWords(items), (it) => it.text);

test('a sentence stays editable below the size of a headline', () => {
  assert.deepEqual(kept(text('Receives', 210), text('Point 1 of 3', 24), text('A sentence set a little smaller', 58)), ['Receives', 'A sentence set a little smaller']);
});

test('labels, footers and faint numerals go into the picture', () => {
  assert.deepEqual(kept(text('Grace', 88), text('A footer with several words', 22), text('01', 300, 0.07)), ['Grace']);
});

test('a slide with only small words keeps its biggest text; a picture slide has none', () => {
  assert.deepEqual(kept(text('John 3:16', 28), text('A long verse shrunk to fit its box', 32)), ['A long verse shrunk to fit its box']);
  assert.deepEqual(kept({ kind: 'image' }), []);
});
