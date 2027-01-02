'use strict';

// ── Speech-driven auto-advance ("Auto-follow") ─────────────────────────
// THREE engines, splitting "what should be live" from "where in it are
// we":
//  • the detection engine (crates/kairo-detect slides.rs, songs.rs) — listens even
//    with NOTHING live: finds a slide anywhere in the playlists, brings a slide
//    deck up the moment its OPENING is clearly heard, and names the song being
//    sung (same engine as scripture detection). This file only tells it what the
//    church holds and turns what it finds into cards or sends.
//  • src/lyrics_follow.js — once a SONG is live, chases an exact token
//    position (sung verbatim from a known script).
//  • src/slide_follow.js — once a 'slides' deck (not turned Off) is live, keeps the slide it is on and hears its
//    numbered points; its words are followed by the detection engine (crates/kairo-detect engine/deck.rs).
// Only one position-tracking engine is ever live at once; the lookup
// engine runs alongside it independently, so it can still catch the
// NEXT song starting while the current one is still being tracked. Fed
// every {type:'transcript'} the WS delivers (app.js → onTranscript).
// All three degrade by freezing/staying silent — a wrong flip (or a
// wrong autonomous send) mid-service is glaring, a missed one is one
// click.
//
// Driven directly by Start Listening (app.js's handleConnectionState
// calls setAutoFollow(true)/(false) on connect/disconnect) — owner:
// "Start Listening [should be] the universal control... it automatically
// advances based on what it hears in real time." This used to be its own
// separate toggle an operator had to remember to also turn on, which is
// exactly the silently-off failure mode the rest of this product fights
// ("a wrong send is worse than a missed one" cuts both ways — a MISSED
// auto-advance because a second switch was forgotten is a real failure
// too). setAutoFollow is still exported and the HUD's own click handler
// still calls it directly — an operator can pause auto-advance mid-
// service (e.g. wants manual control through one song) without stopping
// audio capture altogether; it's just no longer a REQUIRED separate
// startup step.
let follower = null;
let followItemId = null;
let followStarted = null;   // the item and slide words the follower started on (syncFollowerToPlaylists)
// On exactly while listening — Start Listening is the one control (app.js
// calls setAutoFollow on connect/stop). No separate switch: a slide the
// operator clicks re-syncs the follower from there.
let autoFollow = false;
let followerAdvancing = false; // guard: our own sendSlide must not resync

