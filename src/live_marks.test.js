// The mark on the slide that is on screen, in the slides list and in Quick edit: `node --test src/*.test.js`
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'service_stack.js'), 'utf8');
const body = /function moveLiveMarks\(\) \{[\s\S]*?\n\}/.exec(source)[0];

function quickEdit(open, was) {
  const rows = [0, 1, 2].map((i) => ({ dataset: { slide: String(i) }, live: i === was, classList: { toggle(_, on) { rows[i].live = on; } } }));
  const page = {
    stackDragging: false, slidePointerDrag: null, stackRedrawWaiting: false, activeItemId: open, liveSlideKey: null, CSS: { escape: (x) => x }, markCardLive() {},
    document: { querySelectorAll: (q) => (q.includes('svc-flow-row') ? rows : []), querySelector: () => null },
  };
  vm.createContext(page);
  vm.runInContext(body, page);
  return { marked: (key) => { page.liveSlideKey = key; vm.runInContext('moveLiveMarks()', page); return rows.filter((r) => r.live).map((r) => r.dataset.slide).join(); }, page };
}

test('a cleared slide is no longer marked in Quick edit', () => assert.equal(quickEdit('deck', 1).marked(null), ''));
test('the mark moves to the slide sent', () => assert.equal(quickEdit('deck', 0).marked('deck:2'), '2'));
test('another deck going up takes the mark off this one', () => assert.equal(quickEdit('deck', 1).marked('other:1'), ''));
test('the mark moves while a slide is being dragged', () => {
  const q = quickEdit('deck', 1);
  q.page.stackDragging = true;
  assert.equal(q.marked(null), '');
});
