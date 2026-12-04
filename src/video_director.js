// KAIRO — Video director mode: the stage (Preview / Program) and the mode's
// lifecycle.
//
// Lazy-loaded by video_director_boot.js while the mode is on, and removed
// again when it is turned off. The screen has a top half and a bottom half with
// a draggable split between them (remembered). The top half is three columns
// with draggable splits: Inputs (video_input_grid.js), the two displays with a
// narrow transition strip between them (Preview | strip | Output), and one
// Scripture sends group (the search bar, Bible and Theme controls and the Live
// Queue, moved in by video_director_layout.js). The bottom half holds the
// playlist group and the media bin (video_dock.js). Nothing in the normal
// layout's own code is edited for this mode.
//
//   OUTPUT   what the outputs show now: a live copy of the output's own page
//            (display.html?monitor=1&shared=1), fed by the same socket. Its
//            frame goes red while something is live.
//   PREVIEW  a staging screen: the same page (display.html?preview=1), fed by
//            this window, showing the next source and a staged verse. Both
//            screens draw scripture over video with display.html's own code.
//
// CUT / FADE put the Preview source on Program, swap the old Program source
// onto Preview, and become the transition a click on an input tile uses (Cut
// to begin with). A source change never touches the verse on screen. Manual
// sends from search and the Bible tab are staged on Preview
// (sendVerseToServer is wrapped while the mode is on) and TAKE sends them to
// Program; verses the detection engine sends by itself go live exactly as they
// do without the mode, and a verse they held back (Auto-send off) waits on the Detected chip.
// Slide, media and camera clicks are staged too (a double-click sends at once); overlays are not (they live in Settings and are on, on Preview and the Output, as soon as they are switched on). With a
// Slides/Songs/Media sheet open over the Director (Preview hidden), they send at once as on the normal screen.
'use strict';
(function () {
  // One step that threw: logged (debug.log) with where it happened, and the rest goes on.
  function vdStep(where, fn) {
    try { return fn(); } catch (err) { window.kairoLog('director-step-failed', { where, msg: String((err && err.message) || err).slice(0, 200) }); }
  }
  // The same for the remote / OSC actions below, which answer false when they didn't work.
  function vdAction(where, fn) {
    try { return fn(); } catch (err) { window.kairoLog('director-step-failed', { where, msg: String((err && err.message) || err).slice(0, 200) }); return false; }
  }
  const D = {
    active: false,
    root: null,
    previewId: null,        // source staged on Preview; null = no video
    staged: null,           // { verse, look } waiting on Preview
    origSend: null,
    frames: {},             // 'pvw' | 'pgm' → { box, frame, ro }
    ui: {},
    liveObserver: null,
    last: null,             // one-step undo: { live, preview, layers, verse }
    outSeq: 0,              // verse/slide changes the Output has made (Undo's check, see markVerse)
    pendingLook: null, previewLookId: null, liveLookId: null,   // Looks (video_looks.js)
    programState: { on: [], id: null, mixed: false },
  };

  const stageManual = () => settings.videoStageManual !== false;
  const transitionPref = () => (settings.videoTransition === 'fade' ? 'fade' : 'cut');

  // ── Outputs ──────────────────────────────────────────────────────────────
  function outputsOn() {
    const layers = outputLayerMap();
    return videoOutputs().filter(o => layers[o.id] && layers[o.id].video);
  }
  // The source every output with video on is showing, if they agree.
  function programState() {
    const on = outputsOn();
    const live = videoLiveMap();
    if (!on.length) return { on, id: null, mixed: false };
    const ids = new Set(on.map(o => live[o.id] || ''));
    return ids.size === 1 ? { on, id: [...ids][0] || null, mixed: false } : { on, id: null, mixed: true };
  }

  // ── Frames: display.html pages scaled into a 16:9 box ───────────────────
  function buildFrame(kind) {
    const box = vEl('div', 'vd-frame');
    const frame = document.createElement('iframe');
    frame.setAttribute('tabindex', '-1');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.width = '1920px';
    frame.style.height = '1080px';
    box.appendChild(frame);
    if (kind === 'pvw') frame.addEventListener('load', () => { resetPvwCache(); syncPreviewFrame(); });   // a (re)loaded Preview picks its state back up
    const name = vEl('span', 'vd-frame-name');
    box.appendChild(name);
    if (kind === 'pgm') box.appendChild(vEl('span', 'vd-live-badge', 'Live'));
    // The page inside lays itself out as a full 1920×1080 screen scaled to whatever size the frame is
    // (display.html's #kroot), so the frame can be laid out near its drawn size: twice it for a crisp
    // downscale, at most the full 1920. A frame laid out at 1920×1080 and shrunk from out here costs a
    // full-size drawing buffer (~70 MB each) however small it is drawn.
    const ro = new ResizeObserver(() => {
      const drawn = box.clientWidth;
      if (!drawn) return;
      const lw = Math.min(1920, Math.max(640, Math.round(drawn * 2)));
      frame.style.width = `${lw}px`;
      frame.style.height = `${Math.round(lw * 9 / 16)}px`;
      frame.style.transform = `scale(${drawn / lw})`;
    });
    ro.observe(box);
    D.frames[kind] = { box, frame, name, ro };
    // Drop an input on either screen to send it there; drop a slide on Preview to stage it.
    box.addEventListener('dragover', (e) => {
      const t = e.dataTransfer && e.dataTransfer.types ? [...e.dataTransfer.types] : [];
      if (t.includes('application/x-kairo-input') || (kind === 'pvw' && t.includes('application/x-kairo-slide'))) { e.preventDefault(); box.classList.add('is-drop'); }
    });
    box.addEventListener('dragleave', () => box.classList.remove('is-drop'));
    box.addEventListener('drop', (e) => {
      box.classList.remove('is-drop');
      const dt = e.dataTransfer; if (!dt) return;
      const inp = dt.getData('application/x-kairo-input');
      const sl = dt.getData('application/x-kairo-slide');
      if (inp !== '' && dt.types.includes('application/x-kairo-input')) {
        e.preventDefault();
        if (kind === 'pgm') sendToProgram(inp || null); else setPreview(inp || null);
      } else if (sl && kind === 'pvw') {
        e.preventDefault();
        vdStep('stage-dropped-slide', () => { const v = JSON.parse(sl); stageSlide(v.itemId, v.index); });
      }
    });
    return box;
  }
  function setFrameSrc(kind, src) {
    const f = D.frames[kind];
    if (!f || f.src === src) return;
    f.src = src;
    f.frame.title = kind === 'pvw' ? 'Preview' : 'Output';
    f.frame.src = src;
  }
  // Preview is only told what changed: the same message again would be drawn again, with its fade, which showed as
  // flicker (owner, 2026-10-19). Each kind of content keeps the last thing sent; a reloaded Preview starts over.
  const lastPvw = {};
  const resetPvwCache = () => { for (const k of Object.keys(lastPvw)) delete lastPvw[k]; };
  function pvwDedupe(msg) {
    const keys = { 'vd-source': 'src', 'vd-layers': 'layers', 'vd-frame': 'frame', overlays: 'overlays', detection: 'content', media: 'media', 'timer-slide': 'timer' };
    if (msg.type === 'clear') {
      if (lastPvw.content === 'CLEAR' && lastPvw.media === 'CLEAR') return true;
      lastPvw.content = 'CLEAR'; lastPvw.media = 'CLEAR';
      return false;
    }
    let key = keys[msg.type] || null;
    if (msg.type === 'clear-layer') key = msg.layer === 'media' ? 'media' : (msg.layer === 'slide' || msg.layer === 'all') ? 'content' : null;
    if (!key) return false;
    const sig = msg.type === 'clear-layer' ? 'CLEAR' : msg.type === 'timer-slide' && msg.clear ? 'CLEAR' : JSON.stringify(msg);
    if (lastPvw[key] === sig) return true;
    lastPvw[key] = sig;
    return false;
  }
  function post(kind, msg) {
    if (kind === 'pvw' && msg && pvwDedupe(msg)) return;
    const f = D.frames[kind];
    try { f && f.frame.contentWindow && f.frame.contentWindow.postMessage({ kairoPreview: true, msg }, location.origin); } catch {}   // the frame is being rebuilt: it is fed again once loaded
  }
  // Preview is a persistent staging screen: it holds the layout (frame, layers), the staged content and the
  // staged input until something else is chosen, and it keeps showing them after a send. With nothing
  // staged it shows what the Output shows (the live layout frame, slide or verse and the live input).
  const liveFrameTheme = () => themeById(frameMap()[PRIMARY_DISPLAY]);
  const hasZone = (t) => !!(t && (t.layers || []).some(l => l && l.type === 'videozone'));
  // What a Layout has room for (owner, 2026-10-19): a Layout constrains what shows, and a kind it has no place
  // for does not show at all. The countdown needs a content zone (a lower third has none); video needs a video zone.
  // `which`: 'pvw' (the Layout on Preview) or 'pgm' (the one on the Output). No Layout: everything fits.
  const hasContentZone = (t) => !!(t && (t.layers || []).some(l => l && l.type === 'contentzone' && l.visible !== false));
  function layoutAllows(kind, which) {
    if (!D.active) return true;
    const t = which === 'pgm' ? liveFrameTheme() : pvwFrameTheme();
    if (!t) return true;
    const zoneFor = (k) => (t.layers || []).some(l => l && l.visible !== false && (l.type === k + 'zone' || l.type === 'contentzone'));
    if (kind === 'video') return hasZone(t);
    if (kind === 'timer') return zoneFor('timer');
    if (kind === 'media') return zoneFor('media');
    // Words (slides): a Layout that styles the verse text itself (a lower third) needs no area for them.
    if (kind === 'words') return zoneFor('slide') || (t.layers || []).some(l => l && l.visible !== false && (l.type === 'text' || l.type === 'pp') && l.binding === 'verse');
    return true;
  }
  // Why something did not go to Preview: the Layout has no area for it.
  function layoutNote(kind) {
    const names = { media: 'media', words: 'slides', timer: 'the timer' };
    window.kairoProblem?.(`This Layout has no area for ${names[kind] || kind}. Pick another Layout or add one in Theme Studio.`, 'vd-layout');
    setTimeout(() => window.kairoProblemCleared?.('vd-layout'), 6000);
  }
  // Clicking something turns its layer on (owner, 2026-10-19): a Layout with that layer off
  // gets it on for this Preview, and the Send puts it on the Output too. A kind the Layout has no area for
  // stays blocked (layoutAllows): that is the Layout's rule, not an off switch.
  const effLayers = (look) => ({ ...(look.layers || {}), ...(D.layerOn || {}) });
  function turnOnLayer(kind) {
    const look = D.pendingLook;
    if (!D.active || !look || !look.layers || look.layers[kind] !== false || (D.layerOn && D.layerOn[kind])) return;
    D.layerOn = { ...(D.layerOn || {}), [kind]: true };
    post('pvw', { type: 'vd-layers', layers: effLayers(look) });
  }
  // The layers turned on this way go on the Output with the Send.
  function applyLayerOn() {
    const on = D.layerOn || {};
    const keys = Object.keys(on);
    if (!keys.length) return;
    const changed = [];
    for (const o of layoutTargets()) for (const k of keys) { if (k === 'video' || !o.monitor) setOutputLayerIf(o.id, k, true, changed); }
    if (changed.length) recordChanges({ layers: changed });
  }
  function pvwFrameTheme() { return D.noLayoutPending ? null : D.pendingLook ? (D.pendingLook.themeId ? themeById(D.pendingLook.themeId) : null) : liveFrameTheme(); }
  function syncPreviewFrame() {
    const ps = programState();
    const blank = D.pvwBlank && !D.staged && !D.timer && D.previewId == null;   // Preview was cleared: it shows nothing until something goes in
    const src = D.previewId != null ? D.previewId : (blank || ps.mixed ? null : (ps.id || null));
    post('pvw', { type: 'vd-source', sourceId: src });
    post('pvw', { type: 'vd-layers', layers: D.pendingLook ? effLayers(D.pendingLook) : null });
    post('pvw', { type: 'vd-frame', look: pvwFrameTheme() });
    if (liveOverlays) post('pvw', liveOverlays);
    if (blank) {
      post('pvw', { type: 'clear' });
      post('pvw', { type: 'clear-layer', layer: 'media' });
      post('pvw', { type: 'timer-slide', target: 'viewer', clear: true });
      return;
    }
    if (D.staged && D.staged.media) {
      const m = D.staged.media;
      post('pvw', { type: 'clear' });
      post('pvw', { type: 'media', target: 'viewer', src: m.src, kind: m.kind, fit: m.fit });
    } else if (D.staged) {
      post('pvw', { type: 'clear-layer', layer: 'media' });
      post('pvw', { type: 'detection', target: 'viewer', verses: [D.staged.verse], look: D.staged.look || null, next: D.staged.next || undefined });
    } else {
      // Nothing staged: the content follows the Output.
      if (D.liveMsg) post('pvw', { type: 'detection', target: 'viewer', verses: D.liveMsg.verses, look: D.liveMsg.look || null, next: D.liveMsg.next });
      else post('pvw', { type: 'clear' });
      if (D.liveMedia) post('pvw', { type: 'media', target: 'viewer', src: D.liveMedia.src, kind: D.liveMedia.kind, fit: D.liveMedia.fit });
      else post('pvw', { type: 'clear-layer', layer: 'media' });
    }
    // The Bible supersedes everything but the overlays: a verse the Output has is on Preview above what is staged.
    if (D.staged && (D.staged.slide || D.staged.media) && D.liveMsg && isBibleMsg(D.liveMsg)) {
      post('pvw', { type: 'detection', target: 'viewer', verses: D.liveMsg.verses, look: D.liveMsg.look || null, next: D.liveMsg.next });
    }
    // The timer is its own layer: the one staged (a countdown that has not started), else the one on the Output.
    if (D.timer) post('pvw', D.timer.body);
    else if (D.liveTimer) post('pvw', D.liveTimer);
    else post('pvw', { type: 'timer-slide', target: 'viewer', clear: true });
  }
  // What the Output is showing, from the server's broadcasts (app.js hands them over).
  // The overlays live on the Output (logo, lower-thirds), kept even while Director mode is off so
  // Preview has them the moment it opens: Preview shows the Output's overlays as they are.
  let liveOverlays = null;
  function onServerMessage(msg) {
    if (msg && msg.type === 'overlays') { liveOverlays = msg; if (D.active) post('pvw', msg); return; }
    if (!D.active || !msg) return;
    if (msg.type === 'timer-slide') { D.liveTimer = msg.clear ? null : msg; if (!D.timer) post('pvw', msg); refresh(); return; }
    // The countdown's ticks: Preview counts down with the Output when no timer is staged.
    if (msg.type === 'action' && D.liveTimer && !D.timer) { post('pvw', msg); return; }
    let changed = false;
    if (msg.type === 'detection' && msg.target === 'viewer' && msg.verses && msg.verses.length && !msg.retranslated && isBibleMsg(msg)) D.pvwBlank = false;   // the Bible supersedes: a verse is on Preview
    if (msg.type === 'detection' && msg.target === 'viewer' && msg.verses && msg.verses.length && !msg.retranslated) { D.liveMsg = msg; D.outSeq++; changed = true; showVerseOverLayout(msg); }
    else if (msg.type === 'media' && msg.target === 'viewer') { D.liveMedia = msg; changed = true; }
    else if (msg.type === 'clear-layer') {
      if (msg.layer === 'slide' || msg.layer === 'all') { D.liveMsg = null; D.outSeq++; changed = true; }
      if (msg.layer === 'media' || msg.layer === 'all') { D.liveMedia = null; changed = true; }
      if (msg.layer === 'timer' || msg.layer === 'all') { D.liveTimer = null; if (!D.timer) post('pvw', { type: 'timer-slide', target: 'viewer', clear: true }); refresh(); }
    }
    if (changed) { syncPreviewFrame(); refresh(); }
  }

  // ── Staging ──────────────────────────────────────────────────────────────
  // Undo of a verse-only send takes back just that verse. Inside one Send that also moves video or a Layout
  // (D.composite) the verse joins that step's snapshot, so a single Undo reverses the whole Send.
  //
  // Undo takes a verse or slide back with the app's Back, which steps back the server's latest screen
  // change, whatever made it. So each step notes what the Output showed when it was sent (D.outSeq counts
  // the verse/slide changes the Output has made, from the server's broadcasts): Back is used only
  // when the one change since is this send and it really changed the screen. Media never enters
  // the server's screen history: Back would step back a verse instead.
  // kind: 'media' for a media send; ref: the reference the send puts up, when known.
  const screenKey = (m) => { const v = m && m.verses && m.verses[0]; return v ? `${v.reference || ''}|${v.text || ''}` : ''; };
  const verseStep = (kind, ref) => ({ seq: D.outSeq, key: screenKey(D.liveMsg), media: kind === 'media', ref: ref || null });
  function markVerse(kind, ref) { const verse = verseStep(kind, ref); D.last = D.composite ? { ...(D.last || {}), verse } : { verse }; }
  // Why Undo must leave the screen's words alone, or null when Back takes exactly this send back.
  function verseUndoBlocked(v) {
    if (!v || typeof v !== 'object') return null;
    if (v.media) return 'Undo can\u2019t take media back: clear it with Clear media.';
    const n = D.outSeq - v.seq;
    if (n === 0) return 'Undo didn\u2019t take the words back: the send hadn\u2019t reached the screen yet.';
    const now = D.liveMsg && D.liveMsg.verses && D.liveMsg.verses[0];
    if (n > 1 || (v.ref && now && now.reference !== v.ref)) return 'Undo didn\u2019t take the words back: something else went on screen after the Send. Use Back to step the screen back.';
    if (screenKey(D.liveMsg) === v.key) return '';   // the send changed nothing on screen: nothing to take back
    return null;
  }
  const sameVerse = (a, b) => !!a && !!b && (a.reference || a.ref) === (b.reference || b.ref) && (a.text || a.verse) === (b.text || b.verse);
  // showInViewer's work for a verse being sent by hand, held until it is really on screen.
  // Held only when a hand send follows at once (the callers do showInViewer then send): a
  // verse Kairo itself put on screen (auto-send) has no send after it and is shown right away.
  function holdViewer(args) {
    if (!D.active || !stageManual() || !args || args[1] === 'service') return false;
    D.heldViewer = args; D.heldPending = true;
    setTimeout(() => {
      if (D.heldPending && D.heldViewer === args) { D.heldPending = false; D.heldViewer = null; if (typeof showInViewerNow === 'function') showInViewerNow(...args); }
    }, 0);
    return true;
  }
  function releaseViewerFor(verse, fromDetection) {
    const held = D.heldViewer && D.heldViewer[0] && sameVerse(D.heldViewer[0][0], verse) ? D.heldViewer : null;
    D.heldViewer = null;
    if (typeof showInViewerNow !== 'function') return;
    if (held) showInViewerNow(...held);
    else if (fromDetection) showInViewerNow([verse], 'direct', 1.0);   // as normal mode's Send to Air
  }
  function stage(verse, look, opts = {}) {
    D.pvwBlank = false;
    D.staged = { verse, look: look || null, fromDetection: !!opts.fromDetection };
    D.detected = null;
    syncPreviewFrame();
    refresh();
  }
  // A timer staged from the Timer view: Preview shows it, Send starts it.
  function stageTimer(seg, body) {
    if (!D.active || !body || !layoutAllows('timer', 'pvw')) return false;
    D.pvwBlank = false;
    D.timer = { seg, body };
    turnOnLayer('timer');
    syncPreviewFrame(); refresh();
    return true;
  }
  // ── Layer strip: what each screen carries, layer by layer (display only) ──
  // On Preview a click drops that layer from what is staged; on the Output it clears that layer on screen.
  // Where a layer may go is still set under Outputs; this switches nothing on.
  const LAYER_ICONS = {
    video: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="M16 10.5l5-3v9l-5-3z"/></svg>',
    media: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 18l5-5 4 4 3-3 4 4"/></svg>',
    words: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 10h10M7 14h6"/></svg>',
    timer: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="7"/><path d="M12 13V9M9.5 3h5"/></svg>',
    bible: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v16H6.5A1.5 1.5 0 0 0 5 20.5z"/><path d="M5 20.5A1.5 1.5 0 0 0 6.5 22H19v-3M12 7v6M9.5 9.5h5"/></svg>',
    overlay: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9 5-9 5-9-5z"/><path d="M3 12l9 5 9-5M3 16l9 5 9-5"/></svg>',
  };
  // Bottom to top, as the Output stacks them: the Bible and overlays are above everything.
  const LAYER_NAMES = { video: 'Video', media: 'Media', words: 'Slide', timer: 'Timer', bible: 'Bible', overlay: 'Overlay' };
  function layerStrip(side) {
    const el = vEl('div', 'vd-layers');
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', side === 'pvw' ? 'Layers on Preview' : 'Layers on the Output');
    D.ui.layers = D.ui.layers || {};
    const btns = {};
    // Preview's icons act on Preview only; the Output's clear that layer on the Output (owner, 2026-10-19). Overlays
    // are switched in Settings, so the Output has no clear for them.
    const keys = Object.keys(LAYER_ICONS).filter(k => side === 'pvw' || k !== 'overlay');
    for (const k of keys) {
      const b = vEl('button', 'vd-layer');
      b.type = 'button';
      b.innerHTML = LAYER_ICONS[k];
      b.addEventListener('click', () => (side === 'pvw' ? dropFromPreview(k) : clearOnOutput(k)));
      el.appendChild(b); btns[k] = b;
    }
    D.ui.layers[side] = btns;
    return el;
  }
  function dropFromPreview(k) {
    if (k === 'video') setPreview(null);
    else if (k === 'timer') { D.timer = null; syncPreviewFrame(); refresh(); }
    else if (D.staged && stagedKind() === k) { D.staged = null; D.stageKey = null; D.heldViewer = null; syncPreviewFrame(); refresh(); }
  }
  function clearOnOutput(k) {
    if (k === 'video') { if (programState().on.length) sendToProgram(null); return; }
    if (typeof clearOutputLayer !== 'function') return;
    if (k === 'words') clearOutputLayer('slide');
    else if (k === 'bible' || k === 'media' || k === 'timer') clearOutputLayer(k);
  }
  const isBibleMsg = (m) => !!(m && m.verses && m.verses[0] && m.verses[0].book && m.verses[0].book !== 'Service');
  // What is staged, as a layer: a slide ('words'), media, or a verse ('bible').
  const stagedKind = () => (!D.staged ? null : D.staged.media ? 'media' : D.staged.slide ? 'words' : 'bible');
  const timerLive = () => !!(D.liveTimer || (window.KairoService && window.KairoService.hasLiveTimer && window.KairoService.hasLiveTimer()));
  const overlaysLive = () => !!(liveOverlays && Array.isArray(liveOverlays.items) && liveOverlays.items.length);
  function drawLayers(ps) {
    if (!D.ui.layers) return;
    const bibleLive = isBibleMsg(D.liveMsg), sk = stagedKind();
    // Preview carries what is staged and, above it, what the Output has of the Bible and overlays (they supersede all).
    const pvwHas = {
      video: D.previewId != null || (!ps.mixed && !!ps.id),
      media: D.staged ? sk === 'media' : !!D.liveMedia,
      words: D.staged ? sk === 'words' : !!(D.liveMsg && !bibleLive),
      timer: !!(D.timer || timerLive()),
      bible: sk === 'bible' || bibleLive,
      overlay: overlaysLive(),
    };
    const pvwCan = { video: D.previewId != null, media: sk === 'media', words: sk === 'words', timer: !!D.timer, bible: sk === 'bible', overlay: false };
    const outHas = {
      video: !!(ps.on.length && (ps.mixed || ps.id)),
      media: !!D.liveMedia,
      words: !!(D.liveMsg && !bibleLive),
      timer: timerLive(),
      bible: bibleLive,
      overlay: overlaysLive(),
    };
    const outCan = { video: outHas.video, media: outHas.media, words: outHas.words, timer: outHas.timer, bible: outHas.bible, overlay: false };
    const blockedBy = (which) => ({ timer: !layoutAllows('timer', which), media: !layoutAllows('media', which), words: !layoutAllows('words', which) });
    const blkPvw = blockedBy('pvw'), blkPgm = blockedBy('pgm');
    for (const k of ['timer', 'media', 'words']) {
      if (blkPvw[k]) { pvwHas[k] = false; pvwCan[k] = false; }
      if (blkPgm[k]) { outHas[k] = false; outCan[k] = false; }
    }
    const paint = (btns, has, can, verbPvw) => {
      for (const k of Object.keys(btns)) {
        const b = btns[k];
        b.classList.toggle('is-lit', !!has[k]);
        b.hidden = !has[k];   // only the layers a screen carries are shown (owner, 2026-10-19: visual clutter)
        b.disabled = !can[k];
        const name = LAYER_NAMES[k];
        const blocked = (verbPvw ? blkPvw : blkPgm)[k];
        b.title = blocked ? `${name}: not in this Layout`
          : k === 'overlay' ? (has[k] ? 'Overlay: on. Switch overlays in Settings' : 'Overlay: off. Switch overlays in Settings')
          : !has[k] ? `${name}: nothing`
          : can[k] ? (verbPvw ? `Take ${name.toLowerCase()} out of Preview` : `Clear ${name.toLowerCase()} on the Output`)
          : `${name}: Preview follows the Output`;
        b.setAttribute('aria-label', b.title);
      }
    };
    if (D.ui.layers.pvw) paint(D.ui.layers.pvw, pvwHas, pvwCan, true);
    if (D.ui.layers.pgm) paint(D.ui.layers.pgm, outHas, outCan, false);
  }
  // The Layout on/off switch above Preview (owner, 2026-10-19: a Layout can be turned on or off). Off: Preview drops
  // its Layout and Send takes it off the Output. On: the Layout last used comes back on Preview (the Layouts
  // dialog opens when none has been used yet).
  const layoutOn = () => !D.noLayoutPending && !!(D.pendingLook || D.liveLookId);
  function toggleLayout() {
    if (!D.active) return;
    if (layoutOn()) {
      D.pendingLook = null; D.previewLookId = null; D.lookSent = false;
      D.noLayoutPending = !!D.liveLookId;   // nothing on the Output to take off when no Layout is live
      if (settings.directorPreviewLook) { settings.directorPreviewLook = null; saveSettingsPatch({ directorPreviewLook: null }); }
      post('pvw', { type: 'vd-layers', layers: null });
      syncPreviewFrame(); refresh();
      return;
    }
    const look = defaultLayout();
    if (look) { loadLookToPreview(look); refresh(); }
    else if (D.looks) D.looks.open();
  }
  // Clear everything from Preview, as the normal screen's clear-all does for the Output (owner, 2026-10-19). The Layout
  // stays: it is the canvas. Preview stays empty until something is staged or the Bible puts a verse up.
  function clearPreviewAll() {
    D.staged = null; D.stageKey = null; D.sentKey = null; D.timer = null; D.heldViewer = null; D.detected = null;
    D.previewId = null; D.layerOn = {}; D.pvwBlank = true;
    syncPreviewFrame(); refresh();
  }
  function clearStage() {
    D.staged = null; D.stageKey = null; D.timer = null;
    syncPreviewFrame();
    refresh();
  }
  function takeVerse() {
    if (!D.staged) return;
    applyLayerOn();
    const { verse, look, slide, media } = D.staged;
    D.staged.sent = true;   // Preview keeps showing it: it now matches the Output
    D.detected = null;
    markVerse(media ? 'media' : null, !slide && !media && verse ? verse.reference : null);   // a slide's send builds its own reference
    refresh();
    // A staged slide goes out through the playlist's own send, a verse through the normal one.
    // A staged slide or media item goes out through the app's own send, as an explicit one (not staged again).
    const staged = D.staged;
    const sent = slide && window.KairoService ? window.KairoService.sendSlide(slide.item, slide.index, { direct: true })
      : media && window.KairoService ? window.KairoService.sendMedia(media.item, media.fit, true)
      : D.origSend(verse, look);
    // The slide's own send has already marked it live: the tiles (LIVE badge, staged outline) catch up now,
    // not only on the next refresh (they were drawn just above, before it was live).
    refresh();
    // It didn't reach the screen: Preview no longer claims to match the Output, so Send can try again.
    Promise.resolve(sent).then((ok) => {
      refresh();
      if (ok === false) { if (D.staged === staged) { staged.sent = false; refresh(); } return; }
      // On screen now: the live preview, Live Queue and notes catch up.
      if (!slide && !media) releaseViewerFor(verse, staged && staged.fromDetection);
    }).catch(() => { if (D.staged === staged) { staged.sent = false; refresh(); } });
    return sent;
  }
  // Drag a slide onto Preview to stage it.
  function stageSlide(itemId, index) {
    const svc = window.KairoService;
    const item = svc && svc.service && svc.service.items.find(i => i.id === itemId);
    const sl = item && svc.slidesFor(item)[index];
    if (!sl) return;
    D.staged = { verse: { text: sl.text || '', reference: sl.reference || sl.label || item.title || '', image: sl.image || undefined }, look: null, slide: { item, index } };
    syncPreviewFrame();
    refresh();
  }
  // ── Slides and media: a click stages them in Preview, Send puts them on the Output. ──
  // A second click on the same thing within 500 ms (a double-click) sends it straight to the Output.
  const DOUBLE_MS = 500;
  // The second-click rule is for the pointer only: a held arrow key or a quick Next must stage, never send.
  function trackClick() { D.lastClickAt = Date.now(); }
  const fromPointer = () => Date.now() - (D.lastClickAt || 0) < 150;
  // A Slides, Songs or Media sheet covers Preview and the Director keys are off there, so a staged
  // click would look like it did nothing. While a sheet is open its clicks, Space and arrows send
  // straight to the screen, as on the normal screen; Undo can still take it back afterwards.
  const sheetOpen = () => document.body.classList.contains('vd-sheet');
  function stageContent(key, build, make) {
    if (!D.active) return false;
    const now = Date.now();
    if (D.stageKey === key && now - D.stageAt < DOUBLE_MS && fromPointer()) {
      // Quick cut: the real send goes straight out; Preview holds the same item (it now matches the Output).
      markVerse(key.startsWith('media:') ? 'media' : null);   // Undo can take the slide back
      if (D.staged && D.staged.key === key) { D.staged.sent = true; syncPreviewFrame(); refresh(); }
      else D.sentKey = key;        // the staged copy is still being made: it is marked sent when it lands
      D.stageAt = 0;               // the next click starts staging again
      turnOnLayer(key.startsWith('media:') ? 'media' : 'slide'); applyLayerOn();
      return false;
    }
    turnOnLayer(key.startsWith('media:') ? 'media' : 'slide');
    D.pvwBlank = false;
    D.stageKey = key; D.stageAt = now;
    Promise.resolve(build()).then((b) => {
      if (!b || D.stageKey !== key) return;
      D.staged = make(b);
      D.staged.key = key;
      if (D.sentKey === key) { D.staged.sent = true; D.sentKey = null; }
      syncPreviewFrame(); refresh();
    }).catch(window.kairoLogFailure('director-stage-failed', { key }));
    return true;
  }
  // Stage something and mark it as already sent (a direct send): Preview then holds it.
  function stageSent(key, build, make) {
    D.sentKey = key;
    markVerse(key.startsWith('media:') ? 'media' : null);
    stageContent(key, build, make);
  }
  // The real dblclick event, as a fallback where the second-click timing above did not catch it, and for
  // playlist rows (a double-click sends their first slide). Director mode wins over the rename dblclick.
  function onDblClick(e) {
    if (!D.active) return;
    const svc = window.KairoService;
    if (!svc || !svc.service) return;
    const t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    const slideEl = t.closest('.svc-slide');
    const mediaEl = t.closest('.media-card');
    const itemById = (id) => svc.service.items.find(i => i.id === id);
    if (slideEl) {
      const item = itemById(slideEl.dataset.vdItem || (slideEl.closest('[data-id]') || {}).dataset?.id);
      const index = Number(slideEl.dataset.index);
      if (!item || !Number.isFinite(index)) return;
      const key = `slide:${item.id}:${index}`;
      if (D.staged && D.staged.key === key) { if (!D.staged.sent) takeVerse(); return; }
      if (D.sentKey === key) return;
      stageSent(key, () => svc.slideSendBody ? svc.slideSendBody(item, index) : null, (b) => ({ verse: b.verse, look: b.look || null, next: b.next || null, slide: { item, index } }));
      svc.sendSlide(item, index, { direct: true });
    } else if (mediaEl) {
      const url = mediaEl.dataset.url;
      const key = `media:${url}`;
      if (D.staged && D.staged.key === key) { if (!D.staged.sent) takeVerse(); }
    }
    // A double-click on a playlist row renames it, as on the normal screen: it used to put the
    // item's first slide on air here, a habit from the normal screen turned into a send.
  }
  function stageSlideSend(item, index, build) {
    if (D.active && !layoutAllows('words', 'pvw')) { layoutNote('words'); return true; }
    return stageContent(`slide:${item.id}:${index}`, build, (b) => ({ verse: b.verse, look: b.look || null, next: b.next || null, slide: { item, index } }));
  }
  function stageMediaSend(item, fit, build) {
    if (D.active && !layoutAllows('media', 'pvw')) { layoutNote('media'); return true; }
    return stageContent(`media:${item.url}`, build, (b) => ({ verse: { reference: item.name || 'Media' }, media: { item, fit, src: b.src, kind: b.kind || item.kind } }));
  }
  // The slide staged now, as "itemId:index" (what the next Next/Previous steps from).
  // None while a sheet is open: its Next/Previous step from the live slide (they send, see sheetOpen).
  const stagedSlideKey = () => (D.staged && D.staged.slide ? `${D.staged.slide.item.id}:${D.staged.slide.index}` : null);
  // Orange outline on the tile of whatever is staged.
  function markStaged() {
    document.querySelectorAll('.is-staged').forEach(n => n.classList.remove('is-staged'));
    // The dock's slide tiles show which slide is live.
    const live = window.KairoService && window.KairoService.liveSlideKey && window.KairoService.liveSlideKey();
    document.querySelectorAll('.vd-dock .svc-slide[data-vd-item], [data-vd-item].svc-slide').forEach(n => n.classList.toggle('live', !!live && live === `${n.dataset.vdItem}:${n.dataset.index}`));
    if (D.timer) document.querySelectorAll(`.timer-card[data-id="${CSS.escape(String(D.timer.seg.id))}"]`).forEach(n => n.classList.add('is-staged'));
    if (!D.staged) return;
    let sel = null;
    if (D.staged.slide) sel = `.svc-card[data-id="${CSS.escape(String(D.staged.slide.item.id))}"] .svc-slide[data-index="${D.staged.slide.index}"], .svc-slide[data-vd-item="${CSS.escape(String(D.staged.slide.item.id))}"][data-index="${D.staged.slide.index}"]`;
    else if (D.staged.media) sel = `.media-card[data-url="${CSS.escape(D.staged.media.item.url)}"]`;
    if (sel) document.querySelectorAll(sel).forEach(n => n.classList.add('is-staged'));
  }

  function wrapSend() {
    if (D.origSend || typeof sendVerseToServer !== 'function') return;
    D.origSend = sendVerseToServer;
    // eslint-disable-next-line no-global-assign
    sendVerseToServer = function (verse, look = null, opts = null) {
      if (!D.active || !stageManual()) return D.origSend(verse, look);
      // A double-click (direct) goes straight out, and Preview holds the same verse.
      if (opts && opts.direct) {
        if (!(D.staged && sameVerse(D.staged.verse, verse))) { D.staged = { verse, look: look || null }; D.stageKey = null; }
        D.staged.sent = true; markVerse(null, verse && verse.reference);
        syncPreviewFrame(); refresh();
        D.heldPending = false;
        releaseViewerFor(verse, false);   // a direct send is on screen at once
        return D.origSend(verse, look);
      }
      // A hand send: what showInViewer held waits for this verse's Send.
      D.heldPending = false;
      // Sending the verse that is already staged takes it live.
      if (D.staged && sameVerse(D.staged.verse, verse)) return takeVerse();
      stage(verse, look);
      return Promise.resolve();
    };
  }
  function unwrapSend() {
    if (!D.origSend) return;
    // eslint-disable-next-line no-global-assign
    sendVerseToServer = D.origSend;
    D.origSend = null;
  }

  // ── Video: cut and fade ──────────────────────────────────────────────────
  function setTransition(mode) {
    settings.videoTransition = mode;
    saveSettingsPatch({ videoTransition: mode });
    publishTransition();
  }
  // The Displays' Cut | Fade and its length govern the words too (owner, 2026-10-19: slides and verses obey the set
  // transition): they ride the same setting the Scripture header's Verse transition writes, only when it changes.
  let lastWords = '';
  function publishWords() {
    const animation = transitionPref() === 'fade' ? 'fade' : 'cut';
    const speed = Math.max(0.05, Math.round(fadeMs() / 300 * 100) / 100);
    const key = animation + '|' + speed;
    if (key === lastWords) return;
    lastWords = key;
    vdStep('words-transition', () => KairoTransitions.words({ animation, speed }));
  }
  function publishTransition() {
    KairoTransitions.video(transitionPref());
    publishWords();
  }
  const fadeMs = () => { const n = Number(settings.videoFadeMs); return Number.isFinite(n) && n >= 0 && n <= 5000 ? Math.round(n) : 300; };
  function publishFade() {
    KairoTransitions.videoFade(fadeMs());
    publishWords();
  }
  // The state a one-step Undo goes back to.
  function snapshot() {
    const ly = outputLayerMap();
    const layers = {};
    for (const o of videoOutputs()) layers[o.id] = { ...(ly[o.id] || {}) };
    D.last = { live: { ...videoLiveMap() }, preview: D.previewId, layers, screen: screenSnapshot() };
  }
  // ── Screen themes: a Layout's screen theme is a FRAME drawn around the output (settings.outputFrames). ──
  // The normal theme (Bible theme, slide themes) stays assigned and untouched; the slide or verse keeps
  // its own branding inside the frame's content zone. Leaving Director mode clears the frames.
  // The displays that follow the Director's Layout: those with no choice of their own under Outputs
  // (a Layout of their own, or None). The others are left as they are set there.
  const followsDirector = (o) => !((settings.outputLayouts || {})[o.id]);
  const layoutTargets = () => videoOutputs().filter(followsDirector);
  const themeTargets = () => layoutTargets().filter(o => !o.monitor).map(o => o.id);
  const themeList = () => (typeof looks !== 'undefined' && Array.isArray(looks) ? looks : []);
  const themeById = (id) => themeList().find(t => t.id === id) || null;
  const screenThemes = () => themeList().filter(t => t.groupId === 'grp-screen');
  const frameMap = () => (settings.outputFrames && typeof settings.outputFrames === 'object' ? settings.outputFrames : {});
  function screenSnapshot() {
    const m = frameMap();
    const frames = {};
    for (const id of themeTargets()) frames[id] = m[id] || null;
    return { frames };
  }
  function writeFrames(patch) {
    const next = { ...frameMap() };
    for (const [id, v] of Object.entries(patch)) { if (v) next[id] = v; else delete next[id]; }
    settings.outputFrames = next;
    saveSettingsPatch({ outputFrames: next });
    if (typeof applyOutputFrames === 'function') applyOutputFrames();
  }
  // themeId null clears the frame.
  function applyScreenTheme(themeId) {
    const id = themeId && themeById(themeId) ? themeId : null;
    const patch = {};
    for (const o of themeTargets()) patch[o] = id;
    writeFrames(patch);
  }
  // Undo: the frames go back as they were.
  function restoreScreen(snap) { if (snap && snap.frames) writeFrames(snap.frames); }
  // An earlier build swapped the output's own theme; put the saved normal themes back once.
  function migrateScreenOrig() {
    const saved = settings.directorScreenOrig;
    if (!saved || typeof saved !== 'object' || !Object.keys(saved).length) return;
    const patch = {};
    for (const [id, t] of Object.entries(saved)) if (t) patch[id] = t;
    if (Object.keys(patch).length && typeof outputThemeMap === 'function') {
      settings.outputThemes = { ...outputThemeMap(), ...patch };
      saveSettingsPatch({ outputThemes: settings.outputThemes });
      if (typeof applyOutputThemes === 'function') applyOutputThemes();
    }
    settings.directorScreenOrig = {};
    saveSettingsPatch({ directorScreenOrig: {} });
  }
  function undo() {
    const last = D.last;
    if (!last) return;
    D.last = null;
    if (last.live) {
      const byValue = new Map();
      for (const [out, id] of Object.entries(last.live)) { const k = id || ''; byValue.set(k, [...(byValue.get(k) || []), out]); }
      for (const [id, outs] of byValue) setVideoLiveFor(outs, id || null);
      D.previewId = last.preview || null;
      syncPreviewFrame();
    }
    if (last.screen) restoreScreen(last.screen);
    // Layers a Look changed go back as they were.
    if (last.layers) {
      const now = outputLayerMap();
      for (const [id, ly] of Object.entries(last.layers)) for (const k of Object.keys(ly)) if (now[id] && now[id][k] !== ly[k]) setOutputLayer(id, k, ly[k]);
    }
    if (last.overlays) setOverlayLive(last.overlays);
    D.liveLookId = null;
    // The verse goes back through the app's own "Back to the previous screen", only when the
    // server's latest screen change is this step's (verseUndoBlocked); otherwise it says why not.
    if (last.verse) {
      const why = verseUndoBlocked(last.verse);
      if (why === null) { window.kairoProblemCleared?.('vd-undo'); document.getElementById('output-back-btn')?.click(); }
      else if (why) window.kairoProblem?.(why, 'vd-undo');
    }
    refresh();
  }
  // Space: send what is staged (the verse, and the Preview source when it differs).
  function takeStaged() {
    // A brief progress fill on the button for as long as the change takes.
    if (D.ui.take) {
      const ms = transitionPref() === 'fade' ? Math.max(200, fadeMs()) : 300;
      D.ui.take.style.setProperty('--vd-send-ms', ms + 'ms');
      D.ui.take.classList.remove('is-sending'); void D.ui.take.offsetWidth; D.ui.take.classList.add('is-sending');
      clearTimeout(D.sendTimer); D.sendTimer = setTimeout(() => D.ui.take && D.ui.take.classList.remove('is-sending'), ms + 60);
    }
    const mode = transitionPref();
    D.pvwBlank = false;
    D.composite = true;
    // This Send is its own Undo step (an older camera cut is not part of it), unless it sends
    // nothing: then the previous step stays undoable.
    const before = D.last;
    D.last = null;
    try { takeStagedInner(mode); } finally {
      D.composite = false;
      if (!D.last) D.last = before;
    }
  }
  function takeStagedInner(mode) {
    const hadVerse = !!(D.staged && !D.staged.sent);
    const timer = D.timer; D.timer = null;
    if (timer && window.KairoService && window.KairoService.startTimer) window.KairoService.startTimer(timer.seg);
    const hadLook = D.pendingLook && !D.lookSent ? D.pendingLook : null;
    if (D.noLayoutPending) {
      // The Layout was switched off on Preview: Send takes it off the screens too.
      D.noLayoutPending = false;
      snapshot(); applyScreenTheme(null); D.liveLookId = null; noteLiveLayout(null);
    }
    if (hadLook) { snapshot(); applyLook({ ...hadLook, layers: effLayers(hadLook) }); }
    applyLayerOn();
    const ps = programState();
    if (hadVerse) takeVerse();
    const verseInfo = hadVerse && D.last && D.last.verse;   // a camera take below starts a new snapshot
    if (ps.on.length && D.previewId != null && D.previewId !== (ps.mixed ? undefined : (ps.id || null))) take(mode);
    if (hadVerse) D.last = { ...(D.last || {}), verse: verseInfo || verseStep() };   // Undo takes the verse back too
    if (hadLook) { D.last = { ...(D.last || {}), layers: D.lookSnap && D.lookSnap.layers, screen: D.lookSnap && D.lookSnap.screen }; D.liveLookId = hadLook.id; D.lookSnap = null; noteLiveLayout(hadLook.id); }
    syncPreviewFrame();
    refresh();
  }

  // ── Looks: what Preview shows, until it is taken ─────────────────────────
  const firstReady = () => (videoSourceList().filter(x => x.enabled !== false && VSRC.stateOf(x, videoState.devices) === 'ready')[0] || {}).id || null;
  const lookVideo = (look) => (look.videoId === '@first' ? firstReady() : look.videoId);
  function loadLookToPreview(look) {
    D.noLayoutPending = false; D.layerOn = {};
    D.pendingLook = look;
    D.lookSent = false;
    if (settings.directorPreviewLook !== look.id) { settings.directorPreviewLook = look.id; saveSettingsPatch({ directorPreviewLook: look.id }); }
    D.previewLookId = look.id;
    D.previewId = inputsOff() ? null : (lookVideo(look) || null);
    syncPreviewFrame();
    post('pvw', { type: 'vd-layers', layers: effLayers(look) });
    post('pvw', { type: 'vd-frame', look: look.themeId ? themeById(look.themeId) : null });
    refresh();
  }
  // What the output shows now, as a Look's recipe.
  async function captureLook() {
    const ps = programState();
    const ly = outputLayerMap()[PRIMARY_DISPLAY] || {};
    const layers = {};
    for (const k of ['bible', 'slide', 'media', 'timer']) layers[k] = ly[k] !== false;
    layers.video = ly.video === true;
    let overlays = null;
    if (window.KairoOverlays && window.KairoOverlays.load) { try { overlays = (await window.KairoOverlays.load()).filter(o => o.live).map(o => o.id); } catch (err) { window.kairoLogFailure('director-overlays-failed')(err); } }
    // The screen theme framing the primary output, only when it is a screen theme.
    const cur = themeById(frameMap()[PRIMARY_DISPLAY]);
    return { videoId: ps.mixed ? null : ps.id, layers, overlays, themeId: cur && cur.groupId === 'grp-screen' ? cur.id : null };
  }
  // Take: the Look's layers and overlays go onto the real outputs. Its video goes with the ordinary take.
  // What a Layout changed on the outputs, put back when Director mode ends (only where it still shows
  // what Director set). Kept in settings by video_director_boot.js, so it survives a crash.
  const recordChanges = (changes) => window.KairoDirectorBaseline?.record(changes);
  function restoreBaseline() { window.KairoDirectorBaseline?.restore().catch((err) => console.warn('[Video] could not put the outputs back:', err.message)); }
  const setOverlayLive = (map) => {
    // Not caught here: a refused or unanswered change is reported by the app's request watcher (problems.js).
    for (const [id, live] of Object.entries(map)) fetch(`${SERVER}/api/overlays/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ live: !!live }) });
  };
  function applyLook(look) {
    D.lookSnap = D.last;
    const step = D.last;   // this send's Undo step, kept for the overlays read below
    const targets = layoutTargets();
    const changed = [];
    for (const o of targets) {
      for (const k of ['bible', 'slide', 'media', 'timer']) { if (!o.monitor) setOutputLayerIf(o.id, k, look.layers[k], changed); }
      setOutputLayerIf(o.id, 'video', look.layers.video, changed);
    }
    recordChanges({ layers: changed });
    // The outputs whose Scripture this Layout turned off: only those come back on for a verse (showVerseOverLayout).
    D.layoutBibleOff = new Set(changed.filter(c => c[1] === 'bible' && c[3] === false).map(c => c[0]));
    if (Array.isArray(look.overlays) && window.KairoOverlays && window.KairoOverlays.load) {
      window.KairoOverlays.load().then(items => {
        const prev = {}; items.forEach(it => { prev[it.id] = !!it.live; });
        if (step) step.overlays = prev;                      // Undo puts the overlays back too (this step's, even if another came since)
        return items;
      }).then(items => {
        // Only the overlays this Layout changes are put back when the mode ends.
        recordChanges({ overlays: items.filter(it => !!it.live !== look.overlays.includes(it.id)).map(it => [it.id, !!it.live, look.overlays.includes(it.id)]) });
        return items;
      }).then(items => items.forEach(it => {
        const want = look.overlays.includes(it.id);
        // Not caught: the request watcher (problems.js) reports a change the server refused.
        if (!!it.live !== want) fetch(`${SERVER}/api/overlays/${it.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ live: want }) });
      }));
    }
    applyScreenTheme(look.themeId || null);
    D.lookSent = true;   // Preview keeps holding the layout: it now matches the Output
    window.KairoShow?.layoutSent?.(look.id);   // a Layout that is a cue also does the rest of the cue (lights, MIDI, sound)
  }
  // ── The default Layout (Settings → Director mode) ────────────────────────
  // Director mode starts from one Layout that every verse, slide and media item on the outputs with video
  // obeys (owner, 2026-10-18), until another Layout is sent. The Layout live on the outputs is remembered
  // (settings.directorLiveLayout), so reopening the Director screen (the top bar's video button) never
  // puts the default back over a Layout that was sent; it is forgotten when Director mode really ends.
  // The Layout the outputs have and Settings → Director mode → Layout are one and the same (owner,
  // 2026-10-18: "the one in settings and the one in the control section need to be in sync"): sending a
  // Layout here sets it there, and choosing one there puts it on here (useLayout below).
  function noteLiveLayout(id) {
    const patch = {};
    if ((settings.directorLiveLayout || null) !== (id || null)) { settings.directorLiveLayout = id || null; patch.directorLiveLayout = id || null; }
    if (id && settings.directorDefaultLayout !== id) { settings.directorDefaultLayout = id; patch.directorDefaultLayout = id; }
    if (Object.keys(patch).length) saveSettingsPatch(patch);
  }
  // Settings chose a Layout (or None) while Director mode is on: it goes on the outputs and Preview now.
  function useLayout(id) {
    if (!D.active || !D.looks) return false;
    if (!id) { D.liveLookId = null; noteLiveLayout(null); applyScreenTheme(null); refresh(); return true; }
    const look = id === '@lower-third' ? defaultLayout() : D.looks.byId(id);
    if (!look || look.id === D.liveLookId) return false;
    applyLook(look);
    D.lookSnap = null;
    D.liveLookId = look.id;
    noteLiveLayout(look.id);
    loadLookToPreview(look); D.lookSent = true;
    refresh();
    return true;
  }
  function defaultLayout() {
    if (!D.looks) return null;
    const id = settings.directorDefaultLayout;
    // Never chosen, or chosen: None. A Layout is a setup of Preview, so none is on until the operator has used one
    // (owner, 2026-10-19); after that the last one used comes back.
    if (id === null || id === undefined) return null;
    if (id !== '@lower-third') { const l = D.looks.byId(id); if (l) return l; }
    return D.looks.all().find(l => l.themeId === 'screen-lower-third') || null;   // '@lower-third' chosen in Settings (or the saved one is gone)
  }
  // The app has just opened (owner, 2026-10-19): the Output is empty — no camera on air, no Layout on
  // the screens — and the default Layout waits on Preview for the operator to send. Only the first start
  // per app run does this; reopening the Director screen later keeps what is on air.
  function emptyOutputsOnOpen() {
    vdStep('video-off', () => setVideoLiveFor(videoOutputs().map(o => o.id), null));
    vdStep('screen-theme-off', () => applyScreenTheme(null));
    vdStep('restore-baseline', restoreBaseline);
    noteLiveLayout(null);
  }
  function startFromDefaultLayout(opts = {}) {
    if (opts.stage) {
      const look = defaultLayout();
      if (!look) return false;
      loadLookToPreview(look);   // staged, not sent: Send puts it (and its camera) on the Output
      refresh();
      return true;
    }
    const live = settings.directorLiveLayout && D.looks ? D.looks.byId(settings.directorLiveLayout) : null;
    // Preview starts on the Layout the outputs have (owner, 2026-10-18: Lower third set, Preview showed
    // the split left over from last time): nothing staged, so Preview and Output agree.
    const showOnPreview = (l) => { loadLookToPreview(l); D.lookSent = true; refresh(); };
    if (live) { D.liveLookId = live.id; showOnPreview(live); return true; }   // already on the outputs (the Director screen was only reopened)
    const look = defaultLayout();
    if (!look) return false;
    applyLook(look);
    D.lookSnap = null;
    D.liveLookId = look.id;
    noteLiveLayout(look.id);
    // Its video input, when no camera is on air yet.
    const ps = programState();
    const vid = lookVideo(look);
    if (ps.on.length && !ps.mixed && !ps.id && vid && !inputsOff()) setVideoLiveFor(ps.on.map(o => o.id), vid);
    window.kairoLog?.('director-default-layout', { layout: look.name });
    showOnPreview(look);
    return true;
  }

  // A verse went to the screen (detected, or sent) while the live Layout keeps scripture off ("Video
  // only"): it is an instant hit, not hidden until the next Send (owner, 2026-10-18). The Bible layer
  // comes back on where that Layout turned it off. A Bible layer switched off under Outputs, not by a
  // Layout, stays off: what goes to a screen is set there (it used to come back on for every output: review
  // of the outputs, 19 Nov 2026).
  function showVerseOverLayout(msg) {
    const v = msg.verses[0];
    if (!v || v.book === 'Service' || !(Number(v.chapter) > 0)) return;   // a playlist slide, not scripture
    const look = D.liveLookId && D.looks ? D.looks.byId(D.liveLookId) : null;
    if (!look || !look.layers || look.layers.bible !== false) return;
    const changed = [];
    const offByLayout = D.layoutBibleOff || new Set();
    for (const o of layoutTargets()) {
      if (o.monitor || !offByLayout.has(o.id)) continue;   // switched off by hand (or before this Layout): stays off
      offByLayout.delete(o.id);   // once back on, a later switch-off is the operator's
      setOutputLayerIf(o.id, 'bible', true, changed);
    }
    if (!changed.length) return;
    recordChanges({ layers: changed });
    window.kairoLog?.('director-verse-over-layout', { layout: look.name, ref: v.reference || null, outputs: changed.map(c => c[0]) });
    refresh();
  }
  // `changed` collects [id, key, was, set] for each layer actually changed.
  function setOutputLayerIf(id, key, val, changed) {
    const cur = outputLayerMap()[id];
    if (cur && cur[key] !== !!val) {
      if (changed) changed.push([id, key, cur[key], !!val]);
      setOutputLayer(id, key, !!val);
    }
  }
  // Settings → Outputs: where each output's Video input is switched on.
  function openOutputsSettings() {
    document.getElementById('settings-btn')?.click();
    setTimeout(() => vdStep('open-outputs-settings', () => showSettingsPane('outputs')), 60);
  }
  // Esc: cancel what is staged and not yet sent. Something already sent stays held in Preview.
  function clearStaging() {
    if (D.staged && !D.staged.sent) D.staged = null;
    D.timer = null; D.noLayoutPending = false; D.layerOn = {};
    D.heldViewer = null;
    if (D.pendingLook && !D.lookSent) {
      D.pendingLook = null; D.previewLookId = null;
      if (settings.directorPreviewLook) { settings.directorPreviewLook = null; saveSettingsPatch({ directorPreviewLook: null }); }
    }
    D.stageKey = null; D.stageAt = 0; D.sentKey = null; D.detected = null;
    D.previewId = null;
    syncPreviewFrame();
    refresh();
  }
  // Preview → Program with `mode`; Preview keeps showing the same input.
  function take(mode) {
    const ps = programState();
    if (!ps.on.length) return;
    snapshot();
    D.liveLookId = null;
    setTransition(mode);                       // written first: the display reads it when the source changes
    setVideoLiveFor(ps.on.map(o => o.id), D.previewId);   // Preview keeps the same input: it now matches the Output
    syncPreviewFrame();
    refresh();
  }
  // Fade to black, as on a vision mixer: every program output fades to black over the fade length
  // (display.html applyFadeToBlack), with what is on screen kept underneath; pressed again, it fades
  // back up. It used to clear the layers and drop the video, which left a Layout's theme on screen
  // (owner, 2026-10-18: "fade to black doesn't really FTB").
  const isBlack = () => { try { return !!(JSON.parse(localStorage.getItem('kairo-ftb') || 'null') || {}).on; } catch { return false; } };
  function fadeToBlack(on = !isBlack()) {
    try { localStorage.setItem('kairo-ftb', JSON.stringify({ on: !!on, ms: fadeMs(), at: Date.now() })); } catch {}
    window.kairoLog?.('director-ftb', { on: !!on });
    refresh();
  }
  // One click on an input tile: straight to Program with the current transition,
  // or with `mode` for this one send (Fade to black).
  function sendToProgram(id, mode) {
    if (id && inputsOff()) { inputsOffNote(); return; }
    if (id) { turnOnLayer('video'); applyLayerOn(); }   // clicking turns the layer on
    const ps = programState();
    if (!ps.on.length) {
      // What goes to a screen is set under Outputs only (owner, 2026-10-17): the Director never
      // switches it on. Nothing can go out, so the input goes to Preview (you see it at once) and
      // the board's own line says why, with its Open Outputs button. It used to jump straight into
      // Settings → Outputs on the click, which read as the tile opening Settings (owner, 2026-10-18).
      if (id) setPreview(id); else refresh();
      return;
    }
    snapshot();
    D.liveLookId = null;
    if (mode) {
      KairoTransitions.video(mode);
      clearTimeout(D.transTimer); D.transTimer = setTimeout(publishTransition, fadeMs() + 400);
    } else publishTransition();
    setVideoLiveFor(ps.on.map(o => o.id), id || null);
    if (id) { D.previewId = id; D.pvwBlank = false; }   // a double-click shows it on both screens (owner, 2026-10-19)
    syncPreviewFrame();   // with nothing staged, Preview follows the Output's input
    refresh();
  }

  // The Input switch at the top of Inputs (owner, 2026-10-19). Off: no camera is on Preview or the Output, none
  // opens (cameras open only while Preview or the Output uses one), and a tile click says why nothing happened.
  const inputsOff = () => settings.videoInputsOff === true;
  function inputsOffNote() {
    window.kairoProblem?.('Input is off. Switch it on at the top of Inputs to use a camera.', 'vd-input-off');
    setTimeout(() => window.kairoProblemCleared?.('vd-input-off'), 5000);
  }
  function toggleInputs() {
    const off = !inputsOff();
    settings.videoInputsOff = off; saveSettingsPatch({ videoInputsOff: off });
    if (off) {
      vdStep('video-off', () => setVideoLiveFor(videoOutputs().map(o => o.id), null));
      D.previewId = null;
      syncPreviewFrame();
    } else window.kairoProblemCleared?.('vd-input-off');
    refresh();
  }
  function setPreview(id) {
    if (id && inputsOff()) { inputsOffNote(); return; }
    if (id) { turnOnLayer('video'); D.pvwBlank = false; }
    D.previewId = id || null;
    syncPreviewFrame();
    refresh();
  }

  // ── Layout: three columns over a bottom half, with draggable splits ───────
  // Only widths the operator set by dragging are kept; the rest follow these defaults.
  const LAYOUT_KEY = 'kairo-vd-layout2';
  const layoutDefaults = { c1: 0.22, c2: 0.56, bl: 0.21 };
  // The top half's share of the height depends on the window: short windows give it more.
  const sizeClass = () => (window.innerHeight < 700 ? 's' : window.innerHeight < 1000 ? 'm' : 'l');
  // Normal and large windows: the two halves start equal (owner, 2026-10-18); a short window gives the top more.
  const topDefaults = { s: 0.64, m: 0.5, l: 0.5 };
  function readLayout() {
    let v = null;
    try { v = JSON.parse(localStorage.getItem(LAYOUT_KEY) || 'null'); } catch {}
    v = v && typeof v === 'object' ? v : {};
    const cls = sizeClass();
    return {
      c1: clamp(v.c1, 0.14, 0.40, layoutDefaults.c1),
      c2: clamp(v.c2, 0.35, 0.75, layoutDefaults.c2),
      bl: clamp(v.bl, 0.14, 0.5, layoutDefaults.bl),
      top: clamp(v['top_' + cls], 0.25, 0.8, topDefaults[cls]),
      cls,
    };
  }
  function clamp(n, lo, hi, d) { n = Number(n); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; }
  // Saves only what was dragged: what differs from the defaults (the top share per window size class).
  function saveLayout() {
    let v = {};
    try { v = JSON.parse(localStorage.getItem(LAYOUT_KEY) || 'null') || {}; } catch {}
    for (const k of Object.keys(layoutDefaults)) { if (Math.abs(D.layout[k] - layoutDefaults[k]) > 0.002) v[k] = D.layout[k]; else delete v[k]; }
    const cls = D.layout.cls;
    if (Math.abs(D.layout.top - topDefaults[cls]) > 0.002) v['top_' + cls] = D.layout.top; else delete v['top_' + cls];
    try { Object.keys(v).length ? localStorage.setItem(LAYOUT_KEY, JSON.stringify(v)) : localStorage.removeItem(LAYOUT_KEY); } catch {}
  }
  function applyLayout() {
    const { top } = D.layout;
    // Columns as clamps: Inputs no narrower than 170px, Scripture sends no narrower than 300px,
    // and the displays take everything else.
    const tw = D.main.clientWidth || 1200;
    // Untouched, the Inputs column is its minimum in a narrow window so the displays keep the room.
    const dragged = Math.abs(D.layout.c1 - layoutDefaults.c1) > 0.002;
    const c1px = Math.max(200, tw < 1100 && !dragged ? 0 : Math.round(D.layout.c1 * tw));
    const c3px = Math.max(300, Math.round(Math.max(0.12, 1 - D.layout.c1 - D.layout.c2) * tw));
    D.top.style.gridTemplateColumns = `${c1px}px 8px minmax(0, 1fr)`;
    D.sendsHost.style.flex = `0 0 ${c3px}px`;
    D.top.style.flexGrow = String(top);
    D.bottomWrap.style.flexGrow = String(1 - top);
    // The playlist sits under Inputs, exactly as wide, and the media bin under the displays and
    // sends: one line between the columns, top to bottom (owner, 2026-10-17).
    D.bottomHost.style.gridTemplateColumns = `${c1px}px 8px minmax(0, 1fr)`;
    D.bottomHost.style.columnGap = '0px';   // as the top row: the splitter is the gap
    fitScreens();
  }

  // A thin separator that trades space when dragged (or moved with the arrow keys).
  function splitter(kind, onMove, label) {
    const el = vEl('div', 'vd-split vd-split-' + kind);
    el.setAttribute('role', 'separator');
    el.setAttribute('aria-orientation', kind === 'h' ? 'horizontal' : 'vertical');
    el.setAttribute('aria-label', label);
    el.tabIndex = 0;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      el.classList.add('is-drag');
      const move = (ev) => { onMove(ev.clientX, ev.clientY); applyLayout(); };
      const up = () => { el.classList.remove('is-drag'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); saveLayout(); };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
    });
    el.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -0.01 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 0.01 : 0;
      if (!step) return;
      e.preventDefault();
      onMove(null, null, step);
      applyLayout(); saveLayout();
    });
    return el;
  }

  // Preview and Output as large as their area allows, always 16:9: half the
  // width, or what the height leaves above the transition bar.
  // ── The "?" popover: the Director keys. ──
  const KEY_HELP = [
    ['1 to 9', 'Stage input on Preview'],
    ['Alt + 1 to 9', 'Load Layout into Preview'],
    ['Space', 'Send Preview to the Output'],
    ['Double-click', 'Send a camera, slide, verse or media straight out'],
    ['Esc', 'Clear what is staged'],
    ['Cmd/Ctrl + Z', 'Undo the last send'],
  ];
  function closeKeyHelp() {
    const h = D.keyHelp;
    if (!h) return;
    h.pop.remove();
    document.removeEventListener('mousedown', h.off, true); document.removeEventListener('keydown', h.esc, true);
    h.anchor.setAttribute('aria-expanded', 'false');
    D.keyHelp = null;
    try { h.anchor.focus(); } catch {}   // the button may be gone with the layout
  }
  function toggleKeyHelp(anchor) {
    if (D.keyHelp) { closeKeyHelp(); return; }
    const pop = vEl('div', 'vd-pop vd-pop-keys');
    pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', 'Keyboard shortcuts');
    pop.appendChild(vEl('div', 'vd-keys-title', 'Keyboard shortcuts'));
    const dl = vEl('dl', 'vd-keys');
    KEY_HELP.forEach(([k, d]) => { dl.append(vEl('dt', null, k), vEl('dd', null, d)); });
    pop.appendChild(dl);
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    pop.style.top = (r.bottom + 4) + 'px';
    pop.style.left = Math.max(8, Math.min(window.innerWidth - pop.offsetWidth - 8, r.right - pop.offsetWidth)) + 'px';
    anchor.setAttribute('aria-expanded', 'true');
    const off = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) closeKeyHelp(); };
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeKeyHelp(); } };
    document.addEventListener('mousedown', off, true); document.addEventListener('keydown', esc, true);
    D.keyHelp = { pop, anchor, off, esc };
  }

  function fitScreens() {
    const band = D.root;
    if (!band || !D.ui.strip) return;
    const w = band.clientWidth, h = band.clientHeight;
    if (!w || !h) return;
    // The group picks its own arrangement from the room it has: the two panes in a row or
    // stacked, and the transition cluster under them or in a column beside them, whichever
    // gives the biggest 16:9 panes. (It answers to the group's size, not the window's.)
    const head = 28, gap = 8, colW = 132;
    const wide = w >= 520;
    // The cluster is one row (left + Send + right + gaps) or, when that does not fit, Send on a
    // row of its own with the rest centred under it. The two sides are measured, not assumed:
    // Send sits in the middle, so each side gets half of what is left, and the wider side decides.
    // (A fixed 170 px for the left side let "Camera Cut Fade 300 ms" spill over the group's edge.)
    const sideW = (sel) => { const el = D.ui.strip.querySelector(sel); return el ? el.scrollWidth : 0; };
    // Send is centred with Cut | Fade beside it, the cluster as a whole centred (owner, 2026-10-19), so the
    // room it needs is Send plus what is beside it, not twice the wider side.
    const SIDES = Math.max(120, sideW('.vd-cl-left') + sideW('.vd-cl-right') + 2 * gap);
    const ROW = 46, WRAP = 88;
    // Send is a button, not a bar: at most 260px, giving way (down to 170px) so the whole cluster stays
    // on one row for as long as it can.
    const MINSEND = 170;
    const sendFor = (stack, fw) => Math.max(MINSEND, Math.min(stack ? Math.min(Math.max(fw, 200), 300) : Math.min(fw + gap, 260), w - SIDES - 16));
    const mkUnder = (stack) => {
      const fwOf = (u) => (stack ? Math.min(w, ((h - u - head * 2 - gap) / 2) * 16 / 9) : Math.min((w - gap) / 2, (h - head - u) * 16 / 9));
      let fw = fwOf(ROW), wrap = false;
      if (w < SIDES + 16 + MINSEND) { fw = fwOf(WRAP); wrap = true; }
      return { stack, beside: false, ok: wide, fw, wrap };
    };
    const options = [
      mkUnder(false),
      { stack: false, beside: true, ok: true, fw: Math.min((w - colW - gap * 2) / 2, (h - head) * 16 / 9) },
      mkUnder(true),
      { stack: true, beside: true, ok: true, fw: Math.min(w - colW - gap, ((h - head * 2 - gap) / 2) * 16 / 9) },
    ].filter(o => o.ok);
    let best = options[0];
    for (const o of options) if (o.fw > best.fw * 1.04) best = o;   // a clear gain, else keep the simpler one
    band.classList.toggle('is-wrap', !!best.wrap);
    // Too narrow even for the two sides on one row under Send: everything in one column.
    band.classList.toggle('is-narrow', !!best.wrap && sideW('.vd-cl-left') + sideW('.vd-cl-right') + gap > w - 16);
    band.style.setProperty('--vd-sendw', Math.round(sendFor(best.stack, best.fw)) + 'px');
    band.classList.toggle('is-stack', best.stack);
    band.classList.toggle('is-beside', best.beside);
    band.style.setProperty('--vd-fw', Math.max(80, Math.floor(best.fw)) + 'px');
    // Beside, the cluster column takes whatever width the panes leave (within reason).
    const panesW = best.stack ? best.fw : best.fw * 2 + gap;
    band.style.setProperty('--vd-colw', Math.round(Math.min(240, Math.max(colW, w - panesW - gap))) + 'px');
  }

  function build() {
    const center = document.querySelector('main.center-stage');
    if (!center) return false;
    D.layout = readLayout();

    // ── Column 1: Inputs ──
    const inputs = vEl('section', 'vd-section vd-section-inputs');
    inputs.setAttribute('aria-label', 'Inputs');
    const ihead = vEl('div', 'vd-gh');
    ihead.appendChild(vEl('span', 'vd-label vd-gh-title', 'Inputs'));
    D.grid = window.KairoVideoGrid.create({
      getSources: () => videoSourceList().filter(s => s.enabled !== false),
      getDevices: () => videoState.devices,
      getState: () => { const ps = D.programState; return { programId: ps.id, mixed: ps.mixed, hasOutputs: ps.on.length > 0, previewId: D.previewId }; },
      onProgram: (id) => sendToProgram(id),
      onPreview: setPreview,
      onPlaceholder: (source, el) => openDevicePicker(source.id, el),
      onSettings: (id, el) => openInputSettings(id, el),   // right-click
      onAdd: (el) => openAddInputPanel(el),
      grid: settings.videoGridOn !== false,
      onGrid: (on) => { settings.videoGridOn = on; saveSettingsPatch({ videoGridOn: on }); },
      layout: 'column',
    });
    const ictl = vEl('div', 'vd-gh-ctl');
    // A toggle, like the others in Inputs (owner, 2026-10-19: not a button).
    const inWrap = vEl('label', 'vd-tgl');
    inWrap.title = 'Camera input on or off: off takes every camera off Preview and the Output';
    const inBox = vEl('label', 'output-toggle');
    D.ui.inputToggle = vEl('input'); D.ui.inputToggle.type = 'checkbox'; D.ui.inputToggle.checked = !inputsOff();
    D.ui.inputToggle.setAttribute('aria-label', 'Camera input');
    D.ui.inputToggle.addEventListener('change', toggleInputs);
    inBox.append(D.ui.inputToggle, vEl('span', 'output-toggle-track'));
    inWrap.append(vEl('span', 'vd-tgl-text', 'Input'), inBox);
    ictl.append(inWrap, vBtn('+ Add', 'Add an input without leaving Director mode', (e) => openAddInputPanel(e.currentTarget), 'vd-mini vd-add'));
    ihead.append(D.grid.controls, ictl);   // Grid | List beside the title, + Add at the right end
    const ifoot = vEl('div', 'vd-section-foot');
    D.ui.ready = vBtn('Ready check', 'List anything not ready before going live', (e) => openReadyCheck(e.currentTarget), 'vd-mini vd-ready');
    ifoot.append(
      D.ui.ready,
      vBtn('Manage', 'Add, rename, reorder, switch off or remove inputs', (e) => openCameraManager(e.currentTarget), 'vd-mini'),
    );
    inputs.append(ihead, D.grid.el, ifoot);

    // ── Column 2: Preview | strip | Output ──
    const band = vEl('section', 'vd-band');
    band.id = 'vd-band';
    band.setAttribute('aria-label', 'Preview and Output');
    const screens = vEl('div', 'vd-screens');
    const pvw = vEl('div', 'vd-screen vd-screen-pvw');
    const pvwHead = vEl('div', 'vd-screen-head');
    pvwHead.appendChild(vEl('span', 'vd-tag vd-tag-pvw', 'Preview'));
    D.ui.pvwRef = vEl('span', 'vd-ref');
    // Drops only the staged verse or slide: the Preview camera and a waiting
    // Layout stay (Esc clears all of them).
    D.ui.clearStage = vBtn('', 'Clear everything from Preview (the Layout stays)', clearPreviewAll, 'vd-mini vd-icon-btn vd-clear-stage');
    D.ui.clearStage.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>';
    D.ui.clearStage.setAttribute('aria-label', 'Clear everything from Preview');
    pvwHead.append(D.ui.pvwRef, layerStrip('pvw'), D.ui.clearStage);   // Preview's clear-everything sits at the right end
    pvw.append(pvwHead, buildFrame('pvw'));
    if (window.KairoVideoLooks) {
      D.looks = window.KairoVideoLooks.create({
        loadToPreview: loadLookToPreview,
        takeNow: takeStaged,
        capture: captureLook,
        onToggle: (open) => { if (D.ui.looksBtn) { D.ui.looksBtn.classList.toggle('is-open', open); D.ui.looksBtn.setAttribute('aria-expanded', String(open)); } },
        layoutOn, toggleLayout,
        previewLookId: () => D.previewLookId,
        liveLookId: () => D.liveLookId,
        videoName: (look) => { const id = lookVideo(look); const x = videoSourceList().find(v => v.id === id); return x ? x.name : 'No video'; },
        onChange: () => refresh(),
        screenThemes,
        videoSources: () => videoSourceList().filter(x => x.enabled !== false).map(x => ({ id: x.id, name: x.name })),
        renderThumb: (el, theme) => window.KairoService && window.KairoService.renderLookThumbnail(el, theme),
        // Customize a Look's screen theme in Theme Studio. A built-in theme (or none yet) is copied first,
        // so the original stays as it is; the copy is a new theme in the Screens group.
        customizeTheme: (look) => {
          if (typeof openThemeStudio !== 'function' || typeof saveLooks !== 'function') return null;
          const cur = look.themeId ? themeById(look.themeId) : null;
          let target = cur;
          const builtIn = (t) => typeof DEFAULT_LOOKS !== 'undefined' && DEFAULT_LOOKS.some(d => d.id === t.id);
          if (!cur || builtIn(cur)) {
            const src = cur || themeById('screen-split-left') || (typeof DEFAULT_LOOKS !== 'undefined' && DEFAULT_LOOKS.find(d => d.id === 'screen-split-left'));
            if (!src) return null;
            target = JSON.parse(JSON.stringify(src));
            target.id = 'look-' + Date.now();
            target.name = cur ? `${cur.name} copy` : `${look.name} screen`;
            target.groupId = 'grp-screen'; target.groupName = 'Screens (Director mode)';
            looks.push(target);
            saveLooks();
          }
          openThemeStudio();
          if (typeof selectLook === 'function') selectLook(target);
          return target.id;
        },
        editTheme: (id) => { const t = themeById(id); if (!t || typeof openThemeStudio !== 'function') return; openThemeStudio(); if (typeof selectLook === 'function') selectLook(t); },
      });
    }

    // The transition bar, centred under the two screens.
    const bar = vEl('div', 'vd-transbar');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Transition');
    // One centred row under the displays: how it goes (Cut | Fade, with the fade length attached to
    // Fade) on the left, "Send" in the middle, and the quiet Fade to black and Undo on the
    // right. No hover tooltips here: they would cover the neighbouring buttons.
    const bare = (b, label) => { b.removeAttribute('title'); b.setAttribute('aria-label', label); return b; };
    D.ui.take = bare(vBtn('', '', takeStaged, 'vd-take vd-send'), 'Send: put Preview on the Output (Space)');
    D.ui.take.append(vEl('span', 'vd-send-text', 'Send'), vEl('span', 'vd-send-key', 'Space'));
    // The camera's transition. Words keep their own (the Scripture header's Verse transition)
    // and media theirs (the Media Bin's), so this says what it moves.
    D.ui.cut = bare(vBtn('Cut', '', () => { setTransition('cut'); refresh(); }, 'vd-take'), 'Camera: cut');
    D.ui.fade = bare(vBtn('Fade', '', () => { setTransition('fade'); refresh(); }, 'vd-take'), 'Camera: fade');
    const seg2 = vEl('div', 'vd-seg2');
    seg2.setAttribute('role', 'group'); seg2.setAttribute('aria-label', 'Camera transition');
    // In the Displays header with Record and Layouts (owner, 2026-10-18); under the displays only Send.
    D.ui.black = bare(vBtn('Fade to black', '', () => fadeToBlack(), 'vd-mini vd-ftb'), 'Fade to black: no video, and the verse, slide and timer come down');
    // An icon, to keep the Output's header quiet (owner, 2026-10-19: visual clutter); its name is in the tooltip.
    D.ui.black.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 0 0 17z" fill="currentColor"/></svg>';
    D.ui.black.classList.add('vd-icon-btn');
    D.ui.blackText = null;
    const dur = vEl('label', 'vd-dur');
    const durIn = vEl('input'); durIn.type = 'number'; durIn.min = '0'; durIn.max = '5000'; durIn.step = '50'; durIn.value = String(fadeMs());
    durIn.setAttribute('aria-label', 'Fade length in milliseconds');
    durIn.addEventListener('change', () => {
      const n = Math.min(5000, Math.max(0, Math.round(Number(durIn.value) || 0)));
      durIn.value = String(n);
      settings.videoFadeMs = n; saveSettingsPatch({ videoFadeMs: n }); publishFade();
    });
    dur.append(durIn, vEl('span', 'vd-dur-unit', 'ms'));
    D.ui.dur = dur;
    seg2.append(D.ui.cut, D.ui.fade, dur);
    // No Undo button (owner, 2026-10-18): Cmd/Ctrl+Z still undoes the last send.
    // Send, with how it goes out always in view beside it (owner, 2026-10-19, as video mixers do): Cut | Fade and the fade length.
    const left = vEl('div', 'vd-cl-left');
    const right = vEl('div', 'vd-cl-right');
    right.append(seg2);
    const cluster = vEl('div', 'vd-cluster vd-cluster-one');
    cluster.append(left, D.ui.take, right);
    bar.append(cluster);
    D.ui.strip = bar;

    const pgm = vEl('div', 'vd-screen vd-screen-pgm');
    const pgmHead = vEl('div', 'vd-screen-head');
    pgmHead.appendChild(vEl('span', 'vd-tag vd-tag-pgm', 'Output'));
    D.ui.pgmName = vEl('span', 'vd-ref');
    pgmHead.appendChild(D.ui.pgmName);
    // No output carries video yet: said here, where the operator is looking, with the way to fix it.
    D.ui.pgmOff = vBtn('Open Outputs', 'Video input is off on every output: switch it on for a display under Settings → Outputs', () => openOutputsSettings(), 'vd-mini vd-pgm-off');
    D.ui.pgmOff.hidden = true;
    pgmHead.appendChild(D.ui.pgmOff);
    pgm.append(pgmHead, buildFrame('pgm'));
    D.ui.pgm = pgm;
    screens.append(pvw, pgm);
    band.append(screens, bar);
    // One group card: a single title, Preview and Output, and every transition beneath them.
    const displays = vEl('section', 'vd-section vd-section-displays');
    displays.setAttribute('aria-label', 'Displays');
    const dhead = vEl('div', 'vd-gh');
    dhead.appendChild(vEl('span', 'vd-label vd-gh-title', 'Displays'));
    // Looks (a dialog) sits beside the title.
    const dctl = vEl('div', 'vd-gh-ctl');
    const LK = (window.KairoVideoLooks && window.KairoVideoLooks.LABEL) || { many: 'Layouts', one: 'Layout' };
    const looksBtn = vBtn('', `Saved Preview setups`, () => D.looks && D.looks.open(), 'vd-mini vd-looks-btn');
    looksBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/></svg>';
    looksBtn.append(vEl('span', null, LK.many));
    looksBtn.setAttribute('aria-haspopup', 'dialog'); looksBtn.setAttribute('aria-expanded', 'false');
    D.ui.looksBtn = looksBtn;
    D.ui.looksChip = vEl('span', 'vd-looks-chip'); D.ui.looksChip.hidden = true;
    D.ui.detChip = vBtn('', 'Stage the verse that was just heard', () => { const d = D.detected; if (d) stage(d.verse, d.look, { fromDetection: true }); }, 'vd-mini vd-det-chip');
    D.ui.detChip.hidden = true;
    const helpBtn = vBtn('?', 'Keyboard shortcuts', (e) => toggleKeyHelp(e.currentTarget), 'vd-mini vd-help-btn');
    helpBtn.setAttribute('aria-label', 'Keyboard shortcuts'); helpBtn.setAttribute('aria-haspopup', 'dialog');
    // Clear everything, as an icon like the normal screen's (owner, 2026-10-19: icons, not a Clear menu; no Undo button: Cmd/Ctrl+Z).
    // One layer at a time is the layer strip's job (each screen's header). Each presses the app's own button.
    const iconBtn = (id, title, svg) => {
      const b = vBtn('', title, () => { document.getElementById(id)?.click(); refresh(); }, 'vd-mini vd-icon-btn');
      b.innerHTML = svg; b.setAttribute('aria-label', title);
      return b;
    };
    const clearBtn = iconBtn('clear-all-layers-btn', 'Clear everything on the outputs', '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>');
    // Fade to black and Clear everything belong to the Output (owner, 2026-10-19): they sit at the top of its screen.
    pgmHead.append(layerStrip('pgm'), D.ui.black, clearBtn);
    dctl.append(D.ui.detChip, D.ui.looksChip, looksBtn, helpBtn);
    D.ui.dctl = dctl;
    dhead.appendChild(dctl);
    displays.append(dhead, band);

    // ── Column 3: Scripture sends ──
    const sends = vEl('section', 'vd-section vd-section-sends');
    sends.setAttribute('aria-label', 'Scripture sends');
    D.sendsHost = sends;

    // ── Top row with its two vertical splits ──
    const top = vEl('div', 'vd-top');
    const split1 = splitter('v', (x, y, step) => {
      if (step) { D.layout.c1 = clamp(D.layout.c1 + step, 0.14, 0.40, D.layout.c1); return; }
      const r = D.main.getBoundingClientRect();
      D.layout.c1 = clamp((x - r.left) / r.width, 0.14, 0.40, D.layout.c1);
    }, 'Resize Inputs');
    const split2 = splitter('v', (x, y, step) => {
      if (step) { D.layout.c2 = clamp(D.layout.c2 + step, 0.35, 0.75, D.layout.c2); return; }
      const r = D.main.getBoundingClientRect();
      D.layout.c2 = clamp((x - r.left) / r.width - D.layout.c1, 0.35, 0.75, D.layout.c2);
    }, 'Resize the displays');
    top.append(inputs, split1, displays);   // Scripture sends runs the full height beside them (owner, 2026-10-19)

    // ── Bottom half, and the horizontal split ──
    const bottomWrap = vEl('div', 'vd-bottom-wrap');
    D.bottomHost = vEl('div', 'vd-bottom');
    bottomWrap.appendChild(D.bottomHost);
    const hsplit = splitter('h', (x, y, step) => {
      const c = center.getBoundingClientRect();
      if (step) { D.layout.top = clamp(D.layout.top + step, 0.25, 0.8, D.layout.top); return; }
      const t = top.getBoundingClientRect();
      D.layout.top = clamp((y - t.top) / Math.max(1, c.bottom - t.top - 8), 0.25, 0.8, D.layout.top);
    }, 'Resize the top and bottom halves');

    const wrap = vEl('div', 'vd-main');
    const leftStack = vEl('div', 'vd-left');
    leftStack.append(top, hsplit, bottomWrap);
    wrap.append(leftStack, split2, sends);
    center.appendChild(wrap);
    D.main = wrap; D.top = top; D.bottomWrap = bottomWrap;
    D.root = band;
    D.fitObs = new ResizeObserver(() => fitScreens());
    D.fitObs.observe(band);
    D.topObs = new ResizeObserver(() => applyLayout());
    D.topObs.observe(wrap);
    D.onResize = () => { if (sizeClass() !== D.layout.cls) { D.layout = readLayout(); } applyLayout(); };
    window.addEventListener('resize', D.onResize);
    applyLayout();
    return true;
  }

  // ── Ready check: what is not ready before going live. It only informs. ──
  function readyIssues() {
    const issues = [];
    const sources = videoSourceList().filter(x => x.enabled !== false);
    for (const x of sources) {
      const st = VSRC.stateOf(x, videoState.devices);
      if (st === 'placeholder') issues.push({ text: `${x.name}: no device`, fix: 'Choose device', run: (btn) => openDevicePicker(x.id, btn) });
      else if (st === 'missing') issues.push({ text: `${x.name}: device not connected`, fix: 'Choose device', run: (btn) => openDevicePicker(x.id, btn) });
    }
    const ps = programState();
    if (!ps.on.length) issues.push({ text: 'Video input is off on every output', fix: 'Open Outputs', run: () => openOutputsSettings() });
    else if (!ps.mixed && !ps.id) {
      const first = sources.find(x => VSRC.stateOf(x, videoState.devices) === 'ready');
      issues.push(first ? { text: 'Output has no video source', fix: `Send ${first.name}`, run: () => sendToProgram(first.id) } : { text: 'Output has no video source', fix: 'Add input', run: (btn) => openAddInputPanel(btn) });
    }
    if (typeof allConfiguredOutputs === 'function' && typeof isOutputEnabled === 'function') {
      for (const o of allConfiguredOutputs()) {
        // A Monitor is the stage's words-only screen: it never carries video or graphics, so it is never a reason to wait.
        if (o.type === 'display' && !o.monitor && !isOutputEnabled(o)) issues.push({ text: `${o.name} is off`, fix: 'Open Outputs', run: () => { document.getElementById('settings-modal')?.classList.remove('hidden'); if (typeof showSettingsPane === 'function') showSettingsPane('outputs'); } });
      }
    }
    return issues;
  }
  function openReadyCheck(anchor) {
    openVideoPanel(anchor, 'Ready check', (close) => {
      const box = vEl('div', 'vsrc-det');
      const issues = readyIssues();
      if (!issues.length) box.appendChild(vEl('p', 'setting-hint', 'Everything is ready.'));
      issues.forEach(it => {
        const r = vEl('div', 'vsrc-det-row');
        r.appendChild(vEl('span', 'vsrc-det-name', it.text));
        r.appendChild(vBtn(it.fix, it.fix, (e) => { const b = e.currentTarget; close(); it.run(anchor || b); }, 'vd-mini'));
        box.appendChild(r);
      });
      return box;
    });
  }
  function paintReady() {
    if (!D.ui.ready) return;
    const n = readyIssues().length;
    D.ui.ready.textContent = n ? `Ready check · ${n}` : 'Ready check';
    D.ui.ready.classList.toggle('has-issues', n > 0);
  }

  function openSources() {
    document.getElementById('settings-modal')?.classList.remove('hidden');
    if (typeof showSettingsPane === 'function') showSettingsPane('sources');
  }

  // Something is on air: a live source, or a verse marked live in the queue.
  function isOnAir() {
    const ps = D.programState;
    if (ps.on.length && (ps.mixed || ps.id)) return true;
    return !!document.querySelector('#current-display-card .is-live');
  }

  function refresh() {
    if (!D.active) return;
    if (!D.root) return;
    const sources = videoSourceList();
    // The Preview's input must still be one the app can open: removed or switched off (a camera
    // added again gets a new id and the old one is disabled), it goes back to the staged Look's
    // video, else to following the Output. It used to stay on the dead id and Preview showed no picture.
    const usable = (id) => !!id && sources.some(s => s.id === id && s.enabled !== false);
    if (D.previewId && !usable(D.previewId)) {
      const fromLook = D.pendingLook && !D.lookSent ? lookVideo(D.pendingLook) : null;
      D.previewId = usable(fromLook) ? fromLook : null;
      syncPreviewFrame();
    }
    const ps = programState();
    D.programState = ps;

    // Program screen follows the first output that carries video, else the primary.
    const pgmOut = (ps.on[0] && ps.on[0].id) || PRIMARY_DISPLAY;
    setFrameSrc('pgm', `/display.html?output=${encodeURIComponent(pgmOut)}&monitor=1&shared=1&fit=1`);
    setFrameSrc('pvw', `/display.html?output=${encodeURIComponent(PRIMARY_DISPLAY)}&preview=1&fit=1`);
    const pgmSource = ps.mixed ? null : sources.find(s => s.id === ps.id);
    D.ui.pgmOff.hidden = ps.on.length > 0;
    // The headers only name the screens (owner, 2026-10-18); what is on air is read from the frame itself.
    const screenNames = videoOutputs().map(o => o.name).join(' · ');
    D.ui.pgmName.textContent = screenNames;
    // What the multiview display mirrors.
    try {
      const pub = JSON.stringify({ programId: ps.id, mixed: ps.mixed, hasOutputs: ps.on.length > 0, previewId: D.previewId });
      if (D.lastPub !== pub) { D.lastPub = pub; try { localStorage.setItem('kairo-video-director', pub); } catch {} emitDirectorChange('program'); }   // storage full: the multiview misses one change
    } catch (err) { window.kairoLogFailure('director-publish-failed')(err); }
    D.grid.render();
    fitScreens();
    paintReady();
    D.ui.pgm.classList.toggle('is-live', isOnAir());
    if (D.frames.pgm) D.frames.pgm.name.textContent = isBlack() || !ps.on.length ? '' : ps.mixed ? 'Mixed' : pgmSource ? pgmSource.name : 'No video';

    // Preview header
    const pvwSource = sources.find(s => s.id === D.previewId);
    const staged = D.staged ? (D.staged.verse.reference || D.staged.verse.ref || D.staged.verse.label || 'Staged') : '';
    markStaged();
    drawLayers(ps);
    if (D.ui.inputToggle) { const off = inputsOff(); D.ui.inputToggle.checked = !off; if (D.grid && D.grid.el) D.grid.el.classList.toggle('vd-inputs-off', off); }
    if (D.ui.looksBtn) D.ui.looksBtn.classList.toggle('is-active', layoutOn());   // the Layouts button is lit while a Layout is on
    D.ui.pvwRef.textContent = screenNames;
    if (D.ui.clearStage) D.ui.clearStage.hidden = false;
    dockTopButtons(true);
    // The empty-picture label sits inside the video zone when the layout has one, not over the frame.
    if (D.frames.pvw) D.frames.pvw.box.classList.toggle('has-zone', hasZone(pvwFrameTheme()));
    if (D.frames.pgm) D.frames.pgm.box.classList.toggle('has-zone', hasZone(liveFrameTheme()));
    const black = isBlack();
    D.ui.black.classList.toggle('is-on', black);
    if (D.ui.blackText) D.ui.blackText.textContent = black ? 'Fade up' : 'Fade to black';
    D.ui.black.title = black ? 'Fade up' : 'Fade to black';
    D.ui.black.setAttribute('aria-label', black ? 'Fade up: the outputs come back from black' : 'Fade to black: every output fades to black, and back up when pressed again');
    if (D.frames.pvw) D.frames.pvw.name.textContent = pvwSource ? pvwSource.name : '';
    const canTake = ps.on.length > 0;
    const cur = transitionPref();
    if (D.ui.dur) D.ui.dur.hidden = transitionPref() !== 'fade';   // the length belongs to Fade
    for (const [btn, mode] of [[D.ui.cut, 'cut'], [D.ui.fade, 'fade']]) {
      btn.classList.toggle('is-current', mode === cur);
      btn.setAttribute('aria-pressed', String(mode === cur));
    }
    // Send is live when there is a verse or slide staged, or a Preview source that differs from Output.
    const videoDiff = canTake && D.previewId != null && D.previewId !== (ps.mixed ? undefined : (ps.id || null));
    const ready = !!((D.staged && !D.staged.sent) || D.timer || D.noLayoutPending || videoDiff || (D.pendingLook && !D.lookSent));
    D.ui.take.disabled = !ready;
    D.ui.take.classList.toggle('is-ready', ready);
    if (ready) D.ui.take.removeAttribute('title'); else D.ui.take.title = 'Nothing staged';
    D.looks && D.looks.render();
    if (D.ui.detChip) {
      D.ui.detChip.hidden = !D.detected;
      D.ui.detChip.textContent = D.detected ? `Heard: ${D.detected.verse.reference || D.detected.verse.ref || 'a verse'}` : '';
    }
    if (D.ui.looksChip) { D.ui.looksChip.textContent = D.pendingLook ? D.pendingLook.name : ''; D.ui.looksChip.title = D.pendingLook ? `Staged in Preview: ${D.pendingLook.name}` : ''; D.ui.looksChip.hidden = !D.pendingLook; }
  }

  // ── Settings → Director mode: rows for what the screen no longer carries ─
  function mountSettings() {
    const section = document.querySelector('.settings-pane[data-pane="director"] .settings-section');
    if (!section || section.querySelector('[data-vd-rows]')) return;
    const card = vEl('div', 'dm-card');
    card.dataset.vdRows = '1';
    card.style.marginTop = '12px';
    const row = (name, hint, checked, onChange) => {
      const r = vEl('div', 'dm-row');
      const text = vEl('div', 'dm-text');
      text.append(vEl('div', 'dm-name', name), vEl('p', 'setting-hint', hint));
      const label = vEl('label', 'output-toggle');
      const cb = vEl('input'); cb.type = 'checkbox'; cb.checked = checked;
      cb.setAttribute('aria-label', name);
      cb.addEventListener('change', () => onChange(cb.checked));
      label.append(cb, vEl('span', 'output-toggle-track'));
      r.append(text, label);
      return r;
    };
    // What goes out on a screen (the live video behind scripture) is set once, under Outputs → that
    // output → Settings → Video input, not here. The Multiview display (every input on one screen)
    // has no switch for now: it was Off by default and unclear (owner, 2026-10-17).
    card.appendChild(row('Stage sends on Preview', 'Verses you send by hand wait until you send them to the screen.', stageManual(), (on) => {
      settings.videoStageManual = on;
      saveSettingsPatch({ videoStageManual: on });
    }));
    section.appendChild(card);
  }
  function unmountSettings() {
    document.querySelector('.settings-pane[data-pane="director"] [data-vd-rows]')?.remove();
  }

  // ── Keyboard: 1-9 send an input, Shift+1-9 stage it, Space takes what is
  // staged, Esc clears staging, Cmd/Ctrl+Z undoes the last take. They do not
  // fire while typing in a field or while a dialog is open. ────────────────
  function onKey(e) {
    if (!D.active) return;
    const t = e.target;
    if (t && (t.isContentEditable || (t.matches && t.matches('input,textarea,select')))) return;
    // Anything open over the Director (Settings, Theme Studio, the first-run tour, a menu or
    // popover) has the keys: Space, 1–9, Esc and ⌘Z must not reach the live screen from there.
    if (document.querySelector('.modal:not(.hidden), .vd-add-panel, #looks-modal:not(.hidden), .onboarding:not(.hidden), .svc-popover:not(.hidden), .ctx-menu, .mc-pop, .mx-pop, .rp-pop')) return;
    if (e.defaultPrevented) return;
    // A card is open over the Director (Slides, Songs…): its own keys are not ours, but Space is still Send.
    if (document.body.classList.contains('vd-sheet') && e.code !== 'Space') return;
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z') {
      if (D.last) { e.preventDefault(); undo(); }
      return;
    }
    // Alt/Option+1-9 load a Look into Preview (1-9 alone send inputs).
    if (e.altKey && !e.metaKey && !e.ctrlKey) {
      const a = /^(?:Digit|Numpad)([1-9])$/.exec(e.code || '');
      if (a && D.looks && D.looks.loadIndex(Number(a[1]) - 1)) e.preventDefault();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    // A key an input was given of its own (its right-click settings) stages it on Preview; Space sends it.
    // A digit by its key, not its character: Shift+2 is "@" on most keyboards, and must stage the
    // input whose key is 2, not the input in place 2.
    const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code || '');
    const ck = digit ? digit[1] : VSRC.keyName ? VSRC.keyName(e.key) : '';
    if (ck) {
      const own = videoSourceList().find(x => x.enabled !== false && x.key && x.key.toLowerCase() === ck.toLowerCase());
      if (own) {
        if (VSRC.stateOf(own, videoState.devices) !== 'ready') return;
        e.preventDefault();
        setPreview(own.id);   // a key stages; Space sends
        return;
      }
    }
    const m = /^(?:Digit|Numpad)([1-9])$/.exec(e.code || '');
    if (m) {
      const src = videoSourceList().filter(x => x.enabled !== false)[Number(m[1]) - 1];
      if (!src || VSRC.stateOf(src, videoState.devices) !== 'ready') return;
      e.preventDefault();
      setPreview(src.id);   // a key stages; Space sends
      return;
    }
    if (e.code === 'Space') {
      // A button reached by keyboard keeps its own Space; one just clicked
      // doesn't (Windows' web view leaves focus on it, so Space re-clicked it).
      const btn = t && t.closest && t.closest('button');
      if (btn && btn.matches(':focus-visible')) return;
      e.preventDefault();
      takeStaged();
      return;
    }
    if (e.key === 'Escape') clearStaging();
  }

  async function start() {
    if (D.active || D.starting) return;
    // Camera access is asked (and answered) before the page changes: the layout used to
    // switch over half-built behind the system's permission prompt (owner, 2026-10-17).
    // Denied or not, Director mode then opens; without access it simply has no cameras.
    D.starting = true;
    try { if (typeof refreshVideoDevices === 'function') await refreshVideoDevices(false); } catch (err) { window.kairoLogFailure('director-devices-failed')(err); }   // opens without cameras
    D.starting = false;
    if (!build()) return;
    D.active = true;
    window.kairoLog?.('director', { on: true });   // so a problem after a switch can be lined up with it
    drawShowing();
    dockTopButtons(true);
    document.addEventListener('keydown', onKey);
    document.addEventListener('dblclick', onDblClick, true);
    document.addEventListener('click', trackClick, true);
    wrapSend();
    vdStep('migrate-screen-orig', migrateScreenOrig);
    D.restoreLook = settings.directorPreviewLook || null;
    clearTimeout(D.offTimer); D.offTimer = null;   // a stop just before: its cleanup must not undo this start
    publishTransition();
    publishFade();
    if (typeof applyOutputModes === 'function') applyOutputModes();   // a chosen multiview display switches over
    await startVideoSources();     // the Sources pane, device list, published state
    if (!D.active) return;         // switched off while starting: stop() has already cleaned up
    window.KairoVideoLayout?.start();
    window.KairoVideoLayout?.fillSends(D.sendsHost);
    window.KairoVideoDock?.mount(D.bottomHost);
    if (D.bottomHost.children.length === 2) {
      // The same line as the one between Inputs and the displays: moving either moves both.
      const bsplit = splitter('v', (x, y, step) => {
        if (step) { D.layout.c1 = clamp(D.layout.c1 + step, 0.14, 0.40, D.layout.c1); return; }
        const r = D.main.getBoundingClientRect();
        D.layout.c1 = clamp((x - r.left) / r.width, 0.14, 0.40, D.layout.c1);
      }, 'Resize the inputs and playlist column');
      D.bottomHost.insertBefore(bsplit, D.bottomHost.children[1]);
    }
    applyLayout();
    mountSettings();
    // The Program frame follows the verse going live and clearing.
    const queue = document.getElementById('current-display-card');
    if (queue) {
      D.liveObserver = new MutationObserver(() => D.ui.pgm && D.ui.pgm.classList.toggle('is-live', isOnAir()));
      D.liveObserver.observe(queue, { attributes: true, attributeFilter: ['class'], subtree: true, childList: true });
    }
    refresh();
    // Never start black: a Fade to black left on when the app last closed (or crashed) would leave the
    // screens dark with nothing on this screen saying why (owner, 2026-10-18).
    if (isBlack()) fadeToBlack(false);
    const firstOpen = !D.openedOnce;
    if (firstOpen) { D.openedOnce = true; emptyOutputsOnOpen(); }
    const started = startFromDefaultLayout({ stage: firstOpen });
    // The Layout that was on Preview when the app last closed comes back (staged, not sent), only when
    // no Layout is on the outputs: otherwise Preview shows that one.
    if (!started && D.restoreLook && D.looks) {
      const l = D.looks.byId(D.restoreLook);
      if (l) loadLookToPreview(l);
      else { settings.directorPreviewLook = null; saveSettingsPatch({ directorPreviewLook: null }); }
    }
    // A Preview frame needs its page up before it can be fed.
    D.frames.pvw.frame.addEventListener('load', () => { resetPvwCache(); syncPreviewFrame(); });
  }

  // Mode off: the verse on screen stays; the video goes to nothing with a
  // fade, every capture is released and the screen is the normal one again.
  // stop({ keepVideo: true }) only puts the normal screen back (the top bar's video button,
  // owner 2026-10-17: "only a ui toggle"): the cameras stay on air, Layouts stay applied and
  // the Video Sources page stays. Video itself is turned off in Settings -> Director mode.
  function stop(opts = {}) {
    if (!D.active) return;
    const keep = !!opts.keepVideo;
    D.active = false;
    window.kairoLog?.('director', { on: false });
    drawShowing();   // camera warnings belong to Director mode
    dockTopButtons(false);
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('dblclick', onDblClick, true);
    unwrapSend();
    D.staged = null; D.timer = null; D.liveTimer = null;   // a staged verse is dropped, never sent: the screen keeps what it shows
    document.removeEventListener('click', trackClick, true);
    D.liveObserver?.disconnect();
    unmountSettings();
    window.KairoVideoDock?.unmount();
    window.KairoVideoLayout?.emptySends();
    D.grid?.destroy(); D.grid = null;
    window.KairoVideoLayout?.stop();
    if (!keep) {
      // Going off air fades, without changing the transition the operator chose.
      KairoTransitions.video('fade');
      setVideoLiveFor(videoOutputs().map(o => o.id), null);
      // Kept, so turning the mode back on within the moment cancels it (it would wipe the new one).
      clearTimeout(D.transTimer); D.transTimer = null;
      clearTimeout(D.offTimer); D.offTimer = setTimeout(() => { D.offTimer = null; KairoTransitions.video(null); }, 1500);
    }
    Object.values(D.frames).forEach(f => { f.ro.disconnect(); f.frame.src = 'about:blank'; });
    D.frames = {};
    if (!keep) stopVideoSources();
    window.KairoVideoHub?.releaseAll();
    if (!keep) {
      vdStep('screen-theme-off', () => applyScreenTheme(null));
      vdStep('restore-baseline', restoreBaseline);
      noteLiveLayout(null);   // the outputs are their own again: the next start begins from the default Layout
      if (isBlack()) fadeToBlack(false);
    }
    closeKeyHelp();
    vdStep('close-panels', () => window.KairoVideoPanels && window.KairoVideoPanels.closeAll());
    // Nothing of this session carries into the next: no Undo, no staged input, no remembered live content.
    D.last = null; D.previewId = null; D.liveMsg = null; D.liveMedia = null; D.detected = null;
    D.stageKey = null; D.stageAt = 0; D.sentKey = null; D.lookSent = false; D.composite = false; D.lookSnap = null;
    D.looks && D.looks.destroy(); D.looks = null; D.pendingLook = null; D.previewLookId = null; D.liveLookId = null;
    D.fitObs?.disconnect(); D.fitObs = null;
    D.topObs?.disconnect(); D.topObs = null;
    if (D.onResize) { window.removeEventListener('resize', D.onResize); D.onResize = null; }
    D.main?.remove();
    D.root = null; D.main = null; D.top = null; D.bottomWrap = null;
    D.lastPub = null;
    if (keep) return;   // the outputs carry on exactly as they are
    try { localStorage.setItem('kairo-video-live', '{}'); localStorage.removeItem('kairo-video-tbar'); localStorage.removeItem('kairo-video-director'); } catch {}
    KairoTransitions.videoFade(null);
    // The display chosen for the multiview goes back to its normal mode (the Monitor gets its confidence view back).
    if (typeof applyOutputModes === 'function') applyOutputModes();
  }

  // Video off with the Director screen hidden (stop() has nothing to take down): the cameras
  // come off air and the outputs go back, as stop() does when the screen is up.
  function offAir() {
    if (D.active) { stop(); return; }
    KairoTransitions.video('fade');
    setVideoLiveFor(videoOutputs().map(o => o.id), null);
    clearTimeout(D.offTimer); D.offTimer = setTimeout(() => { D.offTimer = null; KairoTransitions.video(null); }, 1500);
    vdStep('stop-sources', stopVideoSources);
    window.KairoVideoHub?.releaseAll();
    vdStep('screen-theme-off', () => applyScreenTheme(null));
    vdStep('restore-baseline', restoreBaseline);
    try { localStorage.setItem('kairo-video-live', '{}'); localStorage.removeItem('kairo-video-tbar'); localStorage.removeItem('kairo-video-director'); } catch {}
    KairoTransitions.videoFade(null);
    if (typeof applyOutputModes === 'function') applyOutputModes();
  }

  // Is video on air right now? (the toggle asks before taking it off)
  function isLive() { return programState().on.some(o => videoLiveMap()[o.id]); }

  window.KairoVideoDirector = {
    start, stop, offAir, refresh, isLive, isShown: () => D.active,
    // For the dock's input tiles.
    state: () => ({ previewId: D.previewId, program: D.programState, transition: transitionPref(), active: D.active }),
    setPreview, sendToProgram, mountSettings,
    stageSlide: stageSlideSend, stageMedia: stageMediaSend, stageTimer, markStaged, layoutAllows, layoutNote,
    // A timer that started (a double-click, or Send) is no longer waiting on Preview: Preview shows it counting.
    timerStarted: (seg) => { if (D.timer && seg && D.timer.seg.id === seg.id) { D.timer = null; syncPreviewFrame(); refresh(); } }, ensureLayer: (k) => { turnOnLayer(k); applyLayerOn(); }, stagedSlideKey, onServerMessage,
    // Remote and OSC actions (app_startup.js). Each is a no-op when Director mode is off, and never throws.
    send() { return vdAction('send', () => { if (!D.active) return false; if (D.ui.take && D.ui.take.disabled) return false; takeStaged(); return true; }); },
    fadeToBlack() { return vdAction('fade-to-black', () => { if (!D.active) return false; fadeToBlack(); return true; }); },
    useLayout(id) { return vdAction('use-layout', () => useLayout(id)); },
    reloadLayouts() { if (D.looks) D.looks.reload(); },
    // A display went back to following the Director (Outputs): it takes the live Layout now.
    reapplyLayout() { return vdAction('reapply-layout', () => { if (!D.active || !D.looks || !D.liveLookId) return false; const l = D.looks.byId(D.liveLookId); if (!l) return false; applyLook(l); D.lookSnap = null; refresh(); return true; }); },
    undo() { return vdAction('undo', () => { if (!D.active || !D.last) return false; undo(); return true; }); },
    loadLayout(n) { return vdAction('load-layout', () => !!(D.active && D.looks && D.looks.loadIndex(Number(n) - 1))); },
    sendInput(n) {
      return vdAction('send-input', () => {
        if (!D.active) return false;
        const src = videoSourceList().filter(x => x.enabled !== false)[Number(n) - 1];
        if (!src || VSRC.stateOf(src, videoState.devices) !== 'ready') return false;
        sendToProgram(src.id);
        return true;
      });
    },
    // A detected verse held back by Auto-send off: staged in Preview, never sent.
    // A verse the server held back (Auto-send off). It never replaces something the operator staged by hand:
    // then it waits behind a "Detected" chip beside the Layouts button.
    holdViewer,
    stageDetected: (verse, look) => {
      if (!D.active || !verse) return;
      // Never into Preview by itself: Preview is what the next Send puts on screen, and a Send
      // meant for a camera would take a verse nobody chose along with it. It waits on the
      // Detected chip; one click stages it.
      D.detected = { verse, look: look || null };
      refresh();
    },
  };

  // An output window couldn't show the camera put on air (it wouldn't open, or
  // was unplugged): the tile still says On air, so say what the screen really
  // shows. display_video.js reports it under kairo-video-showing:<output>.
  // Director mode: Record sits with Preview and Output (owner, 2026-10-17), in the
  // Displays header beside Layouts; back in the top bar when Director mode ends. The button
  // is made by its own module on first use, so this runs again on every refresh until it is in.
  function dockTopButtons(on) {
    const btns = [document.getElementById('record-btn')].filter(Boolean);
    if (on && D.active && D.ui.dctl) {
      const before = D.ui.looksBtn || null;   // Record, then Layouts (Fade to black is on the Output's header)
      btns.forEach(b => { if (b.parentNode !== D.ui.dctl) D.ui.dctl.insertBefore(b, before); b.classList.add('vd-docked'); });
      return;
    }
    if (on) return;
    const listen = document.getElementById('listen-btn');
    if (!listen) return;
    btns.forEach(b => { b.classList.remove('vd-docked'); listen.parentNode.insertBefore(b, document.getElementById('stream-btn') || listen); });
  }

  // One warning per camera, however many outputs carry it, and only in Director mode (where
  // cameras go on air); it clears when every output shows it again or Director mode ends.
  const failing = new Map();   // output → its report, while that output can't show its camera
  function drawShowing() {
    const bySource = new Map();
    if (D.active) for (const r of failing.values()) if (!bySource.has(r.want)) bySource.set(r.want, r);
    const name = (id) => { const s = videoSourceList().find(x => x.id === id); return (s && s.name) || 'A camera'; };
    const shown = drawShowing.shown || (drawShowing.shown = new Map());   // key → message on the strip
    for (const key of [...shown.keys()]) if (!bySource.has(key.slice('video-showing-'.length))) { window.kairoProblemCleared?.(key); shown.delete(key); }
    for (const [src, r] of bySource) {
      const key = `video-showing-${src}`;
      const why = r.error === 'disconnected' ? 'It was disconnected.' : VSRC.describeCaptureError({ name: r.error });
      const msg = `${name(src)} isn't on the screen. ${why} The screen shows ${r.showing ? name(r.showing) : 'no camera'}; Kairo keeps trying.`;
      if (shown.get(key) === msg) continue;   // already says so
      shown.set(key, msg);
      window.kairoProblem?.(msg, key);
    }
  }
  window.addEventListener('storage', (e) => {
    if (!e.key || !e.key.startsWith('kairo-video-showing:')) return;
    let r; try { r = JSON.parse(e.newValue || 'null'); } catch { return; }
    if (!r || !r.output) return;
    const was = failing.get(r.output);
    if (r.want && r.error) failing.set(r.output, r); else failing.delete(r.output);
    if (JSON.stringify(was) !== JSON.stringify(failing.get(r.output))) drawShowing();
  });
})();