function songShapeForFollow(item) {
  return { title: item.title || 'Song', blocks: (item.blocks || []).map(b => ({ label: b.label, lines: b.lines || [] })) };
}
const slideFollowTexts = (item) => (item.blocks || []).map(b => b.text || (isPictureBlock(b) ? imageTriggerPhrase(b) : ''));
const followKey = (item) => JSON.stringify(item.type === 'song' ? songShapeForFollow(item) : slideFollowTexts(item));
function firstSlideOfBlock(item, blockIdx) {
  const i = slidesFor(item).findIndex(s => s.blockIndex === blockIdx);
  return i < 0 ? null : i;
}
// A slide's own label doubles as its auto-advance trigger phrase for an
// image block that has no spoken text of its own to match against —
// owner: "if they name the image a custom name, or even the image file
// name is called, it goes up." Custom name wins when it's real (not the
// generic "Slide N" fallback every block gets by default); otherwise
// falls back to the file's own name, captured at upload time
// (b.imageFileName — see uploadMediaFiles/the image-replace handler),
// cleaned into plain words. Genuinely nothing to key off (no custom name,
// no captured filename — e.g. an image inserted before this existed)
// returns '' — flattenSong tokenizes that to zero words, so the block
// simply has no head keys and can never independently trigger a catch-up
// or a jump, which is the correct, safe behavior for "nothing to match".
const isPictureBlock = (b) => !!(b.image || b.imageFileName);
function imageTriggerPhrase(b) {
  if (b.label && !/^slide\s+\d+$/i.test(b.label)) return b.label;
  if (b.imageFileName) return b.imageFileName.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
  return '';
}
// A 'slides' deck follows the speaker (src/slide_follow.js) only when its Auto-Deploy switch is on: the deck's one
// control (owner, 26 Nov 2026, docs/SLIDES_OUTPUT_FOUNDATIONS.md). Off means off. A deck with no words to match (a
// photo set with no names) simply never moves on its own.
function followModeOf(item) {
  if (!item || item.type !== 'slides') return null;
  return item.auto ? 'slide' : null; // src/slide_follow.js — one behaviour for every deck
}
// Kept as a thin alias — several call sites below only care "is SOME
// slides-follow engine eligible", not which one.
function sermonFollowEligible(item) {
  return !!followModeOf(item);
}
// fromIndex is always a SLIDE index (matching what sendSlide/slidesFor
// use everywhere else) regardless of which engine starts — translated to
// a block index internally for the lyrics follower, which tracks blocks.
// A song moves on by itself only when the operator has switched Auto-Deploy on for that song (its switch
// beside Actions) and the Bible tab's master Auto-Deploy is on. Until the song follower is fully polished,
// a song that has not been switched on is never advanced by it.
// The Bible tab's Auto-Deploy is the master for everything Kairo puts up by itself: with it off, a deck's
// follower does not move the deck either (it used to, ignoring the master).
const autoDeployMasterOn = () => !(window.KairoAutoDeployOn && !window.KairoAutoDeployOn());
// What the decider needs to know of the screen (auto_show.js).
const screenNow = () => ({
  listening: autoFollow, master: autoDeployMasterOn(), live: liveSlideKey, following: follower && followItemId, singing: followingSong(),
  movedAt: lastSlideMoveAt, byHand: lastMoveByHand, now: Date.now(),
});
// Every slide or song that goes up with no click comes through here: the decider says what to do with what was heard, and a slide
// it shows is sent. Answers 'show', 'offer' (the caller has the card) or 'ignore'.
let lastDecision = '';
function autoShow(item, e) {
  const { act, why } = window.KairoAutoShow.decide({ itemId: item.id, armed: !!item.auto, ...e }, screenNow());
  const said = `${e.kind} ${item.id}:${e.index} ${act} ${why}`;   // a song still being sung gets the same answer with every line: logged once
  if (said !== lastDecision) debugLog('auto-show', { kind: e.kind, itemId: item.id, index: e.index, from: liveSlideKey, strength: e.strength, by: e.by, act, why });
  lastDecision = said;
  if (act !== 'show') return act;
  if (e.kind === 'cue') sendSlide(item, e.index, { auto: true, source: 'cue' });
  else if (e.kind === 'follow') {
    followerAdvancing = true;
    Promise.resolve(sendSlide(item, e.index, { auto: true, follow: true })).finally(() => { followerAdvancing = false; });
  } else {
    const at = playlists.find((p) => p.id === e.playlistId) || playlists.find((p) => p.items?.includes(item));
    openFound({ kind: 'slide', playlistId: at.id, itemId: item.id, index: e.index }, { send: true, auto: true });
  }
  return act;
}
// The slide of a part that shows a line of it (the follower's own form of the line), else the part's first; null when it has none.
function slideOfLine(item, blockIdx, line) {
  const first = firstSlideOfBlock(item, blockIdx), LF = window.KairoLyricsFollow;
  if (first == null || !line) return first;
  const lang = LF.flattenSong(songShapeForFollow(item)).lang;
  return Math.max(first, window.KairoServiceLogic.slideForLine(slidesFor(item), first, blockIdx, line, (t) => LF.tokenizeKeys(t, lang).join('')));
}
// The operator put up a slide of the song followed: it is followed from that slide's first line. A click on the slide the singers
// are on already leaves the follower where it is.
function followFrom(item, index) {
  const s = slidesFor(item)[index], LF = window.KairoLyricsFollow;
  if (!s) return;
  const blockIdx = s.blockIndex ?? 0, at = follower.lines[follower.nextLine - 1];
  if (at && at.blockIdx === blockIdx && follower.blockIdx === blockIdx && slideOfLine(item, blockIdx, at.s) === index) return;
  const line = (s.lines || []).map((l) => LF.tokenizeKeys(l, follower.lang).join('')).find(Boolean);
  follower.resync(blockIdx, Date.now(), line);
}
// The singers are in another part of the song, or back at an earlier slide of this one.
function moveSong(item, blockIdx, line, by) {
  const index = slideOfLine(item, blockIdx, line);
  if (index != null) autoShow(item, { kind: 'follow', index, by });
}
function startFollower(item, fromIndex) {
  if (!item) return;
  if (item.type === 'song') {
    const LF = window.KairoLyricsFollow;
    if (!LF) return;
    if (!item.auto) { stopFollower(); return; }
    follower = new LF.LyricsFollower(songShapeForFollow(item), {
      onAdvance: (e) => moveSong(item, e.toBlockIdx, e.line, e.reason),
      onBack: (e) => moveSong(item, e.blockIdx, e.line, `back-${e.reason}`),
      onPosition: (s) => { renderFollowHud(s); followSlideInVerse(item, s); },
      // The slide up is nearly sung out: the next goes up for the singers to read on. Not when another has been put up since.
      onEnding: (e) => { if (liveSlideKey === `${item.id}:${e.slide}` && slidesFor(item)[e.slide + 1]) autoShow(item, { kind: 'follow', index: e.slide + 1, by: 'ahead' }); },
      slideEnds: (lines, lang) => window.KairoServiceLogic.slideEnds(slidesFor(item), lines, (t) => LF.tokenizeKeys(t, lang).join('')),
    });
    followItemId = item.id;
    followStarted = { item, key: followKey(item) };
    debugLog('song-follow-start', { itemId: item.id, title: item.title, fromIndex });
    if (fromIndex != null) followFrom(item, fromIndex);
  } else if (followModeOf(item) === 'slide') {
    const SF = window.KairoSlideFollow;
    if (!SF) return;
    const texts = slideFollowTexts(item);
    const f = new SF.SlideFollower({ slides: texts }, {
      onAdvance: (e) => onSlideFollowAdvance(item, e),
      onPosition: (s) => renderFollowHud(s),
    });
    follower = f;
    followItemId = item.id;
    followStarted = { item, key: followKey(item) };
    if (fromIndex != null) follower.resync(fromIndex);
    // The detection engine follows the deck through the speech, as it follows a Bible passage.
    engineDeck('', { deck: item.id, slides: texts, index: fromIndex ?? 0 });
    debugLog('slide-follow-start', { itemId: item.id, slides: texts.length, fromIndex: fromIndex == null ? null : fromIndex });
    slideScriptureRefs(texts).then((refs) => { if (follower === f && refs) f.setRefs(refs); });
  } else {
    return;
  }
  renderFollowHud(follower.snapshot());
}
// A verse cut into several slides is followed slide by slide: the follower's block moves with the verse, and its line says which
// slide of it the singers are on. Forward only, and not faster than one slide a second.
let lastVerseMoveAt = 0;
function followSlideInVerse(item, s) {
  if (!follower || followItemId !== item.id || s.frozen || followerAdvancing) return;
  if (!liveSlideKey || !liveSlideKey.startsWith(`${item.id}:`)) return;
  const now = Date.now();
  if (now - Math.max(lastVerseMoveAt, lastSlideMoveAt) < 1000) return;
  const LF = window.KairoLyricsFollow;
  const line = follower.lines && follower.lines[s.lineIdx];
  if (!line) return;
  const target = window.KairoServiceLogic.slideForLine(slidesFor(item), Number(liveSlideKey.slice(item.id.length + 1)), s.blockIdx, line.s, (t) => LF.tokenizeKeys(t, follower.lang).join(''));
  if (target < 0) return;
  lastVerseMoveAt = now;
  autoShow(item, { kind: 'follow', index: target, by: 'line' });
}
// The deck the detection engine follows (server: /api/follow/deck, kairo-detect engine/deck.rs).
function engineDeck(path, body) {
  fetchWithTimeout(`${SERVER}/api/follow/deck${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
  }).catch((err) => debugLog('slide-follow-engine-failed', { path, error: err.message }));
}
let engineMoving = false;   // the engine's own move must not be sent back to it
// The speaker reached another slide of the live deck (the engine's `slide-follow`).
function onEngineSlideFollow(msg) {
  if (!msg || !autoFollow || !follower || !follower.slides || followItemId !== msg.deck) return;
  const item = allItems().find(i => i.id === msg.deck);
  if (!item || !follower.slides[msg.index]) return;
  follower.resync(msg.index);
  engineMoving = true;
  try { onSlideFollowAdvance(item, { toIndex: msg.index, confidence: 1, by: 'words', heard: null }); } finally { engineMoving = false; }
}
function stopFollower() {
  if (follower && follower.slides) engineDeck('/clear');
  if (follower) debugLog('slide-follow-stop', { itemId: followItemId });
  follower = null; followItemId = null; followStarted = null; renderFollowHud(null);
}
// After any change to the playlists (saveAll, the disk copy loaded): a follower whose item was
// deleted, by whatever path, stops; one whose slides changed starts again on them from the slide on
// screen, so it never sends a slide by its old position.
function syncFollowerToPlaylists() {
  if (!follower || !followStarted) return;
  const item = allItems().find(i => i.id === followItemId) || null;
  const change = followerChange(followStarted, item, item && followKey(item));
  if (change === 'stop') stopFollower();
  else if (change === 'restart' && item.type !== 'song' && !followModeOf(item)) stopFollower();
  else if (change === 'restart') {
    const live = liveSlideKey && liveSlideKey.startsWith(`${item.id}:`) ? Number(liveSlideKey.slice(item.id.length + 1)) : null;
    startFollower(item, live ?? (follower.slides ? follower.index : null));   // cleared from the screen, a deck stays where it was
  }
}

// ── Section cues ───────────────────────────────────────────────────────────
// The band's guide track named the section starting now (kairo-server guide.rs), or its tracks sent
// a MIDI cue (midi.rs): the section's first slide goes up (src/section_cues.js picks which). A spoken
// call and a numbered marker are for the song open here, else the song on screen; a band cue only for the song on screen. The
// Bible tab's master Auto-Deploy rules it, as it rules everything Kairo puts up by itself. What it did
// goes to Settings → Audio → Guide track, or Settings → MIDI.
// The song a band's own Clear took down, and the slide it was on: its next cue brings it back. The clear arrives here by way
// of the server (clearLive), so the cue only says one is coming. Clearing anything else forgets the song.
let bandCleared = null;   // { id, index }
let bandClearAt = 0;
const BAND_CLEAR_MS = 3000;
function onBandClear() { bandClearAt = Date.now(); }
function noteCleared() {
  const live = liveItemAnywhere(), byBand = Date.now() - bandClearAt < BAND_CLEAR_MS;
  bandClearAt = 0;
  bandCleared = byBand && live && live.type === 'song' ? { id: live.id, index: Number(liveSlideKey.slice(live.id.length + 1)) } : null;
}
const clearedSong = () => (!liveSlideKey && bandCleared ? itemAnywhere(bandCleared.id) : null);
function songForCue(band) {
  const open = !band && allItems().find(i => i.id === activeItemId);
  if (open && open.type === 'song') return open;
  const live = liveItemAnywhere() || (band ? clearedSong() : null);
  return live && live.type === 'song' ? live : null;
}
// A band cue beats the listening, as an operator's click does: the follower is already on the slide sent
// (sendSlide), it stays in that section as long as the screen is left to the operator after a click, and
// nothing found from speech takes the screen straight away.
function holdForCue(item) {
  lastSlideMoveAt = Date.now();
  lastMoveByHand = true;
  if (follower && followItemId === item.id) follower.hold(window.KairoAutoShow.BY_HAND_MS);
}
function onSectionCall(msg) {
  const said = msg && msg.name ? msg.name : 'Next section';
  const band = !!msg && msg.source === 'band';
  const report = (what) => {
    debugLog('section-cue', { name: msg && msg.name, source: msg && msg.source, what });
    window.dispatchEvent(new CustomEvent('kairo-section-cue', { detail: { name: said, what, source: msg && msg.source } }));
  };
  if (!autoDeployMasterOn()) return report('Auto-send is off');
  const item = songForCue(band);
  if (!item) return report(band ? 'No song is on screen' : 'No song open or on screen');
  const slides = slidesFor(item);
  const live = liveSlideKey && liveSlideKey.startsWith(`${item.id}:`) ? Number(liveSlideKey.slice(item.id.length + 1)) : -1;
  const labels = (item.blocks || []).map(b => b.label || '');
  const t = window.KairoSectionCues.target(msg && msg.name, slides, labels, live, { exact: band });
  if (t.index == null) return report(`${item.title || 'This song'} has ${t.why}`);
  report(`${item.title || 'Song'}: ${t.section}`);
  autoShow(item, { kind: 'cue', index: t.index });
  if (band) holdForCue(item);
}
// A band cue's Next or Previous slide (Settings → MIDI): steps what is on screen. With nothing there it only brings back
// the song the band cleared: Next at the slide after, Previous at the one that was up.
function bandStep(delta) {
  const back = clearedSong();
  if (back) {
    sendSlide(back, Math.min(slidesFor(back).length - 1, bandCleared.index + Math.max(0, delta)), { direct: true });
    return holdForCue(back);
  }
  if (!liveSlideKey) return debugLog('section-cue', { name: delta > 0 ? 'Next slide' : 'Previous slide', source: 'band', what: 'Nothing is on screen' });
  advanceLiveSlide(delta, { direct: true });
  const live = liveItemAnywhere();
  if (live && live.type === 'song') holdForCue(live);
}

// ── Slide follow and the Bible layer ──────────────────────────────────────
// Bible is the top layer: a verse covers the live slide. What's up there
// now (app.js tells us), and whether Kairo put it up itself.
let bibleOnTop = false;
const VERSE_KEPT_MS = 10000;
let bibleLive = null; // { book, chapter, verse, text, auto, byDeck, at }
let ownVerseRef = null; // a verse the slide follower sent through the Bible

function onLayerState(msg) {
  bibleOnTop = !!(msg && msg.bibleOnTop);
  if (!bibleOnTop) bibleLive = null;
}
// A verse went live. The detection engine moves the deck to the slide that carries it (kairo-detect deck.rs `deck_on_verse`).
function noteBibleVerse(v, auto) {
  if (!v || !v.book) return;
  bibleLive = { book: v.book, chapter: Number(v.chapter), verse: Number(v.verse), text: v.text || '', auto: !!auto || v.reference === ownVerseRef, byDeck: v.reference === ownVerseRef, at: Date.now() };
  bibleOnTop = true;
}

const slideRefsCache = new Map();
async function slideScriptureRefs(texts) {
  const key = texts.join('\u0001');
  if (slideRefsCache.has(key)) return slideRefsCache.get(key);
  try {
    const res = await fetchWithTimeout(`${SERVER}/api/slides/scripture`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ texts }),
    });
    const refs = (await res.json()).refs || null;
    if (refs) slideRefsCache.set(key, refs);
    return refs;
  } catch (err) { debugLog('slide-refs-failed', { msg: String((err && err.message) || err).slice(0, 200) }); return null; }   // the slide shows without verse links
}

// The follower moved the deck: the new slide goes on the slide layer, and that is all. A verse on the Bible layer stays
// until it is cleared or another verse replaces it (owner, 26 Nov 2026: every output element owns its layer).
// A scripture slide reached by its words, with its verse not up, is shown through the Bible (the church's Bible theme),
// not as a slide.
function onSlideFollowAdvance(item, e) {
  const idx = e.toIndex;
  if (idx == null || `${item.id}:${idx}` === liveSlideKey) return;
  const s = follower && follower.slides ? follower.slides[idx] : null;
  // Not to be put up: whoever follows the deck goes back to the slide that is.
  if (autoShow(item, { kind: 'follow', index: idx, by: e.by }) !== 'show') {
    const live = liveSlideKey?.startsWith(`${item.id}:`) ? Number(liveSlideKey.slice(item.id.length + 1)) : null;
    if (live != null && follower) { follower.resync(live); engineDeck('/at', { index: live }); }
    return;
  }
  const refs = (s && s.refs) || [];
  const covers = (v) => !!v && (window.KairoSlideMarkers ? window.KairoSlideMarkers.carries(s, v) : refs.some(r => r.book === v.book && r.chapter === v.chapter && v.verse >= r.verse && v.verse <= r.verseEnd));
  const text = (s && s.text) || '';
  const scriptureLed = refs.length && refs[0].raw && text.trim().indexOf(refs[0].raw) <= 2;
  // A verse just cited or picked was asked for by name; the deck's was only read off its words, so it doesn't replace that one.
  const justNamed = bibleOnTop && !!bibleLive && !bibleLive.byDeck && Date.now() - bibleLive.at < VERSE_KEPT_MS;
  if (e.by === 'words' && scriptureLed && !justNamed && !(bibleOnTop && covers(bibleLive))) sendVerseThroughBible(refs[0]);
}
async function sendVerseThroughBible(ref) {
  try {
    const res = await fetchWithTimeout(`${SERVER}/api/lookup`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ book: ref.book, chapter: ref.chapter, verse: ref.verse }),
    });
    const v = (await res.json()).result;
    if (!v) return;
    ownVerseRef = v.reference;
    await fetchWithTimeout(`${SERVER}/api/service/send`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ verse: v, auto: true }),   // the follower's own send, not the operator's choice
    });
  } catch (err) { debugLog('slide-follow-verse-failed', { ref, error: err.message }); }
}

// Called by app.js after a Theme Studio / Full-Edit autosave — if the
// edited theme (or per-slide style) is what's LIVE right now, re-push it
// so the output updates without the operator hitting Send again. The
// simple "verse on the output's default theme" case is already covered
// by the look-update broadcast in app.js; this catches item-assigned
// themes and the live timer, which that broadcast doesn't carry.
function resendLiveForThemeEdit(themeId) {
  let did = false;
  if (liveSlideKey) {
    const [id, idxStr] = liveSlideKey.split(':');
    const item = findItem(id);
    if (item) {
      const eff = slideThemeLook(slidesFor(item)[Number(idxStr)], item) || itemLookOverride(item) || themeForItem(item);
      if (themeId == null || (eff && eff.id === themeId)) { sendSlide(item, Number(idxStr), { auto: true, source: 'refresh' }); did = true; }
    }
  }
  const liveSeg = segmentList.find(s => s.status === 'live');
  if (liveSeg) {
    const eff = themeForItem({ ...liveSeg, type: 'timer' });
    if (themeId == null || (eff && eff.id === themeId)) { sendTimerSegment(liveSeg, { resend: true }); did = true; }
  }
  return did;
}
// Just the live timer segment (its warn/overtime colours changed) — no
// touching the slide layer.
function resendLiveTimer() {
  const liveSeg = segmentList.find(s => s.status === 'live');
  if (liveSeg) { sendTimerSegment(liveSeg, { resend: true }); return true; }
  return false;
}
// Per-slide style (Full-Edit item mode) changed for a specific item+slide.
// Full-scale edit's autosave (scheduleItemStyleAutosave, app.js) used to
// only persist + re-push if live — nothing ever told the Stack view's
// slide thumbnails or the Timer grid's segment cards to actually repaint,
// so an edit (a new background image, a moved text layer, whatever) sat
// saved and correct but invisible in either thumbnail until the operator
// happened to leave and come back to that view, which rebuilds it fresh
// regardless. Cheap enough to just refresh both unconditionally rather
// than track which one the edited item actually belongs to.
function refreshThumbnails() {
  renderStack();
  renderTimerGrid();
}

// Is this slide (or timer segment) on the screens now? Editors hold their changes to it until Save (live_edit.js).
function slideIsOnScreen(itemId, slideIndex) {
  return liveSlideKey === `${itemId}:${slideIndex}` || segmentList.some(s => s.id === itemId && s.status === 'live');
}

// An edit to a slide's words, fields or look: a slide that is up keeps its old version on the screens until Save (live_edit.js).
// `slideIndex` null: whichever slide of the item is up. Any other slide is only saved; it shows the new version when it is sent.
function holdLiveSlideEdit(itemId, slideIndex = null) {
  const at = slideIndex != null ? slideIndex : (String(liveSlideKey || '').startsWith(`${itemId}:`) ? Number(liveSlideKey.slice(itemId.length + 1)) : null);
  if (at == null || !slideIsOnScreen(itemId, at)) return;
  window.KairoLiveEdit.edited(`slide:${itemId}:${at}`, true, slideEditPush(itemId, at));
}
// What Save sends for a held edit to one slide of an item.
function slideEditPush(itemId, at) {
  return () => { try { resendLiveForSlideStyleEdit(itemId, at); } catch (err) { debugLog('slide-style-resend-failed', { error: String((err && err.message) || err) }); } };
}

function resendLiveForSlideStyleEdit(itemId, slideIndex) {
  // Timer segments aren't playlist items (they live in segmentList, not
  // service.items — see getTimerItem) — a live segment being edited in
  // Full-scale edit (e.g. adding a video background) needs the SAME
  // "re-push what's already live" treatment a regular slide gets below,
  // otherwise the change just sits saved until the operator manually
  // stops/starts the segment to see it. Segments only ever have one
  // slide (index 0), unlike a real item's multiple slides.
  const liveSeg = segmentList.find(s => s.id === itemId && s.status === 'live');
  if (liveSeg) { sendTimerSegment(liveSeg, { resend: true }); return true; }
  if (!liveSlideKey || liveSlideKey !== `${itemId}:${slideIndex}`) return false;
  const item = findItem(itemId);
  if (!item) return false;
  sendSlide(item, slideIndex, { auto: true, source: 'refresh' });
  return true;
}

// A library or bank song as a playlist item: a copy of its own, with all the song holds (its CCLI number and copyright for the
// usage report, each part's slide breaks, the link to its English lines).
function songItem(h) {
  const item = {
    id: uid('song'), type: 'song', songBank: true,
    title: h.title, author: h.author, year: h.year,
    ...(h.ccli ? { ccli: h.ccli } : {}), ...(h.copyright ? { copyright: h.copyright } : {}),
    linesPerSlide: DEFAULT_LINES_PER_SLIDE, longAlone: true,
    blocks: JSON.parse(JSON.stringify(h.blocks || [])),
  };
  if (h.themeId) { item.themeId = h.themeId; linesForTheme(item, h.themeId); }
  return item;
}

// Puts a library or bank song straight into the open playlist: the Songs
// list's Add, and a song heard and added. No confirm step: there's no operator standing at that modal
// mid-service to click Confirm, so an autonomous match has to land
// directly, the same way a detected scripture reference sends without
// anyone confirming it first.
function addHymnToPlaylist(h, playlist = service) {
  const item = songItem(h);
  // Mirrors openAddConfirm's own default (the manual "Add" modal) — a bank
  // hymn with no stored themeId falls back to the lyrics theme, not
  // whatever the operator's general output theme happens to be. This path
  // has no operator confirm step to catch a wrong theme before it's live.
  if (!item.themeId) {
    const lyrics = (typeof looks !== 'undefined' && Array.isArray(looks)) ? looks.find(l => l.id === 'lyrics-block') : null;
    if (lyrics) item.themeId = lyrics.id;
  }
  archiveImportToDefault(item, playlist);
  playlist.items.push(item);
  saveService();
  renderSidebar();
  renderStack();
  return item;
}

// ── A song switched on while it is being sung ────────────────────
let lastSlideMoveAt = 0, lastMoveByHand = false;   // when a slide last went up by any route but a refresh, and whether the operator sent it (sendSlide)
// The engine names a song once, and not again for five minutes, so its offer has
// come and gone: the switch did nothing (live, 22 Dec 2026). It goes up at the next line clearly heard, on that line's slide.
const SONG_NAMED_MS = 5 * 60 * 1000, LAST_WORDS_MS = 10000;
const songsNamed = new Map();   // title -> when the engine last named it
let songToShow = null;          // { item, live: what was up when it was switched on }
let lastFinalAt = 0;
function awaitSungLine(item) {
  songToShow = null;
  const named = songsNamed.get(window.KairoSongIdentify.normTitle(item.title));
  if (item.type !== 'song' || !autoFollow || songCopies(item).some((it) => liveSlideKey?.startsWith(`${it.id}:`)) || !(Date.now() - named < SONG_NAMED_MS)) return;
  songToShow = { item, live: liveSlideKey };
  if (Date.now() - lastFinalAt < LAST_WORDS_MS) showSungSong(lastFinalText);
}
function showSungSong(text) {
  const { live } = songToShow, item = itemAnywhere(songToShow.item.id);
  // Something else went up, or the song was switched off or removed: no longer wanted.
  if (liveSlideKey !== live || !item?.auto) { songToShow = null; return; }
  const at = new window.KairoLyricsFollow.LyricsFollower(songShapeForFollow(item)).locate(text);
  const index = at && slideOfLine(item, at.blockIdx, at.line);
  if (index == null) return;
  if (autoShow(item, { kind: 'sung', index, strength: 1 }) === 'show') songToShow = null;
}
// A song added to a playlist is kept in Default as well (archiveImportToDefault): one song to the operator, so one switch.
function songCopies(item) {
  if (item.type !== 'song') return [item];
  const kept = item.libraryId || item.id;
  const linked = playlists.flatMap((p) => p.items || []).filter((it) => it.type === 'song' && (it.id === kept || it.libraryId === kept));
  return linked.includes(item) ? linked : [item, ...linked];
}
// The file's Auto-Deploy switch, saved with the item so it goes wherever the item goes.
function setItemAuto(item, on) {
  const copies = songCopies(item);
  for (const it of copies) if (on) it.auto = true; else delete it.auto;
  saveService();
  if (on) awaitSungLine(item);
  // A song already on the screen starts or stops being followed as its switch is flipped.
  const shown = item.type === 'song' && liveSlideKey && copies.find((it) => liveSlideKey.startsWith(`${it.id}:`));
  if (shown) {
    if (on && autoFollow) startFollower(shown, Number(liveSlideKey.slice(shown.id.length + 1)));
    else if (!on && followItemId === shown.id) stopFollower();
  }
  // A deck already on screen starts or stops following as its switch is flipped: off means off.
  if (item.type === 'slides' && liveSlideKey && liveSlideKey.startsWith(`${item.id}:`)) {
    if (on && autoFollow && followItemId !== item.id) startFollower(item, Number(liveSlideKey.slice(item.id.length + 1)));
    else if (!on && followItemId === item.id) stopFollower();
  }
}

// ── Slides: the engine finds them (kairo-detect slides.rs), so the same audio gives the same finds on every device. It is
// told, while listening, every slide of every deck in every playlist (itemsToFind), every song by its title, and the staged decks by their opening; and which deck is live (that one is
// followed, not found). A slide found from somewhere else is offered in Possible Matches, and sent by itself only if the
// decider says so (auto_show.js). A staged deck whose opening is heard is brought up the same way.
// The same words can be in several decks: they are found in the one on screen, else in the open playlist, else in the newest file
// (the engine keeps the first it is given). An id holds when it was made.
function madeAt(item) {
  const at = parseInt(String(item.id).split('-')[1], 36);
  return at > 1.5e12 && at < 1e13 ? at : 0;
}
function itemsToFind(lists, openId, liveId) {
  const all = lists.flatMap((p) => (p.items || []).map((it) => ({ p, it })));
  const first = ({ p, it }) => (it.id === liveId ? 2 : p.id === openId ? 1 : 0);
  return all.sort((a, b) => first(b) - first(a) || madeAt(b.it) - madeAt(a.it));
}
const openingOf = (item) => { const b = (item.blocks || [])[0]; return b ? b.text || (isPictureBlock(b) ? imageTriggerPhrase(b) : '') : ''; };
// Staged decks by their opening: of two that open the same way the newest stands for both, so an older one never comes up in its place.
function decksToFind(items, liveId) {
  const seen = new Set(), said = (t) => (t.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(' ');
  return [...items].filter((i) => i.type === 'slides' && i.id !== liveId).sort((a, b) => madeAt(b) - madeAt(a)).filter((i) => {
    const key = said(openingOf(i));
    return !key || (!seen.has(key) && !!seen.add(key));
  }).filter((i) => i.auto).map((i) => ({ id: i.id, opening: openingOf(i) }));
}
let slidesDirty = true, slidesSentFor = '', slidesSyncTimer = null;
const slideEntries = new Map();   // the key the engine echoes -> the slide it stands for
function markSlidesDirty() { slidesDirty = true; scheduleSlidesSync(); }
function scheduleSlidesSync() {
  if (slidesSyncTimer) return;
  slidesSyncTimer = setTimeout(() => { slidesSyncTimer = null; syncSlidesToEngine(); }, 150);
}
function syncSlidesToEngine(force) {
  if (!service) return;
  const liveId = liveSlideKey ? liveSlideKey.split(':')[0] : null;
  const state = `${liveId}|${activePlaylistId}|${autoFollow}`;
  if (!force && !slidesDirty && state === slidesSentFor) return;
  slidesDirty = false;
  slidesSentFor = state;
  syncPlannedSongs();
  slideEntries.clear();
  const slides = [];
  const add = (e) => { const key = `${e.playlistId}|${e.itemId}|${e.index}`; slideEntries.set(key, e); slides.push({ key, auto: !!e.auto, song: e.kind === 'song', item: e.itemId, text: e.text }); };
  for (const { p, it } of itemsToFind(playlists, activePlaylistId, liveId)) {
    // A song or hymn is found by its title being said (offered, never sent on that alone).
    if (it.type === 'song' && it.title) { add({ playlistId: p.id, playlistName: p.name, itemId: it.id, itemTitle: it.title, index: 0, text: it.title, kind: 'song', auto: !!it.auto }); continue; }
    if (it.type !== 'slides') continue;
    // auto: the file's Auto-Deploy switch is on, so finding any of its slides sends it. A deck set to Off never does.
    (it.blocks || []).forEach((b, i) => { if (b && b.text) add({ playlistId: p.id, playlistName: p.name, itemId: it.id, itemTitle: it.title || 'Slides', index: i, text: b.text, auto: !!it.auto }); });
  }
  const liveItem = liveItemAnywhere(), liveCopies = liveItem ? songCopies(liveItem).map((i) => i.id) : liveId ? [liveId] : [];
  // Staged decks of the current playlist whose Auto-Deploy switch is on (rule 5, docs/SLIDES_OUTPUT_FOUNDATIONS.md), not the live one.
  const decks = decksToFind(service.items, liveId);
  fetchWithTimeout(`${SERVER}/api/detect/slides`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ on: autoFollow, slides, decks, exclude: liveCopies }),
  }, 15000).catch(() => { slidesSentFor = ''; slidesDirty = true; });   // not delivered: the next change or start sends it again
}

function onSlideHeard(msg) {
  // A staged deck whose opening was heard. One not put up is offered, unless the finder found that very slide in the same breath.
  const deck = msg.deck && findItem(msg.deck.id);
  if (deck && autoShow(deck, { kind: 'opening', index: 0, playlistId: activePlaylistId, strength: 1 }) === 'offer') {
    const first = [...slideEntries.values()].find((e) => e.itemId === deck.id && e.index === 0);
    if (first && !(msg.slides || []).some((f) => slideEntries.get(f.key) === first)) window.KairoSlideOffer?.({ ...first, auto: false, ambiguous: false, confidence: msg.deck.confidence });
  }
  for (const f of msg.slides || []) {
    const e = slideEntries.get(f.key), item = e && itemAnywhere(e.itemId);
    if (!item) continue;
    if (autoShow(item, { kind: e.kind === 'song' ? 'title' : 'slide', index: e.index, playlistId: e.playlistId, strength: f.confidence, ambiguous: f.ambiguous }) === 'offer') {
      window.KairoSlideOffer?.({ ...e, auto: f.auto, ambiguous: f.ambiguous, confidence: f.confidence });
    }
  }
}

// ── Which song is it? The engine scores every final against the library and the worship pack; a match is offered in
// Possible Matches while the room is singing, never sent. The offer is made once per song for a few minutes, and not for a
// song that is live or already in the playlist. A sung song nothing holds is looked up online (song_lookup.js), if the
// church has switched that on under Settings → Integrations.
let lastFinalText = '';
let lastLibraryMatchAt = 0;
let songLookup = null;
const singingNow = () => !!(window.KairoSinging && window.KairoSinging.active);
const sameTitle = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

// A song of that title in any playlist, and the slide of it holding a lyric line (the first slide if the line is not found).
// An item wherever it is: the operator may have opened another playlist since it went up (findItem knows only the open one).
function itemAnywhere(id) {
  for (const p of playlists) for (const it of p.items || []) if (it.id === id) return it;
  return null;
}
const liveItemAnywhere = () => (liveSlideKey ? itemAnywhere(liveSlideKey.split(':')[0]) : null);
function playlistSong(title) {
  const SI = window.KairoSongIdentify;
  const want = SI.normTitle(title);
  const open = playlists.filter((p) => p.id === activePlaylistId);
  for (const p of [...open, ...playlists]) for (const it of p.items || []) if (it.type === 'song' && SI.normTitle(it.title) === want) return { playlist: p, item: it };
  return null;
}
// The slide of a song that shows a line of it: the one a song goes up on, so it opens where the singers are.
function slideIndexForLine(item, line) {
  const LF = window.KairoLyricsFollow, lang = LF.flattenSong(songShapeForFollow(item)).lang;
  const key = (t) => LF.tokenizeKeys(t, lang).join('');
  const want = key(line);
  const bi = want ? (item.blocks || []).findIndex((b) => (b.lines || []).some((l) => key(l) === want)) : -1;
  return bi < 0 ? 0 : slideOfLine(item, bi, want) ?? 0;
}

// Which song is being sung is the detection engine's work (kairo-detect songs.rs), so the same audio gives the same songs on every
// device. It holds the church's songs, which this sends it, and the worship pack, which the server reads from disk. It says
// `song-heard` when a final matched a song or one is newly worth offering; this turns those into cards.
let songsSentKey = '';
function syncSongsToEngine(force) {
  if (typeof window.allHymns !== 'function') return;
  const pool = window.allHymns();
  // The same songs as last time need no second sending (a song edited keeps its id: the library hook forces).
  const key = `${pool.length}:${pool.length ? pool[pool.length - 1].id : ''}`;
  if (!force && key === songsSentKey) return;
  songsSentKey = key;
  const songs = pool.map((h) => ({ id: h.id, title: h.title, author: h.author || '', lang: h.lang, lines: (h.blocks || []).flatMap((b) => b.lines || []).map(String) }));
  fetchWithTimeout(`${SERVER}/api/detect/songs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ songs }) }, 15000)
    .catch(() => { songsSentKey = ''; });   // not delivered: the next start sends it again
}

