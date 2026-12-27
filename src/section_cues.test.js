// Tests for src/section_cues.js: which slide a called section means in the open song.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { key, sectionFor, target } = require('./section_cues.js');

// Slides for a block order, two slides per block unless `per` says.
const deck = (blocks, per = 2) => blocks.flatMap(b => Array.from({ length: per }, () => ({ blockIndex: b })));

test('key splits a base name from its number', () => {
  assert.deepEqual(key('Verse One'), { base: 'verse', n: 1 });
  assert.deepEqual(key('Verse 2'), { base: 'verse', n: 2 });
  assert.deepEqual(key('Pre-Chorus'), { base: 'prechorus', n: null });
  assert.deepEqual(key('Chorus x2'), { base: 'chorus', n: null });
  assert.deepEqual(key('Chorus 2 x2'), { base: 'chorus', n: 2 });
  assert.deepEqual(key('Turn'), { base: 'turnaround', n: null });
  assert.deepEqual(key('pre'), { base: 'prechorus', n: null });
  assert.deepEqual(key('End'), { base: 'ending', n: null });
  assert.deepEqual(key('Chorus'), { base: 'chorus', n: null });
  assert.deepEqual(key('Ten'), { base: 'ten', n: null });
  assert.deepEqual(key('Go To'), { base: 'goto', n: null });
  assert.deepEqual(key(null), { base: '', n: null });
});

test('sectionFor finds the called name, with its number when it has one', () => {
  const labels = ['Intro', 'Verse 1', 'Chorus', 'Verse 2', 'Chorus', 'Bridge'];
  assert.equal(sectionFor('Bridge', labels), 5);
  assert.equal(sectionFor('Verse 2', labels), 3);
  assert.equal(sectionFor('verse two', labels), 3);
  assert.equal(sectionFor('Verse 1', labels), 1);
});

test('a number that is not there falls back to the same name with any number', () => {
  const labels = ['Verse 1', 'Chorus', 'Verse 2'];
  assert.equal(sectionFor('Verse 3', labels), 0);
  assert.equal(sectionFor('Chorus 2', labels), 1);
});

test('a name with no number takes the first one after the section on screen, else the first', () => {
  const labels = ['Chorus', 'Verse', 'Chorus', 'Bridge', 'Chorus'];
  assert.equal(sectionFor('Chorus', labels), 0);
  assert.equal(sectionFor('Chorus', labels, 0), 2);
  assert.equal(sectionFor('Chorus', labels, 2), 4);
  assert.equal(sectionFor('Chorus', labels, 4), 0);
});

test('church wording alternatives are tried only when the name is missing', () => {
  assert.equal(sectionFor('Chorus', ['Verse', 'Refrain']), 1);
  assert.equal(sectionFor('Refrain', ['Verse', 'Chorus']), 1);
  assert.equal(sectionFor('Pre-Chorus', ['Verse', 'Channel', 'Chorus']), 1);
  assert.equal(sectionFor('Turnaround', ['Verse', 'Instrumental', 'Interlude']), 2);
  assert.equal(sectionFor('Outro', ['Verse', 'Tag', 'Ending']), 2);
  assert.equal(sectionFor('Post-Chorus', ['Verse', 'Tag']), 1);
  assert.equal(sectionFor('Solo', ['Verse', 'Instrumental']), 1);
  assert.equal(sectionFor('Vamp', ['Verse', 'Tag']), 1);
  // The name itself wins over any alternative.
  assert.equal(sectionFor('Chorus', ['Refrain', 'Chorus']), 1);
});

test('a missing name with no alternative is -1', () => {
  assert.equal(sectionFor('Bridge', ['Verse', 'Chorus']), -1);
  assert.equal(sectionFor('', ['Verse']), -1);
  assert.equal(sectionFor('Verse', []), -1);
  assert.equal(sectionFor('Verse', ['', null, undefined]), -1);
});

test('target gives the first slide of the called section', () => {
  const slides = deck([0, 1, 2, 3]);
  const labels = ['Verse 1', 'Chorus', 'Verse 2', 'Bridge'];
  assert.deepEqual(target('Chorus', slides, labels, -1), { index: 2, section: 'Chorus' });
  assert.deepEqual(target('Bridge', slides, labels, 0), { index: 6, section: 'Bridge' });
  assert.deepEqual(target('Verse 2', slides, labels, 3), { index: 4, section: 'Verse 2' });
});

test('a block played twice is two sections, and a repeated call means the next one', () => {
  // Verse, Chorus, Verse 2, Chorus again: blocks 0 1 2 1.
  const slides = deck([0, 1, 2, 1]);
  const labels = ['Verse 1', 'Chorus', 'Verse 2'];
  assert.equal(target('Chorus', slides, labels, -1).index, 2);
  assert.equal(target('Chorus', slides, labels, 2).index, 6);
  assert.equal(target('Chorus', slides, labels, 3).index, 6);
  assert.equal(target('Chorus', slides, labels, 6).index, 2);
});

