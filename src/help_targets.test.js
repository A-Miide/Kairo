// Stale help is caught here: every guide entry and tour step must point at something that exists.
//
// What is checked: each static #id in a guide entry's or tour step's selector is in index.html or is one of the
// RUNTIME ids below (drawn by a script, and each of those must still appear in a script). Each Settings page a step
// names must have a nav button in index.html. Help topics a tour belongs to are checked in kairo_tours.test.js.
//
// What is not checked, because it can't be known without running the page: class-only selectors (.ls-col, .ss-tabs,
// .out-card…), :nth-child and text matches, and a step whose target is a function. Run each tour by hand for those.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { TASKS } = require('./guide_index.js');
const { AREAS } = require('./app_tutor.js');
const { PARTS } = require('./app_tutor_parts.js');

const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const page = read('index.html');
const scripts = fs.readdirSync(__dirname).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js') && f !== 'app_tutor_parts.js').map(read).join('\n');

// Drawn by a script, not in index.html.
const RUNTIME = ['kairo-helper', 
  'svc-popover', 'svc-items-list', 'svc-stack-list', 'svc-slide-search', 'svc-view-chips', 'svc-add-section-btn',
  'ls-playlists-list', 'ts-add-image-btn', 'ts-add-qr-btn', 'ts-tool-shape-btn', 'ts-layers-list', 'ts-props-tab-animate',
  'ts-save-btn', 'looks-list', 'new-look-btn', 'theme-more-btn', 'looks-preview-stage', 'segment-add-btn',
  'mcp-enabled', 'link-root', 'streaming-panel', 'outputs-detail', 'audio-out-host', 'overlays-panel', 'macros-panel',
  'midi-map-section', 'midi-sections-section', 'midi-out-section', 'midi-faders-section', 'midi-source',
  'lang-engine', 'lang-screen-section', 'stt-language', 'bible-translate-to-select',
  'svp-rows', 'svp-save', 'oos-startbar', 'video-director-btn', 'vd-band',
];
const inPage = (id) => page.includes(`id="${id}"`);

const guideIds = [];
for (const [title, , steps] of TASKS) for (const [, sel] of steps) {
  for (const [, id] of String(Array.isArray(sel) ? sel[0] : sel).matchAll(/#([\w-]+)/g)) guideIds.push([`guide "${title}"`, id]);
}
const tourSrc = read('kairo_tours.js');
const tourIds = [];
tourSrc.split('\n').filter((l) => /\bsel:/.test(l)).forEach((l, i) => {
  for (const [, id] of l.matchAll(/#([\w-]+)/g)) tourIds.push([`tour step line ${i + 1}`, id]);
});

test('every #id a guide entry or tour step points at exists', () => {
  const all = [...guideIds, ...tourIds];
  assert.ok(all.length > 50);
  for (const [who, id] of all) {
    assert.ok(inPage(id) || RUNTIME.includes(id), `${who}: #${id} is not in index.html (add it to RUNTIME if a script draws it)`);
  }
});

test('every runtime id listed above is still in a script', () => {
  for (const id of RUNTIME.filter((x) => !inPage(x))) {
    assert.ok(new RegExp(`['"\`#]${id}\\b|id="${id}"|\\.id = '${id}'`).test(scripts), `#${id} is listed as drawn at runtime but no script mentions it`);
  }
});

test('every Settings page a step opens is in the nav', () => {
  const screens = new Set(['main', 'bible', 'slides', 'timer', 'songs', 'media', 'looks', 'screens', 'lights', '']);
  const panes = [];
  for (const [title, , steps] of TASKS) for (const [screen] of steps) if (!screens.has(screen)) panes.push([`guide "${title}"`, screen]);
  for (const [, p] of tourSrc.matchAll(/\bpane: '([\w-]+)'/g)) panes.push(['tour', p]);
  for (const [who, p] of panes) assert.ok(page.includes(`class="settings-nav-item" data-pane="${p}"`) || new RegExp(`data-pane="${p}"`).test(page), `${who}: no Settings page "${p}"`);
});

test('Lab\'s model menu has a place in Settings → Audio', () => {
  const host = /const host = document\.getElementById\('([\w-]+)'\)/.exec(read('lab.js'))[1];
  assert.ok(inPage(host), `lab.js draws its menu at #${host}, which is not in index.html`);   // it vanished with Deepgram's block, 21 Dec 2026
});

test('every app tutor area points at something that exists', () => {
  const made = (name) => new RegExp(`['" .]${name}[ '"]`).test(scripts) || page.includes(name);
  for (const a of AREAS) for (const sel of [].concat(a.sel)) {
    const ids = [...sel.matchAll(/#([\w-]+)/g)].map((m) => m[1]);
    for (const id of ids) assert.ok(inPage(id) || RUNTIME.includes(id), `tutor "${a.id}": #${id} is not in index.html`);
    for (const [, cls] of sel.replace(/\[[^\]]*\]/g, '').matchAll(/\.([\w-]+)/g)) assert.ok(made(cls), `tutor "${a.id}": nothing has the class ${cls}`);
    if (!['main', 'bible', 'slides', 'songs', 'media', 'timer', 'looks', 'screens', 'lights'].includes(a.screen)) assert.ok(page.includes(`data-pane="${a.screen}"`), `tutor "${a.id}": no Settings page "${a.screen}"`);
  }
  for (const [id, screen] of Object.entries(PARTS)) for (const [name, sel] of screen.parts) {
    for (const [, x] of sel.matchAll(/#([\w-]+)/g)) assert.ok(inPage(x) || RUNTIME.includes(x) || scripts.includes(`'${x}'`), `${id} "${name}": no #${x}`);
    for (const [, cls] of sel.replace(/\[[^\]]*\]/g, '').matchAll(/\.([\w-]+)/g)) assert.ok(made(cls), `${id} "${name}": nothing has the class ${cls}`);
  }
  const tabs = read('show_studio.js');
  for (const a of AREAS.filter((x) => x.view)) assert.ok(tabs.includes(`'${a.view}', '`), `tutor "${a.id}": no Screens tab "${a.view}"`);
});
