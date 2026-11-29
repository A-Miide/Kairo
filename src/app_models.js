'use strict';

// ── Offline (sherpa-onnx) model installer UI ──────────────────────────────
// Shown only when the Speech Engine toggle is set to "Offline". Streams
// NDJSON progress events from POST /api/offline/install into a progress bar
// so the operator doesn't have to drop to a terminal to run npm scripts.
// Normally the startup bootstrap (bootstrapStartup()) already fetched this
// model before the operator ever opens Settings — this panel is the manual
// fallback for a first install that was skipped, interrupted, or run offline.
//
// Parametrized (not a single fixed IIFE) so the exact same install/progress
// logic can drive a SECOND instance of this widget in the first-run modal
// (its own engine choice, not just Settings) without duplicating any of the
// NDJSON-streaming logic below — only the element ids differ per instance.
// The service language this computer's own language suggests, as a Spoken language value.
function defaultServiceLanguage() {
  const loc = String((navigator.languages && navigator.languages[0]) || navigator.language || 'en-US').toLowerCase();
  const [lang, region] = loc.split('-');
  if (lang === 'en') return ({ gb: 'en-GB', au: 'en-AU', in: 'en-IN' })[region] || 'en-US';
  if (lang === 'pt') return 'pt-BR';
  const known = ['es', 'fr', 'de', 'it', 'nl', 'sv', 'pl', 'uk', 'ru', 'hi', 'id', 'ko', 'ja', 'zh'];
  return known.includes(lang) ? lang : 'en-US';
}

