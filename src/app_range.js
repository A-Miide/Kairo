'use strict';

// ── Range navigation bar (docked below live screen) ────────────────────────
const rangeNavBar   = document.getElementById('range-nav-bar');
const rangeNavLabel = document.getElementById('range-nav-label');
const rangeNavRef   = document.getElementById('range-nav-ref');

// Previous / Next under the monitor, whenever a verse is up (owner, 2026-10-30), not only in a range:
// the server steps from the verse on screen, across a chapter's end; Next inside a range moves it.
// A slide on screen instead (owner, 2026-10-30): the same two buttons step the deck, as the
// Next/Previous slide shortcuts do.
let rangeOn = null;        // { current, total, next } while a cited range runs
let screenVerseRef = '';   // the Bible verse on screen, '' when none
let screenSlide = null;    // { label } while a slide is on screen
// The Bible layer is up, and the slide sent beneath it meanwhile (the slide layer is its own layer: the preview and the
// verse bar keep the verse, and the slide shows again when the verse comes down).
let bibleLayerUp = false;
let slideBeneathVerse = null;
// The last slide sent and not cleared: Clear Bible shows it again whether it went up before the verse or under it.
let slideLayerMsg = null;
function renderVerseBar() {
  KairoRelated.screen(screenVerseRef);
  if (!rangeNavBar) return;
  // Always there under the monitor (owner, 2026-10-30): with nothing on screen, the buttons rest.
  // What is on screen leads (owner, 2026-11-04): a slide, or a verse put up by hand in the middle
  // of a passage, steps itself; the passage's count shows while one of its verses is up.
  const slide = screenIsSlide();
  const idle = !rangeOn && !screenVerseRef && !slide;
  rangeNavBar.style.display = 'flex';
  rangeNavBar.classList.toggle('is-idle', idle);
  for (const id of ['verse-prev-btn', 'range-next-btn']) { const b = document.getElementById(id); if (b) b.disabled = idle; }
  // Which part of a long verse is up, in a theme that shows it in parts.
  const at = versePart(), part = at && at.parts > 1 ? `${at.part + 1}/${at.parts}  ` : '';
  const counted = !!rangeOn && !slide && (!screenVerseRef || rangeRefs.has(screenVerseRef));
  if (rangeNavLabel) rangeNavLabel.textContent = idle ? 'No verse or slide' : counted ? `${part}Verse  ${rangeOn.current} / ${rangeOn.total}` : slide ? (screenSlide.label || 'Slide') : part + screenVerseRef.replace(/(\d)-(\d)/, '$1\u2013$2');
  if (rangeNavRef) rangeNavRef.textContent = counted ? (rangeOn.next ? `→ ${rangeOn.next.reference}` : 'Last verse') : '';
  document.getElementById('verse-prev-btn')?.setAttribute('title', slide ? 'Previous slide' : 'Previous verse');
  document.getElementById('range-next-btn')?.setAttribute('title', slide ? 'Next slide' : 'Next verse');
}
function screenIsSlide() { return !screenVerseRef && !!screenSlide; }
// A long verse goes up in parts in a numbered theme (numbered_slide.js): Next shows its next part, then the next verse; Back the
// other way. Any other theme shows it whole. `liveVerse`: the verse message on screen.
let liveVerse = null;
function versePart() {
  const v = liveVerse?.verses?.[0];
  if (!v || (!screenVerseRef && !rangeOn)) return null;
  const said = { verse: v.text || '', reference: v.reference || '' }, looks = liveVerse.look ? [liveVerse.look] : outputLooksInUse();
  return { v, part: v.slideStyle?.__part || 0, parts: Math.max(1, ...looks.map(l => KairoNumbered.pagesOf(l, said, v.slideStyle))) };
}
function stepVersePart(dir) {
  const at = versePart(), to = at ? at.part + dir : -1;
  if (!at || to < 0 || to >= at.parts) return false;
  sendVerseToServer({ ...at.v, slideStyle: { ...at.v.slideStyle, __part: to } }, liveVerse.look || null, { direct: true });
  return true;
}
// The themes the screens that are on show scripture in; the main one's while none is.
function outputLooksInUse() {
  const map = outputThemeMap(sentSettings()), on = [...displayOutputs().map(o => ({ ...o, type: 'display' })), ...ndiOutputs().map(o => ({ type: 'ndi', id: o.id, raw: o })), ...syphonOutputs().map(o => ({ type: 'syphon', id: o.id, raw: o }))].filter(isOutputEnabled);
  const used = on.map(o => looks.find(l => l.id === map[o.id])).filter(Boolean);
  return used.length ? used : [primaryOutputLook()].filter(Boolean);
}
// Only the newest press acts on its answer: an earlier one answering late (a quick double Next)
// must not send its verse over the later one's.
let stepSeq = 0;
// Next and Previous only move what is live now: the slide's deck or song, or the verse; they stop at its end and never go
// on to another playlist item (owner, 18 Dec 2026: a playlist is not always in service order). Nothing live: nothing.
// `direct` false: the arrow keys, which in Director mode stage a slide in Preview as they always have.
async function stepVerse(dir, { direct = true } = {}) {
  if (stepVersePart(dir)) return;
  if (screenIsSlide() || (screenVerseRef && window.KairoService?.liveIsPassageVerse?.(screenVerseRef))) {
    if (!window.KairoService?.liveSlideKey?.()) return;   // a slide sent from elsewhere: no deck here to step
    return window.KairoService.advanceLiveSlide(dir, { direct });
  }
  if (!rangeOn && !screenVerseRef) return;
  openChildrenOfScreen();
  const seq = ++stepSeq;
  readingStepAt = Date.now();
  try {
    const r = await fetch(`${SERVER}/api/verse/step`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dir }) });
    const d = await r.json();
    if (seq !== stepSeq) return;
    if (!d.ok) return toast(d.reason || 'Could not move', 'error');
    // Back inside a range: sent as the range card's Send does, so the range stays.
    if (d.inRange && d.send) {
      showInViewer([d.send], 'direct', 1.0);
      sendVerseToServer(d.send, null, { direct: true });
      syncRangeJumpIfNeeded(d.send);
    }
  } catch (err) { toast('Cannot reach server — is it running?', 'error'); }
}
renderVerseBar();
// One step per press. Cmd+→ reaches here twice (the menu accelerator and the in-app hotkey), and a
// held key repeats: presses closer than STEP_GAP_MS to the last one are dropped, and each dropped
// one restarts the wait, so holding the key steps once.
const STEP_GAP_MS = 250;
function stepGate() {
  let last = 0;
  return () => { const now = Date.now(), ok = now - last >= STEP_GAP_MS; last = now; return ok; };
}
const nextGate = stepGate(), prevGate = stepGate();
// → and ← step what is live from any tab, as the buttons do (⌘→ and ⌘← do the same, app_startup.js). Not while typing or with a
// dialog open (liveKeysBlocked), and not where the arrows already mean something: a control that handled them.
function arrowsAreFree(e) {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
  if (e.target?.closest?.('[role="slider"], [role="listbox"], [role="tablist"], [role="radiogroup"], [role="menu"]')) return false;
  return !liveKeysBlocked(e.target);
}
document.addEventListener('keydown', (e) => {
  const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (!dir || !arrowsAreFree(e)) return;
  e.preventDefault();
  if ((dir > 0 ? nextGate : prevGate)()) stepVerse(dir, { direct: false });
});
document.getElementById('range-next-btn')?.addEventListener('click', () => { if (nextGate()) stepVerse(1); });
document.getElementById('verse-prev-btn')?.addEventListener('click', () => { if (prevGate()) stepVerse(-1); });
// End Range, in the menu, a shortcut, a macro or a remote: no button for it under the monitor (owner, 21 Dec 2026).
async function endRange() {
  try {
    await fetch(`${SERVER}/api/range/clear`, { method: 'POST' });
  } catch (err) { toast('Cannot reach server — is it running?', 'error'); }
}

