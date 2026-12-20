// KAIRO — Outputs: per-output themes, physical screens, language packs, the Outputs
// master-detail pane and per-output layer visibility. Split out of app.js; loaded after
// app_theme_studio.js and sharing the same global scope.

// ── Per-output themes ─────────────────────────────────────────────────────
// Each destination renders with its own theme, so
// stage and audience screens show different designs from the same source. The
// assignment lives with the OUTPUT (in Settings), not with the theme.
// One card per output. The primary external display keeps its own card (its
// theme picker is injected inline like every other output); any *additional*
// screens a church drives — stage monitor, foyer — are appended inside that
// card as extra rows. PRIMARY_DISPLAY itself is declared near the top of
// the file now (see the comment there) — it has to exist before
// wireExternalDisplayStatus's IIFE runs at load.
// NDI/Syphon are deliberately NOT here — Output Looks generalized them from
// one fixed sender each into a LIST of independent named outputs (owner:
// "you should be able to create multiple Syphon or NDI outputs": one
// list of every output). See ndiOutputs()/
// syphonOutputs()/renderNdiOutputs()/renderSyphonOutputs() below — same
// list-of-named-instances shape as extraDisplays(), just with their own
// settings arrays since an NDI/Syphon output also carries a network source
// name extraDisplays() has no equivalent of.
// Presentation apps take Kairo as a normal NDI/Syphon input; there is no
// message push to them. OBS keeps its single fixed WebSocket
// connection (not addable/multi-instance the way Displays/NDI/Syphon are).
const OUTPUT_DEFS = [
  { key: PRIMARY_DISPLAY, label: 'External Display' },
  { key: 'obs',           label: 'OBS' },
];

// Extra screens beyond the primary one. Stored in settings.
function extraDisplays() {
  const list = settings.extraDisplays;
  return Array.isArray(list) ? list : [];
}

// Every install has a Monitor among them — the basic one, off until it's
// given a screen, always there the way External Display is (owner,
// 2026-10-01: "setting has no monitor" — it was only under Add a screen, and
// the Monitor message bar stays hidden without one — and "They can add more,
// but there should be the basic output"). More come from Add a screen; the
// last one has no Remove, and loadSettings calls this once the saved
// settings are in, to put one back if none is left.
// Once: Alerts used to be on for every output by default, and that was saved with each output's switches. Alerts
// are for the Monitors now (owner, 19 Nov 2026), so the audience screens' Alerts go off; a screen can be switched
// back on in Output Control.
function alertsToMonitorsOnly() {
  if (settings.alertsMonitorsOnly) return;
  const monitors = new Set(monitorOutputs().map(m => m.id));
  const src = settings.outputLayers && typeof settings.outputLayers === 'object' ? settings.outputLayers : {};
  const next = {};
  for (const [id, entry] of Object.entries(src)) next[id] = monitors.has(id) || !entry || typeof entry !== 'object' ? entry : { ...entry, message: false };
  settings.outputLayers = next;
  settings.alertsMonitorsOnly = true;
  saveSettingsPatch({ outputLayers: next, alertsMonitorsOnly: true });
}

function seedMonitorOutput() {
  const list = extraDisplays();
  if (list.some(d => d.kind === 'monitor')) return;
  settings.extraDisplays = [...list, { id: genOutputId('monitor'), name: 'Monitor', kind: 'monitor' }];
  saveSettingsPatch({ extraDisplays: settings.extraDisplays });
}

// Every screen, primary first — used for theme assignment and broadcasting.
// The primary's own name is renameable too (settings.primaryDisplayName —
// see renderDisplayDetail), same as every other output.
// Switches a display output off: it forgets its screen and its window closes. Used by the output's own
// switch under Settings → Outputs, and by the Close button an output window shows when it covers the app.
function switchOffDisplay(id) {
  if (outputScreenMap()[id]) lastDisplayScreen[id] = outputScreenMap()[id];
  displaysWaiting.delete(id); delete displayStateText[id];
  setOutputScreen(id, null);
  const label = `kairo-${id}`;
  if (typeof closeDisplayWindow === 'function') closeDisplayWindow(label);
  else logDisplayLifecycleFallback('switchOffDisplay', { outputId: id, reason: 'closeDisplayWindow not a function' });
  outputsChanged();
}

// An output on the screen the app itself is on covers the app. Which outputs those are is published for
// the output windows (display.html), so each can show a Close button, and Esc, while it covers the app. An output on another screen never shows them.
function publishOutputsCoveringApp() {
  let ids = [];
  try {
    const cx = window.screenX + window.outerWidth / 2, cy = window.screenY + window.outerHeight / 2;
    const map = outputScreenMap();
    ids = Object.keys(map).filter((id) => { const r = map[id]; return r && cx >= r.left && cx < r.left + r.width && cy >= r.top && cy < r.top + r.height; });
  } catch {}   // no screen map yet: none covers it
  try {
    const next = JSON.stringify(ids);
    if (localStorage.getItem('kairo-outputs-covering-app') !== next) localStorage.setItem('kairo-outputs-covering-app', next);
  } catch {}   // storage full: the server's /api/output/leave carries the close too
}
setInterval(publishOutputsCoveringApp, 1500);
window.addEventListener('storage', (e) => {
  if (e.key !== 'kairo-close-output' || !e.newValue) return;
  try {
    const { id } = JSON.parse(e.newValue);
    if (id && outputScreenMap()[id]) { switchOffDisplay(id); publishOutputsCoveringApp(); }
  } catch (err) { kairoLogFailure('close-output-failed')(err); }
});

function displayOutputs() {
  return [{ id: PRIMARY_DISPLAY, name: settings.primaryDisplayName || 'External Display' }, ...extraDisplays()];
}

// The output windows' copies of looks, layers and modes. Themes with pictures can fill the
// storage; a full one must not stop the rest (the server broadcast reaches the outputs too).
function storeLocal(key, value) {
  try { localStorage.setItem(key, value); } catch (e) { console.warn(`[KAIRO] ${key} not stored:`, e?.message || e); }
}

