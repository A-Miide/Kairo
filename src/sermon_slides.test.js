// Tests for src/sermon_slides.js: plain node:test, no DOM.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('./sermon_slides.js');

// A pasted outline laid out as pastors' files are: header lines, a story, numbered points with
// references after a dash, typed verses under them, a section line, a closing, then a note.
const PASTED = [
  'GRACE CHAPEL INTERNATIONAL',
  'Prophetic Theme: I AM REDEEMED – Isa. 8:18',
  'Teaching series: UNLOCKING THE SUPERNATURAL – Jhn. 3:8',
  'There is this story of a lion cub that grew up among the sheep and never knew it could roar until one day an old lion came down to the river and showed it its reflection in the water.',
  '1. Abraham had to suspend his natural senses to obtain the promise, against hope believing in hope – Rom. 4:16-21/Heb. 11:17-19',
  'Rom 4:16-21',
  '16 Therefore it is of faith, that it might be by grace; to the end the promise might be sure to all the seed.',
  '2. Gideon had to suspend his natural senses to deliver Israel – Judg.6:1-16 / Judg. 7:1-20',
  '3. Daniel had to suspend his natural senses to survive among hungry lions – Dan. 6:10-23',
  'But who am I?',
  '4. I am redeemed, a spirit being in human flesh – Jhn. 3:5/Act. 14:11',
  'Jesus is Lord!',
  'Note:',
  '5. Next Sunday is our second service in the series.',
].join('\n');

test('a pasted outline is read from its layout', () => {
  const o = S.readText(PASTED);
  assert.ok(o, 'read as an outline');
  const kinds = o.items.map(i => i.kind);
  assert.deepEqual(kinds, ['story', 'point', 'point', 'point', 'section', 'point', 'closing', 'note']);
  assert.deepEqual(o.items[1].refs, ['Rom. 4:16-21', 'Heb. 11:17-19']);
  assert.equal(o.items[1].verses[0].ref, 'Rom 4:16-21');
});

test('a document that is not an outline is left alone', () => {
  assert.equal(S.readText('Amazing grace, how sweet the sound\nThat saved a wretch like me\nI once was lost'), null);
});

test('every reference is written out the same way', () => {
  assert.equal(S.normaliseRef('Rom. 4:16-21'), 'Romans 4:16–21');
  assert.equal(S.normaliseRef('Judg.6:1-16'), 'Judges 6:1–16');
  assert.equal(S.normaliseRef('Jhn. 3:8'), 'John 3:8');
  assert.equal(S.normaliseRef('1 Cor. 2:10-11'), '1 Corinthians 2:10–11');
  assert.equal(S.normaliseRef('Isa. 8:18 –'), 'Isaiah 8:18');
  assert.equal(S.normaliseRef('Mak. 16:15-16, 20'), 'Mark 16:15–16, 20');
  assert.equal(S.normaliseRef('Ps 23:1'), 'Psalm 23:1');
  assert.equal(S.normaliseRef('Phil 4:13'), 'Philippians 4:13');
  assert.equal(S.normaliseRef('the next point'), null);
});

test('no word of the document is dropped: a long point goes on a second slide', () => {
  const long = 'Abraham had to suspend his natural senses to obtain the promise, against hope believing in hope. ' + 'And he did not waver through unbelief regarding the promise of God, but was strengthened in faith giving glory to God, '.repeat(3);
  const deck = S.build({ header: [{ text: 'T' }], titleIndex: 0, how: {}, points: [], items: [{ kind: 'point', text: long, refs: [] }] }, { kit: 'midnight', style: 'gradient' });
  const said = deck.filter(b => b.gen.kind === 'point').map(b => b.gen.lines[0]).join(' ');
  assert.equal(said.replace(/\s+/g, ' '), long.trim().replace(/\s+/g, ' '), 'every word is on a slide, in order');
  assert.ok(deck.filter(b => b.gen.kind === 'point').length >= 2);
});

test('the deck: a title, the story, a slide per point with chips, the section and the closing', () => {
  const deck = S.build(S.readText(PASTED), { kit: 'midnight', style: 'gradient' });
  assert.deepEqual(deck.map(b => b.gen.kind), ['title', 'story', 'point', 'point', 'point', 'section', 'point', 'closing']);
  const p1 = deck[2].gen;
  assert.equal(p1.label, 'Point 1 of 4');
  assert.deepEqual(p1.refs, ['Romans 4:16–21', 'Hebrews 11:17–19']);
  assert.equal(deck[2].layers.find(l => l.id === 'ss-headline').customText, p1.lines[0]);
  assert.match(p1.lines[0], /against hope/, 'the whole point is on the slide');
  assert.match(deck[2].notes, /against hope/);
  assert.deepEqual(deck[0].gen.refs, ['Isaiah 8:18', 'John 3:8']);
  // The note is the presenter's, not a slide.
  assert.match(deck[deck.length - 1].presenterNote, /Next Sunday/);

});

test('the operator chooses the parts: leave a point out, put a typed verse in', () => {
  const o = S.readText(PASTED);
  const parts = S.partsOf(o);
  assert.ok(parts.some(p => p.kind === 'verse' && !p.on), 'typed verses are listed, off');
  assert.ok(parts.some(p => p.kind === 'line' && /GRACE CHAPEL/.test(p.text)), 'set-aside lines are listed');
  const include = new Set(parts.filter(p => p.on).map(p => p.id));
  const second = parts.filter(p => p.kind === 'point')[1];
  const verse = parts.find(p => p.kind === 'verse');
  include.delete(second.id);
  include.add(verse.id);
  const deck = S.build(o, { include });
  const points = deck.filter(b => b.gen.kind === 'point');
  assert.equal(points.length, 3);
  assert.equal(points[1].gen.label, 'Point 2 of 3');
  assert.ok(deck.some(b => b.gen.part === verse.id && b.gen.label === 'Romans 4:16–21'));
});

test('words changed in the slide list go into the text layers, styling kept', () => {
  const deck = S.build(S.readText(PASTED), { kit: 'ember' });
  const b = deck[2];
  const head = b.layers.find(l => l.id === 'ss-headline');
  head.font.size = 90;          // the operator restyled it
  head.color = '#FFFFFF';
  const edited = S.withText(b, 'Point 1 of 4\nAbraham believed against all hope\nScriptures: Romans 4:18');
  const h2 = edited.layers.find(l => l.id === 'ss-headline');
  assert.equal(h2.customText, 'Abraham believed against all hope');
  assert.equal(h2.font.size, 90);
  assert.equal(h2.color, '#FFFFFF');
  assert.equal(edited.layers.find(l => l.id === 'ss-chip-0-text').customText, 'Romans 4:18');
});

