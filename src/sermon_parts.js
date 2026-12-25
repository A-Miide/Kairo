// The parts of a sermon, read from its notes: which line is the title, which lines are the introduction, the points and the
// close, whatever words the preacher headed them with. src/sermon_slides.js reads the points themselves. No DOM.
'use strict';
(function () {
  const wordCount = (t) => String(t || '').trim().split(/\s+/).filter(Boolean).length;

  // ── the words preachers head a part with ─────────────────────────────────────────────────────────
  const INTRO = /^(?:the )?(?:introduction|intro|opening(?: remarks| words)?|preamble|background)$/i;
  const BODY = /^(?:(?:the )?(?:main|key|major|sermon|message|teaching) (?:points?|outline|body|message|lessons?)|points|outline|body(?: of (?:the )?(?:sermon|message))?)$/i;
  const CLOSE = /^(?:(?:in )?conclusion|concluding (?:remarks|thoughts|words)|closing(?: remarks| thoughts| words)?|summary|recap|final (?:thoughts?|words?))$/i;
  const AFTER = /^(?:(?:personal |practical |life )?applications?|action (?:steps|points)|next steps|altar call|call to (?:action|salvation)|response|(?:closing )?prayers?(?: points?)?|(?:prophetic )?(?:declarations?|confessions?)|reflections?|(?:reflection|discussion) questions)$/i;
  // "Introduction", "CONCLUSION:", "Conclusion: Do not give up", "In conclusion, let …" → { part, name, rest }; null for any other line.
  function labelOf(text) {
    const t = String(text || '').trim();
    const m = /^([A-Za-z][A-Za-z ]{2,32}?)\s*(?:[:.–—-]\s*|$)(.*)$/.exec(t);
    const spoken = /^(in conclusion|finally in conclusion|to conclude)\s*,/i.test(t);
    if (spoken) return { part: 'close', name: 'Conclusion', rest: t };
    if (!m) return null;
    const head = m[1].trim(), rest = m[2].trim();
    const name = head.charAt(0).toUpperCase() + head.slice(1).toLowerCase();
    if (INTRO.test(head)) return { part: 'intro', name: 'Introduction', rest };
    if (BODY.test(head)) return rest ? null : { part: 'body', name, rest };
    if (CLOSE.test(head)) return { part: 'close', name: /conclu/i.test(head) ? 'Conclusion' : name, rest };
    if (AFTER.test(head)) return { part: 'after', name, rest };
    return null;
  }

  // ── the lines above the sermon ───────────────────────────────────────────────────────────────────
  const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*';
  const DATE = new RegExp(`^(?:(?:sun|mon|tues|wednes|thurs|fri|satur)day\\b.{0,30}\\d|\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}\\b|${MONTH}\\.?\\s+\\d{1,2}\\b|\\d{1,4}[./-]\\d{1,2}[./-]\\d{1,4}$|date\\s*:)`, 'i');
  const SPEAKER = /^(?:(?:guest )?(?:speaker|preacher|minister|teacher|pastor|preached|delivered|written)\s*(?:by)?\s*:|(?:by\s+)?(?:the )?(?:senior |lead |associate |assistant |assoc\.? )?(?:pastor|pst|ps|rev|reverend|bishop|archbishop|apostle|prophet|prophetess|evangelist|evang|elder|deacon|deaconess|minister|min|dr|bro|brother|sis|sister|mr|mrs|ms)\b\.?\s+\p{Lu}[\p{L}.'’-]*(?:\s+(?:&\s+|and\s+)?\p{Lu}[\p{L}.'’-]*){0,4}$)/iu;
  // "By John Smith": two or three names, and none of the words a title starts with ("By His Stripes", "By Grace Alone").
  const BYLINE = /^By\s+(?!(?:His|Her|Him|My|Our|Your|Their|The|This|Faith|Grace|Fire|Every|All|Any|Love|Blood|Power)\b)\p{Lu}[\p{L}.'’-]*(?:\s+\p{Lu}[\p{L}.'’-]*){1,2}$/u;
  const SCRIPTURE = /^(?:(?:main|key|bible|sermon|anchor|opening|base|foundation(?:al)?|golden|memory|focus)\s+)*(?:texts?|scriptures?|passages?|verses?|readings?)(?:\s+readings?)?\s*(?:[:–—-]|$)/i;
  const CHURCH = /\b(?:church|chapel|ministry|ministries|assembly|assemblies|tabernacle|cathedral|parish|fellowship|international|worldwide|inc)\b\.?/i;
  // "Sermon Title - Come to the Table" is written like "Sermon Title: Come to the Table".
  const NAMED = /^((?:[\p{L}'’]+\s+){0,2}(?:title|topic|theme|subject|series|speaker|preacher|minister|pastor|text|scripture|reading|date))\s+[–—-]\s+(?=\S)/iu;
  const withColon = (t) => String(t || '').replace(NAMED, '$1: ');
  // What one line above the sermon is. `isRef` says whether a text is scripture references and nothing else.
  function headerRole(text, isRef) {
    const t = String(text || '').trim();
    if (/^[\d\s]*(?:edited|draft|final|revised|confidential|copy)\.?$/i.test(t) || !/\p{L}{2}/u.test(t)) return 'mark';
    if (/^week\s*\d+/i.test(t)) return 'week';
    if (/^(?:[\p{L}'’]+\s+){0,2}theme\b[^:]*:/iu.test(t)) return 'theme';
    if (/^(?:[\p{L}'’]+\s+){0,2}series\b[^:]*:/iu.test(t)) return 'series';
    if (/^(?:(?:sermon|message|teaching)\s+)?(?:title|topic|subject|sermon|message|teaching)\s*:/i.test(t)) return 'title';
    if (/\b(?:outline|sermon notes|teaching notes|order of service)$/i.test(t)) return 'document';   // "Christmas service teaching outline"
    if (SCRIPTURE.test(t) || isRef(t)) return 'scripture';
    if (DATE.test(t)) return 'date';
    if (SPEAKER.test(t) || BYLINE.test(t)) return 'speaker';
    return CHURCH.test(t) ? 'church' : 'plain';
  }
  // Which header line is the title, and which names the church (the footer): by what each line is, not where it stands.
  function headerPlan(header, isRef) {
    const roles = header.map(h => headerRole(h.text, isRef));
    const first = (...wanted) => { for (const r of wanted) { const i = roles.indexOf(r); if (i >= 0) return i; } return -1; };
    const title = first('theme', 'title', 'plain', 'document', 'church', 'series');
    const footer = ['church', 'speaker', 'plain'].map(r => roles.findIndex((x, i) => x === r && i !== title)).find(i => i >= 0);
    return { roles, title: title < 0 ? null : title, footer: footer == null ? null : footer };
  }

  // ── lists ────────────────────────────────────────────────────────────────────────────────────────
  const ROMAN = { i: 1, v: 5, x: 10, l: 50, c: 100 };
  function romanValue(s) {
    const v = [...String(s).toLowerCase()].map(c => ROMAN[c] || 0);
    return v.includes(0) ? 0 : v.reduce((n, x, i) => n + (x < (v[i + 1] || 0) ? -x : x), 0);
  }
  // The kind of marker the points use. "Point 1" says so itself; a kind that has another kind's lines under two or more of its
  // own is the outer one ("I. … A. … B. … II. … A. …"), however many there are inside; else the one most lines begin with.
  function topFamily(paras) {
    const counts = {};
    for (const p of paras) if (p.family && !(p.family === 'list' && p.level > 0)) counts[p.family] = (counts[p.family] || 0) + 1;
    const kinds = Object.keys(counts).sort((x, y) => counts[y] - counts[x]);
    if (counts.word >= 2) return { family: 'word', count: counts.word };
    const holds = (outer, inner) => {
      let open = -1, seen = -1, n = 0;
      for (const p of paras) {
        if (p.family === outer) open += 1;
        else if (p.family === inner) { if (open < 0) return false; if (open !== seen) { n += 1; seen = open; } }
      }
      return n >= 2;
    };
    let top = kinds[0];
    for (let guard = 0; top && guard < kinds.length; guard += 1) {
      const outer = kinds.find(k => k !== top && counts[k] >= 2 && holds(k, top));
      if (!outer) break;
      top = outer;
    }
    return top ? { family: top, count: counts[top] } : { family: null, count: 0 };
  }

  // A line that isn't a list line, a verse or a sentence: it heads what is under it.
  const heads = (p) => !p.family && wordCount(p.text) >= 2 && wordCount(p.text) <= 20 && !/^\d/.test(p.text) && !/\d$/.test(p.text) && !/[.,;!\x22”]$/.test(p.text);
  // Whether the numbers carry on over a line (… 2. | 3. …), so it divides one list instead of starting another.
  function goesOnFrom(paras, at) {
    const before = paras.slice(0, at).filter(p => p.num != null).pop(), after = paras.slice(at).find(p => p.num != null);
    return !!before && !!after && after.num === before.num + 1;
  }

  // ── the parts ────────────────────────────────────────────────────────────────────────────────────
  // { front, intro, body, close }: each a run of paragraphs, a labelled one carrying `part` (the name on its slides). Null when
  // the notes name no part.
  function splitParts(paras) {
    const labels = paras.map(p => labelOf(p.text));
    const isPoint = (top) => (p, i) => !labels[i] && (p.family ? p.family === top && !(p.level > 0) : !top && p.heading);
    const topFrom = (a, b) => { const t = topFamily(paras.slice(a, b)); return t.count >= 2 ? t.family : null; };

    // The close: the first label after which the points don't go on ("Application" under each point is that point's own).
    const goesOn = (i) => {
      if (labels.some((l, k) => k > i && l && l.part === 'body')) return true;
      const top = topFrom(0, paras.length);
      const point = isPoint(top);
      const before = paras.slice(0, i).filter((p, k) => point(p, k));
      // The same name under an earlier point ("Application" after each): this one is its point's too.
      const same = labels.findIndex((l, k) => k < i && l && l.part === 'after' && l.name === labels[i].name);
      if (same >= 0 && labels[i].part === 'after' && paras.some((p, k) => k > same && k < i && point(p, k))) return true;
      const last = before.length ? before[before.length - 1].num : null;
      const later = paras.map((p, k) => k).filter(k => k > i && point(paras[k], k));
      if (!later.length) return false;
      if (last != null && paras[later[0]].num != null) return later.some(k => paras[k].num === last + 1);
      if (labels[i].part === 'close') return false;
      return !(top && !labels[i].rest && later[0] === i + 1);
    };
    const closeAt = labels.findIndex((l, i) => i > 0 && l && (l.part === 'close' || l.part === 'after') && !goesOn(i));
    const end = closeAt < 0 ? paras.length : closeAt;
    const introAt = labels.findIndex((l, i) => l && l.part === 'intro' && i < end);
    const bodyAt = labels.findIndex((l, i) => l && l.part === 'body' && i < end && i > introAt);
    if (closeAt < 0 && introAt < 0 && bodyAt < 0) return null;

    let from = bodyAt >= 0 ? bodyAt + 1 : 0;
    let lead = 0;
    if (introAt >= 0 && bodyAt < 0) {
      const point = isPoint(topFrom(introAt + 1, end));
      from = paras.findIndex((p, i) => i > introAt && i < end && point(p, i));
      // Points straight under "Introduction", then a line that heads more of them: the introduction's own, up to that line.
      if (from === introAt + 1 && !labels[introAt].rest) {
        const divider = paras.findIndex((p, i) => i > from && i < end - 1 && heads(p) && !labels[i] && point(paras[i + 1], i + 1) && !goesOnFrom(paras, i));
        if (divider > 0) from = divider;
      }
      if (from < 0) from = Math.min(end, introAt + (labels[introAt].rest ? 1 : 2));   // nothing marks the points: the one paragraph under it
      // A heading right above the points, with the introduction's own words before it, is the points'.
      else if ((paras[from - 1].heading || (wordCount(paras[from - 1].text) <= 8 && !paras[from - 1].family && !/[.!,;\x22”]$/.test(paras[from - 1].text))) && !labels[from - 1] && from - 1 > introAt + (labels[introAt].rest ? 0 : 1)) lead = 1;
      from -= lead;
    }
    const run = (a, b) => {
      const out = [];
      let part = '';
      for (let i = a; i < b; i += 1) {
        const l = labels[i];
        if (!l) { out.push({ ...paras[i], part }); continue; }
        part = l.name;
        const alone = !l.rest && (i + 1 >= b || !!labels[i + 1]);
        if (l.rest || alone) out.push({ ...paras[i], text: l.rest || paras[i].text.replace(/:$/, ''), part, alone });
      }
      return out;
    };
    const frontEnd = introAt >= 0 ? introAt : bodyAt >= 0 ? bodyAt : null;
    return {
      // Without a label above the points, where the heading ends is the reader's to tell.
      front: frontEnd == null ? null : paras.slice(0, frontEnd),
      intro: introAt >= 0 ? run(introAt, bodyAt >= 0 ? bodyAt : from) : [],
      body: paras.slice(from, end),
      close: closeAt < 0 ? [] : run(closeAt, paras.length),
    };
  }

  const api = { wordCount, labelOf, headerRole, headerPlan, withColon, romanValue, topFamily, splitParts };
  if (typeof window !== 'undefined') window.KairoSermonParts = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
