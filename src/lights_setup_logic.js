// KAIRO — the guided lighting setup's rules, with no page in them so they can be tested in Node.
//
// The steps and when each counts as done, where a light is drawn for a look (the Practice preview,
// which sends nothing), how a drag on the stage becomes a place, and how a scan's answer is put in
// words. lights_setup.js draws with these.

(function (root) {
  'use strict';

  const STEPS = [
    { id: 'find', name: 'Find' },
    { id: 'place', name: 'Place' },
    { id: 'moods', name: 'Pick moods' },
    { id: 'practice', name: 'Try in practice' },
    { id: 'live', name: 'Go live' },
  ];
  // The moods the server makes (kairo-lighting setup.rs), in the order they are listed.
  const MOOD_IDS = ['mood-welcome', 'mood-worship', 'mood-prayer', 'mood-preaching', 'mood-off'];

  const placed = (cfg) => cfg.fixtures.filter(f => f.placed);
  const unplaced = (cfg) => cfg.fixtures.filter(f => !f.placed);
  const hasMoods = (cfg) => MOOD_IDS.every(id => cfg.scenes.some(s => s.id === id));

  // Which steps are done. Practice is done once a mood has been tried; Go live once sending is on.
  function done(cfg, tried) {
    const n = cfg.fixtures.length;
    return {
      find: n > 0,
      place: n > 0 && unplaced(cfg).length === 0,
      moods: hasMoods(cfg),
      practice: !!tried,
      live: !!cfg.enabled,
    };
  }

  // The step to open on: the first that isn't done, so a volunteer coming back carries on.
  function firstOpen(cfg, tried) {
    const d = done(cfg, tried);
    return (STEPS.find(s => !d[s.id]) || STEPS[STEPS.length - 1]).id;
  }

  const stepAfter = (id) => (STEPS[STEPS.findIndex(s => s.id === id) + 1] || STEPS[STEPS.length - 1]).id;
  const stepBefore = (id) => (STEPS[STEPS.findIndex(s => s.id === id) - 1] || STEPS[0]).id;

  // What a light shows for the look that is up: its colour and how bright, or nothing when it is out
  // (not in the look, blackout, or no look yet). A slow fade shows its first colour.
  // `gains` (optional) is what physical faders have set: { lights: {id: percent}, scenes: {id: percent} }.
  // `live` (optional) is what the room is doing now: { follow: '#rrggbb' } is the screen's colour, taken by
  // the lights in the groups set to follow it.
  function preview(cfg, sceneId, fixtureId, blackout, gains, live) {
    const out = { on: false, color: '#ffffff', level: 0 };
    if (blackout || !sceneId) return out;
    const scene = cfg.scenes.find(s => s.id === sceneId);
    const lv = scene && scene.levels.find(l => l.fixture === fixtureId);
    if (!lv || !(lv.level > 0)) return out;
    const g = gains || {};
    const part = (m, id) => (m && Number.isFinite(m[id]) ? m[id] / 100 : 1);
    const level = Math.max(0, Math.min(100, lv.level)) * part(g.lights, fixtureId) * part(g.scenes, sceneId);
    let color = lv.color || '#ffffff';
    const fx = cfg.fixtures.find(f => f.id === fixtureId);
    let shown = level;
    if (live && Number.isFinite(live.pulse) && fx && pulsesGroup(cfg, fx.group)) shown = level * live.pulse / 100;
    if (live && live.follow && fx && followsGroup(cfg, fx.group)) color = live.follow;
    return { on: shown > 0, color, level: shown };
  }

  // The light groups there are, in the order they first appear; the unnamed one is '' and shows as "Lights".
  function groupsOf(cfg) {
    const seen = [];
    for (const f of cfg.fixtures) if (!seen.includes(f.group || '')) seen.push(f.group || '');
    return seen.map(g => ({ id: g, label: g || 'Lights' }));
  }
  const pulsesGroup = (cfg, group) => ((cfg.pulse || {}).groups || []).includes(group || '');
  const followsGroup = (cfg, group) => ((cfg.follow || {}).groups || []).includes(group || '');
  // The pulse's settings as saved, with the defaults for a setup that has none.
  const pulseOf = (cfg) => Object.assign({ groups: [], floor: 40, ceiling: 100, songsOnly: true }, cfg.pulse || {});
  // A brightness typed in the page, kept to 10 to 100 (the lights never go fully dark).
  const percent = (v) => Math.max(10, Math.min(100, Math.round(Number(v) || 0)));
  // The slide-words settings as saved, with the defaults for a setup that has none.
  const slideTextOf = (cfg) => Object.assign({ enabled: false, address: '127.0.0.1', port: 9000 }, cfg.slideText || {});
  // A port typed in the page, kept to 1 to 65535 (the server checks it again).
  const port = (v) => Math.max(1, Math.min(65535, Math.round(Number(v) || 0)));
  // Turns one group's "follow the screen" on or off, returning the new list (the others untouched).
  function toggleGroup(list, group, on) {
    const rest = (list || []).filter(g => g !== group);
    return on ? [...rest, group] : rest;
  }

  // The fader (a control change) set to a light or look, if there is one.
  const faderFor = (cfg, kind, id) => (cfg.faders || []).find(f => f.target.kind === kind && f.target.id === id) || null;
  // "Slider 7"; the controller's number, which is how it is printed on most controllers.
  const faderLabel = (f) => `Slider ${f.controller}`;

  const unit = (v) => Math.max(0, Math.min(1, v));

  // A pointer at (clientX, clientY) over a stage box `rect` → a place from 0 to 1, or null outside it.
  function placeFromPoint(rect, clientX, clientY) {
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return null;
    if (clientX < rect.left || clientX > rect.left + rect.width || clientY < rect.top || clientY > rect.top + rect.height) return null;
    return { x: unit((clientX - rect.left) / rect.width), y: unit((clientY - rect.top) / rect.height) };
  }

  // Where unplaced lights go when "Line them up" is pressed: one row, evenly spread, near the back.
  function lineUp(cfg) {
    const list = unplaced(cfg);
    return list.map((f, i) => ({ id: f.id, x: (i + 1) / (list.length + 1), y: 0.22 }));
  }

  // One step of an arrow key, as a fraction of the stage.
  const NUDGE = 0.03;
  function nudge(place, key) {
    const d = { ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE] }[key];
    return d ? { x: unit(place.x + d[0]), y: unit(place.y + d[1]) } : null;
  }

  // ── Stage views ──
  // A light sits at x (left to right), y (back to front) and z (floor to ceiling), each 0 to 1. Each view shows two of them;
  // "all" shows the three together, drawn from a corner, and only picks.
  const VIEWS = ['top', 'front', 'side', 'all'];
  const VIEW_LABEL = { top: 'Top', front: 'Front', side: 'Side', all: 'All' };
  const VIEW_EDGES = {
    top: { t: 'Back of stage', b: 'Audience' },
    front: { t: 'High', b: 'Floor', l: 'Left', r: 'Right' },
    side: { t: 'High', b: 'Floor', l: 'Back of stage', r: 'Audience' },
    all: {},
  };
  const HUNG = 0.7;
  const heightOf = (f) => (Number.isFinite(f.z) ? unit(f.z) : HUNG);
  const canMoveIn = (view) => view !== 'all';
  // Where a light is drawn in a view: u across, v down, both 0 to 1. `depth` orders the "all" view, larger is nearer.
  function project(view, f) {
    const x = unit(f.x), y = unit(f.y), z = heightOf(f);
    if (view === 'front') return { u: x, v: 1 - z, depth: y };
    if (view === 'side') return { u: y, v: 1 - z, depth: x };
    if (view === 'all') return { u: 0.5 + (x - y) * 0.42, v: 0.5 + (x + y) * 0.17 - z * 0.45, depth: x + y };
    return { u: x, v: y, depth: z };
  }
  // A place in a view's picture → the light's own fields that it sets (the third one stays). Nothing in "all".
  function unproject(view, u, v) {
    if (view === 'top') return { x: unit(u), y: unit(v) };
    if (view === 'front') return { x: unit(u), z: unit(1 - v) };
    if (view === 'side') return { y: unit(u), z: unit(1 - v) };
    return null;
  }
  function nudgeIn(view, f, key) {
    const d = { ArrowLeft: [-NUDGE, 0], ArrowRight: [NUDGE, 0], ArrowUp: [0, -NUDGE], ArrowDown: [0, NUDGE] }[key];
    if (!d || !canMoveIn(view)) return null;
    const p = project(view, f);
    return unproject(view, p.u + d[0], p.v + d[1]);
  }
  // A pointer over the stage box in a view → the fields to set on a light dropped there, or null outside it.
  function placeIn(view, rect, clientX, clientY) {
    const at = placeFromPoint(rect, clientX, clientY);
    return at && canMoveIn(view) ? unproject(view, at.x, at.y) : null;
  }
  // The "all" view's floor and each light's line down to it, in picture fractions.
  const floorCorners = () => [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => { const p = project('all', { x, y, z: 0 }); return [p.u, p.v]; });
  function dropLine(f) { const a = project('all', f), b = project('all', Object.assign({}, f, { z: 0 })); return [[a.u, a.v], [b.u, b.v]]; }

  // What a scan found, in a line or two. `boxes` is the server's answer.
  function scanWords(boxes) {
    if (!boxes.length) return { tone: 'none', text: 'No lighting boxes answered. Add your lights by hand below.' };
    const names = boxes.map(b => b.name || b.ip);
    const lights = boxes.reduce((n, b) => n + b.lights.length, 0);
    const listing = boxes.some(b => b.lists_lights);
    const head = `Found ${boxes.length === 1 ? names[0] : `${boxes.length} boxes`}.`;
    if (lights) return { tone: 'found', text: `${head} ${lights} light${lights === 1 ? '' : 's'} listed.` };
    return { tone: 'boxes', text: listing ? `${head} No lights are listed yet. Add them by hand below.` : `${head} It can’t list its lights, so add them by hand below.` };
  }

  // The first universe the found boxes send out on, to put hand-picked lights where the box listens.
  function boxUniverse(boxes) {
    const all = [...new Set(boxes.flatMap(b => b.universes || []))];
    return all.length === 1 ? all[0] : null;
  }

  // A found light's name for the list: its own label, else its model, else its kind.
  function foundName(light) {
    return (light.label || light.model || 'Light').trim().slice(0, 40);
  }

  // Is a found light already in the setup?
  const isAdded = (cfg, light) => cfg.fixtures.some(f => f.rdm && f.rdm.uid === light.uid && f.rdm.node === light.node);

  // The USB adapter line of the Find step. `adapters` is the server's list, `current` the output in use
  // (`{port, family}` or null). One line, plain words; the kind of adapter is not shown here.
  function usbWords(adapters, current) {
    if (!adapters.length) return { tone: 'none', text: current ? 'The USB adapter in use isn’t plugged in right now.' : '' };
    const inUse = current && adapters.some(a => a.port === current.port);
    if (inUse) return { tone: 'found', text: 'USB DMX adapter found and in use.' };
    return { tone: 'found', text: adapters.length === 1 ? 'USB DMX adapter found.' : `${adapters.length} USB DMX adapters found.` };
  }

  // Can the adapter in use listen to a desk? Only the pro kind can.
  const canListen = (cfg) => cfg.protocol === 'usb' && !!cfg.usb && cfg.usb.family === 'pro';

  // What the library line says: how many lights are kept, or how to get some.
  function libraryWords(count, makers) {
    if (!count) return 'No library yet. Choose the library’s zip, a folder of light files, or one file.';
    return `${count} light${count === 1 ? '' : 's'} in your library${makers ? ` from ${makers} maker${makers === 1 ? '' : 's'}` : ''}.`;
  }

  // Sorts what a volunteer chose into zips (sent as they are) and light files (sent as text, in batches).
  // `files` are File-like: { name, size, webkitRelativePath? }. Anything else is left out and counted.
  const MAX_LIGHT_FILE = 1 << 20;
  function importPlan(files) {
    const plan = { zips: [], jsons: [], left: 0 };
    for (const f of files) {
      const n = String(f.name || '').toLowerCase();
      if (n.endsWith('.zip')) plan.zips.push(f);
      else if (n.endsWith('.json') && f.size <= MAX_LIGHT_FILE) plan.jsons.push(f);
      else plan.left++;
    }
    return plan;
  }
  const batches = (list, size) => { const out = []; for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size)); return out; };

  // A mode's label in the picker: its name, as the library wrote it.
  const modeLabel = (m) => m.name;

  // The one line that says whether the desk can be learned from, or '' when it can.
  function deskLine(cfg) {
    if (cfg.protocol !== 'usb' || !cfg.usb || !cfg.usb.port) return 'Learning from your desk needs a USB adapter that can listen. Choose one under Find.';
    if (cfg.usb.family !== 'pro') return 'This adapter can only send, not listen. A Pro-type adapter can.';
    return '';
  }

  // A new chase over the looks there are: the moods in order when they exist, else the first looks.
  function newChase(cfg, id) {
    const n = (cfg.chases || []).length + 1;
    const ids = hasMoods(cfg) ? MOOD_IDS.filter(m => m !== 'mood-off') : cfg.scenes.map(s => s.id);
    return { id, name: `Chase ${n}`, loop: true, steps: ids.slice(0, 4).map(scene => ({ scene, hold: 8, fade: 3 })) };
  }

  // The chase's state in a few words: "Step 2 of 4", "Stopped", "Finished".
  function chaseWords(chase, status) {
    const s = status && status.chase;
    if (!s || s.id !== chase.id) return 'Stopped';
    if (s.running) return `Step ${s.index + 1} of ${chase.steps.length}`;
    return 'Stopped';
  }

  // How long one trip round a chase takes, in seconds.
  const chaseLength = (chase) => chase.steps.reduce((t, x) => t + (Number(x.hold) || 0) + (Number(x.fade) || 0), 0);

  const api = { slideTextOf, port, pulsesGroup, pulseOf, percent, groupsOf, followsGroup, toggleGroup, newChase, chaseWords, chaseLength, deskLine, faderFor, faderLabel, libraryWords, importPlan, batches, modeLabel, usbWords, canListen, STEPS, MOOD_IDS, placed, unplaced, hasMoods, done, firstOpen, stepAfter, stepBefore, preview, placeFromPoint, lineUp, nudge, VIEWS, VIEW_LABEL, VIEW_EDGES, heightOf, canMoveIn, project, unproject, nudgeIn, placeIn, floorCorners, dropLine, scanWords, boxUniverse, foundName, isAdded };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoLightsSetupLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
