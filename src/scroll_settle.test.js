'use strict';
// A list left past its own end by a glide is put back on its rows (scroll_settle.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function page() {
  const on = {}, timers = [];
  class HTMLElement {}
  // As WebKit does: while the box scrolls, the old position is held; it lets go once the box is hidden.
  const list = Object.assign(new HTMLElement(), { isConnected: true, parentElement: null, scrollHeight: 3000, clientHeight: 200, style: { overflowY: '' }, offsetHeight: 200, held: 0 });
  Object.defineProperty(list, 'scrollTop', { get: () => list.held, set(v) { if (list.style.overflowY === 'hidden') list.held = Math.max(0, Math.min(v, list.scrollHeight - list.clientHeight)); } });
  const box = { HTMLElement, window: {}, document: { addEventListener: (type, f) => { on[type] = f; }, elementFromPoint: () => list },
    setTimeout: f => timers.push(f), clearTimeout: () => { timers.length = 0; }, requestAnimationFrame: f => f() };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'scroll_settle.js'), 'utf8'), box);
  return { list, on, rest: () => timers.splice(0).forEach(f => f()), settle: box.window.KairoScroll.settle };
}

test('a list that got shorter while it glided shows its last rows, not nothing', () => {
  const p = page();
  p.list.held = 2800; p.on.scroll({ target: p.list });
  p.list.scrollHeight = 700;
  p.rest();
  assert.equal(p.list.held, 500);
  assert.equal(p.list.style.overflowY, '');
});

test('one already at its end, which sends no scroll of its own, is found under the pointer', () => {
  const p = page();
  p.list.held = 2800; p.list.scrollHeight = 700;
  p.on.wheel({ clientX: 5, clientY: 5 });
  p.rest();
  assert.equal(p.list.held, 500);
});

test('a list on its rows is left where it is', () => {
  const p = page();
  p.list.held = 300; p.on.scroll({ target: p.list }); p.rest();
  assert.equal(p.list.held, 300);
});

test('another folder of the Media Bin opens at its first row', () => {
  const p = page();
  p.list.held = 2800; p.list.scrollHeight = 700;
  p.settle(p.list, 0);
  assert.equal(p.list.held, 0);
  assert.match(fs.readFileSync(path.join(__dirname, 'service_media_bin.js'), 'utf8'), /paintMediaBin\(\);\n  window\.KairoScroll\?\.settle\(document\.getElementById\('media-bin-strip'\), 0\)/);
});
