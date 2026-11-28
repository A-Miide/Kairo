'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { makeLru } = require('./dom_raster.js');

test('the picture cache keeps only its newest entries, a read counting as use', () => {
  const c = makeLru(3);
  ['a', 'b', 'c'].forEach(k => c.set(k, k.toUpperCase()));
  assert.equal(c.get('a'), 'A');   // a is now the newest
  c.set('d', 'D');                 // b, the oldest, goes
  assert.equal(c.has('b'), false);
  assert.deepEqual(['a', 'c', 'd'].map(k => c.has(k)), [true, true, true]);
  assert.equal(c.size, 3);
  c.set('c', 'C2');                // replacing does not grow it
  assert.equal(c.size, 3);
  assert.equal(c.get('c'), 'C2');
  c.delete('a');
  assert.equal(c.size, 2);
});
