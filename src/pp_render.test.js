// Tests for src/pp_render.js: ProPresenter's Title Case.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

globalThis.window = globalThis.window || {};
require('./pp_render.js');
const { titleCase } = window.KairoPP;
const tc = (t) => titleCase(t, { start: true });

test('text typed in capitals reads like text typed in lower case', () => {
  assert.equal(tc('WHAT A FELLOWSHIP,WHAT A JOY DIVINE.'), 'What a Fellowship,What a Joy Divine.');
  assert.equal(tc('WHAT a Fellowship, What a Joy Divine,'), 'What a Fellowship, What a Joy Divine,');
});

test('small words stay small, except at the start or after a sentence ends', () => {
  assert.equal(tc('leaning on the everlasting arms'), 'Leaning on the Everlasting Arms');
  assert.equal(tc('safe and secure. a peace divine'), 'Safe and Secure. A Peace Divine');
});

test('an imported background a few pixels off its slide fills it, and nothing else is moved (owner, 26 Dec 2026)', () => {
  const { fillPos } = window.KairoPP, box = (t) => ({ paragraphs: [{ runs: [{ t }] }] }), at = { x: -5.9, y: 0, w: 1920, h: 1080 };
  const on = (more, pos = at, rotate = '') => fillPos({ fill: { enable: true }, text: box(''), ...more }, pos, rotate);
  assert.deepEqual(on({}), { x: -2, y: -2, w: 1924, h: 1084 });
  const small = { x: 60, y: 0, w: 1800, h: 1080 };
  assert.deepEqual([on({ text: box('Good news') }), on({ fill: { enable: false } }), on({}, small), on({}, at, 'rotate(5deg)')], [at, at, small, at]);
});
