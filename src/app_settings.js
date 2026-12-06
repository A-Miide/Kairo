'use strict';

// ── Range slider fill ─────────────────────────────────────────────────────
// Native `accent-color` alone only paints the FILLED portion + thumb of a
// <input type="range"> — the unfilled remainder stays the OS/browser's own
// light-gray default regardless, which read as unstyled/default against
// this app's fully dark UI (owner feedback, live). The CSS track gradient
// (::-webkit-slider-runnable-track in styles.css) needs a --progress custom
// property to know where the fill/unfilled split falls; this keeps it in
// sync on load, on every drag and on every value set from code. Covers every
// <input type="range"> in the document (svc-scale, media-seek/volume, Theme
// Studio's transition speed/intensity sliders) — one wiring point rather
// than one per slider.
function wireRangeSliders() {
  const setProgress = (el) => {
    const min = parseFloat(el.min) || 0;
    const max = parseFloat(el.max) || 100;
    const val = parseFloat(el.value) || 0;
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    el.style.setProperty('--progress', Math.max(0, Math.min(100, pct)) + '%');
  };
  const isRange = (el) => el instanceof HTMLInputElement && el.type === 'range';
  // Drags: one listener for the whole document, so sliders built after
  // startup (every Theme Studio makeSlider) are covered too — per-slider
  // listeners only ever reached the ones already in the page.
  document.addEventListener('input', (e) => { if (isRange(e.target)) setProgress(e.target); }, true);
  // Values set from code fire no 'input' event: the seek bar during
  // playback, the transition speed read back from settings, a panel filled
  // in for the selected theme, a slider built with its value. Each of those
  // left the fill where it was (a 0% slider drawn half full), so the fill
  // follows the value property itself rather than each place remembering.
  const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  Object.defineProperty(HTMLInputElement.prototype, 'value', {
    ...value,
    set(v) { value.set.call(this, v); if (isRange(this)) setProgress(this); },
  });
  document.querySelectorAll('input[type="range"]').forEach(setProgress);
}

// ── Custom Select Dropdowns ───────────────────────────────────────────────
// Replaces native <select> elements with a fully styled custom component.
// Usage: call initCustomSelects() after DOM is ready.
function buildCustomSelect(nativeSelect) {
  if (!nativeSelect || nativeSelect.dataset.customized) return;
  // A hidden select only holds a value for code; it is never drawn.
  if (nativeSelect.hidden || nativeSelect.classList.contains('hidden-el') || nativeSelect.getAttribute('aria-hidden') === 'true') return;
  nativeSelect.dataset.customized = '1';
  nativeSelect.style.display = 'none';
  // A select with its own small style (the toolbar's translation, the media folder) keeps it: its classes go on the
  // button. Form selects (no class, .setting-input, .ts-select) take the standard field.
  const own = nativeSelect.className.trim();
  const compact = !!own && !nativeSelect.classList.contains('setting-input') && !nativeSelect.classList.contains('ts-select');
  const triggerClass = () => 'cs-select-trigger ' + (compact ? 'cs-compact ' + nativeSelect.className : 'setting-input');

  const wrapper = document.createElement('div');
  wrapper.className = 'cs-select-wrapper' + (compact ? ' cs-compact-wrap' : '');

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = triggerClass();
  if (nativeSelect.title) trigger.title = nativeSelect.title;
  const label = nativeSelect.getAttribute('aria-label');
  if (label) trigger.setAttribute('aria-label', label);

  const triggerLabel = document.createElement('span');
  triggerLabel.className = 'cs-select-value';

  const triggerArrow = document.createElement('span');
  triggerArrow.className = 'cs-select-arrow';
  triggerArrow.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`;

  trigger.appendChild(triggerLabel);
  trigger.appendChild(triggerArrow);

  const dropdown = document.createElement('div');
  dropdown.className = 'cs-select-dropdown';

  function buildOptions() {
    dropdown.innerHTML = '';
    Array.from(nativeSelect.options).forEach(opt => {
      const item = document.createElement('div');
      item.className = 'cs-select-option' + (opt.selected ? ' selected' : '');
      item.dataset.value = opt.value;
      item.textContent = opt.textContent;
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        nativeSelect.value = opt.value;
        nativeSelect.dispatchEvent(new Event('change', { bubbles: true }));
        triggerLabel.textContent = opt.textContent;
        dropdown.querySelectorAll('.cs-select-option').forEach(o => o.classList.toggle('selected', o.dataset.value === opt.value));
        close();
      });
      dropdown.appendChild(item);
    });
    const sel = nativeSelect.options[nativeSelect.selectedIndex];
    triggerLabel.textContent = sel ? sel.textContent : '';
    const isOpen = trigger.classList.contains('open');
    trigger.className = triggerClass() + (isOpen ? ' open' : '');   // follows class changes (the translation flash)
    trigger.disabled = nativeSelect.disabled;
  }

  function open() {
    dropdown.classList.add('open');
    trigger.classList.add('open');
    // Close all others
    document.querySelectorAll('.cs-select-dropdown.open').forEach(d => {
      if (d !== dropdown) { d.classList.remove('open'); d.closest('.cs-select-wrapper')?.querySelector('.cs-select-trigger')?.classList.remove('open'); }
    });
  }
  function close() {
    dropdown.classList.remove('open');
    trigger.classList.remove('open');
  }

  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    dropdown.classList.contains('open') ? close() : open();
  });

  // A panel that redraws drops its dropdowns: the next click anywhere lets go of a dropdown that is gone.
  const outside = () => { if (!wrapper.isConnected) { document.removeEventListener('click', outside); observer.disconnect(); return; } close(); };
  document.addEventListener('click', outside);

  wrapper.appendChild(trigger);
  wrapper.appendChild(dropdown);
  nativeSelect.parentNode.insertBefore(wrapper, nativeSelect);
  nativeSelect.parentNode.insertBefore(nativeSelect, wrapper); // keep native before wrapper for form submit

  buildOptions();

  // Watch for programmatic changes to native select
  const observer = new MutationObserver(buildOptions);
  observer.observe(nativeSelect, { childList: true, attributes: true, subtree: true });
  // A value set from code (loading saved settings, one picker following another) changes no
  // attribute, so the shown label stayed on the old choice: redraw on those too.
  for (const prop of ['value', 'selectedIndex']) {
    const native = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
    Object.defineProperty(nativeSelect, prop, {
      configurable: true,
      get() { return native.get.call(this); },
      set(v) { native.set.call(this, v); buildOptions(); },
    });
  }
}

function initCustomSelects() {
  document.querySelectorAll('select.setting-input:not([data-customized])').forEach(buildCustomSelect);
}

// ── Toggle-group helpers (for .toggle-group in Settings) ─────────────────
function syncToggleGroup(groupId, dataKey, value) {
  const group = document.getElementById(groupId);
  if (!group || !value) return;
  group.querySelectorAll('.toggle-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset[dataKey] === value);
  });
  // Fire the change handler so dependent UI (hint text etc.) updates too.
  group.dispatchEvent(new CustomEvent('toggle-change', { detail: { value } }));
}
function readToggleGroup(groupId, dataKey) {
  const active = document.querySelector(`#${groupId} .toggle-btn.active`);
  return active?.dataset?.[dataKey] || null;
}

