// Tests for src/service_plan.js — plain node:test, fixed times, no DOM.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildPlan, newClash, dueParts, nextAt, startOf, clockText, timeOfDay } = require('./service_plan.js');

const DAY = new Date(2026, 10, 15, 0, 0, 0).getTime();   // a Sunday
const at = (h, m = 0, s = 0) => new Date(2026, 10, 15, h, m, s).getTime();
const seg = (id, name, order, min, extra = {}) => ({ id, name, order, status: 'pending',
  trigger: { params: { mode: 'duration', durationSec: min * 60 } }, ...extra });

const SERVICE = () => [seg('a', 'Preservice', 0, 20), seg('b', 'Opening prayer', 1, 5), seg('c', 'Worship', 2, 30), seg('d', 'The Word', 3, 45)];

test('planned times follow the order, from the service start', () => {
  const p = buildPlan(SERVICE(), at(8, 40), at(8, 0));
  assert.deepEqual(p.rows.map((r) => [timeOfDay(r.plannedStartMs), timeOfDay(r.plannedEndMs)]),
    [['8:40', '9:00'], ['9:00', '9:05'], ['9:05', '9:35'], ['9:35', '10:20']]);
  assert.equal(timeOfDay(p.plannedEndMs), '10:20');
  assert.equal(p.driftSec, 0);
  assert.equal(p.nextIndex, 0);
  assert.equal(p.liveIndex, -1);
});

test('segments are put in order by their order field, not their position in the list', () => {
  const s = SERVICE().reverse();
  assert.deepEqual(buildPlan(s, at(8, 40), at(8, 0)).rows.map((r) => r.seg.name), ['Preservice', 'Opening prayer', 'Worship', 'The Word']);
});

test('a segment that ran long pushes everything after it: drift and the projected end', () => {
  const s = SERVICE();
  s[0] = { ...s[0], status: 'done', startedAt: at(8, 40), endedAt: at(9, 0) };
  s[1] = { ...s[1], status: 'done', startedAt: at(9, 0), endedAt: at(9, 4, 50) };
  s[2] = { ...s[2], status: 'done', startedAt: at(9, 4, 50), endedAt: at(9, 37, 0) };   // 32:10 against 30:00
  s[3] = { ...s[3], status: 'live', startedAt: at(9, 37, 0) };
  const p = buildPlan(s, at(8, 40), at(9, 40));
  assert.equal(p.rows[2].actualSec, 32 * 60 + 10);
  assert.equal(p.rows[2].overSec, 130);
  assert.equal(p.liveIndex, 3);
  assert.equal(p.rows[3].remainingSec, 45 * 60 - 3 * 60);
  assert.equal(p.driftSec, 120);                           // worship ran 2:10 over, the prayer 0:10 short: the Word started 2:00 late
  assert.equal(timeOfDay(p.projectedEndMs), '10:22');
});

test('past its time the live segment counts overtime, and the projected end is no earlier than now', () => {
  const s = SERVICE();
  s[0] = { ...s[0], status: 'live', startedAt: at(8, 40) };
  const p = buildPlan(s, at(8, 40), at(9, 4, 10));         // 24:10 into a 20:00 segment
  assert.equal(p.rows[0].remainingSec, -250);
  assert.equal(p.rows[0].overSec, 250);
  assert.equal(p.driftSec, 250);
  assert.equal(timeOfDay(p.rows[1].projStartMs), '9:04');
});

test('"Add 5 min" gives the live segment more time, so it is no longer over', () => {
  const s = SERVICE();
  s[0] = { ...s[0], status: 'live', startedAt: at(8, 40), extendedSec: 300 };
  const p = buildPlan(s, at(8, 40), at(9, 4, 10));
  assert.equal(p.rows[0].overSec, 0);
  assert.equal(p.rows[0].remainingSec, 50);
  assert.equal(p.driftSec, 300);                           // five minutes later than planned, as chosen
});

test('a fixed segment keeps its clock time, and says how much it was squeezed', () => {
  const s = SERVICE();
  s[3] = { ...s[3], fixedAt: '9:30' };
  s[2] = { ...s[2], status: 'live', startedAt: at(9, 5) };
  const p = buildPlan(s, at(8, 40), at(9, 40));            // worship is 5 minutes over and the Word is fixed at 9:30
  assert.equal(timeOfDay(p.rows[3].projStartMs), '9:30');
  assert.equal(p.rows[3].squeezedSec, 10 * 60);
});

test('a segment with only an end time is planned to end then', () => {
  const s = [seg('a', 'Prayer', 0, 5), { id: 'b', name: 'Announcements', order: 1, status: 'pending', trigger: { params: { mode: 'endAt', endAtTime: '9:20' } } }];
  const p = buildPlan(s, at(9, 0), at(8, 0));
  assert.equal(timeOfDay(p.rows[1].plannedEndMs), '9:20');
});

