'use strict';
// Every edit in Theme Studio is saved and can be undone the same way: through tsSave (theme_studio_fields.js), which knows
// whether a theme or one slide is open. An edit that only saves for one of them is lost in the other.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILES = fs.readdirSync(__dirname).filter((f) => /^theme_studio.*\.js$/.test(f) && !f.endsWith('.test.js'));
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');

test('no edit is saved for a slide and not for a theme', () => {
  const only = FILES.flatMap((f) => read(f).split('\n').map((line, i) => [`${f}:${i + 1}`, line])
    .filter(([at, line]) => /tsMode === 'item'\)\s*\{?\s*(tsSave|scheduleItemStyleAutosave)\(\)/.test(line) && !/^function tsSave\(/.test(line)).map(([at]) => at));
  assert.deepEqual(only, []);
});

test('a layer’s eye, its name and a pasted layer all go through the save', () => {
  const near = (f, words, lines) => { const s = read(f), at = s.indexOf(words); assert.ok(at > 0, `${words} in ${f}`); return s.slice(at).split('\n').slice(0, lines).join('\n'); };
  assert.match(near('theme_studio_layers.js', 'layer.visible = !layer.visible;', 5), /tsSave\(\)/);
  assert.match(near('theme_studio_props_text.js', 'layer.name = nameInp.value;', 1), /tsSave\(\)/);
  assert.match(near('theme_studio_props_media.js', 'layer.name = nameInp.value;', 1), /tsSave\(\)/);
  assert.match(near('theme_studio_item_mode.js', 'function pasteLayers()', 16), /tsSave\(\)/);
  assert.match(near('theme_studio_item_mode.js', 'function pasteStyle(', 8), /tsSave\(\)/);
});

test('each edit is one step back, and an unrecorded one would be swallowed by the next', () => {
  const s = read('theme_studio_fields.js'), from = s.indexOf('function createHistory('), ctx = vm.createContext({ setTimeout: () => 1, clearTimeout() {} });
  vm.runInContext(s.slice(from, s.indexOf('\n}\n', from) + 3), ctx);
  const look = { shown: true, size: 64 };
  let saved = 0;
  const h = ctx.createHistory({ capture: () => ({ ...look }), restore: (was) => Object.assign(look, was), settle: () => { saved++; } });
  h.reset();
  look.shown = false; h.edited(); h.settle();
  look.size = 90; h.edited(); h.settle();
  assert.equal(saved, 2);
  h.undo();
  assert.deepEqual(look, { shown: false, size: 64 });
  h.undo();
  assert.deepEqual(look, { shown: true, size: 64 });
  h.redo();
  assert.deepEqual(look, { shown: false, size: 64 });
});

test('Escape after typing on the canvas keeps the words, on a text box as on a slide', () => {
  const s = read('theme_studio_canvas.js'), body = s.slice(s.indexOf('function beginInlineTextEdit('));
  const escape = body.indexOf("e.key === 'Escape'");
  assert.match(body.slice(escape, escape + 90), /commit\(\)/);
  assert.doesNotMatch(body, /customText = original/);
  const keys = body.slice(body.indexOf("div.addEventListener('keydown'"), body.indexOf('\n}\n'));
  assert.doesNotMatch(keys, /isVerseSlide/, 'the same keys in every kind of box');
});

test('Save and leaving finish what is being typed before anything goes to the screens', () => {
  assert.match(read('live_edit.js'), /kairoFinishEdits\?\.\(\); LE\.commit\(scope\)/);
  assert.match(read('service_flow_view.js'), /kairoLeaving = [^\n]*kairoFinishEdits/);
  assert.match(read('theme_studio_history.js'), /function tsFinishEdits\(\) \{ tsCommitActiveEdit\(null\); tsSettleEdits\(\); \}/);
});

test('a click on the canvas saves nothing, and words are read as typed, not in the capitals they are drawn in', () => {
  const s = read('theme_studio_canvas.js');
  const end = s.slice(s.indexOf('function tsDragEnd('), s.indexOf('// Live-update'));
  const leaves = end.search(/if \(!armed\)[^\n]*return/);
  assert.ok(leaves > 0 && leaves < end.indexOf('tsSave()'));
  assert.equal((s.match(/div\.innerText/g) || []).length, 1, 'only tsTypedWords reads the box');
});

// The functions themselves, run on their own.
const fnFrom = (f, name) => { const s = read(f), at = s.indexOf(`function ${name}(`); return s.slice(at, s.indexOf('\n}\n', at) + 3); };
const el = () => { const on = {}; return { on, value: '', dataset: {}, addEventListener: (t, fn) => (on[t] ||= []).push(fn), fire: (t) => (on[t] || []).forEach(fn => fn()) }; };

test('a width typed digit by digit keeps the box’s proportions', () => {
  const src = read('theme_studio_props_layout.js');
  const from = src.indexOf('  const posField = '), body = src.slice(from, src.indexOf('\n  };\n', from) + 6);
  const layer = { id: 'a', type: 'text', pos: { x: 0, y: 0, w: 1380, h: 540 } }, fields = {};
  const ctx = vm.createContext({ layerAspectLock: new Map(), up() {}, tsSyncPosInputs() {}, ensurePos: (l) => l.pos, tsBoxNow: (l) => l.pos, layer, cur: layer.pos, isText: true, fields,
    numField: (label, value, o) => { const input = el(), name = el(); return fields[label] = { input, name, set: o.onChange, querySelector: (q) => (q === 'input' ? input : name) }; } });
  vm.runInContext(`${fnFrom('theme_studio_props_layout.js', 'whereItStarted')}\n${body}\nposField('w', 'W', 40, 7680, { aspect: true }); posField('h', 'H', 0, 4320, { aspect: true });`, ctx);
  fields.W.input.fire('focus');
  for (const typed of [40, 90, 900]) fields.W.set(typed);   // 9, 90, 900: the first is held at the smallest width
  fields.W.input.fire('change');
  assert.deepEqual({ ...layer.pos }, { x: 0, y: 0, w: 900, h: 352 });
  // Height emptied (as tall as its words) leaves the width alone.
  fields.H.input.fire('focus');
  fields.H.set(null);
  assert.deepEqual({ ...layer.pos }, { x: 0, y: 0, w: 900, h: 0 });
});

test('undoing a delete, or redoing a copy, picks what came back', () => {
  const look = { layers: [{ id: 'a' }, { id: 'b' }] };
  const ctx = vm.createContext({ activeLook: look, activeLayer: look.layers[0], multiSelectedLayerIds: new Set(), tsCopiedFrom: new Map([['c', 'a']]), renderLayersList() {}, renderPreview() {}, renderProps() {} });
  vm.runInContext(fnFrom('theme_studio_history.js', 'tsKeepPicked'), ctx);
  ctx.tsKeepPicked(() => { look.layers.push({ id: 'c' }); });
  assert.equal(ctx.activeLayer.id, 'c');
  ctx.tsKeepPicked(() => { look.layers.pop(); });
  assert.equal(ctx.activeLayer.id, 'a');   // the copy gone: what it was copied from
});

test('a gradient put on one slide’s words is saved and drawn on every screen', () => {
  const src = read('theme_studio_history.js'), ctx = vm.createContext({ window: { matchMedia() {} }, deepClone: (v) => JSON.parse(JSON.stringify(v)) });
  const common = read('client_common.js');   // it talks to the page as it loads; only its rules about full-screen backgrounds are needed
  vm.runInContext(['color_utils.js', 'layer_geometry.js'].map(read).join('\n') + '\n' + common.slice(common.indexOf('function isFullScreenFill'), common.indexOf('function isFullScreenFill') + 0) + '\n' + read('look_layer.js'), ctx);
  const L = ctx.window.KairoLookLayer;
  vm.runInContext(src.slice(src.indexOf('function diffSubObject('), src.indexOf('function sameGraphic(')), ctx);
  const theme = { id: 'w', type: 'text', binding: 'verse', visible: true, color: '#ffffff', align: 'left', opacity: 100, font: { size: 80 }, pos: { x: 0, y: 0, w: 900, h: 300 } };
  const slide = { ...theme, color: '#ff0000', colorFill: 'gradient', angle: 90, gradientStops: [{ pos: 0, color: '#112233' }, { pos: 100, color: '#445566' }] };
  const ov = JSON.parse(JSON.stringify(ctx.diffLayerOverride(theme, slide)));
  assert.equal(ov.colorFill, 'gradient');
  assert.deepEqual(ov.gradientStops, slide.gradientStops);
  const look = { layout: 'fullscreen', layers: [theme] };
  assert.match(L.describe(theme, { look, style: { w: ov }, verse: 'x', hasVerse: true }).text.color.background, /gradient/);
  // Back to one colour over a theme's gradient.
  const plain = JSON.parse(JSON.stringify(ctx.diffLayerOverride(slide, { ...slide, colorFill: undefined })));
  assert.equal(plain.colorFill, null);
  assert.ok(!L.describe(slide, { look, style: { w: plain }, verse: 'x', hasVerse: true }).text.color.background);
});

test('a box can be dragged around layers from anywhere no layer is, whatever the background', () => {
  const src = read('theme_studio_tools.js'), from = src.lastIndexOf("document.querySelector('.ts-preview-wrap')?.addEventListener('mousedown'");
  const body = src.slice(from, src.indexOf('\n});', from) + 4), stage = {}, begun = [];
  let down; const wrap = { addEventListener: (_, f) => { down = f; } };
  const ctx = vm.createContext({ document: { querySelector: () => wrap }, tsStageEl: () => stage, activeLook: {}, activeLayer: null, multiSelectedLayerIds: new Set(), tsActiveEdit: null, tsTool: 'move', tsBeginMarquee: (e, bg) => begun.push(bg) });
  vm.runInContext(body, ctx);
  down({ target: stage, currentTarget: wrap });
  down({ target: {}, currentTarget: wrap });   // on a layer
  assert.deepEqual(begun, [null]);
});

test('the corners of several picked layers can be taken hold of past the edge of the slide', () => {
  const src = read('theme_studio_stage.js'), added = [];
  const el = () => ({ style: {}, children: [], addEventListener() {}, appendChild(c) { this.children.push(c); } });
  const stage = { ...el(), after: (c) => added.push(c) };
  const ctx = vm.createContext({ document: { createElement: el, querySelectorAll: () => [], getElementById: () => stage }, TS_DESIGN_W: 1920, TS_DESIGN_H: 1080, tsDrag: null, activeLayer: null, activeLook: { layers: [] },
    multiSelectedLayerIds: new Set(['a', 'b']), tsSelectedLayers: () => [{}, {}], tsGroupBounds: () => ({ x: 1000, y: 200, w: 980, h: 400 }) });
  vm.runInContext(src.slice(src.indexOf('function tsBleedSide('), src.indexOf('\n}\n', src.indexOf('function tsPaintBleed(')) + 3), ctx);
  ctx.tsPaintBleed();
  assert.equal(stage.children.length, 0, 'not in the slide, which cuts off what passes its edge');
  assert.equal(added[0].children[0].children.filter(h => /ts-handle/.test(h.className)).length, 4);
});
