// KAIRO — guided walkthroughs, for Help's tours and for "how to …" answers (guide_index.js). The page opens, the
// control is highlighted, a short card says what it does, and the app stays usable: using the control moves on.
// Esc ends it.
// A tour may draw its own card (app_tutor.js): render(card, i) fills it, place(target, ring, card) puts it,
// click(name, button) takes its data-kt buttons, tick() runs while it is up and onEnd(why) hears it close.
// Such a tour only explains: using the lit part does not move it on.
(function () {
  'use strict';

  function q(s) { return document.querySelector(s); }
  function byText(sel, re) { return () => [...document.querySelectorAll(sel)].find((b) => re.test(b.textContent)); }
  function group(sel) { return () => q(sel)?.closest('.setting-group, .st-row, .settings-section') || q(sel); }

  // pane: Settings page to open · app: 'looks' opens Theme Studio, 'main' leaves Settings, 'order' opens the order of
  // service, 'director' the Director screen · sel: what to light · press: the control acts on the press, so that moves on
  const TOURS = {
    start: {
      title: 'Get started', help: 'getting started',
      steps: [
        { pane: 'audio', sel: '.au-input-row', title: 'Pick the microphone', text: 'Choose the device that hears the preacher. The input is chosen only here.' },
        { pane: 'audio', sel: '#input-level', title: 'Watch it move', text: 'Speak or play something. The bar should move. If it stays flat, Kairo cannot hear this input.' },
        { pane: 'audio', sel: '#offline-models', title: 'How Kairo hears', text: 'Kairo listens on this computer, with no internet. Download the model your language needs once.' },
        { pane: 'outputs', sel: '.out-card', title: 'Switch on an output', text: 'Nothing goes out until at least one output has On switched on. Usually that is the External Display for the projector.' },
        { app: 'main', sel: '#listen-btn', title: 'Start listening', text: 'Press Start Listening. The status beside Transcript changes from Idle to Listening and the transcript starts to fill.' },
      ],
    },
    service: {
      title: 'Your first service', help: 'building a service',
      steps: [
        { app: 'main', sel: '#svc-add-menu-btn', title: 'Make a playlist', text: 'One playlist for each service. It holds the slides, songs and scriptures in the order you need them.' },
        { app: 'main', tab: 'slides', sel: '#svc-add-section-btn', title: 'Add the sermon', text: 'Type or paste the slides, or bring in a file. With Auto-Deploy on, a deck follows the preacher by itself.' },
        { app: 'main', tab: 'songs', sel: '#song-import-btn', title: 'Add the songs', text: 'Each verse and chorus becomes slides. Click one to put it on screen.' },
        { app: 'main', tab: 'bible', sel: '#svp-strip', press: true, title: 'Plan the order', text: 'The parts of the service and how long each runs. This card runs the service on the day.' },
        { app: 'main', tab: 'bible', sel: '#listen-btn', title: 'Start listening', text: 'Kairo hears the preacher and puts verses up by itself. Only Stop ends it.' },
        { app: 'main', sel: '#clear-all-layers-btn', title: 'Clear the screens', text: 'Takes everything off the screens at once. The buttons beside it clear one thing at a time.' },
      ],
    },
    order: {
      title: 'Plan the order of service', help: 'building a service',
      steps: [
        { app: 'main', sel: '#svp-strip', press: true, title: 'The order of service card', text: 'On the day it shows the part running, its time left and what is next. Click the card to plan the service.' },
        { app: 'order', sel: '#oos-startbar', title: 'When it starts', text: 'Set the time. Every part works out its own start from here.' },
        { app: 'order', sel: '#svp-rows', title: 'The parts', text: 'Name each part and give it a length. Drag to reorder, and use \u2026 to pin one to a time. Mood sets the background and lights it starts with.' },
        { app: 'order', sel: '.oos-auto', title: 'By itself or by hand', text: 'On: each part starts on its time. Off: parts move on when you press Next part.' },
        { app: 'order', sel: '#svp-save', title: 'Save', text: 'Lights up when something has changed. Save, then press Start service on the card when it is time.' },
      ],
    },
    director: {
      title: 'Director mode', help: 'director mode',
      steps: [
        { app: 'main', sel: '#video-director-btn', title: 'For cameras', text: 'This button opens and closes the Director screen. Next opens it. What is on your screens stays as it is.' },
        { app: 'director', sel: '.vd-section-inputs', title: 'Inputs', text: 'Your cameras. + Add brings one in. Click one to get it ready, or double-click to put it on air.' },
        { app: 'director', sel: '.vd-screen-pvw', title: 'Preview', text: 'What goes out next. Nobody sees it yet, so check it here.' },
        { app: 'director', sel: '.vd-send', title: 'Send', text: 'Puts Preview on the Output. The Space key does the same. Choose Cut or Fade beside it.' },
        { app: 'director', sel: '#vd-band .vd-screen:not(.vd-screen-pvw)', title: 'Output', text: 'What everyone sees now. Black, above it, takes everything down.' },
        { app: 'director', sel: '.vd-section-sends', title: 'Scripture sends', text: 'Search and the Live Queue. Auto on: verses go straight to the screen. Off: they wait for you.' },
        { app: 'director', sel: '.vd-help-btn', title: 'Keys', text: 'Every keyboard shortcut. Press the camera button at the top again to go back to the normal screen.' },
      ],
    },
    displays: {
      title: 'Set up a display', help: 'sending to outputs',
      steps: [
        { pane: 'outputs', sel: '.out-card', title: 'Your outputs', text: 'Every screen or stream Kairo sends to is one row here. Open a row to change it.' },
        { pane: 'outputs', sel: byText('.settings-pane[data-pane="outputs"] button', /Add a screen/i), title: 'Add one', text: 'Add another screen, an NDI or Syphon feed, or OBS.' },
        { pane: 'outputs', sel: '.out-card .output-toggle', title: 'On or off', text: 'The switch turns this output on or off. A screen that is off shows nothing.' },
        { pane: 'outputs', sel: group('#outputs-detail .output-screen-select'), title: 'Choose the physical screen', text: 'Pick which monitor or projector this output uses. "None" means it goes nowhere.' },
        { pane: 'outputs', sel: byText('#outputs-detail button', /identify/i), title: 'Not sure which is which?', text: 'Identify puts a number on every screen for a moment so you can match them.' },
        { pane: 'outputs', sel: '#outputs-detail .theme-pick', title: 'Theme', text: 'How this output looks. Keying removes the background for a live-stream overlay.' },
        { pane: 'outputs', sel: '#outputs-routing-btn', title: 'Routing', text: 'Each output has switches for what it shows. Routing shows them all in one picture.' },
        { pane: 'outputs', sel: '#outputs-advanced-btn', title: 'More control', text: 'Canvases, moods for parts of the service and the stage layout are in Room → Screens.' },
      ],
    },
    themes: {
      title: 'Make a theme', help: 'theme studio & looks',
      steps: [
        { app: 'main', sel: '#looks-btn', title: 'Open Theme Studio', text: 'A theme is how verses, songs and slides look on screen. Theme Studio is where you make them.' },
        { app: 'looks', sel: '#looks-list', title: 'Your themes', text: 'Click a theme to edit it. Each theme is its own look for an output.' },
        { app: 'looks', sel: '#new-look-btn', title: 'Start a new one', text: 'New theme starts from a blank design, so you can build your own.' },
        { app: 'looks', sel: '#looks-preview-stage', title: 'The screen', text: 'This is what the congregation sees. Click something to select it, drag to move it and use the handles to resize.' },
        { app: 'looks', sel: '.ts-tool-btn[data-tool="type"]', title: 'Add text', text: 'Drag a text box, or click for one. Move, Shape and Image tools sit beside it.' },
        { app: 'looks', sel: '#ts-layers-list', title: 'Layers', text: 'Everything on the design is a layer. Reorder, hide or pick one here.' },
        { app: 'looks', sel: '#theme-more-btn', title: 'Import or export', text: 'Bring in a .kairotheme or a ProPresenter theme, or save yours to share.' },
        { app: 'looks', sel: '.tb-group', title: 'When you are done', text: 'Pick another tab to leave. If the theme is on screen, press Save first. Themes reach screens from a playlist item, the Bible tab\'s Theme button or Style this screen.' },
      ],
    },
    language: {
      title: 'Choose languages', help: 'multi-language',
      steps: [
        { pane: 'language', sel: group('#stt-language'), title: 'What the preacher speaks', text: 'Kairo listens for this language and reads references the way it is said.' },
        { pane: 'language', sel: '#lang-engine', title: 'How Kairo hears it', text: 'The speech model this language needs. Change takes you to Audio, where it downloads.' },
        { pane: 'language', sel: '#lang-screen-section', title: 'Bible version', text: 'The version shown on screen, and used to recognise verses read aloud.' },
        { pane: 'language', sel: group('#bible-translate-to-select'), title: 'A second language on screen', text: 'Optional. Pick a language to show the service in two languages at once.' },
      ],
    },
    streaming: {
      title: 'Start a stream', help: 'streaming',
      steps: [
        { pane: 'streaming', sel: '#streaming-panel .st-card:nth-child(1)', title: 'Destinations', text: 'Add YouTube, Facebook, Twitch or any address. Add several and send to all at once.' },
        { pane: 'streaming', sel: '#streaming-panel .st-card:nth-child(2)', title: 'Video', text: 'Picture size, frame rate and quality. Pick a quality your internet upload can carry with room to spare.' },
        { pane: 'streaming', sel: '#streaming-panel .st-card:nth-child(3)', title: 'Sound', text: 'The audio the viewers hear: pick the input, its volume and its quality.' },
        { pane: 'streaming', sel: '#streaming-panel .st-card:nth-child(4)', title: 'Recording', text: 'Save the service to a file as it goes, in its own folder.' },
      ],
    },
    music: {
      title: 'Background music', help: 'background music and overlays',
      steps: [
        { pane: 'audio', sel: '#audio-out-host', title: 'Sound output', text: 'Where video sound plays and how loud, then the music that plays on its own.' },
        { pane: 'audio', sel: '#audio-out-host .so-sub:nth-child(2)', title: 'Add music', text: 'Add sound files, then choose what happens after a track, the fade, and which device plays it.' },
        { pane: 'overlays', sel: '#overlays-panel', title: 'Overlays', text: 'Pictures and videos that sit on top of everything on the screen, like a logo or a lower third.' },
      ],
    },
    macros: {
      title: 'Macros', help: 'macros',
      steps: [
        { pane: 'macros', sel: '#macros-panel', title: 'One button, many actions', text: 'A macro runs several Kairo actions in a row. Build one here, then run it from the Macros button in the top bar or a MIDI note.' },
        { pane: 'midi', sel: '#midi-map-section', title: 'Run it from a note', text: 'In the note map, a note can Run macro (number). The number is the macro\'s place in the list.' },
      ],
    },
    midi: {
      title: 'MIDI', help: 'following the band\'s tracks',
      steps: [
        { pane: 'midi', sel: group('#midi-source'), title: 'MIDI device', text: 'Pick the MIDI device your tracks app sends to.' },
        { pane: 'midi', sel: '#midi-band-cues', title: 'Band cues', text: 'Turn Band cues on, press Learn, then play that cue from your tracks. A cue moves the song on screen.' },
        { pane: 'midi', sel: '#midi-sections-section', title: 'Section markers', text: 'A note or program change at each section moves the current song to that section.' },
        { pane: 'midi', sel: '#midi-map-section', title: 'What each note does', text: 'Notes can clear layers, choose a playlist or item, put up a slide and run macros.' },
        { pane: 'midi', sel: '#midi-out-section', title: 'MIDI out', text: 'Cues Kairo sends when a slide or an item goes live: start your tracks or change a keyboard sound.' },
        { pane: 'midi', sel: '#midi-faders-section', title: 'Lighting faders', text: 'Sliders on your controller can set a look or a light. Learn each one here.' },
      ],
    },
    screens: {
      title: 'Screens', help: 'screens',
      steps: [
        { app: 'screens', sel: '.ls-overlay .ls-col', title: 'Your screens', text: 'Every screen in the room. Click one to set it up. Shift-click two or more, then press Join into one picture on the right. Monitors can\u2019t be joined.' },
        { app: 'screens', sel: '.ss-tabs', title: 'Room, Moods, Stage setup', text: 'Room: see and style each screen. Moods: the look of each part of the service. Stage setup: where your screens stand.' },
        { app: 'screens', sel: '.ss-stage', title: 'Room', text: 'Every screen to scale. Click one to set it up; nothing drags here.' },
        { app: 'screens', sel: '.ls-overlay .ls-props', title: 'Style this screen', text: 'Settings for what you picked. Style this screen is the one place to change how it looks.' },
        { app: 'screens', sel: () => byText('.ss-tabs button', /^Moods$/)(), title: 'Moods', text: 'Pick a part of the service on the left, then set its background, colours, lights and sound. Never slide text.' },
        { app: 'screens', sel: () => byText('.ss-tabs button', /^Stage setup$/)(), title: 'Stage setup', text: 'Drag screens and LED pieces to where they stand, or Scan a photo. For a split LED wall, Use as one screen makes it one picture again.' },
      ],
    },
    lights: {
      title: 'Lights', help: 'lights',
      steps: [
        { app: 'lights', sel: '.ls-overlay .ls-col', title: 'Looks', text: 'A look is how the lights are set for a moment. Make one with New look, or start from the usual ones.' },
        { app: 'lights', sel: '.ls-stage-wrap', title: 'Your lights', text: 'Click a light to pick it. Drag a box to pick several, or click a group name.' },
        { app: 'lights', sel: '.ls-overlay .ls-props', title: 'Colour and level', text: 'Set the picked lights here. Movement and chases are under the look\u2019s effect.' },
        { app: 'lights', sel: '.ls-grid-wrap > .ls-head', title: 'Buttons, cue list, triggers', text: 'Fire looks by hand, step through them in order with Next look, or tie them to the order of service.' },
        { app: 'lights', sel: '.ls-livebar', title: 'Going live', text: 'GO puts the picked look up. Blackout and the master fader are here too.' },
        { app: 'lights', sel: byText('.ls-overlay button', /^Add lights/), title: 'Adding lights', text: 'Finds lights on the network or a USB adapter, or add them by hand.' },
      ],
    },
    linked: {
      title: 'Linked PCs', help: 'linked pcs',
      steps: [
        { pane: 'linked', sel: '#link-root .settings-section', title: 'Linked PCs', text: 'One PC, the director, runs the service. Other PCs prepare the order of service, lights and setlists. Nothing a worker does goes on screen.' },
        { pane: 'linked', sel: byText('#link-root button', /^(Make this PC the director|Show pairing code)/), title: 'On the director', text: 'Make it the director, then show the pairing code.' },
        { pane: 'linked', sel: () => byText('#link-root .settings-section-label', /^Join a director/)()?.closest('.settings-section'), title: 'On each worker', text: 'Pick the director from the list (or type its address) and enter its code.' },
        { pane: 'linked', sel: '#link-root', title: 'What syncs', text: 'Nothing, until you allow it: Send on the worker and Accept on the director, for each area.' },
      ],
    },
  };

  let ring, card, run = null;
  const build = () => {
    if (ring) return;
    ring = document.createElement('div'); ring.className = 'kt-ring';
    card = document.createElement('div'); card.className = 'kt-card'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', 'Guided walkthrough');
    document.body.append(ring, card);
    card.addEventListener('click', (e) => {
      const b = e.target.closest('[data-kt]'); if (!b) return;
      if (run?.tour.click) return run.tour.click(b.dataset.kt, b);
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
    // The Screens and Lights view covers everything else: it closes for a step that is elsewhere.
    if ((step.pane || (step.app && step.app !== 'screens' && step.app !== 'lights')) && q('.ls-overlay')) {
      if (window.KairoShow?.isOpen()) window.KairoShow.close(); else window.KairoLightsStudio?.close();
      await wait(250);
    }
    if (step.app === 'screens' || step.app === 'lights') {
      if (settingsOpen()) { (typeof closeModal === 'function') ? closeModal() : q('#close-settings')?.click(); await wait(250); }
      if (looksOpen()) { window.KairoThemeStudio?.close(); await wait(250); }
      const show = window.KairoShow, lights = window.KairoLightsStudio, room = !!q('.ls-overlay');
      if (step.app === 'screens') { if (room && !show?.isOpen()) lights?.close(); if (!show?.isOpen()) { show?.open({ quiet: step.quiet }); await wait(400); } }
      else { if (show?.isOpen()) show.close(); if (!q('.ls-overlay')) { lights?.open(); await wait(400); } }
      return;
    }
    if (step.app === 'order') {
      if (!q('#svp-editor')) { await prepare({ app: 'main' }); window.KairoServiceStrip?.openEditor(); await wait(200); }
    } else if (step.app === 'director') {
      await prepare({ app: 'main' });
      if (!window.KairoVideoDirector?.isShown?.()) { q('#video-director-btn')?.click(); await wait(600); }
    } else if (step.app === 'main') {
      if (settingsOpen()) { (typeof closeModal === 'function') ? closeModal() : q('#close-settings')?.click(); await wait(250); }
      if (looksOpen()) { window.KairoThemeStudio?.close(); await wait(250); }
      const tab = step.tab && q('#' + step.tab + '-btn');
      if (tab && !tab.classList.contains('active')) { tab.click(); await wait(300); }
    } else if (step.app === 'looks') {
      if (settingsOpen()) { (typeof closeModal === 'function') ? closeModal() : q('#close-settings')?.click(); await wait(250); }
      if (!looksOpen()) { q('#looks-btn')?.click(); await wait(500); }
    } else if (step.pane) {
      if (looksOpen()) { window.KairoThemeStudio?.close(); await wait(250); }
      if (!settingsOpen()) { q('#settings-btn')?.click(); await wait(350); }
      const nav = q('.settings-nav-item[data-pane="' + step.pane + '"]');
      if (nav && !nav.classList.contains('active')) { nav.click(); await wait(300); }
    }
  }
  function place(target, scroll = true) {
    if (run?.tour.place) return run.tour.place(target, ring, card, scroll);
    const pad = 6, vw = innerWidth, vh = innerHeight;
    if (!target) {
      ring.style.display = 'none';
      card.style.left = Math.max(12, (vw - card.offsetWidth) / 2) + 'px'; card.style.top = Math.max(12, (vh - card.offsetHeight) / 2) + 'px';
      return;
    }
    if (scroll) target.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    const r = target.getBoundingClientRect();
    Object.assign(ring.style, { display: 'block', left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + pad * 2 + 'px', height: r.height + pad * 2 + 'px' });
    const cw = card.offsetWidth, ch = card.offsetHeight, gap = 14;
    let left, top;
    // In a menu the card goes beside the menu, so the other choices stay in view.
    const menu = target.closest('#svc-popover, .svc-submenu')?.getBoundingClientRect();
    if (menu) { left = menu.left - cw - 12 > 8 ? menu.left - cw - 12 : menu.right + 12; top = r.top - 12; }
    else if (r.bottom + gap + ch < vh - 8) { top = r.bottom + gap + pad; left = r.left; }
    else if (r.top - gap - ch > 8) { top = r.top - gap - ch - pad; left = r.left; }
    else if (r.right + gap + cw < vw - 8) { left = r.right + gap + pad; top = Math.max(12, r.top); }
    else { left = r.left - gap - cw - pad; top = Math.max(12, r.top); }
    card.style.left = Math.min(Math.max(12, left), vw - cw - 12) + 'px';
    card.style.top = Math.min(Math.max(12, top), vh - ch - 12) + 'px';
  }
  async function show() {
    const t = run.tour, i = run.i, s = t.steps[i];
    // The tour's own clicks that open the screen for this step are not the operator's, so they do not advance it.
    const stale = () => run?.tour !== t || run.i !== i;
    // One screen change at a time: Next pressed quickly must not have two opening together.
    pending = pending.then(async () => {
      if (stale()) return;
      opening = true;
      try { await prepare(s); s.before?.(); } finally { opening = false; }
    }).catch((err) => console.warn('[KAIRO] tour step could not open:', err));
    await pending;
    const target = await find(s.sel);
    if (stale()) return;   // ended or moved on while the screen was opening
    run.target = target;
    if (t.render) {
      card.style.display = 'block';
      t.render(card, i, target);
      place(target);
      return;
    }
    const dots = t.steps.map((_, k) => '<i class="' + (k === i ? 'on' : k < i ? 'done' : '') + '"></i>').join('');
    card.innerHTML = '<div class="kt-top"><span class="kt-tour">' + t.title + '</span><button class="kt-x" data-kt="end" aria-label="End the tour">✕</button></div>' +
      (s.title === t.title ? '' : '<div class="kt-title">' + s.title + '</div>') + '<p class="kt-text">' + s.text + '</p>' +
      '<div class="kt-foot"><span class="kt-dots">' + dots + '</span><span class="kt-btns">' +
      (i > 0 ? '<button class="modal-btn secondary" data-kt="back">Back</button>' : '') +
      '<button class="modal-btn primary" data-kt="next">' + (i === t.steps.length - 1 ? 'Done' : 'Next') + '</button></span></div>';
    card.style.display = 'block';
    place(target);
  }
  // It follows the operator: the highlight stays on its control as the screen moves, and using the control moves
  // to the next step.
  let follow = 0;
  let opening = false;
  let pending = Promise.resolve();
  const used = (e) => {
    if (!run || opening || card.contains(e.target)) return;
    if (e.type === 'mousedown' && !run.tour.steps[run.i].press) return;
    const at = run.i;
    if (run.target?.contains(e.target)) setTimeout(() => { if (run && run.i === at) go(1); }, 250);
  };
  const keepPlaced = () => {
    if (!run) return;
    // The order of service was saved, started or cancelled: the rest of its tour is about a window that has closed.
    if (!opening && run.tour.steps[run.i].app === 'order' && !q('#svp-editor')) return end();
    run.tour.tick?.();
    if (!run) return;
    if (!visible(run.target)) { const s = run.tour.steps[run.i]; run.target = typeof s.sel === 'function' ? s.sel() : q(s.sel); }
    place(visible(run.target) ? run.target : null, false);
  };
  function go(d) {
    if (!run) return;
    const n = run.i + d;
    if (n >= run.tour.steps.length) return end();
    if (n < 0) return;
    run.i = n; show();
  }
  function end(why) {
    if (!run) return;
    const { tour } = run;
    run = null;
    clearInterval(follow);
    document.removeEventListener('click', used, true);
    document.removeEventListener('mousedown', used, true);
    document.removeEventListener('contextmenu', used, true);
    [ring, card].forEach((e) => { if (e) e.style.display = 'none'; });
    document.removeEventListener('keydown', onKey, true);
    removeEventListener('resize', onResize);
    tour.onEnd?.(why);
  }
  // Only Esc is taken: every other key belongs to the app, which the operator is using.
  const onKey = (e) => {
    if (run && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); end('esc'); }
  };
  const onResize = () => { if (run) show(); };
  // A tour whose Settings page this copy doesn't have is not offered.
  const usable = (t) => t.steps.every((s) => !s.pane || q('.settings-nav-item[data-pane="' + s.pane + '"]'));
  function start(id) {
    const tour = TOURS[id]; if (tour && usable(tour)) walk(tour);
  }
  function walk(tour, at = 0) {
    build(); end('replaced');
    card.classList.toggle('kt-tutor', !!tour.render);
    card.style.width = '';
    run = { tour, i: at };
    document.addEventListener('keydown', onKey, true);
    addEventListener('resize', onResize);
    if (!tour.render) {
      document.addEventListener('click', used, true);
      document.addEventListener('mousedown', used, true);
      document.addEventListener('contextmenu', used, true);
    }
    follow = setInterval(keepPlaced, 250);
    show();
  }

  // A tour belongs to the Help topic whose whole title it names ("Multi-language", not its first word).
  const topicKey = (title) => String(title || '').replace(/\s+/g, ' ').trim().toLowerCase();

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
      const key = topicKey(g.querySelector('summary')?.textContent);
      const id = Object.keys(TOURS).find((k) => TOURS[k].help === key && usable(TOURS[k]));
      if (!id) return;
      const b = document.createElement('button'); b.type = 'button'; b.className = 'help-tour-btn'; b.textContent = 'Show me';
      b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); start(id); });
      g.querySelector('summary')?.append(b);
    });
  }
  // For a tour that draws its own card: go to a step, or draw the one it is on again.
  const jump = (i) => { if (run && i >= 0 && i < run.tour.steps.length) { run.i = i; show(); } };
  const at = () => (run ? run.i : -1);
  window.KairoTours = { start, walk, open: prepare, end, jump, at, settled: () => pending, list: () => Object.keys(TOURS), topicKey, topics: () => Object.values(TOURS).map((t) => t.help).filter(Boolean) };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addToHelp); else addToHelp();
})();
