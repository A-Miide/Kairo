// The mood window: the parts of the service with their moods, sharing another part's, the lights, and whether words can be read.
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

test('a part’s mood picker: none, its own, sharing another part’s once, and copies of the unused moods', () => {
  const pick = (id) => M.moodChoices(parts, moods, parts.find(x => x.id === id)).map(x => [x.group, x.value, x.label]);
  assert.deepEqual(pick('s3'), [['none', '', 'No mood'], ['same', 'w', 'Share Worship’s mood'], ['own', 'p', 'Word’s own'], ['unused', 'u', 'Copy Spare']]);
  assert.deepEqual(pick('s4').map(x => x[2]), ['No mood', 'Share Worship’s mood', 'Share Word’s mood', 'Copy Spare']);
  assert.deepEqual(pick('s2')[1], ['same', 'w', 'Share Worship’s mood']);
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

test('what an older mood switched on a screen goes back, but not what the operator changed since', () => {
  const before = { bible: { was: true, set: false }, timer: { was: false, set: true } };
  assert.deepEqual(M.layersBack({ bible: false, timer: true }, before), { bible: true, timer: false });
  assert.deepEqual(M.layersBack({ bible: true, timer: true }, before), { timer: false });
  assert.deepEqual(M.layersBack({ bible: false }, undefined), {});
});

test('turning a mood off never puts the mood\'s own picture back', () => {
  const coils = { src: '/Coils.mp4' }, glass = { src: '/Glass.mp4' };
  assert.equal(M.goesBackTo(glass, coils, null), glass);
  assert.equal(M.goesBackTo(null, coils, null), null);
  assert.equal(M.goesBackTo(coils, coils, null), null);            // left behind by an earlier time
  assert.equal(M.goesBackTo(coils, coils, coils), coils);          // chosen for the screen by hand as well
  assert.equal(M.goesBackTo(glass, 'main', null), glass);
});

test('a screen\'s picture is named as the mood\'s only where the mood put it there', () => {
  const coils = { src: '/media/coils.mp4' }, glass = { src: '/media/glass.mp4' };
  assert.equal(M.pictureFromMood(undefined, null, coils, coils), coils);          // the mood's background, on every screen
  assert.equal(M.pictureFromMood(glass, glass, coils, coils), glass);             // given to this screen by name
  assert.equal(M.pictureFromMood(undefined, glass, coils, coils), null);          // chosen by hand over the mood
  assert.equal(M.pictureFromMood(undefined, null, glass, coils), null);           // something else is playing
  assert.equal(M.pictureFromMood(undefined, null, null, null), null);
});

test('a saved change to the running mood sends only the pictures that differ', () => {
  assert.equal(M.otherPicture({ src: '/a' }, { src: '/b' }), true);
  assert.equal(M.otherPicture({ src: '/a', at: 1 }, { src: '/a' }), false);
  assert.equal(M.otherPicture({ src: '/a' }, null), true);
  assert.equal(M.otherPicture(null, 'main'), false);
  assert.equal(M.otherPicture({ src: '/a' }, undefined), false);   // the mood says nothing about it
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
  assert.equal(M.putsUp(Object.assign({}, c, { every: { layers: { media: false } } })), false, 'what a screen shows is its own');
  assert.equal(M.putsUp(Object.assign({}, c, M.withPart(c, 'a', { media: { kind: 'file', src: '/a.mp4' } }, {}))), true);
  const all = M.setEveryMedia(c, { kind: 'file', src: '/a.mp4' });
  assert.equal(M.putsUp(Object.assign({}, c, { every: all.every, cells: all.cells })), true);
});

test('a new mood starts with the first number no mood has', () => {
  assert.equal(M.newName([]), 'Mood 1');
  assert.equal(M.newName([{ name: 'Mood 1' }, { name: 'Prayer' }, { name: 'Mood 3' }]), 'Mood 2');
});

test('the screens ticked are the ones the mood goes on', () => {
  const room = [{ id: 'main' }, { id: 'led' }, { id: 'lobby' }], all = { every: { layers: {} } };
  assert.deepEqual(M.included(all, room, {}), ['main', 'led', 'lobby']);
  const without = { ...all, screens: { lobby: { leave: true } } };
  assert.deepEqual(M.included(without, room, {}), ['main', 'led']);
  // Ticked again it takes the mood's background; unticked it is left as it is.
  assert.deepEqual(M.included(Object.assign({}, without, M.setParts(without, [room[2]], 'every', {})), room, {}), ['main', 'led', 'lobby']);
  assert.deepEqual(M.included(Object.assign({}, without, M.setParts(without, room, 'leave', {})), room, {}), []);
});

test('the screens on one canvas go in and out of a mood together: they share its picture', () => {
  const on = (x) => ({ id: 'w', part: { x, y: 0, w: 0.5, h: 1 } });
  const room = [{ id: 'left', canvas: on(0) }, { id: 'right', canvas: on(0.5) }, { id: 'lobby' }], ids = (sc, canvases) => M.together(room, sc, canvases).map(x => x.id);
  const wall = [{ id: 'w', spans: true }];
  assert.deepEqual(ids(room[1], wall), ['left', 'right']);
  assert.deepEqual(ids(room[2], wall), ['lobby']);
  assert.deepEqual(ids(room[0], [{ id: 'w', spans: false }]), ['left'], 'no picture across them: each on its own');
});

test('a mood is created in its own window and only changed in Moods: a part with none gets no controls', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, 'mood_window.js'), 'utf8');
  assert.match(src, /mood \? preview\(\) : nothingYet\(seg\)/);
  assert.match(src, /mood \? controls\(\) : noControls\(\)/);
  const edit = src.slice(src.indexOf('  function edit(change) {'), src.indexOf('  const across = '));
  assert.doesNotMatch(edit, /moodForPart|newMood/, 'a change never makes a mood');
});