// ── Settings ───────────────────────────────────────────────────────────────
// Generic thumbnail/preview boxes (Stack/Grid cards, Media library cards,
// Full-scale edit's slide list — see var(--kairo-output-aspect, 16/9) in
// styles.css) always render at a fixed 16:9 (1920x1080) design default now,
// the usual 1920x1080 document canvas
// regardless of what's connected — they used to mirror whatever screen
// KAIRO's own UI happened to be running on, which made them misleading the
// moment a real projector or an odd-aspect LED wall was actually plugged in.
// The Live preview panel and Theme Studio's own canvas are the two places an
// operator legitimately wants to see a *specific* output's real shape — see
// applyLivePreviewAspect() and renderPreview()'s canvas-size handling, which
// set their own inline aspect-ratio rather than touching this shared
// default. Deliberately NOT the same thing as KAIRO_DESIGN_W/H
// (design_space.js) — that's the fixed 1920x1080 canvas Theme Studio
// authors layer positions against, and must stay fixed or every existing
// theme's layout would silently shift; this is purely the CSS box shape.

async function loadSettings() {
  try {
    settings = await fetchServerSettings();
    if (typeof seedMonitorOutput === 'function') seedMonitorOutput();
    if (typeof alertsToMonitorsOnly === 'function') alertsToMonitorsOnly();
    const aboutEl = document.getElementById('about-version');
    if (aboutEl) aboutEl.textContent = settings.appVersion ? `Version ${settings.appVersion}` : '';
    // Populate UI
    // The server sends deepgramApiKey MASKED ("abcd1234…") for display, never
    // the real key. It used to go straight into the input's editable .value —
    // which meant ANY settings save (even for an unrelated field) round-
    // tripped that masked string back to the server and silently clobbered
    // the real stored key with 8 characters + an ellipsis, permanently
    // breaking Deepgram until the user re-entered it from scratch. Leaving
    // the field empty with a placeholder is the standard secret-field
    // pattern: shows a key is set without making the masked text itself
    // editable/save-able. saveCurrentSettings only sends deepgramApiKey when
    // this field is actually non-empty (i.e. the user typed a real one).
    resetDeepgramKeyField();
    if (translationSettings && settings.translation) translationSettings.value = settings.translation;
    if (translationSelect && settings.translation)   translationSelect.value   = settings.translation;
    if (bibleTranslateToSelect) { bibleTranslateToSelect.value = settings.bibleTranslateTo || ''; renderSecondLangModel(); }
    window.renderLangPills?.();
    if (autoSendSettings)  autoSendSettings.checked  = settings.autoSend  !== false;
    updateAutoDeployBadge();
    if (showConfSettings)  showConfSettings.checked   = settings.showConfidence !== false;
    // Restore toggle-group state from persisted settings
    syncToggleGroup('speech-engine-toggle', 'engine', settings.speechEngine || 'deepgram');
    initCustomSelects();
    // Outputs — one unified master-detail render (see renderOutputsPane's
    // own comment for the full list of what this replaced).
    renderOutputsPane();
    if (typeof initVideoSources === 'function') initVideoSources();
    // Push the resolved per-output theme/layer maps to the server now, not
    // just whenever a theme/display setting is next touched —
    // applyOutputThemes() was previously only ever called as a side effect
    // of the operator changing something in Settings, so the server's
    // currentOutputThemes stayed {} for an entire session on a fresh
    // launch. Anything server-side that depends on knowing the primary
    // output's theme (e.g. attachBibleTranslations gating on the Multi-
    // Language layout — see primaryOutputTranslateLang in the server (kairo-server))
    // silently did nothing until the operator happened to open Settings
    // and touch a picker, which is exactly why the Multi-Language theme
    // looked like it "worked sometimes and not others."
    applyOutputThemes();
    applyOutputLayers();
    applyOutputKeying();
    applyOutputFit();
    applyOutputCanvases();
    applyOutputShapes();
    if (typeof applyOutputFrames === "function") applyOutputFrames();
    if (typeof applyMonitorLooks === "function") applyMonitorLooks();
    applyOutputModes();
    // Language — the first time, the computer's own language (a Mac set to French starts in
    // French), so a church that skips every setup step still gets the right model offered.
    const sttLang = document.getElementById('stt-language');
    if (!settings.sttLanguage) {
      const guess = defaultServiceLanguage();
      if (guess !== 'en-US') { settings.sttLanguage = guess; saveSettingsPatch({ sttLanguage: guess }); }
    }
    if (sttLang) sttLang.value = settings.sttLanguage || 'en-US';
    const bibleLang = document.getElementById('bible-language');
    if (bibleLang) bibleLang.value = settings.bibleLanguage || 'en';
    window.renderLangPills?.();
    renderLangPacks();
    // First-run: no Deepgram key → show a nudge banner so the user knows what to do.
    showFirstRunBannerIfNeeded(settings);
    if (typeof renderHotkeysList === 'function') renderHotkeysList(); // now that settings.hotkeys is real, not defaults
    settingsLoaded = true;
    notifySettings('loaded');
  } catch (err) {
    console.warn('[Settings] Load failed:', err);
    toast('Could not load settings from server', 'error');
  }
}

