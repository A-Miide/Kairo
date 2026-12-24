'use strict';

// ── Timer ──────────────────────────────────────────────────────────────
// Named service-segment countdowns (Preservice/Worship/Sermon/...) —
// each segment IS a stage-timer trigger under the hood (server/
// segments.js layers ordering + a "one live at a time" rule on top of
// the generic action/trigger framework in the server's Triggers (kairo-server library.rs)). Cards
// mirror the slide-thumbnail visual language (black 16:9 preview +
// bottom-left label, see .ts-item-slide-thumb) so a segment reads as
// "a layer" the same way a slide does, per this tab's whole reason for
// existing: the output now composites slide/media/timer as real
// independent layers, so each gets its own top-level tab and its own
// Clear control (see clearOutputLayer('timer') in app.js).
let segmentList = [];
let segmentsUnread = false;   // the last read failed (said once, not every 15 s)

async function loadSegments() {
  try {
    const d = await fetchWithTimeout(`${SERVER}/api/segments`).then(kairoReply);
    segmentList = d.segments || [];
    segmentsUnread = false;
    // Every segment IS a timer item (see getTimerItem) — stamping this
    // here, not just lazily inside getTimerItem when Edit happens to be
    // opened, matters because loadSegments() itself runs again right
    // after every start/stop (see startSegmentNow), which used to wipe
    // out a .type set by an earlier getTimerItem call. themeForItem's
    // timer-specific fallback (resolving to 'timer-big' instead of
    // whatever verse/reference theme the output happens to be running)
    // depends on item.type === 'timer' being reliably true, not
    // something that silently reverts after the first start.
    segmentList.forEach(s => { s.type = 'timer'; s.title = s.name; });
    try { window.KairoServiceStrip?.segmentsChanged?.(segmentList); window.KairoShow?.segmentsChanged?.(); } catch (err) { debugLog('render-failed', { where: 'service-strip', msg: String((err && err.message) || err).slice(0, 200) }); }
  } catch (err) {
    console.warn('[Timer] Could not load segments:', err);
    // The parts already here stay: this runs every 15 s, and one slow answer must not empty the order of service.
    if (!segmentsUnread && typeof toast === 'function') toast('Could not reach Kairo server', 'error');
    segmentsUnread = true;
  }
}

function showTimerLibrary() {
  showCenterView('timer');
  loadSegments().then(renderTimerGrid);
  syncClockToggle();
}

// The Timer screen's content (segments, clock switch) without switching the centre view: for Director
// mode's dock, which shows the screen itself in its own area (the top-bar button does both).
function refreshTimerView() {
  loadSegments().then(renderTimerGrid);
  syncClockToggle();
}

function statusLabel(status) {
  return status === 'live' ? 'Live' : status === 'done' ? 'Done' : 'Not started';
}

// Persists a segment's countdown target (mode/endAtTime/durationSec) —
// used by the Timer section that now lives directly in Edit's item-mode
// header (see renderItemTimerControls in app.js), same PUT the "Quick
// edit" popover and its Set-end-time flow already use, so both surfaces
// read/write the exact same underlying trigger params.
async function updateSegmentParams(id, params, opts = {}) {
  await fetchWithTimeout(`${SERVER}/api/segments/${id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ params }),
  });
  // The Timer cards read the time from this segment and a running countdown from the server: a Full edit used
  // to save and then leave both as they were until the app restarted (owner, 2026-10-19). The cards repaint
  // now; a segment that is running and was re-timed starts again on its new time; a recolour just re-sends.
  const seg = segmentList.find(s => s.id === id);
  if (!seg) return;
  seg.trigger = seg.trigger || {};
  seg.trigger.params = { ...(seg.trigger.params || {}), ...params };
  renderTimerGrid();
  if (seg.status === 'live') {
    if (opts.retimed) { await startSegmentNow(seg); } else { resendLiveTimer(); }
  }
}

// Persists a timer item's scenes (its slide storyboard — see
// segments.js) — called from app.js whenever a slide's layers, duration,
// name, order, or count changes. Also refreshes the Timer grid's
// thumbnail and pushes a live update if this segment happens to be the
// one currently running, same "don't make the operator stop/restart to
// see it" rule everything else in Full-scale edit follows.
// `resend: false` — writeItemSlideStyleFromSynthetic's scene branch (app.js)
// saves via this same function but is itself immediately followed by
// scheduleItemStyleAutosave's own resendLiveForSlideStyleEdit call; without
// this flag a live-scene layer edit fired sendTimerSegment twice (150ms
// apart), visibly flashing the output back to scene 0 an extra time.
// How a segment's scenes share its countdown (segment.scenePace — see
// KairoMotion.sceneAt). A live countdown picks it up straight away; a
// slider drag is debounced so the output isn't re-sent on every step.
let scenePaceTimer = null;
function saveScenePace(item) {
  clearTimeout(scenePaceTimer);
  scenePaceTimer = setTimeout(() => {
    fetchWithTimeout(`${SERVER}/api/segments/${item.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scenePace: item.scenePace }),
    }).catch(() => {});   // problems.js reports a failed save (Save the timer)
    if (item.status === 'live') resendLiveTimer();
  }, 350);
}

