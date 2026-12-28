// The canvas is the artboard: its size, nothing else (owner, 2026-10-19). Its colour, gradient or
// picture is a full-size shape layer named Background just above it (role 'backdrop'), which can be moved,
// hidden or deleted like any shape; the canvas itself paints nothing ('none'), or is see-through for keying
// ('transparent'). The renderers still draw an older canvas fill (a deck pinned to an earlier theme version).
function splitCanvasFill(look) {
  const layers = look && Array.isArray(look.layers) ? look.layers : null;
  if (!layers) return false;
  const i = layers.findIndex(l => l && l.type === 'background' && !l.pos);
  if (i < 0) return false;
  const canvas = layers[i];
  if (canvas.fill === 'none' || canvas.fill === 'transparent') return false;
  const { id, type, name, visible, pos, role, ...fill } = canvas;
  let back = layers.find(l => l && l.role === 'backdrop');
  if (back) Object.assign(back, fill);
  else {
    const W = window.KAIRO_DESIGN_W || 1920, H = window.KAIRO_DESIGN_H || 1080;
    // The Background takes the canvas's id, so a slide's own background override (kept by layer id) still lands on it.
    back = { ...fill, id: canvas.id, type: 'background', name: 'Background', role: 'backdrop', visible: true, radius: 0, pos: { x: 0, y: 0, w: W, h: H } };
    layers.splice(i + 1, 0, back);
    canvas.id = layers.some(l => l !== canvas && l.id === 'canvas') ? 'canvas-' + Date.now() : 'canvas';
  }
  for (const k of Object.keys(fill)) delete canvas[k];
  canvas.name = 'Canvas'; canvas.visible = true; canvas.fill = 'none';
  return true;
}
{
  let split = false;
  looks.forEach(l => { if (splitCanvasFill(l)) split = true; });
  if (split) { try { localStorage.setItem(LOOKS_KEY, JSON.stringify(looks)); } catch {} }
}
let activeLook  = looks[0];
let activeLayer = null; // currently selected (primary) layer object

// The in-progress inline text edit (beginInlineTextEdit), if any — `null`
// otherwise. CONFIRMED root cause of edits not saving: every mousedown
// handler that starts a new selection/drag (tsDecorateLayerEl, tsBeginDrag)
// calls e.preventDefault(), which — per spec — suppresses the browser's
// OWN default "move focus, blur whatever was focused" behavior on
// mousedown. That meant clicking a DIFFERENT layer (or empty canvas) while
// editing never fired 'blur' on the field being edited at all, so the
// commit handler attached to it never ran — the edit just vanished the
// instant the canvas re-rendered out from under it. Tracking the active
// edit here lets every one of those entry points force it to commit
// itself FIRST, instead of relying on a blur event that preventDefault
// was quietly cancelling.
let tsActiveEdit = null; // { layerId, commit }
function tsCommitActiveEdit(exceptLayerId) {
  if (tsActiveEdit && tsActiveEdit.layerId !== exceptLayerId) tsActiveEdit.commit();
}

// Themes imported from one multi-slide bundle (a .protheme file's several
// named theme-slides — HYMN 1, NOTES, CALL TO WORSHIP, etc.) share a
// groupId/groupName rather than becoming unrelated flat entries in the same
// list as every built-in/custom theme. Deliberately NOT a nested container
// object (Theme { slides: [...] }) — each slide stays a normal, independent
// look, so output assignment (outputThemeMap), Full-scale edit's theme
// picker, saveLooks, import/export — none of that needs to know groups
// exist at all. Only the browsing list groups them visually. Session-only;
// resets to "all expanded" on reload, same as the output cards' own
// collapse state elsewhere in this file.
let collapsedThemeGroups = new Set();

