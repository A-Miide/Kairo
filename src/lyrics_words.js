'use strict';

// What was heard, in the song's own words. The speech engine mishears singing ("is anyone neighbor to break the sea"); when
// the words clearly follow a song whose lyrics are known, the lyrics can be shown instead. Only for showing: what follows the
// song and what finds verses still work from the words as heard, or a wrong song would confirm itself.
//
//   songWords(lines, lang)      a song ready to compare with: every word in order, with its line
//   asLyrics(song, heard, near) [{ text, lyric, heard }] in order: stretches of the song, and what isn't in it as heard; `near`
//                               is the words on the screen now, which are likelier, so less of them needs to be heard right
//   onlyLyrics(song, heard, near, sung) …while the song is being followed: a word or two of the slide is its words too, and what is left
//                               over is a mishearing, left out; when it isn't surely singing (`sung`), more than a few words
//                               are someone talking, kept as heard
//   sungLine(song, heard)       the one line of the song that fits best, in full ("" when none does)
(function (root) {
  const LF = () => (typeof require === 'function' && typeof module !== 'undefined' ? require('./lyrics_follow.js') : root.KairoLyricsFollow);

  const MIN_WORDS = 3;        // fewer shared words than this say nothing
  const SURE_WORDS = 4;       // fewer than this only as a whole line, or word for word ("I have come" is anyone's)
  const MIN_LETTERS = 10;     // …nor do a few tiny ones ("the Lord is")
  const MIN_SHARE = 0.6;      // of the words on each side that must agree
  const MIN_TELLING = 2;      // words that say which song it is; one is enough for a whole line. A misheard one counts half
  // Of the words on the screen now: "is anyone neighbor to braid the break in the sea" is that line, badly heard.
  const NEAR = { words: 3, sure: 3, letters: 8, share: 0.45, tells: 1, line: 0 };   // (line: telling words a whole line needs)
  // What is left over is compared by its letters, run together: "easy worthy" shares one word with "is He worthy", and nearly
  // every letter. Only with the words on the screen, and only this much of it may differ.
  const SOUND = { letters: 7, differs: 0.28 };
  // …or by its consonants, which singing keeps: "easy" and "is he" are the same but for them.
  const CONSONANTS = { letters: 4, differs: 0.25, exact: 6 };   // fewer than `exact` must all agree
  const consonants = (key) => key.replace(/[aeiouyh]/g, '');
  const EDGE_WORDS = 2;       // words lost at a line's edge that are taken as misheard, not left over
  const LAST_WORDS = 60;      // a longer stretch than this is talk, unless the song is being followed: then it is taken this much at a time
  const TALK_WORDS = 5;       // this many words that aren't the song's are someone talking

  // The stretch of `words` whose letters come closest to all of `heard`, or null.
  function bySound(heard, words) {
    return closest(heard, words, (w) => w.key, SOUND) || closest(heard, words, (w) => consonants(w.key), CONSONANTS);
  }
  function closest(heard, words, part, need) {
    const h = heard.map(part).join(''), t = words.map(part).join('');
    if (h.length < need.letters || !t) return null;
    let prev = Array.from({ length: t.length + 1 }, (_, j) => ({ d: 0, from: j }));
    for (let i = 1; i <= h.length; i++) {
      const row = [{ d: i, from: 0 }];
      for (let j = 1; j <= t.length; j++) {
        const both = prev[j - 1].d + (h[i - 1] === t[j - 1] ? 0 : 1), skipHeard = prev[j].d + 1, skipSong = row[j - 1].d + 1;
        const d = Math.min(both, skipHeard, skipSong);
        row.push({ d, from: d === both ? prev[j - 1].from : d === skipHeard ? prev[j].from : row[j - 1].from });
      }
      prev = row;
    }
    let end = 0;
    prev.forEach((c, j) => { if (c.d < prev[end].d) end = j; });
    const { d, from } = prev[end];
    if (d > (h.length < (need.exact || 0) ? 0 : need.differs * h.length)) return null;
    // The words more than half inside it.
    let at = 0, l0 = -1, l1 = -1;
    words.forEach((w, i) => {
      const inside = Math.min(end, at + part(w).length) - Math.max(from, at);
      if (inside * 2 > part(w).length) { if (l0 < 0) l0 = i; l1 = i + 1; }
      at += part(w).length;
    });
    return l0 < 0 ? null : { h0: 0, h1: heard.length, l0, l1 };
  }

  function songWords(lines, lang) {
    const F = LF();
    const all = [], texts = (lines || []).map((l) => String(l == null ? '' : l).trim()).filter(Boolean);
    const code = lang || F.detectLang(texts.join(' ').toLowerCase().split(/[^\p{L}\p{N}']+/u).filter(Boolean));
    texts.forEach((text, line) => text.split(/\s+/).forEach((raw) => { const key = F.key(raw, code); if (key) all.push({ raw, key, line }); }));
    return { words: all, lines: texts, lang: code };
  }

  // Words anyone says in any sentence: they agree with a song by chance.
  const EVERYDAY = new Set(('about after again all also always and any are around because been before being but came can come could did '
    + 'does doing done down each even ever every for from gave get getting give goes going gonna got had has have having hear her here him '
    + 'his how into its just know let life like listen look made make many more most much must need never not now off one only our out over '
    + 'own people please put really right said same saw say see seem she should some something take tell than that the their them then there '
    + 'these they thing things think this those through time today told too turn under until very want was way ways went were what when where '
    + 'which while who whole why will with word words work would yes yet you your yourself').split(' ').map((w) => LF().key(w, 'en')));
  const telling = (key) => key.length >= 3 && !EVERYDAY.has(key);

  // How alike two words sound on paper, 0..1.
  function alike(a, b) {
    if (a === b) return 1;
    if (LF().keyMatch(a, b)) return 0.9;
    const m = a.length, n = b.length;
    if (Math.min(m, n) < 4) return 0;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const row = [i];
      for (let j = 1; j <= n; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = row;
    }
    const s = 1 - prev[n] / Math.max(m, n);
    return s >= 0.6 ? s : 0;
  }

  // The stretch of `heard` and the stretch of the song that agree best (a local alignment, word by word), or null.
  const FAR = { words: MIN_WORDS, sure: SURE_WORDS, letters: MIN_LETTERS, share: MIN_SHARE, tells: MIN_TELLING, line: 1 };
  function bestStretch(heard, words, need) {
    const n = heard.length, m = words.length, score = [new Float32Array(m + 1)], from = [new Uint8Array(m + 1)];
    let top = 0, ti = 0, tj = 0;
    for (let i = 1; i <= n; i++) {
      const s = new Float32Array(m + 1), f = new Uint8Array(m + 1), up = score[i - 1];
      for (let j = 1; j <= m; j++) {
        const like = alike(heard[i - 1].key, words[j - 1].key);
        const both = up[j - 1] + (like ? 2 * like : -0.8), skipHeard = up[j] - 0.9, skipSong = s[j - 1] - 0.9;
        const best = Math.max(0, both, skipHeard, skipSong);
        s[j] = best;
        f[j] = best === 0 ? 0 : best === both ? 1 : best === skipHeard ? 2 : 3;
        if (best > top) { top = best; ti = i; tj = j; }
      }
      score.push(s); from.push(f);
    }
    if (!top) return null;
    let i = ti, j = tj, shared = 0, letters = 0, tells = 0;
    while (from[i][j]) {
      const way = from[i][j];
      if (way === 1) {
        const k = heard[i - 1].key, w = words[j - 1].key, like = alike(k, w);
        if (like) { shared++; letters += k.length; if (telling(w)) tells += like >= 0.9 ? 1 : 0.5; }
        i--; j--;
      } else if (way === 2) i--; else j--;
    }
    const share = shared / Math.max(ti - i, tj - j);
    if (shared < need.words || letters < need.letters || share < need.share) return null;
    const line = words[j].line, wholeLine = (j === 0 || words[j - 1].line !== line) && (tj === m || words[tj].line !== line);
    if (shared < need.sure && share < 1 && !wholeLine) return null;
    if (tells < (wholeLine && share >= MIN_SHARE ? need.line : need.tells)) return null;
    return { h0: i, h1: ti, l0: j, l1: tj, shared };
  }

  // A word or two short of the line's edge, with as many heard words left over there: those were misheard too.
  function toLineEdges(s, heard, words) {
    let start = s.l0, end = s.l1;
    while (start > 0 && words[start - 1].line === words[s.l0].line) start--;
    while (end < words.length && words[end].line === words[s.l1 - 1].line) end++;
    const before = s.l0 - start, after = end - s.l1;
    if (before && before <= EDGE_WORDS && s.h0 >= before) { s.l0 = start; s.h0 -= before; }
    if (after && after <= EDGE_WORDS && heard.length - s.h1 >= after) { s.l1 = end; s.h1 += after; }
    return s;
  }

  function stretches(heard, words, need = FAR) {
    if (heard.length < MIN_WORDS) return [];
    const s = bestStretch(heard, words, need);
    if (!s) return [];
    toLineEdges(s, heard, words);
    const after = stretches(heard.slice(s.h1), words, need).map((x) => ({ ...x, h0: x.h0 + s.h1, h1: x.h1 + s.h1 }));
    return [...stretches(heard.slice(0, s.h0), words, need), s, ...after];
  }

  const heardWords = (song, text) => String(text || '').trim().split(/\s+/).filter(Boolean).map((raw) => ({ raw, key: LF().key(raw, song.lang) }));

  // What the whole song shows clearly first, then the words on the screen in what is left between.
  function found(all, song, near) {
    const sure = stretches(all, song.words).map((s) => ({ ...s, words: song.words }));
    if (!near || !near.words.length) return sure;
    const out = [];
    let at = 0;
    const put = (s, from) => out.push({ ...s, h0: s.h0 + from, h1: s.h1 + from, words: near.words });
    const sound = (a, b) => { const s = b > a && bySound(all.slice(a, b), near.words); if (s) put(s, a); };
    const fill = (end) => {
      let from = at;
      for (const s of stretches(all.slice(at, end), near.words, NEAR)) { sound(from, at + s.h0); put(s, at); from = at + s.h1; }
      sound(from, end);
    };
    for (const s of sure) { fill(s.h0); out.push(s); at = s.h1; }
    fill(all.length);
    return out;
  }

  function asLyrics(song, text, near) {
    const all = heardWords(song, text), said = (a, b) => all.slice(a, b).map((w) => w.raw).join(' ');
    if (!song.words.length || all.length > LAST_WORDS) return [{ text: said(0), lyric: false }];
    const out = [];
    let at = 0;
    for (const s of found(all, song, near)) {
      if (s.h0 > at) out.push({ text: said(at, s.h0), lyric: false });
      out.push({ text: s.words.slice(s.l0, s.l1).map((w) => w.raw).join(' '), lyric: true, heard: said(s.h0, s.h1) });
      at = s.h1;
    }
    if (at < all.length) out.push({ text: said(at), lyric: false });
    return out;
  }

  function onlyLyrics(song, text, near, sung) {
    const all = heardWords(song, text), parts = [];
    for (let i = 0; i < all.length; i += LAST_WORDS) parts.push(...asLyrics(song, all.slice(i, i + LAST_WORDS).map((w) => w.raw).join(' '), near));
    return parts.map((p) => {
      if (p.lyric) return p;
      const keys = heardWords(near, p.text).map((w) => w.key), n = keys.length;
      const at = n ? near.words.findIndex((_, i) => keys.every((k, j) => near.words[i + j]?.key === k)) : -1;
      if (at >= 0) return { text: near.words.slice(at, at + n).map((w) => w.raw).join(' '), lyric: true, heard: p.text };
      return sung || n < TALK_WORDS ? null : p;
    }).filter(Boolean);
  }

  function sungLine(song, text) {
    const all = heardWords(song, text).slice(-LAST_WORDS);
    let best = null;
    for (const s of stretches(all, song.words)) if (!best || s.shared >= best.shared) best = s;
    if (!best) return '';
    const count = new Map();
    for (let i = best.l0; i < best.l1; i++) count.set(song.words[i].line, (count.get(song.words[i].line) || 0) + 1);
    return song.lines[[...count].sort((a, b) => b[1] - a[1])[0][0]];
  }

  const API = { songWords, asLyrics, onlyLyrics, sungLine };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.KairoLyricsWords = API;
})(typeof window !== 'undefined' ? window : null);
