'use strict';
// Help's "Show me" buttons: a tour belongs to the Help topic whose whole title it names.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const window = {};
const document = { readyState: 'complete', querySelector: () => null, addEventListener() {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'kairo_tours.js'), 'utf8'), { window, document, setInterval() {}, addEventListener() {} });
const { topicKey, topics } = window.KairoTours;

test('a topic title is matched whole, in any case and spacing', () => {
  assert.equal(topicKey('Multi-language'), 'multi-language');
  assert.equal(topicKey('  Theme Studio &\n looks '), 'theme studio & looks');
  assert.equal(topicKey(null), '');
});

test('every tour finds its Help topic by that topic\'s whole title', () => {
  const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const titles = [...page.matchAll(/<summary>([^<]*)<\/summary>/g)].map((m) => topicKey(m[1].replace(/&amp;/g, '&')));
  for (const help of topics()) assert.ok(titles.includes(help), `no Help topic titled "${help}"`);
});
