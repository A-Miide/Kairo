// KAIRO — Room → Lights for a church whose desk or lighting program has to stay in charge. Kairo controls the lights itself
// unless this is chosen (Lights → Controls → Desk or program).
//
// Three choices (config.control): Kairo itself (lights_studio.js: fixtures, colours, the stage), a lighting desk, or a
// lighting program. With a desk or a program, a look is a name and the cue it starts there: scene.desk goes out over MIDI
// (kairo-lighting/src/desk.rs), scene.cue over the network (osc.rs). Everything that calls a look (a part of the service,
// a slide, a song section) works the same for all three. lights_studio.js owns the window and calls these to draw.
'use strict';

(function () {
  const { el } = window.KairoUI;
  const L = () => window.KairoLighting;
  const cfg = () => L().config();
  const CHOICES = [
    ['kairo', 'Kairo', 'Kairo runs the lights, by a USB adapter or the network. You set colours and levels here.'],
    ['desk', 'A lighting desk', 'For a desk that has to stay in charge. Kairo tells it which cue to run.'],
    ['program', 'A lighting program', 'For a program that has to stay in charge. Kairo tells it which cue to run.'],
  ];
  const USUAL = ['Welcome', 'Worship', 'Prayer', 'Preaching', 'Off'];
  const KINDS = [['cue', 'Cue'], ['note', 'Note'], ['program', 'Program']];
  const nameOf = (id) => (CHOICES.find(c => c[0] === id) || CHOICES[0])[1];
  const control = () => cfg().control || 'kairo';
  const external = () => control() !== 'kairo';
  const button = (label, cls, fn, title) => { const b = el('button', cls, label); b.type = 'button'; if (title) b.title = title; b.addEventListener('click', fn); return b; };
  const uid = () => 'look-' + Math.random().toString(36).slice(2, 8);

  // The next free number on the desk, so a new look never starts another look's cue.
  function nextNumber(scenes) {
    return String(scenes.reduce((m, s) => Math.max(m, Math.floor(Number(s.desk && s.desk.number)) || 0), 0) + 1);
  }
  // What was typed for a desk, or null while it isn't a number the desk could take.
  function cleanDesk(d) {
    const number = String(d.number || '').trim();
    const ok = d.kind === 'cue' ? /^\d{1,5}(\.\d{1,5})?$/.test(number) : /^\d{1,3}$/.test(number) && Number(number) < 128;
    return ok ? { kind: d.kind, number, channel: Math.min(16, Math.max(1, Math.round(Number(d.channel)) || 1)) } : null;
  }
  function addLook(name) {
    const s = { id: uid(), name, fade: 0, levels: [], cue: null, desk: null, effect: { kind: 'still', period: 8 } };
    if (control() === 'desk') s.desk = { kind: 'cue', number: nextNumber(cfg().scenes), channel: 1 };
    cfg().scenes.push(s);
    return s;
  }

  // The choice, in the middle of the Lights page. done(id) once one is picked, back() to leave it as it is.
  function chooser(done, back) {
    const box = el('div', 'lc-choose');
    box.appendChild(el('h2', 'lc-title', 'Use a lighting desk or program?'));
    const row = el('div', 'lc-cards');
    CHOICES.forEach(([id, name, why]) => {
      const b = button('', 'lc-card' + (control() === id ? ' on' : ''), async () => {
        // Sending goes off with a change of control: nothing new reaches the lights until it is turned on again.
        if (control() !== id) { cfg().control = id; cfg().enabled = false; await L().save(true); }
        done(id);
      });
      b.setAttribute('aria-pressed', String(control() === id));
      b.append(el('span', 'lc-card-name', name), el('span', 'lc-card-why', why));
      row.appendChild(b);
    });
    box.append(row, button('Back', 'modal-btn secondary', back, 'Leave this as it is (Esc)'));
    return box;
  }

  const field = (label, control$) => { const f = el('label', 'lc-field'); f.append(el('span', 'setting-label', label), control$); return f; };
  let outputs = null;   // the MIDI outputs found, or null before the first look
  async function readOutputs(redraw) {
    try { outputs = (await fetch(`${SERVER}/api/midi/outputs`).then(kairoReply)).outputs || []; }
    catch (err) { outputs = []; kairoLogFailure('midi-outputs-failed')(err); }
    redraw();
  }

  // The left column: what is in control, how it is reached, and whether looks are sent.
  function side(ctx) {
    const col = el('div', 'ls-col');
    const head = el('div', 'ls-head');
    head.append(el('div', 'ls-title', nameOf(control())), button('Back to Kairo', 'modal-btn secondary', async () => { cfg().control = 'kairo'; cfg().enabled = false; await L().save(true); ctx.redraw(); }, 'Kairo runs the lights itself again. Sending stays off until you turn it on.'));
    col.appendChild(head);
    const send = el('div', 'lc-switch');
    send.append(el('span', '', 'Send cues'), window.KairoUI.toggle(!!cfg().enabled, 'Send cues', (on) => { cfg().enabled = on; L().save(true).then(ctx.redraw); }));
    col.append(send, el('p', 'setting-hint', cfg().enabled ? 'A look starts its cue when its part, slide or song section comes up.' : 'Off: only the Test buttons send.'));
    if (control() === 'desk') {
      const sel = el('select', 'setting-input');
      const want = settings.midiOutput || '';
      sel.appendChild(new Option(outputs && !outputs.length ? 'Nothing found' : 'Choose', ''));
      (outputs || []).forEach(n => sel.appendChild(new Option(n, n)));
      if (want && !(outputs || []).includes(want)) sel.appendChild(new Option(outputs ? `${want} (not connected)` : want, want));
      sel.value = want;
      sel.addEventListener('change', () => { settings.midiOutput = sel.value; saveSettingsPatch({ midiOutput: sel.value }); ctx.redraw(); });
      col.append(field('Connected through', sel), button('Look again', 'modal-btn secondary', () => readOutputs(ctx.redraw), 'Look for the desk again'),
        el('p', 'setting-hint', 'Connect the desk to this computer with a USB MIDI cable, then turn on MIDI in the desk’s own settings.'));
      if (outputs === null) { outputs = []; readOutputs(ctx.redraw); }
    } else {
      const text = (value, on, label) => { const i = el('input', 'setting-input'); i.type = 'text'; i.value = value; i.spellcheck = false; i.setAttribute('aria-label', label); i.addEventListener('input', () => on(i.value.trim())); return i; };
      // Kept only once whole, so a half-typed address is not refused.
      const host = text(cfg().cueHost, (v) => { if (/^(\d{1,3}\.){3}\d{1,3}$/.test(v)) { cfg().cueHost = v; L().save(); } }, 'Address');
      const port = text(String(cfg().cuePort), (v) => { const n = Number(v); if (Number.isInteger(n) && n >= 1024 && n <= 65535) { cfg().cuePort = n; L().save(); } }, 'Port');
      col.append(field('Address', host), field('Port', port),
        el('p', 'setting-hint', 'Turn on OSC in the lighting program. Keep 127.0.0.1 when it runs on this computer.'));
    }
    return col;
  }

  function lookRow(s, ctx) {
    const desk = control() === 'desk';
    const row = el('div', 'lc-row' + (cfg().enabled && L().status().scene === s.id ? ' live' : ''));
    const input = (value, label, on, width) => { const i = el('input', 'setting-input' + (width ? ' ' + width : '')); i.type = 'text'; i.value = value; i.maxLength = 40; i.setAttribute('aria-label', `${label} for ${s.name}`); i.addEventListener('input', () => on(i.value)); return i; };
    row.appendChild(input(s.name, 'Name', (v) => { if (v.trim()) { s.name = v.trim(); L().save(); } }));
    if (desk) {
      const d = Object.assign({ kind: 'cue', number: '', channel: 1 }, s.desk);
      const set = () => { s.desk = cleanDesk(d); number.classList.toggle('lc-bad', !s.desk); L().save(); };
      const kind = el('select', 'setting-input'); kind.setAttribute('aria-label', `What the desk listens for in ${s.name}`);
      KINDS.forEach(([v, l]) => kind.appendChild(new Option(l, v)));
      kind.value = d.kind;
      kind.addEventListener('change', () => { d.kind = kind.value; set(); });
      const number = input(d.number, 'Number', (v) => { d.number = v; set(); });
      number.classList.toggle('lc-bad', !s.desk);
      row.append(kind, number);
    } else {
      const c = Object.assign({ page: '', name: '' }, s.cue);
      const set = () => { const page = c.page.trim(), name = c.name.trim(); s.cue = page && name && !/\//.test(page + name) ? { page, name } : null; L().save(); };
      row.append(input(c.page, 'Page', (v) => { c.page = v; set(); }), input(c.name, 'Cue', (v) => { c.name = v; set(); }));
    }
    row.append(button('Test', 'modal-btn secondary', async () => {
      if (!(await L().save(true))) return;
      const r = await L().api('/cue-test', { scene: s.id });
      ctx.said(r.ok ? `Sent ${s.name}. If nothing changed, check the ${desk ? 'desk' : 'program'}’s own settings.` : (r.data.message || 'The cue wasn’t sent.'), !r.ok);
    }, `Send ${s.name}’s cue now`), button('Delete', 'modal-btn secondary', (e) => confirmDeletePopover(e.currentTarget, `Delete “${s.name}”?`, () => ctx.remove(s.id)), `Delete ${s.name}`));
    return row;
  }

  // The middle: every look and the cue it starts.
  let note = { text: '', bad: false };
  function looks(ctx) {
    const desk = control() === 'desk';
    const say = (text, bad) => { note = { text, bad }; ctx.redraw(); };
    const box = el('div', 'lc-looks');
    const head = el('div', 'ls-head');
    head.append(el('div', 'ls-title', `Looks (${cfg().scenes.length})`), button('New look', 'modal-btn primary', () => { addLook(`Look ${cfg().scenes.length + 1}`); L().save(true).then(ctx.redraw); }, 'Make a new look'));
    box.appendChild(head);
    if (!cfg().scenes.length) {
      box.append(el('p', 'setting-hint', 'A look is a name, such as Worship, and the cue it starts. Each part of the service then picks one in the order of service.'),
        button('Make the usual looks', 'modal-btn secondary', () => { USUAL.forEach(addLook); L().save(true).then(ctx.redraw); }, USUAL.join(', ')));
      return box;
    }
    const cols = el('div', 'lc-row lc-cols'); cols.setAttribute('aria-hidden', 'true');
    (desk ? ['Look', 'Sends', 'Number', '', ''] : ['Look', 'Page', 'Cue', '', '']).forEach(t => cols.appendChild(el('span', '', t)));
    box.appendChild(cols);
    cfg().scenes.forEach(s => box.appendChild(lookRow(s, { said: say, remove: ctx.remove })));
    const said = el('p', 'setting-hint' + (note.bad ? ' lc-said-bad' : ''), note.text || (desk
      ? 'Use the cue numbers on your desk, then press Test. If the desk learns MIDI instead, choose Note, start its learn, and press Test.'
      : 'Type the page and cue names exactly as the lighting program shows them, then press Test.'));
    said.setAttribute('role', 'status');
    box.appendChild(said);
    return box;
  }

  const style = document.createElement('style');
  style.textContent = `
    .lc-choose { display: flex; flex-direction: column; align-items: center; gap: var(--space-5); width: 100%; max-width: 820px; text-align: center; }
    .lc-title { margin: 0; font-size: var(--fs-lg); font-weight: 600; color: var(--text); }
    .lc-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: var(--space-3); width: 100%; }
    .lc-card { display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-5) var(--space-4); text-align: left; font: inherit; background: var(--surface); border: 1px solid var(--border-md); border-radius: var(--radius); cursor: pointer; }
    .lc-card:hover, .lc-card:focus-visible { border-color: var(--brand); }
    .lc-card.on { background: var(--selected-dim); border-color: var(--selected-border); }
    .lc-card-name { font-size: var(--fs-md, 14px); font-weight: 600; color: var(--text); }
    .lc-card-why { font-size: var(--fs-sm); line-height: 1.45; color: var(--text-2); }
    .lc-switch { display: flex; align-items: center; justify-content: space-between; font-size: var(--fs-sm); color: var(--text); }
    .lc-field { display: flex; flex-direction: column; gap: var(--space-1); }
    .lc-field .setting-label { margin: 0; }
    .lc-looks { display: flex; flex-direction: column; gap: var(--space-2); width: 100%; max-width: 820px; }
    .ls-center .ls-center-in > .lc-looks { margin: 0 auto auto; }
    .lc-looks > .modal-btn { align-self: flex-start; }
    .lc-row { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1fr) auto auto; align-items: center; gap: var(--space-2); padding: var(--space-1) 0 var(--space-1) var(--space-2); border-left: 2px solid transparent; }
    .lc-row.live { border-left-color: var(--brand); }
    .lc-row .setting-input { width: 100%; min-width: 0; }
    .lc-row .modal-btn { min-width: 64px; }
    .lc-cols { padding-bottom: 0; font-size: var(--fs-xs); color: var(--text-3); }
    .lc-cols span:nth-child(n+4) { min-width: 64px; }
    .lc-bad, .lc-said-bad { color: var(--brand) !important; }
  `;
  document.head.appendChild(style);

  window.KairoLightsControl = { chooser, side, looks, external, nameOf: () => nameOf(control()), nextNumber, cleanDesk };
})();
