'use strict';
// Built-in themes Kairo no longer offers stay out of the theme lists, but a church's own version of one stays in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, 'theme_studio_looks_data.js'), 'utf8');
const rule = source.slice(source.indexOf('const RETIRED_THEME_IDS'), source.indexOf('window.isRetiredTheme'));
const theme = (id, more = {}) => ({
  id, name: 'Shipped',
  layers: [{ id: 'bg', type: 'background', src: 'backgrounds/a.jpg' }, { id: 'verse', type: 'text', color: '#fff' }],
  ...more,
});
const isRetired = new Function('DEFAULT_LOOKS', `${rule}; return isRetiredTheme;`)([theme('dox-harbour'), theme('full-bg')]);

test('a retired theme as it shipped is retired, whatever background it shipped with', () => {
  assert.equal(isRetired(theme('dox-harbour')), true);
  assert.equal(isRetired(theme('dox-harbour', { layers: [{ id: 'bg', type: 'background', src: 'backgrounds/old.jpg' }, { id: 'verse', type: 'text', color: '#fff' }] })), true);
});

test('one the church renamed, restyled or gave its own picture stays listed', () => {
  assert.equal(isRetired(theme('dox-harbour', { name: 'Our creed' })), false);
  assert.equal(isRetired(theme('dox-harbour', { layers: [{ id: 'verse', type: 'text', color: '#f00' }] })), false);
  assert.equal(isRetired(theme('dox-harbour', { layers: [{ id: 'bg', type: 'background', src: '/api/media/ours.jpg' }, { id: 'verse', type: 'text', color: '#fff' }] })), false);
});

test('other themes are not touched', () => assert.equal(isRetired(theme('full-bg')), false));

test('the retired themes still ship, so decks using them keep their look', () => {
  for (const id of ['dox-harbour', 'dox-ridge', 'dox-chapel', 'dox-clear', 'numbered-olive', 'numbered-tall', 'numbered-cut', 'numbered-card']) assert.ok(source.includes(`{ id: '${id}', name:`), id);
});
