// Tests for src/lighting.js — which look a slide going live calls: its own, its item's, or its song section's.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

const CONFIG = {
  enabled: true, protocol: 'artnet', address: '255.255.255.255', cueHost: '127.0.0.1', cuePort: 21600,
  fixtures: [{ id: 'fx', name: 'Wash', kind: 'rgb', universe: 1, address: 1, group: 'Front' }],
  scenes: ['verse', 'chorus', 'item', 'own'].map(id => ({ id, name: id, fade: 0, levels: [], cue: null })),
  sections: { Verse: 'verse', Chorus: 'chorus' }, swatches: [],
};

async function load(enabled = true) {
  const calls = [], problems = [];
  const node = () => ({ appendChild() {}, append() {}, addEventListener() {}, setAttribute() {}, classList: { toggle() {}, add() {}, remove() {}, contains: () => true }, style: {} });
  const sandbox = {
    console, setTimeout, clearTimeout, SERVER: 'http://x',
    document: { readyState: 'complete', createElement: node, head: node(), getElementById: () => null, addEventListener() {}, activeElement: null },
    // Songs' slides with their section labels; a deck has none.
    slidesFor: (item) => item.slides,
    sectionTypeClass: (label) => { const m = /^(verse|chorus|bridge)/i.exec(String(label || '')); return m ? `sec-${m[1].toLowerCase()}` : null; },
    fetch: async (url, init) => {
      const body = init && init.body ? JSON.parse(init.body) : undefined;
      if (url.endsWith('/api/lighting/go')) calls.push(body.scene);
      const status = { scene: body && body.scene };
      return { ok: true, json: async () => (url.endsWith('/api/lighting') ? { config: { ...JSON.parse(JSON.stringify(CONFIG)), enabled }, status: {} } : { status }) };
    },
  };
  sandbox.window = sandbox;
  sandbox.window.KairoLightsSetupLogic = require('./lights_setup_logic.js');
  sandbox.window.kairoProblem = (msg, key) => problems.push(['on', key]);
  sandbox.window.kairoProblemCleared = (key) => problems.push(['off', key]);
  sandbox.window.KairoUI = { el: () => node(), toggle: () => node(), headSwitch: () => node() };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(require.resolve('./lighting.js'), 'utf8'), sandbox);
  await new Promise(r => setTimeout(r, 10)); // the setup loads
  const settle = () => new Promise(r => setTimeout(r, 5));
  return { L: sandbox.KairoLighting, calls, problems, settle };
}

const song = (extra = {}) => ({ id: 'song', type: 'song', slides: [{ label: 'Verse 1' }, { label: 'Verse 1' }, { label: 'Chorus' }, { label: 'Bridge' }], ...extra });

test('a song section calls its look once, and again only when the section changes', async () => {
  const { L, calls, settle } = await load();
  const item = song();
  L.onSlide(item, 0, ''); await settle();
  L.onSlide(item, 1, 'song:0'); await settle();
  L.onSlide(item, 2, 'song:1'); await settle();
  L.onSlide(item, 3, 'song:2'); await settle();
  assert.deepEqual(calls, ['verse', 'chorus'], 'the second verse slide and an unset Bridge call nothing');
});

test("a slide's own look wins, then the item's when it first goes live, then the section's", async () => {
  const { L, calls, settle } = await load();
  const item = song({ light: 'item', slideLights: { 2: 'own' } });
  L.onSlide(item, 0, 'other:0'); await settle();
  L.onSlide(item, 1, 'song:0'); await settle();
  L.onSlide(item, 2, 'song:1'); await settle();
  assert.deepEqual(calls, ['item', 'verse', 'own']);
});

test('a deck has no sections; the workspace lists the section names', async () => {
  const { L, calls, settle } = await load();
  L.onSlide({ id: 'deck', type: 'slides', slides: [{ label: 'Chorus' }] }, 0, ''); await settle();
  assert.deepEqual(calls, []);
  assert.deepEqual([...L.sectionNames()], ['Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Bridge', 'Tag', 'Solo', 'Outro']);
});

test('the guided setup takes the setup the server hands back, and save says whether it was kept', async () => {
  const { L } = await load();
  L.adopt({ config: { ...CONFIG, fixtures: [] }, status: { scene: 'chorus' } });
  assert.equal(L.config().fixtures.length, 0);
  assert.equal(L.status().scene, 'chorus');
  assert.equal(await L.save(true), true, 'the stand-in server keeps it');
  assert.equal(L.lastError(), '');
});

test('looks with sending off raise the status dot, a deliberate hand back to the desk does not, and turning sending on clears it', async () => {
  const { L, problems } = await load(false);
  assert.deepEqual(problems.filter(p => p[1] === 'lighting-not-sending').pop(), ['on', 'lighting-not-sending']);
  L.config().enabled = true; await L.save(true);
  assert.deepEqual(problems.filter(p => p[1] === 'lighting-not-sending').pop(), ['off', 'lighting-not-sending']);
  await L.handBack();
  assert.deepEqual(problems.filter(p => p[1] === 'lighting-not-sending').pop(), ['off', 'lighting-not-sending'], 'handed back on purpose, so no problem');
  assert.equal(L.config().enabled, false);
});
