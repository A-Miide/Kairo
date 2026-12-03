// KAIRO — MIDI out (Settings → Integrations → MIDI out): named cues (a note, a program change or a
// control change on a channel) sent to one MIDI output when a slide or an item goes live, to start a
// song's tracks, change a keyboard's sound or move a lighting desk. The server sends them
// (kairo-server midi_out.rs).
//
// Saved in settings: midiOutput (the port's name) and midiCues ([{ id, name, kind, channel, number,
// value }]). On a service item: item.midiCue (sent once, when the item goes live) and item.slideMidi
// ({ [slideIndex]: cue id }, sent each time that slide goes live).
'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  const KINDS = [['note', 'Note'], ['program', 'Program change'], ['control', 'Control change']];
  const cues = () => (Array.isArray(settings.midiCues) ? settings.midiCues : []);
  const uid = () => 'midi-' + Math.random().toString(36).slice(2, 8);

  async function send(cue) {
    try {
      const r = await fetch(`${SERVER}/api/midi/send`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: cue.kind, channel: cue.channel, number: cue.number, value: cue.value }) });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) { window.kairoProblem?.(data.message || 'The MIDI cue wasn’t sent.', 'midi-out'); return false; }
      window.kairoProblemCleared?.('midi-out');
      const st = $('midi-out-status');
      if (st) st.textContent = `Sent ${cue.name}: ${data.sent}`;
      return true;
    } catch (err) { kairoLogFailure('midi-out-send-failed')(err); return false; }
  }

  // ── From a slide or an item going live (service_live.js sendSlide) ──
  // A slide's own cue goes each time it goes live; the item's cue once, when the item comes up.
  function onSlide(item, index, previousKey) {
    if (!settings.midiOutput) return;
    const own = item.slideMidi && item.slideMidi[index];
    const cameUp = String(previousKey || '').split(':')[0] !== item.id;
    const ids = [cameUp ? item.midiCue : null, own].filter(Boolean);
    [...new Set(ids)].forEach(id => { const c = cues().find(x => x.id === id); if (c) send(c); });
  }

  // The "MIDI" submenu of an item's or a slide's right-click menu: None, then each cue.
  function menuItems(item, index) {
    const chosen = index == null ? item.midiCue : (item.slideMidi || {})[index];
    const set = (id) => {
      if (index == null) { if (id) item.midiCue = id; else delete item.midiCue; }
      else {
        const m = Object.assign({}, item.slideMidi);
        if (id) m[index] = id; else delete m[index];
        if (Object.keys(m).length) item.slideMidi = m; else delete item.slideMidi;
      }
      window.KairoService?.saveService?.();
    };
    return [{ label: 'None', selected: !chosen, onClick: () => set(null) },
      ...cues().map(c => ({ label: c.name, selected: chosen === c.id, onClick: () => set(c.id) }))];
  }
  const available = () => !!settings.midiOutput && cues().length > 0;

  // ── Settings ──
  let saveTimer = null;
  function save(list, now) {
    settings.midiCues = list;
    clearTimeout(saveTimer);
    const run = () => saveSettingsPatch({ midiCues: list });
    if (now) run(); else saveTimer = setTimeout(run, 400);
  }

  function option(sel, pairs, value) {
    pairs.forEach(([v, l]) => sel.appendChild(new Option(l, v)));
    sel.value = String(value);
  }

  // A field being typed in keeps its place, unless a row was added or removed (force).
  function renderCues(force) {
    const host = $('midi-out-cues');
    if (!host || (!force && host.contains(document.activeElement))) return;
    host.innerHTML = '';
    const list = cues();
    if (!list.length) {
      const p = document.createElement('p');
      p.className = 'setting-hint';
      p.textContent = 'No cues yet. A cue is the message your tracks app, keyboard or lighting desk listens for.';
      host.appendChild(p);
      return;
    }
    const cols = document.createElement('div');
    cols.className = 'midi-cue-cols';
    cols.setAttribute('aria-hidden', 'true');
    ['Name', 'Message', 'Channel', 'Number', 'Value', '', ''].forEach(t => cols.appendChild(Object.assign(document.createElement('span'), { textContent: t })));
    host.appendChild(cols);
    list.forEach((c, i) => {
      const row = document.createElement('div');
      row.className = 'midi-cue';
      const name = Object.assign(document.createElement('input'), { className: 'setting-input midi-cue-name', value: c.name, maxLength: 40 });
      name.setAttribute('aria-label', 'Cue name');
      name.addEventListener('input', () => { c.name = name.value; save(list); });
      const kind = Object.assign(document.createElement('select'), { className: 'setting-input' });
      kind.setAttribute('aria-label', 'Message');
      option(kind, KINDS, c.kind);
      const ch = Object.assign(document.createElement('select'), { className: 'setting-input' });
      ch.setAttribute('aria-label', 'Channel');
      option(ch, Array.from({ length: 16 }, (_, k) => [String(k + 1), `Ch ${k + 1}`]), c.channel);
      const num = (v, label) => {
        const n = Object.assign(document.createElement('input'), { className: 'setting-input midi-cue-num', type: 'number', min: 0, max: 127, value: v });
        n.setAttribute('aria-label', label); n.title = label;
        return n;
      };
      const number = num(c.number, c.kind === 'note' ? 'Note' : c.kind === 'program' ? 'Program' : 'Controller');
      const value = num(c.value, c.kind === 'note' ? 'Velocity' : 'Value');
      value.hidden = c.kind === 'program';
      const clamp = (input) => Math.max(0, Math.min(127, Math.round(Number(input.value) || 0)));
      kind.addEventListener('change', () => { c.kind = kind.value; save(list, true); renderCues(true); });
      ch.addEventListener('change', () => { c.channel = Number(ch.value); save(list); });
      number.addEventListener('change', () => { c.number = clamp(number); number.value = c.number; save(list); });
      value.addEventListener('change', () => { c.value = clamp(value); value.value = c.value; save(list); });
      const test = Object.assign(document.createElement('button'), { type: 'button', className: 'modal-btn secondary', textContent: 'Send' });
      test.addEventListener('click', () => send(c));
      const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'modal-btn secondary', textContent: 'Remove' });
      remove.addEventListener('click', () => { list.splice(i, 1); save(list, true); renderCues(true); });
      row.append(name, kind, ch, number, value, test, remove);
      host.appendChild(row);
    });
  }

  async function loadOutputs() {
    const sel = $('midi-output');
    if (!sel) return;
    let outputs = [];
    try { outputs = (await (await fetch(`${SERVER}/api/midi/outputs`)).json()).outputs || []; }
    catch (err) { kairoLogFailure('midi-outputs-failed')(err); }
    const want = settings.midiOutput || '';
    sel.innerHTML = '';
    sel.appendChild(new Option('Off', ''));
    outputs.forEach(n => sel.appendChild(new Option(n, n)));
    if (want && !outputs.includes(want)) sel.appendChild(new Option(`${want} (not connected)`, want));
    sel.value = want;
    const st = $('midi-out-status');
    if (st && !st.textContent) st.textContent = outputs.length ? '' : 'No MIDI output found. On a Mac, the IAC Driver (Audio MIDI Setup) reaches apps on this computer.';
  }

  $('midi-output')?.addEventListener('change', (e) => { settings.midiOutput = e.target.value; saveSettingsPatch({ midiOutput: e.target.value }); });
  $('midi-out-add')?.addEventListener('click', () => {
    const list = cues().slice();
    list.push({ id: uid(), name: `Cue ${list.length + 1}`, kind: 'note', channel: 1, number: 60 + list.length % 68, value: 127 });
    save(list, true);
    renderCues(true);
    $('midi-out-cues')?.querySelector('.midi-cue:last-child .midi-cue-name')?.select();
  });
  document.querySelector('.settings-nav-item[data-pane="integrations"]')?.addEventListener('click', () => { renderCues(); loadOutputs(); });

  const style = document.createElement('style');
  style.textContent = `
    .midi-out-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    #midi-out-cues .midi-cue, #midi-out-cues .midi-cue-cols { display: grid; grid-template-columns: minmax(90px, 1fr) 140px 84px 70px 70px 64px 76px; align-items: center; gap: 8px; }
    #midi-out-cues .midi-cue { padding: 6px 0; border-bottom: 1px solid var(--border); }
    #midi-out-cues .midi-cue-cols { padding-top: 10px; font-size: 10px; font-weight: 700; letter-spacing: 0.4px; text-transform: uppercase; color: var(--text-3); }
    #midi-out-cues .midi-cue .setting-input { width: 100%; min-width: 0; }
    #midi-out-cues .midi-cue .midi-cue-num { padding-left: 8px; padding-right: 4px; }
    #midi-out-cues .midi-cue .modal-btn { width: 100%; padding-left: 0; padding-right: 0; }
    #midi-out-cues .midi-cue .midi-cue-num[hidden] { visibility: hidden; display: block; }
  `;
  document.head.appendChild(style);

  window.KairoMidiOut = { onSlide, menuItems, available, send };
})();
