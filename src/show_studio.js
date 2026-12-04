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
  // Each new video carries the time it started, so the screens of a canvas hold it in step.
  function sendClips(changes) {
    const at = Date.now();
    Object.keys(changes).forEach(k => { const v = changes[k]; clipState[k] = v && v.kind === 'file' ? Object.assign({}, v, { at }) : v; });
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
  // A cue's canvas steps: each canvas plays what the cue says from now on (kept, so it survives a restart).
  function applyCanvasPlays(map) {
    const list = canvases().map(cv => {
      const p = map[cv.id];
      if (!p) return cv;
      return S().cleanCanvas(Object.assign({}, cv, p.plays === 'media' ? { media: Object.assign({}, p.media, { at: Date.now() }), followsMain: true } : { media: null, followsMain: p.plays === 'main' }));
    });
    settings.screenCanvases = list;
    saveSettingsPatch({ screenCanvases: list });
    if (typeof applyOutputCanvases === 'function') applyOutputCanvases();
  }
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
    if (Object.keys(plan.canvases).length) applyCanvasPlays(plan.canvases);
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

  // ── Canvases: one picture across several screens (screens_logic.js, ported from the reference app) ──
  let canvasId = null;   // the canvas picked in the room list
  const canvases = () => S().cleanCanvases(settings.screenCanvases);
  const canvas = () => canvases().find(c => c.id === canvasId) || null;
  const pickCanvas = (id) => { canvasId = id; focus = 'canvas'; render(); };
  const newCanvasId = () => 'canvas-' + Math.random().toString(36).slice(2, 8);
  function saveCanvases(list, setup) {
    const patch = { screenCanvases: list };
    settings.screenCanvases = list;
    if (setup) { settings.screenSetup = setup; patch.screenSetup = setup; }
    saveSettingsPatch(patch);
    if (typeof applyOutputCanvases === 'function') applyOutputCanvases();
    if (setup && typeof applyOutputShapes === 'function') applyOutputShapes();
    readRoom(); render();
  }
  const editCanvas = (id, change) => saveCanvases(canvases().map(c => (c.id === id ? S().cleanCanvas(Object.assign({}, c, change)) : c)));
  function addCanvas() {
    const c = S().cleanCanvas({ id: newCanvasId(), name: `Canvas ${canvases().length + 1}` });
    canvasId = c.id; focus = 'canvas';
    saveCanvases(canvases().concat(c));
  }
  // One click: the screens on no canvas become one picture, each showing its equal part, left to right.
  function joinScreens() {
    const w = S().wallFrom(screens);
    if (!w) return;
    const c = S().cleanCanvas({ id: newCanvasId(), name: 'Wall', width: w.width, height: w.height });
    let setup = S().cleanSetup(settings.screenSetup);
    w.ids.forEach(id => { setup[id] = Object.assign({ kind: null, shape: S().cleanShape(null), plan: null }, setup[id], { canvas: { id: c.id, part: w.parts[id] } }); });
    canvasId = c.id; focus = 'canvas';
    saveCanvases(canvases().concat(c), setup);
  }
  // Putting a screen on a canvas or taking it off packs that canvas again: its screens side by side at their own
  // sizes (a new one on the right), and the canvas sized to fit them.
  // A canvas of overlapping projectors keeps its overlap.
  function setScreenCanvas(scId, cid) {
    const was = (screens.find(x => x.id === scId) || {}).canvas;
    let setup = S().withSetup(settings, scId, { canvas: cid ? { id: cid, part: S().cleanPart({ x: 1 }) } : null });
    if (was && was.id !== cid) { setup[scId].shape.blend.left = 0; setup[scId].shape.blend.right = 0; }
    let list = canvases();
    [was && was.id, cid].filter(Boolean).forEach(id => {
      const cv = list.find(c => c.id === id);
      const r = S().blendRow(setup, screens, id, cv ? cv.overlap : 0);
      if (!r.width) return;
      setup = r.setup;
      list = list.map(c => (c.id === id ? S().cleanCanvas(Object.assign({}, c, { width: r.width, height: r.height })) : c));
    });
    saveCanvases(list, setup);
  }
  // Overlapping projectors: each shared edge fades so the light adds up even (0 packs them side by side again).
  function setOverlap(c, overlap) {
    const r = S().blendRow(settings.screenSetup, screens, c.id, overlap);
    const list = canvases().map(x => (x.id === c.id ? S().cleanCanvas(Object.assign({}, x, { overlap }, r.width ? { width: r.width, height: r.height } : {})) : x));
    saveCanvases(list, r.setup);
  }
  function deleteCanvas(id) {
    const setup = S().cleanSetup(settings.screenSetup);
    Object.keys(setup).forEach(k => { if (setup[k].canvas && setup[k].canvas.id === id) setup[k].canvas = null; });
    canvasId = null; focus = 'screen';
    saveCanvases(canvases().filter(c => c.id !== id), setup);
  }
  const onCanvas = (id) => screens.filter(sc => sc.canvas && sc.canvas.id === id);

  // ── The left column, as in the Lights workspace: the screens, then the canvases ──
  function listHead(title, action, sub) {
    const h = el('div', 'ls-head' + (sub ? ' ls-sub' : ''));
    h.append(el('div', 'ls-title', title), action);
    return h;
  }
  function leftColumn() {
    const col$ = el('div', 'ls-col');
    col$.appendChild(listHead(`Screens (${screens.length})`, button('Add a screen', 'modal-btn secondary', () => { addOpen = !addOpen; render(); }, 'Add a display, a monitor or a sender')));
    if (addOpen) col$.appendChild(addChooser());
    const list = el('div', 'ls-looks');
    S().KINDS.forEach(k => {
      const members = screens.filter(x => x.kind === k.id);
      if (!members.length) return;
      list.appendChild(el('div', 'ss-group', k.name));
      members.forEach(sc => {
        const row = button('', 'ls-look' + (sc.id === screenId && focus === 'screen' ? ' active' : ''), () => pickScreen(sc.id));
        row.append(el('span', 'ls-look-name', sc.name), el('span', 'ss-dot' + (onAir(sc) ? ' on' : ''), ''));
        row.title = onAir(sc) ? 'On air' : 'Not sent anywhere yet';
        list.appendChild(row);
      });
    });
    if (!screens.length) list.appendChild(el('p', 'setting-hint', 'No screens yet.'));
    col$.appendChild(list);

    const cs = canvases();
    col$.appendChild(listHead(`Canvases (${cs.length})`, button('New canvas', 'modal-btn secondary', addCanvas, 'One picture across several screens'), true));
    const cl = el('div', 'ls-looks');
    cs.forEach(c => {
      const row = button('', 'ls-look' + (c.id === canvasId && focus === 'canvas' ? ' active' : ''), () => pickCanvas(c.id));
      row.append(el('span', 'ls-look-name', c.name), el('span', 'ss-dim', `${onCanvas(c.id).length} screens`));
      cl.appendChild(row);
    });
    const wall = S().wallFrom(screens);
    if (wall) cl.appendChild(button(`Join ${wall.ids.length} screens into one picture`, 'ls-look ss-suggest', joinScreens, 'Make one canvas across them, each showing its part'));
    else if (!cs.length) cl.appendChild(el('p', 'setting-hint', 'One picture across several screens.'));
    col$.appendChild(cl);

    col$.appendChild(listHead('Layouts', el('span'), true));
    const sw = el('label', 'ss-switch');
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = mine();
    cb.addEventListener('change', () => useAsLayouts(cb.checked));
    sw.append(cb, el('span', '', 'Cues are my Layouts'));
    sw.title = 'The Director’s Layouts follow the cues. Alt+1 to 9 load cues 1 to 9.';
    col$.append(sw, button('More output settings', 'ss-link', openOutputs, 'Settings → Outputs'));
    return col$;
  }

  // ── The stage: every screen in the room, to scale, in room order ──
  // Each screen is a live copy of its output (the Monitor's buildMonitorFrame, app_preview.js); Preview lays the cue
  // picked over it, drawn the way that screen will show it (a screen on a canvas shows its part). Screens on one canvas
  // are drawn as one wall. The stage is built once per opening and updated in place: a frame taken out of the page
  // reloads, so screens are never rebuilt or moved on a render.
  let stageMode = 'program';
  let stage = null;                // { host, nodes: key → node, items, ro }
  const BLEND = { add: 'plus-lighter', multiply: 'multiply', screen: 'screen' };
  function disposeStage() {
    if (!stage) return;
    stage.ro.disconnect();
    stage.nodes.forEach(n => { try { disposeMonitorFrames(n); } catch { /* already gone */ } });
    stage = null;
  }
  const outputOf = (sc) => (typeof allConfiguredOutputs === 'function' ? allConfiguredOutputs().find(x => x.id === sc.id) : null);
  function sizeOf(sc) {
    const o = outputOf(sc);
    const r = o && typeof monitorResolution === 'function' ? monitorResolution(o) : null;
    return { w: (r && r.w) || sc.size.width || 1920, h: (r && r.h) || sc.size.height || 1080 };
  }
  // The cue's pictures for one screen as its output will show them: its part of its canvas (the canvas's own media in
  // place of the background). Its shape is put on by updateBox.
  function previewPicture(c, sc, part) {
    const box = el('div', 'ss-pic');
    const own = part ? (S().mediaCanvas(canvases(), sc) || {}).media : null;
    G.CLIP_ROWS.forEach(row => {
      const clip = row === 'background' && own ? { kind: own.kind, path: own.src, loop: own.loop } : c.cells[row];
      if (!clip || (clip.kind !== 'file' && clip.kind !== 'picture')) return;
      const m = el(clip.kind === 'file' ? 'video' : 'img', 'ss-layer');
      if (clip.kind === 'file') { m.muted = true; m.loop = clip.loop !== false; m.autoplay = true; m.playsInline = true; m.playbackRate = clip.speed || 1; }
      m.src = typeof authedMediaUrl === 'function' ? authedMediaUrl(clip.path) : clip.path;
      m.style.opacity = String((clip.opacity == null ? 100 : clip.opacity) / 100);
      m.style.mixBlendMode = BLEND[clip.blend] || 'normal';
      if (part) { const f = S().partFrame(100, 100, part); Object.assign(m.style, { left: `${f.left}%`, top: `${f.top}%`, width: `${f.width}%`, height: `${f.height}%` }); }
      m.addEventListener('error', () => m.remove());
      box.appendChild(m);
    });
    return box;
  }
  function screenBox(sc) {
    const b = el('div', 'ss-scr');
    b.setAttribute('role', 'button'); b.tabIndex = 0;
    b.addEventListener('click', (e) => { e.stopPropagation(); pickScreen(sc.id); });
    b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); pickScreen(sc.id); } });
    b.appendChild(el('span', 'ss-tag', ''));
    return b;
  }
  function updateBox(b, sc, part, c) {
    b.classList.toggle('sel', sc.id === screenId && focus === 'screen');
    b.classList.toggle('off', !onAir(sc));
    b.title = sc.name;
    b.querySelector('.ss-tag').textContent = sc.name;
    // The live copy: made once, again only when the output's size changes.
    const o = outputOf(sc);
    const z = sizeOf(sc), key = o ? `${o.id}|${z.w}x${z.h}` : '';
    if (b.dataset.frame !== key) {
      b.querySelectorAll(':scope > .monitor-frame-fit').forEach(n => { try { disposeMonitorFrames(n); } catch { /* gone */ } n.remove(); });
      if (o && typeof buildMonitorFrame === 'function') b.prepend(buildMonitorFrame(o));
      b.dataset.frame = key;
      b.dataset.shape = '';
    }
    const own = part ? (S().mediaCanvas(canvases(), sc) || {}).media : null;
    const sig = stageMode === 'preview' && c ? JSON.stringify([c.id, c.cells, part, own, sc.shape]) : '';
    if (b.dataset.pic !== sig) {
      b.querySelector(':scope > .ss-pic')?.remove();
      if (sig) { const pic = previewPicture(c, sc, part); b.insertBefore(pic, b.querySelector('.ss-tag')); pic.querySelectorAll('video').forEach(v => { const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); }); }
      b.dataset.pic = sig;
      b.dataset.shape = '';
    }
    // The screen's shape on what it shows (not its name), so the overlap of blended projectors and an odd-shaped wall
    // look on the stage as in the room. The live copies here do not mask themselves (display.html, monitor copies).
    const shapeKey = JSON.stringify(sc.shape) + `|${z.w}x${z.h}`;
    if (b.dataset.shape !== shapeKey) {
      const m = S().maskLayers(sc.shape, z.w, z.h, typeof authedMediaUrl === 'function' ? authedMediaUrl : null);
      b.querySelectorAll(':scope > .monitor-frame-fit, :scope > .ss-pic').forEach(n => S().applyMask(n.style, m));
      b.classList.toggle('shaped', !!m);
      b.dataset.shape = shapeKey;
    }
  }
  function stageView() {
    if (!stage) {
      const host = el('div', 'ls-stage ss-stage');
      stage = { host, nodes: new Map(), items: [], ro: null };
      const place = () => {
        const r = host.getBoundingClientRect();
        const pad = 28;   // room for the names round the screens
        S().stageLayout(stage.items, r.width - pad * 2, r.height - pad * 2, 24).forEach(p => {
          const n = stage.nodes.get(p.id);
          if (n) Object.assign(n.style, { left: `${Math.round(p.x + pad)}px`, top: `${Math.round(p.y + pad)}px`, width: `${Math.round(p.w)}px`, height: `${Math.round(p.h)}px` });
        });
      };
      stage.place = place;
      stage.ro = new ResizeObserver(place);
      stage.ro.observe(host);
    }
    const { host, nodes } = stage;
    host.querySelector(':scope > .ls-hint')?.remove();
    if (!screens.length) host.appendChild(el('p', 'ls-hint', 'Add a screen to see it here.'));
    const cs = canvases();
    const c = col();
    // Items in room order: a spanning canvas is one item (its screens inside it at their parts), any other screen its own.
    const items = [], done = new Set(), used = new Set();
    S().roomOrder(screens).forEach(sc => {
      const cv = S().mediaCanvas(cs, sc);
      if (cv) { if (!done.has(cv.id)) { done.add(cv.id); items.push({ id: 'c:' + cv.id, w: cv.width, h: cv.height, canvas: cv, members: screens.filter(x => x.canvas && x.canvas.id === cv.id) }); } }
      else { const z = sizeOf(sc); items.push({ id: 's:' + sc.id, w: z.w, h: z.h, screen: sc }); }
    });
    const get = (key, make, parent) => {
      let n = nodes.get(key);
      if (!n) { n = make(); nodes.set(key, n); parent.appendChild(n); }
      used.add(key);
      return n;
    };
    items.forEach(it => {
      if (it.screen) { updateBox(get(it.id, () => screenBox(it.screen), host), it.screen, null, c); return; }
      const cv = it.canvas;
      const wall = get(it.id, () => {
        const w = el('div', 'ss-wall');
        w.addEventListener('click', (e) => { if (!e.target.closest('.ss-walltag')) pickCanvas(cv.id); });
        w.appendChild(button('', 'ss-walltag', () => pickCanvas(cv.id), 'Canvas settings'));
        return w;
      }, host);
      wall.classList.toggle('sel', cv.id === canvasId && focus === 'canvas');
      wall.title = cv.name;
      wall.querySelector('.ss-walltag').textContent = cv.name;
      it.members.forEach(sc => {
        const p = sc.canvas.part;
        const b = get(`${it.id}>${sc.id}`, () => screenBox(sc), wall);
        Object.assign(b.style, { left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.w * 100}%`, height: `${p.h * 100}%` });
        updateBox(b, sc, p, c);
      });
    });
    // Gone from the room (or moved onto or off a canvas): only these are taken out.
    [...nodes.keys()].filter(k => !used.has(k)).forEach(k => { const n = nodes.get(k); try { disposeMonitorFrames(n); } catch { /* gone */ } n.remove(); nodes.delete(k); });
    stage.items = items;
    if (host.isConnected) stage.place();
    return host;
  }
  // Above the stage, as the Lights views: what the stage shows, and the one button that puts the cue up.
  function stageBar() {
    const bar = el('div', 'ss-bar');
    const seg = el('div', 'ls-seg');
    seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'What the stage shows');
    [['program', 'On air'], ['preview', 'Preview']].forEach(([id, name]) => {
      const b = button(name, 'ls-seg-btn' + (stageMode === id ? ' on' : ''), () => { stageMode = id; render(); }, id === 'program' ? 'What the screens show now' : 'The cue picked, before it goes up');
      b.setAttribute('aria-pressed', String(stageMode === id));
      seg.appendChild(b);
    });
    const c = col();
    const live = !!c && c.id === firedId;
    const go = button(live ? 'On air' : 'Send to screens', 'modal-btn ' + (live ? 'secondary' : 'primary'), () => fire(c), c ? `Put “${c.name}” on the screens` : 'Pick a cue first');
    go.disabled = !c || live;
    bar.append(seg, go);
    return bar;
  }
  // The cues, as the Lights cue buttons: click picks one (Preview and its settings), double-click sends it.
  function cueButtons() {
    const wrap = el('div', 'ss-cues');
    wrap.appendChild(listHead('Cues', button('New cue', 'modal-btn secondary', () => { const next = G.newColumn(grid, ''); colId = next.columns[next.columns.length - 1].id; cellRow = null; confirmDelete = false; focus = 'moment'; stageMode = 'preview'; setGrid(next); }, 'Make a new cue')));
    const tiles = el('div', 'ss-cue-grid');
    grid.columns.forEach((c, i) => {
      const t = el('button', 'ls-cue-btn' + (c.id === firedId ? ' on' : '') + (c.id === colId && focus === 'moment' ? ' editing' : ''));
      t.type = 'button';
      t.title = (i < 9 ? `Alt+${i + 1}. ` : '') + 'Double-click to send';
      t.append(el('span', 'ls-cue-name', c.name), el('span', 'ls-cue-mode', c.id === firedId ? 'On air' : i < 9 ? `Alt+${i + 1}` : ''));
      t.addEventListener('click', () => { stageMode = 'preview'; pickMoment(c.id); });
      t.addEventListener('dblclick', () => fire(c));
      tiles.appendChild(t);
    });
    if (!grid.columns.length) tiles.appendChild(el('p', 'setting-hint', 'A cue is what the screens and lights do together.'));
    wrap.appendChild(tiles);
    if (note) wrap.appendChild(el('p', 'setting-hint ss-warn', note));
    return wrap;
  }

  const layerName = (k) => { const l = S() && S().LAYERS.find(x => x.id === k); return l ? l.name : k; };
  function screenCellText(set) {
    if (!set) return '';
    const on = Object.keys(set).filter(k => set[k]).map(layerName), off = Object.keys(set).filter(k => !set[k]).map(layerName);
    return [on.length ? `On: ${on.join(', ')}` : '', off.length ? `Off: ${off.join(', ')}` : ''].filter(Boolean).join('. ');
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

  const canvasPlaysText = (p) => (!p ? '' : p.plays === 'media' ? p.media.name : p.plays === 'main' ? 'The cue’s background' : 'Nothing');
  // One canvas in one cue: left as it is, or what it plays from then on.
  function canvasCellEditor(c, id) {
    const box = el('div', 'ss-edit');
    const cv = canvases().find(x => x.id === id);
    box.appendChild(el('div', 'ls-title ls-sub', cv ? cv.name : 'Canvas'));
    if (!cv) { box.appendChild(el('p', 'setting-hint', 'This canvas is no longer in the room.')); return box; }
    const cur = c.canvases && c.canvases[id];
    const change = (p) => {
      const next = Object.assign({}, c.canvases); if (p) next[id] = p; else delete next[id];
      grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === c.id ? Object.assign({}, x, { canvases: next }) : x)) }));
      persist(); render();
    };
    box.appendChild(playsSelect(!cur ? 'leave' : cur.plays === 'media' ? 'm:' + cur.media.src : cur.plays,
      (v) => change(!v ? null : v.media ? { plays: 'media', media: v.media } : { plays: v.followsMain ? 'main' : 'none' }), `What ${cv.name} plays`, true));
    return box;
  }
  function cellEditor(c, row) {
    if (row.startsWith('screen:')) return screenCellEditor(c, row.slice(7));
    if (row.startsWith('canvas:')) return canvasCellEditor(c, row.slice(7));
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
    wrap.appendChild(el('div', 'ls-title ls-sub', 'Starts from a note'));
    const row = el('div', 'ls-row');
    const on = learning === c.id;
    row.append(
      el('span', 'ss-dim', on ? 'Play the note now…' : c.midiTrigger ? G.triggerText(c.midiTrigger) : 'None'),
      button(on ? 'Cancel' : 'Learn', 'modal-btn secondary', () => (on ? stopLearning('') : learnNote(c)), 'Play a note on your MIDI device to set it. Kairo listens while a cue has a note.'),
    );
    if (c.midiTrigger && !on) row.appendChild(button('Clear', 'ss-link', () => edit({ midiTrigger: null })));
    wrap.appendChild(row);
    const clash = G.triggerClash(grid, c);
    if (clash) wrap.appendChild(el('p', 'setting-hint ss-warn', `“${clash.name}” listens for this note too. The first cue in the list answers.`));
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
    const edit = (change) => { grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === c.id ? Object.assign({}, x, change) : x)) })); persist(); render(); };
    // What the cue changes first: each layer and each screen, one row each; the row picked opens under it.
    box.appendChild(el('div', 'ls-title ls-sub', 'What it changes'));
    const list = el('div', 'ls-looks');
    const row = (id, name, value) => {
      const r = button('', 'ls-look' + (cellRow === id ? ' active' : ''), () => { cellRow = cellRow === id ? null : id; render(); });
      r.append(el('span', 'ls-look-name', name), el('span', 'ss-dim', value || 'No change'));
      list.appendChild(r);
      if (cellRow === id) list.appendChild(cellEditor(c, id));
    };
    rows().forEach(r => row(r.id, r.name, c.cells[r.id] ? cellText(c.cells[r.id]) : ''));
    screens.forEach(sc => { const set = c.screens && c.screens[sc.id] ? c.screens[sc.id].layers : null; row('screen:' + sc.id, sc.name, set ? screenCellText(set) : ''); });
    canvases().forEach(cv => row('canvas:' + cv.id, cv.name, canvasPlaysText(c.canvases && c.canvases[cv.id])));
    box.appendChild(list);
    box.appendChild(startsWith(c));
    const L = lights();
    if (L && (L.fixtures || []).length) {
      box.appendChild(el('div', 'ls-title ls-sub', 'Lights'));
      const sel = el('select', 'setting-input'); sel.setAttribute('aria-label', 'Lights look');
      sel.appendChild(new Option('No change', ''));
      (L.scenes || []).forEach(s => sel.appendChild(new Option(s.name, s.id)));
      sel.value = (L.scenes || []).some(s => s.id === c.light) ? c.light : '';
      sel.addEventListener('change', () => edit({ light: sel.value || null }));
      box.appendChild(sel);
    }
    box.appendChild(el('div', 'ls-title ls-sub', 'Sound'));
    const lane = window.KairoAudioLane;
    const tracks = lane ? lane.tracks : [];
    const act = el('select', 'setting-input'); act.setAttribute('aria-label', 'Sound');
    [['', 'No change'], ['play', 'Play a track'], ['stop', 'Fade the music out']].forEach(([v, l]) => act.appendChild(new Option(l, v)));
    act.options[1].disabled = !tracks.length;
    if (!tracks.length) act.title = 'Add music in the audio lane (Media tab) first';
    act.value = c.sound ? c.sound.do : '';
    act.addEventListener('change', () => {
      if (act.value === 'stop') edit({ sound: { do: 'stop' } });
      else if (act.value === 'play') edit({ sound: tracks[0] ? { do: 'play', track: tracks[0].name } : null });
      else edit({ sound: null });
    });
    box.appendChild(act);
    if (c.sound && c.sound.do === 'play' && lane) {
      const t = el('select', 'setting-input'); t.setAttribute('aria-label', 'Track');
      tracks.forEach(x => t.appendChild(new Option(x.label || x.name, x.name)));
      if (!tracks.some(x => x.name === c.sound.track)) t.appendChild(new Option('Missing track', c.sound.track));
      t.value = c.sound.track;
      t.addEventListener('change', () => edit({ sound: { do: 'play', track: t.value } }));
      box.appendChild(t);
    }
    box.appendChild(el('div', 'ls-title ls-sub', 'MIDI'));
    const midiList = Array.isArray(settings.midiCues) ? settings.midiCues : [];
    const m = el('select', 'setting-input'); m.setAttribute('aria-label', 'MIDI cue');
    m.appendChild(new Option(midiList.length ? 'None' : 'Not set up', ''));
    midiList.forEach(x => m.appendChild(new Option(x.name, x.id)));
    if (c.midiCue && !midiList.some(x => x.id === c.midiCue)) m.appendChild(new Option('Missing MIDI cue', c.midiCue));
    m.disabled = !midiList.length && !c.midiCue;
    m.title = settings.midiOutput && midiList.length ? 'Sent when this cue goes up' : 'Set up MIDI out under Settings → Integrations';
    m.value = c.midiCue || '';
    m.addEventListener('change', () => edit({ midiCue: m.value || null }));
    box.appendChild(m);
    box.appendChild(triggerRow(c, edit));
    return box;
  }

  // The picked screen, in the Lights inspector's order: what it is, its canvas, what it shows, where it goes, test pattern.
  // The output editor is the one Settings → Outputs uses; its parts are sorted under these headings.
  function screenInspector() {
    const box = el('div', 'ls-props');
    const sc = screen();
    if (!sc) { box.appendChild(el('p', 'setting-hint', 'Pick a screen.')); return box; }
    const title = (t) => box.appendChild(el('div', 'ls-title ls-sub', t));

    const host = el('div', 'ss-embed');
    const o = outputOf(sc);
    const name = [], where = [], looks = [];
    if (o) {
      selectedOutputId = o.id;
      try {
        if (o.type === 'display') renderDisplayDetail(host, o);
        else if (o.type === 'decklink') renderDeckLinkDetail(host, o);
        else renderNativeOutputDetail(host, o);
      } catch (err) { kairoLogFailure('screens-editor-failed')(err); host.textContent = 'This screen cannot be edited here. Use Settings → Outputs.'; }
      host.querySelectorAll('p.setting-hint').forEach(p => { if (/set under Output Control/.test(p.textContent)) p.remove(); });
      [...host.children].forEach(ch => {
        ch.classList.add('ss-part');
        if (ch.classList.contains('outputs-detail-inline-row')) looks.push(ch);
        else if (ch.classList.contains('setting-group') && /^(Name|Label)/.test(ch.textContent.trim())) name.push(ch);
        else if (!ch.classList.contains('outputs-detail-header')) where.push(ch);
      });
    }
    const again = () => setTimeout(() => { if (overlay) { readRoom(); render(); } }, 120);
    box.addEventListener('change', (e) => { if (e.target.closest('.ss-part')) again(); });
    box.addEventListener('click', (e) => { if (e.target.closest('.ss-part button')) again(); });

    box.append(...name);
    const kind = el('select', 'setting-input'); kind.setAttribute('aria-label', 'What kind of screen');
    S().KINDS.forEach(k => kind.appendChild(new Option(k.name, k.id)));
    kind.value = sc.kind;
    kind.addEventListener('change', () => { const next = S().withSetup(settings, sc.id, { kind: kind.value }); settings.screenSetup = next; saveSettingsPatch({ screenSetup: next }); readRoom(); render(); });
    const kindRow = el('div', 'ls-row'); kindRow.append(kind, el('span', 'ss-dim ss-nowrap', [S().sizeText(sc), S().ratioText(sc)].filter(Boolean).join(' · ')));
    box.appendChild(kindRow);

    title('Canvas');
    const cv = el('select', 'setting-input'); cv.setAttribute('aria-label', 'Canvas');
    cv.appendChild(new Option('None: its own picture', ''));
    canvases().forEach(c => cv.appendChild(new Option(c.name, c.id)));
    cv.value = sc.canvas ? sc.canvas.id : '';
    cv.addEventListener('change', () => setScreenCanvas(sc.id, cv.value || null));
    box.appendChild(cv);
    box.appendChild(shapeEditor(sc));

    title('Shows');
    const layers = el('div', 'ss-checks');
    S().LAYERS.forEach(l => {
      const r = el('label', 'ss-check');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!sc.shows.layers[l.id];
      cb.addEventListener('change', () => { if (typeof setOutputLayer === 'function') setOutputLayer(sc.id, l.id, cb.checked); readRoom(); render(); });
      r.append(cb, el('span', '', l.name));
      layers.appendChild(r);
    });
    box.append(layers, ...looks);

    title('Goes to');
    box.append(...where);
    S().check(screens).filter(p => p.includes(`“${sc.name}”`)).forEach(p => box.appendChild(el('p', 'setting-hint ss-warn', p)));

    title('Test pattern');
    const pat = el('select', 'setting-input'); pat.setAttribute('aria-label', 'Test pattern on this screen');
    pat.appendChild(new Option('Off', ''));
    window.KairoTestPatterns.PATTERNS.forEach(p => pat.appendChild(new Option(p.name, p.id)));
    pat.value = (patternState[sc.id] && patternState[sc.id].kind) || '';
    pat.title = 'Over everything on this screen, until Off or Screens closes';
    pat.addEventListener('change', () => setPattern(sc.id, pat.value || null));
    box.appendChild(pat);
    return box;
  }

  // A screen's shape: corners, a mask picture for an odd-shaped wall, and edge blends where projectors overlap.
  function shapeEditor(sc) {
    const box = el('div', 'ss-shape');
    const sh = sc.shape;
    const set = (change) => {
      const next = S().withSetup(settings, sc.id, { shape: S().cleanShape(Object.assign({}, sh, change)) });
      settings.screenSetup = next; saveSettingsPatch({ screenSetup: next });
      if (typeof applyOutputShapes === 'function') applyOutputShapes();
      readRoom(); render();
    };
    box.appendChild(el('div', 'ls-title ls-sub', 'Shape'));
    const corners = el('div', 'ls-row');
    const r = el('input'); r.type = 'range'; r.min = '0'; r.max = '50'; r.step = '1'; r.value = String(Math.round(sh.radius * 100)); r.setAttribute('aria-label', 'Rounded corners');
    const rv = el('span', 'ls-pct', `${r.value}%`);
    r.addEventListener('input', () => { rv.textContent = `${r.value}%`; });
    r.addEventListener('change', () => set({ radius: Number(r.value) / 100 }));
    corners.append(el('span', 'ls-label', 'Corners'), r, rv);
    box.appendChild(corners);

    box.appendChild(el('span', 'ls-label', 'Edge blend, %'));
    const blend = el('div', 'ss-blend');
    blend.title = 'How far each edge fades where projectors overlap';
    [['left', 'Left'], ['right', 'Right'], ['top', 'Top'], ['bottom', 'Bottom']].forEach(([k, t]) => {
      const cell = el('label', 'ss-blend-cell');
      const i = el('input', 'setting-input ss-num-in'); i.type = 'number'; i.min = '0'; i.max = '50'; i.step = '1';
      i.value = String(Math.round(sh.blend[k] * 100)); i.setAttribute('aria-label', `${t} edge blend, percent`);
      i.addEventListener('change', () => set({ blend: Object.assign({}, sh.blend, { [k]: Number(i.value) / 100 }) }));
      cell.append(i, el('span', 'ss-dim', t));
      blend.appendChild(cell);
    });
    box.appendChild(blend);
    if (Object.values(sh.blend).some(v => v > 0)) {
      const g = el('div', 'ls-row');
      const gi = el('input', 'setting-input ss-num-in'); gi.type = 'number'; gi.min = '0.5'; gi.max = '4'; gi.step = '0.1'; gi.value = String(sh.gamma);
      gi.setAttribute('aria-label', 'Projector gamma'); gi.title = 'Raise it if the overlap looks dark, lower it if it looks bright';
      gi.addEventListener('change', () => set({ gamma: Number(gi.value) }));
      g.append(el('span', 'ls-label', 'Gamma'), gi);
      box.appendChild(g);
    }
    const mask = el('select', 'setting-input'); mask.setAttribute('aria-label', 'Mask picture');
    mask.title = 'For an odd-shaped wall: white shows the picture, black or clear hides it';
    mask.appendChild(new Option('No mask', ''));
    mediaItems.filter(m => m.kind === 'image').forEach(m => mask.appendChild(new Option(`Mask: ${m.name}`, m.url)));
    if (sh.mask && !mediaItems.some(m => m.url === sh.mask)) mask.appendChild(new Option('Mask: missing picture', sh.mask));
    mask.value = sh.mask || '';
    mask.addEventListener('change', () => set({ mask: mask.value || null }));
    box.appendChild(mask);
    return box;
  }

  // What a canvas plays: the cue's background, nothing, or its own video or picture from the Media Bin.
  // With `leave`, the first choice is "Leave as it is" and picks null.
  function playsSelect(value, onPick, label, leave) {
    const sel = el('select', 'setting-input'); sel.setAttribute('aria-label', label);
    if (leave) sel.appendChild(new Option('Leave as it is', 'leave'));
    sel.appendChild(new Option('The cue’s background', 'main'));
    sel.appendChild(new Option('Nothing', 'none'));
    mediaItems.filter(m => m.kind === 'video' || m.kind === 'image').forEach(m => sel.appendChild(new Option(m.name, 'm:' + m.url)));
    if (value.startsWith('m:') && ![...sel.options].some(o => o.value === value)) sel.appendChild(new Option('Missing file', value));
    sel.value = value;
    sel.addEventListener('change', () => {
      const v = sel.value;
      if (v === 'leave') return onPick(null);
      const m = v.startsWith('m:') ? mediaItems.find(x => 'm:' + x.url === v) : null;
      onPick(v === 'main' ? { media: null, followsMain: true } : v === 'none' ? { media: null, followsMain: false } : { media: m ? { kind: m.kind === 'video' ? 'file' : 'picture', src: m.url, name: m.name, at: Date.now() } : null, followsMain: true });
    });
    return sel;
  }
  const playsValue = (c) => (c.media ? 'm:' + c.media.src : c.followsMain ? 'main' : 'none');

  // The picked canvas: its name, size, the two switches the reference has, and its screens drawn on it.
  function canvasInspector() {
    const box = el('div', 'ls-props');
    const c = canvas();
    if (!c) { box.appendChild(el('p', 'setting-hint', 'Pick a canvas.')); return box; }
    const bar = el('div', 'ls-bar');
    const name = el('input', 'setting-input ls-name'); name.type = 'text'; name.value = c.name; name.maxLength = 40; name.setAttribute('aria-label', 'Canvas name');
    name.addEventListener('change', () => { const n = name.value.trim(); if (n && n !== c.name) editCanvas(c.id, { name: n }); });
    bar.append(name, button(confirmDelete ? 'Really delete?' : 'Delete', 'modal-btn secondary', () => { if (!confirmDelete) { confirmDelete = true; render(); return; } confirmDelete = false; deleteCanvas(c.id); }));
    box.appendChild(bar);

    const size = el('div', 'ls-row');
    const num = (v, label, key) => { const i = el('input', 'setting-input ss-num-in'); i.type = 'number'; i.min = '16'; i.max = '16384'; i.value = String(v); i.setAttribute('aria-label', label); i.addEventListener('change', () => editCanvas(c.id, { [key]: Number(i.value) })); return i; };
    size.append(num(c.width, 'Width in pixels', 'width'), el('span', 'ss-dim', '×'), num(c.height, 'Height in pixels', 'height'));
    box.append(el('div', 'ls-title ls-sub', 'Size in pixels'), size);

    const members = onCanvas(c.id);
    box.appendChild(el('div', 'ls-title ls-sub', `Screens on it (${members.length})`));
    box.appendChild(canvasMap(c, members));
    const list = el('div', 'ss-checks ss-checks-one');
    screens.filter(sc => sc.kind !== 'stage').forEach(sc => {
      const r = el('label', 'ss-check');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!(sc.canvas && sc.canvas.id === c.id);
      cb.addEventListener('change', () => setScreenCanvas(sc.id, cb.checked ? c.id : null));
      r.append(cb, el('span', '', sc.name));
      list.appendChild(r);
    });
    box.appendChild(list);
    if (members.length > 1) {
      box.appendChild(button('Split equally', 'modal-btn secondary ss-split', () => (c.overlap ? setOverlap(c, c.overlap) : saveCanvases(canvases(), S().split(settings.screenSetup, screens, c.id))), 'Each screen an equal part, left to right'));
      const ov = el('div', 'ls-row');
      ov.title = 'Projectors that overlap: how much of a screen each pair shares. The shared edges fade so the light is even.';
      const oi = el('input', 'setting-input ss-num-in'); oi.type = 'number'; oi.min = '0'; oi.max = '50'; oi.step = '1'; oi.value = String(Math.round(c.overlap * 100));
      oi.setAttribute('aria-label', 'Projector overlap, percent');
      oi.addEventListener('change', () => setOverlap(c, Math.max(0, Math.min(50, Number(oi.value) || 0)) / 100));
      ov.append(el('span', 'ls-label', 'Overlap'), oi, el('span', 'ss-dim', '%'));
      box.appendChild(ov);
    }

    box.appendChild(el('div', 'ls-title ls-sub', 'Plays'));
    box.appendChild(playsSelect(playsValue(c), (change) => editCanvas(c.id, change), 'What this canvas plays'));
    const sw = (label, on, key, tip) => { const r = el('div', 'ls-row ss-switchrow'); r.title = tip; r.append(el('span', 'ss-grow', label), window.KairoUI.toggle(on, label, (v) => editCanvas(c.id, { [key]: v }))); box.appendChild(r); };
    sw('Across its screens', c.spans, 'spans', 'Off: each screen shows its own media, as if on no canvas');
    return box;
  }
  // The canvas with each screen's part on it (the reference's canvas map).
  function canvasMap(c, members) {
    const map = el('div', 'ss-map');
    map.style.aspectRatio = `${c.width} / ${c.height}`;
    members.forEach(sc => {
      const p = sc.canvas.part;
      const part = button(sc.name, 'ss-map-part' + (sc.id === screenId ? ' sel' : ''), () => pickScreen(sc.id), sc.name);
      Object.assign(part.style, { left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.w * 100}%`, height: `${p.h * 100}%` });
      map.appendChild(part);
    });
    return map;
  }
  const inspector = () => (focus === 'canvas' && canvas() ? canvasInspector() : focus === 'screen' && screen() ? screenInspector() : momentInspector());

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
    // The shell is made once; each render swaps the side columns, the bar and the cues, and updates the stage in place.
    let body = panel.querySelector(':scope > .ls-body');
    if (!body) {
      body = el('div', 'ls-body');
      const center = el('div', 'ls-center');
      const inner = el('div', 'ls-center-in ss-fixed');
      inner.append(el('div'), stageView(), el('div'));
      center.append(inner);
      body.append(el('div'), center, el('div'));
      panel.replaceChildren(body);
    }
    const [left, center, right] = body.children;
    const inner = center.firstElementChild;
    stageView();
    inner.firstElementChild.replaceWith(stageBar());
    inner.lastElementChild.replaceWith(cueButtons());
    left.replaceWith(leftColumn());
    right.replaceWith(inspector());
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
    .ls-center-in.ss-fixed { overflow: hidden; padding: var(--space-4) var(--space-6) var(--space-5); gap: var(--space-3); align-items: stretch; }
    .ls-center-in.ss-fixed > :first-child, .ls-center-in.ss-fixed > :last-child { margin-top: 0; margin-bottom: 0; }
    .ss-bar { flex: none; display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); }
    .ss-bar .modal-btn { min-width: 140px; }
    .ls-stage.ss-stage { flex: 1 1 0; min-height: 220px; aspect-ratio: auto; max-width: none; }
    .ss-scr, .ss-wall { position: absolute; box-sizing: border-box; cursor: pointer; }
    .ss-scr { display: flex; border: 1px solid var(--border-md); border-radius: var(--radius-sm); background: #000; outline: none; }
    .ss-scr > .monitor-frame-fit { flex: 1; min-width: 0; border-radius: inherit; overflow: hidden; }
    .ss-scr > .ss-pic { position: absolute; inset: 0; border-radius: inherit; overflow: hidden; }
    .ss-scr iframe { pointer-events: none; }
    .ss-scr:hover { border-color: var(--text-3); }
    .ss-scr.sel, .ss-scr:focus-visible { border-color: var(--text); box-shadow: 0 0 0 1px var(--text); }
    .ss-scr.off > .ss-pic, .ss-scr.off > .monitor-frame-fit { filter: brightness(.5); }
    .ss-tag { position: absolute; left: 0; right: 0; top: 100%; padding-top: 6px; font-size: var(--fs-xs); color: var(--text-2); text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; }
    .ss-wall { border-radius: var(--radius-sm); outline: 1px dashed var(--border-md); outline-offset: 4px; }
    .ss-wall.sel { outline: 1px solid var(--text); }
    .ss-wall > .ss-scr { border-radius: 0; }
    .ss-scr.shaped { background: transparent; }
    .ss-wall > .ss-scr .ss-tag { top: auto; bottom: 6px; padding: 0; color: #fff; text-shadow: 0 1px 2px #000; }
    .ss-walltag { position: absolute; left: 50%; bottom: 100%; transform: translate(-50%, -8px); padding: 0 6px; border: 0; background: none; color: var(--text-2); font: inherit; font-size: var(--fs-xs); white-space: nowrap; cursor: pointer; }
    .ss-walltag:hover, .ss-wall.sel .ss-walltag { color: var(--text); }
    .ss-pic { background: #000; }
    .ss-layer { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .ss-cues { flex: none; display: flex; flex-direction: column; gap: var(--space-2); max-height: 30%; min-height: 0; overflow: auto; }
    .ss-cues .setting-hint { margin: 0; }
    .ss-cue-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: var(--space-2); }
    .ss-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--border-md); }
    .ss-dot.on { background: var(--brand); }
    .ls-look.ss-suggest { justify-content: center; border: 1px dashed var(--border-md); color: var(--text-2); }
    .ls-look.ss-suggest:hover { color: var(--text); }
    .ss-group { padding: var(--space-2) 2px 2px; font-size: var(--fs-xs); color: var(--text-3); }
    .ss-dim { font-size: var(--fs-xs); color: var(--text-3); }
    .ss-nowrap { white-space: nowrap; }
    .ss-grow { flex: 1; min-width: 0; }
    .ss-link { align-self: flex-start; padding: var(--space-1) 0; border: 0; background: none; color: var(--text-2); font: inherit; font-size: var(--fs-sm); text-decoration: underline; cursor: pointer; }
    .ss-link:hover { color: var(--text); }
    .ss-switch, .ss-check { display: flex; align-items: center; gap: var(--space-2); font-size: var(--fs-md); color: var(--text); cursor: pointer; }
    .ss-check .ss-dim { margin-left: auto; }
    .ss-checks { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-2) var(--space-3); }
    .ss-checks.ss-checks-one { grid-template-columns: 1fr; }
    .ss-switchrow { align-items: center; }
    .ss-num-in { width: 88px; }
    .ss-shape { display: flex; flex-direction: column; gap: var(--space-2); }
    .ss-blend { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--space-2); }
    .ss-blend-cell { display: flex; flex-direction: column; gap: var(--space-1); font-size: var(--fs-xs); }
    .ss-blend .ss-num-in { width: 100%; box-sizing: border-box; padding-right: var(--space-1); }
    .ss-split { align-self: flex-start; }
    .ss-map { position: relative; width: 100%; background: #08080a; border: 1px solid var(--border); border-radius: var(--radius-sm); overflow: hidden; }
    .ss-map-part { position: absolute; box-sizing: border-box; padding: 2px; border: 1px solid var(--border-md); background: var(--bg-hover); color: var(--text-2); font: inherit; font-size: var(--fs-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
    .ss-map-part.sel { border-color: var(--text); color: var(--text); }
    .ss-add { display: flex; flex-direction: column; gap: 2px; padding: var(--space-1) 0 var(--space-2); }
    .ss-embed { display: flex; flex-direction: column; gap: var(--space-3); min-width: 0; }
    .ss-embed .outputs-detail-header { margin: 0; }
    .ss-embed select, .ss-embed input[type="text"], .ss-embed input[type="number"] { max-width: 100%; }
    .ss-part { margin: 0; }
    .ss-edit, .ss-trigger { display: flex; flex-direction: column; gap: var(--space-2); }
    .ss-warn { color: var(--text-2); }
  `;
  document.head.appendChild(style);

  window.KairoShow = { open, close, fireById, fireAt, fireByName, cueActions, layoutSent, isOpen: () => !!overlay };
})();
