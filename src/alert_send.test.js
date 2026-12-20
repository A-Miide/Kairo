const { test } = require('node:test');
const assert = require('node:assert/strict');
const { deliver } = require('./alert_send.js');

const noWait = () => Promise.resolve();

test('a send that gets through is not repeated', async () => {
  let calls = 0;
  assert.equal(await deliver(async () => { calls++; return true; }, { wait: noWait }), true);
  assert.equal(calls, 1);
});

test('a failed send is tried again, and the later try wins', async () => {
  let calls = 0;
  assert.equal(await deliver(async () => ++calls === 3, { wait: noWait }), true);
  assert.equal(calls, 3);
});

test('a throw counts as a failed try', async () => {
  let calls = 0;
  assert.equal(await deliver(async () => { if (++calls < 2) throw new Error('down'); return true; }, { wait: noWait }), true);
});

test('three failures give up and say so', async () => {
  let calls = 0;
  assert.equal(await deliver(async () => { calls++; return false; }, { wait: noWait }), false);
  assert.equal(calls, 3);
});

test('a refusal is not retried', async () => {
  let calls = 0;
  assert.equal(await deliver(async () => { calls++; return 'refused'; }, { wait: noWait }), false);
  assert.equal(calls, 1);
});

test('the wait between tries is about five seconds in all', async () => {
  const waits = [];
  await deliver(async () => false, { wait: async (ms) => { waits.push(ms); } });
  assert.equal(waits.reduce((a, b) => a + b, 0), 5000);
});
