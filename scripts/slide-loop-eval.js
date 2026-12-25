#!/usr/bin/env node
// Slide-loop eval: a real sermon and its deck, with nothing on screen to start with. The detection engine (kairo-eval slides-live)
// hears the words, the page's decider (src/auto_show.js) says what goes up, and what is up decides what the engine follows next,
// as in the app. scripts/slide-follow-eval.js scores only the following, from a deck put up by hand.
//
// Usage: node scripts/slide-loop-eval.js [deck ...] [--two] [--jumps] [--verbose] [--gate <module with decide(e, screen)>]
//   --two     the sermon's middle third is in a second file, also on Auto-Deploy
//   --jumps   the deck in another order than the sermon
// Needs: cargo build --release -p kairo-eval --bin slides-live (CARGO_TARGET_DIR as built).
'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const { DECKS, loadTranscript, deliveries, score, outOfOrder } = require('./slide-follow-eval.js');

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const gateAt = args.indexOf('--gate');
const { decide } = require(gateAt >= 0 ? path.resolve(args[gateAt + 1]) : '../src/auto_show.js');
const only = args.filter((a, i) => !a.startsWith('--') && (gateAt < 0 || i !== gateAt + 1));

function engine() {
  const child = spawn(path.resolve(__dirname, '../src-tauri', process.env.CARGO_TARGET_DIR || 'target', 'release/slides-live'), { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    tell: async (msg) => { child.stdin.write(`${JSON.stringify(msg)}\n`); return JSON.parse((await lines.next()).value); },
    end: () => child.stdin.end(),
  };
}

async function run(deck, segs, files) {
  const eng = engine(), advances = [], refused = {};
  const fileOf = deck.slides.map((_, i) => files.findIndex((f) => f.includes(i)));
  const screen = { listening: true, master: true, live: null, following: null, singing: false, movedAt: 0, byHand: false, now: 0, verseAt: -1e9, shownAt: -1e9 };
  const listenFor = (now) => eng.tell({ now, find: {
    slides: files.flatMap((f, k) => f.map((i, n) => ({ key: `${k}:${n}`, auto: true, song: false, item: String(k), text: deck.slides[i].text }))),
    decks: files.map((f, k) => ({ id: String(k), opening: deck.slides[f[0]].text })).filter((d) => d.id !== screen.following),
    exclude: screen.following ? [screen.following] : [],
  } });
  const consider = async (e, heard, now) => {
    const { act, why } = decide({ armed: true, strength: 1, ...e }, { ...screen, now });
    if (act !== 'show') { if (act === 'offer') refused[why] = (refused[why] || 0) + 1; return false; }
    const entered = screen.following !== e.itemId;
    Object.assign(screen, { live: `${e.itemId}:${e.index}`, following: e.itemId, movedAt: now, ...(e.kind === 'follow' ? {} : { shownAt: now }) });
    advances.push({ to: files[e.itemId][e.index], at: now, by: e.kind, heard });
    if (entered) { await eng.tell({ now, deck: e.itemId, slides: files[e.itemId].map((i) => deck.slides[i].text), index: e.index }); await listenFor(now); }
    return true;
  };
  await listenFor(1);
  let end = 0;
  for (const d of deliveries(segs)) {
    end = d.now = Math.max(end, d.now || 0);
    const r = await eng.tell({ now: d.now, say: d.text, final: d.isFinal });
    if (r.verse) screen.verseAt = d.now;
    if (r.moved != null && screen.following != null) await consider({ kind: 'follow', itemId: screen.following, index: r.moved }, d.text, d.now);
    if (r.opening) await consider({ kind: 'opening', itemId: r.opening, index: 0 }, d.text, d.now);
    for (const f of r.found) { const [itemId, n] = f.key.split(':'); await consider({ kind: 'slide', itemId, index: Number(n), strength: f.confidence, ambiguous: f.ambiguous }, d.text, d.now); }
  }
  eng.end();
  return { advances, end, refused, fileOf };
}

(async () => {
  const names = only.length ? only : fs.readdirSync(DECKS).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
  const all = { caught: 0, total: 0, early: 0, right: 0 };
  for (const name of names) {
    const deck = JSON.parse(fs.readFileSync(path.join(DECKS, `${name}.json`), 'utf8'));
    if (has('--jumps')) deck.slides = outOfOrder(deck.slides);
    const third = Math.ceil(deck.slides.length / 3), every = deck.slides.map((_, i) => i);
    const files = has('--two') ? [every.filter((i) => Math.floor(i / third) !== 1), every.filter((i) => Math.floor(i / third) === 1)] : [every];
    const r = await run(deck, loadTranscript(deck.sermon || name, deck), files), s = score(deck, r);
    const first = r.advances[0], switches = r.advances.filter((a, i) => i && r.fileOf[a.to] !== r.fileOf[r.advances[i - 1].to]).length;
    all.caught += s.caught; all.total += s.total; all.early += s.early; all.right += s.rightShare / names.length;
    console.log(`${name}  caught ${s.caught}/${s.total}  early ${s.early}  right slide ${(s.rightShare * 100).toFixed(0)}% of the time  first up ${first ? (first.at / 1000).toFixed(0) : '—'} s  files changed ${switches}  not put up: ${JSON.stringify(r.refused)}`);
    if (has('--verbose')) for (const a of r.advances) console.log(`    ${(a.at / 1000).toFixed(1)} s  ${a.by} #${a.to}${a.early ? ' EARLY' : ''}  ${deck.slides[a.to].text.slice(0, 50).replace(/\n/g, ' ')}  ← ${a.heard.slice(-70)}`);
  }
  console.log(`ALL  caught ${all.caught}/${all.total}  early ${all.early}  right slide ${(all.right * 100).toFixed(0)}% of the time`);
})();
