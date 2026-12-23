// KAIRO — the helper: the Kairo logo at the bottom right. Small until it is pressed; then "What do you want to do?", in plain words.
// helper_logic.js reads the request, helper_jobs.js does it, and anything it has not been taught is walked to (guide_index.js).
(function () {
  'use strict';
  const { el } = window.KairoUI;
  const STARTERS = [
    ['Set a mood', 'new mood'], ['Put my sermon on slides', 'make slides from my sermon'], ['Connect a projector', 'connect a projector'],
    ['Add a song', null, 'Add the song '], ['Add a verse', null, 'Add '], ['Show me around', () => { show(false); window.KairoTutor.start(); }],
    ['Step-by-step guides', guides],
  ];
  const EDGE = 12, SIZE = 32;

  const logo = el('button', 'kh-logo'), panel = el('section', 'kh-panel'), log = el('div', 'kh-log');
  const box = el('textarea', 'setting-input kh-box'), pick = el('input');
  let fileFor;   // what was asked for when a file was wanted
  logo.id = 'kairo-helper'; logo.type = 'button'; logo.title = 'What do you want to do?';
  logo.setAttribute('aria-label', 'Kairo helper'); logo.setAttribute('aria-expanded', 'false'); logo.setAttribute('aria-controls', 'kairo-helper-panel');
  const mark = document.querySelector('.app-logo-icon').cloneNode(true);
  mark.removeAttribute('class');
  logo.append(mark);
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
  const put = (node) => { log.append(node); log.scrollTop = log.scrollHeight; return node; };
  const ui = {
    button, row,
    say: (text) => put(el('p', 'kh-say', text)),
    card: (...parts) => { const c = el('div', 'kh-card'); c.append(...parts); return put(c); },
    working: (text) => { const p = put(el('p', 'kh-note', text)); return () => p.remove(); },
    leave: () => show(false),
    chooseFile: (asked) => { fileFor = asked; pick.click(); },
  };

  function starters() {
    put(row(...STARTERS.map(([label, does, begin]) => button(label, () => {
      if (begin) { box.value = begin; grow(); box.focus(); } else if (typeof does === 'function') does(); else { mine(label); ask(does); }
    }))));
  }
  function guides() {
    ui.say('Which one? Kairo points to each button in turn.');
    ui.card(row(...[['Get started', 'start'], ['Your first service', 'service'], ['Plan the order of service', 'order'], ['Screens and moods', 'screens'], ['Make a theme', 'themes'], ['Lights', 'lights'], ['Start a stream', 'streaming']]
      .map(([label, id]) => button(label, () => { show(false); window.KairoTours.start(id); }))));
  }
  const mine = (text) => put(el('p', 'kh-mine', text));

  function ask(text) {
    const asked = window.KairoHelperLogic.understand(text, window.KairoHelperJobs.screens());
    const job = window.KairoHelperJobs.run[asked.job];
    if (job) Promise.resolve(job(ui, asked)).catch((err) => { kairoLogFailure('helper-job')(err); ui.say('That didn’t work. Try it again.'); });
    else walk(text);
  }
  // Not a job: the places that answer it, each walked to, and the job itself when a question is about one ("how do I make a mood").
  function walk(text) {
    const jobs = window.KairoHelperJobs, asked = window.KairoHelperLogic.understand(text.replace(/^\s*(?:how (?:do|can|would) (?:i|we|you)|how to|show me how to|where (?:do|can) i)\s+/i, ''), jobs.screens());
    const does = jobs.run[asked.job] ? [button('Do it for me', () => jobs.run[asked.job](ui, asked), 'primary')] : [];
    const places = (window.KairoGuide.results(text) || []).slice(0, 4).map((r) => button(does.length ? `Show me: ${r.title.replace(/^How to /, '')}` : r.title.replace(/^How to (.)/, (_, c) => c.toUpperCase()), () => { show(false); r.run(); }));
    if (!does.length && !places.length) {
      kairoLog('helper-missed', { text: text.slice(0, 200) });   // what to teach it next
      ui.say('I haven’t been taught that yet. I can do these:');
      starters();
      return;
    }
    ui.say(does.length ? 'I can do it, or show you where it is.' : places.length === 1 ? 'I can show you where that is.' : 'Which of these? I’ll show you where it is.');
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
  const grow = () => { box.style.height = 'auto'; box.style.height = `${Math.min(box.scrollHeight + 2, 96)}px`; };
  function take(f, asked) { mine(f.name); window.KairoHelperJobs.file(ui, f, asked); }

  // ── The panel and the logo ──
  function restart() { log.replaceChildren(); starters(); }
  function show(on) {
    if (on === !panel.hidden) return;
    panel.hidden = !on;
    logo.setAttribute('aria-expanded', String(on));
    if (on) { if (!log.childElementCount) starters(); place(); box.focus({ preventScroll: true }); } else if (panel.contains(document.activeElement)) logo.focus({ preventScroll: true });
  }
  // Where the logo is, from the right and bottom edges; the panel opens beside it, wherever there is room.
  let at = null;
  function place() {
    const a = at || settings.helperAt || { right: EDGE + 6, bottom: EDGE + 6 };
    const right = Math.max(EDGE, Math.min(innerWidth - SIZE - EDGE, a.right)), bottom = Math.max(EDGE, Math.min(innerHeight - SIZE - EDGE, a.bottom));
    logo.style.right = `${right}px`; logo.style.bottom = `${bottom}px`;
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
  logo.addEventListener('pointerup', () => { if (drag && drag.moved) { settings.helperAt = { right: parseInt(logo.style.right, 10), bottom: parseInt(logo.style.bottom, 10) }; saveSettingsPatch({ helperAt: settings.helperAt }); } at = null; setTimeout(() => { drag = null; }); });
  logo.addEventListener('pointercancel', () => { drag = null; at = null; place(); });
  logo.addEventListener('click', () => { if (!(drag && drag.moved)) show(panel.hidden); });

  const head = el('div', 'kh-head'), foot = el('div', 'kh-foot');
  const attach = button('', () => ui.chooseFile(undefined)), go = button('Go', send, 'primary');
  attach.classList.add('kh-attach'); attach.title = 'Attach a document'; attach.setAttribute('aria-label', 'Attach a document');
  attach.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11.5 12 19.4a5 5 0 0 1-7.1-7.1l8.3-8.2a3.4 3.4 0 0 1 4.8 4.8l-8.2 8.1a1.7 1.7 0 0 1-2.4-2.4l7.4-7.3"/></svg>';
  head.append(el('h2', '', 'What do you want to do?'), button('Start over', restart));
  box.rows = 1; box.placeholder = 'Blue mood for the projector'; box.setAttribute('aria-label', 'What do you want to do?');
  pick.type = 'file'; pick.hidden = true; pick.accept = '.docx,.pdf,.txt,.md,.pptx';
  pick.addEventListener('change', () => { const f = pick.files[0]; pick.value = ''; if (f) take(f, fileFor); });
  foot.append(attach, box, go);
  panel.append(head, log, foot, pick);
  box.addEventListener('input', grow);
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); show(false); } });
  panel.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); });
  panel.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f) take(f); });
  document.body.append(panel, logo);
  window.addEventListener('resize', place);
  onSettingsChange((d) => { if (!drag && (d.reason === 'loaded' || d.keys.includes('helperAt'))) place(); });
  place();
  // A verse to decide on comes first: while listening, the panel gets out of its way. What was typed stays.
  const matches = document.getElementById('queue-list');
  if (matches) new MutationObserver((list) => { if (isListening && !panel.hidden && list.some((m) => [...m.addedNodes].some((n) => n.nodeType === 1 && n.matches('.cand-card, .locked-verse-card')))) show(false); }).observe(matches, { childList: true });

  window.KairoHelper = { open: () => show(true), close: () => show(false) };
})();