// The one song being sung, as far as can be told (song_choice.js), on a card to add it from. None is shown while the song is known
// (it is live, or was just added from the card): while it is the answer or is being followed, and a moment after, since a misheard
// line names other songs.
const SONG_KNOWN_MS = 10000;
const SONG_OFFERED_MS = 45000;   // a song on its own card this recently is the one put to the operator
const songsHeard = window.KairoSongChoice.listener();
const SONG_ADDED_MS = 600000;    // sung again later in the service, a song added from its card is put up like any other
let addedSong = '', addedAt = 0, knownHeardAt = 0;
const justAdded = (now) => (now - addedAt < SONG_ADDED_MS ? addedSong : '');
function songToOffer({ song, sure }, { live, following, offered, now }) {
  const { sameSong } = window.KairoSongChoice;
  const isKnown = !!song && [live, justAdded(now)].some((k) => k && sameSong(k, song.title));
  if ((live && following) || isKnown) knownHeardAt = now;
  if (!song || now - knownHeardAt < SONG_KNOWN_MS) return null;
  // One song at a time: only another it can only be takes the place of a song offered on its own card.
  if (offered && (!sure || sameSong(offered, song.title))) return null;
  return song;
}
// A song it can only be adds itself to the open playlist, and is never put on screen by it. Under the same master switch as
// everything else done with no click, and once for a song: taken out again, it stays out.
const addedAlone = [];
function addSureSong(song) {
  if (!autoFollow || !autoDeployMasterOn() || song.open || (song.online && settings.songLookupOnline === false)) return;
  if (addedAlone.some((t) => window.KairoSongChoice.sameSong(t, song.title))) return;
  addedAlone.push(song.title);
  debugLog('song-added-alone', { title: song.title });
  song.add().then((item) => {
    showLikelySong(null);
    window.KairoSongAdded?.(song.title);
    const at = playlists.find((p) => p.items?.includes(item));
    if (at) window.KairoSlideOffer?.({ kind: 'song', playlistId: at.id, playlistName: at.name, itemId: item.id, itemTitle: item.title, index: 0, text: 'Added to the playlist' });
  }).catch(kairoLogFailure('song-added-alone'));   // the words didn't come: it is still on its card, to add by hand
}
let likelySong = null;
function showLikelySong(song) {
  likelySong = song;
  const line = () => { if (likelySong === song) showLikelySong(song); };
  window.KairoLikelySong?.(song && { ...song, line: sungLineOf(song, line) });
}
function offerLikelySong(heard, live, pool) {
  const offered = window.KairoSongOffered?.();
  const s = songToOffer(heard, {
    live: live && live.type === 'song' ? live.title : '', following: followingSong(), now: Date.now(),
    offered: offered && Date.now() - offered.at < SONG_OFFERED_MS ? offered.title : '',
  });
  if (!s) { showLikelySong(null); return; }
  offerSong(s, heard.sure, pool);
}
function offerSong(s, sure, pool) {
  const held = playlistSong(s.title);
  const own = s.source === 'library' ? pool.find((h) => h.id === s.id) : null;
  const add = held ? () => window.KairoService?.openFound?.({ kind: 'slide', playlistId: held.playlist.id, itemId: held.item.id, index: 0 }, { send: false })
    : own ? () => addHymnToPlaylist(own)
    : () => addPackSong(s.id, s.title, s.author || '');
  const song = {
    id: s.id, title: s.title, artist: s.author || '', online: !held && !own, open: !!held, words: held ? held.item : own,
    add: async () => { const item = await add(); addedSong = s.title; addedAt = knownHeardAt = Date.now(); return item; },
  };
  showLikelySong(song);
  if (sure) addSureSong(song);
}

