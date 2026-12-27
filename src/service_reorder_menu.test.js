'use strict';
// What the playlist's lists share: dragging a row to a new place (service_sidebar.js) and the end of a slide's menu (service_popovers.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load(file, app) {
  const context = vm.createContext(app);
  vm.runInContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), context, { filename: file });
  return app;
}

// A list of three rows, 40 px tall, one under the other.
function rows() {
  const made = ['a', 'b', 'c'].map((id, at) => {
    const names = new Set(), on = {};
    return {
      id, names,
      classList: { add: (...n) => n.forEach(x => names.add(x)), remove: (...n) => n.forEach(x => names.delete(x)), contains: n => names.has(n), toggle: (n, yes) => (yes ? names.add(n) : names.delete(n)) },
      addEventListener: (type, fn) => { on[type] = fn; },
      getBoundingClientRect: () => ({ top: at * 40, height: 40 }),
      fire(type, more = {}) {
        const e = { target: { closest: () => null }, dataTransfer: { setData() {} }, stopped: false, preventDefault() { e.stopped = true; }, ...more };
        on[type](e);
        return e;
      },
    };
  });
  const moves = [];
  const app = load('service_sidebar.js', { window: {}, console, document: { addEventListener() {}, getElementById: () => null, querySelectorAll: () => made } });
  app.moveItem = (from, to, after) => moves.push([from, to, after]);
  made.forEach(row => app.wireItemReorder(row, '.svc-item', { id: row.id }));
  return { made, moves };
}

test('a row dropped on the lower half of another goes after it, on the upper half before it', () => {
  const { made: [a, b, c], moves } = rows();
  a.fire('dragstart');
  c.fire('dragover', { clientY: 110 });
  assert.ok(c.names.has('svc-drop-after'));
  c.fire('drop');
  a.fire('dragend');
  c.fire('dragstart');
  b.fire('dragover', { clientY: 45 });
  b.fire('drop');
  assert.deepEqual(moves, [['a', 'c', true], ['c', 'b', false]]);
});

test('a row is no place to drop itself, and nothing is without a drag', () => {
  const { made: [a, b] } = rows();
  assert.equal(b.fire('dragover', { clientY: 45 }).stopped, false);
  a.fire('dragstart');
  assert.equal(a.fire('dragover', { clientY: 5 }).stopped, false);
  assert.equal(b.fire('dragover', { clientY: 45 }).stopped, true);
});

test('a press in a field of the row starts no drag', () => {
  const { made: [a, b] } = rows();
  assert.equal(a.fire('dragstart', { target: { closest: () => ({}) } }).stopped, true);
  assert.equal(b.fire('dragover', { clientY: 45 }).stopped, false);
});

test('the end of a drag leaves no row marked or draggable', () => {
  const { made } = rows();
  const [a, b] = made;
  a.draggable = true;
  a.fire('dragstart');
  b.fire('dragover', { clientY: 45 });
  a.fire('dragend');
  made.forEach(row => { assert.equal(row.names.size, 0); assert.equal(row.draggable, false); });
});

function menu({ clipboard = null, undo = false, selected = [], canDuplicate = true, type = 'slides', canDelete } = {}) {
  const app = load('service_popovers.js', { window: {}, console, document: { addEventListener() {}, getElementById: () => null } });
  Object.assign(app, {
    slideClipboard: clipboard, selectedSlideIndices: new Set(selected), canDuplicateSlide: () => canDuplicate, anySlidesDuplicable: () => canDuplicate,
    canUndoSlideDelete: () => undo, slideUndoName: () => 'Undo delete', undoSlideDelete() {},
  });
  const sections = app.slideEditSections({ id: 'd', type }, {}, 1, canDelete === undefined ? undefined : { canDelete });
  return Array.from(sections, s => Array.from(s, mi => mi.label + (mi.disabled ? ' (off)' : '')));
}

test('a slide’s menu ends with what applies to it', () => {
  assert.deepEqual(menu(), [['Duplicate', 'Copy'], ['Delete this slide']]);
  assert.deepEqual(menu({ clipboard: [{}], undo: true, selected: [0, 1, 2] }), [['Duplicate', 'Copy 3 slides', 'Paste'], ['Undo delete'], ['Delete this slide']]);
  assert.deepEqual(menu({ type: 'song', clipboard: [{}] }), [['Duplicate verse', 'Copy'], ['Delete this slide']]);
  assert.deepEqual(menu({ canDuplicate: false, canDelete: false }), [['Delete this slide (off)']]);
});