test('one part of a sermon slide changes alone, and a scripture taken away leaves its chip empty', () => {
  const b = S.build(S.readText(PASTED), { kit: 'ember' })[2], before = JSON.stringify(b);
  const text = (block, id) => block.layers.find(l => l.id === id)?.customText;
  const refs = S.withParts(b, { refs: ['Rom 4:18'] });
  assert.equal(text(refs, 'ss-chip-0-text'), 'Romans 4:18');
  assert.equal(text(refs, 'ss-chip-1-text') || '', '');
  assert.equal(text(refs, 'ss-headline'), text(b, 'ss-headline'));
  const words = S.withParts(b, { lines: ['Believe'] });
  assert.equal(text(words, 'ss-headline'), 'Believe');
  assert.equal(words.gen.label, b.gen.label);
  assert.equal(JSON.stringify(b), before, 'the slide it came from is untouched');
});

test('words changed on the slide in the full editor come back to the slide text (quick edit shows them)', () => {
  const deck = S.build(S.readText(PASTED), { kit: 'ember' });
  const b = JSON.parse(JSON.stringify(deck[2]));
  b.layers.find(l => l.id === 'ss-headline').customText = 'new';
  const synced = S.syncText(b);
  assert.deepEqual(synced.gen.lines, ['new']);
  assert.ok(synced.text.split('\n').includes('new'));
  // unchanged words leave the slide's own lines alone
  assert.deepEqual(S.syncText(deck[2]).gen.lines, deck[2].gen.lines);
});

test('every part of a slide is an ordinary, editable layer', () => {
  const deck = S.build(S.readText(PASTED), {});
  for (const b of deck) {
    for (const l of b.layers) {
      assert.ok(l.type === 'text' || l.type === 'background' || l.id === 'ss-grain' || l.id === 'ss-vignette', `${l.name} is ${l.type}`);
      if (l.type === 'text') assert.equal(l.binding, 'custom');
    }
  }
});

test('every look reads: text 4.5:1 and the accent 3:1 on both background tones', () => {
  for (const k of S.KITS) assert.deepEqual(S.kitWarnings(k), [], k.name);
});

test('a change to a shared part is found, and applied to every slide and later decks', () => {
  const item = S.newDeck(S.readText(PASTED), { kit: 'ember' });
  const before = item.blocks[2].layers;
  const after = JSON.parse(JSON.stringify(before));
  after.find(l => l.id === 'ss-footer').customText = 'Grace Chapel · November';
  after.find(l => l.id === 'ss-headline').customText = 'Only this slide';
  const changes = S.commonChanges(before, after);
  assert.deepEqual(changes.map(c => c.id), ['ss-footer']);
  item.blocks[2].layers = after;
  S.applyCommon(item, changes, 2);
  for (const b of item.blocks) {
    const f = b.layers.find(l => l.id === 'ss-footer');
    if (f) assert.equal(f.customText, 'Grace Chapel · November');
  }
  item.sermon.kit = 'graphite';
  const again = S.regenerate(item);
  assert.equal(again[0].layers.find(l => l.id === 'ss-footer')?.customText ?? 'Grace Chapel · November', 'Grace Chapel · November');
  assert.ok(again.some(b => b.layers.find(l => l.id === 'ss-footer')?.customText === 'Grace Chapel · November'));
});

test('new spacing on one slide’s words goes to the others and leaves their size; a new size goes only where the old one was', () => {
  const item = S.newDeck(S.readText(PASTED), { kit: 'ember' });
  const heads = () => item.blocks.map(b => b.layers.find(l => l.id === 'ss-headline')).filter(Boolean), at = 2;
  heads().forEach((l, i) => { l.font.size = [60, 80, 100][i % 3]; });
  const sizes = heads().map(l => l.font.size), mine = item.blocks[at].layers.find(l => l.id === 'ss-headline').font.size;
  const change = (font) => { const next = JSON.parse(JSON.stringify(item.blocks[at].layers)); Object.assign(next.find(l => l.id === 'ss-headline').font, font); const c = S.offerChanges(item, item.blocks[at].layers, next, at); item.blocks[at].layers = next; S.applyCommon(item, c, at); return c; };
  change({ lineHeight: 1.77 });
  assert.ok(heads().length > 3 && heads().every(l => l.font.lineHeight === 1.77));
  assert.deepEqual(heads().map(l => l.font.size), sizes);
  change({ size: 71 });
  assert.deepEqual(heads().map(l => l.font.size), sizes.map(s => (s === mine ? 71 : s)));
  assert.ok(S.regenerate(item).every(b => (b.layers.find(l => l.id === 'ss-headline') || { font: { lineHeight: 1.77 } }).font.lineHeight === 1.77), 'slides made later have the spacing');
  heads().forEach((l) => { l.font.size = 50; });
  item.blocks[at].layers.find(l => l.id === 'ss-headline').font.size = 40;
  assert.deepEqual(change({ size: 33 }), [], 'no other slide had that size');
});

test('the operator’s own colours go on every slide, and a look brings its own back', () => {
  const o = S.readText(PASTED);
  const item = S.newDeck(o, { kit: 'ember', colors: { bg: '#102030', accent: '#33CC88' } });
  const bg = item.blocks[2].layers.find(l => l.id === 'ss-bg');
  assert.ok(JSON.stringify(bg).includes('#102030'));
  assert.equal(item.blocks[2].layers.find(l => l.id === 'ss-label').color, '#33CC88');
  delete item.sermon.colors;
  item.blocks = S.regenerate(item);
  assert.ok(!JSON.stringify(item.blocks[2].layers).includes('#102030'));
});

