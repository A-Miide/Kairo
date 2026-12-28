'use strict';

// Compact status chip — present while a song, or a 'slides' item with its
// Auto-Deploy switch on, is live. Shows the tracked position + a
// confidence bar, and carries the master auto-follow toggle.
function renderFollowHud(snap) {
  let el = document.getElementById('lyric-follow-hud');
  const liveItem = liveSlideKey && findItem(liveSlideKey.split(':')[0]);
  const followable = liveItem && ((liveItem.type === 'song' && liveItem.auto) || sermonFollowEligible(liveItem));
  if (!followable) { if (el) el.remove(); return; }
  if (!el) {
    el = document.createElement('div');
    el.id = 'lyric-follow-hud';
    el.className = 'lyric-follow-hud';
    // Docked at the foot of the playlist it follows — floating over the
    // window's bottom-left corner, it covered the Live Transcript (owner).
    (document.querySelector('.ls-playlist-section') || document.body).appendChild(el);
  }
  const on = autoFollow;
  const state = !on ? 'off' : !snap ? 'idle' : snap.frozen ? 'frozen' : snap.armed ? 'armed' : 'tracking';
  const pct = snap ? Math.round(snap.confidence * 100) : 0;
  // The lyrics follower's snapshot names the block; the sermon follower
  // just has a slide index — name it from the deck's own slide text so
  // the HUD still reads as "here's where it thinks we are", not a bare number.
  const posLabel = !snap ? 'listening…'
    : snap.blockLabel ? snap.blockLabel
    : (slidesFor(liveItem)[snap.index]?.text || '').split('\n')[0].slice(0, 40) || `Slide ${snap.index + 1}`;
  // Status only — following is on exactly while Kairo is listening.
  el.innerHTML =
    `<span class="lfh-status ${on ? 'on' : ''}" title="${on ? 'Slides advance as they are sung or preached' : 'Start Listening to follow along'}">` +
      `<span class="lfh-dot ${state}"></span>${on ? 'Following' : 'Not listening'}</span>` +
    (on ? `<span class="lfh-info">${escapeHtml(posLabel)}` +
      `<span class="lfh-bar"><i style="width:${pct}%"></i></span></span>` : '');
}

// auto: a change the operator didn't click (auto-follow, auto-lookup, a live
// slide refreshed after an edit) — while a scripture covers the output it
// updates the slide underneath instead of uncovering it (see the server's
// output-layer rule). An operator's click always sends.
// follow: the slides moving on because the speech matched one (the follower,
// content lookup) — that takes the screen back from a scripture. Other
// automatic re-sends (a theme edit re-rendering the live slide) stay under it.
// What comes after a slide, for a stage display's "Next" (display.html's
// stage view): the item's next slide, else the first slide of the next item
// that has one.
function nextSlideInfo(item, index) {
  let slide = slidesFor(item)[index + 1], from = item;
  if (!slide && service) {
    const at = service.items.findIndex(i => i.id === item.id);
    for (const later of at >= 0 ? service.items.slice(at + 1) : []) {
      const first = slidesFor(later)[0];
      if (first) { slide = first; from = later; break; }
    }
  }
  if (!slide) return null;
  return {
    text: slide.text || '',
    reference: slide.reference || '',
    label: from.type === 'song' ? (slide.label || '') : '',
    group: from.title || '',
    image: !!slide.image,
  };
}

// The words of the slides either side, for a theme that shows the song as one column (lyric_layout.js, Flow). A picture or a
// slide with a design of its own has none to show there.
function wordsAround(item, index) {
  return window.KairoLyricLayout?.flowAround(item.id, slidesFor(item).map((s) => (s.image || s.isScene ? '' : shownText(s))), index);
}

