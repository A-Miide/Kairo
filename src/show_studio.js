// KAIRO — the Show tab: a grid of moments (columns) by layers (rows). Firing a column puts its layers up on the
// screens, calls its lights look, and the order of service can name it. Rules are in clip_grid_logic.js; the plan is
// docs/CLIP_GRID_AND_LED_SCREENS.md.
//
// The grid starts as the Director's saved Layouts, one column each. Until "Use these as my Layouts" is on, the Layouts
// are untouched and only columns that came from a Layout can put layers on the screens.
'use strict';
(function () {
  const G = window.KairoClipGridLogic;
  const { el } = window.KairoUI;
  let overlay = null;
  let grid = null;
  let colId = null;       // the column picked
  let cellRow = null;     // the layer picked in that column, or null
  let firedId = null;     // the column fired last
  let note = '';          // one line under the grid: what could not be done
  let overlayList = [];   // the overlays the app has, for the Overlay row
  let mediaItems = [];    // the Media Bin's videos and pictures, for the Background and Motion rows
  let clipState = {};     // the clip rows the screens show now: row → clip, or null once cleared
  let confirmDelete = false;

  const button = (label, cls, fn, title) => { const b = el('button', cls, label); b.type = 'button'; if (title) b.title = title; b.addEventListener('click', fn); return b; };
  const col = () => grid.columns.find(c => c.id === colId) || null;
  const lights = () => (window.KairoLighting && window.KairoLighting.config ? window.KairoLighting.config() : null);
  const sources = () => (typeof videoSourceList === 'function' ? videoSourceList().filter(s => s.enabled !== false) : []);
  const mine = () => settings.clipGridOn === true;

  function persist() {
    const patch = { clipGrid: grid };
    settings.clipGrid = grid;
    if (mine()) {
      settings.directorLooks = patch.directorLooks = G.mirrorLayouts(grid);
      window.KairoVideoDirector?.reloadLayouts();
    }
    saveSettingsPatch(patch);
  }
  function setGrid(next) { grid = next; persist(); render(); }

  // Turning it on: every Layout already saved becomes a column first, so none is lost, then the Layouts follow the grid.
  function useAsLayouts(on) {
    settings.clipGridOn = on;
    if (on) { grid = G.addNewLayouts(grid, settings.directorLooks); settings.directorLooks = G.mirrorLayouts(grid); settings.clipGrid = grid; window.KairoVideoDirector?.reloadLayouts(); saveSettingsPatch({ clipGridOn: true, clipGrid: grid, directorLooks: settings.directorLooks }); }
    else saveSettingsPatch({ clipGridOn: false });
    render();
  }

  // Firing: layers through the Director's Layout, then the lights look. What cannot happen is said in one line.
  // The clip rows go to every output page; the whole current state is sent each time, so a window that opens later gets it all.
  function sendClips(changes) {
    Object.assign(clipState, changes);
    fetch(`${SERVER}/api/look/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clips: { '*': clipState } }) })
      .then(r => { if (!r.ok) throw new Error(String(r.status)); })
      .catch((err) => { kairoLogFailure('show-clips-failed')(err); window.kairoProblem?.('The clips did not reach the screens.', 'show-clips'); });
  }
  // `layersOnly`: the server already called the lights (an order-of-service segment started the moment).
  function fire(c, layersOnly) {
    if (!c) return;
    const msgs = [];
    const plan = G.columnPlan(c);
    // Clips go straight to the screens; words, overlays and the camera go through the Director.
    const throughDirector = G.ROW_IDS.some(r => c.cells[r] && !(G.CLIP_ROWS.includes(r) && ['file', 'picture'].includes(c.cells[r].kind)) && !(r === 'motion'));
    if (Object.keys(plan.clips).length) sendClips(plan.clips);
    if (throughDirector) {
      const d = window.KairoVideoDirector;
      const onFile = (settings.directorLooks || []).some(l => l && l.id === c.id);
      if (!d || !d.isShown()) msgs.push('Turn on Director mode to put the layers on the screens.');
      else if (!onFile) msgs.push('This moment is not one of your Layouts yet. Turn on “Use these as my Layouts”.');
      else d.useLayout(c.id);
    }
    if (plan.skipped.length) msgs.push('Some clips cannot play yet.');
    if (!layersOnly && c.light && window.KairoLighting) window.KairoLighting.go(c.light);
    firedId = c.id;
    note = msgs.join(' ');
    render();
  }
  // From the order of service or a trigger: the layers of a column by its id.
  function fireById(id, layersOnly) { if (!grid) grid = G.gridFor(settings); const c = grid.columns.find(x => x.id === id); if (c) fire(c, layersOnly); return !!c; }
  function fireAt(n) { if (!grid) grid = G.gridFor(settings); const c = G.columnAt(grid, n); return c ? fireById(c.id) : false; }

  // ── Drawing ──
  const OFFER = { background: true, motion: true, words: true, overlay: true };
  const rows = () => G.ROWS.filter(r => OFFER[r.id]);
  function cellText(clip) {
    if (!clip) return '';
    if (clip.kind === 'off') return 'No video';
    if (clip.kind === 'file' || clip.kind === 'picture') return clip.name || (clip.kind === 'file' ? 'Video' : 'Picture');
    if (clip.kind === 'input') { const s = sources().find(x => x.id === clip.videoId); return clip.videoId === '@first' || !clip.videoId ? 'First input' : s ? s.name || 'Input' : 'Input'; }
    if (clip.kind === 'words') {
      const on = G.WORD_LAYERS.filter(k => clip.layers[k]);
      return on.length === G.WORD_LAYERS.length ? 'All words' : on.length ? on.map(k => k[0].toUpperCase() + k.slice(1)).join(', ') : 'None';
    }
    if (clip.kind === 'overlays') return clip.ids === null ? '' : clip.ids.length ? `${clip.ids.length} overlay${clip.ids.length === 1 ? '' : 's'}` : 'No overlays';
    return clip.kind;
  }

  // The left column, as in the Lights workspace: Moments (like Looks), then Screens and Layouts.
  function leftColumn() {
    const col$ = el('div', 'ls-col');
    const head = el('div', 'ls-head');
    head.append(el('div', 'ls-title', `Moments (${grid.columns.length})`), button('New moment', 'modal-btn secondary', () => { const next = G.newColumn(grid, ''); colId = next.columns[next.columns.length - 1].id; cellRow = null; confirmDelete = false; setGrid(next); }, 'Make a new moment'));
    col$.appendChild(head);
    const list = el('div', 'ls-looks');
    grid.columns.forEach((c, i) => {
      const row = button('', 'ls-look' + (c.id === colId ? ' active' : ''), () => { colId = c.id; cellRow = null; confirmDelete = false; render(); });
      row.appendChild(el('span', 'ls-look-name', c.name));
      if (c.id === firedId) row.appendChild(el('span', 'ls-live', 'Live'));
      if (i < 9) row.title = `Alt+${i + 1}, OSC and macros: column-${i + 1}`;
      list.appendChild(row);
    });
    if (!grid.columns.length) list.appendChild(el('p', 'setting-hint', 'No moments yet. A moment is what the screens and lights do together: Worship, Message, Altar call.'));
    col$.appendChild(list);

    const sh = el('div', 'ls-head ls-sub'); sh.appendChild(el('div', 'ls-title', 'Screens')); col$.appendChild(sh);
    grid.screens.forEach(s => { const r = el('div', 'ss-screen'); r.append(el('span', '', s.name), el('span', 'ss-dim', s.kind === 'wall' ? 'LED wall' : 'Your outputs')); col$.appendChild(r); });
    if (!G.hasWall(grid)) col$.appendChild(button('Add an LED wall', 'ss-link', () => setGrid(G.addWall(grid, 'LED wall')), 'Only for churches with an LED wall'));
    col$.appendChild(el('p', 'setting-hint', 'A moment puts the same layers on every screen. Mapping a picture onto an LED wall comes later.'));

    const lh = el('div', 'ls-head ls-sub'); lh.appendChild(el('div', 'ls-title', 'Layouts')); col$.appendChild(lh);
    const sw = el('label', 'ss-switch');
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = mine();
    cb.addEventListener('change', () => useAsLayouts(cb.checked));
    sw.append(cb, el('span', '', 'Use these as my Layouts'));
    col$.append(sw, el('p', 'setting-hint', mine() ? 'The Director’s Layouts follow this grid, in this order. Alt+1 to 9 load moments 1 to 9.' : 'Off: your Layouts are untouched. Turn on to build moments here.'));
    return col$;
  }

  // ── Preview and Program ──
  // Two small screens above the grid: Preview is the moment picked (staged, nothing sent), Program is the moment on the
  // screens now. Both draw the moment's clips the same way, so what Preview shows is what GO will put up.
  const monCache = {};   // 'preview' | 'program' → { sig, node }: kept so a playing clip does not restart on every redraw
  const BLEND = { add: 'plus-lighter', multiply: 'multiply', screen: 'screen' };
  function monitor(kind, c) {
    const wrap = el('div', 'ss-mon');
    const head = el('div', 'ss-mon-head');
    head.append(el('span', 'ls-title', kind === 'preview' ? 'Preview' : 'Program'), el('span', 'ss-dim', c ? c.name : kind === 'preview' ? 'No moment' : 'Nothing live yet'));
    if (kind === 'preview') {
      const live = !!c && c.id === firedId;
      const go = button(live ? 'Live' : 'Send to Program', 'modal-btn ' + (live ? 'secondary' : 'primary'), () => fire(c), c ? `Put “${c.name}” on the screens` : '');
      go.disabled = !c || live;
      head.appendChild(go);
    }
    wrap.appendChild(head);
    const sig = c ? JSON.stringify([c.id, c.light, c.cells]) : '';
    let cached = monCache[kind];
    if (!cached || cached.sig !== sig) {
      const box = el('div', 'ss-screenbox');
      if (c) {
        G.CLIP_ROWS.forEach(row => {
          const clip = c.cells[row];
          if (!clip || (clip.kind !== 'file' && clip.kind !== 'picture')) return;
          const m = el(clip.kind === 'file' ? 'video' : 'img', 'ss-layer');
          if (clip.kind === 'file') { m.muted = true; m.loop = clip.loop !== false; m.autoplay = true; m.playsInline = true; m.playbackRate = clip.speed || 1; }
          m.src = typeof authedMediaUrl === 'function' ? authedMediaUrl(clip.path) : clip.path;
          m.style.opacity = String((clip.opacity == null ? 100 : clip.opacity) / 100);
          m.style.mixBlendMode = BLEND[clip.blend] || 'normal';
          m.addEventListener('error', () => m.remove());
          box.appendChild(m);
        });
        const bg = c.cells.background;
        if (bg && bg.kind === 'input') box.appendChild(el('span', 'ss-chip ss-chip-top', 'Live input'));
        const chips = el('div', 'ss-chips');
        const w = c.cells.words;
        if (w) chips.appendChild(el('span', 'ss-chip', cellText(w)));
        const o = c.cells.overlay;
        if (o && o.ids && o.ids.length) chips.appendChild(el('span', 'ss-chip', cellText(o)));
        if (chips.childNodes.length) box.appendChild(chips);
      }
      cached = monCache[kind] = { sig, node: box };
    }
    wrap.appendChild(cached.node);
    cached.node.querySelectorAll('video').forEach(v => { const p = v.play(); if (p && p.catch) p.catch(() => {}); });
    const L = lights();
    const look = c && c.light && L ? (L.scenes || []).find(x => x.id === c.light) : null;
    wrap.appendChild(el('div', 'ss-dim', look ? `Lights: ${look.name}` : 'Lights: no change'));
    return wrap;
  }
  function monitors() {
    const row = el('div', 'ss-mons');
    row.append(monitor('preview', col()), monitor('program', grid.columns.find(x => x.id === firedId) || null));
    return row;
  }

  function gridView() {
    const wrap = el('div', 'ss-grid-wrap');
    if (!grid.columns.length) {
      const none = el('div', 'ls-empty');
      none.append(el('p', 'setting-hint', 'Make a moment to set what the screens and lights do together.'), button('New moment', 'modal-btn primary', () => { const next = G.newColumn(grid, ''); colId = next.columns[0].id; setGrid(next); }));
      wrap.appendChild(none);
      return wrap;
    }
    const table = el('div', 'ss-table');
    table.style.gridTemplateColumns = `84px repeat(${grid.columns.length}, minmax(120px, 1fr))`;
    table.appendChild(el('div', 'ss-corner'));
    grid.columns.forEach((c, i) => {
      const h = button('', 'ss-colhead' + (c.id === colId ? ' sel' : '') + (c.id === firedId ? ' live' : ''), () => { colId = c.id; cellRow = null; confirmDelete = false; render(); }, 'Show this moment in Preview');
      h.append(el('span', 'ss-num', i < 9 ? String(i + 1) : ''), el('span', 'ss-name', c.name));
      table.appendChild(h);
    });
    rows().forEach(r => {
      table.appendChild(el('div', 'ss-rowname', r.name));
      grid.columns.forEach(c => {
        const clip = c.cells[r.id];
        table.appendChild(button(cellText(clip), 'ss-cell' + (clip ? ' full' : '') + (c.id === colId && cellRow === r.id ? ' sel' : ''), () => { colId = c.id; cellRow = r.id; confirmDelete = false; render(); }, clip ? '' : 'Empty: leaves this layer as it was'));
      });
    });
    wrap.appendChild(table);
    if (note) wrap.appendChild(el('p', 'setting-hint ss-warn', note));
    return wrap;
  }

  function cellEditor(c, row) {
    const box = el('div', 'ss-edit');
    const name = G.ROWS.find(r => r.id === row).name;
    box.appendChild(el('div', 'ls-title ls-sub', name));
    const clip = c.cells[row];
    // Editing the moment that is live changes the screens at once; any other moment waits for its GO.
    const set = (v) => {
      setGrid(G.setClip(grid, c.id, row, v));
      if (c.id === firedId && G.CLIP_ROWS.includes(row)) {
        const next = grid.columns.find(x => x.id === c.id);
        const plan = next ? G.columnPlan(next) : null;
        if (plan && row in plan.clips) sendClips({ [row]: plan.clips[row] });   // Leave as it is sends nothing: the screen keeps what it shows
      }
    };
    if (row === 'background' || row === 'motion') {
      const bg = row === 'background';
      const sel = el('select', 'setting-input');
      sel.setAttribute('aria-label', name);
      sel.appendChild(new Option('Leave as it is', ''));
      sel.appendChild(new Option(bg ? 'No video or clip' : 'Clear this layer', 'off'));
      if (bg) { sel.appendChild(new Option('First input', 'in:@first')); sources().forEach(s => sel.appendChild(new Option(s.name || 'Input', 'in:' + s.id))); }
      sel.appendChild(new Option('Video from the Media Bin', 'file'));
      sel.appendChild(new Option('Picture from the Media Bin', 'picture'));
      sel.value = !clip ? '' : clip.kind === 'off' ? 'off' : clip.kind === 'input' ? 'in:' + (clip.videoId || '@first') : clip.kind;
      sel.addEventListener('change', () => {
        const v = sel.value;
        if (v === '') return set(null);
        if (v === 'off') return set({ kind: 'off' });
        if (v.startsWith('in:')) return set({ kind: 'input', videoId: v.slice(3) });
        const first = mediaItems.find(m => (v === 'file' ? m.kind === 'video' : m.kind === 'image'));
        if (!first) { note = `There is no ${v === 'file' ? 'video' : 'picture'} in the Media Bin yet.`; return render(); }
        set({ kind: v, path: first.url, name: first.name });
      });
      box.appendChild(sel);
      if (clip && (clip.kind === 'file' || clip.kind === 'picture')) {
        const pick = el('select', 'setting-input'); pick.setAttribute('aria-label', 'File');
        mediaItems.filter(m => (clip.kind === 'file' ? m.kind === 'video' : m.kind === 'image')).forEach(m => pick.appendChild(new Option(m.name, m.url)));
        if (!mediaItems.some(m => m.url === clip.path)) pick.appendChild(new Option(clip.name || 'Missing file', clip.path));
        pick.value = clip.path;
        pick.addEventListener('change', () => { const m = mediaItems.find(x => x.url === pick.value); set(Object.assign({}, clip, { path: pick.value, name: m ? m.name : clip.name })); });
        box.appendChild(pick);
        const slider = (label, min, max, step, val, fmt, apply) => {
          const r = el('div', 'ls-row');
          const inp = el('input'); inp.type = 'range'; inp.min = String(min); inp.max = String(max); inp.step = String(step); inp.value = String(val); inp.setAttribute('aria-label', label);
          const out = el('span', 'ls-pct', fmt(val));
          inp.addEventListener('input', () => { out.textContent = fmt(Number(inp.value)); });
          inp.addEventListener('change', () => set(Object.assign({}, clip, apply(Number(inp.value)))));
          r.append(el('span', 'ls-label', label), inp, out);
          return r;
        };
        box.appendChild(slider('Opacity', 0, 100, 1, clip.opacity, v => `${v}%`, v => ({ opacity: v })));
        const bl = el('select', 'setting-input'); bl.setAttribute('aria-label', 'Blend');
        [['normal', 'Normal'], ['add', 'Add (glow)'], ['multiply', 'Multiply (darken)'], ['screen', 'Screen (lighten)']].forEach(([k, l]) => bl.appendChild(new Option(l, k)));
        bl.value = clip.blend;
        bl.addEventListener('change', () => set(Object.assign({}, clip, { blend: bl.value })));
        box.appendChild(bl);
        if (clip.kind === 'file') {
          box.appendChild(slider('Speed', 0.25, 4, 0.25, clip.speed, v => `${v}×`, v => ({ speed: v })));
          const l = el('label', 'ss-check'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = clip.loop;
          cb.addEventListener('change', () => set(Object.assign({}, clip, { loop: cb.checked })));
          l.append(cb, el('span', '', 'Loop')); box.appendChild(l);
        }
      }
    } else if (row === 'words') {
      const cur = clip ? clip.layers : null;
      G.WORD_LAYERS.forEach(k => {
        const l = el('label', 'ss-check'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = cur ? cur[k] : true;
        cb.addEventListener('change', () => { const layers = Object.assign({}, cur || { bible: true, slide: true, media: true, timer: true }, { [k]: cb.checked }); set({ kind: 'words', layers }); });
        l.append(cb, el('span', '', k[0].toUpperCase() + k.slice(1))); box.appendChild(l);
      });
      if (clip) box.appendChild(button('Leave as it is', 'ss-link', () => set(null)));
      else box.appendChild(el('p', 'setting-hint', 'Empty: the words layers stay as they were. Tick or untick to set them.'));
    } else if (row === 'overlay') {
      const cur = clip && clip.ids ? clip.ids : [];
      if (!overlayList.length) box.appendChild(el('p', 'setting-hint', 'No overlays yet. Make them in the Overlays panel.'));
      overlayList.forEach(o => {
        const l = el('label', 'ss-check'); const cb = el('input'); cb.type = 'checkbox'; cb.checked = cur.includes(o.id);
        cb.addEventListener('change', () => set({ kind: 'overlays', ids: cb.checked ? [...cur, o.id] : cur.filter(x => x !== o.id) }));
        l.append(cb, el('span', '', o.name || o.id)); box.appendChild(l);
      });
      if (clip) box.appendChild(button('Leave as it is', 'ss-link', () => set(null)));
    }
    return box;
  }

  // The settings column, as in the Lights workspace: a bar with the name and Delete, then the moment's settings.
  function inspector() {
    const box = el('div', 'ls-props');
    const c = col();
    if (!c) { box.appendChild(el('p', 'setting-hint', 'Pick a moment to set what it does.')); return box; }
    const bar = el('div', 'ls-bar');
    const name = el('input', 'setting-input ls-name'); name.type = 'text'; name.value = c.name; name.maxLength = 40; name.setAttribute('aria-label', 'Moment name');
    name.addEventListener('change', () => { const n = name.value.trim(); if (n && n !== c.name) { grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === c.id ? Object.assign({}, x, { name: n }) : x)) })); persist(); render(); } });
    bar.append(name, button(confirmDelete ? 'Really delete?' : 'Delete', 'modal-btn secondary', () => {
      if (!confirmDelete) { confirmDelete = true; render(); return; }
      confirmDelete = false;
      const next = G.normalize(Object.assign({}, grid, { columns: grid.columns.filter(x => x.id !== c.id) }));
      colId = next.columns[0] ? next.columns[0].id : null; cellRow = null; setGrid(next);
    }));
    box.appendChild(bar);
    const L = lights();
    if (L && (L.fixtures || []).length) {
      box.appendChild(el('div', 'ls-title', 'Lights'));
      const sel = el('select', 'setting-input'); sel.setAttribute('aria-label', 'Lights look');
      sel.appendChild(new Option('No change', ''));
      (L.scenes || []).forEach(s => sel.appendChild(new Option(s.name, s.id)));
      sel.value = (L.scenes || []).some(s => s.id === c.light) ? c.light : '';
      sel.addEventListener('change', () => { grid = G.normalize(Object.assign({}, grid, { columns: grid.columns.map(x => (x.id === c.id ? Object.assign({}, x, { light: sel.value || null }) : x)) })); persist(); render(); });
      box.appendChild(sel);
    }
    box.appendChild(startsWith(c));
    if (cellRow) box.appendChild(cellEditor(c, cellRow));
    else box.appendChild(el('p', 'setting-hint ls-sub', 'Pick a cell in the grid to set what this moment does on that layer.'));
    return box;
  }

  // Order of service: tick a segment and this moment comes up when that segment starts (the server does it, so Next and
  // Auto-Start do too). A segment starts one moment.
  function startsWith(c) {
    const box = el('div', 'ss-edit');
    const segs = (typeof segmentList !== 'undefined' ? segmentList : []).filter(x => x.included !== false).sort((a, b) => (a.order || 0) - (b.order || 0));
    if (!segs.length) return box;
    box.appendChild(el('div', 'ls-title ls-sub', 'Comes up when'));
    segs.forEach(seg => {
      const l = el('label', 'ss-check');
      const cb = el('input'); cb.type = 'checkbox'; cb.checked = seg.column === c.id;
      cb.addEventListener('change', async () => {
        const was = seg.column;
        seg.column = cb.checked ? c.id : null;
        try {
          const r = await fetch(`${SERVER}/api/segments/${encodeURIComponent(seg.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ column: seg.column }) });
          if (!r.ok) throw new Error(String(r.status));
        } catch (err) { seg.column = was; kairoLogFailure('segment-column-save-failed')(err); window.kairoProblem?.('The segment’s moment wasn’t saved.', 'show-segment'); }
        render();
      });
      const other = seg.column && seg.column !== c.id ? (grid.columns.find(x => x.id === seg.column) || {}).name : '';
      l.append(cb, el('span', '', seg.name));
      if (other) l.appendChild(el('span', 'ss-dim', other));
      box.appendChild(l);
    });
    return box;
  }

  // The dock over the bottom of the grid, the same as the Lights workspace's: the moment GO fires, Blackout and the master level.
  function dock() {
    const Lt = window.KairoLighting;
    const hasLights = !!(lights() && (lights().fixtures || []).length);
    const st = hasLights && Lt.status ? Lt.status() : {};
    const bar = el('div', 'ls-livebar');
    const c = col();
    const live = !!c && c.id === firedId;
    const go = button('GO', 'ls-go' + (live ? ' on' : ''), () => fire(c), c ? `Send “${c.name}” to Program` : 'Make a moment first');
    go.disabled = !c;
    const pick = el('label', 'ls-pick');
    const dd = el('select', 'setting-input'); dd.setAttribute('aria-label', 'Moment');
    grid.columns.forEach(x => dd.appendChild(new Option(x.name + (x.id === firedId ? '  ·  live' : ''), x.id)));
    if (!grid.columns.length) dd.appendChild(new Option('No moment yet', ''));
    dd.value = c ? c.id : '';
    dd.disabled = !grid.columns.length;
    dd.title = 'The moment GO fires';
    dd.addEventListener('change', () => { colId = dd.value; cellRow = null; render(); });
    pick.append(dd);
    const left = el('div', 'ls-dock-side'); left.appendChild(pick);
    if (hasLights) left.appendChild(button(st.blackout ? 'Lights back on' : 'Blackout', 'modal-btn ' + (st.blackout ? 'primary' : 'secondary'), () => { Lt.blackout(!st.blackout); setTimeout(render, 150); }, 'All lights out, or back'));
    bar.append(left, go);
    if (hasLights) {
      const range = el('input'); range.type = 'range'; range.min = '0'; range.max = '100'; range.value = st.master ?? 100; range.className = 'ls-master';
      range.setAttribute('aria-label', 'Master level'); range.title = 'Master level';
      const pct = el('span', 'ls-pct', `${range.value}%`);
      range.addEventListener('input', () => { pct.textContent = `${range.value}%`; clearTimeout(range._t); range._t = setTimeout(() => Lt.master(Number(range.value)), 40); });
      const sun = el('span', 'ls-master-icon'); sun.title = 'Master level';
      sun.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>';
      const right = el('div', 'ls-dock-side'); right.append(sun, range, pct);
      bar.appendChild(right);
    }
    return bar;
  }

  function render() {
    if (!overlay) return;
    if (overlay.contains(document.activeElement) && /INPUT/.test(document.activeElement.tagName) && document.activeElement.type === 'text') return;
    if (!colId || !col()) colId = grid.columns[0] ? grid.columns[0].id : null;
    const panel = overlay.querySelector('.ls-panel');
    const body = el('div', 'ls-body');
    const center = el('div', 'ls-center');
    const inner = el('div', 'ls-center-in');
    inner.append(monitors(), gridView());
    center.append(inner, dock());
    body.append(leftColumn(), center, inspector());
    panel.replaceChildren(body);
  }

  async function open() {
    if (overlay) return;
    grid = G.gridFor(settings);
    colId = grid.columns[0] ? grid.columns[0].id : null; cellRow = null; note = '';
    try { overlayList = window.KairoOverlays && window.KairoOverlays.load ? await window.KairoOverlays.load() : []; } catch { overlayList = []; }
    try { mediaItems = typeof fetchAllMediaItemsForPicker === 'function' ? (await fetchAllMediaItemsForPicker()).filter(m => m && m.url && (m.kind === 'video' || m.kind === 'image')) : []; } catch { mediaItems = []; }
    overlay = el('div', 'ls-overlay');
    overlay.appendChild(el('div', 'ls-panel'));
    overlay.setAttribute('role', 'region');
    overlay.setAttribute('aria-label', 'Show');
    document.body.appendChild(overlay);
    document.querySelector('.main-layout')?.classList.add('hidden-el');
    document.getElementById('show-btn')?.classList.add('active');
    render();
  }
  function close() {
    if (!overlay) return;
    overlay.remove(); overlay = null;
    document.getElementById('show-btn')?.classList.remove('active');
    if (!document.getElementById('lights-btn')?.classList.contains('active')) document.querySelector('.main-layout')?.classList.remove('hidden-el');
  }
  document.getElementById('show-btn')?.addEventListener('click', () => (overlay ? close() : open()));
  document.querySelectorAll('.tb-studio-btn').forEach(b => {
    if (b.id !== 'show-btn' && b.closest('.tb-group')) b.addEventListener('click', close, true);
  });

  const style = document.createElement('style');
  // The shell (overlay, columns, titles, dock, GO) is the Lights workspace's (lights_studio.js); only the grid is styled here.
  style.textContent = `
    .ss-grid-wrap { width: 100%; max-width: 1100px; }
    .ss-screen { display: flex; justify-content: space-between; gap: 8px; padding: 7px 10px; border-radius: var(--radius); background: var(--bg-hover); font-size: 13px; }
    .ss-dim { font-size: 11px; color: var(--text-3); }
    .ss-link { align-self: flex-start; padding: 4px 0; border: 0; background: none; color: var(--text-2); font: inherit; font-size: 12px; text-decoration: underline; cursor: pointer; }
    .ss-link:hover { color: var(--text); }
    .ss-switch, .ss-check { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--text); cursor: pointer; }
    .ss-table { display: grid; gap: 6px; align-items: stretch; }
    .ss-rowname { display: flex; align-items: center; font-size: 12px; color: var(--text-3); }
    .ss-colhead { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--radius); background: none; color: var(--text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
    .ss-colhead:hover { background: var(--bg-hover); }
    .ss-colhead.sel { background: var(--bg-hover); border-color: var(--border-md); }
    .ss-colhead.live { box-shadow: inset 0 -2px 0 var(--green); }
    .ss-num { font-size: 11px; color: var(--text-3); min-width: 8px; }
    .ss-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ss-cell { min-height: 44px; padding: 6px 10px; border: 1px dashed var(--border-md); border-radius: var(--radius); background: none; color: var(--text-3); font: inherit; font-size: 12px; text-align: left; cursor: pointer; }
    .ss-cell:hover { background: var(--bg-hover); }
    .ss-cell.full { border-style: solid; background: var(--bg-hover); color: var(--text); }
    .ss-cell.sel { border-color: var(--text-2); }
    .ss-mons { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; width: 100%; max-width: 1100px; }
    .ss-mon { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
    .ss-mon-head { display: flex; align-items: center; gap: 8px; min-height: 30px; }
    .ss-mon-head .ss-dim { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
    .ss-screenbox { position: relative; aspect-ratio: 16 / 9; overflow: hidden; border: 1px solid var(--border-md); border-radius: var(--radius); background: #000; isolation: isolate; }
    .ss-layer { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .ss-chips { position: absolute; left: 8px; right: 8px; bottom: 8px; display: flex; flex-wrap: wrap; gap: 6px; }
    .ss-chip { padding: 2px 8px; border-radius: var(--radius); background: rgba(0,0,0,.6); color: #fff; font-size: 11px; }
    .ss-chip-top { position: absolute; top: 8px; left: 8px; }
    .ss-warn { color: var(--text-2); }
    .ss-edit { display: flex; flex-direction: column; gap: 8px; }
  `;
  document.head.appendChild(style);

  window.KairoShow = { open, close, fireById, fireAt, isOpen: () => !!overlay };
})();
