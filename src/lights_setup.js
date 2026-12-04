// KAIRO — guided lighting setup: Find, Place, Pick moods, Try in practice, Go live.
//
// For someone who has never set up stage lights. Plain words (no universe, channel or DMX outside
// Advanced), one titled panel per step, every step reachable from the row at the top. Drawn inside the
// Lights view (lights_studio.js, "Guided setup"); the workspace there stays for people who know lights.
//
// Practice is simply "not sending": the setup's `enabled` is off, so the server tracks the look and the
// page draws it on the stage picture, and nothing goes to the network. Only a scan (Find) and a blink
// reach the network, and only when the button is pressed. Going live turns `enabled` on.
//
// The server does the work that must be right (a free address for each light, the moods, checking every
// change); this page asks and shows. The rules that need no page are in lights_setup_logic.js.
'use strict';

(function () {
  const { el } = window.KairoUI;
  const Logic = window.KairoLightsSetupLogic;
  const L = () => window.KairoLighting;
  const cfg = () => L().config();

  let step = null;            // the open step; chosen from the setup on first draw
  let tried = false;          // a mood has been tried in practice this visit
  let scan = null;            // null | { running } | { boxes } | { error }
  let types = [];             // the kinds of light the server knows
  let outputs = [];
  let library = null;         // null | { count, makers, results }: the imported fixture library
  let libQuery = '';
  let libBusy = '';
  let usb = null;             // null | { adapters, current }: the USB adapters the server sees
  let blinkId = null;         // the light being blinked (its icon flashes)
  let blinkTimer = null;
  let advancedOpen = false;   // the Advanced section stays open across redraws
  let message = '';           // something the volunteer has to act on
  let redraw = () => {};

  const ICONS = {
    spot: '<svg viewBox="0 0 32 32" aria-hidden="true"><circle class="lsu-lens" cx="16" cy="16" r="7"/><path d="M16 3v4M16 25v4M3 16h4M25 16h4M7 7l3 3M22 22l3 3M25 7l-3 3M10 22l-3 3" class="lsu-ray"/></svg>',
    wash: '<svg viewBox="0 0 32 32" aria-hidden="true"><rect x="4" y="9" width="24" height="14" rx="5" class="lsu-body"/><ellipse class="lsu-lens" cx="16" cy="16" rx="7" ry="4"/></svg>',
    head: '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M6 5v13a4 4 0 004 4h12a4 4 0 004-4V5" class="lsu-ray"/><rect x="10" y="9" width="12" height="13" rx="3" class="lsu-body"/><circle class="lsu-lens" cx="16" cy="25" r="3.5"/></svg>',
  };
  const KIND_ICON = { dimmer: 'spot', rgb: 'wash', rgbw: 'wash', moving: 'head' };
  const KIND_NAME = { dimmer: 'Single-colour light', rgb: 'Colour wash', rgbw: 'Colour wash with white', moving: 'Moving head' };

  const typeOf = (f) => types.find(t => t.id === f.model);
  const aims = (f) => !f.profile || f.profile.channels.some(r => r === 'pan' || r === 'tilt');
  const iconOf = (f) => (typeOf(f) || {}).icon || (f.kind === 'moving' && !aims(f) ? 'wash' : KIND_ICON[f.kind]) || 'wash';
  const kindName = (f) => (typeOf(f) || {}).name || KIND_NAME[f.kind] || 'Light';
  const button = (label, cls, fn, title) => { const b = el('button', 'modal-btn ' + cls, label); b.type = 'button'; if (title) b.title = title; b.addEventListener('click', fn); return b; };
  const hint = (text, cls) => el('p', 'setting-hint' + (cls ? ' ' + cls : ''), text);
  const heading = (text) => el('div', 'lsu-sub', text);

  function pictureOf(kind) {
    const s = el('span', 'lsu-ic');
    s.innerHTML = ICONS[kind] || ICONS.wash; // fixed drawings above, never user text
    return s;
  }

  // One light's picture: its drawing, tinted and glowing when a look has it on.
  function lightPicture(f, look) {
    const wrap = el('span', 'lsu-pic' + (look && look.on ? ' on' : '') + (blinkId === f.id ? ' blinking' : ''));
    if (look && look.on) {
      wrap.style.setProperty('--tint', look.color);
      wrap.style.setProperty('--lvl', String(Math.max(0.2, look.level / 100)));
    }
    wrap.appendChild(pictureOf(iconOf(f)));
    return wrap;
  }

  // ── Talking to the server ──
  async function ask(path, body) {
    const r = await L().api(path, body === undefined ? {} : body);
    if (r.ok) { message = ''; if (r.data.config) L().adopt(r.data); }
    else message = r.data.message || 'That didn’t work.';
    redraw();
    return r;
  }

  // Keeps the page's own edit if the server accepts it; otherwise tells the volunteer and goes back to the server's.
  async function keep() {
    const ok = await L().save(true);
    if (!ok) { message = L().lastError() || 'That change wasn’t kept.'; await L().reload(); }
    else message = '';
    redraw();
    return ok;
  }

  async function loadTypes() {
    const r = await L().api('/types');
    if (r.ok) { types = r.data.types || []; outputs = r.data.outputs || []; redraw(); }
  }

  // ── Find ──
  async function findUsb() {
    const r = await L().api('/usb');
    if (r.ok) { usb = { adapters: r.data.adapters || [], current: r.data.current || null }; redraw(); }
  }
  const useUsb = (a) => ask('/usb/use', { port: a.port }).then(r => { if (r.ok) findUsb(); });

  async function loadLibrary(q) {
    libQuery = q === undefined ? libQuery : q;
    const r = await L().api(`/library?q=${encodeURIComponent(libQuery)}`);
    if (!r.ok) return;
    library = r.data;
    // While the search box is being typed in, only the list changes (a redraw would take the field away).
    if (libResults && libResults.isConnected) fillResults(libResults); else redraw();
  }
  let libResults = null;

  const readText = (f) => f.text();
  async function importFiles(files) {
    const plan = Logic.importPlan([...files]);
    if (!plan.zips.length && !plan.jsons.length) { message = 'Choose the library’s zip or light files (.json).'; redraw(); return; }
    libBusy = 'Reading…'; message = ''; redraw();
    let last = null;
    for (const z of plan.zips) {
      const r = await fetch(`${location.protocol}//${location.host}/api/lighting/library/import-zip`, { method: 'POST', body: z }).then(async x => ({ ok: x.ok, data: await x.json().catch(() => ({})) })).catch(() => ({ ok: false, data: {} }));
      if (!r.ok) { message = r.data.message || 'That zip couldn’t be read.'; break; }
      last = r.data;
    }
    for (const group of Logic.batches(plan.jsons, 200)) {
      const list = await Promise.all(group.map(async f => ({ path: f.webkitRelativePath || f.name, text: await readText(f) })));
      const r = await L().api('/library/import', { files: list });
      if (!r.ok) { message = r.data.message || 'Those files couldn’t be read.'; break; }
      last = r.data;
    }
    libBusy = '';
    if (last && !message) {
      const rep = last.report || {};
      message = '';
      libNote = `Added ${rep.added || 0}${rep.updated ? `, updated ${rep.updated}` : ''}${rep.skipped ? `. ${rep.skipped} couldn’t be used` : ''}.`;
    }
    await loadLibrary();
  }
  let libNote = '';
  let libMode = {};           // library id -> chosen setting index

  function fillResults(box) {
    box.innerHTML = '';
    (library.results || []).forEach(d => {
      const r = el('div', 'lsu-row');
      const sel = el('select', 'setting-input');
      sel.setAttribute('aria-label', `${d.name} setting`);
      d.modes.forEach((m, i) => sel.appendChild(Object.assign(document.createElement('option'), { value: String(i), textContent: Logic.modeLabel(m), selected: String(libMode[d.id] || 0) === String(i) })));
      sel.addEventListener('change', () => { libMode[d.id] = Number(sel.value); });
      r.append(el('span', 'lsu-name', `${d.maker ? d.maker + ' ' : ''}${d.name}`), sel, button('Add', 'secondary', () => ask('/add-light', Object.assign({ library: d.id, mode: libMode[d.id] || 0 }, universeHint() ? { universe: universeHint() } : {}))));
      box.appendChild(r);
    });
    if (!(library.results || []).length) box.appendChild(hint('No light matches that.'));
  }

  function libraryBlock() {
    if (!library) loadLibrary('');
    const wrap = el('div', 'lsu-rows');
    wrap.appendChild(heading('Add from the library'));
    wrap.appendChild(hint(Logic.libraryWords(library ? library.count : 0, library ? library.makers : 0)));
    const pick = el('input'); pick.type = 'file'; pick.multiple = true; pick.accept = '.zip,.json'; pick.hidden = true;
    pick.setAttribute('aria-label', 'Choose the library zip or light files');
    pick.addEventListener('change', () => { if (pick.files.length) importFiles(pick.files); pick.value = ''; });
    const folder = el('input'); folder.type = 'file'; folder.setAttribute('webkitdirectory', ''); folder.hidden = true;
    folder.setAttribute('aria-label', 'Choose a folder of light files');
    folder.addEventListener('change', () => { if (folder.files.length) importFiles(folder.files); folder.value = ''; });
    const drop = el('div', 'lsu-drop');
    drop.appendChild(el('span', 'lsu-drop-text', libBusy || 'Drop the library zip or light files here'));
    const btns = el('span', 'lsu-drop-btns');
    btns.append(button('Choose files', 'secondary', () => pick.click()), button('Choose folder', 'secondary', () => folder.click()));
    drop.append(btns, pick, folder);
    ['dragenter', 'dragover'].forEach(n => drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(n => drop.addEventListener(n, () => drop.classList.remove('over')));
    drop.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer && e.dataTransfer.files.length) importFiles(e.dataTransfer.files); });
    wrap.appendChild(drop);
    if (libNote) wrap.appendChild(hint(libNote, 'lsu-ok'));
    if (library && library.count) {
      const q = el('input', 'setting-input');
      q.type = 'text'; q.setAttribute('role', 'searchbox'); q.value = libQuery; q.placeholder = 'Search by maker or model'; q.setAttribute('aria-label', 'Search the library');
      let t = null;
      q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => loadLibrary(q.value), 250); });
      wrap.appendChild(q);
      libResults = el('div', 'lsu-rows');
      fillResults(libResults);
      wrap.appendChild(libResults);
    }
    return wrap;
  }

  async function find() {
    scan = { running: true };
    message = '';
    findUsb();
    redraw();
    const r = await L().api('/discover', {});
    scan = r.ok ? { boxes: r.data.boxes || [] } : { error: r.data.message || 'Couldn’t look on the network.' };
    redraw();
  }

  const universeHint = () => (scan && scan.boxes ? Logic.boxUniverse(scan.boxes) : null);
  const addKind = (id) => ask('/add-light', Object.assign({ type: id }, universeHint() ? { universe: universeHint() } : {}));
  const addFound = (light) => ask('/add-light', { type: light.kinds[0], name: Logic.foundName(light), universe: light.universe, address: light.address, rdm: { node: light.node, uid: light.uid } });

  async function addAllFound() {
    for (const b of (scan && scan.boxes) || []) {
      for (const light of b.lights) {
        if (light.kinds.length && !Logic.isAdded(cfg(), light) && !(await addFound(light)).ok) return;
      }
    }
  }

  function blink(f) {
    clearTimeout(blinkTimer);
    blinkId = f.id;
    blinkTimer = setTimeout(() => { blinkId = null; redraw(); }, 6000);
    L().api('/blink', { fixture: f.id, on: true }).then(r => { if (!r.ok) { message = r.data.message || 'The light didn’t answer.'; } redraw(); });
    redraw();
  }

  function findStep(forCard = true) {
    const found = el('div', 'lsu-rows');
    const boxes = (scan && scan.boxes) || [];
    let status;
    if (scan && scan.running) status = hint('Looking for lighting boxes…');
    else if (scan && scan.error) status = hint(scan.error, 'lsu-warn');
    else if (scan && scan.boxes) {
      const w = Logic.scanWords(boxes);
      status = hint(w.text, w.tone === 'found' ? 'lsu-ok' : '');
      boxes.forEach(b => {
        found.appendChild(el('div', 'lsu-box', `${b.name || 'Lighting box'} · ${b.ip}`));
        b.lights.forEach(light => {
          const row = el('div', 'lsu-row');
          const added = Logic.isAdded(cfg(), light);
          row.append(el('span', 'lsu-name', Logic.foundName(light)), el('span', 'lsu-meta', light.kinds.length ? 'Ready to add' : 'Not supported yet'));
          if (added) row.appendChild(el('span', 'lsu-done', 'Added'));
          else if (light.kinds.length) row.appendChild(button('Add', 'secondary', () => addFound(light)));
          found.appendChild(row);
        });
      });
    } else status = hint('Kairo can look for lighting boxes on this network and add the lights it finds.');
    if (usb && forCard) {
      const w = Logic.usbWords(usb.adapters, usb.current);
      if (w.text) found.appendChild(hint(w.text, w.tone === 'found' ? 'lsu-ok' : ''));
      usb.adapters.forEach(a => {
        const row = el('div', 'lsu-row');
        row.appendChild(el('span', 'lsu-name', a.name));
        if (usb.current && usb.current.port === a.port) row.appendChild(el('span', 'lsu-done', 'In use'));
        else row.appendChild(button('Use it', 'secondary', () => useUsb(a)));
        found.appendChild(row);
      });
      if (usb.adapters.length) found.appendChild(hint('Its lights can’t be listed. Add them from the kinds below, then use Blink to tell them apart.'));
    }
    const addable = boxes.flatMap(b => b.lights).filter(l => l.kinds.length && !Logic.isAdded(cfg(), l));
    const addAll = addable.length ? button(addable.length === 1 ? 'Add this light' : `Add all ${addable.length}`, 'primary lsu-addall', addAllFound) : null;

    const picker = el('div', 'lsu-kinds');
    types.forEach(t => {
      const b = el('button', 'lsu-kind');
      b.type = 'button';
      b.append(pictureOf(t.icon), el('span', 'lsu-kind-name', t.name), el('span', 'lsu-kind-blurb', t.blurb));
      b.addEventListener('click', () => addKind(t.id));
      picker.appendChild(b);
    });

    const mine = el('div', 'lsu-rows');
    cfg().fixtures.forEach(f => {
      const row = el('div', 'lsu-row');
      const name = el('input', 'setting-input lsu-rename');
      name.value = f.name; name.maxLength = 40; name.setAttribute('aria-label', 'Light name');
      name.addEventListener('change', () => { f.name = name.value.trim() || f.name; keep(); });
      const ch = el('input', 'setting-input lsu-ch'); ch.type = 'number'; ch.min = '1'; ch.max = '512'; ch.value = f.address;
      ch.setAttribute('aria-label', `${f.name} first channel`); ch.title = 'First DMX channel: match what is set on the light';
      ch.addEventListener('change', () => { f.address = Number(ch.value) || f.address; keep(); });
      row.append(lightPicture(f), name, el('span', 'lsu-meta', kindName(f)), ch,
        button(blinkId === f.id ? 'Blinking…' : 'Blink', 'secondary', () => blink(f), 'Makes this light flash so you can see which it is'),
        button('Remove', 'secondary', async () => { cfg().fixtures = cfg().fixtures.filter(x => x.id !== f.id); cfg().scenes.forEach(s => { s.levels = s.levels.filter(l => l.fixture !== f.id); }); await keep(); }));
      mine.appendChild(row);
    });
    if (!cfg().fixtures.length) mine.appendChild(hint('No lights yet. Find them above, or pick a kind.'));

    const action = button(scan && scan.running ? 'Looking…' : scan ? 'Scan again' : 'Find my lights', 'primary', find);
    const blinkNote = hint('Blink makes a light flash so you can tell which one it is. It works while Practice is on.');
    const parts = [status, found, ...(addAll && addable.length > 1 ? [addAll] : []), heading('Not on the list? Pick the kind'), picker, ...(forCard ? [libraryBlock()] : []), heading(`My lights (${cfg().fixtures.length})`), mine, blinkNote];
    return { action, parts, status, found, addAll, picker, mine, blinkNote, found_n: addable.length };
  }
  const findCard = () => { const f = findStep(); return card('Find my lights', f.action, ...f.parts); };

  let handOpen = null;        // the "Add by hand" part of the Add lights panel; null = open only when the scan found nothing
  let mineOpen = false;
  function fold(title, open, onToggle, ...body) {
    const d = el('details', 'lsu-adv');
    d.open = open;
    d.appendChild(el('summary', '', title));
    d.append(...body);
    d.addEventListener('toggle', () => onToggle(d.open));
    return d;
  }

  // The Add lights panel of the workspace. One flow: the network scan runs when it opens; what it finds is added
  // with one primary button; lights it can't find are added by hand from the fold below.
  function addView(again) {
    redraw = again;
    if (!types.length) loadTypes();
    if (!scan) find();
    const f = findStep(false);
    const adapter = usb && usb.adapters.length ? usb.adapters[0] : null;
    const usbOn = !!adapter && !!usb.current && usb.adapters.some(a => a.port === usb.current.port);
    const usbPending = !!adapter && !usbOn;
    const root = el('div', 'lsu-add');
    root.dataset.primary = f.addAll ? 'add' : usbPending ? 'usb' : cfg().fixtures.length ? 'done' : 'scan';
    const found = !!scan && !scan.running && (f.found_n || (scan.boxes || []).some(b => b.lights.length));
    const top = el('div', 'lsu-scanrow');
    const netText = adapter && scan && !scan.running && !found ? 'No lighting boxes on the network.' : null;
    top.append(netText ? hint(netText) : f.status);
    const rescan = f.action; rescan.className = 'modal-btn ' + (root.dataset.primary === 'scan' ? 'primary' : 'secondary');
    top.appendChild(rescan);
    root.append(top, f.found);
    if (f.addAll) root.appendChild(f.addAll);
    if (adapter) {
      const box = el('div', 'lsu-usb' + (usbPending ? ' ready' : ''));
      const head = el('div', 'lsu-usb-head');
      const txt = el('div');
      txt.append(el('div', 'lsu-usb-name', usbOn ? `Sending through ${adapter.name}` : `USB DMX cable found: ${adapter.name}`),
        el('div', 'lsu-meta', usbOn ? 'Lights are sent down this cable, one universe.' : 'Use it to send lighting down this cable instead of the network.'));
      head.appendChild(txt);
      if (usbPending) head.appendChild(button('Use this cable', 'primary', () => useUsb(adapter)));
      else head.appendChild(el('span', 'lsu-done', 'In use'));
      box.appendChild(head);
      if (usbOn) box.appendChild(hint(cfg().fixtures.length
        ? 'A cable can’t list its lights. Check each light’s first channel under Added lights, then use Blink to find which is which.'
        : 'A cable can’t list its lights. Add each one below: pick its kind, then set its first channel to match the light.'));
      root.appendChild(box);
    }
    const nothing = !!scan && !scan.running && !found;
    f.picker.classList.add('compact');
    root.appendChild(fold('Add by hand', handOpen === null ? nothing : handOpen, (o) => { handOpen = o; },
      el('div', 'lsu-sub', 'Pick the kind of light'), f.picker, libraryBlock()));
    root.appendChild(fold(`Added lights (${cfg().fixtures.length})`, mineOpen || (usbOn && cfg().fixtures.length > 0), (o) => { mineOpen = o; }, f.mine, f.blinkNote));
    if (message) root.appendChild(el('p', 'setting-hint lsu-warn', message));
    return root;
  }

  // ── Place ──
  let stageEl = null;
  const stageRect = () => (stageEl ? stageEl.getBoundingClientRect() : null);

  async function putOn(f, p) {
    f.x = p.x; f.y = p.y; f.placed = true;
    await keep();
  }
  async function takeOff(f) {
    f.placed = false;
    await keep();
  }

  // A drag that starts on a light in the tray or on one already on the stage. Dropped on the stage it is
  // put there; a light already on the stage dropped anywhere else comes off. Moving less than a few
  // pixels is a click: a light in the tray goes to the middle, one on the stage stays.
  function startDrag(e, f, source, onStage) {
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY };
    let moved = false;
    const ghost = el('div', 'lsu-ghost');
    ghost.appendChild(lightPicture(f));
    document.body.appendChild(ghost);
    const at = (ev) => { ghost.style.left = `${ev.clientX}px`; ghost.style.top = `${ev.clientY}px`; };
    at(e);
    if (onStage) source.classList.add('lifted');
    const move = (ev) => {
      if (Math.abs(ev.clientX - start.x) + Math.abs(ev.clientY - start.y) > 4) moved = true;
      at(ev);
      stageEl?.classList.toggle('over', !!Logic.placeFromPoint(stageRect(), ev.clientX, ev.clientY));
    };
    const end = (ev) => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', end);
      document.removeEventListener('pointercancel', end);
      ghost.remove();
      stageEl?.classList.remove('over');
      source.classList.remove('lifted');
      if (ev.type === 'pointercancel') return;
      const p = Logic.placeFromPoint(stageRect(), ev.clientX, ev.clientY);
      if (!moved) { if (!onStage) putOn(f, { x: 0.5, y: 0.5 }); return; }
      if (p) putOn(f, p); else if (onStage) takeOff(f);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
  }

  // The stage, seen from above: back of stage at the top, the audience at the bottom. Lights placed on it
  // are drawn where they hang; `look` (optional) tints each for the look that is up.
  function stage(interactive, look) {
    const box = el('div', 'lsu-stage' + (interactive ? ' interactive' : ''));
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Stage, seen from above');
    box.append(el('span', 'lsu-edge back', 'Back of stage'), el('span', 'lsu-edge front', 'Audience'));
    Logic.placed(cfg()).forEach(f => {
      const spot = el(interactive ? 'button' : 'div', 'lsu-spot');
      if (interactive) spot.type = 'button';
      spot.style.left = `${f.x * 100}%`;
      spot.style.top = `${f.y * 100}%`;
      spot.append(lightPicture(f, look ? look(f) : null), el('span', 'lsu-spot-name', f.name));
      if (interactive) {
        spot.setAttribute('aria-label', `${f.name}. Arrow keys move it.`);
        spot.addEventListener('pointerdown', (e) => startDrag(e, f, spot, true));
        spot.addEventListener('keydown', (e) => {
          const p = Logic.nudge(f, e.key);
          if (!p) return;
          e.preventDefault();
          Object.assign(f, p);
          spot.style.left = `${f.x * 100}%`; spot.style.top = `${f.y * 100}%`;
          L().save();
        });
      }
      box.appendChild(spot);
    });
    if (interactive) stageEl = box;
    return box;
  }

  function placeStep() {
    const waiting = Logic.unplaced(cfg());
    const tray = el('div', 'lsu-tray');
    tray.appendChild(heading('Lights to place'));
    if (!cfg().fixtures.length) tray.appendChild(hint('Add your lights in Find first.'));
    else if (!waiting.length) tray.appendChild(el('p', 'lsu-ok', 'All your lights are on the stage.'));
    waiting.forEach(f => {
      const chip = el('button', 'lsu-chip');
      chip.type = 'button';
      chip.append(lightPicture(f), el('span', 'lsu-chip-name', f.name));
      chip.setAttribute('aria-label', `${f.name}. Press Enter to put it in the middle of the stage.`);
      chip.addEventListener('pointerdown', (e) => startDrag(e, f, chip, false));
      chip.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); putOn(f, { x: 0.5, y: 0.5 }); } });
      tray.appendChild(chip);
    });
    tray.appendChild(hint('Drag a light onto the stage where it hangs. Drag it again to move it, or off the stage to take it down.'));
    const line = button('Line them up', 'primary', async () => { Logic.lineUp(cfg()).forEach(p => { const f = cfg().fixtures.find(x => x.id === p.id); if (f) Object.assign(f, { x: p.x, y: p.y, placed: true }); }); await keep(); });
    if (!waiting.length) line.setAttribute('disabled', '');
    const wrap = el('div', 'lsu-place');
    wrap.append(tray, stage(true));
    return card('Place your lights', line, wrap);
  }

  // ── Pick moods ──
  const MOOD_NOTES = {
    'mood-welcome': 'Warm and bright as people arrive.',
    'mood-worship': 'Deep blue, drifting slowly to purple.',
    'mood-prayer': 'Low and warm. Moving heads stay dark.',
    'mood-preaching': 'Bright and clear on the speaker.',
    'mood-off': 'Everything fades out.',
  };

  function moodsStep() {
    const made = Logic.hasMoods(cfg());
    const make = button(made ? 'Remake my moods' : 'Make my moods', 'primary', () => ask('/moods', {}));
    if (!Logic.placed(cfg()).length) make.setAttribute('disabled', '');
    const body = el('div', 'lsu-rows');
    body.appendChild(hint(Logic.placed(cfg()).length
      ? 'A mood is one click for a moment in the service. Kairo builds each one from the lights you placed: washes get the colour, moving heads aim at the stage.'
      : 'Put at least one light on the stage first, in Place.'));
    if (made) {
      Logic.MOOD_IDS.forEach(id => {
        const s = cfg().scenes.find(x => x.id === id);
        const row = el('div', 'lsu-row');
        const dots = el('span', 'lsu-dots');
        Logic.placed(cfg()).forEach(f => {
          const p = Logic.preview(cfg(), id, f.id, false);
          const d = el('i'); d.style.background = p.on ? p.color : 'transparent'; d.style.opacity = p.on ? String(Math.max(0.3, p.level / 100)) : '1';
          if (!p.on) d.className = 'off';
          dots.appendChild(d);
        });
        row.append(el('span', 'lsu-name', s.name), dots, el('span', 'lsu-meta', MOOD_NOTES[id] || ''));
        body.appendChild(row);
      });
      body.appendChild(hint('Moods are ordinary looks, so the order of service and slides can call them. Fine-tune any of them in the workspace.'));
      body.appendChild(button('Open the workspace', 'secondary lsu-link', () => window.KairoLightsStudio?.setMode('workspace')));
    }
    body.appendChild(deskBlock());
    return card('Pick your moods', make, body);
  }

  // ── Chases ──
  const chaseCall = (id, action) => L().api('/chase', { id, action }).then(r => { if (r.ok) L().adopt(r.data); else message = r.data.message || 'That didn’t work.'; redraw(); });
  const newChaseId = () => `chase-${Math.random().toString(16).slice(2, 10)}`;
  const num = (v, max) => Math.max(0, Math.min(max, Number(v) || 0));

  function chasesBlock() {
    const st = L().status();
    const wrap = el('div', 'lsu-rows');
    wrap.appendChild(heading('Chases'));
    wrap.appendChild(hint('A chase goes through your moods one after another. Choose each mood, how long to stay on it and how long to fade in. It works in practice too.'));
    (cfg().chases || []).forEach(ch => {
      const box = el('div', 'lsu-rows lsu-chase');
      const head = el('div', 'lsu-row');
      const name = el('input', 'setting-input lsu-rename');
      name.value = ch.name; name.maxLength = 40; name.setAttribute('aria-label', 'Chase name');
      name.addEventListener('change', () => { ch.name = name.value.trim() || ch.name; keep(); });
      const running = st.chase && st.chase.id === ch.id && st.chase.running;
      head.append(name, el('span', 'lsu-meta', Logic.chaseWords(ch, st)),
        running ? button('Stop', 'secondary', () => chaseCall(ch.id, 'stop')) : button('Start', 'primary', () => chaseCall(ch.id, 'start')),
        button('Next', 'secondary', () => chaseCall(ch.id, 'tap'), 'Goes to the next mood now'));
      box.appendChild(head);
      ch.steps.forEach((step, i) => {
        const row = el('div', 'lsu-row');
        const sel = el('select', 'setting-input');
        sel.setAttribute('aria-label', `Step ${i + 1} mood`);
        cfg().scenes.forEach(s => sel.appendChild(Object.assign(document.createElement('option'), { value: s.id, textContent: s.name, selected: s.id === step.scene })));
        sel.addEventListener('change', () => { step.scene = sel.value; keep(); });
        const field = (key, label, max) => {
          const i2 = el('input', 'setting-input lsu-secs'); i2.type = 'number'; i2.min = '0'; i2.max = String(max); i2.step = '0.5'; i2.value = step[key];
          i2.setAttribute('aria-label', `Step ${i + 1} ${label}, seconds`);
          i2.addEventListener('change', () => { step[key] = num(i2.value, max); keep(); });
          return [el('span', 'lsu-meta lsu-unit', label), i2];
        };
        row.append(sel, ...field('hold', 'Stay', 600), ...field('fade', 'Fade', 60), button('Remove', 'secondary', () => { ch.steps.splice(i, 1); keep(); }));
        box.appendChild(row);
      });
      const foot = el('div', 'lsu-row');
      const add = button('Add a mood', 'secondary', () => { ch.steps.push({ scene: cfg().scenes[0].id, hold: 8, fade: 3 }); keep(); });
      if (!cfg().scenes.length || ch.steps.length >= 32) add.setAttribute('disabled', '');
      const loop = el('label', 'lsu-loop');
      const box2 = el('input'); box2.type = 'checkbox'; box2.checked = !!ch.loop;
      box2.addEventListener('change', () => { ch.loop = box2.checked; keep(); });
      loop.append(box2, document.createTextNode(' Start again at the end'));
      foot.append(add, loop, button('Delete chase', 'secondary', () => { cfg().chases = cfg().chases.filter(x => x.id !== ch.id); keep(); }));
      box.appendChild(foot);
      wrap.appendChild(box);
    });
    const make = button('New chase', 'secondary', () => { (cfg().chases = cfg().chases || []).push(Logic.newChase(cfg(), newChaseId())); keep(); });
    if (!cfg().scenes.length || (cfg().chases || []).length >= 20) make.setAttribute('disabled', '');
    wrap.appendChild(make);
    return wrap;
  }

  // ── Follow the screen ──
  function followBlock() {
    const wrap = el('div', 'lsu-rows');
    wrap.appendChild(heading('Follow the screen'));
    wrap.appendChild(hint('Lights you tick take the colour of the slide on the screen, and ease to each new one. Off for every group until you tick it. In practice it shows on the stage only.'));
    const groups = Logic.groupsOf(cfg());
    if (!groups.length) { wrap.appendChild(hint('Add lights first.')); return wrap; }
    const row = el('div', 'lsu-row');
    groups.forEach(g => {
      const label = el('label', 'lsu-loop');
      const box = el('input'); box.type = 'checkbox'; box.checked = Logic.followsGroup(cfg(), g.id);
      box.setAttribute('aria-label', `${g.label} follows the screen`);
      box.addEventListener('change', () => { cfg().follow = { groups: Logic.toggleGroup((cfg().follow || {}).groups, g.id, box.checked) }; keep(); });
      label.append(box, document.createTextNode(' ' + g.label));
      row.appendChild(label);
    });
    wrap.appendChild(row);
    return wrap;
  }

  // ── Pulse with the music ──
  function pulseBlock() {
    const wrap = el('div', 'lsu-rows');
    wrap.appendChild(heading('Pulse with the music'));
    wrap.appendChild(hint('Lights you tick get a little brighter and dimmer with the sound coming in. They never go fully dark. Off until you tick it. In practice it shows on the stage only.'));
    const groups = Logic.groupsOf(cfg());
    if (!groups.length) { wrap.appendChild(hint('Add lights first.')); return wrap; }
    const pulse = () => (cfg().pulse = Logic.pulseOf(cfg()));
    const row = el('div', 'lsu-row');
    groups.forEach(g => {
      const label = el('label', 'lsu-loop');
      const box = el('input'); box.type = 'checkbox'; box.checked = Logic.pulsesGroup(cfg(), g.id);
      box.setAttribute('aria-label', `${g.label} pulses with the music`);
      box.addEventListener('change', () => { const p = pulse(); p.groups = Logic.toggleGroup(p.groups, g.id, box.checked); keep(); });
      label.append(box, document.createTextNode(' ' + g.label));
      row.appendChild(label);
    });
    wrap.appendChild(row);
    const range = el('div', 'lsu-row');
    const field = (key, label) => {
      const i = el('input', 'setting-input lsu-secs'); i.type = 'number'; i.min = '10'; i.max = '100'; i.step = '5'; i.value = Logic.pulseOf(cfg())[key];
      i.setAttribute('aria-label', `${label} brightness, percent`);
      i.addEventListener('change', () => { pulse()[key] = Logic.percent(i.value); keep(); });
      return [el('span', 'lsu-meta lsu-unit', label), i, el('span', 'lsu-meta lsu-unit', '%')];
    };
    const songs = el('label', 'lsu-loop');
    const sb = el('input'); sb.type = 'checkbox'; sb.checked = Logic.pulseOf(cfg()).songsOnly;
    sb.addEventListener('change', () => { pulse().songsOnly = sb.checked; keep(); });
    songs.append(sb, document.createTextNode(' Only while there is singing'));
    range.append(...field('floor', 'Dimmest'), ...field('ceiling', 'Brightest'), songs);
    wrap.appendChild(range);
    return wrap;
  }

  // ── Physical sliders ──
  const learn = (target) => L().api('/fader/learn', target).then(r => { if (r.ok) L().adopt(r.data); else message = r.data.message || 'That didn’t work.'; redraw(); });
  const clearFader = (target) => L().api('/fader/clear', target).then(r => { if (r.ok) L().adopt(r.data); else message = r.data.message || 'That didn’t work.'; redraw(); });

  function slidersBlock() {
    const st = L().status();
    const wrap = el('div', 'lsu-rows');
    wrap.appendChild(heading('Physical sliders'));
    wrap.appendChild(hint(st.learning ? 'Move a slider on your controller now.' : 'Plug in a controller with sliders. Click Learn on a mood or a light, then move a slider. It then sets that mood’s or light’s level.'));
    const rowFor = (kind, id, name) => {
      const target = { kind, id };
      const f = Logic.faderFor(cfg(), kind, id);
      const waiting = !!st.learning && st.learning.kind === kind && st.learning.id === id;
      const row = el('div', 'lsu-row');
      row.append(el('span', 'lsu-name', name), el('span', 'lsu-meta', waiting ? 'Waiting for a slider…' : (f ? Logic.faderLabel(f) : 'No slider')));
      row.appendChild(waiting ? button('Cancel', 'secondary', () => learn({ cancel: true })) : button('Learn', 'secondary', () => learn(target)));
      if (f && !waiting) row.appendChild(button('Clear', 'secondary', () => clearFader(target)));
      return row;
    };
    Logic.MOOD_IDS.forEach(id => { const s = cfg().scenes.find(x => x.id === id); if (s) wrap.appendChild(rowFor('scene', id, s.name)); });
    Logic.placed(cfg()).forEach(f => wrap.appendChild(rowFor('light', f.id, f.name)));
    wrap.appendChild(hint('A slider’s first move may jump the level to where the slider is. It works in practice too, but nothing is sent until the lights are on.'));
    return wrap;
  }

  // ── Learn from my desk ──
  let deskName = '';
  let captured = null;        // { id, name }: the look just saved from the desk, drawn on the stage below
  let capturing = false;

  async function capture() {
    capturing = true; message = ''; redraw();
    const r = await L().api('/capture', { name: deskName });
    capturing = false;
    if (r.ok) {
      L().adopt(r.data);
      captured = { id: r.data.scene.id, name: r.data.scene.name };
      deskName = '';
      tried = true;
      await L().go(captured.id, { fade: 0 });
    } else message = r.data.message || 'Nothing was saved.';
    redraw();
  }

  function deskBlock() {
    const wrap = el('div', 'lsu-rows');
    wrap.appendChild(heading('Learn from my desk'));
    const why = Logic.deskLine(cfg());
    if (why) { wrap.appendChild(hint(why)); return wrap; }
    wrap.appendChild(hint('Set your desk to the look you want, name it here, and press Capture. Kairo listens through the adapter and saves what your lights are showing.'));
    const name = el('input', 'setting-input');
    name.type = 'text'; name.maxLength = 40; name.placeholder = 'Name of the look'; name.value = deskName; name.setAttribute('aria-label', 'Name of the look');
    name.addEventListener('input', () => { deskName = name.value; go.disabled = !deskName.trim() || capturing; });
    const go = button(capturing ? 'Listening…' : 'Capture', 'secondary', capture);
    go.disabled = !deskName.trim() || capturing;
    const row = el('div', 'lsu-row');
    row.append(name, go);
    wrap.appendChild(row);
    if (captured && cfg().scenes.some(s => s.id === captured.id)) {
      wrap.appendChild(hint(`Saved “${captured.name}”. This is how it looks on your stage:`, 'lsu-ok'));
      wrap.appendChild(stage(false, (f) => Logic.preview(cfg(), captured.id, f.id, false, L().status().gains)));
    }
    return wrap;
  }

  // One control on its own, for the Lights workspace's Controls section. Its heading is the panel's title.
  const CONTROL_BLOCKS = { faders: slidersBlock, chases: chasesBlock, follow: followBlock, pulse: pulseBlock, desk: deskBlock };
  function controlView(kind, again) {
    redraw = again;
    const root = el('div', 'lsu-add');
    const block = CONTROL_BLOCKS[kind]();
    if (block.firstChild && block.firstChild.classList.contains('lsu-sub')) block.firstChild.remove();
    root.appendChild(block);
    if (message) root.appendChild(el('p', 'setting-hint lsu-warn', message));
    return root;
  }

  // ── Try in practice ──
  function practiceStep() {
    const st = L().status();
    const body = el('div', 'lsu-rows');
    if (!Logic.hasMoods(cfg())) {
      body.append(hint('Make your moods first.'), button('Go to moods', 'secondary lsu-link', () => go('moods')));
      return card('Try it in practice', button('Ready to go live', 'primary', () => go('live')), body);
    }
    body.appendChild(hint(cfg().enabled ? 'Lights are on, so these change the real lights.' : 'Click a mood to see it on the stage. Nothing is sent to your lights.'));
    const row = el('div', 'lsu-moodbar');
    Logic.MOOD_IDS.forEach(id => {
      const s = cfg().scenes.find(x => x.id === id);
      const on = !st.blackout && st.scene === id;
      const b = el('button', 'lsu-mood' + (on ? ' on' : ''), s.name);
      b.type = 'button';
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.addEventListener('click', async () => { tried = true; await L().go(id); redraw(); });
      row.appendChild(b);
    });
    body.append(row, stage(false, (f) => Logic.preview(cfg(), st.scene, f.id, st.blackout, st.gains, st)), chasesBlock(), followBlock(), pulseBlock(), slidersBlock());
    return card('Try it in practice', button('Ready to go live', 'primary', () => go('live')), body);
  }

  // ── Go live ──
  const checks = () => {
    const d = Logic.done(cfg(), tried);
    return [['Lights added', d.find], ['Lights placed', d.place], ['Moods made', d.moods], ['Tried in practice', d.practice]];
  };

  async function setLive(on) {
    cfg().enabled = on;
    if (!(await keep())) cfg().enabled = !on;
    redraw();
  }

  function advanced() {
    const d = el('details', 'lsu-adv');
    d.open = advancedOpen;
    d.addEventListener('toggle', () => { advancedOpen = d.open; });
    d.appendChild(el('summary', '', 'Advanced'));
    const f = (label, ...nodes) => { const g = el('div', 'lsu-field'); g.append(el('label', 'setting-label', label), ...nodes); return g; };
    const proto = el('select', 'setting-input');
    (outputs.length ? outputs : [{ id: 'artnet', name: 'Network box' }, { id: 'sacn', name: 'Network box, sACN' }]).filter(o => o.available !== false).forEach(o => proto.appendChild(Object.assign(document.createElement('option'), { value: o.id, textContent: o.name, selected: o.id === cfg().protocol })));
    proto.addEventListener('change', () => { cfg().protocol = proto.value; if (proto.value === 'usb') findUsb(); if (proto.value === 'artnet' && cfg().address === 'multicast') cfg().address = '255.255.255.255'; keep(); });
    const usbOn = cfg().protocol === 'usb';
    const addr = el('input', 'setting-input'); addr.value = cfg().address; addr.spellcheck = false; addr.placeholder = '192.168.1.50';
    addr.addEventListener('change', () => { cfg().address = addr.value.trim(); keep(); });
    if (usbOn) {
      const u = cfg().usb || (cfg().usb = { port: '', family: 'open', universe: 1 });
      const fam = el('select', 'setting-input');
      [['open', 'Open type (Kairo makes the signal)'], ['pro', 'Pro type (the adapter makes the signal)']].forEach(([v, t]) => fam.appendChild(Object.assign(document.createElement('option'), { value: v, textContent: t, selected: u.family === v })));
      fam.addEventListener('change', () => { u.family = fam.value; keep(); });
      const uni = el('input', 'setting-input'); uni.type = 'number'; uni.min = '1'; uni.max = '32768'; uni.value = u.universe; uni.setAttribute('aria-label', 'Universe sent to the adapter');
      uni.addEventListener('change', () => { u.universe = Number(uni.value) || 1; keep(); });
      d.append(f('Output', proto), f('Adapter', el('span', 'lsu-meta', u.port || 'none chosen')), f('Kind', fam), f('Universe', uni), hint('An adapter sends one universe. Lights set to another universe are not sent.'));
    } else d.append(f('Output', proto), f('Send to', addr), hint('An address such as 192.168.1.50, or 255.255.255.255 to reach every box on this network.'));
    if (cfg().fixtures.length) {
      d.appendChild(heading('Addresses'));
      const head = el('div', 'lsu-addr lsu-cols');
      ['Light', 'Universe', 'First channel', 'Channels'].forEach(t => head.appendChild(el('span', '', t)));
      d.appendChild(head);
      cfg().fixtures.forEach(x => {
        const r = el('div', 'lsu-addr');
        const num = (key, max) => { const i = el('input', 'setting-input'); i.type = 'number'; i.min = '1'; i.max = String(max); i.value = x[key]; i.setAttribute('aria-label', `${x.name} ${key === 'universe' ? 'universe' : 'first channel'}`); i.addEventListener('change', () => { x[key] = Number(i.value) || 0; keep(); }); return i; };
        const size = (typeOf(x) || {}).footprint || ({ dimmer: 1, rgb: 3, rgbw: 4 }[x.kind]) || (x.profile ? x.profile.channels.length : '');
        r.append(el('span', 'lsu-name', x.name), num('universe', 63999), num('address', 512), el('span', 'lsu-meta', String(size)));
        d.appendChild(r);
      });
      d.appendChild(hint('Two lights can’t share a channel; Kairo picks free ones when you add a light. Change these only to match what is set on the light itself.'));
    }
    return d;
  }

  // The words of each slide, sent out as plain text when it goes up (only while the lights are on).
  function slideTextBlock() {
    const wrap = el('div', 'lsu-rows');
    wrap.appendChild(heading('Send slide words'));
    wrap.appendChild(hint('Each time a slide goes up, its words are sent as plain text to an address you choose, for a screen or app that shows them. Only while the lights are on; nothing is sent in practice.'));
    const t = () => (cfg().slideText = Logic.slideTextOf(cfg()));
    const on = el('label', 'lsu-loop');
    const box = el('input'); box.type = 'checkbox'; box.checked = Logic.slideTextOf(cfg()).enabled;
    box.addEventListener('change', () => { t().enabled = box.checked; keep(); });
    on.append(box, document.createTextNode(' Send the words of each slide'));
    const row = el('div', 'lsu-row');
    const addr = el('input', 'setting-input'); addr.value = Logic.slideTextOf(cfg()).address; addr.spellcheck = false; addr.placeholder = '192.168.1.60';
    addr.setAttribute('aria-label', 'Send slide words to this address');
    addr.addEventListener('change', () => { t().address = addr.value.trim(); keep(); });
    const port = el('input', 'setting-input lsu-secs'); port.type = 'number'; port.min = '1'; port.max = '65535'; port.value = Logic.slideTextOf(cfg()).port;
    port.setAttribute('aria-label', 'Send slide words to this port');
    port.addEventListener('change', () => { t().port = Logic.port(port.value); keep(); });
    row.append(el('span', 'lsu-meta lsu-unit', 'Address'), addr, el('span', 'lsu-meta lsu-unit', 'Port'), port);
    wrap.append(on, row);
    return wrap;
  }

  function liveStep() {
    const body = el('div', 'lsu-rows');
    const ready = Logic.placed(cfg()).length > 0;
    checks().forEach(([label, ok]) => {
      const r = el('div', 'lsu-check' + (ok ? ' ok' : ''));
      r.append(el('span', 'lsu-tick', ok ? '✓' : '○'), el('span', '', label));
      body.appendChild(r);
    });
    const boxes = (scan && scan.boxes) || [];
    if (boxes.length > 1 || (boxes.length === 1 && cfg().address !== boxes[0].ip)) {
      const sel = el('select', 'setting-input');
      sel.setAttribute('aria-label', 'Send to');
      sel.appendChild(Object.assign(document.createElement('option'), { value: '255.255.255.255', textContent: 'Every box on this network', selected: cfg().address === '255.255.255.255' }));
      boxes.forEach(b => sel.appendChild(Object.assign(document.createElement('option'), { value: b.ip, textContent: b.name || b.ip, selected: cfg().address === b.ip })));
      sel.addEventListener('change', () => { cfg().address = sel.value; keep(); });
      const g = el('div', 'lsu-field');
      g.append(el('label', 'setting-label', 'Send lights to'), sel);
      body.appendChild(g);
    }
    body.appendChild(cfg().enabled
      ? hint('The lights are on. Moods you click here, or that the order of service calls, change the real lights.', 'lsu-ok')
      : hint(ready ? 'Going live sends your moods to the lights. You can go back to practice any time.' : 'Place at least one light before going live.'));
    body.appendChild(slideTextBlock());
    body.appendChild(advanced());
    const act = cfg().enabled ? button('Back to practice', 'secondary', () => setLive(false)) : button('Turn lights on', 'primary', () => setLive(true));
    if (!cfg().enabled && !ready) act.setAttribute('disabled', '');
    return card('Go live', act, body);
  }

  // ── The frame ──
  function card(title, action, ...body) {
    const c = el('div', 'settings-section lsu-card');
    const head = el('div', 'settings-section-head');
    head.appendChild(el('div', 'settings-section-label', title));
    if (action) head.appendChild(action);
    c.appendChild(head);
    c.append(...body);
    if (message) c.appendChild(el('p', 'setting-hint lsu-warn', message));
    const foot = el('div', 'lsu-foot');
    if (step !== Logic.STEPS[0].id) foot.appendChild(button('Back', 'secondary', () => go(Logic.stepBefore(step))));
    if (step !== Logic.STEPS[Logic.STEPS.length - 1].id) foot.appendChild(button('Next', 'secondary', () => go(Logic.stepAfter(step))));
    c.appendChild(foot);
    return c;
  }

  function go(id) { step = id; message = ''; redraw(); }

  function banner() {
    const live = cfg().enabled;
    const b = el('div', 'lsu-banner' + (live ? ' live' : ''));
    b.setAttribute('role', 'status');
    b.appendChild(el('span', '', live ? 'Live: the lights are on' : 'Practice: nothing is sent to the lights'));
    b.appendChild(live ? button('Back to practice', 'secondary', () => setLive(false)) : button('Go live…', 'secondary', () => go('live')));
    return b;
  }

  function stepper() {
    const d = Logic.done(cfg(), tried);
    const nav = el('nav', 'lsu-steps');
    nav.setAttribute('aria-label', 'Setup steps');
    Logic.STEPS.forEach((s, i) => {
      const b = el('button', 'lsu-step' + (s.id === step ? ' current' : '') + (d[s.id] ? ' done' : ''));
      b.type = 'button';
      if (s.id === step) b.setAttribute('aria-current', 'step');
      b.append(el('span', 'lsu-num', d[s.id] ? '✓' : String(i + 1)), el('span', '', s.name));
      b.addEventListener('click', () => go(s.id));
      nav.appendChild(b);
    });
    return nav;
  }

  // The whole guided view; the Lights view calls this on every draw.
  function view(again) {
    redraw = again;
    if (!types.length) loadTypes();
    if (!usb) findUsb();
    // A mood that is already up counts as tried (coming back to the page).
    if (Logic.MOOD_IDS.includes(L().status().scene)) tried = true;
    if (!step) step = Logic.firstOpen(cfg(), tried);
    const body = { find: findCard, place: placeStep, moods: moodsStep, practice: practiceStep, live: liveStep }[step]();
    const root = el('div', 'lsu');
    root.append(banner(), stepper(), body);
    return root;
  }

  const style = document.createElement('style');
  style.textContent = `
    .lsu { max-width: 880px; width: 100%; margin: 0 auto; padding: 20px 20px 40px; display: flex; flex-direction: column; gap: 16px; }
    .lsu-banner { display: flex; align-items: center; gap: 12px; padding: 10px 14px; border: 1px solid var(--border-md); border-radius: 8px; font-size: 13px; font-weight: 600; }
    .lsu-banner > span { flex: 1; }
    .lsu-banner.live { border-color: var(--green); color: var(--green); }
    .lsu-banner .modal-btn { padding: 6px 14px; font-size: var(--fs-xs); }
    .lsu-steps { display: flex; gap: 6px; flex-wrap: wrap; }
    .lsu-step { display: flex; align-items: center; gap: 8px; padding: 8px 14px 8px 8px; border-radius: 999px; border: 1px solid var(--border-md); background: none; color: var(--text-2); font: inherit; font-size: 13px; cursor: pointer; }
    .lsu-step:hover { background: var(--bg-hover); }
    .lsu-step.current { border-color: var(--brand); color: var(--text); font-weight: 600; }
    .lsu-num { width: 22px; height: 22px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 700; background: var(--bg-hover); }
    .lsu-step.current .lsu-num { background: var(--brand); color: #fff; }
    .lsu-step.done .lsu-num { background: var(--green); color: #fff; }
    .lsu-card { gap: 12px; }
    .lsu-sub { margin-top: 12px; font-size: 11px; font-weight: 700; letter-spacing: 0.5px; text-transform: uppercase; color: var(--text-3); }
    .lsu-rows { display: flex; flex-direction: column; gap: 8px; }
    .lsu-row { display: flex; align-items: center; gap: 10px; }
    .lsu-row .lsu-name { flex: 0 1 200px; min-width: 0; font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .lsu-row .lsu-rename { flex: 0 1 200px; min-width: 0; }
    .lsu-meta { font-size: 12px; color: var(--text-3); }
    .lsu-row .lsu-meta { flex: 0 1 190px; min-width: 0; }
    .lsu-row .modal-btn { padding: 6px 12px; font-size: var(--fs-xs); }
    .lsu-box { font-size: 12px; font-weight: 700; color: var(--text-2); margin-top: 4px; }
    .lsu-done, .lsu-ok { color: var(--green); font-size: 12px; font-weight: 600; margin: 0; }
    .lsu-warn { color: var(--brand); }
    .lsu-addall { align-self: flex-start; }
    .lsu-link { align-self: flex-start; }
    .lsu-kinds { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 8px; }
    .lsu-kind { display: grid; grid-template-columns: 36px 1fr; grid-template-rows: auto auto; column-gap: 10px; align-items: center; text-align: left; padding: 10px; border: 1px solid var(--border-md); border-radius: 8px; background: none; color: var(--text); font: inherit; cursor: pointer; }
    .lsu-kind:hover { background: var(--bg-hover); border-color: var(--brand); }
    .lsu-kind .lsu-ic { grid-row: 1 / 3; }
    .lsu-kind-name { font-size: 13px; font-weight: 600; }
    .lsu-kind-blurb { font-size: 11px; color: var(--text-3); }
    .lsu-ic { display: inline-flex; width: 32px; height: 32px; flex: none; }
    .lsu-ic svg { width: 100%; height: 100%; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; color: var(--text-2); }
    .lsu-body { fill: rgba(255,255,255,0.06); }
    .lsu-lens { fill: var(--tint, transparent); fill-opacity: var(--lvl, 0); stroke: currentColor; }
    .lsu-pic.on .lsu-lens { stroke: var(--tint); }
    .lsu-pic { display: inline-flex; border-radius: 50%; }
    .lsu-pic.on { filter: drop-shadow(0 0 7px var(--tint)); }
    .lsu-pic.blinking { animation: lsu-blink 0.5s steps(1) infinite; }
    @keyframes lsu-blink { 50% { opacity: 0.2; } }
    .lsu-place { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: 16px; align-items: start; }
    .lsu-tray { display: flex; flex-direction: column; gap: 6px; }
    .lsu-tray .lsu-sub { margin-top: 0; }
    .lsu-chip { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--border-md); border-radius: 8px; background: none; color: var(--text); font: inherit; font-size: 13px; cursor: grab; text-align: left; touch-action: none; }
    .lsu-chip:hover { background: var(--bg-hover); border-color: var(--brand); }
    .lsu-chip-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .lsu-stage { position: relative; aspect-ratio: 16 / 10; width: min(100%, max(420px, calc((100vh - 340px) * 1.6))); margin: 0 auto; border-radius: 10px; background: #08080a; border: 1px solid var(--border); background-image: linear-gradient(rgba(255,255,255,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.04) 1px, transparent 1px); background-size: 10% 10%; overflow: hidden; }
    .lsu-stage.over { border-color: var(--brand); }
    .lsu-edge { position: absolute; left: 0; right: 0; text-align: center; font-size: 10px; letter-spacing: 0.8px; text-transform: uppercase; color: var(--text-3); pointer-events: none; }
    .lsu-edge.back { top: 6px; }
    .lsu-edge.front { bottom: 6px; padding-top: 4px; border-top: 1px dashed var(--border-md); bottom: 0; padding-bottom: 6px; }
    .lsu-spot { position: absolute; transform: translate(-50%, -50%); display: flex; flex-direction: column; align-items: center; gap: 2px; padding: 4px; border: 1px solid transparent; border-radius: 8px; background: none; color: var(--text); font: inherit; touch-action: none; }
    .lsu-stage.interactive .lsu-spot { cursor: grab; }
    .lsu-stage.interactive .lsu-spot:hover, .lsu-spot:focus-visible { border-color: var(--brand); outline: none; }
    .lsu-spot.lifted { opacity: 0.3; }
    .lsu-spot-name { font-size: 10px; max-width: 90px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2); }
    .lsu-ghost { position: fixed; z-index: 1000; transform: translate(-50%, -50%); pointer-events: none; opacity: 0.85; }
    .lsu-chase { padding: 10px; border: 1px solid var(--border); border-radius: 8px; }
    .lsu-secs { width: 84px; flex: none; }
    .lsu-unit { flex: none !important; }
    .lsu-loop { font-size: 12px; color: var(--text-2); display: inline-flex; align-items: center; gap: 4px; flex: 1; }
    .lsu-dots { display: flex; gap: 4px; flex: none; }
    .lsu-dots i { width: 12px; height: 12px; border-radius: 50%; }
    .lsu-dots i.off { border: 1px solid var(--border-md); }
    .lsu-row .lsu-dots + .lsu-meta { flex: 1 1 auto; }
    .lsu-moodbar { display: flex; flex-wrap: wrap; gap: 8px; }
    .lsu-mood { padding: 10px 18px; border-radius: 8px; border: 1px solid var(--border-md); background: none; color: var(--text); font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
    .lsu-mood:hover { background: var(--bg-hover); }
    .lsu-mood.on { border-color: var(--brand); background: var(--brand); color: #fff; }
    .lsu-check { display: flex; align-items: center; gap: 10px; font-size: 13px; color: var(--text-2); }
    .lsu-check.ok { color: var(--text); }
    .lsu-tick { width: 18px; text-align: center; color: var(--text-3); }
    .lsu-check.ok .lsu-tick { color: var(--green); font-weight: 700; }
    .lsu-field { display: flex; align-items: center; gap: 10px; margin: 4px 0; }
    .lsu-field > .setting-label { width: 120px; margin: 0; flex: none; }
    .lsu-field .setting-input { flex: 0 1 240px; min-width: 0; }
    .lsu-adv { margin-top: 8px; padding-top: 10px; border-top: 1px solid var(--border); }
    .lsu-adv summary { cursor: pointer; font-size: 12px; font-weight: 700; color: var(--text-2); margin-bottom: 8px; }
    .lsu-addr { display: grid; grid-template-columns: minmax(100px, 1fr) 90px 110px 70px; gap: 8px; align-items: center; padding: 4px 0; }
    .lsu-addr .setting-input { width: 100%; min-width: 0; }
    .lsu-addr.lsu-cols { font-size: 10px; font-weight: 700; letter-spacing: 0.4px; text-transform: uppercase; color: var(--text-3); }
    .lsu-add .lsu-sub { }
    .lsu-add { display: flex; flex-direction: column; gap: 12px; }
    .lsu-drop { display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 18px 12px; border: 1.5px dashed var(--border-md); border-radius: 10px; text-align: center; }
    .lsu-drop.over { border-color: var(--brand); background: var(--bg-hover); }
    .lsu-drop-text { font-size: 13px; color: var(--text-2); }
    .lsu-drop-btns { display: flex; gap: 8px; }
    .lsu-drop-btns .modal-btn { padding: 6px 14px; font-size: var(--fs-xs); }
    .lsu-add .lsu-adv summary { font-size: 11px; font-weight: 700; letter-spacing: 0.5px; text-transform: uppercase; color: var(--brand); margin-bottom: 12px; }
    .lsu-add .lsu-adv > :not(summary) + :not(summary) { margin-top: 12px; }
    .lsu-add .lsu-sub { margin: 0; font-size: 13px; font-weight: 600; letter-spacing: 0; text-transform: none; color: var(--text-2); }
    .lsu-add .lsu-rows { gap: 8px; }
    .lsu-add .setting-hint { margin: 0; }
    .lsu-scanrow { display: flex; align-items: center; gap: 12px; }
    .lsu-scanrow > p { flex: 1; margin: 0; }
    .lsu-scanrow .modal-btn { flex: none; padding: 6px 14px; font-size: var(--fs-xs); }
    .lsu-ch { width: 78px; flex: none; }
    .lsu-add .lsu-row .lsu-meta { flex: 1 1 auto; }
    .lsu-usb { display: flex; flex-direction: column; gap: 8px; padding: 12px; border: 1px solid var(--border-md); border-radius: 10px; }
    .lsu-usb.ready { border-color: var(--brand); }
    .lsu-usb-head { display: flex; align-items: center; gap: 12px; }
    .lsu-usb-head > div { flex: 1; min-width: 0; }
    .lsu-usb-name { font-size: 13px; font-weight: 600; }
    .lsu-add .lsu-addall { align-self: flex-end; }
    .lsu-add .lsu-adv { margin-top: 0; }
    .lsu-kinds.compact { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    .lsu-kinds.compact .lsu-kind { grid-template-columns: 28px 1fr; padding: 8px; }
    .lsu-kinds.compact .lsu-kind-blurb { display: none; }
    .lsu-kinds.compact .lsu-ic { width: 26px; height: 26px; }
    .lsu-foot { display: flex; gap: 8px; justify-content: flex-end; margin-top: 4px; padding-top: 12px; border-top: 1px solid var(--border); }
    .lsu-foot .modal-btn { padding: 6px 14px; font-size: var(--fs-xs); }
    @media (max-width: 760px) { .lsu-place { grid-template-columns: minmax(0, 1fr); } }
    @media (prefers-reduced-motion: reduce) { .lsu-pic.blinking { animation: none; opacity: 0.5; } }
  `;
  document.head.appendChild(style);

  window.KairoLightsSetup = { view, addView, controlView, rescan: () => { scan = null; }, go: (id) => { step = id; } };
})();