// What the output is sent for a slide: its theme, the verse-shaped content and what comes next. Shared by the
// real send and by Video director mode, which stages the same thing in Preview first.
async function slideSendBody(item, index) {
  const slide = slidesFor(item)[index];
  if (!slide) return null;
  const translatedText = await awaitTranslatedText(item, slide), picture = slide.image ? pictureWithShort(item, index) : null;
  const look = picture || (slide.isScene ? { layers: slide.layers || [], ...(slide.canvasSize ? { canvasSize: slide.canvasSize } : {}) } : withOwnCanvas(slideThemeLook(slide, item) || itemLookOverride(item), item, index));
  return {
    look,
    next: nextSlideInfo(item, index),
    verse: {
      reference: slide.reference || '',
      label: item.type === 'song' ? (slide.label || '') : '',
      group: item.title || '',   // what a Monitor theme's group name shows
      text: shownText(slide),
      around: wordsAround(item, index),
      nlt_text: slide.text || '',
      translatedText,
      image: picture ? null : slide.image || null,
      fit: item.type === 'image' ? (item.fit || 'contain') : undefined,
      slideStyle: shortOf(item, index) ? { ...item.slideStyles?.[index], ...shortOf(item, index) } : item.slideStyles?.[index] || null,
      // A Scripture item goes out as the verse it is, so each output's Scripture switch applies to it (sent as book
      // "Service" it went out as a slide: only "Slides and songs" hid it; review of the outputs, 19 Nov 2026).
      ...(slide.book && Number(slide.chapter) > 0
        ? { book: slide.book, chapter: Number(slide.chapter), verse: Number(slide.verse) || 1 }
        : { book: 'Service', chapter: 0, verse: index + 1 }),
      songSlide: item.type === 'song' ? true : undefined,   // lyrics can quote scripture: the detector holds back for them alone
      similarity: 1, method: 'service',
    },
  };
}

// Timed slides (the deck's Timer): one clock, for the slide that is live. It only moves on if that slide is still
// the one up when it runs out, so a Clear, a delete or another slide needs no call here. Sending a slide restarts it.
let advance = null;   // { key, ms, startedAt, timer }
function armAdvance(item, index) {
  clearTimeout(advance?.timer);
  advance = null;
  const { slideSeconds, nextTimedSlide } = window.KairoServiceLogic;
  const slides = slidesFor(item);
  const sec = slideSeconds(item, slides[index], index);
  if (!sec || nextTimedSlide(slides.length, index, item.advanceLoop) == null) return;
  const key = `${item.id}:${index}`;
  advance = {
    key, ms: sec * 1000, startedAt: Date.now(),
    timer: setTimeout(() => {
      if (liveSlideKey !== key) return;
      const now = playlists.flatMap(p => p.items || []).find(it => it.id === item.id);   // another playlist may be open
      const next = now && nextTimedSlide(slidesFor(now).length, index, now.advanceLoop);
      if (next != null) sendSlide(now, next, { direct: true, source: 'timer' });
    }, sec * 1000),
  };
}

// How far the live slide's clock has run, for its card.
function advanceProgress(key) {
  return advance && advance.key === key ? { ms: advance.ms, elapsed: Date.now() - advance.startedAt } : null;
}

// The deck's or a slide's time changed: the slide on screen starts again with the new one.
function retimeLive(item) {
  if (!liveSlideKey?.startsWith(item.id + ':')) return;
  if (window.KairoServiceLogic.isTimedDeck(item) && followItemId === item.id && follower) stopFollower();
  armAdvance(item, Number(liveSlideKey.slice(item.id.length + 1)));
}

// Which of the item's slides is live, or -1.
const liveSlideOf = (item) => (liveSlideKey?.startsWith(item.id + ':') ? Number(liveSlideKey.slice(item.id.length + 1)) : -1);
// The slide on screen now stands at another place in its item: it stays the live one. An edit held for it moves with it, or Save
// would send the slide that now stands at the old place; its clock starts again.
function moveLiveTo(item, now) {
  const was = liveSlideOf(item);
  if (was < 0 || now < 0 || now === was) return;
  const timed = advance?.key === liveSlideKey;
  liveSlideKey = `${item.id}:${now}`;
  window.KairoLiveEdit?.rekey('slide', `${item.id}:${was}`, `${item.id}:${now}`, slideEditPush(item.id, now));
  if (timed) armAdvance(item, now);
}