// After a reconnect the server re-sends the range only if one is still running (hub.rs catch_up):
// forget the old one now, and finish its cards if nothing came back.
let rangeCheckTimer = null;
function rangeAfterReconnect() {
  rangeOn = null;
  renderVerseBar();
  clearTimeout(rangeCheckTimer);
  rangeCheckTimer = setTimeout(() => { if (!rangeOn && rangeRefs.size) handleRangeState({}); }, 2000);
}

function handleRangeState({ remaining, total, next }) {
  // Range complete — hide nav bar, convert range cards to regular history
  // cards (keep them visible, just strip the range-specific styling).
  if (!remaining || !total) {
    rangeOn = null;
    renderVerseBar();
    currentDisplayCard?.querySelectorAll('.range-verse-card').forEach(el => {
      el.classList.remove('range-verse-card', 'range-chapter-card', 'range-active', 'range-queued');
      // Strip the blue range badge tint so it looks like a normal history card
      el.querySelector('.range-book-badge')?.classList.remove('range-book-badge');
    });
    // A second "no range" (the range cleared after it had already finished)
    // must not wipe the passage that just finished — its last verse, sent a
    // moment later, would jump to the top.
    if (rangeRefs.size) finishedRangeRefs = rangeRefs;
    rangeRefs = new Set();
    return;
  }

  // Show and update the nav bar docked below the live screen
  rangeOn = { current: total - remaining, total, next }; // verses already shown (1-based)
  renderVerseBar();
}

