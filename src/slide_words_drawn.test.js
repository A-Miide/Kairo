'use strict';
// What a sermon slide says in the edit panel is what it shows: every design draws the slide's heading, words, subtitle
// and scriptures, and an edit to any of them reaches the slide.
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('./sermon_slides.js');

const kit = S.kitById(S.KITS[0].id);
const slide = (layout, gen) => {
  const item = { blocks: [{ text: '', gen: { label: '', lines: [], refs: [], ...gen, footer: 'Grace Church' } }] };
  return S.restyleSlides(item, { kit: kit.id, layout, style: 'glow' })[0];
};
const shown = (block) => block.layers.filter(l => l.type === 'text' && l.visible !== false && !l.decor).map(l => l.customText).join(' | ');
const words = 'Now faith is the substance of things hoped for';
const layouts = S.LAYOUTS.map(l => l.id);

test('a Bible passage keeps its reference as its heading in every design', () => {
  for (const layout of layouts) {
    const text = shown(slide(layout, { kind: 'story', label: 'Hebrews 11:1', lines: [words] })).replace(' | 11:1', ' 11:1');
    assert.match(text, /Hebrews 11:1/, layout);
    assert.doesNotMatch(text, /Introduction|story/, layout);
  }
});

test('a heading the sermon gives a part is drawn, and nothing is made up for a slide without one', () => {
  for (const layout of layouts) {
    const named = shown(slide(layout, { kind: 'point', label: 'Conclusion', lines: [words] }));
    assert.match(named, /Conclusion/, layout);
    assert.doesNotMatch(shown(slide(layout, { kind: 'story', lines: [words] })), /Introduction|story/, layout);
  }
});

test('scriptures and a subtitle are drawn in every design', () => {
  for (const layout of layouts) {
    for (const kind of ['title', 'point', 'story', 'section', 'closing']) {
      const text = shown(slide(layout, { kind, n: kind === 'point' ? 1 : undefined, label: kind === 'point' ? 'Point 1 of 3' : '', refs: ['Romans 4:18'], lines: kind === 'title' ? ['Faith', 'A study in Hebrews'] : [words] }));
      assert.match(text, /Romans 4:18/, `${layout} ${kind}`);
      if (kind === 'title') assert.match(text, /A study in Hebrews/, layout);
    }
  }
});

test('an edit reaches the slide even where it had no such words before', () => {
  for (const layout of layouts) {
    const bare = slide(layout, { kind: 'point', n: 1, label: 'Point 1 of 3', lines: [words] });
    assert.match(shown(S.withParts(bare, { refs: ['Romans 4:18'] })), /Romans 4:18/, layout);
    assert.match(shown(S.withParts(bare, { label: 'Remember' })), /Remember/, layout);
    const verse = slide(layout, { kind: 'story', label: 'Hebrews 11:1', lines: [words] });
    assert.doesNotMatch(shown(S.withParts(verse, { label: '' })), /Hebrews|Introduction/, layout);
    const title = slide(layout, { kind: 'title', lines: ['Faith'] });
    assert.match(shown(S.withParts(title, { lines: ['Faith', 'A study in Hebrews'] })), /A study in Hebrews/, layout);
  }
});

test('scriptures taken away leave no empty pill behind', () => {
  const b = slide('left', { kind: 'point', n: 1, label: 'Point 1 of 3', lines: [words], refs: ['Romans 4:18', 'Hebrews 11:1'] });
  assert.ok(b.layers.some(l => l.id === 'ss-chip-1'));
  const one = S.withParts(b, { refs: ['Romans 4:18'] });
  assert.ok(!one.layers.some(l => /^ss-chip-1/.test(l.id)));
});

test('line breaks typed in the panel stay on the slide', () => {
  const b = S.withParts(slide('left', { kind: 'point', n: 1, label: 'Point 1 of 3', lines: [words] }), { lines: ['Now faith', 'is the substance'] });
  assert.equal(b.layers.find(l => l.id === 'ss-headline').customText, 'Now faith\nis the substance');
  assert.deepEqual(S.syncText(b).gen.lines, ['Now faith', 'is the substance']);
});

test('words cleared stay cleared, and a heading line deleted is gone', () => {
  const b = slide('left', { kind: 'story', label: 'Hebrews 11:1', lines: [words] });
  assert.equal(S.withText(b, words).gen.label, '');
  assert.equal(S.withText(b, words).gen.lines[0], words);
  assert.deepEqual(S.withText(b, 'Hebrews 11:1').gen.lines, []);
  assert.equal(S.withText(b, '').text, '');
});

