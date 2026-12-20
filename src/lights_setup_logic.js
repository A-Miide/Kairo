// KAIRO — the Lights workspace's rules, with no page in them so they can be tested in Node.
//
// Where a light is drawn for a look, how a drag on the stage becomes a place in each view, how a scan's answer
// is put in words, chases, faders and groups. lights_studio.js and lights_setup.js draw with these.

(function (root) {
  'use strict';

  // The moods the server makes (kairo-lighting setup.rs), in the order they are listed.
  const MOOD_IDS = ['mood-welcome', 'mood-worship', 'mood-prayer', 'mood-preaching', 'mood-off'];

  const placed = (cfg) => cfg.fixtures.filter(f => f.placed);
  const unplaced = (cfg) => cfg.fixtures.filter(f => !f.placed);
  const hasMoods = (cfg) => MOOD_IDS.every(id => cfg.scenes.some(s => s.id === id));

  // What a light shows for the look that is up: its colour and how bright, or nothing when it is out
  // (not in the look, blackout, or no look yet). A slow fade shows its first colour.
  // `gains` (optional) is what physical faders have set: { lights: {id: percent}, scenes: {id: percent} }.
  // `live` (optional) is what the room is doing now: { follow: '#rrggbb', moodColors: [main, second] }, the colours
  // taken by the lights in the groups set to them.
  function preview(cfg, sceneId, fixtureId, blackout, gains, live) {
    const out = { on: false, color: '#ffffff', level: 0 };
    if (blackout || !sceneId) return out;
    const scene = cfg.scenes.find(s => s.id === sceneId);
    const lv = scene && scene.levels.find(l => l.fixture === fixtureId);
    if (!lv || !(lv.level > 0)) return out;
    const g = gains || {};
    const part = (m, id) => (m && Number.isFinite(m[id]) ? m[id] / 100 : 1);
    const level = Math.max(0, Math.min(100, lv.level)) * part(g.lights, fixtureId) * part(g.scenes, sceneId);
    const fx = cfg.fixtures.find(f => f.id === fixtureId);
    return { on: level > 0, color: (fx && takenColor(cfg, fx, live)) || lv.color || '#ffffff', level };
  }
  // The colour a light takes now in place of its look's (the mood's, or the slide's), or null when it keeps its own.
  function takenColor(cfg, fixture, live) {
    const from = colorFrom(cfg, fixture.group), mood = (live && live.moodColors) || [];
    return (from === 'screen' ? live && live.follow : from === 'main' ? mood[0] : from === 'second' ? mood[1] : null) || null;
  }

  // The light groups there are, in the order they first appear; the unnamed one is '' and shows as "Lights".
  function groupsOf(cfg) {
    const seen = [];
    for (const f of cfg.fixtures) { const g = (f.group || '').trim(); if (!seen.includes(g)) seen.push(g); }
    return seen.map(g => ({ id: g, label: g || 'Lights' }));
  }
  // Where a group's colour comes from: '' its look, 'screen' the slide on screen, 'main' or 'second' the mood's colours.
  const COLOR_LISTS = { screen: 'groups', main: 'main', second: 'second' };
  function colorFrom(cfg, group) {
    const f = cfg.follow || {}, g = (group || '').trim();
    return ['second', 'main', 'screen'].find(k => (f[COLOR_LISTS[k]] || []).includes(g)) || '';
  }
  // The `follow` setting with one group's colour taken from somewhere else (the other groups untouched).
  function withColorFrom(follow, group, from) {
    return Object.fromEntries(Object.entries(COLOR_LISTS).map(([k, list]) => {
      const rest = ((follow || {})[list] || []).filter(g => g !== group);
      return [list, k === from ? [...rest, group] : rest];
    }));
  }
  const groupsInColor = (cfg) => groupsOf(cfg).filter(g => colorFrom(cfg, g.id)).length;
  // Whether any light group takes the mood's colours, and the `follow` setting with every group taking its main colour.
  const followsMood = (cfg) => groupsOf(cfg).some(g => ['main', 'second'].includes(colorFrom(cfg, g.id)));
  const allFollowMood = (cfg) => groupsOf(cfg).reduce((f, g) => withColorFrom(f, g.id, 'main'), cfg.follow);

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
  const NUDGE = 0.03;   // one press of an arrow key, as a fraction of the stage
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
    if (!boxes.length) return { tone: 'none', text: 'No lights found on the network. Add your lights by hand below.' };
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

  // ── Sending ──
  // Another linked PC sends the lights (`away`), and a desk or a program in charge has its own switch, so only Kairo's own
  // control is asked about and nudged.
  const sendsItself = (cfg, away) => !away && (cfg.control || 'kairo') === 'kairo';
  // The Add lights panel asks "Start sending to the lights?" while it is the one that began with no lights, there are
  // some now, and sending is off. Later visits don't ask again: the status dot and the bar say it instead.
  const asksToSend = (cfg, startedEmpty, away) => !!startedEmpty && cfg.fixtures.length > 0 && !cfg.enabled && sendsItself(cfg, away);
  // Sending is off while looks exist. `handedBack` is a deliberate Hand back to desk, which is not a problem to flag.
  const notSending = (cfg, away, handedBack) => cfg.scenes.length > 0 && !cfg.enabled && !away && !handedBack;
  // Hand back to desk: only while Kairo is sending, and a desk or console is connected (a MIDI input is found).
  const showHandBack = (cfg, midiInputs, away) => sendsItself(cfg, away) && !!cfg.enabled && (midiInputs || []).length > 0;
  // Lights → Controls links to the MIDI settings only once MIDI is in use: an input chosen, markers or notes on, or faders learned.
  const midiSetUp = (settings, cfg) => !!(settings.midiSource || settings.midiSectionsEnabled || settings.midiMapEnabled || (cfg.faders || []).length);

  const api = { asksToSend, notSending, showHandBack, midiSetUp, groupsOf, takenColor, colorFrom, withColorFrom, groupsInColor, followsMood, allFollowMood, newChase, chaseWords, faderFor, faderLabel, libraryWords, importPlan, batches, modeLabel, MOOD_IDS, placed, unplaced, hasMoods, preview, placeFromPoint, lineUp, VIEWS, VIEW_LABEL, VIEW_EDGES, heightOf, canMoveIn, project, unproject, nudgeIn, placeIn, floorCorners, dropLine, scanWords, boxUniverse, foundName, isAdded };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoLightsSetupLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
