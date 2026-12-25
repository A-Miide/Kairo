// A verse and a slide wanting the screen in the same moment. Each has its own layer, the verse's on top (kairo-server hub.rs), so both
// go up and neither is lost. Only a scripture slide reached by its words asks for the Bible layer: it goes up through the Bible,
// unless a verse was named there a moment ago.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, 'service_follower.js'), 'utf8');
const cut = (from, to) => src.slice(src.indexOf(from), src.indexOf(to));
const ROMANS = { reference: 'Romans 4:20', book: 'Romans', chapter: 4, verse: 20 };

function load() {
  const ref = { ...ROMANS, verseEnd: 20, raw: 'Romans 4:20' };
  const ctx = vm.createContext({
    window: {}, liveSlideKey: 'd1:0', shown: [], sent: [], now: 1000000,
    follower: { slides: [{ text: 'Faith' }, { text: 'Romans 4:20 He staggered not at the promise', refs: [ref] }], resync() {} },
    autoShow: (item, e) => { ctx.shown.push(e.index); return 'show'; }, engineDeck() {},
  });
  vm.runInContext(`${cut('let bibleOnTop = false;', 'const slideRefsCache')}\n${cut('function onSlideFollowAdvance', 'async function sendVerseThroughBible')}
    function sendVerseThroughBible(r) { ownVerseRef = r.reference; sent.push(r.reference); }
    Date.now = () => now;
    this.verse = (v, auto) => noteBibleVerse(v, auto);
    this.reach = () => onSlideFollowAdvance({ id: 'd1' }, { toIndex: 1, by: 'words' });`, ctx);
  return ctx;
}
const JOHN = { reference: 'John 3:16', book: 'John', chapter: 3, verse: 16 };

test('a scripture slide reached by its words goes up through the Bible', () => {
  const s = load();
  s.reach();
  assert.deepEqual([...s.shown], [1]);
  assert.deepEqual([...s.sent], ['Romans 4:20']);
});
test('a verse named a moment ago stays, and the deck still moves on beneath it', () => {
  for (const auto of [true, false]) {
    const s = load();
    s.verse(JOHN, auto);
    s.now += 3000;
    s.reach();
    assert.deepEqual([...s.shown], [1]);
    assert.deepEqual([...s.sent], []);
  }
});
test('a verse that has been up a while, or was the deck\'s own, gives way', () => {
  const s = load();
  s.verse(JOHN, true);
  s.now += 11000;
  s.reach();
  assert.deepEqual([...s.sent], ['Romans 4:20']);
  const t = load();
  t.sent.length = 0;
  vm.runInContext("ownVerseRef = 'John 3:16'", t);
  t.verse(JOHN, true);
  t.reach();
  assert.deepEqual([...t.sent], ['Romans 4:20']);
});
