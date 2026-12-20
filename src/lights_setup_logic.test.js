// Tests for src/lights_setup_logic.js — the Lights workspace's rules.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('./lights_setup_logic.js');

const fx = (id, extra = {}) => ({ id, name: id, kind: 'rgb', universe: 1, address: 1, placed: false, x: 0.5, y: 0.5, ...extra });
const cfg = (fixtures = [], scenes = [], extra = {}) => ({ enabled: false, fixtures, scenes, ...extra });
const moods = () => L.MOOD_IDS.map(id => ({ id, name: id, levels: [] }));

test('the preview shows the look’s colour and level, and nothing when a light is out', () => {
  const c = cfg([fx('w'), fx('x')], [{ id: 's', levels: [{ fixture: 'w', level: 60, color: '#5b5bff' }, { fixture: 'x', level: 0, color: '#ffffff' }] }]);
  assert.deepEqual(L.preview(c, 's', 'w', false), { on: true, color: '#5b5bff', level: 60 });
  assert.equal(L.preview(c, 's', 'x', false).on, false, 'level 0 is out');
  assert.equal(L.preview(c, 's', 'nobody', false).on, false, 'not in the look is out');
  assert.equal(L.preview(c, 's', 'w', true).on, false, 'blackout puts everything out');
  assert.equal(L.preview(c, null, 'w', false).on, false, 'no look up yet');
  assert.equal(L.preview(c, 'gone', 'w', false).on, false);
});

test('a pointer over the stage becomes a place from 0 to 1; outside it is nothing', () => {
  const rect = { left: 100, top: 50, width: 400, height: 200 };
  assert.deepEqual(L.placeFromPoint(rect, 300, 150), { x: 0.5, y: 0.5 });
  assert.deepEqual(L.placeFromPoint(rect, 100, 50), { x: 0, y: 0 });
  assert.deepEqual(L.placeFromPoint(rect, 500, 250), { x: 1, y: 1 });
  assert.equal(L.placeFromPoint(rect, 99, 150), null);
  assert.equal(L.placeFromPoint(rect, 300, 251), null);
  assert.equal(L.placeFromPoint({ left: 0, top: 0, width: 0, height: 0 }, 0, 0), null);
  assert.equal(L.placeFromPoint(null, 1, 1), null);
});

test('"Line them up" spreads the lights not on the stage evenly in one row', () => {
  const c = cfg([fx('a'), fx('b', { placed: true }), fx('c'), fx('d')]);
  const row = L.lineUp(c);
  assert.deepEqual(row.map(r => r.id), ['a', 'c', 'd']);
  assert.deepEqual(row.map(r => Math.round(r.x * 100)), [25, 50, 75]);
  assert.ok(row.every(r => r.y === row[0].y));
  assert.deepEqual(L.lineUp(cfg([fx('a', { placed: true })])), []);
});

test('a scan’s answer is put in plain words', () => {
  assert.equal(L.scanWords([]).tone, 'none');
  assert.match(L.scanWords([]).text, /add your lights by hand/i);
  const silent = [{ name: 'Stage box', ip: '10.0.0.2', lists_lights: false, lights: [], universes: [1] }];
  assert.match(L.scanWords(silent).text, /Stage box.*can.t list its lights/);
  const listing = [{ name: 'Stage box', ip: '10.0.0.2', lists_lights: true, lights: [{}, {}], universes: [1] }];
  assert.deepEqual(L.scanWords(listing), { tone: 'found', text: 'Found Stage box. 2 lights listed.' });
  assert.match(L.scanWords([...silent, ...listing]).text, /Found 2 boxes/);
  for (const b of [[], silent, listing]) assert.doesNotMatch(L.scanWords(b).text, /universe|channel|dmx|rdm/i);
});

test('hand-picked lights go where the one box listens, when there is only one place', () => {
  assert.equal(L.boxUniverse([{ universes: [3] }, { universes: [3] }]), 3);
  assert.equal(L.boxUniverse([{ universes: [1, 2] }]), null);
  assert.equal(L.boxUniverse([]), null);
});

