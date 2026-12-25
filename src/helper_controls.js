// KAIRO — the helper works the app's own controls: every switch, list, number, box and button in Settings, and those on the screen
// someone is on. They are read off the page each time, so a new one can be asked for the day it is added, and a change goes through
// the control itself, exactly as if it had been pressed. helper_controls_logic.js decides which one a request means.
(function () {
  'use strict';
  const L = window.KairoHelperControlsLogic, { el } = window.KairoUI;
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const CONTROL = 'button, input, select, textarea, [role="tab"]';
  const VAGUE = /^(|change|change…|clear|set|learn|download|add|connect|remove|cancel|mute|choose|choose a file|open|edit|replace|refresh|↻|\W+)$/i;
  const NOT_NAME = `${CONTROL}, option, svg, kbd, .cs-select-wrapper, .setting-hint, .set-row-sub, .native-output-status, .hint, script, style`;

  const gone = (e, within) => { for (let x = e; x && x !== within; x = x.parentElement) { if (getComputedStyle(x).display === 'none' && !(x.parentElement && x.parentElement.matches('.out-card'))) return true; } return false; };
  // Kairo draws its own dropdown beside a list; the list itself is hidden, and holds the value.
  const drawn = (e) => (e.tagName === 'SELECT' && e.nextElementSibling && e.nextElementSibling.matches('.cs-select-wrapper') ? e.nextElementSibling : e);
  // The first words in something, leaving out its controls, hints and meters.
  function firstWords(box) {
    const w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) { const t = clean(n.data); if (/\p{L}/u.test(t) && !/^[-\d.\s]*(dB|px|%)$/i.test(t) && !n.parentElement.closest(NOT_NAME)) return t.replace(/\s*[:·]$/, '').slice(0, 60); }
    return '';
  }
  // The first words beside a control, in its own row or the box round it.
  function beside(e, within) {
    for (let a = e.parentElement; a && a !== within; a = a.parentElement) {
      if (a.matches('.settings-section, .settings-pane')) break;
      const t = firstWords(a);
      if (t) return t;
    }
    return '';
  }
  function kindOf(e) {
    if (e.tagName === 'SELECT') return 'list';
    if (e.tagName === 'TEXTAREA') return 'text';
    if (e.tagName !== 'INPUT') return 'button';
    return { checkbox: 'switch', radio: 'button', range: 'number', number: 'number', file: '', hidden: '', color: '', submit: 'button', button: 'button' }[e.type] ?? 'text';
  }
  function describe(e, within, page) {
    const kind = kindOf(e);
    if (!kind || e.readOnly || e.closest('.na, .cs-select-wrapper') || gone(drawn(e), within)) return null;
    const label = e.id && document.querySelector(`label[for="${CSS.escape(e.id)}"]`);
    const own = clean(e.getAttribute('aria-label')) || clean(label && label.textContent) || (kind === 'button' ? clean(e.textContent) || clean(e.title) : '');
    const near = own && !(kind === 'button' && VAGUE.test(own)) ? '' : beside(e, within);
    const name = clean(kind === 'button' && near && own ? `${own.replace(/…$|^\W+/g, '')} ${near}` : own || near || e.title).slice(0, 90);
    if (!name || (kind === 'button' && VAGUE.test(name))) return null;
    const card = e.closest('.out-card, .st-card'), title = card && card.querySelector('.outputs-detail-title, .st-title, h3'), section = e.closest('.settings-section'), head = title || (section && section.querySelector('.settings-section-label'));
    const group = head ? firstWords(head) : '';
    return { el: e, name, group: group === name ? '' : group, page, kind, near: !page, off: e.disabled, secret: e.type === 'password', options: kind === 'list' ? [...e.options].map((o) => ({ value: o.value, text: clean(o.textContent) })) : null };
  }
  const TABS = { bible: 'Bible', stack: 'Slides', timer: 'Timer', songs: 'Songs', media: 'Media' };
  const paneName = (id) => clean((document.querySelector(`#settings-nav [data-pane="${id}"] span`) || {}).textContent) || id;
  function all() {
    const list = [];
    if (document.getElementById('settings-modal').classList.contains('hidden')) renderOutputsPane('', true);   // as the outputs are now
    document.querySelectorAll('#settings-panes .settings-pane').forEach((pane) => { if (pane.dataset.pane !== 'help') pane.querySelectorAll(CONTROL).forEach((e) => { const c = describe(e, pane, paneName(pane.dataset.pane)); if (c) list.push({ ...c, pane: pane.dataset.pane }); }); });
    document.body.querySelectorAll(CONTROL).forEach((e) => { if (e.closest('#settings-modal, .kh-panel, .kh-logo, .kt-card, .modal.hidden') || !drawn(e).getClientRects().length) return; const c = describe(e, document.body, ''); if (c) list.push(c); });
    // The tabs that are not open are read as they stand, and their switches and lists work without going there.
    Object.entries(CENTER_VIEWS).forEach(([view, id]) => { const box = document.getElementById(id); if (view === 'fullscreen' || !box || !box.classList.contains('hidden')) return; box.querySelectorAll(CONTROL).forEach((e) => { const c = describe(e, box, TABS[view]); if (c) list.push({ ...c, near: false, view }); }); });
    // Two of the same name are told apart by their group when spoken of.
    const names = new Map();
    list.forEach((c) => names.set(c.name, (names.get(c.name) || 0) + 1));
    list.forEach((c) => { c.twin = names.get(c.name) > 1; });
    return list;
  }
  // A panel may have been drawn again since: the same control, as it is now.
  const now = (c) => (c.el.isConnected ? c : all().find((x) => x.name === c.name && x.group === c.group && x.page === c.page && x.kind === c.kind) || null);
  const fullName = (c) => (c.twin && c.group && !L.plain(c.name).includes(L.plain(c.group)) ? `${c.name} (${c.group})` : c.name);
  const value = (c) => (c.kind === 'switch' ? c.el.checked : c.el.value);
  const shownValue = (c) => (c.kind === 'list' ? clean((c.el.options[c.el.selectedIndex] || {}).textContent) : c.el.value);

  function put(c, v) {
    const e = c.el;
    if (c.kind === 'switch') { if (e.checked !== v) e.click(); return; }
    e.value = v;
    if (c.kind !== 'list') e.dispatchEvent(new Event('input', { bubbles: true }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const settle = () => new Promise((r) => setTimeout(r, 120));

  // ── The control, in the conversation ──
  let undo = null;
  // A control of a screen that has been closed since (Lights, Room, Theme Studio): opened for as long as `work` takes.
  async function reach(c, work) {
    const shut = c.cover && !document.querySelector('.ls-overlay, #looks-modal:not(.hidden)');
    if (shut) await window.KairoTours.open({ app: c.cover[0], quiet: true });
    try { return await work(now(c)); } finally { if (shut) { await settle(); await settle(); await settle(); c.cover[2](); } }
  }
  const apply = (ui, was, v) => reach(was, (c) => change(ui, c && { ...c, cover: was.cover }, v));
  async function change(ui, c, v) {
    if (!c) { ui.say('That one isn’t there any more.'); return; }
    const before = value(c);
    if (before === v) { ui.say(c.kind === 'switch' ? `${fullName(c)} is already ${v ? 'on' : 'off'}.` : `${fullName(c)} is already ${shownValue(c)}.`); card(ui, c); return; }
    put(c, v);
    await settle();
    const found = now(c), after = found && { ...found, cover: c.cover };
    // The app may refuse a value, or put it right (a number out of its range).
    if (after && value(after) === before) { ui.say(`${fullName(c)} didn’t change. I’ll show you where it is.`); ui.card(ui.row(show(ui, after))); return; }
    undo = () => reach(c, async (u) => { if (u) put(u, before); await settle(); ui.say(u ? 'Undone.' : 'That one isn’t there any more, so I can’t undo it.'); });
    ui.say(after ? (c.kind === 'switch' ? `${fullName(c)} is ${value(after) ? 'on' : 'off'}.` : `${fullName(c)} is now ${shownValue(after)}.`) : 'Done.');
    if (after) card(ui, { ...after, cover: c.cover }, true);
  }
  const show = (ui, c) => ui.button('Show me where', async () => { ui.leave(); if (c.cover) await window.KairoTours.open({ app: c.cover[0], quiet: true }); if (c.pane) showSettingsPane(c.pane); if (c.view) showCenterView(c.view); requestAnimationFrame(() => { const t = drawn((now(c) || c).el); t.scrollIntoView({ block: 'center' }); window.KairoTours.walk({ title: c.page || c.name, steps: [{ sel: () => { const x = now(c); return x && drawn(x.el); }, title: c.name, text: 'This is it.' }] }); }); });
  function press(ui, was, sure) {
    const c = now(was);
    if (!c) { ui.say('That one isn’t there any more.'); return; }
    if (!sure && L.risky(c)) {
      ui.say(`${c.name}?`);
      ui.card(ui.row(ui.button('Yes, do it', () => press(ui, c, true), 'primary'), show(ui, c)));
      return;
    }
    // Settings opens on its page first, so what the button does is seen.
    if (c.pane) { ui.leave(); showSettingsPane(c.pane); requestAnimationFrame(() => { c.el.scrollIntoView({ block: 'center' }); c.el.click(); }); return; }
    if (c.view) { ui.leave(); showCenterView(c.view); requestAnimationFrame(() => c.el.click()); return; }
    c.el.click();
    ui.say(`Pressed ${c.name}.`);
    ui.then((t) => { if (!/^\s*undo\b/i.test(t)) return false; ui.say('That was a button, so I can’t take it back from here.'); return true; });
  }
  function card(ui, c, done) {
    const extra = [...(done ? [ui.button('Undo', () => { const u = undo; undo = null; if (u) u(); })] : []), show(ui, c)];
    const to = (v) => apply(ui, c, v);
    if (L.secret(c)) { ui.say(`${fullName(c)} is yours to type. I’ll take you to it.`); ui.card(ui.row(show(ui, c))); return; }
    if (c.kind === 'switch') ui.card(ui.row(ui.button(value(c) ? 'Turn off' : 'Turn on', () => to(!value(now(c) || c)), done ? '' : 'primary'), ...extra));
    else if (c.kind === 'button') ui.card(ui.row(ui.button(c.name, () => press(ui, c), 'primary'), show(ui, c)));
    else if (c.kind === 'list' && c.options.length <= 8) ui.card(ui.row(...c.options.filter((o) => o.value !== value(c)).map((o) => ui.button(o.text, () => to(o.value)))), ui.row(...extra));
    else {
      const field = c.kind === 'list' ? c.el.cloneNode(true) : el('input', 'setting-input');
      if (c.kind === 'list') { field.removeAttribute('id'); delete field.dataset.customized; field.style.display = ''; field.className = 'setting-input'; field.value = value(c); field.addEventListener('change', () => to(field.value)); } else {
        field.type = c.kind === 'number' ? 'number' : c.el.type === 'date' ? 'date' : 'text'; field.value = value(c);
        for (const k of ['min', 'max', 'step']) if (c.el[k]) field[k] = c.el[k];
      }
      field.setAttribute('aria-label', c.name);
      ui.card(field, ui.row(...(c.kind === 'list' ? [] : [ui.button('Save', () => to(field.value), done ? '' : 'primary')]), ...extra));
    }
    ui.expect((t) => { const v = readValue(c, t); if (v === undefined) return false; to(v); return true; });
    ui.then((t) => { if (!undo || !/^\s*undo\b/i.test(t)) return false; const u = undo; undo = null; u(); return true; });
  }
  // What an answer such as "off", "60" or "NIV" means for this control; undefined when it doesn't.
  function readValue(c, t) {
    if (c.kind === 'switch') return /^\W*(on|yes|turn (it )?on)\W*$/i.test(t) ? true : /^\W*(off|no|turn (it )?off)\W*$/i.test(t) ? false : undefined;
    if (c.kind === 'list') return (L.optionFor(c.options, t) || {}).value;
    if (c.kind === 'number') { const n = /^\W*(?:(?:set|make|change|put|turn)\s+)?(?:it\s+)?(?:to|at|about|around|up to|down to)?\s*(-?\d+(?:\.\d+)?)\s*(%|px|seconds?|s|fps|db)?\W*$/i.exec(t); if (!n) return undefined; return String(/%/.test(n[2] || '') && Number(c.el.max) === 1 ? Number(n[1]) / 100 : Number(n[1])); }
    return undefined;
  }
  function carryOut(ui, c, asked) {
    if (c.off) { ui.say(`${fullName(c)} can’t be used right now.`); ui.card(ui.row(show(ui, c))); return; }
    if (L.secret(c)) { card(ui, c); return; }
    // "Hide the media bin": a button that shows and hides it, pressed unless it is that way already.
    if (c.kind === 'button' && (asked.does === 'on' || asked.does === 'off')) { const is = c.el.getAttribute('aria-pressed') || c.el.getAttribute('aria-expanded'); if (is && (is === 'true') === (asked.does === 'on')) ui.say(`${c.name} is already ${asked.does}.`); else press(ui, c); return; }
    if (asked.does === 'on' || asked.does === 'off') { apply(ui, c, asked.does === 'on'); return; }
    if (asked.does === 'set') { const v = c.kind === 'text' ? asked.value : readValue(c, asked.value); if (v !== undefined) { apply(ui, c, v); return; } ui.say(`${fullName(c)}: which one?`); card(ui, c); return; }
    if (c.kind === 'button') { press(ui, c); return; }
    ui.say(c.kind === 'switch' ? `${fullName(c)} is ${value(c) ? 'on' : 'off'}.` : `${fullName(c)}${shownValue(c) ? ` is ${shownValue(c)}` : ''}. Change it to?`);
    card(ui, c);
  }

  const page = (text) => { const m = /^\s*(?:open|go to|show(?: me)?|take me to)\s+(?:the )?(.+?)\s+settings?\W*$/i.exec(text), t = m && L.plain(m[1]); return t ? [...document.querySelectorAll('#settings-nav .settings-nav-item')].find((b) => L.plain(b.textContent).includes(t)) : null; };
  // `sure`: only a request that names one control exactly and says what to do with it; otherwise the nearest are offered.
  function take(ui, text, sure) {
    const to = page(text);
    if (to) { ui.leave(); showSettingsPane(to.dataset.pane); return true; }
    const asked = L.wants(text);
    if (sure && asked.does === 'any') return false;
    const list = all();
    const hit = L.find(list, asked) || (sure ? null : L.find(list, { ...asked, does: 'any' }));
    if (!hit || (sure && !hit.sure && !(asked.does !== 'press' && hit.all))) return false;
    if (hit.sure || hit.others.length === 1) { carryOut(ui, hit.control, asked); return true; }
    ui.say('Which one?');
    ui.card(ui.row(...hit.others.map((c) => ui.button([fullName(c), c.page].filter(Boolean).join(' · '), () => carryOut(ui, now(c) || c, asked)))));
    return true;
  }
  // Lights, Room and Theme Studio build their controls when they open: opened, the thing done, and closed again. A button there, or a
  // question about which one, leaves it open.
  const COVERS = [['lights', /\b(?:lights?|lighting|fixtures?|blackout|dmx|haze|wash|spots?|par|movers?|master level|chases?)\b/i, () => window.KairoLightsStudio?.close()], ['screens', /\b(?:room|canvas|led wall|stage setup|floor plan)\b/i, () => window.KairoShow?.close()], ['looks', /\b(?:theme studio|grid|guides|snap)\b/i, () => window.KairoThemeStudio?.close()]];
  const PLACE = /\s*\b(?:in|on|for|of|to|from)\s+(?:the\s+)?(?:theme studio|room|stage setup|lights?(?: tab| screen| page)?|lighting)\b/gi;
  async function elsewhere(ui, text) {
    const cover = COVERS.find(([, re]) => re.test(text));
    if (!cover || document.querySelector('.ls-overlay, #looks-modal:not(.hidden)')) return false;
    await window.KairoTours.open({ app: cover[0], quiet: true });
    const own = all().filter((c) => c.near && c.el.closest('.ls-overlay, #looks-modal')), asked = L.wants(text.replace(PLACE, ''));
    // "Turn on blackout": a button that is pressed, not a switch.
    const press = { ...asked, does: 'press' }, first = L.find(own, asked), [hit, how] = first && first.sure ? [first, asked] : [asked.does === 'on' ? L.find(own, press) : first, press];
    if (!hit || !hit.sure) { cover[2](); return false; }
    carryOut(ui, { ...hit.control, cover }, how);
    if (hit.control.kind === 'button') return true;
    await new Promise((r) => setTimeout(r, 500));   // it saves as it is changed
    cover[2]();
    return true;
  }
  const reads = (text) => { const hit = L.find(all(), L.wants(text)); return !!hit && hit.sure; };
  // The list with this id, set to the choice a word names: "French". False when it has no such choice.
  function setList(ui, id, word) {
    const c = all().find((x) => x.el.id === id), o = c && L.optionFor(c.options, word);
    if (!o) return false;
    apply(ui, c, o.value);
    return true;
  }
  window.KairoHelperControls = { elsewhere, take, reads, all, setList };
})();