function wireOfflineModelInstaller(ids) {
  // ids.model: 'en' (English) or 'multi' (every other spoken language) — the
  // two offline downloads (sherpa_installer.js MODELS); ids.name: what the
  // status line calls it.
  const model = ids.model === 'multi' ? 'multi' : 'en';
  const name = ids.name || 'Offline model';
  const group       = document.getElementById(ids.group);
  const statusLine  = document.getElementById(ids.statusLine);
  const installBtn  = document.getElementById(ids.installBtn);
  const progressWrap = document.getElementById(ids.progressWrap);
  const progressBar  = document.getElementById(ids.progressBar);
  const progressText = document.getElementById(ids.progressText);
  const engineToggle = document.getElementById(ids.engineToggle);
  if (!group || !installBtn) return;

  // Original "Download offline model…" label, captured once — reused as-is
  // for a fresh install; the update case below gets its own, shorter label
  // rather than trying to keep an exact byte-size annotation in sync with
  // whatever the update download actually is.
  const downloadLabel = installBtn.textContent;

  // Four visible steps — Download, Check, Unpack, Ready — so a long install
  // never looks stuck: the current step is lit, finished ones are ticked, and
  // the bar sweeps on its own while the size isn't known (Check, Unpack).
  const STEPS = [['download', 'Download'], ['check', 'Check'], ['unpack', 'Unpack'], ['ready', 'Ready']];
  let stepsEl = null;
  if (progressWrap && progressBar) {
    progressBar.parentElement.classList.add('model-track');
    stepsEl = document.createElement('div');
    stepsEl.className = 'model-steps';
    STEPS.forEach(([key, label], i) => {
      const st = document.createElement('span');
      st.className = 'model-step';
      st.dataset.step = key;
      st.textContent = `${i + 1}  ${label}`;
      stepsEl.appendChild(st);
    });
    progressWrap.insertBefore(stepsEl, progressBar.parentElement);
  }
  // phase: 'download' | 'check' | 'unpack' | 'ready' | 'failed'
  function showPhase(phase, pct, detail) {
    if (!stepsEl) return;
    const at = STEPS.findIndex(([k]) => k === phase);
    stepsEl.querySelectorAll('.model-step').forEach((el, i) => {
      el.classList.toggle('done', phase === 'ready' ? true : at > i);
      el.classList.toggle('active', phase !== 'ready' && at === i);
      el.classList.toggle('failed', phase === 'failed' && el.classList.contains('active'));
    });
    const track = progressBar.parentElement;
    const sweeping = phase === 'check' || phase === 'unpack';
    track.classList.toggle('sweep', sweeping);
    track.classList.toggle('failed', phase === 'failed');
    progressBar.style.width = phase === 'download' ? `${pct || 0}%` : '100%';
    const text = {
      download: pct == null ? 'Starting…' : `Downloading · ${pct}%${detail ? ' · ' + detail : ''}`,
      check: 'Checking the download…',
      unpack: 'Unpacking the files. This takes a minute.',
      ready: 'Installed.',
    }[phase];
    if (text) progressText.textContent = text;
  }
  const megabytes = (n) => `${Math.round(n / 1048576)} MB`;

  let pollTimer = null;
  async function refreshStatus() {
    try {
      const r = await fetch(`${SERVER}/api/offline/status?model=${model}`);
      const s = await r.json();
      if (s.installing) {
        // Started here or anywhere else (the tour): the same progress, and
        // it keeps updating until it's done.
        const pct = typeof s.progress === 'number' ? s.progress : null;
        statusLine.textContent = pct == null ? 'Downloading…' : `Downloading… ${pct}%`;
        statusLine.style.color = '';
        installBtn.style.display = 'none';
        if (progressWrap) progressWrap.style.display = '';
        if (pct != null && pct >= 100) { statusLine.textContent = 'Unpacking…'; showPhase('unpack'); }
        else showPhase('download', pct);
        clearTimeout(pollTimer);
        pollTimer = setTimeout(() => { if (group.style.display !== 'none') refreshStatus(); }, 1000);
        return;
      }
      clearTimeout(pollTimer);
      if (progressWrap && s.installed) progressWrap.style.display = 'none';
      if (s.needsUpdate) {
        // A model IS present and working (isModelPresent) — just not the
        // MODEL_VERSION this build ships (see sherpa_installer.js's own
        // comment). Distinct from "not installed" so it doesn't read as a
        // fresh operator never having set this up at all.
        statusLine.textContent = `Update available for ${name.toLowerCase()}.`;
        statusLine.style.color = '';
        installBtn.textContent = `Update ${name.toLowerCase()}`;
        installBtn.style.display = '';
      } else if (s.installed) {
        statusLine.textContent = `✓ ${name} installed`;
        statusLine.style.color = 'var(--accent)';
        installBtn.style.display = 'none';
        // Under "Preacher speaks" the status lines already say "Heard offline": nothing to show.
        if (ids.hideWhenInstalled) group.style.display = 'none';
        window.renderLangCapability?.();
        // The Settings → Audio summary was drawn at load, before an install finished.
        if (typeof renderOfflineSummary === 'function') renderOfflineSummary();
      } else {
        statusLine.textContent = `${name} not installed.`;
        // Under "Preacher speaks" the "Needs the offline model…" line already says so.
        if (ids.hideWhenInstalled) statusLine.textContent = '';
        statusLine.style.color = '';
        installBtn.textContent = downloadLabel;
        installBtn.style.display = '';
      }
    } catch {
      statusLine.textContent = 'Cannot reach server.';
    }
  }

  // Show/hide the whole widget based on which engine is selected. Reacts to
  // both a real click (bubbles up before the .active class updates, hence
  // the setTimeout) AND syncToggleGroup's 'toggle-change' event, which fires
  // when loadSettings() restores a previously-saved "Offline" engine
  // programmatically on startup — that path never dispatches a real click,
  // so without this listener the panel stayed hidden (and the download
  // button with it) any time Offline was already the saved engine when
  // Settings was opened, not just when the operator toggled it live.
  // Only the model the spoken language needs shows: English, or the other-
  // languages one — never both, so the two never read as the same download
  // twice. (The first-run wizard's copy is always English: it runs before a
  // spoken language is chosen.)
  function syncVisibility() {
    const active = engineToggle?.querySelector('.toggle-btn.active');
    const isOffline = active?.dataset.engine === 'browser';
    const spoken = String(document.getElementById('stt-language')?.value || settings.sttLanguage || 'en-US').toLowerCase();
    const needed = ids.alwaysEnglish || (model === 'multi') !== spoken.startsWith('en');
    const show = isOffline && needed;
    group.style.display = show ? '' : 'none';
    if (show) refreshStatus();
  }
  engineToggle?.addEventListener('click', () => setTimeout(syncVisibility, 0));
  engineToggle?.addEventListener('toggle-change', syncVisibility);
  document.getElementById('stt-language')?.addEventListener('change', syncVisibility);
  syncVisibility();

  installBtn.addEventListener('click', async () => {
    installBtn.style.display = 'none';
    progressWrap.style.display = '';
    showPhase('download', 0);
    progressText.textContent = 'Connecting…';

    let res;
    try {
      res = await fetch(`${SERVER}/api/offline/install?model=${model}`, { method: 'POST' });
    } catch (err) {
      progressText.textContent = `Failed: ${err.message}`;
      installBtn.style.display = '';
      return;
    }
    if (!res.ok || !res.body) {
      progressText.textContent = `HTTP ${res.status}`;
      installBtn.style.display = '';
      return;
    }

    // Stream NDJSON lines — each line is one progress event from the
    // installer module. We keep a rolling buffer so partial lines stitch
    // back together at the next chunk boundary.
    const reader  = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();   // last fragment may be incomplete
      for (const line of lines) {
        if (!line.trim()) continue;
        let evt;
        try { evt = JSON.parse(line); } catch { continue; }
        if (evt.phase === 'download' && typeof evt.pct === 'number') {
          showPhase('download', evt.pct, evt.total ? `${megabytes(evt.received || 0)} of ${megabytes(evt.total)}` : '');
        } else if (evt.phase === 'verify') {
          showPhase('check');
        } else if (evt.phase === 'extract') {
          showPhase('unpack');
        } else if (evt.phase === 'retry') {
          progressText.textContent = `Connection dropped — resuming (attempt ${evt.attempt + 1}/${evt.maxAttempts})…`;
        } else if (evt.phase === 'done') {
          showPhase('ready');
        } else if (evt.phase === 'complete') {
          if (evt.ok) {
            showPhase('ready');
            setTimeout(() => { progressWrap.style.display = 'none'; refreshStatus(); }, 1500);
          } else {
            showPhase('failed');
            progressText.textContent = `Failed: ${evt.error || 'unknown error'}`;
            installBtn.textContent = 'Try again';
            installBtn.style.display = '';
          }
        }
      }
    }
  });
}

