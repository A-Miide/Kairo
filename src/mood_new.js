// KAIRO — Creating a mood, for a part of the order of service or a general one: a window of its own. Every screen a mood can set is in
// the grid, and its background, colours, lights and sound are on the right, all there at once. They work once a screen is picked, and
// the screens picked show them as they are chosen. Nothing is made until Create mood.
(function () {
  'use strict';
  const ML = () => window.KairoMoodLogic, MC = () => window.KairoMoodColors;

  // `o`: { ctx (show_studio.js moodWindowCtx), part (the name of the part it is for; a general mood has none), name, targets (the
  // screens a mood can set), screenBox(mood, screen, pick, again) (one drawn as it will look; `again` is called once its background's
  // colour is known), lights(mood, change, drawn) (the lights' controls), save(mood, on) (make it, and with `on` put it up now) }.
  function open(o) {
    const { el, button, closeButton, mediaRow, backgroundChoices, emptyText } = o.ctx;
    const prev = document.activeElement, across = o.ctx.across();
    let mood = o.ctx.blankMood(o.name), wait = null;
    const untouched = mood, blank = JSON.stringify(mood), ticked = new Set();
    const state = { blends: null };
    const title = o.part ? `New mood for ${o.part}` : 'New general mood';
    const modal = el('div', 'modal mn');
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', title);
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.ss-picker') && !document.querySelector('#svc-popover:not(.hidden)')) { e.preventDefault(); e.stopImmediatePropagation(); if (!ticked.size && JSON.stringify(mood) === blank) close(); } };   // a stray Escape does not lose what was chosen
    function close() {
      clearTimeout(wait);
      modal.querySelectorAll('video').forEach(v => { v.pause(); v.removeAttribute('src'); v.load(); });
      document.removeEventListener('keydown', onKey, true);
      modal.remove();
      if (prev && prev.isConnected) prev.focus({ preventScroll: true });
    }
    // The mood on the screens ticked; the others are left as they are.
    const asTicked = () => Object.assign({}, mood, ML().forTicked(mood, o.targets, o.targets.filter(x => ticked.has(x.id)), across) || {});
    const change = (c) => { mood = Object.assign({}, mood, c); draw(); };
    const picture = () => { const m = ML().everyMedia(mood); return m && typeof m === 'object' ? m : null; };
    const withMedia = (v) => { const n = ML().setEveryMedia(mood, v); return { every: n.every, cells: n.cells }; };
    // A background takes the colours, unless it is one of Kairo's, which always wear them.
    const wear = (colors, tint) => { const m = picture(); return Object.assign({ colors }, m && !MC().ownColors(m.src) ? withMedia(Object.assign({}, m, { tint })) : {}); };

    const box = el('div', 'modal-content mn-box'), head = el('div', 'modal-header'), body = el('div', 'mn-body'), foot = el('div', 'modal-footer');
    const side = el('div', 'mn-side'), top = el('div', 'mn-side-head'), room = el('div', 'mw-room mw-floor'), ask = el('div', 'mn-ask');
    head.append(el('h2', '', title), closeButton(close));
    side.append(top, o.targets.length ? room : el('p', 'setting-hint', 'No screens yet. Add them under Room.'));
    body.append(side, ask);
    box.append(head, body, foot);
    modal.append(el('div', 'modal-overlay'), box);

    const name = el('input', 'setting-input');
    Object.assign(name, { type: 'text', maxLength: 40, value: o.name });
    name.setAttribute('aria-label', 'Name');
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });
    const field = (label, ...kids) => { const f = el('div', 'mn-field'); f.append(el('div', 'setting-label', label), ...kids); return f; };
    // The Moods controls, as plain fields: no folding sections here.
    const plain = (s) => field(s.dataset.name, ...s.querySelector('.ts-props-section-body').children);
    const ready = () => !o.targets.length || ticked.size > 0;

    function drawRoom() {
      const c = asTicked(), all = ticked.size === o.targets.length;
      top.replaceChildren(el('div', 'setting-label', 'Screens'), ticked.size ? el('span', 'ss-dim', `${ticked.size} of ${o.targets.length} picked`) : el('span', 'mn-first', 'Pick at least one to start'));
      if (o.targets.length > 1) top.appendChild(button(all ? 'Pick none' : 'Pick all', 'modal-btn secondary', () => { if (all) ticked.clear(); else o.targets.forEach(x => ticked.add(x.id)); draw(); }));
      // One not picked shows what it has now: the mood leaves it alone.
      room.replaceChildren(...o.targets.map((sc) => o.screenBox(ticked.has(sc.id) ? c : untouched, sc, {
        on: ticked.has(sc.id), title: ticked.has(sc.id) ? `Leave ${sc.name} out of this mood` : `Put this mood on ${sc.name}`,
        toggle: () => { if (!ticked.delete(sc.id)) ticked.add(sc.id); draw(); },
      }, drawRoom)));
    }
    function drawControls() {
      const file = picture();
      const take = (v) => { const m = MC().forMood(v, mood.colors); change(Object.assign(m.media === v ? {} : { colors: m.colors }, withMedia(m.media))); };
      window.KairoMoodColorsField.prepare(state, file);
      ask.replaceChildren(
        ...(o.part ? [] : [field('Name', name)]),
        field('Background', mediaRow(MC().dressed(ML().everyMedia(mood), mood.colors), backgroundChoices('every', true), take, emptyText('every', true))),
        field('Colours', window.KairoMoodColorsField.field(o.ctx, {
          state, file, colors: () => mood.colors || null, set: (colors, tint) => change(wear(colors, tint)), tintOn: file ? {} : null,
          quiet: (colors) => { mood = Object.assign({}, mood, wear(colors, true)); clearTimeout(wait); wait = setTimeout(drawRoom, 120); },   // the colour picker stays open
        })),
        plain(o.lights(mood, change, draw)),
        plain(o.ctx.soundSections(mood, change)[0]));
      ask.inert = !ready();
    }
    const made = (on) => { const c = Object.assign(asTicked(), { name: name.value.trim() || o.name }); close(); o.save(c, on); };
    function drawFoot() {
      const when = !o.part ? '' : o.ctx.serviceMoods() ? `Goes up when ${o.part} starts.` : 'Order of service moods are off, so it won’t go up by itself.';
      const ends = [button('Create mood', `modal-btn ${o.part ? 'primary' : 'secondary'}`, () => made(false), o.part ? `Gives ${o.part} this mood` : 'Keeps it in the list, to turn on when you like')];
      if (!o.part) ends.push(button('Create and turn on', 'modal-btn primary', () => made(true), 'Puts it on the screens now'));
      ends.forEach((b) => { b.disabled = !ready(); });
      foot.replaceChildren(el('span', 'ss-dim mn-when', when), button('Cancel', 'modal-btn secondary', close), ...ends);
    }
    function draw() {
      const at = ask.scrollTop, was = room.contains(document.activeElement) ? [...room.children].indexOf(document.activeElement) : -1;
      drawRoom(); drawControls(); drawFoot();
      ask.scrollTop = at;
      if (was >= 0) room.children[was].focus({ preventScroll: true });
    }
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(modal);
    draw();
    (room.firstChild || name).focus({ preventScroll: true });
  }

  const style = document.createElement('style');
  style.textContent = `
    .mn-box { width: 1120px; height: min(700px, calc(100vh - 48px)); }
    .mn-body { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 320px; }
    .mn-side { min-width: 0; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: var(--space-3); padding: var(--space-4) var(--space-5); background: var(--bg-hover); }
    .mn-side-head { flex: none; display: flex; align-items: center; gap: var(--space-3); min-height: 32px; }
    .mn-side-head > .setting-label { margin: 0; }
    .mn-side-head > .modal-btn { margin-left: auto; }
    .mn-first { color: var(--text); font-size: var(--fs-sm); }
    .mn .mw-room { grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); }
    .mn .ts-props-hint { margin: 0; padding: 0; }
    .mn-ask { min-width: 0; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: var(--space-5); padding: var(--space-4) var(--space-5); border-left: 1px solid var(--border); transition: opacity 140ms var(--ease-out); }
    .mn-ask[inert] { opacity: 0.35; }
    .mn-field { flex: none; min-width: 0; display: flex; flex-direction: column; gap: var(--space-2); }
    .mn-when { margin-right: auto; }
    .mn .modal-btn:disabled { opacity: 0.4; cursor: default; }
  `;
  document.head.appendChild(style);
  window.KairoMoodNew = { open };
})();
