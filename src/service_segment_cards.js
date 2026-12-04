'use strict';

// ── The order of service, run from the strip on every tab (service_strip.js) ────────────────────
// Starting a segment always goes through startSegmentNow: the same countdown, theme and layer as clicking its card.
const bySegmentOrder = (a, b) => (a.order || 0) - (b.order || 0);
async function planStart(segId) {
  const seg = segmentList.find(s => s.id === segId);
  if (!seg) return { ok: false, error: 'No such segment' };
  const p = seg.trigger?.params || {};
  if (!(p.mode === 'duration' ? Number(p.durationSec) > 0 : !!p.endAtTime)) return { ok: false, error: 'Set a length for this segment first', needsLength: true };
  try { return await startSegmentNow(seg); } catch (err) { debugLog('segment-start-failed', { msg: String((err && err.message) || err).slice(0, 200) }); return { ok: false, error: 'Could not reach server' }; }
}
// Next: the segment after the live one starts (which finishes the live one, with its real length recorded);
// with none left, the live one is finished.
async function planNext() {
  await loadSegments();
  const sorted = [...segmentList].filter(s => s.included !== false || s.status === 'live').sort(bySegmentOrder);
  const liveAt = sorted.findIndex(s => s.status === 'live');
  const next = sorted.slice(liveAt + 1).find(s => s.status === 'pending');
  if (next) return planStart(next.id);
  if (liveAt < 0) return { ok: false, error: 'Nothing left in the order of service' };
  try {
    await fetchWithTimeout(`${SERVER}/api/segments/${sorted[liveAt].id}/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markDone: true }) });
    await loadSegments(); renderTimerGrid();
    return { ok: true, ended: true };
  } catch { return { ok: false, error: 'Could not reach server' }; }
}
async function planExtend(seconds) {
  const live = segmentList.find(s => s.status === 'live');
  if (!live) return { ok: false, error: 'Nothing is running' };
  try {
    const r = await fetchWithTimeout(`${SERVER}/api/segments/${live.id}/extend`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seconds }) });
    const j = await r.json();
    await loadSegments();
    return j.error ? { ok: false, error: kairoErrorText(j, 'Could not extend it') } : { ok: true };
  } catch { return { ok: false, error: 'Could not reach server' }; }
}

function openSegmentTimePopover(anchor, seg, { autoStart, stage } = {}) {
  if (typeof openPopover !== 'function' || !anchor) return;
  openPopover(anchor, (pop) => {
    const params = seg.trigger?.params || {};
    // Two ways to set the target, chosen with the chips below:
    //  • "Ends at" — a clock time (HH:MM). Matches how a service is
    //    planned ("done by 11:45") but is rejected the moment that time
    //    already reads as past — an evening rehearsal, a quick 5-min
    //    test — which came across as "can't set the time" with no way
    //    through.
    //  • "Run for" — a length in minutes, resolved against the clock at
    //    Start (the server's Triggers (kairo-server library.rs) resolveEndAt, mode:'duration'). Always
    //    takes, so it's the one that unblocks a fast test.
    let mode = params.mode === 'duration' ? 'duration' : 'endAt';

    // No name line: the card being edited is outlined behind it, and the toggle leads (owner, 2026-10-19).
    pop.setAttribute('aria-label', `Set the time for ${seg.name}`);

    // makeChips is a top-level fn in app.js — both scripts share the page,
    // and this handler only runs on user interaction, long after parse.
    pop.appendChild(makeChips([
      { label: 'Ends at',  value: 'endAt' },
      { label: 'Run for',  value: 'duration' },
    ], mode, (v) => { mode = v; renderField(); }));

    const fieldWrap = document.createElement('div');
    fieldWrap.style.marginTop = '6px';
    pop.appendChild(fieldWrap);

    const err = document.createElement('div');
    err.style.cssText = 'color:var(--red);font-size:11px;margin-top:6px;display:none;';
    pop.appendChild(err);
    const showErr = (msg) => { err.textContent = msg; err.style.display = ''; };

    const submitBtn = document.createElement('button');
    submitBtn.className = 'modal-btn primary';
    submitBtn.style.cssText = 'width:100%;justify-content:center;margin-top:8px;';
    submitBtn.textContent = autoStart && !stage ? 'Set & Start' : 'Set time';
    pop.appendChild(submitBtn);

    // Set by renderField() to a fn returning the {params} to PUT, or null
    // after calling showErr() — keeps validation next to the field it
    // belongs to as the mode flips.
    let readParams = () => null;

    function renderField() {
      fieldWrap.innerHTML = '';
      err.style.display = 'none';
      // A plain text input, never <input type="time"/"number"> — WebKit in
      // Tauri's webview can report an empty .value for a filled-looking
      // native time control until every sub-field is confirmed, which
      // silently defeated this popover on a real launch once. Our own
      // formatting/validation sidesteps the whole class of bug.
      let extra = null;   // a line under the field
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.inputMode = 'numeric';
      inp.className = 'setting-input';
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitBtn.click(); });

      if (mode === 'duration') {
        inp.placeholder = 'Minutes';
        inp.maxLength = 4;
        inp.value = params.durationSec ? String(Math.round(params.durationSec / 60)) : '';
        const endsNote = document.createElement('div');
        endsNote.className = 'svc-popover-hint';
        endsNote.style.cssText = 'margin:2px 0 6px;min-height:15px;';
        const showEnd = () => { const n = parseInt(inp.value, 10); endsNote.textContent = n > 0 ? `Ends at ${fmtClock(new Date(Date.now() + n * 60000))} if started now` : ''; };
        inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 4); showEnd(); });
        requestAnimationFrame(showEnd);
        extra = endsNote;
        readParams = () => {
          const n = parseInt(inp.value, 10);
          if (!(n > 0)) { showErr('Enter a number of minutes, e.g. 15'); return null; }
          return { mode: 'duration', durationSec: n * 60 };
        };
      } else {
        inp.placeholder = clock12 ? 'e.g. 11:45 AM' : 'e.g. 11:45';
        inp.maxLength = 8;
        // Starts on the time it is now (or the saved time), so there is something to adjust, not a blank to fill.
        inp.value = params.endAtTime ? fmtHHMM(params.endAtTime) : fmtClock(new Date());
        inp.addEventListener('input', () => {
          // Only auto-format (digits-only, auto-insert the colon) while
          // it's STILL plain digits — the moment a space or an am/pm
          // letter shows up, leave the rest of what's typed alone rather
          // than fight a digit-only formatter that has no idea what to
          // do with letters.
          if (/^[0-9:]*$/.test(inp.value)) {
            const d = inp.value.replace(/\D/g, '').slice(0, 4);
            inp.value = d.length > 2 ? `${d.slice(0, 2)}:${d.slice(2)}` : d;
          }
        });
        // Says how the time was read and whether it is still ahead, as it is typed.
        const when = (resolved) => { const [h, m] = resolved.split(':').map(Number); const t = new Date(); t.setHours(h, m, 0, 0); return t; };
        const status = document.createElement('div');
        status.className = 'svc-popover-hint';
        status.style.cssText = 'margin:2px 0 6px;min-height:15px;';
        let edited = false;
        const check = () => {
          const now = new Date();
          status.style.color = '';
          if (!edited) { status.textContent = `Now ${fmtClock(now)} · ${clock12 ? '12' : '24'}-hour device clock`; return; }
          const r = resolveFlexibleTime(inp.value);
          if (!r) { status.textContent = clock12 ? 'Use a time like 11:45 AM.' : 'Use a time like 11:45.'; return; }
          const t = when(r); const diff = t - now;
          if (diff <= 0) { status.textContent = `${fmtClock(t)} has already passed (it is ${fmtClock(now)}).`; status.style.color = 'var(--red)'; return; }
          const mins = Math.round(diff / 60000);
          status.textContent = `Ends in ${mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`}, at ${fmtClock(t)}.`;
        };
        inp.addEventListener('input', () => { edited = true; err.style.display = 'none'; check(); });
        readParams = () => {
          const resolved = resolveFlexibleTime(inp.value);
          if (!resolved) { showErr(clock12 ? 'Enter a time like 11:45 AM' : 'Enter a time like 11:45'); return null; }
          const t = when(resolved);
          if (t <= new Date()) { showErr('Pick a later time, or use "Run for".'); return null; }
          return { mode: 'endAt', endAtTime: resolved };
        };
        // The one line of words sits above the field, the button below it (owner, 2026-10-19: a lot of text).
        fieldWrap.append(status, inp);
        check();
        requestAnimationFrame(() => { inp.focus(); inp.select(); });
        return;
      }
      if (extra) fieldWrap.appendChild(extra);
      fieldWrap.appendChild(inp);
      requestAnimationFrame(() => inp.focus());
    }
    renderField();

    submitBtn.addEventListener('click', async () => {
      const p = readParams();
      if (!p) return;
      submitBtn.disabled = true;
      try {
        await fetchWithTimeout(`${SERVER}/api/segments/${seg.id}`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ params: p }),
        });
        // Mirror onto the in-memory seg so startSegmentNow (which fires a
        // bare POST /start with no body) validates against the value we
        // just saved, not a stale one.
        seg.trigger = seg.trigger || {};
        seg.trigger.params = { ...seg.trigger.params, ...p };
        if (autoStart && stage) {
          const body = timerPreviewBody(seg);
          if (body && window.KairoVideoDirector?.stageTimer) window.KairoVideoDirector.stageTimer(seg, body);
        } else if (autoStart) {
          const result = await startSegmentNow(seg);
          if (!result.ok) { showErr(result.error || 'Could not start'); submitBtn.disabled = false; return; }
        }
        closePopover();
        await loadSegments(); renderTimerGrid();
      } catch (e) {
        // A network/timeout failure here used to reject silently (an
        // unhandled promise rejection with no visible trace) — the same
        // "the button just does nothing" symptom, from a different cause.
        showErr('Could not reach the server — ' + (e?.message || 'try again'));
        submitBtn.disabled = false;
      }
    });
  });
}

