// The transcript keeps the latest words in view, except for someone who scrolled up to read.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { follow } = require('./transcript_follow.js');
const log = () => ({ scrollTop: 800, scrollHeight: 1000, clientHeight: 200 });

test('scrolling up stops it, and new words leave it stopped', () => {
  const l = log(), f = follow(l);
  l.scrollTop = 500; f.scrolled(); l.scrollHeight = 1100;
  assert.equal(f.grew(), false);
});
test('back at the end, it goes on', () => {
  const l = log(), f = follow(l);
  l.scrollTop = 500; f.scrolled(); l.scrollTop = 790; f.scrolled(); l.scrollHeight = 1100;
  assert.equal(f.grew(), true);
});
test('words that arrive while someone scrolls back down don’t leave them behind', () => {
  const l = log(), f = follow(l);
  l.scrollTop = 500; f.scrolled(); l.scrollTop = 800; l.scrollHeight = 1120; f.grew();
  assert.equal(f.scrolled(), true);
});
test('a line that grows by itself, or a smaller panel, is not someone scrolling away', () => {
  const l = log(), f = follow(l);
  l.scrollHeight = 1200; assert.equal(f.grew(), true);
  l.clientHeight = 90; assert.equal(f.grew(), true);
  l.scrollHeight = 700; f.grew(); l.scrollTop = 610; assert.equal(f.scrolled(), true);
});
test('a log that was cleared follows again', () => {
  const l = log(), f = follow(l);
  l.scrollTop = 300; f.scrolled(); l.scrollHeight = 150; l.scrollTop = 0;
  assert.equal(f.grew(), true);
});
