'use strict';

// ── Connection state ───────────────────────────────────────────────────────
// Why listening stopped, where the operator is already looking: toast() is a
// deliberate no-op (feedback_no_toasts), and a refused key or an account out
// of credit used to stop listening without a word (owner, 2026-10-01: "Did we
// include an error response to let the user know when they are out of
// credits?"). The live-status pill says it in a word; the transcript panel
// says it in full, with what to do. Cleared by the next connect.
const LISTENING_PROBLEM_LABELS = { credits: 'Out of credit', auth: 'Key rejected', quota: 'Rate limited', network: 'No internet', nokey: 'No API key' };
function showListeningProblem(message, kind) {
  if (!message) return;
  const dot = document.getElementById('ls-bcast-dot');
  const lbl = document.getElementById('ls-bcast-label');
  dot?.classList.remove('broadcasting', 'warning');
  dot?.classList.add('error');
  if (lbl) {
    lbl.classList.remove('broadcasting', 'warning');
    lbl.classList.add('error');
    lbl.textContent = LISTENING_PROBLEM_LABELS[kind] || 'Stopped';
    lbl.title = message;
  }
  if (!transcriptContent) return;
  transcriptContent.querySelector('.transcript-problem')?.remove();
  transcriptContent.querySelector('.empty-state-sm')?.remove();
  const note = document.createElement('div');
  note.className = 'transcript-problem';
  note.setAttribute('role', 'alert');
  note.textContent = message;
  transcriptContent.appendChild(note);
  note.scrollIntoView({ block: 'nearest' });
}
function clearListeningProblem() {
  document.getElementById('ls-bcast-dot')?.classList.remove('error');
  const lbl = document.getElementById('ls-bcast-label');
  if (lbl) { lbl.classList.remove('error'); lbl.removeAttribute('title'); }
  transcriptContent?.querySelector('.transcript-problem')?.remove();
}

function handleConnectionState(state, error, errorKind, using) {
  const micPill = document.querySelector('.pill-green');
  const micLabel = micPill?.querySelector('.pill-dot');
  // Left sidebar broadcasting indicator
  const lsBcastDot = document.getElementById('ls-bcast-dot');
  const lsBcastLbl = document.getElementById('ls-bcast-label');

  if (state === 'connected') {
    clearListeningProblem();
    isListening = true;
    if (listenText) listenText.textContent = 'Stop Listening';
    listenBtn?.classList.add('active');
    listenBtn?.querySelector('svg rect')?.setAttribute('fill', 'currentColor');
    if (micLabel) micLabel.classList.add('pulse');
    if (lsBcastDot) lsBcastDot.classList.add('broadcasting');
    // The offline engine names itself (Whisper turbo or Nemotron) on hover, so the operator can tell which one is listening.
    if (lsBcastLbl) { lsBcastLbl.classList.add('broadcasting'); lsBcastLbl.textContent = 'Broadcasting'; lsBcastLbl.title = using ? `Listening with ${using}` : ''; }
    // Each listening session times from its own start. This used to start
    // only "if never started", and nothing ever cleared startTime, so a second
    // Start Listening in the same window never restarted the clock: Time stayed
    // wherever the first session had stopped (owner, 2026-09-30: "it says 15s
    // in my web" while a freshly opened window counted fine). A reconnect
    // mid-session ('reconnecting', then 'connected' again) leaves it running —
    // only a stop or an error ends a session.
    if (!elapsedInterval) {
      startTime = Date.now();
      updateElapsed();
      elapsedInterval = setInterval(updateElapsed, 1000);
    }
    showEmptyTranscript(false);
    // Owner: "Start Listening [should be] the universal control" — scripture
    // detection was already unconditional the moment audio starts; the
    // hymn/song lookup + auto-advance engines (the detection engine's slides/songs,
    // lyrics_follow.js/slide_follow.js) used to need a SEPARATE "Auto-
    // follow" toggle remembered on top of this, which is exactly the kind
    // of silently-off state this whole product's philosophy has been
    // fighting all session ("a wrong send is worse than a missed one" cuts
    // both ways — a MISSED auto-advance because a second switch was
    // forgotten is its own real failure mode). Tying it directly to the
    // same control that already gates everything else.
    window.KairoService?.setAutoFollow?.(true);
    resumeCaptureIfNeeded();
  } else if (state === 'disconnected' || state === 'error') {
    isListening = false;
    if (listenText) listenText.textContent = 'Start Listening';
    listenBtn?.classList.remove('active');
    if (micLabel) micLabel.classList.remove('pulse');
    if (lsBcastDot) lsBcastDot.classList.remove('broadcasting');
    if (lsBcastLbl) { lsBcastLbl.classList.remove('broadcasting'); lsBcastLbl.textContent = 'Idle'; }
    clearInterval(elapsedInterval); elapsedInterval = null;   // Time keeps the length of the session just ended
    stopAudioCapture();
    window.KairoService?.setAutoFollow?.(false);
    if (state === 'error' && error) showListeningProblem(error, errorKind);
  } else if (state === 'connecting') {
    clearListeningProblem();
    if (listenText && !isListening) listenText.textContent = 'Connecting…';
    if (lsBcastLbl) lsBcastLbl.textContent = 'Connecting…';
  } else if (state === 'reconnecting') {
    // The server re-establishing Deepgram mid-session. The listening session
    // is still on: keep the microphone running (the server holds and replays
    // the audio). Only Stop — or a fatal error — ends it.
    if (lsBcastLbl) lsBcastLbl.textContent = 'Reconnecting…';
  }
}

