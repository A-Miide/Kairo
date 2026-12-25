'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const SC = require('./slide_colors.js');
const MC = require('./mood_colors.js');
const { shapesScenes, linesScenes } = require('./preservice_looks.js');
const { restyleScenes, untouched } = require('./timer_templates.js');

const BLUE = ['#1d4ed8', '#38bdf8', '#e0f2fe'];
const layersOf = (scenes) => scenes.flatMap(s => s.layers);

for (const [look, make] of [['Shapes', shapesScenes], ['Lines', linesScenes]]) test(`${look}: eleven slides, each with its time in the picture, the last one holding the final minute`, () => {
  const scenes = make();
  assert.equal(scenes.length, 11);
  assert.deepEqual(scenes.map(s => !!s.finale), scenes.map((_, i) => i === 10));
  for (const s of scenes) {
    const time = s.layers.map(l => l.binding).filter(b => /^timer/.test(b || '')).sort();
    assert.ok(String(time) === 'timer' || String(time) === 'timer-m,timer-s', `${s.name} shows the time once: ${time}`);
    assert.equal(new Set(s.layers.map(l => l.id)).size, s.layers.length, `${s.name}: layer ids are its own`);
    assert.ok(s.layers.every(l => l.pos && l.pos.w > 0 && l.pos.h > 0), s.name);
  }
});

test('the pictures of both are in the app, and the server ships these slides', () => {
  for (const l of layersOf([...shapesScenes(), ...linesScenes()]).filter(l => l.type === 'image')) assert.ok(fs.existsSync(path.join(__dirname, l.src)), l.src);
  const pack = JSON.parse(fs.readFileSync(path.join(__dirname, '../src-tauri/crates/kairo-server/data/announcement_pack.json'), 'utf8'));
  assert.deepEqual(pack.shapes, shapesScenes(), 'run node scripts/export-announcement-pack.js');
  assert.deepEqual(pack.lines, linesScenes(), 'run node scripts/export-announcement-pack.js');
});

test('new colours reach every picture, time and accent, and white words stay white', () => {
  const before = layersOf([...shapesScenes(), ...linesScenes()]), after = SC.recolour(before, BLUE);
  after.forEach((l, i) => {
    if (l.type === 'image' || l.takes) assert.deepEqual(l.tint, BLUE);
    if (l.takes) { assert.equal(l.color, SC.colourOf(l.takes, BLUE)); assert.notEqual(l.color, before[i].color); }
    if (l.type === 'text' && !l.takes) assert.equal(l.color, '#ffffff');
    if (l.takes && /^timer/.test(l.binding)) assert.equal(l.warnColor, l.color);
  });
  assert.deepEqual(SC.tintOfScenes([{ layers: after }]), BLUE);
  assert.deepEqual(SC.recolour(after, before[0].tint), before, 'and back again');
});

test("a colour or picture the church chose is left alone", () => {
  const [bg, ...rest] = shapesScenes()[5].layers, time = rest.find(l => l.binding === 'timer');
  const own = SC.recolour([{ ...bg, src: '/api/media/ours.jpg' }, { ...time, color: '#ffffff' }], BLUE);
  assert.equal(SC.wears(own[0]), null);
  assert.equal(own[1].color, '#ffffff');
  assert.equal(SC.recolour([bg], ['red']).length, 1, 'colours that are not colours change nothing');
  assert.deepEqual(SC.recolour([bg], ['red'])[0], bg);
});

test("the filter's table is the mood's own colour sum", () => {
  const cols = SC.table(BLUE).map(r => r.split(' ').map(Number)), t = BLUE.map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));
  for (let v = 0; v <= 255; v += 5) {
    const at = v / 255 * 25, i = Math.min(24, Math.floor(at)), want = MC.inColors(v / 255, t);
    cols.forEach((c, k) => assert.ok(Math.abs((c[i] + (c[i + 1] - c[i]) * (at - i)) * 255 - want[k]) <= 1.5, `${v} ${k}`));
  }
});

test('slides nobody changed give way to a whole template; changed ones keep their words and their last slide', () => {
  const stock = [{ name: 'Hello', layers: [{ type: 'text', name: 'Title', binding: 'custom', customText: 'Hello' }] }, { name: 'End', finale: true, layers: [{ type: 'text', name: 'Title', binding: 'custom', customText: 'Take your seat' }] }];
  assert.equal(untouched(stock, [{ scenes: stock }]), true);
  const ours = JSON.parse(JSON.stringify(stock)); ours[0].layers[0].customText = 'Karibu';
  assert.equal(untouched(ours, [{ scenes: stock }]), false);
  assert.equal(untouched([{ ...stock[0], layers: [...stock[0].layers, { type: 'image', src: '/api/media/logo.png' }] }, stock[1]], [{ scenes: stock }]), false);
  const out = restyleScenes(ours, shapesScenes());
  assert.equal(out[0].layers.find(l => l.name === 'Title').customText, 'Karibu');
  assert.ok(out[1].layers.some(l => l.src === 'backgrounds/pre-burst.jpg'), 'the last slide is the countdown');
});

test('typed words move from Shapes to Lines and back', () => {
  const ours = shapesScenes();
  ours[2].layers.find(l => l.name === 'Title').customText = 'Karibu';
  const lines = restyleScenes(ours, linesScenes()), back = restyleScenes(lines, shapesScenes());
  assert.equal(lines.length, 11);
  assert.equal(lines[2].layers.find(l => l.name === 'Title').customText, 'Karibu');
  assert.ok(lines[2].layers.some(l => l.src === 'backgrounds/pre-lines-visit.jpg'));
  assert.equal(back[2].layers.find(l => l.name === 'Title').customText, 'Karibu');
});

test('with slides taken out, each one left still takes the other look of the same name', () => {
  const some = shapesScenes().filter(s => !/week|prayer$|Midweek|Fellowship/.test(s.name));
  const out = restyleScenes(some, linesScenes());
  assert.deepEqual(out.map(s => s.name), some.map(s => s.name));
  for (const s of out) {
    const lines = linesScenes().find(x => x.name === s.name);
    assert.deepEqual(s.layers.map(l => [l.id, l.src, l.pos]), lines.layers.map(l => [l.id, l.src, l.pos]), s.name);
  }
});
