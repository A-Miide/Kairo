'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('./song_usage.js');

const at = (d, h = 10, m = 0) => new Date(2026, 10, d, h, m).getTime();

test('a song counts once a day however many slides go up', () => {
  let log = [];
  const first = U.entryFor(log, { title: 'Holy Forever', ccli: '6419726' }, at(22));
  assert.equal(first.day, '2026-11-22');
  log = U.add(log, first);
  assert.equal(U.entryFor(log, { title: 'Holy Forever' }, at(22, 11)), null);
  assert.ok(U.entryFor(log, { title: 'Holy Forever' }, at(29)), 'a week later it counts again');
  assert.ok(U.entryFor(log, { title: 'Another' }, at(22, 11)));
});

test('a song with no title is not logged', () => {
  assert.equal(U.entryFor([], { title: '  ' }, at(22)), null);
  assert.equal(U.entryFor([], null, at(22)), null);
});

test('the log is capped, keeping the newest', () => {
  let log = [];
  for (let i = 0; i < U.MAX_ENTRIES + 3; i++) log = U.add(log, { day: 'x', at: i, title: `s${i}` });
  assert.equal(log.length, U.MAX_ENTRIES);
  assert.equal(log[log.length - 1].title, `s${U.MAX_ENTRIES + 2}`);
});

test('a date range is inclusive at both ends and open when empty', () => {
  const log = [22, 23, 29].map((d) => U.entryFor([], { title: `s${d}` }, at(d)));
  assert.equal(U.between(log, '2026-11-22', '2026-11-23').length, 2);
  assert.equal(U.between(log, '2026-11-23', '').length, 2);
  assert.equal(U.between(log, '', '').length, 3);
});

test('the report is CSV with the licence number on every row and quotes escaped', () => {
  const log = [U.entryFor([], { title: 'Mercy, Said "No"', author: 'A. B.', ccli: '123' }, at(22, 9, 5))];
  const csv = U.toCsv(log, '999');
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0], 'Date,Time,Song title,Author,CCLI song number,CCLI licence number,Copyright');
  assert.equal(lines[1], '2026-11-22,09:05,"Mercy, Said ""No""",A. B.,123,999,');
});
