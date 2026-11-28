#!/usr/bin/env node
// Builds src/worship-songs.pack (song_pack.js) from the worship lyrics collected by collect.py.
//
//   python3 scripts/worship-pack/collect.py          (in a scratch folder: it writes worship_big.jsonl; about an hour, polite to LRCLIB)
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
let read = 0, services = 0;
for (const f of files) {
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const r = JSON.parse(line); read++;
    if (looksLikeService(r.title, r.lyrics)) { services++; continue; }   // a medley or a whole service, not a song
    const key = normTitle(r.title);
    if (!key) continue;
    const w = words(r.lyrics);
    const list = byTitle.get(key) || [];
    if (list.some((x) => jacc(x.words, w) > 0.5)) continue;
    list.push({ words: w, row: r }); byTitle.set(key, list);
  }
}
const songs = [];
for (const list of byTitle.values()) for (const { row } of list) { const o = orientTitle(row.title, row.author, row.lyrics); songs.push({ id: row.id, title: cleanTitle(o.title, o.artist), author: o.artist, lines: row.lyrics.split(/\r?\n/) }); }
const pack = P.build(songs, { sample: 1 });
const buf = Buffer.from(P.serialize(pack));
const out = path.join(__dirname, '..', '..', 'src', 'worship-songs.pack');
fs.writeFileSync(out, buf);
console.log(`${read} records read, ${services} medleys and whole services left out, ${songs.length} songs kept (one per title and set of words), ${pack.lineSong.length} lines, ${(buf.length / 1e6).toFixed(2)} MB -> ${path.relative(process.cwd(), out)}`);