// ── First-run onboarding wizard ─────────────────────────────────────────────
// Six steps, one per feature group (welcome, listening, Bibles, screens, songs
// and slides, production), each with that group's own setup — see index.html's
// own "FIRST-RUN ONBOARDING WIZARD" comment for the step markup. Shown once per install (settings.onboardingCompleted),
// independent of whether speech-engine setup happens to already be done —
// a returning user who configured Deepgram via some other path still gets
// the tour once, since the tour is about the whole app, not just that one
// step. Re-openable anytime from Settings → Help ("Take the tour again").
let firstRunDismissed = false;
const ONBOARDING_STEPS = ['Welcome', 'Listening', 'Bibles', 'Screens', 'Songs and slides', 'Production']; // the panels' data-step order
const ONBOARDING_STEP_COUNT = ONBOARDING_STEPS.length;
const ONBOARDING_LISTEN_STEP = 1;
// What to open once the tour is saved, when a step's own button finishes it ("Add a screen", "Import now").
let onboardingThen = null;
const OB_BRAND_MARK = document.querySelector('.bootstrap-mark')?.cloneNode(true) || null;
let onboardingStep = 0;

function showFirstRunBannerIfNeeded(s) {
  const modal = document.getElementById('first-run-modal');
  if (!modal) return;
  if (s?.onboardingCompleted) {
    modal.classList.add('hidden');
    return;
  }
  if (firstRunDismissed || !modal.classList.contains('hidden')) return; // dismissed or already showing
  openOnboardingWizard();
}

function openOnboardingWizard() {
  const modal = document.getElementById('first-run-modal');
  if (!modal) return;
  // The brand lockup, from the loading screen — one copy of the artwork, kept when the app started
  // (the loading screen is gone by the time "Take the tour again" opens the tour).
  const brand = document.getElementById('ob-brand');
  if (brand && OB_BRAND_MARK && !brand.firstChild) brand.appendChild(OB_BRAND_MARK.cloneNode(true));
  modal.classList.remove('hidden');
  const input = document.getElementById('first-run-deepgram-key');
  if (input) input.value = '';
  syncToggleGroup('first-run-engine-toggle', 'engine', 'deepgram'); // always starts on Deepgram
  syncOnboardingBiblePickers();
  goToOnboardingStep(0);
  // Nothing is focused for the operator (a focused button wears the
  // system's blue ring); Enter still moves on — see the keydown below.
}