// direct: skip Video director mode's staging (an explicit send, or a quick cut).
// A slide goes on the slide layer and nothing else: a verse up on the Bible layer stays, with the slide beneath it
// (owner, 26 Nov 2026: every output element owns its layer, the slide follower included).
// `source` says which route sent it: 'click' (the default: a click, Enter, a numbered point), 'next' (Next/Previous),
// 'follow' (the follower), 'find' (found from speech), 'timer' (its time ran out) or 'refresh' (the slide already up, sent again after an edit).
// A refresh never changes which slide is up, so it is not a move.
async function sendSlide(item, index, { auto = false, follow = false, direct = false, source = null } = {}) {
  const slide = slidesFor(item)[index];
  if (!slide) return;
  // Video director mode: a click stages the slide in Preview; Send to screen puts it on the Output.
  if (!auto && !follow && !direct && window.KairoVideoDirector?.stageSlide?.(item, index, () => slideSendBody(item, index))) return;
  slidesSent++;
  const wasLive = liveSlideKey;
  const sentAs = source || (follow ? 'follow' : auto ? 'find' : 'click');
  if (sentAs !== 'refresh') { lastSlideMoveAt = Date.now(); lastMoveByHand = !auto && sentAs !== 'timer'; }
  liveSlideKey = `${item.id}:${index}`;
  window.dispatchEvent(new Event('kairo-live-changed'));
  if (sentAs !== 'refresh') { window.KairoLighting?.onSlide(item, index, wasLive); window.KairoMidiOut?.onSlide(item, index, wasLive); }
  if (sentAs !== 'refresh') armAdvance(item, index);
  // Keep the follower in step with what's actually on screen.
  if (window.KairoServiceLogic.isTimedDeck(item)) {
    if (follower) stopFollower();
  } else if (item.type === 'song') {
    if (autoFollow && (!follower || followItemId !== item.id)) startFollower(item, index);
    else if (follower && followItemId === item.id && !followerAdvancing) followFrom(item, index);
  } else if (sermonFollowEligible(item)) {
    if (autoFollow && (!follower || followItemId !== item.id)) startFollower(item, index);
    else if (follower && followItemId === item.id && !followerAdvancing) follower.resync(index);
    // Any other way this slide went up (a click, a numbered point, its scripture): the engine follows on from it.
    if (follower && followItemId === item.id && !engineMoving && sentAs !== 'refresh') engineDeck('/at', { index });
  } else if (follower) {
    stopFollower(); // this item has nothing for either follower to track
  }
  renderFollowHud(follower ? follower.snapshot() : null);
  moveLiveMarks();
  const full = document.getElementById('svc-fullscreen');
  // A move never redraws the page under someone typing in it.
  // Nor a click into the words of the slide being sent: the redraw would take the caret away.
  const typing = full?.contains(document.activeElement) && document.activeElement.isContentEditable;
  if (activeItemId === item.id && full && !full.classList.contains('hidden') && !typing) renderFlowView(item);
  // Resolved (not just kicked off) — this is the actual live output, so it
  // must carry the real translation rather than sending blank and letting
  // a later re-render catch up. (The same content staging shows in Preview: slideSendBody.)
  const built = await slideSendBody(item, index);
  // Another slide was sent while this one waited for its translation (or this one was
  // deleted): the newer send owns the screen.
  if (!built || liveSlideKey !== `${item.id}:${index}`) return false;
  const look = built.look;
  if (item.type === 'song' && sentAs !== 'refresh') window.KairoSongUsage?.record(item);
  debugLog('send-slide', {
    itemId: item.id,
    itemType: item.type,
    themeId: item.themeId || null,
    resolvedLookId: look?.id || null,
    previewLookId: themeForItem(item)?.id || null,
    hasImage: !!slide.image,
    fit: item.type === 'image' ? (item.fit || 'contain') : null,
    hasText: !!(slide.text && slide.text.trim()),
    index,
    // who sent it: the operator's click, or Kairo (follower / finder / lookup)
    by: follow ? 'follower' : auto ? 'auto' : 'operator',
    source: sentAs,
  });
  try {
    const res = await fetchWithTimeout(`${SERVER}/api/service/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        look,
        auto,
        follow,
        next: built.next,
        verse: built.verse,
      }),
    });
    // fetch only rejects on network-level failure — a 4xx/5xx (e.g. an
    // oversized image tripping the body-size cap, or a stale auth token)
    // resolves normally and was silently swallowed as "sent" with nothing
    // ever reaching the display and no error anywhere to explain why.
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try { msg = kairoErrorText(await res.json(), msg); } catch {}   // no JSON body: the status says it
      throw new Error(msg);
    }
    return true;
  } catch (err) {
    debugLog('send-slide-error', { itemId: item.id, message: err.message });
    // It never reached the screen: the live highlight goes back to what is really up.
    // (The problem strip already says the send didn't work.)
    if (liveSlideKey === `${item.id}:${index}`) {
      liveSlideKey = wasLive;
      moveLiveMarks();
      if (activeItemId === item.id && !document.getElementById('svc-fullscreen')?.classList.contains('hidden')) renderFlowView(item);
    }
    return false;
  }
}

// Cycle the CURRENTLY LIVE song slide's section label through the
// standard section set — a one-click fix for a wrong or
// missing auto-detected type (see slide_import.js's own SECTION_LABEL_RE,
// applied at import time), right where the operator is already looking,
// rather than a trip back into the song editor. Entry point for app.js's
// live-preview section badge (window.KairoService.cycleSectionLabel,
// exposed below) — the badge click itself lives in app.js since that's
// where the preview DOM is, but playlists/liveSlideKey/slidesFor/
// sendSlide are all private to this file's own closure.
//
// Session-only: updates the in-memory item and re-sends so the live
// output picks it up immediately; does NOT write back to the Song
// Library — a real per-song edit still belongs in the editor, this is
// for "the import guessed wrong, fix it now" during a live service.
const SECTION_CYCLE = ['Verse', 'Chorus', 'Refrain', 'Solo', 'Pre-Chorus', 'Bridge', 'Tag', 'Intro', 'Outro'];
// sectionTypeClass comes from client_common.js (shared with app.js).
function cycleSectionLabel() {
  if (!liveSlideKey) return;
  const [itemId, idxStr] = liveSlideKey.split(':');
  const item = playlists.flatMap(p => p.items || []).find(it => it.id === itemId);
  if (!item || item.type !== 'song') return;
  const idx = Number(idxStr);
  const slide = slidesFor(item)[idx];
  if (!slide || slide.blockIndex == null) return;
  const block = item.blocks[slide.blockIndex];
  if (!block) return;
  const currentBase = String(block.label || '').trim().toLowerCase().replace(/[^a-z]/g, '');
  let nextIdx = 0;
  if (currentBase) {
    const i = SECTION_CYCLE.findIndex(s => currentBase.startsWith(s.toLowerCase().replace(/[^a-z]/g, '')));
    nextIdx = i >= 0 ? (i + 1) % SECTION_CYCLE.length : 0;
  }
  block.label = SECTION_CYCLE[nextIdx];
  renderStack();
  sendSlide(item, idx, { auto: true, source: 'refresh' });
}

// A verse of a scripture passage (a deck with a slide for each verse) is on screen: Next and Previous step through the
// passage and stop at its ends, where the Bible's own step would run on into the verses after it.
function liveIsPassageVerse(ref) {
  const [id, idx] = String(liveSlideKey || '').split(':');
  const item = id && findItem(id);
  const slide = item && item.type === 'slides' ? slidesFor(item)[Number(idx)] : null;
  return !!(slide && slide.book && slide.reference === ref);
}

// The operator's Clear Slide/Clear All action (app.js's clearOutputLayer)
// wipes the real output and the top preview panel, but until this existed
// never told the PLAYLIST what happened — the slide's row/thumbnail in the
// Stack/Sidebar kept showing itself as "live" indefinitely after Clear,
// and the staged-deck list kept wrongly excluding that item from
// auto-lookup's candidate pool since it still thought it was live. Also
// stops a follower tracking the now-cleared item, same as removeItem —
// nothing is live for it to sync position against anymore.
// keepFollower: a Bible verse went off with no slide under it. The speaker is still in the deck, so the
// follower keeps its place and the next slide it hears goes up (it used to stop here and never advance again).
// This window's own clears on their way to the screens, each with the slides sent before it.
let slidesSent = 0;
const clearsAsked = [];
const slideClearAsked = () => clearsAsked.push(slidesSent);
const slideClearFailed = () => clearsAsked.pop();
// The slide layer was cleared (the message every window gets). A slide sent since this window asked is on its way up and stays live.
function onSlideCleared() {
  if (clearsAsked.length && slidesSent > clearsAsked.shift()) return;
  clearLive();
}
function clearLive({ keepFollower = false } = {}) {
  if (!keepFollower) songToShow = null;   // cleared by the operator: a song waiting to go up stays down
  if (!liveSlideKey) return;
  noteCleared();
  liveSlideKey = null;
  window.dispatchEvent(new Event('kairo-live-changed'));
  // A sermon deck keeps being followed after a Clear: the speaker is still in it and the next point goes up.
  const followedItem = follower && itemAnywhere(followItemId);
  if (followedItem && followedItem.type === 'slides') keepFollower = true;
  if (keepFollower && follower) renderFollowHud(follower.snapshot());
  else if (follower) stopFollower(); // already calls renderFollowHud(null) internally
  else renderFollowHud(null);
  moveLiveMarks();
  renderSidebar();
}

async function awaitTranslatedText(item, slide) {
  const lang = effectiveTranslateTo(item);
  if (!lang || !themeNeedsTranslation(themeForItem(item))) return '';
  const key = translationCacheKey(lang, slide);
  const cached = translationCache.get(key);
  if (cached) return cached;
  if (!slide.text && !(slide.book && slide.chapter && slide.verse)) return '';
  try {
    const r = await fetchWithTimeout(`${SERVER}/api/translate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: slide.text || '', lang, book: slide.book, chapter: slide.chapter, verse: slide.verse }),
    });
    const d = await r.json();
    if (!d.ok) throw new Error(kairoErrorText(d, 'Translation failed'));
    translationCache.set(key, d.text || '');
    return d.text || '';
  } catch {
    // Silent — same reasoning as getTranslatedText's catch above: a live
    // service shouldn't get interrupted by a translation miss, it should
    // just send without the right-hand panel filled in.
    return '';
  }
}