// ── Range verse display ─────────────────────────────────────────────────────
// Called once when a range is first set — renders all verses into history grid
// with the active one highlighted. Subsequent 'range-active' events just shift
// the highlight as the sermon advances through the range.

let rangeBuild = 0;        // the passage handleRangeVerses is placing (a newer call supersedes it)
let rangeActiveRef = '';  // the verse the passage being read has reached
async function handleRangeVerses({ verses, activeRef }) {
  if (!currentDisplayCard || !verses?.length) return;

  // Same range re-announced (e.g. repeated broadcast): keep the existing
  // cards and just move the highlight — tearing down and rebuilding every
  // card is a visible flicker for verses already on screen.
  const existingRange = [...currentDisplayCard.querySelectorAll('.range-verse-card')].map(el => el.dataset.ref);
  if (existingRange.length === verses.length && existingRange.every((r, i) => r === verses[i].reference)) {
    handleRangeActive(activeRef);
    return;
  }
  const heldRange = currentDisplayCard.querySelector('.range-chapter-card')?._rangeVerses;
  if (heldRange && heldRange.length === verses.length && heldRange.every((x, i) => x.reference === verses[i].reference)) {
    handleRangeActive(activeRef);
    return;
  }

  // Mark all range refs so showInViewer dedup doesn't fight us
  rangeRefs = new Set(verses.map(v => v.reference));
  finishedRangeRefs = new Set();
  rangeActiveRef = activeRef;
  const build = ++rangeBuild;

  // Clear placeholders
  currentDisplayCard.querySelectorAll('.display-empty, .cs-queue-empty').forEach(el => el.remove());

  // A previous passage's cards stay, as ordinary history (as when a passage finishes): a new
  // passage called before it ended took them off the list (owner, 2026-10-30).
  currentDisplayCard.querySelectorAll('.range-verse-card').forEach(el => {
    el.classList.remove('range-verse-card', 'range-chapter-card', 'range-active', 'range-queued');
    el.querySelector('.range-book-badge')?.classList.remove('range-book-badge');
  });

  // Remove any existing sent/queue cards whose refs overlap with this range
  // (prevents duplicates when preacher calls a range that includes already-sent verses)
  if (rangeRefs.size) {
    currentDisplayCard.querySelectorAll('[data-ref]').forEach(el => {
      if (rangeRefs.has(el.dataset.ref)) el.remove();
    });
  }

  // Only a range that is its whole chapter ("Romans 8") is one card; "John 1 verses 3 to 7", or a
  // range of twenty, is a card per verse (owner, 2026-11-04). Telling them apart takes the
  // chapter's length, asked for only when the range starts at verse 1 and runs unbroken.
  const Q = window.KairoQueueOrder;
  const whole = !!Q?.isWholeChapter(verses, verses.length)
    && Q.isWholeChapter(verses, (await chapterVerses(verses[0].book, verses[0].chapter)).length);
  if (build !== rangeBuild) return;   // another passage was called meanwhile
  activeRef = rangeActiveRef;

  if (whole) {
    // Like a single verse called, from verse 1: one card, the chapter folded under it, the card
    // following the reading. The chapter's own card from an earlier call gives way to it.
    chapterCardOf(verses[0])?.remove();
    const first = verses.find(v => v.reference === activeRef) || verses[0];
    const card = buildRangeCard(first, true);
    card.classList.add('range-chapter-card');
    card._rangeVerses = verses;
    addChapterToggle(card, first, verses.length);
    currentDisplayCard.insertBefore(card, currentDisplayCard.firstChild);
  } else {
    // Insert all range cards at the top, in their natural order. A single
    // insertBefore(fragment, firstChild) preserves the fragment's own child
    // order at the insertion point — unlike prepending nodes one at a time,
    // this does NOT need reversing to land verse 1 first; reversing here was
    // what put whole-chapter searches on screen highest-verse-first.
    // The passage's cards are one block (data-block): it moves as one and never splits.
    const fragment = document.createDocumentFragment();
    let lastChapter = '';
    for (const v of verses) {
      const card = buildRangeCard(v, v.reference === activeRef);
      card.dataset.block = String(build);
      if (`${v.book} ${v.chapter}` !== lastChapter) addChapterToggle(card, v);
      lastChapter = `${v.book} ${v.chapter}`;
      fragment.appendChild(card);
    }
    currentDisplayCard.insertBefore(fragment, currentDisplayCard.firstChild);
  }
  dropSuggestionsCoveredByQueue();

  // Update live preview to the active verse.
  const active = verses.find(v => v.reference === activeRef) || verses[0];
  if (active) previewIsBible = true;
  if (active) noteWordsOnScreen(cleanVerseText(active.text), active.reference, null);
  // Waiting on the chapter's length, the verse may already be up: its card is LIVE now.
  if (screenVerseRef) markLiveInQueue(screenVerseRef);
}

