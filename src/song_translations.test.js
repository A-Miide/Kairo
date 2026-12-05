// English under native-language songs: line alignment by hash, mixed lines, a missing song, an edited line, the loader.
// The songs here are made-up lines, not real lyrics. Plain node:test, no server.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const T = require('./song_translations.js');

const LINES = ['Ọlọrun mi, o tobi', 'A yin ọ lógo', 'Hallelujah, hallelujah', 'A yin ọ lógo'];
const file = (extra = {}) => ({ format: 1, version: 3, songs: { 111: { l: 'yo', t: [[T.hashLine(LINES[0]), 'My God, you are great'], [T.hashLine(LINES[1]), 'We praise you with glory']] } }, a: { 222: '111' }, ...extra });
const store = () => T.parse(file());

test('a line is compared by its words, not its case, punctuation or spacing', () => {
  assert.equal(T.hashLine('A yin ọ lógo'), T.hashLine('  a YIN ọ lógo!! '));
  assert.notEqual(T.hashLine('A yin ọ lógo'), T.hashLine('A yin ọ lógo o'));
});

test('English lines are found for the lines of the song, repeats sharing one', () => {
  const sub = T.englishFor(store(), 'lrclib:111', LINES);
  assert.deepEqual(sub, ['My God, you are great', 'We praise you with glory', '', 'We praise you with glory']);
});

test('a line that was already English has no entry and shows none', () => {
  const sub = T.englishFor(store(), '111', LINES);
  assert.equal(sub[2], '');
  assert.equal(T.interleave(LINES.slice(2, 3), sub.slice(2, 3)), 'Hallelujah, hallelujah');
});

test('a song the file does not hold gets nothing, as before', () => {
  assert.equal(T.englishFor(store(), 'lrclib:999', LINES), null);
  assert.equal(T.englishFor(null, '111', LINES), null);
  assert.equal(T.englishFor(store(), '111', ['Words of another song', 'Nothing alike here']), null);
});

test('an edited line loses its English; the others keep theirs', () => {
  const edited = ['Ọlọrun mi, o tobi pupọ', 'A yin ọ lógo', 'Hallelujah, hallelujah'];
  const sub = T.englishFor(store(), '111', edited);
  assert.deepEqual(sub, ['', 'We praise you with glory', '']);
});

test('a copy of a song under another id shares its English', () => {
  assert.deepEqual(T.englishFor(store(), 'lrclib:222', LINES.slice(0, 2)), ['My God, you are great', 'We praise you with glory']);
});

test('the shown text puts each English line under its own, marked', () => {
  const text = T.interleave(LINES.slice(0, 2), ['My God, you are great', '']);
  assert.equal(text, `${LINES[0]}\n${T.MARK}My God, you are great\n${LINES[1]}`);
  assert.deepEqual(T.splitLines(text).map((l) => l.sub), [false, true, false]);
  assert.equal(T.stripMarks(text), `${LINES[0]}\nMy God, you are great\n${LINES[1]}`);
  assert.equal(T.interleave(LINES, null), LINES.join('\n'));
});

test('the English is drawn smaller, and a stray < in it cannot become markup', () => {
  const html = T.subHtml(`one\n${T.MARK}two <b>`);
  assert.match(html, /class="kairo-sub"[^>]*>two &lt;b&gt;</);
  assert.ok(!html.includes('<b>'));
});

test('a file in another format, or without songs, is refused', () => {
  assert.throws(() => T.parse({ format: 2, songs: {} }));
  assert.throws(() => T.parse('{"format":1}'));
});

function serve(body, manifest) {
  const bytes = Buffer.from(body);
  const answer = (b) => ({ ok: true, json: async () => JSON.parse(b.toString()), arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) });
  return async (url) => (url.endsWith('manifest.json') ? answer(Buffer.from(JSON.stringify(manifest(bytes)))) : url.endsWith('translations.json') ? answer(bytes) : { ok: false });
}
const sum = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('the loader reads the file once its checksum matches the manifest', async () => {
  T._reset();
  const got = await T.load(serve(JSON.stringify(file()), (b) => ({ format: 1, sha256: sum(b) })));
  assert.equal(got.version, 3);
  assert.equal(T.store(), got);
  let heard = 0;
  T.onLoaded(() => heard++);
  assert.equal(heard, 1);
});

test('the loader refuses a file that does not match its checksum', async () => {
  T._reset();
  assert.equal(await T.load(serve(JSON.stringify(file()), () => ({ format: 1, sha256: '0'.repeat(64) }))), null);
  assert.equal(T.store(), null);
});

test('with no file shipped the loader finds nothing and nothing changes', async () => {
  T._reset();
  assert.equal(await T.load(async () => ({ ok: false })), null);
  assert.equal(await T.load(async () => { throw new Error('offline'); }), null);
});

test('tagging keeps the id on the first block only for a song the file holds', async () => {
  T._reset();
  await T.load(serve(JSON.stringify(file()), (b) => ({ format: 1, sha256: sum(b) })));
  const held = await T.tag([{ label: '', lines: ['a'] }, { label: '', lines: ['b'] }], 'lrclib:111');
  assert.equal(held[0].transId, '111');
  assert.equal(held[1].transId, undefined);
  const other = await T.tag([{ label: '', lines: ['a'] }], 'lrclib:5');
  assert.equal(other[0].transId, undefined);
  assert.equal(T.transIdOf({ blocks: held }), '111');
});