// Move the live slide forward/back within whichever item is currently on
// air. If nothing is live yet, starts the active/expanded item at its first
// slide instead of doing nothing.
// direct: a remote command (OSC) moves the live slide itself, never through Preview. In Video director
// mode a plain Next/Previous inside a SONG that is live moves the live slide directly (singing along needs
// speed); any other slide is staged in Preview, stepping from the one already staged.
function advanceLiveSlide(delta, { direct = false } = {}) {
  if (!service) return;
  if (!liveSlideKey) {
    const item = activeItem();
    const slides = item ? slidesFor(item) : [];
    if (slides.length) sendSlide(item, 0, { direct });
    return;
  }
  const staged = !direct && window.KairoVideoDirector?.stagedSlideKey?.();
  const baseKey = staged || liveSlideKey;
  const sep = baseKey.lastIndexOf(':');
  const itemId = baseKey.slice(0, sep);
  const idx = parseInt(baseKey.slice(sep + 1), 10);
  const item = findItem(itemId);
  if (!item) return;
  const slides = slidesFor(item);
  if (!slides.length) return;
  const next = Math.max(0, Math.min(slides.length - 1, idx + delta));
  if (next === idx) return;   // already at the edge
  // A live song steps live; so does a remote command.
  sendSlide(item, next, { source: 'next', direct: direct || (item.type === 'song' && !staged && liveSlideKey.startsWith(item.id + ':')) }); // also refreshes Flow's "live" highlight if it's open
}

