'use strict';

let lastCounted = { ref: null, at: 0 };

// Update only the viewer display (preview panel) without touching queue order.
// Use this for dblclick on already-queued cards so they don't reorder.
function updateViewerDisplay(v) {
  previewIsBible = isBibleVerse(v);
  noteWordsOnScreen(cleanVerseText(v.text), v.reference, null);
}

// In Director mode a verse that is only staged isn't on screen yet: the live preview (which
// NDI/Syphon follow), the LIVE marks, the Live Queue and the sermon notes wait until Send
// puts it there (video_director.js holdViewer / takeVerse).
function showInViewer(verses, method, topScore, correctedFrom = null) {
  if (window.KairoVideoDirector?.holdViewer?.([verses, method, topScore, correctedFrom])) return;
  return showInViewerNow(verses, method, topScore, correctedFrom);
}
function showInViewerNow(verses, method, topScore, correctedFrom = null) {
  const v = verses[0];
  // A verse that was waiting as called goes up now: its called card gives way to the usual one.
  if (v?.reference) currentDisplayCard?.querySelector(`.called-waiting[data-ref="${CSS.escape(v.reference)}"]`)?.remove();
  previewIsBible = isBibleVerse(v);

  // What the senders that draw the words themselves, and the LIVE mark, follow.
  noteWordsOnScreen(cleanVerseText(v.text), v.reference, v.image || null);

  // A playlist send (song/slide deck/announcement/scripture item run from
  // the service) isn't a scripture detection — the Bible tab's Live Queue,
  // Candidates panel, and session stats below all exist to track auto-
  // detect/search activity specifically, not "whatever got sent from the
  // playlist". The live preview above still updates either way.
  if (method === 'service') return;

  // A scripture now covers the output; a live song/slide stays live underneath
  // (the server's output-layer rule — Clear Bible brings it back), so the
  // playlist keeps showing it as live and the operator's view doesn't change.

  // Auto-correction: strip the mis-cited row so it doesn't linger above the fix.
  if (correctedFrom) {
    const stale = currentDisplayCard?.querySelector(`[data-ref="${CSS.escape(correctedFrom)}"]`);
    stale?.remove();
    const staleCand = queueList?.querySelector(`[data-ref="${CSS.escape(correctedFrom)}"]`);
    staleCand?.remove();
    // A corrected-away verse was never really part of the message.
    sessionVerses = sessionVerses.filter(x => x.ref !== correctedFrom);
  }

  // ── Live Queue — the single list of sent + queued verses ──
  if (currentDisplayCard) {
    const isEmpty = currentDisplayCard.querySelector('.display-empty, .cs-queue-empty');
    if (isEmpty) isEmpty.remove();

    const home = !rangeRefs.has(v.reference) && chapterCardOf(v);
    if (rangeRefs.has(v.reference)) {
      // Range verse auto-advancing — just shift the highlight
      handleRangeActive(v.reference);
    } else if (home) {
      placeChapterCard(home, v);
    } else if (v.book && currentDisplayCard.querySelector(`.locked-verse-card.children-open[data-book="${CSS.escape(v.book)}"][data-chapter="${v.chapter}"]`)) {
      // A verse of a chapter open under its card (chosen there, or stepped to): the list marks it;
      // a card of its own would push the open chapter down the queue (owner, 2026-10-30).
    } else if (finishedRangeRefs.has(v.reference) && currentDisplayCard.querySelector(`[data-ref="${CSS.escape(v.reference)}"]`)) {
      // The last verse of the passage that just finished: its card stays put
      // (see finishedRangeRefs); the LIVE mark follows it there.
    } else {
      finishedRangeRefs = new Set();
      // Regular sent verse — full-list dedup (not just top card). A passage
      // keeps reading order (queue_order.js placeInQueue): a verse already in
      // the passage at the top stays put, and the passage's next verse joins
      // the end of it instead of stacking above it.
      const cards = [...currentDisplayCard.querySelectorAll(':scope > [data-ref]')];
      const place = window.KairoQueueOrder?.placeInQueue(cards.map(el => el.dataset.ref), v.reference) || { action: 'top' };
      const anchor = place.action === 'after' ? cards[place.index].nextSibling : currentDisplayCard.firstChild;
      const existing = currentDisplayCard.querySelector(`[data-ref="${CSS.escape(v.reference)}"]`);
      if (existing?.dataset.block) {
        // A verse of an earlier passage called again: the passage comes up whole, in reading
        // order; the reading moving on inside it moves nothing.
        const block = [...currentDisplayCard.querySelectorAll(`:scope > [data-block="${existing.dataset.block}"]`)];
        if (!followsReading(v) && block[0] !== currentDisplayCard.firstElementChild) {
          existing.classList.remove('sent-pulse');
          void existing.offsetWidth;
          existing.classList.add('sent-pulse');
          const frag = document.createDocumentFragment();
          frag.append(...block);
          currentDisplayCard.insertBefore(frag, currentDisplayCard.firstChild);
        }
      } else if (existing) {
        existing.dataset.at = String(Date.now());
        // Already where it belongs (the top card, or in the passage) — nothing
        // to change; re-pulsing or re-inserting it only makes an on-screen verse flicker.
        if (place.action !== 'stay' && existing !== anchor && existing.nextSibling !== anchor) {
          existing.classList.remove('sent-pulse');
          void existing.offsetWidth;
          existing.classList.add('sent-pulse');
          currentDisplayCard.insertBefore(existing, anchor);
        }
      } else {
        const card = buildQueueRow(v, method, correctedFrom);
        // Read on past a passage's last verse, the verse is a card of that passage.
        if (place.action === 'after' && cards[place.index].dataset.block) {
          card.dataset.block = cards[place.index].dataset.block;
          card.querySelector('.lvc-children-toggle')?.remove();
        }
        currentDisplayCard.insertBefore(card, anchor);
        // Trim to keep session manageable (50 entries)
        const children = currentDisplayCard.children;
        if (children.length > 50) {
          const frag = document.createDocumentFragment();
          while (children.length > 50) frag.appendChild(children[children.length - 1]);
          // frag is discarded, removing all excess elements in one reflow
        }
      }
    }
  }

  // One send can arrive twice (typed here, then echoed by the server): it is counted and noted once.
  const echo = v.reference === lastCounted.ref && Date.now() - lastCounted.at < 3000;
  lastCounted = { ref: v.reference, at: Date.now() };
  if (!echo) verseCount++;
  if (verseCountEl) verseCountEl.textContent = verseCount;
  // Measured accuracy of the kind of match (server accuracy.rs); a verse put up by hand has none.
  if (v.accuracy && !echo) {
    confidenceSum += v.accuracy;
    confidenceCount++;
    const avg = confidenceSum / confidenceCount;
    if (avgConfidenceEl) avgConfidenceEl.textContent = (avg * 100).toFixed(0) + '%';
  }
  // A cited range counts as every verse of it (the notes list "Matthew 6:6-8").
  const sentAt = Date.now(), sentTime = new Date().toLocaleTimeString();
  for (const x of echo ? [] : (verses.length > 1 ? verses : [v])) sessionVerses.push({ ref: x.reference, text: x.text, time: sentTime, at: sentAt });

  // ── Candidates panel stays candidates-only — auto-sent verses don't get
  // logged there. Previously every sent verse ALSO got written into the
  // Candidates panel (new record, or upgrading an existing suggestion card
  // green in place) as a permanent session log — the two panels showed
  // overlapping information and it wasn't clear which one to check for
  // "what's actually live" vs. "what's awaiting a decision". If this verse
  // was already sitting there as an unpromoted suggestion, it's no longer
  // a candidate now that it's live — remove it rather than leave a stale
  // (or now-misleading) card behind.
  if (queueList) {
    const existing = queueList.querySelector(`[data-ref="${CSS.escape(v.reference)}"]`);
    if (existing) existing.remove();
    dropSuggestionsCoveredByQueue();
  }
}

