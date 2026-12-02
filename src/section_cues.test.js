// Tests for src/section_cues.js: which slide a section call puts up in a song.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { key, sectionFor, target } = require('./section_cues.js');

test('section names compare by name and number', () => {
  assert.deepEqual(key('Verse One'), { base: 'verse', n: 1 });
  assert.deepEqual(key('Pre-Chorus'), { base: 'prechorus', n: null });
  assert.deepEqual(key('Chorus x2'), { base: 'chorus', n: null });
  assert.deepEqual(key('Turn'), { base: 'turnaround', n: null });
});

test('a call finds the same name and number, else the next of that name, else a church\'s other name for it', () => {
  const labels = ['Verse 1', 'Chorus', 'Verse 2', 'Chorus', 'Bridge'];
  assert.equal(sectionFor('Verse 2', labels), 2);
  assert.equal(sectionFor('Chorus', labels, -1), 1);
  assert.equal(sectionFor('Chorus', labels, 2), 3, 'the chorus after the slide on screen');
  assert.equal(sectionFor('Chorus', labels, 4), 1, 'past the last one: the first');
  assert.equal(sectionFor('Verse 3', labels, 2), 0, 'no third verse: the next verse, from the top');
  assert.equal(sectionFor('Refrain', labels), 1, 'Refrain is the Chorus here');
  assert.equal(sectionFor('Pre-Chorus', ['Verse', 'Channel', 'Chorus']), 1);
  assert.equal(sectionFor('Tag', labels), -1);
});

test('a call puts up the section\'s first slide; an unnamed one the next section', () => {
  // Verse 1 (2 slides), Chorus (2), Verse 2 (1), Chorus again (2).
  const slides = [0, 0, 1, 1, 2, 1, 1].map(blockIndex => ({ blockIndex }));
  const labels = ['Verse 1', 'Chorus', 'Verse 2'];
  assert.deepEqual(target('Chorus', slides, labels, 1), { index: 2, section: 'Chorus' });
  assert.deepEqual(target('Chorus', slides, labels, 4), { index: 5, section: 'Chorus' }, 'the chorus after Verse 2');
  assert.deepEqual(target('Verse 2', slides, labels, -1), { index: 4, section: 'Verse 2' });
  assert.deepEqual(target(null, slides, labels, 3), { index: 4, section: 'Verse 2' });
  assert.deepEqual(target(null, slides, labels, 6), { why: 'no next section' });
  assert.deepEqual(target('Bridge', slides, labels, 0), { why: 'no Bridge' });
});
