#!/usr/bin/env node
// Presses every button, menu row, dialog and field in Kairo's window, with a real mouse and keyboard, and reports what
// went wrong.
//
//   node scripts/ui-walk.mjs --server src-tauri/target/release/kairo-server [--ui src] [--bibles databases/bibles]
//                            [--tab songs,media,live] [--minutes 6] [--shots <folder>] [--out <file>]
//
// Each tab gets a Kairo server of its own on an empty data folder with scripts/ui-walk.json in it, and --minutes to be
// walked: Delete is pressed too, and what one tab leaves behind can't hide another's faults. Chrome runs without a window,
// muted, on a profile of its own. Nothing leaves the computer: every address but Kairo's own is refused, and so are
// downloads, reports and the machine's own file windows (BLOCKED below).
// Reported, each with the presses that led to it:
//   error     an uncaught error or a rejected promise
//   refused   the server answered a press with 4xx or 5xx
//   dead      a press that changed nothing, sent nothing and moved nothing
//   trap      a dialog or menu that Escape doesn't close
//   blank     the middle of the window is empty, or an error line has taken it over
//   markup    typed words were read as HTML
//   nameless  a control a screen reader can't name
//   lost      a control was drawn again between the press and the release, so the click went nowhere
//   covered   a control in plain sight with something over its middle, so a press lands on that instead
//   wrong     (--tab live) an output doesn't hold what was sent last
// Exit code 0 = nothing but `dead` was found: some controls only act inside the app itself, so those are for a person to read.

