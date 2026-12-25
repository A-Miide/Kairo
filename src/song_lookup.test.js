'use strict';
// A sung song the library lacks: found online by its repeated hook, checked against what was heard, offered only if it is worship.
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('./song_lookup.js');

const LYRICS = [
  'I was just a child when I felt the Savior leading', 'I was drawn to what I could not understand',
  'And for the cause of Christ I have spent my days believing', 'That what he would have me be is who I am',
  'Mercy said no', 'I am not gonna let you go', 'I am not gonna let you slip away', 'Mercy said no', 'Sin will never take control',
  'Oh Lord your grace is enough', 'Glory to God the King',
].join('\n');
const SUNG = [
  'his mercy said no', 'his mercy said no', 'I was just a child', 'when I felt my Savior leading', 'I was drawn to what I could not',
  'understand', 'and for the cause of Christ I have spent my days believing', 'mercy said no', 'I am not gonna let you go', 'Lord your grace',
];
const reply = (over = {}) => [{ id: 1, trackName: 'Mercy Said No', artistName: 'CeCe Winans', plainLyrics: LYRICS, instrumental: false, ...over }];

function run(opts = {}) {
  const asked = [], offers = [];
  const lookup = new L.SongLookup({
    fetchJson: async (u) => { asked.push(decodeURIComponent(u.split('q=')[1])); return opts.reply || reply(); },
    onOffer: (o) => offers.push(o),
    enabled: opts.enabled,
    libraryMatched: opts.libraryMatched,
    inLibrary: opts.inLibrary,
    config: { gapMs: 0 },
  });
  return { lookup, asked, offers };
}
async function sing(lookup, lines, singing = true, start = 0) {
  let t = start;
  for (const l of lines) { t += 4000; await lookup.hear(l, { singing, now: t }); }
}

test('hooks: the repeated phrase, with filler trimmed, and never a church-wide saying', () => {
  assert.deepEqual(L.hooks(['his mercy said no', 'mercy said no', 'thank you', 'thank you'], 3), ['mercy said no']);
  assert.deepEqual(L.hooks(['one line only here', 'another different line'], 3), []);
});

test('worship words are counted once each', () => {
  assert.equal(L.worshipWords('Lord Lord Lord, praise God'), 3);
  assert.equal(L.worshipWords('baby baby tonight'), 0);
});

test('candidates: vocal tracks with lyrics, one per song', () => {
  const r = [{ id: 1, trackName: 'A', artistName: 'X', plainLyrics: 'l' }, { id: 2, trackName: 'a', artistName: 'x', plainLyrics: 'l' },
    { id: 3, trackName: 'B', artistName: 'Y', plainLyrics: null }, { id: 4, trackName: 'C', artistName: 'Z', plainLyrics: 'l', instrumental: true }];
  assert.deepEqual(L.candidates(r, 8).map((c) => c.title), ['A']);
});

test('singing a worship song the library lacks offers it, once', async () => {
  const { lookup, asked, offers } = run();
  await sing(lookup, SUNG);
  assert.equal(offers.length, 1);
  assert.equal(offers[0].title, 'Mercy Said No');
  assert.equal(offers[0].artist, 'CeCe Winans');
  assert.ok(asked.includes('mercy said no'));
  await sing(lookup, SUNG, true, 100000);
  assert.equal(offers.length, 1, 'not offered again');
});

test('nothing is searched when it is off, when the library matched, or when nobody is singing', async () => {
  for (const [name, o, singing] of [['off', { enabled: () => false }, true], ['library match', { libraryMatched: () => true }, true], ['not singing', {}, false]]) {
    const { lookup, asked } = run(o);
    await sing(lookup, SUNG, singing);
    assert.equal(asked.length, 0, name);
  }
});

test('speech that is not worship is never searched', async () => {
  const { lookup, asked } = run();
  await sing(lookup, ['baby baby tonight', 'baby baby tonight', 'dancing in the street', 'dancing in the street', 'tonight tonight tonight'].concat(SUNG.slice(0, 0)));
  assert.equal(asked.length, 0);
});

test('a secular song with the same hook is dropped even if the words match', async () => {
  const secular = 'Mercy said no\nI am not gonna let you go\nmercy said no\nbaby baby tonight\nbaby baby tonight\nwe dance all night\nwe dance all night';
  const { lookup, offers } = run({ reply: reply({ plainLyrics: secular }) });
  await sing(lookup, SUNG);
  assert.equal(offers.length, 0);
});

test('a result whose lyrics were not what was sung is dropped', async () => {
  const other = 'Mercy said no\nglory glory glory to the Lord\nholy holy holy is God\nthe king of kings is Jesus';
  const { lookup, offers } = run({ reply: reply({ plainLyrics: other }) });
  await sing(lookup, SUNG);
  assert.equal(offers.length, 0);
});

test('a song already in the library or playlist is not offered', async () => {
  const { lookup, offers } = run({ inLibrary: (t) => t === 'Mercy Said No' });
  await sing(lookup, SUNG);
  assert.equal(offers.length, 0);
});