// ── Transcript ─────────────────────────────────────────────────────────────
let transcriptDiv = null;
let interimSpan   = null;

// Brand-color highlighting for scripture references inside the raw transcript
// text — "so users can see in one glance the scripture called" (owner). Deliberately
// a lightweight client-side pattern match on digit-form citations ("John 3:16",
// "Genesis 24"), not a call into the real spoken-reference parser (server-side
// only, and tuned for noisy ASR word forms like "chapter three verse sixteen") —
// this is a glanceable visual aid over the live words, not a second detection
// path; the actual detection/auto-send pipeline is entirely unaffected by it.
const SCRIPTURE_NUMBERED_BOOKS = ['Samuel', 'Kings', 'Chronicles', 'Corinthians', 'Thessalonians', 'Timothy', 'Peter'];
const SCRIPTURE_PLAIN_BOOKS = [
  'Song of Solomon',
  'Genesis', 'Exodus', 'Leviticus', 'Numbers', 'Deuteronomy', 'Joshua', 'Judges', 'Ruth',
  'Ezra', 'Nehemiah', 'Esther', 'Job', 'Psalms', 'Psalm', 'Proverbs', 'Ecclesiastes',
  'Isaiah', 'Jeremiah', 'Lamentations', 'Ezekiel', 'Daniel', 'Hosea', 'Joel', 'Amos',
  'Obadiah', 'Jonah', 'Micah', 'Nahum', 'Habakkuk', 'Zephaniah', 'Haggai', 'Zechariah', 'Malachi',
  'Matthew', 'Mark', 'Luke', 'John', 'Acts', 'Romans', 'Galatians', 'Ephesians',
  'Philippians', 'Colossians', 'Titus', 'Philemon', 'Hebrews', 'James',
  'Jude', 'Revelation', 'Revelations',
];
const SCRIPTURE_REF_RE = new RegExp(
  `\\b(?:(?:1st|2nd|3rd|First|Second|Third|[123])\\s+(?:${SCRIPTURE_NUMBERED_BOOKS.join('|')}|John)|${SCRIPTURE_PLAIN_BOOKS.join('|')})` +
  `\\s+\\d{1,3}(?::\\d{1,3}(?:[-–]\\d{1,3})?)?\\b`,
  'g'
);
// escapeHtml: client_common.js (quotes too, any value).
// Escape FIRST, then match/wrap on the escaped string — book names and digits
// are untouched by HTML-escaping, so matches are identical either way, and this
// ordering means the highlight spans are never built from unescaped raw text.
function highlightScriptureRefs(text) {
  return escapeHtml(text).replace(SCRIPTURE_REF_RE, (m) => `<span class="transcript-ref">${m}</span>`);
}

function showEmptyTranscript(show) {
  if (!transcriptContent) return;
  if (show) {
    transcriptContent.innerHTML = '<div class="empty-state-sm"><p>Click <strong>Start</strong> to begin live transcription</p></div>';
    transcriptDiv = null; interimSpan = null;
  } else if (!transcriptDiv) {
    transcriptContent.innerHTML = '';
    transcriptDiv = document.createElement('div');
    transcriptDiv.className = 'transcript-text';
    transcriptContent.appendChild(transcriptDiv);
    interimSpan = document.createElement('span');
    interimSpan.className = 'transcript-interim';
    transcriptDiv.appendChild(interimSpan);
  }
}