// Rename-in-place — a real prompt()/confirm() isn't reliable inside the
// Tauri webview (same reason confirmDialog exists for confirms), so
// this swaps the label for a text input rather than using one.
function startSegmentRename(label, seg) {
  const input = document.createElement('input');
  input.type = 'text';
  input.value = seg.name;
  input.className = 'timer-card-rename-input';
  input.style.cssText = 'width:90%;font-size:12px;font-weight:700;background:var(--bg-input);border:1px solid var(--blue);border-radius:4px;padding:1px 4px;color:var(--text);';
  const commit = async () => {
    const name = input.value.trim() || seg.name;
    await fetchWithTimeout(`${SERVER}/api/segments/${seg.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
    });
    await loadSegments(); renderTimerGrid();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
    if (e.key === 'Escape') { input.value = seg.name; input.blur(); }
  });
  input.addEventListener('blur', commit, { once: true });
  label.replaceWith(input);
  input.focus(); input.select();
}

// The card is just the thumbnail — double-click is the action (same "the
// thumbnail IS the button" cue as a Slides card), so a separate Start/Stop
// button underneath was one more thing on the face for no real gain.
// Everything else (quick-edit the time, rename, full edit, duplicate,
// delete) lives behind right-click.
// A card's background is painted once the card is on screen with a size,
// and again if its size changes: painted while the card was being built
// (not on the page yet, or the Timer view hidden), its text was sized to a
// 640 px guess — "TO" filled the Preservice card. Only the cards on screen
// now are watched (forgetCardPaints when the grid is rebuilt).
const cardPaints = new Map();   // card background → { paint, width }
const cardSizes = window.ResizeObserver ? new ResizeObserver(entries => {
  for (const { target } of entries) {
    const c = cardPaints.get(target);
    if (!c || !target.clientWidth || Math.abs(target.clientWidth - c.width) < 2) continue;
    c.width = target.clientWidth;
    c.paint();
  }
}) : null;
function paintCardWhenSized(host, paint) {
  if (!cardSizes) { paint(); return; }
  cardPaints.set(host, { paint, width: 0 });
  cardSizes.observe(host);
}
function forgetCardPaints() {
  cardPaints.forEach((_, host) => cardSizes.unobserve(host));
  cardPaints.clear();
}

function buildSegmentCard(seg) {
  const card = document.createElement('div');
  card.className = 'timer-card' + (seg.status === 'live' ? ' is-live' : seg.status === 'done' ? ' is-done' : '');
  card.dataset.id = seg.id;

  const preview = document.createElement('div');
  preview.className = 'timer-card-preview' + (seg.status !== 'live' ? ' is-pending' : '');
  preview.id = `timer-preview-${seg.id}`;
  preview.title = (seg.status === 'live' ? 'Double-click to stop' : window.KairoVideoDirector?.isShown?.() ? 'Click for Preview · double-click to start' : 'Double-click to start') + ' · right-click for more';

  // The card used to be a plain black box regardless of what theme/
  // background media the segment actually carries — same idea as
  // Slides' own slide thumbnails (paintLookLayers), just painted behind
  // the status/readout/label overlays below instead of standing alone.
  const bg = document.createElement('div');
  bg.className = 'timer-card-bg';
  preview.appendChild(bg);
  // Scenes (a storyboard, see segments.js) replace the single-theme case
  // entirely — the thumbnail shows scene 0's own frame instead of
  // whatever themeForItem would otherwise fall back to (there's no real
  // themeId to resolve once a segment has scenes).
  const theme = (seg.scenes && seg.scenes.length) ? { layers: seg.scenes[0].layers || [] } : themeForItem(seg);
  // A plain timer is black with the time in the middle: legible at a glance. A segment with a design of its own (the
  // Preservice ones, with their scenes) keeps its thumbnail, with the time as a small chip at the bottom.
  const designed = !!(seg.scenes && seg.scenes.length);
  // A timer with no design of its own is a plain card, black with its time large in the middle: a timer is read from a
  // distance (monitors) more often than it is looked at as a design. Preservice starts with a template; any timer given one
  // shows it.
  if (designed) {
    preview.classList.add('is-designed');
    // A slide with its own countdown (not a turned or cropped ghost one) shows it, so the card matches the slide.
    const own = (theme?.layers || []).some(l => l.binding === 'timer' && l.visible !== false && !l.decor && !l.rotation);
    if (own) preview.classList.add('has-own-timer');
    if (theme) paintCardWhenSized(bg, () => paintLookLayers(bg, theme, seg.slideStyles?.[0] || {}, { timerText: own ? timerStartText(seg) : '' }));
  }

  const status = document.createElement('span');
  status.className = 'timer-card-status' + (seg.status === 'live' ? ' is-live' : '');
  status.textContent = statusLabel(seg.status);
  preview.appendChild(status);
  // A worker PC's newer version of this segment, or a slot it filled in: one tap opens Settings → Linked PCs at it.
  if (seg.link && (seg.link.newer > 0 || seg.link.ready || seg.link.differs)) {
    const flag = document.createElement('button');
    flag.type = 'button';
    flag.className = 'timer-card-link' + (seg.link.newer > 0 || !seg.link.ready ? '' : ' is-ready');
    flag.textContent = seg.link.newer > 0 ? 'Newer version' : seg.link.ready ? `Ready · ${seg.link.ready}` : 'Differs from director';
    flag.addEventListener('click', (e) => {
      e.stopPropagation();
      document.getElementById('settings-modal')?.classList.remove('hidden');
      if (typeof showSettingsPane === 'function') showSettingsPane('linked');
      window.KairoLink?.open?.(seg.id);
    });
    flag.addEventListener('dblclick', (e) => e.stopPropagation());
    preview.appendChild(flag);
  }

  const readout = document.createElement('div');
  readout.className = 'timer-card-readout';
  readout.id = `timer-readout-${seg.id}`;
  readout.textContent = seg.status === 'live'
    ? '…'
    : (() => {
        const p = seg.trigger?.params || {};
        if (p.mode === 'duration' && Number(p.durationSec) > 0) return formatTime(Number(p.durationSec));
        if (p.endAtTime) {
          // Set by an end time: the time left until then.
          const at = window.KairoServicePlan?.clockToMs(p.endAtTime, Date.now());
          return at != null && at > Date.now() ? formatTime((at - Date.now()) / 1000) : '0:00';
        }
        return '0:00';
      })();
  const label = document.createElement('div');
  label.className = 'timer-card-label';
  label.textContent = seg.name;
  // Name and time share the bottom row, so a narrow card shortens the name
  // instead of laying one chip over the other.
  const foot = document.createElement('div');
  foot.className = 'timer-card-foot';
  if (designed) { foot.append(label, readout); preview.appendChild(foot); }
  else { foot.append(label); preview.append(readout, foot); }   // the timer in the middle, the name small at the bottom

  preview.addEventListener('click', () => { stageSegment(seg, preview); });
  preview.addEventListener('dblclick', () => toggleSegment(seg, preview));
  preview.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openContextMenu(e.clientX, e.clientY, [
      [
        // "Quick edit" (just the end time — the one thing you'd touch
        // between services) vs. "Edit" (the real Full-scale/Theme Studio
        // editor for font, color, position, background media, etc.) —
        // matches the "quick" vs. "full" framing the rest of the Timer UI
        // uses rather than a raw "Set end time…" verb.
        { label: 'Quick edit', onClick: () => openSegmentTimePopover(preview, seg) },
        { label: 'Rename', onClick: () => startSegmentRename(label, seg) },
        { label: 'Edit', onClick: () => window.KairoItemStyleEditor?.open?.(seg.id, 0) },
        { label: 'Duplicate', onClick: () => duplicateSegment(seg) },
      ],
      [{ label: 'Delete', danger: true, onClick: () => {
        confirmDeletePopover(preview, `Delete "${seg.name}"?`, async () => {
          await fetchWithTimeout(`${SERVER}/api/segments/${seg.id}`, { method: 'DELETE' });
          await loadSegments(); renderTimerGrid();
        });
      } }],
    ]);
  });
  card.appendChild(preview);

  return card;
}

// "Preset timers, but the user can copy or make more" — the seeded
// defaults (Preservice/Prayer/Worship/…) stay fixed and fully editable in
// place, but if an operator needs a second one (two prayer slots in one
// service, say) this clones the theme/styling/time instead of starting
// from '+ Add Segment's blank slate. Live/done status is intentionally
// NOT copied — a duplicate always starts pending, even if the original
// is currently running.
async function duplicateSegment(seg) {
  const r = await fetchWithTimeout(`${SERVER}/api/segments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: `${seg.name} copy`, themeId: seg.themeId, slideStyles: seg.slideStyles }),
  });
  const j = await r.json();
  const newSeg = j.segment;
  if (newSeg && seg.trigger?.params && Object.keys(seg.trigger.params).length) {
    await fetchWithTimeout(`${SERVER}/api/segments/${newSeg.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ params: seg.trigger.params }),
    });
  }
  await loadSegments(); renderTimerGrid();
}

// Reordering isn't exposed in the card UI right now (kept intentionally
// minimal — see toggleSegment above) but the backend route
// (/api/segments/reorder, the server's Segments (kairo-server library.rs)) is still there if a
// drag-to-reorder UI gets added later.

function renderTimerGrid() {
  const grid = document.getElementById('timer-grid');
  if (!grid) return;
  grid.innerHTML = '';
  forgetCardPaints();
  if (!segmentList.length) {
    grid.innerHTML = '<div class="svc-empty">No segments yet. Use "+ Add Segment" above.</div>';
    return;
  }
  segmentList.slice().sort((a, b) => a.order - b.order).forEach(seg => grid.appendChild(buildSegmentCard(seg)));
  window.KairoVideoDirector?.markStaged?.();   // the staged timer's outline survives a redraw
}

document.getElementById('segment-add-btn')?.addEventListener('click', async () => {
  await fetchWithTimeout(`${SERVER}/api/segments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'New Segment' }),
  });
  await loadSegments(); renderTimerGrid();
});