function handleRangeActive(activeRef) {
  if (!currentDisplayCard || !activeRef) return;
  rangeActiveRef = activeRef;
  // The chapter's one card shows the verse the reading has reached, where it is; its open list
  // moves along (chapterChildrenFollow).
  const chapterCard = currentDisplayCard.querySelector('.range-chapter-card');
  if (chapterCard) {
    const verse = chapterCard._rangeVerses.find(x => x.reference === activeRef);
    if (!verse) return;
    showVerseOnCard(chapterCard, verse);
    previewIsBible = true;
    noteWordsOnScreen(cleanVerseText(verse.text), verse.reference, null);
    return;
  }
  currentDisplayCard.querySelectorAll('.range-verse-card').forEach(card => {
    const isActive = card.dataset.ref === activeRef;
    card.classList.toggle('range-active', isActive);
    card.classList.toggle('range-queued', !isActive);
  });
  // Update live preview
  const activeCard = currentDisplayCard.querySelector(`.range-verse-card[data-ref="${activeRef}"]`);
  if (activeCard) {
    const refEl  = activeCard.querySelector('.lvc-ref');
    const textEl = activeCard.querySelector('.lvc-text');
    previewIsBible = true;
    if (textEl) noteWordsOnScreen(textEl.textContent, refEl?.textContent || '', null);
  }
}

