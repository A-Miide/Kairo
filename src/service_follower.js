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
//  • src/slide_follow.js — once a 'slides' deck (not turned Off) is
//    live, moves it on when a slide's own words are heard in order, or
//    when Kairo puts up a verse one of the next slides carries.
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
function songFollowOn(item) {
  return !!(item && item.auto) && !(window.KairoAutoDeployOn && !window.KairoAutoDeployOn());
}
function startFollower(item, fromIndex) {
  if (!item) return;
  if (item.type === 'song') {
    const LF = window.KairoLyricsFollow;
    if (!LF) return;
    if (!item.auto) { stopFollower(); return; }
    follower = new LF.LyricsFollower(songShapeForFollow(item), {
      onAdvance: (e) => {
        if (!songFollowOn(item)) return;
        const idx = firstSlideOfBlock(item, e.toBlockIdx);
        if (idx == null || `${item.id}:${idx}` === liveSlideKey) return;
        followerAdvancing = true;
        Promise.resolve(sendSlide(item, idx, { auto: true, follow: true })).finally(() => { followerAdvancing = false; });
      },
      onPosition: (s) => { renderFollowHud(s); followSlideInVerse(item, s); },
    });
    followItemId = item.id;
    followStarted = { item, key: followKey(item) };
    const blockIdx = fromIndex != null ? (slidesFor(item)[fromIndex]?.blockIndex ?? 0) : null;
    if (blockIdx != null) follower.resync(blockIdx);
  } else if (followModeOf(item) === 'slide') {
    const SF = window.KairoSlideFollow;
    if (!SF) return;
    const texts = slideFollowTexts(item);
    const f = new SF.SlideFollower({ slides: texts }, {
      onAdvance: (e) => onSlideFollowAdvance(item, e),
      onPosition: (s) => renderFollowHud(s),
      wordsByEngine: true,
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
  if (!follower || followItemId !== item.id || !songFollowOn(item) || s.frozen || followerAdvancing) return;
  if (!liveSlideKey || !liveSlideKey.startsWith(`${item.id}:`)) return;
  const now = Date.now();
  if (now - lastVerseMoveAt < 1000) return;
  const LF = window.KairoLyricsFollow;
  const line = follower.lines && follower.lines[s.lineIdx];
  if (!line) return;
  const target = window.KairoServiceLogic.slideForLine(slidesFor(item), Number(liveSlideKey.slice(item.id.length + 1)), s.blockIdx, line.s, (t) => LF.tokenizeKeys(t, follower.lang).join(''));
  if (target < 0) return;
  lastVerseMoveAt = now;
  followerAdvancing = true;
  Promise.resolve(sendSlide(item, target, { auto: true, follow: true })).finally(() => { followerAdvancing = false; });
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
  if (!msg || !autoFollow || !follower || !follower.slides || followItemId !== msg.deck || !autoDeployMasterOn()) return;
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
    startFollower(item, live);
  }
}

// ── Section cues ───────────────────────────────────────────────────────────
// The band's guide track named the section starting now (kairo-server guide.rs): its first slide goes
// up in the song open here, else the song on screen (src/section_cues.js picks which slide). The
// Bible tab's master Auto-Deploy rules it, as it rules everything Kairo puts up by itself. What it did
// goes to Settings → Audio → Guide track.
function songForCue() {
  const items = allItems();
  const open = items.find(i => i.id === activeItemId);
  if (open && open.type === 'song') return open;
  const liveId = liveSlideKey ? liveSlideKey.slice(0, liveSlideKey.lastIndexOf(':')) : null;
  const live = liveId && items.find(i => i.id === liveId);
  return live && live.type === 'song' ? live : null;
}
function onSectionCall(msg) {
  const said = msg && msg.name ? msg.name : 'Next section';
  const report = (what) => {
    debugLog('section-cue', { name: msg && msg.name, source: msg && msg.source, what });
    window.dispatchEvent(new CustomEvent('kairo-section-cue', { detail: { name: said, what, source: msg && msg.source } }));
  };
  if (!autoDeployMasterOn()) return report('Auto-send is off');
  const item = songForCue();
  if (!item) return report('No song open or on screen');
  const slides = slidesFor(item);
  const live = liveSlideKey && liveSlideKey.startsWith(`${item.id}:`) ? Number(liveSlideKey.slice(item.id.length + 1)) : -1;
  const labels = (item.blocks || []).map(b => b.label || '');
  const t = window.KairoSectionCues.target(msg && msg.name, slides, labels, live);
  if (t.index == null) return report(`${item.title || 'This song'} has ${t.why}`);
  report(`${item.title || 'Song'}: ${t.section}`);
  if (t.index !== live) sendSlide(item, t.index, { auto: true, source: 'cue' });
}

// ── Slide follow and the Bible layer ──────────────────────────────────────
// Bible is the top layer: a verse covers the live slide. What's up there
// now (app.js tells us), and whether Kairo put it up itself.
let bibleOnTop = false;
let bibleLive = null; // { book, chapter, verse, text, auto, at }
let ownVerseRef = null; // a verse the slide follower sent through the Bible

function onLayerState(msg) {
  bibleOnTop = !!(msg && msg.bibleOnTop);
  if (!bibleOnTop) bibleLive = null;
}
// A verse went live. Auto-detected ones (and the follower's own) can move
// the deck to the slide that carries them; one sent by hand never does.
function noteBibleVerse(v, auto) {
  if (!v || !v.book) return;
  const own = ownVerseRef && v.reference === ownVerseRef;
  bibleLive = { book: v.book, chapter: Number(v.chapter), verse: Number(v.verse), text: v.text || '', auto: !!auto || own, at: Date.now() };
  bibleOnTop = true;
  if (bibleLive.auto && !own && follower && follower.noteVerse && autoDeployMasterOn()) follower.noteVerse({ book: v.book, chapter: bibleLive.chapter, verse: bibleLive.verse });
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
  debugLog('slide-follow-advance', { itemId: item.id, from: liveSlideKey ? Number(liveSlideKey.split(':')[1]) : null, to: idx, by: e.by, confidence: e.confidence, heard: e.heard ? e.heard.join(' ') : null });
  const s = follower && follower.slides ? follower.slides[idx] : null;
  const refs = (s && s.refs) || [];
  const covers = (v) => !!v && (window.KairoSlideMarkers ? window.KairoSlideMarkers.carries(s, v) : refs.some(r => r.book === v.book && r.chapter === v.chapter && v.verse >= r.verse && v.verse <= r.verseEnd));
  followerAdvancing = true;
  Promise.resolve(sendSlide(item, idx, { auto: true, follow: true })).finally(() => { followerAdvancing = false; });
  const text = (s && s.text) || '';
  const scriptureLed = refs.length && refs[0].raw && text.trim().indexOf(refs[0].raw) <= 2;
  if (e.by === 'words' && scriptureLed && !(bibleOnTop && covers(bibleLive))) sendVerseThroughBible(refs[0]);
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
    linesPerSlide: DEFAULT_LINES_PER_SLIDE,
    blocks: JSON.parse(JSON.stringify(h.blocks || [])),
  };
  if (h.themeId) item.themeId = h.themeId;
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

// ── Auto-Deploy: a file (deck, song or hymn) the operator switched on is shown when a slide of it is heard ────────────────────
// The switch is the operator's consent, given ahead of time for that one slide. Even so it only acts while
// Kairo is listening, not over a verse that just went up (scripture stays on top), not for the slide already
// live, not twice within a few seconds, and (for a slide) only on a match stronger than an offer needs.
const AUTO_SHOW_CONFIDENCE = 0.7;
const AUTO_SHOW_GAP_MS = 4000;
// While another deck is the one being followed, it is left only for a clearly strong match, and not soon after the
// last slide moved (owner's rules, 26 Nov 2026: the deck that is live is sticky).
const AUTO_SWITCH_CONFIDENCE = 0.85;
const AUTO_SWITCH_GAP_MS = 20000;
let lastAutoShowAt = 0;
let lastSlideMoveAt = 0;   // when a slide last went up by any route but a refresh (sendSlide)
// Every automatic entry into a deck passes this: listening, the master on, no verse just up, not the slide already up, not
// soon after the last entry, and a deck being followed is not left soon after it moved.
function autoEntryOk(o) {
  if (!autoFollow) return false;
  // The Bible tab's Auto-Deploy is the master: off, every match is offered and nothing goes up without a click.
  if (window.KairoAutoDeployOn && !window.KairoAutoDeployOn()) return false;
  if (bibleOnTop && bibleLive && Date.now() - bibleLive.at < 15000) return false;
  if (liveSlideKey === `${o.itemId}:${o.index}`) return false;
  if (Date.now() - lastAutoShowAt < AUTO_SHOW_GAP_MS) return false;
  if (follower && followItemId && followItemId !== o.itemId && Date.now() - lastSlideMoveAt < AUTO_SWITCH_GAP_MS) return false;
  return true;
}
// …and a slide found from speech also needs enough confidence (more to leave a deck that is being followed).
function autoShowOk(o) {
  if (!autoEntryOk(o)) return false;
  if (o.kind === 'song') return true;
  const leaving = follower && followItemId && followItemId !== o.itemId;
  return (o.confidence || 0) >= (leaving ? AUTO_SWITCH_CONFIDENCE : AUTO_SHOW_CONFIDENCE);
}
function autoShowFound(o) {
  lastAutoShowAt = Date.now();
  debugLog('slide-finder-auto', { itemId: o.itemId, index: o.index, playlistId: o.playlistId, confidence: o.confidence, kind: o.kind });
  openFound({ kind: 'slide', playlistId: o.playlistId, itemId: o.itemId, index: o.index }, { send: true, auto: true });
}
// The file's Auto-Deploy switch, saved with the item so it goes wherever the item goes.
function setItemAuto(item, on) {
  if (on) item.auto = true; else delete item.auto;
  saveService();
  // A song already on the screen starts or stops being followed as its switch is flipped.
  if (item.type === 'song' && liveSlideKey && liveSlideKey.startsWith(`${item.id}:`)) {
    if (on && autoFollow) startFollower(item, Number(liveSlideKey.slice(item.id.length + 1)));
    else if (!on && followItemId === item.id) stopFollower();
  }
  // A deck already on screen starts or stops following as its switch is flipped: off means off.
  if (item.type === 'slides' && liveSlideKey && liveSlideKey.startsWith(`${item.id}:`)) {
    if (on && autoFollow && followItemId !== item.id) startFollower(item, Number(liveSlideKey.slice(item.id.length + 1)));
    else if (!on && followItemId === item.id) stopFollower();
  }
}

// ── Slides: the engine finds them (kairo-detect slides.rs), so the same audio gives the same finds on every device. It is
// told, while listening, every slide of every deck in every playlist (the live playlist's first, so a deck copied into several
// is found in the live one), every song by its title, and the staged decks by their opening; and which deck is live (that one is
// followed, not found). A slide found from somewhere else is offered in Possible Matches, and sent by itself only if its file's
// Auto-Deploy switch is on and it is safe to (autoShowOk). A staged deck whose opening is heard is brought up the same way.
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
  slideEntries.clear();
  const slides = [];
  const add = (e) => { const key = `${e.playlistId}|${e.itemId}|${e.index}`; slideEntries.set(key, e); slides.push({ key, auto: !!e.auto, song: e.kind === 'song', item: e.itemId, text: e.text }); };
  const ordered = [...playlists].sort((a, b) => (b.id === activePlaylistId) - (a.id === activePlaylistId));
  for (const p of ordered) {
    for (const it of p.items || []) {
      // A song or hymn is found by its title being said (offered, or sent if its Auto switch is on).
      if (it.type === 'song' && it.title) { add({ playlistId: p.id, playlistName: p.name, itemId: it.id, itemTitle: it.title, index: 0, text: it.title, kind: 'song', auto: !!it.auto }); continue; }
      if (it.type !== 'slides') continue;
      // auto: the file's Auto-Deploy switch is on, so finding any of its slides sends it. A deck set to Off never does.
      (it.blocks || []).forEach((b, i) => { if (b && b.text) add({ playlistId: p.id, playlistName: p.name, itemId: it.id, itemTitle: it.title || 'Slides', index: i, text: b.text, auto: !!it.auto }); });
    }
  }
  // Staged decks of the current playlist whose Auto-Deploy switch is on (rule 5, docs/SLIDES_OUTPUT_FOUNDATIONS.md), not the live one.
  const decks = service.items.filter((i) => i.id !== liveId && i.type === 'slides' && i.auto)
    .map((i) => { const b = (i.blocks || [])[0]; return { id: i.id, opening: b ? (b.text || (isPictureBlock(b) ? imageTriggerPhrase(b) : '')) : '' }; });
  fetchWithTimeout(`${SERVER}/api/detect/slides`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ on: autoFollow, slides, decks, exclude: liveId ? [liveId] : [] }),
  }, 15000).catch(() => { slidesSentFor = ''; slidesDirty = true; });   // not delivered: the next change or start sends it again
}

