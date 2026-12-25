'use strict';
// The server token goes only to Kairo's own server: client_common.js is run in a page-like sandbox.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, 'client_common.js'), 'utf8');

function page(href = 'http://127.0.0.1:7777/index.html') {
  const sent = [];
  const window = {
    fetch: (input, init) => { sent.push({ input, init }); return Promise.resolve(); },
    __TAURI__: { core: { invoke: async () => 'tok-123' } },
  };
  window.parent = window;
  const ctx = { window, location: new URL(href), URL, URLSearchParams, Headers, Request, setTimeout: () => 0, console };
  vm.runInNewContext(`${src}\nthis.loadAuthToken = loadAuthToken; this.authedWsUrl = authedWsUrl; this.authedMediaUrl = authedMediaUrl;`, ctx);
  return { ctx, window, sent };
}
const authOf = (req) => new Headers(req.init?.headers || {}).get('Authorization');

test('only this page origin, or its port under the other loopback name, is Kairo\'s server', () => {
  const { window } = page();
  const own = window.kairoIsOwnServer;
  assert.equal(own('/api/settings'), true);
  assert.equal(own('http://127.0.0.1:7777/api/x'), true);
  assert.equal(own('http://localhost:7777/api/x'), true);
  assert.equal(own('ws://127.0.0.1:7777/'), true);
  assert.equal(own('http://127.0.0.1:11434/api/generate'), false);
  assert.equal(own('http://localhost:8080/'), false);
  assert.equal(own('https://fonts.googleapis.com/css2?family=Inter'), false);
  assert.equal(own('//evil.example/x'), false);
  assert.equal(own('https://127.0.0.1.evil.example:7777/'), false);
});

test('the token is taken off a request to another host but kept for Kairo\'s server', async () => {
  const { ctx, window, sent } = page();
  await ctx.loadAuthToken(1, 0);
  const bearer = { headers: { Authorization: 'Bearer tok-123' } };
  await window.fetch('/api/settings', bearer);
  await window.fetch('https://api.example.com/v1', bearer);
  await window.fetch('http://127.0.0.1:9999/x', bearer);
  await window.fetch('https://api.example.com/v1', { headers: { Authorization: 'Token user-key' } });
  assert.equal(authOf(sent[0]), 'Bearer tok-123');
  assert.equal(authOf(sent[1]), null);
  assert.equal(authOf(sent[2]), null);
  assert.equal(authOf(sent[3]), 'Token user-key');   // the operator's own key for that service stays
});

