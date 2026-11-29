'use strict';
// problems.js and client_common.js's error helpers, run in a page-like sandbox: which words a
// refusal shows, which problems light the dot, and loads that are retried before they're reported.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const common = fs.readFileSync(path.join(__dirname, 'client_common.js'), 'utf8');
const problems = fs.readFileSync(path.join(__dirname, 'problems.js'), 'utf8');

// Just enough of a DOM for problems.js to build its dot and list.
function el() {
  return {
    hidden: false, style: {}, className: '', textContent: '', innerHTML: '', classList: { add() {} },
    setAttribute() {}, addEventListener() {}, appendChild() {}, after() {}, contains: () => false,
    getBoundingClientRect: () => ({ left: 0, bottom: 0 }), offsetWidth: 0,
  };
}
function page() {
  const logged = [];
  const document = {
    head: el(), body: el(), createElement: el, querySelector: () => null,
    addEventListener() {},
  };
  const window = { fetch: async () => new Response('{}'), addEventListener() {} };
  window.parent = window;
  const ctx = {
    window, document, location: new URL('http://127.0.0.1:7777/index.html'), URL, Headers, Request, Response,
    setTimeout: (fn) => { fn(); return 0; }, console, innerWidth: 1280,
  };
  vm.runInNewContext(common, ctx);
  window.kairoLog = (event, data) => logged.push({ event, data });
  vm.runInNewContext(problems, ctx);
  return { window, logged };
}
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problemsLogged = (logged) => logged.filter((l) => l.event === 'problem').map((l) => l.data.text);

test('the words for a refusal: the message, a sentence left in error, never a bare code', () => {
  const { window } = page();
  const say = window.kairoErrorText;
  assert.equal(say({ error: 'write_failed', message: 'The file couldn’t be written.' }), 'The file couldn’t be written.');
  assert.equal(say({ ok: false, error: 'No Deepgram API key' }), 'No Deepgram API key');
  assert.equal(say({ error: 'write_failed' }), '');
  assert.equal(say({ error: 'write_failed' }, 'Could not start'), 'Could not start');
  assert.equal(say(null, 'fallback'), 'fallback');
  assert.equal(say({ message: '  ' }, 'fallback'), 'fallback');
});

test('kairoLogFailure logs the failure under its event', () => {
  const sent = [];
  const ctx = { window: { fetch: async () => {} }, location: new URL('http://127.0.0.1:7777/'), URL, Headers, Request, setTimeout: () => 0, console };
  ctx.window.parent = ctx.window;
  vm.runInNewContext(common, ctx);
  ctx.kairoLog = (e, d) => sent.push([e, d]);   // the page's own kairoLog, captured
  ctx.window.kairoLogFailure('learned-load', { id: 'x' })(new Error('offline'));
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [['learned-load', { id: 'x', msg: 'offline' }]]);
});

test('a refused send shows the server message and lights the dot; it clears when a send works', async () => {
  const { window, logged } = page();
  let answer = json(422, { error: 'not_ready', message: 'The Bible isn’t ready yet.' });
  const f = window.kairoWatchFetch(async () => answer);
  await f('/api/service/send', { method: 'POST' });
  assert.deepEqual(problemsLogged(logged), ['Send to screen didn\'t work: The Bible isn’t ready yet.']);
  assert.equal(window.kairoProblemList().length, 1);
  answer = json(200, { ok: true });
  await f('/api/service/send', { method: 'POST' });
  assert.equal(window.kairoProblemList().length, 0);
});

test('a refusal with only a code says the status, not the code', async () => {
  const { window, logged } = page();
  const f = window.kairoWatchFetch(async () => json(500, { error: 'internal' }));
  await f('/api/service/send', { method: 'POST' });
  assert.deepEqual(problemsLogged(logged), ['Send to screen didn\'t work (the server answered 500).']);
});

test('only problems that hurt the service light the dot; the rest are only logged', async () => {
  const { window, logged } = page();
  const f = window.kairoWatchFetch(async () => json(500, { error: 'write_failed', message: 'The disk is full.' }));
  await f('/api/overlays/x', { method: 'POST' });
  assert.equal(window.kairoProblemList().length, 0);
  assert.equal(problemsLogged(logged).length, 1);
  window.kairoProblem('Main: the video didn\'t show on screen.', 'media-main');
  window.kairoProblem('Theme changes aren’t being saved: storage is full.', 'themes-save');
  assert.deepEqual([...window.kairoProblemList().map((p) => p.key)].sort(), ['media-main', 'themes-save']);
});

test('a load that fails is tried again quietly, then reported once until it works', async () => {
  const { window, logged } = page();
  let calls = 0, up = false;
  const f = window.kairoWatchFetch(async () => { calls++; if (up) return json(200, { songs: [] }); throw new TypeError('Failed to fetch'); });
  await assert.rejects(f('/api/songs'));
  assert.equal(calls, 3);   // three tries in all
  assert.deepEqual(problemsLogged(logged), ['The song library couldn\'t be read: Kairo\'s server didn\'t answer.']);
  await assert.rejects(f('/api/songs'));   // a poll still failing: not said again
  assert.equal(problemsLogged(logged).length, 1);
  assert.equal(window.kairoProblemList()[0].count, 1);
  up = true;
  await f('/api/songs');
  assert.equal(window.kairoProblemList().length, 0);
  assert.ok(logged.some((l) => l.event === 'load-recovered'));
});

test('a load the server answers 5xx is retried; one that then works says nothing', async () => {
  const { window, logged } = page();
  const answers = [json(503, { error: 'not_ready', message: 'Still starting.' }), json(200, { items: [] })];
  const f = window.kairoWatchFetch(async () => answers.shift());
  const res = await f('/api/media/bin');
  assert.equal(res.status, 200);
  assert.equal(problemsLogged(logged).length, 0);
});

test('a refused load says the server message; a cancel is neither retried nor reported', async () => {
  const { window, logged } = page();
  let f = window.kairoWatchFetch(async () => json(404, { error: 'not_found', message: 'Settings file is missing.' }));
  await f('/api/settings');
  assert.deepEqual(problemsLogged(logged), ['Settings couldn\'t be read: Settings file is missing.']);
  let calls = 0;
  f = window.kairoWatchFetch(async () => { calls++; throw Object.assign(new Error('aborted'), { name: 'AbortError' }); });
  await assert.rejects(f('/api/segments'));
  assert.equal(calls, 1);
  assert.equal(problemsLogged(logged).length, 1);
});

test('status polls and lookups are never reported', async () => {
  const { window, logged } = page();
  const f = window.kairoWatchFetch(async () => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(f('/api/offline/status'));
  await assert.rejects(f('/api/search', { method: 'POST' }));
  assert.equal(problemsLogged(logged).length, 0);
});
