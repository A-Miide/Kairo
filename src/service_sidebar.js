'use strict';

// ── Playlist switcher ────────────────────────────────────────────────────
// Rebuilds the button's contents rather than just updating a span's text, so
// it can restore itself after startRenamingSwitcher() swaps in an <input>.
function renderPlaylistSwitcher() {
  const btn = document.getElementById('playlist-switcher');
  if (!btn) return;
  btn.innerHTML =
    `<span id="playlist-switcher-name">${escapeHtml(service?.name || 'Playlist')}</span>`;
  renderPlaylistsBlock();
}

// Windows-Explorer-style "New Folder": the playlist is created nameless and
// immediately editable, rather than making the operator open a dialog to
// name it before they can see it.
function startRenamingSwitcher() {
  // On its row in the Playlists block, where its name is read; on the header below when the row is not in view.
  const list = document.getElementById('ls-playlists-list'), row = list?.querySelector('.svc-playlist-row.active .svc-popover-item');
  const btn = row && row.getBoundingClientRect().height && row.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 1 ? row : document.getElementById('playlist-switcher');
  if (!btn || !service || document.querySelector('.svc-playlist-rename-input')) return;
  const id = activePlaylistId;
  // Over the button, not inside it: a field inside a <button> can't be typed in on every webview.
  const r = btn.getBoundingClientRect();
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'svc-playlist-rename-input' + (btn === row ? ' on-row' : '');
  input.value = service.name;
  input.spellcheck = false;
  input.setAttribute('aria-label', 'Playlist name');
  Object.assign(input.style, { position: 'fixed', left: r.left + 'px', top: r.top + 'px', width: Math.max(160, r.width) + 'px', zIndex: 10001, ...(btn === row && { height: r.height + 'px' }) });
  document.body.appendChild(input);
  input.focus();
  input.select();

  let settled = false;
  const born = Date.now();
  // Commit directly rather than depending solely on the native 'blur' event
  // to trigger it — Enter calls this directly; blur is the fallback for
  // clicking away. `settled` makes either path idempotent.
  const commit = () => {
    if (settled) return;
    settled = true;
    const val = input.value.trim();
    input.remove();
    // renamePlaylist() only re-renders on success; an empty or unchanged name needs its own redraw.
    if (val && val !== service?.name) renamePlaylist(id, val);
    else renderPlaylistSwitcher();
  };

  input.addEventListener('click', (e) => e.stopPropagation());
  // Opening the list this playlist belongs to redraws the page and takes focus once: take it back.
  input.addEventListener('blur', () => { if (Date.now() - born < 300 && !settled) input.focus(); else commit(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    else if (e.key === 'Escape') { e.preventDefault(); settled = true; input.remove(); renderPlaylistSwitcher(); }
  });
}

// A file from the computer (not an item dragged inside Kairo) can be dropped on a playlist to import it there.
function takesFiles(e) { return !dragItemId && !!e.dataTransfer?.types?.includes('Files'); }

// The item just added, briefly marked where it landed: in the open playlist, or on its playlist's name. Nothing moves.
function markAdded(playlist, item) {
  const el = playlist.id === activePlaylistId
    ? document.querySelector(`#svc-items-list .svc-item[data-id="${CSS.escape(item.id)}"]`)
    : document.querySelector(`#ls-playlists-list .svc-playlist-row[data-playlist-id="${CSS.escape(playlist.id)}"]`);
  if (!el) return;
  el.classList.remove('svc-just-added'); void el.offsetWidth; el.classList.add('svc-just-added');
  setTimeout(() => el.classList.remove('svc-just-added'), 2600);
}

// Deleting a playlist always asks first, saying what goes with it; the right-click menu and Edit → Delete Playlist both come here.
function askDeletePlaylist(p, anchor, redraw = () => {}) {
  const files = binFilesOnlyIn(p.id).length;
  const items = (p.items || []).length;
  confirmDeletePopover(anchor, `Delete "${p.name}"? Its ${items} ${items === 1 ? 'item' : 'items'} will be removed. This can't be undone.`, ({ checked }) => {
    deletePlaylist(p.id, { deleteFiles: checked });
    redraw();
  }, files ? { checkLabel: `Also delete its ${files} ${files === 1 ? 'file' : 'files'} from the Media Bin` } : {});
}
// Edit → Delete Playlist: the open playlist (the Default one stays), asked about next to its name.
function askDeleteActivePlaylist() {
  if (!service || service.isDefault) return;
  askDeletePlaylist(service, document.getElementById('playlist-switcher') || document.body);
}

// One playlist's row: open it, drop a dragged item on it, rename or delete it. `done` runs after a
// choice (the popover closes; the block just redraws); `redraw` after a delete.
function playlistRow(p, { done = () => {}, redraw = () => {}, menu = false } = {}) {
  const row = document.createElement('div');
  row.className = 'svc-playlist-row' + (p.id === activePlaylistId ? ' active' : '');
  row.dataset.playlistId = p.id;

  const btn = document.createElement('button');
  btn.className = 'svc-popover-item';
  btn.textContent = p.name + (p.isDefault ? ' 📌' : '');
  if (!p.isDefault) btn.title = 'Double-click to rename';
  // A double click is read from the second click: the first one redraws the list, so the row it began on is gone by then.
  btn.addEventListener('click', (e) => { if (e.detail === 2 && !p.isDefault) { rename(); return; } switchPlaylist(p.id); done(); });

  // Cross-playlist drag target: dragItemId is set by the sidebar/stack item drag handlers. Dropping onto
  // Default from another playlist is not allowed (moveItemToPlaylist), so no highlight there.
  btn.addEventListener('dragover', (e) => {
    if (takesFiles(e)) { e.preventDefault(); btn.classList.add('svc-drop-target'); return; }
    if (!dragItemId) return;
    const source = playlists.find(pl => pl.items.some(i => i.id === dragItemId));
    if (!source || source.id === p.id) return;
    if (p.isDefault && !source.isDefault) return;
    e.preventDefault();
    btn.classList.add('svc-drop-target');
  });
  btn.addEventListener('dragleave', () => btn.classList.remove('svc-drop-target'));
  btn.addEventListener('drop', (e) => {
    e.preventDefault();
    btn.classList.remove('svc-drop-target');
    if (takesFiles(e)) { window.KairoImport?.importFiles(e.dataTransfer.files, { playlistId: p.id }); done(); return; }
    if (dragItemId) moveItemToPlaylist(dragItemId, p.id);
    done();
  });

  row.appendChild(btn);
  const rename = () => { switchPlaylist(p.id); done(); startRenamingSwitcher(); };
  const remove = (anchor) => askDeletePlaylist(p, anchor, redraw);
  // The Playlists block: just names. Everything else is in the ⋯ on the row and on right-click: one menu.
  if (menu) {
    const act = (id) => {
      if (id === 'rename') rename();
      else if (id === 'duplicate') duplicatePlaylist(p.id);
      else if (id === 'delete') remove(row);
      else if (id.startsWith('export:')) exportPlaylist(p, id.slice(7));
      else downloadSession(id);   // Recap, Transcript, Verses: the same downloads as File → Export
    };
    const entry = (m) => ({ label: m.label, danger: m.danger, disabled: m.disabled, ...(m.submenu ? { submenu: m.submenu.map(entry) } : { onClick: () => act(m.id) }) });
    const open = (x, y) => openContextMenu(x, y, window.KairoServiceLogic.playlistMenuPlan(p).map(group => group.map(entry)));
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); open(e.clientX, e.clientY); });
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'svc-playlist-row-more';
    more.title = 'Playlist options';
    more.setAttribute('aria-label', `${p.name} options`);
    more.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>';
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      const r = more.getBoundingClientRect();
      open(r.right, r.bottom + 2);
    });
    row.appendChild(more);
    return row;
  }
  if (!p.isDefault) {
    const edit = document.createElement('button');
    edit.className = 'svc-playlist-row-del svc-playlist-row-edit';
    edit.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>`;
    edit.title = 'Rename playlist';
    edit.setAttribute('aria-label', `Rename ${p.name}`);
    edit.addEventListener('click', (e) => { e.stopPropagation(); rename(); });
    row.appendChild(edit);
    const del = document.createElement('button');
    del.className = 'svc-playlist-row-del';
    del.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;
    del.title = 'Delete playlist';
    del.setAttribute('aria-label', `Delete ${p.name}`);
    del.addEventListener('click', (e) => { e.stopPropagation(); remove(del); });
    row.appendChild(del);
  }
  return row;
}

// The Playlists block at the top of the left column: every playlist, the open one marked.
function renderPlaylistsBlock() {
  const host = document.getElementById('ls-playlists-list');
  if (!host) return;
  if (!playlists.length) {
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'modal-btn primary ls-playlists-empty-add';
    add.textContent = '+ New playlist';
    // The same New button as the Playlists header: it creates the playlist and opens it ready for a name.
    add.addEventListener('click', () => document.getElementById('svc-add-menu-btn')?.click());
    host.replaceChildren(Object.assign(document.createElement('p'), { className: 'ls-playlists-empty', textContent: 'No playlists yet' }), add);
    return;
  }
  const scrolled = host.scrollTop;
  host.replaceChildren(...playlists.map(p => playlistRow(p, { redraw: renderPlaylistsBlock, menu: true })));
  host.scrollTop = scrolled;
  // Scroll the list itself: scrollIntoView can move the whole page in WebKit (see focusInStack).
  const on = host.querySelector('.svc-playlist-row.active');
  if (on && (on.offsetTop < host.scrollTop || on.offsetTop + on.offsetHeight > host.scrollTop + host.clientHeight)) {
    host.scrollTop = on.offsetTop - 4;
  }
}

function openPlaylistSwitcherPopover(anchor) {
  openPopover(anchor, (pop) => {
    pop.classList.add('svc-popover-wide');
    const label = document.createElement('div');
    label.className = 'svc-popover-label';
    label.textContent = 'Playlists';
    pop.appendChild(label);

    const list = document.createElement('div');
    list.className = 'svc-popover-list';
    playlists.forEach(p => list.appendChild(playlistRow(p, { done: closePopover, redraw: () => openPlaylistSwitcherPopover(anchor) })));
    pop.appendChild(list);

    const addRow = document.createElement('button');
    addRow.className = 'svc-popover-item svc-popover-add';
    addRow.textContent = '+ New playlist';
    addRow.addEventListener('click', () => {
      const p = createPlaylist('New Playlist ' + (playlists.length + 1));
      switchPlaylist(p.id);
      closePopover();
    });
    pop.appendChild(addRow);
  });
}

// ── Sidebar list (drag to reorder; click expands in the stack) ──────────
let dragItemId = null;

function renderSidebar() {
  const host = document.getElementById('svc-items-list');
  const section = document.querySelector('.ls-playlist-section');
  if (!host) return;
  const scrolled = host.dataset.playlist === activePlaylistId ? host.scrollTop : 0;   // the same playlist redrawn stays where it was
  host.dataset.playlist = activePlaylistId || '';
  host.innerHTML = '';
  // The playlists and the open one's name are redrawn with its files, so no path that changes the
  // playlists (the saved copy loading from disk, a merge, a move) can leave them behind.
  renderPlaylistSwitcher();
  // Quick edit's title is the item's name here in the playlist, so a rename shows there at once.
  renderFullEditHeader();

  // Nothing to nest content INSIDE yet — the flow is create the folder
  // first, then add songs/slides/scripture into it. Hide the switcher and
  // add-menu (there's nothing to switch between or add to) and show a
  // single "create a playlist" prompt instead.
  if (!service) {
    section?.classList.add('no-playlist');
    const wrap = document.createElement('div');
    wrap.className = 'svc-create-first';
    wrap.innerHTML = '<p>Create a playlist to start adding songs, slides and scripture.</p>';
    const input = document.createElement('input');
    input.type = 'text'; input.className = 'setting-input';
    input.placeholder = 'e.g. Sunday Service';
    const btn = document.createElement('button');
    btn.className = 'modal-btn primary';
    btn.style.cssText = 'width:100%;justify-content:center;margin-top:8px;';
    btn.textContent = '+ Create playlist';
    const doCreate = () => {
      const p = createPlaylist(input.value.trim() || todayName());
      switchPlaylist(p.id);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doCreate(); } });
    btn.addEventListener('click', doCreate);
    wrap.appendChild(input); wrap.appendChild(btn);
    host.appendChild(wrap);
    return;
  }
  section?.classList.remove('no-playlist');

  if (!service.items.length) {
    host.innerHTML = '<div class="svc-empty-sm">Nothing planned.</div>';
    const add = document.createElement('button');
    add.type = 'button';
    // The same button as the Playlists panel's New: icon, label, its size.
    add.className = 'ls-icon-btn ls-icon-btn-labeled svc-empty-add';
    add.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg><span>Add content</span>';
    add.addEventListener('click', (e) => {
      e.stopPropagation();   // the menu it opens would close again on this same click
      document.getElementById('slides-btn')?.click();
      document.getElementById('svc-add-section-btn')?.click();
    });
    host.appendChild(add);
    return;
  }

  service.items.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = 'svc-item' + (item.id === activeItemId ? ' active' : '') + (selectedItemIds.has(item.id) ? ' selected' : '');
    row.dataset.id = item.id;
    // Confirmed by isolation test: native HTML5 drag-and-drop was the
    // top-bar-disappearing bug's trigger — entering/exiting a native OS
    // drag session (WebKit/macOS) left the unrelated .top-bar layer stale,
    // even when the drag was never actually completed. `draggable` used to
    // be permanently true on the whole row, so any ordinary click with a
    // hair of mouse/trackpad drift could silently start a real drag
    // session. Now it's only switched on for the duration of a press on
    // the number badge (the de facto handle below), same fix as the stack
    // card's grip.
    row.draggable = false;

    const n = document.createElement('span');
    n.className = 'svc-item-num';
    n.textContent = idx + 1;
    n.title = 'Drag to reorder';
    n.addEventListener('mousedown', () => { row.draggable = true; });
    row.addEventListener('mouseup', () => { row.draggable = false; });

    const body = document.createElement('div');
    body.className = 'svc-item-body';
    const count = slidesFor(item).length;

    // The sidebar row is the one place an item gets renamed — double-click
    // the title, same gesture as the playlist switcher. The stack view's
    // accordion card and the Slides tab's library card both show this same
    // title read-only, no rename affordance of their own.
    const title = document.createElement('div');
    title.className = 'svc-item-title';
    title.textContent = item.title || '(untitled)';
    title.title = 'Double-click to rename';
    // No click guard — clicking the title is just clicking the row (opens
    // the item), same as clicking anywhere else in it. This was
    // swallowing the row's own click entirely: a stray leftover from
    // before renaming moved here, protecting a bubble path that
    // sectionCard's title doesn't need to guard against either.
    title.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      startRenamingItemTitle(title, item, () => { renderStack(); renderSidebar(); });
    });

    const sub = document.createElement('div');
    sub.className = 'svc-item-sub';
    sub.textContent = `${typeLabel(item)} · ${count} slide${count === 1 ? '' : 's'}`;

    body.appendChild(title);
    body.appendChild(sub);
    // Lit while the deck still has the look from before its theme was edited.
    let upd = null;
    if (onOlderTheme(item)) {
      upd = document.createElement('button');
      upd.className = 'svc-theme-older';
      upd.innerHTML = THEME_ICON;   // app_outputs.js
      upd.title = 'Its theme was edited. Click to use the new look.';
      upd.setAttribute('aria-label', `Use the new look of the theme for ${item.title || 'this item'}`);
      upd.addEventListener('click', (e) => { e.stopPropagation(); updateToCurrentTheme(item); });
    }

    const del = document.createElement('button');
    del.className = 'svc-item-del';
    del.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`;
    del.title = 'Remove';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      confirmDeletePopover(del, `Remove "${item.title || '(untitled)'}" from this playlist?`, (o) => removeItem(item.id, o), { offerDefault: !!defaultCopyId(item.id) });
    });

    row.append(n, body, ...(upd ? [upd] : []), del);
    row.addEventListener('click', (e) => {
      // Cmd/Ctrl+Click toggles this row in/out of the selection (standard
      // multi-select gesture) without opening it — same as Finder/Explorer.
      if (e.metaKey || e.ctrlKey) {
        if (selectedItemIds.has(item.id)) selectedItemIds.delete(item.id);
        else selectedItemIds.add(item.id);
        lastClickedItemId = item.id;
        renderSidebar();
        return;
      }
      // Shift+Click selects the contiguous range from the last click to
      // here, again without opening anything.
      if (e.shiftKey && lastClickedItemId) {
        const ids = service.items.map(i => i.id);
        const a = ids.indexOf(lastClickedItemId), b = ids.indexOf(item.id);
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a < b ? [a, b] : [b, a];
          selectedItemIds = new Set(ids.slice(lo, hi + 1));
          renderSidebar();
          return;
        }
      }
      // A plain click always narrows back to one, same as everywhere else
      // multi-select coexists with a normal click in this app.
      const hadSelection = selectedItemIds.size > 0;
      selectedItemIds.clear();
      lastClickedItemId = item.id;
      focusInStack(item.id);
      if (hadSelection) renderSidebar();
    });
    row.addEventListener('contextmenu', (e) => {
      if (e.target.closest('input,button')) return;
      e.preventDefault();
      openItemContextMenu(e.clientX, e.clientY, item, title, row);
    });

    row.addEventListener('dragstart', (e) => {
      if (e.target.closest('input,button,textarea')) { e.preventDefault(); return; }
      dragItemId = item.id;
      row.classList.add('svc-item-dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', item.id); } catch {}
    });
    row.addEventListener('dragend', () => {
      dragItemId = null;
      document.querySelectorAll('.svc-item').forEach(r => {
        r.classList.remove('svc-item-dragging', 'svc-drop-before', 'svc-drop-after');
        r.draggable = false;
      });
    });
    row.addEventListener('dragover', (e) => {
      if (!dragItemId || dragItemId === item.id) return;
      e.preventDefault();
      const r = row.getBoundingClientRect();
      const after = (e.clientY - r.top) > r.height / 2;
      row.classList.toggle('svc-drop-after', after);
      row.classList.toggle('svc-drop-before', !after);
    });
    row.addEventListener('dragleave', () =>
      row.classList.remove('svc-drop-before', 'svc-drop-after'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      const after = row.classList.contains('svc-drop-after');
      row.classList.remove('svc-drop-before', 'svc-drop-after');
      moveItem(dragItemId, item.id, after);
    });

    host.appendChild(row);
  });
  host.scrollTop = scrolled;
}

