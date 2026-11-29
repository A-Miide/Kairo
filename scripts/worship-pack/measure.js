#!/usr/bin/env node
// Measures a built worship pack (docs/WORSHIP_PACK.md): size, how many sung passages it finds within four lines, time per line
// heard, and look-alikes in preaching (the sermon transcripts in eval/fixtures).
//
//   node scripts/worship-pack/measure.js <pack> <collected.jsonl> [more.jsonl ...] [--sample-from <other.pack>] [--hymns]
//
// The passages are four lines in a row of a song, with words dropped and misspelt as a speech engine would, drawn with a fixed
// seed. --sample-from draws them from the songs of another pack, so two packs are asked about the same singing; --hymns draws
// them from the hymns only (the records collect.py --titles wrote). The collected files hold the lyric lines the pack does not.
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('../../src/song_pack.js');
const { normTitle } = require('../../src/song_identify.js');

const args = process.argv.slice(2);
let sampleFrom = null, hymnsOnly = false;
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--sample-from') sampleFrom = args[++i];
  else if (args[i] === '--hymns') hymnsOnly = true;
  else files.push(args[i]);
}
const packFile = files.shift();
if (!packFile || !files.length) { console.error('usage: measure.js <pack> <collected.jsonl> [...] [--sample-from <pack>] [--hymns]'); process.exit(2); }

const read = (f) => { const b = fs.readFileSync(f); return P.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const records = new Map();
for (const f of files) for (const l of fs.readFileSync(f, 'utf8').split('\n')) { if (l.trim()) { const r = JSON.parse(l); records.set(r.id, r); } }

const pack = read(packFile);
const id = new P.PackIdentifier(pack);
const bytes = fs.statSync(packFile).size;
const hymns = pack.songs.filter((s) => (records.get(s.id) || {}).hymn).length;
console.log(`${pack.songs.length} songs (${hymns} from the hymn list), ${pack.lineSong.length} lines, ${(bytes / 1e6).toFixed(2)} MB, ${(bytes / pack.songs.length / 1000).toFixed(2)} KB/song`);

let drawn = (sampleFrom ? read(sampleFrom) : pack).songs.map((s) => records.get(s.id)).filter(Boolean);
if (hymnsOnly) drawn = drawn.filter((r) => r.hymn);
const titles = new Map(pack.songs.map((s) => [s.id, s.title]));
let seed = 9; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const noisy = (t) => t.split(/\s+/).filter(() => rnd() > 0.12).map((w) => (rnd() < 0.1 && w.length > 3 ? w.slice(0, 2) + w.slice(3) : w)).join(' ');
let total = 0, right = 0, wrong = 0, none = 0, feeds = 0, spent = 0n;
const want = 2000;
for (let k = 0; total < want && k < want * 4; k++) {
  const r = drawn[Math.floor(rnd() * drawn.length)];
  const ls = r.lyrics.split(/\r?\n/).map((x) => x.trim()).filter((x) => x.split(/\s+/).length >= 4);
  if (ls.length < 6) continue;
  const start = Math.floor(rnd() * (ls.length - 5)); id.reset(); total++;
  let got = null;
  for (let j = 0; j < 4 && !got; j++) {
    const text = noisy(ls[start + j]);
    const t0 = process.hrtime.bigint(); const m = id.feed(text, (j + 1) * 3500); spent += process.hrtime.bigint() - t0;
    feeds++; if (m.length) got = m;
  }
  // right: an offer is that recording, or a song of the same title (another recording of it, however the pack names it)
  const own = new Set([r.title, titles.get(r.id)].filter(Boolean).map(normTitle));
  if (!got) none++; else if (got.some((x) => x.id === r.id || own.has(normTitle(x.title)))) right++; else wrong++;
}
const pct = (n) => `${(100 * n / total).toFixed(1)}%`;
console.log(`${total} sung passages${sampleFrom ? ` from the songs of ${path.basename(sampleFrom)}` : ''}${hymnsOnly ? ', hymns only' : ''}: found within 4 lines ${pct(right)}, wrong ${pct(wrong)}, nothing ${pct(none)}; ${(Number(spent) / 1e6 / feeds).toFixed(1)} ms per line heard`);

const fixtureDir = path.join(__dirname, '..', '..', 'eval', 'fixtures');
let lines = 0, strong = 0; const bySong = new Map();
for (const f of fs.readdirSync(fixtureDir).filter((x) => x.endsWith('.json') && !x.startsWith('scn-')).sort()) {
  let j; try { j = JSON.parse(fs.readFileSync(path.join(fixtureDir, f), 'utf8')); } catch { continue; }
  if (!Array.isArray(j.transcript)) continue;
  id.reset(); let now = 0;
  for (const c of j.transcript) {
    now += 4000; lines++;
    const m = id.feed(c.text, now);
    if (m.length && m[0].lines >= 4 && m[0].score >= 1.2) { strong++; bySong.set(m[0].title, (bySong.get(m[0].title) || 0) + 1); }
  }
}
console.log(`preaching: ${strong} look-alike moments (4 lines, score 1.2) in ${lines} sermon lines, from ${bySong.size} songs: ${[...bySong].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t, n]) => `${t} ${n}`).join('; ')}`);
