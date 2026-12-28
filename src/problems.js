// KAIRO — one place for things that went wrong (main window).
//
// Owner, 2026-11-24: "I don't want to be seeing error alerts in app." So nothing pops up:
// - every problem goes to the debug log (databases/debug.log);
// - every problem raised with a key also lights the status dot on the Transcript header (the one
//   that says Idle or Listening): its colour is the status, red for a problem, white for a
//   suggestion. No text until it is clicked; clicking shows the one list of everything that needs
//   the operator, each with its fix button where there is one. Received files, a newer version and
//   changes a linked PC or the assistant made sit in the same list as quiet notes (no colour).
//   Each problem goes away by itself when the same thing works again (kairoProblemCleared).
//   A problem raised without a key (a toast, a one-off) is only logged: the key is what says the
//   operator must see it, not its wording.
// - every action request (anything but a GET) that the server refuses or never answers is
//   reported by itself, named by what it was doing (Send to screen, Save settings…), so a send
//   that failed can't look like it worked;
// - a load the operator depends on (songs, settings, media, timers) is retried quietly first; if
//   it still fails it is reported once, under one key, and cleared when it loads again;
// - every uncaught error and rejected promise goes to the debug log.
'use strict';
(function () {
  const log = (event, data) => window.kairoLog(event, data);   // client_common.js

  // ── The status dot's colour, and the list behind it ──
  const shown = new Map();   // key → { text, count, at, kind, actions? }; kind: problem | suggestion | note
  let pill = null, dot = null, list = null;
  // The card opens under the pointer, or stays open once the pill is clicked. It starts with how listening is running
  // (listening_stats.js), read again while it is open; the problems follow.
  const STATS_EVERY = 2000;
  let stats = [], pinned = false, hoverTimer = null, statsTimer = null;
  function hover(on) {
    clearTimeout(hoverTimer);
    if (pinned) return;
    hoverTimer = setTimeout(() => open(on), on ? 150 : 250);
  }
  async function readStats() {
    clearTimeout(statsTimer);
    if (!window.KairoListeningStats) return;
    try { stats = await window.KairoListeningStats.read(); } catch { stats = [['Listening', 'No answer from Kairo']]; }
    if (list.hidden) return;
    draw();
    statsTimer = setTimeout(readStats, STATS_EVERY);
  }
  function build() {
    if (!list) {
      list = document.createElement('div');
      list.className = 'kp-list';
      list.setAttribute('role', 'status');
      list.hidden = true;
      document.body.appendChild(list);
      document.addEventListener('click', (e) => { if (!list.hidden && !list.contains(e.target)) { pinned = false; open(false); } });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !list.hidden) { pinned = false; open(false); } });
      list.addEventListener('mouseenter', () => hover(true));
      list.addEventListener('mouseleave', () => hover(false));
    }
    if (pill) return;
    pill = document.querySelector('.ls-bcast-pill');
    dot = document.querySelector('.ls-bcast-dot');
    if (!pill) return;
    const toggle = (e) => {
      e.preventDefault();
      e.stopPropagation();
      clearTimeout(hoverTimer);
      pinned = !pinned;
      open(pinned);
    };
    pill.addEventListener('mouseenter', () => hover(true));
    pill.addEventListener('mouseleave', () => hover(false));
    pill.addEventListener('click', toggle);
    pill.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') toggle(e); });
  }
  function open(on) {
    const was = !list.hidden;
    list.hidden = !on || !pill;
    if (pill) pill.setAttribute('aria-expanded', String(!list.hidden));
    if (list.hidden) { clearTimeout(statsTimer); return; }
    if (!was) readStats();
    const r = pill.getBoundingClientRect();
    list.style.left = `${Math.max(8, Math.min(r.left, innerWidth - list.offsetWidth - 8))}px`;
    // Above the pill when there is no room for it below.
    const below = r.bottom + 6, tall = list.offsetHeight;
    list.style.top = `${below + tall > innerHeight - 8 ? Math.max(8, r.top - 6 - tall) : below}px`;
  }
  function paint() {
    if (!pill) return;
    const n = shown.size;
    const kinds = new Set([...shown.values()].map((p) => p.kind));
    if (dot) {
      dot.classList.toggle('has-problem', kinds.has('problem'));
      dot.classList.toggle('has-note', !kinds.has('problem') && kinds.has('suggestion'));
    }
    pill.classList.toggle('has-items', !!n);
    const state = document.getElementById?.('ls-bcast-label')?.textContent || 'Listening';
    pill.setAttribute('role', 'button');
    pill.setAttribute('tabindex', '0');
    pill.setAttribute('aria-label', n ? `${state}. ${n === 1 ? '1 thing needs' : `${n} things need`} a look` : `${state}. How it is running`);
  }
  function draw() {
    if (!document.body) { document.addEventListener('DOMContentLoaded', draw, { once: true }); return; }
    build();
    const n = shown.size;
    paint();
    list.innerHTML = '';
    if (stats.length) {
      const block = document.createElement('dl');
      block.className = 'kp-stats';
      stats.forEach(([name, value, slow]) => {
        const k = document.createElement('dt'), v = document.createElement('dd');
        k.textContent = name; v.textContent = value;
        if (slow) v.className = 'kp-slow';
        block.append(k, v);
      });
      list.appendChild(block);
    }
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
        // A suggestion or note is answered by its button; a problem stays until the thing works again.
        b.addEventListener('click', () => { if (p.kind !== 'problem') shown.delete(key); draw(); open(false); changed(); try { a.run(); } catch (e) { log('js-error', { msg: String(e && e.message).slice(0, 200), src: 'suggestion' }); } });
        row.appendChild(b);
      });
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'kp-close'; x.textContent = '✕';
      x.title = 'Dismiss'; x.setAttribute('aria-label', 'Dismiss');
      x.addEventListener('click', (e) => { e.stopPropagation(); shown.delete(key); draw(); changed(); });
      row.appendChild(x);
      list.appendChild(row);
    });
    if (!list.hidden) open(true);
  }

  // `actions` ({label, run}) put a fix button on the row, e.g. "Audio settings".
  function kairoProblem(message, key, actions) {
    const text = String(message || '').trim();
    if (!text) return;
    log('problem', { text: text.slice(0, 300), key: String(key || text).slice(0, 80) });
    if (!key) return;
    const p = shown.get(key);
    shown.set(key, { text, count: p ? p.count + 1 : 1, at: Date.now(), kind: 'problem', actions });
    draw();
    changed();
  }
  // Another place that says a problem in full (Settings → Audio beside the input) hears when the list changes.
  const changed = () => document.dispatchEvent?.(new (window.CustomEvent || Event)('kairo-problems'));
  // A suggestion, not a problem: a row in the same list with buttons ({label, run}).
  function kairoSuggest(message, actions, key) {
    const text = String(message || '').trim();
    if (!text || !key) return;
    shown.set(key, { text, count: 1, at: Date.now(), kind: 'suggestion', actions });
    draw();
    log('suggestion', { text: text.slice(0, 200), key: String(key).slice(0, 60) });
  }
  // Something worth knowing that isn't wrong (files received, a change someone else made): a row in the
  // same list that doesn't colour the dot. {label, run} buttons are optional; Dismiss removes it.
  function kairoNote(message, key, actions) {
    const text = String(message || '').trim();
    if (!text || !key) return;
    shown.set(key, { text, count: 1, at: Date.now(), kind: 'note', actions });
    draw();
    changed();
  }
  // A change worth knowing about, sent over the live socket as { source, kind, text, at } (a linked PC sent
  // a segment, the assistant changed something): a note, and the newest few are kept so a busy service
  // doesn't bury the problems.
  const NOTICES_KEPT = 5;
  const noticeKeys = [];
  function kairoNotice(n) {
    const text = String((n && n.text) || '').trim().slice(0, 300);
    if (!text) return;
    const key = `notice-${Number(n.at) || Date.now()}-${noticeKeys.length}`;
    noticeKeys.push(key);
    while (noticeKeys.length > NOTICES_KEPT) shown.delete(noticeKeys.shift());
    // A linked PC's notice is dealt with in Settings → Linked PCs.
    const actions = n.source === 'link' ? [{ label: 'Open Linked PCs', run: () => {
      if (document.getElementById('settings-modal')?.classList.contains('hidden')) document.getElementById('settings-btn')?.click();
      document.querySelector('.settings-nav-item[data-pane="linked"]')?.click();
    } }] : undefined;
    kairoNote(text, key, actions);
  }
  // The same action worked: its earlier problem is over.
  function kairoProblemCleared(key) { if (shown.delete(key)) { draw(); changed(); } }
  window.kairoProblem = kairoProblem;
  window.kairoProblemCleared = kairoProblemCleared;
  window.kairoSuggest = kairoSuggest;
  window.kairoNote = kairoNote;
  window.kairoNotice = kairoNotice;
  // What the dot holds now (for diagnosis).
  window.kairoProblemList = () => [...shown.entries()].map(([key, p]) => ({ key, text: p.text, count: p.count }));
  // Callers of toast(msg, 'error') / showToast(msg, 'error') come here; anything else
  // (success, info) stays silent as before.
  window.showToast = (msg, type, where) => { if (type === 'error') { kairoProblem(msg); window.KairoInlineError?.show(msg, where); } };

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
  // The server is on this computer: a list it hasn't begun to send after this long isn't coming.
  const LOAD_WAIT_MS = 30000;
  async function fetchInTime(fetchImpl, input, init) {
    if (init && init.signal) return fetchImpl(input, init);
    const stop = new AbortController();
    const done = window.kairoTimeLimit(LOAD_WAIT_MS, () => stop.abort(new DOMException('Kairo’s server didn’t answer in time', 'TimeoutError')));
    try { return await fetchImpl(input, { ...init, signal: stop.signal }); } finally { done(); }
  }
  const failingLoads = new Set();
  async function loadWithRetry(fetchImpl, input, init, load) {
    for (let i = 0; ; i++) {
      let res = null, err = null;
      try { res = await fetchInTime(fetchImpl, input, init); } catch (e) { err = e; }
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

  // ── A window that stood still, for the log ──
  // Nothing here runs while it does, so it is found afterwards, by a tick that comes late, with what was last pressed.
  const TICK_MS = 1000, STALL_LOG_MS = 4000;
  let ticked = Date.now(), pressed = null;
  window.addEventListener('pointerdown', (e) => { pressed = { at: Date.now(), on: String((e.target?.closest?.('button, [id]') || {}).id || e.target?.className || '').slice(0, 80) }; }, true);
  window.setInterval?.(() => {
    const now = Date.now(), stood = now - ticked - TICK_MS;
    ticked = now;
    if (stood >= STALL_LOG_MS) log('window-stalled', { ms: stood, visible: document.visibilityState, focused: document.hasFocus?.(), pressed: pressed && { on: pressed.on, msBefore: now - stood - pressed.at } });
  }, TICK_MS);

  // ── Uncaught errors, for the log ──
  window.addEventListener('error', (e) => log('js-error', { msg: String(e.message || '').slice(0, 300), src: String(e.filename || '').split('/').pop(), line: e.lineno, col: e.colno }));
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    log('js-rejection', { msg: String((r && (r.message || r)) || '').slice(0, 300), stack: String((r && r.stack) || '').split('\n').slice(0, 3).join(' | ').slice(0, 300) });
  });

  const style = document.createElement('style');
  style.textContent = `
    .kp-list { position: fixed; z-index: 3001; display: flex; flex-direction: column; gap: 4px; width: max-content; max-width: min(360px, calc(100vw - 16px)); padding: 6px; border-radius: 10px; border: 1px solid var(--border, rgba(255,255,255,.12)); background: var(--bg-elevated, #1b1b1f); color: var(--text, #e6e6e6); box-shadow: 0 10px 28px rgba(0,0,0,.4); }
    .kp-list[hidden] { display: none; }
    .kp-stats { display: grid; grid-template-columns: auto 1fr; gap: 6px 16px; margin: 0; padding: 8px 10px; font-size: var(--fs-sm, 12px); }
    .kp-stats dt { color: var(--text-2, #a9a9b2); }
    .kp-stats dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
    .kp-stats .kp-slow { color: var(--red, #ed1c24); }
    .kp-stats + .kp-row { border-top: 1px solid var(--border, rgba(255,255,255,.12)); }
    .kp-row { display: flex; align-items: flex-start; gap: 8px; padding: 6px 4px 6px 8px; font-size: 12px; line-height: 1.4; }
    .kp-text { flex: 1; min-width: 0; }
    .kp-action { flex: none; padding: 3px 8px; border-radius: 6px; border: 1px solid var(--border, rgba(255,255,255,.12)); background: transparent; color: inherit; font-size: 12px; cursor: pointer; }
    .kp-action:hover { background: rgba(255,255,255,.08); }
    .kp-close { flex: none; width: 20px; height: 20px; border: 0; border-radius: 5px; background: transparent; color: inherit; cursor: pointer; opacity: .6; }
    .kp-close:hover { opacity: 1; background: rgba(255,255,255,.08); }
  `;
  document.head.appendChild(style);
  draw();   // the pill answers the pointer from the start, with nothing to report
})();