test('a segment with no length is flagged and takes no time', () => {
  const s = [seg('a', 'Prayer', 0, 5), { id: 'b', name: 'Offering', order: 1, status: 'pending', trigger: { params: {} } }];
  const p = buildPlan(s, at(9, 0), at(8, 0));
  assert.equal(p.rows[1].unplanned, true);
  assert.equal(timeOfDay(p.plannedEndMs), '9:05');
});

test('clock text', () => {
  assert.equal(clockText(125), '2:05');
  assert.equal(clockText(-250), '4:10');
  assert.equal(clockText(3725), '1:02:05');
});

test('a segment left out of the service is not in the plan, and the times close up', () => {
  const s = SERVICE();
  s[1] = { ...s[1], included: false };
  const p = buildPlan(s, at(8, 40), at(8, 0));
  assert.deepEqual(p.rows.map((r) => r.seg.name), ['Preservice', 'Worship', 'The Word']);
  assert.equal(timeOfDay(p.plannedEndMs), '10:15');
});

test('a segment added while the service is running takes its place and moves the end time', () => {
  const s = SERVICE();
  s[0] = { ...s[0], status: 'done', startedAt: at(8, 40), endedAt: at(9, 0) };
  s[1] = { ...s[1], status: 'live', startedAt: at(9, 0) };
  const before = buildPlan(s, at(8, 40), at(9, 2));
  s.push(seg('e', 'Offering', 1.5, 10));                    // put between the prayer and worship
  const after = buildPlan(s, at(8, 40), at(9, 2));
  assert.deepEqual(after.rows.map((r) => r.seg.name), ['Preservice', 'Opening prayer', 'Offering', 'Worship', 'The Word']);
  assert.equal(after.projectedEndMs - before.projectedEndMs, 10 * 60 * 1000);
});

test('on its times, each part follows the one before, with added minutes and fixed times respected', () => {
  const GRACE = 5 * 60 * 1000;
  const ids = (s, now, start = '8:40') => dueParts(s, start, now, GRACE).map((d) => d.id);
  const s = () => [seg('a', 'Worship', 0, 10), seg('b', 'Prayer', 1, 5), seg('c', 'The Word', 2, 30)];
  assert.deepEqual(ids(s(), at(8, 39)), []);
  assert.deepEqual(ids(s(), at(8, 40)), ['a']);
  assert.deepEqual(ids(s(), at(8, 50)), []);                  // opened too late: nothing is set off
  const run = s(); run[0] = { ...run[0], status: 'live', startedAt: at(8, 41) };
  assert.deepEqual(ids(run, at(8, 50)), []);
  assert.deepEqual(ids(run, at(8, 51)), ['b']);
  assert.deepEqual(ids(run, at(8, 51), ''), ['b']);           // started by hand, with no start time set
  run[0].extendedSec = 300;
  assert.deepEqual(ids(run, at(8, 51)), []);
  assert.deepEqual(ids(run, at(8, 56)), ['b']);
  run[1] = { ...run[1], included: false };
  assert.deepEqual(ids(run, at(8, 56)), ['c']);
  run[2] = { ...run[2], fixedAt: '9:00' };
  assert.deepEqual(ids(run, at(8, 56)), []);                  // waits for its own time
  assert.equal(ids(run, at(9, 0))[0], 'c');
  const last = [{ ...seg('z', 'Close', 0, 5), status: 'live', startedAt: at(9, 0) }];
  assert.deepEqual(ids(last, at(9, 6)), []);                  // the last part stays up
});

// 31 December into 1 January; hours past 24 are the next day.
const eve = (h, m = 0, s = 0) => new Date(2026, 11, 31, h, m, s).getTime();
const endsAt = (id, order, endAtTime, extra = {}) => ({ id, name: id, order, status: 'pending', trigger: { params: { mode: 'endAt', endAtTime } }, ...extra });

test('an end time past midnight is tomorrow\'s; one that has just gone by, or is far off, is not', () => {
  assert.equal(nextAt('00:00', eve(23, 50)), eve(24));
  assert.equal(nextAt('00:30', eve(22)), eve(24, 30));
  assert.equal(nextAt('23:55', eve(23, 50)), eve(23, 55));
  assert.equal(nextAt('23:40', eve(23, 50)), eve(23, 40));
  assert.equal(nextAt('00:00', eve(17, 59)), eve(0));
  assert.equal(nextAt('', eve(23)), null);
});

test('a service over midnight: planned times, a part pinned to 12:00 AM and one that ends at 12:30 AM', () => {
  const s = [seg('a', 'Worship', 0, 50), seg('b', 'Countdown', 1, 10, { fixedAt: '23:50' }), seg('c', 'New year', 2, 5, { fixedAt: '00:00' }), endsAt('d', 3, '00:30')];
  const p = buildPlan(s, eve(23), eve(22, 30));
  assert.deepEqual(p.rows.map((r) => [r.plannedStartMs, r.plannedEndMs]), [[eve(23), eve(23, 50)], [eve(23, 50), eve(24)], [eve(24), eve(24, 5)], [eve(24, 5), eve(24, 30)]]);
  assert.equal(p.rows.some((r) => r.squeezedSec), false);
});