// Select-all/copy/paste for layers (Cmd/Ctrl+A/C/V while Theme Studio has
// focus, mirroring the same gesture on native files/text) — lets an operator
// pull layers from one theme into another instead of only ever duplicating
// the whole theme. Also the general multi-selection set — Shift/Cmd/Ctrl+
// click a layer on the canvas (tsToggleMultiSelect) toggles it in here too,
// alongside Select-All's "everything" and the Layers-list row click's own
// handling — one shared set for all three entry points, read by Copy/
// Paste/Delete (whole selection), the canvas highlight + group-drag +
// Align toolbar (tsSelectedLayers/tsAlignSelection), and arrow-key nudging.
// activeLayer is still the single "primary" the props panel edits; a plain
// click always narrows back down to just that one.
let multiSelectedLayerIds = new Set();
let layerClipboard = [];
// How the lyrics move (Stacked, Slide in…), how fast, and the second colour belong to the theme, not to a layer: a
// lyrics layer copied to another theme took its font and place but not its motion. They travel with it now.
let layerClipboardReveal = null;
// One layer's look (Copy style / Paste style, ⌥⌘C / ⌥⌘V): put on another layer, which keeps its own words and place.
let styleClipboard = null;
const REVEAL_KEYS = ['textAnimation', 'textAnimationSpeed', 'textHighlightColor', 'textAnimationIntensity'];
const STYLE_SKIP = new Set(['id', 'name', 'type', 'binding', 'customText', 'pos', 'visible', 'locked', 'rotation']);
function revealOf(look) {
  if (!look?.textAnimation) return null;
  return Object.fromEntries(REVEAL_KEYS.filter(k => look[k] != null).map(k => [k, look[k]]));
}
const revealName = (r) => (typeof TEXT_REVEALS !== 'undefined' && TEXT_REVEALS.find(x => x.value === r?.textAnimation)?.label) || r?.textAnimation;

// "Full Edit" — a second use of this same canvas engine, pointed at a
// specific playlist item's specific slide instead of a real theme, so an
// operator can override that slide's text-layer position/font/color/shadow/
// outline/visibility without touching the theme itself (see item.slideStyles
// in service.js). tsMode gates every place the engine would otherwise assume
// "activeLook is a real theme in the looks array" — Theme Studio's own
// behavior in tsMode === 'theme' must stay byte-for-byte unchanged.
let tsMode = 'theme'; // 'theme' | 'item'
// Set by Play (Animate tab / canvas bar): the next renderPreview replays every
// layer's build-in once.
let tsPlayBuilds = false;
// A drag-a-box selection in progress (tsBeginMarquee).
let tsMarquee = null;   // { startX, startY, stageRect, box, armed, bgLayer }
function tsPlayAnimations() { tsPlayBuilds = true; renderPreview(); }
let tsItemCtx = null; // { item, slideIndex, baseLook } — set only while tsMode === 'item'
// (Item mode's undo history: itemHistory, with the theme editor's, under "Undo / redo".)

// What each theme looked like when last saved (minus its name and group,
// which don't change how it looks) — so the first edit after that can leave
// decks using it on the version they had (service.js keepThemeVersion).
const savedThemeJson = new Map();
const themeContentJson = (l) => { const { name, groupId, groupName, ...rest } = l; return JSON.stringify(rest); };
function themeHash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return `${(h >>> 0).toString(36)}${str.length.toString(36)}`;
}
function rememberSavedThemes() { looks.forEach(l => savedThemeJson.set(l.id, themeContentJson(l))); }
function keepDeckThemeVersions() {
  const S = window.KairoService;
  for (const l of looks) {
    const now = themeContentJson(l);
    const before = savedThemeJson.get(l.id);
    if (before != null && before !== now && S?.keepThemeVersion) S.keepThemeVersion(l.id, themeHash(before), before);
    savedThemeJson.set(l.id, now);
  }
}
// Where the selected theme is used. Every output counts but the Monitors, which have their own themes.
function themeScreens() {
  const own = window.KairoScreens.cleanScreenStyles(settings.screenStyles);
  return themeTargets(allConfiguredOutputs(), PRIMARY_DISPLAY).map(t => Object.assign(t, { ownStyle: !!window.KairoScreens.ownStyleText(own[t.id]) }));
}
// The theme of what is live, by the same order the output uses: the slide's own, else the item's.
function liveThemeId() {
  const S = window.KairoService;
  const key = S?.liveSlideKey?.();
  if (!key) return null;
  const at = key.lastIndexOf(':');
  const item = playlists.flatMap(p => p.items || []).find(it => it.id === key.slice(0, at));
  if (!item) return null;
  return S.slideThemeIdOf?.(item, Number(key.slice(at + 1))) || S.themeForItem?.(item)?.id || null;
}
function usersOfTheme(id) {
  return themeUsers(id, {
    screens: themeScreens(), themeMap: outputThemeMap(), playlists, itemThemeIds: window.KairoService.themeIdsOf, liveThemeId: liveThemeId(),
  });
}
function refreshThemeUsage() {
  const el = document.getElementById('ts-theme-usage');
  const S = window.KairoService;
  if (!el || !activeLook || !S?.themeUsage) return;
  el.innerHTML = '';
  const u = S.themeUsage(activeLook.id);
  if (u.older) {
    // The same lit icon as on a deck in the playlist (service_sidebar.js).
    const btn = document.createElement('button');
    btn.className = 'svc-theme-older';
    btn.innerHTML = THEME_ICON;   // app_outputs.js
    btn.title = u.older === 1 ? 'One deck still has the old look. Click to update it.' : `${u.older} decks still have the old look. Click to update them.`;
    btn.setAttribute('aria-label', btn.title);
    btn.addEventListener('click', (e) => { e.stopPropagation(); S.updateToCurrentTheme(null, activeLook.id); refreshThemeUsage(); });
    el.appendChild(btn);
  }
}