test('what was heard just before the singing check came on still counts', async () => {
  const { lookup, offers } = run();
  await sing(lookup, SUNG.slice(0, 8), false);          // sung, but the check was late
  await sing(lookup, SUNG.slice(8).concat(['mercy said no', 'Lord your grace is enough', 'I am not gonna let you slip away']), true, 40000);   // now it says singing, and goes on
  assert.equal(offers.length, 1);
});

test('lyrics become blocks at the blank lines', () => {
  assert.deepEqual(L.lyricsToBlocks('a\nb\n\n\nc\r\nd\n'), [{ label: '', lines: ['a', 'b'] }, { label: '', lines: ['c', 'd'] }]);
  assert.deepEqual(L.lyricsToBlocks(''), []);
});

test('a typed title: worship results only, best first', async () => {
  const secular = { id: 9, trackName: 'Mercy Said No (club mix)', artistName: 'DJ X', plainLyrics: 'baby baby tonight\ndance all night\nbaby baby tonight' };
  const got = await L.searchTitle(async () => [secular].concat(reply()), 'mercy said no');
  assert.deepEqual(got.map((c) => `${c.title} / ${c.author}`), ['Mercy Said No / CeCe Winans']);
});

test('the same lyrics filed under several artists are one result', () => {
  const r = [{ id: 1, trackName: 'Mercy Said No', artistName: 'CeCe Winans', plainLyrics: 'Mercy said no\nI am not gonna let you go' },
    { id: 2, trackName: 'Mercy Said No', artistName: 'Greg Long', plainLyrics: 'Mercy said no\nI am not gonna let you go' },
    { id: 3, trackName: 'Another Song', artistName: 'X', plainLyrics: 'Different words entirely' }];
  assert.deepEqual(L.candidates(r, 8).map((c) => c.author), ['CeCe Winans', 'X']);
});

test('variants of one song are one result: live, remix, label prefix, dedication', () => {
  const mk = (id, name, artist, l) => ({ id, trackName: name, artistName: artist, plainLyrics: l });
  const r = [mk(1, 'Mercy Said No', 'CeCe Winans', 'a'), mk(2, 'Mercy Said No (Dedicated To Ronald)', 'CeCe Winans', 'b'), mk(3, 'CeCe Winans: Mercy Said No', 'x', 'c'),
    mk(4, 'Mercy Said No [Trax]', 'y', 'd'), mk(5, 'Mercy Said No - Live', 'z', 'e'), mk(6, 'Another', 'q', 'f')];
  assert.deepEqual(L.candidates(r, 8).map((c) => c.title), ['Mercy Said No', 'Another']);
});

test('the preview skips echo lines', () => {
  assert.equal(L.previewLines('(Holy)\n(Holy)\nA thousand generations falling down in worship\nTo sing the song of ages to the Lamb'), 'A thousand generations falling down in worship / To sing the song of ages to the Lamb');
  assert.equal(L.previewLines('Ooh\nMmm'), 'Ooh / Mmm');
});

test('worship words are read in other languages too', () => {
  assert.ok(L.worshipWords('Dios santo, Jesus es el Señor y la gloria es tuya') >= 3);
  assert.ok(L.worshipWords('Oluwa mi, Jesu, ogo ni fun O, Olorun') >= 3);
  assert.ok(L.worshipWords('Seigneur Jésus, gloire à Dieu, alléluia') >= 3);
});

test('lyrics with a stanza sung again get a Chorus and numbered Verses; with no repeat they are left unnamed', () => {
  const v1 = 'I walked a road\nI walked it long', v2 = 'The night came down\nThe night was cold', ch = 'Holy forever\nHoly forever', v3 = 'The morning broke\nThe morning came';
  const named = L.lyricsToBlocks([v1, ch, v2, ch, v3, ch].join('\n\n'));
  assert.deepEqual(named.map((b) => b.label), ['Verse 1', 'Chorus', 'Verse 2', 'Chorus', 'Verse 3', 'Chorus']);
  // sung again with a word changed: still the same chorus
  assert.deepEqual(L.lyricsToBlocks([v1, 'Holy forever and ever\nHoly forever', v2, 'Holy forever and ever more\nHoly forever'].join('\n\n')).map((b) => b.label), ['Verse 1', 'Chorus', 'Verse 2', 'Chorus']);
  assert.deepEqual(L.lyricsToBlocks([v1, v2, v3].join('\n\n')).map((b) => b.label), ['', '', ''], 'nothing repeated: no names');
});

