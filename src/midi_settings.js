// KAIRO — Settings → MIDI: which input is heard, section markers (their channel and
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
    ['slide-next', 'Next slide', 112], ['slide-prev', 'Previous slide', 113], ['clear-timer', 'Clear timer', 114], ['segment-next', 'Next segment', 115],
    ['select-playlist', 'Choose playlist (number)', 117], ['select-item', 'Choose item (number)', 118],
    ['trigger-slide', 'Put up slide (number)', 119], ['trigger-macro', 'Run macro (number)', 127],
  ];

  window.KairoMidiNotes = { map: MAP, sections: DEFAULT_SECTIONS };   // for the cue editor's clash warning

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

  async function renderStatus() {
    const el = $('midi-status');
    if (!el) return;
    if (!settings.midiSectionsEnabled && !settings.midiMapEnabled) { el.textContent = 'Off'; return; }
    try {
      const s = await (await fetch(`${SERVER}/api/midi/status`)).json();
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
    try { inputs = (await (await fetch(`${SERVER}/api/midi/inputs`)).json()).inputs || []; }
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
    renderTables();
  }

  async function save(patch) {
    Object.assign(settings, patch);
    render();
    await saveSettingsPatch(patch);
    setTimeout(renderStatus, 2500); // the server looks at its settings every 2 s
  }

  $('midi-source')?.addEventListener('change', (e) => save({ midiSource: e.target.value }));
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
      if (document.querySelector('.settings-pane[data-pane="midi"].active')) renderStatus(); else clearInterval(timer);
    }, 3000);
  }
  document.querySelector('.settings-nav-item[data-pane="midi"]')?.addEventListener('click', refresh);
})();