test('a found light is named by its label, else its model, and known once added', () => {
  assert.equal(L.foundName({ label: 'Left wash', model: 'Par' }), 'Left wash');
  assert.equal(L.foundName({ label: '', model: 'Par 3ch' }), 'Par 3ch');
  assert.equal(L.foundName({ label: '', model: '' }), 'Light');
  assert.equal(L.foundName({ label: 'x'.repeat(60) }).length, 40);
  const light = { uid: '4a50:00000001', node: '10.0.0.2' };
  assert.equal(L.isAdded(cfg([fx('a', { rdm: { uid: '4a50:00000001', node: '10.0.0.2' } })]), light), true);
  assert.equal(L.isAdded(cfg([fx('a')]), light), false);
});

test('the library line says how many lights are kept or how to get some', () => {
  assert.match(L.libraryWords(0, 0), /^No library yet/);
  assert.equal(L.libraryWords(1, 1), '1 light in your library from 1 maker.');
  assert.equal(L.libraryWords(950, 120), '950 lights in your library from 120 makers.');
});

test('a chosen set of files is sorted into zips, light files and the rest', () => {
  const f = (name, size = 10) => ({ name, size });
  const plan = L.importPlan([f('lib.ZIP'), f('par.json'), f('big.json', 2 << 20), f('logo.png'), f('x.json')]);
  assert.deepEqual([plan.zips.length, plan.jsons.length, plan.left], [1, 2, 2]);
  assert.deepEqual(L.batches([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(L.batches([], 2), []);
});

test('the preview follows what physical faders have set', () => {
  const c = cfg([fx('w')], [{ id: 's', levels: [{ fixture: 'w', level: 80, color: '#ff0000' }] }]);
  assert.equal(L.preview(c, 's', 'w', false, { lights: { w: 50 } }).level, 40);
  assert.equal(L.preview(c, 's', 'w', false, { lights: { w: 50 }, scenes: { s: 50 } }).level, 20, 'the light’s and the look’s faders multiply');
  assert.equal(L.preview(c, 's', 'w', false, { lights: { w: 0 } }).on, false, 'a fader at the bottom puts the light out');
  assert.equal(L.preview(c, 's', 'w', false, { lights: { other: 10 } }).level, 80, 'a fader on another light changes nothing');
  assert.equal(L.preview(c, 's', 'w', false).level, 80);
});

test('a light or look knows which fader it has', () => {
  const c = cfg([], [], { faders: [{ channel: 1, controller: 7, target: { kind: 'light', id: 'a' } }, { channel: 1, controller: 8, target: { kind: 'scene', id: 'a' } }] });
  assert.equal(L.faderLabel(L.faderFor(c, 'light', 'a')), 'Slider 7');
  assert.equal(L.faderFor(c, 'scene', 'a').controller, 8);
  assert.equal(L.faderFor(c, 'light', 'b'), null);
  assert.equal(L.faderFor(cfg(), 'light', 'a'), null);
});

test('a new chase runs through the moods, leaving Off out', () => {
  const c = cfg([], moods());
  const ch = L.newChase(c, 'chase-1');
  assert.deepEqual(ch.steps.map(x => x.scene), ['mood-welcome', 'mood-worship', 'mood-prayer', 'mood-preaching']);
  assert.equal(ch.name, 'Chase 1');
  assert.equal(ch.loop, true);
  const two = L.newChase(cfg([], [{ id: 'a', name: 'A', levels: [] }, { id: 'b', name: 'B', levels: [] }], { chases: [{}] }), 'x');
  assert.deepEqual(two.steps.map(x => x.scene), ['a', 'b']);
  assert.equal(two.name, 'Chase 2');
  assert.deepEqual(L.newChase(cfg(), 'y').steps, []);
});

test('a chase says where it is', () => {
  const ch = { id: 'c', steps: [{ hold: 8, fade: 3 }, { hold: 2, fade: 0 }, { hold: 'x', fade: 1 }] };
  assert.equal(L.chaseWords(ch, { chase: { id: 'c', index: 1, running: true } }), 'Step 2 of 3');
  assert.equal(L.chaseWords(ch, { chase: { id: 'c', index: 2, running: false } }), 'Stopped');
  assert.equal(L.chaseWords(ch, { chase: { id: 'other', index: 0, running: true } }), 'Stopped');
  assert.equal(L.chaseWords(ch, {}), 'Stopped');
});

test('the stage shows the screen colour on the lights that follow it, and only while they are lit', () => {
  const c = cfg([{ id: 'a', group: 'Front', kind: 'rgb' }, { id: 'b', group: '', kind: 'rgb' }], [{ id: 's', name: 'S', levels: [{ fixture: 'a', level: 80, color: '#ff0000' }, { fixture: 'b', level: 80, color: '#ff0000' }] }]);
  c.follow = { groups: ['Front'] };
  const live = { follow: '#0000ff' };
  assert.equal(L.preview(c, 's', 'a', false, null, live).color, '#0000ff');
  assert.equal(L.preview(c, 's', 'b', false, null, live).color, '#ff0000');
  assert.equal(L.preview(c, 's', 'a', false, null, {}).color, '#ff0000');
  assert.equal(L.preview(c, null, 'a', false, null, live).on, false);
  assert.equal(L.preview(c, 's', 'a', true, null, live).on, false);
});

test('groups are listed once, the unnamed one as Lights, and switched on and off without touching the rest', () => {
  const c = cfg([{ id: 'a', group: 'Front' }, { id: 'b', group: '' }, { id: 'c', group: 'Front' }]);
  assert.deepEqual(L.groupsOf(c), [{ id: 'Front', label: 'Front' }, { id: '', label: 'Lights' }]);
  const f = L.withColorFrom({ groups: ['x', 'Front'] }, 'Front', 'main');
  assert.deepEqual(f, { groups: ['x'], main: ['Front'], second: [] }, 'a group has one colour source');
  assert.equal(L.colorFrom({ follow: f }, 'Front'), 'main');
  assert.equal(L.colorFrom({ follow: L.withColorFrom(f, 'Front', '') }, 'Front'), '');
  assert.equal(L.colorFrom({ follow: { groups: [''] } }, undefined), 'screen');
  assert.equal(L.colorFrom({}, 'Front'), '');
});

test('each stage view shows two of a light’s three places, and all of them together', () => {
  const f = { x: 0.2, y: 0.8, z: 0.6 };
  assert.deepEqual(L.project('top', f), { u: 0.2, v: 0.8, depth: 0.6 });
  assert.equal(L.project('front', f).u, 0.2);
  assert.ok(Math.abs(L.project('front', f).v - 0.4) < 1e-9);
  assert.equal(L.project('side', f).u, 0.8);
  assert.ok(Math.abs(L.project('side', f).v - 0.4) < 1e-9);
  const a = L.project('all', f);
  assert.ok(a.u >= 0 && a.u <= 1 && a.v >= 0 && a.v <= 1);
  assert.equal(L.project('top', { x: 0.5, y: 0.5 }).depth, L.heightOf({}));
});

test('a place in a view sets only the fields that view shows; "all" sets nothing', () => {
  assert.deepEqual(L.unproject('top', 0.3, 0.9), { x: 0.3, y: 0.9 });
  const front = L.unproject('front', 0.3, 0.25);
  assert.equal(front.x, 0.3); assert.ok(Math.abs(front.z - 0.75) < 1e-9); assert.equal('y' in front, false);
  const side = L.unproject('side', 0.4, 0.5);
  assert.equal(side.y, 0.4); assert.equal(side.z, 0.5); assert.equal('x' in side, false);
  assert.equal(L.unproject('all', 0.5, 0.5), null);
  assert.deepEqual(L.unproject('top', 2, -1), { x: 1, y: 0 });
});

test('moving in a view and drawing it again agree', () => {
  for (const view of ['top', 'front', 'side']) {
    const f = { x: 0.3, y: 0.6, z: 0.4 };
    const p = L.project(view, f);
    const back = Object.assign({}, f, L.unproject(view, p.u, p.v));
    assert.ok(Math.abs(back.x - f.x) < 1e-9 && Math.abs(back.y - f.y) < 1e-9 && Math.abs(back.z - f.z) < 1e-9, view);
  }
});

test('arrow keys move a light along the view’s own axes, and not at all in the all view', () => {
  const f = { x: 0.5, y: 0.5, z: 0.5 };
  assert.ok(L.nudgeIn('top', f, 'ArrowRight').x > 0.5);
  assert.ok(L.nudgeIn('front', f, 'ArrowUp').z > 0.5);
  assert.ok(L.nudgeIn('side', f, 'ArrowRight').y > 0.5);
  assert.equal(L.nudgeIn('all', f, 'ArrowLeft'), null);
  assert.equal(L.nudgeIn('top', f, 'a'), null);
  assert.deepEqual(L.nudgeIn('top', { x: 0.01, y: 0.99, z: 0.5 }, 'ArrowLeft'), { x: 0, y: 0.99 }, 'stays on the stage');
});

test('dropping a light on a view picture uses that view; outside it, or in all, is nothing', () => {
  const rect = { left: 0, top: 0, width: 200, height: 100 };
  assert.deepEqual(L.placeIn('top', rect, 100, 50), { x: 0.5, y: 0.5 });
  assert.deepEqual(L.placeIn('front', rect, 100, 25), { x: 0.5, z: 0.75 });
  assert.equal(L.placeIn('front', rect, 300, 50), null);
  assert.equal(L.placeIn('all', rect, 100, 50), null);
});

test('the all view keeps every light inside the picture, with a floor and a line down from each light', () => {
  for (const x of [0, 1]) for (const y of [0, 1]) for (const z of [0, 1]) {
    const p = L.project('all', { x, y, z });
    assert.ok(p.u >= 0 && p.u <= 1 && p.v >= 0 && p.v <= 1, `${x},${y},${z}`);
  }
  assert.equal(L.floorCorners().length, 4);
  const [top, floor] = L.dropLine({ x: 0.4, y: 0.4, z: 0.8 });
  assert.equal(top[0], floor[0]);
  assert.ok(top[1] < floor[1]);
  assert.deepEqual(L.VIEWS, ['top', 'front', 'side', 'all']);
});

test('the Add lights panel asks to start sending only when it began empty, has lights now, and sending is off', () => {
  const some = cfg([fx('a')]);
  assert.equal(L.asksToSend(some, true, false), true);
  assert.equal(L.asksToSend(some, false, false), false, 'a later visit does not ask again');
  assert.equal(L.asksToSend(cfg([]), true, false), false, 'no lights yet');
  assert.equal(L.asksToSend(cfg([fx('a')], [], { enabled: true }), true, false), false, 'already sending');
  assert.equal(L.asksToSend(some, true, true), false, 'another PC sends the lights');
  assert.equal(L.asksToSend(cfg([fx('a')], [], { control: 'desk' }), true, false), false, 'a desk in charge has its own switch');
});

test('sending off is flagged only while looks exist and nobody else is in charge', () => {
  const look = [{ id: 's' }];
  assert.equal(L.notSending(cfg([fx('a')], look), false, false), true);
  assert.equal(L.notSending(cfg([fx('a')], []), false, false), false, 'no looks yet');
  assert.equal(L.notSending(cfg([fx('a')], look, { enabled: true }), false, false), false);
  assert.equal(L.notSending(cfg([fx('a')], look), true, false), false, 'another PC sends');
  assert.equal(L.notSending(cfg([fx('a')], look), false, true), false, 'handed back to the desk on purpose');
});

test('Hand back to desk shows only while sending and a desk or console input is connected', () => {
  const on = cfg([fx('a')], [], { enabled: true });
  assert.equal(L.showHandBack(on, ['Console'], false), true);
  assert.equal(L.showHandBack(on, [], false), false, 'no input found');
  assert.equal(L.showHandBack(cfg([fx('a')], [], { enabled: false }), ['Console'], false), false, 'nothing to hand back');
  assert.equal(L.showHandBack(on, ['Console'], true), false);
  assert.equal(L.showHandBack(Object.assign({}, on, { control: 'program' }), ['Console'], false), false);
});

test('Lights links to the MIDI settings only when MIDI is set up', () => {
  assert.equal(L.midiSetUp({}, cfg()), false);
  assert.equal(L.midiSetUp({ midiSource: 'Console' }, cfg()), true);
  assert.equal(L.midiSetUp({ midiMapEnabled: true }, cfg()), true);
  assert.equal(L.midiSetUp({}, cfg([], [], { faders: [{ controller: 7 }] })), true);
});
