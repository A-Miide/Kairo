// A song whose Auto-Deploy switch is turned on while it is being sung: the engine has named it already and won't again for
// five minutes, so it goes up at the next line clearly heard.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, 'service_follower.js'), 'utf8');
const cut = (from, to) => src.slice(src.indexOf(from), src.indexOf(to));
const SONG = {
  id: 's1', type: 'song', title: 'Amazing Grace', blocks: [
    { label: 'Verse 1', lines: ['Amazing grace! how sweet the sound', 'That saved a wretch like me!', 'I once was lost, but now am found,', 'Was blind, but now I see.'] },
    { label: 'Verse 2', lines: ['Through many dangers, toils and snares,', 'I have already come;', "'Tis grace hath brought me safe thus far,", 'And grace will lead me home.'] },
  ],
};
// Two lines to a slide.
const slides = SONG.blocks.flatMap((b, blockIndex) => [0, 2].map((i) => ({ blockIndex, lines: b.lines.slice(i, i + 2) })));

function load() {
  const ctx = vm.createContext({
    window: { KairoSongIdentify: require('./song_identify.js'), KairoLyricsFollow: require('./lyrics_follow.js'), KairoServiceLogic: require('./service_logic.js') },
    slidesFor: () => slides, itemAnywhere: (id) => (id === ctx.item.id && !ctx.gone ? ctx.item : null), saveService() {}, startFollower() {}, stopFollower() {},
    autoShow: (item, e) => { if (!ctx.safe) return 'offer'; ctx.shown.push(e.index); ctx.liveSlideKey = `${item.id}:${e.index}`; return 'show'; },
    item: { ...SONG }, safe: true, shown: [], gone: false, liveSlideKey: null, followItemId: null, autoFollow: true, lastFinalText: '', activePlaylistId: 'p', playlists: [],
  });
  vm.runInContext(`${cut('function songShapeForFollow', 'const slideFollowTexts')}\n${cut('function firstSlideOfBlock', '// A slide\'s own label')}\n${cut('function slideOfLine', '// The singers are in another part')}\n${cut('const SONG_NAMED_MS', '// ── Slides: the engine finds them')}
    this.name = (ago) => songsNamed.set(window.KairoSongIdentify.normTitle('Amazing Grace'), Date.now() - ago);
    this.hear = (t) => { lastFinalText = t; lastFinalAt = Date.now(); if (songToShow) showSungSong(t); };
    this.clear = () => { songToShow = null; };`, ctx);
  return ctx;
}

test('switched on mid-song, it goes up on the slide of the line just sung', () => {
  const s = load();
  s.name(13000);
  s.hear('tis grace has brought me save thus far');
  s.setItemAuto(s.item, true);
  assert.deepEqual([...s.shown], [3]);
});
test('with nothing clear heard yet, it waits for a line that is', () => {
  const s = load();
  s.name(13000);
  s.setItemAuto(s.item, true);
  s.hear('hallelujah lift your hands');
  assert.deepEqual([...s.shown], []);
  s.hear('through many dangers toils and snails');
  assert.deepEqual([...s.shown], [2]);
  s.hear('amazing grace how sweet the sound');
  assert.deepEqual([...s.shown], [2], 'once up, the follower moves it');
});
test('a song nobody is singing stays down', () => {
  const s = load();
  s.setItemAuto(s.item, true);
  s.hear('amazing grace how sweet the sound');
  s.name(6 * 60 * 1000);
  s.setItemAuto(s.item, true);
  s.hear('amazing grace how sweet the sound');
  assert.deepEqual([...s.shown], []);
});
test('it no longer waits once switched off, removed, cleared, or another item is up', () => {
  for (const stop of [(s) => s.setItemAuto(s.item, false), (s) => { s.gone = true; }, (s) => s.clear(), (s) => { s.liveSlideKey = 'deck:0'; }]) {
    const s = load();
    s.name(1000);
    s.setItemAuto(s.item, true);
    stop(s);
    s.hear('amazing grace how sweet the sound');
    assert.deepEqual([...s.shown], []);
  }
});
test('while it isn’t safe to show, it waits', () => {
  const s = load();
  s.name(1000);
  s.safe = false;
  s.setItemAuto(s.item, true);
  s.hear('amazing grace how sweet the sound');
  assert.deepEqual([...s.shown], []);
  s.safe = true;
  s.hear('through many dangers toils and snares');
  assert.deepEqual([...s.shown], [2]);
});
test('one switch covers the copy kept in Default, and the copy on screen is the one followed', () => {
  const s = load();
  const kept = { ...SONG, id: 'd1' }, mine = { ...SONG, id: 's1', libraryId: 'd1' };
  const started = [];
  s.playlists = [{ id: 'd', items: [kept] }, { id: 'p', items: [mine] }];
  s.startFollower = (item, i) => started.push(`${item.id}:${i}`);
  s.liveSlideKey = 'd1:2';
  s.setItemAuto(mine, true);
  assert.deepEqual([kept.auto, mine.auto], [true, true]);
  assert.deepEqual(started, ['d1:2']);
  s.setItemAuto(kept, false);
  assert.deepEqual([kept.auto, mine.auto], [undefined, undefined]);
});
