#!/usr/bin/env node
// Builds src/song-translations.json (+ its manifest) and a review file from the translated songs.
//
//   [INCLUDE_CHECK=1] node scripts/worship-pack/build-translations.js <work-folder> [out-folder]
//
// <work-folder>/done/<lrclib id>.json  { id, lang, title, lines: [{ o: original line, en: English or '', f: 'h' | 'c' }] }
// <work-folder>/aliases.json           optional { copy id: id it shares its English with }
//
// The file holds each English line under a hash of the original line, never the original text (src/song_translations.js).
// Both outputs are ignored by git: translations of copyrighted lyrics are derived works (docs/SONG_TRANSLATIONS.md).
// The review file (review.csv: language, song, original line, English, flag) is for a native speaker.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const T = require('../../src/song_translations.js');

const work = process.argv[2];
if (!work) { console.error('usage: build-translations.js <work-folder> [out-folder]'); process.exit(2); }
const out = process.argv[3] || path.join(__dirname, '../../src');
// Lines the translator was unsure of (flag 'check') are left out of the shipped file until a native speaker has reviewed them;
// INCLUDE_CHECK=1 puts them in, for a look at the whole thing on screen.
const withCheck = process.env.INCLUDE_CHECK === '1';
const doneDir = path.join(work, 'done');
const songs = {};
const rows = [['language', 'lrclib id', 'song', 'original line', 'English', 'flag']];
let lines = 0, check = 0, dropped = 0;
for (const f of fs.readdirSync(doneDir).filter((n) => n.endsWith('.json')).sort()) {
  const d = JSON.parse(fs.readFileSync(path.join(doneDir, f), 'utf8'));
  if (!d.lines) { dropped++; continue; }
  const seen = new Set(), t = [];
  for (const l of d.lines) {
    const h = T.hashLine(l.o);
    if (!l.en || (l.f === 'c' && !withCheck) || seen.has(h) || !T.normLine(l.o)) continue;
    seen.add(h); t.push([h, l.en]);
  }
  rows.push(...d.lines.map((l) => [d.lang, d.id, d.title, l.o, l.en || (l.f === 'c' ? '(no English: could not translate)' : '(already English)'), l.f === 'c' ? 'check' : 'high']));
  lines += d.lines.length; check += d.lines.filter((l) => l.f === 'c').length;
  if (t.length) songs[d.id] = { l: d.lang, t };
}
let alias = {};
const ap = path.join(work, 'aliases.json');
if (fs.existsSync(ap)) for (const [a, r] of Object.entries(JSON.parse(fs.readFileSync(ap, 'utf8')))) if (songs[r] && !songs[a]) alias[a] = r;
const version = Number(process.env.TRANSLATIONS_VERSION) || 1;
const body = JSON.stringify({ format: T.FORMAT, version, songs, a: alias });
const sha = crypto.createHash('sha256').update(body).digest('hex');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'song-translations.json'), body);
fs.writeFileSync(path.join(out, 'song-translations.manifest.json'), JSON.stringify({ format: T.FORMAT, version, count: Object.keys(songs).length + Object.keys(alias).length, size: Buffer.byteLength(body), sha256: sha }));
const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
fs.writeFileSync(path.join(work, 'review.csv'), csv);
console.log(`${Object.keys(songs).length} songs (+${Object.keys(alias).length} copies), ${lines} lines, ${check} flagged check, ${dropped} dropped; ${(Buffer.byteLength(body) / 1024).toFixed(0)} KB, sha256 ${sha.slice(0, 12)}…`);