// What is live changed (a slide went up or came off): the Live badge follows.
window.addEventListener('kairo-live-changed', () => {
  refreshThemeUsage();
  window.KairoLiveEdit.drop('theme', (key) => usersOfTheme(key.slice('theme:'.length)).onScreen);
});

// Edits to a theme that is on a screen are saved, and drawn in the preview, but not sent to the screens until Save (live_edit.js).
// Leaving Theme Studio with changes held asks once: Not now keeps the edits in the theme and leaves the screens as they are, so
// an output draws the theme it was last sent and the next slide or verse shows the new version.
function themeHeldBack() {
  return !!activeLook && tsMode !== 'item' && !looksModal.classList.contains('hidden') && looks.includes(activeLook)
    && !!window.KairoService?.themeIdsOf && usersOfTheme(activeLook.id).onScreen;
}
function pushThemeToScreens() {
  try {
    outputsChanged();
    applyOutputThemes();
    // A layout frame follows edits to its screen theme too (and goes when the theme is deleted).
    if (typeof applyOutputFrames === 'function') applyOutputFrames();
    if (typeof applyMonitorLooks === 'function') applyMonitorLooks();
  } catch (err) { console.warn('[KAIRO] outputs refresh after saveLooks failed:', err); }
}
function resendLiveTheme(id) {
  try { window.KairoService?.resendLiveForThemeEdit?.(id); } catch (err) { kairoLogFailure('theme-resend-failed')(err); }
}
// Theme Studio closed by something other than its own ways out (askBeforeLeaving, theme_studio_modal.js), such as Find or Lights:
// asked after, and closing the prompt is Not now.
function offerThemeUpdate(anchor) {
  window.KairoLiveEdit.askToSave(anchor, 'theme');
}

rememberSavedThemes(); // the themes as loaded, before any edit this session

// The themes written to this computer. False when there was no room.
function storeLooks() {
  // A large embedded layer (e.g. an uncapped video data: URI — see
  // loadVideoFile's own size cap) can push `looks` past the origin's
  // storage quota; setItem throws SYNCHRONOUSLY. Uncaught, that used to
  // abort the callers below for THIS edit and, since the quota stays over
  // the limit, every theme edit for the rest of the session.
  try {
    localStorage.setItem(LOOKS_KEY, JSON.stringify(looks));
    window.kairoProblemCleared?.('themes-save');
  } catch (err) {
    console.warn('[KAIRO] saveLooks failed (storage quota?):', err.message);
    window.kairoProblem?.('Theme changes aren’t being saved: this computer’s storage for Kairo is full. A theme with a large picture or video inside it is the usual cause.', 'themes-save');
    return false;
  }
  return true;
}

