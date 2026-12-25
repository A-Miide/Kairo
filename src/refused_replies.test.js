'use strict';
// A refusal from Kairo's server is never read as data: the media lists (service_media_bin.js) and the clock (service_segment_cards.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const page = { SERVER: '', window: {}, console, document: { addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] } };

// `answers`: path → [status, body]. Every request made is kept in `asked`.
function load(file, answers) {
  const asked = [];
  const app = vm.createContext({
    ...page, asked, debugLog() {},
    kairoReply: async (res) => { if (!res.ok) throw new Error('refused'); return res.json(); },
    fetchWithTimeout: async (url, opts = {}) => {
      asked.push(`${opts.method || 'GET'} ${url}`);
      const [status, body] = answers[`${opts.method || 'GET'} ${url}`];
      return { ok: status < 400, status, json: async () => body };
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), app, { filename: file });
  return app;
}
const REFUSED = [500, { error: 'internal' }];

test('a folder list that is refused is said to be missing, not empty', async () => {
  const app = load('service_media_bin.js', { 'GET /api/media/bin': [200, { items: [{ url: 'a' }] }], 'GET /api/media/folders': REFUSED });
  const items = await app.fetchAllMediaItemsForBin();
  assert.deepEqual(Array.from(items, i => i.url), ['a']);
  assert.ok(items.missed.has('folders'));
});

test('a folder whose files are refused is missing, and the others still show', async () => {
  const app = load('service_media_bin.js', {
    'GET /api/media/bin': [200, { items: [] }], 'GET /api/media/folders': [200, { folders: [{ id: 'f1', name: 'One' }, { id: 'f2', name: 'Two' }] }],
    'GET /api/media/folders/f1/items': REFUSED, 'GET /api/media/folders/f2/items': [200, { items: [{ url: 'b' }] }],
  });
  const items = await app.fetchAllMediaItemsForBin();
  assert.deepEqual(Array.from(items, i => i.url), ['b']);
  assert.deepEqual(Array.from(items.missed), ['f1']);
});

// A cloud folder whose app stops for a moment took its pictures out of the Media Bin until the bin was opened again.
test('a folder that can’t be opened is missing, not empty, and nothing waits for the slowest one', async () => {
  const app = load('service_media_bin.js', {
    'GET /api/media/bin': [200, { items: [{ url: 'a' }] }], 'GET /api/media/folders': [200, { folders: [{ id: 'f1', name: 'Drive' }, { id: 'f2', name: 'Two' }] }],
    'GET /api/media/folders/f1/items': [200, { ok: false, unreachable: true, error: 'gone' }], 'GET /api/media/folders/f2/items': [200, { items: [{ url: 'b' }] }],
  });
  const parts = [];
  const items = await app.fetchAllMediaItemsForBin((list) => parts.push(list.map((i) => i.url).join('')));
  assert.deepEqual(Array.from(items, i => i.url), ['a', 'b']);
  assert.deepEqual(Array.from(items.missed), ['f1']);
  assert.equal(parts[0], 'a');
});

test('a refused list of triggers makes no second clock', async () => {
  const app = load('service_segment_cards.js', { 'GET /api/triggers': REFUSED });
  await assert.rejects(app.ensureClockTrigger());
  assert.deepEqual(app.asked, ['GET /api/triggers']);
});

test('the clock is made once when the church has none', async () => {
  const app = load('service_segment_cards.js', { 'GET /api/triggers': [200, { triggers: [] }], 'POST /api/triggers': [200, { trigger: { id: 'c1' } }] });
  assert.equal(await app.ensureClockTrigger(), 'c1');
  assert.equal(await app.ensureClockTrigger(), 'c1');
  assert.deepEqual(app.asked, ['GET /api/triggers', 'POST /api/triggers']);
});
