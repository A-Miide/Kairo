// KAIRO — Which song is being sung?
//
// The lyric follower (lyrics_follow.js) tracks a position in a song that is already live. This finds the
// song: it scores what the room is singing against every line of every song in the library and offers the
// likely ones. It only suggests; putting a song on screen is the operator's tap.
//
// The same matching as the follower, so a misheard word costs little and any script works: each lyric line
// becomes character 3-grams of its space-free text (2-grams for Chinese, Japanese, Thai and the like), the
// grams are weighted by how rare they are across the whole library, and the last few heard words are scored
// against the lines they share grams with. One line that fits is a hint; two or three different lines of the
// same song heard within a minute is a match. A line sung over and over adds little: a repeated chorus is not
// evidence of more of the song.
(function (root) {
  'use strict';

  const F = (typeof require === 'function' && typeof module !== 'undefined') ? require('./lyrics_follow.js') : root.KairoLyricsFollow;

  const DEFAULTS = {
    windowWords: 12,      // the most recent heard words scored each time
    minWindowChars: 14,   // fewer heard characters than this say too little to match
    minLineScore: 0.35,   // a line counts as heard at this score or better (0.42 missed too many lines when half the sung words never reach the transcript)
    minLineMass: 2.5,     // ...with this much rare-gram weight behind it (about 5 distinctive characters)
    memoryMs: 60000,      // evidence about a song fades after this long
    repeatCredit: 0.25,   // a line heard again counts this much of its score
    soloWords: 8,         // one line alone identifies a song only if it has this many words...
    soloScore: 0.75,      // ...and is matched this well; shorter lines ("Come quickly") are everyday speech
    matchScore: 0.62,     // a song is offered when its evidence adds up to this
    lead: 0.15,           // ...and leads the next different song by this much
    maxOffers: 3,
  };

  const CHAR_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

  function grams(s, n) {
    const out = new Set();
    if (!s) return out;
    if (s.length <= n) { out.add(s); return out; }
    for (let i = 0; i + n <= s.length; i++) out.add(s.substr(i, n));
    return out;
  }

  // A title with what marks a variant taken off, so "Mercy Said No (Dedicated To Ronald)", "CeCe Winans: Mercy Said No" and
  // "Mercy Said No [Trax]" are one song.
  function normTitle(t) {
    return String(t || '').toLowerCase()
      .replace(/\(.*?\)|\[.*?\]/g, ' ')
      .replace(/^[^:]{2,40}:\s+/, '')
      .replace(/\b(feat|ft)\.?\s.*$/, ' ')
      .replace(/[-–]\s*(live|lyrics?|remix|radio edit|instrumental|trax|acoustic)\b.*$/, ' ')
      .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }

  // Text as it is searched: lower case, no marks on the letters ("Olúwa" is found by "oluwa"), an apostrophe closing up ("can't",
  // "cant"), every other sign a space.
  function plainText(t) {
    return String(t || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[\u0027\u2018\u2019\u0060]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }

  // The names a title holds: "Goodness Of God - Jenn Johnson" and "Surrounded / Waymaker" hold two each; a version mark is no name.
  const VERSION_WORDS = /\b(?:live|single|version|radio|edit|remix|acoustic|official|lyrics?|video|audio|studio|reprise)\b/g;
  const titleNames = (t) => String(t || '').split(/\s+[-–—|]\s+|\//).map((p) => plainText(normTitle(p)).replace(VERSION_WORDS, '').replace(/ /g, '')).filter((p) => p.length >= 2);
  const sharesTitle = (a, b) => { const x = titleNames(a.title); return titleNames(b.title).some((n) => x.includes(n)); };
  const isMedley = (s) => /\//.test(s.title || '');

  // Whether two songs are one, by their words: { title, author, text }. Under the same title, whoever sings it, 0.3 of the shorter
  // one's word pairs in the other (recordings of one song shared 0.42 or more, other songs 0.12 or less, 21 Dec 2026); under another
  // title, most of both. "Oluwatosin" by two artists with other words is two songs. With no words to go by, an artist on both.
  const pairsOf = new WeakMap();
  function wordPairs(song) {
    if (!pairsOf.has(song)) { const w = plainText(song.text).split(' '); pairsOf.set(song, new Set(w.slice(1).map((x, i) => `${w[i]} ${x}`))); }
    return pairsOf.get(song);
  }
  function sameSong(a, b) {
    const titled = sharesTitle(a, b);
    const x = wordPairs(a), y = wordPairs(b), least = Math.min(x.size, y.size);
    if (least < 8) {
      const by = (s) => String(s.author || '').split(/[,&/;]|\b(?:feat|ft|and|with)\b\.?/i).map(plainText).filter(Boolean);
      return titled && (by(a).some((n) => by(b).includes(n)) || !by(a).length || !by(b).length);
    }
    let both = 0;
    x.forEach((p) => { if (y.has(p)) both++; });
    return titled ? both / least >= 0.3 : both / (x.size + y.size - both) >= 0.6;
  }
  // Whether `b` is the same song as `a` with more of its words: many uploads stop after a verse and a chorus. It must hold nearly
  // all of `a`, so another arrangement never takes a song's place.
  function isFuller(b, a) {
    const lines = (t) => new Set(String(t || '').split(/\r?\n/).map(plainText).filter(Boolean));
    const x = lines(a.text), y = lines(b.text), words = ` ${plainText(b.text)} `;
    if (y.size <= x.size || isMedley(b) || !sharesTitle(a, b)) return false;
    return [...x].filter((l) => words.includes(` ${l} `)).length >= 0.8 * x.size;
  }
  // A list with each song once, in the place of its first copy. `asSong` reads an entry; `keep` ones always stay; with `fullest`,
  // the copy with the most of the words is the one shown, and the song itself rather than a medley with it.
  function uniqueSongs(list, asSong, keep, fullest) {
    const out = [], songs = [];
    for (const item of list) {
      const song = asSong(item), at = keep && keep(item) ? -1 : songs.findIndex((s) => sameSong(s, song));
      if (at >= 0) {
        if (fullest && (isFuller(song, songs[at]) || (isMedley(songs[at]) && !isMedley(song) && sharesTitle(song, songs[at])))) { out[at] = item; songs[at] = song; }
        continue;
      }
      out.push(item); songs.push(song);
    }
    return out;
  }

  // A title as it is shown: the artist, hashtags and version marks taken off ("chris tomlin holy forever" and
  // "HOLY FOREVER | Chris Tomlin #worship" are "Holy Forever"), and capitals put right when it came all in one case.
  function cleanTitle(title, artist) {
    let t = String(title || '').replace(/#\S+/g, ' ').split(/\s+\|\s+/)[0];
    t = t.replace(/\s*[\(\[](?:[^\)\]]*\b(?:live|remix|official|audio|video|lyrics?|trax|acoustic|version|feat|ft|dedicated)\b[^\)\]]*)[\)\]]/gi, ' ');
    t = t.replace(/\s+[-–]\s+(?:live|lyrics?|remix|official.*|audio|video|trax|acoustic).*$/i, '').replace(/\s+(?:feat|ft)\.?\s.*$/i, '');
    const first = String(artist || '').split(/[,&/]/)[0].trim().toLowerCase();
    const dash = t.search(/\s+[-–]\s+/);
    if (dash > 0 && first.length > 2 && t.slice(dash).toLowerCase().replace(/^\s*[-–]\s*/, '').startsWith(first)) t = t.slice(0, dash);   // "Holy Forever - Bethel Music, Jenn Johnson"
    t = t.replace(/\s*[\(\[](?:espa[nñ]ol|spanish|portugu[eê]s|portuguese|fran[cç]ais|french|en espa[nñ]ol)[\)\]]/gi, '');
    const a = String(artist || '').split(/[,&/]|\bfeat\.?|\bft\.?/i)[0].trim();
    if (a.length > 2) {
      const esc = a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      t = t.replace(new RegExp(`^\\s*${esc}\\s*[:\\-–]?\\s+`, 'i'), '').replace(new RegExp(`\\s*[:\\-–]?\\s+${esc}\\s*$`, 'i'), '');
    }
    t = t.replace(/^[^:]{2,30}:\s+(?=\S)/, (m) => (/\s/.test(m.trim()) || m.length < 18 ? '' : m)).replace(/\s+/g, ' ').trim();
    if (t && (t === t.toLowerCase() || t === t.toUpperCase())) t = t.toLowerCase().replace(/(^|[\s(\-])(\p{L})/gu, (m, p1, p2) => p1 + p2.toUpperCase());
    return t || String(title || '').trim();
  }

  // A medley, a praise break or a whole service's lyrics ("Hallelujah Challenge Praise Medley"): many songs in one, so no one song is
  // being sung and nothing is gained by offering it. By its title, or by its length: a song has about 25 distinct lines, 97 in 100
  // under 80, and a long gospel one with its ad-libs under 150.
  const SERVICE_TITLE_RE = /medl[e]?y|mash-?up|mega-?mix|non-?stop|praise break|worship session|spontaneous worship|full (service|album)|compilation|praise (&|and) worship|ministration|\b\d+\s*hours?\b/i;
  const SERVICE_MAX_DISTINCT_LINES = 150;
  // Left out altogether, one song or many, however it is written ("Hallelujah Challenge", "#hallelujahchallenge"), in the title or
  // the artist. scripts/worship-pack/collect.py has the same rule.
  const BLOCKED_RE = /hall?el+u+[jy]ah?[\W_]*challenge/i;
  function looksLikeService(title, lyrics, artist) {
    if (BLOCKED_RE.test(`${title || ''}\n${artist || ''}`)) return true;
    if (SERVICE_TITLE_RE.test(String(title || ''))) return true;
    const lines = new Set(String(lyrics || '').split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter(Boolean));
    return lines.size > SERVICE_MAX_DISTINCT_LINES;
  }

  // LRCLIB sometimes files a song under its singer's name with the song's title as the artist ("Charity Gayle" by "I Speak Jesus").
  // The title is what is sung: the right way round it is in the lyrics and the singer's name is not. Swapped only on that evidence.
  function orientTitle(title, artist, lyrics) {
    const flat = (t) => ` ${String(t || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
    const heard = flat(lyrics);
    const inLyrics = (t) => { const f = flat(normTitle(t)); return f.trim().length >= 4 && heard.includes(f); };
    const first = String(artist || '').split(/[,&/]|\bfeat\.?|\bft\.?/i)[0].trim();
    if (title && first && !inLyrics(title) && inLyrics(first)) return { title: first, artist: String(title).trim() };
    return { title, artist };
  }

  // The lines of a song as the matcher sees them: space-free keys, one entry per distinct text.
  function songLines(song) {
    const seen = new Set();
    const out = [];
    for (const b of (song && song.blocks) || []) {
      for (const raw of (b.lines || [])) {
        for (const part of String(raw == null ? '' : raw).split(/\n+/)) {
          const toks = F.tokenizeKeys(part, song.lang);
          const s = toks.join('');
          if (s.length < 6 || seen.has(s)) continue;
          seen.add(s);
          out.push({ text: part.trim(), s, words: toks.length });
        }
      }
    }
    return out;
  }

  function SongIdentifier(songs, config) {
    this.cfg = Object.assign({}, DEFAULTS, config || {});
    this.songs = [];
    this.lines = [];           // { song, text, s, gset }
    this.df = new Map();       // gram -> number of lines holding it
    this.inv = new Map();      // gram -> [line index]
    this.evidence = new Map(); // song index -> Map(line index -> { score, at, seen })
    this.heard = [];           // recent keys, newest last
    this.n = 3;
    (songs || []).forEach((s) => this._add(s));
    this._weigh();
  }

  SongIdentifier.prototype._add = function (song) {
    if (!song || !song.id) return;
    const si = this.songs.length;
    this.songs.push(song);
    for (const l of songLines(song)) {
      const cjk = [...l.s].some((c) => CHAR_SCRIPT_RE.test(c));
      const n = cjk ? 2 : 3;
      const gset = grams(l.s, n);
      const li = this.lines.length;
      this.lines.push({ song: si, text: l.text, s: l.s, gset, n, words: l.words });
      gset.forEach((g) => {
        this.df.set(g, (this.df.get(g) || 0) + 1);
        let arr = this.inv.get(g);
        if (!arr) { arr = []; this.inv.set(g, arr); }
        arr.push(li);
      });
    }
  };

  SongIdentifier.prototype._weigh = function () {
    const N = Math.max(2, this.lines.length);
    const logN = Math.log(1 + N);
    this.w = new Map();
    this.df.forEach((d, g) => this.w.set(g, Math.log(1 + N / d) / logN));
    this.lines.forEach((l) => { let t = 0; l.gset.forEach((g) => { t += this.w.get(g); }); l.total = t; });
  };

  // Score the heard window against every line it shares a gram with: [{ li, score, mass }], best first.
  SongIdentifier.prototype._scoreWindow = function (windowKeys) {
    const s = windowKeys.join('');
    if (s.length < this.cfg.minWindowChars) return [];
    const cjk = [...s].some((c) => CHAR_SCRIPT_RE.test(c));
    const wg = grams(s, cjk ? 2 : 3);
    let W = 0;
    const hit = new Map();               // line index -> weight shared with the window
    wg.forEach((g) => {
      const wt = this.w.get(g);
      if (wt === undefined) return;      // a gram no lyric holds
      W += wt;
      for (const li of this.inv.get(g)) hit.set(li, (hit.get(li) || 0) + wt);
    });
    if (W <= 0) return [];
    const out = [];
    hit.forEach((I, li) => {
      const l = this.lines[li];
      const dice = (2 * I) / (W + l.total);
      const score = dice;                // half a line sung still scores high: the heard grams are all in it
      if (score >= this.cfg.minLineScore && I >= this.cfg.minLineMass) out.push({ li, score, mass: I });
    });
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, 12);
  };

  // Feed the words just heard (a final or an interim); returns the songs that now look right, best first.
  SongIdentifier.prototype.feed = function (text, now) {
    now = now == null ? Date.now() : now;
    const keys = F.tokenizeKeys(text, undefined);
    this.heard = this.heard.concat(keys).slice(-60);
    const win = this.heard.slice(-this.cfg.windowWords);
    // One line per song per hearing: a phrase that fits two lines of one hymn ("Jesus Christ") is one piece of evidence.
    const bestPerSong = new Map();
    for (const m of this._scoreWindow(win)) {
      const si = this.lines[m.li].song;
      if (!bestPerSong.has(si)) bestPerSong.set(si, m);
    }
    for (const m of bestPerSong.values()) {
      const l = this.lines[m.li];
      let byLine = this.evidence.get(l.song);
      if (!byLine) { byLine = new Map(); this.evidence.set(l.song, byLine); }
      const prev = byLine.get(m.li);
      if (!prev) byLine.set(m.li, { score: m.score, at: now, seen: 1 });
      else { prev.score = Math.max(prev.score, m.score); prev.at = now; prev.seen++; }
    }
    return this.matches(now);
  };

  SongIdentifier.prototype.matches = function (now) {
    now = now == null ? Date.now() : now;
    const ranked = [];
    this.evidence.forEach((byLine, si) => {
      const live = [];
      byLine.forEach((e, li) => {
        if (now - e.at > this.cfg.memoryMs) byLine.delete(li);
        else live.push({ li, score: e.score, seen: e.seen });
      });
      if (!live.length) return;
      live.sort((a, b) => b.score - a.score);
      // The best line counts whole; every other distinct line adds, a line heard again adds a little.
      let total = 0;
      live.slice(0, 4).forEach((x, i) => { total += (i === 0 ? 1 : 0.8) * x.score * (1 + (x.seen > 1 ? this.cfg.repeatCredit : 0)); });
      const best = live[0];
      // Two different lines of one song, or one long line matched well. A short phrase alone is everyday speech.
      const solo = this.lines[best.li].words >= this.cfg.soloWords && best.score >= this.cfg.soloScore;
      if (live.length < 2 && !solo) return;
      ranked.push({ song: this.songs[si], id: this.songs[si].id, title: this.songs[si].title, score: total, lines: live.length, line: this.lines[best.li].text });
    });
    ranked.sort((a, b) => b.score - a.score);
    const out = [];
    // The same song under two titles ("Holy Forever", "Holy Forever - Bethel Music, Jenn Johnson", "Holy Forever (Español) & ..."): one
    // card, from the best-scoring copy, named by the shortest title.
    const same = (a, b) => a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
    for (let i = 0; i < ranked.length && out.length < this.cfg.maxOffers; i++) {
      const r = ranked[i];
      if (r.score < this.cfg.matchScore) break;
      const n = normTitle(r.title);
      const dup = out.find((o) => same(o._n, n));
      if (dup) { if (n.length < dup._n.length) { dup.title = r.title; dup._n = n; } continue; }
      // Songs sharing their words (a hymn in two collections) are alternatives; a clear leader stands alone.
      if (i > 0 && ranked[0].score - r.score > this.cfg.lead) break;
      r._n = n;
      out.push(r);
    }
    out.forEach((o) => { delete o._n; });
    if (out.length > 1 && ranked.length > out.length && out[out.length - 1].score - ranked[out.length].score < 0) return out;
    return out;
  };

  // Songs a typed phrase resembles, best first ([{ id, score }]): a title, a line or part of one, with a typo or a word wrong or
  // missing. The same character-gram matching as listening, minus the evidence rules: a person typed this and wants candidates.
  SongIdentifier.prototype.search = function (text, max) {
    const keys = F.tokenizeKeys(text, undefined);
    if (keys.join('').length < 4) return [];
    const saved = this.cfg.minWindowChars;
    this.cfg.minWindowChars = 4;
    let hits;
    try { hits = this._scoreWindow(keys.slice(-this.cfg.windowWords)); } finally { this.cfg.minWindowChars = saved; }
    const best = new Map();
    for (const h of hits) {
      const si = this.lines[h.li].song;
      if (!best.has(si) || best.get(si) < h.score) best.set(si, h.score);
    }
    // One or two words are no match for a song unless they are nearly all of a title or line.
    const floor = keys.length <= 2 ? 0.7 : 0;
    return [...best].filter(([, score]) => score >= floor).sort((a, b) => b[1] - a[1]).slice(0, max || 10).map(([si, score]) => ({ id: this.songs[si].id, score }));
  };

  SongIdentifier.prototype.reset = function () { this.evidence.clear(); this.heard = []; };

  const API = { SongIdentifier, songLines, normTitle, plainText, sameSong, isFuller, uniqueSongs, cleanTitle, orientTitle, looksLikeService, DEFAULTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.KairoSongIdentify = API;
})(typeof window !== 'undefined' ? window : null);