// `heldId`: a theme changed from outside Theme Studio (helper_edit.js) while it is on a screen, held back the same way.
function saveLooks(heldId = null) {
  looks.forEach(splitCanvasFill);
  keepDeckThemeVersions();
  refreshThemeUsage();
  if (!storeLooks()) return;
  // Keep every live output in step with the edit (by design: an output showing this theme follows it) - except a theme
  // being edited in Theme Studio while it is on a screen: that waits for Save. Screens draws again if open.
  const held = heldId || (themeHeldBack() ? activeLook.id : null);
  if (held) {
    const id = held;
    window.KairoLiveEdit.edited(`theme:${id}`, true, () => { pushThemeToScreens(); resendLiveTheme(id); });
    return;
  }
  pushThemeToScreens();
}

// hexToRgb/hexOpacity now live in color_utils.js (shared with service.js and
// display.html — see that file for why).

// Small live preview of a look's layers for a theme-list row — see
// renderLookThumbnail in service.js (shared with the Slides/Bible theme
// popovers so every theme picker in the app shows the same thumbnail).
function renderLookThumbnail(container, look) {
  window.KairoService?.renderLookThumbnail(container, look);
}

// ── Renaming with a double-click ──────────────────────────────────────────
// The first press can end typing on the canvas, and its click opens the row: either draws the list again, and it can move under
// the pointer (a layer's Blend and Opacity come in above it). The second then lands on another element and is no double-click to
// the browser, so it counts here by its time and place, for the name pressed first. `start` finds that name as it is drawn by then.
let tsNamePress = null;   // { at, x, y, start }
function renameOnDoubleClick(nameEl, start) {
  nameEl.addEventListener('mousedown', (e) => {
    if (e.button === 0 && !e.shiftKey && !e.metaKey && !e.ctrlKey) tsNamePress = { at: Date.now(), x: e.clientX, y: e.clientY, start };
  });
}
document.addEventListener('mousedown', (e) => {
  const first = tsNamePress;
  tsNamePress = null;
  if (!first || e.button !== 0 || Date.now() - first.at > 500 || Math.hypot(e.clientX - first.x, e.clientY - first.y) > 6) return;
  e.preventDefault();
  e.stopPropagation();
  // The click that follows belongs to the double-click, whatever is under it.
  document.addEventListener('click', (c) => { c.preventDefault(); c.stopPropagation(); first.start(); }, { capture: true, once: true });
}, true);
// The name becomes a field: Enter or a click elsewhere keeps what is typed, Escape doesn't. `redraw` puts the name back.
function renameInPlace(nameEl, was, keep, redraw) {
  if (!nameEl) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'ts-theme-name-input';
  input.value = was;
  input.setAttribute('aria-label', 'Name');
  nameEl.replaceWith(input);
  input.focus();
  input.select();
  let settled = false;
  const done = (save) => {
    if (settled) return;
    settled = true;
    const name = input.value.trim();
    if (save && name && name !== was) keep(name);
    redraw();
  };
  input.addEventListener('click', e => e.stopPropagation());
  input.addEventListener('blur', () => done(true));
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    done(e.key === 'Enter');
  });
}