// Same id-generation shape the "+ Add another display" button already uses
// (see add-display-btn's own handler) — app.js has no shared uid() helper
// of its own (that's a service.js-internal one, a separate closure/script).
function genOutputId(prefix) { return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`; }

// settings.ndiOutputs/syphonOutputs: [{id, name, sourceName, enabled}, …].
// One-time migration from the old singleton settings.ndiEnabled/syphonEnabled
// flags (the source name was never actually persisted pre-migration — it
// always reset to the HTML's own default each launch — so there's nothing
// real to carry forward for it beyond the enabled state).
function ndiOutputs() {
  if (!Array.isArray(settings.ndiOutputs)) {
    if (!settingsFetched) return [];
    settings.ndiOutputs = [{ id: genOutputId('ndi'), name: 'NDI Output', sourceName: 'KAIRO Scripture', width: 1920, height: 1080, enabled: !!settings.ndiEnabled }];
    saveSettingsPatch({ ndiOutputs: settings.ndiOutputs });
  }
  return settings.ndiOutputs;
}
function syphonOutputs() {
  if (!Array.isArray(settings.syphonOutputs)) {
    if (!settingsFetched) return [];
    settings.syphonOutputs = [{ id: genOutputId('syphon'), name: `${nativeSenderLabel()} Output`, sourceName: 'KAIRO Scripture', width: 1920, height: 1080, enabled: !!settings.syphonEnabled }];
    saveSettingsPatch({ syphonOutputs: settings.syphonOutputs });
  }
  return settings.syphonOutputs;
}

// Blackmagic DeckLink outputs (src-tauri decklink.rs): none until added.
// { id, name, device, deviceName, mode, modeName, width, height, fps, keying, enabled }
function decklinkOutputs() {
  if (!Array.isArray(settings.decklinkOutputs)) settings.decklinkOutputs = [];
  return settings.decklinkOutputs;
}
// The saved list for a native output kind ('ndi' | 'syphon' | 'decklink').
function nativeOutputsOf(kind) {
  return kind === 'ndi' ? ndiOutputs() : kind === 'decklink' ? decklinkOutputs() : syphonOutputs();
}

function allOutputKeys() {
  return [
    ...OUTPUT_DEFS.map(d => d.key),
    ...extraDisplays().map(d => d.id),
    ...ndiOutputs().map(d => d.id),
    ...syphonOutputs().map(d => d.id),
    ...decklinkOutputs().map(d => d.id),
  ];
}

// ── Physical screen assignment ───────────────────────────────────────────
// Which real, detected screen each display output (External Display, extra
// display rows — NOT the broadcast-only outputs like NDI/Syphon) has been
// deliberately pointed at, keyed by output id. Populated from the Window
// Management API (see refreshDisplayStatus) and chosen explicitly per
// output: the operator picks a
// device/resolution per screen rather than guessing from whatever's first
// in the OS's list. Used both to open a display window on the right
// physical screen (openDisplayOutput) and to shape the Live preview panel
// when it's showing that output (refreshMonitor).
let cachedScreens = [];

function outputScreenMap() {
  return (settings.outputScreens && typeof settings.outputScreens === 'object') ? settings.outputScreens : {};
}

function setOutputScreen(outputId, screen) {
  const map = { ...outputScreenMap() };
  if (screen) map[outputId] = screen; else delete map[outputId];
  if (screen && noScreenNoticeFor === outputId) noScreenNoticeFor = null;
  settings.outputScreens = map;
  saveSettingsPatch({ outputScreens: map });
  // A display is "on" when it has a screen — the monitor shows only outputs
  // that are on, and Main's box takes its screen's shape.
  if (typeof refreshMonitor === 'function') refreshMonitor();
}

// Which screens are connected, as one comparable string.
function screensSignature() {
  return cachedScreens.map(s => `${s.index}:${s.width}x${s.height}@${s.left},${s.top}${s.isPrimary ? 'p' : ''}`).join('|');
}

// The OS lists screens in no order that means anything to the operator (it changes as displays
// come and go), so screens are named by where they are: the Mac's own first, then the others
// left to right, each said as to the side of this Mac, with the OS's own name for it when it has one.
function screensInOrder() {
  return [...cachedScreens].sort((a, b) => (b.isPrimary ? 1 : 0) - (a.isPrimary ? 1 : 0) || a.left - b.left || a.top - b.top);
}
// "Mac" on a Mac only: the same picker ships on Windows and Linux.
const thisComputer = () => {
  const c = document.documentElement.classList;
  const mac = c.contains('platform-darwin') || (!c.contains('platform-win32') && !c.contains('platform-linux') && /Mac/.test(navigator.platform || ''));
  return mac ? 'this Mac' : 'this computer';
};
function screenName(s) {
  if (s.isPrimary) return thisComputer() === 'this Mac' ? 'This Mac’s screen' : 'This computer’s screen';
  const p = cachedScreens.find(x => x.isPrimary);
  let where = '';
  if (p) {
    const dx = (s.left + s.width / 2) - (p.left + p.width / 2), dy = (s.top + s.height / 2) - (p.top + p.height / 2);
    where = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right of' : 'left of') : (dy > 0 ? 'below' : 'above');
  }
  const base = s.name || 'External display';
  return where ? `${base}, ${where} ${thisComputer()}` : base;
}

function populateScreenOptions(sel, outputId) {
  sel.dataset.screensSig = screensSignature();
  const current = outputScreenMap()[outputId];
  const prevValue = sel.value;
  sel.innerHTML = '';
  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = 'None — don’t output here';
  sel.appendChild(noneOpt);
  screensInOrder().forEach(s => {
    const o = document.createElement('option');
    o.value = String(s.index);
    o.textContent = `${screenName(s)} — ${s.width}×${s.height}`;
    if (current && current.width === s.width && current.height === s.height &&
        current.left === s.left && current.top === s.top) o.selected = true;
    sel.appendChild(o);
  });
  // Keep whatever was selected a moment ago if it's still a valid option —
  // this runs on every 3s poll (see wireExternalDisplayOutput), so without
  // this the dropdown would silently reset selection out from under an
  // operator mid-interaction every time cachedScreens refreshes.
  if (prevValue && sel.querySelector(`option[value="${prevValue}"]`)) sel.value = prevValue;
}

// Picking a monitor here IS the action — no separate "enable" toggle, no
// "Open" button. Matches every other presentation app: select where it
// should go, and it goes there immediately. Selecting "None" closes
// whatever window was open for this output.
// Every "nothing happened" display-window bug this session traced back to
// a silent failure with zero error surface — a duck-typed cross-file
// guard failing quietly, a fallback nobody saw. This makes that class of
// failure visible in the debug log the moment it happens, instead of only
// once an operator reports "the display isn't working."
function logDisplayLifecycleFallback(where, detail) {
  // /api/debug-log only reads {event, data} off the body (see kairo-server routes.rs) —
  // anything else silently gets dropped, which would have been a fittingly
  // ironic way for this exact hardening to go silent itself.
  kairoLog('display-lifecycle-fallback', { where, ...detail });
}

// Sends an output to a connected screen, or takes it off (null).
function putOutputOnScreen(outputId, s) {
  // One output per screen: another output already there comes off it, or both windows stack on one screen
  // and only the top one shows (live app, 19 Nov 2026: the Monitor covered the External Display).
  if (s) {
    for (const d of displayOutputs()) {
      if (d.id === outputId || outputOnScreen(s)?.id !== d.id) continue;
      setOutputScreen(d.id, null);
      if (typeof closeDisplayWindow === 'function') closeDisplayWindow(`kairo-${d.id}`);
      kairoLog('display-screen-taken', { outputId: d.id, by: outputId });
      window.kairoProblem?.(`${d.name || 'Another output'} was on that screen, so it is now off. Pick a screen for it under Settings → Outputs.`, `screen-taken-${d.id}`);
    }
  }
  setOutputScreen(outputId, s ? { name: s.name || '', width: s.width, height: s.height, left: s.left, top: s.top } : null);
  if (s) {
    if (typeof openDisplayOutput === 'function') openDisplayOutput({ id: outputId, name: outputId });
  } else if (typeof closeDisplayWindow === 'function') {
    closeDisplayWindow(`kairo-${outputId}`);
  } else {
    logDisplayLifecycleFallback('putOutputOnScreen', { outputId, reason: 'closeDisplayWindow not a function' });
  }
}
// The output a connected screen is showing, or null.
function outputOnScreen(s) {
  return displayOutputs().find(d => { const on = outputScreenMap()[d.id]; return on && on.left === s.left && on.top === s.top; }) || null;
}
function buildScreenSelect(outputId) {
  const sel = document.createElement('select');
  sel.className = 'setting-input output-screen-select';
  sel.dataset.outputId = outputId;
  populateScreenOptions(sel, outputId);
  sel.addEventListener('change', () => {
    // Real incident: `Number('')` evaluates to 0 in JS (not NaN) — the
    // "None — don't output here" option's own value IS '' (see
    // populateScreenOptions' noneOpt.value = ''), so selecting it silently
    // resolved to cachedScreens[0] (whatever monitor happens to be first
    // in the list — typically the operator's own main screen) instead of
    // "no screen at all". Owner: "display output is set to none, but it's
    // showing up on my machine." Explicit empty-string check first, rather
    // than trusting Number() to produce NaN for invalid input the way it
    // does for every OTHER non-numeric string.
    putOutputOnScreen(outputId, sel.value === '' ? null : cachedScreens[Number(sel.value)]);
    // The list's on/off switch and the panel's own header follow the pick.
    outputsChanged();
  });
  return sel;
}

// The 3 s screen poll (wireExternalDisplayStatus) keeps an open detail panel
// current IN PLACE. It used to rebuild the whole panel every tick, and a
// rebuilt <select> takes its open menu with it: "None" in the Physical screen
// menu only took if it was picked before the next tick (owner, 2026-10-01: "I
// try to change it to none, it never works"). A screen list only changes when
// a display is plugged in or out, and a control under the operator's hand is
// left alone even then.
// A display's resolution: the connected screen's size as the system reports it now. With no screen picked the output
// page lays out for 1920 × 1080; a screen that is assigned but not connected keeps its last size, marked.
function displayResolutionOf(id) {
  const own = outputResolutionOf(id);
  if (own) return { text: `${own.width} × ${own.height}`, why: 'Set in Screens: the output draws at this size, scaled to fill its screen.' };
  const assigned = outputScreenMap()[id];
  if (!assigned) return { text: '1920 × 1080', why: 'The default: no screen is picked for this output.' };
  const live = liveScreenFor(assigned, id);
  if (live && live.width && live.height) return { text: `${live.width} × ${live.height}`, why: 'Read from the screen now.' };
  return { text: `${assigned.width} × ${assigned.height} (off)`, why: 'The screen is not connected: this is its last size.' };
}

// A display output's own resolution, set in Screens (settings.outputResolutions[id] = { width, height }), or null for
// the screen's own size. The output window draws at it, scaled to fill the screen (display.html ?res=).
function outputResolutionOf(id) {
  const r = (settings.outputResolutions || {})[id];
  const ok = (v) => Number.isInteger(v) && v >= 16 && v <= 16384;
  return r && ok(r.width) && ok(r.height) ? { width: r.width, height: r.height } : null;
}
function setOutputResolution(id, res) {
  const map = { ...(settings.outputResolutions || {}) };
  if (res) map[id] = { width: res.width, height: res.height }; else delete map[id];
  settings.outputResolutions = map;
  saveSettingsPatch({ outputResolutions: map });
  // An open window draws at its new size from scratch.
  if (outputScreenMap()[id] && typeof closeDisplayWindow === 'function') {
    closeDisplayWindow(`kairo-${id}`);
    setTimeout(() => openDisplayOutput({ id, name: id }), 400);
  }
}

function refreshDisplayDetailInPlace() {
  document.querySelectorAll('input[data-resolution-for]').forEach(el => { const r = displayResolutionOf(el.dataset.resolutionFor); el.value = r.text; el.title = r.why; });
  const connected = cachedScreens.length > 1;
  // Both can be there twice: Settings → Outputs opened over Room → Screens.
  document.querySelectorAll('#external-detail-dot').forEach(dot => dot.classList.toggle('connected', connected));
  for (const status of document.querySelectorAll('#external-detail-status')) {
    if (status.lastChild?.nodeType === Node.TEXT_NODE) status.lastChild.textContent = displayStatusFor(PRIMARY_DISPLAY) || (connected ? 'External display connected' : 'No external display connected');
  }
  document.querySelectorAll('[data-display-status]').forEach(el => {
    const t = displayStatusFor(el.dataset.displayStatus);
    const dot = el.querySelector('.bs-dot');
    if (t) { el.textContent = t; if (dot) el.prepend(dot); }
  });
  const sig = screensSignature();
  document.querySelectorAll('select.output-screen-select').forEach(sel => {
    if (sel === document.activeElement || sel.dataset.screensSig === sig) return;
    populateScreenOptions(sel, sel.dataset.outputId);
  });
}

// Set when switching a display on found no external screen to open on — its
// detail panel says why instead of the switch just springing back.
let noScreenNoticeFor = null;

// Briefly numbers the given screen (Identify Displays, now wired per-row
// inside the Outputs master-detail's display detail panel — see
// renderExternalDisplayDetail/renderExtraDisplayDetail below — instead of
// one fixed button+dropdown pair, since there's no longer one static
// "the" screen picker to read from).
let identifyWindowsOpen = false;
// A number on one connected screen for three seconds, in a window of its own (label `kairo-identify-<slot>`).
async function showScreenNumber(s, slot) {
  const label = `kairo-identify-${slot}`;
  await openDisplayWindow(
    label,
    `/identify.html?n=${screensInOrder().indexOf(s) + 1}&label=${encodeURIComponent(screenName(s))}`,
    { width: s.width, height: s.height, x: s.left, y: s.top, fullscreen: false }
  );
  await new Promise((done) => setTimeout(done, 3000));
  if (typeof closeDisplayWindow === 'function') closeDisplayWindow(label);
  else logDisplayLifecycleFallback('identifyScreen/auto-close', { label, reason: 'closeDisplayWindow not a function' });
}
async function identifyScreen(screenIdx) {
  if (identifyWindowsOpen) return;
  if (typeof openDisplayWindow !== 'function') {
    logDisplayLifecycleFallback('identifyScreen', { reason: 'openDisplayWindow not a function' });
    return;
  }
  const s = Number.isInteger(screenIdx) ? cachedScreens[screenIdx] : null;
  if (!s) { toast('Select a display first', 'error'); return; }
  identifyWindowsOpen = true;
  try { await showScreenNumber(s, 0); } finally { identifyWindowsOpen = false; }
}
// Every connected screen at once, each with its own number (the first-run tour's Identify).
async function identifyAllScreens() {
  if (identifyWindowsOpen) return;
  if (typeof openDisplayWindow !== 'function') {
    logDisplayLifecycleFallback('identifyAllScreens', { reason: 'openDisplayWindow not a function' });
    return;
  }
  identifyWindowsOpen = true;
  try { await Promise.all(screensInOrder().map((s, i) => showScreenNumber(s, i))); } finally { identifyWindowsOpen = false; }
}

function outputThemeMap(src = settings) {
  const map = src.outputThemes && typeof src.outputThemes === 'object'
    ? { ...src.outputThemes } : {};
  // Carry the pre-multi-display assignment onto the first screen.
  if (map.external && !map['display-1']) map['display-1'] = map.external;
  // Any output without a valid choice falls back to the first theme.
  for (const key of allOutputKeys()) {
    if (!map[key] || !looks.some(l => l.id === map[key])) map[key] = defaultLook()?.id;
  }
  return map;
}

// ── Language ──────────────────────────────────────────────────────────────
// Spoken language drives transcription; scripture language selects which
// text a detected/displayed verse shows in (the server's applyScriptureLanguage,
// a real lookup against databases/bibles/packs/*.json — sourced 2026-09-13
// from public-domain/CC-BY-SA editions, real text, not placeholders).
//
// Important scope note, same honesty precedent as the old "Coming soon"
// this replaced: LIVE AUDIO DETECTION still only runs against the English
// KJV corpus — these packs change what a resolved reference DISPLAYS as,
// not what language the app listens for. A second language's own
// detection index (anchor trie, IDF map, embeddings) is real infrastructure
// that doesn't exist yet. `hasPack: true` means real bundled verse text;
// it does not mean "detects speech in this language."
const LANG_PACKS = [
  { code: 'en', name: 'English',    translations: 'KJV · BSB' },
  { code: 'es', name: 'Spanish',    translations: 'Reina-Valera 1909 (public domain)' },
  { code: 'pt', name: 'Portuguese', translations: 'Almeida Atualizada 1911 (GPL)' },
  { code: 'fr', name: 'French',     translations: 'Louis Segond 1910 (public domain)' },
  { code: 'de', name: 'German',     translations: 'Luther 1545 (public domain)' },
  { code: 'yo', name: 'Yoruba',     translations: 'Bíbélì Mímọ́ (Biblica, CC BY-SA 4.0)' },
  { code: 'ig', name: 'Igbo',       translations: 'Baịbụl Nsọ (Biblica, CC BY-SA 4.0)' },
  { code: 'ha', name: 'Hausa',      translations: 'Littafi Mai Tsarki (Biblica, CC BY-SA 4.0)' },
  { code: 'sw', name: 'Swahili',    translations: 'New Testament only (public domain)' },
];

// Every Bible above comes with the app (databases/bibles/packs) — there is
// nothing to install, so the menu offers them all (2026-10-12: the old
// per-language "Install" buttons only flipped a setting, and read as nine
// downloads). Display only: live detection follows the Spoken language.
function renderLangPacks() {
  const bibleSel = document.getElementById('bible-language');
  if (bibleSel) {
    bibleSel.innerHTML = '';
    LANG_PACKS.forEach(p => {
      const o = document.createElement('option');
      o.value = p.code;
      o.textContent = p.name;
      bibleSel.appendChild(o);
    });
    bibleSel.value = settings.bibleLanguage || 'en';
  }
  renderLangPills();
  renderLangCapability();
  if (typeof renderMtModelList === 'function') renderMtModelList(); // now that every language is known
}

// Settings → Language's Bible version picker (settings_language.js) and the theme tip.
function renderLangPills() {
  window.renderBibleVersions?.();
  renderThemeTip();
}

// ── Service language: what Kairo listens for, and what that language gets ──
// Spoken languages whose citations and readings Kairo understands (the others are transcribed,
// and verses are found when cited or read in English). Keep in step with kairo-detect i18n.
const DETECTS_IN = { en: 'English', es: 'Spanish', pt: 'Portuguese', fr: 'French', de: 'German' };

function spokenCode() {
  return String(document.getElementById('stt-language')?.value || settings.sttLanguage || 'en-US').toLowerCase();
}
function spokenName() {
  const sel = document.getElementById('stt-language');
  return sel?.selectedOptions?.[0]?.textContent || 'English';
}

// Picking the service language picks its Bible too (Spanish service → Reina-Valera, English →
// the English version last used): the two work together (owner, 2026-11-05). A Bible in another
// language can still be chosen after, and the page says what that means.
function matchScriptureToService() {
  const base = spokenCode().split('-')[0];
  const bibleSel = document.getElementById('bible-language');
  const target = LANG_PACKS.find(p => p.code === base) ? base : (base === 'multi' ? null : 'en');
  if (!bibleSel || !target || bibleSel.value === target) return;
  bibleSel.value = target;
  bibleSel.dispatchEvent(new Event('change'));
}

// Under "Preacher speaks", three short lines: heard (and by what), verses found, which Bible
// they show in. The download the language may need is the installer right below (index.html).
let _capPoll = null;
async function renderLangCapability() {
  const box = document.getElementById('lang-capability');
  if (!box) return;
  const base = spokenCode().split('-')[0];
  const name = spokenName();
  const engine = (document.querySelector('#speech-engine-toggle .toggle-btn.active')?.dataset.engine || settings.speechEngine || 'deepgram').toLowerCase();
  const offline = engine === 'browser' || engine === 'offline';
  let model = null;
  if (offline) {
    try { model = await (await fetch(`${SERVER}/api/offline/status?model=${base === 'en' ? 'en' : 'multi'}`)).json(); } catch (_) { model = null; }
  }
  const rows = [];
  if (!offline) rows.push([true, 'Heard by Deepgram']);
  else if (model?.installed) rows.push([true, 'Heard offline']);
  else if (model?.installing) rows.push([false, `Downloading the ${base === 'en' ? 'English only' : 'Multilingual'} model${typeof model.progress === 'number' ? ` \u2026 ${model.progress}%` : '\u2026'}`]);
  else rows.push([false, `Can\u2019t listen offline yet: needs the ${base === 'en' ? 'English only' : 'Multilingual'} model`]);
  if (base === 'multi') rows.push([null, 'Finds verses in English, Spanish, Portuguese, French, German']);
  else if (DETECTS_IN[base]) rows.push([true, `Finds verses in ${DETECTS_IN[base]}`]);
  else rows.push([null, `${name} is transcribed; finds verses in English`]);
  const bibleCode = document.getElementById('bible-language')?.value || settings.bibleLanguage || 'en';
  const pack = LANG_PACKS.find(p => p.code === bibleCode);
  const bibleName = bibleCode === 'en' ? `English, ${settings.translation || 'KJV'}` : `${pack?.name || bibleCode}, ${(pack?.translations || '').replace(/\s*\(.*\)$/, '')}`;
  rows.push([true, `Shows ${bibleName}`]);
  const second = document.getElementById('bible-translate-to-select')?.selectedOptions?.[0];
  if (second?.value) rows.push([true, `Verses also in ${second.textContent}`]);
  box.innerHTML = '';
  rows.forEach(([ok, text]) => {
    const row = document.createElement('div');
    row.className = 'lang-cap-row ' + (ok === true ? 'ok' : ok === false ? 'missing' : 'partial');
    const mark = document.createElement('span');
    mark.className = 'lang-cap-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = ok === true ? '\u2713' : ok === false ? '!' : '\u2013';
    const t = document.createElement('span');
    t.textContent = text;
    row.append(mark, t);
    box.appendChild(row);
  });
  clearTimeout(_capPoll);
  if (model?.installing) _capPoll = setTimeout(renderLangCapability, 1500);
}
window.renderLangCapability = renderLangCapability;

// A second language shows on screen only in the Multi-Language theme: say so, with the switch.
function renderThemeTip() {
  const tip = document.getElementById('lang-theme-tip');
  if (!tip) return;
  const on = !!document.getElementById('bible-translate-to-select')?.value;
  let primary = null;
  try { primary = outputThemeMap()[typeof PRIMARY_DISPLAY !== 'undefined' ? PRIMARY_DISPLAY : 'display-1']; } catch (_) { primary = null; }
  tip.hidden = !on || primary === 'multi-language';
}
document.getElementById('lang-theme-tip-btn')?.addEventListener('click', () => {
  const key = typeof PRIMARY_DISPLAY !== 'undefined' ? PRIMARY_DISPLAY : 'display-1';
  pickOutputTheme(key, 'multi-language');
  renderThemeTip();
});

document.getElementById('stt-language')?.addEventListener('change', (e) => {
  settings.sttLanguage = e.target.value;
  saveSettingsPatch({ sttLanguage: e.target.value });
  matchScriptureToService();
  renderLangPills();
  renderLangCapability();
});
document.getElementById('speech-engine-toggle')?.addEventListener('click', () => setTimeout(renderLangCapability, 0));
document.getElementById('speech-engine-toggle')?.addEventListener('toggle-change', () => renderLangCapability());
document.getElementById('translation-select-settings')?.addEventListener('change', () => setTimeout(renderLangCapability, 0));
document.getElementById('bible-translate-to-select')?.addEventListener('change', () => { renderThemeTip(); renderLangCapability(); });
document.getElementById('bible-language')?.addEventListener('change', (e) => {
  settings.bibleLanguage = e.target.value;
  saveSettingsPatch({ bibleLanguage: e.target.value });
  renderLangCapability();
});
window.renderLangPills = renderLangPills;

// ── Outputs master-detail ────────────────────────────────────────────────
// One screen configuration panel (owner) — one list of every output, a detail panel for
// whichever's selected) — replaces the old per-type stacked cards
// entirely. One flat list (owner confirmed: no Audience/Stage-style
// grouping needed) of every configured output — External Display + extra
// displays, every NDI output, every Syphon output, OBS — click one to see/
// edit its full settings on the right. A single "Add a screen" button asks
// which kind (Display/NDI/Syphon/DeckLink; OBS opens the one OBS entry, whose
// panel has the link to paste) rather than the old one-"+Add"-button-per-type layout.
let selectedOutputId = null;

// An output's name as the operator gave it, from the id an output window reports (display.html
// lower-cases it); '' when it isn't one of this computer's outputs.
window.kairoOutputName = (id) => {
  const key = String(id || '').toLowerCase();
  const o = allConfiguredOutputs().find(x => String(x.id).toLowerCase() === key);
  return o ? o.name || '' : '';
};

function allConfiguredOutputs() {
  const list = [];
  for (const d of displayOutputs()) {
    list.push({ id: d.id, type: 'display', name: d.name, primary: d.id === PRIMARY_DISPLAY, monitor: d.kind === 'monitor' });
  }
  for (const o of ndiOutputs())    list.push({ id: o.id, type: 'ndi', name: o.name, raw: o });
  for (const o of syphonOutputs()) list.push({ id: o.id, type: 'syphon', name: o.name, raw: o });
  for (const o of decklinkOutputs()) list.push({ id: o.id, type: 'decklink', name: o.name, raw: o });
  list.push({ id: 'obs', type: 'obs', name: settings.obsName || 'OBS' });
  return list;
}

// Same "same-machine, zero-copy, bundled-with-Kairo" output concept, just a
// different native protocol per OS — Syphon on macOS, Spout on Windows (no
// equivalent shipped for Linux yet). Kept as one internal type ('syphon',
// matching the syphon_* Tauri commands and settings.syphonOutputs — renaming
// either would be a real migration for zero benefit, since an operator only
// ever sees this label, never the internal key) with a platform-aware
// display name, using the same synchronous pre-paint platform-* class
// index.html's own inline script sets on <html> for the traffic-light-inset
// fix, rather than adding a new Tauri command just to ask the OS.
// Every NDI / Syphon start and stop goes through these, so the output's
// hidden capture window (output_capture.js — its real theme on air) opens
// and closes with it.
async function nativeStart(invokeFn, kind, args) {
  if (kind === 'decklink') {
    // The card decides the frame size (its video format); capture to match.
    const o = decklinkOutputs().find(x => x.id === args.id) || {};
    if (o.mode == null) throw new Error('Pick a card and a video format first.');
    const size = await invokeFn('decklink_start', { id: o.id, device: o.device | 0, mode: o.mode, keying: !!o.keying, fps: o.fps || 30 });
    window.KairoCapture?.open(o.id, size.width, size.height);
    window.KairoNativeOutputs?.pushToOne?.('decklink', o.id); // where it draws the words itself
    return;
  }
  await invokeFn(`${kind}_start`, args);
  window.KairoCapture?.open(args.id, args.width, args.height);
}
async function nativeStop(invokeFn, kind, id) {
  window.KairoCapture?.close(id);
  await invokeFn(`${kind}_stop`, { id });
}

function nativeSenderLabel() {
  return document.documentElement.classList.contains('platform-win32') ? 'Spout' : 'Syphon';
}
function outputTypeLabel(type) {
  return window.KairoScreens.typeName(type, nativeSenderLabel());
}

// Entry point — called from loadSettings and from every add/remove/rename
// action below. Replaces the old renderOutputThemePickers/
// renderOutputLayerPickers/renderDisplayOutputs/renderNdiOutputs/
// renderSyphonOutputs — one function per concern, all folded into the two
// halves of this one list+detail pair now.
// Once settings are read: the Monitor follows the outputs there are, and saved senders start again.
function startOutputs() {
  if (!selectedOutputId) selectedOutputId = PRIMARY_DISPLAY;
  autoResumeNativeOutputs();
  outputsChanged();
}

// An output was added, removed, switched or renamed: Settings → Outputs, the Routing window and Room → Screens all show the
// same saved outputs, so whichever is open is drawn again.
function outputsChanged() {
  window.KairoService?.refreshSlideFit?.();
  renderOutputControlMatrix();
  renderOutputsPane();
  window.KairoShow?.outputsChanged?.();
  refreshMonitor();   // the big preview's list of screens follows (it loads a new copy only when the screen shown changed)
}

// Settings → Outputs: one card per output, with its settings and what it shows (settings_redesign.js folds and pictures them).
// The everyday page; canvases, moods and the room are in Room → Screens. `openId`: the card to open, for one just added.
function renderOutputsPane(openId) {
  const host = document.getElementById('outputs-detail');
  if (!host || document.getElementById('settings-modal')?.classList.contains('hidden')) return;
  const map = outputLayerMap(), textOnly = outputTextOnlyMap();
  host.replaceChildren(...allConfiguredOutputs().map((o) => {
    const card = document.createElement('section');
    card.className = 'out-card';
    card.dataset.outputId = o.id;
    card.dataset.type = o.type;
    if (o.id === openId) card.dataset.openNow = '';
    if (o.type === 'display') renderDisplayDetail(card, o);
    else if (o.type === 'obs') renderObsDetail(card, o);
    else if (o.type === 'decklink') renderDeckLinkDetail(card, o);
    else renderNativeOutputDetail(card, o);
    if (o.type !== 'obs') card.appendChild(outputSwitchCard(o, map, textOnly));
    return card;
  }));
}
function openOutputsSettings() {
  showSettingsPane('outputs');
}
document.getElementById('settings-btn')?.addEventListener('click', () => setTimeout(renderOutputsPane, 0));
document.getElementById('outputs-routing-btn')?.addEventListener('click', () => window.KairoShow?.openRouting());
document.getElementById('outputs-advanced-btn')?.addEventListener('click', () => window.KairoShow?.openRoom());
// "Add a screen" opens the same window as Room → Screens → Add a screen; the new output is then picked and drawn here.
document.getElementById('outputs-add-btn')?.addEventListener('click', () => {
  window.KairoShow?.openAddScreen(() => {
    renderOutputsPane(selectedOutputId);
    document.querySelector(`#outputs-detail .out-card[data-output-id="${CSS.escape(selectedOutputId)}"]`)?.scrollIntoView({ block: 'nearest' });
  });
});

// Any NDI/Syphon output saved as enabled starts itself once, on the first
// real render after settings load — matches how the old per-type card
// rendering used to auto-resume every enabled row, and how External
// Display's own auto-reopen already works (wireExternalDisplayStatus).
// One-shot: startOutputs runs again when settings are reloaded (every
// add/remove/rename), which must NOT re-trigger a start() on an output
// the operator may have deliberately stopped since launch.
let nativeOutputsAutoResumeDone = false;
function autoResumeNativeOutputs() {
  if (nativeOutputsAutoResumeDone) return;
  nativeOutputsAutoResumeDone = true;
  const invokeFn = window.__TAURI__?.core?.invoke || window.__TAURI__?.invoke;
  if (!invokeFn) return;
  for (const kind of ['ndi', 'syphon', 'decklink']) {
    for (const o of nativeOutputsOf(kind)) {
      if (!o.enabled) continue;
      nativeStart(invokeFn, kind, {
        id: o.id, sourceName: o.sourceName || 'KAIRO Scripture',
        width: o.width || 1920, height: o.height || 1080,
      })
        .then(() => {
          // Sending now: drop an error saved by an earlier launch.
          if (o.lastError) updateNativeOutput(kind, o.id, { lastError: null });
          window.kairoProblemCleared?.(`native-${o.id}`);
          window.KairoNativeOutputs?.pushToOne?.(kind, o.id);
          outputsChanged();
        })
        .catch(err => {
          // It stays switched on (it is tried again next launch), but it isn't sending: say so
          // on the output and in the problem strip, instead of looking on while the receiving app gets nothing.
          console.warn(`[${kind}] auto-resume failed:`, err);
          const msg = String(err && err.message || err || 'unknown error').replace(/^Error:\s*/, '');
          updateNativeOutput(kind, o.id, { lastError: msg });
          window.kairoProblem?.(`${o.name || kind.toUpperCase()} isn't sending: ${msg}`, `native-${o.id}`);
          outputsChanged();
        });
    }
  }
}

// The on/off switch embedded directly in each list row (see its own call
// site's comment above). Reuses the exact enable/disable logic each detail
// panel's own toggle/Start-Stop button already has — one real
// implementation per output type, called from two places, not duplicated.
// Whether an output is actually ON right now — the same per-type check
// buildOutputRowToggle's own `input.checked` logic below already
// determines, factored out so other callers (the pop-out and the screens switch) don't
// re-derive it a second way.
function isOutputEnabled(o) {
  if (o.type === 'obs') return settings.obsEnabled === true;
  if (o.type === 'display') return !!outputScreenMap()[o.id];
  return !!o.raw?.enabled; // ndi/syphon
}

