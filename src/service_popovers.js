'use strict';

// ── Popovers ─────────────────────────────────────────────────────────────
// Tracks the current outside-click closer so closePopover() (called from
// every menu item's own click handler) can remove it explicitly — without
// this, picking a menu item left its "click outside" listener behind
// forever (it only ever unregistered itself on the OUTSIDE-click branch),
// piling up one stale capture-phase document listener per open/pick cycle.
let activePopoverClose = null;
let activePopoverScroll = null;   // follows the anchor while a grid behind it scrolls
let activePopoverAnchor = null;
function openPopover(anchor, build) {
  if (flyoutHost) { flyoutHost.innerHTML = ''; build(flyoutHost); return; }
  const pop = document.getElementById('svc-popover');
  if (!pop) return;
  shutFlyout(pop);
  wireFlyouts(pop);
  if (activePopoverClose) { document.removeEventListener('mousedown', activePopoverClose, true); activePopoverClose = null; }
  if (activePopoverScroll) { document.removeEventListener('scroll', activePopoverScroll, true); activePopoverScroll = null; }
  activePopoverAnchor?.classList.remove('is-popover-anchor');
  pop.innerHTML = '';
  pop.style.width = pop.style.maxWidth = '';   // a popover sized to its section (the alert box) must not leave its width behind
  build(pop);
  // Opened from inside a dialog, it shows over that dialog.
  pop.classList.toggle('over-modal', !!anchor.closest('.modal, .me'));
  pop.style.zIndex = windowZ(anchor);
  pop.classList.remove('hidden');
  // The thing being edited stays marked while its popover is open, and the popover moves with it when the
  // list behind scrolls (it used to stay put while the card slid away: "where am I editing?").
  anchor.classList.add('is-popover-anchor');
  activePopoverAnchor = anchor;
  // The popover follows its anchor when the page behind scrolls, not when its own list does.
  activePopoverScroll = (e) => {
    if (e && e.target instanceof Node && pop.contains(e.target)) return;
    // Only the list its button is in moves it: the transcript scrolling by itself closed a theme menu someone was still
    // choosing from, once a new slide had redrawn the card it was opened from (church PC, 20 Dec 2026).
    if (!anchor.isConnected || (e && e.target instanceof Node && !e.target.contains(anchor))) return;
    const a = anchor.getBoundingClientRect();
    if (a.bottom < 40 || a.top > window.innerHeight - 20) { closePopover(); return; }
    shutFlyout(pop);   // it stays where it was drawn; pointing at its row brings it back
    pop.style.left = Math.max(4, Math.min(a.left, window.innerWidth - pop.offsetWidth - 4)) + 'px';
    const below = a.bottom + 4;
    pop.style.top = (below + pop.offsetHeight > window.innerHeight - 4 ? Math.max(4, a.top - pop.offsetHeight - 4) : below) + 'px';
  };
  document.addEventListener('scroll', activePopoverScroll, true);
  // Fixed positioning + raw viewport coordinates from getBoundingClientRect()
  // — no offsetParent math. offsetParent-relative positioning (the previous
  // approach) silently broke whenever the popover's nearest positioned
  // ancestor didn't match the assumption baked into that math (e.g. opening
  // from a card inside a scrolling grid), landing the popover pinned near
  // the top of the page instead of under the button that opened it.
  const r = anchor.getBoundingClientRect();
  pop.style.left = Math.max(4, r.left) + 'px';
  pop.style.top  = (r.bottom + 4) + 'px';
  // Clamp so a popover opened near the right/bottom edge doesn't render
  // partially off-screen — measured after content is in place above.
  requestAnimationFrame(() => {
    // Its laid-out size: it is still growing into place (motion.css), so its drawn box is smaller.
    const pr = { width: pop.offsetWidth, height: pop.offsetHeight, right: pop.offsetLeft + pop.offsetWidth, bottom: pop.offsetTop + pop.offsetHeight };
    if (pr.right > window.innerWidth - 4) {
      pop.style.left = Math.max(4, window.innerWidth - pr.width - 4) + 'px';
    }
    if (pr.bottom > window.innerHeight - 4) {
      // Flip above the anchor only if there's actually room — a tall
      // popover (e.g. theme list + "Translate to" language list stacked)
      // opened from a button near the top of the screen has nowhere near
      // enough space above it either. The previous version always flipped
      // and clamped the result to a 4px floor, which silently pinned the
      // whole popover to the top of the screen, detached from its anchor,
      // instead of actually fitting it anywhere sensible.
      const spaceAbove = r.top - 4;
      const spaceBelow = window.innerHeight - r.bottom - 4;
      if (spaceAbove > spaceBelow && spaceAbove >= pr.height) {
        pop.style.top = (r.top - pr.height - 4) + 'px';
      } else {
        // Doesn't fully fit on either side — clamp fully on-screen and
        // let the popover's own max-height/scroll (see CSS) absorb the
        // rest, rather than flying off to a disconnected position.
        pop.style.top = Math.max(4, window.innerHeight - pr.height - 4) + 'px';
      }
    }
  });
  const close = (e) => {
    if (pop.contains(e.target) || anchor.contains(e.target)) return;
    closePopover();
  };
  activePopoverClose = close;
  setTimeout(() => document.addEventListener('mousedown', close, true), 0);
}
function closePopover() {
  document.getElementById('svc-popover')?.classList.add('hidden');
  if (activePopoverClose) { document.removeEventListener('mousedown', activePopoverClose, true); activePopoverClose = null; }
  if (activePopoverScroll) { document.removeEventListener('scroll', activePopoverScroll, true); activePopoverScroll = null; }
  activePopoverAnchor?.classList.remove('is-popover-anchor');
  activePopoverAnchor = null;
}
// Escape closes an open menu, wherever the cursor is: in the menu's own search box, or left in a field behind it. A field
// that has its own use for the key (a rename) takes it first and says so.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  // Marked as used only when something was open: Director mode's Esc (clear what is staged)
  // must not also fire for the press that just closed a menu.
  const pop = document.getElementById('svc-popover');
  if (!pop || pop.classList.contains('hidden')) return;
  e.preventDefault();
  closePopover();
});

