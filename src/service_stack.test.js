'use strict';
// The slides of an open section: which cards a redraw makes again, and which it leaves (service_stack.js drawSlides).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// The parts of an element drawSlides and keyed_list.js use.
function element(className = '') {
  const el = {
    className, children: [], parent: null, dataset: {},
    get firstElementChild() { return el.children[0] || null; },
    classList: { toggle(name, on) { const names = new Set(el.className.split(' ').filter(Boolean)); on ? names.add(name) : names.delete(name); el.className = [...names].join(' '); } },
    remove() { el.parent?.children.splice(el.parent.children.indexOf(el), 1); el.parent = null; },
    insertBefore(child, before) { child.remove(); el.children.splice(before ? el.children.indexOf(before) : el.children.length, 0, child); child.parent = el; },
    replaceChildren(...kids) { [...el.children].forEach(c => c.remove()); kids.forEach(k => el.insertBefore(k, null)); },
    replaceWith(other) { const p = el.parent; p.insertBefore(other, el); el.remove(); },
    querySelector(selector) {
      const names = selector.split(',').map(s => s.trim().split('.').pop());
      return el.children.find(c => names.some(n => c.className.split(' ').includes(n))) || null;
    },
    set innerHTML(html) { el.replaceChildren(...(html ? [element(/class="([^"]*)"/.exec(html)[1])] : [])); },
  };
  return el;
}

function stack() {
  const app = {
    window: {}, console, setTimeout, module: undefined,
    document: { addEventListener() {}, createElement: () => element() },
    selectedSlideIndices: new Set(), slideSearchQuery: '', view: 'grid', fontsArrived: 0, drawn: [],
  };
  const context = vm.createContext(app);
  const load = (f) => vm.runInContext(fs.readFileSync(path.join(__dirname, f), 'utf8'), context, { filename: f });
  load('keyed_list.js');
  app.KairoKeyedList = app.window.KairoKeyedList;
  app.window.KairoServiceLogic = require('./service_logic.js');
  load('service_stack.js');
  Object.assign(app, {
    slidesFor: (item) => item.blocks.map((b, blockIndex) => ({ blockIndex, text: b.text, image: b.image })),
    shortOf: (item, i) => item.blocks[i].short || null,
    slideView: () => app.view,
    slidePicture: (item, s) => ({ look: item.look, verseText: s.text }),
    isSlideSelected: (i) => app.selectedSlideIndices.has(i),
    fitScreens: () => app.screens || [],
    wireMediaBinDropTarget() {},
    slideCard(item, s, i) {
      app.drawn.push(i);
      const card = element('svc-slide'), preview = element('svc-slide-preview');
      if (app.view !== 'text' && !s.image) preview.__pendingPaint = { item, s, i };
      card.insertBefore(preview, null);
      return card;
    },
  });
  const body = element('svc-card-body');
  const item = { id: 'd', type: 'slides', look: 'plain', blocks: ['one', 'two', 'three', 'four'].map(text => ({ text })) };
  const cards = () => body.children[0].children;
  return { app, item, body, cards, preview: (i) => cards()[i].children[0], draw() { app.drawn = []; app.drawSlides(body, item); return app.drawn; } };
}

test('a redraw with nothing changed makes no card', () => {
  const s = stack();
  assert.deepEqual(s.draw(), [0, 1, 2, 3]);
  assert.deepEqual(s.draw(), []);
});

test('words edited on one slide make that card alone', () => {
  const s = stack();
  s.draw();
  const [first, second] = s.cards();
  s.item.blocks[1].text = 'new';
  assert.deepEqual(s.draw(), [1]);
  assert.equal(s.cards()[0], first);
  assert.notEqual(s.cards()[1], second);
});

test('a slide added in front keeps the painted pictures of those after it, which now stand for their new places', () => {
  const s = stack();
  s.draw();
  const pictures = [0, 1, 2, 3].map(s.preview);
  s.item.blocks.splice(0, 0, { text: 'zero' });
  assert.deepEqual(s.draw(), [0, 1, 2, 3, 4]);
  assert.deepEqual([1, 2, 3, 4].map(i => pictures.indexOf(s.preview(i))), [0, 1, 2, 3]);
  assert.equal(pictures.includes(s.preview(0)), false);
  assert.deepEqual([0, 1, 2, 3, 4].map(i => s.preview(i).__pendingPaint.i), [0, 1, 2, 3, 4]);
});

test('two slides with the same words each have a picture', () => {
  const s = stack();
  s.draw();
  s.item.blocks.splice(0, 1, { text: 'two' }, { text: 'two' });
  s.draw();
  assert.equal(new Set(s.cards().map((_, i) => s.preview(i))).size, 5);
});

test('the look, the fit, the time, a late font and the screens it is checked against each make the cards again', () => {
  const s = stack();
  s.draw();
  for (const change of [() => { s.item.look = 'dark'; }, () => { s.item.fit = 'fill'; }, () => { s.item.advanceSec = 5; }, () => { s.app.screens = [{ name: 'Wall' }]; }, () => { s.app.fontsArrived++; }]) {
    change();
    assert.equal(s.draw().length, 4);
    assert.equal(s.draw().length, 0);
  }
});

test('a short version given to one slide makes that card alone', () => {
  const s = stack();
  s.draw();
  s.item.blocks[2].short = 'A few words';
  assert.deepEqual(s.draw(), [2]);
});

test('selection and search mark the cards as they stand', () => {
  const s = stack();
  s.draw();
  s.app.selectedSlideIndices.add(2);
  s.app.slideSearchQuery = 'four';
  assert.deepEqual(s.draw(), []);
  assert.deepEqual(s.cards().map(c => c.className), ['svc-slide', 'svc-slide', 'svc-slide selected', 'svc-slide search-match']);
  s.app.selectedSlideIndices.clear();
  s.app.slideSearchQuery = '';
  s.draw();
  assert.ok(s.cards().every(c => c.className === 'svc-slide'));
});

test('the last slide gone shows the note, and slides again after it', () => {
  const s = stack();
  s.draw();
  const blocks = s.item.blocks.splice(0);
  s.draw();
  assert.equal(s.body.children[0].className, 'svc-empty-sm');
  s.item.blocks.push(...blocks);
  assert.equal(s.draw().length, 4);
  assert.equal(s.body.children.length, 1);
});

test('a section is drawn again when its place, name, switch or openness changes, and not otherwise', () => {
  const { app } = stack();
  Object.assign(app, { expanded: new Set(), activeItemId: null });
  const item = { id: 'a', type: 'song', title: 'Amazing Grace', blocks: [] };
  const key = (idx = 0) => app.sectionKey(item, idx);
  let last = key();
  item.blocks.push({ lines: ['x'] });
  assert.equal(key(), last);
  for (const change of [() => { item.title = 'Grace'; }, () => { item.auto = true; }, () => app.expanded.add('a'), () => { app.activeItemId = 'a'; }]) {
    change();
    assert.notEqual(key(), last);
    last = key();
  }
  assert.notEqual(key(1), last);
});
