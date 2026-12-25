'use strict';
// The Songs search: exact matches first, then the songs a typed phrase resembles (a typo, a missing or wrong word).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const bank = JSON.parse(fs.readFileSync(path.join(__dirname, 'hymn-bank.json'), 'utf8'));
global.window = global.window || {};
const H = require('./hymns.js');
H.setLibrarySongs(bank.map((s) => ({ ...s, blocks: s.blocks.map((b) => ({ ...b, lines: (b.lines || []).map((l) => String(l).replace(/\*\s*/g, '')) })) })));

const titles = (q) => H.searchHymns(q).map((h) => h.title);

test('an exact phrase still finds its song, first', () => {
  assert.equal(titles('amazing grace how sweet the sound')[0], 'Amazing Grace');
});

test('a typo, a missing word or a wrong word still finds it', () => {
  assert.ok(titles('amazin grace how swet the sound').slice(0, 3).includes('Amazing Grace'));
  assert.ok(titles('amazing grace sweet the sound').slice(0, 3).includes('Amazing Grace'));
  assert.ok(titles('holy holy holy lord god almghty').slice(0, 3).includes('Holy, Holy, Holy'));
});

test('a phrase that is nothing like a song finds nothing', () => {
  assert.deepEqual(titles('remember to switch off the lights'), []);
  assert.deepEqual(titles('zzzz qqqq'), []);
});

test('a search with plenty of exact matches is not padded', () => {
  const exact = H.allHymns().filter((h) => [h.title, h.author, ...h.blocks.flatMap((b) => b.lines || [])].join(' ').toLowerCase().replace(/[^a-z0-9\s]/g, '').includes('lord')).length;
  assert.ok(exact >= 5);
  assert.equal(H.searchHymns('lord').length, exact);
});

test('two words are no match for a song that merely shares one of them', () => {
  assert.deepEqual(titles('zion glorious'), titles('zion glorious').filter((t) => /zion|glorious/i.test(t)), 'only songs that really hold them');
  assert.ok(!titles('oloruko aperire').length, 'a title no song resembles finds nothing, not a song with one word alike');
});

test('a common phrase that is nearly a whole line brings its song up a long list', () => {
  const t = titles('praise to the lord the almighty');
  assert.ok(t.length >= 5, 'many songs hold these words');
  assert.equal(t[0], 'Praise To The Lord, The Almighty');
  // Every exact match is still there, once.
  assert.equal(new Set(t).size, t.length);
});

test('part of a title, from any place in it, brings its songs up before the ones that only sing the words', () => {
  const t = titles('the lord'), inTitle = t.filter((x) => /the lord/i.test(x));
  assert.ok(inTitle.length >= 3 && t.length > inTitle.length);
  assert.deepEqual(t.slice(0, inTitle.length), inTitle);
  assert.equal(titles('the cross of jesus')[0], 'Beneath The Cross Of Jesus');
});

test('words remembered from different lines find the song that holds them all', () => {
  const song = { id: 'test-kadosh', title: 'Kadosh', author: 'Test', blocks: [{ label: 'Verse', lines: ['You reign, you ancient Zion\'s King', 'Holy, holy'] }, { label: 'Chorus', lines: ['Kadosh, kadosh'] }] };
  H.setLibrarySongs([...bank.map((x) => ({ ...x, blocks: x.blocks.map((b) => ({ ...b, lines: (b.lines || []).map((l) => String(l).replace(/\*\s*/g, '')) })) })), song]);
  assert.ok(titles('zion king kadosh').includes('Kadosh'));
  assert.ok(titles('ancient zion kadosh').includes('Kadosh'));
});
