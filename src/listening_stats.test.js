// The lines over the status pill: what they say, and which numbers are marked as slow.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rows } = require('./listening_stats.js');

test('a session running well', () => {
  assert.deepEqual(rows({ listeningSecs: 4020, engine: 'ultra-coreml', speechSecs: 0.18, speechSlowestSecs: 0.25, meaningMs: 420, meaningSlowestMs: 1300, meaningLate: 0, memoryMB: 1536 }, 'USB Audio'), [
    ['Listening for', '1 h 7 min'], ['Input', 'USB Audio'], ['Speech model', 'Parakeet Ultra'],
    ['Speech, each pass', '0.18 s, slowest 0.25 s', false], ['Matching by meaning', '0.42 s, slowest 1.3 s', false], ['Memory', '1.5 GB'],
  ]);
});
test('late meaning answers are marked, and what is not known is left out', () => {
  assert.deepEqual(rows({ listeningSecs: 20, engine: 'other', speechSecs: null, meaningMs: 900, meaningSlowestMs: 900, meaningLate: 3, memoryMB: null }, ''), [
    ['Listening for', 'Just started'], ['Matching by meaning', 'Too slow 3× in 5 min', true],
  ]);
});
test('not listening', () => assert.deepEqual(rows({ listeningSecs: null }, 'x'), [['Listening', 'Off']]));
