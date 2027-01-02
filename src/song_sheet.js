// KAIRO — what a song sheet says about its song. The title, the writer and the CCLI lines stand above and below the words on most
// sheets; they belong to the song's record and are never slides. Only taken when all of it is understood: a line that
// could be sung stays where it is. Pure: an import's blocks (import.rs) in, { blocks, title, author, ccli, copyright } out.
(function (root) {
  'use strict';
  const said = (s) => String(s || '').trim();
  const CREDIT = /^(?:(?:words|music|lyrics?|tune|text)(?:\s*(?:and|&|\/|,)\s*(?:words|music|lyrics?|tune))?|written|composed|arranged|authors?|writers?|artists?|songwriters?)\s*(?::|\bby\b)\s*:?\s*(.+)$/i;
  const BY = /^by:?\s+(\p{Lu}[\p{L}.'’-]*(?:(?:\s+|\s*[&,|]\s*)(?:and\s+)?\p{Lu}[\p{L}.'’-]*)*)$/u;
  const NUMBER = /^CCLI\s*(?:song)?\s*(?:#|no\.?|number)?\s*:?\s*#?\s*(\d{3,9})$/i;
  const RIGHTS = /^(?:©|\(c\)\s|copyright\b)/i;
  const LEGAL = /^(?:CCLI\s+licen[cs]e\b|for use solely with\b|note: reproduction\b|all rights reserved\b|(?:https?:\/\/)?www\.ccli\.com\b|used by permission\b)/i;
  const SETTING = /^(?:key|tempo|bpm|capo|time(?: signature)?)\s*[:=]\s*\S{1,12}(?:\s*(?:bpm|major|minor))?$/i;
  const NAMES = /^\p{Lu}[\p{L}.'’-]*(?:(?:\s*[|,&]\s*|\s+(?:and\s+)?)\p{Lu}[\p{L}.'’-]*)*$/u;

  // Takes a line that speaks of the song into `about`: true when it was one.
  function credit(line, about) {
    const by = CREDIT.exec(line) || BY.exec(line), number = NUMBER.exec(line);
    if (by) { const name = said(by[1]); if (!about.names.includes(name)) about.names.push(name); }
    else if (number) about.ccli = about.ccli || number[1];
    else if (RIGHTS.test(line)) about.copyright = about.copyright || line;
    else return LEGAL.test(line) || SETTING.test(line);
    return true;
  }
  const linesOf = (b) => (b.lines || []).map(said).filter(Boolean);
  const plain = (b) => !!b && !b.section && !b.image && !b.layers;

  // The lines above the words: the title, then the credits. null when something there is neither.
  function head(lines, about, parts) {
    const rest = lines.filter((l) => !credit(l, about));
    const credited = rest.length < lines.length;
    if (!rest.length || rest.length > 2 || lines.length > 6 || (!parts && !credited)) return null;
    if (rest.length === 2 && (about.names.length || !NAMES.test(rest[1]) || rest[1].split(/\s+/).length > 6)) return null;
    if (rest[1]) about.names.push(rest[1]);
    return rest[0];
  }

  // `library`: it is going into the Song Library, so it is a song even with no part of it named.
  function read(blocks, { library = false } = {}) {
    const all = blocks || [], first = all.findIndex((b) => b.section), parts = first >= 0;
    const about = { names: [], ccli: '', copyright: '' };
    let out = [...all], title = '';
    if (all.some((b) => b.layers) || (!parts && !library) || all.length < 2) return { blocks: out, title, author: '', ccli: '', copyright: '' };
    const top = parts ? out.slice(0, first) : out.slice(0, 1);
    if (top.length && top.every(plain)) {
      const found = { names: [], ccli: '', copyright: '' }, name = head(top.flatMap(linesOf), found, parts);
      if (name) { title = name; Object.assign(about, found); out = out.slice(top.length); }
    }
    // Below the words, from the last line up: credits only, with the writers' names on the line above their CCLI number.
    while (out.length > 1 || (out.length && linesOf(out[0]).length > 1)) {
      const last = out[out.length - 1], lines = linesOf(last), found = { names: [], ccli: '', copyright: '' };
      if (last.image) break;
      let n = lines.length;
      while (n && credit(lines[n - 1], found)) n -= 1;
      if (n === lines.length) break;
      if (n === 1 && plain(last) && (found.ccli || found.copyright) && NAMES.test(lines[0])) { found.names.unshift(lines[0]); n = 0; }
      found.names.forEach((x) => { if (!about.names.includes(x)) about.names.push(x); });
      about.ccli = about.ccli || found.ccli; about.copyright = about.copyright || found.copyright;
      if (n) { const own = (last.own || []).filter((l) => !lines.slice(n).includes(said(l))); out[out.length - 1] = { ...last, lines: lines.slice(0, n), ...(last.own ? { own } : {}) }; break; }
      out.pop();
    }
    return { blocks: out, title, author: about.names.join(', ').replace(/\s*\|\s*/g, ', '), ccli: about.ccli, copyright: about.copyright };
  }

  const api = { read };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KairoSongSheet = api;
})(typeof window !== 'undefined' ? window : globalThis);
