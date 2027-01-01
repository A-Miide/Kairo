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

  let w = null;   // open: { ctx, pick: { part } or { mood }, only: the one screen whose background is being chosen, or null, root, making }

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
      ctx: w.ctx, part: seg ? seg.name : '', name: seg ? seg.name : ML().newName(w.ctx.columns()), targets: targets(), screenBox, lights: lightsSection,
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
  // The mood on the screens now, whoever put it up (a part's own has no switch in the lists), and the one button that turns it off.
  // The order of service's moods go off with it, or the next part would put another up.
  function upRow() {
    const { el, button } = w.ctx, c = w.ctx.columns().find(x => w.ctx.running(x.id));
    if (!c) return null;
    const row = el('div', 'mw-up'), text = el('div', 'mw-up-text');
    text.append(el('span', 'ss-dim', 'On the screens now'), el('span', 'mw-up-name', c.name));
    row.append(text, button('Turn off', 'modal-btn secondary set-btn', () => { w.ctx.setServiceMoods(false); draw(); }, 'Every screen goes back to what it had before. Parts stop putting moods up until you turn them on again'));
    return row;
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
      const about = [time.length, !r.moodId ? 'No mood yet' : r.sameAs ? `Same as ${r.sameAs}` : whatIsSet(w.ctx.mood(r.moodId))].filter(Boolean).join(' · ');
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
    const up = upRow();
    if (up) col.appendChild(up);
    col.append(head, rest, service);
    if (list.length) {
      const on = w.ctx.serviceMoods();
      service.appendChild(window.KairoUI.toggle(on, on ? 'Turn the order of service moods off' : 'Turn the order of service moods on. Any other mood goes off', (v) => { w.ctx.setServiceMoods(v); draw(); }));
      col.appendChild(el('p', 'mw-note mw-service-note', on ? 'Each part puts its mood up as it starts.' : w.ctx.pausedBy() ? `Waiting while ${w.ctx.pausedBy()} is on. Turn it off to carry on.` : 'Off: parts start without changing the screens or lights.'));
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
    const { seg, mood } = current(), c = mood;
    box.appendChild(el('h3', 'mw-part', 'Edit mood'));
    const uses = seg ? usesRows(seg, mood) : [nameRow(mood)];
    if (uses.length) box.appendChild(section(seg ? seg.name : 'Name', ...uses));
    box.append(screensSection(c), coloursSection(c), lightsSection(c), ...w.ctx.soundSections(c, edit));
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
    choices.forEach(c => sel.appendChild(new Option(!mood && !c.value ? 'Choose a mood' : c.label, c.value)));
    sel.value = mood ? mood.id : '';
    sel.addEventListener('change', async () => { await usePicked(seg, mood, choices.find(c => c.value === sel.value)); if (!w) return; prepare(); draw(); });
    const rows = [prop(mood ? 'Mood' : 'Or use', sel)];
    const others = mood ? ML().sharedWith(w.ctx.segments(), seg) : [];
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
    const inMood = includedOf(c, list), one = inMood.find(x => x.id === w.only) || null, rows = [];
    if (!inMood.length) return section('Background', hint('No screen is picked. Pick the ones this mood goes on.'));
    if (inMood.length > 1) {
      const sel = el('select', 'ts-select');
      sel.setAttribute('aria-label', 'Background for');
      sel.append(new Option(inMood.length === list.length ? 'All screens' : `All ${inMood.length} picked`, ''), ...inMood.map(x => new Option(ownPicture(c, x) ? `${x.name} (its own)` : x.name, x.id)));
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
    const mine = ML().pictureOf(c, one);
    rows.push(pickerRow(c, mine === undefined ? ML().everyMedia(c) : mine, one.one ? 'canvas' : 'screen', (v) => ML().withParts(c, [one], { media: v === undefined ? null : v }, across()), mine === undefined));
    if (ownPicture(c, one)) rows.push(button('Use the same as the others', 'ts-field-btn', () => edit(ML().setParts(c, [one], 'every', across())), 'Takes this screen’s own background away'));
    return section('Background', ...rows);
  }
  const ownPicture = (c, sc) => ML().partOf(c, sc, across()) === 'own';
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
    const row = mediaRow(MC().dressed(media, c.colors), backgroundChoices(type, true), take, Object.assign({ shared }, emptyText(type, true)));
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
      w.root.querySelector('.mw-prev')?.replaceWith(preview());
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
    const { el, button } = w.ctx, box = el('div', 'mw-empty');
    box.append(el('h3', 'mw-part', seg ? `No mood for ${seg.name} yet` : 'No moods yet'),
      el('p', 'mw-note', seg ? 'The screens and lights stay as they are when this part starts.' : 'A mood sets the background and colours on your screens, and the lights if you have them.'),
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
    const col = el('div', 'mw-prev');
    const { seg, mood } = current(), c = mood;
    const head = el('div', 'mw-prev-head');
    head.appendChild(el('h3', 'mw-part', seg ? seg.name : c.name));
    const list = targets(), n = includedOf(c, list).length;
    if (list.length > 1) head.appendChild(el('span', 'mw-count', n === list.length ? 'On all screens' : n ? `On ${n} of ${list.length} screens` : 'On no screens'));
    if (w.ctx.slide()) head.appendChild(window.KairoUI.segmented([['scripture', 'Scripture'], ['slide', 'Slide']], w.sample || 'scripture', (k) => { w.sample = k; draw(); }, 'Preview'));
    // The mood that is up now (a part running) waits for Save before the screens and lights change.
    if (w.ctx.running(c.id)) head.appendChild(window.KairoLiveEdit.saveButton('mood'));
    if (list.length > 1) {
      const all = n === list.length;
      head.appendChild(w.ctx.button(all ? 'Pick none' : 'Pick all', 'modal-btn secondary', () => putOn(c, all ? list : list.filter(x => ML().partOf(c, x, across()) === 'leave'), !all), all ? 'Take this mood off every screen, then pick the ones you want' : 'Put this mood on every screen'));
    }
    col.appendChild(head);
    col.dataset.scroll = 'room';
    const room = el('div', 'mw-room mw-floor');
    if (!list.length) room.appendChild(el('p', 'setting-hint', 'No screens yet. Add them under Room.'));
    list.forEach(sc => room.appendChild(screenBox(c, sc)));
    col.appendChild(room);
    if (w.ctx.lightsState().setUp) col.appendChild(lightStrip(c));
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
  const tickOf = (c, sc) => {
    if (targets().length < 2) return null;
    const on = ML().partOf(c, sc, across()) !== 'leave';
    return { on, only: w.only === sc.id, toggle: () => putOn(c, [sc], !on), was: { screens: c.screens, canvases: c.canvases }, edit: sc.one ? null : () => w.ctx.styleScreen(sc.id), title: on ? `Leave ${sc.name} out of this mood` : `Put this mood on ${sc.name}` };
  };
  function screenBox(c, sc, pick = tickOf(c, sc), again = draw) {
    const { el } = w.ctx;
    const size = sc.one ? { w: sc.one.width, h: sc.one.height } : w.ctx.sizeOf(sc);
    // A double-click is for the screen itself: the mood is as it was before its first click.
    const click = (e) => {
      if (!pick.edit || e.detail < 2) { if (pick.edit) w.was = pick.was; pick.toggle(); return; }
      if (w.was) edit(w.was);
      w.was = null;
      pick.edit();
    };
    const box = pick ? w.ctx.button('', 'mw-scr mw-pickable' + (pick.on ? ' sel' : '') + (pick.only ? ' only' : ''), click, pick.title) : el('div', 'mw-scr');
    if (pick) { box.setAttribute('aria-pressed', String(pick.on)); box.appendChild(el('span', 'mw-tick', pick.on ? '\u2713' : '')); }
    box.style.setProperty('--w', String(size.w / size.h));
    const media = backgroundOf(c, sc), up = (sc.shows || {}).layers || {};
    const slide = w.sample === 'slide' && up.slide !== false ? w.ctx.slide() : null, way = slide && !slide.image && media !== undefined ? S().SLIDE_WAYS.find(x => x.id === S().wayFor(w.ctx.wordsOf(sc))) : null;
    box.appendChild(el('span', 'mw-tag', sc.name + (way ? ` · ${way.name}` : '')));
    if (media === undefined) { box.classList.add('mw-kept'); box.appendChild(el('span', 'mw-kept-text', 'Stays as it is')); return box; }
    const tint = media ? MC().tintOf(media, c.colors) : null;
    const over = MC().overOf(media, c.colors, again);
    const W = window.KAIRO_DESIGN_W || 1920, H = window.KAIRO_DESIGN_H || 1080;
    const as = way && (media ? way.id : way.id !== 'screen' && 'full');   // with nothing behind it, its own background too
    const drawn = as ? S().slideOver(slide, as, w.ctx.wordsOf(sc), w.ctx.plainTheme(sc, null, true), over, W, H) : null;
    const look = drawn ? drawn.look : slide && !slide.image ? S().styleLook(slide.look || w.ctx.plainTheme(sc), w.ctx.wordsOf(sc), W, H, true, false, slide.style) : w.ctx.themeOf(sc, over, !!media);
    const isBg = (l) => l.type === 'background';
    const layer = (keep) => {
      const host = el('div', 'mw-look');
      if (slide && !slide.image) { host._style = drawn ? drawn.style : slide.style; host._said = Object.assign({}, slide, drawn && { verseText: drawn.verse }); }
      host._look = look ? Object.assign({}, look, sc.one && !look.canvasSize ? { canvasSize: { w: size.w, h: size.h } } : {}, { layers: (look.layers || []).filter(keep) }) : null;
      return host;
    };
    const holder = media ? mediaLayer(media, tint) : null;
    const whole = !!slide && !slide.image, wordsUp = up.bible !== false || up.slide !== false;
    if (holder || !whole) box.appendChild(holder || layer(isBg));
    if (slide && slide.image) { const i = el('img', 'mw-slide'); i.src = typeof authedMediaUrl === 'function' ? authedMediaUrl(slide.image.src) : slide.image.src; i.alt = ''; i.style.objectFit = slide.image.fit || 'contain'; box.appendChild(i); }
    else if (wordsUp) box.appendChild(layer(l => whole || !isBg(l)));
    const warn = el('div', 'mw-warn', 'Words may be hard to read on this background.');
    warn.hidden = true;
    box.appendChild(warn);
    const textColor = (((look || {}).layers || []).find(l => l.type === 'text' && l.binding === 'verse') || {}).color;
    if (holder && wordsUp && !slide) checkReadable(holder, tint, c.colors, textColor, warn);
    const paint = () => {
      const paintLook = window.KairoService && window.KairoService.paintLookLayers;
      box.querySelectorAll('.mw-look').forEach((h) => { if (h._look && h.clientWidth && paintLook) paintLook(h, h._look, h._style || {}, h._said || SAMPLE, { still: true }); });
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
    .mw-or { width: 280px; margin-top: var(--space-4); }
    .mw-list { gap: 0; }
    .mw-back { flex: none; margin-bottom: var(--space-4); }
    .mw-list > .ls-head { margin-bottom: var(--space-4); }
    .mw-list .ls-looks { gap: var(--space-2); }
    .mw-sub { margin-top: var(--space-8); }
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
    .mw-prev { min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: var(--space-3); flex: 1; padding: 3px; overflow-y: auto; }
    .mw-prev-head { display: flex; align-items: center; gap: var(--space-3); min-height: 34px; }
    .mw-prev-head > .modal-btn { flex: none; }
    .mw-count { white-space: nowrap; font-size: var(--fs-sm); color: var(--text-muted); }
    .mw-prev-head > .mw-count, .mw-prev-head > .mw-part:not(:has(+ .mw-count)) { margin-right: auto; }
    .mw-up { display: flex; align-items: center; gap: var(--space-2); margin-bottom: var(--space-6); padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-md, 8px); background: var(--bg-card); }
    .mw-up-text { flex: 1; min-width: 0; display: grid; gap: 2px; }
    .mw-up-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
    .mw-line { display: flex; align-items: center; gap: var(--space-2); }
    .mw-line > .mw-row { flex: 1; min-width: 0; }
    /* A mood and its switch are one row: the outline goes round both. */
    .mw-item { padding-right: 10px; border: 1px solid transparent; border-radius: var(--radius); }
    .mw-item:hover, .mw-item.active { background: var(--bg-hover); }
    .mw-item.active { border-color: var(--border-md); }
    .mw-item > .mw-row, .mw-item > .mw-row:hover { border: 0; background: none; }
    .mw-line > .output-toggle { flex: none; margin-left: auto; }
    .mw-list .mw-service-note { margin: var(--space-2) 0 var(--space-4); line-height: 1.5; font-size: var(--fs-xs); }
    .mw-part { margin: 0; font-size: var(--fs-lg); font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mw-note { margin: 0; font-size: var(--fs-sm); color: var(--text-2); }
    .mw-time { flex: none; margin-left: auto; font-variant-numeric: tabular-nums; }
    .mw-now { flex: none; margin-left: auto; font-size: var(--fs-xs); font-weight: 600; color: var(--brand); }
    .mw-room { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: var(--space-4); align-content: start; }
    .mw-floor { flex: 1; padding: var(--space-5); background: #08080a; border: 1px solid var(--border); border-radius: var(--radius); overflow-y: auto; }   /* as Room's */
    .mw-scr { position: relative; aspect-ratio: var(--w); border-radius: var(--radius-sm); overflow: hidden; background: #000; }
    button.mw-scr { display: block; width: 100%; padding: 0; border: 0; font: inherit; color: inherit; text-align: center; cursor: pointer; overflow: visible; }
    button.mw-scr > :is(.mw-bg, .mw-look) { border-radius: inherit; overflow: hidden; }
    .mw-pickable:hover { outline: 1px solid var(--text-3); outline-offset: 2px; }
    .mw-pickable.sel { outline: 2px solid var(--text); outline-offset: 2px; }
    .mw-tick { position: absolute; left: 8px; bottom: 8px; z-index: 3; width: 20px; height: 20px; display: grid; place-items: center; box-sizing: border-box; border: 2px solid #fff; border-radius: 5px; background: rgba(0,0,0,0.6); color: #fff; font-size: 13px; font-weight: 700; line-height: 1; pointer-events: none; }
    .mw-pickable .mw-tag { left: 34px; bottom: 8px; }
    .mw-pickable.only { outline-color: var(--brand); }   /* its own background is being chosen */
    .mw-pickable.sel .mw-tick { background: var(--brand); border-color: var(--brand); }
    .mw-kept { background: repeating-linear-gradient(45deg, #0d0d0f 0 12px, #121215 12px 24px); display: grid; place-items: center; }
    button.mw-kept { display: grid; }
    .mw-kept-text { color: var(--text-3); font-size: var(--fs-sm); }
    .mw-bg { position: absolute; inset: 0; }
    .mw-bg > * { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
    .mw-look { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
    .mw-look.is-alpha { background: none; }
    .mw-slide { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
    .mw-tag { position: absolute; left: 6px; bottom: 6px; z-index: 2; font-size: var(--fs-xs, 11px); padding: 2px 6px; border-radius: 4px; background: rgba(0,0,0,0.6); color: #fff; pointer-events: none; }
    .mw-warn { position: absolute; left: 6px; right: 6px; top: 6px; z-index: 2; font-size: var(--fs-xs, 11px); padding: 3px 8px; border-radius: 4px; background: rgba(0,0,0,0.78); color: #fff; border: 1px solid rgba(255,255,255,0.35); }
    .mw-lights { display: flex; align-items: center; gap: var(--space-2); }
    .mw-lights .mw-swatch { width: 54px; height: 18px; }
  `;
  document.head.appendChild(style);

  window.KairoMoodWindow = { open, close, leave, isOpen: () => !!w, redraw: () => { if (w) draw(); }, followService };
})();
