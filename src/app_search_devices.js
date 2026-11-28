'use strict';

// ── Scripture Search ───────────────────────────────────────────────────────
// From the 3rd word typed, verses that contain or mean the phrase appear in a
// dropdown under the field (server: /api/search/suggest — exact order, the
// same words in any order, or the same meaning; only what clearly identifies
// a verse). One click, or arrows + Enter, sends it to the screen.
const scriptureSuggest = document.getElementById('scripture-suggest');
const SUGGEST_MIN_WORDS = 3;
const SUGGEST_DEBOUNCE_MS = 220;
const SUGGEST_WHY = { reference: 'reference', exact: 'exact phrase', words: 'same words', meaning: 'same meaning' };
let suggestSeq = 0, suggestTimer = null, suggestItems = [], suggestActive = -1;

function hideSuggest() {
  suggestSeq++;                     // any response still in flight is stale now
  clearTimeout(suggestTimer);
  suggestItems = []; suggestActive = -1;
  if (scriptureSuggest) { scriptureSuggest.hidden = true; scriptureSuggest.replaceChildren(); }
}

function renderSuggest(list) {
  suggestItems = list; suggestActive = -1;
  if (!scriptureSuggest) return;
  scriptureSuggest.replaceChildren(...list.map((v, i) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'cs-suggest-item';
    item.setAttribute('role', 'option');
    const head = document.createElement('div'); head.className = 'cs-suggest-head';
    const ref = document.createElement('span'); ref.className = 'cs-suggest-ref'; ref.textContent = v.reference;
    const why = document.createElement('span'); why.className = 'cs-suggest-why'; why.textContent = SUGGEST_WHY[v.match] || '';
    const text = document.createElement('div'); text.className = 'cs-suggest-text'; text.textContent = cleanVerseText(v.text || '');
    head.append(ref, why); item.append(head, text);
    // mousedown, not click: fires before the field's blur hides the list.
    item.addEventListener('mousedown', (e) => { e.preventDefault(); sendSuggestion(i); });
    return item;
  }));
  scriptureSuggest.hidden = !list.length;
}

function highlightSuggest(i) {
  suggestActive = i;
  scriptureSuggest?.querySelectorAll('.cs-suggest-item').forEach((el, k) => el.classList.toggle('active', k === i));
  scriptureSuggest?.children[i]?.scrollIntoView({ block: 'nearest' });
}

function sendSuggestion(i) {
  const v = suggestItems[i];
  if (!v) return;
  hideSuggest();
  showInViewer([v], 'search', 1.0);
  sendVerseToServer(v);
  scriptureSearchInput?.focus();
  scriptureSearchInput?.select();
}

async function fetchSuggest(query) {
  const seq = ++suggestSeq;
  try {
    const r = await fetch(`${SERVER}/api/search/suggest`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    });
    const d = await r.json();
    if (seq !== suggestSeq) return;   // the operator kept typing
    renderSuggest(d.results || []);
  } catch { if (seq === suggestSeq) renderSuggest([]); }
}

