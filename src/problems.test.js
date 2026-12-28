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

// Just enough of a DOM for problems.js to build its list and colour the status dot.
function el() {
  return {
    hidden: false, style: {}, className: '', textContent: '', innerHTML: '', classList: { add() {} },
    setAttribute() {}, addEventListener() {}, appendChild() {}, after() {}, contains: () => false,
    getBoundingClientRect: () => ({ left: 0, bottom: 0 }), offsetWidth: 0,
  };
}
function page(nodes = {}) {
  const logged = [], waits = [], ticks = [], heard = {}, clock = { now: 1e12 };
  const document = {
    head: el(), body: el(), createElement: el, querySelector: (s) => nodes[s] || null,
    addEventListener() {},
  };
  const window = { fetch: async () => new Response('{}'), addEventListener: (type, fn) => { heard[type] = fn; }, setInterval: (fn) => ticks.push(fn) };
  window.parent = window;
  const ctx = {
    Date: class extends Date { static now() { return clock.now; } },
    window, document, location: new URL('http://127.0.0.1:7777/index.html'), URL, Headers, Request, Response,
    // Short waits are over at once; a long one (a load's time limit) is kept for the test to end.
    setTimeout: (fn, ms) => { if (ms >= 10000) waits.push(fn); else fn(); return waits.length; }, clearTimeout: () => waits.pop(),
    AbortController, DOMException, console, innerWidth: 1280,
  };
  vm.runInNewContext(common, ctx);
  window.kairoLog = (event, data) => logged.push({ event, data });
  vm.runInNewContext(problems, ctx);
  return { window, logged, waits, ticks, heard, clock };
}
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problemsLogged = (logged) => logged.filter((l) => l.event === 'problem').map((l) => l.data.text);