// ── Live clock toggle ────────────────────────────────────────────────
// Independent of any segment — the clock has its own badge on the
// output (#clock-badge in display.html) and can be on at the same time
// as a segment's countdown.
let clockTriggerId = null;
async function ensureClockTrigger() {
  if (clockTriggerId) return clockTriggerId;
  const r = await fetchWithTimeout(`${SERVER}/api/triggers`);
  const j = await r.json();
  let clock = (j.triggers || []).find(t => t.typeId === 'clock-message');
  if (!clock) {
    const r2 = await fetchWithTimeout(`${SERVER}/api/triggers`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ typeId: 'clock-message', label: 'System Clock' }),
    });
    clock = (await r2.json()).trigger;
  }
  clockTriggerId = clock?.id || null;
  return clockTriggerId;
}
// The Live clock is always on: it is the device's own clock, shown in the output's corner badge and what the order
// of service runs by. (It used to be a checkbox in the Timer tab, off until switched on; owner, 2026-11-10: it should
// be on permanently.) A server restart drops the trigger's interval, so it is fired again here on every load.
async function syncClockToggle() {
  try {
    const id = await ensureClockTrigger();
    if (id) await fetchWithTimeout(`${SERVER}/api/triggers/${id}/fire`, { method: 'POST' });
  } catch (err) { debugLog('clock-trigger-failed', { msg: String((err && err.message) || err).slice(0, 200) }); }   // tried again on the next load
}

