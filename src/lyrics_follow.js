// KAIRO — Lyric follower ("karaoke" auto-advance)
//
// Given the song that's live and a rolling speech transcript of what's being
// sung, keep a cursor on the current LINE of the lyrics and advance the
// slide when the singers cross into the next block.
//
// This is ALIGNMENT, not transcription. We already know the song — we're
// tracking a position in known text, not recognising open vocabulary. Bad
// transcript words don't sink it: the matcher only needs a few of the recent
// words to land on the right line.
//
// Runs client-side (service.js already knows the live song + block index,
// already receives {type:'transcript'} over the WS, and already has the
// slide-advance call). The same engine is import-able in Node for the replay
// harness (scripts/follow-replay.js) — see the dual export at the bottom.
//
// Design notes:
//  • LANGUAGE-NEUTRAL. Text is normalised with Unicode NFD, combining marks
//    stripped (Yoruba tones and dots, French and Portuguese accents, Arabic
//    vowel marks), lowercased, punctuation dropped; letters and digits of any
//    script survive. Chinese, Japanese and Thai have no spaces, so each
//    character is a token. English phonetics (thee/thou, ph→f, -ing) apply
//    ONLY to songs detected as English.
//  • CHARACTER-LEVEL MATCHING. Each lyric line becomes a set of character
//    3-grams of its space-free text (2-grams for CJK/Thai). The last few
//    heard words, joined without spaces, are scored against each candidate
//    line with a weighted Dice overlap; n-grams are weighted by rarity within
//    the song, and grams that only occur inside the song's own most frequent
//    words count little. Joining the words without spaces is what survives a
//    speech engine splitting or merging words. A normalised edit distance on
//    the winning line is the final gate.
//  • Songs may be one deck or many in one: the matcher sees a flat list of
//    lines; block boundaries only decide which slide to show.
//  • FORWARD first: the cursor tracks a window of lines ahead of it. A wrong
//    auto-advance on a live screen is worse than a miss, so crossing into
//    another block needs a LOCK (strong score, enough rare content, a clear
//    lead over the runner-up, low edit distance) and the dwell floor.
//  • REPEATS: when the forward window has no lock (a chorus sung out of
//    order, a leader repeating an earlier line), a bounded global re-search
//    runs over every line. A jump needs a much clearer lead and two
//    consecutive updates (or one final segment). A line whose text appears on
//    several slides resolves to the next not-yet-visited occurrence.
//  • "Last words of the block's final line" ARMS an advance (anticipation, so
//    the slide flips as the last word lands). A locked match on a line of the
//    next block is the CATCH-UP trigger.
//  • A partial can still revise earlier words depending on the STT engine,
//    so every ingest re-scores only the RECENT TAIL of the transcript.
//    Stateless per call apart from the cursor and the repeat confirmation.
'use strict';

