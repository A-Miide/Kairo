// KAIRO — New mood (the mood window's button, and the app's menu): one small window that asks for all a mood needs: its name, the
// screens it goes on, the background and the colours. The screens show it as it is chosen. Nothing is made until Save.
// The rest (lights, sound, a screen set differently) is in the mood window, which opens on the new mood.
(function () {
  'use strict';
  const ML = () => window.KairoMoodLogic, MC = () => window.KairoMoodColors;

  // `o`: { ctx (show_studio.js moodWindowCtx), name, targets (the screens a mood can set), screenBox(mood, screen, pick) (one drawn as
  // it will look), save(mood, on) (make it, and with `on` put it up now) }.
  function open(o) {
    const { el, button, closeButton, mediaRow, openMediaPicker, backgroundChoices, emptyText } = o.ctx;
    const prev = document.activeElement, across = o.ctx.across();
    let mood = o.ctx.blankMood(o.name), ticked = new Set(o.targets.map(x => x.id));
    const state = { blends: null };
    const modal = el('div', 'modal mn');
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', 'New mood');
    const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.ss-picker') && !document.querySelector('#svc-popover:not(.hidden)')) { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
    function close() {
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

    const box = el('div', 'modal-content mn-box'), head = el('div', 'modal-header'), body = el('div', 'mn-body');
    head.append(el('h2', '', 'New mood'), closeButton(close));
    const step = (title, hint, ...kids) => { const s = el('section', 'mn-step'), t = el('div', 'mn-step-head'); t.append(el('h3', '', title)); if (hint) t.append(el('p', 'mw-note', hint)); s.append(t, ...kids); return s; };
    const name = el('input', 'setting-input mn-name');
    Object.assign(name, { type: 'text', maxLength: 40, value: o.name });
    name.setAttribute('aria-label', 'Name');
    const room = el('div', 'mw-room'), back = el('div'), colours = el('div');
    const pair = el('div', 'mn-pair');
    pair.append(step('Background', '', back), step('Colours', '', colours));
    body.append(step('Name', '', name), step('Screens', o.targets.length > 1 ? 'Untick a screen to leave it as it is.' : '', room), pair);
    const foot = el('div', 'modal-footer');
    const made = (on) => { const c = Object.assign(asTicked(), { name: name.value.trim() || o.name }); close(); o.save(c, on); };
    const save = button('Save', 'modal-btn secondary', () => made(false), 'Keeps it in the list, to turn on when you like');
    const go = button('Save and turn on', 'modal-btn primary', () => made(true), 'Puts it on the screens now');
    foot.append(button('Cancel', 'modal-btn secondary', close), save, go);
    box.append(head, body, foot);
    modal.append(el('div', 'modal-overlay'), box);
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') name.blur(); });

    function drawRoom() {
      const c = asTicked(), many = o.targets.length > 1;
      room.replaceChildren(...o.targets.map((sc) => o.screenBox(c, sc, many ? {
        on: ticked.has(sc.id), title: ticked.has(sc.id) ? `Leave ${sc.name} as it is` : `Put the mood on ${sc.name} too`,
        toggle: () => { if (!ticked.delete(sc.id)) ticked.add(sc.id); drawRoom(); },
      } : null)));
      if (!o.targets.length) room.append(el('p', 'setting-hint', 'No screens yet. Add them under Room.'));
      save.disabled = go.disabled = !!o.targets.length && !ticked.size;
    }
    function draw() {
      const all = ML().everyMedia(mood), file = picture();
      const take = (v) => { const m = MC().forMood(v, mood.colors); change(Object.assign(m.media === v ? {} : { colors: m.colors }, withMedia(m.media))); };
      back.replaceChildren(mediaRow(MC().dressed(all, mood.colors), () => openMediaPicker(backgroundChoices('every', true), take), emptyText('every', true)));
      window.KairoMoodColorsField.prepare(state, file);
      let wait = null;
      colours.replaceChildren(window.KairoMoodColorsField.field(o.ctx, {
        state, file, colors: () => mood.colors || null, set: (colors, tint) => change(wear(colors, tint)), tintOn: file ? {} : null,
        quiet: (colors) => { mood = Object.assign({}, mood, wear(colors, true)); clearTimeout(wait); wait = setTimeout(drawRoom, 120); },   // the colour picker stays open
      }));
      drawRoom();
    }
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(modal);
    draw();
    name.focus(); name.select();
  }

  const style = document.createElement('style');
  style.textContent = `
    .mn-box { width: 820px; }
    .mn-body { flex: 1; min-height: 0; overflow-y: auto; padding: var(--space-4); display: flex; flex-direction: column; gap: var(--space-4); }
    .mn-step { min-width: 0; display: flex; flex-direction: column; gap: var(--space-2); }
    .mn-step-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px var(--space-3); }
    .mn-step-head h3 { margin: 0; font-size: var(--fs-sm); font-weight: 600; }
    .mn-name { max-width: 320px; }
    .mn-pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: var(--space-4); align-items: start; }
    .mn .mw-room { grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: var(--space-3); padding: 3px; }
    .mn .modal-btn:disabled { opacity: 0.4; cursor: default; }
  `;
  document.head.appendChild(style);
  window.KairoMoodNew = { open };
})();