function onSlideHeard(msg) {
  // A staged deck's opening was heard: brought up by itself only if its switch is on, and through the same gate as a slide found
  // from speech (the master, the cooldown, a verse just up). An Off deck is never sent.
  if (msg.deck) {
    const item = findItem(msg.deck.id);
    if (item && item.auto && autoEntryOk({ itemId: item.id, index: 0 })) {
      lastAutoShowAt = Date.now();
      debugLog('content-lookup-match', { itemId: item.id, itemType: item.type, confidence: msg.deck.confidence });
      sendSlide(item, 0, { auto: true, follow: true, source: 'find' });
    } else if (item) {
      // Not safe to put up by itself just now (a verse is up, the cooldown, the master switch): its first slide is offered instead,
      // unless the finder found that very slide in the same breath.
      const first = [...slideEntries.values()].find((e) => e.itemId === item.id && e.index === 0);
      if (first && !(msg.slides || []).some((f) => slideEntries.get(f.key) === first)) window.KairoSlideOffer?.({ ...first, auto: false, ambiguous: false, confidence: msg.deck.confidence });
    }
  }
  for (const f of msg.slides || []) {
    const e = slideEntries.get(f.key);
    if (!e) continue;
    const o = { ...e, auto: f.auto, ambiguous: f.ambiguous, confidence: f.confidence };
    // A slide of a deck the operator switched on is sent as soon as it is found (when it is safe to: see autoShowOk);
    // otherwise, and for anything not switched on, it is offered in Possible Matches.
    if (o.auto && autoShowOk(o)) { autoShowFound(o); continue; }
    debugLog('slide-finder-offer', { itemId: o.itemId, index: o.index, playlistId: o.playlistId, confidence: o.confidence, kind: o.kind, ambiguous: !!o.ambiguous });
    window.KairoSlideOffer?.(o);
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
function playlistSong(title) {
  const SI = window.KairoSongIdentify;
  const want = SI.normTitle(title);
  for (const p of playlists) for (const it of p.items || []) if (it.type === 'song' && SI.normTitle(it.title) === want) return { playlist: p, item: it };
  return null;
}
function slideIndexForLine(item, line) {
  const LF = window.KairoLyricsFollow;
  const key = (t) => LF.tokenizeKeys(t).join('');
  const want = key(line);
  if (!want) return 0;
  const bi = (item.blocks || []).findIndex((b) => (b.lines || []).some((l) => key(l) === want));
  if (bi < 0) return 0;
  const at = slidesFor(item).findIndex((sl) => sl.blockIndex === bi);
  return at < 0 ? 0 : at;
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

// The few songs it could be, from the first few sung words, for the operator to pick from. Nothing is listed while the song is
// known (it is live, or was just added from the list): while it is the likeliest or is being followed, and a moment after,
// since a misheard line names other songs.
const SONG_KNOWN_MS = 10000;
let addedSong = '', knownHeardAt = 0;
function songsToList(suggestions, { live, following, offered, now }) {
  const SI = window.KairoSongIdentify;
  const key = (t) => SI.normTitle(t || '').replace(/\s+/g, '');
  const known = [live, addedSong].filter(Boolean).map(key);
  const likeliest = suggestions.reduce((a, b) => (!a || b.score > a.score ? b : a), null);
  if ((live && following) || (likeliest && known.includes(key(likeliest.title)))) knownHeardAt = now;
  if (now - knownHeardAt < SONG_KNOWN_MS) return [];
  // The one song offered on its own card: when it is also the likeliest, the list has nothing to add; else it lists the others.
  if (likeliest && offered && key(likeliest.title) === offered) return [];
  return suggestions.filter((s) => key(s.title) !== offered && !known.includes(key(s.title)));
}
function listSongs(suggestions, live, pool) {
  const snap = follower && follower.slides == null ? follower.snapshot() : null;
  const songs = songsToList(suggestions, {
    live: live && live.type === 'song' ? live.title : '', following: !!snap && !snap.frozen, offered: window.KairoSongOffered?.() || '', now: Date.now(),
  });
  window.KairoSongList?.(songs.map((s) => {
    const held = playlistSong(s.title);
    const song = s.source === 'library' ? pool.find((h) => h.id === s.id) : null;
    const add = held ? () => window.KairoService?.openFound?.({ kind: 'slide', playlistId: held.playlist.id, itemId: held.item.id, index: 0 }, { send: false })
      : song ? () => addHymnToPlaylist(song)
      : () => addPackSong(s.id, s.title, s.author || '', false);
    return { title: s.title, artist: s.author || '', online: !held && !song, open: !!held, add: async () => { await add(); addedSong = s.title; knownHeardAt = Date.now(); } };
  }));
}

function onSongHeard(msg) {
  const now = Date.now();
  if (msg.matched) lastLibraryMatchAt = now;
  const live = liveSlideKey ? findItem(liveSlideKey.split(':')[0]) : null;
  const pool = window.allHymns?.() || [];
  offerSongs(msg, live, pool);
  listSongs(msg.suggestions || [], live, pool);
}
function offerSongs(msg, live, pool) {
  for (const m of msg.offers || []) {
    if (live && live.type === 'song' && sameTitle(live.title, m.title)) continue;   // it is on screen already
    const inList = playlistSong(m.title);
    // The same song by several artists: one card listing each recording, the church's own first, to pick the one it sings.
    if (!inList && (m.versions || []).length > 1) {
      offerVersions(m, pool, lastFinalText);
      continue;
    }
    if (m.source === 'pack') {
      if (inList) continue;   // held already: the library's own path offers it
      offerPackMatch(m, lastFinalText);
      continue;
    }
    // Already in a playlist: the card goes to its slide (and does not send), or the slide goes up by itself if the song's
    // Auto-Deploy switch is on and it is safe to (autoShowOk), like any slide found from speech.
    if (inList) {
      const o = {
        kind: 'song', playlistId: inList.playlist.id, playlistName: inList.playlist.name, itemId: inList.item.id, itemTitle: inList.item.title,
        index: slideIndexForLine(inList.item, m.line), text: m.line, confidence: Math.min(1, m.score / 2), auto: !!inList.item.auto,
      };
      if (o.auto && autoShowOk(o)) autoShowFound(o); else window.KairoSlideOffer?.(o);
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
  return (await window.KairoSongLookup.lyricsJson(`https://lrclib.net/api/get/${encodeURIComponent(n)}`)).plainLyrics || '';
}
async function addPackSong(id, title, artist, andSend) {
  const lyrics = await lrclibLyricsById(id);
  if (!lyrics.trim()) throw new Error('no lyrics');
  return addFoundSong(title, artist, lyrics, andSend, id);
}
function offerVersions(m, pool, heard) {
  const versions = m.versions.map((v) => {
    if (v.source === 'library') {
      const song = pool.find((h) => h.id === v.id);
      return song && { artist: v.author || song.author || '', online: false, add: () => addHymnToPlaylist(song) };
    }
    return {
      artist: v.author || '', online: true,
      add: (andSend) => addPackSong(v.id, v.title, v.author || '', andSend),
    };
  }).filter(Boolean);
  window.KairoSongOffer?.({ title: m.title, line: m.line || `“${String(heard).replace(/\s+/g, ' ').trim().slice(0, 90)}”`, lines: m.lines, versions });
}

function offerPackMatch(m, heard) {
  const title = m.title, artist = m.author || '';
  window.KairoSongOffer?.({
    online: true, title, artist, line: `“${String(heard).replace(/\s+/g, ' ').trim().slice(0, 90)}”`,
    add: (andSend) => addPackSong(m.id, title, artist, andSend),
  });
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
      onOffer: (o) => window.KairoSongOffer?.({
        online: true, title: o.title, artist: o.artist,
        line: SL.previewLines(o.lyrics),
        add: (andSend) => addFoundSong(o.title, o.artist, o.lyrics, andSend, o.id),
      }),
    });
  }
  songLookup.hear(text, { singing: singingNow(), now: Date.now() }).catch(kairoLogFailure('song-lookup-hear'));
}

function onTranscript(msg) {
  const text = (msg && msg.text) || '';
  if (msg && msg.isFinal && text.trim()) { lastFinalText = text; feedSongLookup(text); }
  // words: real per-word timestamps (Deepgram always sends these; see
  // the server's handleTranscriptSegment) — LyricsFollower uses them for
  // actual audio-time-based rate tracking instead of estimating tempo
  // from wall-clock arrival timing. Absent for engines that don't provide
  // them; LyricsFollower.ingest falls back to the old estimate then.
  const meta = { isFinal: !!(msg && msg.isFinal), words: msg && msg.words,
    // A Bible verse went up a moment ago: the speaker is in scripture, so a number is a verse, not a point.
    scriptureActive: !!(bibleOnTop && bibleLive && Date.now() - bibleLive.at < 15000) };
  if (follower && autoFollow && (follower.slides == null || autoDeployMasterOn())) follower.ingest(text, meta);
  if (autoFollow) syncSlidesToEngine();   // cheap unless the playlists, the live deck or the switch changed
}
function setAutoFollow(on) {
  autoFollow = !!on;
  syncSlidesToEngine();   // the engine looks slides up only while listening
  if (!autoFollow) { stopFollower(); }
  else if (liveSlideKey) {
    const [id, idx] = liveSlideKey.split(':');
    const live = findItem(id);
    if (live && (live.type === 'song' || sermonFollowEligible(live))) startFollower(live, Number(idx));
  }
  renderFollowHud(follower ? follower.snapshot() : null);
}
