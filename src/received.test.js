// Tests for src/received.js: what a received file can come in as, and Kairo's guess for text.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DETECTED, looksLikeLyrics } = require('./received.js');
const sermon = require('./sermon_slides.js');

test('each kind offers only what it can become, the guess first', () => {
  assert.deepEqual(DETECTED.lyrics.as, ['song', 'slides']);
  assert.deepEqual(DETECTED.text.as, ['slides', 'song']);
  assert.deepEqual(DETECTED.image.as, ['media', 'slides']);
  assert.deepEqual(DETECTED.video.as, ['media']);
  assert.deepEqual(DETECTED.audio.as, ['audio']);
  assert.deepEqual(DETECTED.powerpoint.as, ['slides']);
  assert.deepEqual(DETECTED.theme.as, ['theme']);
});

test('lyrics read as a song; an outline or prose does not', () => {
  const stanzas = 'Amazing grace how sweet the sound\nThat saved a wretch like me\nI once was lost but now am found\nWas blind but now I see\n\n'
    + 'Twas grace that taught my heart to fear\nAnd grace my fears relieved\nHow precious did that grace appear\nThe hour I first believed';
  assert.equal(looksLikeLyrics(stanzas, sermon), true);
  assert.equal(looksLikeLyrics('Chorus\nHere I am to worship\nHere I am to bow down\nHere I am to say', sermon), true);
  const outline = 'Walking in Faith\n\n1. Faith begins with hearing (Romans 10:17)\nFaith comes by hearing\n\n2. Faith acts (James 2:17)\nIt shows in what we do';
  assert.equal(looksLikeLyrics(outline, sermon), false);
  const prose = 'Registration for the youth retreat closes on Friday evening at the main office, so please sign up soon.\n\n'
    + 'Remember the potluck after the second service and bring a dish to share with everyone there.\n\nThanks\n\nSee you';
  assert.equal(looksLikeLyrics(prose, sermon), false);
  assert.equal(looksLikeLyrics('too\nshort', sermon), false);
});