test('what was styled by hand stays through an edit, and a part taken off stays off', () => {
  const b = slide('left', { kind: 'point', n: 1, label: 'Point 1 of 3', lines: [words], refs: ['Romans 4:18'] });
  b.layers = b.layers.filter(l => l.id !== 'ss-number').map(l => (l.id === 'ss-headline' ? { ...l, color: '#112233', font: { ...l.font, size: 61 } } : l));
  b.layers.push({ id: 'own', type: 'text', name: 'Mine', visible: true, customText: 'Mine', pos: { x: 0, y: 0, w: 9, h: 9 } });
  const next = S.withParts(b, { lines: ['Only believe'], label: 'Remember' });
  const head = next.layers.find(l => l.id === 'ss-headline');
  assert.deepEqual([head.customText, head.color, head.font.size], ['Only believe', '#112233', 61]);
  assert.ok(next.layers.some(l => l.id === 'own'));
  assert.ok(!next.layers.some(l => l.id === 'ss-number'));
});

test('the deck’s own colours and photo stay when an edit adds a part', () => {
  const item = { blocks: [{ text: '', gen: { kind: 'point', label: '', lines: [words], refs: [], n: 1 } }] };
  const b = S.restyleSlides(item, { kit: kit.id, layout: 'left', style: 'glow', colors: { accent: '#12ab34' } })[0];
  assert.equal(S.withParts(b, { label: 'Remember' }).layers.find(l => l.id === 'ss-label').color, '#12ab34');
});

test('a change in the full editor doesn’t rewrite the heading or drop scriptures the design has no room for', () => {
  for (const layout of layouts) {
    const refs = ['Romans 4:18', 'Hebrews 11:1', 'James 2:17', 'Mark 11:22', 'John 3:16'];
    const b = slide(layout, { kind: 'point', n: 1, label: 'Point 1 of 3', lines: [words], refs });
    b.layers = b.layers.map(l => (l.id === 'ss-headline' ? { ...l, color: '#112233' } : l));
    const synced = S.syncText(b);
    assert.equal(synced.gen.label, 'Point 1 of 3', layout);
    assert.deepEqual(synced.gen.refs, refs, layout);
    assert.deepEqual(synced.gen.lines, [words], layout);
  }
});

test('a reference written its own way is still the slide’s heading, as the contents list shows it', () => {
  const o = S.readText('Theme: Faith\n1) Faith pleases God\n2) Faith comes by hearing\n3) Faith works by love');
  const parts = S.partsOf(o), point = parts.find(p => p.kind === 'point');
  o.items.find(i => i.kind === 'point').verses = [{ ref: 'Hebrews chapter eleven', text: 'Now faith is the substance of things hoped for' }];
  const verse = S.partsOf(o).find(p => p.kind === 'verse');
  const deck = S.build(o, { include: new Set([point.id, verse.id]) });
  assert.match(shown(deck.find(b => b.gen.part === verse.id)), /Hebrews chapter eleven/);
});

test('a slide changed by hand still takes what the panel makes of it, and the points’ new numbers', () => {
  const item = S.newDeck(S.readText('Theme: Faith\n1) Faith pleases God\n2) Faith comes by hearing\n3) Faith works by love'), { kit: kit.id, layout: 'left' });
  const at = (n) => item.blocks.findIndex(b => b.gen.lines[0].startsWith(n));
  const edit = (i, words) => { item.blocks[i] = S.withParts(item.blocks[i], { lines: [words] }); item.blocks[i].gen.edited = true; item.blocks[i].layers.find(l => l.id === 'ss-headline').color = '#112233'; };
  edit(at('Faith works'), 'Love at work');
  const first = item.blocks[at('Faith pleases')].gen.part, last = item.blocks[at('Love')].gen.part;
  item.sermon.include = item.sermon.include.filter(id => id !== first);
  item.blocks = S.regenerate(item);
  assert.equal(item.blocks[at('Love')].gen.label, 'Point 2 of 2');
  assert.match(shown(item.blocks[at('Love')]), /Point 2 of 2/);
  item.sermon.kinds = { [last]: 'section' };
  item.blocks = S.regenerate(item);
  const now = item.blocks[at('Love')];
  assert.equal(now.gen.kind, 'section');
  assert.doesNotMatch(shown(now), /Point/);
  assert.equal(now.layers.find(l => l.id === 'ss-headline').color, '#112233', 'styled by hand');
  assert.equal(now.gen.edited, true);
});