function buildRangeCard(v, isActive) {
  const card = document.createElement('div');
  card.dataset.ref = v.reference;
  card.dataset.at = String(Date.now());
  card.dataset.translatedText = v.translatedText || '';
  card.className   = 'range-verse-card locked-verse-card' + (isActive ? ' range-active' : ' range-queued');

  const abbr = refToBadgeAbbr(v.reference);

  card.innerHTML = `
    <div class="history-book-badge range-book-badge">${escapeHtml(String(abbr || ''))}</div>
    <div class="history-card-content">
      <div class="lvc-ref">${escapeHtml(String(v.reference || ''))}</div>
      <div class="lvc-text">${escapeHtml(cleanVerseText(v.text || v.kjv_text || ''))}</div>
    </div>
    <div class="lvc-actions">
      <button class="lvc-send-btn" title="Send to screen">Send</button>
    </div>
  `;

  // The verse the card shows now (a whole chapter's card follows the reading: showVerseOnCard).
  card._verse = v;
  const sendBtn = card.querySelector('.lvc-send-btn');
  sendBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const cur = card._verse;
    showInViewer([cur], 'direct', 1.0);
    // A verse of the range already on screen: straight out in Director mode too, as the range's Next.
    sendVerseToServer(cur, null, { direct: true });
    syncRangeJumpIfNeeded(cur);
  });

  wireDoubleClickSend(card, () => {
    const cur = card._verse;
    updateViewerDisplay(cur);   // update preview only — card stays in place
    sendVerseToServer(cur, null, { direct: true });
    syncRangeJumpIfNeeded(cur);
    card.classList.add('sent-pulse');
    setTimeout(() => card.classList.remove('sent-pulse'), 600);
  }, () => sendVerseToServer(card._verse), { singleSends: true });

  return card;
}

// Despite the name, this is the shared "push this verse everywhere" call
// for every manual send in the app (Candidates, Live Queue, range cards,
// direct search hits — 6 call sites). It used to hit ONLY
// an old send endpoint that only ever pushed to one outside app. Nothing about a manual send ever reached KAIRO's own
// external display window (display.html), which only updates via the
// server's 'detection' WS broadcast — the exact thing this endpoint never
// sent. Real incident: double-clicking a verse (or clicking Send) updated
// the operator's own local preview, but the actual output
// screen just sat on whatever the last automatic detection or Next/
// Previous range-advance had put there, because those are the only paths
// that were ever wired to /api/service/send's broadcast.
//
// /api/service/send does the full job (broadcasts 'detection' with
// method:'service' AND calls sendToOutputs, which covers
// OBS too) — same endpoint the Playlist/Send-slide flow already used
// correctly. method:'service' is deliberate: showInViewer() skips its
// Live-Queue-list bookkeeping for that method, since the caller here
// already did that update directly and locally before this call — the
// broadcast only needs to reach OTHER surfaces (the real display window),
// not redundantly re-touch the panel that triggered the send.
// Media Bin "set as background" for Bible mode (see service.js's Media
// Bin) — scripture has no discrete "item" to hang a per-slide bgMedia
// override on the way a Slides/Timer entry does (buildSyntheticLook,
// above), so this applies to whichever theme is currently assigned to the
// primary output for scripture instead. Only takes effect starting with
// the NEXT manual send below — sendVerseToServer is "the shared 'push this
// verse everywhere' call for every manual send" per its own comment (Send
// button, double-click, Candidates promote, range cards, direct search
// hits), so this reaches all of those. It does NOT reach the fully-
// automatic live-listening path, which broadcasts through the server's own
// detection pipeline and relies on the display window's own stored theme
// rather than a look sent per-request — a real limitation of this
// interpretation, not yet covered.
// True when it reached the screen (a refused or unanswered send is reported by problems.js).
async function sendVerseToServer(verse, look = null, _opts = null) {
  try {
    const r = await fetch(`${SERVER}/api/service/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ verse, look }),
    });
    return r.ok;
  } catch { return false; }   // problems.js has logged it, and lit the dot
}
