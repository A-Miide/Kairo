// KAIRO — Looks: saved Preview setups for Video director mode.
//
// A Look is a recipe for what the output shows, made from things the app
// already has: the video input (or none), which layers are on (bible, slide,
// media, timer, video), which overlays are up and, optionally, a screen theme.
// Loading a Look only changes what Preview shows; nothing goes out until it is
// sent to the screen. Looks persist in settings.directorLooks. They sit in a row
// under Preview and Output, one click each (None takes the Look off), and Manage at
// its end opens the dialog: a grid of tiles, each a 16:9 picture of
// the screen with the name and Alt+number under it and one row of layer icons.
// Click loads it into Preview and keeps the dialog open (Save closes it);
// the "..." menu (or right-click) renames, updates from the current output,
// duplicates, picks the screen theme and deletes (with an undo). Tiles drag to
// reorder. Alt+1-9 load the nth Look without opening the dialog.
'use strict';
(function () {
  // What this feature is called, in one place: a rename is a one-line change.
  const LABEL = { many: 'Looks', one: 'Look' };
  // Shown in the order the layers stack, bottom to top, left to right (as the Preview strip and the clear buttons).
  const LAYER_KEYS = ['video', 'media', 'slide', 'timer', 'bible'];
  // Over live video the words are a lower third or a split (owner, 2026-10-18). "Scripture over video"
  // (the output's own theme over the camera, its background dropped) is no longer a starter; a saved one stays.
  const LOWER_THIRD = { name: 'Lower third', videoId: '@first', layers: { bible: true, slide: true, media: true, timer: true, video: true }, overlays: null, themeId: 'screen-lower-third' };
  const STARTERS = [
    LOWER_THIRD,
    { name: 'Video only', videoId: '@first', layers: { bible: false, slide: false, media: false, timer: false, video: true }, overlays: null },
  ];
  // Looks that frame the picture with a screen theme (Theme Studio, group "Screens").
  const ALL_ON = { bible: true, slide: true, media: true, timer: true, video: true };
  const SPLIT_STARTERS = [
    { name: 'Split, video left', videoId: '@first', layers: ALL_ON, overlays: null, themeId: 'screen-split-left' },
    { name: 'Split, video right', videoId: '@first', layers: ALL_ON, overlays: null, themeId: 'screen-split-right' },
  ];
  // Looks for a room without a camera (the Screens tab's row): the whole service, the words alone, and before the service.
  const ROOM_STARTERS = [
    { name: 'Service', videoId: null, layers: { bible: true, slide: true, media: true, timer: true, video: false }, overlays: null },
    { name: 'Words only', videoId: null, layers: { bible: true, slide: true, media: false, timer: true, video: false }, overlays: null },
    { name: 'Pre-service', videoId: null, layers: { bible: false, slide: false, media: true, timer: true, video: false }, overlays: null },
  ];
  const uid = () => 'look-' + Math.random().toString(36).slice(2, 8);

  function normalize(raw) {
    if (!Array.isArray(raw)) return null;
    const out = [];
    const seen = new Set();
    for (const r of raw) {
      if (!r || typeof r !== 'object') continue;
      const id = typeof r.id === 'string' && r.id && !seen.has(r.id) ? r.id : uid();
      seen.add(id);
      const layers = {};
      for (const k of LAYER_KEYS) layers[k] = !(r.layers && r.layers[k] === false);
      out.push({
        id,
        name: String(r.name || LABEL.one).replace(/\s+/g, ' ').trim().slice(0, 40) || LABEL.one,
        videoId: r.videoId === undefined ? null : (typeof r.videoId === 'string' ? r.videoId : null),
        layers,
        overlays: Array.isArray(r.overlays) ? r.overlays.filter(x => typeof x === 'string') : null,
        themeId: typeof r.themeId === 'string' && r.themeId ? r.themeId : null,   // a screen theme, or null: the normal theme stays
      });
    }
    return out;
  }

  const LAYER_LABELS = { bible: 'Bible', slide: 'Slide', media: 'Media', timer: 'Timer', video: 'Video' };
  const svg = (d) => `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const LAYER_ICONS = {
    bible: svg('<path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v18H6.5A2.5 2.5 0 0 0 4 22.5z"/><path d="M12 6v8M9 9h6"/>'),
    slide: svg('<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>'),
    media: svg('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/>'),
    timer: svg('<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M9 2h6"/>'),
    video: svg('<rect x="2" y="6" width="14" height="12" rx="2"/><path d="M16 10l6-3v10l-6-3z"/>'),
  };
  const CAM = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="6" width="14" height="12" rx="2"/><path d="M16 10l6-3v10l-6-3z"/></svg>';
  const DOTS = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>';
  const THUMB_PX = 56;   // renderLookThumbnail draws at this width; tiles scale it up

  // ctx: { loadToPreview(look), takeOff(), waitingId() → id | 'none' | null, capture() → Promise<{videoId, layers, overlays, themeId}>,
  //        previewLookId(), liveLookId(), videoName(look), onChange(),
  //        screenThemes() → [theme], renderThumb(el, theme), editTheme(id) }
  // The saved Looks (settings.directorLooks), with the starters the first time and the one-time additions
  // for older lists. The Director's Looks and the Look picker on each display under Outputs both read this
  // one list, so they are always the same Looks (owner, 2026-10-18).
  function load() {
    const save = () => { settings.directorLooks = looks; if (typeof saveSettingsPatch === 'function') saveSettingsPatch({ directorLooks: looks }); };
    let looks = normalize(settings.directorLooks);
    if (!looks) { looks = normalize([...STARTERS, ...SPLIT_STARTERS]); settings.directorLooksSplit = true; if (typeof saveSettingsPatch === 'function') saveSettingsPatch({ directorLooksSplit: true }); save(); }
    // Looks saved before the split starters existed get them once.
    else if (settings.directorLooksSplit !== true) {
      looks.push(...normalize(SPLIT_STARTERS).filter(n => !looks.some(l => l.name === n.name)));
      settings.directorLooksSplit = true;
      if (typeof saveSettingsPatch === 'function') saveSettingsPatch({ directorLooksSplit: true });
      save();
    }
    // Lists saved before the room starters existed get them once, at the end.
    if (settings.directorLooksRoom !== true) {
      const add = normalize(ROOM_STARTERS).filter(n => !looks.some(l => l.name === n.name));
      if (add.length) { looks.push(...add); save(); }
      settings.directorLooksRoom = true;
      if (typeof saveSettingsPatch === 'function') saveSettingsPatch({ directorLooksRoom: true });
    }
    // Looks saved before the Lower third existed get it once, first in the list.
    if (settings.directorLooksLowerThird !== true) {
      if (!looks.some(l => l.themeId === 'screen-lower-third' || l.name === LOWER_THIRD.name)) { looks.unshift(...normalize([LOWER_THIRD])); save(); }
      settings.directorLooksLowerThird = true;
      if (typeof saveSettingsPatch === 'function') saveSettingsPatch({ directorLooksLowerThird: true });
    }
    return looks;
  }

  // ── The row under Preview and Output: None, every Look, Manage. A click loads it into Preview; Send puts it up.
  // The one waiting on Preview has Preview's orange outline, the one on the Output the Live badge. ──
  function looksRow(ctx, all, byId, open) {
    const { el } = window.KairoUI;
    let strip = null, manageBtn = null, stripOf = '';
    function row() {
      const box = el('div', 'vd-lkrow');
      box.setAttribute('role', 'group'); box.setAttribute('aria-label', LABEL.many);
      strip = el('div', 'vd-lkrow-list'); stripOf = '';
      strip.addEventListener('scroll', markMore, { passive: true });
      strip.addEventListener('wheel', (e) => { if (!e.deltaX) strip.scrollLeft += e.deltaY; }, { passive: true });
      new ResizeObserver(markMore).observe(strip);
      manageBtn = el('button', 'vd-mini', 'Manage'); manageBtn.type = 'button';
      manageBtn.setAttribute('aria-label', `Manage ${LABEL.many}`); manageBtn.setAttribute('aria-haspopup', 'dialog'); manageBtn.setAttribute('aria-expanded', 'false');
      manageBtn.addEventListener('click', open);
      box.append(el('span', 'vd-label', LABEL.many), strip, manageBtn);
      paintRow();
      return box;
    }
    // More Looks than fit: the edge they continue past fades.
    function markMore() {
      strip.classList.toggle('has-before', strip.scrollLeft > 4);
      strip.classList.toggle('has-after', strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 4);
    }
    function paintRow() {
      if (!strip) return;
      const of = JSON.stringify(all().map(l => [l.id, l.name]));
      if (of !== stripOf) {   // redrawn only when the list changed: a press must not lose its button half way
        stripOf = of;
        strip.replaceChildren(...[{ id: 'none', name: 'None' }, ...all()].map(l => {
          const b = el('button', 'vd-lkchip'); b.type = 'button'; b.dataset.id = l.id;
          b.append(el('span', 'vd-lkchip-name', l.name));
          if (l.id !== 'none') b.append(el('span', 'svc-live-tag', 'Live'));
          b.addEventListener('click', (e) => {
            const look = byId(l.id); if (look) ctx.loadToPreview(look); else ctx.takeOff();
            if (e.detail) b.blur();   // a mouse click: the focus ring would look like the outline of a waiting Look
          });
          return b;
        }));
      }
      const live = ctx.liveLookId() || 'none', waiting = ctx.waitingId();
      for (const b of strip.children) {
        const isLive = b.dataset.id === live, isNext = b.dataset.id === waiting;
        const wasNext = b.classList.contains('is-next');
        b.classList.toggle('is-live', isLive); b.classList.toggle('is-next', isNext);
        b.setAttribute('aria-pressed', String(isNext || (!waiting && isLive)));
        b.setAttribute('aria-label', `${b.firstChild.textContent}${isLive ? ', on the Output' : ''}${isNext ? ', on Preview' : ''}`);
        if (isNext && !wasNext) strip.scrollLeft = Math.max(0, b.offsetLeft - strip.offsetLeft - (strip.clientWidth - b.offsetWidth) / 2);
      }
      markMore();
    }
    return { row, paint: paintRow, opened(on) { if (manageBtn) manageBtn.setAttribute('aria-expanded', String(on)); } };
  }

  function create(ctx) {
    let looks = load();
    let modal = null, prevFocus = null, renaming = null, dragId = null, keyHandler = null, menu = null, undoDel = null, undoTimer = null;
    let overlayNames = {};

    function persist() {
      settings.directorLooks = looks;
      if (typeof saveSettingsPatch === 'function') saveSettingsPatch({ directorLooks: looks });
    }
    function uniqueName(base, exceptId) {
      const taken = new Set(looks.filter(l => l.id !== exceptId).map(l => l.name.toLowerCase()));
      let n = base, i = 2;
      while (taken.has(n.toLowerCase())) n = `${base} ${i++}`;
      return n;
    }
    const byId = (id) => looks.find(l => l.id === id);

    const lookRow = looksRow(ctx, () => looks, byId, () => open());
    const { el } = window.KairoUI;
    const themeOf = (look) => (look.themeId && ctx.screenThemes ? ctx.screenThemes().find(t => t.id === look.themeId) : null) || null;

    async function saveCurrent() {
      const cap = await ctx.capture();
      const look = { id: uid(), name: uniqueName(LABEL.one + ' ' + (looks.length + 1)), videoId: cap.videoId, layers: cap.layers, overlays: cap.overlays, themeId: cap.themeId || null };
      looks.push(look);
      persist(); renaming = look.id; render();
      const i = modal && modal.querySelector('.vd-card-input'); if (i) { i.focus(); i.select(); }
    }
    async function updateFromCurrent(id) {
      const l = byId(id); if (!l) return;
      const cap = await ctx.capture();
      l.videoId = cap.videoId; l.layers = cap.layers; l.overlays = cap.overlays; l.themeId = cap.themeId || null;
      persist(); render();
    }
    function duplicate(id) {
      const l = byId(id); if (!l) return;
      const copy = { ...l, id: uid(), layers: { ...l.layers }, overlays: l.overlays ? [...l.overlays] : null, name: uniqueName(l.name + ' copy') };
      looks.splice(looks.indexOf(l) + 1, 0, copy);
      persist(); render();
    }
    // Delete with an undo: the Look comes back to where it was.
    function remove(id) {
      const index = looks.findIndex(l => l.id === id);
      if (index < 0) return;
      const [gone] = looks.splice(index, 1);
      undoDel = { look: gone, index };
      clearTimeout(undoTimer); undoTimer = setTimeout(() => { undoDel = null; paintToast(); }, 7000);
      persist(); render(); paintToast(); ctx.onChange();
    }
    function restoreDeleted() {
      if (!undoDel) return;
      looks.splice(Math.min(undoDel.index, looks.length), 0, undoDel.look);
      undoDel = null; clearTimeout(undoTimer);
      persist(); render(); paintToast(); ctx.onChange();
    }
    function paintToast() {
      const t = modal && modal.querySelector('.vd-lk-toast');
      if (!t) return;
      t.replaceChildren();
      t.hidden = !undoDel;
      if (!undoDel) return;
      t.append(el('span', null, `Deleted ${undoDel.look.name}`));
      const b = el('button', 'vd-mini', 'Undo'); b.type = 'button';
      b.addEventListener('click', restoreDeleted);
      t.appendChild(b);
    }
    function commitRename(id, value) {
      const l = byId(id);
      renaming = null;
      if (l) { const v = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 40); if (v) l.name = uniqueName(v, id); persist(); }
      render(); ctx.onChange();
    }

    // ── The picture of a Look: its screen theme, or a plain sketch of its layers. ──
    function thumb(look) {
      const box = el('div', 'vd-lk-thumb');
      const theme = themeOf(look);
      if (theme && ctx.renderThumb) {
        const inner = el('div', 'vd-lk-th-in');
        try { ctx.renderThumb(inner, theme); } catch (e) { kairoLogFailure('look-thumb')(e); }
        box.appendChild(inner);
        const zone = (theme.layers || []).find(l => l && l.type === 'videozone' && l.pos);
        if (zone && look.layers.video) {
          const W = window.KAIRO_DESIGN_W || 1920, H = window.KAIRO_DESIGN_H || 1080;
          const z = el('div', 'vd-lk-zone'); z.innerHTML = CAM;
          z.style.cssText = `left:${zone.pos.x / W * 100}%;top:${zone.pos.y / H * 100}%;width:${zone.pos.w / W * 100}%;height:${zone.pos.h / H * 100}%`;
          box.appendChild(z);
        }
      } else {
        box.classList.add('is-plain');
        if (look.layers.video) { const c = el('div', 'vd-lk-cam'); c.innerHTML = CAM; box.appendChild(c); }
        if (look.layers.bible || look.layers.slide) box.appendChild(el('div', 'vd-lk-bar'));
      }
      return box;
    }
    function fitThumbs() {
      if (!modal) return;
      modal.querySelectorAll('.vd-lk-thumb').forEach(b => {
        const inner = b.querySelector('.vd-lk-th-in');
        if (inner) inner.style.transform = `scale(${(b.clientWidth || THUMB_PX) / THUMB_PX})`;
      });
    }

    function infoLine(look) {
      const parts = [];
      if (look.videoId) { const n = ctx.videoName(look); if (n && n !== 'No video') parts.push(n); }
      if (Array.isArray(look.overlays) && look.overlays.length) parts.push(look.overlays.map(id => overlayNames[id] || null).filter(Boolean).join(', ') || `${look.overlays.length} overlay${look.overlays.length > 1 ? 's' : ''}`);
      return parts.join(' · ');
    }

    function tile(look, index) {
      const isPvw = ctx.previewLookId() === look.id, isLive = ctx.liveLookId() === look.id;
      const c = el('div', 'vd-lk' + (isPvw ? ' is-pvw' : '') + (isLive ? ' is-live' : ''));
      c.dataset.id = look.id;
      c.tabIndex = 0;
      c.setAttribute('role', 'button');
      c.setAttribute('aria-label', `${look.name}${isLive ? ', live' : ''}. Load into Preview`);
      const pic = thumb(look);
      if (isLive) pic.appendChild(el('span', 'vd-lk-live', 'Live'));
      const more = el('button', 'vd-lk-more'); more.type = 'button'; more.innerHTML = DOTS;
      more.title = 'More'; more.setAttribute('aria-label', `More for ${look.name}`);
      more.addEventListener('click', (e) => { e.stopPropagation(); openMenu(look, more); });
      pic.appendChild(more);
      c.appendChild(pic);
      const row = el('div', 'vd-lk-row');
      if (renaming === look.id) {
        const inp = el('input', 'vd-card-input'); inp.type = 'text'; inp.maxLength = 40; inp.value = look.name; inp.setAttribute('aria-label', LABEL.one + ' name');
        inp.addEventListener('click', (e) => e.stopPropagation());
        inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); commitRename(look.id, inp.value); } else if (e.key === 'Escape') { e.preventDefault(); renaming = null; render(); } });
        inp.addEventListener('blur', () => { if (renaming === look.id) commitRename(look.id, inp.value); });
        row.appendChild(inp);
      } else {
        row.appendChild(el('span', 'vd-lk-name', look.name));
        if (index < 9) row.appendChild(el('span', 'vd-card-key', `Alt+${index + 1}`));
      }
      c.appendChild(row);
      const icons = el('div', 'vd-lk-icons');
      for (const k of LAYER_KEYS) {
        const i = el('button', 'vd-lk-ic' + (look.layers[k] ? ' is-on' : '')); i.type = 'button'; i.innerHTML = LAYER_ICONS[k];
        i.title = `${LAYER_LABELS[k]} ${look.layers[k] ? 'on' : 'off'}. Click to switch it ${look.layers[k] ? 'off' : 'on'}`;
        i.setAttribute('aria-pressed', String(!!look.layers[k])); i.setAttribute('aria-label', i.title);
        i.addEventListener('click', (e) => {
          e.stopPropagation();
          look.layers[k] = !look.layers[k]; persist(); ctx.onChange();
          if (ctx.previewLookId() === look.id) ctx.loadToPreview(look);
          render();
        });
        icons.appendChild(i);
      }
      c.appendChild(icons);
      const info = infoLine(look);
      if (info) c.appendChild(el('div', 'vd-lk-info', info));

      // Choosing a Look turns it on and keeps the dialog open; Save closes (owner, 2026-10-19).
      const load = () => { ctx.loadToPreview(look); render(); };
      c.addEventListener('click', load);
      c.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === c) { e.preventDefault(); load(e); } });
      c.addEventListener('contextmenu', (e) => { e.preventDefault(); openMenu(look, more); });
      // Drag to reorder. Draggable only while pressed.
      c.draggable = false;
      c.addEventListener('mousedown', (e) => { if (!e.target.closest('button,input')) c.draggable = true; });
      c.addEventListener('mouseup', () => { c.draggable = false; });
      c.addEventListener('dragstart', (e) => { dragId = look.id; e.dataTransfer.setData('application/x-kairo-look', look.id); e.dataTransfer.effectAllowed = 'move'; });
      c.addEventListener('dragend', () => { dragId = null; c.draggable = false; render(); });
      c.addEventListener('dragover', (e) => { if (dragId && dragId !== look.id) { e.preventDefault(); c.classList.add('is-drop'); } });
      c.addEventListener('dragleave', () => c.classList.remove('is-drop'));
      c.addEventListener('drop', (e) => {
        e.preventDefault();
        const from = looks.findIndex(l => l.id === dragId), to = looks.findIndex(l => l.id === look.id);
        if (from >= 0 && to >= 0 && from !== to) { const [m] = looks.splice(from, 1); looks.splice(to, 0, m); persist(); }
        dragId = null; render();
      });
      return c;
    }

    // ── The "..." menu and the screen theme picker ──
    function closeMenu() { if (menu) { menu.remove(); menu = null; } }
    function placeMenu(anchor) {
      const content = modal.querySelector('.modal-content');
      const cr = content.getBoundingClientRect(), ar = anchor.getBoundingClientRect();
      menu.style.top = Math.min(cr.height - menu.offsetHeight - 8, ar.bottom - cr.top + 4) + 'px';
      menu.style.left = Math.max(8, Math.min(cr.width - menu.offsetWidth - 8, ar.right - cr.left - menu.offsetWidth)) + 'px';
    }
    function openMenu(look, anchor) {
      closeMenu();
      menu = el('div', 'vd-lk-menu'); menu.setAttribute('role', 'menu');
      const item = (label, fn, cls) => {
        const b = el('button', 'vd-lk-mi' + (cls ? ' ' + cls : ''), label); b.type = 'button'; b.setAttribute('role', 'menuitem');
        b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
        menu.appendChild(b);
      };
      // One Edit, and it is the theme editor (owner, 2026-10-19): the screen's frames and zones. The layer icons on the
      // card switch each layer on or off.
      item('Edit', () => { closeMenu(); if (editInStudio(look.id)) close(); else edit(look.id); });
      item('Rename', () => { closeMenu(); renaming = look.id; render(); const i = modal.querySelector('.vd-card-input'); if (i) { i.focus(); i.select(); } });
      item('Update from current', () => { closeMenu(); updateFromCurrent(look.id); });
      item('Duplicate', () => { closeMenu(); duplicate(look.id); });
      if (ctx.screenThemes && ctx.screenThemes().length) item('Theme', () => openThemes(look, anchor));
      menu.appendChild(el('div', 'vd-lk-sep'));
      item('Delete', () => { closeMenu(); remove(look.id); }, 'is-danger');
      modal.querySelector('.modal-content').appendChild(menu);
      placeMenu(anchor);
      menu.querySelector('button').focus();
    }
    function openThemes(look, anchor) {
      closeMenu();
      menu = el('div', 'vd-lk-menu vd-lk-themes'); menu.setAttribute('role', 'listbox'); menu.setAttribute('aria-label', 'Theme');
      const choose = (id) => {
        look.themeId = id; closeMenu(); persist(); render(); ctx.onChange();
        if (ctx.previewLookId() === look.id) ctx.loadToPreview(look);   // Preview follows the change
      };
      const opt = (id, label, theme) => {
        const b = el('button', 'vd-lk-opt' + ((look.themeId || null) === id ? ' is-on' : '')); b.type = 'button'; b.setAttribute('role', 'option');
        b.setAttribute('aria-selected', String((look.themeId || null) === id));
        const pic = el('div', 'vd-lk-thumb vd-lk-opt-pic');
        if (theme && ctx.renderThumb) { const inner = el('div', 'vd-lk-th-in'); try { ctx.renderThumb(inner, theme); } catch (e) { kairoLogFailure('look-thumb')(e); } pic.appendChild(inner); } else pic.classList.add('is-plain');
        b.append(pic, el('span', null, label));
        b.addEventListener('click', (e) => { e.stopPropagation(); choose(id); });
        menu.appendChild(b);
      };
      opt(null, 'None', null);
      ctx.screenThemes().forEach(t => opt(t.id, t.name.replace(/^Screen\s*[—-]\s*/, ''), t));
      const cur = themeOf(look);
      if (cur && ctx.editTheme) {
        const e = el('button', 'vd-lk-mi', 'Edit in Theme Studio'); e.type = 'button';
        e.addEventListener('click', (ev) => { ev.stopPropagation(); close(); ctx.editTheme(cur.id); });
        menu.appendChild(e);
      }
      modal.querySelector('.modal-content').appendChild(menu);
      placeMenu(anchor);
      fitMenuThumbs();
      (menu.querySelector('.is-on') || menu.querySelector('button')).focus();
    }
    function fitMenuThumbs() {
      if (!menu) return;
      menu.querySelectorAll('.vd-lk-thumb').forEach(b => {
        const inner = b.querySelector('.vd-lk-th-in');
        if (inner) inner.style.transform = `scale(${(b.clientWidth || THUMB_PX) / THUMB_PX})`;
      });
    }

    function render() {
      lookRow.paint();
      if (!modal) return;
      closeMenu();
      const grid = modal.querySelector('.vd-cards');
      grid.replaceChildren();
      looks.forEach((l, i) => grid.appendChild(tile(l, i)));
      const add = el('button', 'vd-lk vd-lk-new'); add.type = 'button';
      add.innerHTML = `<span class="vd-lk-new-pic"><span aria-hidden="true">+</span></span><span class="vd-lk-name">New ${LABEL.one} from current</span>`;
      add.addEventListener('click', saveCurrent);
      grid.appendChild(add);
      fitThumbs();
    }

    function focusables() { return [...modal.querySelectorAll('button, input, [tabindex="0"]')].filter(e => !e.disabled && e.offsetParent !== null); }
    function open() {
      if (modal) return;
      prevFocus = document.activeElement;
      modal = el('div', 'modal vd-looks-modal');
      modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', LABEL.many);
      const overlay = el('div', 'modal-overlay');
      overlay.addEventListener('mousedown', close);
      const content = el('div', 'modal-content vd-lk-content');
      const head = el('div', 'modal-header');
      const title = el('div', 'vd-lk-title'); title.append(el('h2', null, LABEL.many), el('span', 'vd-lk-sub', 'Loads into Preview. Nothing goes out until you send it. Layers apply to the display screens; NDI, Syphon and DeckLink keep their own.'));
      const x = el('button', 'modal-close-btn'); x.type = 'button'; x.textContent = 'Close';
      x.addEventListener('click', close);
      head.append(title);   // Save, at the bottom, closes the dialog (owner, 2026-10-19)
      const body = el('div', 'modal-body vd-lk-body');
      body.appendChild(el('div', 'vd-cards'));
      const toast = el('div', 'vd-lk-toast'); toast.hidden = true; toast.setAttribute('role', 'status');
      // Every choice here already applies; Save closes the dialog.
      const foot = el('div', 'vd-lk-footer');
      const save = el('button', 'modal-btn primary'); save.type = 'button'; save.textContent = 'Save';
      save.addEventListener('click', close);
      foot.appendChild(save);
      content.append(head, body, toast, foot);
      modal.append(overlay, content);
      document.body.appendChild(modal);
      keyHandler = (e) => {
        if (!modal) return;
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (menu) closeMenu(); else close(); return; }
        if (e.key !== 'Tab') return;
        const f = focusables(); if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
      };
      document.addEventListener('keydown', keyHandler, true);
      body.addEventListener('mousedown', (e) => { if (menu && !menu.contains(e.target) && !e.target.closest('.vd-lk-more')) closeMenu(); });
      window.addEventListener('resize', fitThumbs);
      render();
      paintToast();
      lookRow.opened(true);
      const f = focusables(); (f[0] || save).focus();
      // Overlay names for the info line arrive a moment later.
      if (window.KairoOverlays && window.KairoOverlays.load) {
        window.KairoOverlays.load().then(items => { overlayNames = Object.fromEntries((items || []).map(i => [i.id, i.name || i.label || ''])); if (modal) render(); }).catch(kairoLogFailure('overlay-names-load'));
      }
    }
    // ── The Look editor: everything a Look is, in one card (owner, 2026-10-18: Edit on a
    // Look opened Theme Studio, but a Look is not a theme). Each change is kept at once, and
    // Preview follows when it is showing this Look. Theme Studio is one click away for the theme.
    let editor = null;
    function closeEditor() {
      if (!editor) return;
      document.removeEventListener('keydown', editor.keys, true);
      editor.node.remove();
      const back = editor.prev; editor = null;
      if (back && back.focus && back.isConnected) back.focus();
    }
    function edit(id) {
      const look = byId(id); if (!look) return false;
      closeEditor();
      const changed = () => {
        persist(); ctx.onChange();
        if (ctx.previewLookId() === look.id) ctx.loadToPreview(look);
        if (modal) render();
      };
      const node = el('div', 'modal vd-lk-editor');
      node.setAttribute('role', 'dialog'); node.setAttribute('aria-modal', 'true'); node.setAttribute('aria-label', `Edit ${LABEL.one}`);
      const overlay = el('div', 'modal-overlay'); overlay.addEventListener('mousedown', closeEditor);
      const content = el('div', 'modal-content vd-lke-content');
      const head = el('div', 'modal-header');
      const title = el('div', 'vd-lk-title');
      title.append(el('h2', null, `Edit ${LABEL.one}`), el('span', 'vd-lk-sub', 'What Preview shows when this is loaded. Nothing goes out until you send it.'));
      const done = el('button', 'modal-close-btn', 'Done'); done.type = 'button'; done.addEventListener('click', closeEditor);
      head.append(title, done);
      const body = el('div', 'modal-body vd-lke-body');
      const row = (label, control, hint) => {
        const r = el('div', 'vd-lke-row');
        const l = el('label', 'vd-lke-label', label);
        r.append(l, control);
        if (hint) r.appendChild(el('p', 'setting-hint vd-lke-hint', hint));
        return r;
      };

      // Name
      const name = el('input', 'setting-input vd-lke-name'); name.type = 'text'; name.maxLength = 40; name.value = look.name;
      name.addEventListener('change', () => { const v = name.value.replace(/\s+/g, ' ').trim(); if (v) { look.name = uniqueName(v, look.id); name.value = look.name; changed(); } else name.value = look.name; });
      body.appendChild(row('Name', name));

      // Layers
      const layers = el('div', 'vd-lke-layers'); layers.setAttribute('role', 'group'); layers.setAttribute('aria-label', 'Layers');
      LAYER_KEYS.forEach(k => {
        const b = el('button', 'vd-lke-layer' + (look.layers[k] ? ' is-on' : '')); b.type = 'button';
        b.setAttribute('aria-pressed', String(!!look.layers[k]));
        b.innerHTML = LAYER_ICONS[k]; b.appendChild(el('span', null, LAYER_LABELS[k]));
        b.addEventListener('click', () => { look.layers[k] = !look.layers[k]; b.classList.toggle('is-on', look.layers[k]); b.setAttribute('aria-pressed', String(look.layers[k])); changed(); });
        layers.appendChild(b);
      });
      body.appendChild(row('Layers', layers, 'On the display screens. NDI, Syphon and DeckLink keep their own.'));

      // Theme
      const themeBox = el('div', 'vd-lke-inline');
      // The same Theme button as everywhere a theme is chosen (the Bible bar, Room → Screens); a plain list where it isn't loaded.
      const themes = ctx.screenThemes ? ctx.screenThemes() : [];
      let themeSel;
      if (typeof buildThemeDropdown === 'function') {
        themeSel = buildThemeDropdown({
          value: () => look.themeId || '',
          onPick: (id) => { look.themeId = id || null; changed(); },
          defaultLabel: 'None: the output keeps its own theme',
          pool: () => themes,
        });
      } else {
        themeSel = el('select', 'setting-input vd-lke-select'); themeSel.setAttribute('aria-label', 'Theme');
        const addOpt = (sel, v, label) => { const o = document.createElement('option'); o.value = v; o.textContent = label; sel.appendChild(o); };
        addOpt(themeSel, '', 'None: the output keeps its own theme');
        themes.forEach(t => addOpt(themeSel, t.id, t.name.replace(/^Screen\s*[—-]\s*/, '')));
        themeSel.value = look.themeId || '';
        themeSel.addEventListener('change', () => { look.themeId = themeSel.value || null; changed(); });
      }
      themeBox.appendChild(themeSel);
      if (ctx.customizeTheme) {
        const studio = el('button', 'vd-mini', 'Theme Studio'); studio.type = 'button';
        studio.title = 'Change how this theme looks. A built-in theme is copied first, so the original stays as it is.';
        studio.addEventListener('click', () => { const tid = ctx.customizeTheme(look); if (!tid) return; look.themeId = tid; persist(); ctx.onChange(); closeEditor(); close(); });
        themeBox.appendChild(studio);
      }
      body.appendChild(row('Theme', themeBox));

      // Video input
      const vidSel = el('select', 'setting-input vd-lke-select'); vidSel.setAttribute('aria-label', 'Video input');
      addOpt(vidSel, '@first', 'The camera in use');
      addOpt(vidSel, '', 'No video');
      const sources = ctx.videoSources ? ctx.videoSources() : [];
      sources.forEach(v => addOpt(vidSel, v.id, v.name));
      const cur = look.videoId == null ? '' : look.videoId;
      if (cur && cur !== '@first' && !sources.some(v => v.id === cur)) addOpt(vidSel, cur, 'An input that was removed');
      vidSel.value = cur;
      vidSel.addEventListener('change', () => { look.videoId = vidSel.value || null; changed(); });
      body.appendChild(row('Video input', vidSel));

      content.append(head, body);
      node.append(overlay, content);
      document.body.appendChild(node);
      const keys = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeEditor(); } };
      document.addEventListener('keydown', keys, true);
      editor = { node, keys, prev: document.activeElement };
      name.focus();
      return true;
    }

    function close() {
      if (!modal) return;
      document.removeEventListener('keydown', keyHandler, true); keyHandler = null;
      window.removeEventListener('resize', fitThumbs);
      closeMenu();
      modal.remove(); modal = null; renaming = null;
      lookRow.opened(false);
      if (prevFocus && prevFocus.focus && prevFocus.isConnected) prevFocus.focus();
    }

    // Edit the Look's screen in Theme Studio, where every element is editable: the video frame, the content
    // frame, lower-third bands, backgrounds, logos (owner, 2026-10-19). A built-in screen theme is copied first.
    function editInStudio(id) {
      const look = byId(id);
      if (!look || !ctx.customizeTheme) return false;
      const tid = ctx.customizeTheme(look);
      if (!tid) return false;
      look.themeId = tid; persist(); ctx.onChange();
      if (ctx.previewLookId() === look.id) ctx.loadToPreview(look);
      return true;
    }

    return {
      open, close, render, row: lookRow.row, edit, editInStudio,
      all: () => looks,
      // The Looks were changed in settings by something else (the Show grid): read them again.
      reload() { looks = normalize(settings.directorLooks) || looks; render(); },
      byId,
      loadIndex(n) { const l = looks[n]; if (l) ctx.loadToPreview(l); return !!l; },
      isOpen: () => !!modal,
      destroy() { close(); clearTimeout(undoTimer); },
    };
  }

  const API = { create, normalize, load, LABEL };
  if (typeof window !== 'undefined') window.KairoVideoLooks = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})();
