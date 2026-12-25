'use strict';
const test = require('node:test');
const assert = require('node:assert');
const O = require('./onboarding_logic.js');

test('the tour has three steps: language and Bible, microphone, projector', () => {
  assert.deepStrictEqual(O.STEPS.map((s) => s.id), ['language', 'listening', 'screen']);
  assert.strictEqual(O.LISTENING, 1);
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