function buildOutputRowToggle(o) {
  const label = document.createElement('label');
  label.className = 'output-toggle';
  label.title = `On: send to this ${outputTypeLabel(o.type)} output`;
  const input = document.createElement('input');
  input.type = 'checkbox';
  const track = document.createElement('span');
  track.className = 'output-toggle-track';
  label.appendChild(input); label.appendChild(track);
  // Never let the toggle's own click also select the row underneath it —
  // both fire on the same event otherwise (label click bubbles to row).
  label.addEventListener('click', (e) => e.stopPropagation());

  if (o.type === 'obs') {
    input.checked = isOutputEnabled(o);
    input.addEventListener('change', () => {
      settings.obsEnabled = input.checked;
      saveSettingsPatch({ obsEnabled: input.checked });
      outputsChanged();
    });
    return label;
  }

  if (o.type === 'display') {
    // "On" mirrors picking a real screen in the Physical Screen select;
    // "off" mirrors picking "None — don't output here". Reuses the exact
    // assign/open/close sequence buildScreenSelect's own change handler
    // already does, rather than a second parallel implementation.
    input.checked = isOutputEnabled(o);
    input.addEventListener('change', () => {
      if (input.checked) {
        // The screen it was given before, else the first EXTERNAL screen.
        // With nothing plugged in it used to take cachedScreens[0] — this
        // Mac's own screen — and open there fullscreen and always on top,
        // over Kairo itself (owner, 2026-10-01: "it defaults to my mac
        // display because nothing is connected"). This Mac's screen is
        // still there to pick, deliberately, under Physical screen.
        // The screen it was on when it was switched off, if that is still connected; else a
        // connected external screen no other output is using; else any external one.
        const taken = new Set(displayOutputs().filter(d => d.id !== o.id).map(d => outputScreenMap()[d.id]).filter(Boolean).map(a => `${a.left},${a.top},${a.width},${a.height}`));
        const key = (x) => `${x.left},${x.top},${x.width},${x.height}`;
        const external = cachedScreens.filter(x => !x.isPrimary);
        const s = outputScreenMap()[o.id]
          || liveScreenFor(lastDisplayScreen[o.id], o.id)
          || external.find(x => !taken.has(key(x)))
          || external[0];
        if (!s) {
          input.checked = false;
          noScreenNoticeFor = o.id;
          selectedOutputId = o.id;
          outputsChanged();
          return;
        }
        setOutputScreen(o.id, { name: s.name || '', width: s.width, height: s.height, left: s.left, top: s.top });
        if (typeof openDisplayOutput === 'function') openDisplayOutput({ id: o.id, name: o.id });
      } else {
        switchOffDisplay(o.id);
      }
      outputsChanged();
    });
    return label;
  }

  // ndi/syphon
  const kind = o.type;
  input.checked = isOutputEnabled(o);
  input.addEventListener('change', async () => {
    const invokeFn = window.__TAURI__?.core?.invoke || window.__TAURI__?.invoke;
    if (!invokeFn) { input.checked = false; toast(`${outputTypeLabel(kind)} not available (run inside the app)`, 'error'); return; }
    if (input.checked) {
      try {
        await nativeStart(invokeFn, kind, {
          id: o.id, sourceName: o.raw.sourceName || 'KAIRO Scripture',
          width: o.raw.width || 1920, height: o.raw.height || 1080,
        });
        updateNativeOutput(kind, o.id, { enabled: true, lastError: null });
        window.kairoProblemCleared?.(`native-${o.id}`);
        window.KairoNativeOutputs?.pushToOne?.(kind, o.id);
      } catch (e) {
        input.checked = false;
        // The native side's reason (e.g. "NDI runtime not found") is shown in the output's own
        // detail panel too (renderNativeOutputDetail), so the switch never just flips back.
        const msg = String(e && e.message || e || 'unknown error').replace(/^Error:\s*/, '');
        updateNativeOutput(kind, o.id, { enabled: false, lastError: msg });
        if (kind === 'ndi' && /runtime not found/i.test(msg)) selectedOutputId = o.id; // show the download offer
        toast(`${outputTypeLabel(kind)} failed: ` + msg, 'error');
      }
    } else {
      try { await nativeStop(invokeFn, kind, o.id); } catch (err) { kairoLogFailure('native-stop-failed', { kind, id: o.id })(err); }
      updateNativeOutput(kind, o.id, { enabled: false });
    }
    outputsChanged();
  });
  return label;
}

// Audience Screens On/Off and Stage Screens On/Off (⌘1, ⌘2): every screen of a kind switched together, with the same switches
// Settings → Outputs has. Audience is every screen but the Monitors, Stage is the Monitors. Nothing is added, removed or
// changed: the screens that were on are remembered (also across a restart) and are the ones switched back on. DeckLink and
// OBS are not switched: they need their card or program set up, not just a switch.
const SCREENS_KEPT_KEY = 'kairo-screens-switched-off';
const screensOf = (group) => allConfiguredOutputs().filter(o => ['display', 'ndi', 'syphon'].includes(o.type) && (group === 'stage') === !!o.monitor);
const keptScreens = (group) => window.KairoScreens.keptScreens(localStorage.getItem(SCREENS_KEPT_KEY), group);
function keepScreens(group, entries) {
  try { localStorage.setItem(SCREENS_KEPT_KEY, window.KairoScreens.withKeptScreens(localStorage.getItem(SCREENS_KEPT_KEY), group, entries)); } catch {}   // storage full: the next press finds none to bring back
}
// The same press can arrive twice, from the menu's accelerator and from the in-app key; the second must not undo the first.
const screensGate = { audience: stepGate(), stage: stepGate() };
function toggleScreens(group) {
  if (!screensGate[group]()) return;
  const name = group === 'stage' ? 'Stage' : 'Audience';
  const flip = (o, on) => { const box = buildOutputRowToggle(o).querySelector('input'); box.checked = on; box.dispatchEvent(new Event('change')); };
  const running = screensOf(group).filter(isOutputEnabled);
  if (running.length) {
    // Switching a display off forgets its screen, so each is noted first.
    keepScreens(group, running.map(o => ({ id: o.id, screen: outputScreenMap()[o.id] || null })));
    running.forEach(o => flip(o, false));
    return;
  }
  const kept = keptScreens(group);
  const back = screensOf(group).filter(o => kept.some(k => k.id === o.id));
  if (!back.length) { window.kairoNotice?.({ text: `No ${name.toLowerCase()} screens were on. Switch them on under Room → Screens.` }); return; }
  back.forEach(o => {
    // Back on the screen it had, when that is still connected; otherwise the switch picks one as it always has.
    const saved = kept.find(k => k.id === o.id).screen;
    if (saved && o.type === 'display' && liveScreenFor(saved, o.id)) setOutputScreen(o.id, saved);
    flip(o, true);
  });
}

// ── Audio Output ──────────────────────────────────────────────────────────
// Sound from video on the Media layer plays through whichever screen shows it,
// which for an HDMI display means the HDMI cable. This entry sends it to a
// different device instead — a speaker, a mixer, this computer's own speakers.
// The choice is applied in display.html via setSinkId (see /api/service/
// audio-output); an engine that can't route sound says so here.

function mediaOutputRoutable() {
  return typeof HTMLMediaElement !== 'undefined' && typeof HTMLMediaElement.prototype.setSinkId === 'function';
}
function savedMediaOutput() {
  try { return localStorage.getItem(MEDIA_OUTPUT_KEY) || ''; } catch { return ''; }
}
function setMediaOutput(deviceId) {
  try { localStorage.setItem(MEDIA_OUTPUT_KEY, deviceId || ''); } catch {}
  fetch(`${SERVER}/api/service/audio-output`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId: deviceId || null }),
  }).catch(kairoLogFailure('audio-output-failed'));
}
const MEDIA_VOLUME_KEY = 'kairo-media-volume';
function savedMediaVolume() {
  try { const v = parseInt(localStorage.getItem(MEDIA_VOLUME_KEY) || '', 10); return v >= 0 && v <= 100 ? v : 100; } catch { return 100; }
}
function setMediaVolume(pct) {
  try { localStorage.setItem(MEDIA_VOLUME_KEY, String(pct)); } catch {}
  const bar = document.getElementById('media-volume');
  if (bar) bar.value = String(pct); // the transport bar's slider follows
  fetch(`${SERVER}/api/service/media-control`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'volume', value: pct / 100 }),
  }).catch(() => {});   // problems.js reports a failed one
}
async function mediaOutputDevices() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(d => d.kind === 'audiooutput' && d.deviceId);
  } catch (err) { kairoLogFailure('audio-outputs-list-failed')(err); return []; }
}

// Background music: sound that plays on its own, apart from slides and video.
function renderAudioLaneGroup(host) {
  const lane = window.KairoAudioLane;
  if (!lane) return;
  const g = detailGroup('Background music');

  const list = document.createElement('div');
  list.className = 'al-tracks';

  // Add first, above the tracks it adds to (as every Add in Settings).
  const add = document.createElement('button');
  add.type = 'button'; add.className = 'modal-btn secondary'; add.textContent = '+ Add music';
  const file = document.createElement('input');
  file.type = 'file'; file.accept = 'audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac,.aif,.aiff'; file.multiple = true; file.style.display = 'none';
  const msg = document.createElement('p');
  msg.className = 'setting-hint';
  add.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const r = await lane.upload(file.files); file.value = '';
    msg.textContent = r.failed.length ? r.failed.join(' \u00b7 ') : '';
  });
  g.append(add, file, msg, list);

  const mk = (label, control) => { const r = document.createElement('div'); r.className = 'al-row'; const l = document.createElement('span'); l.textContent = label; r.append(l, control); return r; };
  const pill = (onChange) => {
    const wrap = document.createElement('label'); wrap.className = 'output-toggle';
    const input = document.createElement('input'); input.type = 'checkbox';
    input.addEventListener('change', () => onChange(input.checked));
    wrap.append(input, Object.assign(document.createElement('span'), { className: 'output-toggle-track' }));
    return { wrap, input };
  };
  const loop = document.createElement('select'); loop.className = 'setting-input';
  [['off', 'Stop'], ['all', 'Repeat all'], ['one', 'Repeat one']].forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; loop.appendChild(o); });
  loop.addEventListener('change', () => lane.setLoop(loop.value));
  const fade = document.createElement('input'); fade.type = 'number'; fade.min = '0'; fade.max = '10'; fade.step = '0.5'; fade.className = 'setting-input'; fade.style.width = '70px';
  fade.addEventListener('change', () => lane.setFade(fade.value));
  const duckPill = pill((on) => lane.setDuckOn(on));
  const autoPill = pill((on) => lane.setAutostart(on));
  const duck = duckPill.input, auto = autoPill.input;
  const dev = document.createElement('select'); dev.className = 'setting-input';
  dev.addEventListener('change', () => lane.setDevice(dev.value));
  g.append(
    mk('After a track', loop),
    mk('Fade (seconds)', fade),
    mk('Lower under video', duckPill.wrap),
    mk('Start when Kairo opens', autoPill.wrap),
    mk('Play on', dev),
  );
  host.appendChild(g);

  const fillDevices = async () => {
    dev.innerHTML = '';
    const d0 = document.createElement('option'); d0.value = ''; d0.textContent = 'Same as media output'; dev.appendChild(d0);
    (await mediaOutputDevices()).forEach(d => { const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || `Output ${d.deviceId.slice(0, 6)}`; dev.appendChild(o); });
    dev.value = lane.device();
    dev.disabled = !mediaOutputRoutable();
  };
  const draw = (st) => {
    if (!list.isConnected) { off(); return; }
    loop.value = st.loop; fade.value = String(st.fadeSec); duck.checked = st.duckOn; auto.checked = st.autostart;
    list.innerHTML = '';
    if (!lane.tracks.length) { const e = document.createElement('p'); e.className = 'setting-hint'; e.textContent = 'No tracks.'; list.appendChild(e); return; }
    lane.tracks.forEach((t, i) => {
      const row = document.createElement('div');
      row.className = 'al-track' + (i === st.index ? ' current' : '');
      const play = document.createElement('button'); play.type = 'button'; play.className = 'ls-icon-btn';
      play.textContent = i === st.index && st.playing ? '\u23F8' : '\u25B6';
      play.addEventListener('click', () => (i === st.index ? lane.toggle() : lane.play(i)));
      const name = document.createElement('span'); name.className = 'al-track-name'; name.textContent = t.label;
      const del = document.createElement('button'); del.type = 'button'; del.className = 'ls-icon-btn'; del.title = 'Remove'; del.textContent = '\u2715';
      del.addEventListener('click', () => lane.remove(t.name));
      row.append(play, name, del);
      list.appendChild(row);
    });
  };
  const off = lane.onChange(draw);
  lane.refresh().then(() => draw(lane.state()));
  fillDevices();
}

// Settings → Audio holds sound in and out: the output half is drawn here.
function renderAudioOutputDetail(host) {
  const group = detailGroup('Video sound plays on');
  const row = document.createElement('div');
  row.className = 'audio-out-row';
  const sel = document.createElement('select');
  sel.className = 'setting-input';
  const refresh = document.createElement('button');
  refresh.type = 'button';
  refresh.className = 'modal-btn secondary audio-refresh-btn';
  refresh.title = 'Refresh device list';
  refresh.textContent = '\u21BB';
  row.append(sel, refresh);
  group.appendChild(row);
  const note = document.createElement('p');
  note.className = 'setting-hint';
  group.appendChild(note);
  host.appendChild(group);

  const volGroup = detailGroup('Video volume');
  const volRow = document.createElement('div');
  volRow.className = 'audio-out-row';
  const vol = document.createElement('input');
  vol.type = 'range'; vol.min = '0'; vol.max = '100'; vol.step = '1';
  vol.value = String(savedMediaVolume());
  vol.className = 'audio-out-volume';
  vol.setAttribute('aria-label', 'Media volume');
  const volVal = document.createElement('span');
  volVal.className = 'audio-out-volume-val';
  volVal.textContent = `${vol.value}%`;
  vol.addEventListener('input', () => { volVal.textContent = `${vol.value}%`; setMediaVolume(Number(vol.value)); });
  volRow.append(vol, volVal);
  volGroup.appendChild(volRow);
  host.appendChild(volGroup);

  renderAudioLaneGroup(host);

  const testBtn = document.createElement('button');
  testBtn.type = 'button';
  testBtn.className = 'modal-btn secondary';
  testBtn.textContent = 'Play test sound';
  host.appendChild(testBtn);

  const fill = async () => {
    const saved = savedMediaOutput();
    const devices = await mediaOutputDevices();
    sel.innerHTML = '';
    const dflt = document.createElement('option');
    dflt.value = ''; dflt.textContent = 'System default';
    sel.appendChild(dflt);
    devices.forEach(d => {
      const o = document.createElement('option');
      o.value = d.deviceId;
      o.textContent = d.label || `Output ${d.deviceId.slice(0, 6)}`;
      if (d.deviceId === saved) o.selected = true;
      sel.appendChild(o);
    });
    const routable = mediaOutputRoutable();
    sel.disabled = !routable;
    testBtn.disabled = !routable;
    note.textContent = routable ? '' : 'Can\u2019t pick a device here. Use your system Sound settings.';
  };
  sel.addEventListener('change', () => { setMediaOutput(sel.value); window.applyMediaSink?.(); outputsChanged(); });
  refresh.addEventListener('click', fill);
  testBtn.addEventListener('click', async () => {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const dest = ctx.createMediaStreamDestination();
      const el = new Audio();
      el.srcObject = dest.stream;
      if (sel.value && el.setSinkId) await el.setSinkId(sel.value);
      // A soft two-note chime (C then G, each with a gentle attack and a long fade), not a flat
      // beep: pleasant at a desk, and clear enough to hear on a far speaker.
      const t0 = ctx.currentTime + 0.05;
      [[523.25, 0], [783.99, 0.3]].forEach(([freq, at]) => {
        [[1, 0.2], [2, 0.05]].forEach(([mult, level]) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = freq * mult;
          gain.gain.setValueAtTime(0, t0 + at);
          gain.gain.linearRampToValueAtTime(level, t0 + at + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0005, t0 + at + 0.95);
          osc.connect(gain).connect(dest);
          osc.start(t0 + at);
          osc.stop(t0 + at + 1);
        });
      });
      await el.play();
      setTimeout(() => { el.pause(); ctx.close(); }, 1500);
    } catch (err) {
      note.textContent = `Couldn\u2019t play to that device: ${String(err && err.message || err)}`;
    }
  });
  fill();
}

// Every output is shown at once, one card each, so a change to any of them redraws the stack.
// Small local helpers shared by every detail-panel builder below — keeps
// each builder itself readable (just the fields that actually differ per
// type) instead of repeating this boilerplate four times.
function detailGroup(labelText) {
  const group = document.createElement('div');
  group.className = 'setting-group';
  const lbl = document.createElement('label');
  lbl.className = 'setting-label';
  lbl.textContent = labelText;
  group.appendChild(lbl);
  return group;
}

// Label beside the control instead of above it — owner: "to save space,
// can we not use the same theme picker from bible mode for outputs?" —
// a compact one-line row instead of detailGroup's stacked label+control,
// used for Theme specifically since the detail panel is already tight on
// vertical room with everything else an output needs.
function detailInlineGroup(labelText, controlEl) {
  const row = document.createElement('div');
  row.className = 'outputs-detail-inline-row';
  const lbl = document.createElement('label');
  lbl.className = 'setting-label';
  lbl.textContent = labelText;
  row.appendChild(lbl);
  row.appendChild(controlEl);
  return row;
}
// Owner: "on or off toggle should be on the far right of each output
// header. include indicator for each connection in the header as well.
// All displays" — title (left) → connection status (middle) → on/off
// toggle (far right, flex layout naturally pushes it there since title
// has flex:1), for every output type uniformly.
function detailTitle(text, statusEl, toggleEl) {
  const wrap = document.createElement('div');
  wrap.className = 'outputs-detail-header';
  const h = document.createElement('h3');
  h.className = 'outputs-detail-title';
  h.textContent = text;
  wrap.appendChild(h);
  if (statusEl) wrap.appendChild(statusEl);
  if (toggleEl) wrap.appendChild(toggleEl);
  return wrap;
}

// An output's Theme button on its own row, over the output's layers (NDI, DeckLink).
function themeRow(outputId) {
  const row = document.createElement('div');
  row.className = 'outputs-detail-inline-row outputs-theme-row';
  row.appendChild(buildThemeSelect(outputId));
  return row;
}

// The theme picker for an output: a dropdown whose rows carry a tiny preview
// of each theme (the same thumbnail the Slides/Bible theme picker and Theme
// Studio draw), which a native <select> can't show.
// The operator picks an output's theme, wherever the picker is. Screens sharing one picture across a canvas change together.
function pickOutputTheme(outputId, themeId) {
  const ids = outputsAcross()[outputId]?.members || [outputId];
  settings.outputThemes = { ...outputThemeMap(), ...Object.fromEntries(ids.map(id => [id, themeId])) };
  const patch = { outputThemes: settings.outputThemes };
  // Where the text was put by hand was measured on the old theme: kept, it would hold the new theme's words there too
  // (a split theme's right half, owner 19 Dec 2026). The rest of the screen's own text style stays.
  for (const id of ids) {
    const own = settings.screenStyles?.[id], words = own?.words;
    if (!words || !(words.box || words.place)) continue;
    const { box, place, ...rest } = words, { words: _, ...style } = own;
    const next = Object.keys(rest).length ? { ...style, words: rest } : style;
    patch.screenStyles = { ...(patch.screenStyles || settings.screenStyles) };
    if (Object.keys(next).length) patch.screenStyles[id] = next; else delete patch.screenStyles[id];
  }
  if (patch.screenStyles) settings.screenStyles = patch.screenStyles;
  saveSettingsPatch(patch);
  applyOutputThemes();
  if (patch.screenStyles) applyOutputStyles();   // or the screens would keep the old place until the next start
}
function buildThemeSelect(outputId) {
  return buildThemeDropdown({
    value: () => {
      const id = outputThemeMap()[outputId];
      return (looks.find(l => l.id === id) || defaultLook())?.id;
    },
    onPick: (id) => pickOutputTheme(outputId, id),
  });
}

