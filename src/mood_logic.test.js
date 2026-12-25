// The mood window: the parts of the service with their moods, "Same as" another part, the lights, and whether words can be read.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('./mood_logic.js');
const G = require('./clip_grid_logic.js');
const S = require('./screens_logic.js');
const L = require('./lights_setup_logic.js');

const seg = (id, name, order, column, more) => Object.assign({ id, name, order, column: column || null, status: 'pending' }, more);
const moods = [{ id: 'w', name: 'Worship', colors: { main: '#102080', second: '#c04040', light: '#ffffff' } }, { id: 'p', name: 'Prayer' }, { id: 'u', name: 'Spare' }];
const parts = [seg('s2', 'Prayer', 2, 'w'), seg('s1', 'Worship', 1, 'w'), seg('s3', 'Word', 3, 'p'), seg('s4', 'Offering', 4, null), seg('s5', 'Left out', 5, 'u', { included: false })];

test('the parts are listed in service order with their mood and colours, and a shared mood says which part it is the same as', () => {
  const rows = M.partRows(parts, moods);
  assert.deepEqual(rows.map(r => r.name), ['Worship', 'Prayer', 'Word', 'Offering'], 'a part left out of the service is not listed');
  assert.deepEqual(rows.map(r => r.moodName), ['Worship', 'Worship', 'Prayer', null]);
  assert.deepEqual(rows.map(r => r.sameAs), [null, 'Worship', null, null]);
  assert.deepEqual(rows[0].colors, moods[0].colors);
  assert.equal(rows[3].moodId, null);
  assert.equal(M.partRows([seg('a', 'A', 1, 'gone')], moods)[0].moodId, null, 'a mood that was deleted reads as none');
});

test('moods no part uses are listed apart; a part left out of the service does not use its mood', () => {
  assert.deepEqual(M.notInService(parts, moods).map(c => c.id), ['u']);
  assert.deepEqual(M.notInService([], moods).map(c => c.id), ['w', 'p', 'u']);
});

test('the other parts that share a part’s mood', () => {
  assert.deepEqual(M.sharedWith(parts, parts[0]), ['Worship']);
  assert.deepEqual(M.sharedWith(parts, parts[2]), []);
  assert.deepEqual(M.sharedWith(parts, parts[3]), []);
});

test('a part’s mood picker: none, its own, “Same as” another part once, a new one, and the unused moods', () => {
  const pick = (id) => M.moodChoices(parts, moods, parts.find(x => x.id === id)).map(x => [x.group, x.value, x.label]);
  assert.deepEqual(pick('s3'), [['none', '', 'Nothing set'], ['same', 'w', 'Same as Worship'], ['own', 'p', 'Only this part'], ['unused', 'u', 'Spare']]);
  assert.deepEqual(pick('s4').map(x => x[2]), ['Nothing set', 'Same as Worship', 'Same as Word', 'Spare']);
  assert.deepEqual(pick('s2')[1], ['same', 'w', 'Same as Worship']);
});

test('contrast: the words and the background, 3:1 and below is hard to read', () => {
  assert.equal(M.contrast('#ffffff', '#000000').toFixed(1), '21.0');
  assert.equal(M.contrast('#ffffff', '#ffffff'), 1);
  assert.equal(M.contrast('white', '#000000'), null);
  assert.equal(M.readability('#ffffff', '#101830').hard, false);
  assert.equal(M.readability('#ffffff', '#f2f0e8').hard, true, 'white words on a pale background');
  assert.equal(M.readability('#222222', '#e0e0e0').hard, false);
  assert.equal(M.readability('#ffffff', '#999999').hard, true, 'about 2.8:1');
  assert.equal(M.readability('#ffffff', '#777777').hard, false, 'about 4.5:1');
  assert.equal(M.readability('#ffffff', 'nope'), null, 'an unknown colour says nothing');
});

