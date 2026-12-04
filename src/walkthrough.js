// KAIRO — guided walkthroughs, started from Settings → Help ("Show me").
//
// Each walkthrough opens the real screen and rings one real control at a time, with a short card beside it (Back,
// Next, Close; arrow keys and Escape work too). Nothing is clicked for the operator. A step whose control is not
// on screen (no lights yet, say) shows its card in the middle, so a walkthrough never stops half way.
// `place` and the step lists have no page in them, so they are tested in Node (walkthrough.test.js).

(function (root) {
  'use strict';

  const GAP = 14, EDGE = 12;
  // Where the card goes for a ringed box: right of it, else left, below, above, else over it; always inside the window.
  function place(r, card, view) {
    const fits = { right: r.right + GAP + card.w <= view.w - EDGE, left: r.left - GAP - card.w >= EDGE, below: r.bottom + GAP + card.h <= view.h - EDGE, above: r.top - GAP - card.h >= EDGE };
    const clampX = (x) => Math.max(EDGE, Math.min(view.w - card.w - EDGE, x));
    const clampY = (y) => Math.max(EDGE, Math.min(view.h - card.h - EDGE, y));
    const midY = clampY(r.top + r.height / 2 - card.h / 2), midX = clampX(r.left + r.width / 2 - card.w / 2);
    if (fits.right) return { x: r.right + GAP, y: midY, side: 'right' };
    if (fits.left) return { x: r.left - GAP - card.w, y: midY, side: 'left' };
    if (fits.below) return { x: midX, y: r.bottom + GAP, side: 'below' };
    if (fits.above) return { x: midX, y: r.top - GAP - card.h, side: 'above' };
    return { x: clampX(r.right - card.w - EDGE), y: clampY(r.bottom - card.h - EDGE), side: 'over' };
  }

  // The first element matching `sel` whose text starts with `text` (case ignored).
  const byText = (sel, text) => () => [...document.querySelectorAll(sel)].find(e => e.textContent.trim().toLowerCase().startsWith(text.toLowerCase())) || null;
  const q = (sel) => () => document.querySelector(sel);
  const headOf = (title) => () => { const t = byText('.ls-overlay .ls-title', title)(); return t ? t.closest('.ls-head') : null; };

  const openRoom = (which) => () => {
    const show = root.KairoShow, lights = root.KairoLightsStudio;
    if (which === 'screens') { if (lights && document.querySelector('.ls-overlay') && !(show && show.isOpen())) lights.close(); if (show && !show.isOpen()) show.open(); }
    else { if (show && show.isOpen()) show.close(); if (lights && !document.querySelector('.ls-overlay')) lights.open(); }
  };
  // The Linked PCs panel, once it has drawn its sections (it loads its state first).
  const linkPanel = () => { const r = document.getElementById('link-root'); return r && r.querySelector('.settings-section') ? r : null; };
  const openLinked = () => {
    const m = document.getElementById('settings-modal');
    if (m) m.classList.remove('hidden');
    if (typeof root.showSettingsPane === 'function') root.showSettingsPane('linked');
    if (root.KairoLink) root.KairoLink.open();
  };

  const TOURS = {
    screens: {
      name: 'Screens',
      steps: [
        { before: openRoom('screens'), at: q('.ls-overlay .ls-col'), title: 'Your screens', text: 'Every screen in the room, by kind. A dot means it is on air. Add a screen for a projector, TV, LED wall or video feed.' },
        { at: headOf('Canvases'), title: 'Canvases', text: 'One picture across several screens. Join puts them side by side at their real sizes, so none is squashed.' },
        { at: q('.ss-stage'), title: 'The stage', text: 'Every screen to scale, as the room sees it. Click one to set it up.' },
        { at: q('.ss-bar'), title: 'On air and Preview', text: 'On air shows what is up now. Preview shows the picked cue. Send to screens puts it up.' },
        { at: q('.ss-cues'), title: 'Cues', text: 'A cue changes screens, lights, MIDI and sound in one go. Click to preview, double-click to send.' },
        { at: q('.ls-overlay .ls-props'), title: 'Settings for what you picked', text: 'A screen: its kind, canvas, shape and where it goes. A canvas: size, overlap and what it plays. A cue: what it changes and when it comes up.' },
        { at: q('.ss-stage'), title: 'Projectors and LED walls', text: 'Overlapping projectors: put them on one canvas and set Overlap. An odd-shaped wall: pick a mask picture under Shape.' },
      ],
    },
    lights: {
      name: 'Lights',
      steps: [
        { before: openRoom('lights'), at: q('.ls-overlay .ls-col'), title: 'Looks', text: 'A look is how the lights are set for a moment. Make one with New look, or start from the usual ones.' },
        { at: q('.ls-stage-wrap'), title: 'Your lights', text: 'Click a light to pick it. Drag a box to pick several, or click a group name.' },
        { at: q('.ls-overlay .ls-props'), title: 'Colour and level', text: 'Set the picked lights here. Movement and chases are under the look’s effect.' },
        { at: () => { const s = document.querySelector('.ls-grid-wrap .ls-seg'); return s ? s.closest('.ls-head') || s : null; }, title: 'Buttons, cue list, triggers', text: 'Fire looks by hand, step through them in order, or tie them to the order of service.' },
        { at: q('.ls-livebar'), title: 'Going live', text: 'GO puts the picked look up. Blackout and the master fader are here too.' },
        { at: byText('.ls-overlay button', 'Add lights'), title: 'Adding lights', text: 'Finds lights on the network or a USB adapter, or add them by hand.' },
      ],
    },
    linked: {
      name: 'Linked PCs',
      steps: [
        { before: openLinked, at: linkPanel, title: 'Linked PCs', text: 'One PC, the director, runs the service. Other PCs prepare the order of service, lights and setlists. Nothing a worker does goes on screen.' },
        { at: () => byText('#link-root button', 'Make this PC the director')() || byText('#link-root button', 'Show pairing code')(), title: 'On the director', text: 'Make it the director, then show the pairing code.' },
        { at: () => { const t = byText('#link-root .settings-section *', 'Join a director')(); return (t && t.closest('.settings-section')) || linkPanel(); }, title: 'On each worker', text: 'Pick the director from the list (or type its address) and enter its code.' },
        { at: linkPanel, title: 'What syncs', text: 'Nothing, until you allow it: Send on the worker and Accept on the director, for each area.' },
      ],
    },
  };

  // ── The page part ──
  let cur = null;   // { tour, i, layer, ring, card, onKey, onSize }
  function stop() {
    if (!cur) return;
    document.removeEventListener('keydown', cur.onKey, true);
    root.removeEventListener('resize', cur.onSize);
    cur.layer.remove();
    cur = null;
  }
  function draw() {
    const { tour, i, ring, card } = cur;
    const step = tour.steps[i];
    card.querySelector('.wt-count').textContent = `${i + 1} of ${tour.steps.length}`;
    card.querySelector('.wt-title').textContent = step.title;
    card.querySelector('.wt-text').textContent = step.text;
    card.querySelector('.wt-back').disabled = i === 0;
    card.querySelector('.wt-next').textContent = i === tour.steps.length - 1 ? 'Done' : 'Next';
    const target = step.at ? step.at() : null;
    const view = { w: root.innerWidth, h: root.innerHeight };
    const size = { w: card.offsetWidth, h: card.offsetHeight };
    if (target) {
      target.scrollIntoView({ block: 'nearest' });
      const b = target.getBoundingClientRect();
      const r = { left: b.left - 6, top: b.top - 6, right: b.right + 6, bottom: b.bottom + 6, width: b.width + 12, height: b.height + 12 };
      Object.assign(ring.style, { display: '', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      const p = place(r, size, view);
      Object.assign(card.style, { left: `${p.x}px`, top: `${p.y}px` });
      cur.layer.classList.remove('wt-plain');
    } else {
      ring.style.display = 'none';
      Object.assign(card.style, { left: `${(view.w - size.w) / 2}px`, top: `${(view.h - size.h) / 2}px` });
      cur.layer.classList.add('wt-plain');
    }
    card.querySelector('.wt-next').focus({ preventScroll: true });
  }
  async function go(i) {
    if (!cur) return;
    if (i < 0) return;
    if (i >= cur.tour.steps.length) return stop();
    cur.i = i;
    const step = cur.tour.steps[i];
    if (step.before) { try { step.before(); } catch (err) { console.warn('[Walkthrough] could not open:', err.message); } }
    // The screen it opened may draw a moment later (it loads first): wait up to 1.5 s for the control.
    const until = Date.now() + 1500;
    do { await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }
    while (cur && cur.i === i && step.at && !step.at() && Date.now() < until);
    if (cur && cur.i === i) draw();
  }
  function start(id) {
    const tour = TOURS[id];
    if (!tour) return false;
    stop();
    const layer = document.createElement('div');
    layer.className = 'wt-layer';
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-label', `${tour.name} walkthrough`);
    const ring = document.createElement('div'); ring.className = 'wt-ring';
    const card = document.createElement('div'); card.className = 'wt-card';
    card.innerHTML = '<div class="wt-count"></div><div class="wt-title"></div><p class="wt-text"></p>'
      + '<div class="wt-foot"><button type="button" class="wt-close">Close</button><button type="button" class="modal-btn secondary wt-back">Back</button><button type="button" class="modal-btn primary wt-next">Next</button></div>';
    layer.append(ring, card);
    document.body.appendChild(layer);
    card.querySelector('.wt-close').addEventListener('click', stop);
    card.querySelector('.wt-back').addEventListener('click', () => go(cur.i - 1));
    card.querySelector('.wt-next').addEventListener('click', () => go(cur.i + 1));
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stop(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); go(cur.i + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); go(cur.i - 1); }
    };
    const onSize = () => { if (cur) draw(); };
    document.addEventListener('keydown', onKey, true);
    root.addEventListener('resize', onSize);
    cur = { tour, i: 0, layer, ring, card, onKey, onSize };
    go(0);
    return true;
  }

  const api = { place, TOURS, start, stop };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoWalkthrough = api;
})(typeof window !== 'undefined' ? window : globalThis);