// Cap DOM nodes in the Live Transcript Log — unlike Candidates/Live Queue
// (both trimmed to 50), this panel had no limit and grew for the whole
// service. Every interim update forces a scrollHeight reflow over the full
// list, so a long sermon made the UI progressively heavier until it felt
// frozen. Full text is still captured in sessionTranscriptParts for export.
const TRANSCRIPT_LOG_MAX_SPANS = 400;

// Interim transcript updates can arrive several times a second during
// continuous speech; forcing a scrollHeight reflow on every single one adds
// up. Coalesce into at most one scroll per rendered frame.
let _transcriptScrollScheduled = false;
// "Stick to bottom" threshold — an operator scrolling up mid-service to
// review something they might have missed used to get yanked straight back
// to the bottom by the very next interim update (several times a second
// during continuous speech), making manual review impossible. Only force-
// scroll when they were already at/near the bottom (i.e. actually
// following along), same pattern any chat/log UI needs.
const TRANSCRIPT_SCROLL_STICK_PX = 40;
function isTranscriptAtBottom() {
  if (!transcriptContent) return true;
  return transcriptContent.scrollHeight - transcriptContent.scrollTop - transcriptContent.clientHeight <= TRANSCRIPT_SCROLL_STICK_PX;
}
function scheduleTranscriptScroll() {
  if (_transcriptScrollScheduled) return;
  _transcriptScrollScheduled = true;
  requestAnimationFrame(() => {
    _transcriptScrollScheduled = false;
    if (transcriptContent) transcriptContent.scrollTop = transcriptContent.scrollHeight;
  });
}

// Singing heard in the room (the server's singing check): the transcript says "(music)" once
// for each stretch, so the operator knows why no verses are being detected.
function handleSinging(msg) {
  // The state the song lookup reads (service_follower.js): is the room singing now?
  window.KairoSinging = { active: !!msg.active, at: Date.now() };
  if (!msg.active) return;
  if (!transcriptDiv) showEmptyTranscript(false);
  const wasAtBottom = isTranscriptAtBottom();
  const mark = document.createElement('span');
  mark.className = 'transcript-final transcript-interp';
  mark.textContent = '(music) ';
  if (interimSpan) transcriptDiv.insertBefore(mark, interimSpan); else transcriptDiv.appendChild(mark);
  if (wasAtBottom) scheduleTranscriptScroll();
}

// The opening of a long stretch still being said, settled by detection (server "transcript-settled",
// the engine's on_speech): locked in the log now, not grey until the speech engine pauses.
let settled = { words: [], spans: [] };
const plainWord = (w) => String(w).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
function handleTranscriptSettled(msg) {
  if (!msg.text || !transcriptDiv) return;
  const wasAtBottom = isTranscriptAtBottom();
  const span = document.createElement('span');
  span.className = 'transcript-final';
  span.innerHTML = highlightScriptureRefs(msg.text) + ' ';
  if (interimSpan) transcriptDiv.insertBefore(span, interimSpan); else transcriptDiv.appendChild(span);
  settled.words.push(...msg.text.split(/\s+/).filter(Boolean));
  settled.spans.push(span);
  if (interimSpan) {
    const live = interimSpan.textContent.split(/\s+/).filter(Boolean);
    interimSpan.innerHTML = highlightScriptureRefs(live.slice(msg.text.split(/\s+/).filter(Boolean).length).join(' '));
  }
  if (wasAtBottom) scheduleTranscriptScroll();
}