// Settings → Audio: the two offline models are rows (settings_language.js); this adds only what the
// Neural Engine copy of the English model is doing on this Mac (server offline.rs ENGINE_STATE).
let speechEngineState = '';
async function renderOfflineSummary() {
  const box = document.getElementById('offline-summary');
  if (!box) return;
  let en = null;
  try { en = await (await fetch(`${SERVER}/api/offline/status?model=en`)).json(); } catch (_) { en = null; }
  const engine = speechEngineState || en?.engine || '';
  box.replaceChildren();
  const line = (cls, mark, text) => {
    const r = document.createElement('div');
    r.className = `lang-cap-row ${cls}`;
    const m = document.createElement('span'); m.className = 'lang-cap-mark'; m.setAttribute('aria-hidden', 'true'); m.textContent = mark;
    const t = document.createElement('span'); t.textContent = text;
    r.append(m, t);
    box.appendChild(r);
  };
  if (engine === 'preparing') line('preparing', '\u2026', 'Preparing for this Mac. This can take a few minutes; listening starts by itself. Keep Kairo open.');
  else if (en?.installed && engine === 'failed') line('missing', '!', 'The speech engine couldn\u2019t be prepared. Quit and reopen Kairo, or use Deepgram for now.');
}
document.getElementById('speech-engine-toggle')?.addEventListener('click', () => setTimeout(renderOfflineSummary, 0));
document.getElementById('speech-engine-toggle')?.addEventListener('toggle-change', () => renderOfflineSummary());
document.getElementById('stt-language')?.addEventListener('change', () => setTimeout(renderOfflineSummary, 0));
renderOfflineSummary();