function moveItem(fromId, toId, after) {
  if (!fromId || fromId === toId) return;
  const from = service.items.findIndex(i => i.id === fromId);
  if (from < 0) return;
  const [moved] = service.items.splice(from, 1);
  let to = service.items.findIndex(i => i.id === toId);
  if (to < 0) to = service.items.length - 1;
  service.items.splice(after ? to + 1 : to, 0, moved);
  saveService(); renderSidebar(); renderStack();
}

// Deleting from Default cascades — every linked copy elsewhere (items
// whose libraryId points at this id) is removed too, since Default is the
// canonical/permanent record. Deleting from any other playlist only
// removes the local copy; Default's (and every other playlist's) copy is
// untouched unless the operator ticks "Also delete from Default" (owner,
// 24 Nov 2026), which takes Default's copy (its libraryId) too.
// removeItem always operates on the currently active playlist (every call
// site acts on whatever's currently open), so `service.isDefault` decides
// which behavior applies.
function removeItem(id, opts) { removeItems([id], opts); }

// Removed together, undone together (⌘Z, or Undo delete in the right-click menus).
function removeItems(ids, { alsoDefault = false } = {}) {
  const dflt = playlists.find(p => p.isDefault);
  const copies = new Set(alsoDefault && !service.isDefault ? ids.map(defaultCopyId).filter(Boolean) : []);
  const restore = window.KairoServiceLogic.takeItems(playlists, (p, i) =>
    (p.id === service.id && ids.includes(i.id))
    || (service.isDefault && p.id !== service.id && ids.includes(i.libraryId))
    || (p === dflt && copies.has(i.id)));
  if (!restore) return;
  const here = (id) => service.items.some(i => i.id === id);
  [...expanded].forEach(id => { if (ids.includes(id)) expanded.delete(id); });
  if (activeItemId && !here(activeItemId)) activeItemId = null;
  if (liveSlideKey && ids.some(id => liveSlideKey.startsWith(id + ':'))) { liveSlideKey = null; window.dispatchEvent(new Event('kairo-live-changed')); }
  recordRemoval(restore);
  // saveService stops a follower tracking any item removed here (syncFollowerToPlaylists): it would
  // otherwise keep sending slides of a deleted item to the screen.
  saveService(); renderSidebar(); renderStack();
}

