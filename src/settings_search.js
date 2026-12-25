// KAIRO — search inside Settings, by what a person means as well as what a setting is called.
//
// "mic not working", "make the text bigger" or "second screen" lead to Audio, Theme and Outputs even though none of
// those words is in the setting's name. Every setting's name and hint is indexed from the page itself, so a new setting
// is searchable the day it is added. A short list of everyday phrasings (INTENTS) stands in for a language model: it is
// instant, works offline and costs no memory, which matters on a church PC.
//
// Pick a result and Settings opens that page, scrolls to the setting and rings it. Nothing is changed by searching.
(function (root) {
  'use strict';

  const STOP = new Set(['a', 'an', 'and', 'are', 'be', 'can', 'do', 'does', 'for', 'how', 'i', 'if', 'in', 'is', 'it',
    'make', 'me', 'my', 'of', 'on', 'or', 'set', 'the', 'to', 'up', 'what', 'when', 'where', 'why', 'with', 'you', 'your',
    'which', 'there', 'not', 'no', 'working', 'work', 'works', 'wont', 'cant', 'dont', 'need', 'want', 'like', 'get', 'use', 'this', 'that',
    'change', 'switch', 'turn', 'enable', 'disable', 'choose', 'pick', 'select', 'find', 'open', 'go', 'see', 'look',
    'too', 'so', 'very', 'much', 'app', 'kairo', 'am', 'was', 'can', 'could', 'would', 'should', 'off', 'from', 'at', 'out', 'put', 'add', 'one', 'some']);

  // Everyday phrasings. Each line is one idea: asking for any of these words also looks for all of them.
  const INTENTS = [
    ['microphone mic input audio sound hear listening device interface usb mixer line gain volume level'],
    ['speaker output playback monitor headphones'],
    ['text font size bigger larger smaller type typeface letters readable'],
    ['colour color theme dark light background look style appearance'],
    ['screen display projector monitor second hdmi tv wall output window fullscreen'],
    ['stream streaming obs live broadcast youtube facebook vmix'],
    ['language languages english yoruba igbo hausa swahili french spanish portuguese translate multilingual'],
    ['model models download offline engine speech recognition transcription transcribe nemotron'],
    ['bible translation version kjv niv esv nkjv nlt verse scripture passage'],
    ['song songs lyrics hymn worship library playlist'],
    ['guide track tracks multitrack stems click cue count band section chorus verse bridge'],
    ['midi marker markers band cue cues learn note notes keyboard controller pad clock tempo bpm out send cue start tracks program change'],
    ['slide slides deck presentation powerpoint import'],
    ['shortcut shortcuts keyboard hotkey key keys binding'],
    ['update updates upgrade version release latest new newer'],
    ['privacy data analytics telemetry usage share tracking'],
    ['licence license key activate activation account plan trial'],
    ['timer timers countdown clock stopwatch'],
    ['overlay overlays lower third banner logo watermark'],
    ['automatic auto follow send show detect detection suggest suggestions'],
    ['delay lag slow fast speed late early'],
    ['reset restore default defaults clear erase wipe'],
    ['backup export save import restore transfer move'],
    ['network port address remote osc midi companion stream deck integration'],
    ['link linked pair pairing director worker computers pcs network share setup second computer lights order of service'],
    ['noise silence quiet loud music singing sing choir'],
    ['pastor preacher speaker minister pulpit person talking speaks hear listen listening'],
    ['phone tablet ipad remote control controller web browser osc'],
    ['ccli licence license number church copyright reporting report'],
    ['quiet low soft volume loud gain level boost amplify'],
    ['auto automatically automatic sending send deploy follow'],
  ].map((g) => g[0].split(/\s+/));

  // Words people use for a whole page, so a page can be found by its topic alone.
  const PAGE_WORDS = {
    audio: 'microphone input sound listening speech recognition engine model',
    bible: 'bible translation verse scripture',
    language: 'language languages translate',
    outputs: 'screen display projector output window monitor tv led wall ndi syphon spout decklink obs',
    streaming: 'stream streaming obs live',
    integrations: 'integration connect cloud folder mcp',
    songs: 'song songs lyrics ccli licence license report',
    macros: 'macro macros automation',
    lighting: 'lighting lights dmx art-net sacn scene fixture',
    linked: 'linked link pc computer network director worker pair pairing code share setup order of service',
    overlays: 'overlay overlays lower third',
    shortcuts: 'shortcut keyboard hotkey',
    downloads: 'download downloads model models',
    help: 'help guide how',
    about: 'about version update updates newer release licence credits copyright',
  };

  const stem = (w) => w.replace(/(ing|ed|es|s)$/i, (m, s, i) => (i >= 3 ? '' : m));
  function words(text) {
    return String(text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  }
  function terms(query) {
    const all = words(query);
    const kept = all.filter((w) => !STOP.has(w));
    return (kept.length ? kept : all).map(stem);
  }
  // The query's words with everything an everyday phrasing links them to.
  function expand(term) {
    const out = new Set([term]);
    for (const g of INTENTS) if (g.some((w) => stem(w) === term || (term.length > 3 && stem(w).startsWith(term)))) g.forEach((w) => out.add(stem(w)));
    return out;
  }

  // Scores one setting: a hit in its name counts most, then its section, its hint, and last its page. Each word of
  // the query counts by how informative it is (a word found in half of all settings says little), and a setting
  // must account for at least half of the query's weight, so a whole sentence only has to match its meaningful words.
  function score(entry, qTerms, qExpanded, weights) {
    const name = words(entry.name).map(stem), section = words(entry.section).map(stem), hint = words(entry.hint).map(stem);
    const page = words(entry.pageName + ' ' + (PAGE_WORDS[entry.page] || '')).map(stem);
    let total = 0, matched = 0, all = 0;
    for (let i = 0; i < qTerms.length; i++) {
      const direct = qTerms[i], linked = qExpanded[i], wt = weights[i];
      all += wt;
      const find = (list, pts) => {
        let best = 0;
        for (const w of list) {
          if (w === direct) best = Math.max(best, pts);
          else if (direct.length > 2 && (w.startsWith(direct) || (w.length > 3 && direct.startsWith(w)))) best = Math.max(best, pts * 0.8);
          else if (linked.has(w)) best = Math.max(best, pts * 0.45);
        }
        return best;
      };
      const got = Math.max(find(name, 6), find(section, 3.5), find(hint, 2), find(page, entry.isPage ? 5 : 1.5));
      if (got) { total += got * wt; matched += wt; }
    }
    if (!matched || matched / all < 0.5) return 0;
    // A name that contains the whole phrase is the setting someone is looking for.
    if (qTerms.length > 1 && words(entry.name).join(' ').includes(words(qTerms.join(' ')).join(' '))) total += 3;
    return total / all;
  }

  function rank(entries, query, limit = 8) {
    const qTerms = terms(query);
    if (!qTerms.length) return [];
    // A word that appears nowhere (not in any setting, not in any phrasing) is filler such as "working" or "not":
    // it is left out. A query of only such words finds nothing.
    const docs = entries.map((e) => new Set(words(`${e.name} ${e.hint} ${e.section} ${e.pageName} ${PAGE_WORDS[e.page] || ''}`).map(stem)));
    const df = (t) => docs.reduce((n, d) => n + ([...d].some((w) => w === t || (t.length > 2 && w.startsWith(t))) ? 1 : 0), 0);
    const known = qTerms.filter((t) => expand(t).size > 1 || df(t) > 0);
    if (!known.length) return [];
    const qExpanded = known.map(expand);
    // A word no setting contains (only a phrasing links it) weighs little: it can help a match but not block one.
    const weights = known.map((t) => { const d = df(t); return d === 0 ? 0.6 : Math.min(4, Math.max(0.5, 1 + Math.log(entries.length / (1 + d)))); });
    const scored = entries
      .map((e) => ({ e, s: score(e, known, qExpanded, weights) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || a.e.name.length - b.e.name.length);
    // Only what is close to the best match is shown: a long tail of loosely related settings is noise, and a lone
    // hit in a hint or a faint link is not enough to show anything.
    const best = scored.length ? scored[0].s : 0;
    return best < 1.8 ? [] : scored.filter((x) => x.s >= best * 0.55).slice(0, limit).map((x) => x.e);
  }

  const api = { rank, terms, expand, PAGE_WORDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KairoSettingsSearch = api;
  if (typeof document === 'undefined') return;

  // ── The page: collects the settings, shows the box and the results ──────────
  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

  function collect() {
    const entries = [];
    const seen = new Set();
    document.querySelectorAll('#settings-panes .settings-pane').forEach((pane) => {
      const page = pane.dataset.pane;
      const navBtn = document.querySelector(`#settings-nav .settings-nav-item[data-pane="${page}"] span`);
      const pageName = clean(navBtn && navBtn.textContent) || page;
      const add = (el, name, hint, section) => {
        name = clean(name);
        if (!name || name.length > 90) return;
        const key = page + '|' + name;
        if (seen.has(key)) return;
        seen.add(key);
        entries.push({ page, pageName, name, hint: clean(hint).slice(0, 220), section: clean(section), el });
      };
      const sectionOf = (el) => clean(el.closest('.settings-section')?.querySelector('.settings-section-label')?.textContent);
      pane.querySelectorAll('.setting-group').forEach((g) => {
        const label = g.querySelector('.setting-label');
        const hint = g.querySelector('.setting-hint');
        add(g, label && label.textContent, hint && hint.textContent, sectionOf(g));
      });
      pane.querySelectorAll('.set-row').forEach((r) => {
        const t = r.querySelector('.set-row-title');
        const sub = r.querySelector('.set-row-text span:not(.set-row-title), .set-row-sub, small');
        add(r, t && t.textContent, sub && sub.textContent, sectionOf(r));
      });
      // Anything else that names a control: other labels, small headings and buttons (panes drawn by script have little else).
      pane.querySelectorAll('label, h3, h4, .section-title').forEach((el) => {
        if (el.closest('.setting-group, .set-row')) return;
        add(el, el.textContent, '', sectionOf(el));
      });
      // The page itself, so a topic alone ("screens", "shortcuts") lands on it.
      if (!seen.has(page + '|' + pageName)) { seen.add(page + '|' + pageName); entries.push({ page, pageName, name: pageName, hint: '', section: '', el: null, isPage: true }); }
      pane.querySelectorAll('.settings-section').forEach((s) => {
        const l = s.querySelector('.settings-section-label');
        if (l) add(s, l.textContent, s.querySelector('.setting-hint, p')?.textContent, '');
      });
    });
    return entries;
  }

  function open(entry) {
    if (typeof showSettingsPane === 'function') showSettingsPane(entry.page);
    const el = entry.el && entry.el.isConnected ? entry.el : null;
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('set-found');
    void el.offsetWidth;
    el.classList.add('set-found');
    setTimeout(() => el.classList.remove('set-found'), 2400);
  }

  function init() {
    const header = document.querySelector('#settings-modal .modal-header');
    if (!header || document.getElementById('settings-search')) return;
    const wrap = document.createElement('div');
    wrap.className = 'settings-search';
    wrap.innerHTML = '<input id="settings-search" type="search" placeholder="Search settings" autocomplete="off" spellcheck="false" aria-label="Search settings" aria-controls="settings-search-results">' +
      '<div id="settings-search-results" class="settings-search-results" role="listbox" hidden></div>';
    header.insertBefore(wrap, header.querySelector('.modal-close-btn'));
    const input = wrap.querySelector('input');
    const list = wrap.querySelector('.settings-search-results');
    let shown = [], active = -1;

    const close = () => { list.hidden = true; active = -1; };
    const paint = () => {
      list.querySelectorAll('.settings-search-item').forEach((n, i) => n.classList.toggle('active', i === active));
    };
    function render() {
      const q = input.value.trim();
      if (!q) { close(); return; }
      shown = rank(collect(), q);
      list.innerHTML = '';
      if (!shown.length) {
        const none = document.createElement('div');
        none.className = 'settings-search-none';
        none.textContent = 'No setting matches. Try other words, like "microphone" or "screen".';
        list.appendChild(none);
      }
      shown.forEach((e, i) => {
        const row = document.createElement('button');
        row.type = 'button'; row.className = 'settings-search-item'; row.setAttribute('role', 'option');
        const name = document.createElement('span'); name.className = 'ssi-name'; name.textContent = e.name;
        const where = document.createElement('span'); where.className = 'ssi-where'; where.textContent = e.pageName + (e.section ? ' · ' + e.section : '');
        row.append(name, where);
        row.addEventListener('mousedown', (ev) => ev.preventDefault());
        row.addEventListener('click', () => { open(e); close(); });
        list.appendChild(row);
      });
      active = shown.length ? 0 : -1;
      list.hidden = false;
      paint();
    }
    input.addEventListener('input', render);
    input.addEventListener('focus', () => { if (input.value.trim()) render(); });
    input.addEventListener('blur', () => setTimeout(close, 120));
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'ArrowDown' && shown.length) { ev.preventDefault(); active = (active + 1) % shown.length; paint(); }
      else if (ev.key === 'ArrowUp' && shown.length) { ev.preventDefault(); active = (active - 1 + shown.length) % shown.length; paint(); }
      else if (ev.key === 'Enter' && shown[active]) { ev.preventDefault(); open(shown[active]); close(); }
      else if (ev.key === 'Escape' && !list.hidden) { ev.stopPropagation(); close(); }
    });
    document.getElementById('settings-btn')?.addEventListener('click', () => setTimeout(() => { input.value = ''; close(); }, 0));
  }
  api.find = (query) => rank(collect(), query, 5).filter((e) => e.el);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})(typeof window !== 'undefined' ? window : globalThis);
