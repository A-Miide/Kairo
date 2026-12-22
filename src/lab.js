'use strict';
// Kairo Lab (never released): a "Test model" menu under the offline engine in Settings → Audio, shown only when the server
// is a Lab build (lab.rs). The choice is used by the next Start Listening.
(function () {
  const SERVER = `${location.protocol}//${location.host}`;
  async function mount() {
    const host = document.getElementById('offline-summary-group');
    if (!host || document.getElementById('lab-model')) return;
    let info;
    try { info = await (await fetch(`${SERVER}/api/lab/models`)).json(); } catch { return; }
    if (!info || !info.enabled) return;
    const wrap = document.createElement('div');
    wrap.className = 'setting-group';
    const label = document.createElement('label');
    label.className = 'setting-label';
    label.htmlFor = 'lab-model';
    label.textContent = 'Test model (Lab)';
    const sel = document.createElement('select');
    sel.id = 'lab-model';
    sel.className = 'setting-input';
    for (const m of info.models) {
      const o = document.createElement('option');
      o.value = m.id; o.textContent = m.label;
      sel.appendChild(o);
    }
    sel.value = info.chosen;
    const hint = document.createElement('p');
    hint.className = 'setting-hint';
    hint.textContent = 'Switches straight away, even while listening.';
    sel.addEventListener('change', async () => {
      try { await fetch(`${SERVER}/api/lab/model`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: sel.value }) }); } catch (e) { kairoLogFailure('lab-model-choose')(e); }
    });
    wrap.append(label, sel, hint);
    host.prepend(wrap);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  // Settings may be built after the page loads: try again when it opens.
  document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('#settings-btn, [data-pane="audio"]')) setTimeout(mount, 300); });
})();
