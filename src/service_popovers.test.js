'use strict';
// Tests for src/service_popovers.js: what may move or close an open menu.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Node {
  constructor(inside = []) { this.inside = inside; this.isConnected = true; this.style = {}; this.offsetWidth = 200; this.offsetHeight = 150; this.offsetLeft = this.offsetTop = 0;
    const names = new Set(); this.classList = { add: (c) => names.add(c), remove: (c) => names.delete(c), contains: (c) => names.has(c), toggle: (c, on) => (on ? names.add(c) : names.delete(c)) }; }
  contains(n) { return n === this || this.inside.some((x) => x.contains(n)); }
  closest() { return null; }
  addEventListener() {}
  setAttribute() {}
  remove() { this.isConnected = false; }
  getBoundingClientRect() { return { left: 300, top: 300, right: 300, bottom: 300, width: 0, height: 0 }; }
}

// An open menu with its side list out.
function open() {
  const pop = new Node(), anchor = new Node(), side = new Node(), row = new Node(), on = {};
  const page = new Node([anchor]);
  pop.inside = [side];
  const document = { body: null, activeElement: null, getElementById: () => pop, addEventListener: (t, f) => { on[t] = f; }, removeEventListener() {} };
  const app = vm.createContext({ Node, document, getComputedStyle: () => ({}), console, clearTimeout, setTimeout: () => 0, requestAnimationFrame() {}, window: { innerWidth: 1440, innerHeight: 900 } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'service_popovers.js'), 'utf8'), app, { filename: 'service_popovers.js' });
  app.openPopover(anchor, () => {});
  pop._fly = { row, panel: side, sizes: { disconnect() {} } };
  return { pop, anchor, page, side, scroll: (target) => on.scroll({ target }) };
}

// While Kairo listens the transcript scrolls with every phrase, and the options of a right-click menu went away with it.
test('a side list stays open while something else scrolls', () => {
  const m = open();
  m.scroll(new Node());
  assert.ok(m.side.isConnected && m.pop._fly);
  assert.ok(!m.pop.classList.contains('hidden'));
});

test('a menu whose button was redrawn stays open too', () => {
  const m = open();
  m.anchor.isConnected = false;
  m.scroll(new Node());
  assert.ok(m.side.isConnected && !m.pop.classList.contains('hidden'));
});

test('scrolling the list its button is in moves the menu, without the side list', () => {
  const m = open();
  m.scroll(m.page);
  assert.ok(!m.side.isConnected);
  assert.equal(m.pop.style.left, '300px');
});