test('a part given a general mood gets a copy of it, and the general mood stays general', async () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, 'mood_window.js'), 'utf8');
  const body = src.slice(src.indexOf('  async function usePicked('), src.indexOf('  function nameRow(')), calls = [];
  const all = { g: { id: 'g', name: 'Warm', colors: { main: '#aa0000' } }, p: { id: 'p', name: 'Sermon', midiTrigger: null } };
  const segs = [{ id: 's', name: 'Sermon', column: 'p', included: true }];
  const ctx = { mood: id => all[id], segments: () => segs, edit: (id, c) => calls.push(['edit', id, c.name, c.id, c.colors.main]), moodForPart: async (s, f) => calls.push(['copy', s.id, f.id]), setPartMood: async (s, id) => calls.push(['set', id]) };
  const use = new Function('w', 'ML', `${body}; return usePicked;`)({ ctx }, () => M);
  await use(segs[0], all.p, { group: 'unused', value: 'g' });
  await use(segs[0], null, { group: 'unused', value: 'g' });
  await use(segs[0], null, { group: 'same', value: 'x' });
  await use(segs[0], all.p, { group: 'none', value: '' });
  assert.deepEqual(calls, [['edit', 'p', 'Sermon', 'p', '#aa0000'], ['copy', 's', 'g'], ['set', 'x'], ['set', null]]);
});

test('deleting a mood names the parts that would be left without one', () => {
  const mood = { id: 'm', name: 'Warm' }, seg = (name, column, order) => ({ id: name, name, column, order });
  assert.equal(M.deleteQuestion(mood, [seg('Prayer', null, 0)]), 'Delete “Warm”?');
  assert.equal(M.deleteQuestion(mood, [seg('Worship', 'm', 0), seg('Prayer', null, 1)]), 'Delete “Warm”? Worship uses it and will have no mood.');
  assert.equal(M.deleteQuestion(mood, [seg('Worship', 'm', 0), seg('Prayer', 'm', 1)]), 'Delete “Warm”? Worship, Prayer use it and will have no mood.');
  assert.equal(M.deleteQuestion(mood, ['A', 'B', 'C', 'D'].map((n, i) => seg(n, 'm', i))), 'Delete “Warm”? 4 parts use it and will have no mood.');
});
