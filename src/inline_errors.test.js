'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { hostFor } = require('./inline_errors.js');

const el = (host, visible = true) => ({ isConnected: true, getClientRects: () => (visible ? [1] : []), closest: () => host });

test('an error goes in the box the control sits in', () => {
  const section = {};
  assert.strictEqual(hostFor(el(section), { querySelectorAll: () => [], querySelector: () => null }), section);
});

test('with the control gone, it goes in the open dialog, else the main panel', () => {
  const dialog = el(null);
  const main = {};
  assert.strictEqual(hostFor(el({}, false), { querySelectorAll: () => [dialog], querySelector: () => main }), dialog);
  assert.strictEqual(hostFor(null, { querySelectorAll: () => [], querySelector: () => main }), main);
});
