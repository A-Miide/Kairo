// The icons drawn by ui_kit.js: `node --test src/*.test.js`
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const window = {};
const document = { readyState: 'loading', addEventListener() {}, createElement: () => ({}), head: { appendChild() {} } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'ui_kit.js'), 'utf8'), { window, document, navigator: { platform: '' } });
const { icon } = window.KairoUI;

test('an icon is one whole svg at the size asked for', () => {
  for (const name of ['close', 'grip', 'more', 'trash']) {
    assert.match(icon(name, 11), /^<svg width="11" height="11" viewBox="0 0 (16 16|24 24)"[^>]*>(<(path|line|circle|polyline) [^<>]*\/>)+<\/svg>$/, name);
  }
});

test('an icon takes the colour of the text around it', () => {
  for (const name of ['close', 'grip', 'more', 'trash']) assert.match(icon(name, 14), /stroke="currentColor"/, name);
});

// Which undo a box gets: its own while words are being typed in it, the editor's once they are kept.
function kit() {
  const heard = {}, calls = [];
  const doc = {
    readyState: 'loading', createElement: () => ({}), head: { appendChild() {} }, querySelector: () => null, activeElement: null,
    addEventListener: (type, fn) => (heard[type] = heard[type] || []).push(fn),
    execCommand(name) { calls.push(name); if (this.takes) { this.takes(); } return true; },
  };
  const win = { KairoShortcuts: require('./shortcuts_logic.js') };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'ui_kit.js'), 'utf8'), { window: win, document: doc, navigator: { platform: '' } });
  const fire = (type, e) => heard[type].forEach((fn) => fn({ preventDefault() {}, stopPropagation() {}, ...e }));
  return { ui: win.KairoUI, doc, fire, calls };
}
const box = (more) => ({ tagName: 'INPUT', type: 'text', value: '', dataset: {}, ...more });

test('a box being typed in undoes its own words, then hands the undo on', () => {
  const { ui, doc, fire, calls } = kit(), t = box({ value: 'Verse two' });
  assert.equal(ui.undoTyping(t, false), false, 'nothing typed in it');
  fire('input', { target: t });
  doc.takes = () => { t.value = 'Verse'; };
  assert.equal(ui.undoTyping(t, false), true);
  assert.equal(t.value, 'Verse');
  doc.takes = null;   // the box has nothing more to take back
  assert.equal(ui.undoTyping(t, false), false);
  assert.equal(ui.typingIn(t), false, 'and the editor may take it');
  assert.deepEqual(calls, ['undo', 'undo']);
});

test('a value that was kept, or that is kept with every letter, is the editor’s to undo', () => {
  const { ui, fire, calls } = kit(), name = box(), size = box({ type: 'number', value: '90', dataset: { live: '' } });
  fire('input', { target: name });
  fire('change', { target: name });   // Enter
  fire('input', { target: size });
  assert.deepEqual([ui.undoTyping(name, false), ui.undoTyping(size, false), ui.undoTyping(size, true)], [false, false, false]);
  assert.deepEqual(calls, []);
});

test('a box of many words, and a slider, are as they were', () => {
  const { ui, calls } = kit();
  assert.equal(ui.undoTyping({ tagName: 'TEXTAREA', value: 'a', dataset: {} }, true), true);
  assert.equal(ui.undoTyping(box({ type: 'range' }), false), false);
  assert.equal(ui.undoTyping(null, false), false);
  assert.deepEqual(calls, ['redo']);
});

test('⌘Z in Screens and Lights waits for the words being typed, not for a box that is only open', () => {
  const { ui, doc, fire } = kit(), t = box(), done = [];
  ui.undoKeys(() => true, { undo: () => done.push('undo'), redo: () => done.push('redo') });
  doc.activeElement = t;
  fire('input', { target: t });
  fire('keydown', { key: 'z', metaKey: true });
  fire('change', { target: t });
  fire('keydown', { key: 'z', metaKey: true });
  fire('keydown', { key: 'z', metaKey: true, shiftKey: true });
  assert.deepEqual(done, ['undo', 'redo']);
});

// A panel drawn again between the press and the release: the click goes to the same button in its place.
function pressKit() {
  const heard = {}, later = [], clicked = [];
  let under = null;
  const button = (words, more = {}) => {
    const b = { tagName: 'BUTTON', id: '', title: '', textContent: words, isConnected: true, disabled: false, getAttribute: () => null, closest: () => b, matches: () => false, dispatchEvent: (e) => clicked.push([b, e.detail]), ...more };
    return b;
  };
  const doc = { readyState: 'loading', createElement: () => ({}), head: { appendChild() {} }, querySelector: () => null,
    addEventListener: (type, fn) => (heard[type] = heard[type] || []).push(fn), elementFromPoint: () => under };
  class MouseEvent { constructor(type, init) { Object.assign(this, { type }, init); } }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'ui_kit.js'), 'utf8'), { window: {}, document: doc, navigator: { platform: '' }, MouseEvent, setTimeout: (fn) => later.push(fn), Math });
  const mouse = (type, target, x = 5) => (heard[type] || []).forEach((fn) => fn({ button: 0, target, clientX: x, clientY: 5 }));
  return { button, clicked, mouse, press: (b) => mouse('mousedown', b), release: (now, x) => { under = now; mouse('mouseup', now, x); later.splice(0).forEach((fn) => fn()); } };
}

test('a button drawn again under the press still gets its click', () => {
  const k = pressKit(), was = k.button('Red'), now = k.button('Red');
  k.press(was); was.isConnected = false; k.release(now);
  assert.deepEqual(k.clicked, [[now, 1]]);
});

test('a click is not given twice, nor to another button, a disabled one, or after a drag', () => {
  let k = pressKit(), was = k.button('Red');
  k.press(was); k.release(was);   // still there: the browser clicks it
  assert.equal(k.clicked.length, 0);
  for (const [now, x] of [[k.button('Blue'), 5], [k.button('Red', { disabled: true }), 5], [k.button('Red'), 90]]) {
    was = k.button('Red');
    k.press(was); was.isConnected = false; k.release(now, x);
  }
  assert.equal(k.clicked.length, 0);
});

test('a field drawn again under the press is the one typed into', () => {
  const k = pressKit(), focused = [];
  const field = () => { const f = k.button('', { tagName: 'INPUT', type: 'number', matches: () => true, focus: () => focused.push(f) }); return f; };
  const was = field(), now = field();
  k.press(was); was.isConnected = false; k.release(now);
  assert.deepEqual(focused, [now]);
  assert.deepEqual(k.clicked, [[now, 1]]);
});
