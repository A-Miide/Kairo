// KAIRO — the order of service on every tab.
//
// A compact card at the top of the left column (it is there on Bible, Slides, Timer, wherever the operator is). Before the
// service it says when it starts and what comes first, with Start service; while it runs, the part and its time left (or over),
// the next part, Next part, and a thin bar that fills as its time goes; with no parts, one line with Plan it. Clicking the card
// opens the order of service editor. What it says is service_card_logic.js.
// The service is started and moved on only from this card. Nothing moves on by itself unless Auto-Start is on. The order of
// service editor (the card, or the Timer tab's Order of service button) sets the start time, each segment's length and its mood.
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

  let segments = [];
  let serviceStart = '';            // 'HH:MM', the Plan editor's setting
  let runByClock = false;           // Auto-Start: the service and its segments start themselves on the device's clock
  let presets = [];                 // the church's saved orders of service (the editor)
  let activePreset = '';            // the one in use
  let lastTick = null;              // { triggerId, remainingMs, at } from the server's timer

  const startMs = () => SP.startOf(segments, serviceStart, Date.now()) ?? Date.now();
  // A time of day as this computer writes it ("1:05 PM" or "13:05"), the same as the editor's clock.
  const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  // Telling the operator about a problem must never break the save it is reporting.
  const problem = (msg, key) => { try { window.kairoProblem ? window.kairoProblem(msg, key) : console.warn(msg); } catch {} };

  async function loadSetting() {
    try {
      const s = await fetch(`${SERVER}/api/settings`).then(kairoReply);   // refused: the times and Auto-Start stay as they were
      serviceStart = typeof s.serviceStart === 'string' ? s.serviceStart : '';
      runByClock = s.serviceRunByClock === true;
      presets = Array.isArray(s.servicePresets) ? s.servicePresets : [];
      activePreset = typeof s.servicePreset === 'string' ? s.servicePreset : '';
    } catch (e) { kairoLogFailure('service-settings-load')(e); }
  }

  // Auto-Start (the operator switched it on): the service runs on its times (service_plan.js, dueParts). Each moment is used
  // once, so stopping a part by hand doesn't set it off again.
  const GRACE_MS = 5 * 60 * 1000;
  let starting = false;
  async function clockTick() {
    if (!runByClock || !svc() || starting) return;
    const key = (d) => `svp-auto:${new Date().toDateString()}:${d.key}`;
    const due = () => SP.dueParts(segments, serviceStart, Date.now(), GRACE_MS).find((d) => { try { return !localStorage.getItem(key(d)); } catch { return false; } });
    if (!due()) return;
    starting = true;
    try {
      await svc().loadSegments();   // another window may have started it already
      const d = due();
      if (!d) return;
      localStorage.setItem(key(d), '1');
      const r = await svc().planStart(d.id);
      if (r && r.ok === false) problem(`${(segments.find((s) => s.id === d.id) || {}).name || 'The next part'} didn’t start by itself. ${r.error || ''}`, 'strip-auto-start');
      await svc().loadSegments();
    } finally { starting = false; }
  }
  async function setAutomatic(on) {
    const r = await fetch(`${SERVER}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ serviceRunByClock: on }) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    runByClock = on;
  }

  // The server's own countdown for the running part when it is fresh (another computer's clock may differ).
  function liveRemaining() {
    const live = segments.find((x) => x.status === 'live');
    if (!live || !lastTick || lastTick.triggerId !== live.triggerId || Date.now() - lastTick.at > 3000) return undefined;
    return Math.round((lastTick.remainingMs - (Date.now() - lastTick.at)) / 1000);
  }

  // Set on a PC linked to a director: what the director has live. The card then shows that instead of this PC's own service.
  let linked = null;
  function renderLinked(el) {
    const c = window.KairoServiceCard.linkedState(linked);
    el.hidden = false;
    el.className = 'svp-card linked';
    const html = `<div class="svp-head"><span class="ls-section-label">${escapeHtml(c.head)}</span></div>
      <div class="svp-row1"><span class="svp-name${c.dim ? ' dim' : ''}">${escapeHtml(c.name)}</span></div>
      <div class="svp-row2"><span class="svp-next">${escapeHtml(c.next)}</span></div>`;
    paint(el, html);
  }

  // Written only when it changes: the countdown redraws every second.
  function paint(el, html) { if (el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = html; } }

  function render() {
    const el = $('svp-strip');
    if (!el || !window.KairoServiceCard) return;
    if (linked) { renderLinked(el); return; }
    const c = window.KairoServiceCard.cardState(segments, serviceStart, Date.now(), { liveRemainingSec: liveRemaining(), clock });
    el.hidden = false;
    el.className = `svp-card ${c.kind}${c.over ? ' over' : ''}`;
    // The same order in every state: the heading, the line that matters most, then what comes next. Redrawn every second while a part runs.
    const head = (right = '') => `<div class="svp-head"><span class="ls-section-label">Order of service</span>${right}</div>`;
    const lead = (text, title, right) => `<div class="svp-row1"><span class="svp-name svp-lead" title="${escapeHtml(title || text)}">${escapeHtml(text)}</span>${right}</div>`;
    // "Next: Prayer": the part's name stands out from the word before it.
    const then = (text) => { const [, word, name] = /^(\w+: )?(.*)$/.exec(text); return `<span class="svp-then" title="${escapeHtml(text)}">${word ? `${word}<b>${escapeHtml(name)}</b>` : escapeHtml(name)}</span>`; };
    const main = (act) => `<button type="button" class="svp-main" data-act="${act}">${c.button}</button>`;
    let html;
    if (c.kind === 'none') {
      html = head(`<button type="button" class="svp-link" data-act="open">${c.link}</button>`);
    } else if (c.kind === 'running') {
      html = `${head('<button type="button" class="svp-more" data-act="add-time" title="Give this part more or less time, and see what it moves">Add time</button>')}${lead(c.name, '', c.count ? `<span class="svp-count${c.over ? ' red' : ''}"${c.ends ? ` title="Service ${escapeHtml(c.ends)}"` : ''}>${c.count}</span>` : '')}
        <div class="svp-row2">${then(c.next)}${main('next')}</div>
        ${c.count ? `<div class="svp-bar" aria-hidden="true"><i style="width:${c.pct.toFixed(1)}%"></i></div>` : ''}`;
    } else if (c.kind === 'before') {
      html = `${head()}${lead(c.lead, [c.title, c.ends].filter(Boolean).join(', '), main('next'))}<div class="svp-sub">${then(c.sub)}</div>`;
    } else {
      html = `${head()}<div class="svp-row1"><span class="svp-name">${escapeHtml(c.text)}</span>${main('reset')}</div>`;
    }
    paint(el, html);
  }

  // One press at a time, and the second click of a double-click is not another one: Next part would skip a part.
  const AGAIN_MS = 600;
  let acting = false;
  async function act(name) {
    if (acting) return;
    acting = true;
    try { await doAct(name); } finally { setTimeout(() => { acting = false; }, name === 'open' || name === 'add-time' ? 0 : AGAIN_MS); }
  }
  async function doAct(name) {
    const S = svc();
    if (name === 'open') { openEditor(); return; }
    if (name === 'add-time') { if (segments.some((x) => x.status === 'live')) openEditor({ addTime: true }); else problem('Nothing is running.', 'strip-segment'); return; }
    if (!S) return;
    let r;
    // Started again after it was finished (last Sunday's): every part is ready again.
    if (name === 'next' && !segments.some((x) => x.status === 'live' || (x.status === 'pending' && x.included !== false))) await doAct('reset');
    if (name === 'next') r = await S.planNext((segments.find((x) => x.status === 'live') || {}).id || '');
    else if (name === 'finish') {
      // The running part and every part still to come are done: the card reads "Service finished".
      await Promise.all(S.getSegments().filter((x) => x.status === 'live' || (x.status === 'pending' && x.included !== false))
        .map((x) => fetch(`${SERVER}/api/segments/${x.id}/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ markDone: true }) }).catch(kairoLogFailure('segment-stop'))));
      await S.loadSegments();
      return;
    } else if (name === 'reset') {
      await Promise.all(segments.map((s) => fetch(`${SERVER}/api/segments/${s.id}/reset`, { method: 'POST' }).catch(kairoLogFailure('segment-reset'))));
      await S.loadSegments();
      return;
    }
    if (r && r.needsLength) openEditor({ askLength: true });
    else if (r && !r.ok && r.error) problem(r.error, 'strip-segment');
    else window.kairoProblemCleared?.('strip-segment');
    await S.loadSegments();
  }

  // ── the order of service editor ────────────────────────────────────────────────────────────────
  // One start time on top (when the first segment, usually Preservice, begins); every segment has only a length, and
  // its start is worked out from the ones before, so changing a length or the start moves everything after it. A
  // segment can be pinned to a clock time from its "…" menu. The order of service is one of the church's saved ones
  // (Sunday service, Midweek, Special service…): picking another loads it, and Save stores it and applies it to the
  // Timer tab's segments, which keep their designs when a name matches. Start service begins it by hand.
  // Saved orders of service live in the settings file: servicePresets [{ id, name, start, segments: [{ name, len (min),
  // include, fixed, mood }] }], and servicePreset is the one in use. `mood`: the part's mood in that service; the one in use has them
  // on the Timer tab's segments, which is where they are changed.
  const PRESET_DEFAULTS = ['Sunday service', 'Midweek', 'Special service'];
  const presetId = () => `oos-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const minutesOf = (seg) => { const l = SP.lengthSec(seg); return l == null ? 0 : Math.round(l / 6) / 10; };
  const hhmm = (v) => (v && /^\d{1,2}:\d{2}$/.test(v) ? String(v).padStart(5, '0') : '');
  // The segments the Timer tab holds, as an order of service.
  const fromSegments = () => [...segments].sort((a, b) => (a.order || 0) - (b.order || 0))
    .map((x) => ({ name: x.name, len: minutesOf(x), include: x.included !== false, fixed: x.fixedAt || '', light: x.light || '', who: x.who || '', mood: x.column || '' }));

  // Only on a computer that can follow a person (camera_follow_part.js), and for a part that is saved.
  function followEntry(row) {
    const part = window.KairoFollowPart && segments.find((x) => x.id === row.dataset.id);
    return part ? [{ label: 'Follow the preacher…', onClick: () => window.KairoFollowPart.open(row.querySelector('.oos-dots'), part) }] : [];
  }
  // The saved orders of service; the first time, the one being edited becomes "Sunday service" and the other two start as copies of it.
  function savedOrders() {
    const cur = fromSegments();
    // The one in use is what the Timer tab has now: a part added, renamed or given another length there is not undone by Save here.
    if (Array.isArray(presets) && presets.length) return presets.map((x) => ({ ...x, segments: (x.id === activePreset && cur.length ? cur : x.segments || []).map((r) => ({ ...r })) }));
    return PRESET_DEFAULTS.map((name) => ({ id: presetId(), name, start: serviceStart, segments: cur.map((r) => ({ ...r })) }));
  }
  function nameInput(host, value, done) {
    host.innerHTML = `<input type="text" class="oos-mname" maxlength="40" aria-label="Name" value="${escapeHtml(value)}">`;
    const inp = host.querySelector('input');
    inp.focus(); inp.select();
    const finish = (ok) => { const v = inp.value.trim(); done(ok && v ? v : null); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } });
    inp.addEventListener('blur', () => finish(true), { once: true });
  }
  // Moods opens in Screens, so the editor steps aside, with what was typed in it, until Order of service there is pressed.
  function openRowMood(row, wrap, redraw) {
    // The part's own as it is now; another service's part has a mood of its own, opened by itself.
    const now = () => segments.find((x) => x.id === row.dataset.id), own = now() && (now().column || '') === row.dataset.mood;
    const back = () => { wrap.style.display = ''; if (own && now()) row.dataset.mood = now().column || ''; redraw(); };
    if (window.KairoShow?.openMoods?.(own ? { part: row.dataset.id } : { mood: row.dataset.mood }, back)) wrap.style.display = 'none';
    else problem('Save the order of service first, then set its mood.', 'strip-mood');
  }
  // What was changed in the window and not saved yet: Save lights up for it, and closing the window asks first.
  // `also`: something picked and not applied yet, { pending() the question it asks, or '', apply() }.
  function unsavedIn(wrap, { state, save, close, also }) {
    let was = null;
    const changed = () => was !== null && state() !== was;
    return {
      changed,
      from: (already) => { was = already ? '' : state(); unsavedIn.draw(wrap, already); },
      mark: () => { if (was !== null) unsavedIn.draw(wrap, changed()); },
      leave() {
        const edited = changed(), ask = also.pending();
        if (!edited && !ask) { close(); return; }
        const title = edited ? 'Save your changes?' : ask;
        const { el, popover } = window.KairoUI;
        const box = el('div', 'ts-update-prompt'), actions = el('div', 'ts-update-actions');
        const no = el('button', 'modal-btn secondary set-btn', edited ? 'Don’t save' : 'Don’t apply'), yes = el('button', 'modal-btn primary set-btn', edited ? 'Save' : 'Apply');
        actions.append(no, yes);
        box.append(el('div', 'ts-update-title', title), el('div', 'setting-hint', edited ? 'You changed this order of service and haven’t saved it.' : 'You picked this and haven’t applied it.'), actions);
        const pop = popover($('svp-close'), box, { label: title, width: 280 });
        no.addEventListener('click', () => { pop.close(); close(); });
        yes.addEventListener('click', async () => { pop.close(); if (edited) save(); else if (await also.apply()) close(); });
        yes.focus();
      },
    };
  }
  unsavedIn.draw = (wrap, on) => { wrap.firstElementChild.classList.toggle('changed', on); $('svp-save').disabled = !on; };
  const footHtml = () => `<div class="oos-foot">
      <div class="oos-auto"><label class="output-toggle"><input type="checkbox" id="svp-clock" aria-label="Start each part on its time" ${runByClock ? 'checked' : ''}><span class="output-toggle-track"></span></label>
        <label for="svp-clock"><b>Start each part on its time</b><span class="oos-auto-hint">Off: parts move on only when you press Next part.</span></label></div>
      <div class="oos-end" id="oos-end"></div>
      <button type="button" id="svp-save" class="modal-btn primary">Save</button></div></div>`;
  // The menu of saved orders of service, each with its own …
  const menuHtml = (list, activeId) => list.map((x) => `<div class="oos-mrow${x.id === activeId ? ' on' : ''}" data-pid="${escapeHtml(x.id)}">
          <button type="button" class="oos-mpick" role="option" aria-selected="${x.id === activeId}">${escapeHtml(x.name)}${x.id === activeId ? SVG('<polyline points="20 6 9 17 4 12"/>') : ''}</button>
          <button type="button" class="oos-dots" data-mact="more" aria-label="More for ${escapeHtml(x.name)}">${SVG('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>')}</button></div>
          <div class="oos-msub" data-sub="${escapeHtml(x.id)}" hidden><button type="button" data-mact="rename">Rename</button><button type="button" data-mact="duplicate">Duplicate</button>
          <button type="button" data-mact="delete" class="oos-danger"${list.length < 2 ? ' disabled title="Keep at least one order of service"' : ''}>Delete</button></div>`).join('')
        + '<div class="oos-msep"></div><button type="button" class="oos-mnew" data-mact="new">+ New order of service</button>';
  function sayLength(row) {
    $('svp-editor').querySelector('.oos-why')?.remove();
    const line = document.createElement('div');
    line.className = 'oos-why';
    line.setAttribute('role', 'alert');
    line.textContent = `Give ${row.name || 'the first part'} a length first.`;
    $('oos-startbar').appendChild(line);
    row.el.querySelector('.svp-len').focus();
  }
  // A time that would move: "10:25 → 10:30 AM", the first without its AM when both are the same half of the day.
  function moved(from, to) {
    const a = clock(from), b = clock(to), half = /\s*[AP]M$/i.exec(a);
    return a === b ? b : `<span class="oos-was">${half && b.endsWith(half[0]) ? a.slice(0, half.index) : a} →</span> <b class="oos-to">${b}</b>`;
  }
  const longer = (x, sec) => (x.status === 'live' ? { ...x, extendedSec: (Number(x.extendedSec) || 0) + sec } : x);
  // Seconds the running part has left by its length, when the server hasn't just said. Null: it has no length.
  function plannedLeft(live) {
    const row = live && live.startedAt ? SP.buildPlan([live], live.startedAt, Date.now()).rows[0] : null;
    return row && !row.unplanned ? row.remainingSec : null;
  }
  // More (or less) time for the running part, now. True when it has it.
  async function addTo(seconds, id) {
    const r = await svc().planExtend(seconds, id);
    if (r.ok) window.kairoProblemCleared?.('strip-segment'); else problem(r.error, 'strip-segment');
    return r.ok;
  }
  // The end and how long it all is; no end until every part has a length (`open`: how many haven't).
  function endHtml(total, open, end) {
    if (!total) return '';
    const length = `${Math.floor(total / 60) ? `${Math.floor(total / 60)} h ` : ''}${total % 60} min`;
    return open ? `<b>${length} so far</b><span>${open} ${open > 1 ? 'parts have' : 'part has'} no length</span>` : `<b>Ends ${end()}</b><span>${length} in all</span>`;
  }
  // With the time added to the parts that are over, and to the one running (`added`, seconds).
  function minutesInAll(rows, real, added) {
    const over = rows.map(real).filter((x) => x.status === 'done').reduce((a, x) => a + (Number(x.extendedSec) || 0), 0);
    return Math.round(rows.reduce((a, r) => a + r.len, (over + added) / 60));
  }
  // A row's length for the server, only when it is another one: a length set to the second on the Timer tab keeps it.
  function newLength(r) {
    const now = segments.find((x) => x.id === r.id);
    return r.len !== (now ? minutesOf(now) : 0) ? { params: { mode: 'duration', durationSec: Math.round(r.len * 60) } } : {};
  }
  // The part that starts next, when nothing says how long it runs.
  function nextWithoutLength(rows) {
    const saved = (x) => segments.find((y) => y.id === x.id);
    const next = rows.find((x) => x.include && (saved(x)?.status || 'pending') === 'pending');
    return next && !next.len && !saved(next)?.trigger?.params?.endAtTime ? next : null;
  }

  // `fresh`: new ones to look over, [{ name, start, segments }] (the helper, from a sheet it read; a row's `check` says why to look at
  // it), the first of them open. They are saved like any other; `saved` is then called with the parts of the one in use.
  function openEditor({ fresh = null, saved = null, askLength = false, addTime = false } = {}) {
    if ($('svp-editor')) return;
    let list = savedOrders(), fromSheet = [];
    let activeId = list.some((x) => x.id === activePreset) ? activePreset : list[0].id;
    const usedId = activeId;   // the one the running service is
    const adopt = (orders) => { const added = orders.map((x) => ({ ...x, id: presetId() })); list.push(...added); activeId = added[0].id; fromSheet = added.map((x) => x.id); };
    if (fresh) adopt(fresh);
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
        <button type="button" class="modal-close-btn oos-close" id="svp-close" title="Close">${SVG('<path d="M18 6 6 18M6 6l12 12"/>')}<span>Close</span></button>
      </div>
      <div class="oos-startbar" id="oos-startbar"></div>
      <div class="oos-cols"><span>In</span><span></span><span>Part</span><span>Who</span><span>Length (min)</span><span title="The mood the screens and lights take when the part starts">Mood</span>${looks ? '<span title="The lighting look called when the segment starts">Lights</span>' : ''}<span>Starts</span><span></span></div>
      <div class="svp-rows" id="svp-rows"></div>
      <div class="oos-addrow"><button type="button" id="svp-add" class="svp-addbtn">+ Add part</button><span class="oos-fill" id="oos-fill"></span></div>
      ${footHtml()}</div>`;
    document.body.appendChild(wrap);
    const rowsEl = $('svp-rows');

    // A row: in, drag handle, name, length, its worked-out start, and a "…" menu (pin to a time, delete).
    // data-id keeps a Timer tab segment (its slides and design) when the name is the same one.
    // Two parts can have one name: each row takes the next one no other row has.
    const segByName = (name) => segments.find((x) => x.name.trim().toLowerCase() === String(name).trim().toLowerCase() && !allRows().some((d) => d.dataset.id === x.id));
    function rowEl(r) {
      const d = document.createElement('div');
      d.className = `oos-row${r.include ? '' : ' out'}`;
      d.draggable = true;
      const seg = r.copied ? null : segByName(r.name);
      if (seg) d.dataset.id = seg.id;
      d.dataset.fixed = r.fixed || '';
      d.dataset.mood = (r.mood !== undefined ? r.mood : seg && seg.column) || '';
      d.innerHTML = `<label class="bs-check-label oos-in"><input type="checkbox" class="svp-include" aria-label="In the service" ${r.include ? 'checked' : ''}></label>
        <span class="oos-grip" title="Drag to move" aria-hidden="true">${SVG('<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>')}</span>
        <input type="text" class="oos-name" aria-label="Part name" maxlength="60" placeholder="Part name" value="${escapeHtml(r.name || '')}">
        <input type="text" class="oos-name oos-who" aria-label="Who leads it" maxlength="60" placeholder="Add a name" value="${escapeHtml(r.who !== undefined ? r.who : (seg && seg.who) || '')}">
        <input type="number" min="1" step="1" class="svp-len" aria-label="Length in minutes" value="${r.len > 0 ? escapeHtml(String(r.len)) : ''}" placeholder="min">
        <button type="button" class="oos-mood" aria-label="Mood for this part"><i class="oos-swatch"></i><span class="oos-mood-name"></span></button>
        ${lookSelect(r.light !== undefined ? r.light : (seg && seg.light) || '')}
        <span class="svp-ewhen"></span>
        <span class="oos-more"><button type="button" class="oos-dots" aria-label="More for this part">${SVG('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>')}</button>
          <input type="time" class="oos-pintime" aria-label="Pinned start time" hidden></span>${r.check ? `<span class="oos-check">${escapeHtml(r.check)}</span>` : ''}`;
      drawMood(d);
      return d;
    }
    // A row's mood: its colour and name, or None. A row not saved yet has no part to give a mood to.
    function drawMood(d) {
      const b = d.querySelector('.oos-mood');
      const seg = d.dataset.id ? segments.find((x) => x.id === d.dataset.id) : null;
      const mood = window.KairoShow?.moodOf?.({ column: d.dataset.mood });
      const color = mood && mood.colors && mood.colors.main;
      b.querySelector('.oos-mood-name').textContent = mood ? mood.name : 'None';
      b.querySelector('.oos-swatch').style.background = color || 'transparent';
      b.classList.toggle('none', !mood);
      b.disabled = !seg && !mood;
      b.title = seg || mood ? 'Set up the mood this part starts with' : 'Save the order of service first, then set its mood';
    }
    // A part's menu, on right-click and on its …: the same words as the Timer tab's cards.
    function rowMenu(row, x, y) {
      const pin = () => {
        if (row.dataset.fixed) { row.dataset.fixed = ''; preview(); return; }
        const t = row.querySelector('.oos-pintime');
        t.hidden = false; t.focus();
        t.addEventListener('change', () => { row.dataset.fixed = t.value; t.hidden = true; preview(); }, { once: true });
      };
      const copy = () => {
        const r = read(row);
        const d = rowEl({ copied: true, name: r.name, who: r.who, len: r.len, include: r.include, fixed: r.fixed, mood: r.mood, light: r.light === null ? undefined : r.light });
        row.after(d); preview();
      };
      svc().openContextMenu(x, y, [
        [
          { label: 'Rename', onClick: () => { const n = row.querySelector('.oos-name'); n.focus(); n.select(); } },
          { label: 'Duplicate', onClick: copy },
          { label: row.dataset.fixed ? 'Unpin' : 'Pin to a time', onClick: pin }, ...followEntry(row),
        ],
        [{ label: 'Delete', danger: true, onClick: () => { row.remove(); preview(); } }],
      ]);
    }
    const allRows = () => [...rowsEl.querySelectorAll('.oos-row')];
    const read = (d) => ({ el: d, id: d.dataset.id || null, name: d.querySelector('.oos-name').value.trim(), who: d.querySelector('.oos-who').value.trim(), len: Math.max(0, Math.round((Number(d.querySelector('.svp-len').dataset.usual || d.querySelector('.svp-len').value) || 0) * 10) / 10),
      include: d.querySelector('.svp-include').checked, fixed: d.dataset.fixed || '', mood: d.dataset.mood, light: d.querySelector('.svp-light')?.value ?? null });
    const startInput = () => $('oos-start');

    function loadPreset() {
      const pr = active();
      $('oos-pickname').textContent = pr.name;
      rowsEl.innerHTML = '';
      pr.segments.forEach((r) => rowsEl.appendChild(rowEl(r)));
      drawStartBar(pr.start || serviceStart);
      more.place();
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
      const startBtn = $('oos-start-service');
      if (startBtn) startBtn.disabled = !rows.some((r) => r.include);   // nothing to start
      // While the service runs, each row carries what really happened (started, finished, extended), so the times
      // below the running segment follow the real service, not the plan.
      const running = segments.some((x) => x.status === 'live' || x.status === 'done');
      const real = (r) => { const x = running && r.id ? segments.find((y) => y.id === r.id) : null; return x ? { status: x.status, startedAt: x.startedAt, endedAt: x.endedAt, extendedSec: x.extendedSec } : { status: 'pending' }; };
      const build = (extra) => SP.buildPlan(rows.map((r, i) => ({ id: `r${i}`, name: r.name, order: i, included: r.include, fixedAt: r.fixed || null, ...longer(real(r), extra),
        trigger: { params: { mode: 'duration', durationSec: r.len * 60 } } })), running ? startMs() : start, now);
      // With time picked for the running part and not applied yet: the times as they are, and as they would be.
      const was = build(0), plan = more.extra() ? build(more.extra()) : was;
      const clash = SP.newClash(was, plan);
      more.draw(clash ? `${clash.name} is pinned to ${clock(clash.at)}. What comes before it would run ${Math.round(clash.sec / 60)} min past that.` : '');
      const at = (pr) => (running ? pr.projStartMs : pr.plannedStartMs);
      // A start is shown only when it can be worked out: the lengths before it are there, or the row is pinned to a
      // time or has already started. With no start time and no lengths at all, nothing is.
      const blank = !running && !startInput().value && !rows.some((r) => r.include && (r.len || r.fixed));
      let known = !blank;
      rows.forEach((r, i) => {
        const pr = plan.rows.find((x) => x.seg.id === `r${i}`);
        r.el.classList.toggle('out', !r.include);
        const began = pr && pr.seg.status !== 'pending';
        const show = r.include && pr && (known || !!r.fixed || began);
        if (r.include) known = !!r.len && (known || !!r.fixed || began);
        r.el.querySelector('.svp-ewhen').innerHTML = !show ? '—' : `${r.fixed ? SVG('<path d="M12 17v5M9 3h6l-1 7 4 3H6l4-3z"/>', 'aria-label="Pinned"') : ''}${moved(at(was.rows[plan.rows.indexOf(pr)]), at(pr))}`;
      });
      const total = minutesInAll(rows.filter((r) => r.include), real, more.added());
      const open = rows.filter((r) => r.include && !r.len).length;   // no end time until every segment has a length
      $('oos-end').innerHTML = endHtml(total, open, () => (running ? moved(was.projectedEndMs, plan.projectedEndMs) : clock(plan.plannedEndMs)));
      unsaved.mark();
    }
    const more = window.KairoAddTime.mount({
      live: () => (activeId === usedId && segments.find((x) => x.status === 'live')) || null,
      left: () => liveRemaining() ?? plannedLeft(segments.find((x) => x.status === 'live')),
      row: (id) => allRows().find((d) => d.dataset.id === id), bar: () => $('oos-startbar'), preview: () => preview(),
      apply: addTo, done: () => { if (!unsaved.changed()) close(); },
    });
    // What is on screen goes back into the order of service being edited (before switching to another, or saving).
    const keep = () => {
      const pr = active();
      pr.segments = allRows().map(read).filter((r) => r.name).map(({ name, who, len, include, fixed, light, mood }) => ({ name, who, len, include, fixed, mood, ...(light !== null ? { light } : {}) }));
      pr.start = startInput().value || '';
    };
    const unsaved = unsavedIn(wrap, { state: () => { keep(); return JSON.stringify([list, activeId, $('svp-clock').checked], (k, v) => (k === 'mood' ? undefined : v)); }, save: () => save(), close: () => close(), also: more });

    window.KairoOrderFill?.mount($('oos-fill'), { rows: rowsEl, rowEl, preview, start: (t) => { startInput().value = t; }, then: (fn) => { saved = fn; },
      adopt: (orders, fn) => { keep(); adopt(orders.map(window.KairoHelperOrder.asPreset)); saved = fn; loadPreset(); } });

    // ── picking, adding, renaming, duplicating and deleting saved orders of service ──
    function drawMenu() {
      const m = $('oos-menu');
      unsaved.mark();
      m.innerHTML = menuHtml(list, activeId);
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
    wrap.addEventListener('input', (e) => { wrap.querySelector('.oos-why')?.remove(); e.target.closest('.oos-row')?.querySelector('.oos-check')?.remove(); if (!e.target.closest('#oos-menu')) preview(); clockNote(); });
    wrap.addEventListener('contextmenu', (e) => {
      const row = e.target.closest('.oos-row');
      if (!row) return;
      e.preventDefault();
      rowMenu(row, e.clientX, e.clientY);
    });
    wrap.addEventListener('click', async (e) => {
      if (e.target === wrap) { unsaved.leave(); return; }
      if (!e.target.closest('.oos-pick')) $('oos-menu').hidden = true;
      const b = e.target.closest('button');
      if (!b) return;
      const row = b.closest('.oos-row');
      if (b.classList.contains('oos-dots') && row) { const r = b.getBoundingClientRect(); rowMenu(row, r.left, r.bottom + 4); return; }
      if (b.classList.contains('oos-mood') && row) {
        openRowMood(row, wrap, () => allRows().forEach(drawMood));
        return;
      }
      if (b.id === 'svp-add') {
        const d = rowEl({ name: '', len: 10, include: true });
        rowsEl.appendChild(d);
        d.querySelector('.oos-name').focus();
        preview();
      }
      if (b.id === 'svp-close') unsaved.leave();
      if (b.id === 'svp-save') save();
      if (b.id === 'oos-start-service') {
        // Saving closes the window, so what would stop the start is said first, here.
        if (lengthMissing()) return;
        if (await save()) await act('next');
      }
      if (b.id === 'oos-end-service') { await act('finish'); more.place(); unsaved.leave(); }
    });
    const onKey = (e) => { if (e.key === 'Escape' && wrap.style.display !== 'none') unsaved.leave(); };
    document.addEventListener('keydown', onKey);
    function close() { clearInterval(clockTimer); document.removeEventListener('keydown', onKey); wrap.remove(); }
    // The computer's own clock, live, and how long until the service starts.
    function clockNote() {
      if (!document.body.contains(wrap)) { clearInterval(clockTimer); return; }
      const now = Date.now();
      $('svp-now').textContent = new Date(now).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
      // The part running can change while this is open (its time came, or it was moved on elsewhere).
      if (more.place()) { drawStartBar(startInput().value); more.place(); preview(); } else if (more.extra()) preview();
      const note = $('svp-startnote');
      if (!note) return;
      const start = SP.clockToMs(startInput().value, now);
      const secs = start == null ? null : Math.round((start - now) / 1000);
      note.textContent = secs == null ? '' : secs > 0 ? `in ${SP.clockText(secs)}` : secs > -60 ? 'now' : 'passed today';   // not a fault: the order may be for another day
    }
    const clockTimer = setInterval(clockNote, 1000);
    loadPreset();
    unsaved.from(!!fresh);
    clockNote();
    if (askLength) lengthMissing();
    if (addTime) more.show();

    // The part to start next has no length, so it can't start: said by the button, with that box ready to fill.
    function lengthMissing() {
      const next = nextWithoutLength(allRows().map(read));
      if (next) sayLength(next);
      return !!next;
    }

    // Save: the orders of service and the one in use go to the settings file; the one in use is applied to the Timer
    // tab's segments: new ones added, then all put in order with their names, lengths, pins and ticks, and only then the
    // gone ones deleted. A save that stops half way loses nothing, and pressing Save again adds nothing twice.
    async function save() {
      keep();
      const rows = allRows().map(read);
      rows.forEach((r, i) => { if (rows.findIndex((x) => x.id === r.id) < i) r.id = null; });   // two rows never save over one part
      if (rows.some((r) => !r.name)) { problem('Give each part a name.', 'strip-segment-name'); return false; }
      window.kairoProblemCleared?.('strip-segment-name');
      const send = async (method, path, body) => {
        const res = await fetch(`${SERVER}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      };
      const added = [];
      try {
        const byClock = $('svp-clock').checked;
        const start = startInput().value || '';
        await send('POST', '/api/settings', { serviceStart: start, serviceRunByClock: byClock, servicePresets: list, servicePreset: activeId });
        const switched = activePreset !== activeId;   // the service picked brings its own moods
        serviceStart = start; runByClock = byClock; presets = list; activePreset = activeId;
        const keepIds = new Set(rows.map((r) => r.id).filter(Boolean));
        const gone = segments.filter((x) => !keepIds.has(x.id) && x.status !== 'live');
        for (const r of rows.filter((x) => !x.id)) {
          const { segment } = await send('POST', '/api/segments', { name: r.name });
          r.id = segment.id;
          added.push(r.id);
        }
        for (const r of rows) {
          const body = { name: r.name, fixedAt: r.fixed || null, included: r.include, who: r.who, ...newLength(r) };
          if (r.light !== null) body.light = r.light || null;
          if (switched || added.includes(r.id)) body.column = window.KairoShow?.moodOf?.({ column: r.mood }) ? r.mood : null;
          await send('PUT', `/api/segments/${r.id}`, body);
        }
        for (const x of gone) await send('DELETE', `/api/segments/${x.id}`);
        await send('POST', '/api/segments/reorder', { orderedIds: rows.map((r) => r.id) });
        if (!(await more.apply())) return false;   // time picked for the running part goes with it
        close();
        await svc()?.loadSegments();
        svc()?.refreshTimerGrid?.();
        if (saved) saved(rows.map(({ id, name, who, include }) => ({ id, name, who, include })), fromSheet);
        return true;
      } catch (err) {
        kairoLogFailure('service-save-failed')(err);
        await Promise.all(added.map((id) => send('DELETE', `/api/segments/${id}`).catch(kairoLogFailure('service-save-undo'))));
        problem('The order of service could not be saved. Check that Kairo is running, then try again.', 'strip-save');
        return false;
      }
    }
  }

  // ── wiring ────────────────────────────────────────────────────────────────────────────────────
  window.KairoServiceStrip = {
    segmentsChanged(list) { segments = list || []; render(); },
    tick(msg) {
      const p = msg && msg.payload;
      if (!p || p.cleared || typeof p.remainingMs !== 'number') return;
      lastTick = { triggerId: msg.triggerId, remainingMs: p.remainingMs, at: Date.now(), off: p.offScreen === true };
      render();
    },
    // The link to the director, or what it has live, changed (app.js 'link-live'; null: not a linked PC).
    linkedLive(view) { linked = view || null; render(); },
    openEditor,
    running: () => segments.some((x) => x.status === 'live'),
    run: act,
    // The saved orders of service, for the helper: [{ id, name, inUse, parts: [{ at, name, who, include, mood }] }].
    orders: () => (presets.length ? presets : segments.length ? [{ id: activePreset, name: 'your order of service', segments: [] }] : [])
      .map((x) => ({ id: x.id, name: x.name, inUse: x.id === activePreset, parts: (x.segments || []).map((r, at) => ({ at, name: r.name, who: r.who || '', include: r.include, mood: r.mood || null })) })),
    // Moods for parts of a service that isn't in use: { place in it: mood id }.
    async keepMoods(id, moods) {
      const next = presets.map((x) => (x.id === id ? { ...x, segments: x.segments.map((r, i) => (i in moods ? { ...r, mood: moods[i] || undefined } : r)) } : x));
      const r = await fetch(`${SERVER}/api/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ servicePresets: next }) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      presets = next;
    },
    automatic: () => ({ on: runByClock, startsAt: SP.startOf(segments, serviceStart, Date.now()) }),
    setAutomatic,
  };

  // The card is redrawn every second while a part runs, which swallows a click whose press and release fall on either side
  // of a redraw. So its buttons act on the press (a keyboard press is handled below), once.
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const card = $('svp-strip');
    if (card && card.contains(e.target)) {
      e.preventDefault();
      act(e.target.closest('[data-act]')?.dataset.act || 'open');
    }
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('#segment-plan-btn')) openEditor();
  });
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest) { const b = e.target.closest('#svp-strip button[data-act]'); if (b) { e.preventDefault(); act(b.dataset.act); } }
  });

  async function boot() {
    await loadSetting();
    fetch(`${SERVER}/api/link/status`).then(kairoReply).then((s) => window.KairoServiceStrip.linkedLive(s.directorLive)).catch(kairoLogFailure('link-status-load'));
    await svc()?.loadSegments();
    // Keeps overtime and the projected end moving between server ticks, and picks up changes made elsewhere.
    setInterval(() => { clockTick(); if (segments.some((s) => s.status === 'live')) render(); }, 1000);
    setInterval(() => svc()?.loadSegments(), 15000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(boot, 1500));
  else setTimeout(boot, 1500);
})();