test('a picture in the mood’s three colours shows the colour for its own brightness', () => {
  const colors = { main: '#102080', second: '#c04040', light: '#ffffff' };
  assert.equal(M.tintedAt(colors, 0.4), '#102080', 'mid-dark parts take the main colour');
  assert.equal(M.tintedAt(colors, 0.72), '#c04040');
  assert.equal(M.tintedAt(colors, 1), '#ffffff');
  assert.equal(M.tintedAt(colors, 0), '#01030a', 'the darkest parts are the main colour, nearly black');
  assert.equal(M.tintedAt(null, 0.5), null);
  assert.equal(M.tintedAt(colors, NaN), null);
});

test('the average colour of some pixels, ignoring see-through ones', () => {
  assert.equal(M.averageOf([255, 0, 0, 255, 0, 0, 255, 255, 9, 9, 9, 0]), '#800080');
  assert.equal(M.averageOf([1, 2, 3, 0]), null);
  assert.equal(M.averageOf([]), null);
});

test('what a screen’s own style changes, in plain words', () => {
  assert.equal(S.ownStyleText(null), '');
  assert.equal(S.ownStyleText({ words: { size: 70, areas: [{ shows: 'reference' }] } }), 'Smaller words, extra text areas (reference)');
  assert.equal(S.ownStyleText({ words: { color: '#ffffff', upper: true }, overlay: { kind: 'fade' } }), 'Own text colour, capitals, a shade over the background');
  assert.equal(S.ownStyleText({ overlays: [] }), 'No overlays');
  assert.equal(S.ownStyleText({ overlays: ['a', 'b'] }), 'Only 2 overlays');
  assert.equal(S.ownStyleText({ media: { kind: 'picture', src: '/api/media/bin/file/a.png' } }), '', 'a background chosen by hand is not a text style');
  assert.equal(S.ownStyleOf({ screenStyles: { r: { words: { size: 130 } } } }, ['l', 'r']), 'Larger words', 'the screens that share a picture share its style');
  assert.equal(S.ownStyleOf({ screenStyles: {} }, ['l']), '');
});

test('a mood gives the lights its colours only when it says so', () => {
  const colors = { main: '#102080', second: '#c04040', light: '#ffffff' };
  const make = (extra) => G.normalize({ columns: [Object.assign({ id: 'm', name: 'Mood' }, extra)] }).columns[0];
  assert.equal(G.lightColors(make({ colors })), null);
  assert.deepEqual(G.lightColors(make({ colors, lightsTake: true })), make({ colors }).colors);
  assert.equal(G.lightColors(make({ lightsTake: true })), null);
});

test('making all lights follow the mood sets every group to its main colour', () => {
  const cfg = { fixtures: [{ id: 'a', group: 'Front' }, { id: 'b', group: 'Back' }, { id: 'c', group: '' }], follow: { groups: ['Back'], main: [], second: [] } };
  assert.equal(L.followsMood(cfg), false);
  const next = Object.assign({}, cfg, { follow: L.allFollowMood(cfg) });
  assert.equal(L.followsMood(next), true);
  assert.deepEqual(['Front', 'Back', ''].map(g => L.colorFrom(next, g)), ['main', 'main', 'main']);
  assert.equal(L.followsMood({ fixtures: [{ id: 'a', group: 'Front' }], follow: { second: ['Front'] } }), true);
});

test('a duplicated mood sits after the original with its own id and name, and no MIDI note', () => {
  const grid = G.normalize({ columns: [{ id: 'a', name: 'Worship', every: {}, midiTrigger: { channel: 0, note: 5 } }, { id: 'b', name: 'Word' }] });
  const next = G.duplicateColumn(grid, 'a');
  assert.deepEqual(next.columns.map(c => c.name), ['Worship', 'Worship copy', 'Word']);
  assert.notEqual(next.columns[1].id, 'a');
  assert.equal(next.columns[1].midiTrigger, null);
  assert.equal(G.duplicateColumn(grid, 'missing'), grid);
});

