// KAIRO — the clip grid's rules, with no page in them so they can be tested in Node.
//
// A grid is columns (a cue: a moment in the service) by rows (a layer). A cell is a clip. Firing a column puts each
// layer's clip up, calls the column's lights look, sends its MIDI cue and starts or stops its sound; an empty cell leaves that layer as it was.
// The saved Director Looks (settings.directorLooks) convert to columns without losing anything, and a column
// converts back to a Look so the existing Director can still load it while both exist.
// See docs/CLIP_GRID_AND_LED_SCREENS.md.

(function (root) {
  'use strict';

  const ROWS = [
    { id: 'background', name: 'Background' },
    { id: 'motion', name: 'Motion' },
    { id: 'words', name: 'Words' },
    { id: 'overlay', name: 'Overlay' },
  ];
  const ROW_IDS = ROWS.map(r => r.id);
  // Clips the Director can play today. The rest are kept in the grid and shown, and fire nothing until they are built.
  // A file is a video from the Media Bin, a picture a still; both are looked up by their Media Bin address.
  const KINDS = ['off', 'input', 'words', 'overlays', 'file', 'picture'];
  const CLIP_ROWS = ['background', 'motion'];
  const BLENDS = ['normal', 'add', 'multiply', 'screen'];
  const MEDIA_URL = /^\/api\/media\//;
  const WORD_LAYERS = ['bible', 'slide', 'media', 'timer'];
  const MAX_COLUMNS = 64;
  const NAME_MAX = 40;

  const uid = (p) => `${p}-${Math.random().toString(36).slice(2, 8)}`;
  const tidy = (s, fallback) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) || fallback;
  const str = (v) => (typeof v === 'string' && v ? v : null);
  const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

  // A grid always has the one normal screen: the app's own outputs. A wall is added on purpose and is never assumed.
  const MAIN_SCREEN = { id: 'main', name: 'Screens', kind: 'screen' };

  function cleanClip(row, c) {
    if (!c || typeof c !== 'object' || !KINDS.includes(c.kind)) return null;
    if (row === 'words') {
      if (c.kind !== 'words') return null;
      const layers = {};
      WORD_LAYERS.forEach(k => { layers[k] = !(c.layers && c.layers[k] === false); });
      return { kind: 'words', layers };
    }
    if (row === 'overlay') {
      if (c.kind !== 'overlays') return null;
      return { kind: 'overlays', ids: Array.isArray(c.ids) ? c.ids.filter(x => typeof x === 'string') : null };
    }
    // background and motion rows
    if (c.kind === 'off') return { kind: 'off' };
    if (c.kind === 'input' && row === 'background') return { kind: 'input', videoId: c.videoId === undefined ? null : str(c.videoId) };
    if ((c.kind === 'file' || c.kind === 'picture') && typeof c.path === 'string' && MEDIA_URL.test(c.path)) {
      return { kind: c.kind, path: c.path, name: tidy(c.name, ''), loop: c.loop !== false, opacity: num(c.opacity, 0, 100, 100), blend: BLENDS.includes(c.blend) ? c.blend : 'normal', speed: num(c.speed, 0.25, 4, 1) };
    }
    return null;
  }

  // A cue's sound: play a named track from the audio lane, or fade the music out. Nothing = leave the music as it is.
  function cleanSound(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.do === 'stop') return { do: 'stop' };
    if (raw.do === 'play' && typeof raw.track === 'string' && raw.track && raw.track.length <= 200) return { do: 'play', track: raw.track };
    return null;
  }

  // The MIDI note that starts a cue: channel 0 hears any channel, 1 to 16 one channel; note 0 to 127.
  function cleanTrigger(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const note = raw.note, channel = raw.channel === undefined ? 0 : raw.channel;
    if (!Number.isInteger(note) || note < 0 || note > 127 || !Number.isInteger(channel) || channel < 0 || channel > 16) return null;
    return { channel, note };
  }
  const triggerText = (t) => (t ? `Note ${t.note}, ${t.channel ? 'channel ' + t.channel : 'any channel'}` : '');
  // Another cue that listens for the same note on an overlapping channel (the first in the list answers).
  // A cue's note is heard before Settings → MIDI (midi.rs), so it silently takes over a section marker or a
  // note-map action on the same note and channel. `midi` = { map: [[id, label, def]], sections: [names] }.
  const sameChannel = (a, b) => !a || !b || a === b;
  const triggerSettingsClash = (t, s, midi) => {
    if (!t || !s || !midi) return null;
    if (s.midiMapEnabled && sameChannel(t.channel, s.midiMapChannel ?? 2)) {
      const notes = s.midiMapNotes || {};
      const hit = (midi.map || []).find(([id, , def]) => (Object.prototype.hasOwnProperty.call(notes, id) ? notes[id] : def) === t.note);
      if (hit) return hit[1];
    }
    if (s.midiSectionsEnabled && sameChannel(t.channel, s.midiSectionChannel ?? 16)) {
      const names = Array.isArray(s.midiSectionNames) ? s.midiSectionNames : midi.sections || [];
      const name = String(names[t.note] || '').trim();
      if (name) return `the “${name}” section marker`;
    }
    return null;
  };
  const triggerClash = (grid, c) => (c.midiTrigger ? grid.columns.find(x => x.id !== c.id && x.midiTrigger && x.midiTrigger.note === c.midiTrigger.note && (!x.midiTrigger.channel || !c.midiTrigger.channel || x.midiTrigger.channel === c.midiTrigger.channel)) || null : null);

  // What a cue says about single screens: for each screen id, the layers it switches on or off when the cue fires.
  // A screen that is not named, or a layer that is not set, is left as it is (the same rule an empty cell follows).
  const SCREEN_LAYERS = ['bible', 'slide', 'timer', 'media', 'overlay', 'message', 'video'];
  function cleanScreens(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    Object.keys(raw).slice(0, 40).forEach((id) => {
      const l = raw[id] && raw[id].layers;
      if (!id || id.length > 80 || !l || typeof l !== 'object') return;
      const layers = {};
      SCREEN_LAYERS.forEach(k => { if (typeof l[k] === 'boolean') layers[k] = l[k]; });
      if (Object.keys(layers).length) out[id] = { layers };
    });
    return out;
  }

  // What a cue says about canvases (the reference's canvasMedia step): for each canvas id, what it plays from then on —
  // its own video or picture from the Media Bin, the cue's background ("main"), or nothing ("none").
  function cleanCanvasCues(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    Object.keys(raw).slice(0, 40).forEach((id) => {
      const v = raw[id];
      if (!id || id.length > 80 || !v || typeof v !== 'object') return;
      if (v.plays === 'main' || v.plays === 'none') { out[id] = { plays: v.plays }; return; }
      const m = v.media && typeof v.media === 'object' ? v.media : null;
      if (m && (m.kind === 'file' || m.kind === 'picture') && typeof m.src === 'string' && /^\/api\/media\//.test(m.src)) out[id] = { plays: 'media', media: { kind: m.kind, src: m.src, name: tidy(m.name, 'Media') } };
    });
    return out;
  }

  // Anything stored (or nothing) → a grid that is safe to draw and fire.
  function normalize(raw) {
    const g = raw && typeof raw === 'object' ? raw : {};
    const seen = new Set();
    const columns = [];
    (Array.isArray(g.columns) ? g.columns : []).slice(0, MAX_COLUMNS).forEach((c) => {
      if (!c || typeof c !== 'object') return;
      const id = str(c.id) && !seen.has(c.id) ? c.id : uid('col');
      seen.add(id);
      const cells = {};
      ROW_IDS.forEach(r => { const clip = cleanClip(r, c.cells && c.cells[r]); if (clip) cells[r] = clip; });
      columns.push({ id, name: tidy(c.name, 'Cue'), themeId: str(c.themeId), light: str(c.light), midiCue: str(c.midiCue), sound: cleanSound(c.sound), screens: cleanScreens(c.screens), canvases: cleanCanvasCues(c.canvases), midiTrigger: cleanTrigger(c.midiTrigger), cells });
    });
    const screens = [MAIN_SCREEN];
    (Array.isArray(g.screens) ? g.screens : []).forEach(s => {
      if (s && s.kind === 'wall' && str(s.id) && s.id !== MAIN_SCREEN.id && !screens.some(x => x.id === s.id)) screens.push({ id: s.id, name: tidy(s.name, 'LED wall'), kind: 'wall' });
    });
    return { version: 1, rows: ROWS.map(r => Object.assign({}, r)), screens, columns };
  }

  // A saved Look (id, name, videoId, layers {bible slide media timer video}, overlays, themeId) → a column.
  // Everything the Look set is kept: video on or off, each words layer, the overlays and the theme.
  function columnFromLayout(l) {
    const cells = {};
    cells.background = l.layers && l.layers.video === false ? { kind: 'off' } : { kind: 'input', videoId: l.videoId === undefined ? null : str(l.videoId) };
    const layers = {};
    WORD_LAYERS.forEach(k => { layers[k] = !(l.layers && l.layers[k] === false); });
    cells.words = { kind: 'words', layers };
    if (Array.isArray(l.overlays)) cells.overlay = { kind: 'overlays', ids: l.overlays.filter(x => typeof x === 'string') };
    return { id: l.id, name: l.name, themeId: str(l.themeId), light: null, midiCue: null, sound: null, screens: {}, canvases: {}, midiTrigger: null, cells };
  }
  const fromLayouts = (layouts) => normalize({ columns: (Array.isArray(layouts) ? layouts : []).filter(l => l && typeof l === 'object').map(columnFromLayout) });

  // Looks saved after the grid was made show up as new columns at the end; existing columns are left as they are.
  function addNewLayouts(grid, layouts) {
    const have = new Set(grid.columns.map(c => c.id));
    const fresh = (Array.isArray(layouts) ? layouts : []).filter(l => l && typeof l.id === 'string' && !have.has(l.id));
    return fresh.length ? normalize(Object.assign({}, grid, { columns: grid.columns.concat(fresh.map(columnFromLayout)) })) : grid;
  }

  // What one clip does to the screen, as a change to a Look: null when the Director cannot play it yet.
  function clipPatch(row, clip) {
    if (!clip) return {};
    if (row === 'background' && clip.kind === 'off') return { layers: { video: false } };
    if (row === 'background' && clip.kind === 'input') return { videoId: clip.videoId, layers: { video: true } };
    if (row === 'words' && clip.kind === 'words') return { layers: Object.assign({}, clip.layers) };
    if (row === 'overlay' && clip.kind === 'overlays') return { overlays: clip.ids };
    if (CLIP_ROWS.includes(row) && (clip.kind === 'off' || clip.kind === 'file' || clip.kind === 'picture')) return {};   // clips go to the output page, not through a Look
    return null;
  }

  // Firing a whole column: the Look-shaped change, the lights look and MIDI to send, and the clips that cannot play yet.
  function columnPlan(column) {
    const plan = { patch: { layers: {} }, clips: {}, themeId: column.themeId || null, light: column.light || null, midiCue: column.midiCue || null, sound: column.sound || null, screens: cleanScreens(column.screens), canvases: cleanCanvasCues(column.canvases), skipped: [] };
    ROW_IDS.forEach(row => {
      const clip = column.cells[row];
      if (!clip) return;
      const p = clipPatch(row, clip);
      if (!p) { plan.skipped.push(row); return; }
      if (p.videoId !== undefined) plan.patch.videoId = p.videoId;
      if (p.overlays !== undefined) plan.patch.overlays = p.overlays;
      Object.assign(plan.patch.layers, p.layers || {});
      // What the output page should show on this clip row: the clip, or null to clear the row. A row with no clip is not named.
      if (CLIP_ROWS.includes(row)) plan.clips[row] = clip.kind === 'off' ? null : { kind: clip.kind, src: clip.path, name: clip.name, loop: clip.loop, opacity: clip.opacity, blend: clip.blend, speed: clip.speed };
    });
    return plan;
  }

  // A column back to a full Look, as the Director's loader wants it.
  function toLayout(column) {
    const { patch, themeId } = columnPlan(column);
    const layers = {};
    ['video', ...WORD_LAYERS].forEach(k => { layers[k] = patch.layers[k] !== false; });
    return { id: column.id, name: column.name, videoId: patch.videoId === undefined ? null : patch.videoId, layers, overlays: patch.overlays === undefined ? null : patch.overlays, themeId };
  }

  // While the grid is the master, the Director's Looks are these, in column order (so Alt+1 to 9, OSC and macros that
  // load "Look N" load column N).
  const mirrorLayouts = (grid) => grid.columns.map(toLayout);

  // A cue called by name: "Sunday Worship!" answers to cue-sunday-worship (OSC /kairo/cue/sunday-worship, a macro step).
  // Letters and digits only, one hyphen between words. Two cues with one slug: the first in the list answers.
  function cueSlug(name) {
    return String(name == null ? '' : name).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  }
  const cueBySlug = (grid, slug) => (slug ? grid.columns.find(c => cueSlug(c.name) === slug) || null : null);
  // Every cue that can be called by name, for the macro step list: the id the step stores and the words shown.
  function cueActions(grid) {
    const seen = new Set();
    return grid.columns.map(c => ({ id: 'cue-' + cueSlug(c.name), label: 'Cue: ' + c.name })).filter(a => a.id !== 'cue-' && !seen.has(a.id) && seen.add(a.id));
  }

  // The nth column (1 to 9) for Alt+number and OSC /kairo/column-N.
  const columnAt = (grid, n) => (Number.isInteger(n) && n >= 1 ? grid.columns[n - 1] || null : null);

  // The grid the app shows: the saved one, or empty the first time. The Looks have their own row in the Screens tab, so they
  // become columns only while the cues are the Looks (clipGridOn): then a new Look is added as a column.
  function gridFor(settings) {
    const layouts = settings && settings.clipGridOn === true ? settings.directorLooks : null;
    if (settings && settings.clipGrid && typeof settings.clipGrid === 'object') return addNewLayouts(normalize(settings.clipGrid), layouts);
    return fromLayouts(layouts);
  }

  // Adding things by hand.
  function newColumn(grid, name) {
    if (grid.columns.length >= MAX_COLUMNS) return grid;
    return normalize(Object.assign({}, grid, { columns: grid.columns.concat([{ id: uid('col'), name: tidy(name, 'Cue ' + (grid.columns.length + 1)), cells: {} }]) }));
  }
  function setClip(grid, columnId, row, clip) {
    if (!ROW_IDS.includes(row)) return grid;
    return normalize(Object.assign({}, grid, { columns: grid.columns.map(c => {
      if (c.id !== columnId) return c;
      const cells = Object.assign({}, c.cells);
      if (clip) cells[row] = clip; else delete cells[row];
      return Object.assign({}, c, { cells });
    }) }));
  }

  const api = { cleanTrigger, triggerText, triggerClash, triggerSettingsClash, cueSlug, cueBySlug, cueActions, cleanSound, cleanScreens, cleanCanvasCues, SCREEN_LAYERS, ROWS, ROW_IDS, KINDS, CLIP_ROWS, BLENDS, WORD_LAYERS, MAX_COLUMNS, normalize, columnFromLayout, fromLayouts, addNewLayouts, clipPatch, columnPlan, toLayout, mirrorLayouts, columnAt, gridFor, newColumn, setClip };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoClipGridLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