// ── Local translation-model installer UI ─────────────────────────────────
// Same NDJSON-progress pattern as the offline-model installer above, for the
// bundled Opus-MT/NLLB models translate.js uses for non-scripture slide text
// (see mt_engine.js/mt_installer.js). French/Spanish/Portuguese are three
// independent downloads — a French-only operator never pays for Portuguese
// — so this renders one row per language, each with its own status/button,
// mirroring the Scripture Packs list just above it in the same pane.
// Downloads can also have been started server-side already (translate.js
// kicks one off in the background the first time that language is actually
// needed), so each row polls while its own install is in progress instead
// of only reacting to its own button click.
const MT_LANGUAGES = [
  { code: 'fr', name: 'French' },
  { code: 'es', name: 'Spanish' },
  { code: 'pt', name: 'Portuguese' },
];

// ── Bible tab toolbar: Primary + Translation dropdowns ──────────────────
// Owner: "in bible menu, there should be 2 dropdowns, 1 for primary and
// translation... let the dropdowns be beside each other." Translation
// drives the SAME settings.bibleTranslateTo the Multi-Language theme's own
// "Translate to" popover (service.js) already used — surfaced directly
// here instead of requiring Theme → Multi-Language → Translate to. Options
// populated from MT_LANGUAGES so it can't drift from every other
// translate-language picker in the app.
if (bibleTranslateToSelect) {
  MT_LANGUAGES.forEach(({ code, name }) => {
    const opt = document.createElement('option');
    opt.value = code;
    opt.textContent = name;
    bibleTranslateToSelect.appendChild(opt);
  });
  bibleTranslateToSelect.value = settings.bibleTranslateTo || '';
  bibleTranslateToSelect.addEventListener('change', () => {
    settings.bibleTranslateTo = bibleTranslateToSelect.value || null;
    saveSettingsPatch({ bibleTranslateTo: settings.bibleTranslateTo });
    renderSecondLangModel();
  });
}

// Under Slide translation: verses come from that language's Bible, ready at once; songs and slides
// need its translator (English to that language), downloaded here (settings_language.js draws the
// same rows in Settings → Downloads). Hidden while the picker is Off.
var _secondLangTimer = null;
async function renderSecondLangModel() {
  const host = document.getElementById('second-lang-model');
  const hint = document.getElementById('second-lang-hint');
  if (!host) return;
  clearTimeout(_secondLangTimer);
  const code = bibleTranslateToSelect?.value;
  if (!code) {
    host.hidden = true; host.replaceChildren();
    if (hint) hint.textContent = 'Pick a language to show the service in two languages at once.';
    return;
  }
  const name = (MT_LANGUAGES.find(l => l.code === code) || {}).name || code;
  const spokenSel = document.getElementById('stt-language');
  const spokenBase = String(spokenSel?.value || 'en').toLowerCase().split('-')[0];
  const spoken = spokenSel?.selectedOptions?.[0]?.textContent || 'English';
  let s = null;
  try { s = await fetch(`${SERVER}/api/translate-model/status?lang=${code}`).then(r => r.json()); } catch { s = null; }
  if (bibleTranslateToSelect.value !== code) return;
  const mk = (title, side) => {
    const row = document.createElement('div'); row.className = 'set-row';
    const t = document.createElement('div'); t.className = 'set-row-text';
    const tt = document.createElement('span'); tt.className = 'set-row-title'; tt.textContent = title; t.append(tt);
    const sd = document.createElement('div'); sd.className = 'set-row-side'; sd.append(...side);
    row.append(t, sd); return row;
  };
  const span = (cls, text) => { const e = document.createElement('span'); e.className = cls; e.textContent = text; return e; };
  const rows = [mk('Verses', [span('set-ok', '\u2713 Ready')])];
  let note = '';
  if (spokenBase !== 'en' && spokenBase !== 'multi') {
    rows.push(mk('Songs and slides', [span('set-row-sub', `No ${spoken} to ${name} translator yet`)]));
    note = `Verses show in both languages. Songs and slides stay in ${spoken}.`;
  } else if (s?.installed) {
    rows.push(mk('Songs and slides', [span('set-ok', '\u2713 Ready')]));
  } else if (s?.installing) {
    rows.push(mk('Songs and slides', [span('set-row-sub', `Downloading\u2026`)]));
    _secondLangTimer = setTimeout(renderSecondLangModel, 2000);
    note = 'Until the download finishes, songs and slides show in English only.';
  } else {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'modal-btn primary set-btn'; btn.textContent = 'Download';
    btn.addEventListener('click', () => {
      btn.disabled = true; btn.textContent = 'Starting\u2026';
      streamMtInstall(code, {
        onProgress: (pct) => { btn.textContent = `${pct}%`; },
        onComplete: () => { renderSecondLangModel(); window.refreshDownloads?.(); },
        onError: (msg) => { toast(`The download stopped: ${msg}`, 'error'); renderSecondLangModel(); },
      });
    });
    rows.push(mk('Songs and slides', [span('set-row-sub', s?.approxMB ? `${s.approxMB} MB` : ''), btn]));
    note = 'Until the download finishes, songs and slides show in English only.';
  }
  host.hidden = false;
  host.replaceChildren(...rows);
  if (hint) hint.textContent = note;
  if (hint) hint.hidden = !note;
}
renderSecondLangModel();

