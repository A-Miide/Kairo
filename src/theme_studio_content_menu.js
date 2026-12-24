// KAIRO — Theme Studio: the Content button in the dock over the canvas. It lists the live content a layer can show, by
// category; one click adds a layer already linked to that content and selects it, which opens Edit. A Monitor theme offers what a Monitor can
// show (MONITOR_COMPONENTS, theme_studio_looks_data.js); another theme offers scripture and the countdown. The dock's own
// Text, Shape, Image and QR buttons make the rest. A slide has no live content to add, so no Content button there.

let tsComponentSeq = 0;
function tsComponentId(prefix) { tsComponentSeq += 1; return `${prefix}-${Date.now().toString(36)}${tsComponentSeq}`; }

// Where a new layer lands: centred, each one a little further down and right so none hides another.
function tsComponentPos(w, h) {
  const n = (activeLook.layers.length % 6) * 24;
  const x = Math.min(TS_DESIGN_W - w, Math.round((TS_DESIGN_W - w) / 2) + n);
  const y = Math.min(TS_DESIGN_H - h, Math.round((TS_DESIGN_H - h) / 2) + n);
  return { x, y, w, h };
}
// The new layer is the selection, which opens Edit on it (a text layer on its Style tab, as any selected text layer does).
function tsSelectNewLayer(layer) {
  activeLayer = layer; multiSelectedLayerIds.clear();
  up(); renderProps();
}
function addMonitorComponent(c) {
  if (!activeLook) return;
  const layer = monitorText(tsComponentId('layer'), c.name, c.binding, tsComponentPos(c.w, c.h), c.size, c);
  if (c.prefix) layer.prefix = c.prefix;
  activeLook.layers.push(layer);
  tsSelectNewLayer(layer);
}
// The order of service's bar: a track and the part that fills with the running segment's progress.
function addMonitorProgressBar() {
  if (!activeLook) return;
  const pos = tsComponentPos(1200, 16);
  const [track, fill] = monitorProgressBar(pos).map((l, i) => ({ ...l, id: tsComponentId(i ? 'bar-fill' : 'bar-track'), pos: { ...pos } }));
  activeLook.layers.push(track, fill);
  tsSelectNewLayer(fill);
}

// A text layer made for content of its own (scripture, the countdown…) in an ordinary theme.
function addThemeText(c) {
  if (!activeLook) return;
  const d = tsNewType();
  const layer = {
    id: tsComponentId('layer'), type: 'text', name: c.name, visible: true, binding: c.binding, customText: '',
    font: { family: d.family, size: c.size || d.size, weight: d.weight, italic: d.italic, lineHeight: d.lineHeight, letterSpacing: d.letterSpacing, transform: d.transform },
    color: d.color, opacity: 100, align: c.align || d.align,
    shadow: { enabled: false, color: '#000000', opacity: 70, blur: 8, x: 0, y: 2 },
    outline: { enabled: false, color: '#000000', width: 2 },
    pos: tsComponentPos(c.w, c.h),
  };
  activeLook.layers.push(layer);
  tsSelectNewLayer(layer);
}
// A few real words under each name, so a tile shows what it adds.
const TS_ADD_SAMPLES = { verse: 'For God so loved the world…', reference: 'John 3:16', verse_translated: 'Porque de tal manera amó Dios…', timer: '12:34', number: '1', heading: 'Grace comes first' };
const TS_THEME_CONTENT = [
  { binding: 'verse', name: 'Verse', label: 'The verse or lyrics', size: 72, w: 1500, h: 420 },
  { binding: 'reference', name: 'Reference', label: 'Its reference', size: 36, w: 900, h: 60 },
  { binding: 'verse_translated', name: 'Translation', label: 'The verse, translated', size: 56, w: 1500, h: 240 },
  { binding: 'number', name: 'Number', label: 'The slide’s number, or the verse number', size: 400, w: 480, h: 480 },
  { binding: 'heading', name: 'Heading', label: 'The slide’s heading, or the book and chapter', size: 84, w: 1500, h: 100 },
  { binding: 'timer', name: 'Countdown', label: 'The countdown', size: 120, w: 700, h: 160, align: 'center' },
];