(function (root) {

  // ── normalisation ──────────────────────────────────────────────────────
  // Letters that do not decompose under NFD but that speech engines write
  // with their plain Latin neighbour (Hausa hooked letters, German ß, ...).
  const FOLD = {
    'ɓ': 'b', 'ɗ': 'd', 'ƙ': 'k', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ø': 'o',
    'đ': 'd', 'ł': 'l', 'ı': 'i', 'ɛ': 'e', 'ɔ': 'o', 'ŋ': 'ng',
  };
  const FOLD_RE = /[ɓɗƙßæœøđłıɛɔŋ]/g;
  const MARKS_RE = /\p{M}/gu;
  const NON_WORD_RE = /[^\p{L}\p{N}]/gu;
  // Scripts written without spaces between words: one character per token.
  const CHAR_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

  // Language-neutral word normal form.
  function norm(w) {
    let s = String(w || '').normalize('NFD').replace(MARKS_RE, '').toLowerCase();
    s = s.replace(FOLD_RE, (c) => FOLD[c]);
    return s.replace(NON_WORD_RE, '');
  }

  // Common sung-worship / STT confusions — folded so "thee"/"the",
  // "o"/"oh", "'tis"/"it is" don't cost a match. English only. Kept small on
  // purpose: over-folding erases the distinctive words the aligner leans on.
  const STT_SWAP = {
    thee: 'the', thou: 'the', thy: 'the', thine: 'the', ye: 'you',
    o: 'oh', ah: 'oh', tis: 'itis', twas: 'itwas', ere: 'before',
    unto: 'to', upon: 'on', art: 'are', hath: 'has', doth: 'does',
    'gonna': 'goingto', 'wanna': 'wantto',
  };

  // Cheap phonetic-ish key for English: fold the swap table, collapse doubled
  // letters, a few digraph reductions, drop a trailing "e", "-ing" → "-in".
  function englishRules(w) {
    if (STT_SWAP[w]) w = STT_SWAP[w];
    w = w.replace(/(.)\1+/g, '$1');
    w = w.replace(/ph/g, 'f').replace(/wr/g, 'r').replace(/kn/g, 'n').replace(/gh/g, '');
    w = w.replace(/ing$/, 'in');
    if (w.length > 3) w = w.replace(/e$/, '');
    return w;
  }

  // key(raw[, lang]): the word as the matcher sees it. English rules by
  // default (every existing caller is English); pass any other lang code
  // ('es', 'yo', 'x', ...) for the plain language-neutral form.
  function key(raw, lang) {
    const w = norm(raw);
    if (!w) return '';
    return (lang && lang !== 'en') ? w : englishRules(w);
  }

  // Split on whitespace; spaceless scripts are split into single characters.
  function splitWords(text) {
    const out = [];
    for (const piece of String(text || '').split(/\s+/)) {
      if (!piece) continue;
      if (!CHAR_SCRIPT_RE.test(piece)) { out.push(piece); continue; }
      let buf = '';
      for (const ch of Array.from(piece)) {
        if (CHAR_SCRIPT_RE.test(ch)) { if (buf) { out.push(buf); buf = ''; } out.push(ch); }
        else buf += ch;
      }
      if (buf) out.push(buf);
    }
    return out;
  }

  function tokenizeKeys(text, lang) {
    return splitWords(text).map((w) => key(w, lang)).filter(Boolean);
  }

  // Same folding as tokenizeKeys, but keeps each surviving key's real
  // audio-relative start/end (seconds) alongside it. Fed from Deepgram's own
  // `words` array (always present on a transcript event, no config needed),
  // threaded through the server -> WS -> onTranscript's meta.words. Built
  // directly from the source `words` array (not a separate map-then-filter
  // pass), so a dropped empty-key word can never desync a key from the wrong
  // timestamp. A spaceless-script word split into characters shares the
  // word's times.
  function tokenizeKeysWithTimes(words, lang) {
    const out = [];
    for (const w of (words || [])) {
      for (const piece of splitWords(w && w.word)) {
        const k = key(piece, lang);
        if (k) out.push({ key: k, start: w.start, end: w.end });
      }
    }
    return out;
  }

  // Two keys "match" if equal, or one is a prefix of the other and the
  // shorter is at least 4 chars (catches "believ"/"believed", "sing"/
  // "singing" that survived the -ing fold, etc.) — never for short keys,
  // where a prefix collision is usually coincidence.
  function keyMatch(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    const [s, l] = a.length <= b.length ? [a, b] : [b, a];
    return s.length >= 4 && l.startsWith(s);
  }

  // A song is English when enough of its words are English function words.
  // Words that are also common in other languages (was, me, no, in, he, we,
  // a, i) are left out on purpose.
  const EN_FUNCTION = new Set(('the and of you your my is are with for that this thy thou thee '
    + 'his our who shall from when will not have lord god').split(' '));
  function detectLang(tokens) {
    if (!tokens.length) return 'x';
    let hits = 0;
    for (const t of tokens) if (EN_FUNCTION.has(t)) hits++;
    return hits / tokens.length >= 0.18 ? 'en' : 'x';
  }

  // ── the song model ─────────────────────────────────────────────────────
  // song.blocks: [{ label, lines: [string] }]  (Kairo's hymn/song shape).
  // Optional song.lang forces the language ('en' or anything else).
  function charGrams(s, n) {
    const out = new Set();
    if (!s) return out;
    if (s.length <= n) { out.add(s); return out; }
    for (let i = 0; i + n <= s.length; i++) out.add(s.substr(i, n));
    return out;
  }

  function flattenSong(song, cfg) {
    cfg = cfg || {};
    const rawLines = [];  // [{ blockIdx, text }]
    const blockDefs = [];
    (song && song.blocks || []).forEach((b, bi) => {
      const first = rawLines.length;
      (b.lines || []).forEach((l) => {
        String(l == null ? '' : l).split(/\n+/).forEach((part) => { if (part.trim()) rawLines.push({ blockIdx: bi, text: part }); });
      });
      blockDefs.push({ bi, label: b.label, first });
    });

    // Language: explicit, else detected from the song's own words.
    const probe = [];
    rawLines.forEach((r) => splitWords(r.text).forEach((w) => { const k = norm(w); if (k) probe.push(k); }));
    const lang = (song && song.lang) || cfg.lang || detectLang(probe);

    const lines = [];
    const blocks = [];
    let unit = 0;
    blockDefs.forEach((bd, i) => {
      const l0 = lines.length;
      const start = unit;
      const stop = i + 1 < blockDefs.length ? blockDefs[i + 1].first : rawLines.length;
      for (let r = bd.first; r < stop; r++) {
        const toks = tokenizeKeys(rawLines[r].text, lang);
        if (!toks.length) continue;
        // What the backing or the leader says in the line: "(One more time)".
        const aside = tokenizeKeys((rawLines[r].text.match(/\([^)]*\)/g) || []).join(' '), lang).join('');
        lines.push({ idx: lines.length, blockIdx: bd.bi, toks, s: toks.join(''), aside, wstart: unit, wlen: toks.length, t: null });
        unit += toks.length;
      }
      blocks.push({ idx: bd.bi, label: bd.label || ('Part ' + (bd.bi + 1)), start, end: unit, len: unit - start, l0, l1: lines.length });
    });

    // Distinct line texts (a chorus on three slides is one text, three
    // occurrences) — rarity is counted over distinct texts.
    const byText = new Map();
    const texts = [];
    lines.forEach((ln) => {
      let t = byText.get(ln.s);
      if (!t) { t = { tid: texts.length, s: ln.s, aside: ln.aside, L: ln.s.length, toks: ln.toks, occ: [], gmap: null, cum: null, total: 0 }; byText.set(ln.s, t); texts.push(t); }
      t.occ.push(ln.idx);
      ln.t = t;
    });
    const T = texts.length;

    let spaceless = 0, allChars = 0;
    texts.forEach((t) => { allChars += t.L; for (const ch of t.s) if (CHAR_SCRIPT_RE.test(ch)) spaceless++; });
    const cjk = allChars > 0 && spaceless / allChars >= 0.5;
    const n = cjk ? 2 : 3;

    // The song's own most frequent words are its stopwords.
    const wordDf = new Map();
    texts.forEach((t) => new Set(t.toks).forEach((k) => wordDf.set(k, (wordDf.get(k) || 0) + 1)));
    const stopMin = Math.max(3, Math.ceil(0.2 * T));
    const isStop = (k) => wordDf.get(k) >= stopMin || (!cjk && k.length <= 1);

    // Per text: gram -> end offset of its first occurrence; plus which grams
    // ever sit on a non-stopword character.
    const df = new Map();
    const content = new Set();
    texts.forEach((t) => {
      const stopMask = [];
      t.toks.forEach((k) => { const st = isStop(k); for (let c = 0; c < k.length; c++) stopMask.push(st); });
      t.gmap = new Map();
      if (t.L <= n) {
        t.gmap.set(t.s, t.L);
        if (stopMask.some((x) => !x)) content.add(t.s);
      } else {
        for (let i = 0; i + n <= t.L; i++) {
          const g = t.s.substr(i, n);
          if (!t.gmap.has(g)) t.gmap.set(g, i + n);
          for (let c = i; c < i + n; c++) if (!stopMask[c]) { content.add(g); break; }
        }
      }
      t.gmap.forEach((_, g) => df.set(g, (df.get(g) || 0) + 1));
    });
    const logT = Math.log(1 + T);
    const w = new Map();
    df.forEach((d, g) => w.set(g, (Math.log(1 + T / d) / logT) * (content.has(g) ? 1 : 0.35)));

    // Cumulative weight by prefix length, for scoring a half-sung line.
    texts.forEach((t) => {
      t.cum = new Float64Array(t.L + 1);
      t.gmap.forEach((end, g) => { t.cum[Math.min(end, t.L)] += w.get(g); });
      for (let i = 1; i <= t.L; i++) t.cum[i] += t.cum[i - 1];
      t.total = t.cum[t.L];
    });

    return { lang, n, cjk, lines, blocks, texts, w };
  }

  // Score one heard window against one lyric text. Dice overlap of the
  // rarity-weighted grams, against the whole line and against the line's
  // opening (a line only half sung); the better of the two wins.
  function scoreText(model, t, win) {
    let I = 0, Ip = 0;
    const P = Math.min(t.L, Math.round(win.len * 1.1) + 3);
    for (const g of win.grams) {
      const end = t.gmap.get(g);
      if (end === undefined) continue;
      const wt = model.w.get(g);
      I += wt;
      if (end <= P) Ip += wt;
    }
    const full = (2 * I) / (win.W + t.total || 1);
    const pre = (2 * Ip) / (win.W + t.cum[P] || 1);
    return pre > full ? { score: pre, mass: Ip } : { score: full, mass: I };
  }

  // Semi-global edit distance: all of `h` (heard) against the best-fitting
  // stretch of `t` (lyric). Returns the cost, and where that stretch ends.
  function align(h, t) {
    const n = h.length, L = t.length;
    let prev = new Array(L + 1).fill(0);
    let cur = new Array(L + 1).fill(0);
    for (let i = 1; i <= n; i++) {
      cur[0] = i;
      const hc = h.charCodeAt(i - 1);
      for (let j = 1; j <= L; j++) {
        const sub = prev[j - 1] + (hc === t.charCodeAt(j - 1) ? 0 : 1);
        const del = prev[j] + 1;
        const ins = cur[j - 1] + 1;
        cur[j] = sub <= del ? (sub <= ins ? sub : ins) : (del <= ins ? del : ins);
      }
      const tmp = prev; prev = cur; cur = tmp;
    }
    let D = Infinity, e = 0;
    for (let j = 0; j <= L; j++) if (prev[j] < D) { D = prev[j]; e = j; }
    return { D, e };
  }

  // ── the follower ───────────────────────────────────────────────────────
  const DEFAULTS = {
    tailWords: 10,       // how many recent transcript words to score each ingest
    minDwellMs: 2500,    // a section stays up at least this long
    anticipate: false,   // true flips as the last words of a block's final line land; false waits to hear the first words of the next block
    confAdvance: 0.42,   // min confidence for an anticipation advance
    confHold: 0.25,      // below this, freeze — do not advance at all
    softScore: 0.5,      // line score that lets the cursor track along inside the block
    lockScore: 0.5,      // line score for a LOCK (needed to cross into another block)
    edSoft: 0.5,         // max normalised edit distance for a soft match
    edLock: 0.45,        // ...and for a lock
    minMass: 3.5,          // a lock needs this much rare-gram weight (~7 distinctive characters)
    leadMin: 0.05,       // a lock needs this lead over the runner-up line text
    recScore: 0.7,       // a repeat/out-of-order jump needs a much stronger match...
    recEd: 0.35,
    recMass: 6,
    recLead: 0.15,       // ...with a clearer lead...
    recMargin: 0.12,     // ...and a lead over whatever the forward window found
    aheadSecs: 1,        // the next slide is put up with this much of the last line still to sing, at the singers' pace...
    aheadMin: 1,         // ...counted in words, at least
    aheadMax: 3,         // ...and at most
    aheadConf: 0.75,     // the line must be as good as certain: 3 early turns in 32 h of preaching with a song left on, 31 at 0.42
    aheadWait: 1,        // endings let go by after one that was wrong (the singers did not go on to the next slide)
    openConfirm: 2,      // consecutive updates that must agree on an opening (one final segment is enough)
    openScore: 0.6,      // the opening line of a section, looked for once the last one is sung out or the place is lost:
    openEd: 0.42,        // few lines to tell apart, so a misheard one is enough...
    openMass: 3,
    openLead: 0.1,       // ...if it is clearly that opening and no other
    openMargin: 0.05,    // ...and fits better than going on from here
    openSame: 0.25,      // openings this alike (a share of their letters differing) are the same opening
    openLines: 1,        // lines a section may have left when it counts as sung out (the last one is often lost)
    openConf: 0.35,      // below this the place counts as lost
    backWords: 3,        // words in a row that take the song back to an earlier line, when only that line has them...
    backShared: 4,       // ...and when others have them too
    backLetters: 6,      // letters those words need between them
    backSame: 0.15,      // lines this alike (a share of their letters differing) are the same line
    pastLines: 2,        // the lines sung last...
    pastMargin: 0.1,     // ...that fit the words as well as one ahead, to within this
    skipWords: 4,        // words heard before a line of the section is passed over
    joinMs: 8000,        // a piece this soon after the last one goes on from it
    globalMaxLines: 600, // bound on the global re-search
    minSpanLines: 6,     // forward window is at least this many lines
    nearLines: 12,       // a line further ahead than this must be a lock...
    farMargin: 0.2,      // ...and fit this much better than any nearer one: a song kept as one long part says the same things again
    emitThrottleMs: 200,
    // How many blocks ahead of the immediate next one a catch-up may skip
    // past in one jump. 1 is right for songs: a verse genuinely dropped live
    // is the rare case. A caller tracking a deck presented in whatever order
    // the presenter chooses sets this higher to search further ahead.
    maxBlockSkip: 1,
  };

  function LyricsFollower(song, opts) {
    opts = opts || {};
    const cfg = Object.assign({}, DEFAULTS, opts.config || {});
    const model = flattenSong(song, cfg);

    this.cfg = cfg;
    this.model = model;
    this.lang = model.lang;
    this.lines = model.lines;
    this.blocks = model.blocks;
    // Heard-window sizes in tokens; spaceless scripts carry less per token.
    const scale = model.cjk ? 2 : 1;
    this.tailTokens = cfg.tailWords * scale;
    this.winSizes = [2, 3, 4, 5, 6, 8, 10].map((x) => x * scale).filter((x) => x <= this.tailTokens);
    this.nextLine = 0;       // index of the next line expected; nextLine-1 is the line being sung
    this.visited = new Array(this.lines.length).fill(false);
    this.pos = 0;            // cursor in word units across the whole song
    this.blockIdx = 0;       // the block currently DISPLAYED (only moves via _advanceTo)
    this.confidence = 0;     // 0..1, EMA of recent alignment quality
    this.rate = 2.3;         // tokens/sec, EMA
    this.armed = false;
    this._open = null;       // the opening of a section, awaiting confirmation
    this._heard = [];        // the heard tail at the previous ingest
    this._ended = [];        // the last words of the finished pieces, until joinMs after the last of them
    this._endedAt = null;
    this._clock = 0;         // tokens heard so far (counted by how far the tail slid)
    this._pressedAt = null;  // _clock when the operator last put a slide up, while words from before it are still in the tail
    this._movedAt = -Infinity; // _clock when the cursor last moved
    this._flip = null;       // the last anticipated flip: { to, at }
    this._noAnticipate = false;
    this._lastMatchAt = 0;
    // null, not 0 — this class is fed either real Date.now() or (see
    // scripts/follow-replay.js) a synthetic clock starting near 0, and
    // there's no absolute timestamp that's safely "in the past" for both
    // domains. null means the dwell floor doesn't apply until a real
    // advance/resync has set this once, in whatever clock domain ingest()
    // is being called with.
    this._lastAdvanceAt = null;
    this._lastEmitAt = 0;
    this.onPosition = opts.onPosition || function () {};
    this.onAdvance = opts.onAdvance || function () {};
    this.onBack = opts.onBack || function () {};
    // Slide `slide` is nearly sung out: the next one can go up. `slideEnds(lines)` answers a Map of a slide's last line (its
    // index in `lines`) to the slide; without it the follower waits to hear the next slide's words.
    this.onEnding = opts.onEnding || null;
    this._slideEnds = opts.slideEnds ? opts.slideEnds(this.lines, this.lang) : new Map();
    this._told = null;       // the last ending told: { at: the line, now, quiet: let go by }
    this._waitEnds = 0;      // endings still to be let go by, after one told wrongly
    this.enabled = true;
  }

  // Operator override — snap the cursor to a block (manual next/prev, or a
  // direct slide click). Auto-follow continues from there.
  LyricsFollower.prototype.resync = function (blockIdx, now, line) {
    const b = this.blocks[blockIdx];
    if (!b) return;
    // `line` (its own form of the line): a later slide of the section was put up.
    let at = b.l0;
    if (line) for (let i = b.l0; i < b.l1; i++) if (this.lines[i].s === line) { at = i; break; }
    this._wentElsewhere(at, now || Date.now());
    this.pos = this.lines[at] ? this.lines[at].wstart : b.start;
    this.blockIdx = blockIdx;
    this.nextLine = at;
    for (let i = 0; i < this.visited.length; i++) this.visited[i] = i < at;
    this.armed = false;
    this._movedAt = this._pressedAt = this._clock;
    this._lastAdvanceAt = now || Date.now();
    this.confidence = Math.max(this.confidence, 0.5); // trust the human
  };

  // A track app's cue put a section up, often a bar before it is sung: for `ms` the words still
  // being sung don't take the song back to another section. It is the dwell floor, made longer; a
  // resync (the operator's click) starts the usual floor again.
  LyricsFollower.prototype.hold = function (ms, now) {
    this._lastAdvanceAt = (now || Date.now()) + Math.max(0, ms - this.cfg.minDwellMs);
    this._movedAt = this._clock;
  };

  LyricsFollower.prototype.snapshot = function () {
    const b = this.blocks[this.blockIdx];
    return {
      blockIdx: this.blockIdx,
      blockLabel: b ? b.label : null,
      lineIdx: Math.max(0, this.nextLine - 1),
      confidence: Math.round(this.confidence * 100) / 100,
      rate: Math.round(this.rate * 100) / 100,
      posInBlock: b ? Math.max(0, Math.min(1, (this.pos - b.start) / Math.max(1, b.len))) : 0,
      armed: this.armed,
      frozen: this.confidence < this.cfg.confHold,
    };
  };

  // The recent heard tail as scorable windows: the last m tokens joined
  // WITHOUT spaces, for several m. The right m depends on how much of the
  // current line has been sung, so every size competes.
  LyricsFollower.prototype._windows = function (heard) {
    const w = this.model.w, n = this.model.n;
    const sizes = this.winSizes.filter((m) => m <= heard.length);
    if (heard.length && !sizes.includes(heard.length) && heard.length <= this.tailTokens) sizes.push(heard.length);
    const wins = [];
    for (const m of sizes) {
      const str = heard.slice(-m).join('');
      if (str.length < n) continue;
      const grams = charGrams(str, n);
      let W = 0;
      grams.forEach((g) => { W += w.has(g) ? w.get(g) : 1; });  // a gram the song never has is pure noise
      wins.push({ m, str, len: str.length, grams, W });
    }
    return wins;
  };

  // Score every distinct line text that occurs in lines [lo, hi]; best first.
  LyricsFollower.prototype._rank = function (lo, hi, wins) {
    const seen = new Set();
    const out = [];
    for (let i = lo; i <= hi; i++) {
      const t = this.lines[i].t;
      if (seen.has(t.tid)) continue;
      seen.add(t.tid);
      let best = null;
      for (const win of wins) {
        const r = scoreText(this.model, t, win);
        if (!best || r.score > best.score) best = { t, score: r.score, mass: r.mass, win };
      }
      if (best) out.push(best);
    }
    out.sort((a, b) => b.score - a.score);
    return out;
  };

  // Lead over the runner-up, and the edit-distance check on the winner.
  LyricsFollower.prototype._evaluate = function (ranked) {
    const a = ranked[0];
    if (!a) return null;
    const lead = a.score - (ranked[1] ? ranked[1].score : 0);
    const al = align(a.win.str, a.t.s);
    return { a, lead, ed: al.D / a.win.str.length, e: al.e };
  };

  // Which occurrence of a repeated text is meant. The line being sung stays
  // the one; otherwise the next occurrence not yet visited, in singing order;
  // failing that the nearest.
  LyricsFollower.prototype._pickOcc = function (t, lo, hi) {
    const cur = this.nextLine - 1;
    let firstUnvisited = -1, nearest = -1, nd = Infinity;
    for (const i of t.occ) {
      if (i < lo || i > hi) continue;
      if (i === cur) return i;
      if (firstUnvisited < 0 && i >= this.nextLine && !this.visited[i]) firstUnvisited = i;
      const d = Math.abs(i - cur);
      if (d < nd) { nd = d; nearest = i; }
    }
    return firstUnvisited >= 0 ? firstUnvisited : nearest;
  };

  LyricsFollower.prototype._moveCursor = function (idx, frac) {
    const ln = this.lines[idx];
    // Lines the cursor passes over count as visited (a jump back leaves what
    // was already sung marked, so the arrangement's expected order survives).
    for (let k = Math.max(0, this.nextLine - 1); k < idx; k++) this.visited[k] = true;
    this.visited[idx] = true;
    this.nextLine = idx + 1;
    this.pos = ln.wstart + Math.max(0, Math.min(1, frac)) * ln.wlen;
  };

  LyricsFollower.prototype._dwellOk = function (now) {
    return this._lastAdvanceAt === null || now - this._lastAdvanceAt >= this.cfg.minDwellMs;
  };

  LyricsFollower.prototype._advanceTo = function (target, now, reason) {
    // One strike: if the singers went somewhere else right after an
    // anticipated flip, this arrangement does not follow the deck's order
    // (a skipped verse, a chorus out of turn) — stop guessing, wait to hear.
    if (reason !== 'anticipate' && this._flip && target !== this._flip.to && now - this._flip.at < 20000) this._noAnticipate = true;
    this._flip = reason === 'anticipate' ? { to: target, at: now } : null;
    this._wentElsewhere(this.nextLine - 1, now);
    this.blockIdx = target;
    this.armed = false;
    this._lastAdvanceAt = now;
    this.confidence = Math.max(this.confidence, 0.5); // trust it, like resync()
    const at = this.lines[this.nextLine - 1];
    this.onAdvance({ toBlockIdx: target, label: this.blocks[target].label, line: at && at.blockIdx === target ? at.s : '', confidence: this.confidence, reason });
  };

  LyricsFollower.prototype._emit = function (now) {
    if (now - this._lastEmitAt < this.cfg.emitThrottleMs) return;
    this._lastEmitAt = now;
    this.onPosition(this.snapshot());
  };

  // Search the lines ahead of the cursor. Returns the verdict for the best
  // line: where it is, whether it is a soft match or a LOCK, and how far
  // along the line the singers are.
  LyricsFollower.prototype._searchForward = function (wins) {
    const cfg = this.cfg, N = this.lines.length;
    const lo = Math.max(0, this.nextLine - 1);
    const all = this._searchLines(wins, lo, N - 1);
    if (!all || all.occ <= lo + cfg.nearLines) return all;
    const near = this._searchLines(wins, lo, Math.min(N - 1, lo + cfg.nearLines));
    return all.locked && tellsPlace(all.a.t) && !(near && near.a.score > all.a.score - cfg.farMargin) ? all : near;
  };

  // Words that say where in the song the singers are: not a cue in brackets ("One more time") nor a word over and over ("Hallelujah").
  const tellsPlace = (t) => t.aside !== t.s && new Set(t.toks).size > 2;

  LyricsFollower.prototype._searchLines = function (wins, lo, most) {
    const cfg = this.cfg;
    const lastBlock = this.blocks[Math.min(this.blocks.length - 1, this.blockIdx + 1 + cfg.maxBlockSkip)];
    const hi = Math.min(most, Math.max(lastBlock.l1 - 1, lo + cfg.minSpanLines));
    if (lo > hi) return null;
    const ranked = this._rank(lo, hi, wins);
    const r = this._evaluate(ranked);
    if (!r) return null;
    let occ = this._pickOcc(r.a.t, lo, hi);
    if (occ < 0) return null;
    // Lines that start alike ("What can wash", "What can make") tie on their first words: the one due first is meant.
    if (r.lead < cfg.leadMin) {
      for (const x of ranked) {
        if (x.score < r.a.score - cfg.leadMin) break;
        const o = this._pickOcc(x.t, lo, hi);
        if (o < 0 || o >= occ) continue;
        const al = align(x.win.str, x.t.s);
        occ = o; r.a = x; r.ed = al.D / x.win.str.length; r.e = al.e;
      }
    }
    // The end of a line sung a moment ago is no reason to pass over lines for one much like it ("to give You the glory").
    if (occ > this.nextLine && lo > 0) {
      const past = this._rank(Math.max(0, lo - cfg.pastLines), lo - 1, wins)[0];
      if (past && past.t !== r.a.t && past.score >= r.a.score - cfg.pastMargin) return null;
    }
    // Two or three words are not enough to pass over a line of the section being sung ("who died" for "who conquered").
    if (occ > this.nextLine && this.lines[occ].blockIdx === this.blockIdx && r.a.win.m < cfg.skipWords * (this.model.cjk ? 2 : 1)) return null;
    r.occ = occ;
    r.soft = r.a.score >= cfg.softScore && r.ed <= cfg.edSoft;
    r.locked = r.a.score >= cfg.lockScore && r.ed <= cfg.edLock && r.a.mass >= cfg.minMass && r.lead >= cfg.leadMin;
    return r;
  };

  // Some other line of the song fits these words better than the one found ahead.
  LyricsFollower.prototype._betterElsewhere = function (wins, fwd) {
    const best = this._rank(0, this.lines.length - 1, wins)[0];
    return !!best && best.t !== fwd.a.t && best.score > fwd.a.score;
  };

  // Where in the song these words are, wherever the cursor is: the block and line of a clear match (a LOCK), or null.
  LyricsFollower.prototype.locate = function (text) {
    const cfg = this.cfg;
    const wins = this._windows(tokenizeKeys(text, this.lang).slice(-this.tailTokens));
    if (!wins.length || !this.lines.length) return null;
    const r = this._evaluate(this._rank(0, this.lines.length - 1, wins));
    if (!r || r.a.score < cfg.lockScore || r.ed > cfg.edLock || r.a.mass < cfg.minMass || r.lead < cfg.leadMin) return null;
    const line = this.lines[this._pickOcc(r.a.t, 0, this.lines.length - 1)];
    return { blockIdx: line.blockIdx, line: line.s };
  };

  // Two lines of nearly the same letters.
  function alike(a, b, share) {
    const [short, long] = a.length < b.length ? [a, b] : [b, a];
    return short === long || (long.length - short.length <= share * long.length && align(short, long).D <= share * short.length);
  }

  // How many tokens the heard tail slid by since the previous ingest: the
  // smallest k for which the older part of the tail is the previous tail's end.
  function slideBy(prev, cur) {
    for (let k = 0; k < cur.length; k++) {
      const rest = cur.length - k;
      if (rest > prev.length) continue;
      let same = true;
      for (let i = 0; i < rest; i++) if (cur[i] !== prev[prev.length - rest + i]) { same = false; break; }
      if (same) return k;
    }
    return cur.length;
  }

  // Bounded global re-search: the cursor is frozen or lost (a chorus sung
  // out of order, an earlier line repeated). Accepts a jump only on a clear
  // lead, and then at once: waiting for a second look at it cost 4 to 6 of 105 sung lines and saved
  // 4 false moves in 33 hours of sermon (22 Dec 2026).
  LyricsFollower.prototype._recover = function (wins, fwd, now) {
    const cfg = this.cfg, N = this.lines.length;
    if (!N) return;
    let lo = 0, hi = N - 1;
    if (N > cfg.globalMaxLines) {
      lo = Math.max(0, Math.min(N - cfg.globalMaxLines, this.nextLine - Math.floor(cfg.globalMaxLines / 2)));
      hi = lo + cfg.globalMaxLines - 1;
    }
    const r = this._evaluate(this._rank(lo, hi, wins));
    const fwdScore = fwd ? fwd.a.score : 0;
    if (!r || r.a.score < cfg.recScore || r.ed > cfg.recEd || r.a.mass < cfg.recMass
      || r.lead < cfg.recLead || r.a.score < fwdScore + cfg.recMargin) return;
    const occ = this._pickOcc(r.a.t, lo, hi);
    if (occ < 0 || occ === this.nextLine - 1) return;  // already there
    if (!tellsPlace(r.a.t) && Math.abs(occ - this.nextLine) > cfg.nearLines) return;
    if (this.lines[occ].blockIdx !== this.blockIdx && !this._dwellOk(now)) return;
    this._jumpTo(occ, r.e, now, 'repeat');
  };

  // The singers are at line `occ`, out of turn: in another block, or further back in this one (onBack: a block can be several
  // slides, and going back in it is no block change).
  LyricsFollower.prototype._jumpTo = function (occ, e, now, reason) {
    if (this._told && occ <= this._told.at && this._justTold(now)) return;
    const line = this.lines[occ], back = line.blockIdx === this.blockIdx && occ < this.nextLine - 1;
    this._moveCursor(occ, Math.min(1, e / Math.max(1, line.s.length)));
    this._open = null;
    this.confidence = Math.max(this.confidence, 0.5);
    this._lastMatchAt = now;
    if (line.blockIdx !== this.blockIdx) this._advanceTo(line.blockIdx, now, reason);
    else if (back) {
      for (let k = occ + 1; k < this.blocks[this.blockIdx].l1; k++) this.visited[k] = false;   // to be sung again
      this._lastAdvanceAt = now;
      this._wentElsewhere(occ, now);
      this.onBack({ blockIdx: line.blockIdx, line: line.s, reason });
    }
  };

  // A section sung out, or the place lost: what comes next is nearly always the opening of a section (the chorus again, the next
  // verse), so those few lines are listened for with less asked of each than a jump to any line needs. True when it moved.
  LyricsFollower.prototype._opening = function (wins, fwd, isFinal, now) {
    const cfg = this.cfg, b = this.blocks[this.blockIdx];
    if (!b || !(this.nextLine >= b.l1 - cfg.openLines || this.confidence < cfg.openConf)) { this._open = null; return false; }
    const seen = new Set(), ranked = [];
    for (const x of this.blocks) {
      if (x.l1 <= x.l0) continue;
      const one = this._rank(x.l0, x.l0, wins)[0];
      if (one && !seen.has(one.t.tid)) { seen.add(one.t.tid); ranked.push(one); }
    }
    ranked.sort((x, y) => y.score - x.score);
    // Openings with nearly the same words ("Is anyone worthy", "And is anyone worthy") are one opening: they don't compete, and
    // the nearest of them is meant.
    const best = ranked[0], same = ranked.filter((x) => alike(x.t.s, best.t.s, cfg.openSame));
    const r = this._evaluate([best, ...ranked.filter((x) => !same.includes(x))].filter(Boolean));
    const stay = fwd && !same.some((x) => x.t === fwd.a.t) ? fwd.a.score : 0;
    // "One more time" is said over any song: a line's aside alone doesn't open its section.
    if (r && r.a.t.aside && r.a.t.aside !== r.a.t.s && align(r.a.win.str, r.a.t.aside).D <= cfg.openEd * r.a.win.str.length) { this._open = null; return false; }
    if (!r || r.a.score < cfg.openScore || r.ed > cfg.openEd || r.a.mass < cfg.openMass || r.lead < cfg.openLead || r.a.score < stay + cfg.openMargin) { this._open = null; return false; }
    const cur = this.nextLine - 1, near = same.map((x) => this._pickOcc(x.t, 0, this.lines.length - 1)).filter((i) => i >= 0);
    const occ = same.length > 1 ? near.reduce((a, i) => (Math.abs(i - cur) < Math.abs(a - cur) ? i : a), near[0]) : near[0];
    if (occ == null || occ === cur) { this._open = null; return false; }
    const p = this._open;
    if (p && p.line === occ) { if (this._clock > p.clock) { p.n++; p.clock = this._clock; } }
    else this._open = { line: occ, n: 1, clock: this._clock };
    if (this._open.n < cfg.openConfirm && !isFinal) return false;
    if (!this._dwellOk(now)) return false;
    this._jumpTo(occ, r.e, now, 'opening');
    return true;
  };

  // The words just heard, whole and in a row, are an earlier line's and not the current one's: the leader has gone back. Asks for
  // less than _recover's letters do, so a short line counts. Only backwards: the same rule forwards ran ahead (24 Dec 2026).
  LyricsFollower.prototype._goBack = function (heard, now) {
    const cfg = this.cfg, at = this.nextLine - 1;
    const run = (toks) => {
      let words = 0, letters = 0;
      for (let end = toks.length; end > words; end--) {
        let k = 0, c = 0;
        while (k < end && k < heard.length && keyMatch(heard[heard.length - 1 - k], toks[end - 1 - k])) { c += toks[end - 1 - k].length; k++; }
        if (k > words) { words = k; letters = c; }
      }
      return { words, letters };
    };
    if (at < 0) return;
    const runs = this.model.texts.map((t) => Object.assign(run(t.toks), { t }));
    const best = runs.reduce((a, b) => (b.words > a.words || (b.words === a.words && b.letters > a.letters) ? b : a));
    if (best.words < cfg.backWords || best.letters < cfg.backLetters || !tellsPlace(best.t)) return;
    if (runs[this.lines[at].t.tid].words >= best.words) return;
    const same = runs.filter((r) => r.words === best.words);
    if (best.words < cfg.backShared && same.some((r) => !alike(r.t.s, best.t.s, cfg.backSame))) return;
    // The nearest line with these words, and one ahead before one as far behind.
    const far = (i) => (i >= at ? i - at : (at - i) * 1.5);
    const occ = same.flatMap((r) => r.t.occ).reduce((a, i) => (far(i) < far(a) ? i : a));
    if (occ >= at || (this.lines[occ].blockIdx !== this.blockIdx && !this._dwellOk(now))) return;
    this._jumpTo(occ, this.lines[occ].s.length, now, 'words');
  };

  // text: the transcript segment (full text of the current window is fine —
  // we only look at its tail). meta.isFinal marks a finished segment (one is
  // enough to confirm a repeat jump).
  // meta.words (optional): [{word, start, end}] real per-word timestamps
  // (seconds) — Deepgram always includes these. When present, `rate` is
  // updated from the actual AUDIO time of the matched words instead of
  // wall-clock arrival timing, which is a poor proxy since ASR delivers text
  // in irregular bursts. Falls back to the wall-clock estimate when absent.
  LyricsFollower.prototype.ingest = function (text, meta) {
    if (!this.enabled) return;
    const cfg = this.cfg;
    const now = (meta && meta.now) || Date.now();
    const timed = meta && Array.isArray(meta.words) && meta.words.length
      ? tokenizeKeysWithTimes(meta.words, this.lang) : null;
    const keys = timed ? timed.map(t => t.key) : tokenizeKeys(text, this.lang);
    if (!keys.length || !this.lines.length) { this._emit(now); return; }
    // Singing reaches us in short pieces ("Is anyone", then "worthy? Is"): the end of the one just finished is still part of the line.
    if (this._endedAt != null && now - this._endedAt > cfg.joinMs) this._ended = [];
    let heard = this._ended.concat(keys).slice(-this.tailTokens);
    this._clock += slideBy(this._heard, heard);
    this._heard = heard;
    // What was sung before the operator put a slide up says nothing of where the song is now.
    if (this._pressedAt != null) {
      const since = this._clock - this._pressedAt;
      if (since < heard.length) heard = since > 0 ? heard.slice(-since) : [];
      else this._pressedAt = null;
    }
    if (meta && meta.isFinal) { this._ended = heard; this._endedAt = now; }
    const heardTimes = timed ? timed.slice(-this.tailTokens) : null;
    const wins = this._windows(heard);
    const isFinal = !!(meta && meta.isFinal);

    const fwd = wins.length ? this._searchForward(wins) : null;
    const prevPos = this.pos;

    // Where along its line the best match says the singers are.
    const progress = (occ, e) => Math.min(1, e / Math.max(1, this.lines[occ].s.length));
    if (fwd && fwd.locked) {
      // Crossing into another block is _maybeAdvance's job (dwell, skip limit);
      // inside the block the cursor just follows.
      if (this.lines[fwd.occ].blockIdx === this.blockIdx && fwd.occ >= this.nextLine) this._moveCursor(fwd.occ, progress(fwd.occ, fwd.e));
      else if (fwd.occ === this.nextLine - 1) this.pos = Math.max(this.pos, this.lines[fwd.occ].wstart + progress(fwd.occ, fwd.e) * this.lines[fwd.occ].wlen);
      this.confidence = this.confidence * 0.5 + 0.92 * 0.5;
    } else if (fwd && fwd.soft) {
      if (this.lines[fwd.occ].blockIdx === this.blockIdx && fwd.occ >= this.nextLine) this._moveCursor(fwd.occ, progress(fwd.occ, fwd.e));
      this.confidence = this.confidence * 0.72 + 0.5 * 0.28;
    } else {
      this.confidence *= 0.8; // nothing lined up — decay toward freeze
    }

    // Rate: from the audio time the matched words spanned, else wall clock.
    if (this.pos > prevPos && fwd) {
      let inst = 0;
      const m = fwd.a.win.m;
      if (heardTimes && heardTimes.length >= m) {
        const startT = heardTimes[heardTimes.length - m].start;
        const endT = heardTimes[heardTimes.length - 1].end;
        if (startT != null && endT != null && endT - startT > 0.15) inst = m / (endT - startT);
      } else if (this._lastMatchAt) {
        const dt = (now - this._lastMatchAt) / 1000;
        if (dt > 0.15) inst = Math.min(this.pos - prevPos, m) / dt;
      }
      if (inst > 0 && inst < 12) this.rate = this.rate * 0.7 + inst * 0.3;
      this._lastMatchAt = now;
    }

    const moved0 = this.nextLine, block0 = this.blockIdx;
    if (this._told && moved0 > this._told.at + 1) this._told = null;   // the singers reached it: the early turn was right
    // Another section is entered only on words that fit it better than any line of the song: the lines ahead are not the only ones
    // that can be sung next ("Is anyone worthy", the chorus again, is no reason to go on to "Is He worthy").
    if (fwd && fwd.locked && this.lines[fwd.occ].blockIdx !== this.blockIdx && this._betterElsewhere(wins, fwd)) fwd.locked = false;
    this._maybeAdvance(now, fwd);
    // A line further on than a catch-up may go is no reason not to look for the same words nearer.
    if (!(fwd && fwd.locked && this.lines[fwd.occ].blockIdx <= this.blockIdx + 1 + cfg.maxBlockSkip)) {
      // A jump needs words heard SINCE the cursor last moved: the tail still
      // holds the line just sung, which must not pull the cursor back to it.
      const fresh = Math.min(heard.length, this._clock - this._movedAt);
      const recWins = fresh >= 3 ? this._windows(heard.slice(-fresh)) : [];
      if (recWins.length && !this._opening(recWins, fwd, isFinal, now)) this._recover(recWins, fwd, now);
    }
    const fresh = Math.min(heard.length, this._clock - this._movedAt);
    if (fresh > 0 && this.nextLine === moved0 && this.blockIdx === block0) this._goBack(heard.slice(-fresh), now);
    if (this.nextLine !== moved0 || this.blockIdx !== block0 || (fwd && this.pos !== prevPos)) this._movedAt = this._clock;
    this._tellEnding(now, fwd, heard, isFinal);
    this._emit(now);
  };

  // A slide put up early stays up as long as any other before the song may take it back.
  LyricsFollower.prototype._justTold = function (now) {
    return !!this._told && !this._told.quiet && now - this._told.now < this.cfg.minDwellMs;
  };

  // The song, or the operator, is at line `occ`: not the one a slide was put up early for, and the rest of the song is waited for.
  LyricsFollower.prototype._wentElsewhere = function (occ, now) {
    const told = this._told;
    if (told && !told.quiet && now - told.now < 20000 && (occ <= told.at || this.lines[occ].blockIdx > this.lines[told.at + 1].blockIdx)) this._waitEnds = this.cfg.aheadWait;
    this._told = null;
  };

  // The last line of the slide up is being sung and about a second of it is left: whoever shows the slides can put the next one
  // up now, so the singers find it there. The place in the song stays where the singers are. The way of turning (words left
  // against the singers' pace) is Rhema's (docs/THIRD_PARTY.md).
  LyricsFollower.prototype._tellEnding = function (now, fwd, heard, isFinal) {
    const cfg = this.cfg, at = this.nextLine - 1, line = this.lines[at], next = this.lines[at + 1], told = this._told;
    if (!this.onEnding || !line) return;
    if (told && told.at === at) {
      // Sung again when the next was due: its last word, then its first ones (words taken back by the recogniser look like a
      // beginning too, with no end before them). Its slide comes back.
      const n = cfg.backWords, toks = line.toks, tail = heard.slice(-n - 1);
      const same = next && toks.slice(0, n).every((k, x) => keyMatch(k, next.toks[x]));   // the next slide begins with these words too
      const again = !same && toks.length > n && tail.length > n && !this._justTold(now) && keyMatch(tail[0], toks[toks.length - 1]) && toks.slice(0, n).every((k, x) => keyMatch(tail[x + 1], k));
      if (again && !told.quiet) { this._told = null; this._waitEnds = cfg.aheadWait; this.onBack({ blockIdx: line.blockIdx, line: line.s, reason: 'again' }); }
      return;
    }
    // Only inside a section: what follows one is as often the chorus again as the next on the list (4 early turns in 10 were wrong there).
    if (!next || next.blockIdx !== line.blockIdx || !this._slideEnds.has(at)) return;
    if (!fwd || !fwd.locked || fwd.occ !== at || this.confidence < cfg.aheadConf) return;
    const scale = this.model.cjk ? 2 : 1;
    const ahead = Math.min(Math.max(cfg.aheadMin * scale, Math.min(cfg.aheadMax * scale, Math.round(this.rate * cfg.aheadSecs))), Math.floor(line.wlen / 2)) + (isFinal ? scale : 0);
    let left = line.wlen, chars = 0;
    while (left > 0 && chars + line.toks[line.wlen - left].length <= fwd.e + 1) { chars += line.toks[line.wlen - left].length; left--; }
    if (left > ahead) return;
    this._told = { at, now, quiet: this._waitEnds > 0 };
    if (this._told.quiet) { this._waitEnds--; return; }
    this.onEnding({ slide: this._slideEnds.get(at) });
  };

  // Block-level decisions from the verdict on the best forward line.
  LyricsFollower.prototype._maybeAdvance = function (now, fwd) {
    const cfg = this.cfg;
    const b = this.blocks[this.blockIdx];
    const next = this.blocks[this.blockIdx + 1];
    if (!b || !next || !fwd || !fwd.locked) return;
    if (!this._dwellOk(now)) return;

    // CATCH-UP: a locked match on a line of a later block (the next one, or
    // as many further as maxBlockSkip allows). Independent, self-contained
    // evidence — it can override a frozen confidence, like resync() does.
    const ln = this.lines[fwd.occ];
    if (ln.blockIdx > this.blockIdx && ln.blockIdx <= this.blockIdx + 1 + cfg.maxBlockSkip) {
      this._moveCursor(fwd.occ, fwd.e / Math.max(1, ln.s.length));
      this._lastMatchAt = now;
      this._advanceTo(ln.blockIdx, now, 'catchup');
      return;
    }

    // ANTICIPATION: the final line of the block is locked and its last words
    // have just been heard — flip as the last word lands.
    if (!cfg.anticipate || this._noAnticipate) return;
    const lastLine = b.l1 - 1;
    if (ln.idx !== lastLine || lastLine < b.l0) return;
    // Only into a block not yet sung: after a repeat (a chorus sung again) the
    // deck's next slide is not necessarily the next thing sung, so wait to hear it.
    if (this.visited.slice(next.l0, next.l1).some(Boolean)) return;
    const L = ln.s.length;
    const lastTok = ln.toks[ln.toks.length - 1].length + (ln.toks.length > 1 ? ln.toks[ln.toks.length - 2].length : 0);
    const tailChars = Math.max(3, Math.min(lastTok, Math.floor(L * 0.4)));
    if (fwd.e < L - tailChars) return;
    this.armed = true;
    if (this.confidence < cfg.confAdvance) return;
    this._advanceTo(this.blockIdx + 1, now, 'anticipate');
  };

  const API = { LyricsFollower, flattenSong, detectLang, key, keyMatch, tokenizeKeys, tokenizeKeysWithTimes, DEFAULTS };

  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.KairoLyricsFollow = API;

})(typeof window !== 'undefined' ? window : null);
