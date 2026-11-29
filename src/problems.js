// KAIRO — one place for things that went wrong (main window).
//
// Owner, 2026-11-24: "I don't want to be seeing error alerts in app." So nothing pops up:
// - every problem goes to the debug log (databases/debug.log);
// - the very few that would hurt a service and can't heal by themselves (a send that never
//   reached the screen, an output that lost its picture, changes that can't be kept) also light
//   a small dot beside "Live Status". No text until it is clicked; clicking shows the short list.
//   Each one goes away by itself when the same thing works again (kairoProblemCleared).
// - every action request (anything but a GET) that the server refuses or never answers is
//   reported by itself, named by what it was doing (Send to screen, Save settings…), so a send
//   that failed can't look like it worked;
// - a load the operator depends on (songs, settings, media, timers) is retried quietly first; if
//   it still fails it is reported once, under one key, and cleared when it loads again;
// - every uncaught error and rejected promise goes to the debug log.
'use strict';
(function () {
  const log = (event, data) => window.kairoLog(event, data);   // client_common.js

  // ── Which problems light the dot ──
  // Everything else is only logged. Keep this list short: the operator should never be interrupted.
  const SHOWN = new RegExp([
    // Changes the operator made that aren't being kept, or kept data that couldn't be read back.
    /aren.t (being )?saved|couldn.t be saved to this computer|couldn.t be read/.source,
    /^Save (settings|the timer|the song) didn.t work/.source,
    // What the congregation sees: a send that never got there, an output that lost its picture.
    /^(Send( media)? to screen|Clear the screen|Start the timer on screen|Update the screens) didn.t work/.source,
    /didn.t show on screen|isn.t showing on screen|lost its picture/.source,
  ].join('|'), 'i');

  // ── The dot and its list ──
  const shown = new Map();   // key → { text, count, at, actions? }
  let dot = null, list = null;
  function build() {
    if (dot) return;
    dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'kp-dot';
    dot.hidden = true;
    dot.setAttribute('aria-haspopup', 'true');
    dot.setAttribute('aria-expanded', 'false');
    list = document.createElement('div');
    list.className = 'kp-list';
    list.setAttribute('role', 'status');
    list.hidden = true;
    // Beside "Live Status" in the left column; anywhere else, a corner of the window.
    const anchor = document.querySelector('.ls-status-row .ls-section-label');
    if (anchor) anchor.after(dot); else { dot.classList.add('kp-float'); document.body.appendChild(dot); }
    document.body.appendChild(list);
    dot.addEventListener('click', (e) => { e.stopPropagation(); open(list.hidden); });
    document.addEventListener('click', (e) => { if (!list.hidden && !list.contains(e.target)) open(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !list.hidden) open(false); });
  }
  function open(on) {
    list.hidden = !on || !shown.size;
    dot.setAttribute('aria-expanded', String(!list.hidden));
    if (list.hidden) return;
    const r = dot.getBoundingClientRect();
    list.style.left = `${Math.max(8, Math.min(r.left, innerWidth - list.offsetWidth - 8))}px`;
    list.style.top = `${r.bottom + 6}px`;
  }
  function draw() {
    if (!document.body) { document.addEventListener('DOMContentLoaded', draw, { once: true }); return; }
    build();
    const n = shown.size;
    dot.hidden = !n;
    dot.title = n === 1 ? '1 thing needs a look' : `${n} things need a look`;
    dot.setAttribute('aria-label', dot.title);
    list.innerHTML = '';
    [...shown.entries()].sort((a, b) => b[1].at - a[1].at).forEach(([key, p]) => {
      const row = document.createElement('div');
      row.className = 'kp-row';
      const t = document.createElement('span');
      t.className = 'kp-text';
      t.textContent = p.count > 1 ? `${p.text} (×${p.count})` : p.text;
      row.appendChild(t);
      (p.actions || []).forEach((a) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'kp-action'; b.textContent = a.label;
        b.addEventListener('click', () => { shown.delete(key); draw(); try { a.run(); } catch (e) { log('js-error', { msg: String(e && e.message).slice(0, 200), src: 'suggestion' }); } });
        row.appendChild(b);
      });
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'kp-close'; x.textContent = '✕';
      x.title = 'Dismiss'; x.setAttribute('aria-label', 'Dismiss');
      x.addEventListener('click', (e) => { e.stopPropagation(); shown.delete(key); draw(); });
      row.appendChild(x);
      list.appendChild(row);
    });
    if (!n) open(false); else if (!list.hidden) open(true);
  }

  function kairoProblem(message, key) {
    const text = String(message || '').trim();
    if (!text) return;
    const k = key || text;
    log('problem', { text: text.slice(0, 300), key: String(k).slice(0, 80) });
    if (!SHOWN.test(text)) return;
    const p = shown.get(k);
    shown.set(k, { text, count: p ? p.count + 1 : 1, at: Date.now() });
    draw();
  }
  // A suggestion, not a problem: a row in the same list with buttons ({label, run}).
  function kairoSuggest(message, actions, key) {
    const text = String(message || '').trim();
    if (!text || !key) return;
    shown.set(key, { text, count: 1, at: Date.now(), actions });
    draw();
    log('suggestion', { text: text.slice(0, 200), key: String(key).slice(0, 60) });
  }
  // The same action worked: its earlier problem is over.
  function kairoProblemCleared(key) { if (shown.delete(key)) draw(); }
  window.kairoProblem = kairoProblem;
  window.kairoProblemCleared = kairoProblemCleared;
  window.kairoSuggest = kairoSuggest;
  // What the dot holds now (for diagnosis).
  window.kairoProblemList = () => [...shown.entries()].map(([key, p]) => ({ key, text: p.text, count: p.count }));
  // Callers of toast(msg, 'error') / showToast(msg, 'error') come here; anything else
  // (success, info) stays silent as before.
  window.showToast = (msg, type) => { if (type === 'error') kairoProblem(msg); };

  // ── Action requests that failed ──
  // What each request was doing, in the operator's words.
  const ACTIONS = [
    [/\/api\/(service\/send(-slide)?|send)(\?|$)/, 'Send to screen'],
    [/\/api\/service\/send-media/, 'Send media to screen'],
    [/\/api\/service\/send-timer/, 'Start the timer on screen'],
    [/\/api\/service\/(clear-layer|clear)/, 'Clear the screen'],
    [/\/api\/output\/back/, 'Go back on screen'],
    [/\/api\/service\/media-control/, 'Control the video on screen'],
    [/\/api\/settings/, 'Save settings'],
    [/\/api\/look\/apply/, 'Update the screens'],
    [/\/api\/(media\/bin|media\/folders\/[^/]+|audio)\/upload/, 'Upload'],
    [/\/api\/overlays/, 'Change an overlay'],
    [/\/api\/monitor-message/, 'Send the message'],
    [/\/api\/segments/, 'Save the timer'],
    [/\/api\/songs/, 'Save the song'],
    [/\/api\/service\/import/, 'Import'],
    [/\/api\/range\//, 'Move through the verses'],
    [/\/api\/media\/prepare/, 'Prepare the video'],
  ];
  // Loads the operator depends on: what they are, in the operator's words, and the key their
  // problem is kept under. Anything not listed (status polls, lookups) is never reported.
  const LOADS = [
    [/\/api\/songs(\?|$)/, 'The song library', 'load-songs'],
    [/\/api\/settings(\?|$)/, 'Settings', 'load-settings'],
    [/\/api\/media\/(bin|folders)(\/[^/?]+\/items)?(\?|$)/, 'The media list', 'load-media'],
    [/\/api\/segments(\?|$)/, 'The timers', 'load-timers'],
    [/\/api\/timer-styles(\?|$)/, 'The timer looks', 'load-timer-styles'],
    [/\/api\/overlays(\?|$)/, 'The overlays', 'load-overlays'],
  ];
  // Requests that report their own failures in their own place, or are allowed to fail.
  const QUIET = /\/api\/(debug-log|start-listening|stream\/check|obs\/test|search|lookup|translate)/;
  const isGet = (method) => !method || method.toUpperCase() === 'GET';
  function actionOf(url, method) {
    if (isGet(method) || QUIET.test(url)) return null;
    const hit = ACTIONS.find(([re]) => re.test(url));
    return hit ? hit[1] : null;
  }
  function loadOf(url, method) {
    if (!isGet(method) || QUIET.test(url)) return null;
    const hit = LOADS.find(([re]) => re.test(url));
    return hit ? { what: hit[1], key: hit[2] } : null;
  }
  // The server's own words for a refusal: `message` of { error: "<code>", message: "<sentence>" }.
  async function reason(res) {
    try { return window.kairoErrorText(await res.clone().json()); } catch { return ''; }   // no JSON body: the status says it
  }

  // A load that failed is tried again quietly (the server restarting, a busy moment) before
  // anyone hears of it: 3 tries in all over about 2 s. A deliberate cancel or a timeout isn't retried.
  const LOAD_RETRY_MS = [500, 1500];
  const failingLoads = new Set();
  async function loadWithRetry(fetchImpl, input, init, load) {
    for (let i = 0; ; i++) {
      let res = null, err = null;
      try { res = await fetchImpl(input, init); } catch (e) { err = e; }
      const cancelled = err && (err.name === 'AbortError' || err.name === 'TimeoutError' || (init && init.signal && init.signal.aborted));
      const again = !cancelled && i < LOAD_RETRY_MS.length && (err || res.status >= 500);
      if (again) { await new Promise((r) => setTimeout(r, LOAD_RETRY_MS[i])); continue; }
      if (err && err.name === 'AbortError') throw err;
      if (err || !res.ok) {
        const why = err ? "Kairo's server didn't answer" : ((await reason(res)).replace(/[.!]$/, '') || `the server answered ${res.status}`);
        // Once per key while it stays broken: a poll that keeps failing isn't repeated.
        if (!failingLoads.has(load.key)) {
          failingLoads.add(load.key);
          log('load-failed', { what: load.what, url: String(typeof input === 'string' ? input : input && input.url).slice(0, 120), why: String(why).slice(0, 200) });
          kairoProblem(`${load.what} couldn't be read: ${why}.`, load.key);
        }
      } else if (failingLoads.delete(load.key)) {
        log('load-recovered', { what: load.what });
        kairoProblemCleared(load.key);
      }
      if (err) throw err;
      return res;
    }
  }

  // Wraps whatever fetch is in place (app.js adds the auth header around it).
  window.kairoWatchFetch = function (fetchImpl) {
    return async function (input, init = {}) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      const method = (init && init.method) || (input && input.method) || 'GET';
      const load = loadOf(url, method);
      if (load) return loadWithRetry(fetchImpl, input, init, load);
      const what = actionOf(url, method);
      let res;
      try {
        res = await fetchImpl(input, init);
      } catch (err) {
        // A deliberate cancel (AbortError) is not a failure; a timeout is.
        if (what && !(err && err.name === 'AbortError')) kairoProblem(`${what} didn't work: Kairo's server didn't answer${err && err.name === 'TimeoutError' ? ' in time' : ''}.`, what);
        throw err;
      }
      if (what) {
        if (!res.ok) {
          const why = await reason(res);
          kairoProblem(`${what} didn't work${why ? `: ${why.replace(/[.!]$/, '')}` : ` (the server answered ${res.status})`}.`, what);
        } else kairoProblemCleared(what);
      }
      return res;
    };
  };

  // ── Uncaught errors, for the log ──
  window.addEventListener('error', (e) => log('js-error', { msg: String(e.message || '').slice(0, 300), src: String(e.filename || '').split('/').pop(), line: e.lineno, col: e.colno }));
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    log('js-rejection', { msg: String((r && (r.message || r)) || '').slice(0, 300), stack: String((r && r.stack) || '').split('\n').slice(0, 3).join(' | ').slice(0, 300) });
  });

  const style = document.createElement('style');
  style.textContent = `
    .kp-dot { flex: none; width: 8px; height: 8px; margin-left: 6px; padding: 0; border: 0; border-radius: 50%; background: var(--brand, #F5421A); cursor: pointer; vertical-align: middle; }
    .kp-dot[hidden] { display: none; }
    .kp-dot:focus-visible { outline: 2px solid var(--brand, #F5421A); outline-offset: 2px; }
    .kp-dot.kp-float { position: fixed; left: 12px; bottom: 12px; z-index: 3000; }
    .kp-list { position: fixed; z-index: 3001; display: flex; flex-direction: column; gap: 4px; width: max-content; max-width: min(360px, calc(100vw - 16px)); padding: 6px; border-radius: 10px; border: 1px solid var(--border, rgba(255,255,255,.12)); background: var(--bg-elevated, #1b1b1f); color: var(--text, #e6e6e6); box-shadow: 0 10px 28px rgba(0,0,0,.4); }
    .kp-list[hidden] { display: none; }
    .kp-row { display: flex; align-items: flex-start; gap: 8px; padding: 6px 4px 6px 8px; font-size: 12px; line-height: 1.4; }
    .kp-text { flex: 1; min-width: 0; }
    .kp-action { flex: none; padding: 3px 8px; border-radius: 6px; border: 1px solid var(--border, rgba(255,255,255,.12)); background: transparent; color: inherit; font-size: 12px; cursor: pointer; }
    .kp-action:hover { background: rgba(255,255,255,.08); }
    .kp-close { flex: none; width: 20px; height: 20px; border: 0; border-radius: 5px; background: transparent; color: inherit; cursor: pointer; opacity: .6; }
    .kp-close:hover { opacity: 1; background: rgba(255,255,255,.08); }
  `;
  document.head.appendChild(style);
})();