test('a deck made again keeps each edited page, added slides and what was taken out', () => {
  const long = Array.from({ length: 9 }, (_, i) => `Sentence number ${i} says one more thing about grace today.`).join(' ');
  const o = { header: [{ text: 'Grace', refs: [] }], items: [{ kind: 'point', text: long, refs: [], n: 1 }, { kind: 'point', text: 'Second point here', refs: [], n: 2 }], other: [] };
  const item = S.newDeck(o, {}), words = () => item.blocks.map(b => b.text);
  const first = item.blocks.findIndex(b => /1 of 3/.test(b.gen.label)), was = words();
  item.blocks[first] = S.withText(item.blocks[first], `${item.blocks[first].text} EDITED`);
  item.blocks[first].gen.edited = true;
  item.blocks.splice(first + 1, 0, { label: 'Mine', text: 'my own slide' });
  for (const how of [{}, { restyleEdited: true }]) {
    item.blocks = S.regenerate(item, how);
    assert.equal(item.blocks.length, was.length + 1);
    assert.match(item.blocks[first].text, /EDITED/);
    assert.equal(item.blocks[first + 1].text, 'my own slide');
    assert.deepEqual(words().slice(first + 2), was.slice(first + 1), 'the point\'s other pages keep their words');
  }
  item.blocks.pop();
  for (let i = 0; i < 2; i++) { item.blocks = S.regenerate(item); assert.equal(item.blocks.length, was.length, 'a slide taken out stays out'); }
});

test('three layouts, the lower third leaving the top of the slide clear', () => {
  const o = S.readText(PASTED);
  for (const l of S.LAYOUTS) assert.ok(S.newDeck(o, { layout: l.id }).blocks.length > 0, l.id);
  const lower = S.newDeck(o, { layout: 'lower' }).blocks.find(b => b.gen.kind === 'point');
  for (const layer of lower.layers) assert.ok(layer.pos.y >= 700, `${layer.name} sits in the band`);
});

test('each design is a look, a layout and a background that exist, and every look and layout is offered', () => {
  const o = S.readText(PASTED);
  for (const d of S.DESIGNS) {
    assert.ok(S.KITS.some(k => k.id === d.kit), d.kit);
    assert.ok(S.LAYOUTS.some(l => l.id === d.layout), d.layout);
    assert.ok(S.BACKGROUNDS.some(b => b.id === d.style), d.style);
    const deck = S.newDeck(o, d).sermon;
    assert.deepEqual([deck.kit, deck.layout, deck.style], [d.kit, d.layout, d.style]);
  }
  for (const k of S.KITS) assert.ok(S.DESIGNS.some(d => d.kit === k.id), `${k.id} has a design`);
  for (const l of S.LAYOUTS) assert.ok(S.DESIGNS.some(d => d.layout === l.id), `${l.id} is used`);
});

test('any part other slides have is shared: a card change goes to later slides only, when asked', () => {
  const item = S.newDeck(S.readText(PASTED), { kit: 'redcard', layout: 'badge' });
  const at = 3;
  const before = item.blocks[at].layers;
  const after = JSON.parse(JSON.stringify(before));
  const card = after.find(l => l.id === 'ss-card');
  card.corners = [10, 10, 10, 10];
  card.stroke = { enabled: true, color: '#FFFFFF', width: 6 };
  after.find(l => l.id === 'ss-headline').customText = 'Only this slide';
  const changes = S.commonChanges(before, after);
  assert.deepEqual(changes.map(c => c.id), ['ss-card'], 'the headline words are each slide\'s own');
  assert.ok(item.blocks.some((b, i) => i !== at && b.layers.some(l => l.id === 'ss-card')));
  item.blocks[at].layers = after;
  S.applyCommon(item, changes, at, 'after');
  const cardOf = (i) => item.blocks[i].layers.find(l => l.id === 'ss-card');
  assert.deepEqual(cardOf(at + 1).corners, [10, 10, 10, 10]);
  assert.equal(cardOf(at + 1).stroke.width, 6);
  assert.deepEqual(cardOf(1).corners, [70, 300, 80, 80], 'earlier slides keep theirs');
  assert.ok(!item.sermon.common || !item.sermon.common['ss-card'], '"later" is not the deck\'s own style');
});

test('a deck change asks to restyle hand-edited slides; when it does, their words stay', () => {
  const item = S.newDeck(S.readText(PASTED), { kit: 'ember', layout: 'left' });
  const b = item.blocks[2];
  const edited = S.withText(b, 'Point 1 of 4\nAbraham believed against all hope\nScriptures: Romans 4:18');
  edited.gen.edited = true;
  edited.layers.find(l => l.id === 'ss-headline').font.size = 90;
  item.blocks[2] = edited;
  item.sermon.layout = 'centred';
  const kept = S.regenerate(item);
  assert.equal(kept[2].layers.find(l => l.id === 'ss-headline').font.size, 90, 'kept as it was');
  const restyled = S.regenerate(item, { restyleEdited: true });
  const h = restyled[2].layers.find(l => l.id === 'ss-headline');
  assert.equal(h.customText, 'Abraham believed against all hope', 'its words stay');
  assert.equal(h.align, 'center', 'in the new layout');
});

// Layouts other than the one the pasted outline above uses: every one is read as an outline.
const LAYOUTS_READ = {
  'typed 1)': ['Grace Church', 'Theme: Faith', '1) Faith pleases God – Heb. 11:6', '2) Faith comes by hearing – Rom. 10:17', '3) Faith works by love – Gal. 5:6'],
  bullets: ['Grace Church', 'Theme: Faith', '• Faith pleases God – Heb. 11:6', '• Faith comes by hearing – Rom. 10:17', '• Faith works by love – Gal. 5:6'],
  dashes: ['Grace Church', 'Theme: Faith', '- Faith pleases God (Heb. 11:6)', '- Faith comes by hearing (Rom. 10:17)', '- Faith works by love (Gal. 5:6)'],
  roman: ['Grace Church', 'Theme: Faith', 'I. Faith pleases God – Heb. 11:6', 'II. Faith comes by hearing – Rom. 10:17', 'III. Faith works by love – Gal. 5:6'],
  letters: ['Grace Church', 'Theme: Faith', 'A. Faith pleases God – Heb. 11:6', 'B. Faith comes by hearing – Rom. 10:17', 'C. Faith works by love – Gal. 5:6'],
  'Point N:': ['Grace Church', 'Theme: Faith', 'Point 1: Faith pleases God – Heb. 11:6', 'Point 2: Faith comes by hearing – Rom. 10:17', 'Point 3: Faith works by love – Gal. 5:6'],
  'brackets': ['Grace Church', 'Theme: Faith', '1. Faith pleases God [Heb 11:6]', '2. Faith comes by hearing [Rom 10:17]', '3. Faith works by love [Gal 5:6]'],
  'scripture on the next line': ['Grace Church', 'Theme: Faith', '1. Faith pleases God', 'Heb. 11:6', '2. Faith comes by hearing', 'Rom. 10:17', '3. Faith works by love', 'Gal. 5:6'],
  'full book names': ['Grace Church', 'Theme: Faith', '1. Faith pleases God – Hebrews 11:6', '2. Faith comes by hearing – Romans 10:17', '3. Faith works by love – Galatians 5:6'],
  'two points': ['Grace Church', 'Theme: Faith', '1. Faith pleases God – Heb. 11:6', '2. Faith comes by hearing – Rom. 10:17'],
};
for (const [name, lines] of Object.entries(LAYOUTS_READ)) {
  test(`a sermon laid out with ${name} is read`, () => {
    const o = S.readText(lines.join('\n'));
    assert.ok(o, 'read');
    assert.equal(o.how.mode, 'roles');
    const pts = o.items.filter(i => i.kind === 'point');
    assert.equal(pts.length, lines.filter(l => /faith (pleases|comes|works)/i.test(l) && !/^(Grace|Theme)/.test(l)).length);
    assert.equal(pts[0].text, 'Faith pleases God');
    assert.ok(pts.every(p => p.refs.length === 1), 'each point has its scripture');
    assert.ok(S.newDeck(o).blocks.length >= pts.length);
  });
}

