// Tests for the plain rules in src/service_logic.js (KairoServiceLogic) — plain node:test, no DOM.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scriptureItem, scriptureTitle, oneDefault, slideForLine, diskRetryDelay, serialSaves, fitsKeepalive, followerChange, playlistKeys, mergeAddedPlaylists, showHiddenPlaylists, removeSlide, takeItems, slideSeconds, nextTimedSlide, isTimedDeck, KEEPALIVE_MAX_BYTES } = require('./service_logic.js');

const tick = () => new Promise((r) => setImmediate(r));

test('the server is tried again with a growing wait, at most 10 s, without end', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 50].map(diskRetryDelay), [1000, 2000, 4000, 8000, 10000, 10000, 10000]);
});

test('saves run one at a time, and one asked for meanwhile runs once after, with the latest state', async () => {
  let state = 'a', running = 0, most = 0;
  const landed = [];
  const gates = [];
  const save = serialSaves(async () => {
    running++; most = Math.max(most, running);
    const sent = state;
    await new Promise((r) => gates.push(r));
    landed.push(sent);
    running--;
  });
  save();
  state = 'b'; save();
  state = 'c'; save();
  await tick();
  assert.equal(gates.length, 1);
  gates[0]();
  await tick();
  assert.equal(gates.length, 2);
  gates[1]();
  await tick();
  assert.deepEqual(landed, ['a', 'c']);
  assert.equal(most, 1);
  assert.equal(gates.length, 2);
  save();
  await tick();
  assert.equal(gates.length, 3, 'a save after the others finished runs again');
  gates[2]();
});

test('a close flush fits only within the 64 KB keepalive limit, counted in bytes', () => {
  assert.equal(fitsKeepalive('x'.repeat(KEEPALIVE_MAX_BYTES)), true);
  assert.equal(fitsKeepalive('x'.repeat(KEEPALIVE_MAX_BYTES + 1)), false);
  assert.equal(fitsKeepalive('é'.repeat(KEEPALIVE_MAX_BYTES / 2 + 1)), false);
});

test('a follower stops when its item is gone and starts again when its slides changed', () => {
  const item = { id: 's1' };
  const started = { item, key: '["one","two"]' };
  assert.equal(followerChange(started, null, null), 'stop');
  assert.equal(followerChange(started, item, '["one","two"]'), null);
  assert.equal(followerChange(started, item, '["two","one"]'), 'restart');
  assert.equal(followerChange(started, { id: 's1' }, '["one","two"]'), 'restart', 'the item was replaced (disk copy loaded)');
});

// An assistant's additions (mcp.rs) are merged into the page's playlists, which may hold edits not saved yet.
const pl = (id, ...items) => ({ id, name: id, items: items.map(i => (typeof i === 'string' ? { id: i, title: i } : i)) });

test('an assistant\'s new items and playlists come in; the page\'s order and unsaved edits stay', () => {
  const saved = [pl('a', 's1', 's2'), pl('b', 'x')];
  const known = playlistKeys(saved);
  // The page since: reordered a, renamed s1, added its own item, not saved yet.
  const local = [pl('a', 's2', { id: 's1', title: 'Renamed' }, 'mine'), pl('b', 'x')];
  const a = local[0];
  // The disk: the assistant appended a scripture to a and made a new playlist.
  const disk = [pl('a', 's1', 's2', 'scr-new'), pl('b', 'x'), pl('c', 'song-1')];
  assert.equal(mergeAddedPlaylists(local, disk, known), 2);
  assert.deepEqual(local.map(p => p.id), ['a', 'b', 'c']);
  assert.equal(local[0], a, 'the page\'s own playlist object is kept');
  assert.deepEqual(a.items.map(i => i.id), ['s2', 's1', 'mine', 'scr-new']);
  assert.equal(a.items[1].title, 'Renamed');
  assert.deepEqual(local[2].items.map(i => i.id), ['song-1']);
  // Merging the same disk again adds nothing.
  assert.equal(mergeAddedPlaylists(local, disk, playlistKeys(local)), 0);
});