test('the lyrics site is asked once per question, and a 429 pauses asking for as long as it says', async () => {
  let t = 0, calls = 0, status = 200, retry = null;
  const raw = async (url) => { calls++; return { status, ok: status === 200, headers: { get: (h) => (h === 'retry-after' ? retry : null) }, json: async () => ({ url }) }; };
  const get = L.lyricsFetcher(raw, { now: () => t });
  assert.deepEqual(await get('a'), { url: 'a' });
  assert.deepEqual(await get('a'), { url: 'a' });
  assert.equal(calls, 1, 'the same search again sends nothing');

  status = 429; retry = '5';
  await assert.rejects(get('b'), (e) => e.busy === true);
  status = 200;
  t = 4000;
  await assert.rejects(get('c'), (e) => e.busy === true);
  assert.equal(calls, 2, 'nothing is sent while paused');
  assert.deepEqual(await get('a'), { url: 'a' }, 'a kept answer still comes back while paused');
  t = 5001;
  assert.deepEqual(await get('c'), { url: 'c' });

  status = 429; retry = null;
  await assert.rejects(get('d'), (e) => e.busy === true);
  status = 200;
  t += 19000;
  await assert.rejects(get('d'), (e) => e.busy === true);
  t += 1001;
  assert.deepEqual(await get('d'), { url: 'd' }, 'with no Retry-After the pause is short');
});

test('a typed title shows each worship artist\'s own version, and no one else\'s, as the pack says', async () => {
  const row = (id, artistName, plainLyrics) => ({ id, trackName: 'Omemma', artistName, plainLyrics });
  const reply = [row(1, 'Judikay', 'Omemma omemma\nOnye oma'), row(2, 'Chandler Moore', 'Another line\nOf Omemma here'), row(3, 'Some Pop Group', 'Lord Jesus glory\nGod of grace')];
  const asked = [];
  L.setPackCheck(async (songs) => { asked.push(...songs); return new Set(songs.filter((s) => s.author !== 'Some Pop Group').map((s) => s.id)); });
  try {
    assert.deepEqual((await L.searchTitle(async () => reply, 'omemma')).map((c) => c.author), ['Judikay', 'Chandler Moore']);
    assert.equal(asked[0].author, 'Judikay', 'the pack is told who sings it');
    L.setPackCheck(async () => null);
    assert.deepEqual((await L.searchTitle(async () => reply, 'omemma')).map((c) => c.author), ['Some Pop Group'], 'no pack: only the words can say');
  } finally { L.setPackCheck(null); }
});

test('lyrics typed as one paragraph are given lines, and lyrics with lines keep them', () => {
  const para = 'Chorus: The river runs to the sea (echoed) So I could walk by its side. The morning came for me, and the evening too / The lamp is lit! '
    + 'And when the night is long and the road is far and the hills are steep and no one is near I will keep on walking home';
  const lines = L.withLines(para).split('\n');
  assert.ok(lines.length >= 5 && lines.every((l) => l.length <= 90), JSON.stringify(lines));
  assert.equal(lines.join(' '), para.replace(' / ', ' '), 'no word is lost');
  assert.ok(L.previewLines(para).length <= 183);
  assert.equal(L.lyricsToBlocks(para)[0].lines.length, lines.length);
  const kept = 'A line sung as it is, with a comma. And a stop\nAnother\n\nA second verse';
  assert.equal(L.withLines(kept), kept);
});

test('someone waiting for a song’s words sits out a refusal, and the words are kept on the computer', async () => {
  let t = 0, calls = 0, refuse = 2;
  const kept = new Map(), store = { get: async (u) => kept.get(u), set: async (u, j) => { kept.set(u, j); } };
  const raw = async (url) => { calls++; const no = refuse-- > 0; return { status: no ? 429 : 200, ok: !no, headers: { get: () => '1' }, json: async () => ({ url }) }; };
  const make = () => L.lyricsFetcher(raw, { now: () => t, sleep: async (ms) => { t += ms; }, store });
  const url = 'https://lyrics.example/api/get/7';
  assert.deepEqual(await make()(url, { wait: true }), { url });
  assert.equal(calls, 3, 'refused twice, then answered');
  assert.deepEqual(await make()(url), { url }, 'after a restart');
  assert.equal(calls, 3, 'and nothing was sent');

  await make()('https://lyrics.example/api/search?q=a');
  assert.equal(kept.size, 1, 'a search is not kept: new songs come out');
  refuse = 99;
  await assert.rejects(make()('https://lyrics.example/api/get/8', { wait: true }), (e) => e.busy === true, 'it gives up in the end');
});

test('a title search that need not guess from single words sends one request', async () => {
  let calls = 0;
  await L.searchTitle(async () => { calls++; return []; }, 'zion king kadosh', 6, { titleOnly: true });
  assert.equal(calls, 1);
});

test('a song typed with its artist is found though the pack does not know the artist', async () => {
  L.setPackCheck(async () => new Set());
  try {
    const reply = async () => [{ id: 1, trackName: 'Silver Hill', artistName: 'Ann Lee', plainLyrics: 'the river runs\nbeyond the hill' }];
    assert.deepEqual((await L.searchTitle(reply, 'ann lee silver hill')).map((c) => c.title), ['Silver Hill']);
    assert.deepEqual(await L.searchTitle(reply, 'silver hill', 6, { titleOnly: true }), [], 'by its title alone it may be anyone’s');
  } finally { L.setPackCheck(null); }
});
