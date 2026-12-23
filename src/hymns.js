// KAIRO — Hymn bank
//
// Public-domain hymns, stored as ordered verse blocks so the presenter can send
// one block at a time. Every hymn here is long out of copyright (all pre-1928),
// which is what makes it safe to ship the full lyrics inside the app.
//
// Shape:
//   { id, title, author, year, meter, blocks: [{ label, lines: [string] }] }
//
// `blocks` is what actually reaches the screen — one block per slide. Refrains
// are ordinary blocks so an operator can interleave them freely rather than
// having the app guess when a chorus repeats.
'use strict';

// Wrapped in an IIFE (matching service.js's pattern) so HYMNS/IMPORTED/
// allHymns don't leak into the shared global scope every classic <script> on
// the page occupies — only searchHymns/loadHymnBank, the two functions other
// scripts actually call, are exposed on window below.
(function () {

const HYMNS = [
  {
    id: 'amazing-grace',
    title: 'Amazing Grace',
    author: 'John Newton',
    year: 1779,
    meter: 'CM',
    blocks: [
      { label: 'Verse 1', lines: [
        'Amazing grace! how sweet the sound',
        'That saved a wretch like me!',
        'I once was lost, but now am found,',
        'Was blind, but now I see.',
      ]},
      { label: 'Verse 2', lines: [
        "'Twas grace that taught my heart to fear,",
        'And grace my fears relieved;',
        'How precious did that grace appear',
        'The hour I first believed!',
      ]},
      { label: 'Verse 3', lines: [
        'Through many dangers, toils and snares,',
        'I have already come;',
        "'Tis grace hath brought me safe thus far,",
        'And grace will lead me home.',
      ]},
      { label: 'Verse 4', lines: [
        'When we’ve been there ten thousand years,',
        'Bright shining as the sun,',
        "We've no less days to sing God's praise",
        'Than when we first begun.',
      ]},
    ],
  },
  {
    id: 'how-great-thou-art-public',
    title: 'O Store Gud (How Great Thou Art)',
    author: 'Carl Boberg',
    year: 1885,
    meter: '11.10.11.10 with Refrain',
    blocks: [
      { label: 'Verse 1', lines: [
        'O Lord my God! When I in awesome wonder',
        'Consider all the worlds Thy hands have made,',
        'I see the stars, I hear the rolling thunder,',
        'Thy power throughout the universe displayed.',
      ]},
      { label: 'Refrain', lines: [
        'Then sings my soul, my Saviour God, to Thee;',
        'How great Thou art, how great Thou art!',
      ]},
      { label: 'Verse 2', lines: [
        'When through the woods and forest glades I wander',
        'And hear the birds sing sweetly in the trees;',
        'When I look down from lofty mountain grandeur,',
        'And hear the brook, and feel the gentle breeze;',
      ]},
    ],
  },
  {
    id: 'holy-holy-holy',
    title: 'Holy, Holy, Holy',
    author: 'Reginald Heber',
    year: 1826,
    meter: '11.12.12.10',
    blocks: [
      { label: 'Verse 1', lines: [
        'Holy, holy, holy! Lord God Almighty!',
        'Early in the morning our song shall rise to Thee;',
        'Holy, holy, holy! merciful and mighty!',
        'God in three Persons, blessed Trinity!',
      ]},
      { label: 'Verse 2', lines: [
        'Holy, holy, holy! all the saints adore Thee,',
        'Casting down their golden crowns around the glassy sea;',
        'Cherubim and seraphim falling down before Thee,',
        'Which wert, and art, and evermore shalt be.',
      ]},
      { label: 'Verse 3', lines: [
        'Holy, holy, holy! though the darkness hide Thee,',
        'Though the eye of sinful man Thy glory may not see,',
        'Only Thou art holy; there is none beside Thee',
        'Perfect in power, in love, and purity.',
      ]},
      { label: 'Verse 4', lines: [
        'Holy, holy, holy! Lord God Almighty!',
        'All Thy works shall praise Thy name, in earth, and sky, and sea;',
        'Holy, holy, holy! merciful and mighty!',
        'God in three Persons, blessed Trinity!',
      ]},
    ],
  },
  {
    id: 'great-is-thy-faithfulness-public',
    title: 'Come, Thou Fount of Every Blessing',
    author: 'Robert Robinson',
    year: 1758,
    meter: '8.7.8.7 D',
    blocks: [
      { label: 'Verse 1', lines: [
        'Come, Thou Fount of every blessing,',
        'Tune my heart to sing Thy grace;',
        'Streams of mercy, never ceasing,',
        'Call for songs of loudest praise.',
      ]},
      { label: 'Verse 2', lines: [
        'Here I raise mine Ebenezer;',
        'Hither by Thy help I’m come;',
        'And I hope, by Thy good pleasure,',
        'Safely to arrive at home.',
      ]},
      { label: 'Verse 3', lines: [
        'O to grace how great a debtor',
        'Daily I’m constrained to be!',
        'Let Thy goodness, like a fetter,',
        'Bind my wandering heart to Thee.',
      ]},
    ],
  },
  {
    id: 'it-is-well',
    title: 'It Is Well With My Soul',
    author: 'Horatio G. Spafford',
    year: 1873,
    meter: '11.8.11.9 with Refrain',
    blocks: [
      { label: 'Verse 1', lines: [
        'When peace like a river attendeth my way,',
        'When sorrows like sea billows roll;',
        'Whatever my lot, Thou hast taught me to say,',
        'It is well, it is well with my soul.',
      ]},
      { label: 'Refrain', lines: [
        'It is well with my soul,',
        'It is well, it is well with my soul.',
      ]},
      { label: 'Verse 2', lines: [
        'Though Satan should buffet, though trials should come,',
        'Let this blest assurance control,',
        'That Christ hath regarded my helpless estate,',
        'And hath shed His own blood for my soul.',
      ]},
      { label: 'Verse 3', lines: [
        'My sin—oh, the bliss of this glorious thought!—',
        'My sin, not in part but the whole,',
        'Is nailed to the cross, and I bear it no more,',
        'Praise the Lord, praise the Lord, O my soul!',
      ]},
    ],
  },
  {
    id: 'blessed-assurance',
    title: 'Blessed Assurance',
    author: 'Fanny J. Crosby',
    year: 1873,
    meter: '9.10.9.9 with Refrain',
    blocks: [
      { label: 'Verse 1', lines: [
        'Blessed assurance, Jesus is mine!',
        'Oh, what a foretaste of glory divine!',
        'Heir of salvation, purchase of God,',
        'Born of His Spirit, washed in His blood.',
      ]},
      { label: 'Refrain', lines: [
        'This is my story, this is my song,',
        'Praising my Saviour all the day long.',
      ]},
      { label: 'Verse 2', lines: [
        'Perfect submission, perfect delight,',
        'Visions of rapture now burst on my sight;',
        'Angels descending bring from above',
        'Echoes of mercy, whispers of love.',
      ]},
    ],
  },
  {
    id: 'to-god-be-the-glory',
    title: 'To God Be the Glory',
    author: 'Fanny J. Crosby',
    year: 1875,
    meter: '11.11.11.11 with Refrain',
    blocks: [
      { label: 'Verse 1', lines: [
        'To God be the glory, great things He hath done,',
        'So loved He the world that He gave us His Son,',
        'Who yielded His life an atonement for sin,',
        'And opened the life-gate that all may go in.',
      ]},
      { label: 'Refrain', lines: [
        'Praise the Lord, praise the Lord,',
        'Let the earth hear His voice!',
      ]},
    ],
  },
  {
    id: 'what-a-friend',
    title: 'What a Friend We Have in Jesus',
    author: 'Joseph M. Scriven',
    year: 1855,
    meter: '8.7.8.7 D',
    blocks: [
      { label: 'Verse 1', lines: [
        'What a friend we have in Jesus,',
        'All our sins and griefs to bear!',
        'What a privilege to carry',
        'Everything to God in prayer!',
      ]},
      { label: 'Verse 2', lines: [
        'Have we trials and temptations?',
        'Is there trouble anywhere?',
        'We should never be discouraged;',
        'Take it to the Lord in prayer.',
      ]},
    ],
  },
  {
    id: 'a-mighty-fortress',
    title: 'A Mighty Fortress Is Our God',
    author: 'Martin Luther',
    year: 1529,
    meter: '8.7.8.7.6.6.6.6.7',
    blocks: [
      { label: 'Verse 1', lines: [
        'A mighty fortress is our God,',
        'A bulwark never failing;',
        'Our helper He, amid the flood',
        'Of mortal ills prevailing.',
      ]},
      { label: 'Verse 2', lines: [
        'Did we in our own strength confide,',
        'Our striving would be losing;',
        'Were not the right Man on our side,',
        'The Man of God’s own choosing.',
      ]},
    ],
  },
  {
    id: 'be-thou-my-vision',
    title: 'Be Thou My Vision',
    author: 'Irish, tr. Mary E. Byrne',
    year: 1905,
    meter: '10.10.10.10',
    blocks: [
      { label: 'Verse 1', lines: [
        'Be Thou my vision, O Lord of my heart;',
        'Naught be all else to me, save that Thou art;',
        'Thou my best thought, by day or by night,',
        'Waking or sleeping, Thy presence my light.',
      ]},
      { label: 'Verse 2', lines: [
        'Be Thou my wisdom, and Thou my true word;',
        'I ever with Thee and Thou with me, Lord;',
        'Thou my great Father, I Thy true son;',
        'Thou in me dwelling, and I with Thee one.',
      ]},
    ],
  },
];

// ── Imported bank ─────────────────────────────────────────────────────────
// The ten above are a floor, not the library. `scripts/import-hymns.js`
// converts a third-party dataset into src/hymn-bank.json; when that file is
// present it is merged in ahead of the built-ins (built-ins win on id clash so
// a bad import can never silently replace a known-good hymn).
let IMPORTED = [];

// The operator's own persistent Song Library (server-backed, foldered,
// editable — see service.js's loadSongLibrary/addLibrarySong/etc.) merges in
// last, same id-collision rule as IMPORTED. service.js calls
// setLibrarySongs() once at load and again after any add/edit/delete so this
// stays in sync without hymns.js reaching into service.js's own state.
let LIBRARY = [];

function setLibrarySongs(list) {
  LIBRARY = Array.isArray(list) ? list : [];
}

function allHymns() {
  if (!IMPORTED.length && !LIBRARY.length) return HYMNS;
  const seen = new Set(HYMNS.map(h => h.id));
  const withImported = IMPORTED.filter(h => h && h.id && !seen.has(h.id) && (h.blocks || []).length);
  withImported.forEach(h => seen.add(h.id));
  const withLibrary = LIBRARY.filter(h => h && h.id && !seen.has(h.id) && (h.blocks || []).length);
  return [...HYMNS, ...withImported, ...withLibrary];
}

// The bank's lyrics carry marks from the hymnals they came from, shown on screen as they were ("Mar* y", "Ho* liness"):
// a "*" splitting a word into its sung syllables, an unreadable character where an apostrophe was ("bless\uFFFDd"),
// and two lines run together with no space ("disdainethMy soul"). Read clean.
function cleanBankLine(line) {
  return String(line || '')
    .replace(/\*\s*/g, '')
    .replace(/\uFFFD/g, '\u2019')
    .replace(/([a-z]{3})([A-Z][a-z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

// Called by the app at boot. Missing file is the normal case, not an error.
async function loadHymnBank(url = 'hymn-bank.json') {
  try {
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) return 0;
    const data = await r.json();
    if (Array.isArray(data)) IMPORTED = data.map(h => ({ ...h, blocks: (h.blocks || []).map(b => ({ ...b, lines: (b.lines || []).map(cleanBankLine) })) }));
    return IMPORTED.length;
  } catch { return 0; }
}

// Case/punctuation-insensitive search across title, author and lyric lines so
// an operator can find a hymn by whatever they remember of it.
// Typo-tolerant matching for what the exact search misses ("amazin grace how swet"): the lyric matcher over the title and every
// line, built when the pool changes.
let fuzzy = null;
function fuzzyIndex(pool) {
  const SI = songIdentify();
  const key = `${pool.length}:${pool.length ? pool[pool.length - 1].id : ''}`;
  if (!fuzzy || fuzzy.key !== key) {
    fuzzy = { key, index: new SI.SongIdentifier(pool.map(h => ({ id: h.id, title: h.title, blocks: [{ label: '', lines: [h.title, ...h.blocks.flatMap(b => b.lines || [])] }] }))) };
  }
  return fuzzy.index;
}

function songIdentify() {
  return (typeof require === 'function' && typeof module !== 'undefined') ? require('./song_identify.js') : window.KairoSongIdentify;
}
// All of a song as it is searched, line breaks and all: kept while the song's words stay the same.
const searchTexts = new WeakMap();
function searchText(h) {
  if (!searchTexts.has(h.blocks)) searchTexts.set(h.blocks, songIdentify().plainText(h.blocks.flatMap(b => b.lines || []).join(' ')));
  return `${songIdentify().plainText(`${h.title} ${h.author || ''}`)} ${searchTexts.get(h.blocks)}`;
}
// A list with each song once: the church's own songs all stay, and take the place of the hymn bank's copy.
function uniqueHymns(list) {
  const own = new Set(LIBRARY.map(h => h.id)), SI = songIdentify();
  const byTitle = new Map();
  const asSong = new Map(list.map(h => [h, { title: h.title, author: h.author, text: h.blocks.flatMap(b => b.lines || []).join(' ') }]));
  list.forEach(h => { const k = SI.normTitle(h.title); if (!byTitle.has(k)) byTitle.set(k, []); byTitle.get(k).push(h); });
  const drop = new Set();
  byTitle.forEach(same => {
    if (same.length < 2) return;
    const first = [...same.filter(h => own.has(h.id)), ...same.filter(h => !own.has(h.id)).sort((a, b) => b.blocks.length - a.blocks.length)];   // the fullest copy of the bank's
    const kept = new Set(SI.uniqueSongs(first, h => asSong.get(h), h => own.has(h.id)));
    same.forEach(h => { if (!kept.has(h)) drop.add(h); });
  });
  return list.filter(h => !drop.has(h));
}

// The songs of a search that hold what was typed, or nearly (a misspelt word), apart from the ones that only resemble it.
const CLOSE_LINE = 0.65;
function surelyMeant(list, query) {
  const q = songIdentify().plainText(query), typed = q.split(' ').filter(w => w.length >= 2);
  const close = new Set((fuzzyIndex(allHymns())?.search(q, 8) || []).filter(r => r.score >= CLOSE_LINE).map(r => r.id));
  const phrase = list.filter(h => close.has(h.id) || searchText(h).includes(q));
  // Words from here and there ("zion king kadosh") mean a song only when they single out a few: many hymns hold "goodness", "of" and "god".
  const scattered = typed.length < 3 ? [] : list.filter(h => { const words = searchText(h).split(' '); return !phrase.includes(h) && typed.every(t => words.some(w => w.startsWith(t))); });
  const sure = new Set(scattered.length <= 3 ? [...phrase, ...scattered] : phrase);
  return list.filter(h => sure.has(h));
}

function searchHymns(query) {
  const pool = allHymns();
  const SI = songIdentify(), q = SI.plainText(query);
  if (!q) return pool;
  const exact = pool.filter(h => {
    return searchText(h).includes(q);
  });
  // Words remembered from different lines ("zion king kadosh": "you ancient Zion's king" is one line, "Kadosh" another) find
  // the song that holds every one of them, anywhere in its title or words; a typed word may be the start of a sung one
  // ("zion" for "Zion's"). One remembers a few words of a song, not its title (owner, 29 Nov 2026).
  const typed = q.split(/\s+/).filter(w => w.length >= 2);
  if (typed.length >= 3) {
    const have = new Set(exact.map(h => h.id));
    const holds = pool.filter(h => {
      if (have.has(h.id)) return false;
      const words = searchText(h).split(' ');
      return typed.every(t => words.some(w => w.startsWith(t)));
    });
    exact.push(...holds);
  }
  // The exact matches come first, the songs whose title holds the words before the others; a search with few of them is filled
  // with the songs it resembles.
  if (q.length < 4) return exact;
  const inTitle = new Set(exact.filter(h => SI.plainText(h.title).includes(q)));
  const index = fuzzyIndex(pool);
  const byId = new Map(pool.map(h => [h.id, h]));
  // A common phrase ("praise to the lord") matches many songs word for word, and the one meant can sit far down the list. Three or
  // more words that are nearly a whole line or title of a song bring that song up. One or two words stay a plain word search.
  const strong = !index || exact.length < 5 || q.split(/\s+/).length < 3 ? [] : index.search(query, 3).filter(r => r.score >= STRONG_LINE).map(r => byId.get(r.id)).filter(Boolean);
  const found = [...new Set([...inTitle, ...strong, ...exact])];
  if (!index || exact.length >= 5) return found;
  const have = new Set(exact.map(h => h.id));
  return [...found, ...index.search(query, 8).filter(r => !have.has(r.id)).map(r => byId.get(r.id)).filter(Boolean)];
}

// How close a typed phrase must be to a line or title (the matcher's score, 1 = all of it) to move that song up a long list.
// Measured on the hymn bank (28 Nov 2026): the song meant scores about 1.0, the next best 0.77 or less.
const STRONG_LINE = 0.8;

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { HYMNS, searchHymns, surelyMeant, uniqueHymns, allHymns, setLibrarySongs, cleanBankLine };
} else {
  window.searchHymns    = searchHymns;
  window.uniqueHymns    = uniqueHymns;
  window.surelyMeant    = surelyMeant;
  window.loadHymnBank   = loadHymnBank;
  window.setLibrarySongs = setLibrarySongs;
  window.allHymns       = allHymns;
}

})();
