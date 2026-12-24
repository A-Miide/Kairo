// The helper finds the control a request means, and never presses one that takes something away without asking.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('./helper_controls_logic.js');
const { wants, find, optionFor, risky, secret } = L;
// What was read, without the words it was read from.
const read = (t) => { const { said, ...rest } = wants(t); assert.equal(said, t); return rest; };

const C = [
  { name: 'Auto-send', page: 'Bible', group: 'On screen', kind: 'switch' }, { name: 'Show confidence', page: 'Bible', group: 'On screen', kind: 'switch' },
  { name: 'Slides and songs', page: 'Outputs', group: 'External Display', kind: 'switch' }, { name: 'Slides and songs', page: 'Outputs', group: 'Monitor', kind: 'switch' },
  { name: 'Media volume', page: 'Audio', group: 'Sound output', kind: 'number' },
  { name: 'Frame rate', page: 'Streaming', group: 'Picture', kind: 'list', options: [{ value: '30', text: '30 fps' }, { value: '60', text: '60 fps' }] },
  { name: 'Church licence number', page: 'Songs', group: 'Songs and licensing', kind: 'text' },
  { name: 'Check for updates', page: 'About', group: '', kind: 'button' }, { name: 'Remove key', page: 'Bible', group: 'Your Bibles', kind: 'button' },
];
const pick = (text) => { const h = find(C, wants(text)); return h && { name: h.control.name, group: h.control.group, sure: h.sure }; };

test('a request is read as on, off, a value or a press', () => {
  assert.deepEqual(read('turn off auto-send'), { does: 'off', about: 'auto-send' });
  assert.deepEqual(read('Turn auto-send on.'), { does: 'on', about: 'auto-send' });
  assert.deepEqual(read('please set the frame rate to 60'), { does: 'set', about: 'the frame rate', value: '60' });
  assert.equal(wants('disable show confidence').does, 'off');
  assert.equal(wants('press check for updates').does, 'press');
});

test('the control it names is found, by its group when two share a name', () => {
  assert.deepEqual(pick('turn off auto send'), { name: 'Auto-send', group: 'On screen', sure: true });
  assert.deepEqual(pick('turn on slides and songs on the monitor'), { name: 'Slides and songs', group: 'Monitor', sure: true });
  assert.equal(pick('turn off slides and songs').sure, false);
  assert.equal(pick('set the media volume to 40').name, 'Media volume');
  assert.equal(pick('set the frame rate to 60').sure, true);
  assert.equal(pick('check for updates').name, 'Check for updates');
  assert.equal(pick('order a pizza'), null);
  const two = [{ name: 'Theme Studio', kind: 'button', near: true }, { name: 'Change Theme Studio', page: 'Shortcuts', kind: 'button' }];
  assert.deepEqual([find(two, wants('open theme studio')).control.name, find(two, wants('open theme studio')).sure], ['Theme Studio', true]);
});

test('a value is matched to a choice in the list', () => {
  assert.equal(optionFor(C[5].options, '60').value, '60');
  assert.equal(optionFor(C[5].options, 'sideways'), null);
});

test('what takes something away is asked about, and secrets are never typed for someone', () => {
  assert.ok(risky(C[8]) && !risky(C[7]));
  for (const name of ['Delete playlist', 'Reset access', 'Go live', 'Start streaming', 'Disconnect']) assert.ok(risky({ name, kind: 'button' }), name);
  assert.ok(secret({ name: 'Stream key', kind: 'text' }) && secret({ name: 'Anything', kind: 'text', secret: true }) && !secret(C[6]));
});

test('a button that takes something off is only for a request that says so', () => {
  const list = [{ name: 'Clear slide', kind: 'button' }, { name: 'Clear Bible', kind: 'button' }, { name: 'Take off timer', kind: 'button' }, { name: 'Start stream', kind: 'button' }];
  for (const t of ['show the slide', 'the bible layer', 'show the timer on the screens', 'stop the stream']) assert.equal(L.find(list, { ...L.wants(t), does: 'any' }), null, t);
  assert.equal(L.find(list, L.wants('clear the slide')).control.name, 'Clear slide');
  assert.equal(L.find(list, L.wants('take off the timer')).control.name, 'Take off timer');
  assert.equal(L.find(list, L.wants('start the stream')).control.name, 'Start stream');
});
