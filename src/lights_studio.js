// KAIRO — the Lights workspace: where the lights are set up and looks are made (Settings → Lighting is only the on/off switch).
//
// The stage shows the lights where they hang. Pick lights (click, Shift, a dragged box or a group), then a colour
// and a brightness; a look can hold still, slowly fade to a second colour and back, or pulse to the beat
// (MIDI clock's tempo, else its own speed). Song sections pick a look for every song: when a Verse,
// Chorus … slide goes live, its look comes up (lighting.js onSlide). Each order-of-service segment can call a
// look as it starts (saved on the segment; the server calls it in its start route).
//
// Opened from the top bar's Room menu (a full in-window view, like Theme Studio), or Settings → Lighting →
// Open Lights. Any other tab leaves it. It edits
// lighting.js's own setup (KairoLighting.config) and saves through it; a look that is live while it is
// edited changes on the lights at once (the server calls the live look again on every change).
'use strict';

(function () {
  const { el } = window.KairoUI;
  const L = () => window.KairoLighting;
  // Whites first, then the colours churches use most; the church's own colours come before these.
  const BASE_SWATCHES = ['#fff4e0', '#ffffff', '#dfe9ff', '#ff9a3c', '#ffc94a', '#ff3b30', '#ff2d78', '#b14dff', '#5b5bff', '#1e90ff', '#22c8e5', '#2fd27a'];
  const EFFECTS = [['still', 'Still'], ['drift', 'Slow fade'], ['pulse', 'Pulse']];
  const groupLabel = (name) => name || 'Lights';   // lights in no group are listed under "Lights"

  let lookFilter = '';
  let controlOpen = null; // which control panel is showing over the workspace: faders, chases, follow, words
  let choosing = false; // asking what controls the lights (lights_control.js)
  let addOpen = false; // the Add lights panel (scan the network) is showing over the workspace
  let addStartedEmpty = false; // that panel opened with no lights yet, so it asks to start sending once there are some
  let midiInputs = []; // the MIDI inputs found: a desk or console among them is what Hand back to desk is for
  let lookId = null;
  let sel = new Set();     // ids of the picked lights
  let altHeld = false;     // Option/Alt is down: dragging a light on the stage moves it
  let stageView = 'top'; // which picture the stage shows: top, front, side or all
  const arranging = () => altHeld && stageView !== 'all';
  let closedGroups = new Set(); // groups folded shut in the lights list
  let busy = false;        // a drag is under way: no redraw until it ends
  let overlay = null;
  let gridEdit = false; // the cue-button grid: false = click fires a button, true = click edits it
  let cueTab = 'buttons'; // under the stage: 'buttons' (the grid) or 'list' (the cue list)
  let cuePos = 0; // the cue GO will call next
  let cueLast = -1; // the cue called last
  let popAt = null; // the grid square whose menu is open: { col, row }
  let renaming = null; // what is being named in the left column: { kind: 'look' | 'group' | 'light', id }

  const cfg = () => L().config();
  const look = () => cfg().scenes.find(s => s.id === lookId) || null;
  const groupOf = (f) => (f.group || '').trim();   // '' = no group, so a group the user names "Lights" stays a group
  const groups = () => {
    const m = new Map();
    cfg().fixtures.forEach(f => { const g = groupOf(f); if (!m.has(g)) m.set(g, []); m.get(g).push(f); });
    return [...m.entries()].map(([name, fixtures]) => ({ name, fixtures }));
  };
  const livePill = () => el('span', 'svc-live-tag', 'Live');   // the app's one live badge (styles.css)
  const uid = (kind) => kind + '-' + Math.random().toString(36).slice(2, 8);
  const save = () => L().save();
  const segs = () => (typeof segmentList !== 'undefined' ? segmentList : []);
  // A look called by a part of the service (null: none), kept on the server.
  function callLook(seg, light) {
    seg.light = light;
    return fetch(`${SERVER}/api/segments/${encodeURIComponent(seg.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ light }) })
      .then(r => { if (!r.ok) throw new Error(String(r.status)); })
      .catch((err) => { kairoLogFailure('segment-light-save-failed')(err); window.kairoProblem?.('The part’s look wasn’t saved.', 'lights-segment'); });
  }

  // ── Undo (undo_steps.js): what is made here. Looks going live, Blackout and the master are not steps. ──
  const LISTS = ['scenes', 'fixtures', 'buttons', 'cueList', 'chases', 'faders', 'swatches'], MAPS = ['sections', 'follow'];
  const steps = window.KairoUndoSteps.track({
    read: () => window.KairoUndoSteps.copy(Object.assign(
      Object.fromEntries(LISTS.map(k => [k, cfg()[k] || []])), Object.fromEntries(MAPS.map(k => [k, cfg()[k] || {}])),
      { parts: Object.fromEntries(segs().map(x => [x.id, x.light || null])) })),
    write(next, was) {
      const differs = (k) => JSON.stringify(next[k]) !== JSON.stringify(was[k]);
      const changed = LISTS.concat(MAPS).filter(differs);
      changed.forEach(k => { cfg()[k] = next[k]; });
      segs().filter(x => next.parts[x.id] !== undefined && next.parts[x.id] !== was.parts[x.id]).forEach(x => callLook(x, next.parts[x.id]));
      const here = new Set(cfg().fixtures.map(f => f.id));
      sel = new Set([...sel].filter(id => here.has(id)));
      if (changed.length) L().save(true);
    },
    changed(moved) {
      if (moved) { renaming = null; popAt = null; if (document.activeElement && overlay && overlay.contains(document.activeElement)) document.activeElement.blur(); }
      render();
    },
  });
  window.KairoUI.undoKeys(() => !!overlay, steps);

  const button = (label, cls, fn, title) => { const b = el('button', cls, label); b.type = 'button'; if (title) b.title = title; b.addEventListener('click', fn); return b; };

  // The state in the look of the first of these lights that is in it; off when none is.
  function stateOf(s, fixtures) {
    const lv = s.levels.find(l => fixtures.some(f => f.id === l.fixture));
    return lv ? { on: true, level: lv.level, color: lv.color, color2: lv.color2 || null } : { on: false, level: 0, color: '#ffffff', color2: null };
  }
  const groupState = (s, g) => stateOf(s, g.fixtures);
  const fxState = (s, f) => stateOf(s, [f]);
  // Picks every light of a group; `add` (Shift) adds to or takes from the picked lights instead of replacing them.
  function pickGroup(g, add) {
    const ids = g.fixtures.map(f => f.id);
    const all = ids.every(i => sel.has(i));
    if (add) ids.forEach(i => (all ? sel.delete(i) : sel.add(i)));
    else sel = all && sel.size === ids.length ? new Set() : new Set(ids);
  }
  // Sets the picked lights; `patch` has any of level, color, color2, or off: true.
  function setPicked(patch) {
    const s = look();
    if (!s || !sel.size) return;
    cfg().fixtures.filter(f => sel.has(f.id)).forEach(f => {
      const i = s.levels.findIndex(l => l.fixture === f.id);
      if (patch.off) { if (i >= 0) s.levels.splice(i, 1); return; }
      const cur = i >= 0 ? s.levels[i] : { fixture: f.id, level: 100, color: '#fff4e0' };
      const next = Object.assign({}, cur, patch);
      if (!next.color2) delete next.color2;
      if (i >= 0) s.levels[i] = next; else s.levels.push(next);
    });
    save();   // redraws the workspace too
  }

  function newLook() {
    const n = cfg().scenes.length + 1;
    const s = { id: uid('look'), name: `Look ${n}`, fade: 2, levels: cfg().fixtures.map(f => ({ fixture: f.id, level: 100, color: '#fff4e0' })), cue: null, effect: { kind: 'still', period: 8 } };
    cfg().scenes.push(s);
    lookId = s.id;
    sel = new Set(cfg().fixtures.map(f => f.id));
    save();
    render();
    overlay?.querySelector('.ls-name')?.select();
  }

  // ── Drawing ──
  function looksColumn() {
    const col = el('div', 'ls-col');
    const head = el('div', 'ls-head');
    head.append(el('div', 'ls-title', `Looks (${cfg().scenes.length})`), button('New look', 'modal-btn secondary', newLook, 'Make a new look'));
    col.appendChild(head);
    // Past eight looks the list scrolls and a filter appears, so the lights below stay in reach.
    const many = cfg().scenes.length > 8;
    if (many) {
      const find = el('input', 'setting-input ls-find');
      find.type = 'text'; find.placeholder = 'Find a look'; find.value = lookFilter; find.setAttribute('aria-label', 'Find a look');
      find.addEventListener('input', () => { lookFilter = find.value; const q = lookFilter.trim().toLowerCase(); list.querySelectorAll('.ls-look').forEach(r => { r.hidden = !!q && !r.dataset.name.includes(q); }); });
      col.appendChild(find);
    }
    const list = el('div', 'ls-looks' + (many ? ' scroll' : ''));
    const live = L().status().blackout ? null : L().status().scene;
    cfg().scenes.forEach((s, i) => {
      if (isNaming('look', s.id)) { list.appendChild(nameLine(s.name, 'Look name', (v) => { s.name = v; })); return; }
      const row = button('', 'ls-look' + (s.id === lookId ? ' active' : ''), () => { lookId = s.id; render(); });
      onRightClick(row, () => { lookId = s.id; render(); return lookMenu(s); });
      const dots = el('span', 'ls-look-dots');
      groups().forEach(g => { const st = groupState(s, g); const d = el('i'); d.style.background = st.on ? st.color : 'transparent'; d.style.opacity = st.on ? Math.max(0.25, st.level / 100) : 1; if (!st.on) d.classList.add('off'); dots.appendChild(d); });
      row.dataset.name = s.name.toLowerCase();
      if (many && lookFilter.trim() && !row.dataset.name.includes(lookFilter.trim().toLowerCase())) row.hidden = true;
      row.append(el('span', 'ls-look-name', s.name), dots);
      if (s.id === live) row.appendChild(livePill());
      if (i < 9) row.title = `OSC and macros: /kairo/light-${i + 1}`;
      list.appendChild(row);
    });
    if (!cfg().scenes.length) list.appendChild(el('p', 'setting-hint', 'No looks yet. Make one for worship, one for preaching, one for the altar call.'));
    col.appendChild(list);
    const used = usedBy(look());
    if (used) col.appendChild(el('p', 'setting-hint ls-used', used));

    col.appendChild(lightsList());
    col.appendChild(controlsList());

    return col;
  }

  // ── Right-click menus: the app's own (service_popovers.js openContextMenu) ──
  const isMac = /Mac/.test(navigator.platform);
  // On a Mac, Control-click is how a right click is sent: on a light it adds to the picked lights, like Ctrl-click elsewhere.
  const ctrlClick = (e) => isMac && e.ctrlKey;
  function onRightClick(node, items, ctrlPick) {
    node.addEventListener('contextmenu', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (ctrlPick && ctrlClick(e)) { ctrlPick(); return; }
      openContextMenu(e.clientX, e.clientY, items());
    });
  }
  // Right click on a light or a group: pick it if it isn't picked yet, then open the menu.
  function onMenu(node, ids, groupName, ctrlPick) {
    onRightClick(node, () => {
      if (!ids.every(i => sel.has(i))) { sel = new Set(ids); render(); }
      return lightsMenu(groupName);
    }, ctrlPick || (() => {}));
  }
  const isNaming = (kind, id) => !!renaming && renaming.kind === kind && renaming.id === id;
  function nameIt(kind, id) { renaming = { kind, id }; render(); const i = overlay && overlay.querySelector('.ls-naming input'); if (i) { i.focus(); i.select(); } }
  // A row of the left column while it is named: Enter or leaving it keeps the name, Escape doesn't.
  function nameLine(value, label, done) {
    const line = el('div', 'ts-field ls-naming'), inp = el('input');
    inp.type = 'text'; inp.value = value; inp.maxLength = 40; inp.setAttribute('aria-label', label);
    let over = false;
    const end = (keep) => {
      if (over) return;
      over = true; renaming = null;
      const v = inp.value.trim();
      inp.blur();
      if (keep && v && v !== value) { done(v); save(); }
      render();
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(e.key === 'Enter'); } });
    inp.addEventListener('blur', () => end(true));
    line.appendChild(inp);
    return line;
  }
  function moveToGroup(name) {
    cfg().fixtures.filter(f => sel.has(f.id)).forEach(f => { f.group = name; });
    save();
  }
  // Renaming keeps Colours pointed at the same lights.
  function renameGroup(from, to) {
    cfg().fixtures.forEach(f => { if (groupOf(f) === from) f.group = to; });
    const fo = cfg().follow;
    ['groups', 'main', 'second'].forEach(k => { if (fo && Array.isArray(fo[k])) fo[k] = [...new Set(fo[k].map(g => (g === from ? to : g)))]; });
    if (closedGroups.delete(from)) closedGroups.add(to);
  }
  // The first name of its kind not taken yet: Group 1, Group 2 …
  const freeName = (word, taken) => { let n = 1; while (taken.includes(`${word} ${n}`)) n++; return `${word} ${n}`; };
  let copied = null;   // { level, color, color2 } or { off: true }, to paste on other lights
  function lightsMenu(groupName) {
    const picked = cfg().fixtures.filter(f => sel.has(f.id)), s = look();
    const whole = groupName && picked.length && picked.every(f => groupOf(f) === groupName);
    const menu = [];
    const names = [];
    if (picked.length === 1) names.push({ label: 'Rename', onClick: () => nameIt('light', picked[0].id) });
    if (whole) names.push({ label: `Rename ${groupName}`, onClick: () => nameIt('group', groupName) });
    names.push({ label: 'Group', submenu: groups().map(g => ({ label: g.name || 'No group', selected: picked.every(f => groupOf(f) === g.name), onClick: () => moveToGroup(g.name) }))
      .concat(groups().some(g => !g.name) ? [] : [{ label: 'No group', onClick: () => moveToGroup('') }])
      .concat([{ label: 'New group', onClick: () => { const n = freeName('Group', groups().map(g => g.name)); moveToGroup(n); nameIt('group', n); } }]) });
    menu.push(names);
    if (s) {
      const st = stateOf(s, picked);
      menu.push([{ label: 'Full', onClick: () => setPicked({ level: 100 }) }, { label: 'Turn off in this look', onClick: () => setPicked({ off: true }) }]);
      menu.push([{ label: 'Copy colour and level', onClick: () => { copied = st.on ? { level: st.level, color: st.color, color2: st.color2 } : { off: true }; } },
        { label: 'Paste colour and level', disabled: !copied, onClick: () => setPicked(copied) }]);
    }
    const placed = picked.filter(f => f.placed);
    if (placed.length) menu.push([{ label: 'Take off the stage', onClick: () => { placed.forEach(f => { f.placed = false; }); save(); } }]);
    return menu;
  }
  const isLive = (id) => !L().status().blackout && L().status().scene === id;
  // GO: the look goes up (out of a blackout if need be). Taking lights out is Blackout's job alone.
  async function goLive(id) {
    if (L().status().blackout) await L().blackout(false);
    await L().go(id);
  }
  function lookMenu(s) {
    return [
      [{ label: 'Go live', onClick: () => goLive(s.id) }],
      [{ label: 'Rename', onClick: () => nameIt('look', s.id) },
        { label: 'Duplicate', onClick: () => { const c = window.KairoUndoSteps.copy(s); c.id = uid('look'); c.name = `${s.name} copy`.slice(0, 40); cfg().scenes.splice(cfg().scenes.indexOf(s) + 1, 0, c); lookId = c.id; save(); } },
        { label: 'Add to the cue list', onClick: () => { cueSteps().push({ id: uid('cue'), scene: s.id }); cueTab = 'list'; save(); } }],
      [{ label: 'Delete', danger: true, onClick: () => removeLook(s.id) }],
    ];
  }
  function stageMenu() {
    const Setup = window.KairoLightsSetupLogic, all = cfg().fixtures;
    return [
      [{ label: 'Select all', disabled: !all.length, onClick: () => { sel = new Set(all.map(f => f.id)); render(); } }, { label: 'Select none', disabled: !sel.size, onClick: () => { sel = new Set(); render(); } }],
      [{ label: 'View', submenu: Setup.VIEWS.map(v => ({ label: Setup.VIEW_LABEL[v], selected: stageView === v, onClick: () => { stageView = v; render(); } })) },
        { label: 'Line up the rest', disabled: all.every(f => f.placed), onClick: lineUp }],
      [{ label: 'Add lights', onClick: openAdd }],
    ];
  }
  function lineUp() {
    window.KairoLightsSetupLogic.lineUp(cfg()).forEach(p => { const f = cfg().fixtures.find(x => x.id === p.id); if (f) Object.assign(f, { x: p.x, y: p.y, placed: true }); });
    save();
  }
  // A square of the cue buttons: its look and how it acts, or a look to put there.
  function squareMenu(col, row) {
    const btns = cfg().buttons, b = btns.find(x => x.col === col && x.row === row);
    const pick = (id) => { if (b) b.scene = id; else btns.push({ id: uid('btn'), scene: id, col, row, mode: 'toggle' }); save(); };
    const lk = { label: b ? 'Look' : 'Add a button for', disabled: !cfg().scenes.length, submenu: cfg().scenes.map(s => ({ label: s.name, selected: !!b && b.scene === s.id, onClick: () => pick(s.id) })) };
    if (!b) return [[lk]];
    const mode = (k, label) => ({ label, selected: b.mode === k, onClick: () => { b.mode = k; save(); } });
    return [[lk], [mode('toggle', 'Click to switch on or off'), mode('flash', 'On only while held')], [{ label: 'Remove', danger: true, onClick: () => { cfg().buttons = btns.filter(x => x !== b); popAt = null; save(); } }]];
  }

  // What calls a look: the segments that start with it, the song sections that bring it up, and its macro / OSC number.
  function usedBy(s) {
    if (!s) return '';
    const parts = [];
    const parts$ = segs().filter(x => x.light === s.id).map(x => x.name);
    if (parts$.length) parts.push(`${parts$.length === 1 ? 'part' : 'parts'} ${parts$.join(', ')}`);
    const secs = Object.entries(cfg().sections || {}).filter(([, id]) => id === s.id).map(([n]) => n);
    if (secs.length) parts.push(`song ${secs.length === 1 ? 'section' : 'sections'} ${secs.join(', ')}`);
    const n = cfg().scenes.indexOf(s) + 1;
    if (n >= 1 && n <= 9) parts.push(`macro and OSC number ${n}`);
    return parts.length ? `Called by ${parts.join('; ')}.` : 'Nothing calls this look yet. Pick it in a part, a song section or a slide (right-click → Lights).';
  }

  // Your lights, by group. A click picks the group on the stage; the dot shows what the open look gives it.
  function lightsList() {
    const box = el('div', 'ls-lights');
    const head = el('div', 'ls-head ls-sub');
    head.append(el('div', 'ls-title', `Lights (${cfg().fixtures.length})`), button('Add lights', 'modal-btn secondary', openAdd, 'Scan the network for lights and add them'));
    box.appendChild(head);
    if (!cfg().fixtures.length) { box.appendChild(el('p', 'setting-hint', 'No lights yet. Choose Add lights to scan the network.')); return box; }
    const s = look();
    groups().forEach(g => {
      const st = s ? groupState(s, g) : { on: false, color: '#ffffff', level: 0 };
      const allIn = g.fixtures.every(f => sel.has(f.id));
      const row = button('', 'ls-light-group' + (allIn ? ' picked' : ''), (e) => { pickGroup(g, e.shiftKey || e.metaKey || e.ctrlKey); render(); }, 'Pick every light in this group');
      row.setAttribute('aria-pressed', allIn ? 'true' : 'false');
      onMenu(row, g.fixtures.map(f => f.id), g.name, () => { pickGroup(g, true); render(); });
      const dot = el('i', 'ls-light-dot'); if (st.on) { dot.style.background = st.color; dot.style.opacity = Math.max(0.3, st.level / 100); } else dot.classList.add('off');
      row.append(dot, el('span', 'ls-light-name', groupLabel(g.name)), el('span', 'ls-light-count', String(g.fixtures.length)));
      const shut = closedGroups.has(g.name);
      const chev = button(shut ? '▸' : '▾', 'ls-chev', () => { if (shut) closedGroups.delete(g.name); else closedGroups.add(g.name); render(); }, shut ? 'Show the lights in this group' : 'Hide the lights in this group');
      chev.setAttribute('aria-expanded', shut ? 'false' : 'true');
      const line = el('div', 'ls-light-line');
      line.append(chev, g.name && isNaming('group', g.name) ? nameLine(g.name, 'Group name', (v) => renameGroup(g.name, v)) : row);
      box.appendChild(line);
      if (!shut) g.fixtures.forEach(f => {
        if (isNaming('light', f.id)) { box.appendChild(nameLine(f.name, 'Light name', (v) => { f.name = v; })); return; }
        const on = sel.has(f.id);
        const fs = s ? fxState(s, f) : { on: false };
        const r = button('', 'ls-light-fx' + (on ? ' picked' : ''), (e) => {
          if (e.shiftKey || e.metaKey || e.ctrlKey) { if (on) sel.delete(f.id); else sel.add(f.id); }
          else sel = on && sel.size === 1 ? new Set() : new Set([f.id]);
          render();
        }, 'Pick this light');
        r.setAttribute('aria-pressed', on ? 'true' : 'false');
        onMenu(r, [f.id], g.name, () => { if (on) sel.delete(f.id); else sel.add(f.id); render(); });
        const d = el('i', 'ls-light-dot small');
        if (fs.on) { d.style.background = fs.color; d.style.opacity = Math.max(0.3, fs.level / 100); } else d.classList.add('off');
        r.append(d, el('span', 'ls-light-name', f.name), el('span', 'ls-light-count', `${f.universe}/${f.address}`));
        box.appendChild(r);
      });
    });
    return box;
  }

  // Controls: the ways to run the lights beyond looks and cues. Each row opens its own panel.
  // [id, name, why, count, what a click does instead of opening a panel here, whether to list it]
  const openMidiSettings = () => showSettingsPane('midi');
  const openChoice = () => { controlOpen = null; choosing = true; render(); };
  const CONTROLS = [
    ['midi', 'MIDI faders', 'Faders are learned in Settings → MIDI.', () => 'Settings', openMidiSettings, () => window.KairoLightsSetupLogic.midiSetUp(settings, cfg())],
    ['chases', 'Chases', 'Go through looks one after another.', () => (cfg().chases || []).length],
    ['follow', 'Colours', 'Lights take the mood’s colours, or the slide’s.', () => window.KairoLightsSetupLogic.groupsInColor(cfg())],
    ['hand', 'Edit by hand', 'Each light’s universe and first channel, for someone who knows them.', () => cfg().fixtures.length],
    ['desk', 'Desk or program', 'For a church whose lighting desk or lighting program has to stay in charge.', () => '', openChoice],
  ];
  function controlsList() {
    const box = el('div', 'ls-lights');
    const head = el('div', 'ls-head ls-sub');
    head.appendChild(el('div', 'ls-title', 'Controls'));
    box.appendChild(head);
    CONTROLS.filter(c => !c[5] || c[5]()).forEach(([id, name, why, count, act]) => {
      const n = count();
      const row = button('', 'ls-light-group', act || (() => { controlOpen = id; addOpen = false; render(); }), why);
      row.append(el('span', 'ls-light-name', name), el('span', 'ls-light-count', n ? String(n) : ''));
      box.appendChild(row);
    });
    return box;
  }
  function controlPanel() {
    const [, name] = CONTROLS.find(c => c[0] === controlOpen);
    const wrap = el('div', 'ls-modal');
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-label', name);
    wrap.addEventListener('click', (e) => { if (e.target === wrap) { controlOpen = null; render(); } });
    const card = el('div', 'ls-modal-card');
    const foot = el('div', 'ls-modal-foot');
    foot.appendChild(button('Done', 'modal-btn primary', () => { controlOpen = null; render(); }));
    card.append(el('div', 'ls-title', name), controlOpen === 'hand' ? L().handView(render) : window.KairoLightsSetup.controlView(controlOpen, render), foot);
    wrap.appendChild(card);
    return wrap;
  }

  // Pressing a cue button: Toggle puts its look up or takes it down; Flash holds it only while pressed.
  // Presses and releases run one after another, so a quick tap can't leave a flash look stuck on.
  let pressChain = Promise.resolve();
  let holding = false;     // a Flash button is held: no redraw until it is let go
  const press = (b, down) => (pressChain = pressChain.then(() => fireButton(b, down)).catch(kairoLogFailure('lights-button-failed')));
  async function fireButton(b, down) {
    const st = L().status();
    const live = !st.blackout && st.scene === b.scene;
    if (b.mode === 'flash') {
      if (down) { flashPrev = { scene: st.scene, blackout: st.blackout }; if (st.blackout) await L().blackout(false); await L().go(b.scene); return; }
      const prev = flashPrev; flashPrev = null;
      if (prev && prev.scene && !prev.blackout) await L().go(prev.scene); else await L().blackout(true);
      return;
    }
    if (!down) return;
    if (live) { await L().blackout(true); return; }
    if (st.blackout) await L().blackout(false);
    await L().go(b.scene);
  }
  let flashPrev = null;

  const GRID_COLS = 6;
  function buttonGrid() {
    const box = el('div', 'ls-grid-wrap');
    const head = el('div', 'ls-head');
    head.append(tabSwitch(), button(gridEdit ? 'Done' : 'Edit buttons', 'modal-btn ' + (gridEdit ? 'primary' : 'secondary'), () => { gridEdit = !gridEdit; popAt = null; render(); }, gridEdit ? 'Back to pressing buttons' : 'Add, change or remove buttons'));
    box.appendChild(head);
    const btns = cfg().buttons || (cfg().buttons = []);
    const rows = Math.min(BUTTON_GRID_ROWS, Math.max(2, ...btns.map(b => b.row + 2)));
    const grid = el('div', 'ls-grid');
    grid.style.gridTemplateColumns = `repeat(${GRID_COLS}, minmax(0, 1fr))`;
    const st = L().status();
    for (let row = 0; row < rows; row++) for (let col = 0; col < GRID_COLS; col++) {
      const b = btns.find(x => x.col === col && x.row === row);
      let cell;
      if (b) {
        const sc = cfg().scenes.find(s => s.id === b.scene);
        const on = !st.blackout && st.scene === b.scene;
        cell = el('button', 'ls-cue-btn' + (on ? ' on' : '') + (popAt && popAt.col === col && popAt.row === row ? ' editing' : ''));
        cell.type = 'button';
        const first = sc && sc.levels[0];
        if (first) cell.style.setProperty('--tint', first.color);
        cell.append(el('span', 'ls-cue-name', sc ? sc.name : 'Missing look'), el('span', 'ls-cue-mode', b.mode === 'flash' ? 'Flash' : 'Toggle'));
        cell.setAttribute('aria-pressed', on ? 'true' : 'false');
        cell.title = gridEdit ? 'Change this button' : (b.mode === 'flash' ? 'Hold to flash this look' : 'Click to switch this look on or off');
        if (gridEdit) cell.addEventListener('click', () => { popAt = { col, row }; render(); });
        else if (b.mode === 'flash') {
          let down = false;
          const release = () => { if (!down) return; down = false; holding = false; press(b, false).then(() => render()); };
          cell.addEventListener('pointerdown', (e) => { if (e.button) return; cell.setPointerCapture(e.pointerId); down = true; holding = true; press(b, true); });
          ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(n => cell.addEventListener(n, release));
          cell.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat && !down) { e.preventDefault(); down = true; holding = true; press(b, true); } });
          cell.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); release(); } });
          cell.addEventListener('blur', release);
        } else {
          // On the press, so it answers at once; Enter or Space from the keyboard sends a click with no pointer.
          cell.addEventListener('pointerdown', (e) => { if (!e.button) press(b, true); });
          cell.addEventListener('click', (e) => { if (e.detail === 0) press(b, true); });
        }
      } else {
        cell = el('button', 'ls-cue-btn empty' + (gridEdit ? ' can' : ''), gridEdit ? '+' : '');
        cell.type = 'button';
        cell.tabIndex = gridEdit ? 0 : -1;
        cell.setAttribute('aria-label', 'Empty square');
        if (gridEdit) cell.addEventListener('click', () => { popAt = { col, row }; render(); });
      }
      onRightClick(cell, () => squareMenu(col, row));
      grid.appendChild(cell);
    }
    box.appendChild(grid);
    if (gridEdit && popAt) box.appendChild(buttonMenu());
    if (!gridEdit && !btns.length) box.appendChild(el('p', 'setting-hint', 'No buttons yet. Right-click a square to add one.'));
    return box;
  }
  const BUTTON_GRID_ROWS = 6;

  // The menu for the open square: which look it calls, Toggle or Flash, or take it off the grid.
  function buttonMenu() {
    const btns = cfg().buttons;
    const at = btns.findIndex(x => x.col === popAt.col && x.row === popAt.row);
    const cur = at >= 0 ? btns[at] : null;
    const menu = el('div', 'ls-bmenu');
    menu.appendChild(el('div', 'ls-title', cur ? 'This button' : 'New button'));
    menu.appendChild(prop('Look', makeSelect([...(cur ? [] : [{ label: 'Choose a look', value: '' }]), ...cfg().scenes.map(s => ({ label: s.name, value: s.id }))], cur ? cur.scene : '', (id) => {
      if (!id) return;
      if (cur) cur.scene = id;
      else btns.push({ id: uid('btn'), scene: id, col: popAt.col, row: popAt.row, mode: 'toggle' });
      save();
    })));
    if (cur) {
      menu.appendChild(prop('When pressed', makeSelect([{ label: 'Click to switch on or off', value: 'toggle' }, { label: 'On only while held', value: 'flash' }], cur.mode, (k) => { cur.mode = k; save(); })));
      menu.appendChild(button('Remove button', 'modal-btn secondary', () => { btns.splice(at, 1); popAt = null; save(); render(); }));
    } else if (!cfg().scenes.length) menu.appendChild(el('p', 'setting-hint', 'Make a look first.'));
    menu.appendChild(button('Close', 'modal-btn secondary', () => { popAt = null; render(); }));
    return menu;
  }

  // Triggers: the looks that come up by themselves (a song's section, an order-of-service segment).
  function triggersPanel() {
    const box = el('div', 'ls-grid-wrap');
    const head = el('div', 'ls-head');
    head.appendChild(tabSwitch());
    box.appendChild(head);
    box.appendChild(el('div', 'ls-title ls-sub', 'Song sections'));
    const secs = el('div', 'ls-sections');
    const looksFor = (now, set) => makeSelect([{ label: 'No change', value: '' }, ...cfg().scenes.map(x => ({ label: x.name, value: x.id }))], cfg().scenes.some(x => x.id === now) ? now : '', set);
    L().sectionNames().forEach(name => secs.appendChild(prop(name, looksFor((cfg().sections || {})[name], (id) => {
      const m = Object.assign({}, cfg().sections);
      if (id) m[name] = id; else delete m[name];
      cfg().sections = m;
      save();
    }))));
    secs.title = 'A slide or an item can still call its own look (right-click → Lights)';
    box.appendChild(secs);

    // Order of service: a look for each segment, called as it starts (the server does it, so Auto-Start and
    // Next call it too). Kept on the segment; the order-of-service editor shows the same choice.
    // A PC that runs the lights for another one shows that PC's, to look at: this PC's own never starts.
    const remote = L().status().remote;
    if (remote && remote.plan) {
      box.appendChild(el('div', 'ls-title ls-sub', `Order of service on ${remote.runsFor}`));
      const list = el('div', 'ls-sections');
      remote.plan.forEach(p => {
        const side = el('span', 'ls-plan-look', p.look || 'No change');
        if (p.status === 'live') side.prepend(livePill());
        list.appendChild(prop(p.name, side));
      });
      box.appendChild(list);
      return box;
    }
    const parts = segs().filter(x => x.included !== false).sort((a, b) => (a.order || 0) - (b.order || 0));
    if (parts.length) {
      box.appendChild(el('div', 'ls-title ls-sub', 'Order of service'));
      const list = el('div', 'ls-sections');
      parts.forEach(seg => list.appendChild(prop(seg.name, looksFor(seg.light, (id) => { callLook(seg, id || null); steps.touched(); }))));
      box.appendChild(list);
    }
    return box;
  }

  // The app's round switch, one chosen.
  function tabs(label, list, now, pick) {
    const seg = el('div', 'ss-tabs');
    seg.setAttribute('role', 'tablist'); seg.setAttribute('aria-label', label);
    list.forEach(([k, name, hint]) => {
      const b = button(name, 'ss-tab' + (now === k ? ' on' : ''), () => pick(k), hint);
      b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(now === k));
      seg.appendChild(b);
    });
    window.KairoGlide?.attach(seg, { tabs: '.ss-tab', lit: () => seg.querySelector('.ss-tab.on'), key: label });
    return seg;
  }
  const tabSwitch = () => tabs('Cue buttons, cue list or triggers', [['buttons', 'Cue buttons'], ['list', 'Cue list'], ['triggers', 'Triggers']], cueTab, (k) => { cueTab = k; popAt = null; render(); });

  // The cue list: looks in the order Next look calls them. The row marked Next is the one it calls.
  async function callCue(i) {
    const c = (cfg().cueList || [])[i];
    if (!c) return;
    const st = L().status();
    if (st.blackout) await L().blackout(false);
    cueLast = i;
    cuePos = i + 1;
    await L().go(c.scene, c.fade != null ? { fade: c.fade } : {});
  }
  const cueSteps = () => cfg().cueList || (cfg().cueList = []);

  function cueListPanel() {
    const box = el('div', 'ls-grid-wrap');
    const head = el('div', 'ls-head');
    head.append(tabSwitch(), button('+ Cue', 'modal-btn secondary', () => {
      const s = look();
      if (!s) return;
      cueSteps().push({ id: uid('cue'), scene: s.id });
      save(); render();
    }, 'Add the open look to the end of the list'));
    box.appendChild(head);
    const cues = cueSteps();
    if (cuePos > cues.length) cuePos = 0;
    const live = L().status();
    const ctl = el('div', 'ls-cue-ctl');
    const go = button('Next look', 'modal-btn primary', () => callCue(cuePos >= cues.length ? 0 : cuePos), 'Call the cue marked Next');
    go.disabled = !cues.length;
    const back = button('Back', 'modal-btn secondary', () => callCue(Math.max(0, cueLast - 1)), 'Call the cue before the last one');
    back.disabled = cueLast <= 0;
    ctl.append(go, back);
    box.appendChild(ctl);
    if (!cues.length) { box.appendChild(el('p', 'setting-hint', 'No cues yet. Open a look, then choose + Cue to add it. Next look calls them in order.')); return box; }
    const list = el('div', 'ls-cuelist');
    cues.forEach((c, i) => {
      const sc = cfg().scenes.find(s => s.id === c.scene);
      const isLive = !live.blackout && i === cueLast && live.scene === c.scene;
      const row = el('div', 'ls-cuerow' + (isLive ? ' live' : '') + (i === cuePos ? ' next' : ''));
      const num = button(String(i + 1), 'ls-cuenum', () => { cuePos = i; render(); }, 'Make this the Next cue');
      const name = el('span', 'ls-cuename', sc ? sc.name : 'Missing look');
      const fade = numBox('', c.fade != null ? c.fade : sc ? sc.fade : 0, { min: 0, max: 60, step: 0.5, unit: 's', title: 'Fade in, seconds', onChange: (v) => { c.fade = Math.max(0, Math.min(60, v)); save(); } });
      fade.classList.add('ls-cuefade');
      fade.querySelector('input').setAttribute('aria-label', `Fade in for cue ${i + 1}, seconds`);
      const up = button('↑', 'ls-icon-mini', () => { if (i > 0) { [cues[i - 1], cues[i]] = [cues[i], cues[i - 1]]; save(); render(); } }, 'Move up');
      const dn = button('↓', 'ls-icon-mini', () => { if (i < cues.length - 1) { [cues[i + 1], cues[i]] = [cues[i], cues[i + 1]]; save(); render(); } }, 'Move down');
      const del = button('×', 'ls-icon-mini', (e) => confirmDeletePopover(e.currentTarget, `Remove cue ${i + 1}, ${sc ? sc.name : 'a missing look'}?`, () => { cues.splice(i, 1); if (cuePos > i) cuePos--; if (cueLast >= i) cueLast--; save(); render(); }), 'Remove this cue');
      up.disabled = i === 0; dn.disabled = i === cues.length - 1;
      row.append(num, name);
      if (isLive) row.appendChild(livePill());
      if (i === cuePos) row.appendChild(el('span', 'ls-cuetag', 'Next'));
      row.append(fade, up, dn, del);
      onRightClick(row, () => [
        [{ label: 'Call now', onClick: () => callCue(i) }, { label: 'Make it next', onClick: () => { cuePos = i; render(); } }],
        [{ label: 'Look', submenu: cfg().scenes.map(x => ({ label: x.name, selected: x.id === c.scene, onClick: () => { c.scene = x.id; save(); } })) }, { label: 'Fade as the look’s', disabled: c.fade == null, onClick: () => { delete c.fade; save(); } }],
        [{ label: 'Move up', disabled: i === 0, onClick: () => up.click() }, { label: 'Move down', disabled: i === cues.length - 1, onClick: () => dn.click() }],
        [{ label: 'Remove', danger: true, onClick: () => del.click() }],
      ]);
      list.appendChild(row);
    });
    box.appendChild(list);
    return box;
  }

  // The stage seen from above: back of stage at the top, the audience at the bottom. Each placed light is a dot
  // where it hangs, lit as the open look has it. Click picks one, Shift adds, a dragged box picks several.
  // Holding Option (Alt) turns dragging on: a picked light and the others picked with it move together. Lights not yet
  // placed wait in the tray under the stage.
  // Above the stage, as in Screens: undo on the left, the view in the middle, what is on the lights on the right.
  // Top, Front, Side and All: the same lights from each direction. Front and Side are where a light's height is set.
  const VIEW_HINT = { top: 'Seen from above', front: 'Seen from the seats', side: 'Seen from the side', all: 'All three together; for picking, not moving' };
  function dock() {
    const V = window.KairoLightsSetupLogic, st = L().status(), up = cfg().scenes.find(x => x.id === st.scene);
    const bar = el('div', 'ss-bar');
    const right = el('div', 'ss-bar-right');
    const away = !!(st.remote || {}).runsOn;   // another linked PC runs the lights: sending is that PC's to switch
    const sending = cfg().enabled || away, live = sending && !st.blackout && up;
    if (V.showHandBack(cfg(), midiInputs, away)) right.appendChild(button('Hand back to desk', 'modal-btn secondary', () => L().handBack(), 'Kairo stops sending, so the lighting desk has the lights'));
    const state = el('span', 'ss-dim', !sending ? 'Not sending — ' : st.blackout ? 'Blackout' : up ? up.name : 'Nothing live');
    if (!sending) state.appendChild(button('Turn on', 'bi-link', () => { cfg().enabled = true; L().save(true); }, 'Send to the lights'));
    right.appendChild(state);
    if (live) right.appendChild(livePill());
    if (!away) {
      const send = window.KairoUI.toggle(!!cfg().enabled, 'Send to the lights', (on) => { cfg().enabled = on; L().save(true); });
      send.title = 'Send to the lights';
      right.appendChild(send);
    }
    bar.append(window.KairoUI.undoButtons(steps), tabs('Stage view', V.VIEWS.map(v => [v, V.VIEW_LABEL[v], VIEW_HINT[v]]), stageView, (v) => { stageView = v; render(); }), right);
    return bar;
  }
  function stage(s) {
    const fx = cfg().fixtures;
    const wrap = el('div', 'ls-stage-wrap');
    const box = el('div', 'ls-stage' + (arranging() ? ' arranging' : '') + (fx.length > 16 ? ' dense' : ''));
    box.tabIndex = 0;
    box.setAttribute('role', 'group');
    const Setup = window.KairoLightsSetupLogic;
    box.setAttribute('aria-label', `Stage, ${stageView === 'top' ? 'seen from above' : stageView === 'all' ? 'all views together' : stageView + ' view'}. Click a light to pick it; drag a box to pick several; Command or Control with A picks all.` + (Setup.canMoveIn(stageView) ? ' Hold Option (Alt) and drag to move lights.' : ' Choose Top, Front or Side to move lights.') + (arranging() ? ' Arrow keys move the picked lights.' : ''));
    Object.entries(Setup.VIEW_EDGES[stageView]).forEach(([side, text]) => box.appendChild(el('span', 'ls-edge ' + side, text)));
    if (stageView === 'all') {
      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('class', 'ls-guides'); svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('aria-hidden', 'true');
      const line = (pts, closed) => { const n = document.createElementNS(NS, closed ? 'polygon' : 'polyline'); n.setAttribute('points', pts.map(([u, v]) => `${u * 100},${v * 100}`).join(' ')); svg.appendChild(n); };
      line(Setup.floorCorners(), true);
      fx.filter(f => f.placed).forEach(f => line(Setup.dropLine(f), false));
      box.appendChild(svg);
    }
    const spots = new Map();
    const rect = () => box.getBoundingClientRect();
    const where = (f) => Setup.project(stageView, f);
    const additive = (e) => e.shiftKey || e.metaKey || e.ctrlKey;

    // The look that is up shows the colour really going out, when a mood or the slide sets it.
    const showing = (f) => {
      const st = Object.assign({}, s ? fxState(s, f) : { on: false });
      const taken = s && L().status().scene === s.id && Setup.takenColor(cfg(), f, L().status());
      if (taken) { st.color = taken; st.color2 = null; }
      return st;
    };
    const paintDot = (dot, st) => {
      if (st.on) { dot.style.background = s.effect?.kind === 'drift' && st.color2 ? `linear-gradient(135deg, ${st.color}, ${st.color2})` : st.color; dot.style.opacity = Math.max(0.2, st.level / 100); dot.style.boxShadow = `0 0 14px ${st.color}`; }
    };
    const dots = [];
    repaintColors = () => dots.forEach(([f, dot]) => paintDot(dot, showing(f)));
    fx.filter(f => f.placed).sort((a, b) => where(a).depth - where(b).depth).forEach(f => {
      const st = showing(f);
      const spot = button('', 'ls-fx' + (sel.has(f.id) ? ' sel' : '') + (st.on ? '' : ' off'), () => {}, `${f.name}  ·  ${f.universe}/${f.address}`);
      const at0 = where(f);
      spot.style.left = `${at0.u * 100}%`;
      spot.style.top = `${at0.v * 100}%`;
      const dot = el('span', 'ls-fx-dot');
      paintDot(dot, st);
      dots.push([f, dot]);
      spot.append(dot, el('span', 'ls-fx-name', f.name));
      spot.setAttribute('aria-pressed', sel.has(f.id) ? 'true' : 'false');
      onMenu(spot, [f.id], groupOf(f), null);
      spot.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault(); e.stopPropagation();
        const add = additive(e);
        const start = { x: e.clientX, y: e.clientY };
        const arr = arranging();
        if (arr && !sel.has(f.id) && !add) sel = new Set([f.id]);
        if (arr) spots.forEach((n, id) => n.classList.toggle('sel', sel.has(id) || id === f.id)); // outline from the first touch, not only after the drop
        const moving = arr ? fx.filter(g => g.placed && (sel.has(g.id) || g.id === f.id)) : [];
        const from = new Map(moving.map(g => [g.id, where(g)]));
        let moved = false;
        busy = true;
        spot.setPointerCapture(e.pointerId);
        const move = (ev) => {
          if (!arr) return;
          const r = rect();
          const dx = (ev.clientX - start.x) / r.width, dy = (ev.clientY - start.y) / r.height;
          if (Math.abs(ev.clientX - start.x) + Math.abs(ev.clientY - start.y) > 4) moved = true;
          if (!moved) return;
          moving.forEach(g => {
            const o = from.get(g.id);
            const patch = Setup.unproject(stageView, o.u + dx, o.v + dy);
            const to = Setup.project(stageView, Object.assign({}, g, patch));
            const n = spots.get(g.id);
            n.style.left = `${to.u * 100}%`; n.style.top = `${to.v * 100}%`;
            g._p = patch;
          });
        };
        const end = () => {
          spot.removeEventListener('pointermove', move);
          spot.removeEventListener('pointerup', end);
          spot.removeEventListener('pointercancel', end);
          busy = false;
          if (moved) { moving.forEach(g => { if (g._p) Object.assign(g, g._p); delete g._p; }); save(); render(); return; }
          if (add) { if (sel.has(f.id)) sel.delete(f.id); else sel.add(f.id); } else sel = new Set([f.id]);
          render();
        };
        spot.addEventListener('pointermove', move);
        spot.addEventListener('pointerup', end);
        spot.addEventListener('pointercancel', end);
      });
      spots.set(f.id, spot);
      box.appendChild(spot);
    });

    // A box dragged over empty stage picks every light it touches.
    onRightClick(box, stageMenu);
    box.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.ls-fx')) return;
      const r = rect();
      const base = additive(e) ? new Set(sel) : new Set();
      const x0 = e.clientX, y0 = e.clientY;
      const band = el('div', 'ls-marquee');
      box.appendChild(band);
      busy = true;
      box.setPointerCapture(e.pointerId);
      const hit = (ev) => {
        const l = Math.min(x0, ev.clientX), t2 = Math.min(y0, ev.clientY), rr = Math.max(x0, ev.clientX), b2 = Math.max(y0, ev.clientY);
        band.style.left = `${l - r.left}px`; band.style.top = `${t2 - r.top}px`; band.style.width = `${rr - l}px`; band.style.height = `${b2 - t2}px`;
        const ids = new Set(base);
        spots.forEach((n, id) => { const c = n.getBoundingClientRect(); const cx = c.left + c.width / 2, cy = c.top + c.height / 2; if (cx >= l && cx <= rr && cy >= t2 && cy <= b2) ids.add(id); n.classList.toggle('sel', ids.has(id)); });
        return ids;
      };
      let last = base;
      const move = (ev) => { last = hit(ev); };
      const end = (ev) => {
        box.removeEventListener('pointermove', move);
        box.removeEventListener('pointerup', end);
        box.removeEventListener('pointercancel', end);
        busy = false;
        band.remove();
        sel = ev.type === 'pointercancel' ? sel : last;
        render();
      };
      box.addEventListener('pointermove', move);
      box.addEventListener('pointerup', end);
      box.addEventListener('pointercancel', end);
    });
    box.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); sel = new Set(fx.map(f => f.id)); render(); requestAnimationFrame(() => overlay && overlay.querySelector('.ls-stage')?.focus()); return; }
      if (!arranging() || !Setup) return;
      const moved = fx.filter(f => f.placed && sel.has(f.id));
      if (!moved.length || !Setup.nudgeIn(stageView, moved[0], e.key)) return;
      e.preventDefault();
      moved.forEach(f => Object.assign(f, Setup.nudgeIn(stageView, f, e.key)));
      save();
      requestAnimationFrame(() => overlay && overlay.querySelector('.ls-stage')?.focus());
    });

    wrap.append(box);
    box.appendChild(el('span', 'ls-hint', Setup.canMoveIn(stageView) ? 'Hold Option (Alt) and drag to move lights' : 'Choose Top, Front or Side to move lights'));

    const waiting = fx.filter(f => !f.placed);
    if (waiting.length) {
      const tray = el('div', 'ls-tray');
      tray.appendChild(el('span', 'ls-tray-label', `Not on the stage (${waiting.length})`));
      waiting.forEach(f => {
        const chip = button(f.name, 'ls-chip' + (sel.has(f.id) ? ' sel' : ''), () => {}, 'Drag onto the stage, or click to pick it');
        chip.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          const start = { x: e.clientX, y: e.clientY };
          let moved = false;
          const ghost = el('div', 'ls-ghost', f.name);
          document.body.appendChild(ghost);
          const at = (ev) => { ghost.style.left = `${ev.clientX}px`; ghost.style.top = `${ev.clientY}px`; };
          at(e);
          busy = true;
          const move = (ev) => { if (Math.abs(ev.clientX - start.x) + Math.abs(ev.clientY - start.y) > 4) moved = true; at(ev); box.classList.toggle('over', !!Setup.placeIn(stageView, rect(), ev.clientX, ev.clientY)); };
          const end = (ev) => {
            document.removeEventListener('pointermove', move);
            document.removeEventListener('pointerup', end);
            document.removeEventListener('pointercancel', end);
            ghost.remove(); box.classList.remove('over'); busy = false;
            const p = ev.type === 'pointercancel' ? null : Setup.placeIn(stageView, rect(), ev.clientX, ev.clientY);
            if (moved && p) { Object.assign(f, p, { placed: true }); sel = new Set([f.id]); save(); }
            else if (!moved) { if (additive(ev)) { if (sel.has(f.id)) sel.delete(f.id); else sel.add(f.id); } else sel = new Set([f.id]); }
            render();
          };
          document.addEventListener('pointermove', move);
          document.addEventListener('pointerup', end);
          document.addEventListener('pointercancel', end);
        });
        onMenu(chip, [f.id], groupOf(f));
        tray.appendChild(chip);
      });
      tray.appendChild(button('Line them up', 'modal-btn secondary', lineUp, 'Put them in a row near the back of the stage'));
      wrap.appendChild(tray);
    }
    return wrap;
  }

  function swatchRow(current, onPick, label) {
    const row = el('div', 'ls-swatches');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', label);
    const own = cfg().swatches || [];
    [...own, ...BASE_SWATCHES.filter(c => !own.includes(c))].forEach(c => {
      const b = button('', 'ls-swatch' + (current && current.toLowerCase() === c ? ' on' : ''), () => onPick(c), c);
      b.style.background = c;
      b.setAttribute('aria-label', c);
      row.appendChild(b);
    });
    const custom = el('input', 'ls-custom');
    custom.type = 'color';
    custom.value = current || '#ffffff';
    custom.title = 'Any colour';
    custom.setAttribute('aria-label', 'Any colour');
    custom.addEventListener('change', () => onPick(custom.value));
    row.appendChild(custom);
    return row;
  }

  // A hue / saturation wheel: drag to choose; the colour is applied when the pointer lifts, so a drag never redraws the wheel.
  function hsvToHex(h, s, v) {
    const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
    return '#' + [f(5), f(3), f(1)].map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
  }
  function hexToHsv(hex) {
    const n = parseInt((hex || '#ffffff').slice(1), 16);
    const r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
    const mx = Math.max(r, g, b), d = mx - Math.min(r, g, b);
    let h = 0;
    if (d) h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: h * 60, s: mx ? d / mx : 0 };
  }
  function colourWheel(current, onPick) {
    const size = 168, c = size / 2;
    const cv = el('canvas', 'ls-wheel');
    cv.width = cv.height = size;
    cv.setAttribute('role', 'img');
    cv.setAttribute('aria-label', 'Colour wheel');
    const g = cv.getContext('2d');
    const img = g.createImageData(size, size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const dx = x - c + 0.5, dy = y - c + 0.5, d = Math.hypot(dx, dy);
      if (d > c) continue;
      const hex = hsvToHex((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360, d / c, 1);
      const o = (y * size + x) * 4, n = parseInt(hex.slice(1), 16);
      img.data[o] = n >> 16 & 255; img.data[o + 1] = n >> 8 & 255; img.data[o + 2] = n & 255; img.data[o + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    const wrap = el('div', 'ls-wheel-wrap');
    const dot = el('i', 'ls-wheel-dot');
    const place = (h, s) => { const a = h * Math.PI / 180; dot.style.left = `${c + Math.cos(a) * s * c}px`; dot.style.top = `${c + Math.sin(a) * s * c}px`; };
    const hs = hexToHsv(current);
    place(hs.h, hs.s);
    dot.style.display = current ? '' : 'none';
    wrap.append(cv, dot);
    let last = null;
    const at = (e) => {
      const r = cv.getBoundingClientRect();
      let dx = (e.clientX - r.left) * size / r.width - c, dy = (e.clientY - r.top) * size / r.height - c;
      const d = Math.min(Math.hypot(dx, dy), c);
      const h = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
      dot.style.display = '';
      place(h, d / c);
      last = hsvToHex(h, d / c, 1);
    };
    cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); at(e); });
    cv.addEventListener('pointermove', (e) => { if (cv.hasPointerCapture(e.pointerId)) at(e); });
    cv.addEventListener('pointerup', (e) => { at(e); onPick(last); });
    return wrap;
  }

  // The right panel, drawn with the inspector's own pieces (theme_studio_fields.js), as in Screens and Theme Studio. The
  // colour wheel and quick colours are the Lights' own.
  let folded = false;
  function properties(s) {
    if (!folded) { folded = true; closedSections.add('lights/Lighting program'); }   // rarely needed: starts folded
    const box = el('div', 'ls-props ss-props');
    const sf = cfg().fixtures.filter(f => sel.has(f.id));
    const names = [...new Set(sf.map(groupOf))];
    const whole = names.length === 1 && sf.length === cfg().fixtures.filter(f => groupOf(f) === names[0]).length;
    box.append(kindHeader('light', !sf.length ? 'No lights picked' : sf.length === 1 ? sf[0].name : whole ? groupLabel(names[0]) : `${sf.length} lights`), lightSection(s, sf), lookSection(s), programSection(s));
    return box;
  }
  function lookSection(s) {
    const name = el('input'); name.type = 'text'; name.value = s.name; name.maxLength = 40; name.setAttribute('aria-label', 'Look name');
    name.addEventListener('input', () => { s.name = name.value.trim() || s.name; save(); const row = overlay?.querySelector('.ls-look.active .ls-look-name'); if (row) row.textContent = s.name; });
    const eff = s.effect || { kind: 'still', period: 8 };
    const kind = makeSelect(EFFECTS.map(([value, label]) => ({ label, value })), eff.kind, (k) => { s.effect = Object.assign({ period: 8 }, s.effect, { kind: k }); save(); });
    const rows = [prop('Name', name), prop('Effect', kind)];
    const times = [numBox('Fade in', s.fade, { min: 0, max: 60, step: 0.5, unit: 's', onChange: (v) => { s.fade = v; save(); } })];
    if (eff.kind !== 'still') times.push(numBox(eff.kind === 'pulse' ? 'Beat' : 'Speed', eff.period, { min: 0.5, max: 30, step: 0.5, unit: 's',
      title: eff.kind === 'pulse' ? 'Follows MIDI clock when your tracks send it; otherwise one pulse every this many seconds' : '', onChange: (v) => { s.effect = Object.assign({}, eff, { period: v }); save(); } }));
    rows.push(fieldRow(times, { cols: 2 }));
    rows.push(button('Delete look', 'ts-field-btn danger', (e) => confirmDeletePopover(e.currentTarget, `Delete “${s.name}”?`, () => removeLook(s.id))));
    return section('lights', 'Look', ...rows);
  }
  // Optional: a cue in a lighting program that takes OSC, fired with the look.
  function programSection(s) {
    const cue = Object.assign({ page: '', name: '' }, s.cue);
    const set = () => { s.cue = cue.page.trim() && cue.name.trim() ? { page: cue.page.trim(), name: cue.name.trim() } : null; save(); };
    const field = (key, label) => { const i = el('input'); i.type = 'text'; i.value = cue[key]; i.maxLength = 64; i.setAttribute('aria-label', `Lighting program ${label.toLowerCase()}`); i.addEventListener('input', () => { cue[key] = i.value; set(); }); return prop(label, i); };
    const sec = section('lights', 'Lighting program', field('page', 'Page'), field('name', 'Cue'));
    sec.title = 'Optional: this look also starts a cue in another lighting program';
    return sec;
  }
  function lightSection(s, sf) {
    const box = el('div', 'ls-controls');
    if (!sf.length) {
      box.appendChild(el('p', 'setting-hint', 'Pick lights on the stage.'));
    } else {
      const st = fxState(s, sf[0]);
      const pad = el('div', 'ls-pad');
      // Dimmer: a tall fader with Off and Full under it.
      const dim = el('div', 'ls-dimmer');
      const start = st.on ? st.level : 0;
      const track = el('div', 'ls-vtrack');
      track.tabIndex = 0;
      track.setAttribute('role', 'slider');
      track.setAttribute('aria-label', 'Brightness');
      track.setAttribute('aria-orientation', 'vertical');
      track.setAttribute('aria-valuemin', '0'); track.setAttribute('aria-valuemax', '100'); track.setAttribute('aria-valuenow', String(start));
      const fill = el('div', 'ls-vfill'); const knob = el('i', 'ls-vknob');
      track.append(fill, knob);
      const pct = el('span', 'ls-pct ls-dim-pct', `${start}%`);
      let val = start;
      const draw = (v) => { val = v; fill.style.height = `${v}%`; knob.style.bottom = `calc(${v}% - 7px)`; pct.textContent = `${v}%`; track.setAttribute('aria-valuenow', String(v)); };
      draw(start);
      const apply = () => setPicked({ level: val });
      const from = (e) => { const r = track.getBoundingClientRect(); draw(Math.round(Math.max(0, Math.min(100, (r.bottom - e.clientY) / r.height * 100)))); };
      track.addEventListener('pointerdown', (e) => { track.setPointerCapture(e.pointerId); from(e); });
      track.addEventListener('pointermove', (e) => { if (track.hasPointerCapture(e.pointerId)) from(e); });
      track.addEventListener('pointerup', (e) => { from(e); apply(); });
      track.addEventListener('keydown', (e) => {
        const d = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 5 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -5 : 0;
        if (!d) return;
        e.preventDefault();
        draw(Math.max(0, Math.min(100, val + d)));
        clearTimeout(track._t); track._t = setTimeout(apply, 300);
      });
      const both = el('div', 'ls-dim-btns');
      both.append(button('Off', 'modal-btn secondary', () => setPicked({ off: true })), button('Full', 'modal-btn secondary', () => setPicked({ level: 100 })));
      dim.append(el('span', 'ls-label', 'Dimmer'), track, pct, both);
      const col = el('div', 'ls-colour');
      col.append(el('span', 'ls-label', 'Colour'), colourWheel(st.on ? st.color : null, c => setPicked({ color: c })));
      pad.append(dim, col);
      box.appendChild(pad);
      box.appendChild(el('span', 'ls-label', 'Quick colours'));
      box.appendChild(swatchRow(st.on ? st.color : null, c => setPicked({ color: c }), 'Colour'));
      const own = cfg().swatches || [];
      if (st.on && !own.includes(st.color.toLowerCase()) && !BASE_SWATCHES.includes(st.color.toLowerCase())) {
        box.appendChild(button('Save this colour', 'modal-btn secondary ls-save-color', () => { cfg().swatches = [st.color.toLowerCase(), ...own].slice(0, 24); save(); render(); }));
      }
      if (s.effect?.kind === 'drift') {
        box.appendChild(el('div', 'ls-label ls-gap', 'Fades to'));
        box.appendChild(swatchRow(st.color2, c => setPicked({ color2: c }), 'Fades to'));
      }
    }
    return section('lights', 'Colour and level', box);
  }

  // The live dock under the stage: the look GO puts up, Blackout, GO, Master.
  function liveStrip() {
    const st = L().status();
    const bar = el('div', 'ls-livebar');
    const sel = look();
    const go = button('GO', 'ls-go', () => { if (sel) goLive(sel.id); }, !sel ? 'Make a look first' : `Put “${sel.name}” on the lights`);
    go.disabled = !sel;
    // The look GO will put up: pick it here (it is also the one open for editing).
    const pick = el('label', 'ts-field ts-labeled-field ls-pick');
    const dd = makeSelect(cfg().scenes.length ? cfg().scenes.map(x => ({ label: x.name + (isLive(x.id) ? '  ·  live' : ''), value: x.id })) : [{ label: 'No look yet', value: '' }], sel ? sel.id : '', (id) => { lookId = id; render(); });
    dd.setAttribute('aria-label', 'Look');
    dd.disabled = !cfg().scenes.length;
    pick.title = 'The look GO puts on the lights';
    pick.append(dd);
    // The one way to put the lights out. It keeps its name and place; while it is on it is filled, and pressing it again brings the lights back.
    const dark = button('Blackout', 'modal-btn ls-blackout' + (st.blackout ? ' on' : ''), () => L().blackout(!st.blackout), st.blackout ? 'Blackout is on. Press to bring the lights back' : 'Put every light out');
    dark.setAttribute('aria-pressed', String(!!st.blackout));
    const range = el('input'); range.type = 'range'; range.min = '0'; range.max = '100'; range.value = st.master ?? 100;
    range.className = 'ls-master';
    range.setAttribute('aria-label', 'Master level');
    const pct = el('span', 'ls-pct', `${range.value}%`);
    range.addEventListener('input', () => { pct.textContent = `${range.value}%`; clearTimeout(range._t); range._t = setTimeout(() => L().master(Number(range.value)), 40); });
    range.title = 'Master level';
    const sun = el('span', 'ls-master-icon');
    sun.title = 'Master level';
    sun.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>';
    const left = el('div', 'ls-dock-side'); left.append(pick, dark);
    const right = el('div', 'ls-dock-side'); right.append(sun, range, pct);
    bar.append(left, go, right);
    return bar;
  }

  function removeLook(id) {
    const i = cfg().scenes.findIndex(x => x.id === id);
    if (i < 0) return;
    cfg().scenes.splice(i, 1);
    const m = Object.assign({}, cfg().sections);
    Object.keys(m).forEach(k => { if (m[k] === id) delete m[k]; });
    cfg().sections = m;
    // Chase steps and sliders that used this look go with it.
    (cfg().chases || []).forEach(c => { c.steps = c.steps.filter(x => x.scene !== id); });
    cfg().faders = (cfg().faders || []).filter(f => !(f.target.kind === 'scene' && f.target.id === id));
    cfg().buttons = (cfg().buttons || []).filter(b => b.scene !== id);
    cfg().cueList = (cfg().cueList || []).filter(c => c.scene !== id);
    cuePos = Math.min(cuePos, cfg().cueList.length); cueLast = -1;
    segs().filter(x => x.light === id).forEach(x => callLook(x, null));
    lookId = (cfg().scenes[i] || cfg().scenes[i - 1] || {}).id || null;
    save();
  }
  const leaveChoice = () => { choosing = false; render(); };
  // Escape closes whatever is open over the Lights (a menu or a field being typed in takes it first).
  function escape(e) {
    if (e.key !== 'Escape' || !overlay || e.defaultPrevented || document.querySelector('.svc-popover:not(.hidden), .modal:not(.hidden)')) return;
    if (e.target.matches && e.target.matches('input:not([type=range]):not([type=checkbox])')) { e.target.blur(); return; }
    if (controlOpen) { controlOpen = null; render(); } else if (addOpen) closeAdd(); else if (choosing) leaveChoice(); else if (popAt) { popAt = null; render(); } else return;
    e.preventDefault();
  }
  function openAdd() { window.KairoLightsSetup.rescan(); controlOpen = null; addStartedEmpty = !cfg().fixtures.length; addOpen = true; render(); }
  function closeAdd() { addOpen = false; render(); }

  // The Add lights panel: scans the network when it opens and lists what answers.
  function addPanel() {
    const wrap = el('div', 'ls-modal');
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-label', 'Add lights');
    wrap.addEventListener('click', (e) => { if (e.target === wrap) closeAdd(); });
    const card = el('div', 'ls-modal-card');
    const form = window.KairoLightsSetup.addView(render, { startedEmpty: addStartedEmpty });
    const foot = el('div', 'ls-modal-foot');
    foot.appendChild(button('Done', 'modal-btn ' + (form.dataset.primary === 'done' ? 'primary' : 'secondary'), closeAdd));
    card.append(el('div', 'ls-title', 'Add lights'), form, foot);
    wrap.appendChild(card);
    return wrap;
  }
  async function starterLooks() {
    const r = await window.KairoLighting.api('/moods', {});
    if (r.ok && r.data.config) { window.KairoLighting.adopt(r.data); window.kairoProblemCleared?.('lights-starter'); }
    else if (!r.ok) window.kairoProblem?.(r.data.message || 'The starter looks weren’t made.', 'lights-starter');
    render();
  }

  function render() {
    if (!overlay || busy) return;
    steps.touched();
    if (overlay.contains(document.activeElement) && document.activeElement.matches('input[type=text], input:not([type]), input[type=number]')) return; // typing: keep the field
    if (lookId && !look()) lookId = null;
    if (!lookId && cfg().scenes.length) lookId = cfg().scenes[0].id;
    const s = look();
    const panel = overlay.querySelector('.ls-panel');
    const kept = panel.querySelector('.ls-modal-card');
    const scrolled = kept ? kept.scrollTop : 0;
    const SCROLLERS = ['.ls-col', '.ls-props', '.ls-center-in', '.ls-looks.scroll'];
    const tops = SCROLLERS.map(q => (panel.querySelector(q) || {}).scrollTop || 0);
    shown = statusKey();
    const masterFocused = document.activeElement && document.activeElement.classList.contains('ls-master');
    panel.innerHTML = '';
    repaintColors = null;
    const C = window.KairoLightsControl;
    if (choosing || C.external()) {
      const body = el('div', 'ls-body ls-body-empty');
      const center = el('div', 'ls-center');
      const inner = el('div', 'ls-center-in');
      const away = remoteBar();
      if (choosing) {
        body.style.gridTemplateColumns = 'minmax(0, 1fr)';
        inner.appendChild(C.chooser((id) => { choosing = false; if (id === 'kairo' && !cfg().fixtures.length) openAdd(); else render(); }, leaveChoice));
      } else {
        body.appendChild(C.side({ redraw: render }));
        inner.appendChild(C.looks({ redraw: render, remove: removeLook }));
      }
      if (away) inner.prepend(away);
      center.appendChild(inner);
      body.appendChild(center);
      panel.appendChild(body);
      return;
    }
    // Three columns, like Theme Studio: looks on the left, the stage in the middle, the picked lights' and
    // the look's settings on the right.
    const body = el('div', 'ls-body');
    const center = el('div', 'ls-center');
    const inner = el('div', 'ls-center-in');
    if (s) { inner.append(stage(s), cueTab === 'list' ? cueListPanel() : cueTab === 'triggers' ? triggersPanel() : buttonGrid()); }
    else {
      const none = el('div', 'ls-empty');
      none.appendChild(el('p', 'setting-hint', cfg().fixtures.length ? 'Make a look with + New look, or start from the usual ones.' : 'No lights yet. Scan the network to find them.'));
      none.appendChild(cfg().fixtures.length ? button('Make starter looks', 'modal-btn primary', starterLooks, 'Welcome, Worship, Prayer, Preaching and Off, from your lights') : button('Add lights', 'modal-btn primary', openAdd));
      inner.appendChild(none);
    }
    // The stage fills the middle; the live dock floats over its bottom, like Theme Studio's tools.
    const away = remoteBar();
    if (away) inner.prepend(away);
    center.classList.add('ls-docked');
    center.append(dock(), inner, liveStrip());
    if (!s) { body.classList.add('ls-body-empty'); body.append(looksColumn(), center); }
    else body.append(looksColumn(), center, properties(s));
    panel.appendChild(body);
    SCROLLERS.forEach((q, i) => { const n = panel.querySelector(q); if (n && tops[i]) n.scrollTop = tops[i]; });
    if (masterFocused) panel.querySelector('.ls-master')?.focus();
    if (controlOpen) { panel.appendChild(controlPanel()); const m = panel.querySelector('.ls-modal-card'); if (m) m.scrollTop = scrolled; }
    else if (addOpen) { panel.appendChild(addPanel()); const m = panel.querySelector('.ls-modal-card'); if (m) m.scrollTop = scrolled; }
  }

  // Linked PCs (link/live.rs): where the lights run when another PC is involved. On the director, what is pressed
  // here goes to the PC that runs them and the live look shown is that PC's; on that PC, a line says so.
  function remoteBar() {
    const r = L().status().remote;
    if (!r) return null;
    const bar = el('div', 'ls-remote');
    const act = (text, method, path, body, primary) => {
      const b = el('button', `modal-btn ${primary ? 'primary' : 'secondary'}`, text);
      b.type = 'button';
      b.addEventListener('click', async () => {
        b.disabled = true;
        const a = await fetch('/api/link' + path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
          .then(async x => ({ ok: x.ok, data: await x.json().catch(() => ({})) })).catch(() => ({ ok: false, data: {} }));
        if (a.ok) window.kairoProblemCleared?.('lighting-link-act');
        else { b.disabled = false; window.kairoProblem?.(a.data.message || 'That didn\u2019t work. Try again.', 'lighting-link-act'); }
      });
      return b;
    };
    if (r.runsFor) {
      bar.append(el('span', '', r.connected
        ? `This PC runs the lights for ${r.runsFor}. Its cues play here, and you can change them by hand. ${window.KairoLightsLink.planText(r.plan)}`.trim()
        : `${r.runsFor} isn\u2019t answering. You still run the lights here, by hand.`));
    } else if ('state' in r) {
      const now = window.KairoLightsLink.nowText(r.state), missed = r.missed || [];
      if (!r.connected) {
        bar.append(el('span', '', `${r.runsOn} isn\u2019t answering. The lights hold their look.${now}${missed.length ? ` Not sent: ${missed.map(m => m.what).join(', ')}.` : ''}`));
        const take = act('Take over', 'PUT', '/owner', { area: 'lights', peer: null }, true);
        take.title = `The lights run from this PC. If ${r.runsOn} is still on, switch its sending off.`;
        bar.append(take);
      } else if (missed.length) {
        bar.append(el('span', '', `${missed.map(m => `${m.what} didn\u2019t reach the lights: ${m.why}.`).join(' ')}${now}`),
          act('Send now', 'POST', '/missed', { send: true }, true), act('Leave it', 'POST', '/missed', { send: false }));
      } else {
        bar.append(el('span', '', r.state && r.state.on === false
          ? `Lights run on ${r.runsOn}, but sending is off there.`
          : `Lights run on ${r.runsOn}. What you press here goes there.${now}`));
        const left = window.KairoLightsLink.leftText(r);
        if (left) bar.append(el('span', '', left));
      }
    } else {
      bar.append(el('span', '', `${r.runsOn} runs the lights. You can make and try looks here with Send to the lights off.`));
    }
    return bar;
  }

  // The live look, blackout and master follow the lights. Only a change to those redraws, and not while a slider or
  // a Flash button is held (it redraws when let go). Follow updates change nothing drawn here.
  let shown = '';
  let sliding = false;
  const statusKey = () => { const st = L().status(); return JSON.stringify([st.scene, st.blackout, st.master, st.remote]); };
  // The colours a mood or the slide sets change about five times a second while they ease: only the stage's dots are painted
  // again, so a button being pressed is never swapped out from under the pointer.
  let repaintColors = null;
  function onStatus() {
    if (!overlay || busy || sliding || holding) return;
    if (statusKey() !== shown) render(); else repaintColors?.();
  }
  function slideStart(e) { if (e.target.matches && e.target.matches('input[type=range], .ls-vtrack')) sliding = true; }
  // After the release has reached the slider, which keeps its last value then.
  function slideEnd() { if (!sliding) return; sliding = false; setTimeout(onStatus, 0); }

  // Option (Alt) held: the stage lets lights be dragged into place.
  function trackAlt(e) {
    const h = e.type === 'blur' ? false : e.altKey;
    if (h === altHeld) return;
    altHeld = h;
    overlay?.querySelector('.ls-stage')?.classList.toggle('arranging', arranging());
  }
  // A full in-window view under the top bar, like Theme Studio: the dashboard is swapped out while it shows.
  // With no lights yet it opens the Add lights panel by itself.
  // quiet: only showing the workspace (the app tutor), so no scan and no Add lights window.
  function open({ quiet = false } = {}) {
    if (overlay) return;
    addOpen = false; busy = false; sliding = false; holding = false;
    // Kairo controls the lights itself: with none here yet it opens the scan, unless another linked PC runs them, or the church
    // chose a desk or a lighting program instead (Controls).
    const elsewhere = !!(L().status().remote || {}).runsOn;
    const outside = window.KairoLightsControl.external();
    choosing = false;
    if (!quiet && !outside && !cfg().fixtures.length && !elsewhere) window.KairoLightsSetup.rescan(), addStartedEmpty = !cfg().fixtures.length, addOpen = true;
    settingsModal?.classList.add('hidden');
    if (typeof looksModal !== 'undefined' && looksModal && !looksModal.classList.contains('hidden') && typeof closeThemeStudio === 'function') closeThemeStudio();
    overlay = el('div', 'ls-overlay');
    overlay.setAttribute('role', 'region');
    overlay.setAttribute('aria-label', 'Lights');
    overlay.appendChild(el('div', 'ls-panel'));
    ['keydown', 'keyup', 'blur'].forEach(n => window.addEventListener(n, trackAlt));
    document.addEventListener('keydown', escape);
    steps.start();
    overlay.addEventListener('pointerdown', slideStart, true);
    window.addEventListener('pointerup', slideEnd, true);
    window.addEventListener('pointercancel', slideEnd, true);
    document.body.appendChild(overlay);
    document.querySelector('.main-layout')?.classList.add('hidden-el');
    document.getElementById('lights-btn')?.classList.add('active');
    if (!lookId) sel = new Set(cfg().fixtures.map(f => f.id));
    render();
    fetch(`${SERVER}/api/midi/inputs`).then(kairoReply).then(d => { midiInputs = d.inputs || []; render(); }).catch(kairoLogFailure('midi-inputs-failed'));
  }
  function close$() {
    if (!overlay) return;
    ['keydown', 'keyup', 'blur'].forEach(n => window.removeEventListener(n, trackAlt));
    document.removeEventListener('keydown', escape);
    steps.end(); renaming = null;
    window.removeEventListener('pointerup', slideEnd, true);
    window.removeEventListener('pointercancel', slideEnd, true);
    altHeld = false; busy = false; sliding = false; holding = false;
    overlay.remove();
    overlay = null;
    document.getElementById('lights-btn')?.classList.remove('active');
    if (typeof looksModal === 'undefined' || !looksModal || looksModal.classList.contains('hidden')) document.querySelector('.main-layout')?.classList.remove('hidden-el');
  }
  // The Lights tab opens it; any other tab (Bible, Slides … Theme Studio) leaves it first.
  document.getElementById('lights-btn')?.addEventListener('click', () => (overlay ? close$() : open()));
  document.querySelectorAll('.tb-studio-btn').forEach(b => {
    if (b.id !== 'lights-btn' && b.closest('.tb-group')) b.addEventListener('click', close$, true);
  });

  const style = document.createElement('style');
  style.textContent = `
    .ls-overlay { position: fixed; top: var(--topbar-h); left: 0; right: 0; bottom: 0; z-index: 60; background: var(--bg); display: flex; }
    .ls-panel { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: hidden; }
    .ls-modal { position: absolute; inset: 0; z-index: 20; background: rgba(0,0,0,0.55); display: flex; align-items: center; justify-content: center; padding: var(--space-6); }
    .ls-modal-card { width: min(680px, 100%); min-height: min(300px, 100%); max-height: 100%; display: flex; flex-direction: column; overflow-y: auto; background: var(--bg); border: 1px solid var(--border-md); border-radius: var(--radius-lg); padding: var(--space-4) 18px var(--space-5); gap: var(--space-3); }
    .ls-modal-card > * { flex: none; }
    .ls-modal-foot { margin-top: auto; display: flex; justify-content: flex-end; padding-top: var(--space-3); border-top: 1px solid var(--border); }
    .ls-empty { display: flex; flex-direction: column; align-items: center; gap: var(--space-3); margin: var(--space-10) auto; text-align: center; }
    .ls-livebar { position: absolute; left: 50%; bottom: 18px; transform: translateX(-50%); width: max-content; max-width: calc(100% - 24px); box-sizing: border-box; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: var(--space-4); padding: var(--space-2) var(--space-4); border-radius: 999px; background: rgba(20,20,22,0.94); border: 1px solid var(--border-md); box-shadow: 0 8px 28px rgba(0,0,0,0.5); z-index: 2; }
    .ls-dock-side { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }   /* both sides the same width, so GO stays in the middle */
    .ls-livebar :is(.ls-pick, .modal-btn) { box-sizing: border-box; height: 34px; border-radius: 999px; }
    .ls-livebar .modal-btn { width: 116px; flex: none; white-space: nowrap; text-align: center; padding: 0 var(--space-2); }
    .ls-livebar .ls-pct { width: 38px; text-align: right; white-space: nowrap; flex: none; }
    .ls-go { flex: none; width: 52px; height: 52px; padding: 0; border-radius: 50%; border: none; background: var(--brand); color: #fff; font: inherit; font-size: var(--fs-base); font-weight: 800; letter-spacing: 0.5px; cursor: pointer; box-shadow: 0 2px 10px rgba(0,0,0,0.4); }
    .ls-go:disabled { opacity: 0.4; cursor: default; }
    .ls-livebar .ls-blackout { background: transparent; border: 1px solid var(--red); color: var(--red); }
    .ls-livebar .ls-blackout.on { background: var(--red); color: #fff; }
    .ls-master-icon { display: inline-flex; color: var(--text-2); }
    .ls-pick { width: 150px; flex: none; padding: 0 14px; }
    .ls-master { flex: 1; min-width: 0; width: 110px; }
    .ls-body { flex: 1; min-height: 0; display: grid; grid-template-columns: 300px minmax(0, 1fr) 300px; }
    .ls-body-empty { grid-template-columns: 300px minmax(0, 1fr); }
    .ls-col { border-right: 1px solid var(--border); padding: 14px; overflow-y: auto; display: flex; flex-direction: column; gap: var(--space-2); }
    .ls-head { display: flex; align-items: center; justify-content: space-between; }
    .ls-title { font-size: var(--fs-md); font-weight: 700; color: var(--text); }
    .ls-sub { margin-top: 14px; }
    .ls-used { margin: 2px 2px 0; }
    .ls-looks { display: flex; flex-direction: column; gap: var(--space-1); }
    .ls-looks.scroll { max-height: 252px; overflow-y: auto; }
    .ls-look[hidden] { display: none; }
    .ls-find { width: 100%; box-sizing: border-box; padding-right: 10px; }
    .ls-look { display: flex; align-items: center; gap: var(--space-2); width: 100%; padding: var(--space-2) 10px; border-radius: var(--radius); border: 1px solid transparent; background: none; color: var(--text); font: inherit; font-size: var(--fs-md); text-align: left; cursor: pointer; }
    .ls-look:hover { background: var(--bg-hover); }
    .ls-look.active { background: var(--bg-hover); border-color: var(--border-md); }
    .ls-look-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ls-look-dots { display: flex; gap: 3px; }
    .ls-look-dots i { width: 9px; height: 9px; border-radius: 50%; }
    .ls-look-dots i.off { border: 1px solid var(--border-md); }
    .ls-panel .svc-live-tag { position: static; flex: none; }
    .ls-sections { display: flex; flex-direction: column; gap: 6px; }
    .ls-center { position: relative; min-width: 0; overflow: hidden; background: var(--bg-hover); border-right: 1px solid var(--border); }
    .ls-center-in { height: 100%; overflow: auto; display: flex; flex-direction: column; align-items: center; justify-content: flex-start; gap: 18px; padding: 56px var(--space-6) 130px; }
    .ls-docked { display: flex; flex-direction: column; }
    .ls-docked > .ss-bar { padding: var(--space-4) var(--space-6) 0; }
    .ls-docked > .ls-center-in { flex: 1; min-height: 0; height: auto; padding-top: var(--space-4); }
    .ls-props { min-width: 0; padding: 14px var(--space-4); overflow-y: auto; }
    .ls-stage-wrap { position: relative; width: 100%; max-width: 1100px; }
    .ls-floor, .ls-stage { background-color: #08080a; background-image: linear-gradient(rgba(255,255,255,0.035) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.035) 1px, transparent 1px); background-size: 10% 20%; }   /* the black floor the screens stand on, in Room, Lights and Moods */
    .ls-stage { position: relative; aspect-ratio: 2.2 / 1; min-height: 200px; width: 100%; border-radius: var(--radius); border: 1px solid var(--border); overflow: hidden; touch-action: none; user-select: none; outline: none; }
    .ls-stage:focus-visible, .ls-stage.over, .ls-stage.arranging { border-color: var(--text-2); }
    .ls-edge { position: absolute; left: 0; right: 0; text-align: center; font-size: var(--fs-xs); letter-spacing: 0.8px; text-transform: uppercase; color: var(--text-3); pointer-events: none; }
    .ls-hint { position: absolute; left: 10px; bottom: 8px; font-size: var(--fs-xs); color: var(--text-3); pointer-events: none; }
    .ls-stage.arranging .ls-hint { display: none; }
    .ls-edge.t { top: 6px; }
    .ls-edge.b { bottom: 6px; }
    .ls-edge.l, .ls-edge.r { top: 50%; transform: translateY(-50%); width: auto; }
    .ls-edge.l { left: 10px; right: auto; }
    .ls-edge.r { right: 10px; left: auto; }
    .ls-guides { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
    .ls-guides polygon, .ls-guides polyline { fill: none; stroke: rgba(255,255,255,0.14); stroke-width: 1; vector-effect: non-scaling-stroke; }
    .ls-guides polygon { fill: rgba(255,255,255,0.025); }
    .ls-fx { position: absolute; transform: translate(-50%, -50%); display: flex; flex-direction: column; align-items: center; gap: 3px; padding: var(--space-1); border: 1.5px solid transparent; border-radius: var(--radius); background: none; color: var(--text); font: inherit; cursor: pointer; touch-action: none; }
    .ls-stage.arranging .ls-fx { cursor: grab; }
    .ls-fx:hover .ls-fx-dot { outline: 2px solid rgba(255,255,255,0.25); outline-offset: 3px; }
    .ls-fx.sel:hover .ls-fx-dot { outline-color: var(--text); }
    .ls-fx.sel .ls-fx-dot { outline: 2px solid var(--text); outline-offset: 3px; }
    .ls-fx-dot { width: 28px; height: 28px; border-radius: 50%; border: 1px solid rgba(255,255,255,0.15); }
    .ls-fx.off .ls-fx-dot { background: transparent; border-style: dashed; }
    .ls-fx-name { position: absolute; top: 100%; left: 50%; transform: translateX(-50%); margin-top: -2px; font-size: var(--fs-xs); color: var(--text-2); max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: none; }
    .ls-stage.dense .ls-fx-name { display: none; }
    .ls-stage.dense .ls-fx:hover .ls-fx-name, .ls-stage.dense .ls-fx.sel .ls-fx-name { display: block; z-index: 3; background: rgba(0,0,0,0.8); padding: 1px 5px; border-radius: var(--radius-sm); }
    .ls-naming { margin: 2px 0; }
    .ls-marquee { position: absolute; border: 1px solid var(--text-2); background: var(--selected-dim); pointer-events: none; }
    .ls-tray { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); margin-top: 10px; }
    .ls-tray-label { font-size: var(--fs-xs); font-weight: 700; letter-spacing: 0.5px; text-transform: uppercase; color: var(--text-3); }
    .ls-chip { padding: 5px 10px; border-radius: 999px; border: 1px solid var(--border-md); background: none; color: var(--text); font: inherit; font-size: var(--fs-sm); cursor: grab; touch-action: none; }
    .ls-chip.sel { outline: 2px solid var(--text); outline-offset: 2px; }
    .ls-tray .modal-btn { padding: 5px var(--space-3); font-size: var(--fs-xs); margin-left: auto; }
    .ls-ghost { position: fixed; z-index: 1000; transform: translate(-50%, -50%); pointer-events: none; padding: 5px 10px; border-radius: 999px; background: var(--selected-solid); color: var(--text); font-size: var(--fs-sm); }
    .ls-pad { display: flex; gap: 18px; align-items: flex-start; }
    .ls-dimmer { display: flex; flex-direction: column; align-items: center; gap: 6px; }
    .ls-vtrack { position: relative; width: 40px; height: 150px; border-radius: var(--radius); background: var(--bg-hover); border: 1px solid var(--border-md); cursor: pointer; touch-action: none; overflow: visible; }
    .ls-vfill { position: absolute; left: 0; right: 0; bottom: 0; border-radius: 0 0 9px 9px; background: var(--brand); opacity: 0.85; pointer-events: none; }
    .ls-vknob { position: absolute; left: -3px; right: -3px; height: 14px; border-radius: var(--radius-sm); background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,0.5); pointer-events: none; }
    .ls-vtrack:focus-visible { outline: 2px solid var(--text); outline-offset: 3px; }
    .ls-dim-pct { width: auto; font-size: var(--fs-base); color: var(--text); font-weight: 600; }
    .ls-dim-btns { display: flex; gap: var(--space-1); }
    .ls-dim-btns .modal-btn { padding: var(--space-1) var(--space-2); }
    .ls-colour { display: flex; flex-direction: column; gap: 6px; }
    .ls-wheel-wrap { position: relative; width: 168px; height: 168px; }
    .ls-wheel { width: 168px; height: 168px; border-radius: 50%; cursor: crosshair; touch-action: none; }
    .ls-wheel-dot { position: absolute; width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 50%; border: 2px solid #fff; box-shadow: 0 0 0 1px #000; pointer-events: none; }
    .ls-lights { display: flex; flex-direction: column; gap: 2px; }
    .ls-light-group { display: flex; align-items: center; gap: var(--space-2); width: 100%; padding: 7px 10px; border-radius: var(--radius); border: 1px solid transparent; background: none; color: var(--text); font: inherit; font-size: var(--fs-md); text-align: left; cursor: pointer; }
    .ls-light-group:hover { background: var(--bg-hover); }
    .ls-light-group.picked { background: var(--bg-hover); }
    .ls-light-dot { width: 10px; height: 10px; border-radius: 50%; flex: none; }
    .ls-light-dot.off { border: 1px solid var(--border-md); }
    .ls-light-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ls-light-count { font-size: var(--fs-xs); color: var(--text-3); }
    .ls-light-line { display: flex; align-items: center; gap: 2px; }
    .ls-light-line .ls-light-group { flex: 1; min-width: 0; }
    .ls-chev { flex: none; width: 22px; height: 28px; background: none; border: none; color: var(--text-3); font-size: var(--fs-xs); cursor: pointer; border-radius: var(--radius-sm); }
    .ls-chev:hover { color: var(--text); background: var(--bg-hover); }
    .ls-light-fx { display: flex; align-items: center; gap: var(--space-2); width: calc(100% - 24px); margin-left: var(--space-6); padding: var(--space-1) 10px; border: 1px solid transparent; border-radius: var(--radius-sm); background: none; color: var(--text-2); font: inherit; font-size: var(--fs-sm); text-align: left; cursor: pointer; }
    .ls-light-fx:hover { background: var(--bg-hover); color: var(--text); }
    .ls-light-fx.picked { color: var(--text); background: var(--bg-hover); }
    .ls-light-dot.small { width: 8px; height: 8px; }
    .ls-grid-wrap { width: 100%; max-width: 640px; display: flex; flex-direction: column; gap: var(--space-2); }
    .ls-grid { display: grid; gap: var(--space-2); }
    .ls-cue-btn { position: relative; height: 54px; padding: 6px var(--space-2); border-radius: var(--radius); border: 1px solid var(--border-md); background: color-mix(in srgb, var(--tint, #888) 16%, var(--bg-hover)); color: var(--text); font: inherit; cursor: pointer; display: flex; flex-direction: column; align-items: flex-start; justify-content: center; gap: 2px; touch-action: none; user-select: none; }
    .ls-cue-btn:hover { border-color: var(--text-3); }
    .ls-cue-btn.on { box-shadow: inset 0 0 0 2px var(--brand); }
    .ls-cue-btn.editing { box-shadow: inset 0 0 0 2px var(--text); }
    .ls-cue-btn.empty { background: none; border-style: dashed; color: var(--text-3); align-items: center; font-size: var(--fs-lg); cursor: default; }
    .ls-cue-btn.empty:not(.can) { border-color: var(--border-md); opacity: 0.7; }
    .ls-cue-name { font-size: var(--fs-sm); font-weight: 600; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ls-cue-mode { font-size: var(--fs-xs); color: var(--text-3); }
    .ls-bmenu { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) 10px; padding: 10px var(--space-3); border-radius: var(--radius-lg); border: 1px solid var(--border-md); background: var(--bg); }
    .ls-bmenu > .ts-line { flex: 1 1 200px; }
    .ls-center-in > :first-child { margin-top: auto; }
    .ls-center-in > :last-child { margin-bottom: auto; }
    .ls-docked > .ls-center-in > :first-child { margin-top: 0; }   /* the tabs stay put when what is under them changes */
    .ls-grid-wrap .ls-sections { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 14px; }
    .ls-cue-ctl { display: flex; gap: var(--space-2); }
    .ls-cue-ctl .modal-btn { min-width: 80px; }
    .ls-cuelist { display: flex; flex-direction: column; gap: var(--space-1); }
    .ls-cuerow { display: flex; align-items: center; gap: var(--space-2); padding: 6px var(--space-2); border-radius: var(--radius); border: 1px solid var(--border); background: var(--bg-hover); }
    .ls-cuerow.next { border-color: var(--text-2); }
    .ls-cuerow.live { box-shadow: inset 0 0 0 2px var(--brand); }
    .ls-cuenum { flex: none; width: 28px; height: 28px; border-radius: 50%; border: 1px solid var(--border-md); background: none; color: var(--text); font: inherit; font-size: var(--fs-sm); font-weight: 700; cursor: pointer; }
    .ls-cuename { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-md); font-weight: 600; }
    .ls-cuetag { flex: none; font-size: var(--fs-xs); font-weight: 700; color: var(--text-2); text-transform: uppercase; letter-spacing: 0.5px; }
    .ls-cuefade { flex: none; width: 70px; }
    .ls-icon-mini { flex: none; width: 26px; height: 26px; border-radius: var(--radius-sm); border: 1px solid var(--border-md); background: none; color: var(--text-2); font: inherit; cursor: pointer; }
    .ls-icon-mini:hover:not(:disabled) { background: var(--bg-hover); color: var(--text); }
    .ls-icon-mini:disabled { opacity: 0.3; cursor: default; }
    .ls-controls { display: flex; flex-direction: column; gap: 10px; }
    .ls-swatches { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; }
    .ls-swatch { width: 30px; height: 30px; border-radius: 50%; border: 2px solid rgba(255,255,255,0.12); cursor: pointer; padding: 0; }
    .ls-swatch.on { border-color: var(--bg); box-shadow: 0 0 0 2px var(--text); }
    .ls-custom { width: 34px; height: 30px; padding: 0; border: 1px dashed var(--border-md); border-radius: var(--radius); background: transparent; cursor: pointer; }
    .ls-label { font-size: var(--fs-sm); color: var(--text-2); min-width: 70px; }
    .ls-pct { font-size: var(--fs-sm); color: var(--text-3); width: 40px; }
    .ls-gap { margin-top: 6px; }
    .ls-save-color { align-self: flex-start; }
    .ls-remote { flex: none; align-self: center; display: flex; align-items: center; gap: 14px; margin: 0; padding: 6px 12px; border-radius: var(--radius); border: 1px solid var(--brand); font-size: var(--fs-xs); color: var(--text); }
    @media (max-width: 1100px) { .ls-body { grid-template-columns: 270px minmax(0, 1fr) 270px; } }
    @media (max-width: 1300px) {
      .ls-docked > .ss-bar { padding-left: var(--space-3); padding-right: var(--space-3); }
      .ls-docked > .ss-bar .ss-tab { min-width: 0; padding: 6px 10px; }
      .ls-docked > .ss-bar .ss-bar-right { min-width: 0; }
      .ls-docked > .ss-bar .ss-dim { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ls-livebar { grid-template-columns: auto auto auto; gap: var(--space-2); padding: var(--space-2) var(--space-3); }
      .ls-pick { width: 110px; }
      .ls-livebar .modal-btn { width: 104px; }
      .ls-livebar .ls-master { flex: none; width: 80px; }
      .ls-livebar .ls-pct { display: none; }
    }
  `;
  document.head.appendChild(style);

  function showLights() { if (!overlay) document.getElementById('lights-btn')?.click(); }
  // The menu's GO and Next look: the look open for editing goes up; the cue marked Next is called.
  function goOpenLook() { const s = look(); if (s) goLive(s.id); else window.kairoProblem?.('Make a look in Lights first.', 'lighting-go'); }
  function nextLook() {
    const cues = cueSteps();
    if (!cues.length) { window.kairoProblem?.('There are no cues yet. Add looks to the cue list in Lights.', 'lighting-go'); return; }
    callCue(cuePos >= cues.length ? 0 : cuePos);
  }

  window.KairoLightsStudio = { open, close: close$, render, onStatus, go: goOpenLook, nextLook,
    searchList: () => cfg().scenes.map(s => ({ id: s.id, name: s.name })),
    openLook: (id) => { showLights(); lookId = id; render(); },
    newLook: () => { showLights(); newLook(); } };
})();
