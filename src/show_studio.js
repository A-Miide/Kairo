// KAIRO — the Screens tab, in two tabs: Room (the screens, set once) and Moods (how the room looks for a part of the
// service: it opens the mood window). The parts of the service and moving on are the order of service card and its editor
// (service_strip.js). Plan and UX rules: docs/SCREENS_MOODS_PLAN.md.
//
// A mood is stored as a cue (clip_grid_logic.js): a column of the old grid. Firing it puts its layers up on the
// screens, calls its lights look and plays its videos; a segment that names it fires it on the server. Until
// "Moods are my Director looks" is on, the Director's looks are untouched.
'use strict';
(function () {
  const G = window.KairoClipGridLogic;
  const { el } = window.KairoUI;
  let overlay = null;
  let grid = null;
  // The mood that is up, kept in settings.moodUp as { id, before, bare }: `before` is what each screen and canvas it gave a picture had, for
  // when it is turned off. One whose background was cleared (Clear All, or Kairo opened again) and that holds nothing else is not up;
  // one that still has its picture on a screen is.
  function upId() {
    const id = (settings.moodUp || {}).id, c = id && cues().columns.find(x => x.id === id);
    if (!c) return null;
    const playing = [clipState].concat(Object.values(clipHeld)).some(x => Object.values(x).some(Boolean));
    const plan = G.columnPlan(c);
    return plan.clips.background && !playing && !Object.keys(settings.layersBefore || {}).length && !stillShown(plan) ? null : id;
  }
  // The screens there are; the ones a mood reaches; and the displays set up as a stage monitor, which keep what they have.
  const allScreens = () => S().fromSettings(settings, [], typeof PRIMARY_DISPLAY !== 'undefined' ? PRIMARY_DISPLAY : null);
  const audience = () => allScreens().filter(x => x.kind !== 'stage');
  const keptStages = () => allScreens().filter(x => x.kind === 'stage' && !x.monitor).map(x => x.id);
  // A screen or canvas still has the picture this mood gave it by name. One removed from the room has none.
  function stillShown(plan) {
    const setup = S().cleanSetup(settings.screenSetup), same = (now, said) => !!(now && said && typeof said === 'object' && now.src === said.src);
    return Object.entries(plan.screens).some(([id, r]) => same((setup[id] || {}).media, r.media) && allScreens().some(x => x.id === id))
      || canvases().some(cv => same(cv.media, (plan.canvases[cv.id] || {}).media));
  }
  let overlayList = [];   // the overlays the app has, for the Overlay row
  let mediaItems = [];    // the Media Bin's videos and pictures, for the Background and Motion rows
  let clipState = {};     // the clip rows the screens show now: row → clip, or null once cleared
  let clipHeld = {};      // screens a mood left as they are: id → the clip rows they had
  let screenId = null;    // the screen picked in the room list
  const several = new Set();   // two or more screens picked together (a box dragged round them, Shift, Command or Ctrl)
  let tab = 'room';       // 'room': look and style. 'stage': Stage setup, where each screen and LED piece stands
  let feedOn = false;     // Stage setup shows the picked LED wall's feed instead of the stage
  let numbersOn = false;  // every LED piece is lit with its number
  let scan = null;        // the photo being set up, over Stage setup's middle (photoPage)
  let focus = 'screen';   // what the right panel is about: the picked 'screen', 'several' screens, a canvas…
  let screens = [];       // the room: every screen, read from the outputs (screens_logic.js)

  const button = (label, cls, fn, title) => { const b = el('button', cls, label); b.type = 'button'; if (title) b.title = title; b.addEventListener('click', fn); return b; };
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
  // The saved moods changed from outside this page (a linked PC, link.js): shown, never an undo step and never put up.
  function moodsArrived() {
    const take = () => {
      grid = G.gridFor(settings);
      if (mine()) { saveSettingsPatch({ directorLooks: (settings.directorLooks = G.mirrorLayouts(grid)) }); window.KairoVideoDirector?.reloadLayouts(); }
    };
    if (!overlay) { take(); return; }
    history.aside(take);
    render(); window.KairoMoodWindow?.redraw(); window.KairoMoodEditor?.redraw();
  }

  // ── Undo (undo_steps.js): every setting changed while Screens is open, from any of its panels ──
  // A burst of saves is one step. What goes live on its own (a mood put up, a screen switched on) is not a step, and a
  // step never brings back a picture that a mood has replaced since.
  const UNDO_KEYS = ['clipGrid', 'clipGridOn', 'directorLooks', 'screenSetup', 'screenStyles', 'screenCanvases', 'screenGroups', 'screenLayouts', 'outputLayers', 'outputThemes',
    'outputFit', 'outputKeying', 'outputTextOnly', 'outputResolutions', 'monitorLooks', 'primaryDisplayName', 'extraDisplays', 'ndiOutputs', 'syphonOutputs', 'decklinkOutputs'];
  const SENDERS = ['ndiOutputs', 'syphonOutputs', 'decklinkOutputs'];
  const history = (() => {
    const U = window.KairoUndoSteps;
    const segs = () => (typeof segmentList !== 'undefined' ? segmentList : []);
    const read = () => U.copy(Object.assign(Object.fromEntries(UNDO_KEYS.map(k => [k, settings[k]])), { parts: Object.fromEntries(segs().map(x => [x.id, { column: x.column || null, light: x.light || null }])) }));
    const live = (c) => c.path.includes('media') || c.path.includes('followsMain') || (c.path[0] === 'screenCanvases' && c.path.length === 1);
    function keep(all) {
      const step = all.filter(c => !(SENDERS.includes(c.path[0]) && c.path[2] === 'enabled') && !(c.path[0] === 'parts' && c.path.length === 2 && (c.from === undefined || c.to === undefined)));
      // A sender added or removed starts and stops a stream, which undo does not do.
      return step.some(c => SENDERS.includes(c.path[0]) && c.path.length < 3) ? [] : step;
    }
    // Saved, put on the outputs, and the parts of the service given their moods back.
    function write(next, was) {
      // The mood that is up goes with the step: taken down first, or its background would stay with nothing to turn it off.
      const on = settings.moodUp;
      let again = false;
      if (upId() && !G.gridFor(Object.assign({}, settings, { clipGrid: next.clipGrid })).columns.some(c => c.id === on.id)) { putBack(); again = partsAgain(on); }
      const patch = {};
      UNDO_KEYS.forEach(k => { if (JSON.stringify(was[k]) !== JSON.stringify(next[k])) { settings[k] = next[k]; patch[k] = next[k] === undefined ? null : next[k]; } });
      (was.extraDisplays || []).filter(d => !(next.extraDisplays || []).some(x => x.id === d.id)).forEach(d => { if (typeof closeDisplayWindow === 'function') closeDisplayWindow(`kairo-${d.id}`); });
      if (Object.keys(patch).length) saveSettingsPatch(patch);
      segs().filter(x => next.parts[x.id] && JSON.stringify(next.parts[x.id]) !== JSON.stringify(was.parts[x.id])).forEach(x => savePart(x, next.parts[x.id], 'The part of the service wasn’t saved.'));
      const fired = () => grid.columns.find(c => c.id === upId()), before = fired();
      grid = G.gridFor(settings);
      if (patch.directorLooks) window.KairoVideoDirector?.reloadLayouts();
      [applyOutputThemes, applyOutputLayers, applyOutputModes, applyOutputKeying, applyOutputFit, applyMonitorLooks, applyOutputShapes, applyOutputCanvases].forEach(fn => fn());
      if (again) serviceOn(on);
      const up = fired(), plays = (c) => JSON.stringify([(c.cells.background || {}).path, (c.cells.background || {}).kind, c.screens, c.canvases, c.every]);
      if (!up || !before) return;
      if (plays(up) !== plays(before)) holdEdit(up.id);   // other pictures: they wait for Save, as the edit did
      else if (JSON.stringify([up.colors, up.cells]) !== JSON.stringify([before.colors, before.cells])) recolour(up);
    }
    function changed(moved) {
      if (moved) {
        if (document.activeElement && overlay.contains(document.activeElement)) document.activeElement.blur();
      }
      render();
      if (moved) { window.KairoMoodEditor?.redraw(); window.KairoMoodWindow?.redraw(); }
    }
    const steps = U.track({ read, write, keep, changed });
    let stop = null;
    return Object.assign({}, steps, {
      start() { steps.start(); stop = onSettingsChange((d) => { if (d.reason === 'saved' && d.keys.some(k => UNDO_KEYS.includes(k))) steps.touched(); }); },
      end() { steps.end(); if (stop) stop(); stop = null; },
      aside: (fn) => steps.aside(fn, live),
    });
  })();
  window.KairoUI.undoKeys(() => !!overlay, history);

  // Firing: layers through the Director's Look, then the lights look. What cannot happen is said in one line.
  // The clip rows go to every output page; the whole current state is sent each time, so a window that opens later gets it all.
  // Each new video carries the time it started, so the screens of a canvas hold it in step.
  // `leave`: the screens that keep the clips they have; the rest follow.
  function sendClips(changes, leave) {
    const at = Date.now();
    clipHeld = Object.fromEntries(leave.map(id => [id, clipHeld[id] || Object.assign({}, clipState)]));
    Object.keys(changes).forEach(k => { const v = changes[k]; clipState[k] = v && v.kind === 'file' ? Object.assign({}, v, { at }) : v; });
    postClips();
  }
  // Clear everything took the clips off every screen (server clear_layer): a later mood starts from none.
  function clipsCleared() { clipState = {}; clipHeld = {}; lentBack(); moodGone = null; paintPreviewEmpty(); }
  // What the screens are showing, told by the server when this window opens: a mood put up before it opened is still up.
  function clipsNow(clips) {
    if (Object.keys(clipState).length) return;
    const { '*': all, ...held } = clips || {};
    clipState = Object.assign({}, all);
    clipHeld = held;
    if (moodGone && !settings.moodUp && Object.values(clipState).some(Boolean)) {   // it was up all along: only this window opened again
      keepMoodUp(moodGone);
      if (moodGone.paused) keepServiceMoods(false);
      const back = Object.fromEntries(Object.entries(lent).filter(([k, v]) => v && JSON.stringify(v) !== JSON.stringify(settings[k])));   // the screens it borrowed are its again
      if (Object.keys(back).length) { Object.assign(settings, back); saveSettingsPatch(back); if (typeof applyOutputCanvases === 'function') applyOutputCanvases(); }
      moodGone = null;
    }
    noteBare();
    paintPreviewEmpty();
  }
  // A mood on every screen borrows the ones with a background of their own. Once no mood's background is up (Clear All, or
  // Kairo opened again) they have their own back. A picture a mood gave one screen by name stays, as it does on Clear All.
  function lentBack() {
    if (Object.values(clipState).some(Boolean)) return;
    const ids = audience().map(x => x.id);
    const playing = S().withPicture(settings);
    const was = { screenSetup: settings.screenSetup, screenCanvases: settings.screenCanvases };
    history.aside(() => bringOwnBack(ids, playing));
    if (settings.moodUp && !upId()) { moodGone = settings.moodUp; lent = was; keepMoodUp(null); partsAgain(moodGone); } else noteBare();
  }
  // The screens read this too: words put in place over a mood's background go back to the theme's layout once it is gone
  // (screens_logic.js hasBackground).
  let moodGone = null, lent = null;   // and the screens as they were with it up
  function keepMoodUp(up) {
    settings.moodUp = up;
    saveSettingsPatch({ moodUp: up });
    if (typeof applyOutputStyles === 'function') applyOutputStyles();
  }
  // Whether a background plays behind the words on one screen, its own or a mood's: the big preview, which shows that screen's
  // page, is not "Nothing on screen" then.
  function clipsPlaying(id) {
    // What the screens were sent, not a style change still waiting for Save.
    const own = outputCanvasMap(typeof sentSettings === 'function' ? sentSettings() : settings)[id];
    if (own && (own.media || own.empty)) return !!own.media;
    return Object.values(clipHeld[id] || clipState).some(Boolean);
  }
  // The background every screen follows, as this one has it: a screen the mood left alone keeps what it had. Null: none.
  function backgroundOn(id) {
    const bg = (clipHeld[id] || clipState).background;
    return bg && bg.src ? bg : null;
  }
  // The screens with none, whatever mood is up: words on them stay where the theme has them (screens_logic.js hasBackground).
  function bareNow() {
    const setup = S().cleanSetup(settings.screenSetup);
    const ids = audience().map(x => x.id);
    return ids.filter((id) => { const cv = S().mediaCanvas(canvases(), setup[id] || {}); return !backgroundOn(id) || (cv && !cv.followsMain); });
  }
  // Noted again when the backgrounds changed under the mood that is up.
  function noteBare() {
    if (!upId()) return;
    const bare = bareNow();
    if (JSON.stringify(bare) !== JSON.stringify(settings.moodUp.bare)) keepMoodUp(Object.assign({}, settings.moodUp, { bare }));
  }
  // The mood that is up and the picture it has put on a screen ({ screen }) or a canvas ({ canvas, members }): { name, media }, or null.
  function fromMood({ screen, canvas, members }) {
    const c = cues().columns.find(x => x.id === upId()), plan = c && G.columnPlan(c);
    if (!plan) return null;
    const row = canvas ? S().canvasPlay(plan, canvas.id, members) : S().moodRow(plan, screen, across());
    if (!row) return null;
    const main = canvas ? (canvas.followsMain ? backgroundOn(members[0]) : null) : backgroundOn(screen);
    const mine = canvas ? canvas.media : (S().cleanSetup(settings.screenSetup)[screen] || {}).media;
    const media = window.KairoMoodLogic.pictureFromMood(row.media, mine, main, plan.clips.background);
    return media ? { name: c.name, media, off: () => leaveMood(c.id, canvas ? [{ id: members[0], one: canvas, members }].concat(members.filter(id => !across()[id]).map(id => ({ id }))) : [{ id: screen }]) } : null;
  }
  // The mood that is up taken off one screen or canvas: as unticked in Moods, at once. The mood stays on the others.
  function leaveMood(mid, targets) {
    const c = grid.columns.find(x => x.id === mid);
    if (!c) return;
    const next = Object.assign({}, c, window.KairoMoodLogic.setParts(c, targets, 'leave', across()));
    grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === mid ? next : x)) }));
    persist();
    history.aside(() => showEdited(grid.columns.find(x => x.id === mid), targets.flatMap(t => [t.id].concat(t.members || []))));   // only these: other changes still wait for Save
    render(); window.KairoMoodEditor?.redraw();
  }
  // One at a time, in order: a mood going down and the next going up are two of these, and the last must land last.
  let clipsSent = Promise.resolve();
  function postClips() {
    paintPreviewEmpty();
    const body = JSON.stringify({ clips: Object.assign({}, clipHeld, { '*': clipState }) });
    clipsSent = clipsSent.then(() => fetch(`${SERVER}/api/look/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(5000) }))
      .then(r => { if (!r.ok) throw new Error(String(r.status)); })
      .catch((err) => { kairoLogFailure('show-clips-failed')(err); window.kairoProblem?.('The clips did not reach the screens.', 'show-clips'); });
  }
  // Test patterns: one per screen, never saved, and taken down when the tab closes so none is left on a live screen.
  const patternState = {};
  function sendPatterns() {
    return fetch(`${SERVER}/api/look/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true, body: JSON.stringify({ patterns: patternState }) })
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
  window.addEventListener('pagehide', clearPatterns);   // the app's page reloaded or closed with one still up
  function fireMidi(id, msgs) {
    const cue = (Array.isArray(settings.midiCues) ? settings.midiCues : []).find(x => x.id === id);
    if (!cue) msgs.push('The MIDI cue this one sends no longer exists.');
    else if (!settings.midiOutput || !window.KairoMidiOut) msgs.push('MIDI out is not set up: Settings → MIDI.');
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
  // What an older Kairo's mood switched on a screen goes back (mood_logic.js layersBack).
  function layersHome(sc) {
    const before = Object.assign({}, settings.layersBefore);
    if (!before[sc.id]) return;
    Object.entries(window.KairoMoodLogic.layersBack(sc.shows.layers, before[sc.id])).forEach(([k, on]) => setOutputLayer(sc.id, k, on));
    delete before[sc.id];
    settings.layersBefore = before;
    saveSettingsPatch({ layersBefore: before });
  }
  function applyScreenLayers(screens, msgs) {
    const list = S() ? S().fromSettings(settings, typeof cachedScreens !== 'undefined' ? cachedScreens : [], typeof PRIMARY_DISPLAY !== 'undefined' ? PRIMARY_DISPLAY : null) : [];
    Object.keys(screens).forEach((id) => {
      const sc = list.find(x => x.id === id);
      if (sc) layersHome(sc);
    });
    // A screen on a canvas shows the canvas's picture (fire puts it there), not one of its own.
    const setupNow = S().cleanSetup(settings.screenSetup);
    const onOne = Object.values(S().canvasMembers(settings, list.map(x => x.id))).flat().filter(id => !setupNow[id].media);   // one with its own shows that, so the mood's replaces it
    const own = Object.keys(screens).filter(id => screens[id].media !== undefined && list.some(x => x.id === id) && !onOne.includes(id));
    if (own.length) {
      let setup = settings.screenSetup;
      own.forEach((id) => {
        const m = screens[id].media;
        setup = S().withSetup({ screenSetup: setup }, id, { media: m === 'main' ? null : Object.assign({}, m, { loop: true, at: Date.now() }) });
      });
      settings.screenSetup = setup;
      saveSettingsPatch({ screenSetup: setup });
      if (typeof applyOutputCanvases === 'function') applyOutputCanvases();
    }
  }

  // ── The service: each part of the order of service says what the screens and lights do when it starts ──
  // A part's backgrounds are kept in a mood (a cue, clip_grid_logic.js) that its segment calls (segment.column), and its lights
  // look on the segment itself (segment.light), so the server, Next and Auto-Start all put them up.
  const tableSegments = () => (typeof segmentList !== 'undefined' ? segmentList : []).filter(x => x.included !== false).sort((a, b) => (a.order || 0) - (b.order || 0));
  const cueOf = (seg) => (seg && seg.column ? grid.columns.find(x => x.id === seg.column) : null) || null;
  // The list is read again from the server now and then: the part is changed as it stands now, found by its id.
  async function savePart(picked, want, said) {
    const now = () => tableSegments().find(x => x.id === picked.id) || picked;
    const was = Object.fromEntries(Object.keys(want).map(k => [k, now()[k]]));
    Object.assign(now(), want);
    history.touched();
    render();
    try {
      const r = await fetch(`${SERVER}/api/segments/${encodeURIComponent(picked.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(want) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      Object.assign(now(), want);
      return true;
    } catch (err) { Object.assign(now(), was); kairoLogFailure('segment-column-save-failed')(err); window.kairoProblem?.(said, 'show-segment'); render(); return false; }
  }
  const setPartMood = (seg, id) => savePart(seg, { column: id }, 'The part’s mood wasn’t saved.');
  // A new mood named after the part, given to it; `from`: the mood it starts as a copy of.
  async function moodForPart(seg, from) {
    const taken = (n) => grid.columns.some(x => x.name.toLowerCase() === n.toLowerCase());
    let name = seg.name;
    for (let n = 2; taken(name); n++) name = `${seg.name} ${n}`;
    const next = G.newColumn(grid, name);
    if (next === grid) { window.kairoProblem?.('There is no room for more moods. Delete one first.', 'show-moods-full'); return null; }
    const c = next.columns[next.columns.length - 1];
    // A MIDI note starts one mood, so the copy doesn't take it.
    setGrid(from ? G.normalize(Object.assign({}, next, { columns: next.columns.map(x => (x.id === c.id ? Object.assign({}, from, { id: c.id, name: c.name, midiTrigger: null }) : x)) })) : next);
    return (await setPartMood(seg, c.id)) ? cueOf(Object.assign({}, seg, { column: c.id })) : null;
  }
  // The picks beside the files. `every`: the mood covers every screen, so one with nothing of its own takes that picture.
  function backgroundChoices(type, every) {
    if (type === 'every') return [['No change', undefined], ['Theme’s background', 'none']];
    return (every ? [['Same as every screen', undefined]] : [['No change', undefined], ['Same as main', 'main']]).concat(type === 'canvas' ? [['Nothing', 'none']] : []);
  }
  // The background chosen by hand for a screen or canvas (Room → Style this screen).
  const chosenFor = (id) => (S().cleanScreenStyles(settings.screenStyles)[id] || {}).media || null;
  const mediaName = (m) => String((m && m.name) || 'Media').replace(/^\d{10,}-[0-9a-f]{6,}-/i, '');
  function thumbOf(media, cls) {
    const box = el('span', cls);
    if (!media || typeof media !== 'object') return box;
    const MC = window.KairoMoodColors, wears = MC.ownColors(media.src || media.url);
    if (wears) {
      box.appendChild(MC.stillImg(media.src || media.url, MC.cleanTint(media.tint) || wears));
      return box;
    }
    const video = media.kind === 'file' || media.kind === 'video';
    const n = el(video ? 'video' : 'img');
    const url = media.src || media.url;
    const src = typeof authedMediaUrl === 'function' ? authedMediaUrl(url) : url;
    if (video) { const still = window.KairoVideoCopies.still(url); if (still) n.poster = still; n.muted = true; n.preload = 'metadata'; n.playsInline = true; n.src = `${src}#t=0.5`; } else n.src = src;
    box.appendChild(n);
    return box;
  }
  // One row in a side panel, and a window with search for the choosing: it holds however many files there are.
  // A background choice: a preview of the picture or video, its name, and Choose. With no file picked, the preview is an
  // empty tile that says what it does. The × on a file clears it: back to the first of `choices`, what there is without one.
  // `said$.shared`: the file is the one every screen has, so there is none of its own to clear.
  const emptyText = (type, every, own) => (type === 'every' ? { none: 'Each screen’s theme background' } : every ? { keep: 'Same as every screen' } : own ? { keep: `Its own: ${mediaName(own)}` } : {});
  // `said$.mood`: the name of the mood that put the file there, said on the picture.
  function mediaRow(current, choices, take, said$) {
    const file = !!current && typeof current === 'object', onClick = () => openMediaPicker(choices, take);
    const wrap = el('div', 'ss-media');
    const tile = button('', 'ss-media-tile' + (file ? '' : ' empty'), onClick, 'Choose a video or picture');
    if (file) tile.appendChild(thumbOf(current, 'ss-media-thumb'));
    else tile.appendChild(el('span', '', 'Choose a video or picture'));
    const said = current === undefined ? (said$ || {}).keep || 'No change' : current === 'none' ? (said$ || {}).none || 'No background' : !current || current === 'main' ? 'Same as the main screen' : mediaName(current);
    const line = el('div', 'ss-media-line');
    line.append(el('span', 'ss-media-name', said), button(file ? 'Change' : 'Choose', 'ts-field-btn', onClick));
    const frame = el('div', 'ss-media-frame');
    frame.appendChild(tile);
    if ((said$ || {}).mood) frame.appendChild(el('span', 'ss-media-mood', `From ${said$.mood}`));
    const off = (said$ || {}).off;
    if (file && (off || !(said$ || {}).shared)) {
      const clears = off ? `Take ${said$.mood}’s background off here` : (said$ || {}).clears || 'Clear the background';
      const x = button('×', 'ss-media-clear', () => (off ? off() : take(choices[0][1])), clears);
      x.setAttribute('aria-label', clears);
      frame.appendChild(x);
    }
    wrap.append(frame, line);
    return wrap;
  }
  // The Media Bin and its folders, drawn as the home screen's Media panel draws them (service_media_bin.js): a folder
  // menu, a search, and the same cards. `choices` are the picks that are not a file (Keep, Same as main), as buttons.
  function openMediaPicker(choices, onPick, current) {
    const prev = document.activeElement;
    const modal = el('div', 'modal ss-looks-modal');
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', 'Choose a video or picture');
    const box = el('div', 'modal-content ss-looks ss-picker');
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    function close() { modal.remove(); document.removeEventListener('keydown', onKey, true); if (prev && prev.isConnected) prev.focus({ preventScroll: true }); }
    const pick = (v) => {
      close();
      onPick(v);
      if (v && v.kind === 'file') window.KairoBackgroundDownloads?.want(v.src);   // one not downloaded yet comes down now
      // Its lighter copies are made now, so nothing is left to make during the service.
      if (v && v.kind === 'file') window.KairoVideoCopies.warm(v.src, screens.filter(x => x.size).map(x => Math.max(x.size.width, x.size.height)));
    };
    const head = el('div', 'modal-header');
    const titles = el('div', 'ss-lk-title'); titles.append(el('h2', '', 'Video or picture'));
    head.appendChild(titles);
    const bar = el('div', 'media-bin-header ss-picker-bar');
    const folder = el('select', 'media-bin-folder'); folder.setAttribute('aria-label', 'Folder'); folder.title = 'Show one folder';
    const search = el('input', 'setting-input ss-picker-search'); search.type = 'search'; search.placeholder = 'Search'; search.setAttribute('aria-label', 'Search your media');
    // Add from the computer into the folder shown (the Media Bin when All media is shown), or link a whole folder.
    const fileIn = el('input'); fileIn.type = 'file'; fileIn.accept = 'image/*,video/*'; fileIn.multiple = true; fileIn.hidden = true;
    const addFiles = button('Add files', 'modal-btn secondary', () => fileIn.click(), 'Add pictures or videos from this computer');
    const addFolder = button('Add folder', 'modal-btn secondary', async (e) => {
      if (typeof pickMediaFolder === 'function') { await pickMediaFolder(e.currentTarget); load(); }
    }, 'Link a folder: what is in it shows up here and stays up to date');
    fileIn.addEventListener('change', () => { upload(fileIn.files); fileIn.value = ''; });
    bar.append(folder, addFiles, addFolder, fileIn, search);
    const grid$ = el('div', 'media-bin-strip ss-picker-grid');
    grid$.addEventListener('dragover', (e) => { e.preventDefault(); grid$.classList.add('ss-drop'); });
    grid$.addEventListener('dragleave', () => grid$.classList.remove('ss-drop'));
    grid$.addEventListener('drop', (e) => { e.preventDefault(); grid$.classList.remove('ss-drop'); upload(e.dataTransfer && e.dataTransfer.files); });
    async function upload(files) {
      const list = Array.from(files || []).filter(f => /^(image|video)\//.test(f.type));
      if (!list.length || typeof fileToBase64 !== 'function') return;
      const into = folder.value && !['all', 'kairo'].includes(folder.value) ? folder.value : null;
      const url = into ? `${SERVER}/api/media/folders/${encodeURIComponent(into)}/upload` : `${SERVER}/api/media/bin/upload`;
      grid$.replaceChildren(el('div', 'svc-empty', list.length === 1 ? 'Adding it…' : `Adding ${list.length} files…`));
      for (const f of list) {
        try {
          const r = await fetchWithTimeout(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: f.name, dataBase64: await fileToBase64(f) }) }, typeof MEDIA_UPLOAD_TIMEOUT_MS !== 'undefined' ? MEDIA_UPLOAD_TIMEOUT_MS : 120000);
          if (!r.ok) throw new Error(String(r.status));
        } catch (err) { if (typeof toast === 'function') toast(`${f.name} wasn’t added.`, 'error'); kairoLogFailure('picker-upload-failed')(err); }
      }
      if (typeof refreshMediaBinIfVisible === 'function') refreshMediaBinIfVisible();
      load();
    }
    grid$.appendChild(el('div', 'svc-empty', 'Loading your media…'));
    let items = [];
    const nameOf = (it) => (typeof mediaLabel === 'function' ? mediaLabel(it) : mediaName(it));
    const draw = () => {
      const q = search.value.trim().toLowerCase();
      const shown = items.filter(it => (folder.value === 'all' || it.binSource === folder.value) && nameOf(it).toLowerCase().includes(q));
      grid$.replaceChildren();
      window.KairoBackgroundDownloads?.showAllIn(bar, folder.value === 'kairo', search);
      shown.forEach(it => {
        const wears = window.KairoMoodColors.ownColors(it.url);   // one that comes with Kairo, in its colours
        const card = button('', 'media-card' + (current && current.src === it.url ? ' ss-picked' : ''), () => pick(Object.assign({ kind: it.kind === 'video' ? 'file' : 'picture', src: it.url, name: nameOf(it) }, wears && { tint: wears })), nameOf(it));
        if (wears) { const n = el('img', 'media-poster'); n.alt = ''; window.KairoMoodColors.stillIn(it.url, wears).then(url => { if (url) n.src = url; }); card.appendChild(n); }
        else card.appendChild(typeof buildMediaThumb === 'function' ? buildMediaThumb(it) : thumbOf({ kind: it.kind, src: it.url }, ''));
        if (it.kind === 'video') card.appendChild(el('span', 'media-card-badge', 'VIDEO'));
        card.appendChild(el('div', 'media-card-label', nameOf(it)));
        card.dataset.url = it.url;
        window.KairoBackgroundDownloads?.decorate(card, it);
        grid$.appendChild(card);
      });
      if (!shown.length) grid$.appendChild(el('div', 'svc-empty', items.length ? 'Nothing here matches.' : 'No media yet. Add files, add a folder, or drop files here.'));
    };
    folder.addEventListener('change', draw);
    search.addEventListener('input', draw);
    const foot = el('div', 'modal-footer ss-picker-foot');
    const other = el('div', 'ss-picker-other');
    choices.forEach(([label, value]) => other.appendChild(button(label, 'modal-btn secondary', () => pick(value))));
    foot.append(other, button('Cancel', 'modal-btn secondary', close));
    box.append(head, bar, grid$, foot);
    const shade = el('div', 'modal-overlay'); shade.addEventListener('mousedown', close);
    modal.append(shade, box);
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(modal);
    // Every linked folder is offered, empty ones too, so files can be added into them.
    async function load() {
      const keep = folder.value || 'all';
      const [list, linked, own] = await Promise.all([
        (typeof fetchAllMediaItemsForBin === 'function' ? fetchAllMediaItemsForBin() : Promise.resolve([])).catch(() => []),
        fetchWithTimeout(`${SERVER}/api/media/folders`).then(r => r.json()).then(d => d.folders || []).catch(() => []),
        typeof fetchKairoBackgrounds === 'function' ? fetchKairoBackgrounds() : Promise.resolve([]),
      ]);
      if (!modal.isConnected) return;
      const mine = (kind) => (list || []).filter(it => it && it.url && it.kind === kind);
      items = [...mine('image'), ...mine('video'), ...own];
      const folders = new Map(linked.map(f => [f.id, f.name || 'Folder']));
      items.forEach(it => { if (it.binSource && it.binSource !== 'bin' && it.binSource !== 'kairo' && !folders.has(it.binSource)) folders.set(it.binSource, it.binSourceName || 'Folder'); });
      folder.replaceChildren();
      [['all', 'All media'], ...(own.length ? [['kairo', 'Kairo backgrounds']] : []), ...folders].forEach(([v, l]) => folder.appendChild(new Option(l, v)));
      folder.value = [...folder.options].some(o => o.value === keep) ? keep : 'all';
      window.KairoUI?.ownSelects?.(bar);
      draw();
    }
    load();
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
  function setScreenPreset(sc, layoutId, preset) {
    const next = S().withPreset(settings.screenLayouts, layoutId, sc, preset);
    settings.screenLayouts = next;
    saveSettingsPatch({ screenLayouts: next });
    render();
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
  function fire(c, layersOnly, layersDone) { if (c) history.aside(() => putUp(c, layersOnly, layersDone)); }
  function putUp(c, layersOnly, layersDone) {
    const msgs = [];
    const plan = G.columnPlan(c);
    // One of the operator's own moods, however it was called: the order of service's moods wait while it is up (`paused`, and go on
    // after it), and the mood before it leaves nothing behind.
    const inService = (id) => tableSegments().some(x => x.column === id), up = upId();
    const own = !layersOnly && !inService(c.id);
    // With the service's moods on: the part's mood it takes the place of, to come back after it, or true.
    const paused = own && (settings.serviceMoods !== false ? (up && inService(up) ? up : true) : (settings.moodUp || {}).paused);
    if (!own) partsAgain(settings.moodUp);   // a part's mood in the place of one of the operator's own
    if (own) {
      keepServiceMoods(false);
      if (!plan.clips.background && upId() && upId() !== c.id) putBack();
    }
    const ids = audience().map(x => x.id);
    const rows = S().moodRows(plan, ids, S().acrossMap(settings, ids));
    const before = pictureBefore(c, plan, ids, rows);
    if (Object.keys(plan.clips).length) sendClips(plan.clips, (plan.every ? ids.filter(id => !rows[id]) : []).concat(keptStages()));
    // Words and the theme reach every screen from here, Director mode or not. Only the camera needs the Director.
    const d = window.KairoVideoDirector;
    const director = !!(d && d.isShown && d.isShown());
    const onFile = (settings.directorLooks || []).some(l => l && l.id === c.id);
    const camera = plan.patch.videoId !== undefined;
    if (layersDone) { /* the Director has just put this cue's Look up */ }
    else if (director && onFile) { firing = true; try { d.useLayout(c.id); } finally { firing = false; } }
    else if (camera) msgs.push(director ? 'The camera in this mood goes up once moods are your Director looks.' : 'Turn on Director mode for the camera in this mood.');
    if (Object.keys(plan.patch.layers).length || c.themeId) roomApply(c.id, plan.patch.layers, c.themeId ? c.themeId : undefined);
    const plays = {};
    Object.entries(S().canvasMembers(settings, ids)).forEach(([cid, members]) => { const p = S().canvasPlay(plan, cid, members); if (p) plays[cid] = p; });
    if (Object.keys(plays).length) applyCanvasPlays(plays);
    bringOwnBack(ids, Object.keys(rows).filter(id => rows[id].media !== undefined).concat(Object.keys(plays)));   // before the styles below: they go with the picture that is up
    if (Object.keys(rows).length) applyScreenLayers(rows, msgs);
    if (plan.skipped.length) msgs.push('Some clips cannot play yet.');
    if (!layersOnly && (c.colors || c.light)) window.KairoLighting?.colors(G.lightColors(c));
    if (!layersOnly && c.light && window.KairoLighting) {
      const L = lights();
      if (L && !(L.scenes || []).some(x => x.id === c.light)) msgs.push('The lights look this mood uses no longer exists.');
      else window.KairoLighting.go(c.light);
    }
    // The cue's sound goes from here whoever fired it (the tab, a segment, OSC, a macro). When a segment starts the cue the server
    // already called the lights and sent the MIDI, so a window that is open does not send it twice.
    if (plan.midiCue && !layersOnly) fireMidi(plan.midiCue, msgs);
    if (plan.sound) fireSound(plan.sound, msgs);
    settings.moodUp = Object.assign({ id: c.id, before, bare: bareNow() }, paused ? { paused } : {});
    settings.moodLast = c.id;
    saveSettingsPatch({ moodUp: settings.moodUp, moodLast: c.id });
    applyOutputStyles();   // words put in place over a background are there again
    // A change held for the mood that was up belongs to a mood that is no longer on the screens.
    window.KairoLiveEdit.drop('mood', k => k === `mood:${c.id}`);
    // What could not happen is said where the operator is, however the mood was fired (the window, a segment, a MIDI note, OSC, a macro).
    if (msgs.length) window.kairoProblem?.(msgs.join(' '), 'show-cue');
    render();
  }
  // What the screens and canvases this mood gives a picture have now. One the mood already up changed keeps what it had before that.
  function pictureBefore(c, plan, ids, rows) {
    const was = (settings.moodUp || {}).before || {}, setup = S().cleanSetup(settings.screenSetup), hand = S().cleanScreenStyles(settings.screenStyles);
    const back = (id, now, said) => window.KairoMoodLogic.goesBackTo(now, said, (hand[id] || {}).media);
    const out = { screens: Object.assign({}, was.screens), canvases: Object.assign({}, was.canvases) };
    Object.keys(rows).filter(id => rows[id].media !== undefined && !(id in out.screens)).forEach(id => { out.screens[id] = back(id, (setup[id] || {}).media, rows[id].media); });
    Object.entries(S().canvasMembers(settings, ids)).forEach(([cid, members]) => {
      const cv = canvases().find(x => x.id === cid), p = S().canvasPlay(plan, cid, members);
      if (cv && p && !(cid in out.canvases)) out.canvases[cid] = { media: back(cid, cv.media, p.media), followsMain: cv.followsMain };
    });
    return out;
  }
  // The mood turned off: every screen has the picture and the content it had before, the lights go back to their look's own colours,
  // and a track the mood started fades out. A lights look or MIDI cue it called stays: there is nothing to say what was there before.
  function takeDown() { if (upId()) history.aside(putBack); }
  // One of the operator's own moods turned off: the order of service goes on with its moods, if it had them on.
  function partsAgain(was) { if (was && was.paused) keepServiceMoods(true); return !!(was && was.paused); }
  function turnOff() {
    const was = settings.moodUp;
    takeDown();
    if (partsAgain(was)) serviceOn(was);
    render();
  }
  // The service's moods go on: the running part's goes up, with the part's own lights look if it has one. Where that gives no
  // background (or the part has no mood), the one that was up before the operator's own is back under it.
  function serviceOn(was) {
    const seg = tableSegments().find(x => x.status === 'live'), mine = cueOf(seg);
    const kept = cueOf(tableSegments().find(x => x.column && x.column === (was || {}).paused));
    if (kept && kept !== mine && !(mine && G.columnPlan(mine).clips.background)) fire(mine ? Object.assign({}, kept, { sound: null }) : kept, !!mine);
    if (mine) fire(seg.light ? Object.assign({}, mine, { light: seg.light }) : mine);
  }
  // The order of service's moods and the operator's own are never on together. On (as it is to begin with), each part puts its mood
  // up as it starts; off, a part changes neither the screens nor the lights (the server reads this too, start_segment).
  function serviceMoods() {
    return settings.serviceMoods !== false;
  }
  function keepServiceMoods(on) {
    if ((settings.serviceMoods !== false) === on) return;
    settings.serviceMoods = on;
    saveSettingsPatch({ serviceMoods: on });
  }
  function setServiceMoods(on) {
    const was = settings.moodUp;
    takeDown();
    keepServiceMoods(on);
    if (on) serviceOn(was);
  }
  // Moods turned on or off in words (helper_live.js), the same as in the Moods tab. With no moods on the parts, it is one mood: the
  // last one up, or the newest.
  const partsHaveMoods = () => tableSegments().some(x => x.included !== false && cues().columns.some(y => y.id === x.column));
  const readyMood = () => { const list = cues().columns; return list.find(x => x.id === settings.moodLast) || list[list.length - 1] || null; };
  function setMoods(on) {
    if (on && !partsHaveMoods()) fire(readyMood());
    else setServiceMoods(on);
    window.KairoMoodWindow?.redraw();
  }
  function putBack() {
    const { id, before } = settings.moodUp, plan = G.columnPlan(cues().columns.find(x => x.id === id)), at = Date.now();
    const again = (m) => (m ? Object.assign({}, m, { at }) : null);
    sendClips(Object.fromEntries(Object.keys(clipState).map(k => [k, null])), []);
    let setup = settings.screenSetup;
    Object.entries(before.screens).forEach(([sid, m]) => { setup = S().withSetup({ screenSetup: setup }, sid, { media: again(m) }); });
    const list = canvases().map(cv => (before.canvases[cv.id] ? Object.assign({}, cv, before.canvases[cv.id], { media: again(before.canvases[cv.id].media) }) : cv));
    const patch = { screenSetup: setup, screenCanvases: list, moodUp: null };
    Object.assign(settings, patch);
    saveSettingsPatch(patch);
    const room = audience();
    bringOwnBack(room.map(x => x.id), []);   // a background chosen by hand while the mood was up wins
    room.forEach(layersHome);
    if (typeof applyOutputCanvases === 'function') applyOutputCanvases();
    window.KairoLighting?.colors(null);
    if (plan.sound && plan.sound.do !== 'stop') window.KairoAudioLane?.fadeOut();
    window.KairoLiveEdit.drop('mood', () => false);
    render();
  }
  // Backgrounds chosen by hand for a screen or canvas, put back where the mood (or a part without one) sets none (screens_logic.js ownBack).
  function bringOwnBack(ids, said) {
    const back = S().ownBack(settings, ids, said), at = Date.now(), patch = {};
    Object.entries(back.screens).forEach(([id, m]) => { patch.screenSetup = S().withSetup({ screenSetup: patch.screenSetup || settings.screenSetup }, id, { media: Object.assign({}, m, { at }) }); });
    if (Object.keys(back.canvases).length) patch.screenCanvases = canvases().map(c => (back.canvases[c.id] ? Object.assign({}, c, { media: Object.assign({}, back.canvases[c.id], { at }) }) : c));
    if (!Object.keys(patch).length) return;
    Object.assign(settings, patch);
    saveSettingsPatch(patch);
    if (typeof applyOutputCanvases === 'function') applyOutputCanvases();
  }
  // A background chosen by hand is the screen's (or canvas's) own from then on; null: none.
  function keepOwn(id, media) {
    const patch = { screenStyles: S().withScreenStyle(settings, [id], { media: media || null }) }, up = settings.moodUp;
    if (up && up.before) {   // what it had before the mood is no longer what it goes back to
      const without = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => k !== id));
      patch.moodUp = { ...up, before: { screens: without(up.before.screens), canvases: without(up.before.canvases) } };
    }
    Object.assign(settings, patch);
    saveSettingsPatch(patch);
  }
  // The mood that is up was changed and saved: the pictures and switches that differ from what is on the screens go up, the ones that
  // are the same play on. A screen the mood no longer names gets back what it had.
  // `only`: just these screens, and nothing else that is waiting for Save.
  function showEdited(c, only) {
    const meant = (id) => !only || only.includes(id);
    const { otherPicture } = window.KairoMoodLogic, plan = G.columnPlan(c);
    const ids = audience().map(x => x.id);
    const rows = S().moodRows(plan, ids, S().acrossMap(settings, ids)), before = pictureBefore(c, plan, ids, rows);
    // Also sent when only who is left alone changed. A screen newly left out has no clip of the mood's, as when it is turned off.
    const leftOut = plan.every ? ids.filter(id => !rows[id]) : [], leave = ids.filter(id => (meant(id) ? leftOut.includes(id) : id in clipHeld)).concat(keptStages());
    const moved = window.KairoMoodLogic.heldChange(clipHeld, leave), other = !only && otherPicture(clipState.background, plan.clips.background);
    if (Object.keys(plan.clips).length && (other || moved.left.length || moved.back.length)) {
      moved.left.forEach(id => { clipHeld[id] = Object.fromEntries(Object.keys(clipState).map(k => [k, null])); });
      sendClips(other ? { background: plan.clips.background } : {}, leave);
    }
    const setup = S().cleanSetup(settings.screenSetup), at = Date.now();
    const dropped = Object.keys(before.screens).filter(id => meant(id) && (!rows[id] || rows[id].media === undefined));
    if (dropped.length) {
      dropped.forEach(id => { settings.screenSetup = S().withSetup(settings, id, { media: before.screens[id] ? Object.assign({}, before.screens[id], { at }) : null }); delete before.screens[id]; });
      saveSettingsPatch({ screenSetup: settings.screenSetup });
    }
    // A canvas the mood now leaves alone has its own picture again too.
    const plays = {}, members = S().canvasMembers(settings, ids);
    const free = Object.keys(before.canvases).filter(cid => (members[cid] || []).some(meant) && !S().canvasPlay(plan, cid, members[cid]));
    if (free.length) {
      settings.screenCanvases = canvases().map(cv => { const was = free.includes(cv.id) && before.canvases[cv.id]; return was ? Object.assign({}, cv, was, { media: was.media ? Object.assign({}, was.media, { at }) : null }) : cv; });
      free.forEach(cid => delete before.canvases[cid]);
      saveSettingsPatch({ screenCanvases: settings.screenCanvases });
    }
    Object.entries(members).forEach(([cid, on]) => {
      const cv = canvases().find(x => x.id === cid), p = S().canvasPlay(plan, cid, on);
      if (cv && p && on.some(meant) && (otherPicture(cv.media, p.plays === 'media' ? p.media : null) || (p.plays !== 'media' && cv.followsMain !== (p.plays === 'main')))) plays[cid] = p;
    });
    if (Object.keys(plays).length) applyCanvasPlays(plays);
    const changed = Object.fromEntries(Object.entries(rows).map(([id, r]) => [id, meant(id) && otherPicture((setup[id] || {}).media, r.media) ? r : Object.assign({}, r, { media: undefined })]));
    if (Object.keys(changed).length) applyScreenLayers(changed, []);
    // A screen the mood now leaves alone gets back what it showed, too.
    const out = new Set(dropped.concat(moved.left).filter(id => !rows[id]));
    allScreens().filter(x => out.has(x.id)).forEach(layersHome);
    if ((dropped.length || free.length) && typeof applyOutputCanvases === 'function') applyOutputCanvases();
    settings.moodUp = Object.assign({}, settings.moodUp, { id: c.id, before, bare: bareNow() });
    saveSettingsPatch({ moodUp: settings.moodUp });
    applyOutputStyles();
    if (!only) recolour(c);
  }
  // The mood that is up has new colours: the same pictures ease to them where they play, and the lights with them.
  function recolour(c) {
    const plan = G.columnPlan(c), MC = window.KairoMoodColors;
    const ids = audience().map(x => x.id);
    const rows = S().moodRows(plan, ids, S().acrossMap(settings, ids));
    // The playing picture with the mood's new colours, or itself when the mood's is another one or they are the same.
    const again = (playing, said) => {
      if (!playing || !said || typeof said !== 'object' || playing.src !== said.src || JSON.stringify(playing.tint || null) === JSON.stringify(said.tint || null)) return playing;
      return MC.dressed(Object.assign({}, playing, { tint: said.tint }), null);
    };
    const shared = again(clipState.background, plan.clips.background);
    if (shared !== clipState.background) { clipState.background = shared; postClips(); }
    const patch = {};
    const setup = S().cleanSetup(settings.screenSetup);
    let next = settings.screenSetup;
    ids.forEach(id => { const had = (setup[id] || {}).media, m = again(had, (rows[id] || {}).media); if (m !== had) patch.screenSetup = next = S().withSetup({ screenSetup: next }, id, { media: m }); });
    const members = S().canvasMembers(settings, ids);
    const list = canvases().map(cv => { const p = S().canvasPlay(plan, cv.id, members[cv.id] || []), m = again(cv.media, p && p.media); if (m === cv.media) return cv; patch.screenCanvases = true; return Object.assign({}, cv, { media: m }); });
    if (patch.screenCanvases) patch.screenCanvases = list;
    if (Object.keys(patch).length) { Object.assign(settings, patch); saveSettingsPatch(patch); if (typeof applyOutputCanvases === 'function') applyOutputCanvases(); }
    if (c.colors) window.KairoLighting?.colors(G.lightColors(c));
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
    if (!c) { window.kairoProblem?.(`No mood is called “${slug}”.`, 'show-cue-name'); return false; }
    fire(c);
    return true;
  }
  const cueActions = () => G.cueActions(cues());
  function fireAt(n) { const c = G.columnAt(cues(), n); return c ? fireById(c.id) : false; }

  // ── Drawing ──

  // ── The room ──
  const S = () => window.KairoScreens;
  function readRoom() {
    const detected = typeof cachedScreens !== 'undefined' ? cachedScreens : [];
    screens = S().fromSettings(settings, detected, typeof PRIMARY_DISPLAY !== 'undefined' ? PRIMARY_DISPLAY : null);
    screens = screens.map((x, i) => [x, i]).sort((a, b) => S().KIND_IDS.indexOf(a[0].kind) - S().KIND_IDS.indexOf(b[0].kind) || a[1] - b[1]).map(x => x[0]);   // grouped as the list shows them
    if (!screens.some(x => x.id === screenId)) screenId = null;
    several.forEach(id => { if (!screens.some(x => x.id === id)) several.delete(id); });
    if (focus === 'several' && several.size < 2) { several.clear(); focus = 'screen'; }
  }
  const screen = () => screens.find(x => x.id === screenId) || null;
  // On air: patched to a display that is connected, or a sender that is switched on.
  // Why a screen is not on air, in the words its own settings use.
  const offText = (sc) => (sc.goes.type === 'display' ? 'not connected' : sc.goes.type === 'none' ? 'no display chosen' : 'off');
  const onAir = (sc) => sc.goes.type === 'display' ? !!sc.goes.connected : sc.goes.type !== 'none' && sc.goes.enabled !== false;
  // From Settings → Outputs → Advanced screen controls, and anything that needs the room itself.
  // Screens opened on one of its two workspaces: 'room' or 'stage' (Stage setup).
  function openTab(id) {
    // Moods first: it may have a save question to ask.
    leaveMoodsThen(() => { openRoom(); setTab(id); });
  }
  // Leaving Moods asks its save question first: dismissing it leaves you where you were.
  function leaveMoodsThen(go) {
    if (window.KairoMoodWindow) window.KairoMoodWindow.leave(go); else go();
  }
  function openRoom(id) {
    const modal = document.getElementById('settings-modal');
    if (modal && !modal.classList.contains('hidden')) document.getElementById('close-settings')?.click();   // saves what was changed there, as its X does
    focus = 'screen';
    if (id) screenId = id;
    if (overlay) render(); else document.getElementById('show-btn')?.click();
  }
  // The order of service editor (service_strip.js) opens a part's mood from outside Screens: the Screens workspace is opened
  // on Moods, with a way back over its list. `done` runs on the way back, or when Screens is closed. False when the part is not in the
  // service as saved (a new row, or one not ticked in yet), where there is no mood to set up.
  let wayBack = null;   // { done, outside }: outside, Screens was not open and closes again
  function openMoodsFor(want, done) {
    if (want.part && !tableSegments().some(x => x.id === want.part)) return false;
    const outside = !overlay;
    if (outside) open();
    if (done) wayBack = { done, outside };
    openMoods(want);
    return true;
  }
  function goBack() {
    leaveMoodsThen(() => { if (wayBack && wayBack.outside) close(); else backDone(); });
  }
  function backDone() {
    if (!wayBack) return;
    const { done } = wayBack;
    wayBack = null;
    done();
    render();
  }
  // The mood a part calls, or null.
  const moodOf = (seg) => (seg && seg.column ? cues().columns.find(x => x.id === seg.column) : null) || null;
  // An output changed somewhere (a sender started, a layer button on the home screen): drawn again, but never under a press.
  let outputsTimer = null;
  let pressing = false;   // a pointer is down on the Screens panel
  function outputsChanged() {
    if (!overlay) return;
    clearTimeout(outputsTimer);
    outputsTimer = setTimeout(() => {
      if (pressing) document.addEventListener('pointerup', () => setTimeout(render, 0), { once: true });
      else render();
    }, 120);
  }
  // Routing: every kind of content against every screen (output_routing.js), in one picture.
  function openRouting() {
    const m = formModal('Routing');
    m.box.classList.add('ss-routing');
    const view = el('div'); view.id = 'output-control-view';
    m.head.appendChild(view);
    const host = el('div', 'output-control-matrix');
    host.id = 'output-control-matrix';
    m.body.appendChild(host);
    m.foot.appendChild(button('Done', 'modal-btn primary', () => m.close()));
    renderOutputControlMatrix();
  }
  // A field in a window: its name above its control, and a line of help under it.
  function formRow(label, control, hint) {
    const r = el('label', 'ss-form-row');
    r.append(el('span', 'ss-form-name', label), control);
    if (hint) r.appendChild(el('span', 'ts-props-hint ss-hint', hint));
    return r;
  }
  function formInput(value, type = 'text') { const i = el('input', 'setting-input'); i.type = type; i.value = value; if (type === 'text') i.maxLength = 40; return i; }
  function formSelect(options, value) {
    const s = el('select', 'setting-input');
    options.forEach(([v, name, off]) => { const o = new Option(name, v); o.disabled = !!off; s.appendChild(o); });
    s.value = value;
    return s;
  }
  function sizeInputs(width, height) {
    const w = formInput(width, 'number'), h = formInput(height, 'number');
    w.setAttribute('aria-label', 'Width in pixels'); h.setAttribute('aria-label', 'Height in pixels');
    const row = el('div', 'ss-form-size'); row.append(w, el('span', 'ss-dim', '×'), h);
    return { row, w, h };
  }

  // Add a screen: what it is, then its name, where it goes, its size and its canvas. Nothing is added until the button.
  // The one window for it: Room → Screens opens it, and so does Settings → Outputs, which passes `onAdded` to draw its own page
  // once the screen is in.
  function openAddScreen(onAdded) {
    // Syphon is for a Mac and Spout for Windows; other systems have neither.
    const TYPES = S().addTypes(/platform-(darwin|win32)/.test(document.documentElement.className) && typeof nativeSenderLabel === 'function' ? nativeSenderLabel() : null);
    const m = formModal('Add a screen');
    m.box.classList.add('ss-form-modal');
    const add = button('Add screen', 'modal-btn primary', () => {});
    m.foot.append(button('Cancel', 'modal-btn secondary', () => m.close()), add);

    // Streaming to the internet is set up in Settings, not here.
    const streamingNote = () => {
      const link = button('Streaming', 'outputs-advanced', () => {
        m.close();
        showSettingsPane('streaming');
      });
      const note = el('p', 'setting-hint');
      note.append('Streaming to the internet? Set it up in ', link);
      return note;
    };
    const draw = (type) => {
      const { about } = TYPES.find(t => t.id === type);
      const tiles = el('div', 'ss-types'); tiles.setAttribute('role', 'group'); tiles.setAttribute('aria-label', 'What it is');
      TYPES.forEach(({ id, name }) => { const b = button(name, 'ss-type' + (id === type ? ' active' : ''), () => { draw(id); m.body.querySelector('.ss-type.active')?.focus(); }); b.setAttribute('aria-pressed', String(id === type)); tiles.appendChild(b); });
      add.textContent = type === 'obs' ? 'Show OBS link' : 'Add screen';
      if (type === 'obs') {   // OBS takes a link to one of the screens: always there, so there is nothing to add
        add.disabled = false;
        add.onclick = () => {
          m.close();
          selectedOutputId = 'obs'; focus = 'obs';
          if (onAdded) onAdded(); else render();
        };
        m.body.replaceChildren(tiles, el('p', 'setting-hint', about), streamingNote());
        return;
      }
      const form = el('div', 'ss-form');
      const name = formInput(newOutputName(type));
      form.appendChild(formRow('Name', name));
      const plugged = type === 'display' || type === 'monitor', sender = type === 'ndi' || type === 'syphon';

      let kind = null, where = null, source = null, card = null, format = null;
      let cards = [];
      if (type === 'display') {
        kind = formSelect(S().KINDS.filter(k => k.id !== 'stage').map(k => [k.id, k.name]), 'audience');
        form.appendChild(formRow('Type', kind));
      }
      if (plugged) {
        where = formSelect([['', 'Choose later']].concat(screensInOrder().map(s => {
          const on = outputOnScreen(s);
          return [String(s.index), `${screenName(s)}, ${s.width} × ${s.height}${on ? ` (${on.name})` : ''}`, !!on];
        })), '');
        const free = S().freeScreen(cachedScreens, Object.values(outputScreenMap()));   // the only screen left: no choice to make
        if (free) where.value = String(free.index);
        const row = formRow('Physical screen', where, ' '), says = () => { row.lastChild.textContent = where.value ? 'It goes up as soon as you add it.' : 'You can choose one later, under Setup.'; };
        where.addEventListener('change', says);
        says();
        form.appendChild(row);
      }
      if (sender) { source = formInput('KAIRO Scripture'); form.appendChild(formRow('Name others see', source)); }
      if (type === 'decklink') {
        card = formSelect([['', 'Looking for cards…']], ''); format = formSelect([['', 'Choose later']], '');
        form.append(formRow('Card', card), formRow('Video format', format, 'Match your switcher or router.'));
        const formats = () => { const d = cards.find(x => String(x.index) === card.value); format.replaceChildren(...[['', 'Choose later']].concat(((d && d.modes) || []).map(x => [String(x.id), `${x.name} (${x.width} × ${x.height})`])).map(([v, n]) => new Option(n, v))); };
        card.addEventListener('change', formats);
        decklinkCards().then(info => { cards = (info && info.ok && info.devices) || []; card.replaceChildren(...(cards.length ? cards.map(d => new Option(d.name, String(d.index))) : [new Option('No card found', '')])); formats(); });
      }

      let size = null, custom = null;
      if (type !== 'decklink') {   // a card's format sets its size
        size = formSelect([...(plugged ? [['own', 'The screen’s own size']] : []), ['1920x1080', '1920 × 1080'], ['1280x720', '1280 × 720'], ['3840x2160', '3840 × 2160'], ['custom', 'Custom']], plugged ? 'own' : '1920x1080');
        custom = sizeInputs(1920, 1080);
        form.appendChild(formRow('Resolution', size));
        form.appendChild(custom.row);
      }
      const cs = canvases();
      const canvasPick = type !== 'monitor' && cs.length ? formSelect([['', 'None']].concat(cs.map(c => [c.id, c.name])), '') : null;
      if (canvasPick) form.appendChild(formRow('Canvas', canvasPick, 'One picture across several screens.'));

      const chosen = () => (size ? S().sizeFor(size.value, custom.w.value, custom.h.value, sender) : null);
      const check = () => { if (custom) custom.row.hidden = size.value !== 'custom'; add.disabled = chosen() === undefined; };
      form.addEventListener('input', check); form.addEventListener('change', check); check();
      add.onclick = () => {
        const own = { name: name.value.trim(), size: chosen() };
        if (where && where.value !== '') own.screen = cachedScreens[Number(where.value)];
        if (source) own.sourceName = source.value.trim() || 'KAIRO Scripture';
        const d = card && cards.find(x => String(x.index) === card.value), f = d && (d.modes || []).find(x => String(x.id) === format.value);
        if (d) Object.assign(own, { device: d.index, deviceName: d.name }, f ? { mode: f.id, modeName: f.name, width: f.width, height: f.height, fps: f.scale / f.duration } : {});
        m.close();
        addOutput(type, own);
        screenId = selectedOutputId; focus = 'screen';
        if (kind && kind.value !== 'audience') { settings.screenSetup = S().withSetup(settings, screenId, { kind: kind.value }); saveSettingsPatch({ screenSetup: settings.screenSetup }); }
        readRoom();
        if (canvasPick && canvasPick.value) setScreenCanvas(screenId, canvasPick.value); else render();
        if (onAdded) onAdded();
      };
      m.body.replaceChildren(tiles, el('p', 'setting-hint', about), form, streamingNote());
    };
    draw('display');
    m.body.querySelector('input')?.focus();
  }
  // A click picks a screen, or lets go of the one picked; with Shift, Command or Ctrl it adds to what is picked or takes it out.
  function pickScreen(id, e) {
    const more = !!e && (e.shiftKey || e.metaKey || e.ctrlKey);
    const had = focus === 'several' ? [...several] : focus === 'screen' && screenId ? [screenId] : [];
    pickScreens(more ? (had.includes(id) ? had.filter(x => x !== id) : had.concat(id)) : had.length === 1 && had[0] === id ? [] : [id]);
  }
  function pickScreens(ids) {
    several.clear();
    if (ids.length > 1) ids.forEach(x => several.add(x));
    screenId = ids.length === 1 ? ids[0] : null;
    focus = ids.length > 1 ? 'several' : 'screen';
    render();
  }
  // ── Right-click (service_popovers.js openContextMenu): the same actions as the right panel, where the pointer is ──
  function onRightClick(node, fn) {
    node.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); openContextMenu(e.clientX, e.clientY, fn()); });
  }
  // Double-click: the screen's own style (its background, colours, shade, overlays and text), as Style this screen.
  function onDoubleClick(node, sc) {
    node.addEventListener('dblclick', (e) => { if (sc.kind === 'stage' || tab === 'stage') return; e.preventDefault(); e.stopPropagation(); styleScreen(sc.id); });
  }
  const inPanel = (sel) => overlay && overlay.querySelector(`.ls-props ${sel}`);
  const setupPage = () => { if (page !== 'Setup') { page = 'Setup'; render(); } };
  const nameField = () => { setupPage(); const i = inPanel('input[type="text"]'); if (i) { i.focus(); i.select(); } };
  // One kind of content on some screens: who can show it (Settings' own rule, app_outputs.js ocChipState), how many do, and why
  // none can. A switch reaches only the screens it works on.
  function layerOn(ids, l) {
    const map = outputLayerMap(), words = outputTextOnlyMap();
    const all = ids.map(id => ({ id, st: ocChipState({ key: l.id }, outputOf({ id }) || { id, type: 'display' }, map, words) }));
    const can = all.filter(x => !x.st.disabled), n = can.filter(x => x.st.on).length;
    return { can: can.length, n, on: !!n && n === can.length, why: can.length || !all.length ? '' : all[0].st.why,
      set: (v) => { can.forEach(x => setOutputLayer(x.id, l.id, v)); readRoom(); render(); } };
  }
  function layerSwitch(ids, l) {
    const at = layerOn(ids, l), f = toggleField(l.name, at.on, at.set, at.why);
    f.querySelector('input').disabled = !at.can;
    return f;
  }
  // An LED wall in pieces: where the videos and pictures sent to it play.
  function mediaWhere(sc) {
    const own = S().cleanSetup(settings.screenSetup)[sc.id] || {};
    if (!(own.panels || []).length || !layerOn([sc.id], { id: 'media' }).on) return null;
    const pick = el('select', 'ts-select');
    pick.append(new Option('The words piece', ''), new Option('The whole wall', 'all'));
    pick.value = own.mediaAcross ? 'all' : '';
    pick.addEventListener('change', () => savePieces(S().withSetup(settings, sc.id, { mediaAcross: pick.value === 'all' })));
    pick.setAttribute('aria-label', 'Media plays on');
    const row = prop('Plays on', pick);
    row.title = 'Videos and pictures you send. A mood’s background always fills the wall.';
    return row;
  }
  const showsMenu = (ids) => S().LAYERS.map(l => ({ l, at: layerOn(ids, l) })).filter(x => x.at.can)
    .map(({ l, at }) => ({ label: l.name, selected: at.on, onClick: () => at.set(!at.on) }));
  // On or off as the output's own switch does it (app_outputs.js buildOutputRowToggle).
  function sendTo(ids, on) {
    ids.forEach(id => {
      const o = outputOf({ id }), box = o && buildOutputRowToggle(o).querySelector('input');
      if (box && box.checked !== on) { box.checked = on; box.dispatchEvent(new Event('change')); }
    });
    readRoom(); render();
  }
  function screenMenu(sc) {
    if (!isPicked(sc.id)) pickScreens([sc.id]);
    if (focus === 'several') return severalMenu();
    const o = outputOf(sc), on = !!o && isOutputEnabled(o), g = groups().find(x => x.ids.includes(sc.id));
    const pattern = (patternState[sc.id] && patternState[sc.id].kind) || '';
    const more = [{ label: 'Shows', submenu: showsMenu([sc.id]) }];
    if (canMap(sc)) more.unshift({ label: 'Map LED wall', onClick: () => mapWall(sc.id) });
    if (sc.kind !== 'stage') more.unshift({ label: 'Style this screen', onClick: () => styleScreen(sc.id) });
    if (sc.kind !== 'stage' && canvases().length) more.push({ label: 'Canvas', submenu: [{ label: 'None', selected: !sc.canvas, onClick: () => setScreenCanvas(sc.id, null) }].concat(canvases().map(c => ({ label: c.name, selected: !!sc.canvas && sc.canvas.id === c.id, onClick: () => setScreenCanvas(sc.id, c.id) }))) });
    if (g) more.push({ label: `Take out of ${g.name}`, onClick: () => saveGroups(groups().map(y => Object.assign({}, y, { ids: y.ids.filter(id => id !== sc.id) }))) });
    const menu = [
      [{ label: 'Rename', onClick: nameField }, { label: on ? 'Turn off' : 'Turn on', onClick: () => sendTo([sc.id], !on) }],
      more,
      [{ label: 'Test pattern', submenu: [{ id: '', name: 'Off' }].concat(window.KairoTestPatterns.PATTERNS).map(p => ({ label: p.name, selected: pattern === p.id, onClick: () => { setPattern(sc.id, p.id || null); render(); } })) }],
    ];
    if (inPanel('.display-output-del')) {
      menu.push([{ label: 'Remove', danger: true, onClick: () => {
        setupPage();
        const del = inPanel('.display-output-del');
        if (!del) return;
        del.scrollIntoView({ block: 'center' });
        del.click();   // it asks first
      } }]);
    }
    return menu;
  }
  function severalMenu() {
    const ids = [...several], on = screens.filter(x => several.has(x.id));
    const g = groups().find(x => x.ids.length === ids.length && x.ids.every(id => several.has(id)));
    const live = on.every(x => { const o = outputOf(x); return o && isOutputEnabled(o); });
    const menu = [[{ label: 'Shows', submenu: showsMenu(ids) }, { label: live ? 'Turn all off' : 'Turn all on', onClick: () => sendTo(ids, !live) }]];
    if (on.every(x => x.kind !== 'stage' && !x.canvas)) menu.unshift([{ label: 'Join into one picture', onClick: () => joinPicked(ids) }]);
    if (g) menu.push([{ label: 'Rename group', onClick: nameField }, { label: 'Ungroup', onClick: () => saveGroups(groups().filter(x => x.id !== g.id)) }]);
    return menu;
  }
  const joinPicked = (ids) => makeCanvas(S().joinName(ids.map(id => (screens.find(x => x.id === id) || {}).name)), ids);
  function canvasMenu(c) {
    if (focus !== 'canvas' || canvasId !== c.id) pickCanvas(c.id);
    const styled = Object.values(across()).find(a => a.canvas.id === c.id);
    return [
      [{ label: 'Rename', onClick: nameField }, { label: 'Choose background', disabled: !c.spans, onClick: () => inPanel('.ss-media-tile')?.click() }].concat(styled ? [{ label: 'Style this canvas', onClick: () => styleScreen(styled.lead) }] : []),
      [{ label: 'One picture across them', selected: c.spans, onClick: () => editCanvas(c.id, { spans: !c.spans }) }, { label: 'Words across them', selected: c.shares, disabled: !c.spans, onClick: () => editCanvas(c.id, { shares: !c.shares }) }],
      [{ label: 'Delete canvas', danger: true, onClick: () => { const row = overlay.querySelector('.ls-col .ls-look.active'); confirmDeletePopover(row, `Delete “${c.name}”?`, () => deleteCanvas(c.id)); } }],
    ];
  }
  const isPicked = (id) => (focus === 'several' ? several.has(id) : focus === 'screen' && screenId === id);
  const groups = () => S().cleanGroups(settings.screenGroups, screens.map(x => x.id));
  function saveGroups(list) { settings.screenGroups = list; saveSettingsPatch({ screenGroups: list }); render(); }

  // ── Canvases: one picture across several screens (screens_logic.js, ported from the reference app) ──
  let canvasId = null;   // the canvas picked in the room list
  const canvases = () => S().cleanCanvases(settings.screenCanvases);
  const canvas = () => canvases().find(c => c.id === canvasId) || null;
  const pickCanvas = (id) => { canvasId = id; focus = 'canvas'; render(); };
  const newCanvasId = () => 'canvas-' + Math.random().toString(36).slice(2, 8);
  function saveCanvases(list, setup) {
    const patch = { screenCanvases: list }, was = across();
    settings.screenCanvases = list;
    if (setup) { settings.screenSetup = setup; patch.screenSetup = setup; }
    saveSettingsPatch(patch);
    if (typeof applyOutputCanvases === 'function') applyOutputCanvases();
    if (setup && typeof applyOutputShapes === 'function') applyOutputShapes();
    paintPreviewEmpty();   // a background added or taken off changes whether "Nothing on screen" shows
    readRoom();
    leftOutStill(was);
    noteBare();
    render();
  }
  const across = () => S().acrossMap(settings, screens.map(x => x.id));   // the screens showing one picture, words and all
  // A canvas left out of a mood: a screen that no longer shares its words is left out by itself.
  function leftOutStill(was) {
    const now = across(), alone = Object.entries(was).filter(([id]) => !now[id]);
    const out = (c) => alone.filter(([id, a]) => ((c.canvases || {})[a.canvas.id] || {}).leave && !((c.screens || {})[id] || {}).leave).map(([id]) => [id, { layers: {}, leave: true }]);
    if (!cues().columns.some(c => out(c).length)) return;
    grid = G.normalize(Object.assign({}, cues(), { columns: cues().columns.map(c => Object.assign({}, c, { screens: Object.assign({}, c.screens, Object.fromEntries(out(c))) })) }));
    persist();
  }
  // A screen about to be removed: off its canvas, out of the moods, and its own settings go.
  function screenRemoved(id) {
    readRoom();
    if ((screens.find(x => x.id === id) || {}).canvas) setScreenCanvas(id, null);
    const without = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => k !== id)), up = settings.moodUp;
    const patch = { screenSetup: without(settings.screenSetup), screenStyles: without(settings.screenStyles), layersBefore: without(settings.layersBefore) };
    if (up && up.before) patch.moodUp = Object.assign({}, up, { before: Object.assign({}, up.before, { screens: without(up.before.screens) }) });
    Object.assign(settings, patch);
    saveSettingsPatch(patch);
    if (!cues().columns.some(c => id in (c.screens || {}))) return;
    grid = G.normalize(Object.assign({}, cues(), { columns: cues().columns.map(c => Object.assign({}, c, { screens: without(c.screens) })) }));
    persist();
  }
  const editCanvas = (id, change) => saveCanvases(canvases().map(c => (c.id === id ? S().cleanCanvas(Object.assign({}, c, change)) : c)));
  // A canvas from screens that are on none: one picture, each showing its part, left to right. A screen's own background
  // would win over the canvas, so the first one found becomes the canvas's and the screens let go of theirs.
  const howMany = (n) => `${n} ${n === 1 ? 'screen' : 'screens'}`;
  function makeCanvas(name, ids, size) {
    const w = S().sideBySide(ids.map(id => screens.find(sc => sc.id === id)));
    const setup = S().cleanSetup(settings.screenSetup);
    // With a mood up: what each had before it. The mood's own picture is not theirs to give.
    const up = upId() && settings.moodUp.before.screens, inMood = up && ids.some(id => id in up);
    const media = ids.map(id => (up && id in up ? up[id] : setup[id] && setup[id].media)).find(Boolean) || null;
    const c = S().cleanCanvas(Object.assign({ id: newCanvasId(), name, width: w.width, height: w.height, media: inMood ? null : media }, size));
    ids.forEach(id => { setup[id] = Object.assign({ kind: null, shape: S().cleanShape(null), plan: null }, setup[id], { media: null, canvas: { id: c.id, part: w.parts[id] } }); });
    canvasId = c.id; focus = 'canvas';
    ids.forEach(id => keepOwn(id, null));
    keepOwn(c.id, media);
    if (inMood) {   // the mood's picture stays up across them, and the canvas has its own after it
      const before = settings.moodUp.before;
      keepMoodUp(Object.assign({}, settings.moodUp, { before: Object.assign({}, before, { canvases: Object.assign({}, before.canvases, { [c.id]: { media, followsMain: true } }) }) }));
    }
    saveCanvases(canvases().concat(c), setup);
    playTogether(ids);
    noteBare();
  }
  // The screens of a canvas play one picture: one the mood that is up had left as it was joins the others.
  function playTogether(ids) {
    const held = ids.filter(id => clipHeld[id]);
    if (!held.length || held.length === ids.length) return;
    held.forEach(id => { delete clipHeld[id]; });
    postClips();
  }
  // New canvas: its name, the screens on it and its size, which fits the screens until another is typed.
  function openNewCanvas() {
    const m = formModal('New canvas');
    m.box.classList.add('ss-form-modal');
    const name = formInput(`Canvas ${canvases().length + 1}`);
    const size = sizeInputs('', '');
    const ticks = el('div', 'ss-checks ss-checks-one');
    const boxes = screens.filter(sc => sc.kind !== 'stage').map(sc => {
      const on = sc.canvas && canvases().find(c => c.id === sc.canvas.id);
      const r = el('label', 'ss-check'), cb = el('input'); cb.type = 'checkbox'; cb.disabled = !!on;
      r.append(cb, el('span', '', sc.name), el('span', 'ss-dim', on ? `On ${on.name}` : S().sizeText(sc)));
      ticks.appendChild(r);
      return { id: sc.id, cb };
    });
    const ids = () => boxes.filter(b => b.cb.checked).map(b => b.id);
    let typed = false;
    const make = button('Create canvas', 'modal-btn primary', () => { const on = ids(), px = S().sizeFor('custom', size.w.value, size.h.value); m.close(); makeCanvas(name.value, on, px); });
    const check = () => {
      const on = ids();
      if (!typed) { const w = on.length ? S().sideBySide(on.map(id => screens.find(sc => sc.id === id))) : null; size.w.value = w ? w.width : ''; size.h.value = w ? w.height : ''; }
      make.disabled = on.length < 2 || !S().sizeFor('custom', size.w.value, size.h.value);
    };
    size.row.addEventListener('input', () => { typed = true; check(); });
    ticks.addEventListener('change', check);
    const pick = el('div', 'ss-form-row'); pick.append(el('span', 'ss-form-name', 'Screens, left to right'), ticks);
    const px = el('div', 'ss-form-row'); px.append(el('span', 'ss-form-name', 'Size'), size.row);
    const form = el('div', 'ss-form'); form.append(formRow('Name', name), pick, px);
    m.body.append(el('p', 'setting-hint', 'One picture across two or more screens, such as side-by-side LED panels or blended projectors.'), form);
    m.foot.append(button('Cancel', 'modal-btn secondary', () => m.close()), make);
    check(); name.focus();
  }
  // Putting a screen on a canvas or taking it off packs that canvas again: its screens side by side at their own
  // sizes (a new one on the right), and the canvas sized to fit them.
  // A canvas of overlapping projectors keeps its overlap.
  function setScreenCanvas(scId, cid) {
    const was = (screens.find(x => x.id === scId) || {}).canvas;
    if (cid) keepOwn(scId, null);
    let setup = S().withSetup(settings, scId, cid ? { media: null, canvas: { id: cid, part: S().cleanPart({ x: 1 }) } } : { canvas: null });   // on a canvas it shows the canvas's picture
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
    if (cid) { playTogether(S().canvasMembers(settings, screens.map(x => x.id))[cid] || []); noteBare(); }
  }
  // Overlapping projectors: each shared edge fades so the light adds up even (0 packs them side by side again).
  function setOverlap(c, overlap) {
    const r = S().blendRow(settings.screenSetup, screens, c.id, overlap);
    const list = canvases().map(x => (x.id === c.id ? S().cleanCanvas(Object.assign({}, x, { overlap }, r.width ? { width: r.width, height: r.height } : {})) : x));
    saveCanvases(list, r.setup);
  }
  function deleteCanvas(id) {
    const setup = S().cleanSetup(settings.screenSetup), { media } = canvases().find(c => c.id === id) || {};
    // Its screens keep the picture it had, each showing all of it: the one chosen by hand, and the one they go back to after the
    // mood that is up.
    const on = Object.keys(setup).filter(k => setup[k].canvas && setup[k].canvas.id === id), hand = chosenFor(id), up = upId() && settings.moodUp, had = up && up.before.canvases[id];
    const mine = on.filter(k => !setup[k].media);
    on.forEach(k => { setup[k].canvas = null; setup[k].media = setup[k].media || media || null; });
    const styles = Object.assign({}, settings.screenStyles);
    delete styles[id];
    settings.screenStyles = hand ? S().withScreenStyle(Object.assign({}, settings, { screenStyles: styles }), mine, { media: hand }) : styles;
    const patch = { screenStyles: settings.screenStyles };
    if (had) {
      const { [id]: _gone, ...others } = up.before.canvases;
      patch.moodUp = settings.moodUp = Object.assign({}, up, { before: { screens: Object.assign({}, up.before.screens, Object.fromEntries(mine.map(k => [k, had.media]))), canvases: others } });
    }
    saveSettingsPatch(patch);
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
  // Laid out as Theme Studio: left to pick, middle to see, right for every control.
  function roomColumn() {
    const col$ = el('div', 'ls-col ss-col');
    // The OBS link is a row in the list too, so it is counted.
    col$.appendChild(listHead(`Screens (${screens.length + (obsOutput() ? 1 : 0)})`, button('Add a screen', 'modal-btn secondary', () => openAddScreen(), 'Add a projector, a stage monitor or a sender')));
    const list = el('div', 'ls-looks');
    const rowOf = (sc, inGroup) => {
      const row = button('', 'ls-look' + (inGroup ? ' ss-in' : '') + (isPicked(sc.id) ? ' active' : ''), (e) => pickScreen(sc.id, e));
      row.setAttribute('aria-pressed', String(isPicked(sc.id)));
      row.append(el('span', 'ls-look-name', sc.name));
      const own = sc.kind === 'stage' ? null : ownStyleTag(across()[sc.id] ? across()[sc.id].members : [sc.id], el);
      if (own) row.appendChild(own);
      row.appendChild(el('span', 'ss-dot' + (onAir(sc) ? ' on' : ''), ''));
      row.title = onAir(sc) ? 'On air' : 'Not sent anywhere yet';
      onRightClick(row, () => screenMenu(sc));
      onDoubleClick(row, sc);
      return row;
    };
    const gs = groups();
    gs.forEach(g => {
      const all = focus === 'several' && several.size === g.ids.length && g.ids.every(id => several.has(id));
      const head = button('', 'ls-look ss-grouprow' + (all ? ' active' : ''), () => pickScreens(all ? [] : g.ids), `Pick all of ${g.name}`);
      head.append(el('span', 'ls-look-name', g.name), el('span', 'ss-dim', howMany(g.ids.length)));
      onRightClick(head, () => { if (!all) pickScreens(g.ids); return severalMenu(); });
      list.appendChild(head);
      g.ids.forEach(id => list.appendChild(rowOf(screens.find(x => x.id === id), true)));
    });
    screens.filter(sc => !gs.some(g => g.ids.includes(sc.id))).forEach(sc => list.appendChild(rowOf(sc)));
    // OBS takes a link to one of the screens, so it is always here and is never added or placed in the room.
    const obs = obsOutput();
    if (obs) {
      const row = button('', 'ls-look' + (focus === 'obs' ? ' active' : ''), () => { focus = 'obs'; render(); }, 'A link that shows one of your screens in OBS');
      row.append(el('span', 'ls-look-name', obs.name), el('span', 'ss-dim', 'Link'));
      list.appendChild(row);
    }
    col$.appendChild(list);

    // Canvases: only once there are screens to put on one.
    const cs = canvases();
    const wall = S().wallFrom(screens);
    if (cs.length || wall || screens.length > 1) {
      col$.appendChild(listHead(`Canvases (${cs.length})`, button('New canvas', 'modal-btn secondary', openNewCanvas, 'Show one picture across several screens'), true));
      const cl = el('div', 'ls-looks');
      cs.forEach(c => {
        const row = button('', 'ls-look' + (c.id === canvasId && focus === 'canvas' ? ' active' : ''), () => pickCanvas(c.id));
        onRightClick(row, () => canvasMenu(c));
        row.append(el('span', 'ls-look-name', c.name), el('span', 'ss-dim', howMany(onCanvas(c.id).length)));
        cl.appendChild(row);
      });
      if (wall) cl.appendChild(button(`Join ${wall.ids.length} screens into one picture`, 'ls-look ss-suggest', () => makeCanvas(`Canvas ${canvases().length + 1}`, wall.ids), 'One picture across them, each showing its part'));
      if (!cs.length && !wall) cl.appendChild(el('p', 'setting-hint', 'One picture across side-by-side LED panels or blended projectors.'));
      col$.appendChild(cl);
    }
    return col$;
  }
  // ── Stage setup: done once, and again when the stage changes. Left: what stands on the stage, an LED wall's pieces under it.
  // Middle: the stage, where everything is dragged into place, or the photo being read, or an LED wall's feed. Right: the one picked. ──
  const wallPicked = () => (focus === 'screen' && canMap(screen()) && piecesOf(screen()).length ? screen() : null);
  function setTab(id) {
    if (tab === id) return;
    if (scan) scan.close();
    if (tab === 'stage') { showNumbers(false); feedOn = false; }
    tab = id;
    if (focus === 'several' || focus === 'obs') pickScreens([]); else render();
  }
  function stageColumn() {
    const col$ = el('div', 'ls-col ss-col');
    const list = el('div', 'ls-looks'), cs = canvases();
    const shownCanvases = cs.filter(c => screens.some(sc => S().mediaCanvas(cs, sc) && sc.canvas.id === c.id));
    col$.appendChild(el('div', 'ls-title', `Screens (${screens.filter(sc => !S().mediaCanvas(cs, sc)).length + shownCanvases.length})`));
    const row = (name, on, note, pick) => {
      const b = button('', 'ls-look' + (on ? ' active' : ''), pick);
      b.setAttribute('aria-pressed', String(on));
      b.append(el('span', 'ls-look-name', name), el('span', 'ss-dim', note));
      list.appendChild(b);
    };
    screens.filter(sc => !S().mediaCanvas(cs, sc)).forEach(sc => {
      const ps = piecesOf(sc), on = focus === 'screen' && screenId === sc.id;
      row(sc.name, on && !(ps.length && panelId), ps.length ? `${ps.length} pieces` : sc.kind === 'wall' ? 'LED wall' : '', () => { panelId = null; pickScreen(sc.id); });
      if (ps.length) list.append(...window.KairoLedWall.rows(ledCtx(sc.id)));
    });
    shownCanvases.forEach(c => row(c.name, focus === 'canvas' && canvasId === c.id, howMany(onCanvas(c.id).length), () => pickCanvas(c.id)));
    col$.appendChild(list);
    return col$;
  }
  const inFeed = () => tab === 'stage' && !scan && feedOn && wallPicked();
  // On the floor, along its top: the photo, the rows, the numbers; with an LED wall picked, the stage or its feed.
  function stageTools() {
    const bar = el('div', 'ss-tools'), left = el('div', 'ss-tools-side'), right = el('div', 'ss-tools-side');
    if (wallPicked()) {
      const seg = el('div', 'toggle-group');
      seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Show the pieces');
      [[false, 'On the stage'], [true, 'In the feed']].forEach(([v, name]) => {
        const b = button(name, 'toggle-btn' + (feedOn === v ? ' active' : ''), () => { feedOn = v; render(); });
        b.setAttribute('aria-pressed', String(feedOn === v));
        seg.appendChild(b);
      });
      left.appendChild(seg);
    }
    if (screens.some(sc => piecesOf(sc).length)) {
      const num = el('label', 'ss-tools-num');
      num.append(el('span', '', 'Numbers on the wall'), window.KairoUI.toggle(numbersOn, 'Numbers on the wall', showNumbers));
      right.appendChild(num);
    }
    const rows = button('Arrange in rows', 'modal-btn secondary', arrangeStage, 'Forget where the screens were put and line them up');
    rows.disabled = !placedByHand();
    right.append(rows, button(stagePhoto() ? 'Edit photo' : 'Scan a photo', 'modal-btn secondary', openPhotoSetup, 'Find your screens in a photo of the stage'));
    bar.append(left, right);
    return bar;
  }
  // The LED processor's feed, on the same floor as the stage.
  function feedFloor(id) {
    const box = el('div', 'ss-feed ls-floor');
    box.append(stageTools(), window.KairoLedWall.feed(ledCtx(id)));
    return box;
  }
  // Each LED piece lit with its number, name and size, on every wall, to check them against the processor.
  function showNumbers(on) {
    if (!on && !numbersOn) return;
    numbersOn = on;
    screens.forEach((sc) => {
      const ps = piecesOf(sc), z = sizeOf(sc), was = patternState[sc.id];
      if (on && ps.length) patternState[sc.id] = { kind: 'wall', pieces: ps.map(p => ({ name: p.name, x: p.out.x, y: p.out.y, w: p.out.w, h: p.out.h, pw: Math.round(p.out.w * z.w), ph: Math.round(p.out.h * z.h) })) };
      else if (was && was.kind === 'wall') patternState[sc.id] = null;
    });
    sendPatterns();
  }
  function stageInspector() {
    const box = el('div', 'ls-props ss-props'), hint = (t) => el('p', 'ts-props-hint ss-hint', t);
    const sc = focus === 'screen' ? screen() : null, cv = focus === 'canvas' ? canvas() : null;
    if (!sc && !cv) { box.appendChild(nothingPicked('Drag each screen to where it stands, seen from the seats. Or scan a photo of your stage and point them out.')); return box; }
    box.appendChild(kindHeader(cv ? 'canvas' : 'screen', (cv || sc).name));
    if (sc && !(canMap(sc) && panelId)) box.appendChild(section('Screen', ...kindRows(sc)));
    if (sc && canMap(sc)) { box.append(...window.KairoLedWall.props(ledCtx(sc.id))); return box; }
    box.appendChild(section('Position on stage', hint('Drag it to where it stands, seen from the seats. Pull its corner to make it bigger or smaller beside the others.')));
    return box;
  }
  // No screens yet: the middle says what to do and has the button, as Lights does.
  function noScreens() {
    const none = el('div', 'ls-empty');
    none.append(el('p', 'setting-hint', 'Add the screens in your room: projectors, TVs, LED walls, stage monitors.'), button('Add a screen', 'modal-btn primary', () => openAddScreen()));
    return none;
  }
  // Moods (mood_window.js): `want` is { part } or { mood }. Opened from the Moods tab or a part's Mood in the editor.
  function openMoods(want) { window.KairoMoodWindow?.open(moodWindowCtx(), want); }
  // A screen's own style (Style this screen), shared by the screens of one picture.
  // `inMood`: as a mood has it, whether or not one is up.
  function ownStyle(sc, inMood) {
    const mine = S().cleanScreenStyles(settings.screenStyles), a = across()[sc.id], ids = a ? a.members : [sc.id];
    const first = ids.find(id => mine[id] && mine[id].overlays);
    const style = S().sharedStyle(mine, ids);
    return Object.assign(style, { words: S().wordsHere(style.words, inMood || S().hasBackground(settings, ids)), overlays: first ? mine[first].overlays : null });
  }
  // The theme a screen draws its words with (set in Room), with the screen's own text style laid on.
  // `over`: what the background behind asks of the words (mood_colors.js overOf). `back`: the screen has a background of its own.
  const themeOf = (sc, over, back) => S().styleLook(plainTheme(sc, over, back), ownStyle(sc, back).words, window.KAIRO_DESIGN_W || 1920, window.KAIRO_DESIGN_H || 1080);
  const plainTheme = (sc, over, back) => {
    const W = window.KAIRO_DESIGN_W || 1920, H = window.KAIRO_DESIGN_H || 1080, look = setTheme(sc);
    return S().wordsOver(back ? S().wordsCentred(look, W, H) : look, over, W, H);
  };
  function setTheme(sc) {
    const all = typeof looks !== 'undefined' ? looks : [];
    const a = across()[sc.id];
    const id = typeof outputThemeMap === 'function' ? outputThemeMap()[a ? a.lead : sc.id] : null;
    return all.find(l => l.id === id) || all[0] || null;
  }
  // When each part starts and how long it runs, as the order of service card counts them: { [part id]: { start: '10:15', length: '20 min' } }.
  // A start is given only where it is known: the service has a start time or has begun, and every part before it has a length.
  function partTimes() {
    const P = window.KairoServicePlan, list = tableSegments(), now = Date.now(), out = {};
    const start = window.KairoServiceStrip?.automatic().startsAt ?? null;
    let known = start != null;
    P.buildPlan(list, start ?? now, now).rows.forEach((r) => {
      const sec = P.lengthSec(r.seg);
      if (r.seg.fixedAt) known = true;
      out[r.seg.id] = { start: known ? P.timeOfDay(r.plannedStartMs) : '', length: sec ? `${Math.max(1, Math.round(sec / 60))} min` : '' };
      if (r.unplanned) known = false;
    });
    return out;
  }
  // The X at the top right of a window, as every dialog in Kairo has it.
  function closeButton(onClick) {
    const x = button('', 'modal-close-btn', () => onClick(), 'Close');
    x.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg><span>Close</span>';
    return x;
  }
  // The same, for the helper (helper_jobs.js), which makes a mood with no window open.
  function moodCtx() {
    if (!overlay) grid = G.gridFor(settings);
    return moodWindowCtx();
  }
  function holdEdit(mid, seen = true) {
    window.KairoLiveEdit.edited(`mood:${mid}`, seen, () => { if (mid === upId()) history.aside(() => showEdited(grid.columns.find(x => x.id === mid))); });
  }
  // What the mood window works with: the parts of the service, the moods, the room, and the pickers the controls share.
  function moodWindowCtx() {
    return {
      el, button, closeButton, section, prop, mediaRow, openMediaPicker, sizeOf, lightsState, makeLightsFollow, openLights, lightLookRow, soundSections,
      backgroundChoices, emptyText, themeOf,
      segments: tableSegments,
      columns: () => grid.columns,
      mood: (mid) => grid.columns.find(x => x.id === mid) || null,
      // The mood that is up (a part running now) changes the pictures and lights as they are: that waits for Save in the window (live_edit.js).
      running: (mid) => mid === upId(),
      edit: (mid, change) => {
        const seen = window.KairoMoodLogic.putsUp(grid.columns.find(x => x.id === mid) || {});
        grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === mid ? Object.assign({}, x, change) : x)) }));
        persist();
        // Held until Save (at once when the mood had nothing up yet), and sent only if that mood is still the one up then (another may have fired meanwhile).
        if (mid === upId()) holdEdit(mid, seen);
      },
      room: () => { readRoom(); return screens.filter(x => x.kind !== 'stage'); },
      monitors: () => screens.filter(x => x.kind === 'stage'),
      // Where Room has each screen, on a floor W by H: { height, spot(screen) }.
      floor: (W, H) => { const items = roomItems(), plan = S().floorPlan(items, W, H, stagePhoto()); return { height: plan.height, spot: (sc) => S().floorSpot(plan, items, sc.id, !!sc.one) }; },
      across,
      fire: (c) => fire(c),
      takeDown: turnOff, pausedBy: () => ((settings.moodUp || {}).paused ? (grid.columns.find(x => x.id === upId()) || {}).name : ''), serviceMoods, setServiceMoods, styleScreen,
      ready: () => (readyMood() || {}).id,
      blankMood: (name) => { const c = G.newColumn({ columns: [] }, name).columns[0]; return Object.assign(c, { every: { layers: {} } }); },
      partTimes, chosenFor,
      setPartMood, moodForPart, newMood, duplicateMood, deleteMood,
      confirmDelete: (anchor, c, then) => confirmDeletePopover(anchor, window.KairoMoodLogic.deleteQuestion(c, tableSegments()), then),
      host: () => overlay.querySelector('.ls-panel'), tabs: stageBar, nothingPicked, back: () => (wayBack ? goBack : null),
      closed: render,
    };
  }
  // ── Style this screen: the mood editor on one screen (or the canvas it shares a picture with), kept as the screen's own ──
  // The screen is handed over as a mood of one; what is changed is saved to it and goes to the output at once.
  function styleScreen(id, step) { window.KairoMoodEditor?.open(styleCtx(id), 'screen', step); }
  function styleCtx(id) {
    const MC = window.KairoMoodColors;
    const find = () => { readRoom(); return screens.find(x => x.id === id) || null; };
    const shared = () => across()[id] || null;
    const ids = () => (shared() || { members: [id] }).members;
    const kept = () => S().sharedStyle(S().cleanScreenStyles(settings.screenStyles), ids()).words;
    const mineNow = () => { const a = shared(); return a ? a.canvas.media : (S().cleanSetup(settings.screenSetup)[id] || {}).media || null; };
    const colorsOf = (m) => (m && m.tint ? Object.fromEntries(MC.KEYS.map((k, i) => [k, m.tint[i]])) : null);
    const beside = (sc) => S().mediaCanvas(canvases(), sc);   // the canvas a screen follows when it has no picture of its own
    // What the Media tab has up: it plays behind the words where no mood's background does.
    const mediaUp = () => (typeof liveMediaSrc === 'string' && liveMediaSrc ? { kind: isVideoLayerSrc(liveMediaSrc) ? 'file' : 'picture', src: liveMediaSrc, tint: liveMediaTint || undefined, name: decodeURIComponent(liveMediaSrc.split('?')[0].split('/').pop()).replace(/\.[^.]+$/, '') } : null);
    function mood() {
      const sc = find();
      if (!sc) return null;
      const a = shared(), m = mineNow(), style = ownStyle(sc), behind = !a && beside(sc) ? beside(sc).media : null;
      const picture = m ? Object.assign({}, m, m.tint && { tint: true }) : null, up = backgroundOn(id), main = behind || up || mediaUp();
      const row = Object.assign({ built: true, layers: Object.assign({}, sc.shows.layers) }, style.words && { words: style.words }, style.overlay && { overlay: style.overlay });
      const bin = !behind && !up;   // from the Media Bin: a slide's own background covers it
      const cells = Object.assign({}, main && main.src && { background: { kind: main.kind, path: main.src, name: main.name, tint: main.tint, bin } }, style.overlays && { overlay: { kind: 'overlays', ids: style.overlays } });
      if (a) return { name: a.canvas.name, colors: colorsOf(m), cells, screens: {}, canvases: { [a.canvas.id]: Object.assign(row, picture ? { plays: 'media', media: picture } : { plays: a.canvas.followsMain ? 'main' : 'none' }) } };
      return { name: sc.name, colors: colorsOf(m), cells, canvases: {}, screens: { [id]: Object.assign(row, picture && { media: picture }) } };
    }
    function setStyle(change) {
      const patch = { screenStyles: S().withScreenStyle(settings, ids(), change) };
      Object.assign(settings, patch);
      saveSettingsPatch(patch);
      applyOutputStyles();
    }
    function setPicture(media, plays) {
      const a = shared(), had = mineNow();
      keepOwn(a ? a.canvas.id : id, media);
      const next = media ? Object.assign({}, media, { loop: true, at: had && had.src === media.src ? had.at : Date.now() }) : null;
      if (a) { saveCanvases(canvases().map(c => (c.id === a.canvas.id ? S().cleanCanvas(Object.assign({}, c, { media: next, followsMain: plays !== 'none' })) : c))); return; }
      settings.screenSetup = S().withSetup(settings, id, { media: next });
      saveSettingsPatch({ screenSetup: settings.screenSetup });
      applyOutputCanvases();
      paintPreviewEmpty();
    }
    // The screen shows something now (any layer up, a countdown included, or a background playing): its changes wait for Save in
    // the window.
    function onScreenNow() {
      if (Object.values(screenLayers).some(Boolean)) return true;
      const own = ids().some(x => { const sc = screens.find(y => y.id === x), c = sc && beside(sc); return !!(c && c.media); });
      return !!(liveOn(ids()) || mineNow() || own || ids().some(backgroundOn));
    }
    // Saved and drawn in the window as it goes; sent to the screens at once, or held (live_edit.js) when it is on screen.
    const edit = (_, change) => hold(() => apply(change));
    const pickTheme = (themeId) => hold(() => pickOutputTheme(id, themeId));
    function hold(change) {
      const key = `style:${ids().join(',')}`;
      if (!onScreenNow()) {
        change();
        // The screen went off with a change held: this edit is sent at once, and the hold ends, so sentSettings stops withholding.
        if (window.KairoLiveEdit.keys('style').includes(key)) window.KairoLiveEdit.commit(key);
        return;
      }
      holdStyleBefore(key, ids(), shared() ? [shared().canvas.id] : []);
      window.KairoLiveEdit.run(change);
      window.KairoLiveEdit.edited(key, true, () => { applyOutputThemes(); applyOutputStyles(); applyOutputLayers(); applyOutputCanvases(); });
    }
    function apply(change) {
      const was = mood(), next = Object.assign({}, was, change), a = shared();
      const row = (m) => (a ? m.canvases[a.canvas.id] : m.screens[id]) || {};
      const from = row(was), to = row(next), same = (x, y) => JSON.stringify(x || null) === JSON.stringify(y || null);
      if (change.cells && !same(was.cells.overlay, next.cells.overlay)) {
        const pick = next.cells.overlay ? next.cells.overlay.ids : null;
        setStyle({ overlays: pick });
        if (pick && pick.length) ids().forEach(x => { const s = screens.find(y => y.id === x); if (s && !s.shows.layers.overlay) setOutputLayer(x, 'overlay', true); });
      }
      const style = {};
      ['words', 'overlay'].forEach(k => { if (!same(from[k], to[k])) style[k] = to[k] || null; });
      if (Object.keys(style).length) setStyle(style);
      Object.keys(to.layers || {}).forEach(k => { if (to.layers[k] !== from.layers[k]) ids().forEach(x => setOutputLayer(x, k, to.layers[k])); });
      const dress = (r, m) => (r.media && typeof r.media === 'object' ? MC.dressed(r.media, m.colors) : null);
      const pic = dress(to, next);
      if (!same(dress(from, was), pic) || from.plays !== to.plays) setPicture(pic, to.plays);
    }
    const alone = (sc) => (across()[sc.id] ? sc : Object.assign({}, sc, { canvas: null }));   // on a canvas by name only: set as a screen of its own
    return {
      el, closeButton, button, section, prop, numBox, pair, mediaRow, mediaName,
      sizeOf: (sc) => { const z = sizeOf(sc); return S().wordsSize(S().cleanSetup(settings.screenSetup)[sc.id], z.w, z.h); },   // the piece its words go on
      canvases, across, overlays: () => overlayList, overlayLayer, editOverlays,
      mood, edit, pickTheme, themeOf: plainTheme,
      slidesAs: () => S().wayFor(kept()),
      room: () => { find(); return screens.filter(x => ids().includes(x.id)).map(alone); },
      backgroundChoices: (type) => (type === 'canvas' ? [['Same as main', 'main'], ['Nothing', 'none']] : [[sameAs(), undefined]]),
      emptyText: () => { const own = mineNow() ? null : chosenFor(shared() ? shared().canvas.id : id); return { keep: own ? `${mediaName(own)}, after this mood` : sameAs() }; },
      fromMood: () => { const a = shared(); return fromMood(a ? { canvas: a.canvas, members: a.members } : { screen: id }); },
      live: () => liveOn(ids()),
      onScreen: onScreenNow,
      closed: () => { render(); window.KairoMoodWindow?.redraw(); },   // Moods shows each screen with its style
      revertHeld: revertHeldStyle,
    };
    function sameAs() { const sc = find(), c = sc && !shared() && beside(sc); return c ? `Same as ${c.name}` : 'Same as main'; }
  }
  // What is on one of these screens now (display.html KairoOutputNow), read from its live copy in the room. Null: nothing.
  function liveOn(list) {
    for (const id of list) {
      const o = allConfiguredOutputs().find(x => x.id === id);
      const f = o && document.querySelector(`.ss-stage iframe[src*="output=${CSS.escape(encodeURIComponent(monitorPageKey(o)))}&"]`);
      try { const now = f && f.contentWindow.KairoOutputNow && f.contentWindow.KairoOutputNow(); if (now && (now.look || now.image)) return now; } catch { /* still loading */ }
    }
    return null;
  }
  // The overlays from Settings → Overlays as one screen shows them: the ones that are up and that it may show. Null when there
  // is nothing to draw.
  function overlayLayer(sc, cv) {
    const on = sc.shows && sc.shows.layers && sc.shows.layers.overlay === false ? [] : S().overlaysHere(overlayList, ownStyle(sc).overlays).filter(o => o.live);
    const live = cv ? S().overlaysAcross(on, cv.width, cv.height) : on;
    if (!live.length) return null;
    const n = el('div', 'mood-overlays');
    window.KairoOverlays.render(n, live);
    return n;
  }
  // Overlays are made and placed in Settings → Overlays; what changes there comes back through overlaysChanged.
  function editOverlays() {
    document.getElementById('settings-btn')?.click();
    document.querySelector('.settings-nav-item[data-pane="overlays"]')?.click();
  }
  function overlaysChanged(items) {
    overlayList = items || [];
    outputsChanged();
    window.KairoMoodEditor?.redraw();
  }
  // ── The stage: every screen in the room, to scale, in room order ──
  // Each screen is a live copy of its output (the Monitor's buildMonitorFrame, app_preview.js); Preview lays the cue
  // picked over it, drawn the way that screen will show it (a screen on a canvas shows its part). Screens on one canvas
  // are drawn as one wall. The stage is built once per opening and updated in place: a frame taken out of the page
  // reloads, so screens are never rebuilt or moved on a render.
  let stage = null;                // { host, nodes: key → node, items, ro }
  function disposeStage() {
    if (!stage) return;
    clearInterval(stage.liveTimer);
    stage.ro.disconnect();
    stage.nodes.forEach(n => { try { disposeMonitorFrames(n); } catch { /* already gone */ } });
    stage = null;
  }
  const obsOutput = () => (typeof allConfiguredOutputs === 'function' ? allConfiguredOutputs().find(x => x.type === 'obs') : null);
  const outputOf = (sc) => (typeof allConfiguredOutputs === 'function' ? allConfiguredOutputs().find(x => x.id === sc.id) : null);
  function sizeOf(sc) {
    const o = outputOf(sc);
    const r = o && typeof monitorResolution === 'function' ? monitorResolution(o) : null;
    return { w: (r && r.w) || sc.size.width || 1920, h: (r && r.h) || sc.size.height || 1080 };
  }
  // Words, a timer or a picture on the output page itself (same origin, so its document can be read).
  function hasLiveContent(frame) {
    let doc = null;
    try { doc = frame && frame.contentDocument; } catch { return false; }
    if (!doc || !doc.body) return false;
    try { if (frame.contentWindow.KairoOutputNow && frame.contentWindow.KairoOutputNow()) return true; } catch { /* still loading */ }
    // A countdown, a Monitor's clock and a message are on the screen as much as a verse is.
    if ([...doc.querySelectorAll('[data-binding="verse"],[data-binding="verse_translated"],#timer-layer,#area-layer > *,#monitor-look [data-binding],.cv-clock,.cv-timer')].some(n => n.textContent.trim() && n.offsetWidth > 0 && n.ownerDocument.defaultView.getComputedStyle(n).visibility !== 'hidden')) return true;
    return [...doc.querySelectorAll('video, img')].some(m => m.offsetWidth > 0 && (m.currentSrc || m.src));
  }
  // Why a screen shows what it shows, in one line: the mood up, its picture, its words.
  function whyText(sc, part) {
    const seg = tableSegments().find(x => x.status === 'live');
    const up = upId(), putUp = up && grid.columns.find(x => x.id === up), left = !!(putUp && (clipHeld[sc.id] || !S().moodRow(G.columnPlan(putUp), sc.id, across()))), mood = !left && putUp;
    if (sc.kind === 'stage') return 'Its own design. Moods don’t change it';
    const own = (S().cleanSetup(settings.screenSetup)[sc.id] || {}).media;
    const cv = part ? S().mediaCanvas(canvases(), sc) : null;
    const pic = own ? mediaName(own) : cv && cv.media ? mediaName(cv.media) : cv && !cv.followsMain ? 'No picture' : left && backgroundOn(sc.id) ? 'Left as it was' : backgroundOn(sc.id) ? mediaName(backgroundOn(sc.id)) : mood && ((mood.cells || {}).background || {}).kind === 'none' ? 'No picture' : themeBackHere(sc) ? 'Theme background' : 'No background';
    // Slides and songs with their words and pictures both hidden here (Style this screen) show nothing: the caption says so.
    const hide = ((S().cleanScreenStyles(settings.screenStyles)[sc.id] || {}).words || {}).hide || [];
    const bare = sc.shows.layers.slide && hide.includes('words') && hide.includes('pictures');
    const on = ['bible', 'slide', 'timer', 'media'].filter(k => layerOn([sc.id], { id: k }).on && !(bare && k === 'slide')).map(layerName);
    const back = serviceMoods() && seg && !cueOf(seg) && chosenFor(part ? (sc.canvas || {}).id : sc.id);   // the part has no mood: the screen is on its own again
    return [mood && !back ? mood.name : '', pic, on.length === 4 ? 'Shows everything' : on.length ? on.join(', ') : 'No words', bare ? `${layerName('slide')} hidden` : ''].filter(Boolean).join(' · ');
  }
  // With nothing up a screen shows its theme, dimmed, with words to stand in for a verse; a mood's theme and colours are in it while
  // one is up. What is live is never dimmed, and hides this (ss-live-up).
  const IDLE = { verseText: 'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.', referenceText: 'John 3:16', translatedText: '' };
  // `size`: one piece of an LED wall, often too narrow for the theme as it was drawn: its background alone.
  function idleLook(sc, size) {
    const layers = (sc.shows || {}).layers || {}, look = themeOf(sc, null, false);
    if (!look) return null;
    const noWords = !!size || (layers.bible === false && layers.slide === false);
    return Object.assign({}, look, size ? { canvasSize: size } : {}, { layers: (look.layers || []).filter(l => l.type === 'background' || !noWords) });
  }
  // Whether the theme's own background comes with the words on a screen.
  function themeBackHere(sc) {
    const look = setTheme(sc);
    return !!look && (look.layers || []).some(l => l.type === 'background' && l.visible !== false);
  }
  function idleBox() {
    const air = el('div', 'ss-pic ss-air'), host = el('div', 'ss-idle');
    air.append(host, el('span', 'ss-idle-note', 'Nothing on screen'));
    air._paint = () => {
      const paint = window.KairoService && window.KairoService.paintLookLayers;
      if (!paint || !host.clientWidth || !host.clientHeight) return;
      const key = `${host.clientWidth}x${host.clientHeight}|${air._key}`;
      if (host._drawn === key) return;
      host._drawn = key;
      if (air._look) paint(host, air._look, {}, IDLE, { still: true }); else host.replaceChildren();
    };
    new ResizeObserver(air._paint).observe(air);
    return air;
  }
  function updateIdle(b, sc, size) {
    const air = b.querySelector(':scope > .ss-air');
    if (!air) return;
    air._look = idleLook(sc, size);
    air._key = JSON.stringify(air._look);
    air._paint();
  }
  function screenBox(sc) {
    const b = el('div', 'ss-scr');
    b.setAttribute('role', 'button'); b.tabIndex = 0;
    b.addEventListener('click', (e) => { e.stopPropagation(); pickScreen(sc.id, e); });
    onRightClick(b, () => screenMenu(screens.find(x => x.id === sc.id) || sc));
    onDoubleClick(b, sc);
    b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); pickScreen(sc.id, e); } });
    b.append(idleBox(), el('span', 'ss-tag', ''), el('span', 'ss-grip', ''));
    return b;
  }
  // One piece of an LED processor's feed on the stage: that part of the screen's live copy, filling the card.
  function panelBox(sc, p) {
    const b = el('div', 'ss-scr ss-panel');
    b.setAttribute('role', 'button'); b.tabIndex = 0;
    const pick = () => { screenId = sc.id; panelId = b.dataset.panel; focus = 'screen'; render(); };
    b.addEventListener('click', (e) => { e.stopPropagation(); pick(); });
    b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); pick(); } });
    b.dataset.panel = p.id;
    onRightClick(b, () => { panelId = b.dataset.panel; return screenMenu(screens.find(x => x.id === sc.id) || sc); });
    onDoubleClick(b, sc);
    b.append(el('div', 'ss-pcrop'), idleBox(), el('span', 'ss-num', ''), el('span', 'ss-tag', ''), el('span', 'ss-grip', ''));
    return b;
  }
  function updatePanelBox(b, it) {
    const sc = it.screen, p = it.panel;
    b.classList.toggle('sel', sc.id === screenId && focus === 'screen' && panelId === p.id);
    b.classList.toggle('off', !onAir(sc));
    const tag = b.querySelector('.ss-tag');
    tag.replaceChildren(el('span', 'ss-piece', `${p.name} · `), document.createTextNode(sc.name), el('span', 'ss-why', it.words ? 'Words go here' : 'Video only'));
    b._name = `${sc.name}: ${p.name}`;
    b.setAttribute('aria-label', b._name);
    const feed = sizeOf(sc);
    b.querySelector(':scope > .ss-air').hidden = !it.words;   // the other pieces show video only
    if (it.words) updateIdle(b, sc, { w: Math.round(p.out.w * feed.w), h: Math.round(p.out.h * feed.h) });
    b.querySelector('.ss-num').textContent = String(piecesOf(sc).findIndex(x => x.id === p.id) + 1);
    const crop = b.querySelector('.ss-pcrop');
    const o = outputOf(sc);
    const z = sizeOf(sc), key = o ? `${o.id}|${z.w}x${z.h}` : '';
    if (crop.dataset.frame !== key) {
      crop.replaceChildren();
      if (o && typeof monitorPageKey === 'function') {
        const f = el('iframe');
        f.src = `/display.html?output=${encodeURIComponent(monitorPageKey(o))}&monitor=1`;
        f.title = `${o.name} — live`; f.tabIndex = -1;
        Object.assign(f.style, { width: `${z.w}px`, height: `${z.h}px` });
        crop.appendChild(f);
      }
      crop.dataset.frame = key;
    }
    // The panel's part of the feed, stretched to the card (the card has the panel's shape).
    const f = crop.querySelector('iframe');
    if (f) {
      const fit = () => {
        const sx = crop.clientWidth / Math.max(1, p.out.w * z.w), sy = crop.clientHeight / Math.max(1, p.out.h * z.h);
        f.style.transform = `translate(${-p.out.x * z.w * sx}px, ${-p.out.y * z.h * sy}px) scale(${sx}, ${sy})`;
      };
      crop._fit = fit;
      if (!crop._ro) { crop._ro = new ResizeObserver(() => crop._fit && crop._fit()); crop._ro.observe(crop); }
      fit();
    }
  }
  function updateBox(b, sc, part) {
    b.classList.toggle('sel', isPicked(sc.id));
    b.classList.toggle('off', !onAir(sc));
    // The picture keeps its true colours; a screen not sent anywhere says so under it.
    const live = onAir(sc);
    b._name = live ? sc.name : `${sc.name}: ${offText(sc)}`;
    b.setAttribute('aria-label', b._name);
    const tag = b.querySelector('.ss-tag');
    tag.replaceChildren(document.createTextNode(live ? sc.name : `${sc.name} · ${offText(sc)}`), el('span', 'ss-why', whyText(sc, part)));
    // The live copy: made once, again only when the output's size changes.
    const o = outputOf(sc);
    const z = sizeOf(sc), key = o ? `${o.id}|${z.w}x${z.h}` : '';
    if (b.dataset.frame !== key) {
      b.querySelectorAll(':scope > .monitor-frame-fit').forEach(n => { try { disposeMonitorFrames(n); } catch { /* gone */ } n.remove(); });
      if (o && typeof buildMonitorFrame === 'function') b.prepend(buildMonitorFrame(o));
      b.dataset.frame = key;
      b.dataset.shape = ''; b.dataset.photoShape = '-';
    }
    updateIdle(b, sc);
    // The screen's shape on what it shows (not its name), so the overlap of blended projectors and an odd-shaped wall
    // look on the stage as in the room. The live copies here do not mask themselves (display.html, monitor copies).
    const shapeKey = JSON.stringify(sc.shape) + `|${z.w}x${z.h}`;
    if (b.dataset.shape !== shapeKey && !b.classList.contains('ss-shaped')) {
      const m = S().maskLayers(sc.shape, z.w, z.h, typeof authedMediaUrl === 'function' ? authedMediaUrl : null);
      b.querySelectorAll(':scope > .monitor-frame-fit, :scope > .ss-pic').forEach(n => S().applyMask(n.style, m));
      b.classList.toggle('shaped', !!m);
      b.dataset.shape = shapeKey;
    }
  }
  // Room: drag a screen (or a canvas) to where it stands, or its corner to size it; edges and centres snap to the
  // others. Only the drawing changes, never what a screen shows. The first drag keeps every screen where it was drawn.
  function dragOnStage(host) {
    let justDragged = false;
    host.addEventListener('click', (e) => { if (justDragged) { e.stopPropagation(); e.preventDefault(); justDragged = false; } }, true);
    // A click on the empty stage lets go of what is picked.
    host.addEventListener('click', (e) => { if (!e.target.closest('.ss-scr, .ss-wall')) pickScreens([]); });
    // Empty stage: drag a box to pick every screen it touches (Shift, Command or Ctrl adds to what is picked).
    function marquee(e) {
      const base = host.getBoundingClientRect(), from = { x: e.clientX - base.left, y: e.clientY - base.top };
      const had = e.shiftKey || e.metaKey || e.ctrlKey ? (focus === 'several' ? [...several] : focus === 'screen' && screenId ? [screenId] : []) : [];
      const screenOf = (k) => (k.startsWith('s:') ? k.slice(2) : k.includes('>') ? k.split('>')[1] : null);
      const boxes = [...stage.nodes].map(([k, n]) => {
        const id = screenOf(k), r = n.getBoundingClientRect();
        return id ? { id, node: n, x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height } : null;
      }).filter(Boolean);
      const band = el('div', 'ss-marquee');
      let moved = false, hits = [];
      const move = (ev) => {
        const to = { x: ev.clientX - base.left, y: ev.clientY - base.top };
        if (!moved && Math.hypot(to.x - from.x, to.y - from.y) < 4) return;
        if (!moved) { moved = true; host.appendChild(band); }
        Object.assign(band.style, { left: `${Math.min(from.x, to.x)}px`, top: `${Math.min(from.y, to.y)}px`, width: `${Math.abs(to.x - from.x)}px`, height: `${Math.abs(to.y - from.y)}px` });
        hits = S().marqueeHits({ x1: from.x, y1: from.y, x2: to.x, y2: to.y }, boxes);
        boxes.forEach(b => b.node.classList.toggle('sel', hits.includes(b.id) || had.includes(b.id)));
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        band.remove();
        if (!moved) return;
        justDragged = true;
        setTimeout(() => { justDragged = false; }, 0);
        pickScreens(had.concat(hits.filter(id => !had.includes(id))));
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      e.preventDefault();
    }
    host.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !stage) return;
      let top = e.target;
      while (top && top.parentElement !== host) top = top.parentElement;
      const key = top && [...stage.nodes].find(([, n]) => n === top)?.[0];
      if (!key && e.target === host) { marquee(e); return; }
      if (!key || tab !== 'stage') return;   // in Room a screen is only picked
      const sizing = !!e.target.closest('.ss-grip');
      const start = { x: e.clientX, y: e.clientY, l: top.offsetLeft, t: top.offsetTop, w: top.offsetWidth, h: top.offsetHeight };
      const others = [...stage.nodes].filter(([k, n]) => k !== key && n.parentElement === host).map(([, n]) => ({ x: n.offsetLeft, y: n.offsetTop, w: n.offsetWidth, h: n.offsetHeight }));
      const guides = [];
      const clearGuides = () => guides.splice(0).forEach(g => g.remove());
      let moved = false;
      const move = (ev) => {
        const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
        if (!moved && Math.hypot(dx, dy) < 4) return;
        if (!moved) { moved = true; stage.drag = key; host.classList.add('ss-dragging'); }
        clearGuides();
        if (sizing) {
          const w = Math.max(24, start.w + dx);
          Object.assign(top.style, { width: `${Math.round(w)}px`, height: `${Math.round(w * start.h / start.w)}px` });
          return;
        }
        const sn = S().snap({ x: start.l + dx, y: start.t + dy, w: start.w, h: start.h }, others, 6);
        Object.assign(top.style, { left: `${Math.round(sn.x)}px`, top: `${Math.round(sn.y)}px` });
        sn.lines.forEach(l => {
          const g = el('div', 'ss-guide ss-guide-' + l.axis);
          g.style[l.axis === 'x' ? 'left' : 'top'] = `${Math.round(l.at)}px`;
          host.appendChild(g); guides.push(g);
        });
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        clearGuides();
        if (!moved) return;
        justDragged = true;
        setTimeout(() => { justDragged = false; }, 0);
        host.classList.remove('ss-dragging');
        keepStage();
        stage.drag = null;
        render();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      e.preventDefault();
    });
  }
  // Every screen's place as drawn now, in stage units, saved (screens in screenSetup, a canvas on itself).
  function keepStage() {
    const map = stage.fit || { k: stage.host.clientWidth || 1, ox: 0, oy: 0 };
    const at = (n, it) => {
      const was = S().cleanStage(it.stage) || {};
      const p = { x: (n.offsetLeft - map.ox) / map.k, y: (n.offsetTop - map.oy) / map.k, w: n.offsetWidth / map.k };
      if (was.h) p.h = n.offsetHeight / map.k;
      if (was.cells) p.cells = was.cells;
      return p;
    };
    let setup = S().cleanSetup(settings.screenSetup), list = canvases();
    stage.items.forEach(it => {
      const n = stage.nodes.get(it.id);
      if (!n) return;
      if (it.panel) {
        const ps = (setup[it.screen.id] || {}).panels || [];
        setup = S().withSetup({ screenSetup: setup }, it.screen.id, { panels: ps.map(x => (x.id === it.panel.id ? Object.assign({}, x, { stage: at(n, it) }) : x)) });
      }
      else if (it.screen) setup = S().withSetup({ screenSetup: setup }, it.screen.id, { stage: at(n, it) });
      else list = list.map(c => (c.id === it.canvas.id ? S().cleanCanvas(Object.assign({}, c, { stage: at(n, it) })) : c));
    });
    settings.screenSetup = setup; settings.screenCanvases = list;
    saveSettingsPatch({ screenSetup: setup, screenCanvases: list });
    if (typeof applyOutputCanvases === 'function') applyOutputCanvases();   // panels: the video follows where they stand
  }
  // Back to rows: every hand-placed position forgotten.
  function arrangeStage() {
    const setup = S().cleanSetup(settings.screenSetup);
    Object.keys(setup).forEach(id => { setup[id].stage = null; setup[id].panels = setup[id].panels.map(p => Object.assign({}, p, { stage: null })); });
    const list = canvases().map(c => S().cleanCanvas(Object.assign({}, c, { stage: null })));
    settings.screenSetup = setup; settings.screenCanvases = list;
    saveSettingsPatch({ screenSetup: setup, screenCanvases: list });
    if (typeof applyOutputCanvases === 'function') applyOutputCanvases();
    render();
  }
  // Photo setup (optional): every screen lit in its own colour; one photo of the stage finds where each stands. The photo
  // stays behind the stage drawing. A drawing of a modelled stage goes in the same way; its screens are dragged onto it.
  const stagePhoto = () => {
    const p = settings.stagePhoto;
    return p && typeof p.src === 'string' && p.src.startsWith('/api/media/') && p.w > 0 && p.h > 0 ? p : null;
  };
  // Scan a photo opens on the photo when there is one; otherwise it asks for one first. Every screen is lit in its own
  // colour meanwhile, so the colours name the screens in the photo and show the operator which is which.
  function openPhotoSetup() {
    const T = window.KairoTestPatterns;
    const lit = screens.slice(0, T.FIND.length);
    lit.forEach((sc, i) => setPattern(sc.id, 'find-' + i));
    const ph = stagePhoto();
    showNumbers(false);
    const m = photoPage();
    if (ph) { photoEditor(m, ph, null, lit); return; }
    askForPhoto(m, lit);
  }
  // The photo over the whole of Stage setup, with the parts of formModal its pages are made of.
  function photoPage() {
    const box = el('div', 'ss-scan'), h = el('h2', 'ss-scan-title', '');
    const body = el('div', 'ss-scan-body'), foot = el('div', 'ss-scan-foot');
    const onKey = (e) => { if (e.key !== 'Escape') return; e.stopPropagation(); if (m.menu && m.menu.isConnected) m.menu.remove(); else m.close(); };
    const m = { box, h, body, foot, menu: null, close() { if (scan !== m) return; scan = null; clearPatterns(); if (m.onClose) m.onClose(); document.removeEventListener('keydown', onKey, true); render(); } };
    box.append(h, body, foot);
    document.addEventListener('keydown', onKey, true);
    scan = m;
    render();
    return m;
  }
  // A modal shell: title, body, footer, closed by Escape, the shade or close(); onClose runs once.
  function formModal(title, onClose) {
    const prev = document.activeElement;
    const modal = el('div', 'modal ss-looks-modal');
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', title);
    const box = el('div', 'modal-content ss-looks');
    const head = el('div', 'modal-header'); const h = el('h2', '', title); head.append(h);
    const body = el('div', 'modal-body ss-lk-body');
    const foot = el('div', 'modal-footer');
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); if (!m.menu || !m.menu.isConnected) m.close(); else m.menu.remove(); } };
    const m = {
      modal, box, head, h, body, foot, menu: null,
      close() { if (!modal.isConnected) return; onClose && onClose(); m.onClose && m.onClose(); modal.remove(); document.removeEventListener('keydown', onKey, true); if (prev && prev.isConnected) prev.focus({ preventScroll: true }); },
    };
    box.append(head, body, foot);
    const shade = el('div', 'modal-overlay'); shade.addEventListener('mousedown', () => { m.close(); });
    modal.append(shade, box);
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(modal);
    return m;
  }
  function askForPhoto(m, lit) {
    const T = window.KairoTestPatterns;
    m.box.classList.add('ss-scan-ask');
    m.h.textContent = 'Scan a photo';
    m.body.replaceChildren(el('p', 'ss-ph-lead', 'Each screen now shows its own colour. Take one photo of the stage from the back of the room, front and centre, then add it here.'));
    const legend = el('div', 'ss-ph-legend');
    lit.forEach((sc, i) => { const r = el('div', 'ss-ph-row'); const sw = el('span', 'ss-ph-sw'); sw.style.background = T.FIND[i]; r.append(sw, el('span', '', sc.name)); legend.appendChild(r); });
    m.body.appendChild(legend);
    m.body.appendChild(el('p', 'ts-props-hint ss-hint', 'A drawing of your stage works too. You’ll point out each screen on it next.'));
    const status = el('p', 'setting-hint ss-ph-status', '');
    m.body.appendChild(status);
    const file = el('input'); file.type = 'file'; file.accept = 'image/*'; file.hidden = true;
    const add = button('Add photo', 'modal-btn primary', () => file.click());
    file.addEventListener('change', async () => {
      const f = file.files && file.files[0];
      if (!f) return;
      add.disabled = true; status.textContent = 'Adding your photo…';
      try {
        const img = await createImageBitmap(f);
        const ph = await keepPhoto(img);
        settings.stagePhoto = ph; saveSettingsPatch({ stagePhoto: ph });   // kept now, so the editor can be left and come back to
        if (scan !== m) return;   // left while it was being added
        m.box.classList.remove('ss-scan-ask');
        photoEditor(m, ph, img, lit);
      } catch (err) {
        kairoLogFailure('stage-photo-failed')(err);
        status.textContent = 'That photo couldn’t be used. Try another.';
        add.disabled = false;
      }
    });
    m.foot.replaceChildren(button('Cancel', 'modal-btn secondary', () => m.close()), add);
    m.box.appendChild(file);
    add.focus({ preventScroll: true });
  }
  // A copy of the photo up to 1600 wide in the Media Bin. -> { src, w, h }
  async function keepPhoto(img) {
    const c = document.createElement('canvas');
    c.width = Math.min(1600, img.width); c.height = Math.max(1, Math.round(c.width * img.height / img.width));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const data = c.toDataURL('image/jpeg', 0.85).split(',')[1];
    const r = await fetch(`${SERVER}/api/media/bin/upload`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: 'Stage photo.jpg', dataBase64: data }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.name) throw new Error('upload ' + r.status);
    return { src: `/api/media/bin/file/${encodeURIComponent(d.name)}`, w: c.width, h: c.height };
  }
  // Every display a photo area can be: each screen, or each panel of a screen split into panels.
  function photoTargets(lit) {
    const T = window.KairoTestPatterns;
    const setup = S().cleanSetup(settings.screenSetup);
    const out = [];
    screens.forEach(sc => {
      const i = lit.indexOf(sc), color = i >= 0 ? T.FIND[i] : null;
      const ps = (setup[sc.id] || {}).panels || [];
      if (ps.length) ps.forEach(p => out.push({ key: `p:${sc.id}:${p.id}`, name: `${sc.name} · ${p.name}`, color, sc, panel: p }));
      else out.push({ key: 's:' + sc.id, name: sc.name, color, sc });
    });
    return out;
  }
  // Object selection on the stage photo, read once by the model on Kairo's server (MobileSAM), as in a photo editor's
  // object selection tool: point at a thing and it lights up; click it, or drag a box round it, to select it. Shift adds
  // another thing to the selection, Alt takes one away. Smaller and Bigger step through what the model saw at the
  // last click (a word on a screen, the screen, the whole wall). × or Delete removes a selection. Ctrl or ⌘ with the
  // wheel (or a pinch) zooms; Space and drag pans.
  async function photoEditor(m, ph, img, lit) {
    m.h.textContent = 'Place your screens';
    const targets = photoTargets(lit);
    const sels = [];   // { steps, key, url, box, cells, sizes, size, hit: ImageData, busy }
    let active = -1, ready = false;
    const post = (path, body) => fetch(`${SERVER}/api/photo/select/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then(r => r.json().then(d => (r.ok ? d : Promise.reject(new Error(d.message || r.status)))));
    // What was selected on this photo before comes back as it was selected.
    const saved = (ph.selections && typeof ph.selections === 'object') ? ph.selections : {};
    targets.forEach(t => { const st = saved[t.key]; if (Array.isArray(st) && st.length) sels.push({ steps: st, key: t.key }); });

    const view = el('div', 'ss-pe-view');
    const frame = el('div', 'ss-pe-frame');
    frame.style.aspectRatio = `${ph.w} / ${ph.h}`;
    const photo = el('img', 'ss-pe-img'); photo.alt = 'Your stage'; photo.src = authedMediaUrl(ph.src); photo.draggable = false;
    const hover = el('canvas', 'ss-pe-hover');
    const scan = el('div', 'ss-pe-scan'); scan.appendChild(el('span', '', 'Reading your photo…'));
    frame.append(photo, hover, scan);
    view.appendChild(frame);
    // Zoom: the photo grows inside the view, which scrolls; the outlines and names keep their size.
    let zoom = 1;
    const zoomLabel = el('span', 'ss-pe-zoom-n', '100%');
    const fitWidth = () => Math.min(view.clientWidth, view.clientHeight * ph.w / ph.h);
    function setZoom(z, cx, cy) {
      const r = view.getBoundingClientRect();
      const ax = cx == null ? r.width / 2 : cx - r.left, ay = cy == null ? r.height / 2 : cy - r.top;
      const fx = (view.scrollLeft + ax) / frame.offsetWidth, fy = (view.scrollTop + ay) / frame.offsetHeight;
      zoom = Math.max(1, Math.min(8, z));
      frame.style.width = `${Math.round(fitWidth() * zoom)}px`;
      view.classList.toggle('zoomed', zoom > 1);
      view.scrollLeft = fx * frame.offsetWidth - ax; view.scrollTop = fy * frame.offsetHeight - ay;
      zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    }
    const zoomBar = el('div', 'ss-pe-zoom');
    zoomBar.append(button('−', 'ss-pe-zb', () => setZoom(zoom / 1.5), 'Zoom out'), zoomLabel, button('+', 'ss-pe-zb', () => setZoom(zoom * 1.5), 'Zoom in'), button('Fit', 'ss-pe-zb', () => setZoom(1), 'See the whole photo'));
    view.addEventListener('wheel', (e) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); setZoom(zoom * Math.exp(-e.deltaY / 200), e.clientX, e.clientY); }, { passive: false });
    const ro = new ResizeObserver(() => setZoom(zoom)); ro.observe(view);

    const head = el('div', 'ss-pe-head');
    head.append(el('p', 'ts-props-hint ss-hint', 'Click a screen or drag a box round it. Shift adds to it, Alt takes away.'), zoomBar);
    const count = el('span', 'ss-dim', '');
    m.body.replaceChildren(head, view);
    const photoName = decodeURIComponent(ph.src.split('/api/media/bin/file/')[1] || '');
    const start = post('start', { photo: photoName }).then(() => { ready = true; scan.remove(); })
      .catch(err => { kairoLogFailure('stage-photo-select-failed')(err); scan.replaceChildren(el('span', '', 'Object selection isn’t available here.')); scan.classList.add('off'); });
    const onKey = (e) => {
      if (/INPUT|TEXTAREA/.test(document.activeElement && document.activeElement.tagName)) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && sels[active]) { e.preventDefault(); remove(active); }
      if (e.key === ' ') { e.preventDefault(); view.classList.toggle('pan', e.type === 'keydown'); }
    };
    document.addEventListener('keydown', onKey); document.addEventListener('keyup', onKey);
    m.onClose = () => { ro.disconnect(); document.removeEventListener('keydown', onKey); document.removeEventListener('keyup', onKey); post('done').catch(() => {}); };

    // A mask picture -> its outline drawn (tint and edge), its lit cells for the stage, and a hit map for clicks.
    const load = (url) => new Promise(res => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = url; });
    function paint(cv, im, fill, edge) {
      cv.width = im.width; cv.height = im.height;
      const g = cv.getContext('2d'); g.drawImage(im, 0, 0);
      const src = g.getImageData(0, 0, cv.width, cv.height), d = src.data, w = cv.width, h = cv.height;
      const out = g.createImageData(w, h), o = out.data;
      const on = (x, y) => x >= 0 && y >= 0 && x < w && y < h && d[(y * w + x) * 4 + 3] > 127;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        if (!on(x, y)) continue;
        const i = (y * w + x) * 4, rim = !on(x - 1, y) || !on(x + 1, y) || !on(x, y - 1) || !on(x, y + 1);
        const c = rim ? edge : fill;
        o[i] = c[0]; o[i + 1] = c[1]; o[i + 2] = c[2]; o[i + 3] = c[3];
      }
      g.putImageData(out, 0, 0);
      return src;
    }
    function cellsOf(hit, box) {
      const aspect = ph.h / ph.w, W = hit.width, H = hit.height, d = hit.data;
      const gw = box.w >= box.h * aspect ? 24 : Math.max(1, Math.round(24 * box.w / (box.h * aspect)));
      const gh = box.h * aspect >= box.w ? 24 : Math.max(1, Math.round(24 * box.h * aspect / box.w));
      let bits = '';
      for (let r = 0; r < gh; r++) for (let q = 0; q < gw; q++) {
        let n = 0, all = 0;
        const x0 = Math.floor((box.x + box.w * q / gw) * W), x1 = Math.max(x0 + 1, Math.floor((box.x + box.w * (q + 1) / gw) * W));
        const y0 = Math.floor((box.y + box.h * r / gh) * H), y1 = Math.max(y0 + 1, Math.floor((box.y + box.h * (r + 1) / gh) * H));
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { all++; if (d[(y * W + x) * 4 + 3] > 127) n++; }
        bits += all && n / all >= 0.4 ? '1' : '0';
      }
      return bits.includes('0') ? { w: gw, h: gh, bits } : null;
    }
    const inside = (s, p) => s.hit && s.box && (() => { const x = Math.floor(p.x * s.hit.width), y = Math.floor(p.y * s.hit.height); return s.hit.data[(y * s.hit.width + x) * 4 + 3] > 127; })();

    async function update(s) {
      if (!ready) await start;
      if (!ready) return;
      s.busy = true; draw();
      try {
        const d = await post('mask', { steps: s.steps });
        s.url = d.box ? `data:image/png;base64,${d.mask}` : null;
        s.box = d.box; s.sizes = d.sizes; s.size = d.size;
        if (s.steps.length) s.steps[s.steps.length - 1].size = d.size;
        s.im = s.url ? await load(s.url) : null;
      } catch (err) { kairoLogFailure('stage-photo-mask-failed')(err); }
      s.busy = false;
      if (!s.box && sels.includes(s)) { sels.splice(sels.indexOf(s), 1); active = -1; }
      draw();
    }
    function remove(i) { sels.splice(i, 1); active = -1; if (m.menu) m.menu.remove(); draw(); }
    function draw() {
      frame.querySelectorAll('.ss-pe-sel, .ss-pe-area').forEach(n => n.remove());
      sels.forEach((s, i) => {
        if (s.im) {
          const cv = el('canvas', 'ss-pe-sel');
          const brand = getComputedStyle(document.documentElement).getPropertyValue('--brand').trim() || '#e0552c';
          const rgb = brand.startsWith('#') && brand.length === 7 ? [1, 3, 5].map(k => parseInt(brand.slice(k, k + 2), 16)) : [224, 85, 44];
          s.hit = paint(cv, s.im, s.key ? [...rgb, i === active ? 140 : 95] : [255, 255, 255, i === active ? 110 : 70], i === active ? [255, 255, 255, 255] : (s.key ? [...rgb, 255] : [255, 255, 255, 200]));
          frame.appendChild(cv);
        }
        if (s.busy && s.steps.length) {
          const p = s.steps[s.steps.length - 1], at = p.box ? { x: p.box.x + p.box.w / 2, y: p.box.y + p.box.h / 2 } : p;
          const dot = el('div', 'ss-pe-area ss-pe-wait');
          Object.assign(dot.style, { left: `${at.x * 100}%`, top: `${at.y * 100}%` });
          frame.appendChild(dot);
        }
        if (!s.box) return;
        const n = el('div', 'ss-pe-area masked' + (s.key ? ' set' : '') + (i === active ? ' on' : ''));
        Object.assign(n.style, { left: `${s.box.x * 100}%`, top: `${s.box.y * 100}%`, width: `${s.box.w * 100}%`, height: `${s.box.h * 100}%` });
        if (s.box.y * frame.offsetHeight < 26) n.classList.add('chip-in');   // no room above it
        const t = targets.find(x => x.key === s.key);
        const chip = el('div', 'ss-pe-chip');
        const name = button(t ? t.name : 'Which display?', 'ss-pe-name', () => { active = i; draw(); pickFor(i); }, 'Pick which display this is');
        if (t && t.color) { const sw = el('span', 'ss-ph-sw'); sw.style.background = t.color; name.prepend(sw); }
        chip.appendChild(name);
        if (s.sizes > 1) {
          const last = () => s.steps[s.steps.length - 1];
          chip.appendChild(button('Smaller', 'ss-pe-step', () => { active = i; last().size = Math.max(0, s.size - 1); update(s); }, 'Less of what you last clicked'));
          chip.appendChild(button('Bigger', 'ss-pe-step', () => { active = i; last().size = Math.min(s.sizes - 1, s.size + 1); update(s); }, 'More round what you last clicked'));
          chip.querySelectorAll('.ss-pe-step')[0].disabled = s.size === 0;
          chip.querySelectorAll('.ss-pe-step')[1].disabled = s.size >= s.sizes - 1;
        }
        chip.appendChild(button('×', 'ss-pe-x', () => remove(i), 'Remove this selection'));
        n.appendChild(chip);
        frame.appendChild(n);
      });
      count.textContent = `${sels.filter(s => s.key && s.box).length} of ${targets.length} displays placed`;
    }
    // Which display a selection is: one place per display; the ones placed elsewhere say so.
    function pickFor(i) {
      if (m.menu) m.menu.remove();
      const s = sels[i];
      if (!s || !s.box) return;
      const menu = el('div', 'ss-pe-menu');
      menu.setAttribute('role', 'menu');
      targets.forEach(t => {
        const elsewhere = sels.some((a, j) => j !== i && a.key === t.key);
        const it = el('button', 'ss-pe-item' + (s.key === t.key ? ' on' : ''));
        it.type = 'button'; it.setAttribute('role', 'menuitem');
        if (t.color) { const sw = el('span', 'ss-ph-sw'); sw.style.background = t.color; it.appendChild(sw); }
        it.append(el('span', '', t.name));
        if (elsewhere) it.appendChild(el('span', 'ss-dim', 'placed'));
        it.addEventListener('click', () => { sels.forEach(a => { if (a.key === t.key) a.key = null; }); s.key = t.key; menu.remove(); m.menu = null; draw(); });
        menu.appendChild(it);
      });
      const no = el('button', 'ss-pe-item ss-pe-no'); no.type = 'button'; no.setAttribute('role', 'menuitem'); no.textContent = 'Remove selection';
      no.addEventListener('click', () => remove(i));
      menu.appendChild(no);
      menu.style.left = `${s.box.x * 100}%`;
      menu.style.top = `calc(${s.box.y * 100}% + 4px)`;
      frame.appendChild(menu);
      m.menu = menu;
      requestAnimationFrame(() => { const r = menu.getBoundingClientRect(), v = view.getBoundingClientRect(); if (r.right > v.right) menu.style.left = `${Math.max(0, menu.offsetLeft - (r.right - v.right) - 8)}px`; });
    }

    // Point at something: it lights up, as the object finder does.
    let hoverAt = null, hoverTimer = 0, hoverBusy = false, hoverKey = '';
    const clearHover = () => { hover.hidden = true; hoverKey = ''; };
    frame.addEventListener('pointermove', (e) => {
      if (e.buttons || view.classList.contains('pan') || !ready || e.target.closest('.ss-pe-menu, .ss-pe-chip')) { clearHover(); return; }
      const fr = frame.getBoundingClientRect();
      hoverAt = { x: (e.clientX - fr.left) / fr.width, y: (e.clientY - fr.top) / fr.height };
      if (sels.some(s => inside(s, hoverAt))) { clearHover(); return; }
      if (hoverKey && hoverKey !== keyOf(hoverAt)) hover.hidden = true;
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(findHover, 160);
    });
    const keyOf = (p) => `${Math.round(p.x * 200)},${Math.round(p.y * 200)}`;
    // One question at a time; when it comes back the pointer may have moved on, so ask again for where it is now.
    async function findHover() {
      if (hoverBusy || !hoverAt) return;
      const p = hoverAt, key = keyOf(p);
      if (key === hoverKey && !hover.hidden) return;
      hoverBusy = true;
      try {
        const d = await post('mask', { steps: [{ x: p.x, y: p.y }], quick: true });
        const im = d.box ? await load(`data:image/png;base64,${d.mask}`) : null;
        if (im && hoverAt === p) { paint(hover, im, [80, 160, 255, 70], [120, 190, 255, 230]); hover.hidden = false; hoverKey = key; }
      } catch (err) { /* the click still works */ }
      hoverBusy = false;
      if (hoverAt && hoverAt !== p) findHover();
    }
    frame.addEventListener('pointerleave', () => { hoverAt = null; clearTimeout(hoverTimer); clearHover(); });

    // Click: a thing; drag: a box round a thing. Plain makes a new selection (or picks the one clicked); Shift adds to
    // the selection picked, Alt takes away from it. Space and drag (or the middle button) pans the zoomed photo.
    frame.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.ss-pe-menu, .ss-pe-chip')) return;
      if (m.menu) { m.menu.remove(); m.menu = null; }
      if (e.button === 1 || view.classList.contains('pan')) {
        e.preventDefault();
        const sx = view.scrollLeft, sy = view.scrollTop, x0 = e.clientX, y0 = e.clientY;
        const mv = (ev) => { view.scrollLeft = sx - (ev.clientX - x0); view.scrollTop = sy - (ev.clientY - y0); };
        const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
        window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
        return;
      }
      if (e.button !== 0) return;
      e.preventDefault();
      clearHover();
      const fr = frame.getBoundingClientRect();
      const at = (ev) => ({ x: Math.max(0, Math.min(1, (ev.clientX - fr.left) / fr.width)), y: Math.max(0, Math.min(1, (ev.clientY - fr.top) / fr.height)) });
      const a = at(e), mode = e.altKey ? 'sub' : e.shiftKey ? 'add' : 'new';
      const band = el('div', 'ss-pe-band' + (mode === 'sub' ? ' sub' : ''));
      let box = null;
      const move = (ev) => {
        const b = at(ev);
        if (!box && Math.hypot((b.x - a.x) * fr.width, (b.y - a.y) * fr.height) < 6) return;
        if (!band.isConnected) frame.appendChild(band);
        box = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
        Object.assign(band.style, { left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` });
      };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        band.remove();
        if (box && (box.w * fr.width < 6 || box.h * fr.height < 6)) box = null;
        const step = box ? { box } : { x: a.x, y: a.y };
        if (mode !== 'new' && sels[active]) {
          step.add = mode === 'add';
          sels[active].steps.push(step);
          update(sels[active]);
          return;
        }
        if (mode === 'sub') return;
        if (!box) {
          const hitI = sels.findIndex(s => inside(s, a));
          if (hitI >= 0) { active = hitI; draw(); pickFor(hitI); return; }
        }
        const s = { steps: [step], key: null };
        sels.push(s); active = sels.length - 1;
        update(s).then(() => { if (sels[active] === s && !s.key) pickFor(active); });
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    });

    const left = el('div', 'ss-ph-left');
    left.append(button('New photo', 'modal-btn secondary', () => { m.onClose(); m.onClose = null; askForPhoto(m, lit); }),
      button('Remove photo', 'modal-btn secondary', () => { settings.stagePhoto = null; saveSettingsPatch({ stagePhoto: null }); m.close(); }));
    m.foot.replaceChildren(left, count, button('Cancel', 'modal-btn secondary', () => m.close()), button('Place screens', 'modal-btn primary', () => {
      const done = sels.filter(s => s.key && s.box && s.hit);
      const areas = done.map(s => ({ key: s.key, box: s.box, cells: cellsOf(s.hit, s.box) }));
      const selections = {};
      done.forEach(s => { selections[s.key] = s.steps; });
      placeFromPhoto(Object.assign({}, ph, { selections }), areas, targets);
      m.close();
    }));
    draw();
    requestAnimationFrame(() => setZoom(1));
    sels.forEach(s => update(s));
  }
  // Each display picked on the photo stands where its area is, with the area's shape. Stage units: the photo is 1 wide.
  function placeFromPhoto(ph, areas, targets) {
    const aspect = ph.h / ph.w;
    let setup = S().cleanSetup(settings.screenSetup);
    const cs = canvases();
    const at = {};
    areas.forEach(a => {
      if (!a.key) return;
      at[a.key] = S().cleanStage({ x: a.box.x, y: a.box.y * aspect, w: a.box.w, h: a.box.h * aspect, cells: a.cells || undefined });
    });
    targets.forEach(t => {
      const st = at[t.key];
      if (!st) return;
      if (t.panel) {
        const ps = (setup[t.sc.id] || {}).panels || [];
        setup = S().withSetup({ screenSetup: setup }, t.sc.id, { panels: ps.map(p => (p.id === t.panel.id ? Object.assign({}, p, { stage: st }) : p)) });
      } else if (!S().mediaCanvas(cs, t.sc)) setup = S().withSetup({ screenSetup: setup }, t.sc.id, { stage: st });
    });
    // A screen not pointed out that stood where one now does steps aside: it lines up under the photo.
    const taken = Object.values(at);
    targets.filter(t => !t.panel && !at[t.key]).forEach(t => {
      const st = S().cleanStage((setup[t.sc.id] || {}).stage), z = sizeOf(t.sc);
      if (st && taken.some(b => st.x < b.x + b.w && b.x < st.x + st.w && st.y < b.y + b.h && b.y < st.y + S().stageHeight(st, z))) setup = S().withSetup({ screenSetup: setup }, t.sc.id, { stage: null });
    });
    // A canvas: the area its placed screens cover.
    const list = cs.map(cv => {
      const mine = targets.filter(t => !t.panel && t.sc.canvas && t.sc.canvas.id === cv.id && at[t.key]).map(t => at[t.key]);
      if (!mine.length) return cv;
      const x = Math.min(...mine.map(b => b.x)), y = Math.min(...mine.map(b => b.y));
      const w = Math.max(...mine.map(b => b.x + b.w)) - x, h = Math.max(...mine.map(b => b.y + (b.h || 0))) - y;
      return S().cleanCanvas(Object.assign({}, cv, { stage: { x, y, w, h } }));
    });
    settings.screenSetup = setup; settings.screenCanvases = list; settings.stagePhoto = ph;
    saveSettingsPatch({ screenSetup: setup, screenCanvases: list, stagePhoto: ph });
    if (typeof applyOutputCanvases === 'function') applyOutputCanvases();
  }
  // The shape a photo found (a "[" bracket), drawn as a mask over the screen's picture in Room only.
  const maskCache = new Map();
  function shapeMask(n, cells) {
    const key = cells ? `${cells.w}x${cells.h}:${cells.bits}` : '';
    if (n.dataset.photoShape === key) return;
    n.dataset.photoShape = key;
    const parts = n.querySelectorAll(':scope > .monitor-frame-fit, :scope > .ss-pic, :scope > .ss-pcrop');
    n.classList.toggle('ss-shaped', !!cells);
    if (!cells) { parts.forEach(x => { x.style.removeProperty('-webkit-mask-image'); x.style.removeProperty('mask-image'); }); n.dataset.shape = ''; return; }
    let url = maskCache.get(key);
    if (!url) {
      const c = document.createElement('canvas'); c.width = cells.w; c.height = cells.h;
      const g = c.getContext('2d'); g.fillStyle = '#fff';
      for (let i = 0; i < cells.bits.length; i++) if (cells.bits[i] === '1') g.fillRect(i % cells.w, Math.floor(i / cells.w), 1, 1);
      url = `url(${c.toDataURL()})`; maskCache.set(key, url);
    }
    parts.forEach(x => { x.classList.add('ss-shape-part'); x.style.setProperty('-webkit-mask-image', url); x.style.setProperty('mask-image', url); });
  }
  const placedByHand = () => (stage ? stage.items.some(i => S().cleanStage(i.stage)) : false);

  // What stands on the floor, in room order: a spanning canvas is one item (its screens inside it at their parts), any other screen its own.
  function roomItems() {
    const cs = canvases();
    const items = [], done = new Set();
    S().roomOrder(screens).forEach(sc => {
      const cv = S().mediaCanvas(cs, sc);
      if (cv) { if (!done.has(cv.id)) { done.add(cv.id); items.push({ id: 'c:' + cv.id, w: cv.width, h: cv.height, stage: cv.stage, canvas: cv, members: screens.filter(x => x.canvas && x.canvas.id === cv.id) }); } }
      else {
        const z = sizeOf(sc), own = S().cleanSetup(settings.screenSetup)[sc.id] || {};
        if (own.panels && own.panels.length) own.panels.forEach(p => items.push({ id: `p:${sc.id}:${p.id}`, w: p.out.w * z.w, h: p.out.h * z.h, stage: p.stage, screen: sc, panel: p, words: own.wordsPanel === p.id }));
        else items.push({ id: 's:' + sc.id, w: z.w, h: z.h, stage: own.stage, screen: sc });
      }
    });
    return items;
  }
  function stageView() {
    if (!stage) {
      const host = el('div', 'ls-stage ss-stage');
      // The floor: a strip along the top that stays (Stage setup's tools, kept clear in Room), and the screens, which scroll under it.
      const frame = el('div', 'ss-frame ls-floor'), strip = el('div', 'ss-frame-head'), scroll = el('div', 'ss-scroll');
      scroll.append(host); frame.append(strip, scroll);
      stage = { host, frame, strip, scroll, nodes: new Map(), items: [], ro: null };
      // Where each screen stands: as placed by hand in Room, or arranged in rows until anything is placed.
      const place = () => {
        if (stage.drag) return;   // hold still under the mouse
        const ph = stagePhoto(), plan = S().floorPlan(stage.items, stage.scroll.offsetWidth, stage.scroll.offsetHeight, ph);
        stage.fit = plan.fit;
        host.style.height = `${plan.height}px`;
        const img = host.querySelector(':scope > .ss-photo');
        const pp = plan.places.find(p => p.id === 'photo');
        if (img) { img.hidden = !pp; if (pp) Object.assign(img.style, { left: `${Math.round(pp.x)}px`, top: `${Math.round(pp.y)}px`, width: `${Math.round(pp.w)}px`, height: `${Math.round(pp.h)}px` }); }
        const list = plan.places;
        const lines = S().captionLines(list.filter(p => p.id !== 'photo'));
        // Pieces too narrow for their names: the wall's own name stands once, under its lowest row.
        const walls = new Map();
        list.forEach(p => {
          const it = stage.items.find(i => i.id === p.id);
          if (!it || !it.panel || lines[p.id]) return;
          const was = walls.get(it.screen.id);
          if (!was || p.y > was.y + 2 || (Math.abs(p.y - was.y) <= 2 && p.x < was.x)) walls.set(it.screen.id, p);
        });
        walls.forEach(p => { lines[p.id] = 'wall'; });
        list.forEach(p => {
          const n = stage.nodes.get(p.id);
          if (!n) return;
          n.dataset.caption = lines[p.id];
          // The name on hover only where there is no room for it under the screen: it would cover the picture.
          if (n._name) { if (lines[p.id] === 0) n.title = n._name; else n.removeAttribute('title'); }
          Object.assign(n.style, { left: `${Math.round(p.x)}px`, top: `${Math.round(p.y)}px`, width: `${Math.round(p.w)}px`, height: `${Math.round(p.h)}px` });
          const it = stage.items.find(i => i.id === p.id);
          const cells = plan.fit && it ? (S().cleanStage(it.stage) || {}).cells : null;
          if (it && it.screen) shapeMask(n, cells);
        });
      };
      dragOnStage(host);
      stage.place = place;
      stage.ro = new ResizeObserver(place);
      stage.ro.observe(scroll);
      // A screen with something up shows it for real (the live copy of its output); one with nothing up shows the look's sketch.
      stage.liveTimer = setInterval(() => {
        if (!stage || !stage.scroll.offsetWidth) return;   // behind Moods or the feed
        stage.nodes.forEach(b => { if (b.classList) b.classList.toggle('ss-live-up', hasLiveContent(b.querySelector('iframe'))); });
      }, 150);
    }
    const { host, nodes } = stage;
    host.classList.toggle('ss-room', tab === 'stage');
    host.classList.toggle('ss-numbered', numbersOn);
    const ph = stagePhoto();
    let pimg = host.querySelector(':scope > .ss-photo');
    if (ph && !pimg) { pimg = el('img', 'ss-photo'); pimg.alt = ''; host.prepend(pimg); }
    if (pimg && !ph) pimg.remove();
    else if (pimg && pimg.getAttribute('src') !== ph.src) pimg.src = ph.src;
    host.querySelector(':scope > .ls-hint')?.remove();
    if (!screens.length) host.appendChild(el('p', 'ls-hint', 'Add a screen to see it here.'));
    const items = roomItems(), used = new Set();
    const get = (key, make, parent) => {
      let n = nodes.get(key);
      if (!n) { n = make(); nodes.set(key, n); parent.appendChild(n); }
      used.add(key);
      return n;
    };
    items.forEach(it => {
      if (it.panel) { updatePanelBox(get(it.id, () => panelBox(it.screen, it.panel), host), it); return; }
      if (it.screen) { updateBox(get(it.id, () => screenBox(it.screen), host), it.screen, null); return; }
      const cv = it.canvas;
      const wall = get(it.id, () => {
        const w = el('div', 'ss-wall');
        w.addEventListener('click', (e) => { if (!e.target.closest('.ss-walltag')) pickCanvas(cv.id); });
        onRightClick(w, () => canvasMenu(canvases().find(x => x.id === cv.id) || cv));
        w.appendChild(button('', 'ss-walltag', () => pickCanvas(cv.id), 'Canvas'));
        w.appendChild(el('span', 'ss-grip', ''));
        return w;
      }, host);
      wall.classList.toggle('sel', cv.id === canvasId && focus === 'canvas');
      wall.title = cv.name;
      wall.querySelector('.ss-walltag').textContent = cv.name;
      it.members.forEach(sc => {
        const p = sc.canvas.part;
        const b = get(`${it.id}>${sc.id}`, () => screenBox(sc), wall);
        Object.assign(b.style, { left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.w * 100}%`, height: `${p.h * 100}%` });
        updateBox(b, sc, p);
      });
    });
    // Gone from the room (or moved onto or off a canvas): only these are taken out.
    [...nodes.keys()].filter(k => !used.has(k)).forEach(k => { const n = nodes.get(k); try { disposeMonitorFrames(n); } catch { /* gone */ } n.remove(); nodes.delete(k); });
    stage.items = items;
    stage.strip.replaceChildren(...(tab === 'stage' && screens.length && !scan && !inFeed() ? [stageTools()] : []));
    if (host.isConnected) stage.place();
    return stage.frame;
  }
  // Above the middle column: the three tabs.
  function stageBar() {
    const bar = el('div', 'ss-bar');
    const seg = el('div', 'ss-tabs');
    seg.setAttribute('role', 'tablist'); seg.setAttribute('aria-label', 'Screens');
    const moods = window.KairoMoodWindow?.isOpen();
    [['room', 'Room', 'Every screen as it is now. Click one to style it', () => leaveMoodsThen(() => setTab('room'))], ['moods', 'Moods', 'The room for each part of the service: background, colours, lights, sound', () => { if (!moods) openMoods({}); }],
      ['stage', 'Stage setup', 'Where your screens and LED pieces stand: set once', () => leaveMoodsThen(() => setTab('stage'))]].forEach(([id, name, hint, go]) => {
      const on = moods ? id === 'moods' : id === tab;
      const b = button(name, 'ss-tab' + (on ? ' on' : ''), go, hint);
      b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(on));
      seg.appendChild(b);
    });
    window.KairoGlide?.attach(seg, { tabs: '.ss-tab', lit: () => seg.querySelector('.ss-tab.on'), key: 'Screens' });
    bar.appendChild(seg);
    return bar;
  }
  const layerName = (k) => { const l = S() && S().LAYERS.find(x => x.id === k); return l ? l.name : k; };
  // Learn: the next MIDI note played becomes the cue's trigger. The server listens for half a minute after the ask and keeps the
  // last note it heard; this watches for a newer one.
  let learning = null;   // the cue id being learned, or null
  let learnTimer = null;
  function stopLearning(say) { clearInterval(learnTimer); learnTimer = null; learning = null; if (say) window.kairoProblem?.(say, 'show-learn'); render(); window.KairoMoodWindow?.redraw(); }
  async function learnNote(c) {
    stopLearning();
    const get = () => fetch(`${SERVER}/api/midi/status`).then(kairoReply);
    try {
      const before = await get();
      const start = before.lastNote ? before.lastNote.count : 0;
      const r = await fetch(`${SERVER}/api/midi/learn-note`, { method: 'POST' });
      if (!r.ok) throw new Error(String(r.status));
      learning = c.id; render(); window.KairoMoodWindow?.redraw();
      const began = Date.now();
      learnTimer = setInterval(async () => {
        try {
          const s = await get();
          if (s.lastNote && s.lastNote.count > start) {
            clearInterval(learnTimer); learnTimer = null; learning = null;
            grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === c.id ? Object.assign({}, x, { midiTrigger: { channel: s.lastNote.channel, note: s.lastNote.note } }) : x)) }));
            persist(); render(); window.KairoMoodWindow?.redraw();
          } else if (Date.now() - began > 30000) stopLearning(s.inputs && s.inputs.length ? 'No note arrived. Press Learn and play it again.' : 'No MIDI input found. Plug it in, then press Learn.');
        } catch (err) { kairoLogFailure('show-learn-failed')(err); stopLearning('Could not reach the MIDI input.'); }
      }, 400);
    } catch (err) { kairoLogFailure('show-learn-failed')(err); window.kairoProblem?.('Learning a MIDI note did not start.', 'show-learn'); }
  }
  function triggerRow(c, edit) {
    const wrap = el('div', 'ss-trigger');
    const on = learning === c.id;
    const btns = el('div', 'ss-row-btns');
    btns.appendChild(button(on ? 'Cancel' : 'Learn', 'set-btn modal-btn secondary', () => (on ? stopLearning('') : learnNote(c)), 'Play a note on your MIDI device to set it. Kairo listens while a cue has a note.'));
    if (c.midiTrigger && !on) btns.appendChild(button('Clear', 'set-btn modal-btn secondary', () => edit({ midiTrigger: null })));
    wrap.appendChild(prop(on ? 'Play the note now…' : c.midiTrigger ? G.triggerText(c.midiTrigger) : 'Starts from a MIDI note', btns));
    const clash = G.triggerClash(grid, c);
    if (clash) wrap.appendChild(el('p', 'ts-props-hint ss-hint', `“${clash.name}” listens for this note too. The first cue in the list answers.`));
    const taken = G.triggerSettingsClash(c.midiTrigger, settings, window.KairoMidiNotes);
    if (taken) wrap.appendChild(el('p', 'ts-props-hint ss-hint', `This note is also ${/^the /.test(taken) ? taken : `“${taken}”`} in Settings → MIDI. The cue answers instead.`));
    return wrap;
  }

  function deleteMood(id) {
    window.KairoLiveEdit.drop('mood', k => k !== `mood:${id}`);
    if ((settings.moodUp || {}).id === id && cues().columns.some(x => x.id === id)) turnOff();   // off first, so its picture does not stay
    setGrid(G.normalize(Object.assign({}, grid, { columns: grid.columns.filter(x => x.id !== id) })));
    unlinkSegments(id);
  }
  // A new mood that no part uses yet. Returns its id.
  function newMood() {
    if (grid.columns.length >= G.MAX_COLUMNS) { window.kairoProblem?.('There is no room for more moods. Delete one first.', 'show-moods-full'); return null; }
    const next = G.newColumn(grid, `Mood ${grid.columns.length + 1}`);
    setGrid(next);
    return next.columns[next.columns.length - 1].id;
  }
  // A copy of a mood, right after it. Returns its id.
  function duplicateMood(id) {
    const next = G.duplicateColumn(grid, id);
    if (next === grid) { window.kairoProblem?.('There is no room for more moods. Delete one first.', 'show-moods-full'); return null; }
    setGrid(next);
    return next.columns[next.columns.findIndex(c => c.id === id) + 1].id;
  }
  // What the mood window's Lights section needs from the lights (mood_window.js lightsSection): whether any are set up, and whether any
  // light group takes the mood's colours.
  function lightsState() {
    const L = lights();
    return { setUp: !!(L && (L.fixtures || []).length), follows: !!(L && window.KairoLightsSetupLogic.followsMood(L)) };
  }
  // The one-click answer to "no light follows this mood": every group takes the mood's main colour, saved as Lights → Controls →
  // Colours saves it.
  async function makeLightsFollow() {
    const K = window.KairoLighting, L = lights();
    if (!K || !L) return;
    L.follow = window.KairoLightsSetupLogic.allFollowMood(L);
    const ok = await K.save(true);
    if (!ok) { window.kairoProblem?.(K.lastError() || 'The lights were not changed.', 'lighting-follow'); await K.reload(); }
    window.KairoMoodWindow?.redraw();
  }
  function openLights() {
    const go = () => { close(); window.KairoLightsStudio.open(); };
    if (window.KairoMoodWindow) window.KairoMoodWindow.leave(go); else go();
  }
  // The saved lights look a mood calls (the mood's colours are chosen beside it), or null when Lights has none.
  function lightLookRow(c, edit) {
    const L = lights();
    if (!L || !(L.scenes || []).length) return null;
    const sel = el('select', 'ts-select'); sel.setAttribute('aria-label', 'Lights look');
    sel.appendChild(new Option('None', ''));
    L.scenes.forEach(s => sel.appendChild(new Option(s.name, s.id)));
    // A look deleted in Lights stays named, so the cue doesn't quietly read as "No change".
    if (c.light && !L.scenes.some(s => s.id === c.light)) sel.appendChild(new Option('Missing look (deleted)', c.light));
    sel.value = c.light || '';
    sel.addEventListener('change', () => edit({ light: sel.value || null }));
    return prop('Saved look', sel);
  }
  // Sound for a mood, and MIDI where a MIDI output or cues are set up (nobody else is shown a MIDI section).
  function soundSections(c, edit) {
    const out = [];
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
    const sound = [prop('Sound', act)];
    if (c.sound && c.sound.do === 'play' && lane) {
      const t = el('select', 'ts-select'); t.setAttribute('aria-label', 'Track');
      tracks.forEach(x => t.appendChild(new Option(x.label || x.name, x.name)));
      if (!tracks.some(x => x.name === c.sound.track)) t.appendChild(new Option('Missing track', c.sound.track));
      t.value = c.sound.track;
      t.addEventListener('change', () => edit({ sound: { do: 'play', track: t.value } }));
      sound.push(prop('Track', t));
    }
    out.push(section('Sound', ...sound));
    const midiList = Array.isArray(settings.midiCues) ? settings.midiCues : [];
    if (settings.midiOutput || midiList.length || c.midiCue || c.midiTrigger) {
      const m = el('select', 'ts-select'); m.setAttribute('aria-label', 'MIDI cue');
      m.appendChild(new Option(midiList.length ? 'None' : 'Not set up', ''));
      midiList.forEach(x => m.appendChild(new Option(x.name, x.id)));
      if (c.midiCue && !midiList.some(x => x.id === c.midiCue)) m.appendChild(new Option('Missing MIDI cue', c.midiCue));
      m.disabled = !midiList.length && !c.midiCue;
      m.title = settings.midiOutput && midiList.length ? 'Sent when this mood goes up' : 'Set up MIDI out under Settings → MIDI';
      m.value = c.midiCue || '';
      m.addEventListener('change', () => edit({ midiCue: m.value || null }));
      out.push(section('MIDI', prop('MIDI out', m), triggerRow(c, edit)));
    }
    return out;
  }

  // The picked screen, in the Lights inspector's order: what it is, its canvas, what it shows, where it goes, test pattern.
  // The output's editor (app_outputs.js), its parts sorted under these headings.
  function screenInspector() {
    const box = el('div', 'ls-props ss-props');
    const sc = screen();
    if (!sc) { box.appendChild(nothingPicked(screens.length ? 'Click a screen or canvas to set it up. Drag a box round several, or hold Shift, to pick them together.' : 'Add a screen to start.')); return box; }

    const host = el('div', 'ss-embed');
    const o = outputOf(sc);
    const parts = { name: [], where: [], looks: [] };
    let identify = null, themeHow = null;
    if (o) {
      selectedOutputId = o.id;
      try {
        if (o.type === 'display') renderDisplayDetail(host, o);
        else if (o.type === 'decklink') renderDeckLinkDetail(host, o);
        else renderNativeOutputDetail(host, o);
      } catch (err) { kairoLogFailure('screens-editor-failed')(err); host.textContent = 'This screen’s settings could not be shown. Close Screens and open it again.'; }
      host.querySelectorAll('p.setting-hint').forEach(p => { if (/set under Output Control/.test(p.textContent)) p.remove(); });
      [...host.children].forEach(ch => {
        if (ch.classList.contains('monitor-about')) return;   // Kind already says what a stage monitor is
        if (ch.classList.contains('outputs-detail-header')) {
          const flip = ch.querySelector('.output-toggle'), status = ch.querySelector('.native-output-status');
          if (flip) parts.where.push(prop('Turned on', flip));
          if (status) { status.classList.add('ss-status'); parts.where.push(status); }
          return;
        }
        if (ch.classList.contains('monitor-how')) { themeHow = el('p', 'ts-props-hint ss-hint', ch.textContent); return; }
        if (ch.tagName === 'BUTTON' && /^Identify/.test(ch.textContent.trim())) { identify = ch; return; }
        const rows = ch.classList.contains('outputs-detail-inline-row') ? inlineRows(ch) : [].concat(groupRow(ch));
        rows.forEach(r => r.classList.add('ss-part'));
        const bucket = ch.classList.contains('outputs-detail-inline-row') ? 'looks'
          : (ch.classList.contains('setting-group') && /^(Name|Label)/.test(ch.textContent.trim())) ? 'name' : 'where';
        parts[bucket].push(...rows);
      });
    }
    const again = (ms = 120) => setTimeout(() => { if (overlay) { readRoom(); render(); } }, ms);
    box.addEventListener('change', (e) => { if (e.target.closest('.ss-part')) again(); });
    // A picker only opens its list on click (its pick redraws on its own); redrawing here would replace the button the open list hangs from.
    box.addEventListener('click', (e) => {
      // Nor the button a question hangs from: Remove asks first, and the room is told once the screen has gone (outputsChanged).
      if (e.target.closest('.ss-part button:not(.theme-pick, .display-output-del), button.ss-part:not(.display-output-del)')) again();
    });

    const size = el('p', 'ts-props-hint ss-hint', [S().sizeText(sc), S().ratioText(sc)].filter(Boolean).join(' · '));
    const screenSec = section('Screen', ...parts.name, ...kindRows(sc), size);
    box.appendChild(screenSec);

    const out = section('Output', ...parts.where);
    const body = out.querySelector('.ts-props-section-body');
    if (identify) {
      identify.removeAttribute('style');
      identify.className = 'ts-field-btn';   // it changes nothing, so the panel is not redrawn under it
      identify.textContent = 'Identify screens';
      identify.title = 'Number every screen for a moment';
      body.appendChild(identify);
    }
    S().check(screens).filter(p => p.includes(`“${sc.name}”`)).forEach(p => body.appendChild(el('p', 'ts-props-hint ss-hint', p)));
    box.appendChild(out);

    const layers = S().LAYERS.flatMap(l => [layerSwitch([sc.id], l), l.id === 'media' ? mediaWhere(sc) : null]);
    // The output's own rows: its theme stays in view; keying, scaling and the like go under More.
    const label = (r) => (r.querySelector && r.querySelector('.ts-line-label') ? r.querySelector('.ts-line-label').textContent.trim() : '');
    const themeRows = parts.looks.filter(r => label(r) === 'Theme'), moreRows = parts.looks.filter(r => label(r) !== 'Theme');
    moreRows.forEach(r => { const l = r.querySelector('.ts-line-label'); if (l && /^Keying$/.test(l.textContent.trim())) l.textContent = 'For a video mixer'; });
    const shared = across()[sc.id];
    const themeSays = shared ? [el('p', 'ts-props-hint ss-hint', `${shared.canvas.name} sets the theme.`)] : themeRows;
    box.appendChild(section('What it shows', ...themeSays, ...layers, ...(themeHow ? [themeHow] : [])));

    const cv = el('select', 'ts-select'); cv.setAttribute('aria-label', 'Canvas');
    cv.title = 'One picture across several screens';
    cv.appendChild(new Option('None', ''));
    canvases().forEach(c => cv.appendChild(new Option(c.name, c.id)));
    cv.value = sc.canvas ? sc.canvas.id : '';
    cv.addEventListener('change', () => setScreenCanvas(sc.id, cv.value || null));
    const looks = [];
    const ls = typeof isDirectorOn === 'function' && isDirectorOn() ? layouts() : [];
    if (ls.length) {
      ls.forEach(l => {
        const sel = el('select', 'ts-select'); sel.setAttribute('aria-label', `${sc.name} in ${l.name}`);
        S().PRESETS.forEach(p => sel.appendChild(new Option(p.id === 'follow' ? `As the look: ${S().layersText(S().layoutLayers('follow', l))}` : p.name, p.id)));
        sel.value = S().presetFor(settings.screenLayouts, l.id, sc);
        sel.addEventListener('change', () => setScreenPreset(sc, l.id, sel.value));
        const f = prop(l.name, sel);
        if (l.id === liveLayoutId()) f.classList.add('ss-live-row');
        looks.push(f);
      });
    }
    const pat = el('select', 'ts-select'); pat.setAttribute('aria-label', 'Test pattern on this screen');
    pat.appendChild(new Option('Off', ''));
    window.KairoTestPatterns.PATTERNS.forEach(p => pat.appendChild(new Option(p.name, p.id)));
    pat.value = (patternState[sc.id] && patternState[sc.id].kind) || '';
    pat.title = 'Over everything on this screen, until Off or Screens closes';
    pat.addEventListener('change', () => setPattern(sc.id, pat.value || null));
    out.querySelector('.ts-props-section-body').append(prop('Test pattern', pat), ...body.querySelectorAll(':scope > .display-output-del'));
    size.before(prop('Canvas', cv));
    if (moreRows.length) box.appendChild(section('Picture', ...moreRows));
    if (looks.length) box.appendChild(section('Video director', el('p', 'ts-props-hint ss-hint', 'What this screen shows in each look'), ...looks));
    box.appendChild(section('Shape', ...shapeRows(sc)));
    return box;
  }

  // Several screens picked: one picture across them first, then what they all show. Groups made before the join button
  // are kept as they were: their name and Ungroup stay here.
  function severalInspector() {
    const box = el('div', 'ls-props ss-props');
    const on = screens.filter(x => several.has(x.id)), ids = on.map(x => x.id);
    const group = groups().find(g => g.ids.length === ids.length && g.ids.every(id => several.has(id)));
    const wide = on.filter(x => x.kind !== 'stage' && !x.canvas).map(x => x.id);
    const head = [];
    if (wide.length === on.length) head.push(button('Join into one picture', 'modal-btn primary ss-next', () => joinPicked(wide), 'One picture across them, each showing its part'));
    else head.push(el('p', 'ts-props-hint ss-hint', 'A screen on a canvas already, or a stage screen, cannot be joined.'));
    if (group) {
      const name = el('input'); name.type = 'text'; name.maxLength = 40; name.value = group.name; name.setAttribute('aria-label', 'Group name');
      const typed = () => name.value.trim();
      name.addEventListener('change', () => { if (typed() && typed() !== group.name) saveGroups(groups().map(g => (g.id === group.id ? Object.assign({}, g, { name: typed() }) : g))); else name.value = group.name; });
      name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
      head.push(prop('Group name', name), button('Ungroup', 'ts-field-btn', () => saveGroups(groups().filter(g => g.id !== group.id)), 'The screens stay as they are'));
    }
    box.appendChild(section(`${ids.length} screens picked`, ...head));
    const some = [];
    const layers = S().LAYERS.map(l => {
      const at = layerOn(ids, l);
      if (at.n && at.n < at.can) some.push(l.name);
      return layerSwitch(ids, l);
    });
    box.appendChild(section('What it shows', ...layers, some.length ? el('p', 'ts-props-hint ss-hint', `Only on some of them: ${some.join(', ')}.`) : null));
    return box;
  }

  function obsInspector(o) {
    const box = el('div', 'ls-props ss-props');
    const host = el('div', 'ss-embed');
    renderObsDetail(host, o);
    host.querySelector('.outputs-detail-header')?.remove();
    box.appendChild(section(o.name, host));
    return box;
  }

  // Pieces of LED standing apart, fed from one screen by an LED processor: set in Stage setup (led_wall.js has their settings).
  let panelId = null;   // the piece picked
  const piecesOf = (sc) => (S().cleanSetup(settings.screenSetup)[sc.id] || {}).panels || [];
  const canMap = (sc) => !!sc && sc.kind !== 'stage' && !S().mediaCanvas(canvases(), sc) && sc.kind === 'wall';
  // What kind of screen it is, in Room and in Stage setup: LED wall is what gives it pieces, any other kind takes them away.
  function kindRows(sc) {
    const kind = el('select', 'ts-select'), n = piecesOf(sc).length;
    kind.setAttribute('aria-label', 'What kind of screen');
    S().KINDS.forEach(k => kind.appendChild(new Option(k.name, k.id)));
    kind.value = sc.kind;
    kind.addEventListener('change', () => savePieces(S().setKind(settings, sc.id, kind.value)));
    return [prop('Type', kind), n ? el('p', 'ts-props-hint ss-hint', `Split into ${n} pieces. Any other type puts it back to one picture.`) : null];
  }
  function savePieces(setup) {
    settings.screenSetup = setup;
    saveSettingsPatch({ screenSetup: setup });
    if (typeof applyOutputCanvases === 'function') applyOutputCanvases();
    readRoom();
    if (numbersOn) showNumbers(true);
    setTimeout(render);   // the box typed in has let go by then
  }
  function mapWall(id) {
    if (!piecesOf({ id }).some(p => p.id === panelId)) panelId = (piecesOf({ id })[0] || {}).id || null;
    screenId = id; focus = 'screen';
    if (tab === 'stage') render(); else setTab('stage');
  }
  // Delete takes the picked LED piece away, ⌘Z puts it back, as their buttons and menus do.
  document.addEventListener('keydown', (e) => {
    const z = (e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z';
    if ((!z && e.key !== 'Delete' && e.key !== 'Backspace') || tab !== 'stage' || scan || focus !== 'screen' || !screenId || !document.querySelector('.ss-room')?.offsetParent) return;
    if (e.target.closest('input, select, textarea, [contenteditable="true"]') || document.querySelector('.modal:not(.hidden), .me')) return;
    if (z ? window.KairoLedWall.putBack(ledCtx(screenId)) : panelId && window.KairoLedWall.removePiece(ledCtx(screenId))) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  function ledCtx(id) {
    const find = () => { readRoom(); return screens.find(x => x.id === id) || null; };
    const own = () => S().cleanSetup(settings.screenSetup)[id] || {};
    let seed = null;   // where the screen stands in the room, so its pieces start there
    return {
      el, button, section, prop, numBox, pair,
      picked: () => (focus === 'screen' && screenId === id ? panelId : null),
      pick(pid, show) { panelId = pid; screenId = id; focus = 'screen'; if (show) render(); },
      screen: () => { const sc = find(); return sc && Object.assign({ id, name: sc.name }, (({ w, h }) => ({ w, h }))(sizeOf(sc))); },
      panels: () => ({ list: S().cleanPanels(own().panels), words: own().wordsPanel || null }),
      seed: () => {
        if (!seed) {
          if (!own().stage && stage && stage.host.isConnected && !piecesOf({ id }).length) keepStage();
          seed = own().stage || (piecesOf({ id }).find(p => p.stage) || {}).stage || { x: 0, y: 0, w: 0.6 };
        }
        return seed;
      },
      save(panels, words) {
        savePieces(S().withSetup(settings, id, { panels, wordsPanel: words }));
      },
      join() { panelId = null; savePieces(S().joinPanels(settings, id)); },
      picture() {
        const m = own().media || backgroundOn(id);
        return m ? thumbOf(m, 'lw-pic') : null;
      },
    };
  }

  // The inspector the way Theme Studio's is: sections that fold under a title, each control in a quiet box with its
  // name inside ("Kind  Audience screen"). Same classes as theme_studio_fields.js, so the two panels look alike.
  const closedSections = new Set(['Video director', 'Director looks', 'MIDI', 'Fine-tune colours']);   // what is rarely needed starts folded
  function section(title, ...children) {
    const s = el('div', 'ts-props-section');
    s.dataset.name = title.replace(/\s*\(\d+\)$/, '');
    const head = el('button', 'ts-props-section-label'); head.type = 'button';
    const chev = el('span', 'ts-props-chevron'); chev.setAttribute('aria-hidden', 'true');
    head.append(el('span', '', title), chev);
    const body = el('div', 'ts-props-section-body');
    children.forEach(c => c && body.appendChild(c));
    const key = s.dataset.name;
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
  // The panel with nothing to set: the words in its middle, as Theme Studio's.
  function nothingPicked(text) {
    const box = el('div', 'ts-props-empty');
    box.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" opacity="0.3" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><line x1="8" y1="20" x2="16" y2="20"/></svg>';
    box.appendChild(el('span', '', text));
    return box;
  }
  // A named field, drawn as every inspector draws one (labeledField, theme_studio_fields.js): the name outside, on the left.
  function prop(label, control) {
    const boxed = control.tagName === 'SELECT' || (control.tagName === 'INPUT' && /^(text|number|search)$/.test(control.type));
    if (boxed) {
      control.classList.remove('setting-input');   // a field taken from Settings: the line's box is its box
      if (control.tagName === 'SELECT') control.classList.add('ts-select');
      if (!control.getAttribute('aria-label')) control.setAttribute('aria-label', label);
    }
    return labeledField(label, control, { bare: !boxed });
  }
  function pair(...fields) { return fieldRow(fields, { cols: 2 }); }   // two to a line, as in Theme Studio

  // The output editor's parts (app_outputs.js), redrawn as inspector boxes. Its controls are moved, not copied, so the
  // outputs code that updates them by class or data attribute keeps working.
  function groupRow(group) {
    const label = group.querySelector(':scope > .setting-label');
    const control = group.querySelector(':scope > select, :scope > input');
    const pair = !control && group.children.length === 2 && group.querySelector(':scope > div');
    if (label && pair && pair.querySelectorAll(':scope > input').length === 2) return labeledField(label.textContent.trim(), [...pair.children]);   // width × height
    if (!label || !control) return group;
    if (control.dataset.resolutionFor) return resolutionRow(control.dataset.resolutionFor);
    return prop(label.textContent.trim(), control);
  }
  // A display's resolution: the screen's own size, or one set here (the output draws at it, scaled to fill the screen).
  function resolutionRow(id) {
    const own = typeof outputResolutionOf === 'function' ? outputResolutionOf(id) : null;
    const shown = own || (typeof displayResolutionOf === 'function' ? (displayResolutionOf(id).text.match(/(\d+)\s*×\s*(\d+)/) || []).slice(1).map(Number) : []);
    const [w0, h0] = own ? [own.width, own.height] : (shown.length === 2 ? shown : [1920, 1080]);
    const side = (v, name) => {
      const i = el('input'); i.type = 'number'; i.min = '16'; i.max = '16384'; i.step = '1'; i.value = String(v);
      i.setAttribute('aria-label', `${name} in pixels`);
      return i;
    };
    const w = side(w0, 'Width'), h = side(h0, 'Height');
    const save = () => {
      const W = Math.round(Number(w.value)), H = Math.round(Number(h.value));
      if (!(W >= 16 && H >= 16)) { w.value = String(w0); h.value = String(h0); return; }
      if (W === w0 && H === h0) return;
      setOutputResolution(id, { width: W, height: H });
      readRoom(); render();
    };
    [w, h].forEach(i => i.addEventListener('change', save));
    const row = labeledField('Resolution', [w, el('span', 'ts-field-unit ss-times', '×'), h]);
    row.title = own ? 'Set here. The output draws at this size, scaled to fill its screen.' : 'The screen’s own size. Type another to draw the output at it.';
    if (!own) return row;
    const back = button('Use the screen’s size', 'ts-field-btn ss-part', () => { setOutputResolution(id, null); readRoom(); render(); });
    return [row, back];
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
  const blendLinked = new Set();   // screens whose four edges change together
  function sublabel(text, title) { const h = el('div', 'ts-props-section-label ss-sublabel', text); h.title = title; return h; }
  const pctBox = (name, v, title, onChange) => numBox(name, Math.round(v * 100), { min: 0, max: 50, unit: '%', title, onChange: (n) => onChange(n / 100) });
  function shapeRows(sc) {
    const sh = sc.shape;
    const set = (change) => {
      const next = S().withSetup(settings, sc.id, { shape: S().cleanShape(Object.assign({}, sh, change)) });
      settings.screenSetup = next; saveSettingsPatch({ screenSetup: next });
      if (typeof applyOutputShapes === 'function') applyOutputShapes();
      readRoom(); render();
    };
    const rows = [];
    const cs = sh.corners || [sh.radius, sh.radius, sh.radius, sh.radius];
    rows.push(sublabel('Corners', 'How round each corner is'), linkedFields({
      ...CORNER_BOXES, values: [cs[0], cs[1], cs[3], cs[2]], linked: !sh.corners, make: pctBox,
      onLink: (on) => set(on ? { radius: cs[0], corners: null } : { corners: cs.slice() }),
      onChange: (v, linked) => set(linked ? { radius: v[0], corners: null } : { corners: [v[0], v[1], v[3], v[2]] }),
    }));
    const edges = ['left', 'right', 'top', 'bottom'], side = { left: 'M5 5v14', right: 'M19 5v14', top: 'M5 5h14', bottom: 'M5 19h14' };
    rows.push(sublabel('Edge blend', 'How far each edge fades where projectors overlap'), linkedFields({
      names: edges.map(k => `${k[0].toUpperCase()}${k.slice(1)} edge`), values: edges.map(k => sh.blend[k]), make: pctBox,
      icons: edges.map(k => `<path d="M5 5h14v14H5z" stroke-width="1.6" opacity=".35"/><path d="${side[k]}"/>`),
      linked: blendLinked.has(sc.id) && edges.every(k => sh.blend[k] === sh.blend.left),
      onLink: (on) => { if (on) blendLinked.add(sc.id); else blendLinked.delete(sc.id); set(on ? { blend: Object.fromEntries(edges.map(k => [k, Math.max(...Object.values(sh.blend))])) } : {}); },
      onChange: (v) => set({ blend: Object.fromEntries(edges.map((k, n) => [k, v[n]])) }),
    }));
    if (Object.values(sh.blend).some(v => v > 0)) {
      rows.push(pair(numBox('Brightness', sh.gamma, { min: 0.5, max: 4, step: 0.1, title: 'Raise it if the overlap looks dark, lower it if it looks bright', onChange: (v) => set({ gamma: v }) })));
    }
    const mask = el('select', 'ts-select'); mask.setAttribute('aria-label', 'Mask picture');
    mask.title = 'For an odd-shaped wall: white shows the picture, black or clear hides it';
    mask.appendChild(new Option('None', ''));
    mediaItems.filter(m => m.kind === 'image').forEach(m => mask.appendChild(new Option(m.name, m.url)));
    if (sh.mask && !mediaItems.some(m => m.url === sh.mask)) mask.appendChild(new Option('Missing picture', sh.mask));
    mask.value = sh.mask || '';
    mask.addEventListener('change', () => set({ mask: mask.value || null }));
    rows.push(prop('Shape from a picture', mask));
    return rows;
  }

  // What a canvas plays: the cue's background, nothing, or its own video or picture from the Media Bin.
  // With `leave`, the first choice is "Leave as it is" and picks null.

  // The picked canvas: its name, size, the two switches the reference has, and its screens drawn on it.
  function canvasInspector() {
    const box = el('div', 'ls-props ss-props');
    const c = canvas();
    if (!c) { box.appendChild(nothingPicked('Pick a canvas.')); return box; }
    const name = el('input'); name.type = 'text'; name.value = c.name; name.maxLength = 40; name.setAttribute('aria-label', 'Name of the canvas');
    name.addEventListener('change', () => { const n = name.value.trim(); if (n && n !== c.name) editCanvas(c.id, { name: n }); });
    const del = button('Delete canvas', 'ts-field-btn danger', () => confirmDeletePopover(del, `Delete “${c.name}”?`, () => deleteCanvas(c.id)));
    const px = (v, label, key) => numBox(label, v, { min: 16, max: 16384, unit: 'px', title: `${label === 'W' ? 'Width' : 'Height'} in pixels`, onChange: (n) => editCanvas(c.id, { [key]: n }) });
    box.appendChild(section('Canvas', prop('Name', name), pair(px(c.width, 'W', 'width'), px(c.height, 'H', 'height')), el('p', 'ts-props-hint ss-hint', c.shares ? 'One picture across its screens, words and all.' : 'One picture across its screens. Words stay on each screen.'), del));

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
    box.appendChild(section(`Screens (${members.length})`, ...on));

    const spans = toggleField('One picture across them', c.spans, (v) => editCanvas(c.id, { spans: v }));
    spans.title = 'Off: each screen shows its own picture, as if not on a canvas';
    const now = c.media ? c.media : c.followsMain ? 'main' : 'none';
    const mood = fromMood({ canvas: c, members: members.map(x => x.id) });
    const video = mediaRow(mood ? mood.media : now, [['Same as main', 'main'], ['Nothing', 'none']], (v) => { keepOwn(c.id, typeof v === 'string' ? null : v); editCanvas(c.id, typeof v === 'string' ? { media: null, followsMain: v === 'main' } : { media: Object.assign({}, v, { at: Date.now() }), followsMain: true }); }, mood && { mood: mood.name, shared: true, off: mood.off });
    if (c.spans) {
      const words = toggleField('Words across them', c.shares, (v) => editCanvas(c.id, { shares: v }));
      words.title = 'Off: each screen shows all the words in its own theme, for screens that stand apart';
      box.appendChild(section('What it shows', words));
    }
    box.appendChild(section('Video', spans, c.spans ? video : null, el('p', 'ts-props-hint ss-hint', !c.spans ? 'Each screen shows its own picture.' : mood ? 'Choose another to replace the mood’s here.' : 'A mood can change it for its part. Then it comes back.')));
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
  function inspector() {
    const box = focus === 'obs' && obsOutput() ? obsInspector(obsOutput()) : focus === 'canvas' && canvas() ? canvasInspector() : focus === 'several' ? severalInspector() : screenInspector();
    if (focus !== 'several') paged(box);
    // What is picked, named at the top as in Theme Studio.
    const first = box.querySelector(':scope > .ts-props-section');
    if (first) {
      const [kind, name] = focus === 'several' ? ['several', `${several.size} screens`] : focus === 'canvas' ? ['canvas', canvas().name] : ['screen', (screen() || obsOutput() || {}).name || 'Screen'];
      first.before(kindHeader(kind, name));
      const lead = focus === 'canvas' ? (Object.values(across()).find(a => a.canvas.id === canvasId) || {}).lead : focus === 'screen' && screen() && screen().kind !== 'stage' ? screenId : null;
      if (lead) {
        const on = across()[lead];
        const acts = el('div', 'ss-style');
        acts.append(button(on ? `Style ${on.canvas.name}` : 'Style this screen', 'modal-btn primary', () => styleScreen(lead), on ? 'Its background, colours, shade, overlays and text, across its screens' : 'Its background, colours, shade, overlays and text'));
        if (focus === 'screen' && canMap(screen())) acts.append(button('Map LED wall', 'modal-btn secondary', () => mapWall(screenId), 'The pieces of LED this screen feeds, and where they stand'));
        first.before(acts);
      }
    }
    return box;
  }
  // A screen's or canvas's settings under tabs, the same ones as Theme Studio's panel (.ts-props-tabs). The tab stays as
  // it is from one screen to the next.
  let page = 'Setup';
  const PAGES = { Setup: ['Screen', 'Output', 'Canvas', 'Screens'], Content: ['What it shows', 'Video', 'Video director'], Layout: ['Shape', 'Picture'] };
  function paged(box) {
    const all = [...box.querySelectorAll(':scope > .ts-props-section')];
    const names = Object.keys(PAGES).filter(n => all.some(s => PAGES[n].includes(s.dataset.name)));
    if (names.length < 2) return;
    const shown = names.includes(page) ? page : names[0];
    all.forEach(s => s.classList.toggle('ts-tab-hidden', !PAGES[shown].includes(s.dataset.name)));
    const tabs = el('div', 'ts-props-tabs'); tabs.setAttribute('role', 'group'); tabs.setAttribute('aria-label', 'Settings shown');
    names.forEach(n => {
      const b = button(n, 'ts-tab-btn' + (n === shown ? ' active' : ''), () => { page = n; render(); });
      b.setAttribute('aria-pressed', String(n === shown));
      tabs.appendChild(b);
    });
    box.prepend(tabs);
  }
  // A deleted cue leaves no segment pointing at it (the server would call a cue that no longer exists).
  function unlinkSegments(id) {
    const list = typeof segmentList !== 'undefined' ? segmentList : [];
    list.filter(seg => seg.column === id).forEach(seg => setPartMood(seg, null));
  }


  function render() {
    if (!overlay) return;
    if (overlay.contains(document.activeElement) && /INPUT/.test(document.activeElement.tagName) && document.activeElement.type === 'text') return;
    readRoom();
    if (window.KairoMoodWindow?.isOpen()) return;   // Moods draws itself; the room is drawn again on the way out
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
    const blank = !screens.length, feed = inFeed();
    body.classList.toggle('ss-scanning', !!scan);
    body.classList.toggle('ls-body-empty', blank);
    inner.children[1].style.display = blank || scan || feed ? 'none' : '';
    const low = scan ? scan.box : feed ? feedFloor(feed.id) : el('div', 'ss-low' + (blank ? ' ss-low-blank' : ' ss-low-empty'));
    if (blank && !scan) low.append(noScreens());
    const last = inner.lastElementChild;
    if (last !== low) { const was = last.scrollTop; last.replaceWith(low); low.scrollTop = was; }
    left.replaceWith(tab === 'stage' ? stageColumn() : roomColumn());
    // The same thing still picked keeps its place in the panel: a change lower down doesn't jump back to the top.
    const key = [tab, focus, page, screenId, panelId, [...several].join(), canvasId].join('|');
    const props = tab === 'stage' ? stageInspector() : inspector();
    props.dataset.subject = key;
    props.hidden = blank;
    const keep = right.dataset.subject === key ? right.scrollTop : 0;
    right.replaceWith(props);
    if (keep) props.scrollTop = keep;
  }

  // The workspace draws at once from what is known; the display list, overlays and media library load behind it and it
  // redraws when they arrive (the media library alone can take seconds on a church's drive).
  // quiet: only showing the workspace (the app tutor), so the starter looks are not written yet.
  async function open({ quiet = false } = {}) {
    if (overlay) return;
    grid = G.gridFor(settings);
    focus = 'screen';
    // The Looks list with its starters (a room that never opened the Director has none saved yet).
    if (!quiet && window.KairoVideoLooks) { const before = (settings.directorLooks || []).length; window.KairoVideoLooks.load(); if ((settings.directorLooks || []).length !== before) window.KairoVideoDirector?.reloadLayouts?.(); }
    overlay = el('div', 'ls-overlay');
    overlay.appendChild(el('div', 'ls-panel'));
    overlay.setAttribute('role', 'region');
    overlay.setAttribute('aria-label', 'Screens');
    overlay.addEventListener('pointerdown', () => {
      pressing = true;
      const done = () => { pressing = false; document.removeEventListener('pointerup', done); document.removeEventListener('pointercancel', done); };
      document.addEventListener('pointerup', done); document.addEventListener('pointercancel', done);
    }, true);
    document.body.appendChild(overlay);
    document.querySelector('.main-layout')?.classList.add('hidden-el');
    document.getElementById('show-btn')?.classList.add('active');
    history.start();
    render();
    const mine = overlay;
    const settle = (p, fallback) => Promise.resolve(p).catch(() => fallback);
    const [, overlays, media] = await Promise.all([
      settle(typeof refreshDisplayStatus === 'function' ? refreshDisplayStatus() : null, null),   // the room is read from what is known if it fails
      settle(window.KairoOverlays && window.KairoOverlays.load ? window.KairoOverlays.load() : [], []),
      settle(typeof fetchAllMediaItemsForBin === 'function' ? fetchAllMediaItemsForBin() : [], []),
    ]);
    if (overlay !== mine) return;   // closed while loading
    overlayList = Array.isArray(overlays) ? overlays : [];
    mediaItems = (Array.isArray(media) ? media : []).filter(m => m && m.url && (m.kind === 'video' || m.kind === 'image'));
    render();
  }
  function close() {
    window.KairoMoodWindow?.close();
    if (!overlay) return;
    if (scan) scan.close();
    showNumbers(false);
    tab = 'room'; feedOn = false;
    history.end();
    overlay.remove(); overlay = null;
    screenId = null; several.clear();
    clearPatterns();
    disposeStage();
    document.getElementById('show-btn')?.classList.remove('active');
    if (!document.getElementById('lights-btn')?.classList.contains('active')) document.querySelector('.main-layout')?.classList.remove('hidden-el');
    backDone();
  }
  document.getElementById('show-btn')?.addEventListener('click', () => (!overlay ? open() : tab === 'room' && !window.KairoMoodWindow?.isOpen() ? close() : leaveMoodsThen(() => setTab('room'))));   // from Moods or Stage setup it goes to Room
  document.getElementById('moods-btn')?.addEventListener('click', () => openMoodsFor({}));
  document.querySelectorAll('.tb-studio-btn').forEach(b => {
    if (b.id !== 'show-btn' && b.id !== 'moods-btn' && b.closest('.tb-group')) b.addEventListener('click', (e) => {
      if (!overlay || !window.KairoLiveEdit.has('mood')) { close(); return; }
      e.stopImmediatePropagation();   // Moods asks about its changes first, then this press goes through
      leaveMoodsThen(() => b.click());
    }, true);
  });

  const style = document.createElement('style');
  // The shell (overlay, columns, titles) is the Lights workspace's (lights_studio.js); only the grid is styled here.
  style.textContent = `
    .ls-center-in.ss-fixed { overflow: hidden; padding: var(--space-4) var(--space-6) var(--space-5); gap: var(--space-3); align-items: stretch; }
    .ls-center-in.ss-fixed > :first-child, .ls-center-in.ss-fixed > :last-child { margin-top: 0; margin-bottom: 0; }
    .ss-bar { flex: none; display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: var(--space-3); min-height: 36px; }
    .ss-bar .modal-btn { min-width: 96px; }
    .ss-bar-left { grid-column: 1; display: flex; gap: var(--space-1); }
    .ss-undo:disabled { opacity: .35; pointer-events: none; }
    .ss-frame { flex: 1 1 0; min-width: 0; min-height: 220px; display: flex; flex-direction: column; box-sizing: border-box; border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; }
    .ss-frame-head { flex: none; box-sizing: border-box; min-height: 60px; padding: 20px 20px 0; }   /* one height on all three tabs, so the screens never move between them */
    .ss-scroll { flex: 1; min-height: 0; overflow: hidden auto; }
    .ls-stage.ss-stage { min-height: 100%; aspect-ratio: auto; max-width: none; border: 0; border-radius: 0; background: none; }
    .ss-scr, .ss-wall { position: absolute; box-sizing: border-box; cursor: pointer; }
    .ss-room > .ss-scr, .ss-room > .ss-wall { cursor: grab; touch-action: none; }
    .ss-dragging, .ss-dragging * { cursor: grabbing !important; user-select: none; }
    .ss-grip { display: none; position: absolute; right: -4px; bottom: -4px; width: 8px; height: 8px; border-radius: 2px; background: rgba(255, 255, 255, 0.7); cursor: nwse-resize; z-index: 3; }
    .ss-room > .ss-scr:hover > .ss-grip, .ss-room > .ss-scr.sel > .ss-grip, .ss-room > .ss-wall:hover > .ss-grip, .ss-room > .ss-wall.sel > .ss-grip { display: block; }
    .ss-guide { position: absolute; background: rgba(255, 255, 255, 0.35); pointer-events: none; z-index: 4; }
    .ss-marquee { position: absolute; background: rgba(255, 255, 255, 0.08); pointer-events: none; z-index: 4; }
    .ss-guide-x { top: 0; bottom: 0; width: 1px; }
    .ss-guide-y { left: 0; right: 0; height: 1px; }
    .ss-scr { display: flex; border-radius: var(--radius-sm); background: #000; outline: none; }
    .ss-scr > .monitor-frame-fit { flex: 1; min-width: 0; border-radius: inherit; overflow: hidden; }
    .ss-scr > .ss-pic { position: absolute; inset: 0; border-radius: inherit; overflow: hidden; }
    .ss-scr iframe { pointer-events: none; }
    .ss-low { flex: none; display: flex; flex-direction: column; gap: var(--space-4); max-height: 46%; min-height: 0; overflow: auto; }
    .ss-low > * { flex: none; }
    .ss-low-empty { display: none; }
    .ls-center-in.ss-fixed > .ss-low.ss-low-blank { margin: auto 0; max-height: none; }
    .ss-media { display: flex; flex-direction: column; gap: var(--space-2); }
    .ss-media-tile { display: flex; align-items: center; justify-content: center; width: 100%; aspect-ratio: 16 / 9; max-height: 150px; padding: 0; overflow: hidden; border-radius: var(--radius-sm); border: 1px solid var(--border-md); background: var(--bg-input); color: var(--text-3); font: inherit; font-size: var(--fs-xs); cursor: pointer; }
    .ss-media-tile.empty { border-style: dashed; }
    .ss-media-frame { position: relative; }
    .ss-media-clear { position: absolute; top: 6px; right: 6px; display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 0; border-radius: 50%; background: rgba(0, 0, 0, 0.65); color: #fff; font: inherit; font-size: 16px; line-height: 1; cursor: pointer; }
    .ss-media-mood { position: absolute; left: 6px; bottom: 6px; max-width: calc(100% - 12px); padding: 2px var(--space-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; border-radius: var(--radius-sm); background: rgba(0, 0, 0, 0.72); color: #fff; font-size: var(--fs-xs); pointer-events: none; }
    .ss-media-clear:hover { background: var(--brand); }
    .ss-media-tile:hover { border-color: var(--border-strong, var(--text-3)); color: var(--text-2); }
    .ss-media-thumb, .ss-media-thumb img, .ss-media-thumb video { display: block; width: 100%; height: 100%; object-fit: cover; }
    .ss-media-line { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
    .ss-media-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--fs-sm); color: var(--text); }
    .ss-media-line .ts-field-btn { flex: none; width: auto; padding: 0 var(--space-3); }
    .ss-picker-grid.ss-drop { outline: 1px dashed var(--brand); outline-offset: -6px; }
    .ss-picker { width: min(960px, 92vw); display: flex; flex-direction: column; max-height: 86vh; }
    .ss-picker-bar { padding: var(--space-3) var(--space-5); }
    .ss-picker-search { margin-left: auto; width: 220px; }
    .ss-picker-grid { --mb-thumb: 170px; flex: 1; min-height: 260px; max-height: 60vh; padding: var(--space-1) var(--space-5) var(--space-4); }
    .ss-picker-foot { justify-content: space-between; }
    .ss-picker-other { display: flex; gap: var(--space-2); }
    .media-card.ss-picked { border-color: var(--selected-border); box-shadow: 0 0 0 1.5px var(--selected-border); }
    .ss-scr:focus:not(:focus-visible):not(.sel):not(:hover) { outline: none; }
    /* No border at rest: the edge shows only what the pointer is on and what is picked. */
    .ss-stage .ss-scr:hover, .ss-stage .ss-wall:hover:not(:has(.ss-scr:hover)) { outline: 1px solid var(--text-3); outline-offset: 2px; }
    .ss-stage .ss-scr.sel, .ss-stage .ss-wall.sel { outline: 2px solid var(--text); outline-offset: 2px; }
    .ss-scr.ss-panel.sel, .ss-scr.ss-panel:hover { z-index: 2; }   /* over the pieces beside it, which would cut its outline */
    .ss-scr.sel > .ss-tag { font-weight: 700; color: var(--text); }
    .ss-scr.off .ss-tag { color: var(--text-3); }
    .ss-tag { position: absolute; left: 0; right: 0; top: 100%; padding-top: 6px; font-size: var(--fs-xs); color: var(--text-2); text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; }
    .ss-wall { border-radius: var(--radius-sm); }
    .ss-stage .ss-scr, .ss-stage .ss-scr .monitor-frame { border-radius: 0; }
    .ss-scr.shaped { background: transparent; }
    .ss-wall > .ss-scr .ss-tag { top: auto; bottom: 6px; padding: 0; color: #fff; text-shadow: 0 1px 2px #000; }
    .ss-walltag { position: absolute; left: 50%; top: 6px; z-index: 2; transform: translateX(-50%); padding: 0 6px; border: 0; background: none; color: #fff; text-shadow: 0 1px 2px #000; font: inherit; font-size: var(--fs-xs); white-space: nowrap; cursor: pointer; }
    .ss-walltag:hover { text-decoration: underline; }
    .ss-wall.sel .ss-walltag { font-weight: 700; }
    .ss-pic { background: #000; }
    .ss-pic:empty { background: transparent; }
    .ss-air[hidden] { display: none; }
    .ss-air::after { content: ''; position: absolute; inset: 0; border-radius: inherit; box-shadow: inset 0 0 0 1px var(--border-md); }
    .ss-idle { position: absolute; inset: 0; overflow: hidden; opacity: 0.35; }
    .ss-idle.is-alpha { background: none; }
    .ss-idle-note { position: absolute; left: 50%; bottom: var(--space-2); transform: translateX(-50%); width: max-content; max-width: calc(100% - 8px); box-sizing: border-box; padding: 2px var(--space-2); border-radius: var(--radius-sm); background: rgba(0, 0, 0, 0.72); color: var(--text-2); font-size: var(--fs-xs); text-align: center; }
    .ss-wall > .ss-scr .ss-idle-note { bottom: 42px; }   /* over its name, which a canvas has inside */
    .ss-stage [data-caption="0"] .ss-idle-note { display: none; }
    .ss-scr.ss-live-up > .ss-pic.ss-air { display: none; }
    .ss-tabs { grid-column: 2; display: inline-grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 2px; padding: 3px; border: 1px solid var(--border-md); border-radius: 999px; background: var(--bg); }
    .ss-tools { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--space-2) var(--space-3); min-height: 36px; }
    .ss-tools .modal-btn.secondary:not(:hover) { background: #08080a; }
    .ss-feed { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; gap: var(--space-3); padding: var(--space-5); border: 1px solid var(--border); border-radius: var(--radius); }
    .ss-tools-side { display: flex; align-items: center; gap: var(--space-2); }
    .ss-tools-side:last-child { margin-left: auto; }
    .ss-tools .toggle-btn { white-space: nowrap; }
    .ss-tools-num { display: inline-flex; align-items: center; gap: var(--space-2); margin-right: var(--space-2); font-size: var(--fs-sm); color: var(--text-2); white-space: nowrap; }
    .ss-num { display: none; position: absolute; inset: 0; place-items: center; color: #fff; font-size: 28px; font-weight: 800; text-shadow: 0 1px 6px rgba(0, 0, 0, 0.8); pointer-events: none; }
    .ss-room:not(.ss-numbered) .ss-num { display: grid; }
    .ss-bar-right { grid-column: 3; display: flex; align-items: center; justify-content: flex-end; gap: var(--space-3); min-width: 0; }
    .ss-bar-right > .modal-btn { flex: none; white-space: nowrap; }
    .ss-tab { min-width: 88px; padding: 6px var(--space-4); border: none; border-radius: 999px; background: none; color: var(--text-2); font: inherit; font-size: var(--fs-sm); cursor: pointer; }
    .ss-tab:hover:not(.on) { color: var(--text); }
    .ss-tab.on { background: var(--brand); color: #fff; }
    .ss-tab:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
    .ss-grouprow .ls-look-name { font-weight: 700; }
    .ss-in { padding-left: var(--space-6); }
    .ss-stage [data-caption="wall"]:not(.sel) > .ss-tag { right: auto; overflow: visible; }
    .ss-stage [data-caption="wall"] .ss-why, .ss-stage [data-caption="wall"]:not(.sel) .ss-piece { display: none; }
    .ss-stage [data-caption="1"] > .ss-tag > .ss-why, .ss-stage [data-caption="0"]:not(.sel) > .ss-tag { display: none; }
    .ss-stage [data-caption="0"].sel > .ss-tag { z-index: 3; right: auto; padding: 4px 8px; background: var(--bg-panel); border-radius: var(--radius-sm); }
    .ss-why { display: block; color: var(--text-3); overflow: hidden; text-overflow: ellipsis; }
    .ss-wall > .ss-scr .ss-why { color: rgba(255, 255, 255, .8); }
    .ss-next { width: 100%; }
    .ss-props > .ss-style { flex: none; margin: var(--space-3) var(--space-4); display: grid; gap: var(--space-2); }
    .ss-form-modal { max-width: 460px; }
    /* A list hangs past the window's edge; a short screen scrolls the form instead. */
    @media (min-height: 700px) { .ss-form-modal, .ss-form-modal .modal-body { overflow: visible; } .ss-form-modal .modal-footer { border-radius: 0 0 var(--radius-lg) var(--radius-lg); } }
    .ss-types { display: flex; flex-wrap: wrap; gap: var(--space-2); margin-bottom: var(--space-2); }
    .ss-type { flex: 1 1 auto; padding: var(--space-2) var(--space-3); border: 1px solid var(--border-md); border-radius: var(--radius-sm); background: transparent; color: var(--text-2); font: inherit; cursor: pointer; }
    .ss-type:hover { color: var(--text); }
    .ss-type.active { border-color: var(--brand); color: var(--text); }
    .ss-form { display: flex; flex-direction: column; gap: var(--space-3); margin-top: var(--space-4); }
    .ss-form-row { display: flex; flex-direction: column; gap: var(--space-1); }
    .ss-form-name { color: var(--text-2); }
    .ss-form .setting-input { width: 100%; }
    .ss-form .ss-hint { padding: 0; margin: 0; }
    .ss-form-size { display: flex; align-items: center; gap: var(--space-2); }
    .ss-form-size[hidden] { display: none; }
    .ss-pcrop { position: absolute; inset: 0; overflow: hidden; border-radius: inherit; }
    .ss-pcrop > iframe { position: absolute; left: 0; top: 0; border: 0; transform-origin: 0 0; pointer-events: none; }
    .ss-row-btns { display: flex; gap: var(--space-2); }
    .ss-row-btns > * { flex: 1; }
    .ss-photo { position: absolute; z-index: 0; pointer-events: none; opacity: 0.55; object-fit: fill; border-radius: var(--radius-sm); }
    .ss-stage > .ss-scr, .ss-stage > .ss-wall { z-index: 1; }
    .ss-shape-part { -webkit-mask-size: 100% 100%; mask-size: 100% 100%; -webkit-mask-repeat: no-repeat; mask-repeat: no-repeat; }
    .ss-scr.ss-shaped { background: transparent; }
    .ss-ph-lead { margin: 0 0 var(--space-3); }
    .ss-ph-legend { display: flex; flex-direction: column; gap: var(--space-2); margin-bottom: var(--space-3); }
    .ss-ph-row { display: flex; align-items: center; gap: var(--space-2); }
    .ss-ph-sw { width: 14px; height: 14px; border-radius: 3px; flex: none; }
    .ss-ph-status:empty { display: none; }
    .ss-ph-left { display: flex; gap: var(--space-2); margin-right: auto; }
    .ls-body.ss-scanning { grid-template-columns: minmax(0, 1fr); }
    .ss-scanning > .ls-col, .ss-scanning > .ls-props { display: none; }
    .ss-scan { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; gap: var(--space-3); }
    .ss-scan-title { margin: 0; font-size: var(--fs-lg); font-weight: 600; }
    .ss-scan-body { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; }
    .ss-scan-foot { flex: none; display: flex; align-items: center; gap: var(--space-2); }
    .ss-scan .ss-hint { padding: 0; }
    .ss-scan-ask { flex: none; width: 100%; max-width: 460px; margin: auto !important; }
    .ss-scan-ask > .ss-scan-body { flex: none; display: block; }
    .ss-scan-ask > .ss-scan-foot { justify-content: flex-end; }
    .ss-pe-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 8px; }
    .ss-pe-head .ss-hint { margin: 0; }
    .ss-pe-zoom { display: inline-flex; align-items: center; gap: 2px; flex: none; }
    .ss-pe-zoom-n { min-width: 44px; text-align: center; font-size: var(--fs-xs); color: var(--text-secondary); font-variant-numeric: tabular-nums; }
    .ss-pe-zb { min-width: 28px; height: 26px; padding: 0 8px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: none; color: var(--text-primary); font: inherit; font-size: var(--fs-xs); cursor: pointer; }
    .ss-pe-zb:hover { background: var(--bg-hover, rgba(255,255,255,.06)); }
    .ss-pe-view { position: relative; flex: 1 1 0; min-height: 0; overflow: hidden; display: flex; align-items: flex-start; justify-content: center; border-radius: var(--radius-sm); background: rgba(0,0,0,.25); }
    .ss-pe-view.zoomed { overflow: auto; justify-content: flex-start; align-items: flex-start; }
    .ss-pe-view.pan .ss-pe-frame { cursor: grab; }
    .ss-pe-view .ss-pe-frame { flex: none; max-width: none; max-height: none; margin: auto; }
    .ss-pe-hover, canvas.ss-pe-sel { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; image-rendering: auto; }
    .ss-pe-band.sub { border-color: #fff; background: rgba(0,0,0,.25); }
    .ss-pe-frame { position: relative; width: 100%; max-height: 64vh; max-width: calc(64vh * var(--pe-ratio, 2)); border-radius: var(--radius-sm); overflow: visible; cursor: crosshair; touch-action: none; user-select: none; }
    .ss-pe-img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: fill; border-radius: var(--radius-sm); pointer-events: none; }
    .ss-pe-area { position: absolute; box-sizing: border-box; padding: 0; background: none; border: 1px dashed rgba(255,255,255,.75); border-radius: 2px; cursor: pointer; box-shadow: 0 0 0 1px rgba(0,0,0,.45); }
    .ss-pe-area:not(.set):hover, .ss-pe-area:not(.set):focus-visible { border: 2px solid #fff; background: rgba(255,255,255,.08); }
    .ss-pe-area.set { border: 2px solid var(--brand); background: color-mix(in srgb, var(--brand) 14%, transparent); }
    .ss-pe-area:focus-visible { outline: 2px solid var(--text); outline-offset: 2px; }
    .ss-pe-chip { position: absolute; left: 0; top: 0; transform: translateY(-100%); display: inline-flex; align-items: center; gap: 6px; max-width: 360px; padding: 2px 4px; font-size: var(--fs-xs); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000; background: #fff; border-radius: 3px 3px 0 0; }
    .ss-pe-area.set .ss-pe-chip { color: #fff; background: var(--brand); }
    .ss-pe-area.masked { border-color: transparent; background: none; box-shadow: none; pointer-events: none; }
    .ss-pe-area.masked .ss-pe-chip { pointer-events: auto; }
    .ss-pe-area.on .ss-pe-chip, .ss-pe-area.set .ss-pe-chip { opacity: 1; }
    .ss-pe-chip { pointer-events: auto; }
    .ss-pe-area.chip-in .ss-pe-chip { transform: none; border-radius: 0 0 3px 3px; }
    .ss-pe-chip > button { border: 0; background: none; color: inherit; font: inherit; padding: 0 4px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
    .ss-pe-chip > button:disabled { opacity: .4; cursor: default; }
    .ss-pe-chip > .ss-pe-step, .ss-pe-chip > .ss-pe-x { border-left: 1px solid currentColor; border-radius: 0; opacity: .85; }
    .ss-pe-area.ss-pe-wait { width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 50%; border: 2px solid #fff; border-right-color: transparent; background: none; pointer-events: none; animation: ss-spin .7s linear infinite; }
    @keyframes ss-spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .ss-pe-area.ss-pe-wait { animation: none; } }
    .ss-pe-scan { position: absolute; inset: 0; display: flex; align-items: flex-end; justify-content: center; padding-bottom: 12px; pointer-events: none; overflow: hidden; border-radius: var(--radius-sm); background: rgba(0,0,0,.25); font-size: var(--fs-sm); color: #fff; }
    .ss-pe-scan::before { content: ''; position: absolute; left: 0; right: 0; height: 18%; top: -18%; background: linear-gradient(to bottom, transparent, color-mix(in srgb, var(--brand) 55%, transparent), transparent); animation: ss-scan 1.4s linear infinite; }
    .ss-pe-scan > span { position: relative; padding: 4px 10px; border-radius: 4px; background: rgba(0,0,0,.6); }
    @keyframes ss-scan { to { top: 100%; } }
    @media (prefers-reduced-motion: reduce) { .ss-pe-scan::before { animation: none; display: none; } }
    .ss-pe-band { position: absolute; border: 1px solid var(--brand); background: color-mix(in srgb, var(--brand) 18%, transparent); pointer-events: none; }
    .ss-pe-menu { position: absolute; z-index: 5; width: 220px; max-height: 260px; overflow: auto; padding: 4px; background: var(--bg-menu); border: 1px solid var(--border-md); border-radius: var(--radius-sm); box-shadow: 0 8px 24px rgba(0,0,0,.45); cursor: default; }
    .ss-pe-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 8px; border: 0; border-radius: 4px; background: none; color: var(--text); font: inherit; font-size: var(--fs-sm); text-align: left; cursor: pointer; }
    .ss-pe-item > .ss-dim { margin-left: auto; }
    .ss-pe-item:hover, .ss-pe-item:focus-visible { background: var(--selected-dim); outline: none; }
    .ss-pe-item.on { color: var(--brand); }
    .ss-pe-no { color: var(--text-2); border-top: 1px solid var(--border); border-radius: 0 0 4px 4px; margin-top: 4px; }
    .ss-props > .setting-hint { padding: var(--space-4); margin: 0; }
    .ss-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; background: var(--border-md); }
    .ss-dot.on { background: var(--brand); }
    .ls-look.ss-suggest { justify-content: center; border: 1px dashed var(--border-md); color: var(--text-2); }
    .ls-look.ss-suggest:hover { color: var(--text); }
    /* The left column reads like the properties column: headings as its section titles, groups as its sub-labels. */
    .ss-dim { font-size: var(--fs-sm); color: var(--text-3); }
    .ss-check { display: flex; align-items: center; gap: var(--space-2); font-size: var(--fs-md); color: var(--text); cursor: pointer; }
    .ss-check .ss-dim { margin-left: auto; }
    .ss-checks { display: grid; grid-template-columns: 1fr 1fr; gap: var(--space-2) var(--space-3); }
    .ss-checks.ss-checks-one { grid-template-columns: 1fr; }
    .ss-props { padding: 0; display: flex; flex-direction: column; }
    .ss-props::after { content: ''; flex: none; height: 76px; }   /* scrolled to its end, the last buttons stand clear of the helper's logo */
    .ss-props[hidden] { display: none; }
    .ss-props > :not(.ts-props-empty) { flex: none; }
    /* Looks modal */
    .ss-looks { width: min(1100px, 96vw); max-height: 88vh; display: flex; flex-direction: column; }
    .ss-routing { align-self: flex-start; margin-top: 6vh; }   /* hung from the top, so its view switch stays put when the height changes */
    .ss-lk-title { display: flex; align-items: center; gap: var(--space-5); }
    .ss-lk-title h2 { margin: 0; font-size: var(--fs-lg); }
    .ss-lk-body { display: block; overflow: auto; }
    .ss-props .ss-live-row .ts-line-label { color: var(--text); }
    .ss-props .ss-live-row .ts-line-label::before { content: ''; display: inline-block; width: 6px; height: 6px; margin-right: 6px; border-radius: 50%; background: var(--brand); vertical-align: middle; }
    .ss-props .theme-pick > svg { flex: none; color: var(--text-2); }
    .ss-props .theme-pick > span:not([class]) { display: none; }
    .ss-props .theme-pick > .ts-theme-thumb { flex: none; }
    .ss-theme-name { color: var(--text); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ss-props .ss-hint { padding: 0; margin: -6px 0 0; }
    .ss-props .ss-sublabel { padding: 4px 0 0; font-size: 11px; color: var(--text-2); }
    .ss-props .ts-field-btn { height: 30px; }
    .ss-map { position: relative; width: 100%; background: #08080a; border: 1px solid var(--border); border-radius: var(--radius-sm); overflow: hidden; }
    .ss-map-part { position: absolute; box-sizing: border-box; padding: 2px; border: 1px solid var(--border-md); background: var(--bg-hover); color: var(--text-2); font: inherit; font-size: var(--fs-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
    .ss-map-part.sel { border-color: var(--text); color: var(--text); }
    .ss-embed { display: flex; flex-direction: column; gap: var(--space-3); min-width: 0; }
    .ss-embed .outputs-obs-link { margin: 0; }
    .ss-embed .outputs-obs-link .settings-section-head { flex-wrap: wrap; gap: var(--space-2); }
    .ss-embed .outputs-obs-link .settings-section-label { flex: 1 0 100%; }
    .ss-embed .outputs-obs-link .settings-section-head .modal-btn { white-space: nowrap; }
    .ss-status { font-size: var(--fs-xs); color: var(--text-3); }
    .mood-overlays { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
    .ss-embed select, .ss-embed input[type="text"], .ss-embed input[type="number"] { max-width: 100%; }
    .ss-part { margin: 0; }
    .ss-trigger { display: flex; flex-direction: column; gap: var(--space-2); }
  `;
  document.head.appendChild(style);

  // The order of service is read again every few seconds: drawn again only when it changed, or an open list would close mid-choice.
  let seenSegments = '';
  let livePart = null;   // the part that is on (null: not known yet)
  function segmentsChanged() {
    const now = JSON.stringify(typeof segmentList !== 'undefined' ? segmentList : []);
    if (now === seenSegments) return;
    seenSegments = now;
    // A part that starts without a mood: the last mood's pictures leave the screens that have a background of their own, and
    // each screen shows what Room sets again. Not while a mood of the operator's own is up: that one stays till it is turned off.
    const live = (typeof segmentList !== 'undefined' ? segmentList : []).find(x => x.status === 'live') || null;
    if (live && livePart !== null && livePart !== live.id && !live.column && serviceMoods()) history.aside(() => {
      const room = audience();
      bringOwnBack(room.map(x => x.id), []);
      room.forEach(layersHome);
    });
    livePart = live ? live.id : livePart === null ? '' : livePart;
    render();
    window.KairoMoodWindow?.followService();
  }
  // The moods and screens by name, for the global search: read from what is saved, so it works with Screens closed.
  function searchList() {
    const detected = typeof cachedScreens !== 'undefined' ? cachedScreens : [];
    return {
      moods: cues().columns.map(c => ({ id: c.id, name: c.name })),
      screens: S().fromSettings(settings, detected, typeof PRIMARY_DISPLAY !== 'undefined' ? PRIMARY_DISPLAY : null).map(x => ({ id: x.id, name: x.name })),
      canvases: canvases().map(c => ({ id: c.id, name: c.name })),
    };
  }
  function openCanvas(id) { openRoom(); setTab('room'); pickCanvas(id); }
  window.KairoShow = { screenRemoved, moodsArrived, searchList, openCanvas, segmentsChanged, openMoods: openMoodsFor, moodCtx, moodOf, setMoods, outputsChanged, overlaysChanged, clipsCleared, clipsNow, lentBack, clipsPlaying, open, openRoom, openTab, openRouting, openAddScreen, close, fireById, fireAt, fireByName, cueActions, layoutSent, isOpen: () => !!overlay };
})();