// The progress bar names every step; the steps passed and the current one are filled.
function renderOnboardingProgress() {
  const host = document.getElementById('onboarding-progress');
  if (!host) return;
  host.innerHTML = '';
  ONBOARDING_STEPS.forEach((name, i) => {
    const seg = document.createElement('span');
    seg.className = 'ob-seg' + (i < onboardingStep ? ' is-done' : i === onboardingStep ? ' is-on' : '');
    seg.textContent = name;
    host.appendChild(seg);
  });
}

// The Welcome step's three pickers are Settings → Language's own (the preacher's language, the Bible
// version, slide translation): same choices, and choosing here is choosing there. One choice can move
// another (a Spanish preacher picks Reina-Valera), so all three are redrawn after each.
const ONBOARDING_MIRRORS = [['first-run-language', 'stt-language'], ['first-run-bible-version', 'lang-bible-version'], ['first-run-second-lang', 'bible-translate-to-select']];
function syncOnboardingBiblePickers() {
  ONBOARDING_MIRRORS.forEach(([mine, theirs]) => {
    const pick = document.getElementById(mine);
    const source = document.getElementById(theirs);
    if (!pick || !source) return;
    pick.innerHTML = '';
    [...source.options].forEach(o => pick.appendChild(new Option(o.textContent, o.value, false, o.value === source.value)));
  });
}
ONBOARDING_MIRRORS.forEach(([mine, theirs]) => document.getElementById(mine)?.addEventListener('change', (e) => {
  const source = document.getElementById(theirs);
  if (!source) return;
  source.value = e.target.value;
  source.dispatchEvent(new Event('change'));
  window.renderLangPills?.();
  setTimeout(syncOnboardingBiblePickers, 50);
}));

// The input picker on the listening step mirrors Settings → Audio's own list (the
// one capture reads), so choosing here is choosing there.
async function syncOnboardingMicList() {
  const pick = document.getElementById('first-run-mic');
  if (!pick || !audioSourceSettings) return;
  await populateAudioDevices();
  pick.innerHTML = '';
  // Real devices only (the list's "Loading devices…" placeholder has no id).
  [...audioSourceSettings.options].filter(o => o.value).forEach(o => pick.appendChild(new Option(o.textContent, o.value, false, o.selected)));
  if (!pick.options.length) pick.appendChild(new Option('No input yet — allow microphone access, or choose one in Settings → Audio', ''));
}
document.getElementById('first-run-mic')?.addEventListener('change', (e) => {
  if (!audioSourceSettings || !e.target.value) return;
  audioSourceSettings.value = e.target.value;
  audioSourceSettings.dispatchEvent(new Event('change'));
});

function goToOnboardingStep(n) {
  onboardingStep = Math.max(0, Math.min(ONBOARDING_STEP_COUNT - 1, n));
  document.querySelectorAll('.onboarding-step').forEach(el => {
    el.classList.toggle('hidden', Number(el.dataset.step) !== onboardingStep);
  });
  renderOnboardingProgress();
  const isLast = onboardingStep === ONBOARDING_STEP_COUNT - 1;
  // The first step sets the language, which everything after depends on: it can't be skipped.
  document.getElementById('first-run-skip')?.classList.toggle('is-off', onboardingStep === 0);
  document.getElementById('onboarding-back')?.classList.toggle('hidden', onboardingStep === 0);
  const next = document.getElementById('onboarding-next');
  if (next) {
    next.classList.toggle('hidden', isLast);
    next.textContent = onboardingStep === 0 ? 'Get started' : 'Next';
  }
  document.getElementById('first-run-save')?.classList.toggle('hidden', !isLast);
  if (onboardingStep === ONBOARDING_LISTEN_STEP) {
    syncOnboardingMicList();
    checkOnboardingSpeechSetup();
    window.refreshDownloads?.();
    setTimeout(() => document.getElementById('first-run-deepgram-key')?.focus(), 60);
  }
}

// Owner: "if no deepgram key exist and no offline model is found, prompt
// the user to download the model in settings or add a deepgram key." The note
// shows while the speech-engine step is open and updates as a key is typed or
// the engine changes; it never holds Next back (a click that seemed to do
// nothing read as broken). startListening's own missingKey/missingModel
// handling is the reactive one that fires later if this got skipped. Async because "is the offline model actually installed" is a
// real filesystem check on the server, not something the client already
// knows — checked fresh each time so downloading it mid-tour clears the
// warning without needing to leave and re-enter this step.
async function checkOnboardingSpeechSetup() {
  const warning = document.getElementById('onboarding-speech-warning');
  if (!warning) return;
  const engine = readToggleGroup('first-run-engine-toggle', 'engine') || 'deepgram';
  if (engine === 'browser') {
    let installed = false;
    try {
      // The model the language picked on the first step needs (English only, or Multilingual).
      const spoken = String(settings.sttLanguage || 'en-US').toLowerCase();
      const r = await fetch(`${SERVER}/api/offline/status?model=${spoken.startsWith('en') ? 'en' : 'multi'}`);
      installed = !!(await r.json())?.installed;
    } catch { /* treat as not installed — same fail-safe the reactive check uses */ }
    warning.classList.toggle('hidden', installed);
  } else {
    const key = (document.getElementById('first-run-deepgram-key')?.value || '').trim();
    warning.classList.toggle('hidden', !!(key || settings.deepgramApiKey));
  }
}

