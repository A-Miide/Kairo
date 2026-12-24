// ── Motion graphics ───────────────────────────────────────────────────────
// A 'motion' layer (motion_graphics.js) is drawn from shapes and CSS, so every
// element of it is editable here: which graphic it is, each of its colours
// (add, remove, recolour), and the kind's own controls — count, size, speed,
// softness, direction… — all built from the kind's parameter list, so a new
// kind gets its controls without new UI code. Position and size come from
// Layout like any layer.
function renderMotionProps(panel, layer) {
  const M = window.KairoMotion;
  layerNameSection(panel, layer);
  renderLayoutProps(panel, layer);
  if (!M) return;

  // Edited as a normalized copy, stored back only when something changes —
  // just opening the layer mustn't rewrite it (in Full-scale edit that would
  // pin the theme's graphic to this slide).
  const g = M.normalize(layer.graphic);
  const kind = M.kind(g.kind);
  const changed = () => { layer.graphic = g; up(); };

  // Which graphic — switching keeps the colours the operator already chose
  // where the new kind can use them. A layer still named after its old kind
  // follows the new one; a name the operator typed stays.
  const pickKind = (v) => {
    const wasDefaultName = layer.name === kind.label;
    layer.graphic = M.switchKind(g, v);
    if (wasDefaultName) layer.name = M.kind(v).label;
    up(); renderProps();
  };
  const family = (id, label) => ({ label, options: M.kinds().filter(k => k.family === id).map(k => ({ label: k.label, value: k.id })) });
  const blurb = document.createElement('div');
  blurb.className = 'ts-motion-blurb';
  blurb.textContent = kind.blurb;
  panel.appendChild(section('props', 'Motion',
    fieldRow([makeGroupedSelect([
      family('ambient', 'Moving backgrounds'),
      family('timer', 'Countdown'),
      family('element', 'Hand-drawn'),
    ], g.kind, pickKind)]),
    blurb));

  // Colours — one swatch per element colour, named where the kind names them.
  const colors = document.createElement('div');
  colors.className = 'ts-motion-colors';
  g.colors.forEach((c, i) => {
    const cell = document.createElement('div');
    cell.className = 'ts-motion-color';
    cell.appendChild(makeColor(c, v => { g.colors[i] = v; changed(); }));
    const lbl = document.createElement('span');
    lbl.textContent = kind.colors.labels?.[i] || `Color ${i + 1}`;
    cell.appendChild(lbl);
    if (g.colors.length > kind.colors.min) {
      const rm = document.createElement('button');
      rm.className = 'ts-motion-color-rm';
      rm.title = 'Remove this colour';
      rm.textContent = '×';
      rm.addEventListener('click', () => { g.colors.splice(i, 1); changed(); renderProps(); });
      cell.appendChild(rm);
    }
    colors.appendChild(cell);
  });
  if (g.colors.length < kind.colors.max) {
    const add = document.createElement('button');
    add.className = 'ts-motion-color-add';
    add.title = 'Add a colour';
    add.textContent = '+';
    add.addEventListener('click', () => {
      g.colors.push(kind.colors.def[g.colors.length % kind.colors.def.length]);
      changed(); renderProps();
    });
    colors.appendChild(add);
  }
  if (kind.colors.max > 0) panel.appendChild(section('props', 'Colors', fieldRow([colors])));

  // The kind's own controls: each choice a dropdown with its name inside, on
  // its own line; numbers and switches as fields, two to a line.
  const rows = [], pair = [];
  const flush = () => { if (pair.length) rows.push(fieldRow(pair.splice(0), { cols: 2 })); };
  kind.params.forEach(p => {
    if (p.type === 'chips') { flush(); rows.push(prop(p.label, makeSelect(p.options, g[p.key], v => { g[p.key] = v; changed(); }))); return; }
    pair.push(p.type === 'range'
      ? numField(p.label, +(+g[p.key]).toFixed(p.step < 1 ? 2 : 0), { min: p.min, max: p.max, step: p.step, unit: p.unit || '', onChange: v => { g[p.key] = v ?? p.min; changed(); } })
      : toggleField(p.label, !!g[p.key], v => { g[p.key] = v; changed(); }));
    if (pair.length === 2) flush();
  });
  // …and, last, Shuffle: a new arrangement of the same elements, for the
  // kinds scattered at random. (Opacity is in the Layers panel.)
  if (kind.shuffle) pair.push(fieldBtn('Shuffle', () => { g.seed = M.newSeed(); changed(); }, 'A new arrangement of the same elements'));
  flush();
  panel.appendChild(section('props', kind.label, ...rows));
}

