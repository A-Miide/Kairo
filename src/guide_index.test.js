// What people type finds the right task, and every fixed control a task points at is in the page.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { TASKS, find, asks } = require('./guide_index.js');

const first = (q) => find(q)[0]?.title;

test('a "how to" question finds its task', () => {
  const asked = {
    'how to add a picture to a slide': 'How to add a picture to a slide',
    'how do I clear the screen': 'How to clear everything off the screen',
    'how to delete a slide': 'How to delete a slide',
    'how to make a new playlist': 'How to make a new playlist',
    'how to make sermon slides from notes': 'How to make sermon slides from notes',
    'how to export a whole playlist': 'How to export a whole playlist',
    'how to change bible version': 'How to change the Bible version',
    'how can I import powerpoint': 'How to import a PowerPoint or ProPresenter file',
    'where do I add a countdown': 'How to add a countdown timer',
    'how to go live on youtube': 'How to go live to YouTube or Facebook',
    'how to choose my mic': 'How to pick the microphone',
    'how to set up the projector': 'How to set up the projector or second screen',
  };
  for (const [q, title] of Object.entries(asked)) assert.equal(first(q), title, q);
  assert.ok(asks('How to add a song') && asks('where is the timer') && !asks('John 3:16'));
  assert.deepEqual(find('how to'), []);
  assert.deepEqual(find('xylophone zebra'), []);
});

test('each id a task points at exists in the page', () => {
  const page = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const scripts = fs.readdirSync(__dirname).filter((f) => f.endsWith('.js') && !f.startsWith('guide_index'))
    .map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8')).join('\n');
  for (const [title, , steps] of TASKS) {
    for (const [, sel] of steps) {
      for (const [, id] of String(Array.isArray(sel) ? sel[0] : sel).matchAll(/#([\w-]+)/g)) {
        assert.ok(page.includes(`id="${id}"`) || new RegExp(`['"#]${id}\\b`).test(scripts), `${title}: #${id}`);
      }
    }
  }
});
