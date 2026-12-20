'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load() {
  const node = () => ({ style: {}, append() {}, appendChild() {}, setAttribute() {}, addEventListener() {} });
  const window = { KairoUI: { el: node, toggle: node }, KairoLighting: { config: () => ({ control: 'desk', scenes: [] }), status: () => ({}) } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'lights_control.js'), 'utf8'), { window, document: { createElement: node, head: node() } });
  return window.KairoLightsControl;
}

test('a new look takes the next free number on the desk', () => {
  const { nextNumber } = load();
  assert.equal(nextNumber([]), '1');
  assert.equal(nextNumber([{ desk: { number: '3.5' } }, { desk: { number: '2' } }, { desk: null }, {}]), '4');
});

test('only numbers a desk can take are kept', () => {
  const { cleanDesk } = load();
  const num = (kind, number) => (cleanDesk({ kind, number, channel: 1 }) || {}).number;
  assert.equal(num('cue', ' 12.5 '), '12.5');
  ['', '1.', 'a', '1.2.3'].forEach(n => assert.equal(num('cue', n), undefined, n));
  assert.equal(num('note', '127'), '127');
  assert.equal(num('note', '128'), undefined);
  assert.equal(num('program', '1.5'), undefined);
  assert.equal(cleanDesk({ kind: 'note', number: '1', channel: 99 }).channel, 16);
});