// The shell the Design gallery opens in: a titled panel over
// the editor that closes on its Close button, a click outside it, or Esc.
// Returns the scrolling body to fill, and a group(label, hint) that adds a
// labelled grid of tiles to it.
let galleryEl = null;
function closeGallery() { galleryEl?.remove(); galleryEl = null; }
function openGalleryShell(title) {
  closeGallery();
  const overlay = document.createElement('div');
  overlay.className = 'ts-media-picker-overlay';
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeGallery(); });
  const panel = document.createElement('div');
  panel.className = 'ts-media-picker-panel ts-motion-gallery';
  const header = document.createElement('div');
  header.className = 'ts-media-picker-header';
  header.innerHTML = '<span></span>';
  header.querySelector('span').textContent = title;
  const closeBtn = document.createElement('button');
  closeBtn.className = 'modal-close-btn';
  closeBtn.innerHTML = `${window.KairoUI.icon('close', 14)}<span>Close</span>`;
  closeBtn.addEventListener('click', closeGallery);
  header.appendChild(closeBtn);
  panel.appendChild(header);
  const body = document.createElement('div');
  body.className = 'ts-motion-gallery-body';
  panel.appendChild(body);
  overlay.appendChild(panel);
  document.body.appendChild(overlay);
  galleryEl = overlay;
  const group = (label, hint, gridClass = '') => {
    const h = document.createElement('div');
    h.className = 'ts-motion-family';
    h.innerHTML = '<span></span><em></em>';
    h.querySelector('span').textContent = label;
    h.querySelector('em').textContent = hint;
    body.appendChild(h);
    const grid = document.createElement('div');
    grid.className = 'ts-motion-grid' + (gridClass ? ' ' + gridClass : '');
    body.appendChild(grid);
    return grid;
  };
  return { body, group };
}
// A gallery tile: its picture (art(el) paints it), a name and a line under it.
function galleryTile(grid, { name, blurb, art, active, onPick }) {
  const t = document.createElement('button');
  t.className = 'ts-motion-tile' + (active ? ' active' : '');
  const a = document.createElement('div');
  a.className = 'ts-motion-tile-art';
  const label = document.createElement('div');
  label.className = 'ts-motion-tile-label';
  label.innerHTML = '<strong></strong><span></span>';
  label.querySelector('strong').textContent = name;
  label.querySelector('span').textContent = blurb;
  t.appendChild(a); t.appendChild(label);
  t.addEventListener('click', () => { closeGallery(); onPick(); });
  grid.appendChild(t);
  // Painted once in the page, so a slide painted to fit (a template) takes
  // the tile's real size rather than a stand-in's.
  art(a);
}

// No browsable "Motion" gallery of pre-built graphics (rings, doodles,
// drifting backgrounds) any more — the owner's call, 2026-09-30: a curated
// library of decorative templates "doesn't add value" next to a model that
// can just design the motion a slide actually needs (the Animate tab, and
// the idle/build craft in motion_graphics.js). A theme that already has a
// 'motion'-type layer (an older theme, or the announcement pack) keeps
// rendering and editing exactly as before — renderMotionProps, paintLayer
// and every other reader of type:'motion' are unchanged; only the add-a-new-
// one gallery and its button are gone.

