// A song's title being said offers the song; it goes up only when a line of it is sung. A slide of a deck goes up as before.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { decide } = require('./auto_show.js');

const SCREEN = { listening: true, master: true, live: null, following: null, singing: false, movedAt: 0, byHand: false, now: 1e9 };

const src = fs.readFileSync(path.join(__dirname, 'service_follower.js'), 'utf8');
const at = src.indexOf('function onSlideHeard(');
const run = (kind) => {
  const sent = [], offered = [];
  const ctx = vm.createContext({
    slideEntries: new Map([['k', { itemId: 'a', index: 0, kind }]]), itemAnywhere: (id) => ({ id, auto: true }), debugLog() {},
    autoShow: (item, e) => { const { act } = decide({ itemId: item.id, armed: item.auto, ...e }, SCREEN); if (act === 'show') sent.push(item.id); return act; },
    window: { KairoSlideOffer: (o) => offered.push(o.itemId) },
  });
  vm.runInContext(src.slice(at, src.indexOf('\n}', at) + 2), ctx);
  ctx.onSlideHeard({ slides: [{ key: 'k', auto: true, confidence: 1 }] });
  return { sent, offered };
};

test('a song whose title is said is offered, not put up', () => assert.deepEqual(run('song'), { sent: [], offered: ['a'] }));
test('a slide of a deck on Auto-Deploy still goes up', () => assert.deepEqual(run(undefined), { sent: ['a'], offered: [] }));