function handleTranscript(msg) {
  // The interpreter's turn: marked once, never transcribed (interpreter.js).
  const interpreted = window.KairoInterpreter ? window.KairoInterpreter.transcript(msg) : 0;
  if (interpreted) {
    if (interpreted === 1) {
      if (!transcriptDiv) showEmptyTranscript(false);
      const mark = document.createElement('span');
      mark.className = 'transcript-final transcript-interp';
      mark.textContent = '(interpretation) ';
      if (interimSpan) transcriptDiv.insertBefore(mark, interimSpan); else transcriptDiv.appendChild(mark);
    }
    return;
  }
  if (!transcriptDiv) showEmptyTranscript(false);
  // Checked BEFORE any DOM mutation below — appending content grows
  // scrollHeight regardless of where the operator's scrolled to, so this
  // has to reflect whether they were following along prior to this
  // update, not be skewed by how much new content just arrived.
  const wasAtBottom = isTranscriptAtBottom();
  // Words detection already settled show locked (handleTranscriptSettled): the live text and the
  // final show only what follows them. A final worded otherwise replaces them.
  const settledWords = settled.words.length;
  const words = String(msg.text || '').split(/\s+/).filter(Boolean);
  const carries = settledWords > 0 && settledWords <= words.length && settled.words.every((w, i) => plainWord(w) === plainWord(words[i]));
  const shown = carries ? words.slice(settledWords).join(' ') : msg.text;
  if (settledWords && !carries) { settled.spans.forEach((s) => s.remove()); }
  if (msg.isFinal || !carries) settled = { words: [], spans: [] };
  if (msg.isFinal) {
    const span = document.createElement('span');
    span.className = 'transcript-final';
    span.innerHTML = highlightScriptureRefs(shown) + ' ';
    if (interimSpan) transcriptDiv.insertBefore(span, interimSpan);
    else transcriptDiv.appendChild(span);
    if (interimSpan) interimSpan.textContent = '';
    // Only prune while the operator is following along at the bottom — the
    // removed spans sit ABOVE whatever's on screen, and the browser doesn't
    // shift scrollTop to compensate for content deleted above the viewport.
    // Pruning mid-review (scrolled up reading something) yanked the exact
    // text they scrolled up for out from under them — scrollTop stayed the
    // same raw pixel value into a now-shorter log, which could land past
    // the remaining content: scrolled deep into what read as an empty
    // panel until they scrolled back down.
    if (wasAtBottom) {
      const finals = transcriptDiv.querySelectorAll('.transcript-final');
      if (finals.length > TRANSCRIPT_LOG_MAX_SPANS) {
        for (let i = 0; i < finals.length - TRANSCRIPT_LOG_MAX_SPANS; i++) finals[i].remove();
      }
    }
    // Capture for Content Studio — finals only, never interim drafts.
    sessionTranscriptParts.push({ time: new Date().toLocaleTimeString(), at: Date.now(), text: msg.text });
    wordCount += msg.text.split(/\s+/).length;
    if (wordCountEl) wordCountEl.textContent = wordCount.toLocaleString();
    // Auto-scroll — only if the operator was already following along.
    if (wasAtBottom) scheduleTranscriptScroll();
  } else {
    if (interimSpan) { interimSpan.innerHTML = highlightScriptureRefs(shown); interimSpan.style.opacity = '0.5'; }
    if (wasAtBottom) scheduleTranscriptScroll();
  }
  // Lyric follower (service.js) — every transcript segment, final or interim,
  // feeds the aligner; it only looks at the tail so interim churn is fine.
  window.KairoService?.onTranscript?.(msg);
}

// ── Detection routing ──────────────────────────────────────────────────────
// Client-side score gate matches server — belt-and-suspenders so stale WS
// messages from a previous session can't populate SENT with low-confidence hits.
const CLIENT_VIEWER_MIN_SCORE = 0.80;

function handleDetection(msg) {
  const { verses, method, target, topScore, correctedFrom, look } = msg;
  if (!verses?.length) return;

  // A slide sent while a verse is up goes in its own layer beneath it: what the operator sees stays the verse.
  if (target === 'viewer' && !msg.retranslated && !msg.restoredByBack) {
    if (isBibleVerse(verses[0])) bibleLayerUp = true;
    else if (bibleLayerUp) { slideBeneathVerse = msg; slideLayerMsg = msg; return; }
    else { slideBeneathVerse = null; slideLayerMsg = msg; }
  }

  // The same verse shown again in another translation (a spoken "switch to the
  // NIV", server retranslateLive): repaint, and put the new words in its cards,
  // without counting a new send.
  if (msg.retranslated) {
    const v = verses[0];
    previewIsBible = isBibleVerse(v);
    renderPreviewScreen(cleanVerseText(v.text), v.reference, look, v.translatedText || '', v.image || null, v.fit || 'contain', v.slideStyle || {}, v.timerText || '', v.label || '');
    refreshVerseCardText(verses);
    return;
  }

  // Back (server screenBack) re-sends what was on screen before: repaint and
  // move its card back to the top, without counting it as a new send.
  if (msg.restoredByBack) {
    const v = verses[0];
    previewIsBible = isBibleVerse(v);
    renderPreviewScreen(cleanVerseText(v.text), v.reference, look, v.translatedText || '', v.image || null, v.fit || 'contain', v.slideStyle || {}, v.timerText || '', v.label || '');
    const card = currentDisplayCard?.querySelector(`[data-ref="${CSS.escape(v.reference || '')}"]`);
    if (card && card !== currentDisplayCard.firstChild) currentDisplayCard.insertBefore(card, currentDisplayCard.firstChild);
    return;
  }

  if (target === 'viewer' && (topScore == null || topScore >= CLIENT_VIEWER_MIN_SCORE)) {
    showInViewer(verses, method, topScore, correctedFrom, look);
    if (method !== 'service') noteTranscriptSend(sentReference(verses));
    screenVerseRef = verses[0].book && verses[0].book !== 'Service' && verses[0].chapter > 0 ? verses[0].reference : '';
    screenSlide = screenVerseRef ? null : { label: verses[0].label || verses[0].reference || '' };
    renderVerseBar();
    chapterChildrenFollow(verses);
    // A real verse (not a playlist slide, sent as book "Service") is now the
    // top layer; the slide follower lines the live deck up with it.
    const v0 = verses[0];
    if (v0 && v0.book && v0.book !== 'Service' && Number(v0.chapter) > 0) window.KairoService?.noteBibleVerse?.(v0, method !== 'service');
  } else {
    showInSuggestions(verses, method);
    // Video Director mode with Auto-send off: the server held this verse back; it waits in Preview.
    if (msg.staged) window.KairoVideoDirector?.stageDetected?.(verses[0], look);
  }
}

