// KAIRO — Screens → Moods, also opened by a part's Mood in the order of service editor: the room for each part of the service, in the
// same three columns as Room and Stage setup.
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

  let w = null;   // open: { ctx, pick: { part } or { mood }, only: the one screen whose background is being chosen, or null, picking: the screens have ticks, to change which ones it is on, root, making }

  function open(ctx, want) {
    if (!w) {
      w = { ctx, pick: null, only: null, root: ctx.el('div', 'mw ls-body') };
      ctx.host().appendChild(w.root);
    }
    select(want || {});
    if (want && want.make) makeMood();
  }
  // Creating a mood, a general one or for a part with none: its own steps (mood_new.js). Moods then shows what was made.
  function makeMood(seg) {
    window.KairoMoodNew.open({
      ctx: w.ctx, part: seg ? seg.name : '', name: seg ? seg.name : ML().newName(w.ctx.columns()), targets: targets(), matesOf, screenBox, lights: lightsSection,
      save: async (made, on) => {
        if (!w) return;
        const { id: _id, name, ...set } = made;
        if (seg) {
          w.making = true;
          const own = await w.ctx.moodForPart(seg);   // named after the part
          if (!w) return;
          w.making = false;
          if (own) w.ctx.edit(own.id, set);
          pickRow({ part: seg.id });
          return;
        }
        const id = w.ctx.newMood();
        if (!id) return;
        w.ctx.edit(id, Object.assign({ name }, set));
        pickRow({ mood: id });
        if (on) turn(id, true);
      },
    });
  }
  function close() {
    if (!w) return;
    const { ctx, root } = w;
    root.querySelectorAll('video').forEach(v => { v.pause(); v.removeAttribute('src'); v.load(); });
    root.remove();
    w = null;
    ctx.closed();
  }

  // Any way out (another tab, Lights): with changes the screens and lights have not got, ask once first (Moods stays until
  // answered). `then` runs once it is gone, and not if the question was dismissed.
  function leave(then) {
    if (!w) { if (then) then(); return; }
    const done = () => { close(); if (then) then(); };
    if (!window.KairoLiveEdit.askToSave(w.root.querySelector('.ss-tab.on'), 'mood', { dismiss: 'stay', onDone: done })) done();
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
  // A change to the mood picked.
  function edit(change) {
    const { mood } = current();
    if (mood) w.ctx.edit(mood.id, change);
    draw();
  }
  const across = () => w.ctx.across();
  const targets = () => ML().targets(w.ctx.room(), across());

  // ── Drawing ──
  function draw() {
    if (!w) return;
    const { el } = w.ctx, panel = w.root;
    const scrolls = [...panel.querySelectorAll('[data-scroll]')].map(n => [n.dataset.scroll, n.scrollTop]);
    const focus = document.activeElement && panel.contains(document.activeElement) && document.activeElement.dataset.keep;
    const { seg, mood } = current();
    const center = el('div', 'ls-center'), inner = el('div', 'ls-center-in ss-fixed');
    inner.append(w.ctx.tabs(), mood ? preview() : nothingYet(seg));
    center.appendChild(inner);
    panel.replaceChildren(listColumn(), center, mood ? controls() : noControls());
    w.seen = JSON.stringify([seg && seg.name, mood && mood.id]);
    if (mood) w.place();
    scrolls.forEach(([k, t]) => { const n = panel.querySelector(`[data-scroll="${k}"]`); if (n) n.scrollTop = t; });
    if (focus) panel.querySelector(`[data-keep="${focus}"]`)?.focus({ preventScroll: true });
  }

  // ── Left: the order of service, and the moods no part uses ──
  const bar = (colors) => {
    const b = w.ctx.el('span', 'me-blend-bar mw-swatch' + (colors ? '' : ' me-none'));
    if (colors) MC().KEYS.forEach(k => { const x = w.ctx.el('span'); x.style.background = colors[k]; b.appendChild(x); });
    return b;
  };
  const pickRow = (pick) => {
    w.pick = pick;
    w.only = null;
    w.picking = false;
    prepare();
    draw();
  };
  // What a mood does, in a few words: "Background, lights".
  function whatIsSet(c) {
    const own = Object.values(c.screens || {}).concat(Object.values(c.canvases || {})).some(x => x && x.media);
    const on = [(ML().everyMedia(c) || own) && 'background', c.colors && 'colours', (c.light || window.KairoClipGridLogic.lightColors(c)) && 'lights', c.sound && 'sound'].filter(Boolean).join(', ');
    return on ? on[0].toUpperCase() + on.slice(1) : 'Nothing set';
  }
  // A mood's switch: it opens the mood, so the room and the controls are of what was just turned on. On, it goes to the
  // screens ticked for it.
  function turn(id, on) {
    if (w.pick.mood !== id) pickRow({ mood: id });
    if (on) w.ctx.fire(w.ctx.mood(id));
    else w.ctx.takeDown();
    draw();
  }
  function listColumn() {
    const { el, button } = w.ctx;
    const col = el('div', 'ls-col mw-list');
    col.dataset.scroll = 'list';
    const head = el('div', 'ls-head');
    head.append(el('div', 'ls-title', 'General moods'), button('New mood', 'modal-btn secondary set-btn', () => makeMood(), 'A mood to put up whenever you like, or to give to a part'));
    const rows = el('div', 'ls-looks');
    const list = parts();
    const times = w.ctx.partTimes();
    list.forEach((r) => {
      const b = button('', 'ls-look mw-row' + (w.pick.part === r.id ? ' active' : ''), () => pickRow({ part: r.id }), `Set up ${r.name}`);
      const text = el('span', 'mw-row-text');
      const time = times[r.id] || {};
      const about = [time.length, !r.moodId ? 'No mood yet' : r.sameAs ? `Shares ${r.sameAs}’s mood` : whatIsSet(w.ctx.mood(r.moodId))].filter(Boolean).join(' · ');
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
      const on = w.ctx.running(c.id), line = el('div', 'mw-line mw-item' + (w.pick.mood === c.id ? ' active' : ''));
      line.append(b, window.KairoUI.toggle(on, on ? `Turn ${c.name} off: the screens go back to what they had before` : `Turn ${c.name} on: it goes on the screens and lights now, and any other mood goes off`, (v) => turn(c.id, v)));
      rest.appendChild(line);
    });
    if (!rest.children.length) rest.appendChild(el('p', 'setting-hint', 'Moods you make here can go up at any time, with or without an order of service.'));
    const service = el('div', 'mw-line mw-sub');
    service.appendChild(el('div', 'ls-title', 'Order of service'));
    const back = w.ctx.back();
    if (back) col.appendChild(button('Back to order of service', 'modal-btn secondary mw-back', back, 'Back to the order of service you were editing'));
    // Two panels: the moods turned on by hand, and the ones that come with the service.
    const own = el('section', 'mw-group'), parted = el('section', 'mw-group');
    own.append(head, rest);
    parted.appendChild(service);
    col.append(own, parted);
    if (list.length) {
      const on = w.ctx.serviceMoods();
      service.appendChild(window.KairoUI.toggle(on, on ? 'Turn the order of service moods off' : 'Turn the order of service moods on. Any other mood goes off', (v) => { w.ctx.setServiceMoods(v); draw(); }));
      parted.appendChild(el('p', 'mw-note mw-service-note', on ? 'Each part puts its mood up as it starts.' : w.ctx.pausedBy() ? `Waiting while ${w.ctx.pausedBy()} is on. Turn it off to carry on.` : 'Off: parts start without changing the screens or lights.'));
    }
    parted.appendChild(rows);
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
    const { seg, mood } = current(), c = mood;
    box.appendChild(el('h3', 'mw-part', 'Edit mood'));
    const uses = seg ? usesRows(seg, mood) : [nameRow(mood)];
    if (uses.length) box.appendChild(section(seg ? seg.name : 'Name', ...uses));
    box.append(screensSection(c), coloursSection(c), lightsSection(c), ...w.ctx.soundSections(c, edit));
    const actions = el('div', 'mw-actions');
    actions.append(
      button('Duplicate', 'modal-btn secondary', () => { const id = w.ctx.duplicateMood(mood.id); if (id) select({ mood: id }); }, 'A copy of this mood, under General moods'),
      button('Delete', 'modal-btn secondary danger', (e) => w.ctx.confirmDelete(e.currentTarget, mood, () => { w.ctx.deleteMood(mood.id); select(seg ? { part: seg.id } : {}); }), 'Parts that use it go back to nothing set'));
    box.appendChild(section('This mood', ...(seg ? [nameRow(mood)] : []), actions));
    return box;
  }
  // Sharing: a part can use another part's mood. Shown only when there is another to share, or one to let go of.
  function usesRows(seg, mood) {
    const { el, prop, button } = w.ctx;
    const choices = ML().moodChoices(w.ctx.segments(), w.ctx.columns(), seg);
    if (choices.length < 2) return [];
    const sel = el('select', 'ts-select');
    sel.setAttribute('aria-label', mood ? `Mood for ${seg.name}` : `Use an existing mood for ${seg.name}`);
    choices.forEach(c => sel.appendChild(new Option(!mood && !c.value ? 'Select a mood' : c.label, c.value)));
    sel.value = mood ? mood.id : '';
    sel.addEventListener('change', async () => { await usePicked(seg, mood, choices.find(c => c.value === sel.value)); if (!w) return; prepare(); draw(); });
    if (!mood) return [el('div', 'mw-or-label', 'Or use an existing mood'), sel];
    const rows = [prop('Mood', sel)];
    const others = ML().sharedWith(w.ctx.segments(), seg);
    if (others.length) rows.push(el('p', 'ts-props-hint ss-hint', `Changes here change ${others.join(', ')} too.`),
      button(`Give ${seg.name} its own copy`, 'ts-field-btn', async () => { await w.ctx.moodForPart(seg, mood); if (!w) return; prepare(); draw(); }, 'A separate copy, so the others keep theirs'));
    return rows;
  }
  // A general mood stays general: the part gets a copy, in the mood it has to itself or in a new one.
  async function usePicked(seg, mood, choice) {
    const from = choice.group === 'unused' && w.ctx.mood(choice.value);
    if (!from) { await w.ctx.setPartMood(seg, choice.value || null); return; }
    if (mood && !ML().sharedWith(w.ctx.segments(), seg).length) w.ctx.edit(mood.id, Object.assign({}, from, { id: mood.id, name: mood.name, midiTrigger: mood.midiTrigger }));
    else await w.ctx.moodForPart(seg, from);
  }
  function nameRow(mood) {
    const { el, prop } = w.ctx;
    const name = el('input', 'ts-select'); name.type = 'text'; name.value = mood.name; name.maxLength = 40; name.dataset.keep = 'name';
    name.setAttribute('aria-label', 'Mood name');
    name.addEventListener('change', () => { const n = name.value.trim(); if (n && n !== mood.name) edit({ name: n }); else name.value = mood.name; });
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
    return prop('Name', name);
  }

  // The background: of every screen in the mood, or of one of them on its own. What a screen shows and how is its own (Style this screen).
  function screensSection(c) {
    const { el, section, prop, button } = w.ctx;
    const list = targets(), hint = (t) => el('p', 'ts-props-hint ss-hint', t);
    if (!list.length) return section('Background', hint('No screens yet. Add them under Room.'));
    const inMood = pictures(includedOf(c, list)), one = inMood.find(x => x.id === w.only) || null, rows = [];
    if (!inMood.length) return section('Background', hint('No screen is picked. Pick the ones this mood goes on.'));
    if (inMood.length > 1) {
      const sel = el('select', 'ts-select');
      sel.setAttribute('aria-label', 'Background for');
      sel.append(new Option(inMood.length === pictures(list).length ? 'All screens' : `All ${inMood.length} picked`, ''), ...inMood.map(x => new Option(ownPicture(c, x) ? `${x.name} (its own)` : x.name, x.id)));
      sel.value = one ? one.id : '';
      sel.addEventListener('change', () => { w.only = sel.value || null; draw(); });
      rows.push(prop('For', sel));
    }
    if (!one) {
      rows.push(pickerRow(c, ML().everyMedia(c), 'every', (v) => { const n = ML().setEveryMedia(c, v); return { every: n.every, cells: n.cells }; }));
      const apart = inMood.filter(x => ownPicture(c, x)).map(x => x.name);
      if (apart.length) rows.push(hint(`${apart.join(', ')} ${apart.length > 1 ? 'have backgrounds' : 'has a background'} of ${apart.length > 1 ? 'their' : 'its'} own.`));
      return section('Background', ...rows);
    }
    const mine = ML().pictureOf(c, matesOf(one).find(x => ML().partOf(c, x, across()) === 'own') || one);
    rows.push(pickerRow(c, mine === undefined ? ML().everyMedia(c) : mine, one.one ? 'canvas' : 'screen', (v) => ML().withParts(c, matesOf(one), { media: v === undefined ? null : v }, across()), mine === undefined));
    if (ownPicture(c, one) && typeof mine !== 'object') rows.push(button('Use the same as the others', 'ts-field-btn', () => edit(ML().setParts(c, matesOf(one), 'every', across())), 'Takes this screen’s own background away'));
    return section('Background', ...rows);
  }
  const ownPicture = (c, sc) => matesOf(sc).some(x => ML().partOf(c, x, across()) === 'own');
  // The screens on one canvas share its picture, so they go in and out of a mood and get a background together (mood_logic.js
  // together). `pictures`: each canvas once, by its name.
  const matesOf = (sc, list = targets()) => ML().together(list, sc, S().cleanCanvases(settings.screenCanvases));
  const pictures = (list) => list.filter(sc => matesOf(sc, list)[0] === sc).map(sc => (onCanvas(sc) ? Object.assign({}, sc, { name: onCanvas(sc).name }) : sc));
  const includedOf = (c, list) => { const ids = ML().included(c, list, across()); return list.filter(x => ids.includes(x.id)); };
  // A tick means the mood goes on that screen, here as in the window it is made in. Without it the screen stays as it is.
  function putOn(c, list, on) {
    if (!on && list.some(x => x.id === w.only)) w.only = null;
    edit(ML().setParts(c, list, on ? 'every' : 'leave', across()));
  }
  // A picture (or the picks beside the files): what it is, and Choose. `change(v)` is the mood's change for a new one;
  // `shared`: it is the one every screen has.
  function pickerRow(c, media, type, change, shared) {
    const { el, mediaRow, backgroundChoices, emptyText } = w.ctx;
    const put = (v) => edit(change(MC().carry(v, media)));
    const take = (v) => {
      const m = MC().forMood(v, c.colors);
      if (m.media === v) put(v); else edit(Object.assign({ colors: m.colors }, change(m.media)));
    };
    const row = mediaRow(MC().dressed(media, c.colors), backgroundChoices(type, true), take, Object.assign({ shared, clears: type === 'every' ? null : 'Use the same background as the others' }, emptyText(type, true)));
    const wrap = el('div', 'mw-pick');
    wrap.append(row);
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
    const field = F.field(w.ctx, { state: w, colors: () => (current().mood || {}).colors || null, file, set, quiet: quietColors, tintOn: files.length ? tinted(c, true) : null });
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
      if (!mood) return;
      const grows = !mood.colors || !!extra;
      w.ctx.edit(mood.id, Object.assign({ colors }, extra || {}));
      if (grows) { draw(); return; }
      const was = w.root.querySelector('.mw-prev'), top = was ? was.querySelector('.mw-stage').scrollTop : 0;
      if (!was) return;
      was.replaceWith(preview());
      w.place();
      w.root.querySelector('.mw-stage').scrollTop = top;
    }, 120);
  }

  // The lights: one switch. On, they take the mood's colours, and a saved look can go up with it. Off, they stay as they are.
  // `change(c)` keeps a change, `drawn()` shows one made in Lights. A mood being made (mood_new.js) brings its own.
  function lightsSection(c, change = edit, drawn = draw) {
    const { el, button, section, prop } = w.ctx;
    const L = w.ctx.lightsState();
    const hint = (t) => el('p', 'ts-props-hint ss-hint', t);
    if (!L.setUp) return section('Lights', hint('No lights are set up yet.'), ...(change === edit ? [button('Set up lights', 'ts-field-btn', w.ctx.openLights, 'Opens Lights')] : []));
    const on = !!(c.lightsTake || c.light);
    const rows = [prop('Follow this mood', window.KairoUI.toggle(on, 'The lights follow this mood', (v) => change(v ? { lightsTake: true } : { lightsTake: false, light: null })))];
    if (!on) rows.push(hint('The lights stay as they are.'));
    else {
      if (c.lightsTake && !c.colors && !c.light) rows.push(hint('Choose colours for the lights to take.'));
      if (c.lightsTake && !L.follows) rows.push(hint('No light takes a mood’s colours yet.'), button('Make all lights follow', 'ts-field-btn', async () => { await w.ctx.makeLightsFollow(); drawn(); }, 'Every light group takes the mood’s main colour'));
      rows.push(w.ctx.lightLookRow(c, change));
    }
    return section('Lights', ...rows);
  }

  // ── Nothing made yet: no controls, only the way to make one (or to use another part's) ──
  function nothingYet(seg) {
    const { el, button } = w.ctx, box = el('div', 'mw-empty mw-floor ls-floor');
    box.append(el('h3', 'mw-part', seg ? `No mood for ${seg.name} yet` : 'No moods yet'),
      el('p', 'mw-note', seg ? 'The look before it stays up. A screen with its own background goes back to that.' : 'A mood sets the background and colours on your screens, and the lights if you have them.'),
      button('Create mood', 'modal-btn primary', () => makeMood(seg)));
    const uses = seg ? usesRows(seg, null) : [];
    if (uses.length) { const or = el('div', 'mw-or'); or.append(...uses); box.append(or); }
    return box;
  }

  function noControls() {
    const box = w.ctx.el('div', 'ss-props mw-controls');
    box.appendChild(w.ctx.nothingPicked('Create the mood, then change it here.'));
    return box;
  }

  // ── Middle: the room, each screen as it will look ──
  function preview() {
    const { el } = w.ctx;
    const col = el('div', 'mw-prev ss-frame ls-floor');
    const { seg, mood } = current(), c = mood;
    const head = el('div', 'ss-frame-head mw-prev-head');
    head.appendChild(el('h3', 'mw-part', seg ? seg.name : c.name));
    const list = targets(), n = includedOf(c, list).length;
    if (list.length > 1) head.appendChild(el('span', 'mw-count', n === list.length ? 'On all screens' : n ? `On ${n} of ${list.length} screens` : 'On no screens'));
    // The ticks are there only while the screens are being changed.
    if (list.length > 1) head.appendChild(screenPicks());
    head.appendChild(el('span', 'mw-gap'));
    // The mood that is up now (a part running) waits for Save before the screens and lights change.
    if (w.ctx.running(c.id)) head.appendChild(window.KairoLiveEdit.saveButton('mood'));
    col.appendChild(head);
    const scroll = el('div', 'ss-scroll mw-stage'), room = el('div', 'mw-plan');
    scroll.dataset.scroll = 'room';
    if (!list.length) room.appendChild(el('p', 'setting-hint', 'No screens yet. Add them under Room.'));
    const boxes = list.map(sc => [sc, w.picking && list.length > 1 ? screenBox(c, sc, tickOf(c, sc)) : settledBox(c, sc)]).concat(w.ctx.monitors().map(sc => [sc, monitorBox(sc)]));
    // A canvas takes the room of all its screens: one that stands on its own in it goes on top.
    boxes.sort(([a], [b]) => (b.one ? 1 : 0) - (a.one ? 1 : 0));
    room.append(...boxes.map(([, box]) => box));
    scroll.appendChild(room);
    col.appendChild(scroll);
    // Each screen stands where Room has it.
    const place = () => {
      if (!scroll.isConnected || !scroll.offsetWidth) return;
      const plan = w.ctx.floor(scroll.offsetWidth, scroll.offsetHeight);
      room.style.height = `${plan.height}px`;
      boxes.forEach(([sc, box]) => {
        const p = plan.spot(sc);
        box.hidden = !p;
        if (!p) return;
        box.classList.toggle('small', p.w < 150);
        Object.assign(box.style, { left: `${Math.round(p.x)}px`, top: `${Math.round(p.y)}px`, width: `${Math.round(p.w)}px`, height: `${Math.round(p.h)}px` });
      });
    };
    w.place = place;
    const ro = new ResizeObserver(() => { if (scroll.isConnected && w) place(); else ro.disconnect(); });
    ro.observe(scroll);
    if (w.ctx.lightsState().setUp) col.appendChild(lightStrip(c));
    return col;
  }
  // A Monitor keeps its place, so the room looks the same as in Room, but a mood never changes it.
  function monitorBox(sc) {
    const box = w.ctx.el('div', 'mw-scr mw-kept mw-fixed');
    box.append(w.ctx.el('span', 'mw-tag', sc.name), w.ctx.el('span', 'mw-kept-text', 'Moods don’t change it'));
    return box;
  }
  function screenPicks() {
    const on = !!w.picking;
    const b = w.ctx.button(on ? 'Done' : 'Change', 'bi-link mw-change', () => { w.picking = !on; draw(); }, on ? 'Back to the screens as they will look' : 'Add a screen to this mood, or leave one out');
    b.dataset.keep = 'picks';
    if (!on) b.setAttribute('aria-label', 'Change screens');
    return b;
  }
  // The canvas whose picture a screen shows its part of, when the words on it are its own.
  const onCanvas = (sc) => (sc.one ? null : S().mediaCanvas(S().cleanCanvases(settings.screenCanvases), sc));
  // The background a screen or canvas shows in the mood: a file, null for its theme's own, or undefined when the mood keeps what it has.
  function backgroundOf(c, sc) {
    const row = S().moodRow(c, sc.id, across());
    if (!row) return undefined;
    const cv = onCanvas(sc), play = cv && S().canvasPlay(c, cv.id, S().canvasMembers(settings, w.ctx.room().map(x => x.id))[cv.id] || [sc.id]);
    const m = sc.one ? ML().pictureOf(c, sc) : play ? (play.plays === 'media' ? play.media : play.plays) : row.media;
    if (m === 'none') return null;
    if (m !== undefined && m !== 'main') return typeof m === 'object' ? m : null;
    const bg = c.cells && c.cells.background;
    return bg && (bg.kind === 'file' || bg.kind === 'picture') ? { kind: bg.kind, src: bg.path, name: bg.name, tint: bg.tint } : w.ctx.chosenFor((sc.one || cv || sc).id);   // the mood gives none: the one the screen, or its canvas, has in Room
  }
  const whole = (sc) => (matesOf(sc).length > 1 ? `the screens of ${onCanvas(sc).name}` : sc.name);
  const tickOf = (c, sc) => {
    const on = ML().partOf(c, sc, across()) !== 'leave';
    return { on, toggle: () => putOn(c, matesOf(sc), !on), title: on ? `Leave ${whole(sc)} out of this mood` : `Put this mood on ${whole(sc)}` };
  };
  // A screen as it will look, with its own style on a button or a double-click. A canvas is styled in Room.
  function settledBox(c, sc) {
    const box = screenBox(c, sc, null);
    box.classList.toggle('only', matesOf(sc).some(x => x.id === w.only));
    if (sc.one) return box;
    const style = () => w.ctx.styleScreen(sc.id);
    box.appendChild(w.ctx.button('Style', 'mw-style', style, `Style ${sc.name}: its text, shade and what it shows`));
    box.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) style(); });   // as in Room
    return box;
  }
  // `pick`: { on, title, toggle } where the screen can be ticked, null where it can't.
  function screenBox(c, sc, pick, again = draw) {
    const { el } = w.ctx;
    const size = sc.one ? { w: sc.one.width, h: sc.one.height } : w.ctx.sizeOf(sc);
    const box = pick ? w.ctx.button('', 'mw-scr mw-pickable' + (pick.on ? ' sel' : ''), pick.toggle, pick.title) : el('div', 'mw-scr');
    if (pick) { box.setAttribute('aria-pressed', String(pick.on)); box.dataset.keep = `screen-${sc.id}`; box.appendChild(el('span', 'mw-tick', pick.on ? '\u2713' : '')); }
    box.style.setProperty('--w', String(size.w / size.h));
    const media = backgroundOf(c, sc), up = (sc.shows || {}).layers || {};
    box.appendChild(el('span', 'mw-tag', sc.name));
    if (media === undefined) { box.classList.add('mw-kept'); box.appendChild(el('span', 'mw-kept-text', 'Stays as it is')); return box; }
    const tint = media ? MC().tintOf(media, c.colors) : null;
    const over = MC().overOf(media, c.colors, again);
    const look = w.ctx.themeOf(sc, over, !!media);
    const isBg = (l) => l.type === 'background';
    const layer = (keep) => {
      const host = el('div', 'mw-look');
      host._look = look ? Object.assign({}, look, sc.one && !look.canvasSize ? { canvasSize: { w: size.w, h: size.h } } : {}, { layers: (look.layers || []).filter(keep) }) : null;
      return host;
    };
    const holder = media ? mediaLayer(media, tint) : null;
    const wordsUp = up.bible !== false || up.slide !== false;
    if (holder && onCanvas(sc)) {
      const f = S().partFrame(100, 100, sc.canvas.part), part = el('div', 'mw-bg');
      Object.assign(holder.style, { inset: 'auto', left: `${f.left}%`, top: `${f.top}%`, width: `${f.width}%`, height: `${f.height}%` });
      part.appendChild(holder);
      box.appendChild(part);
    } else box.appendChild(holder || layer(isBg));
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
    const none = c.lightsTake && !w.ctx.lightsState().follows && !c.light, colors = none ? null : window.KairoClipGridLogic.lightColors(c);   // none: no light is set to follow yet
    if (colors) strip.appendChild(bar(colors));
    strip.appendChild(el('span', 'ss-dim', none ? 'none follow moods yet' : colors ? 'take these colours' : c.light ? 'use a saved look' : 'keep their own colour'));
    return strip;
  }

  const style = document.createElement('style');
  style.textContent = `
    .ls-panel:has(> .mw) > .ls-body:not(.mw) { display: none; }   /* Room and Stage setup wait behind, as they were */
    .mw-empty { min-width: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--space-3); text-align: center; flex: 1; }
    .mw-empty .modal-btn { margin-top: var(--space-2); }
    .mw-or { width: 280px; margin-top: var(--space-4); display: grid; gap: var(--space-2); }
    .mw-or-label { font-size: var(--fs-sm); color: var(--text-2); }
    .mw-list { gap: var(--space-4); padding-inline: 10px; }
    .mw-group { flex: none; padding: var(--space-1); border: 1px solid var(--border); border-radius: var(--radius); background: var(--bg-card); }
    .mw-group > :is(.ls-head, .mw-sub) { min-height: 44px; padding: 0 var(--space-2) 0 10px; }
    .mw-group .setting-hint { margin: 0; padding: 0 10px var(--space-3); }
    .mw-back { flex: none; }
    .mw-list .ls-looks { gap: 2px; }
    .mw-list .mw-row { gap: var(--space-2); padding-inline: 8px; }
    .mw-row { align-items: center; gap: var(--space-3); padding-block: 10px; }
    .mw-row.active .ls-look-name { font-weight: 700; }
    .mw-row-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .mw-row-text .ss-dim { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .mw-swatch { width: 34px; height: 22px; flex: none; }
    .mw-list .mw-swatch.me-none { border: 1px dashed var(--border-md); background: none; }
    .mw-controls > .mw-part { flex: none; padding: var(--space-1) var(--space-4) var(--space-2); }
    .mw-controls { min-width: 0; padding-top: 14px; overflow-y: auto; }
    .mw-pick { display: flex; flex-direction: column; gap: 4px; }
    .mw-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
    .mw-prev { position: relative; }
    .mw-prev-head { display: flex; align-items: center; gap: var(--space-3); }
    .mw-prev-head > .modal-btn { flex: none; }
    .mw-count { white-space: nowrap; font-size: var(--fs-sm); color: var(--text-2); }
    .mw-gap { flex: 1; }
    .mw-change { flex: none; font-size: var(--fs-sm); margin-left: calc(-1 * var(--space-1)); }
    .mw-line { display: flex; align-items: center; gap: var(--space-2); }
    .mw-line > .mw-row { flex: 1; min-width: 0; }
    /* A mood and its switch are one row: the outline goes round both. */
    .mw-item { padding-right: 10px; border: 1px solid transparent; border-radius: var(--radius); }
    .mw-item:hover, .mw-item.active { background: var(--bg-hover); }
    .mw-list .mw-row.active { border-color: transparent; }   /* the panel is the box; the row picked is filled */
    .mw-item > .mw-row, .mw-item > .mw-row:hover { border: 0; background: none; }
    .mw-line > .output-toggle { flex: none; margin-left: auto; }
    .mw-list .mw-service-note { margin: 0; padding: 0 10px var(--space-3); line-height: 1.5; font-size: var(--fs-xs); }
    .mw-part { margin: 0; font-size: var(--fs-lg); font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mw-note { margin: 0; font-size: var(--fs-sm); color: var(--text-2); }
    .mw-time { flex: none; margin-left: auto; font-variant-numeric: tabular-nums; }
    .mw-now { flex: none; margin-left: auto; font-size: var(--fs-xs); font-weight: 600; color: var(--brand); }
    .mw-room { display: grid; gap: var(--space-4); align-content: start; }
    .mw-floor { flex: 1; padding: var(--space-5); border: 1px solid var(--border); border-radius: var(--radius); overflow-y: auto; }
    .mw-plan { position: relative; min-height: 100%; }
    .mw-plan > .mw-scr { position: absolute; aspect-ratio: auto; }
    .mw-plan > .mw-scr[hidden], .mw-scr.small > .mw-style { display: none; }
    .mw-fixed { opacity: 0.55; }
    .mw-scr { position: relative; aspect-ratio: var(--w); border-radius: var(--radius-sm); overflow: hidden; background: #000; }
    button.mw-scr { display: block; width: 100%; padding: 0; border: 0; font: inherit; color: inherit; text-align: center; cursor: pointer; overflow: visible; }
    button.mw-scr > :is(.mw-bg, .mw-look) { border-radius: inherit; overflow: hidden; }
    .mw-scr:is(.mw-pickable, :has(> .mw-style)):hover { outline: 1px solid var(--text-3); outline-offset: 2px; }   /* as Room's */
    .mw-scr.mw-pickable.sel, .mw-scr.mw-pickable.sel:hover { outline: 2px solid var(--text); outline-offset: 2px; }
    .mw-style { position: absolute; right: 8px; bottom: 8px; z-index: 3; height: 24px; padding: 0 10px; border: 1px solid rgba(255,255,255,0.35); border-radius: 5px; background: rgba(0,0,0,0.8); color: #fff; font: inherit; font-size: var(--fs-xs, 11px); cursor: pointer; }
    .mw-scr:hover > .mw-style { border-color: #fff; }
    .mw-scr > .mw-style:hover { background: #fff; color: #000; }
    .mw-scr:has(> .mw-style) > .mw-tag { max-width: calc(100% - 90px); box-sizing: border-box; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mw-tick { position: absolute; left: 8px; bottom: 8px; z-index: 3; width: 20px; height: 20px; display: grid; place-items: center; box-sizing: border-box; border: 2px solid #fff; border-radius: 5px; background: rgba(0,0,0,0.6); color: #fff; font-size: 13px; font-weight: 700; line-height: 1; pointer-events: none; }
    .mw-pickable .mw-tag { left: 34px; bottom: 8px; }
    .mw-scr.only, .mw-scr.only:has(> .mw-style):hover { outline: 2px solid var(--brand); outline-offset: 2px; }   /* its own background is being chosen */
    .mw-pickable:not(.sel):hover .mw-tick { background: rgba(255,255,255,0.3); }
    .mw-pickable.sel .mw-tick { background: var(--brand); border-color: var(--brand); }
    .mw-pickable.sel:hover .mw-tick { background: var(--brand-hover); border-color: #fff; }
    .mw-kept { background: repeating-linear-gradient(45deg, #0d0d0f 0 12px, #121215 12px 24px); display: grid; place-items: center; }
    button.mw-kept { display: grid; }
    .mw-kept-text { color: var(--text-3); font-size: var(--fs-sm); }
    .mw-bg { position: absolute; inset: 0; }
    .mw-bg:has(> .mw-bg) { overflow: hidden; }   /* one screen's part of a canvas's picture */
    .mw-bg > * { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
    .mw-look { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
    .mw-look.is-alpha { background: none; }
    .mw-tag { position: absolute; left: 8px; bottom: 8px; z-index: 2; font-size: var(--fs-xs, 11px); padding: 2px 6px; border-radius: 4px; background: rgba(0,0,0,0.6); color: #fff; pointer-events: none; }
    .mw-warn { position: absolute; left: 6px; right: 6px; top: 6px; z-index: 2; font-size: var(--fs-xs, 11px); padding: 3px 8px; border-radius: 4px; background: rgba(0,0,0,0.78); color: #fff; border: 1px solid rgba(255,255,255,0.35); }
    .mw-prev > .mw-lights { position: absolute; left: 20px; bottom: 10px; z-index: 3; }
    .mw-lights { display: flex; align-items: center; gap: var(--space-2); }
    .mw-lights .mw-swatch { width: 54px; height: 18px; }
  `;
  document.head.appendChild(style);

  window.KairoMoodWindow = { open, close, leave, isOpen: () => !!w, redraw: () => { if (w) draw(); }, followService };
})();