// ── Render themes list ────────────────────────────────────────────────────
// Renaming and deleting both live here now — there's no top header anymore,
// so the selected theme's own row is the one place both happen. Renaming is
// a double-click (same gesture used throughout the app); delete needs a
// real confirm since there's no undo for losing the WHOLE theme, just for
// edits within one.
function buildLookRow(look, indented) {
  const item = document.createElement('div');
  item.dataset.lookId = look.id;
  item.className = 'ts-theme-item' + (look.id === activeLook?.id ? ' active' : '') + (indented ? ' ts-theme-item-grouped' : '');

  const thumb = document.createElement('div');
  thumb.className = 'ts-theme-thumb';
  renderLookThumbnail(thumb, look);

  const name = document.createElement('span');
  name.className = 'ts-theme-name';
  name.textContent = look.name;
  name.title = 'Double-click to rename';

  const dup = document.createElement('button');
  dup.className = 'ts-theme-del';
  dup.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="1.5"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>`;
  dup.title = 'Duplicate theme';
  dup.addEventListener('click', (e) => {
    e.stopPropagation();
    duplicateLook(look);
  });

  item.appendChild(thumb);
  if (look.id === activeLook?.id) {
    const label = document.createElement('div');
    label.className = 'ts-theme-label';
    label.appendChild(name);
    // Only for decks still on an earlier version of this theme: how many, and the button that brings them up to date.
    const usage = document.createElement('div');
    usage.className = 'ts-theme-usage';
    usage.id = 'ts-theme-usage';
    item.append(label, usage);
    queueMicrotask(refreshThemeUsage);
  } else {
    item.appendChild(name);
  }
  item.appendChild(dup);

  // Built-ins have no delete affordance at all — duplicate is the only
  // way to build on one, matching how the Default playlist hides its own
  // delete button rather than just erroring after the fact on click.
  if (!isBuiltInLook(look)) {
    const del = document.createElement('button');
    del.className = 'ts-theme-del';
    del.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3"/></svg>`;
    del.title = 'Delete theme';
    del.setAttribute('aria-label', `Delete theme ${look.name}`);
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteLook(look);
    });
    item.appendChild(del);
  }

  // Right-click: the same three actions as double-click and the row's icons. A built-in has no Delete, as above.
  item.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    window.KairoService.openContextMenu(e.clientX, e.clientY, [[
      { label: 'Rename', onClick: () => { const n = item.querySelector('.ts-theme-name'); if (n) startRenamingLook(n, look); } },
      { label: 'Duplicate', onClick: () => duplicateLook(look) },
      ...(isBuiltInLook(look) ? [] : [{ label: 'Delete', danger: true, onClick: () => deleteLook(look) }]),
    ]]);
  });

  window.KairoThemeOrder.wire(item, { theme: look.id }, THEME_DRAG);
  renameOnDoubleClick(name, () => {
    if (look.id !== activeLook?.id) selectLook(look);
    // Still not open: the theme before it is waiting for an answer about its changes.
    if (look.id === activeLook?.id) startRenamingLook(document.querySelector(`.ts-theme-item[data-look-id="${CSS.escape(look.id)}"] .ts-theme-name`), look);
  });
  item.addEventListener('click', () => {
    if (look.id !== activeLook?.id) selectLook(look);
  });
  return item;
}

// A theme or a folder was dragged somewhere else. Only the order changes, so the screens are sent nothing.
const THEME_DRAG = {
  looks: () => looks,
  builtIn: isBuiltInLook,
  done(moved, themeId) {
    themeHistory.settle();
    const look = themeId && looks.find(l => l.id === themeId);
    if (look && moved.folder) { look.groupId = moved.folder; look.groupName = moved.name; collapsedThemeGroups.delete(moved.folder); }
    else if (look) { delete look.groupId; delete look.groupName; }
    looks = moved.looks;
    storeLooks();
    renderLooksList();
  },
};

// A collapsible header for one imported bundle's set of theme-slides — see
// collapsedThemeGroups above for why this is a visual grouping only, not a
// real container in the data model.
function buildGroupHeader(groupId, groupName, groupLooks) {
  const header = document.createElement('div');
  header.dataset.groupId = groupId;
  header.className = 'ts-theme-group-header' + (collapsedThemeGroups.has(groupId) ? ' collapsed' : '');

  const chevron = document.createElement('span');
  chevron.className = 'ts-theme-group-chevron';
  chevron.textContent = '▾';

  const thumb = document.createElement('div');
  thumb.className = 'ts-theme-thumb';
  renderLookThumbnail(thumb, groupLooks[0]);

  const name = document.createElement('span');
  name.className = 'ts-theme-group-name';
  name.textContent = groupName;
  name.title = 'Double-click to rename this theme';

  const count = document.createElement('span');
  count.className = 'ts-theme-group-count';
  count.textContent = String(groupLooks.length);

  header.appendChild(chevron);
  header.appendChild(thumb);
  header.appendChild(name);
  header.appendChild(count);
  // Built-in groups (Lyrics/Bible/Slides) get no delete affordance, same as
  // an individual built-in look's row never getting one — without this, an
  // operator could delete a whole built-in category outright, which the
  // per-look guard was specifically written to prevent for a single look.
  if (!groupLooks.every(isBuiltInLook)) {
    const del = document.createElement('button');
    del.className = 'ts-theme-del';
    del.title = 'Delete this whole theme (all its slides)';
    del.innerHTML = window.KairoUI.icon('trash', 11);
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteThemeGroup(groupId, groupName, groupLooks);
    });
    header.appendChild(del);
  }
  const fold = () => {
    if (collapsedThemeGroups.has(groupId)) collapsedThemeGroups.delete(groupId);
    else collapsedThemeGroups.add(groupId);
    renderLooksList();
  };
  header.addEventListener('click', fold);
  window.KairoThemeOrder.wire(header, { folder: groupId }, { ...THEME_DRAG, folded: collapsedThemeGroups.has(groupId) });
  // Renamed, it is left open or folded as it was before the first click.
  const folded = collapsedThemeGroups.has(groupId);
  renameOnDoubleClick(name, () => {
    if (collapsedThemeGroups.has(groupId) !== folded) fold();
    startRenamingThemeGroup(document.querySelector(`.ts-theme-group-header[data-group-id="${CSS.escape(groupId)}"] .ts-theme-group-name`), groupId, groupLooks);
  });
  return header;
}