// New words in the cards already listed for these verses (live queue, range,
// Possible Matches) after a change of translation.
function refreshVerseCardText(verses) {
  for (const v of verses || []) {
    if (!v?.reference) continue;
    const sel = `[data-ref="${CSS.escape(v.reference)}"] .lvc-text`;
    document.querySelectorAll(sel).forEach(el => { el.textContent = cleanVerseText(v.text || v.kjv_text || ''); });
  }
}

// The translation was changed by voice: the toolbar and Settings selects follow,
// the toolbar select flashes, and the line being spoken gets a chip saying what
// changed it (toast() is a no-op — this is the feedback).
function handleTranslationChanged({ translation, heard }) {
  if (!translation) return;
  settings.translation = translation;
  if (translationSettings) translationSettings.value = translation;
  if (translationSelect) {
    translationSelect.value = translation;
    translationSelect.title = `Changed by voice: “${heard || translation}”`;
    translationSelect.classList.remove('translation-flash');
    void translationSelect.offsetWidth;
    translationSelect.classList.add('translation-flash');
    setTimeout(() => translationSelect.classList.remove('translation-flash'), 2400);
  }
  const line = transcriptDiv?.querySelectorAll('.transcript-final');
  const last = line && line[line.length - 1];
  if (last && !last.querySelector('.transcript-translation-chip')) {
    const chip = document.createElement('span');
    chip.className = 'transcript-sent-chip transcript-translation-chip';
    chip.textContent = `Translation → ${translation}`;
    chip.title = `Switched by voice: “${heard || translation}”`;
    last.appendChild(chip);
  }
}

// ── Transcript log: which words sent which verse ────────────────────────────
// A small chip after the line being spoken when a verse went up; double-click
// any line to search it (a miss is usually right there in the words).
// "Psalms 22:27-28" for a range sent in one chapter, not just the first verse (owner, 2026-10-30);
// the search understands it, so the chip sends the range again.
function sentReference(verses) {
  const first = verses[0], last = verses[verses.length - 1];
  if (verses.length > 1 && first.book && first.book === last.book && first.chapter === last.chapter) {
    return `${first.book} ${first.chapter}:${first.verse}-${last.verse}`;
  }
  return first.reference;
}

function noteTranscriptSend(reference) {
  if (!transcriptDiv || !reference) return;
  const finals = transcriptDiv.querySelectorAll('.transcript-final');
  const line = finals[finals.length - 1];
  if (!line || line.querySelector(`.transcript-sent-chip[data-ref="${CSS.escape(reference)}"]`)) return;
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'transcript-sent-chip';
  chip.dataset.ref = reference;
  chip.title = `Send ${reference} to the screen`;
  chip.textContent = `→ ${reference.replace(/(\d)-(\d)/, '$1\u2013$2')}`;
  chip.addEventListener('click', (e) => { e.stopPropagation(); sendReferenceToScreen(reference); });
  line.appendChild(chip);
}

// Send a verse by reference: through its Live Queue card when it's there
// (the same path as that card's Send), otherwise by looking it up.
function sendReferenceToScreen(reference) {
  const card = currentDisplayCard?.querySelector(`[data-ref="${CSS.escape(reference)}"] .lvc-send-btn`);
  if (card) { card.click(); return; }
  fetch(`${SERVER}/api/search`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: reference }),
  }).catch(err => console.warn('[KAIRO] Send failed:', err.message));
}

