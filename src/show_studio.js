// KAIRO — the Screens tab: a grid of cues (columns) by layers (rows). Firing a column puts its layers up on the
// screens, calls its lights look, and the order of service can name it. Rules are in clip_grid_logic.js; the plan is
// docs/CLIP_GRID_AND_LED_SCREENS.md.
//
// The grid starts as the Director's saved Layouts, one column each. Until "Use these as my Layouts" is on, the Layouts
// are untouched and only columns that came from a Layout can put layers on the screens.
'use strict';
(function () {
  const G = window.KairoClipGridLogic;
  const { el } = window.KairoUI;
  let overlay = null;
  let grid = null;
  let colId = null;       // the column picked
  let cellRow = null;     // the layer picked in that column, or null
  let firedId = null;     // the column fired last
  let note = '';          // one line under the grid: what could not be done
  let overlayList = [];   // the overlays the app has, for the Overlay row
  let mediaItems = [];    // the Media Bin's videos and pictures, for the Background and Motion rows
  let clipState = {};     // the clip rows the screens show now: row → clip, or null once cleared
  let confirmDelete = false;
  let screenId = null;    // the screen picked in the room list
  let addOpen = false;    // the 'Add a screen' chooser in the room list
  let focus = 'screen';   // what the right panel is about: the picked 'screen' or the picked 'moment'
  let screens = [];       // the room: every screen, read from the outputs (screens_logic.js)

  const button = (label, cls, fn, title) => { const b = el('button', cls, label); b.type = 'button'; if (title) b.title = title; b.addEventListener('click', fn); return b; };
  const col = () => grid.columns.find(c => c.id === colId) || null;
  const lights = () => (window.KairoLighting && window.KairoLighting.config ? window.KairoLighting.config() : null);
  const sources = () => (typeof videoSourceList === 'function' ? videoSourceList().filter(s => s.enabled !== false) : []);
  const mine = () => settings.clipGridOn === true;

  function persist() {
    const patch = { clipGrid: grid };
    settings.clipGrid = grid;
    if (mine()) {
      settings.directorLooks = patch.directorLooks = G.mirrorLayouts(grid);
      window.KairoVideoDirector?.reloadLayouts();
    }
    saveSettingsPatch(patch);
  }
  function setGrid(next) { grid = next; persist(); render(); }

  // Turning it on: every Layout already saved becomes a column first, so none is lost, then the Layouts follow the grid.
  function useAsLayouts(on) {
    settings.clipGridOn = on;
    if (on) { grid = G.addNewLayouts(grid, settings.directorLooks); settings.directorLooks = G.mirrorLayouts(grid); settings.clipGrid = grid; window.KairoVideoDirector?.reloadLayouts(); saveSettingsPatch({ clipGridOn: true, clipGrid: grid, directorLooks: settings.directorLooks }); }
    else saveSettingsPatch({ clipGridOn: false });
    render();
  }

  // Firing: layers through the Director's Layout, then the lights look. What cannot happen is said in one line.
  // The clip rows go to every output page; the whole current state is sent each time, so a window that opens later gets it all.
  function sendClips(changes) {
    Object.assign(clipState, changes);
    fetch(`${SERVER}/api/look/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clips: { '*': clipState } }) })
      .then(r => { if (!r.ok) throw new Error(String(r.status)); })
      .catch((err) => { kairoLogFailure('show-clips-failed')(err); window.kairoProblem?.('The clips did not reach the screens.', 'show-clips'); });
  }
  // Test patterns: one per screen, never saved, and taken down when the tab closes so none is left on a live screen.
  const patternState = {};
  function sendPatterns() {
    return fetch(`${SERVER}/api/look/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ patterns: patternState }) })
      .then(r => { if (!r.ok) throw new Error(String(r.status)); })
      .catch((err) => { kairoLogFailure('show-patterns-failed')(err); window.kairoProblem?.('The test pattern did not reach the screen.', 'show-patterns'); });
  }
  function setPattern(id, pattern) {
    const sc = screens.find(x => x.id === id);
    patternState[id] = pattern ? { kind: pattern, name: sc ? sc.name : '' } : null;
    sendPatterns();
  }
  function clearPatterns() {
    if (!Object.values(patternState).some(Boolean)) return;
    Object.keys(patternState).forEach(k => { patternState[k] = null; });
    sendPatterns();
  }
  function fireMidi(id, msgs) {
    const cue = (Array.isArray(settings.midiCues) ? settings.midiCues : []).find(x => x.id === id);
    if (!cue) msgs.push('The MIDI cue this one sends no longer exists.');
    else if (!settings.midiOutput || !window.KairoMidiOut) msgs.push('MIDI out is not set up: Settings → Integrations.');
    else window.KairoMidiOut.send(cue);
  }
  function fireSound(sound, msgs) {
    const lane = window.KairoAudioLane;
    if (!lane) { msgs.push('The audio lane is not available.'); return; }
    if (sound.do === 'stop') { lane.fadeOut(); return; }
    const i = lane.tracks.findIndex(t => t.name === sound.track);
    if (i < 0) msgs.push('The track this cue plays is not in the audio library.');
    else lane.play(i);
  }
  // A cue's per-screen switches: only a layer that really changes is written, so the settings are not rewritten on every GO.
  // Like turning the layer on or off by hand in Settings → Outputs, the screen keeps it until another cue or the operator changes it.
  function applyScreenLayers(screens, msgs) {
    const list = S() ? S().fromSettings(settings, [], typeof PRIMARY_DISPLAY !== 'undefined' ? PRIMARY_DISPLAY : null) : [];
    Object.keys(screens).forEach((id) => {
      const sc = list.find(x => x.id === id);
      if (!sc) { msgs.push('A screen this cue sets is no longer in the room.'); return; }
      Object.keys(screens[id].layers).forEach((k) => {
        if (sc.shows.layers[k] !== screens[id].layers[k]) setOutputLayer(id, k, screens[id].layers[k]);
      });
    });
  }
  // `layersOnly`: the server already called the lights (an order-of-service segment started the moment).
  let firing = false;   // the cue's own Layout is being put up: the Director's "a Layout was sent" must not fire the cue again
  function fire(c, layersOnly, layersDone) {
    if (!c) return;
    const msgs = [];
    const plan = G.columnPlan(c);
    // Clips go straight to the screens; words, overlays and the camera go through the Director.
    const throughDirector = G.ROW_IDS.some(r => c.cells[r] && !(G.CLIP_ROWS.includes(r) && ['file', 'picture'].includes(c.cells[r].kind)) && !(r === 'motion'));
    if (Object.keys(plan.clips).length) sendClips(plan.clips);
    if (throughDirector && !layersDone) {
      const d = window.KairoVideoDirector;
      const onFile = (settings.directorLooks || []).some(l => l && l.id === c.id);
      if (!d || !d.isShown()) msgs.push('Turn on Director mode to put the layers on the screens.');
      else if (!onFile) msgs.push('This cue is not one of your Layouts yet. Turn on “Use these as my Layouts”.');
      else { firing = true; try { d.useLayout(c.id); } finally { firing = false; } }
    }
    if (Object.keys(plan.screens).length) applyScreenLayers(plan.screens, msgs);
    if (plan.skipped.length) msgs.push('Some clips cannot play yet.');
    if (!layersOnly && c.light && window.KairoLighting) window.KairoLighting.go(c.light);
    // The cue's sound goes from here whoever fired it (the tab, a segment, OSC, a macro). When a segment starts the cue the server
    // already called the lights and sent the MIDI, so a window that is open does not send it twice.
    if (plan.midiCue && !layersOnly) fireMidi(plan.midiCue, msgs);
    if (plan.sound) fireSound(plan.sound, msgs);
    firedId = c.id;
    note = msgs.join(' ');
    render();
  }
  // The Director sent a Layout (Alt+1 to 9 stages one, Space or Send puts it up). While the cues are the Layouts, a Layout that is a
  // cue also does the rest of the cue: lights, MIDI, sound, clips, per-screen switches. Its layers are already up.
  function layoutSent(id) {
    if (firing || !settings.clipGridOn) return;
    const c = cues().columns.find(x => x.id === id);
    if (c) fire(c, false, true);
  }
  // From the order of service or a trigger: the layers of a column by its id.
  // The cues as they are now: the tab's own copy while it is open, otherwise the saved settings, read each time (a call that
  // comes before the settings have loaded, or after another window changed them, must not stick to an old copy).
  const cues = () => (overlay && grid ? grid : G.gridFor(settings));
  function fireById(id, layersOnly) { const c = cues().columns.find(x => x.id === id); if (c) fire(c, layersOnly); return !!c; }
  // By name: the slug of the cue's name (OSC /kairo/cue/<slug>, a macro step). Unknown names are said, not ignored.
  function fireByName(slug) {
    const c = G.cueBySlug(cues(), slug);
    if (!c) { window.kairoProblem?.(`No cue is called “${slug}”.`, 'show-cue-name'); return false; }
    fire(c);
    return true;
  }
  const cueActions = () => G.cueActions(cues());
  function fireAt(n) { const c = G.columnAt(cues(), n); return c ? fireById(c.id) : false; }

  // ── Drawing ──
  const OFFER = { background: true, motion: true, words: true, overlay: true };
  const rows = () => G.ROWS.filter(r => OFFER[r.id]);
  function cellText(clip) {
    if (!clip) return '';
    if (clip.kind === 'off') return 'No video';
    if (clip.kind === 'file' || clip.kind === 'picture') return clip.name || (clip.kind === 'file' ? 'Video' : 'Picture');
    if (clip.kind === 'input') { const s = sources().find(x => x.id === clip.videoId); return clip.videoId === '@first' || !clip.videoId ? 'First input' : s ? s.name || 'Input' : 'Input'; }
    if (clip.kind === 'words') {
      const on = G.WORD_LAYERS.filter(k => clip.layers[k]);
      return on.length === G.WORD_LAYERS.length ? 'All words' : on.length ? on.map(k => k[0].toUpperCase() + k.slice(1)).join(', ') : 'None';
    }
    if (clip.kind === 'overlays') return clip.ids === null ? '' : clip.ids.length ? `${clip.ids.length} overlay${clip.ids.length === 1 ? '' : 's'}` : 'No overlays';
    return clip.kind;
  }

  // ── The room ──
  const S = () => window.KairoScreens;
  function readRoom() {
    const detected = typeof cachedScreens !== 'undefined' ? cachedScreens : [];
    screens = S().fromSettings(settings, detected, typeof PRIMARY_DISPLAY !== 'undefined' ? PRIMARY_DISPLAY : null);
    screens = screens.map((x, i) => [x, i]).sort((a, b) => S().KIND_IDS.indexOf(a[0].kind) - S().KIND_IDS.indexOf(b[0].kind) || a[1] - b[1]).map(x => x[0]);   // grouped as the list shows them
    if (!screens.some(x => x.id === screenId)) screenId = screens[0] ? screens[0].id : null;
  }
  const screen = () => screens.find(x => x.id === screenId) || null;
  // On air: patched to a display that is connected, or a sender that is switched on.
  const onAir = (sc) => sc.goes.type === 'display' ? !!sc.goes.connected : sc.goes.type !== 'none' && sc.goes.enabled !== false;
  function openOutputs() {
    close();
    document.getElementById('settings-btn')?.click();
    document.querySelector('.settings-nav-item[data-pane="outputs"]')?.click();
  }
  // Adding goes through the same menu items as Settings → Outputs, so a new screen is made exactly the same way.
  function addScreen(type) {
    const item = document.querySelector(`#outputs-add-menu [data-add-type="${type}"]`);
    if (!item) return;
    item.click();
    addOpen = false; focus = 'screen';
    readRoom();
    if (typeof selectedOutputId !== 'undefined' && screens.some(x => x.id === selectedOutputId)) screenId = selectedOutputId;
    render();
  }
  function addChooser() {
    const box = el('div', 'ss-add');
    const choices = [['display', 'Display', 'A projector, TV or LED processor on a screen output'], ['monitor', 'Stage monitor', 'Clock, countdown and what is next'], ['ndi', 'NDI', 'A picture other computers can take over the network'], ['syphon', typeof nativeSenderLabel === 'function' ? nativeSenderLabel() : 'Syphon', 'A picture other apps on this computer can take'], ['decklink', 'DeckLink', 'A Blackmagic card output']];
    choices.forEach(([type, name, hint]) => {
      if (!document.querySelector(`#outputs-add-menu [data-add-type="${type}"]`)) return;
      const b = button('', 'ls-look', () => addScreen(type), hint);
      b.appendChild(el('span', 'ls-look-name', name));
      box.appendChild(b);
    });
    return box;
  }
  const pickScreen = (id) => { screenId = id; focus = 'screen'; render(); };
  const pickMoment = (id, row) => { colId = id; cellRow = row || null; confirmDelete = false; focus = 'moment'; render(); };

  // The left column, as in the Lights workspace: the room's screens first (that is what this tab is for), then the cues.
  // A titled group: the side panels are built from these so every group has the same padding and gap.
  function group(title, action, ...children) {
    const g = el('section', 'ss-pgroup');
    const head = el('div', 'ss-pgroup-head');
    head.appendChild(el('div', 'ls-title', title));
    if (action) head.appendChild(action);
    g.appendChild(head);
    children.filter(Boolean).forEach(c => g.appendChild(c));
    return g;
  }

  function leftColumn() {
    const col$ = el('div', 'ls-col ss-panel');
    const list = el('div', 'ls-looks');
    S().KINDS.forEach(k => {
      const members = screens.filter(x => x.kind === k.id);
      if (!members.length) return;
      list.appendChild(el('div', 'ss-group', k.name));
      members.forEach(sc => {
        const row = button('', 'ls-look' + (sc.id === screenId && focus === 'screen' ? ' active' : ''), () => pickScreen(sc.id));
        row.appendChild(el('span', 'ls-look-name', sc.name));
        row.appendChild(el('span', 'ss-dim', sc.size.width && sc.size.height ? `${sc.size.width}×${sc.size.height}` : ''));
        list.appendChild(row);
      });
    });
    if (!screens.length) list.appendChild(el('p', 'setting-hint', 'No screens yet. Add one with Add a screen.'));
    col$.appendChild(group(`Screens (${screens.length})`, button('Add a screen', 'modal-btn secondary', () => { addOpen = !addOpen; render(); }, 'Add a display, a monitor or a sender'),
      addOpen ? addChooser() : null, list, button('OBS and more: Settings → Outputs', 'ss-link', openOutputs, 'OBS and the rest of the output settings')));

    const ml = el('div', 'ls-looks');
    grid.columns.forEach((c, i) => {
      const row = button('', 'ls-look' + (c.id === colId && focus === 'moment' ? ' active' : ''), () => pickMoment(c.id));
      row.appendChild(el('span', 'ls-look-name', c.name));
      if (c.id === firedId) row.appendChild(el('span', 'ls-live', 'Live'));
      if (i < 9) row.title = `Alt+${i + 1}, OSC and macros: column-${i + 1}`;
      ml.appendChild(row);
    });
    if (!grid.columns.length) ml.appendChild(el('p', 'setting-hint', 'A cue is what the screens, lights, MIDI and sound do together: Worship, Message, Altar call.'));
    col$.appendChild(group(`Cues (${grid.columns.length})`, button('New cue', 'modal-btn secondary', () => { const next = G.newColumn(grid, ''); colId = next.columns[next.columns.length - 1].id; cellRow = null; confirmDelete = false; focus = 'moment'; setGrid(next); }, 'Make a new cue'), ml));

    const sw = el('label', 'ss-switch');
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = mine();
    cb.addEventListener('change', () => useAsLayouts(cb.checked));
    sw.append(cb, el('span', '', 'Use these as my Layouts'));
    col$.appendChild(group('Layouts', null, sw, el('p', 'setting-hint', mine() ? 'The Director’s Layouts follow the cues, in this order. Alt+1 to 9 load cues 1 to 9.' : 'Off: your Layouts are untouched. Turn on to build cues here.')));
    return col$;
  }

  // The dock across the top of the middle: one tab per screen. The tab picked is the screen the middle shows
  // (Preview, Program and its settings on the right); the screens themselves are not touched.
  function screenDock() {
    const bar = el('div', 'ss-sdock');
    screens.forEach((sc) => {
      const on = sc.id === screenId;
      const tile = button('', 'ss-tile' + (on ? ' on' : ''), () => pickScreen(sc.id), `Show ${sc.name} in the middle`);
      tile.setAttribute('aria-pressed', String(on));
      tile.append(el('span', 'ss-tile-name', sc.name));
      if (onAir(sc)) tile.appendChild(el('span', 'ls-live', 'On air'));
      bar.appendChild(tile);
    });
    if (!screens.length) bar.appendChild(el('span', 'ss-dim', 'No screens yet'));
    return bar;
  }

  // What the picked screen is, in one line under its Preview and Program, plus anything wrong in the room.
  function screenFacts() {
    const wrap = el('div', 'ss-facts');
    const sc = screen();
    if (!sc) { wrap.appendChild(el('p', 'setting-hint', 'No screens yet. Add one with Add a screen.')); return wrap; }
    wrap.appendChild(el('div', 'ss-dim', [S().kindName(sc.kind), S().sizeText(sc), S().ratioText(sc), S().layersText(sc), S().goesText(sc)].filter(Boolean).join(' · ')));
    S().check(screens).forEach(p => wrap.appendChild(el('p', 'setting-hint ss-warn', p)));
    return wrap;
  }

  // ── Preview and Program ──
  // Two small screens above the grid: Preview is the cue picked (staged, nothing sent), Program is the cue on the
  // screens now. Both draw the cue's clips the same way, so what Preview shows is what GO will put up.
  const monCache = {};   // 'preview' → { sig, node }: kept so a playing clip does not restart on every redraw
  const BLEND = { add: 'plus-lighter', multiply: 'multiply', screen: 'screen' };
  function monitor(kind, c) {
    const wrap = el('div', 'ss-mon');
    const sig = c ? JSON.stringify([c.id, c.light, c.cells]) : '';
    let cached = monCache[kind];
    if (!cached || cached.sig !== sig) {
      const box = el('div', 'ss-screenbox');
      if (c) {
        G.CLIP_ROWS.forEach(row => {
          const clip = c.cells[row];
          if (!clip || (clip.kind !== 'file' && clip.kind !== 'picture')) return;
          const m = el(clip.kind === 'file' ? 'video' : 'img', 'ss-layer');
          if (clip.kind === 'file') { m.muted = true; m.loop = clip.loop !== false; m.autoplay = true; m.playsInline = true; m.playbackRate = clip.speed || 1; }
          m.src = typeof authedMediaUrl === 'function' ? authedMediaUrl(clip.path) : clip.path;
          m.style.opacity = String((clip.opacity == null ? 100 : clip.opacity) / 100);
          m.style.mixBlendMode = BLEND[clip.blend] || 'normal';
          m.addEventListener('error', () => m.remove());
          box.appendChild(m);
        });
        const bg = c.cells.background;
        if (bg && bg.kind === 'input') box.appendChild(el('span', 'ss-chip ss-chip-top', 'Live input'));
        const chips = el('div', 'ss-chips');
        const w = c.cells.words;
        if (w) chips.appendChild(el('span', 'ss-chip', cellText(w)));
        const o = c.cells.overlay;
        if (o && o.ids && o.ids.length) chips.appendChild(el('span', 'ss-chip', cellText(o)));
        if (chips.childNodes.length) box.appendChild(chips);
      }
      cached = monCache[kind] = { sig, node: box };
    }
    const sc = screen();
    const fitBox = el('div', 'ss-fit');
    const ratio = sc && sc.size.width && sc.size.height ? sc.size.width / sc.size.height : 16 / 9;
    cached.node.style.setProperty('--ar', String(ratio));
    cached.node.style.setProperty('--ar-n', String(ratio));
    fitBox.appendChild(cached.node);
    wrap.appendChild(fitBox);
    cached.node.querySelectorAll('video').forEach(v => { const p = v.play(); if (p && p.catch) p.catch(() => {}); });
    const L = lights();
    const look = c && c.light && L ? (L.scenes || []).find(x => x.id === c.light) : null;
    wrap.appendChild(el('div', 'ss-dim', look ? `Lights: ${look.name}` : 'Lights: no change'));
    return wrap;
  }
  // The stage: every screen as a live copy of its real output page, side by side and to scale (the Monitor's own
  // buildMonitorFrame, app_preview.js, so what is here is what is on the screen). Click one to pick it. The copies are
  // kept between redraws so a playing clip does not restart.
  const stageFrames = new Map();   // 'id|WxH' → the live copy
  let stageRO = null;
  function disposeStage() {
    if (stageRO) { stageRO.disconnect(); stageRO = null; }
    stageFrames.forEach(node => { try { disposeMonitorFrames(node); } catch { /* already gone */ } });
    stageFrames.clear();
  }
  function stageView() {
    const host = el('div', 'ss-stage');
    const outs = typeof allConfiguredOutputs === 'function' ? allConfiguredOutputs() : [];
    const items = screens.map(sc => {
      const o = outs.find(x => x.id === sc.id);
      const r = o && typeof monitorResolution === 'function' ? monitorResolution(o) : { w: sc.size.width || 1920, h: sc.size.height || 1080 };
      return { sc, o, w: r.w, h: r.h, plan: sc.plan };
    });
    const live = new Set();
    const boxes = new Map();
    items.forEach(it => {
      const box = el('div', 'ss-stage-box' + (it.sc.id === screenId ? ' sel' : '') + (onAir(it.sc) ? '' : ' off'));
      box.setAttribute('role', 'button'); box.tabIndex = 0;
      box.setAttribute('aria-label', `${it.sc.name}: pick to see its settings`);
      box.addEventListener('click', () => pickScreen(it.sc.id));
      box.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickScreen(it.sc.id); } });
      if (it.o && typeof buildMonitorFrame === 'function') {
        const key = `${it.o.id}|${it.w}x${it.h}`;
        live.add(key);
        let node = stageFrames.get(key);
        if (!node) { node = buildMonitorFrame(it.o); stageFrames.set(key, node); }
        box.appendChild(node);
      }
      box.appendChild(el('span', 'ss-chip ss-chip-top', it.sc.name));
      boxes.set(it.sc.id, box);
      host.appendChild(box);
    });
    stageFrames.forEach((node, key) => { if (!live.has(key)) { try { disposeMonitorFrames(node); } catch { /* gone */ } stageFrames.delete(key); } });
    const place = () => {
      const rect = host.getBoundingClientRect();
      S().stageLayout(items.map(i => ({ id: i.sc.id, w: i.w, h: i.h, plan: i.plan })), rect.width, rect.height, 12).forEach(r => {
        const b = boxes.get(r.id);
        if (b) { b.style.left = `${Math.round(r.x)}px`; b.style.top = `${Math.round(r.y)}px`; b.style.width = `${Math.round(r.w)}px`; b.style.height = `${Math.round(r.h)}px`; }
      });
    };
    if (stageRO) stageRO.disconnect();
    stageRO = new ResizeObserver(place);
    stageRO.observe(host);
    return host;
  }
  // The big picture. Program: every screen as it is on air now. Preview: the cue picked, as it will look (nothing sent
  // until Send to Program). The bar above says which, and holds the one button that puts the cue up.
  let stageMode = 'program';
  function stageBar() {
    const bar = el('div', 'ss-stagebar');
    const seg = el('div', 'ss-seg');
    [['program', 'On air'], ['preview', 'Preview']].forEach(([id, name]) => {
      const b = button(name, 'ss-seg-btn' + (stageMode === id ? ' on' : ''), () => { stageMode = id; render(); }, id === 'program' ? 'Show what is on the screens now' : 'Show the cue picked, before it goes up');
      b.setAttribute('aria-pressed', String(stageMode === id));
      seg.appendChild(b);
    });
    const c = col();
    const live = !!c && c.id === firedId;
    const go = button(live ? 'Live' : 'Send to Program', 'modal-btn ' + (live ? 'secondary' : 'primary'), () => fire(c), c ? `Put “${c.name}” on the screens` : '');
    go.disabled = !c || live;
    bar.append(seg, el('span', 'ss-dim ss-stagebar-cue', c ? c.name : 'No cue picked'), go);
    return bar;
  }
  function monitors() {
    const row = el('div', 'ss-mons');
    row.append(stageBar(), stageMode === 'preview' ? monitor('preview', col()) : stageView());
    return row;
  }

  const layerName = (k) => { const l = S() && S().LAYERS.find(x => x.id === k); return l ? l.name : k; };
  function screenCellText(set) {
    if (!set) return '';
    const on = Object.keys(set).filter(k => set[k]).map(layerName), off = Object.keys(set).filter(k => !set[k]).map(layerName);
    return [on.length ? `On: ${on.join(', ')}` : '', off.length ? `Off: ${off.join(', ')}` : ''].filter(Boolean).join('. ');
  }
  function gridView() {
    const wrap = el('div', 'ss-grid-wrap');
    if (!grid.columns.length) {
      const none = el('div', 'ls-empty');
      none.append(el('p', 'setting-hint', 'Make a cue to set what the screens and lights do together.'), button('New cue', 'modal-btn primary', () => { const next = G.newColumn(grid, ''); colId = next.columns[0].id; setGrid(next); }));
      wrap.appendChild(none);
      return wrap;
    }
    const table = el('div', 'ss-table');
    table.style.gridTemplateColumns = `84px repeat(${grid.columns.length}, minmax(120px, 1fr))`;
    table.appendChild(el('div', 'ss-corner'));
    grid.columns.forEach((c, i) => {
      const h = button('', 'ss-colhead' + (c.id === colId ? ' sel' : '') + (c.id === firedId ? ' live' : ''), () => pickMoment(c.id), 'Show this cue in Preview');
      h.append(el('span', 'ss-num', i < 9 ? String(i + 1) : ''), el('span', 'ss-name', c.name));
      table.appendChild(h);
    });
    rows().forEach(r => {
      table.appendChild(el('div', 'ss-rowname', r.name));
      grid.columns.forEach(c => {
        const clip = c.cells[r.id];
        table.appendChild(button(cellText(clip), 'ss-cell' + (clip ? ' full' : '') + (c.id === colId && cellRow === r.id ? ' sel' : ''), () => pickMoment(c.id, r.id), clip ? '' : 'Empty: leaves this layer as it was'));
      });
    });
    // One row per screen: what the cue switches on or off on that screen. Empty leaves the screen as it is.
    (screens || []).forEach(sc => {
      table.appendChild(el('div', 'ss-rowname', sc.name));
      grid.columns.forEach(c => {
        const set = c.screens && c.screens[sc.id] ? c.screens[sc.id].layers : null;
        table.appendChild(button(screenCellText(set), 'ss-cell' + (set ? ' full' : '') + (c.id === colId && cellRow === 'screen:' + sc.id ? ' sel' : ''), () => pickMoment(c.id, 'screen:' + sc.id), set ? '' : 'Empty: leaves this screen as it is'));
      });
    });
    wrap.appendChild(table);
    if (note) wrap.appendChild(el('p', 'setting-hint ss-warn', note));
    return wrap;
  }

  // One screen in one cue: each layer is left as it is, switched on, or switched off.
  function screenCellEditor(c, id) {
    const box = el('div', 'ss-edit');
    const sc = (screens || []).find(x => x.id === id);
    box.appendChild(el('div', 'ls-title ls-sub', sc ? sc.name : 'Screen'));
    if (!sc) { box.appendChild(el('p', 'setting-hint', 'This screen is no longer in the room.')); return box; }
    const cur = c.screens && c.screens[id] ? c.screens[id].layers : {};
    const change = (k, v) => {
      const layers = Object.assign({}, cur);
      if (v === '') delete layers[k]; else layers[k] = v === 'on';
      const next = Object.assign({}, c.screens); if (Object.keys(layers).length) next[id] = { layers }; else delete next[id];
      grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === c.id ? Object.assign({}, x, { screens: next }) : x)) }));
      persist(); render();
    };
    S().LAYERS.forEach((l) => {
      const r = el('div', 'ls-row');
      const sel = el('select', 'setting-input'); sel.setAttribute('aria-label', `${l.name} on ${sc.name}`);
      [['', 'Leave as it is'], ['on', 'On'], ['off', 'Off']].forEach(([v, t]) => sel.appendChild(new Option(t, v)));
      sel.value = typeof cur[l.id] === 'boolean' ? (cur[l.id] ? 'on' : 'off') : '';
      sel.addEventListener('change', () => change(l.id, sel.value));
      r.append(el('span', 'ls-label', l.name), sel);
      box.appendChild(r);
    });
    box.appendChild(el('p', 'setting-hint', 'When this cue goes to Program, the screen keeps these switches until another cue or you change them.'));
    return box;
  }

  function cellEditor(c, row) {
    if (row.startsWith('screen:')) return screenCellEditor(c, row.slice(7));
    const box = el('div', 'ss-edit');
    const name = G.ROWS.find(r => r.id === row).name;
    box.appendChild(el('div', 'ls-title ls-sub', name));
    const clip = c.cells[row];
    // Editing the cue that is live changes the screens at once; any other cue waits for its GO.
    const set = (v) => {
      setGrid(G.setClip(grid, c.id, row, v));
      if (c.id === firedId && G.CLIP_ROWS.includes(row)) {
        const next = grid.columns.find(x => x.id === c.id);
        const plan = next ? G.columnPlan(next) : null;
        if (plan && row in plan.clips) sendClips({ [row]: plan.clips[row] });   // Leave as it is sends nothing: the screen keeps what it shows
      }
    };
    if (row === 'background' || row === 'motion') {
      const bg = row === 'background';
      const sel = el('select', 'setting-input');
      sel.setAttribute('aria-label', name);
      sel.appendChild(new Option('Leave as it is', ''));
      sel.appendChild(new Option(bg ? 'No video or clip' : 'Clear this layer', 'off'));
      if (bg) { sel.appendChild(new Option('First input', 'in:@first')); sources().forEach(s => sel.appendChild(new Option(s.name || 'Input', 'in:' + s.id))); }
      sel.appendChild(new Option('Video from the Media Bin', 'file'));
      sel.appendChild(new Option('Picture from the Media Bin', 'picture'));
      sel.value = !clip ? '' : clip.kind === 'off' ? 'off' : clip.kind === 'input' ? 'in:' + (clip.videoId || '@first') : clip.kind;
      sel.addEventListener('change', () => {
        const v = sel.value;
        if (v === '') return set(null);
        if (v === 'off') return set({ kind: 'off' });
        if (v.startsWith('in:')) return set({ kind: 'input', videoId: v.slice(3) });
        const first = mediaItems.find(m => (v === 'file' ? m.kind === 'video' : m.kind === 'image'));
        if (!first) { note = `There is no ${v === 'file' ? 'video' : 'picture'} in the Media Bin yet.`; return render(); }
        set({ kind: v, path: first.url, name: first.name });
      });
      box.appendChild(sel);
      if (clip && (clip.kind === 'file' || clip.kind === 'picture')) {
        const pick = el('select', 'setting-input'); pick.setAttribute('aria-label', 'File');
        mediaItems.filter(m => (clip.kind === 'file' ? m.kind === 'video' : m.kind === 'image')).forEach(m => pick.appendChild(new Option(m.name, m.url)));
        if (!mediaItems.some(m => m.url === clip.path)) pick.appendChild(new Option(clip.name || 'Missing file', clip.path));
        pick.value = clip.path;
        pick.addEventListener('change', () => { const m = mediaItems.find(x => x.url === pick.value); set(Object.assign({}, clip, { path: pick.value, name: m ? m.name : clip.name })); });
        box.appendChild(pick);
        const slider = (label, min, max, step, val, fmt, apply) => {
          const r = el('div', 'ls-row');
          const inp = el('input'); inp.type = 'range'; inp.min = String(min); inp.max = String(max); inp.step = String(step); inp.value = String(val); inp.setAttribute('aria-label', label);
          const out = el('span', 'ls-pct', fmt(val));
          inp.addEventListener('input', () => { out.textContent = fmt(Number(inp.value)); });
          inp.addEventListener('change', () => set(Object.assign({}, clip, apply(Number(inp.value)))));
          r.append(el('span', 'ls-label', label), inp, out);
          return r;
        };
        box.appendChild(slider('Opacity', 0, 100, 1, clip.opacity, v => `${v}%`, v => ({ opacity: v })));
        const bl = el('select', 'setting-input'); bl.setAttribute('aria-label', 'Blend');
        [['normal', 'Normal'], ['add', 'Add (glow)'], ['multiply', 'Multiply (darken)'], ['screen', 'Screen (lighten)']].forEach(([k, l]) => bl.appendChild(new Option(l, k)));
        bl.value = clip.blend;
        bl.addEventListener('change', () => set(Object.assign({}, clip, { blend: bl.value })));
        box.appendChild(bl);
        if (clip.kind === 'file') {
          box.appendChild(slider('Speed', 0.25, 4, 0.25, clip.speed, v => `${v}×`, v => ({ speed: v })));
          const l = el('label', 'ss-check'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = clip.loop;
          cb.addEventListener('change', () => set(Object.assign({}, clip, { loop: cb.checked })));
          l.append(cb, el('span', '', 'Loop')); box.appendChild(l);
        }
      }
    } else if (row === 'words') {
      const cur = clip ? clip.layers : null;
      G.WORD_LAYERS.forEach(k => {
        const l = el('label', 'ss-check'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = cur ? cur[k] : true;
        cb.addEventListener('change', () => { const layers = Object.assign({}, cur || { bible: true, slide: true, media: true, timer: true }, { [k]: cb.checked }); set({ kind: 'words', layers }); });
        l.append(cb, el('span', '', k[0].toUpperCase() + k.slice(1))); box.appendChild(l);
      });
      if (clip) box.appendChild(button('Leave as it is', 'ss-link', () => set(null)));
      else box.appendChild(el('p', 'setting-hint', 'Empty: the words layers stay as they were. Tick or untick to set them.'));
    } else if (row === 'overlay') {
      const cur = clip && clip.ids ? clip.ids : [];
      if (!overlayList.length) box.appendChild(el('p', 'setting-hint', 'No overlays yet. Make them in the Overlays panel.'));
      overlayList.forEach(o => {
        const l = el('label', 'ss-check'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = cur.includes(o.id);
        cb.addEventListener('change', () => set({ kind: 'overlays', ids: cb.checked ? [...cur, o.id] : cur.filter(x => x !== o.id) }));
        l.append(cb, el('span', '', o.name || o.id)); box.appendChild(l);
      });
      if (clip) box.appendChild(button('Leave as it is', 'ss-link', () => set(null)));
    }
    return box;
  }

  // Learn: the next MIDI note played becomes the cue's trigger. The server listens for half a minute after the ask and keeps the
  // last note it heard; this watches for a newer one.
  let learning = null;   // the cue id being learned, or null
  let learnTimer = null;
  function stopLearning(say) { clearInterval(learnTimer); learnTimer = null; learning = null; if (say !== undefined) note = say; render(); }
  async function learnNote(c) {
    stopLearning();
    const get = async () => (await fetch(`${SERVER}/api/midi/status`)).json();
    try {
      const before = await get();
      const start = before.lastNote ? before.lastNote.count : 0;
      const r = await fetch(`${SERVER}/api/midi/learn-note`, { method: 'POST' });
      if (!r.ok) throw new Error(String(r.status));
      learning = c.id; note = ''; render();
      const began = Date.now();
      learnTimer = setInterval(async () => {
        try {
          const s = await get();
          if (s.lastNote && s.lastNote.count > start) {
            clearInterval(learnTimer); learnTimer = null; learning = null;
            grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === c.id ? Object.assign({}, x, { midiTrigger: { channel: s.lastNote.channel, note: s.lastNote.note } }) : x)) }));
            persist(); note = ''; render();
          } else if (Date.now() - began > 30000) stopLearning(s.inputs && s.inputs.length ? 'No note arrived. Press Learn and play it again.' : 'No MIDI input found. Plug it in, then press Learn.');
        } catch (err) { kairoLogFailure('show-learn-failed')(err); stopLearning('Could not reach the MIDI input.'); }
      }, 400);
    } catch (err) { kairoLogFailure('show-learn-failed')(err); window.kairoProblem?.('Learning a MIDI note did not start.', 'show-learn'); }
  }
  function triggerRow(c, edit) {
    const wrap = el('div', 'ss-trigger');
    wrap.appendChild(el('div', 'ls-title ls-sub', 'Starts from a MIDI note'));
    const row = el('div', 'ls-row');
    const on = learning === c.id;
    row.append(
      el('span', 'ss-dim', on ? 'Play the note now…' : c.midiTrigger ? G.triggerText(c.midiTrigger) : 'None'),
      button(on ? 'Cancel' : 'Learn', 'modal-btn secondary', () => (on ? stopLearning('') : learnNote(c)), 'Play a note on your MIDI device to set it'),
    );
    if (c.midiTrigger && !on) row.appendChild(button('Clear', 'ss-link', () => edit({ midiTrigger: null })));
    wrap.appendChild(row);
    const clash = G.triggerClash(grid, c);
    if (clash) wrap.appendChild(el('p', 'setting-hint ss-warn', `“${clash.name}” listens for this note too. The first cue in the list answers.`));
    wrap.appendChild(el('p', 'setting-hint', 'Needs Kairo to hear your MIDI device: it listens while a cue has a note.'));
    return wrap;
  }

  // The settings column, as in the Lights workspace: a bar with the name and Delete, then the cue's settings.
  function momentInspector() {
    const box = el('div', 'ls-props');
    const c = col();
    if (!c) { box.appendChild(el('p', 'setting-hint', 'Pick a cue to set what it does.')); return box; }
    const bar = el('div', 'ls-bar');
    const name = el('input', 'setting-input ls-name'); name.type = 'text'; name.value = c.name; name.maxLength = 40; name.setAttribute('aria-label', 'Cue name');
    name.addEventListener('change', () => { const n = name.value.trim(); if (n && n !== c.name) { grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === c.id ? Object.assign({}, x, { name: n }) : x)) })); persist(); render(); } });
    bar.append(name, button(confirmDelete ? 'Really delete?' : 'Delete', 'modal-btn secondary', () => {
      if (!confirmDelete) { confirmDelete = true; render(); return; }
      confirmDelete = false;
      const next = G.normalize(Object.assign({}, grid, { columns: grid.columns.filter(x => x.id !== c.id) }));
      colId = next.columns[0] ? next.columns[0].id : null; cellRow = null; setGrid(next);
    }));
    box.appendChild(bar);
    const L = lights();
    if (L && (L.fixtures || []).length) {
      box.appendChild(el('div', 'ls-title', 'Lights'));
      const sel = el('select', 'setting-input'); sel.setAttribute('aria-label', 'Lights look');
      sel.appendChild(new Option('No change', ''));
      (L.scenes || []).forEach(s => sel.appendChild(new Option(s.name, s.id)));
      sel.value = (L.scenes || []).some(s => s.id === c.light) ? c.light : '';
      sel.addEventListener('change', () => { grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === c.id ? Object.assign({}, x, { light: sel.value || null }) : x)) })); persist(); render(); });
      box.appendChild(sel);
    }
    const edit = (change) => { grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === c.id ? Object.assign({}, x, change) : x)) })); persist(); render(); };
    box.appendChild(el('div', 'ls-title ls-sub', 'MIDI'));
    const midiList = Array.isArray(settings.midiCues) ? settings.midiCues : [];
    if (settings.midiOutput && midiList.length) {
      const m = el('select', 'setting-input'); m.setAttribute('aria-label', 'MIDI cue');
      m.appendChild(new Option('None', ''));
      midiList.forEach(x => m.appendChild(new Option(x.name, x.id)));
      if (c.midiCue && !midiList.some(x => x.id === c.midiCue)) m.appendChild(new Option('Missing MIDI cue', c.midiCue));
      m.value = c.midiCue || '';
      m.addEventListener('change', () => edit({ midiCue: m.value || null }));
      box.appendChild(m);
    } else box.appendChild(el('p', 'setting-hint', 'Set up MIDI out and its cues under Settings → Integrations, then pick one here.'));
    box.appendChild(triggerRow(c, edit));
    box.appendChild(el('div', 'ls-title ls-sub', 'Sound'));
    const lane = window.KairoAudioLane;
    const act = el('select', 'setting-input'); act.setAttribute('aria-label', 'Sound');
    [['', 'No change'], ['play', 'Play a track'], ['stop', 'Fade the music out']].forEach(([v, l]) => act.appendChild(new Option(l, v)));
    act.value = c.sound ? c.sound.do : '';
    act.addEventListener('change', () => {
      if (act.value === 'stop') edit({ sound: { do: 'stop' } });
      else if (act.value === 'play') { const first = lane && lane.tracks[0]; edit({ sound: first ? { do: 'play', track: first.name } : null }); }
      else edit({ sound: null });
    });
    box.appendChild(act);
    if (c.sound && c.sound.do === 'play' && lane) {
      const t = el('select', 'setting-input'); t.setAttribute('aria-label', 'Track');
      lane.tracks.forEach(x => t.appendChild(new Option(x.label || x.name, x.name)));
      if (!lane.tracks.some(x => x.name === c.sound.track)) t.appendChild(new Option('Missing track', c.sound.track));
      t.value = c.sound.track;
      t.addEventListener('change', () => edit({ sound: { do: 'play', track: t.value } }));
      box.appendChild(t);
    }
    if (!lane || !lane.tracks.length) box.appendChild(el('p', 'setting-hint', 'Add music in the audio lane (Media tab), then pick a track here.'));
    box.appendChild(startsWith(c));
    if (cellRow) box.appendChild(cellEditor(c, cellRow));
    else box.appendChild(el('p', 'setting-hint ls-sub', 'Pick a cell in the grid to set what this cue does on that layer or screen.'));
    return box;
  }

  // The picked screen. What kind it is and where it goes are said first; below is the screen's own editor (the same one
  // Settings → Outputs shows: name, display, size, theme, keying, fit, layers, remove), so editing lives here too.
  // The picked screen's settings in four groups: what it is, where it goes, what it shows, and tools for the room.
  // The output editor underneath is the one Settings → Outputs uses; its parts are sorted into the groups here.
  function screenInspector() {
    const box = el('div', 'ls-props ss-panel');
    const sc = screen();
    if (!sc) { box.appendChild(el('p', 'setting-hint', 'Pick a screen to see its settings.')); return box; }

    const kind = el('select', 'setting-input'); kind.setAttribute('aria-label', 'What kind of screen');
    S().KINDS.forEach(k => kind.appendChild(new Option(k.name, k.id)));
    kind.value = sc.kind;
    kind.addEventListener('change', () => { const next = S().withSetup(settings, sc.id, { kind: kind.value }); settings.screenSetup = next; saveSettingsPatch({ screenSetup: next }); readRoom(); render(); });
    const identity = [kind, el('div', 'ss-dim', [S().sizeText(sc), S().ratioText(sc)].filter(Boolean).join(' · '))];

    // The output editor, built once, then its parts sorted by what they are.
    const host = el('div', 'ss-embed');
    const o = typeof allConfiguredOutputs === 'function' ? allConfiguredOutputs().find(x => x.id === sc.id) : null;
    const whereParts = [], showParts = [];
    if (o) {
      selectedOutputId = o.id;
      try {
        if (o.type === 'display') renderDisplayDetail(host, o);
        else if (o.type === 'decklink') renderDeckLinkDetail(host, o);
        else renderNativeOutputDetail(host, o);
      } catch (err) { kairoLogFailure('screens-editor-failed')(err); host.textContent = 'This screen cannot be edited here. Use Settings → Outputs.'; }
      host.querySelectorAll('p.setting-hint').forEach(p => { if (/set under Output Control/.test(p.textContent)) p.remove(); });   // the switches are in the group below
      [...host.children].forEach(c => {
        if (c.classList.contains('outputs-detail-inline-row')) showParts.push(c);
        else if (c.classList.contains('setting-group') && /^(Name|Label)/.test(c.textContent.trim())) identity.push(c);
        else whereParts.push(c);
      });
    }
    // Anything changed in the editor: the room is read again and the tab redrawn (not while a name is being typed).
    const again = () => setTimeout(() => { if (overlay) { readRoom(); render(); } }, 120);
    box.addEventListener('change', (e) => { if (e.target.closest('.ss-embed-part')) again(); });
    box.addEventListener('click', (e) => { if (e.target.closest('.ss-embed-part button')) again(); });
    [...identity.slice(2), ...whereParts, ...showParts].forEach(c => c.classList.add('ss-embed-part'));

    const layers = el('div', 'ss-checks');
    S().LAYERS.forEach(l => {
      const row = el('label', 'ss-check');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!sc.shows.layers[l.id];
      cb.addEventListener('change', () => { if (typeof setOutputLayer === 'function') setOutputLayer(sc.id, l.id, cb.checked); readRoom(); render(); });
      row.append(cb, el('span', '', l.name));
      layers.appendChild(row);
    });

    const pat = el('select', 'setting-input'); pat.setAttribute('aria-label', 'Test pattern on this screen');
    pat.appendChild(new Option('Off', ''));
    window.KairoTestPatterns.PATTERNS.forEach(p => pat.appendChild(new Option(p.name, p.id)));
    pat.value = (patternState[sc.id] && patternState[sc.id].kind) || '';
    pat.addEventListener('change', () => setPattern(sc.id, pat.value || null));

    box.append(
      group('Screen', null, ...identity),
      group('Where it goes', null, el('div', 'ss-dim', S().goesText(sc)), ...whereParts,
        ...S().check(screens).filter(p => p.includes(`“${sc.name}”`)).map(p => el('p', 'setting-hint ss-warn', p))),
      group('What it shows', null, layers, ...showParts),
      group('Test pattern', null, pat, el('p', 'setting-hint', 'Shown over everything on this screen until you set it back to Off or close Screens.')),
    );
    return box;
  }
  const inspector = () => (focus === 'screen' && screen() ? screenInspector() : momentInspector());

  // Order of service: tick a segment and this cue comes up when that segment starts (the server does it, so Next and
  // Auto-Start do too). A segment starts one cue.
  function startsWith(c) {
    const box = el('div', 'ss-edit');
    const segs = (typeof segmentList !== 'undefined' ? segmentList : []).filter(x => x.included !== false).sort((a, b) => (a.order || 0) - (b.order || 0));
    if (!segs.length) return box;
    box.appendChild(el('div', 'ls-title ls-sub', 'Comes up when'));
    segs.forEach(seg => {
      const l = el('label', 'ss-check');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = seg.column === c.id;
      cb.addEventListener('change', async () => {
        const was = seg.column;
        seg.column = cb.checked ? c.id : null;
        try {
          const r = await fetch(`${SERVER}/api/segments/${encodeURIComponent(seg.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ column: seg.column }) });
          if (!r.ok) throw new Error(String(r.status));
        } catch (err) { seg.column = was; kairoLogFailure('segment-column-save-failed')(err); window.kairoProblem?.('The segment’s cue wasn’t saved.', 'show-segment'); }
        render();
      });
      const other = seg.column && seg.column !== c.id ? (grid.columns.find(x => x.id === seg.column) || {}).name : '';
      l.append(cb, el('span', '', seg.name));
      if (other) l.appendChild(el('span', 'ss-dim', other));
      box.appendChild(l);
    });
    return box;
  }

  function render() {
    if (!overlay) return;
    if (overlay.contains(document.activeElement) && /INPUT/.test(document.activeElement.tagName) && document.activeElement.type === 'text') return;
    if (!colId || !col()) colId = grid.columns[0] ? grid.columns[0].id : null;
    readRoom();
    const panel = overlay.querySelector('.ls-panel');
    const body = el('div', 'ls-body');
    const center = el('div', 'ls-center');
    const inner = el('div', 'ls-center-in ss-fixed');
    const cueArea = el('div', 'ss-cues'); cueArea.append(gridView());
    const c0 = col();
    const cueHead = el('div', 'ss-cuehead');
    cueHead.append(el('div', 'ls-title', c0 ? `What “${c0.name}” does` : 'Cues'), el('p', 'setting-hint', 'Each row is something the cue changes: a layer (Background, Motion, Words, Overlay) or one screen. Click a box to set it. Empty leaves that row as it was.'));
    inner.append(screenDock(), monitors(), screenFacts(), cueHead, cueArea);
    center.append(inner);
    body.append(leftColumn(), center, inspector());
    panel.replaceChildren(body);
  }

  async function open() {
    if (overlay) return;
    grid = G.gridFor(settings);
    colId = grid.columns[0] ? grid.columns[0].id : null; cellRow = null; note = ''; focus = 'screen';
    try { if (typeof refreshDisplayStatus === 'function') await refreshDisplayStatus(); } catch { /* the room is read from what is known */ }
    try { overlayList = window.KairoOverlays && window.KairoOverlays.load ? await window.KairoOverlays.load() : []; } catch { overlayList = []; }
    try { mediaItems = typeof fetchAllMediaItemsForPicker === 'function' ? (await fetchAllMediaItemsForPicker()).filter(m => m && m.url && (m.kind === 'video' || m.kind === 'image')) : []; } catch { mediaItems = []; }
    overlay = el('div', 'ls-overlay');
    overlay.appendChild(el('div', 'ls-panel'));
    overlay.setAttribute('role', 'region');
    overlay.setAttribute('aria-label', 'Screens');
    document.body.appendChild(overlay);
    document.querySelector('.main-layout')?.classList.add('hidden-el');
    document.getElementById('show-btn')?.classList.add('active');
    render();
  }
  function close() {
    if (!overlay) return;
    overlay.remove(); overlay = null;
    clearPatterns();
    disposeStage();
    document.getElementById('show-btn')?.classList.remove('active');
    if (!document.getElementById('lights-btn')?.classList.contains('active')) document.querySelector('.main-layout')?.classList.remove('hidden-el');
  }
  document.getElementById('show-btn')?.addEventListener('click', () => (overlay ? close() : open()));
  document.querySelectorAll('.tb-studio-btn').forEach(b => {
    if (b.id !== 'show-btn' && b.closest('.tb-group')) b.addEventListener('click', close, true);
  });

  const style = document.createElement('style');
  // The shell (overlay, columns, titles) is the Lights workspace's (lights_studio.js); only the grid is styled here.
  style.textContent = `
    .ss-sdock { flex: none; box-sizing: border-box; width: 100%; max-width: 760px; display: flex; flex-wrap: wrap; gap: 6px; padding: 6px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--bg); }
    .ss-tile { display: inline-flex; align-items: center; gap: 8px; padding: 4px 10px; border: 1px solid var(--border); border-radius: var(--radius); background: none; color: var(--text-3); font: inherit; font-size: 12px; cursor: pointer; }
    .ss-tile:hover { background: var(--bg-hover); }
    .ss-tile.on { border-color: var(--border-md); background: var(--bg-hover); color: var(--text); }
    .ss-tile-name { max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ss-grid-wrap { width: 100%; max-width: 1100px; }
    .ss-dim { font-size: 11px; color: var(--text-3); }
    .ss-link { align-self: flex-start; padding: 4px 0; border: 0; background: none; color: var(--text-2); font: inherit; font-size: 12px; text-decoration: underline; cursor: pointer; }
    .ss-link:hover { color: var(--text); }
    .ss-switch, .ss-check { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text); cursor: pointer; }
    .ss-table { display: grid; gap: 6px; align-items: stretch; }
    .ss-rowname { display: flex; align-items: center; font-size: 12px; color: var(--text-3); }
    .ss-colhead { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius); background: none; color: var(--text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
    .ss-colhead:hover { background: var(--bg-hover); }
    .ss-colhead.sel { background: var(--bg-hover); border-color: var(--border-md); }
    .ss-colhead.live .ss-num { color: var(--text); }
    .ss-num { font-size: 11px; color: var(--text-3); min-width: 8px; }
    .ss-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ss-cell { min-height: 44px; padding: 6px 10px; border: 1px dashed var(--border-md); border-radius: var(--radius); background: none; color: var(--text-3); font: inherit; font-size: 12px; text-align: left; cursor: pointer; }
    .ss-cell:hover { background: var(--bg-hover); }
    .ss-cell.full { border-style: solid; background: var(--bg-hover); color: var(--text); }
    .ss-cell.sel { border-color: var(--text-2); }
    .ss-mons { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; gap: 10px; width: 100%; }
    .ss-mon { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
    .ss-fit { flex: 1 1 0; min-height: 0; container-type: size; display: flex; align-items: center; justify-content: center; }
    .ss-fit > .ss-screenbox { width: min(100cqw, calc(100cqh * var(--ar-n, 1.7778))); }
    .ls-center-in.ss-fixed { overflow: hidden; padding: 16px 24px; gap: 10px; }
    .ls-center-in.ss-fixed > :first-child, .ls-center-in.ss-fixed > :last-child { margin-top: 0; margin-bottom: 0; }
    .ss-cues { flex: 0 1 auto; min-height: 0; max-height: 28%; overflow: auto; width: 100%; max-width: 760px; }
    .ss-stage { position: relative; flex: 1 1 0; min-height: 0; width: 100%; }
    .ss-stage-box { position: absolute; display: flex; box-sizing: border-box; border: 1px solid var(--border-md); border-radius: var(--radius); background: #000; overflow: hidden; cursor: pointer; }
    .ss-stage-box.sel { border-color: var(--text-2); box-shadow: 0 0 0 1px var(--text-2); }
    .ss-stage-box.off { opacity: .6; }
    .ss-stage-box iframe { pointer-events: none; }
    .ss-stage-box .monitor-frame-fit { flex: 1; }
    .ss-mons > .ss-mon { flex: 1 1 0; }
    .ss-mons > .ss-mon .ss-fit { flex: 1 1 0; }
    .ss-stagebar { flex: none; display: flex; align-items: center; gap: 12px; }
    .ss-stagebar-cue { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
    .ss-seg { display: inline-flex; padding: 2px; border: 1px solid var(--border); border-radius: var(--radius); background: var(--bg); }
    .ss-seg-btn { padding: 4px 12px; border: 0; border-radius: var(--radius); background: none; color: var(--text-3); font: inherit; font-size: 12px; cursor: pointer; }
    .ss-seg-btn.on { background: var(--bg-hover); color: var(--text); }
    .ss-cuehead { flex: none; width: 100%; max-width: 760px; display: flex; flex-direction: column; gap: 2px; }
    .ss-cuehead .setting-hint { margin: 0; }
    .ss-facts { flex: none; width: 100%; }
    .ss-screenbox { position: relative; aspect-ratio: var(--ar, 16 / 9); overflow: hidden; border: 1px solid var(--border-md); border-radius: var(--radius); background: #000; isolation: isolate; }
    .ss-layer { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .ss-chips { position: absolute; left: 8px; right: 8px; bottom: 8px; display: flex; flex-wrap: wrap; gap: 6px; }
    .ss-chip { padding: 2px 8px; border-radius: var(--radius); background: rgba(0,0,0,.6); color: #fff; font-size: 11px; }
    .ss-chip-top { position: absolute; top: 8px; left: 8px; }
    .ss-add { display: flex; flex-direction: column; gap: 2px; padding: 4px 0 8px; }
    .ss-embed { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
    .ss-embed .outputs-detail-header { margin: 0; }
    .ss-embed select, .ss-embed input[type="text"], .ss-embed input[type="number"] { max-width: 100%; }
    .ss-group { padding: 8px 10px 2px; font-size: 11px; color: var(--text-3); }
    .ss-stack { display: flex; flex-direction: column; gap: 10px; width: 100%; max-width: 760px; }
    .ss-warn { color: var(--text-2); }
    .ss-panel { gap: 12px; }
    .ls-props.ss-panel { display: flex; flex-direction: column; padding: 14px; }
    .ss-pgroup { display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid var(--border); border-radius: var(--radius); flex: none; }
    .ss-pgroup-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 28px; }
    .ss-pgroup .ls-looks { gap: 4px; }
    .ss-pgroup .ss-group { padding: 8px 2px 2px; }
    .ss-pgroup .ss-embed-part { margin: 0; }
    .ss-checks { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 12px; }
    .ss-edit { display: flex; flex-direction: column; gap: 8px; }
  `;
  document.head.appendChild(style);

  window.KairoShow = { open, close, fireById, fireAt, fireByName, cueActions, layoutSent, isOpen: () => !!overlay };
})();
