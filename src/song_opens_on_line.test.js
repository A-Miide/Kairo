// A song that goes up by itself opens on the slide with the line being sung, not on the first slide of that line's part.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, 'service_follower.js'), 'utf8');
const fn = (name) => src.slice(src.indexOf(`function ${name}(`), src.indexOf('\n}', src.indexOf(`function ${name}(`)) + 2);
const blocks = [{ label: 'Verse 1', lines: ['Lanterns burning over water', 'Morning finds the quiet river', 'Every hill is waking slowly', 'We will wait beside the door'] }, { label: 'Chorus', lines: ['Sing it over silver mountains', 'Carry home the evening light'] }];
const slides = blocks.flatMap((b, blockIndex) => [0, 2].filter((i) => i < b.lines.length).map((i) => ({ blockIndex, lines: b.lines.slice(i, i + 2) })));
const ctx = vm.createContext({
  window: { KairoLyricsFollow: require('./lyrics_follow.js'), KairoServiceLogic: require('./service_logic.js') },
  slidesFor: () => slides, songShapeForFollow: (item) => item, firstSlideOfBlock: (_, b) => slides.findIndex((s) => s.blockIndex === b),
});
vm.runInContext(`${fn('slideOfLine')}\n${fn('slideIndexForLine')}`, ctx);
const at = (line) => ctx.slideIndexForLine({ title: 'Lanterns', blocks }, line);

test('a song opens on the slide of the line being sung', () => {
  assert.equal(at('Every hill is waking slowly'), 1);
  assert.equal(at('lanterns burning over water'), 0);
  assert.equal(at('Carry home the evening light'), 2);
});
test('a line that is not in the song, or none, opens it at the start', () => {
  assert.equal(at('nothing of the kind'), 0);
  assert.equal(at(''), 0);
});
