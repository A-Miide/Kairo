// Settings redesign (Lab preview): grouped nav, Sound output structure, Kairo dropdowns, no footer.
(() => {
  const modal = document.getElementById('settings-modal'); if (!modal) return;
  const nav = document.getElementById('settings-nav');
  const by = (p) => nav.querySelector('.settings-nav-item[data-pane="' + p + '"]');
  const panes = document.querySelector('.settings-pane').parentElement;
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---- nav ----
  const GROUPS = [['Set up', ['audio', 'bible', 'language']], ['Show', ['outputs', 'director', 'streaming']], ['Control', ['integrations', 'midi', 'lighting', 'linked']], ['Tools', ['macros', 'overlays', 'shortcuts']], ['App', ['downloads', 'help', 'about']]];
  const items = {}; nav.querySelectorAll('.settings-nav-item').forEach((b) => { items[b.dataset.pane] = b; });
  nav.innerHTML = '';
  GROUPS.forEach(([g, list]) => {
    const have = list.filter((p) => items[p]); if (!have.length) return;
    if (g) { const d = document.createElement('div'); d.className = 'nav-grp'; d.textContent = g; nav.append(d); }
    have.forEach((p) => { nav.append(items[p]); delete items[p]; });
  });
  // A page no group names yet still shows, at the end, rather than disappearing.
  Object.values(items).forEach((b) => nav.append(b));

  // ---- Sound output: Video / Background music as two clear parts ----
  function restructureSound() {
    const host = document.getElementById('audio-out-host'); if (!host || host.querySelector(':scope > .so-sub')) return;
    const groups = [...host.querySelectorAll('.setting-group')]; if (groups.length < 3) return;
    const lab = (g) => g.querySelector(':scope .setting-label')?.textContent.trim();
    const gOn = groups.find((g) => lab(g) === 'Video sound plays on'), gVol = groups.find((g) => lab(g) === 'Video volume'), gMu = groups.find((g) => lab(g) === 'Background music');
    const test = [...host.children].find((x) => x.matches && x.matches('button.modal-btn'));
    if (!gOn || !gVol || !gMu) return;
    const mk = (cls, html) => { const d = document.createElement('div'); d.className = cls; if (html) d.innerHTML = html; return d; };
    const field = (g) => { const f = mk('so-field'); const l = g.querySelector('.setting-label'); if (l) f.append(l); [...g.querySelectorAll('.audio-out-row, .setting-hint')].forEach((x) => f.append(x)); return f; };
    const video = mk('so-sub'); const vh = mk('so-head', '<div class="so-title">Video</div>'); if (test) vh.append(test); video.append(vh);
    const vg = mk('so-grid'); vg.append(field(gOn), field(gVol)); video.append(vg);
    const music = mk('so-sub'); const mh = mk('so-head', '<div class="so-title">Background music</div>');
    const add = gMu.querySelector('button.modal-btn'); if (add) mh.append(add); music.append(mh);
    gMu.querySelectorAll('input[type=file]').forEach((x) => music.append(x));
    [...gMu.querySelectorAll('.setting-hint')].filter((x) => !x.closest('.al-tracks')).forEach((x) => music.append(x));
    // the tracks and the settings that govern them are one block
    const box = mk('so-music'); const list = gMu.querySelector('.al-tracks'); if (list) box.append(list);
    const mg = mk('so-music-settings'); const rowsM = [...gMu.querySelectorAll('.al-row')];
    const pick = (t) => rowsM.find((r) => r.querySelector('span')?.textContent.trim() === t);
    ['After a track', 'Fade (seconds)', 'Play on', 'Lower under video', 'Start when Kairo opens'].forEach((t) => { const r = pick(t); if (r) { if (t === 'Play on') r.querySelector('span').textContent = 'Output'; mg.append(r); } });
    box.append(mg); music.append(box);
    const ol = gOn.querySelector('.setting-label'); if (ol) ol.textContent = 'Output';
    host.innerHTML = ''; host.append(video, music);
    if (typeof initCustomSelects === 'function') initCustomSelects();
  }
  // Streaming: long hints become hover text so every field reads label, control
  function tidyStreaming() {
    document.querySelectorAll('#streaming-panel .st-row:not(.st-row-toggle) .st-hint').forEach((h) => { const r = h.closest('.st-row'); if (r && !r.title) r.title = h.textContent; h.remove(); });
    document.querySelectorAll('#streaming-panel .st-card-body').forEach((b) => {
      if (!b.querySelector('.mx-ch') || b.querySelector(':scope > .st-colhead')) return;
      [['Input', 'c1'], ['Volume', 'c2'], ['Quality', 'c5']].forEach(([t, c]) => { const d = document.createElement('div'); d.className = 'st-colhead ' + c; d.textContent = t; b.prepend(d); });
    });
    // every volume slider gets the same speaker button: click to silence, click again to bring it back
    document.querySelectorAll('.audio-out-row:has(.audio-out-volume)').forEach((row) => {
      if (row.querySelector('.vol-icon')) return;
      const slider = row.querySelector('.audio-out-volume'); const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'vol-icon'; btn.title = 'Mute'; btn.setAttribute('aria-label', 'Mute');
      let prev = 100; const sync = () => btn.classList.toggle('is-on', Number(slider.value) === 0);
      btn.addEventListener('click', () => { if (Number(slider.value) === 0) slider.value = String(prev || 100); else { prev = Number(slider.value); slider.value = '0'; } slider.dispatchEvent(new Event('input', { bubbles: true })); sync(); });
      slider.addEventListener('input', sync); sync(); row.prepend(btn);
    });
  }
  // every dropdown in Settings uses Kairo's own, including ones drawn after the page loads
  let raf = 0; const soon = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; restructureSound(); tidyStreaming(); if (typeof initCustomSelects === 'function') initCustomSelects(); }); };
  const hasNewSelect = (n) => n.nodeType === 1 && (n.matches('select') || !!n.querySelector('select.setting-input:not([data-customized])'));
  new MutationObserver((list) => { if (list.some((m) => [...m.addedNodes].some(hasNewSelect))) soon(); }).observe(panes, { childList: true, subtree: true });
  soon();

  // shorter words on the Bible "On screen" rows
  const rowOf = (id) => document.getElementById(id)?.closest('.setting-switch-row');
  const words = (id, label, hint) => { const r = rowOf(id); if (!r) return; if (label) { const l = r.querySelector('.setting-label'); if (l) l.textContent = label; } const h = r.querySelector('.setting-hint'); if (h && hint) h.textContent = hint; };
  words('translation-select-settings', '', 'The version verses go up in.');
  words('auto-send-settings', '', 'Confident matches go up on their own.');
  words('show-confidence-settings', 'Show match accuracy', 'A percentage on each match.');

  // Your Bibles: shorter words
  const say = (sel, html) => { const e = document.querySelector(sel); if (e) e.innerHTML = html; };
  say('#api-bible .free-badge span', '3 Bibles of your choice, free<br>like the NIV, NLT or the Message');
  say('.bi-file-card > .setting-hint', 'USFM, USX, OSIS, Zefania XML, or a zip of them. The file stays on this computer.');
  say('#api-bible-signin .bi-invite-title', 'Get free Bibles');
  say('.bi-file-card > .bi-invite-title', 'Use your own file');

  // Language: short hints, credits folded away (still one click, the licences ask for them)
  const hint = (sel, t) => { const e = document.querySelector(sel); if (e) { const n = [...e.childNodes].find((x) => x.nodeType === 3); if (n) n.textContent = t; else if (!e.children.length) e.textContent = t; } };
  hint('#stt-language ~ .setting-hint', 'What Kairo listens for.');
  hint('#lang-engine ~ .setting-hint', 'Same as Audio \u2192 Speech engine.');
  hint('#lang-more-versions'.replace('#lang-more-versions', '#lang-screen-section .setting-hint'), 'Shown on screen and used to match verses. ');
  hint('#second-lang-hint', 'Show a second language on screen.');
  const src = document.querySelector('.lang-sources'); if (src) src.open = false;

  // Outputs: every output is its own card with its settings and what it shows; the routing diagram is one button away.
  (function outputsStack() {
    const host = document.getElementById('output-control-matrix');
    const md = document.querySelector('.outputs-master-detail');
    const add = document.getElementById('outputs-add-btn');
    if (!host || !md || !add) return;
    const second = host.closest('.outputs-shell');
    const wrap = document.createElement('div');
    wrap.className = 'oc-wrap';
    wrap.append(host);
    md.after(wrap);
    if (second) second.style.display = 'none';
    const toggle = document.createElement('button');
    toggle.type = 'button'; toggle.className = 'modal-btn secondary oc-compare';
    add.before(toggle);
    const pane = md.closest('.settings-pane');
    let compare = false, busy = false;
    const sync = () => {
      if (busy) return; busy = true;
      pane.classList.toggle('oc-comparing', compare);
      toggle.textContent = compare ? 'Back to outputs' : 'Routing diagram';
      const want = compare ? 'routing' : 'cards';
      const btn = [...host.querySelectorAll('.oc-view-btn')].find((b) => b.textContent.trim().toLowerCase() === want);
      if (btn && !btn.classList.contains('is-on')) { busy = false; btn.click(); return; }
      if (!compare) host.querySelectorAll('.oc-card').forEach((c) => {
        const card = document.querySelector('.out-card[data-output-id="' + CSS.escape(c.dataset.outputId || '') + '"]');
        if (!card) return;
        card.querySelectorAll(':scope > .oc-card').forEach((old) => old.remove());
        card.appendChild(c);
      });
      busy = false;
    };
    toggle.addEventListener('click', () => { compare = !compare; sync(); });
    let t = 0; const later = () => { if (t) return; t = requestAnimationFrame(() => { t = 0; sync(); }); };
    new MutationObserver(later).observe(host, { childList: true });
    sync();
  })();

  // Outputs: each card is an accordion; an open card also shows a small live preview of its own screen.
  (function outputsAccordion() {
    const det = document.getElementById('outputs-detail');
    if (!det) return;
    const KEY = 'kairo-out-open';
    const load = () => { try { const v = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(v) ? v : null; } catch { return null; } };
    let open = load();
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify(open)); } catch { /* the cards still work */ } };
    const base = () => (typeof SERVER !== 'undefined' ? SERVER : '');
    const chev = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>';
    // A picture of the output: its theme, in the shape of its screen. Fit shows the whole design with bands,
    // Fill crops it, exactly as the screen will.
    const MAXW = 224, MAXH = 140;
    const keyOf = (o) => { const r = monitorResolution(o); return [(typeof outputThemeMap === 'function' ? outputThemeMap()[o.id] : ''), r.w + 'x' + r.h, outputFitMap()[o.id]].join('|'); };
    const paintPreview = (card) => {
      const box = card.querySelector(':scope > .out-preview');
      const o = (typeof allConfiguredOutputs === 'function' ? allConfiguredOutputs() : []).find((x) => x.id === card.dataset.outputId);
      if (!box || !o) return;
      const { w, h } = monitorResolution(o);
      const look = looks.find((l) => l.id === outputThemeMap()[o.id]) || looks[0];
      const r = w / h;
      const bw = r >= MAXW / MAXH ? MAXW : Math.round(MAXH * r);
      const bh = Math.round(bw / r);
      const cover = outputFitMap()[o.id] === 'cover';
      const sw = cover ? Math.max(bw, bh * 16 / 9) : Math.min(bw, bh * 16 / 9);
      box.dataset.key = keyOf(o);
      box.textContent = '';
      const shot = document.createElement('div');
      shot.className = 'out-shot';
      shot.style.cssText = 'width:' + bw + 'px;height:' + bh + 'px';
      const stage = document.createElement('div');
      stage.style.cssText = 'position:absolute;left:50%;top:50%;width:' + sw + 'px;height:' + (sw * 9 / 16) + 'px;transform:translate(-50%,-50%);overflow:hidden';
      const inner = document.createElement('div');
      inner.style.cssText = 'position:absolute;left:0;top:0;width:' + DESIGN_W + 'px;height:' + DESIGN_H + 'px;transform:scale(' + (sw / DESIGN_W) + ');transform-origin:top left';
      stage.appendChild(inner);
      shot.appendChild(stage);
      if (look) paintLookLayers(inner, look, {}, { verseText: 'For God so loved the world', referenceText: 'John 3:16', translatedText: '' }, { still: true });
      if (inner.classList.contains('is-alpha')) shot.classList.add('is-alpha');
      const cap = document.createElement('div');
      cap.className = 'out-shot-cap';
      cap.textContent = w + ' × ' + h;
      box.append(shot, cap);
    };
    const previewFor = (card) => {
      if (card.dataset.type === 'obs' || card.querySelector(':scope > .out-preview')) return;
      const o = (typeof allConfiguredOutputs === 'function' ? allConfiguredOutputs() : []).find((x) => x.id === card.dataset.outputId);
      if (!o || o.monitor || typeof paintLookLayers !== 'function') return;
      const box = document.createElement('div');
      box.className = 'out-preview';
      box.setAttribute('aria-hidden', 'true');
      card.querySelector(':scope > .outputs-detail-header')?.after(box);
      paintPreview(card);
    };
    // A theme or fit picked elsewhere on the page: the picture follows.
    setInterval(() => det.querySelectorAll(':scope > .out-card:not(.is-collapsed) > .out-preview').forEach((box) => {
      const card = box.parentElement;
      const o = (typeof allConfiguredOutputs === 'function' ? allConfiguredOutputs() : []).find((x) => x.id === card.dataset.outputId);
      if (o && box.dataset.key !== keyOf(o)) paintPreview(card);
    }), 1000);
    const paint = (card, on) => {
      card.classList.toggle('is-collapsed', !on);
      const head = card.querySelector(':scope > .outputs-detail-header');
      head?.setAttribute('aria-expanded', String(on));
      if (on) previewFor(card); else card.querySelector(':scope > .out-preview')?.remove();
    };
    const decorate = () => {
      const cards = [...det.querySelectorAll(':scope > .out-card')];
      if (!cards.length) return;
      if (!open) { open = [cards[0].dataset.outputId]; save(); }
      cards.forEach((card) => {
        const head = card.querySelector(':scope > .outputs-detail-header');
        if (!head) return;
        const c = document.createElement('span'); c.className = 'out-chev'; c.innerHTML = chev;
        head.prepend(c);
        head.setAttribute('role', 'button'); head.tabIndex = 0;
        const flip = () => {
          const id = card.dataset.outputId;
          const on = card.classList.contains('is-collapsed');
          open = on ? [...new Set([...(open || []), id])] : (open || []).filter((x) => x !== id);
          save(); paint(card, on);
        };
        head.addEventListener('click', (e) => { if (e.target.closest('.output-toggle')) return; flip(); });
        head.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === head) { e.preventDefault(); flip(); } });
        paint(card, open.includes(card.dataset.outputId));
      });
    };
    new MutationObserver(decorate).observe(det, { childList: true });
    decorate();
  })();

  // no footer: closing with the X saves
  document.getElementById('close-settings')?.addEventListener('click', (e) => { e.stopImmediatePropagation(); document.getElementById('save-settings')?.click(); }, true);
})();