// The id of Default's copy of an item in the open playlist, when it has one still there.
function defaultCopyId(id) {
  if (service.isDefault) return null;
  const libraryId = service.items.find(i => i.id === id)?.libraryId;
  const dflt = playlists.find(p => p.isDefault);
  return libraryId && dflt && dflt.items.some(i => i.id === libraryId) ? libraryId : null;
}

// Shared by cross-playlist drag (see openPlaylistSwitcherPopover) and the
// "Move to Playlist" context-menu action. Default's contents must always
// stay complete, so moving OUT of Default copies rather than removing;
// moving INTO Default isn't a legal destination (Default is populated only
// by the import pipeline — see archiveImportToDefault); moving between two
// ordinary playlists is a true move.
// A copy of the item at the end of another playlist; it stays where it is. A copy taken from Default stays linked to it
// (libraryId), as a move out of Default does; a copy of a linked item keeps the same link. Default only collects imports.
function copyItemToPlaylist(itemId, destPlaylistId) {
  const source = playlists.find(p => p.items.some(i => i.id === itemId));
  const dest = playlists.find(p => p.id === destPlaylistId);
  if (!source || !dest || source.id === dest.id || dest.isDefault) return false;
  const item = source.items.find(i => i.id === itemId);
  const copy = JSON.parse(JSON.stringify(item));
  copy.id = uid(item.type);
  if (source.isDefault) copy.libraryId = item.id;
  dest.items.push(copy);
  saveService(); renderSidebar(); renderPlaylistSwitcher();
  if (typeof toast === 'function') toast(`Added to ${dest.name}`);
  return true;
}

