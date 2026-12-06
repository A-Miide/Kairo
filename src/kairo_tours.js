// KAIRO — guided tours. Each Help topic can walk the operator through the real screen: the page opens, the control
// is lit, a short card says what it does. Nothing is changed by taking a tour. Esc ends it; ← and → move.
(function () {
  'use strict';

  const q = (s) => document.querySelector(s);
  const byText = (sel, re) => () => [...document.querySelectorAll(sel)].find((b) => re.test(b.textContent));
  const group = (sel) => () => q(sel)?.closest('.setting-group, .st-row, .settings-section') || q(sel);

  // pane: Settings page to open · app: 'looks' opens Theme Studio, 'main' leaves Settings · sel: what to light
  const TOURS = {
    start: {
      title: 'Get started', help: 'getting',
      steps: [
        { pane: 'audio', sel: '.au-input-row', title: 'Pick the microphone', text: 'Choose the device that hears the preacher, or the audio-routing device that carries the room sound.' },
        { pane: 'audio', sel: '#input-level', title: 'Watch it move', text: 'Speak or play something. The bar should move. If it stays flat, Kairo cannot hear this input.' },
        { pane: 'audio', sel: '#speech-engine-toggle', title: 'How Kairo hears', text: 'Deepgram is the most accurate and needs internet. Offline runs on this computer with no internet.' },
        { pane: 'outputs', sel: '#outputs-list', title: 'Switch on an output', text: 'Nothing goes out until at least one output is on. Usually that is the External Display for the projector.' },
        { app: 'main', sel: '#listen-btn', title: 'Start listening', text: 'Press Start Listening. Live Status changes from Idle to Listening and the transcript starts to fill.' },
      ],
    },
    displays: {
      title: 'Set up a display', help: 'sending',
      steps: [
        { pane: 'outputs', sel: '#outputs-list', title: 'Your outputs', text: 'Every screen or stream Kairo sends to is one tile here. Click a tile to change it.' },
        { pane: 'outputs', sel: byText('.settings-pane[data-pane="outputs"] button', /\+\s*Add Output/i), title: 'Add one', text: 'Add another screen, an NDI or Syphon feed, or OBS.' },
        { pane: 'outputs', sel: '.outputs-list-item.active .output-toggle', title: 'On or off', text: 'The switch turns this output on or off. A screen that is off shows nothing.' },
        { pane: 'outputs', sel: group('#outputs-detail .output-screen-select'), title: 'Choose the physical screen', text: 'Pick which monitor or projector this output uses. "None" means it goes nowhere.' },
        { pane: 'outputs', sel: byText('#outputs-detail button', /identify/i), title: 'Not sure which is which?', text: 'Identify puts a number on every screen for a moment so you can match them.' },
        { pane: 'outputs', sel: '#outputs-detail .outputs-theme-row', title: 'Look and keying', text: 'The theme is how this output looks. Keying removes the background for a live-stream overlay.' },
        { pane: 'outputs', sel: '#output-control-matrix', title: 'What each output shows', text: 'Output Control decides which layers (scripture, slides, timer, media, overlays) go to which output. Drag a line to change it.' },
      ],
    },
    themes: {
      title: 'Make a theme', help: 'theme',
      steps: [
        { app: 'main', sel: '#looks-btn', title: 'Open Theme Studio', text: 'A theme is how verses, songs and slides look on screen. Theme Studio is where you make them.' },
        { app: 'looks', sel: '#looks-list', title: 'Your themes', text: 'Click a theme to edit it. Each theme is its own look for an output.' },
        { app: 'looks', sel: '#new-look-btn', title: 'Start a new one', text: 'New theme starts from a blank design, so you can build your own.' },
        { app: 'looks', sel: '#looks-preview-stage', title: 'The screen', text: 'This is what the congregation sees. Click something to select it, drag to move it and use the handles to resize.' },
        { app: 'looks', sel: '.ts-tool-btn[data-tool="type"]', title: 'Add text', text: 'Drag a text box, or click for one. Move, Shape and Image tools sit beside it.' },
        { app: 'looks', sel: '#ts-layers-list', title: 'Layers', text: 'Everything on the design is a layer. Reorder, hide or pick one here.' },
        { app: 'looks', sel: '#theme-more-btn', title: 'Import or export', text: 'Bring in a .kairotheme or a ProPresenter theme, or save yours to share.' },
        { app: 'looks', sel: '#ts-back-btn', title: 'When you are done', text: 'Go back to the main screen. Pick the theme for an output under Settings → Outputs.' },
      ],
    },
    language: {
      title: 'Choose languages', help: 'multi',
      steps: [
        { pane: 'language', sel: group('#stt-language'), title: 'What the preacher speaks', text: 'Kairo listens for this language and reads references the way it is said.' },
        { pane: 'language', sel: '#lang-engine', title: 'How Kairo hears it', text: 'The same choice as Audio → Speech engine. If this language needs another offline model, it downloads here.' },
        { pane: 'language', sel: '#lang-screen-section', title: 'Bible version', text: 'The version shown on screen, and used to recognise verses read aloud.' },
        { pane: 'language', sel: group('#bible-translate-to-select'), title: 'A second language on screen', text: 'Optional. Pick a language to show the service in two languages at once.' },
      ],
    },
    streaming: {
      title: 'Go live to a stream', help: 'streaming',
      steps: [
        { pane: 'streaming', sel: '#streaming-panel .st-card:nth-child(1)', title: 'Destinations', text: 'Add YouTube, Facebook, Twitch or any address. Add several and send to all at once.' },
        { pane: 'streaming', sel: '#streaming-panel .st-card:nth-child(2)', title: 'Video', text: 'Picture size, frame rate and quality. Pick a quality your internet upload can carry with room to spare.' },
        { pane: 'streaming', sel: '#streaming-panel .st-card:nth-child(3)', title: 'Sound', text: 'The audio the viewers hear: pick the input, its volume and its quality.' },
        { pane: 'streaming', sel: '#streaming-panel .st-card:nth-child(4)', title: 'Recording', text: 'Save the service to a file as it goes, in its own folder.' },
      ],
    },
    music: {
      title: 'Background music', help: 'background',
      steps: [
        { pane: 'audio', sel: '#audio-out-host', title: 'Sound output', text: 'Where video sound plays and how loud, then the music that plays on its own.' },
        { pane: 'audio', sel: '#audio-out-host .so-sub:nth-child(2)', title: 'Add music', text: 'Add sound files, then choose what happens after a track, the fade, and which device plays it.' },
        { pane: 'overlays', sel: '#overlays-panel', title: 'Overlays', text: 'Pictures and videos that sit on top of everything on the screen, like a logo or a lower third.' },
      ],
    },
    macros: {
      title: 'Macros', help: 'macros',
      steps: [
        { pane: 'macros', sel: '#macros-panel', title: 'One button, many actions', text: 'A macro runs several Kairo actions in a row. Build one here, then run it from a button, a key or a MIDI note.' },
        { pane: 'shortcuts', sel: '.settings-pane[data-pane="shortcuts"] .settings-section', title: 'Give it a key', text: 'Shortcuts lets you set the keys that run actions.' },
      ],
    },
    midi: {
      title: 'MIDI', help: 'midi',
      steps: [
        { pane: 'midi', sel: group('#midi-source'), title: 'Listen to', text: 'Pick the MIDI device your tracks app sends to.' },
        { pane: 'midi', sel: '#midi-sections-section', title: 'Section markers', text: 'A note or program change at each section moves the current song to that section.' },
        { pane: 'midi', sel: '#midi-map-section', title: 'Note map', text: 'Notes can clear layers, choose a playlist or item, put up a slide and run macros.' },
        { pane: 'midi', sel: '#midi-out-section', title: 'MIDI out', text: 'Cues Kairo sends when a slide or an item goes live: start your tracks or change a keyboard sound.' },
        { pane: 'midi', sel: '#midi-faders-section', title: 'Lighting faders', text: 'Sliders on your controller can set a look or a light. They are learned in the Lights view.' },
      ],
    },
    screens: {
      title: 'Screens', help: 'screens',
      steps: [
        { app: 'screens', sel: '.ls-overlay .ls-col', title: 'Your screens', text: 'Every screen in the room, by kind. A dot means it is on air. Add a screen for a projector, TV, LED wall or video feed.' },
        { app: 'screens', sel: () => byText('.ls-overlay .ls-title', /^Canvases/)()?.closest('.ls-head'), title: 'Canvases', text: 'One picture across several screens. Join puts them side by side at their real sizes, so none is squashed.' },
        { app: 'screens', sel: '.ss-stage', title: 'The stage', text: 'Every screen to scale, as the room sees it. Click one to set it up.' },
        { app: 'screens', sel: '.ss-bar', title: 'On air and Preview', text: 'On air shows what is up now. Preview shows the picked cue. Send to screens puts it up.' },
        { app: 'screens', sel: '.ss-cues', title: 'Cues', text: 'A cue changes screens, lights, MIDI and sound in one go. Click to preview, double-click to send.' },
        { app: 'screens', sel: '.ls-overlay .ls-props', title: 'Settings for what you picked', text: 'A screen: its kind, canvas, shape and where it goes. A canvas: size, overlap and what it plays. A cue: what it changes and when it comes up.' },
        { app: 'screens', sel: '.ss-stage', title: 'Projectors and LED walls', text: 'Overlapping projectors: put them on one canvas and set Overlap. An odd-shaped wall: pick a mask picture under Shape.' },
      ],
    },
    lights: {
      title: 'Lights', help: 'lights',
      steps: [
        { app: 'lights', sel: '.ls-overlay .ls-col', title: 'Looks', text: 'A look is how the lights are set for a moment. Make one with New look, or start from the usual ones.' },
        { app: 'lights', sel: '.ls-stage-wrap', title: 'Your lights', text: 'Click a light to pick it. Drag a box to pick several, or click a group name.' },
        { app: 'lights', sel: '.ls-overlay .ls-props', title: 'Colour and level', text: 'Set the picked lights here. Movement and chases are under the look\u2019s effect.' },
        { app: 'lights', sel: () => q('.ls-grid-wrap .ls-seg')?.closest('.ls-head'), title: 'Buttons, cue list, triggers', text: 'Fire looks by hand, step through them in order, or tie them to the order of service.' },
        { app: 'lights', sel: '.ls-livebar', title: 'Going live', text: 'GO puts the picked look up. Blackout and the master fader are here too.' },
        { app: 'lights', sel: byText('.ls-overlay button', /^Add lights/), title: 'Adding lights', text: 'Finds lights on the network or a USB adapter, or add them by hand.' },
      ],
    },
    linked: {
      title: 'Linked PCs', help: 'linked',
      steps: [
        { pane: 'linked', sel: '#link-root .settings-section', title: 'Linked PCs', text: 'One PC, the director, runs the service. Other PCs prepare the order of service, lights and setlists. Nothing a worker does goes on screen.' },
        { pane: 'linked', sel: byText('#link-root button', /^(Make this PC the director|Show pairing code)/), title: 'On the director', text: 'Make it the director, then show the pairing code.' },
        { pane: 'linked', sel: () => byText('#link-root .settings-section-label', /^Join a director/)()?.closest('.settings-section'), title: 'On each worker', text: 'Pick the director from the list (or type its address) and enter its code.' },
        { pane: 'linked', sel: '#link-root', title: 'What syncs', text: 'Nothing, until you allow it: Send on the worker and Accept on the director, for each area.' },
      ],
    },
  };

  let ring, card, shade, run = null;
  const build = () => {
    if (ring) return;
    shade = document.createElement('div'); shade.className = 'kt-shade';
    ring = document.createElement('div'); ring.className = 'kt-ring';
    card = document.createElement('div'); card.className = 'kt-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', 'Guided tour');
    document.body.append(shade, ring, card);
    card.addEventListener('click', (e) => {
      const b = e.target.closest('[data-kt]'); if (!b) return;
      if (b.dataset.kt === 'next') go(1); else if (b.dataset.kt === 'back') go(-1); else end();
    });
  };
  const visible = (e) => e && e.getClientRects().length > 0;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  async function find(sel, tries = 14) {
    for (let i = 0; i < tries; i++) {
      const e = typeof sel === 'function' ? sel() : q(sel);
      if (visible(e)) return e;
      await wait(80);
    }
    return null;
  }
  const settingsOpen = () => { const m = q('#settings-modal'); return !!m && !m.classList.contains('hidden'); };
  const looksOpen = () => { const m = q('#looks-modal'); return !!m && !m.classList.contains('hidden'); };

  async function prepare(step) {
    if (step.app === 'screens' || step.app === 'lights') {
      if (settingsOpen()) { (typeof closeModal === 'function') ? closeModal() : q('#close-settings')?.click(); await wait(250); }
      if (looksOpen()) { q('#ts-back-btn')?.click(); await wait(250); }
      const show = window.KairoShow, lights = window.KairoLightsStudio, room = !!q('.ls-overlay');
      if (step.app === 'screens') { if (room && !show?.isOpen()) lights?.close(); if (!show?.isOpen()) { show?.open(); await wait(400); } }
      else { if (show?.isOpen()) show.close(); if (!q('.ls-overlay')) { lights?.open(); await wait(400); } }
      return;
    }
    if (step.app === 'main') {
      if (settingsOpen()) { (typeof closeModal === 'function') ? closeModal() : q('#close-settings')?.click(); await wait(250); }
      if (looksOpen()) { q('#ts-back-btn')?.click(); await wait(250); }
    } else if (step.app === 'looks') {
      if (settingsOpen()) { (typeof closeModal === 'function') ? closeModal() : q('#close-settings')?.click(); await wait(250); }
      if (!looksOpen()) { q('#looks-btn')?.click(); await wait(500); }
    } else if (step.pane) {
      if (looksOpen()) { q('#ts-back-btn')?.click(); await wait(250); }
      if (!settingsOpen()) { q('#settings-btn')?.click(); await wait(350); }
      const nav = q('.settings-nav-item[data-pane="' + step.pane + '"]');
      if (nav && !nav.classList.contains('active')) { nav.click(); await wait(300); }
    }
  }
  function place(target) {
    const pad = 6, vw = innerWidth, vh = innerHeight;
    if (!target) {
      ring.style.display = 'none';
      card.style.left = Math.max(12, (vw - card.offsetWidth) / 2) + 'px'; card.style.top = Math.max(12, (vh - card.offsetHeight) / 2) + 'px';
      return;
    }
    target.scrollIntoView({ block: 'center', behavior: 'instant' });
    const r = target.getBoundingClientRect();
    Object.assign(ring.style, { display: 'block', left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + pad * 2 + 'px', height: r.height + pad * 2 + 'px' });
    const cw = card.offsetWidth, ch = card.offsetHeight, gap = 14;
    let left, top;
    if (r.bottom + gap + ch < vh - 8) { top = r.bottom + gap + pad; left = r.left; }
    else if (r.top - gap - ch > 8) { top = r.top - gap - ch - pad; left = r.left; }
    else if (r.right + gap + cw < vw - 8) { left = r.right + gap + pad; top = Math.max(12, r.top); }
    else { left = r.left - gap - cw - pad; top = Math.max(12, r.top); }
    card.style.left = Math.min(Math.max(12, left), vw - cw - 12) + 'px';
    card.style.top = Math.min(Math.max(12, top), vh - ch - 12) + 'px';
  }
  async function show() {
    const t = run.tour, i = run.i, s = t.steps[i];
    await prepare(s);
    const target = await find(s.sel);
    const dots = t.steps.map((_, k) => '<i class="' + (k === i ? 'on' : k < i ? 'done' : '') + '"></i>').join('');
    card.innerHTML = '<div class="kt-top"><span class="kt-tour">' + t.title + '</span><button class="kt-x" data-kt="end" aria-label="End the tour">✕</button></div>' +
      '<div class="kt-title">' + s.title + '</div><p class="kt-text">' + s.text + '</p>' +
      '<div class="kt-foot"><span class="kt-dots">' + dots + '</span><span class="kt-btns">' +
      (i > 0 ? '<button class="modal-btn secondary" data-kt="back">Back</button>' : '') +
      '<button class="modal-btn primary" data-kt="next">' + (i === t.steps.length - 1 ? 'Done' : 'Next') + '</button></span></div>';
    shade.style.display = 'block'; card.style.display = 'block';
    place(target);
    card.querySelector('[data-kt="next"]').focus({ preventScroll: true });
  }
  function go(d) {
    if (!run) return;
    const n = run.i + d;
    if (n >= run.tour.steps.length) return end();
    if (n < 0) return;
    run.i = n; show();
  }
  function end() {
    if (!run) return;
    run = null;
    [shade, ring, card].forEach((e) => { if (e) e.style.display = 'none'; });
    document.removeEventListener('keydown', onKey, true);
    removeEventListener('resize', onResize);
  }
  const onKey = (e) => {
    if (!run) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end(); }
    else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); go(1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); go(-1); }
  };
  const onResize = () => { if (run) show(); };
  // A tour whose Settings page this copy doesn't have is not offered.
  const usable = (t) => t.steps.every((s) => !s.pane || q('.settings-nav-item[data-pane="' + s.pane + '"]'));
  function start(id) {
    const tour = TOURS[id]; if (!tour || !usable(tour)) return;
    build(); end();
    run = { tour, i: 0 };
    document.addEventListener('keydown', onKey, true);
    addEventListener('resize', onResize);
    show();
  }

  // Help: a strip of every tour at the top, and a button on each topic that has one
  function addToHelp() {
    const groups = q('.help-groups'); if (!groups || groups.dataset.tours) return;
    groups.dataset.tours = '1';
    const strip = document.createElement('div'); strip.className = 'help-tours';
    strip.innerHTML = '<div class="help-tours-title">Guided tours</div><div class="help-tours-row">' +
      Object.entries(TOURS).filter(([, t]) => usable(t)).map(([id, t]) => '<button type="button" class="modal-btn secondary" data-tour="' + id + '">' + t.title + '</button>').join('') + '</div>';
    groups.parentNode.insertBefore(strip, groups);
    strip.addEventListener('click', (e) => { const b = e.target.closest('[data-tour]'); if (b) start(b.dataset.tour); });
    groups.querySelectorAll('.help-group').forEach((g) => {
      const key = (g.querySelector('summary')?.textContent || '').trim().toLowerCase().split(/\s|&/)[0];
      const id = Object.keys(TOURS).find((k) => TOURS[k].help === key && usable(TOURS[k]));
      if (!id) return;
      const b = document.createElement('button'); b.type = 'button'; b.className = 'help-tour-btn'; b.textContent = 'Show me';
      b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); start(id); });
      g.querySelector('summary')?.append(b);
    });
  }
  window.KairoTours = { start, end, list: () => Object.keys(TOURS) };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addToHelp); else addToHelp();
})();