// What the Live Queue holds, as { ref, at } — for keeping Possible Matches
// from offering the same verse again (queue_order.js coveredByQueue).
function queuedVerses() {
  return [...(currentDisplayCard?.querySelectorAll(':scope > [data-ref]') || [])]
    .map(el => ({ ref: el.dataset.ref, at: Number(el.dataset.at) || 0 }));
}

// A verse that's now in the Live Queue isn't a possible match any more —
// nor, for a few minutes, is the same chapter:verse in its numbered sibling
// book (2 Corinthians 4:16 live, 1 Corinthians 4:16 offered at 93%).
function dropSuggestionsCoveredByQueue() {
  if (!queueList) return;
  const QO = window.KairoQueueOrder;
  if (QO) {
    const queued = queuedVerses(), now = Date.now();
    queueList.querySelectorAll('.cand-card[data-ref]').forEach(card => {
      if (QO.coveredByQueue(card.dataset.ref, queued, now)) card.remove();
    });
  }
  updateSuggestionCount();
}

// Owner, live, looking at the real panel: "hide anything less than 80" —
// Possible Matches was showing real but weak entries (Proverbs 4:7 75%,
// 1 John 4:5 79%) cluttering the panel. Deliberately a client-side display
// filter, not a server-side score-floor change: several server-side
// mechanisms (VERBATIM_MODERATE_IDF, the named-entity/contextual-scoped
// semantic floor, etc.) exist specifically to surface a weak-but-real match
// for a human to glance at — raising the SERVER floor to 80 would silently
// undo those tonight's earlier fixes were built for. This only hides them
// from the list; they're still detected and still logged.
const SUGGESTION_DISPLAY_MIN = 0.80;
// A paraphrase's score isn't a similarity: every offer gets the same 0.70 (the
// sure ones 0.90), so the 80 floor hid every ordinary paraphrase offer however
// good. Owner, 2026-10-16: show paraphrase cards from 70. Measured on the dev
// sermons with the wording rule (decide.rs PARAPHRASE_STANDS_ALONE_LEX). Just
// under 0.70: the server's f32 0.70 arrives here as 0.6999999881.
const PARAPHRASE_DISPLAY_MIN = 0.695;

