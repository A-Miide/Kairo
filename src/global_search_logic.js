// KAIRO — what the global search finds by name, with no page in it so it can be tested in Node.
//
// Themes, moods, screens, canvases, light looks, macros and Settings rows are matched from lists already in memory (global_search.js reads them from the page),
// so typing never waits on the server. A name matches on the whole phrase, or on every word in any order, words from their
// start; a name that is the query, or starts with it, ranks first.
(function (root) {
  'use strict';

  const STOP = new Set(['a', 'an', 'and', 'are', 'be', 'can', 'do', 'does', 'for', 'how', 'i', 'if', 'in',
    'is', 'it', 'me', 'my', 'of', 'on', 'or', 'the', 'to', 'what', 'when', 'where', 'why', 'with', 'you', 'your']);
  // The order the groups are listed in.
  const NAMED = ['themes', 'moods', 'screens', 'canvases', 'lights', 'macros'];
  const KINDS = [...NAMED, 'settings'];

  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // 0 no match, 1 every word, 2 the whole phrase, 3 the name starts with it, 4 the name is it.
  function matcher(query) {
    const q = String(query || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!q) return () => 0;
    const words = q.split(' ');
    const kept = words.filter(w => !STOP.has(w));
    const terms = (kept.length ? kept : words).map(w => new RegExp((/^\w/.test(w) ? '\\b' : '') + escapeRe(w), 'i'));
    return (text) => {
      const t = String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
      if (!t) return 0;
      if (t === q) return 4;
      if (t.startsWith(q)) return 3;
      if (t.includes(q)) return 2;
      return words.length > 1 && terms.every(r => r.test(t)) ? 1 : 0;
    };
  }

  // The entries whose `name` matches, best first (the list's own order among equals).
  function named(query, entries) {
    const score = matcher(query);
    return (entries || [])
      .map((e, i) => ({ e, i, s: score(e.name) }))
      .filter(x => x.s)
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .map(x => ({ ...x.e, score: x.s }));
  }

  // Settings rows, section headings and pane names, matched on their label. The same label in the same pane is listed once.
  function settingsMatches(query, entries) {
    const score = matcher(query);
    const seen = new Set();
    const out = [];
    (entries || []).forEach((e, i) => {
      const s = score(e.label);
      if (!s) return;
      const key = `${e.pane}|${String(e.label).toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ ...e, name: e.label, score: s, i });
    });
    return out.sort((a, b) => b.score - a.score || a.i - b.i);
  }

  // The groups with something to show, in order. `lead` when a name is the query or starts with it, so the group can go first.
  function groups(query, lists) {
    const found = { settings: settingsMatches(query, lists.settings) };
    NAMED.forEach(key => { found[key] = named(query, lists[key]); });
    return KINDS.map(key => ({ key, items: found[key], lead: found[key].some(x => x.score >= 3) })).filter(g => g.items.length);
  }

  const api = { matcher, named, settingsMatches, groups, KINDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoSearchLogic = api;
})(typeof window !== 'undefined' ? window : globalThis);
