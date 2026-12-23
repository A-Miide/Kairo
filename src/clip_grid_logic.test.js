// Tests for src/clip_grid_logic.js — the clip grid's rules.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const G = require('./clip_grid_logic.js');

const layout = (id, extra = {}) => ({ id, name: id, videoId: '@first', layers: { bible: true, slide: true, media: true, timer: true, video: true }, overlays: null, themeId: null, ...extra });

test('a Layout becomes a column and comes back as the same Layout, without overlays (a mood holds none)', () => {
  const cases = [
    layout('a'),
    layout('b', { videoId: null, layers: { bible: false, slide: true, media: false, timer: true, video: false }, themeId: 'screen-lower-third' }),
    layout('c', { videoId: 'cam-2' }),
  ];
  const grid = G.fromLayouts(cases);
  assert.equal(grid.columns.length, 3);
  cases.forEach((l, i) => assert.deepEqual(G.toLayout(grid.columns[i]), l));
});

test('what a mood can hold is kept from a Layout: video off, each words layer and the theme; its overlays are dropped', () => {
  const l = layout('x', { layers: { bible: false, slide: true, media: false, timer: true, video: false }, overlays: ['a', 'b'], themeId: 't1' });
  const c = G.fromLayouts([l]).columns[0];
  assert.deepEqual(c.cells.background, { kind: 'off' });
  assert.deepEqual(c.cells.words.layers, { bible: false, slide: true, media: false, timer: true });
  assert.equal(c.cells.overlay, undefined);
  assert.equal(c.themeId, 't1');
});

test('an empty cell leaves its layer as it was: a column with no clips changes nothing', () => {
  const col = G.newColumn(G.normalize(null), 'Prayer').columns[0];
  const plan = G.columnPlan(col);
  assert.deepEqual(plan.patch, { layers: {} });
  assert.equal(plan.light, null);
  assert.equal(plan.midiCue, null);
  assert.equal(plan.sound, null);
  assert.deepEqual(plan.skipped, []);
});

test('taking a clip out of a cell makes it empty again', () => {
  let grid = G.newColumn(G.normalize(null), 'Prayer');
  const id = grid.columns[0].id;
  grid = G.setClip(grid, id, 'words', { kind: 'words', layers: { bible: true, slide: true, media: true, timer: true } });
  assert.ok(grid.columns[0].cells.words);
  grid = G.setClip(grid, id, 'words', null);
  assert.equal(grid.columns[0].cells.words, undefined);
  assert.equal(G.setClip(grid, id, 'nonsense', { kind: 'off' }), grid);
});

test('a cue fires its layers, its lights look, its MIDI cue and its sound together', () => {
  let grid = G.newColumn(G.normalize(null), 'Worship');
  const id = grid.columns[0].id;
  grid = G.setClip(grid, id, 'background', { kind: 'input', videoId: 'cam-1' });
  grid = G.setClip(grid, id, 'words', { kind: 'words', layers: { bible: false, slide: true, media: true, timer: true } });
  grid.columns[0].light = 'mood-worship';
  grid.columns[0].midiCue = 'midi-abc';
  grid.columns[0].sound = { do: 'play', track: 'walk-in.mp3' };
  const plan = G.columnPlan(grid.columns[0]);
  assert.equal(plan.patch.videoId, 'cam-1');
  assert.deepEqual(plan.patch.layers, { video: true, bible: false, slide: true, media: true, timer: true });
  assert.equal(plan.light, 'mood-worship');
  assert.equal(plan.midiCue, 'midi-abc');
  assert.deepEqual(plan.sound, { do: 'play', track: 'walk-in.mp3' });
});