function showInSuggestions(verses, method) {
  if (!queueList) return;
  queueList.querySelector('.display-empty')?.remove();

  const frag = document.createDocumentFragment();
  const queued = queuedVerses(), now = Date.now();
  const displayMin = method === 'paraphrase' ? PARAPHRASE_DISPLAY_MIN : SUGGESTION_DISPLAY_MIN;
  for (const v of verses) {
    if (v.similarity != null && v.similarity < displayMin) continue;
    if (queueList.querySelector(`[data-ref="${CSS.escape(v.reference)}"]`)) continue;
    // Already live in the Live Queue (showInViewer's own dedup, lines above,
    // only removes an EXISTING candidate card when something NEW goes live —
    // it can't help the reverse: a re-detection of a verse that's already
    // been live for a while, after enough time/narrative has passed that the
    // continuity gate no longer treats it as "sequential", landing here as a
    // seemingly-fresh candidate for something the operator is already
    // looking at. Real incident: re-reading Psalm 1:3 aloud a second time
    // (after the SAME_BOOK_WINDOW_MS gap) demoted straight back to
    // Candidates as "non-sequential" even though it was still the exact verse
    // on screen. Matches the owner's own framing: "if any from the candidate
    // already live, they shouldn't remain in candidate." The same goes, for a
    // few minutes, for its numbered-sibling look-alike (queue_order.js).
    if (currentDisplayCard?.querySelector(`[data-ref="${CSS.escape(v.reference)}"]`)) continue;
    if (window.KairoQueueOrder?.coveredByQueue(v.reference, queued, now)) continue;
    frag.appendChild(buildCandidateCard(v, method));
  }
  if (frag.childNodes.length) queueList.insertBefore(frag, queueList.firstChild);

  const queueChildren = queueList.children;
  if (queueChildren.length > 50) {
    const trimFrag = document.createDocumentFragment();
    while (queueChildren.length > 50) trimFrag.appendChild(queueChildren[queueChildren.length - 1]);
    // trimFrag is discarded, removing all excess elements in one reflow
  }
  updateSuggestionCount();
}

// A slide being read from a deck that isn't live, found in any playlist
// (the engine's slide finder, kairo-detect slides.rs). Offered like a verse;
// sending opens the deck where it lives, rings the slide and sends it (owner,
// 2026-10-17: "clicking to send can autoroute the ui to where that slide is").
// One card per file: a later slide of it moves the card on to that slide, so Go to slide opens the one being preached
// (owner, 20 Dec 2026). Like the list of likely songs, it holds still while the pointer is on it.
window.KairoSlideOffer = function (o) {
  if (!queueList || !o) return;
  const ref = `slide:${o.itemId}`;
  let card = queueList.querySelector(`[data-ref="${CSS.escape(ref)}"]`);
  if (card) {
    card._latest = o;
    card.dataset.at = String(Date.now());
    if (!card.matches(':hover') && !card.contains(document.activeElement)) card._show();
    return;
  }
  queueList.querySelector('.display-empty')?.remove();
  card = document.createElement('div');
  card.className = 'cand-card cand-slide';
  card.dataset.ref = ref;
  card.dataset.at = String(Date.now());
  card.innerHTML = `
    <div class="cand-row">
      <span class="cand-ref"></span>
      <span class="cand-badge conf-good" title="The playlist this slide is in"></span>
    </div>
    <div class="cand-text"></div>
    <div class="cand-actions">
      <button class="cand-send cand-primary cand-goto" title="Open this slide in its playlist, without putting it on the screen">Go to slide</button>
      <button class="cand-send cand-sendnow" title="Open this slide and put it on the screen">Send</button>
    </div>
  `;
  let shown = o;   // what the card says, and so what its buttons open
  card._latest = o;
  card._show = () => {
    shown = card._latest;
    card.querySelector('.cand-ref').textContent = shown.kind === 'song' ? `${shown.itemTitle} · Song` : `${shown.itemTitle} · Slide ${shown.index + 1}`;
    card.querySelector('.cand-badge').textContent = shown.playlistName || 'Playlist';
    card.querySelector('.cand-text').textContent = String(shown.text || '').replace(/\s+/g, ' ').trim();
  };
  card._show();
  card.addEventListener('pointerleave', () => card._show());
  const run = async (send) => {
    const at = shown;
    const ok = await window.KairoService?.openFound?.({ kind: 'slide', playlistId: at.playlistId, itemId: at.itemId, index: at.index }, { send });
    if (ok === false) window.kairoProblem?.(`${at.itemTitle} · Slide ${at.index + 1} is no longer in ${at.playlistName || 'its playlist'}.`, 'queue-missing-slide');
    card.remove();
    updateSuggestionCount();
  };
  card.querySelector('.cand-goto')?.addEventListener('click', () => run(false));
  card.querySelector('.cand-sendnow')?.addEventListener('click', () => run(true));
  wireDoubleClickSend(card, () => run(false));
  queueList.insertBefore(card, queueList.firstChild);
  updateSuggestionCount();
};

// Found online is a coloured globe, found in the library is the plain tag.
const SONG_GLOBE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.6 2.6 4 5.6 4 9s-1.4 6.4-4 9c-2.6-2.6-4-5.6-4-9s1.4-6.4 4-9z"/></svg>';
const songTag = (isOnline) => isOnline
  ? `<span class="cand-globe" role="img" aria-label="Found online" title="Found online, in a free lyrics database. Check the words before they go up.">${SONG_GLOBE}</span>`
  : '<span class="cand-badge conf-good" title="This song is in your library">In library</span>';