// Primary — real incident found while wiring the new dropdown alongside it:
// this toolbar select (#translation-select) has existed for a while but
// never actually had a live change listener of its own; it only ever
// mirrored settings.translation FROM elsewhere (loadSettings above), so
// changing it here silently did nothing until a full Settings-modal Save
// happened to read the SEPARATE #translation-select-settings dropdown
// instead. Wired for real now, matching every other toolbar control's
// live-apply behavior.
translationSelect?.addEventListener('change', () => {
  settings.translation = translationSelect.value;
  if (translationSettings) translationSettings.value = translationSelect.value;
  saveSettingsPatch({ translation: settings.translation });
});

// Settings → Downloads lists every model and translator (settings_language.js).
function renderMtModelList() {
  window.refreshDownloads?.();
}

async function removeMtModel(code) {
  const btn = document.getElementById(`mt-btn-${code}`);
  if (btn) btn.disabled = true;
  try {
    const r = await fetch(`${SERVER}/api/translate-model/remove`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: code }),
    });
    if (!r.ok) throw new Error(kairoErrorText(await r.json().catch(() => ({})), `the server answered ${r.status}`));
  } catch (err) {
    toast(`Could not remove it: ${err.message}`, 'error');
  }
  if (btn) btn.disabled = false;
  renderMtModelList();
  renderSecondLangModel();
}

// Core NDJSON-install-stream reader, shared by the Settings row above and
// the inline point-of-use upsell below (renderInlineTranslateUpsell) —
// they only differ in how they *render* progress, not in how the install
// itself is kicked off or read. POSTing while the server already has this
// language installing returns 409 (surfaces via onError) — callers that
// want to just watch an already-running install should poll status
// instead of calling this a second time.
async function streamMtInstall(code, { onProgress, onDone, onComplete, onError } = {}) {
  let res;
  try {
    res = await fetch(`${SERVER}/api/translate-model/install`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang: code }),
    });
  } catch (err) {
    onError?.(err.message);
    return;
  }
  if (!res.ok || !res.body) {
    onError?.(`HTTP ${res.status}`);
    return;
  }

  const reader  = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      let evt;
      try { evt = JSON.parse(line); } catch { continue; }
      if (evt.phase === 'download' && typeof evt.pct === 'number') {
        onProgress?.(evt.pct);
      } else if (evt.phase === 'done') {
        onDone?.(!!evt.already);
      } else if (evt.phase === 'complete') {
        onComplete?.(!!evt.ok, evt.error);
      }
    }
  }
}

