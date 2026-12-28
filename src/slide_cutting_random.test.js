'use strict';
// Songs, plain decks and designed decks cut into random numbers of lines over and over: no word is lost, doubled or moved, no
// slide shows more rows than asked, a designed deck comes back whole, and the slide on screen stays the one marked live.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');

const RUNS = Number(process.env.KAIRO_RUNS || 150);
let made = 0, live = -1;
const ctx = vm.createContext({ window: {}, console, setTimeout, document: { addEventListener() {} }, localStorage: { getItem: () => null, setItem() {} }, DEFAULT_LINES_PER_SLIDE: 2, looks: [], uid: (p) => `${p}-${++made}`, liveSlideOf: () => live, moveLiveTo: (_, at) => { live = at; } });
ctx.window.KairoServiceLogic = require('./service_logic.js');
vm.runInContext(fs.readFileSync(`${__dirname}/pp_boxes.js`, 'utf8'), ctx);
vm.runInContext(fs.readFileSync(`${__dirname}/service_slides_model.js`, 'utf8') + ';Object.assign(globalThis, { setLinesPerSlide, slidesFor });', ctx);
const flow = fs.readFileSync(`${__dirname}/service_flow_view.js`, 'utf8');
vm.runInContext(flow.slice(flow.indexOf('function sceneBlockWithText'), flow.indexOf('function commitSlideText')), ctx);
const plain = (v) => JSON.parse(JSON.stringify(v));

function random(seed) {
  let x = (seed * 2654435761) >>> 0 || 1;
  return (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
}
// Every word is different, so one lost, doubled or out of its place is seen.
let word = 0;
const line = (r) => Array.from({ length: 1 + r(r(6) ? 6 : 16) }, () => `w${++word}${',.!'[r(12)] || ''}`).join(' ');
const words = (item) => plain(ctx.slidesFor(item)).map((s) => s.text).join(' ').split(/\s+/).filter(Boolean);
const rows = (s) => (s.rows || s.text).split('\n').length;
const scene = (text, i) => ({ label: `Slide ${i}`, text, canvasSize: { w: 1920, h: 1080 }, layers: [
  { id: 'bg', type: 'background', color: `c${i}` },
  { id: `t${i}`, type: 'text', imported: true, binding: 'custom', customText: text, color: 'gold', font: { family: 'Georgia' }, pos: { x: 1, y: 1, w: 9, h: 9 } },
] });

function deck(kind, r) {
  const blocks = Array.from({ length: 1 + r(5) }, (_, i) => ({ i: i + 1, lines: Array.from({ length: 1 + r(8) }, () => line(r)) }));
  if (kind === 'song') return { type: 'song', title: 'T', linesPerSlide: 2, longAlone: true, blocks: blocks.map((b) => ({ label: `Verse ${b.i}`, lines: b.lines })) };
  if (kind === 'plain') return { type: 'slides', title: 'T', blocks: blocks.map((b) => ({ label: `Slide ${b.i}`, text: b.lines.join('\n') })) };
  return { type: 'slides', title: 'T', blocks: blocks.map((b) => scene(b.lines.join('\n'), b.i)) };
}

for (const kind of ['song', 'plain', 'designed']) {
  test(`a ${kind} deck cut again and again keeps every word`, () => {
    for (let run = 1; run <= RUNS; run++) {
      const r = random(run * 7907), item = deck(kind, r), want = words(item), whole = plain(item.blocks), cuts = [];
      for (let step = 0; step < 8; step++) {
        const n = r(7), at = () => `${kind} run ${run}, cut to ${cuts.join(', ')}`, before = plain(ctx.slidesFor(item));
        cuts.push(n);
        live = r(before.length);
        const first = before[live].text.split(/\s+/)[0];
        ctx.setLinesPerSlide(item, n);
        const slides = plain(ctx.slidesFor(item));
        assert.deepEqual(words(item), want, `${at()}: the words changed`);
        assert.ok(slides.every((s) => s.text.trim() || s.image), `${at()}: an empty slide`);
        if (n > 1 && (kind !== 'plain' || item.longAlone)) for (const s of slides) assert.ok(rows(s) <= n, `${at()}: ${rows(s)} rows`);
        assert.ok(slides[live]?.text.split(/\s+/).includes(first), `${at()}: live moved off "${first}" to ${live} of ${slides.length}`);
        if (kind === 'designed') for (const s of slides) assert.equal(s.layers.find((l) => l.type === 'text').customText, s.text, `${at()}: the box and the slide differ`);
      }
      if (kind === 'designed') { ctx.setLinesPerSlide(item, 0); assert.deepEqual(plain(item.blocks), whole, `run ${run}: not put back whole`); }
    }
  });
}
