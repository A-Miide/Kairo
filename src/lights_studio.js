// KAIRO — the Lights workspace: where looks are made (the setup itself is in Settings → Lighting).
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
  let addOpen = false; // the Add lights panel (scan the network) is showing over the workspace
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

  const cfg = () => L().config();
  const look = () => cfg().scenes.find(s => s.id === lookId) || null;
  const groupOf = (f) => (f.group || '').trim();   // '' = no group, so a group the user names "Lights" stays a group
  const groups = () => {
    const m = new Map();
    cfg().fixtures.forEach(f => { const g = groupOf(f); if (!m.has(g)) m.set(g, []); m.get(g).push(f); });
    return [...m.entries()].map(([name, fixtures]) => ({ name, fixtures }));
  };
  const uid = (kind) => kind + '-' + Math.random().toString(36).slice(2, 8);
  const save = () => L().save();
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
      const row = button('', 'ls-look' + (s.id === lookId ? ' active' : ''), () => { lookId = s.id; confirmDelete = null; render(); });
      const dots = el('span', 'ls-look-dots');
      groups().forEach(g => { const st = groupState(s, g); const d = el('i'); d.style.background = st.on ? st.color : 'transparent'; d.style.opacity = st.on ? Math.max(0.25, st.level / 100) : 1; if (!st.on) d.classList.add('off'); dots.appendChild(d); });
      row.dataset.name = s.name.toLowerCase();
      if (many && lookFilter.trim() && !row.dataset.name.includes(lookFilter.trim().toLowerCase())) row.hidden = true;
      row.append(el('span', 'ls-look-name', s.name), dots);
      if (s.id === live) row.appendChild(el('span', 'ls-live', 'Live'));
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

  // ── Right-click menu: move the picked lights to a group, rename a group, turn them off in this look ──
  let menuEl = null;
  const isMac = /Mac/.test(navigator.platform);
  // On a Mac, Control-click is how a right click is sent: treat it as "add to the picked lights", like Ctrl-click elsewhere.
  const ctrlClick = (e) => isMac && e.ctrlKey;
  function closeMenu() {
    if (!menuEl) return;
    menuEl.remove(); menuEl = null;
    document.removeEventListener('pointerdown', menuOutside, true);
    document.removeEventListener('keydown', menuKey, true);
  }
  function menuOutside(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }
  function menuKey(e) { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); } }
  function moveToGroup(name) {
    cfg().fixtures.filter(f => sel.has(f.id)).forEach(f => { f.group = name; });
    save(); closeMenu(); render();
  }
  // Renaming keeps Follow the screen pointed at the same lights.
  function renameGroup(from, to) {
    to = to.trim();
    if (!to || to === from) return;
    cfg().fixtures.forEach(f => { if (groupOf(f) === from) f.group = to; });
    const fo = cfg().follow;
    if (fo && Array.isArray(fo.groups)) fo.groups = [...new Set(fo.groups.map(g => (g === from ? to : g)))];
    if (closedGroups.delete(from)) closedGroups.add(to);
    save(); closeMenu(); render();
  }
  // A line in the menu that turns into a text field (New group…, Rename group…).
  function askLine(label, start, done) {
    const row = el('div', 'ls-menu-ask');
    const inp = el('input', 'setting-input'); inp.type = 'text'; inp.value = start; inp.placeholder = label; inp.setAttribute('aria-label', label); inp.maxLength = 40;
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') done(inp.value); });
    row.append(inp, button('OK', 'modal-btn primary', () => done(inp.value)));
    return row;
  }
  function showMenu(x, y, groupName) {
    closeMenu();
    const picked = cfg().fixtures.filter(f => sel.has(f.id));
    if (!picked.length) return;
    const menu = el('div', 'ls-menu');
    menu.setAttribute('role', 'menu');
    const item = (label, fn, mark) => { const b = button('', 'ls-menu-item', fn); b.setAttribute('role', 'menuitem'); b.append(el('span', '', label), el('span', 'ls-menu-mark', mark ? '✓' : '')); return b; };
    menu.appendChild(el('div', 'ls-menu-head', picked.length === 1 ? picked[0].name : `${picked.length} lights`));
    menu.appendChild(el('div', 'ls-menu-sec', 'Move to group'));
    groups().forEach(g => menu.appendChild(item(g.name || 'No group', () => moveToGroup(g.name), picked.every(f => groupOf(f) === g.name))));
    const fresh = item('New group…', () => { fresh.replaceWith(askLine('Group name', '', (v) => { if (v.trim()) moveToGroup(v.trim()); })); menu.querySelector('input').focus(); });
    menu.appendChild(fresh);
    if (groupName) {
      const ren = item('Rename group…', () => { ren.replaceWith(askLine('Group name', groupName, (v) => renameGroup(groupName, v))); const i = menu.querySelector('input'); i.focus(); i.select(); });
      menu.appendChild(ren);
    }
    if (look()) {
      menu.appendChild(el('div', 'ls-menu-sep'));
      menu.appendChild(item('Turn off in this look', () => { closeMenu(); setPicked({ off: true }); }));
    }
    overlay.appendChild(menu);
    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - r.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - r.height - 8))}px`;
    menuEl = menu;
    document.addEventListener('pointerdown', menuOutside, true);
    document.addEventListener('keydown', menuKey, true);
  }
  // Right click on a light or a group: pick it if it isn't picked yet, then open the menu. A Mac Control-click adds instead.
  function onMenu(node, ids, groupName, ctrlPick) {
    node.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (ctrlClick(e)) { if (ctrlPick) ctrlPick(); return; }
      if (!ids.every(i => sel.has(i))) sel = new Set(ids);
      render();
      showMenu(e.clientX, e.clientY, groupName);
    });
  }

  // What calls a look: the segments that start with it, the song sections that bring it up, and its macro / OSC number.
  function usedBy(s) {
    if (!s) return '';
    const parts = [];
    const segs = (typeof segmentList !== 'undefined' ? segmentList : []).filter(x => x.light === s.id).map(x => x.name);
    if (segs.length) parts.push(`${segs.length === 1 ? 'segment' : 'segments'} ${segs.join(', ')}`);
    const secs = Object.entries(cfg().sections || {}).filter(([, id]) => id === s.id).map(([n]) => n);
    if (secs.length) parts.push(`song ${secs.length === 1 ? 'section' : 'sections'} ${secs.join(', ')}`);
    const n = cfg().scenes.indexOf(s) + 1;
    if (n >= 1 && n <= 9) parts.push(`macro and OSC number ${n}`);
    return parts.length ? `Called by ${parts.join('; ')}.` : 'Nothing calls this look yet. Pick it in a segment, a song section or a slide (right-click → Lights).';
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
      line.append(chev, row);
      box.appendChild(line);
      if (!shut) g.fixtures.forEach(f => {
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
  const CONTROLS = [
    ['faders', 'MIDI faders', 'Move a slider on your controller to set a look or a light.', () => (cfg().faders || []).length],
    ['chases', 'Chases', 'Go through looks one after another.', () => (cfg().chases || []).length],
    ['follow', 'Follow the screen', 'Lights take the colour of the slide on screen.', () => ((cfg().follow || {}).groups || []).length],
  ];
  function controlsList() {
    const box = el('div', 'ls-lights');
    const head = el('div', 'ls-head ls-sub');
    head.appendChild(el('div', 'ls-title', 'Controls'));
    box.appendChild(head);
    CONTROLS.forEach(([id, name, why, count]) => {
      const n = count();
      const row = button('', 'ls-light-group', () => { controlOpen = id; addOpen = false; render(); }, why);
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
    foot.appendChild(button('Done', 'modal-btn secondary', () => { controlOpen = null; render(); }));
    card.append(el('div', 'ls-title', name), window.KairoLightsSetup.controlView(controlOpen, render), foot);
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
        cell = el('button', 'ls-cue-btn empty', gridEdit ? '+' : '');
        cell.type = 'button';
        cell.disabled = !gridEdit;
        cell.setAttribute('aria-label', 'Empty square');
        if (gridEdit) cell.addEventListener('click', () => { popAt = { col, row }; render(); });
      }
      grid.appendChild(cell);
    }
    box.appendChild(grid);
    if (gridEdit && popAt) box.appendChild(buttonMenu());
    if (!gridEdit && !btns.length) box.appendChild(el('p', 'setting-hint', 'No buttons yet. Edit buttons, then pick a square.'));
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
    const sel = el('select', 'setting-input');
    sel.setAttribute('aria-label', 'Look this button calls');
    if (!cur) sel.appendChild(new Option('Choose a look…', ''));
    cfg().scenes.forEach(s => sel.appendChild(new Option(s.name, s.id)));
    sel.value = cur ? cur.scene : '';
    sel.addEventListener('change', () => {
      if (!sel.value) return;
      if (cur) cur.scene = sel.value;
      else btns.push({ id: uid('btn'), scene: sel.value, col: popAt.col, row: popAt.row, mode: 'toggle' });
      save(); render();
    });
    menu.appendChild(sel);
    if (cur) {
      const seg = el('div', 'ls-seg');
      seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'How the button acts');
      [['toggle', 'Toggle'], ['flash', 'Flash']].forEach(([k, label]) => {
        const b = button(label, 'ls-seg-btn' + (cur.mode === k ? ' on' : ''), () => { cur.mode = k; save(); render(); });
        b.setAttribute('aria-pressed', cur.mode === k ? 'true' : 'false');
        seg.appendChild(b);
      });
      menu.append(seg, el('p', 'setting-hint', 'Toggle: click to switch on or off. Flash: on only while held.'));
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
    L().sectionNames().forEach(name => {
      const sel = el('select', 'setting-input');
      sel.setAttribute('aria-label', `Look for ${name}`);
      sel.appendChild(new Option('No change', ''));
      cfg().scenes.forEach(s => sel.appendChild(new Option(s.name, s.id)));
      sel.value = (cfg().sections || {})[name] || '';
      sel.addEventListener('change', () => {
        const m = Object.assign({}, cfg().sections);
        if (sel.value) m[name] = sel.value; else delete m[name];
        cfg().sections = m;
        save();
      });
      const r = el('label', 'ls-section');
      r.append(el('span', '', name), sel);
      secs.appendChild(r);
    });
    secs.title = 'A slide or an item can still call its own look (right-click → Lights)';
    box.appendChild(secs);

    // Order of service: a look for each segment, called as it starts (the server does it, so Auto-Start and
    // Next call it too). Kept on the segment; the order-of-service editor shows the same choice.
    const segs = (typeof segmentList !== 'undefined' ? segmentList : []).filter(x => x.included !== false).sort((a, b) => (a.order || 0) - (b.order || 0));
    if (segs.length) {
      box.appendChild(el('div', 'ls-title ls-sub', 'Order of service'));
      const list = el('div', 'ls-sections');
      segs.forEach(seg => {
        const sel = el('select', 'setting-input');
        sel.setAttribute('aria-label', `Look when ${seg.name} starts`);
        sel.appendChild(new Option('No change', ''));
        cfg().scenes.forEach(x => sel.appendChild(new Option(x.name, x.id)));
        sel.value = cfg().scenes.some(x => x.id === seg.light) ? seg.light : '';
        sel.addEventListener('change', async () => {
          seg.light = sel.value || null;
          try {
            const r = await fetch(`${SERVER}/api/segments/${encodeURIComponent(seg.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ light: seg.light }) });
            if (!r.ok) throw new Error(String(r.status));
          } catch (err) { kairoLogFailure('segment-light-save-failed')(err); window.kairoProblem?.('The segment’s look wasn’t saved.', 'lights-segment'); }
        });
        const r = el('label', 'ls-section');
        const name = el('span', 'ls-seg-name', seg.name);
        name.title = seg.name;
        r.append(name, sel);
        list.appendChild(r);
      });
      box.appendChild(list);
    }
    return box;
  }

  function tabSwitch() {
    const seg = el('div', 'ls-seg');
    seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Cue buttons, cue list or triggers');
    [['buttons', 'Cue buttons'], ['list', 'Cue list'], ['triggers', 'Triggers']].forEach(([k, label]) => {
      const b = button(label, 'ls-seg-btn' + (cueTab === k ? ' on' : ''), () => { cueTab = k; popAt = null; render(); });
      b.setAttribute('aria-pressed', cueTab === k ? 'true' : 'false');
      seg.appendChild(b);
    });
    return seg;
  }

  // The cue list: looks in the order GO calls them. The row marked Next is the one GO calls.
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
    const steps = cueSteps();
    if (cuePos > steps.length) cuePos = 0;
    const live = L().status();
    const ctl = el('div', 'ls-cue-ctl');
    const go = button('GO', 'modal-btn primary', () => callCue(cuePos >= steps.length ? 0 : cuePos), 'Call the Next cue');
    go.disabled = !steps.length;
    const back = button('Back', 'modal-btn secondary', () => callCue(Math.max(0, cueLast - 1)), 'Call the cue before the last one');
    back.disabled = cueLast <= 0;
    const rel = button('Release', 'modal-btn secondary', async () => { await L().blackout(true); }, 'Turn the lights off; the list keeps its place');
    rel.disabled = !steps.length;
    ctl.append(go, back, rel);
    box.appendChild(ctl);
    if (!steps.length) { box.appendChild(el('p', 'setting-hint', 'No cues yet. Open a look, then choose + Cue to add it. GO calls them in order.')); return box; }
    const list = el('div', 'ls-cuelist');
    steps.forEach((c, i) => {
      const sc = cfg().scenes.find(s => s.id === c.scene);
      const isLive = !live.blackout && i === cueLast && live.scene === c.scene;
      const row = el('div', 'ls-cuerow' + (isLive ? ' live' : '') + (i === cuePos ? ' next' : ''));
      const num = button(String(i + 1), 'ls-cuenum', () => { cuePos = i; render(); }, 'Make this the Next cue');
      const name = el('span', 'ls-cuename', sc ? sc.name : 'Missing look');
      const fade = el('input', 'setting-input ls-cuefade'); fade.type = 'number'; fade.min = '0'; fade.max = '60'; fade.step = '0.5';
      fade.placeholder = sc ? String(sc.fade) : '';
      fade.value = c.fade != null ? c.fade : '';
      fade.title = 'Fade in, seconds (empty: the look’s own)';
      fade.setAttribute('aria-label', `Fade in for cue ${i + 1}, seconds`);
      fade.addEventListener('change', () => { c.fade = fade.value === '' ? undefined : Math.max(0, Math.min(60, Number(fade.value) || 0)); if (c.fade === undefined) delete c.fade; save(); });
      const up = button('↑', 'ls-icon-mini', () => { if (i > 0) { [steps[i - 1], steps[i]] = [steps[i], steps[i - 1]]; save(); render(); } }, 'Move up');
      const dn = button('↓', 'ls-icon-mini', () => { if (i < steps.length - 1) { [steps[i + 1], steps[i]] = [steps[i], steps[i + 1]]; save(); render(); } }, 'Move down');
      const del = button('×', 'ls-icon-mini', () => { steps.splice(i, 1); if (cuePos > i) cuePos--; if (cueLast >= i) cueLast--; save(); render(); }, 'Remove this cue');
      up.disabled = i === 0; dn.disabled = i === steps.length - 1;
      row.append(num, name);
      if (i === cuePos) row.appendChild(el('span', 'ls-cuetag', 'Next'));
      row.append(fade, el('span', 'ls-cuesec', 's'), up, dn, del);
      list.appendChild(row);
    });
    box.appendChild(list);
    return box;
  }

  // The stage seen from above: back of stage at the top, the audience at the bottom. Each placed light is a dot
  // where it hangs, lit as the open look has it. Click picks one, Shift adds, a dragged box picks several.
  // Holding Option (Alt) turns dragging on: a picked light and the others picked with it move together. Lights not yet
  // placed wait in the tray under the stage.
  // Top, Front, Side and All: the same lights from each direction. Front and Side are where a light's height is set.
  function viewBar() {
    const L2 = window.KairoLightsSetupLogic;
    const seg = el('div', 'ls-seg ls-views');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Stage view');
    L2.VIEWS.forEach(v => {
      const b = button(L2.VIEW_LABEL[v], 'ls-seg-btn' + (stageView === v ? ' on' : ''), () => { stageView = v; render(); }, v === 'all' ? 'All three views together; for picking, not moving' : v === 'top' ? 'Seen from above' : v === 'front' ? 'Seen from the audience: left, right and height' : 'Seen from the side: back, front and height');
      b.setAttribute('aria-pressed', stageView === v ? 'true' : 'false');
      seg.appendChild(b);
    });
    return seg;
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

    fx.filter(f => f.placed).sort((a, b) => where(a).depth - where(b).depth).forEach(f => {
      const st = s ? fxState(s, f) : { on: false };
      const spot = button('', 'ls-fx' + (sel.has(f.id) ? ' sel' : '') + (st.on ? '' : ' off'), () => {}, `${f.name}  ·  ${f.universe}/${f.address}`);
      const at0 = where(f);
      spot.style.left = `${at0.u * 100}%`;
      spot.style.top = `${at0.v * 100}%`;
      const dot = el('span', 'ls-fx-dot');
      if (st.on) { dot.style.background = s.effect?.kind === 'drift' && st.color2 ? `linear-gradient(135deg, ${st.color}, ${st.color2})` : st.color; dot.style.opacity = Math.max(0.2, st.level / 100); dot.style.boxShadow = `0 0 14px ${st.color}`; }
      spot.append(dot, el('span', 'ls-fx-name', f.name));
      spot.setAttribute('aria-pressed', sel.has(f.id) ? 'true' : 'false');
      onMenu(spot, [f.id], groupOf(f), null);
      spot.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault(); e.stopPropagation();
        closeMenu();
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
    box.addEventListener('contextmenu', (e) => e.preventDefault());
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

    wrap.append(viewBar(), box);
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
        tray.appendChild(chip);
      });
      tray.appendChild(button('Line them up', 'modal-btn secondary', () => { Setup.lineUp(cfg()).forEach(p => { const f = fx.find(x => x.id === p.id); if (f) Object.assign(f, { x: p.x, y: p.y, placed: true }); }); save(); render(); }, 'Put them in a row near the back of the stage'));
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

  function controls(s) {
    const box = el('div', 'ls-controls');
    const sf = cfg().fixtures.filter(f => sel.has(f.id));
    // Effect first: Slow fade needs a second colour, so it is chosen before the colours.
    const eff = s.effect || { kind: 'still', period: 8 };
    const seg = el('div', 'ls-seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Effect');
    EFFECTS.forEach(([k, label]) => {
      const b = button(label, 'ls-seg-btn' + (eff.kind === k ? ' on' : ''), () => { s.effect = Object.assign({ period: 8 }, s.effect, { kind: k }); save(); render(); });
      b.setAttribute('aria-pressed', eff.kind === k ? 'true' : 'false');
      seg.appendChild(b);
    });
    const effRow = el('div', 'ls-row');
    effRow.append(el('span', 'ls-label', 'Effect'), seg);
    box.appendChild(effRow);
    if (eff.kind !== 'still') {
      const sp = el('div', 'ls-row');
      const r = el('input'); r.type = 'range'; r.min = '0.5'; r.max = '30'; r.step = '0.5'; r.value = eff.period;
      r.setAttribute('aria-label', 'Speed in seconds');
      const v = el('span', 'ls-pct', `${eff.period}s`);
      r.addEventListener('input', () => { v.textContent = `${r.value}s`; });
      r.addEventListener('change', () => { s.effect = Object.assign({}, eff, { period: Number(r.value) }); save(); });
      sp.append(el('span', 'ls-label', eff.kind === 'pulse' ? 'Beat' : 'Speed'), r, v);
      box.appendChild(sp);
      if (eff.kind === 'pulse') sp.title = 'Follows MIDI clock when your tracks send it; otherwise one pulse every this many seconds';
    }
    if (!sf.length) {
      box.appendChild(el('p', 'setting-hint', 'Pick lights on the stage. Right-click for groups.'));
    } else {
      const st = fxState(s, sf[0]);
      const names = [...new Set(sf.map(groupOf))];
      const whole = names.length === 1 && sf.length === cfg().fixtures.filter(f => groupOf(f) === names[0]).length;
      box.appendChild(el('div', 'ls-title', sf.length === 1 ? sf[0].name : whole ? groupLabel(names[0]) : `${sf.length} lights`));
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

    // Optional program cue, under its own heading.
    box.appendChild(el('div', 'ls-title ls-props-head', 'Look'));
    // Optional: a cue in a lighting program that takes OSC, fired with the look (Settings → Lighting → Lighting program).
    const cue = Object.assign({ page: '', name: '' }, s.cue);
    const set = () => { s.cue = cue.page.trim() && cue.name.trim() ? { page: cue.page.trim(), name: cue.name.trim() } : null; save(); };
    const cueRow = el('div', 'ls-row ls-gap');
    const page = el('input', 'setting-input ls-cue'); page.value = cue.page; page.placeholder = 'Page'; page.maxLength = 64; page.setAttribute('aria-label', 'Lighting program page');
    const name = el('input', 'setting-input ls-cue'); name.value = cue.name; name.placeholder = 'Cue'; name.maxLength = 64; name.setAttribute('aria-label', 'Lighting program cue');
    page.addEventListener('input', () => { cue.page = page.value; set(); });
    name.addEventListener('input', () => { cue.name = name.value; set(); });
    cueRow.append(el('span', 'ls-label', 'Program cue'), page, name);
    cueRow.title = 'Optional: also fires this cue in your lighting program';
    box.appendChild(cueRow);
    return box;
  }

  // The live dock under the stage: the look GO puts up, Blackout, GO, Master.
  function liveStrip() {
    const st = L().status();
    const bar = el('div', 'ls-livebar');
    const sel = look();
    const isLive = !!sel && !st.blackout && st.scene === sel.id;
    // GO puts the look up; while it is up the same button turns it off (Blackout under the hood).
    const go = button(isLive ? 'OFF' : 'GO', 'ls-go' + (isLive ? ' on' : ''), async () => {
      if (!sel) return;
      if (isLive) { await L().blackout(true); return; }
      if (st.blackout) await L().blackout(false);
      L().go(sel.id);
    }, !sel ? 'Make a look first' : isLive ? `Turn “${sel.name}” off` : `Put “${sel.name}” on the lights`);
    go.disabled = !sel;
    // The look GO will put up: pick it here (it is also the one open for editing).
    const pick = el('label', 'ls-pick');
    const dd = el('select', 'setting-input');
    dd.setAttribute('aria-label', 'Look');
    cfg().scenes.forEach(s => { const o = new Option(s.name + (!st.blackout && st.scene === s.id ? '  ·  live' : ''), s.id); dd.appendChild(o); });
    if (!cfg().scenes.length) dd.appendChild(new Option('No look yet', ''));
    dd.value = sel ? sel.id : '';
    dd.disabled = !cfg().scenes.length;
    dd.addEventListener('change', () => { lookId = dd.value; render(); });
    dd.title = 'The look GO puts on the lights';
    pick.append(dd);
    const dark = button(st.blackout ? 'Lights back on' : 'Blackout', 'modal-btn ' + (st.blackout ? 'primary' : 'secondary'), () => L().blackout(!st.blackout));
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

  let confirmDelete = null;   // the look whose Delete was pressed once
  // Order-of-service segments that called a deleted look call nothing now (they are kept on the server).
  function unlinkSegments(id) {
    (typeof segmentList !== 'undefined' ? segmentList : []).filter(seg => seg.light === id).forEach(seg => {
      seg.light = null;
      fetch(`${SERVER}/api/segments/${encodeURIComponent(seg.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ light: null }) })
        .then(r => { if (!r.ok) throw new Error(String(r.status)); })
        .catch(kairoLogFailure('segment-light-clear-failed'));
    });
  }
  function header(s) {
    const bar = el('div', 'ls-bar');
        if (s) {
      const name = el('input', 'setting-input ls-name'); name.value = s.name; name.maxLength = 40; name.setAttribute('aria-label', 'Look name');
      name.addEventListener('input', () => { s.name = name.value.trim() || s.name; save(); const row = overlay?.querySelector('.ls-look.active .ls-look-name'); if (row) row.textContent = s.name; });
      const fade = el('input', 'setting-input ls-fade'); fade.type = 'number'; fade.min = '0'; fade.max = '60'; fade.step = '0.5'; fade.value = s.fade;
      fade.setAttribute('aria-label', 'Fade in, seconds');
      fade.addEventListener('change', () => { s.fade = Math.max(0, Math.min(60, Number(fade.value) || 0)); fade.value = s.fade; save(); });
      bar.append(name, el('span', 'ls-label', 'Fade in'), fade, el('span', 'ls-label', 's'),
        button(confirmDelete === s.id ? 'Really delete?' : 'Delete', 'modal-btn secondary', () => {
          if (confirmDelete !== s.id) { confirmDelete = s.id; render(); return; }
          confirmDelete = null;
          const i = cfg().scenes.findIndex(x => x.id === s.id);
          cfg().scenes.splice(i, 1);
          const m = Object.assign({}, cfg().sections);
          Object.keys(m).forEach(k => { if (m[k] === s.id) delete m[k]; });
          cfg().sections = m;
          // Chase steps and sliders that used this look go with it.
          (cfg().chases || []).forEach(c => { c.steps = c.steps.filter(x => x.scene !== s.id); });
          cfg().faders = (cfg().faders || []).filter(f => !(f.target.kind === 'scene' && f.target.id === s.id));
          cfg().buttons = (cfg().buttons || []).filter(b => b.scene !== s.id);
          cfg().cueList = (cfg().cueList || []).filter(c => c.scene !== s.id);
          cuePos = Math.min(cuePos, cfg().cueList.length); cueLast = -1;
          unlinkSegments(s.id);
          lookId = (cfg().scenes[i] || cfg().scenes[i - 1] || {}).id || null;
          save();
        }));
    }
    return bar;
  }

  function openAdd() { window.KairoLightsSetup.rescan(); controlOpen = null; addOpen = true; render(); }
  function closeAdd() { addOpen = false; render(); }

  // The Add lights panel: scans the network when it opens and lists what answers.
  function addPanel() {
    const wrap = el('div', 'ls-modal');
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-label', 'Add lights');
    wrap.addEventListener('click', (e) => { if (e.target === wrap) closeAdd(); });
    const card = el('div', 'ls-modal-card');
    const form = window.KairoLightsSetup.addView(render);
    const foot = el('div', 'ls-modal-foot');
    foot.appendChild(button('Done', 'modal-btn ' + (form.dataset.primary === 'done' ? 'primary' : 'secondary'), closeAdd));
    card.append(el('div', 'ls-title', 'Add lights'), form, foot);
    wrap.appendChild(card);
    return wrap;
  }
  async function starterLooks() {
    const r = await window.KairoLighting.api('/moods', {});
    if (r.ok && r.data.config) window.KairoLighting.adopt(r.data);
    else if (!r.ok) window.kairoProblem?.(r.data.message || 'The starter looks weren’t made.', 'lights-starter');
    render();
  }

  function render() {
    if (!overlay || busy) return;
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
    // Three columns, like Theme Studio: looks on the left, the stage in the middle, the picked lights' and
    // the look's settings on the right.
    const body = el('div', 'ls-body');
    const center = el('div', 'ls-center');
    const props = el('div', 'ls-props');
    const inner = el('div', 'ls-center-in');
    if (s) { inner.append(stage(s), cueTab === 'list' ? cueListPanel() : cueTab === 'triggers' ? triggersPanel() : buttonGrid()); props.append(header(s), controls(s)); }
    else {
      const none = el('div', 'ls-empty');
      none.appendChild(el('p', 'setting-hint', cfg().fixtures.length ? 'Make a look with + New look, or start from the usual ones.' : 'No lights yet. Scan the network to find them.'));
      none.appendChild(cfg().fixtures.length ? button('Make starter looks', 'modal-btn primary', starterLooks, 'Welcome, Worship, Prayer, Preaching and Off, from your lights') : button('Add lights', 'modal-btn primary', openAdd));
      inner.appendChild(none);
    }
    // The stage fills the middle; the live dock floats over its bottom, like Theme Studio's tools.
    const away = remoteBar();
    if (away) inner.prepend(away);
    else if (!cfg().enabled) inner.prepend(el('p', 'ls-off', 'Lighting is off: turn on Send lighting in Settings → Lighting.'));
    center.append(inner, liveStrip());
    if (!s) { body.classList.add('ls-body-empty'); body.append(looksColumn(), center); }
    else body.append(looksColumn(), center, props);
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
    if (r.runsFor) {
      bar.append(el('span', '', `This PC runs the lights for ${r.runsFor}. Its cues play here, and you can change them by hand.`));
    } else if ('state' in r) {
      const st = r.state;
      const now = !st ? '' : st.blackout ? ' Now: blackout.' : st.look ? ` Now: ${st.look}.` : '';
      bar.append(el('span', '', `Lights run on ${r.runsOn}. What you press here goes there.${now}`));
    } else {
      bar.append(el('span', '', `${r.runsOn} runs the lights. You can make and try looks here with Send lighting off.`));
    }
    return bar;
  }

  // The live look, blackout and master follow the lights. Only a change to those redraws, and not while a slider or
  // a Flash button is held (it redraws when let go). Follow updates change nothing drawn here.
  let shown = '';
  let sliding = false;
  const statusKey = () => { const st = L().status(); return JSON.stringify([st.scene, st.blackout, st.master, st.remote]); };
  function onStatus() {
    if (!overlay || busy || sliding || holding) return;
    const k = statusKey();
    if (k === shown) return;
    render();
  }
  function slideStart(e) { if (e.target.matches && e.target.matches('input[type=range], .ls-vtrack')) sliding = true; }
  function slideEnd() { if (!sliding) return; sliding = false; onStatus(); }

  // Option (Alt) held: the stage lets lights be dragged into place.
  function trackAlt(e) {
    const h = e.type === 'blur' ? false : e.altKey;
    if (h === altHeld) return;
    altHeld = h;
    overlay?.querySelector('.ls-stage')?.classList.toggle('arranging', arranging());
  }
  // A full in-window view under the top bar, like Theme Studio: the dashboard is swapped out while it shows.
  // `view` 'add' opens the Add lights panel; it also opens by itself when there are no lights yet.
  function open(view) {
    if (overlay) { if (view === 'add') openAdd(); return; }
    addOpen = false; busy = false; sliding = false; holding = false;
    if (view === 'faders') controlOpen = 'faders';
    // No lights here opens the scan, unless another linked PC runs them (its lights aren't here to find).
    const elsewhere = !!(L().status().remote || {}).runsOn;
    if (view === 'add' || (!cfg().fixtures.length && !elsewhere)) window.KairoLightsSetup.rescan(), addOpen = true;
    settingsModal?.classList.add('hidden');
    if (typeof looksModal !== 'undefined' && looksModal && !looksModal.classList.contains('hidden') && typeof closeThemeStudio === 'function') closeThemeStudio();
    overlay = el('div', 'ls-overlay');
    overlay.setAttribute('role', 'region');
    overlay.setAttribute('aria-label', 'Lights');
    overlay.appendChild(el('div', 'ls-panel'));
    ['keydown', 'keyup', 'blur'].forEach(n => window.addEventListener(n, trackAlt));
    overlay.addEventListener('pointerdown', slideStart, true);
    window.addEventListener('pointerup', slideEnd, true);
    window.addEventListener('pointercancel', slideEnd, true);
    document.body.appendChild(overlay);
    document.querySelector('.main-layout')?.classList.add('hidden-el');
    document.getElementById('lights-btn')?.classList.add('active');
    if (!lookId) sel = new Set(cfg().fixtures.map(f => f.id));
    render();
  }
  function close$() {
    if (!overlay) return;
    ['keydown', 'keyup', 'blur'].forEach(n => window.removeEventListener(n, trackAlt));
    window.removeEventListener('pointerup', slideEnd, true);
    window.removeEventListener('pointercancel', slideEnd, true);
    altHeld = false; busy = false; sliding = false; holding = false;
    closeMenu();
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
    .ls-modal-card { width: min(680px, 100%); max-height: 100%; overflow-y: auto; background: var(--bg); border: 1px solid var(--border-md); border-radius: var(--radius-lg); padding: var(--space-4) 18px var(--space-5); display: flex; flex-direction: column; gap: var(--space-3); }
    .ls-modal-foot { display: flex; justify-content: flex-end; padding-top: var(--space-3); border-top: 1px solid var(--border); }
    .ls-empty { display: flex; flex-direction: column; align-items: center; gap: var(--space-3); margin: var(--space-10) auto; text-align: center; }
    .ls-livebar { position: absolute; left: 50%; bottom: 18px; transform: translateX(-50%); width: max-content; max-width: calc(100% - 24px); display: flex; flex-wrap: nowrap; align-items: center; gap: 14px; padding: 10px 18px; border-radius: 40px; background: rgba(20,20,22,0.94); border: 1px solid var(--border-md); box-shadow: 0 8px 28px rgba(0,0,0,0.5); z-index: 2; }
    .ls-dock-side { display: flex; align-items: center; gap: 10px; flex: none; }
    .ls-livebar .modal-btn { width: 140px; white-space: nowrap; text-align: center; padding-left: var(--space-2); padding-right: var(--space-2); }
    .ls-livebar .ls-pct { width: 38px; text-align: right; white-space: nowrap; flex: none; }
    .ls-go { flex: none; width: 56px; height: 56px; padding: 0; border-radius: 50%; border: none; background: var(--brand); color: #fff; font: inherit; font-size: var(--fs-base); font-weight: 800; letter-spacing: 0.5px; cursor: pointer; box-shadow: 0 2px 10px rgba(0,0,0,0.4); }
    .ls-go:disabled { opacity: 0.4; cursor: default; }
    .ls-go.on { background: transparent; box-shadow: inset 0 0 0 2px var(--brand); color: var(--brand); }
    .ls-master-icon { display: inline-flex; color: var(--text-2); }
    .ls-pick { display: flex; align-items: center; gap: var(--space-2); }
    .ls-pick .setting-input { width: 150px; }
    .ls-master { width: 110px; }
    .ls-bar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) 6px; padding: 0 0 14px; margin-bottom: 14px; border-bottom: 1px solid var(--border); }
    .ls-name { flex: 1 1 100%; min-width: 0; }
    .ls-fade { width: 68px; padding-left: var(--space-2); padding-right: var(--space-1); }
    .ls-bar .modal-btn:first-of-type { margin-left: auto; }
    .ls-props .ls-bar .ls-label { flex: none; }
    .ls-bar .modal-btn { padding-left: var(--space-3); padding-right: var(--space-3); }
    .ls-body { flex: 1; min-height: 0; display: grid; grid-template-columns: 300px minmax(0, 1fr) 300px; }
    .ls-body-empty { grid-template-columns: 300px minmax(0, 1fr); }
    .ls-col { border-right: 1px solid var(--border); padding: 14px; overflow-y: auto; display: flex; flex-direction: column; gap: var(--space-2); }
    .ls-head { display: flex; align-items: center; justify-content: space-between; }
    .ls-title { font-size: var(--fs-xs); font-weight: 700; letter-spacing: 0.5px; text-transform: uppercase; color: var(--brand); }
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
    .ls-live { font-size: var(--fs-xs); font-weight: 700; color: var(--brand); }
    .ls-sections { display: flex; flex-direction: column; gap: 6px; }
    .ls-section { display: grid; grid-template-columns: 84px 1fr; align-items: center; gap: var(--space-2); font-size: var(--fs-sm); color: var(--text-2); }
    .ls-section .setting-input { width: 100%; min-width: 0; }
    .ls-seg-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ls-center { position: relative; min-width: 0; overflow: hidden; background: var(--bg-hover); border-right: 1px solid var(--border); }
    .ls-center-in { height: 100%; overflow: auto; display: flex; flex-direction: column; align-items: center; justify-content: flex-start; gap: 18px; padding: 56px var(--space-6) 130px; }
    .ls-props { min-width: 0; padding: 14px var(--space-4); overflow-y: auto; }
    .ls-props-head { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--border); }
    .ls-props .ls-row { flex-wrap: wrap; gap: var(--space-2) 10px; }
    .ls-props .ls-row input[type=range] { flex: 1 1 120px; min-width: 0; }
    .ls-props .ls-label { min-width: 0; flex-basis: 100%; }
    .ls-props .ls-cue { flex: 1 1 0; min-width: 0; width: auto; }
    .ls-props .ls-seg { width: 100%; }
    .ls-props .ls-seg-btn { flex: 1; padding-left: var(--space-1); padding-right: var(--space-1); }
    .ls-stage-wrap { position: relative; width: 100%; max-width: 1100px; }
    .ls-stage { position: relative; aspect-ratio: 2.2 / 1; min-height: 200px; width: 100%; border-radius: var(--radius); background-color: #08080a; border: 1px solid var(--border); background-image: linear-gradient(rgba(255,255,255,0.035) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.035) 1px, transparent 1px); background-size: 10% 20%; overflow: hidden; touch-action: none; user-select: none; outline: none; }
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
    .ls-views { width: auto; align-self: flex-start; margin-bottom: var(--space-2); }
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
    .ls-menu { position: fixed; z-index: 10000; min-width: 190px; max-width: 260px; padding: 6px; background: var(--bg); border: 1px solid var(--border-md); border-radius: var(--radius); box-shadow: 0 10px 30px rgba(0,0,0,0.5); display: flex; flex-direction: column; gap: 1px; }
    .ls-menu-head { padding: 6px 10px 2px; font-size: var(--fs-sm); font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ls-menu-sec { padding: var(--space-2) 10px 2px; font-size: var(--fs-xs); color: var(--text-3); }
    .ls-menu-item { display: flex; justify-content: space-between; gap: var(--space-3); width: 100%; padding: 6px 10px; border: 0; border-radius: var(--radius-sm); background: none; color: var(--text); font: inherit; font-size: var(--fs-md); text-align: left; cursor: pointer; }
    .ls-menu-item:hover, .ls-menu-item:focus-visible { background: var(--bg-hover); }
    .ls-menu-mark { color: var(--text-2); }
    .ls-menu-sep { height: 1px; margin: var(--space-1) 6px; background: var(--border); }
    .ls-menu-ask { display: flex; gap: 6px; padding: var(--space-1); }
    .ls-menu-ask input { flex: 1; min-width: 0; padding: 5px var(--space-2); }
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
    .ls-cue-btn.empty:disabled { opacity: 0.35; }
    .ls-cue-name { font-size: var(--fs-sm); font-weight: 600; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ls-cue-mode { font-size: var(--fs-xs); color: var(--text-3); }
    .ls-bmenu { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) 10px; padding: 10px var(--space-3); border-radius: var(--radius-lg); border: 1px solid var(--border-md); background: var(--bg); }
    .ls-bmenu .setting-input { flex: 1 1 140px; min-width: 0; }
    .ls-bmenu .setting-hint { flex: 1 1 100%; margin: 0; }
    .ls-center-in > :first-child { margin-top: auto; }
    .ls-center-in > :last-child { margin-bottom: auto; }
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
    .ls-cuefade { width: 62px; padding-left: var(--space-2); padding-right: var(--space-1); }
    .ls-cuesec { font-size: var(--fs-sm); color: var(--text-3); }
    .ls-icon-mini { flex: none; width: 26px; height: 26px; border-radius: var(--radius-sm); border: 1px solid var(--border-md); background: none; color: var(--text-2); font: inherit; cursor: pointer; }
    .ls-icon-mini:hover:not(:disabled) { background: var(--bg-hover); color: var(--text); }
    .ls-icon-mini:disabled { opacity: 0.3; cursor: default; }
    .ls-controls { display: flex; flex-direction: column; gap: 10px; }
    .ls-swatches { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: center; }
    .ls-swatch { width: 30px; height: 30px; border-radius: 50%; border: 2px solid rgba(255,255,255,0.12); cursor: pointer; padding: 0; }
    .ls-swatch.on { border-color: var(--bg); box-shadow: 0 0 0 2px var(--text); }
    .ls-custom { width: 34px; height: 30px; padding: 0; border: 1px dashed var(--border-md); border-radius: var(--radius); background: transparent; cursor: pointer; }
    .ls-row { display: flex; align-items: center; gap: var(--space-3); }
    .ls-row input[type=range] { flex: 0 1 280px; }
    .ls-label { font-size: var(--fs-sm); color: var(--text-2); min-width: 70px; }
    .ls-pct { font-size: var(--fs-sm); color: var(--text-3); width: 40px; }
    .ls-gap { margin-top: 6px; }
    .ls-save-color { align-self: flex-start; }
    .ls-seg { display: inline-flex; border: 1px solid var(--border-md); border-radius: var(--radius); overflow: hidden; }
    .ls-seg-btn { padding: 7px var(--space-3); background: none; border: none; color: var(--text-2); font: inherit; font-size: var(--fs-sm); cursor: pointer; }
    .ls-seg-btn + .ls-seg-btn { border-left: 1px solid var(--border-md); }
    .ls-seg-btn.on { background: var(--brand); color: #fff; }
    .ls-remote { flex: none; align-self: center; display: flex; align-items: center; gap: 14px; margin: 0; padding: 6px 12px; border-radius: var(--radius); border: 1px solid var(--brand); font-size: var(--fs-xs); color: var(--text); }
    .ls-off { flex: none; align-self: center; margin: 0; padding: 5px 10px; border-radius: var(--radius); border: 1px solid var(--border-md); font-size: var(--fs-xs); color: var(--notice); }
    @media (max-width: 1100px) {
      .ls-body { grid-template-columns: 220px minmax(0, 1fr) 290px; }
      .ls-master { width: 80px; }
      .ls-pick .setting-input { width: 110px; }
      .ls-livebar { padding: var(--space-2) var(--space-3); gap: var(--space-2); }
      .ls-dock-side { gap: 6px; }
      .ls-livebar .modal-btn { width: 128px; }
    }
  `;
  document.head.appendChild(style);

  // Settings → MIDI → Lighting faders.
  document.getElementById('midi-faders-open')?.addEventListener('click', () => open('faders'));

  window.KairoLightsStudio = { open, close: close$, render, onStatus };
})();
