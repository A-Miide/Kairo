// KAIRO — Playlist (service order)
//
// A playlist is a folder: everything the operator wants to project during the
// service, stacked in the order it will be presented. Selecting the playlist
// (any section, or "+ Add content") takes over the centre column so the whole
// service runs from one screen without leaving the detection view; "Close"
// hands the centre back to the Live Queue.
//
// Slides deliberately reuse the *verse* pipeline: each one is sent as
// { reference, text, image? } so it renders through whichever theme the
// operator assigned to each output. A lyric slide on a transparent lyrics
// theme and a scripture verse on the main theme need no separate plumbing.
//
// Section types:
//   song       — lyrics, chunked into slides by a per-song delimiter
//   slides     — free text blocks (sermon points, announcements)
//   image      — a picture
//   scripture  — a reference resolved through the existing verse lookup
'use strict';

const { diskRetryDelay, serialSaves, fitsKeepalive, followerChange, playlistKeys, mergeAddedPlaylists } = window.KairoServiceLogic;
const SERVICE_KEY   = 'kairo-service-v1';    // legacy single-playlist key, migrated once
const PLAYLISTS_KEY = 'kairo-playlists-v1';
const SERVER = `${location.protocol}//${location.host}`;
// Shared with app.js/display.html — see design_space.js.
const DESIGN_W = window.KAIRO_DESIGN_W, DESIGN_H = window.KAIRO_DESIGN_H;

// Kept in sync with kairo-server translate.rs's LANGUAGES map by hand — small,
// fixed list, not worth a round-trip to /api/translate/languages just to
// populate a 3-item picker.
const TRANSLATE_LANGUAGES = [
  { code: 'fr', name: 'French' },
  { code: 'es', name: 'Spanish' },
  { code: 'pt', name: 'Portuguese' },
];

// Auto-default for the bilingual/Multi-Language themes: if an item needs
// translation and no language has been explicitly picked yet, but exactly
// one of the three bundled MT models is actually installed, just use that
// one instead of leaving the panel blank until an operator manually picks
// it — the language isn't ambiguous when there's only one candidate.
// Deliberately NOT persisted to item.translateTo (so the language-picker
// chips still show "nothing chosen" and an explicit pick still overrides
// this cleanly) — it's a resolve-only fallback, same idiom themeForItem
// already uses for item.themeId. With zero or 2+ installed, there's a
// real choice to make, so this stays unset and the operator picks as
// before. Warmed once at boot (see initService()) rather than fetched fresh on
// every render — a few hundred ms of "not ready yet" just means this
// falls back to today's behavior for that one render, self-healing on
// the next.
let installedMtLangs = null; // Set<code> once resolved, else null
async function loadInstalledMtLangs() {
  const results = await Promise.all(TRANSLATE_LANGUAGES.map(({ code }) =>
    fetchWithTimeout(`${SERVER}/api/translate-model/status?lang=${code}`)
      .then(r => r.json()).then(s => ({ code, installed: !!s.installed }))
      .catch(() => ({ code, installed: false }))));
  installedMtLangs = new Set(results.filter(r => r.installed).map(r => r.code));
}
function effectiveTranslateTo(item) {
  if (item.translateTo) return item.translateTo;
  if (installedMtLangs && installedMtLangs.size === 1) return [...installedMtLangs][0];
  return null;
}

// Default chunking for lyrics. Two lines per screen is the church-projection
// norm — enough to sing ahead, short enough to stay readable at distance.
const DEFAULT_LINES_PER_SLIDE = 2;

// A playlist is a folder: { id, name, items }. `service` always points at
// whichever playlist is active, so the rest of this file — written before
// multi-playlist support existed — can keep reading/writing `service.items`
// unchanged; only load/save/switch need to know playlists are plural.
let playlists = [];
let activePlaylistId = null;
let service = null;

// An item of the open playlist: everything that sends, steps or edits a slide looks it up here.
const findItem = (id) => (id && service && service.items.find(i => i.id === id)) || null;

