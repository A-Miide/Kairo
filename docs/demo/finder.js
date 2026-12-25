// What the site's "Try it" hears (demo.js): finds the verse a preacher cites, reads or says in their own words, in the KJV
// (kjv.json). A taste of the app, not its engine. Tests: src/site_demo.test.js.
(function (root) {
  'use strict';

  const STOP = new Set('the and of to that in he shall unto i his a for they be is him not them it with all thou thy was god which my me said but ye their have will thee from as are when this out were by you up there hath then had people on an or so who at if now one us her what came our no she into been also may upon your these let any even we'.split(' '));
  const plain = (s) => s.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  // "works", "worketh" and "worked" as one word.
  const stem = (w) => (w.length > 4 ? w.replace(/(?:eth|est|ing|ed|es|s)$/, '') : w).replace(/e$/, '');

  // ── Spoken numbers ──
  const ONES = Object.fromEntries('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ').map((w, i) => [w, i]));
  const TENS = Object.fromEntries('twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').map((w, i) => [w, (i + 2) * 10]));

  // The words said, numbers as digits, each with the places of the first and last word it was said in:
  // "one hundred and nineteen" is 119, and "three sixteen" is 3 and 16 (a new number starts where the last can't go on).
  function wordsOf(text) {
    const ws = text.split(/\s+/).filter(Boolean).flatMap((said, at) => plain(said).map((w) => ({ w, from: at, to: at })));
    const out = [];
    let i = 0;
    while (i < ws.length) {
      const first = ws[i];
      if (!(first.w in ONES) && !(first.w in TENS)) { out.push(first); i++; continue; }
      let n = 0, last = first;
      for (; i < ws.length; i++) {
        const { w } = ws[i], after = ws[i + 1]?.w;
        if (w === 'hundred') n = (n || 1) * 100;
        else if (w === 'and' && n >= 100 && n % 100 === 0 && (after in ONES || after in TENS)) continue;
        else if (w in TENS && n % 100 === 0) n += TENS[w];
        else if (w in ONES && (n % 100 === 0 || (n % 10 === 0 && n % 100 >= 20 && ONES[w] < 10))) n += ONES[w];
        else break;
        last = ws[i];
      }
      out.push({ w: String(n), from: first.from, to: last.to });
    }
    return out;
  }

  // ── Book names, as said and as speech recognition writes them ──
  const ALSO = { psalms: ['psalm'], 'song of solomon': ['song of songs'], revelation: ['revelations'], matthew: ['mathew'], romans: ['roman'], philippians: ['philippian'], galatians: ['galatian'], ephesians: ['ephesian'], colossians: ['colossian'], corinthians: ['corinthian'], hebrews: ['hebrew'], proverbs: ['proverb'] };
  const ORDINAL = { 1: ['1', 'first', '1st'], 2: ['2', 'second', '2nd'], 3: ['3', 'third', '3rd'] };

  function createFinder(bible) {
    const names = new Map();
    bible.forEach(([name], b) => {
      const [, no, rest] = name.toLowerCase().match(/^([123])? ?(.+)$/);
      for (const n of [rest, ...(ALSO[rest] || [])]) for (const o of no ? ORDINAL[no] : ['']) names.set(`${o} ${n}`.trim(), b);
    });
    const BOOK = [...names.keys()].sort((a, b) => b.length - a.length).join('|');
    const VERSES = '(?:(?:and )?(?:from )?(?:verses?|v) )?(\\d+)(?: (?:to|through|and|till|until)(?: verse)? (\\d+))?';
    const SAID = new RegExp([
      `\\b(${BOOK}) (?:chapter )?(\\d+)(?: ${VERSES})?`,          // 1 book, 2 chapter, 3 to 4 verses
      `\\bchapter (\\d+)(?: ${VERSES})?`,                        // 5 chapter, 6 to 7
      `\\bverses? (\\d+)(?: (?:to|through|and|till|until)(?: verse)? (\\d+))?`,   // 8 to 9
      '\\bnext (?:(\\d+) )?(verses?|chapter)\\b',                 // 10 how many, 11 which
      '\\b(?:previous verse|back (?:a|1) verse)\\b',
    ].join('|') + '(?!\\S)', 'g');

    // Every verse's words, and where each telling word is found.
    const verses = [], holds = new Map();
    bible.forEach(([, chapters], b) => chapters.forEach((vs, c) => vs.forEach((text, v) => {
      const w = plain(text), stems = new Set(w.filter((x) => !STOP.has(x)).map(stem));
      for (const s of stems) { if (!holds.has(s)) holds.set(s, []); holds.get(s).push(verses.length); }
      verses.push({ b, c, v, w, stems });
    })));
    const telling = (s) => Math.log(verses.length / (holds.get(s)?.length || verses.length));
    const chapterOf = (at) => bible[at.b][1][at.c];

    // At most three verses go up together, and only verses there are.
    function place(b, c, from, to) {
      const vs = bible[b][1][c];
      if (!vs || !(from >= 0 && from < vs.length)) return null;
      return { b, c, from, to: Math.min(to > from && to < vs.length ? to : from, from + 2) };
    }

    // One thing said, from where the sermon is (`at`).
    function follow(m, at, rest) {
      const n = (i) => (m[i] ? +m[i] - 1 : undefined);
      if (m[1]) {
        const b = names.get(m[1]), chapters = bible[b][1];
        const [c, v] = [n(2), n(3)];
        // "Psalm one ten": a psalm past 100 said as "one" and the rest.
        if (chapters.length > 100 && c === 0 && v >= chapters[0].length && chapters[100 + v]) {
          const more = rest.match(/^ (?:verses? )?(\d+)(?: (?:to|through|and) (?:verse )?(\d+))?/);
          return { ...place(b, 100 + v, more ? +more[1] - 1 : 0, more?.[2] ? +more[2] - 1 : 0), longer: more ? more[0].length : 0 };
        }
        return place(b, c, v ?? 0, n(4));
      }
      if (!at) return null;
      if (m[5]) return place(at.b, n(5), n(6) ?? 0, n(7));
      if (m[8]) return place(at.b, at.c, n(8), n(9));
      if (m[11] === 'chapter') return place(at.b, at.c + 1, 0);
      if (m[11]) {
        if (at.to + 1 >= chapterOf(at).length) return place(at.b, at.c + 1, 0);
        return place(at.b, at.c, at.to + 1, at.to + (m[10] ? +m[10] : 1));
      }
      return place(at.b, at.c, at.from - 1);
    }

    // The verse whose wording these words follow: runs of three words in common, looked for among the rarest words said.
    function quoted(ws) {
      const said = ws.slice(-24);
      if (said.length < 5) return null;
      const runs = (list) => list.slice(2).map((w, i) => `${list[i]} ${list[i + 1]} ${w}`);
      const heard = runs(said.map((x) => x.w)), heardSet = new Set(heard);
      const rare = [...new Set(said.map((x) => stem(x.w)))].filter((s) => holds.has(s)).sort((a, b) => holds.get(a).length - holds.get(b).length).slice(0, 4);
      let best = null;
      for (const key of new Set(rare.flatMap((s) => holds.get(s).slice(0, 3000)))) {
        const own = new Set(runs(verses[key].w));
        const hit = [...own].filter((r) => heardSet.has(r)).length;
        if (hit >= 3 && hit / Math.min(own.size, heardSet.size) >= 0.45 && (!best || hit > best.hit)) best = { key, hit, own };
      }
      if (!best) return null;
      const at = heard.map((r, i) => (best.own.has(r) ? i : -1)).filter((i) => i >= 0);
      const { b, c, v } = verses[best.key];
      return { b, c, from: v, to: v, how: 'quoted', span: [said[at[0]].from, said[at[at.length - 1] + 2].to] };
    }

    // The verse that says much the same in other words. Never sure.
    function alike(ws) {
      const said = ws.slice(-18), stems = [...new Set(said.filter((x) => !STOP.has(x.w)).map((x) => stem(x.w)))];
      const known = stems.filter((s) => holds.has(s));
      if (known.length < 4) return null;
      const sum = (list) => list.reduce((n, s) => n + telling(s), 0);
      const all = sum(known);
      let best = null;
      for (const key of new Set(known.flatMap((s) => (holds.get(s).length < 3000 ? holds.get(s) : [])))) {
        const own = verses[key].stems, shared = known.filter((s) => own.has(s));
        if (shared.length < 4) continue;
        const weight = sum(shared), score = (weight / all + weight / sum([...own])) / 2;
        if (score >= 0.55 && (!best || score > best.score)) best = { key, score };
      }
      if (!best) return null;
      const { b, c, v } = verses[best.key];
      return { b, c, from: v, to: v, how: 'alike', span: [said[0].from, said[said.length - 1].to] };
    }

    // The newest verse in what was said: { b, c, from, to, how, span } or null. `how` is 'cited', 'quoted' or 'alike' (only
    // likely); `span` is the first and last word it was heard in; `likely` is one said in other words since. `at` is the verse on
    // screen before these words.
    function find(text, at = null) {
      const ws = wordsOf(text);
      const line = ws.map((x) => x.w).join(' ');
      const starts = []; ws.reduce((n, x) => { starts.push(n); return n + x.w.length + 1; }, 0);
      const wordAt = (pos) => { let i = starts.length - 1; while (i > 0 && starts[i] > pos) i--; return i; };
      let now = at, found = null, done = 0;
      for (const m of line.matchAll(SAID)) {
        const first = wordAt(m.index);
        const read = m[1] ? null : quoted(ws.slice(done, first));   // "…the next verse", after a verse read without its reference
        const next = follow(m, read || now, line.slice(m.index + m[0].length));
        if (!next || next.b === undefined) continue;
        const last = wordAt(m.index + m[0].length + (next.longer || 0) - 1);
        now = found = { b: next.b, c: next.c, from: next.from, to: next.to, how: 'cited', span: [ws[first].from, ws[last].to] };
        done = last + 1;
      }
      const after = ws.slice(done);
      const read = quoted(after), likely = read ? null : alike(after);
      return read || (found ? { ...found, likely } : likely);
    }

    const label = (r) => `${bible[r.b][0].replace(/^Psalms$/, 'Psalm')} ${r.c + 1}:${r.from + 1}${r.to > r.from ? `–${r.to + 1}` : ''}`;
    const lines = (r) => chapterOf(r).slice(r.from, r.to + 1).map((text, i) => ({ no: r.from + i + 1, text }));
    return { find, label, lines };
  }

  const API = { createFinder };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  else root.KairoDemoFinder = API;
})(typeof window !== 'undefined' ? window : globalThis);
