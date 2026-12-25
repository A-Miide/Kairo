// KAIRO — an order of service said in plain words: "prayer 10 min, worship 55 min", "start at 9am: welcome 5 minutes, then a 45 minute
// sermon by Pastor Ade". Each length makes a part, and what is said beside it is its name. A list with a clock time on each part is
// order_read.js's. Pure: helper_logic.js asks it about what was typed, and the Order of service window about its own box.
(function (root) {
  'use strict';
  const sheet = () => root.KairoOrderRead || (typeof require === 'function' ? require('./order_read.js') : null);
  const COUNT = { five: 5, ten: 10, fifteen: 15, twenty: 20, 'twenty five': 25, thirty: 30, 'thirty five': 35, forty: 40, 'forty five': 45, fifty: 50, 'fifty five': 55, sixty: 60, ninety: 90, one: 1, two: 2, three: 3, four: 4, six: 6, seven: 7, eight: 8 };
  const WORDS = new RegExp(`\\b(${Object.keys(COUNT).sort((a, b) => b.length - a.length).map((w) => w.replace(' ', '[ -]')).join('|')})(?=[ -]*(?:min(?:ute)?s?|hours?|hrs?)\\b)`, 'gi');
  const MIN = '(?:minutes?|mins?|m)', HOUR = '(?:hours?|hrs?|h)';
  // Every length becomes "«25»", so that commas and "and" inside one don't part it.
  const marked = (s) => s.replace(/\s+\/\s+|(?<=\p{L}|\d)\/(?=\p{L})/gu, ', ').replace(WORDS, (w) => COUNT[w.toLowerCase().replace('-', ' ')])
    .replace(/\b(?:an?|one|1)?\s*hour and a half\b/gi, '«90»').replace(/\b(\d) and a half hours?\b/gi, (_, h) => `«${h * 60 + 30}»`).replace(/\bhalf (?:an )?hour\b/gi, '«30»')
    .replace(new RegExp(`(?<![\\d:.])(\\d{1,2}|an?)[ -]*${HOUR}\\b\\.?(?:\\s*(?:and\\s*)?(\\d{1,2})(?:[ -]*${MIN}\\b\\.?)?)?`, 'gi'), (_, h, m) => `«${(+h || 1) * 60 + +(m || 0)}»`)
    .replace(new RegExp(`(?<![\\d:.])(\\d{1,3})[ -]*${MIN}\\b\\.?`, 'gi'), '«$1»');
  const LEN = /«(\d+)»/;
  const START = /[,;]?\s*\b(?:and\s+)?(?:it\s+)?(?:start(?:s|ing)?|begin(?:s|ning)?)\s*(?:at|from|by)?\s*(\d{1,2})(?:[:.](\d{2}))?\s*([ap]\.?m\.?)?(?!\s*[«\d])[,;:]?/i;
  // "make an order of service for Sunday with …", "set up the midweek service: …", "make …".
  const LEAD = /^\s*(?:(?:please|can you|could you|i want|i need|let[’']?s|help me)\s+(?:to\s+)?)*(?:(?:make|create|build|set\s*up|plan|write|do|give me|new)\s+)(?:me\s+)?/i;
  const WHAT = /^(?:an?\s+|the\s+|my\s+|our\s+|this\s+)?(?:new\s+)?((?:[\p{L}'’]+\s+){0,3}?(?:order of (?:service|worship|events)|run ?sheet|running order|programme|program|service))\b(?:\s+(?:for|on)\s+(?!«|\d)([\p{L}'’ ]+?)(?=\s*(?:[:,;\n]|with\b|«|$)))?\s*(?:[:,;-]|with\b|that has\b|of\b|containing\b)?/iu;
  const tidy = (s) => s.replace(/\s+/g, ' ').replace(/^[\s,;:.–—-]+|[\s,;:–—(-]+$/g, '').trim();
  const nameOf = (s) => {
    let t = tidy(s.replace(LEN, ' '));
    for (let was = ''; was !== t;) { was = t; t = tidy(t.replace(/^(?:and|then|next|after that|followed by|finally|lastly|a|an|the|of|with|for|have|we have)\s+/i, '').replace(/\s*(?:\(\s*\)|\b(?:for|of|is|lasts?|takes?|about|around|and|a|an|at|by|led by|with|from))$/i, '')); }
    return t;
  };
  const LED = /^(.*?)\s*[,-]?\s*\b(?:led by|by|with|from)\s+(.+)$/i, TITLED = /^(.+?)\s*[,-]?\s+((?:pastor|pst|rev|reverend|bishop|apostle|evangelist|prophet|deacon(?:ess)?|elder|bro|brother|sis|sister|minister|min|dr|mr|mrs|ms)\.?\s+\p{L}.*)$/iu;

  // { name, start: 'HH:MM' or '', parts: [{ name, len, who, more }] } or null. `more`: what follows a colon ("worship 30 min: Way Maker").
  // `sure` takes a single part too: the box it was typed in is for nothing else.
  function read(text, { sure = false } = {}) {
    let raw = String(text || '').replace(/\r/g, '').replace(/[?!]+\s*$/, '').trim();
    if (!raw || raw.length > 2000) return null;
    let start = '';
    raw = raw.replace(START, (all, h, m, half) => {
      if (+h > 23 || +(m || 0) > 59) return all;
      const pm = /^p/i.test(half || '');
      start = `${String(pm && +h < 12 ? +h + 12 : /^a/i.test(half || '') && +h === 12 ? 0 : +h).padStart(2, '0')}:${m || '00'}`;
      return all.trim().endsWith(':') ? ': ' : ', ';
    });
    // "Add testimony 5 min after worship": into the order there is.
    const adds = /^\s*(?:please\s+)?(?:add|insert|put in)\s+/i.exec(raw), place = adds && /\s*\b(after|before)\s+(?:the\s+)?([^,;\n«]+?)\s*$/i.exec(raw);
    const TO = /\s+(?:to|in|into)\s+(?:the\s+|my\s+)?(?:order of service|service|order)\s*$/i, into = !!adds && (!!place || TO.test(raw));
    if (adds) raw = raw.slice(adds[0].length, place ? place.index : undefined).replace(TO, '');
    const led = LEAD.test(raw);
    raw = raw.replace(LEAD, '');
    const what = WHAT.exec(raw), about = what && raw.length > what[0].length ? what : null;
    if (about) raw = raw.slice(about[0].length);
    // "«30» of worship and a «45» sermon": "and" parts two only when each has a length.
    let s = marked(raw).replace(/(«\d+»[^,;\n«]*?)\s+and\s+(?=[^,;\n«]*«)/g, '$1, ');
    if (!LEN.test(s)) {
      // No length says minutes: "prayer 10, worship 55" is a list of them when every one ends in a likely number.
      const bits = s.split(/[,;\n]|\bthen\b/i).map(tidy).filter(Boolean);
      if (!(about || start || sure || led || bits.some((b) => sheet().churchy(b))) || adds || bits.length < 2 || !bits.every((b) => /^\D{3,}\s\d{1,3}$/.test(b) && +/\d+$/.exec(b)[0] >= 3 && !/\d:\d/.test(b))) return null;
      s = bits.map((b) => b.replace(/\d+$/, '«$&»')).join('\n');
    }
    const parts = [];
    for (const line of s.split(/\n|;/)) {
      // Songs after a colon run to the end of the line, or to the next bit with a length.
      let songs = null;
      for (const bit of line.split(/,|\bthen\b|\bfollowed by\b|\bafter that\b/i)) {
        if (!tidy(bit)) continue;
        const len = LEN.exec(bit), last = parts[parts.length - 1];
        if (len) songs = null;
        if (songs) { songs.more.push(tidy(bit)); continue; }
        if (len && !nameOf(bit) && last && !last.len) { last.len = +len[1]; continue; }   // "prayer 1, 10 min"
        const cut = bit.indexOf(':'), head = cut < 0 ? bit : bit.slice(0, cut);
        const after = cut < 0 ? '' : tidy(bit.slice(cut + 1).replace(LEN, ' '));
        const name = nameOf(head);
        if (!name) continue;
        const who = TITLED.exec(name) || LED.exec(name);
        const part = { name: who ? nameOf(who[1]) || name : name, who: who && nameOf(who[1]) ? tidy(who[2]) : '', len: len ? +len[1] : 0, more: after ? [after] : [] };
        part.name = part.name[0].toUpperCase() + part.name.slice(1);
        parts.push(part);
        if (cut >= 0) songs = part;
      }
    }
    const said = parts.filter((p) => p.len).length;
    if (!parts.length || !said || said < parts.length / 2 || parts.some((p) => p.name.length > 60)) return null;
    // One part alone is an order of service only when it was asked for as one.
    if (said < 2 && !(sure || into || (about && /order|sheet|programme/i.test(about[1])))) return null;
    const title = about ? tidy(`${/^(?:order of|run ?sheet|running|programme|program)/i.test(about[1]) ? '' : about[1]}${about[2] ? ` ${about[2]}` : ''}`) : '';
    return { ...(adds ? { add: true, place: place ? { side: place[1].toLowerCase(), name: tidy(place[2]) } : null } : {}), name: title && !/^(?:service|new service)$/i.test(title) ? title[0].toUpperCase() + title.slice(1) : '', start, parts };
  }

  // The same in order_read.js's shape, so what follows a photo follows this too. Null when it isn't one, or when its parts have clock times.
  function order(text, how) {
    if ((String(text).match(/\b\d{1,2}[:.]\d{2}\b/g) || []).length > 1) return null;
    const said = read(text, how), S = sheet();
    if (!said) return null;
    const parts = said.parts.map((p) => {
      const sung = /\b(?:worship|praise|songs?|hymns?|choir|special|ministration|carols?|adoration|thanksgiving)\b/i.test(p.name), verses = [...S.versesIn(p.name), ...p.more.flatMap(S.versesIn)];
      const more = p.more.filter((m) => !S.versesIn(m).length), name = !sung && more.length ? `${p.name}: ${more.join(', ')}` : p.name;
      return { name, who: p.who, len: p.len, fixed: '', songs: sung ? more : [], verses, check: p.len ? '' : 'No length was given.', raw: p.name, include: true };
    });
    return { ...said, timed: true, score: 9, above: [], parts };
  }

  const api = { read, order };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KairoOrderSpoken = api;
})(typeof window !== 'undefined' ? window : globalThis);
