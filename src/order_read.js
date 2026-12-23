// KAIRO — reads a church's order of service out of a photo, a scan, a Word or PDF file, or pasted text. No model: the clue is the
// times. Each time (or length) running down the page starts a part; what stands beside it is the part's name, who leads it, and its
// songs and scriptures. A page with no times is read by the names parts have ("Welcome", "Offering", "Sermon"). A line that can't be
// placed is kept and marked, never dropped. No page here: helper_order.js finds the words and shows what was read.
(function (root) {
  'use strict';

  // ── words with places, to rows of cells ──
  // pieces: [{ text, x, y (down from the top), w, h, sure? }], on a page that is straight.
  function rowsOf(pieces) {
    const list = pieces.filter((p) => String(p.text || '').trim()).map((p) => {
      return { text: String(p.text).replace(/\s+/g, ' ').trim(), x: p.x, right: p.x + p.w, y: p.y + p.h / 2, h: p.h || 10, sure: p.sure == null ? 1 : p.sure };
    }).sort((p, q) => p.y - q.y);
    const rows = [];
    for (const p of list) {
      // The nearest row it could sit in, that has nothing in that place yet.
      const row = rows.slice(-4).filter((r) => Math.abs(r.y - p.y) < 0.55 * Math.min(r.h, p.h) + 1 && r.items.every((q) => p.x >= q.right - q.h * 0.6 || p.right <= q.x + q.h * 0.6))
        .sort((r, q) => Math.abs(r.y - p.y) - Math.abs(q.y - p.y))[0];
      if (row) { row.items.push(p); row.y += (p.y - row.y) / row.items.length; } else rows.push({ y: p.y, h: p.h, items: [p] });
    }
    return rows.sort((r, q) => r.y - q.y).map((r) => {
      const cells = [];
      for (const p of r.items.sort((q, s) => q.x - s.x)) {
        const last = cells[cells.length - 1], gap = last ? p.x - last.right : 0;
        if (last && gap < 1.1 * r.h) { last.text += (gap > 0.12 * r.h ? ' ' : '') + p.text; last.right = p.right; last.sure = Math.min(last.sure, p.sure); } else cells.push({ text: p.text, x: p.x, right: p.right, sure: p.sure });
      }
      return cells;
    });
  }
  // Plain lines: a tab, a "|" or a run of spaces parts the columns.
  function rowsOfText(text) {
    return String(text || '').split(/\r?\n/).map((line) => {
      const indent = /^\s*/.exec(line)[0].replace(/\t/g, '    ').length;
      return line.trim().split(/\s*(?:\t+| {3,}|\|)\s*/).filter(Boolean).map((t, i) => ({ text: t, x: i ? 100 * i : indent, right: 100 * i + 90, sure: 1 }));
    }).filter((r) => r.length);
  }

  // ── what a bit of text says ──
  const RISKY_DIGITS = /^([\dOoIl]{1,2})([:.])([\dOoIl]{2})(?![\dOoIl])/;   // a photo's "9:OO" and "l0:15"
  const digits = (s) => s.replace(/[Oo]/g, '0').replace(/[Il]/g, '1');
  // With "am" or "pm" after it, more can be told: "9,10am", "9.'40am", "9.5Sam".
  const SMUDGED = /^([\dOoIl]{1,2})\s?[:.,;'\x22]{1,3}\s?([\dOoIlSs]{2})\s?([ap]\.?m)\b/i;
  const smudge = (s) => s.replace(SMUDGED, (all, h, m, half) => (/\d/.test(h + m) ? `${digits(h)}:${digits(m).replace(/s/gi, '5')}${half}` : all));
  const mend = (s) => smudge(s).replace(RISKY_DIGITS, (all, h, c, m) => (/\d/.test(h + m) ? digits(h) + c + digits(m) : all)).replace(/([-–—]\s*)([\dOoIl]{1,2}[:.][\dOoIl]{2})\b/, (all, dash, t) => (/\d/.test(t) ? dash + digits(t) : all));
  const HALF = '(a\\.?\\s?m\\b\\.?|p\\.?\\s?m\\b\\.?|noon)?';
  const CLOCK = `(\\d{1,2})(?:\\s?[:.h]\\s?(\\d{2}))?\\s*${HALF}`;
  const RANGE = new RegExp(`^\\(?${CLOCK}(?:\\s*(?:-|–|—|to|till|until)\\s*${CLOCK})?\\)?(?![\\d:.])`, 'i');
  const BOOK = /\b(?:[1-3]\s?|(?:first|second|third|I{1,3})\s)?(?:gen(?:esis)?|exo?d?(?:us)?|lev(?:iticus)?|num(?:bers)?|deut?(?:eronomy)?|josh?(?:ua)?|judg(?:es)?|ruth|sam(?:uel)?|kings?|chron?(?:icles)?|ezra|neh(?:emiah)?|esth?(?:er)?|job|ps(?:alms?|a|m)?|prov(?:erbs)?|eccl?(?:esiastes)?|song of (?:solomon|songs)|isa(?:iah)?|jer(?:emiah)?|lam(?:entations)?|ezek?(?:iel)?|dan(?:iel)?|hos(?:ea)?|joel|amos|obad(?:iah)?|jonah|mic(?:ah)?|nah(?:um)?|hab(?:akkuk)?|zeph(?:aniah)?|hag(?:gai)?|zech?(?:ariah)?|mal(?:achi)?|matt?(?:hew)?|mark|mk|luke|lk|john|jn|acts|rom(?:ans)?|cor(?:inthians)?|gal(?:atians)?|eph(?:esians)?|phil(?:ippians|emon)?|col(?:ossians)?|thess?(?:alonians)?|tim(?:othy)?|tit(?:us)?|heb(?:rews)?|james|jas|pet(?:er)?|jude|rev(?:elation)?)\.?\s+(?:chapter\s+)?\d{1,3}(?:\s*(?::|\.|vs?\.?|verses?)\s*\d{1,3}(?:\s*(?:-|–|—|to)\s*\d{1,3})?|\s*(?:-|–|—)\s*\d{1,3})?/gi;
  const versesIn = (t) => (t.match(BOOK) || []).map((v) => v.replace(/\s*[–—]\s*/g, '-').replace(/\s+/g, ' ').replace(/\.$/, '').trim());

  // A time at the start: { at: minutes or null, half: 'am'|'pm'|'', to, toHalf, rest }, or null. A bare number is no time.
  function timeAt(text) {
    const t = mend(text.trim()), m = RANGE.exec(t);
    if (!m) return null;
    const read = (h, min, half) => {
      if (h == null || (min == null && !half)) return null;
      const H = +h, M = +(min || 0);
      return H > 23 || M > 59 ? null : { at: H * 60 + M, half: /^n/i.test(half || '') ? 'pm' : (half || '').replace(/[.\s]/g, '').toLowerCase(), hour: H };
    };
    const to = read(m[4], m[5], m[6]), from = read(m[1], m[2], m[3]) || (to && +m[1] <= 23 ? { at: +m[1] * 60, half: '', hour: +m[1] } : null);
    return from && (m[4] == null || to) ? { from, to, rest: t.slice(m[0].length).replace(/^\s*[-–—:|,.)]+\s*/, '').trim() } : null;
  }
  const LENGTH = /\(?\b(?:(\d{1,2}|an|one|two|half an)\s*-?\s*(?:hours?|hrs?)\b\.?(?:\s*(?:and\s*)?(\d{1,2})\s*(?:minutes?|mins?|m)\b\.?)?|(\d{1,3})\s*-?\s*(?:minutes?|mins?|m)\b\.?|(\d{1,3})\s?['’′](?!\w))\)?/i;
  // How long, in minutes: { len, rest }, or null. "5 minute countdown" is a part's name that also says its length.
  function lengthIn(text) {
    const m = LENGTH.exec(text);
    if (!m) return null;
    const hours = { an: 1, one: 1, two: 2, 'half an': 0.5 }[(m[1] || '').toLowerCase()] ?? +(m[1] || 0);
    const len = Math.round(hours * 60 + +(m[2] || m[3] || m[4] || 0));
    if (!len || len > 600) return null;
    const named = /^\d+\s*-?\s*min(?:ute)?$/i.test(m[0]) && /^\s+[a-z]/i.test(text.slice(m.index + m[0].length));
    return { len, rest: named ? text : `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').replace(/^[\s\-–—:|,]+|[\s\-–—:|,(]+$/g, '') };
  }

  const TITLE = /^(?:the\s+)?(?:(?:snr|senior|resident|lead|asst|assistant|assoc(?:iate)?|guest|youth|visiting)\.?\s+)?(?:pastor|pst|ps|rev(?:erend|d)?|bishop|apostle|evang(?:elist)?|prophet(?:ess)?|deacon(?:ess)?|dcns?|dn|elder|eld|bro(?:ther)?|sis(?:ter)?|min(?:ister)?|dr|mr|mrs|ms|miss|canon|father|fr|pst mrs|mummy|daddy|mama)\b\.?\s*(?:[(&]|\p{L})/iu;
  const GROUP = /^(?:the\s+)?(?:(?:mass|youth|children['’]?s?|church|sanctuary|adult|praise|worship|music|media|prayer|drama|welcome|hospitality|dance)\s+)*(?:choir|worship team|praise team|worship leader|prayer team|music team|media team|team|band|choristers|ushers|ushering|protocol|moderator|mc|m\.c|host|hosts|anchor|guest speaker|guest minister|speaker|preacher|pastor|senior pastor|resident pastor|congregation|all|everyone|secretary|instrumentalists|officiating minister|youths?|children)\.?$/i;
  const SINGS = /\b(?:worship|praise|songs?|hymns?|anthem|special (?:number|music|song)|ministration|choir|chorus(?:es)?|medley|music)\b/i;
  const PARTS = /\b(?:welcome|opening|closing|prayers?|intercession|call to worship|worship|praise|hymns?|songs?|anthem|special|announcements?|notices|offering|offertory|tithes?|giving|scripture|bible reading|reading|sermon|message|word|ministration|preaching|altar call|communion|lord.?s (?:table|supper)|benediction|blessing|grace|testimon(?:y|ies)|dedication|baptism|introduction|recognition|visitors|first timers|countdown|pre-?service|sunday school|bible study|devotion|thanksgiving|dismissal|vote of thanks|remarks|address|response|invocation|creed|confession|affirmation|dance|drama|video|break|refreshments?|choir|arrival|doors? open|rehearsal|sound ?check|charge|vows|procession(?:al)?|recession(?:al)?|birthdays?|declaration|fellowship)\b/i;
  const SPOKEN = /\b(?:sermon|message|word|preaching|teaching|reading|theme|topic)\b/i;
  const isWho = (t) => TITLE.test(t) || GROUP.test(t);
  const NAMED = /^\p{Lu}[\p{L}'’.-]*(?:\s+(?:&|and|\p{Lu}[\p{L}'’.-]*)){0,4}$/u;   // "Ada Obi"
  const tidy = (t) => String(t || '').replace(/[.…_]{3,}/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–—:|,;•●▪*·>]+|[\s\-–—:|,;]+$/g, '').replace(/^\(([^()]*)\)$/, '$1').trim();
  const unmark = (t) => t.replace(/^\s*(?:[•●▪■◦‣*·>–—-]\s*|\(?\d{1,2}[.)]\s+|\(?[a-zA-Z][.)]\s+|[ivxIVX]{1,4}[.)]\s+)/, '');
  const SONG_NOTE = /\s*[([]?\s*(?:key(?: of)?\s*:?\s*[A-G][b#♭♯]?m?|in [A-G][b#♭♯]?m?|\d{2,3}\s*bpm)\s*[)\]]?\s*/gi;
  const songOf = (t) => tidy(tidy(unmark(t)).replace(SONG_NOTE, ' ').replace(/\s*[-–—(]\s*[A-G][b#♭♯]?m?\)?$/, '').replace(/^["“'‘]|["”'’]$/g, '').replace(/^(?:hymn|song|ghs|sda|no)\s*(?:no\.?|number|#)?\s*\d*\s*[:\-–—]?\s*(?=\S)/i, ''));

  // Body text rather than a heading: a sentence, or a long run of words.
  const wordsIn = (t) => t.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;
  const prose = (t) => wordsIn(t) > 9 || (wordsIn(t) > 4 && /[.!?]["”’)]?$/.test(t.trim()));
  // The heading of a line, without the body text after it: "Opening prayer. Everyone stands and we pray for the city".
  function heading(t) {
    const m = /^(.{3,60}?\p{L}{3,})[.!]\s+(?=\p{Lu})(.+)$/u.exec(t);
    return m && wordsIn(m[1]) <= 6 && !/\b(?:rev|pst|pastr|evang|bro|sis|prof|snr|asst|mrs|capt)$/i.test(m[1]) && wordsIn(m[2]) > 3 ? m[1] : t;
  }

  // ── a table's headings ──
  const HEADS = [['no', /^(?:s\/?n|no\.?|#|nos?)$/i], ['len', /^(?:duration|length|mins?|minutes|time allotted|allotted time|allocated time|time \(?mins?\)?|how long)$/i], ['time', /^(?:time|times|start|starts|start time|clock|when|from)$/i], ['end', /^(?:end|ends|end time|finish|to)$/i],
    ['who', /^(?:by|who|led by|leader|person|persons?|responsible|person responsible|minister|ministers|officiating|officiating minister|anchor|anchored by|handler|handled by|name|names|facilitator|led|speaker|in charge|person in charge)$/i],
    ['part', /^(?:item|items|activity|activities|part|parts|programme|program|event|events|segment|segments|order|description|element|what|order of service|details?)$/i], ['notes', /^(?:notes?|remarks?|comments?|song|songs|media|resources?|scripture|text)$/i]];
  const headOf = (t) => (HEADS.find(([, re]) => re.test(tidy(t).replace(/:$/, ''))) || [])[0];
  function headings(row) {
    const kinds = row.map((c) => headOf(c.text));
    return row.length >= 2 && kinds.every(Boolean) && new Set(kinds).size >= 2 ? row.map((c, i) => ({ x: c.x, right: c.right, kind: kinds[i] })) : null;
  }
  const under = (heads, cell) => {
    const over = (h) => Math.min(h.right, cell.right) - Math.max(h.x, cell.x);
    const best = heads.reduce((a, h) => (over(h) > over(a) ? h : a), heads[0]);
    return over(best) > 0 ? best.kind : heads.reduce((a, h) => (Math.abs(h.x - cell.x) < Math.abs(a.x - cell.x) ? h : a), heads[0]).kind;
  };

  // ── one row ──
  function readRow(row, heads) {
    const got = { time: null, end: null, lead: false, len: 0, who: [], texts: [], notes: [], raw: row.map((c) => c.text).join('  '), sure: Math.min(...row.map((c) => c.sure)), x: row[0].x };
    row.forEach((cell, i) => {
      const kind = heads ? under(heads, cell) : null;
      let t = cell.text.trim();
      if (kind === 'no' && /^[\d.)]+$/.test(t)) return;
      if (!i && !heads) t = /^\d{1,2}[.)]\s+\S/.test(t) && !timeAt(t) ? unmark(t) : t.replace(/^[•●▪■◦‣*·>]\s*/, '');
      if (kind === 'len' && /^\d{1,3}$/.test(t)) { got.len = +t; return; }
      const time = kind !== 'len' && kind !== 'who' && !new RegExp(`^(?:${BOOK.source})`, 'i').test(t) ? timeAt(t) : null;
      if (time && kind === 'end') { got.end = time.from; t = time.rest; } else if (time && !got.time) { got.time = time.from; got.end = time.to; got.lead = !got.texts.length; t = time.rest; }
      const long = kind === 'who' ? null : lengthIn(t);
      if (long && !got.len) { got.len = long.len; t = long.rest; }
      // "Welcome 9:00am": a time that ends the line, said as one.
      const last = !got.time && kind !== 'who' && /^(.*?\D)[\s(–—-]+(\d{1,2}(?:[:.]\d{2})?\s*[ap]\.?m\.?|\d{1,2}:\d{2})\)?$/i.exec(t);
      if (last && !versesIn(t).length) { const e = timeAt(last[2]); if (e) { got.time = e.from; t = last[1]; } }
      t = tidy(t);
      if (!t) return;
      if (kind === 'who') got.who.push(t); else if (kind === 'notes') got.notes.push(t); else got.texts.push(t);
    });
    return got;
  }

  // What a row's words say: { name, who, songs, verses }.
  function readWords(got) {
    const verses = [], songs = [], who = [...got.who], names = [];
    let singing = got.texts.some((t) => SINGS.test(t));
    // A table's cell holds a line for each " ; ": the first is the heading, and what follows is kept when it says something short.
    const texts = singing ? got.texts.map(heading) : got.texts.flatMap((t) => t.split(/\s;\s/).map(heading).filter((x, i) => !i || !prose(x)));
    const song = (t) => { const s = songOf(t); if (s && /\p{L}{2}/u.test(s) && !songs.includes(s)) songs.push(s); };
    const listed = (t) => t.split(/\s*(?:[,;•]|\/|\s\+\s)\s*/).forEach((x) => { if (isWho(tidy(x))) who.push(tidy(x)); else song(x); });
    // `after`: the mark before it (':' or '-'), when it follows a part's name. A bare name counts as a person after a dash only.
    const rest = (raw, first, after) => {
      let t = raw;
      const refs = versesIn(t);
      if (refs.length) { verses.push(...refs); t = tidy(t.replace(BOOK, ' ').replace(/\(\s*\)/g, ' ')); }
      const quoted = [...t.matchAll(/["“]([^"“”]{2,60})["”]/g)].map((m) => m[1]);
      if (quoted.length && !SPOKEN.test(got.texts.join(' '))) { quoted.forEach(song); t = tidy(t.replace(/["“][^"“”]{2,60}["”]/g, ' ')); }
      const led = /^(.*?)\s*(?:[-–—(]\s*)?\b(?:led by|by|with)\s+([^()]+?)\)?$/i.exec(t);
      if (led && (isWho(led[2]) || (NAMED.test(led[2]) && !after && /\s/.test(led[2])))) { who.push(tidy(led[2])); t = tidy(led[1]); }
      const paren = /\(([^()]+)\)/.exec(t);
      if (paren && (isWho(paren[1].trim()) || (NAMED.test(paren[1].trim()) && PARTS.test(t.replace(paren[0], ''))))) { who.push(paren[1].trim()); t = tidy(t.replace(paren[0], ' ')); }
      if (!t) return;
      if (!first) { if (isWho(t) || (!singing && after !== ':' && /\s/.test(t) && NAMED.test(t) && !PARTS.test(t))) who.push(t); else if (singing) listed(t); else names.push(t); return; }
      if (isWho(t) && !PARTS.test(t)) who.push(t); else names.push(t);
    };
    texts.forEach((t, i) => {
      // "Hymn – Amazing Grace", "Sermon: Walking by faith", "Welcome - Pastor John": the part, then what is said of it.
      const cut = /^(.{2,60}?)(?:\s*[:|]\s+|\s+[-–—]\s*|\s*[–—]\s+|:$)(.*)$/.exec(t);
      if (!cut || !cut[2]) { rest(t.replace(/:$/, ''), !names.length && !i); return; }
      const [, head, tail] = cut, after = /^\s*[:|]/.test(t.slice(head.length)) ? ':' : '-';
      singing = singing || SINGS.test(head);
      if (isWho(head) && !SINGS.test(head) && PARTS.test(tail)) { who.push(head); rest(tail, true); return; }
      rest(head, !names.length);
      tail.split(/\s+[-–—|]\s+/).forEach((bit, n) => { if (singing || !prose(bit)) rest(bit, false, n ? '-' : after); else verses.push(...versesIn(bit)); });
    });
    got.notes.forEach((t) => rest(t, false));
    const name = tidy(names.shift() || '');
    // More than a name: the subject of a sermon, a note. Kept with the part's name when there is room.
    const more = names.map(tidy).filter(Boolean);
    return { name: name && more.length && `${name}: ${more.join(', ')}`.length <= 60 ? `${name}: ${more.join(', ')}` : name || more.join(', '), who: [...new Set(who.map((w) => w.replace(/^the\s+/i, '')))].join(', '), songs, verses };
  }

  // ── the clock ──
  // Minutes into the day for each time read: a.m. or p.m. from what is written, else from the time before it.
  function clocks(parts) {
    const day = (t, half) => (half === 'pm' && t.hour < 12 ? t.at + 720 : half === 'am' && t.hour === 12 ? t.at - 720 : t.at);
    const timed = parts.filter((p) => p.time);
    let before = null;
    timed.forEach((p, i) => {
      const t = p.time;
      if (t.half) p.at = day(t, t.half);
      else if (before != null) { p.at = t.at; while (p.at < before && p.at + 720 < 1440) p.at += 720; }
      // The first, with nothing written: the half the next written one is in, when that comes after it. Else 1 to 5 is an afternoon.
      else {
        const said = p.end && p.end.half ? p.end : (timed.slice(i + 1).find((q) => q.time.half) || {}).time;
        const both = [t.at, t.hour < 12 ? t.at + 720 : t.at];
        const limit = said && day(said, said.half);
        const near = said && both.filter((x) => x <= limit).pop();
        p.at = near != null ? near : t.hour >= 1 && t.hour <= 5 && !timed.some((q) => q.time.hour > 12) ? t.at + 720 : t.at;
      }
      if (before != null && p.at < before) p.check = 'The time is before the part above it.';
      if (p.end) {
        let e = p.end.half ? day(p.end, p.end.half) : p.end.at;
        while (!p.end.half && e <= p.at && e + 720 < 1440) e += 720;
        if (e > p.at && !p.len) p.len = e - p.at;
      }
      before = p.at;
    });
  }
  const hhmm = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

  function lengths(parts) {
    clocks(parts);
    const first = parts.find((p) => p.at != null);
    parts.forEach((p, i) => {
      if (p.len > 240 && p.end) { p.len = 0; p.check = 'Its end time was hard to read.'; }
      if (p.len || p.at == null || p.aside) return;
      // Up to the next part with a time; parts between them with none share it, and say so.
      let j = i + 1;
      while (j < parts.length && (parts[j].at == null || parts[j].aside)) j += 1;
      if (j < parts.length && parts[j].at > p.at && parts.slice(i + 1, j).every((q) => q.aside)) p.len = parts[j].at - p.at;
      if (p.len > 240) { p.len = 0; p.check = p.check || 'That seems too long for one part.'; }
    });
    let cursor = first ? first.at : null;
    parts.filter((p) => !p.aside).forEach((p) => {
      if (p.at != null && cursor != null && p.at !== cursor && p !== first) p.fixed = hhmm(p.at);   // a gap or an overlap on the page is kept
      if (p.at != null) cursor = p.at;
      cursor = cursor != null && p.len ? cursor + p.len : p.len ? cursor : null;
      if (!p.len && parts.some((q) => q.len)) p.check = p.check || 'No length was given.';
    });
    return first ? hhmm(first.at) : '';
  }

  const NOISE = /^(?:page \d+(?: of \d+)?|\d{1,3}|(?:https?:\/\/|www\.)\S+|\S+@\S+)$/i;
  function titleOf(lines) {
    const best = lines.find((l) => /\b(?:service|sunday|monday|tuesday|wednesday|thursday|friday|saturday|programme|program|vigil|night|christmas|easter|wedding|funeral)\b/i.test(l) && tidy(l.replace(/order of (?:service|worship|events)|programme|program(?:me)?|run ?sheet/gi, ''))) || '';
    return tidy(best.replace(/\b(?:order of (?:service|worship|events)|programme|program|run ?sheet|running order)\b\s*(?:for|of)?/gi, ' ')).slice(0, 40).trim();
  }

  // rows (rowsOf, rowsOfText, or a table's own) → { name, start: 'HH:MM' or '', parts, above, timed, score }, or null when nothing reads.
  // A part: { name, who, len (min), fixed, songs, verses, check ('' or why to look at it), raw, include }. `leftOut`: lines with no time.
  // `clear`: lines start with times, so it is an order of service and nothing else.
  function read(rows) {
    let heads = null, started = false;
    const above = [], got = [];
    for (const row of rows) {
      if (!row.length || NOISE.test(row.map((c) => c.text).join(' ').trim())) continue;
      const h = headings(row);
      if (h) { if (!heads) { above.push(...got.splice(0).map((r) => r.raw)); } heads = h; started = true; continue; }
      const r = readRow(row, heads);
      if (r.texts.length || r.who.length || r.notes.length || r.time) got.push(r);
    }
    // Times at the start of lines are what tells an order of service from notes. Verse numbers ("3:16 For God…", "3:17 …") are no times,
    // and neither is a time or a length said in the middle of body text.
    const leads = got.filter((r) => r.lead), next = leads.filter((r, i) => i && !r.time.half && !leads[i - 1].time.half && r.time.at - leads[i - 1].time.at === 1).length;
    const round = leads.some((r) => r.time.half || r.time.at % 5 === 0), falls = leads.some((r, i) => i && r.time.at < leads[i - 1].time.at);
    const verse = leads.length === 1 ? !round : leads.length > 1 && (next >= (leads.length - 1) / 2 || (!round && falls));
    if (verse) leads.forEach((r) => { r.time = r.end = null; });
    const says = (r) => !!((r.lead && r.time) || ((r.time || r.len) && !prose(r.raw))), timedRows = got.filter(says).length;
    const named = got.filter((r) => PARTS.test(r.raw) && !prose(r.raw)).length, clear = !verse && (leads.length >= 2 || (leads.length === 1 && named >= 2));
    const timed = timedRows >= 2 && (clear || !!heads || timedRows >= 0.3 * got.length);
    const parts = [];
    let baseX = null;
    for (const r of got) {
      const words = readWords(r), text = tidy(r.raw), prev = parts[parts.length - 1];
      const isPart = timed ? says(r) : started || PARTS.test(text) || (prev && !prev.aside && baseX != null && r.x <= baseX + 8 && !words.verses.length);
      if (!started && !isPart) { above.push(text); continue; }
      if (!started && !timed && !words.songs.length && /\border of|programme|\b20\d\d\b|\bservice$/i.test(text)) { above.push(text); continue; }
      started = true;
      const inside = !timed && prev && baseX != null && r.x > baseX + 8;
      if ((isPart && !inside) || !prev) {
        if (baseX == null) baseX = r.x;
        parts.push({ ...words, len: r.len, time: r.time, end: r.end, raw: text, check: r.sure < 0.4 ? 'This was hard to read.' : '' });
        continue;
      }
      // A line of its own under a part: its songs, its scripture, who leads it, the rest of its name.
      const host = prev.aside ? parts.filter((p) => !p.aside).pop() : prev;
      const bare = tidy(unmark(r.texts.concat(r.notes).join(' ')));
      const body = prose(bare);   // what is said under a heading is no part, song or name
      if (words.verses.length && host && words.name.split(' ').length <= 3) host.verses.push(...words.verses);
      else if (host && (isWho(bare) || (!bare && words.who))) host.who = [host.who, words.who || bare].filter(Boolean).join(', ');
      else if (body) { if (host) host.verses.push(...words.verses); }
      else if (host && SINGS.test(host.name) && bare && bare.split(' ').length <= 9 && !PARTS.test(bare.replace(SINGS, ''))) { if (words.who) host.who = [host.who, words.who].filter(Boolean).join(', '); (words.songs.length ? words.songs : [songOf(words.name || bare)]).filter(Boolean).forEach((s) => host.songs.push(s)); }
      else if (host && host === prev && /^\p{Ll}/u.test(bare) && `${host.name} ${bare}`.length <= 60) host.name = `${host.name} ${bare}`;
      else parts.push({ ...words, name: words.name || bare, len: 0, raw: text, aside: true });
    }
    if (!parts.length) return null;
    const start = lengths(parts);
    const said = above.map((l) => /\b(\d{1,2}(?::\d{2})?\s*[ap]\.?m\.?)/i.exec(l)).find(Boolean);
    const known = parts.filter((p) => PARTS.test(p.name)).length;
    // How sure it is that this is an order of service at all: times down the page first, the names of its parts next.
    const score = (timed ? 2 : 0) + (heads ? 1 : 0) + (above.concat(rows[0].map((c) => c.text)).some((l) => /\border of (?:service|worship|events)|run ?sheet|running order\b/i.test(l)) ? 2 : 0) + (known >= 3 && known >= parts.length * 0.4 ? 1 : 0);
    return {
      name: titleOf(above), start: start || (said ? hhmm((() => { const t = timeAt(said[1]).from; return t.half === 'pm' && t.hour < 12 ? t.at + 720 : t.at; })()) : ''), timed, clear, score, above,
      leftOut: parts.filter((p) => p.aside).map((p) => p.name || p.raw),
      parts: parts.filter((p) => !p.aside).map((p) => ({ name: (p.name || p.who || (p.songs[0] ? 'Song' : p.verses.length ? 'Scripture reading' : p.raw)).slice(0, 60).trim(), who: p.name ? p.who.slice(0, 60) : '', len: p.len || 0, fixed: p.fixed || '',
        songs: [...new Set(p.songs)], verses: [...new Set(p.verses)], check: p.check || '', raw: p.raw, include: true })),
    };
  }
  // A sheet can hold more than one service: a heading of its own ("Second Service"), the table's headings again, or the clock written
  // as starting over, once the one before has parts.
  const NEXT = /^(?:the\s+)?(?:order of (?:service|worship)\b.*|(?:\S+\s+){0,4}(?:service|vigil|communion service|programme|program)\b(?:\s*[-–—:(,]?\s*\S+){0,5})$/i;
  function split(rows) {
    const all = [[]];
    let parts = 0, last = null, above = 0;   // `above`: lines since the last part, which belong to the next service's heading
    for (const row of rows) {
      const text = row.map((c) => c.text).join(' ').trim(), got = headings(row) ? null : readRow(row, null), at = got && got.time && got.time.half ? got.time.at % 720 + (got.time.half === 'pm' ? 720 : 0) : null;
      const title = got && !got.len && NEXT.test(text) && (!got.time || /\b(?:first|second|third|fourth|\d(?:st|nd|rd|th)|early|morning|afternoon|evening|night|youth|main)\s+service\b/i.test(text)) && !/\b(?:announce|after|before|during|welcome|closing|opening|pre-?)/i.test(text);
      if (parts >= 2 && (title || !got || (at != null && last != null && at < last - 30))) {
        all.push(title ? [] : all[all.length - 1].splice(all[all.length - 1].length - above));
        parts = 0; last = null; above = 0;
      }
      all[all.length - 1].push(row);
      if (got && (got.time || got.len) && !title) { parts += 1; above = 0; if (at != null) last = at; } else above += 1;
    }
    return all;
  }
  // ── a page that was hard to read ──
  const CHURCH = 'welcome opening closing prayer prayers praise worship choir scripture reading announcements announcement tithes offering offerings sermon message word communion benediction testimonies testimony thanksgiving hymn song ministration dedication altar call intercession countdown service order activity pastor bishop reverend deacon ushers special birthday children sunday first second holy goodness faith'.split(' ');
  // How many letters differ, up to `most`.
  function apart(a, b, most) {
    if (Math.abs(a.length - b.length) > most) return most + 1;
    let row = [...Array(b.length + 1).keys()];
    for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row = next; }
    return row[b.length];
  }
  // A smudged word put right where it is nearly one a service sheet has: "Offenng", "Benedithon", "ch.oir". A word that reads well, or a
  // name, is left: it has to be near one word only, and no nearer another.
  function mendWord(w, slips) {
    const bare = w.replace(/[^\p{L}]/gu, '').toLowerCase();
    if (bare.length < 5 || CHURCH.includes(bare) && !/\p{L}[^\p{L}'’-]\p{L}/u.test(w) && !/\p{Ll}\p{Lu}/u.test(w)) return w;
    const most = Math.min(slips, bare.length > 8 ? 3 : bare.length > 5 ? 2 : 1);
    const near = CHURCH.map((c) => [c, apart(bare, c, most)]).filter(([c, d]) => d <= most && (d < 2 || c[0] === bare[0])).sort((p, q) => p[1] - q[1]);
    if (!near.length || (near[1] && near[1][1] === near[0][1])) return w;
    const good = near[0][0];
    return w.replace(/[\p{L}][\s\S]*[\p{L}]/u, /^[^\p{L}]*\p{Lu}|\p{Ll}\p{Lu}/u.test(w) ? good[0].toUpperCase() + good.slice(1) : good);
  }
  // Only what the reader doubted, and on a page that read well only a word one letter out.
  const mended = (rows, rough) => rows.map((r) => r.map((c) => (c.sure > (rough ? 0.93 : 0.97) ? c : { ...c, text: c.text.replace(/(\p{L}) 8 (?=\p{L})/gu, '$1 & ').replace(/(:.*\p{Ll})\. (?=\p{Lu})/gu, '$1, ').split(' ').map((w) => mendWord(w, rough ? 3 : 1)).join(' ') })));

  // What reading a picture leaves behind, even a clear one: a pen's dash seen as "_" or a quote mark, no space round it, and
  // words run together ("Openingprayer", "PastorAde").
  const JOINED = new RegExp(`^(${CHURCH.join('|')})(${CHURCH.join('|')})$`, 'i');
  const parted = (w) => { const two = JOINED.exec(w); return two ? `${two[1]} ${two[2]}` : w.replace(/(\p{Ll}{2})(?<!Mac)(?=\p{Lu}\p{Ll})/gu, '$1 '); };
  const tidied = (rows) => rows.map((r) => r.map((c, i) => {
    let t = c.text.replace(/\s*(?:\s[_"“”~•]|_)\s*(?=\p{L})/gu, ' - ').replace(/(\p{L})\s?- (?=\p{L})/gu, '$1 - ').replace(/(\p{L})\s?&\s?(?=\p{L}{2})/gu, '$1 & ').replace(/\b(praise|tithes?|prayers?|hymns?) [g8§] (?=\p{L})/giu, '$1 & ');
    if ((t.match(/["“”]/g) || []).length === 1) t = t.replace(/(\p{L})["“”]\s+(?=\p{L})/u, '$1 - ');
    t = t.split(' ').map(parted).join(' ').replace(/\b([A-Z][a-z]{3,})-(?=(?:MC|Choir|Ushers|Pastor|Pst|Rev|Bishop|Apostle|Evangelist|Prophet|Deacon(?:ess)?|Elder|Minister|Dr|Bro(?:ther)?|Sis(?:ter)?|All)\b)/, '$1 - ');
    return { ...c, text: i === 0 || /^\p{Lu}/u.test(t) ? t.replace(/^((?:\d[\d:.\s–-]*(?:[ap]\.?m\.?)?\s+)?)(\p{Ll})/iu, (_, n, l) => n + l.toUpperCase()) : t };
  }));

  // Every order of service on the sheet, in turn; a bit of the page with no parts of its own is left out.
  function readAll(rows) {
    const found = split(rows).map(read).filter(Boolean), good = found.filter((o) => o.parts.filter((p) => p.include).length >= 2);
    const list = good.length > 1 ? good : [read(rows)].filter(Boolean), seen = new Set();
    list.forEach((o, i) => { if (!o.name && list.length > 1) o.name = `Service ${i + 1}`; while (seen.has(o.name) && o.name) o.name = `${o.name.replace(/ \d$/, '')} ${i + 1}`; seen.add(o.name); });
    return list;
  }
  const isOrder = (order) => !!order && (order.clear ? order.parts.length >= 2 : order.score >= 2 && order.parts.length >= 3);

  // A Word file's text in rows: each row of a table with its cells, each line outside one.
  function rowsOfWord(xml) {
    const said = (x) => x.replace(/<w:tab\/>/g, '\t').replace(/<w:br\/>|<\/w:p>/g, '\n').replace(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<[^>]+>/g, (_, t) => t || '')
      .replace(/&(lt|gt|quot|apos|amp|#\d+);/g, (all, e) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[e] || String.fromCodePoint(+e.slice(1))));
    const rows = [], BIT = /<w:tr\b[\s\S]*?<\/w:tr>|<w:p\b(?:[^>]*\/>|[\s\S]*?<\/w:p>)/g;
    for (const [bit] of xml.matchAll(BIT)) {
      if (!bit.startsWith('<w:tr')) { const [line] = rowsOfText(said(bit).replace(/\n/g, ' ')); if (line) { if (bit.includes('<w:numPr>') && /w:ilvl w:val="[1-9]/.test(bit)) line[0].x = 40; rows.push(line); } continue; }
      const cells = [...bit.matchAll(/<w:tc\b[\s\S]*?<\/w:tc>/g)].map(([c], i) => ({ text: said(c).replace(/\s*\n\s*/g, ' ; ').replace(/^[\s;]+|[\s;]+$/g, '').replace(/\t/g, ' '), x: 100 * i, right: 100 * i + 90, sure: 1 })).filter((c) => c.text);
      if (cells.length) rows.push(cells);
    }
    return rows;
  }

  // The colour each part is to have, out of "blue for worship, red for the sermon, the rest purple". `names`: the parts';
  // `colourIn`: text to a colour or null. An array beside `names` (null: not said), or null when no colour was said at all.
  function coloursFor(text, names, colourIn) {
    const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const said = String(text || '').split(/[,;.\n]|\band\b|\bthen\b|\bbut\b/i).map((t) => ({ t: plain(t), colour: colourIn(t) }));
    if (!said.some((s) => s.colour)) return null;
    const EXTRA = new Set('mood moods for the in with to make it on all every each part parts please use during of a and rest others other everything else service background colour color'.split(' '));
    const out = names.map(() => null), loose = [];
    let rest = null, last = null;
    for (const s of said) {
      const words = s.t.split(' ').filter((w) => w.length > 2 && !EXTRA.has(w) && !colourIn(w));
      const hits = names.map((n, i) => (words.some((w) => plain(n).split(' ').some((x) => x === w || (w.length > 4 && (x.startsWith(w.slice(0, 5)) || w.startsWith(x.slice(0, 5)) && x.length > 4)))) ? i : -1)).filter((i) => i >= 0);
      const colour = s.colour || (hits.length ? last : null);   // "blue for worship and prayer"
      if (!colour) continue;
      last = colour;
      if (/\b(?:rest|others?|everything|all|every|each)\b/.test(s.t)) rest = colour;
      else if (hits.length) hits.forEach((i) => { out[i] = colour; });
      else if (!words.length) loose.push(colour);
    }
    // Colours said on their own go to the parts in turn; one alone is for them all.
    let n = 0;
    return out.map((c) => c || rest || (loose.length ? loose[n++ % loose.length] : null));
  }

  const churchy = (t) => String(t).toLowerCase().split(/[^\p{L}]+/u).some((w) => w.length > 3 && !/^(?:first|second|order|activity|faith)$/.test(w) && CHURCH.includes(w));
  const api = { churchy, versesIn, rowsOf, rowsOfText, rowsOfWord, mended, tidied, read, readAll, isOrder, coloursFor };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KairoOrderRead = api;
})(typeof window !== 'undefined' ? window : globalThis);
