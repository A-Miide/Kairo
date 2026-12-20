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
// refreshMonitor() and renderPreview()'s canvas-size handling, which
// set their own inline aspect-ratio rather than touching this shared
// default. Deliberately NOT the same thing as KAIRO_DESIGN_W/H
// (design_space.js) — that's the fixed 1920x1080 canvas Theme Studio
// authors layer positions against, and must stay fixed or every existing
// theme's layout would silently shift; this is purely the CSS box shape.

async function loadSettings() {
  try {
    settings = await fetchServerSettings();
    settingsFetched = true;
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
    // editable/save-able. saveDeepgramKey only sends deepgramApiKey when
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
    startOutputs();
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
    window.KairoShow?.lentBack?.();   // Kairo was closed with a mood up: each screen has its own background again
    applyOutputCanvases();
    applyOutputShapes();
    applyOutputStyles();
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
// Three steps (language and Bible, microphone and engine, the projector); index.html's own "FIRST-RUN ONBOARDING
// WIZARD" comment describes the markup and onboarding_logic.js holds the choices. Shown once per install
// (settings.onboardingCompleted), independent of whether speech-engine setup happens to already be done: the
// tour is about the whole app, not just that one step. Re-openable anytime from Settings → Help ("Take the
// tour again"); showing it again never changes what is saved. However it ends (Finish, Skip, Escape) what was
// entered is kept.
let firstRunDismissed = false;
const ONBOARDING_STEP_COUNT = KairoOnboarding.STEPS.length;
const OB_BRAND_MARK = document.querySelector('.bootstrap-mark')?.cloneNode(true) || null;
let onboardingStep = 0;
let onboardingReached = 0;          // the furthest step shown: the engine is saved only once its step has been seen
let onboardingEngine = 'browser';   // what the engine step is set to ('browser' is Offline)
let onboardingEndFailed = false;    // an end that could not save once: the next press closes anyway
let onboardingEnding = false;
const obEl = (id) => document.getElementById(id);

function showFirstRunBannerIfNeeded(s) {
  const modal = obEl('first-run-modal');
  if (!modal) return;
  if (s?.onboardingCompleted) {
    modal.classList.add('hidden');
    return;
  }
  if (firstRunDismissed || !modal.classList.contains('hidden')) return; // dismissed or already showing
  openOnboardingWizard();
}

function openOnboardingWizard() {
  const modal = obEl('first-run-modal');
  if (!modal) return;
  // The brand lockup, from the loading screen — one copy of the artwork, kept when the app started
  // (the loading screen is gone by the time "Take the tour again" opens the tour).
  const brand = obEl('ob-brand');
  if (brand && OB_BRAND_MARK && !brand.firstChild) brand.appendChild(OB_BRAND_MARK.cloneNode(true));
  modal.classList.remove('hidden');
  ['first-run-deepgram-key', 'first-run-api-bible-key'].forEach(id => { const f = obEl(id); if (f) f.value = ''; });
  ['first-run-key-state', 'first-run-bible-key-state', 'first-run-engine-state'].forEach(id => showTourState(id, ''));
  onboardingEngine = KairoOnboarding.startingEngine(settings);
  onboardingReached = 0;
  onboardingEndFailed = false;
  showOnboardingEngine();
  syncOnboardingBiblePickers();
  goToOnboardingStep(0);
  // Nothing is focused for the operator (a focused button wears the
  // system's blue ring); Enter still moves on — see the keydown below.
}

// The progress bar names every step; the steps passed and the current one are filled.
function renderOnboardingProgress() {
  const host = obEl('onboarding-progress');
  if (!host) return;
  host.innerHTML = '';
  KairoOnboarding.STEPS.forEach(({ name }, i) => {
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
    const pick = obEl(mine);
    const source = obEl(theirs);
    if (!pick || !source) return;
    pick.innerHTML = '';
    [...source.options].forEach(o => pick.appendChild(new Option(o.textContent, o.value, false, o.value === source.value)));
  });
}
ONBOARDING_MIRRORS.forEach(([mine, theirs]) => obEl(mine)?.addEventListener('change', (e) => {
  const source = obEl(theirs);
  if (!source) return;
  source.value = e.target.value;
  source.dispatchEvent(new Event('change'));
  window.renderLangPills?.();
  setTimeout(syncOnboardingBiblePickers, 50);
}));

// The input picker on the listening step mirrors Settings → Audio's own list (the
// one capture reads), so choosing here is choosing there.
async function syncOnboardingMicList() {
  const pick = obEl('first-run-mic');
  if (!pick || !audioSourceSettings) return;
  await populateAudioDevices();
  pick.innerHTML = '';
  // Real devices only (the list's "Loading devices…" placeholder has no id).
  [...audioSourceSettings.options].filter(o => o.value).forEach(o => pick.appendChild(new Option(o.textContent, o.value, false, o.selected)));
  if (!pick.options.length) pick.appendChild(new Option('No input yet — allow microphone access, or choose one in Settings → Audio', ''));
}
obEl('first-run-mic')?.addEventListener('change', (e) => {
  if (!audioSourceSettings || !e.target.value) return;
  audioSourceSettings.value = e.target.value;
  audioSourceSettings.dispatchEvent(new Event('change'));
});

// The engine step shows Offline (its model, downloaded only when asked, with progress in place) or, behind
// "Use a cloud engine", the Deepgram key.
function showOnboardingEngine() {
  const cloud = onboardingEngine === 'deepgram';
  obEl('first-run-offline-group').hidden = cloud;
  obEl('first-run-use-cloud-row').hidden = cloud;
  obEl('first-run-deepgram-group').hidden = !cloud;
  const key = obEl('first-run-deepgram-key');
  if (key) key.placeholder = settings.deepgramApiKey ? `Key saved (${settings.deepgramApiKey}) — leave blank to keep` : 'Paste your Deepgram key';
  if (!cloud) window.refreshDownloads?.();
}
obEl('first-run-use-cloud')?.addEventListener('click', () => {
  onboardingEngine = 'deepgram';
  showOnboardingEngine();
  obEl('first-run-deepgram-key')?.focus();
});
obEl('first-run-use-offline')?.addEventListener('click', () => {
  onboardingEngine = 'browser';
  showOnboardingEngine();
});

// A line beside a field that says what happened to what was typed there: saved, or why not.
function showTourState(id, text, good) {
  const p = obEl(id);
  if (!p) return;
  p.textContent = text;
  p.classList.toggle('is-ok', !!good && !!text);
  p.classList.toggle('is-bad', !good && !!text);
}

// Saves what the tour holds (the engine, the keys), saying so beside each field. Called when a key field is left and
// by every way the tour ends, so nothing typed is lost. True when everything was kept.
let onboardingCommit = null;
const commitOnboarding = () => (onboardingCommit ||= saveOnboardingHeld().finally(() => { onboardingCommit = null; }));
async function saveOnboardingHeld() {
  const keyField = obEl('first-run-deepgram-key');
  const bibleField = obEl('first-run-api-bible-key');
  const { patch, apiBibleKey } = KairoOnboarding.patchFrom(
    { engine: onboardingEngine, key: keyField?.value, apiBibleKey: bibleField?.value, reached: onboardingReached }, settings);
  let kept = true;
  if (Object.keys(patch).length) {
    if (await saveSettingsPatch(patch)) {
      settings = { ...settings, ...patch, ...(patch.deepgramApiKey ? { deepgramApiKey: maskDeepgramKey(patch.deepgramApiKey) } : {}) };
      if (patch.speechEngine) syncToggleGroup('speech-engine-toggle', 'engine', patch.speechEngine); // keep Settings' own toggle in sync
      if (patch.deepgramApiKey) {
        if (keyField) keyField.value = '';
        resetDeepgramKeyField();
        showOnboardingEngine();
        showTourState('first-run-key-state', 'Key saved', true);
      }
    } else {
      kept = false;
      if (patch.deepgramApiKey) showTourState('first-run-key-state', 'The key could not be saved. Try again, or add it in Settings → Audio.', false);
      else showTourState('first-run-engine-state', 'Could not save the engine choice. Choose it again in Settings → Audio.', false);
    }
  }
  if (apiBibleKey) {
    const r = await window.connectApiBibleKey?.(apiBibleKey);
    if (r?.ok) {
      if (bibleField) bibleField.value = '';
      showTourState('first-run-bible-key-state', 'Key saved. Choose the Bibles in Settings → Bible.', true);
    } else {
      kept = false;
      showTourState('first-run-bible-key-state', r?.error || 'The key could not be checked. Try again, or add it in Settings → Bible.', false);
    }
  }
  return kept;
}
['first-run-deepgram-key', 'first-run-api-bible-key'].forEach(id => obEl(id)?.addEventListener('change', commitOnboarding));

// Step 3: the screens connected now, with an On switch for the one that is the projector.
let onboardingScreensSeen = '';
let onboardingScreensTimer = null;
function onboardingScreensState() {
  return `${screensSignature()}|${JSON.stringify(outputScreenMap()[PRIMARY_DISPLAY] || null)}`;
}
function renderOnboardingScreens() {
  const host = obEl('ob-screens');
  const note = obEl('ob-screens-note');
  if (!host || !note) return;
  onboardingScreensSeen = onboardingScreensState();
  const screens = screensInOrder();
  const external = screens.filter(s => !s.isPrimary);
  const onNow = outputScreenMap()[PRIMARY_DISPLAY];
  obEl('ob-identify').disabled = !screens.length;
  host.hidden = !external.length;
  note.hidden = !!external.length;
  note.textContent = 'No other screen is connected. Plug in the projector and it appears here.';
  host.replaceChildren(...external.map((s) => {
    const row = document.createElement('div');
    row.className = 'set-row';
    const text = document.createElement('div');
    text.className = 'set-row-text';
    const title = document.createElement('span');
    title.className = 'set-row-title';
    title.textContent = `${screens.indexOf(s) + 1} · ${screenName(s)}`;
    const sub = document.createElement('span');
    sub.className = 'set-row-sub';
    sub.textContent = `${s.width}×${s.height}`;
    text.append(title, sub);
    const side = document.createElement('div');
    side.className = 'set-row-side';
    const isOn = !!onNow && onNow.left === s.left && onNow.top === s.top;
    side.append(KairoUI.toggle(isOn, 'Use this screen as the projector', (on) => {
      if (on) putOutputOnScreen(PRIMARY_DISPLAY, s); else switchOffDisplay(PRIMARY_DISPLAY);
      outputsChanged();
      renderOnboardingScreens();
    }));
    row.append(text, side);
    return row;
  }));
}
// A screen plugged in while the tour is open shows up by itself.
function watchOnboardingScreens(on) {
  clearInterval(onboardingScreensTimer);
  onboardingScreensTimer = null;
  if (!on) return;
  const tick = async () => {
    await refreshDisplayStatus();
    if (onboardingScreensState() !== onboardingScreensSeen) renderOnboardingScreens();
  };
  tick();
  onboardingScreensTimer = setInterval(tick, 3000);
}
obEl('ob-identify')?.addEventListener('click', () => identifyAllScreens());
// "Add a screen" is the same window as Room → Screens'.
obEl('ob-add-screen')?.addEventListener('click', () => window.KairoShow?.openAddScreen(() => renderOnboardingScreens()));

function goToOnboardingStep(n) {
  onboardingStep = Math.max(0, Math.min(ONBOARDING_STEP_COUNT - 1, n));
  onboardingReached = Math.max(onboardingReached, onboardingStep);
  document.querySelectorAll('.onboarding-step').forEach(el => {
    el.classList.toggle('hidden', Number(el.dataset.step) !== onboardingStep);
  });
  renderOnboardingProgress();
  const isLast = onboardingStep === ONBOARDING_STEP_COUNT - 1;
  obEl('onboarding-back')?.classList.toggle('hidden', onboardingStep === 0);
  const next = obEl('onboarding-next');
  if (next) {
    next.classList.toggle('hidden', isLast);
    next.textContent = onboardingStep === 0 ? 'Get started' : 'Next';
  }
  obEl('first-run-save')?.classList.toggle('hidden', !isLast);
  watchOnboardingScreens(onboardingStep === ONBOARDING_STEP_COUNT - 1);
  if (onboardingStep === KairoOnboarding.LISTENING) {
    syncOnboardingMicList();
    window.refreshDownloads?.();
  }
}

async function markOnboardingComplete() {
  // Best-effort: worst case the tour just reappears next launch. Only a first run starts the one-time tips on the
  // Songs and Room tabs; showing the tour again leaves them as they are.
  const patch = settings.onboardingCompleted ? {} : { onboardingCompleted: true, tipsSeen: {} };
  if (!Object.keys(patch).length) return;
  if (await saveSettingsPatch(patch)) settings = { ...settings, ...patch };
}

// Every way out of the tour: what was entered is saved first; if it could not be, the reason shows beside the
// field and the tour stays, and a second press closes it anyway. It ends on the Bible tab, the search box ready.
async function endOnboarding() {
  if (onboardingEnding) return;
  onboardingEnding = true;
  const kept = await commitOnboarding();
  onboardingEnding = false;
  if (!kept && !onboardingEndFailed) { onboardingEndFailed = true; return; }
  firstRunDismissed = true;
  watchOnboardingScreens(false);
  obEl('first-run-modal')?.classList.add('hidden');
  markOnboardingComplete();
  obEl('bible-btn')?.click();
  const box = obEl('scripture-search-input');
  box?.focus();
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

// Settings has no Save or Cancel: every setting saves the moment it changes, and settings_saved.js says so beside
// it. Most save where they are drawn (a switch, a dropdown); these three are saved here. A key saves when its field is
// left (Tab, a click elsewhere, Enter), not on every keystroke, and the key's value is never shown or logged.
async function saveDeepgramKey() {
  const key = deepgramKeyInput?.value.trim();
  if (!key) return;   // blank keeps the saved key
  // A save the server refused says so beside the field (settings_saved.js); the key stays typed to try again.
  if (!await saveSettingsPatch({ deepgramApiKey: key })) return;
  settings.deepgramApiKey = maskDeepgramKey(key);
  resetDeepgramKeyField();
  window.refreshDownloads?.();
}
deepgramKeyInput?.addEventListener('change', saveDeepgramKey);
deepgramKeyInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') deepgramKeyInput.blur(); });   // leaving the field saves it

// Clicks reach the group after the card's own handler has made the clicked engine the active one.
document.getElementById('speech-engine-toggle')?.addEventListener('click', async (e) => {
  if (!e.target.closest('.toggle-btn')) return;
  const engine = readToggleGroup('speech-engine-toggle', 'engine');
  const was = settings.speechEngine || 'deepgram';
  if (!engine || KairoSettingsLogic.sameEngine(engine, was)) return;
  settings.speechEngine = engine;
  // A refused save puts the choice back, so the card never shows an engine that was not kept.
  if (!await saveSettingsPatch({ speechEngine: engine }, { rollback: { speechEngine: was } })) syncToggleGroup('speech-engine-toggle', 'engine', was);
});

showConfSettings?.addEventListener('change', () => {
  settings.showConfidence = showConfSettings.checked;
  saveSettingsPatch({ showConfidence: settings.showConfidence }, { rollback: { showConfidence: !settings.showConfidence } });
});

settingsBtn?.addEventListener('click',    () => { settingsModal?.classList.remove('hidden'); showFirstSettingsPane(); });
closeSettingsBtn?.addEventListener('click', closeModal);
// Clicking outside the dialog closes it, as it does for every other dialog; nothing is lost, it has all saved.
settingsModal?.querySelector(':scope > .modal-overlay')?.addEventListener('click', closeModal);

// First-run onboarding wizard wiring
obEl('first-run-save')?.addEventListener('click', endOnboarding);
obEl('first-run-skip')?.addEventListener('click', endOnboarding);
document.addEventListener('keydown', (e) => {
  const modal = obEl('first-run-modal');
  if (!modal || modal.classList.contains('hidden')) return;
  if (e.key === 'Escape') endOnboarding();
  // Enter with nothing in particular focused: the step's main button.
  if (e.key === 'Enter' && (document.activeElement === document.body || !modal.contains(document.activeElement))) {
    e.preventDefault();
    const last = onboardingStep === ONBOARDING_STEP_COUNT - 1;
    obEl(last ? 'first-run-save' : 'onboarding-next')?.click();
  }
});
obEl('first-run-deepgram-key')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') obEl('onboarding-next')?.click();
});
obEl('onboarding-next')?.addEventListener('click', async () => {
  await commitOnboarding();
  goToOnboardingStep(onboardingStep + 1);
});
obEl('onboarding-back')?.addEventListener('click', () => goToOnboardingStep(onboardingStep - 1));
// Settings → Help's "Take the tour again" — re-runs the exact same wizard,
// not a separate/lesser version of it.
obEl('replay-onboarding-btn')?.addEventListener('click', () => {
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
  // Shown in the OBS panel (renderObsDetail) while it is open: looked up every time, as that panel is drawn again often.
  const cls = 'bs-dot' + (connected ? ' connected' : enabled ? ' error' : '');
  const text = connected ? 'Connected' : enabled ? 'Not connected' : 'Off';
  document.querySelectorAll('#obs-detail-dot').forEach(dot => { dot.className = cls; });   // twice with Settings open over Screens
  // The detail header's status text lives in its own nested span
  // (obs-detail-status-text), NOT directly on the wrapper that also holds
  // the dot — a real bug this fixes: setting .textContent on a wrapper
  // that has a prepended <span class="bs-dot"> child wipes the dot out
  // entirely, since textContent assignment replaces ALL child nodes.
  document.querySelectorAll('#obs-detail-status-text').forEach(txt => { txt.textContent = text; });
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


// A field being typed in saves as it loses focus, and hiding the dialog would skip that: leave it first.
function closeModal() {
  if (settingsModal?.contains(document.activeElement)) document.activeElement.blur();
  settingsModal?.classList.add('hidden');
}