test('the words for a refusal: the message, a sentence left in error, never a bare code', () => {
  const { window } = page();
  const say = window.kairoErrorText;
  assert.equal(say({ error: 'write_failed', message: 'The file couldn’t be written.' }), 'The file couldn’t be written.');
  assert.equal(say({ ok: false, error: 'Offline model missing' }), 'Offline model missing');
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

test('a keyed problem is on the dot whatever its words; one without a key is only logged', async () => {
  const { window, logged } = page();
  const f = window.kairoWatchFetch(async () => json(500, { error: 'write_failed', message: 'The disk is full.' }));
  await f('/api/overlays/x', { method: 'POST' });
  assert.deepEqual([...window.kairoProblemList().map((p) => p.key)], ['Change an overlay']);
  window.kairoProblem('Main: the video didn\'t show on screen.', 'media-main');
  window.kairoProblem('Some passing note.', 'something-else');
  window.kairoProblem('A toast with no key.');
  assert.deepEqual([...window.kairoProblemList().map((p) => p.key)].sort(), ['Change an overlay', 'media-main', 'something-else']);
  assert.equal(problemsLogged(logged).length, 4);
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

test('a load the server never answers is given up on and reported, not waited for', async () => {
  const { window, logged, waits } = page();
  const f = window.kairoWatchFetch((url, init) => new Promise((_, no) => init.signal.addEventListener('abort', () => no(init.signal.reason))));
  const load = f('/api/songs');
  assert.equal(waits.length, 1);
  waits[0]();
  await assert.rejects(load, { name: 'TimeoutError' });
  assert.deepEqual(problemsLogged(logged), ['The song library couldn\'t be read: Kairo\'s server didn\'t answer.']);
  assert.equal(waits.length, 0, 'the limit is cleared');
});

test('a window that stood still reads the answer it has, instead of giving up on the server', async () => {
  const { window, logged, waits, clock } = page();
  let answer;
  const f = window.kairoWatchFetch((url, init) => new Promise((ok, no) => { answer = ok; init.signal.addEventListener('abort', () => no(init.signal.reason)); }));
  const load = f('/api/segments');
  clock.now += 52000;   // 22 s past the limit: the timer itself came late
  waits.shift()();
  answer(json(200, { segments: [] }));
  assert.equal((await load).status, 200);
  assert.deepEqual(problemsLogged(logged), []);
});

test('a window that stood still is in the log, with what was last pressed; a normal tick is not', () => {
  const { logged, clock, ticks, heard } = page();
  heard.pointerdown({ target: { closest: () => ({ id: 'media-bin-btn' }) } });
  clock.now += 1100; ticks[0]();
  assert.equal(logged.length, 0);
  clock.now += 53000; ticks[0]();
  assert.equal(logged[0].event, 'window-stalled');
  assert.equal(logged[0].data.ms, 52000);
  assert.deepEqual({ ...logged[0].data.pressed }, { on: 'media-bin-btn', msBefore: 2100 });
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

test('the Live Status dot turns red for a problem, white for a suggestion, and back when it clears', () => {
  const marked = () => {
    const on = new Set();
    return { ...el(), removeAttribute() {}, classList: { add: (c) => on.add(c), toggle: (c, v) => (v ? on.add(c) : on.delete(c)), contains: (c) => on.has(c) }, on };
  };
  const pill = marked(), dot = marked();
  const { window } = page({ '.ls-bcast-pill': pill, '.ls-bcast-dot': dot });
  window.kairoSuggest('Try the offline engine', [{ label: 'OK', run() {} }], 'tip');
  assert.deepEqual([...dot.on], ['has-note']);
  window.kairoProblem('The microphone didn’t start. Check the input in Settings → Audio.', 'mic');
  assert.deepEqual([...dot.on], ['has-problem']);
  window.kairoProblemCleared('mic');
  window.kairoProblemCleared('tip');
  assert.deepEqual([...dot.on], []);
});

test('a problem can carry a fix button; it stays until the thing works, and notes never colour the dot', () => {
  const marked = () => {
    const on = new Set();
    return { ...el(), removeAttribute() {}, classList: { add: (c) => on.add(c), toggle: (c, v) => (v ? on.add(c) : on.delete(c)), contains: (c) => on.has(c) }, on };
  };
  const pill = marked(), dot = marked();
  const { window } = page({ '.ls-bcast-pill': pill, '.ls-bcast-dot': dot });
  window.kairoNote('2 new files in the shared folder.', 'received', [{ label: 'Open Received', run() {} }]);
  assert.deepEqual([...dot.on], [], 'a note is listed, not coloured');
  assert.equal(window.kairoProblemList().length, 1);
  window.kairoProblem('Nothing is coming from USB Audio.', 'input-silent', [{ label: 'Audio settings', run() {} }]);
  assert.deepEqual([...dot.on], ['has-problem'], 'a problem with a button is still a problem');
  window.kairoProblemCleared('input-silent');
  window.kairoProblemCleared('received');
  assert.deepEqual([...dot.on], []);
});

test('changes from a linked PC or the assistant are notes; only the newest few are kept', () => {
  const { window } = page();
  for (let i = 0; i < 8; i++) window.kairoNotice({ text: `Assistant: change ${i}`, source: 'assistant', at: 1000 + i });
  const kept = window.kairoProblemList();
  assert.equal(kept.length, 5);
  assert.equal(kept.some((p) => p.text === 'Assistant: change 7'), true);
  assert.equal(kept.some((p) => p.text === 'Assistant: change 0'), false);
});

test('a dead input and lights that stop answering are on the dot by their key', () => {
  const { window } = page();
  window.kairoProblem('Almost no sound from USB Audio. Check the sound desk feed.', 'input-faint');
  window.kairoProblem('Windows has USB Audio muted.', 'input-muted');
  window.kairoProblem('The input couldn’t be opened (busy).', 'input-lost');
  window.kairoProblem('The lights’ USB adapter isn’t answering. Check it is plugged in.', 'lighting-output');
  assert.equal(window.kairoProblemList().map(p => p.key).sort().join(' '), 'input-faint input-lost input-muted lighting-output');
  window.kairoProblemCleared('lighting-output');
  assert.equal(window.kairoProblemList().some(p => p.key === 'lighting-output'), false, 'gone once the levels arrive again');
});