test('what the screens show: each choice reads back as itself, and other switches are kept', () => {
  for (const id of ['all', 'words', 'media', 'off']) assert.equal(M.showsOf(M.layersFor(id, {})), id);
  assert.equal(M.showsOf({}), 'room');
  assert.equal(M.showsOf({ overlay: false }), 'room');
  assert.deepEqual(M.layersFor('room', { bible: false, overlay: false }), { overlay: false });
  const some = M.layersFor('some', {}, { bible: true, slide: true, timer: false, media: true });
  assert.deepEqual(some, { bible: true, slide: true, timer: false, media: true });
  assert.equal(M.showsOf(some), 'some');
});

test('what a mood hides comes back with the next mood that does not name it', () => {
  const room = { bible: true, media: true };
  const a = M.layerSwitches(room, { bible: false }, undefined);
  assert.deepEqual(a, { set: { bible: false }, before: { bible: { was: true, set: false } } });
  const b = M.layerSwitches({ bible: false, media: true }, { bible: false, media: false }, a.before);
  assert.deepEqual(b.set, { media: false });
  assert.deepEqual(b.before.bible, { was: true, set: false });
  assert.deepEqual(M.layerSwitches({ bible: false, media: false }, {}, b.before), { set: { bible: true, media: true }, before: {} });
});

test('a switch the operator changed while the mood was up is left as they put it', () => {
  const before = { bible: { was: true, set: false }, timer: { was: false, set: true } };
  assert.deepEqual(M.layerSwitches({ bible: true, timer: true }, {}, before), { set: { timer: false }, before: {} });
});

test('turning a mood off never puts the mood\'s own picture back', () => {
  const coils = { src: '/Coils.mp4' }, glass = { src: '/Glass.mp4' };
  assert.equal(M.goesBackTo(glass, coils, null), glass);
  assert.equal(M.goesBackTo(null, coils, null), null);
  assert.equal(M.goesBackTo(coils, coils, null), null);            // left behind by an earlier time
  assert.equal(M.goesBackTo(coils, coils, coils), coils);          // chosen for the screen by hand as well
  assert.equal(M.goesBackTo(glass, 'main', null), glass);
});

test('a saved change to the running mood sends only the pictures that differ', () => {
  assert.equal(M.otherPicture({ src: '/a' }, { src: '/b' }), true);
  assert.equal(M.otherPicture({ src: '/a', at: 1 }, { src: '/a' }), false);
  assert.equal(M.otherPicture({ src: '/a' }, null), true);
  assert.equal(M.otherPicture(null, 'main'), false);
  assert.equal(M.otherPicture({ src: '/a' }, undefined), false);   // the mood says nothing about it
});

test('the card\'s switch says which mood is up, and only offers what can happen', () => {
  assert.deepEqual([M.cardMood({ up: 'Worship', parts: true, ready: 'Mood 1', on: true }).text, M.cardMood({ up: 'Welcome', parts: false, ready: 'Mood 1', on: false }).checked], ['Mood: Worship', true]);
  assert.equal(M.cardMood({ up: null, parts: true, ready: 'Mood 1', on: false }).checked, false);
  assert.equal(M.cardMood({ up: null, parts: true, ready: 'Mood 1', on: true }).checked, true);
  const own = M.cardMood({ up: null, parts: false, ready: 'Mood 1', on: false });
  assert.deepEqual([own.text, own.checked], ['Mood: Mood 1', false], 'no part has a mood: the switch is the mood\'s own');
  assert.equal(M.cardMood({ up: null, parts: false, ready: null, on: true }), null);
});

test('the screens a mood sets apart or leaves alone are named', () => {
  const room = [{ id: 'a', name: 'Audience' }, { id: 'l', name: 'LED wall' }, { id: 't', name: 'Lobby TV' }];
  const c = { every: { layers: {} }, screens: { l: { built: true, layers: {} }, t: { leave: true, layers: {} } }, canvases: {}, cells: {} };
  assert.equal(M.apartText(c, room, {}), 'Set differently: LED wall. Left as it is: Lobby TV.');
  assert.equal(M.apartText({ every: { layers: {} } }, room, {}), '');
});