// The few songs it could be, from the first few sung words (service_follower.js listSongs): one card, kept up to date in its
// place, gone when there is nothing to list. It holds still while the pointer is on it, so a click lands on the song it was
// meant for.
const SONG_LIST_STAY_MS = 45000;
window.KairoSongList = function (songs) {
  if (!queueList) return;
  let card = queueList.querySelector('.cand-songs:not(.is-leaving)');
  if (card && (card.matches(':hover') || card.contains(document.activeElement) || card.classList.contains('is-busy'))) return;
  if (!songs.length) { if (card) dropSuggestionCard(card); return; }
  if (!card) {
    queueList.querySelector('.display-empty')?.remove();
    card = document.createElement('div');
    card.className = 'cand-card cand-slide cand-songs';
    card.dataset.stay = String(SONG_LIST_STAY_MS);
    queueList.insertBefore(card, queueList.firstChild);
  }
  card.dataset.at = String(Date.now());
  card._songs = songs;
  const showing = JSON.stringify(songs.map((s) => [s.title, s.artist, s.online, s.open]));
  if (card._showing === showing) return;
  card._showing = showing;
  card.innerHTML = `
    <div class="cand-row"><span class="cand-ref">Likely songs</span></div>
    <div class="cand-versions">
      ${songs.map((s, i) => `
        <div class="cand-version">
          <span class="cand-version-artist" title="${escapeHtml([s.title, s.artist].filter(Boolean).join(' · '))}">${escapeHtml(s.title)}${s.artist ? `<span class="cand-song-by"> · ${escapeHtml(s.artist)}</span>` : ''}</span>
          ${songTag(s.online)}
          <button class="cand-send" data-song="${i}" title="${s.open ? 'Open this song in its playlist' : s.online ? 'Save this song to the library and add it to the playlist' : 'Add this song to the playlist'}">${s.open ? 'Open' : 'Add'}</button>
        </div>`).join('')}
    </div>
  `;
  card.querySelectorAll('[data-song]').forEach((b) => b.addEventListener('click', async () => {
    const song = card._songs[Number(b.dataset.song)];
    card.classList.add('is-busy');
    card.querySelectorAll('button').forEach((x) => { x.disabled = true; });
    try { await song.add(); dropSuggestionCard(card); } catch {
      window.kairoProblem?.(`Couldn’t add ${song.title}.`, 'queue-add-song');
      card.classList.remove('is-busy');
      card.querySelectorAll('button').forEach((x) => { x.disabled = false; });   // the card stays, to try again
    }
  }));
  updateSuggestionCount();
};
// The song offered on its own card now, as its card names it ("" when none is).
window.KairoSongOffered = () => (queueList?.querySelector('.cand-song:not(.is-leaving)')?.dataset.ref || '').replace(/^song:/, '');

// A song heard that the library holds (service_follower.js feedSongIdentifier, song_identify.js). Offered like a verse: a tap adds
// it to the playlist, or adds it and puts it up; nothing is sent by itself.
window.KairoSongOffer = function (o) {
  if (!queueList || !o) return;
  const ref = `song:${(window.KairoSongIdentify ? window.KairoSongIdentify.normTitle(o.title) : o.title).replace(/\s+/g, '')}`;   // one card per song, whichever copy matched ("Waymaker", "Way Maker")
  if (queueList.querySelector(`[data-ref="${CSS.escape(ref)}"]`)) return;
  queueList.querySelector('.display-empty')?.remove();
  // One song at a time: what is being sung now takes the place of the song offered before it (a list of guesses is decision fatigue).
  queueList.querySelectorAll('.cand-song').forEach((old) => dropSuggestionCard(old));
  const online = !!o.online;
  const card = document.createElement('div');
  card.className = 'cand-card cand-slide cand-song';
  card.dataset.ref = ref;
  card.dataset.at = String(Date.now());
  // One button does the whole job.
  const versions = Array.isArray(o.versions) && o.versions.length > 1 ? o.versions : null;
  card.innerHTML = versions ? `
    <div class="cand-row">
      <span class="cand-ref">${escapeHtml(`${o.title} · ${versions.length} versions`)}</span>
    </div>
    <div class="cand-text">${escapeHtml(String(o.line || '').replace(/\s+/g, ' ').trim())}</div>
    <div class="cand-versions">
      ${versions.map((v, i) => `
        <div class="cand-version">
          <span class="cand-version-artist">${escapeHtml(v.artist || 'Unknown artist')}</span>
          ${songTag(v.online)}
          <button class="cand-send cand-add" data-version="${i}" title="${v.online ? 'Save this version to the library and add it to the playlist' : 'Add this version to the playlist'}">Add</button>
        </div>`).join('')}
    </div>
  ` : `
    <div class="cand-row">
      <span class="cand-ref">${escapeHtml(`${o.title}${o.artist ? ` · ${o.artist}` : ' · Song'}`)}</span>
      ${songTag(online)}
    </div>
    <div class="cand-text">${escapeHtml(String(o.line || '').replace(/\s+/g, ' ').trim())}</div>
    <div class="cand-actions">
      <button class="cand-send cand-primary cand-add" title="${online ? 'Save this song to the library and add it to the playlist' : 'Add this song to the playlist'}">${online ? 'Add to library and playlist' : 'Add to playlist'}</button>
    </div>
  `;
  const done = async (andSend, add) => {
    card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try { await add?.(andSend); } catch (err) {
      window.kairoProblem?.(`Couldn’t add ${o.title}.`, 'queue-add-suggestion');
      card.querySelectorAll('button').forEach((b) => { b.disabled = false; });   // the card stays, to try again
      return;
    }
    card.remove();
    updateSuggestionCount();
  };
  card.querySelectorAll('.cand-add').forEach((b) => b.addEventListener('click', () => done(false, versions ? versions[Number(b.dataset.version)].add : o.add)));
  queueList.insertBefore(card, queueList.firstChild);
  updateSuggestionCount();
};

