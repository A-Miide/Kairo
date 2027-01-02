'use strict';
// The next slide of a song goes up while the last words of this one are being sung, and stays up.
const test = require('node:test');
const assert = require('node:assert/strict');
const { LyricsFollower, tokenizeKeys } = require('./lyrics_follow.js');
const { slideEnds } = require('./service_logic.js');

const blocks = [
  { label: 'Verse 1', lines: ['Bring in the boats the storm is near', 'The harbour bell is ringing', 'Carry the lanterns down to shore', 'Until the morning singing'] },
  { label: 'Chorus', lines: ['Safe in the shelter of his hand', 'Held by the keeper of the sea'] },
];
const slides = [
  { blockIndex: 0, lines: blocks[0].lines.slice(0, 2) },
  { blockIndex: 0, lines: blocks[0].lines.slice(2) },
  { blockIndex: 1, lines: blocks[1].lines },
];

function follow() {
  const seen = [];
  const f = new LyricsFollower({ blocks }, {
    onAdvance: (e) => seen.push(`part ${e.toBlockIdx}`),
    onBack: (e) => seen.push(`back ${e.reason}`),
    onEnding: (e) => seen.push(`after slide ${e.slide}: «${heard}»`),
    slideEnds: (lines, lang) => slideEnds(slides, lines, (t) => tokenizeKeys(t, lang).join('')),
  });
  let now = 100000, heard = '';
  f.resync(0, now);
  return {
    f, seen,
    click(block) { now += 1000; f.resync(block, now); },
    sing(line) {
      const w = line.split(' ');
      for (let n = 1; n <= w.length; n++) { now += 450; heard = w.slice(0, n).join(' '); f.ingest(heard, { now, isFinal: false }); }
      now += 400;
      f.ingest(line, { now, isFinal: true });
    },
    hear(text) { now += 300; heard = text; f.ingest(text, { now, isFinal: false }); },
  };
}

test('slides end where their last line does', () => {
  const s = follow();
  assert.deepEqual([...s.f._slideEnds], [[1, 0], [3, 1], [5, 2]]);
});

test('the next slide goes up before the line is sung out, once', () => {
  const s = follow();
  s.sing(blocks[0].lines[0]);
  assert.deepEqual(s.seen, []);
  s.sing(blocks[0].lines[1]);
  assert.equal(s.seen.length, 1);
  assert.match(s.seen[0], /^after slide 0: «The harbour bell/);
  assert.notEqual(s.seen[0], 'after slide 0: «The harbour bell is ringing»', 'before its last word');
});

test('another section is not turned to early: the one sung may come again', () => {
  const s = follow();
  for (const l of blocks[0].lines) s.sing(l);
  assert.equal(s.seen.filter((x) => x.startsWith('after slide 1')).length, 0);
  s.sing(blocks[1].lines[0]);
  assert.ok(s.seen.includes('part 1'));
});

test('words the recogniser takes back do not bring the old slide back', () => {
  const s = follow();
  s.sing(blocks[0].lines[0]);
  s.hear('The harbour bell is');
  s.hear('The harbour bell');
  s.hear('The harbour bell is ringing');
  assert.ok(!s.seen.some((x) => x.startsWith('back')), s.seen.join(' | '));
});

test('the operator going back to the slide keeps it: its ending is let go by', () => {
  const s = follow();
  s.sing(blocks[0].lines[0]);
  s.sing(blocks[0].lines[1]);
  s.seen.length = 0;
  s.click(0);
  s.sing(blocks[0].lines[0]);
  s.sing(blocks[0].lines[1]);
  assert.deepEqual(s.seen.filter((x) => x.startsWith('after')), []);
});