// Render the live preview screen. A sent item can carry its own theme (e.g. a
// ProPresenter import via Send/Flow) — when it does, paint it with the exact
// same layer renderer the playlist editor uses instead of the generic plain
// text, so the operator sees what the audience is actually about to see.
// Anything with no per-item theme (ordinary scripture detections/search-sends,
// or a playlist item explicitly left on "Output default") falls back to the
// primary output's assigned theme — the same fallback display.html already
// does for the real output window, so this preview stays truthful to it
// instead of always showing plain text regardless of that assignment.
// Reference+text of what the preview last painted (not reference alone — slides
// items deliberately carry an empty reference, which used to collapse to the
// same falsy key for every slide). renderPreviewScreen skips an identical repaint.
let lastPreviewKey = null;
let lastPreviewHadOwnLook = false; // true only when `look` itself was truthy, not the output-default fallback

// Display-level Transition (Fade/Slide/Cut + speed) — this window's own copy
// of the same state display.html keeps (see its own comment), so the sidebar
// Live Preview panel (renderPreviewScreen, below) matches the real output
// instead of falling back to whatever the live item's THEME still carries in
// its now-legacy look.animation/animationSpeed fields. Fetched once at boot
// and kept live off the same 'output-transition' broadcast the real output
// listens for (see handleServerMessage's case below) — no per-file polling.
// A verse goes up with a cut unless a transition is chosen (owner, 2026-10-30).
let outputAnimation = 'cut';
let outputAnimationSpeed = 1;
fetchServerSettings().then(s => {
  if (s.outputAnimation) outputAnimation = s.outputAnimation;
  if (typeof s.outputAnimationSpeed === 'number' && s.outputAnimationSpeed > 0) outputAnimationSpeed = s.outputAnimationSpeed;
}).catch(kairoLogFailure('output-animation-load'));   // the cut stays until settings load

// Bumped on every renderPreviewScreen() call so a delayed setTimeout paint()
// from an earlier call can tell it's been superseded and bail instead of
// flashing stale content over whatever the latest call already painted —
// two sends within one transition window used to race their own delayed
// paints, briefly showing the older (already-replaced) verse.
let previewRenderGen = 0;

// Which output the Live preview panel (right sidebar) is currently
// monitoring — a preview with its own
// screen-selector dropdown independent of what's being edited. Defaults to
// the primary/External Display output.
// The Monitor's own preview is Main: the composite — every layer in order
// (media, slide, Bible, timer) with the primary display's look.
function primaryOutputLook() {
  try {
    const map = (typeof outputThemeMap === 'function') ? outputThemeMap() : {};
    const id  = map.main ?? ((typeof PRIMARY_DISPLAY !== 'undefined') ? map[PRIMARY_DISPLAY] : null);
    return (Array.isArray(looks) ? looks.find(l => l.id === id) : null) || null;
  } catch { return null; }   // the outputs code not loaded yet: no theme of its own
}

// Shapes the Live preview box to Main's screen — its assigned physical
// screen's aspect ratio if one's been set (see outputScreenMap), otherwise
// the shared fixed 16:9 default.
// What the preview says with nothing up: the same words as the bar under it.
const PREVIEW_EMPTY = 'Nothing on screen';

// The preview says LIVE only while something is on screen: a verse or slide, media, a timer
// or an overlay. One watcher on the whole preview, whatever puts content there.
(function watchPreviewLive() {
  const el = document.getElementById('slide-preview');
  if (!el) return;
  const shown = (id) => { const n = document.getElementById(id); return !!n && !n.classList.contains('hidden') && !n.classList.contains('empty'); };
  const update = () => {
    const text = (document.getElementById('preview-verse-text')?.textContent || '').trim();
    const live = (text && text !== PREVIEW_EMPTY) || shown('slide-preview-themed') || shown('slide-preview-media') || shown('slide-preview-timer') || shown('slide-preview-overlays');
    el.classList.toggle('is-empty', !live);
  };
  new MutationObserver(update).observe(el, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
  update();
})();

function applyLivePreviewAspect() {
  const el = document.getElementById('slide-preview');
  if (!el) return;
  const s = (typeof outputScreenMap === 'function') ? outputScreenMap()[PRIMARY_DISPLAY] : null;
  el.style.aspectRatio = s ? `${s.width} / ${s.height}` : '';
}