// The theme's (or slide's) canvas fill, made if it has none.
// The theme's Background shape (its colour, gradient or picture), made just above the canvas if it has none.
function canvasFillLayer() {
  if (!activeLook) return null;
  let back = activeLook.layers.find(l => l.role === 'backdrop');
  if (!back) {
    let canvas = baseBgLayer();
    if (!canvas) { canvas = { id: 'canvas', type: 'background', name: 'Canvas', visible: true, fill: 'none' }; activeLook.layers.unshift(canvas); }
    const id = activeLook.layers.some(l => l.id === 'bg') ? 'bg-' + Date.now() : 'bg';
    back = { id, type: 'background', name: 'Background', role: 'backdrop', visible: true, fill: 'solid', color: '#000000', color2: '#000000', opacity: 100, angle: 0, radius: 0,
      pos: { x: 0, y: 0, w: TS_DESIGN_W, h: TS_DESIGN_H } };
    activeLook.layers.splice(activeLook.layers.indexOf(canvas) + 1, 0, back);
  }
  return back;
}
// A chosen background has to show: a full-canvas picture or tint above it (the Warm themes' photo) would cover or
// recolour it, so it is switched off. It stays in the Layers list, and a see-through shade stays on.
function uncoverBackground(back) {
  const above = activeLook.layers.slice(activeLook.layers.indexOf(back) + 1);
  const covering = above.filter(l => l.visible !== false && (l.opacity ?? 100) === 100 && isFullScreenFill(l, TS_DESIGN_W, TS_DESIGN_H));
  covering.forEach(l => { l.visible = false; });
  if (covering.length) renderLayersList();
}
function afterCanvasFill(bg) {
  // A chosen background has to show: a see-through canvas (every new theme's) hides it. 'none', not a colour of its
  // own: saving would move a canvas colour onto the Background, over the choice just made (splitCanvasFill).
  const canvas = bg?.role === 'backdrop' && baseBgLayer();
  if (canvas && canvas.fill === 'transparent') { canvas.fill = 'none'; delete canvas.fillBefore; }
  if (bg?.role === 'backdrop') uncoverBackground(bg);
  activeLayer = bg; multiSelectedLayerIds.clear();
  activePropsTab = 'props';
  up(); renderLayersList(); renderProps(); renderThemeCanvasSizeSelect();
}

// The gallery of backgrounds: the bundled ones, the operator's own picture, or nothing behind the content. A background
// fills the canvas of the theme (or slide) being edited. From a countdown's "+ Add Slide" each choice adds a slide: a
// background under a blank countdown, or the countdown on its own.
function openDesignGallery({ addSlideFor = null } = {}) {
  const current = addSlideFor ? null : (activeLook?.layers.find(l => l.role === 'backdrop') || baseBgLayer());
  const { group } = openGalleryShell(addSlideFor ? 'Add a slide' : 'Background');
  const pool = group('Backgrounds', addSlideFor ? 'A blank countdown slide on it' : 'Ship with Kairo — any theme or slide can use them', 'ts-bg-gallery-grid');
  (window.KairoBackgrounds || []).forEach(bg => galleryTile(pool, {
    name: bg.name,
    blurb: bg.tone === 'light' ? 'Light — use dark text' : bg.tags.join(' · ').replace(/^./, c => c.toUpperCase()),
    art: a => { a.style.background = `url("${bg.thumb}") center / cover no-repeat ${bg.color || '#000'}`; },
    active: current?.fill === 'image' && current.src === bg.src,
    onPick: () => {
      if (addSlideFor) { addTimerSlide(addSlideFor, blankSceneOn(bg)); return; }
      const c = canvasFillLayer(); if (!c) return; useBackground(c, bg); delete c.fillBefore; afterCanvasFill(c);
    },
  }));
  if (addSlideFor) {
    galleryTile(group('Other', 'The countdown on its own', 'ts-bg-gallery-grid'), {
      name: 'Blank', blurb: 'The countdown, centred',
      art: a => paintTemplateTile(a, defaultSceneLayers()),
      onPick: () => addTimerSlide(addSlideFor),
    });
    return;
  }
  const other = group('Other', 'Your own picture, or nothing behind the content', 'ts-bg-gallery-grid');
  galleryTile(other, {
    name: 'Your own image…', blurb: 'Fills the canvas, cropped to fit',
    art: a => { a.classList.add('ts-bg-tile-own'); a.textContent = '+'; },
    active: current?.fill === 'image' && !!current.src && !/^backgrounds\//.test(current.src),
    onPick: () => { const c = canvasFillLayer(); if (c) pickOwnBackground(c, () => { delete c.fillBefore; afterCanvasFill(c); }); },
  });
  galleryTile(other, {
    name: 'None', blurb: 'Nothing behind the content',
    art: a => a.classList.add('ts-bg-tile-none'),
    active: !current || current.fill === 'transparent',
    onPick: () => {
      // Nothing behind the content: no Background shape, and the canvas see-through.
      if (!activeLook) return;
      activeLook.layers = activeLook.layers.filter(l => l.role !== 'backdrop');
      const c = baseBgLayer(); if (c) c.fill = 'transparent';
      afterCanvasFill(c || activeLook.layers[0]);
    },
  });
}
// A whole slide painted to fit its tile (paintLookLayers scales to the tile's
// own width; the themes list's fixed-size thumbnail would sit in a corner).
function paintTemplateTile(tile, layers) {
  window.KairoService.paintLookLayers(tile, { layers }, {}, { verseText: '', referenceText: '', translatedText: '', timerText: '10:00' });
}
// A countdown's blank slide, on one of the bundled backgrounds.
function blankSceneOn(bg) {
  const layers = defaultSceneLayers();
  const canvas = layers.find(l => l.type === 'background' && !l.pos);
  if (canvas) useBackground(canvas, bg);
  return { id: 'scene-' + Date.now(), name: bg.name, durationSec: 60, layers };
}

