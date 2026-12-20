const test = require('node:test');
const assert = require('node:assert');
const { nowText, problemText, leftText, planText } = require('./lights_link.js');

test('what is on the other PC\u2019s lights is said in words', () => {
  assert.equal(nowText(null), '');
  assert.equal(nowText({ look: null, master: 100 }), '');
  assert.equal(nowText({ look: 'Warm', master: 100 }), ' Now: Warm.');
  assert.equal(nowText({ look: 'Warm', master: 60, colors: ['#112233', '#445566'] }), ' Now: Warm, brightness 60%, mood colours.');
  assert.equal(nowText({ look: 'Warm', chase: { name: 'Party' }, master: 100 }), ' Now: Party (chase).');
  assert.equal(nowText({ look: 'Warm', blackout: true }), ' Now: blackout.');
});

test('the main PC is told when the lights PC is away or a cue was missed, and nothing otherwise', () => {
  assert.equal(problemText(null), '');
  assert.equal(problemText({ runsFor: 'Main', connected: false }), '', 'the lights PC carries on');
  assert.equal(problemText({ runsOn: 'Booth', connected: true, state: null, missed: [] }), '');
  assert.match(problemText({ runsOn: 'Booth', connected: false, state: { look: 'Warm' }, missed: [] }), /Booth isn\u2019t answering/);
  assert.equal(problemText({ runsOn: 'Booth', connected: true, state: null, missed: [{ what: 'Warm', why: 'no answer from Booth' }] }), 'Warm didn\u2019t reach the lights: no answer from Booth.');
});

test('what did not go along with the lights is said, with the first reason', () => {
  assert.equal(leftText({ runsOn: 'Lights PC', state: { refused: [] } }), '');
  assert.equal(leftText({ runsOn: 'Lights PC', state: null }), '');
  assert.equal(leftText({ name: 'Lights PC', state: { refused: [1, 2, 3, 4].map(n => ({ name: `L${n}`, why: 'A and B share a channel.' })) } }), 'Not copied to Lights PC: L1, L2, L3 and 1 more. A and B share a channel.');
  assert.match(leftText({ runsOn: 'Lights PC', old: true }), /older Kairo/);
});

test('the lights PC is told the part on now and the next one', () => {
  const plan = [{ name: 'Welcome', status: 'done', look: 'Warm' }, { name: 'Worship', status: 'live', look: 'Blue' }, { name: 'Notices', status: 'done' }, { name: 'Sermon', status: 'pending', look: null }];
  assert.equal(planText(plan), 'On now: Worship (Blue). Next: Sermon.');
  assert.equal(planText(plan.slice(3)), 'Next: Sermon.');
  assert.equal(planText(undefined), '');
});