test('an empty call is the section after the one on screen, or the first', () => {
  const slides = deck([0, 1, 2]);
  const labels = ['Verse 1', 'Chorus', 'Bridge'];
  assert.deepEqual(target('', slides, labels, -1), { index: 0, section: 'Verse 1' });
  assert.deepEqual(target(null, slides, labels, 0), { index: 2, section: 'Chorus' });
  assert.deepEqual(target(undefined, slides, labels, 3), { index: 4, section: 'Bridge' });
  assert.deepEqual(target('  ', slides, labels, 1), { index: 2, section: 'Chorus' });
  assert.deepEqual(target('', slides, labels, 5), { why: 'no next section' });
  assert.deepEqual(target('', [], labels, -1), { why: 'no next section' });
});

test('why a call found nothing', () => {
  const slides = deck([0, 1]);
  assert.deepEqual(target('Bridge', slides, ['Verse', 'Chorus'], -1), { why: 'no Bridge' });
  assert.deepEqual(target('Bridge', [], [], -1), { why: 'no Bridge' });
});

test('the section name falls back to the call when the label is empty', () => {
  const slides = deck([0, 1]);
  assert.deepEqual(target('Tag', slides, ['Verse', 'Tag'], -1), { index: 2, section: 'Tag' });
  // An alternative reports the song's own label.
  assert.deepEqual(target('Chorus', slides, ['Verse', 'Refrain'], -1), { index: 2, section: 'Refrain' });
  assert.deepEqual(target('', slides, ['Verse', ''], 0), { index: 2, section: 'Next section' });
});

test('live outside the song counts as none on screen', () => {
  const slides = deck([0, 1]);
  const labels = ['Verse', 'Chorus'];
  assert.equal(target('', slides, labels, 99).index, 0);
  assert.equal(target('', slides, labels, -1).index, 0);
});

test('a section of one slide, and slides of uneven length', () => {
  const slides = [{ blockIndex: 0 }, { blockIndex: 1 }, { blockIndex: 1 }, { blockIndex: 1 }, { blockIndex: 2 }];
  const labels = ['Intro', 'Chorus', 'Outro'];
  assert.equal(target('', slides, labels, 3).index, 4);
  assert.equal(target('', slides, labels, 0).index, 1);
  assert.equal(target('Outro', slides, labels, 2).index, 4);
});

// A track app's MIDI cue (`exact`): service_follower.js onSectionCall and midi.rs BAND.
const exact = (call, labels, live, per = 1) => target(call, deck(labels.map((_, i) => i), per), labels, live, { exact: true });

test('a MIDI cue reads labels however they were typed', () => {
  assert.equal(exact('Chorus', ['Verse 1', 'CHORUS'], 0).index, 1);
  assert.equal(exact('Chorus', ['Verse 1', 'Chorus 2'], 0).index, 1);
  assert.equal(exact('Chorus', ['Verse 1', 'Refrain'], 0).index, 1);
  assert.equal(exact('Pre-Chorus', ['Verse 1', 'pre chorus'], 0).index, 1);
  assert.equal(exact('Verse 2', ['VERSE 1', 'Verse Two:'], 0).index, 1);
  assert.equal(exact('Ending', ['Chorus', 'Outro'], 0).index, 1);
});

test('a repeated section: the next one after where the song is, else the first', () => {
  const song = ['Verse 1', 'Chorus', 'Verse 2', 'Chorus 2', 'Bridge'];
  assert.equal(exact('Chorus', song, -1).index, 1);
  assert.equal(exact('Chorus', song, 1).index, 3);
  assert.equal(exact('Chorus', song, 4).index, 1);
  assert.equal(exact('Verse 1', song, 4).index, 0);
});

test('a MIDI cue for a section the song does not have goes nowhere', () => {
  const song = ['Verse 1', 'Chorus', 'Verse 2'];
  assert.deepEqual(exact('Bridge', song, 0), { why: 'no Bridge' });
  assert.deepEqual(exact('Verse 3', song, 0), { why: 'no Verse 3' });
  assert.deepEqual(exact('Pre-Chorus', song, 0), { why: 'no Pre-Chorus' });
  // A spoken call keeps its old leniency.
  assert.equal(target('Verse 3', deck([0, 1, 2], 1), song, 0).index, 2);
});

test('verses with no numbers are counted in the order they first play', () => {
  // Blocks: a verse, a chorus, a second verse; played verse, chorus, verse 2, chorus, verse.
  const slides = deck([0, 1, 2, 1, 0], 2);
  const labels = ['Verse', 'Chorus', 'Verse'];
  const at = (call, live = -1) => target(call, slides, labels, live, { exact: true });
  assert.equal(at('Verse 1').index, 0);
  assert.equal(at('Verse 2').index, 4);
  assert.equal(at('Verse 1', 4).index, 8);
  assert.deepEqual(at('Verse 3'), { why: 'no Verse 3' });
});

test('a part is read however a song sheet writes it, and a line of words is not one', () => {
  const { partName } = require('./section_cues.js');
  const said = { 'Chorus x2': 'Chorus x2', '(REFRAIN):': 'Refrain', 'Solo ×2': 'Solo x2', '[pre chorus - 2x]': 'Pre-Chorus x2', 'Verse two': 'Verse Two', 'Chorus 2 (3 times)': 'Chorus 2 x3', 'Bridge, twice': 'Bridge x2', 'Repeat Chorus': 'Chorus' };
  for (const [line, name] of Object.entries(said)) assert.equal(partName(line), name, line);
  for (const line of ['Refrain from anger', 'Solo we stand', 'Verse by verse', 'Tag along', 'Chorus: one', '', null]) assert.equal(partName(line), '', String(line));
});
