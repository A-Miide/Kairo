// KAIRO — English under each line of a native-language worship song.
//
// A separate data file (song-translations.json, built by scripts/worship-pack/build-translations.js, ignored by git) holds, for
// Igbo, Yoruba and Hausa songs of the worship pack, an English line for each distinct line of the song, keyed by LRCLIB id.
// The file holds NO original lyric text: each English line sits under a 32-bit hash of the original line (the same FNV-1a the
// worship pack uses), and the lyrics themselves are fetched from LRCLIB when a song is added, as they are today.
//
// A song is matched to its English line by line, by hash, at the time slides are made. A line the church has since edited, or
// one LRCLIB words differently, simply has no English; a song the file lacks behaves exactly as before.
(function (root) {
  'use strict';

  const FORMAT = 1;
  // Marks a line of English in a slide's shown text. Invisible and not whitespace, so nothing that does not know it is harmed.
  const MARK = '⁣';
  // A song counts as translated when this share of its lines found an English line.
  const MIN_COVERAGE = 0.34;

  // A line as it is compared: letters and digits only, lower case, one space between words.
  function normLine(s) {
    return String(s == null ? '' : s).normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }
  // FNV-1a over the UTF-16 units, as worship-pack's hashGram.
  function hashLine(s) {
    const g = normLine(s);
    let h = 0x811c9dc5;
    for (let i = 0; i < g.length; i++) { h ^= g.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h >>> 0;
  }
  const idOf = (id) => String(id == null ? '' : id).replace(/^lrclib:/, '');

  // text -> { version, count, songs: Map(id -> { lang, lines: Map(hash -> english) }) }; throws on a file this code does not know.
  function parse(text) {
    const d = typeof text === 'string' ? JSON.parse(text) : text;
    if (!d || d.format !== FORMAT || typeof d.songs !== 'object' || !d.songs) throw new Error('not a song translations file');
    const songs = new Map();
    for (const [id, s] of Object.entries(d.songs)) {
      if (!s || !Array.isArray(s.t)) continue;
      const lines = new Map();
      for (const pair of s.t) if (Array.isArray(pair) && Number.isInteger(pair[0]) && typeof pair[1] === 'string' && pair[1]) lines.set(pair[0] >>> 0, pair[1]);
      if (lines.size) songs.set(String(id), { lang: String(s.l || ''), lines });
    }
    // A copy of a song filed under another id shares its English.
    for (const [alias, id] of Object.entries(d.a || {})) {
      const base = songs.get(String(id));
      if (base && !songs.has(String(alias))) songs.set(String(alias), base);
    }
    return { version: Number(d.version) || 0, count: songs.size, songs };
  }

  // For the lines of a song, the English of each ('' where there is none), or null when the file does not hold the song
  // or too few of its lines are found (it is not this song's words).
  function englishFor(store, id, lines) {
    if (!store || !store.songs) return null;
    const s = store.songs.get(idOf(id));
    if (!s) return null;
    const out = [];
    let want = 0, got = 0;
    for (const l of lines || []) {
      const n = normLine(l);
      if (!n) { out.push(''); continue; }
      want++;
      const e = s.lines.get(hashLine(l)) || '';
      if (e) got++;
      out.push(e);
    }
    // Lines already in English have no entry on purpose, so they count as found when the song holds any line at all.
    if (!got || got / Math.max(1, want) < MIN_COVERAGE * 0.5) return null;
    return out;
  }

  // The shown text of a slide: each original line, and under it its English (marked), when there is one.
  function interleave(lines, sub) {
    if (!Array.isArray(sub) || !sub.some(Boolean)) return (lines || []).join('\n');
    const out = [];
    (lines || []).forEach((l, i) => { out.push(l); if (sub[i]) out.push(MARK + sub[i]); });
    return out.join('\n');
  }
  const stripMarks = (text) => String(text == null ? '' : text).split(MARK).join('');
  // The shown text as HTML for a text box: the English lines smaller and softer. White-space is kept by the span, as accentHtml's.
  function subHtml(text, scale) {
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const lines = String(text == null ? '' : text).split('\n').map((l) => (l.startsWith(MARK)
      ? `<span class="kairo-sub" style="display:block;font-size:${scale || 0.6}em;line-height:1.25;opacity:.82;margin-bottom:.35em">${esc(l.slice(1))}</span>`
      : `<span style="display:block">${esc(l)}</span>`));
    return `<span class="kairo-rich">${lines.join('')}</span>`;
  }
  const hasMarks = (text) => typeof text === 'string' && text.includes(MARK);

  // The words of a shown text as [{ text, sub }] lines, for painters that style the English apart.
  function splitLines(text) {
    return String(text == null ? '' : text).split('\n').map((l) => (l.startsWith(MARK) ? { text: l.slice(1), sub: true } : { text: l, sub: false }));
  }

  // ── In the page: the file is read once, its checksum checked against the manifest beside it, and kept in memory.
  const state = { store: null, loading: null, listeners: [] };
  async function sha256Hex(buf) {
    const d = await root.crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  function load(fetchFn, base) {
    if (state.loading) return state.loading;
    const f = fetchFn || (root.fetch && root.fetch.bind(root));
    const at = base || '';
    state.loading = (async () => {
      try {
        const mr = await f(`${at}song-translations.manifest.json`);
        if (!mr.ok) return null;                                  // no file shipped: songs behave as before
        const manifest = await mr.json();
        const fr = await f(`${at}song-translations.json`);
        if (!fr.ok) return null;
        const buf = await fr.arrayBuffer();
        if (manifest.format !== FORMAT) return null;
        if (!root.crypto || !root.crypto.subtle || (await sha256Hex(buf)) !== String(manifest.sha256 || '').toLowerCase()) return null;   // not the file the manifest names: unused
        state.store = parse(new TextDecoder('utf-8').decode(buf));
        state.listeners.forEach((fn) => { try { fn(state.store); } catch { /* a listener's failure is its own */ } });
        return state.store;
      } catch { return null; }
    })();
    return state.loading;
  }
  // The blocks of a song about to be saved: when the file holds the song, its LRCLIB id is kept on the first block (the library
  // keeps blocks as they are), and slides look the English up from it. Songs the file lacks are left exactly as they are.
  async function tag(blocks, id) {
    try {
      const store = state.store || await load();
      if (store && id && store.songs.has(idOf(id)) && Array.isArray(blocks) && blocks[0]) blocks[0].transId = idOf(id);
    } catch { /* a song without English is saved as before */ }
    return blocks;
  }
  const transIdOf = (item) => (item && (item.transId || (item.blocks && item.blocks[0] && item.blocks[0].transId))) || null;
  const API = { FORMAT, tag, transIdOf, MARK, MIN_COVERAGE, normLine, hashLine, idOf, parse, englishFor, interleave, stripMarks, hasMarks, splitLines, subHtml, load,
    store: () => state.store, onLoaded: (fn) => { state.listeners.push(fn); if (state.store) fn(state.store); }, _reset: () => { state.store = null; state.loading = null; state.listeners = []; } };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.KairoSongTranslations = API;
})(typeof window !== 'undefined' ? window : globalThis);
