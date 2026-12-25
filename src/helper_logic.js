// KAIRO — the helper: what a request typed in plain words is asking for. No model: a fixed list of jobs, each with the words
// people use for it. Anything else goes to the how-to list (guide_index.js), which walks to the control. helper.js does the jobs.
(function (root) {
  'use strict';

  const plain = (s) => String(s || '').toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N}\s:–-]/gu, ' ').replace(/\s+/g, ' ').trim();

  // The families of colour Kairo's own backgrounds come in, by hue in degrees.
  const COLOURS = [
    { id: 'blue', name: 'Blue', words: 'blue navy royal sky', from: 195, to: 250 },
    { id: 'green', name: 'Green', words: 'green teal emerald turquoise', from: 90, to: 195 },
    { id: 'purple', name: 'Purple', words: 'purple violet lilac lavender', from: 250, to: 300 },
    { id: 'pink', name: 'Pink', words: 'pink rose magenta', from: 300, to: 345 },
    { id: 'red', name: 'Red', words: 'red crimson burgundy maroon', from: 345, to: 375 },
    { id: 'orange', name: 'Orange', words: 'orange gold golden warm amber yellow fire', from: 15, to: 90 },
  ];
  const wordIn = (text, words) => words.split(' ').some((w) => new RegExp(`(^|\\s)${w}(\\s|$)`).test(text));
  const colourIn = (text) => COLOURS.find((c) => wordIn(plain(text), c.words)) || null;

  function hueOf(hex) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    if (!d) return null;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  }
  function familyOf(hex) {
    const h = hueOf(hex);
    return h == null ? null : COLOURS.find((c) => (h >= c.from && h < c.to) || (h + 360 >= c.from && h + 360 < c.to)) || null;
  }

  // The screens a request names. `screens`: [{ id, name, type }], type as Outputs has it ('display', 'ndi', 'syphon', 'decklink').
  const TYPE_WORDS = { display: 'projector projectors tv tvs display hdmi', ndi: 'ndi stream streaming livestream online', syphon: 'syphon spout', decklink: 'decklink sdi' };
  const EVERY = /(^| )(all|every|everywhere|both)( |$)/;
  function screensIn(text, screens) {
    const t = plain(text);
    if (EVERY.test(t)) return screens.map((s) => s.id);
    const hits = named(t, screens), main = !hits.length && /\bmain (?:screen|output|display)\b/.test(t) && screens.find((s) => s.type === 'display');
    return main ? [main.id] : hits;
  }
  function named(t, screens) {
    const byName = screens.filter((s) => plain(s.name) && ` ${t} `.includes(` ${plain(s.name)} `));
    const typed = screens.filter((s) => !byName.includes(s) && TYPE_WORDS[s.type] && wordIn(t, TYPE_WORDS[s.type]));
    // "On main and lower": the words after "on" that are parts of screens' names.
    const tail = /\bon (?:the )?(.+?)(?: (?:with|and dim|in)\b.*)?$/.exec(t);
    const more = ((tail && picksIn(tail[1], screens.map((s) => s.name))) || []).map((i) => screens[i]);
    return [...new Set([...byName, ...typed, ...more])].map((s) => s.id);
  }

  // Which of the choices on show an answer means: "1 and 2", "the first two", "main and lower", "both", "all but the stream". Part of a
  // name is enough. Returns their places, or null when some of it is no choice at all (then it is something else being said).
  const PLACES = { one: 1, first: 1, two: 2, second: 2, three: 3, third: 3, four: 4, fourth: 4, five: 5, fifth: 5, six: 6, sixth: 6 };
  const FILLER = /^(?:the|a|an|of|them|these|those|just|only|please|option|options|number|numbers|no|choice|use|pick|choose|select|want|i|id|like|on|for|screens?|displays?|to|it|yes|both|its|go|with|ll|take|too|also)$/;
  function picksIn(text, names) {
    const list = names.map((n) => plain(n).split(' ').filter(Boolean)), t = plain(String(text || '').replace(/[#]/g, ' ')).replace(/\b(first|second|third|fourth|fifth|sixth|last|\d) ones?\b/g, '$1'), every = list.map((_, i) => i);
    if (!t || !list.length) return null;
    const but = /^(?:all|every(?:thing|one)?|any)\b.*?\b(?:but|except|without|not|apart from)\b(.+)$/.exec(t);
    if (but) { const out = picksIn(but[1], names); return out && out.length < list.length ? every.filter((i) => !out.includes(i)) : null; }
    if (/^(?:all|both|every(?:thing|one)?|each)(?: (?:of )?(?:them|these|those|it|the screens|screens|the displays|displays|(?:the )?(?:two|three|four|five|six|\d)))?(?: please)?$/.test(t)) return every;
    const ahead = /^(?:the )?(first|last) (two|three|four|five|\d)$/.exec(t);
    if (ahead) { const n = PLACES[ahead[2]] || +ahead[2]; return n <= list.length ? (ahead[1] === 'first' ? every.slice(0, n) : every.slice(-n)) : null; }
    const range = /^(\d) ?(?:-|–|to|through) ?(\d)$/.exec(t);
    if (range && +range[1] >= 1 && +range[1] < +range[2] && +range[2] <= list.length) return every.slice(range[1] - 1, +range[2]);
    // Choices that are amounts ("10 min", "15 min"): a number is the amount, never the place.
    const amounts = list.some((n) => /^\d/.test(n[0] || ''));
    const holds = (word) => every.filter((i) => list[i].some((w) => w === word || (word.length > 2 && w.startsWith(word))));
    const place = (word, bare) => {
      const n = /^\d+$/.test(word) ? +word : PLACES[word] || (word === 'last' ? list.length : 0), called = every.filter((i) => list[i].includes(word));
      if (called.length === 1) return called;
      return n >= 1 && n <= list.length && !(amounts && bare) ? [n - 1] : null;
    };
    const out = new Set();
    for (const piece of t.split(/\s+(?:and|plus|then|n)\s+|\s*[,&+/]\s*/)) {
      const words = piece.split(' ').filter(Boolean), said = words.filter((w) => !FILLER.test(w) || (words.length === 1 && holds(w).length));
      if (!said.length) continue;
      // The words of one name together ("main projector"), else each word its own choice ("main lower").
      const whole = said.every((w) => !/^\d+$/.test(w)) ? said.map(holds).reduce((a, b) => a.filter((i) => b.includes(i))) : [];
      if (whole.length) { whole.forEach((i) => out.add(i)); continue; }
      for (const w of said) {
        const hit = place(w, /^\d+$/.test(w)) || (holds(w).length ? holds(w) : null);
        if (!hit) return null;
        hit.forEach((i) => out.add(i));
      }
    }
    return out.size ? every.filter((i) => out.has(i)) : null;
  }

  // The name in "a mood called Youth night", or ''.
  function nameIn(text) {
    const m = /\b(?:called|named|name it|call it)\s+["“']?([^"”',.]{1,40})/i.exec(String(text || ''));
    return m ? m[1].replace(/\s+(?:for|on|with|in)\s.*$/i, '').trim() : '';
  }

  // What a request to add something names, without the asking: "add way maker to the playlist" is "way maker".
  function thingIn(text) {
    return String(text || '').trim().replace(/[?.!]+$/, '')
      .replace(/^(?:please\s+|can you\s+|could you\s+)*(?:add|put|insert|include|bring in|find|i want|i need)\s+/i, '')
      .replace(/\s+(?:to|in|into|on|for)\s+(?:the |my |this |our )?(?:playlist|service|sunday|set ?list|list|order)\b.*$/i, '')
      .replace(/^(?:the |a )?(?:song|hymn|verse|scripture|bible verse|passage)\s+(?:called |named )?/i, '')
      .replace(/^["“']|["”']$/g, '').trim();
  }

  // A Bible reference, by itself: a real book, then a chapter. "Lights to 50" and "camera 2" are not.
  const REFERENCE = /^((?:(?:[1-3]|first|second|third|i{1,3})\s?)?\p{L}[\p{L} .]*?)\s+(?:chapter\s+)?\d{1,3}(?:\s*(?::|\s|,?\s*verses?|,?\s*vs?\.?)\s*\d{1,3})?(?:\s*(?:[-–]|to|through)\s*\d{1,3})?\s*$/iu;
  const books = () => (typeof require === 'function' ? require('./book_complete.js').bookMatches : bookMatches);
  function isVerse(text) {
    const m = REFERENCE.exec(String(text || '').trim());
    return !!m && books()(m[1].replace(/^song of songs$/i, 'song of solomon').replace(/^revelations$/i, 'revelation')).length > 0;
  }
  const ASKS_WHERE = /^\s*(?:where|how|what|which|why|when|show me how|teach|explain)\b/i;
  const NOTES_FROM = 220;   // pasted text this long, or on several lines, is sermon notes, not a request

  // "9:00 prayer, 9:10 worship" on one line is the same list as one part to a line.
  function clockLines(raw) {
    const parts = raw.includes('\n') ? [] : raw.split(/\s*[,;/]\s*(?=\d{1,2}[:.]\d{2}\b)/);
    return parts.length > 1 && parts.every((p) => /^\d{1,2}[:.]\d{2}\s*(?:[ap]\.?m\.?)?\W+\p{L}/iu.test(p)) ? parts.join('\n') : raw;
  }

  // { job, ... }: 'mood' { screens, colour, name, dim }, 'slides' { notes }, 'display', 'add' { query, verse }, 'guide' (walk there).
  function understand(text, screens = []) {
    const raw = clockLines(String(text || '').trim()), t = plain(raw);
    if (!t) return { job: 'none' };
    const sheet = /\b(?:order of (?:service|worship|events)|run ?sheet|running order|service (?:plan|order)|programme sheet)\b/i;
    const said = ASKS_WHERE.test(raw) || !root.KairoOrderSpoken ? null : root.KairoOrderSpoken.order(raw);   // "prayer 10 min, worship 55 min"
    if (said) return { job: 'order', orders: [said], said: raw, text: '' };
    if (/\n\s*\S.*\n/.test(raw) || (raw.includes('\n') && !String(text).trim().includes('\n'))) { const O = root.KairoOrderRead, read = O ? O.readAll(O.rowsOfText(raw)) : []; if (read.some((o) => O.isOrder(o))) return { job: 'order', orders: read, text: '' }; }
    if (raw.length >= NOTES_FROM || /\n\s*\S.*\n/.test(raw)) return { job: 'slides', notes: raw, colour: null };
    if (ASKS_WHERE.test(raw)) return { job: 'guide' };
    // Moods for the parts of a service, or of every one: "build moods for every order of service", "backgrounds and lights for each part".
    if (/\b(?:moods|(?:mood|backgrounds?)\b.*\b(?:every|each|all)\b.*\b(?:orders?|services?|parts?))\b/.test(t) && (/\b(?:make|create|build|assign|generate|give|add|set ?up|put|do|need|want)\b/.test(t) || /^moods? (?:for|on|in)\b/.test(t)) && !/\b(?:delete|remove|copy|duplicate|rename|off)\b/.test(t)) {
      return { job: 'moods', every: /\b(?:every|each|all|both)(?: (?:of )?(?:the|my|our))?(?: (?!parts?\b)\w+)?\s+(?:orders?|services?)\b/.test(t), text: raw, screens: /\b(?:all|every|each|both)\b/.test(t) ? named(t, screens) : screensIn(t, screens), dim: /\b(?:dim|dimmed|low)\b/.test(t) };
    }
    // "Set up this order of service, blue for worship": what is said about colours goes with it.
    if (sheet.test(raw) && /\b(?:read|import|add|from|picture|photo|scan|image|document|file|paste|make|create|new|upload|build|set ?up|turn|fill)\b/.test(t)) return { job: 'order', text: raw };
    const mood = /\bmoods?\b/.test(t), makes = /\b(make|create|new|set|start|give|do|need|want|turn)\b/.test(t);
    const colour = colourIn(t), asked = { screens: screensIn(t, screens), colour: colour && colour.id, name: nameIn(raw), dim: /\b(dim|dimmed|low|darker|down)\b/.test(t) && /\blights?\b/.test(t) };
    if (mood && !/\b(delete|remove|copy|duplicate|rename)\b/.test(t)) return { job: 'mood', ...asked };
    if (/\b(sermon|message|notes|document|doc|word file|pdf|outline)\b/.test(t) && (/\bslides?|deck|presentation\b/.test(t) || makes)) return { job: 'slides', notes: '', colour: asked.colour };
    if (/\b(?:make|create|build|generate)\b.*\bslides?\b|\bturn\b.*\binto\b.*\bslides?\b/.test(t) && !/\b(?:backgrounds?|pictures?|colou?rs?|font|thumbnails?|bigger|smaller|larger|size|bold|lines?)\b/.test(t)) return { job: 'slides', notes: '', colour: asked.colour };
    // The screen itself is what is connected: not "add a countdown to the projector".
    if (/\b(?:connect|plug(?: in)?|set ?up|use|turn on|switch on|send to|add)(?: (?:to|a|an|the|my|our|another|new|second|extra|big))* (?:projector|tv|second screen|(?:external )?(?:screen|display)|hdmi)\b/.test(t) && /\b(?:projector|tv|second screen|external (?:screen|display)|hdmi)\b/.test(t)) return { job: 'display' };
    if (colour && makes && /\b(background|screens?|lights?|room|look)\b/.test(t) && !/\b(slide|theme|text|words|font|verse|bible)\b/.test(t)) return { job: 'mood', ...asked };
    const thing = thingIn(raw);
    if (isVerse(thing) && !/\b(slide|slides|version|minutes?)\b/i.test(thing)) return { job: 'add', query: thing, verse: true };
    if (/\b(song|hymn)\b/.test(t) && /\b(add|put|insert|include|find)\b/.test(t) && thing && !/^(?:song|hymn)s?$/i.test(thing) && !/\blibrary|import|slide\b/.test(t)) return { job: 'add', query: thing, verse: false };
    if (/^(?:please\s+)?(?:add|put)\b/i.test(raw) && /\b(playlist|service|sunday|set ?list)\b/.test(t) && thing) return { job: 'add', query: thing, verse: false };
    return { job: 'guide' };
  }

  // "Use the Midnight theme on the projector": { name: the theme named, or null, where: 'output' | 'slide' | 'item' | null, slide }, or
  // null when a theme isn't being chosen. `themes`: [{ id, name }]; `screens` as screensIn has them.
  function themeIn(text, themes, screens = []) {
    const t = plain(text);
    if (!/\bthemes?\b/.test(t) || ASKS_WHERE.test(text) || !/\b(?:use|set|change|put|apply|give|switch|pick|choose|assign|with|to)\b/.test(t)) return null;
    if (/\b(?:make|create|new|design|import|export|delete|remove|rename|duplicate|copy|open|edit|studio|save)\b/.test(t)) return null;
    // The longest name wins: "Midnight blue" over "Midnight".
    const named = themes.filter((x) => plain(x.name) && ` ${t} `.includes(` ${plain(x.name)} `)).sort((a, b) => b.name.length - a.name.length)[0] || null;
    const left = named ? ` ${t} `.replace(` ${plain(named.name)} `, ' ') : t, n = /\bslide (\d{1,3})\b/.exec(left);
    const outs = screensIn(left, screens);
    const where = n || /\b(?:this|that|current|selected) slide\b/.test(left) ? 'slide' : /\b(?:deck|slides?|song|lyrics|presentation|item)\b/.test(left) ? 'item' : outs.length || /\b(?:output|screen|display|monitor|bible|verses?|scriptures?)s?\b/.test(left) ? 'output' : null;
    return { theme: named && named.id, where, slide: n ? +n[1] : null, screens: where === 'output' ? outs : [], verses: where === 'output' && !outs.length && /\b(?:bible|verses?|scriptures?)\b/.test(left) };
  }

  // A job on one thing by name: { deed, ... } or null. 'playlist' { name }, 'rename' { name, to }, 'copy' 'delete' { name }, 'countdown'
  // { minutes, name, start }, 'timer' { name, run }, 'part' (the next one), 'extend' { minutes }, 'service' { run }, 'alert' { text, to }.
  const NUMBERS = { five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30, one: 1, two: 2, three: 3, an: 60, half: 30 };
  function deedIn(text) {
    const t = String(text || '').trim().replace(/^(?:please\s+|can you\s+|could you\s+|i want to\s+|let['’]?s\s+)+/i, '').replace(/[.!?]+$/, ''), bare = (s) => String(s || '').trim().replace(/^(?:the|my|this)\s+/i, '').replace(/^["“'‘]|["”'’]$/g, '').trim();
    if (!t || t.length > 260 || ASKS_WHERE.test(t)) return null;
    let m = /^(?:make|create|add|start|new)\s+(?:me\s+)?(?:a\s+|an\s+)?(?:new\s+)?playlist(?:\s+(?:called|named|for)\s+(.+))?$/i.exec(t);
    if (m) return { deed: 'playlist', name: bare(m[1]) };
    m = /^rename\s+(.+?)\s+(?:to|as)\s+(.+)$/i.exec(t);
    if (m) return { deed: 'rename', name: bare(m[1]), to: bare(m[2]) };
    m = /^(?:(?:make|create|add|set|start|put|run)\s+)?(?:me\s+)?(?:up\s+)?(?:an?\s+)?(?:new\s+)?(\d{1,3}|five|ten|fifteen|twenty|thirty|one|two|three|half an|an)[\s-]*(min(?:ute)?s?|hours?|hrs?)\s+(?:timer|countdown)(?:\s+(?:called|named|for)\s+(.+))?$/i.exec(t)
      || /^(?:(?:make|create|add|set|start|put|run)\s+)?(?:me\s+)?(?:up\s+)?(?:an?\s+)?(?:new\s+)?(?:timer|countdown)\s+(?:(?:for|of|from)\s+)?(\d{1,3}|five|ten|fifteen|twenty|thirty|one|two|three|half an|an)\s*(min(?:ute)?s?|hours?|hrs?)(?:\s+(?:called|named|for)\s+(.+))?$/i.exec(t);
    if (m) {
      const w = m[1].toLowerCase(), n = /^\d/.test(w) ? +w : NUMBERS[w.split(' ')[0]], hour = /^h/i.test(m[2]);
      return { deed: 'countdown', minutes: w === 'an' || w === 'half an' ? n : n * (hour ? 60 : 1), name: bare(m[3]), start: /^(?:start|run)/i.test(t) };
    }
    m = /^(start|run|stop|end)\s+(.+?)\s+(?:timer|countdown)$/i.exec(t);
    if (m) return { deed: 'timer', name: bare(m[2]), run: /^(?:start|run)/i.test(m[1]) };
    if (/^(?:go to |move (?:on )?to |start )?(?:the )?next part(?: of the service)?$/i.test(t)) return { deed: 'part' };
    m = /^(?:add|give (?:it|them|us|this part))\s+(\d{1,2}|five|ten|fifteen)\s+(?:more\s+)?min(?:ute)?s?(?:\s+more)?(?:\s+to\s+(?:(?:this|the current)\s+part|(?:the\s+)?(?!timer|countdown|playlist)([\p{L}’' ]{3,30})))?$/iu.exec(t);
    if (m) return { deed: 'extend', minutes: +m[1] || NUMBERS[m[1].toLowerCase()], ...(m[2] && !/^part$/i.test(m[2]) && { name: bare(m[2]) }) };
    m = /^(start|begin|end|finish|stop)\s+(?:the\s+)?(?:order of )?service$/i.exec(t);
    if (m) return { deed: 'service', run: /^(?:start|begin)/i.test(m[1]) };
    if (/^(?:take (?:down|off)|remove|clear|hide|stop)\s+(?:the\s+)?(?:alert|message)(?:\s+down)?$/i.test(t) || /^take (?:the )?(?:alert|message) (?:down|off)$/i.test(t)) return { deed: 'alert', text: '', to: null };
    m = /^(?:send|show|put up|put)\s+(?:an?\s+|the\s+)?(?:alert|message)(?:\s+(?:to|on)\s+(?:the\s+)?(.+?))?\s*(?:[:,-]|saying|that says|says)\s*(.+)$/i.exec(t) || /^tell\s+(?:the\s+)?(pastor|preacher|stage|team|band|audience|congregation|church)\s+(?:to\s+|that\s+)?(.+)$/i.exec(t);
    if (m) return { deed: 'alert', text: bare(m[2]), to: /pastor|preacher|stage|monitor|team|band|speaker/i.test(m[1] || '') ? 'monitors' : /audience|congregation|church|projector|main|everyone/i.test(m[1] || '') ? 'screens' : null };
    m = /^(?:duplicate|copy|make a copy of)\s+(.+)$/i.exec(t);
    if (m) return { deed: 'copy', name: bare(m[1]) };
    m = /^(?:delete|remove|take out)\s+(.+?)(?:\s+from\s+(?:the |my |this )?(?:playlist|service|list))?$/i.exec(t);
    if (m) return { deed: 'delete', name: bare(m[1]) };
    return null;
  }

  const api = { COLOURS, understand, familyOf, colourIn, screensIn, picksIn, thingIn, nameIn, themeIn, deedIn, isVerse, asksWhere: (t) => ASKS_WHERE.test(t), plainText: plain };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KairoHelperLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
