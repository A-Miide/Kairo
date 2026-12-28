// Tests for src/pp_render.js: ProPresenter's Title Case and line spacing.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

globalThis.window = globalThis.window || {};
require('./pp_render.js');
const { titleCase, lineHeight } = window.KairoPP;
const tc = (t) => titleCase(t, { start: true });

test('text typed in capitals reads like text typed in lower case', () => {
  assert.equal(tc('WHAT A FELLOWSHIP,WHAT A JOY DIVINE.'), 'What a Fellowship,What a Joy Divine.');
  assert.equal(tc('WHAT a Fellowship, What a Joy Divine,'), 'What a Fellowship, What a Joy Divine,');
});

test('small words stay small, except at the start or after a sentence ends', () => {
  assert.equal(tc('leaning on the everlasting arms'), 'Leaning on the Everlasting Arms');
  assert.equal(tc('a bird out of the snare'), 'A Bird out of the Snare');
  assert.equal(tc('safe and secure. a peace divine'), 'Safe and Secure. A Peace Divine');
});

test('an imported background a few pixels off its slide fills it, and nothing else is moved (owner, 26 Dec 2026)', () => {
  const { fillPos } = window.KairoPP, box = (t) => ({ paragraphs: [{ runs: [{ t }] }] }), at = { x: -5.9, y: 0, w: 1920, h: 1080 };
  const on = (more, pos = at, rotate = '') => fillPos({ fill: { enable: true }, text: box(''), ...more }, pos, rotate);
  assert.deepEqual(on({}), { x: -2, y: -2, w: 1924, h: 1084 });
  const small = { x: 60, y: 0, w: 1800, h: 1080 };
  assert.deepEqual([on({ text: box('Good news') }), on({ fill: { enable: false } }), on({}, small), on({}, at, 'rotate(5deg)')], [at, at, small, at]);
});

// Gaps between lines in slide pictures ProPresenter exported (27 Dec 2026).
test('lines sit as far apart as ProPresenter puts them', () => {
  const near = (got, want) => assert.ok(Math.abs(got - want) <= 1, `${got} for ${want}`);
  near(lineHeight({ lineMin: 1 }, {}, 1.219 * 120, 120, 1), 146);    // Montserrat 120, plain
  near(lineHeight({ lineMult: 0.8 }, {}, 1.219 * 108, 108, 1), 106); // Montserrat 108 at 0.8
  near(lineHeight({}, { lineMult: 1 }, 1.2 * 85, 85, 1), 102);       // Trajan 85: its own line gap counts
  near(lineHeight({}, {}, 1.2 * 85, 85, 0.5), 51.0 * 2);             // the natural height is already in pixels
});

test('an exact line height tighter than the words is read as a minimum', () => {
  assert.equal(lineHeight({ lineExact: 18 }, {}, 60, 50, 1), 60);
  assert.equal(lineHeight({ lineExact: 48 }, {}, 60, 50, 2), 96);
});
