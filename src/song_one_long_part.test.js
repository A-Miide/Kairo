// A song kept as one long part, saying nearly the same lines again and again: the slides go on line by line, not to a like line far ahead.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { LyricsFollower } = require('./lyrics_follow.js');

const verse = (a) => [`We ${a} beside the silver river`, `We ${a} to bring You all the honour`, `We ${a} to bring You all the wonder`, 'And we will thank You till the morning breaks', 'Yes, we will thank You till the morning breaks'];
const LINES = [...verse('wait'), ...verse('dance'), ...verse('kneel'), 'Shepherd, we bring You all the wonder', 'Lantern, we carry home Your name', ...verse('climb')];
const follow = (said) => {
  const f = new LyricsFollower({ title: 'Silver River', blocks: [{ label: '', lines: LINES }] });
  f.resync(0, 1000);
  said.forEach((text, i) => f.ingest(text, { now: 1000 + i * 2500, isFinal: false }));
  return f.snapshot().lineIdx;
};

test('a like line far ahead is not where the singers are', () => {
  assert.equal(follow(['we wait beside the silver river', 'we wait beside the silver river we wait to bring you all the honour', 'we wait to bring you all the honour we wade to bring you all the wonder', 'we wade to bring you all the wonder and will thank you']), 3);
});
test('a line far ahead that is clearly sung is still followed', () => {
  assert.equal(follow(['we wait beside the silver river', 'lantern we carry home your name']), LINES.indexOf('Lantern, we carry home Your name'));
});
test('the end of the line just sung does not take the slides to a like line further on', () => {
  assert.ok(follow(['we wait beside the silver river', 'we wait beside the silver river we wait to bring', 'we wait beside the silver river we wait to bring you all the wonder', 'river we wade the hills to bring you all the honour']) <= 3);
});
test('a cue in brackets or one word over and over does not take the slides far ahead', () => {
  const lines = [...LINES, '(One more time, sing halle, halle-ay)', 'Halle, halle-ay', 'Hallelujah, hallelujah'];
  for (const said of ['one more one more time one more time', 'hallelujah hallelujah hallelujah hallelujah']) {
    const f = new LyricsFollower({ title: 'Silver River', blocks: [{ label: '', lines }] });
    f.resync(0, 1000);
    f.ingest('we wait beside the silver river', { now: 2000, isFinal: true });
    f.ingest(said, { now: 200000, isFinal: true });
    assert.ok(f.snapshot().lineIdx < 5, said);
  }
});
