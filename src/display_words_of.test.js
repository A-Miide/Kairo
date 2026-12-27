'use strict';
// What the output draws as a slide's words (display.html's wordsOf, read out of the page and run on its own).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const page = fs.readFileSync(path.join(__dirname, 'display.html'), 'utf8');
const wordsOf = vm.runInNewContext(`${page.match(/^ {4}const wordsOf = .*$/m)[0]}\nwordsOf`);

test('a slide with no words says nothing, not its number', () => {
  assert.equal(wordsOf({ book: 'Service', chapter: 0, verse: 3, text: '' }), '');
  assert.equal(wordsOf(null), '');
});

test('the words are the text, or a verse sent as words', () => {
  assert.equal(wordsOf({ verse: 16, text: 'For God so loved the world' }), 'For God so loved the world');
  assert.equal(wordsOf({ verse: 'For God so loved the world' }), 'For God so loved the world');
});