scriptureSearchInput?.addEventListener('keydown', (e) => {
  // Space after an abbreviation that is only one book ("lu", "ps", "1 co") completes the book name; "jo" or "is" stay as typed.
  if (e.key === ' ' && !e.metaKey && !e.ctrlKey && !e.altKey && scriptureSearchInput.selectionStart === scriptureSearchInput.selectionEnd
      && scriptureSearchInput.selectionStart === scriptureSearchInput.value.length) {
    const book = uniqueBook(scriptureSearchInput.value);
    if (book) {
      e.preventDefault();
      hideBookMenu();
      scriptureSearchInput.value = book[0] + ' ';
      scriptureSearchInput.dispatchEvent(new Event('input'));
      return;
    }
  }
  if (bookMenuOpen()) {
    if (e.key === 'ArrowDown') { e.preventDefault(); highlightBook((bookActive + 1) % bookItems.length); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); highlightBook((bookActive - 1 + bookItems.length) % bookItems.length); return; }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); acceptBook(Math.max(bookActive, 0)); return; }
    if (e.key === 'Escape') { e.preventDefault(); hideBookMenu(); return; }
  }
  const open = scriptureSuggest && !scriptureSuggest.hidden && suggestItems.length;
  if (e.key === 'ArrowDown' && open) { e.preventDefault(); highlightSuggest((suggestActive + 1) % suggestItems.length); return; }
  if (e.key === 'ArrowUp' && open) { e.preventDefault(); highlightSuggest((suggestActive - 1 + suggestItems.length) % suggestItems.length); return; }
  if (e.key === 'Escape' && open) { e.preventDefault(); hideSuggest(); return; }
  if (e.key === 'Enter') {
    if (open && suggestActive >= 0) { e.preventDefault(); sendSuggestion(suggestActive); return; }
    hideSuggest();
    runSearch();
  }
});
scriptureSearchInput?.addEventListener('input', () => {
  const value = scriptureSearchInput.value;
  if (scriptureSearchClear) scriptureSearchClear.style.display = value ? 'flex' : 'none';
  clearTimeout(suggestTimer);
  if (updateBookMenu(value)) { hideSuggest(); return; }
  if (value.trim().split(/\s+/).filter(Boolean).length < SUGGEST_MIN_WORDS) { hideSuggest(); return; }
  suggestTimer = setTimeout(() => fetchSuggest(value.trim()), SUGGEST_DEBOUNCE_MS);
});
scriptureSearchInput?.addEventListener('blur', () => setTimeout(() => { hideSuggest(); hideBookMenu(); }, 120));
scriptureSearchClear?.addEventListener('click', () => {
  if (scriptureSearchInput) scriptureSearchInput.value = '';
  if (scriptureSearchClear) scriptureSearchClear.style.display = 'none';
  hideSuggest();
  hideBookMenu();
});

