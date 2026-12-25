// KAIRO — the mood window (Screens → Moods, or a part's Mood in the order of service editor): one window to set the room for each part of the
// service, laid out like Theme Studio.
//
// Left: the moods that stand on their own, then the order of service with its times, as it is now (this PC's, or what a linked PC sends). Middle:
// the room, each screen as it will look in the part picked. Right: that part's controls: what the screens show, the background, the
// colours, whether the lights follow, the sound. They are for every screen until some are picked in the middle: one, or several set together. A part with nothing set shows the same controls: the first thing set makes its mood.
// A mood never changes how words look: that is the theme (a screen's own style stays with the screen, Style this screen). The
// pure rules are in mood_logic.js. A mood is kept as a cue (clip_grid_logic.js) and every edit is saved as it is made.
(function () {
  'use strict';
  const S = () => window.KairoScreens;
  const ML = () => window.KairoMoodLogic;
  const MC = () => window.KairoMoodColors;
  const SAMPLE = { verseText: 'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.', referenceText: 'John 3:16', translatedText: '' };

  let w = null;   // the window that is open: { ctx, pick: { part } or { mood }, scope: null or the ids of the screens picked, root, blends, making }

  function open(ctx, want) {
    if (w) close();
    w = { ctx, pick: null, scope: null, root: null, blends: null, onKey: null };
    const root = ctx.el('div', 'mw');
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Moods');
    // A click on the shade doesn't close it; × and Escape do. Work in it is saved as it goes.
    root.append(ctx.el('div', 'mw-shade'), ctx.el('div', 'mw-box'));
    w.root = root;
    w.onKey = (e) => { if (e.key === 'Escape' && !e.target.closest('input, select, textarea') && !document.querySelector('.modal:not(.hidden)')) { e.stopPropagation(); leave(); } };
    document.addEventListener('keydown', w.onKey, true);
    document.body.appendChild(root);
    select(want || {});
    if (want && want.make) makeMood();
  }
  // New mood: its own small window first (mood_new.js), then this one on what was made.
  function makeMood() {
    window.KairoMoodNew.open({
      ctx: w.ctx, name: ML().newName(w.ctx.columns()), targets: targets(), screenBox,
      save: (made, on) => {
        const id = w && w.ctx.newMood();
        if (!id) return;
        const { id: _id, ...set } = made;
        w.ctx.edit(id, set);
        pickRow({ mood: id });
        if (on) turn(id, true);
      },
    });
  }
  function close() {
    if (!w) return;
    const { ctx, root, onKey } = w;
    root.querySelectorAll('video').forEach(v => { v.pause(); v.removeAttribute('src'); v.load(); });
    root.remove();
    document.removeEventListener('keydown', onKey, true);
    w = null;
    ctx.closed();
  }

  // × and Escape, and any other way out (a tab, Lights): with changes the screens and lights have not got, ask once first (the
  // window stays until answered). `then` runs once the window is gone, and not if the question was dismissed.
  function leave(then) {
    if (!w) { if (then) then(); return; }
    const done = () => { close(); if (then) then(); };
    if (!window.KairoLiveEdit.askToSave(w.root.querySelector('.modal-close-btn'), 'mood', { dismiss: 'stay', onDone: done })) done();
  }

  // ── What is picked ──
  const parts = () => ML().partRows(w.ctx.segments(), w.ctx.columns());
  const spare = () => ML().notInService(w.ctx.segments(), w.ctx.columns());
  const segOf = (id) => w.ctx.segments().find(x => x.id === id) || null;
  // `want`: { part }, { mood }, or { make: true } for a new one (open). A mood a part uses opens at that part.
  function select(want) {
    const list = parts();
    let pick = null;
    if (want.part && list.some(r => r.id === want.part)) pick = { part: want.part };
    else if (want.mood) { const r = list.find(x => x.moodId === want.mood); pick = r ? { part: r.id } : spare().some(c => c.id === want.mood) ? { mood: want.mood } : null; }
    // Nothing asked for: the mood that is up, then a mood on its own while no part has one, then the first part.
    if (!pick) {
      const own = spare(), up = own.find(c => w.ctx.running(c.id)) || (list.some(r => r.moodId) ? null : own.find(c => c.id === w.ctx.ready()) || own[0]);
      pick = up ? { mood: up.id } : list[0] ? { part: list[0].id } : own[0] ? { mood: own[0].id } : {};
    }
    pickRow(pick);
  }
  // The mood picked, and the part it is picked through.
  function current() {
    const seg = w.pick.part ? segOf(w.pick.part) : null;
    const id = seg ? seg.column : w.pick.mood;
    return { seg, mood: id ? w.ctx.mood(id) : null };
  }
  // A mood made before the window covers the screens it names; now it covers every screen, which is what the window sets.
  function prepare() {
    const { mood } = current();
    if (mood && !mood.every) w.ctx.edit(mood.id, { every: { layers: {} } });
  }
  // What the controls show: the mood picked, or for a part with nothing set an empty one that isn't saved.
  const shown = () => { const { seg, mood } = current(); return mood || (seg ? w.ctx.blankMood(seg.name) : null); };
  // A change to the mood picked. A part with nothing set gets a mood of its own first, named after it.
  async function edit(change) {
    const { seg, mood } = current();
    if (mood) { w.ctx.edit(mood.id, change); draw(); return; }
    if (!seg || w.making) return;
    w.making = true;
    const made = await w.ctx.moodForPart(seg);
    if (!w) return;
    w.making = false;
    if (made) w.ctx.edit(made.id, Object.assign({ every: { layers: {} } }, change));
    draw();
  }
  const across = () => w.ctx.across();
  const targets = () => ML().targets(w.ctx.room(), across());

  // ── Drawing ──
  function draw() {
    if (!w) return;
    const { el, button } = w.ctx;
    const panel = w.root.lastElementChild;
    const scrolls = [...panel.querySelectorAll('[data-scroll]')].map(n => [n.dataset.scroll, n.scrollTop]);
    const focus = document.activeElement && w.root.contains(document.activeElement) && document.activeElement.dataset.keep;
    const top = el('div', 'mw-top');
    top.append(el('h2', 'mw-title', 'Moods'));
    // The mood that is up now (a part running) waits for Save before the screens and lights change.
    if (current().mood && w.ctx.running(current().mood.id)) top.appendChild(window.KairoLiveEdit.saveButton('mood'));
    top.appendChild(w.ctx.closeButton(leave));
    const body = el('div', 'mw-body');
    body.append(listColumn(), preview(), controls());
    panel.replaceChildren(top, body);
    const { seg, mood } = current();
    w.seen = JSON.stringify([seg && seg.name, mood && mood.id]);
    scrolls.forEach(([k, t]) => { const n = panel.querySelector(`[data-scroll="${k}"]`); if (n) n.scrollTop = t; });
    if (focus) panel.querySelector(`[data-keep="${focus}"]`)?.focus({ preventScroll: true });
  }

  // ── Left: the order of service, and the moods no part uses ──
  const bar = (colors) => {
    const b = w.ctx.el('span', 'me-blend-bar mw-swatch' + (colors ? '' : ' me-none'));
    if (colors) MC().KEYS.forEach(k => { const x = w.ctx.el('span'); x.style.background = colors[k]; b.appendChild(x); });
    return b;
  };
  // Picking a mood ticks the screens it includes, so it is plain where it goes (church, 25 Dec 2026).
  const pickRow = (pick) => {
    w.pick = pick; w.picking = null;
    prepare();
    const { mood } = current(), ids = mood ? ML().included(mood, targets(), across()) : [];
    w.scope = ids.length ? ids : null;
    draw();
  };
  // What a mood does, in a few words: "Background, lights".
  function whatIsSet(c) {
    const own = Object.values(c.screens || {}).concat(Object.values(c.canvases || {})).some(x => x && x.media);
    const shows = [c.every].concat(Object.values(c.screens || {}), Object.values(c.canvases || {})).some(x => x && ML().saysLayers(x.layers));
    const on = [shows && 'screens', (ML().everyMedia(c) || own) && 'background', c.colors && 'colours', (c.light || window.KairoClipGridLogic.lightColors(c)) && 'lights', c.sound && 'sound'].filter(Boolean).join(', ');
    return on ? on[0].toUpperCase() + on.slice(1) : 'Nothing set';
  }
  // A mood's switch: it opens the mood, so the room and the controls are of what was just turned on. On, it goes to the screens
  // ticked for it, or to all of them.
  function turn(id, on) {
    if (w.pick.mood !== id) pickRow({ mood: id });
    if (on) {
      const list = targets(), change = ML().forTicked(w.ctx.mood(id), list, pickedOf(list), across());
      if (change) w.ctx.edit(id, change);
      w.ctx.fire(w.ctx.mood(id));
    } else w.ctx.takeDown();
    draw();
  }
  function listColumn() {
    const { el, button } = w.ctx;
    const col = el('div', 'mw-list');
    col.dataset.scroll = 'list';
    const head = el('div', 'ls-head');
    head.append(el('div', 'ls-title', 'Moods'), button('New mood', 'modal-btn secondary set-btn', makeMood, 'A mood to put up whenever you like, or to give to a part'));
    const rows = el('div', 'ls-looks');
    const list = parts();
    const times = w.ctx.partTimes();
    list.forEach((r) => {
      const b = button('', 'ls-look mw-row' + (w.pick.part === r.id ? ' active' : ''), () => pickRow({ part: r.id }), `Set up ${r.name}`);
      const text = el('span', 'mw-row-text');
      const time = times[r.id] || {};
      const about = [time.length, !r.moodId ? 'Nothing set' : r.sameAs ? `Same as ${r.sameAs}` : whatIsSet(w.ctx.mood(r.moodId))].filter(Boolean).join(' · ');
      text.append(el('span', 'ls-look-name', r.name), el('span', 'ss-dim', about));
      b.append(bar(r.colors), text);
      if (r.status === 'live') b.appendChild(el('span', 'mw-now', 'On now'));
      else if (time.start) b.appendChild(el('span', 'ss-dim mw-time', time.start));
      rows.appendChild(b);
    });
    if (!list.length) rows.appendChild(el('p', 'setting-hint', 'No parts yet. Add them in the Order of service card and they show here.'));
    const rest = el('div', 'ls-looks');
    spare().forEach((c) => {
      const b = button('', 'ls-look mw-row' + (w.pick.mood === c.id ? ' active' : ''), () => pickRow({ mood: c.id }), `Set up ${c.name}`);
      const text = el('span', 'mw-row-text');
      text.append(el('span', 'ls-look-name', c.name), el('span', 'ss-dim', whatIsSet(c)));
      b.append(bar(c.colors), text);
      // Right-click: the same three actions as the mood's own panel on the right.
      b.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        window.KairoService.openContextMenu(e.clientX, e.clientY, [[
          { label: 'Rename', onClick: () => { select({ mood: c.id }); const n = w.root.querySelector('[data-keep="name"]'); n?.focus(); n?.select(); } },
          { label: 'Duplicate', onClick: () => { const id = w.ctx.duplicateMood(c.id); if (id) select({ mood: id }); } },
          { label: 'Delete', danger: true, onClick: () => w.ctx.confirmDelete(b, c, () => { w.ctx.deleteMood(c.id); select({}); }) },
        ]]);
      });
      const on = w.ctx.running(c.id), line = el('div', 'mw-line');
      line.append(b, window.KairoUI.toggle(on, on ? `Turn ${c.name} off: the screens go back to what they had before` : `Turn ${c.name} on: it goes on the screens and lights now, and any other mood goes off`, (v) => turn(c.id, v)));
      rest.appendChild(line);
    });
    if (!rest.children.length) rest.appendChild(el('p', 'setting-hint', 'Moods you make here can go up at any time, with or without an order of service.'));
    const service = el('div', 'mw-line mw-sub');
    service.appendChild(el('div', 'ls-title', 'Order of service'));
    col.append(head, rest, service);
    if (list.length) {
      const on = w.ctx.serviceMoods();
      service.appendChild(window.KairoUI.toggle(on, on ? 'Turn the order of service moods off' : 'Turn the order of service moods on. Any other mood goes off', (v) => { w.ctx.setServiceMoods(v); draw(); }));
      col.appendChild(el('p', 'mw-note mw-service-note', on ? 'Each part puts its mood up as it starts.' : 'Off: parts start without changing the screens or lights.'));
    }
    col.appendChild(rows);
    return col;
  }
  // The order of service changed, here or on a linked PC: the list follows at once. The controls are drawn again only when the part
  // picked is gone, renamed or calls another mood, so an open list or field is left alone.
  function followService() {
    if (!w || w.making) return;
    const { seg, mood } = current();
    const now = JSON.stringify([seg && seg.name, mood && mood.id]);
    if (w.pick.part ? !seg : !w.pick.mood) { select({}); return; }
    if (now !== w.seen) { prepare(); draw(); return; }
    const old = w.root.querySelector('.mw-list'), top = old.scrollTop;
    const col = listColumn();
    old.replaceWith(col);
    col.scrollTop = top;
  }

  // ── Right: the controls of the part picked ──
  function controls() {
    const { el, section, button } = w.ctx;
    const box = el('div', 'ss-props mw-controls');
    box.dataset.scroll = 'controls';
    const { seg, mood } = current();
    const c = shown();
    if (!c) return box;
    const uses = seg ? usesRows(seg, mood) : [nameRow(mood)];
    if (uses.length) box.appendChild(section(seg ? 'Mood' : 'Name', ...uses));
    box.append(screensSection(c), coloursSection(c), lightsSection(c), ...w.ctx.soundSections(c, edit).slice(0, mood ? undefined : 1));   // a MIDI note is learned for a mood that exists
    if (!mood) return box;
    const actions = el('div', 'mw-actions');
    actions.append(
      button('Duplicate', 'modal-btn secondary', () => { const id = w.ctx.duplicateMood(mood.id); if (id) select({ mood: id }); }, 'A copy of this mood, under Moods'),
      button('Delete', 'modal-btn secondary', (e) => w.ctx.confirmDelete(e.currentTarget, mood, () => { w.ctx.deleteMood(mood.id); select(seg ? { part: seg.id } : {}); }), 'Parts that use it go back to nothing set'));
    box.appendChild(section('This mood', ...(seg ? [nameRow(mood)] : []), actions));
    return box;
  }
  // Sharing: a part can use another part's mood. Shown only when there is another to share, or one to let go of.
  function usesRows(seg, mood) {
    const { el, prop, button } = w.ctx;
    const choices = ML().moodChoices(w.ctx.segments(), w.ctx.columns(), seg);
    if (choices.length < 2) return [];
    const sel = el('select', 'ts-select');
    sel.setAttribute('aria-label', `Mood for ${seg.name}`);
    choices.forEach(c => sel.appendChild(new Option(c.label, c.value)));
    sel.value = mood ? mood.id : '';
    sel.addEventListener('change', async () => { await w.ctx.setPartMood(seg, sel.value || null); if (!w) return; prepare(); draw(); });
    const rows = [prop('Uses', sel)];
    const others = mood ? ML().sharedWith(w.ctx.segments(), seg) : [];
    if (others.length) rows.push(el('p', 'ts-props-hint ss-hint', `Changes here change ${others.join(', ')} too.`),
      button(`Give ${seg.name} its own copy`, 'ts-field-btn', async () => { await w.ctx.moodForPart(seg, mood); if (!w) return; prepare(); draw(); }, 'A separate copy, so the others keep theirs'));
    return rows;
  }
  function nameRow(mood) {
    const { el, prop } = w.ctx;
    const name = el('input', 'ts-select'); name.type = 'text'; name.value = mood.name; name.maxLength = 40; name.dataset.keep = 'name';
    name.setAttribute('aria-label', 'Mood name');
    name.addEventListener('change', () => { const n = name.value.trim(); if (n && n !== mood.name) edit({ name: n }); else name.value = mood.name; });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
    return prop('Name', name);
  }

  // What the screens show and the background behind it: for every screen, or for the one picked in the room.
  function screensSection(c) {
    const { el, section, prop } = w.ctx;
    const list = targets(), hint = (t) => el('p', 'ts-props-hint ss-hint', t);
    if (!list.length) return section('Screens', hint('No screens yet. Add them under Room.'));
    const ticked = pickedOf(list), picked = ML().ticksWhole(c, list, ticked.map(x => x.id), across()) ? [] : ticked, names = ticked.map(x => x.name).join(', ');
    const choose = (label, options, value, change) => {
      const sel = el('select', 'ts-select');
      sel.setAttribute('aria-label', label);
      options.forEach(([v, l]) => sel.appendChild(new Option(l, v)));
      sel.value = value;
      sel.addEventListener('change', () => change(sel.value));
      return sel;
    };
    const rows = [], several = picked.length > 1;
    if (list.length > 1) rows.push(prop('Applies to', el('span', 'mw-who', !ticked.length || ticked.length === list.length ? 'All screens' : ticked.length > 2 ? `${ticked.length} screens` : names)));   // the screens ticked in the room
    // What is shown, as one choice, or one by one.
    const key = picked.length ? picked.map(x => x.id).join() : 'every';
    const shows = (layers, now, save, mixed) => {
      const is = mixed ? '' : ML().showsOf(layers), one = w.picking === key || is === 'some';
      rows.push(prop('Shows', choose('What the screens show', (mixed && !one ? [['', 'Different on each']] : []).concat(ML().SHOWS.map(x => [x.id, x.name])), one ? 'some' : is, (v) => { if (!v) return; w.picking = v === 'some' ? key : null; save(ML().layersFor(v, layers, now)); })));
      if (one) ML().SHOW_KEYS.forEach(k => { const name = S().LAYERS.find(x => x.id === k).name; rows.push(prop(name, window.KairoUI.toggle(layers[k] !== false, name, (on) => save(Object.assign({}, layers, { [k]: on }))))); });
    };
    if (!picked.length) {
      shows((c.every || {}).layers || {}, (list[0].shows || {}).layers, (layers) => edit({ every: { layers } }));
      rows.push(pickerRow(c, 'Background', ML().everyMedia(c), 'every', (v) => { const n = ML().setEveryMedia(c, v); return { every: n.every, cells: n.cells }; }));
      return section('Screens', ...rows);
    }
    // The screens picked, set together: a change makes each its own.
    const same = (of) => picked.every(x => JSON.stringify(of(x)) === JSON.stringify(of(picked[0])));
    const how = (x) => ML().partOf(c, x, across()), is = same(how) ? how(picked[0]) : '';
    const layersOf = (x) => (S().moodRow(c, x.id, across()) || {}).layers || {};
    rows.push(prop('In this mood', choose(`What ${names} ${several ? 'do' : 'does'} in this mood`, (is ? [] : [['', 'Different on each']]).concat([['every', 'Match all the other screens'], ['own', several ? 'Set these screens differently' : 'Set this screen differently'], ['leave', several ? 'Leave these screens as they are' : 'Leave this screen as it is']]), is, (v) => { if (v) edit(ML().setParts(c, picked, v, across())); })));
    if (is !== 'leave') {
      shows(layersOf(picked[0]), (picked[0].shows || {}).layers, (layers) => edit(ML().withParts(c, picked, { layers }, across())), !same(layersOf));
      const pic = (x) => { const m = ML().pictureOf(c, x); return m === undefined && how(x) !== 'own' ? ML().everyMedia(c) : m; };
      rows.push(pickerRow(c, 'Background', same(pic) ? pic(picked[0]) : undefined, picked.some(x => x.one) ? 'canvas' : 'screen', (v) => ML().withParts(c, picked, { media: v === undefined ? null : v }, across())));
      if (!same(pic)) rows.push(hint('They have different backgrounds now. Choose one for them all.'));
    } else rows.push(hint(`When this mood starts, ${several ? 'these screens keep' : 'this screen keeps'} showing what ${several ? 'they' : 'it'} had before.`));
    return section('Screens', ...rows);
  }
  const pickedOf = (list) => list.filter(x => (w.scope || []).includes(x.id));
  // A click on a screen ticks it beside the others ticked, or unticks it. None ticked: the controls set the mood for all screens at once.
  function togglePick(id) {
    const list = targets(), has = (w.scope || []).includes(id);
    const ids = list.map(x => x.id).filter(x => (x === id ? !has : (w.scope || []).includes(x)));
    w.scope = ids.length ? ids : null;
    w.picking = null;
    draw();
  }
  // A picture (or the picks beside the files): what it is, and Choose. `change(v)` is the mood's change for a new one.
  function pickerRow(c, label, media, type, change) {
    const { el, mediaRow, openMediaPicker, backgroundChoices, emptyText } = w.ctx;
    const put = (v) => edit(change(MC().carry(v, media)));
    const take = (v) => {
      const m = MC().forMood(v, c.colors);
      if (m.media === v) put(v); else edit(Object.assign({ colors: m.colors }, change(m.media)));
    };
    const row = mediaRow(MC().dressed(media, c.colors), () => openMediaPicker(backgroundChoices(type, true), take), emptyText(type, true));
    const wrap = el('div', 'mw-pick');
    wrap.append(el('div', 'ss-dim mw-pick-label', label), row);
    return wrap;
  }

  // The backgrounds the mood gives: the one for every screen, and each screen's own.
  function backgrounds(c) {
    const out = [];
    const all = ML().everyMedia(c);
    if (all && typeof all === 'object') out.push(all);
    targets().forEach((sc) => { const m = ML().pictureOf(c, sc); if (m && typeof m === 'object') out.push(m); });
    return out;
  }
  // The mood with every background of its own drawn in the colours, or not. Kairo's own backgrounds always are.
  function tinted(c, on) {
    let next = c;
    const all = ML().everyMedia(c);
    if (all && typeof all === 'object' && !MC().ownColors(all.src)) { const n = ML().setEveryMedia(next, Object.assign({}, all, { tint: on })); next = Object.assign({}, next, { every: n.every, cells: n.cells }); }
    targets().forEach((sc) => {
      const m = ML().pictureOf(next, sc);
      if (m && typeof m === 'object' && !MC().ownColors(m.src)) next = Object.assign({}, next, ML().withPart(next, sc.id, { media: Object.assign({}, m, { tint: on }) }, across()));
    });
    return { every: next.every, cells: next.cells, screens: next.screens, canvases: next.canvases };
  }
  // The mood's colours as one field (mood_colors_field.js), and whether its backgrounds wear them.
  function coloursSection(c) {
    const { el, section, prop } = w.ctx;
    const F = window.KairoMoodColorsField;
    const files = backgrounds(c).filter(m => m.kind === 'file' || m.kind === 'picture');
    const file = files[0] || null;
    const set = (colors, tint) => edit(Object.assign({ colors }, tint !== undefined && files.length ? tinted(Object.assign({}, c, { colors }), tint) : {}));
    F.prepare(w, file);
    const field = F.field(w.ctx, { state: w, colors: () => (shown() || {}).colors || null, file, set, quiet: quietColors, tintOn: files.length ? tinted(c, true) : null });
    const rows = [field];
    const wearing = files.filter(m => !MC().ownColors(m.src));
    if (c.colors && wearing.length) rows.push(prop('Backgrounds', window.KairoUI.toggle(wearing.every(m => m.tint === true), 'Draw the backgrounds in these colours', (on) => edit(tinted(c, on)))));
    if (c.colors && !backgrounds(c).length && !window.KairoClipGridLogic.lightColors(c)) rows.push(el('p', 'ts-props-hint ss-hint', 'These show once a background is chosen or the lights follow.'));
    return section('Colours', ...rows);
  }
  // A colour being dragged: saved as it settles, without redrawing the panel under the pointer. The first colours (or a pick that
  // turns the backgrounds' colouring on) redraw it too, as it gains rows.
  let colorTimer = null;
  function quietColors(colors, extra) {
    if (!colors) return;
    clearTimeout(colorTimer);
    colorTimer = setTimeout(() => {
      if (!w) return;
      const { mood } = current();
      if (!mood) { edit(Object.assign({ colors }, extra || {})); return; }
      const grows = !mood.colors || !!extra;
      w.ctx.edit(mood.id, Object.assign({ colors }, extra || {}));
      if (grows) { draw(); return; }
      w.root.querySelector('.mw-prev')?.replaceWith(preview());
    }, 120);
  }

  // The lights: one switch. On, they take the mood's colours, and a saved look can go up with it. Off, they stay as they are.
  function lightsSection(c) {
    const { el, button, section, prop } = w.ctx;
    const L = w.ctx.lightsState();
    const hint = (t) => el('p', 'ts-props-hint ss-hint', t);
    if (!L.setUp) return section('Lights', hint('No lights are set up yet.'), button('Set up lights', 'ts-field-btn', w.ctx.openLights, 'Opens Lights'));
    const on = !!(c.lightsTake || c.light);
    const rows = [prop('Follow this mood', window.KairoUI.toggle(on, 'The lights follow this mood', (v) => edit(v ? { lightsTake: true } : { lightsTake: false, light: null })))];
    if (!on) rows.push(hint('The lights stay as they are.'));
    else {
      if (c.lightsTake && !c.colors && !c.light) rows.push(hint('Choose colours above for the lights to take.'));
      if (c.lightsTake && !L.follows) rows.push(hint('No light takes a mood’s colours yet.'), button('Make all lights follow', 'ts-field-btn', w.ctx.makeLightsFollow, 'Every light group takes the mood’s main colour'));
      rows.push(w.ctx.lightLookRow(c, edit));
    }
    return section('Lights', ...rows);
  }

  // ── Middle: the room, each screen as it will look ──
  function preview() {
    const { el } = w.ctx;
    const col = el('div', 'mw-prev');
    const { seg, mood } = current(), c = shown();
    const head = el('div', 'mw-prev-head');
    head.appendChild(el('h3', 'mw-part', seg ? seg.name : c ? c.name : 'The room'));
    if (mood && w.ctx.running(mood.id)) head.appendChild(el('span', 'mw-now', 'On now'));
    col.appendChild(head);
    if (!c) {
      const first = !parts().length;
      col.appendChild(el('p', 'setting-hint', first ? 'A mood sets the background and colours on your screens, and the lights if you have them. Make one and turn it on whenever you like.' : 'Pick a part to see the room.'));
      if (first) { const go = w.ctx.button('Make your first mood', 'modal-btn primary', makeMood); go.style.alignSelf = 'flex-start'; col.appendChild(go); }
      return col;
    }
    if (!mood) col.appendChild(el('p', 'mw-note', 'Nothing set yet: the screens and lights stay as they are when this part starts, showing what Room sets. Choose on the right to change that.'));
    const room = el('div', 'mw-room');
    const list = targets();
    if (list.length > 1) {
      const n = pickedOf(list).length;
      const note = el('div', 'mw-ticked');
      note.appendChild(el('p', 'mw-note', n ? `${n} of ${list.length} screens ticked. What you change on the right goes to ${n === 1 ? 'it' : 'them'} only.` : 'What you change on the right goes to every screen. To change or leave out some, tick them.'));
      if (n) note.appendChild(w.ctx.button('Untick all', 'modal-btn secondary', () => { w.scope = null; w.picking = null; draw(); }, 'Go back to setting every screen'));
      col.appendChild(note);
      if (n < list.length) note.appendChild(w.ctx.button('Tick all', 'modal-btn secondary', () => { w.scope = list.map(x => x.id); w.picking = null; draw(); }, 'Tick every screen, then untick the ones to leave out'));
      const apart = mood ? ML().apartText(c, list, across()) : '';
      if (apart) col.appendChild(el('p', 'mw-note', apart));
    }
    if (!list.length) room.appendChild(el('p', 'setting-hint', 'No screens yet. Add them under Room.'));
    list.forEach(sc => room.appendChild(screenBox(c, sc)));
    col.appendChild(room);
    col.appendChild(lightStrip(c));
    return col;
  }
  // The background a screen or canvas shows in the mood: a file, null for its theme's own, or undefined when the mood keeps what it has.
  function backgroundOf(c, sc) {
    const row = S().moodRow(c, sc.id, across());
    if (!row) return undefined;
    const m = sc.one ? ML().pictureOf(c, sc) : row.media;
    if (m === 'none') return null;
    if (m !== undefined && m !== 'main') return typeof m === 'object' ? m : null;
    const bg = c.cells && c.cells.background;
    return bg && (bg.kind === 'file' || bg.kind === 'picture') ? { kind: bg.kind, src: bg.path, name: bg.name, tint: bg.tint } : w.ctx.chosenFor(sc.id);   // the mood gives none: the one the screen has in Room
  }
  // `pick`: { on, title, toggle } where the screen can be ticked, null where it can't.
  const tickOf = (sc) => { const on = (w.scope || []).includes(sc.id); return targets().length > 1 ? { on, toggle: () => togglePick(sc.id), title: on ? `Untick ${sc.name}` : `Tick ${sc.name} to set it differently, with any others ticked` } : null; };
  function screenBox(c, sc, pick = tickOf(sc)) {
    const { el } = w.ctx;
    const size = sc.one ? { w: sc.one.width, h: sc.one.height } : w.ctx.sizeOf(sc);
    const box = pick ? w.ctx.button('', 'mw-scr mw-pickable' + (pick.on ? ' sel' : ''), pick.toggle, pick.title) : el('div', 'mw-scr');
    if (pick) { box.setAttribute('aria-pressed', String(pick.on)); box.appendChild(el('span', 'mw-tick', pick.on ? '\u2713' : '')); }
    box.style.setProperty('--w', String(size.w / size.h));
    const media = backgroundOf(c, sc), said = (S().moodRow(c, sc.id, across()) || {}).layers;
    const up = Object.assign({}, (sc.shows || {}).layers, said);
    const is = ML().showsOf(said), words = is === 'room' ? '' : is === 'some' ? ML().SHOW_KEYS.filter(k => up[k]).map(k => S().LAYERS.find(x => x.id === k).name).join(', ') : ML().SHOWS.find(x => x.id === is).name;
    box.appendChild(el('span', 'mw-tag', sc.name + (words ? ` · ${words}` : '')));
    if (media === undefined) { box.classList.add('mw-kept'); box.appendChild(el('span', 'mw-kept-text', 'Stays as it is')); return box; }
    const tint = media ? MC().tintOf(media, c.colors) : null;
    const over = MC().overOf(media, c.colors, draw);
    const look = w.ctx.themeOf(sc, over, !!media);
    const isBg = (l) => l.type === 'background';
    const layer = (keep) => {
      const host = el('div', 'mw-look');
      host._look = look ? Object.assign({}, look, sc.one && !look.canvasSize ? { canvasSize: { w: size.w, h: size.h } } : {}, { layers: (look.layers || []).filter(keep) }) : null;
      return host;
    };
    const holder = media ? mediaLayer(media, tint) : null;
    box.appendChild(holder || layer(isBg));
    const wordsUp = up.bible !== false || up.slide !== false;
    if (wordsUp) box.appendChild(layer(l => !isBg(l)));
    const warn = el('div', 'mw-warn', 'Words may be hard to read on this background.');
    warn.hidden = true;
    box.appendChild(warn);
    const textColor = (((look || {}).layers || []).find(l => l.type === 'text' && l.binding === 'verse') || {}).color;
    if (holder && wordsUp) checkReadable(holder, tint, c.colors, textColor, warn);
    const paint = () => {
      const paintLook = window.KairoService && window.KairoService.paintLookLayers;
      box.querySelectorAll('.mw-look').forEach((h) => { if (h._look && h.clientWidth && paintLook) paintLook(h, h._look, {}, SAMPLE, { still: true }); });
    };
    new ResizeObserver(paint).observe(box);
    requestAnimationFrame(paint);
    return box;
  }
  function mediaLayer(m, tint) {
    const { el } = w.ctx;
    const holder = el('div', 'mw-bg');
    if (m.kind === 'file') { const v = el('video'); v.muted = true; v.loop = true; v.autoplay = true; v.playsInline = true; holder.appendChild(v); window.KairoVideoCopies.preview(v, m.src); }
    else { const i = el('img'); i.src = typeof authedMediaUrl === 'function' ? authedMediaUrl(m.src) : m.src; i.alt = ''; holder.appendChild(i); }
    if (tint) MC().preview(holder, holder.firstChild, tint, m.src);
    return holder;
  }
  // The theme's words against the background: read its average colour once it has loaded, and warn below 3:1. No warning when
  // it cannot be read.
  function checkReadable(holder, tint, colors, text, warn) {
    const src = holder.firstChild;
    const read = () => {
      try {
        const cv = document.createElement('canvas'); cv.width = cv.height = 16;
        const g = cv.getContext('2d', { willReadFrequently: true });
        g.drawImage(src, 0, 0, 16, 16);
        const avg = ML().averageOf(g.getImageData(0, 0, 16, 16).data);
        const bg = tint && avg ? ML().tintedAt(colors, ML().luminance(avg)) : avg;
        const r = bg && text ? ML().readability(text, bg) : null;
        warn.hidden = !(r && r.hard);
      } catch { warn.hidden = true; }
    };
    src.addEventListener(src.tagName === 'VIDEO' ? 'loadeddata' : 'load', read, { once: true });
  }
  // The colours the lights will take.
  function lightStrip(c) {
    const { el } = w.ctx;
    const strip = el('div', 'mw-lights');
    strip.append(el('span', 'ss-dim', 'Lights'));
    const colors = window.KairoClipGridLogic.lightColors(c);
    if (colors) strip.appendChild(bar(colors));
    strip.appendChild(el('span', 'ss-dim', colors ? 'take these colours' : c.light ? 'call a saved look' : 'keep their own colour'));
    return strip;
  }

  const style = document.createElement('style');
  style.textContent = `
    .mw { position: fixed; inset: 0; z-index: 900; display: grid; place-items: center; }
    .mw-shade { position: absolute; inset: 0; background: rgba(0,0,0,0.6); }
    .mw-box { position: relative; width: min(1320px, calc(100vw - 48px)); height: min(860px, calc(100vh - 48px)); display: flex; flex-direction: column; overflow: hidden; background: var(--bg); border: 1px solid var(--border-md); border-radius: var(--radius-lg); box-shadow: 0 24px 80px rgba(0,0,0,0.55); }
    .mw-top { flex: none; display: flex; align-items: center; justify-content: space-between; padding: var(--space-2) var(--space-3) var(--space-2) var(--space-4); border-bottom: 1px solid var(--border); }
    .mw-title { margin: 0; font-size: var(--fs-lg); font-weight: 600; }
    .mw-body { flex: 1; min-height: 0; display: grid; grid-template-columns: 280px minmax(0, 1fr) 340px; }
    .mw-list { border-right: 1px solid var(--border); padding: var(--space-4); overflow-y: auto; display: flex; flex-direction: column; }
    .mw-list > .ls-head { margin-bottom: var(--space-4); }
    .mw-list .ls-looks { gap: var(--space-2); }
    .mw-sub { margin-top: var(--space-8); }
    .mw-row { align-items: center; gap: var(--space-3); padding-block: 10px; }
    .mw-row.active .ls-look-name { font-weight: 700; }
    .mw-row-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .mw-row-text .ss-dim { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .mw-swatch { width: 34px; height: 22px; flex: none; }
    .mw-list .mw-swatch.me-none { border: 1px dashed var(--border-md); background: none; }
    .mw-controls { min-width: 0; padding: 14px var(--space-4); overflow-y: auto; border-left: 1px solid var(--border); }
    .mw-pick { display: flex; flex-direction: column; gap: 4px; }
    .mw-pick-label { font-size: var(--fs-xs); }
    .mw-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .mw-prev { min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: var(--space-3); padding: var(--space-4); background: var(--bg-hover); overflow-y: auto; }
    .mw-prev-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); min-height: 34px; }
    .mw-line { display: flex; align-items: center; gap: var(--space-2); }
    .mw-line > .mw-row { flex: 1; min-width: 0; }
    .mw-line > .output-toggle { flex: none; margin-left: auto; }
    .mw-list .mw-service-note { margin: var(--space-2) 0 var(--space-4); line-height: 1.5; font-size: var(--fs-xs); }
    .mw-part { margin: 0; font-size: var(--fs-lg); font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mw-note { margin: 0; font-size: var(--fs-sm); color: var(--text-2); }
    .mw-time { flex: none; margin-left: auto; font-variant-numeric: tabular-nums; }
    .mw-now { flex: none; margin-left: auto; font-size: var(--fs-xs); font-weight: 600; color: var(--brand); }
    .mw-room { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: var(--space-4); align-content: start; }
    .mw-scr { position: relative; aspect-ratio: var(--w); border-radius: var(--radius-sm); overflow: hidden; background: #000; }
    button.mw-scr { display: block; width: 100%; padding: 0; border: 0; font: inherit; color: inherit; text-align: center; cursor: pointer; overflow: visible; }
    button.mw-scr > :is(.mw-bg, .mw-look) { border-radius: inherit; overflow: hidden; }
    .mw-pickable:hover { outline: 1px solid var(--text-3); outline-offset: 2px; }
    .mw-pickable.sel { outline: 2px solid var(--text); outline-offset: 2px; }
    .mw-tick { position: absolute; left: 8px; bottom: 8px; z-index: 3; width: 20px; height: 20px; display: grid; place-items: center; box-sizing: border-box; border: 2px solid #fff; border-radius: 5px; background: rgba(0,0,0,0.6); color: #fff; font-size: 13px; font-weight: 700; line-height: 1; pointer-events: none; }
    .mw-pickable .mw-tag { left: 34px; bottom: 8px; }
    .mw-pickable.sel .mw-tick { background: var(--brand); border-color: var(--brand); }
    .mw-who { min-width: 0; text-align: right; overflow-wrap: anywhere; }
    .mw-ticked { display: flex; align-items: center; justify-content: flex-end; gap: var(--space-2); min-height: 32px; }
    .mw-ticked .mw-note { margin-right: auto; }
    .mw-ticked .modal-btn { flex: none; white-space: nowrap; }
    .mw-kept { background: repeating-linear-gradient(45deg, #0d0d0f 0 12px, #121215 12px 24px); display: grid; place-items: center; }
    button.mw-kept { display: grid; }
    .mw-kept-text { color: var(--text-3); font-size: var(--fs-sm); }
    .mw-bg { position: absolute; inset: 0; }
    .mw-bg > * { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
    .mw-look { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
    .mw-tag { position: absolute; left: 6px; bottom: 6px; z-index: 2; font-size: var(--fs-xs, 11px); padding: 2px 6px; border-radius: 4px; background: rgba(0,0,0,0.6); color: #fff; pointer-events: none; }
    .mw-warn { position: absolute; left: 6px; right: 6px; top: 6px; z-index: 2; font-size: var(--fs-xs, 11px); padding: 3px 8px; border-radius: 4px; background: rgba(0,0,0,0.78); color: #fff; border: 1px solid rgba(255,255,255,0.35); }
    .mw-lights { display: flex; align-items: center; gap: var(--space-2); }
    .mw-lights .mw-swatch { width: 54px; height: 18px; }
    @media (max-width: 1180px) { .mw-body { grid-template-columns: 230px minmax(0, 1fr) 310px; } }
    @media (max-width: 900px) {
      .mw-box { width: calc(100vw - 24px); height: calc(100vh - 24px); }
      .mw-body { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(160px, 1fr) minmax(0, 1.4fr); }
      .mw-list { border-right: none; border-bottom: 1px solid var(--border); max-height: 200px; }
      .mw-controls { border-left: none; border-top: 1px solid var(--border); }
    }
  `;
  document.head.appendChild(style);

  window.KairoMoodWindow = { open, close, leave, isOpen: () => !!w, redraw: () => { if (w) draw(); }, followService };
})();
