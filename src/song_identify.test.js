'use strict';
// Which song is being sung: heard words, noisy as a speech model writes sung words, matched against the hymn bank.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { SongIdentifier } = require('./song_identify.js');

const songs = JSON.parse(fs.readFileSync(path.join(__dirname, 'hymn-bank.json'), 'utf8'));
const clean = (l) => String(l).replace(/\*\s*/g, '').replace(/�/g, "'");

function rng(seed) { let s = seed; return () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296; }
// A word lost, a letter lost, a letter wrong: about a quarter of the words are damaged.
function noisy(text, rnd) {
  const out = [];
  for (const w of text.split(/\s+/)) {
    const r = rnd();
    if (r < 0.10) continue;
    const i = 1 + Math.floor(rnd() * Math.max(1, w.length - 2));
    if (r < 0.18 && w.length > 3) { out.push(w.slice(0, i) + w.slice(i + 1)); continue; }
    if (r < 0.24 && w.length > 4) { out.push(w.slice(0, i) + 'x' + w.slice(i + 1)); continue; }
    out.push(w);
  }
  return out.join(' ');
}

test('sung lines, noisy, find their hymn within four lines', () => {
  const rnd = rng(7);
  const id = new SongIdentifier(songs);
  let total = 0, right = 0, wrong = 0;
  for (let k = 0; k < 150; k++) {
    const s = songs[Math.floor(rnd() * songs.length)];
    const lines = s.blocks.flatMap((b) => b.lines || []).map(clean).filter((l) => l.split(' ').length >= 4);
    if (lines.length < 4) continue;
    const start = Math.floor(rnd() * (lines.length - 3));
    id.reset(); total++;
    let offered = null;
    for (let j = 0; j < 4 && !offered; j++) {
      const m = id.feed(noisy(lines[start + j], rnd), (j + 1) * 3500);
      if (m.length) offered = m;
    }
    if (!offered) continue;
    if (offered.some((x) => x.id === s.id || x.title === s.title)) right++; else wrong++;
  }
  assert.ok(right / total >= 0.95, `found ${right} of ${total}`);
  assert.ok(wrong <= 3, `${wrong} wrong offers`);
});

test('a sermon\'s ordinary speech does not offer songs', () => {
  const dir = path.join(__dirname, '..', 'eval', 'fixtures');
  const files = fs.readdirSync(dir).filter((f) => /^(enough|oyedepo|shiloh|church-service-1|yt-)/.test(f)).slice(0, 8);
  const id = new SongIdentifier(songs);
  let lines = 0, offers = 0;
  for (const f of files) {
    const d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    id.reset();
    let now = 0;
    for (const c of d.transcript || []) { now += 4000; lines++; if (id.feed(c.text, now).length) offers++; }
  }
  assert.ok(lines > 1000, 'the sermons are there');
  assert.ok(offers / lines <= 0.01, `${offers} offers in ${lines} lines`);
});

test('a short everyday phrase that is also a lyric line is not enough', () => {
  const id = new SongIdentifier(songs);
  for (const said of ['in the name of Jesus Christ', 'come quickly', 'thank you Jesus']) {
    assert.deepEqual(id.feed(said, 1000), [], said);
    id.reset();
  }
});

test('any script works: a song in Yoruba and one in Spanish are found from slightly damaged lines', () => {
  const lib = [
    { id: 'yo1', title: 'Mo yin O', blocks: [{ label: 'V', lines: ['Mo yin ọ Jehovah, ọba ogo', 'Ìwọ ni mo gbẹkẹ̀lé ní gbogbo ọjọ́', 'Oluwa mi, ìwọ ni mo fẹ́ràn'] }] },
    { id: 'es1', title: 'Grande es tu fidelidad', blocks: [{ label: 'V', lines: ['Grande es tu fidelidad oh Dios mi Padre', 'No hay sombra de variación en ti', 'Tu compasión nunca falla'] }] },
    { id: 'en1', title: 'Other', blocks: [{ label: 'V', lines: ['Another song entirely about rivers', 'And mountains and the open sea'] }] },
  ];
  const id = new SongIdentifier(lib);
  id.feed('mo yin o jehovah oba ogo', 1000);
  assert.equal(id.feed('iwo ni mo gbekele ni gbogbo ojo', 5000)[0]?.id, 'yo1');
  id.reset();
  id.feed('grande es tu fidelidad oh dios', 1000);
  assert.equal(id.feed('no hay sombra de variacion en ti', 5000)[0]?.id, 'es1');
});

test('evidence fades: lines heard long apart do not add up', () => {
  const id = new SongIdentifier(songs);
  const s = songs.find((x) => x.blocks.flatMap((b) => b.lines).length >= 6);
  const lines = s.blocks.flatMap((b) => b.lines).map(clean).filter((l) => l.split(' ').length >= 4);
  id.feed(lines[0], 1000);
  assert.deepEqual(id.feed(lines[1], 1000 + 5 * 60 * 1000).filter((m) => m.lines >= 2), []);
});

test('variants of a title are one title', () => {
  const n = require('./song_identify.js').normTitle;
  for (const v of ['Mercy Said No (Dedicated To Ronald)', 'CeCe Winans: Mercy Said No', 'Mercy Said No [Trax]', 'Mercy Said No - Live', 'MERCY SAID NO']) assert.equal(n(v), 'mercy said no', v);
  assert.notEqual(n('This Is Amazing Grace'), n('Amazing Grace'));
});