function moveItemToPlaylist(itemId, destPlaylistId) {
  const source = playlists.find(p => p.items.some(i => i.id === itemId));
  const dest = playlists.find(p => p.id === destPlaylistId);
  if (!source || !dest || source.id === dest.id) return false;
  const item = source.items.find(i => i.id === itemId);

  if (source.isDefault) {
    const clone = JSON.parse(JSON.stringify(item));
    clone.id = uid(item.type);
    clone.libraryId = item.id;
    dest.items.push(clone);
  } else if (dest.isDefault) {
    if (typeof toast === 'function') toast("Default collects imports automatically — items can't be moved here.", 'error');
    return false;
  } else {
    source.items.splice(source.items.indexOf(item), 1);
    dest.items.push(item);
  }
  if (source.id === service?.id) {
    if (activeItemId === itemId) activeItemId = null;
    expanded.delete(itemId);
  }
  if (liveSlideKey && liveSlideKey.startsWith(itemId + ':') && !source.isDefault) { liveSlideKey = null; window.dispatchEvent(new Event('kairo-live-changed')); }
  saveService(); renderSidebar(); renderStack(); renderPlaylistSwitcher();
  return true;
}

// The open playlist takes files from the computer too: they import into it.
(function () {
  const list = document.getElementById('svc-items-list');
  if (!list) return;
  list.addEventListener('dragover', (e) => { if (takesFiles(e)) { e.preventDefault(); list.classList.add('svc-drop-target'); } });
  list.addEventListener('dragleave', (e) => { if (!list.contains(e.relatedTarget)) list.classList.remove('svc-drop-target'); });
  list.addEventListener('drop', (e) => {
    list.classList.remove('svc-drop-target');
    if (!takesFiles(e)) return;
    e.preventDefault();
    window.KairoImport?.importFiles(e.dataTransfer.files, { playlistId: activePlaylistId });
  });
})();
