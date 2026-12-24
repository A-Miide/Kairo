// A chorus sung again: the follower goes back to its opening, in the same part or another, on a misheard first line, and to the
// slide that shows the line. The words are heard as the speech engine gives them, a few at a time.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { LyricsFollower, tokenizeKeys } = require('./lyrics_follow.js');

const V1 = { label: 'Verse 1', lines: ['Amazing grace! how sweet the sound', 'That saved a wretch like me!', 'I once was lost, but now am found,', 'Was blind, but now I see.'] };
const CHORUS = { label: 'Chorus', lines: ['What can wash away my sin?', 'Nothing but the blood of Jesus;', 'What can make me whole again?', 'Nothing but the blood of Jesus.', 'Oh! precious is the flow'] };
const V2 = { label: 'Verse 2', lines: ['Through many dangers, toils and snares,', 'I have already come;'] };

function sing(blocks, from) {
  const moves = [];
  const f = new LyricsFollower({ title: 'x', blocks }, {
    onAdvance: (e) => moves.push(['to', blocks[e.toBlockIdx].label, e.line, e.reason]), onBack: (e) => moves.push(['back', blocks[e.blockIdx].label, e.line, e.reason]),
  });
  let now = 1000;
  f.resync(from, now);
  const hear = (text) => {
    const w = text.split(' ');
    for (let n = 2; n <= w.length; n++) { now += 400; f.ingest(w.slice(0, n).join(' '), { now }); }
    now += 700;
    f.ingest(text, { now, isFinal: true });
  };
  return { moves, hear, f };
}
const throughChorus = (s) => { s.hear('what can wash away my sin'); s.hear('nothing but the blood of jesus'); s.hear('what can make me whole again'); s.hear('oh precious is the flow'); };

test('the chorus again, when the song has it once: back to its first line', () => {
  const s = sing([V1, CHORUS, V2], 1);
  throughChorus(s);
  assert.deepEqual(s.moves, []);
  s.hear('what can wash a way my scene');
  assert.equal(s.moves.length, 1);
  assert.deepEqual(s.moves[0].slice(0, 2), ['back', 'Chorus']);
  assert.match(s.moves[0][2], /^whatcanwash/);
});
test('after going back it goes forward again', () => {
  const s = sing([V1, CHORUS, V2], 1);
  throughChorus(s);
  throughChorus(s);
  s.hear('through many dangers toils and snares');
  assert.deepEqual(s.moves.map((m) => m.slice(0, 2)), [['back', 'Chorus'], ['to', 'Verse 2']]);
});
test('back to an earlier verse from the end of the chorus', () => {
  const s = sing([V1, CHORUS, V2], 1);
  throughChorus(s);
  s.hear('amazing race how sweet the sound');
  assert.deepEqual(s.moves.map((m) => m.slice(0, 2)), [['to', 'Verse 1']]);
});
test('talk and prayer after the chorus move nothing', () => {
  const s = sing([V1, CHORUS, V2], 1);
  throughChorus(s);
  for (const t of ['come on lift your hands and sing it again', 'father we thank you for what you have done', 'one more time somebody help me sing', 'oh yes lord thank you jesus']) s.hear(t);
  assert.deepEqual(s.moves, []);
});
test('lines that start alike: the first words mean the one that comes next, not a later one', () => {
  const s = sing([V1, CHORUS, V2], 1);
  let now = 5000;
  for (const t of ['what can', 'what can wash']) { now += 400; s.f.ingest(t, { now }); }
  assert.ok(s.f.nextLine - 1 <= 4, 'still on the first line of the chorus');
  assert.equal(s.f.lines[s.f.nextLine - 1].s.startsWith('whatcanwash'), true);
});