// ── Downloadable Bibles (bible_packs.rs): the same streaming, for a language's Bible ──
const bibleAvailability = {}; // language code -> true when its Bible is on this computer

let _bibleAvailTries = 0;
async function refreshBibleAvailability() {
  const codes = (typeof LANG_PACKS !== 'undefined' ? LANG_PACKS : []).map(p => p.code).filter(c => c !== 'en');
  let notReady = false;
  await Promise.all(codes.map(async (code) => {
    try {
      const s = await fetch(`${SERVER}/api/bible-packs/status?lang=${code}`).then(r => r.json());
      if (s.ready) bibleAvailability[code] = !!s.present; else notReady = true;
    } catch { notReady = true; }
  }));
  window.renderLangPills?.();
  renderMtModelList();
  // The Bible engine can still be starting when the app opens: ask again shortly.
  if ((notReady || !codes.length) && _bibleAvailTries++ < 12) setTimeout(refreshBibleAvailability, 2500);
}

async function streamBibleInstall(code, { onProgress, onStep, onComplete } = {}) {
  let res;
  try { res = await fetch(`${SERVER}/api/bible-packs/install?lang=${encodeURIComponent(code)}`, { method: 'POST' }); }
  catch (err) { onComplete?.(false, err.message); return; }
  if (!res.ok || !res.body) { onComplete?.(false, `HTTP ${res.status}`); return; }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let finished = false;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      let evt; try { evt = JSON.parse(line); } catch { continue; }
      if (evt.phase === 'download' && typeof evt.pct === 'number') onProgress?.(evt.pct);
      else if (evt.phase === 'verify') onStep?.('verify');
      else if (evt.phase === 'complete') { finished = true; onComplete?.(!!evt.ok, evt.error); }
    }
  }
  if (!finished) onComplete?.(false, 'The download stopped.');
}

// ── Inline "you need this translation pack" upsell ─────────────────────
// Point-of-use counterpart to the Settings row above — same backend
// (/api/translate-model/status + /install), heavier .osp-family styling
// (matches Ollama's status panel) since a mid-workflow upsell needs more
// visual weight than a Settings list row. `container` is any element the
// caller owns (e.g. a popover) that this fully takes over via className/
// innerHTML — callers just need to give it a home and re-render on
// re-open, the same way the Settings row re-polls on its own.
const _inlineMtPollTimers = new WeakMap(); // container -> interval id

function _inlineMtTitle(container, dotClass, text) {
  return `<div class="osp-row"><span class="osp-dot${dotClass ? ' ' + dotClass : ''}"></span><span class="osp-title">${text}</span></div>`;
}

