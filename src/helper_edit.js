// KAIRO — the helper's fine edits (helper_edit_logic.js reads them): text size, font, colour, gradients, background and the rest, on
// the Bible's theme, a deck, a song, one slide, or whatever is open in Theme Studio. Saved the way the editors save. What is on a
// screen now stays as it is there until "Show on screens" (live_edit.js). It asks where, or which colour, when that wasn't said.
(function () {
  'use strict';
  const L = window.KairoHelperEditLogic, { el } = window.KairoUI;
  const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const S = () => window.KairoService;
  const QUICK = ['white', 'black', 'gold', 'orange', 'red', 'pink', 'purple', 'blue', 'teal', 'green'];
  const undo = [];    // { place, was, held, card }: newest last
  let last = null;    // { edit, place }: what "a bit bigger" is about
  let card = null;    // the newest edit's card; an older one folds to a line

  const studioOpen = () => { const m = document.getElementById('looks-modal'); return !!m && !m.classList.contains('hidden') && !!activeLook; };
  // Kairo's own fonts, and any a theme here already uses.
  const fonts = () => [...new Set([...FONTS.map((f) => f.value), ...looks.flatMap((l) => (l.layers || []).map((x) => x.font && x.font.family))])].filter((f) => f && f !== 'system-ui');

  const lookOf = (place) => looks.find((l) => l.id === place.ids[0]) || null;
  const held = (place) => place.scopes.some((x) => window.KairoLiveEdit.has(x));
  const send = (place) => place.scopes.forEach((x) => window.KairoLiveEdit.commit(x));

  // ── Where an edit can go ──
  const slideWords = (n) => (n === 1 ? '1 slide' : `${n} slides`);
  // The themes Bible verses show in: usually one; more when screens have their own.
  function biblePlaces() {
    const by = new Map();
    themeScreens().forEach((o) => { const id = outputThemeMap()[o.id]; if (id) by.set(id, [...(by.get(id) || []), o.name]); });
    if (!by.size && primaryOutputLook()) by.set(primaryOutputLook().id, []);
    const list = [...by].filter(([id]) => looks.some((l) => l.id === id)), place = (ids, name, label) => ({ kind: 'look', ids, scopes: ids.map((id) => `theme:${id}`), name, label });
    if (list.length < 2) return list.map(([id]) => place([id], 'the Bible verses', 'Bible verses'));
    return [place(list.map(([id]) => id), 'the Bible verses', 'Bible verses on every screen'), ...list.map(([id, names]) => place([id], `the Bible verses on ${names.join(', ')}`, `Bible verses on ${names.join(', ')}`))];
  }
  const editable = (it) => it && (it.type === 'slides' || it.type === 'song') && slidesFor(it).length;
  const itemPlace = (it) => ({ kind: 'item', id: it.id, scopes: [`slide:${it.id}`], name: `“${it.title}”`, label: `${it.title} (${slideWords(slidesFor(it).length)})`, only: null });
  function itemPlaces(type) {
    const open = findItem(activeItemId), fits = (it) => editable(it) && (!type || it.type === type);
    return fits(open) ? [itemPlace(open)] : service.items.filter(fits).slice(0, 8).map(itemPlace);
  }
  // One slide of an item: the number said, the ones picked, or the one on the screens.
  function narrowed(place, edit) {
    if (place.kind !== 'item' || (!edit.one && !edit.slide)) return place;
    const n = slidesFor(findItem(place.id)).length, live = String(S().liveSlideKey() || '');
    const only = edit.slide ? [edit.slide - 1] : place.id === activeItemId && selectedSlideIndices.size ? [...selectedSlideIndices] : live.startsWith(`${place.id}:`) ? [Number(live.slice(place.id.length + 1))] : [];
    const ok = only.filter((i) => i >= 0 && i < n);
    return ok.length ? { ...place, only: ok, name: ok.length === 1 ? `slide ${ok[0] + 1} of ${place.name}` : `${ok.length} slides of ${place.name}` } : null;
  }

  function where(ui, edit, go) {
    if (studioOpen()) { go({ kind: 'studio', id: activeLook.id, scopes: [tsMode === 'item' && tsItemCtx ? `slide:${tsItemCtx.item.id}` : `theme:${activeLook.id}`], name: 'this design' }); return; }
    const pick = (place) => {
      const p = narrowed(place, edit);
      if (p) { go(p); return; }
      ui.say('Which slide?');
      ui.card(ui.row(...slidesFor(findItem(place.id)).slice(0, 24).map((_, i) => ui.button(String(i + 1), () => go(narrowed(place, { slide: i + 1 }))))));
      ui.expect((t) => { const n = Number((/\d+/.exec(t) || [])[0]), q = n && narrowed(place, { slide: n }); if (q) go(q); return !!q; });
    };
    const still = last && last.place.kind !== 'studio' && !edit.where && (last.place.kind === 'look' ? lookOf(last.place) : !!findItem(last.place.id));
    if (still) { pick(edit.one || edit.slide ? { ...last.place, only: null, name: last.place.kind === 'item' ? `“${findItem(last.place.id).title}”` : last.place.name } : last.place); return; }
    const bible = biblePlaces();
    const list = edit.one || edit.slide ? itemPlaces(edit.where === 'song' ? 'song' : null) : edit.where === 'bible' ? bible : edit.where ? itemPlaces(edit.where === 'song' ? 'song' : 'slides') : null;
    if (list && list.length === 1) { pick(list[0]); return; }
    if (list && !list.length) { ui.say(edit.where === 'song' ? 'There’s no song in this playlist yet. Add one first.' : 'There are no slides in this playlist yet.'); return; }
    const open = findItem(activeItemId);
    const options = list || [...bible, ...(editable(open) ? [itemPlace(open)] : [])];
    const buttons = options.map((p) => ui.button(p.label, () => pick(p)));
    const more = (label, type) => { const l = itemPlaces(type); if (l.length && !editable(open)) buttons.push(ui.button(label, () => { if (l.length === 1) { pick(l[0]); return; } ui.say('Which one?'); ui.card(ui.row(...l.map((p) => ui.button(p.label, () => pick(p))))); })); };
    if (!list) { more('A set of slides', 'slides'); more('A song', 'song'); }
    if (buttons.length === 1) { pick(options[0] || itemPlaces()[0]); return; }
    ui.say(list ? 'Which one?' : 'Where?');
    ui.card(ui.row(...buttons));
    ui.expect((t) => { const place = placeIn(t); if (!place || list) return false; where(ui, { ...edit, where: place }, go); return true; });
  }
  // "the lyrics", "on every screen": where an answer says the edit goes, if it does.
  const placeIn = (t) => { const e = L.understand(`make the ${t} bold`, {}); return (e && e.where) || (/\bscreens?\b/i.test(t) ? 'bible' : null); };

  // ── Reading, changing and putting back ──
  const indices = (place) => { const n = slidesFor(findItem(place.id)).length; return place.only || Array.from({ length: n }, (_, i) => i); };
  // One example of the design: the layers the card's numbers and colours come from.
  function layersOf(place) {
    if (place.kind === 'studio') return activeLook.layers || [];
    if (place.kind === 'look') return (lookOf(place) || {}).layers || [];
    const item = findItem(place.id), at = indices(place).find((i) => !slidesFor(item)[i].image);
    return at == null ? [] : buildSyntheticLook(item, at).layers;
  }
  function changeSlide(item, i, edit) {
    if (slidesFor(item)[i].image) return 0;   // a picture has no words or background of its own
    const look = buildSyntheticLook(item, i), b = item.type === 'slides' ? item.blocks[i] : null, n = L.apply(look.layers, edit);
    if (!n) return 0;
    if (!b || !b.layers) writeSlideStyle(item, i, resolveItemBaseLook(item, i), look);
    else if (S().isThemedScene(item, b)) S().saveThemedScene(item, b, look.layers);
    else if (b.gen) { b.gen.edited = true; b.layers = look.layers; Object.assign(b, window.KairoSermonSlides.syncText(b)); } else window.KairoPPBoxes.applyEditedLayers(b, look.layers);
    return n;
  }
  const keep = (place) => {
    if (place.kind === 'item') { const it = findItem(place.id); return copy({ blocks: it.blocks || null, slideStyles: it.type === 'song' ? it.slideStyles || {} : null }); }
    return copy(place.kind === 'look' ? place.ids.map((id) => looks.find((l) => l.id === id)).filter(Boolean).map(({ id, layers }) => ({ id, layers })) : layersOf(place));
  };
  function saved(place) {
    if (place.kind === 'studio') { activeLayer = null; renderPreview(); renderLayersList(); renderProps(); tsSave(); return; }
    if (place.kind === 'look') { place.ids.forEach((id) => saveLooks(usersOfTheme(id).onScreen ? id : null)); S().refreshThumbnails(); return; }
    S().saveService();
    S().refreshThumbnails();
    S().holdLiveSlideEdit(place.id, place.only && place.only.length === 1 ? place.only[0] : null);
  }
  function putBack(place, was) {
    if (place.kind === 'item') { const it = findItem(place.id); if (!it) return false; if (was.blocks) it.blocks = copy(was.blocks); if (was.slideStyles) it.slideStyles = copy(was.slideStyles); }
    else if (place.kind === 'studio') { if (!studioOpen() || activeLook.id !== place.id) return false; activeLook.layers = copy(was); }
    else { const there = was.filter((w) => looks.some((l) => l.id === w.id)); if (!there.length) return false; there.forEach((w) => { looks.find((l) => l.id === w.id).layers = copy(w.layers); }); }
    saved(place);
    return true;
  }
  function change(place, edit) {
    let n = 0;
    if (place.kind === 'item') { const it = findItem(place.id); indices(place).forEach((i) => { n += changeSlide(it, i, edit); }); } else if (place.kind === 'look') place.ids.forEach((id) => { const l = looks.find((x) => x.id === id); if (l) n += L.apply(l.layers, edit); }); else n = L.apply(layersOf(place), edit);
    if (n) saved(place);
    return n;
  }

  // ── What was done, with the controls to go on ──
  const PART = { reference: 'reference', translation: 'translation', all: 'text' };
  function said(place, edit) {
    const the = `The ${PART[edit.part] || 'text'} on ${place.name}`, layers = layersOf(place);
    const w = L.words(layers, edit.part)[0];
    const lines = { size: () => `${the} is now ${(place.kind === 'item' && indices(place).length > 1) || (place.ids || []).length > 1 ? `${edit.by > 1 ? 'bigger' : edit.to ? edit.to : 'smaller'}` : w.font.size}.`, font: () => `${the} is now in ${edit.to}.`, color: () => `${the} has its new colour.`, align: () => `${the} is ${edit.to === 'center' ? 'centred' : `on the ${edit.to}`}.`,
      case: () => `${the} is ${edit.to === 'uppercase' ? 'in capitals' : 'in normal case'}.`, bold: () => `${the} is ${edit.on ? 'bold' : 'regular'}.`, lines: () => `The lines on ${place.name} are ${edit.by > 0 ? 'further apart' : 'closer'}.` };
    if (lines[edit.what] && w) return lines[edit.what]();
    if (['shadow', 'outline', 'italic'].includes(edit.what)) return edit.on ? `${the} has ${edit.what === 'italic' ? 'italics' : `${edit.what === 'outline' ? 'an' : 'a'} ${edit.what}`} now.` : `The ${edit.what} is off.`;
    return edit.on === 'text' ? `${the} is a gradient now.` : `The background of ${place.name} is changed.`;
  }
  function picture(place) {
    const box = el('span', 'kh-pic kh-wide'), host = el('span', 'kh-slide');
    box.append(host);
    const paint = () => {
      layersOf(place).forEach((l) => { if (l.font && l.font.family) loadGoogleFont(l.font.family); });
      if (place.kind !== 'item') { S().paintLookLayers(host, place.kind === 'studio' ? activeLook : lookOf(place), {}, { verseText: 'For God so loved the world, that he gave his only begotten Son', referenceText: 'John 3:16', translatedText: '' }); return; }
      const item = findItem(place.id), at = indices(place).find((i) => !slidesFor(item)[i].image) || 0, p = slidePicture(item, slidesFor(item)[at], at);
      S().paintLookLayers(host, p.look, p.style, { verseText: p.verseText, referenceText: p.referenceText });
    };
    return { box, paint: () => requestAnimationFrame(() => { if (box.isConnected) paint(); }) };
  }
  function fold(text) { if (card && card.isConnected) card.replaceChildren(el('p', 'kh-note', text)); card = null; }

  function swatch(color, onPick, name) {
    const i = el('input', 'kh-swatch');
    i.type = 'color'; i.value = color; i.title = name; i.setAttribute('aria-label', name);
    i.addEventListener('input', () => onPick(i.value, true));
    i.addEventListener('change', () => onPick(i.value, false));
    return i;
  }
  function quickColours(onPick) {
    const r = el('div', 'kh-row kh-colours');
    r.append(...QUICK.map((n) => { const b = el('button', 'kh-dot'); b.type = 'button'; b.title = n[0].toUpperCase() + n.slice(1); b.setAttribute('aria-label', b.title); b.style.background = L.NAMED[n]; b.addEventListener('click', () => onPick(L.NAMED[n], false)); return b; }));
    return r;
  }
  const family = (hex) => (window.KairoHelperLogic.familyOf(hex) || {}).id || null;
  // Gradient tiles, six at a time.
  function gradientTiles(ui, asked, pick) {
    const list = L.choices(asked, window.KairoGradients || [], family), host = el('div');
    let at = 0;
    const draw = () => host.replaceChildren(ui.tiles(list.slice(at, at + 6).map((g) => { const p = el('span', 'kh-slide'); p.style.background = gradientCss({ angle: g.angle, gradientStops: g.stops, gradientGlows: g.glows }); return { name: g.name, picture: p, pick: () => pick(g) }; })));
    draw();
    return { host, more: list.length > 6 ? ui.button('More gradients', () => { at = at + 6 < list.length ? at + 6 : 0; draw(); }) : null };
  }

  // The controls that fit the edit. `redo(edit)` applies on top, inside the same undo step; `again()` is the card drawn afresh.
  function controls(ui, place, edit, redo) {
    const layers = layersOf(place), w = L.words(layers, edit.part)[0], g = edit.on === 'text' ? w : L.ground(layers);
    if (edit.what === 'size' && w) {
      const by = (n) => redo({ what: 'size', part: edit.part, layerId: edit.layerId, by: n }), size = el('span', 'kh-size', `${w.font.size} px`), minus = ui.button('−', () => by(1 / 1.08)), plus = ui.button('+', () => by(1.08));
      minus.setAttribute('aria-label', 'Smaller'); plus.setAttribute('aria-label', 'Bigger');
      return [ui.row(minus, size, plus)];
    }
    if (edit.what === 'color' || edit.what === 'fill') {
      const now = edit.what === 'fill' ? (g && g.color) : w && w.color, to = (color, choosing) => redo({ ...edit, color }, choosing);
      return [quickColours(to), ui.row(swatch(now || '#ffffff', to, 'Any colour'), el('span', 'kh-note', 'Any colour'), ...shades(ui, edit.what === 'fill' ? 'background' : 'text', redo, edit))];
    }
    if ((edit.what === 'gradient' || edit.what === 'angle' || edit.what === 'shade') && g && (g.fill === 'gradient' || g.colorFill === 'gradient')) {
      const on = edit.on || 'background', stops = L.stopsOf(g), set = (list, choosing) => redo({ what: 'gradient', on, part: edit.part, angle: g.angle, stops: list, colours: edit.colours }, choosing);
      const dots = stops.map((s, i) => swatch(s.color, (c, choosing) => set(stops.map((x, j) => (j === i ? { ...x, color: c } : x)), choosing), `Colour ${i + 1}`));
      const plus = stops.length < 5 ? [ui.button('Add a colour', () => { const list = [...stops.map((s) => s.color), L.shade(stops[stops.length - 1].color, 0.35)]; set(list.map((color, i) => ({ color, pos: Math.round((i / (list.length - 1)) * 100) }))); })] : [];
      const minus = stops.length > 2 ? [ui.button('Remove one', () => { const list = stops.slice(0, -1); set(list.map((s, i) => ({ color: s.color, pos: Math.round((i / (list.length - 1)) * 100) }))); })] : [];
      const turn = ui.button('Turn it', () => redo({ what: 'angle', on, part: edit.part, to: ((Number(g.angle) || 0) + 45) % 360 }));
      const t = gradientTiles(ui, edit.colours || [], (p) => redo({ what: 'gradient', on, part: edit.part, stops: p.stops, angle: p.angle, glows: p.glows, colours: edit.colours }));
      return [ui.row(...dots, ...plus, ...minus), ui.row(turn, ...shades(ui, on, redo, edit)), t.host, ...(t.more ? [ui.row(t.more)] : [])];
    }
    return edit.what === 'font' ? [fontRow(ui, (to) => redo({ ...edit, to }))] : [];
  }
  const shades = (ui, on, redo, edit) => [['Darker', -0.2], ['Lighter', 0.15]].map(([label, by]) => ui.button(label, () => redo({ what: 'shade', on, by, part: edit.part, colours: edit.colours, keepAs: edit.keepAs || edit.what })));
  function fontRow(ui, pick) {
    return ui.row(...FONTS.filter((f) => f.value !== 'system-ui').map((f) => { loadGoogleFont(f.value); const b = ui.button(f.label, () => pick(f.value)); b.style.fontFamily = `"${f.value}"`; return b; }));
  }

  // Applies an edit that has everything it needs, and shows it.
  function carryOut(ui, place, edit) {
    if (place.kind === 'studio' && !edit.part && activeLayer && activeLayer.type === 'text') edit.layerId = activeLayer.id;
    if (edit.on === 'text' && edit.what === 'gradient' && place.kind === 'item' && !(findItem(place.id).blocks || []).some((b) => b.layers)) { ui.say('Words on these slides take one colour, not a gradient.'); finish(ui, place, { ...edit, what: 'color', on: undefined, color: null }); return; }
    const was = keep(place), before = held(place);
    if (!(edit.what === 'size' && !edit.to && !edit.by) && !change(place, edit)) {
      if (edit.what === 'fill' || edit.on === 'background') {
        ui.say(`${place.name[0].toUpperCase()}${place.name.slice(1)} has no background, so what’s behind it shows through. Add one?`);
        ui.card(ui.row(ui.button('Add a background', () => carryOut(ui, place, { ...edit, addGround: true }), 'primary')));
      } else ui.say(edit.part === 'reference' || edit.part === 'translation' ? `There’s no ${edit.part} on ${place.name}.` : `I can’t change the words on ${place.name} from here: they came in as a picture.`);
      return;
    }
    fold('Changed again below.');
    const step = { place, was, held: before };
    undo.push(step); if (undo.length > 30) undo.shift();
    last = { edit, place };
    ui.say(edit.what === 'size' && !edit.to && !edit.by ? 'How big?' : said(place, edit));
    const pic = picture(place), warn = el('div', 'kh-tips'), tips = el('div', 'kh-tips'), tools = el('div', 'kh-tools'), acts = ui.row();
    card = step.card = ui.card(pic.box, warn, tools, acts, tips);
    draw(edit);
    ui.end();
    // `choosing`: the colour picker is open on one of the controls, so they stay as they are.
    function redo(next, choosing) {
      change(place, next);
      const shown = next.keepAs ? { ...edit, what: next.keepAs } : next.what === 'angle' ? { ...edit, what: 'gradient', on: next.on } : next;
      last = { edit: shown, place };
      draw(shown, choosing);
    }
    function draw(now, choosing) {
      const live = held(place);
      const show = live ? [ui.button('Show on screens', () => { send(place); draw(now); }, 'primary')] : [];
      warn.replaceChildren(...unreadable(ui, place, now, redo));
      tips.replaceChildren(...notes(place, now, live).map((t) => el('p', 'kh-note', t)));
      if (!choosing) tools.replaceChildren(...controls(ui, place, now, redo));
      acts.replaceChildren(...show, ui.button('Undo', () => back(ui)), ...also(ui, place, now));
      pic.paint();
    }
  }
  // Words that vanish into their background, with the fix.
  function unreadable(ui, place, edit, redo) {
    const better = L.betterWords(layersOf(place));
    if (!better) return [];
    const fix = ui.button(`Make the words ${better === '#ffffff' ? 'white' : 'dark'}`, () => redo({ what: 'color', color: better, keepAs: edit.what }));
    return [el('p', 'kh-note', 'The words are hard to read on this background.'), ui.row(fix)];
  }
  // What someone would want to know.
  function notes(place, edit, live) {
    const shrinks = edit.what === 'size' && (edit.by > 1 || edit.to > 80) && L.words(layersOf(place), edit.part).some((l) => l.binding === 'verse');
    const covered = settings.moodUp && place.kind === 'look' && (edit.on === 'background' || edit.what === 'fill');
    return [live && 'Saved. The screens change when you press Show on screens.', covered && 'A mood is on, and its background covers this one until you turn it off.', shrinks && 'Long text still shrinks to fit.'].filter(Boolean);
  }
  function also(ui, place, edit) {
    const text = ['size', 'font', 'color', 'bold', 'case'].includes(edit.what) && (edit.to || edit.by || edit.color || edit.on != null);
    return text && !edit.part && !edit.layerId && L.words(layersOf(place), 'reference').length ? [ui.button('Reference too', () => carryOut(ui, place, { ...edit, part: 'reference', ...(edit.what === 'size' && edit.to ? { to: null, by: 1.25 } : {}) }))] : [];
  }
  function back(ui) {
    const step = undo.pop();
    last = null;
    if (!step) { ui.say('There’s nothing of mine to undo.'); return; }
    const shown = !held(step.place), ok = putBack(step.place, step.was);
    // The screens never had this edit, nor one before it: they are right as they are.
    if (ok && !shown && !step.held) step.place.scopes.forEach((x) => window.KairoLiveEdit.discard(x));
    if (step.card === card) card = null;
    const words = ok ? 'Undone.' : 'That design has gone, so there’s nothing to undo.';
    step.card.replaceChildren(el('p', 'kh-note', words));
    if (ok && held(step.place)) step.card.append(ui.row(ui.button('Show on screens', (e) => { send(step.place); e.target.remove(); }, 'primary')));
  }

  // Asks for what is missing, then does it.
  function finish(ui, place, edit) {
    // An answer to the question, or a change of mind about where.
    const expect = (fn) => ui.expect((t) => { if (fn(t)) return true; const to = placeIn(t); if (to) { last = null; where(ui, { ...edit, where: to }, (p) => finish(ui, p, edit)); } return !!to; });
    const go = (more) => carryOut(ui, place, { ...edit, ...more });
    if (edit.what === 'font' && !edit.to) {
      ui.say(`Which font for ${place.name}?`); ui.card(fontRow(ui, (to) => go({ to })));
      expect((t) => { const f = fonts().find((x) => x.toLowerCase() === t.trim().toLowerCase()); if (f) go({ to: f }); return !!f; });
    } else if ((edit.what === 'color' || edit.what === 'fill') && !edit.color) {
      ui.say(`Which colour for ${place.name}?`);
      const own = swatch('#ffffff', (color, choosing) => { if (!choosing) go({ color }); }, 'Any colour');
      ui.card(quickColours((color) => go({ color })), ui.row(own, el('span', 'kh-note', 'Any colour')));
      expect((t) => { const c = L.colours(t)[0]; if (c) go({ color: c }); return !!c; });
    } else if (edit.what === 'gradient' && !edit.colours.length) {
      ui.say(`Which colours for ${place.name}? Pick one, or tell me, like “navy to purple”.`);
      const t = gradientTiles(ui, [], (p) => go({ stops: p.stops, angle: p.angle, glows: p.glows, colours: [p.stops[0].color] }));
      ui.card(t.host, ui.row(...(t.more ? [t.more] : []), ui.button('My own colours', () => go({ colours: [L.NAMED.blue, L.NAMED.purple] }))));
      expect((x) => { const c = L.colours(x); if (c.length) go({ colours: c }); return !!c.length; });
    } else if (edit.what === 'background') {
      ui.say(`What kind of background for ${place.name}?`);
      const to = (next) => finish(ui, place, { ...edit, ...next });
      ui.card(ui.row(ui.button('Gradient', () => to({ what: 'gradient', on: 'background', colours: [] })), ui.button('One colour', () => to({ what: 'fill', color: null })), ui.button('Picture or video', () => ui.walk('picture background'))));
      expect((x) => { const c = L.colours(x); if (c.length) to(c.length > 1 ? { what: 'gradient', on: 'background', colours: c } : { what: 'fill', color: c[0] }); return !!c.length; });
    } else carryOut(ui, place, edit);
  }

  const read = (text, go) => L.understand(text, { fonts: fonts(), last: go && last ? last.edit : null });
  // "Yellow and bold", "bigger and red": two changes to the same words. Null when it is one, or either still needs asking about.
  function twoIn(text) {
    const parts = text.split(/\s+and\s+/i), whole = (e) => e && ['size', 'color', 'font', 'bold', 'italic', 'case', 'align', 'shadow', 'outline'].includes(e.what) && (e.to || e.by || e.color || e.on != null);
    if (parts.length !== 2) return null;
    const first = L.understand(parts[0], { fonts: fonts() }), second = first && L.understand(parts[1], { fonts: fonts(), last: first });
    return whole(first) && whole(second) && first.what !== second.what && !second.where ? [first, second] : null;
  }
  // Takes a request that is an edit; false when it is something else.
  function take(ui, text) {
    if (/^\s*undo( (that|it|this))?\W*$/i.test(text) && undo.length) { back(ui); return true; }
    const edit = read(text, true);
    if (!edit) return false;
    const [first, second] = twoIn(text) || [edit];
    where(ui, first, (place) => { finish(ui, place, first); if (second) finish(ui, place, second); });
    return true;
  }
  window.KairoHelperEdit = { take, reads: (text) => !!read(text, false), forget: () => { last = null; } };
})();
