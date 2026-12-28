'use strict';
// Many random edits to sermon slides, in every design: after each one the slide shows what its list says, nothing it used to
// say is left behind, and reading the slide back changes nothing. The edits follow a fixed sequence, so a failure comes back.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('./sermon_slides.js');

const RUNS = Number(process.env.KAIRO_RUNS || 12);
const kit = S.KITS[0].id;
const letters = (n) => String(n).split('').map((d) => 'abcdefghij'[d]).join('');
function sequence(seed) {
  let x = seed * 2654435761 >>> 0 || 1;
  const next = (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
  let made = 0;
  const word = () => `W${letters(++made)}`;   // never used twice, so an old word on the slide is found
  return { next, word, words: (n) => Array.from({ length: n }, word).join(' ') };
}
const shown = (b) => b.layers.filter((l) => l.type === 'text' && l.visible !== false && !l.decor).map((l) => l.customText).join(' ').replace(/\s+/g, ' ');
const plain = (gen) => JSON.stringify([gen.label || '', (gen.lines || []).filter(Boolean), gen.refs || []]);

function check(block, gone, at) {
  const text = shown(block), low = text.toLowerCase(), g = block.gen;
  for (const w of [g.label, ...(g.lines || [])].join(' ').split(/\s+/).filter((x) => /^W[a-j]+$/.test(x))) assert.ok(low.split(/[^a-z]+/).includes(w.toLowerCase()), `${at}: "${w}" is in the list, not on the slide: ${text}`);
  if (g.refs?.length) assert.ok(text.includes(g.refs[0]), `${at}: ${g.refs[0]} isn't on the slide: ${text}`);
  for (const w of gone) assert.ok(!low.split(/[^a-z]+/).includes(w.toLowerCase()), `${at}: "${w}" was taken away and is still on the slide: ${text}`);
  for (const l of block.layers.filter((x) => x.type === 'text')) for (const k of ['x', 'y', 'w', 'h']) assert.ok(Number.isFinite(l.pos[k]), `${at}: ${l.id} has no ${k}`);
  assert.equal(new Set(block.layers.map((l) => l.id)).size, block.layers.length, `${at}: two layers with one id`);
  assert.equal(plain(S.syncText(block).gen), plain(g), `${at}: reading the slide back changed its words`);
}

const REFS = ['Romans 4:18', 'Hebrews 11:1', 'Psalms 23:1', 'John 3:16', 'Isaiah 40:31'];
for (const { id: layout } of S.LAYOUTS) {
  test(`random edits in the ${layout} design`, () => {
    for (let run = 1; run <= RUNS; run++) {
      const r = sequence(run * 7919 + layout.length), kind = ['title', 'point', 'story', 'section', 'closing'][run % 5];
      const gen = { kind, label: kind === 'title' ? '' : r.words(1 + r.next(3)), lines: [r.words(1 + r.next(6))], refs: r.next(2) ? [REFS[r.next(5)]] : [], footer: 'Grace Church' };
      let block = S.restyleSlides({ blocks: [{ text: '', gen }] }, { kit, layout, style: 'glow' })[0];
      let at = `${layout} ${kind} run ${run}`;
      check(block, [], at);
      for (let step = 0; step < 6; step++) {
        const was = [block.gen.label, ...block.gen.lines].join(' ').split(/\s+/), edit = {};
        const what = r.next(4);
        if (what === 0) edit.label = r.next(4) ? r.words(1 + r.next(3)) : '';
        else if (what === 1) edit.lines = Array.from({ length: 1 + r.next(kind === 'title' ? 2 : 3) }, () => r.words(1 + r.next(5)));
        else if (what === 2) edit.refs = REFS.slice(0, r.next(3));
        else Object.assign(edit, { label: r.words(2), lines: [r.words(3)] });
        if (kind === 'title' && edit.label != null) delete edit.label;
        block = S.withParts(block, edit);
        at += ` > ${JSON.stringify(edit)}`;
        const now = new Set([block.gen.label, ...block.gen.lines].join(' ').split(/\s+/));
        check(block, was.filter((w) => /^W/.test(w) && !now.has(w)), at);
      }
    }
  });
}

test('the words of a slide written out and read back are the same slide', () => {
  for (const { id: layout } of S.LAYOUTS) for (let run = 1; run <= RUNS; run++) {
    const r = sequence(run * 104729);
    const gen = { kind: 'point', n: 1, label: r.next(3) ? r.words(2) : '', lines: Array.from({ length: 1 + r.next(3) }, () => r.words(1 + r.next(5))), refs: REFS.slice(0, r.next(3)), footer: '' };
    const block = S.restyleSlides({ blocks: [{ text: '', gen }] }, { kit, layout, style: 'glow' })[0];
    const text = S.withParts(block, {}).text;
    assert.equal(plain(S.withText(block, text).gen), plain(gen), `${layout} run ${run}: ${JSON.stringify(text)}`);
  }
});

test('a part moved by hand stays where it was put while the words change', () => {
  for (const { id: layout } of S.LAYOUTS) {
    const r = sequence(layout.length + 3);
    const block = S.restyleSlides({ blocks: [{ text: '', gen: { kind: 'point', n: 1, label: r.words(2), lines: [r.words(4)], refs: ['Romans 4:18'], footer: '' } }] }, { kit, layout, style: 'glow' })[0];
    const main = block.layers.find((l) => l.id === 'ss-headline');
    const moved = { ...block, layers: block.layers.map((l) => (l === main ? { ...l, pos: { ...l.pos, x: 7, y: 11 } } : l)) };
    const next = S.withParts(moved, { lines: [r.words(5)] }), after = next.layers.find((l) => l.id === 'ss-headline');
    assert.deepEqual([after.pos.x, after.pos.y], [7, 11], layout);
    assert.ok(shown(next).includes(next.gen.lines[0].split(' ')[0]), layout);
  }
});
