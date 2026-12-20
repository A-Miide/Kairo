'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLiveEdit } = require('./live_edit.js');

test('a change to something not on screen goes out at once', () => {
  const le = createLiveEdit(); const sent = [];
  assert.equal(le.edited('theme:a', false, () => sent.push('a')), false);
  assert.deepEqual(sent, ['a']);
  assert.equal(le.has('theme'), false);
});

test('a change to something on screen is held until commit, and the latest push wins', () => {
  const le = createLiveEdit(); const sent = [];
  assert.equal(le.edited('theme:a', true, () => sent.push('one')), true);
  le.edited('theme:a', true, () => sent.push('two'));
  assert.deepEqual(sent, []);
  assert.equal(le.has('theme'), true);
  assert.equal(le.commit('theme'), 1);
  assert.deepEqual(sent, ['two']);
  assert.equal(le.has('theme'), false);
});

test('scopes are separate: one editor’s Save leaves another’s held', () => {
  const le = createLiveEdit(); const sent = [];
  le.edited('theme:a', true, () => sent.push('theme'));
  le.edited('mood:m', true, () => sent.push('mood'));
  assert.equal(le.has('theme'), true);
  assert.equal(le.has('mood'), true);
  assert.equal(le.has('them'), false);   // a scope is a whole word, not a prefix of one
  le.commit('mood');
  assert.deepEqual(sent, ['mood']);
  assert.deepEqual(le.keys(), ['theme:a']);
});

test('discard drops the held push without sending it', () => {
  const le = createLiveEdit(); const sent = [];
  le.edited('slide:x', true, () => sent.push('x'));
  le.discard('slide');
  assert.equal(le.commit(), 0);
  assert.deepEqual(sent, []);
});

test('a held thing that is no longer on screen sends its latest push and is no longer held', () => {
  const le = createLiveEdit(); const sent = [];
  le.edited('slide:x', true, () => sent.push('held'));
  le.edited('slide:x', false, () => sent.push('now'));
  assert.deepEqual(sent, ['now']);
  assert.equal(le.has('slide'), false);
});

test('listeners hear about holding, committing and discarding', () => {
  const le = createLiveEdit(); let n = 0;
  const off = le.onChange(() => n++);
  le.edited('a:1', true, () => {});
  le.commit('a');
  le.edited('a:1', true, () => {});
  le.discard('a');
  assert.equal(n, 4);
  off();
  le.edited('a:1', true, () => {});
  assert.equal(n, 4);
});

test('run marks the senders called inside it as held, and only while it runs', () => {
  const le = createLiveEdit();
  assert.equal(le.holding(), false);
  le.run(() => { assert.equal(le.holding(), true); le.run(() => assert.equal(le.holding(), true)); assert.equal(le.holding(), true); });
  assert.equal(le.holding(), false);
  assert.throws(() => le.run(() => { throw new Error('x'); }));
  assert.equal(le.holding(), false);
});

test('drop forgets held pushes for things no longer on screen, and keeps the rest', () => {
  const le = createLiveEdit(); const sent = [];
  le.edited('slide:a:0', true, () => sent.push('a'));
  le.edited('slide:b:1', true, () => sent.push('b'));
  le.drop('slide', (key) => key === 'slide:b:1');
  assert.deepEqual(le.keys('slide'), ['slide:b:1']);
  le.commit('slide');
  assert.deepEqual(sent, ['b']);
});

test('a push that throws does not stop the others, and listeners still hear of the commit', () => {
  const le = createLiveEdit(); const sent = []; let heard = 0;
  const warn = console.warn; console.warn = () => {};
  le.edited('a:1', true, () => { throw new Error('boom'); });
  le.edited('a:2', true, () => sent.push('two'));
  le.onChange(() => heard++);
  try { assert.equal(le.commit('a'), 2); } finally { console.warn = warn; }
  assert.deepEqual(sent, ['two']);
  assert.equal(heard, 1);
  assert.equal(le.has('a'), false);
});

test('rekey moves a hold to the slide’s new place and sends the push made for it', () => {
  const le = createLiveEdit(); const sent = [];
  le.edited('slide:deck:2', true, () => sent.push('old'));
  assert.equal(le.rekey('slide', 'deck:2', 'deck:0', () => sent.push('new')), true);
  assert.deepEqual(le.keys('slide'), ['slide:deck:0']);
  le.commit('slide');
  assert.deepEqual(sent, ['new']);
});

test('rekey keeps the push when none is given, and does nothing without a hold or to the same key', () => {
  const le = createLiveEdit(); const sent = [];
  le.edited('slide:deck:1', true, () => sent.push('kept'));
  let heard = 0; le.onChange(() => heard++);
  assert.equal(le.rekey('slide', 'deck:5', 'deck:6'), false);
  assert.equal(le.rekey('slide', 'deck:1', 'deck:1'), false);
  assert.equal(heard, 0);
  assert.equal(le.rekey('slide', 'deck:1', 'deck:3'), true);
  assert.equal(heard, 1);
  le.commit('slide');
  assert.deepEqual(sent, ['kept']);
});
