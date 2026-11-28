// KAIRO — Songs shown on screen, for the licence report (Settings → Integrations → Songs and licensing).
//
// A song counts once per day however many of its slides go up: churches report which songs they used, not
// how often. Each entry keeps what the report needs: the title, author and CCLI song number as they were
// when it went up, and the time of its first showing.
(function (root) {
  'use strict';

  const MAX_ENTRIES = 5000;
  const pad = (n) => String(n).padStart(2, '0');
  const dayOf = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const timeOf = (ts) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

  // The entry for a song going up now, or null if it was already logged today.
  function entryFor(entries, song, now) {
    const title = String((song && song.title) || '').trim();
    if (!title) return null;
    const day = dayOf(now);
    if ((entries || []).some((e) => e.day === day && e.title === title)) return null;
    return {
      day, time: timeOf(now), at: now, title,
      author: String(song.author || '').trim(),
      ccli: String(song.ccli || '').trim(),
      copyright: String(song.copyright || '').trim(),
    };
  }

  // The log with the entry added, the oldest dropped past the cap.
  function add(entries, entry) {
    const out = (entries || []).concat([entry]);
    return out.length > MAX_ENTRIES ? out.slice(out.length - MAX_ENTRIES) : out;
  }

  // Entries from `from` to `to` (YYYY-MM-DD, both inclusive; either may be empty).
  function between(entries, from, to) {
    return (entries || []).filter((e) => (!from || e.day >= from) && (!to || e.day <= to));
  }

  function cell(v) {
    const s = String(v == null ? '' : v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  // The report as CSV, oldest first, with the church's licence number on every row.
  function toCsv(entries, licence) {
    const head = ['Date', 'Time', 'Song title', 'Author', 'CCLI song number', 'CCLI licence number', 'Copyright'];
    const rows = (entries || []).slice().sort((a, b) => a.at - b.at)
      .map((e) => [e.day, e.time, e.title, e.author, e.ccli, licence || '', e.copyright]);
    return [head].concat(rows).map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
  }

  const API = { entryFor, add, between, toCsv, dayOf, MAX_ENTRIES };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.KairoSongUsageLog = API;
})(typeof window !== 'undefined' ? window : null);
