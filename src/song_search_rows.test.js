// The songs listed under the library's own: the line shown is the one that was typed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, 'service_song_library.js'), 'utf8');
const body = src.slice(src.indexOf('function typedLine('), src.indexOf("// A row like the library's own"));
const typedLine = new Function('window', `${body}; return typedLine;`)({ KairoSongIdentify: require('./song_identify.js'), KairoSongLookup: require('./song_lookup.js') });
const words = 'The river runs beyond the hill\nAnd morning finds me singing\nA lantern in the window, Olúwa';

test('the line that holds what was typed is shown, whichever part of it', () => {
  assert.equal(typedLine(words, 'morning finds'), 'And morning finds me singing');
  assert.equal(typedLine(words, 'window oluwa'), 'A lantern in the window, Olúwa', 'accents and signs aside');
});
test('words running across two lines show both', () => {
  assert.equal(typedLine(words, 'me singing a lantern'), 'And morning finds me singing / A lantern in the window, Olúwa');
});
test('a song listed for its title shows no line of its own', () => {
  assert.equal(typedLine(words, 'silver hill'), '');
  assert.equal(typedLine(words, ''), '');
});
