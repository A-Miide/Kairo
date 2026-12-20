// The output lists before the saved settings have arrived: nothing may be created and saved over the saved ones.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, 'app_outputs.js'), 'utf8');
const from = src.indexOf('function genOutputId('), to = src.indexOf('// Blackmagic DeckLink outputs');
const load = (settingsFetched, settings) => {
  const saved = [];
  const ctx = vm.createContext({ settingsFetched, settings, nativeSenderLabel: () => 'Syphon', saveSettingsPatch: (p) => saved.push(p) });
  vm.runInContext(src.slice(from, to), ctx);
  return { ctx, saved };
};

test('asked too early, the lists are empty and nothing is saved', () => {
  const { ctx, saved } = load(false, {});
  assert.equal(ctx.ndiOutputs().length, 0);
  assert.equal(ctx.syphonOutputs().length, 0);
  assert.equal(saved.length, 0);
  assert.equal(ctx.settings.ndiOutputs, undefined);
});
test('a new install gets one of each, saved once', () => {
  const { ctx, saved } = load(true, {});
  assert.equal(ctx.ndiOutputs()[0].name, 'NDI Output');
  assert.equal(ctx.syphonOutputs()[0].name, 'Syphon Output');
  assert.equal(ctx.ndiOutputs()[0].id, saved[0].ndiOutputs[0].id);
  assert.equal(saved.length, 2);
});
test('saved outputs stay as they are', () => {
  const { ctx, saved } = load(true, { ndiOutputs: [{ id: 'ndi-a' }, { id: 'ndi-b' }], syphonOutputs: [] });
  assert.deepEqual(ctx.ndiOutputs().map(o => o.id), ['ndi-a', 'ndi-b']);
  assert.equal(ctx.syphonOutputs().length, 0);
  assert.equal(saved.length, 0);
});
