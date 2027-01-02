// KAIRO — Style this screen (Screens → Room → a screen, or right-click it): a screen's own look, laid out like Theme Studio.
//
// Left: the screen's layers, front to back, each with an eye to show or hide it: the same rows whatever slide is up, since they go by
// what a layer is (screens_logic.js layerRoles). Middle: the screen, as it will show, with what is on the screen now, or a sample verse or song
// line; click the words to move them. Right: the settings of the layer picked. Changes go to the screen at once and are kept as
// its own (settings.screenStyles, set through the host's `ctx`, show_studio.js styleCtx). A canvas whose screens show one
// picture is styled as one. A mood never changes any of this: moods set the background, colours and lights (mood_window.js). On a
// mood's background a slide is its words only, until its Slide background eye is on.
// The screen is handed over as a mood of one, so the same drawing and colour field serve it.
(function () {
  'use strict';
  const S = () => window.KairoScreens;
  const ML = () => window.KairoMoodLogic;
  // Public-domain samples, only to see the words on the canvas.
  const SAMPLES = {
    bible: { text: 'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.', ref: 'John 3:16' },
    slide: { text: 'Amazing grace, how sweet the sound\nThat saved a wretch like me', ref: '' },   // only with no slides in the playlist
  };
  const FONTS = ['Manrope', 'Inter', 'Montserrat', 'Raleway', 'Open Sans', 'Playfair Display', 'Cormorant Garamond', 'EB Garamond', 'Cinzel', 'Bebas Neue', 'Anton', 'Archivo Black'];
  const WEIGHTS = [[400, 'Regular'], [500, 'Medium'], [600, 'Semibold'], [700, 'Bold'], [800, 'Extra bold']];

  let ed = null;   // the editor that is open: { ctx, id, step, row, screenId, sample, root, blends }: `row` is the layer picked, `step` the settings it opens

  function open(ctx, id, step) {
    if (ed) close();
    const c = ctx.mood(id);
    if (!c) return;
    ed = { ctx, id, step: step || 'background', row: 'background', screenId: null, sample: null, live: ctx.live(), root: null, onKey: null, undo: [] };
    const root = ctx.el('div', 'me');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Style this screen');
    // A click on the shade doesn't close it: work in it is saved as it goes, and the X closes it.
    root.append(ctx.el('div', 'me-shade'), ctx.el('div', 'me-box'));
    ed.root = root;
    ed.onKey = (e) => {
      if (document.querySelector('.modal:not(.hidden)') || e.target.closest('input:not([type="range"], [type="checkbox"]), select, textarea, [contenteditable="true"]')) return;
      const z = (e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z';
      if (!z && e.key !== 'Delete' && e.key !== 'Backspace') return;
      e.preventDefault(); e.stopPropagation();
      if (z) undo(); else removePicked();
    };
    ed.onEscape = (e) => { if (e.key === 'Escape' && !e.target.closest('input, select, textarea') && !document.querySelector('.modal:not(.hidden)')) { e.stopPropagation(); leave(); } };
    document.addEventListener('keydown', ed.onKey, true);
    document.addEventListener('keydown', ed.onEscape, true);
    document.body.appendChild(root);
    ed.watch = setInterval(followScreen, 600);
    ed.row = step === 'words' ? mainRow() : step || 'background';
    draw();
  }
  function close() {
    if (!ed) return;
    const { ctx, root, onKey, onEscape } = ed;
    // Opened over another editor, or the screen is gone, with a change still held: nobody chose Save, so it goes back to what the
    // screens have rather than staying withheld.
    const held = window.KairoLiveEdit.keys('style');
    if (held.length) { window.KairoLiveEdit.discard('style'); ctx.revertHeld(held); }
    clearInterval(ed.watch);
    root.querySelectorAll('video').forEach(v => { v.pause(); v.removeAttribute('src'); v.load(); });
    root.remove();
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('keydown', onEscape, true);
    ed = null;
    ctx.closed();
  }
  // × and Escape: with changes the screen has not got, ask once first (the window stays until answered).
  function leave() {
    if (!ed) return;
    // Not now: the screens never got the change and nothing would send it later, so the screen's style goes back to what it was.
    const held = window.KairoLiveEdit.keys('style'), { ctx } = ed;
    if (!window.KairoLiveEdit.askToSave(ed.root.querySelector('.modal-close-btn'), 'style', { dismiss: 'stay', onDone: (saved) => { if (!saved) ctx.revertHeld(held); close(); } })) close();
  }
  const isOpen = () => !!ed;

  // ── What is edited ──
  const mood = () => ed.ctx.mood(ed.id);
  const room = () => ed.ctx.room();
  const sharing = (id) => ed.ctx.across()[id] || null;
  const items = () => ML().targets(room(), ed.ctx.across());
  const screenRow = (id) => S().moodRow(mood(), id, ed.ctx.across());
  const builtOn = () => { const c = mood(); return c ? items().filter(sc => screenRow(sc.id)) : []; };
  const pictureOf = (c, sc) => ML().pictureOf(c, sc);
  const withPart = (c, id, change) => ML().withPart(c, id, change, ed.ctx.across());
  function setScreen(id, change) { remember(id, change); ed.ctx.edit(ed.id, withPart(mood(), id, change)); draw(); }
  // ⌘Z: what a change replaced, newest last. A slider being dragged is one step.
  function remember(id, change) {
    const was = screenRow(id) || {}, keys = Object.keys(change), now = Date.now(), last = ed.undo[ed.undo.length - 1];
    if (last && last.id === id && last.keys === keys.join() && now - last.at < 600) { last.at = now; return; }
    ed.undo.push({ row: ed.row, step: ed.step, id, keys: keys.join(), at: now, back: Object.fromEntries(keys.map(k => [k, was[k] === undefined ? null : JSON.parse(JSON.stringify(was[k]))])) });
    if (ed.undo.length > 50) ed.undo.shift();
  }
  function rememberPicture(at) {
    ed.undo.push({ row: ed.row, step: ed.step, id: ed.screenId, picture: true, media: at.media, colors: mood().colors || null });
    if (ed.undo.length > 50) ed.undo.shift();
  }
  function undo() {
    const u = ed.undo.pop(), sc = u && items().find(x => x.id === u.id);
    if (!sc) return;
    Object.assign(ed, { screenId: u.id, row: u.row, step: u.step, group: undefined });
    drawFor(u.row);
    if (u.theme) ed.ctx.pickTheme(u.theme);
    ed.ctx.edit(ed.id, u.picture ? Object.assign({ colors: u.colors }, backgroundAt(mood(), sc).change(u.media)) : withPart(mood(), u.id, u.back));
    draw();
  }
  // Delete: a layer added here goes; the design's own layers are hidden, as by their eye.
  function removePicked() {
    const sc = items().find(x => x.id === ed.screenId), r = sc && pickedRow(layerGroups(sc));
    if (!r) return;
    if (r.remove) r.remove(); else if (r.on) r.set(false);
  }
  function setMood(change) { ed.ctx.edit(ed.id, change); draw(); }
  const canvasOf = (sc) => (sc && sc.canvas ? ed.ctx.canvases().find(x => x.id === sc.canvas.id) || null : null);

  // ── Drawing ──
  function draw() {
    if (!ed) return;
    const c = mood();
    if (!c) { close(); return; }
    if (ed.screenId && !builtOn().some(x => x.id === ed.screenId)) ed.screenId = null;
    if (!ed.screenId && builtOn()[0]) ed.screenId = builtOn()[0].id;
    const { el } = ed.ctx;
    const panel = ed.root.lastElementChild;
    const focus = document.activeElement && ed.root.contains(document.activeElement) && document.activeElement.dataset.keep;
    const scrolls = [...panel.querySelectorAll('[data-scroll]')].map(n => [n.dataset.scroll, n.scrollTop]);
    const body = el('div', 'me-body');
    body.append(layersColumn(c), canvas(c), props(c));
    panel.replaceChildren(topBar(c), body);
    scrolls.forEach(([k, t]) => { const n = panel.querySelector(`[data-scroll="${k}"]`); if (n) n.scrollTop = t; });
    if (focus) panel.querySelector(`[data-keep="${focus}"]`)?.focus({ preventScroll: true });
  }

  function topBar(c) {
    const { el } = ed.ctx;
    const bar = el('div', 'me-top');
    const held = ed.ctx.onScreen(), LE = window.KairoLiveEdit, note = el('span', 'ss-dim', '');
    const says = () => { note.textContent = !held ? 'Changes show on the screen right away' : LE.has('style') ? 'Press Save to show your changes on the screen' : 'On the screen now'; };
    says();
    const off = LE.onChange(() => { if (note.isConnected) says(); else off(); });
    bar.append(el('h2', 'me-title', c.name), note);
    if (held) bar.appendChild(LE.saveButton('style'));
    bar.appendChild(ed.ctx.closeButton(leave));
    return bar;
  }

  // ── The layers ──
  const EYE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.9 17.9A10.5 10.5 0 0 1 12 20C5 20 1 12 1 12a18.5 18.5 0 0 1 5.1-5.9M9.9 4.2A9.1 9.1 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.2 3.2M1 1l22 22"/></svg>';
  const PICTURE = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 16-5-5L6 20"/></svg>';
  const SHAPE = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>';
  const CHEVRON = '<svg class="me-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
  const PARTS = { reference: 'Reference', translation: 'Translation', title: 'Slide titles', small: 'References and footers' };
  // What a slide or song is made of. A screen shows or hides each kind on every slide, so it is set once.
  const SLIDE_KINDS = [['slide', 'words', 'Words', 'text'], ['title', 'title', 'Titles', 'text'], ['small', 'small', 'References and footers', 'text'], ['pictures', 'pictures', 'Images', 'picture'], ['shapes', 'shapes', 'Shapes', 'shape']];
  const KEPT = ['hide', 'off', 'show', 'eyes', 'slideBack', 'plain', 'way', 'areas'];   // what a screen shows, not how its text looks
  const KEEPS = ['design', 'full'];   // slides keep their own formatting here
  const isSlideRow = (id) => id === 'backdrop' || SLIDE_KINDS.some(k => k[0] === id);
  // The picked row. Several of a slide's layers can be of one kind (`ed.row`): `ed.key` says which.
  const pickedRow = (groups) => { const rows = groups.flatMap(g => g.rows).filter(x => x.id === ed.row); return rows.find(x => x.key === ed.key) || rows.find(x => x.first) || rows[0]; };
  const nameOfArea = (a) => (a.shows === 'text' && a.text ? a.text.split('\n')[0] : S().AREA_SHOWS.find(x => x.id === a.shows).name);
  const wordsOf = (sc) => (screenRow(sc.id) || {}).words || {};
  // The row for the words on the canvas: the scripture's, or the slide's or song's. The toggle over it says the same.
  function mainRow() { return ed.sample || (ed.live && !isVerse(ed.live) ? 'slide' : 'bible'); }
  // Its layer is drawn while it is picked: a slide's on a slide, a verse's on a verse.
  function drawFor(id) { if (isSlideRow(id)) ed.sample = 'slide'; else if (id === 'bible' || PARTS[id]) ed.sample = 'bible'; }
  function pickRow(row) {
    const [id, key] = String(row).split('|');   // 'title|part:reference': that one layer
    drawFor(id);
    ed.row = id;
    ed.key = key;
    ed.group = undefined;   // its group opens
    if (isSlideRow(id) && id !== 'slide') ed.more = true;
    ed.step = id === 'background' ? 'background' : id === 'overlay' ? 'overlay' : 'words';
    draw();
  }
  const textOfLayer = (l, now) => {
    const t = l.type === 'pp' ? ((l.text && l.text.paragraphs) || []).map(p => (p.runs || []).map(x => x.t || '').join('')).join(' ') : l.binding === 'verse' ? now.verseText : l.binding === 'reference' ? now.referenceText : l.binding === 'number' || l.binding === 'heading' ? KairoNumbered.partsOf(now.verseText, now.referenceText)[l.binding] : l.customText;
    return String(t || '').replace(/\s+/g, ' ').trim();
  };
  const isPicture = (l) => l.type === 'image' || l.type === 'image-cycle' || l.type === 'video' || (l.type === 'pp' && !!(l.fill && l.fill.enable && l.fill.media));
  // The layers of the slide itself, as it was sent, top first: [{ layer, key, role, kind, name, main, back }]. `main`: its words;
  // `back`: it fills the slide behind them; `key`: what its eye is kept under (screens_logic.js layerKeys).
  function slideLayers(sc) {
    const now = slideHere();
    if (!now) return [];
    const layers = (lookHere(sc, now) || {}).layers || [], added = (now.style.__customLayers || []).filter(Boolean);
    const roles = S().layerRoles(layers, DW(), DH()), keys = S().layerKeys(layers, roles, DW(), DH()), byHand = S().layerKeys(added, new Map(), DW(), DH(), true);
    const out = [];
    layers.concat(added).forEach((l) => {
      const key = keys.get(l) || byHand.get(l);
      if (!key || (now.style[l.id] && now.style[l.id].visible === false)) return;
      const said = l.type === 'text' || l.type === 'pp' ? textOfLayer(l, now) : '', x = { layer: l, key, role: roles.get(l), added: byHand.has(l), back: key === 'backdrop' };
      if (said) out.push(Object.assign(x, { kind: 'text', name: said }));
      else if (isPicture(l)) out.push(Object.assign(x, { kind: 'picture', name: l.name || 'Picture' }));
      else if (l.type !== 'text') out.push(Object.assign(x, { kind: 'shape', name: l.name || (l.type === 'motion' ? 'Motion graphic' : 'Shape') }));
    });
    const texts = out.filter(x => x.kind === 'text' && !x.added), main = texts.find(x => x.layer.binding === 'verse') || texts.find(x => !x.role);
    if (main) main.main = true;
    return out.reverse();
  }
  const kindOf = (x) => (x.back ? 'backdrop' : x.kind === 'picture' ? 'pictures' : x.kind === 'shape' ? 'shapes' : x.role === 'title' || x.role === 'small' ? x.role : 'slide');
  // The layers in groups, front to back: { id, name, shows, eye, rows: [{ id, name, kind, on, set(on), remove }] }.
  // `shows`: what the canvas draws once it is opened, a verse or a slide. `eye`: { on, set(on) }, the
  // one switch for the whole group on this screen. The verse is scripture itself, so its group's eye is its own.
  function layerGroups(sc) {
    const row = screenRow(sc.id) || {}, w = row.words || {}, layers = row.layers || {}, hide = w.hide || [], areas = w.areas || [];
    const words = (ch) => setScreen(sc.id, { words: Object.assign({}, w, ch) });
    const layer = (id, name, main) => ({ id, name, main, on: layers[id] !== false, set: (on) => setScreen(sc.id, { layers: Object.assign({}, layers, { [id]: on }) }) });
    const part = (id) => ({ id, name: PARTS[id], on: !hide.includes(id), set: (on) => words({ hide: on ? hide.filter(x => x !== id) : hide.concat(id) }) });
    // One row for every layer of the slide sent, with its own eye: that layer here, also on the other slides that have it.
    const slide = slideHere(), alone = !!slide && !slide.song && !slide.image && wordsAlone(sc);
    const now = slideLayers(sc), all = now.map(x => x.layer), behind = !!backgroundOf(mood(), sc), off = w.off || [], show = w.show || [];
    // Over a slide that keeps its formatting, an eye is kept with that choice: it goes when another is picked (screens_logic.js cleanWords).
    const as = ed.ctx.slidesAs(), setSlide = (ch) => setScreen(sc.id, { words: Object.assign({}, w, ch, KEEPS.includes(as) ? { way: as, eyes: as } : null) });
    const less = (list, key) => { const left = list.filter(k => k !== key); return left.length ? left : undefined; };
    const eye = (key, on) => (on ? { show: show.filter(k => k !== key).concat(key), off: less(off, key) } : { off: off.filter(k => k !== key).concat(key), show: less(show, key) });
    // Over a background of the screen's own, a slide's pictures and shapes stay off until they are switched on.
    const way = slide ? wayHere(sc, slide) : null, keeps = KEEPS.includes(way);
    const left = way === 'design' ? S().withoutBack(slide.look || themeHere(sc), slide.style, null, DW(), DH()).look.layers.map(l => l.id) : null;   // its background is not here
    const hid = keeps ? S().slideKinds(hide) : hide, usual = (x) => !(alone && S().waitsHere(x.layer, all, DW(), DH())) && !hid.includes(x.role || (x.kind === 'text' ? 'words' : x.kind === 'picture' ? 'pictures' : 'shapes')) && !(behind && !keeps && !alone && (x.kind === 'picture' || (x.layer.type === 'background' && !w.slideBack)));
    // Listed as they come on the slide, top to bottom (owner, 26 Dec 2026).
    const mid = (x) => { const p = ((slide.style || {})[x.layer.id] || {}).pos || x.layer.pos; return p ? [p.y + p.h / 2, p.x] : [0, 0]; };
    const down = now.slice().sort((a, b) => mid(a)[0] - mid(b)[0] || mid(a)[1] - mid(b)[1]);
    const slides = down.filter(x => !x.back && (!left || x.added || left.includes(x.layer.id))).map((x) => {
      const on = !off.includes(x.key) && (show.includes(x.key) || usual(x));
      return { id: kindOf(x), key: x.key, name: x.main ? 'Words' : x.name, says: x.main ? x.name : '', kind: x.kind, first: x.main, on, set: (to) => setSlide(eye(x.key, to)) };
    });
    // A kind hidden on every slide that this one has none of.
    SLIDE_KINDS.filter(([id, kind]) => (hide.includes(kind) || (id === 'slide' && !now.length)) && !slides.some(r => r.id === id))
      .forEach(([id, kind, name, icon]) => slides.push({ id, name, kind: icon, on: !hide.includes(kind), set: (to) => setSlide({ hide: to ? hide.filter(k => k !== kind) : hide.concat(kind) }) }));
    // A slide's own background, where nothing plays behind it: over a background, and as words only, the preset says it.
    if (!way && !behind && !w.plain && now.some(x => x.back)) slides.push({ id: 'backdrop', name: 'Slide background', kind: 'picture', on: !off.includes('backdrop'), set: (to) => setSlide({ off: to ? less(off, 'backdrop') : off.concat('backdrop') }) });
    const extra = areas.map((a, i) => ({ id: `area:${i}`, name: nameOfArea(a), kind: 'text', shows: a.shows, on: !a.off, remove: () => { words({ areas: areas.filter((_, k) => k !== i) }); pickRow('background'); }, set: (on) => words({ areas: areas.map((x, k) => (k === i ? Object.assign({}, x, { off: !on }) : x)) }) }));
    const two = [lookHere(sc), themeHere(sc)].some(l => ((l || {}).layers || []).some(x => x.binding === 'verse_translated'));
    // Pictures and videos from the Media Bin, and flyers. Its eye works at once, not at Save, like the room's switches: it is for
    // showing media now. Off until switched on where the screen has a background of its own or is keyed (owner, 19 Dec 2026).
    const media = typeof setOutputLayer === 'function'
      ? { id: 'media', name: 'Media', says: 'from the Media Bin', on: !!(outputLayerMap()[sc.id] || {}).media, set: (on) => { setOutputLayer(sc.id, 'media', on); draw(); } } : null;
    // A whole group's eye. Shown again, the canvas draws one, so the change is seen.
    const eyeOf = (id) => ({ on: layers[id] !== false, set: (on) => { if (on) ed.sample = id; ed.group = undefined; setScreen(sc.id, { layers: Object.assign({}, layers, { [id]: on }) }); } });
    return [
      media && { id: 'media', name: 'Media', rows: [media] },
      { id: 'extras', name: 'Timer and extras', rows: [layer('overlay', 'Overlays'), layer('timer', 'Timer'), ...extra.filter(x => x.shows === 'clock' || x.shows === 'text')] },
      { id: 'scripture', name: 'Scripture', shows: 'bible', eye: eyeOf('bible'), rows: [layer('bible', 'Verse', true), part('reference'), two && part('translation')].filter(Boolean) },
      { id: 'slides', name: 'Slides and songs', shows: 'slide', eye: eyeOf('slide'), rows: slides },
    ].filter(Boolean);
  }
  function layersColumn(c) {
    const { el, button } = ed.ctx;
    const col = el('div', 'me-steps');
    col.dataset.scroll = 'layers';
    col.appendChild(el('div', 'ls-title', 'Layers'));
    const sc = items().find(x => x.id === ed.screenId);
    if (!sc) return col;
    const groups = layerGroups(sc), list = el('div', 'ls-looks');
    const has = (id) => groups.some(g => g.rows.some(r => r.id === id));
    const picked = () => pickedRow(groups);
    if (ed.row !== 'background' && !has(ed.row)) ed.row = has(mainRow()) ? mainRow() : 'background';
    // One group open at a time: the picked layer's, else that of what is on the screen, unless another was opened or it was closed (null).
    const open = ed.group !== undefined ? ed.group : (groups.find(g => g.rows.some(r => r.id === ed.row)) || { id: mainRow() === 'slide' ? 'slides' : 'scripture' }).id;
    groups.forEach((g) => {
      const on = g.id === open, gone = !!g.eye && !g.eye.on;
      const row = el('div', 'me-layer me-group-row' + (gone ? ' me-layer-off' : '')), head = button('', 'me-group' + (on ? ' open' : ''), () => { ed.group = on ? null : g.id; if (!on && g.shows) ed.sample = g.shows; draw(); });
      head.setAttribute('aria-expanded', String(on));
      head.dataset.keep = `group-${g.id}`;
      const off = g.rows.filter(r => !r.on).length;
      head.innerHTML = CHEVRON;
      const hidden = !gone && off ? `${off} hidden` : '', slides = g.id === 'slides';
      head.append(el('span', 'me-group-name', g.name), el('span', 'ss-dim', on && slides ? '' : hidden));
      row.appendChild(head);
      if (g.eye) row.appendChild(eyeButton(g.eye, g.name, g.id));
      list.appendChild(row);
      if (!on) return;
      if (slides) list.appendChild(slideWays(sc, gone));
      if (slides && g.rows.length) list.appendChild(advancedRow(hidden));
      if (!slides || ed.more) g.rows.forEach(r => list.appendChild(layerLine(r, gone, r === picked())));
      if (g.id === 'extras') list.appendChild(addRow(sc));
    });
    col.appendChild(list);
    return col;
  }
  // How slides show on this screen, one of three. Set once: no mood changes it (owner, 26 Dec 2026).
  const WAY_SAYS = { design: 'As designed, over the background here.', full: 'The whole slide, with its own background.', screen: 'Its words in this screen’s place and style.' };
  function slideWays(sc, gone) {
    const { el, button } = ed.ctx, w = wordsOf(sc), way = ed.ctx.slidesAs(), bg = backgroundOf(mood(), sc);
    const whole = !(bg && !bg.bin) && (way === 'design' || (way === 'screen' && !w.plain));   // with nothing behind it, a slide keeps its own
    const box = el('div', 'me-ways');
    box.setAttribute('role', 'radiogroup');
    box.setAttribute('aria-label', 'How slides show');
    S().SLIDE_WAYS.forEach(({ id, name }) => {
      const b = button('', 'me-way', () => {
        // Its words are placed and styled on the right, so they are picked with it.
        ed.row = id === 'screen' ? 'slide' : 'background';
        ed.step = id === 'screen' ? 'words' : 'background';
        ed.key = undefined;
        ed.group = undefined;
        ed.sample = 'slide';
        setScreen(sc.id, { words: S().withWay(w, id) });
      });
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(id === way));
      b.dataset.keep = `way-${id}`;
      b.disabled = gone;
      const text = el('span', 'me-way-text');
      text.append(el('span', 'me-way-name', name));
      if (id === way) text.append(el('span', 'ss-dim', whole ? 'No background is up now, so the slide shows whole.' : WAY_SAYS[id]));
      b.append(el('span', 'me-way-dot'), text);
      box.appendChild(b);
    });
    return box;
  }
  // The slide's single layers, folded away: an override of the choice above it.
  function advancedRow(hidden) {
    const { el, button } = ed.ctx, line = el('div', 'me-layer'), b = button('', 'me-group me-advanced' + (ed.more ? ' open' : ''), () => { ed.more = !ed.more; draw(); });
    b.setAttribute('aria-expanded', String(!!ed.more));
    b.dataset.keep = 'advanced';
    b.innerHTML = CHEVRON;
    b.append(el('span', 'me-group-name', 'Advanced'), el('span', 'ss-dim', hidden));
    line.appendChild(b);
    return line;
  }
  // Text and a clock of this screen's own, on top of everything.
  function addRow(sc) {
    const { el, button } = ed.ctx, areas = wordsOf(sc).areas || [], full = areas.length >= 6, row = el('div', 'me-add');
    const add = (name, shows, says) => { const b = button('', 'ts-field-btn', () => addArea(sc, shows), full ? 'Remove a layer first' : says); b.append(el('span', '', `+ ${name}`)); b.disabled = full; row.appendChild(b); };
    add('Text', 'text', 'Adds a line of your own to this screen, on top of everything');
    if (!areas.some(a => a.shows === 'clock')) add('Clock', 'clock', 'Adds the time to this screen, on top of everything');
    return row;
  }
  // One layer: its name opens its settings, its eye shows or hides it. `over`: its whole group is hidden.
  function layerLine(r, over, active) {
    const { el, button } = ed.ctx;
    const line = el('div', 'me-layer' + (active ? ' active' : '') + (r.on && !over ? '' : ' me-layer-off'));
    const b = button('', 'me-layer-name', () => pickRow(r.key ? `${r.id}|${r.key}` : r.id));
    b.setAttribute('aria-pressed', String(!!active));
    if (r.kind) { const i = el('span', 'me-kind'); i.innerHTML = r.kind === 'picture' ? PICTURE : r.kind === 'shape' ? SHAPE : 'T'; i.setAttribute('aria-hidden', 'true'); b.appendChild(i); }
    b.append(el('span', 'me-said', r.name));
    if (r.says) b.append(el('span', 'ss-dim me-says', r.says));
    b.title = r.says ? `${r.name}: ${r.says}` : r.name;
    line.appendChild(b);
    line.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      pickRow(r.key ? `${r.id}|${r.key}` : r.id);
      window.KairoService.openContextMenu(e.clientX, e.clientY, [[
        ...(over && !r.main ? [] : [{ label: r.on ? 'Hide' : 'Show', onClick: () => r.set(!r.on) }]),
        ...(r.remove ? [{ label: 'Delete', danger: true, onClick: r.remove }] : []),
      ]]);
    });
    if (!r.main) line.appendChild(eyeButton(r, r.name, r.key || r.id, over));   // the verse goes by its group's eye
    return line;
  }
  function eyeButton(r, name, key, over) {
    const eye = ed.ctx.button('', 'me-eye', () => r.set(!r.on), r.on ? 'Hide on this screen' : 'Show on this screen');
    eye.innerHTML = r.on ? EYE : EYE_OFF;
    eye.setAttribute('aria-label', `${r.on ? 'Hide' : 'Show'} ${name}`);
    eye.dataset.keep = `eye-${key}`;
    eye.disabled = !!over;
    return eye;
  }
  function addArea(sc, shows) {
    const w = wordsOf(sc), areas = w.areas || [];
    if (shows === 'text' || shows === 'clock') ed.row = `area:${areas.length}`;
    ed.step = 'words';
    ed.group = undefined;
    // It starts clear of the screen's text area: at the other edge when the words are there.
    const box = Object.assign({}, S().AREA_BOX[shows]), t = w.box;
    if ((shows === 'text' || shows === 'clock') && t && box.x < t.x + t.w && t.x < box.x + box.w && box.y < t.y + t.h && t.y < box.y + box.h) box.y = 1 - box.y - box.h;
    setScreen(sc.id, { words: Object.assign({}, w, { areas: areas.concat({ shows, box, text: shows === 'text' ? 'Your text' : undefined }) }) });
  }

  // ── What the canvas shows: a verse or a slide (`ed.sample`, else what is on the screen). The one that is up, or a sample ──
  const isVerse = (now) => !!now.bible;
  // The slide the Slides and songs layers come from: the one on the screen, else one from the open playlist.
  const slideSample = () => (window.KairoService && window.KairoService.sampleSlide ? window.KairoService.sampleSlide() : null);
  const slideHere = () => (ed.live && !isVerse(ed.live) ? ed.live : slideSample());
  // What the canvas draws. Null: a sample verse, or a sample song with no slides to try.
  const liveNow = () => (mainRow() === 'slide' ? slideHere() : ed.live && isVerse(ed.live) ? ed.live : null);
  // The design under the words: the live slide's own, or the screen's theme.
  function lookHere(sc, now = liveNow()) {
    if (!now || (!now.image && !now.look)) return themeHere(sc);
    if (now.image) return { layers: [{ id: 'live-image', type: 'image', visible: true, src: now.image.src, fit: now.image.fit || 'contain', opacity: 100, pos: { x: 0, y: 0, w: DW(), h: DH() } }] };
    const back = pictureBehind(mood(), sc, now), bare = back && !isVerse(now) ? S().withoutBuried(now.look, now.style, DW(), DH()).look : now.look;
    const look = back ? S().wordsCentred(bare, DW(), DH()) : bare;
    return slideBackOn(sc, now) ? look : S().wordsOver(look, overHere(sc), DW(), DH());   // on its own background it has its own colours
  }
  // … with the screen's words style over it, the slide's own changes included, as the output lays them.
  function styledLook(sc, words) {
    const way = wayHere(sc);
    if (KEEPS.includes(way)) {
      const d = S().slideOver(liveNow(), way, wordsOf(sc), themeHere(sc), overHere(sc), DW(), DH());
      return Object.assign({}, d.look, { alone: d, designed: way === 'design' });
    }
    const alone = aloneHere(sc, words);
    const look = S().styleLook(alone ? alone.look : lookHere(sc), words, DW(), DH(), mainRow() === 'slide', false, alone ? alone.style : (liveNow() || {}).style);
    return alone ? Object.assign({}, look, { alone }) : look;
  }
  // How the slide on the canvas shows here (screens_logic.js wayFor): null for a verse or song. With nothing behind it, a slide that
  // keeps its formatting has its own background too.
  function wayHere(sc, now = liveNow()) {
    const bg = backgroundOf(mood(), sc), way = now && !now.image && !now.song && !isVerse(now) ? ed.ctx.slidesAs() : null;
    if (!bg || bg.bin) return KEEPS.includes(way) ? 'full' : null;
    return way === 'screen' && S().isFlyer(now.look, now.style, DW(), DH()) ? 'design' : way;
  }
  // Slides are their words only on this screen: over a background, or set to it, unless the slide's own background is switched on.
  // A video from the Media Bin is no background: a slide's own covers it.
  function wordsAlone(sc, w = wordsOf(sc)) {
    const bg = pictureHere(sc), way = wayHere(sc);
    if (way) return way === 'screen';
    return !w.slideBack && (!!(bg && !bg.bin) || !!w.plain);
  }
  // The slide on the canvas as the output draws it there (display.html wordsAlone), or null where it keeps its design.
  function aloneHere(sc, words) {
    const now = liveNow();
    if (!now || now.image || now.song || !wordsAlone(sc, words || {})) return null;
    const alone = S().wordsOnly({ look: now.look || themeHere(sc), style: now.style, verse: now.verseText, reference: now.referenceText, translated: now.translatedText }, themeHere(sc), words, DW(), DH());
    return alone && Object.assign(alone, { look: S().wordsOver(alone.look, pictureHere(sc) ? overHere(sc) : '#000000', DW(), DH()) });
  }
  const DW = () => window.KAIRO_DESIGN_W || 1920, DH = () => window.KAIRO_DESIGN_H || 1080;
  // The styled design in two: what is behind and what is in front. With a background of its own (`bg`) the screen shows none
  // of the design's backgrounds or shapes, as display.html buildLayerDOM has it.
  function frontOf(look, now = liveNow(), bg = false) {
    const all = (look && look.layers) || [];
    if (!now) return all.filter(l => l.type !== 'background');
    const front = all.filter(l => !(l.type === 'background' && ((bg && !l.shownHere) || !l.pos || l.role === 'backdrop' || (l.pos.w >= DW() * 0.95 && l.pos.h >= DH() * 0.95))));
    const hidden = Object.keys(now.style).filter(id => now.style[id] && now.style[id].visible === false);
    return S().withoutBackdrop(front, { verse: now.verseText, reference: now.referenceText, translated: now.translatedText }, DW(), DH(), hidden, !!String(now.verseText || '').trim() && S().withoutBuried(now.look, now.style, DW(), DH()).words);   // words hidden here: still no flyer
  }
  // The next slide or verse went up: the words are drawn again. The background keeps playing when it is the screen's own.
  function followScreen() {
    if (!ed || ed.shaping) return;
    const next = ed.ctx.live(), was = ed.live;
    if (JSON.stringify(next) === JSON.stringify(was)) return;
    const before = liveNow(), row = mainRow();
    ed.live = next;
    if (JSON.stringify(liveNow()) === JSON.stringify(before) && mainRow() === row) return;   // the other kind went up
    const list = ed.root.querySelector('.me-steps'), picked = ed.row;
    if (list) list.replaceWith(layersColumn(mood()));
    if (ed.row !== picked) { draw(); return; }   // the layer picked is not on this one
    const words = [...ed.root.querySelectorAll('.me-words')];
    if (!!next === !!was && mainRow() === row && words.length && words.length === ed.root.querySelectorAll('.me-look').length) { words.forEach(h => h._fresh()); return; }
    const old = ed.root.querySelector('.me-center');
    if (old) old.replaceWith(canvas(mood()));
  }

  // ── The canvas: the screen picked, to shape, as it will look ──
  function canvas(c) {
    const { el, button } = ed.ctx;
    const center = el('div', 'me-center');
    const on = builtOn();
    const wrap = el('div', 'me-canvas');
    const bar = el('div', 'me-cbar');
    const seg = toggleGroup([['bible', 'Scripture'], ['slide', 'Slides and songs']], mainRow(), (k) => {
      ed.sample = k;
      ed.group = k === 'slide' ? 'slides' : 'scripture';   // the layers of what is drawn now
      ed.row = ed.step = 'background';
      draw();
    }, 'Sample');
    bar.append(el('span'), seg);
    const room$ = el('div', 'me-room');
    // Screens on a canvas are drawn together, side by side as their canvas places them.
    const done = new Set();
    on.forEach(sc => {
      const cv = canvasOf(sc);
      if (sc.one) { room$.appendChild(joinedBox(c, sc.one, ed.ctx.room().filter(x => sc.members.includes(x.id)), sc)); return; }
      if (cv) {
        if (done.has(cv.id)) return;
        done.add(cv.id);
        room$.appendChild(joinedBox(c, cv, on.filter(x => !x.one && x.canvas && x.canvas.id === cv.id)));
      } else room$.appendChild(screenBox(c, sc));
    });
    wrap.append(bar, room$);
    center.appendChild(wrap);
    fitRoom(room$);
    return center;
  }
  // Every screen as big as the space allows, all the same height, in as few rows as fit best.
  function fitRoom(room$) {
    const items = () => [...room$.children].filter(n => n.style.getPropertyValue('--w'));
    const lay = () => {
      const list = items();
      if (!list.length) return;
      const W = room$.clientWidth, H = room$.clientHeight, gap = 20;
      if (!W || !H) return;
      const ratios = list.map(n => Number(n.style.getPropertyValue('--w')) || 16 / 9);
      let best = { h: 0, rows: 1 };
      for (let rows = 1; rows <= list.length; rows++) {
        const per = Math.ceil(list.length / rows);
        const h = Math.min((H - (rows - 1) * gap) / rows, rowsFit(ratios, per, W, gap));
        if (h > best.h) best = { h, rows };
      }
      list.forEach((n, i) => { n.style.width = `${Math.floor(best.h * ratios[i])}px`; n.style.height = `${Math.floor(best.h)}px`; });
      paintLooks(room$);
    };
    if (ed.ro) ed.ro.disconnect();
    ed.ro = new ResizeObserver(lay);
    ed.ro.observe(room$);
    requestAnimationFrame(lay);
  }
  // The tallest height at which every row of `per` screens fits the width.
  function rowsFit(ratios, per, W, gap) {
    let h = Infinity;
    for (let i = 0; i < ratios.length; i += per) {
      const row = ratios.slice(i, i + per);
      h = Math.min(h, (W - (row.length - 1) * gap) / row.reduce((a, b) => a + b, 0));
    }
    return h;
  }
  function screenBox(c, sc, part) {
    const { el } = ed.ctx;
    if (part && sharing(sc.id)) { const b = el('div', 'me-scr'); b.appendChild(el('span', 'me-tag', sc.name)); return b; }   // drawn once, across its canvas (joinedBox)
    const size = ed.ctx.sizeOf(sc);
    const box = el('div', 'me-scr');
    box.style.setProperty('--w', String(size.w / size.h));
    pickable(box, sc);
    const row = screenRow(sc.id) || {};
    const tag = el('span', 'me-tag', sc.name);
    // As the output draws it: the theme's background unless the mood (or the screen's canvas) gives a picture, the
    // overlay on that, the words on top.
    const bg = part ? null : backgroundOf(c, sc);
    const styled = () => { const l = styledLook(sc, slideWords(row.words, !!bg)); return size.piece && l && !l.canvasSize ? Object.assign({}, l, { canvasSize: { w: size.w, h: size.h } }) : l; }, look = styled();
    if (bg) box.appendChild(mediaLayer(bg));
    const seen = showsWords(row);
    if (!part && seen && (!bg || slideBackOn(sc))) box.appendChild(backLayer(look));
    const ov = S().overlayCss(row.overlay);
    if (ov) { const o = el('div', 'me-ov'); o.style.background = ov.background; o.style.opacity = String(ov.opacity); box.appendChild(o); }
    const words = seen ? wordsLayer(styled, !!bg && !slideBackOn(sc)) : null;
    box.append(words || hiddenNote(), areasLayer(sc, row));
    const over = ed.ctx.overlayLayer(sc);
    if (over) box.appendChild(over);
    box.appendChild(tag);
    if (shapes(sc) && !part && words) boxHandle(box, sc, words);
    return box;
  }
  // The picked layer has a box to move: the words', or its own.
  const shapes = (sc) => ed.step === 'words' && sc.id === ed.screenId && (ed.row === 'bible' || ed.row === 'slide' || !!boxTarget(sc, wordsOf(sc)).area);
  function pickable(box, sc) {
    box.tabIndex = 0;
    // On the words: the text layer, as in a layers panel; anywhere else: the background.
    box.addEventListener('click', (e) => {
      ed.screenId = sc.id;
      pickRow(rowAt(box, sc, e) || 'background');
    });
    box.addEventListener('mousemove', (e) => box.classList.toggle('me-on-words', !!rowAt(box, sc, e)));
    box.addEventListener('mouseleave', () => box.classList.remove('me-on-words'));
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); box.click(); } });
  }
  // The layer whose words are under the pointer in a screen (its own, not a screen's inside it), or null.
  function rowAt(box, sc, e) {
    const hit = (n) => { const r = document.createRange(); r.selectNodeContents(n); return n.textContent.trim() && n.style.display !== 'none' && inRect(r.getBoundingClientRect(), e); };
    const extra = box.querySelector(':scope > .me-areas');
    const k = extra ? [...extra.children].findIndex(hit) : -1;
    if (k >= 0) {
      const shown = extra._areas.filter(a => a.shows !== 'reference')[k], all = wordsOf(sc).areas || [];
      const i = all.findIndex(a => a.shows === shown.shows && (a.text || '') === (shown.text || ''));
      return all[i] && all[i].shows === 'timer' ? 'timer' : `area:${i}`;
    }
    const n = [...box.querySelectorAll(':scope > .me-words [data-layer-id]')].reverse().find(hit);
    if (!n) return null;
    if (mainRow() === 'slide') { const x = slideLayers(sc).find(k => k.layer.id === n.dataset.layerId); return x ? `${kindOf(x)}|${x.key}` : 'slide'; }
    const layers = (lookHere(sc) || {}).layers || [];
    return S().layerRoles(layers, DW(), DH()).get(layers.find(l => l.id === n.dataset.layerId)) || 'bible';
  }
  const inRect = (r, e) => r.width > 0 && e.clientX >= r.left - 4 && e.clientX <= r.right + 4 && e.clientY >= r.top - 4 && e.clientY <= r.bottom + 4;
  // `whole`: the canvas as the mood has it, when its screens show one picture (words and all).
  function joinedBox(c, cv, members, whole) {
    const { el } = ed.ctx;
    const box = el('div', 'me-joined');
    if (whole) pickable(box, whole);
    box.style.setProperty('--w', String(cv.width / cv.height));
    const { nothing, playing } = canvasPicture(c, cv, members);
    let words = null;
    box.appendChild(mediaLayer(playing));
    // One picture, words and all: laid out once over the whole canvas, its screens outlined on top.
    if (whole) {
      const row = screenRow(whole.id) || {};
      const seen = showsWords(row);
      const shaped = () => { const look = styledLook(whole, slideWords(row.words, !!playing)); return look && !look.canvasSize ? Object.assign({}, look, { canvasSize: { w: cv.width, h: cv.height } }) : look; };
      if (!playing && !nothing) box.replaceChildren(...(seen ? [backLayer(shaped())] : []));
      else if (seen && slideBackOn(whole)) box.appendChild(backLayer(shaped()));
      const ov = S().overlayCss(row.overlay);
      if (ov) { const o = el('div', 'me-ov'); o.style.background = ov.background; o.style.opacity = String(ov.opacity); box.appendChild(o); }
      words = seen ? wordsLayer(shaped, !!playing && !slideBackOn(whole)) : null;
      box.append(words || hiddenNote(), areasLayer(whole, row));
      const over = ed.ctx.overlayLayer(whole, cv);
      if (over) box.appendChild(over);
    }
    members.forEach(sc => {
      const p = sc.canvas.part || { x: 0, y: 0, w: 1, h: 1 };
      const b = screenBox(c, sc, true);
      b.style.position = 'absolute';
      b.style.left = `${p.x * 100}%`; b.style.top = `${p.y * 100}%`; b.style.width = `${p.w * 100}%`; b.style.height = `${p.h * 100}%`;
      b.classList.add('me-part');
      box.appendChild(b);
    });
    box.appendChild(el('span', 'me-tag me-tag-joined', cv.name));
    if (whole && shapes(whole) && words) boxHandle(box, whole, words);
    return box;
  }
  function mediaLayer(m) {
    const { el } = ed.ctx;
    const holder = el('div', 'me-bg');
    if (!m || typeof m !== 'object' || !m.src) { holder.classList.add('me-bg-none'); return holder; }
    const src = typeof authedMediaUrl === 'function' ? authedMediaUrl(m.src) : m.src;
    if (m.kind === 'file') { const v = el('video'); v.muted = true; v.loop = true; v.autoplay = true; v.playsInline = true; holder.appendChild(v); window.KairoVideoCopies.preview(v, m.src); }
    else { const i = el('img'); i.src = src; i.alt = ''; holder.appendChild(i); }
    const tint = window.KairoMoodColors.tintOf(m, mood().colors);
    if (tint) window.KairoMoodColors.preview(holder, holder.firstChild, tint, m.src);
    return holder;
  }
  // The same, or null where the slide's own background covers it (its eye in Slides and songs).
  const slideBackOn = (sc, now = liveNow()) => !!now && !isVerse(now) && (wayHere(sc, now) ? wayHere(sc, now) === 'full' : !!wordsOf(sc).slideBack);
  // The words style as the output takes it: over a background of the screen's own a slide's pictures are off, but for those switched on.
  const slideWords = (w, bg) => (bg && mainRow() === 'slide' && (liveNow() || {}).song ? Object.assign({}, w, { hide: [...new Set([...((w || {}).hide || []), 'pictures'])] }) : w);
  const pictureBehind = (c, sc, now) => (slideBackOn(sc, now) ? null : backgroundOf(c, sc));
  // What a screen shows behind its words: its own, else the main background.
  function backgroundOf(c, sc) {
    const row = screenRow(sc.id) || {};
    if (row.media === undefined || row.media === null) return mainBackground(c);
    return row.media !== 'main' ? row.media : mainBackground(c);
  }
  function mainBackground(c) {
    const bg = c.cells && c.cells.background;
    return bg && (bg.kind === 'file' || bg.kind === 'picture') ? { kind: bg.kind, src: bg.path, name: bg.name, tint: bg.tint, bin: bg.bin } : null;
  }
  function canvasPicture(c, cv, members) {
    const play = S().canvasPlay(c, cv.id, members.map(x => x.id));
    const nothing = play ? play.plays === 'none' : !cv.media && !cv.followsMain;
    return { nothing, playing: nothing ? null : play ? play.media || mainBackground(c) : cv.media || mainBackground(c) };
  }
  // The picture behind a screen's words, and what it asks of them (mood_colors.js overOf); drawn again once that is known.
  function pictureHere(sc) {
    const c = mood(), a = sharing(sc.id), cv = a ? a.canvas : canvasOf(sc);
    return cv ? canvasPicture(c, cv, ed.ctx.room().filter(x => x.canvas && x.canvas.id === cv.id)).playing : backgroundOf(c, sc);
  }
  const overHere = (sc) => window.KairoMoodColors.overOf(pictureHere(sc), mood().colors, () => { if (ed && !ed.shaping) ed.root.querySelectorAll('.me-words').forEach(h => h._fresh()); });
  const themeHere = (sc) => ed.ctx.themeOf(sc, overHere(sc), !!backgroundOf(mood(), sc));
  // What the canvas has on it, a verse or a slide, shows on this screen unless its group's eye is off.
  const showsWords = (row) => (row.layers || {})[mainRow()] !== false;
  const hiddenNote = () => ed.ctx.el('p', 'me-hidden', mainRow() === 'slide' ? 'Slides and songs are hidden on this screen' : 'Scripture is hidden on this screen');
  // Part of the screen's theme (with the mood's words style laid on), painted by the app's own theme renderer once
  // the box has its size (fitRoom), with a sample verse or song line.
  function backLayer(look) {
    const host = ed.ctx.el('div', 'me-look'), front = frontOf(look);
    host._look = look ? Object.assign({}, look, { layers: (look.layers || []).filter(l => !front.includes(l) && !front.some(f => f.id === l.id)) }) : null;
    return host;
  }
  // `styled` gives the design with the screen's words style on it, again whenever what is on the screen changes.
  function wordsLayer(styled, bg) {
    const host = ed.ctx.el('div', 'me-look me-words');
    const take = () => { const look = styled(); host._look = look && !look.designed ? Object.assign({}, look, { layers: frontOf(look, liveNow(), bg) }) : look; };
    host._bg = bg;
    host._fresh = () => { take(); paintLook(host); };
    take();
    return host;
  }
  function paintLook(h) {
    const paint = window.KairoService && window.KairoService.paintLookLayers;
    if (!paint || !h._look || !h.clientWidth) return;
    const now = liveNow();
    if (now) {
      const alone = h._look.alone, { bgMedia, __customLayers, ...own } = alone ? alone.style : now.style, words = h.classList.contains('me-words');
      const sc = items().find(x => x.id === ed.screenId), all = mainRow() === 'slide' && sc ? S().styleAdded(__customLayers, slideWords(wordsOf(sc), !!backgroundOf(mood(), sc))) : __customLayers;
      const added = all && h._bg && !h._look.designed ? all.filter(l => l.type !== 'background' || l.shownHere) : all;
      paint(h, h._look, Object.assign(own, words ? added && { __customLayers: added } : bgMedia && { bgMedia }), { verseText: alone ? alone.verse : now.verseText, referenceText: now.referenceText, translatedText: now.translatedText || '', timerText: now.timerText || '' }, { still: true });
      return;
    }
    const sample = SAMPLES[mainRow()];
    paint(h, h._look, {}, { verseText: sample.text, referenceText: sample.ref, translatedText: '' }, { still: true });
  }
  function paintLooks(scope) { scope.querySelectorAll('.me-look').forEach(paintLook); }

  // ── The right panel: the step picked, for the screen picked ──
  function props(c) {
    const { el } = ed.ctx;
    const box = el('div', 'ss-props me-props');
    box.dataset.scroll = 'props';
    const sc = items().find(x => x.id === ed.screenId) || null;
    const at = sc && backgroundAt(c, sc);
    if (at) box.appendChild(pictureSection(c, at));   // always here, above everything: the one place for it
    const theme = sc && themeSection(c, sc);
    if (theme) box.appendChild(theme);
    if (ed.step === 'overlay') overlayStep(c, box);
    else if (!sc) box.appendChild(el('p', 'setting-hint', builtOn().length ? 'Click a screen in the middle.' : 'Pick the screens first.'));
    else if (ed.step === 'words') wordsStep(sc, box);
    const colours = at && coloursSection(c, at);
    if (colours) box.appendChild(colours);
    if (sc) box.appendChild(shadeSection(sc));
    return box;
  }
  function pictureSection(c, at) {
    const { el, section } = ed.ctx;
    const put = (v) => ed.ctx.edit(ed.id, at.change(window.KairoMoodColors.carry(v, at.media)));
    const take = (v) => {
      const m = window.KairoMoodColors.forMood(v, c.colors);
      if (m.media === v) put(v); else ed.ctx.edit(ed.id, Object.assign({ colors: m.colors }, at.change(m.media)));
    };
    const mood = ed.ctx.fromMood && ed.ctx.fromMood();
    const pick = ed.ctx.mediaRow(mood ? mood.media : window.KairoMoodColors.dressed(at.media, c.colors), at.choices, (v) => { rememberPicture(at); take(v); draw(); }, mood ? { mood: mood.name, shared: true, off: mood.off } : at.said);
    return section('Background', pick, el('p', 'ts-props-hint ss-hint', mood ? 'Choose another to replace the mood’s on this screen.' : at.hint));
  }
  // The theme this screen draws its words with, by name, and the way to another. A theme that fills only part of the screen
  // (made to sit over a camera) looks like a split screen here: the section says so.
  function themeSection(c, sc) {
    const set = themeHere(sc);
    if (!set || typeof buildThemeDropdown !== 'function') return null;
    const { el, section, prop } = ed.ctx;
    const pick = buildThemeDropdown({ value: () => set.id, onPick: (id) => {
      if (id === set.id) return;
      const was = JSON.parse(JSON.stringify(wordsOf(sc)));
      ed.undo.push({ row: ed.row, step: ed.step, id: sc.id, theme: set.id, back: { words: Object.keys(was).length ? was : null } });
      ed.ctx.pickTheme(id);
      draw();
    }, label: 'Change' });
    const full = (l) => !l.pos || (l.pos.w >= DW() * 0.95 && l.pos.h >= DH() * 0.95);
    const filled = (set.layers || []).filter(l => l && l.visible !== false && l.type === 'background' && l.fill !== 'transparent' && l.fill !== 'none');
    const part = !backgroundOf(c, sc) && filled.length && !filled.some(full);
    return section('Theme', prop(set.name, pick), part && el('p', 'ts-props-hint ss-hint', 'This theme fills only part of the screen and leaves the rest see-through for a camera.'));
  }
  // The background the step sets for the screen picked: what it is now, the picks beside the files, and the mood's change
  // for a new one (undefined: none of its own).
  function backgroundAt(c, sc) {
    const cv = canvasOf(sc), said = ed.ctx.emptyText();
    const own = (v) => withPart(c, sc.id, { media: v === undefined ? null : v });
    if (sc.one) return { name: sc.name, media: pictureOf(c, sc), choices: ed.ctx.backgroundChoices('canvas'), said, change: own, hint: 'One picture across its screens, behind the words.' };
    if (!cv) return { name: sc.name, media: (screenRow(sc.id) || {}).media, choices: ed.ctx.backgroundChoices('screen'), said, change: own, hint: 'Plays behind the words.' };
    const p = S().canvasPlay(c, cv.id, room().filter(x => x.canvas && x.canvas.id === cv.id).map(x => x.id));
    return {
      name: cv.name, media: p ? (p.plays === 'media' ? p.media : p.plays) : undefined, choices: ed.ctx.backgroundChoices('canvas'), said,
      hint: `${sc.name} is on this canvas: one picture plays across all its screens.`,
      change: (v) => {
        const canvases = Object.assign({}, c.canvases || {});
        if (v === undefined) delete canvases[cv.id];
        else canvases[cv.id] = v === 'main' || v === 'none' ? { plays: v } : { plays: 'media', media: v };
        // The canvas has the picture now, so its screens have none of their own.
        const screens = Object.assign({}, c.screens || {});
        room().forEach(x => { if (x.canvas && x.canvas.id === cv.id && screens[x.id]) { screens[x.id] = Object.assign({}, screens[x.id]); delete screens[x.id].media; } });
        return { canvases, screens };
      },
    };
  }
  // The screen's picture's colours as one field (mood_colors_field.js). Under it, this background can wear them.
  function coloursSection(c, at) {
    const { section, prop } = ed.ctx;
    const MC = window.KairoMoodColors, F = window.KairoMoodColorsField;
    const file = at.media && typeof at.media === 'object' ? at.media : null;
    if (!file) return null;   // nothing to colour
    const needs = !!MC.ownColors(file.src);   // grey by itself: it always wears colours
    const set = (colors, tint) => { ed.ctx.edit(ed.id, Object.assign({ colors }, tint !== undefined ? at.change(Object.assign({}, file, { tint })) : {})); draw(); };
    F.prepare(ed, file);
    const field = F.field(ed.ctx, { state: ed, colors: () => mood().colors, file, set, quiet: quietColors, tintOn: file.tint ? null : at.change(Object.assign({}, file, { tint: true })) });
    const rows = [field];
    if (c.colors && !needs) rows.push(prop('This background', window.KairoUI.toggle(!!file.tint, 'Draw this background in these colours', (on) => set(c.colors, on))));
    return section('Colours', ...rows);
  }
  // A colour being dragged: saved and shown in the middle as it settles, without redrawing the panel under the pointer. The
  // first colours (or one that turns the background's colouring on) redraw the panel too, as it gains rows.
  let colorTimer = null;
  function quietColors(colors, extra) {
    if (!colors) return;
    clearTimeout(colorTimer);
    colorTimer = setTimeout(() => {
      if (!ed) return;
      const grows = !mood().colors || !!extra;
      ed.ctx.edit(ed.id, Object.assign({ colors }, extra || {}));
      if (grows) { draw(); return; }
      ed.root.querySelector('.me-center')?.replaceWith(canvas(mood()));
      ed.root.querySelectorAll('.me-look-swatch.active').forEach(n => n.classList.remove('active'));
    }, 120);
  }
  // The overlays from Settings → Overlays (a logo, a badge, a lower third): which this screen may show. The middle shows
  // them where they sit; they are made, placed and sized in Settings only.
  function overlayStep(c, box) {
    const { el, button, section, prop } = ed.ctx;
    const all = ed.ctx.overlays() || [];
    const edit = button(all.length ? 'Edit overlays' : 'Add an overlay', 'ts-field-btn', ed.ctx.editOverlays, 'Opens Settings → Overlays');
    if (!all.length) { box.appendChild(section('Overlays', el('p', 'ts-props-hint ss-hint', 'A logo, badge or lower third that sits on top of everything.'), edit)); return; }
    const cell = c.cells && c.cells.overlay && Array.isArray(c.cells.overlay.ids) ? c.cells.overlay : null;
    const setIds = (ids) => {
      const cells = Object.assign({}, c.cells || {});
      if (ids === null) delete cells.overlay; else cells.overlay = { kind: 'overlays', ids };
      setMood({ cells });
    };
    const label = 'Choose for this screen';
    const change = window.KairoUI.toggle(!!cell, label, (on) => setIds(on ? all.map(o => o.id) : null));
    const list = el('div', 'ss-checks ss-checks-one');
    all.forEach(o => {
      const r = el('label', 'ss-check me-ovrow');
      const cb = el('input'); cb.type = 'checkbox'; cb.disabled = !cell; cb.checked = cell ? cell.ids.includes(o.id) : true;
      cb.addEventListener('change', () => setIds(cb.checked ? cell.ids.concat(o.id) : cell.ids.filter(x => x !== o.id)));
      const pic = el(o.kind === 'video' ? 'video' : 'img', 'ov-thumb');
      pic.src = typeof authedMediaUrl === 'function' ? authedMediaUrl(o.url) : o.url;
      if (o.kind === 'video') { pic.muted = true; pic.preload = 'metadata'; } else pic.alt = '';
      r.append(cb, pic, el('span', '', o.name || 'Overlay'));
      if (!o.live) r.appendChild(el('span', 'ss-dim', 'Off now'));
      list.appendChild(r);
    });
    const hint = el('p', 'ts-props-hint ss-hint', cell ? 'Ticked ones show here while they are on. The rest never do.' : 'Every overlay that is on shows here.');
    box.appendChild(section('Overlays', prop(label, change), hint, list, edit));
  }
  // A shade over the screen's background, under the words (screens_logic.js OVERLAYS), so the words read. It belongs to the background.
  function shadeSection(sc) {
    const { section, prop } = ed.ctx;
    const o = (screenRow(sc.id) || {}).overlay || null;
    const kind = select(S().OVERLAYS.map(k => [k.id, k.name]), o ? o.kind : 'none',
      (v) => setScreen(sc.id, { overlay: v === 'none' ? null : Object.assign({ color: '#000000', opacity: 50 }, o || {}, { kind: v }) }), 'Shade');
    const rows = [prop('Style', kind)];
    if (o) {
      rows.push(prop('Colour', colorInput(o.color, (v) => setScreen(sc.id, { overlay: Object.assign({}, o, { color: v }) }), 'Shade colour')));
      rows.push(prop('Strength', percent(o.opacity, 0, 100, (v) => setScreen(sc.id, { overlay: Object.assign({}, o, { opacity: v }) }), 'Shade strength')));
    }
    return section('Shade', ...rows);
  }
  // The extra text areas on the picture in the middle, with samples in place of the countdown and the time.
  function areasLayer(sc, row) {
    const n = ed.ctx.el('div', 'me-areas');
    n._areas = S().areasOf({ words: row.words });
    const paint = () => { if (n.isConnected) window.KairoScreenAreas.render(n, n._areas, { timer: '12:34', clock: window.KairoScreenAreas.clock(new Date()) }); };
    n._paint = paint;
    new ResizeObserver(paint).observe(n);
    return n;
  }
  // What the box on the picture and the Position settings are about: the verse or song, or the extra area picked.
  function boxTarget(sc, w) {
    const list = w.areas || [], i = /^area:/.test(ed.row) ? (list[Number(ed.row.slice(5))] ? Number(ed.row.slice(5)) : -1) : list.findIndex(a => !a.off && a.shows === ed.row);
    if (i < 0) return { i, area: null, box: boxOf(sc, w), set: (b) => setBox(sc, b), withBox: (b) => Object.assign({}, w, { box: b }) };
    const changed = (b) => Object.assign({}, w, { areas: list.map((a, k) => (k === i ? Object.assign({}, a, { box: b }) : a)) });
    return { i, area: list[i], box: list[i].box, set: (b) => setScreen(sc.id, { words: changed(b) }), withBox: changed };
  }
  // The colour the screen's theme gives its reference.
  const refColour = (sc) => (((themeHere(sc) || {}).layers || []).find(l => l.binding === 'reference') || {}).color;
  // The settings of a layer with a place of its own: the time, a line of text, the countdown or the reference moved on its own.
  function areaSection(sc, w, to) {
    const { el, button, section, prop } = ed.ctx, a = to.area, rows = [];
    const save = (areas, row) => { if (row) ed.row = row; setScreen(sc.id, { words: Object.assign({}, w, { areas }) }); };
    const set = (ch) => save(w.areas.map((x, k) => (k === to.i ? Object.assign({}, x, ch) : x)));
    if (a.shows === 'text') {
      const t = el('textarea', 'setting-input me-area-text'); t.rows = 2; t.maxLength = 200; t.value = a.text || ''; t.setAttribute('aria-label', 'Text');
      t.addEventListener('change', () => set({ text: t.value }));
      rows.push(t);
    }
    rows.push(prop('Colour', colorInput(a.color || (a.shows === 'reference' && refColour(sc)) || '#ffffff', (v) => set({ color: v }), 'Colour')));
    const themes = a.shows === 'timer' || a.shows === 'reference';   // the theme has a place for these too
    rows.push(button(themes ? 'Use the theme’s place' : 'Remove this layer', 'modal-btn secondary me-reset', () => save(w.areas.filter((_, k) => k !== to.i), themes ? null : mainRow())));
    return section(a.shows === 'timer' ? 'Timer' : nameOfArea(a), ...rows);
  }
  // One part of the words (a slide's title, the reference): its own size and colour, over the style the words share.
  function partSection(sc, w, id, title = PARTS[id]) {
    const { el, button, section, prop } = ed.ctx;
    if (id === 'timer') return section('Timer', el('p', 'ts-props-hint ss-hint', 'Sits where its theme puts it.'), button('Give it its own place', 'ts-field-btn', () => addArea(sc, 'timer')));
    const p = (w.parts || {})[id] || {};
    const set = (ch) => setScreen(sc.id, { words: Object.assign({}, w, { parts: Object.assign({}, w.parts || {}, { [id]: ch && Object.assign({}, p, ch) }) }) });
    const layers = (lookHere(sc) || {}).layers || [], roles = S().layerRoles(layers, DW(), DH()), own = layers.find(l => roles.get(l) === id) || {};
    const reset = button('Same as the other words', 'modal-btn secondary me-reset', () => set(null));
    reset.disabled = !Object.keys(p).length;
    const says = { title: 'The heading above a slide’s main words.', small: 'Labels too, on every slide.' }[id];
    return section(title, says && el('p', 'ts-props-hint ss-hint', says), prop('Size', percent(p.size || 100, 40, 250, (v) => set({ size: v }), `${PARTS[id]} size`)),
      prop('Colour', colorInput(p.color || w.color || own.color || '#ffffff', (v) => set({ color: v }), `${PARTS[id]} colour`)), reset,
      id === 'reference' && button('Give it its own place', 'ts-field-btn', () => addArea(sc, 'reference')));
  }
  function wordsStep(sc, box) {
    const { el, section, prop } = ed.ctx;
    const w = wordsOf(sc);
    const base = baseWords(sc);
    const set = (k, v) => setScreen(sc.id, { words: Object.assign({}, w, { [k]: v }) });
    const to = boxTarget(sc, w);
    if (to.area) { box.append(areaSection(sc, w, to), positionSection(sc, w, base)); return; }
    if (['pictures', 'shapes', 'backdrop'].includes(ed.row)) {
      const r = pickedRow(layerGroups(sc));
      box.appendChild(section(r.name, el('p', 'ts-props-hint ss-hint', r.id === 'backdrop' ? 'Its eye on the left counts for every slide.' : 'Its eye on the left also counts for the other slides that have this layer.')));
      return;
    }
    if (ed.row === 'media') {
      // One control: the row's eye on the left. Here, only what it covers.
      const waits = S().mediaWaits(settings, sc.id);
      box.appendChild(section('Media', el('p', 'ts-props-hint ss-hint', `Pictures and videos sent from the Media Bin, and flyers. ${waits ? 'Off until you turn on its eye on the left: this screen has a background of its own or is keyed for a mixer.' : 'Shows unless you turn off its eye on the left.'} The eye works at once.`)));
      return;
    }
    if (PARTS[ed.row] || ed.row === 'timer') { box.appendChild(partSection(sc, w, ed.row)); return; }
    box.appendChild(positionSection(sc, w, base));
    const face = w.font || base.family || 'Manrope';
    const font = select((FONTS.includes(face) ? FONTS : [face, ...FONTS]).map(f => [f, f]), face, (v) => set('font', v), 'Font');
    const weight = select(WEIGHTS.map(([v, l]) => [String(v), l]), String(w.weight || base.weight || 500), (v) => set('weight', Number(v)), 'Weight');
    const size = percent(w.size || 100, 40, 250, (v) => set('size', v), 'Text size');
    const fill = select([['solid', 'Solid colour'], ['gradient', 'Gradient']], w.gradient ? 'gradient' : 'solid',
      (v) => set('gradient', v === 'gradient' ? defaultGradient(w.color || base.color) : undefined), 'Fill');
    const fillRows = [prop('Fill', fill)];
    if (!w.gradient) fillRows.push(prop('Colour', colorInput(w.color || base.color || '#ffffff', (v) => set('color', v), 'Text colour')));
    else if (typeof gradientEditorRows === 'function') {
      // The theme editor's gradient points editor. It edits while dragging, so the screen is saved and repainted
      // without redrawing this panel under the pointer.
      const g = { gradientStops: w.gradient.stops.map(x => Object.assign({}, x)), angle: w.gradient.angle };
      fillRows.push(...gradientEditorRows(g, () => quietWords(sc.id, { gradient: { stops: g.gradientStops.map(x => ({ pos: x.pos, color: x.color })), angle: g.angle ?? 135 } })));
    }
    const caps = window.KairoUI.toggle(w.upper !== undefined ? w.upper : base.transform === 'uppercase', 'Capitals', (on) => set('upper', on));
    const shadow = window.KairoUI.toggle(w.shadow !== undefined ? w.shadow : !!base.shadow, 'Shadow', (on) => set('shadow', on));
    // Only Screen layout restyles a slide's words, so only there can they keep their fonts: each text its own (owner, 26 Dec 2026).
    const ownFonts = mainRow() === 'slide' && !(liveNow() || {}).song && ed.ctx.slidesAs() === 'screen';
    const fonts = ownFonts && w.ownFonts ? [] : [prop('Font', font), prop('Weight', weight)];
    if (ownFonts) fonts.unshift(prop('Slide’s own fonts', window.KairoUI.toggle(!!w.ownFonts, 'Slide’s own fonts', (on) => setScreen(sc.id, { words: Object.assign({}, w, { way: 'screen', plain: true, ownFonts: on || undefined }) }))));
    const reset = ed.ctx.button('Use the theme’s style', 'modal-btn secondary me-reset', () => setScreen(sc.id, { words: KEPT.some(k => w[k]) ? Object.fromEntries(KEPT.map(k => [k, w[k]])) : null }), 'Back to the style this screen’s theme gives its text');
    reset.disabled = !Object.keys(w).some(k => !KEPT.includes(k));
    box.appendChild(section('Text style', el('p', 'ts-props-hint ss-hint', 'Scripture, slides and songs share this.'), ...fonts, prop('Size', size), ...fillRows, prop('Capitals', caps), prop('Shadow', shadow), reset));
  }
  function defaultGradient(from) {
    const p = (window.KairoGradients || [])[0];
    if (p && Array.isArray(p.stops) && p.stops.length >= 2) return { stops: p.stops.map(x => ({ pos: x.pos, color: x.color })), angle: p.angle ?? 135 };
    return { stops: [{ pos: 0, color: from && /^#[0-9a-f]{6}$/i.test(from) ? from : '#ffffff' }, { pos: 100, color: '#f5421a' }], angle: 90 };
  }
  // Saves a change to a screen's words and repaints the middle only (for controls that are being dragged).
  let quietTimer = null;
  function quietWords(id, change) {
    const c = mood();
    const words = { words: Object.assign({}, (screenRow(id) || {}).words || {}, change) }, part = withPart(c, id, words);
    remember(id, words);
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => {
      if (!ed) return;
      ed.ctx.edit(ed.id, part);
      const old = ed.root.querySelector('.me-center');
      if (old) old.replaceWith(canvas(mood()));
    }, 120);
  }
  // The text box: where the verse and its reference sit on this screen. Set as Theme Studio sets a box: align to the
  // screen's edges, X / Y / W / H in the screen's pixels, or drag it (and its corner) on the screen in the middle.
  // Kept as parts of the screen (screens_logic.js cleanWords box).
  // What the box is measured on: the screen, or the canvas its words go across.
  function areaOf(sc) { const a = sharing(sc.id); return a ? { w: a.canvas.width, h: a.canvas.height } : ed.ctx.sizeOf(sc); }
  function boxOf(sc, w) {
    if (w.box) return w.box;
    if (w.place && S().placeBox(w.place)) return S().placeBox(w.place);
    const W = window.KAIRO_DESIGN_W || 1920, H = window.KAIRO_DESIGN_H || 1080;
    // A slide's own texts move as one block (screens_logic.js groupInto): the box goes round them all.
    const alone = ed.row === 'slide' && aloneHere(sc, w), on = alone && alone.look.layers.find(l => l.within);
    if (on) return Object.assign({}, on.within);
    const own = ed.row === 'slide' && !alone ? slideLayers(sc).filter(x => x.kind === 'text' && x.layer.pos && x.layer.binding !== 'verse').map(x => Object.assign({}, x.layer.pos, { h: S().textTall(x.layer) })) : [];
    if (own.length) {
      const in1 = (n) => Math.max(0, Math.min(1, n));   // a text box can run past the slide's edge
      const x = in1(Math.min(...own.map(q => q.x)) / W), y = in1(Math.min(...own.map(q => q.y)) / H);
      return { x, y, w: Math.max(0.05, in1(Math.max(...own.map(q => q.x + q.w)) / W) - x), h: Math.max(0.05, in1(Math.max(...own.map(q => q.y + q.h)) / H) - y) };
    }
    const look = themeHere(sc);
    const text = (look && look.layers || []).filter(l => l.type === 'text');
    const l = text.find(x => x.binding === 'verse') || text[0];
    if (l && l.pos && l.pos.w > 0) return { x: l.pos.x / W, y: l.pos.y / H, w: l.pos.w / W, h: Math.max(0.1, (l.pos.h || H * 0.3) / H) };
    return { x: 0.06, y: 0.3, w: 0.88, h: 0.4 };
  }
  function setBox(sc, b) {
    const row = screenRow(sc.id) || {};
    const words = Object.assign({}, row.words || {}, { box: b });
    delete words.place;
    if (!b) delete words.box;
    setScreen(sc.id, { words: Object.keys(words).length ? words : null });
  }
  function positionSection(sc, w, base) {
    const { el, section, prop } = ed.ctx;
    const z = areaOf(sc);
    const to = boxTarget(sc, w), b = to.box;
    const put = (change) => to.set(Object.assign({}, b, change));
    const align = el('div', 'ts-align-group');
    if (typeof tsAlignIconBtn === 'function') {
      [['left', { x: 0 }], ['h-center', { x: (1 - b.w) / 2 }], ['right', { x: 1 - b.w }],
       ['top', { y: 0 }], ['v-center', { y: (1 - b.h) / 2 }], ['bottom', { y: 1 - b.h }]].forEach(([k, ch]) => align.appendChild(tsAlignIconBtn(k, () => put(ch))));
    }
    const px = (key, label, of, min) => ed.ctx.numBox(label, Math.round(b[key] * of), { min, max: of * 2, onChange: (v) => put({ [key]: v / of }) });
    const rows = [align,
      ed.ctx.pair(px('x', 'X', z.w, -z.w), px('y', 'Y', z.h, -z.h)),
      ed.ctx.pair(px('w', 'W', z.w, 20), px('h', 'H', z.h, 20))];
    const aligned = to.area ? to.area.align || 'center' : w.align || base.align || 'center';
    const setAlign = (v) => setScreen(sc.id, { words: Object.assign({}, w, to.area ? { areas: w.areas.map((a, k) => (k === to.i ? Object.assign({}, a, { align: v }) : a)) } : { align: v }) });
    rows.push(prop('Align', toggleGroup([['left', 'Left'], ['center', 'Centre'], ['right', 'Right']], aligned, setAlign, 'Text align')));
    if (!to.area && (w.box || w.place)) {
      rows.push(ed.ctx.button('Use the theme’s place', 'ts-field-btn', () => setBox(sc, null), 'Put the words back where the screen’s theme puts them'));
      // Long slides shrink to fit the box: say how many of the playlist's come out too small to read here.
      const fit = window.KairoService?.slidesTooSmallIn?.(w, ed.ctx.sizeOf(sc));
      if (fit && fit.small) rows.push(el('p', 'me-fit-warn', `${fit.small} of ${fit.all} slides in this playlist come out too small to read in this box. Make the box bigger, or split the long slides.`));
    }
    return section('Position', ...rows);
  }
  // The text box on the screen picked, with the theme editor's handles: drag it to move, pull a corner or side to size it.
  // Its edges and middle catch on the screen's edges and centre, with a line shown where they do; saved when let go.
  function boxHandle(box, sc, words) {
    const { el } = ed.ctx;
    const w = (screenRow(sc.id) || {}).words || {};
    const z = areaOf(sc);
    const to = boxTarget(sc, w);
    let b = Object.assign({}, to.box);
    box.classList.add('me-shaping');
    const t = el('div', 'me-tbox');
    t.title = 'Drag to move the text; pull a handle to size the box';
    ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'].forEach((dir) => { const h = el('span', `ts-handle ts-handle-${dir}`); h.dataset.dir = dir; t.appendChild(h); });
    const place = () => Object.assign(t.style, { left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` });
    place();
    let marks = [], frame = 0;
    const clear = () => { marks.forEach(n => n.remove()); marks = []; };
    const show = (lines, dir) => {
      clear();
      lines.forEach((l) => { const n = el('div', `ts-guide ts-guide-${l.axis === 'x' ? 'v' : 'h'}`); n.style[l.axis === 'x' ? 'left' : 'top'] = `${l.at * 100}%`; marks.push(n); });
      const tag = el('div', 'ts-drag-badge', dir ? `${Math.round(b.w * z.w)} × ${Math.round(b.h * z.h)}` : `X ${Math.round(b.x * z.w)}   Y ${Math.round(b.y * z.h)}`);
      tag.style.left = `${(b.x + b.w / 2) * 100}%`;
      tag.style.top = `${Math.min(0.94, b.y + b.h + 0.04) * 100}%`;
      marks.push(tag);
      box.append(...marks);
    };
    const redraw = () => {
      frame = 0;
      const now = to.withBox(b), shown = box.querySelector(':scope > .me-areas');
      if (shown) { shown._areas = S().areasOf({ words: now }); shown._paint(); }
      if (to.area && to.area.shows !== 'reference') return;
      const look = styledLook(sc, now);
      if (!look) return;
      words._look = Object.assign({}, look, { layers: frontOf(look, liveNow(), words._bg) });
      paintLook(words);
    };
    t.addEventListener('click', (e) => e.stopPropagation());
    t.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      const dir = e.target.dataset.dir || '';
      const r = box.getBoundingClientRect();
      ed.shaping = true;
      const from = Object.assign({}, b), x0 = e.clientX, y0 = e.clientY;
      const move = (ev) => {
        const next = S().shapeBox(from, dir, (ev.clientX - x0) / r.width, (ev.clientY - y0) / r.height, 6 / r.width, 6 / r.height);
        b = next.box;
        place();
        show(next.lines, dir);
        if (!frame) frame = requestAnimationFrame(redraw);
      };
      const up = () => {
        if (ed) ed.shaping = false;
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
        cancelAnimationFrame(frame); frame = 0;
        clear();
        if (b.x !== from.x || b.y !== from.y || b.w !== from.w || b.h !== from.h) to.set(b);
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    });
    box.appendChild(t);
  }
  // The theme's own style for the screen's main words, to show in the controls before the mood changes it.
  function baseWords(sc) {
    const alone = aloneHere(sc, wordsOf(sc)), look = alone ? alone.look : lookHere(sc);
    const text = (look && look.layers || []).filter(l => l.type === 'text');
    const main = text.slice().sort((a, b) => String(b.customText || '').length - String(a.customText || '').length)[0];   // a live slide's own words
    const l = text.find(x => x.binding === 'verse') || main || {};
    const f = l.font || {};
    return { family: f.family, weight: f.weight, transform: f.transform, color: l.color, align: l.align, shadow: l.shadow && l.shadow.enabled };
  }
  // ── Small controls, in the theme editor's style ──
  function select(options, value, onChange, label) {
    const s = ed.ctx.el('select', 'ts-select');
    s.setAttribute('aria-label', label);
    options.forEach(([v, l]) => s.appendChild(new Option(l, v)));
    s.value = value;
    s.addEventListener('change', () => onChange(s.value));
    return s;
  }
  // The theme editor's colour field (theme_studio_fields.js): its swatch and hex code.
  function colorInput(value, onChange, label) {
    if (typeof colorField === 'function') return colorField(value, onChange, label);
    const i = ed.ctx.el('input');
    i.type = 'color'; i.value = value; i.setAttribute('aria-label', label);
    i.addEventListener('change', () => onChange(i.value));
    return i;
  }
  const toggleGroup = (...args) => window.KairoUI.segmented(...args);
  const percent = (value, min, max, onChange, title) => ed.ctx.numBox('', value, { min, max, unit: '%', title, onChange });

  const style = document.createElement('style');
  style.textContent = `
    .me { position: fixed; inset: 0; z-index: 900; display: grid; place-items: center; }
    .me-shade { position: absolute; inset: 0; background: rgba(0,0,0,0.6); }
    .me-box { position: relative; width: min(1320px, calc(100vw - 48px)); height: min(860px, calc(100vh - 48px)); display: flex; flex-direction: column; overflow: hidden; background: var(--bg); border: 1px solid var(--border-md); border-radius: var(--radius-lg); box-shadow: 0 24px 80px rgba(0,0,0,0.55); }
    .me-body { flex: 1; min-height: 0; display: grid; grid-template-columns: 280px minmax(0, 1fr) 280px; }
    .me-steps { border-right: 1px solid var(--border); padding: 14px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
    .me-center { position: relative; min-width: 0; min-height: 0; overflow: hidden; background: var(--bg-hover); border-right: 1px solid var(--border); display: flex; }
    .me-props { min-width: 0; padding: 14px var(--space-4); overflow-y: auto; }
    .me-top { flex: none; display: flex; align-items: center; gap: var(--space-3); padding: var(--space-2) var(--space-4); border-bottom: 1px solid var(--border); }
    .me-title { margin: 0; font-size: var(--fs-lg); font-weight: 600; }
    .me-top > .modal-close-btn { margin-left: auto; }
    .me-canvas { flex: 1; min-width: 0; display: flex; flex-direction: column; padding: var(--space-4) var(--space-6) var(--space-5); gap: var(--space-3); }
    .me-cbar { flex: none; display: flex; align-items: center; justify-content: space-between; }
    .me-room { flex: 1; min-height: 0; display: flex; flex-wrap: wrap; align-content: center; justify-content: center; gap: 20px; overflow: hidden; }
    .me-scr, .me-joined { position: relative; flex: none; max-width: 100%; border-radius: var(--radius-sm); overflow: hidden; background: #000; }
    .me-scr { cursor: pointer; outline: none; }
    .me-scr.me-part { background: transparent; border-radius: 0; }
    .me-bg { position: absolute; inset: 0; }
    .me-scr:has(.pp-fills) > .me-bg { inset: 1px; }   /* no hairline of it round a slide that covers it */
    .me-bg > * { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
    .me-bg-none { background: repeating-linear-gradient(45deg, #0d0d0f 0 12px, #121215 12px 24px); }
    .me-ov, .me-areas { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
    .me-area-text { width: 100%; resize: vertical; }
    .me-look { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
    .me-tag { position: absolute; left: 6px; bottom: 6px; font-size: var(--fs-xs, 11px); padding: 2px 6px; border-radius: 4px; background: rgba(0,0,0,0.6); color: #fff; pointer-events: none; }
    .me-tag-joined { left: auto; right: 6px; }
    .me-tbox { position: absolute; box-sizing: border-box; background: rgba(255,255,255,0.08); cursor: move; touch-action: none; }
    .me-scr.me-shaping, .me-joined.me-shaping { overflow: visible; }
    .me-shaping > .me-bg, .me-shaping > .me-ov, .me-shaping > .me-look { border-radius: inherit; overflow: hidden; }
    .me-layer { display: flex; align-items: center; border-radius: var(--radius-sm); }
    .me-layer:hover { background: var(--bg-hover); }
    .me-layer.active { background: var(--selected-dim); box-shadow: inset 0 0 0 1px var(--border-md); }
    .me-layer-name { flex: 1; min-width: 0; display: flex; align-items: center; gap: var(--space-2); padding: 7px 0 7px 10px; border: 0; border-radius: inherit; background: none; color: var(--text); font: inherit; font-size: var(--fs-md); text-align: left; cursor: pointer; }
    .me-layer-name span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .me-layer.active .me-said { font-weight: 700; }
    .me-layer-name .me-said:has(+ .me-says) { flex: none; }
    .me-layer-name .me-says { flex: 1; min-width: 0; }
    .me-layer .me-layer-name { padding-left: 30px; color: var(--text-2); }
    .me-layer.active .me-layer-name { color: var(--text); }
    .me-kind { flex: none; width: 18px; height: 18px; display: grid; place-items: center; border-radius: 4px; background: var(--bg-hover); color: var(--text-3); font-size: 10px; font-weight: 700; }
    .me-note { display: flex; flex-direction: column; gap: var(--space-2); }
    .me-fit-warn { margin: 0; color: #ffcb6b; font-size: var(--fs-xs); line-height: 1.4; }
    .ss-props .me-note .theme-pick > span:not([class]) { display: inline; }
    .me-group { display: flex; align-items: center; gap: var(--space-2); width: 100%; padding: 8px 8px 8px 10px; border: 0; border-radius: var(--radius-sm); background: none; color: var(--text); font: inherit; font-size: var(--fs-md); text-align: left; cursor: pointer; }
    .me-group.open { font-weight: 600; }
    .me-group-name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .me-chevron { flex: none; color: var(--text-2); transition: transform 0.15s ease; }
    .me-group.open .me-chevron { transform: rotate(180deg); }
    @media (prefers-reduced-motion: reduce) { .me-chevron { transition: none; } }
    .me-layer-off .me-layer-name { opacity: 0.55; }
    .me-eye { flex: none; width: 28px; height: 28px; display: grid; place-items: center; border: 0; border-radius: var(--radius-sm); background: none; color: var(--text-2); cursor: pointer; }
    .me-eye:hover:not(:disabled) { color: var(--text); }
    .me-layer-off .me-eye { color: var(--text-3); }
    .me-eye:disabled { opacity: 0.4; cursor: default; }
    .me-steps .me-add { margin: var(--space-1) 0 var(--space-2) 30px; display: flex; gap: var(--space-2); }
    .me-add > button { flex: 1; }
    .me-toggle { display: inline-flex; }
    .me-cbar .me-toggle { flex: none; }
    .me-toggle .toggle-btn { padding: 5px 12px; white-space: nowrap; }
    .me-props .me-toggle .toggle-btn { padding: 5px 6px; }
    .me-props .ts-line-bare > .ts-line-label { overflow-wrap: normal; }
    .me-props .cs-select-dropdown { left: auto; min-width: 100%; width: max-content; max-width: 240px; }   /* the ticked choice on one line */
    .me-hidden { position: absolute; inset: 0; margin: 0; display: grid; place-items: center; padding: var(--space-3); color: var(--text-2); font-size: var(--fs-sm); text-align: center; text-shadow: 0 0 6px #000; pointer-events: none; }
    .me-ways { display: flex; flex-direction: column; padding-left: 20px; }
    .me-way { display: flex; align-items: flex-start; gap: var(--space-2); width: 100%; padding: 7px 8px 7px 10px; border: 0; border-radius: var(--radius-sm); background: none; color: var(--text-2); font: inherit; font-size: var(--fs-md); text-align: left; cursor: pointer; }
    .me-way:hover:not(:disabled) { background: var(--bg-hover); }
    .me-way:disabled { opacity: 0.55; cursor: default; }
    .me-way[aria-checked="true"] { color: var(--text); }
    .me-way-dot { flex: none; box-sizing: border-box; width: 14px; height: 14px; margin-top: 2px; border-radius: 50%; border: 1.5px solid var(--text-3); }
    .me-way[aria-checked="true"] .me-way-dot { border: 4.5px solid var(--accent); }
    .me-way-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; line-height: 1.35; }
    .me-layer .me-advanced { padding-left: 30px; color: var(--text-2); font-weight: 400; }
    .me-reset { width: 100%; margin-top: var(--space-2); }
    .me-on-words { cursor: text; }
    /* Narrower windows: slimmer side columns, then the layers above the canvas and the settings under it. */
    @media (max-width: 1180px) {
      .me-body { grid-template-columns: 250px minmax(0, 1fr) 250px; }
      .me-layer-name .ss-dim { display: none; }
    }
    @media (max-width: 900px) {
      .me-box { width: calc(100vw - 24px); height: calc(100vh - 24px); }
      .me-body { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(180px, 1fr) minmax(0, 1fr); }
      .me-steps { max-height: 232px; border-right: none; border-bottom: 1px solid var(--border); padding: 8px; }
      .me-steps > .ls-title { display: none; }
      .me-center { border-right: none; border-bottom: 1px solid var(--border); }
      .me-canvas { padding: var(--space-3); }
      }
  `;
  document.head.appendChild(style);

  window.KairoMoodEditor = { open, close, isOpen, redraw: () => { if (ed) draw(); }, SAMPLE: { verseText: SAMPLES.bible.text, referenceText: SAMPLES.bible.ref, translatedText: '' } };
})();
