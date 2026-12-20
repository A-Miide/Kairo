// Lighting: fixtures patched to DMX channels, scenes that fade the lights to a look, and what calls them.
// The server (kairo-server lighting.rs) holds the state and sends Art-Net or sACN; this file keeps the page's
// copy of the setup and calls scenes.
//
// The setup is made in the Lights workspace (lights_studio.js), opened from the Room menu; Settings → Lighting
// is only the on/off switch and a way in, and the fixtures table for experts (handView) is drawn in Lights as
// "Edit by hand". A look is called
// from that button, from a song section going live (Verse, Chorus …, in the workspace's Song sections),
// from a slide or an item going live (right-click → Lights), from a macro step or OSC
// (/kairo/light-1 … light-9, blackout-on, blackout-off).
//
// Saved by the server in settings.lighting. On a service item: item.light (a scene id, called when
// the item goes live) and item.slideLights ({ [slideIndex]: scene id }, called when that slide goes live).
'use strict';
(function () {
  const { el } = window.KairoUI;
  const KINDS = [['dimmer', 'Dimmer (1 channel)'], ['rgb', 'RGB (3 channels)'], ['rgbw', 'RGBW (4 channels)']];
  const CHANNELS = { dimmer: 1, rgb: 3, rgbw: 4 };
  let cfg = { enabled: false, protocol: 'artnet', address: '255.255.255.255', cueHost: '127.0.0.1', cuePort: 21600, fixtures: [], scenes: [], sections: {}, swatches: [] };
  let status = {};
  let error = '';
  let saveTimer = null;

  const uid = (p) => p + '-' + Math.random().toString(36).slice(2, 8);
  const api = (path, body) => fetch(`${SERVER}/api/lighting${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(async r => ({ ok: r.ok, data: await r.json().catch(() => ({})) })).catch(() => ({ ok: false, data: { message: 'Kairo could not be reached.' } }));

  // The page's own copy of the setup is the one being edited; the server's is only read at the start.
  function take(data) {
    if (data.status) status = data.status;
    renderWhere();
    tellLink();
    tellOutput();
    tellSending();
    window.KairoLightsSetup?.refreshFaders();
  }
  // The levels stopped reaching the lights (the server's status.error): the dot says it in plain words, and clears once
  // they get through again. The server's own words, with the system's reason, go to the debug log.
  let outputTold = '';
  function tellOutput() {
    const raw = status.on ? String(status.error || '') : '';
    if (raw === outputTold) return;
    outputTold = raw;
    if (!raw) { window.kairoProblemCleared?.('lighting-output'); return; }
    window.kairoLog?.('lighting-output-error', { message: raw.slice(0, 300) });
    window.kairoProblem?.(cfg.protocol === 'usb' ? 'The lights’ USB adapter isn’t answering. Check it is plugged in.' : 'The lights aren’t getting the levels. Check the lighting network.', 'lighting-output');
  }
  // Looks exist but nothing is being sent, so GO would light nothing: the dot says it until sending is turned on. Handing the
  // lights back to a desk is a choice, not a problem, so it isn't flagged.
  let handedBack = false;
  function tellSending() {
    if (cfg.enabled) handedBack = false;
    const away = !!(status.remote || {}).runsOn;
    if (window.KairoLightsSetupLogic.notSending(cfg, away, handedBack)) window.kairoProblem?.('The lights aren’t being sent to. Open Lights and turn on Send to the lights.', 'lighting-not-sending');
    else window.kairoProblemCleared?.('lighting-not-sending');
  }
  // Another PC runs the lights and something needs a person: the status dot says it whatever page is open, and Lights has the buttons.
  let told = '';
  function tellLink() {
    const text = window.KairoLightsLink?.problemText(status.remote) || '';
    if (text === told) return;
    told = text;
    if (text) window.kairoProblem?.(text, 'lighting-link'); else window.kairoProblemCleared?.('lighting-link');
  }
  async function load() {
    const r = await api('');
    if (r.ok) { cfg = r.data.config; take(r.data); }
    render();
  }

  // The Room menu's Lights item says where the lights run when another linked PC is involved (link/live.rs).
  function renderWhere() {
    const btn = document.getElementById('lights-btn');
    if (!btn) return;
    const r = status.remote;
    const text = !r ? '' : r.runsFor ? `for ${r.runsFor}` : `on ${r.runsOn}`;
    let tag = btn.querySelector('.tb-room-where');
    if (!text) { tag?.remove(); return; }
    if (!tag) { tag = el('span', 'tb-room-where'); btn.appendChild(tag); }
    tag.textContent = text;
  }

  // ── Calling scenes ──
  async function go(sceneId, opts = {}) {
    const r = await api('/go', { scene: sceneId, ...(opts.fade != null ? { fade: opts.fade } : {}) });
    if (!r.ok) { window.kairoProblem?.(r.data.message || 'The lights did not change.', 'lighting-go'); return false; }
    take(r.data);
    window.kairoProblemCleared?.('lighting-go');
    if (status.cueError) window.kairoProblem?.(status.cueError, 'lighting-cue');
    render();
    return true;
  }
  // The colours of the mood that went up (none: the lights go back to their look's own). Only groups set to take them change.
  async function colors(c) {
    const r = await api('/colors', { colors: c ? [c.main, c.second] : null });
    if (r.ok) { take(r.data); render(); } else window.kairoProblem?.(r.data.message || 'The lights did not take the mood’s colours.', 'lighting-colors');
  }
  async function blackout(on) {
    const r = await api('/blackout', { on });
    if (r.ok) { take(r.data); render(); window.kairoProblemCleared?.('lighting-blackout'); }
    else window.kairoProblem?.(r.data.message || (on ? 'The lights didn’t black out.' : 'The lights didn’t come back from blackout.'), 'lighting-blackout');
  }
  async function master(level) {
    const r = await api('/master', { level });
    if (r.ok) status = r.data.status;
  }
  const sceneAt = (n) => cfg.scenes[n - 1];
  function callNumber(n) {
    const s = sceneAt(n);
    if (!s) { window.kairoProblem?.(`There is no look ${n} in Lights.`, 'lighting-go'); return; }
    go(s.id);
  }

  // ── From a slide or an item going live (service_live.js sendSlide) ──
  // A slide's own scene is called each time it goes live; the item's scene once, when the item
  // comes up (not on every slide of it).
  // Then a song's section: the look set for Verse, Chorus … in the workspace, whatever the song, called
  // only when it isn't already up (the slides of one chorus don't call it again).
  const SECTION_NAMES = { intro: 'Intro', verse: 'Verse', prechorus: 'Pre-Chorus', chorus: 'Chorus', refrain: 'Chorus', bridge: 'Bridge', tag: 'Tag', solo: 'Solo', outro: 'Outro' };
  function sectionOf(item, index) {
    if (item.type !== 'song') return null;
    const slide = (typeof slidesFor === 'function' ? slidesFor(item) : [])[index];
    const cls = slide && typeof sectionTypeClass === 'function' ? sectionTypeClass(slide.label) : null;
    return cls ? SECTION_NAMES[cls.replace('sec-', '')] || null : null;
  }
  function onSlide(item, index, previousKey) {
    if (!cfg.enabled) return;
    const own = item.slideLights && item.slideLights[index];
    const cameUp = String(previousKey || '').split(':')[0] !== item.id;
    const section = sectionOf(item, index);
    const bySection = section && cfg.sections ? cfg.sections[section] : null;
    const id = own || (cameUp && item.light) || (bySection && bySection !== status.scene ? bySection : null);
    if (id && cfg.scenes.some(s => s.id === id)) go(id);
  }

  // The "Lights" submenu of an item's or a slide's right-click menu: None, then each scene.
  function menuItems(item, index) {
    const chosen = index == null ? item.light : (item.slideLights || {})[index];
    const set = (id) => {
      if (index == null) { if (id) item.light = id; else delete item.light; }
      else {
        const m = Object.assign({}, item.slideLights);
        if (id) m[index] = id; else delete m[index];
        if (Object.keys(m).length) item.slideLights = m; else delete item.slideLights;
      }
      window.KairoService?.saveService?.();
    };
    return [{ label: 'None', selected: !chosen, onClick: () => set(null) },
      ...cfg.scenes.map(s => ({ label: s.name, selected: chosen === s.id, onClick: () => set(s.id) }))];
  }
  const available = () => cfg.enabled && cfg.scenes.length > 0;

  // ── Saving the setup ──
  // Resolves to true once the server has kept the setup (it checks every change), false with `error` set when it refused.
  function save(now) {
    clearTimeout(saveTimer);
    const run = async () => {
      const r = await api('/config', cfg);
      if (r.ok) { error = ''; take(r.data); }
      else {
        // Refused: say why, and go back to what the server kept so nothing on screen is out of step with the lights.
        error = r.data.message || 'The lighting setup was not saved.';
        window.kairoProblem?.(error, 'lighting-save');
        await load();
        window.KairoLightsStudio?.render();
      }
      renderStatus();
      return r.ok;
    };
    if (now) return run();
    saveTimer = setTimeout(run, 500);
    return Promise.resolve(true);
  }

  // Hand back to desk: Kairo stops sending so a desk or console on the same lights has them. It is not flagged as a problem.
  function handBack() {
    handedBack = true;
    cfg.enabled = false;
    return save(true).then(() => { window.KairoLightsStudio?.render(); });
  }

  // The guided setup asks the server to change the setup (add a light, make the moods); the answer carries the new one.
  function adopt(data) {
    if (data && data.config) cfg = data.config;
    take(data || {});
    render();
    window.KairoLightsStudio?.render();
  }

  // ── Settings → Lighting ──
  const host = () => document.getElementById('lighting-panel');
  const field = (label, ...nodes) => { const g = el('div', 'lt-field'); g.append(el('label', 'setting-label', label), ...nodes); return g; };
  const input = (value, onInput, attrs = {}) => {
    const i = el('input', 'setting-input'); Object.assign(i, attrs); i.value = value ?? '';
    i.addEventListener('input', () => onInput(i.value));
    return i;
  };
  const select = (options, value, onChange) => {
    const s = el('select', 'setting-input');
    options.forEach(([v, l]) => s.appendChild(Object.assign(document.createElement('option'), { value: v, textContent: l, selected: v === value })));
    s.addEventListener('change', () => onChange(s.value));
    return s;
  };
  const button = (label, cls, fn, title) => { const b = el('button', 'modal-btn ' + cls, label); b.type = 'button'; if (title) b.title = title; b.addEventListener('click', fn); return b; };
  const section = (title, action, ...body) => {
    const card = el('div', 'settings-section');
    const head = el('div', 'settings-section-head');
    head.appendChild(el('div', 'settings-section-label', title));
    if (action) head.appendChild(action);
    card.appendChild(head);
    card.append(...body);
    return card;
  };


  // Settings → Lighting is short on purpose: the one switch, and the way into Lights, where the lights are set up.
  function lightsCard() {
    const open = button('Open Lights', 'primary', () => window.KairoLightsStudio?.open());
    const row = el('div', 'set-row');
    const text = el('div', 'set-row-text');
    text.append(el('div', 'set-row-title', 'Send to the lights'), Object.assign(el('div', 'set-row-sub lt-state'), { id: 'lt-state' }));
    const side = el('div', 'set-row-side');
    side.appendChild(window.KairoUI.toggle(cfg.enabled, 'Send to the lights', v => { cfg.enabled = v; save(true); }));
    row.append(text, side);
    const rows = el('div', 'set-rows');
    rows.appendChild(row);
    return section('Lighting', open, rows);
  }

  // The fixtures table for someone who knows their universes and channels, drawn in Lights as "Edit by hand".
  // `again` redraws the Lights panel it sits in.
  function handView(again) {
    const add = button('+ Add fixture', 'secondary', () => {
      const universe = cfg.fixtures.length ? cfg.fixtures[cfg.fixtures.length - 1].universe : 1;
      const last = cfg.fixtures.filter(f => f.universe === universe).reduce((m, f) => Math.max(m, f.address + CHANNELS[f.kind] - 1), 0);
      const group = cfg.fixtures.length ? cfg.fixtures[cfg.fixtures.length - 1].group || '' : '';
      cfg.fixtures.push({ id: uid('fx'), name: `Light ${cfg.fixtures.length + 1}`, kind: 'rgb', universe, address: Math.min(last + 1, 510), group });
      again(); save(true);
    });
    const rows = cfg.fixtures.map((f, i) => {
      const r = el('div', 'lt-fixture');
      const group = input(f.group || '', v => { f.group = v.trim(); save(); }, { maxLength: 40, placeholder: 'Front wash' });
      group.setAttribute('list', 'lt-groups');
      group.setAttribute('aria-label', 'Group');
      const kind = select(KINDS, f.kind, v => { f.kind = v; again(); save(); });
      kind.setAttribute('aria-label', 'Type');
      r.append(
        input(f.name, v => { f.name = v; save(); }, { maxLength: 40, ariaLabel: 'Name' }),
        group,
        kind,
        input(f.universe, v => { f.universe = Number(v) || 0; save(); }, { type: 'number', min: 1, ariaLabel: 'Universe' }),
        input(f.address, v => { f.address = Number(v) || 0; save(); }, { type: 'number', min: 1, max: 512, ariaLabel: 'First channel' }),
        Object.assign(button('×', 'secondary lt-remove', () => { cfg.fixtures.splice(i, 1); cfg.scenes.forEach(s => { s.levels = s.levels.filter(l => l.fixture !== f.id); }); again(); save(true); }), { title: `Remove ${f.name}` }));
      r.lastChild.setAttribute('aria-label', `Remove ${f.name}`);
      return r;
    });
    if (rows.length) {
      const cols = el('div', 'lt-fixture lt-cols');
      cols.setAttribute('aria-hidden', 'true');
      ['Name', 'Group', 'Type', 'Universe', 'Channel', ''].forEach(t => cols.appendChild(el('span', '', t)));
      rows.unshift(cols);
    }
    const body = rows.length ? rows : [el('p', 'setting-hint', 'Add each light you want to control, with the universe and first channel set on the light itself.')];
    // Groups already named, offered as you type one.
    const groups = el('datalist'); groups.id = 'lt-groups';
    [...new Set(cfg.fixtures.map(f => f.group).filter(Boolean))].forEach(g => groups.appendChild(Object.assign(document.createElement('option'), { value: g })));
    body.push(groups, el('p', 'setting-hint', 'Lights in the same group are set together when you make a look: name groups by place, such as Front wash, Stage, Audience.'));
    const cueHost = input(cfg.cueHost, v => { cfg.cueHost = v.trim(); save(); }, { spellcheck: false });
    const cuePort = input(cfg.cuePort, v => { cfg.cuePort = Number(v) || 0; save(); }, { type: 'number', min: 1024, max: 65535 });
    const wrap = el('div', 'lt-hand');
    wrap.append(add, ...body, field('Lighting program', cueHost, cuePort),
      el('p', 'setting-hint', 'The lighting program is only for looks that name a cue (page and name); its address is usually this computer, port 21600.'));
    return wrap;
  }

  function renderStatus() {
    const n = document.getElementById('lt-state');
    if (!n) return;
    n.classList.toggle('lt-bad', !!(error || status.error));
    n.textContent = error || status.error || status.cueError
      || (!cfg.enabled ? 'Off. Nothing reaches the lights.'
        : status.blackout ? 'Blackout: the lights are dark.'
        : status.scene ? `Live: ${(cfg.scenes.find(s => s.id === status.scene) || {}).name || ''}${status.fading ? ' (fading)' : ''}` : 'Waiting for a scene.');
  }

  function render() {
    const h = host();
    if (!h) return;
    h.innerHTML = '';
    h.appendChild(lightsCard());
    renderStatus();
  }

  const style = document.createElement('style');
  style.textContent = `
    #lighting-panel { display: flex; flex-direction: column; gap: 10px; }
    .lt-hand { display: flex; flex-direction: column; gap: 6px; }
    .lt-hand > .modal-btn { align-self: flex-start; }
    .lt-field { display: flex; align-items: center; gap: 10px; margin: 6px 0; flex-wrap: wrap; }
    .lt-field > .setting-label { width: 140px; margin: 0; flex: none; }
    .lt-field .setting-input { flex: 0 1 220px; min-width: 0; }
    .lt-field .setting-hint { flex: 1 1 100%; margin: 0 0 0 150px; }
    .lt-fixture { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 112px 60px 60px 32px; align-items: center; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--border); }
    .lt-fixture .setting-input { width: 100%; min-width: 0; padding-left: 8px; padding-right: 8px; }
    .lt-fixture .cs-select-trigger { padding-left: 8px; padding-right: 24px; }
    .lt-fixture .modal-btn { width: 100%; padding-left: 0; padding-right: 0; }
    .lt-fixture .lt-remove { font-size: 16px; line-height: 1; }
    .lt-fixture.lt-cols { border: none; padding: 4px 0 0; font-size: 10px; font-weight: 700; letter-spacing: 0.4px; text-transform: uppercase; color: var(--text-3); }
    .lt-state.lt-bad { color: var(--brand); }
  `;
  document.head.appendChild(style);

  window.KairoLighting = { adopt, api, handView, handBack, reload: load, lastError: () => error, master, config: () => cfg, status: () => status, save: (now) => { const p = save(now); render(); window.KairoLightsStudio?.render(); return p; }, sectionNames: () => [...new Set(Object.values(SECTION_NAMES))], go, colors, callNumber, blackout, onSlide, menuItems, available, sceneNameAt: (n) => (sceneAt(n) || {}).name || '', sceneName: (id) => (cfg.scenes.find(s => s.id === id) || {}).name || '', onLive: (m) => { status = Object.assign(status, { follow: m.follow, moodColors: m.moodColors }); window.KairoLightsStudio?.onStatus(); }, onStatus: (s) => { if (s.cueError && s.cueError !== status.cueError) window.kairoProblem?.(s.cueError, 'lighting-cue'); status = Object.assign(status, s); renderWhere(); tellOutput(); if (s.faders && JSON.stringify(s.faders) !== JSON.stringify(cfg.faders || [])) cfg.faders = s.faders; const h = host(); if (h && h.contains(document.activeElement) && /INPUT|SELECT/.test(document.activeElement.tagName)) { renderStatus(); } else render(); window.KairoLightsSetup?.refreshFaders(); window.KairoLightsStudio?.onStatus(); } };
  const start = () => load();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else setTimeout(start, 0);
  document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('[data-pane="lighting"]')) load(); });
})();