test('a video or picture clip keeps its opacity, blend, speed and loop, kept inside their limits', () => {
  let grid = G.newColumn(G.normalize(null), 'Altar call');
  const id = grid.columns[0].id;
  grid = G.setClip(grid, id, 'motion', { kind: 'file', path: '/api/media/bin/file/embers.mp4', name: 'Embers', opacity: 250, blend: 'add', speed: 9, loop: false });
  const c = grid.columns[0].cells.motion;
  assert.deepEqual(c, { kind: 'file', path: '/api/media/bin/file/embers.mp4', name: 'Embers', loop: false, opacity: 100, blend: 'add', speed: 4 });
  grid = G.setClip(grid, id, 'motion', { kind: 'picture', path: '/api/media/bin/file/a.png', opacity: -5, blend: 'nonsense', speed: 0 });
  assert.deepEqual(grid.columns[0].cells.motion, { kind: 'picture', path: '/api/media/bin/file/a.png', name: '', loop: true, opacity: 0, blend: 'normal', speed: 0.25 });
});

test('only an address in the Media Bin can be a clip; anything else is not kept', () => {
  let grid = G.newColumn(G.normalize(null), 'x');
  const id = grid.columns[0].id;
  for (const path of ['https://example.com/a.mp4', '/etc/passwd', 'file:///v/loop.mp4', '', null, 5]) {
    assert.equal(G.setClip(grid, id, 'background', { kind: 'file', path }).columns[0].cells.background, undefined, String(path));
  }
  assert.equal(G.setClip(grid, id, 'motion', { kind: 'input', videoId: 'cam' }).columns[0].cells.motion, undefined, 'a camera is background only');
});

test('firing names the clip rows it sets: the clip, or null to clear a row; a row with no clip is not named', () => {
  let grid = G.newColumn(G.normalize(null), 'Worship');
  const id = grid.columns[0].id;
  grid = G.setClip(grid, id, 'background', { kind: 'file', path: '/api/media/bin/file/loop.mp4', name: 'Loop' });
  grid = G.setClip(grid, id, 'motion', { kind: 'off' });
  const plan = G.columnPlan(grid.columns[0]);
  assert.deepEqual(Object.keys(plan.clips).sort(), ['background', 'motion']);
  assert.deepEqual(plan.clips.background, { kind: 'file', src: '/api/media/bin/file/loop.mp4', name: 'Loop', loop: true, opacity: 100, blend: 'normal', speed: 1 });
  assert.equal(plan.clips.motion, null);
  assert.deepEqual(plan.skipped, []);
  assert.deepEqual(G.columnPlan(G.newColumn(G.normalize(null), 'Empty').columns[0]).clips, {});
});

test('a camera as background clears the background clip, and a column never fires a clip it cannot show', () => {
  let grid = G.newColumn(G.normalize(null), 'Cam');
  const id = grid.columns[0].id;
  grid = G.setClip(grid, id, 'background', { kind: 'off' });
  const plan = G.columnPlan(grid.columns[0]);
  assert.equal(plan.clips.background, null);
  assert.equal(plan.patch.layers.video, false);
});

test('stored junk is cleaned: unknown kinds, wrong rows, long names, duplicate ids, too many columns', () => {
  const raw = { columns: [
    { id: 'k', name: '  a   very  long name '.repeat(5), cells: { words: { kind: 'input' }, bogus: { kind: 'off' }, background: { kind: 'nope' }, overlay: { kind: 'overlays', ids: ['x', 3, 'y'] } } },
    { id: 'k', name: 'dup', cells: {} },
    null, 'x',
  ] };
  const g = G.normalize(raw);
  assert.equal(g.columns.length, 2);
  assert.notEqual(g.columns[0].id, g.columns[1].id);
  assert.ok(g.columns[0].name.length <= 40);
  assert.deepEqual(Object.keys(g.columns[0].cells), [], 'a mood no longer holds overlays');
  const many = G.normalize({ columns: Array.from({ length: 200 }, (_, i) => ({ id: 'c' + i, name: 'n' })) });
  assert.equal(many.columns.length, G.MAX_COLUMNS);
  assert.equal(G.normalize('x').columns.length, 0);
});

test('every grid has the normal screen and no LED wall unless one is added on purpose', () => {
  const g = G.normalize(null);
  assert.deepEqual(g.screens.map(s => s.kind), ['screen']);
  assert.equal(G.normalize({ screens: [{ id: 'main', kind: 'wall' }] }).screens.length, 1);
});

