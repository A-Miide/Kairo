'use strict';

// The one song being sung, from everything heard so far. Someone who doesn't know the song can't pick it out of a list, so Kairo
// gives one answer or keeps listening (owner, 22 Dec 2026).
//
// Each time the engine names the songs it could be, each one's score adds to its evidence, which fades. A song well ahead of every
// other is the answer. On 35 sung songs it answered for 28, was wrong once, and what it showed was right 94% of the time; the
// likeliest song of each update alone was wrong 127 times and right 67% of the time (22 Dec 2026).
(function (root) {
  const FADE_MS = 10000;      // evidence counts half as much after this long
  const SHOW = 14, LEAD = 2;  // the evidence an answer needs, and how far ahead of the next song it must be
  const KEEP = 0.4;           // an answer still in front stays until its evidence is under this share of SHOW
  const SURE = 45;            // enough to add the song with no one choosing it: 17 of the 35, never a wrong one
  // A song whose whole title was just sung needs no second line: this good a fit, this far ahead of the next song of that update. With a
  // lower bar more songs come up from one line, and more wrong ones: 4 and 5 against 2 on the 35 songs (23 Dec 2026).
  const TITLED = 7, TITLED_LEAD = 1.5;
  const GONE = 0.5;
  const TYPO_LETTERS = 12;    // titles at least this long may differ by one letter ("Monarch of the Univers")

  const SI = () => (typeof require === 'function' && typeof module !== 'undefined' ? require('./song_identify.js') : root.KairoSongIdentify);
  const names = (title) => String(title || '').split('/').map((p) => SI().normTitle(p.normalize('NFD').replace(/\p{M}/gu, '')).replace(/^(the|an?) (?=\S)/, '').replace(/\s+/g, '')).filter(Boolean);

  function oneLetterApart(a, b) {
    if (a === b) return true;
    if (Math.min(a.length, b.length) < TYPO_LETTERS || Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
  }
  // One song under two titles: a medley that opens with it or holds it, the same title mistyped, with other accents, or with and without "The" (as two
  // songs, "Little Drummer Boy" and "The Little Drummer Boy" kept each other from being the answer, 23 Dec 2026).
  const sameSong = (a, b) => { const y = names(b); return names(a).some((x) => y.some((n) => oneLetterApart(x, n))); };

  function listener() {
    let songs = [], last = 0, answer = null;   // songs: [{ evidence, best, song }]
    // What the engine named at `now` -> { song, sure }: the answer, or null, and whether nothing else could be it.
    function hear(suggestions, now) {
      const fade = 0.5 ** (Math.max(0, now - last) / FADE_MS);
      last = now;
      for (const s of songs) s.evidence *= fade;
      const counted = new Set(), likeliest = [...suggestions].sort((a, b) => b.score - a.score);
      for (const song of likeliest) {
        let s = songs.find((x) => x.song.id === song.id) || songs.find((x) => sameSong(x.song.title, song.title));
        if (!s) songs.push(s = { evidence: 0, best: 0, song });
        if (song.score > s.best) { s.best = song.score; s.song = song; }   // of its recordings, the one that fitted best
        if (!counted.has(s)) s.evidence += song.score;
        counted.add(s);
      }
      songs = songs.filter((s) => s.evidence > GONE).sort((a, b) => b.evidence - a.evidence);
      const [first, next] = songs, now1 = likeliest[0];
      const rival = now1 && likeliest.find((s) => !sameSong(s.title, now1.title));
      const titled = !!now1 && now1.titled && now1.score >= TITLED && (!rival || now1.score >= rival.score * TITLED_LEAD) && sameSong(first.song.title, now1.title);
      const ahead = !!first && (!next || first.evidence >= next.evidence * LEAD);
      if (!titled && !(ahead && first.evidence >= SHOW) && !(first && first === answer && first.evidence >= SHOW * KEEP)) answer = null;
      else answer = first;
      return { song: answer && answer.song, sure: !!answer && ahead && answer.evidence >= SURE };
    }
    return { hear };
  }

  // Of the few songs planned for the service, the one being sung. The engine says what they could be every few words, while a line is
  // still being sung, so what counts is how well a song fits now, evened out over a moment, not how often it was named. On the 35
  // songs, all planned: 29 named, 11 of them within 20 seconds, wrong twice; with 15 planned, 13 named and none while another was
  // sung (22 Dec 2026).
  const PLANNED = { evenMs: 3000, fits: 4, lead: 2, keep: 0.4, alone: 2.5, aloneMs: 15000 };   // alone: fits this well with nothing near it, for aloneMs
  function planned() {
    let level = new Map(), last = 0, answer = '', only = '', onlySince = 0;   // song id -> how well it has fitted lately
    // -> the song, as the engine gave it, or null
    function hear(songs, now) {
      const fade = 0.5 ** (Math.max(0, now - last) / PLANNED.evenMs);
      last = now;
      level = new Map([...level].map(([id, v]) => [id, v * fade]).filter(([, v]) => v > 0.01));
      for (const s of songs) level.set(s.id, (level.get(s.id) || 0) + s.score * Math.max(1 - fade, 0.15));
      const ahead = (list) => list.length && list[0][1] >= PLANNED.fits && (list.length < 2 || list[0][1] >= list[1][1] * PLANNED.lead);
      const best = (list) => list.sort((a, b) => b[1] - a[1]);
      const now1 = best(songs.map((s) => [s.id, s.score])), lately = best([...level]);
      const one = now1.length && now1[0][1] >= PLANNED.alone && (now1.length < 2 || now1[0][1] >= now1[1][1] * PLANNED.lead) ? now1[0][0] : '';
      if (one !== only) { only = one; onlySince = now; }
      if (ahead(now1)) answer = now1[0][0];
      else if (ahead(lately)) answer = lately[0][0];
      else if (only && now - onlySince >= PLANNED.aloneMs) answer = only;
      else if (!(answer && lately.length && lately[0][0] === answer && lately[0][1] >= PLANNED.fits * PLANNED.keep)) answer = '';
      return songs.find((s) => s.id === answer) || (answer ? { id: answer } : null);
    }
    return { hear };
  }

  const API = { listener, planned, sameSong };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.KairoSongChoice = API;
})(typeof window !== 'undefined' ? window : null);