// Called from app.js's WS switch via window.KairoService.onTimerAction/
// onClockAction (see registerActionHandler wiring in app.js) — updates
// just the live card's readout in place rather than re-fetching and
// re-rendering the whole grid every second.
// The latest countdown tick, for a resent countdown (onTimerSlide).
let lastPreviewTick = null;
let stripTickFailed = false;   // { remainingMs, totalMs, text, at }
function onTimerAction(msg) {
  const { remainingMs, cleared, totalMs } = msg.payload || {};
  try { window.KairoServiceStrip?.tick?.(msg); } catch (err) { if (!stripTickFailed) { stripTickFailed = true; debugLog('render-failed', { where: 'service-strip-tick', msg: String((err && err.message) || err).slice(0, 200) }); } }   // once, not every second
  lastPreviewTick = !cleared && typeof totalMs === 'number' && totalMs > 0
    ? { remainingMs, totalMs, text: (remainingMs < 0 ? '+' : '') + formatTime(Math.abs(remainingMs) / 1000), at: Date.now() } : null;

  // Past zero the countdown stays up and counts upward ("+0:07", in the overtime colour) until it is stopped,
  // on the real outputs and in this preview of them: time being over is shown, not hidden.
  if (!cleared) {
    // Tick the Monitoring panel's timer layer regardless of which view the
    // operator is on — segmentList is only loaded when the Timer view has
    // been opened, but the countdown must keep updating everywhere.
    const ot = remainingMs < 0, wn = !ot && remainingMs <= 60000;
    const f = (ot ? '+' : '') + formatTime(Math.abs(remainingMs) / 1000);
    // Output Looks — Timer layer parity for NDI/Syphon (native, non-
    // webview senders — see app.js's wireNdiBridge for why this crosses
    // into app.js's own closure via an exposed hook instead of a direct
    // call). Runs every tick (same per-second granularity already used
    // for the visible UI updates right below) — cheap on the Rust side,
    // just a string + text re-render, no per-tick decode/composite cost.
    window.KairoNativeOutputs?.pushTimer(f);
    window.KairoMotion?.tick(document, { remainingMs, totalMs, cleared });
    document.querySelectorAll('#slide-preview-timer [data-binding="timer"]').forEach(el => {
      el.textContent = f;
      el.classList.toggle('is-overtime', ot);
      el.classList.toggle('is-warning', wn);
      const base = el.dataset.baseColor;
      if (base) el.style.color = ot ? (el.dataset.overtimeColor || '#ed1c24')
        : wn ? (el.dataset.warnColor || '#e8a64a') : base;
    });
    // Individual hour/minute/second parts — same idea as display.html's
    // timeParts, mirrored here so this preview keeps pace with the real
    // output instead of sitting frozen on its initial "00" placeholder.
    const absSec = Math.max(0, Math.ceil(Math.abs(remainingMs) / 1000));
    const parts = {
      h: String(Math.floor(absSec / 3600)).padStart(2, '0'),
      m: String(Math.floor((absSec % 3600) / 60)).padStart(2, '0'),
      s: String(absSec % 60).padStart(2, '0'),
    };
    ['h', 'm', 's'].forEach(k => {
      document.querySelectorAll(`#slide-preview-timer [data-binding="timer-${k}"]`).forEach(el => {
        el.textContent = parts[k];
        el.classList.toggle('is-overtime', ot);
        el.classList.toggle('is-warning', wn);
        const base = el.dataset.baseColor;
        if (base) el.style.color = ot ? (el.dataset.overtimeColor || '#ed1c24')
          : wn ? (el.dataset.warnColor || '#e8a64a') : base;
      });
    });
    // "{timer}" inline-copy substitution — same idea as display.html's
    // own [data-timer-template] tick loop, so the operator's own preview
    // shows the live sentence too, not just the real output.
    document.querySelectorAll('#slide-preview-timer [data-timer-template]').forEach(el => {
      el.textContent = el.dataset.timerTemplate.replace('{timer}', f);
    });
    // Scene switch — see previewTimerScenes' own comment above. Runs
    // even past zero (no !overtime guard, unlike the real output's own
    // whole-countdown Image Cycle spacing) since a segment stays live
    // and counting up in overtime rather than ending outright, and the
    // last scene should still be the one showing throughout that.
    if (previewTimerScenes && previewTimerScenes.length && typeof totalMs === 'number' && totalMs > 0) {
      const elapsed = Math.max(0, totalMs - remainingMs);
      const { index, slot } = previewActiveSceneForElapsed(elapsed, totalMs);
      const showing = slot ?? index;
      if (index !== previewActiveSceneIndex || showing !== previewActiveSceneSlot) {
        previewActiveSceneIndex = index;
        previewActiveSceneSlot = showing;
        const host = document.getElementById('slide-preview-timer');
        const scene = previewTimerScenes[index];
        if (host && scene) {
          paintLookLayers(host, { layers: scene.layers || [] }, {}, { timerText: f }, { motion: 'live', builds: true });
        }
      }
    }
  } else {
    // The stop notice of the segment before one that is starting must not blank the new one's preview.
    const starting = startingSegId && segmentList.find(s => s.id === startingSegId);
    const otherLive = (starting && starting.triggerId !== msg.triggerId) || segmentList.some(s => s.status === 'live' && s.triggerId !== msg.triggerId);
    if (!otherLive) {
      onTimerSlide({ clear: true });
      window.KairoNativeOutputs?.pushTimer('');
    }
  }

  const seg = segmentList.find(s => s.triggerId === msg.triggerId);
  if (!seg) return;
  const readoutEl = document.getElementById(`timer-readout-${seg.id}`);
  const previewEl = document.getElementById(`timer-preview-${seg.id}`);
  if (cleared) {
    // An explicit stop (Stop button, Clear Timer, or another segment
    // starting) — reconcile segments.js's stored status so it doesn't
    // stay stuck on "live" with nothing actually counting anymore.
    // Reaching zero on its own no longer counts as "cleared" — the
    // timer runs into overtime instead of ending, so only a real stop
    // reconciles status now.
    // A refused or unanswered request is reported by the app's request watcher (problems.js);
    // here the timer grid is drawn again from what the server really has, so a stop that didn't
    // happen doesn't leave the card looking stopped.
    const resync = () => loadSegments().then(renderTimerGrid);
    if (seg.status === 'live') {
      fetchWithTimeout(`${SERVER}/api/segments/${seg.id}/stop`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markDone: true }),
      }).then((r) => { if (!r.ok) flashCardError(seg, 'Could not stop'); }, () => flashCardError(seg, 'Could not reach server'))
        .then(resync);
    }
    // Belt-and-suspenders: also tell the real output to drop the timer
    // layer, in case this 'cleared' came from the segment itself rather
    // than a Clear-Timer press (which the server already routes).
    if (startingSegId && startingSegId !== seg.id) return;   // another segment is taking the screen
    // Only when nothing else is running: a segment that was stopped because the next one started must not
    // wipe the next one's countdown (every open window gets this notice, so the check asks the server).
    fetchWithTimeout(`${SERVER}/api/segments`).then(r => r.json()).then(j => {
      if ((j.segments || j).some(x => x.status === 'live')) return null;
      return fetchWithTimeout(`${SERVER}/api/service/send-timer`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clear: true }),
      });
    }).then((r) => { if (r && !r.ok) return resync(); }, () => resync());
    return;
  }
  const overtime = remainingMs < 0;
  const warning = !overtime && remainingMs <= 60000;
  previewEl?.classList.toggle('is-overtime', overtime);
  previewEl?.classList.toggle('is-warning', warning);
  if (readoutEl) readoutEl.textContent = (overtime ? '+' : '') + formatTime(Math.abs(remainingMs) / 1000);
}

