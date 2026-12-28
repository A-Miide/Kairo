// A library song put in a playlist keeps all it holds, and its words can be edited in the library.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const cut = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
const ctx = vm.createContext({ window: { KairoSectionCues: require('./section_cues.js') }, uid: (k) => `${k}-1`, DEFAULT_LINES_PER_SLIDE: 2, linesForTheme() {} });
vm.runInContext(cut(read('service_follower.js'), 'function songItem(h)', '\n}\n') + '\n}\n', ctx);
vm.runInContext(cut(read('service_quick_edit.js'), 'const GROUP_LINE', 'function renderFullEditHeader('), ctx);
const plain = (v) => JSON.parse(JSON.stringify(v));

const song = {
  id: 'lib-1', title: 'A Song', author: 'A Writer', year: 2001, ccli: '1234567', copyright: '© 2001', themeId: 'lyrics-block',
  blocks: [{ label: 'Verse 1', lines: ['one', 'two', 'three'], breaks: [1], transId: '42' }, { label: 'Chorus', lines: ['four', 'five'] }],
};

test('a song copied into a playlist keeps its licence number, breaks and English link', () => {
  const item = plain(ctx.songItem(song));
  assert.equal(item.ccli, '1234567');
  assert.equal(item.copyright, '© 2001');
  assert.equal(item.themeId, 'lyrics-block');
  assert.deepEqual(item.blocks, song.blocks);
});
test('the copy is the playlist’s own', () => {
  const item = ctx.songItem(song);
  item.blocks[0].lines[0] = 'changed';
  assert.equal(song.blocks[0].lines[0], 'one');
});
test('words edited in the library change only the words', () => {
  const item = ctx.songItem(song);
  const text = ctx.itemToText(item);
  assert.deepEqual(plain(ctx.textToBlocks(item, text)), song.blocks, 'nothing typed, nothing changed');
  const next = plain(ctx.textToBlocks(item, text.replace('two', 'too') + '\n\n[Bridge]\nsix'));
  assert.deepEqual(next[0], { ...song.blocks[0], lines: ['one', 'too', 'three'] });
  assert.deepEqual(next[2], { label: 'Bridge', lines: ['six'] });
});

test('a part named on its own line starts a part, with or without brackets', () => {
  const blocks = plain(ctx.textToBlocks({ type: 'song', blocks: [] }, 'Verse 1:\none\ntwo\n\n(CHORUS X2)\nthree\n\nSolo 2x\nfour\n[Our own part]\nRefrain from it'));
  assert.deepEqual(blocks.map((b) => [b.label, b.lines]), [['Verse 1', ['one', 'two']], ['Chorus x2', ['three']], ['Solo x2', ['four']], ['Our own part', ['Refrain from it']]]);
});
