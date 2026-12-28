'use strict';
// Playlists outlive anything that happens to Kairo: random edits with the server slow, away, refusing or answering into nothing,
// an assistant adding meanwhile, and the window closed or cut off, then started again. Whatever was on screen is there after.
// The page's own saving code (service_playlists.js, service_state.js) runs on a made-up clock, storage and server.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const Logic = require('./service_logic.js');

const RUNS = Number(process.env.KAIRO_RUNS || 60);
const read = (name) => fs.readFileSync(`${__dirname}/${name}`, 'utf8');
const state = read('service_state.js');
const fn = (source, name) => { const at = source.indexOf(`function ${name}(`); return source.slice(at, source.indexOf('\n}\n', at) + 3); };

function random(seed) {
  let x = (seed * 2654435761) >>> 0 || 1;
  return (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
}

// What stays between two starts of Kairo: the disk behind the server, the window's storage and the clock.
function computer(rnd) {
  const c = { now: 1_800_000_000_000, due: [], store: new Map(), room: Infinity, disk: null, weather: 'fine', rnd };
  c.after = (ms, go) => { const t = { at: c.now + ms, go }; c.due.push(t); return t; };
  c.pass = async (ms) => {
    const end = c.now + ms;
    for (;;) {
      for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r));
      const next = c.due.filter((t) => !t.gone).sort((a, b) => a.at - b.at)[0];
      if (!next || next.at > end) break;
      c.due = c.due.filter((t) => t !== next && !t.gone);
      c.now = Math.max(c.now, next.at);
      next.go();
    }
    c.now = end;
  };
  // playlists.rs: an older revision is refused.
  c.write = (body) => {
    const doc = JSON.parse(body);
    if (c.disk && doc.revision < c.disk.revision) return { status: 409, body: { revision: c.disk.revision } };
    c.disk = { text: body, revision: doc.revision };
    return { status: 200, body: { ok: true } };
  };
  c.assistant = (id) => {   // playlists.rs update
    if (!c.disk) return false;
    const doc = JSON.parse(c.disk.text);
    doc.playlists.push({ id, name: id, items: [] });
    doc.pageSavedAt ??= doc.savedAt || 0;
    doc.revision = Math.max(c.now, doc.revision + 1);
    doc.savedAt = Math.max(c.now, (doc.savedAt || 0) + 1);
    c.disk = { text: JSON.stringify(doc), revision: doc.revision };
    return true;
  };
  return c;
}

function start(c) {
  let open = true;
  const answer = (r) => ({ ok: r.status < 400, status: r.status, text: async () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)), json: async () => (typeof r.body === 'string' ? JSON.parse(r.body) : r.body) });
  const request = (url, o = {}) => new Promise((resolve, reject) => {
    const weather = c.weather, slow = weather === 'slow' ? 300 + c.rnd(4000) : 5 + c.rnd(30);
    if (weather === 'away') return c.after(5, () => reject(new TypeError('no server')));
    // Sent is sent: the server does its work whether or not the window is still there for the answer.
    c.after(slow, () => {
      const r = weather === 'full' && o.method === 'PUT' ? { status: 500, body: {} } : o.method === 'PUT' ? c.write(o.body) : { status: 200, body: c.disk ? c.disk.text : { none: true } };
      if (!open) return;
      if (weather === 'lost') reject(new TypeError('answer lost')); else resolve(answer(r));
    });
  });
  const nothing = () => {};
  const ctx = vm.createContext({
    console, SERVER: '', PLAYLISTS_KEY: 'playlists', SERVICE_KEY: 'service', ...Logic, fetch: request, fetchWithTimeout: request,
    window: { KairoServiceLogic: Logic, addEventListener: nothing }, debugLog: nothing, toast: nothing, todayName: () => 'Today',
    localStorage: { getItem: (k) => c.store.get(k) ?? null, removeItem: (k) => c.store.delete(k), setItem: (k, v) => { if (v.length > c.room) throw new Error('QuotaExceededError'); c.store.set(k, String(v)); } },
    setTimeout: (go, ms) => c.after(ms || 0, () => { if (open) go(); }), clearTimeout: (t) => { if (t) t.gone = true; },
    Date: class extends Date { static now() { return c.now; } },
    markSlidesDirty: nothing, syncFollowerToPlaylists: nothing, renderPlaylistSwitcher: nothing, renderPlaylistsBlock: nothing, renderSidebar: nothing, renderStack: nothing, openStack: nothing,
  });
  vm.runInContext(`let playlists = [], activePlaylistId = null, service = null, activeItemId = null;
    ${fn(state, 'ensureDefaultPlaylist')}\n${fn(state, 'loadAll')}\n${read('service_playlists.js').replace("'use strict';", '')}
    var kairo = { list: () => playlists, active: () => activePlaylistId, settled: () => diskReady && diskSeq === editSeq && !putWanted && !mergeWanted,
      createPlaylist, renamePlaylist, duplicatePlaylist, deletePlaylist, switchPlaylist, saveAll, flushOnClose, onPlaylistsChanged, loadAll, syncPlaylistsFromDisk };`, ctx);
  const k = ctx.kairo;
  k.loadAll();
  k.syncPlaylistsFromDisk();
  k.end = () => { open = false; };
  return k;
}
const shown = (k) => JSON.parse(JSON.stringify(k.list()));