// The line of a suggested song that is being sung, so that anyone can check the song against what they hear. The church's own
// songs have their words here; the pack holds none, so they are fetched once, by the song's number.
const HEARD_FOR_LINE_MS = 12000;
const songLines = new Map();   // song id -> { song (songWords), line }, or { waiting } while its words are on their way
let recentFinals = [];         // [{ text, at }]
function sungLineOf(s, whenHere) {
  const LW = window.KairoLyricsWords;
  if (!songLines.has(s.id)) {
    if (songLines.size >= 200) songLines.delete(songLines.keys().next().value);
    if (s.words) songLines.set(s.id, { song: LW.songWords((s.words.blocks || []).flatMap((b) => b.lines || [])), line: '' });
    else if (settings.songLookupOnline === false) return '';
    else {
      const waiting = [];
      songLines.set(s.id, { waiting });
      lrclibLyricsById(s.id).then((text) => { songLines.set(s.id, { song: LW.songWords(window.KairoSongLookup.withLines(text).split('\n')), line: '' }); waiting.forEach((f) => f()); })
        .catch((err) => { songLines.set(s.id, { song: LW.songWords([]), line: '' }); kairoLogFailure('song-line')(err); });
    }
  }
  const known = songLines.get(s.id);
  if (known.waiting) { if (whenHere) known.waiting.push(whenHere); return ''; }
  const now = Date.now();
  known.line = LW.sungLine(known.song, recentFinals.filter((f) => now - f.at < HEARD_FOR_LINE_MS).map((f) => f.text).join(' ')) || known.line;
  return known.line;
}