// Only the newest search acts: an earlier, slower lookup answering late must not put its
// verse on screen over the one asked for after it.
let searchSeq = 0;
async function runSearch() {
  const raw = scriptureSearchInput?.value?.trim();
  if (!raw) return;
  const seq = ++searchSeq;

  try {
    const r = await fetch(`${SERVER}/api/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: raw }),
    });
    if (seq !== searchSeq) return;

    if (!r.ok) {
      // Server-side error (500, 400 etc.) — try text fallback
      const err = await r.json().catch(() => ({}));
      console.warn('[Search] Server error:', err);
      toast('Search error — try again', 'error');
      return;
    }

    const d = await r.json();
    if (seq !== searchSeq) return;
    console.log('[Search] response:', d.method, d.result?.reference ?? (d.results?.length + ' text hits'));

    if (d.result) {
      // Reference hit — send to viewer and outputs immediately
      const allVerses = d.range?.length > 1 ? d.range : [d.result];
      if (allVerses.length > 1) {
        // Range — let the WS broadcast handle the range-verses event,
        // but also seed the viewer with the first verse right now
        showInViewer(allVerses, d.method || 'direct', 1.0);
      } else {
        showInViewer([d.result], d.method || 'direct', 1.0);
      }
      sendVerseToServer(d.result);
      // Keep the text so the user can quickly extend to a range (e.g. add "-18").
      // Explicit focus() before select() — this runs after an await, outside
      // the original click/Enter keypress's own call stack, and WebKit (the
      // packaged app's actual renderer, unlike a plain Chromium tab) is
      // stricter about honoring a bare .select() once that user-gesture
      // context has lapsed. Without the focus() first, .select() can
      // silently fail to actually move keyboard focus into the box — the
      // text still shows selected, but the NEXT keystroke goes nowhere,
      // which reads as "search stopped working" right after a send.
      if (scriptureSearchInput) {
        scriptureSearchInput.focus();
        scriptureSearchInput.select();
      }

    } else if (d.results?.length) {
      // Phrase / keyword search → show as candidates
      showInSuggestions(d.results, d.method || 'search');

    } else {
      toast(`No match for "${raw}"`, 'error');
    }

  } catch (err) {
    console.error('[Search] fetch failed:', err);
    toast('Cannot reach server — is it running?', 'error');
  }
}


// ── Clear buttons ──────────────────────────────────────────────────────────
// Clearing the Live Queue empties the list, not the screen: the last scripture stays on the output, in the preview and in the
// verse bar until it is cleared with Clear Bible or replaced (owner, 26 Nov 2026).
clearLockedBtn?.addEventListener('click', async () => {
  if (currentDisplayCard) {
    currentDisplayCard.innerHTML = '<div class="cs-queue-empty">Sent verses and range queues appear here…</div>';
  }
  rangeRefs = new Set();
  finishedRangeRefs = new Set();
});

clearSuggestionsBtn?.addEventListener('click', () => clearSuggestionsInOrder());

// ── Per-layer output clear ──────────────────────────────────────────────
// The output composites two independent layers (see display.html); each
// clears on its own without touching the other or the NDI/
// Syphon outputs, which have their own clear via the Live Queue's button.
// A genuine clear, not "nothing sent yet" — renderPreviewScreen(text, ref,
// null) falls back to the output's own assigned theme (primaryOutputLook()),
// so the operator's status card kept showing that theme's background/layout
// behind the empty placeholder instead of reading as unambiguously blank.
// This bypasses that fallback entirely: plain text, theme layer hidden, full
// stop — matching what "cleared" is supposed to communicate.
function clearPreviewScreen() {
  markLiveInQueue(null);
  const themed = document.getElementById('slide-preview-themed');
  const plain  = document.querySelector('#slide-preview .live-screen-inner');
  themed?.classList.add('hidden');
  plain?.classList.remove('hidden');
  // Only show the placeholder if media isn't covering for it — otherwise
  // it'd sit as stray text over whatever image/video is currently showing.
  const mediaShowing = !document.getElementById('slide-preview-media')?.classList.contains('hidden');
  if (previewVerseText) previewVerseText.textContent = mediaShowing ? '' : PREVIEW_EMPTY;
  if (previewVerseRef)  previewVerseRef.textContent  = '';
  lastPreviewKey = ' ';
  lastPreviewArgs = null;
  lastPreviewHadOwnLook = false;
}

// Output layers, bottom to top: media, slide, Bible. Each is its own layer and clears alone: Clear Bible shows the slide
// beneath it again; Clear Slide while a scripture is up removes only the slide beneath it.
async function clearOutputLayer(layer) {
  try {
    const res = await fetch(`${SERVER}/api/service/clear-layer`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layer }),
    });
    // Not cleared on screen: the Preview keeps showing what is still up (the problem strip says why).
    if (!res.ok) return;
  } catch (err) { console.warn('[KAIRO] clear-layer request failed:', err.message); return; }
  // The preview and the follower follow the clear-layer message every window gets (app.js).
  if (layer === 'media' || layer === 'all') clearMediaPreview();
}
document.getElementById('clear-bible-layer-btn')?.addEventListener('click', () => clearOutputLayer('bible'));
// Back — undo the last change to the screen (server keeps the history).
// One step per press, as Next (stepGate): the menu accelerator and the in-app hotkey may both fire.
const backGate = stepGate();
document.getElementById('output-back-btn')?.addEventListener('click', () => {
  if (!backGate()) return;
  fetch(`${SERVER}/api/output/back`, { method: 'POST' }).catch(err => console.warn('[KAIRO] Back failed:', err.message));
});
// Each clear button shows whether its layer is on screen; Clear Bible is lit while a scripture
// covers a live slide (it is the way back to it).
function handleLayerState(msg) {
  window.KairoService?.onLayerState?.(msg);
  bibleLayerUp = !!msg.bibleOnTop;
  if (msg.on) {
    for (const layer of ['media', 'slide', 'timer', 'bible']) {
      const b = document.getElementById(`clear-${layer}-layer-btn`);
      if (!b) continue;
      b.classList.toggle('is-on', !!msg.on[layer]);
      // Lit in the layer's colour from the routing view (output_routing.js), owner 24 Nov 2026.
      if (typeof ROUTE_COLORS !== 'undefined' && ROUTE_COLORS[layer]) b.style.setProperty('--layer-c', ROUTE_COLORS[layer]);
    }
    // The preview stacks as the output does: a verse over the countdown.
    document.getElementById('slide-preview')?.classList.toggle('is-bible', !!msg.on.bible);
  }
  const btn = document.getElementById('clear-bible-layer-btn');
  if (!btn) return;
  const covering = !!(msg.bibleOnTop && msg.slideUnderneath);
  btn.classList.toggle('is-covering', covering);
  btn.title = covering ? 'A scripture is covering the live slide — clear it to return to the slide' : 'Clear the Bible layer';
}
document.getElementById('clear-slide-layer-btn')?.addEventListener('click', () => clearOutputLayer('slide'));
document.getElementById('clear-media-layer-btn')?.addEventListener('click', () => clearOutputLayer('media'));
// 'timer' has no client-side preview to clear (unlike slide/media, the
// countdown only ever exists on the actual output) — the server-side stop
// is the whole effect; see clear-layer's handling in the server (kairo-server).
document.getElementById('clear-timer-layer-btn')?.addEventListener('click', () => clearOutputLayer('timer'));
document.getElementById('clear-all-layers-btn')?.addEventListener('click', () => clearOutputLayer('all'));

clearTranscriptBtn?.addEventListener('click', () => {
  showEmptyTranscript(true);
  wordCount = 0;
  if (wordCountEl) wordCountEl.textContent = '0';
});

// ── Audio device enumeration ───────────────────────────────────────────────
// The chosen input is kept and restored. It used not to be: the dropdown
// was rebuilt from scratch on every call with no restored selection, so it
// silently fell back to whichever device enumerates first (typically the
// built-in mic) on every app relaunch. A real, confirmed incident: an
// operator explicitly selected BlackHole 2ch, then a later relaunch (a
// server restart, closing and reopening the app — anything that reloads
// this script) silently reverted capture to the built-in mic with the
// dropdown never visibly indicating anything changed, and the transcript
// picked up ambient room audio instead of the intended source.
const AUDIO_INPUT_KEY = 'kairo-audio-input-device';
const AUDIO_INPUT_LABEL_KEY = 'kairo-audio-input-label';
// An input's name without what Windows and the web view add when a device is found again: "Microphone
// (2- USB Audio) (0d8c:0014)" is the "Microphone (USB Audio)" that was chosen. Matched by its exact name,
// a USB adapter that came back renamed was "not connected", and the next Start Listening asked Windows for
// its old id and failed (church PC, 22 Nov 2026). Same rule as the server's (native_audio.rs base_name).
function inputBaseName(label) {
  return String(label || '').trim().replace(/^(Default|Communications) - /, '').toLowerCase()
    .replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/, '').replace(/\(\s*\d+\s*-\s*/g, '(').trim();
}
async function populateAudioDevices() {
  if (!audioSourceSettings) return;
  try {
    // Asked only so the names show; closed at once — left open, the page held an input for the
    // whole session beside the server's own capture of it.
    const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
    probe.getTracks().forEach(t => t.stop());
    const devices = await navigator.mediaDevices.enumerateDevices();
    const mics    = devices.filter(d => d.kind === 'audioinput');
    const saved   = localStorage.getItem(AUDIO_INPUT_KEY) || '';
    const savedLabel = localStorage.getItem(AUDIO_INPUT_LABEL_KEY) || '';
    // A device's id can change (a reinstall, the app's web data reset) while
    // its name doesn't: find the operator's input by id, then by name, rather
    // than falling back to whichever device happens to be listed first —
    // that is how a service ends up transcribing the room mic.
    const chosen = mics.find(d => d.deviceId === saved)
      || (savedLabel ? mics.find(d => d.label === savedLabel) : null)
      || (savedLabel ? mics.find(d => inputBaseName(d.label) === inputBaseName(savedLabel)) : null);
    audioSourceSettings.innerHTML = '';
    mics.forEach(d => {
      const o = document.createElement('option');
      o.value = d.deviceId;
      o.textContent = d.label || `Microphone ${d.deviceId.slice(0, 6)}`;
      o.dataset.label = d.label || '';
      if (d === chosen) o.selected = true;
      audioSourceSettings.appendChild(o);
    });
    if (chosen) {
      localStorage.setItem(AUDIO_INPUT_KEY, chosen.deviceId);
      if (chosen.label) localStorage.setItem(AUDIO_INPUT_LABEL_KEY, chosen.label);
    }
    // The saved input isn't connected at all — say so under the picker
    // instead of silently capturing something else.
    const missing = document.getElementById('audio-input-missing');
    if (missing) {
      missing.hidden = !!chosen || !(saved || savedLabel);
      missing.textContent = `${savedLabel || 'Your saved input'} isn’t connected. Listening uses the input selected above.`;
    }
    if ((saved || savedLabel) && !chosen) {
      console.error('[KAIRO] Saved audio input device not found among current devices — falling back to', audioSourceSettings.value);
    }
  } catch (err) { kairoLogFailure('audio-devices-failed')(err); }
}

audioSourceSettings?.addEventListener('change', () => {
  localStorage.setItem(AUDIO_INPUT_KEY, audioSourceSettings.value || '');
  const label = audioSourceSettings.selectedOptions?.[0]?.dataset.label || '';
  if (label) localStorage.setItem(AUDIO_INPUT_LABEL_KEY, label);
  const missing = document.getElementById('audio-input-missing');
  if (missing) missing.hidden = true;
  // A fresh explicit choice always wins over a stale fallback from before.
  capturingFallbackDevice = false;
  // Picking a different source while a service is already live used to only
  // persist the choice for the NEXT session — the running capture kept
  // silently using the OLD device until something else (the silence
  // watchdog, a track ending) happened to trigger an unrelated rebuild.
  // Take effect immediately, same as every other live audio-recovery path.
  if (isListening && nativeCapture) {
    const want = nativeInputWanted();
    fetch(`${SERVER}/api/capture`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ input: want || '' }) })
      .then(r => r.json()).then(d => {
        if (d.device) { nativeCapture = { device: d.device }; if (micDisplay) micDisplay.textContent = d.device; lastHeardSignalAt = 0; kairoLog('native-capture', { device: d.device, why: 'operator-changed-source' }); }
        else window.kairoProblem?.(`The input couldn't be opened (${kairoErrorText(d, 'unknown')}). The previous one was closed: pick another, or stop and start listening.`, 'input-lost');
      }).catch(kairoLogFailure('capture-change-failed'));
  } else if (isListening) restartAudioCapture('operator-changed-source');
});