test('points without any scripture are still points, and sub-points are not slides', () => {
  const none = S.readText(['Grace', 'Theme: X', '1. Faith pleases God', '2. Faith comes by hearing', '3. Faith works by love'].join('\n'));
  assert.equal(none.items.filter(i => i.kind === 'point').length, 3);
  const sub = S.readText(['Grace', 'Theme: X', '1. Faith pleases God – Heb. 11:6', 'a. without it impossible', 'b. believe He is', '2. Faith comes – Rom. 10:17', '3. Faith works – Gal. 5:6'].join('\n'));
  assert.equal(sub.items.filter(i => i.kind === 'point').length, 3);
  assert.ok(sub.other.includes('without it impossible'), 'a sub-point is offered, not made a slide');
});

test('headings with paragraphs under them: each heading a point, its scriptures found underneath', () => {
  const o = S.readText(['THE POWER OF FAITH', 'Pastor John', 'FAITH PLEASES GOD', 'Without faith it is impossible to please Him. Hebrews 11:6', 'FAITH COMES BY HEARING', 'So then faith comes by hearing. Romans 10:17', 'FAITH WORKS BY LOVE', 'For in Christ neither circumcision avails anything. Galatians 5:6'].join('\n'));
  assert.equal(o.how.mode, 'roles');
  assert.deepEqual(o.items.map(i => i.text), ['FAITH PLEASES GOD', 'FAITH COMES BY HEARING', 'FAITH WORKS BY LOVE']);
  assert.deepEqual(o.items.map(i => i.refs[0]), ['Hebrews 11:6', 'Romans 10:17', 'Galatians 5:6']);
  assert.equal(o.header[0].text, 'THE POWER OF FAITH');
  const deck = S.newDeck(o).blocks;
  assert.equal(deck[0].gen.kind, 'title');
  assert.ok(JSON.stringify(deck[0].layers).includes('THE POWER OF FAITH'), 'the first line is the title');
  assert.equal(deck[0].gen.footer, 'Pastor John');
});

test('nothing in a document is left out, whatever its layout', () => {
  const docs = [
    ['THE POWER OF FAITH', 'Pastor John', 'FAITH PLEASES GOD', 'Without faith it is impossible to please Him. Hebrews 11:6', 'Announcements: car park closed Sunday', 'FAITH COMES BY HEARING', 'Romans 10:17'].join('\n'),
    ['Grace', 'Theme: X', '1. Faith pleases God – Heb. 11:6', 'Note', 'Bring the offering forward', 'VS: 10', 'zebra quokka marmot', '2. Faith comes – Rom. 10:17'].join('\n'),
    ['random words that look like nothing', 'another unrelated line entirely', 'third line of odd content'].join('\n'),
  ];
  const words = (t) => String(t).toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  for (const text of docs) {
    const paras = S.textParagraphs(text);   // a Word file is always read, whatever it looks like
    const o = S.withEverything(S.outlineFrom(paras, { always: true }), paras);
    const have = new Set(words(JSON.stringify(o)));
    for (const w of words(paras.map(p => p.text).join(' '))) assert.ok(have.has(w), `"${w}" is somewhere in the reading of: ${text.split('\n')[0]}`);
  }
});

test('a common part hidden, removed or added on one slide is offered for the others, and kept when the deck is made again', () => {
  const item = S.newDeck(S.readText(PASTED), { kit: 'ember' });
  item.type = 'slides';
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const before = item.blocks[2].layers;
  // hidden
  let after = clone(before); after.find(l => l.id === 'ss-footer').visible = false;
  let ch = S.offerChanges(item, before, after, 2);
  assert.deepEqual(ch.map(c => c.id), ['ss-footer']);
  S.applyCommon(item, ch, 2, 'all');
  assert.ok(item.blocks.every((b, i) => i === 2 || b.layers.find(l => l.id === 'ss-footer').visible === false));
  // removed
  after = clone(item.blocks[2].layers).filter(l => l.id !== 'ss-number');
  ch = S.offerChanges(item, item.blocks[2].layers, after, 2);
  assert.ok(ch.length === 1 && ch[0].removed);
  item.blocks[2].layers = after;
  S.applyCommon(item, ch, 2, 'all');
  assert.ok(item.blocks.every(b => !b.layers.some(l => l.id === 'ss-number')));
  // added
  const logo = clone(item.blocks[2].layers.find(l => l.id === 'ss-footer')); logo.id = 'logo-1'; logo.name = 'Logo';
  after = [...clone(item.blocks[2].layers), logo];
  ch = S.offerChanges(item, item.blocks[2].layers, after, 2);
  assert.ok(ch.length === 1 && ch[0].added && ch[0].id === 'logo-1');
  item.blocks[2].layers = after;
  S.applyCommon(item, ch, 2, 'all');
  assert.ok(item.blocks.every(b => b.layers.some(l => l.id === 'logo-1')));
  // made again: the deck keeps all three
  const fresh = S.regenerate(item);
  assert.ok(fresh.every(b => b.layers.some(l => l.id === 'logo-1') && !b.layers.some(l => l.id === 'ss-number') && b.layers.find(l => l.id === 'ss-footer').visible === false));
});

