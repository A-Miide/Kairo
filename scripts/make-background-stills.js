#!/usr/bin/env node
// The motion backgrounds are optional downloads (kairo-server/src/backgrounds.rs): the app carries a still
// picture of each and a list with each video's size and SHA-256. This makes both from the videos.
//
//   node scripts/make-background-stills.js [videos-folder]
//
// The folder holds the <Name>.mp4 files (default: backgrounds/). Writes backgrounds/stills/<Name>.jpg
// (1920 wide, a frame that isn't dark, 100-250 KB) and kairo-server/data/background_catalog.json.
// The videos go up as the files of the GitHub release `backgrounds-v1`, which is named in
// backgrounds.rs. Needs ffmpeg and ffprobe on the PATH. One ffmpeg runs at a time.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const FROM = path.resolve(process.argv[2] || path.join(ROOT, 'backgrounds'));
const STILLS = path.join(ROOT, 'backgrounds', 'stills');
const CATALOG = path.join(ROOT, 'src-tauri', 'crates', 'kairo-server', 'data', 'background_catalog.json');
const MAX_BYTES = 250 * 1024;
const MIN_MEAN = 14;   // of 255: a frame darker than this is a fade, not the picture

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26, ...opts });

function sha256(file) {
  const h = crypto.createHash('sha256'), fd = fs.openSync(file, 'r'), buf = Buffer.alloc(1 << 22);
  try { for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n)); } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

const duration = (file) => parseFloat(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString()) || 1;

// The average brightness (0-255) of the frame at `at` seconds.
function mean(file, at) {
  const raw = run('ffmpeg', ['-v', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'scale=32:18:flags=area', '-pix_fmt', 'gray', '-f', 'rawvideo', '-']);
  return raw.length ? raw.reduce((s, v) => s + v, 0) / raw.length : 0;
}

function still(file, at, out) {
  for (let q = 2; q <= 12; q++) {
    run('ffmpeg', ['-v', 'error', '-y', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'scale=1920:-2:flags=lanczos', '-q:v', String(q), out]);
    if (fs.statSync(out).size <= MAX_BYTES) return;
  }
}

fs.mkdirSync(STILLS, { recursive: true });
const names = fs.readdirSync(FROM).filter(n => /\.mp4$/i.test(n)).sort();
if (!names.length) { console.error(`No .mp4 files in ${FROM}`); process.exit(1); }
const catalog = [];
for (const name of names) {
  const file = path.join(FROM, name), d = duration(file);
  const tries = [0.5, 0.35, 0.65, 0.2, 0.8].map(k => ({ at: +(d * k).toFixed(2), m: 0 }));
  let pick = null;
  for (const t of tries) { t.m = mean(file, t.at); if (t.m >= MIN_MEAN) { pick = t; break; } }
  pick = pick || tries.reduce((a, b) => (b.m > a.m ? b : a));
  const out = path.join(STILLS, name.replace(/\.mp4$/i, '.jpg'));
  still(file, pick.at, out);
  catalog.push({ name, bytes: fs.statSync(file).size, sha256: sha256(file) });
  console.log(`${name}  frame at ${pick.at}s (brightness ${pick.m.toFixed(0)})  still ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
}
fs.writeFileSync(CATALOG, JSON.stringify(catalog, null, 2) + '\n');
console.log(`Wrote ${catalog.length} stills and ${path.relative(ROOT, CATALOG)}`);
