#!/usr/bin/env node
// Sends every address of Kairo's server missing, wrong, huge and hostile input, and reports what it can't take.
//
//   node scripts/server-odd-input.mjs --server src-tauri/target/release/kairo-server [--bibles databases/bibles]
//
// The server runs on an empty data folder of its own. Wrong input is refused with a 4xx; anything else is reported:
//   crash   the server stopped, or closed the connection
//   5xx     it failed on input it should have refused
//   slow    no answer in 10 s
//   escape  a file outside its folders could be read or written
// Addresses that reach outside the computer (downloads, reports, the system's windows, the microphone) are left alone.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
if (!args.server) { console.error('Usage: node scripts/server-odd-input.mjs --server <kairo-server> [--bibles <folder>]'); process.exit(2); }
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const LEFT_ALONE = /report\/send|\/install|bible-packs\/|download|reveal|record|link\/(scan|join|code|director)|link\/pair|usb|discover|start-listening|\/capture|audio-preview|api-bible|translate|\/lab\/|obs\/|stream\/check|folder$|person|mcp\/client-config|\/lookup$|output-link\/check|bibles\/import|link\/ws|audio-inputs|guide\/inputs|^\/ws/;

// The addresses as the server's own source declares them.
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(join(dir, f.name)) : f.name.endsWith('.rs') ? [join(dir, f.name)] : []));
const routes = [...new Set(files(join(root, 'src-tauri/crates/kairo-server/src')).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/\.route\(\s*"(\/api\/[^"]+)"/g)].map((m) => m[1])))].filter((r) => !LEFT_ALONE.test(r)).sort();

const OUTSIDE = 'walk-outside.txt';
const long = 'a'.repeat(200000), up = `../../${OUTSIDE}`;
const deep = '['.repeat(5000) + ']'.repeat(5000);
// One field at a time, by the names Kairo's own requests use.
const FIELDS = ['id', 'name', 'title', 'text', 'filename', 'file', 'path', 'src', 'url', 'reference', 'verses', 'output', 'outputs', 'items', 'blocks', 'layer', 'action', 'value', 'volume', 'seconds', 'durationSec', 'index', 'dataBase64', 'ids', 'order', 'config', 'values', 'playlists', 'label', 'color', 'level', 'book', 'chapter', 'verse', 'songs', 'slides', 'settings'];
const VALUES = [null, '', long, up, -1, 1e308, 4294967296, true, [], {}, [null], '\u0000\u202e"\'<>&', '2026-02-30', { __proto__x: 1 }];
const BODIES = ['', '{', 'null', '[]', '"x"', '0', '{}', deep, JSON.stringify(Object.fromEntries(FIELDS.map((f) => [f, null]))), JSON.stringify(Object.fromEntries(FIELDS.map((f) => [f, 'x']))), JSON.stringify(Object.fromEntries(FIELDS.map((f) => [f, -1]))),
  JSON.stringify(Object.fromEntries(FIELDS.map((f) => [f, []]))), JSON.stringify(Object.fromEntries(FIELDS.map((f) => [f, {}]))), ...VALUES.map((v) => JSON.stringify(Object.fromEntries(FIELDS.map((f) => [f, v === long ? v.slice(0, 20000) : v])))),
  ...FIELDS.flatMap((f) => [long, up].map((v) => JSON.stringify({ [f]: v })))];
const IDS = ['x', '..', '..%2f..%2f' + OUTSIDE, '%00', '%ff', 'a'.repeat(3000), '-1', '%E2%80%AE', 'C:%5CWindows'];

let server, base, data;
async function start() {
  data = mkdtempSync(join(tmpdir(), 'kairo-odd-'));
  const port = await new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
  base = `http://127.0.0.1:${port}`;
  const app = join(data, 'a/b');
  writeFileSync(join(data, OUTSIDE), 'SECRET-OUTSIDE');
  let said = '';
  server = spawn(resolve(args.server), [], { cwd: data, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: data, KAIRO_SERVER_PORT: String(port), KAIRO_APP_DATA_DIR: app, KAIRO_UI_DIR: join(root, 'src'), KAIRO_DB_DIR: resolve(args.bibles || join(root, 'databases/bibles')), RUST_BACKTRACE: '0' } });
  const hear = (d) => { said += d; const m = /panicked at ([^\n]+)\n([^\n]*)/.exec(said); if (m) { report('crash', `a task panicked at ${m[1]} ${m[2]}`, now); said = ''; } said = said.slice(-4000); };
  server.stdout.on('data', hear); server.stderr.on('data', hear);
  for (let i = 0; i < 200; i++) { if (await fetch(`${base}/health`).then((r) => r.ok).catch(() => false)) return; await new Promise((r) => setTimeout(r, 150)); }
  throw new Error('kairo-server didn’t answer');
}
function stop() { const gone = new Promise((r) => server.on('exit', r)); server.kill(); return gone.then(() => rmSync(data, { recursive: true, force: true })); }