function startRenamingThemeGroup(nameEl, groupId, groupLooks) {
  renameInPlace(nameEl, groupLooks[0]?.groupName || '', (name) => {
    groupLooks.forEach(l => { l.groupName = name; });
    saveLooks();
  }, renderLooksList);
}

async function deleteThemeGroup(groupId, groupName, groupLooks) {
  // Same guard as deleteLook's built-in check — the button that calls this
  // is already hidden for an all-built-in group, but guard here too in case
  // this is ever reached another way.
  if (groupLooks.every(isBuiltInLook)) { toast("Default themes can't be deleted — duplicate a slide to make an editable copy.", 'error'); return; }
  if (looks.length <= groupLooks.length) { toast('Cannot delete every theme', 'error'); return; }
  const ok = await confirmDialog(`Delete the theme "${groupName}" and all ${groupLooks.length} of its slides? This can't be undone.`, { title: 'Delete theme', confirmLabel: 'Delete', danger: true });
  if (!ok) return;
  const ids = new Set(groupLooks.map(l => l.id));
  looks = looks.filter(l => !ids.has(l.id));
  if (ids.has(activeLook?.id)) {
    activeLook  = looks[0];
    activeLayer = null; multiSelectedLayerIds.clear();
    resetThemeHistory();
  }
  saveLooks();
  renderLooksList(); renderLayersList(); renderThemeCanvasSizeSelect(); renderPreview(); renderProps();
}

function renderLooksList() {
  const el = document.getElementById('looks-list');
  if (!el) return;
  // Emptying the list collapses its height, which snaps whatever scrolls it
  // back to the top; keep the position so picking a row doesn't jump.
  const scrollers = [];
  for (let n = el; n && n !== document.body; n = n.parentElement) if (n.scrollTop) scrollers.push([n, n.scrollTop]);
  el.innerHTML = '';
  const renderedGroups = new Set();
  // Screen themes belong to Director mode.
  const listed = looks.filter(l => (l.groupId !== 'grp-screen' || isDirectorOn()) && (l === activeLook || !isRetiredTheme(l)));
  listed.forEach(look => {
    if (look.groupId) {
      if (renderedGroups.has(look.groupId)) return; // this group's block already rendered
      renderedGroups.add(look.groupId);
      const groupLooks = listed.filter(l => l.groupId === look.groupId);
      el.appendChild(buildGroupHeader(look.groupId, look.groupName || 'Imported theme', groupLooks));
      if (!collapsedThemeGroups.has(look.groupId)) {
        groupLooks.forEach(gl => el.appendChild(buildLookRow(gl, true)));
      } else if (groupLooks.includes(activeLook)) {
        // The open theme stays in view, with its Live badge and where it is used, under its folded group.
        el.appendChild(buildLookRow(activeLook, true));
      }
      return;
    }
    el.appendChild(buildLookRow(look, false));
  });  scrollers.forEach(([n, top]) => { n.scrollTop = top; });
}

function selectLook(look) {
  tsCommitActiveEdit(null);
  if (look !== activeLook) {
    // An edit still waiting to save is saved (and held back) under the theme it was made on, before the choice moves.
    if (tsMode !== 'item') themeHistory.settle();
    // Another theme picked: the choice waits for the answer.
    const row = document.querySelector('#ts-props-tabs .ts-tab-btn.active');
    if (tsMode !== 'item' && window.KairoLiveEdit.askToSave(row, 'theme', { dismiss: 'stay', onDone: () => selectLook(look) })) return;
  }
  activeLook  = look;
  activeLayer = null; multiSelectedLayerIds.clear();
  resetThemeHistory();
  renderLooksList();
  renderLayersList();
  renderThemeCanvasSizeSelect();
  renderPreview();
  renderProps();
}

