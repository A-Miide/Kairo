const test = require('node:test');
const assert = require('node:assert/strict');
const { caughtUp } = require('./video_copies.js');

test('a looping preview comes back where the screen is', () => {
  assert.equal(caughtUp(2, 5, 1, 10, true), 7);
  assert.equal(caughtUp(8, 5, 1, 10, true), 3);
  assert.equal(caughtUp(0, 3, 2, 10, true), 6);
});
test('one that does not loop stops at its end, and an unknown length stays put', () => {
  assert.equal(caughtUp(8, 50, 1, 10, false), 10);
  assert.equal(caughtUp(4, 5, 1, NaN, true), 4);
});
