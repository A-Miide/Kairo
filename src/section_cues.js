// KAIRO — which slide a called section means.
//
// The band's guide track (spoken calls) or a track app's MIDI markers name the section starting
// now: "Chorus", "Verse 2", or nothing at all for "the next one". This picks that section in the
// song that is open and gives the slide it starts on. Pure: names and slide lists in, an index out,
// so it runs the same in the app (service_follower.js) and in tests.
//
// A song's slides come in play order, each with the block (section) it belongs to; a block can be
// played more than once (a chorus after each verse), and consecutive slides of one block are one
// section. Labels are the blocks' names, "Chorus", "Verse 1", "Pre-Chorus", whatever the person
// typed, so names are compared by a base word and an optional number (`key`), never as text.
(function (root) {
  'use strict';

  const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  // Short forms a call or a label may use for a base name.
  const SHORT_FORMS = { turn: 'turnaround', pre: 'prechorus', end: 'ending' };
  // Other names a church may use for the same part, in the order they are tried. Used only when
  // the called name is not in the song at all. Each is a part that does the same job: a refrain is
  // a chorus; a channel is the lift between verse and chorus; a turnaround, interlude and an
  // instrumental are all the band alone; an outro, ending and tag all close the song; a solo is
  // played over the instrumental; a vamp repeats a tag.
  const ALTERNATIVES = {
    refrain: ['chorus'],
    chorus: ['refrain'],
    prechorus: ['channel'],
    channel: ['prechorus'],
    turnaround: ['interlude', 'instrumental'],
    interlude: ['turnaround', 'instrumental'],
    instrumental: ['interlude', 'turnaround'],
    outro: ['ending', 'tag'],
    ending: ['outro', 'tag'],
    tag: ['ending', 'outro'],
    postchorus: ['tag'],
    solo: ['instrumental'],
    vamp: ['tag'],
  };

  function asNumber(w) {
    if (/^\d+$/.test(w)) return Number(w);
    return Object.prototype.hasOwnProperty.call(NUMBER_WORDS, w) ? NUMBER_WORDS[w] : null;
  }

  // A name's comparable base and number: "Verse One" is { base: 'verse', n: 1 }, "Pre-Chorus" is
  // { base: 'prechorus', n: null }, "Chorus x2" is { base: 'chorus', n: null }.
  function key(name) {
    const cleaned = String(name == null ? '' : name).toLowerCase().replace(/×/g, 'x').replace(/[^\p{L}\p{N}\s]/gu, '');
    const words = cleaned.split(/\s+/).filter(w => w && !/^(x\d+|\d+x)$/.test(w));
    let n = null;
    if (words.length > 1) {
      const v = asNumber(words[words.length - 1]);
      if (v != null) { n = v; words.pop(); }
    }
    const joined = words.join('');
    return { base: SHORT_FORMS[joined] || joined, n };
  }

  // The name of a part a line gives when that is all it says, however a song sheet writes it ("(CHORUS X2):" is "Chorus x2"), or ''.
  // import.rs reads imported files by the same rule.
  const PART_LINE = /^(?:repeat )?((?:verse|stanza|(?:pre|post)[ -]?chorus|chorus|refrain|solo|bridge|tag|hook|intro|interlude|instrumental|vamp|breakdown|coda|outro|ending)(?: ?(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten))?(?:[ ,-]*(?:x ?\d{1,2}|\d{1,2} ?(?:x|times)|twice))?)$/i;
  function partName(line) {
    const said = String(line == null ? '' : line).replace(/×/g, 'x').replace(/[[\](){}*_–—]/g, ' ').replace(/\s+/g, ' ').replace(/^[ -]+|[ :.-]+$/g, '');
    const m = PART_LINE.exec(said);
    if (!m) return '';
    return m[1].toLowerCase().replace(/[ ,-]*(?:x ?(\d+)|(\d+) ?(?:x|times)|twice)$/, (_, a, b) => ` x${a || b || 2}`)
      .replace(/^(pre|post)[ -]?chorus/, '$1-chorus').replace(/(^|[ -])(?!x\d)([a-z])/g, (_, gap, c) => gap + c.toUpperCase());
  }

  // The first of `idx` after `after`, else the first.
  function pick(idx, after) {
    return idx.find(i => i > after) ?? idx[0];
  }

  // Verses with the same number are the same words; other verses are not. With `exact` (a track
  // app's cue) a verse the song doesn't have is nothing: the numbered one, or, when no verse is
  // numbered, the nth verse block in the order they first play (`blocks` says which block each
  // label is).
  function verseAt(n, found, keys, blocks) {
    if (found.some(i => keys[i].n != null)) return found.filter(i => keys[i].n === n);
    const block = (i) => (blocks ? blocks[i] : i);
    const nth = [...new Set(found.map(block))][n - 1];
    return found.filter(i => block(i) === nth);
  }

  // The index in `labels` (play order) of the section a call means, or -1.
  function sectionFor(call, labels, after = -1, { exact = false, blocks = null } = {}) {
    const want = key(call);
    if (!want.base) return -1;
    const keys = (labels || []).map(key);
    const indexes = (base) => keys.reduce((out, k, i) => (k.base === base ? out.concat(i) : out), []);
    for (const base of [want.base, ...(ALTERNATIVES[want.base] || [])]) {
      const all = indexes(base);
      if (!all.length) continue;
      if (exact && base === 'verse' && want.n != null) {
        const verses = verseAt(want.n, all, keys, blocks);
        return verses.length ? pick(verses, after) : -1;
      }
      // The number asked for if there is one; any number of that name if not.
      const numbered = want.n == null ? [] : all.filter(i => keys[i].n === want.n);
      return pick(numbered.length ? numbered : all, after);
    }
    return -1;
  }

  // The song's sections in play order: runs of slides with one blockIndex.
  function sectionsOf(slides) {
    const out = [];
    (slides || []).forEach((s, i) => {
      const last = out[out.length - 1];
      if (last && last.blockIndex === s.blockIndex) return;
      out.push({ blockIndex: s.blockIndex, first: i, end: i });
    });
    out.forEach((sec, i) => { sec.end = i + 1 < out.length ? out[i + 1].first : (slides || []).length; });
    return out;
  }

  // Where to go for a call: { index, section } (index is the section's first slide), or { why }.
  // An empty call is the section after the one on screen (the first if none is).
  function target(call, slides, labels, live, { exact = false } = {}) {
    const said = call == null ? '' : String(call).trim();
    const sections = sectionsOf(slides);
    const labelOf = (sec) => (labels && labels[sec.blockIndex]) || '';
    const cur = Number.isInteger(live) ? sections.findIndex(sec => live >= sec.first && live < sec.end) : -1;
    if (!said) {
      const next = cur + 1;
      if (next >= sections.length) return { why: 'no next section' };
      return { index: sections[next].first, section: labelOf(sections[next]) || 'Next section' };
    }
    const at = sectionFor(said, sections.map(labelOf), cur, { exact, blocks: sections.map(sec => sec.blockIndex) });
    if (at < 0) return { why: `no ${said}` };
    return { index: sections[at].first, section: labelOf(sections[at]) || said };
  }

  const api = { key, partName, sectionFor, target };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KairoSectionCues = api;
})(typeof window !== 'undefined' ? window : globalThis);
