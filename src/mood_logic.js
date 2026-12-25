// KAIRO — the mood window's rules, with no page in them so they can be tested in Node.
//
// A mood is the room's look for a part of the service: the background on the screens, its colours and the room lighting. The
// window lists the parts of the order of service, each with its mood, and the moods no part uses. Moods are named and shared: a
// part "Same as Worship" calls Worship's mood, so a change to it changes both. It never changes how words look (that is a theme), but on its
// background a slide is its words only (screens_logic.js wordsOnly).
(function (root) {
  'use strict';
  const MC = typeof module !== 'undefined' && module.exports ? require('./mood_colors.js') : root.KairoMoodColors;
  const S = typeof module !== 'undefined' && module.exports ? require('./screens_logic.js') : root.KairoScreens;
  const T = typeof module !== 'undefined' && module.exports ? require('./service_table_logic.js') : root.KairoServiceTable;

  // The parts in service order, each with its mood. `sameAs`: the earlier part whose mood it shares, if any.
  // `segments`: the order of service (each with `column`, the id of its mood); `columns`: the moods.
  function partRows(segments, columns) {
    const byId = new Map((columns || []).map(c => [c.id, c]));
    const first = new Map();
    return orderOf(segments).map((seg) => {
      const mood = seg.column && byId.get(seg.column) || null;
      const sameAs = mood && first.has(mood.id) ? first.get(mood.id) : null;
      if (mood && !first.has(mood.id)) first.set(mood.id, seg.name);
      return { id: seg.id, name: seg.name, status: seg.status || null, moodId: mood ? mood.id : null, moodName: mood ? mood.name : null, colors: mood ? mood.colors || null : null, sameAs };
    });
  }
  // The parts that take part in the service, in order (a part switched out of it is not listed).
  const orderOf = (segments) => (segments || []).filter(x => x.included !== false).slice().sort((a, b) => (a.order || 0) - (b.order || 0));

  // Moods no part calls. A macro, a MIDI note or the operator's hand can still start them.
  function notInService(segments, columns) {
    const used = new Set(orderOf(segments).map(x => x.column).filter(Boolean));
    return (columns || []).filter(c => !used.has(c.id));
  }

  // The name a new mood starts with: the first number no mood has.
  function newName(columns) {
    const taken = new Set((columns || []).map(c => c.name));
    let n = 1;
    while (taken.has(`Mood ${n}`)) n++;
    return `Mood ${n}`;
  }

  // The names of the other parts that call the same mood as `seg`.
  function sharedWith(segments, seg) {
    if (!seg || !seg.column) return [];
    return orderOf(segments).filter(x => x.id !== seg.id && x.column === seg.column).map(x => x.name);
  }

  // What a part's mood picker offers: nothing, its own mood, "Same as" each other part's mood (once for each mood), and the moods
  // no part uses. `value` is a mood id, or '' for nothing.
  function moodChoices(segments, columns, seg) {
    const byId = new Map((columns || []).map(c => [c.id, c]));
    const out = [{ value: '', label: 'Nothing set', group: 'none' }];
    const seen = new Set();
    orderOf(segments).forEach((x) => {
      const mood = x.column && byId.get(x.column);
      if (!mood || seen.has(mood.id)) return;
      seen.add(mood.id);
      const others = orderOf(segments).filter(y => y.column === mood.id && (!seg || y.id !== seg.id));
      if (!others.length) out.push({ value: mood.id, label: 'Only this part', group: 'own' });
      else out.push({ value: mood.id, label: `Same as ${others[0].name}`, group: 'same' });
    });
    notInService(segments, columns).forEach(c => { if (!seen.has(c.id)) out.push({ value: c.id, label: c.name, group: 'unused' }); });
    return out;
  }

  // ── What a mood does on each screen ──
  // `room`: the screens a mood can set (not the Monitors); `across`: screens_logic.js acrossMap, the screens that show one picture.
  // What a mood can be built on: each screen, and each canvas whose screens show one picture, as one (named for the canvas, with
  // `one` the canvas and `members` its screens). A canvas goes by its first screen's id.
  function targets(room, across) {
    return (room || []).map((sc) => {
      const a = across[sc.id];
      return !a ? sc : a.lead === sc.id ? Object.assign({}, sc, { name: a.canvas.name, one: a.canvas, members: a.members }) : null;
    }).filter(Boolean);
  }
  // The picture the mood gives a screen or canvas: undefined (kept), 'main', 'none' (canvas only) or a file.
  function pictureOf(c, sc) {
    if (!sc.one) return ((c.screens || {})[sc.id] || {}).media;
    const p = S.canvasPlay(c, sc.one.id, sc.members);
    return !p ? undefined : p.plays === 'media' ? p.media : p.plays;
  }
  // How a screen or canvas takes part in a mood that covers every screen: 'every', its 'own' picture, or 'leave' as it is.
  function partOf(c, sc, across) {
    const said = sc.one ? (c.canvases || {})[sc.one.id] : (c.screens || {})[sc.id];
    const row = S.moodRow(c, sc.id, across);
    if (!row || (said && said.leave)) return 'leave';
    return row.every ? 'every' : 'own';
  }
  // The ids of the screens and canvases a mood includes: all but the ones it leaves as they are.
  const included = (c, list, across) => list.filter(sc => partOf(c, sc, across) !== 'leave').map(sc => sc.id);
  // Whether the ones ticked are just the ones it includes, all alike: a change is then the mood's own, not each screen's.
  const ticksWhole = (c, list, ids, across) => ids.length > 0 && list.every(sc => partOf(c, sc, across) === (ids.includes(sc.id) ? 'every' : 'leave'));
  // The mood with one screen's or canvas's part changed; anything not named is kept, null takes a key out, and a null change
  // takes it out of the mood. A canvas is kept as itself (mood.canvases), so its screens can change without touching the mood.
  function withPart(c, id, change, across) {
    const screens = Object.assign({}, c.screens || {}), canvases = Object.assign({}, c.canvases || {}), a = across[id] || null;
    if (change === null) {
      if (a) { delete canvases[a.canvas.id]; a.members.forEach(x => delete screens[x]); } else delete screens[id];
      return { screens, canvases };
    }
    const row = Object.assign({ layers: {} }, a ? S.moodCanvas(c, a) : screens[id], change, { built: true });
    if (a && 'media' in change) {
      delete row.plays; delete row.media;
      if (change.media) Object.assign(row, typeof change.media === 'string' ? { plays: change.media } : { plays: 'media', media: change.media });
    }
    Object.keys(row).forEach(k => { if (row[k] === null) delete row[k]; });
    if (a) canvases[a.canvas.id] = row; else screens[id] = row;
    return { screens, canvases };
  }
  // The change that puts a screen or canvas in the mood as one of `how`: 'every' takes the mood's one background, 'own' starts
  // from it, 'leave' keeps what the screen has.
  function setPart(c, sc, how, across) {
    const { screens, canvases } = Object.assign({ screens: {}, canvases: {} }, withPart(c, sc.id, null, across));
    const row = how === 'leave' ? { layers: {}, leave: true } : how === 'own' ? { built: true, layers: Object.assign({}, c.every && c.every.layers) } : null;
    if (row) { if (sc.one) canvases[sc.one.id] = row; else screens[sc.id] = row; }
    return { screens, canvases };
  }
  // The same for several screens at once. `withParts` makes each one its own first, starting from what all screens have.
  function forScreens(c, list, change) {
    const { screens, canvases } = list.reduce((m, sc) => Object.assign({}, m, change(m, sc)), Object.assign({ screens: {}, canvases: {} }, c));
    return { screens, canvases };
  }
  const setParts = (c, list, how, across) => forScreens(c, list, (m, sc) => setPart(m, sc, how, across));
  const withParts = (c, list, change, across) => forScreens(c, list, (m, sc) => {
    const own = partOf(m, sc, across) === 'own' ? m : Object.assign({}, m, setPart(m, sc, 'own', across));
    return withPart(own, sc.id, change, across);
  });
  // The mood's one background for every screen (the Show grid's background cell), as the editor reads and writes it.
  const everyMedia = (c) => T.cell(c, T.EVERY).media;
  const setEveryMedia = (c, media) => T.setCell(c, T.EVERY, { media });

  // ── What the screens show while the mood is up ──
  // One choice for every screen, or one screen's own. 'room': what the screen is set to in Room. 'some': picked one by one.
  const SHOW_KEYS = ['bible', 'slide', 'timer', 'media'];
  const SHOWS = [
    { id: 'room', name: 'As set in Room' },
    { id: 'all', name: 'Everything', on: ['bible', 'slide', 'timer', 'media'] },
    { id: 'words', name: 'Words and timer', on: ['bible', 'slide', 'timer'] },
    { id: 'media', name: 'Media only', on: ['media'] },
    { id: 'off', name: 'Background only', on: [] },
    { id: 'some', name: 'Choose…' },
  ];
  const layersOf = (on) => Object.fromEntries(SHOW_KEYS.map(k => [k, on.includes(k)]));
  const saysLayers = (layers) => SHOW_KEYS.some(k => layers && typeof layers[k] === 'boolean');
  // Which choice the switches are.
  function showsOf(layers) {
    if (!saysLayers(layers)) return 'room';
    const hit = SHOWS.find(x => x.on && SHOW_KEYS.every(k => layers[k] === x.on.includes(k)));
    return hit ? hit.id : 'some';
  }
  // The switches for a choice. Anything else the mood switches (overlays, alerts) is kept. `now`: what the screens show today,
  // where choosing one by one starts from.
  function layersFor(id, layers, now) {
    const rest = Object.fromEntries(Object.entries(layers || {}).filter(([k]) => !SHOW_KEYS.includes(k)));
    const pick = SHOWS.find(x => x.id === id) || SHOWS[0];
    if (pick.id === 'room') return rest;
    if (pick.on) return Object.assign(rest, layersOf(pick.on));
    return Object.assign(rest, Object.fromEntries(SHOW_KEYS.map(k => [k, typeof (layers || {})[k] === 'boolean' ? layers[k] : (now || {})[k] !== false])));
  }
  // A mood going up on a screen: `now` is what it shows, `said` what the mood switches, `before` what earlier moods changed
  // ({ key: { was, set } }). Returns the switches to set and what to remember. A switch the mood doesn't name goes back to what it
  // was, unless the operator has changed it since: their change stands.
  function layerSwitches(now, said, before) {
    const was = before || {}, set = {}, keep = {};
    new Set(Object.keys(said || {}).concat(Object.keys(was))).forEach((k) => {
      const base = was[k] && now[k] === was[k].set ? was[k].was : now[k];
      const want = said && typeof said[k] === 'boolean' ? said[k] : base;
      if (want !== now[k]) set[k] = want;
      if (want !== base) keep[k] = { was: base, set: want };
    });
    return { set, before: keep };
  }

  // ── Can the theme's words be read on the background? ──
  const HEX = /^#[0-9a-f]{6}$/i;
  const LOW_CONTRAST = 3;
  const rgb = (hex) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const toHex = (c) => '#' + c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  // WCAG relative luminance, 0 (black) to 1 (white).
  function luminance(hex) {
    const [r, g, b] = rgb(hex).map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function contrast(a, b) {
    if (!HEX.test(a) || !HEX.test(b)) return null;
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  }
  // Hard to read: under 3:1. Unknown colours say nothing (null), never a warning.
  function readability(text, background) {
    const ratio = contrast(text, background);
    return ratio === null ? null : { ratio, hard: ratio < LOW_CONTRAST };
  }
  // The colour a picture in the mood's three colours shows where its own brightness is `lum` (0 to 1), as it is drawn
  // (mood_colors.js inColors).
  function tintedAt(colors, lum) {
    const c = MC.clean(colors);
    return c && Number.isFinite(lum) ? toHex(MC.inColors(Math.max(0, Math.min(1, lum)), MC.KEYS.map(k => rgb(c[k])))) : null;
  }
  // What a screen goes back to when a mood that gives it `said` is turned off: what it shows now (`now`), unless that is the mood's own
  // picture, left behind by an earlier time it was up. `hand`: the picture chosen for the screen by hand, which is always its own.
  function goesBackTo(now, said, hand) {
    const left = now && said && typeof said === 'object' && now.src === said.src && !(hand && hand.src === now.src);
    return left ? null : now || null;
  }
  // Whether a screen shows another picture than the mood gives it ('main': the background shared by every screen, so none of its own).
  const otherPicture = (now, said) => said !== undefined && ((now || {}).src || null) !== ((said || {}).src || null);

  // Which screens don't simply match: said over the room in the mood window, so it is seen without ticking.
  function apartText(c, list, across) {
    const named = (how) => list.filter(sc => partOf(c, sc, across) === how).map(sc => sc.name).join(', ');
    const own = named('own'), left = named('leave');
    return [own && `Set differently: ${own}.`, left && `Left as it is: ${left}.`].filter(Boolean).join(' ');
  }

  // The change that makes a mood switched on go to the screens ticked (`picked`), or null when it already does. The others are left
  // as they are, unless a screen was set apart on purpose: then only a ticked screen that was left out is taken back in.
  function forTicked(c, list, picked, across) {
    if (!picked.length) return null;
    const how = (sc) => partOf(c, sc, across), apart = list.some(sc => how(sc) === 'own');
    const back = picked.filter(sc => how(sc) === 'leave'), out = apart ? [] : list.filter(sc => !picked.includes(sc) && how(sc) !== 'leave');
    if (!back.length && !out.length) return null;
    const next = Object.assign({}, c, setParts(c, back, 'every', across));
    return setParts(next, out, 'leave', across);
  }
  // Whether a mood changes anything seen: a picture, what a screen shows, or the lights. One that doesn't has nothing on the
  // screens to protect, so what is set first goes up at once (show_studio.js edit).
  function putsUp(c) {
    const rows = Object.values(c.screens || {}).concat(Object.values(c.canvases || {})).filter(r => r && !r.leave);
    return everyMedia(c) !== undefined || rows.some(r => r.media !== undefined || r.plays !== undefined)
      || [c.every].concat(rows).some(r => r && saysLayers(r.layers)) || !!(c.light || (c.lightsTake && c.colors));
  }

  // ── The mood switch on the order of service card ──
  // `up`: the name of the mood on the screens, or null; `parts`: whether any part of the service has a mood; `ready`: with none, the
  // mood the switch puts up; `on`: the Moods tab's order of service switch. Null: nothing to show.
  function cardMood({ up, parts, ready, on }) {
    if (up) return { text: `Mood: ${up}`, checked: true, title: 'Turn the mood off: every screen goes back to what it had before' };
    if (parts) return on
      ? { text: 'No mood up yet', checked: true, title: 'Turn moods off: parts start without changing the screens or lights' }
      : { text: 'Moods off', checked: false, title: 'Turn moods on: each part of the service puts its mood up' };
    return ready ? { text: `Mood: ${ready}`, checked: false, title: `Turn ${ready} on: it goes on its screens and lights now` } : null;
  }

  // Screens a saved change to the mood that is up newly leaves alone (`leave`, not yet holding their own clips in `held`), and
  // ones it takes back.
  function heldChange(held, leave) {
    return { left: leave.filter(id => !(id in held)), back: Object.keys(held).filter(id => !leave.includes(id)) };
  }

  const api = { newName, forTicked, included, ticksWhole, putsUp, apartText, cardMood, heldChange, goesBackTo, otherPicture, SHOWS, SHOW_KEYS, saysLayers, showsOf, layersFor, layerSwitches, targets, pictureOf, partOf, withPart, setPart, withParts, setParts, everyMedia, setEveryMedia, partRows, notInService, sharedWith, moodChoices, luminance, contrast, readability, tintedAt, averageOf: MC.averageOf, LOW_CONTRAST };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoMoodLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