test('what the page removed since its last save isn\'t brought back by a merge', () => {
  const saved = [pl('a', 's1', 's2'), pl('gone', 'g1')];
  const known = playlistKeys(saved);
  const local = [pl('a', 's2')];   // s1 and the playlist "gone" deleted, not saved yet
  const disk = [pl('a', 's1', 's2', 'new'), pl('gone', 'g1', 'g2')];
  assert.equal(mergeAddedPlaylists(local, disk, known), 1);
  assert.deepEqual(local.map(p => p.id), ['a']);
  assert.deepEqual(local[0].items.map(i => i.id), ['s2', 'new']);
});

test('an item moved to another playlist by the page isn\'t copied back to where it was', () => {
  const known = playlistKeys([pl('a', 'm'), pl('b')]);
  const local = [pl('a'), pl('b', 'm')];
  assert.equal(mergeAddedPlaylists(local, [pl('a', 'm'), pl('b')], known), 0);
  assert.deepEqual(local.map(p => p.items.map(i => i.id)), [[], ['m']]);
});

test('playlist keys name every playlist and item, and skip what has no id', () => {
  assert.deepEqual([...playlistKeys([pl('a', 'x'), { name: 'no id' }, { id: 'b' }])], ['p:a', 'i:a/x', 'p:b']);
});

test('a verse cut into slides is followed slide by slide, forward only', () => {
  const key = (t) => t.toLowerCase().replace(/[^a-z]/g, '');
  const slides = [
    { blockIndex: 0, lines: ['Amazing grace how sweet', 'That saved a wretch'] },
    { blockIndex: 0, lines: ['I once was lost', 'But now am found'] },
    { blockIndex: 1, lines: ['Twas grace that taught'] },
  ];
  assert.equal(slideForLine(slides, 0, 0, key('But now am found'), key), 1, 'the second slide of the verse');
  assert.equal(slideForLine(slides, 0, 0, key('That saved a wretch'), key), -1, 'the slide already up');
  assert.equal(slideForLine(slides, 1, 0, key('Amazing grace how sweet'), key), -1, 'never back');
  assert.equal(slideForLine(slides, 0, 0, key('Twas grace that taught'), key), -1, "a line of another verse is the block follower's to move");
  assert.equal(slideForLine(slides, 0, 0, '', key), -1);
});

test('driven through a hymn line by line, the follower and the slide mapping keep the screen on the line sung', () => {
  const fs = require('fs'), path = require('path');
  const { LyricsFollower, tokenizeKeys } = require('./lyrics_follow.js');
  const hymn = JSON.parse(fs.readFileSync(path.join(__dirname, 'hymn-bank.json'), 'utf8')).find((h) => h.title === 'Amazing Grace');
  const clean = (l) => String(l).replace(/\*\s*/g, '').replace(/\uFFFD/g, "'");
  const blocks = hymn.blocks.map((b) => ({ label: b.label, lines: (b.lines || []).map(clean) }));
  const slides = [];   // slides of two lines, as the page cuts a song
  blocks.forEach((b, bi) => { for (let i = 0; i < b.lines.length; i += 2) slides.push({ blockIndex: bi, lines: b.lines.slice(i, i + 2) }); });
  let live = 0, moves = 0;
  const f = new LyricsFollower({ blocks }, {
    onAdvance: (e) => { live = slides.findIndex((s) => s.blockIndex === e.toBlockIdx); moves++; },
    onPosition: (s) => {
      const line = f.lines[s.lineIdx];
      const t = line ? slideForLine(slides, live, s.blockIdx, line.s, (x) => tokenizeKeys(x, f.lang).join('')) : -1;
      if (t >= 0) { live = t; moves++; }
    },
  });
  const fold = (x) => tokenizeKeys(x, f.lang).join('');
  let now = 1000, right = 0, total = 0;
  blocks.forEach((b, bi) => b.lines.forEach((l) => {
    const words = l.split(/\s+/);
    for (let k = 1; k <= words.length; k++) { now += 3000 / words.length; f.ingest(words.slice(0, k).join(' '), { isFinal: k === words.length, now }); }
    now += 400;
    total++;
    if (slides[live].blockIndex === bi && slides[live].lines.some((x) => fold(x) === fold(l))) right++;   // the screen holds the line just sung
  }));
  console.log(`screen held the line sung ${right}/${total}, moves ${moves} for ${slides.length} slides`);
  assert.ok(right / total >= 0.85, `the screen held the line sung ${right} of ${total} times`);
  assert.ok(moves >= slides.length - 2, `moved ${moves} times for ${slides.length} slides`);
});

