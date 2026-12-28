// Tests for the order of Media Bin sends (service_media_library.js): the newest click is what goes up.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

const src = fs.readFileSync(require.resolve('./service_media_library.js'), 'utf8');
const VIDEO = { name: 'clip.mov', kind: 'video', url: '/api/media/bin/file/clip.mov' };
const PICTURE = { name: 'flyer.png', kind: 'image', url: '/api/media/bin/file/flyer.png' };
const FOLDER_PICTURE = { name: 'slow.png', kind: 'image', url: '/api/media/folders/f1/file/slow.png' };

function load({ staging = false } = {}) {
  const code = src.slice(src.indexOf('// The newest click wins.'), src.indexOf('// ── Upload / drag-drop'));
  const sent = [], log = [], waiting = {};
  const wait = (url) => new Promise((done) => { waiting[url] = done; });
  const sandbox = {
    window: staging ? { KairoVideoDirector: { isShown: () => true, stageMedia: () => true } } : {}, SERVER: '',
    isBinFile: (i) => i.url.startsWith('/api/media/bin/file/'), mediaLabel: (i) => i.name,
    mediaReadable: (url) => wait(url),
    prepareMedia: async (i) => { if (i.kind === 'video') await wait(i.url); return { src: i.url, kind: i.kind }; },
    fetchWithTimeout: async (_, o) => { sent.push(JSON.parse(o.body).src); return { ok: true }; },
    debugLog: (_, d) => log.push(`${d.file} ${d.result}`), pushRecent() {}, setMediaTransportVisible() {},
  };
  vm.createContext(sandbox);
  vm.runInContext(code + '\nthis.api = { sendMediaItem, forgetWaitingMedia };', sandbox);
  return { ...sandbox.api, sent, log, ready: (i, v) => waiting[i.url](v) };
}

test('a video still being made ready does not go up over the picture sent after it', async () => {
  const m = load();
  const first = m.sendMediaItem(VIDEO);
  assert.equal(await m.sendMediaItem(PICTURE), true);
  m.ready(VIDEO);
  assert.equal(await first, false);
  assert.deepEqual(m.sent, [PICTURE.url]);
  assert.deepEqual(m.log, ['flyer.png sent', 'clip.mov overtaken']);
});

test('nor does a picture from a slow folder', async () => {
  const m = load();
  const first = m.sendMediaItem(FOLDER_PICTURE);
  await m.sendMediaItem(PICTURE);
  m.ready(FOLDER_PICTURE, true);
  await first;
  assert.deepEqual(m.sent, [PICTURE.url]);
});

test('clearing the media keeps a file still being made ready off the screen', async () => {
  const m = load();
  const first = m.sendMediaItem(VIDEO);
  m.forgetWaitingMedia();
  m.ready(VIDEO);
  await first;
  assert.deepEqual(m.sent, []);
});

test('staging another file in Preview leaves the one on its way to the screen alone', async () => {
  const m = load({ staging: true });
  const first = m.sendMediaItem(VIDEO, null, true);
  await m.sendMediaItem(PICTURE);
  m.ready(VIDEO);
  await first;
  assert.deepEqual(m.sent, [VIDEO.url]);
});
