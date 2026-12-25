'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { follow } = require('./related_verses.js');

const LISTS = { 'John 3:16': ['Romans 5:8'], 'Romans 5:8': ['John 3:16', '1 Peter 3:18'], 'Numbers 7:13': [] };
function line(load = async (ref) => LISTS[ref]) {
  const l = { busy: false, drawn: null };
  return Object.assign(l, follow({ load, draw: (d) => { l.drawn = d; }, busy: () => l.busy }));
}

test('the line is about the verse on screen, closed', async () => {
  const l = line();
  await l.screen('John 3:16');
  assert.deepEqual(l.drawn, { ref: 'John 3:16', verses: ['Romans 5:8'], open: false });
  await l.screen('Numbers 7:13');
  assert.deepEqual(l.drawn.verses, []);
  await l.screen('');
  assert.deepEqual(l.drawn, { ref: '', verses: [], open: false });
});

test('a new verse closes the list, but not under the pointer', async () => {
  const l = line();
  await l.screen('John 3:16');
  await l.toggle();
  l.busy = true;
  await l.screen('Romans 5:8');
  assert.deepEqual(l.drawn, { ref: 'John 3:16', verses: ['Romans 5:8'], open: true });
  l.busy = false;
  await l.settle();
  assert.deepEqual(l.drawn, { ref: 'Romans 5:8', verses: ['John 3:16', '1 Peter 3:18'], open: false });
});

test('closing the list by hand catches up with the screen', async () => {
  const l = line();
  await l.screen('John 3:16');
  await l.toggle();
  l.busy = true;
  await l.screen('Romans 5:8');
  await l.toggle();
  assert.equal(l.drawn.ref, 'Romans 5:8');
});

test('an answer that comes after the screen moved on is not shown', async () => {
  const waiting = {};
  const l = line((ref) => new Promise((done) => { waiting[ref] = () => done(LISTS[ref]); }));
  const first = l.screen('John 3:16'), second = l.screen('Romans 5:8');
  waiting['Romans 5:8']();
  await second;
  waiting['John 3:16']();
  await first;
  assert.equal(l.drawn.ref, 'Romans 5:8');
});

test('changing the Bible changes the words of an open list', async () => {
  let words = 'KJV';
  const l = line(async () => [words]);
  await l.screen('John 3:16');
  await l.toggle();
  words = 'BSB';
  await l.reword();
  assert.deepEqual(l.drawn, { ref: 'John 3:16', verses: ['BSB'], open: true });
});
