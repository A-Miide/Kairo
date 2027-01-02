// KAIRO — sermon slides: a sermon document made into a designed, editable deck (Phase 1, v1).
//
// docs/handover/slides-phase1-spec.md is the brief. In short:
//   - The design is made once, by hand, here: five layouts and six colour sets ("looks"). Kairo only
//     fills them with the sermon's words. It never invents a layout, a colour, a font or a word.
//   - The preacher's words, never Kairo's, and all of them: text too long for one slide goes on the next
//     ("Point 3 of 9 · 2 of 2"), never cut, and the whole line is kept in the slide's notes.
//   - Scripture appears as reference chips written out the same way ("Romans 4:16–21"); the verses
//     go up live from Kairo's Bible when they're read.
//   - Restraint: one accent colour (label, rule, chips), two fonts, 5% safe margins.
//   - Every slide is made of the slide editor's own layers (text and shapes), so it is edited exactly
//     like one built by hand: retype, restyle, move.
//
// Reading: a Word file (.docx is a zip of XML; read here, in the page) or pasted text becomes an
// outline: header lines, points (list paragraphs) with the references after their dash, the typed
// verses under them (kept out of the slides), short lines between parts (sections), a last short
// line (the closing). Recognised from layout, not from any one document's words.
(function () {
  'use strict';
  const Parts = (typeof window !== 'undefined' && window.KairoSermonParts) || require('./sermon_parts.js');   // eslint-disable-line global-require

  const W = 1920, H = 1080;
  const M = 120;                       // left/right margin (over the 5% safe area)
  const LONG_TEXT_WORDS = 24;          // past this a slide is a passage, not a headline
  const LONG_FLOOR_PX = 38;            // the smallest a passage goes (still readable on a 1080p screen)
  const MIN_HEADLINE_PX = 60;          // readable from the back row on a 1080p slide

  // ── the looks: colour sets made by hand ─────────────────────────────────────────────────────────
  // Each is one colour world: a deep background and a second tone of the same hue for gradients,
  // one text colour and one accent, a display face and a reading face. Colours are chosen so text
  // clears 4.5:1 and the accent 3:1 on both background tones (checked by kitWarnings and the tests).
  const KITS = [
    { id: 'ember', name: 'Ember', bg: '#160A08', bg2: '#6B2313', text: '#FBF1E6', accent: '#F4A85F',
      display: { family: 'Montserrat', weight: 800, width: 0.62 }, body: { family: 'Inter' } },
    { id: 'midnight', name: 'Midnight', bg: '#090C21', bg2: '#2A2878', text: '#EEF0FF', accent: '#9CCBFF',
      display: { family: 'Playfair Display', weight: 700, width: 0.52 }, body: { family: 'Inter' } },
    { id: 'evergreen', name: 'Evergreen', bg: '#0A1712', bg2: '#22503A', text: '#F2EFE3', accent: '#DCC27A',
      display: { family: 'EB Garamond', weight: 600, width: 0.46 }, body: { family: 'Manrope' } },
    { id: 'lagoon', name: 'Lagoon', bg: '#041B21', bg2: '#0C5560', text: '#EAFAF7', accent: '#F3CA6E',
      display: { family: 'Raleway', weight: 800, width: 0.58 }, body: { family: 'Inter' } },
    { id: 'graphite', name: 'Graphite', bg: '#0E0E10', bg2: '#2C2C31', text: '#FFFFFF', accent: '#FF8A65',
      display: { family: 'Archivo Black', weight: 400, width: 0.66 }, body: { family: 'Inter' } },
    { id: 'linen', name: 'Linen', bg: '#F5EEE4', bg2: '#E8CDB7', text: '#2A1C15', accent: '#A9432A',
      display: { family: 'Cormorant Garamond', weight: 700, width: 0.44 }, body: { family: 'Manrope' } },
    // From the owner's reference palette cards (their exact codes, Nov 2026). Each is one tonal
    // ladder; `ramp` is the run of its steps that stays readable behind the text, which the
    // backgrounds blend through.
    { id: 'rose', name: 'Sunset', bg: '#1D1A39', bg2: '#662549', ramp: ['#1D1A39', '#451952', '#662549'], text: '#E8BCB9', accent: '#F39F5A',
      display: { family: 'Fraunces', weight: 700, width: 0.55 }, body: { family: 'Inter' } },
    { id: 'crimson', name: 'Crimson Night', bg: '#161E2F', bg2: '#384358', ramp: ['#161E2F', '#242F49', '#384358'], text: '#F6F1EE', accent: '#FFA586',
      display: { family: 'Bebas Neue', weight: 400, width: 0.42 }, body: { family: 'Inter' } },
    { id: 'mint', name: 'Forest Mint', bg: '#051F20', bg2: '#235347', ramp: ['#051F20', '#0B2B26', '#163832', '#235347'], text: '#DAF1DE', accent: '#8EB69B',
      display: { family: 'DM Serif Display', weight: 400, width: 0.5 }, body: { family: 'Manrope' } },
    { id: 'plum', name: 'Plum Peach', bg: '#3A0353', bg2: '#804A8A', ramp: ['#2A023C', '#3A0353', '#804A8A'], text: '#FFF4E8', accent: '#F8D299',
      display: { family: 'Poppins', weight: 800, width: 0.62 }, body: { family: 'Inter' } },
    { id: 'ocean', name: 'Deep Ocean', bg: '#03071A', bg2: '#0F3065', ramp: ['#03071A', '#06163A', '#0F3065'], text: '#EAF3FF', accent: '#6AAEEA',
      display: { family: 'Space Grotesk', weight: 700, width: 0.58 }, body: { family: 'Inter' } },
    { id: 'sky', name: 'Sky', bg: '#04202E', bg2: '#0A3C55', ramp: ['#04202E', '#0A3C55', '#0F5E83'], text: '#E1F2FA', accent: '#98D5EE',
      display: { family: 'Montserrat', weight: 800, width: 0.62 }, body: { family: 'Inter' } },
    { id: 'honey', name: 'Honey', bg: '#2E2507', bg2: '#5A4A0D', ramp: ['#2E2507', '#5A4A0D', '#7A5E12'], text: '#FFF3D8', accent: '#E8B84A',
      display: { family: 'Fraunces', weight: 600, width: 0.53 }, body: { family: 'Manrope' } },
    { id: 'lavender', name: 'Lavender', bg: '#F5EBFA', bg2: '#E7DBEF', ramp: ['#F5EBFA', '#E7DBEF'], text: '#49225B', accent: '#6E3482',
      display: { family: 'Poppins', weight: 700, width: 0.6 }, body: { family: 'Inter' } },
    // Sampled from the owner's reference slides, for the layouts made after them.
    { id: 'redcard', name: 'Red Card', bg: '#720B0C', bg2: '#8F0505', text: '#F7F7F7', accent: '#D10203', accentOn: ['#F7F7F7'],
      display: { family: 'Montserrat', weight: 800, width: 0.62 }, body: { family: 'Montserrat' } },
    { id: 'royal', name: 'Royal Blue', bg: '#0136A0', bg2: '#1B62B0', text: '#FFFFFF', accent: '#8FC5F3', accentOn: ['#0141AA'],
      display: { family: 'Anton', weight: 400, width: 0.5 }, body: { family: 'Montserrat' } },
    { id: 'night', name: 'Night Worship', bg: '#031A5A', bg2: '#071664', ramp: ['#020C3A', '#031A5A', '#0B2A8C'], text: '#FAFBFD', accent: '#9DB4FF',
      // The base stays dark; depth comes from one shaft of light and visible noise. The light's edges
      // run down to the right at about 36° (the owner's own lines over the reference): deepest navy
      // left of the lower line, the darker part of the light (#061853) between, light beyond the upper.
      sweep: { angle: 36, stops: [{ pos: 0, color: '#020B36' }, { pos: 40, color: '#041243' }, { pos: 54, color: '#061853' },
        { pos: 66, color: '#0B1D7A' }, { pos: 74, color: '#1E3C9E' }, { pos: 80, color: '#3157C1' }, { pos: 90, color: '#6B96E6' },
        { pos: 100, color: '#88B2EA' }] },
      grain: 'strong',
      glows: [],
      display: { family: 'Inter', weight: 800, width: 0.56 }, body: { family: 'Inter' } },
    { id: 'lime', name: 'Lime Black', bg: '#000000', bg2: '#0B0B0B', text: '#FFFFFF', accent: '#D5F228',
      display: { family: 'Anton', weight: 400, width: 0.5 }, body: { family: 'Inter' } },
    // Sampled from the owner's four reference decks (23 Nov 2026), one look for each.
    { id: 'layered', name: 'Layered', bg: '#111111', bg2: '#572613', ramp: ['#111111', '#201511', '#572613', '#AC4015', '#F8571D'], text: '#FFFFFF', accent: '#FF551A', textOn: ['#111111', '#201511', '#572613'],
      display: { family: 'Space Grotesk', weight: 500, width: 0.56 }, body: { family: 'Inter' } },
    { id: 'halo', name: 'Halo', bg: '#0C1117', bg2: '#1D2630', ramp: ['#0C1117', '#1D2630', '#2B4565'], text: '#FFFFFF', accent: '#66A4E9',
      display: { family: 'Manrope', weight: 600, width: 0.56 }, body: { family: 'Inter' } },
    { id: 'mintdeck', name: 'Mint', bg: '#2C2E2E', bg2: '#303030', ramp: ['#043B2D', '#2E9B68', '#4AC46C', '#BCE8C2'], text: '#FFFFFF', accent: '#76FCA7', textOn: ['#2C2E2E', '#303030', '#043B2D'],
      display: { family: 'Inter', weight: 700, width: 0.56 }, body: { family: 'Inter' } },
    { id: 'crimsonarc', name: 'Crimson Arc', bg: '#090A0E', bg2: '#280D14', ramp: ['#090A0E', '#280D14', '#5D1320', '#7F1826'], text: '#FFFFFF', accent: '#C62036', accentOn: ['#FFFFFF'],
      display: { family: 'Montserrat', weight: 300, width: 0.6 }, body: { family: 'Inter' } },
  ];
  // How the background is drawn from a look's two tones. All quiet; none adds anything to look at.
  const BACKGROUNDS = [
    { id: 'glow', name: 'Glow' },        // the second tone as a soft light from the top-left corner
    { id: 'gradient', name: 'Gradient' }, // the two tones, corner to corner
    { id: 'solid', name: 'Solid' },
  ];
  // Where the words sit: at the left with the point's number quiet on the right; centred; or in a
  // band along the bottom over whatever is behind (a camera, a video).
  const LAYOUTS = [
    { id: 'left', name: 'Left' },
    { id: 'centred', name: 'Centred' },
    { id: 'lower', name: 'Lower third' },
    { id: 'split', name: 'Split' },
    { id: 'editorial', name: 'Editorial' },
    { id: 'statement', name: 'Statement' },
    { id: 'card', name: 'Card' },
    { id: 'quote', name: 'Quote' },
    { id: 'badge', name: 'Badge card' },
    { id: 'worthy', name: 'Worthy' },
    { id: 'glow', name: 'Light' },     // not "Glow": that's a background's name
    { id: 'layered', name: 'Layered' },
    { id: 'halo', name: 'Halo' },
    { id: 'swoosh', name: 'Swoosh' },
    { id: 'arc', name: 'Arc' },
  ];
  // The designs a deck is chosen from: each a look with the layout and background that suit it, so
  // one pick sets all three. Every look has one; the four from the owner's reference slides keep the
  // layout made for them.
  const DESIGNS = [
    { kit: 'ember', layout: 'left', style: 'glow' }, { kit: 'midnight', layout: 'centred', style: 'glow' },
    { kit: 'evergreen', layout: 'quote', style: 'gradient' }, { kit: 'lagoon', layout: 'lower', style: 'gradient' },
    { kit: 'graphite', layout: 'split', style: 'solid' }, { kit: 'linen', layout: 'editorial', style: 'solid' },
    { kit: 'rose', layout: 'card', style: 'gradient' }, { kit: 'crimson', layout: 'statement', style: 'glow' },
    { kit: 'mint', layout: 'left', style: 'gradient' }, { kit: 'plum', layout: 'centred', style: 'glow' },
    { kit: 'ocean', layout: 'split', style: 'gradient' }, { kit: 'sky', layout: 'lower', style: 'glow' },
    { kit: 'honey', layout: 'editorial', style: 'gradient' }, { kit: 'lavender', layout: 'card', style: 'solid' },
    { kit: 'redcard', layout: 'badge', style: 'solid' }, { kit: 'royal', layout: 'worthy', style: 'gradient' },
    { kit: 'night', layout: 'glow', style: 'glow' }, { kit: 'lime', layout: 'statement', style: 'solid' },
    { kit: 'layered', layout: 'layered', style: 'gradient' }, { kit: 'halo', layout: 'halo', style: 'glow' },
    { kit: 'mintdeck', layout: 'swoosh', style: 'gradient' }, { kit: 'crimsonarc', layout: 'arc', style: 'solid' },
  ];
  const layoutOf = (id) => (LAYOUTS.some(l => l.id === id) ? id : 'left');
  const kitById = (id) => KITS.find(k => k.id === id) || KITS[0];
  // A look with the operator's own colours over it: { bg, bg2, text, accent }, any of them.
  function withColors(kit, colors) {
    const own = Object.fromEntries(Object.entries(colors || {}).filter(([k, v]) => ['bg', 'bg2', 'text', 'accent'].includes(k) && /^#[0-9a-f]{6}$/i.test(v)));
    if (!Object.keys(own).length) return kit;
    const mixed = { ...kit, ...own };
    if (own.bg || own.bg2) delete mixed.ramp;     // the look's own ladder no longer matches
    return mixed;
  }

  // ── colour ──────────────────────────────────────────────────────────────────────────────────────
  const HEX = /^#?([0-9a-f]{6})$/i;
  const rgb = (hex) => { const m = HEX.exec(String(hex || '')); const n = m ? parseInt(m[1], 16) : 0; return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };
  const luminance = (hex) => { const f = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)); const [r, g, b] = rgb(hex).map(f); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

  function kitWarnings(kit) {
    const out = [];
    const tones = [kit.bg, kit.bg2, ...(kit.ramp || [])];
    // A look whose ramp ends in a glow (Layered, Mint) is checked on the tones its words sit on.
    for (const bg of kit.textOn || tones) {
      if (contrast(kit.text, bg) < 4.5) { out.push('The text colour is hard to read on the background.'); break; }
    }
    // A look whose accent only ever sits on a card (Red Card) is checked against the card.
    for (const bg of kit.accentOn || kit.textOn || tones) {
      if (contrast(kit.accent, bg) < 3) { out.push('The accent colour is hard to see on the background.'); break; }
    }
    return out;
  }

  // ── books and references ────────────────────────────────────────────────────────────────────────
  const BOOKS = ['Genesis', 'Exodus', 'Leviticus', 'Numbers', 'Deuteronomy', 'Joshua', 'Judges', 'Ruth', '1 Samuel', '2 Samuel',
    '1 Kings', '2 Kings', '1 Chronicles', '2 Chronicles', 'Ezra', 'Nehemiah', 'Esther', 'Job', 'Psalms', 'Proverbs', 'Ecclesiastes',
    'Song of Solomon', 'Isaiah', 'Jeremiah', 'Lamentations', 'Ezekiel', 'Daniel', 'Hosea', 'Joel', 'Amos', 'Obadiah', 'Jonah', 'Micah',
    'Nahum', 'Habakkuk', 'Zephaniah', 'Haggai', 'Zechariah', 'Malachi', 'Matthew', 'Mark', 'Luke', 'John', 'Acts', 'Romans',
    '1 Corinthians', '2 Corinthians', 'Galatians', 'Ephesians', 'Philippians', 'Colossians', '1 Thessalonians', '2 Thessalonians',
    '1 Timothy', '2 Timothy', 'Titus', 'Philemon', 'Hebrews', 'James', '1 Peter', '2 Peter', '1 John', '2 John', '3 John', 'Jude', 'Revelation'];
  // Short forms a prefix or the consonants can't settle on their own.
  const ALIASES = { jn: 'John', jhn: 'John', joh: 'John', mk: 'Mark', mak: 'Mark', mrk: 'Mark', lk: 'Luke', luk: 'Luke', mt: 'Matthew',
    mat: 'Matthew', ps: 'Psalms', psa: 'Psalms', pss: 'Psalms', psm: 'Psalms', pr: 'Proverbs', prv: 'Proverbs', pro: 'Proverbs', jud: 'Judges',
    jdg: 'Judges', judg: 'Judges', phil: 'Philippians', php: 'Philippians', phl: 'Philippians', phm: 'Philemon', philem: 'Philemon',
    song: 'Song of Solomon', sos: 'Song of Solomon', sng: 'Song of Solomon', ss: 'Song of Solomon', ecc: 'Ecclesiastes', eccl: 'Ecclesiastes',
    qoh: 'Ecclesiastes', jas: 'James', jam: 'James', jos: 'Joshua', jsh: 'Joshua', jon: 'Jonah', jnh: 'Jonah', jer: 'Jeremiah', jr: 'Jeremiah',
    ez: 'Ezekiel', eze: 'Ezekiel', ezk: 'Ezekiel', hab: 'Habakkuk', zep: 'Zephaniah', zeph: 'Zephaniah', zec: 'Zechariah', zech: 'Zechariah',
    mal: 'Malachi', am: 'Amos', ob: 'Obadiah', na: 'Nahum', nah: 'Nahum', hag: 'Haggai', ge: 'Genesis', gn: 'Genesis', ex: 'Exodus',
    lv: 'Leviticus', nu: 'Numbers', nm: 'Numbers', dt: 'Deuteronomy', ru: 'Ruth', ne: 'Nehemiah', es: 'Esther', est: 'Esther',
    is: 'Isaiah', isa: 'Isaiah', la: 'Lamentations', lam: 'Lamentations', da: 'Daniel', dn: 'Daniel', ho: 'Hosea', jl: 'Joel',
    mi: 'Micah', mic: 'Micah', ac: 'Acts', act: 'Acts', ro: 'Romans', rm: 'Romans', rom: 'Romans', ga: 'Galatians', gal: 'Galatians',
    eph: 'Ephesians', col: 'Colossians', ti: 'Titus', tit: 'Titus', he: 'Hebrews', heb: 'Hebrews', re: 'Revelation', rev: 'Revelation',
    rv: 'Revelation', co: 'Corinthians', cor: 'Corinthians', th: 'Thessalonians', thes: 'Thessalonians', thess: 'Thessalonians',
    ti_: 'Timothy', tim: 'Timothy', pe: 'Peter', pet: 'Peter', sa: 'Samuel', sam: 'Samuel', ki: 'Kings', kgs: 'Kings', ch: 'Chronicles',
    chr: 'Chronicles', chron: 'Chronicles', phi: 'Philippians' };
  const consonants = (s) => s.replace(/[aeiou]/g, '');
  // A book as written in a document ("Rom.", "Jhn", "1 Cor", "Judg") to its full name, or null.
  function bookName(raw) {
    const m = /^([1-3])?\s*([A-Za-z]+(?:\s+of\s+[A-Za-z]+)?)\.?$/.exec(String(raw || '').trim());
    if (!m) return null;
    const num = m[1] || '';
    const word = m[2].toLowerCase().replace(/\s+/g, ' ');
    const named = (name) => {
      if (!name) return null;
      const full = num ? `${num} ${name}` : name;
      return BOOKS.includes(full) ? full : (!num && BOOKS.includes(name) ? name : null);
    };
    if (ALIASES[word]) return named(ALIASES[word]);
    const pool = BOOKS.filter(b => /^[1-3] /.test(b) === !!num).map(b => b.replace(/^[1-3] /, ''));
    const lower = [...new Set(pool)];
    const exact = lower.find(b => b.toLowerCase() === word);
    if (exact) return named(exact);
    const prefix = lower.filter(b => b.toLowerCase().startsWith(word));
    if (word.length >= 2 && prefix.length === 1) return named(prefix[0]);
    const skel = lower.filter(b => consonants(b.toLowerCase().replace(/ /g, '')).startsWith(consonants(word)));
    if (word.length >= 3 && skel.length === 1) return named(skel[0]);
    return null;
  }
  // One reference as written ("Rom. 4:16-21", "Judg.6:1-16", "Isa. 8:18 –", "Mak. 16:15-16, 20") to
  // the way every chip is written ("Romans 4:16–21"); null when it isn't one.
  function normaliseRef(raw) {
    const s = String(raw || '').replace(/\[[^\]]*\]/g, '').replace(/[–—-]\s*$/, '').trim();
    const m = /^([1-3]?\s*[A-Za-z]+(?:\s+of\s+[A-Za-z]+)?)\.?\s*(\d+)(?:\s*:\s*(\d+(?:\s*[-–]\s*\d+)?(?:\s*,\s*\d+(?:\s*[-–]\s*\d+)?)*))?/.exec(s);
    if (!m) return null;
    let book = bookName(m[1]);
    if (!book) return null;
    const chapter = m[2];
    const verses = m[3] ? m[3].replace(/\s*[-–]\s*/g, '–').replace(/\s*,\s*/g, ', ') : '';
    if (book === 'Psalms' && !/[–,]/.test(verses) && verses) book = 'Psalm';
    if (book === 'Psalms' && !verses) book = 'Psalm';
    return verses ? `${book} ${chapter}:${verses}` : `${book} ${chapter}`;
  }

  // ── reading a document ──────────────────────────────────────────────────────────────────────────
  const wordCount = (t) => String(t || '').trim().split(/\s+/).filter(Boolean).length;
  const decodeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');

  // "I Jn. 3:8" and "II Tim 1:7" are 1 John and 2 Timothy: a Roman number before a book that has numbered letters, and a verse.
  const numberedBooks = (text) => String(text || '').replace(/(^|[\s(\[/;,–—-])(I{1,3})\s+(?=([A-Z][a-z]{1,12})\.?\s*\d{1,3}\s*:)/g,
    (all, before, roman, book) => (bookName(`${roman.length} ${book}`) ? `${before}${roman.length} ` : all));

  // ── paragraphs ─────────────────────────────────────────────────────────────────────────────────
  // A paragraph: { text, list, family, level, heading }. `family` is the kind of marker it began with
  // ('num' 1. 1) (1), 'roman' II., 'alpha' B), 'word' "Point 3:", 'bullet' • or a dash, or 'list' for
  // a Word list, whose marker isn't in the text); `level` is a Word list's depth; `heading` a line set
  // apart as a heading (a Word heading style, a short bold line, a short line in capitals).
  const NUMBER_NAMES = 'one two three four five six seven eight nine ten eleven twelve'.split(' ');
  function markerOf(line) {
    let m;
    if ((m = /^(?:main\s+|key\s+)?(?:point|pt|step|reason|lesson|principle|truth|key)\s*(?:no\.?\s*)?(\d{1,2}|[a-z]{3,6})\s*[:.\-–—)]?\s+(\S.*)$/i.exec(line)) && (/^\d/.test(m[1]) || NUMBER_NAMES.includes(m[1].toLowerCase()))) return { family: 'word', text: m[2] };
    if ((m = /^\(?(\d{1,2})(?:[.)]|:(?=\s))\s*(\S.*)$/.exec(line))) return { family: 'num', num: +m[1], text: m[2] };
    if ((m = /^\(?([IVXLC]{2,6}|I|[ivxlc]{2,6}|i)[.)]\s+(\S.*)$/.exec(line))) return { family: /[A-Z]/.test(m[1]) ? 'roman' : 'roman-small', num: Parts.romanValue(m[1]), text: m[2] };
    if ((m = /^\(?([A-Za-z])[.)]\s+(\S.*)$/.exec(line))) return { family: 'alpha', num: m[1].toLowerCase().charCodeAt(0) - 96, letter: m[1], text: m[2] };
    // "Firstly, …" "Second: …": spoken numbering (kept only when there are two or more, see marked).
    if ((m = /^(first|second|third|fourth|fifth|sixth|seventh|last|final)(?:ly)?\s*(?:point\s*)?[,:]\s*(\S.*)$/i.exec(line))) return { family: 'spoken', num: null, text: m[2].charAt(0).toUpperCase() + m[2].slice(1) };
    if ((m = /^(?:[•●▪◦‣*]|[–—-])\s+(\S.*)$/.exec(line))) return { family: 'bullet', text: m[1] };
    return null;
  }
  // A short line in capitals ("FAITH PLEASES GOD"): a heading, not a sentence.
  function capsHeading(text) {
    const letters = text.replace(/[^A-Za-z]/g, '');
    return letters.length >= 4 && wordCount(text) <= 12 && letters === letters.toUpperCase();
  }

  // The paragraphs of a Word document's XML: their words, and whether Word lists them.
  function docxParagraphs(xml) {
    const out = [];
    const P = /<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g;
    let m, gap = 0;
    while ((m = P.exec(xml))) {
      const body = m[1] || '';
      const style = (/<w:pStyle\b[^>]*w:val="([^"]+)"/.exec(body) || [])[1] || '';
      const text = body
        .replace(/<w:tab\/>/g, ' ').replace(/<w:br\/>/g, ' ')
        .replace(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<[^>]+>/g, (_, t) => (t != null ? decodeXml(t) : ''))
        .replace(/\s+/g, ' ').trim();
      if (!text) { gap += 1; continue; }
      const numbered = body.includes('<w:numPr>');
      const list = numbered || /^listparagraph/i.test(style);
      const level = +((/<w:ilvl\b[^>]*w:val="(\d+)"/.exec(body) || [])[1] || 0);
      // Every run bold: set apart as a heading when short.
      const runs = body.match(/<w:r\b[\s\S]*?<\/w:r>/g) || [];
      const bold = runs.length > 0 && runs.every(r => !/<w:t[ >]/.test(r) || /<w:b\/>|<w:b w:val="(?:1|true)"\/>/.test(r));
      const heading = /^(?:heading\d|title|subtitle)/i.test(style) || (!list && bold && wordCount(text) <= 12 && !/[.?!]$/.test(text));
      out.push({ text: numberedBooks(text), list, numbered, family: list ? 'list' : null, level, heading, bold, gap });
      gap = 0;
    }
    // Word's list style without a number or bullet, beside lines that have one, is only an indent: a point if it names its
    // scriptures the way the points do, else a line between them ("But to enjoy these blessings").
    if (out.some(p => p.numbered)) for (const p of out) if (p.list && !p.numbered && !splitStatement(p.text).refs.length) { p.list = false; p.family = null; }
    return out;
  }

  // Lines typed with a marker ("1." "2)" "II." "B)" "•" "-" "Point 3:" "Firstly,") become list paragraphs, the marker taken off.
  // A number that is the next verse of the reference above it ("Isaiah 8:18" then "18. Behold …") is a verse, not a point.
  function marked(paras) {
    let verse = null, roman = null, point = 0;
    const out = paras.map((p) => {
      const ref = refsOnly(p.text) || (inlineVerse(p.text) ? [inlineVerse(p.text).raw] : null);
      if (ref) { verse = +((/:\s*(\d+)/.exec(ref[ref.length - 1]) || [])[1] || 1) + (refsOnly(p.text) ? 0 : 1); return p; }
      let m = markerOf(p.text);
      if (m && m.family === 'num' && m.num === verse && m.num !== point + 1) { verse += 1; return p; }
      if (!m) return p;
      // "V." and "X." are letters by themselves; after "IV." and "IX." they are the next number.
      if (m.letter && roman && Parts.romanValue(m.letter) === roman.num + 1) m = { family: roman.family, num: roman.num + 1, text: m.text };
      if (/^roman/.test(m.family)) roman = m;
      if (m.family === 'num') point = m.num;
      verse = null;
      return { ...p, text: m.text.trim(), list: true, family: m.family, num: m.num, heading: false, typed: p.text };
    });
    const spoken = out.filter(p => p.family === 'spoken').length;
    return spoken === 1 ? out.map((p, i) => (p.family === 'spoken' ? paras[i] : p)) : out;
  }

  // Pasted text. Notes written in Markdown keep their headings ("## Conclusion") and lose the marks.
  function textParagraphs(text) {
    let gap = 0;
    const out = [];
    for (const raw of String(text || '').replace(/\r/g, '').split(/\n/)) {
      const md = /^\s*#{1,6}\s+/.test(raw);
      const l = raw.trim().replace(/^#{1,6}\s+/, '').replace(/(\*\*|__)(?=\S)(.+?)\1/g, '$2').trim();
      if (!l || /^(?:[-*_=]\s*){3,}$/.test(l)) { gap += 1; continue; }
      out.push({ text: numberedBooks(l), list: false, family: null, level: 0, heading: md || capsHeading(l), gap });
      gap = 0;
    }
    return marked(out);
  }

  // ── scriptures in a line ───────────────────────────────────────────────────────────────────────
  // The references written after a point's words ("Rom. 4:16-21/Heb. 11:17-19 / Gen. 22:1-18"); a bare
  // verse number after a slash ("Mak. 16:15-16/20") is a verse of the same chapter.
  // Two written side by side ("Rom. 4:16-21 Heb. 11:17-19", "Rom. 4:16, 1 Cor. 3:6") are two scriptures.
  const SIDE_BY_SIDE = /(:\s*\d{1,3}(?:\s*[-–—,]\s*(?![1-3]\s?[A-Z])\d{1,3})*)(?:\s*(?:,|&|\band\b))?\s+(?=(?:(?:[1-3]|I{1,3})\s?)?[A-Z][A-Za-z]{1,12}(?: of [A-Z][a-z]+)?\.?\s?\d{1,3}\s*:)/g;
  function refsIn(text) {
    const out = [];
    for (const raw of String(text || '').replace(SIDE_BY_SIDE, '$1; ').split(/[\/;]/)) {
      const part = raw.replace(/[\s–—-]+$/, '').trim();
      if (!part) continue;
      if (/^\d+(?:\s*[-–]\s*\d+)?$/.test(part) && out.length) out[out.length - 1] += ', ' + part;
      else out.push(part);
    }
    return out;
  }
  // A statement and the references after it, after a dash ("Daniel had to … – Dan. 6:10-23") or in
  // brackets at the end ("Daniel had to … (Dan. 6:10-23)").
  function splitStatement(text) {
    const dash = /\s+[–—-]\s*(?=(?:[1-3] ?)?[A-Z][a-z]{1,12}(?: of [A-Z][a-z]+)?\.? ?\d)/g;
    let m;
    while ((m = dash.exec(text))) {
      const rest = text.slice(m.index + m[0].length);
      const refs = refsIn(rest);
      if (refs.length && normaliseRef(refs[0])) return { statement: text.slice(0, m.index).trim(), refs };
    }
    // A dash and a short book name the reader doesn't know ("Phx. 3:14"): still the scriptures' start.
    const loose = /\s+[–-]\s*(?:[1-3] ?)?[A-Z][a-z]{1,4}\.? ?\d/.exec(text);
    if (loose) return { statement: text.slice(0, loose.index).trim(), refs: refsIn(text.slice(loose.index + loose[0].search(/[–-]/)).replace(/^[–\-\s]+/, '')) };
    const br = /\s*[(\[]([^()\[\]]{3,90})[)\]]\s*[.;]?$/.exec(text);
    if (br) {
      const refs = refsIn(br[1]);
      if (refs.length && refs.every(r => normaliseRef(r))) return { statement: text.slice(0, br.index).trim(), refs };
    }
    // Written on after the sentence: "Giving starts with the heart. 2 Corinthians 9:7".
    const tail = /[.!?;,:][\x22\x27”’]?\s+((?:[1-3] ?)?[A-Z][A-Za-z]{1,12}\.? ?\d{1,3}:\d[\d\s,:;/–-]*)$/.exec(text);
    if (tail && refsOnly(tail[1])) return { statement: text.slice(0, text.length - tail[1].length).replace(/[\s;,:]+$/, ''), refs: refsIn(tail[1]) };
    return { statement: text.trim(), refs: [] };
  }
  const isReferenceLine = (text) => wordCount(text) <= 12 && /^(?:[1-3] ?)?[A-Z][A-Za-z]{1,}\.? ?\d+(?::\d+)?/.test(text);
  // Every scripture named in running text ("As Romans 10:17 says"): a book and a chapter with a verse.
  function findRefs(text) {
    const out = [];
    const re = /\b((?:[1-3]\s?)?(?:[A-Z][a-z]{1,12}(?:\s+of\s+[A-Z][a-z]+)?|[A-Z]{3,13})\.?)\s?(\d{1,3}:\d{1,3}(?:\s*[-–]\s*\d{1,3})?(?:\s*,\s*\d{1,3}(?:\s*[-–]\s*\d{1,3})?)*)/g;
    let m;
    while ((m = re.exec(String(text || '')))) {
      const ref = normaliseRef(`${m[1]} ${m[2]}`);
      if (ref && !out.includes(ref)) out.push(ref);
    }
    return out;
  }

  // ── reading paragraphs as an outline ───────────────────────────────────────────────────────────
  // Three ways, tried in order, for whatever a document is laid out as:
  //   points      numbered or bulleted points (any marker), the scriptures after each or on the line below
  //   headings    each heading is a point, the scriptures found in the paragraphs under it
  //   paragraphs  each paragraph a slide, its scriptures found in it
  // `how` says which, for the import dialog. Null when the text is not a sermon (a song's words, a
  // notice), unless `always`: a Word file the operator chose is read whatever it looks like.
  function outlineFrom(paras, { always = false } = {}) {
    // A Word file whose numbers were typed, not made with Word's list button.
    if (!paras.some(p => p.list)) paras = marked(paras);
    const parts = Parts.splitParts(paras);
    const read = parts && bySermonParts(parts);
    return titled(read || byLayout(paras, always));
  }
  function byLayout(paras, always, { sure = false } = {}) {
    // The kind of marker the points use; any other is a sub-point.
    const { family: top, count } = Parts.topFamily(paras);
    const lines = top ? paras.map(p => ({ ...p, list: p.family === top && !(p.level > 0), sub: !!p.family && !(p.family === top && !(p.level > 0)) })) : paras;
    const byRoles = rolesOutline(paras, sure || (always && count >= 2));
    if (byRoles) return byRoles;
    const strict = top && count >= 2 ? pointsOutline(lines) : null;
    if (strict) return strict;
    // Plain lines, each with its scripture on the line below: those are the points.
    if (!top && (sure || always)) {
      const points = paras.map((p, i) => i > 0 && wordCount(p.text) >= 2 && wordCount(p.text) <= 20 && !refsOnly(p.text) && !!paras[i + 1] && !!refsOnly(paras[i + 1].text));
      if (points.filter(Boolean).length >= 2) {
        const o = rolesOutline(paras.map((p, i) => (points[i] ? { ...p, list: true, family: 'plain' } : p)), true);
        if (o) return o;
      }
    }
    return headingsOutline(paras) || paragraphsOutline(paras, always);
  }
  // Notes that name their parts ("Introduction", "Main points", "Conclusion", "Altar call"): the points are read from the
  // lines between, and the lines under each name are that part's own slides. Null when no point is found between them.
  function bySermonParts({ front, intro, body, close }) {
    const core = body.length ? byLayout(body, false, { sure: true }) : null;
    if (!core || !core.items.some(i => i.kind === 'point')) return null;
    // Above the points without an "Introduction": the reader found the heading itself.
    const header = front ? headerFrom(front) : { lines: core.header, week: core.week, prose: [] };
    // A scripture on its own under "Introduction" is the sermon's; a heading between the introduction and the points divides them.
    const lone = front && !intro.some(p => p.list) ? intro.filter(p => refsOnly(p.text)) : [];   // under its points they are the points'
    header.lines.push(...lone.map(p => ({ text: p.text, refs: refsOnly(p.text) })));
    const dividers = front ? core.header.map(h => ({ kind: 'section', text: h.text })) : [];
    const lastBody = core.items[core.items.length - 1];
    if (close.length && lastBody.kind === 'closing') lastBody.kind = 'section';
    const items = [...header.prose, ...partItems(intro.filter(p => !lone.includes(p))), ...dividers, ...core.items, ...partItems(close, true)];
    const o = finish({ header: header.lines, week: header.week || core.week || null, items, other: core.other }, core.how.mode);
    o.how.verses = items.reduce((n, i) => n + (i.verses ? i.verses.length : 0), 0);
    o.how.versesOn = core.how.versesOn;
    return o;
  }
  // The document's own heading, from the lines above a named part.
  function headerFrom(paras) {
    const lines = [], prose = [];
    let week = null;
    for (const { text } of paras) {
      if (!week && /^week\s*\d+/i.test(text)) week = text;
      else if (wordCount(text) > 30) prose.push({ kind: 'story', part: 'Introduction', text, refs: findRefs(text) });
      else if (refsOnly(text)) lines.push({ text, refs: refsOnly(text) });
      else { const h = splitStatement(text); lines.push({ text: h.statement, refs: h.refs }); }
    }
    return { lines, week, prose };
  }
  // A named part's lines, each a slide under that name. A name with nothing under it ("Altar call") is a slide of its own, and
  // one short line at the very end is the closing.
  function partItems(paras, atEnd) {
    if (paras.some(p => p.list)) return listedPart(paras, atEnd);
    const items = [];
    let notes = false;
    for (const p of paras) {
      if (/^(?:notes?|nb)\s*:?$/i.test(p.text)) { notes = true; continue; }
      if (notes || /^nb\s*:/i.test(p.text)) items.push({ kind: 'note', text: p.text });
      else if (p.alone) items.push({ kind: 'section', text: p.text });
      else items.push({ kind: 'story', part: p.part, text: p.text, refs: findRefs(p.text) });
    }
    const shown = items.filter(i => i.kind !== 'note');
    const last = shown[shown.length - 1];
    const only = last && (last.kind === 'section' || shown.filter(i => i.part === last.part).length === 1);
    if (atEnd && only && wordCount(last.text) <= 10) last.kind = 'closing';
    return items;
  }
  // A named part's numbered or bulleted lines are read as points are (their scriptures, the verses typed under them), but not
  // counted: their slides say "Introduction" where a point's says "Point 2 of 9".
  function listedPart(paras, atEnd) {
    const items = [];
    for (let i = 0, j; i < paras.length; i = j) {
      const part = paras[i].part;
      for (j = i; j < paras.length && paras[j].part === part;) j += 1;
      const run = paras.slice(i, j), core = run.some(p => p.list) ? rolesOutline(run, true) : null;
      if (!core) { items.push(...partItems(run.map(p => ({ ...p, list: false })), atEnd && j === paras.length)); continue; }
      items.push(...core.header.map(h => ({ kind: 'story', part, text: h.text, refs: h.refs || [] })),
        ...core.items.map(it => (it.kind === 'point' ? { ...it, n: undefined, part } : it.kind === 'story' ? { ...it, part } : it)));
    }
    return items;
  }
  // Which header line is the title and which the footer, and the scripture the sermon is on.
  function titled(o) {
    if (!o) return o;
    o.header = o.header.map(h => ({ ...h, text: Parts.withColon(h.text) }));
    const plan = Parts.headerPlan(o.header, (t) => !!refsOnly(t));
    o.title = plan.title;
    o.footer = plan.footer;
    o.scripture = [...new Set(o.header.filter((h, i) => plan.roles[i] === 'scripture').flatMap(h => [...(refsOnly(h.text) || findRefs(h.text)), ...(h.refs || [])]))];
    // Prose before the first point introduces the sermon; anywhere else it is that place's own words.
    const first = o.items.findIndex(i => i.kind === 'point' && !i.part);
    o.items.forEach((it, i) => { if (it.kind === 'story' && it.part == null) it.part = i < first ? 'Introduction' : ''; });
    return o;
  }
  // Numbered or bulleted points.
  function pointsOutline(paras) {
    const header = [];
    let week = null;
    const items = [];
    let verses = [];
    let seenPoint = false;
    let inNotes = false;
    const other = [];   // lines the reader set aside: still offered, so nothing in the document is lost
    const flush = () => {
      if (!verses.length) return;
      const last = [...items].reverse().find(i => i.kind === 'point');
      if (last) last.verses = verses.map(([ref, t]) => ({ ref, text: t.join(' ') }));
      verses = [];
    };
    for (const p of paras) {
      // A run of digits stuck to the start of a line is a Word field's leftover ("1313180192405Prophetic").
      const text = p.text.trim().replace(/^\d{6,}(?=[A-Za-z])/, '');
      // "NB: …", or a "Note" heading and everything after it: for the preacher, not the screen.
      if (inNotes || (/^nb\b/i.test(text) && text.includes(':'))) { flush(); items.push({ kind: 'note', text }); continue; }
      if (seenPoint && /^(?:note|notes|nb)\s*:?$/i.test(text)) { flush(); inNotes = true; continue; }
      if (!text) continue;
      if (p.sub && seenPoint) { other.push(text); continue; }   // a point's own sub-points: offered, not slides
      if (p.list) {
        flush();
        seenPoint = true;
        const { statement, refs } = splitStatement(text);
        if (wordCount(statement) > 80) items.push({ kind: 'story', text: statement, refs: findRefs(statement) });
        else items.push({ kind: 'point', n: items.filter(i => i.kind === 'point').length + 1, text: statement, refs });
        continue;
      }
      if (!seenPoint) {
        if (/^week\s*\d+/i.test(text)) week = text;
        else if (/^introduction\b/i.test(text) || wordCount(text) > 30) {
          if (wordCount(text) > 30) items.push({ kind: 'story', text, refs: [] });
        } else if (header.length < 6) header.push(splitStatement(text));
        else other.push(text);
        continue;
      }
      // Scriptures alone on the line under a point that has none are that point's.
      const lastItem = items[items.length - 1];
      if (isReferenceLine(text) && !verses.length && lastItem && lastItem.kind === 'point' && !lastItem.refs.length) {
        const refs = refsIn(text);
        if (refs.every(r => normaliseRef(r))) { lastItem.refs = refs; continue; }
      }
      if (isReferenceLine(text)) verses.push([text, []]);
      else if (/^vs\b/i.test(text) && /\d/.test(text)) other.push(text);   // "VS:10": a verse the preacher stresses
      else if (verses.length && (wordCount(text) > 10 || /^\d/.test(text))) verses[verses.length - 1][1].push(text);
      else if (wordCount(text) <= 10 && !/^\d/.test(text)) { flush(); items.push({ kind: 'section', text: text.replace(/:$/, '') }); }
      else if (verses.length) verses[verses.length - 1][1].push(text);
    }
    flush();
    const last = [...items].reverse().find(i => i.kind !== 'note');
    if (last && last.kind === 'section') last.kind = 'closing';
    const points = items.filter(i => i.kind === 'point');
    const withRefs = points.filter(p => p.refs.length).length;
    // Three points, or two with a scripture: an outline. Fewer is a list of something else.
    if (!(points.length >= 3 || (points.length >= 2 && withRefs >= 1))) return null;
    return finish({ header: header.map(h => ({ text: h.statement, refs: h.refs })), week, items, other }, 'points');
  }
  // ── reading by roles ───────────────────────────────────────────────────────────────────────────
  // Documents come laid out in many ways (numbered points, bold statements, a slides file exported from a presentation app
  // with each verse typed under its own reference), so the reader doesn't look for a layout. It gives
  // each paragraph a role from what the paragraph is, and its neighbours:
  //   statement   a point or heading: numbered, bold, in capitals, or a Word heading
  //   scriptures  references and nothing else ("Isaiah 8:18 / John 3:8"), under the statement they belong to
  //   verseHead   a single reference with its words written out under it
  //   verseText   those words ("18. Behold, I and the children …")
  //   story       a long paragraph of prose        note   "NB: …" and what follows a "Note" heading
  //   short       a short plain line               sub    a point's own sub-point         line   anything else
  // and then one assembler builds the outline from the roles, whatever order they came in.
  const bareRef = (text) => String(text || '').replace(/^[….\s]+|[….\s]+$/g, '').replace(/\s*\[[^\]}]*[\]}]/g, '').trim();
  function refsOnly(text) {
    const first = bareRef(String(text || '').split('|')[0]);
    if (!first || wordCount(first) > 14 || !/^\(?(?:[1-3] ?)?[A-Z]/.test(first)) return null;
    const refs = refsIn(first);
    // Every part is a book and numbers, nothing else ("Isaiah 8:18", "Ps. 119:14, 111"): not a reference with words after it.
    const bare = (r) => /^(?:[1-3] ?)?[A-Za-z][A-Za-z. ]{1,24}?\s*\d{1,3}(?:\s*:\s*[\d\s,–—-]+)?$/.test(r.trim());
    return refs.length && refs.every(r => bare(r) && normaliseRef(r)) ? refs : null;
  }
  // A reference with its verse on the same line ("Prov 23:7 For as he thinketh …", "Matt 7:16-20 (16 Ye shall know …)").
  function inlineVerse(text) {
    const m = /^((?:[1-3] ?)?[A-Z][A-Za-z]{1,12}\.? ?\d{1,3}(?:\s*:\s*\d{1,3}(?:\s*[-–—]\s*\d{1,3})?(?:\s*[,/]\s*\d{1,3}(?:\s*[-–—]\s*\d{1,3})?)*)?)(?:\s*\[[^\]]*\])?\s*(\S[\s\S]*)$/.exec(String(text || '').trim());
    if (!m || !normaliseRef(m[1])) return null;
    const words = m[2].replace(/^\(\s*\d{0,3}\s*/, '').replace(/\)\s*$/, '').trim();
    return wordCount(words) >= 5 ? { ref: normaliseRef(m[1]), raw: m[1].trim(), text: words } : null;
  }
  const isBold = (p) => (p.bold !== undefined ? !!p.bold : !!p.heading);
  const startsVerse = (t) => /^\d{1,3}\s*[.)]\s*\S/.test(t) || (/^\d{1,3}\s+\S/.test(t) && !refsOnly(t));
  // Words written under a reference: they begin with a verse number or are a sentence, and aren't a heading.
  // In a numbered document the points are the numbered lines, so a bold line is free to be a verse; elsewhere a
  // bold line is a statement, and verse words are the plain ones.
  function verseBodyAt(paras, i, hasList) {
    const p = paras[i];
    if (!p || p.list || refsOnly(p.text) || capsHeading(p.text) || /^vs\b/i.test(p.text)) return false;
    return startsVerse(p.text) || ((hasList || !isBold(p)) && wordCount(p.text) >= 6);
  }
  function labelParagraphs(paras, hasList) {
    const roles = [];
    let inNotes = false;
    // One word is a point only as a heading with words under it ("Rooted", then a paragraph).
    const opens = (i) => { const next = paras[i + 1]; return !hasList && !!next && !isBold(next) && !next.heading && !next.list && wordCount(next.text) > 2; };
    const isStatement = (p, i) => !p.sub && (hasList ? p.list : (p.list || isBold(p) || p.heading)) && (wordCount(p.text) >= 2 || opens(i)) && !refsOnly(p.text);
    let verseOpen = false;   // words are being read as a verse (a "VS:10" marker inside them doesn't end it)
    paras.forEach((p, i) => {
      const text = p.text.trim().replace(/^\d{6,}(?=[A-Za-z])/, '');
      const prev = roles[i - 1] || { role: '' };
      const seenStatement = roles.some(r => r.role === 'statement');
      // A line right above a point, that doesn't end as a verse does, heads the points under it, however long.
      const next = paras[i + 1];
      const divides = hasList && !p.list && !p.sub && !!next && next.list && prev.role !== 'verseHead' && wordCount(text) <= 20 && !refsOnly(text) && !startsVerse(text) && !/[.,;!\x22”]$/.test(text);
      let role = 'line';
      if (inNotes || (/^nb\b/i.test(text) && text.includes(':'))) role = 'note';
      else if (seenStatement && /^(?:note|notes|nb)\s*:?$/i.test(text)) { inNotes = true; role = 'skip'; }
      else if (p.sub && seenStatement) role = 'sub';
      else if (seenStatement && /^vs\s*:?\s*\d/i.test(text)) role = 'vs';
      else if (!p.list && seenStatement && !refsOnly(text) && inlineVerse(text)) role = 'verseInline';
      else if (refsOnly(text) && !p.list) {
        const prevOpen = prev.role === 'statement' && !prev.refs;
        role = prevOpen && !(isBold(p) && verseBodyAt(paras, i + 1, hasList)) ? 'scriptures' : (verseBodyAt(paras, i + 1, hasList) ? 'verseHead' : 'scriptures');
      } else if (seenStatement && divides && !inlineVerse(text)) role = 'short';
      else if (verseOpen && (startsVerse(text) || wordCount(text) > 10 || (!isBold(p) && wordCount(text) >= 6)) && (hasList || !isBold(p) || startsVerse(text)) && !p.list && !capsHeading(text) && !/^vs\b/i.test(text)) role = 'verseText';
      else if (isStatement(p, i)) role = 'statement';
      else if (wordCount(text) > 30) role = 'story';
      else if (wordCount(text) <= 10 && !/^\d/.test(text)) role = 'short';
      if (role !== 'vs') verseOpen = role === 'verseHead' || role === 'verseText';
      const { statement, refs } = role === 'statement' ? splitStatement(text) : { statement: text, refs: [] };
      roles.push({ role, text, statement, refs: refs.length ? refs : null, p });
    });
    return roles;
  }

  // The outline from the roles. Returns null when it holds fewer than the points of a sermon.
  function rolesOutline(paras, sure) {
    const { family: top, count } = Parts.topFamily(paras);
    const listed = top && count >= 2 ? paras.map(p => ({ ...p, list: p.family === top && !(p.level > 0), sub: !!p.family && !(p.family === top && !(p.level > 0)) })) : paras.map(p => ({ ...p, sub: false }));
    const hasList = listed.some(p => p.list);
    const roles = labelParagraphs(listed, hasList);
    const items = [], other = [], header = [];
    let cur = null, verse = null, week = null, pointSeen = false;
    const flushVerse = () => { verse = null; };
    // A line shaped like a point ("words – references") with the verses it cites right under it is a point, whatever
    // its numbering says: Word files mis-number points (indent level 9 from copy and paste, a point left out of the
    // list), and those were set aside as sub-points (church PC, 25 Nov 2026: 3 of 54 points missing from the deck).
    const nextRole = (i) => { for (let k = i + 1; k < roles.length; k++) if (roles[k].role !== 'skip') return roles[k].role; return null; };
    const pointShaped = (r, i) => {
      if (!pointSeen || wordCount(r.text) > 60 || !findRefs(r.text).length) return null;
      if (!['verseHead', 'verseInline'].includes(nextRole(i))) return null;
      const split = splitStatement(r.text);
      if (split.refs && split.refs.length && split.statement) return split;
      const dash = /\s*[–—]\s*(?=(?:[1-3] ?)?[A-Z][a-z]{1,12}\.? ?\d)/.exec(r.text);   // "…church growth–Zch.12:10"
      return dash ? { statement: r.text.slice(0, dash.index).trim(), refs: refsIn(r.text.slice(dash.index + dash[0].length)) } : null;
    };
    // The document's own heading: the lines before its first point (numbered documents), or the capitals at its top.
    roles.forEach((r, i) => {
      // …and a verse's own line only when it is "words – reference" exactly (a verse's text doesn't end that way).
      if (r.role !== 'statement' && r.role !== 'verseHead' && r.role !== 'verseInline' && (r.role !== 'verseText' || splitStatement(r.text).statement)) {
        const shaped = pointShaped(r, i);
        if (shaped) r = { ...r, role: 'statement', statement: shaped.statement, refs: shaped.refs };
      }
      const { role, p } = r;
      if (role === 'skip' || role === 'vs') return;
      if (role === 'note') { flushVerse(); items.push({ kind: 'note', text: r.text }); return; }
      if (role === 'sub') { other.push(r.text); return; }
      if (role === 'statement') {
        const isHeader = hasList ? (!pointSeen && !p.list && header.length < 6) : (header.length < 2 && !pointSeen && capsHeading(r.statement));
        if (isHeader) {
          header.push({ text: r.statement, refs: r.refs || [] });
          cur = { kind: 'headerline', refs: r.refs || [], verses: [], notes: [] };
          flushVerse();
          return;
        }
        pointSeen = true;
        if (wordCount(r.statement) > 80) { items.push({ kind: 'story', text: r.statement, refs: findRefs(r.statement) }); cur = null; flushVerse(); return; }
        cur = { kind: 'point', n: 0, text: r.statement.replace(/:$/, ''), refs: r.refs ? [...r.refs] : [], verses: [], notes: [] };
        items.push(cur); flushVerse();
        return;
      }
      if (role === 'scriptures') {
        const [first, ...rest] = r.text.split('|').map(t => t.trim());
        const refs = refsIn(bareRef(first));
        if (!cur && !pointSeen) header.push({ text: first, refs });   // the sermon's own scripture, above the points
        if (cur) { cur.refs.push(...refs); if (cur.kind === 'headerline') { const h = header[header.length - 1]; if (h) h.refs = cur.refs; } }
        const wk = rest.find(x => /^week\b/i.test(x));
        if (wk && !week) week = wk;
        if (rest.length && cur && cur.notes) cur.notes.push(rest.join(' | '));
        flushVerse();
        return;
      }
      if (role === 'verseHead') {
        verse = { ref: bareRef(r.text), text: [] };
        if (!cur || cur.kind === 'headerline') { cur = { kind: 'point', n: 0, text: '', refs: [], verses: [], notes: [] }; items.push(cur); }
        cur.verses.push(verse);
        return;
      }
      if (role === 'verseInline') {
        const v = inlineVerse(r.text);
        if (!cur || cur.kind === 'headerline') { cur = { kind: 'point', n: 0, text: '', refs: [], verses: [], notes: [] }; items.push(cur); }
        cur.verses.push({ ref: v.raw, text: [v.text] });
        flushVerse();
        return;
      }
      if (role === 'verseText') { if (verse) verse.text.push(r.text.replace(/^\d{1,3}\s*[.)]\s*(?=\S)/, '')); return; }
      // "Application: Call on Him" under a point: its own slide, under that name.
      const own = pointSeen && (role === 'short' || role === 'line' || role === 'story') ? Parts.labelOf(r.text) : null;
      if (own && own.rest) { flushVerse(); items.push({ kind: 'story', part: own.name, text: own.rest, refs: findRefs(own.rest) }); return; }
      // A sentence of explanation under a point, or a line that names its own scripture ("Memory verse: …"), is offered.
      if (cur && cur.kind === 'point' && ((role === 'short' && wordCount(r.text) > 5 && /\.[\x22\x27”’]?$/.test(r.text) && !findRefs(r.text).length)
        || (role !== 'story' && Parts.headerRole(r.text, () => false) === 'scripture'))) { flushVerse(); other.push(r.text); return; }
      if ((role === 'short' || role === 'line') && cur && cur.kind === 'point' && findRefs(r.text).length) {
        cur.notes.push(r.text);
        for (const ref of findRefs(r.text)) if (!cur.refs.includes(ref)) cur.refs.push(ref);
        flushVerse();
        return;
      }
      if (role === 'story') {
        flushVerse();
        // Prose before the first point is the introduction; prose among the points is that point's own note.
        items.push({ kind: 'story', text: r.text, refs: findRefs(r.text) }); cur = null;
        return;
      }
      if ((role === 'line' || role === 'short') && hasList && !pointSeen && wordCount(r.text) <= 30) {
        if (/^week\s*\d+/i.test(r.text)) week = r.text; else if (!/^introduction\b/i.test(r.text) && header.length < 6) { const h = splitStatement(r.text); header.push({ text: h.statement, refs: h.refs }); }
        return;
      }
      if (role === 'short') {
        flushVerse();
        if (!pointSeen) { if (/^week\s*\d+/i.test(r.text)) week = r.text; else if (!/^introduction\b/i.test(r.text) && header.length < 6) { const h = splitStatement(r.text); header.push({ text: h.statement, refs: h.refs }); } return; }
        if (/^vs\b/i.test(r.text) && /\d/.test(r.text)) { other.push(r.text); return; }
        items.push({ kind: 'section', text: r.text.replace(/:$/, '') }); cur = null;
        return;
      }
      other.push(r.text);
    });
    // Tidy: a point is its words, scriptures and verses; capitals with nothing under them divide the service.
    for (const it of items) {
      if (it.kind !== 'point') continue;
      it.refs = [...new Set(it.refs)];
      it.verses = it.verses.filter(v => v.text.length).map(v => ({ ref: v.ref, text: v.text.join(' ') }));
      it.notes = it.notes.join('\n'); if (!it.notes) delete it.notes;
      if (!it.verses.length) delete it.verses;
      else if (!it.refs.length) it.refs = [...new Set(it.verses.map(v => v.ref))];   // the verse typed under a point is its scripture
      if (!it.text && it.verses) it.text = it.verses[0].ref;
      if (capsHeading(it.text) && !it.refs.length && !it.verses) it.kind = 'section';
    }
    const last = [...items].reverse().find(i => i.kind !== 'note');
    if (last && last.kind === 'section') last.kind = 'closing';
    let n = 0;
    for (const it of items) { if (it.kind === 'point') it.n = ++n; else delete it.n; }
    const points = items.filter(i => i.kind === 'point');
    const withRefs = points.filter(p => p.refs.length || p.verses).length;
    if (!(points.length >= 3 || (points.length >= (sure ? 1 : 2) && (sure || withRefs >= 1)))) return null;
    const out = finish({ header, week, items, other, titleIndex: hasList ? undefined : 0 }, 'roles');
    const typed = items.reduce((c, i) => c + (i.verses ? i.verses.length : 0), 0);
    const named = new Set(items.flatMap(i => [...(i.refs || []), ...((i.verses || []).map(v => v.ref))])).size;
    out.how.verses = typed;
    // A document with no numbered points that writes out most of the scriptures it names is a slides document: its
    // verses are slides. A numbered outline's typed verses are the preacher's reading notes: offered, not on.
    out.how.versesOn = !hasList && typed >= 3 && typed >= 0.5 * named;
    return out;
  }
  // Each heading a point; the scriptures named in the paragraphs under it are its own.
  function headingsOutline(paras) {
    // The first heading with something written under it; short lines before it are the document's own heading.
    const first = paras.findIndex((p, i) => p.heading && !p.list && paras[i + 1] && !paras[i + 1].heading && (wordCount(paras[i + 1].text) > 6 || findRefs(paras[i + 1].text).length));
    const heads = paras.slice(Math.max(first, 0)).filter(p => p.heading);
    if (first < 0 || heads.length < 2) return null;
    const header = paras.slice(0, first).filter(p => wordCount(p.text) <= 30).slice(0, 6).map(p => ({ text: p.text, refs: [] }));
    const items = [];
    let cur = null;
    for (const p of paras.slice(first)) {
      if (p.heading) {
        cur = { kind: 'point', n: items.length + 1, text: p.text.replace(/:$/, ''), refs: [], notes: [] };
        items.push(cur);
      } else if (cur) { cur.notes.push(p.text); for (const r of findRefs(p.text)) if (!cur.refs.includes(r)) cur.refs.push(r); }
    }
    for (const it of items) { it.notes = it.notes.join('\n'); if (!it.notes) delete it.notes; }
    const words = paras.reduce((n, p) => n + wordCount(p.text), 0);
    if (!items.some(i => i.refs.length) && words < 120) return null;
    return finish({ header, week: null, items, other: [], titleIndex: 0 }, 'headings');
  }
  // Each paragraph a slide: short lines are sections, longer ones carry the scriptures they name.
  function paragraphsOutline(paras, always) {
    const words = paras.reduce((n, p) => n + wordCount(p.text), 0);
    const refs = paras.reduce((n, p) => n + findRefs(p.text).length, 0);
    if (!paras.length || (!always && !(words >= 150 && refs >= 1))) return null;
    const firstLong = paras.findIndex(p => wordCount(p.text) > 30);
    const titleOnly = paras.length > 1 && wordCount(paras[0].text) <= 10 && !/[.?!,;]$/.test(paras[0].text) ? 1 : 0;
    const lead = firstLong < 0 ? titleOnly : Math.min(firstLong, 4);
    const header = paras.slice(0, lead).map(p => ({ text: p.text, refs: [] }));
    const items = paras.slice(lead).map(p => (wordCount(p.text) <= 10
      ? { kind: 'section', text: p.text.replace(/:$/, '') }
      : { kind: 'story', text: p.text, refs: findRefs(p.text) }));
    return finish({ header, week: null, items, other: [], titleIndex: 0 }, 'paragraphs');
  }
  // The outline with how it was read, for the import dialog.
  function finish(o, mode) {
    const points = o.items.filter(i => i.kind === 'point' && !i.part);
    o.how = { mode, points: points.length, slides: o.items.filter(i => i.kind !== 'note').length, sections: o.items.filter(i => i.kind === 'section').length,
      withRefs: o.items.filter(i => i.refs && i.refs.length).length };
    return o;
  }

  // ── a .docx, read in the page: a zip's word/document.xml ────────────────────────────────────────
  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'function') {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    // eslint-disable-next-line global-require
    return new Uint8Array(require('zlib').inflateRawSync(bytes));
  }
  async function zipEntry(buf, name) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return null;
    let at = dv.getUint32(eocd + 16, true);
    const count = dv.getUint16(eocd + 10, true);
    for (let n = 0; n < count && dv.getUint32(at, true) === 0x02014b50; n++) {
      const method = dv.getUint16(at + 10, true), size = dv.getUint32(at + 20, true);
      const nameLen = dv.getUint16(at + 28, true), extraLen = dv.getUint16(at + 30, true), commentLen = dv.getUint16(at + 32, true);
      const local = dv.getUint32(at + 42, true);
      const entry = new TextDecoder().decode(u8.subarray(at + 46, at + 46 + nameLen));
      if (entry === name) {
        const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
        const data = u8.subarray(start, start + size);
        return method === 0 ? data : inflateRaw(data);
      }
      at += 46 + nameLen + extraLen + commentLen;
    }
    return null;
  }
  // Nothing in a document is left out: whatever the reader did not carry into the outline (a heading word, a "VS:" line,
  // a line it could not place) is added as a plain line the operator can see and put on a slide.
  function withEverything(outline, paras) {
    if (!outline) return outline;
    const wordsOf = (t) => String(t || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    const have = new Set();
    const take = (t) => { if (Array.isArray(t)) t.forEach(take); else if (t && typeof t === 'object') Object.values(t).forEach(take); else wordsOf(t).forEach(w => have.add(w)); };
    (outline.header || []).forEach(h => { take(h.text); take(h.refs); });
    take(outline.week);
    (outline.items || []).forEach(it => {
      take(it.text); take(it.refs); take(it.notes); take(it.part);
      take(it.verses);
    });
    take(outline.other);
    const missing = [];
    for (const p of paras || []) {
      const w = wordsOf(p.text);
      if (!w.length || w.filter(x => have.has(x)).length / w.length >= 0.85) continue;
      missing.push(String(p.text).trim());
      w.forEach(x => have.add(x));
    }
    if (missing.length) outline.other = [...(outline.other || []), ...missing];
    return outline;
  }
  async function readDocx(buf) {
    try {
      const xml = await zipEntry(buf, 'word/document.xml');
      // A Word file the operator chose is always offered: read as points, as headings, or paragraph by paragraph.
      if (!xml) return null;
      const paras = docxParagraphs(new TextDecoder().decode(xml));
      return withEverything(outlineFrom(paras, { always: true }), paras);
    } catch { return null; }
  }
  const readText = (text) => { const paras = textParagraphs(text); return withEverything(outlineFrom(paras), paras); };
  // Notes the operator chose to turn into slides (the Sermon slides from notes dialog): read whatever they look like,
  // down to one slide per paragraph. Null only when there is no text at all.
  const readNotes = (text) => { const paras = textParagraphs(text); return withEverything(outlineFrom(paras, { always: true }), paras); };

  // A PDF's paragraphs (pdf_read.js).
  const readParagraphs = (list) => { const paras = list.map(p => ({ ...p, text: numberedBooks(p.text) })); return withEverything(outlineFrom(paras, { always: true }), paras); };

  // The name a deck made from notes is given: the document's first header line.
  const afterColon = (t) => String(t || '').replace(/^[^:]{1,40}:\s*/, '').trim();
  const notesTitle = (outline) => {
    const line = outline && titleLine(outline);
    return line ? (labelled(outline, line) ? afterColon(line.text) : line.text).trim() : '';
  };
  // Whether the title's words follow a label ("Theme: …") rather than hold a colon of their own ("Ruth: A Story of Loyalty").
  const labelled = (outline, line) => /:/.test(line.text) && (outline.title === undefined || ['theme', 'title', 'series'].includes(Parts.headerRole(line.text, () => false)));
  // The header line on the title slide. A deck saved before the reader named it (no `title`) keeps the line it was made with.
  function titleLine(outline) {
    const header = (outline.header || []).filter(h => h && h.text);
    if (outline.title !== undefined) return outline.title == null ? null : outline.header[outline.title];
    return header.find(h => /theme/i.test(h.text)) || header[outline.titleIndex != null ? outline.titleIndex : 1] || header[0];
  }

  // ── words on a slide ────────────────────────────────────────────────────────────────────────────
  const STOP = new Set('the a an of to and as with from for that who which in on at is are was were be been had have has his her their our your my i we you they it this these those not only also but or so than then when while into by up out over all one every each whole even most there here just very really some what will would could should must can may through about after before because being does done him them its itself himself herself themselves us me'.split(' '));
  // ── layers ──────────────────────────────────────────────────────────────────────────────────────
  // The slide editor's own layers (the ones a theme is made of): a text layer of custom text with its
  // own font, size and colour, and shapes (background layers with a box). So a sermon slide is
  // edited exactly like one built by hand: retype, restyle, move; nothing is drawn again over it.
  const hex2 = (n) => Math.round(n).toString(16).padStart(2, '0');
  function textLayer(id, name, pos, text, o) {
    return {
      id, type: 'text', name, visible: true, binding: 'custom', customText: text, pos,
      font: { family: o.family, size: o.size, weight: o.weight || 400, italic: false, lineHeight: o.lineHeight || 1.15, letterSpacing: o.spacing || 0, transform: o.transform || 'none' },
      color: o.color, opacity: o.opacity || 100, align: o.align || 'left',
      shadow: { enabled: false, color: '#000000', opacity: 0, blur: 0, x: 0, y: 0 },
      outline: { enabled: false, color: '#000000', width: 0 },
      webFont: true,
      ...(o.rotation ? { rotation: o.rotation } : {}),
      ...(o.decor ? { decor: true } : {}),   // cropped on purpose (a ghost word): not "cut off"
    };
  }
  function shapeLayer(id, name, pos, color, o = {}) {
    return { id, type: 'background', name, visible: true, fill: 'solid', color, color2: color, opacity: o.opacity || 100, angle: 0, radius: o.radius || 0, pos };
  }
  function backgroundLayers(kit, style) {
    // A full-size Background layer (not the canvas itself): its fill, colours and gradient are set
    // under Style like any slide's background. A look with a tonal ladder (`ramp`) blends through its
    // steps, as its palette card does; then a fine grain over it all, which ties the tones together
    // and keeps the gradient from banding on a projector.
    const canvas = { id: 'ss-bg', type: 'background', name: 'Background', visible: true, opacity: 100, angle: 135, radius: 0, pos: { x: 0, y: 0, w: W, h: H } };
    const ramp = kit.ramp && kit.ramp.length > 1 ? kit.ramp : [kit.bg, kit.bg2];
    const stops = ramp.map((c, i) => ({ pos: Math.round(i / (ramp.length - 1) * 100), color: c }));
    let bg;
    if (style === 'gradient') {
      bg = { ...canvas, fill: 'gradient', color: ramp[ramp.length - 1], color2: ramp[0], gradientStops: [...stops].reverse() };
    } else if (style === 'glow') {
      // The deepest step as the ground; the next steps as soft light from the top-left corner.
      bg = { ...canvas, fill: 'gradient', color: ramp[0], color2: ramp[0], gradientStops: [{ pos: 0, color: ramp[0] }, { pos: 100, color: ramp[0] }],
        gradientGlows: [{ x: 4, y: 0, rx: 70, ry: 100, color: ramp[ramp.length - 1] },
          ...(ramp.length > 2 ? [{ x: 0, y: 0, rx: 34, ry: 50, color: ramp[ramp.length - 2] }] : [])] };
    } else {
      bg = { ...canvas, fill: 'solid', color: kit.bg, color2: kit.bg };
    }
    // Edges falling off into shadow, for depth (strength set per layout; see vignette()).
    const shade = { id: 'ss-vignette', type: 'image', name: 'Vignette', visible: true, src: 'backgrounds/vignette.svg', fit: 'fill',
      opacity: 45, pos: { x: 0, y: 0, w: W, h: H } };
    const grain = { id: 'ss-grain', type: 'image', name: 'Grain', visible: true, src: kit.grain === 'strong' ? 'backgrounds/grain-strong.svg' : 'backgrounds/grain.svg', fit: 'cover',
      opacity: 100, blendMode: 'Overlay', pos: { x: 0, y: 0, w: W, h: H } };
    return [bg, shade, grain];
  }
  // The background layers of a slide with its vignette at `opacity` (the reference layouts are darker).
  const vignette = (layers, opacity) => layers.map(l => (l.id === 'ss-vignette' ? { ...l, opacity } : l));

  // The scripture chips: a tinted pill each, the reference on it in the reading face.
  function chipLayers(kit, refs, x, y, align) {
    const size = 32, h = 62, padX = 30, gap = 18;
    const chips = [];
    let used = 0;
    for (const ref of refs) {
      const w = Math.round(ref.length * size * 0.54 + 2 * padX);
      if (used + w > W - 2 * M) break;
      chips.push({ ref, w });
      used += w + gap;
    }
    used -= gap;
    let cx = align === 'center' ? Math.round((W - used) / 2) : align === 'right' ? W - M - used : x;
    const out = [];
    chips.forEach((c, i) => {
      out.push(shapeLayer(`ss-chip-${i}`, `Scripture ${i + 1}`, { x: cx, y, w: c.w, h }, kit.accent, { radius: h / 2, opacity: 22 }));
      out.push(textLayer(`ss-chip-${i}-text`, `Scripture ${i + 1} text`, { x: cx, y: y + 12, w: c.w, h: h - 18 }, c.ref,
        { family: kit.body.family, size, weight: 500, color: kit.text, align: 'center', lineHeight: 1.1 }));
      cx += c.w + gap;
    });
    return out;
  }
  const REF_GAP = '   \u00B7   ';   // between scriptures on one line
  const labelLayer = (kit, label, pos, align) => textLayer('ss-label', 'Label', pos, String(label),
    { family: kit.body.family, size: 30, weight: 600, color: kit.accent, align, spacing: 6, transform: 'uppercase' });
  const ruleLayer = (kit, x, y, w) => shapeLayer('ss-rule', 'Rule', { x, y, w, h: 5 }, kit.accent);
  const footerLayer = (kit, footer, pos = { x: M, y: 990, w: 1100, h: 36 }, align = 'left') => !footer ? [] : [textLayer('ss-footer', 'Footer', pos, String(footer),
    { family: kit.body.family, size: 22, color: kit.text, opacity: 55, spacing: 5, transform: 'uppercase', align })];
  const display = (kit, size, color, align, o = {}) => ({ family: kit.display.family, size, weight: kit.display.weight, color, align, lineHeight: o.lineHeight || 1.08 });
  // The largest size up to `size` at which `text` fits a box `w` × `h` in the look's display face
  // (an estimate from the face's average letter width; capitals run wider). A plain text layer
  // doesn't shrink itself, so the slide is made at a size that fits. Never below the readable
  // minimum: past that the slide is flagged instead (issues).
  // The lines `text` takes at `perLine` letters a line, its own line breaks kept.
  function linesAt(text, perLine) {
    return String(text).split('\n').reduce((total, line) => {
      let n = 0, cur = 0;
      for (const word of line.trim().split(/\s+/)) { const len = word.length + (cur ? 1 : 0); if (cur && cur + len > perLine) { n += 1; cur = word.length; } else cur += len; }
      return total + n + 1;
    }, 0);
  }
  function fitSize(kit, text, w, h, size, lineHeight) {
    const t = String(text || '');
    const caps = t.replace(/[^A-Za-z]/g, '').length && t === t.toUpperCase() ? 1.22 : 1;
    const em = (kit.display.width || 0.55) * caps * 1.06;   // a little room: bold faces run wider than their average
    let s = size;
    const lines = (px) => {
      const perLine = Math.max(1, Math.floor(w / (px * em)));
      return linesAt(t, perLine);
    };
    // Body copy (kit.display.floor) may go smaller than a headline would.
    const floor = Math.min(kit.display.floor || MIN_HEADLINE_PX, size);
    while (s > floor && lines(s) * s * lineHeight > h) s -= 2;
    return Math.max(floor, s);   // never bigger than the slide asked for
  }
  // A headline layer at the size that fits its box; `gen.tooLong` when even the minimum doesn't.
  function headline(kit, gen, pos, text, size, color, align, lineHeight) {
    // A whole verse or a long passage may go smaller than a headline would, rather than run off the slide.
    const longText = String(text || '').trim().split(/\s+/).length > LONG_TEXT_WORDS;
    if (longText && !(kit.display.floor < LONG_FLOOR_PX)) kit = { ...kit, display: { ...kit.display, floor: LONG_FLOOR_PX } };
    const floorPx = Math.min(kit.display.floor || MIN_HEADLINE_PX, size);
    const px = fitSize(kit, text, pos.w, pos.h, size, lineHeight);
    if (px === floorPx && fitSize(kit, text, pos.w, pos.h, floorPx + 4, lineHeight) === floorPx) {
      const em = (kit.display.width || 0.55);
      const perLine = Math.floor(pos.w / (px * em));
      if (Math.ceil(text.length / Math.max(1, perLine)) * px * lineHeight > pos.h) gen.tooLong = true;
    }
    return textLayer('ss-headline', 'Headline', pos, text, display(kit, px, color, align, { lineHeight }));
  }

  // ── the five layouts ────────────────────────────────────────────────────────────────────────────
  // The slide's layers in its design. A section or closing line has no place of its own for a heading or scriptures: given one,
  // it goes above the words.
  function layersFor(gen, kit, style, footer, photo) {
    const L = designed(gen, kit, style, footer, photo);
    if (gen.kind !== 'section' && gen.kind !== 'closing') return L;
    const head = L.find(l => l.id === 'ss-headline'), has = (id) => L.some(l => l.id === id || (id === 'ss-refs' && l.id === 'ss-chip-0-text') || l.id === 'ss-subtitle');
    const put = [];
    if ((gen.refs || []).length && !has('ss-refs')) put.push({ ...refsUnder({ ...kit, accent: kit.text }, gen.refs.slice(0, 3), 0), align: head.align });
    if (gen.label && !has('ss-label')) put.push(labelLayer(kit, gen.label, { h: 48 }, head.align));
    put.forEach((l, i) => L.push({ ...l, pos: { x: head.pos.x, y: Math.max(40, head.pos.y - 130 - i * 60), w: head.pos.w, h: l.pos.h } }));
    return L;
  }
  // A point's number is in the accent, or in the words' colour where the accent would sink into the background.
  const numberColour = (kit) => (Math.min(contrast(kit.accent, kit.bg), contrast(kit.accent, kit.bg2)) >= 2 ? kit.accent : kit.text);
  function designed(gen, kit, style, footer, photo) {
    const layout = layoutOf(gen.layout);
    if (photo && (gen.kind === 'title' || gen.kind === 'closing')) return photoSlide(gen, kit, style, footer, photo);
    if (layout === 'lower') return lowerThird(gen, kit, style, footer);
    if (layout === 'split') return split(gen, kit, style, footer);
    if (layout === 'editorial') return editorial(gen, kit, style, footer);
    if (layout === 'statement') return statement(gen, kit, style, footer);
    if (layout === 'card') return card(gen, kit, style, footer);
    if (layout === 'quote') return quote(gen, kit, style, footer);
    if (layout === 'badge') return badge(gen, kit, style, footer);
    if (layout === 'worthy') return worthy(gen, kit, style, footer);
    if (layout === 'glow') return glow(gen, kit, style, footer);
    if (layout === 'layered') return layered(gen, kit, style, footer);
    if (layout === 'halo') return halo(gen, kit, style, footer);
    if (layout === 'swoosh') return swoosh(gen, kit, style, footer);
    if (layout === 'arc') return arc(gen, kit, style, footer);
    const L = backgroundLayers(kit, style);
    const refs = gen.refs || [];
    const lines = (gen.lines || []).filter(Boolean);
    if (layout === 'centred' && (gen.kind === 'point' || gen.kind === 'story')) {
      if (gen.kind === 'point' && gen.n) L.push(textLayer('ss-number', 'Number', { x: (W - 740) / 2, y: 60, w: 740, h: 170 }, String(gen.n),
        display(kit, 170, numberColour(kit), 'center', { lineHeight: 1.0 })));
      if (gen.kind === 'story') L.push(ruleLayer(kit, (W - 96) / 2, 300, 96));
      if (gen.label) L.push(labelLayer(kit, gen.label, { x: M, y: gen.kind === 'story' ? 330 : 230, w: W - 2 * M, h: 48 }, 'center'));
      if (gen.kind === 'point') {
        L.push(headline(kit, gen, { x: 200, y: 300, w: W - 400, h: 500 }, textOf(gen), 104, kit.text, 'center', 1.08));
        L.push(...chipLayers(kit, refs, 0, 840, 'center'));
      } else {
        L.push(headline(kit, gen, { x: 240, y: 400, w: W - 480, h: refs.length ? 450 : 540 }, textOf(gen), 76, kit.text, 'center', 1.2));
        L.push(...chipLayers(kit, refs, 0, 880, 'center'));
      }
      L.push(...footerLayer(kit, footer, { x: M, y: 990, w: W - 2 * M, h: 36 }, 'center'));
      return L;
    }
    if (gen.kind === 'title') {
      if (gen.label) L.push(labelLayer(kit, gen.label, { x: M, y: 250, w: W - 2 * M, h: 50 }, 'center'));
      const [head, ...rest] = lines;
      L.push(headline(kit, gen, { x: 200, y: 320, w: W - 400, h: 330 }, head || '', 132, kit.text, 'center', 1.0));
      if (rest.length) L.push(textLayer('ss-subtitle', 'Subtitle', { x: 200, y: 670, w: W - 400, h: 110 }, rest.join(' '),
        { family: kit.body.family, size: 44, color: kit.text, opacity: 82, align: 'center' }));
      L.push(...chipLayers(kit, refs, 0, 830, 'center'));
    } else if (gen.kind === 'point') {
      // The point at the left; its number, large in the accent and whole, in a column of its own at the right.
      if (gen.n) L.push(textLayer('ss-number', 'Number', { x: 1340, y: gen.n > 9 ? 390 : 260, w: W - M - 1340, h: gen.n > 9 ? 320 : 580 }, String(gen.n),
        display(kit, gen.n > 9 ? 300 : 580, numberColour(kit), 'right', { lineHeight: 1.0 })));
      if (gen.label) L.push(labelLayer(kit, gen.label, { x: M, y: 230, w: 900, h: 48 }, 'left'));
      L.push(headline(kit, gen, { x: M, y: 300, w: 1180, h: 500 }, textOf(gen), 104, kit.text, 'left', 1.08));
      L.push(...chipLayers(kit, refs, M, 840, 'left'));
    } else if (gen.kind === 'story') {
      L.push(ruleLayer(kit, M, 300, 96));
      if (gen.label) L.push(labelLayer(kit, gen.label, { x: M, y: 330, w: 900, h: 48 }, 'left'));
      L.push(headline(kit, gen, { x: M, y: 400, w: 1380, h: refs.length ? 450 : 540 }, textOf(gen), 76, kit.text, 'left', 1.2));
      L.push(...chipLayers(kit, refs, M, 880, 'left'));
    } else {
      // section / closing: one line, centred, with a short accent rule above
      L.push(ruleLayer(kit, (W - 120) / 2, 340, 120));
      L.push(headline(kit, gen, { x: 200, y: 380, w: W - 400, h: 400 }, textOf(gen), gen.kind === 'closing' ? 120 : 128, gen.kind === 'closing' ? kit.accent : kit.text, 'center', 1.0));
    }
    L.push(...footerLayer(kit, footer));
    return L;
  }

  // The words in a band along the bottom third; above it the slide is clear, so what is behind
  // (the camera, a video) shows. Every kind of slide takes the same band.
  function lowerThird(gen, kit, style, footer) {
    const top = 700;
    const L = backgroundLayers(kit, style).map(b => ({ ...b, pos: { x: 0, y: top, w: W, h: H - top }, opacity: 94 }));
    const refs = gen.refs || [];
    const lines = (gen.lines || []).filter(Boolean);
    if (!gen.label && (gen.kind === 'section' || gen.kind === 'closing')) L.push(ruleLayer(kit, M, top + 60, 96));
    else if (gen.label) L.push(labelLayer(kit, gen.label, { x: M, y: top + 52, w: 900, h: 44 }, 'left'));
    L.push(...chipLayers(kit, refs.slice(0, 3), 0, top + 42, 'right'));
    const text = textOf(gen);
    const sub = subOf(gen);
    if (sub) L.push(textLayer('ss-subtitle', 'Subtitle', { x: M, y: top + 262, w: W - 2 * M, h: 48 }, sub, { family: kit.body.family, size: 34, color: kit.text, opacity: 82 }));
    L.push(headline(kit, gen, { x: M, y: top + 112, w: W - 2 * M, h: sub ? 146 : 196 }, text, gen.kind === 'story' ? 60 : 76,
      gen.kind === 'closing' ? kit.accent : kit.text, 'left', 1.1));
    L.push(...footerLayer(kit, footer, { x: M, y: H - 52, w: 1100, h: 32 }));
    return L;
  }

  // A panel of the second tone down the left third holds the number (or the label); the words sit
  // beside it on the background.
  function split(gen, kit, style, footer) {
    const P = 640;                                   // the panel's width
    const L = backgroundLayers(kit, style);
    L.push(shapeLayer('ss-panel', 'Panel', { x: 0, y: 0, w: P, h: H }, kit.bg2));
    const refs = gen.refs || [];
    const lines = (gen.lines || []).filter(Boolean);
    const X = P + 110, TW = W - X - M;
    if (gen.kind === 'point' && gen.n) {
      L.push(textLayer('ss-number', 'Number', { x: 0, y: 300, w: P, h: 420 }, String(gen.n).padStart(2, '0'),
        { ...display(kit, 360, kit.text, 'center', { lineHeight: 1.0 }), opacity: 92 }));
    } else if (gen.label) {
      L.push(labelLayer(kit, gen.label, { x: 80, y: 500, w: P - 160, h: 48 }, 'center'));
    }
    if (gen.kind === 'point' && gen.n && gen.label) L.push(labelLayer(kit, gen.label, { x: X, y: 250, w: TW, h: 48 }, 'left'));
    const text = textOf(gen);
    const size = gen.kind === 'story' ? 64 : 96;
    L.push(headline(kit, gen, { x: X, y: 320, w: TW, h: 440 }, text, size, gen.kind === 'closing' ? kit.accent : kit.text, 'left', 1.08));
    if (gen.kind === 'title' && lines[1]) L.push(textLayer('ss-subtitle', 'Subtitle', { x: X, y: 780, w: TW, h: 60 }, lines.slice(1).join(' '),
      { family: kit.body.family, size: 40, color: kit.text, opacity: 82, align: 'left' }));
    L.push(...chipLayers(kit, refs.slice(0, 2), X, 850, 'left'));
    L.push(...footerLayer(kit, footer, { x: X, y: 990, w: TW, h: 36 }));
    return L;
  }

  // A magazine page: the number large in the top corner in the accent, the label opposite, then the
  // headline set low and wide over a long fine rule, the scriptures under it.
  function editorial(gen, kit, style, footer) {
    const L = backgroundLayers(kit, style);
    const refs = gen.refs || [];
    const lines = (gen.lines || []).filter(Boolean);
    if (gen.kind === 'point' && gen.n) L.push(textLayer('ss-number', 'Number', { x: M, y: 70, w: 520, h: 250 }, String(gen.n).padStart(2, '0'),
      { ...display(kit, 230, kit.accent, 'left', { lineHeight: 1.0 }), opacity: 100 }));
    if (gen.label) L.push(labelLayer(kit, gen.label, { x: W - M - 900, y: 110, w: 900, h: 48 }, 'right'));
    const text = textOf(gen);
    const size = gen.kind === 'story' ? 64 : 104;
    L.push(headline(kit, gen, { x: M, y: 420, w: W - 2 * M - 160, h: 360 }, text, size, gen.kind === 'closing' ? kit.accent : kit.text, 'left', 1.02));
    L.push({ ...ruleLayer(kit, M, 812, W - 2 * M), opacity: 70, pos: { x: M, y: 812, w: W - 2 * M, h: 3 } });
    if (gen.kind === 'title' && lines[1]) L.push(textLayer('ss-subtitle', 'Subtitle', { x: M, y: 846, w: 1200, h: 56 }, lines.slice(1).join(' '),
      { family: kit.body.family, size: 38, color: kit.text, opacity: 82, align: 'left' }));
    L.push(...chipLayers(kit, refs.slice(0, 3), M, gen.kind === 'title' && lines[1] ? 914 : 846, 'left'));
    L.push(...footerLayer(kit, footer, { x: M, y: 990, w: 1100, h: 36 }));
    return L;
  }

  // ── poster styles: type as texture, two voices, one loud accent ─────────────────────────────────
  // Heavy condensed caps for the point, a script for the label, both whatever the look's own faces.
  const CONDENSED = { family: 'Anton', weight: 400, width: 0.56 };
  const SCRIPT = { family: 'Yellowtail', weight: 400 };
  const NUMBER_WORDS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
    'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
  // The word that becomes the ghost behind a slide: its first word of four letters or more.
  const ghostWord = (text) => (String(text || '').match(/[A-Za-zÀ-ÿ']{4,}/) || [''])[0].replace(/'s$/i, '').toUpperCase();
  const scriptLabel = (gen) => counted(gen) ? `Point ${NUMBER_WORDS[gen.n] || gen.n}` : gen.label || '';
  // The slide's own heading, for the designs that set a point's number or an introduction apart in their own way: '' for those.
  const counted = (gen) => gen.kind === 'point' && !!gen.n && /^Point \d+ of \d+/.test(gen.label || '');
  const ownHeading = (gen) => (counted(gen) || (gen.kind === 'story' && /^Introduction\b/.test(gen.label || '')) ? '' : gen.label || '');
  // The scriptures as one quiet tracked line (the chip layers, with their pills left clear).
  function refLine(kit, refs, x, y, align, color) {
    return chipLayers(kit, refs.slice(0, 3), x, y, align).map(l => l.type === 'background'
      ? { ...l, opacity: 0 }
      : { ...l, color: color || kit.accent, font: { ...l.font, size: 28, weight: 600, letterSpacing: 3, transform: 'uppercase' } });
  }
  // A title's scriptures on one line, under its subtitle.
  const refsUnder = (kit, refs, y) => textLayer('ss-refs', 'Scriptures', { x: 300, y, w: W - 600, h: 44 }, refs.join(REF_GAP), { family: kit.body.family, size: 28, weight: 600, color: kit.accent, align: 'center' });
  const condensedKit = (kit) => ({ ...kit, display: CONDENSED });
  // A colour part way from a to b (0..1).
  const mix = (a, b, t) => '#' + [1, 3, 5].map(i => Math.max(0, Math.min(255, Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t)))
    .toString(16).padStart(2, '0')).join('').toUpperCase();

  // Statement: the point in huge condensed caps, its first word ghosted enormous behind it, the label
  // in script over its corner, the church's name running up the left edge.
  function statement(gen, kit, style, footer) {
    const L = backgroundLayers(kit, style);
    const lines = (gen.lines || []).filter(Boolean);
    const text = textOf(gen);
    const ghost = ghostWord(gen.kind === 'title' ? text : text);
    if (ghost) L.push(textLayer('ss-ghost', 'Ghost word', { x: -60, y: 170, w: W + 600, h: 760 }, ghost,
      { decor: true, family: CONDENSED.family, size: 600, color: kit.text, opacity: 5, lineHeight: 1.0, spacing: -6 }));
    if (footer) L.push(textLayer('ss-footer', 'Footer', { x: 70 - 420, y: 540 - 18, w: 840, h: 36 }, String(footer),
      { family: kit.body.family, size: 20, color: kit.text, opacity: 55, spacing: 8, transform: 'uppercase', align: 'center', rotation: -90 }));
    const X = 250;
    const label = scriptLabel(gen);
    if (label) L.push(textLayer('ss-label', 'Label', { x: X - 10, y: 250, w: 1200, h: 130 }, label,
      { family: SCRIPT.family, size: Math.min(104, Math.floor(1200 / (label.length * 0.45))), color: kit.accent, rotation: -4, lineHeight: 1.0 }));
    const big = gen.kind === 'story' ? 66 : 150;
    const h = headline(gen.kind === 'story' ? kit : condensedKit(kit), gen, { x: X, y: 360, w: W - X - 120, h: 470 }, text, big,
      gen.kind === 'closing' ? kit.accent : kit.text, 'left', gen.kind === 'story' ? 1.2 : 0.98);
    if (gen.kind !== 'story') h.font.transform = 'uppercase';
    L.push(h);
    if (gen.kind === 'title' && lines[1]) L.push(textLayer('ss-subtitle', 'Subtitle', { x: X, y: 830, w: 1300, h: 56 }, lines.slice(1).join(' '),
      { family: kit.body.family, size: 34, color: kit.text, opacity: 80, spacing: 6, transform: 'uppercase' }));
    L.push(...refLine(kit, gen.refs || [], X, gen.kind === 'title' && lines[1] ? 900 : 850, 'left'));
    return L;
  }

  // Photo: the church's own image on the opening and closing slides. A plain photo fills the slide under
  // a dark shade (the words sit on its dark side); a transparent PNG is a cut-out, and the headline runs
  // between the background and the cut-out. The shade and photo sit under the grain, like any background.
  function photoSlide(gen, kit, style, footer, photo) {
    const L = backgroundLayers(kit, style);
    const lines = (gen.lines || []).filter(Boolean);
    const cut = !!photo.cutout;
    const picture = (pos) => ({ id: 'ss-photo', type: 'image', name: cut ? 'Cut-out' : 'Photo', visible: true, src: photo.src, fit: cut ? 'contain' : 'cover', opacity: 100, pos });
    if (!cut) underGrain(L, picture({ x: 0, y: 0, w: W, h: H }),
      { id: 'ss-scrim', type: 'image', name: 'Shade', visible: true, src: 'backgrounds/scrim.svg', fit: 'fill', opacity: 100, pos: { x: 0, y: 0, w: W, h: H } });
    if (gen.label) L.push(labelLayer(kit, gen.label, { x: M, y: 250, w: 1000, h: 50 }, 'left'));
    const h = headline(condensedKit(kit), gen, { x: M, y: 320, w: cut ? 1500 : 1080, h: 380 }, lines[0] || '', 170,
      gen.kind === 'closing' ? kit.accent : kit.text, 'left', 0.98);
    h.font.transform = 'uppercase';
    L.push(h);
    const sub = gen.kind === 'title' ? lines.slice(1).join(' ') : '';
    if (sub) L.push(textLayer('ss-subtitle', 'Subtitle', { x: M, y: 730, w: 1100, h: 56 }, sub,
      { family: kit.body.family, size: 34, color: kit.text, opacity: 85, spacing: 6, transform: 'uppercase' }));
    L.push(...chipLayers(kit, gen.refs || [], M, sub ? 810 : 750, 'left'));
    L.push(...footerLayer(kit, footer));
    if (cut) L.push(picture({ x: 960, y: 0, w: 960, h: H }));
    return L;
  }

  // Card: the look's colour behind, the ghost word stacked down it; a white card with the point in the
  // look's darkest tone, its label in an accent tag, the number in a badge breaking the card's top.
  function card(gen, kit, style, footer) {
    const L = backgroundLayers(kit, style);
    const lines = (gen.lines || []).filter(Boolean);
    const text = textOf(gen);
    const ghost = ghostWord(text);
    if (ghost) for (let i = 0; i < 3; i++) L.push(textLayer(`ss-ghost-${i}`, `Ghost word ${i + 1}`, { x: -40, y: -60 + i * 380, w: W + 400, h: 420 }, ghost,
      { decor: true, family: CONDENSED.family, size: 420, color: kit.bg2, opacity: 55, lineHeight: 1.0, spacing: -4 }));
    const cx = 400, cy = 190, cw = W - 800, ch = 720;
    // Liquid glass: the ghost words and the light show softly through it; the words on it in the
    // look's own text colour (the glass is only a faint tint, so the background still decides).
    const ink = kit.text;
    L.push({ ...shapeLayer('ss-card', 'Card', { x: cx, y: cy, w: cw, h: ch }, '#FFFFFF', { radius: 64, opacity: 10 }), glass: true });
    if (gen.kind === 'point' && gen.n) {
      L.push(shapeLayer('ss-badge', 'Badge', { x: W / 2 - 80, y: cy - 80, w: 160, h: 160 }, kit.accent, { radius: 80 }));
      L.push(textLayer('ss-number', 'Number', { x: W / 2 - 80, y: cy - 52, w: 160, h: 110 }, String(gen.n),
        { family: CONDENSED.family, size: 92, color: kit.bg, align: 'center', lineHeight: 1.0 }));
    }
    const tag = counted(gen) ? 'Point' : gen.label || (gen.kind === 'title' ? 'Series' : '');
    if (tag) {
      const tw = Math.round(tag.length * 30 * 0.62 + 56);
      L.push(shapeLayer('ss-tag', 'Tag', { x: W / 2 - tw / 2, y: cy + 130, w: tw, h: 58 }, kit.accent, { radius: 10 }));
      L.push(textLayer('ss-label', 'Label', { x: W / 2 - tw / 2, y: cy + 140, w: tw, h: 44 }, tag,
        { family: kit.body.family, size: 30, weight: 700, color: kit.bg, align: 'center', spacing: 2, transform: 'uppercase' }));
    }
    const h = headline(gen.kind === 'story' ? kit : condensedKit(kit), gen, { x: cx + 80, y: cy + 220, w: cw - 160, h: subOf(gen) ? 300 : 360 }, text, gen.kind === 'story' ? 58 : 124, ink, 'center', gen.kind === 'story' ? 1.15 : 0.98);
    if (gen.kind !== 'story') h.font.transform = 'uppercase';
    L.push(h);
    if (subOf(gen)) L.push(textLayer('ss-subtitle', 'Subtitle', { x: cx + 80, y: cy + 530, w: cw - 160, h: 56 }, subOf(gen), { family: kit.body.family, size: 34, color: ink, opacity: 85, align: 'center' }));
    L.push(...chipLayers(kit, (gen.refs || []).slice(0, 3), 0, cy + ch - 120, 'center').map(l => l.type === 'background'
      ? { ...l, color: kit.accent, opacity: 26 } : { ...l, color: ink }));
    if (footer) L.push(...footerLayer(kit, footer, { x: M, y: 1000, w: W - 2 * M, h: 34 }, 'center'));
    return L;
  }

  // Quote: oversized quote marks in the accent, cropped at the corners; the point in big condensed
  // caps between them; the label knocked out of an accent bar.
  function quote(gen, kit, style, footer) {
    const L = backgroundLayers(kit, style);
    const lines = (gen.lines || []).filter(Boolean);
    const text = textOf(gen);
    L.push(textLayer('ss-quote-open', 'Opening quote', { x: 250, y: 40, w: 400, h: 420 }, '\u201C',
      { decor: true, family: CONDENSED.family, size: 420, color: kit.accent, opacity: 100, lineHeight: 1.0 }));
    L.push(textLayer('ss-quote-close', 'Closing quote', { x: W - 560, y: 700, w: 400, h: 420 }, '\u201D',
      { decor: true, family: CONDENSED.family, size: 420, color: kit.accent, opacity: 100, lineHeight: 1.0, align: 'right' }));
    const X = 300, TW = W - 2 * X;
    const tag = gen.label || '';
    if (tag) {
      const tw = Math.round(tag.length * 28 * 0.66 + 48);
      L.push(shapeLayer('ss-tag', 'Tag', { x: X, y: 300, w: tw, h: 54 }, kit.accent));
      L.push(textLayer('ss-label', 'Label', { x: X, y: 309, w: tw, h: 40 }, tag,
        { family: kit.body.family, size: 28, weight: 800, color: kit.bg, align: 'center', spacing: 3, transform: 'uppercase' }));
    }
    const h = headline(gen.kind === 'story' ? kit : condensedKit(kit), gen, { x: X, y: 380, w: TW, h: subOf(gen) ? 350 : 420 }, text,
      gen.kind === 'story' ? 64 : 150, kit.text, 'left', gen.kind === 'story' ? 1.2 : 0.95);
    if (gen.kind !== 'story') h.font.transform = 'uppercase';
    L.push(h);
    if (subOf(gen)) L.push(textLayer('ss-subtitle', 'Subtitle', { x: X, y: 750, w: TW, h: 56 }, subOf(gen), { family: kit.body.family, size: 36, color: kit.text, opacity: 85 }));
    L.push(...refLine(kit, gen.refs || [], X, 840, 'left', kit.text));
    L.push(...footerLayer(kit, footer, { x: X, y: 990, w: 1100, h: 36 }));
    return L;
  }

  // ── after the owner's references (their composition, Kairo's fonts and the deck's own words) ──
  const lastWord = (text) => {
    const words = String(text || '').trim().split(/\s+/);
    if (words.length < 3) return [words.join(' '), ''];
    return [words.slice(0, -1).join(' '), words[words.length - 1].replace(/[.,;:!?]+$/, '')];
  };

  // Badge card: a solid colour field with the ghost word stacked down it in a deeper shade; a white
  // card, a ringed number badge on its top edge, the label in a coloured tag, and the scriptures
  // under a short rule ending in a dot.
  function badge(gen, kit, style, footer) {
    // The field: the look's deepest tone, lit a little from the middle; the ghost word in its brighter
    // shade (as in the reference: brighter than the field, not darker).
    const L = [{ ...backgroundLayers(kit, 'solid')[0], fill: 'gradient', color: kit.bg, color2: kit.bg,
      gradientStops: [{ pos: 0, color: kit.bg }, { pos: 100, color: kit.bg }],
      gradientGlows: [] }, ...vignette(backgroundLayers(kit, style).slice(1), 70)];
    const lines = (gen.lines || []).filter(Boolean);
    const text = textOf(gen);
    const ghost = ghostWord(text).slice(0, 5);
    if (ghost) for (let i = 0; i < 4; i++) L.push(textLayer(`ss-ghost-${i}`, `Ghost word ${i + 1}`, { x: 40, y: -120 + i * 330, w: W, h: 380 }, ghost,
      { decor: true, family: 'Montserrat', weight: 900, size: 380, color: mix(kit.bg2, '#FF0000', 0.12), opacity: 100, lineHeight: 1.0, spacing: -6 }));
    const cx = 500, cy = 140, cw = W - 1000, ch = 860;
    const paper = '#F7F7F7', ink = '#2B2B2B', body = '#3A3A3A';
    // One sweeping curve at the top-right; the other corners gently rounded, as in the reference.
    L.push({ ...shapeLayer('ss-card', 'Card', { x: cx, y: cy, w: cw, h: ch }, paper, { radius: 70 }), corners: [70, 300, 80, 80], lift: true });
    // A pale ghost letter inside the card, as the reference's big "O".
    // Wide enough for the widest capital, so the letter is never cut and the editor never resizes it.
    if (ghost) L.push(textLayer('ss-card-ghost', 'Card ghost', { x: cx + cw - 760, y: cy + 210, w: 760, h: 600 }, ghost[0],
      { decor: true, family: 'Montserrat', weight: 900, size: 640, color: '#EDEDED', lineHeight: 0.9, align: 'right' }));
    const mid = W / 2;
    if (gen.kind === 'point' && gen.n) {
      L.push(shapeLayer('ss-badge-ring', 'Badge ring', { x: mid - 100, y: cy - 100, w: 200, h: 200 }, kit.bg, { radius: 100 }));
      L.push(shapeLayer('ss-badge', 'Badge', { x: mid - 74, y: cy - 74, w: 148, h: 148 }, '#FFFFFF', { radius: 74 }));
      L.push(textLayer('ss-number', 'Number', { x: mid - 74, y: cy - 50, w: 148, h: 100 }, String(gen.n),
        { family: 'Montserrat', weight: 900, size: 84, color: kit.bg, align: 'center', lineHeight: 1.0 }));
    }
    const X = cx + 130, TW = cw - 260;
    // The title line: a dark bold word and its pair knocked out of an accent tag ("Ombi | langu").
    const heading = ownHeading(gen), first = heading.split(' · ')[0], cut = first.lastIndexOf(' ');
    const [lead, tagWord] = counted(gen) ? ['Point', NUMBER_WORDS[gen.n] || String(gen.n)]
      : heading ? (cut > 0 ? [first.slice(0, cut), heading.slice(cut + 1)] : [heading, ''])
      : gen.kind === 'title' ? ['This', 'series'] : gen.kind === 'story' && gen.label ? ['The', 'story'] : ['', ''];
    if (lead) {
      const fit = Math.min(1, TW / (lead.length * 70 * 0.68 + (tagWord ? 74 + tagWord.length * 62 * 0.62 : 0)));
      const lw = Math.round(lead.length * 70 * fit * 0.68);
      L.push(textLayer('ss-label', 'Label', { x: X, y: cy + 180, w: lw + 20, h: 92 }, lead,
        { family: 'Montserrat', size: Math.floor(70 * fit), weight: 800, color: ink, lineHeight: 1.1, spacing: -1 }));
      const tw = Math.round(tagWord.length * 62 * fit * 0.62 + 44);
      if (tagWord) L.push(shapeLayer('ss-tag', 'Tag', { x: X + lw + 30, y: cy + 182, w: tw, h: 88 }, kit.accent, { radius: 8 }),
        textLayer('ss-tag-text', 'Tag word', { x: X + lw + 30, y: cy + 190, w: tw, h: 76 }, tagWord, { family: 'Montserrat', size: Math.floor(62 * fit), weight: 800, color: '#FFFFFF', align: 'center', lineHeight: 1.1 }));
    }
    L.push(headline({ ...kit, display: { family: 'Montserrat', weight: 500, width: 0.66, floor: 34 } }, gen, { x: X, y: cy + 300, w: TW - 120, h: subOf(gen) ? 290 : 360 }, text,
      gen.kind === 'story' ? 48 : 58, body, 'left', 1.25));
    if (subOf(gen)) L.push(textLayer('ss-subtitle', 'Subtitle', { x: X, y: cy + 605, w: TW, h: 60 }, subOf(gen), { family: 'Montserrat', size: 28, weight: 500, color: body }));
    L.push(shapeLayer('ss-rule', 'Rule', { x: X, y: cy + ch - 168, w: 210, h: 4 }, kit.accent));
    L.push(shapeLayer('ss-dot', 'Dot', { x: X + 216, y: cy + ch - 175, w: 18, h: 18 }, kit.accent, { radius: 9 }));
    const refs = gen.refs || [];
    L.push(textLayer('ss-refs-label', 'Scriptures label', { x: X, y: cy + ch - 140, w: TW, h: 40 }, refs.length ? 'Scriptures' : (footer || ''),
      { family: 'Montserrat', size: 32, weight: 800, color: kit.accent }));
    if (refs.length) L.push(...refLine(kit, refs.slice(0, 2), X, cy + ch - 100, 'left', ink)
      .map(l => l.type === 'text' ? { ...l, font: { ...l.font, family: 'Montserrat', weight: 700, size: 32, letterSpacing: 0, transform: 'none' } } : l));
    return L;
  }

  // Worthy: the words in heavy slanted condensed caps, the last word in a big script across their
  // corner, the words ghosted large behind, and the church's name running up both edges.
  function worthy(gen, kit, style, footer) {
    const field = (kit.ramp && kit.ramp[kit.ramp.length - 1]) || kit.bg2;
    const L = [{ ...backgroundLayers(kit, 'solid')[0], fill: 'gradient', color: field, color2: kit.bg,
      gradientStops: [{ pos: 0, color: field }, { pos: 100, color: kit.bg }], angle: 150 }, ...vignette(backgroundLayers(kit, style).slice(1), 88)];
    const lines = (gen.lines || []).filter(Boolean);
    const text = textOf(gen);
    const [rest, last] = lastWord(text);
    const ghost = ghostWord(text);
    if (ghost) L.push(textLayer('ss-ghost', 'Ghost word', { x: 60, y: 200, w: W + 200, h: 800 }, ghost.charAt(0) + ghost.slice(1).toLowerCase(),
      { decor: true, family: SCRIPT.family, size: 560, color: kit.bg, opacity: 50, lineHeight: 1.0, rotation: -4 }));
    if (footer) {
      L.push(textLayer('ss-footer', 'Footer', { x: 80 - 420, y: 540 - 18, w: 840, h: 36 }, String(footer),
        { family: kit.body.family, size: 22, weight: 600, color: kit.text, opacity: 70, spacing: 6, transform: 'uppercase', align: 'center', rotation: -90 }));
      L.push(textLayer('ss-footer-right', 'Footer right', { x: W - 80 - 420, y: 540 - 18, w: 840, h: 36 }, String(footer),
        { family: kit.body.family, size: 22, weight: 600, color: kit.text, opacity: 70, spacing: 6, transform: 'uppercase', align: 'center', rotation: 90 }));
    }
    const h = headline(condensedKit(kit), gen, { x: 260, y: 200, w: W - 520, h: 470 }, gen.kind === 'story' ? text : rest, gen.kind === 'story' ? 76 : 150, gen.kind === 'story' ? kit.text : kit.accent, 'center', 0.95);
    h.font.italic = true;
    if (gen.kind !== 'story') h.font.transform = 'uppercase';
    L.push(h);
    const scriptWord = last ? last.charAt(0).toUpperCase() + last.slice(1).toLowerCase() : '';
    if (gen.kind !== 'story' && last) L.push(textLayer('ss-script', 'Script word', { x: 300, y: 560, w: W - 600, h: 260 }, scriptWord,
      { family: SCRIPT.family, size: 230, color: kit.text, align: 'center', lineHeight: 1.0, rotation: -6 }));
    const refs = gen.refs || [];
    const sub = gen.kind === 'title' ? lines.slice(1).join(' ') : [ownHeading(gen), ...refs.slice(0, 2)].filter(Boolean).join('  ·  ');
    if (gen.kind === 'title') {
      if (gen.label) L.push(labelLayer(kit, gen.label, { x: 300, y: 130, w: W - 600, h: 48 }, 'center'));
      if (refs.length) L.push(refsUnder(kit, refs.slice(0, 2), 930));
    }
    if (sub) L.push(textLayer('ss-subtitle', 'Subtitle', { x: 300, y: 860, w: W - 600, h: 50 }, sub,
      { family: kit.body.family, size: 34, weight: 600, color: kit.text, opacity: 90, align: 'center' }));
    return L;
  }

  // Glow: a deep ladder with a diagonal sweep of light and grain; the words tight, heavy and centred,
  // one small line under them.
  function glow(gen, kit, style, footer) {
    const ramp = kit.ramp && kit.ramp.length > 1 ? kit.ramp : [kit.bg, kit.bg2];
    const top = ramp[ramp.length - 1];
    const L = [{ ...backgroundLayers(kit, 'solid')[0], fill: 'gradient', color: ramp[0], color2: ramp[0],
      angle: kit.sweep ? kit.sweep.angle : 135,
      gradientStops: kit.sweep ? kit.sweep.stops : [{ pos: 0, color: ramp[0] }, { pos: 100, color: ramp[0] }],
      gradientGlows: kit.glows || [{ x: 100, y: 0, rx: 55, ry: 70, color: top }, { x: 62, y: 38, rx: 30, ry: 18, color: top }, { x: 0, y: 100, rx: 40, ry: 50, color: ramp[1] || top }] },
      ...vignette(backgroundLayers(kit, style).slice(1), kit.sweep ? 0 : 70)]  // light at the edge stays bright;
    const lines = (gen.lines || []).filter(Boolean);
    const text = textOf(gen);
    const tight = { ...kit, display: { family: 'Inter', weight: 800, width: 0.56 } };
    const h = headline(tight, gen, { x: 260, y: 300, w: W - 520, h: 420 }, text, gen.kind === 'story' ? 70 : 128, kit.text, 'center', 1.0);
    h.font.letterSpacing = gen.kind === 'story' ? -1 : -4;
    h.shadow = { enabled: true, color: kit.accent, opacity: 45, blur: 34, x: 0, y: 0 };   // the words glow a little, as in the reference
    // The look's own folds of light, over the background and under the grain.
    // Folds marked `top` go over the vignette (a plane of light isn't shaded by it), the rest under.
    (kit.folds || []).forEach((f) => L.splice(f.top ? L.findIndex(l => l.id === 'ss-grain') : 1, 0, { id: f.id, type: 'background', name: f.name, visible: true, fill: 'gradient',
      color: f.stops[0].color, color2: f.stops[f.stops.length - 1].color, gradientStops: f.stops, angle: f.angle, opacity: f.opacity,
      radius: 0, clip: f.clip, pos: { x: 0, y: 0, w: W, h: H } }));
    L.push(h);
    const refs = gen.refs || [];
    const sub = gen.kind === 'title' ? lines.slice(1).join(' ') : [counted(gen) ? gen.label : ownHeading(gen), refs[0]].filter(Boolean).join('  ·  ');
    if (gen.kind === 'title') {
      if (gen.label) L.push(labelLayer(kit, gen.label, { x: 300, y: 230, w: W - 600, h: 48 }, 'center'));
      if (refs.length) L.push(refsUnder(kit, refs.slice(0, 3), 830));
    }
    if (sub) L.push(textLayer('ss-subtitle', 'Subtitle', { x: 300, y: 760, w: W - 600, h: 44 }, sub,
      { family: 'Inter', size: 30, weight: 600, color: kit.text, opacity: 85, align: 'center' }));
    L.push(...footerLayer(kit, footer, { x: M, y: 990, w: W - 2 * M, h: 36 }, 'center'));
    return L;
  }

  // ── after the owner's four reference decks (23 Nov 2026) ────────────────────────────────────────
  // Colours sampled from the references' pixels; shapes are the editor's own, so every part moves
  // and restyles like any other. stops: [[pos, colour], …].
  const toStops = (stops) => stops.map(([pos, color]) => ({ pos, color }));
  function gradShape(id, name, pos, stops, angle, o = {}) {
    const s = toStops(stops);
    return { ...shapeLayer(id, name, pos, s[0].color, o), fill: 'gradient', color: s[0].color, color2: s[s.length - 1].color, gradientStops: s, angle,
      ...(o.shape ? { shape: o.shape } : {}), ...(o.corners ? { corners: o.corners } : {}), ...(o.lift ? { lift: true } : {}),
      ...(o.clip ? { clip: o.clip } : {}), ...(o.stroke ? { stroke: o.stroke } : {}), ...(o.drop ? { drop: o.drop } : {}) };
  }
  // The slide's ground: a gradient with soft lights over it, then the vignette and grain as every look has.
  function field(kit, style, stops, angle, glows, shade) {
    const s = toStops(stops);
    return [{ ...backgroundLayers(kit, 'solid')[0], fill: 'gradient', color: s[0].color, color2: s[s.length - 1].color, gradientStops: s, angle, gradientGlows: glows || [] },
      ...vignette(backgroundLayers(kit, style).slice(1), shade)];
  }
  // Decoration goes under the grain, so the grain sits over the whole background.
  const underGrain = (L, ...layers) => { L.splice(L.findIndex(l => l.id === 'ss-grain'), 0, ...layers); };
  // A headline held at the top of its space: its box is cut to the lines it needs (a text box
  // centres its lines), so what sits beside its first line stays beside it.
  function pinTop(layer, kit) {
    const t = String(layer.customText || '').replace(/\*/g, '');
    const px = layer.font.size, em = (kit.display.width || 0.55) * 1.06;
    const perLine = Math.max(1, Math.floor(layer.pos.w / (px * em)));
    layer.pos = { ...layer.pos, h: Math.min(layer.pos.h, Math.ceil(linesAt(t, perLine) * px * layer.font.lineHeight) + 12) };
    return layer;
  }
  // One word of the headline set apart in a second colour (its longest word), as the references do.
  function markKey(layer, color) {
    const t = String(layer.customText || '');
    const words = t.match(/[\p{L}']{4,}/gu) || [];
    if (!words.length) return layer;
    const key = words.reduce((a, b) => (b.length > a.length ? b : a));
    layer.customText = t.replace(key, `*${key}*`);
    layer.accentColor = color;
    return layer;
  }
  const pad2 = (n) => String(n || '').padStart(2, '0');
  const textOf = (gen) => { const lines = (gen.lines || []).filter(Boolean); return gen.kind === 'title' ? lines[0] || '' : lines.join('\n'); };
  const subOf = (gen) => (gen.kind === 'title' ? (gen.lines || []).filter(Boolean).slice(1).join(' ') : '');
  const pill = (id, name, x, y, text, fill, ink, o = {}) => {
    const size = o.size || 24, h = o.h || 52, w = Math.round(String(text).length * size * 0.6 + 2 * (o.padX || 26));
    // The label's words keep the id the slide list writes to ('ss-label'); its pill is beside it.
    const [shapeId, textId] = id === 'ss-label' ? ['ss-label-pill', 'ss-label'] : [id, `${id}-text`];
    return [{ ...shapeLayer(shapeId, name, { x: o.right ? x - w : x, y, w, h }, fill, { radius: h / 2, opacity: o.opacity || 100 }), ...(o.glass ? { glass: true } : {}), ...(o.stroke ? { stroke: o.stroke } : {}) },
      textLayer(textId, `${name} text`, { x: o.right ? x - w : x, y: y + 4, w, h: h - 8 }, text, { family: o.family || 'Inter', size, weight: o.weight || 600, color: ink, align: 'center', lineHeight: 1.1 })];
  };

  // Layered: orange running into black; the scriptures on stepped slabs that run off the right edge,
  // a lit disc behind the headline's first word, a thin menu line along the top.
  function layered(gen, kit, style, footer) {
    const quiet = gen.kind === 'point' || gen.kind === 'story';
    const L = field(kit, style, quiet
      ? [[0, '#111111'], [48, '#151110'], [72, '#3B1D13'], [90, '#863315'], [100, '#C83A0A']]
      : [[0, '#111111'], [30, '#201511'], [58, '#572613'], [80, '#AC4015'], [100, '#F8571D']], 62,
    quiet ? [] : [{ x: 100, y: 0, rx: 42, ry: 60, color: '#F8571D' }], 40);
    const F = kit.display.family, text = textOf(gen), refs = gen.refs || [];
    // The menu line: the church's name, a dash, where we are; three bars at the right.
    if (footer) L.push(textLayer('ss-footer', 'Footer', { x: M, y: 50, w: 520, h: 34 }, String(footer), { family: F, size: 20, weight: 500, color: kit.text, opacity: 75 }));
    L.push(shapeLayer('ss-rule', 'Rule', { x: 660, y: 66, w: 56, h: 2 }, kit.text, { opacity: 60 }));
    const where = gen.label || '';
    if (where) L.push(textLayer('ss-label', 'Label', { x: 740, y: 50, w: 640, h: 34 }, where, { family: F, size: 20, weight: 500, color: kit.text, opacity: 75 }));
    [0, 1, 2].forEach(i => L.push(shapeLayer(`ss-menu-${i}`, `Menu bar ${i + 1}`, { x: W - M - 36, y: 56 + i * 9, w: 36, h: 3 }, kit.text, { opacity: 80 })));
    const disc = (x, y, d) => gradShape('ss-disc', 'Disc', { x, y, w: d, h: d }, [[0, '#E0480F'], [55, '#7A260A'], [100, '#1A1210']], 180, { shape: 'ellipse' });
    if (quiet) {
      // The stepped slabs: orange and graphite by turns, each a step further right and down.
      const ORANGE = [[0, '#FF551A'], [50, '#B8431A'], [100, '#1C1310']], GREY = [[0, '#4A4747'], [55, '#2A2828'], [100, '#141414']];
      for (let i = 0; i < 4; i++) {
        const x = 1060 + i * 72, y = 250 + i * 150;
        L.push(gradShape(`ss-chip-${i}`, `Scripture ${i + 1}`, { x, y, w: W - x + 40, h: 112 }, i % 2 ? GREY : ORANGE, 90, { corners: [18, 0, 0, 18], lift: true }));
        if (refs[i]) L.push(textLayer(`ss-chip-${i}-text`, `Scripture ${i + 1} text`, { x: x + 44, y: y + 28, w: W - x - 120, h: 56 }, refs[i], { family: F, size: 38, weight: 600, color: kit.text, lineHeight: 1.1 }));
      }
      L.push(disc(70, 190, 200));
      L.push(pinTop(headline(kit, gen, { x: M + 20, y: 230, w: 880, h: 520 }, text, gen.kind === 'story' ? 58 : 92, kit.text, 'left', 1.1), kit));
      if (gen.kind === 'point' && gen.n) L.push(textLayer('ss-number', 'Number', { x: M + 20, y: 800, w: 520, h: 170 }, pad2(gen.n), { family: F, size: 150, weight: 500, color: kit.accent, lineHeight: 1.0 }));
      return L;
    }
    if (gen.kind === 'title') {
      // Steps rising to the right, each a lit top over a column fading to black.
      for (let i = 4; i >= 0; i--) {
        const x = 900 + i * 180, top = 800 - i * 120;
        L.push(gradShape(`ss-step-${i}`, `Step ${i + 1}`, { x, y: top + 30, w: 250, h: H - top }, [[0, '#6B2A10'], [70, '#1A1210'], [100, '#111111']], 180));
        L.push(gradShape(`ss-step-${i}-top`, `Step ${i + 1} top`, { x, y: top, w: 250, h: 64 }, [[0, '#FF8A55'], [100, '#D03705']], 180, { radius: 32, lift: true }));
      }
      L.push(disc(70, 170, 200));
      L.push(pinTop(headline(kit, gen, { x: M + 20, y: 210, w: 860, h: 470 }, text, 120, kit.text, 'left', 1.05), kit));
      const sub = subOf(gen);
      if (sub) L.push(textLayer('ss-subtitle', 'Subtitle', { x: M + 20, y: 700, w: 760, h: 110 }, sub, { family: kit.body.family, size: 34, color: kit.text, opacity: 80 }));
      let x = M + 20;
      refs.slice(0, 2).forEach((ref, i) => { const made = pill(`ss-chip-${i}`, `Scripture ${i + 1}`, x, 900, ref, kit.accent, '#FFFFFF'); L.push(...made); x += made[0].pos.w + 18; });
      return L;
    }
    // Section and closing: the big words at the bottom right, the disc behind their start; nested
    // rings of the orange at the left.
    [[-300, 380, 760], [-160, 520, 480], [-40, 640, 240]].forEach(([x, y, d], i) => L.push(gradShape(`ss-ring-${i}`, `Ring ${i + 1}`, { x, y, w: d, h: d },
      [[0, '#C83A0A'], [60, '#3B1D13'], [100, '#111111']], 160, { shape: 'ellipse', lift: true })));
    const h = pinTop(headline(kit, gen, { x: 700, y: 560, w: W - 700 - M, h: 420 }, text, gen.kind === 'closing' ? 170 : 140, kit.text, 'right', 1.0), kit);
    // Sit the words on the bottom margin, and the disc behind the start of their first line.
    const px = h.font.size, em = (kit.display.width || 0.55) * 1.06;
    h.pos = { ...h.pos, y: H - 130 - h.pos.h };
    const firstLine = Math.min(h.pos.w, text.split(/\s+/).reduce((acc, w) => (acc + w.length + 1) * px * em <= h.pos.w ? acc + w.length + 1 : acc, 0) * px * em);
    L.push(disc(Math.round(h.pos.x + h.pos.w - firstLine - 70), Math.round(h.pos.y - 30), Math.round(px * 1.25)));
    L.push(h);
    return L;
  }

  // Halo: deep navy, a ring of cold light rising behind the words, frosted glass for the scriptures,
  // and the headline's longest word ghosted huge in blue along the bottom edge.
  function halo(gen, kit, style, footer) {
    const L = field(kit, style, [[0, '#0C1117'], [100, '#0C1117']], 180,
      [{ x: 50, y: 13, rx: 26, ry: 9, color: '#5279A8' }, { x: 50, y: 6, rx: 60, ry: 40, color: '#1F3550' }, { x: 50, y: 100, rx: 85, ry: 30, color: '#152539' }], 55);
    underGrain(L,
      { ...shapeLayer('ss-halo', 'Halo', { x: 210, y: 130, w: W - 420, h: 1500 }, '#0C1117'), opacity: 0, shape: 'ellipse',
        stroke: { enabled: true, width: 3, color: '#D0E6FE' }, drop: { enabled: true, color: '#66A4E9', opacity: 90, blur: 80, x: 0, y: 0 } });
    const text = textOf(gen), refs = gen.refs || [];
    const ghost = (String(text).match(/[\p{L}']{4,}/gu) || ['']).reduce((a, b) => (b.length > a.length ? b : a), '');
    if (ghost) L.push({ ...textLayer('ss-ghost', 'Ghost word', { x: -60, y: 690, w: W + 120, h: 460 }, ghost.charAt(0).toUpperCase() + ghost.slice(1).toLowerCase(),
      { decor: true, family: kit.display.family, size: 420, weight: 600, color: '#367BC8', opacity: 80, align: 'center', lineHeight: 1.0, spacing: -14 }),
      colorFill: 'gradient', gradientStops: toStops([[0, '#9CCBFA'], [45, '#3A7CC4'], [100, '#0C1117']]), angle: 180 });
    if (footer) L.push(textLayer('ss-footer', 'Footer', { x: M, y: 48, w: 900, h: 34 }, String(footer), { family: kit.body.family, size: 22, weight: 500, color: kit.text, opacity: 70 }));
    const where = gen.label;
    if (where) L.push(...pill('ss-label', 'Label', W / 2 - Math.round((where.length * 24 * 0.6 + 52) / 2), 250, where, '#FFFFFF', kit.text, { glass: true, opacity: 8 }));
    const big = gen.kind === 'story' ? 58 : gen.kind === 'point' ? 88 : 112;
    const h = headline(kit, gen, { x: 300, y: gen.kind === 'title' ? 300 : 330, w: W - 600, h: gen.kind === 'point' ? 300 : 320 }, text, big, kit.text, 'center', 1.08);
    h.font.letterSpacing = gen.kind === 'story' ? 0 : -2;
    L.push(h);
    const sub = subOf(gen);
    if (sub) L.push(textLayer('ss-subtitle', 'Subtitle', { x: 300, y: 640, w: W - 600, h: 80 }, sub, { ...display(kit, 60, kit.accent, 'center', { lineHeight: 1.1 }), spacing: -1 }));
    L.push(...chipLayers(kit, refs.slice(0, 3), 0, gen.kind === 'title' ? 760 : 680, 'center').map(l => l.type === 'background'
      ? { ...l, color: '#FFFFFF', opacity: 8, glass: true, radius: 18, stroke: { enabled: true, width: 2, color: '#8EC4FA' } } : { ...l, color: kit.text }));
    return L;
  }

  // Swoosh: a lit green field for the title, sections and quotes, with big quote marks; graphite for
  // the points, with a curved green band sweeping up out of the dark; one word in mint.
  function swoosh(gen, kit, style, footer) {
    const text = textOf(gen), refs = gen.refs || [];
    const point = gen.kind === 'point';
    const L = point
      ? field(kit, style, [[0, '#2C2E2E'], [100, '#262828']], 180, [{ x: 50, y: 0, rx: 70, ry: 45, color: '#353838' }], 45)
      : field(kit, style, [[0, '#2E9B68'], [48, '#3BB36A'], [76, '#1E4A38'], [100, '#142320']], 100,
        [{ x: 34, y: 24, rx: 30, ry: 38, color: '#9BDCAA' }, { x: 0, y: 100, rx: 48, ry: 60, color: '#065B40' }, { x: 100, y: 100, rx: 46, ry: 60, color: '#0F2A20' }], 35);
    const F = kit.display.family;
    if (footer) L.push(textLayer('ss-footer', 'Footer', { x: M, y: 70, w: 900, h: 40 }, String(footer), { family: F, size: 26, weight: 700, color: kit.text, lineHeight: 1.0 }));
    const where = ownHeading(gen);
    if (where) L.push(textLayer('ss-label', 'Label', { x: W - M - 700, y: 72, w: 700, h: 36 }, where, { family: kit.body.family, size: 22, weight: 500, color: kit.text, opacity: 85, align: 'right' }));
    if (point) {
      // The band: a curved ribbon, thick at its lower end and thinning as it rises to the right.
      const cx = 1500, cy = 980, pts = [], inner = [];
      for (let i = 0; i <= 24; i++) {
        const a = (198 + i * (70 / 24)) * Math.PI / 180;
        const R = 900, r = R - (160 - i * 3);
        pts.push([+((cx + R * Math.cos(a)) / W * 100).toFixed(2), +((cy + R * Math.sin(a)) / H * 100).toFixed(2)]);
        inner.unshift([+((cx + r * Math.cos(a)) / W * 100).toFixed(2), +((cy + r * Math.sin(a)) / H * 100).toFixed(2)]);
      }
      underGrain(L, gradShape('ss-band', 'Band', { x: 0, y: 0, w: W, h: H }, [[0, '#5BD47E'], [42, '#2E9B68'], [72, '#1B3F31'], [100, '#2C2E2E']], 40, { clip: [...pts, ...inner] }));
      const h = markKey(headline(kit, gen, { x: 300, y: 700, w: W - 600, h: 220 }, text, 76, kit.text, 'center', 1.08), kit.accent);
      h.font.letterSpacing = -2;
      L.push(h);
      if (refs.length) L.push(textLayer('ss-refs', 'Scriptures', { x: 300, y: 940, w: W - 600, h: 44 }, refs.slice(0, 3).join(REF_GAP), { family: kit.body.family, size: 30, weight: 600, color: kit.accent, align: 'center' }));
      return L;
    }
    // Faint line drawing on the field, as the reference's.
    underGrain(L, ...[[-520, -300, 2000, 1500], [380, 160, 1900, 1500]].map(([x, y, w, h], i) => ({ ...shapeLayer(`ss-line-${i}`, `Line ${i + 1}`, { x, y, w, h }, '#FFFFFF'), opacity: 0,
      shape: 'ellipse', stroke: { enabled: true, width: 2, color: '#FFFFFF24' } })));
    const ink = '#0E2A20';
    if (gen.kind === 'story') {
      L.push(textLayer('ss-quote-open', 'Opening quote', { x: 230, y: 180, w: 220, h: 260 }, '“', { decor: true, family: 'Archivo Black', size: 300, color: ink, lineHeight: 1.0 }));
      L.push(textLayer('ss-quote-close', 'Closing quote', { x: W - 520, y: 700, w: 220, h: 260 }, '”', { decor: true, family: 'Archivo Black', size: 300, color: ink, lineHeight: 1.0, align: 'right' }));
      const h = markKey(headline(kit, gen, { x: 440, y: 280, w: 1100, h: 480 }, text, 64, kit.text, 'left', 1.15), ink);
      h.font.letterSpacing = -1;
      L.push(pinTop(h, kit));
      if (refs[0]) L.push(textLayer('ss-refs', 'Scriptures', { x: 440, y: 860, w: 900, h: 40 }, refs[0], { family: kit.body.family, size: 30, weight: 700, color: kit.text }));
      return L;
    }
    const h = headline(kit, gen, { x: 240, y: 340, w: W - 480, h: 360 }, text, 132, kit.text, 'center', 1.02);
    h.font.letterSpacing = -4;
    L.push(h);
    const sub = subOf(gen);
    if (sub) L.push(textLayer('ss-subtitle', 'Subtitle', { x: 300, y: 720, w: W - 600, h: 60 }, sub, { family: kit.body.family, size: 34, weight: 500, color: kit.text, opacity: 90, align: 'center' }));
    if (refs.length) L.push(refsUnder({ ...kit, accent: kit.text }, refs.slice(0, 3), sub ? 800 : 740));
    return L;
  }

  // Arc: black, with red light round the rim of two great circles cut by the edges; a thin red rule
  // along the top, dot grids, light wide type. A point's number sits on a red bar fading to black;
  // its scriptures are listed under its words. Every block is laid out from the heights before it,
  // so a long point, title or list of scriptures pushes what follows down instead of running into it.
  function arc(gen, kit, style, footer) {
    const L = field(kit, style, [[0, '#090A0E'], [100, '#090A0E']], 180, [], 30);
    const text = textOf(gen), refs = gen.refs || [];
    const F = kit.display.family, B = kit.body.family;
    const big = gen.kind === 'section' || gen.kind === 'closing';
    const point = gen.kind === 'point';
    underGrain(L,
      gradShape('ss-circle-top', 'Circle', { x: big ? 1180 : 1300, y: point ? -640 : -580, w: 1160, h: 1160 }, [[0, '#C62036'], [45, '#8F1A2C'], [100, '#2A0C13']], 135, { shape: 'ellipse' }),
      gradShape('ss-circle-low', 'Circle 2', { x: -470, y: big ? 520 : 640, w: 1120, h: 1120 }, [[0, '#B81E33'], [42, '#5D1320'], [100, '#090A0E']], 45, { shape: 'ellipse' }));
    // The top rule: a short red line, the church's name, then a long one to the slide count.
    // The name stays on one line: a long one goes a little smaller, and the long rule shortens for it.
    const footSize = footer ? Math.max(14, Math.min(18, Math.floor(1150 / (String(footer).length * 0.82)))) : 18;
    const footW = footer ? Math.min(1250, Math.round(String(footer).length * footSize * 0.82) + 20) : 0;
    L.push(shapeLayer('ss-rule', 'Rule', { x: 0, y: 66, w: 150, h: 2 }, kit.accent));
    if (footer) L.push(textLayer('ss-footer', 'Footer', { x: 170, y: 52, w: footW, h: 30 }, String(footer), { family: B, size: footSize, weight: 500, color: kit.text, opacity: 80, spacing: 4, transform: 'uppercase' }));
    const r2 = 170 + footW + 30;
    L.push(shapeLayer('ss-rule-2', 'Rule 2', { x: r2, y: 66, w: 1690 - r2, h: 2 }, kit.accent));
    if (point && gen.n) L.push(textLayer('ss-count', 'Count', { x: 1710, y: 52, w: 150, h: 30 }, pad2(gen.n), { family: B, size: 18, weight: 500, color: kit.text, opacity: 80, spacing: 4, align: 'right' }));
    const dots = (id, x, y, cols, rows, color, size = 14) => textLayer(id, 'Dots', { x, y, w: cols * size * 1.9, h: rows * size * 1.8 },
      Array.from({ length: rows }, () => Array(cols).fill('\u25CF').join(' ')).join('\n'), { decor: true, family: 'Inter', size, color, lineHeight: 1.6, spacing: 2 });
    L.push(dots('ss-dots', M + 10, 150, 4, 4, kit.text, 11));
    L.push(dots('ss-dots-2', W - M - 90, 900, 4, 4, kit.text, 11));
    const light = (pos, size, align, lh) => { const h = headline(kit, gen, pos, text, size, kit.text, align, lh); h.font.letterSpacing = -2; return pinTop(h, kit); };
    // Lines a body-face text needs at `size` in `w` (Inter's letters average about half their size).
    const bodyLines = (t, size, w) => { const per = Math.max(1, Math.floor(w / (size * 0.52))); let n = 1, cur = 0;
      for (const word of String(t).split(/\s+/)) { const len = word.length + (cur ? 1 : 0); if (cur && cur + len > per) { n += 1; cur = word.length; } else cur += len; } return n; };
    // A body text that shrinks a little, then stops, so up to `maxLines` lines fit.
    const bodyFit = (t, size, w, maxLines, floor) => { let s = size; while (s > floor && bodyLines(t, s, w) > maxLines) s -= 2; return s; };
    if (gen.kind === 'title' || gen.kind === 'closing') {
      // The block (label, words, subtitle, dots) is centred as one on the slide.
      const sub = subOf(gen);
      const head = light({ x: 260, y: 0, w: W - 520, h: 420 }, 104, 'center', 1.12);
      const subSize = sub ? bodyFit(sub, 32, W - 800, 3, 24) : 0;
      const subH = sub ? Math.ceil(bodyLines(sub, subSize, W - 800) * subSize * 1.4) + 8 : 0;
      const labelH = gen.label ? 46 + 34 : 0;
      const total = labelH + head.pos.h + (sub ? 28 + subH : 0) + 40 + 24;
      let y = Math.max(130, Math.round(540 - total / 2));
      if (gen.label) L.push(...pill('ss-label', 'Label', W / 2 - Math.round((gen.label.length * 22 * 0.6 + 52) / 2), y, gen.label, kit.accent, '#FFFFFF', { size: 22, h: 46 }));
      y += labelH;
      head.pos = { ...head.pos, y };
      L.push(head);
      y += head.pos.h;
      if (sub) { y += 28; L.push(textLayer('ss-subtitle', 'Subtitle', { x: 400, y, w: W - 800, h: subH }, sub, { family: B, size: subSize, color: kit.text, opacity: 88, align: 'center', lineHeight: 1.4 })); y += subH; }
      L.push(dots('ss-dots-red', W / 2 - 46, y + 40, 4, 2, kit.accent, 12));
      if (refs.length) L.push(textLayer('ss-refs', 'Scriptures', { x: 400, y: Math.min(940, y + 90), w: W - 800, h: 44 }, refs.slice(0, 4).join(REF_GAP),
        { family: B, size: 28, weight: 500, color: kit.text, opacity: 80, align: 'center' }));
      return L;
    }
    if (gen.kind === 'section') {
      const head = light({ x: M + 80, y: 0, w: 1200, h: 420 }, 120, 'left', 1.05);
      head.pos = { ...head.pos, y: 900 - head.pos.h };
      L.push(dots('ss-dots-red', M + 80, head.pos.y - 70, 4, 2, kit.accent, 12));
      L.push(head);
      return L;
    }
    // Point and story: the words at the left under their label, the scriptures listed under the words.
    const story = gen.kind === 'story';
    const X = M + 80, TW = story ? 1120 : 1040;
    const label = gen.label || '';
    if (label) {
      L.push(textLayer('ss-label', 'Label', { x: X, y: 250, w: TW, h: 36 }, label, { family: B, size: 24, weight: 600, color: kit.accent, spacing: 3, transform: 'uppercase' }));
      L.push(dots('ss-dots-red', X + Math.round(label.length * 24 * 0.72) + 30, 252, 4, 2, kit.accent, 10));
    }
    const room = refs.length ? 150 : 0;   // the scripture list's share of the column
    const head = light({ x: X, y: 310, w: TW, h: 680 - room }, story ? 56 : 84, 'left', 1.12);
    L.push(head);
    if (refs.length) {
      const list = refs.join(REF_GAP);
      const size = bodyFit(list, 30, TW, 2, 24);
      const y = head.pos.y + head.pos.h + 36;
      L.push(shapeLayer('ss-refs-rule', 'Scriptures rule', { x: X, y, w: 64, h: 3 }, kit.accent));
      L.push(textLayer('ss-refs', 'Scriptures', { x: X, y: y + 22, w: TW, h: Math.ceil(bodyLines(list, size, TW) * size * 1.4) + 8 }, list,
        { family: B, size, weight: 500, color: kit.text, opacity: 90, lineHeight: 1.4 }));
    }
    if (point && gen.n) {
      // The number on a red bar running off the right edge, fading to black, as the reference's figures.
      const of = (String(gen.label || '').match(/of (\d+)/) || [])[1];
      L.push(gradShape('ss-bar', 'Number bar', { x: 1320, y: 560, w: W - 1320, h: 230 }, [[0, '#C62036'], [45, '#7F1826'], [100, '#090A0E']], 90));
      L.push(textLayer('ss-number', 'Number', { x: 1360, y: 570, w: 300, h: 210 }, pad2(gen.n), { family: F, size: 170, weight: 300, color: kit.text, lineHeight: 1.0, spacing: -6 }));
      if (of) L.push(textLayer('ss-number-of', 'Number of', { x: 1640, y: 645, w: 240, h: 60 }, `\u2014 of ${of}`, { family: B, size: 28, weight: 500, color: kit.text, opacity: 85 }));
    }
    return L;
  }

  // ── slides ──────────────────────────────────────────────────────────────────────────────────────
  // What the slide editor shows: the label, then the headline lines, then a 'Scriptures:' line.
  function serialize(gen) {
    return [gen.label, ...(gen.lines || []), (gen.refs || []).length ? 'Scriptures: ' + gen.refs.join(' · ') : ''].filter(Boolean).join('\n');
  }
  function parse(text, gen) {
    const lines = String(text || '').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean);
    let refs = [];
    if (lines.length && /^scriptures?\s*:/i.test(lines[lines.length - 1])) {
      refs = lines.pop().replace(/^scriptures?\s*:/i, '').split(/\s*[·|;]\s*/).map(r => normaliseRef(r) || r.trim()).filter(Boolean);
    }
    // The first line is the heading, on a slide that has one; its one line left is the words, unless that line is the heading.
    const label = gen.label && (lines.length > 1 || lines[0] === gen.label) ? lines.shift() : '';
    return { ...gen, label, lines, refs };
  }
  // The slide's words checked against the rules (fit is checked after drawing: see checkFit).
  function issues(gen, kit) {
    const out = kitWarnings(kit);
    if (gen.tooLong) out.push('Too long to fit at a readable size: shorten the words.');
    if ((gen.refs || []).some(r => !normaliseRef(r))) out.push('A scripture reference isn’t recognised.');
    return out;
  }
  function makeBlock(gen, kit, style, footer, { photo, ...extra } = {}) {
    const g = { ...gen, kit: kit.id, style, footer };
    const own = Object.entries(kit).filter(([k, v]) => ['bg', 'bg2', 'text', 'accent'].includes(k) && v !== kitById(kit.id)[k]);
    delete g.colors; delete g.tooLong;
    if (own.length) g.colors = Object.fromEntries(own);
    // Only the opening and closing slides take the deck's photo (the points, sections and verses keep their layout).
    const ph = photo && photo.src && (gen.kind === 'title' || gen.kind === 'closing') ? photo : null;
    if (ph) g.photo = true;
    return { label: gen.label || (gen.lines || [])[0] || 'Slide', canvasSize: { w: W, h: H }, layers: layersFor(g, kit, style, footer, ph), text: serialize(g), gen: g, ...extra };
  }

  // Everything the document holds, in its order, each a part the operator keeps or leaves out.
  // What makes a slide by default is on; notes, typed verses and other lines are off but listed,
  // so whatever the reader set aside can still be put on a slide.
  //   { id, kind: 'title'|'story'|'point'|'section'|'closing'|'note'|'verse'|'line', text, refs, on }
  function partsOf(outline) {
    const header = (outline.header || []).filter(h => h && h.text);
    const themeLine = titleLine(outline);
    const seriesLine = header.find(h => /series|topic|title/i.test(h.text) && h !== themeLine);
    const parts = [];
    header.forEach((h, i) => {
      if (h === themeLine) parts.push({ id: 'title', kind: 'title', text: h.text, refs: [], on: true });
      else if (h !== seriesLine) parts.push({ id: `h${i}`, kind: 'line', text: h.text, refs: h.refs || [], on: false });
    });
    (outline.items || []).forEach((it, i) => {
      parts.push({ id: `i${i}`, kind: it.kind, part: it.part, text: it.text, refs: it.refs || [], n: it.n, notes: it.notes, on: it.kind !== 'note' });
      (it.verses || []).forEach((v, j) => parts.push({ id: `i${i}v${j}`, kind: 'verse', text: v.text, refs: [v.ref], on: !!(outline.how && outline.how.versesOn) }));
    });
    (outline.other || []).forEach((t, i) => parts.push({ id: `o${i}`, kind: 'line', text: t, refs: [], on: false }));
    return parts;
  }

  // The deck for an outline: the parts that are on, each in its layout. Typed verses are left out
  // unless picked (the verses go up live from Kairo's Bible); the notes go to the last slide's notes.
  //   opts: { kit, style, footer, include: Set of part ids (default: the parts on by default),
  //           kinds: { part id: 'point' | 'section' | 'story' } for lines the operator re-labelled }
  // The document's own words, all of them. A slide holds this many words at a size a back row can read; more
  // goes on the next slide (cut at a sentence, else a comma, else a word), never dropped.
  const SLIDE_WORDS = { point: 40, text: 45 };
  // A typed passage goes over at the start of a verse: "3 Then they … 4 Then the waters …" is cut at its numbers, which
  // count up from the reference's first verse. A verse longer than a slide is shared out evenly over the slides it needs.
  function versesOf(text, ref) {
    const first = +(/:\s*(\d+)/.exec(ref || '') || [])[1] || 1, cuts = [0];
    let next = null;
    for (const m of String(text).matchAll(/(?:^|\s)(\d{1,3})\s+(?=\p{L}|[\x22\x27“‘(\[])/gu)) {
      const n = +m[1];
      if (next === null ? n !== first && n !== first + 1 : n !== next) continue;
      next = n + 1;
      if (m.index) cuts.push(m.index);
    }
    return cuts.map((at, i) => String(text).slice(at, cuts[i + 1]).trim()).filter(Boolean);
  }
  function verseChunks(text, max, ref) {
    const out = [];
    for (const verse of versesOf(text, ref)) {
      const last = out.length - 1;
      if (last >= 0 && wordCount(out[last]) + wordCount(verse) <= max) out[last] += ` ${verse}`;
      else {
        const needed = chunks(verse, max);
        let even = needed;
        for (let k = Math.ceil(wordCount(verse) / needed.length); needed.length > 1 && k < max; k++) if ((even = chunks(verse, k)).length === needed.length) break;
        out.push(...(even.length === needed.length ? even : needed));
      }
    }
    return out;
  }
  function chunks(text, max) {
    const t = String(text || '').trim();
    if (wordCount(t) <= max) return [t];
    const out = [];
    let cur = [];
    const flush = () => { if (cur.length) out.push(cur.join(' ')); cur = []; };
    const pieces = t.split(/(?<=[.!?])\s+/);
    for (const sentence of pieces) {
      const words = sentence.split(/\s+/);
      if (cur.length && cur.length + words.length > max) flush();
      if (words.length <= max) { cur.push(...words); continue; }
      // One sentence longer than a slide: at its commas and semicolons, then at the word.
      for (const clause of sentence.split(/(?<=[,;:])\s+/)) {
        const cw = clause.split(/\s+/);
        if (cur.length && cur.length + cw.length > max) flush();
        if (cw.length <= max) { cur.push(...cw); continue; }
        for (let k = 0; k < cw.length; k += max) { flush(); cur.push(...cw.slice(k, k + max)); }
      }
    }
    flush();
    // A last slide of a word or two is carried back onto the one before it.
    if (out.length > 1 && wordCount(out[out.length - 1]) < 4) out.splice(out.length - 2, 2, out[out.length - 2] + ' ' + out[out.length - 1]);
    return out;
  }

  function build(outline, opts = {}) {
    const kit = withColors(kitById(opts.kit), opts.colors);
    const style = BACKGROUNDS.some(b => b.id === opts.style) ? opts.style : 'glow';
    const layout = layoutOf(opts.layout);
    const header = (outline.header || []).filter(h => h && h.text);
    // Word's own marks above the heading ("Edited", "615272739793Edited", "Draft") are no church's name:
    // they put "Edited" in every slide's footer (owner's outline, 15 Nov 2026).
    const mark = (t) => /^[\d\s]*(edited|draft|final|revised|confidential|copy)\.?$/i.test(String(t).trim()) || !/\p{L}{2}/u.test(t);
    const named = header.filter((h, i) => i !== outline.titleIndex && !mark(h.text));
    const footerLine = outline.title !== undefined ? header[outline.footer] : named[0];
    const footer = opts.footer != null ? opts.footer : (footerLine ? footerLine.text.replace(/\.?\s*inc\.?$/i, '').trim() : '');
    // What the operator said a line is, over what the reader made of it.
    const parts = partsOf(outline).map(p => (opts.kinds && opts.kinds[p.id] ? { ...p, kind: opts.kinds[p.id] } : p));
    const on = (p) => (opts.include ? opts.include.has(p.id) : p.on);
    const blocks = [];
    const themeLine = titleLine(outline);
    const seriesLine = header.find(h => /series|topic|title/i.test(h.text) && h !== themeLine);
    const refsOf = (list) => [...new Set(list.map(r => normaliseRef(r) || String(r || '').trim()).filter(Boolean))];
    const counted = (p) => p.kind === 'point' && (!p.part || !!(opts.kinds && opts.kinds[p.id]));   // a named part's points carry its name instead
    const total = parts.filter(p => counted(p) && on(p)).length;
    let n = 0;
    for (const p of parts) {
      if (!on(p)) continue;
      const make = (gen, extra) => blocks.push(makeBlock({ ...gen, part: p.id, layout }, kit, style, footer, { ...extra, photo: opts.photo }));
      if (p.kind === 'title') {
        const named0 = labelled(outline, themeLine);
        const head = named0 ? afterColon(themeLine.text) : themeLine.text;
        const sub = seriesLine ? afterColon(seriesLine.text) || seriesLine.text : '';
        const week = String(outline.week || '').split(/[(:]/)[0].trim();
        // "Prophetic theme" says something above the title; "Title" and "Sermon" only name it.
        const head0 = named0 ? themeLine.text.split(':')[0].trim() : '';
        const label = week || (outline.title !== undefined && Parts.headerRole(themeLine.text, () => false) === 'title' ? '' : head0);
        const own = [...(themeLine.refs || []), ...((seriesLine && seriesLine.refs) || [])];
        make({ kind: 'title', label, lines: [head, sub].filter(Boolean), refs: refsOf(own.length ? own : outline.scripture || []) });
      } else if (p.kind === 'story') {
        const pages = chunks(p.text, SLIDE_WORDS.text);
        const name = p.part != null && !(opts.kinds && opts.kinds[p.id]) ? p.part : 'Introduction';
        pages.forEach((t, k) => make({ kind: 'story', label: [name, pages.length > 1 ? `${k + 1} of ${pages.length}` : ''].filter(Boolean).join(' · '), lines: [t], refs: k === 0 ? refsOf(p.refs) : [] }, { notes: p.text }));
      } else if (p.kind === 'point') {
        if (counted(p)) n += 1;
        const pages = chunks(p.text, SLIDE_WORDS.point);
        const name = counted(p) ? `Point ${n} of ${total}` : p.part;
        pages.forEach((t, k) => make({ kind: 'point', n: counted(p) ? n : undefined, label: `${name}${pages.length > 1 ? ` · ${k + 1} of ${pages.length}` : ''}`, lines: [t], refs: k === pages.length - 1 ? refsOf(p.refs) : [] }, { notes: p.notes || p.text }));
      } else if (p.kind === 'section' || p.kind === 'closing') {
        make({ kind: p.kind, label: '', lines: [p.text], refs: [] });
      } else {
        // A line, note or typed verse the operator chose: the quieter left-hand layout, in full.
        const ref = p.kind === 'verse' ? refsOf(p.refs)[0] || '' : '';
        const pages = ref ? verseChunks(p.text, SLIDE_WORDS.text, ref) : chunks(p.text, SLIDE_WORDS.text);
        pages.forEach((t, k) => make({ kind: 'story', label: ref && pages.length > 1 ? `${ref} · ${k + 1} of ${pages.length}` : ref, lines: [t], refs: [] }, { notes: p.text }));
      }
    }
    const pages = {};
    for (const b of blocks) b.gen.page = pages[b.gen.part] = (pages[b.gen.part] || 0) + 1;
    const notes = parts.filter(p => p.kind === 'note' && !on(p)).map(p => p.text);
    if (notes.length && blocks.length) blocks[blocks.length - 1].presenterNote = notes.join('\n');
    return blocks;
  }
  // A sermon deck made new from its choices (item.sermon: outline, include, kit, style, footer).
  // A slide the operator edited by hand (gen.edited) is kept as it is, so a look or contents change
  // never undoes their work; every other slide is drawn afresh.
  function newDeck(outline, { kit, style, layout, colors, footer, photo } = {}) {
    const include = partsOf(outline).filter(p => p.on).map(p => p.id);
    const k = kitById(kit).id;
    const st = BACKGROUNDS.some(b => b.id === style) ? style : 'glow';
    const lay = layoutOf(layout);
    const own = colors && Object.keys(colors).length ? { ...colors } : undefined;
    const ph = photo && photo.src ? { src: photo.src, w: photo.w, h: photo.h, cutout: !!photo.cutout } : undefined;
    const blocks = build(outline, { kit: k, style: st, layout: lay, colors: own, footer, include: new Set(include), photo: ph });
    return { sermon: { outline, include, made: named(blocks).map(x => x.name), kit: k, style: st, layout: lay, colors: own, ...(ph ? { photo: ph } : {}), footer: blocks[0] ? blocks[0].gen.footer : (footer || '') }, blocks };
  }
  // Each slide with its name in the deck: the part it is of, and which of that part's slides. '' for one of the operator's own: added
  // by hand, or a copy or half of another.
  function named(blocks) {
    const seen = new Set(), count = {};
    return blocks.map((b) => {
      if (!b.gen || b.gen.part == null) return { b, name: '' };
      const page = b.gen.page ?? (count[b.gen.part] = (count[b.gen.part] || 0) + 1), name = `${b.gen.part}/${page}`;
      if (seen.has(name)) return { b, name: '' };
      seen.add(name);
      return { b, name };
    });
  }
  // A hand-changed slide's heading in the deck as it is now: its own, or the new one where it still has the generator's.
  const headingIn = (kept, fresh) => (!kept.label && kept.kind === fresh.kind ? '' : !kept.label || /^(?:Point \d+ of \d+|Introduction)(?: · \d+ of \d+)?$/.test(kept.label) ? fresh.label : kept.label);
  // That slide, its look and words kept, as the point, section or introduction it is now and with its number in the deck.
  function placed(block, fresh) {
    const { kind, n } = fresh, label = headingIn(block.gen, fresh), g = block.gen;
    return g.kind === kind && g.n === n && g.label === label ? block : withParts(block, { kind, n, label });
  }
  // The deck made again from its choices. A slide changed by hand is kept as it is, unless `restyleEdited`: then it takes the new
  // look and layout too, keeping its own words. The operator's own slides stay after the slide they followed, and one they took
  // out stays out (`sermon.made`: the slides made last time).
  function regenerate(item, { restyleEdited = false } = {}) {
    const d = item.sermon;
    const fresh = named(build(d.outline, { kit: d.kit, style: d.style, layout: d.layout, colors: d.colors, footer: d.footer, include: new Set(d.include), kinds: d.kinds, photo: d.photo }));
    const old = named(item.blocks || []), here = new Map(old.filter(o => o.name).map(o => [o.name, o.b]));
    const gone = new Set((d.made || []).filter(name => !here.has(name)));
    d.made = fresh.map(f => f.name);
    // A part taken out of the deck leaves the slides changed by hand here, for when it is put back.
    const aside = { ...d.aside, ...Object.fromEntries(old.filter(o => o.b.gen?.edited && o.name && !d.made.includes(o.name)).map(o => [o.name, o.b])) };
    for (const name of d.made) if (aside[name]) { if (!here.has(name) && !gone.has(name)) here.set(name, aside[name]); delete aside[name]; }
    if (Object.keys(aside).length) d.aside = aside; else delete d.aside;
    const kit = withColors(kitById(d.kit), d.colors);
    const out = fresh.filter(f => !gone.has(f.name)).map(({ b, name }) => {
      const k = here.get(name)?.gen.edited ? here.get(name) : null;
      if (k && !restyleEdited) return { b: placed(k, b.gen), name };
      if (k) {
        const gen = { ...b.gen, label: headingIn(k.gen, b.gen), lines: k.gen.lines, refs: k.gen.refs, tooLong: false };
        b = makeBlock(gen, kit, d.style, d.footer, { notes: k.notes ?? b.notes, presenterNote: k.presenterNote ?? b.presenterNote, photo: d.photo });
      }
      // What the operator applied to every slide stays on every new slide too.
      for (const [id, props] of Object.entries(d.common || {})) {
        if (props.removed) { b.layers = b.layers.filter(x => x.id !== id); continue; }
        if (props.added) { if (!b.layers.some(x => x.id === id)) b.layers.push(JSON.parse(JSON.stringify(props.added))); continue; }
        const l = b.layers.find(x => x.id === id);
        if (l) putProps(l, props, props.sizeWas)
      }
      return { b, name };
    });
    let after = -1;
    for (const o of old) {
      const at = o.name ? out.findIndex(x => x.name === o.name) : -1;
      if (at >= 0) after = at;
      else if (!o.name) out.splice(++after, 0, o);
    }
    return out.map(x => x.b);
  }

  // What a change to a part carries to the same part on other slides. A part is shared when the same
  // layer (by id) is on other slides too: the footer, the label, the card, a ghost word, a scripture
  // chip... Its words stay each slide's own (only the footer's words are the same everywhere); its look
  // and place carry.
  const TEXT_STYLE = ['visible', 'font', 'color', 'opacity', 'align', 'pos', 'shadow', 'outline', 'rotation', 'gradient', 'fill', 'color2', 'gradientStops', 'angle'];
  const FILL = ['visible', 'fill', 'color', 'color2', 'gradientStops', 'gradientGlows', 'angle', 'opacity', 'radius', 'src', 'corners', 'clip',
    'stroke', 'drop', 'glass', 'glassBlur', 'lift', 'shape', 'rotation', 'dim'];
  const OWN_WORDS = { 'ss-footer': true };
  function carried(layer) {
    if (!layer) return [];
    if (layer.type === 'text') return OWN_WORDS[layer.id] ? ['customText', ...TEXT_STYLE] : TEXT_STYLE;
    if (layer.type === 'background') return [...FILL, ...(layer.pos ? ['pos'] : [])];
    return ['visible', 'opacity', 'pos', 'fit', 'rotation', 'blendMode'];
  }
  // Of a font, only what changed is carried, and a new size only to a text that had the old one (`sizeWas`): slides fit their
  // words, so new spacing or a new weight must not bring one slide's size to the rest.
  function fontChange(a, b) {
    const was = a || {}, now = b || {}, out = {};
    for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) if (JSON.stringify(was[k]) !== JSON.stringify(now[k])) out[k] = now[k] === undefined ? null : now[k];
    return out;
  }
  function putProps(l, props, sizeWas) {
    const set = (to, from) => { for (const [k, v] of Object.entries(from)) { if (v === null) delete to[k]; else to[k] = JSON.parse(JSON.stringify(v)); } };
    const { font, sizeWas: _, ...rest } = props;
    set(l, rest);
    if (!font) return;
    const { size, ...type } = font, takesSize = size !== undefined && (sizeWas === undefined || (l.font || {}).size === sizeWas);
    l.font = { ...l.font };
    set(l.font, takesSize ? font : type);
  }
  // A slide's parts that changed: [{ id, name, props, sizeWas }] with the new values to carry.
  function commonChanges(before, after) {
    const out = [];
    for (const b of after || []) {
      const a = (before || []).find(l => l.id === b.id);
      if (!a || !b.id) continue;
      const props = {};
      for (const k of carried(b)) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) props[k] = b[k] === undefined ? null : JSON.parse(JSON.stringify(b[k]));
      if (props.font) props.font = fontChange(a.font, b.font);
      if (Object.keys(props).length) out.push({ id: b.id, name: String(b.name || 'part').toLowerCase(), props, ...(props.font && props.font.size !== undefined ? { sizeWas: (a.font || {}).size } : {}) });
    }
    // A part taken away from this slide, or a new one put on it (a logo, a shape): offered the same way.
    for (const a of before || []) if (a.id && !(after || []).some(l => l.id === a.id)) out.push({ id: a.id, name: String(a.name || 'part').toLowerCase(), props: {}, removed: true });
    for (const b of after || []) if (b.id && !(before || []).some(l => l.id === b.id)) out.push({ id: b.id, name: String(b.name || 'part').toLowerCase(), props: {}, added: JSON.parse(JSON.stringify(b)) });
    return out;
  }
  // The changes worth offering for a slide: a changed or removed part other slides have, or a new part they lack.
  function offerChanges(item, before, after, fromIndex) {
    return commonChanges(before, after).filter(c => c.added
      ? slidesOf(item).some((b, i) => i !== fromIndex && !(b.layers || []).some(l => l.id === c.id))
      : slidesOf(item).some((b, i) => i !== fromIndex && (b.layers || []).some(l => l.id === c.id && (!onlySize(c) || (l.font || {}).size === c.sizeWas))));
  }
  const slidesOf = (item) => item.blocks || item.scenes || [];
  const onlySize = (c) => c.sizeWas !== undefined && Object.keys(c.props).length === 1 && Object.keys(c.props.font).length === 1;
  // A change added to what the deck keeps for a part; its size counts from the one the part first had.
  function commonOf(had, c) {
    const out = { ...had, ...c.props };
    if (had.font && c.props.font) out.font = { ...had.font, ...c.props.font };
    if (c.sizeWas !== undefined && !(had.font && had.font.size !== undefined)) out.sizeWas = c.sizeWas;
    return out;
  }
  // Those changes onto the same part of other slides: every slide ('all'), or only the slides after
  // this one ('after'). Applied to all, a change also becomes the deck's own, so slides made later
  // (a look or contents change) keep it.
  function applyCommon(item, changes, fromIndex, scope = 'all') {
    const d = item.sermon;   // a timer's slides have no deck record; the change just goes onto the slides
    if (scope === 'all' && d) d.common = { ...(d.common || {}) };
    for (const c of changes) {
      if (scope === 'all' && d) d.common[c.id] = c.removed ? { removed: true } : c.added ? { added: c.added } : commonOf(d.common[c.id] || {}, c);
      slidesOf(item).forEach((b, i) => {
        if (i === fromIndex || (scope === 'after' && i < fromIndex)) return;
        if (c.removed) { b.layers = (b.layers || []).filter(x => x.id !== c.id); return; }
        if (c.added) { if (!(b.layers || []).some(x => x.id === c.id)) (b.layers = b.layers || []).push(JSON.parse(JSON.stringify(c.added))); return; }
        const l = (b.layers || []).find(x => x.id === c.id);
        if (!l) return;
        putProps(l, c.props, c.sizeWas)
      });
    }
  }


  // A slide's words changed in the playlist's slide list. The slide is drawn again from them, so a heading or a scripture
  // added later has its place; any part the operator changed by hand keeps its own look.
  const withText = (block, text) => (block && block.gen ? withParts(block, parse(text, block.gen)) : block);
  // The same with any of its label, its lines and its scriptures given on their own; one given empty is empty.
  function withParts(block, parts) {
    const gen = { ...block.gen, ...parts };
    if (parts.refs) gen.refs = parts.refs.map(r => normaliseRef(r) || r);
    delete gen.tooLong;
    const layers = redrawn(block, drawn(block, { ...block.gen }), drawn(block, gen));
    // A design's own words where a heading goes ("Series") aren't put back over one taken away.
    return { ...block, gen, layers: gen.label || !block.gen.label ? layers : layers.filter(l => !HEADING.test(l.id)), text: serialize(gen), label: gen.label || (gen.lines || [])[0] || block.label };
  }
  // A new slide in this one's design, to type in: none of its words, heading, number, or what was added to it by hand.
  function emptyLike(block) {
    const { kit, colors, style, footer, layout } = block.gen;
    return makeBlock({ kind: 'point', label: '', lines: [], refs: [], ...(layout ? { layout } : {}), edited: true }, withColors(kitById(kit), colors), style, footer);
  }
  const HEADING = /^ss-(?:label|label-pill|tag|tag-text)$/;
  // The slide as its design draws it from `gen`, with the photo it has.
  function drawn(block, gen) {
    const pic = gen.photo && block.layers.find(l => l.id === 'ss-photo');
    return layersFor(gen, withColors(kitById(gen.kit), gen.colors), gen.style, gen.footer, pic ? { src: pic.src, cutout: pic.name === 'Cut-out' } : null);
  }
  // The slide's layers after its words changed: `was` and `now` are how its design draws it before and after. A part still as
  // drawn is drawn anew; one changed by hand takes only the new words; one taken off comes back only when its own words change.
  function redrawn(block, was, now) {
    const by = (list) => new Map(list.map(l => [l.id, l]));
    const old = by(was), next = by(now), has = by(block.layers);
    const out = block.layers.filter(l => !old.has(l.id) || next.has(l.id)).map((l) => {
      const a = old.get(l.id), b = next.get(l.id);
      if (!b) return { ...l };
      if (a && JSON.stringify(a) === JSON.stringify(l)) return b;
      return b.type === 'text' && (!a || a.customText !== b.customText) ? { ...l, customText: b.customText } : { ...l };
    });
    now.forEach((l, i) => {
      const a = old.get(l.id);
      if (has.has(l.id) || (a && a.customText === l.customText)) return;
      const before = now.slice(0, i).reverse().find(x => out.some(o => o.id === x.id));
      out.splice(before ? out.findIndex(o => o.id === before.id) + 1 : 0, 0, l);
    });
    return out;
  }

  // The other way round: the words a slide's text layers hold now (changed in the full editor), written back to
  // the slide's own text, so quick edit and the slide list show what the output shows. Only words that differ from what the
  // design draws are taken: it shortens some ("Point one"), and has room for only so many scriptures.
  function syncText(block) {
    if (!block || !block.gen || !block.layers) return block;
    const was = drawn(block, { ...block.gen });
    const of = (layers) => (id) => { const l = layers.find(x => x.id === id); return l && l.type === 'text' ? String(l.customText ?? '') : null; };
    const val = of(block.layers), had = of(was), changed = (...ids) => ids.some(id => val(id) != null && val(id) !== had(id));
    const gen = { ...block.gen };
    // (A slide made by an earlier version can hold its design's word in place of its own heading.)
    if (changed('ss-label', 'ss-tag-text') && !/^(?:Introduction|Point(?: \w+)?|The|This|Series)$/.test(val('ss-label') || '')) gen.label = [val('ss-label'), val('ss-tag-text')].filter(Boolean).join(' ');
    if (changed('ss-headline', 'ss-script') || (gen.kind === 'title' && changed('ss-subtitle'))) {
      const words = [val('ss-headline'), val('ss-script')].filter(Boolean).join(' ').replace(/\*/g, '');
      gen.lines = (gen.kind === 'title' ? [words, val('ss-subtitle') || ''] : words.split('\n').map(l => l.trim())).filter(Boolean);
    }
    const chips = (get) => { const out = []; for (let i = 0; get(`ss-chip-${i}-text`) != null; i++) out.push(get(`ss-chip-${i}-text`).trim()); return out.length ? out : (get('ss-refs') || '').split(REF_GAP.trim()).map(r => r.trim()); };
    const refs = chips(val).filter(Boolean), before = chips(had).filter(Boolean);
    if (refs.join() !== before.join() && (val('ss-refs') != null || val('ss-chip-0-text') != null)) gen.refs = [...refs, ...(gen.refs || []).slice(before.length)];
    return { ...block, gen, text: serialize(gen), label: gen.label || (gen.lines || [])[0] || block.label };
  }

  // The whole deck in another look: what its next slides are made with too (`regenerate`).
  function setDeckLook(deck, { kit, layout, style }) {
    if (kit) { deck.kit = kit; delete deck.colors; }   // a look brings its own colours
    if (layout) {
      deck.layout = layout;
      // A position applied to every slide belonged to the old layout.
      for (const props of Object.values(deck.common || {})) { delete props.pos; delete props.align; }
    }
    if (style) deck.style = style;
  }
  // A deck restyled before that was kept: where every slide is in one look, the deck is too.
  function matchDeckLook(item) {
    const { sermon: d, blocks = [] } = item, [first] = blocks.map((b) => b.gen);
    if (!first?.kit || !blocks.every((b) => ['kit', 'layout', 'style'].every((k) => b.gen?.[k] === first[k]))) return;
    if (first.kit !== d.kit) setDeckLook(d, first);
  }
  // An existing slide file in one of the generator's designs: `design` is { kit, layout, style, colors? } (one of
  // DESIGNS), `indices` the slides to take it (default: every slide). Each slide keeps its own words, notes and
  // order; a slide the generator made keeps its kind and label too. Chosen slides can differ from the rest, so each
  // block carries its own design (block.gen) and the deck needs no outline behind it. Returns the item's new blocks.
  function restyleSlides(item, design, indices) {
    const blocks = item.blocks || [];
    const targets = new Set(Array.isArray(indices) && indices.length ? indices : blocks.map((_, i) => i));
    const kit = withColors(kitById(design.kit), design.colors);
    const style = BACKGROUNDS.some(b => b.id === design.style) ? design.style : 'glow';
    const layout = layoutOf(design.layout);
    return blocks.map((b, i) => {
      if (!targets.has(i) || b.image) return b;
      const lines = String(b.text || '').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean);
      const old = b.gen;
      let gen;
      if (old) gen = { ...old, layout };
      else {
        const words = lines.join(' ');
        const kind = i === 0 && lines.length <= 2 && wordCount(words) <= 14 ? 'title' : wordCount(words) <= SLIDE_WORDS.point ? 'point' : 'story';
        gen = { kind, label: '', lines: kind === 'title' ? lines : [words], refs: [], layout };
      }
      const made = makeBlock(gen, kit, style, (old && old.footer) || '');
      const { layers, canvasSize, gen: g, text, label } = made;
      // A slide of several short lines (a verse, a lyric) keeps its line breaks in the headline.
      const head = !old && gen.kind !== 'title' && lines.length > 1 && !layers.some(l => l.id === 'ss-script') && layers.find(l => l.id === 'ss-headline');
      if (head) head.customText = lines.join('\n');
      const next = { ...b, layers, canvasSize, gen: g, text, label: b.label || label };
      if (old && targets.size < blocks.length) g.edited = true;   // its own design, kept when the deck is made again
      delete next.themeId;
      return next;
    });
  }

  const api = { W, H, KITS, BACKGROUNDS, LAYOUTS, DESIGNS, backgroundLayers, kitById, withColors, kitWarnings, contrast, bookName, normaliseRef,
    docxParagraphs, textParagraphs, labelParagraphs, outlineFrom, partsOf, readDocx, zipEntry, readText, readNotes, readParagraphs, notesTitle, build, newDeck, regenerate, setDeckLook, matchDeckLook, restyleSlides, commonChanges, offerChanges, applyCommon, withParts, emptyLike, withText, syncText, withEverything, serialize, parse, issues };
  if (typeof window !== 'undefined') window.KairoSermonSlides = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
