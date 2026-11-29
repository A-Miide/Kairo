'use strict';
// The worship pack: built from songs, written and read back, a known song found from noisy words, and no lyric text inside.
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('./song_pack.js');

const SONGS = [
  { id: 'lrclib:1', title: 'Mercy Said No', author: 'CeCe Winans', lines: ['I was just a child when I felt the Savior leading', 'I was drawn to what I could not understand', 'And for the cause of Christ I have spent my days believing', 'Mercy said no', 'I am not gonna let you go', 'I am not gonna let you slip away', 'Sin will never take control'] },
  { id: 'lrclib:2', title: 'Holy Forever', author: 'Chris Tomlin', lines: ['A thousand generations falling down in worship', 'To sing the song of ages to the Lamb', 'And all who have gone before us and all who will believe', 'Your name is the highest', 'Your name is the greatest', 'Your name stands above all'] },
  { id: 'lrclib:3', title: 'Other Song', author: 'X', lines: ['Rivers flow down to the open sea tonight', 'Mountains stand above the valley floor', 'Every morning the sun comes up again'] },
];

test('written and read back, the pack is the same', () => {
  const built = P.build(SONGS, { sample: 1 });
  const back = P.parse(P.serialize(built));
  for (const k of ['hashes', 'weights', 'offsets', 'postings', 'lineSong', 'lineTotal', 'lineWords']) assert.deepEqual(Array.from(back[k]), Array.from(built[k]), k);
  assert.deepEqual(back.songs, built.songs);
});

test('a song is found from a few noisy words, and the right one', () => {
  const id = new P.PackIdentifier(P.parse(P.serialize(P.build(SONGS, { sample: 1 }))));
  id.feed('a thousand generations falling down in worship', 1000);
  const m = id.feed('to sing the song of ages to the lamb', 5000);
  assert.equal(m[0] && m[0].title, 'Holy Forever');
  assert.equal(m[0].song.author, 'Chris Tomlin');
});

test('the file holds titles and numbers but none of the words of a song', () => {
  const text = Buffer.from(P.serialize(P.build(SONGS, { sample: 1 }))).toString('latin1').toLowerCase();
  for (const phrase of ['thousand generations', 'falling down in worship', 'slip away', 'open sea tonight', 'drawn to what i could not']) assert.ok(!text.includes(phrase), phrase);
  assert.ok(text.includes('holy forever'), 'the title is there');
});

test('a different pack version is refused', () => {
  const buf = P.serialize(P.build(SONGS, { sample: 1 }));
  const hl = new DataView(buf).getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl)));
  head.version = 1;
  const bytes = new TextEncoder().encode(JSON.stringify(head));
  const bad = new Uint8Array(buf.slice(0)); // same length only when the version digit is the same width
  bad.set(bytes.slice(0, hl), 4);
  assert.throws(() => P.parse(bad.buffer), /version/);
});
