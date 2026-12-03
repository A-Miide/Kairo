// KAIRO — the Lights workspace: where looks are made (the setup itself is in Settings → Lighting).
//
// The stage shows each group of lights (the groups named in Settings). Click groups, then a colour and
// a brightness; a look can hold still, slowly fade to a second colour and back, or pulse to the beat
// (MIDI clock's tempo, else its own speed). Song sections pick a look for every song: when a Verse,
// Chorus … slide goes live, its look comes up (lighting.js onSlide). Each order-of-service segment can call a
// look as it starts (saved on the segment; the server calls it in its start route).
//
// Opened from the top bar's Lights tab (a full in-window view, like Theme Studio), or Settings → Lighting →
// Open Lights. Any other tab leaves it. It edits
// lighting.js's own setup (KairoLighting.config) and saves through it; a look that is live while it is
// edited changes on the lights at once (the server calls the live look again on every change).
'use strict';

(function () {
  const { el } = window.KairoUI;
  const L = () => window.KairoLighting;
  // Whites first, then the colours churches use most; the church's own colours come before these.
  const BASE_SWATCHES = ['#fff4e0', '#ffffff', '#dfe9ff', '#ff9a3c', '#ffc94a', '#ff3b30', '#ff2d78', '#b14dff', '#5b5bff', '#1e90ff', '#22c8e5', '#2fd27a'];
  const EFFECTS = [['still', 'Still'], ['drift', 'Slow fade'], ['pulse', 'Pulse']];
  const NO_GROUP = 'Lights';

  let mode = null; // 'guide' (the guided setup) or 'workspace'; chosen when it opens
  let lookId = null;
  let picked = new Set();
  let overlay = null;

  const cfg = () => L().config();
  const look = () => cfg().scenes.find(s => s.id === lookId) || null;
  const groupOf = (f) => (f.group || '').trim() || NO_GROUP;
  const groups = () => {
    const m = new Map();
    cfg().fixtures.forEach(f => { const g = groupOf(f); if (!m.has(g)) m.set(g, []); m.get(g).push(f); });
    return [...m.entries()].map(([name, fixtures]) => ({ name, fixtures }));
  };
  const uid = () => 'look-' + Math.random().toString(36).slice(2, 8);
  const save = () => L().save();
  const button = (label, cls, fn, title) => { const b = el('button', cls, label); b.type = 'button'; if (title) b.title = title; b.addEventListener('click', fn); return b; };

  // A group's state in the look: off when none of its lights is in it, else its first light's.
  function groupState(s, g) {
    const lv = s.levels.find(l => g.fixtures.some(f => f.id === l.fixture));
    return lv ? { on: true, level: lv.level, color: lv.color, color2: lv.color2 || null } : { on: false, level: 0, color: '#ffffff', color2: null };
  }
  // Sets the picked groups' lights; `patch` has any of level, color, color2, or off: true.
  function setPicked(patch) {
    const s = look();
    if (!s || !picked.size) return;
    groups().filter(g => picked.has(g.name)).forEach(g => {
      g.fixtures.forEach(f => {
        const i = s.levels.findIndex(l => l.fixture === f.id);
        if (patch.off) { if (i >= 0) s.levels.splice(i, 1); return; }
        const cur = i >= 0 ? s.levels[i] : { fixture: f.id, level: 100, color: '#ffffff' };
        const next = Object.assign({}, cur, patch);
        if (!next.color2) delete next.color2;
        if (i >= 0) s.levels[i] = next; else s.levels.push(next);
      });
    });
    save();
    render();
  }

  function newLook() {
    const n = cfg().scenes.length + 1;
    const s = { id: uid(), name: `Look ${n}`, fade: 2, levels: cfg().fixtures.map(f => ({ fixture: f.id, level: 100, color: '#fff4e0' })), cue: null, effect: { kind: 'still', period: 8 } };
    cfg().scenes.push(s);
    lookId = s.id;
    picked = new Set(groups().map(g => g.name));
    save();
    render();
    overlay?.querySelector('.ls-name')?.select();
  }

  // ── Drawing ──
  function looksColumn() {
    const col = el('div', 'ls-col');
    const head = el('div', 'ls-head');
    head.append(el('div', 'ls-title', 'Looks'), button('+ New look', 'modal-btn primary', newLook));
    col.appendChild(head);
    const list = el('div', 'ls-looks');
    const live = L().status().blackout ? null : L().status().scene;
    cfg().scenes.forEach((s, i) => {
      const row = button('', 'ls-look' + (s.id === lookId ? ' active' : ''), () => { lookId = s.id; render(); });
      const dots = el('span', 'ls-look-dots');
      groups().forEach(g => { const st = groupState(s, g); const d = el('i'); d.style.background = st.on ? st.color : 'transparent'; d.style.opacity = st.on ? Math.max(0.25, st.level / 100) : 1; if (!st.on) d.classList.add('off'); dots.appendChild(d); });
      row.append(el('span', 'ls-look-name', s.name), dots);
      if (s.id === live) row.appendChild(el('span', 'ls-live', 'Live'));
      if (i < 9) row.title = `OSC and macros: /kairo/light-${i + 1}`;
      list.appendChild(row);
    });
    if (!cfg().scenes.length) list.appendChild(el('p', 'setting-hint', 'No looks yet. Make one for worship, one for preaching, one for the altar call.'));
    col.appendChild(list);

    // Song sections: one look for each, for every song.
    col.appendChild(el('div', 'ls-title ls-sub', 'Song sections'));
    const secs = el('div', 'ls-sections');
    L().sectionNames().forEach(name => {
      const sel = el('select', 'setting-input');
      sel.setAttribute('aria-label', `Look for ${name}`);
      sel.appendChild(new Option('No change', ''));
      cfg().scenes.forEach(s => sel.appendChild(new Option(s.name, s.id)));
      sel.value = (cfg().sections || {})[name] || '';
      sel.addEventListener('change', () => {
        const m = Object.assign({}, cfg().sections);
        if (sel.value) m[name] = sel.value; else delete m[name];
        cfg().sections = m;
        save();
      });
      const r = el('label', 'ls-section');
      r.append(el('span', '', name), sel);
      secs.appendChild(r);
    });
    col.append(secs, el('p', 'setting-hint', 'When a song’s Verse, Chorus … goes live, its look comes up. A slide or an item can still call its own (right-click → Lights).'));

    // Order of service: a look for each segment, called as it starts (the server does it, so Auto-Start and
    // Next call it too). Kept on the segment; the order-of-service editor shows the same choice.
    const segs = (typeof segmentList !== 'undefined' ? segmentList : []).filter(x => x.included !== false).sort((a, b) => (a.order || 0) - (b.order || 0));
    if (segs.length) {
      col.appendChild(el('div', 'ls-title ls-sub', 'Order of service'));
      const box = el('div', 'ls-sections');
      segs.forEach(seg => {
        const sel = el('select', 'setting-input');
        sel.setAttribute('aria-label', `Look when ${seg.name} starts`);
        sel.appendChild(new Option('No change', ''));
        cfg().scenes.forEach(x => sel.appendChild(new Option(x.name, x.id)));
        sel.value = cfg().scenes.some(x => x.id === seg.light) ? seg.light : '';
        sel.addEventListener('change', async () => {
          seg.light = sel.value || null;
          try {
            const r = await fetch(`${SERVER}/api/segments/${encodeURIComponent(seg.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ light: seg.light }) });
            if (!r.ok) throw new Error(String(r.status));
          } catch (err) { kairoLogFailure('segment-light-save-failed')(err); window.kairoProblem?.('The segment’s look wasn’t saved.', 'lights-segment'); }
        });
        const r = el('label', 'ls-section');
        const name = el('span', 'ls-seg-name', seg.name);
        name.title = seg.name;
        r.append(name, sel);
        box.appendChild(r);
      });
      col.append(box, el('p', 'setting-hint', 'Each segment’s look comes up as it starts, by hand, Next or Auto-Start.'));
    }
    return col;
  }

  function stage(s) {
    const box = el('div', 'ls-stage');
    const gs = groups();
    if (!gs.length) {
      box.appendChild(el('p', 'setting-hint', 'Add your lights in Settings → Lighting first, each in a group such as Front wash or Stage.'));
      return box;
    }
    gs.forEach(g => {
      const st = groupState(s, g);
      const tile = button('', 'ls-group' + (picked.has(g.name) ? ' picked' : '') + (st.on ? '' : ' off'), (e) => {
        if (!(e.shiftKey || e.metaKey || e.ctrlKey)) picked = picked.has(g.name) && picked.size === 1 ? new Set() : new Set([g.name]);
        else if (picked.has(g.name)) picked.delete(g.name); else picked.add(g.name);
        render();
      });
      tile.setAttribute('aria-pressed', picked.has(g.name) ? 'true' : 'false');
      const glow = el('span', 'ls-glow');
      if (st.on) {
        glow.style.background = s.effect?.kind === 'drift' && st.color2 ? `linear-gradient(135deg, ${st.color}, ${st.color2})` : st.color;
        glow.style.opacity = Math.max(0.15, st.level / 100);
        glow.style.boxShadow = `0 0 28px ${st.color}`;
      }
      tile.append(glow, el('span', 'ls-group-name', g.name), el('span', 'ls-group-sub', st.on ? `${st.level}% · ${g.fixtures.length} light${g.fixtures.length === 1 ? '' : 's'}` : `Off · ${g.fixtures.length} light${g.fixtures.length === 1 ? '' : 's'}`));
      box.appendChild(tile);
    });
    const all = button(picked.size === gs.length ? 'Pick none' : 'Pick all', 'modal-btn secondary ls-all', () => { picked = picked.size === gs.length ? new Set() : new Set(gs.map(g => g.name)); render(); });
    const wrap = el('div', 'ls-stage-wrap');
    wrap.append(box, all);
    return wrap;
  }

  function swatchRow(current, onPick, label) {
    const row = el('div', 'ls-swatches');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', label);
    const own = cfg().swatches || [];
    [...own, ...BASE_SWATCHES.filter(c => !own.includes(c))].forEach(c => {
      const b = button('', 'ls-swatch' + (current && current.toLowerCase() === c ? ' on' : ''), () => onPick(c), c);
      b.style.background = c;
      b.setAttribute('aria-label', c);
      row.appendChild(b);
    });
    const custom = el('input', 'ls-custom');
    custom.type = 'color';
    custom.value = current || '#ffffff';
    custom.title = 'Any colour';
    custom.setAttribute('aria-label', 'Any colour');
    custom.addEventListener('change', () => onPick(custom.value));
    row.appendChild(custom);
    return row;
  }

  function controls(s) {
    const box = el('div', 'ls-controls');
    const gs = groups().filter(g => picked.has(g.name));
    if (!gs.length) {
      box.appendChild(el('p', 'setting-hint', 'Click a group on the stage to set its colour and brightness. Shift-click picks more than one.'));
    } else {
      const st = groupState(s, gs[0]);
      box.appendChild(el('div', 'ls-title', gs.length === 1 ? gs[0].name : `${gs.length} groups`));
      box.appendChild(swatchRow(st.on ? st.color : null, c => setPicked({ color: c, level: st.on ? st.level : 100 }), 'Colour'));
      const lvl = el('div', 'ls-row');
      const range = el('input'); range.type = 'range'; range.min = '0'; range.max = '100'; range.value = st.on ? st.level : 0;
      range.setAttribute('aria-label', 'Brightness');
      const pct = el('span', 'ls-pct', `${range.value}%`);
      range.addEventListener('input', () => { pct.textContent = `${range.value}%`; });
      range.addEventListener('change', () => setPicked({ level: Number(range.value), color: st.on ? st.color : '#fff4e0' }));
      lvl.append(el('span', 'ls-label', 'Brightness'), range, pct, button('Turn off', 'modal-btn secondary', () => setPicked({ off: true })));
      box.appendChild(lvl);
      const own = cfg().swatches || [];
      if (st.on && !own.includes(st.color.toLowerCase()) && !BASE_SWATCHES.includes(st.color.toLowerCase())) {
        box.appendChild(button('Save this colour', 'modal-btn secondary ls-save-color', () => { cfg().swatches = [st.color.toLowerCase(), ...own].slice(0, 24); save(); render(); }));
      }
      if (s.effect?.kind === 'drift') {
        box.appendChild(el('div', 'ls-label ls-gap', 'Fades to'));
        box.appendChild(swatchRow(st.color2, c => setPicked({ color2: c, color: st.on ? st.color : '#fff4e0', level: st.on ? st.level : 100 }), 'Fades to'));
      }
    }

    // The look's own settings.
    const eff = s.effect || { kind: 'still', period: 8 };
    const seg = el('div', 'ls-seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Effect');
    EFFECTS.forEach(([k, label]) => {
      const b = button(label, 'ls-seg-btn' + (eff.kind === k ? ' on' : ''), () => { s.effect = Object.assign({ period: 8 }, s.effect, { kind: k }); save(); render(); });
      b.setAttribute('aria-pressed', eff.kind === k ? 'true' : 'false');
      seg.appendChild(b);
    });
    box.appendChild(el('div', 'ls-title ls-props-head', 'Look'));
    const effRow = el('div', 'ls-row');
    effRow.append(el('span', 'ls-label', 'Effect'), seg);
    box.appendChild(effRow);
    if (eff.kind !== 'still') {
      const sp = el('div', 'ls-row');
      const r = el('input'); r.type = 'range'; r.min = '0.5'; r.max = '30'; r.step = '0.5'; r.value = eff.period;
      r.setAttribute('aria-label', 'Speed in seconds');
      const v = el('span', 'ls-pct', `${eff.period}s`);
      r.addEventListener('input', () => { v.textContent = `${r.value}s`; });
      r.addEventListener('change', () => { s.effect = Object.assign({}, eff, { period: Number(r.value) }); save(); });
      sp.append(el('span', 'ls-label', eff.kind === 'pulse' ? 'Beat' : 'Speed'), r, v);
      box.appendChild(sp);
      if (eff.kind === 'pulse') box.appendChild(el('p', 'setting-hint', 'Follows the tempo from MIDI clock when your tracks send it; otherwise one pulse every this many seconds.'));
    }
    // Optional: a cue in a lighting program that takes OSC, fired with the look (Settings → Lighting → Lighting program).
    const cue = Object.assign({ page: '', name: '' }, s.cue);
    const set = () => { s.cue = cue.page.trim() && cue.name.trim() ? { page: cue.page.trim(), name: cue.name.trim() } : null; save(); };
    const cueRow = el('div', 'ls-row ls-gap');
    const page = el('input', 'setting-input ls-cue'); page.value = cue.page; page.placeholder = 'Page'; page.maxLength = 64; page.setAttribute('aria-label', 'Lighting program page');
    const name = el('input', 'setting-input ls-cue'); name.value = cue.name; name.placeholder = 'Cue'; name.maxLength = 64; name.setAttribute('aria-label', 'Lighting program cue');
    page.addEventListener('input', () => { cue.page = page.value; set(); });
    name.addEventListener('input', () => { cue.name = name.value; set(); });
    cueRow.append(el('span', 'ls-label', 'Program cue'), page, name);
    box.append(cueRow, el('p', 'setting-hint', 'Optional: also fire this cue in your lighting program.'));
    return box;
  }

  // The live controls, always at the top: each look as a button (one click puts it up), Blackout, Master.
  function liveStrip() {
    const st = L().status();
    const bar = el('div', 'ls-livebar');
    bar.appendChild(el('span', 'ls-title', 'Live'));
    const looks = el('div', 'ls-live-looks');
    cfg().scenes.forEach(s => {
      const on = !st.blackout && st.scene === s.id;
      const b = button(s.name, 'ls-live-look' + (on ? ' on' : ''), () => L().go(s.id), on ? 'Live now' : 'Put this look up');
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      looks.appendChild(b);
    });
    if (!cfg().scenes.length) looks.appendChild(el('span', 'setting-hint', 'Your looks appear here.'));
    const dark = button(st.blackout ? 'Lights back on' : 'Blackout', 'modal-btn ' + (st.blackout ? 'primary' : 'secondary'), () => L().blackout(!st.blackout));
    const range = el('input'); range.type = 'range'; range.min = '0'; range.max = '100'; range.value = st.master ?? 100;
    range.className = 'ls-master';
    range.setAttribute('aria-label', 'Master level');
    const pct = el('span', 'ls-pct', `${range.value}%`);
    range.addEventListener('input', () => { pct.textContent = `${range.value}%`; clearTimeout(range._t); range._t = setTimeout(() => L().master(Number(range.value)), 40); });
    bar.append(looks, dark, el('span', 'ls-label ls-master-label', 'Master'), range, pct, modeBar());
    return bar;
  }

  function header(s) {
    const bar = el('div', 'ls-bar');
        if (s) {
      const name = el('input', 'setting-input ls-name'); name.value = s.name; name.maxLength = 40; name.setAttribute('aria-label', 'Look name');
      name.addEventListener('input', () => { s.name = name.value.trim() || s.name; save(); const row = overlay?.querySelector('.ls-look.active .ls-look-name'); if (row) row.textContent = s.name; });
      const fade = el('input', 'setting-input ls-fade'); fade.type = 'number'; fade.min = '0'; fade.max = '60'; fade.step = '0.5'; fade.value = s.fade;
      fade.setAttribute('aria-label', 'Fade in, seconds');
      fade.addEventListener('change', () => { s.fade = Math.max(0, Math.min(60, Number(fade.value) || 0)); fade.value = s.fade; save(); });
      const live = !L().status().blackout && L().status().scene === s.id;
      bar.append(name, el('span', 'ls-label', 'Fade in'), fade, el('span', 'ls-label', 's'),
        button(live ? 'Live' : 'Go live', 'modal-btn ' + (live ? 'ls-is-live' : 'primary'), () => L().go(s.id)),
        button('Delete', 'modal-btn secondary', () => {
          const i = cfg().scenes.findIndex(x => x.id === s.id);
          cfg().scenes.splice(i, 1);
          const m = Object.assign({}, cfg().sections);
          Object.keys(m).forEach(k => { if (m[k] === s.id) delete m[k]; });
          cfg().sections = m;
          // Chase steps and sliders that used this look go with it.
          (cfg().chases || []).forEach(c => { c.steps = c.steps.filter(x => x.scene !== s.id); });
          cfg().faders = (cfg().faders || []).filter(f => !(f.target.kind === 'scene' && f.target.id === s.id));
          lookId = (cfg().scenes[i] || cfg().scenes[i - 1] || {}).id || null;
          save(); render();
        }));
    }
    return bar;
  }

  // Guided setup (for someone new to lights) or the workspace (for someone who knows them).
  function modeBar() {
    const bar = el('div', 'ls-modebar');
    const seg = el('div', 'ls-seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'View');
    [['guide', 'Guided setup'], ['workspace', 'Workspace']].forEach(([k, label]) => {
      const b = button(label, 'ls-seg-btn' + (mode === k ? ' on' : ''), () => setMode(k));
      b.setAttribute('aria-pressed', mode === k ? 'true' : 'false');
      seg.appendChild(b);
    });
    bar.appendChild(seg);
    return bar;
  }
  function setMode(m) {
    mode = m;
    render();
  }

  function render() {
    if (!overlay) return;
    if (overlay.contains(document.activeElement) && document.activeElement.matches('input[type=text], input:not([type]), input[type=number]')) return; // typing: keep the field
    if (lookId && !look()) lookId = null;
    if (!lookId && cfg().scenes.length) lookId = cfg().scenes[0].id;
    const s = look();
    const panel = overlay.querySelector('.ls-panel');
    const kept = panel.querySelector('.ls-guide');
    const scrolled = kept ? kept.scrollTop : 0;
    panel.innerHTML = '';
    if (mode === 'guide') {
      const wrap = el('div', 'ls-guide');
      wrap.appendChild(window.KairoLightsSetup.view(render));
      panel.append(modeBar(), wrap);
      wrap.scrollTop = scrolled; // a redraw keeps the place on the page
      return;
    }
    // Three columns, like Theme Studio: looks on the left, the stage in the middle, the picked lights' and
    // the look's settings on the right.
    const body = el('div', 'ls-body');
    const center = el('div', 'ls-center');
    const props = el('div', 'ls-props');
    if (s) { center.appendChild(stage(s)); props.append(header(s), controls(s)); }
    else center.appendChild(el('p', 'setting-hint ls-empty', cfg().fixtures.length ? 'Make a look: + New look.' : 'Add your lights in Settings → Lighting first.'));
    if (!s) { body.classList.add('ls-body-empty'); body.append(looksColumn(), center); }
    else body.append(looksColumn(), center, props);
    panel.append(liveStrip());
    panel.appendChild(body);
    if (!cfg().enabled) panel.appendChild(el('p', 'ls-off', 'Lighting is off, so nothing reaches the lights. Turn on Send lighting in Settings → Lighting.'));
  }

  // Live dots and the Go live button follow the lights without redrawing a field being typed in.
  function onStatus() {
    if (!overlay || (overlay.contains(document.activeElement) && document.activeElement.type === 'range')) return; // mid-drag
    render();
  }

  // A full in-window view under the top bar, like Theme Studio: the dashboard is swapped out while it shows.
  // `view` picks the guided setup or the workspace; left out, the guide opens until the lights are on for real, then the workspace.
  function open(view) {
    if (overlay) { if (view) setMode(view); return; }
    mode = view || (cfg().enabled ? 'workspace' : 'guide');
    settingsModal?.classList.add('hidden');
    if (typeof looksModal !== 'undefined' && looksModal && !looksModal.classList.contains('hidden') && typeof closeThemeStudio === 'function') closeThemeStudio();
    overlay = el('div', 'ls-overlay');
    overlay.setAttribute('role', 'region');
    overlay.setAttribute('aria-label', 'Lights');
    overlay.appendChild(el('div', 'ls-panel'));
    document.body.appendChild(overlay);
    document.querySelector('.main-layout')?.classList.add('hidden-el');
    document.getElementById('lights-btn')?.classList.add('active');
    if (!lookId) picked = new Set(groups().map(g => g.name));
    render();
  }
  function close$() {
    if (!overlay) return;
    overlay.remove();
    overlay = null;
    document.getElementById('lights-btn')?.classList.remove('active');
    if (typeof looksModal === 'undefined' || !looksModal || looksModal.classList.contains('hidden')) document.querySelector('.main-layout')?.classList.remove('hidden-el');
  }
  // The Lights tab opens it; any other tab (Bible, Slides … Theme Studio) leaves it first.
  document.getElementById('lights-btn')?.addEventListener('click', () => (overlay ? close$() : open()));
  document.querySelectorAll('.tb-studio-btn').forEach(b => {
    if (b.id !== 'lights-btn' && b.closest('.tb-group')) b.addEventListener('click', close$, true);
  });

  const style = document.createElement('style');
  style.textContent = `
    .ls-overlay { position: fixed; top: var(--topbar-h); left: 0; right: 0; bottom: 0; z-index: 60; background: var(--bg); display: flex; }
    .ls-panel { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow: hidden; }
    .ls-modebar { display: flex; justify-content: flex-end; padding: 8px 18px; border-bottom: 1px solid var(--border); }
    .ls-livebar .ls-modebar { padding: 0; border: 0; margin-left: 8px; flex: none; }
    .ls-guide { flex: 1; min-height: 0; overflow-y: auto; }
    .ls-livebar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; padding: 10px 18px; border-bottom: 1px solid var(--border); background: var(--bg-2, var(--bg)); }
    .ls-live-looks { flex: 1; min-width: 160px; white-space: nowrap; align-items: center; display: flex; gap: 6px; overflow-x: auto; }
    .ls-live-look { flex: none; padding: 8px 14px; border-radius: 8px; border: 1px solid var(--border-md); background: none; color: var(--text); font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; }
    .ls-live-look:hover { background: var(--bg-hover); }
    .ls-live-look.on { background: var(--green); border-color: var(--green); color: #fff; }
    .ls-master { width: 110px; }
    .ls-master-label { min-width: 0; }
    .ls-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 6px; padding: 0 0 14px; margin-bottom: 14px; border-bottom: 1px solid var(--border); }
    .ls-name { flex: 1 1 100%; min-width: 0; }
    .ls-fade { width: 52px; }
    .ls-bar .modal-btn:first-of-type { margin-left: auto; }
    .ls-props .ls-bar .ls-label { flex: none; }
    .ls-bar .modal-btn { padding-left: 12px; padding-right: 12px; }
    .modal-btn.ls-is-live { background: var(--green); border-color: var(--green); color: #fff; }
    .ls-body { flex: 1; min-height: 0; display: grid; grid-template-columns: 240px minmax(0, 1fr) minmax(260px, 300px); }
    .ls-body-empty { grid-template-columns: 260px minmax(0, 1fr); }
    .ls-col { border-right: 1px solid var(--border); padding: 14px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
    .ls-head { display: flex; align-items: center; justify-content: space-between; }
    .ls-title { font-size: 11px; font-weight: 700; letter-spacing: 0.5px; text-transform: uppercase; color: var(--brand); }
    .ls-sub { margin-top: 14px; }
    .ls-looks { display: flex; flex-direction: column; gap: 4px; }
    .ls-look { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px 10px; border-radius: 8px; border: 1px solid transparent; background: none; color: var(--text); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
    .ls-look:hover { background: var(--bg-hover); }
    .ls-look.active { background: var(--bg-hover); border-color: var(--border-md); }
    .ls-look-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ls-look-dots { display: flex; gap: 3px; }
    .ls-look-dots i { width: 9px; height: 9px; border-radius: 50%; }
    .ls-look-dots i.off { border: 1px solid var(--border-md); }
    .ls-live { font-size: 10px; font-weight: 700; color: var(--green); }
    .ls-sections { display: flex; flex-direction: column; gap: 6px; }
    .ls-section { display: grid; grid-template-columns: 84px 1fr; align-items: center; gap: 8px; font-size: 12px; color: var(--text-2); }
    .ls-section .setting-input { width: 100%; min-width: 0; }
    .ls-seg-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ls-center { min-width: 0; display: flex; align-items: center; justify-content: center; padding: 24px; overflow: auto; background: var(--bg-hover); border-right: 1px solid var(--border); }
    .ls-props { min-width: 0; padding: 14px 16px; overflow-y: auto; }
    .ls-props-head { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--border); }
    .ls-props .ls-row { flex-wrap: wrap; gap: 8px 10px; }
    .ls-props .ls-row input[type=range] { flex: 1 1 120px; min-width: 0; }
    .ls-props .ls-label { min-width: 0; flex-basis: 100%; }
    .ls-props .ls-cue { flex: 1 1 0; min-width: 0; width: auto; }
    .ls-props .ls-seg { width: 100%; }
    .ls-props .ls-seg-btn { flex: 1; padding-left: 4px; padding-right: 4px; }
    .ls-stage-wrap { position: relative; width: 100%; max-width: 960px; }
    .ls-stage { display: flex; flex-wrap: wrap; gap: 14px; justify-content: center; align-content: center; padding: 48px 24px; border-radius: 10px; background: #08080a; border: 1px solid var(--border); min-height: 360px; }
    .ls-all { position: absolute; top: 10px; right: 10px; }
    .ls-group { width: 136px; display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 14px 8px 10px; border-radius: 10px; border: 1.5px solid transparent; background: rgba(255,255,255,0.03); color: var(--text); font: inherit; cursor: pointer; }
    .ls-group:hover { background: rgba(255,255,255,0.06); }
    .ls-group.picked { border-color: var(--brand); background: rgba(255,255,255,0.06); }
    .ls-glow { width: 46px; height: 46px; border-radius: 50%; border: 1px solid rgba(255,255,255,0.12); }
    .ls-group.off .ls-glow { background: transparent; border-style: dashed; }
    .ls-group-name { font-size: 13px; font-weight: 600; text-align: center; }
    .ls-group-sub { font-size: 11px; color: var(--text-3); }
    .ls-controls { display: flex; flex-direction: column; gap: 10px; }
    .ls-swatches { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .ls-swatch { width: 30px; height: 30px; border-radius: 50%; border: 2px solid rgba(255,255,255,0.12); cursor: pointer; padding: 0; }
    .ls-swatch.on { border-color: #fff; box-shadow: 0 0 0 2px var(--brand); }
    .ls-custom { width: 34px; height: 30px; padding: 0; border: 1px dashed var(--border-md); border-radius: 8px; background: transparent; cursor: pointer; }
    .ls-row { display: flex; align-items: center; gap: 12px; }
    .ls-row input[type=range] { flex: 0 1 280px; }
    .ls-label { font-size: 12px; color: var(--text-2); min-width: 70px; }
    .ls-pct { font-size: 12px; color: var(--text-3); width: 40px; }
    .ls-gap { margin-top: 6px; }
    .ls-save-color { align-self: flex-start; }
    .ls-cue { width: 130px; }
    .ls-seg { display: inline-flex; border: 1px solid var(--border-md); border-radius: 8px; overflow: hidden; }
    .ls-seg-btn { padding: 7px 12px; background: none; border: none; color: var(--text-2); font: inherit; font-size: 12px; cursor: pointer; }
    .ls-seg-btn + .ls-seg-btn { border-left: 1px solid var(--border-md); }
    .ls-seg-btn.on { background: var(--brand); color: #fff; }
    .ls-off { margin: 0; padding: 10px 18px; border-top: 1px solid var(--border); font-size: 12px; color: var(--brand); }
    .ls-empty { margin: 40px auto; }
  `;
  document.head.appendChild(style);

  window.KairoLightsStudio = { open, close: close$, render, onStatus, setMode };
})();