// The canvas plays a look's reveal once, when the look (or its reveal) is picked; editing it afterwards (a colour, a
// size) redraws it in place, so a change is seen as it is made instead of hidden behind the entrance again.
let canvasReveal = '';
function canvasRevealShown(look) {
  const key = `${look?.id}|${look?.textAnimation}`;
  const shown = canvasReveal === key;
  canvasReveal = key;
  return shown;
}

// How the verse text reveals as it goes up (KairoWordSplit), separate from the
// transition between slides — the theme's setting, shown with the type of the
// layer it moves (one showing the verse or lyrics). Its speed, and the colour
// and intensity only the reveals that use them get.
const TEXT_REVEALS = [
  { label: 'None', value: 'none' },
  { label: 'Word', value: 'word-in', title: 'Bold per-word reveal' },
  { label: 'Activate', value: 'activate', title: 'Each word flashes from dim to fully lit' },
  { label: 'Karaoke', value: 'karaoke', title: 'Sing-along chase: each word snaps lit in turn' },
  { label: 'Typewriter', value: 'typewriter', title: 'Types out one character at a time' },
  { label: 'Impact', value: 'impact', title: 'Captions where keywords pop bigger, bolder, highlighted' },
  { label: 'Bold Caption', value: 'bold-caption', title: 'Stacked short lines; an occasional word pops much bigger' },
  { label: 'Bounce', value: 'bounce', title: 'Springy pop-on, higher-energy than Word' },
  { label: 'Highlight Box', value: 'highlight-box', title: 'A highlight-coloured box slides under each word in turn' },
  { label: 'Shimmer', value: 'shimmer', title: 'A soft sheen sweeps across the line once' },
  { label: 'Stacked', value: 'stacked', title: 'Lyrics as one block: every line sized to the same width, short lines big, even gaps' },
  { label: 'Stacked, two-tone', value: 'stacked-two-tone', title: 'The stacked look with its last part in the highlight colour' },
  { label: 'Slide in', value: 'slide-in', title: 'Lines come in from alternate sides and stop; at the next slide they carry on out as the new ones come in' },
  { label: 'Fit lines', value: 'fit-rows', title: 'Your lines kept, one to a row, all one size: fits a strip, a wide screen, a square or a tall one' },
];
function revealRows() {
  const anim = activeLook.textAnimation || 'none';
  const set = (key, v) => { activeLook[key] = v; scheduleThemeAutosave(); renderPreview(); };
  const rows = [prop('Reveal', makeSelect(TEXT_REVEALS, anim, v => {
    activeLook.textAnimation = v === 'none' ? null : v;
    scheduleThemeAutosave(); renderPreview(); renderProps();
  }))];
  if (anim === 'none') return rows;
  const kids = [numField('Speed', activeLook.textAnimationSpeed || 1, { min: 0.3, max: 2.5, step: 0.1, unit: '×', onChange: v => set('textAnimationSpeed', v ?? 1) })];
  if (['impact', 'karaoke', 'highlight-box'].includes(anim)) kids.push(swatchField('Highlight', activeLook.textHighlightColor || '#ffd23f', v => set('textHighlightColor', v)));
  if (['impact', 'bold-caption'].includes(anim)) kids.push(numField('Intensity', activeLook.textAnimationIntensity ?? 1, { min: 0.5, max: 2, step: 0.1, unit: '×', onChange: v => set('textAnimationIntensity', v ?? 1) }));
  rows.push(fieldRow(kids, { cols: Math.max(2, kids.length) }));
  return rows;
}