// ── MIDI note map ──────────────────────────────────────────────────────────
// A note of the MIDI note map (kairo-server midi.rs) with its velocity as the number, 1-based, as the
// operator's own click. The choose notes only choose what the
// put-up note acts on (choose playlist 2, choose item 4, put up slide 1), numbered as the playlist
// switcher and the playlist list them; with no item chosen, put up acts on the item open. The clears
// arrive as remote actions.
let midiChosenItemId = null;
function onMidiMap(msg) {
  const n = Math.round(Number(msg && msg.n)) || 0;
  const miss = (what) => debugLog('midi-map-miss', { action: msg && msg.action, n, what });
  switch (msg && msg.action) {
    case 'band-next': return bandStep(1);
    case 'band-prev': return bandStep(-1);
    case 'select-playlist': {
      const p = playlists[n - 1];
      if (!p) return miss('playlist');
      midiChosenItemId = null;
      switchPlaylist(p.id);
      return;
    }
    case 'select-item': {
      const item = ((service && service.items) || [])[n - 1];
      if (!item) return miss('item');
      midiChosenItemId = item.id;
      focusInStack(item.id);
      return;
    }
    case 'trigger-slide': {
      const items = allItems();
      const item = items.find(i => i.id === midiChosenItemId) || items.find(i => i.id === activeItemId);
      if (!item) return miss('chosen item');
      if (!slidesFor(item)[n - 1]) return miss('slide');
      sendSlide(item, n - 1, { direct: true });
      return;
    }
    case 'trigger-macro':
      window.KairoMacros?.runIndex?.(n);
      return;
  }
}