test('after midnight the plan still counts from the evening the service started', () => {
  const s = [seg('a', 'Countdown', 0, 10, { status: 'done', startedAt: eve(23, 50), endedAt: eve(24) }), seg('b', 'New year', 1, 5, { status: 'live', startedAt: eve(24) })];
  assert.equal(startOf(s, '23:50', eve(24, 2)), eve(23, 50));
  assert.equal(buildPlan(s, startOf(s, '23:50', eve(24, 2)), eve(24, 2)).driftSec, 0);
  assert.equal(startOf(SERVICE(), '08:40', at(8)), at(8, 40));   // before it starts: today
  assert.equal(startOf(s, '', eve(24, 2)), eve(23, 50));          // no start time: when its first part did
  assert.equal(startOf(SERVICE(), '', at(8)), null);
});

test('on its times, parts move on at and after midnight, and one pinned to 12:00 AM is not started early', () => {
  const due = (list, now) => dueParts(list, '23:00', now, 5 * 60 * 1000).map((d) => d.id);
  const byLength = [seg('a', 'Countdown', 0, 10, { status: 'live', startedAt: eve(23, 50) }), seg('b', 'New year', 1, 5)];
  assert.deepEqual([due(byLength, eve(23, 59, 59)), due(byLength, eve(24))], [[], ['b']]);
  const byClock = [endsAt('a', 0, '00:00', { status: 'live', startedAt: eve(23, 50) }), seg('b', 'New year', 1, 5)];
  assert.deepEqual([due(byClock, eve(23, 59, 59)), due(byClock, eve(24))], [[], ['b']]);
  const pinned = [seg('a', 'Worship', 0, 5, { status: 'live', startedAt: eve(23, 50) }), seg('b', 'New year', 1, 5, { fixedAt: '00:00' })];
  assert.deepEqual(due(pinned, eve(23, 55)), []);
  assert.equal(due(pinned, eve(24))[0], 'b');
});

test('a long day keeps to its own date: a morning service with a part pinned to the evening', () => {
  const s = [seg('a', 'Morning', 0, 60, { status: 'live', startedAt: at(7) }), seg('b', 'Evening', 1, 60, { fixedAt: '20:00' })];
  assert.equal(buildPlan(s, at(7), at(7, 30)).rows[1].plannedStartMs, at(20));
  assert.deepEqual(dueParts(s, '07:00', at(8), 5 * 60 * 1000), []);           // it waits for the evening
  const late = [{ ...s[0], status: 'done', endedAt: at(8) }, { ...s[1], status: 'live', startedAt: at(20) }];
  assert.equal(startOf(late, '07:00', at(20, 10)), at(7));
});

test('time added to the running part: says which pinned part it would run into, and nothing when none', () => {
  const plan = (sec, pin) => {
    const s = SERVICE();
    s[0] = { ...s[0], status: 'live', startedAt: at(8, 40), extendedSec: sec };
    s[3] = { ...s[3], fixedAt: pin };
    return buildPlan(s, at(8, 40), at(8, 50));
  };
  assert.equal(newClash(plan(0, null), plan(600, null)), null);
  assert.equal(newClash(plan(0, '9:45'), plan(600, '9:45')), null);                  // ten minutes spare: taken up by them
  assert.deepEqual(newClash(plan(0, '9:40'), plan(600, '9:40')), { name: 'The Word', at: at(9, 40), sec: 300 });
  assert.equal(newClash(plan(600, '9:40'), plan(600, '9:40')), null);                // already so before: not this change
});

test('time taken off the running part brings the rest forward', () => {
  const s = SERVICE();
  s[0] = { ...s[0], status: 'live', startedAt: at(8, 40), extendedSec: -300 };
  const p = buildPlan(s, at(8, 40), at(8, 50));
  assert.equal(timeOfDay(p.rows[1].projStartMs), '8:55');
  assert.equal(timeOfDay(p.projectedEndMs), '10:15');
});

test('a part that ends at a clock time and starts late has only what is left until then', () => {
  const s = [{ id: 'a', name: 'Preservice', order: 0, status: 'live', startedAt: at(10, 10), trigger: { params: { mode: 'endAt', endAtTime: '10:30' } } }, seg('b', 'Worship', 1, 30)];
  const p = buildPlan(s, at(10), at(10, 20));
  assert.equal(p.rows[0].remainingSec, 600);
  assert.equal(timeOfDay(p.rows[1].projStartMs), '10:30');
});

test('stopped between two parts: the next one starts now at the earliest', () => {
  const s = [seg('a', 'Prayer', 0, 10, { status: 'done', startedAt: at(10), endedAt: at(10, 10) }), seg('b', 'Worship', 1, 20)];
  assert.equal(timeOfDay(buildPlan(s, at(10), at(10, 50)).projectedEndMs), '11:10');
  assert.equal(timeOfDay(buildPlan(s, at(10), at(10, 5)).projectedEndMs), '10:30');
});
