// Tests for src/service_card_logic.js — plain node:test, fixed times, no DOM.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cardState, linkedState } = require('./service_card_logic.js');

const at = (h, m = 0, s = 0) => new Date(2026, 10, 15, h, m, s).getTime();
const seg = (id, name, order, min, extra = {}) => ({ id, name, order, status: 'pending',
  trigger: { params: { mode: 'duration', durationSec: min * 60 } }, ...extra });
const PARTS = () => [seg('a', 'Preservice', 0, 20), seg('b', 'Worship', 1, 30), seg('c', 'The Word', 2, 45)];
const clock = (ms) => { const d = new Date(ms); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };

test('no parts: the slim line with its link', () => {
  const s = cardState([], '10:00', at(9));
  assert.deepEqual([s.kind, s.text, s.link], ['none', 'Order of service', 'Plan it']);
  assert.equal(cardState(null, '', at(9)).kind, 'none');
  assert.equal(cardState([seg('a', 'Out', 0, 5, { included: false })], '', at(9)).kind, 'none');
});

test('before the service: the planned start and the first part', () => {
  const s = cardState(PARTS(), '10:00', at(9, 30), { clock });
  assert.deepEqual([s.kind, s.title, s.sub, s.button], ['before', 'Starts 10:00', 'Preservice first', 'Start service']);
});

test('before the service with no start time: just the first part', () => {
  const s = cardState(PARTS(), '', at(9, 30), { clock });
  assert.deepEqual([s.title, s.sub], ['Order of service', 'Preservice first']);
});

test('running: the part, its countdown, the next part and the Next part button', () => {
  const parts = PARTS();
  parts[0] = { ...parts[0], status: 'live', startedAt: at(10, 0) };
  const s = cardState(parts, '10:00', at(10, 15, 48));
  assert.deepEqual([s.kind, s.name, s.count, s.next, s.button, s.over], ['running', 'Preservice', '4:12 left', 'Next: Worship', 'Next part', false]);
  assert.equal(Math.round(s.pct), 79);
});

test('the card says when the service ends, and moves it when a part runs over', () => {
  assert.equal(cardState(PARTS(), '10:00', at(9, 30), { clock }).ends, '10:00 to 11:35');
  assert.equal(cardState(PARTS(), '', at(9, 30), { clock }).ends, '', 'no start time, no end');
  const parts = PARTS();
  parts[0] = { ...parts[0], status: 'live', startedAt: at(10, 5) };
  assert.equal(cardState(parts, '10:00', at(10, 10), { clock }).ends, 'Service ends 11:40');
  assert.equal(cardState(parts, '10:00', at(10, 30), { clock }).ends, 'Service ends 11:45');
  parts[2].trigger = { params: {} };
  assert.equal(cardState(parts, '10:00', at(10, 30), { clock }).ends, '', 'a part with no length');
});

test('over time is said plainly', () => {
  const parts = PARTS();
  parts[0] = { ...parts[0], status: 'live', startedAt: at(10, 0) };
  const s = cardState(parts, '10:00', at(10, 21, 5));
  assert.equal(s.count, '1:05 over');
  assert.equal(s.over, true);
  assert.equal(s.pct, 100);
});

test('the server countdown wins over the clock', () => {
  const parts = PARTS();
  parts[0] = { ...parts[0], status: 'live', startedAt: at(10, 0) };
  assert.equal(cardState(parts, '', at(10, 15), { liveRemainingSec: 95 }).count, '1:35 left');
  assert.equal(cardState(parts, '', at(10, 15), { liveRemainingSec: -10 }).count, '0:10 over');
});

test('the last part says so and finishes', () => {
  const parts = PARTS();
  parts[0].status = 'done'; parts[1].status = 'done';
  parts[2] = { ...parts[2], status: 'live', startedAt: at(11, 0) };
  const s = cardState(parts, '10:00', at(11, 10));
  assert.deepEqual([s.next, s.button], ['Last part', 'Finish']);
});

test('the bar takes the colour of the part\u2019s mood, and none without one', () => {
  const parts = PARTS();
  parts[1] = { ...parts[1], status: 'live', startedAt: at(10, 20), column: 'm1' };
  const moodColor = (x) => (x.column === 'm1' ? '#1d4ed8' : null);
  assert.equal(cardState(parts, '', at(10, 25), { moodColor }).color, '#1d4ed8');
  parts[1].column = '';
  assert.equal(cardState(parts, '', at(10, 25), { moodColor }).color, null);
});

test('a part with no length shows its name and no countdown', () => {
  const parts = [{ id: 'a', name: 'Offering', order: 0, status: 'live', startedAt: at(10), trigger: { params: {} } }];
  const s = cardState(parts, '', at(10, 5));
  assert.deepEqual([s.kind, s.count, s.over], ['running', '', false]);
});

test('stopped between parts: the next one is named; all done: finished', () => {
  const parts = PARTS();
  parts[0] = { ...parts[0], status: 'done', startedAt: at(10), endedAt: at(10, 20) };
  assert.deepEqual([cardState(parts, '', at(10, 21)).sub, cardState(parts, '', at(10, 21)).button], ['Next: Worship', 'Next part']);
  parts.forEach((p) => { p.status = 'done'; p.startedAt = at(10); p.endedAt = at(11); });
  assert.deepEqual([cardState(parts, '', at(12)).kind, cardState(parts, '', at(12)).button], ['done', 'Run again']);
});

test('the last part started while earlier ones wait: the button finishes the service, so the card says so', () => {
  const parts = PARTS();
  Object.assign(parts[2], { status: 'live', startedAt: at(10) });
  const s = cardState(parts, '', at(10, 5), { clock });
  assert.deepEqual([s.kind, s.name, s.next, s.button], ['running', 'The Word', 'Last part', 'Finish']);
});

test('on a linked PC the card shows what the director has live, and says when it can\'t', () => {
  const at = (v) => linkedState({ director: 'Sanctuary PC', connected: true, ...v });
  assert.deepStrictEqual(at({ live: { segment: 'Sermon', screen: 'John 3:16' } }), { head: 'Live on Sanctuary PC', name: 'Sermon', next: 'John 3:16', dim: false });
  assert.strictEqual(at({ live: { segment: 'Sermon', screen: 'John 3:16', words: 'For God so loved' } }).next, 'John 3:16 · For God so loved');
  assert.strictEqual(at({ live: { segment: null, screen: null } }).next, 'Nothing on screen');
  assert.strictEqual(at({ live: null }).name, 'Not shared yet');
  assert.strictEqual(at({ connected: false, live: { segment: 'Sermon' } }).name, 'Not connected');   // never an old state as if it were live
  assert.strictEqual(at({ connected: false, clockOff: true }).name, 'Clocks differ');
  assert.strictEqual(at({ paused: true, live: { segment: 'Sermon' } }).name, 'Linking paused');
});
