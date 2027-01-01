// KAIRO — The pieces of an LED wall, in Stage setup (show_studio.js): which part of a screen's feed each piece takes.
//
// An LED processor takes one picture from this computer and sends parts of it to pieces of LED standing apart. On the stage the
// pieces are dragged like any screen (show_studio.js stageView); here are the rest: their rows in the list (rows), the feed they are
// cut from, which is what the processor's own software is set to (feed), and the picked piece's settings (props). The rules are in
// screens_logic.js (panels). `ctx` is show_studio.js ledCtx: one screen's pieces, read, picked and saved.
(function () {
  'use strict';
  const S = () => window.KairoScreens;
  const px = (p, z) => ({ x: Math.round(p.out.x * z.w), y: Math.round(p.out.y * z.h), w: Math.round(p.out.w * z.w), h: Math.round(p.out.h * z.h) });
  // Every piece keeps a place on the stage; words on a piece that is gone go nowhere.
  function save(ctx, list, words) {
    const z = ctx.screen(), say = words !== undefined ? words : ctx.panels().words;
    ctx.save(S().wallPlaces(list, z.w, z.h, ctx.seed()), list.some(p => p.id === say) ? say : null);
  }
  const change = (ctx, id, ch) => save(ctx, ctx.panels().list.map(x => (x.id === id ? Object.assign({}, x, ch) : x)));
  // The split asked for before there are pieces: how many across and down.
  const split = { across: 3, down: 1 };
  function start(ctx) {
    const list = S().gridPanels(split.across, split.down), words = list[Math.floor((split.across - 1) / 2)].id;
    ctx.pick(words);
    save(ctx, list, words);
  }
  // The picked piece goes (its button, or the Delete key); ⌘Z puts back the last one taken. False: nothing to do.
  let taken = null;   // { screen, list, words, id }
  function removePiece(ctx) {
    const { list, words } = ctx.panels(), id = ctx.picked(), next = list.filter(x => x.id !== id);
    if (next.length === list.length) return false;
    taken = { screen: ctx.screen().id, list, words, id };
    ctx.pick(next[0] ? next[0].id : null);
    if (next.length) save(ctx, next, words === id ? next[0].id : undefined); else ctx.join();
    return true;
  }
  function putBack(ctx) {
    const t = taken;
    if (!t || t.screen !== ctx.screen().id) return false;
    taken = null;
    ctx.pick(t.id);
    save(ctx, t.list, t.words);
    return true;
  }
  // A new piece is the size of the last one; the first free spot of the feed takes it. False: there is none.
  function add(ctx) {
    const z = ctx.screen(), { list } = ctx.panels(), size = px(list[list.length - 1], z);
    const out = S().freeSpot(list, size.w, size.h, z.w, z.h);
    if (!out) return false;
    const ids = new Set(list.map(p => p.id));
    let n = list.length + 1;
    while (ids.has(`panel-${n}`)) n++;
    ctx.pick(`panel-${n}`);
    save(ctx, list.concat({ id: `panel-${n}`, name: `Piece ${n}`, out, stage: null }));
    return true;
  }
  // Pieces left where Kairo put them in the feed are put again when a size changes; pieces placed by hand stay put.
  function resize(ctx, id, size) {
    const z = ctx.screen(), { list } = ctx.panels(), p = list.find(x => x.id === id), was = px(p, z), to = Object.assign({ w: was.w, h: was.h }, size);
    const auto = S().packPanels(list, z.w, z.h), untouched = auto && auto.every((a, i) => Math.abs(a.out.x - list[i].out.x) < 1e-4 && Math.abs(a.out.y - list[i].out.y) < 1e-4);
    const stage = p.stage && !p.stage.h ? Object.assign({}, p.stage, { w: p.stage.w * to.w / was.w }) : p.stage;
    const out = { w: to.w / z.w, h: to.h / z.h, x: Math.min(p.out.x, 1 - to.w / z.w), y: Math.min(p.out.y, 1 - to.h / z.h) };
    const next = list.map(x => (x.id === id ? Object.assign({}, x, { out, stage }) : x));
    save(ctx, (untouched && S().packPanels(next, z.w, z.h)) || next);
  }

  // ── The list: a row for each piece, under its screen ──
  function rows(ctx) {
    const { el, button } = ctx, z = ctx.screen();
    return ctx.panels().list.map((p, i) => {
      const q = px(p, z), on = p.id === ctx.picked(), b = button('', 'ls-look lw-row' + (on ? ' active' : ''), () => ctx.pick(p.id, true));
      b.setAttribute('aria-pressed', String(on));
      b.append(el('span', 'lw-n', String(i + 1)), el('span', 'ls-look-name', p.name), el('span', 'ss-dim', `${q.w} × ${q.h}`));
      return b;
    });
  }

  // ── The feed: the whole picture this screen sends, with each piece's part of it ──
  function feed(ctx) {
    const area = ctx.el('div', 'lw-area');
    const ro = new ResizeObserver(() => { if (!area.isConnected) { ro.disconnect(); return; } lay(area, ctx); });
    ro.observe(area);
    return area;
  }
  function lay(area, ctx) {
    const { el } = ctx, z = ctx.screen(), { list, words } = ctx.panels(), W = area.clientWidth, H = area.clientHeight;
    if (area._held || !W || !H) return;
    const k = Math.min((W - 24) / z.w, (H - 24) / z.h), clash = S().panelClashes(list, z.w, z.h), parts = S().panelParts(list, z.w, z.h);
    const frame = el('div', 'lw-feed');
    Object.assign(frame.style, { left: `${(W - z.w * k) / 2}px`, top: `${(H - z.h * k) / 2}px`, width: `${z.w * k}px`, height: `${z.h * k}px` });
    const boxes = list.map(p => px(p, z));
    list.forEach((p, i) => {
      const b = boxes[i], n = el('div', 'lw-piece' + (p.id === ctx.picked() ? ' sel' : '') + (clash.includes(p.id) ? ' clash' : ''));
      n.tabIndex = 0; n.setAttribute('role', 'button'); n.setAttribute('aria-label', `Piece ${i + 1}, ${p.name}`);
      Object.assign(n.style, { left: `${b.x * k}px`, top: `${b.y * k}px`, width: `${b.w * k}px`, height: `${b.h * k}px` });
      const crop = el('div', 'lw-crop'), pic = ctx.picture(), c = parts[i].part;
      if (pic && c) { Object.assign(pic.style, { position: 'absolute', width: `${100 / c.w}%`, height: `${100 / c.h}%`, left: `${-c.x / c.w * 100}%`, top: `${-c.y / c.h * 100}%` }); crop.appendChild(pic); }
      n.append(crop, el('span', 'lw-big', String(i + 1)), el('span', 'lw-name', p.name));
      if (words === p.id) n.appendChild(el('span', 'lw-words', 'Words'));
      n.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ctx.pick(p.id, true); } });
      drag(n, p, i, { k, boxes, z, area, ctx });
      frame.appendChild(n);
    });
    area.replaceChildren(frame);
  }
  // Drag a piece to another part of the feed (its edges catch on the others' and the feed's); saved when let go.
  function drag(n, p, i, { k, boxes, z, area, ctx }) {
    n.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const b = boxes[i], sx = e.clientX, sy = e.clientY;
      const others = boxes.filter((_, j) => j !== i).concat({ x: 0, y: 0, w: z.w, h: z.h }).map(o => ({ x: o.x * k, y: o.y * k, w: o.w * k, h: o.h * k }));
      let to = null;
      const move = (ev) => {
        if (!to && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
        area._held = true;
        const s = S().snap({ x: b.x * k + ev.clientX - sx, y: b.y * k + ev.clientY - sy, w: b.w * k, h: b.h * k }, others, 8);
        to = { x: Math.round(Math.max(0, Math.min(z.w - b.w, s.x / k))), y: Math.round(Math.max(0, Math.min(z.h - b.h, s.y / k))) };
        Object.assign(n.style, { left: `${to.x * k}px`, top: `${to.y * k}px` });
      };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
        area._held = false;
        ctx.pick(p.id, !to);
        if (to) change(ctx, p.id, { out: Object.assign({}, p.out, { x: to.x / z.w, y: to.y / z.h }) });
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    });
  }

  // ── The right panel: how many pieces, or the picked one. Returns its sections ──
  function props(ctx) {
    const { el, button, section, prop, numBox, pair } = ctx, hint = (t) => el('p', 'ts-props-hint ss-hint', t);
    const z = ctx.screen(), { list, words } = ctx.panels();
    if (!list.length) {
      const go = button('', 'ts-field-btn', () => start(ctx));
      const max = S().MAX_PANELS, say = () => { const n = split.across * split.down; go.textContent = n > max ? `${max} pieces at most` : `Split into ${n} pieces`; go.disabled = n < 2 || n > max; };
      const count = (label, k) => numBox(label, split[k], { min: 1, max, onChange: (v) => { split[k] = Math.round(v); say(); } });
      say();
      return [section('LED pieces', hint('Only for a wall in pieces standing apart, fed by this one picture. One solid wall needs no split.'), prop('Pieces across', count('', 'across')), prop('Pieces down', count('', 'down')), go)];
    }
    const p = list.find(x => x.id === ctx.picked());
    const full = hint('There is no room left in the feed. Make a piece smaller, or set this screen to a bigger size.');
    full.hidden = true;
    const all = section('LED pieces', button('Add a piece', 'ts-field-btn', () => { if (!add(ctx)) full.hidden = false; }), full,
      button('Arrange as in the picture', 'ts-field-btn', () => save(ctx, list.map(x => Object.assign({}, x, { stage: null }))), 'Puts every piece back side by side on the stage'),
      button('Use as one screen', 'ts-field-btn', ctx.join, 'Takes the pieces away: the wall shows one whole picture'));
    const on = el('select', 'ts-select'); on.setAttribute('aria-label', 'Words on');
    on.append(new Option('No piece', ''), ...list.map((x, i) => new Option(`${i + 1} · ${x.name}`, x.id)));
    on.value = words || '';
    on.addEventListener('change', () => save(ctx, list, on.value || null));
    const say = section('Words', prop('Words go on', on), hint(words ? 'Scripture and slides go on this piece. Video runs across them all.' : 'No scripture or slides on this wall, only video.'));
    if (!p) return [say, all];
    const q = px(p, z), clash = S().panelClashes(list, z.w, z.h);
    const name = el('input'); name.type = 'text'; name.maxLength = 40; name.value = p.name; name.setAttribute('aria-label', 'Piece name');
    name.addEventListener('change', () => change(ctx, p.id, { name: name.value.trim() || p.name }));
    const size = (k, total) => ({ min: 8, max: total, onChange: (v) => resize(ctx, p.id, { [k]: Math.round(v) }) });
    const place = (k, total, span) => ({ min: 0, max: total - span, onChange: (v) => change(ctx, p.id, { out: Object.assign({}, p.out, { [k]: v / total }) }) });
    const remove = button('Remove this piece', 'ts-field-btn', () => removePiece(ctx));
    return [
      section(`Piece ${list.indexOf(p) + 1}`, prop('Name', name), pair(numBox('W', q.w, size('w', z.w)), numBox('H', q.h, size('h', z.h))), hint('Its size in LED pixels, from the processor or the cabinets.'), remove),
      section('Position in the picture', pair(numBox('X', q.x, place('x', z.w, q.w)), numBox('Y', q.y, place('y', z.h, q.h))),
        hint(clash.includes(p.id) ? 'It shares part of the feed with another piece, so they show the same picture there.' : 'Set your LED processor to take these same parts.')),
      say, all,
    ];
  }

  const style = document.createElement('style');
  style.textContent = `
    .lw-row { display: flex; align-items: center; gap: var(--space-2); padding-left: 22px; }
    .lw-row .ls-look-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .lw-row .ss-dim { flex: none; }
    .lw-n { flex: none; width: 20px; height: 20px; display: grid; place-items: center; border-radius: 4px; background: var(--bg-hover); color: var(--text); font-size: var(--fs-xs, 11px); font-weight: 700; }
    .lw-area { position: relative; flex: 1 1 0; min-height: 0; overflow: hidden; }
    .lw-feed { position: absolute; background: #000; outline: 1px solid var(--border-md); }
    .lw-piece { position: absolute; box-sizing: border-box; cursor: grab; touch-action: none; background: #26262b; outline: 1px solid rgba(255,255,255,0.35); }
    .lw-piece.sel { outline: 2px solid var(--brand); z-index: 1; }
    .lw-piece.clash { outline: 2px dashed var(--brand); }
    .lw-crop { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
    .lw-pic > * { display: block; width: 100%; height: 100%; object-fit: cover; }
    .lw-big, .lw-name, .lw-words { position: absolute; pointer-events: none; color: #fff; text-shadow: 0 1px 6px rgba(0,0,0,0.8); }
    .lw-big { inset: 0; display: grid; place-items: center; font-size: 34px; font-weight: 800; z-index: 2; }
    .lw-name { left: 6px; right: 6px; bottom: 5px; font-size: var(--fs-xs, 11px); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .lw-words { left: 6px; top: 6px; padding: 1px 6px; border-radius: 4px; background: rgba(0,0,0,0.6); font-size: var(--fs-xs, 11px); text-shadow: none; }
  `;
  document.head.appendChild(style);
  window.KairoLedWall = { rows, feed, props, removePiece, putBack };
})();
