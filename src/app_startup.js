// KAIRO — Tauri hooks (auto-update, native menu), remappable hotkeys and the startup
// bootstrap. Split out of app.js; MUST load last (it boots the app once every other
// piece has defined its functions).

// ── Fade to black is for this run only ───────────────────────────────────
// The Director's Fade to black is kept in localStorage (kairo-ftb) for the output windows, which
// kept it across a quit: the next launch opened every screen black, with the Director off and
// nothing on screen saying why. sessionStorage lasts while this window does (a reload keeps it,
// a new launch doesn't), so the first page of a launch lifts it.
(function liftFadeToBlackOnLaunch() {
  try {
    if (sessionStorage.getItem('kairo-launched')) return;
    sessionStorage.setItem('kairo-launched', '1');
    if (localStorage.getItem('kairo-ftb')) localStorage.removeItem('kairo-ftb');
  } catch {}   // no storage: nothing was faded either
})();

// ── Updates (Tauri only) ──────────────────────────────────────────────────
// The Rust side emits `update-available` after the background check on startup, or after "Check
// for updates" (Help menu, Settings → About). An update shows once as a modal over the app; "Later"
// keeps it waiting in Settings → About → Updates, with Update & Restart there. A banner above the
// toolbar used to show it, under macOS's window buttons and with the notes' markdown as text
// ("## KAIRO v4.2.1"; owner, 4.2.0 → 4.2.1).
(function initUpdater() {
  if (!window.__TAURI__) return; // not running inside Tauri shell
  const tauri = window.__TAURI__;
  let pending = null;     // { version, notes } of an update waiting to be installed
  let shownFor = null;    // the version the modal was already shown for
  let checking = false;   // a check asked for in Settings, so its answer is shown there

  const status = (text) => { const el = document.getElementById('upd-status'); if (el) el.textContent = text; };
  const installBtn = () => document.getElementById('upd-settings-install');
  const current = () => (typeof settings !== 'undefined' && settings?.appVersion) ? `v${settings.appVersion}` : 'this version';

  // The release notes' "What's new" items, markdown made plain (bold kept).
  function whatsNew(notes) {
    const lines = String(notes || '').split('\n').map(l => l.trim());
    const from = lines.findIndex(l => /^#+\s*what'?s new/i.test(l));
    const items = [];
    for (const l of lines.slice(from >= 0 ? from + 1 : 0)) {
      if (from >= 0 && /^#+\s/.test(l)) break;
      if (/^[-*]\s+/.test(l)) items.push(escapeHtml(l.replace(/^[-*]\s+/, '')).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/[`_]/g, ''));
    }
    if (!items.length) {
      const line = lines.find(l => l && !l.startsWith('#') && !/^\*\*.*\*\*$/.test(l));
      if (line) items.push(escapeHtml(line.replace(/[*_`#]/g, '')));
    }
    return items.slice(0, 8);
  }

  async function install(btn) {
    for (const b of [btn, installBtn(), document.getElementById('upd-modal-install')]) {
      if (b) { b.textContent = 'Downloading…'; b.disabled = true; }
    }
    status(`Downloading Kairo ${pending?.version || ''}… Then it closes and opens again by itself.`);
    try {
      await tauri.core.invoke('install_update');
    } catch (e) {
      toast('Update failed: ' + e, 'error');
      status(`The update couldn't be installed: ${e}`);
      for (const b of [installBtn(), document.getElementById('upd-modal-install')]) {
        if (b) { b.textContent = 'Update & Restart'; b.disabled = false; }
      }
    }
  }

  function showUpdateModal() {
    document.getElementById('update-modal')?.remove();
    const items = whatsNew(pending.notes);
    const modal = document.createElement('div');
    modal.id = 'update-modal';
    modal.className = 'modal';
    modal.innerHTML = `
      <div class="modal-overlay"></div>
      <div class="modal-content" style="width:480px;">
        <div class="modal-header">
          <h2>Kairo ${escapeHtml(pending.version || '')} is available</h2>
          <button class="modal-close-btn" id="upd-modal-close">
            ${window.KairoUI.icon('close', 16)}
            <span>Close</span>
          </button>
        </div>
        <div class="modal-body" style="display:block;padding:16px 20px;">
          <p class="setting-hint" style="margin:0 0 10px;">You have ${escapeHtml(current())}. Kairo restarts to finish the update.</p>
          ${items.length ? `<div class="setting-label" style="margin-bottom:6px;">What's new</div><ul class="upd-notes">${items.map(i => `<li>${i}</li>`).join('')}</ul>` : ''}
        </div>
        <div class="modal-footer">
          <button class="modal-btn secondary" id="upd-modal-later">Later</button>
          <button class="modal-btn primary" id="upd-modal-install">Update &amp; Restart</button>
        </div>
      </div>`;
    document.body.appendChild(modal);
    const close = () => modal.remove();
    modal.querySelector('.modal-overlay').addEventListener('click', close);
    modal.querySelector('#upd-modal-close').addEventListener('click', close);
    modal.querySelector('#upd-modal-later').addEventListener('click', close);
    modal.querySelector('#upd-modal-install').addEventListener('click', (e) => install(e.currentTarget));
  }

  tauri.event.listen('update-available', (event) => {
    const { version, notes } = event.payload || {};
    pending = { version, notes };
    status(`Kairo ${version} is available. You have ${current()}.`);
    installBtn()?.classList.remove('hidden');
    const nav = document.querySelector('.settings-nav-item[data-pane="about"]');
    if (nav) { nav.title = `Kairo ${version} is available`; nav.classList.add('has-update'); }
    if (shownFor !== version || checking) { shownFor = version; showUpdateModal(); }
    checking = false;
  });

  // Answers a check asked for (Help menu or Settings): up to date, or why it couldn't check.
  tauri.event.listen('update-check-result', (event) => {
    const { upToDate, error } = event.payload || {};
    if (upToDate) { toast('KAIRO is up to date.', 'success'); status(`Kairo is up to date (${current()}).`); }
    else if (error) { toast('Could not check for updates: ' + error, 'error'); status(`Couldn't check for updates: ${error}`); }
    checking = false;
  });

  document.getElementById('upd-check-btn')?.addEventListener('click', () => {
    checking = true;
    status('Checking for updates…');
    tauri.core.invoke('check_updates').catch(e => { checking = false; status(`Couldn't check for updates: ${e}`); });
  });
  installBtn()?.addEventListener('click', (e) => install(e.currentTarget));
  // The version is right above it in About.
  status('Kairo checks for updates when it starts.');
})();

// ── Native app menu bridge (Tauri only) ───────────────────────────────────
// File > New Theme/Import…/Export Current Theme dispatch here as plain
// window events (see build_app_menu/on_menu_event in src-tauri/src/lib.rs)
// rather than Rust reimplementing any of those flows — every one of them
// already exists as a toolbar button in Theme Studio (file pickers,
// unsaved-state handling, toasts and all), so the menu just opens Theme
// Studio if it isn't already open and clicks that same button.
(function initNativeMenuBridge() {
  if (!window.__TAURI__) return;
  const clickWhenReady = (btnId) => {
    if (looksModal?.classList.contains('hidden')) openThemeStudio();
    document.getElementById(btnId)?.click();
  };

  window.__TAURI__.event.listen('menu-new-theme',     () => clickWhenReady('new-look-btn'));
  // File > Import used to go straight to clickWhenReady('import-look-btn')
  // — silently jumping into Theme Studio's own theme importer, with nothing
  // telling the operator that's what "Import" even meant. Import is almost
  // always about CONTENT (slides/a song), not a theme file, so this now
  // opens a small chooser instead of guessing — see #import-options-modal.
  window.__TAURI__.event.listen('menu-import',        () => window.KairoImport?.open());
  window.__TAURI__.event.listen('menu-export-theme',  () => clickWhenReady('export-look-btn'));
  // KAIRO > Settings… (Cmd+,) — same panel the toolbar gear icon opens.
  window.__TAURI__.event.listen('menu-settings',      () => { settingsModal?.classList.remove('hidden'); showFirstSettingsPane(); });
  // Edit > Find… (Cmd+F) — the global search overlay (global_search.js).
  window.__TAURI__.event.listen('menu-find',          () => window.KairoGlobalSearch?.open());

  // Presentation menu — each item is a click on an existing dashboard button or a remote action, no modal to open first.
  const clickDirect = (btnId) => document.getElementById(btnId)?.click();
  // A click in the menu bar is deliberate, so it always runs, whatever has focus or is open.
  const on = (id, fn) => window.__TAURI__.event.listen(id, fn);
  on('menu-toggle-listening', () => { if (listenGate()) clickDirect('listen-btn'); });
  // Director, Production, Next/Previous Slide, Report a Problem: each item is a remote action ("menu-run-<id>"), the same
  // thing a control-surface button or an OSC message does.
  // (After this file has loaded: the action list is declared further down.)
  setTimeout(() => REMOTE_ACTIONS.forEach(a => on(`menu-run-${a.id}`, () => runRemoteAction(a.id))), 0);
  on('menu-range-next',  () => clickDirect('range-next-btn'));
  on('menu-range-prev',  () => clickDirect('verse-prev-btn'));
  on('menu-range-end',   () => endRange());
  on('menu-clear-slide', () => clickDirect('clear-slide-layer-btn'));
  on('menu-clear-bible', () => clickDirect('clear-bible-layer-btn'));
  on('menu-clear-media', () => clickDirect('clear-media-layer-btn'));
  on('menu-clear-timer', () => clickDirect('clear-timer-layer-btn'));
  on('menu-clear-all',   () => clickDirect('clear-all-layers-btn'));
  on('menu-clear-alert', () => runRemoteAction('clear-alert'));
  on('menu-send-alert',  () => focusAlertBox());

  // File — new things, and the service's downloads.
  on('menu-new-playlist',      () => clickDirect('svc-add-menu-btn'));
  on('menu-new-slides',        () => newSlidesDeck());
  on('menu-new-sermon-slides', () => openSermonSlidesDialog());
  on('menu-new-countdown',     () => { clickDirect('timer-btn'); setTimeout(() => clickDirect('segment-add-btn'), 0); });
  const exportItem = (kind) => downloadSession(kind);
  on('menu-export-notes',      () => exportItem('notes'));
  on('menu-export-transcript', () => exportItem('transcript'));
  on('menu-export-verses',     () => exportItem('verses'));
  ['pptx', 'pro', 'kairo'].forEach(format => on(`menu-export-playlist-${format}`, () => exportPlaylist(service, format)));

  // Edit — Undo, Redo and Duplicate go where the keys would have gone (see pressEditKey), and the playlist's own two.
  on('menu-undo',            () => editUndo(false));
  on('menu-redo',            () => editUndo(true));
  on('menu-duplicate',       () => editDuplicate());
  on('menu-rename-playlist', () => { if (service && !service.isDefault) startRenamingSwitcher(); });
  on('menu-delete-playlist', () => askDeleteActivePlaylist());

  // Service — the order of service card (service_strip.js).
  const strip = (name) => window.KairoServiceStrip?.run(name);
  // Start Service begins the service; while a part is live "next" would end it, so the card's own button is the one to press.
  on('menu-service-start',  () => { if (!window.KairoService?.getSegments?.().some(x => x.status === 'live')) strip('next'); });
  on('menu-service-extend', () => strip('extend'));
  on('menu-service-finish', () => strip('finish'));
  on('menu-service-edit',   () => strip('open'));
  on('menu-service-moods',  () => window.KairoShow?.openMoods({}));

  // Room — Screens and Lights.
  on('menu-screens-audience',  () => runRemoteAction('screens-audience'));
  on('menu-screens-stage',     () => runRemoteAction('screens-stage'));
  on('menu-new-mood',          () => window.KairoShow?.openMoods({ make: true }));
  on('menu-new-look',          () => window.KairoLightsStudio?.newLook());
  on('menu-moods',             () => window.KairoShow?.openMoods({}));
  on('menu-screens-configure', () => openOutputsSettings());
  on('menu-room',              () => window.KairoShow?.openTab('room'));
  on('menu-stage-setup',       () => window.KairoShow?.openTab('stage'));
  on('menu-add-screen',        () => window.KairoShow?.openAddScreen());
  on('menu-identify-screens',  () => identifyAllScreens());
  const lights = () => window.KairoLighting;
  on('menu-lights-open',      () => window.KairoLightsStudio?.open());
  on('menu-lights-go',        () => window.KairoLightsStudio?.go());
  on('menu-lights-next',      () => window.KairoLightsStudio?.nextLook());
  on('menu-lights-blackout',  () => lights()?.blackout(!lights().status().blackout));
  on('menu-lights-hand-back', () => lights()?.handBack());

  // View — the toolbar's tabs (Control+1…6 on a Mac, Alt+1…6 on Windows), and the Media Bin.
  [['bible', 'bible-btn'], ['slides', 'slides-btn'], ['timer', 'timer-btn'],
   ['songs', 'songs-btn'], ['media', 'media-btn'], ['studio', 'looks-btn']]
    .forEach(([view, btnId]) => on(`menu-view-${view}`, () => clickDirect(btnId)));
  on('menu-media-bin', () => clickDirect('media-bin-toggle-btn'));
  // Help — Settings opened where asked.
  const openSettingsAt = (pane) => showSettingsPane(pane);
  on('menu-lights-settings',    () => openSettingsAt('lighting'));
  on('menu-getting-started',    () => openOnboardingWizard());
  on('menu-shortcuts',          () => openSettingsAt('shortcuts'));
  on('menu-help',               () => openSettingsAt('help'));
})();

// ── Menu actions that need more than a click ───────────────────────────────

// Edit → Undo / Redo / Duplicate. The menu takes ⌘Z, ⇧⌘Z and ⌘D from the page, so these hand them on: a text box undoes its
// own typing; otherwise the key is pressed again on the page, where Theme Studio, Screens, Lights and the slide editor already
// listen for it. Returns whether something took it.
function pressEditKey(key, shiftKey = false) {
  const mac = window.KairoShortcuts.isMac();
  const ev = new KeyboardEvent('keydown', { key, shiftKey, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true });
  return !(document.activeElement || document.body).dispatchEvent(ev);
}
// ⌘L, like the arrows, reaches the page twice (the menu accelerator and the in-app hotkey): a second one in the gap is the same press.
const listenGate = stepGate();
// The menu's accelerator and the in-app key can both answer one press, a few milliseconds apart: a second call that close is the
// same press. Separate presses, however fast, each count (unlike stepGate, which also drops a held key's repeats).
const PRESS_GAP_MS = 60;
function pressGate() {
  let last = 0;
  return () => { const now = Date.now(), ok = now - last >= PRESS_GAP_MS; if (ok) last = now; return ok; };
}
// A listener of the page's own (Theme Studio, Screens, Lights, the slide editor) takes the key a second time here; a text box does
// its own undo, once per press, so it needs no gate.
const undoGate = pressGate(), redoGate = pressGate(), duplicateGate = stepGate();
function editUndo(redo) {
  const t = document.activeElement;
  // Quick edit undoes breaks and joins as well as typing (service_words_page.js).
  if (t?.undoWords && !redo) { t.undoWords(); return; }
  // Only a box with text in it undoes its typing; a slider, checkbox or colour input has none, so the panel's own undo takes it.
  if (window.KairoShortcuts.isTextField(t)) { document.execCommand(redo ? 'redo' : 'undo'); return; }
  if ((redo ? redoGate : undoGate)()) pressEditKey('z', redo);
}
// An open editor duplicates what it has selected; otherwise the items picked in the playlist.
function editDuplicate() {
  if (!duplicateGate()) return;
  if (pressEditKey('d')) return;
  if (typeof selectedItemIds === 'undefined' || !selectedItemIds.size || !service) return;
  service.items.filter(i => selectedItemIds.has(i.id)).forEach(duplicateItem);
}

// Presentation → Send Alert…: the alert box, on the Bible tab where it lives.
function focusAlertBox() {
  document.getElementById('bible-btn')?.click();
  const box = document.getElementById('monitor-message-input');
  if (box && !box.disabled) { box.focus(); box.select(); }
}
// Presentation → Clear Alert: takes down what the alert box has up, and does nothing when none is.
function clearAlert() {
  if (!document.getElementById('monitor-message-live')?.hidden) document.getElementById('monitor-message-clear')?.click();
}

// Tabs go on Control+digit on a Mac and Alt+digit on Windows: Ctrl+digit there is the main key's own (Audience and Stage Screens).
const TAB_MOD = window.KairoShortcuts.isMac() ? 'ctrl' : 'alt';

// ── Remappable in-app hotkeys ───────────────────────────────────────────
// Independent of the native menu's own accelerators (src-tauri/src/lib.rs)
// — those are fixed OS-level defaults and never change; this is a
// separate, operator-customizable layer for the same action set,
// persisted as a plain {actionId: comboString} map in settings.hotkeys
// via the existing saveSettingsPatch. Same actions the menus drive,
// on purpose — one list, two independent ways to trigger it.
// `nav` ones only move around the app (tabs, Settings, Import): they wait for a text box and a dialog, not for an editor.
// `keyOnly` ones are not offered to a remote or a macro: they are a second key for an action listed above them, or only move around.
const HOTKEY_ACTIONS = [
  { id: 'toggle-listening', group: 'live', label: 'Start/Stop Listening', run: () => { if (listenGate()) document.getElementById('listen-btn')?.click(); }, default: 'cmd+l' },
  { id: 'find-verse',       group: 'live', label: 'Find a verse',         run: () => { const el = document.getElementById('scripture-search-input'); el?.focus(); el?.select(); }, default: '/' },
  { id: 'range-next',       group: 'live', label: 'Next',                 btnId: 'range-next-btn',        default: 'cmd+arrowright' },
  { id: 'range-prev',       group: 'live', label: 'Previous',             btnId: 'verse-prev-btn',        default: 'cmd+arrowleft' },
  { id: 'range-end',        group: 'live', label: 'End Range',            run: () => endRange(),         default: '' },
  { id: 'clear-bible',      group: 'live', label: 'Clear Bible',          btnId: 'clear-bible-layer-btn', default: 'cmd+k' },
  { id: 'clear-slide',      group: 'live', label: 'Clear Slide',          btnId: 'clear-slide-layer-btn', default: 'f2' },
  { id: 'clear-media',      group: 'live', label: 'Clear Media',          btnId: 'clear-media-layer-btn', default: 'f3' },
  { id: 'clear-timer',      group: 'live', label: 'Clear Timer',          btnId: 'clear-timer-layer-btn', default: 'f4' },
  { id: 'clear-alert',      group: 'live', label: 'Clear Alert',          run: clearAlert,               default: 'f6' },
  { id: 'clear-all',        group: 'live', label: 'Clear All',            btnId: 'clear-all-layers-btn',  default: 'f1' },
  { id: 'clear-all-also',   group: 'live', label: 'Clear All (second key)', btnId: 'clear-all-layers-btn', default: 'cmd+shift+k', keyOnly: true },
  { id: 'screens-audience', group: 'live', label: 'Audience Screens On/Off', run: () => toggleScreens('audience'), default: 'cmd+1' },
  { id: 'screens-stage',    group: 'live', label: 'Stage Screens On/Off',    run: () => toggleScreens('stage'),    default: 'cmd+2' },
  { id: 'view-bible',  group: 'around', label: 'Bible',         btnId: 'bible-btn',   default: `${TAB_MOD}+1`, nav: true, keyOnly: true },
  { id: 'view-slides', group: 'around', label: 'Slides',        btnId: 'slides-btn',  default: `${TAB_MOD}+2`, nav: true, keyOnly: true },
  { id: 'view-timer',  group: 'around', label: 'Timer',         btnId: 'timer-btn',   default: `${TAB_MOD}+3`, nav: true, keyOnly: true },
  { id: 'view-songs',  group: 'around', label: 'Songs',         btnId: 'songs-btn',   default: `${TAB_MOD}+4`, nav: true, keyOnly: true },
  { id: 'view-media',  group: 'around', label: 'Media',         btnId: 'media-btn',   default: `${TAB_MOD}+5`, nav: true, keyOnly: true },
  { id: 'view-studio', group: 'around', label: 'Theme Studio',  btnId: 'looks-btn',   default: `${TAB_MOD}+6`, nav: true, keyOnly: true },
  { id: 'moods',       group: 'around', label: 'Moods',             run: () => window.KairoShow?.openMoods({}), default: 'cmd+shift+1', nav: true, keyOnly: true },
  { id: 'screens-configure', group: 'around', label: 'Outputs', run: () => openOutputsSettings(), default: 'cmd+shift+alt+1', nav: true, keyOnly: true },
  { id: 'new-slides',  group: 'editing', label: 'New slides',   run: () => newSlidesDeck(), default: 'cmd+n', nav: true, keyOnly: true },
  { id: 'import',      group: 'editing', label: 'Import',       run: () => window.KairoImport?.open(), default: 'cmd+shift+i', nav: true, keyOnly: true },
  { id: 'import-also', group: 'editing', label: 'Import (second key)', run: () => window.KairoImport?.open(), default: 'cmd+o', nav: true, keyOnly: true },
];

// OSC remote (kairo-server osc.rs sends {type:'remote', action}): the hotkey
// actions plus a few only a remote needs — slide stepping and explicit
// start/stop, so a button can't toggle listening the wrong way.
const REMOTE_ACTIONS = [
  ...HOTKEY_ACTIONS.filter(a => a.id !== 'find-verse' && !a.keyOnly),
  { id: 'listen-start', label: 'Start Listening', run: () => { if (!isListening) document.getElementById('listen-btn')?.click(); } },
  { id: 'listen-stop',  label: 'Stop Listening',  run: () => { if (isListening) document.getElementById('listen-btn')?.click(); } },
  // The old "put back what was up" action: remotes and macros saved with it still do that (the server's /api/output/back).
  { id: 'output-back',  label: 'Put back what was up (old action)', run: () => { fetch(`${SERVER}/api/output/back`, { method: 'POST' }).catch(() => {}); } },
  { id: 'slide-next',   label: 'Next slide',      run: () => window.KairoService?.advanceLiveSlide?.(1, { direct: true }) },
  { id: 'slide-prev',   label: 'Previous slide',  run: () => window.KairoService?.advanceLiveSlide?.(-1, { direct: true }) },
  // The order of service: the segment after the live one starts (with its cue and lights); at the last one, the service finishes.
  { id: 'segment-next', label: 'Order of service: next part', run: async () => {
      const r = await window.KairoService?.planNext?.();
      if (r && !r.ok) window.kairoProblem?.(r.error || 'The next part did not start.', 'segment-next');
      else window.kairoProblemCleared?.('segment-next');
    } },
  { id: 'audio-play',     label: 'Audio: play',            run: () => window.KairoAudioLane?.play() },
  { id: 'audio-pause',    label: 'Audio: pause',           run: () => window.KairoAudioLane?.pause() },
  { id: 'audio-stop',     label: 'Audio: stop',            run: () => window.KairoAudioLane?.stop({ fade: false }) },
  { id: 'audio-next',     label: 'Audio: next track',      run: () => window.KairoAudioLane?.next() },
  { id: 'audio-prev',     label: 'Audio: previous track',  run: () => window.KairoAudioLane?.prev() },
  { id: 'overlays-off',    label: 'Overlays: turn all off', run: () => { fetch(`${SERVER}/api/overlays/clear`, { method: 'POST' }).catch(() => {}); } },   // problems.js reports a failed one
  { id: 'audio-fade-out', label: 'Audio: fade out and stop', run: () => window.KairoAudioLane?.fadeOut() },
  // Director mode (video_director.js). Each does nothing unless Director mode is on.
  { id: 'director-send',          label: 'Director: Send Preview to the screen', run: () => directorDo('send') },
  { id: 'director-fade-to-black', label: 'Director: Fade to black',              run: () => directorDo('fadeToBlack') },
  { id: 'director-undo',          label: 'Director: Undo',                       run: () => directorDo('undo') },
  { id: 'stream-start',           label: 'Streaming: start',                   run: () => window.KairoStreaming?.start() },
  { id: 'stream-stop',            label: 'Streaming: stop',                      run: () => window.KairoStreaming?.stop(false) },
  { id: 'report-problem',          label: 'Help: report a problem',               run: () => window.KairoReport?.open() },
  { id: 'record-start',           label: 'Recording: start',                     run: () => window.KairoStreaming?.startRecording() },
  { id: 'record-stop',            label: 'Recording: stop',                      run: () => window.KairoStreaming?.stopRecording(false) },
  { id: 'auto-send-on',           label: 'Auto-send verses: on',                 run: () => setAutoSend(true) },
  { id: 'auto-send-off',          label: 'Auto-send verses: off',                run: () => setAutoSend(false) },
  ...Array.from({ length: 9 }, (_, i) => ({ id: `director-layout-${i + 1}`, label: `Director: Look ${i + 1} to Preview`, run: () => directorDo('loadLayout', i + 1) })),
  ...Array.from({ length: 9 }, (_, i) => ({ id: `director-input-${i + 1}`,  label: `Director: Input ${i + 1} to the screen`, run: () => directorDo('sendInput', i + 1) })),
  // Lighting (lighting.js): scene N in Settings → Lighting, in the order listed there.
  ...Array.from({ length: 9 }, (_, i) => ({ id: `light-${i + 1}`, get label() { const n = window.KairoLighting?.sceneNameAt?.(i + 1); return n ? `Lights: ${n}` : `Lights: scene ${i + 1}`; }, run: () => window.KairoLighting?.callNumber(i + 1) })),
  // Show (show_studio.js): moment N in the Show grid, its layers and its lights look together.
  ...Array.from({ length: 9 }, (_, i) => ({ id: `column-${i + 1}`, label: `Show: moment ${i + 1}`, run: () => window.KairoShow?.fireAt(i + 1) })),
  { id: 'blackout-on',  label: 'Lights: blackout',      run: () => window.KairoLighting?.blackout(true) },
  { id: 'blackout-off', label: 'Lights: back on',       run: () => window.KairoLighting?.blackout(false) },
  ...Array.from({ length: 9 }, (_, i) => ({ id: `macro-${i + 1}`,           label: `Run macro ${i + 1}`,                    run: () => window.KairoMacros?.runIndex(i + 1) })),
];
function directorDo(fn, ...args) {
  const d = window.KairoVideoDirector;
  // A Director action from a macro, a control surface or a menu while Director mode is off does
  // nothing: say so, instead of a macro silently skipping its camera cut.
  if (!d || !isDirectorOn()) { window.kairoProblem?.('That needs Director mode, which is off.', 'director-off'); return false; }
  if (typeof d[fn] === 'function') return d[fn](...args);
  return false;
}
function setAutoSend(on) {
  settings.autoSend = !!on;
  saveSettingsPatch({ autoSend: settings.autoSend });
  const box = document.getElementById('auto-send-settings'); if (box) box.checked = settings.autoSend;
  if (typeof updateAutoDeployBadge === 'function') updateAutoDeployBadge();
}

function runRemoteAction(id) {
  // A cue called by its name: OSC /kairo/cue/<name> or a macro step; the Screens tab says which cues exist.
  if (typeof id === 'string' && id.startsWith('cue-')) { window.KairoShow?.fireByName(id.slice(4)); return; }
  const action = REMOTE_ACTIONS.find(a => a.id === id);
  if (!action) return;
  if (action.run) action.run();
  else document.getElementById(action.btnId)?.click();
}
window.runRemoteAction = runRemoteAction;

function hotkeyFor(actionId) {
  const action = HOTKEY_ACTIONS.find(a => a.id === actionId);
  const stored = settings.hotkeys?.[actionId];
  return stored !== undefined ? stored : (action?.default || '');
}

// Combos are written and compared by shortcuts_logic.js: "cmd" is ⌘ on a Mac and Ctrl on Windows, so one default serves both and
// capture and lookup can never disagree on formatting.
const ON_MAC = window.KairoShortcuts.isMac();
const comboFromEvent = (e) => window.KairoShortcuts.comboFromEvent(e, ON_MAC);

let capturingHotkeyId = null;

const keycapsHtml = (combo) => window.KairoShortcuts.keycaps(combo, ON_MAC).map(k => `<kbd>${escapeHtml(k)}</kbd>`).join('');

// The page's own text and tooltips are written with the Mac's ⌘⇧⌥; off a Mac they are rewritten once as Ctrl, Shift and Alt.
if (!ON_MAC) {
  const rewrite = (text) => window.KairoShortcuts.pcText(text);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (/[⌃⌥⇧⌘]/.test(n.nodeValue) && !/^(SCRIPT|STYLE)$/.test(n.parentNode.nodeName) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  texts.forEach(n => { n.nodeValue = rewrite(n.nodeValue); });
  document.querySelectorAll('[title],[aria-label],[placeholder]').forEach(el => {
    ['title', 'aria-label', 'placeholder'].forEach(a => {
      const v = el.getAttribute(a);
      if (v && /[⌃⌥⇧⌘]/.test(v)) el.setAttribute(a, rewrite(v));
    });
  });
}

// Every shortcut, in three titled groups: Live, Moving around, Editing. A row is the action's name and its keys as keycaps; the
// ones that can be changed also have Change / Clear, the keys where the eye looks for them (2026-10-12). The fixed ones are
// the keys the app and its menus handle themselves (shortcuts_logic.js FIXED).
function renderHotkeysList() {
  const host = document.getElementById('hotkeys-list');
  if (!host) return;
  host.innerHTML = '';
  const K = window.KairoShortcuts;
  K.GROUPS.forEach(([group, title]) => {
    const list = document.createElement('div');
    list.className = 'dl-list hotkeys-list';
    HOTKEY_ACTIONS.filter(a => a.group === group).forEach(action => {
      const combo = hotkeyFor(action.id);
      const row = document.createElement('div');
      row.className = 'dl-row';
      const keys = combo ? keycapsHtml(combo) : '<span class="hotkey-unset">Not set</span>';
      row.innerHTML = `<span class="dl-name">${escapeHtml(action.label)}</span><span class="hotkey-keys">${keys}</span>`;
      const changeBtn = document.createElement('button');
      changeBtn.className = 'modal-btn secondary dl-btn';
      changeBtn.textContent = combo ? 'Change' : 'Set';
      changeBtn.addEventListener('click', () => startHotkeyCapture(action.id, changeBtn));
      row.appendChild(changeBtn);
      const clearBtn = document.createElement('button');
      clearBtn.className = 'modal-btn secondary dl-btn';
      clearBtn.textContent = 'Clear';
      clearBtn.style.visibility = combo ? '' : 'hidden'; // keeps the columns lined up
      clearBtn.addEventListener('click', () => saveHotkey(action.id, ''));
      row.appendChild(clearBtn);
      list.appendChild(row);
    });
    K.FIXED.filter(f => f.group === group).forEach(f => {
      const row = document.createElement('div');
      row.className = 'dl-row';
      const keys = f.keys.map(keycapsHtml).join('<span class="hotkey-or">or</span>');
      row.innerHTML = `<span class="dl-name">${escapeHtml(f.label)}</span><span class="hotkey-keys">${keys}</span>` +
        // The buttons a changeable row has, unseen, so the keys line up with theirs.
        '<span class="hotkey-gap" aria-hidden="true"><span class="modal-btn secondary dl-btn">Change</span><span class="modal-btn secondary dl-btn">Clear</span></span>';
      list.appendChild(row);
    });
    const section = document.createElement('div');
    section.className = 'settings-section';
    section.dataset.unnumbered = '';   // a list, not steps (settings_layout.js)
    section.innerHTML = `<div class="settings-section-label">${escapeHtml(title)}</div>`;
    section.appendChild(list);
    host.appendChild(section);
  });
}

function startHotkeyCapture(actionId, btn) {
  if (capturingHotkeyId) return; // one capture at a time
  capturingHotkeyId = actionId;
  const original = btn.textContent;
  btn.textContent = 'Press keys… (Esc cancels)';
  const onKey = (e) => {
    e.preventDefault(); e.stopPropagation();
    if (e.key === 'Escape') { finish(); return; }
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return; // a bare modifier isn't a combo yet
    saveHotkey(actionId, comboFromEvent(e));
    finish();
  };
  function finish() {
    document.removeEventListener('keydown', onKey, true);
    capturingHotkeyId = null;
    renderHotkeysList();
  }
  // Captured on the way down (capture:true), ahead of anything else on
  // the page, so recording a shortcut never also fires whatever it's
  // about to be bound to.
  document.addEventListener('keydown', onKey, true);
}

async function saveHotkey(actionId, combo) {
  settings.hotkeys = { ...(settings.hotkeys || {}), [actionId]: combo };
  await saveSettingsPatch({ hotkeys: settings.hotkeys });
  renderHotkeysList();
}

// One guard for every bare live shortcut: none fires while a text field has focus or a dialog is open (a modal, the search box, a
// workspace drawn over the main window), so typing "→" or "k" in a box never moves or clears what is on screen. Keys with ⌘, Ctrl
// or Alt, and F1–F12, cannot type text and always run (see the dispatcher). Escape is not a live key; the box in front handles
// it. Each editor's own keys (Theme Studio, the slide editor, Screens) are theirs.
function liveKeysBlocked(target) {
  const t = target || document.activeElement;
  if (t && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable)) return true;
  if (document.querySelector('.modal:not(.hidden), .ls-overlay, .gs-overlay:not([hidden])')) return true;
  return !!(window.KairoShow?.isOpen?.() || window.KairoThemeStudio?.isOpen?.() || window.KairoItemStyleEditor?.isOpen?.());
}
// The keys that only move around the app wait for a text box and a dialog, but not for an editor drawn over the window:
// Control+3 leaves Theme Studio or Screens, as its tab button does.
function navKeysBlocked(target) {
  const t = target || document.activeElement;
  return !!(t && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable)) || !!document.querySelector('.modal:not(.hidden), .gs-overlay:not([hidden])');
}

// Global dispatcher. Gets out of the way entirely while a new combo is being recorded — startHotkeyCapture's own
// capture-phase listener already claims the keydown first in that case, but the guard here is cheap insurance against ever
// double-firing on the same keystroke.
document.addEventListener('keydown', (e) => {
  if (capturingHotkeyId) return;
  const combo = comboFromEvent(e);
  if (!combo) return;
  const action = HOTKEY_ACTIONS.find(a => window.KairoShortcuts.canonical(hotkeyFor(a.id), ON_MAC) === combo);
  if (!action || (window.KairoShortcuts.isBare(e) && (action.nav ? navKeysBlocked(e.target) : liveKeysBlocked(e.target)))) return;
  // ⌘→ in a text box moves the caret; it must not also step the live verse.
  if (window.KairoShortcuts.blockedWhileTyping(e, e.target, ON_MAC)) return;
  // Director mode has its own digit keys (Alt+1…9 load a layout), so while it is on the tab keys are its.
  if (action.id.startsWith('view-') && typeof isDirectorOn === 'function' && isDirectorOn()) return;
  e.preventDefault();
  // A held key steps once, not through the whole range.
  if (e.repeat && (action.id === 'range-next' || action.id === 'range-prev')) return;
  if (action.run) action.run();
  else document.getElementById(action.btnId)?.click();
});

renderHotkeysList();

// ═══════════════════════════════════════════════════════════════════════════
// TRIGGERS — dispatch into the Timer tab (the server's Triggers (kairo-server library.rs), service.js)
//   The actual UI lives in service.js as a top-bar tab (segment cards,
//   see showTimerLibrary/onTimerAction) — this just forwards the two
//   built-in trigger types' broadcasts there, same bridge pattern as
//   'media-status'/'media-folder-changed' above.
// ═══════════════════════════════════════════════════════════════════════════
registerActionHandler('stage-timer',   (msg) => window.KairoService?.onTimerAction?.(msg));
registerActionHandler('clock-message', (msg) => window.KairoService?.onClockAction?.(msg));
// An assistant sending a slide of the open playlist (mcp_live.rs show_playlist_item): the same as pressing it, so in
// Video director mode it waits in Preview like any click.
registerActionHandler('assistant-send-item', (msg) => {
  const svc = window.KairoService;
  const p = msg.payload || {};
  if (!svc || p.playlistId !== svc.activePlaylistId) return;
  const item = svc.service?.items?.find(i => i.id === p.itemId);
  if (!item || !svc.slidesFor(item)[p.slide]) { window.kairoProblem?.('An assistant asked for a slide this playlist doesn’t have.', 'assistant-send'); return; }
  svc.sendSlide(item, p.slide);
});

// Boot-time wiring that reaches into the outputs code (outputLayerMap, ndiOutputs, refreshDisplayStatus, ...)
// lives here, not in app.js: those are defined in app_outputs.js, which loads after app.js.

// ── Native NDI bridge ────────────────────────────────────────────────────
// Whenever the words on screen change (noteWordsOnScreen, app_preview.js), push them to the native Rust NDI
// sender so the broadcast frame stays in sync.
(function wireNdiBridge() {
  const tauriInvoke = window.__TAURI__?.core?.invoke || window.__TAURI__?.invoke;
  // Output Looks — Media/Timer layer parity for these two native, non-
  // webview senders (see ndi.rs/syphon.rs's own render_frame). pushMedia is
  // called directly from renderMediaPreview (app_preview.js) (the one authoritative
  // call site whenever the media layer changes). pushTimer is called from
  // service.js's onTimerAction — a separate script/closure with no direct
  // access to tauriInvoke/outputLayerMap — via this exposed hook, the one
  // place this module needs to be called INTO rather than calling out,
  // unlike every other service.js/app.js interaction (which flows through
  // window.KairoService in the opposite direction). Both start as no-ops so
  // a call before this IIFE runs (or when Tauri isn't available at all)
  // never throws.
  // Output Looks: multiple independent named instances per kind now, not
  // one fixed sender each (owner: "you should be able to create multiple
  // Syphon or NDI outputs" — see ndiOutputs()/syphonOutputs()/
  // renderNativeOutputs() above). Last-known value of each layer lets
  // pushToOne catch a freshly-started output up immediately, and lets
  // pushMedia/pushTimer skip a disabled instance without losing track of
  // what to send once it's re-enabled.
  window.KairoNativeOutputs = { pushMedia() {}, pushTimer() {}, pushWords() {}, pushToOne() {}, refresh() {} };
  if (!tauriInvoke) return;
  let lastVerse = '', lastRef = '', lastIsBible = false, lastMediaDataUri = null, lastTimerText = '';
  // The senders that draw the words themselves: NDI and Syphon/Spout, and DeckLink where output
  // windows can't be captured (Windows), which would otherwise play black (decklink.rs).
  const kinds = ['ndi', 'syphon'];
  tauriInvoke('output_capture_supported').then((ok) => { if (!ok) { kinds.push('decklink'); window.KairoNativeOutputs.refresh(); } }).catch(kairoLogFailure('capture-support-failed'));
  function enabledNativeOutputs(kind) {
    return nativeOutputsOf(kind).filter(o => o.enabled);
  }
  const mediaB64 = () => {
    const m = typeof lastMediaDataUri === 'string' && /^data:image\/\w+;base64,(.*)$/.exec(lastMediaDataUri);
    return m ? m[1] : null;
  };
  // Every sender is sent everything; each keeps its output's Output Control switches
  // (`<kind>_layers`, native_layers.rs) and leaves out what is switched off when it draws.
  window.KairoNativeOutputs.pushMedia = function pushMedia(dataUri) {
    // `dataUri`: a `data:image/…;base64,…` string, or falsy to clear. Anything
    // else (a video src, a plain http(s)/blob URL) clears: these senders draw pictures only.
    lastMediaDataUri = typeof dataUri === 'string' && /^data:image\/\w+;base64,/.test(dataUri) ? dataUri : null;
    for (const kind of kinds) {
      for (const o of enabledNativeOutputs(kind)) tauriInvoke(`${kind}_update_media`, { id: o.id, imageBase64: mediaB64() }).catch(kairoLogFailure('native-push-failed', { kind, id: o.id, what: 'media' }));
    }
  };
  window.KairoNativeOutputs.pushTimer = function pushTimer(text) {
    lastTimerText = text || '';
    for (const kind of kinds) {
      for (const o of enabledNativeOutputs(kind)) tauriInvoke(`${kind}_update_timer`, { id: o.id, text: lastTimerText }).catch(kairoLogFailure('native-push-failed', { kind, id: o.id, what: 'timer' }));
    }
  };
  window.KairoNativeOutputs.pushToOne = function pushToOne(kind, id) {
    if (!kinds.includes(kind)) return; // DeckLink plays captured frames where windows can be captured
    const want = outputLayerMap(sentSettings())[id] || {};
    const layers = { bible: want.bible !== false, slide: want.slide !== false, media: want.media !== false, timer: want.timer !== false };
    tauriInvoke(`${kind}_layers`, { id, layers }).catch(kairoLogFailure('native-push-failed', { kind, id, what: 'layers' }));
    tauriInvoke(`${kind}_update`, { id, verse: lastVerse, reference: lastRef, bible: lastIsBible }).catch(kairoLogFailure('native-push-failed', { kind, id, what: 'words' }));
    tauriInvoke(`${kind}_update_media`, { id, imageBase64: mediaB64() }).catch(kairoLogFailure('native-push-failed', { kind, id, what: 'media' }));
    tauriInvoke(`${kind}_update_timer`, { id, text: lastTimerText }).catch(kairoLogFailure('native-push-failed', { kind, id, what: 'timer' }));
  };
  // A switch changed in Output Control: every running native output catches up (app_outputs.js applyOutputLayers).
  window.KairoNativeOutputs.refresh = function refresh() {
    for (const kind of kinds) for (const o of enabledNativeOutputs(kind)) window.KairoNativeOutputs.pushToOne(kind, o.id);
  };
  let lastSent = '';
  // The words now on screen (noteWordsOnScreen, app_preview.js); an unchanged set is not sent again.
  window.KairoNativeOutputs.pushWords = function pushWords(text, reference, bible) {
    const verse = (text || '').trim();
    const ref   = (reference || '').trim();
    const isBible = !!verse && !!bible;
    const sig   = verse ? (ref + '' + verse + (isBible ? 'b' : '')) : '';
    if (sig === lastSent) return;
    lastSent = sig;
    lastVerse = verse;
    lastRef   = verse ? ref : '';
    lastIsBible = isBible;
    // Each output's _update is a no-op if that specific instance isn't running.
    for (const kind of kinds) {
      for (const o of enabledNativeOutputs(kind)) {
        tauriInvoke(`${kind}_update`, { id: o.id, verse: lastVerse, reference: lastRef, bible: lastIsBible }).catch(kairoLogFailure('native-push-failed', { kind, id: o.id, what: 'words' }));
      }
    }
  };
})();

// ── External Display: picking a monitor in the Physical Screen select
// (buildScreenSelect) is the real action; the header toggle (see
// buildOutputRowToggle's 'display' case) is just a convenience mirror of
// that same assign/None choice, not a separate control. This IIFE just
// keeps the header status + the dropdown's own option list
// live while Settings is open: header status reports whether a physical
// external display is actually plugged in right now (not window-open
// state — you can have a window open on your own laptop screen with
// nothing external connected at all). Reuses the same list_monitors Tauri
// command refreshDisplayStatus() already calls (real OS-level monitor
// enumeration, not the Window Management API WebKit doesn't support).
(function wireExternalDisplayStatus() {
  let autoResumeDone = false;

  // Shares refreshDisplayStatus()'s own list_monitors call (and its
  // cachedScreens result) rather than making a second, separate one here.
  async function refresh() {
    // Auto-reopen whatever monitor was previously selected, once, the
    // first time this runs after launch — a picker that only opens a
    // window on its OWN change event means every app restart (or a
    // display-server crash mid-dev-session, which happened repeatedly
    // while debugging this exact feature) silently loses the output
    // window with no way back short of manually re-touching the
    // dropdown, even though the assignment itself was never lost.
    // Matches how every other presentation app restores its output on
    // launch instead of requiring the operator to re-pick it.
    //
    // Gated on settingsLoaded, not just "has refresh() run yet" — this
    // IIFE's own refresh() call below fires SYNCHRONOUSLY at script load,
    // well before loadSettings() (which only runs inside ws.onopen, after
    // auth + the WebSocket connects) has populated `settings` at all. The
    // old code marked itself "done" on that very first, always-empty
    // attempt — outputScreenMap()[PRIMARY_DISPLAY] read from settings={},
    // so primaryScreen was always undefined, the real auto-reopen never
    // fired, and the one-shot flag then permanently blocked every later
    // retry (including the 3s poll below, by which point settings HAD
    // loaded) — the exact real incident: "I have to reset the output
    // every time [the app restarts]." Now the attempt itself is what gets
    // consumed, not just the opportunity to try.
    if (!autoResumeDone && settingsLoaded) {
      autoResumeDone = true;
      const primaryScreen = outputScreenMap()[PRIMARY_DISPLAY];
      if (primaryScreen && typeof openDisplayOutput === 'function') {
        openDisplayOutput({ id: PRIMARY_DISPLAY, name: PRIMARY_DISPLAY });
      }
      extraDisplays().forEach(d => {
        if (outputScreenMap()[d.id] && typeof openDisplayOutput === 'function') {
          openDisplayOutput(d);
        }
      });
    }
    await refreshDisplayStatus();
    if (settingsLoaded && autoResumeDone && typeof reconcileDisplayWindows === 'function') reconcileDisplayWindows().catch(kairoLogFailure('display-reconcile-failed'));
    // The open detail panel's dot, text and screen list — updated in place,
    // never rebuilt under the operator (see refreshDisplayDetailInPlace).
    refreshDisplayDetailInPlace();
  }
  refresh();
  // Real incident this fixes: a display plugged in AFTER the app was
  // already running never got picked up, because nothing re-queried
  // list_monitors once the settings panel's initial render had already
  // happened. Polling here keeps both this status line and the dropdown's
  // option list genuinely live while Settings is open.
  // One at a time: a slow display listing (Windows) must not stack up checks that open and
  // close output windows over each other.
  let refreshing = false;
  setInterval(async () => {
    if (refreshing) return;
    refreshing = true;
    try { await refresh(); } catch (e) { console.warn('[KAIRO] display check failed:', e?.message || e); } finally { refreshing = false; }
  }, 3000);
})();

// ── Startup bootstrap ───────────────────────────────────────────────────────
// Runs behind the branded #bootstrap-overlay before the operator touches the
// app: requests microphone permission up front (so the OS prompt appears at
// launch, not mid-service when they hit Start).
// Nothing is downloaded here: an offline model that is missing is offered, with its progress,
// above the transcript (settings_language.js renderListenOffer), and the server loads an installed one
// itself at launch (offline.rs prepare_at_launch).
// Always resolves (and always removes the overlay) so a slow/failed step can
// never trap the operator on the loading screen.
//
// This briefly went through a "remove the overlay, it's redundant with the
// native splash.html window" pass — wrong call, corrected right after. Owner:
// "I wanted to retain the full large one with the brand mark and logo." The
// native window (since removed entirely, see src-tauri/src/lib.rs) was a
// small 440x300 fixed-size window, not this large full-page treatment — they
// were never really the same screen. This overlay is the app's one splash now.
// The slow part of the first visit to a tab, done behind the splash. The first text box to take the cursor starts the
// system's spelling service, and the page stands still until that answers: 0.4 to 0.9 s on the first press of Songs.
// Slides draws its whole running order the first time, and Songs its whole list.
function warmUp() {
  const box = document.createElement('input');
  box.setAttribute('aria-hidden', 'true');
  box.style.cssText = 'position:fixed;top:0;left:0;width:1px;opacity:0;pointer-events:none';
  document.body.append(box);
  box.focus();
  setTimeout(() => box.remove(), 200);
  setTimeout(() => { window.renderStack?.(); window.renderHymnList?.(''); }, 400);
}

async function bootstrapStartup() {
  const overlay = document.getElementById('bootstrap-overlay');
  const startedAt = Date.now();
  const finish = () => {
    if (overlay) { overlay.classList.add('done'); setTimeout(() => overlay.remove(), 500); }
    // How long the splash stayed up, so a slow start can be read from the log.
    window.kairoLog?.('startup-splash', { ms: Date.now() - startedAt });
  };
  // Hard safety valve — never keep the overlay up longer than 90s.
  const safety = setTimeout(finish, 90000);
  // Minimum time the brand lockup stays on screen. Without this the overlay
  // could disappear well under a second after launch (mic permission already
  // granted, nothing else to wait for) — too fast to
  // actually register the brand mark/wordmark that's the whole point of this
  // screen. Real startup work below still happens at its own pace; this only
  // holds the screen on a little longer, never makes it wait longer than it
  // already would. Owner: "lets keep the delay to 5s" (down from 8.5s).
  const MIN_DISPLAY_MS = 5000;

  try {
    // A permission prompt nobody answers leaves this pending for good: the splash waits for it no longer than its
    // own minimum, and the mic is let go whenever the answer does come.
    const mic = navigator.mediaDevices.getUserMedia({ audio: true })
      .then(s => s.getTracks().forEach(t => t.stop()))
      .catch(() => { /* denied or unavailable — app still works; user can grant later */ });
    // The window opens before the Bible has loaded, and the server answers this once it has (lib.rs once_loaded).
    const loaded = fetch(`${SERVER}/api/settings`).catch(() => { /* the connection notice says it when the server is gone */ });
    await Promise.all([loaded, Promise.race([mic, new Promise(r => setTimeout(r, MIN_DISPLAY_MS))])]);
    warmUp();

    const elapsed = Date.now() - startedAt;
    if (elapsed < MIN_DISPLAY_MS) await new Promise(r => setTimeout(r, MIN_DISPLAY_MS - elapsed));
  } finally {
    clearTimeout(safety);
    finish();
  }
}

// Init — load the auth token from Tauri FIRST so all subsequent fetch / WS
// traffic carries the bearer header. Static assets and /health are exempt on
// the server side, so the page itself loads even before this resolves — but
// bootstrapStartup() and connectWS() both call authenticated endpoints, so
// they must genuinely wait rather than just being kicked off alongside it
// (that gap was the actual bug: bootstrapStartup() used to fire in parallel,
// so its own settings fetch silently 401'd on a cold Tauri launch before the
// IPC round-trip finished, and if the token never arrived at all, every
// later action — including "Start Listening" — kept failing all session).
// A scroll over a number box that has the cursor changes its number, a step a tick: on Windows that quietly lowered a
// live font size as the operator scrolled the panel on the way out (18 Dec 2026). The box lets go instead, and the
// scroll moves the panel. One guard for every number box in the window.
document.addEventListener('wheel', (e) => {
  const t = e.target;
  if (t instanceof HTMLInputElement && t.type === 'number' && t === document.activeElement) t.blur();
}, { capture: true, passive: true });
renderLooksList();
wireRangeSliders();
(async () => {
  await loadAuthToken();
  if (await window.KairoKept.sync() === 'reload') { location.reload(); return; }   // this page had older themes and view settings than the file
  connectWS();
  bootstrapStartup();
  // Tell Rust it's safe to reveal the main window now — our CSS is applied
  // and there's a real frame painted behind it. Rust used to show the window
  // right after dispatching navigate(), which raced the new page's own load
  // and could flash WebKit's default white background before this script (and
  // our dark styles) ever ran.
  //
  // This used to wait on a double requestAnimationFrame instead of the
  // setTimeout below — reads as more "correct" (wait for an actual paint,
  // not just a fixed delay), but it deadlocked every single launch: the
  // window is created with `visible: false`, and WebKit never runs a
  // compositing/paint pass for a surface that was never made visible — so
  // rAF's callback had nothing to synchronize against and simply never
  // fired. Confirmed via a boot trace: execution reached this exact point
  // every time, then nothing — the app only ever appeared via Rust's 12s
  // "frontend never signalled ready" fallback. A short timer doesn't depend
  // on compositing/visibility at all, so it can't deadlock the same way;
  // ~50ms is plenty for the DOM/CSSOM to settle after bootstrapStartup()
  // returns. No-ops harmlessly outside Tauri (plain-browser dev).
  setTimeout(() => {
    const inv = window.__TAURI__?.core?.invoke || window.__TAURI__?.invoke;
    inv?.('signal_main_ready').catch(kairoLogFailure('signal-ready-failed'));   // Rust shows the window after 12 s anyway
  }, 50);
})();


// ── Audio lane strip (the small player under the Monitor; see audio_lane.js) ──
(function wireAudioLaneStrip() {
  const lane = window.KairoAudioLane;
  const strip = document.getElementById('audio-lane-strip');
  if (!lane || !strip) return;
  const $ = (id) => document.getElementById(id);
  const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  lane.onChange((st) => {
    strip.classList.toggle('hidden', !st.loaded);
    $('al-title').textContent = st.track + (st.ducked ? ' (lowered)' : '');
    $('al-play').innerHTML = st.playing ? '&#9208;' : '&#9654;';
    $('al-time').textContent = `${fmt(st.time)} / ${fmt(st.duration)}`;
    const v = $('al-volume'); if (v && document.activeElement !== v) v.value = String(st.volume);
  });
  $('al-play').addEventListener('click', () => lane.toggle());
  $('al-prev').addEventListener('click', () => lane.prev());
  $('al-next').addEventListener('click', () => lane.next());
  $('al-fade').addEventListener('click', () => lane.fadeOut());
  $('al-volume').addEventListener('input', (e) => lane.setVolume(Number(e.target.value)));
  lane.init();
})();
