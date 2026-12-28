// The same words in an old deck and a new one: which of them the speaker brings up.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, 'service_follower.js'), 'utf8');
const ctx = vm.createContext({ isPictureBlock: (b) => !!b.image, imageTriggerPhrase: (b) => b.trigger || '' });
vm.runInContext(src.slice(src.indexOf('function madeAt('), src.indexOf('let slidesDirty = true')), ctx);

const day = (d) => new Date(2026, 11, d).getTime().toString(36);
const deck = (d, name, auto, text = 'Faith comes by hearing the word') => ({ id: `slides-${day(d)}-${name}`, type: 'slides', auto, blocks: [{ text }] });
const names = (items) => Array.from(items, (x) => (x.it || x).id.split('-')[2]);

test('slides are found in the deck on screen, then the open playlist, then the newest file', () => {
  const a = { id: 'a', items: [deck(1, 'old', true), deck(20, 'new', false)] };
  const b = { id: 'b', items: [deck(2, 'openold', true), deck(9, 'opennew', true)] };
  assert.deepEqual(names(ctx.itemsToFind([a, b], 'b', null)), ['opennew', 'openold', 'new', 'old']);
  assert.deepEqual(names(ctx.itemsToFind([a, b], 'b', a.items[0].id)), ['old', 'opennew', 'openold', 'new'], 'the one on screen is not left for a copy of it');
});

test('of two decks that open the same way the newest stands for both', () => {
  assert.deepEqual(names(ctx.decksToFind([deck(1, 'old', true), deck(20, 'new', true)], null)), ['new']);
  assert.deepEqual(names(ctx.decksToFind([deck(1, 'old', true), deck(20, 'new', false)], null)), [], 'an older one does not come up in place of a newer one that is not set to');
  assert.deepEqual(names(ctx.decksToFind([deck(1, 'old', true, 'Faith comes, by hearing: the Word.'), deck(20, 'new', true)], null)), ['new'], 'commas and capitals aside');
  assert.deepEqual(names(ctx.decksToFind([deck(1, 'other', true, 'Walking in the light of God'), deck(20, 'new', true)], null)), ['new', 'other']);
});

test('an id that holds no date counts as old, and a playlist without dates keeps its order', () => {
  const plain = (id) => ({ id, type: 'slides', auto: true, blocks: [{ text: id }] });
  assert.equal(ctx.madeAt(plain('slides-1')), 0);
  assert.equal(ctx.madeAt(plain('imported')), 0);
  assert.deepEqual(Array.from(ctx.itemsToFind([{ id: 'p', items: [plain('x'), plain('y'), plain('z')] }], 'p', null), (e) => e.it.id), ['x', 'y', 'z']);
});
