// Tests for src/video_director_logic.js — Video director mode's decisions.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('./video_director_logic.js');

const el = (tagName, extra = {}) => ({ tagName, closest: (sel) => (sel.split(', ').includes(tagName.toLowerCase()) || (extra.role === 'button' && sel.includes('[role="button"]')) ? {} : null), ...extra });

test('Space is Send after a click, and a control reached with Tab keeps it', () => {
  for (const e of [el('BUTTON'), el('DIV', { role: 'button' }), el('INPUT', { type: 'checkbox' })]) {
    assert.equal(L.keepsSpace(e, true), false);
    assert.equal(L.keepsSpace(e, false), true);
  }
  assert.equal(L.keepsSpace(el('BODY'), false), false);
  assert.equal(L.keepsSpace(null, false), false);
});

test('typing always keeps Space', () => {
  for (const e of [el('INPUT', { type: 'text' }), el('INPUT'), el('INPUT', { type: 'number' }), el('TEXTAREA'), el('DIV', { isContentEditable: true })]) assert.equal(L.keepsSpace(e, true), true);
  assert.equal(L.isTyping(el('INPUT', { type: 'range' })), false);
});

const undo = (o) => L.undoLive({ cleared: false, usable: () => true, hasOther: () => false, ...o });

test('Undo of the first camera keeps it on the Output', () => {
  assert.deepEqual(undo({ now: { a: 'cam1' }, before: { a: null } }), { live: { a: 'cam1' }, kept: ['a'] });
});

test('Undo of a camera change goes back to the camera before', () => {
  assert.deepEqual(undo({ now: { a: 'cam2' }, before: { a: 'cam1' } }), { live: { a: 'cam1' }, kept: [] });
});

test('Undo goes back to no camera when it had been cleared, or other content is on the Output', () => {
  assert.deepEqual(undo({ now: { a: 'cam1' }, before: { a: null }, cleared: true }).live, { a: null });
  assert.deepEqual(undo({ now: { a: 'cam1' }, before: { a: null }, hasOther: () => true }).live, { a: null });
});

test('Undo keeps the picture when the camera before is gone', () => {
  const r = undo({ now: { a: 'cam2' }, before: { a: 'cam1' }, cleared: true, usable: (id) => id !== 'cam1' });
  assert.deepEqual(r, { live: { a: 'cam2' }, kept: ['a'] });
});

test('Undo of clearing the camera brings it back, each output on its own', () => {
  assert.deepEqual(undo({ now: { a: null, b: 'cam2' }, before: { a: 'cam1', b: null } }), { live: { a: 'cam1', b: 'cam2' }, kept: ['b'] });
});

test('a Look with no camera of its own keeps the one in use', () => {
  const pick = (o) => L.lookCamera({ videoId: '@first', preview: null, live: null, first: 'cam1', usable: () => true, ...o });
  assert.equal(pick({}), 'cam1');
  assert.equal(pick({ live: 'cam2' }), 'cam2');
  assert.equal(pick({ live: 'cam2', preview: 'cam3' }), 'cam3');
  assert.equal(pick({ live: 'cam2', usable: () => false }), 'cam1');
  assert.equal(pick({ videoId: 'cam4', live: 'cam2' }), 'cam4');
  assert.equal(pick({ videoId: null, live: 'cam2' }), null);
});

test('with no Look, only the layers a Look switched off come back', () => {
  const baseline = { d1: { slide: { was: true, set: false }, bible: { was: false, set: false }, media: { was: true, set: false }, video: { was: false, set: true } } };
  const now = { d1: { slide: false, bible: false, media: true, video: true }, d2: { slide: false } };
  assert.deepEqual(L.layersToGiveBack(baseline, now, ['d1', 'd2']), [['d1', 'slide']]);
  assert.deepEqual(L.layersToGiveBack(null, now, ['d1']), []);
});

test('a grey Send says why', () => {
  assert.equal(L.sendWhy({ ready: true }), '');
  assert.match(L.sendWhy({ ready: false, cameraWaiting: true, onPreview: true }), /Turn cameras on/);
  assert.match(L.sendWhy({ ready: false, black: true, onPreview: true }), /faded to black/);
  assert.match(L.sendWhy({ ready: false, onPreview: true }), /matches the Output/);
  assert.match(L.sendWhy({ ready: false }), /Preview is empty/);
  assert.match(L.sendWhy({ ready: false, onPreview: true, undoKey: 'Ctrl+Z' }), /Ctrl\+Z takes it back/);
  assert.match(L.sendWhy({ ready: true, needsWords: 'Lower third' }), /Lower third needs words/);
  assert.match(L.sendWhy({ ready: true, over: 'John 3:16', needsWords: 'Lower third' }), /John 3:16 covers the slide/);
});