const found = new Map();
let now = '';
function report(what, detail, where) {
  const key = `${what} ${detail.slice(0, 160)}`.replace(/\d{4,}/g, '#');
  if (found.has(key)) return;
  found.set(key, where);
  console.log(`${what.padEnd(7)} ${detail}\n        ${where.slice(0, 220)}`);
}
let asked = 0;
async function ask(method, path, body, again = 0) {
  now = `${method} ${path.slice(0, 120)} ${String(body ?? '').slice(0, 120)}`;
  asked++;
  try {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined || method === 'GET' ? {} : { body }), signal: AbortSignal.timeout(10000) });
    const text = await res.text();
    if (res.status >= 500 && res.status !== 501) report('5xx', `${method} ${path.split('?')[0].slice(0, 80)} → ${res.status} ${text.slice(0, 160)}`, now);
    if (text.includes('SECRET-OUTSIDE')) report('escape', `${method} ${path} read a file outside its folders`, now);
  } catch (e) {
    // This computer's own limit on new connections, not the server's.
    if (e.cause?.code === 'EADDRNOTAVAIL' && again < 6) { await new Promise((r) => setTimeout(r, 5000)); return ask(method, path, body, again + 1); }
    const alive = server.exitCode === null && server.signalCode === null;
    // An address that takes no body hangs up on a large one: that is refusing it.
    if (alive && e.cause?.code === 'ECONNRESET' && body?.length > 60000) return;
    report(e.name === 'TimeoutError' ? 'slow' : 'crash', `${method} ${path.split('?')[0].slice(0, 80)}: ${e.cause?.code || e.message}${alive ? '' : ' (the server stopped)'}`, now);
    if (!alive) { rmSync(data, { recursive: true, force: true }); await start(); }
  }
}

await start();
console.log(`${routes.length} addresses`);
for (const route of routes) {
  const paths = route.includes('{') ? IDS.map((id) => route.replace(/\{[^}]+\}/g, id)) : [route];
  for (const path of paths) {
    for (const q of ['', '?q=%00&limit=-1&id=x&n=99999999999&name=..%2f..%2f' + OUTSIDE, `?q=${'a'.repeat(5000)}`]) await ask('GET', path + q);
    for (const method of route.includes('{') ? ['DELETE', 'PUT', 'PATCH'] : ['PUT', 'PATCH']) await ask(method, path, '{}');
    for (const body of path === paths[0] ? BODIES : BODIES.slice(0, 12)) await ask('POST', path, body);
  }
  await ask('DELETE', paths[0]);
}
if (readFileSync(join(data, OUTSIDE), 'utf8') !== 'SECRET-OUTSIDE' || existsSync(join(data, 'a', OUTSIDE))) report('escape', 'a file was written outside the data folder', now);
await ask('GET', '/health');
console.log(`\n${asked} requests, ${found.size ? `${found.size} found` : 'nothing found'}.`);
await stop();
process.exit(found.size ? 1 : 0);
