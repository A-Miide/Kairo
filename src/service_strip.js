// KAIRO — the order of service on every tab.
//
// A small strip in the left column (it is there on Bible, Slides, Timer, wherever the operator is): before the
// service, Start service; then the segment running and its countdown; in its last half minute "Time to move on" with
// the next one's button; over its time, red overtime with Start <next> and +5 min, and when the service now ends.
// Nothing moves on by itself unless Auto-Start is on. Click the strip for the whole plan. The order of service editor
// (the Timer tab's Order of service button, or Edit here) sets the start time and each segment's length.
// The arithmetic is service_plan.js; starting and stopping segments is service.js (the same countdown as a card).
'use strict';

(function () {
  const SP = window.KairoServicePlan;
  if (!SP) return;
  const SERVER = `${location.protocol}//${location.host}`;
  const $ = (id) => document.getElementById(id);
  const svc = () => window.KairoService;
  // Small inline icons (Kairo has no icon font).
  const SVG = (d, extra = '') => `<svg class="svp-svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${d}</svg>`;
  const ICON = {
    clock: SVG('<circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/>'),
    over: SVG('<circle cx="12" cy="12" r="9"/><line x1="12" y1="7" x2="12" y2="13"/><circle cx="12" cy="16.5" r="0.6" fill="currentColor"/>'),
    skip: SVG('<polygon points="5 4 15 12 5 20 5 4" fill="currentColor"/><line x1="19" y1="5" x2="19" y2="19"/>'),
    check: SVG('<polyline points="20 6 9 17 4 12"/>'),
    play: SVG('<polygon points="6 4 20 12 6 20 6 4" fill="currentColor"/>'),
    circle: SVG('<circle cx="12" cy="12" r="7"/>'),
    lock: SVG('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  };

  let segments = [];
  let serviceStart = '';            // 'HH:MM', the Plan editor's setting
  let runByClock = false;           // Auto-Start: the service and its fixed-time segments start themselves on the device's clock
  let presets = [];                 // the church's saved orders of service (the editor)
  let activePreset = '';            // the one in use
  let expanded = false;
  let lastTick = null;              // { triggerId, remainingMs, at } from the server's timer
  let timer = null;

  const startMs = () => {
    const set = SP.clockToMs(serviceStart, Date.now());
    if (set != null) return set;
    const first = [...segments].sort((a, b) => (a.order || 0) - (b.order || 0)).find((s) => s.startedAt);
    return first ? first.startedAt : Date.now();
  };
  const planned = () => segments.some((s) => SP.lengthSec(s) != null || (s.trigger && s.trigger.params && s.trigger.params.endAtTime));
  // A time of day as this computer writes it ("1:05 PM" or "13:05"), the same as the editor's clock.
  const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const problem = (msg) => { try { window.kairoProblem ? window.kairoProblem(msg) : console.warn(msg); } catch {} };

  async function loadSetting() {
    try {
      const r = await fetch(`${SERVER}/api/settings`);
      const s = await r.json();
      serviceStart = typeof s.serviceStart === 'string' ? s.serviceStart : '';
      runByClock = s.serviceRunByClock === true;
      presets = Array.isArray(s.servicePresets) ? s.servicePresets : [];
      activePreset = typeof s.servicePreset === 'string' ? s.servicePreset : '';
    } catch {}
  }

  // "9:00", or "9:00 · in 12:30" when the start is within the hour; "9:00 · late" once it has passed.
  function startsIn(ms) {
    const secs = Math.round((ms - Date.now()) / 1000);
    if (secs > 0 && secs <= 3600) return `${clock(ms)} · in ${SP.clockText(secs)}`;
    if (secs < -30) return `${clock(ms)} · late`;
    return clock(ms);
  }

  // Auto-Start (the operator switched it on): the first segment starts at the service start time, and a
  // segment with a fixed time starts at that time. Each only once, and only close to its time, so opening Kairo
  // late or stopping a segment by hand doesn't set it off again.
  const GRACE_MS = 5 * 60 * 1000;
  function clockTick() {
    if (!runByClock || !svc()) return;
    const now = Date.now();
    const day = new Date(now).toDateString();
    const once = (key) => { try { const k = `svp-auto:${day}:${key}`; if (localStorage.getItem(k)) return false; localStorage.setItem(k, '1'); return true; } catch { return false; } };
    const started = segments.some((s) => s.status === 'live' || s.status === 'done');
    const sorted = [...segments].filter((s) => s.included !== false).sort((a, b) => (a.order || 0) - (b.order || 0));
    // Fixed times first: they start whatever else is running.
    for (const s of sorted) {
      const at = s.status === 'pending' && s.fixedAt ? SP.clockToMs(s.fixedAt, now) : null;
      if (at != null && now >= at && now < at + GRACE_MS && once(`fixed:${s.id}`)) { svc().planStart(s.id).then(() => svc().loadSegments()); return; }
    }
    const first = sorted.find((s) => s.status === 'pending');
    const start = SP.clockToMs(serviceStart, now);
    if (!started && first && start != null && now >= start && now < start + GRACE_MS && once(`start:${serviceStart}`)) {
      svc().planStart(first.id).then(() => svc().loadSegments());
    }
  }

  function liveRemainingFix(plan) {
    // Trust the server's own countdown for the live segment when it is fresh (another computer's clock may differ).
    const row = plan.rows[plan.liveIndex];
    if (!row || !lastTick || lastTick.triggerId !== row.seg.triggerId || Date.now() - lastTick.at > 3000) return;
    const rem = Math.round((lastTick.remainingMs - (Date.now() - lastTick.at)) / 1000);
    row.remainingSec = rem;
    row.overSec = rem < 0 ? -rem : 0;
  }

  function driftText(sec) {
    if (Math.abs(sec) < 30) return { text: 'on plan', cls: 'ok' };
    return sec > 0 ? { text: `${SP.clockText(sec)} behind`, cls: 'bad' } : { text: `${SP.clockText(sec)} ahead`, cls: 'ok' };
  }

  function render() {
    const el = $('svp-strip');
    if (!el) return;
    const live = segments.find((s) => s.status === 'live');
    if (!planned() && !live) { el.hidden = true; return; }
    el.hidden = false;
    const plan = SP.buildPlan(segments, startMs(), Date.now());
    liveRemainingFix(plan);
    const row = plan.rows[plan.liveIndex];
    const next = plan.rows[plan.nextIndex];
    const drift = driftText(plan.driftSec);
    const over = !!row && row.overSec > 0;
    const doneAll = !row && !next && plan.rows.length > 0 && plan.rows.every((r) => r.status === 'done');
    // The last half minute of a timed segment: time to move on, with the next one's button ready (owner, 29 Nov 2026:
    // the operator needs to see when to send the next segment, and stays in control of it).
    const cue = !!row && !over && row.remainingSec != null && row.remainingSec <= 30 && !row.unplanned;
    el.className = `svp-strip${over ? ' over' : cue ? ' cue' : ''}`;

    // One compact row (name, countdown), a hairline bar, and buttons only when they are needed: the strip shares a
    // short column with the Live Transcript Log and must not push it out of sight.
    const driftChip = drift.cls === 'bad' ? `<span class="svp-drift bad" title="Behind plan">${drift.text}</span>` : '';
    let body = '';
    if (row) {
      const total = (row.plannedEndMs - row.plannedStartMs) / 1000 + (Number(row.seg.extendedSec) || 0);
      const pct = over ? 100 : total > 0 ? Math.min(100, Math.max(0, 100 * (total - row.remainingSec) / total)) : 0;
      const nextLabel = next ? `Next: ${next.seg.name} at ${clock(next.projStartMs)}` : `Last segment, ends ${clock(plan.projectedEndMs)}`;
      body = `<div class="svp-line" data-act="toggle" role="button" tabindex="0" aria-expanded="${expanded}" title="${escapeHtml(nextLabel)}. Click for the whole plan.">
          <span class="svp-ico">${over ? ICON.over : ICON.clock}</span><span class="svp-name">${escapeHtml(row.seg.name)}</span>${driftChip}
          <span class="svp-count${over ? ' red' : ''}">${over ? '+' : ''}${SP.clockText(over ? row.overSec : row.remainingSec)}</span>
          ${over ? '' : `<button type="button" class="svp-skip" data-act="next" aria-label="${next ? 'Next segment' : 'Finish'}" title="${next ? 'Next segment' : 'Finish the service'}">${ICON.skip}</button>`}</div>
        <div class="svp-bar${over ? ' red' : ''}"><i style="width:${pct.toFixed(1)}%"></i></div>
        ${cue ? `<div class="svp-cue">Time to move on</div><div class="svp-btns"><button type="button" class="svp-main" data-act="next">${next ? `Start ${escapeHtml(next.seg.name)}` : 'Finish'}</button></div>` : ''}
        ${over ? `<div class="svp-btns"><button type="button" class="svp-main" data-act="next">${next ? `Start ${escapeHtml(next.seg.name)}` : 'Finish'}</button><button type="button" data-act="plus">+5 min</button></div>
          ${plan.driftSec >= 60 ? `<div class="svp-late">Service now ends ${clock(plan.projectedEndMs)} (+${Math.round(plan.driftSec / 60)})</div>` : ''}` : ''}`;
    } else if (doneAll) {
      body = `<div class="svp-line" data-act="toggle" role="button" tabindex="0" aria-expanded="${expanded}"><span class="svp-ico">${ICON.check}</span><span class="svp-name">Service finished</span>
          <span class="svp-count">${plan.driftSec > 30 ? `+${SP.clockText(plan.driftSec)}` : plan.driftSec < -30 ? `-${SP.clockText(plan.driftSec)}` : 'on plan'}</span></div>
        <div class="svp-btns"><button type="button" data-act="reset">Run again</button></div>`;
    } else if (next) {
      body = `<div class="svp-line" data-act="toggle" role="button" tabindex="0" aria-expanded="${expanded}" title="Service ends ${clock(plan.plannedEndMs)}. Click for the whole plan.">
          <span class="svp-ico">${ICON.clock}</span><span class="svp-name">${escapeHtml(next.seg.name)}</span><span class="svp-count dim">${startsIn(next.plannedStartMs)}</span>
        </div>
        <div class="svp-btns"><button type="button" class="svp-main" data-act="next">Start service</button></div>`;
    }

    const list = !expanded ? '' : `<div class="svp-plan">${plan.rows.map((r) => {
      let right;
      if (r.status === 'done') right = `<span class="${r.overSec > 0 ? 'red' : 'okc'}">ran ${SP.clockText(r.actualSec || 0)}</span>`;
      else if (r.status === 'live') right = r.overSec > 0 ? `<span class="red">+${SP.clockText(r.overSec)}</span>` : `<span>${SP.clockText(r.remainingSec)} left</span>`;
      else if (r.unplanned) right = '<span class="muted">no length</span>';
      else {
        const slid = Math.abs(r.projStartMs - r.plannedStartMs) >= 60000;
        right = `<span class="${slid ? 'warn' : ''}">${clock(r.projStartMs)}${r.seg.fixedAt ? ' fixed' : ''}</span>`;
      }
      const icon = r.status === 'done' ? ICON.check : r.status === 'live' ? ICON.play : r.seg.fixedAt ? ICON.lock : ICON.circle;
      return `<div class="svp-row ${r.status}"><span class="svp-ico">${icon}</span><span class="svp-rname">${escapeHtml(r.seg.name)}</span>${right}</div>`;
    }).join('')}<div class="svp-foot"><span>Ends ${clock(plan.projectedEndMs)}</span><button type="button" data-act="plan">Edit</button></div></div>`;

    el.innerHTML = `${body}${list}`;
  }

  async function act(name) {
    const S = svc();
    if (name === 'toggle') { expanded = !expanded; render(); return; }
    if (name === 'plan') { openEditor(); return; }
    if (!S) return;
    let r;
    if (name === 'next') r = await S.planNext();
    else if (name === 'plus') r = await S.planExtend(300);
    else if (name === 'reset') {
      await Promise.all(segments.map((s) => fetch(`${SERVER}/api/segments/${s.id}/reset`, { method: 'POST' }).catch(() => {})));
      await S.loadSegments();
      return;
    }
    if (r && r.needsLength) { problem(r.error); openEditor(); }
    else if (r && !r.ok && r.error) problem(r.error);
    await S.loadSegments();
  }

  // ── the order of service editor ────────────────────────────────────────────────────────────────
  // One start time on top (when the first segment, usually Preservice, begins); every segment has only a length, and
  // its start is worked out from the ones before, so changing a length or the start moves everything after it. A
  // segment can be pinned to a clock time from its "…" menu. The order of service is one of the church's saved ones
  // (Sunday service, Midweek, Special service…): picking another loads it, and Save stores it and applies it to the
  // Timer tab's segments, which keep their designs when a name matches. Start service begins it by hand.
  // Saved orders of service live in the settings file: servicePresets [{ id, name, start, segments: [{ name, len (min),
  // include, fixed }] }], and servicePreset is the one in use.
  const PRESET_DEFAULTS = ['Sunday service', 'Midweek', 'Special service'];
  const presetId = () => `oos-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const minutesOf = (seg) => { const l = SP.lengthSec(seg); return l == null ? 0 : Math.round(l / 6) / 10; };
  const hhmm = (v) => (v && /^\d{1,2}:\d{2}$/.test(v) ? String(v).padStart(5, '0') : '');
  // The segments the Timer tab holds, as an order of service.
  const fromSegments = () => [...segments].sort((a, b) => (a.order || 0) - (b.order || 0))
    .map((x) => ({ name: x.name, len: minutesOf(x), include: x.included !== false, fixed: x.fixedAt || '', light: x.light || '' }));

  function openEditor() {
    if ($('svp-editor')) return;
    // The saved orders of service; the first time, the one being edited becomes "Sunday service" and the other two
    // start as copies of it.
    let list = Array.isArray(presets) && presets.length ? presets.map((x) => ({ ...x, segments: (x.segments || []).map((r) => ({ ...r })) })) : [];
    if (!list.length) {
      const cur = fromSegments();
      list = PRESET_DEFAULTS.map((name) => ({ id: presetId(), name, start: serviceStart, segments: cur.map((r) => ({ ...r })) }));
    }
    let activeId = list.some((x) => x.id === activePreset) ? activePreset : list[0].id;
    const active = () => list.find((x) => x.id === activeId);

    // With lighting set up, each segment can call a look as it starts.
    const lightCfg = window.KairoLighting?.config?.();
    const looks = lightCfg && lightCfg.enabled ? (lightCfg.scenes || []) : null;
    const lookSelect = (light) => !looks ? '' : `<select class="svp-light" aria-label="Lights when it starts"><option value="">No lights</option>${looks.map((l) => `<option value="${escapeHtml(l.id)}"${light === l.id ? ' selected' : ''}>${escapeHtml(l.name)}</option>`).join('')}${light && !looks.some((l) => l.id === light) ? `<option value="${escapeHtml(light)}" selected>(deleted look)</option>` : ''}</select>`;

    const wrap = document.createElement('div');
    wrap.id = 'svp-editor';
    wrap.className = 'svp-editor-back';
    wrap.innerHTML = `<div class="svp-editor oos${looks ? ' with-lights' : ''}" role="dialog" aria-label="Order of service">
      <div class="oos-head">
        <div><h3>Order of service</h3>
          <div class="oos-pick"><button type="button" id="oos-pick" class="oos-pickbtn" aria-haspopup="listbox"><span id="oos-pickname"></span>${SVG('<polyline points="6 9 12 15 18 9"/>')}</button>
          <div class="oos-menu" id="oos-menu" hidden></div></div></div>
        <div class="oos-now"><span>Now</span><b id="svp-now"></b></div>
      </div>
      <div class="oos-startbar" id="oos-startbar"></div>
      <div class="oos-cols"><span>In</span><span></span><span>Segment</span><span>Length (min)</span>${looks ? '<span title="The lighting look called when the segment starts">Lights</span>' : ''}<span>Starts</span><span></span></div>
      <div class="svp-rows" id="svp-rows"></div>
      <div class="oos-addrow"><button type="button" id="svp-add" class="svp-addbtn">+ Add segment</button></div>
      <div class="oos-foot"><span id="oos-end"></span>
        <span class="oos-auto" title="The service starts itself at its start time, and each pinned segment at its time, by this computer's clock."><label class="output-toggle"><input type="checkbox" id="svp-clock" aria-label="Start segments by themselves" ${runByClock ? 'checked' : ''}><span class="output-toggle-track"></span></label>Start segments by themselves</span>
        <span class="oos-footbtns"><button type="button" id="svp-cancel">Cancel</button><button type="button" id="svp-save">Save</button></span></div></div>`;
    document.body.appendChild(wrap);
    const rowsEl = $('svp-rows');

    // A row: in, drag handle, name, length, its worked-out start, and a "…" menu (pin to a time, delete).
    // data-id keeps a Timer tab segment (its slides and design) when the name is the same one.
    const segByName = (name) => segments.find((x) => x.name.trim().toLowerCase() === String(name).trim().toLowerCase());
    function rowEl(r) {
      const d = document.createElement('div');
      d.className = `oos-row${r.include ? '' : ' out'}`;
      d.draggable = true;
      const seg = r.id ? segments.find((x) => x.id === r.id) : segByName(r.name);
      if (seg) d.dataset.id = seg.id;
      d.dataset.fixed = r.fixed || '';
      d.innerHTML = `<label class="bs-check-label oos-in"><input type="checkbox" class="svp-include" aria-label="In the service" ${r.include ? 'checked' : ''}></label>
        <span class="oos-grip" title="Drag to move" aria-hidden="true">${SVG('<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>')}</span>
        <input type="text" class="oos-name" aria-label="Segment name" maxlength="60" placeholder="Segment name" value="${escapeHtml(r.name || '')}">
        <input type="number" min="1" step="1" class="svp-len" aria-label="Length in minutes" value="${r.len > 0 ? escapeHtml(String(r.len)) : ''}" placeholder="min">
        ${lookSelect(r.light !== undefined ? r.light : (seg && seg.light) || '')}
        <span class="svp-ewhen"></span>
        <span class="oos-more"><button type="button" class="oos-dots" aria-label="More for this segment">${SVG('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>')}</button>
          <span class="oos-rowmenu" hidden><button type="button" data-rowact="pin"></button><input type="time" class="oos-pintime" aria-label="Pinned start time" hidden>
          <button type="button" data-rowact="delete">Delete</button></span></span>`;
      return d;
    }
    const allRows = () => [...rowsEl.querySelectorAll('.oos-row')];
    const read = (d) => ({ el: d, id: d.dataset.id || null, name: d.querySelector('.oos-name').value.trim(), len: Math.max(0, Math.round(Number(d.querySelector('.svp-len').value) || 0)),
      include: d.querySelector('.svp-include').checked, fixed: d.dataset.fixed || '', light: d.querySelector('.svp-light')?.value ?? null });
    const startInput = () => $('oos-start');

    function loadPreset() {
      const pr = active();
      $('oos-pickname').textContent = pr.name;
      rowsEl.innerHTML = '';
      pr.segments.forEach((r) => rowsEl.appendChild(rowEl(r)));
      drawStartBar(pr.start || serviceStart);
      preview();
    }
    // The start bar: before the service, its start time and Start service; while it runs, since when and End service.
    function drawStartBar(start) {
      const bar = $('oos-startbar');
      const live = segments.find((x) => x.status === 'live');
      if (live) {
        const first = segments.filter((x) => x.startedAt).sort((a, b) => a.startedAt - b.startedAt)[0];
        bar.innerHTML = `<span class="oos-dot" aria-hidden="true"></span><span>Running since ${first ? clock(first.startedAt) : ''}</span>
          <span class="oos-dim">· ${escapeHtml(live.name)}</span>
          <input type="hidden" id="oos-start" value="${escapeHtml(hhmm(start))}">
          <button type="button" id="oos-end-service" class="oos-endbtn">End service</button>`;
      } else {
        bar.innerHTML = `<label>Starts at <input type="time" id="oos-start" value="${escapeHtml(hhmm(start))}"></label><span class="oos-dim" id="svp-startnote"></span>
          <button type="button" id="oos-start-service" class="oos-startbtn">${SVG('<polygon points="6 4 20 12 6 20 6 4" fill="currentColor"/>')}Start service</button>`;
      }
    }
    // Each row's start, worked out from the start time and the lengths before it; the end and the total underneath.
    function preview() {
      const now = Date.now();
      const start = SP.clockToMs(startInput().value, now) ?? now;
      const rows = allRows().map(read);
      // While the service runs, each row carries what really happened (started, finished, extended), so the times
      // below the running segment follow the real service, not the plan.
      const running = segments.some((x) => x.status === 'live' || x.status === 'done');
      const real = (r) => { const x = running && r.id ? segments.find((y) => y.id === r.id) : null; return x ? { status: x.status, startedAt: x.startedAt, endedAt: x.endedAt, extendedSec: x.extendedSec } : { status: 'pending' }; };
      const plan = SP.buildPlan(rows.map((r, i) => ({ id: `r${i}`, name: r.name, order: i, included: r.include, fixedAt: r.fixed || null, ...real(r),
        trigger: { params: { mode: 'duration', durationSec: r.len * 60 } } })), running ? startMs() : start, now);
      const at = (pr) => (running ? pr.projStartMs : pr.plannedStartMs);
      rows.forEach((r, i) => {
        const pr = plan.rows.find((x) => x.seg.id === `r${i}`);
        r.el.classList.toggle('out', !r.include);
        r.el.querySelector('.svp-ewhen').innerHTML = !r.include || !pr ? '—' : `${r.fixed ? SVG('<path d="M12 17v5M9 3h6l-1 7 4 3H6l4-3z"/>', 'aria-label="Pinned"') : ''}${clock(at(pr))}`;
        const pin = r.el.querySelector('[data-rowact="pin"]');
        pin.textContent = r.fixed ? 'Unpin' : 'Pin to a time';
      });
      const total = rows.filter((r) => r.include).reduce((a, r) => a + r.len, 0);
      $('oos-end').textContent = rows.some((r) => r.include) ? `Ends ${clock(running ? plan.projectedEndMs : plan.plannedEndMs)} · ${Math.floor(total / 60) ? `${Math.floor(total / 60)} h ` : ''}${total % 60} min` : '';
    }
    // What is on screen goes back into the order of service being edited (before switching to another, or saving).
    const keep = () => {
      const pr = active();
      pr.segments = allRows().map(read).filter((r) => r.name).map(({ name, len, include, fixed, light }) => ({ name, len, include, fixed, ...(light !== null ? { light } : {}) }));
      pr.start = startInput().value || '';
    };

    // ── picking, adding, renaming, duplicating and deleting saved orders of service ──
    function drawMenu() {
      const m = $('oos-menu');
      m.innerHTML = list.map((x) => `<div class="oos-mrow${x.id === activeId ? ' on' : ''}" data-pid="${escapeHtml(x.id)}">
          <button type="button" class="oos-mpick" role="option" aria-selected="${x.id === activeId}">${escapeHtml(x.name)}${x.id === activeId ? SVG('<polyline points="20 6 9 17 4 12"/>') : ''}</button>
          <button type="button" class="oos-dots" data-mact="more" aria-label="More for ${escapeHtml(x.name)}">${SVG('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>')}</button></div>
          <div class="oos-msub" data-sub="${escapeHtml(x.id)}" hidden><button type="button" data-mact="rename">Rename</button><button type="button" data-mact="duplicate">Duplicate</button>
          <button type="button" data-mact="delete" class="oos-danger"${list.length < 2 ? ' disabled title="Keep at least one order of service"' : ''}>Delete</button></div>`).join('')
        + '<div class="oos-msep"></div><button type="button" class="oos-mnew" data-mact="new">+ New order of service</button>';
    }
    function nameInput(host, value, done) {
      host.innerHTML = `<input type="text" class="oos-mname" maxlength="40" aria-label="Name" value="${escapeHtml(value)}">`;
      const inp = host.querySelector('input');
      inp.focus(); inp.select();
      const finish = (ok) => { const v = inp.value.trim(); done(ok && v ? v : null); };
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } });
      inp.addEventListener('blur', () => finish(true), { once: true });
    }
    $('oos-menu').addEventListener('click', (e) => {
      e.stopPropagation();
      const b = e.target.closest('button');
      if (!b) return;
      const row = b.closest('[data-pid]') || (b.closest('[data-sub]') && wrap.querySelector(`[data-pid="${CSS.escape(b.closest('[data-sub]').dataset.sub)}"]`));
      const id = row && row.dataset.pid;
      const act = b.dataset.mact;
      if (b.classList.contains('oos-mpick') && id) {
        keep(); activeId = id; $('oos-menu').hidden = true; loadPreset(); return;
      }
      if (act === 'more' && id) { const sub = wrap.querySelector(`[data-sub="${CSS.escape(id)}"]`); sub.hidden = !sub.hidden; return; }
      if (act === 'rename' && id) {
        const pr = list.find((x) => x.id === id);
        nameInput(row.querySelector('.oos-mpick'), pr.name, (v) => { if (v) pr.name = v; drawMenu(); $('oos-pickname').textContent = active().name; });
        return;
      }
      if (act === 'duplicate' && id) {
        keep();
        const pr = list.find((x) => x.id === id);
        list.push({ id: presetId(), name: `${pr.name} copy`, start: pr.start, segments: pr.segments.map((r) => ({ ...r })) });
        drawMenu(); return;
      }
      if (act === 'delete' && id && list.length > 1) {
        const sub = wrap.querySelector(`[data-sub="${CSS.escape(id)}"]`);
        if (!sub.dataset.confirm) { sub.dataset.confirm = '1'; b.textContent = 'Delete it?'; return; }
        list = list.filter((x) => x.id !== id);
        if (activeId === id) { activeId = list[0].id; loadPreset(); }
        drawMenu(); return;
      }
      if (act === 'new') {
        keep();
        const fresh = { id: presetId(), name: 'New order of service', start: active().start, segments: active().segments.map((r) => ({ ...r })) };
        list.push(fresh); activeId = fresh.id; loadPreset(); drawMenu();
        nameInput(wrap.querySelector(`[data-pid="${CSS.escape(fresh.id)}"] .oos-mpick`), fresh.name, (v) => { if (v) fresh.name = v; drawMenu(); $('oos-pickname').textContent = active().name; });
      }
    });
    $('oos-pick').addEventListener('click', (e) => { e.stopPropagation(); const m = $('oos-menu'); if (m.hidden) drawMenu(); m.hidden = !m.hidden; });

    // ── rows: dragging, the "…" menu, adding ──
    let dragging = null;
    rowsEl.addEventListener('dragstart', (e) => { dragging = e.target.closest('.oos-row'); if (dragging) { dragging.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; } });
    rowsEl.addEventListener('dragend', () => { if (dragging) dragging.classList.remove('dragging'); dragging = null; preview(); });
    rowsEl.addEventListener('dragover', (e) => {
      if (!dragging) return;
      e.preventDefault();
      const over = e.target.closest('.oos-row');
      if (!over || over === dragging) return;
      const r = over.getBoundingClientRect();
      over.parentNode.insertBefore(dragging, e.clientY > r.top + r.height / 2 ? over.nextSibling : over);
    });
    wrap.addEventListener('input', (e) => { if (!e.target.closest('#oos-menu')) preview(); clockNote(); });
    wrap.addEventListener('click', async (e) => {
      if (e.target === wrap) { close(); return; }
      if (!e.target.closest('.oos-pick')) $('oos-menu').hidden = true;
      if (!e.target.closest('.oos-more')) wrap.querySelectorAll('.oos-rowmenu').forEach((m) => { m.hidden = true; });
      const b = e.target.closest('button');
      if (!b) return;
      const row = b.closest('.oos-row');
      if (b.classList.contains('oos-dots') && row) { const m = row.querySelector('.oos-rowmenu'); m.hidden = !m.hidden; return; }
      if (b.dataset.rowact === 'pin' && row) {
        if (row.dataset.fixed) { row.dataset.fixed = ''; preview(); return; }
        const t = row.querySelector('.oos-pintime');
        t.hidden = false; t.focus();
        t.addEventListener('change', () => { row.dataset.fixed = t.value; t.hidden = true; row.querySelector('.oos-rowmenu').hidden = true; preview(); }, { once: true });
        return;
      }
      if (b.dataset.rowact === 'delete' && row) { row.remove(); preview(); return; }
      if (b.id === 'svp-add') {
        const d = rowEl({ name: '', len: 10, include: true });
        rowsEl.appendChild(d);
        d.querySelector('.oos-name').focus();
        preview();
      }
      if (b.id === 'svp-cancel') close();
      if (b.id === 'svp-save') save();
      if (b.id === 'oos-start-service') { if (await save()) await act('next'); }
      if (b.id === 'oos-end-service') {
        const live = segments.find((x) => x.status === 'live');
        if (live) {
          try { await fetch(`${SERVER}/api/segments/${live.id}/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markDone: true }) }); } catch {}
          await svc()?.loadSegments();
        }
        close();
      }
    });
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    function close() { clearInterval(clockTimer); document.removeEventListener('keydown', onKey); wrap.remove(); }
    // The computer's own clock, live, and how long until the service starts.
    function clockNote() {
      if (!document.body.contains(wrap)) { clearInterval(clockTimer); return; }
      const now = Date.now();
      $('svp-now').textContent = new Date(now).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
      const note = $('svp-startnote');
      if (!note) return;
      const start = SP.clockToMs(startInput().value, now);
      const secs = start == null ? null : Math.round((start - now) / 1000);
      note.textContent = secs == null ? '' : secs > 0 ? `in ${SP.clockText(secs)}` : secs > -60 ? 'now' : 'already passed';
      note.classList.toggle('late', secs != null && secs <= -60);
    }
    const clockTimer = setInterval(clockNote, 1000);
    loadPreset();
    clockNote();

    // Save: the orders of service and the one in use go to the settings file; the one in use is applied to the Timer
    // tab's segments (gone ones deleted, new ones added, then put in order with their names, lengths, pins and ticks).
    async function save() {
      keep();
      const rows = allRows().map(read);
      if (rows.some((r) => !r.name)) { problem('Give each segment a name.'); return false; }
      const json = { 'Content-Type': 'application/json' };
      try {
        const byClock = $('svp-clock').checked;
        const start = startInput().value || '';
        await fetch(`${SERVER}/api/settings`, { method: 'POST', headers: json, body: JSON.stringify({ serviceStart: start, serviceRunByClock: byClock, servicePresets: list, servicePreset: activeId }) });
        serviceStart = start; runByClock = byClock; presets = list; activePreset = activeId;
        const keepIds = new Set(rows.map((r) => r.id).filter(Boolean));
        for (const x of segments.filter((x) => !keepIds.has(x.id) && x.status !== 'live')) await fetch(`${SERVER}/api/segments/${x.id}`, { method: 'DELETE' });
        for (const r of rows.filter((x) => !x.id)) {
          const res = await fetch(`${SERVER}/api/segments`, { method: 'POST', headers: json, body: JSON.stringify({ name: r.name }) });
          const j = await res.json();
          r.id = j.segment && j.segment.id;
        }
        await fetch(`${SERVER}/api/segments/reorder`, { method: 'POST', headers: json, body: JSON.stringify({ orderedIds: rows.map((r) => r.id).filter(Boolean) }) });
        for (const r of rows.filter((x) => x.id)) {
          const body = { name: r.name, fixedAt: r.fixed || null, included: r.include };
          if (r.light !== null) body.light = r.light || null;
          if (r.len > 0) body.params = { mode: 'duration', durationSec: r.len * 60 };
          await fetch(`${SERVER}/api/segments/${r.id}`, { method: 'PUT', headers: json, body: JSON.stringify(body) });
        }
        close();
        await svc()?.loadSegments();
        svc()?.refreshTimerGrid?.();
        return true;
      } catch { problem('The order of service could not be saved. Check that Kairo is running, then try again.'); return false; }
    }
  }

  // ── wiring ────────────────────────────────────────────────────────────────────────────────────
  window.KairoServiceStrip = {
    segmentsChanged(list) { segments = list || []; render(); },
    tick(msg) {
      const p = msg && msg.payload;
      if (!p || p.cleared || typeof p.remainingMs !== 'number') return;
      lastTick = { triggerId: msg.triggerId, remainingMs: p.remainingMs, at: Date.now() };
      render();
    },
    openEditor,
  };

  // The strip is redrawn every second while a segment runs, which swallows a click whose press and release fall on
  // either side of a redraw. So its buttons act on the press (a keyboard press is handled below), once.
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const strip = $('svp-strip');
    if (strip && strip.contains(e.target)) {
      const b = e.target.closest('[data-act]');
      if (b) { e.preventDefault(); act(b.dataset.act); }
    }
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('#segment-plan-btn')) openEditor();
  });
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest) { const b = e.target.closest('#svp-strip [data-act]'); if (b) { e.preventDefault(); act(b.dataset.act); } }
  });

  async function boot() {
    await loadSetting();
    await svc()?.loadSegments();
    // Keeps overtime and the projected end moving between server ticks, and picks up changes made elsewhere.
    timer = setInterval(() => { clockTick(); if (segments.some((s) => s.status === 'live') || (planned() && segments.every((s) => s.status === 'pending'))) render(); }, 1000);
    setInterval(() => svc()?.loadSegments(), 15000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(boot, 1500));
  else setTimeout(boot, 1500);
})();
