// KAIRO — the words of an older Word file (.doc, Word 97 to 2003), read in the page. The file is a small disk of its own: the text sits
// in one stream, and a table in another says which stretches of it make up the document, in order. Pictures and formatting are passed
// over. A .doc that is really a newer Word file or an RTF, saved under the old name, is read as what it is.
(function (root) {
  'use strict';
  const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
  const western = (n) => (n >= 0x80 && n < 0xa0 ? CP1252[n - 0x80] : String.fromCharCode(n));
  const starts = (b, ...sig) => sig.every((x, i) => b[i] === x);
  const isZip = (buf) => starts(new Uint8Array(buf, 0, Math.min(4, buf.byteLength)), 0x50, 0x4b);

  // The streams in the file: name → bytes.
  function streams(b) {
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength), size = 1 << v.getUint16(30, true), mini = 1 << v.getUint16(32, true), END = 0xfffffffa;
    const sector = (n) => b.subarray((n + 1) * size, (n + 2) * size), u32 = (a, i) => (a[i] | a[i + 1] << 8 | a[i + 2] << 16 | a[i + 3] << 24) >>> 0;
    const fatAt = [];
    for (let i = 0; i < 109; i += 1) fatAt.push(v.getUint32(76 + i * 4, true));
    for (let next = v.getUint32(68, true), n = 0; next < END && n < 10000; n += 1) { const s = sector(next); for (let i = 0; i < size - 4; i += 4) fatAt.push(u32(s, i)); next = u32(s, size - 4); }
    const table = (list) => { const out = []; list.forEach((n) => { const s = sector(n); for (let i = 0; i + 3 < s.length; i += 4) out.push(u32(s, i)); }); return out; };
    const fat = table(fatAt.filter((n) => n < END));
    const chain = (at, links) => { const out = []; for (let n = at; n < END && out.length <= links.length; n = links[n]) out.push(n); return out; };
    const join = (parts, length) => { const out = new Uint8Array(length); let at = 0; for (const p of parts) { if (at >= length) break; out.set(p.subarray(0, length - at), at); at += p.length; } return out; };
    const whole = (at, length) => { const list = chain(at, fat); return join(list.map(sector), length === undefined ? list.length * size : Math.min(length, list.length * size)); };
    const dir = whole(v.getUint32(48, true)), miniFat = table(chain(v.getUint32(60, true), fat)), cutoff = v.getUint32(56, true), files = {};
    let small = null;
    for (let at = 0; at + 128 <= dir.length; at += 128) {
      const letters = dir[at + 64] | dir[at + 65] << 8, kind = dir[at + 66], first = u32(dir, at + 116), length = u32(dir, at + 120);
      const name = new TextDecoder('utf-16le').decode(dir.subarray(at, at + Math.max(0, Math.min(64, letters) - 2)));
      if (kind === 5) small = whole(first);
      else if (kind === 2) files[name] = length < cutoff && small ? join(chain(first, miniFat).map((n) => small.subarray(n * mini, (n + 1) * mini)), Math.min(length, small.length)) : whole(first, length);
    }
    return files;
  }

  function wordText(b) {
    const files = streams(b), doc = files.WordDocument;
    if (!doc || doc.length < 0x1aa) throw new Error('it isn’t a Word document');
    const v = new DataView(doc.buffer, doc.byteOffset, doc.byteLength), flags = v.getUint16(10, true);
    if (flags & 0x100) throw new Error('it is locked with a password');
    const plain = (from, n) => Array.from(doc.subarray(from, from + n), western).join('');
    if (v.getUint16(2, true) < 0xc0) return plain(v.getUint32(24, true), v.getUint32(28, true) - v.getUint32(24, true));   // Word 6 and 95: one stretch
    const tab = files[flags & 0x200 ? '1Table' : '0Table'], length = v.getUint32(0x4c, true);
    if (!tab) throw new Error('part of it is missing');
    const t = new DataView(tab.buffer, tab.byteOffset, tab.byteLength), end = v.getUint32(0x1a2, true) + v.getUint32(0x1a6, true);
    let at = v.getUint32(0x1a2, true), out = '';
    while (at < end && tab[at] === 1) at += 3 + t.getUint16(at + 1, true);
    if (tab[at] !== 2) throw new Error('part of it is missing');
    const n = (t.getUint32(at + 1, true) - 4) / 12, places = at + 5;
    for (let i = 0; i < n && out.length < length; i += 1) {
      const chars = t.getUint32(places + (i + 1) * 4, true) - t.getUint32(places + i * 4, true), fc = t.getUint32(places + (n + 1) * 4 + i * 8 + 2, true), from = fc & 0x3fffffff;
      out += fc & 0x40000000 ? plain(from / 2, chars) : new TextDecoder('utf-16le').decode(doc.subarray(from, from + chars * 2));
    }
    return out.slice(0, length);   // after it come footnotes, headers and comments
  }

  // An RTF's words: the groups that hold fonts, colours, styles and pictures passed over.
  function rtfText(s) {
    const SKIP = /^(?:fonttbl|colortbl|stylesheet|info|pict|object|header[lrf]?|footer[lrf]?|footnote|listtable|listoverridetable|rsidtbl|generator|themedata|datastore|latentstyles|xmlnstbl)$/;
    const MARK = { par: '\r', line: '\u000b', page: '\r', sect: '\r', tab: '\t', cell: '\u0007', row: '\u0007', emdash: '—', endash: '–', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', bullet: '•', emspace: ' ', enspace: ' ' };
    const re = /\\([a-z]+)(-?\d+)? ?|\\'([0-9a-f]{2})|\\([^a-z])|([{}])|[\r\n]+|([^\\{}\r\n]+)/gi, stack = [];
    let out = '', skip = false, uc = 1, drop = 0, m;
    const put = (t) => { if (skip) return; const n = Math.min(drop, t.length); drop -= n; out += t.slice(n); };
    while ((m = re.exec(s))) {
      if (m[5] === '{') stack.push([skip, uc]);
      else if (m[5]) { [skip, uc] = stack.pop() || [false, 1]; drop = 0; }
      else if (m[4]) { if (m[4] === '*') skip = true; else if ('\\{}'.includes(m[4])) put(m[4]); else if (m[4] === '~') put(' '); else if (m[4] === '_') put('-'); else if (/[\r\n]/.test(m[4])) put('\r'); }
      else if (m[3]) put(western(parseInt(m[3], 16)));
      else if (m[6]) put(m[6]);
      else if (m[1]) {
        if (SKIP.test(m[1])) skip = true;
        else if (m[1] === 'uc') uc = +m[2];
        else if (m[1] === 'u') { drop = 0; put(String.fromCharCode((+m[2] + 65536) % 65536)); drop = uc; }
        else if (MARK[m[1]]) { drop = 0; put(MARK[m[1]]); }
      }
    }
    return out;
  }

  // The words as lines, each a list of cells: one for a paragraph, several for a table's row (an empty cell keeps its place). An empty
  // paragraph is an empty line: it is where the writer parted one thing from the next.
  function lines(raw) {
    let s = raw, was;
    do { was = s; s = s.replace(/\u0013[^\u0013\u0014\u0015]*(?:\u0014([^\u0013\u0014\u0015]*))?\u0015/g, '$1'); } while (s !== was);   // a link or page number: what it shows
    s = s.replace(/\u001e/g, '-').replace(/\u00a0/g, ' ').replace(/[\u0000-\u0006\u0008\u001f\u00ad]/g, '').replace(/[\u000b\u000c\u000e]/g, '\n');
    const out = [], tidy = (t) => t.replace(/[ \r\n]+/g, ' ').trim(), paragraphs = (t) => t.split(/[\r\n]/).forEach((p) => { out.push([p.trim() && p.replace(/ +$/, '')]); });
    const bits = s.split('\u0007'), rest = bits.pop();
    // Each row ends with a mark of its own after its last cell's: an empty bit. With empty cells about, the width that fits all rows.
    let run = [];
    const flush = () => {
      if (!run.length) return;
      let wide = 0;
      for (let c = 1; c < run.length && !wide; c += 1) if (run.length % (c + 1) === 0 && run.every((x, i) => (i + 1) % (c + 1) || !x)) wide = c;
      if (wide) for (let i = 0; i < run.length; i += wide + 1) out.push(run.slice(i, i + wide));
      else { let row = []; run.forEach((x) => { if (x) row.push(x); else if (row.length) { out.push(row); row = []; } }); if (row.length) out.push(row); }
      run = [];
    };
    bits.forEach((bit, i) => {
      const cut = bit.search(/[\r\n][^\r\n]*$/);
      // Text between tables, or before the first: all but the last line, which is the next table's first cell.
      if (cut >= 0 && (i === 0 || (run.length && !run[run.length - 1]))) { flush(); paragraphs(bit.slice(0, cut)); run.push(tidy(bit.slice(cut))); } else run.push(tidy(bit));
    });
    flush();
    paragraphs(rest);
    return out;
  }

  // → { lines, text }, or throws with why not.
  function read(buf) {
    const b = new Uint8Array(buf);
    let raw;
    if (starts(b, 0xd0, 0xcf, 0x11, 0xe0)) { try { raw = wordText(b); } catch (err) { throw err instanceof RangeError ? new Error('the file is damaged') : err; } }
    else if (starts(b, 0x7b, 0x5c, 0x72, 0x74, 0x66)) raw = rtfText(Array.from({ length: Math.ceil(b.length / 8192) }, (_, i) => String.fromCharCode(...b.subarray(i * 8192, (i + 1) * 8192))).join(''));
    else throw new Error('it isn’t a Word document');
    const all = lines(raw);
    return { lines: all.filter((row) => row.some(Boolean)), text: all.map((row) => row.join('\t')).join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\s+$/g, '') };
  }

  const api = { read, isZip };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KairoDoc = api;
})(typeof window !== 'undefined' ? window : globalThis);
