// KAIRO — the helper: the Kairo logo at the bottom right. Small until it is pressed; then "What do you want to do?", in plain words.
// helper_logic.js reads the request, helper_jobs.js does it, and anything it has not been taught is walked to (guide_index.js).
(function () {
  'use strict';
  const { el } = window.KairoUI;
  const STARTERS = [
    ['Set a mood', 'new mood'], ['Set up my order of service', 'new order of service'], ['Put my sermon on slides', 'make slides from my sermon'], ['Connect a projector', 'connect a projector'],
    ['Change text or colours', edits], ['Change a setting', () => { ui.say('Which setting? Say it like “turn off auto-send” or “set the media volume to 40”.'); box.focus(); }], ['Add a song', null, 'Add the song '], ['Add a verse', null, 'Add '], ['Show me around', () => { show(false); window.KairoTutor.here(); }],
    ['Tour the whole app', () => { show(false); window.KairoTutor.start(); }], ['Step-by-step guides', guides],
  ];
  const EDGE = 12, SIZE = 50;

  const logo = el('button', 'kh-logo'), panel = el('section', 'kh-panel'), log = el('div', 'kh-log');
  const box = el('textarea', 'kh-box'), pick = el('input');
  let fileFor;   // what was asked for when a file was wanted
  let answer = null, next = null, open = null;   // reads an answer to the question just asked; a follow-up to the last job; the card whose buttons can be typed
  logo.id = 'kairo-helper'; logo.type = 'button';
  logo.setAttribute('aria-label', 'Kairo helper'); logo.setAttribute('aria-expanded', 'false'); logo.setAttribute('aria-controls', 'kairo-helper-panel');
  const mark = document.querySelector('.app-logo-icon').cloneNode(true);
  mark.setAttribute('class', 'kh-mark');
  logo.innerHTML = '<svg class="kh-bubble" viewBox="0 0 56 56" aria-hidden="true"><path d="M15 4h26a11 11 0 0 1 11 11v19a11 11 0 0 1-11 11h-3v8l-10-8H15A11 11 0 0 1 4 34V15A11 11 0 0 1 15 4Z"/></svg>';
  logo.append(mark, el('span', 'kh-hint', 'What do you want to do?'));
  panel.id = 'kairo-helper-panel'; panel.hidden = true;
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Kairo helper');
  log.setAttribute('aria-live', 'polite');

  const button = (label, fn, cls = '') => {
    const b = el('button', cls === 'kh-tick' ? 'modal-btn secondary set-btn kh-tick' : `modal-btn ${cls === 'primary' ? 'primary' : 'secondary'} set-btn`, label);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  };
  const row = (...kids) => { const r = el('div', 'kh-row'); r.append(...kids); return r; };
  const go = button('', () => send(), 'primary');
  const put = (node) => { log.append(node); log.scrollTop = log.scrollHeight; return node; };
  const ui = {
    button, row,
    say: (text) => put(el('p', 'kh-say', text)),
    card: (...parts) => { const c = el('div', 'kh-card'); c.append(...parts); open = c; return put(c); },
    tiles,
    walk: (text) => walk(text),
    expect: (fn) => { answer = fn; },       // the next thing typed is read as an answer first
    then: (fn) => { next = fn; },           // later, "make it purple" goes to the job that made it
    // A tall card starts at its top, with the line above it.
    end: () => { if (open) log.scrollTop = Math.min(log.scrollHeight, (open.previousElementSibling || open).offsetTop - 12); },
    working: (text) => { const p = put(el('p', 'kh-note', text)); return () => p.remove(); },
    leave: () => show(false),
    chooseFile: (asked) => { fileFor = asked; pick.click(); },
  };

  function tiles(list) {
    const g = el('div', 'kh-tiles');
    g.append(...list.map((t) => {
      const b = el('button', 'kh-tile'), pic = el('span', 'kh-pic');
      b.type = 'button'; pic.append(t.picture); b.append(pic, el('span', 'kh-tile-name', t.name));
      b.addEventListener('click', t.pick);
      return b;
    }));
    return g;
  }

  function edits() {
    ui.say('What should change?');
    ui.card(row(...[['Text size', 'change the font size'], ['Font', 'change the font'], ['Text colour', 'change the text colour'], ['Gradient', 'make a gradient'], ['Background', 'change the background']].map(([label, does]) => button(label, () => ask(does)))));
  }
  // Things to press for someone who doesn't know what to say; gone once they are saying it.
  function starters() {
    const s = put(row(...STARTERS.map(([label, does, begin]) => button(label, () => {
      if (begin) { box.value = begin; grow(); box.focus(); } else if (typeof does === 'function') does(); else { mine(label); ask(does); }
    }))));
    s.classList.add('kh-starters');
  }
  function guides() {
    ui.say('Which one? Kairo points to each button in turn.');
    ui.card(row(...[['Get started', 'start'], ['Your first service', 'service'], ['Plan the order of service', 'order'], ['Screens and moods', 'screens'], ['Make a theme', 'themes'], ['Lights', 'lights'], ['Start a stream', 'streaming']]
      .map(([label, id]) => button(label, () => { show(false); window.KairoTours.start(id); }))));
  }
  const mine = (text) => { log.querySelectorAll('.kh-starters').forEach((s) => s.remove()); return put(el('p', 'kh-mine', text)); };

  // A typed answer that is one of the buttons on show: "turn it on", "midnight", "the bible verses".
  const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\b(?:it|them|the|please|a|an)\b/g, ' ').replace(/\s+/g, ' ').trim();
  function typedButton(text) {
    const t = plain(text), list = open && open.isConnected ? [...open.querySelectorAll('button')].filter((b) => !b.disabled) : [];
    if (!t) return null;
    const name = (b) => plain((b.querySelector('.kh-tile-name') || b).textContent), exact = list.filter((b) => name(b) === t);
    const near = exact.length ? exact : t.length > 3 ? list.filter((b) => ` ${name(b)} `.includes(` ${t} `)) : [];
    return near.length === 1 ? near[0] : null;
  }
  // One question with things to tick ("Which screens?"): the ones the answer means are ticked and it goes on.
  function typedTicks(text) {
    const rows = open && open.isConnected ? [...open.querySelectorAll('.kh-row')].filter((r) => r.querySelector('.kh-tick')) : [], go = open && open.querySelector('.primary');
    const ticks = rows.length === 1 ? [...rows[0].querySelectorAll('.kh-tick')] : [];
    const picks = ticks.length > 1 && go && window.KairoHelperLogic.picksIn(text, ticks.map((b) => b.textContent));
    if (!picks) return false;
    ticks.forEach((b, i) => { if ((b.getAttribute('aria-pressed') === 'true') !== picks.includes(i)) b.click(); });
    go.click();
    return true;
  }
  // Which button by its place or part of its name: "2", "the second one". True when it was one.
  function typedPlace(text, wasAsked) {
    const list = open && open.isConnected ? [...open.querySelectorAll('button:not(.kh-tick)')].filter((b) => !b.disabled) : [];
    const picks = list.length > 1 && window.KairoHelperLogic.picksIn(text, list.map((b) => (b.querySelector('.kh-tile-name') || b).textContent));
    if (!picks) return false;
    if (picks.length === 1) list[picks[0]].click(); else { answer = wasAsked; ui.say('Only one can go here. Which one?'); }
    return true;
  }
  function ask(text) {
    if (typedTicks(text)) return;
    const wasAsked = answer, follow = next, pressed = typedButton(text);
    answer = null;
    if (UNDO.test(text) && undoLast()) return;
    if (GUIDES.test(text)) { guides(); return; }
    if (pressed) { pressed.click(); return; }
    // A whole new request is that, whatever was being asked: "make a new playlist" is no answer to "Make it?".
    const live = window.KairoHelperLive.reads(text) || window.KairoHelperSlides.reads(text), fresh = live || isRequest(text);
    if (!fresh && wasAsked && wasAsked(text)) return;
    if ((wasAsked || (open && open.isConnected)) && NEVER_MIND.test(text)) { next = null; ui.say('Left as it is.'); return; }
    if (!fresh && typedPlace(text, wasAsked)) return;
    if (!fresh && follow && follow(text)) return;
    next = null; fileFor = undefined;
    if (live && (window.KairoHelperSlides.take(ui, text) || window.KairoHelperLive.take(ui, text))) { window.KairoHelperEdit.forget(); return; }
    if (window.KairoHelperDeeds.take(ui, text) || window.KairoHelperTheme.take(ui, text) || window.KairoHelperEdit.take(ui, text)) return;
    const asked = window.KairoHelperLogic.understand(text, window.KairoHelperJobs.screens());
    if (window.KairoHelperLive.addSongs(ui, text)) return;
    if (!HOW.test(text) && !['mood', 'display'].includes(asked.job) && window.KairoHelperControls.take(ui, text, true)) return;
    const wants = asked.job === 'guide' && !HOW.test(text) && !/\?\s*$/.test(text);
    if (wants && (window.KairoHelperControls.take(ui, text) || carry(text))) return;
    if (wants) {
      window.KairoHelperControls.elsewhere(ui, text).catch((err) => { kairoLogFailure('helper-elsewhere')(err); return false; }).then((done) => {
        if (done) return;
        // Not an answer and not a request: the question stays open.
        if (wasAsked) { answer = wasAsked; ui.say('I didn’t get that. Pick one above, or say it another way.'); return; }
        window.KairoHelperEdit.forget();
        walk(text);
      });
      return;
    }
    window.KairoHelperEdit.forget();
    const job = window.KairoHelperJobs.run[asked.job];
    if (job) Promise.resolve(job(ui, asked)).catch((err) => { kairoLogFailure('helper-job')(err); ui.say('That didn’t work. Try it again.'); });
    else walk(text);
  }
  const GUIDES = /^(?:show me |open |see )?(?:the |all the )?(?:step[- ]by[- ]step )?guides$/i;
  // "Undo": the last thing done here that can still be undone.
  const UNDO = /^\W*(?:undo(?: (?:it|that|this|the last (?:one|thing)))?|put it back|go back to how it was)\W*$/i;
  function undoLast() {
    const b = [...log.querySelectorAll('.kh-card button')].reverse().find((x) => /^(?:Undo|Go back|Turn it off|Turn them off)$/.test(x.textContent) && !x.disabled);
    if (b) b.click();
    return !!b;
  }
  const NEVER_MIND = /^\W*(?:never ?mind|cancel(?: (?:it|that))?|no|nope|no thanks?|no thank you|leave it|forget it|don['’]?t|stop|nothing)\W*$/i;
  // Said in full ("add John 3:16", "make the lyrics red"), so it is not the answer to what was asked; "make it blue" is.
  function isRequest(text) {
    const words = text.trim().replace(/^(?:please|can you|could you)\s+/i, '').split(/\s+/), H = window.KairoHelperLogic;
    if (words.length > 3 && H.deedIn(text)) return true;
    if (words.length < 3 || !/^(?:add|make|change|create|build|delete|remove|rename|import)$/i.test(words[0]) || /^(?:it|them|that|this|those|a|one)$/i.test(words[1]) && words.length < 4) return false;
    if (/^(?:it|them|that|those)$/i.test(words[1])) return false;
    return window.KairoHelperEdit.reads(text) || !['guide', 'none'].includes(H.understand(text, window.KairoHelperJobs.screens()).job);
  }
  const HOW = /^\s*(?:how (?:do|can|would) (?:i|we|you)|how to|show me how to|where (?:do|can) i)\s+/i;
  const same = (title, text) => { const f = (x) => plain(x.replace(/^how to /i, '')).replace(/\b(?:my|our|some)\b/g, '').replace(/\s+/g, ' ').trim(); return f(title) === f(text); };
  // A how-to that can be pressed through, when one answers the request well ahead of the rest.
  function howTo(text) {
    const [first, second] = window.KairoGuide.find(text);
    return first && window.KairoHelperSteps.can(first.steps) && window.KairoHelperSteps.wanted(first.title, text) && (!second || first.score - second.score >= 1 || same(first.title, text)) ? first : null;
  }
  function carry(text) { const t = howTo(text); if (t) window.KairoHelperSteps.start(ui, t.title, t.steps); return !!t; }
  // Not a job: the places that answer it, each walked to, and the job itself when a question is about one ("how do I make a mood").
  function walk(text) {
    const jobs = window.KairoHelperJobs, asked = window.KairoHelperLogic.understand(text.replace(HOW, ''), jobs.screens());
    const wanted = text.replace(HOW, ''), edit = window.KairoHelperEdit.reads(wanted);
    const guide = howTo(wanted);
    const does = !edit && !jobs.run[asked.job] && guide ? [button('Do it for me', () => carry(wanted), 'primary')] : !edit && window.KairoHelperControls.reads(wanted) ? [button('Do it for me', () => window.KairoHelperControls.take(ui, wanted), 'primary')] : edit ? [button('Do it for me', () => window.KairoHelperEdit.take(ui, wanted), 'primary')] : jobs.run[asked.job] ? [button('Do it for me', () => jobs.run[asked.job](ui, asked), 'primary')] : [];
    const places = (window.KairoGuide.results(text) || []).slice(0, 4).map((r) => button(does.length ? `Show me: ${r.title.replace(/^How to /, '')}` : r.title.replace(/^How to (.)/, (_, c) => c.toUpperCase()), () => { if (!HOW.test(text) && carry(r.title)) return; show(false); r.run(); }));
    // One how-to that holds every word asked for: gone to, not offered beside others.
    const [top, second] = window.KairoGuide.find(wanted);
    if (!does.length && top && !HOW.test(text) && window.KairoHelperSteps.wanted(top.title, text) && (!second || top.score - second.score >= 0.8 || same(top.title, text))) { show(false); window.KairoTours.walk(window.KairoGuide.tour(top.title, top.steps)); return; }
    if (!does.length && !places.length) {
      kairoLog('helper-missed', { text: text.slice(0, 200) });   // what to teach it next
      ui.say('I haven’t been taught that yet. Try one of these.');
      starters();
      return;
    }
    ui.say(does.length ? 'I can do it, or show you where it is.' : HOW.test(text) ? 'I can show you.' : places.length === 1 ? 'Is it this?' : 'Which of these?');
    ui.card(row(...does, ...places));
  }
  function send() {
    const text = box.value.trim();
    if (!text) { box.focus(); return; }
    const first = text.split('\n')[0].slice(0, 160);
    mine(first.length < text.length ? `${first}…` : text);   // pasted notes show as their first line
    box.value = ''; grow();
    ask(text);
  }
  const grow = () => { box.style.height = 'auto'; box.style.height = `${Math.min(box.scrollHeight + 2, 160)}px`; go.disabled = !box.value.trim(); panel.classList.toggle('typing', !go.disabled); };
  function take(f, asked) { mine(f.name); window.KairoHelperJobs.file(ui, f, asked); }

  // ── The panel and the logo ──
  function restart() { answer = next = open = null; fileFor = undefined; window.KairoHelperEdit.forget(); log.replaceChildren(); starters(); }
  function show(on) {
    if (on === !panel.hidden) return;
    panel.hidden = !on;
    logo.setAttribute('aria-expanded', String(on));
    if (on) { if (!log.childElementCount) starters(); place(); box.focus({ preventScroll: true }); } else if (panel.contains(document.activeElement)) logo.focus({ preventScroll: true });
  }
  // Where the logo is, from the right and bottom edges; the panel opens beside it, wherever there is room.
  // In Director mode the corner holds live controls, so it sits in Possible Matches there and keeps a place of its own.
  let at = null;
  const directorOn = () => document.body.classList.contains('video-director');
  const directing = () => directorOn() && !window.KairoShow?.isOpen();   // Screens covers the Director's controls
  const placeKey = () => (directing() ? 'helperAtDirector' : 'helperAt');
  function corner() {
    const box = directing() && document.querySelector('.rs-candidates');
    const r = box && box.getBoundingClientRect();
    return r && r.height > SIZE ? { right: innerWidth - r.right + EDGE, bottom: innerHeight - r.bottom + EDGE } : { right: EDGE + 6, bottom: EDGE + 6 };
  }
  function place() {
    const a = at || settings[placeKey()] || corner();
    const right = Math.max(EDGE, Math.min(innerWidth - SIZE - EDGE, a.right)), bottom = Math.max(EDGE, Math.min(innerHeight - SIZE - EDGE, a.bottom));
    logo.style.right = `${right}px`; logo.style.bottom = `${bottom}px`;
    logo.classList.toggle('at-left', right > innerWidth / 2);
    if (panel.hidden) return;
    const w = panel.offsetWidth, above = innerHeight - bottom - SIZE > innerHeight / 2;
    panel.style.right = `${Math.max(EDGE, Math.min(innerWidth - w - EDGE, right))}px`;
    panel.style.bottom = above ? `${bottom + SIZE + 10}px` : 'auto';
    panel.style.top = above ? 'auto' : `${innerHeight - bottom + 10}px`;
    panel.style.maxHeight = `${(above ? innerHeight - bottom - SIZE : bottom) - 10 - EDGE}px`;
  }
  let drag = null;
  logo.addEventListener('pointerdown', (e) => { if (e.button) return; const r = logo.getBoundingClientRect(); drag = { x: e.clientX, y: e.clientY, right: innerWidth - r.right, bottom: innerHeight - r.bottom, moved: false }; logo.setPointerCapture(e.pointerId); });
  logo.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    drag.moved = true;
    at = { right: Math.round(drag.right - dx), bottom: Math.round(drag.bottom - dy) };
    place();
  });
  logo.addEventListener('pointerup', () => { if (drag && drag.moved) { const key = placeKey(); settings[key] = { right: parseInt(logo.style.right, 10), bottom: parseInt(logo.style.bottom, 10) }; saveSettingsPatch({ [key]: settings[key] }); } at = null; setTimeout(() => { drag = null; }); });
  logo.addEventListener('pointercancel', () => { drag = null; at = null; place(); });
  logo.addEventListener('click', () => { if (!(drag && drag.moved)) show(panel.hidden); });

  const head = el('div', 'kh-head'), foot = el('div', 'kh-foot'), field = el('div', 'kh-field'), under = el('div', 'kh-under');
  const attach = button('', () => ui.chooseFile(undefined));
  go.classList.add('kh-go'); go.title = 'Send'; go.setAttribute('aria-label', 'Send'); go.disabled = true;
  go.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg>';
  attach.classList.add('kh-attach'); attach.title = 'Attach a document or picture'; attach.setAttribute('aria-label', 'Attach a document or picture');
  attach.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11.5 12 19.4a5 5 0 0 1-7.1-7.1l8.3-8.2a3.4 3.4 0 0 1 4.8 4.8l-8.2 8.1a1.7 1.7 0 0 1-2.4-2.4l7.4-7.3"/></svg>';
  head.append(el('h2', '', 'What do you want to do?'), button('Start over', restart));
  box.rows = 1; box.placeholder = 'Tell Kairo what to do'; box.setAttribute('aria-label', 'What do you want to do?');
  pick.type = 'file'; pick.hidden = true; pick.accept = '.docx,.doc,.rtf,.pdf,.txt,.md,.pptx,image/*';
  pick.addEventListener('change', () => { const f = pick.files[0]; pick.value = ''; if (f) take(f, fileFor); });
  under.append(attach, go); field.append(box, under); foot.append(field);
  field.addEventListener('click', (e) => { if (!e.target.closest('button')) box.focus(); });
  panel.append(head, log, foot, pick);
  box.addEventListener('input', grow);
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  // Also when a press in it left the cursor nowhere.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || panel.hidden || !(panel.contains(e.target) || e.target === document.body)) return;
    e.stopPropagation(); show(false);
  }, true);
  // A picture copied from somewhere (a screenshot, a photo in a message) is pasted like words.
  box.addEventListener('paste', (e) => { const f = [...(e.clipboardData ? e.clipboardData.files : [])][0]; if (f) { e.preventDefault(); take(f, fileFor); } });
  panel.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); });
  panel.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) take(f); });
  document.body.append(panel, logo);
  window.addEventListener('resize', place);
  onSettingsChange((d) => { if (!drag && (d.reason === 'loaded' || d.keys.some((k) => k === 'helperAt' || k === 'helperAtDirector'))) place(); });
  place();
  const moved = new MutationObserver(place);
  [document.body, document.getElementById('show-btn')].forEach((n) => n && moved.observe(n, { attributes: true, attributeFilter: ['class'] }));   // Director mode, and Screens opened or closed over it
  const beside = document.querySelector('.rs-candidates');
  if (beside) new ResizeObserver(() => { if (directorOn()) place(); }).observe(beside);
  // A verse to decide on comes first: while listening, the panel gets out of its way. What was typed stays.
  const matches = document.getElementById('queue-list');
  if (matches) new MutationObserver((list) => { if (isListening && !panel.hidden && list.some((m) => [...m.addedNodes].some((n) => n.nodeType === 1 && n.matches('.cand-card, .locked-verse-card')))) show(false); }).observe(matches, { childList: true });

  window.KairoHelper = { talk: (fn) => { show(true); fn(ui); }, open: () => show(true), close: () => show(false) };
})();