// Text layer properties — laid out as a design tool's text inspector: what the
// layer shows (Layout tab), then its position, then the type — family; weight
// and size; line and letter spacing; alignment, italic and case — and its
// colour (Style), its shadow and outline (Effects).
// An element imported from ProPresenter has no font settings of its own (pp_render.js draws it as it
// was designed); the text panel would fail on it. Name, position, size and rotation are what can change.
function renderPPProps(panel, layer) {
  const nameInp = document.createElement('input');
  nameInp.type = 'text'; nameInp.className = 'ts-prop-input';
  nameInp.value = layer.name || ''; nameInp.placeholder = 'Layer name';
  nameInp.addEventListener('input', () => { layer.name = nameInp.value; renderLayersList(); });
  const note = document.createElement('p');
  note.className = 'setting-hint';
  note.textContent = 'Imported from ProPresenter and drawn as it was designed. Move, resize and rotate it here.';
  panel.appendChild(section('layer', null, prop('Name', nameInp), note));
  renderLayoutProps(panel, layer);
}

// A second way to bind a theme's text to scripture: by the layer's name. A text layer named
// "Verse" shows the verse, "Reference" its reference, "Translation" the verse translated (and
// "Countdown" the timer), the same as choosing it under Shows. Renaming it to anything else makes
// it typed text again, if its name was what bound it. Themes only: a slide's own layers keep theirs.
const NAME_BINDINGS = [
  [/^(verse|verses|scripture|scripture text|bible|bible text|bible verse|lyrics|words)$/i, 'verse'],
  [/^(reference|ref|scripture reference|verse reference|bible reference)$/i, 'reference'],
  [/^(translation|translated|translated verse|verse translated|second language)$/i, 'verse_translated'],
  [/^(number|slide number|verse number)$/i, 'number'],
  [/^(heading|slide heading)$/i, 'heading'],
  [/^(countdown|timer)$/i, 'timer'],
];
function bindingForName(name) {
  const n = String(name || '').trim();
  return (NAME_BINDINGS.find(([re]) => re.test(n)) || [])[1] || null;
}
function applyNameBinding(layer) {
  if (tsMode === 'item' || layer.type !== 'text' || (activeLook && activeLook.groupId === 'grp-monitor')) return false;
  const b = bindingForName(layer.name);
  if (b && layer.binding !== b) { layer.binding = b; layer.boundByName = true; return true; }
  if (!b && layer.boundByName) { layer.binding = 'custom'; delete layer.boundByName; return true; }
  return false;
}
// Under the name of a theme's typed-text layer: name it to show scripture there.
function nameBindingPrompt(layer, onPick) {
  const row = document.createElement('div');
  row.className = 'ts-name-bind';
  row.append(Object.assign(document.createElement('span'), { textContent: 'Show scripture here? Name it' }));
  for (const name of ['Verse', 'Reference', 'Translation']) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ts-name-bind-chip';
    b.textContent = name;
    b.addEventListener('click', () => onPick(name));
    row.appendChild(b);
  }
  return row;
}

// A Number layer's look, and how many lines the words of a numbered theme may take (numbered_slide.js).
function numberedRows(layer) {
  if (tsMode === 'item') return [];
  if (layer.binding === 'verse' && layer.fitLines) return [prop('Most lines', makeSelect([3, 4, 5, 6, 7].map(n => ({ label: String(n), value: String(n) })), String(layer.fitLines), v => { layer.fitLines = Number(v); up(); }))];
  if (layer.binding !== 'number') return [];
  const style = layer.numeral?.style || 'column';
  return [
    prop('Style', makeSelect([{ label: 'Plain', value: 'column' }, { label: 'Tall, off the edge', value: 'stacked' }, { label: 'Cut out of a panel', value: 'cut' }], style,
      v => { layer.numeral = { ...layer.numeral, style: v }; up(); renderProps(); })),
    style === 'column' && toggleField('Full stop', !!layer.numeral?.stop, on => { layer.numeral = { ...layer.numeral, style, stop: on }; up(); }),
  ];
}

