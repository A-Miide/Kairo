'use strict';
// Where a theme is used: which screens, playlists and timers use a theme, and whether it is on a screen now.
const test = require('node:test');
const assert = require('node:assert/strict');
const { themeUsers, themeTargets } = require('./theme_usage.js');

const ids = (it) => new Set([it.themeId, ...(it.blocks || []).map(b => b.themeId)].filter(Boolean));
const screens = [{ id: 'display-1', name: 'Main screen' }, { id: 'display-2', name: 'Lobby' }];
const playlists = [
  { name: 'Sunday 29 November', items: [{ type: 'slides', themeId: 'a' }, { type: 'song', blocks: [{ themeId: 'a' }] }] },
  { name: 'Youth', items: [{ type: 'timer', title: 'Welcome', themeId: 'a' }, { type: 'slides', themeId: 'b' }] },
];
const users = (id, extra = {}) => themeUsers(id, { screens, themeMap: { 'display-1': 'a', 'display-2': 'b' }, playlists, itemThemeIds: ids, ...extra });

test('lists the screens, playlists and timer segments that use a theme', () => {
  const u = users('a');
  assert.deepEqual(u.screens, ['Main screen']);
  assert.deepEqual(u.items, ['Sunday 29 November playlist', 'Welcome timer']);
});

test('a screen with its own style says so', () => {
  const u = users('b', { screens: [{ id: 'display-1', name: 'Main screen' }, { id: 'display-2', name: 'Lobby', ownStyle: true }] });
  assert.deepEqual(u.screens, ['Lobby (own style)']);
});

test('a playlist is named once however many of its items use the theme', () => {
  assert.deepEqual(users('a').items.filter(x => x.startsWith('Sunday')).length, 1);
});

test('a theme nothing picks is not used', () => {
  const u = users('c');
  assert.deepEqual([u.screens, u.items, u.onScreen], [[], [], false]);
});

test('on screen when a screen has it, or when what is live does', () => {
  assert.equal(users('a').onScreen, true);
  assert.equal(users('c').onScreen, false);
  assert.equal(users('c', { liveThemeId: 'c' }).onScreen, true);
  assert.equal(users('b', { liveThemeId: 'c' }).onScreen, true);
});

test('a theme used only by playlists is not on screen', () => {
  const u = themeUsers('a', { screens, themeMap: { 'display-1': 'b' }, playlists, itemThemeIds: ids });
  assert.equal(u.onScreen, false);
});

test('every output but the Monitors is a target, the main one named Main screen', () => {
  const outputs = [
    { id: 'display-1', name: 'External Display' }, { id: 'display-2', name: 'Lobby' }, { id: 'monitor-1', name: 'Monitor', monitor: true },
    { id: 'ndi-1', name: 'NDI 1' }, { id: 'syphon-1', name: 'Syphon 1' }, { id: 'decklink-1', name: 'Card' }, { id: 'obs', name: 'OBS' }, { id: 'x', name: '' },
  ];
  assert.deepEqual(themeTargets(outputs, 'display-1').map(t => t.name), ['Main screen', 'Lobby', 'NDI 1', 'Syphon 1', 'Card', 'OBS', 'Screen']);
});

test('a broadcast output that shows the theme is listed as using it', () => {
  const u = themeUsers('a', { screens: [{ id: 'ndi-1', name: 'NDI 1' }, { id: 'obs', name: 'OBS' }], themeMap: { 'ndi-1': 'a', obs: 'a' }, playlists: [], itemThemeIds: ids });
  assert.deepEqual(u.screens, ['NDI 1', 'OBS']);
  assert.equal(u.onScreen, true);
});
