// The icons drawn by ui_kit.js: `node --test src/*.test.js`
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const window = {};
const document = { readyState: 'loading', addEventListener() {}, createElement: () => ({}), head: { appendChild() {} } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'ui_kit.js'), 'utf8'), { window, document, navigator: { platform: '' } });
const { icon } = window.KairoUI;

test('an icon is one whole svg at the size asked for', () => {
  for (const name of ['close', 'grip', 'more', 'trash']) {
    assert.match(icon(name, 11), /^<svg width="11" height="11" viewBox="0 0 (16 16|24 24)"[^>]*>(<(path|line|circle|polyline) [^<>]*\/>)+<\/svg>$/, name);
  }
});

test('an icon takes the colour of the text around it', () => {
  for (const name of ['close', 'grip', 'more', 'trash']) assert.match(icon(name, 14), /stroke="currentColor"/, name);
});
