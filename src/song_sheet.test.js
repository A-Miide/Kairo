// What a song sheet says about its song, apart from the words.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { read } = require('./song_sheet.js');
const part = (label, ...lines) => ({ label, lines, own: [...lines], section: true });
const slide = (...lines) => ({ label: 'Slide 1', lines, own: [...lines] });
const verse = part('Verse 1', 'Morning light is breaking through', 'Every shadow runs from You');

test('the title, the writer and the number above the words', () => {
  const r = read([slide('Morning Light', 'Words and music: Ada Cole', 'CCLI Song # 1234567'), verse]);
  assert.deepEqual([r.title, r.author, r.ccli, r.blocks], ['Morning Light', 'Ada Cole', '1234567', [verse]]);
  assert.equal(read([slide('Morning Light', 'Ada Cole & Ben Smith'), verse]).author, 'Ada Cole & Ben Smith');
  assert.equal(read([slide('Morning Light', 'Key: G'), verse]).title, 'Morning Light');
  assert.equal(read([slide('Morning Light', 'Words: Ada Cole', 'Music: Ben Smith'), verse]).author, 'Ada Cole, Ben Smith');
});

test('the lines below the words', () => {
  const r = read([slide('Morning Light'), verse, slide('Ada Cole | Ben Smith', 'CCLI Song # 1234567', '© 2010 Cole Songs', 'For use solely with the SongSelect® Terms of Use. All rights reserved. www.ccli.com', 'CCLI License # 99')]);
  assert.deepEqual([r.title, r.author, r.ccli, r.copyright, r.blocks.length], ['Morning Light', 'Ada Cole, Ben Smith', '1234567', '© 2010 Cole Songs', 1]);
  const joined = read([part('Verse 1', 'one', 'two', '© 2010 Cole Songs')]);
  assert.equal(joined.blocks.length, 1);
  const two = read([verse, part('Chorus', 'one', 'two', '© 2010 Cole Songs')]);
  assert.deepEqual([two.blocks[1].lines, two.blocks[1].own], [['one', 'two'], ['one', 'two']]);
});

test('words that could be sung stay', () => {
  const opening = slide('Holy, holy, holy', 'Lord God Almighty', 'Early in the morning');
  assert.deepEqual(read([opening, verse]).blocks, [opening, verse]);
  const quiet = slide('By your grace I stand', 'Music fills the room tonight');
  assert.deepEqual(read([quiet, verse]).blocks, [quiet, verse]);
  // With no part named it is not taken for a song, except on its way into the library, and then only with a credit to go by.
  assert.equal(read([slide('Notes', 'Author: Ada Cole'), slide('a', 'b')]).title, '');
  assert.equal(read([slide('Morning Light', 'Words: Ada Cole'), slide('a', 'b')], { library: true }).title, 'Morning Light');
  assert.equal(read([slide('a', 'b'), slide('c', 'd')], { library: true }).blocks.length, 2);
});
