'use strict';
// Every edit in Theme Studio is saved and can be undone the same way: through tsSave (theme_studio_fields.js), which knows
// whether a theme or one slide is open. An edit that only saves for one of them is lost in the other.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILES = fs.readdirSync(__dirname).filter((f) => /^theme_studio.*\.js$/.test(f) && !f.endsWith('.test.js'));
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');

test('no edit is saved for a slide and not for a theme', () => {
  const only = FILES.flatMap((f) => read(f).split('\n').map((line, i) => [`${f}:${i + 1}`, line])
    .filter(([at, line]) => /tsMode === 'item'\)\s*\{?\s*(tsSave|scheduleItemStyleAutosave)\(\)/.test(line) && !/^function tsSave\(/.test(line)).map(([at]) => at));
  assert.deepEqual(only, []);
});

test('a layer’s eye, its name and a pasted layer all go through the save', () => {
  const near = (f, words, lines) => { const s = read(f), at = s.indexOf(words); assert.ok(at > 0, `${words} in ${f}`); return s.slice(at).split('\n').slice(0, lines).join('\n'); };
  assert.match(near('theme_studio_layers.js', 'layer.visible = !layer.visible;', 5), /tsSave\(\)/);
  assert.match(near('theme_studio_props_text.js', 'layer.name = nameInp.value;', 1), /tsSave\(\)/);
  assert.match(near('theme_studio_props_media.js', 'layer.name = nameInp.value;', 1), /tsSave\(\)/);
  assert.match(near('theme_studio_item_mode.js', 'function pasteLayers()', 16), /tsSave\(\)/);
  assert.match(near('theme_studio_item_mode.js', 'function pasteStyle(', 8), /tsSave\(\)/);
});

test('each edit is one step back, and an unrecorded one would be swallowed by the next', () => {
  const s = read('theme_studio_fields.js'), from = s.indexOf('function createHistory('), ctx = vm.createContext({ setTimeout: () => 1, clearTimeout() {} });
  vm.runInContext(s.slice(from, s.indexOf('\n}\n', from) + 3), ctx);
  const look = { shown: true, size: 64 };
  let saved = 0;
  const h = ctx.createHistory({ capture: () => ({ ...look }), restore: (was) => Object.assign(look, was), settle: () => { saved++; } });
  h.reset();
  look.shown = false; h.edited(); h.settle();
  look.size = 90; h.edited(); h.settle();
  assert.equal(saved, 2);
  h.undo();
  assert.deepEqual(look, { shown: false, size: 64 });
  h.undo();
  assert.deepEqual(look, { shown: true, size: 64 });
  h.redo();
  assert.deepEqual(look, { shown: false, size: 64 });
});

test('Escape after typing on the canvas keeps the words, on a text box as on a slide', () => {
  const s = read('theme_studio_canvas.js'), body = s.slice(s.indexOf('function beginInlineTextEdit('));
  const escape = body.indexOf("e.key === 'Escape'");
  assert.match(body.slice(escape, escape + 90), /commit\(\)/);
  assert.ok(escape < body.indexOf('if (isVerseSlide) {\n      // Matches'), 'before the slide and the text box part ways');
  assert.doesNotMatch(body, /customText = original/);
});