test('Layouts saved later appear as new columns; existing columns are left alone', () => {
  const first = G.fromLayouts([layout('a'), layout('b')]);
  const edited = G.setClip(first, 'a', 'background', { kind: 'off' });
  const next = G.addNewLayouts(edited, [layout('a'), layout('b'), layout('c')]);
  assert.deepEqual(next.columns.map(c => c.id), ['a', 'b', 'c']);
  assert.deepEqual(next.columns[0].cells.background, { kind: 'off' });
  assert.equal(G.addNewLayouts(edited, [layout('a')]), edited);
});

test('the app’s grid is the saved one; Layouts become cues only while the cues are the Layouts', () => {
  assert.equal(G.gridFor({ directorLooks: [layout('a')] }).columns.length, 0);
  assert.equal(G.gridFor({ clipGridOn: true, directorLooks: [layout('a')] }).columns.length, 1);
  assert.equal(G.gridFor({}).columns.length, 0);
  assert.equal(G.gridFor(null).columns.length, 0);
  const saved = G.fromLayouts([layout('a')]);
  assert.equal(G.gridFor({ clipGrid: saved, directorLooks: [layout('a'), layout('z')] }).columns.length, 1);
  assert.equal(G.gridFor({ clipGridOn: true, clipGrid: saved, directorLooks: [layout('a'), layout('z')] }).columns.length, 2);
});

test('Alt+number and OSC reach the nth column, one to nine, and nothing past the end', () => {
  const g = G.fromLayouts([layout('a'), layout('b')]);
  assert.equal(G.columnAt(g, 1).id, 'a');
  assert.equal(G.columnAt(g, 2).id, 'b');
  assert.equal(G.columnAt(g, 3), null);
  assert.equal(G.columnAt(g, 0), null);
  assert.equal(G.columnAt(g, 1.5), null);
});

test('while the grid is the master the Layouts are its columns in order, so Layout N is column N', () => {
  const g = G.fromLayouts([layout('a'), layout('b', { videoId: null, layers: { bible: false, slide: true, media: true, timer: true, video: false } })]);
  const edited = G.setClip(g, 'a', 'words', { kind: 'words', layers: { bible: false, slide: true, media: true, timer: true } });
  const out = G.mirrorLayouts(edited);
  assert.deepEqual(out.map(l => l.id), ['a', 'b']);
  assert.equal(out[0].layers.bible, false);
  assert.equal(out[1].layers.video, false);
  assert.deepEqual(out[1], { id: 'b', name: 'b', videoId: null, layers: { bible: false, slide: true, media: true, timer: true, video: false }, overlays: null, themeId: null });
});

test('a cue keeps its MIDI cue id and its sound; anything else is dropped', () => {
  const grid = G.normalize({ columns: [
    { id: 'a', name: 'Worship', midiCue: 'midi-1', sound: { do: 'play', track: 'song.mp3' } },
    { id: 'b', name: 'Prayer', midiCue: 5, sound: { do: 'stop', track: 'ignored' } },
    { id: 'c', name: 'Altar', midiCue: '', sound: { do: 'play' } },
    { id: 'd', name: 'Old', midi: { note: 60 }, sound: 'loud' },
  ] });
  assert.equal(grid.columns[0].midiCue, 'midi-1');
  assert.deepEqual(grid.columns[0].sound, { do: 'play', track: 'song.mp3' });
  assert.equal(grid.columns[1].midiCue, null);
  assert.deepEqual(grid.columns[1].sound, { do: 'stop' });
  assert.equal(grid.columns[2].midiCue, null);
  assert.equal(grid.columns[2].sound, null);        // a play with no track is nothing
  assert.equal(grid.columns[3].midiCue, null);      // the old unused field is not carried
  assert.equal(grid.columns[3].sound, null);
});

test('a Layout converted to a cue has no MIDI and no sound, and the round trip still holds', () => {
  const g = G.fromLayouts([{ id: 'l1', name: 'Worship', videoId: null, layers: { video: true }, overlays: null, themeId: null }]);
  assert.equal(g.columns[0].midiCue, null);
  assert.equal(g.columns[0].sound, null);
  assert.equal(G.toLayout(g.columns[0]).id, 'l1');
});