async function markOnboardingComplete() {
  // Best-effort: worst case the tour just reappears next launch.
  if (await saveSettingsPatch({ onboardingCompleted: true })) settings = { ...settings, onboardingCompleted: true };
}

function closeFirstRunModal() {
  firstRunDismissed = true;
  document.getElementById('first-run-modal')?.classList.add('hidden');
  markOnboardingComplete();
  const then = onboardingThen;
  onboardingThen = null;
  if (then) setTimeout(then, 60);
}

async function saveFirstRunChoice() {
  const engine = readToggleGroup('first-run-engine-toggle', 'engine') || 'deepgram';

  if (engine === 'browser') {
    // Offline chosen — no key needed. Persist the engine choice so it sticks
    // (bootstrapStartup()/Settings both see it). A download started from the
    // tour's own button runs server-side whether or not the tour stays open.
    if (!(await saveSettingsPatch({ speechEngine: 'browser' }))) {
      toast('Could not save — try again in Settings', 'error');
      return;
    }
    settings = { ...settings, speechEngine: 'browser' };
    syncToggleGroup('speech-engine-toggle', 'engine', 'browser'); // keep Settings' own toggle in sync
    // The choice is saved; the model downloads only when the operator asks
    // (2026-10-12: finishing the tour used to start the 465 MB download
    // unasked). Settings → Audio offers it, and Start Listening says so.
    closeFirstRunModal();
    return;
  }

  const input = document.getElementById('first-run-deepgram-key');
  const key   = (input?.value || '').trim();
  if (!key) { closeFirstRunModal(); return; }
  // Persisted through the same endpoint saveCurrentSettings uses. The Settings
  // field is not filled in with it (see resetDeepgramKeyField).
  if (await saveSettingsPatch({ deepgramApiKey: key })) {
    settings = { ...settings, deepgramApiKey: maskDeepgramKey(key) };
    if (input) input.value = '';
    resetDeepgramKeyField();
    toast('Deepgram key saved', 'success');
  } else {
    toast('Could not save key — try again in Settings', 'error');
  }
  closeFirstRunModal();
}

// The key field never holds a saved key: it stays empty, and the placeholder
// says a key is saved (masked, as the server sends it — see loadSettings). A
// key typed in used to stay in the field after saving (and the first-run
// wizard copied its key in), so the next key pasted in went on the end of the
// old one and saved as one long broken key (owner, 2026-10-01: the field
// "doesn't clear the info if you put in something else"). Only the mask is
// kept on this side.
const maskDeepgramKey = (k) => (k ? String(k).trim().slice(0, 8) + '…' : '');
function resetDeepgramKeyField() {
  if (!deepgramKeyInput) return;
  deepgramKeyInput.value = '';
  deepgramKeyInput.placeholder = settings.deepgramApiKey
    ? `Key saved (${settings.deepgramApiKey}) — leave blank to keep`
    : 'Paste your Deepgram API key';
}

async function saveCurrentSettings() {
  // Settings never loaded (the server didn't answer at startup): the form holds defaults, and
  // saving them would write over the real settings.
  if (!settingsLoaded) {
    toast('Settings couldn’t be loaded from Kairo’s server, so nothing was saved. Restart Kairo and try again.', 'error');
    return;
  }
  const updated = {
    // Only include deepgramApiKey when the (now-blank-by-default) field
    // actually has something typed into it — an empty field means "keep
    // whatever's already saved", not "erase the key". See loadSettings for
    // why this field starts empty instead of pre-filled with the masked
    // value.
    ...(deepgramKeyInput?.value.trim() ? { deepgramApiKey: deepgramKeyInput.value.trim() } : {}),
    translation:       translationSettings?.value || 'KJV',
    autoSend:          autoSendSettings?.checked  !== false,
    showConfidence:    showConfSettings?.checked   !== false,
    // obsEnabled/obsUrl/obsPassword/obsTextSource are NOT collected here —
    // the OBS detail panel (Outputs master-detail redesign) self-persists
    // each field immediately on change, the same pattern NDI/Syphon
    // outputs already use, since its fields only exist in the DOM while
    // OBS happens to be the selected output. Reading them here (assuming
    // they're always present) would silently overwrite real saved values
    // with fallback defaults every time Save is clicked while a DIFFERENT
    // output is selected.
    speechEngine:        readToggleGroup('speech-engine-toggle', 'engine') || settings.speechEngine || 'deepgram',
    // No Ollama inputs exist in the UI anymore — carry the saved values through
    // (reading the missing inputs used to overwrite a custom URL with the default on every save).
    ollamaUrl:           settings.ollamaUrl || 'http://localhost:11434',
    ollamaModel:         settings.ollamaModel || 'qwen2.5:7b-instruct',
  };
  // A refused save keeps Settings open (the problem strip says why); an unreachable server is a toast.
  const saved = await saveSettingsPatch(updated, {
    onError: (err) => { if (err instanceof Error) toast('Could not save settings: ' + err.message, 'error'); },
  });
  if (!saved) return;
  settings = { ...settings, ...updated };
  notifySettings('saved', Object.keys(updated));   // the event from the save itself came before this
  if (updated.deepgramApiKey) settings.deepgramApiKey = maskDeepgramKey(updated.deepgramApiKey);
  resetDeepgramKeyField();
  if (translationSelect && updated.translation) translationSelect.value = updated.translation;
  updateAutoDeployBadge();
  // Dismiss first-run banner now that a key may have been entered.
  showFirstRunBannerIfNeeded(settings);
  closeModal();
  toast('Settings saved', 'success');
}