async function renderInlineTranslateUpsell(container, code) {
  if (!container) return;
  clearInterval(_inlineMtPollTimers.get(container));
  const name = (MT_LANGUAGES.find(l => l.code === code) || {}).name || code;
  container.className = 'osp osp-loading';
  container.innerHTML = _inlineMtTitle(container, '', `Checking ${escapeHtml(name)}…`);

  let status;
  try {
    status = await fetch(`${SERVER}/api/translate-model/status?lang=${code}`).then(r => r.json());
  } catch {
    container.className = 'osp osp-err';
    container.innerHTML = _inlineMtTitle(container, '', `Could not check ${escapeHtml(name)}`);
    return;
  }

  if (status.installed) {
    container.className = 'osp osp-ok';
    container.innerHTML = _inlineMtTitle(container, '', `${escapeHtml(name)} is installed`);
    return;
  }

  if (status.installing) {
    // Started elsewhere (Settings, or translate.js's own background
    // kick-off) — watch it instead of firing a second install (the server
    // 409s a concurrent POST for the same language). No live % is
    // available for an install we didn't start ourselves, same as the
    // Settings row in this state.
    container.className = 'osp osp-progress';
    container.innerHTML = _inlineMtTitle(container, 'pulse', `Downloading ${escapeHtml(name)}…`) +
      '<p class="osp-msg">Started elsewhere — installing in the background.</p>';
    // Cleared again here: a second call that ran during the await above set its own already.
    clearInterval(_inlineMtPollTimers.get(container));
    if (!container.isConnected) return; // the popover closed: stop watching
    _inlineMtPollTimers.set(container, setInterval(() => renderInlineTranslateUpsell(container, code), 2000));
    return;
  }

  // Owner: "when a user clicks on french translation, it should
  // retroactively download the french bible... so the translation can be
  // correct." Investigated — there was never actually a missing download:
  // every MT_LANGUAGES entry has a real, already-bundled Bible translation
  // (databases/i18n/{code}.json — the server's translate() tries this FIRST,
  // before ever touching the MT model), so scripture on the Multi-Language
  // split theme already works the instant a language is picked, zero
  // setup. This model download is only for translating NON-scripture slide/
  // announcement text (translate.js's own header comment: "Anything else...
  // run it through a dedicated translation model"). The copy below used to
  // just say "isn't downloaded yet", reading as if the language itself
  // wasn't ready — misleading for exactly the scripture use case this app
  // is built around.
  container.className = 'osp osp-warn';
  container.innerHTML =
    _inlineMtTitle(container, '', `Scripture in ${escapeHtml(name)} is ready — no download needed`) +
    `<p class="osp-msg">To also translate non-scripture slides/announcements into ${escapeHtml(name)}, install the local model${status.approxMB ? ` (~${status.approxMB}MB)` : ''} — runs offline once installed.</p>` +
    `<div class="osp-actions"><button class="osp-btn osp-btn-primary" id="osp-inline-install">Download ${escapeHtml(name)}</button></div>`;
  container.querySelector('#osp-inline-install')?.addEventListener('click', () => _startInlineTranslateInstall(container, code, name));
}

function _startInlineTranslateInstall(container, code, name) {
  container.className = 'osp osp-progress';
  container.innerHTML =
    _inlineMtTitle(container, 'pulse', `Downloading <strong>${escapeHtml(name)}</strong>`) +
    '<div class="osp-progress-bar"><div class="osp-progress-fill" id="osp-inline-fill" style="width:0%"></div></div>' +
    '<div class="osp-progress-meta" id="osp-inline-meta"></div>';
  const fillEl = container.querySelector('#osp-inline-fill');
  const metaEl = container.querySelector('#osp-inline-meta');
  streamMtInstall(code, {
    onProgress: (pct) => { if (fillEl) fillEl.style.width = `${pct}%`; if (metaEl) metaEl.textContent = `${pct}%`; },
    onDone: () => { if (metaEl) metaEl.textContent = 'Finishing…'; },
    onComplete: (ok, error) => {
      if (ok) {
        container.className = 'osp osp-ok';
        container.innerHTML = _inlineMtTitle(container, '', `${escapeHtml(name)} is installed`);
      } else {
        container.className = 'osp osp-err';
        container.innerHTML = _inlineMtTitle(container, '', `Failed: ${escapeHtml(error || 'unknown error')}`);
      }
    },
    onError: (msg) => {
      container.className = 'osp osp-err';
      container.innerHTML = _inlineMtTitle(container, '', `Failed: ${escapeHtml(msg)}`);
    },
  });
}

renderMtModelList();
refreshBibleAvailability();

// The semantic layer ("meaning-based Candidates") used to have its own
// install/download UI+polling here — owner, 2026-09-22: "this is part of
// our engine, it should be bundled up with the app... users should not
// know it's there." The model is already a bundled resource
// (tauri.conf.json) and loads automatically on startup — there was never
// really anything for a user to install. Removed; see index.html's own
// comment at the former "Meaning-Based Candidates" settings section for
// the full explanation.

// Auto-refresh the mic list when a USB headset / interface is plugged in or
// out. The OS fires a single `devicechange` for the event but Chromium often
// emits 2-3 in quick succession during enumeration — debounce so we don't
// thrash the dropdown.
let _deviceChangeTimer = null;
navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  clearTimeout(_deviceChangeTimer);
  _deviceChangeTimer = setTimeout(populateAudioDevices, 250);
});
