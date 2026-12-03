// Lighting (Settings → Lighting): fixtures patched to DMX channels, scenes that fade the lights to a
// look, and what calls them. The server (kairo-server lighting.rs) holds the state and sends Art-Net or
// sACN; this page edits the setup and calls scenes.
//
// A scene is called from here (Settings → Lighting → Scenes), from a slide or an item going live
// (right-click → Lights), from a macro step or OSC (/kairo/light-1 … light-9, blackout-on, blackout-off).
//
// Saved by the server in settings.lighting. On a service item: item.light (a scene id, called when
// the item goes live) and item.slideLights ({ [slideIndex]: scene id }, called when that slide goes live).
'use strict';
(function () {
  const { el, toggle } = window.KairoUI;
  const KINDS = [['dimmer', 'Dimmer (1 channel)'], ['rgb', 'RGB (3 channels)'], ['rgbw', 'RGBW (4 channels)']];
  const CHANNELS = { dimmer: 1, rgb: 3, rgbw: 4 };
  let cfg = { enabled: false, protocol: 'artnet', address: '255.255.255.255', cueHost: '127.0.0.1', cuePort: 21600, fixtures: [], scenes: [] };
  let status = {};
  let error = '';
  let openScene = null;
  let saveTimer = null;

  const uid = (p) => p + '-' + Math.random().toString(36).slice(2, 8);
  const api = (path, body) => fetch(`${SERVER}/api/lighting${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(async r => ({ ok: r.ok, data: await r.json().catch(() => ({})) })).catch(() => ({ ok: false, data: { message: 'Kairo could not be reached.' } }));

  // The page's own copy of the setup is the one being edited; the server's is only read at the start.
  function take(data) {
    if (data.status) status = data.status;
  }
  async function load() {
    const r = await api('');
    if (r.ok) { cfg = r.data.config; take(r.data); }
    render();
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
  async function blackout(on) {
    const r = await api('/blackout', { on });
    if (r.ok) { take(r.data); render(); }
  }
  async function master(level) {
    const r = await api('/master', { level });
    if (r.ok) status = r.data.status;
  }
  const sceneAt = (n) => cfg.scenes[n - 1];
  function callNumber(n) {
    const s = sceneAt(n);
    if (!s) { window.kairoProblem?.(`There is no scene ${n} in Settings → Lighting.`, 'lighting-go'); return; }
    go(s.id);
  }

  // ── From a slide or an item going live (service_live.js sendSlide) ──
  // A slide's own scene is called each time it goes live; the item's scene once, when the item
  // comes up (not on every slide of it).
  function onSlide(item, index, previousKey) {
    if (!cfg.enabled) return;
    const own = item.slideLights && item.slideLights[index];
    const cameUp = String(previousKey || '').split(':')[0] !== item.id;
    const id = own || (cameUp ? item.light : null);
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
  function save(now) {
    clearTimeout(saveTimer);
    const run = async () => {
      const r = await api('/config', cfg);
      if (r.ok) { error = ''; take(r.data); } else { error = r.data.message || 'The lighting setup was not saved.'; }
      renderStatus();
    };
    if (now) run(); else saveTimer = setTimeout(run, 500);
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
    const card = el('div', 'st-card settings-section');
    const head = el('div', 'st-card-head');
    head.appendChild(el('div', 'st-card-title settings-section-label', title));
    if (action) head.appendChild(action);
    card.appendChild(head);
    const b = el('div', 'st-card-body'); b.append(...body); card.appendChild(b);
    return card;
  };

  function liveCard() {
    const names = cfg.scenes.map(s => {
      const b = button(s.name, status.scene === s.id ? 'primary lt-live' : 'secondary', () => go(s.id));
      b.setAttribute('aria-pressed', status.scene === s.id ? 'true' : 'false');
      return b;
    });
    const row = el('div', 'lt-scenes');
    if (names.length) row.append(...names); else row.appendChild(el('p', 'setting-hint', 'No scenes yet. Add fixtures, then a scene below.'));
    const master = el('input', 'lt-master'); master.type = 'range'; master.min = '0'; master.max = '100'; master.value = status.master ?? 100;
    master.setAttribute('aria-label', 'Master level');
    const pct = el('span', 'setting-hint', `${master.value}%`);
    master.addEventListener('input', () => { pct.textContent = `${master.value}%`; clearTimeout(master._t); master._t = setTimeout(() => master$(Number(master.value)), 40); });
    const dark = button(status.blackout ? 'Lights back on' : 'Blackout', status.blackout ? 'primary' : 'secondary', () => blackout(!status.blackout));
    const tools = el('div', 'lt-tools'); tools.append(dark, el('span', 'setting-label', 'Master'), master, pct);
    const note = el('p', 'setting-hint lt-state');
    note.id = 'lt-state';
    return section('Lights now', null, row, tools, note);
  }
  const master$ = master;

  function outputCard() {
    const proto = select([['artnet', 'Art-Net'], ['sacn', 'sACN (E1.31)']], cfg.protocol, v => { cfg.protocol = v; if (v === 'artnet' && cfg.address === 'multicast') cfg.address = '255.255.255.255'; render(); save(); });
    const addr = input(cfg.address, v => { cfg.address = v.trim(); save(); }, { placeholder: '192.168.1.50', spellcheck: false });
    const cueHost = input(cfg.cueHost, v => { cfg.cueHost = v.trim(); save(); }, { spellcheck: false });
    const cuePort = input(cfg.cuePort, v => { cfg.cuePort = Number(v) || 0; save(); }, { type: 'number', min: 1024, max: 65535 });
    const hint = cfg.protocol === 'sacn'
      ? 'The lighting node’s address, or "multicast" to send to each universe’s own group.'
      : 'The lighting node’s address, or 255.255.255.255 to reach every node on this network.';
    const on = toggle(cfg.enabled, 'Send lighting', v => { cfg.enabled = v; save(true); });
    const enable = el('div', 'lt-field'); enable.append(el('label', 'setting-label', 'Send lighting'), on);
    return section('Output', null,
      enable, field('Protocol', proto), field('Send to', addr, el('span', 'setting-hint', hint)),
      field('Lighting program', cueHost, cuePort),
      el('p', 'setting-hint', 'The lighting program is only for scenes that name a cue (page and name); its address is usually this computer, port 21600.'));
  }

  function fixturesCard() {
    const add = button('+ Add fixture', 'primary', () => {
      const universe = cfg.fixtures.length ? cfg.fixtures[cfg.fixtures.length - 1].universe : 1;
      const last = cfg.fixtures.filter(f => f.universe === universe).reduce((m, f) => Math.max(m, f.address + CHANNELS[f.kind] - 1), 0);
      cfg.fixtures.push({ id: uid('fx'), name: `Light ${cfg.fixtures.length + 1}`, kind: 'rgb', universe, address: Math.min(last + 1, 510) });
      render(); save(true);
    });
    const rows = cfg.fixtures.map((f, i) => {
      const r = el('div', 'lt-row lt-fixture');
      r.append(
        input(f.name, v => { f.name = v; save(); }, { maxLength: 40, ariaLabel: 'Name' }),
        select(KINDS, f.kind, v => { f.kind = v; render(); save(); }),
        field('Universe', input(f.universe, v => { f.universe = Number(v) || 0; save(); }, { type: 'number', min: 1 })),
        field('Channel', input(f.address, v => { f.address = Number(v) || 0; save(); }, { type: 'number', min: 1, max: 512 })),
        button('Remove', 'secondary', () => { cfg.fixtures.splice(i, 1); cfg.scenes.forEach(s => { s.levels = s.levels.filter(l => l.fixture !== f.id); }); render(); save(true); }));
      return r;
    });
    const body = rows.length ? rows : [el('p', 'setting-hint', 'Add each light you want to control, with the universe and first channel set on the light itself.')];
    return section('Fixtures', add, ...body);
  }

  function scenesCard() {
    const add = button('+ New scene', 'primary', () => {
      const s = { id: uid('scene'), name: `Scene ${cfg.scenes.length + 1}`, fade: 2, levels: cfg.fixtures.map(f => ({ fixture: f.id, level: 100, color: '#ffffff' })), cue: null };
      cfg.scenes.push(s); openScene = s.id; render(); save(true);
    });
    const rows = [];
    cfg.scenes.forEach((s, i) => {
      const r = el('div', 'lt-row lt-scene');
      const fade = input(s.fade, v => { s.fade = Math.max(0, Math.min(60, Number(v) || 0)); save(); }, { type: 'number', min: 0, max: 60, step: 0.5, ariaLabel: 'Fade in seconds' });
      r.append(input(s.name, v => { s.name = v; save(); }, { maxLength: 40, ariaLabel: 'Name' }),
        field('Fade (s)', fade),
        button('Go', 'primary', () => go(s.id)),
        button(openScene === s.id ? 'Done' : 'Edit', 'secondary', () => { openScene = openScene === s.id ? null : s.id; render(); }),
        button('Remove', 'secondary', () => { cfg.scenes.splice(i, 1); render(); save(true); }));
      rows.push(r);
      if (openScene === s.id) rows.push(sceneEditor(s));
      if (i < 9) r.appendChild(el('code', 'lt-key', `light-${i + 1}`));
    });
    if (!rows.length) rows.push(el('p', 'setting-hint', 'A scene is a look for every fixture, with the seconds it takes to fade there. A fixture left out of a scene goes dark.'));
    rows.push(el('p', 'setting-hint', 'OSC and macros call the first nine as /kairo/light-1 to /kairo/light-9, in this order. Right-click a slide or an item in the service and choose Lights to call a scene when it goes live.'));
    return section('Scenes', add, ...rows);
  }

  function sceneEditor(s) {
    const box = el('div', 'lt-editor');
    if (!cfg.fixtures.length) box.appendChild(el('p', 'setting-hint', 'Add a fixture first.'));
    cfg.fixtures.forEach(f => {
      const l = s.levels.find(x => x.fixture === f.id);
      const row = el('div', 'lt-level');
      const inc = document.createElement('input'); inc.type = 'checkbox'; inc.checked = !!l; inc.setAttribute('aria-label', `${f.name} in this scene`);
      inc.addEventListener('change', () => { if (inc.checked) s.levels.push({ fixture: f.id, level: 100, color: '#ffffff' }); else s.levels = s.levels.filter(x => x.fixture !== f.id); render(); save(); });
      row.append(inc, el('span', 'lt-level-name', f.name));
      if (l) {
        const range = el('input'); range.type = 'range'; range.min = '0'; range.max = '100'; range.value = l.level; range.setAttribute('aria-label', `${f.name} level`);
        const pct = el('span', 'setting-hint lt-pct', `${l.level}%`);
        range.addEventListener('input', () => { l.level = Number(range.value); pct.textContent = `${l.level}%`; save(); });
        row.append(range, pct);
        if (f.kind !== 'dimmer') {
          const c = el('input', 'lt-color'); c.type = 'color'; c.value = l.color; c.setAttribute('aria-label', `${f.name} colour`);
          c.addEventListener('input', () => { l.color = c.value; save(); });
          row.appendChild(c);
        }
      }
      box.appendChild(row);
    });
    const cue = s.cue || { page: '', name: '' };
    const upd = () => { s.cue = cue.page.trim() && cue.name.trim() ? { page: cue.page.trim(), name: cue.name.trim() } : null; save(); };
    box.appendChild(field('Lighting program cue', input(cue.page, v => { cue.page = v; upd(); }, { placeholder: 'Page', maxLength: 64 }), input(cue.name, v => { cue.name = v; upd(); }, { placeholder: 'Cue', maxLength: 64 })));
    return box;
  }

  function renderStatus() {
    const n = document.getElementById('lt-state');
    if (!n) return;
    n.classList.toggle('lt-bad', !!(error || status.error));
    n.textContent = error || status.error || status.cueError
      || (!cfg.enabled ? 'Lighting is off. Turn on Send lighting under Output.'
        : status.blackout ? 'Blackout: the lights are dark.'
        : status.scene ? `Live: ${(cfg.scenes.find(s => s.id === status.scene) || {}).name || ''}${status.fading ? ' (fading)' : ''}` : 'Waiting for a scene.');
  }

  function render() {
    const h = host();
    if (!h) return;
    // A page being typed in keeps its place: only redraw from the structure, never while a field is focused for a status refresh.
    h.innerHTML = '';
    h.append(liveCard(), outputCard(), fixturesCard(), scenesCard());
    renderStatus();
  }

  const style = document.createElement('style');
  style.textContent = `
    #lighting-panel { display: flex; flex-direction: column; gap: 10px; }
    .lt-scenes, .lt-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 10px; }
    .modal-btn.lt-live { background: var(--green); border-color: var(--green); color: #fff; }
    .lt-master { width: 180px; }
    .lt-field { display: flex; align-items: center; gap: 10px; margin: 6px 0; flex-wrap: wrap; }
    .lt-field > .setting-label { width: 140px; margin: 0; flex: none; }
    .lt-field .setting-input { flex: 0 1 220px; min-width: 0; }
    .lt-field .setting-hint { flex: 1 1 100%; margin: 0 0 0 150px; }
    .lt-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 8px 0; border-bottom: 1px solid var(--border); }
    .lt-row > .setting-input { flex: 1 1 160px; min-width: 0; max-width: 240px; }
    .lt-row .lt-field { margin: 0; }
    .lt-row .lt-field > .setting-label { width: auto; }
    .lt-row .lt-field .setting-input { width: 80px; flex: none; }
    .lt-key { font-size: 11px; color: var(--text-3, #8b8b96); margin-left: auto; }
    .lt-editor { padding: 6px 0 12px 12px; border-bottom: 1px solid var(--border); }
    .lt-level { display: flex; align-items: center; gap: 10px; padding: 4px 0; }
    .lt-level-name { width: 150px; flex: none; font-size: 13px; }
    .lt-level input[type=range] { flex: 0 1 220px; }
    .lt-pct { width: 40px; margin: 0; }
    .lt-color { width: 36px; height: 26px; padding: 0; border: 1px solid var(--border); border-radius: 6px; background: transparent; }
    .lt-state.lt-bad { color: var(--brand); }
  `;
  document.head.appendChild(style);

  window.KairoLighting = { go, callNumber, blackout, onSlide, menuItems, available, sceneNameAt: (n) => (sceneAt(n) || {}).name || '', sceneName: (id) => (cfg.scenes.find(s => s.id === id) || {}).name || '', onStatus: (s) => { status = Object.assign(status, s); const h = host(); if (h && h.contains(document.activeElement) && /INPUT|SELECT/.test(document.activeElement.tagName)) renderStatus(); else render(); } };
  const start = () => load();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else setTimeout(start, 0);
  document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('[data-pane="lighting"]')) load(); });
})();