settingsBtn?.addEventListener('click',    () => { settingsModal?.classList.remove('hidden'); showFirstSettingsPane(); });
// "No audio!" in Live Status opens Audio Input (the first pane) to check the feed.
document.querySelector('.ls-bcast-pill')?.addEventListener('click', (e) => {
  if (!e.currentTarget.classList.contains('is-actionable')) return;
  settingsModal?.classList.remove('hidden'); showFirstSettingsPane();
});
closeSettingsBtn?.addEventListener('click', closeModal);
cancelSettingsBtn?.addEventListener('click', closeModal);
saveSettingsBtn?.addEventListener('click',  saveCurrentSettings);
document.querySelector('.modal-overlay')?.addEventListener('click', closeModal);

// First-run onboarding wizard wiring
document.getElementById('first-run-save')?.addEventListener('click', saveFirstRunChoice);
document.getElementById('first-run-skip')?.addEventListener('click', closeFirstRunModal);
document.addEventListener('keydown', (e) => {
  const modal = document.getElementById('first-run-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  if (e.key === 'Escape' && onboardingStep > 0) closeFirstRunModal();
  // Enter with nothing in particular focused: the step's main button.
  if (e.key === 'Enter' && (document.activeElement === document.body || !modal.contains(document.activeElement))) {
    e.preventDefault();
    const last = onboardingStep === ONBOARDING_STEP_COUNT - 1;
    document.getElementById(last ? 'first-run-save' : 'onboarding-next')?.click();
  }
});
document.getElementById('first-run-deepgram-key')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('onboarding-next')?.click();
});
document.getElementById('onboarding-next')?.addEventListener('click', () => goToOnboardingStep(onboardingStep + 1));
document.getElementById('first-run-deepgram-key')?.addEventListener('input', checkOnboardingSpeechSetup);
document.getElementById('first-run-engine-toggle')?.addEventListener('click', () => setTimeout(checkOnboardingSpeechSetup, 0));
document.getElementById('onboarding-back')?.addEventListener('click', () => goToOnboardingStep(onboardingStep - 1));
// A step's own button finishes the tour (saving what was typed, as Finish does) and opens its place.
function finishOnboardingThen(then) {
  onboardingThen = then;
  document.getElementById('first-run-save')?.click();
}
// "Add a screen" opens Room → Screens, where every screen is added and set up; Settings → Outputs if it is missing.
document.getElementById('ob-add-screen')?.addEventListener('click', () => finishOnboardingThen(() => {
  if (window.KairoShow) { window.KairoShow.open(); return; }
  settingsModal?.classList.remove('hidden');
  showSettingsPane('outputs');
}));
document.getElementById('ob-import-now')?.addEventListener('click', () => finishOnboardingThen(() => window.KairoImport?.open()));
// Settings → Help's "Take the tour again" — re-runs the exact same wizard,
// not a separate/lesser version of it.
document.getElementById('replay-onboarding-btn')?.addEventListener('click', () => {
  closeModal(); // Settings itself is open when this is clicked — close it first, same as any modal handoff
  openOnboardingWizard();
});

