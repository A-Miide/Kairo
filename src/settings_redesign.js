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
    // Under the Video heading the labels need no "Video" of their own.
    const ol = gOn.querySelector('.setting-label'); if (ol) ol.textContent = 'Output';
    const vl = gVol.querySelector('.setting-label'); if (vl) vl.textContent = 'Volume';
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
  // "What this gives you" sits beside the first choice, which it describes, instead of under everything.
  const gives = document.querySelector('.lang-layout > .lang-preview');
  const first = document.querySelector('.lang-chain > .settings-section');
  if (gives && first) first.after(gives);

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
    // A live picture of the output, in the shape of its screen: the real page, scaled down, minus video.
    const MAXW = 314, MAXH = 196;
    const lookIdOf = (o) => (o.monitor ? (settings.monitorLooks || {})[o.id] : (typeof outputThemeMap === 'function' ? outputThemeMap()[o.id] : '')) || '';
    // An OBS link shows another output's page, so its picture is that output's.
    const shownOf = (o) => {
      if (o.type !== 'obs') return o;
      const ds = typeof displayOutputs === 'function' ? displayOutputs() : [];
      return ds.find((d) => d.id === settings.obsLinkOutput) || ds.find((d) => d.id === PRIMARY_DISPLAY) || ds[0] || o;
    };
    const keyOf = (o) => { const t = shownOf(o), r = monitorResolution(t); return [t.id, lookIdOf(t), r.w + 'x' + r.h, outputFitMap()[t.id]].join('|'); };
    const paintPreview = (card) => {
      const box = card.querySelector(':scope > .out-preview');
      const o = (typeof allConfiguredOutputs === 'function' ? allConfiguredOutputs() : []).find((x) => x.id === card.dataset.outputId);
      if (!box || !o) return;
      const shown = shownOf(o);
      const { w, h } = monitorResolution(shown);
      const r = w / h;
      const bw = r >= MAXW / MAXH ? MAXW : Math.round(MAXH * r);
      const bh = Math.round(bw / r);
      box.dataset.key = keyOf(o);
      // Identify sits under the picture of the screen it numbers.
      const identify = box.querySelector('.out-identify') || [...card.querySelectorAll(':scope > button.modal-btn')].find((b) => /identify/i.test(b.textContent));
      // Theme and Identify sit together under the picture; both are kept across repaints.
      let actions = box.querySelector(':scope > .out-actions');
      if (!actions) {
        actions = document.createElement('div');
        actions.className = 'out-actions';
        const row = card.querySelector(':scope > .outputs-theme-row');
        const pick = row && row.querySelector(':scope > .theme-pick');
        if (pick) { actions.append(pick); row.classList.add('theme-moved'); }
      }
      box.textContent = '';
      const shot = document.createElement('div');
      shot.className = 'out-shot';
      shot.style.cssText = 'width:' + bw + 'px;height:' + bh + 'px';
      // A still picture of this output's real page: it is loaded once off to the side, given a moment to
      // draw, copied as it stands (no scripts, no video) and thrown away, so nothing keeps running here.
      const fs = Math.min(bw / w, bh / h);
      const still = document.createElement('iframe');
      still.title = o.name;
      still.setAttribute('tabindex', '-1');
      still.setAttribute('sandbox', '');
      still.style.cssText = 'position:absolute;left:0;top:0;border:0;visibility:hidden;width:' + w + 'px;height:' + h + 'px;transform:scale(' + fs + ');transform-origin:top left;pointer-events:none';
      shot.appendChild(still);
      const live = document.createElement('iframe');
      live.setAttribute('tabindex', '-1');
      live.style.cssText = 'position:fixed;left:-99999px;top:0;border:0;width:' + w + 'px;height:' + h + 'px';
      live.src = '/display.html?output=' + encodeURIComponent(monitorPageKey(shown)) + '&monitor=1&novideo=1';
      live.addEventListener('load', () => setTimeout(() => {
        try {
          const root = live.contentDocument.documentElement.cloneNode(true);
          root.querySelectorAll('script,video,iframe').forEach((n) => n.remove());
          const base = document.createElement('base');
          base.href = location.origin + '/';
          root.querySelector('head').prepend(base);
          still.srcdoc = '<!doctype html>' + root.outerHTML;
          still.style.visibility = '';
        } catch { /* the picture stays blank; the settings still work */ }
        live.remove();
      }, 3000));
      document.body.appendChild(live);
      const cap = document.createElement('div');
      cap.className = 'out-shot-cap';
      cap.textContent = w + ' × ' + h;
      if (identify) { identify.classList.add('out-identify'); identify.style.marginBottom = ''; actions.append(identify); }
      box.append(shot, cap);
      if (actions.childElementCount) box.append(actions);
    };
    const previewFor = (card) => {
      if (card.querySelector(':scope > .out-preview')) return;
      const o = (typeof allConfiguredOutputs === 'function' ? allConfiguredOutputs() : []).find((x) => x.id === card.dataset.outputId);
      if (!o || typeof monitorPageKey !== 'function') return;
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
      const box = card.querySelector(':scope > .out-preview');
      if (on) previewFor(card);
      else if (box) {
        // Hand Theme and Identify back to the card before the picture goes.
        const id = box.querySelector('.out-identify'); if (id) card.append(id);
        const pick = box.querySelector('.out-actions > .theme-pick'), row = card.querySelector(':scope > .outputs-theme-row');
        if (pick && row) { row.append(pick); row.classList.remove('theme-moved'); }
        box.remove();
      }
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