// The categories for what is open: [{ title, entries: [{ name, title, run, sample }] }]; none when there is nothing to add.
function tsAddCategories() {
  const cats = [];
  const entry = (name, title, run, sample) => ({ name, title, run, sample });
  if (tsMode !== 'item' && activeLook && activeLook.groupId === 'grp-monitor') {
    for (const g of [...new Set(MONITOR_COMPONENTS.map(c => c.group))]) {
      const entries = MONITOR_COMPONENTS.filter(c => c.group === g).map(c => entry(c.name, `Add: ${c.label}`, () => addMonitorComponent(c), c.sample || TS_ADD_SAMPLES[c.binding]));
      if (g === 'Order of service') entries.push(entry('Progress bar', 'Add a bar that fills as the running part goes', addMonitorProgressBar));
      cats.push({ title: g, entries });
    }
  } else if (tsMode !== 'item') {
    cats.push({ title: 'Scripture and time', entries: TS_THEME_CONTENT.map(c => entry(c.name, `Add: ${c.label}`, () => addThemeText(c), TS_ADD_SAMPLES[c.binding])) });
  }
  return cats;
}

// The Content button in the dock: a list of the categories above, each entry one click to add. It shows only where there
// is something to add (a slide has none), so the dock is refreshed whenever the studio's panel is (renderProps).
const tsContentMenu = (() => {
  const btn = document.getElementById('ts-content-btn');
  let flyout = null;
  function close() {
    if (!flyout) return;
    flyout.remove(); flyout = null;
    btn?.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutside, true);
    document.removeEventListener('keydown', onKey, true);
  }
  function onOutside(e) { if (!flyout.contains(e.target) && !btn?.contains(e.target)) close(); }
  function onKey(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault(); e.stopPropagation();
    close();
  }
  function open() {
    const cats = tsAddCategories();
    if (flyout || !btn || !cats.length) return;
    flyout = document.createElement('div');
    flyout.className = 'ts-shape-flyout ts-content-flyout';
    flyout.setAttribute('role', 'menu');
    for (const c of cats) {
      const label = document.createElement('div');
      label.className = 'ts-content-cat';
      label.textContent = c.title;
      flyout.appendChild(label);
      for (const e of c.entries) {
        const item = document.createElement('button');
        item.type = 'button';
        item.setAttribute('role', 'menuitem');
        item.className = 'ts-shape-flyout-item ts-content-item';
        item.title = e.title;
        const name = document.createElement('span');
        name.textContent = e.name;
        item.appendChild(name);
        if (e.sample) {
          const sample = document.createElement('span');
          sample.className = 'ts-content-sample';
          sample.textContent = e.sample;
          item.appendChild(sample);
        }
        item.addEventListener('click', () => { close(); e.run(); });
        flyout.appendChild(item);
      }
    }
    document.body.appendChild(flyout);
    const r = btn.getBoundingClientRect();
    flyout.style.left = Math.max(8, Math.min(r.left + r.width / 2 - flyout.offsetWidth / 2, window.innerWidth - flyout.offsetWidth - 8)) + 'px';
    flyout.style.top = (r.bottom + 6) + 'px';
    btn.setAttribute('aria-expanded', 'true');
    document.getElementById('ts-tool-tooltip')?.classList.remove('visible');
    document.addEventListener('mousedown', onOutside, true);
    document.addEventListener('keydown', onKey, true);
  }
  btn?.addEventListener('click', () => (flyout ? close() : open()));
  function sync() {
    close();
    btn?.classList.toggle('hidden', !tsAddCategories().length);
  }
  return { open, close, sync };
})();
