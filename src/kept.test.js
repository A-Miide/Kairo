// Tests for src/kept.js: themes and view settings outlast the page's own storage. The file is a plain browser script, so
// it runs here against a stand-in storage and server.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const code = fs.readFileSync(path.join(__dirname, 'kept.js'), 'utf8');

function server() {
  const s = { rev: 0, fresh: false, values: {}, down: false };
  s.fetch = async (url, init) => {
    if (s.down) throw new Error('offline');
    if (!init?.method) return { ok: true, json: async () => JSON.parse(JSON.stringify({ rev: s.rev, fresh: s.fresh, values: s.values })) };
    const b = JSON.parse(init.body);
    for (const [k, v] of Object.entries(b.values)) { if (v === null) delete s.values[k]; else s.values[k] = v; }
    s.fresh = b.fresh && (s.rev === 0 || s.fresh);
    s.rev += 1;
    return { ok: true, json: async () => ({ ok: true, rev: s.rev }) };
  };
  return s;
}
// A page at one address: `data` is that address's storage, which lasts between pages.
function page(srv, data) {
  class Storage {
    get length() { return data.size; }
    key(i) { return [...data.keys()][i]; }
    getItem(k) { return data.has(k) ? data.get(k) : null; }
    setItem(k, v) { data.set(String(k), String(v)); }
    removeItem(k) { data.delete(k); }
  }
  const localStorage = new Storage();
  const box = { localStorage, location: { origin: '' }, fetch: srv.fetch, console: { warn() {} }, AbortController, addEventListener() {},
    setTimeout: (fn, ms) => setTimeout(fn, ms > 1000 ? 1e6 : 1).unref(), clearTimeout };
  box.window = box;
  vm.runInNewContext(code, box);
  return { store: localStorage, sync: () => box.KairoKept.sync(), keeps: box.KairoKept.keeps };
}
const settle = () => new Promise((r) => setTimeout(r, 30));
const themes = (...ids) => JSON.stringify(ids.map((id) => ({ id })));

test('a change is saved, and another address gets it back', async () => {
  const srv = server(), home = new Map([['kairo-looks-v3', themes('a', 'mine')]]);
  const p = page(srv, home);
  assert.equal(await p.sync(), 'ok');
  p.store.setItem('kairo-input-gain', '3');
  await settle();
  assert.equal(srv.values['kairo-input-gain'], '3');
  const other = new Map(), q = page(srv, other);
  q.store.setItem('kairo-looks-v3', themes('a'));   // the built-in themes, written while the page starts
  assert.equal(await q.sync(), 'reload');
  assert.equal(other.get('kairo-looks-v3'), themes('a', 'mine'));
  assert.equal(other.get('kairo-input-gain'), '3');
  assert.equal(await page(srv, other).sync(), 'ok');   // and only once
});

test('the usual address takes what was changed on the other one', async () => {
  const srv = server(), home = new Map([['kairo-looks-v3', themes('a')]]), other = new Map();
  await page(srv, home).sync();
  await page(srv, other).sync();
  const q = page(srv, other);
  await q.sync();
  q.store.setItem('kairo-looks-v3', themes('a', 'new'));
  await settle();
  assert.equal(await page(srv, home).sync(), 'reload');
  assert.equal(home.get('kairo-looks-v3'), themes('a', 'new'));
});

test('an empty page that saved first never replaces themes made before this file existed', async () => {
  const srv = server();
  const q = page(srv, new Map());
  q.store.setItem('kairo-looks-v3', themes('a'));
  await q.sync();
  const home = new Map([['kairo-looks-v3', themes('a', 'mine')]]);
  assert.equal(await page(srv, home).sync(), 'ok');
  assert.equal(srv.values['kairo-looks-v3'], themes('a', 'mine'));
});

test('themes made at two addresses before they met are both kept', async () => {
  const srv = server();
  await page(srv, new Map([['kairo-looks-v3', themes('a', 'one')]])).sync();
  const b = new Map([['kairo-looks-v3', themes('a', 'two')]]);
  assert.equal(await page(srv, b).sync(), 'reload');
  assert.equal(b.get('kairo-looks-v3'), themes('a', 'one', 'two'));
});

test('a change the server never heard of goes at the next start; a taken-away one stays away', async () => {
  const srv = server(), home = new Map([['kairo-looks-v3', themes('a')], ['kairo-svc-scale', '200']]);
  await page(srv, home).sync();
  srv.down = true;
  const p = page(srv, home);
  await p.sync();
  p.store.setItem('kairo-svc-view', 'text');
  p.store.removeItem('kairo-svc-scale');
  await settle();
  srv.down = false;
  assert.equal(await page(srv, home).sync(), 'ok');
  assert.equal(srv.values['kairo-svc-view'], 'text');
  assert.ok(!('kairo-svc-scale' in srv.values));
});

test('copies made for the output windows are not kept', () => {
  const { keeps } = page(server(), new Map());
  for (const k of ['kairo-output-themes', 'kairo-video-sources', 'kairo-ftb', 'kairo-playlists-v1', 'svp-auto:x']) assert.equal(keeps(k), false, k);
  for (const k of ['kairo-looks-v3', 'kairo-svc-open', 'kairo-media-bin-order', 'kairo-audio-input-device']) assert.equal(keeps(k), true, k);
});