test('prose: read as paragraphs when it names scriptures, never for lyrics or notices', () => {
  const prose = Array(8).fill('Faith is the substance of things hoped for, the evidence of things not seen, and Abraham believed God and it was counted to him as righteousness, as Romans 4:3 says.').join('\n');
  const o = S.readText(prose);
  assert.equal(o.how.mode, 'paragraphs');
  assert.ok(o.items.every(i => i.kind === 'story' && i.refs.includes('Romans 4:3')));
  assert.equal(S.readText('Amazing grace, how sweet the sound\nThat saved a wretch like me\nI once was lost, but now am found\nWas blind, but now I see'), null);
  assert.equal(S.readText('Welcome everyone\nOffering is at 10\nYouth meets Friday'), null);
});

test('a scripture after a dash keeps its stray dash off, and an unknown short book still splits the line', () => {
  const o = S.readText(['Grace', 'Theme: Isaiah 8:18 –', '1. A – Phx. 3:14', '2. B – Rom. 1:1', '3. C – Rom. 1:2'].join('\n'));
  assert.equal(o.items.filter(i => i.kind === 'point')[0].text, 'A');
  assert.equal(S.normaliseRef('Isa. 8:18 –'), 'Isaiah 8:18');
  assert.equal(S.normaliseRef('Phi. 3:14'), 'Philippians 3:14');
});

test('a line the operator re-labels becomes a point, a section or an introduction, and points renumber', () => {
  const item = S.newDeck(S.readText(PASTED), { kit: 'ember' });
  const sect = S.partsOf(item.sermon.outline).find(p => p.kind === 'section');
  item.sermon.include = [...new Set([...item.sermon.include, sect.id])];
  const before = S.regenerate(item).filter(b => b.gen.kind === 'point').length;
  item.sermon.kinds = { [sect.id]: 'point' };
  const after = S.regenerate(item);
  assert.equal(after.filter(b => b.gen.kind === 'point').length, before + 1);
  assert.ok(after.every(b => b.gen.kind !== 'point' || /^Point \d+ of \d+$/.test(b.gen.label)));
  item.sermon.kinds = { [sect.id]: 'story' };
  assert.equal(S.regenerate(item).find(b => b.gen.part === sect.id).gen.kind, 'story');
});

test('a slides document: each bold reference with words under it is a verse slide of the point before it', () => {
  const bold = (t) => ({ text: t, list: false, family: null, level: 0, heading: true });
  const plain = (t) => ({ text: t, list: false, family: null, level: 0, heading: false });
  const o = S.outlineFrom([
    bold('I AM REDEEMED A WONDER'), plain('Isaiah 8:18'), bold('UNLOCKING THE SUPERNATURAL'), plain('John 3:8 | Week 2 – Part 2 | Pre-Shiloh Service'),
    bold('As a man thinks in his heart, so is he'), plain('Proverbs 23:7'),
    bold('Proverbs 23:7'), plain('7. For as he thinketh in his heart, so is he.'),
    bold('Every child of God is born a sign'), plain('Isaiah 8:18 / John 3:8'),
    bold('Isaiah 8:18'), plain('18. Behold, I and the children whom the Lord hath given me.'),
    bold('1 Samuel 17:32 [Abridged]'), plain('32. And David said to Saul, Let no man’s heart fail.'),
    bold('JOINING THE DOTS'),
    bold('Testimonies are arrows'), plain('Revelation 12:11'),
  ]);
  assert.equal(o.how.mode, 'roles');
  assert.ok(o.how.versesOn, 'a document that writes out its verses puts them on slides');
  assert.deepEqual(o.header.map(h => h.text), ['I AM REDEEMED A WONDER', 'UNLOCKING THE SUPERNATURAL']);
  assert.equal(o.week, 'Week 2 – Part 2');
  assert.deepEqual(o.items.map(i => i.kind), ['point', 'point', 'section', 'point']);
  assert.deepEqual(o.items[0].verses, [{ ref: 'Proverbs 23:7', text: 'For as he thinketh in his heart, so is he.' }]);
  assert.deepEqual(o.items[1].refs, ['Isaiah 8:18', 'John 3:8']);
  assert.equal(o.items[1].verses.length, 2, 'both verses belong to the point they follow');
  const deck = S.newDeck(o).blocks;
  // title, point 1 + its verse, point 2 + 2 verses, the section, point 3
  assert.deepEqual(deck.map(b => b.gen.kind), ['title', 'point', 'story', 'point', 'story', 'story', 'section', 'point']);
  assert.ok(JSON.stringify(deck[2].layers).includes('For as he thinketh in his heart, so is he.'), 'a verse slide shows the verse whole');
});

test('roles, not layouts: the same sermon written three ways reads as the same points and verses', () => {
  const para = (text, o = {}) => ({ text, list: false, family: null, level: 0, heading: false, bold: false, ...o });
  const point = (text) => para(text, { list: true, family: 'num' });
  const words = (n) => `${'faith comes by hearing the word of God '.repeat(2)}${n}`;
  // 1. numbered points, the verse on the same bold line as its reference
  const a = S.outlineFrom([
    point('Faith comes by hearing – Rom. 10:17'), para('Rom 10:17 ' + words(1), { bold: true }),
    point('Faith works by love – Gal. 5:6'), para('Gal 5:6 ' + words(2), { bold: true }),
    point('Faith pleases God – Heb. 11:6'),
  ]);
  // 2. bold statements, the scripture on the line under, each verse under its own bold reference
  const b = S.outlineFrom([
    para('Faith comes by hearing', { bold: true }), para('Romans 10:17'), para('Romans 10:17', { bold: true }), para('17. ' + words(1)),
    para('Faith works by love', { bold: true }), para('Galatians 5:6'), para('Galatians 5:6', { bold: true }), para('6. ' + words(2)),
    para('Faith pleases God', { bold: true }), para('Hebrews 11:6'),
  ]);
  // 3. plain pasted text: markers, scripture lines, a reference and its verse on one line
  const c = S.readText(['1. Faith comes by hearing', 'Romans 10:17', 'Romans 10:17 ' + words(1), '2. Faith works by love', 'Galatians 5:6', 'Galatians 5:6 ' + words(2), '3. Faith pleases God', 'Hebrews 11:6'].join('\n'));
  for (const o of [a, b, c]) {
    assert.ok(o, 'read');
    assert.equal(o.how.mode, 'roles');
    assert.deepEqual(o.items.filter(i => i.kind === 'point').map(i => i.text), ['Faith comes by hearing', 'Faith works by love', 'Faith pleases God']);
    assert.equal(o.how.verses, 2);
    assert.deepEqual(o.items.filter(i => i.kind === 'point').map(i => i.refs.length > 0 || !!i.verses), [true, true, true]);
  }
});

