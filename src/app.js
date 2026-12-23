// KAIRO v2 — Frontend App
// Communicates with the Node.js server via WebSocket (live events)
// and fetch (commands). No Electron IPC.
'use strict';

// The frontend is served BY the Node sidecar, so window.location is always
// the right origin — no need to hardcode the port. Tauri picks a free port
// at launch and may not be 7777.
// SERVER is declared in service_state.js, which loads before this file.
const WS_URL = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}`;

// The id of Kairo's one non-removable output. Declared first because boot-time
// code (app_startup.js's wireExternalDisplayStatus, the outputs code in
// app_outputs.js) reads it — referencing a `const` before its declaration line
// has run throws, which once silently killed the "auto-reopen display on
// launch" feature on every launch.
const PRIMARY_DISPLAY = 'display-1';

// Auth token shared between Tauri and the Node sidecar. Fetched once at boot
// via Tauri IPC, then injected into every fetch (Authorization header) and
// WebSocket URL (?token=…). In a non-Tauri context (e.g. opening index.html
// in a stock browser during dev) the IPC call fails and we run unauthenticated
// — the server also treats auth as optional when its env var is absent.

// Wrap fetch so every call automatically carries the token. All existing
// `fetch(${SERVER}/api/...)` call sites work unchanged.
const _origFetch = window.fetch.bind(window);
const _authFetch = async (input, init = {}) => {
  // A request to Kairo's own server made before the token has loaded waits for it.
  if (!AUTH_TOKEN && window.kairoAuthReady) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!/^[a-z]+:/i.test(url) || url.startsWith(location.origin)) {
      await Promise.race([window.kairoAuthReady, new Promise(r => setTimeout(r, 5000))]);
    }
  }
  if (!AUTH_TOKEN) return _origFetch(input, init);
  // The token goes only to Kairo's own server, never to another site an imported file points at.
  const target = typeof input === 'string' ? input : (input && input.url) || '';
  if (window.kairoIsOwnServer && !window.kairoIsOwnServer(target)) return _origFetch(input, init);
  const headers = new Headers(init.headers || (typeof input !== 'string' && input?.headers) || {});
  if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${AUTH_TOKEN}`);
  return _origFetch(input, { ...init, headers });
};
// An action the server refuses or never answers is reported (problems.js), so a send that
// failed can't look like it worked.
window.__kairoRawFetch = _authFetch;
window.fetch = window.kairoWatchFetch ? window.kairoWatchFetch(_authFetch) : _authFetch;


// A web link (target="_blank") opens in the computer's browser: inside the app's window it
// did nothing ("Get a free key" in the welcome tour, owner 2026-10-17).
document.addEventListener('click', (e) => {
  const a = e.target.closest && e.target.closest('a[target="_blank"][href^="http"]');
  if (!a) return;
  const invoke = window.__TAURI__?.core?.invoke;
  if (!invoke) return;   // a plain browser opens it itself
  e.preventDefault();
  invoke('plugin:shell|open', { path: a.href }).catch(err => window.kairoProblem?.(`Couldn't open ${a.href} in your browser (${err?.message || err}).`, 'open-link'));
});

// ── Helpers ────────────────────────────────────────────────────────────────

// Strip KJV annotation markers: {note} {word: alt} [Header text]
function cleanVerseText(text) {
  return (text || '')
    .replace(/\[[^\]]*\]/g, '')   // remove [A Psalm of David…] headers
    .replace(/\{[^}]*\}/g, '')    // remove {art} {thirsty: Heb. weary} etc.
    .replace(/\s{2,}/g, ' ')      // collapse double spaces left behind
    .trim();
}

// "Matthew 17:21" → "MT·17"   |   "1 Chronicles 6:18" → "1CH·6"   |   "Song of Solomon 2:1" → "SO·2"
// The badge pill has a fixed width; returning the full book name overflows it.
function refToBadgeAbbr(reference) {
  const parts = (reference || '').split(' ');
  if (!parts.length) return '??';
  const isNumbered = /^[123]$/.test(parts[0] || '');
  const bookWord   = parts[isNumbered ? 1 : 0] || '';
  const bookAbbr   = (isNumbered ? parts[0] : '') + bookWord.slice(0, 2).toUpperCase();
  // Chapter always lives in the last whitespace-separated token (C:V form).
  const chapNum    = (parts[parts.length - 1] || '').split(':')[0];
  return bookAbbr + (chapNum ? '·' + chapNum : '');
}