// ── Right-click context menus ───────────────────────────────────────────
// Built on openPopover rather than a parallel popover/menu system —
// #svc-ctxmenu-anchor (index.html) is a permanent, reused, invisible 0×0
// element that openPopover's anchor.getBoundingClientRect()/.contains()
// calls need a real DOM element for.
//
// `sections` is MenuItem[][] — each inner array renders as one
// .svc-popover-list, with a divider between groups (same idiom
// openAddContentPopover already uses). MenuItem: { label, onClick,
// disabled?, danger?, submenu?: MenuItem[], beside?: () => void }. A row
// with a submenu opens it beside itself when pointed at (or clicked);
// `beside` is a picker (openThemePopover…) shown there the same way.
function openContextMenu(x, y, sections) {
  const anchor = document.getElementById('svc-ctxmenu-anchor');
  if (!anchor) return;
  anchor.style.left = x + 'px';
  anchor.style.top  = y + 'px';
  const z = windowZ(document.elementFromPoint(x, y));
  openPopover(anchor, (pop) => buildContextMenu(pop, sections));
  if (z) document.getElementById('svc-popover').style.zIndex = z;
}

// The layer a popover needs to show over the window an element sits in (a dialog, the Moods window, the order of service
// editor): one above that window's own. Empty when the element is on the page itself.
function windowZ(el) {
  for (; el && el !== document.body; el = el.parentElement) {
    const st = getComputedStyle(el);
    const z = parseInt(st.zIndex, 10);
    if (st.position === 'fixed' && z >= 500) return String(Math.max(z + 1, 1100));
  }
  return '';
}