// What a text layer can show.
function textShows() {
  return [
    { label: 'The verse or lyrics', value: 'verse' },
    { label: 'The reference', value: 'reference' },
    { label: 'The slide’s number', value: 'number' },
    { label: 'The slide’s heading', value: 'heading' },
    { label: 'The countdown', value: 'timer' },
    // Hour/Minute/Second — the individual zero-padded pieces (see
    // display.html's timeParts) instead of one fixed "H:MM:SS" string,
    // so the countdown can be laid out as separately positioned/sized/
    // styled elements — e.g. the hour stacked directly above the
    // minute — rather than only ever one text box with no layout
    // control over its own pieces.
    { label: 'Countdown hours', value: 'timer-h' },
    { label: 'Countdown minutes', value: 'timer-m' },
    { label: 'Countdown seconds', value: 'timer-s' },
    { label: 'The verse, translated', value: 'verse_translated' },
    // A Monitor theme's own things (see MONITOR_COMPONENTS).
    ...(activeLook && activeLook.groupId === 'grp-monitor' ? MONITOR_COMPONENTS.filter(c => !c.base).map(c => ({ label: c.label, value: c.binding })) : []),
    { label: 'Text you type', value: 'custom' },
  ];
}
function renderTextProps(panel, layer) {
  const nameInp = document.createElement('input');
  nameInp.type = 'text'; nameInp.className = 'ts-prop-input';
  nameInp.value = layer.name; nameInp.placeholder = 'Layer name';
  nameInp.addEventListener('input', () => {
    layer.name = nameInp.value;
    if (applyNameBinding(layer)) up();
    renderLayersList();
  });
  // The panel shows the new binding once the name is finished (redrawing it while typing would
  // take the field away from under the cursor).
  nameInp.addEventListener('change', () => renderProps());

  const customInp = document.createElement('textarea');
  customInp.rows = 2; customInp.className = 'ts-prop-input';
  customInp.value = layer.customText || ''; customInp.placeholder = 'Type the text — or double-click it on the canvas';
  customInp.addEventListener('input', () => { layer.customText = customInp.value; up(); });
  const customRow = prop('Text', customInp);
  customRow.style.display = layer.binding === 'custom' ? '' : 'none';

  panel.appendChild(section('layer', null, ...[
    prop('Name', nameInp),
    tsMode !== 'item' && layer.binding === 'custom' && !(activeLook && activeLook.groupId === 'grp-monitor') && nameBindingPrompt(layer, (name) => {
      layer.name = name;
      applyNameBinding(layer);
      up(); renderLayersList(); renderProps();
    }),
    prop('Shows', makeSelect(textShows(), layer.binding, v => { layer.binding = v; delete layer.boundByName; up(); renderProps(); })),
    customRow,
    // What a Monitor's clock and next-group parts need beyond the choice itself.
    layer.binding === 'mon-clock' && prop('Time format', makeSelect([
      { label: 'Hours and minutes', value: 'hm' }, { label: 'With seconds', value: 'hms' },
      { label: '24-hour', value: 'h24' }, { label: '24-hour with seconds', value: 'h24s' },
    ], layer.clockFormat || 'hm', v => { if (v === 'hm') delete layer.clockFormat; else layer.clockFormat = v; up(); })),
    layer.binding === 'mon-next-group' && prop('Before the name', (() => {
      const i = document.createElement('input');
      i.type = 'text'; i.className = 'ts-prop-input'; i.maxLength = 40; i.placeholder = 'Next: ';
      i.value = layer.prefix || '';
      i.addEventListener('input', () => { layer.prefix = i.value; up(); });
      return i;
    })()),
    // The language a translated verse shows in — the theme's, set on the
    // layer that shows it (a playlist item or the Bible tab can still pick
    // another). A whole-theme setting, so not in a slide's own editor.
    ...numberedRows(layer),
    tsMode !== 'item' && layer.binding === 'verse_translated' && prop('Language', makeSelect([
      { label: 'None', value: '' }, { label: 'French', value: 'fr' }, { label: 'Spanish', value: 'es' }, { label: 'Portuguese', value: 'pt' },
    ], activeLook.translateTo || '', v => { activeLook.translateTo = v || null; renderPreview(); scheduleThemeAutosave(); })),
    // A reference that sits just under the verse wherever the verse's text
    // ends — instead of its own fixed box.
    layer.binding === 'reference' && followVerseToggle(layer),
    // "John 3:16 (NIV)": the version follows the translation chosen, by hand or by voice.
    layer.binding === 'reference' && toggleField('Bible version', layer.showVersion !== false, on => {
      if (on) delete layer.showVersion; else layer.showVersion = false;
      up();
    }, 'Shows the version after the reference, “John 3:16 (NIV)”; it follows the translation chosen'),
  ].filter(Boolean)));

  renderLayoutProps(panel, layer);

  // Character: the font, its weight and size, line and letter spacing, case and italic. Paragraph: how the lines sit.
  const caseSel = makeSelect([
    { label: 'Aa  As typed', value: 'none' }, { label: 'AA  Uppercase', value: 'uppercase' }, { label: 'aa  Lowercase', value: 'lowercase' },
  ], layer.font.transform || 'none', v => { layer.font.transform = v; up(); });
  caseSel.title = 'Letter case';
  // Verses and lyrics change length, so they can shrink to their box. The switch says so; on one slide,
  // typing a size switches it off.
  const shrinks = layer.binding === 'verse' || layer.binding === 'verse_translated';
  const shrinkRow = shrinks ? toggleField('Shrink to fit', layer.shrink !== false, v => { layer.shrink = v; up(); },
    'Makes long text smaller so it stays inside its box') : null;
  const shrunkNote = document.createElement('div');
  shrunkNote.id = 'ts-shrunk-note';
  shrunkNote.className = 'ts-shrunk-note';
  shrunkNote.dataset.layerId = layer.id;
  requestAnimationFrame(tsShowShrunkSize);
  const italicTick = toggleField('Italic', layer.font.italic, v => { layer.font.italic = v; up(); });
  // A number fills its box, whatever size is set.
  if (layer.binding === 'number') {
    panel.appendChild(section('props', 'Character',
      fieldRow([makeFontSelect(layer.font.family, v => { layer.font.family = v; up(); renderProps(); })]),
      fieldRow([makeWeightSelect(layer.font.weight, v => { layer.font.weight = v; up(); }, layer.font.family)])));
  } else {
    panel.appendChild(section('props', 'Character',
      fieldRow([makeFontSelect(layer.font.family, v => { layer.font.family = v; up(); renderProps(); })]),
      fieldRow([
        makeWeightSelect(layer.font.weight, v => { layer.font.weight = v; up(); }, layer.font.family),
        numField('Size', layer.font.size, { min: 8, max: 300, unit: 'px', onChange: v => {
          layer.font.size = v ?? layer.font.size;
          if (tsMode === 'item' && shrinkRow) { layer.shrink = false; shrinkRow.querySelector('input').checked = false; }
          up();
        } }),
      ]),
      fieldRow([
        numField('Line', layer.font.lineHeight, { min: 0.5, max: 4, step: 0.05, title: 'Line spacing', onChange: v => { layer.font.lineHeight = parseFloat((v ?? 1.2).toFixed(2)); up(); } }),
        numField('Letter', layer.font.letterSpacing, { min: -5, max: 30, step: 0.5, unit: 'px', title: 'Letter spacing', onChange: v => { layer.font.letterSpacing = parseFloat((v ?? 0).toFixed(1)); up(); } }),
      ]),
      fieldRow([caseSel, italicTick])));
    panel.appendChild(section('props', 'Paragraph',
      fieldRow([makeAlignBtns(layer.align, v => { layer.align = v; up(); })], { cols: 2 }),
      ...(shrinks ? [shrinkRow, shrunkNote] : []),
      // How the verse reveals — the theme's, so not in a slide's own editor.
      ...(tsMode !== 'item' && layer.binding === 'verse' ? revealRows() : [])));
  }

  // Colour: solid (plain, with the highlight option below) or a gradient —
  // the same points editor a shape/the canvas's Fill uses (gradientStops/
  // gradientCss render it everywhere, text included, via background-clip).
  // For text typed in, not a verse or the countdown — highlighted words:
  // words wrapped in *asterisks* show in the highlight colour, a two-tone
  // headline ("*FIRST TIME* / WITH US?") in one layer; solid only, since a
  // highlight is itself already a second colour on top of the layer's own.
  const colorKids = [fieldRow([makeSelect([
    { label: 'Solid colour', value: 'solid' }, { label: 'Gradient', value: 'gradient' },
  ], layer.colorFill || 'solid', v => { layer.colorFill = v === 'gradient' ? 'gradient' : undefined; up(); renderProps(); })])];
  if ((layer.colorFill || 'solid') === 'gradient') {
    colorKids.push(...gradientEditorRows(layer, () => up()));
    colorKids.push(fieldRow([numField('Opacity', Math.round(layer.opacity ?? 100), { min: 0, max: 100, unit: '%', title: 'How see-through the text fill is', onChange: v => { layer.opacity = v ?? 100; up(); } })], { cols: 2 }));
  } else {
    // The text's fill opacity is the layer's own opacity (the renderers already paint the colour at it), so this shows the same
    // value as the Layers panel, whatever the theme set.
    colorKids.push(colorOpacityRow(layer.color, v => { layer.color = v; up(); }, layer.opacity, v => { layer.opacity = v; up(); }));
  }
  // The two-colour lyric looks: one text frame, two colours. The second (the last lyric line) sits right here beside the
  // first, not with the reveal settings, so selecting the yellow line shows where its colour is set.
  const lookAnim = (tsMode === 'item' ? tsItemCtx?.baseLook : activeLook)?.textAnimation;
  if (layer.binding === 'verse' && ['stacked-two-tone', 'slide-in'].includes(lookAnim)) {
    const base = (tsMode === 'item' ? tsItemCtx?.baseLook : activeLook)?.textHighlightColor || '#FFE11A';
    colorKids.push(fieldRow([colorField(layer.secondColor || base, v => { layer.secondColor = v; up(); }, 'The second colour: the last lyric line')], { cols: 2 }));
    const hint = document.createElement('div');
    hint.className = 'ts-motion-blurb';
    hint.textContent = 'Second colour: the last line of each slide.';
    colorKids.push(hint);
  }
  if (layer.binding === 'custom' && (layer.colorFill || 'solid') === 'solid') {
    colorKids.push(fieldRow([
      toggleField('Highlight', !!layer.accentColor, v => {
        if (v) layer.accentColor = layer.accentColor || '#e3cf6c'; else delete layer.accentColor;
        up(); renderProps();
      }, 'Colour chosen words differently — put *asterisks* around them'),
      layer.accentColor && colorField(layer.accentColor, v => { layer.accentColor = v; up(); }, 'The highlight colour'),
    ], { cols: 2 }));
    if (layer.accentColor) {
      const hint = document.createElement('div');
      hint.className = 'ts-motion-blurb';
      hint.textContent = 'Put *asterisks* around the words to highlight.';
      colorKids.push(hint);
    }
  }
  panel.appendChild(section('props', 'Appearance', ...colorKids));

  // Effects: a tick each, with its settings under it, on or off.
  panel.appendChild(section('props', 'Effects',
    toggleField('Shadow', layer.shadow.enabled, v => { layer.shadow.enabled = v; up(); }),
    colorOpacityRow(layer.shadow.color, v => { layer.shadow.color = v; up(); }, layer.shadow.opacity, v => { layer.shadow.opacity = v; up(); }),
    fieldRow([
      numField('Blur', layer.shadow.blur, { min: 0, max: 60, onChange: v => { layer.shadow.blur = v ?? 0; up(); } }),
      numField('X', layer.shadow.x, { min: -50, max: 50, title: 'Horizontal offset', onChange: v => { layer.shadow.x = v ?? 0; up(); } }),
      numField('Y', layer.shadow.y, { min: -50, max: 50, title: 'Vertical offset', onChange: v => { layer.shadow.y = v ?? 0; up(); } }),
    ]),
    toggleField('Outline', layer.outline.enabled, v => { layer.outline.enabled = v; up(); }),
    fieldRow([
      colorField(layer.outline.color, v => { layer.outline.color = v; up(); }),
      numField('Width', layer.outline.width, { min: 1, max: 10, unit: 'px', onChange: v => { layer.outline.width = v ?? 2; up(); } }),
    ])));
}