// ── Toast ──────────────────────────────────────────────────────────────────
// Disabled by explicit preference — every call site (~55+ of them, across
// app.js and service.js) still calls toast(msg, type) exactly as before,
// this just no-ops instead of rendering anything. Kept as a real function
// rather than deleting every call site so none of that surrounding logic
// needs touching.
// Pop-ups stay off (success is silent); an error goes to the problem strip (problems.js).
function toast(msg, type, where) { if (type === 'error') { window.kairoProblem?.(msg); window.KairoInlineError?.show(msg, where); } }

// ── State ──────────────────────────────────────────────────────────────────
let ws             = null;
let wsReconnectTimer = null;
let wsReconnectAttempts = 0;
let isListening    = false;
let mediaStream    = null;
// The server captures the sound input itself (kairo-server native_audio.rs): nothing in this
// window's web view touches it, so cameras opening or closing can't silence it. null when the
// page captures it (mediaStream), the fallback if the server can't open the input.
let nativeCapture  = null;   // { device }
const captureLabel = () => mediaStream?.getAudioTracks?.()[0]?.label || nativeCapture?.device || '';
// The input to name to the server: the selected one's label, '' for the system default; null
// when the page can't name it yet (no labels until camera/mic access was allowed once).
function nativeInputWantedFor(deviceId) {
  const sel = audioSourceSettings;
  if (!deviceId || !sel) return '';
  const opt = [...sel.options].find(o => o.value === deviceId);
  return (opt && opt.dataset.label) || null;
}
const nativeInputWanted = () => nativeInputWantedFor(audioSourceSettings?.value || '');
let audioContext   = null;
let audioProcessor = null;
// Real, sustained silence reaching Kairo while listening — owner: "are you
// going to do something about hymn not coming through, or will you keep
// gaslighting me." Confirmed live (databases/debug.log's own audio-peak
// diagnostic): 43 straight seconds of a genuine flat 0 on the raw captured
// mic buffer during a real test, no exception thrown anywhere, so nothing
// existing surfaced it — the only way to know was reading the log after
// the fact. This makes it visible the MOMENT it happens instead, and
// self-heals the one client-side cause that's cheap and safe to guard
// against regardless of root cause: the AudioContext getting suspended by
// the browser mid-session (only ever checked once, at startup, before
// this — see startAudioCapture's own resume() call).
let lastRealAudioAt = 0;
let audioSilenceWatchdog = null;
let audioSilenceWarning = false;
const AUDIO_SILENCE_WARN_MS = 15000;   // a dead input is said within a breath or two; real silence (not a quiet room) is rare that long
const AUDIO_PEAK_NOISE_FLOOR = 50; // int16 units — well above dither/pure-zero, well below real speech (typically 2000-18000 in this app's own logged peaks)
let workerReady    = false;
let settings       = {};
// True once loadSettings() has actually populated `settings` from the
// server at least once. loadSettings() only runs inside ws.onopen (after
// auth + the WebSocket connects), so `settings` stays `{}` for a real
// stretch of app startup — code that reads settings-derived state (like
// wireExternalDisplayStatus's auto-reopen, in app_startup.js) must wait for
// this, not just for its own script line to run. See that IIFE's own comment
// for the real incident this flag fixes.
let settingsLoaded = false;
// True as soon as the saved settings have arrived (settingsLoaded waits for the page to be filled in from them). Until then
// a missing list means "not here yet", not "none saved": nothing may be created and saved in its place.
let settingsFetched = false;
let elapsedInterval = null;
let startTime      = null;
let wordCount      = 0;
let verseCount     = 0;
let sessionVerses  = [];
let sessionTranscriptParts = [];   // [{ time: HH:MM:SS, text }] — final fragments only
// Running sum/count rather than an ever-growing array of every confidence
// score — this is only ever used for the live average display, so an array
// just meant recomputing an O(n) reduce (over a growing n) on every single
// verse detection for the whole service.
let confidenceSum   = 0;
let confidenceCount = 0;
let rangeRefs      = new Set(); // references belonging to the active verse range
// The passage that just finished. The server can say "passage over" a moment
// before it sends the passage's last verse (a step through it, "previous
// verse", Back) — that verse's card stays where it is, in reading order,
// instead of being treated as a new send and moved to the top (recording,
// 2026-10-02: "John 18:4-6" ended as 18:6, 18:4, 18:5).
let finishedRangeRefs = new Set();

