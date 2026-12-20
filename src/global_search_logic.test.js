// What the global search finds by name: themes, moods, screens and Settings rows.
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('./global_search_logic.js');

const themes = [{ id: 't1', name: 'Sunday Morning' }, { id: 't2', name: 'Morning Glory' }, { id: 't3', name: 'Night' }];

test('a name matches on the phrase or on every word, and one that is the query or starts with it comes first', () => {
  assert.deepEqual(L.named('morning', themes).map(x => x.id), ['t2', 't1'], 'starts with it, then contains it');
  assert.deepEqual(L.named('glory morning', themes).map(x => x.id), ['t2'], 'every word, any order');
  assert.deepEqual(L.named('MORNING GLORY', themes).map(x => x.id), ['t2'], 'case does not matter');
  assert.deepEqual(L.named('sunday', themes).map(x => x.id), ['t1']);
  assert.deepEqual(L.named('zzz', themes), []);
  assert.deepEqual(L.named('', themes), []);
});

test('words like "the" need not appear, and a name that is exactly the query leads', () => {
  const list = [{ id: 'a', name: 'Night watch' }, { id: 'b', name: 'Night' }];
  assert.deepEqual(L.named('night', list).map(x => x.id), ['b', 'a']);
  assert.deepEqual(L.named('the night', [{ id: 'c', name: 'Night' }]).map(x => x.id), ['c'], '"the" is left out');
});

const rows = [
  { pane: 'bible', paneName: 'Bible', kind: 'row', label: 'Bible version', section: 'Scripture' },
  { pane: 'bible', paneName: 'Bible', kind: 'row', label: 'Bible version', section: 'Other' },
  { pane: 'outputs', paneName: 'Outputs', kind: 'section', label: 'Outputs' },
  { pane: 'audio', paneName: 'Audio', kind: 'row', label: 'Sound output', section: 'Audio' },
];

test('Settings rows match on their label, once each, with the pane they live in', () => {
  const r = L.settingsMatches('bible version', rows);
  assert.equal(r.length, 1);
  assert.equal(r[0].pane, 'bible');
  assert.equal(r[0].name, 'Bible version');
  assert.deepEqual(L.settingsMatches('output', rows).map(x => x.label), ['Outputs', 'Sound output'], 'a heading that starts with it first');
});

test('groups come in the order themes, moods, screens, Settings, and only those with a match', () => {
  const g = L.groups('worship', {
    themes: [{ id: 't', name: 'Worship dark' }],
    moods: [{ id: 'm', name: 'Worship' }],
    screens: [{ id: 's', name: 'Left screen' }],
    settings: [{ pane: 'x', paneName: 'X', kind: 'row', label: 'Worship room' }],
  });
  assert.deepEqual(g.map(x => x.key), ['themes', 'moods', 'settings']);
  assert.deepEqual(g.map(x => x.lead), [true, true, true]);
  assert.deepEqual(L.groups('left', { themes: [], moods: [], screens: [{ id: 's', name: 'Stage left' }], settings: [] }).map(x => [x.key, x.lead]), [['screens', false]]);
  assert.deepEqual(L.groups('', { themes, moods: [], screens: [], settings: [] }), []);
});

test('canvases, light looks and macros are found by name too', () => {
  const g = L.groups('worship', { canvases: [{ id: 'c', name: 'Worship wall' }], lights: [{ id: 'l', name: 'Worship' }], macros: [{ id: 'm', name: 'Start worship' }, { id: 'n', name: 'Offering' }] });
  assert.deepEqual(g.map(x => [x.key, x.items.map(i => i.id)]), [['canvases', ['c']], ['lights', ['l']], ['macros', ['m']]]);
});