// The Monitor's Main preview: shown again after the grid, or resized with
// the sidebar, its slide and countdown layers are painted again at its new
// size (see repaintAtHostWidth).
const slidePreviewBox = document.getElementById('slide-preview');
if (slidePreviewBox && window.ResizeObserver) {
  new ResizeObserver(() => {
    repaintAtHostWidth(document.getElementById('slide-preview-themed'));
    repaintAtHostWidth(document.getElementById('slide-preview-timer'), lastPreviewTick ? { timerText: lastPreviewTick.text } : {});
  }).observe(slidePreviewBox);
}

// Scenes (segment.scenes — a storyboard, see segments.js) live-switch in
// this preview too, not just the real output (display.html) — a scene
// change is a completely different slide, not a minor background
// variation, so the operator needs to actually see the show progress in
// their own monitor to know it's working, not just trust that it's
// happening somewhere else. Mirrors display.html's timerScenes/
// activeSceneIndex/activeSceneForElapsed exactly.
let previewTimerScenes = null;
let previewActiveSceneIndex = -1;
let previewTimerPace = null;       // segment.scenePace — see display.html's timerScenePace
let previewActiveSceneSlot = -1;
function previewActiveSceneForElapsed(elapsedMs, totalMs) {
  return window.KairoMotion.sceneAt(previewTimerScenes || [], previewTimerPace, elapsedMs, totalMs);
}

