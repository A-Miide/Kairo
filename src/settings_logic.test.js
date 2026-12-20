'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const L = require('./settings_logic.js');

test('a shared setting has one home: a Settings page and a field that exists on it', () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  for (const kind of Object.keys(L.HOMES)) {
    const { pane, field } = L.homeOf(kind);
    const open = new RegExp(`<section class="settings-pane(?: active)?" data-pane="${pane}"`).exec(html);
    assert.ok(open, `${kind}: page ${pane} exists`);
    const end = html.indexOf('</section>', open.index);
    assert.ok(html.slice(open.index, end).includes(`id="${field}"`), `${kind}: ${field} is on ${pane}`);
  }
  assert.strictEqual(L.homeOf('nothing'), null);
});

test('the line shown elsewhere names the setting and its value', () => {
  assert.strictEqual(L.homeLine('engine', 'Offline'), 'Engine: Offline');
  assert.strictEqual(L.homeLine('bibleVersion', ' KJV '), 'Bible version: KJV');
  assert.strictEqual(L.homeLine('engine', ''), 'Engine');
  assert.strictEqual(L.homeLine('nothing', 'x'), '');
});

test('both spellings of the offline engine are one engine', () => {
  assert.strictEqual(L.engineName('browser'), 'Offline');
  assert.strictEqual(L.engineName('offline'), 'Offline');
  assert.strictEqual(L.engineName('deepgram'), 'Deepgram');
  assert.strictEqual(L.engineName(undefined), 'Deepgram');
  assert.ok(L.sameEngine('browser', 'offline'));
  assert.ok(!L.sameEngine('browser', 'deepgram'));
});

test('a save says Saved briefly, a failure says so and stays longer, and neither holds a value', () => {
  assert.deepStrictEqual(L.saveNote(true), { text: 'Saved', kind: 'ok', ms: 1500 });
  const bad = L.saveNote(false, 'the key');
  assert.strictEqual(bad.text, 'Couldn’t save the key');
  assert.strictEqual(bad.kind, 'bad');
  assert.ok(bad.ms > L.SAVED_MS);
  assert.strictEqual(L.saveNote(false).text, 'Couldn’t save');
});

test('a save belongs to the change just made, not to one long before', () => {
  assert.ok(L.fresh(1000, 1500));
  assert.ok(!L.fresh(1000, 1000 + L.FRESH_MS + 1));
  assert.ok(!L.fresh(0, 10));
  assert.ok(!L.fresh(2000, 1000));
});

test('the note sits right of a control, else left, else inside its right edge', () => {
  const bounds = { left: 0, top: 0, width: 1000, height: 600 };
  const size = { width: 60, height: 16 };
  assert.deepStrictEqual(L.place({ left: 100, top: 100, width: 200, height: 30 }, bounds, size), { left: 308, top: 107 });
  assert.deepStrictEqual(L.place({ left: 700, top: 100, width: 250, height: 30 }, bounds, size), { left: 632, top: 107 });
  assert.deepStrictEqual(L.place({ left: 10, top: 100, width: 975, height: 30 }, bounds, size), { left: 917, top: 107 });
  assert.deepStrictEqual(L.place({ left: 100, top: 100, width: 200, height: 60 }, bounds, size, true), { left: 232, top: 110 });
});