// What is heard in the words of the song on screen, for the transcript to show (app_transcript.js): [{ text, lyric, heard }], or null
// when no song is up or it isn't the one being sung. From when the song is followed, or its words are heard, until the singing stops or
// another song is named, only its words are left (none, maybe), and longer talk (owner, 22 Dec 2026: "what is in the slides, not the
// garbled text").
let liveSongWords = { key: '', song: null, heardAt: 0 };
function asLyrics(text) {
  const live = liveItemAnywhere();
  if (!live || live.type !== 'song') return null;
  const LW = window.KairoLyricsWords, key = `${live.id} ${followKey(live)}`, now = Date.now();
  if (liveSongWords.key !== key) liveSongWords = { key, song: LW.songWords((live.blocks || []).flatMap((b) => b.lines || [])), heardAt: 0 };
  // The words on the screen, and on the next slide: what is most likely being sung, so less is asked of them.
  const at = Number(liveSlideKey.slice(live.id.length + 1)), near = slidesFor(live).slice(at, at + 2).flatMap((s) => s.lines || []);
  const nearWords = LW.songWords(near, liveSongWords.song.lang), heard = liveSongWords;
  if (followingSong() && followItemId === live.id) heard.heardAt = now;
  const stillSung = now - heard.heardAt < SONG_LOCK_MS || (singingNow() && window.KairoSinging.at <= heard.heardAt && !likelySong);
  if (!stillSung) {
    if (!LW.asLyrics(heard.song, text, nearWords).some((p) => p.lyric)) return null;
    heard.heardAt = now;
  }
  return LW.onlyLyrics(heard.song, text, nearWords, singingNow() && !fastAsTalk(text, now));
}
// Someone praying or talking over the band, which the singing check takes for singing: sung words are drawn out (songs.rs `talking`).
const TALK_WORDS_PER_SEC = 2;
// The first live words after a settled piece were partly said before it settled (the engine holds the last few back): not counted.
const HELD_WORDS = 4;
let firstLive = { after: -1, words: 0 };
function fastAsTalk(text, now) {
  const words = text.trim().split(/\s+/).length;
  if (firstLive.after !== lastFinalAt) firstLive = { after: lastFinalAt, words: Math.min(words, HELD_WORDS) };
  return (words - firstLive.words) * 1000 > TALK_WORDS_PER_SEC * (now - lastFinalAt);
}

