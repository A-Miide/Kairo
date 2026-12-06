#!/usr/bin/env node
// Builds src/worship-songs.pack (song_pack.js) from the worship lyrics collected by collect.py.
//
//   python3 scripts/worship-pack/collect.py ...      (in a scratch folder, hours, polite to LRCLIB: docs/WORSHIP_PACK.md)
//   node scripts/worship-pack/build-pack.js <worship_big.jsonl> [more.jsonl ...]
//
// The pack holds no lyric text, but a searchable index of lyrics encodes them: treat the file as lyrics for rights purposes.
// It is ignored by git (.gitignore) and put into the app by the release build.
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../../src/song_pack.js');
const { normTitle, cleanTitle, orientTitle, looksLikeService } = require('../../src/song_identify.js');

const files = process.argv.slice(2);
if (!files.length) { console.error('usage: build-pack.js <worship_big.jsonl> [more.jsonl ...]'); process.exit(2); }
const words = (s) => new Set(String(s).toLowerCase().match(/[a-z']+/g) || []);
const jacc = (a, b) => { let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i || 1); };

const byTitle = new Map();   // normalised title -> [{ words, row }]  (one song each: the same words under a title are one song)
let read = 0, services = 0, hymnCopies = 0;
const rows = [];
for (const f of files) for (const line of fs.readFileSync(f, 'utf8').split('\n')) if (line.trim()) rows.push(JSON.parse(line));
// Listed hymns (collect.py --titles) go first, so each is the one copy kept: another recording under any of its names that adds
// few words of its own is the same song. A version with much of its own (a new chorus) stays a song.
rows.sort((a, b) => (b.hymn ? 1 : 0) - (a.hymn ? 1 : 0));
// Copies of one song under several artists (covers, uploads, compilations): the one kept is the artist with the most songs here,
// the song's own artist far more often than not ("Our God" is Chris Tomlin's, not a cover band's; "Mercy Said No" CeCe Winans').
const artistKey = (a) => String(a || '').toLowerCase().split(/\s+(?:feat\.?|ft\.?|featuring|with|x)\s+|\s*[&,/;]\s*/)[0].trim();
const catalogue = new Map();
for (const r of rows) catalogue.set(artistKey(r.author), (catalogue.get(artistKey(r.author)) || 0) + 1);
const weight = (r) => catalogue.get(artistKey(r.author)) || 0;
// An upload that puts the artist in the title ("Joe Mettle-The Kadosh", "Cece Winans- Mercy Said No") is the song under its own
// title, and one titled only with an artist's name ("Sinach") names no song.
const plainName = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function ownTitle(r) {
  if (r.hymn) return r.title;
  const t = String(r.title || '');
  for (const name of [r.author, ...String(r.title).split(/\s*[-–]\s*/).slice(0, 1)]) {
    const a = plainName(artistKey(name));
    if (!a || !catalogue.has(artistKey(name))) continue;
    const m = t.match(/^(.+?)\s*[-–:]\s*(.+)$/);
    if (m && plainName(m[1]) === a) return m[2];
  }
  return t;
}
for (const r of rows) r.title = ownTitle(r);
const hymnByName = new Map();   // normalised name -> the hymn's words
const covered = (w, hymn) => { let i = 0; for (const x of w) if (hymn.has(x)) i++; return i / (w.size || 1); };
for (const r of rows) {
  read++;
  if (looksLikeService(r.title, r.lyrics, r.author)) { services++; continue; }   // a medley or a whole service, not a song
  const key = normTitle(r.title);
  if (!key || (!r.hymn && plainName(r.title) === plainName(artistKey(r.author)))) continue;
  const w = words(r.lyrics);
  if (!r.hymn && hymnByName.has(key) && covered(w, hymnByName.get(key)) > 0.75) { hymnCopies++; continue; }
  const list = byTitle.get(key) || [];
  const same = list.find((x) => jacc(x.words, w) > 0.5);
  if (same) {
    if (!same.row.hymn && !r.hymn && weight(r) > weight(same.row)) same.row = r;
    continue;
  }
  list.push({ words: w, row: r }); byTitle.set(key, list);
  if (r.hymn) for (const n of r.names || [r.title]) hymnByName.set(normTitle(n), w);
}
// Size (owner, 30 Nov 2026: the pack is a third of the app). PACK_MIN_WORDS: lines shorter than this are left out ("Hallelujah",
// "Yes Lord" match nearly every song, and so name none). PACK_MAX_LINES: a song keeps its first distinct lines only (a long live
// recording's ad-libs are rarely what is sung back). Measured with measure.js before a value is used.
const MIN_WORDS = Number(process.env.PACK_MIN_WORDS || 0);
const MAX_LINES = Number(process.env.PACK_MAX_LINES || 0);
function keptLines(lyrics) {
  const seen = new Set();
  const out = [];
  for (const l of String(lyrics).split(/\r?\n/)) {
    const key = l.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (MIN_WORDS && key.split(' ').length < MIN_WORDS) continue;
    out.push(l);
    if (MAX_LINES && out.length >= MAX_LINES) break;
  }
  return out;
}
const songs = [];
let hymns = 0;
for (const list of byTitle.values()) {
  for (const { row } of list) {
    const o = row.hymn ? { title: row.title, artist: row.author } : orientTitle(row.title, row.author, row.lyrics);
    if (row.hymn) hymns++;
    songs.push({ id: row.id, title: row.hymn ? row.title : cleanTitle(o.title, o.artist), author: o.artist, lines: keptLines(row.lyrics) });
  }
}
// PACK_MAX_DF: grams in more than this share of all lines carry no weight and no lines (song_pack.js build, maxDfFrac).
const pack = P.build(songs, { sample: 1, maxDfFrac: Number(process.env.PACK_MAX_DF || 0) || undefined });
const buf = Buffer.from(P.serialize(pack));
const out = process.env.PACK_OUT || path.join(__dirname, '..', '..', 'src', 'worship-songs.pack');
fs.writeFileSync(out, buf);
console.log(`${read} records read, ${services} medleys and whole services left out, ${songs.length} songs kept (one per title and set of words; ${hymns} listed hymns, ${hymnCopies} other recordings of them left out), ${pack.lineSong.length} lines, ${(buf.length / 1e6).toFixed(2)} MB -> ${path.relative(process.cwd(), out)}`);