refreshDevicesBtn?.addEventListener('click', populateAudioDevices);

// ── Media layer audio output device ─────────────────────────────────────
// Chosen under Settings → Outputs → Audio Output (app_outputs.js), kept under this key and
// applied with HTMLMediaElement.setSinkId() (display.html, and applyMediaSink below).
const MEDIA_OUTPUT_KEY = 'kairo-media-output-device';
// Re-apply the saved device to a freshly (re)connected display window —
// otherwise it only ever learns the choice from a change event, not on
// its own (re)connect.
// Sends the preview video's sound to the device chosen under Outputs → Audio Output.
function applyMediaSink(v) {
  const id = localStorage.getItem(MEDIA_OUTPUT_KEY) || '';
  const target = v || document.querySelector('#slide-preview-media video');
  if (target && typeof target.setSinkId === 'function') target.setSinkId(id).then(
    () => window.kairoProblemCleared?.('media-sink'),
    // The chosen output (the desk) isn't there: the sound plays on this computer's default
    // output instead, which may be the laptop speakers. Said, not silent.
    (err) => window.kairoProblem?.(`Video sound isn't going to the chosen sound output (${err && err.message ? err.message : 'not available'}), so it plays on this computer's default output. Check Settings → Outputs → Audio Output.`, 'media-sink'),
  );
}
window.applyMediaSink = applyMediaSink;
(function reapplySavedMediaVolume() {
  const v = parseInt(localStorage.getItem('kairo-media-volume') || '', 10);
  if (!(v >= 0 && v < 100)) return;
  fetch(`${SERVER}/api/service/media-control`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'volume', value: v / 100 }),
  }).catch(kairoLogFailure('media-volume-restore'));
})();
(function reapplySavedAudioOutput() {
  const deviceId = localStorage.getItem(MEDIA_OUTPUT_KEY) || '';
  if (!deviceId) return;
  fetch(`${SERVER}/api/service/audio-output`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceId }),
  }).catch(kairoLogFailure('audio-output-restore'));
})();