// The theme picker everywhere a theme is chosen: the Bible bar's Theme button (palette icon, the
// chosen theme's name) opening the same grouped list with previews. `value()` returns the current
// theme id; `onPick(id)` applies a choice; `defaultLabel` adds a first row meaning "no theme of its
// own" (id ''). The button's refresh() repaints it after the value changes elsewhere.
const THEME_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="13.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="13.5" r="2.5"/><circle cx="8.5" cy="13.5" r="2.5"/><path d="M12 21a9 9 0 1 1 0-18"/></svg>';
// The order-of-service boards were built into the output page; they are Monitor themes now. A Monitor still pointing at one
// is read as its theme.
const SERVICE_BOARD_THEMES = { 'builtin:service-focus': 'monitor-service-focus', 'builtin:service-stacked': 'monitor-service-stacked' };
// `pool`: the themes to list when it isn't all of them (a look's screen themes).
function buildThemeDropdown({ value, onPick, defaultLabel, monitor = false, label = 'Theme', extra = [], pool = null }) {
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'ls-icon-btn ls-icon-btn-labeled svc-card-theme-btn theme-pick';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.innerHTML = THEME_ICON;
  const name = document.createElement('span');
  name.textContent = label;
  const chosen = document.createElement('span');
  chosen.className = 'ts-theme-thumb theme-pick-chosen';
  chosen.setAttribute('aria-hidden', 'true');
  trigger.append(name, chosen);
  const currentLook = () => looks.find(l => l.id === value()) || null;
  // The chosen theme shows as a small preview on the button; its name is in the tooltip.
  const paint = () => {
    const look = currentLook();
    chosen.hidden = !look;
    if (look) window.KairoService?.renderLookThumbnail(chosen, look);
    const builtin = extra.find(x => x.id === value());
    const label = look ? look.name : builtin ? builtin.label : (defaultLabel || name.textContent);
    const said = `${name.textContent}: ${label}`;
    trigger.title = said;
    trigger.setAttribute('aria-label', said);
  };
  const row = (look, label, id, active) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'svc-popover-item has-thumb' + (active ? ' active' : '');
    const thumb = document.createElement('div');
    thumb.className = 'ts-theme-thumb';
    if (look) window.KairoService.renderLookThumbnail(thumb, look);
    else thumb.classList.add('theme-pick-thumb-none');
    const lbl = document.createElement('span');
    lbl.textContent = label;
    b.append(thumb, lbl);
    b.addEventListener('click', () => {
      onPick(id);
      // The same output's picker can be on the page twice (the Screens inspector and the routing cards, which borrows it).
      document.querySelectorAll('.theme-pick').forEach(t => t.refresh && t.refresh());
      paint();
      window.KairoService.closePopover();
    });
    return b;
  };
  trigger.addEventListener('click', () => {
    const S = window.KairoService;
    S.openPopover(trigger, (pop) => {
      const current = currentLook();
      const list = document.createElement('div');
      list.className = 'svc-popover-list';
      if (defaultLabel) list.appendChild(row(null, defaultLabel, '', !current && !extra.some(x => x.id === value())));
      extra.forEach(x => list.appendChild(row(null, x.label, x.id, value() === x.id)));
      list.appendChild(S.buildThemeTree(pool ? pool() : looks, (l) => row(l, l.name, l.id, !!current && l.id === current.id), current && current.id, { monitor }));
      pop.appendChild(list);
    });
  });
  paint();
  trigger.refresh = paint;
  return trigger;
}

function renderDisplayDetail(host, o) {
  // Connection indicator in the header (owner: "include indicator for
  // each connection in the header as well. All displays"). Primary gets
  // the real live dot wireExternalDisplayStatus's refresh() re-renders
  // this whole panel to update (see its own comment) — 'external-detail-*'
  // ids, distinct from the list row's 'external-header-*' ones since both
  // exist in the DOM at once. Extra displays don't have their own live
  // poller (only the primary's list_monitors call is polled) — reflects
  // "is a screen currently assigned" instead, which is exactly as
  // accurate and needs no separate polling loop.
  const statusEl = document.createElement('span');
  statusEl.className = 'native-output-status';
  if (o.primary) {
    const dot = document.createElement('span');
    dot.className = 'bs-dot';
    dot.id = 'external-detail-dot';
    dot.classList.toggle('connected', cachedScreens.length > 1 || !!outputScreenMap()[o.id]);
    statusEl.id = 'external-detail-status';
    statusEl.textContent = displayStatusFor(o.id) || (cachedScreens.length > 1 ? 'External display connected' : 'No external display connected');
    statusEl.prepend(dot);
  } else {
    const assigned = !!outputScreenMap()[o.id];
    statusEl.textContent = assigned ? (displayStatusFor(o.id) || 'Display chosen') : 'No display chosen';
    statusEl.dataset.displayStatus = o.id;
    statusEl.classList.toggle('is-active', assigned);
    const dot = document.createElement('span');
    dot.className = 'bs-dot';
    dot.dataset.assignedDot = o.id;
    dot.classList.toggle('connected', assigned);
    statusEl.prepend(dot);
  }
  host.appendChild(detailTitle(o.name, statusEl, buildOutputRowToggle(o)));

  if (noScreenNoticeFor === o.id && !outputScreenMap()[o.id]) {
    const note = document.createElement('p');
    note.className = 'setting-hint outputs-detail-notice';
    note.setAttribute('role', 'status');
    note.textContent = 'No external display is connected, so nothing was opened. Plug one in and switch this on again — or pick This Mac’s screen under Physical screen to see the output here.';
    host.appendChild(note);
  }

  // Renameable — the primary display included (owner: "users should be
  // able to rename each output"), stored separately from extras since it
  // isn't itself an entry in the extraDisplays array.
  const nameGroup = detailGroup('Name');
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'setting-input';
  nameInput.value = o.name;
  nameInput.addEventListener('change', () => {
    const newName = nameInput.value.trim() || o.name;
    if (o.primary) {
      settings.primaryDisplayName = newName;
      saveSettingsPatch({ primaryDisplayName: newName });
    } else {
      const list = extraDisplays().map(x => x.id === o.id ? { ...x, name: newName } : x);
      settings.extraDisplays = list;
      saveSettingsPatch({ extraDisplays: list });
    }
    outputsChanged();
  });
  nameGroup.appendChild(nameInput);
  host.appendChild(nameGroup);

  const screenGroup = detailGroup('Physical screen');
  const screenSel = buildScreenSelect(o.id);
  screenGroup.appendChild(screenSel);
  host.appendChild(screenGroup);

  // What the screen is running at now, read from the system on every display check.
  const resGroup = detailGroup('Resolution');
  const resInput = document.createElement('input');
  resInput.type = 'text';
  resInput.readOnly = true;
  resInput.className = 'setting-input';
  resInput.dataset.resolutionFor = o.id;
  const res = displayResolutionOf(o.id);
  resInput.value = res.text;
  resInput.title = res.why;
  resInput.setAttribute('aria-label', `Resolution of ${o.name}`);
  resGroup.appendChild(resInput);
  host.appendChild(resGroup);

  const identifyBtn = document.createElement('button');
  identifyBtn.type = 'button';
  identifyBtn.className = 'modal-btn secondary';
  identifyBtn.textContent = 'Identify screens';
  identifyBtn.style.marginBottom = '4px';
  identifyBtn.addEventListener('click', () => identifyScreen(screenSel.value === '' ? null : Number(screenSel.value)));
  host.appendChild(identifyBtn);

  if (o.monitor) {
    // Its own layout, words only — no theme or key to choose.
    const about = document.createElement('p');
    about.className = 'setting-hint monitor-about';
    about.textContent = 'For whoever is up front: what’s on screen now with the next slide right under it, the time, the part countdown, and any message you send from Monitor message under the preview. A single scripture called out shows on its own. Or pick an order of service layout: what’s running, its time left, and what’s next.';
    host.appendChild(about);
    // Its layout: the built-in one, or a Monitor layout made in Theme Studio.
    const layoutRow = document.createElement('div');
    layoutRow.className = 'outputs-detail-inline-row outputs-theme-row';
    host.appendChild(layoutRow);
    layoutRow.appendChild(buildThemeDropdown({
      value: () => { const v = (settings.monitorLooks || {})[o.id] || ''; return SERVICE_BOARD_THEMES[v] || v; },
      onPick: (id) => {
        settings.monitorLooks = { ...(settings.monitorLooks || {}), [o.id]: id || null };
        saveSettingsPatch({ monitorLooks: settings.monitorLooks });
        applyMonitorLooks();
      },
      defaultLabel: 'Built-in',
      monitor: true,
      label: 'Theme',
    }));
    const how = document.createElement('p');
    how.className = 'setting-hint monitor-how';
    how.textContent = 'Make your own in Theme Studio: New → New monitor theme.';
    host.appendChild(how);
  } else {
    // The Theme button (it says Theme itself) on the keying row.
    const looksRow = detailInlineGroup('Keying', buildKeyingSelect(o.id));
    looksRow.prepend(buildThemeSelect(o.id));
    looksRow.classList.add('outputs-theme-row');
    host.appendChild(looksRow);
    host.appendChild(fitRow(o.id, 'Scaling'));
    }
  appendOutputLayersSection(host, o.id);

  // The last Monitor is the basic one (see seedMonitorOutput): it stays.
  if (!o.primary && !(o.monitor && monitorOutputs().length <= 1)) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'modal-btn secondary display-output-del';
    del.textContent = 'Remove screen';
    del.addEventListener('click', () => {
      // Its window goes too: nothing else would close it once the output is gone.
      if (typeof closeDisplayWindow === 'function') closeDisplayWindow(`kairo-${o.id}`);
      displaysWaiting.delete(o.id);
      settings.extraDisplays = extraDisplays().filter(x => x.id !== o.id);
      const screens = { ...outputScreenMap() }; delete screens[o.id];
      settings.outputScreens = screens;
      const themes = { ...outputThemeMap() }; delete themes[o.id];
      const layers = { ...outputLayerMap() }; delete layers[o.id];
      settings.outputThemes = themes; settings.outputLayers = layers;
      saveSettingsPatch({ extraDisplays: settings.extraDisplays, outputScreens: screens, outputThemes: themes, outputLayers: layers });
      selectedOutputId = PRIMARY_DISPLAY;
      applyOutputThemes(); applyOutputLayers(); applyOutputModes();
      outputsChanged();
    });
    host.appendChild(del);
  }
}

// OBS: its own Browser Source shows a whole output from one link, with nothing to install (the
// default, owner 29 Nov 2026). Words pushed into an OBS text source over its WebSocket come second,
// below, with their own switch.
function renderObsDetail(host, o) {
  host.appendChild(detailTitle(o.name));

  const nameGroup = detailGroup('Name');
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.className = 'setting-input';
  nameInput.value = o.name;
  nameInput.addEventListener('change', () => {
    settings.obsName = nameInput.value.trim() || o.name;
    saveSettingsPatch({ obsName: settings.obsName });
    outputsChanged();
  });
  nameGroup.appendChild(nameInput);
  host.appendChild(nameGroup);

  // Which output the link shows: one of the screens or Monitors.
  const shown = () => (displayOutputs().some(d => d.id === settings.obsLinkOutput) ? settings.obsLinkOutput : PRIMARY_DISPLAY);
  const pick = document.createElement('select');
  pick.className = 'setting-input';
  for (const d of displayOutputs()) {
    const opt = document.createElement('option');
    opt.value = d.id;
    opt.textContent = d.name;
    pick.appendChild(opt);
  }
  pick.value = shown();
  pick.addEventListener('change', () => { settings.obsLinkOutput = pick.value; saveSettingsPatch({ obsLinkOutput: pick.value }); });
  appendObsLinkSection(host, shown, { label: 'Browser Source', control: detailInlineGroup('Shows', pick) });

  const words = document.createElement('div');
  words.className = 'outputs-obs-words';
  const switchRow = document.createElement('div');
  switchRow.className = 'setting-switch-row';
  const switchText = document.createElement('div');
  switchText.className = 'setting-switch-text';
  const switchLabel = document.createElement('label');
  switchLabel.className = 'setting-label';
  switchLabel.textContent = 'Words only, into an OBS text source';
  const switchHint = document.createElement('p');
  switchHint.className = 'setting-hint';
  switchHint.textContent = 'Sends the verse as plain text over OBS’s WebSocket.';
  switchText.append(switchLabel, switchHint);
  switchRow.append(switchText, buildOutputRowToggle(o));
  words.appendChild(switchRow);
  host.appendChild(words);
  if (!settings.obsEnabled) return;

  const urlGroup = detailGroup('URL');
  const urlInput = document.createElement('input');
  urlInput.type = 'text';
  urlInput.className = 'setting-input';
  urlInput.placeholder = 'ws://localhost:4455';
  urlInput.value = settings.obsUrl || '';
  urlInput.addEventListener('change', () => { settings.obsUrl = urlInput.value || 'ws://localhost:4455'; saveSettingsPatch({ obsUrl: settings.obsUrl }); });
  urlGroup.appendChild(urlInput);
  words.appendChild(urlGroup);

  const passGroup = detailGroup('Password');
  const passInput = document.createElement('input');
  passInput.type = 'password';
  passInput.className = 'setting-input';
  passInput.placeholder = 'Leave blank if no password';
  passInput.value = settings.obsPassword || '';
  passInput.addEventListener('change', () => { settings.obsPassword = passInput.value || ''; saveSettingsPatch({ obsPassword: settings.obsPassword }); });
  passGroup.appendChild(passInput);
  words.appendChild(passGroup);

  const srcGroup = detailGroup('Text Source Name');
  const srcInput = document.createElement('input');
  srcInput.type = 'text';
  srcInput.className = 'setting-input';
  srcInput.placeholder = 'Scripture';
  srcInput.value = settings.obsTextSource || '';
  srcInput.addEventListener('change', () => { settings.obsTextSource = srcInput.value || 'Scripture'; saveSettingsPatch({ obsTextSource: settings.obsTextSource }); });
  srcGroup.appendChild(srcInput);
  words.appendChild(srcGroup);

  // Its connection, shown beside Test (the ids updateOBSHeaderStatus writes to).
  const testRow = document.createElement('div');
  testRow.style.cssText = 'display:flex;align-items:center;gap:8px;';
  const testBtn = document.createElement('button');
  testBtn.type = 'button';
  testBtn.className = 'modal-btn secondary';
  testBtn.textContent = 'Test';
  const statusEl = document.createElement('span');
  statusEl.className = 'native-output-status';
  const dot = document.createElement('span');
  dot.className = 'bs-dot';
  dot.id = 'obs-detail-dot';
  const statusText = document.createElement('span');
  statusText.id = 'obs-detail-status-text';
  statusText.textContent = 'Checking…';
  statusEl.append(dot, statusText);
  const testStatusEl = document.createElement('span');
  testStatusEl.style.cssText = 'font-size:11px;color:var(--text-2);';
  testBtn.addEventListener('click', () => testObsConnection(testStatusEl, testBtn));
  testRow.append(testBtn, statusEl, testStatusEl);
  words.appendChild(testRow);
  pollOBSStatus(); // one immediate check so this fresh dot isn't stuck on "Checking…" until the next 5s tick
}

// NDI/Syphon detail panel — name, network source name, resolution,
// enable toggle, theme, layers, remove. Owner: "have an add button at the
// top, so the user can define what kind of output they want with screen
// resolution" — width/height live here, editable any time, not just at
// creation (the "add" flow just seeds sensible 1920x1080 defaults).
// NDI with no runtime on this computer: Kairo fetches NDI's own free runtime
// from NDI (kairo-server ndi_runtime.rs — signature-checked, no installer on a
// Mac), then turns the output on. One click; on Windows, one permission prompt.
function buildNdiRuntimeOffer(o, invokeFn) {
  const box = document.createElement('div');
  box.className = 'ndi-offer';
  const lead = document.createElement('p');
  lead.innerHTML = '<strong>NDI needs a one-time download.</strong> Kairo fetches NDI’s free runtime straight from NDI (about 5 MB) — nothing else to install.';
  const fine = document.createElement('p');
  fine.className = 'setting-hint';
  fine.innerHTML = 'NDI® is a registered trademark of Vizrt NDI AB. Downloading accepts NDI’s licence terms (<a href="https://ndi.video" target="_blank" rel="noopener">ndi.video</a>).';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'modal-btn primary';
  btn.textContent = 'Download NDI and turn on';
  const note = document.createElement('span');
  note.className = 'setting-hint ndi-offer-note';
  box.append(lead, fine, btn, note);

  fetch(`${SERVER}/api/ndi/runtime`).then(r => r.json()).then(st => {
    if (!st.available) {
      btn.hidden = true;
      lead.innerHTML = '<strong>NDI isn’t installed.</strong> Install the free NDI runtime from <a href="https://ndi.video/tools/" target="_blank" rel="noopener">ndi.video</a>, then turn this output on.';
    } else if (st.platform === 'windows') {
      note.textContent = 'Windows will ask for permission once.';
    }
  }).catch(kairoLogFailure('ndi-runtime-status-failed'));   // the download offer stays as it is

  btn.addEventListener('click', async () => {
    btn.disabled = true;
    btn.textContent = 'Downloading…';
    note.textContent = '';
    try {
      await fetch(`${SERVER}/api/ndi/runtime/install`, { method: 'POST' });
      let st;
      for (let i = 0; i < 600; i++) {
        await new Promise(r => setTimeout(r, 500));
        st = await (await fetch(`${SERVER}/api/ndi/runtime`)).json();
        if (st.percent != null && st.running) btn.textContent = `Downloading… ${st.percent}%`;
        if (!st.running) break;
      }
      if (st?.error) throw new Error(st.error);
      btn.textContent = 'Turning on…';
      await nativeStart(invokeFn, 'ndi', { id: o.id, sourceName: o.raw.sourceName || 'KAIRO Scripture', width: o.raw.width || 1920, height: o.raw.height || 1080 });
      updateNativeOutput('ndi', o.id, { enabled: true, lastError: null });
      window.KairoNativeOutputs?.pushToOne?.('ndi', o.id);
    } catch (e) {
      btn.disabled = false;
      btn.textContent = 'Try again';
      note.textContent = String(e?.message || e).replace(/^Error:\s*/, '');
    }
    outputsChanged();
  });
  return box;
}

function renderNativeOutputDetail(host, o) {
  const kind = o.type; // 'ndi' | 'syphon'
  const raw = o.raw;
  const invokeFn = window.__TAURI__?.core?.invoke || window.__TAURI__?.invoke;

  const statusEl = document.createElement('span');
  statusEl.className = 'native-output-status';
  statusEl.classList.toggle('is-active', !!raw.enabled);
  const statusDot = document.createElement('span');
  statusDot.className = 'bs-dot' + (raw.enabled ? ' connected' : '');
  const statusText = document.createElement('span');
  statusText.textContent = raw.enabled ? 'Broadcasting' : (raw.lastError || 'Off');
  if (!raw.enabled && raw.lastError) {
    statusText.classList.add('output-status-error');
    // Long failure messages ("NDI runtime not found...") don't fit on the
    // same line as the title+toggle — wrap them onto their own full-width
    // line instead of overflowing past the panel's edge (see .has-error).
    statusEl.classList.add('has-error');
  }
  statusEl.appendChild(statusDot);
  statusEl.appendChild(statusText);
  // On/off toggle now lives in the header (owner: "toggle should be on
  // the far right of each output header") — the body's old separate
  // Start/Stop button is gone, buildOutputRowToggle's ndi/syphon case is
  // the one real implementation, shared with the list row's own toggle.
  host.appendChild(detailTitle(o.name, statusEl, buildOutputRowToggle(o)));
  if (kind === 'ndi' && !raw.enabled && /runtime not found/i.test(raw.lastError || '')) {
    host.appendChild(buildNdiRuntimeOffer(o, invokeFn));
  }

  const nameGroup = detailGroup('Name');
  const nameInput = document.createElement('input');
  nameInput.type = 'text'; nameInput.className = 'setting-input'; nameInput.value = raw.name || o.name;
  nameInput.addEventListener('change', () => {
    updateNativeOutput(kind, o.id, { name: nameInput.value.trim() || raw.name });
    outputsChanged();
  });
  nameGroup.appendChild(nameInput);
  host.appendChild(nameGroup);

  const srcGroup = detailGroup('Network source name');
  const srcInput = document.createElement('input');
  srcInput.type = 'text'; srcInput.className = 'setting-input'; srcInput.value = raw.sourceName || 'KAIRO Scripture';
  srcGroup.appendChild(srcInput);
  host.appendChild(srcGroup);

  const resGroup = detailGroup('Resolution');
  const resRow = document.createElement('div');
  resRow.style.cssText = 'display:flex;align-items:center;gap:6px;';
  const wInput = document.createElement('input');
  wInput.type = 'number'; wInput.className = 'setting-input'; wInput.min = '160'; wInput.max = '7680';
  wInput.value = raw.width || 1920; wInput.style.width = '90px';
  const xEl = document.createElement('span'); xEl.textContent = '×'; xEl.style.color = 'var(--text-3)';
  const hInput = document.createElement('input');
  hInput.type = 'number'; hInput.className = 'setting-input'; hInput.min = '90'; hInput.max = '4320';
  hInput.value = raw.height || 1080; hInput.style.width = '90px';
  resRow.appendChild(wInput); resRow.appendChild(xEl); resRow.appendChild(hInput);
  resGroup.appendChild(resRow);
  host.appendChild(resGroup);

  // Restart-with-new-settings debounce — the network name AND resolution
  // are only read at start() time (native texture/frame allocation), so
  // changing either while broadcasting means stop+start, same as before.
  let debounce = null;
  function scheduleRestart() {
    updateNativeOutput(kind, o.id, {
      sourceName: srcInput.value.trim() || 'KAIRO Scripture',
      width: Math.max(160, Number(wInput.value) || 1920),
      height: Math.max(90, Number(hInput.value) || 1080),
    });
    if (!raw.enabled) return;
    clearTimeout(debounce);
    debounce = setTimeout(async () => {
      if (!invokeFn) return;
      try { await nativeStop(invokeFn, kind, o.id); } catch {}   // restarting: it may not be running
      try {
        await nativeStart(invokeFn, kind, {
          id: o.id, sourceName: srcInput.value.trim() || 'KAIRO Scripture',
          width: Math.max(160, Number(wInput.value) || 1920), height: Math.max(90, Number(hInput.value) || 1080),
        });
        updateNativeOutput(kind, o.id, { lastError: null });
        window.kairoProblemCleared?.(`native-${o.id}`);
      } catch (err) {
        // The restart after a rename or size change failed: it is off now, not "on".
        const msg = String(err && err.message || err || 'unknown error').replace(/^Error:\s*/, '');
        updateNativeOutput(kind, o.id, { enabled: false, lastError: msg });
        outputsChanged();
        window.kairoProblem?.(`${srcInput.value.trim() || kind.toUpperCase()} stopped sending after the change: ${msg}`, `native-${o.id}`);
      }
    }, 600);
  }
  srcInput.addEventListener('input', scheduleRestart);
  wInput.addEventListener('change', scheduleRestart);
  hInput.addEventListener('change', scheduleRestart);

  host.appendChild(themeRow(o.id));
  host.appendChild(fitRow(o.id, 'Scaling'));

  appendOutputLayersSection(host, o.id);

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'modal-btn secondary display-output-del';
  del.textContent = `Remove this ${outputTypeLabel(kind)} output`;
  del.addEventListener('click', async () => {
    if (invokeFn && raw.enabled) { try { await nativeStop(invokeFn, kind, o.id); } catch (err) { kairoLogFailure('native-stop-failed', { kind, id: o.id })(err); } }
    const list = nativeOutputsOf(kind).filter(x => x.id !== o.id);
    settings[`${kind}Outputs`] = list;
    const themes = { ...outputThemeMap() }; delete themes[o.id];
    const layers = { ...outputLayerMap() }; delete layers[o.id];
    settings.outputThemes = themes; settings.outputLayers = layers;
    saveSettingsPatch({ [`${kind}Outputs`]: list, outputThemes: themes, outputLayers: layers });
    selectedOutputId = PRIMARY_DISPLAY;
    applyOutputThemes(); applyOutputLayers();
    outputsChanged();
  });
  host.appendChild(del);
}