function saveTimerScenes(item, opts) {
  fetchWithTimeout(`${SERVER}/api/segments/${item.id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scenes: item.scenes }),
  }).catch(() => {});   // problems.js reports a failed save (Save the timer)
  renderTimerGrid();
  if (!opts || opts.resend !== false) setTimeout(() => resendLiveTimer(), 150);
}

// Adapts a fetched segment into the shape openItemStyleEditor/slidesFor/
// themeForItem expect of a real item ({id, type, themeId, slideStyles,
// title}) — a LIVE reference into segmentList, not a copy, so Full-scale
// edit's in-place mutations (item.themeId = ...) land directly on the
// object saveService's timer-redirect (above) later reads back out of.
function getTimerItem(id) {
  const seg = segmentList.find(s => s.id === id);
  if (!seg) return null;
  seg.type = 'timer';
  seg.title = seg.name;
  if (seg.themeId === undefined) seg.themeId = null;
  if (seg.slideStyles === undefined) seg.slideStyles = {};
  return seg;
}

// Shared by the Start/Stop button and the thumbnail's double-click —
// "double-click to activate" is the same action as the button, just a
// second way to reach it, same as a slide's thumbnail-is-the-action
// convention elsewhere in this file. If no end time has ever been set,
// starting prompts for one on the spot instead of failing — the
// thumbnail is deliberately down to just a Start button now (everything
// else moved to right-click), so this is the one remaining path to set
// a time at all.
// A failure on this dblclick-direct path (no popover/inline-error surface to
// write into): briefly swap the card's own readout
// text instead, the one piece of UI already sitting right where the
// operator is looking. Truncated with the full message left in `title`
// (hover tooltip) — the readout is a small mono-font strip sized for
// "12:34"/"Ends 12:34", and a full server message like "That time has
// already passed today — pick a later time" wrapped across two cramped
// lines and blew past the card's edges when shown verbatim.
function flashCardError(seg, msg) {
  const readoutEl = document.getElementById(`timer-readout-${seg.id}`);
  if (!readoutEl) return;
  const prev = readoutEl.textContent;
  const short = msg.length > 22 ? msg.slice(0, 21) + '…' : msg;
  readoutEl.textContent = short;
  readoutEl.title = msg;
  readoutEl.style.color = '#ed1c24';
  setTimeout(() => {
    if (readoutEl.textContent === short) { readoutEl.textContent = prev; readoutEl.removeAttribute('title'); readoutEl.style.color = ''; }
  }, 2500);
}

// Director mode: a click puts the timer in Preview, Send (or a double-click) starts it.
// Returns true when Preview took it (or the time popover is open to set it).
function stageSegment(seg, anchorEl) {
  const dir = window.KairoVideoDirector;
  if (!dir || !dir.stageTimer || !dir.isShown() || seg.status === 'live') return false;
  if (!dir.layoutAllows('timer', 'pvw')) { flashCardError(seg, 'Not in this Look'); return true; }
  const p = seg.trigger?.params || {};
  const hasTarget = p.mode === 'duration' ? Number(p.durationSec) > 0 : !!p.endAtTime;
  if (!hasTarget) { openSegmentTimePopover(anchorEl, seg, { autoStart: true, stage: true }); return true; }
  const body = timerPreviewBody(seg);
  return !!(body && dir.stageTimer(seg, body));
}

async function toggleSegment(seg, anchorEl) {
  try {
    if (seg.status === 'live') {
      const r = await fetchWithTimeout(`${SERVER}/api/segments/${seg.id}/stop`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markDone: true }),
      });
      await loadSegments(); renderTimerGrid();   // the grid shows what the server has, stopped or not
      if (!r.ok) flashCardError(seg, 'Could not stop');
      return;
    }
    // A Look with no place for a countdown (a lower third) shows none, so none is started.
    if (window.KairoVideoDirector?.isShown?.() && !window.KairoVideoDirector.layoutAllows('timer', 'pgm')) { flashCardError(seg, 'Not in this Look'); return; }
    if (window.KairoVideoDirector?.isShown?.()) window.KairoVideoDirector.ensureLayer('timer');   // clicking turns the layer on
    const p = seg.trigger?.params || {};
    const hasTarget = p.mode === 'duration' ? Number(p.durationSec) > 0 : !!p.endAtTime;
    if (!hasTarget) {
      openSegmentTimePopover(anchorEl, seg, { autoStart: true });
      return;
    }
    // This path used to ignore startSegmentNow's return value entirely —
    // a rejection (e.g. an end time left over from earlier that's now in
    // the past) meant a dblclick that visibly did nothing, no different
    // from the toast()-swallowed silent failure below.
    const result = await startSegmentNow(seg);
    if (!result.ok) flashCardError(seg, result.error || 'Could not start');
  } catch (e) {
    flashCardError(seg, 'Could not reach server');
  }
}

// The one place a segment actually gets fired, called from BOTH
// toggleSegment's direct path (a time was already set) and
// openSegmentTimePopover's "Set & Start" path (the auto-prompt when it
// wasn't) — those used to duplicate this logic independently, which is
// exactly how the slide-layer send below went missing from one of the
// two paths and sat untested until a real end-to-end check caught it.
// Returns {ok, error} rather than a bare boolean — the actual reason
// (from the server's Triggers (kairo-server library.rs)'s validate(), e.g. "That time has already
// passed today") comes back to the caller to show.
// The segment being started: starting it stops the one before, and that one's "stopped" notice must not
// wipe the countdown this one is about to put on screen (it sometimes arrived after, so the timer never showed).
let startingSegId = null;
async function startSegmentNow(seg) {
  startingSegId = seg.id;
  let r, j;
  try {
    r = await fetchWithTimeout(`${SERVER}/api/segments/${seg.id}/start`, { method: 'POST' });
    j = await r.json();
  } catch (err) { startingSegId = null; throw err; }
  if (j.error) { startingSegId = null; return { ok: false, error: kairoErrorText(j, 'Could not start') }; }
  // The themed countdown goes to its OWN layer (#timer-layer), not the
  // slide layer — whatever scripture/lyrics are on screen stay put, and
  // Clear Timer removes just this. themeForItem's timer branch resolves a
  // countdown-shaped look even for an un-customised segment.
  await sendTimerSegment(seg);
  setTimeout(() => { if (startingSegId === seg.id) startingSegId = null; }, 1500);
  try { window.KairoVideoDirector?.timerStarted?.(seg); } catch (err) { debugLog('render-failed', { where: 'director-timer', msg: String((err && err.message) || err).slice(0, 200) }); }
  await loadSegments(); renderTimerGrid();
  return { ok: true };
}

// Paints the segment's timer theme onto the independent timer layer once,
// at Start. The per-second value then arrives via the stage-timer 'action'
// broadcast (display.html's handleActionBadge writes into
// [data-binding="timer"], which lives in that layer).
// opts.resend: an edit to the countdown already running (resendLiveTimer),
// which the outputs repaint in place instead of starting it over.
// What the outputs are sent to paint a segment's countdown (null when it has no theme to paint).
function timerSendBody(seg, opts = {}) {
  const p = seg.trigger?.params || {};
  // Fold this segment's warning/overtime colour choices onto every
  // Countdown-bound text layer so the output recolours through them as
  // the countdown runs down — every scene's own timer layer, not just
  // the single-theme case's one.
  const foldWarnColors = (layers) => {
    const tl = (layers || []).find(l => l.binding === 'timer');
    if (tl) {
      if (p.warnColor) tl.warnColor = p.warnColor;
      if (p.overtimeColor) tl.overtimeColor = p.overtimeColor;
    }
  };
  // Scenes (a storyboard — see segments.js) take over entirely when
  // present; themeId/slideStyles stay exactly as they always were for
  // the plain single-theme case, which is still how most segments work.
  // A timer plays slides (with their picture) once it has been given a design; with none it is the plain timer below.
  const scenes = (seg.scenes && seg.scenes.length)
    ? JSON.parse(JSON.stringify(seg.scenes))
    : null;
  let look = null;
  if (scenes) {
    scenes.forEach(sc => foldWarnColors(sc.layers));
  } else {
    let base = themeForItem(seg);
    // A segment with no theme, or a theme with no countdown in it (a verse or slide theme given to a segment, or one that was deleted) would send
    // nothing the output can show as a timer: the standard big countdown stands in, so a started timer always appears.
    if (!base || !(base.layers || []).some(l => l.binding === 'timer')) {
      const list = (typeof looks !== 'undefined' && Array.isArray(looks)) ? looks : [];
      const standard = list.find(l => l.id === 'timer-big');
      if (standard) base = segmentDefaultLook(seg, standard);
    }
    if (!base) return null;
    look = JSON.parse(JSON.stringify(base));
    // A timer with no theme or design of its own is the plain one: its time on black, not the brand gradient or a colour per card.
    if (!seg.themeId) look.layers = (look.layers || []).map(l => (l.type === 'background' && (l.role === 'backdrop' || !l.pos))
      ? { ...l, fill: 'solid', src: undefined, gradientStops: undefined, color: '#000000', color2: '#000000', opacity: 100 } : l);
    foldWarnColors(look.layers);
    // The canvas size this timer was given in its editor, if any (see renderCanvasSize).
    const cs = seg.slideStyles?.[0]?.__canvasSize;
    if (cs && cs.w > 0 && cs.h > 0) look.canvasSize = { w: cs.w, h: cs.h };
  }
  return {
    look,
    scenes,
    pace: scenes ? (seg.scenePace || null) : null,
    style: seg.slideStyles?.[0] || {},
    label: seg.name || 'Timer',
    timerText: opts.timerText || timerStartText(seg),   // what it shows until its first tick
    resend: !!opts.resend,
  };
}
// The value a countdown that is not running yet would start from: its length, or the time left until its end time.
function timerStartText(seg) {
  const p = seg.trigger?.params || {};
  let sec = 0;
  if (p.mode === 'duration') sec = Number(p.durationSec) || 0;
  else if (p.endAtTime) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(p.endAtTime);
    if (m) { const t = new Date(); t.setHours(Number(m[1]), Number(m[2]), 0, 0); sec = Math.max(0, Math.round((t - Date.now()) / 1000)); }
  }
  const h = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60;
  return h ? `${h}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
}
// The message Director mode's Preview draws for a timer that is staged, not started.
function timerPreviewBody(seg) {
  const body = timerSendBody(seg, { timerText: timerStartText(seg) });
  return body ? { type: 'timer-slide', target: 'viewer', ...body } : null;
}
async function sendTimerSegment(seg, opts = {}) {
  const body = timerSendBody(seg, opts);
  if (!body) return;
  try {
    await fetchWithTimeout(`${SERVER}/api/service/send-timer`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    if (typeof toast === 'function') toast('Could not send timer to output: ' + err.message, 'error');
  }
}

// resolveFlexibleTime — "Ends at" used to require strict 24-hour HH:MM;
// see src/layer_geometry.js for the shared, relaxed parser (loaded via
// index.html before this script; resolved via normal scope lookup out
// of this file's enclosing IIFE). Was a byte-identical copy-paste shared
// with app.js's own Quick-edit popover.

// Times are shown the way this computer shows them (12- or 24-hour, from its own settings) everywhere the
// Timer talks about the clock; what is saved stays HH:MM (24-hour).
const clock12 = (() => { try { return new Intl.DateTimeFormat([], { hour: 'numeric' }).resolvedOptions().hour12 !== false; } catch { return true; } })();
const fmtClock = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtHHMM = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
  if (!m) return hhmm || '';
  const d = new Date(); d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  return fmtClock(d);
};

// Set (or change) a segment's end time — the only control that used to
// live directly on the card face and now lives behind right-click /
// the auto-prompt in toggleSegment above.