// Purpose-built compact card for the Candidates panel
// Native 'dblclick' requires both clicks to land within the platform's own
// tight time+distance window — reliable in a plain browser tab, but real
// double-clicks in the packaged Tauri/WKWebView app were landing as two
// separate single clicks instead of one dblclick (same class of WebKit
// quirk as the drag-region compositing bug found earlier this session).
// This is a manual, more forgiving stand-in: two clicks on the SAME element
// within 500ms count as a double-click, regardless of the platform's own
// (stricter) dblclick detection. Ignores clicks on nested buttons — those
// already have their own single-click handlers.
// single: in Director mode a single click puts the verse on Preview (owner, 2026-10-19: a single click sends to
// Preview everywhere, a double-click to Preview and the Output). The normal screen keeps double-click only.
// singleSends (Live Queue cards): outside Director mode one click sends (owner, 19 Nov 2026: "single click here
// should send to screen"); the second click of a double-click sends nothing more.
function wireDoubleClickSend(el, handler, single, { singleSends = false } = {}) {
  let lastClickAt = 0;
  el.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    const now = Date.now();
    if (singleSends && !window.KairoVideoDirector?.isShown?.()) {
      if (now - lastClickAt >= 500) handler(e);
      lastClickAt = now;
      return;
    }
    if (now - lastClickAt < 500) {
      lastClickAt = 0;
      handler(e);
    } else {
      lastClickAt = now;
      if (single && window.KairoVideoDirector?.isShown?.()) single(e);
    }
  });
}

// method 'text' = a phrase/keyword search hit — the engine found the closest
// match(es) but isn't confident enough to call it a direct reference, so it
// lands here as a suggestion rather than auto-sending. Marked distinctly
// (a white edge) so it reads as "pick one of these", not "here's what's live" —
// visually different from fingerprint/context candidates, which are a
// passive by-product of the transcript rather than something explicitly
// searched for.
function buildCandidateCard(v, method, isSent = false) {
  // The percentage is how often this kind of match was right (server accuracy.rs), not the
  // engine's score, which only decides what is shown (SUGGESTION_DISPLAY_MIN above). A search hit
  // or a verse put up by hand isn't a detection and has no measured accuracy: no percentage.
  const pct  = v.accuracy != null ? Math.round(v.accuracy * 100) : null;
  const conf = pct != null ? pct + '%' : '';
  const tier = pct == null ? '' : pct >= 90 ? 'conf-high' : pct >= 80 ? 'conf-good' : pct >= 60 ? 'conf-mid' : 'conf-low';
  const isSearchHit = method === 'text' || method === 'search';

  const card = document.createElement('div');
  card.className = 'cand-card' + (isSent ? ' cand-sent' : '') + (isSearchHit ? ' cand-search' : '');
  card.dataset.ref = v.reference;
  card.dataset.at = String(Date.now());
  card.innerHTML = `
    <div class="cand-row">
      <span class="cand-ref">${escapeHtml(String(v.reference || ''))}</span>
      ${conf ? `<span class="cand-badge ${tier}">${conf}</span>` : ''}
    </div>
    <div class="cand-text">${escapeHtml(cleanVerseText(v.text || ''))}</div>
    <div class="cand-actions">
      <button class="cand-send">Send</button>
    </div>
  `;
  const sendBtn = card.querySelector('.cand-send');
  const sendThis = () => {
    // showInViewer now removes this card outright (Candidates is
    // candidates-only, no sent-item log) — no in-place "mark green" step
    // needed here anymore.
    showInViewer([v], method || 'direct', 1.0);
    sendVerseToServer(v);
  };
  sendBtn?.addEventListener('click', sendThis);
  // Promote used to mean "send to the viewer only" — a meaningless
  // distinction now that every output takes Kairo's picture (NDI/Syphon
  // and the rest, see Room → Screens). Send is the
  // only real action left.
  // Double-click anywhere on the card → same action as "Send", so
  // Candidates matches the Live Queue/range-card shortcut instead of being
  // the one surface where you have to hit the button precisely.
  // A double-click sends straight to the screen, even in Video director mode (where a single send stages).
  wireDoubleClickSend(card, () => { showInViewer([v], method || 'direct', 1.0); sendVerseToServer(v, null, { direct: true }); },
    () => { showInViewer([v], method || 'direct', 1.0); sendVerseToServer(v); });
  return card;
}

// Manually sending an arbitrary verse from the Live Queue (not the next
// sequential one) needs to tell the SERVER where the range now stands, not
// just update this client's own preview — the range nav bar's "N / total"
// count and "Next" target are driven by the server's own rangeCurrentVerse/
// rangeQueue, which showInViewer/sendVerseToServer never touch. Real
// incident: sending verse 8 out of a loaded 25-verse Matthew 1 range left
// the nav bar stuck reporting "3/25 → verse 4", disconnected from what was
// actually on screen. Only fires when the sent verse is actually part of
// the currently active range — a normal one-off citation has nothing to
// sync.
function syncRangeJumpIfNeeded(v) {
  if (!rangeRefs.has(v.reference)) return;
  fetch(`${SERVER}/api/range/jump-to`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ book: v.book, chapter: v.chapter, verse: v.verse }),
  }).catch(err => console.warn('[KAIRO] range jump-to failed:', err.message));
}