test('a long verse shrinks to fit its box instead of running off the slide', () => {
  const verse = 'For the word of God is quick, and powerful, and sharper than any twoedged sword, piercing even to the dividing asunder of soul and spirit, and of the joints and marrow, and is a discerner of the thoughts and intents of the heart.';
  for (const layout of ['left', 'centred']) {
    const outline = { header: [{ text: 'Test' }], titleIndex: 0, how: { versesOn: true }, points: [], items: [{ kind: 'verse', text: verse, refs: ['Hebrews 4:12'] }] };
    const parts = S.partsOf(outline).filter(p => p.kind === 'verse');
    const deck = S.newDeck(outline, { kit: S.KITS[0].id, layout });
    const block = deck.blocks.find(b => b.gen.lines && b.gen.lines.join(' ').includes('quick, and powerful')) || deck.blocks[deck.blocks.length - 1];
    assert.ok(parts.length >= 0);
    const h = block.layers.find(l => l.id === 'ss-headline');
    if (!h) return;   // a layout without a headline layer has nothing to measure
    const kit = S.kitById(block.gen.kit);
    const chars = verse.length, em = (kit.display.width || 0.55) * 1.06;
    const perLine = Math.max(1, Math.floor(h.pos.w / (h.font.size * em)));
    assert.ok(Math.ceil(chars / perLine) * h.font.size * 1.2 <= h.pos.h * 1.05, `${layout}: ${h.font.size}px does not fit ${h.pos.h}px`);
    assert.ok(!block.gen.tooLong);
  }
});

// A Word outline of 25 Nov 2026: three of its 54 points were numbered at another indent level (9 from copy and paste,
// 2) and one had fallen out of the numbered list; all four were set aside as sub-points and never became slides.
test('a point is its shape, not its numbering: a mis-numbered point with its verses under it is still a point', () => {
  const para = (text, o = {}) => ({ text, list: false, family: null, level: 0, heading: false, bold: false, ...o });
  const point = (text, level = 0) => para(text, { list: true, family: 'list', level });
  const o = S.outlineFrom([
    point('Revival is a season of divine opportunity – Hab. 3:1-6'), para('Hab 3:1-6'), para('A prayer of Habakkuk the prophet upon Shigionoth.'),
    point('A revival is a season of rise of men and women of renown – Jer. 30:19-20'), para('Jer 30:19-20'), para('19 And out of them shall proceed thanksgiving and the voice of them that make merry'),
    point('A revival is a spiritual awakening that causes the giant in us to rise – Ezk. 37:1-14', 8), para('Ezek 37:1-14'), para('The hand of the Lord was upon me, and carried me out in the spirit of the Lord'),
    para('The fear of God – Pro. 9:10'), para('Prov 9:10'), para('10 The fear of the Lord is the beginning of wisdom'),
    point('A genuine love for God – Rom. 8:35-38', 1), para('Rom 8:35-38'), para('35 Who shall separate us from the love of Christ?'),
    point('A sub-point with no verses of its own', 1),
  ]);
  const points = o.items.filter(i => i.kind === 'point').map(i => i.text);
  assert.deepEqual(points.slice(2), ['A revival is a spiritual awakening that causes the giant in us to rise', 'The fear of God', 'A genuine love for God']);
  assert.deepEqual(o.other, ['A sub-point with no verses of its own'], 'a real sub-point is still set aside');
});

test('an existing slide file takes a design, whole or a chosen slide, keeping its words and notes', () => {
  const item = { type: 'slides', themeId: null, blocks: [
    { text: 'Welcome to church\nSunday service' },
    { text: 'Grace is not earned', notes: 'say it slowly', themeId: 'old' },
    { text: 'We are loved', image: undefined },
  ] };
  const design = S.DESIGNS[0];
  const all = S.restyleSlides(item, design);
  assert.equal(all.length, 3);
  all.forEach(b => assert.ok(Array.isArray(b.layers) && b.layers.length, 'drawn'));
  assert.equal(all[1].notes, 'say it slowly');
  assert.equal(all[1].themeId, undefined, 'its old theme comes off');
  assert.equal(all[1].gen.kind, 'point');
  assert.equal(all[0].gen.kind, 'title');
  assert.equal(all[1].text, 'Grace is not earned');
  const one = S.restyleSlides(item, S.DESIGNS[3], [2]);
  assert.equal(one[0], item.blocks[0], 'an unchosen slide is untouched');
  assert.equal(one[1], item.blocks[1]);
  assert.equal(one[2].gen.kit, S.DESIGNS[3].kit);
});

test('a generated slide keeps its kind and words when a chosen design is applied', () => {
  const o = S.readText(PASTED);
  const { blocks } = S.newDeck(o, { kit: 'ember', layout: 'left', style: 'glow' });
  const again = S.restyleSlides({ blocks }, S.DESIGNS[5], [1]);
  assert.equal(again[1].gen.kind, blocks[1].gen.kind);
  assert.deepEqual(again[1].gen.lines, blocks[1].gen.lines);
  assert.equal(again[1].gen.layout, S.DESIGNS[5].layout);
  assert.equal(again[0], blocks[0]);
});

test('a slide of several short lines keeps its line breaks under a chosen design', () => {
  const item = { blocks: [{ text: 'Title slide' }, { text: 'Amazing grace\nhow sweet the sound\nthat saved a wretch like me' }] };
  const out = S.restyleSlides(item, S.DESIGNS[0], [1]);
  const head = out[1].layers.find(l => l.id === 'ss-headline');
  assert.equal(head.customText, 'Amazing grace\nhow sweet the sound\nthat saved a wretch like me');
});

// The church's own image on the opening and closing slides only.
const PHOTO = { src: 'data:image/jpeg;base64,AAAA', w: 1600, h: 900, cutout: false };
const CUTOUT = { src: 'data:image/png;base64,AAAA', w: 900, h: 1200, cutout: true };
const ids = (b) => b.layers.map(l => l.id);