import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve as absolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return acc;
}, []));
if (!args.server) {
  console.error('Usage: node scripts/ui-walk.mjs --server <kairo-server> [--ui src] [--bibles <folder>] [--tab <names>] [--minutes 6] [--shots <folder>] [--out <file>]');
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = JSON.parse(readFileSync(join(here, 'ui-walk.json'), 'utf8'));
let base = '', until = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CHROME = process.env.CHROME || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');

const TABS = { bible: ['#bible-btn'], slides: ['#slides-btn'], timer: ['#timer-btn'], songs: ['#songs-btn'], media: ['#media-btn'], themes: ['#looks-btn'], screens: ['#room-btn', '#show-btn'], lights: ['#room-btn', '#lights-btn'], settings: ['#settings-btn'], director: ['#video-director-btn'] };
// Pressed to get somewhere, by goTo; pressed at random they would only lead the walk out of the tab it is in.
const WAYS_OUT = '#bible-btn, #slides-btn, #timer-btn, #songs-btn, #media-btn, #looks-btn, #room-btn, #show-btn, #lights-btn, #settings-btn, #video-director-btn';
// Kairo's own addresses that reach outside it: downloads, reports, the system's windows, the microphone.
const BLOCKED = /\/api\/(report\/send|[a-z-]+\/install|bible-packs\/(install|catalog)|backgrounds\/(download-all|[^/]+\/download)|export\/reveal|inbox\/reveal|record|link\/(scan|join)|lighting\/(usb\/use|discover)|video-control\/discover|start-listening|capture|audio-preview|api-bible|translate-model|lab)/;

// Rightly do nothing here: listening is blocked above, a deck stops at its ends, an empty alert has nothing to show, and a playlist's name takes a double-click.
const RESTS = /#(listen-btn|verse-prev-btn|range-next-btn)\b|\.(monitor-message-btn|svc-playlist-switcher)\b/;

// Files the window asks for and does without: the translations of songs are a separate download.
const OPTIONAL = /\/(favicon\.ico|song-translations\.manifest\.json)$/;

// ── In the page ─────────────────────────────────────────────────────────────
// Everything here runs in Kairo's window (Runtime.evaluate), so it can use nothing from above.
const PAGE = (WAYS_OUT) => {
  if (window.top !== window) return;
  const W = (window.__walk = { changes: 0, errors: [], idle: false, busy: new WeakSet() });
  window.addEventListener('error', (e) => W.errors.push(`${e.message} (${String(e.filename || '').split('/').pop()}:${e.lineno})`));
  window.addEventListener('unhandledrejection', (e) => W.errors.push(`rejected: ${(e.reason && (e.reason.stack || e.reason.message)) || e.reason}`.slice(0, 300)));
  for (const name of ['alert', 'confirm', 'prompt']) window[name] = (m) => { W.errors.push(`native ${name}(): ${m}`); return null; };
  // Written again with what was there already is no change (a press anywhere shuts every list, open or not).
  const real = (m) => m.type === 'childList' || m.oldValue !== (m.type === 'attributes' ? m.target.getAttribute(m.attributeName) : m.target.data);
  document.addEventListener('DOMContentLoaded', () => new MutationObserver((list) => {
    // What changes by itself (a clock, a meter, a status line) is learned while nothing is pressed, and is no answer to a press.
    for (const m of list) if (W.idle) W.busy.add(m.target); else if (!W.busy.has(m.target) && real(m)) W.changes++;
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true, characterDataOldValue: true }));
  for (const type of ['scroll', 'input', 'change', 'focusin']) document.addEventListener(type, () => { W.changes += type === 'focusin' ? 0 : 1; }, true);

  const CONTROLS = 'button, [role=button], [role=tab], [role=menuitem], [role=option], [role=switch], a[href], input, select, textarea, summary, [contenteditable=true], [contenteditable=plaintext-only]';
  const LAYERS = '.modal, [role=dialog], [role=menu], [role=listbox], .app-menu, #svc-popover, .svc-popover, .svc-submenu, .kp-list, [popover]';
  const seen = (el) => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return el.checkVisibility() && r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && s.pointerEvents !== 'none';
  };
  const name = (el) => (el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.getAttribute('title') || el.placeholder || el.value || el.textContent || el.querySelector?.('[aria-label],[title],img[alt]')?.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 48);
  // The same control on every row of a list is one control: numbers and the row's own words are left out.
  const kind = (el) => {
    const id = el.id && !/\d{3,}|[a-z]+-[a-z0-9]{7,}/.test(el.id) ? `#${el.id}` : '';
    const cls = [...el.classList].filter((c) => !/active|open|selected|hidden|on$|live|focus/.test(c)).slice(0, 3).join('.');
    const data = Object.entries(el.dataset).filter(([, v]) => v.length < 24 && !/\d{2,}/.test(v)).slice(0, 3).map(([k, v]) => `${k}=${v}`).join(',');
    const inside = el.closest('[id]:not([id=""])');
    const words = id || cls ? '' : name(el).replace(/\d+/g, '#');
    return `${el.tagName.toLowerCase()}${id}${cls ? `.${cls}` : ''}${data ? `[${data}]` : ''}${words ? `"${words}"` : ''}${el.type ? `:${el.type}` : ''} in ${inside && inside !== el ? inside.id.replace(/[-_]?[a-z0-9]*\d[a-z0-9-]*$/, '') : ''}`;
  };
  // What the mouse went down on must still be there when it comes up.
  document.addEventListener('mousedown', (e) => { W.held = e.target.closest?.(CONTROLS); W.heldKind = W.held && kind(W.held); }, true);
  document.addEventListener('mouseup', () => { if (W.held && !W.held.isConnected) W.lost = W.heldKind; W.held = null; }, true);
  document.addEventListener('click', (e) => { if (e.target.closest?.(CONTROLS)) W.lost = ''; }, true);   // the new one got it
  W.layers = () => [...document.querySelectorAll(LAYERS)].filter((el) => seen(el) && el.offsetParent !== undefined && !el.classList.contains('hidden'));
  W.layerKey = () => W.layers().map((el) => el.id || el.className).join('|').slice(0, 200);
  // What can be pressed now: on screen or scrollable to, on top, and not turned off.
  W.controls = (done) => {
    const skip = new Set(done), out = [];   // covered or pressed already
    const layers = W.layers(), top = layers[layers.length - 1];
    for (const el of document.querySelectorAll(CONTROLS)) {
      if (!seen(el) || el.disabled || el.matches(WAYS_OUT) || el.getAttribute('aria-disabled') === 'true') continue;
      const k = kind(el);
      if (skip.has(k)) continue;
      const inTop = !!top && top.contains(el);
      if (top && !inTop && top.closest('.modal, [role=dialog]')) continue;
      skip.add(k);
      const last = /delete|remove|clear|reset|discard|erase|close|cancel|✕|skip|sign out|done/i.test(`${name(el)} ${el.id} ${el.className}`);
      out.push({ k, name: name(el), last, inTop, tag: el.tagName, type: el.type || '', el });
    }
    // Things with a menu of their own on a right-click.
    if (!top) {
      for (const el of document.querySelectorAll('[class*=card], [class*=item], [class*=slide], [class*=row], [class*=tile], [class*=thumb], [class*=layer]')) {
        if (!seen(el) || el.closest('.tb-studio-btn')) continue;
        const k = `right-click ${kind(el)}`;
        if (skip.has(k)) continue;
        skip.add(k);
        out.push({ k, name: name(el), last: true, inTop: false, tag: 'RIGHT', type: '', el });
      }
    }
    out.sort((a, b) => (b.inTop - a.inTop) || (a.last - b.last));
    W.list = out;
    return out.map(({ el, ...rest }) => rest);
  };
  W.aim = (i) => {
    const el = W.list[i]?.el;
    if (!el?.isConnected) return null;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit) return { off: true };
    const ok = el === hit || el.contains(hit) || hit.contains(el) || (el.labels && [...el.labels].some((l) => l.contains(hit)));
    W.changes = 0;
    return { x, y, covered: ok ? '' : `${hit.tagName.toLowerCase()}.${String(hit.className?.baseVal ?? hit.className).slice(0, 60)}#${hit.id}` };
  };
  W.look = () => {
    const centre = document.querySelector('.center-stage'), line = [...document.querySelectorAll('.inline-error')].find(seen);
    let blank = '';
    if (centre && seen(centre)) {
      const words = centre.innerText.trim().length, things = [...centre.querySelectorAll('button, input, img, video, canvas, svg')].filter(seen).length;
      if (!words && !things) blank = 'the main panel has nothing in it';
    }
    if (document.querySelector('.svc-slide-textbody > *')) blank = 'a slide in the Text view has a picture drawn over its words';
    if (line && line.getBoundingClientRect().height > 90) blank = `an error line is ${Math.round(line.getBoundingClientRect().height)} px tall`;
    const gone = W.lost;
    W.lost = '';
    return { lost: gone, changes: W.changes, errors: W.errors.splice(0), blank, layer: W.layerKey(), markup: !!document.querySelector('walk-tag'), says: line ? line.textContent.slice(0, 140) : '', focus: document.activeElement?.tagName };
  };
  W.under = () => {
    if (W.layers().length) return [];
    return [...document.querySelectorAll(CONTROLS)].filter((el) => {
      if (!seen(el) || el.disabled || el.type === 'file') return false;
      const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      for (let up = el.parentElement; up; up = up.parentElement) {   // scrolled out of its list, or cut off by a box: not in sight
        const b = up.getBoundingClientRect();
        if (getComputedStyle(up).overflow !== 'visible' && (x < b.left || x > b.right || y < b.top || y > b.bottom)) return false;
      }
      const hit = document.elementFromPoint(x, y);
      return hit && !el.contains(hit) && !hit.contains(el) && !(el.labels && [...el.labels].some((l) => l.contains(hit))) && (el.over = hit.id || hit.className);
    }).map((el) => `${kind(el)} under ${el.over}`);
  };
  W.nameless = () => [...document.querySelectorAll(CONTROLS)].filter((el) => seen(el) && !name(el) && !el.closest('[aria-hidden=true]') && el.type !== 'file').map(kind);
};

