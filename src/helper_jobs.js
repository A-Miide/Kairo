// KAIRO — the helper's jobs. Each is a written path through what the app already does: the same functions the buttons run, so what
// it makes is saved, listed and undone like anything made by hand. A job asks for what is missing with buttons, then does it.
// Nothing goes on a screen until the person presses the button that says so. `ui` is the panel (helper.js):
// say(text), card(...parts), row(...buttons), button(label, fn, class), working(text) → done(), leave() (closes the panel).
(function () {
  'use strict';
  const H = () => window.KairoHelperLogic, ML = () => window.KairoMoodLogic, MC = () => window.KairoMoodColors;
  const { el } = window.KairoUI;

  // ── A mood ──
  const moods = () => window.KairoShow.moodCtx();
  // The screens a mood can set, as the request is read against them.
  function screens() {
    const c = moods(), type = new Map(allConfiguredOutputs().map((o) => [o.id, o.type]));
    return ML().targets(c.room(), c.across()).map((sc) => ({ id: sc.id, name: sc.name, type: type.get(sc.id) || 'display', target: sc }));
  }
  const folder = '/api/media/folders/kairo/file/';
  const backgrounds = () => Object.entries(MC().WEARS).map(([name, tint]) => ({ kind: 'file', src: `${folder}${name}.mp4`, name, tint, family: (H().familyOf(tint[0]) || {}).id }));

  function mood(ui, asked) {
    const all = screens();
    if (!all.length) {
      ui.say('A mood goes on your screens, and there are none yet.');
      ui.card(ui.row(ui.button('Add a screen', () => { ui.leave(); window.KairoShow.openAddScreen(); }, 'primary')));
      return;
    }
    if (asked.screens.length || all.length === 1) { background(ui, asked, asked.screens.length ? all.filter((s) => asked.screens.includes(s.id)) : all); return; }
    ui.say('Which screens?');
    const on = new Set(all.map((s) => s.id));
    const next = ui.button('Next', () => background(ui, asked, all.filter((s) => on.has(s.id))), 'primary');
    const ticks = all.map((s) => {
      const b = ui.button(s.name, () => { if (!on.delete(s.id)) on.add(s.id); paint(); }, 'kh-tick');
      const paint = () => { b.setAttribute('aria-pressed', String(on.has(s.id))); next.disabled = !on.size; };
      paint();
      return b;
    });
    ui.card(ui.row(...ticks), ui.row(next));
    ui.expect((t) => { const ids = H().screensIn(t, all); if (ids.length) background(ui, asked, all.filter((s) => ids.includes(s.id))); return !!ids.length; });
  }

  function background(ui, asked, on, use = (b) => makeMood(ui, asked, on, b)) {
    const list = backgrounds(), mine = asked.colour ? list.filter((b) => b.family === asked.colour) : [];
    if (mine.length === 1) { use(mine[0]); return; }
    // One of each colour when none was named.
    const shown = mine.length ? mine : H().COLOURS.map((c) => list.find((b) => b.family === c.id)).filter(Boolean);
    ui.say('Which background?');
    ui.card(ui.tiles(shown.slice(0, 6).map((b) => ({ name: b.name, picture: MC().stillImg(b.src, b.tint), pick: () => use(b) }))),
      ui.row(ui.button('Choose from my media', () => { const c = moods(); c.openMediaPicker([], use); })));
    ui.expect((t) => { const c = H().colourIn(t); if (c) background(ui, { ...asked, colour: c.id }, on, use); return !!c; });
  }
  // The look to dim to: one of the church's own whose name says so.
  const dimLook = () => (window.KairoLighting?.config?.()?.scenes || []).find((s) => /\b(dim|low|soft|half)/i.test(s.name || '')) || null;
  function lightsLine(asked, set, state) {
    if (!state.setUp) return asked.dim ? 'No lights are set up, so none were dimmed.' : '';
    if (set.light) return `Lights: ${dimLook().name}.`;
    if (asked.dim) return 'There is no dim look yet. Make one in Lights, then choose it in the mood.';
    return set.colors ? (state.follows ? 'The lights take its colour.' : 'No light takes a mood’s colours yet.') : '';
  }
  // A mood that exists is given a background, its colours, the lights and the screens it is for.
  function dress(id, asked, on, picked) {
    const c = moods();
    window.KairoBackgroundDownloads?.want(picked.src);
    const { media, colors } = MC().forMood({ kind: picked.kind, src: picked.src, name: picked.name, ...(picked.tint && { tint: picked.tint }) }, null);
    const lights = c.lightsState(), look = asked.dim && lights.setUp && dimLook();
    const colour = H().COLOURS.find((x) => x.id === asked.colour), named = asked.name || (colour ? colour.name : String(picked.name).slice(0, 40));
    const set = { name: named, colors, ...(lights.setUp && (colors || look) && { lightsTake: true }), ...(look && { light: look.id }) };
    const list = ML().targets(c.room(), c.across()), ids = new Set(on.map((s) => s.id));
    const whole = Object.assign({}, c.mood(id), set);
    Object.assign(whole, ML().setEveryMedia(whole, media));
    const { id: _id, ...change } = Object.assign(whole, ML().forTicked(whole, list, list.filter((s) => ids.has(s.id)), c.across()) || {});
    c.edit(id, change);
    return { set, lights, named };
  }
  function makeMood(ui, asked, on, picked) {
    const id = moods().newMood();
    if (!id) return;   // no room for more: newMood has said so
    const { set, lights, named } = dress(id, asked, on, picked);
    ui.say(`Made “${named}”. It isn’t on yet.`);
    const pic = el('span', 'kh-pic kh-wide');
    const still = picked.tint ? MC().stillImg(picked.src, picked.tint) : Object.assign(el('img'), { alt: '', src: picked.kind === 'file' ? window.KairoVideoCopies.still(picked.src) : picked.src });
    pic.append(still);
    const turn = ui.button('Turn on', () => {
      const now = moods();
      if (!now.mood(id)) { gone(); return; }
      if (now.running(id)) now.takeDown(); else now.fire(now.mood(id));
      paint();
    }, 'primary');
    const paint = () => { turn.textContent = moods().running(id) ? 'Turn off' : 'Turn on'; };
    const card = ui.card(pic, el('p', 'kh-note', [`On ${on.map((s) => s.name).join(', ')}.`, lightsLine(asked, set, lights)].filter(Boolean).join(' ')),
      ui.row(turn, ui.button('Change it', () => { ui.leave(); window.KairoShow.openMoods({ mood: id }); }), ui.button('Undo', () => { moods().deleteMood(id); gone(); })));
    const gone = (text = 'Undone: that mood is gone.') => card.replaceChildren(el('p', 'kh-note', text));
    // "make it purple", "on the stream too", "call it Youth night": the mood made again with that changed. One that is on stays on.
    ui.then((text) => {
      const now = moods(), colour = H().colourIn(text), name = H().nameIn(text), more = H().screensIn(text, screens()).filter((x) => !ids.has(x));
      if (!now.mood(id) || !(colour || name || more.length)) return false;
      const wasOn = now.running(id), next = { ...asked, name: name || asked.name, colour: colour ? colour.id : asked.colour, turnOn: wasOn };
      const screensNow = screens().filter((x) => ids.has(x.id) || more.includes(x.id));
      const swap = (v) => { moods().deleteMood(id); gone('Changed below.'); makeMood(ui, next, screensNow, v); };
      if (colour) background(ui, next, screensNow, swap); else swap(picked);
      return true;
    });
    if (asked.turnOn) turn.click();
  }

  // ── Slides from notes ──
  const SERMON_FILE = /\.(docx?|rtf|pdf|txt|md)$/i;
  function slides(ui, asked) {
    if (!asked.notes) {
      ui.say('Attach the notes (Word, PDF or text), or paste them here.');
      ui.card(ui.row(ui.button('Choose a file', () => ui.chooseFile(asked), 'primary')));
      return;
    }
    const outline = window.KairoSermonSlides.readNotes(asked.notes);
    if (!outline) { ui.say('I couldn’t find any text in that.'); return; }
    style(ui, asked, outline, '');
  }
  async function file(ui, f, asked = { colour: null }) {
    if (await window.KairoHelperOrder.file(ui, f, asked)) return;
    if (!SERMON_FILE.test(f.name)) {
      if (window.KairoImport?.importFiles([f])) { ui.say(`${f.name} is open in the import window.`); ui.leave(); } else ui.say(`Kairo can’t read ${f.name}. Pictures, Word, PDF, PowerPoint and text files work.`);
      return;
    }
    const done = ui.working(`Reading ${f.name}…`);
    let outline = null, why = 'it has no text Kairo can read';
    try { outline = /\.(docx?|rtf|pdf)$/i.test(f.name) ? await readSermonFile(f) : window.KairoSermonSlides.readNotes(await f.text()); }
    catch (err) { why = (err && err.message) || String(err); }
    done();
    if (!outline) { ui.say(`I couldn’t make slides from ${f.name}: ${why.replace(/\.$/, '')}.`); return; }
    style(ui, asked, outline, f.name.replace(/\.[^.]+$/, ''));
  }
  // Which style: the sermon's own title slide in each. The colour asked for comes first, else the style used last.
  function style(ui, asked, outline, title) {
    const S = window.KairoSermonSlides, last = S.lastChoice();
    const family = (d) => { const k = S.kitById(d.kit); return [k.bg2, k.bg, k.accent].map((x) => (H().familyOf(x) || {}).id); };
    const fits = asked.colour ? S.DESIGNS.filter((d) => family(d).slice(0, 2).includes(asked.colour)) : [];
    const order = [...new Set([...fits, ...S.DESIGNS.filter((d) => d.kit === last.kit), ...S.DESIGNS])];
    const pages = 6;
    let at = 0;
    ui.say('Which style?');
    const host = el('div'), more = ui.button('More styles', () => { at = at + pages < order.length ? at + pages : 0; draw(); });
    const mine = ui.button('Same as last time', () => deck(ui, outline, last, title));
    function draw() {
      const list = order.slice(at, at + pages);
      host.replaceChildren(ui.tiles(list.map((d) => ({ name: S.kitById(d.kit).name, picture: titleSlide(outline, d), pick: () => deck(ui, outline, d, title) }))));
    }
    draw();
    ui.card(host, ui.row(more, mine));
    ui.expect((t) => { const c = H().colourIn(t); if (c) style(ui, { ...asked, colour: c.id }, outline, title); return !!c; });
  }
  function titleSlide(outline, d) {
    const S = window.KairoSermonSlides, host = el('span', 'kh-slide'), b = S.newDeck(outline, d).blocks[0];
    if (b) {
      new Set(b.layers.map((l) => l.font && l.font.family).filter(Boolean)).forEach((f) => loadGoogleFont(f));
      requestAnimationFrame(() => window.KairoService.paintLookLayers(host, { layers: b.layers }, {}, {}));
    }
    return host;
  }
  function deck(ui, outline, choice, title) {
    const item = sermonDeckItem(outline, choice, title), into = service;
    commitItem(into, item, true);
    const n = item.blocks.length;
    ui.say(`Made ${n} ${n === 1 ? 'slide' : 'slides'}: “${item.title}”, in ${into.name}.`);
    const undo = inPlaylist(ui, item, into, titleSlide(outline, choice));
    ui.then((text) => {
      const c = H().colourIn(text);
      if (!into.items.some((x) => x.id === item.id) || !(/\b(?:style|design|look)\b/i.test(text) || (c && /\b(?:it|them|slides|instead)\b/i.test(text) && !/\b(?:text|words|background|font|title)\b/i.test(text)))) return false;
      undo('Changed below.');
      style(ui, { colour: c && c.id }, outline, title);
      return true;
    });
  }

  // What was put in a playlist: open it, or take it out again.
  function inPlaylist(ui, item, into, picture) {
    const here = () => { if (service.id !== into.id) switchPlaylist(into.id); };
    const pic = picture && el('span', 'kh-pic kh-wide');
    if (pic) pic.append(picture);
    const card = ui.card(...(pic ? [pic] : []), ui.row(
      ui.button('Open it', () => { ui.leave(); here(); focusInStack(item.id); }, 'primary'),
      ui.button('Undo', () => takeOut())));
    const takeOut = (text = `Undone: “${item.title}” is out of the playlist.`) => { here(); removeItems([item.id], { alsoDefault: true }); card.replaceChildren(el('p', 'kh-note', text)); };
    return takeOut;
  }

  // ── A projector or TV ──
  function display(ui) {
    const plugged = screensInOrder().filter((s) => !s.isPrimary), outs = displayOutputs().filter((d) => d.kind !== 'monitor');
    const settings$ = () => ui.button('Open Outputs', () => { ui.leave(); openOutputsSettings(); });
    if (!plugged.length) {
      ui.say('No second screen is plugged in. Connect the projector or TV with its cable and switch it on.');
      ui.card(ui.row(ui.button('Look again', () => display(ui), 'primary'), settings$()));
      return;
    }
    const out = outs[0];
    ui.say(`Which screen should ${out.name} go to? It shows there at once.`);
    ui.card(ui.row(...plugged.map((s) => { const has = outputOnScreen(s); return ui.button(screenName(s) + (has && has.id !== out.id ? ` (now ${has.name})` : ''), () => sendTo(ui, out, s), plugged.length === 1 ? 'primary' : ''); })),
      ui.row(ui.button('Number the screens', () => identifyAllScreens()), settings$()));
  }
  function sendTo(ui, out, s) {
    const was = outputScreenMap()[out.id] || null;
    putOutputOnScreen(out.id, s);
    outputsChanged();
    ui.say(`${out.name} is on ${screenName(s)}.`);
    const card = ui.card(ui.row(ui.button('Undo', () => {
      putOutputOnScreen(out.id, was && liveScreenFor(was, out.id));
      outputsChanged();
      card.replaceChildren(el('p', 'kh-note', was ? 'Back on the screen it had.' : `${out.name} is off.`));
    })));
  }

  // ── A song or a verse for the playlist ──
  function add(ui, asked) { return asked.verse ? verse(ui, asked.query) : song(ui, asked.query); }
  // A passage as something for the playlist; null when there is no such place, undefined when it couldn't be looked up.
  async function passage(query) {
    try {
      const d = await fetchWithTimeout(`${SERVER}/api/search/lookup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, limit: 40 }) }, 8000).then(kairoReply);
      return d.reference && (d.results || []).length ? window.KairoServiceLogic.scriptureItem(d.results, uid, null) : null;
    } catch (err) { kairoLogFailure('helper-lookup')(err); return undefined; }
  }
  async function verse(ui, query) {
    const done = ui.working(`Looking up ${query}…`), item = await passage(query);
    done();
    if (item === undefined) { ui.say('Kairo couldn’t look that up just now. Try again.'); return; }
    if (!item) { ui.say(`I couldn’t find ${query} in the Bible. Check the reference, like John 3:16.`); return; }
    const into = service;
    commitItem(into, item, true);
    ui.say(`${item.title} is in ${into.name}.`);
    inPlaylist(ui, item, into);
  }
  async function song(ui, query) {
    const own = surelyMeant(uniqueHymns(searchHymns(query)), query).slice(0, 4);
    const choice = (h, put) => ui.button(h.author ? `${h.title} · ${h.author}` : h.title, async () => {
      const into = service, done = ui.working(`Adding ${h.title}…`);
      let item = null;
      try { item = await put(); } catch (err) { kairoLogFailure('helper-add-song')(err); }
      done();
      if (!item) { ui.say(`${h.title} couldn’t be added. Try again.`); return; }
      ui.say(`${item.title} is in ${into.name}.`);
      inPlaylist(ui, item, into);
    });
    let found = own.map((h) => choice(h, () => addHymnToPlaylist(h)));
    if (!found.length && settings.songLookupOnline !== false) {
      const done = ui.working(`Looking for “${query}”…`);
      found = (await packSongsFor(query)).slice(0, 4).map((h) => choice(h, () => addFoundSong(h.title, h.author, h.lyrics, false, h.id)));
      done();
    }
    if (!found.length) {
      ui.say(`I couldn’t find “${query}”. Try a line from the song.`);
      ui.card(ui.row(ui.button('Open Songs', () => { ui.leave(); showCenterView('songs'); }, 'primary')));
      return;
    }
    ui.say(found.length === 1 ? 'Is it this one?' : 'Which one?');
    ui.card(ui.row(...found));
  }

  const order = (ui, asked) => window.KairoHelperOrder.job(ui, asked);
  window.KairoHelperJobs = { screens, file, backgrounds, dress, lightsLine, passage, style, run: { mood, moods: (ui, asked) => window.KairoHelperMoods.job(ui, asked), slides, display, add, order } };
})();
