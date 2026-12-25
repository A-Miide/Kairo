// "Try it" on the site: say or type a verse and see it come up, the way KAIRO does in a service. Until someone tries it, an
// example plays, without sound. The browser's own speech recognition does the listening; finder.js finds the verse.
(function () {
  const root = document.getElementById('try');
  if (!root) return;
  const $ = (id) => document.getElementById(id);
  const micBtn = $('try-mic'), micLabel = $('try-mic-label'), statusEl = $('try-status'), heardEl = $('try-heard');
  const screen = $('try-screen'), screenText = $('try-screen-text'), screenRef = $('try-screen-ref');
  const maybe = $('try-maybe'), maybeRef = $('try-maybe-ref'), queueEl = $('try-queue'), typed = $('try-typed'), noteEl = $('try-note');

  let loading = null;
  const load = () => (loading ||= fetch('demo/kjv.json').then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then((bible) => window.KairoDemoFinder.createFinder(bible))
    .catch((err) => { loading = null; status('The Bible didn’t load. Check your internet and try again.'); throw err; }));

  // ── Showing it ──
  const el = (tag, className, text) => Object.assign(document.createElement(tag), { className, textContent: text });
  function status(text, on = false) { statusEl.textContent = text; statusEl.classList.toggle('on', on); }

  // The last of what was said, with the words that named the verse marked.
  function hear(text, span = [0, -1]) {
    const ws = text.split(/\s+/).filter(Boolean), start = Math.max(0, ws.length - 28);
    const part = (from, to) => ws.slice(Math.max(from, start), Math.max(to, start)).join(' ');
    const [before, marked, after] = [part(0, span[0]), part(span[0], span[1] + 1), part(span[1] + 1, ws.length)];
    heardEl.replaceChildren(start ? '… ' : '', before, ' ', ...(marked ? [el('mark', '', marked)] : []), ' ', after);
  }

  let queue = [];   // the verses put up, newest first: { ref, lines }
  // `instead`: the verse this one makes clear ("John three…", then "…sixteen"), which leaves the queue.
  function putUp(verse, instead) {
    maybe.hidden = true;
    if (queue[0]?.ref === verse.ref && screenRef.textContent === `${verse.ref} KJV`) return;
    screenText.replaceChildren(...verse.lines.flatMap(({ no, text }) => [...(verse.lines.length > 1 ? [el('sup', '', no)] : []), `${text} `]));
    screenRef.textContent = `${verse.ref} KJV`;
    fit();
    screen.classList.remove('pop'); void screen.offsetWidth; screen.classList.add('pop');
    queue = [verse, ...queue.filter((v) => v.ref !== verse.ref && v.ref !== instead)].slice(0, 2);
    queueEl.replaceChildren(...queue.map((v, i) => {
      const card = el('button', i ? 'try-card' : 'try-card live', '');
      card.type = 'button';
      card.append(el('b', '', v.ref), el('i', '', v.lines.map((l) => l.text).join(' ')));
      card.addEventListener('click', () => { stopExample(); putUp(v); });
      return card;
    }));
  }
  // The theme's own size, larger on a phone, and smaller for a verse too long for it.
  function fit() {
    const box = screenText.parentElement;
    for (let size = screen.clientWidth < 460 ? 4.4 : 3.33; size >= 1.6; size -= 0.15) {
      screenText.style.fontSize = `${size}cqi`;
      if (box.scrollHeight <= box.clientHeight) return;
    }
  }
  window.addEventListener('resize', fit);
  document.fonts?.ready.then(fit);

  let offered = null;
  function offer(verse) { offered = verse; maybeRef.textContent = verse.ref; maybe.hidden = false; }
  $('try-maybe-send').addEventListener('click', () => { stopExample(); putUp(offered); });

  const HOW = { cited: 'Heard the reference', quoted: 'Knew it by its words', alike: 'In their own words, so it asks first' };
  // Finds the newest verse in what was said and puts it up, or offers it when it is only likely: once each, so a verse picked by
  // hand stays up while the talk goes on. `before` is what was found the last time.
  function detect(finder, text, at, before) {
    const hit = finder.find(text, at), likely = hit?.how === 'alike' ? hit : hit?.likely;
    const newest = likely || hit;
    hear(text, newest?.span);
    const verse = (r) => ({ ref: finder.label(r), lines: finder.lines(r) });
    const sure = hit && hit !== likely ? hit : null;
    const start = sure?.span[0], ref = sure && finder.label(sure);
    if (sure && !(ref === before?.ref && start === before.start)) putUp(verse(sure), start === before?.start ? before.ref : undefined);
    if (likely && finder.label(likely) !== before?.likely) offer(verse(likely));
    const old = newest && text.split(/\s+/).length - newest.span[1] > 14;
    return { at: sure, ref, start, likely: likely && finder.label(likely), how: newest && !old ? HOW[newest.how] : '' };
  }

  // ── The example ──
  const EXAMPLE = [
    { said: 'So turn with me to John chapter three, verse sixteen.', span: [5, 9], how: 'cited', ref: 'John 3:16', text: 'For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.' },
    { said: 'Now look at the next verse with me.', span: [4, 5], how: 'cited', ref: 'John 3:17', text: 'For God sent not his Son into the world to condemn the world; but that the world through him might be saved.' },
    { said: 'David said, the Lord is my shepherd, I shall not want.', span: [2, 10], how: 'quoted', ref: 'Psalm 23:1', text: 'The LORD is my shepherd; I shall not want.' },
    { said: 'And God works everything together for good for those who love him.', span: [1, 11], how: 'alike', ref: 'Romans 8:28', text: 'And we know that all things work together for good to them that love God, to them who are the called according to his purpose.' },
  ];
  let example = null, inView = true;
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  async function playExample() {
    const mine = example = {};
    const going = () => example === mine;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    status('Example');
    for (let i = 0; going(); i = (i + 1) % EXAMPLE.length) {
      const { said, span, how, ref, text } = EXAMPLE[i], ws = said.split(' ');
      maybe.hidden = true;
      for (let n = still ? ws.length : 1; n <= ws.length && going(); n++) {
        hear(ws.slice(0, n).join(' '), n > span[1] ? span : undefined);
        if (n === span[1] + 1 || still) {
          const verse = { ref, lines: [{ text }] };
          if (how === 'alike') offer(verse); else putUp(verse);
          status(`Example · ${HOW[how]}`);
        }
        await wait(190);
      }
      if (still) return;
      await wait(3600);
      while (going() && (!inView || document.hidden)) await wait(500);
    }
  }
  function stopExample() {
    if (!example) return;
    example = null;
    status('');
  }
  if ('IntersectionObserver' in window) new IntersectionObserver(([e]) => { inView = e.isIntersecting; }).observe(root);
  playExample();

  // ── Listening ──
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, listening = false;

  function setListening(on, label) {
    listening = on;
    micBtn.classList.toggle('on', on);
    micLabel.textContent = label || (on ? 'Listening. Tap to stop' : 'Tap and say a verse');
    if (on) status('Listening', true); else if (statusEl.classList.contains('on')) status('');
  }

  const PROBLEM = {
    'not-allowed': 'The microphone wasn’t allowed. Allow it in the address bar and tap again, or type instead.',
    'service-not-allowed': 'This browser won’t let the page listen. Try Chrome or Safari, or type instead.',
    'audio-capture': 'No microphone was found. Plug one in and tap again, or type instead.',
    network: 'This browser couldn’t reach its speech service. Try Chrome or Safari, or type instead.',
  };

  // Listening starts the moment the button is tapped: a browser may refuse the microphone to a page that starts it later (after
  // the Bible downloads). The Bible loads alongside, and what was heard meanwhile is looked through once it's in.
  function listen() {
    let said = '', at = null, all = '', finder = null, last = null;
    const look = () => {
      if (!all) return;
      if (!finder) { hear(all); return; }
      last = detect(finder, all, at, last);
      status(last.how || 'Listening', true);
    };
    load().then((f) => { finder = f; look(); }).catch(() => {});
    rec = new Recognition();
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let now = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) said += ` ${e.results[i][0].transcript}`;
        else now += ` ${e.results[i][0].transcript}`;
      }
      all = `${said} ${now}`.trim();
      look();
      if (!now && said.length > 1500) { at = last?.at || at; said = ''; last = null; }   // a long talk goes on from the verse it has reached
    };
    // Anything but a pause ends listening and says why, rather than failing silently.
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      setListening(false, 'Tap to try again');
      heardEl.textContent = PROBLEM[e.error] || `Listening stopped (${e.error}). Tap to try again, or type instead.`;
    };
    // Browsers stop after a pause: carry on while the visitor hasn't stopped it.
    const mine = rec;
    rec.onend = () => { if (listening && rec === mine) try { mine.start(); } catch (_) { setListening(false); } };
    heardEl.textContent = 'Say a verse, or start quoting one…';
    try { rec.start(); setListening(true); } catch (err) {
      setListening(false);
      heardEl.textContent = `Listening couldn’t start (${err.message || err}). Type instead.`;
    }
  }

  if (!Recognition) {
    micBtn.disabled = true;
    micLabel.textContent = 'Speaking needs Chrome, Edge or Safari';
    noteEl.textContent = 'This browser can’t listen. Type instead, as a preacher would say it.';
  }
  micBtn.addEventListener('click', () => {
    if (listening) { setListening(false); rec.stop(); return; }
    stopExample(); typed.value = ''; maybe.hidden = true;
    listen();
  });

  // ── Typing ──
  let typedTimer = null;
  function look(text) {
    stopExample();
    if (listening) { setListening(false); rec.stop(); }
    maybe.hidden = true;
    if (!text.trim()) { heardEl.textContent = 'Type what a preacher would say.'; status(''); return; }
    hear(text);
    load().then((finder) => {
      if (typed.value !== text) return;
      const { how } = detect(finder, text, null);
      status(how || (text.trim().split(/\s+/).length >= 5 ? 'No verse in that yet' : ''));
    }).catch(() => {});
  }
  typed.addEventListener('focus', () => load().catch(() => {}));
  typed.addEventListener('input', () => { clearTimeout(typedTimer); typedTimer = setTimeout(() => look(typed.value), 200); });
  root.querySelectorAll('[data-try]').forEach((chip) => chip.addEventListener('click', () => { typed.value = chip.dataset.try; look(typed.value); }));
})();