// A Blackmagic DeckLink output: card, video format, keying, then the same
// theme/layers as any output. Frames are the output's captured theme
// (capture.rs), played at the format's own rate by decklink.rs.
let decklinkCache = null;
async function decklinkCards(refresh) {
  if (decklinkCache && !refresh) return decklinkCache;
  const invokeFn = window.__TAURI__?.core?.invoke || window.__TAURI__?.invoke;
  try { decklinkCache = invokeFn ? await invokeFn('decklink_list') : { ok: false, error: 'DeckLink works in the Kairo app.' }; }
  catch (e) { decklinkCache = { ok: false, error: String(e?.message || e) }; }
  return decklinkCache;
}

function renderDeckLinkDetail(host, o) {
  const raw = o.raw;
  const invokeFn = window.__TAURI__?.core?.invoke || window.__TAURI__?.invoke;
  const statusEl = document.createElement('span');
  statusEl.className = 'native-output-status';
  const dot = document.createElement('span');
  dot.className = 'bs-dot' + (raw.enabled ? ' connected' : '');
  const statusText = document.createElement('span');
  statusText.textContent = raw.enabled ? `On air · ${raw.modeName || ''}` : (raw.lastError || 'Off');
  if (!raw.enabled && raw.lastError) { statusText.classList.add('output-status-error'); statusEl.classList.add('has-error'); }
  statusEl.append(dot, statusText);
  host.appendChild(detailTitle(o.name, statusEl, buildOutputRowToggle(o)));

  const cardsBox = document.createElement('div');
  host.appendChild(cardsBox);
  cardsBox.textContent = 'Looking for DeckLink cards…';

  // Changing card/format/keying while on air restarts the output.
  const restartIfLive = async () => {
    const cur = decklinkOutputs().find(x => x.id === o.id);
    if (!cur?.enabled || !invokeFn) return;
    try { await nativeStop(invokeFn, 'decklink', o.id); } catch {}   // restarting: it may not be running
    try { await nativeStart(invokeFn, 'decklink', { id: o.id }); updateNativeOutput('decklink', o.id, { lastError: null }); }
    catch (e) { updateNativeOutput('decklink', o.id, { enabled: false, lastError: String(e?.message || e) }); }
    outputsChanged();
  };

  decklinkCards().then((info) => {
    cardsBox.innerHTML = '';
    if (!info?.ok || !(info.devices || []).length) {
      const p = document.createElement('p');
      p.className = 'setting-hint';
      p.innerHTML = info?.ok
        ? 'No DeckLink card found. Connect one (and install <a href="https://www.blackmagicdesign.com/support/family/capture-and-playback" target="_blank" rel="noopener">Blackmagic Desktop Video</a>), then '
        : `${escapeHtml(info?.error || 'DeckLink is unavailable.')} Install <a href="https://www.blackmagicdesign.com/support/family/capture-and-playback" target="_blank" rel="noopener">Blackmagic Desktop Video</a>, then `;
      const again = document.createElement('button');
      again.type = 'button'; again.className = 'modal-btn secondary dl-btn'; again.textContent = 'look again';
      again.addEventListener('click', () => { decklinkCache = null; outputsChanged(); });
      p.appendChild(again);
      cardsBox.appendChild(p);
      return;
    }
    const devices = info.devices;
    const dev = devices.find(d => d.index === raw.device) || devices[0];

    const cardGroup = detailGroup('Card');
    const cardSel = document.createElement('select');
    cardSel.className = 'setting-input';
    devices.forEach(d => { const op = document.createElement('option'); op.value = d.index; op.textContent = d.name; cardSel.appendChild(op); });
    cardSel.value = String(dev.index);
    cardGroup.appendChild(cardSel);
    cardsBox.appendChild(cardGroup);

    const modeGroup = detailGroup('Video format');
    const modeSel = document.createElement('select');
    modeSel.className = 'setting-input';
    const fillModes = (d) => {
      modeSel.innerHTML = '';
      const none = document.createElement('option'); none.value = ''; none.textContent = 'Choose a format…'; modeSel.appendChild(none);
      (d.modes || []).forEach(m => { const op = document.createElement('option'); op.value = m.id; op.textContent = `${m.name} (${m.width}×${m.height})`; modeSel.appendChild(op); });
      const cur = decklinkOutputs().find(x => x.id === o.id);
      modeSel.value = cur && cur.device === d.index && cur.mode != null ? String(cur.mode) : '';
    };
    fillModes(dev);
    modeGroup.appendChild(modeSel);
    const modeHint = document.createElement('p');
    modeHint.className = 'setting-hint';
    modeHint.textContent = 'Match your switcher or router (e.g. 1080p59.94, 1080i50).';
    modeGroup.appendChild(modeHint);
    cardsBox.appendChild(modeGroup);

    const keyGroup = document.createElement('div');
    keyGroup.className = 'setting-group setting-checks';
    const keyLabel = document.createElement('label');
    keyLabel.className = 'bs-check-label';
    const keyBox = document.createElement('input');
    keyBox.type = 'checkbox';
    keyBox.checked = !!raw.keying;
    const keyText = document.createElement('span');
    keyText.innerHTML = '<strong>Fill and key</strong><span class="setting-hint">The card puts out the graphics and a separate key signal, so a vision mixer can lay lower thirds over camera. Set the mixer’s key to pre-multiplied. Give this output a theme with a transparent background.</span>';
    keyLabel.append(keyBox, keyText);
    keyGroup.appendChild(keyLabel);
    const setKeyAvailable = (d) => {
      keyGroup.hidden = !d.keying;
      if (!d.keying && keyBox.checked) { keyBox.checked = false; updateNativeOutput('decklink', o.id, { keying: false }); }
    };
    setKeyAvailable(dev);
    cardsBox.appendChild(keyGroup);

    const saveMode = (d) => {
      const m = (d.modes || []).find(x => String(x.id) === modeSel.value);
      updateNativeOutput('decklink', o.id, m
        ? { device: d.index, deviceName: d.name, mode: m.id, modeName: m.name, width: m.width, height: m.height, fps: m.scale / m.duration }
        : { device: d.index, deviceName: d.name, mode: null, modeName: null });
    };
    cardSel.addEventListener('change', () => {
      const d = devices.find(x => String(x.index) === cardSel.value) || devices[0];
      fillModes(d); setKeyAvailable(d); saveMode(d); restartIfLive();
    });
    modeSel.addEventListener('change', () => {
      const d = devices.find(x => String(x.index) === cardSel.value) || devices[0];
      saveMode(d); restartIfLive();
    });
    keyBox.addEventListener('change', () => { updateNativeOutput('decklink', o.id, { keying: keyBox.checked }); restartIfLive(); });
  });

  host.appendChild(themeRow(o.id));
  host.appendChild(fitRow(o.id, 'Scaling'));
  appendOutputLayersSection(host, o.id);

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'modal-btn secondary display-output-del';
  del.textContent = 'Remove this DeckLink output';
  del.addEventListener('click', async () => {
    if (invokeFn && raw.enabled) { try { await nativeStop(invokeFn, 'decklink', o.id); } catch (err) { kairoLogFailure('native-stop-failed', { kind: 'decklink', id: o.id })(err); } }
    const list = decklinkOutputs().filter(x => x.id !== o.id);
    const themes = { ...outputThemeMap() }; delete themes[o.id];
    const layers = { ...outputLayerMap() }; delete layers[o.id];
    settings.decklinkOutputs = list; settings.outputThemes = themes; settings.outputLayers = layers;
    saveSettingsPatch({ decklinkOutputs: list, outputThemes: themes, outputLayers: layers });
    selectedOutputId = PRIMARY_DISPLAY;
    applyOutputThemes(); applyOutputLayers();
    outputsChanged();
  });
  host.appendChild(del);
}

function updateNativeOutput(kind, id, patch) {
  const list = nativeOutputsOf(kind).map(x => x.id === id ? { ...x, ...patch } : x);
  settings[`${kind}Outputs`] = list;
  saveSettingsPatch({ [`${kind}Outputs`]: list });
  if ('enabled' in patch && typeof refreshMonitor === 'function') refreshMonitor();
}

// Adds an output of one kind and picks it. Called by the add window (show_studio.js), from Settings → Outputs and from Screens.
// `own` is what was chosen for it: { name, size, screen } and, for a sender, its own fields (sourceName, device…).
function addOutput(type, own = {}) {
  const { name, size, screen, ...fields } = own;
  const add = (key, list, item, apply) => {
    settings[key] = [...list, item];
    saveSettingsPatch({ [key]: settings[key] });
    selectedOutputId = item.id;
    apply?.();
  };
  if (type === 'display' || type === 'monitor') {
    const list = extraDisplays();
    const item = { id: genOutputId(type), name: name || newOutputName(type) };
    if (type === 'monitor') item.kind = 'monitor';
    add('extraDisplays', list, item, type === 'monitor' ? applyOutputModes : applyOutputThemes);
    if (size) setOutputResolution(item.id, size);   // before its screen, so it opens at this size
    if (screen) putOutputOnScreen(item.id, screen);
  } else if (type === 'decklink') {
    add('decklinkOutputs', decklinkOutputs(), { id: genOutputId('decklink'), name: name || newOutputName(type), device: 0, mode: null, keying: false, ...fields, enabled: true });
  } else {
    const { width, height } = size || { width: 1920, height: 1080 };
    add(`${type}Outputs`, nativeOutputsOf(type), { id: genOutputId(type), name: name || newOutputName(type), sourceName: 'KAIRO Scripture', ...fields, width, height, enabled: true });
  }
  outputsChanged();
  if (type !== 'display' && type !== 'monitor') startNewSender(type, selectedOutputId);
}
// A new sender is switched on, so it starts as its switch would. Where it can't start (no NDI runtime yet, no DeckLink card or
// video format chosen) it goes back to off with the reason on its card. Outside the app there is nothing to start: it stays on
// and starts when the app opens it.
async function startNewSender(kind, id) {
  const invokeFn = window.__TAURI__?.core?.invoke || window.__TAURI__?.invoke;
  const o = nativeOutputsOf(kind).find(x => x.id === id);
  if (!invokeFn || !o) return;
  try {
    await nativeStart(invokeFn, kind, { id, sourceName: o.sourceName || 'KAIRO Scripture', width: o.width || 1920, height: o.height || 1080 });
    window.KairoNativeOutputs?.pushToOne?.(kind, id);
  } catch (e) {
    const msg = String(e && e.message || e || 'unknown error').replace(/^Error:\s*/, '');
    updateNativeOutput(kind, id, { enabled: false, lastError: msg });
    toast(`${outputTypeLabel(kind)} failed: ` + msg, 'error');
  }
  outputsChanged();
}
// The name a new output starts with.
function newOutputName(type) {
  if (type === 'display') return `Display ${extraDisplays().filter(d => d.kind !== 'monitor').length + 2}`;
  if (type === 'monitor') { const n = extraDisplays().filter(d => d.kind === 'monitor').length; return n ? `Monitor ${n + 1}` : 'Monitor'; }
  if (type === 'decklink') { const n = decklinkOutputs().length; return n ? `DeckLink ${n + 1}` : 'DeckLink'; }
  return `${outputTypeLabel(type)} Output ${nativeOutputsOf(type).length + 1}`;
}

// Report whether a second screen is actually attached, so the operator knows
// whether "Open" will land on a projector or just stack on this monitor.
// Also refreshes cachedScreens from the Window Management API when
// available, which the per-output screen pickers (upsertPrimaryScreenPicker,
// buildScreenSelect) read synchronously once this resolves — resolution
// itself is no longer captured here; each output's screen is chosen
// explicitly instead (see outputScreenMap).
// Populates cachedScreens (read by populateScreenOptions/buildScreenSelect
// for the monitor pickers). Real incident: this used to bail out entirely
// via an early `if (!hint) return` guarding a status-text element that got
// deleted from the External Display card during its redesign to the
// monitor-picker layout — cachedScreens silently never populated again,
// no error anywhere, the picker just always showed "None" regardless of
// how many real displays were connected. Removed the dependency outright
// rather than re-adding UI the new minimal design doesn't need — the
// header status dot/text and the picker's own option list already say
// everything this used to render into a separate hint line.
async function refreshDisplayStatus() {
  // Real OS-level enumeration first — the Window Management API
  // (getScreenDetails/isExtended) this used to rely on exclusively is
  // Chromium-only and WebKit has never implemented it, so it silently
  // never detected anything in the packaged macOS app (see list_monitors
  // in src-tauri/src/lib.rs for the full story). Only fall back to the
  // web APIs when not running inside Tauri at all (e.g. testing app.js
  // directly in a plain browser tab).
  const tauriInvoke = window.__TAURI__?.core?.invoke || window.__TAURI__?.invoke;
  let detected = null;
  if (tauriInvoke) {
    try {
      const screens = await tauriInvoke('list_monitors');
      if (Array.isArray(screens) && screens.length) {
        cachedScreens = screens;
        detected = screens.length;
      }
    } catch (err) { console.warn('[KAIRO] list_monitors failed:', err); }
  }
  if (detected == null) {
    try {
      if (window.getScreenDetails) {
        const d = await window.getScreenDetails();
        const screens = d.screens || [];
        cachedScreens = screens.map((s, i) => ({
          index: i, width: s.width, height: s.height, left: s.left, top: s.top, isPrimary: !!s.isPrimary,
        }));
        detected = screens.length;
      } else if (typeof window.screen?.isExtended === 'boolean') {
        detected = window.screen.isExtended ? 2 : 1;
      }
    } catch { /* permission denied — leave cachedScreens as last known */ }
  }
}

// Open a window for one screen. It identifies itself via ?output= so it renders
// with that screen's assigned theme. The explicitly-assigned physical screen
// (outputScreenMap) always wins over the old d.screen/window.screen guesses,
// which only apply when nothing's been assigned yet.
// The screen an output was assigned, found among the screens connected NOW. A saved position
// that no longer matches anything (an AirPlay or other display that is not there, or came back
// somewhere else) must never be opened as it is: a fullscreen window at a place with no screen
// lands on the operator's own screen and covers it. Exact place first, then the same size on
// another screen, then the one other screen there is; none means it is not connected.
// The guesses never take a screen another output is on (`forId` is the output asking): with two
// screens of one size, unplugging one must not put its output over the other's (review, 2026-10-18).
function liveScreenFor(assigned, forId) {
  if (!assigned) return null;
  const live = cachedScreens;
  if (!live.length) return assigned;   // nothing known (a plain browser): as saved
  const same = (a, b) => a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
  // A screen saved with its name is found by name and size, wherever the OS lists it now (screens_logic.js); with the
  // name known and no such screen connected, it is not connected, and no other screen is guessed.
  if (assigned.name && window.KairoScreens) {
    const m0 = outputScreenMap();
    const takenElsewhere = new Set(displayOutputs().filter(d => d.id !== forId && m0[d.id]).map(d => { const t = m0[d.id].name ? window.KairoScreens.matchDisplay(m0[d.id], live) : live.find(s => same(s, m0[d.id])); return t ? t.index : -1; }));
    return window.KairoScreens.matchDisplay(assigned, live, takenElsewhere);
  }
  const exact = live.find(s => same(s, assigned));
  if (exact) return exact;
  const map = outputScreenMap();
  const taken = (s) => displayOutputs().some(d => d.id !== forId && map[d.id] && same(map[d.id], s));
  const others = live.filter(s => !s.isPrimary && !taken(s));
  return others.find(s => s.width === assigned.width && s.height === assigned.height) || (others.length === 1 ? others[0] : null);
}
// Outputs whose screen was not connected when they were due to open: opened when it appears.
const displaysWaiting = new Set();
// What each display output is doing right now, in words (kept up to date by reconcileDisplayWindows).
const displayStateText = {};
// The screen an output was on when it was switched off: switching it back on returns there.
const lastDisplayScreen = {};
const screenWords = (s) => `${screenName(s)} (${s.width}×${s.height})`;
// null when nothing is assigned to the output.
function displayStatusFor(id) {
  if (!outputScreenMap()[id]) return null;
  return displayStateText[id] || 'Assigned';
}

async function openDisplayOutput(d) {
  const res = outputResolutionOf(d.id);
  const url = `/display.html?output=${encodeURIComponent(d.id)}` + (res ? `&res=${res.width}x${res.height}` : '');
  const assigned = outputScreenMap()[d.id];
  let scr = assigned || d.screen || {};
  if (assigned) {
    await refreshDisplayStatus();
    // Switched off (or moved) while the screens were being checked: that newer choice stands.
    if (outputScreenMap()[d.id] !== assigned) return;
    const hit = liveScreenFor(assigned, d.id);
    if (!hit) {
      displaysWaiting.add(d.id);
      logDisplayLifecycleFallback('openDisplayOutput', { outputId: d.id, reason: 'its screen is not connected; waiting for it', assigned, connected: cachedScreens.map(s => ({ w: s.width, h: s.height, x: s.left, y: s.top, primary: !!s.isPrimary })) });
      return;
    }
    displaysWaiting.delete(d.id);
    scr = hit;
    // The screen is somewhere else now: the assignment follows it.
    if (hit !== assigned && (hit.left !== assigned.left || hit.top !== assigned.top || hit.width !== assigned.width || hit.height !== assigned.height)) {
      setOutputScreen(d.id, { name: hit.name || assigned.name || '', width: hit.width, height: hit.height, left: hit.left, top: hit.top });
    }
  }
  const w = scr.width  || window.screen.width;
  const h = scr.height || window.screen.height;
  const x = scr.left   != null ? scr.left : window.screen.width;
  const y = scr.top    != null ? scr.top  : 0;
  // On the screen this window is on, the output covers Kairo: it offers a way out (its ×).
  const cx = window.screenX + window.outerWidth / 2, cy = window.screenY + window.outerHeight / 2;
  const here = cx >= x && cx < x + w && cy >= y && cy < y + h;
  if (typeof openDisplayWindow === 'function') {
    const label = `kairo-${d.id}`;
    const wanted = () => !assigned || !!outputScreenMap()[d.id];
    openDisplayWindow(label, here ? `${url}&here=1` : url, { width: w, height: h, x, y, fullscreen: true, stillWanted: wanted });
    verifyDisplayWindowOpened(label);
  } else {
    // This exact fallback — silently opening the system browser instead
    // of a real positioned output window — was the actual root cause
    // behind an entire session of "nothing sends to the display" reports
    // (openDisplayWindow existed but wasn't attached to `window` yet).
    // The underlying bug is fixed, but the fallback itself still needs to
    // never be silent again if it's ever hit for some other reason.
    logDisplayLifecycleFallback('openDisplayOutput', { outputId: d.id, reason: 'openDisplayWindow not a function — falling back to window.open()' });
    window.open(url, `kairo-${d.id}`, `width=${w},height=${h},left=${x},top=${y}`);
  }
}