// Settings → Help's search: only the sections that mention every word typed
// stay, opened, with the words marked. Words like "how" or "the" don't have to
// appear ("how do I clear the screen" looks for clear + screen). Enter steps
// through the marks (Shift+Enter back); Escape clears. Clearing puts every
// section back open or closed the way it was.
(function initHelpSearch() {
  const input = document.getElementById('help-search');
  const groupsEl = document.querySelector('.help-groups');
  if (!input || !groupsEl) return;
  const countEl = document.getElementById('help-search-count');
  const noneEl = document.getElementById('help-no-results');
  const groups = [...groupsEl.querySelectorAll('.help-group')];
  // A summary is a flex row: its title goes in one span so marked words stay
  // inline with the rest of it.
  groups.forEach(g => {
    const s = g.querySelector('summary');
    if (s && !s.querySelector('.help-summary-text')) {
      const span = document.createElement('span');
      span.className = 'help-summary-text';
      while (s.firstChild) span.appendChild(s.firstChild);
      s.appendChild(span);
    }
  });
  // What people say when they need each section, in their own words (the first word of its title is the key).
  const HELP_ASKS = {
    getting: 'start begin first time set up setup how to begin listening',
    live: 'verse detected wrong verse preacher reads quotes listening detection accuracy confidence queue',
    finding: 'search type look up reference scripture find verse manually',
    searching: 'search find anything songs slides command f global',
    building: 'service order playlist plan run sequence songs slides schedule lyrics song',
    importing: 'import bring powerpoint pdf slides files lyrics bible songs add',
    theme: 'theme font text size colour color background style look design slide appearance bigger',
    sending: 'projector screen display second monitor hdmi output ndi obs show put up words picture send',
    background: 'music background audio track play overlay lower third logo sound',
    director: 'camera cameras layout live video switch record',
    streaming: 'stream youtube facebook live broadcast record recording upload',
    macros: 'macro automate button one click multiple actions',
    multi: 'language translation translate second language yoruba spanish french',
    keyboard: 'keyboard shortcut hotkey key keys',
    midi: 'midi note controller keyboard tracks section marker clock tempo ableton',
    screens: 'projector projectors led wall blend overlap edge canvas stage monitor tv screens cue',
    lights: 'lights lighting dmx fixture colour look stage wash moving head',
    linked: 'linked second computer pc another laptop worker director network pair',
    troubleshooting: 'problem not working error fix broken nothing showing mic quiet no sound delay lag wrong help stuck',
    about: 'version licence credits update about',
  };
  const STOP = new Set(['a', 'an', 'and', 'are', 'be', 'can', 'do', 'does', 'for', 'how', 'i', 'if', 'in',
    'is', 'it', 'me', 'my', 'of', 'on', 'or', 'the', 'to', 'what', 'when', 'where', 'why', 'with', 'you', 'your']);
  const openBefore = new Map();
  let marks = [], current = -1, timer = 0;

  function unmark() {
    groupsEl.querySelectorAll('mark.help-hit').forEach(m => {
      const parent = m.parentNode;
      parent.replaceChild(document.createTextNode(m.textContent), m);
      parent.normalize();
    });
    marks = []; current = -1;
  }
  function mark(root, re) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const text = node.nodeValue;
      re.lastIndex = 0;
      if (!re.test(text)) continue;
      re.lastIndex = 0;
      const frag = document.createDocumentFragment();
      let last = 0, m;
      while ((m = re.exec(text))) {
        if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
        const el = document.createElement('mark');
        el.className = 'help-hit';
        el.textContent = m[0];
        frag.appendChild(el);
        last = m.index + m[0].length;
      }
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      node.parentNode.replaceChild(frag, node);
    }
  }
  function search() {
    const q = input.value.trim().toLowerCase().replace(/\s+/g, ' ');
    unmark();
    if (!q) {
      groups.forEach(g => { g.hidden = false; if (openBefore.has(g)) g.open = openBefore.get(g); });
      openBefore.clear();
      countEl.textContent = '';
      noneEl.hidden = true;
      return;
    }
    if (!openBefore.size) groups.forEach(g => openBefore.set(g, g.open));
    // Words match from their start ("clip" finds clipping, "ndi" finds NDI but
    // not "finding").
    const esc = (w) => (/^\w/.test(w) ? '\\b' : '') + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const textOf = new Map(groups.map(g => [g, g.textContent.replace(/\s+/g, ' ')]));
    const words = q.split(' ');
    const terms = words.filter(w => !STOP.has(w));
    const find = terms.length ? terms : words;
    // Several words said as a phrase somewhere ("next verse", "clear bible")
    // find just that phrase; otherwise every word, anywhere in the section.
    const phraseRe = new RegExp(words.map(esc).join('\\s+'), 'i');
    const phrase = words.length > 1 && groups.some(g => phraseRe.test(textOf.get(g)));
    const termRes = find.map(w => new RegExp(esc(w), 'i'));
    const re = phrase
      ? new RegExp(words.map(esc).join('\\s+'), 'gi')
      : new RegExp(find.map(esc).sort((a, b) => b.length - a.length).join('|'), 'gi');
    let shown = 0;
    for (const g of groups) {
      const text = textOf.get(g);
      const hit = phrase ? phraseRe.test(text) : termRes.every(r => r.test(text));
      g.hidden = !hit;
      g.open = hit;
      if (hit) { shown++; mark(g, re); }
    }
    // Nothing says it in those words: look for what is meant. The same everyday phrasings Settings search uses
    // ("put the words on screen", "mic is quiet") rank the sections; the closest few stay, opened.
    let byMeaning = false;
    if (!shown && window.KairoSettingsSearch) {
      const entries = groups.map((g) => { const name = g.querySelector('summary')?.textContent.trim() || ''; return { g, name, hint: (textOf.get(g) || '').slice(0, 300) + ' ' + (HELP_ASKS[name.toLowerCase().split(/\s|&/)[0]] || ''), section: '', pageName: '', page: 'help' }; });
      const hits = new Set(window.KairoSettingsSearch.rank(entries, q, 4).map((e) => e.g));
      groups.forEach((g) => { const hit = hits.has(g); g.hidden = !hit; g.open = hit; if (hit) shown++; });
      byMeaning = shown > 0;
    }
    marks = [...groupsEl.querySelectorAll('mark.help-hit')];
    countEl.textContent = shown ? (byMeaning ? `${shown} closest in meaning` : `${shown} ${shown === 1 ? 'section' : 'sections'}`) : '';
    noneEl.hidden = shown > 0;
  }
  function step(dir) {
    if (!marks.length) return;
    marks[current]?.classList.remove('is-current');
    current = (current + dir + marks.length) % marks.length;
    marks[current].classList.add('is-current');
    // Scroll the Settings pane itself — scrollIntoView() can shift the whole
    // page in WebKit and fold the top bar away (see focusInStack in service.js).
    const pane = document.getElementById('settings-panes');
    if (pane) {
      const p = pane.getBoundingClientRect(), m = marks[current].getBoundingClientRect();
      pane.scrollTo({ top: pane.scrollTop + (m.top - p.top) - p.height / 2, behavior: 'smooth' });
    }
  }
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { timer = 0; search(); }, 120); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (timer) { clearTimeout(timer); timer = 0; search(); }
      step(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      e.stopPropagation();
      input.value = '';
      search();
    }
  });
})();