// ── Chrome ──────────────────────────────────────────────────────────────────
const profile = mkdtempSync(join(tmpdir(), 'kairo-walk-'));
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--mute-audio', '--no-first-run', '--no-default-browser-check',
  '--disable-extensions', '--use-mock-keychain', '--password-store=basic', '--disable-background-networking', '--disable-sync', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--window-size=1500,950', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((resolve, reject) => {
  let text = '';
  chrome.stderr.on('data', (d) => { text += d; const m = /ws:\/\/\S+/.exec(text); if (m) resolve(m[0]); });
  chrome.on('exit', () => reject(new Error(`Chrome didn't start: ${text.slice(-300)}`)));
});
const ws = new WebSocket(wsUrl);
await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
let nextId = 0;
const waiting = new Map(), listeners = [];
ws.onmessage = ({ data }) => {
  const m = JSON.parse(data);
  if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w.no(new Error(m.error.message)); else w.ok(m.result); } else listeners.forEach((fn) => fn(m));
};
const send = (method, params = {}, sessionId) => new Promise((ok, no) => {
  const id = ++nextId;
  const timer = setTimeout(() => { waiting.delete(id); no(new Error(`${method}: no answer in 20 s`)); }, 20000);
  waiting.set(id, { ok: (r) => { clearTimeout(timer); ok(r); }, no: (e) => { clearTimeout(timer); no(e); } });
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const page = (method, params) => send(method, params, sessionId);
const run = async (expression) => {
  const r = await page('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};

const found = [], known = new Set(), history = [];
let sent = 0, blocked = 0, shots = 0;
if (args.shots) mkdirSync(args.shots, { recursive: true });
async function report(what, detail, where) {
  const key = `${what}|${String(detail).replace(/\d+/g, '#')}|${what === 'dead' || what === 'trap' || what === 'refused' ? where : ''}`;
  if (known.has(key)) return;
  known.add(key);
  const one = { what, detail, where, after: history.slice(-6) };
  if (args.shots && what !== 'nameless' && what !== 'dead') {
    one.shot = `${++shots}-${what}.jpg`;
    const { data } = await page('Page.captureScreenshot', { format: 'jpeg', quality: 60 }).catch(() => ({}));
    if (data) writeFileSync(join(args.shots, one.shot), Buffer.from(data, 'base64'));
  }
  found.push(one);
  console.log(`${what.padEnd(9)} ${detail}${where ? `\n          on: ${where}` : ''}${what === 'error' || what === 'blank' ? `\n          after: ${one.after.join('  >  ')}` : ''}`);
}
let pressing = '';
listeners.push((m) => {
  if (m.method === 'Target.targetCreated' && m.params.targetInfo.type === 'page' && m.params.targetInfo.targetId !== targetId) { send('Target.closeTarget', { targetId: m.params.targetInfo.targetId }).catch(() => {}); sent++; }
  if (m.sessionId !== sessionId) return;
  if (m.method === 'Fetch.requestPaused') {
    const { url } = m.params.request, own = url.startsWith(base) || /^(data|blob|about):/.test(url);
    if (own && !BLOCKED.test(url)) page('Fetch.continueRequest', { requestId: m.params.requestId }).catch(() => {});
    else { blocked++; sent++; page('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'BlockedByClient' }).catch(() => {}); }
  }
  if (m.method === 'Network.requestWillBeSent' && m.params.request.method !== 'GET' && !/debug-log|state-reports/.test(m.params.request.url)) sent++;
  if (m.method === 'Network.responseReceived' && m.params.response.status >= 400 && m.params.response.url.startsWith(base) && !OPTIONAL.test(m.params.response.url)) report('refused', `${m.params.response.status} ${m.params.response.url.slice(base.length)}`, pressing);
  if (m.method === 'Page.fileChooserOpened') sent++;
});
await send('Target.setDiscoverTargets', { discover: true });
await page('Page.enable');
await page('Runtime.enable');
await page('Network.enable');
await page('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
await page('Page.setInterceptFileChooserDialog', { enabled: true });
await page('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
await page('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
await page('Page.addScriptToEvaluateOnNewDocument', { source: `(${PAGE})(${JSON.stringify(WAYS_OUT)})` });

// ── Mouse and keyboard ──────────────────────────────────────────────────────
async function click(x, y, button = 'left') {
  await page('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await page('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: 1 });
  await sleep(70);   // as long as a person's
  await page('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: 1 });
}
async function key(k, code) {
  await page('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: code, ...(k === 'Enter' ? { text: '\r' } : {}) });
  await page('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: code });
}
const TYPED = 'Ọlọ́run "é" & <walk-tag>1</walk-tag>';

// ── A Kairo of its own ──────────────────────────────────────────────────────
let server = null, data = '';
async function freshKairo() {
  await stopKairo();
  data = mkdtempSync(join(tmpdir(), 'kairo-walk-data-'));
  writeFileSync(join(data, 'playlists.json'), JSON.stringify(FIXTURE.playlists));
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ onboardingCompleted: true }));
  const port = await new Promise((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => ok(p)); }); });
  base = `http://127.0.0.1:${port}`;
  server = spawn(absolute(String(args.server)), [], { cwd: data, stdio: 'ignore', env: { ...process.env, HOME: data, KAIRO_SERVER_PORT: String(port), KAIRO_APP_DATA_DIR: data,
    KAIRO_UI_DIR: absolute(String(args.ui || join(here, '../src'))), KAIRO_DB_DIR: absolute(String(args.bibles || join(here, '../databases/bibles'))) } });
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/health`).then((r) => r.ok).catch(() => false)) break;
    if (i > 120) throw new Error('kairo-server didn’t answer');
    await sleep(250);
  }
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => { if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`); });
  for (const song of FIXTURE.songs) await post('/api/songs', song);
  for (const segment of FIXTURE.segments) await post('/api/segments', segment);
  for (const [name, colour] of [['blue', '#1a3a8a'], ['green', '#0e5a3a']]) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="${colour}"/></svg>`;
    const png = await run(`(async () => { const i = new Image(); i.src = 'data:image/svg+xml,' + encodeURIComponent(${JSON.stringify(svg)}); await i.decode(); const c = document.createElement('canvas'); c.width = 640; c.height = 360; c.getContext('2d').drawImage(i, 0, 0); return c.toDataURL('image/png').split(',')[1]; })()`);
    await post('/api/media/bin/upload', { filename: `${name}.png`, dataBase64: png });
  }
}
async function stopKairo() {
  if (!server) return;
  const gone = new Promise((r) => server.on('exit', r));
  await page('Page.navigate', { url: 'about:blank' }).catch(() => {});
  server.kill();
  await gone;
  server = null;
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

// ── The walk ────────────────────────────────────────────────────────────────
async function load() {
  await page('Page.navigate', { url: base });
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    if (await run(`!!window.__walk && document.readyState === 'complete' && (() => { const b = document.querySelector('#bible-btn'); if (!b) return false; const r = b.getBoundingClientRect(); const h = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!h && (b.contains(h) || !!document.querySelector('#first-run-modal:not(.hidden)')); })()`).catch(() => false)) return;
  }
  throw new Error('Kairo didn’t finish starting');
}
const look = () => run('__walk.look()');
async function settle() {
  await run('__walk.idle = true');
  await sleep(4000);
  await run('__walk.idle = false');
}
async function goTo(tab) {
  for (let i = 0; i < 4 && await run('__walk.layerKey()'); i++) { await key('Escape', 27); await sleep(200); }
  if (await run('__walk.layerKey()')) await load();
  for (const button of TABS[tab]) {
    const at = await run(`(() => { const b = document.querySelector(${JSON.stringify(button)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (!at) return false;
    await click(at.x, at.y);
    await sleep(500);
  }
  return true;
}
// `done`: pressed in this tab. `covered`: something was over it just now; it is tried again after the next press that works.
let done = new Set(), covered = new Set(), presses = 0;
async function check(where) {
  const now = await look();
  for (const e of now.errors) await report('error', e, where);
  if (now.blank) await report('blank', now.blank, where);
  if (now.lost) await report('lost', now.lost, where);
  if (now.markup) await report('markup', 'typed <walk-tag> became an element', where);
  return now;
}
async function leaveLayer(layer) {
  await key('Escape', 27);
  await sleep(250);
  if (await run('__walk.layerKey()') !== layer) return true;
  // The first press may only leave the field being typed in.
  await key('Escape', 27);
  await sleep(250);
  if (await run('__walk.layerKey()') !== layer) return true;
  await report('trap', 'Escape doesn’t close it', layer);
  const shut = await run(`(() => { const l = __walk.layers().pop(); const b = l && [...l.querySelectorAll('button')].find((b) => /close|cancel|✕|done|not now|skip/i.test((b.getAttribute('aria-label') || '') + b.title + b.textContent + b.id + b.className) && b.offsetWidth); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (shut) { await click(shut.x, shut.y); await sleep(300); }
  return await run('__walk.layerKey()') !== layer;
}
// A field is finished with Enter one time, and the next by pressing something else.
let typed = 0;
const keeps = () => ++typed % 2 === 0;
async function walkTab(tab) {
  let lost = 0;
  if (!(await goTo(tab))) return;
  await settle();
  for (const k of await run('__walk.nameless()')) await report('nameless', k, tab);
  // In the small window of a laptop too, where things are pushed together.
  for (const small of [false, true]) {
    if (small) { await page('Emulation.setDeviceMetricsOverride', { width: 1180, height: 720, deviceScaleFactor: 1, mobile: false }); await sleep(500); }
    for (const k of await run('__walk.under()')) await report('covered', k, tab);
  }
  await page('Emulation.setDeviceMetricsOverride', { width: 1500, height: 950, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  while (Date.now() < until) {
    const list = await run(`__walk.controls(${JSON.stringify([...done, ...covered])})`);
    const layer = await run('__walk.layerKey()');
    if (layer && !list.some((c) => c.inTop)) { if (!(await leaveLayer(layer))) { await load(); if (++lost > 6 || !(await goTo(tab))) return; } continue; }
    if (!list.length) return;
    const c = list[0];
    await run('__walk.aim(0)');   // brings it into view; aimed at once the scrolling is over
    await sleep(120);
    const at = await run('__walk.aim(0)');
    if (!at || at.off) { covered.add(c.k); continue; }
    pressing = `${tab}: "${c.name}" ${c.k}`;
    if (at.covered) { covered.add(c.k); continue; }
    history.push(`"${c.name || c.k}"`);
    done.add(c.k);
    covered = new Set();
    presses++;
    const before = sent;
    await click(at.x, at.y, c.tag === 'RIGHT' ? 'right' : 'left');
    if ((c.tag === 'TEXTAREA' || (c.tag === 'INPUT' && /^(text|search|url|tel|email|)$/.test(c.type)) || (c.tag !== 'INPUT' && c.tag !== 'BUTTON' && c.tag !== 'SELECT' && c.k.includes('contenteditable')))) {
      await page('Input.insertText', { text: TYPED });
      await sleep(300);
      if (keeps()) await key('Enter', 13);
    } else if (c.tag === 'INPUT' && c.type === 'number') {
      await page('Input.insertText', { text: '99999999' });
      if (keeps()) await key('Enter', 13);
    } else if (c.tag === 'SELECT') {
      await key('Escape', 27);
      await run(`(() => { const s = __walk.list[0].el; const next = [...s.options].find((o) => !o.selected && !o.disabled); if (!next) return; s.value = next.value; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    }
    await sleep(350);
    const now = await check(pressing).catch(async () => { await load(); await goTo(tab); return null; });
    if (now && !now.changes && !RESTS.test(c.k) && sent === before && c.type !== 'file' && !/^(INPUT|TEXTAREA|SELECT|RIGHT)$/.test(c.tag)) await report('dead', 'nothing happened', pressing);
    if (presses % 25 === 0) for (const k of await run('__walk.nameless()')) await report('nameless', k, tab);
    // A press that leads to another tab: come back once what opened has been walked.
    if (now && !now.layer && !(await run(`__walk.controls(${JSON.stringify([...done])}).length`))) await goTo(tab);
  }
}

// ── What is on the screens (--tab live) ─────────────────────────────────────
// Slides, verses and pictures sent and cleared in quick bursts, in a random order that `--seed` repeats. After each burst an
// output's own page must hold what was asked for last on each layer, and the window must mark that slide live.
const LIVE = async (seed) => {
  let x = (seed * 2654435761) >>> 0 || 1;
  const random = (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  if (!window.__live) {
    const out = document.createElement('iframe');
    out.style.cssText = 'position:fixed;left:0;top:0;width:640px;height:360px;opacity:0;pointer-events:none';
    out.src = '/display.html?monitor=1';
    document.body.append(out);
    await new Promise((r) => { out.onload = r; });
    await wait(1500);
    // A slide whose picture is still inside it, as one just added: its send is far bigger than the next one's.
    const c = document.createElement('canvas'); c.width = 1100; c.height = 800;
    const g = c.getContext('2d'), noise = g.createImageData(1100, 800);
    for (let i = 0; i < noise.data.length; i += 1) noise.data[i] = i % 4 === 3 ? 255 : random(256);
    g.putImageData(noise, 0, 0);
    const deck = { id: 'live-deck', type: 'slides', title: 'Live', blocks: ['alpha', 'bravo', 'charlie', 'delta'].map((t, i) => (i % 2 ? { label: t, text: `Slide ${t}` } : { label: t, text: `Slide ${t}`, layers: [
      { id: 'p', type: 'image', name: 'Picture', visible: true, opacity: 100, fit: 'cover', src: c.toDataURL('image/png'), pos: { x: 0, y: 0, w: 1920, h: 1080 } },
      { id: 't', type: 'text', name: 'Words', visible: true, opacity: 100, binding: 'custom', customText: `Slide ${t}`, font: { family: 'Inter', size: 80 }, color: '#fff', pos: { x: 100, y: 400, w: 1700, h: 200 } }] })) };
    service.items.push(deck);
    window.__live = { out, deck, want: { slide: null, bible: null, media: null }, files: (await (await fetch('/api/media/bin')).json()) };
  }
  const L = window.__live, want = L.want, doc = L.out.contentDocument, did = [], faults = [];
  const files = (L.files.items || L.files.files || L.files).filter((f) => /blue|green/.test(f.name || f.url));
  const verses = [['John 3:16', 'John', 3, 16, 'For God so loved the world'], ['Psalms 23:1', 'Psalms', 23, 1, 'The LORD is my shepherd'], ['Romans 8:28', 'Romans', 8, 28, 'And we know that all things work together']];
  const shows = (id, text) => [...doc.querySelectorAll(`#${id} *`)].some((e) => !e.children.length && e.textContent.replace(/\s+/g, ' ').includes(text)) || doc.getElementById(id).textContent.replace(/\s+/g, ' ').includes(text);
  for (let burst = 0; burst < 4; burst++) {
    for (let n = 1 + random(5); n > 0; n--) {
      const what = random(10);
      if (what < 4) { const i = random(4); want.slide = i; did.push(`slide ${i}`); sendSlide(L.deck, i, { direct: true }); }
      else if (what < 6) { const v = verses[random(3)]; want.bible = v; did.push(v[0]); sendVerseToServer({ reference: v[0], book: v[1], chapter: v[2], verse: v[3], text: v[4] }, null, { direct: true }); }
      else if (what < 8 && files.length) { const f = files[random(files.length)]; want.media = f; did.push(f.name); sendMediaItem({ kind: 'image', ...f }, 'cover', true); }
      else { const layer = ['slide', 'bible', 'media', 'all'][random(4)]; did.push(`clear ${layer}`); clearOutputLayer(layer); for (const k of layer === 'all' ? ['slide', 'bible', 'media'] : [layer]) want[k] = null; }
      await wait([0, 0, 15, 60, 200][random(5)]);
    }
    did.push('|');
    // A big picture takes its time to draw: what counts is what the output comes to rest on.
    for (let tries = 0; tries < 8; tries++) { await wait(tries ? 500 : 1200); faults.length = 0; judge(); if (!faults.length) break; }
    if (faults.length) break;
  }
  function judge() {
    const bad = (why) => faults.push(`${why}; after ${did.slice(-14).join(', ')}`);
    const words = ['alpha', 'bravo', 'charlie', 'delta'];
    words.forEach((w, i) => { const on = shows('slide-layer', `Slide ${w}`); if (on !== (want.slide === i)) bad(`slide ${i} is ${on ? 'on' : 'not on'} the output`); });
    verses.forEach((v) => { const on = shows('bible-layer', v[4]); if (on !== (want.bible?.[0] === v[0])) bad(`${v[0]} is ${on ? 'on' : 'not on'} the output`); });
    const picture = [...doc.querySelectorAll('#media-layer img, #media-layer video')].map((m) => decodeURIComponent(m.currentSrc || m.src)).pop() || '';
    if (want.media ? !picture.includes(want.media.name) : picture) bad(`the picture is ${picture.split('/').pop().split('?')[0] || 'nothing'}, not ${want.media?.name || 'nothing'}`);
    if ((liveSlideKey || '') !== (want.slide == null ? '' : `live-deck:${want.slide}`)) bad(`the window marks ${liveSlideKey || 'nothing'} live, not ${want.slide}`);
  }
  return { faults, files: files.length };
};
async function walkLive() {
  let seed = Number(args.seed || 1);
  for (; Date.now() < until; seed++) {
    pressing = `live, --seed ${seed}`;
    const { faults, files } = await run(`(${LIVE})(${seed})`);
    presses += 4;
    if (!files) throw new Error('no pictures in the Media Bin to send');
    for (const f of faults) await report('wrong', f, pressing);
    await check(pressing);
    if (faults.length) return;
  }
}

let failed = null;
try {
  for (const tab of args.tab ? String(args.tab).split(',') : [...Object.keys(TABS), 'live']) {
    const from = presses;
    await freshKairo();
    await page('Storage.clearDataForOrigin', { origin: base, storageTypes: 'all' });
    until = Date.now() + Number(args.minutes || 6) * 60000;
    history.length = 0;
    covered = new Set();
    done = new Set();
    await load();
    await (tab === 'live' ? walkLive() : walkTab(tab));
    if (args.shots) {
      const { data: end } = await page('Page.captureScreenshot', { format: 'jpeg', quality: 60 }).catch(() => ({}));
      if (end) writeFileSync(join(args.shots, `end-${tab}.jpg`), Buffer.from(end, 'base64'));
    }
    if (covered.size) console.log(`          could not be reached: ${[...covered].slice(0, 8).join('; ')}`);
    console.log(`--- ${tab}: ${presses - from} pressed`);
  }
} catch (e) { failed = e; console.error(`The walk stopped: ${e.message}`); }
if (args.out) writeFileSync(args.out, JSON.stringify({ presses, blocked, found }, null, 1));
const count = found.reduce((c, f) => ({ ...c, [f.what]: (c[f.what] || 0) + 1 }), {});
console.log(`\n${presses} controls pressed. ${Object.entries(count).map(([k, n]) => `${n} ${k}`).join(', ') || 'Nothing found.'}`);
await stopKairo();
chrome.kill();
await new Promise((r) => { if (chrome.exitCode !== null || chrome.signalCode) r(); else chrome.on('exit', r); });
rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(failed || found.some((f) => f.what !== 'dead') ? 1 : 0);