let activeItemId = null;     // section expanded in the stack / open in full-edit
let selectedItemIds = new Set(); // multi-select in the sidebar (Cmd/Ctrl+Click, Shift+Click, Cmd/Ctrl+A)
let lastClickedItemId = null;    // anchor for Shift+Click range-select
let liveSlideKey = null;
let slideSearchQuery = ''; // lowercased, trimmed — see the search wiring below and slideCard()'s use of it
let dragFlowIndex = null;    // index being dragged in the flow view
// section ids currently expanded in the stack, as they were left (keepOpenSections)
const OPEN_SECTIONS_KEY = 'kairo-svc-open';
const expanded = new Set((() => { try { const v = JSON.parse(localStorage.getItem(OPEN_SECTIONS_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } })());
let openSectionsKept = JSON.stringify([...expanded]);
function keepOpenSections() {
  const now = JSON.stringify([...expanded]);
  if (now === openSectionsKept) return;
  openSectionsKept = now;
  try { localStorage.setItem(OPEN_SECTIONS_KEY, now); } catch { /* opens closed next time */ }
}
// Single-open by design: expanding a card closes any other open one instead
// of piling up. renderStack() goes through every *expanded* card's full
// slide grid on every single call (any sidebar click, any edit), so
// letting more than one stay open at once meant that cost multiplied with
// every card ever opened, and — confirmed live via the
// topbar-diag logging in app.js — a couple of open cards was enough to
// block the main thread for several hundred ms on a real machine, long
// enough to trip the WebView compositor bug where the top bar stops
// repainting until something forces it to (see the .top-bar-center
// comment in styles.css for the documented prior instance of that exact
// symptom). Collapsing to at most one open card removes the "multiply"
// entirely, regardless of which of the three places below opens one.
function expandOnly(id) {
  expanded.clear();
  expanded.add(id);
}

// Slide-level multi-select/clipboard — shared across all three surfaces
// that render "this item's slides" (Quick Edit's flowRow, the Stack/Grid
// view's slideCard, and Full-scale edit's renderItemSlidesList in app.js).
// A single global set is enough (not per-item) because those three views
// are mutually exclusive — showCenterView only shows one at a time, and
// item mode hides the stack entirely — so at most one item's slide list
// is ever visible at once.
let selectedSlideIndices = new Set();
let lastClickedSlideIndex = null;
let slideClipboard = null; // { blocks: [...] } — deep-cloned blocks ready to paste

function clearSlideSelection() {
  selectedSlideIndices.clear();
  lastClickedSlideIndex = null;
}
function isSlideSelected(index) { return selectedSlideIndices.has(index); }

// Shared click-gesture handler for all three slide-row builders (mirrors
// the sidebar's own Cmd/Ctrl+Click toggle / Shift+Click range pattern,
// src/service.js:688-715). Returns true when the click was consumed as a
// selection gesture — the caller should stop there. Returns false for a
// plain click, which clears the selection first and lets the caller run
// its own single-slide action (send/focus/select, whichever this surface
// normally does).
function handleSlideRowClick(index, e, rerender) {
  if (e.metaKey || e.ctrlKey) {
    if (selectedSlideIndices.has(index)) selectedSlideIndices.delete(index);
    else selectedSlideIndices.add(index);
    lastClickedSlideIndex = index;
    rerender();
    return true;
  }
  if (e.shiftKey && lastClickedSlideIndex != null) {
    const lo = Math.min(lastClickedSlideIndex, index), hi = Math.max(lastClickedSlideIndex, index);
    selectedSlideIndices = new Set(Array.from({ length: hi - lo + 1 }, (_, k) => lo + k));
    rerender();
    return true;
  }
  clearSlideSelection();
  return false;
}

// What can be duplicated or copied: a deck's slide (one block each) and a song's verse (all of it, when it is split
// over several slides). Scripture and image items are one slide tied to the whole item.
function canDuplicateSlide(item, slide) {
  if (item.type === 'slides') return true;
  return item.type === 'song' && slide.blockIndex != null;   // a song copies the whole verse the slide is part of
}
function blockIndexForSlide(item, index, slide) {
  return item.type === 'slides' ? index : slide?.blockIndex;
}
// Gates the "Copy" menu item the same way "Duplicate" is gated — showing
// it for a selection that's entirely scripture/image/chunked-song slides
// would just silently no-op on click (copySlides filters those out and
// returns early), which reads as a broken button rather than an absent one.
function anySlidesDuplicable(item, indices) {
  if (item.type !== 'slides') return false;   // only a deck can take a pasted slide
  const slides = slidesFor(item);
  return [...indices].some(i => slides[i] && canDuplicateSlide(item, slides[i]));
}

function duplicateSlide(item, index) {
  const slide = slidesFor(item)[index];
  if (!slide || !canDuplicateSlide(item, slide)) return;
  const bi = blockIndexForSlide(item, index, slide);
  if (bi == null || !item.blocks[bi]) return;
  const copy = JSON.parse(JSON.stringify(item.blocks[bi]));
  changeSlides(item, 'Undo duplicate', (blocks) => blocks.splice(bi + 1, 0, copy), (blocks) => blocks.splice(bi + 1, 1));
  refreshAfterSlideEdit(item);
}

function copySlides(item, indices) {
  const slides = slidesFor(item);
  const blockIndices = [...new Set(
    [...indices].filter(i => slides[i] && canDuplicateSlide(item, slides[i]))
      .map(i => blockIndexForSlide(item, i, slides[i]))
  )].filter(bi => bi != null);
  if (!blockIndices.length) return;
  slideClipboard = { blocks: JSON.parse(JSON.stringify(blockIndices.map(bi => item.blocks[bi]))) };
  if (typeof toast === 'function') {
    toast(`Copied ${blockIndices.length} slide${blockIndices.length === 1 ? '' : 's'}`, 'success');
  }
}

// Paste only supports 'slides' items for now — a song's chunked structure
// makes "paste after this slide" ambiguous (which block, which line
// offset?) in a way that's a much narrower edge case than the common
// "duplicate/copy within a slide deck" path this is really for.
function pasteSlides(item, afterIndex) {
  if (!slideClipboard || item.type !== 'slides') return;
  const copy = JSON.parse(JSON.stringify(slideClipboard.blocks));
  changeSlides(item, 'Undo paste', (blocks) => blocks.splice(afterIndex + 1, 0, ...copy), (blocks) => blocks.splice(afterIndex + 1, copy.length));
  refreshAfterSlideEdit(item);
  if (typeof toast === 'function') {
    toast(`Pasted ${copy.length} slide${copy.length === 1 ? '' : 's'}`, 'success');
  }
}

// A blank slide at the end, for the slide editor.
function addSlide(item) {
  if (item.type === 'slides') item.blocks.push({ label: `Slide ${item.blocks.length + 1}`, text: '' });
  else if (item.type === 'song') item.blocks.push({ label: `Verse ${item.blocks.length + 1}`, lines: [''], open: true });
  else return;
  refreshAfterSlideEdit(item);
}

function selectAllSlidesFor(item) {
  selectedSlideIndices = new Set(slidesFor(item).map((_, i) => i));
}

// The one place that actually mutates item.blocks/lines for a single
// slide's removal — deleteFlowSlideOrSong (below) delegates here too, so
// there's one implementation of the per-type branch, not two. Answers how to put the slide back.
function deleteSlideAt(item, index, slide) {
  keepSongSlides(item);
  const { slideThemes, slideStyles } = item;
  const restore = keepingSlideDesigns(item, () => window.KairoServiceLogic.removeSlide(item.type, item.blocks, index, slide, shiftBreaks));
  if (restore && item.type === 'song') restore.designs = { slideThemes, slideStyles };
  return restore;
}

// Undo for slides deleted, split, moved or added on the Slides tab and items removed from a playlist, latest first. The slide editor isn't recorded here: it has its own
// Undo, and a slide brought back by both would come back twice.
const slideDeletions = [];
function recordSlideDeletion(item, restores) {
  if (!restores.length || window.KairoItemStyleEditor?.isOpen?.()) return null;
  const step = { itemId: item.id, restores };
  slideDeletions.push(step);
  if (slideDeletions.length > 20) slideDeletions.shift();
  return step;
}
// Slides moved or added: `back` undoes `change`, only while the slides are still as it left them.
function changeSlides(item, name, change, back) {
  keepingSlideDesigns(item, () => { change(item.blocks); });
  const after = KairoKeyedList.text(item.blocks);
  const step = recordSlideDeletion(item, [(blocks) => { if (KairoKeyedList.text(blocks) === after) back(blocks); }]);
  if (step) step.name = name;
}
// Moves slide `from` to place `to` of the deck without it.
function moveSlideTo(item, from, to) {
  const move = (a, b) => (blocks) => blocks.splice(b, 0, ...blocks.splice(a, 1));
  if (from !== to) changeSlides(item, 'Undo move', move(from, to), move(to, from));
}
// A slide made into several (service_card_edit.js): put back only while the slides are still as that left them.
function recordSlideCut(item, i, before) {
  const after = KairoKeyedList.text(item.blocks);
  const step = recordSlideDeletion(item, [(blocks) => { if (KairoKeyedList.text(blocks) === after) blocks.splice(0, blocks.length, ...before); }]);
  if (step) Object.assign(step, { name: 'Undo split', cutAt: i });
}
const slideUndoName = () => slideDeletions[slideDeletions.length - 1]?.name || 'Undo delete';
function recordRemoval(restore) {
  slideDeletions.push({ restore });
  if (slideDeletions.length > 20) slideDeletions.shift();
}
// The latest deletion is a whole item: it can be put back from any tab.
const canUndoRemoval = () => !!slideDeletions[slideDeletions.length - 1]?.restore;
function canUndoSlideDelete(itemId) {
  const last = slideDeletions[slideDeletions.length - 1];
  return !!last && (!itemId || last.itemId === itemId);
}
function undoSlideDelete() {
  const last = slideDeletions.pop();
  if (last?.restore) {
    last.restore(playlists);
    saveService(); renderSidebar(); renderStack();
    return;
  }
  const item = last && playlists.flatMap((p) => p.items).find((i) => i.id === last.itemId);
  if (!item) return;
  keepingSlideDesigns(item, () => [...last.restores].reverse().forEach((restore) => restore(item.blocks)));
  // The looks of the slides that came back, where nothing has taken their place.
  for (const [k, was] of Object.entries(last.restores[0].designs || {})) if (was) item[k] = { ...was, ...item[k] };
  clearSlideSelection();
  refreshAfterSlideEdit(item);
  // A split went to the screens at once, and so does its undo.
  if (last.cutAt != null) { holdLiveSlideEdit(item.id, last.cutAt); window.KairoLiveEdit.commit(`slide:${item.id}:${last.cutAt}`); }
}

function bulkDeleteSlides(item, indices) {
  const canDelete = item.type === 'slides' || item.type === 'song';
  if (!canDelete) return;
  const slides = slidesFor(item);
  // High-to-low so earlier indices/blockIndexes already deleted don't
  // shift the meaning of the ones still queued up.
  const restores = [];
  [...indices].sort((a, b) => b - a).forEach(i => {
    if (slidesFor(item).length <= 1) return; // always keep at least one
    const slide = slides[i];
    const restore = slide && deleteSlideAt(item, i, slide);
    if (restore) restores.push(restore);
  });
  recordSlideDeletion(item, restores);
  clearSlideSelection();
  refreshAfterSlideEdit(item);
}

// Unified re-render fan-out for slide operations. Originally built only
// for duplicate/copy/paste/bulk-delete — deleteFlowSlideOrSong
// and the slide splits were deliberately left on
// their own narrower saveService()+renderFullEdit()+renderSidebar() calls,
// which never refreshed the Stack/Grid view. That gap turned into a real,
// reported bug once those same three became reachable from the grid
// card's own right-click menu (not just Flow view, where renderFullEdit()
// alone happened to be enough) — "right click a slide to delete it, it
// never works," because the grid never re-rendered to show the deletion.
// All three now use this fan-out too.
function refreshAfterSlideEdit(item) {
  saveService();
  renderSidebar();
  renderStack();
  if (activeItemId === item.id && !document.getElementById('svc-fullscreen')?.classList.contains('hidden')) {
    renderFullEdit();
  }
  window.KairoItemStyleEditor?.refreshSlides?.(item.id);
}

// None of this file's fetch() calls to the local Kairo server previously
// had a timeout — a stalled response left callers (translation lookups,
// media uploads, imports) hung indefinitely with no way to tell "stuck"
// from "slow". Wraps fetch with an AbortController-based timeout; callers
// still get a normal fetch Response or a rejected promise.
const FETCH_TIMEOUT_MS = 15_000;
function fetchWithTimeout(url, opts = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  // A timeout is a failure (reported), not a cancel: it aborts with a TimeoutError.
  const done = window.kairoTimeLimit(timeoutMs, () => { try { controller.abort(new DOMException('Kairo’s server didn’t answer in time', 'TimeoutError')); } catch { controller.abort(); } });
  return fetch(url, { ...opts, signal: controller.signal }).finally(done);
}

// Fire-and-forget diagnostic logging — forwards to the server's debug.log
// so bug reports can be diagnosed by reading logs instead of re-testing on
// the shared live server. Never throws, never blocks the caller.
function debugLog(event, data) { kairoLog(event, data); }   // client_common.js

function todayName() {
  return new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
}

// Auto-creates the permanent "Default" playlist that collects every file
// import (see archiveImportToDefault) if it doesn't already exist. Called
// from every loadAll() path so it's unconditionally present — a lazy
// create-on-first-import would need this exact guard duplicated at every
// import entry point instead of once here.
function ensureDefaultPlaylist() {
  const kept = window.KairoServiceLogic.oneDefault(playlists);
  if (kept) {
    if (!playlists.some(p => p.id === activePlaylistId)) activePlaylistId = kept;
    service = playlists.find(p => p.id === activePlaylistId) || null;
    return true;
  }
  if (playlists.some(p => p.isDefault)) return false;
  playlists.unshift({ id: uid('pl'), name: 'Default', items: [], isDefault: true });
  if (!activePlaylistId) { activePlaylistId = playlists[0].id; service = playlists[0]; }
  return true;
}

function loadAll() {
  try {
    const text = localStorage.getItem(PLAYLISTS_KEY);
    let raw = null;
    try { raw = JSON.parse(text || 'null'); } catch (err) {
      // Damaged playlists are kept, not overwritten with an empty set on the next save.
      try { localStorage.setItem(`${PLAYLISTS_KEY}-damaged-${Date.now()}`, text); } catch {}
      debugLog('playlists-damaged', { error: String(err && err.message || err), length: (text || '').length });
      window.kairoProblem?.('Your playlists couldn’t be read, so a copy was kept and Kairo started with an empty one. Your old playlists aren’t lost.', 'playlists-damaged');
    }
    if (raw && Array.isArray(raw.playlists)) {
      const moved = window.KairoServiceLogic.showHiddenPlaylists(raw.playlists);
      playlists = moved.playlists;
      playlistsSavedAt = raw.savedAt || 0;
      storedKnownKeys = Array.isArray(raw.known) ? new Set(raw.known) : null;
      if (playlists.length) {
        activePlaylistId = raw.activePlaylistId && playlists.some(p => p.id === raw.activePlaylistId)
          ? raw.activePlaylistId : playlists[0].id;
        service = playlists.find(p => p.id === activePlaylistId);
      } else {
        // Explicit "no playlists yet" — the operator hasn't created one.
        activePlaylistId = null; service = null;
      }
      // Imported ProPresenter elements in decks saved before 25 Nov 2026 become Kairo's own text boxes (pp_boxes.js).
      let converted = false;
      playlists.forEach(p => (p.items || []).forEach(it => {
        if (window.KairoPPBoxes?.convertItem(it)) converted = true;
      }));
      if (ensureDefaultPlaylist() || converted || moved.changed) saveAll();
      return;
    }
  } catch (err) { debugLog('playlists-load-failed', { msg: String((err && err.message) || err).slice(0, 200) }); }
  // Nothing stored at all — first-ever launch. Bring an old single-service
  // install across as its first playlist so existing work isn't lost; a
  // genuinely fresh install gets the create-your-first-playlist prompt
  // instead of a silently auto-named folder.
  let legacy = null;
  try { legacy = JSON.parse(localStorage.getItem(SERVICE_KEY) || 'null'); } catch {}
  if (legacy && Array.isArray(legacy.items) && legacy.items.length) {
    const first = { id: legacy.id || uid('pl'), name: legacy.name || todayName(), items: legacy.items };
    playlists = [first]; activePlaylistId = first.id; service = first;
  } else {
    playlists = []; activePlaylistId = null; service = null;
  }
  ensureDefaultPlaylist();
  saveAll();
}