// ── DOM ────────────────────────────────────────────────────────────────────
const listenBtn          = document.getElementById('listen-btn');
const listenText         = listenBtn?.querySelector('.listen-text');
const micDisplay         = document.getElementById('mic-display');
const elapsedTimeEl      = document.getElementById('elapsed-time');
const transcriptContent  = document.getElementById('transcript-content');
const settingsBtn        = document.getElementById('settings-btn');
const settingsModal      = document.getElementById('settings-modal');
const closeSettingsBtn   = document.getElementById('close-settings');
const autoSendSettings   = document.getElementById('auto-send-settings');
// Applies at once, and the Auto-Deploy badge follows.
autoSendSettings?.addEventListener('change', () => {
  settings.autoSend = autoSendSettings.checked;
  Promise.resolve().then(() => saveSettingsPatch({ autoSend: settings.autoSend })).catch(kairoLogFailure('autosend-save'));
  updateAutoDeployBadge();
});

// The Live Queue's "Auto-Deploy" badge used to be static markup — always
// claimed auto-send was live regardless of the real Settings > Bible >
// "Auto-send high confidence verses" checkbox (owner: "I think this isn't
// connected to the settings auto send" — it never was). Safety-relevant,
// not just cosmetic: an operator needs to know whether a matching verse
// is about to hit the screen on its own or sit in Candidates waiting for
// a manual send. Called on load and from both autoSend change handlers.
// The files' Auto-Deploy switches (service.js) follow this one: with it off, nothing is shown without a click.
window.KairoAutoDeployOn = () => settings.autoSend !== false;
function updateAutoDeployBadge() {
  const badge = document.getElementById('cs-auto-badge');
  const label = document.getElementById('cs-auto-badge-label');
  if (!badge) return;
  const on = settings.autoSend !== false;
  badge.classList.toggle('off', !on);
  if (label) label.textContent = on ? 'Auto-send' : 'Auto-send off';
}
const workerStatusEl     = document.getElementById('worker-status');
const verseCountEl       = document.getElementById('verse-count');
const wordCountEl        = document.getElementById('word-count');
const avgConfidenceEl    = document.getElementById('avg-confidence');
const elapsedMetricEl    = document.getElementById('elapsed-time-metric');
const clearLockedBtn     = document.getElementById('clear-locked-btn');
const clearSuggestionsBtn = document.getElementById('clear-suggestions-btn');
const clearTranscriptBtn = document.getElementById('clear-transcript');


const currentDisplayCard = document.getElementById('current-display-card');
const queueList          = document.getElementById('queue-list');
const suggestionCount    = document.getElementById('suggestion-count');

// Search
const scriptureSearchInput = document.getElementById('scripture-search-input');
const scriptureSearchClear = document.getElementById('scripture-search-clear');
const translationSelect    = document.getElementById('translation-select');
const bibleTranslateToSelect = document.getElementById('bible-translate-to-select');

// Settings inputs
const translationSettings = document.getElementById('translation-select-settings');
const showConfSettings    = document.getElementById('show-confidence-settings');

// Settings → Bible → Learned from your services (learned.rs on the server).
const learnedSummary = document.getElementById('learned-summary');
function showLearned(s) {
  if (!learnedSummary || !s) return;
  const parts = [];
  if (s.bookWords) parts.push(`${s.bookWords} way${s.bookWords === 1 ? '' : 's'} your preacher says a book`);
  if (s.familiar) parts.push(`${s.familiar} verse${s.familiar === 1 ? '' : 's'} your church comes back to`);
  if (s.heldBack) parts.push(`${s.heldBack} verse${s.heldBack === 1 ? '' : 's'} you took down, now only offered`);
  learnedSummary.textContent = parts.length
    ? `So far: ${parts.join('; ')}. It stays on this computer.`
    : 'Kairo learns your preacher\u2019s way of saying verses, the verses your church comes back to, and the ones you take down. It stays on this computer.';
}
function refreshLearned() {
  fetch('/api/learned').then(kairoReply).then(showLearned).catch(kairoLogFailure('learned-load'));
}
document.getElementById('learned-forget')?.addEventListener('click', async () => {
  // confirmDialog (app_theme_studio.js): native confirm() doesn't show in the Tauri webview.
  if (!(await confirmDialog('Forget everything Kairo has learned from your services?', { title: 'Forget learning', confirmLabel: 'Forget', danger: true }))) return;
  fetch('/api/learned', { method: 'DELETE' }).then(kairoReply).then(showLearned).catch((err) => { kairoLogFailure('learned-forget')(err); toast('Kairo couldn’t forget what it learned. Try again.', 'error'); });
});
document.querySelector('.settings-nav-item[data-pane="bible"]')?.addEventListener('click', refreshLearned);
settingsBtn?.addEventListener('click', refreshLearned);
const audioSourceSettings = document.getElementById('audio-source-settings');
const refreshDevicesBtn   = document.getElementById('refresh-devices-settings');
// OBS's own fields (URL/password/text-source/enable/test) are built
// dynamically now, inside the Outputs master-detail redesign's OBS detail
// panel (renderObsDetail) — see testObsConnection's own comment for why a
// fixed obs-status/test-obs-btn id no longer makes sense.

