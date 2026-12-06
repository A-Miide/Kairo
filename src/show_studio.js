// KAIRO — the Screens tab: a grid of cues (columns) by layers (rows). Firing a column puts its layers up on the
// screens, calls its lights look, and the order of service can name it. Rules are in clip_grid_logic.js; the plan is
// docs/CLIP_GRID_AND_LED_SCREENS.md.
//
// The grid starts as the Director's saved Looks, one column each. Until "Use these as my Looks" is on, the Looks
// are untouched and only columns that came from a Look can put layers on the screens.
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

  // Turning it on: every Look already saved becomes a column first, so none is lost, then the Looks follow the grid.
  function useAsLayouts(on) {
    settings.clipGridOn = on;
    if (on) { grid = G.addNewLayouts(grid, settings.directorLooks); settings.directorLooks = G.mirrorLayouts(grid); settings.clipGrid = grid; window.KairoVideoDirector?.reloadLayouts(); saveSettingsPatch({ clipGridOn: true, clipGrid: grid, directorLooks: settings.directorLooks }); }
    else saveSettingsPatch({ clipGridOn: false });
    render();
  }

  // Firing: layers through the Director's Look, then the lights look. What cannot happen is said in one line.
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
    const list = S() ? S().fromSettings(settings, typeof cachedScreens !== 'undefined' ? cachedScreens : [], typeof PRIMARY_DISPLAY !== 'undefined' ? PRIMARY_DISPLAY : null) : [];
    Object.keys(screens).forEach((id) => {
      const sc = list.find(x => x.id === id);
      if (!sc) { msgs.push('A screen this cue sets is no longer in the room.'); return; }
      Object.keys(screens[id].layers).forEach((k) => {
        if (sc.shows.layers[k] !== screens[id].layers[k]) setOutputLayer(id, k, screens[id].layers[k]);
      });
    });
  }
  // ── Looks across the room ──
  // One list: the Director's Looks (video_looks.js). Here a Look goes to every screen at once; each screen follows it unless its
  // own row under Looks says otherwise (screens_logic.js). With Director mode on, the Director puts it up too, so its Preview,
  // camera, overlays and frames stay in step; the room's own rows are applied after, so a screen's exception wins.
  // A Look made for a camera (it names a video input) is left out while the room has no video input: it would show nothing new.
  const layouts = () => {
    const all = window.KairoVideoLooks ? window.KairoVideoLooks.normalize(settings.directorLooks) || [] : [];
    return sources().length ? all : all.filter(l => !l.videoId);
  };
  const liveLayoutId = () => settings.screenLiveLayout || settings.directorLiveLayout || null;
  // Puts a set of layer changes on every screen in the room: a screen following does what `layers` says (only the layers named),
  // a screen with its own row under Looks does that instead, a screen that keeps its own is left. `themeId` (undefined: leave
  // the frames) frames the screens that follow; `overlays` (an array) is the overlays that are up after.
  function roomApply(id, layers, themeId, overlays) {
    const map = settings.screenLayouts;
    const frames = Object.assign({}, settings.outputFrames || {});
    let framesChanged = false;
    // Read now, not the tab's copy: a segment or a MIDI note can fire this while the tab is closed.
    const room = S().fromSettings(settings, typeof cachedScreens !== 'undefined' ? cachedScreens : [], typeof PRIMARY_DISPLAY !== 'undefined' ? PRIMARY_DISPLAY : null);
    room.forEach(sc => {
      const preset = S().presetFor(map, id, sc);
      if (preset === 'keep') return;
      const want = preset === 'follow' ? layers : S().layoutLayers(preset);
      Object.keys(want).forEach(k => { if (typeof want[k] === 'boolean' && sc.shows.layers[k] !== want[k]) setOutputLayer(sc.id, k, want[k]); });
      if (themeId === undefined || sc.kind === 'stage') return;
      const frame = preset === 'follow' ? (themeId || null) : null;
      if ((frames[sc.id] || null) !== frame) { if (frame) frames[sc.id] = frame; else delete frames[sc.id]; framesChanged = true; }
    });
    if (framesChanged) { settings.outputFrames = frames; saveSettingsPatch({ outputFrames: frames }); if (typeof applyOutputFrames === 'function') applyOutputFrames(); }
    if (Array.isArray(overlays) && window.KairoOverlays && window.KairoOverlays.load) {
      // Not caught per request: the app's request watcher (problems.js) reports a change the server refused.
      window.KairoOverlays.load().then(items => items.forEach(o => {
        const want = overlays.includes(o.id);
        if (!!o.live !== want) fetch(`${SERVER}/api/overlays/${o.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ live: want }) });
      })).catch(kairoLogFailure('show-overlays-failed'));
    }
  }
  function useLayout(l) {
    if (!l) return;
    const d = window.KairoVideoDirector;
    const director = !!(d && d.isShown && d.isShown());
    if (director) { firing = true; try { d.useLayout(l.id); } finally { firing = false; } }
    roomApply(l.id, l.layers, l.themeId || null, director ? undefined : l.overlays);
    settings.screenLiveLayout = l.id;
    saveSettingsPatch({ screenLiveLayout: l.id });
    readRoom(); render();
  }
  function setScreenPreset(sc, layoutId, preset) {
    const next = S().withPreset(settings.screenLayouts, layoutId, sc, preset);
    settings.screenLayouts = next;
    saveSettingsPatch({ screenLayouts: next });
    render();
  }

  // ── Looks (a modal, as the reference's looks window): a row per look, a column per screen, each cell a sketch of what
  // that screen shows in that look and the choice that sets it. Clicking a look's name puts it on every screen.
  let looksModal = null;
  const LOOK_KEYS = [['bible', 'Scripture'], ['slide', 'Slides and songs'], ['media', 'Media'], ['timer', 'Timer'], ['video', 'Camera']];
  const themeName = (id) => { const t = id && typeof looks !== 'undefined' && Array.isArray(looks) ? looks.find(x => x.id === id) : null; return t ? t.name : ''; };
  function layerDots(layers) {
    const d = el('div', 'ss-lk-dots');
    // The same colours as the layer buttons on the home screen (ROUTE_COLORS, output_routing.js): a filled box = that layer is on.
    LOOK_KEYS.forEach(([k, n]) => {
      const on = !!(layers && layers[k]);
      const i = el('i', on ? 'on' : '');
      const c = typeof ROUTE_COLORS !== 'undefined' ? ROUTE_COLORS[k] : '';
      if (c) i.style.setProperty('--layer-c', c);
      i.title = `${n}: ${on ? 'on' : 'off'}`;
      d.appendChild(i);
    });
    return d;
  }
  function lookSketch(layers, l) {
    const sk = el('div', 'ss-sk' + (layers ? '' : ' keep'));
    if (!layers) { sk.appendChild(el('span', 'ss-sk-note', 'Stays as it is')); return sk; }
    if (layers.media) sk.appendChild(el('div', 'ss-sk-media'));
    if (layers.media && (layers.bible || layers.slide)) sk.appendChild(el('div', 'ss-sk-box'));
    if (layers.video && l && l.videoId) sk.appendChild(el('span', 'ss-sk-cam', 'Camera'));
    if (layers.bible || layers.slide) { const w = el('div', 'ss-sk-words'); w.append(el('i'), el('i')); sk.appendChild(w); }
    if (layers.timer) sk.appendChild(el('span', 'ss-sk-timer', '0:00'));
    if (!sk.childElementCount) sk.appendChild(el('span', 'ss-sk-note', 'Nothing'));
    return sk;
  }
  // The saved Looks, edited here as the Director's editor does (one list, settings.directorLooks). While the cues are the
  // looks, the cues are the list: edit them under Cues and this window only shows them.
  const savedLooks = () => (window.KairoVideoLooks.normalize(settings.directorLooks) || []);
  function saveLooks(list) {
    settings.directorLooks = list;
    saveSettingsPatch({ directorLooks: list });
    window.KairoVideoDirector?.reloadLayouts();
    readRoom(); render(); looksModal?.draw();
  }
  const editLook = (id, change) => saveLooks(savedLooks().map(l => (l.id === id ? Object.assign({}, l, change) : l)));
  const uniqueLookName = (base) => { const taken = new Set(savedLooks().map(l => l.name.toLowerCase())); let n = base, i = 2; while (taken.has(n.toLowerCase())) n = `${base} ${i++}`; return n; };
  function addLook(from) {
    const base = from || { name: 'Look', videoId: null, layers: { bible: true, slide: true, media: true, timer: true, video: false }, overlays: null, themeId: null };
    const made = window.KairoVideoLooks.normalize([Object.assign({}, base, { id: undefined, name: uniqueLookName(from ? `${from.name} copy` : 'New look') })])[0];
    lookToName = made.id;   // the new look's name is selected to type over
    saveLooks(savedLooks().concat(made));
  }
  let lookToDelete = null, lookToName = null;
  let previewLookId = null;   // a look being looked at on the stage (Preview) before it goes live
  function lookCard(l, liveId) {
    const on = l.id === liveId, locked = mine();
    const card = el('section', 'ss-lk-card' + (on ? ' on' : ''));
    const head = el('div', 'ss-lk-head');
    const name = el('input', 'setting-input ss-lk-nameinput'); name.type = 'text'; name.value = l.name; name.maxLength = 40; name.disabled = locked;
    name.setAttribute('aria-label', 'Look name');
    if (lookToName === l.id) { lookToName = null; setTimeout(() => { name.focus(); name.select(); }, 0); }
    name.addEventListener('change', () => { const n = name.value.trim(); if (n && n !== l.name) editLook(l.id, { name: n }); else name.value = l.name; });
    const state = on ? el('span', 'ss-lk-live', 'Live') : button('Go live', 'modal-btn primary ss-lk-take', () => { useLayout(l); looksModal?.draw(); }, `Every screen to ${l.name}`);
    const right = el('div', 'ss-lk-headr');
    head.append(name, right);
    card.appendChild(head);

    // What this look turns on: one coloured box per layer, the colours of the layer buttons on the home screen.
    const chips = el('div', 'ss-lk-chips');
    LOOK_KEYS.filter(([k]) => k !== 'video' || l.videoId).forEach(([k, n]) => {
      const onK = !!l.layers[k];
      const c = el('button', 'ss-lk-chip' + (onK ? ' on' : '')); c.type = 'button'; c.disabled = locked;
      c.setAttribute('aria-pressed', String(onK)); c.title = `${n}: ${onK ? 'on' : 'off'} in this look`;
      if (typeof ROUTE_COLORS !== 'undefined' && ROUTE_COLORS[k]) c.style.setProperty('--layer-c', ROUTE_COLORS[k]);
      c.append(el('i', ''), document.createTextNode(n));
      c.addEventListener('click', () => editLook(l.id, { layers: Object.assign({}, l.layers, { [k]: !onK }) }));
      chips.appendChild(c);
    });
    const seeIt = on ? null : button('Preview', 'modal-btn secondary ss-lk-take', () => { previewLookId = l.id; stageMode = 'preview'; looksModal?.close(); render(); }, 'See it on the screens before it goes live');
    right.append(...(seeIt ? [seeIt] : []), state);
    card.appendChild(chips);

    // How each screen shows in it.
    const row = el('div', 'ss-lk-screens');
    screens.forEach(sc => {
      const preset = S().presetFor(settings.screenLayouts, l.id, sc);
      const layers = S().layoutLayers(preset, l);
      const cell = el('div', 'ss-lk-cell');
      const sel = el('select', 'ts-select'); sel.setAttribute('aria-label', `${sc.name} in ${l.name}`);
      S().PRESETS.forEach(p => sel.appendChild(new Option(p.id === 'follow' ? `As the look: ${S().layersText(S().layoutLayers('follow', l))}` : p.name, p.id)));
      sel.value = preset;
      sel.addEventListener('change', () => { setScreenPreset(sc, l.id, sel.value); looksModal?.draw(); });
      const foot = el('div', 'ss-lk-foot');
      foot.append(layerDots(layers), el('span', 'ss-lk-theme', sc.kind === 'stage' ? '' : preset === 'keep' ? 'Its own' : (themeName(l.themeId) || 'Screen’s theme')));
      cell.append(lookSketch(layers, l), el('b', 'ss-lk-sname', sc.name), foot, sel);
      row.appendChild(cell);
    });
    card.appendChild(row);

    if (!locked) {
      const acts = el('div', 'ss-lk-acts');
      acts.append(
        button('Duplicate', 'ts-field-btn', () => addLook(l), 'Make a copy to change'),
        button(lookToDelete === l.id ? 'Really delete?' : 'Delete', 'ts-field-btn', () => {
          if (lookToDelete !== l.id) { lookToDelete = l.id; looksModal?.draw(); return; }
          lookToDelete = null;
          if (settings.screenLiveLayout === l.id) { settings.screenLiveLayout = null; saveSettingsPatch({ screenLiveLayout: null }); }
          saveLooks(savedLooks().filter(x => x.id !== l.id));
        }),
      );
      card.appendChild(acts);
    }
    return card;
  }
  function looksGrid() {
    const wrap = el('div', 'ss-lk-list');
    if (mine()) wrap.appendChild(el('p', 'ts-props-hint', 'Cues are your looks. Change them under Cues; the screens below follow.'));
    layouts().forEach(l => wrap.appendChild(lookCard(l, liveLayoutId())));
    if (!layouts().length) wrap.appendChild(el('p', 'ts-props-hint', 'No looks yet. Make one with New look.'));
    return wrap;
  }
  function openLooks() {
    if (looksModal) return;
    const prev = document.activeElement;
    const modal = el('div', 'modal ss-looks-modal');
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', 'Looks');
    const shade = el('div', 'modal-overlay');
    const box = el('div', 'modal-content ss-looks');
    const head = el('div', 'modal-header');
    const x = button('Close', 'modal-btn secondary', () => close());
    const titles = el('div', 'ss-lk-title');
    titles.append(el('h2', '', 'Looks'));
    const add = button('New look', 'modal-btn secondary', () => addLook(), 'A look of your own: pick what it turns on and its theme');
    add.disabled = mine();
    const right = el('div', 'ss-lk-headbtns'); right.append(add, x);
    head.append(titles, right);
    const body = el('div', 'modal-body ss-lk-body');
    box.append(head, body);
    modal.append(shade, box);
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    function close() { modal.remove(); document.removeEventListener('keydown', onKey, true); looksModal = null; if (prev && prev.isConnected) prev.focus({ preventScroll: true }); }
    shade.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey, true);
    looksModal = { draw: () => body.replaceChildren(looksGrid()), close };
    looksModal.draw();
    document.body.appendChild(modal);
    x.focus({ preventScroll: true });
  }

  // `layersOnly`: the server already called the lights (an order-of-service segment started the moment).
  let firing = false;   // the cue's own Look is being put up: the Director's "a Look was sent" must not fire the cue again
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
    if (Object.keys(plan.clips).length) sendClips(plan.clips);
    // Words, overlays and the theme reach every screen from here, Director mode or not. Only the camera needs the Director.
    const d = window.KairoVideoDirector;
    const director = !!(d && d.isShown && d.isShown());
    const onFile = (settings.directorLooks || []).some(l => l && l.id === c.id);
    const camera = plan.patch.videoId !== undefined;
    if (layersDone) { /* the Director has just put this cue's Look up */ }
    else if (director && onFile) { firing = true; try { d.useLayout(c.id); } finally { firing = false; } }
    else if (camera) msgs.push(director ? 'The camera in this cue goes up once the cues are your Looks.' : 'Turn on Director mode for the camera in this cue.');
    if (Object.keys(plan.patch.layers).length || plan.patch.overlays || c.themeId) {
      roomApply(c.id, plan.patch.layers, c.themeId ? c.themeId : undefined, director && onFile ? undefined : plan.patch.overlays);
    }
    if (Object.keys(plan.screens).length) applyScreenLayers(plan.screens, msgs);
    if (Object.keys(plan.canvases).length) applyCanvasPlays(plan.canvases);
    if (plan.skipped.length) msgs.push('Some clips cannot play yet.');
    if (!layersOnly && c.light && window.KairoLighting) {
      const L = lights();
      if (L && !(L.scenes || []).some(x => x.id === c.light)) msgs.push('The lights look this cue calls no longer exists.');
      else window.KairoLighting.go(c.light);
    }
    // The cue's sound goes from here whoever fired it (the tab, a segment, OSC, a macro). When a segment starts the cue the server
    // already called the lights and sent the MIDI, so a window that is open does not send it twice.
    if (plan.midiCue && !layersOnly) fireMidi(plan.midiCue, msgs);
    if (plan.sound) fireSound(plan.sound, msgs);
    firedId = c.id;
    note = msgs.join(' ');
    // Fired from outside the tab (a segment, a MIDI note, OSC, a macro): what could not happen is said where the operator is.
    if (!overlay && note) window.kairoProblem?.(note, 'show-cue');
    render();
  }
  // The Director sent a Look (Alt+1 to 9 stages one, Space or Send puts it up). While the cues are the Looks, a Look that is a
  // cue also does the rest of the cue: lights, MIDI, sound, clips, per-screen switches. Its layers are already up.
  function layoutSent(id) {
    // The row beside Send shows the Look the Director put up too, not one Screens sent earlier.
    if (settings.screenLiveLayout !== id) { settings.screenLiveLayout = id; saveSettingsPatch({ screenLiveLayout: id }); if (overlay) render(); }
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
  const pickMoment = (id, row) => { previewLookId = null; colId = id; cellRow = row || null; confirmDelete = false; focus = 'moment'; render(); };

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
    const col$ = el('div', 'ls-col ss-col');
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
    col$.appendChild(cl);

    col$.appendChild(listHead('Looks', button('Outputs', 'modal-btn secondary', openOutputs, 'More output settings: Settings → Outputs'), true));
    const sw = el('div', 'ls-look ss-switchrow');
    sw.title = 'When on, the Director’s Looks follow the cues and Alt+1 to 9 load cues 1 to 9.';
    sw.append(el('span', 'ls-look-name', 'Cues are my looks'), window.KairoUI.toggle(mine(), 'Cues are my looks', useAsLayouts));
    col$.appendChild(sw);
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
    clearInterval(stage.liveTimer);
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
  // A look on one screen, as a sketch of what that screen would show in it.
  function lookPicture(l, sc) {
    const box = el('div', 'ss-pic ss-lookpic');
    box.appendChild(lookSketch(S().layoutLayers(S().presetFor(settings.screenLayouts, l.id, sc), l), l));
    return box;
  }
  // Words or a picture on the output page itself (same origin, so its document can be read).
  function hasLiveContent(frame) {
    let doc = null;
    try { doc = frame && frame.contentDocument; } catch { return false; }
    if (!doc || !doc.body) return false;
    if ([...doc.querySelectorAll('[data-binding="verse"],[data-binding="verse_translated"]')].some(n => n.textContent.trim())) return true;
    return [...doc.querySelectorAll('video, img')].some(m => m.offsetWidth > 0 && (m.currentSrc || m.src));
  }
  function airPicture(layers, l) {
    const box = el('div', 'ss-pic ss-lookpic ss-air');
    box.appendChild(lookSketch(layers, l));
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
    // The picture keeps its true colours; a screen not sent anywhere says so under it.
    const live = onAir(sc);
    b.title = live ? sc.name : `${sc.name}: not connected`;
    b.querySelector('.ss-tag').textContent = live ? sc.name : `${sc.name} · not connected`;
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
    const pl = stageMode === 'preview' && previewLookId ? layouts().find(x => x.id === previewLookId) : null;
    // On air: each thumbnail is the look as that screen shows it now (the layers it has switched on); Preview: the look or cue picked.
    const air = stageMode === 'program' && sc.shows && sc.shows.layers ? sc.shows.layers : null;
    const cur = air ? layouts().find(x => x.id === liveLayoutId()) : null;
    const sig = air ? JSON.stringify(['air', air, cur && cur.videoId, sc.shape]) : pl ? JSON.stringify(['look', pl.id, pl.layers, S().presetFor(settings.screenLayouts, pl.id, sc), sc.shape]) : stageMode === 'preview' && c ? JSON.stringify([c.id, c.cells, part, own, sc.shape]) : '';
    if (b.dataset.pic !== sig) {
      b.querySelector(':scope > .ss-pic')?.remove();
      if (sig) { const pic = air ? airPicture(air, cur) : pl ? lookPicture(pl, sc) : previewPicture(c, sc, part); b.insertBefore(pic, b.querySelector('.ss-tag')); pic.querySelectorAll('video').forEach(v => { const pr = v.play(); if (pr && pr.catch) pr.catch(() => {}); }); }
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
      // A screen with something up shows it for real (the live copy of its output); one with nothing up shows the look's sketch.
      stage.liveTimer = setInterval(() => stage.nodes.forEach(b => { if (b.classList) b.classList.toggle('ss-live-up', hasLiveContent(b.querySelector('iframe'))); }), 1000);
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
      const b = button(name, 'ls-seg-btn' + (stageMode === id ? ' on' : ''), () => { stageMode = id; if (id === 'program') previewLookId = null; render(); }, id === 'program' ? 'What the screens show now' : 'The cue picked, before it goes up');
      b.setAttribute('aria-pressed', String(stageMode === id));
      seg.appendChild(b);
    });
    const c = col();
    const pl = stageMode === 'preview' && previewLookId ? layouts().find(x => x.id === previewLookId) : null;
    const live = pl ? pl.id === liveLayoutId() : !!c && c.id === firedId;
    const go = pl
      ? button(live ? 'Live' : 'Go live', 'modal-btn ' + (live ? 'secondary' : 'primary'), () => { useLayout(pl); previewLookId = null; render(); }, `Every screen to ${pl.name}`)
      : button(live ? 'Live' : 'Go live', 'modal-btn ' + (live ? 'secondary' : 'primary'), () => fire(c), c ? `Put “${c.name}” on the screens` : 'Pick a cue first');
    go.disabled = pl ? live : !c || live;
    // One button names the look on the screens and opens all looks (a modal), so the bar stays short.
    const right = el('div', 'ss-bar-right');
    if (layouts().length) {
      const now = layouts().find(l => l.id === liveLayoutId());
      const pick = button('', 'modal-btn secondary ss-look-btn', openLooks, 'Choose the look: what every screen shows');
      pick.setAttribute('aria-haspopup', 'dialog');
      pick.append(el('span', 'ss-look-cap', 'Look'), el('span', 'ss-look-now', now ? now.name : 'None'));
      right.appendChild(pick);
    }
    right.appendChild(go);
    bar.append(seg, right);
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
      // Alt+number reaches a cue only while the cues are the Looks (the Director's Alt+1 to 9 load Looks).
      const alt = mine() && i < 9 ? `Alt+${i + 1}` : '';
      t.title = (alt ? `${alt}. ` : '') + 'Double-click to send';
      t.append(el('span', 'ls-cue-name', c.name), el('span', 'ls-cue-mode', c.id === firedId ? 'On air' : alt));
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
    if (!sc) { box.appendChild(el('p', 'ts-props-hint ss-hint', 'This screen is no longer in the room.')); return box; }
    const cur = c.screens && c.screens[id] ? c.screens[id].layers : {};
    const change = (k, v) => {
      const layers = Object.assign({}, cur);
      if (v === '') delete layers[k]; else layers[k] = v === 'on';
      const next = Object.assign({}, c.screens); if (Object.keys(layers).length) next[id] = { layers }; else delete next[id];
      grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === c.id ? Object.assign({}, x, { screens: next }) : x)) }));
      persist(); render();
    };
    S().LAYERS.forEach((l) => {
      const sel = el('select', 'ts-select'); sel.setAttribute('aria-label', `${l.name} on ${sc.name}`);
      [['', 'Leave as it is'], ['on', 'On'], ['off', 'Off']].forEach(([v, t]) => sel.appendChild(new Option(t, v)));
      sel.value = typeof cur[l.id] === 'boolean' ? (cur[l.id] ? 'on' : 'off') : '';
      sel.addEventListener('change', () => change(l.id, sel.value));
      box.appendChild(prop(l.name, sel));
    });
    box.title = 'The screen keeps these until another cue or you change them';
    return box;
  }

  const canvasPlaysText = (p) => (!p ? '' : p.plays === 'media' ? p.media.name : p.plays === 'main' ? 'The cue’s background' : 'Nothing');
  // One canvas in one cue: left as it is, or what it plays from then on.
  function canvasCellEditor(c, id) {
    const box = el('div', 'ss-edit');
    const cv = canvases().find(x => x.id === id);
    if (!cv) { box.appendChild(el('p', 'ts-props-hint ss-hint', 'This canvas is no longer in the room.')); return box; }
    const cur = c.canvases && c.canvases[id];
    const change = (p) => {
      const next = Object.assign({}, c.canvases); if (p) next[id] = p; else delete next[id];
      grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === c.id ? Object.assign({}, x, { canvases: next }) : x)) }));
      persist(); render();
    };
    const plays = playsSelect(!cur ? 'leave' : cur.plays === 'media' ? 'm:' + cur.media.src : cur.plays,
      (v) => change(!v ? null : v.media ? { plays: 'media', media: v.media } : { plays: v.followsMain ? 'main' : 'none' }), `What ${cv.name} plays`, true);
        box.appendChild(prop('Plays', plays));
    return box;
  }
  function cellEditor(c, row) {
    if (row.startsWith('screen:')) return screenCellEditor(c, row.slice(7));
    if (row.startsWith('canvas:')) return canvasCellEditor(c, row.slice(7));
    const box = el('div', 'ss-edit');
    const name = G.ROWS.find(r => r.id === row).name;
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
      const sel = el('select', 'ts-select');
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
      box.appendChild(prop('Plays', sel));
      if (clip && (clip.kind === 'file' || clip.kind === 'picture')) {
        const pick = el('select', 'ts-select'); pick.setAttribute('aria-label', 'File');
        mediaItems.filter(m => (clip.kind === 'file' ? m.kind === 'video' : m.kind === 'image')).forEach(m => pick.appendChild(new Option(m.name, m.url)));
        if (!mediaItems.some(m => m.url === clip.path)) pick.appendChild(new Option(clip.name || 'Missing file', clip.path));
        pick.value = clip.path;
        pick.addEventListener('change', () => { const m = mediaItems.find(x => x.url === pick.value); set(Object.assign({}, clip, { path: pick.value, name: m ? m.name : clip.name })); });
        box.appendChild(prop('File', pick));
        const slider = (label, min, max, step, val, fmt, apply) => {
          const r = el('div', 'ts-prop-row');
          const inp = el('input'); inp.type = 'range'; inp.min = String(min); inp.max = String(max); inp.step = String(step); inp.value = String(val); inp.setAttribute('aria-label', label);
          const out = el('span', 'ts-prop-unit ss-pct', fmt(val));
          inp.addEventListener('input', () => { out.textContent = fmt(Number(inp.value)); });
          inp.addEventListener('change', () => set(Object.assign({}, clip, apply(Number(inp.value)))));
          r.append(el('span', 'ts-prop-label', label), inp, out);
          return r;
        };
        box.appendChild(slider('Opacity', 0, 100, 1, clip.opacity, v => `${v}%`, v => ({ opacity: v })));
        const bl = el('select', 'ts-select'); bl.setAttribute('aria-label', 'Blend');
        [['normal', 'Normal'], ['add', 'Add (glow)'], ['multiply', 'Multiply (darken)'], ['screen', 'Screen (lighten)']].forEach(([k, l]) => bl.appendChild(new Option(l, k)));
        bl.value = clip.blend;
        bl.addEventListener('change', () => set(Object.assign({}, clip, { blend: bl.value })));
        box.appendChild(prop('Blend', bl));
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
      if (clip) box.appendChild(button('Leave as it is', 'ts-field-btn', () => set(null)));
      else box.appendChild(el('p', 'ts-props-hint ss-hint', 'Not set: the words stay as they were.'));
    } else if (row === 'overlay') {
      const cur = clip && clip.ids ? clip.ids : [];
      if (!overlayList.length) box.appendChild(el('p', 'ts-props-hint ss-hint', 'No overlays yet.'));
      overlayList.forEach(o => {
        const l = el('label', 'ss-check'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = cur.includes(o.id);
        cb.addEventListener('change', () => set({ kind: 'overlays', ids: cb.checked ? [...cur, o.id] : cur.filter(x => x !== o.id) }));
        l.append(cb, el('span', '', o.name || o.id)); box.appendChild(l);
      });
      if (clip) box.appendChild(button('Leave as it is', 'ts-field-btn', () => set(null)));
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
    const row = el('div', 'ts-prop-row');
    const on = learning === c.id;
    row.append(
      el('span', 'ts-prop-label ss-grow', on ? 'Play the note now…' : c.midiTrigger ? G.triggerText(c.midiTrigger) : 'No note'),
      button(on ? 'Cancel' : 'Learn', 'set-btn modal-btn secondary', () => (on ? stopLearning('') : learnNote(c)), 'Play a note on your MIDI device to set it. Kairo listens while a cue has a note.'),
    );
    if (c.midiTrigger && !on) row.appendChild(button('Clear', 'set-btn modal-btn secondary', () => edit({ midiTrigger: null })));
    wrap.appendChild(row);
    const clash = G.triggerClash(grid, c);
    if (clash) wrap.appendChild(el('p', 'ts-props-hint ss-hint', `“${clash.name}” listens for this note too. The first cue in the list answers.`));
    const taken = G.triggerSettingsClash(c.midiTrigger, settings, window.KairoMidiNotes);
    if (taken) wrap.appendChild(el('p', 'ts-props-hint ss-hint', `This note is also ${/^the /.test(taken) ? taken : `“${taken}”`} in Settings → MIDI. The cue answers instead.`));
    return wrap;
  }

  // The settings column, as in the Lights workspace: a bar with the name and Delete, then the cue's settings.
  function momentInspector() {
    const box = el('div', 'ls-props ss-props');
    const c = col();
    if (!c) { box.appendChild(el('p', 'setting-hint', 'Pick a cue to set what it does.')); return box; }
    const name = el('input'); name.type = 'text'; name.value = c.name; name.maxLength = 40; name.setAttribute('aria-label', 'Cue name');
    name.addEventListener('change', () => { const n = name.value.trim(); if (n && n !== c.name) { grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === c.id ? Object.assign({}, x, { name: n }) : x)) })); persist(); render(); } });
    const del = button(confirmDelete ? 'Really delete?' : 'Delete cue', 'ts-field-btn', () => {
      if (!confirmDelete) { confirmDelete = true; render(); return; }
      confirmDelete = false;
      const next = G.normalize(Object.assign({}, grid, { columns: grid.columns.filter(x => x.id !== c.id) }));
      colId = next.columns[0] ? next.columns[0].id : null; cellRow = null; setGrid(next);
      unlinkSegments(c.id);
    });
    box.appendChild(section('Cue', prop('Name', name), del));
    const edit = (change) => { grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === c.id ? Object.assign({}, x, change) : x)) })); persist(); render(); };
    // What the cue changes first: each layer and each screen, one row each; the row picked opens under it.
    const list = el('div', 'ls-looks');
    const row = (id, label, value) => {
      const r = button('', 'ls-look' + (cellRow === id ? ' active' : ''), () => { cellRow = cellRow === id ? null : id; render(); });
      r.append(el('span', 'ls-look-name', label), el('span', 'ss-dim', value || 'No change'));
      list.appendChild(r);
      if (cellRow === id) list.appendChild(cellEditor(c, id));
    };
    rows().forEach(r => row(r.id, r.name, c.cells[r.id] ? cellText(c.cells[r.id]) : ''));
    screens.forEach(sc => { const set = c.screens && c.screens[sc.id] ? c.screens[sc.id].layers : null; row('screen:' + sc.id, sc.name, set ? screenCellText(set) : ''); });
    canvases().forEach(cv => row('canvas:' + cv.id, cv.name, canvasPlaysText(c.canvases && c.canvases[cv.id])));
    box.appendChild(section('What it changes', list));
    const starts = startsWith(c);
    if (starts.childElementCount) box.appendChild(section('Comes up when', starts));

    const also = [];
    const L = lights();
    if (L && (L.fixtures || []).length) {
      const sel = el('select', 'ts-select'); sel.setAttribute('aria-label', 'Lights look');
      sel.appendChild(new Option('No change', ''));
      (L.scenes || []).forEach(s => sel.appendChild(new Option(s.name, s.id)));
      // A look deleted in Lights stays named, so the cue doesn't quietly read as "No change".
      if (c.light && !(L.scenes || []).some(s => s.id === c.light)) sel.appendChild(new Option('Missing look (deleted)', c.light));
      sel.value = c.light || '';
      sel.addEventListener('change', () => edit({ light: sel.value || null }));
      also.push(prop('Lights', sel));
    }
    const lane = window.KairoAudioLane;
    const tracks = lane ? lane.tracks : [];
    const act = el('select', 'ts-select'); act.setAttribute('aria-label', 'Sound');
    [['', 'No change'], ['play', 'Play a track'], ['stop', 'Fade the music out']].forEach(([v, l]) => act.appendChild(new Option(l, v)));
    act.options[1].disabled = !tracks.length;
    if (!tracks.length) act.title = 'Add music in the audio lane (Media tab) first';
    act.value = c.sound ? c.sound.do : '';
    act.addEventListener('change', () => {
      if (act.value === 'stop') edit({ sound: { do: 'stop' } });
      else if (act.value === 'play') edit({ sound: tracks[0] ? { do: 'play', track: tracks[0].name } : null });
      else edit({ sound: null });
    });
    also.push(prop('Sound', act));
    if (c.sound && c.sound.do === 'play' && lane) {
      const t = el('select', 'ts-select'); t.setAttribute('aria-label', 'Track');
      tracks.forEach(x => t.appendChild(new Option(x.label || x.name, x.name)));
      if (!tracks.some(x => x.name === c.sound.track)) t.appendChild(new Option('Missing track', c.sound.track));
      t.value = c.sound.track;
      t.addEventListener('change', () => edit({ sound: { do: 'play', track: t.value } }));
      also.push(prop('Track', t));
    }
    const midiList = Array.isArray(settings.midiCues) ? settings.midiCues : [];
    const m = el('select', 'ts-select'); m.setAttribute('aria-label', 'MIDI cue');
    m.appendChild(new Option(midiList.length ? 'None' : 'Not set up', ''));
    midiList.forEach(x => m.appendChild(new Option(x.name, x.id)));
    if (c.midiCue && !midiList.some(x => x.id === c.midiCue)) m.appendChild(new Option('Missing MIDI cue', c.midiCue));
    m.disabled = !midiList.length && !c.midiCue;
    m.title = settings.midiOutput && midiList.length ? 'Sent when this cue goes up' : 'Set up MIDI out under Settings → Integrations';
    m.value = c.midiCue || '';
    m.addEventListener('change', () => edit({ midiCue: m.value || null }));
    also.push(prop('MIDI out', m));
    box.appendChild(section('Also', ...also));
    box.appendChild(section('Starts from a note', triggerRow(c, edit)));
    return box;
  }

  // The picked screen, in the Lights inspector's order: what it is, its canvas, what it shows, where it goes, test pattern.
  // The output editor is the one Settings → Outputs uses; its parts are sorted under these headings.
  function screenInspector() {
    const box = el('div', 'ls-props ss-props');
    const sc = screen();
    if (!sc) { box.appendChild(el('p', 'setting-hint', 'Pick a screen.')); return box; }

    const host = el('div', 'ss-embed');
    const o = outputOf(sc);
    const parts = { name: [], where: [], looks: [] };
    let identify = null;
    if (o) {
      selectedOutputId = o.id;
      try {
        if (o.type === 'display') renderDisplayDetail(host, o);
        else if (o.type === 'decklink') renderDeckLinkDetail(host, o);
        else renderNativeOutputDetail(host, o);
      } catch (err) { kairoLogFailure('screens-editor-failed')(err); host.textContent = 'This screen cannot be edited here. Use Settings → Outputs.'; }
      host.querySelectorAll('p.setting-hint').forEach(p => { if (/set under Output Control/.test(p.textContent)) p.remove(); });
      [...host.children].forEach(ch => {
        if (ch.classList.contains('outputs-detail-header')) return;
        if (ch.tagName === 'BUTTON' && /^Identify/.test(ch.textContent.trim())) { identify = ch; return; }
        const rows = ch.classList.contains('outputs-detail-inline-row') ? inlineRows(ch) : [groupRow(ch)];
        rows.forEach(r => r.classList.add('ss-part'));
        const bucket = ch.classList.contains('outputs-detail-inline-row') ? 'looks'
          : (ch.classList.contains('setting-group') && /^(Name|Label)/.test(ch.textContent.trim())) ? 'name' : 'where';
        parts[bucket].push(...rows);
      });
    }
    const again = () => setTimeout(() => { if (overlay) { readRoom(); render(); } }, 120);
    box.addEventListener('change', (e) => { if (e.target.closest('.ss-part')) again(); });
    // A picker only opens its list on click (its pick redraws on its own); redrawing here would replace the button the open list hangs from.
    box.addEventListener('click', (e) => { if (e.target.closest('.ss-part button:not(.theme-pick)')) again(); });

    const kind = el('select', 'ts-select'); kind.setAttribute('aria-label', 'What kind of screen');
    S().KINDS.forEach(k => kind.appendChild(new Option(k.name, k.id)));
    kind.value = sc.kind;
    kind.addEventListener('change', () => { const next = S().withSetup(settings, sc.id, { kind: kind.value }); settings.screenSetup = next; saveSettingsPatch({ screenSetup: next }); readRoom(); render(); });
    const cv = el('select', 'ts-select'); cv.setAttribute('aria-label', 'Canvas');
    cv.title = 'One picture across several screens';
    cv.appendChild(new Option('None', ''));
    canvases().forEach(c => cv.appendChild(new Option(c.name, c.id)));
    cv.value = sc.canvas ? sc.canvas.id : '';
    cv.addEventListener('change', () => setScreenCanvas(sc.id, cv.value || null));
    const size = el('p', 'ts-props-hint ss-hint', [S().sizeText(sc), S().ratioText(sc)].filter(Boolean).join(' · '));
    box.appendChild(section('Screen', ...parts.name, prop('Kind', kind), size, prop('Canvas', cv)));

    box.appendChild(section('Shape', ...shapeRows(sc)));

    const layers = el('div', 'ss-checks');
    S().LAYERS.forEach(l => {
      const r = el('label', 'ss-check');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!sc.shows.layers[l.id];
      cb.addEventListener('change', () => { if (typeof setOutputLayer === 'function') setOutputLayer(sc.id, l.id, cb.checked); readRoom(); render(); });
      r.append(cb, el('span', '', l.name));
      layers.appendChild(r);
    });
    box.appendChild(section('Shows', layers, ...parts.looks));

    const ls = layouts();
    if (ls.length) {
      const rowsL = ls.map(l => {
        const sel = el('select', 'ts-select'); sel.setAttribute('aria-label', `${sc.name} in ${l.name}`);
        S().PRESETS.forEach(p => sel.appendChild(new Option(p.id === 'follow' ? `As the look: ${S().layersText(S().layoutLayers('follow', l))}` : p.name, p.id)));
        sel.value = S().presetFor(settings.screenLayouts, l.id, sc);
        sel.addEventListener('change', () => setScreenPreset(sc, l.id, sel.value));
        const f = prop(l.name, sel);
        if (l.id === liveLayoutId()) f.classList.add('ss-live-row');
        f.title = sel.value === 'follow' ? 'Follows the look' : '';
        return f;
      });
      box.appendChild(section('Looks', ...rowsL));
    }
    const out = section('Goes to', ...parts.where);
    const body = out.querySelector('.ts-props-section-body');
    if (identify) {
      identify.removeAttribute('style');
      identify.className = 'ts-field-btn ss-part';
      identify.textContent = 'Identify screens';
      identify.title = 'Number every screen for a moment';
      body.appendChild(identify);
    }
    S().check(screens).filter(p => p.includes(`“${sc.name}”`)).forEach(p => body.appendChild(el('p', 'ts-props-hint ss-hint', p)));
    box.appendChild(out);

    const pat = el('select', 'ts-select'); pat.setAttribute('aria-label', 'Test pattern on this screen');
    pat.appendChild(new Option('Off', ''));
    window.KairoTestPatterns.PATTERNS.forEach(p => pat.appendChild(new Option(p.name, p.id)));
    pat.value = (patternState[sc.id] && patternState[sc.id].kind) || '';
    pat.title = 'Over everything on this screen, until Off or Screens closes';
    pat.addEventListener('change', () => setPattern(sc.id, pat.value || null));
    box.appendChild(section('Test', prop('Pattern', pat)));
    return box;
  }

  // The inspector the way Theme Studio's is: sections that fold under a title, each control in a quiet box with its
  // name inside ("Kind  Audience screen"). Same classes as theme_studio_fields.js, so the two panels look alike.
  const closedSections = new Set();
  function section(title, ...children) {
    const s = el('div', 'ts-props-section');
    const head = el('button', 'ts-props-section-label'); head.type = 'button';
    const chev = el('span', 'ts-props-chevron'); chev.setAttribute('aria-hidden', 'true');
    head.append(el('span', '', title), chev);
    const body = el('div', 'ts-props-section-body');
    children.forEach(c => c && body.appendChild(c));
    const key = title.replace(/\s*\(\d+\)$/, '');
    const closed = closedSections.has(key);
    s.classList.toggle('closed', closed);
    head.setAttribute('aria-expanded', String(!closed));
    head.addEventListener('click', () => {
      const now = !s.classList.contains('closed');
      s.classList.toggle('closed', now); head.setAttribute('aria-expanded', String(!now));
      if (now) closedSections.add(key); else closedSections.delete(key);
    });
    s.append(head, body);
    return s;
  }
  function prop(label, control) {
    // A dropdown's box is not a <label>: a click on its list would also reach the hidden <select>.
    const f = el(control.tagName === 'SELECT' ? 'div' : 'label', 'ts-field ts-labeled-field');
    f.append(el('span', 'ts-field-label', label), control);
    return f;
  }
  // A number box with its name inside ("Left 0 %"); saved on change, not on every key, as the panel redraws on save.
  function numBox(label, value, { min, max, step = 1, unit = '', title = '', onChange }) {
    const f = el('label', 'ts-field');
    if (title) f.title = title;
    const i = el('input'); i.type = 'number'; i.min = String(min); i.max = String(max); i.step = String(step); i.value = String(value);
    i.setAttribute('aria-label', title || label);
    i.addEventListener('change', () => { const v = Number(i.value); if (Number.isFinite(v)) onChange(Math.max(min, Math.min(max, v))); });
    f.append(el('span', 'ts-field-label', label), i);
    if (unit) f.appendChild(el('span', 'ts-field-unit', unit));
    return f;
  }
  function pair(...fields) { const r = el('div', 'ts-field-row ss-row'); r.append(...fields); return r; }

  // The Settings → Outputs editor's parts, redrawn as inspector boxes. Its controls are moved, not copied, so the
  // outputs code that updates them by class or data attribute keeps working.
  function groupRow(group) {
    const label = group.querySelector(':scope > .setting-label');
    const control = group.querySelector(':scope > select, :scope > input');
    if (!label || !control) return group;
    return prop(label.textContent.trim(), control);
  }
  function inlineRows(row) {
    const out = [];
    const kids = [...row.children];
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      if (k.classList.contains('theme-pick')) {
        if (typeof k.refresh === 'function') k.refresh();
        const chosen = (k.getAttribute('aria-label') || '').replace(/^Theme:\s*/, '');
        if (chosen) k.appendChild(el('span', 'ss-theme-name', chosen));
        out.push(prop('Theme', k));
      }
      else if (k.classList.contains('setting-label') && kids[i + 1]) { out.push(prop(k.textContent.trim(), kids[i + 1])); i++; }
      else out.push(k);
    }
    return out;
  }

  // A screen's shape: corners, edge blends where projectors overlap, and a mask picture for an odd-shaped wall.
  function shapeRows(sc) {
    const sh = sc.shape;
    const set = (change) => {
      const next = S().withSetup(settings, sc.id, { shape: S().cleanShape(Object.assign({}, sh, change)) });
      settings.screenSetup = next; saveSettingsPatch({ screenSetup: next });
      if (typeof applyOutputShapes === 'function') applyOutputShapes();
      readRoom(); render();
    };
    const rows = [];
    const pct = (v) => Math.round(v * 100);
    const each = Array.isArray(sh.corners);
    const cs = each ? sh.corners : [sh.radius, sh.radius, sh.radius, sh.radius];
    const cb = (t, i) => numBox(t, pct(cs[i]), { min: 0, max: 50, unit: '%', title: `${t} corner roundness, percent`, onChange: (v) => { const n = cs.slice(); n[i] = v / 100; set({ corners: n }); } });
    const eachBox = el('label', 'ts-field ss-toggle');
    const ec = el('input'); ec.type = 'checkbox'; ec.checked = each; ec.setAttribute('aria-label', 'Set each corner separately');
    ec.addEventListener('change', () => set(ec.checked ? { corners: cs.slice() } : { radius: Math.max(...cs), corners: null }));
    eachBox.append(el('span', 'ts-field-label', 'Each corner'), ec);
    if (each) rows.push(pair(eachBox), pair(cb('Top left', 0), cb('Top right', 1)), pair(cb('Bottom left', 3), cb('Bottom right', 2)));
    else rows.push(pair(numBox('Corners', pct(sh.radius), { min: 0, max: 50, unit: '%', title: 'Roundness of all four corners, percent', onChange: (v) => set({ radius: v / 100, corners: null }) })), pair(eachBox));

    const blend = (k, t) => numBox(t, Math.round(sh.blend[k] * 100), { min: 0, max: 50, unit: '%', title: `${t} edge blend, percent`, onChange: (v) => set({ blend: Object.assign({}, sh.blend, { [k]: v / 100 }) }) });
    const head = el('div', 'ts-props-section-label ss-sublabel', 'Edge blend');
    head.title = 'How far each edge fades where projectors overlap';
    rows.push(head, pair(blend('left', 'Left'), blend('right', 'Right')), pair(blend('top', 'Top'), blend('bottom', 'Bottom')));
    if (Object.values(sh.blend).some(v => v > 0)) {
      rows.push(pair(numBox('Gamma', sh.gamma, { min: 0.5, max: 4, step: 0.1, title: 'Raise it if the overlap looks dark, lower it if it looks bright', onChange: (v) => set({ gamma: v }) })));
    }
    const mask = el('select', 'ts-select'); mask.setAttribute('aria-label', 'Mask picture');
    mask.title = 'For an odd-shaped wall: white shows the picture, black or clear hides it';
    mask.appendChild(new Option('None', ''));
    mediaItems.filter(m => m.kind === 'image').forEach(m => mask.appendChild(new Option(m.name, m.url)));
    if (sh.mask && !mediaItems.some(m => m.url === sh.mask)) mask.appendChild(new Option('Missing picture', sh.mask));
    mask.value = sh.mask || '';
    mask.addEventListener('change', () => set({ mask: mask.value || null }));
    rows.push(prop('Mask', mask));
    return rows;
  }

  // What a canvas plays: the cue's background, nothing, or its own video or picture from the Media Bin.
  // With `leave`, the first choice is "Leave as it is" and picks null.
  function playsSelect(value, onPick, label, leave) {
    const sel = el('select', 'ts-select'); sel.setAttribute('aria-label', label);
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
    const box = el('div', 'ls-props ss-props');
    const c = canvas();
    if (!c) { box.appendChild(el('p', 'setting-hint', 'Pick a canvas.')); return box; }
    const name = el('input'); name.type = 'text'; name.value = c.name; name.maxLength = 40; name.setAttribute('aria-label', 'Canvas name');
    name.addEventListener('change', () => { const n = name.value.trim(); if (n && n !== c.name) editCanvas(c.id, { name: n }); });
    const del = button(confirmDelete ? 'Really delete?' : 'Delete canvas', 'ts-field-btn', () => { if (!confirmDelete) { confirmDelete = true; render(); return; } confirmDelete = false; deleteCanvas(c.id); });
    const px = (v, label, key) => numBox(label, v, { min: 16, max: 16384, unit: 'px', title: `${label === 'W' ? 'Width' : 'Height'} in pixels`, onChange: (n) => editCanvas(c.id, { [key]: n }) });
    box.appendChild(section('Canvas', prop('Name', name), pair(px(c.width, 'W', 'width'), px(c.height, 'H', 'height')), del));

    const members = onCanvas(c.id);
    const list = el('div', 'ss-checks ss-checks-one');
    screens.filter(sc => sc.kind !== 'stage').forEach(sc => {
      const r = el('label', 'ss-check');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!(sc.canvas && sc.canvas.id === c.id);
      cb.addEventListener('change', () => setScreenCanvas(sc.id, cb.checked ? c.id : null));
      r.append(cb, el('span', '', sc.name));
      list.appendChild(r);
    });
    const on = [canvasMap(c, members), list];
    if (members.length > 1) {
      on.push(button('Split equally', 'ts-field-btn', () => (c.overlap ? setOverlap(c, c.overlap) : saveCanvases(canvases(), S().split(settings.screenSetup, screens, c.id))), 'Each screen an equal part, left to right'));
      on.push(pair(numBox('Overlap', Math.round(c.overlap * 100), { min: 0, max: 50, unit: '%', title: 'Projectors that overlap: how much of a screen each pair shares. The shared edges fade so the light is even.', onChange: (v) => setOverlap(c, v / 100) })));
    }
    box.appendChild(section(`Screens on it (${members.length})`, ...on));

    const across = el('div', 'ts-prop-row ss-switchrow');
    across.title = 'Off: each screen shows its own media, as if on no canvas';
    across.append(el('span', 'ts-prop-label ss-grow', 'Across its screens'), window.KairoUI.toggle(c.spans, 'Across its screens', (v) => editCanvas(c.id, { spans: v })));
    const plays = playsSelect(playsValue(c), (change) => editCanvas(c.id, change), 'What this canvas plays');
        box.appendChild(section('Plays', prop('Plays', plays), across));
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

  // A deleted cue leaves no segment pointing at it (the server would call a cue that no longer exists).
  function unlinkSegments(id) {
    const list = typeof segmentList !== 'undefined' ? segmentList : [];
    list.filter(seg => seg.column === id).forEach(seg => {
      seg.column = null;
      fetch(`${SERVER}/api/segments/${encodeURIComponent(seg.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ column: null }) })
        .then(r => { if (!r.ok) throw new Error(String(r.status)); })
        .catch(kairoLogFailure('segment-column-clear-failed'));
    });
  }

  // Order of service: tick a segment and this cue comes up when that segment starts (the server does it, so Next and
  // Auto-Start do too). A segment starts one cue.
  function startsWith(c) {
    const box = el('div', 'ss-edit');
    const segs = (typeof segmentList !== 'undefined' ? segmentList : []).filter(x => x.included !== false).sort((a, b) => (a.order || 0) - (b.order || 0));
    if (!segs.length) return box;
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

  // The workspace draws at once from what is known; the display list, overlays and media library load behind it and it
  // redraws when they arrive (the media library alone can take seconds on a church's drive).
  async function open() {
    if (overlay) return;
    grid = G.gridFor(settings);
    colId = grid.columns[0] ? grid.columns[0].id : null; cellRow = null; note = ''; focus = 'screen';
    // The Looks list with its starters (a room that never opened the Director has none saved yet).
    if (window.KairoVideoLooks) { const before = (settings.directorLooks || []).length; window.KairoVideoLooks.load(); if ((settings.directorLooks || []).length !== before) window.KairoVideoDirector?.reloadLayouts?.(); }
    overlay = el('div', 'ls-overlay');
    overlay.appendChild(el('div', 'ls-panel'));
    overlay.setAttribute('role', 'region');
    overlay.setAttribute('aria-label', 'Screens');
    document.body.appendChild(overlay);
    document.querySelector('.main-layout')?.classList.add('hidden-el');
    document.getElementById('show-btn')?.classList.add('active');
    render();
    const mine = overlay;
    const settle = (p, fallback) => Promise.resolve(p).catch(() => fallback);
    const [, overlays, media] = await Promise.all([
      settle(typeof refreshDisplayStatus === 'function' ? refreshDisplayStatus() : null, null),   // the room is read from what is known if it fails
      settle(window.KairoOverlays && window.KairoOverlays.load ? window.KairoOverlays.load() : [], []),
      settle(typeof fetchAllMediaItemsForPicker === 'function' ? fetchAllMediaItemsForPicker() : [], []),
    ]);
    if (overlay !== mine) return;   // closed while loading
    overlayList = Array.isArray(overlays) ? overlays : [];
    mediaItems = (Array.isArray(media) ? media : []).filter(m => m && m.url && (m.kind === 'video' || m.kind === 'image'));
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
    .ss-scr.off { border-style: dashed; }
    .ss-scr.off .ss-tag { color: var(--text-3); }
    .ss-tag { position: absolute; left: 0; right: 0; top: 100%; padding-top: 6px; font-size: var(--fs-xs); color: var(--text-2); text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; }
    .ss-wall { border-radius: var(--radius-sm); outline: 1px dashed var(--border-md); outline-offset: 4px; }
    .ss-wall.sel { outline: 1px solid var(--text); }
    .ss-wall > .ss-scr { border-radius: 0; }
    .ss-scr.shaped { background: transparent; }
    .ss-wall > .ss-scr .ss-tag { top: auto; bottom: 6px; padding: 0; color: #fff; text-shadow: 0 1px 2px #000; }
    .ss-walltag { position: absolute; left: 50%; bottom: 100%; transform: translate(-50%, -8px); padding: 0 6px; border: 0; background: none; color: var(--text-2); font: inherit; font-size: var(--fs-xs); white-space: nowrap; cursor: pointer; }
    .ss-walltag:hover, .ss-wall.sel .ss-walltag { color: var(--text); }
    .ss-pic { background: #000; }
    .ss-scr.ss-live-up > .ss-pic.ss-air { display: none; }
    .ss-lookpic > .ss-sk { position: absolute; inset: 0; aspect-ratio: auto; border-radius: 0; }
    .ss-layer { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .ss-cues { flex: none; display: flex; flex-direction: column; gap: var(--space-2); max-height: 30%; min-height: 0; overflow: auto; }
    .ss-cues .setting-hint { margin: 0; }
    .ss-cue-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: var(--space-2); }
    .ss-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--border-md); }
    .ss-dot.on { background: var(--brand); }
    .ls-look.ss-suggest { justify-content: center; border: 1px dashed var(--border-md); color: var(--text-2); }
    .ls-look.ss-suggest:hover { color: var(--text); }
    /* The left column reads like the properties column: headings as its section titles, groups as its sub-labels. */
    .ss-col .ls-title, .ss-cues .ls-title { font-size: var(--fs-md); font-weight: 700; letter-spacing: 0; text-transform: none; color: var(--text); }
    .ss-group { padding: var(--space-2) 2px 2px; font-size: var(--fs-xs); font-weight: 700; color: var(--text-2); }
    .ss-dim { font-size: var(--fs-sm); color: var(--text-3); }
    .ss-nowrap { white-space: nowrap; }
    .ss-grow { flex: 1; min-width: 0; }
    .ss-check { display: flex; align-items: center; gap: var(--space-2); font-size: var(--fs-md); color: var(--text); cursor: pointer; }
    .ss-check .ss-dim { margin-left: auto; }
    .ss-checks { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-2) var(--space-3); }
    .ss-checks.ss-checks-one { grid-template-columns: 1fr; }
    .ss-switchrow { align-items: center; }
    .ss-props { padding: 0; }
    .ss-bar > .ls-seg { flex: none; }
    .ss-bar-right { flex: 1; display: flex; align-items: center; justify-content: flex-end; gap: var(--space-3); min-width: 0; }
    .ss-bar-right > .modal-btn { flex: none; white-space: nowrap; }
    .ss-look-btn { display: inline-flex; align-items: center; gap: var(--space-2); max-width: 220px; }
    .ss-look-btn::after { content: ''; width: 6px; height: 6px; border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg) translateY(-2px); opacity: .6; }
    .ss-look-cap { font-size: var(--fs-xs); font-weight: 700; color: var(--text-3); }
    .ss-look-now { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* Looks modal */
    .ss-looks { width: min(1100px, 96vw); max-height: 88vh; display: flex; flex-direction: column; }
    .ss-lk-title { display: flex; align-items: center; gap: var(--space-5); }
    .ss-lk-title h2 { margin: 0; font-size: var(--fs-lg); }
    .ss-lk-body { display: block; overflow: auto; }
    .ss-sk { position: relative; aspect-ratio: 16 / 9; border-radius: var(--radius-sm); background: var(--bg-input); overflow: hidden; display: flex; align-items: center; justify-content: center; }
    .ss-sk.keep { background: none; border: 1px dashed var(--border-md); }
    .ss-sk-note { font-size: var(--fs-xs); color: var(--text-3); }
    /* A sketch of a picture, not interface colour: media reads as a photo behind the words. */
    .ss-sk-media { position: absolute; inset: 0; background: linear-gradient(100deg, #6b4a32 0%, #4d6676 50%, #263f6a 100%); }
    .ss-sk-box { position: absolute; inset: 18% 12%; border-radius: 3px; background: rgba(0,0,0,.55); border: 1px solid rgba(255,255,255,.35); }
    .ss-lk-dots { display: flex; gap: 4px; }
    .ss-lk-dots i { width: 10px; height: 10px; border-radius: 2px; border: 1px solid var(--border-md); }
    .ss-lk-dots i { border-color: var(--layer-c, var(--border-md)); opacity: .55; }
    .ss-lk-dots i.on { background: var(--layer-c, var(--text)); border-color: var(--layer-c, var(--text)); opacity: 1; }
    .ss-lk-foot { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); min-width: 0; min-height: 20px; }
    .ss-lk-cell > .cs-select-wrapper { margin-top: auto; }   /* every screen's dropdown sits on one line, whatever is above it */
    .ss-lk-list { display: flex; flex-direction: column; gap: var(--space-5); }
    .ss-lk-headbtns { display: flex; gap: var(--space-2); align-items: center; }
    .ss-lk-card { display: flex; flex-direction: column; gap: var(--space-4); padding: var(--space-5); border: 1px solid var(--border); border-radius: var(--radius); background: var(--bg); }
    .ss-lk-card.on { border-color: var(--brand); }
    .ss-lk-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); }
    .ss-lk-nameinput { flex: 1; min-width: 0; max-width: 320px; font-size: var(--fs-base); font-weight: 700; }
    .ss-lk-live, .ss-lk-take { box-sizing: border-box; height: 32px; padding: 0 var(--space-4); display: inline-flex; align-items: center; justify-content: center; border-radius: var(--radius-sm); }
    .ss-lk-live { font-size: var(--fs-sm); font-weight: 700; color: var(--text); background: var(--brand); }
    .ss-lk-chips { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-2); }
    .ss-lk-headr { display: flex; align-items: center; gap: var(--space-3); flex: none; }
    .ss-lk-headr .cs-select-wrapper { flex: none; width: 220px; }
    .ss-lk-chip { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: var(--radius-sm); border: 1px solid var(--border-md); background: none; color: var(--text-3); font: inherit; font-size: var(--fs-sm); cursor: pointer; }
    .ss-lk-chip i { width: 10px; height: 10px; border-radius: 2px; border: 1px solid var(--layer-c, var(--border-md)); }
    .ss-lk-chip.on { color: var(--text); border-color: var(--layer-c, var(--border-md)); }
    .ss-lk-chip.on i { background: var(--layer-c, var(--text)); }
    .ss-lk-chip:disabled, .ss-lk-nameinput:disabled { opacity: .6; cursor: default; }
        .ss-lk-screens { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: var(--space-6) var(--space-5); padding-top: var(--space-4); border-top: 1px solid var(--border); }
    .ss-lk-cell { display: flex; flex-direction: column; gap: var(--space-2); min-width: 0; }
    .ss-lk-sname { margin-top: var(--space-1); font-size: var(--fs-md); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ss-lk-acts { display: flex; gap: var(--space-2); justify-content: flex-end; padding-top: var(--space-1); }
    .ss-lk-acts .ts-field-btn { flex: none; width: auto; padding: 0 var(--space-4); }
    .ss-lk-theme { font-size: var(--fs-xs); color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ss-sk-words { position: relative; z-index: 1; display: flex; flex-direction: column; align-items: center; gap: 4px; width: 100%; }
    .ss-sk-words i { display: block; height: 4px; border-radius: 2px; background: var(--text); width: 62%; }
    .ss-sk-words i + i { width: 44%; }
    .ss-sk-timer { z-index: 1; position: absolute; top: 5px; right: 6px; font-size: var(--fs-xs); font-weight: 700; color: var(--text); background: rgba(255,255,255,.14); border-radius: 3px; padding: 1px 4px; }
    .ss-sk-cam { z-index: 1; position: absolute; left: 6px; bottom: 5px; font-size: var(--fs-xs); font-weight: 700; color: var(--text-2); }
    .ss-props .ss-live-row .ts-field-label { color: var(--text); }
    .ss-props .ss-live-row .ts-field-label::before { content: ''; display: inline-block; width: 6px; height: 6px; margin-right: 6px; border-radius: 50%; background: var(--brand); vertical-align: middle; }
    .ss-props .ts-labeled-field > select, .ss-props .ts-labeled-field > input {
      flex: 1; min-width: 0; height: 30px; padding: 0 16px 0 4px; border: 0; border-radius: 0; outline: none;
      background-color: transparent; background-position: right 0 center; color: var(--text);
      font-size: 12px; font-weight: 700; font-family: inherit; text-overflow: ellipsis;
    }
    .ss-props .ts-labeled-field > input { padding-right: 0; }
    .ss-props .ts-labeled-field > .cs-select-wrapper { flex: 1; min-width: 0; position: static; }
    .ss-props .ts-labeled-field { position: relative; }
    .ss-props .ts-labeled-field .cs-select-trigger { height: 30px; padding: 0 0 0 4px; border: 0; background: transparent; }
    .ss-props .ts-labeled-field .cs-select-value { font-weight: 700; }
    .ss-props .ts-labeled-field .cs-select-dropdown { left: -1px; right: -1px; max-height: 280px; overflow-y: auto; }
    .ss-props .ts-labeled-field > .theme-pick.theme-pick { flex: 1; min-width: 0; height: 30px; display: flex; align-items: center; justify-content: flex-start; gap: var(--space-2); padding: 0 4px; border: 0; background: none; color: var(--text); font-size: 12px; font-weight: 700; }
    .ss-props .theme-pick > svg { flex: none; color: var(--text-2); }
    .ss-props .theme-pick > span:not([class]) { display: none; }
    .ss-props .theme-pick > .ts-theme-thumb { flex: none; }
    .ss-theme-name { color: var(--text); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ss-props .ts-field-row.ss-row { grid-template-columns: 1fr 1fr; }
    .ss-props .ts-prop-row input[type=range] { flex: 1; min-width: 0; }
    .ss-props .ss-pct { width: 32px; text-align: right; }
    .ss-props .ss-hint { padding: 0; margin: -6px 0 0; }
    .ss-props .ss-sublabel { padding: 4px 0 0; font-size: 11px; color: var(--text-2); }
    .ss-props .ts-field-btn { height: 30px; }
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
    .ls-looks > .ss-edit { padding: var(--space-2) 0 var(--space-3) var(--space-2); }
    .ss-warn { color: var(--text-2); }
  `;
  document.head.appendChild(style);

  window.KairoShow = { open, close, fireById, fireAt, fireByName, cueActions, layoutSent, isOpen: () => !!overlay };
})();