test('a request to Kairo made before the token has loaded waits for it, and carries it', async () => {
  const { ctx, window, sent } = page();
  const early = window.fetch('/api/media/prepare', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
  assert.equal(sent.length, 0);
  await ctx.loadAuthToken(1, 0);
  await early;
  assert.equal(authOf(sent[0]), 'Bearer tok-123');
  assert.equal(new Headers(sent[0].init.headers).get('Content-Type'), 'application/json');
  assert.equal(sent[0].init.method, 'POST');
});

test('a live copy of a screen sends its window\'s token', async () => {
  const { window, sent } = page();
  window.parent = { kairoAuthToken: () => 'lent' };
  await window.fetch('/api/segments');
  assert.equal(authOf(sent[0]), 'Bearer lent');
});

test('a link for OBS has no token and waits for none', async () => {
  const { window, sent } = page('http://127.0.0.1:7777/display.html?output=display-1&view=key');
  await window.fetch('/api/segments');
  assert.equal(authOf(sent[0]), null);
});

test('a live copy of a screen stops waiting once its window has no token to lend', async () => {
  const { ctx, window } = page();
  let asked = 0;
  window.parent = { kairoAuthToken: () => { asked++; return ''; }, kairoAuthSettled: true };
  await ctx.loadAuthToken(5, 200);   // the sandbox's timers never fire: a wait would hang here
  assert.equal(asked, 1);
  assert.equal(window.kairoAuthToken(), '');
});

test('WebSocket and media addresses get the token only for Kairo\'s server', async () => {
  const { ctx } = page();
  await ctx.loadAuthToken(1, 0);
  assert.equal(ctx.authedWsUrl('ws://127.0.0.1:7777/'), 'ws://127.0.0.1:7777/?token=tok-123');
  assert.equal(ctx.authedWsUrl('ws://other.example/'), 'ws://other.example/');
  assert.equal(ctx.authedMediaUrl('/api/media/a.mp4'), '/api/media/a.mp4?token=tok-123');
  assert.equal(ctx.authedMediaUrl('http://localhost:7777/api/media/a.mp4'), 'http://localhost:7777/api/media/a.mp4?token=tok-123');
  assert.equal(ctx.authedMediaUrl('http://127.0.0.1:8000/a.mp4'), 'http://127.0.0.1:8000/a.mp4');
  assert.equal(ctx.authedMediaUrl('https://cdn.example/a.mp4'), 'https://cdn.example/a.mp4');
  assert.equal(ctx.authedMediaUrl('blob:http://127.0.0.1:7777/x'), 'blob:http://127.0.0.1:7777/x');
});

test('a link for OBS sends its view key, never a token, and only to Kairo\'s server', async () => {
  const key = 'a'.repeat(64);
  const { ctx, window, sent } = page(`http://127.0.0.1:7777/display.html?output=display-2&view=${key}`);
  await ctx.loadAuthToken(1, 0);
  const q = `output=display-2&view=${key}`;
  assert.equal(ctx.authedWsUrl('ws://127.0.0.1:7777'), `ws://127.0.0.1:7777?${q}`);
  assert.equal(ctx.authedMediaUrl('/api/media/bin/file/clip.mp4'), `/api/media/bin/file/clip.mp4?${q}`);
  assert.equal(ctx.authedMediaUrl(`/api/overlays?${q}`), `/api/overlays?${q}`, 'not added twice');
  assert.equal(ctx.authedMediaUrl('https://cdn.example/clip.mp4'), 'https://cdn.example/clip.mp4');
  assert.equal(window.kairoAuthToken(), '', 'no token is asked for');
  window.kairoLog('x', {});
  assert.equal(sent.length, 0, 'it writes nothing to Kairo\'s log');
});

// A verse hides the slide under it on a screen with a background of its own too, where its design's background is not painted.
test('a design covers the screen when its background is full screen, solid and on', () => {
  const { ctx } = page();
  vm.runInContext('this.lookCoversScreen = lookCoversScreen;', ctx);
  const bg = (o) => ({ layers: [Object.assign({ id: 'bg', type: 'background', visible: true, fill: 'solid', color: '#000000', opacity: 100 }, o)] });
  assert.equal(ctx.lookCoversScreen(bg({}), {}), true);
  assert.equal(ctx.lookCoversScreen(bg({ opacity: 60 }), {}), false, 'a shade over the slide');
  assert.equal(ctx.lookCoversScreen(bg({ pos: { x: 0, y: 800, w: 1920, h: 280 } }), {}), false, 'a lower third');
  assert.equal(ctx.lookCoversScreen(bg({ fill: 'transparent' }), {}), false);
  assert.equal(ctx.lookCoversScreen(bg({}), { bg: { visible: false } }), false, 'hidden on this one');
  assert.equal(ctx.lookCoversScreen(null), false);
});

// What the editor's canvas shows is what the output sends, and the thumbnails agree: one rule, with the slide's own changes.
test('a design is see-through when its canvas is off, in the design or in the slide\'s own change', () => {
  const { ctx } = page();
  vm.runInContext('this.lookHasNoBackdrop = lookHasNoBackdrop; this.lookCanvasClear = lookCanvasClear;', ctx);
  const canvas = (fill) => ({ id: 'bg', type: 'background', visible: true, fill, color: '#000000', opacity: 100 });
  const shape = { id: 'shape', type: 'background', role: 'backdrop', visible: true, fill: 'solid', color: '#203040', opacity: 100, pos: { x: 0, y: 0, w: 1920, h: 1080 } };
  const words = { id: 'timer', type: 'text', visible: true, binding: 'timer' };
  const plainTimer = { layers: [canvas('solid'), words] };
  assert.equal(ctx.lookHasNoBackdrop(plainTimer, {}), false, 'a black canvas is opaque');
  assert.equal(ctx.lookHasNoBackdrop(plainTimer, { bg: { fill: 'transparent' } }), true, 'the timer turned its canvas off');
  assert.equal(ctx.lookCanvasClear(plainTimer, { bg: { fill: 'transparent' } }), true);
  assert.equal(ctx.lookHasNoBackdrop(plainTimer, { bg: { visible: false } }), true, 'its canvas hidden');
  const shaped = { layers: [canvas('none'), shape, words] };
  assert.equal(ctx.lookHasNoBackdrop(shaped, {}), false, 'the Background shape gives it its colour');
  assert.equal(ctx.lookHasNoBackdrop(shaped, { bg: { fill: 'transparent' } }), true, 'a clear canvas paints no Background shape');
  assert.equal(ctx.lookHasNoBackdrop({ layers: [canvas('transparent'), shape] }, {}), true, 'the same, set in the design');
  assert.equal(ctx.lookHasNoBackdrop(shaped, { shape: { visible: false } }), true, 'the shape hidden');
  assert.equal(ctx.lookHasNoBackdrop({ layers: [canvas('transparent'), words] }, { bg: { fill: 'solid' } }), false, 'a slide can make it opaque again');
  assert.equal(ctx.lookHasNoBackdrop({ layers: [words] }, {}), false, 'a design with no canvas layer is not judged');
});

test('a picture is kept as JPEG only when that is much smaller and nothing shows through', () => {
  const ctx = { window: { fetch: async () => {} }, location: new URL('http://127.0.0.1:7777/'), URL, Headers, Request, setTimeout: () => 0, console };
  ctx.window.parent = ctx.window;
  vm.runInNewContext(src, ctx);
  const canvas = (alpha, pngLength, jpgLength) => ({
    width: 2, height: 1,
    getContext: () => ({ getImageData: () => ({ data: [0, 0, 0, 255, 0, 0, 0, alpha] }) }),
    toDataURL: (type) => `${type}:${'x'.repeat(type === 'image/png' ? pngLength : jpgLength)}`,
  });
  const kept = (c, type) => ctx.encodePicture(c, type).split(':')[0];
  assert.equal(kept(canvas(255, 4000, 400), 'image/png'), 'image/jpeg', 'a photo');
  assert.equal(kept(canvas(0, 4000, 400), 'image/png'), 'image/png', 'a see-through logo');
  assert.equal(kept(canvas(255, 500, 400), 'image/png'), 'image/png', 'flat artwork');
  assert.equal(kept(canvas(255, 500, 400), 'image/jpeg'), 'image/jpeg');
});

