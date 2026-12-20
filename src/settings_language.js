// Settings → Language, Audio's offline models and Settings → Downloads: one set of rows for every
// download Kairo has, so the places always agree (owner, 2026-11-05). A setting has one home; the other
// pages show its value with a "Change" link (settings_logic.js HOMES, settings_saved.js).
//   Language: the preacher speaks → Kairo hears it with (a link to Audio) → Bible version (its home) → Slide translation.
//   Audio: the engine, and both offline models, the one the service language needs marked (their home).
//   Downloads: everything Kairo can download, per language; the listening model is a link to Audio.
//   Bible: the version is a link to Language.
// Status comes from the server (/api/offline/status, /api/translate-model/status); downloads use the
// same install routes as before (offline: /api/offline/install, translators: streamMtInstall).
(function () {
  const $ = (id) => document.getElementById(id);
  const MODELS = {
    en: { name: 'English only', sub: 'English services.' },
    multi: { name: 'Multilingual', sub: 'English, Spanish, Portuguese, French and German, and services that switch between them.' },
  };
  const VERSION_NAMES = { KJV: 'King James Version', BSB: 'Berean Standard Bible' };

  const { el } = window.KairoUI;
  const ok = (text) => el('span', 'set-ok', `✓ ${text}`);
  const button = (label, primary, onClick) => {
    const b = el('button', `modal-btn ${primary ? 'primary' : 'secondary'} set-btn`, label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  };
  const link = (label, onClick) => {
    const b = el('button', 'lang-link', label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  };
  const progress = (pct) => {
    const wrap = el('span', 'set-progress');
    wrap.append(el('span', null, pct == null ? 'Downloading…' : `Downloading ${pct}%`));
    const bar = el('span', 'set-bar');
    const fill = el('i');
    fill.style.width = `${pct || 0}%`;
    bar.append(fill);
    wrap.append(bar);
    return wrap;
  };
  // The model being got ready (macOS preparing it for a Mac's Neural Engine, about five minutes; loading on a graphics card, under
  // one): the time so far and a bar toward the usual time (it can run longer). `usual` is the server's, in seconds.
  const preparing = (since, usual = 300) => {
    const secs = since ? Math.max(0, Math.round((Date.now() - since) / 1000)) : 0;
    const wrap = el('span', 'set-progress');
    const long = secs > usual * 1.6;
    const about = usual >= 60 ? `~${Math.round(usual / 60)} min` : `~${usual} s`;
    wrap.append(el('span', null, `${long ? 'Still preparing' : 'Preparing'} \u00b7 ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}${long ? '' : ` of ${about}`}`));
    const bar = el('span', 'set-bar');
    const fill = el('i');
    fill.style.width = `${Math.min(95, Math.round((secs / usual) * 100))}%`;
    bar.append(fill);
    wrap.append(bar);
    return wrap;
  };
  function row({ title, sub, right = [] }) {
    const r = el('div', 'set-row');
    const text = el('div', 'set-row-text');
    text.append(el('span', 'set-row-title', title));
    if (sub) text.append(el('span', 'set-row-sub', sub));
    const side = el('div', 'set-row-side');
    side.append(...right.filter(Boolean));
    r.append(text, side);
    return r;
  }

  const get = async (url) => { try { return await (await fetch(`${SERVER}${url}`)).json(); } catch (_) { return null; } };
  const offlineStatus = (m) => get(`/api/offline/status?model=${m}`);
  // What this computer listens with (the server decides: Whisper turbo on a computer suited to it).
  const engineStatus = () => get('/api/offline/engine');
  const mtStatus = (code) => get(`/api/translate-model/status?lang=${code}`);

  const spokenBase = () => String($('stt-language')?.value || settings.sttLanguage || 'en-US').toLowerCase().split('-')[0];
  const serviceName = () => $('stt-language')?.selectedOptions?.[0]?.textContent || 'English';
  const neededModel = () => (spokenBase() === 'en' ? 'en' : 'multi');
  const engine = () => ($('speech-engine-toggle')?.querySelector('.toggle-btn.active')?.dataset.engine || settings.speechEngine || 'deepgram');
  const offlineChosen = () => engine() === 'browser' || engine() === 'offline';
  const hasKey = () => !!(($('deepgram-key')?.value || '').trim() || settings.deepgramApiKey);
  const openPane = (pane) => { if (typeof showSettingsPane === 'function') showSettingsPane(pane); };


  // ── Whisper turbo: where this computer is suited to it, the only speech model shown ──
  // One row and one button, no languages to choose: it is downloaded, then got ready in the background (on a Mac, macOS prepares it,
  // about 5 minutes once and after some updates; on a graphics card, under a minute),
  // and Start waits for it (offline.rs). `eng` is /api/offline/engine.
  const whisperOn = (eng) => !!eng?.suited;
  function whisperSide(eng) {
    const w = eng.whisper || {};
    if (w.installing || running.has('whisper')) return [progress(typeof w.progress === 'number' ? w.progress : null)];
    if (w.installed && w.state === 'preparing') return [preparing(w.since, w.prepareSecs || 300)];
    if (w.installed && w.state === 'failed') return [el('span', 'set-row-sub', 'Could not be prepared'), button('Try again', false, () => installOffline('whisper'))];
    if (w.installed) return [ok('Ready')];
    return [button('Download', true, () => installOffline('whisper'))];
  }
  function whisperRow(eng, { short = false } = {}) {
    const w = eng.whisper || {};
    const sub = short ? eng.text : `${eng.text}${w.installed ? '' : ` ${w.approxMB} MB, once.`}`;
    return row({ title: 'Whisper turbo', sub, right: [w.installed ? null : el('span', 'set-row-sub', `${w.approxMB} MB`), ...whisperSide(eng)] });
  }

  // ── Downloads that are running, started here or anywhere else ──
  const running = new Set();
  async function installOffline(model) {
    running.add(model);
    refresh();
    try {
      const res = await fetch(`${SERVER}/api/offline/install?model=${model}`, { method: 'POST' });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) {
          let evt;
          try { evt = JSON.parse(line); } catch { continue; }
          if (evt.phase === 'complete' && !evt.ok) toast(`The download stopped: ${evt.error || 'unknown error'}`, 'error');
        }
      }
    } catch (err) {
      toast(`The download stopped: ${err.message}`, 'error');
    }
    running.delete(model);
    refresh();
    if (typeof renderOfflineSummary === 'function') renderOfflineSummary();
  }
  function installTranslator(code) {
    running.add(`mt-${code}`);
    refresh();
    streamMtInstall(code, {
      onComplete: (success, error) => {
        running.delete(`mt-${code}`);
        if (!success) toast(`The download stopped: ${error || 'unknown error'}`, 'error');
        refresh();
      },
      onError: (msg) => { running.delete(`mt-${code}`); toast(`The download stopped: ${msg}`, 'error'); refresh(); },
    });
  }

  // What a model's row shows on its right: installed, downloading, or the button to get it.
  function modelSide(model, st, primary) {
    if (st?.installing || running.has(model)) return [progress(typeof st?.progress === 'number' ? st.progress : null)];
    if (st?.needsUpdate) return [button('Update', primary, () => installOffline(model))];
    if (st?.installed) return [ok('Installed')];
    return [button('Download', primary, () => installOffline(model))];
  }
  function translatorSide(code, st, primary, removable) {
    if (st?.installing || running.has(`mt-${code}`)) return [progress(null)];
    if (st?.installed) return [ok('Installed'), removable ? button('Remove', false, () => removeMtModel(code)) : null];
    return [button('Download', primary, () => installTranslator(code))];
  }
  const size = (st) => (st?.approxMB ? `${st.approxMB} MB` : '');

  // The model this computer listens with when Offline: its name, and how far it is from ready.
  function listeningModel(en, multi, eng) {
    if (whisperOn(eng)) return { name: 'Whisper turbo', state: eng.whisper?.installed ? 'ready' : 'missing' };
    const need = neededModel();
    const st = need === 'en' ? en : multi;
    return { name: MODELS[need].name, state: st?.installing || running.has(need) ? 'downloading' : st?.installed ? 'ready' : 'missing' };
  }
  const MODEL_STATE = { ready: 'installed', downloading: 'downloading', missing: 'not downloaded' };

  // ── Language, step 2: how Kairo hears it (set in Audio, shown here) ──
  function renderLangEngine(en, multi, eng) {
    const host = $('lang-engine');
    if (!host) return;
    const { homeLine } = window.KairoSettingsHome;
    if (!offlineChosen()) { host.replaceChildren(homeLine('engine', 'Deepgram', hasKey() ? '' : 'no key yet')); return; }
    const m = listeningModel(en, multi, eng);
    host.replaceChildren(homeLine('engine', 'Offline', `${m.name} ${MODEL_STATE[m.state]}`));
  }

  // ── Tour, Listening step: the one model the language picked on the first step needs ──
  function renderTourModel(en, multi, eng) {
    const host = $('first-run-model');
    if (!host) return;
    if (whisperOn(eng)) {
      host.replaceChildren(whisperRow(eng));
      return;
    }
    const need = neededModel();
    const st = need === 'en' ? en : multi;
    host.replaceChildren(row({ title: MODELS[need].name, sub: `For ${serviceName()}. ${st?.installed ? '' : size(st)}`, right: modelSide(need, st, true) }));
  }

  // ── Listening area: Offline chosen but its model not downloaded ──
  // Nothing downloads by itself, not at launch and not in the tour. A computer set to Offline without its model
  // says so above the transcript, with the download and its progress there, so Start Listening never meets a gap.
  function renderListenOffer(en, multi, eng) {
    const host = $('listen-model-offer');
    if (!host) return;
    const whisper = whisperOn(eng);
    const need = neededModel();
    const st = need === 'en' ? en : multi;
    const missing = whisper ? !eng.whisper?.installed : st && !st.installed;
    if (!offlineChosen() || !missing) { host.hidden = true; host.replaceChildren(); return; }
    host.hidden = false;
    host.replaceChildren(whisper ? whisperRow(eng) : row({ title: `Offline speech: ${MODELS[need].name}`, sub: `Needed for ${serviceName()}. ${size(st)}, downloaded once.`, right: modelSide(need, st, true) }));
  }

  // ── Audio: both offline models ──
  // The model this language needs is shown; the other sits in a closed row beneath it, so the Offline card stays about as tall as
  // Deepgram's. It opens by itself while it is downloading, and stays as the operator left it.
  let otherModelOpen = false;
  function renderAudioModels(en, multi, eng) {
    const host = $('offline-models');
    if (host && whisperOn(eng)) {
      host.replaceChildren(whisperRow(eng, { short: true }));
    } else if (host) {
      const need = neededModel();
      const rowFor = (m) => {
        const st = m === 'en' ? en : multi;
        // One short line here (the card sits beside Deepgram's); the full text is on Language and Downloads.
        const sub = m === need ? `Needed for ${serviceName()}` : (m === 'multi' ? 'Five languages' : 'English services');
        return row({ title: MODELS[m].name, sub, right: [st?.installed ? null : el('span', 'set-row-sub', size(st)), ...modelSide(m, st, m === need)] });
      };
      const other = need === 'en' ? 'multi' : 'en';
      const otherSt = other === 'en' ? en : multi;
      const more = document.createElement('details');
      more.className = 'au-other-model';
      more.open = otherModelOpen || !!(otherSt?.installing || running.has(other));
      more.addEventListener('toggle', () => { otherModelOpen = more.open; });
      const summary = document.createElement('summary');
      summary.textContent = `Other model: ${MODELS[other].name}${otherSt?.installed ? ' (installed)' : ''}`;
      more.append(summary, rowFor(other));
      host.replaceChildren(rowFor(need), more);
    }
    const name = $('au-service-lang-name');
    if (name) name.textContent = serviceName();
    const free = $('deepgram-free');
    if (free) free.hidden = hasKey();
  }

  // ── Downloads ──
  async function renderDownloads(en, multi, eng) {
    const listening = $('dl-listening');
    if (!listening) return;
    const mt = await Promise.all(MT_LANGUAGES.map((l) => mtStatus(l.code)));
    const model = listeningModel(en, multi, eng);
    listening.replaceChildren(window.KairoSettingsHome.homeLine('offlineModel', model.name, MODEL_STATE[model.state]));
    $('dl-translation')?.replaceChildren(...MT_LANGUAGES.map((l, i) => row({
      title: l.name,
      sub: l.code === 'pt' ? 'Larger model. Its licence allows non-commercial use only.' : '',
      right: [el('span', 'set-row-sub', size(mt[i])), ...translatorSide(l.code, mt[i], false, true)],
    })));
    const api = await get('/api/api-bible/mine');
    const saved = (api?.bibles || []).filter((b) => b.total && b.chapters >= b.total).length;
    const packs = LANG_PACKS.map((p) => `${p.name} (${p.translations.replace(/\s*\(.*\)$/, '').replace(' · ', ', ')})`).join(', ');
    $('dl-bibles')?.replaceChildren(
      row({ title: 'Built in', sub: packs, right: [ok('Included')] }),
      row({
        title: 'Saved from API.Bible',
        sub: 'Offline copies of your API.Bible versions.',
        right: [el('span', 'set-row-sub', saved ? `${saved} saved` : 'None saved'), button(saved ? 'Manage' : 'Connect', false, () => openPane('bible'))],
      }),
    );
    const mb = [en, multi, ...mt].filter((s) => s?.installed).reduce((n, s) => n + (s.approxMB || 0), 0) + (eng?.whisper?.installed ? eng.whisper.approxMB : 0);
    const space = $('dl-space');
    if (space) space.textContent = mb ? `${mb >= 1000 ? `${(mb / 1000).toFixed(2)} GB` : `${mb} MB`} used on this computer` : 'Nothing downloaded yet';
  }

  // ── Language, step 3: one picker for the version, grouped by language ──
  function versionName(code) {
    return VERSION_NAMES[code] ? `${VERSION_NAMES[code]} (${code})` : code;
  }
  function renderBibleVersions() {
    const sel = $('lang-bible-version');
    const langSel = $('bible-language');
    const tr = $('translation-select-settings');
    if (!sel || !langSel || !tr || typeof LANG_PACKS === 'undefined') return;
    const base = spokenBase();
    const order = [...LANG_PACKS].sort((a, b) => (b.code === base) - (a.code === base) || (b.code === 'en') - (a.code === 'en'));
    sel.replaceChildren(...order.map((p) => {
      const g = el('optgroup');
      g.label = p.name;
      if (p.code === 'en') {
        [...tr.options].forEach((o) => g.append(new Option(`English \u00b7 ${versionName(o.value)}`, `en:${o.value}`)));
      } else {
        const label = p.translations.replace(/\s*\(.*\)$/, '');
        // The app's dropdowns list options without their group, so each says its language.
        g.append(new Option(`${p.name} \u00b7 ${/New Testament/.test(label) ? 'New Testament' : label}`, p.code));
      }
      return g;
    }));
    sel.value = (langSel.value || 'en') === 'en' ? `en:${tr.value || 'KJV'}` : langSel.value;
    renderBibleHome();
    // A Bible in another language than the preacher's: allowed (an English service shown in
    // Yoruba), and said plainly, with the way back.
    const note = $('lang-bible-mismatch');
    if (note) {
      const bibleLang = LANG_PACKS.find((p) => p.code === (langSel.value || 'en'));
      const servicePack = LANG_PACKS.find((p) => p.code === base);
      const differs = servicePack && bibleLang && bibleLang.code !== base;
      note.hidden = !differs;
      if (differs) {
        note.replaceChildren(`The preacher speaks ${servicePack.name}, so verses read aloud in ${servicePack.name} may not be recognised in a ${bibleLang.name} Bible. `,
          link(`Use ${servicePack.name}`, () => { langSel.value = base; langSel.dispatchEvent(new Event('change')); }));
      }
    }
  }
  // The Bible pane's version is this picker's value with a link here.
  function renderBibleHome() {
    const host = $('bible-version-home');
    const langSel = $('bible-language');
    const tr = $('translation-select-settings');
    if (!host || !langSel || !tr || typeof LANG_PACKS === 'undefined') return;
    const code = langSel.value || 'en';
    const value = code === 'en' ? (tr.value || 'KJV') : (LANG_PACKS.find((p) => p.code === code)?.name || code);
    host.replaceChildren(window.KairoSettingsHome.homeLine('bibleVersion', value));
  }
  $('lang-bible-version')?.addEventListener('change', (e) => {
    const v = e.target.value;
    const langSel = $('bible-language');
    const tr = $('translation-select-settings');
    if (v.startsWith('en:')) {
      const code = v.slice(3);
      tr.value = code;
      settings.translation = code;
      const toolbar = $('translation-select');
      if (toolbar) toolbar.value = code;
      saveSettingsPatch({ translation: code });
      tr.dispatchEvent(new Event('change'));
    }
    const lang = v.startsWith('en:') ? 'en' : v;
    if (langSel.value !== lang) { langSel.value = lang; langSel.dispatchEvent(new Event('change')); }
  });
  $('lang-more-versions')?.addEventListener('click', () => openPane('bible'));
  $('lang-sources-link')?.addEventListener('click', () => window.KairoSettingsHome.go('credits'));
  $('au-service-lang-change')?.addEventListener('click', () => openPane('language'));
  // Versions added or removed (bible_import.js) show up in the picker.
  const tr = $('translation-select-settings');
  if (tr) new MutationObserver(renderBibleVersions).observe(tr, { childList: true, subtree: true });

  // ── Everything at once, and again while something is downloading ──
  let timer = null;
  async function refresh() {
    clearTimeout(timer);
    const [en, multi, eng] = await Promise.all([offlineStatus('en'), offlineStatus('multi'), engineStatus()]);
    renderLangEngine(en, multi, eng);
    renderAudioModels(en, multi, eng);
    renderTourModel(en, multi, eng);
    renderListenOffer(en, multi, eng);
    await renderDownloads(en, multi, eng);
    renderBibleVersions();
    if (typeof renderSecondLangModel === 'function') renderSecondLangModel();
    window.renderLangCapability?.();
    if (en?.installing || multi?.installing || eng?.whisper?.installing || eng?.whisper?.state === 'preparing' || running.size) timer = setTimeout(refresh, 1500);
  }

  $('speech-engine-toggle')?.addEventListener('click', () => setTimeout(refresh, 0));
  $('speech-engine-toggle')?.addEventListener('toggle-change', refresh);
  $('stt-language')?.addEventListener('change', () => setTimeout(refresh, 0));
  $('bible-language')?.addEventListener('change', renderBibleVersions);
  $('deepgram-key')?.addEventListener('input', refresh);
  $('settings-nav')?.addEventListener('click', () => setTimeout(refresh, 0));
  // The saved engine decides whether the Listening area offers the model, and that is known once settings have loaded.
  onSettingsChange((d) => {
    if (d.reason === 'loaded') refresh();
    else if (d.keys?.includes('translation')) renderBibleHome();   // chosen here, in the toolbar, or by voice
  });

  window.renderBibleVersions = renderBibleVersions;
  window.refreshDownloads = refresh;
  refresh();
})();