test('a photo fills the opening and closing slides under a shade, below the grain and the words', () => {
  const { sermon, blocks } = S.newDeck(S.readText(PASTED), { kit: 'midnight', layout: 'statement', photo: PHOTO });
  assert.deepEqual(sermon.photo, { src: PHOTO.src, w: 1600, h: 900, cutout: false });
  const own = blocks.filter(b => ['title', 'closing'].includes(b.gen.kind));
  assert.ok(own.length >= 2, 'a title and a closing slide');
  for (const b of own) {
    const i = ids(b);
    const photo = b.layers.find(l => l.id === 'ss-photo');
    assert.equal(photo.type, 'image');
    assert.equal(photo.fit, 'cover');
    assert.ok(i.indexOf('ss-photo') < i.indexOf('ss-scrim') && i.indexOf('ss-scrim') < i.indexOf('ss-grain'), 'photo, shade, then grain');
    assert.ok(i.indexOf('ss-grain') < i.indexOf('ss-headline'), 'words are above the grain');
    assert.equal(b.gen.photo, true);
    assert.ok(b.layers.find(l => l.id === 'ss-headline').customText, 'the headline stays a text layer');
  }
});

test('points, sections and stories keep their layout when a deck has a photo', () => {
  const o = S.readText(PASTED);
  const plain = S.newDeck(o, { kit: 'midnight', layout: 'statement' }).blocks;
  const withPhoto = S.newDeck(o, { kit: 'midnight', layout: 'statement', photo: PHOTO }).blocks;
  assert.equal(plain.length, withPhoto.length);
  plain.forEach((b, n) => {
    if (['title', 'closing'].includes(b.gen.kind)) return;
    assert.deepEqual(withPhoto[n].layers, b.layers, `${b.gen.kind} slide is unchanged`);
    assert.ok(!withPhoto[n].gen.photo);
  });
});

test('a transparent image is a cut-out: the headline sits between the background and the cut-out', () => {
  const { blocks } = S.newDeck(S.readText(PASTED), { kit: 'midnight', layout: 'left', photo: CUTOUT });
  const b = blocks.find(x => x.gen.kind === 'title');
  const i = ids(b);
  assert.ok(!i.includes('ss-scrim'), 'no shade over a cut-out');
  assert.equal(b.layers.find(l => l.id === 'ss-photo').fit, 'contain');
  assert.ok(i.indexOf('ss-headline') < i.indexOf('ss-photo'), 'cut-out is in front of the headline');
  assert.ok(i.indexOf('ss-grain') < i.indexOf('ss-headline'), 'and the headline is in front of the background');
});

test('the photo survives a regenerate and goes when removed', () => {
  const o = S.readText(PASTED);
  const { sermon, blocks } = S.newDeck(o, { kit: 'ember', layout: 'left', photo: PHOTO });
  const item = { sermon, blocks };
  assert.ok(S.regenerate(item).find(b => b.gen.kind === 'title').layers.some(l => l.id === 'ss-photo'));
  delete item.sermon.photo;
  assert.ok(!S.regenerate(item).some(b => b.layers.some(l => l.id === 'ss-photo')));
});

test('a photo slide has no text outside the slide and the headline fits', () => {
  const { blocks } = S.newDeck(S.readText(PASTED), { kit: 'graphite', layout: 'split', photo: PHOTO });
  for (const b of blocks.filter(x => ['title', 'closing'].includes(x.gen.kind))) {
    for (const l of b.layers.filter(x => x.type === 'text')) {
      assert.ok(l.pos.x >= 0 && l.pos.y >= 0 && l.pos.x + l.pos.w <= S.W + 1 && l.pos.y + l.pos.h <= S.H + 1, `${l.name} is on the slide`);
    }
    assert.ok(!b.gen.tooLong);
  }
});

// Sermon slides from notes: the operator chose to make slides, so nothing is turned away for not looking like an outline.
test('notes with numbered points become a deck titled by the first line', () => {
  const o = S.readNotes('Walking in Faith\nPastor Grace Okoye\n\n1. Faith begins with trust – Hebrews 11:1\n2. Faith acts on the word – James 2:17\n3. Faith endures the storm – Matthew 14:29');
  assert.equal(o.how.points, 3);
  assert.equal(S.notesTitle(o), 'Walking in Faith');
  assert.equal(S.newDeck(o).blocks.filter(b => b.gen.kind === 'point').length, 3);
});

test('notes with no structure get one slide for each paragraph, and one line is still a deck', () => {
  const o = S.readNotes('God is faithful when we are not.\n\nHe keeps every promise He makes.\n\nRest in Him today.');
  assert.equal(o.how.mode, 'paragraphs');
  assert.equal(S.newDeck(o).blocks.length, 3);
  assert.equal(S.newDeck(S.readNotes('Just one line')).blocks.length, 1);
});

test('empty notes read as nothing', () => {
  assert.equal(S.readNotes('  \n '), null);
  assert.equal(S.readNotes(''), null);
});

test('scriptures written side by side after a point are all on its slide', () => {
  const refs = (line) => S.readNotes(`Walking in Faith\n\n1. Faith begins with trust – ${line}\n2. Faith endures – Jam. 1:3`).items[0].refs.map((r) => S.normaliseRef(r));
  assert.deepEqual(refs('Act. 13:40-41 Act. 19:11-12'), ['Acts 13:40–41', 'Acts 19:11–12']);
  assert.deepEqual(refs('Rom. 4:16, 1 Cor. 3:6 and Psa. 23:1, 4'), ['Romans 4:16', '1 Corinthians 3:6', 'Psalms 23:1, 4'].map((r) => S.normaliseRef(r)));
  assert.deepEqual(refs('Rom. 4:16 2 Cor. 4:13; Heb. 11:1/6'), ['Romans 4:16', '2 Corinthians 4:13', 'Hebrews 11:1, 6'].map((r) => S.normaliseRef(r)));
});

test('a long typed passage goes over to the next slide where a verse starts', () => {
  const verse = (n, words) => `${n} ${Array.from({ length: words }, (_, i) => `word${n}x${i}`).join(' ')}`;
  const passage = `${verse(1, 18).slice(2)} ${verse(2, 20)} ${verse(3, 21)} ${verse(4, 12)}`;   // the first verse's number isn't typed
  const outline = { header: [{ text: 'Title' }], title: 0, items: [{ kind: 'point', text: 'A point', refs: ['Psa. 124:1-4'], verses: [{ ref: 'Psa. 124:1-4', text: passage }] }], other: [] };
  const pages = S.build(outline, { include: new Set(['i0v0']) }).map((b) => b.gen.lines.join(' '));
  assert.deepEqual(pages.map((p) => p.match(/(?:^|\s)\d(?=\s)/g)?.map((n) => +n)), [[2], [3, 4]]);
  assert.equal(pages.join(' '), passage, 'every word is kept');
});