// Each poll: an output window whose screen has gone away is closed (macOS would keep it, fullscreen,
// on the operator's own screen), and one that was waiting for its screen is opened when it is back.
async function reconcileDisplayWindows() {
  const getWin = window.__TAURI__?.webviewWindow?.WebviewWindow;
  if (!getWin || !cachedScreens.length) return;
  for (const d of displayOutputs()) {
    const assigned = outputScreenMap()[d.id];
    if (!assigned) { displaysWaiting.delete(d.id); delete displayStateText[d.id]; continue; }
    const hit = liveScreenFor(assigned, d.id);
    let win = null;
    try { win = await getWin.getByLabel(`kairo-${d.id}`); } catch {}   // no such window: it isn't open
    const stateNow = !hit ? 'Waiting for its display: not connected'
      : win ? `Showing on ${screenWords(hit)}` : (window.__kairoDisplayErrors && window.__kairoDisplayErrors[`kairo-${d.id}`]) ? `Could not open the output window: ${window.__kairoDisplayErrors[`kairo-${d.id}`]}` : `Display connected: ${screenWords(hit)}, output not open`;
    if (displayStateText[d.id] !== stateNow) { displayStateText[d.id] = stateNow; kairoLog('display-state', { outputId: d.id, state: stateNow }); }
    if (!hit && win) {
      try { await win.close(); } catch (err) { kairoLogFailure('display-close-failed', { id: d.id })(err); }
      displaysWaiting.add(d.id);
      logDisplayLifecycleFallback('reconcileDisplayWindows', { outputId: d.id, reason: 'its screen was disconnected; window closed, waiting for it' });
    } else if (hit && !win && displaysWaiting.has(d.id)) {
      displaysWaiting.delete(d.id);
      openDisplayOutput(d);
    } else if (hit && win && !(await windowIsOn(win, hit)) && Date.now() - (displayMovedBack[d.id] || 0) > 20000) {
      // Not on its screen (a screen unplugged and back between two checks, and macOS moved the window onto
      // another, maybe the operator's own): opened again where it belongs. At most every 20 s.
      displayMovedBack[d.id] = Date.now();
      kairoLog('display-window-misplaced', { outputId: d.id });
      openDisplayOutput(d);
    }
  }
}

// Whether an output window is on the screen it was given (null when that can't be told: then it is left alone).
const displayMovedBack = {};
async function windowIsOn(win, screen) {
  try {
    const m = await win.currentMonitor();
    if (!m) return false;   // on no screen at all
    const x = Math.round(m.position.x / m.scaleFactor), y = Math.round(m.position.y / m.scaleFactor);
    return Math.abs(x - screen.left) <= 2 && Math.abs(y - screen.top) <= 2;
  } catch { return true; }   // can't ask: trust where it was put
}

// A targeted assertion on exactly the operation that broke 5 times this
// session, not a general health-check subsystem: give the window a
// second to actually come up, then confirm it did. Every prior bug here
// left an operator finding out mid-service, from an empty screen, that
// nothing had actually opened — this surfaces it immediately instead.
async function verifyDisplayWindowOpened(label) {
  const getWin = window.__TAURI__?.webviewWindow?.WebviewWindow;
  if (!getWin) return; // not running inside Tauri (plain dev preview) — nothing to verify
  await new Promise(r => setTimeout(r, 1000));
  if (!outputScreenMap()[label.replace(/^kairo-/, '')]) return;   // switched off meanwhile: not meant to be open
  try {
    const win = await getWin.getByLabel(label);
    const visible = win ? await win.isVisible().catch(() => null) : null;
    if (!win || visible === false) {
      logDisplayLifecycleFallback('verifyDisplayWindowOpened', { label, exists: !!win, visible });
      // Said on the output's own status line (the panel shows it), with the reason when there is one.
      const err = window.__kairoDisplayErrors && window.__kairoDisplayErrors[label];
      displayStateText[label.replace(/^kairo-/, '')] = `Could not open the output window${err ? `: ${err}` : ''}`;
      refreshDisplayDetailInPlace();
    }
  } catch (err) {
    logDisplayLifecycleFallback('verifyDisplayWindowOpened threw', { label, error: String(err) });
  }
}

// ── Monitor outputs, and Text only ─────────────────────────────────────────
// A Monitor is its own output, added from the Outputs list (owner, 2026-10-01:
// "a confidence monitor ... Caters to the minister up front" — "stage should be an output option, in output",
// "call it Monitor, not stage"): a screen showing what's on screen now with
// the next slide right under it, the time, the part countdown and messages
// from Monitor message under the preview — words only (display.html's
// confidence view). Kept with the extra displays (kind: 'monitor'): a screen
// and a window like any display.
// Text only (Output Control): a display shows just its theme's words — no
// background, shapes, pictures or media.
function isMonitorOutput(id) { return extraDisplays().some(d => d.id === id && d.kind === 'monitor'); }
function monitorOutputs() { return extraDisplays().filter(d => d.kind === 'monitor'); }
function outputTextOnlyMap() {
  const src = settings.outputTextOnly && typeof settings.outputTextOnly === 'object' ? settings.outputTextOnly : {};
  const map = {};
  for (const d of displayOutputs()) if (d.kind !== 'monitor') map[d.id] = src[d.id] === true;
  return map;
}
function setOutputTextOnly(outputId, on) {
  settings.outputTextOnly = { ...outputTextOnlyMap(), [outputId]: !!on };
  saveSettingsPatch({ outputTextOnly: settings.outputTextOnly });
  applyOutputModes();
  outputsChanged();
  if (selectedOutputId === outputId) {
    const cb = document.querySelector('.output-layer-checks input[data-text-only]');
    if (cb && cb.checked !== !!on) cb.checked = !!on;
    const hint = document.querySelector('.outputs-layers-hint');
    if (hint) hint.textContent = buildOutputLayersHint(outputId).textContent;
  }
}
// What each display window renders (display.html's outputMode).
function outputModeMap() {
  const textOnly = outputTextOnlyMap();
  const map = {};
  // Video director mode can show its input grid full screen on one display.
  const mv = isDirectorOn() ? settings.videoMultiview : '';
  for (const d of displayOutputs()) map[d.id] = mv && d.id === mv ? 'multiview' : d.kind === 'monitor' ? 'confidence' : textOnly[d.id] ? 'text' : 'theme';
  return map;
}
async function applyOutputModes() {
  const map = outputModeMap();
  storeLocal('kairo-output-modes', JSON.stringify(map));
  refreshMonitorMessageBar();
  try {
    await fetch(`${SERVER}/api/look/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modes: map }),
    });
  } catch (err) {
    console.warn('[Look] per-output mode broadcast failed:', err.message);
  }
}

// ── Alerts — a line from the booth ─────────────────────────────────────────
// Always under the preview. It goes to the screens that take alerts: every Monitor (the stage line) and each audience
// screen whose Alerts switch is on (a scrolling line along the bottom: announcements like "please move a car").
// One such screen: Send goes straight there. Two or more: Send (or Enter) asks which, ticked as last time, and the
// list's own Send is the final click (confirmAlertTargets).
// "to" is "out:<id>,<id>" for the screens picked; "monitors", "monitor:<id>", "screens" and "all" still work for macros.
const ALERT_PROBLEM_KEY = 'alert-send';
let alertLiveTo = '';          // where the alert on screen was sent, so ✕ takes it down there and nowhere else
let alertPending = null;       // { text, to } a send the server has not yet accepted
function stageMonitors() {
  const mv = isDirectorOn() ? settings.videoMultiview : '';
  return monitorOutputs().filter(m => m.id !== mv);
}
// The screens that take alerts now, in the order the popover lists them.
function alertTargets() {
  const stage = stageMonitors();
  const monitorIds = new Set(monitorOutputs().map(m => m.id));
  const layers = outputLayerMap();
  const audience = displayOutputs().filter(d => !monitorIds.has(d.id) && layers[d.id]?.message === true);
  return [
    ...stage.map(m => ({ id: m.id, name: m.name || 'Monitor', group: 'Stage' })),
    ...audience.map(d => ({ id: d.id, name: d.name || 'Screen', group: 'Audience' })),
  ];
}
// Where the next alert goes: the screens last ticked that still take alerts, else every one that does.
const ALERT_CHOICE_KEY = 'kairo-alert-to';
function alertChoice(targets) {
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem(ALERT_CHOICE_KEY) || '[]'); } catch {}
  const still = targets.filter(t => saved.includes(t.id));
  return still.length ? still : targets;
}
function refreshMonitorMessageBar() {
  const targets = alertTargets();
  const none = !targets.length;
  const input = document.getElementById('monitor-message-input');
  if (input) { input.disabled = none; input.placeholder = none ? 'No screen takes alerts yet' : 'e.g. 5 minutes left'; }
  const add = document.getElementById('monitor-message-add');
  if (add) add.hidden = !none;
}
function monitorMessageWhere(to) {
  if (to === 'screens') return 'On the audience screens:';
  if (to === 'all') return 'On every screen:';
  if (!to || to === 'monitors') return 'On monitors:';
  const names = new Map(displayOutputs().map(o => [o.id, o.name || 'Screen']));
  const ids = to.startsWith('out:') ? to.slice(4).split(',') : [to.replace(/^monitor:/, '')];
  const named = ids.map(id => names.get(id)).filter(Boolean);
  return named.length ? `On ${named.join(', ')}:` : 'On the screens:';
}
function showMonitorMessageState(text, to) {
  const bar = document.getElementById('monitor-message-bar');
  if (!bar) return;
  const live = !!String(text || '').trim();
  alertLiveTo = live ? (to || 'monitors') : '';
  bar.classList.toggle('is-live', live);
  // What's up on screen, with its own ✕, just above the box.
  const line = document.getElementById('monitor-message-live');
  if (line) line.hidden = !live;
  const shown = document.getElementById('monitor-message-live-text');
  if (shown) shown.textContent = live ? String(text).trim() : '';
  const where = document.getElementById('monitor-message-live-where');
  if (where) where.textContent = monitorMessageWhere(to);
  const send = document.getElementById('monitor-message-send');
  if (send) {
    send.title = live ? 'Replace the alert' : 'Show the alert';
    send.setAttribute('aria-label', send.title);
  }
}
// Resolves true once the server has taken it. Till then the text stays in the box; a send that can't get through
// lights the status dot (problems.js) and is tried again when the connection comes back.
async function sendMonitorMessage(text, to) {
  to = to || 'monitors';
  alertPending = { text, to };
  const post = async () => {
    const res = await fetch(`${SERVER}/api/monitor-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, to }),
    });
    return res.ok ? true : res.status >= 400 && res.status < 500 ? 'refused' : false;
  };
  const sent = await KairoAlertSend.deliver(post);
  if (alertPending && alertPending.text === text && alertPending.to === to) {
    if (sent) {
      alertPending = null;
      window.kairoProblemCleared?.(ALERT_PROBLEM_KEY);
      const input = document.getElementById('monitor-message-input');
      if (text && input && input.value.trim() === text) { input.value = ''; input.dispatchEvent(new Event('input')); }
    } else {
      window.kairoProblem?.(text ? "The alert didn't reach the screens. It is still in the box." : "The alert couldn't be taken down.", ALERT_PROBLEM_KEY);
    }
  }
  return sent;
}
function retryAlertAfterReconnect() {
  if (alertPending) sendMonitorMessage(alertPending.text, alertPending.to);
}
// Where the alert goes, asked at the moment of sending when two or more screens take alerts: a tick for each screen,
// grouped Stage and Audience, the last choice ticked again, and Send as the final click. Esc or a click away cancels;
// the text stays in the box.
function confirmAlertTargets(text) {
  const targets = alertTargets();
  const picked = new Set(alertChoice(targets).map(t => t.id));
  const bar = document.getElementById('monitor-message-bar');
  openPopover(bar, (pop) => {   // anchored to the whole box, so it lines up with its edges
    pop.style.width = pop.style.maxWidth = `${bar.offsetWidth}px`;
    const go = document.createElement('button');
    go.type = 'button';
    go.className = 'modal-btn primary set-btn monitor-message-go';
    const sync = () => {
      go.disabled = !picked.size;
      go.textContent = picked.size === 1 ? 'Send' : `Send to ${picked.size} screens`;
    };
    for (const group of ['Stage', 'Audience']) {
      const list = targets.filter(t => t.group === group);
      if (!list.length) continue;
      const head = document.createElement('div');
      head.className = 'svc-popover-label';
      head.textContent = group;
      pop.appendChild(head);
      for (const t of list) {
        const row = document.createElement('label');
        row.className = 'ts-tick';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = picked.has(t.id);
        box.addEventListener('change', () => { box.checked ? picked.add(t.id) : picked.delete(t.id); sync(); });
        const name = document.createElement('span');
        name.textContent = t.name;
        row.append(box, name);
        pop.appendChild(row);
      }
    }
    const send = () => {
      if (!picked.size) return;
      const ids = targets.filter(x => picked.has(x.id)).map(x => x.id);
      try { localStorage.setItem(ALERT_CHOICE_KEY, JSON.stringify(ids)); } catch {}
      closePopover();
      sendMonitorMessage(text, `out:${ids.join(',')}`);
    };
    go.addEventListener('click', send);
    const foot = document.createElement('div');
    foot.className = 'monitor-message-foot';
    foot.appendChild(go);
    pop.appendChild(foot);
    sync();
    pop.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); send(); }
      // The shared Escape ignores a focused tick; here it closes and hands focus back to the box.
      if (e.key === 'Escape') { e.preventDefault(); closePopover(); document.getElementById('monitor-message-input')?.focus(); }
    });
    setTimeout(() => go.focus(), 0);
  });
}
(function wireMonitorMessageBar() {
  const input = document.getElementById('monitor-message-input');
  const send = document.getElementById('monitor-message-send');
  const clear = document.getElementById('monitor-message-clear');
  if (!input || !send || !clear) return;
  // The send button wakes up (brand colour) once there's something to send.
  const ready = () => send.classList.toggle('is-ready', !!input.value.trim());
  const show = () => {
    const t = input.value.trim();
    const targets = alertTargets();
    if (!t || !targets.length) return;
    if (targets.length > 1) confirmAlertTargets(t);
    else sendMonitorMessage(t, `out:${targets[0].id}`);
  };
  send.addEventListener('click', show);
  input.addEventListener('input', ready);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); show(); }
  });
  document.getElementById('monitor-message-add')?.addEventListener('click', openOutputsSettings);
  document.getElementById('monitor-message-bar')?.addEventListener('focusin', refreshMonitorMessageBar);
  clear.addEventListener('click', async () => {
    const to = alertLiveTo || 'monitors';
    // A screen taken out since the send can't be named any more: then take it down everywhere.
    if (!(await sendMonitorMessage('', to)) && to.startsWith('out:')) sendMonitorMessage('', 'all');
  });
  refreshMonitorMessageBar();
  ready();
})();

// ── Keying — how a display output's background keys out for a mixer ───────
// Each display window's own choice; the theme never carries it, so one theme
// serves the projector and the stream overlay alike. None shows the theme's
// background; Transparent makes the window see-through (real alpha); Chroma
// key shows pure green and Luma key black where the background would be, for
// a video mixer to key out from a plain window capture. NDI and Syphon need
// none: they already send the content on real alpha.
const KEYING_OPTIONS = [
  ['none', "None — the theme's background"],
  ['alpha', 'Transparent'],
  ['chroma', 'Chroma key (green)'],
  ['luma', 'Luma key (black)'],
];
function outputKeyingMap() {
  const src = settings.outputKeying && typeof settings.outputKeying === 'object' ? settings.outputKeying : {};
  const map = {};
  for (const d of displayOutputs()) map[d.id] = KEYING_OPTIONS.some(([k]) => k === src[d.id]) ? src[d.id] : 'none';
  return map;
}
// Same dual delivery as the output layers: localStorage for the windows on
// this machine, and a look-update broadcast.
async function applyOutputKeying() {
  const map = outputKeyingMap();
  storeLocal('kairo-output-keying', JSON.stringify(map));
  try {
    await fetch(`${SERVER}/api/look/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keying: map }),
    });
  } catch (err) {
    console.warn('[Look] per-output keying broadcast failed:', err.message);
  }
}
function buildKeyingSelect(outputId) {
  const sel = document.createElement('select');
  sel.className = 'setting-input';
  sel.title = 'Transparent needs a capture that keeps alpha; Chroma or Luma key works with a plain window capture in a video app.';
  const current = outputKeyingMap()[outputId];
  KEYING_OPTIONS.forEach(([value, label]) => sel.add(new Option(label, value, false, value === current)));
  sel.addEventListener('change', () => {
    settings.outputKeying = { ...outputKeyingMap(), [outputId]: sel.value };
    saveSettingsPatch({ outputKeying: settings.outputKeying });
    applyOutputKeying();
  });
  return sel;
}

// ── Canvases — one picture across several screens (screens_logic.js) ─────
// Each output is told the part of its canvas it shows, the canvas's own media and, when the words go across it too, its
// size; or null to show its own media. A canvas
// with no media of its own that does not follow the cue's background shows nothing.
function outputsAcross(src = settings) {
  return window.KairoScreens.acrossMap(src, allConfiguredOutputs().filter(o => o.type !== 'obs').map(o => o.id));
}
// "Style this screen" saves each change as it is made but, while its screen is live, holds the push until Save (live_edit.js).
// Whatever else sends the screens' styles, layers or pictures in the meantime must not carry the held change: the senders read
// the settings through sentSettings(), which gives a held screen the values it had before the first held edit.
const heldStyleBefore = new Map();   // the held key → { ids, canvasIds, before }
function holdStyleBefore(key, ids, canvasIds) {
  if (window.KairoLiveEdit.keys('style').includes(key)) return;   // already held: the first edit's picture stands
  const before = JSON.parse(JSON.stringify({ screenStyles: settings.screenStyles, outputLayers: settings.outputLayers, screenSetup: settings.screenSetup, outputThemes: outputThemeMap(), screenCanvases: settings.screenCanvases }));
  heldStyleBefore.set(key, { ids, canvasIds, before });
}
// A layer switched from anywhere but the style window (the Director's looks, Room's own toggles) is not part of the held change:
// it goes into the held screen's "before" picture, so it reaches the screens now instead of waiting for Save.
function rebaseHeldLayer(outputId, layerKey, value) {
  heldStyleBefore.forEach((hold) => {
    if (!hold.ids.includes(outputId)) return;
    const layers = hold.before.outputLayers || (hold.before.outputLayers = {});
    layers[outputId] = Object.assign({}, layers[outputId], { [layerKey]: value });
  });
}
function sentSettings() {
  const held = window.KairoLiveEdit.keys('style');
  [...heldStyleBefore.keys()].forEach(k => { if (!held.includes(k)) heldStyleBefore.delete(k); });
  return held.length ? window.KairoScreens.withoutHeld(settings, held.map(k => heldStyleBefore.get(k)).filter(Boolean)) : settings;
}
// Not now (or the window closing) on a held "Style this screen" change: the screens never got it, so the screen's own settings go
// back to what they sent, and nothing leaks out the next time something else sends the styles. `keys` were held when the question
// was asked (the hold is gone by now, the picture of "before" is not).
function revertHeldStyle(keys) {
  const holds = keys.map(k => heldStyleBefore.get(k)).filter(Boolean);
  keys.forEach(k => heldStyleBefore.delete(k));
  if (!holds.length) return;
  const back = window.KairoScreens.withoutHeld(settings, holds);
  const patch = { screenStyles: back.screenStyles, outputLayers: back.outputLayers, screenSetup: back.screenSetup, outputThemes: back.outputThemes, screenCanvases: back.screenCanvases };
  Object.assign(settings, patch);
  saveSettingsPatch(patch);
  applyOutputThemes(); applyOutputStyles(); applyOutputLayers(); applyOutputCanvases();
  if (typeof paintPreviewEmpty === 'function') paintPreviewEmpty();
}
let acrossSent = null;   // which screens shared a picture when their themes and mood were last sent
function outputCanvasMap(src = settings) {
  const S = window.KairoScreens;
  const across = outputsAcross(src);
  const setup = S.cleanSetup(src.screenSetup), canvases = S.cleanCanvases(src.screenCanvases);
  const map = {};
  for (const o of allConfiguredOutputs()) {
    if (o.type === 'obs') continue;
    const c = S.mediaCanvas(canvases, setup[o.id] || null);
    const own = setup[o.id] && setup[o.id].media;
    // An LED processor's feed in panels: the video across the panels as they stand, the words in one of them.
    const ps = setup[o.id] && setup[o.id].panels;
    if (ps && ps.length) {
      const { w, h } = typeof monitorResolution === 'function' ? monitorResolution(o) : { w: 1920, h: 1080 };
      map[o.id] = Object.assign({ part: { x: 0, y: 0, w: 1, h: 1 }, media: own || (c && c.media) || null, empty: false }, S.panelPlan(ps, setup[o.id].wordsPanel, w, h));
      continue;
    }
    map[o.id] = own ? { part: { x: 0, y: 0, w: 1, h: 1 }, media: own, empty: false } // its own video wins over a canvas
      : c ? { part: setup[o.id].canvas.part, media: c.media, empty: !c.media && !c.followsMain, across: across[o.id] ? { w: c.width, h: c.height } : null } : null;
  }
  return map;
}
let canvasesSent = Promise.resolve();   // one at a time, in order: sent together, an older map could land last and win
async function applyOutputCanvases() {
  if (window.KairoLiveEdit.holding()) return;
  const map = outputCanvasMap(sentSettings());
  storeLocal('kairo-output-canvases', JSON.stringify(map));
  canvasesSent = canvasesSent.then(() => fetch(`${SERVER}/api/look/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ canvases: map }) }))
    .catch((err) => console.warn('[Look] per-output canvas broadcast failed:', err.message));
  await canvasesSent;
  // Screens that start or stop sharing a picture change theme and words style with it.
  const now = JSON.stringify(Object.entries(outputsAcross()).map(([id, a]) => [id, a.lead]));
  if (acrossSent !== null && acrossSent !== now) { applyOutputThemes(); applyOutputFit(); }
  applyOutputStyles();   // screens sharing one picture share a style
  acrossSent = now;
}

