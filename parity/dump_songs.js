// Writes what the page's own song matchers (src/song_identify.js, src/song_pack.js) say for a fixed set of heard lines, so the
// Rust matcher (kairo-detect/src/songs.rs) can be held to the same answers:
//   node parity/dump_songs.js   ->  parity/songs_node.json, parity/songs_pack.bin
//   cargo test -p kairo-detect --test songs_vs_node
'use strict';
const fs = require('fs');
const path = require('path');
const SI = require('../src/song_identify.js');
const P = require('../src/song_pack.js');

const bank = JSON.parse(fs.readFileSync(path.join(__dirname, '../src/hymn-bank.json'), 'utf8')).slice(0, 120);
const clean = (l) => String(l).replace(/\*\s*/g, '').replace(/�/g, "'");
const songs = bank.map((s) => ({ id: s.id, title: s.title, author: s.author || '', lines: s.blocks.flatMap((b) => b.lines || []).map(clean) }));

function rng(seed) { let s = seed; return () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296; }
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

const rnd = rng(11);
const steps = [];
const sermon = ['and he said unto them go ye into all the world', 'thank you jesus in jesus name', 'the lord is my shepherd i shall not want', 'turn with me to the book of romans chapter eight'];
for (let k = 0; k < 60; k++) {
  const s = songs[Math.floor(rnd() * songs.length)];
  const lines = s.lines.filter((l) => l.split(' ').length >= 4);
  if (lines.length < 4) continue;
  const start = Math.floor(rnd() * (lines.length - 3));
  for (let j = 0; j < 4; j++) steps.push({ text: noisy(lines[start + j], rnd), gap: 3500, fresh: j === 0 });
  if (k % 7 === 0) sermon.forEach((t) => steps.push({ text: t, gap: 4000, fresh: false }));
}

const lib = new SI.SongIdentifier(songs.map((s) => ({ id: s.id, title: s.title, author: s.author, blocks: [{ label: '', lines: s.lines }] })));
const packBytes = Buffer.from(new Uint8Array(P.serialize(P.build(songs, { sample: 2 }))));
const pack = new P.PackIdentifier(P.parse(packBytes.buffer.slice(packBytes.byteOffset, packBytes.byteOffset + packBytes.byteLength)));
const out = [];
let at = 1000;
const slim = (ms) => ms.map((m) => ({ id: m.id, title: m.title, lines: m.lines, score: m.score, line: m.line || '' }));
for (const st of steps) {
  if (st.fresh) { lib.reset(); pack.reset(); at += 120000; }
  at += st.gap;
  out.push({ text: st.text, at, library: slim(lib.feed(st.text, at)), pack: slim(pack.feed(st.text, at)) });
}
fs.writeFileSync(path.join(__dirname, 'songs_pack.bin'), packBytes);
fs.writeFileSync(path.join(__dirname, 'songs_node.json'), JSON.stringify({ songs, steps: out }));
console.log(`${songs.length} songs, ${out.length} steps, library offers ${out.filter((s) => s.library.length).length}, pack offers ${out.filter((s) => s.pack.length).length}, pack ${packBytes.length} bytes`);