test('4.9.1 Doxology decks become an ordinary playlist, keeping their titles on screen', () => {
  const service = { id: 'p1', name: 'Sunday', items: [{ id: 's', type: 'slides' }] };
  const hidden = { id: 'p2', name: 'Doxology', hidden: true, pinnedId: 'd', items: [{ id: 'd', type: 'slides', title: 'Praise God' }] };
  const moved = showHiddenPlaylists([service, hidden]);
  assert.equal(moved.changed, true);
  assert.deepEqual(moved.playlists, [service, { id: 'p2', name: 'Doxology', items: [{ id: 'd', type: 'slides', title: 'Praise God', titleHeader: true }] }]);
  assert.equal(showHiddenPlaylists(moved.playlists).changed, false, 'a second start changes nothing');
});

test('an empty Doxology section leaves no playlist behind', () => {
  const moved = showHiddenPlaylists([{ id: 'p1', items: [] }, { id: 'p2', name: 'Doxology', hidden: true, items: [] }]);
  assert.deepEqual(moved.playlists.map((p) => p.id), ['p1']);
  assert.equal(moved.changed, true);
});

test('deleted slides can be put back where they were', () => {
  const blocks = [{ text: 'a' }, { text: 'b' }, { text: 'c' }];
  const undo = [removeSlide('slides', blocks, 2), removeSlide('slides', blocks, 0)];
  assert.deepEqual(blocks.map((b) => b.text), ['b']);
  [...undo].reverse().forEach((u) => u(blocks));
  assert.deepEqual(blocks.map((b) => b.text), ['a', 'b', 'c']);
});

test('a deleted song slide comes back, but never over a verse typed into since', () => {
  const song = () => [{ lines: ['one', 'two', 'three', 'four'] }, { lines: ['chorus'] }];
  const noBreaks = () => {};
  const half = { blockIndex: 0, lineStart: 2, lineEnd: 4 };
  let blocks = song();
  let undo = removeSlide('song', blocks, 1, half, noBreaks);
  assert.deepEqual(blocks[0].lines, ['one', 'two']);
  undo(blocks);
  assert.deepEqual(blocks, song());
  undo = removeSlide('song', blocks, 1, half, noBreaks);
  blocks[0].lines[0] = 'typed since';
  undo(blocks);
  assert.deepEqual(blocks[0].lines, ['typed since', 'two']);
  blocks = song();
  undo = removeSlide('song', blocks, 2, { blockIndex: 1, lineStart: 0, lineEnd: 1 }, noBreaks);
  assert.equal(blocks.length, 1);
  undo(blocks);
  assert.deepEqual(blocks, song());
});

test('a removed playlist item goes back where it was, once', () => {
  const lists = [{ id: 'a', items: [{ id: '1' }, { id: '2' }, { id: '3' }] }, { id: 'b', items: [{ id: '4' }] }];
  const undo = takeItems(lists, (p, i) => i.id === '2' || i.id === '4');
  assert.deepStrictEqual(lists.map((p) => p.items.map((i) => i.id)), [['1', '3'], []]);
  undo(lists);
  undo(lists);
  assert.deepStrictEqual(lists.map((p) => p.items.map((i) => i.id)), [['1', '2', '3'], ['4']]);
  assert.strictEqual(takeItems(lists, () => false), null);
});

test('a slide\'s own time wins over the deck\'s, and 0 makes it wait', () => {
  const item = { type: 'slides', advanceSec: 10, blocks: [{}, { sec: 30 }, { sec: 0 }] };
  assert.deepEqual([0, 1, 2].map(i => slideSeconds(item, {}, i)), [10, 30, 0]);
  assert.equal(slideSeconds({ type: 'slides', blocks: [{}] }, {}, 0), 0);
  // A song's slides are chunks of a stanza: the time belongs to the stanza.
  assert.equal(slideSeconds({ type: 'song', blocks: [{}, { sec: 5 }] }, { blockIndex: 1 }, 3), 5);
});

