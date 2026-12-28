'use strict';
// A question on screen has one answer: a second question asked over it leaves the first unanswered ("No"), so one press of
// Delete never answers both.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');

function page() {
  const els = new Map();
  const el = (id) => {
    if (!els.has(id)) {
      const e = new EventTarget(), classes = new Set(['hidden']);
      Object.assign(e, { id, style: {}, textContent: '', classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) }, querySelector: (s) => el(id + s) });
      els.set(id, e);
    }
    return els.get(id);
  };
  const source = fs.readFileSync(`${__dirname}/theme_studio_import_export.js`, 'utf8');
  const ctx = vm.createContext({ document: { getElementById: el } });
  vm.runInContext(source.slice(source.indexOf('function confirmDialog') - 200, source.indexOf('const importLookFile')).replace(/^[\s\S]*?(?=\n(?:let|function) )/, ''), ctx);
  return { ctx, el, click: (id) => el(id).dispatchEvent(new Event('click')) };
}
const answered = async (p) => Promise.race([p, new Promise((r) => setTimeout(r, 5, 'waiting'))]);

test('one press answers one question', async () => {
  const { ctx, el, click } = page();
  const first = ctx.confirmDialog('Delete the song?'), second = ctx.confirmDialog('Delete the playlist?');
  assert.equal(el('gc-message').textContent, 'Delete the playlist?');
  assert.ok(!el('generic-confirm-modal').classList.contains('hidden'));
  click('gc-confirm');
  assert.deepEqual([await answered(first), await answered(second)], [false, true]);
  assert.ok(el('generic-confirm-modal').classList.contains('hidden'));
});

test('a question answered leaves nothing behind for the next', async () => {
  const { ctx, click } = page();
  for (const [press, want] of [['gc-cancel', false], ['gc-confirm', true], ['generic-confirm-modal.modal-overlay', false], ['gc-confirm', true]]) {
    const asked = ctx.confirmDialog('Sure?');
    click(press);
    assert.equal(await answered(asked), want, press);
  }
});

test('two themes asking about their size are answered one at a time', async () => {
  const { ctx, click } = page();
  const first = ctx.confirmProthemeSizeConversion('One', '1024×768'), second = ctx.confirmProthemeSizeConversion('Two', '1280×720');
  click('pts-convert');
  assert.deepEqual([await answered(first), await answered(second)], [false, true]);
});
