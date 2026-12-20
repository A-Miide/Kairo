// A theme picked for an output reaches the output, and every screen that shares its picture.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, 'app_outputs.js'), 'utf8');
const from = src.indexOf('function pickOutputTheme('), to = src.indexOf('function buildThemeSelect(');
const load = (settings, across = {}) => {
  const ctx = vm.createContext({
    settings, outputsAcross: () => across, outputThemeMap: () => ({ ...settings.outputThemes }),
    saveSettingsPatch() {}, applyOutputThemes() {}, applyOutputStyles() { ctx.sent = (ctx.sent || 0) + 1; },
  });
  vm.runInContext(src.slice(from, to), ctx);
  return ctx;
};

test('picking a theme changes that output only', () => {
  const ctx = load({ outputThemes: { a: 'x', b: 'x' } });
  ctx.pickOutputTheme('a', 'y');
  assert.deepEqual({ ...ctx.settings.outputThemes }, { a: 'y', b: 'x' });
});
test('screens sharing one picture change together', () => {
  const one = { members: ['a', 'b'] };
  const ctx = load({ outputThemes: { a: 'x', b: 'x', c: 'x' } }, { a: one, b: one });
  ctx.pickOutputTheme('b', 'y');
  assert.deepEqual({ ...ctx.settings.outputThemes }, { a: 'y', b: 'y', c: 'x' });
});
test('a new theme puts the words where it says, and keeps the rest of the screen\'s own style', () => {
  const box = { x: 0.55, y: 0.3, w: 0.4, h: 0.4 };
  const ctx = load({ outputThemes: { a: 'x', b: 'x' }, screenStyles: { a: { words: { box, color: '#ffffff' }, overlay: 20 }, b: { words: { box } } } });
  ctx.pickOutputTheme('a', 'y');
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.settings.screenStyles)), { a: { words: { color: '#ffffff' }, overlay: 20 }, b: { words: { box } } });
  assert.equal(ctx.sent, 1);   // the screens are told, not only the settings
  ctx.pickOutputTheme('b', 'y');
  assert.equal(ctx.settings.screenStyles.b, undefined);
});
