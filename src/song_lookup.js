// KAIRO — A song sung that the library doesn't hold: find it online, check it, offer it.
//
// While people sing, the finals heard are kept as one "stretch". When the library has no match, the phrases the
// stretch repeats (a chorus hook: "mercy said no", "holy forever") are searched in LRCLIB, a free lyrics database
// that needs no key and searches titles. Whatever it returns is checked before anyone sees it:
//   1. the heard words must match the returned lyrics (the same matcher as the library: two different lines of
//      the song, or one long line well matched), so a title that merely shares the hook is dropped;
//   2. the lyrics must read as worship (several worship words), so a secular song with the same hook is dropped;
//   3. the offer is a card the operator taps; nothing is added or sent by itself.
// Only a few repeated words leave the computer, only while singing, only when the library has no match, and only
// when the church has switched online lookup on.
(function (root) {
  'use strict';

  const SI = (typeof require === 'function' && typeof module !== 'undefined') ? require('./song_identify.js') : root.KairoSongIdentify;

  const DEFAULTS = {
    minStretchMs: 12000,    // singing must have gone on this long
    minLines: 4,            // ...with this many finals heard
    retryAfterLines: 3,     // a new search needs this many new finals
    maxQueries: 4,          // searches per stretch
    maxHooks: 2,            // hook phrases searched at a time
    maxCandidates: 8,       // results checked per search
    gapMs: 450,             // between two requests (the database asks for 200-500 ms)
    minWorshipWords: 3,     // distinct worship words needed in what was heard and in the lyrics
    verifyLines: 3,         // different lines of the lyric that must be heard (a whole database is searched, so more than the library asks)
    prerollMs: 90000,       // what was heard before the singing check came on still counts (it comes on late)
  };

  const WORSHIP = new Set(('god lord jesus christ holy spirit praise worship glory grace mercy savior saviour king hallelujah '
    + 'amen hosanna heaven cross faith blessed lamb father almighty redeemer messiah emmanuel salvation jehovah yahweh '
    + 'hallelu halleluyah righteous sanctuary throne '
    // Spanish, Portuguese, French (accents are stripped before the match)
    + 'dios senor cristo santo espiritu gloria aleluya alabanza adoracion adorar rey salvador gracia misericordia cordero padre poderoso redentor mesias bendito cielo cruz sangre '
    + 'deus senhor espirito aleluia louvor adoracao graca cordeiro pai redentor ceu sangue '
    + 'dieu seigneur saint esprit gloire alleluia louange adoration adorer roi sauveur misericorde agneau pere redempteur messie beni ciel croix sang '
    // Yoruba, Igbo, Hausa, Swahili
    + 'oluwa olorun jesu mimo emi ogo iyin halleluyah baba oba olugbala anu kabiyesi chineke jehova otito ekele halleluya ubangiji yesu mungu bwana roho utukufu sifa').split(' '));
  const STOP = new Set(('the a an and or but of to in on at for with is are was were be been am i you your we our us he his him '
    + 'she her they them it its my me that this these those so as by from oh yeah').split(' '));
  // Said all the time in church, and never a song's name.
  const GENERIC = new Set(['thank you', 'thank you jesus', 'thank you lord', 'praise the lord', 'praise god', 'god bless', 'god bless you', 'in jesus name', 'amen', 'hallelujah', 'glory to god', 'give god praise', 'say thank you']);

  const words = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean);

  // How many different worship words the text holds.
  function worshipWords(text) {
    const seen = new Set();
    for (const w of words(text)) if (WORSHIP.has(w)) seen.add(w);
    return seen.size;
  }

  // The phrases the lines repeat, best first: 2 to 5 words with filler trimmed off both ends ("his mercy said no" and "mercy said
  // no" are one phrase), said at least twice, holding a word that is not filler, and not a church-wide saying.
  function hooks(lines, max) {
    const count = new Map();
    for (const line of lines) {
      const w = words(line);
      for (let n = 2; n <= 5; n++) {
        for (let i = 0; i + n <= w.length; i++) {
          let g = w.slice(i, i + n);
          while (g.length && STOP.has(g[0])) g = g.slice(1);
          while (g.length && STOP.has(g[g.length - 1])) g = g.slice(0, -1);
          if (g.length < 2 || !g.some((x) => x.length >= 4)) continue;
          const k = g.join(' ');
          if (GENERIC.has(k)) continue;
          count.set(k, (count.get(k) || 0) + 1);
        }
      }
    }
    const cand = [...count].filter(([, c]) => c >= 2).map(([k, c]) => ({ k, c, n: k.split(' ').length, score: c * Math.min(4, k.split(' ').length) }));
    cand.sort((a, b) => b.score - a.score || b.n - a.n);
    const out = [];
    for (const x of cand) {
      // A phrase inside a longer one already chosen adds nothing.
      if (out.some((y) => y.k.includes(x.k))) continue;
      out.push(x);
      if (out.length >= max) break;
    }
    return out.map((x) => x.k);
  }

  // Lyrics typed as one paragraph, given lines: a line far too long to be sung as one is broken at its sentences, else its commas,
  // else between words (owner, 23 Dec 2026: a search result showed a whole song as its first line).
  const LINE_MAX = 90, LINE_FULL = 60;   // letters: longer than this is no line; and how full a line made here may be
  function withLines(lyrics) {
    const pack = (parts) => parts.reduce((out, part) => {
      const last = out[out.length - 1];
      if (last !== undefined && last.length + part.length < LINE_FULL) out[out.length - 1] = `${last} ${part}`;
      else out.push(part);
      return out;
    }, []);
    const breaks = [/([.!?;][)"\u201d]?)\s+|\s+\/\s+/g, /([,:])\s+/g, /\s+()/g];
    const split = (line, at) => (line.length <= LINE_MAX || at >= breaks.length ? [line]
      : pack(line.replace(breaks[at], (_, end) => `${end || ''}\n`).split('\n').filter(Boolean).flatMap((part) => split(part, at + 1))));
    return String(lyrics || '').split(/\r?\n/).flatMap((l) => split(l.trim(), 0)).join('\n');
  }

  // Plain lyrics as song blocks: a blank line ends a stanza. The lyrics carry no section names, so they are given: a stanza sung
  // again (the same words, or nearly) is the Chorus, the others are Verse 1, 2, 3 in order, as a hymnal or ProPresenter names them.
  function lyricsToBlocks(lyrics) {
    const blocks = withLines(lyrics).split(/\r?\n\s*\r?\n/)
      .map((p) => p.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))
      .filter((lines) => lines.length)
      .map((lines) => ({ label: '', lines }));
    return nameSections(blocks);
  }

  function nameSections(blocks) {
    if (blocks.length < 2) return blocks;
    const words = (b) => new Set(b.lines.join(' ').toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean));
    const sets = blocks.map(words);
    const like = (a, b) => {
      let both = 0;
      a.forEach((w) => { if (b.has(w)) both++; });
      return both / Math.max(1, a.size + b.size - both) >= 0.8;
    };
    const sung = blocks.map((_, i) => sets.some((o, j) => j !== i && like(sets[i], o)));
    if (!sung.some(Boolean)) return blocks;   // nothing is repeated: no way to tell a chorus, so no names rather than wrong ones
    let verse = 0;
    return blocks.map((b, i) => ({ ...b, label: sung[i] ? 'Chorus' : `Verse ${++verse}` }));
  }

  // Words common to too many worship songs to find one on their own.
  const COMMON = new Set('the a an of and or to in on is are be you your my me i we our he his him she her it its this that for with all lord god jesus christ king holy love praise worship glory'.split(' '));

  // A typed title searched on its own: worship songs only, best first. The lyrics source finds titles and artists, not words, so
  // words remembered from a song ("zion king kadosh") find nothing as a whole. Then its rarest words are searched one at a time
  // (at most three requests) and only songs whose words hold every typed word are kept: the song is found without its title
  // (owner, 29 Nov 2026: "no point if I have to go on Google for the title"). `titleOnly` leaves that out: one request.
  async function searchTitle(fetchJson, query, max, { titleOnly = false } = {}) {
    const n = max || 6;
    // Each artist's own version of a title is a song to choose from ("Omemma" is sung by five). The pack says which are worship by
    // who sings them, so a song with few English worship words is found too; with no pack, the words say it.
    // A song typed by its artist too ("anendlessocean gratitude") was asked for by name, so it is shown whether or not the pack knows
    // the artist: the newest songs are by artists it does not have yet.
    const asked = words(query), named = (c) => {
      const by = words(c.author), title = words(c.title);
      return asked.length >= 2 && asked.some((w) => by.includes(w) && !title.includes(w)) && asked.every((w) => by.includes(w) || title.includes(w));
    };
    const worshipOf = async (results, keep) => {
      const all = candidates(results, 40, keep, { versions: true }), known = await inPack(all, (c) => worshipWords(c.lyrics) >= DEFAULTS.minWorshipWords);
      return all.filter((c) => known.includes(c) || named(c));
    };
    const found = (await worshipOf(await fetchJson(lrclibUrl(query)))).slice(0, n);
    const typed = words(String(query).replace(/['’]/g, ' ')).filter((w) => w.length >= 2);
    if (found.length || titleOnly || typed.length < 2) return found;
    const rare = [...new Set(typed.filter((w) => !COMMON.has(w)))].sort((x, y) => y.length - x.length).slice(0, 3);
    const holdsAll = (r) => {
      const has = words(`${r.trackName || ''} ${r.plainLyrics || ''}`.replace(/['’]/g, ' '));
      return typed.every((t) => has.some((w) => w.startsWith(t)));
    };
    const seen = new Set();
    const out = [];
    for (const w of rare) {
      let res;
      try { res = await fetchJson(lrclibUrl(w)); } catch { continue; }
      for (const c of await worshipOf(res, holdsAll)) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        out.push(c);
      }
      if (out.length >= n) break;
    }
    return out.slice(0, n);
  }

  // Two lines to show someone which song this is: the first that say something (three words or more), not "(Holy)" or "Ooh".
  function previewLines(lyrics) {
    const lines = withLines(lyrics).split('\n').filter(Boolean);
    const full = lines.filter((l) => l.split(/\s+/).length >= 3);
    return (full.length >= 2 ? full : lines).slice(0, 2).join(' / ');
  }

  function lrclibUrl(q) { return `https://lrclib.net/api/search?q=${encodeURIComponent(q)}`; }

  // The usable results of a search: vocal tracks with plain lyrics, one per title (`versions`: one per title and artist).
  function candidates(results, max, keep, { versions = false } = {}) {
    const seen = new Map();   // a title or set of words -> its place in `out`, or -1 when there was no room for it
    const out = [];
    for (const r of Array.isArray(results) ? results : []) {
      if (!r || r.instrumental || !r.plainLyrics || !r.trackName) continue;
      if (SI.looksLikeService(r.trackName, r.plainLyrics, `${r.artistName || ''} ${r.albumName || ''}`)) continue;   // a medley or a whole service is no one song
      if (keep && !keep(r)) continue;                       // before the one-per-song choice, so a secular copy can't take a worship song's place
      // One per title and one per set of words: the first of the database's order (the best known version), whatever artist or
      // label it is filed under. The same lyrics filed under three artists is one song. Of its copies, the one with all the words:
      // many stop after a verse and a chorus.
      const key = `t:${SI.normTitle(r.trackName)}${versions ? `|${words(r.artistName).join(' ')}` : ''}`;
      const text = String(r.plainLyrics).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 240);
      const at = seen.get(key) ?? seen.get(`w:${text}`);
      if (at !== undefined) {
        const had = out[at];
        if (had && SI.isFuller({ title: had.title, text: r.plainLyrics }, { title: had.title, text: had.lyrics })) out[at] = { ...had, id: `lrclib:${r.id}`, lyrics: String(r.plainLyrics) };
        continue;
      }
      const place = out.length < max ? out.length : -1;
      seen.set(key, place);
      seen.set(`w:${text}`, place);
      if (place < 0) continue;
      const o = SI.orientTitle(r.trackName, String(r.artistName || '').trim(), r.plainLyrics);
      out.push({ id: `lrclib:${r.id}`, title: SI.cleanTitle(o.title, o.artist), author: String(o.artist || '').trim(), lyrics: String(r.plainLyrics) });
    }
    return out;
  }

  // The worship pack as the last word on what is worship: a song found online is offered only when the pack holds it, once
  // the app has wired `setPackCheck` ([{id, title, author}] -> the Set of ids that are worship by the pack, or null with no pack). The pack is built from the
  // whole lyrics database with each artist judged by their catalogue, so a secular artist's song that names God a few times,
  // which passes the worship-word count, is left out (owner, 30 Nov 2026: a secular song came up online). No pack: as before.
  let packCheck = null;
  function setPackCheck(fn) { packCheck = typeof fn === 'function' ? fn : null; }
  // The songs of the list that are worship by the pack; with no pack to ask, those `otherwise` keeps.
  async function inPack(list, otherwise = () => true) {
    let held = null;
    if (packCheck && list.length) try { held = await packCheck(list.map((c) => ({ id: c.id, title: c.title, author: c.author }))); } catch { /* as with no pack */ }
    return list.filter(held ? (c) => held.has(c.id) : otherwise);
  }

  // Do the heard finals match this lyric? (The library's matcher over just this song, asking for several different lines.)
  function verified(candidate, heardLines, needLines) {
    const song = { id: candidate.id, title: candidate.title, author: candidate.author, blocks: [{ label: '', lines: withLines(candidate.lyrics).split('\n') }] };
    const id = new SI.SongIdentifier([song], { soloWords: 1e9 });
    let hit = false;
    heardLines.forEach((l, i) => { if (id.feed(l, 1000 + i * 3500).some((m) => m.lines >= (needLines || 3))) hit = true; });
    return hit;
  }

  function SongLookup(opts) {
    this.fetchJson = opts.fetchJson;
    this.enabled = opts.enabled || (() => true);
    this.libraryMatched = opts.libraryMatched || (() => false);
    this.inLibrary = opts.inLibrary || (() => false);   // (title) => already in the library or playlist
    this.onOffer = opts.onOffer;
    this.cfg = Object.assign({}, DEFAULTS, opts.config || {});
    this.stretch = null;
    this.recent = [];            // { at, text } of the last minute and a half, sung or not
    this.offered = new Map();    // title|author -> when
    this.busy = false;
  }

  // One final heard. `singing` is the singing check's state now.
  SongLookup.prototype.hear = function (text, o) {
    const now = (o && o.now) || Date.now();
    const t = String(text || '').trim();
    if (t) this.recent.push({ at: now, text: t });
    this.recent = this.recent.filter((x) => now - x.at <= this.cfg.prerollMs);
    if (!o || !o.singing) { this.stretch = null; return Promise.resolve(null); }
    if (!this.stretch) this.stretch = { startedAt: now, lines: this.recent.map((x) => x.text), queries: new Set(), sinceLast: this.recent.length ? 1 : 0 };
    else if (t) { this.stretch.lines.push(t); this.stretch.sinceLast++; }
    return this._maybe(this.stretch, now);
  };

  SongLookup.prototype._maybe = async function (s, now) {
    const c = this.cfg;
    if (this.busy || !this.enabled() || this.libraryMatched()) return null;
    if (now - s.startedAt < c.minStretchMs || s.lines.length < c.minLines) return null;
    if (s.queries.size >= c.maxQueries || (s.queries.size > 0 && s.sinceLast < c.retryAfterLines)) return null;
    if (worshipWords(s.lines.join(' ')) < c.minWorshipWords) return null;   // not worship, or not enough heard to tell
    const phrases = hooks(s.lines, c.maxHooks + s.queries.size).filter((p) => !s.queries.has(p)).slice(0, c.maxHooks);
    if (!phrases.length) return null;
    this.busy = true;
    s.sinceLast = 0;
    try {
      for (const p of phrases) {
        s.queries.add(p);
        let results;
        try { results = await this.fetchJson(lrclibUrl(p)); } catch { continue; }
        for (const cand of await inPack(candidates(results, c.maxCandidates, (r) => worshipWords(r.plainLyrics) >= c.minWorshipWords))) {
          if (this.stretch !== s) return null;                    // the singing stopped meanwhile
          if (!verified(cand, s.lines, c.verifyLines)) continue;
          const key = `${cand.title.toLowerCase()}|${cand.author.toLowerCase()}`;
          const before = this.offered.get(key);
          if (this.inLibrary(cand.title) || (before !== undefined && now - before < 5 * 60 * 1000)) continue;
          this.offered.set(key, now);
          this.onOffer({ id: cand.id, title: cand.title, artist: cand.author, lyrics: cand.lyrics, hook: p });
          return cand;
        }
        await new Promise((r) => setTimeout(r, c.gapMs));
      }
      return null;
    } finally {
      this.busy = false;
    }
  };

  // Every request to the lyrics site goes through one of these. An answer is kept for the session, so searching the same song
  // again asks nothing. The site limits how often it is asked: when it says "too many requests" (429), nothing more is sent for
  // as long as it asks (its Retry-After), else a short pause, so a new song in worship is not held up for long; each call
  // meanwhile fails at once with `busy` set, so the screen can say so instead of "couldn't reach". Someone waiting for a song's
  // words asks with `wait`: the pause is sat out and the question asked again, a few times at most. A song's words, asked for by its
  // id, are also kept on this computer (`store`: get and set), so they are asked for once.
  const WAITS = 3;
  function lyricsFetcher(raw, opts) {
    const o = Object.assign({ now: () => Date.now(), pauseMs: 20000, keep: 300, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), store: null }, opts);
    const kept = new Map();
    let pausedUntil = 0;
    const busy = () => Object.assign(new Error('the lyrics site is busy'), { busy: true });
    const keep = (url, json) => {
      if (kept.size >= o.keep) kept.delete(kept.keys().next().value);
      kept.set(url, json);
      return json;
    };
    async function ask(url) {
      if (kept.has(url)) return kept.get(url);
      const store = /\/api\/get\//.test(url) ? o.store : null;
      const had = await store?.get(url);
      if (had) return keep(url, had);
      if (o.now() < pausedUntil) throw busy();
      const r = await raw(url);
      if (r.status === 429) {
        const asked = Number(r.headers?.get?.('retry-after'));
        pausedUntil = o.now() + (asked > 0 ? Math.min(asked, 120) * 1000 : o.pauseMs);
        throw busy();
      }
      if (!r.ok) throw new Error(`lyrics ${r.status}`);
      const json = await r.json();
      store?.set(url, json);
      return keep(url, json);
    }
    return async function lyricsJson(url, { wait = false } = {}) {
      for (let left = wait ? WAITS : 0; ; left--) {
        try { return await ask(url); } catch (err) {
          if (!err.busy || left <= 0) throw err;
          await o.sleep(Math.max(0, pausedUntil - o.now()) + 100);
        }
      }
    };
  }

  // The words of songs already asked for, on this computer. Storage that is off or full only means asking again.
  const WORDS_STORE = 'kairo-song-words', WORDS_KEPT = 1000;
  function wordsStore(caches) {
    if (!caches) return null;
    const quiet = () => undefined;
    return {
      get: async (url) => { const r = await caches.open(WORDS_STORE).then((c) => c.match(url)).catch(quiet); return r ? r.json().catch(quiet) : undefined; },
      set: async (url, json) => {
        try {
          const c = await caches.open(WORDS_STORE), held = await c.keys();
          if (held.length >= WORDS_KEPT) await c.delete(held[0]);
          await c.put(url, new Response(JSON.stringify(json)));
        } catch { /* off or full: asked again next time */ }
      },
    };
  }
  const lyricsJson = root ? lyricsFetcher((url) => (root.__kairoRawFetch || root.fetch)(url), { store: wordsStore(root.caches) }) : null;

  const API = { SongLookup, hooks, worshipWords, candidates, verified, lyricsToBlocks, withLines, nameSections, searchTitle, previewLines, lrclibUrl, setPackCheck, DEFAULTS, lyricsFetcher, lyricsJson };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.KairoSongLookup = API;
})(typeof window !== 'undefined' ? window : null);