// ── Shapes — corners, a mask picture and edge blends per screen (screens_logic.js) ─────
// Each output page masks itself with its screen's shape; a flat screen gets null.
function outputShapeMap() {
  const S = window.KairoScreens;
  const setup = S.cleanSetup(settings.screenSetup);
  const map = {};
  for (const o of allConfiguredOutputs()) if (o.type !== 'obs') map[o.id] = setup[o.id] && !S.isFlat(setup[o.id].shape) ? setup[o.id].shape : null;
  return map;
}
async function applyOutputShapes() {
  const map = outputShapeMap();
  storeLocal('kairo-output-shapes', JSON.stringify(map));
  try {
    await fetch(`${SERVER}/api/look/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ shapes: map }) });
  } catch (err) {
    console.warn('[Look] per-output shape broadcast failed:', err.message);
  }
}

// ── A screen's own style — the shade, words style and overlays it keeps (Screens → Room → Style this screen) ─────
// settings.screenStyles[id]. A mood never changes it. The look-update part and the stored key keep their older name, "moods".
function outputStyleMap(src = settings) {
  const S = window.KairoScreens;
  const map = {}, across = outputsAcross(src);
  for (const o of allConfiguredOutputs()) {
    if (o.type === 'obs') continue;
    map[o.id] = isMonitorOutput(o.id) ? null : S.outputStyle(src, o.id, across[o.id]?.members);
  }
  return map;
}
let stylesSending = Promise.resolve();   // one after the other, so the last one sent is the one that stays
function applyOutputStyles() {
  if (window.KairoLiveEdit.holding()) return;   // an editor holding its change for Save (live_edit.js)
  const map = outputStyleMap(sentSettings());
  storeLocal('kairo-output-moods', JSON.stringify(map));
  window.KairoService?.refreshSlideFit?.();
  if (typeof paintPreviewEmpty === 'function') paintPreviewEmpty();
  stylesSending = stylesSending
    .then(() => fetch(`${SERVER}/api/look/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ moods: map }) }))
    .catch(err => console.warn('[Look] per-output style broadcast failed:', err.message));
  return stylesSending;
}

// ── Fit — how a design whose shape differs from the output's meets it ──────
// Each output's own choice, like keying: Contain shows the whole design with bands where the shapes
// differ; Cover fills the output and crops the design's edges. A design is never stretched.
const FIT_OPTIONS = [
  ['contain', 'Fit — show it all, bands at the edges'],
  ['cover', 'Fill — cover the screen, crop the edges'],
];
function outputFitMap() {
  const src = settings.outputFit && typeof settings.outputFit === 'object' ? settings.outputFit : {};
  const map = {};
  for (const o of allConfiguredOutputs()) if (o.type !== 'obs') map[o.id] = src[o.id] === 'cover' ? 'cover' : 'contain';
  return map;
}
async function applyOutputFit() {
  const map = outputFitMap();
  for (const [id, a] of Object.entries(outputsAcross())) map[id] = map[a.lead];
  storeLocal('kairo-output-fit', JSON.stringify(map));
  try {
    await fetch(`${SERVER}/api/look/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fit: map }) });
  } catch (err) {
    console.warn('[Look] per-output fit broadcast failed:', err.message);
  }
}
function fitRow(outputId, label = 'Resolution') {
  const sel = document.createElement('select');
  sel.className = 'setting-input';
  sel.title = 'For a design whose shape is not this screen\'s, such as a portrait slide on a wide screen.';
  const current = outputFitMap()[outputId];
  FIT_OPTIONS.forEach(([value, label]) => sel.add(new Option(label, value, false, value === current)));
  sel.addEventListener('change', () => {
    settings.outputFit = { ...outputFitMap(), [outputId]: sel.value };
    saveSettingsPatch({ outputFit: settings.outputFit });
    applyOutputFit();
  });
  const row = detailInlineGroup(label, sel);
  // The screen's own size, so the choice is made knowing what it is for.
  const scr = (typeof outputScreenMap === 'function' ? outputScreenMap() : {})[outputId];
  if (scr && scr.width && scr.height) {
    const r = scr.width / scr.height;
    const near = (a, b) => Math.abs(r - a / b) < 0.02;
    const shape = near(16, 9) ? '16:9' : near(16, 10) ? '16:10' : near(4, 3) ? '4:3' : near(21, 9) ? '21:9' : r.toFixed(2) + ':1';
    const note = document.createElement('p');
    note.className = 'setting-hint out-fit-note';
    note.textContent = `Screen ${scr.width} × ${scr.height} (${shape}). ` + (near(16, 9) ? 'Matches the designs.' : 'Designs are 16:9.');
    row.appendChild(note);
  }
  return row;
}

// A layout's frame (Director mode): a screen theme drawn around the slide or verse, set per
// output in settings.outputFrames ({ outputId: themeId }). The normal theme stays what it is.
// Same dual delivery as the themes: localStorage for windows on this machine plus a broadcast.
async function applyOutputFrames() {
  // Frames belong to Director mode: with it off, every output is unframed (also clears a
  // frame left in this machine's storage by an earlier session).
  const src = isDirectorOn() && settings.outputFrames && typeof settings.outputFrames === 'object' ? settings.outputFrames : {};
  const frames = {};
  for (const [key, id] of Object.entries(src)) {
    const look = looks.find(l => l.id === id);
    if (look) frames[key] = look;
  }
  storeLocal('kairo-output-frames', JSON.stringify(frames));
  try {
    await fetch(`${SERVER}/api/look/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ frames }),
    });
  } catch (err) {
    console.warn('[Look] frame broadcast failed:', err.message);
  }
}
window.applyOutputFrames = applyOutputFrames;

