// KAIRO — A compact worship-song pack: which song is this, from a few words, with the lyrics nowhere on the computer.
//
// song_identify.js scores heard words against the lines of the songs in the church's own library, which it holds in full.
// This does the same against thousands of songs the church does not hold, from a pack that keeps no lyric text:
//   - for every distinct lyric line, a sample of its character 3-grams, as 32-bit hashes (about one gram in `sample`, so a
//     line cannot be put back together from them, yet a few misheard words still match);
//   - for every gram, which lines hold it and how rare it is across the pack;
//   - for every song, its title, artist and LRCLIB id, so the words can be fetched by id when someone taps Add, and how many
//     uploads of it the source had (`n`, absent for one): how widely it is sung, and the songs that are copies of it (`same`,
//     song indices, absent for none): a chorus-only upload inside the full song, which the matcher does not weigh against it.
// The scoring is song_identify's own (the rarity-weighted Dice score, two different lines or one long line well matched),
// so the evidence rules, the one-variant-per-song rule and the offer thresholds are shared.
(function (root) {
  'use strict';

  const SI = (typeof require === 'function' && typeof module !== 'undefined') ? require('./song_identify.js') : root.KairoSongIdentify;
  const F = (typeof require === 'function' && typeof module !== 'undefined') ? require('./lyrics_follow.js') : root.KairoLyricsFollow;

  const VERSION = 2;
  const CHAR_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

  // FNV-1a over the gram's UTF-16 units.
  function hashGram(g) {
    let h = 0x811c9dc5;
    for (let i = 0; i < g.length; i++) { h ^= g.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h >>> 0;
  }

  function gramHashes(s, n, sample) {
    const out = new Set();
    if (!s) return out;
    if (s.length <= n) { const h = hashGram(s); if (h % sample === 0) out.add(h); return out; }
    for (let i = 0; i + n <= s.length; i++) { const h = hashGram(s.substr(i, n)); if (h % sample === 0) out.add(h); }
    return out;
  }

  // songs: [{ id, title, author, lines: [text] }] -> a pack object (typed arrays and the song table).
  function build(songs, opts) {
    const sample = (opts && opts.sample) || 2;
    const songTable = [], lineSong = [], lineWords = [], lineGrams = [];
    songs.forEach((song) => {
      const lines = SI.songLines({ lang: song.lang, blocks: [{ label: '', lines: song.lines }] });
      const si = songTable.length;
      songTable.push(Object.assign({ id: song.id, title: song.title, author: song.author || '' }, song.n > 1 ? { n: song.n } : {}, song.same && song.same.length ? { same: song.same } : {}));
      for (const l of lines) {
        const cjk = [...l.s].some((c) => CHAR_SCRIPT_RE.test(c));
        const g = gramHashes(l.s, cjk ? 2 : 3, sample);
        if (!g.size) continue;
        lineSong.push(si); lineWords.push(Math.min(255, l.words)); lineGrams.push([...g]);
      }
    });
    const L = lineSong.length;
    const df = new Map();
    lineGrams.forEach((gs) => gs.forEach((h) => df.set(h, (df.get(h) || 0) + 1)));
    // The commonest grams hold most of the postings and say least ("the", "ing", "ord" are in a tenth of all lines): leave them
    // out, in the pack and so in the query, which keeps the file and the work per line heard small.
    const maxDf = opts && opts.maxDfFrac ? opts.maxDfFrac * L : Infinity;
    if (maxDf < Infinity) {
      for (const [h, c] of [...df]) if (c > maxDf) df.delete(h);
      lineGrams.forEach((gs, i) => { lineGrams[i] = gs.filter((h) => df.has(h)); });
    }
    const hashes = Uint32Array.from([...df.keys()].sort((a, b) => a - b));
    const U = hashes.length;
    const index = new Map(); hashes.forEach((h, i) => index.set(h, i));
    const logN = Math.log(1 + Math.max(2, L));
    const weights = new Float32Array(U);
    hashes.forEach((h, i) => { weights[i] = Math.log(1 + Math.max(2, L) / df.get(h)) / logN; });
    const offsets = new Uint32Array(U + 1);
    hashes.forEach((h, i) => { offsets[i + 1] = offsets[i] + df.get(h); });
    const postings = new Uint32Array(offsets[U]);
    const fill = new Uint32Array(U);
    const lineTotal = new Float32Array(L);
    lineGrams.forEach((gs, li) => gs.forEach((h) => {
      const i = index.get(h);
      postings[offsets[i] + fill[i]++] = li;
      lineTotal[li] += weights[i];
    }));
    return { version: VERSION, sample, songs: songTable, hashes, weights, offsets, postings, lineSong: Uint32Array.from(lineSong), lineTotal, lineWords: Uint8Array.from(lineWords) };
  }

  // The file: a JSON header (songs, counts), then the arrays. The song lists of the grams (the bulk) are stored as differences in
  // variable-length bytes, which makes them about three times smaller; they are expanded when the pack is read.
  const FIXED = [['hashes', Uint32Array], ['weights', Float32Array], ['lineTotal', Float32Array], ['lineWords', Uint8Array]];

  function putVarints(out, values) {
    for (const v0 of values) { let v = v0; while (v >= 128) { out.push((v & 127) | 128); v = Math.floor(v / 128); } out.push(v); }
  }

  function serialize(pack) {
    const U = pack.hashes.length;
    const bytes = [];
    // per gram: how many lines, then the line ids as differences
    for (let i = 0; i < U; i++) {
      const a = pack.offsets[i], z = pack.offsets[i + 1];
      putVarints(bytes, [z - a]);
      let prev = 0;
      for (let k = a; k < z; k++) { putVarints(bytes, [pack.postings[k] - prev]); prev = pack.postings[k]; }
    }
    // per line: its song, as the difference from the line before (lines run song by song)
    let prevSong = 0;
    for (let li = 0; li < pack.lineSong.length; li++) { putVarints(bytes, [pack.lineSong[li] - prevSong]); prevSong = pack.lineSong[li]; }
    const lists = Uint8Array.from(bytes);
    const head = new TextEncoder().encode(JSON.stringify({ version: pack.version, sample: pack.sample, songs: pack.songs, lines: pack.lineSong.length, grams: U, postings: pack.postings.length, listBytes: lists.length }));
    const pad = (n) => (4 - (n % 4)) % 4;
    let size = 4 + head.length; size += pad(size);
    FIXED.forEach(([k]) => { size += pack[k].byteLength + pad(pack[k].byteLength); });
    size += lists.length;
    const buf = new ArrayBuffer(size);
    new DataView(buf).setUint32(0, head.length, true);
    new Uint8Array(buf, 4, head.length).set(head);
    let off = 4 + head.length; off += pad(off);
    FIXED.forEach(([k]) => {
      new Uint8Array(buf, off, pack[k].byteLength).set(new Uint8Array(pack[k].buffer, pack[k].byteOffset, pack[k].byteLength));
      off += pack[k].byteLength + pad(pack[k].byteLength);
    });
    new Uint8Array(buf, off, lists.length).set(lists);
    return buf;
  }

  function parse(buf) {
    const hl = new DataView(buf).getUint32(0, true);
    const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl)));
    if (head.version !== VERSION) throw new Error(`worship pack version ${head.version}`);
    const pad = (n) => (4 - (n % 4)) % 4;
    let off = 4 + hl; off += pad(off);
    const pack = { version: head.version, sample: head.sample, songs: head.songs };
    const count = { hashes: head.grams, weights: head.grams, lineTotal: head.lines, lineWords: head.lines };
    FIXED.forEach(([k, T]) => {
      pack[k] = new T(buf, off, count[k]);
      off += count[k] * T.BYTES_PER_ELEMENT; off += pad(count[k] * T.BYTES_PER_ELEMENT);
    });
    const lists = new Uint8Array(buf, off, head.listBytes);
    let at = 0;
    const next = () => { let v = 0, m = 1, b; do { b = lists[at++]; v += (b & 127) * m; m *= 128; } while (b & 128); return v; };
    const offsets = new Uint32Array(head.grams + 1);
    const postings = new Uint32Array(head.postings);
    let w = 0;
    for (let i = 0; i < head.grams; i++) {
      const n = next(); let prev = 0;
      for (let k = 0; k < n; k++) { prev += next(); postings[w++] = prev; }
      offsets[i + 1] = offsets[i] + n;
    }
    pack.offsets = offsets; pack.postings = postings;
    const lineSong = new Uint32Array(head.lines); let song = 0;
    for (let li = 0; li < head.lines; li++) { song += next(); lineSong[li] = song; }
    pack.lineSong = lineSong;
    return pack;
  }

  // The pack as a song identifier: the same feed / matches, scored against the pack's lines.
  function PackIdentifier(pack, config) {
    SI.SongIdentifier.call(this, [], config);
    this.pack = pack;
    this.songs = pack.songs;
    const p = pack;
    this.lines = new Proxy({}, { get: (_, k) => (k === 'length' ? p.lineSong.length : { song: p.lineSong[k], words: p.lineWords[k], text: '', total: p.lineTotal[k] }) });
  }
  PackIdentifier.prototype = Object.create(SI.SongIdentifier.prototype);
  PackIdentifier.prototype.constructor = PackIdentifier;

  PackIdentifier.prototype._scoreWindow = function (windowKeys) {
    const s = windowKeys.join('');
    if (s.length < this.cfg.minWindowChars) return [];
    const p = this.pack;
    const cjk = [...s].some((c) => CHAR_SCRIPT_RE.test(c));
    const wg = gramHashes(s, cjk ? 2 : 3, p.sample);
    let W = 0;
    const hit = new Map();
    wg.forEach((h) => {
      let lo = 0, hi = p.hashes.length - 1, at = -1;
      while (lo <= hi) { const mid = (lo + hi) >> 1; const v = p.hashes[mid]; if (v === h) { at = mid; break; } if (v < h) lo = mid + 1; else hi = mid - 1; }
      if (at < 0) return;
      const wt = p.weights[at];
      W += wt;
      for (let k = p.offsets[at]; k < p.offsets[at + 1]; k++) { const li = p.postings[k]; hit.set(li, (hit.get(li) || 0) + wt); }
    });
    if (W <= 0) return [];
    const out = [];
    hit.forEach((I, li) => {
      const score = (2 * I) / (W + p.lineTotal[li]);
      if (score >= this.cfg.minLineScore && I >= this.cfg.minLineMass) out.push({ li, score, mass: I });
    });
    out.sort((a, b) => b.score - a.score);
    return out.slice(0, 12);
  };

  const API = { build, serialize, parse, PackIdentifier, hashGram, VERSION };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.KairoSongPack = API;
})(typeof window !== 'undefined' ? window : null);
