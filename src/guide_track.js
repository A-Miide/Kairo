// KAIRO — Settings → Audio → Guide track: the switch, the input and channel the guide comes in on,
// when a called section starts, the guide's level, and the last calls with what each one did.
// The listening is the server's (kairo-server guide.rs); a call is acted on in service_follower.js
// (onSectionCall), which reports here with a 'kairo-section-cue' event.
'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  // The last calls, newest first: { name, what, at }.
  const recent = [];

  async function loadInputs() {
    const sel = $('guide-device');
    const ch = $('guide-channel');
    if (!sel || !ch) return;
    let inputs = [];
    try { inputs = (await fetch(`${SERVER}/api/guide/inputs`).then(kairoReply)).inputs || []; }
    catch (err) { kairoLogFailure('guide-inputs-failed')(err); }
    const want = settings.guideDevice || '';
    sel.innerHTML = '';
    const def = document.createElement('option');
    def.value = ''; def.textContent = 'System default input';
    sel.appendChild(def);
    inputs.forEach((i) => {
      const o = document.createElement('option');
      o.value = i.name; o.textContent = i.name; o.dataset.channels = i.channels;
      sel.appendChild(o);
    });
    // A chosen input that isn't connected now stays chosen, marked so.
    if (want && !inputs.some(i => i.name === want)) {
      const o = document.createElement('option');
      o.value = want; o.textContent = `${want} (not connected)`;
      sel.appendChild(o);
    }
    sel.value = want;
    fillChannels();
  }

  function fillChannels() {
    const sel = $('guide-device');
    const ch = $('guide-channel');
    const n = Number(sel.selectedOptions[0]?.dataset.channels) || 2;
    const want = Number(settings.guideChannel) || 0;
    ch.innerHTML = '';
    const all = document.createElement('option');
    all.value = '0'; all.textContent = 'All mixed';
    ch.appendChild(all);
    for (let c = 1; c <= Math.max(n, want); c++) {
      const o = document.createElement('option');
      o.value = String(c); o.textContent = `Channel ${c}`;
      ch.appendChild(o);
    }
    ch.value = String(want);
  }

  function renderTiming() {
    const timing = settings.guideTiming || 'count';
    $('guide-timing').value = timing;
    const bars = timing === 'bars';
    // "After the count" waits the seconds below for a guide that doesn't count.
    const show = timing !== 'call';
    $('guide-amount-group').hidden = !show;
    $('guide-amount-label').textContent = bars ? 'Bars' : 'Seconds';
    $('guide-amount').value = bars ? (settings.guideBars ?? 1) : (settings.guideSeconds ?? 2);
    $('guide-amount').title = timing === 'count' ? 'For a guide that names the section without counting' : '';
  }

  function render() {
    const on = !!settings.guideEnabled;
    $('guide-enabled').checked = on;
    ['guide-device', 'guide-channel', 'guide-timing', 'guide-amount'].forEach(id => { $(id).disabled = !on; });
    renderTiming();
    renderCalls();
  }

  function renderStatus(s) {
    const el = $('guide-status');
    const meter = $('guide-level');
    if (!el || !meter) return;
    const on = !!settings.guideEnabled;
    el.textContent = !on ? 'Off' : s.state === 'listening' ? 'Listening' : s.state === 'error' ? s.detail : 'Starting…';
    el.title = on && s.detail ? s.detail : '';
    el.classList.toggle('osc-error', on && s.state === 'error');
    if (!on || s.state !== 'listening') {
      meter.dataset.state = 'idle';
      meter.querySelector('.input-level-meter i').style.width = '0%';
    }
  }

  function renderCalls() {
    const list = $('guide-calls');
    if (!list) return;
    list.innerHTML = '';
    recent.slice(0, 5).forEach((c) => {
      const row = document.createElement('div');
      row.className = 'dl-row';
      const time = new Date(c.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
      row.innerHTML = `<span class="guide-call-time">${escapeHtml(time)}</span><span class="dl-name"><strong>${escapeHtml(c.name)}</strong> · ${escapeHtml(c.what)}</span>`;
      list.appendChild(row);
    });
  }

  async function refresh() {
    render();
    await loadInputs();
    try { renderStatus(await fetch(`${SERVER}/api/guide/status`).then(kairoReply)); }
    catch (err) { kairoLogFailure('guide-status-failed')(err); }
  }

  async function save(patch) {
    Object.assign(settings, patch);
    render();
    await saveSettingsPatch(patch);
  }

  $('guide-enabled')?.addEventListener('change', (e) => save({ guideEnabled: e.target.checked }));
  $('guide-device')?.addEventListener('change', (e) => { fillChannels(); save({ guideDevice: e.target.value, guideChannel: Number($('guide-channel').value) || 0 }); });
  $('guide-channel')?.addEventListener('change', (e) => save({ guideChannel: Number(e.target.value) || 0 }));
  $('guide-timing')?.addEventListener('change', (e) => save({ guideTiming: e.target.value }));
  $('guide-amount')?.addEventListener('change', (e) => {
    const v = Number(e.target.value);
    if (!(v >= 0 && v <= 16)) { renderTiming(); return; }
    save(settings.guideTiming === 'bars' ? { guideBars: Math.max(0.25, v) } : { guideSeconds: v });
  });

  window.addEventListener('kairo-section-cue', (e) => {
    if (e.detail?.source !== 'guide') return;
    recent.unshift({ name: e.detail.name, what: e.detail.what, at: Date.now() });
    recent.length = Math.min(recent.length, 8);
    renderCalls();
  });

  document.querySelector('.settings-nav-item[data-pane="audio"]')?.addEventListener('click', refresh);
  document.getElementById('settings-btn')?.addEventListener('click', () => setTimeout(refresh, 0));

  window.KairoGuideTrack = {
    onMessage(msg) {
      if (msg.type === 'guide-state') { renderStatus(msg); return; }
      const meter = $('guide-level');
      if (!meter || !settings.guideEnabled) return;
      const db = 20 * Math.log10(Math.max(msg.peak, 1e-4));
      meter.dataset.state = msg.peak < 0.01 ? 'silent' : 'ok';
      meter.querySelector('.input-level-meter i').style.width = `${Math.max(0, Math.min(100, (db + 60) / 60 * 100))}%`;
    },
  };
})();