test('one variant of a song is offered, not each copy in the library', () => {
  const song = (id, title) => ({ id, title, blocks: [{ label: '', lines: ['Mercy said no to the enemy tonight', 'I am not gonna let you slip away from here', 'sin will never take control of me again'] }] });
  const id = new SongIdentifier([song('a', 'Mercy Said No'), song('b', 'Mercy Said No [Trax]'), song('c', 'Mercy Said No (Live)')]);
  id.feed('mercy said no to the enemy tonight', 1000);
  const m = id.feed('i am not gonna let you slip away from here', 5000);
  assert.equal(m.length, 1);
});

test('titles are shown clean: no artist, hashtags or version marks', () => {
  const c = require('./song_identify.js').cleanTitle;
  assert.equal(c('chris tomlin holy forever', 'Chris Tomlin'), 'Holy Forever');
  assert.equal(c('HOLY FOREVER | Chris Tomlin #worship', 'Chris Tomlin'), 'Holy Forever');
  assert.equal(c('Mercy Said No (Dedicated To Ronald)', 'CeCe Winans'), 'Mercy Said No (Dedicated To Ronald)'.replace(' (Dedicated To Ronald)', ''));
  assert.equal(c('CeCe Winans: Mercy Said No', 'marquisj89'), 'Mercy Said No');
  assert.equal(c('Mercy Said No - Live', 'x'), 'Mercy Said No');
  assert.equal(c('Holy Forever feat. Jenn & Brian Johnson', 'Bethel Music'), 'Holy Forever');
  assert.equal(c('Holy Forever - Bethel Music, Jenn Johnson', 'Bethel Music'), 'Holy Forever');
  assert.equal(c('Holy Forever (Español)', 'x'), 'Holy Forever');
  assert.equal(c('Way Maker', 'Sinach'), 'Way Maker');
  assert.equal(c('Oceans (Where Feet May Fail)', 'Hillsong United'), 'Oceans (Where Feet May Fail)');
});

test('the same song under two titles is one card, named by the shorter', () => {
  const lines = ['Mercy said no to the enemy tonight', 'I am not gonna let you slip away from here', 'sin will never take control of me again'];
  const song = (id, title) => ({ id, title, blocks: [{ label: '', lines }] });
  const id = new SongIdentifier([song('a', 'Holy Forever - Bethel Music, Jenn Johnson'), song('b', 'Holy Forever')]);
  id.feed(lines[0], 1000);
  const m = id.feed(lines[1], 5000);
  assert.equal(m.length, 1);
  assert.equal(m[0].title, 'Holy Forever');
});

test('a title and artist filed the wrong way round are put right, only on the evidence of the lyrics', () => {
  const { orientTitle } = require('./song_identify.js');
  const lyrics = 'I speak Jesus\nOver my family\nI speak Jesus\nOver my mind\nIn Jesus name';
  assert.deepEqual(orientTitle('Charity Gayle', 'I Speak Jesus', lyrics), { title: 'I Speak Jesus', artist: 'Charity Gayle' });
  assert.deepEqual(orientTitle('I Speak Jesus', 'Charity Gayle', lyrics), { title: 'I Speak Jesus', artist: 'Charity Gayle' });
  // neither is sung (a medley): left alone
  assert.deepEqual(orientTitle('Hallelujah Challenge Praise Medley', 'Nathaniel Bassey', lyrics), { title: 'Hallelujah Challenge Praise Medley', artist: 'Nathaniel Bassey' });
  // a featured artist after the first name is not mistaken for it
  assert.deepEqual(orientTitle('Glorious', 'Macklemore feat. Skylar Grey', 'Glorious glorious'), { title: 'Glorious', artist: 'Macklemore feat. Skylar Grey' });
});

test('a medley or a whole service is not a song; a live version of one song is', () => {
  const { looksLikeService } = require('./song_identify.js');
  assert.equal(looksLikeService('Nathaniel Bassey Hallelujah Challenge Praise Medley', 'a\nb'), true);
  for (const t of ['JESUS IYE - NATHANIEL BASSEY #hallelujahchallenge', 'Ese (Thank You) | #HallelujahChallenge #ese', 'Halleluyah Challenge Day 3']) assert.equal(looksLikeService(t, 'a'), true, t);
  assert.equal(looksLikeService('Olowogbogboro', 'a', 'Hallelujah Challenge'), true, 'by the artist or album');
  assert.equal(looksLikeService('Hallelujah', 'a', 'Nathaniel Bassey'), false);
  assert.equal(looksLikeService('Worship Rise/Reckless Love Medley (Live)', 'a'), true);
  assert.equal(looksLikeService('Praise Break', 'a'), true);
  assert.equal(looksLikeService('King Of Kings (Live at Hillsong Conference)', 'a\nb\nc'), false);
  assert.equal(looksLikeService('We Cry Holy (Spontaneous) (Live)', 'a'), false);
  assert.equal(looksLikeService('Joy of the Lord', Array.from({ length: 134 }, (_, i) => `line ${i}`).join('\n')), false, 'long, but one song');
  assert.equal(looksLikeService('Untitled', Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n')), true, 'a whole service of words');
});
