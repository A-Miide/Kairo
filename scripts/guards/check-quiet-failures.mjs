#!/usr/bin/env node
// Fails when page code swallows an error without saying why. An empty catch is allowed only when
// a comment on its line or the line above explains it, or when the thing tried is one that fails
// harmlessly (browser storage, stopping or starting a video, closing, focus, drag data).
// Use kairoLogFailure('what') to keep a failure in the debug log instead of dropping it.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = new URL('../../src/', import.meta.url).pathname;
const EMPTY = /catch\s*(\([^)]*\))?\s*\{\s*\}|\.catch\(\s*\(\s*\w*\s*\)\s*=>\s*\{\s*\}\s*\)/;
const HARMLESS = /localStorage|sessionStorage|readPref|\.play\(|\.pause\(|\.close\(|getTracks|dataTransfer|fonts\.load|\.decode\(|srcObject|currentTime|disconnect\(|postMessage|kairoLog|focus\(|revokeObjectURL|releasePointerCapture|setPointerCapture|requestFullscreen|exitFullscreen/;
// Test helpers and the developer's reload watcher never run in a service.
const SKIP = new Set(['video_sim.js', 'dev_reload.js']);

const found = [];
for (const name of readdirSync(dir).sort()) {
  if (!/\.(js|html)$/.test(name) || name.endsWith('.test.js') || name.includes('.min.') || SKIP.has(name)) continue;
  const lines = readFileSync(join(dir, name), 'utf8').split('\n');
  lines.forEach((line, i) => {
    if (!EMPTY.test(line) || /\/\/|\/\*/.test(line) || /^\s*\/\//.test(lines[i - 1] || '')) return;
    // The statement tried: this line, or the try block above a `} catch {}` line.
    const tried = /^\s*\}\s*catch/.test(line) ? lines.slice(Math.max(0, i - 8), i + 1).join('\n') : line;
    if (HARMLESS.test(tried)) return;
    found.push(`src/${name}:${i + 1}: ${line.trim().slice(0, 140)}`);
  });
}
if (found.length) {
  console.error(`${found.length} failure(s) swallowed without a reason. Log them with kairoLogFailure('what'), or say why in a comment:\n${found.join('\n')}`);
  process.exit(1);
}
console.log('No unexplained empty catches.');
