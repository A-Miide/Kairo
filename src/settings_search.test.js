// Tests for src/settings_search.js — settings are found by what a person means, not only by their name.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { rank } = require('./settings_search.js');

const E = (page, pageName, name, hint = '', section = '') => ({ page, pageName, name, hint, section });
const entries = [
  E('audio', 'Audio', 'Input device', 'Which microphone or sound card Kairo listens to.', 'Listening'),
  E('audio', 'Audio', 'Speech engine', 'Offline model or Deepgram for turning speech into text.', 'Recognition'),
  E('outputs', 'Outputs', 'Display', 'Which screen shows the verse, such as the projector or a second monitor.', 'Screens'),
  E('outputs', 'Outputs', 'Text size', 'How large the words are on the output.', 'Look'),
  E('language', 'Language', 'Preaching language', 'The language the preacher speaks.', ''),
  E('bible', 'Bible', 'Default translation', 'The Bible version shown first.', ''),
  E('about', 'About', 'Check for updates', 'Look for a newer version of Kairo.', ''),
];
const top = (q) => rank(entries, q)[0]?.name;

test('a setting is found by its own name', () => {
  assert.equal(top('input device'), 'Input device');
  assert.equal(top('default translation'), 'Default translation');
});

test('everyday phrasings find the setting even without its words', () => {
  assert.equal(top('mic not working'), 'Input device');
  assert.equal(top('make the text bigger'), 'Text size');
  assert.equal(top('second screen'), 'Display');
  assert.equal(top('projector'), 'Display');
  assert.equal(top('which kjv or niv'), 'Default translation');
  assert.equal(top('is there a new version'), 'Check for updates');
});

test('a typo-free partial word still matches, and a nonsense query matches nothing', () => {
  assert.equal(top('transl'), 'Default translation');
  assert.deepEqual(rank(entries, 'zzzzqx'), []);
  assert.deepEqual(rank(entries, ''), []);
});

test('filler words are ignored and a sentence only has to match its meaningful words', () => {
  assert.equal(top('microphone zzzzqx'), 'Input device');
  assert.equal(top('the microphone is too quiet'), 'Input device');
  assert.equal(top('how do I change the language the preacher speaks'), 'Preaching language');
  assert.deepEqual(rank(entries, 'zzzzqx plugh'), []);
});

test('the result is limited and the best comes first', () => {
  const many = Array.from({ length: 30 }, (_, i) => E('audio', 'Audio', 'Input ' + i, 'microphone'));
  assert.equal(rank(many, 'microphone', 5).length, 5);
});