// ── Lists that open beside their row ────────────────────────────────────
// A row with a chevron (`row._flyout = (panel) => …`, which fills the panel) opens its list to the right as soon as it is
// pointed at, at any depth: a submenu, a theme section's themes. One list at a time for each menu. Leaving for another row
// waits a moment, so a pointer heading diagonally into the list doesn't lose it on the way.
let flyoutHost = null;   // set while a picker (theme, timer, lines, style) fills a panel beside a menu instead of a popover
const besideMenu = (openPicker) => (panel) => {
  flyoutHost = panel;
  try { openPicker(); } finally { flyoutHost = null; }
};
function shutFlyout(box) {
  clearTimeout(box._flyWait);
  const f = box._fly;
  if (!f) return;
  box._fly = null;
  shutFlyout(f.panel);
  f.sizes.disconnect();
  f.row.classList.remove('is-open');
  f.row.setAttribute('aria-expanded', 'false');
  f.panel.remove();
}
function openFlyout(box, row) {
  clearTimeout(box._flyWait);
  if (box._fly?.row === row && box._fly.panel.isConnected) return;
  shutFlyout(box);
  const panel = document.createElement('div');
  panel.className = 'svc-submenu';
  panel._from = box;
  (box.closest('.svc-popover') || box).appendChild(panel);
  const place = () => {
    const p = box.getBoundingClientRect(), r = row.getBoundingClientRect();
    const right = p.right - 4;
    panel.style.left = Math.max(4, right + panel.offsetWidth > window.innerWidth - 4 ? p.left - panel.offsetWidth + 4 : right) + 'px';
    panel.style.top = Math.max(4, Math.min(r.top - 9, window.innerHeight - panel.offsetHeight - 4)) + 'px';
  };
  const sizes = new ResizeObserver(place);
  box._fly = { row, panel, sizes };
  row.classList.add('is-open');
  row.setAttribute('aria-expanded', 'true');
  wireFlyouts(panel);
  row._flyout(panel);
  place();
  sizes.observe(panel);
}
function wireFlyouts(box) {
  if (box._flyWired) return;
  box._flyWired = true;
  const mine = (e) => (e.target.closest('.svc-popover, .svc-submenu') === box ? e.target.closest('button') : null);
  // Pointing anywhere in a list keeps every menu it came from as it is.
  box.addEventListener('pointerenter', () => { for (let b = box._from; b; b = b._from) clearTimeout(b._flyWait); });
  // pointermove, not pointerenter: a menu opens under the pointer, so its first row never gets an "enter".
  box.addEventListener('pointermove', (e) => {
    const row = mine(e);
    if (!row || box._flyOver === row) return;
    box._flyOver = row;
    clearTimeout(box._flyWait);
    const f = box._fly;
    if (f?.row === row) return;
    if (f && f.panel.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;   // being typed in
    const act = () => (row._flyout && !row.disabled ? openFlyout(box, row) : shutFlyout(box));
    if (f) box._flyWait = setTimeout(act, 250); else act();
  });
  box.addEventListener('pointerleave', () => { box._flyOver = null; });
  box.addEventListener('click', (e) => {
    const row = mine(e);
    if (!row?._flyout || row.disabled) return;
    openFlyout(box, row);
    if (e.detail === 0) box._fly.panel.querySelector('button, input')?.focus();   // opened from the keyboard
  });
  // → opens the list of the row in focus; ← puts the focus back on its row.
  box.addEventListener('keydown', (e) => {
    if (e.target.closest('.svc-popover, .svc-submenu') !== box || e.target.tagName === 'INPUT') return;
    const row = e.target.closest('button');
    if (e.key === 'ArrowRight' && row?._flyout && !row.disabled) { e.preventDefault(); openFlyout(box, row); box._fly.panel.querySelector('button, input')?.focus(); }
    if (e.key === 'ArrowLeft' && box._from) { e.preventDefault(); const back = box._from._fly?.row; shutFlyout(box._from); back?.focus(); }
  });
}

function buildContextMenu(pop, sections) {
  const row = (mi) => {
    const b = document.createElement('button');
    b.className = 'svc-popover-item'
      + (mi.danger ? ' danger' : '')
      + (mi.theme ? ' theme' : '')   // purple, like the Theme buttons
      + (mi.submenu || mi.beside ? ' has-submenu' : '')
      + (mi.selected ? ' active' : ''); // e.g. Fit to screen's current value — marked, still clickable
    b.textContent = mi.label;
    b.disabled = !!mi.disabled;
    if (mi.submenu) b._flyout = (panel) => mi.submenu.forEach(sub => panel.appendChild(row(sub)));
    else if (mi.beside) b._flyout = besideMenu(mi.beside);
    else b.addEventListener('click', () => { closePopover(); mi.onClick?.(); });
    return b;
  };
  sections.forEach((group, i) => {
    if (i > 0) {
      const sep = document.createElement('div');
      sep.className = 'svc-add-menu-sep';
      pop.appendChild(sep);
    }
    const list = document.createElement('div');
    list.className = 'svc-popover-list';
    group.forEach(mi => list.appendChild(row(mi)));
    pop.appendChild(list);
  });
}

// Whole-item menu — shared by the sidebar row and the stack card head,
// both of which represent one item (as opposed to the per-slide menu in
// flowRow/slideCard). `anchorEl` is whichever real element triggered the
// menu, needed by Theme/Delete since they reuse openThemePopover/
// confirmDeletePopover, which anchor to a real element rather than a
// coordinate.
function openItemContextMenu(x, y, item, titleEl, anchorEl) {
  const otherPlaylists = playlists.filter(p => p.id !== activePlaylistId);
  const sections = [
    [
      { label: 'Quick edit', onClick: () => openFullEdit(item.id) },
      { label: 'Design', onClick: () => window.KairoItemStyleEditor?.open?.(item.id, 0) },
      { label: 'Rename', onClick: () => startRenamingItemTitle(titleEl, item, () => { renderSidebar(); renderStack(); }) },
      { label: 'Duplicate', onClick: () => duplicateItem(item) },
      { label: 'Theme', theme: true, beside: () => openThemePopover(anchorEl, item) },
      ...(item.type === 'slides' && window.KairoSermonSlides ? [{ label: 'Style', beside: () => openDesignPopover(anchorEl, item) }] : []),
      ...(item.type === 'song' || item.type === 'slides' ? [{ label: `Lines per slide: ${linesPerSlideValue(item)}`, beside: () => openLinesPopover(anchorEl, item) }] : []),
      ...(canTime(item) ? [{ label: timerLabel(item), beside: () => openTimerPopover(anchorEl, item) }] : []),
      ...(onOlderTheme(item) ? [{ label: 'Update to the current theme', onClick: () => updateToCurrentTheme(item) }] : []),
      ...(window.KairoLighting?.available() ? [{ label: 'Lights', submenu: window.KairoLighting.menuItems(item, null) }] : []),
      ...(window.KairoMidiOut?.available() ? [{ label: 'MIDI', submenu: window.KairoMidiOut.menuItems(item, null) }] : []),
      ...(canExportPptx(item) ? [{ label: 'Export…', onClick: () => openExportDialog(item) }] : []),
      // Auto-advance (src/lyrics_follow.js for songs, the detection engine for decks)
      // — opt-in per item, unlike a song (which always auto-follows once
      // Start Listening is on): a 'slides' deck is just as often
      // announcements or a photo set that should never react to ambient
      // speech, so this is the explicit "yes, listen for THIS one" — and
      // WHICH way to listen for it, since a prepared announcement (read
      // close to verbatim off the slide) and a sermon outline (talked
      // AROUND, not read) need genuinely different tracking engines.
      // Omitted rather than shown-but-empty when there's nowhere else to
      // move to (e.g. only one playlist exists) — same convention as
      // every Copy/Duplicate/Paste item elsewhere in this menu (see the
      // file header), which reads as a broken button rather than an
      // absent one.
      // Add keeps the item here and puts a copy in another playlist (or a new one); Default only collects imports.
      { label: 'Add to playlist', submenu: [
        ...otherPlaylists.filter(p => !p.isDefault).map(p => ({ label: p.name, onClick: () => copyItemToPlaylist(item.id, p.id) })),
        { label: '+ New playlist', onClick: () => copyItemToPlaylist(item.id, createPlaylist().id) },
      ] },
      ...(otherPlaylists.length && !service?.isDefault ? [{
        label: 'Move to playlist',
        submenu: otherPlaylists.map(p => ({
          label: p.name + (p.isDefault ? ' 📌' : ''),
          onClick: () => moveItemToPlaylist(item.id, p.id),
        })),
      }] : []),
    ],
    [
      ...(canUndoRemoval() ? [{ label: slideUndoName(), onClick: undoSlideDelete }] : []),
      { label: 'Delete', danger: true, onClick: () =>
        confirmDeletePopover(anchorEl, `Remove "${item.title || '(untitled)'}" from this playlist?`, (o) => removeItem(item.id, o), { offerDefault: !!defaultCopyId(item.id) }) },
    ],
  ];
  openContextMenu(x, y, sections);
}

function duplicateItem(item) {
  const copy = JSON.parse(JSON.stringify(item));
  copy.id = uid(item.type);
  delete copy.libraryId; // a duplicate is a new, independent thing, not a linked Default copy
  const list = service.items;
  list.splice(list.findIndex(i => i.id === item.id) + 1, 0, copy);
  saveService(); renderSidebar(); renderStack();
}

function fitModeMenuItems(item) {
  const current = item.fit || 'contain';
  return [['contain', 'Show all of it'], ['cover', 'Fill the screen'], ['fill', 'Stretch']].map(([v, label]) => ({
    label, selected: current === v,
    onClick: () => { item.fit = v; saveService(); renderStack(); if (activeItemId === item.id) renderFullEdit(); },
  }));
}

// What ends a slide's menu in both views: Duplicate, Copy and Paste (left out, not disabled, where they don't apply), Undo delete, Delete.
function slideEditSections(item, slide, i, { canDelete = true } = {}) {
  const sections = [], edit = [];
  if (canDuplicateSlide(item, slide)) edit.push({ label: item.type === 'song' ? 'Duplicate verse' : 'Duplicate', onClick: () => duplicateSlide(item, i) });
  const selection = selectedSlideIndices.size ? selectedSlideIndices : new Set([i]);
  if (anySlidesDuplicable(item, selection)) {
    edit.push({ label: selection.size > 1 ? `Copy ${selection.size} slides` : 'Copy', onClick: () => copySlides(item, selection) });
  }
  if (slideClipboard && item.type === 'slides') edit.push({ label: 'Paste', onClick: () => pasteSlides(item, i) });
  if (edit.length) sections.push(edit);
  if (canUndoSlideDelete(item.id)) sections.push([{ label: slideUndoName(), onClick: undoSlideDelete }]);
  sections.push([{ label: 'Delete this slide', danger: true, disabled: !canDelete, onClick: () => deleteFlowSlideOrSong(item, i, slide) }]);
  return sections;
}

// Direct pick, mirroring cycleSectionLabel's own normalize-and-compare
// logic (so a manually-imported "Chorus:" label and a menu-picked
// "Chorus" are recognized as the same value, not treated as distinct).
function sectionMenuItems(item, s, i) {
  const block = item.blocks[s.blockIndex];
  if (!block) return [];
  const current = String(block.label || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  const items = SECTION_CYCLE.map(lbl => ({
    label: lbl,
    selected: current === lbl.toLowerCase().replace(/[^a-z]/g, ''),
    onClick: () => {
      block.label = lbl;
      saveService();
      renderStack();
      // Refresh the on-air badge too if this exact slide is currently live
      // — otherwise the operator's live output would show a stale label
      // until the next send.
      if (liveSlideKey === `${item.id}:${i}`) sendSlide(item, i, { auto: true, source: 'refresh' });
    },
  }));
  items.push({
    label: 'None', selected: !current,
    onClick: () => { block.label = ''; saveService(); renderStack(); },
  });
  return items;
}

function openLinesPopover(anchor, item) {
  openPopover(anchor, (pop) => {
    const label = document.createElement('div');
    label.className = 'svc-popover-label';
    label.textContent = 'Lines per slide';
    pop.appendChild(label);
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.className = 'svc-delim-input';
    input.value = linesPerSlideValue(item);
    const hint = document.createElement('div');
    hint.className = 'svc-popover-hint';
    hint.textContent = '0 keeps each slide as it is';
    input.addEventListener('change', () => {
      const requested = Math.max(0, Math.floor(Number(input.value)) || 0);
      setLinesPerSlide(item, requested);
      input.value = linesPerSlideValue(item);
      refreshAfterSlideEdit(item);
    });
    pop.appendChild(input);
    pop.appendChild(hint);
    requestAnimationFrame(() => { if (!pop.matches('.svc-submenu')) input.focus(); });
  });
}

// A slide's short version: what a screen on Screen layout shows of it, in place of all its words (or its picture). Empty: no short
// version. It is saved, and put up if the slide is live, when the box closes; Escape leaves it as it was.
function openShortPopover(card, item, i) {
  const { el, popover } = window.KairoUI, block = item.blocks[i], input = el('textarea', 'setting-input'), name = el('label', 'svc-popover-label', 'Short version');
  input.id = 'svc-short-input'; name.htmlFor = input.id;
  input.rows = 3;
  input.value = block.short || '';
  input.placeholder = 'A few words';
  const panel = el('div', 'svc-short-edit');
  panel.append(name, input, el('div', 'svc-popover-hint', 'Shown instead of the whole slide on screens set to Screen layout.'));
  let cancelled = false;
  const onKey = (e) => {
    if (e.key === 'Escape') cancelled = true;
    if (e.key === 'Enter' && !e.shiftKey && e.target === input) { e.preventDefault(); e.stopPropagation(); pop.close(); }
  };
  // A press on the slide itself closes the box too: it sends the slide, with its new short version.
  const onPress = (e) => { if (card.contains(e.target)) pop.close(); };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('mousedown', onPress, true);
  const pop = popover(card, panel, { label: `Short version of slide ${i + 1}`, width: 260, beside: true, onClose: () => {
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onPress, true);
    const at = item.blocks.indexOf(block), said = input.value.trim();   // the slide may have moved since
    if (cancelled || at < 0 || said === (block.short || '')) return;
    if (said) block.short = said; else delete block.short;
    saveService();
    holdLiveSlideEdit(item.id, at);
    window.KairoLiveEdit.commit(`slide:${item.id}:${at}`);
    afterPress(() => refreshAfterSlideEdit(item));
  } });
  input.focus({ preventScroll: true });
}
const shortEntry = (anchor, item, i) => (item.type === 'slides' ? [{ label: 'Short version', onClick: () => openShortPopover(anchor(), item, i) }] : []);

const canTime = (item) => item.type === 'slides' || item.type === 'song';
const timerLabel = (item) => (item.advanceSec ? `Deck timer: ${item.advanceSec} s${item.advanceLoop ? ', loop' : ''}` : 'Deck timer');

// Seconds before the deck moves on by itself. Without `indices` it is the whole deck's time (and its loop);
// with them, those slides' own.
function openTimerPopover(anchor, item, { indices = null } = {}) {
  const slides = slidesFor(item);
  const blocks = (indices || []).map(i => item.blocks[item.type === 'song' ? slides[i].blockIndex : i]).filter(Boolean);
  openPopover(anchor, (pop) => {
    const label = document.createElement('div');
    label.className = 'svc-popover-label';
    label.textContent = indices ? (indices.length > 1 ? `Timer: ${indices.length} slides` : 'Slide timer') : 'Deck timer';
    const row = document.createElement('label');
    row.className = 'svc-timer-row';
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.className = 'svc-delim-input';
    input.value = (indices ? blocks[0]?.sec : item.advanceSec) ?? '';
    input.placeholder = indices && item.advanceSec ? String(item.advanceSec) : 'Off';
    if (indices) input.title = '0 stays until you move on';
    row.append(input, document.createTextNode('sec'));
    const apply = () => {
      refreshAfterSlideEdit(item);
      retimeLive(item);
    };
    input.addEventListener('change', () => {
      const sec = input.value.trim() === '' ? null : Math.max(0, Math.floor(Number(input.value)) || 0);
      for (const target of indices ? blocks : [item]) {
        const key = indices ? 'sec' : 'advanceSec';
        // A slide's 0 means "wait here"; a deck's 0 is simply no timer.
        if (sec == null || (!indices && !sec)) delete target[key];
        else target[key] = sec;
      }
      apply();
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    pop.append(label, row);
    if (!indices) {
      const loop = document.createElement('div');
      loop.className = 'svc-timer-row';
      loop.append(window.KairoUI.toggle(!!item.advanceLoop, 'Loop', (on) => {
        if (on) item.advanceLoop = true;
        else delete item.advanceLoop;
        apply();
      }), document.createTextNode('Loop'));
      pop.appendChild(loop);
    }
    requestAnimationFrame(() => { if (!pop.matches('.svc-submenu')) input.focus(); });
  });
}

// Content-level add menu — reached from the stack view's "+ Add content",
// scoped to whichever playlist is currently open (the folder you're "in").
function openAddContentPopover(anchor) {
  openPopover(anchor, (pop) => {
    pop.classList.add('svc-popover-wide');
    const label = document.createElement('div');
    label.className = 'svc-popover-label';
    label.textContent = 'Add to playlist';
    pop.appendChild(label);

    const row = (kind, text) => {
      const b = document.createElement('button');
      b.className = 'svc-popover-item';
      b.textContent = text;
      b.addEventListener('click', () => {
        closePopover();
        // Songs come from the Song Library now (bundled hymns + the
        // operator's own persistent collection, searchable/foldered) —
        // not a blank verse typed from scratch each time.
        if (kind === 'sermon') openSermonSlidesDialog();
        else if (kind === 'song') showSongsLibrary();
        else if (kind === 'image') { replaceImageTarget = null; document.getElementById('svc-image-file')?.click(); }   // a Replace that was cancelled is over
        else if (MAKERS[kind]) openAddConfirm(MAKERS[kind](), { showDelimiter: false });
      });
      return b;
    };

    const list = document.createElement('div');
    list.className = 'svc-popover-list';
    [['sermon', 'Sermon slides from notes…'], ['song', 'Song…'], ['slides', 'Slides'], ['scripture', 'Scripture'], ['image', 'Image…']]
      .forEach(([k, t]) => list.appendChild(row(k, t)));
    pop.appendChild(list);

    const sep = document.createElement('div');
    sep.className = 'svc-add-menu-sep';
    pop.appendChild(sep);

    const list2 = document.createElement('div');
    list2.className = 'svc-popover-list';
    buildImportRows(list2, 'playlist');
    pop.appendChild(list2);
  });
}

// Shared "Import file…" / "Paste from clipboard" menu rows — the two
// quick-import entry points every add-content menu offers alongside its
// own type-specific options. Used by both openAddContentPopover (Slides,
// destination:'playlist') and openSongImportPopover (Songs tab's own
// "+ Add song", destination:'library') so the two stay wired
// identically rather than drifting into separate implementations — see
// this file's "Import (file / clipboard / paste-textarea fallback)"
// section below for the destination-aware functions these call into.
function buildImportRows(list, destination) {
  const fileRow = document.createElement('button');
  fileRow.className = 'svc-popover-item';
  fileRow.textContent = 'Import…';
  fileRow.addEventListener('click', () => {
    closePopover();
    // The Import window lists every format; fall back to the bare picker.
    if (window.KairoImport) { window.KairoImport.open({ destination }); return; }
    const input = document.getElementById('quick-import-file');
    if (input) { input.dataset.destination = destination; input.click(); }
  });
  list.appendChild(fileRow);

  const clipRow = document.createElement('button');
  clipRow.className = 'svc-popover-item';
  clipRow.textContent = 'Paste from clipboard';
  clipRow.addEventListener('click', () => {
    closePopover();
    quickImportClipboard(destination);
  });
  list.appendChild(clipRow);
}

// The Songs tab's Add song: type one, or bring it in (the Song-Library
// equivalent of Slides' "+ Add content" import rows above).
function openSongImportPopover(anchor) {
  openPopover(anchor, (pop) => {
    const list = document.createElement('div');
    list.className = 'svc-popover-list';
    const typeRow = document.createElement('button');
    typeRow.className = 'svc-popover-item';
    typeRow.textContent = 'New song';
    typeRow.addEventListener('click', () => {
      closePopover();
      openAddConfirm({ id: uid('song'), type: 'song', title: '', blocks: [] }, { destination: 'library', newSong: true });
    });
    list.appendChild(typeRow);
    buildImportRows(list, 'library');
    pop.appendChild(list);
  });
}

// The generator's designs for an existing slides item: the words stay, the look (colours, layout, background) comes
// from one of the designs Kairo makes sermon decks in. `opts.slideIndices` aims it at those slides, else the whole
// deck. Each tile shows the first target slide's own words in that design.
function openDesignPopover(anchor, item, opts = {}) {
  const S = window.KairoSermonSlides;
  if (!S || item.type !== 'slides' || !(item.blocks || []).length) return;
  const idx = Array.isArray(opts.slideIndices) && opts.slideIndices.length ? opts.slideIndices : null;
  const first = idx ? idx[0] : 0;
  const apply = (design) => {
    const keepTheme = item.themeId;
    const blocks = S.restyleSlides(item, design, idx);
    // A deck-wide theme would draw over the new slides; the slides left alone keep it as their own.
    if (keepTheme) blocks.forEach((b, i) => { if (!b.layers || (idx && !idx.includes(i))) { if (!b.themeId) b.themeId = keepTheme; } });
    item.blocks = blocks;
    if (item.sermon && (!idx || idx.length >= blocks.length)) S.setDeckLook(item.sermon, design);
    item.themeId = null;
    delete item.slideThemes;
    saveService(); renderStack(); refreshAfterSlideEdit(item);
    window.KairoItemStyleEditor?.refreshTheme?.(item.id);
    closePopover();
  };
  openPopover(anchor, (pop) => {
    const label = document.createElement('div');
    label.className = 'svc-popover-label';
    label.textContent = idx ? (idx.length === 1 ? 'Design for this slide' : `Design for ${idx.length} slides`) : 'Design for the whole deck';
    pop.appendChild(label);
    const note = document.createElement('div');
    note.className = 'svc-popover-hint';
    note.textContent = 'Your words and notes stay; the look comes from the design.';
    pop.appendChild(note);
    const grid = document.createElement('div');
    grid.className = 'ssp-pop-grid';
    grid.setAttribute('role', 'listbox');
    const sample = { ...item, blocks: [item.blocks[first]] };
    S.DESIGNS.forEach((d) => {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'ssp-pop-item';
      tile.setAttribute('role', 'option');
      const th = document.createElement('span');
      th.className = 'ssp-layout-thumb';
      th.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span');
      name.className = 'ssp-pop-name';
      name.textContent = S.kitById(d.kit).name;
      tile.setAttribute('aria-label', name.textContent);
      tile.append(th, name);
      tile.addEventListener('click', () => apply(d));
      grid.appendChild(tile);
      const [b] = S.restyleSlides(sample, d);
      for (const f of new Set((b.layers || []).map(l => l.font && l.font.family).filter(Boolean))) if (typeof loadGoogleFont === 'function') loadGoogleFont(f);
      requestAnimationFrame(() => paintLookLayers(th, { layers: b.layers }, {}, {}));
    });
    pop.appendChild(grid);
  });
}

// A theme (null: the output's own) for a whole item, or for the slides named: what the picker below and the helper both do.
// Returns linesForTheme's answer when the theme cut the slides to one line each.
function setItemTheme(item, slideIdx, id) {
  let cut = null;
  if (slideIdx && slideIdx.length === slidesFor(item).length && oneLineTheme(id)) slideIdx = null;   // on every slide: the whole song's theme
  if (id && item.themePins && item.themePins[id]) { delete item.themePins[id]; if (!Object.keys(item.themePins).length) delete item.themePins; }
  if (slideIdx) {
    slideIdx.forEach(i => setSlideThemeId(item, i, id));
    saveService(); refreshAfterSlideEdit(item);
  } else {
    // Re-theming a whole deck replaces any slide-by-slide choices.
    if (item.type === 'slides') (item.blocks || []).forEach(b => { delete b.themeId; });
    delete item.slideThemes;
    const lines = linesPerSlideValue(item), same = (item.themeId || null) === (id || null);
    item.themeId = id;
    if (!same) cut = linesForTheme(item, id);   // picked again: a cut made by hand since then stays
    saveService(); renderStack();
    if (linesPerSlideValue(item) !== lines) refreshAfterSlideEdit(item);
  }
  // The slide on the screen takes the new theme now, not at the next send.
  if (liveSlideKey && liveSlideKey.startsWith(`${item.id}:`)) sendSlide(item, Number(liveSlideKey.slice(item.id.length + 1)), { auto: true, source: 'refresh' });
  return cut;
}

// The themes an item and its slides have now, as a way back to them: a theme can change how many slides there are.
function themesNow(item) {
  const was = item.themeId || null, slides = hasSlideThemes(item) ? slidesFor(item).map((_, i) => slideThemeIdOf(item, i)) : [];
  return () => {
    setItemTheme(item, null, was);
    slides.forEach((t, i) => { if (t) setItemTheme(item, [i], t); });
  };
}

// The words typed into a theme's own text boxes (not the ones filled from the slide, the verse or a timer).
const fixedTextOf = (look) => (look.layers || [])
  .filter(x => x.type === 'text' && x.binding === 'custom' && !x.decor && String(x.customText || '').trim() && !/\{\w+\}/.test(x.customText))
  .map(x => String(x.customText).trim());
// Told once a theme is on that lights one line at a time: it changed how the words are cut, and how to go back.
function tellAboutLines(pop, cut, undo) {
  const { el } = window.KairoUI;
  const choice = (text, run) => { const b = el('button', 'svc-popover-item', text); b.type = 'button'; b.addEventListener('click', run); return b; };
  shutFlyout(pop);   // the list the theme was picked from
  pop.replaceChildren(el('div', 'svc-popover-label', 'Now one line per slide'),
    el('div', 'svc-popover-hint', `This theme shows one line at a time, so ${cut.was} slides became ${cut.now}. Another theme puts them back.`),
    choice('OK', () => closePopover()), choice('Undo', undo));
}

// `opts.slideIndices` aims the pick at those slides of a Slides deck (the
// slide's own theme) instead of the whole item.
function openThemePopover(anchor, item, opts = {}) {
  const slideIdx = (hasSlideThemes(item) && Array.isArray(opts.slideIndices) && opts.slideIndices.length) ? opts.slideIndices : null;
  const slideThemes = slideIdx ? slideIdx.map(i => slideThemeIdOf(item, i)) : [];
  const sharedSlideTheme = slideIdx && slideThemes.every(t => t === slideThemes[0]) ? slideThemes[0] : undefined;
  const currentThemeId = slideIdx ? sharedSlideTheme : item.themeId;
  const applyTheme = (id) => setItemTheme(item, slideIdx, id);
  const putBack = themesNow(item);
  const undoTheme = () => { putBack(); finishTheme(); };
  const finishTheme = () => {
    if (activeItemId === item.id) renderFullEdit();
    window.KairoItemStyleEditor?.refreshTheme?.(item.id);
    closePopover();
  };
  // The choice, shown in place of the list: every slide, only the first (the title), or nothing.
  const askAboutFixedText = (pop, look, fixed, targets) => {
    pop.innerHTML = '';
    const label = document.createElement('div');
    label.className = 'svc-popover-label';
    label.textContent = `"${look.name}" has fixed text`;
    pop.appendChild(label);
    const note = document.createElement('div');
    note.className = 'svc-popover-hint';
    note.textContent = `It shows ${fixed.slice(0, 2).map(t => `"${t.length > 24 ? t.slice(0, 24) + '…' : t}"`).join(' and ')} on every slide you apply it to. Put on the whole deck, it would leave that text off.`;
    pop.appendChild(note);
    const choice = (text, run) => {
      const btn = document.createElement('button');
      btn.className = 'svc-popover-item';
      btn.textContent = text;
      btn.addEventListener('click', run);
      pop.appendChild(btn);
    };
    choice(`Only the first slide (slide ${targets[0] + 1})`, () => { setSlideThemeId(item, targets[0], look.id); saveService(); refreshAfterSlideEdit(item); finishTheme(); });
    choice(`All ${targets.length} selected slides anyway`, () => { applyTheme(look.id); finishTheme(); });
    choice('Cancel', () => closePopover());
  };
  openPopover(anchor, (pop) => {
    const label = document.createElement('div');
    label.className = 'svc-popover-label';
    label.textContent = slideIdx ? (slideIdx.length === 1 ? 'Theme for this slide' : `Theme for ${slideIdx.length} slides`) : 'Theme';
    pop.appendChild(label);
    const list = document.createElement('div');
    list.className = 'svc-popover-list';

    const dflt = document.createElement('button');
    dflt.className = 'svc-popover-item' + (!currentThemeId ? ' active' : '');
    dflt.textContent = slideIdx ? 'Same as the deck' : 'Output default';
    dflt.addEventListener('click', () => {
      const cut = applyTheme(null); renderFullEditHeader();
      window.KairoItemStyleEditor?.refreshTheme?.(item.id);
      if (cut) { tellAboutLines(pop, cut, undoTheme); return; }
      closePopover();
    });
    list.appendChild(dflt);
    if (item.type === 'slides' && window.KairoSermonSlides && !pop.matches('.svc-submenu')) {   // the right-click menu has its own Style row
      const design = document.createElement('button');
      design.className = 'svc-popover-item';
      design.textContent = 'Style…';
      design.title = "Kairo's own slide designs, with your words kept";
      design.addEventListener('click', () => openDesignPopover(anchor, item, opts));
      list.appendChild(design);
    }

    // A song or a scripture needs a theme with a place for its words: a countdown or a ticker would show none of them.
    const showsWords = (l) => (l.layers || []).some(x => x && x.binding === 'verse' && x.visible !== false);
    const all = ((typeof looks !== 'undefined' && Array.isArray(looks)) ? looks : [])
      .filter(l => !['song', 'scripture'].includes(item.type) || showsWords(l) || l.id === currentThemeId);
    // Same clustering as Theme Studio's own list (Bible/Lyrics/Slides,
    // plus any imported .protheme bundle) — this used to list every theme
    // as unrelated flat rows with no preview, which read as a completely
    // different (and unhelpfully longer) picker than the one in Theme
    // Studio for the exact same set of themes.
    const buildRow = (l) => {
      const b = document.createElement('button');
      b.className = 'svc-popover-item has-thumb' + (currentThemeId === l.id ? ' active' : '');
      const thumb = document.createElement('div');
      thumb.className = 'ts-theme-thumb';
      paintLookThumbnail(thumb, l);
      const label = document.createElement('span');
      label.textContent = l.name;
      b.appendChild(thumb);
      b.appendChild(label);
      b.addEventListener('click', () => {
        // A theme on a whole deck restyles it and leaves the theme's typed text off (deckLevelLook). On several chosen
        // slides each takes the whole design, typed text included: ask first (owner, 26 Nov 2026).
        const fixed = fixedTextOf(l);
        if (fixed.length && slideIdx && slideIdx.length > 1) { askAboutFixedText(pop, l, fixed, slideIdx); return; }
        const cut = applyTheme(l.id);
        if (activeItemId === item.id) renderFullEdit();
        window.KairoItemStyleEditor?.refreshTheme?.(item.id);
        if (cut) { tellAboutLines(pop, cut, undoTheme); return; }
        // Any theme with a verse_translated layer (not just the one
        // built-in preset whose id literally is 'multi-language' — a
        // custom theme, or "Lyrics — Bilingual", needs this exactly as
        // much) needs a target language before it's actually showing
        // anything on the right panel — keep the popover open and show
        // the picker instead of closing on a half-finished choice.
        if (themeNeedsTranslation(l)) {
          const beside = pop.matches('.svc-submenu') && pop.isConnected;
          if (beside) { shutFlyout(pop); besideMenu(() => openThemePopover(anchor, item, opts))(pop); return; }
          // renderStack() may just have replaced this card, and then the
          // original `anchor` (that card's theme button) is a detached
          // node — getBoundingClientRect() on it returns an all-zero rect,
          // which pinned the reopened popover to the top-left corner
          // instead of back under the button. Re-find the fresh one.
          const freshAnchor = document.querySelector(`.svc-card[data-id="${CSS.escape(item.id)}"] .svc-card-actions-btn`);
          openThemePopover(freshAnchor && freshAnchor.isConnected ? freshAnchor : anchor, item, opts);
        } else closePopover();
      });
      return b;
    };
    list.appendChild(buildThemeTree(all, buildRow, currentThemeId, { sections: themeSectionsFor(item) }));
    pop.appendChild(list);

    // Use themeForItem (not a raw id lookup against `all`) so this also
    // shows for an item left on "Output default" when that default
    // itself happens to need a translation — matching how sendSlide/
    // getTranslatedText resolve the theme for real, not just an explicit
    // per-item override.
    if (themeNeedsTranslation(themeForItem(item))) {
      const langLabel = document.createElement('div');
      langLabel.className = 'svc-popover-label';
      langLabel.style.marginTop = '8px';
      langLabel.textContent = 'Translate to';
      pop.appendChild(langLabel);
      const langList = document.createElement('div');
      langList.className = 'svc-popover-list';
      // Point-of-use upsell slot: only occupied (and only holds the
      // popover open past the pick) when the chosen language isn't
      // installed yet — an installed pick still closes immediately,
      // matching the pre-existing one-click behavior.
      const upsellSlot = document.createElement('div');
      upsellSlot.style.marginTop = '8px';
      const showUpsell = (code) => {
        if (installedMtLangs && installedMtLangs.has(code)) { upsellSlot.innerHTML = ''; return; }
        if (typeof renderInlineTranslateUpsell === 'function') renderInlineTranslateUpsell(upsellSlot, code);
      };
      TRANSLATE_LANGUAGES.forEach(({ code, name }) => {
        const b = document.createElement('button');
        b.className = 'svc-popover-item' + (item.translateTo === code ? ' active' : '');
        b.textContent = name;
        b.addEventListener('click', () => {
          item.translateTo = code; saveService(); renderStack();
          if (activeItemId === item.id) renderFullEdit();
          langList.querySelectorAll('.svc-popover-item').forEach(x => x.classList.remove('active'));
          b.classList.add('active');
          if (installedMtLangs && installedMtLangs.has(code)) closePopover();
          else showUpsell(code);
        });
        langList.appendChild(b);
      });
      pop.appendChild(langList);
      pop.appendChild(upsellSlot);
      if (item.translateTo) showUpsell(item.translateTo);
    }
  });
}

// ── Bible tab theme picker ──────────────────────────────────────────────
// Auto-detected and manually-searched scripture carry no per-item theme —
// they've always rendered with whichever theme is assigned to the primary
// output in Settings (outputThemeMap/applyOutputThemes, defined in app.js).
// This just surfaces that same assignment as a one-click shortcut right
// next to the search bar, instead of it only being reachable from Settings.
function openBibleThemePopover(anchor) {
  openPopover(anchor, (pop) => {
    const label = document.createElement('div');
    label.className = 'svc-popover-label';
    label.textContent = 'Theme for auto-detect & search';
    pop.appendChild(label);

    const all = (typeof looks !== 'undefined' && Array.isArray(looks)) ? looks : [];
    const primaryKey = (typeof PRIMARY_DISPLAY !== 'undefined') ? PRIMARY_DISPLAY : 'display-1';
    const map = (typeof outputThemeMap === 'function') ? outputThemeMap() : {};
    const current = map[primaryKey];

    const list = document.createElement('div');
    list.className = 'svc-popover-list';
    // Same clustering + thumbnails as the per-item theme popover above —
    // see its own comment for why.
    const buildRow = (l) => {
      const b = document.createElement('button');
      b.className = 'svc-popover-item has-thumb' + (l.id === current ? ' active' : '');
      const thumb = document.createElement('div');
      thumb.className = 'ts-theme-thumb';
      paintLookThumbnail(thumb, l);
      const lbl = document.createElement('span');
      lbl.textContent = l.name;
      b.appendChild(thumb);
      b.appendChild(lbl);
      b.addEventListener('click', () => {
        if (typeof pickOutputTheme === 'function') pickOutputTheme(primaryKey, l.id);
        // Multi-Language needs a target language before the right panel
        // shows anything — keep the popover open and show the picker
        // instead of closing on a half-finished choice (same pattern as
        // the per-item theme popover above).
        if (l.id === 'multi-language') openBibleThemePopover(anchor);
        else closePopover();
      });
      return b;
    };
    list.appendChild(buildThemeTree(all, buildRow, current, { sections: ['grp-bible'] }));
    pop.appendChild(list);

    if (current === 'multi-language') {
      const langLabel = document.createElement('div');
      langLabel.className = 'svc-popover-label';
      langLabel.style.marginTop = '8px';
      langLabel.textContent = 'Translate to';
      pop.appendChild(langLabel);
      const langList = document.createElement('div');
      langList.className = 'svc-popover-list';
      const upsellSlot = document.createElement('div');
      upsellSlot.style.marginTop = '8px';
      const showUpsell = (code) => {
        if (installedMtLangs && installedMtLangs.has(code)) { upsellSlot.innerHTML = ''; return; }
        if (typeof renderInlineTranslateUpsell === 'function') renderInlineTranslateUpsell(upsellSlot, code);
      };
      TRANSLATE_LANGUAGES.forEach(({ code, name }) => {
        const b = document.createElement('button');
        b.className = 'svc-popover-item' + ((typeof settings !== 'undefined' && settings.bibleTranslateTo === code) ? ' active' : '');
        b.textContent = name;
        b.addEventListener('click', () => {
          if (typeof settings !== 'undefined') {
            settings.bibleTranslateTo = code;
            if (typeof saveSettingsPatch === 'function') saveSettingsPatch({ bibleTranslateTo: code });
          }
          langList.querySelectorAll('.svc-popover-item').forEach(x => x.classList.remove('active'));
          b.classList.add('active');
          if (installedMtLangs && installedMtLangs.has(code)) closePopover();
          else showUpsell(code);
        });
        langList.appendChild(b);
      });
      pop.appendChild(langList);
      pop.appendChild(upsellSlot);
      if (typeof settings !== 'undefined' && settings.bibleTranslateTo) showUpsell(settings.bibleTranslateTo);
    }
  });
}
