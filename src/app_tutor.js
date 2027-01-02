// KAIRO — the app tutor: what each area of the app is for, outlined one at a time on the real screen. It draws on
// the walkthroughs' ring and card (kairo_tours.js) and offers their "how to" steps (guide_index.js) for each area.
//
// It only explains. While it is up and Kairo is idle, clicks and keys stop at its card, and when it closes the
// operator is back where they were. It saves nothing but its own place (localStorage), so no setting, playlist or
// screen changes. While Kairo is listening or something is on screen it never gets between the operator and the app.
(function (root) {
  'use strict';

  // One area each: what it is called, what it is for, where it is (screen and control), and the "how to" titles of
  // guide_index.js to offer. screen: 'main', a tab ('bible' 'slides' 'songs' 'media' 'timer'), 'looks', 'lights',
  // 'screens' with `view` (the tab there), or a Settings page. sel: a selector, or a list outlined as one box.
  const AREAS = [
    { id: 'listen', name: 'Start Listening', screen: 'bible', sel: '#listen-btn',
      text: 'Press this when the preaching starts. Kairo hears the preacher and puts verses up. Press it again to stop.',
      how: ['start listening', 'pick the microphone'] },
    { id: 'transcript', name: 'Transcript', screen: 'bible', sel: '.ls-transcript-section',
      text: 'The words Kairo is hearing. Look here to check it can hear the preacher. The dot beside the title turns red if something needs you.',
      how: ['see what needs attention', 'clear the transcript'] },
    { id: 'bible', name: 'Bible', screen: 'bible', sel: '.center-stage',
      text: 'Find a verse and put it on screen yourself. Live Queue lists the verses that have gone up, so you can show one again.',
      how: ['search for a verse', 'change the Bible version', 'change the look of Bible verses'] },
    { id: 'matches', name: 'Possible Matches', screen: 'bible', sel: '.rs-candidates',
      text: 'Verses Kairo thinks the preacher may mean. They are not on screen until you pick one.',
      how: [] },
    { id: 'output', name: 'Preview and Clear', screen: 'bible', sel: ['.rs-layer-clear-bar', '.rs-preview-card'],
      text: 'The preview shows what the congregation sees. The Clear buttons take it off, one kind at a time or all at once.',
      how: ['clear everything off the screen', 'see another screen in the preview', 'send an alert to the stage monitor or the audience'] },
    { id: 'playlists', name: 'Playlists', screen: 'bible', sel: ['.ls-playlists-section', '.ls-playlist-section'],
      text: 'One playlist for each service, with its songs, slides and readings in order. Build it before the service.',
      how: ['make a new playlist', 'add a song to the service', 'add a scripture to the service'] },
    { id: 'order', name: 'Order of service', screen: 'bible', sel: '#svp-strip',
      text: 'The parts of the service and how long each runs. During the service it shows what is on now and what is next.',
      how: ['plan the order of service', 'move to the next part of the service'] },
    { id: 'slides', name: 'Slides', screen: 'slides', sel: '.center-stage',
      text: 'The slides of the open playlist. Click a slide to put it on screen. Use it for sermon points and announcements.',
      how: ['add a slide deck', 'make sermon slides from notes', 'edit the words on a slide'] },
    { id: 'songs', name: 'Songs', screen: 'songs', sel: '.center-stage',
      text: 'Your song library. Find the words for worship, or add songs your church sings.',
      how: ['find a song', 'type a new song', 'import songs'] },
    { id: 'media', name: 'Media', screen: 'media', sel: '.center-stage',
      text: 'Your pictures and videos. Use them for backgrounds and announcements.',
      how: ['add videos and pictures to the media library', 'link a folder of media', 'show or hide the media bin'] },
    { id: 'timer', name: 'Timer', screen: 'timer', sel: '.center-stage',
      text: 'Countdowns and clocks for the screens. Use one before the service, or to keep a part to time.',
      how: ['add a countdown timer', 'start a timer'] },
    { id: 'director', name: 'Cameras', screen: 'bible', sel: '#video-director-btn',
      text: 'This button opens the camera screen, to choose which camera is on air. Leave it alone if you have no cameras.',
      how: [] },
    { id: 'themes', name: 'Theme Studio', screen: 'looks', sel: '#looks-preview-stage',
      text: 'How verses, songs and slides look: background, font and colour. Set it up in the week, not during the service.',
      how: ['make a theme', 'save a theme change to the screens', 'import or export a theme'] },
    { id: 'screens', name: 'Room: Screens', screen: 'screens', view: 'Room', sel: '.ss-stage',
      text: 'Every screen in your room. Click one to choose what it shows and how it looks.',
      how: ['set up screens', 'show one picture across several screens'] },
    { id: 'moods', name: 'Room: Moods', screen: 'screens', view: 'Moods', sel: '.mw-prev',
      text: 'The background, colours and lights for each part of the service, such as worship or the sermon.',
      how: ['plan the order of service', 'undo a change to the screens'] },
    { id: 'stage', name: 'Room: Stage setup', screen: 'screens', view: 'Stage setup', sel: '.ss-stage',
      text: 'Where your screens and LED walls stand. Set it once, and again only if the stage changes.',
      how: ['use a split LED wall as one screen', 'set up screens'] },
    { id: 'lights', name: 'Room: Lights', screen: 'lights', sel: '.ls-center',
      text: 'Your stage lights. Make a look for a moment of the service, then press GO to put it up.',
      how: ['add lights', 'control the lights', 'undo a change to the lights'] },
    { id: 'outputs', name: 'Outputs', screen: 'outputs', sel: '#settings-panes',
      text: 'Where the picture goes: projector, TV or live stream. Switch one on before the service.',
      how: ['set up the projector or second screen', 'choose what each screen shows', 'add another output'] },
    { id: 'settings', name: 'Settings', screen: 'help', sel: '#settings-modal .settings-nav',
      text: 'Microphone, languages, shortcuts and more, saved as you change them. Help is here too, and this tutor.',
      how: ['search everything', 'change keyboard shortcuts', 'report a problem'] },
  ];

  // Where the card goes so it does not cover the lit box: right of it, left, below, above, else a narrower card
  // beside it. covers: true only when the box leaves no room at all.
  function besideBox(box, view, card, gap = 14, edge = 8, narrowest = 260) {
    const clamp = (v, max) => Math.min(Math.max(edge, v), Math.max(edge, max));
    const at = (left, top, width = card.width) => ({ left: clamp(left, view.width - width - edge), top: clamp(top, view.height - card.height - edge), width, covers: false });
    const space = { right: view.width - box.right - gap - edge, left: box.left - gap - edge, below: view.height - box.bottom - gap - edge, above: box.top - gap - edge };
    if (space.right >= card.width) return at(box.right + gap, box.top);
    if (space.left >= card.width) return at(box.left - gap - card.width, box.top);
    if (space.below >= card.height) return at(box.left, box.bottom + gap);
    if (space.above >= card.height) return at(box.left, box.top - gap - card.height);
    const side = Math.max(space.right, space.left);
    if (side >= narrowest) return at(space.right >= space.left ? box.right + gap : box.left - gap - side, box.top, side);
    return { ...at(view.width, view.height), covers: true };
  }

  // The saved place: which area, which have been seen, and whether it has been offered.
  function readProgress(raw) {
    let p = null;
    try { p = JSON.parse(raw || '{}'); } catch { p = null; }
    const known = (id) => AREAS.some((a) => a.id === id);
    return { at: known(p?.at) ? p.at : AREAS[0].id, seen: Array.isArray(p?.seen) ? p.seen.filter(known) : [], offered: !!p?.offered };
  }

  const api = { AREAS, besideBox, readProgress };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;

  const KEY = 'kairo-tutor';
  const q = (s) => document.querySelector(s);
  const load = () => { try { return readProgress(localStorage.getItem(KEY)); } catch { return readProgress(''); } };
  const save = (patch) => { try { localStorage.setItem(KEY, JSON.stringify({ ...load(), ...patch })); } catch {} };
  const open = (id) => { const m = q(id); return !!m && !m.classList.contains('hidden'); };
  // Listening, or something on a screen (the Clear buttons light for what is up).
  const busy = () => (typeof isListening !== 'undefined' && isListening) || !!q('.rs-layer-clear-btn.is-on');
  const shown = (e) => !!e && e.getClientRects().length > 0;

  let session = null;   // { tour, mode: 'offer' | 'area' | 'list', before, idle }

  // Several parts outlined as one, in the shape kairo_tours.js asks of a target.
  function union(list) {
    const parts = () => list.map(q).filter(shown);
    if (!parts().length) return null;
    const rect = () => {
      const r = parts().map((e) => e.getBoundingClientRect());
      const left = Math.min(...r.map((x) => x.left)), top = Math.min(...r.map((x) => x.top));
      const right = Math.max(...r.map((x) => x.right)), bottom = Math.max(...r.map((x) => x.bottom));
      return { left, top, right, bottom, width: right - left, height: bottom - top };
    };
    return { getBoundingClientRect: rect, getClientRects: () => (parts().length ? [rect()] : []), contains: () => false };
  }

  // The tab is opened by its own screen's function, not by pressing its button: a press also shows one-time tips
  // and closes the open playlist.
  function showTab(tab) {
    const view = tab === 'slides' ? 'stack' : tab;
    if (typeof currentCenterView === 'undefined' || currentCenterView === view) return;
    const show = { slides: () => openStack(), songs: () => showSongsLibrary(), media: () => showMediaLibrary(), timer: () => showTimerLibrary() }[tab];
    if (show) show(); else showCenterView(view);
  }
  function showView(name) {
    const b = [...document.querySelectorAll('.ss-tabs button')].find((x) => x.textContent.trim() === name);
    if (b && !b.classList.contains('active') && b.getAttribute('aria-selected') !== 'true') b.click();
  }

  function step(a) {
    const s = { sel: Array.isArray(a.sel) ? () => union(a.sel) : a.sel };
    let then = () => {};
    // Lights and Screens are opened from here, quietly: their own openings may scan for lights or write starter looks.
    if (a.screen === 'looks') s.app = a.screen;
    else if (a.screen === 'lights') { s.app = 'main'; then = () => window.KairoLightsStudio?.open({ quiet: true }); }
    else if (['bible', 'slides', 'songs', 'media', 'timer'].includes(a.screen)) { s.app = 'main'; then = () => showTab(a.screen); }
    else if (a.screen === 'screens') { s.app = a.screen; s.quiet = true; then = () => showView(a.view); }
    else s.pane = a.screen;
    // Moods is put away with Screens; its own tabs do that by themselves.
    s.before = () => { if (a.screen !== 'screens') window.KairoMoodWindow?.close(); then(); };
    return s;
  }

  // Where the operator is now, to be put back there.
  function snapshot() {
    return {
      view: typeof currentCenterView !== 'undefined' ? currentCenterView : null,
      pane: open('#settings-modal') ? q('.settings-nav-item.active')?.dataset.pane || '' : null,
      looks: open('#looks-modal'),
      screens: !!window.KairoShow?.isOpen(),
      moods: !!window.KairoMoodWindow?.isOpen(),
      lights: !window.KairoShow?.isOpen() && !!q('.ls-overlay'),
      focus: document.activeElement,
    };
  }
  async function putBack(was) {
    await window.KairoTours.settled();
    if (session) return;   // opened again meanwhile
    if (!was.moods) window.KairoMoodWindow?.close();
    if (!was.screens) window.KairoShow?.close();
    if (!was.lights) window.KairoLightsStudio?.close();
    if (!was.looks && open('#looks-modal')) window.KairoThemeStudio?.close();
    if (was.pane === null && open('#settings-modal')) closeModal();
    if (was.view && currentCenterView !== was.view) showCenterView(was.view);
    if (was.screens && !window.KairoShow?.isOpen()) window.KairoShow?.open({ quiet: true });
    if (was.moods && !window.KairoMoodWindow?.isOpen()) window.KairoShow?.openMoods({});
    if (was.lights && !q('.ls-overlay')) window.KairoLightsStudio?.open({ quiet: true });
    if (was.looks && !open('#looks-modal')) q('#looks-btn')?.click();
    if (was.pane !== null) {
      if (!open('#settings-modal')) q('#settings-btn')?.click();
      q(`.settings-nav-item[data-pane="${was.pane}"]`)?.click();
    }
    if (was.focus?.isConnected && shown(was.focus)) was.focus.focus({ preventScroll: true });
  }

  const card = () => q('.kt-card');
  const make = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const button = (cls, text, act) => {
    const b = make('button', cls, text);
    b.type = 'button';
    b.dataset.kt = act;
    return b;
  };
  function head(label) {
    const top = make('div', 'kt-top');
    const x = button('kt-x', '✕', 'end');
    x.setAttribute('aria-label', 'Close the tutor');
    x.title = 'Close (Esc)';
    top.append(make('span', 'kt-tour', label), x);
    return top;
  }
  function foot(...buttons) {
    const f = make('div', 'kt-foot'), right = make('span', 'kt-btns');
    const [first, ...rest] = buttons;
    right.append(...rest.filter(Boolean));
    f.append(first || make('span'), right);
    return f;
  }

  function render(el, i) {
    const a = session.here ? session.here.areas[i] : AREAS[i];
    el.setAttribute('aria-label', 'App tutor');
    if (session.mode === 'offer') {
      el.replaceChildren(head('App tutor'), make('div', 'kt-title', 'Take a look around?'),
        make('p', 'kt-text', 'A few minutes on what each part of Kairo is for. You can also start it any time from the Kairo logo at the bottom right.'),
        foot(null, button('modal-btn secondary', 'Not now', 'end'), button('modal-btn primary', 'Show me around', 'begin')));
    } else if (session.mode === 'list') {
      const list = make('div', 'kt-areas');
      const seen = new Set(load().seen);
      AREAS.forEach((x, k) => {
        const b = button('kt-area' + (seen.has(x.id) ? ' is-seen' : ''), x.name, 'area');
        b.dataset.area = k;
        if (k === i) b.setAttribute('aria-current', 'true');
        list.append(b);
      });
      el.replaceChildren(head('All areas'), list, foot(null, button('modal-btn primary', 'Back', 'list-close')));
    } else {
      const here = session.here, count = here ? here.areas.length : AREAS.length;
      if (!here) save({ at: a.id, seen: [...new Set([...load().seen, a.id])] });
      const parts = [head(`${here ? here.title : 'App tutor'} · ${i + 1} of ${count}`), make('div', 'kt-title', a.name), make('p', 'kt-text', a.text)];
      if (a.how.length) {
        const how = make('div', 'kt-how');
        how.append(make('span', 'kt-how-label', 'Show me how to'));
        a.how.forEach((title) => {
          const b = button('modal-btn secondary set-btn', title.charAt(0).toUpperCase() + title.slice(1), 'how');
          b.dataset.how = title;
          how.append(b);
        });
        parts.push(how);
      }
      parts.push(foot(here ? null : button('modal-btn secondary', 'All areas', 'list'),
        i > 0 && button('modal-btn secondary', 'Back', 'back'),
        button('modal-btn primary', i === count - 1 ? 'Done' : 'Next', 'next')));
      el.replaceChildren(...parts);
    }
    // Keys start on the way forward.
    requestAnimationFrame(() => (el.querySelector('[aria-current]') || el.querySelector('.modal-btn.primary'))?.focus({ preventScroll: true }));
  }

  function place(target, ring, el, scroll) {
    const view = { width: innerWidth, height: innerHeight };
    el.style.width = '';
    if (!target || session.mode === 'offer') {
      ring.style.display = 'none';
      el.style.left = Math.max(8, (view.width - el.offsetWidth) / 2) + 'px';
      el.style.top = Math.max(8, (view.height - el.offsetHeight) / 2) + 'px';
      return;
    }
    if (scroll) target.scrollIntoView?.({ block: 'nearest', behavior: 'instant' });
    // The ring stays on the screen even round a part that reaches its edge.
    const r = target.getBoundingClientRect(), pad = 4;
    const box = { left: Math.max(2, r.left - pad), top: Math.max(2, r.top - pad), right: Math.min(view.width - 2, r.right + pad), bottom: Math.min(view.height - 2, r.bottom + pad) };
    Object.assign(ring.style, { display: 'block', left: box.left + 'px', top: box.top + 'px', width: box.right - box.left + 'px', height: box.bottom - box.top + 'px' });
    let spot = besideBox(box, view, { width: el.offsetWidth, height: el.offsetHeight });
    if (spot.width < el.offsetWidth) {   // narrower is taller: find its place again
      el.style.width = spot.width + 'px';
      spot = besideBox(box, view, { width: spot.width, height: el.offsetHeight });
    }
    el.style.left = spot.left + 'px';
    el.style.top = spot.top + 'px';
  }

  function click(act, b) {
    const i = window.KairoTours.at();
    if (act === 'next') { if (session.here && i === session.here.areas.length - 1) window.KairoTours.end('done'); else if (!session.here && i === AREAS.length - 1) { window.KairoTours.end('done'); save({ at: AREAS[0].id }); } else window.KairoTours.jump(i + 1); }
    else if (act === 'back') window.KairoTours.jump(i - 1);
    else if (act === 'begin') { session.mode = 'area'; window.KairoTours.walk(areasTour(session), 0); }
    else if (act === 'list' || act === 'list-close') { session.mode = act === 'list' ? 'list' : 'area'; window.KairoTours.jump(i); }
    else if (act === 'area') { session.mode = 'area'; window.KairoTours.jump(Number(b.dataset.area)); }
    else if (act === 'how') {
      const title = 'How to ' + b.dataset.how;
      window.KairoTours.end('how');
      window.KairoGuide.results(title).find((r) => r.title === title)?.run();
    } else window.KairoTours.end('close');
  }

  // Keys and clicks stop at the card while Kairo is idle; Esc always closes.
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); window.KairoTours.end('esc'); return; }
    if (busy()) return;
    const el = card(), buttons = [...el.querySelectorAll('button')], at = buttons.indexOf(document.activeElement);
    e.stopImmediatePropagation();
    const move = (d) => buttons[(at + d + buttons.length) % buttons.length]?.focus();
    if (e.key === 'Tab') { e.preventDefault(); move(e.shiftKey ? (at < 0 ? 0 : -1) : 1); }
    else if ((e.key === 'Enter' || e.key === ' ') && at >= 0) return;   // presses the button
    else if (session.mode === 'area' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); click(e.key === 'ArrowRight' ? 'next' : 'back'); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
    else if (!e.metaKey && !e.ctrlKey) e.preventDefault();
  }
  // Only a person's own presses are held back: the tutor's clicks that open a screen are not.
  function onPointer(e) {
    if (!e.isTrusted || busy() || card().contains(e.target) || e.target.closest?.('.win-btn, [data-tauri-drag-region]')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  const POINTER = ['pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu'];

  function hold(on) {
    const act = on ? 'addEventListener' : 'removeEventListener';
    window[act]('keydown', onKey, true);
    POINTER.forEach((type) => window[act](type, onPointer, true));
  }

  function tour(mine, steps) {
    return {
      title: 'App tutor', steps, render, place, click,
      // Listening starting, or something going on screen, puts the tutor away.
      tick: () => { if (mine.idle && busy()) window.KairoTours.end('busy'); },
      onEnd: (why) => {
        // Walking on from the offer into the areas is the same session.
        if (why === 'replaced' && session === mine && mine.mode === 'area' && mine.offering) { mine.offering = false; return; }
        hold(false);
        session = null;
        // A "how to" goes on from here to its own screen.
        if (why !== 'how' && why !== 'replaced' && !mine.here) putBack(mine.was);
        else if (mine.here && mine.was.focus?.isConnected && shown(mine.was.focus)) mine.was.focus.focus({ preventScroll: true });
      },
    };
  }
  const areasTour = (mine) => tour(mine, AREAS.map(step));

  function begin(mode) {
    if (session || !window.KairoTours) return;
    const at = AREAS.findIndex((a) => a.id === load().at);
    session = { mode, offering: mode === 'offer', idle: !busy(), was: snapshot() };
    hold(true);
    if (mode === 'offer') window.KairoTours.walk(tour(session, [{ sel: () => null }]));
    else window.KairoTours.walk(areasTour(session), Math.max(0, at));
  }

  api.start = () => begin('area');
  // The screen the operator is on, and nothing outside it. No screen is opened or closed.
  api.here = () => {
    if (session || !window.KairoTours) return;
    const P = window.KairoTutorParts, rooms = !!window.KairoShow?.isOpen();
    const screen = P.PARTS[P.screenOf({ director: document.body.classList.contains('video-director'), themes: open('#looks-modal'), moods: !!window.KairoMoodWindow?.isOpen(), screens: rooms, tab: q('.ss-tabs [aria-selected="true"]')?.textContent.trim(), lights: !rooms && !!q('.ls-overlay'), view: typeof currentCenterView !== 'undefined' ? currentCenterView : '' })];
    const areas = screen.parts.map(([name, sel, text]) => ({ name, sel, text, how: [] })).filter((a) => [...document.querySelectorAll(a.sel)].some(shown));
    if (!areas.length) return;
    session = { mode: 'area', idle: !busy(), was: snapshot(), here: { title: screen.title, areas } };
    hold(true);
    window.KairoTours.walk(tour(session, areas.map((a) => ({ sel: () => [...document.querySelectorAll(a.sel)].find(shown) || null }))));
  };
  // Once, at the end of the first-run tour, and never over a service.
  api.offer = () => {
    if (load().offered || busy()) return;
    save({ offered: true });
    begin('offer');
  };
  root.KairoTutor = api;
  document.getElementById('app-tutor-btn')?.addEventListener('click', api.start);
})(typeof window !== 'undefined' ? window : globalThis);
