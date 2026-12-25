#!/usr/bin/env node
// Fixes a built worship pack without rebuilding it from the dump: takes songs out, and points songs at a fuller upload.
//
//   node scripts/worship-pack/fix-pack.js <in.pack> <out.pack> <remove.json> [fuller.json]
//
// remove.json is a list of LRCLIB ids ("lrclib:123"): songs that are not gospel (an artist sharing a name with a worship artist,
// a musical, rap). Their lines leave the gram lists, and the gram weights and line totals are worked out again for the smaller
// pack, as build() would. fuller.json maps an id to { id, author }: another upload of the same song with its whole words (the
// kept one was a chorus or a short live take), whose words Kairo fetches when the song is added. Matching is unchanged.
'use strict';
const fs = require('fs');
const P = require('../../src/song_pack.js');

const [inPath, outPath, idsPath, fullerPath] = process.argv.slice(2);
if (!idsPath) { console.error('usage: fix-pack.js <in.pack> <out.pack> <remove.json> [fuller.json]'); process.exit(2); }

const b = fs.readFileSync(inPath);
const pack = P.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
const remove = new Set(JSON.parse(fs.readFileSync(idsPath, 'utf8')));
const fuller = fullerPath ? JSON.parse(fs.readFileSync(fullerPath, 'utf8')) : {};

const songMap = new Int32Array(pack.songs.length).fill(-1);
const songs = [];
let pointed = 0;
pack.songs.forEach((s, i) => {
  if (remove.has(s.id)) return;
  songMap[i] = songs.length;
  const f = fuller[s.id];
  if (f) pointed++;
  songs.push(Object.assign({}, s, f ? { id: f.id, author: f.author } : {}));
});
for (const s of songs) {
  if (!s.same) continue;
  s.same = s.same.map((i) => songMap[i]).filter((i) => i >= 0);
  if (!s.same.length) delete s.same;
}

const L0 = pack.lineSong.length;
const lineMap = new Int32Array(L0).fill(-1);
const lineSong = [], lineWords = [];
for (let li = 0; li < L0; li++) {
  const s = songMap[pack.lineSong[li]];
  if (s < 0) continue;
  lineMap[li] = lineSong.length; lineSong.push(s); lineWords.push(pack.lineWords[li]);
}
const L = lineSong.length;

// Line ids only shrink and keep their order, so each gram's list stays sorted.
const U0 = pack.hashes.length;
const kept = [], dfs = [];
const postings = new Uint32Array(pack.postings.length);
let w = 0;
for (let i = 0; i < U0; i++) {
  const start = w;
  for (let k = pack.offsets[i]; k < pack.offsets[i + 1]; k++) { const m = lineMap[pack.postings[k]]; if (m >= 0) postings[w++] = m; }
  if (w > start) { kept.push(i); dfs.push(w - start); }
}
const U = kept.length;
const logN = Math.log(1 + Math.max(2, L));
const hashes = new Uint32Array(U), weights = new Float32Array(U), offsets = new Uint32Array(U + 1);
const lineTotal = new Float32Array(L);
for (let j = 0; j < U; j++) {
  hashes[j] = pack.hashes[kept[j]];
  weights[j] = Math.log(1 + Math.max(2, L) / dfs[j]) / logN;
  offsets[j + 1] = offsets[j] + dfs[j];
  for (let k = offsets[j]; k < offsets[j + 1]; k++) lineTotal[postings[k]] += weights[j];
}

const out = { version: pack.version, sample: pack.sample, songs, hashes, weights, offsets, postings: postings.slice(0, w),
  lineSong: Uint32Array.from(lineSong), lineTotal, lineWords: Uint8Array.from(lineWords) };
fs.writeFileSync(outPath, Buffer.from(P.serialize(out)));
console.log(`${pack.songs.length - songs.length} songs removed, ${songs.length} kept (${pointed} pointed at a fuller upload), ${L0 - L} lines removed -> ${outPath}`);