// Called from the OBS detail panel's own Test button (renderObsDetail,
// built dynamically now — see the Outputs master-detail redesign) — takes
// the status element + button to update directly rather than assuming a
// single fixed DOM location the way the old static card did.
async function testObsConnection(statusEl, btn) {
  if (btn) btn.textContent = 'Testing…';
  if (statusEl) statusEl.textContent = '';
  try {
    const r = await fetch(`${SERVER}/api/obs/test`);
    const d = await r.json();
    if (btn) btn.textContent = 'Test';
    if (d.success) {
      if (statusEl) { statusEl.textContent = 'Connected (OBS ' + d.version + ')'; statusEl.style.color = 'var(--green)'; }
      toast('OBS connected: v' + d.version, 'success');
    } else {
      if (statusEl) { statusEl.textContent = 'Failed: ' + kairoErrorText(d, 'no answer'); statusEl.style.color = 'var(--red)'; }
      toast('OBS: ' + kairoErrorText(d, 'no answer'), 'error');
    }
  } catch (e) {
    if (btn) btn.textContent = 'Test';
    if (statusEl) { statusEl.textContent = 'Error: ' + e.message; statusEl.style.color = 'var(--red)'; }
  }
}

// ── OBS: lightweight periodic status → header indicator ────────────────────
// Separate from the Test button's /api/obs/test (which opens a FRESH
// connection each click) — this just reads the server's already-tracked
// obsConnected state, cheap enough to poll on an interval.
function updateOBSHeaderStatus(connected, enabled) {
  // Two possible locations: the list row (dot only — no paired text
  // element there, just the row's own name/type) and the detail panel's
  // own header (dot AND text, only present while OBS happens to be the
  // selected output) — both re-queried fresh every call, never cached,
  // since renderOutputsList/renderOutputsDetail rebuild their hosts via
  // innerHTML='' regularly. Dot and text are updated independently, NOT
  // gated behind both existing together — a real bug this replaced: the
  // list row's dot never updated at all, because the old code required
  // BOTH to be found before touching either, and the list row never had
  // an 'obs-header-status' text element to begin with.
  const cls = 'bs-dot' + (connected ? ' connected' : enabled ? ' error' : '');
  const text = connected ? 'Connected' : enabled ? 'Not connected' : 'Off';
  for (const dotId of ['obs-header-dot', 'obs-detail-dot']) {
    const dot = document.getElementById(dotId);
    if (dot) dot.className = cls;
  }
  // The detail header's status text lives in its own nested span
  // (obs-detail-status-text), NOT directly on the wrapper that also holds
  // the dot — a real bug this fixes: setting .textContent on a wrapper
  // that has a prepended <span class="bs-dot"> child wipes the dot out
  // entirely, since textContent assignment replaces ALL child nodes.
  const txt = document.getElementById('obs-detail-status-text');
  if (txt) txt.textContent = text;
}
async function pollOBSStatus() {
  try {
    const r = await fetch(`${SERVER}/api/obs/status`);
    const d = await r.json();
    updateOBSHeaderStatus(d.connected, d.enabled);
  } catch { updateOBSHeaderStatus(false, false); }
}
pollOBSStatus();
setInterval(pollOBSStatus, 5000);


function closeModal() {
  settingsModal?.classList.add('hidden');
  resetDeepgramKeyField();   // a key typed but not saved doesn't linger for the next paste
}