test('a timed deck moves on, stops at the end, and loops only when asked', () => {
  assert.equal(nextTimedSlide(3, 0, false), 1);
  assert.equal(nextTimedSlide(3, 2, false), null);
  assert.equal(nextTimedSlide(3, 2, true), 0);
  assert.equal(nextTimedSlide(1, 0, true), null);
  assert.equal(isTimedDeck({ blocks: [{}, { sec: 5 }] }), true);
  assert.equal(isTimedDeck({ advanceSec: 0, blocks: [{ sec: 0 }] }), false);
});

const { playlistMenuPlan, exportableItems, exportNames, copyPlaylist } = require('./service_logic.js');
const ids = (plan) => plan.map(g => g.map(m => m.id));
const clean = (t) => String(t || '').replace(/[\\/:*?"<>|]+/g, ' ').trim();

test('a playlist menu offers rename, duplicate and delete, then the exports, then the downloads', () => {
  const p = { items: [{ type: 'slides', title: 'A' }] };
  assert.deepEqual(ids(playlistMenuPlan(p)), [['rename', 'duplicate', 'delete'], ['export'], ['notes', 'transcript', 'verses']]);
  const exp = playlistMenuPlan(p)[1][0];
  assert.deepEqual(exp.submenu.map(m => m.id), ['export:pptx', 'export:pro', 'export:kairo']);
  assert.equal(exp.disabled, false);
  assert.equal(playlistMenuPlan(p)[0][2].danger, true);
});

test('Default can only be exported, and a playlist with nothing to export disables Export', () => {
  assert.deepEqual(ids(playlistMenuPlan({ isDefault: true, items: [] })), [['export'], ['notes', 'transcript', 'verses']]);
  assert.equal(playlistMenuPlan({ items: [{ type: 'timer' }] })[1][0].disabled, true);
  assert.deepEqual(exportableItems({ items: [{ type: 'timer' }, { type: 'song' }, { type: 'image' }] }).map(i => i.type), ['song', 'image']);
});

test('each exported item gets its own file name, numbered when two share one', () => {
  const names = exportNames([{ title: 'Welcome' }, { title: 'welcome' }, { title: 'A/B' }, { title: '' }], clean).map(n => n.name);
  assert.deepEqual(names, ['Welcome', 'welcome 2', 'A B', 'Kairo slides']);
});

test('a copied playlist has its own ids and no link to the Default copy', () => {
  let n = 0;
  const uid = (p) => `${p}-new-${++n}`;
  const p = { id: 'pl-1', name: 'Sunday', items: [{ id: 'song-a', type: 'song', libraryId: 'L1', title: 'X' }] };
  const c = copyPlaylist(p, uid, 'Sunday copy');
  assert.equal(c.name, 'Sunday copy');
  assert.notEqual(c.id, p.id);
  assert.notEqual(c.items[0].id, 'song-a');
  assert.equal(c.items[0].libraryId, undefined);
  assert.equal(p.items[0].libraryId, 'L1');
});

test('two Default playlists become one: the fuller one stays and takes the other one’s items', () => {
  const pls = [
    { id: 'new', name: 'Default', isDefault: true, items: [{ id: 'x' }] },
    { id: 'old', name: 'Default', isDefault: true, items: [{ id: 'a' }, { id: 'b' }] },
    { id: 'sun', name: 'Sunday', items: [] },
  ];
  assert.equal(oneDefault(pls), 'old');
  assert.deepEqual(pls.map(p => p.id), ['old', 'sun']);
  assert.deepEqual(pls[0].items.map(i => i.id), ['a', 'b', 'x']);
  assert.equal(oneDefault(pls), null);
});

test('the add dialog asks for the playlist (or folder) first, then the title, then the theme', () => {
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, 'index.html'), 'utf8');
  const dialog = html.slice(html.indexOf('id="add-confirm-modal"'));
  const at = (id) => dialog.indexOf(`id="${id}"`);
  const order = ['ac-playlist-group', 'ac-folder-group', 'ac-scripture-group', 'ac-title', 'ac-theme', 'ac-author', 'ac-words'].map(at);
  assert.ok(order.every((n) => n > 0));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test('a found run of verses is one deck with a slide for each verse, each keeping its reference', () => {
  const uid = (t) => `${t}-1`;
  const verses = [
    { reference: 'John 3:16', text: 'For God so loved', book: 'John', chapter: 3, verse: 16 },
    { reference: 'John 3:17', text: 'For God sent not', book: 'John', chapter: 3, verse: 17 },
  ];
  assert.deepEqual(scriptureItem(verses, uid, 'warm-scripture'), {
    id: 'slides-1', type: 'slides', title: 'John 3:16–17', themeId: 'warm-scripture',
    blocks: [
      { label: 'John 3:16', text: 'For God so loved', ref: 'John 3:16', book: 'John', chapter: 3, verse: 16 },
      { label: 'John 3:17', text: 'For God sent not', ref: 'John 3:17', book: 'John', chapter: 3, verse: 17 },
    ],
  });
  assert.equal(scriptureItem(verses, uid, null, 'Sunday reading').title, 'Sunday reading');
  assert.equal(scriptureItem([], uid), null);
});

test('one found verse stays the scripture item the assistant adds', () => {
  const item = scriptureItem([{ reference: 'John 3:16', text: 'For God so loved', book: 'John', chapter: 3, verse: 16 }], (t) => `${t}-1`, 'warm-scripture');
  assert.deepEqual(item, { id: 'scr-1', type: 'scripture', title: 'John 3:16', ref: 'John 3:16', text: 'For God so loved', book: 'John', chapter: 3, verse: 16, themeId: 'warm-scripture' });
});

test('the title of a run of verses names the range', () => {
  const v = (book, chapter, verse) => ({ reference: `${book} ${chapter}:${verse}`, book, chapter, verse });
  assert.equal(scriptureTitle([]), '');
  assert.equal(scriptureTitle([v('John', 3, 16)]), 'John 3:16');
  assert.equal(scriptureTitle([v('John', 3, 16), v('John', 3, 17), v('John', 3, 18)]), 'John 3:16–18');
  assert.equal(scriptureTitle([v('John', 3, 36), v('John', 4, 1), v('John', 4, 2)]), 'John 3:36–4:2');
});

test('a picture slide becomes an image layer on black that the slide editor can edit, once', () => {
  const { pictureSlideLayers } = require('./service_logic.js');
  const block = { label: 'Slide 1', image: 'data:image/png;base64,AAAA', imageFileName: 'Banner.png' };
  assert.equal(pictureSlideLayers(block, 'cover', 1920, 1080), true);
  assert.deepEqual(block.layers.map((l) => l.type), ['background', 'image']);
  const pic = block.layers[1];
  assert.equal(pic.src, block.image);
  assert.equal(pic.fit, 'cover');
  assert.equal(pic.name, 'Banner');
  assert.deepEqual(pic.pos, { x: 0, y: 0, w: 1920, h: 1080 });
  assert.equal(block.pictureLayers, true);
  assert.equal(block.image, 'data:image/png;base64,AAAA');   // the follower and Replace still read it
  assert.equal(pictureSlideLayers(block, 'fill', 1920, 1080), false);   // already layers: left as the operator edited it
  assert.equal(block.layers[1].fit, 'cover');
  assert.equal(pictureSlideLayers({ text: 'words' }, 'contain', 1920, 1080), false);
});

test('a picture dropped on a deck is a slide of the deck with the picture added to it', () => {
  const { newPictureSlide } = require('./service_logic.js');
  const b = newPictureSlide(3, 'data:image/jpeg;base64,AAAA', '11.PNG', 1080, 1350, 1920, 1080);
  assert.equal(b.label, 'Slide 3');
  assert.equal(b.text, '');
  assert.equal(b.image, undefined);
  assert.equal(b.imageFileName, '11.PNG');   // said aloud, the file's name brings it up
  const [pic] = b.style.__customLayers;
  assert.equal(pic.type, 'image');
  assert.equal(pic.name, '11');
  assert.deepEqual(pic.pos, { x: 528, y: 0, w: 864, h: 1080 });   // its own shape, in the middle
  assert.equal(newPictureSlide(1, 's', 'a', 400, 300, 1920, 1080).style.__customLayers[0].pos.w, 400);   // never blown up
});
test('in a deck whose slides carry their own design, the picture lies on that background', () => {
  const { newPictureSlide } = require('./service_logic.js');
  const b = newPictureSlide(2, 's', 'a.png', 400, 300, 1920, 1080, { layers: [{ id: 'bg', type: 'background' }], canvasSize: { w: 1920, h: 1080 } });
  assert.deepEqual(b.layers.map(l => l.type), ['background', 'image']);
  assert.equal(b.style, undefined);
});
