// The app tutor: its card stays off the part it explains, its saved place survives anything, and every area points
// at something that exists (help_targets.test.js checks the targets).
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { AREAS, besideBox, readProgress } = require('./app_tutor.js');
const { TASKS, find } = require('./guide_index.js');

const view = { width: 1280, height: 720 };
const card = { width: 340, height: 360 };
const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height });
const overlaps = (spot, b) => spot.left < b.right && spot.left + spot.width > b.left && spot.top < b.bottom && spot.top + card.height > b.top;

test('the card is in the window and off the lit part, at 1280x720', () => {
  const parts = {
    'the middle column': box(246, 52, 686, 664), 'a side column': box(10, 134, 220, 450), 'a top bar button': box(930, 5, 150, 36),
    'the last panel on the right': box(950, 470, 320, 240), 'a stage between two columns': box(300, 60, 680, 650), 'a page beside its menu': box(314, 112, 846, 560),
  };
  for (const [name, b] of Object.entries(parts)) {
    const spot = besideBox(b, view, card);
    assert.ok(!spot.covers && !overlaps(spot, b), `${name}: covered`);
    assert.ok(spot.left >= 0 && spot.left + spot.width <= view.width && spot.top >= 0 && spot.top + card.height <= view.height, `${name}: off the window`);
  }
});

test('a part that leaves no room is said to be covered', () => {
  assert.equal(besideBox(box(0, 0, 1280, 720), view, card).covers, true);
});

test('the saved place is read back, and anything odd starts at the first area', () => {
  const first = { at: AREAS[0].id, seen: [], offered: false };
  for (const raw of [undefined, '', 'not json', 'null', '{"at":"gone","seen":["gone"]}']) assert.deepEqual(readProgress(raw), first);
  assert.deepEqual(readProgress('{"at":"songs","seen":["bible","gone"],"offered":true}'), { at: 'songs', seen: ['bible'], offered: true });
});

test('each area has its own id and short plain words', () => {
  assert.equal(new Set(AREAS.map((a) => a.id)).size, AREAS.length);
  for (const a of AREAS) {
    assert.ok(a.name && a.text.length <= 160, `${a.id}: too wordy`);
    assert.ok((a.text.match(/[.?]( |$)/g) || []).length <= 3, `${a.id}: too many sentences`);
    assert.ok(a.how.length <= 3, `${a.id}: too many how-tos`);
  }
});

test('every "how to" an area offers is a task, and search finds it by its title', () => {
  for (const a of AREAS) for (const title of a.how) {
    assert.ok(TASKS.some(([t]) => t === title), `${a.id}: no task "${title}"`);
    assert.ok(find('How to ' + title).some((r) => r.title === 'How to ' + title), `${a.id}: search does not find "${title}"`);
  }
});

test('the tutor writes nothing but its own place', () => {
  const src = fs.readFileSync(path.join(__dirname, 'app_tutor.js'), 'utf8');
  assert.ok(!/saveSettingsPatch|fetch\(|sendSlide|listen-btn'\)\.click|method:/.test(src));
});

test('"Show me around" is about the screen someone is on', () => {
  const { PARTS, screenOf } = require('./app_tutor_parts.js');
  const is = (o) => screenOf({ view: 'bible', ...o });
  assert.equal(is({ themes: true, view: 'stack' }), 'looks');
  assert.equal(is({ screens: true, moods: true }), 'moods');
  assert.equal(is({ screens: true, tab: 'Stage setup' }), 'stage');
  assert.equal(is({ director: true, themes: false }), 'director');
  assert.deepEqual([is({}), is({ view: 'stack' }), is({ view: 'songs' }), is({ lights: true })], ['bible', 'slides', 'songs', 'lights']);
  for (const [id, s] of Object.entries(PARTS)) for (const [name, , text] of s.parts) assert.ok(name && text.length <= 125, `${id} "${name}": too wordy`);
});
