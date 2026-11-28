// Writes what the page's own slide matchers (src/slide_finder.js, src/content_lookup.js) say for a fixed run of heard words, so the
// Rust ones (kairo-detect/src/slides.rs) can be held to the same answers:
//   node parity/dump_slides.js   ->  parity/slides_node.json
//   cargo test -p kairo-detect --test slides_vs_node
'use strict';
const fs = require('fs');
const path = require('path');
const { SlideFinder } = require('./js/slide_finder.js');
const { ContentLookup } = require('./js/content_lookup.js');

const bank = JSON.parse(fs.readFileSync(path.join(__dirname, '../src/hymn-bank.json'), 'utf8')).slice(0, 90);
const clean = (l) => String(l).replace(/\*\s*/g, '').replace(/�/g, "'");
const blockText = (b) => (b.lines || []).map(clean).join(' ');

// Decks: the first 40 hymns as slide decks, one slide per verse; the next 40 as songs, found by title.
const slides = [], decks = [], items = [];
bank.slice(0, 40).forEach((h, i) => {
  const id = `d${i}`, auto = i % 2 === 0;
  const blocks = (h.blocks || []).map(blockText).filter(Boolean);
  blocks.forEach((t, b) => slides.push({ key: `${id}:${b}`, auto, song: false, item: id, text: t }));
  if (blocks.length) decks.push({ id, opening: blocks[0], item: { id, type: 'slides', blocks: [{ text: blocks[0] }], auto } });
  items.push(id);
});
bank.slice(40, 80).forEach((h, i) => slides.push({ key: `s${i}:0`, auto: i % 3 === 0, song: true, item: `s${i}`, text: h.title }));

function rng(seed) { let s = seed; return () => (s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296; }
const rnd = rng(5);
const finder = new SlideFinder({});
finder.setSlides(slides.map((s) => ({ ...s, itemId: s.item, index: Number(s.key.split(':')[1]), kind: s.song ? 'song' : undefined })));
finder.setExclude(['d5']);
const lookup = new ContentLookup({});
lookup.setCandidates(decks.map((d) => d.item));

const sermon = ['and he said unto them go ye into all the world', 'thank you jesus in jesus name', 'turn with me to the book of romans chapter eight', 'the lord is my shepherd i shall not want'];
const steps = [];
let at = 1000;
const asKey = (o) => o.itemId + ':' + o.index;
for (let k = 0; k < 120; k++) {
  const h = bank[Math.floor(rnd() * 80)];
  const blocks = (h.blocks || []).map(blockText).filter(Boolean);
  if (!blocks.length) continue;
  let text = blocks[rnd() < 0.5 ? 0 : Math.floor(rnd() * blocks.length)];
  if (k % 9 === 0) text = h.title + ' ' + text.split(' ').slice(0, 6).join(' ');
  if (k % 11 === 0) text = sermon.join(' ');
  const words = text.split(/\s+/);
  const n = 4;
  // the words grow as an interim does, then the settled text is heard a few more times (the engine hears interim after interim)
  for (let c = 1; c <= n + 3; c++) {
    const part = words.slice(0, Math.ceil((words.length * Math.min(c, n)) / n)).join(' ');
    at += 600;
    const so = [];
    const f = new Map();
    finder.onOffer = (o) => so.push(o);
    // the page's finder reports through onOffer; its fields carry the entry, so the key is item:index
    finder.ingest(part, { now: at });
    let dfound = null;
    lookup.onMatch = (m) => { dfound = { id: m.item.id, confidence: m.confidence }; };
    lookup.ingest(part, { now: at });
    steps.push({ text: part, at, slides: so.map((o) => ({ key: `${o.itemId}:${o.index}`, auto: o.auto, ambiguous: o.ambiguous, confidence: o.confidence })), deck: dfound });
  }
  at += 25000;
}
fs.writeFileSync(path.join(__dirname, 'slides_node.json'), JSON.stringify({ slides, decks: decks.map((d) => ({ id: d.id, opening: d.opening })), exclude: ['d5'], steps }));
console.log(`${slides.length} slides, ${decks.length} decks, ${steps.length} steps, slide offers ${steps.filter((s) => s.slides.length).length}, deck finds ${steps.filter((s) => s.deck).length}`);
