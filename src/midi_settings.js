// KAIRO — Settings → MIDI: which input is heard, the band cues taught with Learn, section markers (their channel and
// what each number means) and the note map (its channel and each action's note). The listening is
// the server's (kairo-server midi.rs); a marker goes up through onSectionCall (service_follower.js),
// a note through onMidiMap (service_live.js) or the remote actions (app_startup.js).
'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  // Kept in step with midi_rules.rs DEFAULT_SECTIONS and MapFn.
  const DEFAULT_SECTIONS = ['Intro', 'Verse 1', 'Verse 2', 'Verse 3', 'Verse 4', 'Pre-Chorus', 'Chorus', 'Chorus 2', 'Chorus 3', 'Bridge',
    'Bridge 2', 'Interlude', 'Instrumental', 'Turnaround', 'Tag', 'Vamp', 'Refrain', 'Breakdown', 'Outro', 'Ending', 'Next'];
  const MAP = [
    ['clear-all', 'Clear all', 100], ['clear-slide', 'Clear slide', 101], ['clear-media', 'Clear media', 102],
    ['overlays-off', 'Overlays off', 104], ['audio-stop', 'Stop audio', 106], ['clear-bible', 'Clear Bible', 111],
    ['slide-next', 'Next slide', 112], ['slide-prev', 'Previous slide', 113], ['clear-timer', 'Clear timer', 114], ['segment-next', 'Next part', 115],
    ['select-playlist', 'Choose playlist (number)', 117], ['select-item', 'Choose item (number)', 118],
    ['trigger-slide', 'Put up slide (number)', 119], ['trigger-macro', 'Run macro (number)', 127],
  ];

  // Kept in step with midi_rules.rs BAND.
  const BAND = [
    ['next', 'Next slide'], ['prev', 'Previous slide'], ['verse-1', 'Verse 1'], ['verse-2', 'Verse 2'], ['verse-3', 'Verse 3'],
    ['verse-4', 'Verse 4'], ['chorus', 'Chorus'], ['bridge', 'Bridge'], ['pre-chorus', 'Pre-chorus'], ['tag', 'Tag'],
    ['ending', 'Ending'], ['clear', 'Clear'],
  ];

  window.KairoMidiNotes = { map: MAP, sections: DEFAULT_SECTIONS, band: BAND };   // for the cue editor's clash warning

  function channels(sel, value, any) {
    sel.innerHTML = '';
    if (any) sel.appendChild(new Option('Any', '0'));
    for (let c = 1; c <= 16; c++) sel.appendChild(new Option(`Channel ${c}`, String(c)));
    sel.value = String(value);
  }

  const sectionNames = () => (Array.isArray(settings.midiSectionNames) ? settings.midiSectionNames : DEFAULT_SECTIONS);
  const noteFor = (id, def) => {
    const m = settings.midiMapNotes || {};
    return Object.prototype.hasOwnProperty.call(m, id) ? m[id] : def;
  };

  function renderTables() {
    const names = $('midi-section-names');
    if (names && !names.contains(document.activeElement)) {
      names.innerHTML = '';
      sectionNames().forEach((n, i) => {
        const row = document.createElement('div');
        row.className = 'dl-row';
        row.innerHTML = `<span class="midi-num">${i}</span>`;
        const input = document.createElement('input');
        input.className = 'setting-input'; input.value = n; input.setAttribute('aria-label', `Marker ${i}`);
        input.addEventListener('change', () => {
          const list = sectionNames().slice();
          list[i] = input.value.trim();
          save({ midiSectionNames: list });
        });
        row.appendChild(input);
        names.appendChild(row);
      });
    }
    const notes = $('midi-map-notes');
    if (notes && !notes.contains(document.activeElement)) {
      notes.innerHTML = '';
      MAP.forEach(([id, label, def]) => {
        const row = document.createElement('div');
        row.className = 'dl-row';
        row.innerHTML = `<span class="dl-name">${escapeHtml(label)}</span>`;
        const input = document.createElement('input');
        input.type = 'number'; input.min = '0'; input.max = '127';
        input.className = 'setting-input midi-note'; input.placeholder = 'Off';
        const v = noteFor(id, def);
        input.value = v == null ? '' : String(v);
        input.setAttribute('aria-label', `${label}: note`);
        input.addEventListener('change', () => {
          const raw = input.value.trim();
          const n = raw === '' ? null : Math.round(Number(raw));
          if (n != null && !(n >= 0 && n <= 127)) { input.value = v == null ? '' : String(v); return; }
          save({ midiMapNotes: { ...(settings.midiMapNotes || {}), [id]: n } });
        });
        row.appendChild(input);
        notes.appendChild(row);
      });
    }
  }

  const bandCues = () => (settings.midiBandCues && typeof settings.midiBandCues === 'object' ? settings.midiBandCues : {});
  const heardText = (c) => `${c.program ? 'Program' : 'Note'} ${c.number}, channel ${c.channel}`;

  // The Screens cue that listens for the same note: it answers first (midi.rs).
  const screensCueOn = (c) => !c.program && ((settings.clipGrid && settings.clipGrid.columns) || [])
    .find((x) => x.midiTrigger && x.midiTrigger.note === c.number && (!x.midiTrigger.channel || x.midiTrigger.channel === c.channel))?.name;

  // The cue being learned, the timer watching for it, and why the last Learn got nothing.
  let learning = null;
  let learnTimer = null;
  let learnProblem = null;   // { id, text }

  function renderBand() {
    const rows = $('midi-band-cues');
    const on = !!settings.midiBandEnabled;
    $('midi-band-enabled').checked = on;
    const focused = rows.contains(document.activeElement) ? document.activeElement.dataset.cue : null;
    rows.innerHTML = '';
    BAND.forEach(([id, label]) => {
      const cue = bandCues()[id];
      const row = document.createElement('div');
      row.className = 'set-row';
      const problem = learnProblem && learnProblem.id === id ? learnProblem.text : '';
      const taken = cue && screensCueOn(cue);
      const sub = learning === id ? 'Play it now…' : problem || (cue ? heardText(cue) + (taken ? ` · the “${taken}” cue in Screens uses this note and answers instead` : '') : 'Not set');
      row.innerHTML = `<div class="set-row-text"><div class="set-row-title">${label}</div><div class="set-row-sub">${escapeHtml(sub)}</div></div><div class="set-row-side"></div>`;
      const side = row.lastElementChild;
      const button = (text, name, run) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'set-btn modal-btn secondary'; b.textContent = text; b.disabled = !on;
        b.dataset.cue = `${id}:${name}`;
        b.setAttribute('aria-label', `${text} ${label}`);
        b.addEventListener('click', run);
        side.appendChild(b);
      };
      if (cue && learning !== id) button('Remove', 'remove', () => { const { [id]: gone, ...rest } = bandCues(); save({ midiBandCues: rest }); });
      button(learning === id ? 'Cancel' : 'Learn', 'learn', () => (learning === id ? stopLearning() : learn(id)));
      rows.appendChild(row);
    });
    if (focused) rows.querySelector(`[data-cue="${focused}"]`)?.focus();
  }

  const askLearn = async (on) => {
    const r = await fetch(`${SERVER}/api/midi/learn-cue`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }) });
    if (!r.ok) throw new Error(String(r.status));
    return (await r.json()).count;
  };

  // Stops watching. With `tell` the server is told too, so it stops keeping the next message.
  function stopLearning(problem, tell = true) {
    clearInterval(learnTimer);
    learnProblem = problem ? { id: learning, text: problem } : null;
    if (learning && tell) askLearn(false).catch(kairoLogFailure('midi-learn-cancel'));
    learning = learnTimer = null;
    renderBand();
  }

  // One message is one cue: learning it here takes it from any other.
  function keep(id, heard) {
    const cue = { channel: heard.channel, number: heard.number, program: !!heard.program };
    const same = (c) => c.channel === cue.channel && c.number === cue.number && !!c.program === cue.program;
    const rest = Object.fromEntries(Object.entries(bandCues()).filter(([, c]) => !same(c)));
    save({ midiBandCues: { ...rest, [id]: cue } });
  }

  async function learn(id) {
    clearInterval(learnTimer);
    learning = id; learnProblem = null;
    renderBand();
    try {
      const before = await askLearn(true);
      if (learning !== id) return;
      const began = Date.now();
      clearInterval(learnTimer);
      learnTimer = setInterval(async () => {
        try {
          const s = await (await fetch(`${SERVER}/api/midi/status`)).json();
          if (learning !== id) return;
          if (!$('midi-band-cues').checkVisibility()) return stopLearning();   // Settings was left: the next cue is the band's
          if (s.learned && s.learned.count > before) { stopLearning('', false); keep(id, s.learned); }
          else if (Date.now() - began > 30000) stopLearning(s.inputs.length ? 'Nothing arrived. Press Learn and play it again.' : 'No MIDI input found. Plug it in, then press Learn.');
        } catch (err) { kairoLogFailure('midi-learn-failed')(err); stopLearning('Could not reach the MIDI input.'); }
      }, 300);
    } catch (err) { kairoLogFailure('midi-learn-failed')(err); stopLearning('Learn did not start.', false); }
  }

  // What the last MIDI section cue did ("Amazing Grace has no Bridge"), so a set-up can be checked here.
  window.addEventListener('kairo-section-cue', (e) => {
    if (e.detail.source === 'band') $('midi-band-result').textContent = `${e.detail.name}: ${e.detail.what}`;
  });

  async function renderStatus() {
    const el = $('midi-status');
    if (!el) return;
    if (!settings.midiBandEnabled && !settings.midiSectionsEnabled && !settings.midiMapEnabled) { el.textContent = 'Off'; return; }
    try {
      const s = await fetch(`${SERVER}/api/midi/status`).then(kairoReply);
      const parts = [];
      parts.push(s.inputs.length ? `Listening to ${s.inputs.join(', ')}` : 'No MIDI input found');
      if (s.bpm) parts.push(`${s.bpm} BPM`);
      if (s.last) parts.push(`last: ${s.last}`);
      el.textContent = s.error ? s.error : parts.join(' · ');
    } catch (err) { kairoLogFailure('midi-status-failed')(err); }
  }

  async function loadInputs() {
    const sel = $('midi-source');
    if (!sel) return;
    let inputs = [];
    try { inputs = (await fetch(`${SERVER}/api/midi/inputs`).then(kairoReply)).inputs || []; }
    catch (err) { kairoLogFailure('midi-inputs-failed')(err); }
    const want = settings.midiSource || '';
    sel.innerHTML = '';
    sel.appendChild(new Option('Every MIDI input', ''));
    inputs.forEach(n => sel.appendChild(new Option(n, n)));
    if (want && !inputs.includes(want)) sel.appendChild(new Option(`${want} (not connected)`, want));
    sel.value = want;
  }

  function render() {
    $('midi-sections-enabled').checked = !!settings.midiSectionsEnabled;
    $('midi-map-enabled').checked = !!settings.midiMapEnabled;
    channels($('midi-section-channel'), settings.midiSectionChannel ?? 16, true);
    channels($('midi-map-channel'), settings.midiMapChannel ?? 2, true);
    $('midi-section-channel').disabled = !settings.midiSectionsEnabled;
    $('midi-map-channel').disabled = !settings.midiMapEnabled;
    renderBand();
    renderTables();
  }

  async function save(patch) {
    Object.assign(settings, patch);
    render();
    await saveSettingsPatch(patch);
    setTimeout(renderStatus, 2500); // the server looks at its settings every 2 s
  }

  $('midi-source')?.addEventListener('change', (e) => save({ midiSource: e.target.value }));
  $('midi-band-enabled')?.addEventListener('change', (e) => { if (!e.target.checked) stopLearning(); save({ midiBandEnabled: e.target.checked }); });
  $('midi-sections-enabled')?.addEventListener('change', (e) => save({ midiSectionsEnabled: e.target.checked }));
  $('midi-map-enabled')?.addEventListener('change', (e) => save({ midiMapEnabled: e.target.checked }));
  $('midi-section-channel')?.addEventListener('change', (e) => save({ midiSectionChannel: Number(e.target.value) }));
  $('midi-map-channel')?.addEventListener('change', (e) => save({ midiMapChannel: Number(e.target.value) }));

  let timer = null;
  async function refresh() {
    render();
    await loadInputs();
    renderStatus();
    clearInterval(timer);
    timer = setInterval(() => {
      if (document.querySelector('#settings-modal:not(.hidden) .settings-pane[data-pane="midi"].active')) renderStatus(); else clearInterval(timer);
    }, 3000);
  }
  document.querySelector('.settings-nav-item[data-pane="midi"]')?.addEventListener('click', refresh);
})();