for (const { name, room } of [{ name: 'with room in the window’s storage', room: Infinity }, { name: 'with decks too big for the window’s storage', room: 900 }]) {
  test(`playlists survive bad moments and restarts, ${name}`, async () => {
    for (let run = 1; run <= RUNS; run++) {
      const rnd = random(run * 6151 + (room === Infinity ? 0 : 1)), c = computer(rnd), added = new Set(), said = [];
      c.room = room;
      let k = start(c), made = 0;
      await c.pass(1000);
      for (let step = 0; step < 40; step++) {
        const list = k.list(), some = list[rnd(list.length)], what = rnd(12);
        const did = ['create', 'rename', 'copy', 'delete', 'add item', 'add item', 'remove item', 'switch', 'assistant', 'weather', 'quit', 'cut off'][what];
        said.push(did === 'weather' ? '' : did);
        if (what === 0) k.createPlaylist(`P${++made}`);
        else if (what === 1) k.renamePlaylist(some.id, `R${++made}`);
        else if (what === 2) k.duplicatePlaylist(some.id);
        else if (what === 3) { if (!some.isDefault) added.delete(some.id); k.deletePlaylist(some.id); }
        else if (what < 6) { some.items.push({ id: `i${++made}`, type: 'song', title: `Song ${made}`, blocks: [{ label: '', lines: ['x'.repeat(rnd(120))] }] }); k.saveAll(); }
        else if (what === 6) { some.items.splice(rnd(some.items.length + 1), 1); k.saveAll(); }
        else if (what === 7) k.switchPlaylist(some.id);
        else if (what === 8) { const id = `ai${++made}`; if (c.weather === 'fine' && c.assistant(id)) { added.add(id); k.onPlaylistsChanged({ by: 'assistant' }); } }
        else if (what === 9) { c.weather = ['fine', 'fine', 'slow', 'away', 'full', 'lost'][rnd(6)]; said[said.length - 1] = `[${c.weather}]`; }
        else {
          // With no room in the window's storage the disk is the only copy: it has to have been reached.
          if (room !== Infinity) { c.weather = 'fine'; await c.pass(140000); }
          if (what === 10) k.flushOnClose();
          const was = shown(k), active = k.active();
          k.end();
          c.weather = 'fine';
          await c.pass(rnd(2) ? 5000 : 0);
          k = start(c);
          await c.pass(9000);
          const now = shown(k), at = `run ${run}: ${said.join(', ')}`, had = new Set(was.map((p) => p.id));
          assert.deepEqual(now.filter((p) => had.has(p.id) || !added.has(p.id)), was, at);
          assert.equal(k.active(), active, at);
          for (const id of added) assert.ok(now.some((p) => p.id === id), `${at}: the assistant's ${id} is gone`);
        }
        await c.pass([0, 50, 500, 3000][rnd(4)]);
      }
      c.weather = 'fine';
      await c.pass(140000);
      k.saveAll();
      await c.pass(5000);
      assert.ok(k.settled(), `run ${run}: never saved once the server was back`);
      assert.deepEqual(JSON.parse(c.disk.text).playlists, shown(k), `run ${run}: the disk differs`);
      assert.equal(shown(k).filter((p) => p.isDefault).length, 1, `run ${run}: one Default`);
      k.end();
    }
  });
}

test('pictures are written once and come back in every place they were', () => {
  const c = computer(random(5)), k = start(c), rnd = random(9);
  const picture = (n) => `data:image/png;base64,${String(n).repeat(3000)}`;
  for (let i = 0; i < 30; i++) k.list()[0].items.push({ id: `s${i}`, type: 'slides', blocks: [{ image: picture(rnd(4)), layers: [{ src: picture(rnd(4)), name: '\u0000not a picture', w: null }] }] });
  const was = shown(k);
  k.saveAll();
  return c.pass(2000).then(() => {
    assert.ok(c.disk.text.length < 40000, 'each picture once');
    c.store.clear();
    k.end();
    const again = start(c);
    return c.pass(2000).then(() => assert.deepEqual(shown(again), was));
  });
});