// A segment went live (or was cleared) — render its full theme into the
// Monitoring panel's timer layer, exactly as the real output does.
function onTimerSlide(msg) {
  const host = document.getElementById('slide-preview-timer');
  if (!host) return;
  const plain = document.querySelector('#slide-preview .live-screen-inner');
  const themed = document.getElementById('slide-preview-themed');
  const media = document.getElementById('slide-preview-media');
  previewTimerScenes = msg.scenes && msg.scenes.length ? msg.scenes : null;
  previewTimerPace = msg.pace || null;
  // A resent countdown (an edit while it runs) carries on from the slide
  // and time it's at — see display.html's matching 'timer-slide' branch.
  const t = msg.resend && previewTimerScenes && lastPreviewTick && Date.now() - lastPreviewTick.at < 3000 ? lastPreviewTick : null;
  const at = t ? previewActiveSceneForElapsed(Math.max(0, t.totalMs - t.remainingMs), t.totalMs) : { index: 0, slot: 0 };
  previewActiveSceneIndex = at.index;
  previewActiveSceneSlot = at.slot ?? at.index;
  const look = msg.look || (msg.scenes && msg.scenes[at.index] ? { layers: msg.scenes[at.index].layers || [], ...(msg.scenes[at.index].canvasSize ? { canvasSize: msg.scenes[at.index].canvasSize } : {}) } : null);
  if (msg.clear || !look) {
    previewTimerScenes = null;
    previewActiveSceneIndex = -1;
    host.innerHTML = '';
    host.classList.add('hidden');
    // Bring back whatever the slide layer was showing under the timer.
    const somethingElse = (themed && !themed.classList.contains('hidden'))
      || (media && !media.classList.contains('hidden'));
    if (!somethingElse) plain?.classList.remove('hidden');
    return;
  }
  host.innerHTML = '';
  host.classList.remove('hidden');
  // A themed timer with a solid background reads as "on screen" — don't
  // let the empty-preview placeholder show through beneath it.
  plain?.classList.add('hidden');
  paintLookLayers(host, look, msg.style || {}, {
    verseText: '', referenceText: '', translatedText: '', timerText: t ? t.text : (msg.timerText || '0:00'),
  }, { motion: 'live', builds: !t });
}
function onClockAction() { /* clock has no in-tab readout to update yet — the output badge is the source of truth */ }