const REPRISE = { label: 'Verse 3', lines: ['And what can wash away my sin?', 'Nothing but the blood of Jesus, only His blood'] };
test('two openings of nearly the same words do not hold each other up: the nearest is meant', () => {
  const V4 = { label: 'Verse 4', lines: ['When we have been there ten thousand years', 'Bright shining as the sun'] };
  const s = sing([V1, CHORUS, V2, V4, REPRISE], 1);
  throughChorus(s);
  s.hear('what can wash away my sin');
  assert.deepEqual(s.moves.map((m) => m.slice(0, 2)), [['back', 'Chorus']]);
});
test('two words do not pass over a line of the section being sung', () => {
  const s = sing([V1, { label: 'Chorus', lines: ['The Lion of Judah, who conquered the grave', "He is David's root and the Lamb", 'Who died to ransom the slave'] }], 1);
  s.hear('the lion of judah');
  let now = 9000;
  for (const t of ['who', 'who died']) { now += 400; s.f.ingest(t, { now }); }
  assert.match(s.f.lines[s.f.nextLine - 1].s, /lion/);
});
test('a later slide of a part put up by hand is followed from its own line', () => {
  const s = sing([V1, CHORUS, V2], 1);
  s.f.resync(1, 2000, s.f.lines[8].s);
  assert.equal(s.f.nextLine, 8);
});
test('what the leader says between lines does not open a section that has it as an aside', () => {
  const s = sing([V1, CHORUS, V2, { label: 'Verse 3', lines: ['When we have been there ten thousand years'] }, { label: 'Tag', lines: ['(One more time) You are holy, holy', 'Worthy is the Lamb'] }], 1);
  throughChorus(s);
  s.hear('one more time');
  assert.deepEqual(s.moves, []);
});
test('words that fit another line of the song better are no reason to go on to a section only like them', () => {
  const chorus = { label: 'Chorus', lines: ['Is anyone ready? Is anyone near?', 'Who came to gather the lost'] }, tag = { label: 'Tag', lines: ['Is He ready? Is He ready?', 'He is ready, He is'] };
  const { f } = sing([chorus, tag], 0);
  const wins = f._windows(tokenizeKeys('is anyone ready'));
  const ranked = f._rank(0, f.lines.length - 1, wins), of = (block) => ({ a: ranked.find((r) => f.lines[f._pickOcc(r.t, 0, f.lines.length - 1)].blockIdx === block) });
  assert.equal(f._betterElsewhere(wins, of(1)), true, 'the tag is like it, the chorus is it');
  assert.equal(f._betterElsewhere(wins, of(0)), false);
});

const HYMN = { label: 'Verse 1', lines: ['Rock of Ages, cleft for me', 'Let me hide myself in Thee', 'Let the water and the blood', 'From Thy wounded side which flowed', 'Be of sin the double cure', 'Save from wrath and make me pure'] };
const throughHymn = (s) => { for (const l of ['rock of ages cleft for me', 'let me hide myself in thee', 'let the water and the blood', 'from thy wounded side which flowed']) s.hear(l); };
test('a line in the middle of the section, sung again: three words of it that no other line has', () => {
  const s = sing([HYMN, V2], 0);
  throughHymn(s);
  s.hear('yes lord hide myself in');
  assert.deepEqual(s.moves.map((m) => m.slice(0, 2)), [['back', 'Verse 1']]);
  assert.match(s.moves[0][2], /hidmyself/);
});
test('two words of an earlier line are not enough to go back', () => {
  const s = sing([HYMN, V2], 0);
  throughHymn(s);
  s.hear('oh the blood');
  s.hear('hide myself');
  assert.deepEqual(s.moves, []);
});
test('three words that several earlier lines have say nothing about which', () => {
  const s = sing([{ label: 'Verse 1', lines: ['We lift Your name above the storm', 'We lift Your name across the land', 'Every river knows Your voice', 'Mountains tremble at Your word'] }, V2], 0);
  for (const l of ['we lift your name above the storm', 'we lift your name across the land', 'every river knows your voice', 'mountains tremble at your word']) s.hear(l);
  s.hear('lift your name');
  assert.deepEqual(s.moves, []);
});
