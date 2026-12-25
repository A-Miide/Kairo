#!/usr/bin/env node
// Adds the songs of one built pack to another, without the first one's lyrics: how artists the big pack lacks are brought in.
//
//   PACK_OUT=new.pack node scripts/worship-pack/build-pack.js <collected.jsonl>
//   node scripts/worship-pack/add-pack.js <big.pack> <new.pack> <out.pack>
//
// A song already there (its LRCLIB id, or most of the same words under its title or by its artist) isn't added twice. The gram weights and line
// totals are worked out again for the larger pack, as build() would. Matching is unchanged.
'use strict';
const fs = require('fs');
const P = require('../../src/song_pack.js');
const { normTitle } = require('../../src/song_identify.js');

const [bigPath, newPath, outPath] = process.argv.slice(2);
if (!outPath) { console.error('usage: add-pack.js <big.pack> <new.pack> <out.pack>'); process.exit(2); }
const read = (p) => { const b = fs.readFileSync(p); return P.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const big = read(bigPath), add = read(newPath);
if (big.sample !== add.sample) { console.error('the packs were built with different samples'); process.exit(1); }

const SAME_SONG = 0.5;   // of the two songs' grams, as build-pack.js asks of their words
// The grams of the songs asked for: song index -> its gram hashes.
function gramsOf(pack, wanted) {
  const out = new Map([...wanted].map((s) => [s, new Set()]));
  for (let i = 0; i < pack.hashes.length; i++) {
    for (let k = pack.offsets[i]; k < pack.offsets[i + 1]; k++) { const g = out.get(pack.lineSong[pack.postings[k]]); if (g) g.add(pack.hashes[i]); }
  }
  return out;
}
const alike = (a, b) => { let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i || 1); };

const ids = new Set(big.songs.map((s) => s.id));
// The songs an added one could be a copy of: those under its title, and its artist's ("My Confidence" is also filed as "Confidence").
const artist = (s) => String(s.author || '').toLowerCase().normalize('NFD').split(/\s+(?:feat\.?|ft\.?|featuring|with|x)\s+|\s*[&,/;(]\s*/)[0].replace(/[^\p{L}\p{N}]+/gu, '');
const keysOf = (s) => ['t:' + normTitle(s.title), 'a:' + artist(s)].filter((k) => k.length > 2);
const wanted = new Set(add.songs.flatMap(keysOf));
const byKey = new Map();
big.songs.forEach((s, i) => keysOf(s).forEach((k) => { if (wanted.has(k)) byKey.set(k, (byKey.get(k) || []).concat(i)); }));
const there = gramsOf(big, new Set([].concat(...byKey.values())));
const mine = gramsOf(add, add.songs.keys());
const isThere = (s, i) => ids.has(s.id) || keysOf(s).some((k) => (byKey.get(k) || []).some((j) => alike(mine.get(i), there.get(j)) > SAME_SONG));
const songMap = new Int32Array(add.songs.length).fill(-1);
const songs = big.songs.slice();
add.songs.forEach((s, i) => {
  if (isThere(s, i)) return;
  songMap[i] = songs.length;
  songs.push(s);
});

const L0 = big.lineSong.length;
const lineMap = new Int32Array(add.lineSong.length).fill(-1);
const lineSong = Array.from(big.lineSong), lineWords = Array.from(big.lineWords);
add.lineSong.forEach((s, li) => { if (songMap[s] >= 0) { lineMap[li] = lineSong.length; lineSong.push(songMap[s]); lineWords.push(add.lineWords[li]); } });
const L = lineSong.length;

// Both gram lists are sorted, and the added lines come after the big pack's, so each gram's lines stay in order.
const logN = Math.log(1 + Math.max(2, L));
const hashes = [], weights = [], offsets = [0];
const postings = new Uint32Array(big.postings.length + add.postings.length);
const lineTotal = new Float32Array(L);
let i = 0, j = 0, w = 0;
while (i < big.hashes.length || j < add.hashes.length) {
  const a = i < big.hashes.length ? big.hashes[i] : Infinity, b = j < add.hashes.length ? add.hashes[j] : Infinity;
  const start = w;
  if (a <= b) { for (let k = big.offsets[i]; k < big.offsets[i + 1]; k++) postings[w++] = big.postings[k]; i++; }
  if (b <= a) { for (let k = add.offsets[j]; k < add.offsets[j + 1]; k++) { const m = lineMap[add.postings[k]]; if (m >= 0) postings[w++] = m; } j++; }
  if (w === start) continue;
  const weight = Math.log(1 + Math.max(2, L) / (w - start)) / logN;
  hashes.push(Math.min(a, b)); weights.push(weight); offsets.push(w);
  for (let k = start; k < w; k++) lineTotal[postings[k]] += weight;
}

const out = { version: big.version, sample: big.sample, songs, hashes: Uint32Array.from(hashes), weights: Float32Array.from(weights),
  offsets: Uint32Array.from(offsets), postings: postings.slice(0, w), lineSong: Uint32Array.from(lineSong), lineTotal, lineWords: Uint8Array.from(lineWords) };
fs.writeFileSync(outPath, Buffer.from(P.serialize(out)));
console.log(`${songs.length - big.songs.length} songs added, ${add.songs.length - (songs.length - big.songs.length)} were there already, ${songs.length} in all, ${L - L0} lines added -> ${outPath}`);