function startRenamingLook(nameEl, look) {
  renameInPlace(nameEl, look.name, (name) => { look.name = name; scheduleThemeAutosave(); }, renderLooksList);
}

// A built-in is any theme whose id matches the canonical DEFAULT_LOOKS set —
// even if the operator has since renamed/restyled it in place, the id never
// changes, so this is the one reliable test regardless of edits.
function isBuiltInLook(look) {
  return DEFAULT_LOOKS.some(d => d.id === look.id);
}

function duplicateLook(look) {
  const copy = deepClone(look);
  copy.id = 'look-' + Date.now();
  copy.name = look.name + ' Copy';
  // A duplicate is a fresh standalone theme, not another slide belonging to
  // the original's imported bundle (if it had one).
  delete copy.groupId;
  delete copy.groupName;
  looks.push(copy);
  activeLook  = copy;
  activeLayer = null; multiSelectedLayerIds.clear();
  resetThemeHistory();
  saveLooks();
  renderLooksList(); renderLayersList(); renderThemeCanvasSizeSelect(); renderPreview(); renderProps();
  document.querySelector('.ts-theme-item.active')?.scrollIntoView({ block: 'nearest' });
}

async function deleteLook(look) {
  // Built-ins can't be deleted — duplicate makes an editable copy instead,
  // so "start from a built-in" always has somewhere safe to land back on.
  if (isBuiltInLook(look)) { toast("Default themes can't be deleted — duplicate it to make an editable copy.", 'error'); return; }
  if (looks.length <= 1) { toast('Cannot delete the last theme', 'error'); return; }
  // Outputs showing it move to the first remaining theme: said before, not found out on screen.
  const usedBy = typeof allConfiguredOutputs === 'function' && typeof outputThemeMap === 'function'
    ? allConfiguredOutputs().filter(o => outputThemeMap()[o.id] === look.id).map(o => o.name) : [];
  const next = looks.find(l => l.id !== look.id);
  const onAir = usedBy.length && next ? ` ${usedBy.join(', ')} ${usedBy.length > 1 ? 'use' : 'uses'} it and will switch to "${next.name}".` : '';
  const ok = await confirmDialog(`Delete the theme "${look.name}"?${onAir} This can't be undone.`, { title: 'Delete theme', confirmLabel: 'Delete', danger: true });
  if (!ok) return;
  looks = looks.filter(l => l.id !== look.id);
  if (activeLook?.id === look.id) {
    activeLook  = looks[0];
    activeLayer = null; multiSelectedLayerIds.clear();
    resetThemeHistory();
  }
  saveLooks();
  renderLooksList();
  renderLayersList();
  renderThemeCanvasSizeSelect();
  renderPreview();
  renderProps();
}

// ── Sync layout + animation + name row ───────────────────────────────────
// A theme's canvas size is purely a preview-shape hint (see renderPreview) —
// layer positions stay percentages of the fixed KAIRO_DESIGN_W/H, so this
// never affects how an existing theme lays out. Defaults to 1920x1080, the
// usual document size, until someone deliberately picks a
// configured output to design against instead.
function themeCanvasSize(look) {
  return (look && look.canvasSize && look.canvasSize.w && look.canvasSize.h)
    ? look.canvasSize : { w: 1920, h: 1080 };
}

// Size moved from a lone dropdown in the tool bar under the canvas into the
// Layout tab, alongside the rest of the slide's own settings (renderSlideLayout
// builds it fresh there on every renderProps(), same as everything else in
// the panel) — kept here as a no-op so its many existing call sites (a new
// theme, a paste, an import…) stay harmless rather than needing every one
// individually removed.
function renderThemeCanvasSizeSelect() {}

// The theme's own background: the canvas fill every slide sits on.
function baseBgLayer() {
  return activeLook?.layers?.find(l => l.type === 'background' && !l.pos) || null;
}
