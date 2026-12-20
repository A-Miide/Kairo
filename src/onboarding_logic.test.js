'use strict';
const test = require('node:test');
const assert = require('node:assert');
const O = require('./onboarding_logic.js');

test('the tour has three steps: language and Bible, microphone and engine, projector', () => {
  assert.deepStrictEqual(O.STEPS.map((s) => s.id), ['language', 'listening', 'screen']);
  assert.strictEqual(O.LISTENING, 1);
});

test('the tour opens on Offline unless a key is saved', () => {
  assert.strictEqual(O.startingEngine({ speechEngine: 'deepgram', deepgramApiKey: '' }), 'browser');
  assert.strictEqual(O.startingEngine({}), 'browser');
  assert.strictEqual(O.startingEngine({ speechEngine: 'deepgram', deepgramApiKey: 'abcd1234…' }), 'deepgram');
  assert.strictEqual(O.startingEngine({ speechEngine: 'browser', deepgramApiKey: 'abcd1234…' }), 'browser');
  assert.strictEqual(O.startingEngine({ speechEngine: 'offline', deepgramApiKey: '' }), 'browser');
});

test('skipping keeps a typed key and the Offline choice', () => {
  const saved = { speechEngine: 'deepgram', deepgramApiKey: '' };
  const key = O.patchFrom({ engine: 'deepgram', key: '  k-123  ', apiBibleKey: '', reached: 1 }, saved);
  assert.deepStrictEqual(key.patch, { deepgramApiKey: 'k-123' });
  const offline = O.patchFrom({ engine: 'browser', key: '', apiBibleKey: ' bible-key ', reached: 1 }, saved);
  assert.deepStrictEqual(offline.patch, { speechEngine: 'browser' });
  assert.strictEqual(offline.apiBibleKey, 'bible-key');
});

test('a key typed while the cloud engine is chosen also switches to it', () => {
  const saved = { speechEngine: 'browser', deepgramApiKey: '' };
  const r = O.patchFrom({ engine: 'deepgram', key: 'k', apiBibleKey: '', reached: 2 }, saved);
  assert.deepStrictEqual(r.patch, { deepgramApiKey: 'k', speechEngine: 'deepgram' });
});

test('skipping the first step chooses no engine', () => {
  const r = O.patchFrom({ engine: 'browser', key: '', apiBibleKey: '', reached: 0 }, { speechEngine: 'deepgram', deepgramApiKey: '' });
  assert.deepStrictEqual(r.patch, {});
});

test('replaying the tour changes nothing that is saved', () => {
  const offlineSaved = { speechEngine: 'browser', deepgramApiKey: '' };
  assert.deepStrictEqual(O.patchFrom({ engine: O.startingEngine(offlineSaved), key: '', apiBibleKey: '', reached: 2 }, offlineSaved).patch, {});
  const cloudSaved = { speechEngine: 'deepgram', deepgramApiKey: 'abcd1234…' };
  assert.deepStrictEqual(O.patchFrom({ engine: O.startingEngine(cloudSaved), key: '', apiBibleKey: '', reached: 2 }, cloudSaved).patch, {});
});

test('tips: pending only after the new tour, until dismissed', () => {
  assert.strictEqual(O.tipPending({ onboardingCompleted: true }, 'songs'), false);   // finished the old tour
  const fresh = { onboardingCompleted: true, tipsSeen: {} };
  assert.strictEqual(O.tipPending(fresh, 'songs'), true);
  assert.strictEqual(O.tipPending(fresh, 'production'), true);
  const after = { ...fresh, tipsSeen: O.tipsAfter(fresh, 'songs') };
  assert.strictEqual(O.tipPending(after, 'songs'), false);
  assert.strictEqual(O.tipPending(after, 'production'), true);
  assert.strictEqual(O.tipPending(fresh, 'unknown'), false);
});
