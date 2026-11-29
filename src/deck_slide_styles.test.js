// Tests for bindDeckSlideStyles (service_slides_model.js): a deck slide's full-edit changes stay with the slide.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');

const src = fs.readFileSync(__dirname + '/service_slides_model.js', 'utf8');
const start = src.indexOf('function bindDeckSlideStyles');
const end = src.indexOf('function slidesFor');
const ctx = {};
vm.createContext(ctx);
vm.runInContext(src.slice(start, end) + ';globalThis.bind = bindDeckSlideStyles;', ctx);

const deck = () => ({ type: 'slides', blocks: [{ text: 'A' }, { text: 'B' }, { text: 'C' }], slideStyles: { 1: { verse: { customText: 'B edited' } } } });

test('a saved deck moves its changes onto its slides, and reads and writes them through the same name', () => {
  const item = deck();
  ctx.bind(item);
  assert.deepEqual(item.blocks[1].style, { verse: { customText: 'B edited' } });
  assert.equal(item.slideStyles[1].verse.customText, 'B edited');
  assert.equal(item.slideStyles?.[0], undefined);
  item.slideStyles[2] = { verse: { customText: 'C edited' } };
  assert.equal(item.blocks[2].style.verse.customText, 'C edited');
  delete item.slideStyles[2];
  assert.equal(item.blocks[2].style, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(item.slideStyles)), { 1: { verse: { customText: 'B edited' } } });
  assert.equal('slideStyles' in JSON.parse(JSON.stringify(item)), false, 'saved on the slides, not twice');
});

test('duplicating, moving and deleting slides keeps each slide its own changes', () => {
  const item = deck();
  ctx.bind(item);
  item.blocks.splice(1, 0, JSON.parse(JSON.stringify(item.blocks[0])));   // duplicate A
  assert.equal(item.slideStyles[2].verse.customText, 'B edited', 'B moved down and kept its change');
  assert.equal(item.slideStyles[1], undefined, 'the copy of A has none');
  const [b] = item.blocks.splice(2, 1); item.blocks.unshift(b);           // move B to the top
  assert.equal(item.slideStyles[0].verse.customText, 'B edited');
  item.blocks.splice(0, 1);                                              // delete B
  assert.deepEqual(Object.keys(item.slideStyles), []);
});

test('a whole set written at once (undo) goes to the slides by position', () => {
  const item = deck();
  ctx.bind(item);
  item.slideStyles = { 0: { verse: { customText: 'A again' } } };
  assert.equal(item.blocks[0].style.verse.customText, 'A again');
  assert.equal(item.blocks[1].style, undefined);
});