test('a new cue is named Cue and its number', () => {
  assert.equal(G.newColumn(G.normalize(null), '').columns[0].name, 'Cue 1');
});

test('a cue keeps per-screen layer switches; unnamed screens and unset layers are left as they are', () => {
  const grid = G.normalize({ columns: [{ id: 'a', name: 'Worship', screens: {
    'display-2': { layers: { bible: false, video: true, slide: 'yes', nonsense: true } },
    'monitor-1': { layers: {} },
    'ndi-1': 'x',
    '': { layers: { bible: true } },
  } }] });
  assert.deepEqual(grid.columns[0].screens, { 'display-2': { layers: { bible: false, video: true } } });
  assert.deepEqual(G.columnPlan(grid.columns[0]).screens, { 'display-2': { layers: { bible: false, video: true } } });
  assert.deepEqual(G.normalize({ columns: [{ id: 'b', screens: 5 }] }).columns[0].screens, {});
  assert.deepEqual(G.fromLayouts([{ id: 'l1', name: 'x', layers: {} }]).columns[0].screens, {});
});

test('a cue answers to its name as a slug; the first of two like names wins; empty names cannot be called', () => {
  assert.equal(G.cueSlug('Sunday Worship!'), 'sunday-worship');
  assert.equal(G.cueSlug('  Café — Altar call  '), 'cafe-altar-call');
  assert.equal(G.cueSlug('???'), '');
  assert.equal(G.cueSlug('x'.repeat(60)).length, 40);
  const grid = G.normalize({ columns: [{ id: 'a', name: 'Worship' }, { id: 'b', name: 'worship' }, { id: 'c', name: 'Prayer' }, { id: 'd', name: '!!!' }] });
  assert.equal(G.cueBySlug(grid, 'worship').id, 'a');
  assert.equal(G.cueBySlug(grid, 'prayer').id, 'c');
  assert.equal(G.cueBySlug(grid, 'nope'), null);
  assert.equal(G.cueBySlug(grid, ''), null);
  assert.deepEqual(G.cueActions(grid), [{ id: 'cue-worship', label: 'Cue: Worship' }, { id: 'cue-prayer', label: 'Cue: Prayer' }]);
});

test('a cue keeps the MIDI note that starts it; a bad note or channel is dropped; clashes are found', () => {
  const grid = G.normalize({ columns: [
    { id: 'a', name: 'Worship', midiTrigger: { channel: 3, note: 60 } },
    { id: 'b', name: 'Prayer', midiTrigger: { note: 60 } },
    { id: 'c', name: 'Altar', midiTrigger: { channel: 1, note: 200 } },
    { id: 'd', name: 'Old', midiTrigger: { channel: 17, note: 5 } },
    { id: 'e', name: 'Odd', midiTrigger: 'C4' },
    { id: 'f', name: 'Other channel', midiTrigger: { channel: 4, note: 60 } },
  ] });
  assert.deepEqual(grid.columns[0].midiTrigger, { channel: 3, note: 60 });
  assert.deepEqual(grid.columns[1].midiTrigger, { channel: 0, note: 60 });   // no channel = any channel
  assert.equal(grid.columns[2].midiTrigger, null);
  assert.equal(grid.columns[3].midiTrigger, null);
  assert.equal(grid.columns[4].midiTrigger, null);
  assert.equal(G.triggerText(grid.columns[0].midiTrigger), 'Note 60, channel 3');
  assert.equal(G.triggerText(grid.columns[1].midiTrigger), 'Note 60, any channel');
  assert.equal(G.triggerText(null), '');
  assert.equal(G.triggerClash(grid, grid.columns[0]).id, 'b');     // 'b' hears any channel, so it overlaps
  assert.equal(G.triggerClash(grid, grid.columns[5]).id, 'b');
  assert.equal(G.triggerClash(G.normalize({ columns: [grid.columns[0], grid.columns[5]] }), grid.columns[0]), null);   // channels 3 and 4 do not overlap
  assert.equal(G.fromLayouts([{ id: 'l1', name: 'x', layers: {} }]).columns[0].midiTrigger, null);
});