test('a number said in a verse is not taken for the next verse', () => {
  const passage = `10 ${'word '.repeat(30)}and 12 men came 11 ${'word '.repeat(20)}end`;
  const outline = { header: [{ text: 'Title' }], title: 0, items: [{ kind: 'point', text: 'A point', refs: ['Gen. 5:10-11'], verses: [{ ref: 'Gen. 5:10-11', text: passage }] }], other: [] };
  const pages = S.build(outline, { include: new Set(['i0v0']) }).map((b) => b.gen.lines.join(' '));
  assert.deepEqual(pages.map((p) => p.split(' ')[0]), ['10', '11']);
});

test('a verse longer than a slide is shared out evenly, not left with a few words over', () => {
  const clause = (n) => `${Array.from({ length: n }, (_, i) => `w${i}`).join(' ')},`;
  const passage = `13 ${[12, 12, 11, 8].map(clause).join(' ')} the last words here.`;
  const outline = { header: [{ text: 'Title' }], title: 0, items: [{ kind: 'point', text: 'A point', refs: ['Isa. 58:13'], verses: [{ ref: 'Isa. 58:13', text: passage }] }], other: [] };
  const pages = S.build(outline, { include: new Set(['i0v0']) }).map((b) => b.gen.lines.join(' '));
  assert.equal(pages.length, 2);
  assert.ok(pages.every((p) => p.split(' ').length >= 15), JSON.stringify(pages.map((p) => p.split(' ').length)));
  assert.equal(pages.join(' '), passage);
});

test('a deck restyled whole makes its next slides in that look; a slide restyled alone keeps its own', () => {
  const part = (item, id) => item.blocks.find((b) => b.gen.part === id);
  const item = S.newDeck(S.readText(PASTED), { kit: 'ember', layout: 'left', colors: { accent: '#12ab34' } });
  const other = S.DESIGNS.find((d) => d.kit !== 'ember'), gone = item.sermon.include.at(-1);
  item.blocks = S.restyleSlides(item, other);
  S.setDeckLook(item.sermon, other);
  assert.equal(item.sermon.colors, undefined, 'the old look\u2019s colours go');
  const all = item.sermon.include;
  item.sermon.include = all.filter((id) => id !== gone);
  item.blocks = S.regenerate(item);
  item.sermon.include = all;
  item.sermon.made = item.sermon.made.filter((name) => !name.startsWith(`${gone}/`));
  item.blocks = S.regenerate(item);
  assert.equal(part(item, gone).gen.kit, other.kit, 'a part ticked again');

  const third = S.DESIGNS.find((d) => ![other.kit, 'ember'].includes(d.kit));
  item.blocks = S.restyleSlides(item, third, [1]);
  item.blocks = S.regenerate(item);
  assert.equal(item.blocks[1].gen.kit, third.kit, 'kept when the deck is made again');
  assert.equal(item.blocks[2].gen.kit, other.kit);
});

test('a deck whose slides are all in another look than its own takes theirs', () => {
  const item = S.newDeck(S.readText(PASTED), { kit: 'ember', layout: 'left' });
  const other = S.DESIGNS.find((d) => d.kit !== 'ember');
  item.blocks = S.restyleSlides(item, other);
  S.matchDeckLook(item);
  assert.equal(item.sermon.kit, other.kit);
  assert.equal(item.sermon.layout, item.blocks[0].gen.layout);
  item.blocks = S.restyleSlides(item, S.DESIGNS.find((d) => d.kit === 'ember'), [0]);
  S.matchDeckLook(item);
  assert.equal(item.sermon.kit, other.kit, 'mixed looks change nothing');
});

test('a part taken out and put back has the words changed by hand', () => {
  const item = S.newDeck(S.readText(PASTED), { kit: 'ember', layout: 'left' });
  const at = item.blocks.findIndex((b) => b.gen.kind === 'point'), id = item.blocks[at].gen.part, all = item.sermon.include;
  item.blocks[at] = S.withParts(item.blocks[at], { lines: ['Said another way'] });
  item.blocks[at].gen.edited = true;
  const tick = (include) => { item.sermon.include = include; item.blocks = S.regenerate(item); };
  tick(all.filter((x) => x !== id));
  assert.ok(!item.blocks.some((b) => b.gen.part === id));
  tick(all);
  assert.deepEqual(item.blocks[at].gen.lines, ['Said another way']);
  assert.equal(item.sermon.aside, undefined, 'nothing left over');
  item.blocks.splice(at, 1);
  tick(all);
  assert.ok(!item.blocks.some((b) => b.gen.part === id), 'one deleted stays out');
});

test('a point’s number is whole, clear of the words and easy to see in every look', () => {
  const outline = S.readText('Gratitude\n\n' + Array.from({ length: 12 }, (_, i) => `${i + 1}. Point ${i + 1} words\nPsalm 100:4`).join('\n'));
  for (const kit of S.KITS) for (const layout of ['left', 'centred']) {
    const points = S.build(outline, { kit: kit.id, layout }).filter(b => b.gen.n);
    assert.equal(points.length, 12);
    for (const b of points) {
      const n = b.layers.find(l => l.id === 'ss-number'), head = b.layers.find(l => l.id === 'ss-headline');
      assert.equal(n.customText, String(b.gen.n));
      assert.equal(n.opacity, 100);
      assert.ok(Math.min(S.contrast(n.color, kit.bg), S.contrast(n.color, kit.bg2)) >= 2, `${kit.id} ${n.color}`);
      assert.ok(n.pos.x >= head.pos.x + head.pos.w || n.pos.y + n.pos.h <= head.pos.y, `${kit.id} ${layout} runs into the words`);
      assert.ok(n.customText.length * n.font.size * 0.75 <= n.pos.w + 1 || layout === 'centred', `${kit.id} is wider than its place`);
    }
  }
});

test('a new slide in a deck takes its design and none of the slide before it', () => {
  const block = S.build(S.readText(PASTED), { kit: 'ember' }).find(b => b.gen.kind === 'point');
  const next = S.emptyLike({ ...block, layers: [...block.layers, { id: 'mine', type: 'text', customText: 'Added by hand' }] });
  assert.equal(next.gen.kit, block.gen.kit);
  assert.equal(next.gen.style, block.gen.style);
  assert.equal(next.text, '');
  assert.ok(next.layers.some(l => l.type === 'text'), 'a box to type in');
  assert.ok(!next.layers.some(l => l.id === 'mine' || l.id === 'ss-number' || /^Point \d/.test(l.customText || '')));
});