// ── The song lock: while the song on screen is being followed, no other song is offered. It opens when the singing has left the
// song for SONG_LOCK_MS, or the song is taken down. The engine names a song once and not again for five minutes, so what it
// named meanwhile is held, and offered when the lock opens.
const SONG_LOCK_MS = 12000;
const HELD_OFFER_MS = 45000;
let songFollowedAt = 0;
let heldOffers = null;   // { msg, at }
const followingSong = () => !!follower && follower.slides == null && !follower.snapshot().frozen;
function songLocked(now) {
  if (!follower || follower.slides != null) return false;
  if (followingSong()) songFollowedAt = now;
  return now - songFollowedAt < SONG_LOCK_MS;
}
// A song the operator switched to Auto-Deploy needn't wait out the lock once the singing has left the one on screen.
const switchedOn = (msg) => msg.offers.some((m) => playlistSong(m.title)?.item.auto);
function offerHeldSongs(now) {
  if (!heldOffers) return;
  if (now - heldOffers.at > HELD_OFFER_MS) { heldOffers = null; return; }
  if (followingSong() || (songLocked(now) && !switchedOn(heldOffers.msg))) return;
  const { msg } = heldOffers;
  heldOffers = null;
  offerSongs(msg, liveItemAnywhere(), window.allHymns?.() || []);
}