test('a saved change to the running mood knows which screens are newly left alone, and which come back', () => {
  assert.deepEqual(M.heldChange({ a: {} }, ['a', 'b']), { left: ['b'], back: [] });
  assert.deepEqual(M.heldChange({ a: {}, b: {} }, ['b']), { left: [], back: ['a'] });
});

test('a mood switched on goes to the screens ticked, and the others are left as they are', () => {
  const room = [{ id: 'a' }, { id: 'l' }, { id: 't' }], [a, l] = room, c = { every: { layers: {} }, screens: {}, canvases: {}, cells: {} };
  const how = (m) => room.map(sc => M.partOf(m, sc, {}));
  assert.equal(M.forTicked(c, room, [], {}), null, 'none ticked: every screen');
  assert.equal(M.forTicked(c, room, room, {}), null);
  const one = Object.assign({}, c, M.forTicked(c, room, [l], {}));
  assert.deepEqual(how(one), ['leave', 'every', 'leave']);
  const other = Object.assign({}, one, M.forTicked(one, room, [a], {}));
  assert.deepEqual(how(other), ['every', 'leave', 'leave'], 'ticks changed before the next time');
  const apart = Object.assign({}, c, M.withPart(c, 'l', { media: { kind: 'file', src: '/a.mp4' } }, {}));
  assert.equal(M.forTicked(apart, room, [l], {}), null, 'ticked only to set it differently: the others still take the mood');
});

test('a mood with nothing to show yet has nothing on the screens to protect', () => {
  const c = { every: { layers: {} }, screens: {}, canvases: {}, cells: {} };
  assert.equal(M.putsUp(c), false);
  assert.equal(M.putsUp(Object.assign({}, c, { colors: { main: '#572613' }, screens: { a: { layers: {}, leave: true } } })), false);
  assert.equal(M.putsUp(Object.assign({}, c, { colors: { main: '#572613' }, lightsTake: true })), true);
  assert.equal(M.putsUp(Object.assign({}, c, { every: { layers: { media: false } } })), true);
  assert.equal(M.putsUp(Object.assign({}, c, M.withPart(c, 'a', { media: { kind: 'file', src: '/a.mp4' } }, {}))), true);
  const all = M.setEveryMedia(c, { kind: 'file', src: '/a.mp4' });
  assert.equal(M.putsUp(Object.assign({}, c, { every: all.every, cells: all.cells })), true);
});

test('a new mood starts with the first number no mood has', () => {
  assert.equal(M.newName([]), 'Mood 1');
  assert.equal(M.newName([{ name: 'Mood 1' }, { name: 'Prayer' }, { name: 'Mood 3' }]), 'Mood 2');
});

test('picking a mood ticks the screens it includes, and a change to just those is the mood\'s own', () => {
  const room = [{ id: 'main' }, { id: 'led' }, { id: 'lobby' }], all = { every: { layers: {} } };
  assert.deepEqual(M.included(all, room, {}), ['main', 'led', 'lobby']);
  const without = { ...all, screens: { lobby: { leave: true } } };
  assert.deepEqual(M.included(without, room, {}), ['main', 'led']);
  assert.ok(M.ticksWhole(without, room, ['main', 'led'], {}));
  assert.ok(!M.ticksWhole(without, room, ['main'], {}), 'one unticked: the rest are set on their own');
  assert.ok(!M.ticksWhole(without, room, ['main', 'led', 'lobby'], {}), 'one it leaves out ticked too');
  assert.ok(!M.ticksWhole({ ...all, screens: { led: { built: true, layers: {}, media: 'main' } } }, room, ['main', 'led', 'lobby'], {}), 'one set differently');
  assert.ok(!M.ticksWhole(all, room, [], {}));
});
