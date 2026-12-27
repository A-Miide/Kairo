// Tests for src/theme_order.js: where a theme or a folder of themes goes when it is dragged.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { move } = require('./theme_order.js');

const look = (id, groupId) => ({ id, ...(groupId ? { groupId, groupName: groupId.toUpperCase() } : {}) });
const LOOKS = [look('b1', 'bible'), look('b2', 'bible'), look('m1', 'grp-monitor'), look('mine'), look('b3', 'bible'), look('w1', 'warm'), look('own')];
const builtIn = (l) => /^[bm]\d/.test(l.id);
const go = (what, onto, where) => move(LOOKS, what, onto, where, builtIn);
const ids = (r) => r && r.looks.map(l => l.id).join(' ');

test('a theme of its own goes before or after another, or a folder', () => {
  assert.equal(ids(go({ theme: 'own' }, { theme: 'mine' }, 'before')), 'b1 b2 b3 m1 own mine w1');
  assert.equal(ids(go({ theme: 'own' }, { folder: 'bible' }, 'before')), 'own b1 b2 b3 m1 mine w1');
  assert.equal(go({ theme: 'own' }, { folder: 'bible' }, 'before').folder, null);
});

test('a theme goes into a folder, and out of it', () => {
  const into = go({ theme: 'own' }, { folder: 'warm' }, 'into');
  assert.deepEqual([ids(into), into.folder, into.name], ['b1 b2 b3 m1 mine own w1', 'warm', 'WARM']);
  assert.equal(go({ theme: 'own' }, { theme: 'b1' }, 'after').folder, 'bible');
  const out = go({ theme: 'w1' }, { theme: 'mine' }, 'after');
  assert.deepEqual([ids(out), out.folder], ['b1 b2 b3 m1 mine w1 own', null]);
});

test('a folder moves whole', () => {
  assert.equal(ids(go({ folder: 'bible' }, { theme: 'own' }, 'after')), 'm1 mine w1 own b1 b2 b3');
  assert.equal(go({ folder: 'bible' }, { theme: 'b1' }, 'after'), null);
  assert.equal(go({ folder: 'bible' }, { folder: 'warm' }, 'into'), null);
});

test('built-ins stay in their folder, and Monitor themes and others stay apart', () => {
  assert.equal(ids(go({ theme: 'b3' }, { theme: 'b1' }, 'before')), 'b3 b1 b2 m1 mine w1 own');
  assert.equal(go({ theme: 'b1' }, { theme: 'mine' }, 'after'), null);
  assert.equal(go({ theme: 'own' }, { theme: 'm1' }, 'after'), null);
  assert.equal(go({ theme: 'own' }, { folder: 'grp-monitor' }, 'into'), null);
  assert.equal(LOOKS.map(l => l.id).join(' '), 'b1 b2 m1 mine b3 w1 own');
});