// ── What the main window shows, for the server (hub.rs report_state) ──────
// The Live Queue's verses (top first) and whether listening is on, sent when the queue changes
// and every 5 s. The release smoke test (scripts/smoke-test.mjs) reads them back from
// /api/state-reports to check that each verse it had auto-sent landed in the Live Queue.
let _mainReportTimer = null;
function reportMainState() {
  clearTimeout(_mainReportTimer);
  _mainReportTimer = setTimeout(() => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const liveQueue = currentDisplayCard ? [...currentDisplayCard.querySelectorAll('[data-ref]')].map(el => el.dataset.ref).filter(Boolean).slice(0, 200) : [];
    // For an assistant (mcp_live.rs): the playlist open, the slide up from it, and the cues it may fire.
    const svc = window.KairoService;
    const openId = svc?.activePlaylistId || null;
    const [liveItemId, liveIdx] = String(svc?.liveSlideKey?.() || '').split(':');
    const liveItem = liveItemId ? svc?.service?.items?.find(i => i.id === liveItemId) : null;
    const report = {
      type: 'state-report', key: 'main', liveQueue: [...new Set(liveQueue)], listening: isListening, at: Date.now(),
      activePlaylistId: openId,
      activePlaylistName: (svc?.playlistList?.() || []).find(p => p.id === openId)?.name || null,
      liveSlide: liveItem ? { itemId: liveItem.id, title: String(liveItem.title || '').slice(0, 120), slide: Number(liveIdx) + 1 } : null,
      cues: (window.KairoShow?.cueActions?.() || []).slice(0, 100),
    };
    try { ws.send(JSON.stringify(report)); } catch {}   // a socket closing now: the next report goes on the new one
  }, 300);
}
if (currentDisplayCard) new MutationObserver(reportMainState).observe(currentDisplayCard, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-ref'] });
setInterval(reportMainState, 5000);

// ── The top bar never scrolls away ─────────────────────────────────────────
// At its normal size the page fits the window and never scrolls; a scroll of it can only come from the
// browser bringing something into view (a focus, scrollIntoView), which in both WebKit (Mac) and WebView2
// (Windows) moves the page even with overflow hidden and folds the top bar away (22 Nov 2026). Put back at
// once. Below the minimum size the page scrolls on purpose and the bar sticks (styles.css).
(function keepTopBarInView() {
  const small = window.matchMedia('(max-width: 1179px), (max-height: 699px)');
  const reset = () => {
    if (small.matches) return;
    const se = document.scrollingElement || document.documentElement;
    if (se.scrollTop || se.scrollLeft) { se.scrollTop = 0; se.scrollLeft = 0; }
    if (document.body.scrollTop || document.body.scrollLeft) { document.body.scrollTop = 0; document.body.scrollLeft = 0; }
  };
  window.addEventListener('scroll', reset, { passive: true });
  document.body?.addEventListener('scroll', reset, { passive: true });
  small.addEventListener?.('change', reset);
})();

// ── WebSocket ──────────────────────────────────────────────────────────────
function connectWS() {
  if (ws && ws.readyState < 2) return;
  const sock = ws = new WebSocket(authedWsUrl(WS_URL));

  ws.onopen = () => {
    console.log('[WS] Connected');
    clearTimeout(wsReconnectTimer);
    wsReconnectAttempts = 0;
    flushPendingAudio();   // audio captured while this socket was reconnecting
    rangeAfterReconnect();
    retryAlertAfterReconnect();
    loadSettings();
    initCustomSelects();
    reportMainState();
  };

  ws.onmessage = (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch { kairoLog('ws-bad-message', { size: String(ev.data || '').length }); return; }
    try { handleServerMessage(m); } catch (err) { kairoLog('ws-handler-failed', { type: m && m.type, msg: String((err && err.message) || err).slice(0, 200) }); }
  };

  ws.onclose = () => {
    if (ws !== sock) return;   // an old socket closing late: the newer one is in charge
    // Exponential backoff with jitter, capped low — this is a local sidecar
    // process, not a remote network hop, so a long ceiling would just make a
    // brief server restart feel sluggish to recover from. The cap mainly
    // exists so a genuinely dead server doesn't get hammered by a reconnect
    // every 2s indefinitely.
    const delay = Math.min(1000 * 1.6 ** wsReconnectAttempts, 8000) + Math.random() * 300;
    wsReconnectAttempts++;
    console.warn(`[WS] Disconnected — reconnecting in ${Math.round(delay / 1000)}s…`);
    // Drop any prior timer so back-to-back close events can't stack reconnects.
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = setTimeout(connectWS, delay);
  };

  ws.onerror = () => sock.close();
}

// ── Action/trigger dispatch ──────────────────────────────────────────────
// Server-side triggers.js broadcasts one envelope shape for every trigger
// type: {type:'action', actionId, target, triggerId, payload}. Rather than
// growing handleServerMessage's switch by one case per trigger type, this
// is the one case it needs — dispatch by actionId through a small
// registry, so a new trigger type only needs a registerActionHandler call
// somewhere, not a switch-statement edit here.
const _actionHandlers = new Map();
function registerActionHandler(actionId, fn) { _actionHandlers.set(actionId, fn); }

// Trouble the server or an output window reports, each through the problem strip (problems.js).
function handleProblemMessage(msg) {
  switch (msg.type) {
    case 'notice': window.kairoNotice?.(msg); break;   // a recent change: a quiet row in the status dot's list (problems.js)
    case 'cue-problem': window.kairoProblem?.(msg.message, 'cue-midi'); break;   // a cue's MIDI wasn't sent, or a part's camera can't follow
    // Detection itself in trouble (detect.rs): it restarted after an error, matching by meaning is
    // too slow here, or audio was dropped before the speech engine. Through the problem strip like
    // every other problem; `ok` says that one is over.
    case 'detection-problem':
      if (msg.ok) window.kairoProblemCleared?.(`detection-${msg.key}`);
      else window.kairoProblem?.(msg.message, `detection-${msg.key}`);
      break;

    case 'engine-disk':
      if (msg.low) window.kairoProblem?.(`This Mac has ${msg.freeGB} GB free. Below ${msg.needGB} GB, macOS can clear the speech model and listening may pause for up to a minute. Free some space before the service.`, 'engine-disk');
      else window.kairoProblemCleared?.('engine-disk');
      break;

    // The offline engine fell behind live speech and skipped ahead (offline.rs MAX_BEHIND).
    // Counted, one line in the strip: detection only works on live words.
    case 'speech-behind': {
      // (The strip counts repeats itself; the total skipped is kept here.)
      window.__speechSkippedMs = (window.__speechSkippedMs || 0) + (msg.skippedMs || 0);
      const secs = Math.round(window.__speechSkippedMs / 1000);
      window.kairoProblem?.(`This computer is too busy for live speech recognition, so Kairo skipped ${secs} s of speech in all to stay live. Close other apps or use fewer cameras.`, 'speech-behind');
      break;
    }

    // An output window's own trouble (display.html outputProblem): under that output's name; `ok` says it is over.
    case 'output-problem': {
      const key = `output-${msg.output || ''}-${msg.key || ''}`;
      if (msg.ok) window.kairoProblemCleared?.(key);
      else window.kairoProblem?.(`${window.kairoOutputName?.(msg.output) || 'An output'}: ${msg.message || 'something isn’t showing on screen.'}`, key);
      break;
    }
  }
}

function handleServerMessage(msg) {
  try { window.KairoVideoDirector?.onServerMessage?.(msg); } catch (err) { kairoLogFailure('vd-message-failed', { type: msg.type })(err); }   // Video director: Preview follows the Output when nothing is staged
  switch (msg.type) {

    case 'action':
      _actionHandlers.get(msg.actionId)?.(msg);
      break;

    case 'input-level': onNativeLevel(msg); break;
    case 'input-lost': onNativeLost(msg, false); break;
    case 'input-muted': onInputMuted(msg); break;
    case 'input-back': onNativeLost(msg, true); break;

    case 'overlays':
      noteOverlaysOnScreen(msg.items);
      window.KairoOverlayPanel?.setItems(msg.items);
      window.KairoShow?.overlaysChanged(msg.items);
      break;

    case 'cue-call': window.KairoShow?.fireById(msg.id); break;   // a MIDI note a cue listens for: the whole cue, lights included
    case 'column-call': if (window.KairoShow?.fireById(msg.id, true) === false) window.kairoProblem?.('This part’s mood no longer exists. Pick another in the order of service.', 'show-segment'); break;   // a segment started a moment: its layers go up (the server called the lights)
    case 'link-moods': window.KairoLink?.moodsArrived(msg.clipGrid); break; case 'link-live': window.KairoServiceStrip?.linkedLive(msg.view); break;   // on a linked PC: what the director has live
    case 'lighting': window.KairoLighting?.onStatus(msg.status || {}); break;
    case 'lighting-live': window.KairoLighting?.onLive(msg); break;

    case 'remote': // OSC remote control (server osc.rs), or the band's own Clear (midi.rs)
      if (msg.source === 'band') window.KairoService?.onBandClear?.(); window.runRemoteAction?.(msg.action);
      break;

    case 'worker-ready':
      workerReady = true;
      if (workerStatusEl) { workerStatusEl.textContent = 'Engine ready'; workerStatusEl.style.color = 'var(--green)'; }
      break;

    case 'worker-error':
      workerReady = false;
      if (workerStatusEl) { workerStatusEl.textContent = 'Engine error'; workerStatusEl.style.color = 'var(--red)'; }
      window.kairoLog?.('detection-engine-error', { error: String(msg.error).slice(0, 300) });   // not shown: Start reroutes to the model page
      break;

    case 'worker-status':
      workerReady = msg.ready || false;
      if (workerStatusEl) {
        workerStatusEl.textContent = msg.ready ? 'Engine ready' : 'Engine loading…';
        workerStatusEl.style.color = msg.ready ? 'var(--green)' : 'var(--text-2)';
      }
      break;

    case 'speech-engine':
      // The offline engine being prepared, ready or not: its card in Settings → Audio says so.
      speechEngineState = msg.state || '';
      renderOfflineSummary();
      // Start pressed while the model is still being prepared (and nothing else can listen yet): Settings → Audio, where its row
      // says how long it has been going. Start waits and then listens by itself.
      if (msg.waiting) {
        if (typeof showSettingsPane === 'function') showSettingsPane('audio');
        setTimeout(() => document.getElementById('offline-models')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 50);
      }
      break;

    case 'connection-state':
      handleConnectionState(msg.state, msg.error, msg.errorKind, msg.using);
      break;

    case 'listening-error':
      showListeningProblem(msg.error, 'nokey');
      break;

    case 'monitor-message':
      if (typeof showMonitorMessageState === 'function') showMonitorMessageState(msg.text, msg.to);
      break;

    case 'transcript':
      handleTranscript(msg);
      break;

    case 'transcript-settled':
      handleTranscriptSettled(msg);
      break;

    case 'called':
      handleCalled(msg);
      break;

    case 'singing':
      handleSinging(msg);
      break;

    case 'detection':
      handleDetection(msg);
      break;

    case 'translation-changed':
      handleTranslationChanged(msg);
      break;

    case 'range-state':
      handleRangeState(msg);
      break;

    case 'layer-state':
      handleLayerState(msg);
      break;

    case 'range-verses':
      handleRangeVerses(msg);
      break;

    case 'slide-follow':
      window.KairoService?.onEngineSlideFollow?.(msg);
      break;

    case 'section-call':
      window.KairoService?.onSectionCall?.(msg);
      break;

    case 'midi-map':
      window.KairoService?.onMidiMap?.(msg);
      break;

    case 'guide-state':
    case 'guide-level':
      window.KairoGuideTrack?.onMessage?.(msg);
      break;

    case 'slide-heard':
      window.KairoService?.onSlideHeard?.(msg);
      break;

    case 'song-heard': case 'planned-heard':
      window.KairoService?.onSongHeard?.(msg);
      break;

    case 'range-active':
      handleRangeActive(msg.activeRef);
      // The reading moved on inside a range: the open chapter marks the verse it reached.
      { const m = String(msg.activeRef || '').match(/^(.+) (\d+):(\d+)$/); if (m) chapterChildrenFollow([{ book: m[1], chapter: Number(m[2]), verse: Number(m[3]) }]); }
      break;

    // The operator's range Next in Director mode (server detect.rs, Route::OperatorStep). The range
    // is already on screen: its next verse goes straight out, never parked on Preview (owner,
    // 2026-10-18: scripture is an instant hit; one verse went out, the next waited on Preview).
    case 'output-leave':
      if (msg.output && typeof leaveOutputScreen === 'function') leaveOutputScreen(msg.output);
      break;

    case 'range-step':
      if (msg.verses?.[0]) sendVerseToServer(msg.verses[0], null, { direct: true });
      break;

    // Display window reporting media <video> playback state back up, and
    // a watched smart folder's contents having changed on disk — both just
    // forward into service.js, which owns the Media tab's DOM.
    case 'notice': case 'cue-problem':
    case 'detection-problem':
    case 'engine-disk':
    case 'speech-behind':
    case 'output-problem':
      handleProblemMessage(msg);
      break;

    case 'media-status':
      if (msg.kind === 'error') {
        window.kairoProblem?.(`${window.kairoOutputName?.(msg.output) || 'An output'}: the ${msg.mediaKind === 'image' ? 'picture' : 'video'} didn't show on screen${msg.error ? ` (${msg.error})` : ''}.`, `media-${msg.output || ''}`);
        break;
      }
      // Something showed: an earlier media problem on that output is over.
      if (msg.kind === 'image' || msg.kind === 'video') window.kairoProblemCleared?.(`media-${msg.output || ''}`);
      window.KairoService?.onMediaStatus?.(msg);
      break;

    case 'media-folder-changed':
      window.KairoService?.onMediaFolderChanged?.(msg.folderId);
      break;

    // A motion background is being downloaded, arrived or failed (backgrounds.rs).
    case 'backgrounds-changed':
      window.KairoBackgroundDownloads?.onMessage(msg);
      break;

    // An assistant prepared something (mcp.rs): it comes into the playlists or the Song Library.
    case 'playlists-changed':
      window.KairoService?.onPlaylistsChanged?.(msg);
      break;
    case 'songs-changed':
      window.KairoService?.onSongsChanged?.();
      break;

    // New files in the cloud folder (inbox.rs): the count on the Settings button.
    case 'inbox-changed':
      window.KairoIntegrations?.onInboxChanged?.(msg);
      break;

    // Same broadcast the real output window renders (see display.html). This window plays a video's sound.
    case 'media':
      if (msg.target === 'viewer') {
        renderMediaPreview(msg.src, msg.kind, msg.loop !== false);
        window.KairoService?.onMediaLive?.(msg.src, msg.kind, msg.loop !== false, msg.tint);
      }
      break;

    case 'look-update': if (msg.clips) window.KairoShow?.clipsNow?.(msg.clips); break;   // the mood's background already up when this window opens

    case 'clear-layer':
      // Each layer clears alone. The verse coming down leaves the slide layer beneath it showing (and the slide
      // follower following); the slide clearing under a verse leaves the verse.
      if (msg.layer === 'bible') {
        bibleLayerUp = false;
        const under = slideBeneathVerse || slideLayerMsg;
        slideBeneathVerse = null;
        if (under) handleDetection(under);
        else { clearPreviewScreen(); screenVerseRef = ''; screenSlide = null; renderVerseBar(); }
      } else if (msg.layer === 'slide' || msg.layer === 'all') {
        if (msg.layer === 'all') bibleLayerUp = false;
        slideBeneathVerse = null;
        slideLayerMsg = null;
        if (msg.layer === 'all' || !bibleLayerUp) { clearPreviewScreen(); screenVerseRef = ''; screenSlide = null; renderVerseBar(); }
        // Cleared from anywhere (the output, a remote, Back): nothing is live for the slide follower to follow.
        window.KairoService?.clearLive?.();
      }
      if (msg.layer === 'media' || msg.layer === 'all') { clearMediaPreview(); window.KairoService?.onMediaLive?.(null); }
      if (msg.layer === 'all') window.KairoShow?.clipsCleared?.();
      break;

  }
}