function onSongHeard(msg) {
  if (msg.type === 'planned-heard') { onPlannedHeard(msg); return; }
  const now = Date.now();
  if (msg.matched) lastLibraryMatchAt = now;
  const live = liveItemAnywhere();
  const pool = window.allHymns?.() || [];
  for (const m of msg.offers || []) songsNamed.set(window.KairoSongIdentify.normTitle(m.title), now);
  const other = (msg.offers || []).filter((m) => !(live && live.type === 'song' && window.KairoSongChoice.sameSong(live.title, m.title)));
  const heard = songsHeard.hear(msg.suggestions || [], now);
  if (songLocked(now)) {
    if (other.length) { heldOffers = { msg: { ...msg, offers: other }, at: now }; debugLog('song-offer-held', { titles: other.map((m) => m.title) }); offerHeldSongs(now); }
    if (!plannedToOffer(live)) showLikelySong(null);
    return;
  }
  offerSongs({ ...msg, offers: other }, live, pool);
  if (plannedSong) { if (!plannedToOffer(live)) showLikelySong(null); return; }   // a planned song first (service_planned.js)
  offerLikelySong(heard, live, pool);
}
function offerSongs(msg, live, pool) {
  for (const m of msg.offers || []) {
    if (live && live.type === 'song' && sameTitle(live.title, m.title)) continue;   // it is on screen already
    const inList = playlistSong(m.title);
    if (m.source === 'pack') continue;   // a song the church doesn't hold is offered when it is the answer (offerLikelySong)
    // Already in a playlist: it goes up by itself, or its card goes to its slide (and does not send).
    if (inList) {
      const o = {
        kind: 'song', playlistId: inList.playlist.id, playlistName: inList.playlist.name, itemId: inList.item.id, itemTitle: inList.item.title,
        index: slideIndexForLine(inList.item, m.line), text: m.line, confidence: Math.min(1, m.score / 2), auto: !!inList.item.auto,
      };
      if (autoShow(inList.item, { kind: 'sung', index: o.index, playlistId: o.playlistId, strength: o.confidence }) === 'offer') window.KairoSlideOffer?.(o);
      continue;
    }
    const song = pool.find((h) => h.id === m.id);
    if (!song) continue;
    window.KairoSongOffer?.({
      title: m.title, line: m.line, lines: m.lines,
      add: (andSend) => {
        const item = addHymnToPlaylist(song);
        if (andSend) sendSlide(item, 0, { auto: false, source: 'find' });
        return item;
      },
    });
  }
}