// Each Monitor's layout (settings.monitorLooks: output → a Monitor layout's id, or none for
// the built-in one), sent to the Monitor windows as the layout itself.
async function applyMonitorLooks() {
  const src = settings.monitorLooks && typeof settings.monitorLooks === 'object' ? settings.monitorLooks : {};
  const monitors = {};
  for (const d of monitorOutputs()) {
    const id = SERVICE_BOARD_THEMES[src[d.id]] || src[d.id];
    monitors[d.id] = (id && looks.find(l => l.id === id && l.groupId === 'grp-monitor')) || null;
  }
  storeLocal('kairo-monitor-looks', JSON.stringify(monitors));
  try {
    await fetch(`${SERVER}/api/look/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ monitors }),
    });
  } catch (err) {
    console.warn('[Look] monitor layout broadcast failed:', err.message);
  }
}
window.applyMonitorLooks = applyMonitorLooks;

// Themes and layers are nearly always changed together (adding or removing an output,
// startup), and each used to be its own /api/look/apply request, so every display window
// got two look-update messages and repainted twice. Pushes made in the same tick now leave
// as ONE request: the server already sends themes, look and layers in a single look-update.
// (Keying, modes, frames and monitors stay separate: the server takes only one of those per
// request.) Resolves when the request is done, as the separate fetches did.
let lookPush = null;
function pushLook(part, what) {
  if (!lookPush) {
    const cur = lookPush = { body: {}, waiters: [] };
    queueMicrotask(async () => {
      lookPush = null;
      try {
        await fetch(`${SERVER}/api/look/apply`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cur.body),
        });
      } catch (err) {
        console.warn(`[Look] ${what} failed:`, err.message);
      }
      cur.waiters.forEach(done => done());
    });
  }
  Object.assign(lookPush.body, part);
  return new Promise(done => lookPush.waiters.push(done));
}

async function applyOutputThemes() {
  if (window.KairoLiveEdit.holding()) return;   // an editor holding its change for Save (live_edit.js)
  const map = outputThemeMap(sentSettings());
  const themes = {};
  for (const [key, id] of Object.entries(map)) {
    const look = looks.find(l => l.id === id);
    if (look) themes[key] = look;
  }
  // Screens that show one picture across a canvas are drawn in one theme: the leftmost one's.
  for (const [id, a] of Object.entries(outputsAcross())) if (id !== a.lead) themes[id] = themes[a.lead] || defaultLook();
  // Same-origin display windows pick this up via the storage event.
  storeLocal('kairo-output-themes', JSON.stringify(themes));
  storeLocal('kairo-active-look-ts', Date.now().toString());
  // Keep the legacy single-look key in sync so any display window opened
  // without an ?output= tag still shows the primary screen's theme.
  const primary = themes[displayOutputs()[0]?.id] || themes.external;
  if (primary) storeLocal('kairo-active-look', JSON.stringify(primary));

  await pushLook({ themes, look: primary || null }, 'per-output broadcast');

  if (typeof refreshThemeUsage === 'function') refreshThemeUsage();
}

// ── Output Looks — per-output Bible/Slide/Media/Timer visibility ───────────
// "a user can send only media content to a specific screen or only timer"
// (owner). Mirrors
// outputThemeMap/applyOutputThemes/renderOutputThemePickers exactly — same
// settings-object shape family, same localStorage+storage-event delivery to
// display.html, same /api/look/apply broadcast, same per-card UI injection.
// Any output missing from settings.outputLayers (or missing one of the four
// keys) defaults to ALL FOUR true — a fresh install, or any output nobody
// has touched yet, behaves exactly like today, zero config needed.
//
// Bible vs. Slide split (owner: "the output that are just rendered under
// each display... should be bible, slide, media" — a plain Slides-tab
// slide and a Bible verse used to share one "slide" layer/checkbox, so
// there was no way to show scripture on an output while hiding
// announcement slides, or vice versa). No new plumbing needed for the
// distinction — display.html already receives real book/chapter/verse
// fields on actual scripture (see attachBibleTranslations' own
// `!v.book || !v.chapter || !v.verse` check, the same signal reused here)
// and never on a plain slide, so classification is free. Bible listed
// first/takes precedence over Slide when a message could ever be read as
// either — owner: "by their order, bible supersedes because it's the top."
// Single source of truth for the four layer keys/labels — was written out
// as an identical array literal in four separate places (buildOutputLayers
// Summary/Hint/ChecksRow, plus the Output Control matrix), and the
// all-true fallback object was a fourth near-duplicate literal on top of
// that. One name for each, used everywhere, so a fifth layer added later
// can't be added to three of the four sites and forgotten in the fourth.
// Owner's own priority order — Bible is the flagship feature and always
// takes precedence, Slide (which Songs also renders through) sits right
// under it, then Timer, then Media last: "I can clear timer and not
// necessarily want to clear my media." Order here drives every checkbox
// row, the Output Control matrix's row order, and the layers summary —
// one list, so all three can't drift out of sync with each other again.
// Video input (live camera / capture card, see video_sources.js) is the fifth
// layer, drawn UNDER the rest so scripture and slides sit over the picture. It
// is the one layer that defaults OFF: nothing changes until it is turned on.
const OUTPUT_LAYER_KEYS = [['bible', 'Bible'], ['slide', 'Slide'], ['timer', 'Timer'], ['media', 'Media'], ['overlay', 'Overlays'], ['message', 'Alerts'], ['video', 'Video input']];
const DEFAULT_OUTPUT_LAYERS = { bible: true, slide: true, media: true, timer: true, overlay: true, message: true, video: false };

// Video input goes to display windows and the Monitor only (Phase 1). NDI,
// Syphon/Spout and DeckLink render natively and don't carry it yet.
// Video input shows in the outputs UI only while Video director mode is on.
// Video input is always listed; outside Director mode it is dimmed with the reason on hover.
function visibleLayerKeys() {
  return OUTPUT_LAYER_KEYS;
}
const DIRECTOR_ONLY_NOTE = 'Video input only works in Director mode. Turn Director mode on under Settings → Director mode.';
const VIDEO_NATIVE_NOTE = 'Video input is not sent to NDI, Syphon or DeckLink outputs yet.';
function outputSupportsVideo(outputId) {
  return displayOutputs().some(d => d.id === outputId);
}

function outputLayerMap(from = settings) {
  const src = from.outputLayers && typeof from.outputLayers === 'object' ? from.outputLayers : {};
  const map = {};
  const monitors = new Set(monitorOutputs().map(m => m.id));
  for (const key of [...allOutputKeys(), 'ndi', 'syphon']) {
    const entry = src[key] && typeof src[key] === 'object' ? src[key] : {};
    map[key] = {
      bible: entry.bible !== false,
      slide: entry.slide !== false,
      // Keyed, or on a background of its own, a screen shows Media only when switched on (screens_logic.js mediaWaits).
      media: window.KairoScreens.mediaWaits(from, key) ? entry.media === true : entry.media !== false,
      timer: entry.timer !== false,
      overlay: entry.overlay !== false,
      // Alerts are for the Monitors (owner, 19 Nov 2026): an audience screen shows them only when switched on.
      message: monitors.has(key) ? entry.message !== false : entry.message === true,
      video: entry.video === true,
    };
  }
  return map;
}

// Compact "what's actually going out on this output" summary — Bible/Slide/
// Media/Timer, each dimmed+struck-through when that layer is off. Used
// both in the outputs list (one per row, so the full picture is visible
// without opening any detail panel), the monitor grid, and as a helper
// line at the top of the detail panel itself. A single shared builder so
// none of them can drift apart. `map` is an optional pre-computed
// outputLayerMap() result — every hot call site (the outputs list, the
// Output Control matrix, the monitor grid) now computes it once and
// passes it to every output's summary/hint instead of each one silently
// rebuilding the whole map again; a bare call still works standalone.
function buildOutputLayersSummary(outputId, map) {
  const want = (map || outputLayerMap())[outputId] || DEFAULT_OUTPUT_LAYERS;
  const el = document.createElement('span');
  el.className = 'outputs-layers-summary';
  el.title = 'What this output is currently showing';
  visibleLayerKeys().forEach(([key, label]) => {
    // Video input only shows up here once it is on, so every other output's
    // summary reads as it always did.
    if (key === 'video' && !(want.video && outputSupportsVideo(outputId) && isDirectorOn())) return;
    const item = document.createElement('span');
    item.className = 'outputs-layers-summary-item' + (want[key] ? '' : ' is-off');
    item.textContent = label;
    el.appendChild(item);
  });
  return el;
}

// Plain-language version of the same summary, for the detail panel — owner:
// "include a helper text to let the user know what is going out to what
// display." Sits right under the Bible/Slide/Media/Timer checkboxes so the
// sentence updates the moment a checkbox does (caller re-renders this
// alongside buildLayerChecksRow, same element tree).
function buildOutputLayersHint(outputId, map) {
  const want = (map || outputLayerMap())[outputId] || DEFAULT_OUTPUT_LAYERS;
  // Words only (a Monitor, or Text only): media never goes out there.
  const wordsOnly = isMonitorOutput(outputId) || !!outputTextOnlyMap()[outputId];
  const noVideo = !isDirectorOn() || !outputSupportsVideo(outputId);
  const keys = visibleLayerKeys().filter(([k]) => !(wordsOnly && k === 'media') && !(noVideo && k === 'video'));
  const on  = keys.filter(([k]) => want[k]).map(([, l]) => l);
  // Video input is off by default and optional: it is not listed as hidden.
  const off = keys.filter(([k]) => !want[k] && k !== 'video').map(([, l]) => l);
  const hint = document.createElement('p');
  hint.className = 'setting-hint outputs-layers-hint';
  if (!off.length) hint.textContent = wordsOnly ? `Going out on this output: ${on.join(', ')}.` : `Everything is going out on this output: ${on.join(', ')}.`;
  else if (!on.length) hint.textContent = 'Nothing is going out on this output right now — every layer is hidden.';
  else hint.textContent = `Going out on this output: ${on.join(', ')}. Hidden: ${off.join(', ')}.`;
  if (wordsOnly && on.length) hint.textContent += isMonitorOutput(outputId) ? ' Words only.' : ' Text only — just the words: no background, shapes, pictures or media.';
  if (isDirectorOn() && !outputSupportsVideo(outputId)) hint.textContent += ` ${VIDEO_NATIVE_NOTE}`;
  return hint;
}

// Push the current per-output layer visibility to every display client —
// same dual delivery path as applyOutputThemes: localStorage (picked up
// instantly by every same-origin display.html window via its existing
// 'storage' listener) + a server broadcast (belt-and-suspenders, and the
// only path a non-webview output like NDI/Syphon can observe at all — see
// their own gating in wireNdiBridge below, which reads this same map
// directly rather than through a broadcast round-trip).
async function applyOutputLayers() {
  if (window.KairoLiveEdit.holding()) return;
  const map = outputLayerMap(sentSettings());
  storeLocal('kairo-output-layers', JSON.stringify(map));
  storeLocal('kairo-active-look-ts', Date.now().toString());
  window.KairoNativeOutputs?.refresh?.();
  if (typeof paintPreviewEmpty === 'function') paintPreviewEmpty();
  await pushLook({ layers: map }, 'per-output layer broadcast');
}


// Builds one reusable Bible/Slide/Media/Timer checkbox row for a given
// output — used by every detail-panel renderer that has one (display/NDI/
// Syphon; OBS doesn't — see the Outputs master-detail redesign's own
// Non-goals).
// Single source of truth for "toggle one output's one layer" — was
// duplicated inline inside buildLayerChecksRow's own change handler; the
// Output Control matrix (renderOutputControlMatrix) needs the exact same
// save+apply+re-render sequence, so it's factored out here instead of a
// second near-copy of it.
function setOutputLayer(outputId, layerKey, value) {
  if (!window.KairoLiveEdit.holding()) rebaseHeldLayer(outputId, layerKey, value);
  // Only the switch changed is kept: the others keep following their defaults (a key set or taken off later moves Media).
  const current = { ...(settings.outputLayers && typeof settings.outputLayers === 'object' ? settings.outputLayers : {}) };
  current[outputId] = { ...(current[outputId] && typeof current[outputId] === 'object' ? current[outputId] : {}), [layerKey]: value };
  settings.outputLayers = current;
  saveSettingsPatch({ outputLayers: current });
  applyOutputLayers();
  if (layerKey === 'video' && typeof onVideoLayerChanged === 'function') onVideoLayerChanged();
  outputsChanged();
  // Update the detail panel's plain-language hint in place, if it's open
  // on this same output — without rebuilding the checkboxes themselves
  // (that would interrupt whichever control the click is still bubbling
  // from).
  if (selectedOutputId === outputId) {
    const hint = document.querySelector('.outputs-layers-hint');
    if (hint) hint.textContent = buildOutputLayersHint(outputId).textContent;
    const cb = document.querySelector(`.output-layer-checks input[data-layer-key="${layerKey}"]`);
    if (cb && cb.checked !== value) cb.checked = value;
  }
}

function buildLayerChecksRow(outputId, map) {
  const row = document.createElement('div');
  row.className = 'output-layer-checks';
  const want = (map || outputLayerMap())[outputId];
  const monitor = isMonitorOutput(outputId);
  visibleLayerKeys().forEach(([layerKey, label]) => {
    const wrap = document.createElement('label');
    wrap.className = 'output-layer-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = want[layerKey] !== false;
    cb.dataset.layerKey = layerKey;
    if (monitor && layerKey === 'media') { cb.checked = false; cb.disabled = true; wrap.title = 'A Monitor shows words only'; }
    else if (layerKey === 'video' && !isDirectorOn()) { cb.disabled = true; wrap.title = DIRECTOR_ONLY_NOTE; wrap.classList.add('na'); }
    else if (layerKey === 'video' && !outputSupportsVideo(outputId)) { cb.checked = false; cb.disabled = true; wrap.title = VIDEO_NATIVE_NOTE; }
    else cb.addEventListener('change', () => setOutputLayer(outputId, layerKey, cb.checked));
    wrap.appendChild(cb);
    wrap.appendChild(document.createTextNode(label));
    row.appendChild(wrap);
  });
  // Text only — display outputs (NDI/Syphon render natively and don't offer
  // it; a Monitor is always words only).
  if (displayOutputs().some(d => d.id === outputId)) {
    const wrap = document.createElement('label');
    wrap.className = 'output-layer-check';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.dataset.textOnly = '1';
    if (monitor) { cb.checked = true; cb.disabled = true; wrap.title = 'A Monitor shows words only'; }
    else {
      cb.checked = !!outputTextOnlyMap()[outputId];
      wrap.title = 'Just the words — no background, shapes, pictures or media';
      cb.addEventListener('change', () => setOutputTextOnly(outputId, cb.checked));
    }
    wrap.appendChild(cb);
    wrap.appendChild(document.createTextNode('Text only'));
    row.appendChild(wrap);
  }
  return row;
}

// A link for OBS, in the one OBS section (a screen's own card has none; owner 2026-12-04): its Browser Source shows this output, with no plugin or password. The link keeps
// working after Kairo restarts; Reset link makes a new one and the old one stops (kairo-server
// output_links.rs).
// `output`: the output's id, or a function giving it (the OBS panel's picker). `label` and `control`
// (a row under the buttons) are for that panel.
function appendObsLinkSection(host, output, { label: title = 'OBS', control = null } = {}) {
  const outputId = () => (typeof output === 'function' ? output() : output);
  const section = document.createElement('div');
  section.className = 'outputs-obs-link';
  section.dataset.unnumbered = '';   // part of this output's panel, not a step of the page
  const head = document.createElement('div');
  head.className = 'settings-section-head';
  const label = document.createElement('div');
  label.className = 'settings-section-label';
  label.textContent = title;
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'modal-btn secondary';
  reset.textContent = 'Reset link';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'modal-btn primary';
  copy.textContent = 'Copy link for OBS';
  head.append(label, reset, copy);
  const hint = document.createElement('p');
  hint.className = 'setting-hint';
  hint.textContent = 'In OBS: + → Browser → paste this link. Set the size to 1920 × 1080.';
  const note = document.createElement('p');
  note.className = 'setting-hint';
  note.setAttribute('role', 'status');
  note.hidden = true;
  const say = (text) => { note.textContent = text; note.hidden = !text; };
  section.append(head, ...(control ? [control] : []), hint, note);
  host.appendChild(section);

  const linkFrom = async (res) => {
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.url) throw new Error(kairoErrorText(body, `HTTP ${res.status}`));
    return body.url;
  };
  copy.addEventListener('click', async () => {
    copy.disabled = true;
    try {
      await kairoCopyText(await linkFrom(await fetch(`${SERVER}/api/output-link?output=${encodeURIComponent(outputId())}`)));
      say('Link copied.');
    } catch (err) {
      kairoLogFailure('obs-link-copy-failed', { output: outputId() })(err);
      say('The link couldn’t be copied. Try again.');
    } finally { copy.disabled = false; }
  });
  reset.addEventListener('click', async () => {
    const ok = await confirmDialog('OBS stops showing this output until you paste the new link.', { title: 'Reset link', confirmLabel: 'Reset link' });
    if (!ok) return;
    reset.disabled = true;
    try {
      await kairoCopyText(await linkFrom(await fetch(`${SERVER}/api/output-link/reset`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ output: outputId() }) })));
      say('New link copied. Paste it into OBS.');
    } catch (err) {
      kairoLogFailure('obs-link-reset-failed', { output: outputId() })(err);
      say('The link couldn’t be reset. Try again.');
    } finally { reset.disabled = false; }
  });
}

function appendOutputLayersSection(host, outputId, map) {
  // What an output shows is set once, in Output Control below; a second copy of the
  // same switches here is what made the two read as different settings.
  // The switches sit right under this output's settings, so no pointer is needed.
}

// "create a new subsection called output control, this will have a
// vertical list of all things that can be sent to the display" (owner:
// a matrix, layers as rows, outputs as columns). Same outputLayerMap()/setOutputLayer data every per-output
// detail panel already edits — this is just every output's layers laid
// out together instead of one at a time. OBS excluded (see
// buildLayerChecksRow's own comment — no per-layer config, single fixed
// text-only integration).
// Output Control: one card per place the content goes. Each card lists what that
// output shows, as plain switches with the user's own output name on top, and one
// sentence saying what is on and what is hidden. Things that can't apply (media on
// a Monitor, text-only on NDI) stay dimmed with the reason on hover.
const OC_ROWS = [
  { key: 'bible', label: 'Scripture' },
  { key: 'slide', label: 'Slides and songs' },
  { key: 'timer', label: 'Timer' },
  { key: 'media', label: 'Media' },
  { key: 'overlay', label: 'Overlays' },
  { key: 'message', label: 'Alerts' },
  { key: 'video', label: 'Video input' },
  { key: 'textOnly', label: 'Words only' },
];

// What a switch does for this output: { on, disabled, why }.
function ocChipState(row, o, map, textOnly) {
  if (row.key === 'textOnly') {
    if (o.monitor) return { on: true, disabled: true, why: 'A Monitor shows words only' };
    if (o.type !== 'display') return { on: false, disabled: true, why: `Not available for ${outputTypeLabel(o.type)}` };
    return { on: !!textOnly[o.id], disabled: false, why: 'Just the words: no background, shapes or pictures' };
  }
  if (row.key === 'media' && o.monitor) return { on: false, disabled: true, why: 'A Monitor shows words only' };
  if (row.key === 'video' && !isDirectorOn()) return { on: map[o.id]?.video === true, disabled: true, why: DIRECTOR_ONLY_NOTE };
  if (row.key === 'video') return outputSupportsVideo(o.id) ? { on: map[o.id]?.video === true, disabled: false, why: '' } : { on: false, disabled: true, why: VIDEO_NATIVE_NOTE };
  if (row.key === 'message' && !o.monitor) return { on: map[o.id]?.message === true, disabled: false, why: 'Alerts go to the Monitors; switch on to show them on this screen too' };
  return { on: map[o.id]?.[row.key] !== false, disabled: false, why: '' };
}

// Sets one kind of content on or off for some outputs, saving once.
function setRowForOutputs(row, ids, value) {
  if (row.key === 'textOnly') { ids.forEach(id => setOutputTextOnly(id, value)); return; }
  const current = outputLayerMap();
  ids.forEach(id => { current[id] = { ...current[id], [row.key]: value }; });
  // A switch from Routing or Output Control reaches the screens now, and Not now on a held style keeps it.
  if (!window.KairoLiveEdit.holding()) ids.forEach(id => rebaseHeldLayer(id, row.key, value));
  settings.outputLayers = current;
  saveSettingsPatch({ outputLayers: current });
  applyOutputLayers();
  if (row.key === 'video' && typeof onVideoLayerChanged === 'function') onVideoLayerChanged();
  outputsChanged();
}

// A Look applied to ONE display (owner, 2026-10-17: layouts at an individual display level): the layers it
// switches on or off, its screen theme (frame) and its video input, for this output only. Switches this
// display cannot take (media on a Monitor, video outside Director mode) are left as they are.
function applyLayoutToDisplay(look, o, map, textOnly) {
  const keys = ['bible', 'slide', 'media', 'timer', 'video'];
  const rowOf = (k) => OC_ROWS.find(r => r.key === k);
  keys.forEach((k) => {
    const row = rowOf(k);
    if (!row) return;
    const st = ocChipState(row, o, map, textOnly);
    const want = look.layers ? look.layers[k] !== false : true;
    if (!st.disabled && st.on !== want) setRowForOutputs(row, [o.id], want);
  });
  // Its screen theme: this display's frame, or none.
  const frames = { ...(settings.outputFrames && typeof settings.outputFrames === 'object' ? settings.outputFrames : {}) };
  if (look.themeId) frames[o.id] = look.themeId; else delete frames[o.id];
  settings.outputFrames = frames;
  saveSettingsPatch({ outputFrames: frames });
  if (typeof applyOutputFrames === 'function') applyOutputFrames();
  // Its video input, when it carries video here.
  if (isDirectorOn() && typeof setVideoLiveFor === 'function' && outputSupportsVideo(o.id)) {
    const list = typeof videoSourceList === 'function' ? videoSourceList().filter(x => x.enabled !== false) : [];
    const id = look.videoId === '@first' ? (list[0] && list[0].id) : look.videoId;
    setVideoLiveFor([o.id], id && list.some(x => x.id === id) ? id : null);
  }
  settings.outputLayouts = { ...(settings.outputLayouts || {}), [o.id]: look.id };
  saveSettingsPatch({ outputLayouts: settings.outputLayouts });
}

// A display follows the Director's Look (nothing saved for it, the default), has a Look of its own
// (its id), or none ('@none': its own theme, whatever the Director sends). Owner, 2026-10-18: "every
// connected display can then decide if they want to follow that set structure or customize".
// mode: 'follow' or 'none'. The display's layer switches stay as they are: set them on the card.
function clearLayoutFromDisplay(o, mode) {
  const layoutsMap = { ...(settings.outputLayouts || {}) };
  if (mode === 'none') layoutsMap[o.id] = '@none'; else delete layoutsMap[o.id];
  settings.outputLayouts = layoutsMap;
  saveSettingsPatch({ outputLayouts: layoutsMap });
  // The frame it had (its own Look's, or the Director's) comes off; following, the Director puts its own back.
  const frames = { ...(settings.outputFrames && typeof settings.outputFrames === 'object' ? settings.outputFrames : {}) };
  if (frames[o.id]) {
    delete frames[o.id];
    settings.outputFrames = frames;
    saveSettingsPatch({ outputFrames: frames });
    if (typeof applyOutputFrames === 'function') applyOutputFrames();
  }
  if (mode !== 'none') window.KairoVideoDirector?.reapplyLayout?.();
}

// Director mode on or off changes what a card offers (the layout picker, the video switch).
if (typeof onDirectorChange === 'function') onDirectorChange(() => renderOutputControlMatrix());

function mk(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
function renderOutputControlMatrix() {
  const host = document.getElementById('output-control-matrix');
  if (!host) return;
  const outputs = ocOrderOutputs(allConfiguredOutputs().filter(o => o.type !== 'obs'));
  host.innerHTML = '';
  if (!outputs.length) {
    host.innerHTML = '<p class="setting-hint">No outputs yet.</p>';
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'modal-btn primary oc-empty-add';
    add.textContent = 'Add a screen';
    add.addEventListener('click', () => window.KairoShow?.openAddScreen(() => renderOutputsPane(selectedOutputId)));
    host.appendChild(add);
    return;
  }
  const map = outputLayerMap();
  const textOnly = outputTextOnlyMap();

  // Cards or Routing: the same switches, laid out per output or as lines from each layer to its outputs.
  const routing = ocView() === 'routing';
  host.classList.toggle('is-routing', routing);
  document.getElementById('output-control-view')?.replaceChildren(ocViewSwitch(mk, renderOutputControlMatrix));
  if (routing) { host.appendChild(buildOutputRouting(outputs, map, textOnly, mk)); return; }

  outputs.forEach(o => host.appendChild(outputSwitchCard(o, map, textOnly)));
  host.appendChild(layerOrderDiagram(mk));
}

// One output and a switch for each kind of content it can show.
function outputSwitchCard(o, map, textOnly) {
  const card = mk('div', 'oc-card');
  card.dataset.outputId = o.id;
  const head = mk('div', 'oc-card-head');
  head.appendChild(mk('span', 'oc-card-name', o.name));
  head.appendChild(mk('span', 'oc-card-type', outputTypeLabel(o.monitor ? 'monitor' : o.type)));
  const own = o.monitor ? null : ownStyleTag([o.id], mk);
  if (own) head.appendChild(own);
  // A Look for this display alone: which layers it shows, its theme and its video input. Its theme
  // takes over from the display's own theme while it is set; None gives the display its own back.
  // ("Copy from" another output was removed, owner 2026-10-18: a display is set up here, directly.)
  // The Director's own Looks: the same list, seeded with the starters if Director mode has not made it yet.
  // Only where it can apply: Director mode is on, and not on a Monitor (it has its own layout).
  const layouts = isDirectorOn() && !o.monitor ? (window.KairoVideoLooks && window.KairoVideoLooks.load && window.KairoVideoLooks.load()) || [] : [];
  if (layouts.length) {
    const pick = document.createElement('select');
    pick.className = 'setting-input oc-copy';
    pick.title = 'Use the Look picked in Director mode, give this screen one of its own, or None to keep its own theme.';
    pick.setAttribute('aria-label', `Look for ${o.name}`);
    const known = (settings.outputLayouts || {})[o.id];
    const current = layouts.find(l => l.id === known);
    pick.appendChild(Object.assign(document.createElement('option'), { value: '', textContent: 'Look: same as Director mode' }));
    pick.appendChild(Object.assign(document.createElement('option'), { value: '@none', textContent: 'Look: None (its own theme)' }));
    layouts.forEach(l => pick.appendChild(Object.assign(document.createElement('option'), { value: l.id, textContent: `Look: ${l.name}` })));
    pick.value = current ? current.id : known === '@none' ? '@none' : '';
    pick.addEventListener('change', () => {
      const look = layouts.find(l => l.id === pick.value);
      if (look) applyLayoutToDisplay(look, o, map, textOnly);
      else clearLayoutFromDisplay(o, pick.value === '@none' ? 'none' : 'follow');
      outputsChanged();
    });
    head.appendChild(pick);
  }
  card.appendChild(head);

  const grid = mk('div', 'oc-switches');
  const shown = [], hidden = [];
  OC_ROWS.forEach((row) => {
    const st = ocChipState(row, o, map, textOnly);
    if (row.key !== 'textOnly' && !(row.key === 'video' && !isDirectorOn())) (st.on ? shown : hidden).push(row.label);
    const item = mk('label', 'oc-switch' + (st.disabled ? ' na' : ''));
    if (st.why) item.title = st.why;
    const text = mk('span', 'oc-switch-label', row.label);
    const pill = mk('span', 'output-toggle');
    const input = document.createElement('input');
    input.type = 'checkbox'; input.checked = st.on; input.disabled = st.disabled;
    input.addEventListener('change', () => { setRowForOutputs(row, [o.id], input.checked); });
    pill.append(input, mk('span', 'output-toggle-track'));
    item.append(text, pill);
    grid.appendChild(item);
  });
  card.appendChild(grid);

  const words = ocChipState(OC_ROWS.find(r => r.key === 'textOnly'), o, map, textOnly).on;
  const line = shown.length
    ? `${words ? 'Words only: ' : 'Shows '}${shown.join(', ')}${hidden.length ? `. Hidden: ${hidden.join(', ')}` : ''}.`
    : 'Shows nothing right now.';
  card.appendChild(mk('p', 'oc-summary', line));
  return card;
}

// How the layers stack on every screen, top to bottom: a small fixed diagram, so the order is
// something you can see instead of guess. Overlays always sit on top, then a Bible verse.
function layerOrderDiagram(mk) {
  const box = mk('div', 'oc-order');
  box.appendChild(mk('div', 'oc-order-title', 'Order on the screen'));
  const steps = [
    ['Overlays', 'logos and badges, always on top'],
    ['Scripture', 'a Bible verse covers everything below'],
    ['Timer', null],
    ['Slides', 'with their own theme'],
    ['Media', null],
    ...(isDirectorOn() ? [['Video', 'in its own zone when the layout has one']] : []),
    ['Background', 'the theme or layout backdrop'],
  ];
  steps.forEach(([name, note], i) => {
    const row = mk('div', 'oc-order-row');
    row.style.setProperty('--n', String(i));
    row.appendChild(mk('span', 'oc-order-name', name));
    if (note) row.appendChild(mk('span', 'oc-order-note', note));
    box.appendChild(row);
  });
  return box;
}

// Audio pane: sound output (video sound and background music) under the microphone settings.
function renderAudioPaneOutput() {
  const host = document.getElementById('audio-out-host');
  if (!host) return;
  host.innerHTML = '';
  renderAudioOutputDetail(host);
}
document.querySelector('.settings-nav-item[data-pane="audio"]')?.addEventListener('click', renderAudioPaneOutput);
document.getElementById('settings-btn')?.addEventListener('click', () => setTimeout(renderAudioPaneOutput, 0));
renderAudioPaneOutput();

// NDI / Syphon / DeckLink and stream graphics come from snapshots of a hidden output window
// (src-tauri lib.rs run_capture). After a few failures in a row the native side says so here,
// and says again (error null) once frames get through: otherwise those outputs just froze.
if (window.__TAURI__?.event?.listen) {
  window.__TAURI__.event.listen('output-capture-trouble', ({ payload }) => {
    const id = String(payload?.id || '');
    if (!id) return;
    const key = `output-capture-${id}-${payload.stage || 'capture'}`;
    if (payload.error == null) { window.kairoProblemCleared?.(key); return; }
    const out = [...ndiOutputs(), ...syphonOutputs(), ...decklinkOutputs()].find(o => o.id === id);
    const name = out ? `"${out.name}"` : id.startsWith('stream-') ? 'the stream and recording' : 'an output';
    const what = payload.stage === 'syphon' ? `${nativeSenderLabel()} isn't taking new frames for ${name}` : `The graphics for ${name} can't be captured`;
    window.kairoProblem?.(`${what}: it shows the last picture until this clears (${payload.error}).`, key);
  });
}

// The same close, through the server (display.html, /api/output/leave), should the windows not
// share storage.
function leaveOutputScreen(outputId) {
  if (outputId && outputScreenMap()[outputId]) { switchOffDisplay(outputId); publishOutputsCoveringApp(); }
}