test('a cue sets what a canvas plays: its own Media Bin file, the cue background, or nothing', () => {
  const g = G.normalize({ columns: [{ id: 'c1', name: 'Walk in', canvases: {
    wall: { media: { kind: 'file', src: '/api/media/loop.mp4', name: 'Loop' } },
    side: { plays: 'none' }, back: { plays: 'main' },
    bad: { media: { kind: 'file', src: 'http://elsewhere/x.mp4' } }, odd: 7 } }] });
  const plan = G.columnPlan(g.columns[0]);
  assert.deepStrictEqual(plan.canvases, { wall: { plays: 'media', media: { kind: 'file', src: '/api/media/loop.mp4', name: 'Loop' } }, side: { plays: 'none' }, back: { plays: 'main' } });
});

test('a cue note that Settings → MIDI also uses is named, on overlapping channels only', () => {
  const midi = { map: [['clear-all', 'Clear all', 100], ['slide-next', 'Next slide', 112]], sections: ['Intro', 'Verse 1', '', 'Chorus'] };
  const s = { midiMapEnabled: true, midiSectionsEnabled: true };
  assert.equal(G.triggerSettingsClash({ note: 112, channel: 0 }, s, midi), 'Next slide');
  assert.equal(G.triggerSettingsClash({ note: 112, channel: 2 }, s, midi), 'Next slide');
  assert.equal(G.triggerSettingsClash({ note: 112, channel: 5 }, s, midi), null);               // map listens on channel 2
  assert.equal(G.triggerSettingsClash({ note: 112, channel: 2 }, { ...s, midiMapNotes: { 'slide-next': null } }, midi), null);
  assert.equal(G.triggerSettingsClash({ note: 3, channel: 16 }, s, midi), 'the “Chorus” section marker');
  assert.equal(G.triggerSettingsClash({ note: 2, channel: 16 }, s, midi), null);                // a blank section name is no marker
  assert.equal(G.triggerSettingsClash({ note: 3, channel: 16 }, { midiMapEnabled: true }, midi), null);
  assert.equal(G.triggerSettingsClash(null, s, midi), null);
  const band = { midiBandEnabled: true, midiBandCues: { chorus: { channel: 3, number: 60 } } };
  assert.equal(G.triggerSettingsClash({ note: 60, channel: 0 }, band, { band: [['chorus', 'Chorus']] }), 'the “Chorus” band cue');
  assert.equal(G.triggerSettingsClash({ note: 60, channel: 4 }, band, { band: [['chorus', 'Chorus']] }), null);
});

test('a mood keeps each screen it was built on and its switches, and drops the text style and shade older moods had', () => {
  const style = { overlay: { kind: 'fade', color: '#000000', opacity: 70 }, words: { place: 'upper' }, overlays: ['logo'] };
  const grid = G.normalize({ columns: [{ id: 'c1', name: 'Worship', cells: { overlay: { kind: 'overlays', ids: ['x'] } }, every: Object.assign({ layers: { slide: false } }, style), screens: {
    'display-2': { built: true },
    'display-3': Object.assign({ layers: { bible: true } }, style),
    'display-4': { overlay: { kind: 'nope' } },
  } }] });
  const c = grid.columns[0], sc = c.screens;
  assert.deepEqual(sc['display-2'], { layers: {}, built: true });
  assert.deepEqual(sc['display-3'], { layers: { bible: true } });
  assert.equal(sc['display-4'], undefined);
  assert.deepEqual(c.every, { layers: { slide: false } });
  assert.equal(c.cells.overlay, undefined);
});
test('a canvas set up in a mood keeps its switches and not a text style', () => {
  const g = G.normalize({ columns: [{ id: 'c1', name: 'Worship', canvases: { wall: { built: true, layers: { bible: false, nope: true }, words: { color: '#ffffff' }, overlay: { kind: 'tint' } } } }] });
  const wall = G.columnPlan(g.columns[0]).canvases.wall;
  assert.strictEqual(wall.built, true);
  assert.deepStrictEqual(wall.layers, { bible: false });
  assert.strictEqual(wall.words, undefined);
  assert.strictEqual(wall.overlay, undefined);
  assert.strictEqual(wall.plays, undefined, 'the picture is kept');
});