// Saves a song found online to the library and the playlist (the library save can fail: the playlist still gets it, and the
// church is told), then puts it up if asked.
async function addFoundSong(title0, artist0, lyrics, andSend, id) {
  const SL = window.KairoSongLookup;
  const { title, artist } = window.KairoSongIdentify.orientTitle(title0, artist0, lyrics);   // a title and artist filed the wrong way round
  const record = { title, author: artist, year: null, themeId: null, category: null, blocks: await window.KairoSongTranslations?.tag(SL.lyricsToBlocks(lyrics), id) || SL.lyricsToBlocks(lyrics) };
  const saved = await addLibrarySong(record).catch(() => null);
  if (!saved) window.kairoProblem?.(`${title} is in the playlist, but couldn’t be saved to the library.`, 'playlist-library-save');
  const item = addHymnToPlaylist(saved || record);
  if (andSend) sendSlide(item, 0, { auto: false, source: 'find' });
  return item;
}

// ── A song only the worship pack knows (the engine reads the pack): offered like an online find; the words are fetched by
// LRCLIB id when someone taps Add.
async function lrclibLyricsById(packId) {
  const n = String(packId).replace(/^lrclib:/, '');
  return (await window.KairoSongLookup.lyricsJson(`https://lrclib.net/api/get/${encodeURIComponent(n)}`, { wait: true })).plainLyrics || '';
}
async function addPackSong(id, title, artist) {
  const lyrics = await lrclibLyricsById(id);
  if (!lyrics.trim()) throw new Error('no lyrics');
  return addFoundSong(title, artist, lyrics, false, id);
}

// A sung song the library lacks: LRCLIB, by the chorus's repeated words, checked against what was heard; a tap adds it to the
// library and the playlist.
function feedSongLookup(text) {
  const SL = window.KairoSongLookup;
  if (!SL) return;
  if (!songLookup) {
    songLookup = new SL.SongLookup({
      fetchJson: SL.lyricsJson,
      enabled: () => settings.songLookupOnline !== false,
      libraryMatched: () => Date.now() - lastLibraryMatchAt < 60000,
      inLibrary: (title) => (window.allHymns?.() || []).some((h) => sameTitle(h.title, title)) || !!(service && service.items.some((i) => i.type === 'song' && sameTitle(i.title, title))),
      onOffer: (o) => likelySong || window.KairoSongOffer?.({
        online: true, title: o.title, artist: o.artist,
        line: SL.previewLines(o.lyrics),
        add: (andSend) => addFoundSong(o.title, o.artist, o.lyrics, andSend, o.id),
      }),
    });
  }
  songLookup.hear(text, { singing: singingNow(), now: Date.now() }).catch(kairoLogFailure('song-lookup-hear'));
}

function heardFinal(text) {
  const now = lastFinalAt = Date.now();
  lastFinalText = text;
  recentFinals = [...recentFinals.filter((f) => now - f.at < HEARD_FOR_LINE_MS), { text, at: now }];
  offerHeldSongs(now);
  if (!songLocked(now)) feedSongLookup(text);
}
function onTranscript(msg) {
  const text = (msg && msg.text) || '';
  if (msg && msg.isFinal && text.trim()) heardFinal(text);
  if (songToShow && autoFollow) showSungSong(text);
  // words: real per-word timestamps (Deepgram always sends these; see
  // the server's handleTranscriptSegment) — LyricsFollower uses them for
  // actual audio-time-based rate tracking instead of estimating tempo
  // from wall-clock arrival timing. Absent for engines that don't provide
  // them; LyricsFollower.ingest falls back to the old estimate then.
  const meta = { isFinal: !!(msg && msg.isFinal), words: msg && msg.words,
    // A Bible verse went up a moment ago: the speaker is in scripture, so a number is a verse, not a point.
    scriptureActive: !!(bibleOnTop && bibleLive && Date.now() - bibleLive.at < 15000) };
  if (follower && autoFollow) follower.ingest(text, meta);
  if (autoFollow) syncSlidesToEngine();   // cheap unless the playlists, the live deck or the switch changed
}
function setAutoFollow(on) {
  autoFollow = !!on;
  syncSlidesToEngine();   // the engine looks slides up only while listening
  if (!autoFollow) { stopFollower(); }
  else if (liveSlideKey) {
    const [id, idx] = liveSlideKey.split(':');
    const live = itemAnywhere(id);
    if (live && (live.type === 'song' || sermonFollowEligible(live))) startFollower(live, Number(idx));
  }
  renderFollowHud(follower ? follower.snapshot() : null);
}