// ── A Live Queue verse's chapter, under its card (owner, 2026-10-30) ──────────
// Opened by its "Psalms 22" toggle, by itself the first time Previous/Next is pressed, or when
// another verse of the chapter is called. The whole chapter in a window about four lines tall,
// kept on the verse on screen (owner, 2026-11-04: the card never grows by itself); the verses on
// screen are marked as they change; a click sends one. A new passage going up closes the others.
// Closed by hand, it stays closed while the reading moves on.
var screenVerseNums = { book: '', chapter: 0, verses: [] };
const chapterCache = new Map();
async function chapterVerses(book, chapter) {
  const key = `${book} ${chapter}`;
  if (!chapterCache.has(key)) {
    chapterCache.set(key, fetch(`${SERVER}/api/lookup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ book, chapter: Number(chapter), verse: 1, verseEnd: 200 }) })
      .then(r => r.json()).then(d => d.results || []).catch((err) => { chapterCache.delete(key); kairoLogFailure('chapter-load', { key })(err); return []; }));   // asked again next time
  }
  return chapterCache.get(key);
}
function closeChapterChildren(card) {
  card.querySelector('.lvc-children')?.remove();
  card.classList.remove('children-open');
}
async function toggleChapterChildren(card, open) {
  const isOpen = card.classList.contains('children-open');
  if (open === undefined) open = !isOpen;
  if (!open) return closeChapterChildren(card);
  if (isOpen) return renderChapterChildren(card);
  card.classList.add('children-open');
  const box = document.createElement('div');
  box.className = 'lvc-children';
  box.addEventListener('click', (e) => e.stopPropagation());
  box.addEventListener('dblclick', (e) => e.stopPropagation());
  for (const ev of ['wheel', 'touchmove']) box.addEventListener(ev, () => listScrolledByHand(box), { passive: true });
  card.appendChild(box);
  box._verses = await chapterVerses(card.dataset.book, card.dataset.chapter);
  renderChapterChildren(card);
}
// The list never grows taller than the Live Queue can show below the card's own header
// (owner, 2026-11-05: the ten-line list ran past the bottom of the panel).
function fitChapterList(box) {
  const body = box?.closest('.cs-live-queue-body');
  const card = box?.closest('.locked-verse-card');
  if (!body || !card) return;
  const above = box.getBoundingClientRect().top - card.getBoundingClientRect().top;
  box.style.setProperty('--lvc-fit', `${Math.max(60, body.clientHeight - above - 16)}px`);
}
window.addEventListener('resize', () => document.querySelectorAll('.lvc-children').forEach(fitChapterList));
function renderChapterChildren(card) {
  const box = card.querySelector('.lvc-children');
  if (!box || !box._verses) return;
  fitChapterList(box);
  const all = box._verses;
  const here = screenVerseNums.book === card.dataset.book && String(screenVerseNums.chapter) === card.dataset.chapter ? screenVerseNums.verses : [];
  const centre = here[0] || Number((card.dataset.ref.match(/:(\d+)/) || [])[1]) || 1;
  box.replaceChildren(...all.map((v) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'lvc-child' + (here.includes(v.verse) ? ' on-screen' : here.length && v.verse < here[0] ? ' is-past' : '');
    row.title = `Send ${v.reference}`;
    const n = document.createElement('span'); n.className = 'lvc-child-num'; n.textContent = v.verse;
    const t = document.createElement('span'); t.className = 'lvc-child-text'; t.textContent = cleanVerseText(v.text || '');
    row.append(n, t);
    row.addEventListener('click', () => {
      // A verse of the passage being read goes up as the passage's own Send does, so its
      // position ("N / total", Next) follows. A chapter card holds one card for many verses.
      if (rangeRefs.has(v.reference)) {
        const held = card._rangeVerses?.find(x => x.reference === v.reference) || v;
        showInViewer([held], 'direct', 1.0);
        sendVerseToServer(held, null, { direct: true });
        syncRangeJumpIfNeeded(held);
        return;
      }
      handPick = v.reference;   // the card shows it where it is, as the reading moving on does
      sendReferenceToScreen(v.reference);
    });
    return row;
  }));
  // Scrolled inside the list only (not the page) to the verse on screen, else the card's verse;
  // not while the operator is scrolling it.
  if (Date.now() < (box._handUntil || 0)) return;
  const at = box.querySelector('.lvc-child.on-screen') || box.children[Math.max(0, centre - 1)];
  if (at) box.scrollTop = at.offsetTop - box.offsetTop - box.clientHeight / 2 + at.offsetHeight / 2;
}
// Scrolled by hand: the list grows to about seven lines (owner, 2026-11-05: ten hid what was above) and Kairo leaves its scroll alone for a few
// seconds; ten seconds untouched, it is four lines again, back on the verse (owner, 2026-11-04).
const LIST_HAND_PAUSE_MS = 4000, LIST_WIDE_MS = 10000;
function listScrolledByHand(box) {
  box.classList.add('is-wide');
  fitChapterList(box);
  box._handUntil = Date.now() + LIST_HAND_PAUSE_MS;
  clearTimeout(box._narrowTimer);
  box._narrowTimer = setTimeout(() => narrowChapterList(box), LIST_WIDE_MS);
}
function narrowChapterList(box) {
  if (!box) return;
  clearTimeout(box._narrowTimer);
  box._handUntil = 0;
  if (!box.classList.contains('is-wide')) return;
  box.classList.remove('is-wide');
  const card = box.closest('.locked-verse-card');
  if (card) renderChapterChildren(card);
}
// What's on screen changed: mark it in every open chapter; a new passage closes the others.
function chapterChildrenFollow(verses) {
  const v0 = verses?.[0];
  const bible = v0 && v0.book && v0.book !== 'Service' && v0.chapter > 0;
  // What is up: the first verse of what was sent; a range follows the reader a verse at a time.
  screenVerseNums = bible ? { book: v0.book, chapter: v0.chapter, verses: [v0.verse] } : { book: '', chapter: 0, verses: [] };
  currentDisplayCard?.querySelectorAll('.locked-verse-card.children-open').forEach((card) => {
    if (bible && card.dataset.book === v0.book && card.dataset.chapter === String(v0.chapter)) renderChapterChildren(card);
    else if (bible) closeChapterChildren(card);
  });
}
// The verse's chapter under its card, collapsible: a "Psalms 22 · 31 verses" toggle under the text.
function addChapterToggle(card, v, verseCount = 0) {
  if (!v.book || v.book === 'Service' || !(v.chapter > 0)) return;
  card.dataset.book = v.book;
  card.dataset.chapter = String(v.chapter);
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'lvc-children-toggle';
  const label = (n) => n ? `${v.book} ${v.chapter} · ${n} verses` : `${v.book} ${v.chapter}`;
  toggle.textContent = label(verseCount);
  if (!verseCount) chapterVerses(v.book, v.chapter).then((all) => { if (all.length) toggle.textContent = label(all.length); });
  toggle.title = 'Show the chapter';
  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = !card.classList.contains('children-open');
    // Closed by hand, it stays closed while the reading moves on (openChildrenOfScreen).
    if (open) delete card.dataset.handClosed; else card.dataset.handClosed = '1';
    toggleChapterChildren(card, open);
  });
  toggle.addEventListener('dblclick', (e) => e.stopPropagation());
  card.querySelector('.history-card-content')?.appendChild(toggle);
}

// Previous / Next pressed: the verse's chapter card opens its list (once; it stays open after). A
// passage's cards show the reading themselves, so its first card's list stays as it is.
function openChildrenOfScreen() {
  if (!screenVerseNums.book || currentDisplayCard?.querySelector(`[data-block][data-ref="${CSS.escape(screenVerseRef)}"]`)) return;
  const cards = [...(currentDisplayCard?.querySelectorAll('.locked-verse-card[data-book]:not([data-block])') || [])];
  const card = cards.find(c => c.dataset.book === screenVerseNums.book && c.dataset.chapter === String(screenVerseNums.chapter));
  if (card && !card.dataset.handClosed && !card.classList.contains('children-open')) toggleChapterChildren(card, true);
}

// ── One card per chapter called (owner, 2026-11-04) ──────────────────────────
// A verse called is one card with its chapter under it; another verse of that chapter called later
// is shown on the same card, not a new one. Only a new call moves a card to the top: Kairo
// following the reading (Previous/Next, the reader moving on, a verse picked from the open list)
// shows the verse on its card where it is.
let readingStepAt = 0;   // when Previous/Next was last pressed
let handPick = '';       // the verse last clicked in an open chapter list, on its way up
function followsReading(v) {
  if (handPick && handPick === v.reference) { handPick = ''; return true; }
  if (Date.now() - readingStepAt < 3000) return true;
  const up = screenVerseNums;   // still the verse that was up: chapterChildrenFollow runs after
  return !!window.KairoQueueOrder?.isNextVerse({ book: up.book, chapter: up.chapter, verse: up.verses[0] }, v);
}
// The card of this verse's chapter, if it has one; never a card of a passage (those stay as read).
function chapterCardOf(v) {
  if (!currentDisplayCard || !v.book || v.book === 'Service' || !(v.chapter > 0)) return null;
  return currentDisplayCard.querySelector(`:scope > .locked-verse-card[data-book="${CSS.escape(v.book)}"][data-chapter="${Number(v.chapter)}"]:not([data-block])`);
}
// The card's top line becomes this verse; its Send and double-click send it from then on.
function showVerseOnCard(card, v) {
  if (card.dataset.ref === v.reference) return;
  card._verse = v;
  card.dataset.ref = v.reference;
  card.dataset.translatedText = v.translatedText || '';
  const ref = card.querySelector('.lvc-ref'), text = card.querySelector('.lvc-text');
  if (ref) ref.textContent = v.reference;
  if (text) text.textContent = cleanVerseText(v.text || v.kjv_text || '');
}
// John 3:18 called after John 3:16: the John 3 card shows 3:18, goes to the top and opens its list
// on it (even after the operator closed it), four lines tall again.
function placeChapterCard(card, v) {
  const following = followsReading(v);
  const another = card.dataset.ref !== v.reference;
  showVerseOnCard(card, v);
  if (following) return;
  card.dataset.at = String(Date.now());
  if (card !== currentDisplayCard.firstElementChild) {
    card.classList.remove('sent-pulse');
    void card.offsetWidth;
    card.classList.add('sent-pulse');
    currentDisplayCard.insertBefore(card, currentDisplayCard.firstChild);
  }
  if (!another) return;
  delete card.dataset.handClosed;
  narrowChapterList(card.querySelector('.lvc-children'));
  toggleChapterChildren(card, true);
}

// ── Called with another verse, waiting for its reading ──────────────────────
// "Jonah 2:8, and also 2 Corinthians 2:14": the first goes up, the others wait (kairo-detect called.rs).
// Each shows in the Live Queue under the verse up, so the operator sees it wasn't missed (no pill: owner, 24 Nov 2026).
// It goes up when its words are read, when it is called again, or on a click here, as any Live Queue card.
function handleCalled(msg) {
  const v = msg?.verses?.[0];
  if (!v?.reference || !currentDisplayCard) return;
  if (currentDisplayCard.querySelector(`[data-ref="${CSS.escape(v.reference)}"]`)) return;   // already in the queue
  currentDisplayCard.querySelector('.display-empty, .cs-queue-empty')?.remove();
  const card = buildQueueRow(v, 'direct');
  card.classList.add('called-waiting');
  card.title = 'Called with the verse on screen. It goes up when it is read, or click to send it now.';
  // Sent by hand: an ordinary card from now on.
  card.addEventListener('click', () => { card.classList.remove('called-waiting'); card.removeAttribute('title'); }, true);
  // Under the verse up and any verse called before it, in the order called.
  const after = [...currentDisplayCard.querySelectorAll(':scope > .called-waiting')].pop() || currentDisplayCard.firstElementChild;
  currentDisplayCard.insertBefore(card, after ? after.nextSibling : null);
  kairoLog('called-waiting', { ref: v.reference });
}

// Compact single-row card for the Live Queue section
function buildQueueRow(v, method, correctedFrom = null) {
  const card = document.createElement('div');
  card.dataset.ref = v.reference;
  card.dataset.at = String(Date.now());
  card.className = 'locked-verse-card' + (correctedFrom ? ' corrected' : '');
  const abbr = refToBadgeAbbr(v.reference);
  const correctedChip = correctedFrom
    ? `<span class="corrected-chip" title="Auto-corrected from ${escapeHtml(String(correctedFrom))}">corrected from ${escapeHtml(String(correctedFrom))}</span>`
    : '';
  card.innerHTML = `
    <div class="history-book-badge">${escapeHtml(String(abbr || ''))}</div>
    <div class="history-card-content">
      <div class="lvc-ref">${escapeHtml(String(v.reference || ''))}${correctedChip}</div>
      <div class="lvc-text">${escapeHtml(cleanVerseText(v.text || ''))}</div>
    </div>
    <div class="lvc-actions">
      <button class="lvc-send-btn" title="Send to screen">Send</button>
    </div>
  `;
  addChapterToggle(card, v);
  // The verse the card shows now (another of its chapter may be shown on it later: showVerseOnCard).
  card._verse = v;
  // Send button → update viewer and outputs
  const sendBtn = card.querySelector('.lvc-send-btn');
  sendBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const cur = card._verse;
    showInViewer([cur], method || 'direct', 1.0);
    sendVerseToServer(cur);
    syncRangeJumpIfNeeded(cur);
  });
  // A click anywhere on the card (a double-click in Director mode) → send to screen (no reorder)
  wireDoubleClickSend(card, () => {
    const cur = card._verse;
    updateViewerDisplay(cur);   // update preview only — card stays in place
    sendVerseToServer(cur, null, { direct: true });
    syncRangeJumpIfNeeded(cur);
    // Flash feedback
    card.classList.add('sent-pulse');
    setTimeout(() => card.classList.remove('sent-pulse'), 600);
  }, () => { showInViewer([card._verse], method || 'direct', 1.0); sendVerseToServer(card._verse); }, { singleSends: true });
  return card;
}

// Possible Matches shows now, not history: a suggestion fades after a minute and leaves after five. Cards leave one after the other,
// the oldest first (a burst found together does not vanish together), each fading out as it goes.
const SUGGESTION_FADE_MS = 60000, SUGGESTION_DROP_MS = 300000, SUGGESTION_LEAVE_GAP_MS = 1500, CARD_LEAVE_MS = 220;
const EMPTY_SUGGESTIONS = '<div class="display-empty">Contextual detections appear here</div>';
function suggestionCards() { return [...(queueList?.querySelectorAll('.cand-card[data-at]') || [])]; }
function dropSuggestionCard(card, then) {
  card.classList.add('is-leaving');
  setTimeout(() => {
    card.remove();
    if (!suggestionCards().length && queueList && !queueList.querySelector(':scope > :not(.display-empty)')) queueList.innerHTML = EMPTY_SUGGESTIONS;
    updateSuggestionCount();
    if (then) then();
  }, CARD_LEAVE_MS);
}
// Clear: every card leaves, oldest first, a beat apart.
function clearSuggestionsInOrder() {
  const cards = suggestionCards().sort((a, b) => Number(a.dataset.at) - Number(b.dataset.at));
  if (!cards.length) { if (queueList) queueList.innerHTML = EMPTY_SUGGESTIONS; updateSuggestionCount(); return; }
  cards.forEach((card, i) => setTimeout(() => { if (card.isConnected) dropSuggestionCard(card); }, i * 140));
}
setInterval(() => {
  const now = Date.now();
  let oldestExpired = null;
  suggestionCards().forEach(card => {
    const age = now - Number(card.dataset.at);
    if (age > (Number(card.dataset.stay) || SUGGESTION_DROP_MS)) { if (!card.classList.contains('is-leaving') && (!oldestExpired || Number(card.dataset.at) < Number(oldestExpired.dataset.at))) oldestExpired = card; }
    else card.classList.toggle('is-stale', age > SUGGESTION_FADE_MS);
  });
  if (oldestExpired) dropSuggestionCard(oldestExpired);   // one per tick
}, SUGGESTION_LEAVE_GAP_MS);

function updateSuggestionCount() {
  // Suggestions only — not the empty-state line the list shows when there are none.
  const count = queueList?.querySelectorAll(':scope > :not(.display-empty)').length ?? 0;
  if (suggestionCount) suggestionCount.textContent = count;
  const badge = document.getElementById('suggestion-count-badge');
  if (badge) badge.textContent = count;
}
