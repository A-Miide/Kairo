// A PDF, read in the page with Mozilla's PDF.js (src/vendor/pdfjs, docs/THIRD_PARTY.md). A PDF holds letters at places on a
// page, not paragraphs, so the paragraphs, lists and headings are worked out here from where the words sit:
//   notes    upright pages: paragraphs, for the sermon slides reader (sermon_slides.js) or plain slides
//   slides   sideways pages, or pages that are only pictures: each page a slide that looks as it did, with its words
'use strict';
(function () {
  const MAX_PAGES = 300;
  const SLIDE_W = 1920;
  const wordCount = (t) => String(t || '').trim().split(/\s+/).filter(Boolean).length;
  const rank = (list, at) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length * at)] : 0; };
  const median = (list) => rank(list, 0.5), quarter = (list) => rank(list, 0.25);

  // ── words to lines ───────────────────────────────────────────────────────────────────────────────
  // Bullets come as a letter of a symbol font: a private character, or an "o", "§" or "Ø" standing on its own.
  const BULLET = /^[\uE000-\uF8FF·•●▪■◦‣⁃∙]$/;
  const LETTER_BULLET = /^[o§Øvq]$/;
  const LIGATURES = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st' };
  // A page's pieces of text ({ str, x, y (up from the bottom), w, h, bold }), in the order the page says them, to its lines.
  function linesOf(page) {
    const lines = [];
    let line = null, space = false;
    for (const it of page.items) {
      const str = it.str.replace(/[ﬀ-ﬆ]/g, c => LIGATURES[c]);
      if (!str.trim()) { space = true; continue; }
      const h = it.h || 10;
      const same = line && Math.abs(it.y - line.y) <= 0.5 * Math.max(h, line.h) && it.x >= line.right - 2 * h;
      if (!same) { line = { parts: [], x: it.x, right: it.x, y: it.y, h, bold: true }; lines.push(line); space = false; }
      const gap = it.x - line.right;
      if (line.parts.length && (space || gap > 0.12 * h) && !/\s$/.test(line.parts[line.parts.length - 1].str)) line.parts.push({ str: ' ' });
      line.parts.push({ str, gap });
      line.right = Math.max(line.right, it.x + it.w);
      line.h = Math.max(line.h, h);
      if (!it.bold && /[\p{L}\p{N}]/u.test(str)) line.bold = false;
      space = false;
    }
    return lines.map((l) => {
      const words = l.parts.filter(p => p.str.trim());
      const mark = words[0].str.trim(), apart = words.length > 1 && l.parts[1].str === ' ';
      const bullet = BULLET.test(mark) || (LETTER_BULLET.test(mark) && apart && words[1].gap > 0.6 * l.h);
      const text = (bullet ? ['• ', ...l.parts.slice(1).map(p => p.str)] : l.parts.map(p => p.str)).join('').replace(/\s+/g, ' ').trim();
      return { text: text.replace(/^(?:[\uE000-\uF8FF·•●▪■◦‣⁃∙]\s*)+(?=\S)/, '• '), x: l.x, right: l.right, y: l.y, h: l.h, bold: l.bold };
    }).filter(l => l.text && l.text !== '•');
  }

  // Page numbers, and the heading or footer every page repeats, are the paper's: left out (a heading is kept once).
  function withoutFurniture(pages) {
    // Repeated word for word, or with a page number at its end ("Grace – page 3"). "Point 1", "Point 2" and "Romans 4:16" are headings.
    const shape = (l) => l.text.replace(/\bpage\s*\d+(\s*(?:of|\/)\s*\d+)?\s*$/i, 'page #').toLowerCase();
    const edge = (p, l) => (l.y > 0.91 * p.height ? 'top' : l.y < 0.09 * p.height ? 'bottom' : '');
    const seen = new Map();
    pages.forEach((p, i) => p.lines.forEach((l) => { if (edge(p, l)) { const k = shape(l); if (!seen.has(k)) seen.set(k, new Set()); seen.get(k).add(i); } }));
    return pages.map((p, i) => ({ ...p, lines: p.lines.filter((l) => {
      const at = edge(p, l);
      if (!at) return true;
      if (/^(?:page\s*)?[-–—]?\s*\d{1,3}\s*[-–—]?(?:\s*(?:of|\/)\s*\d{1,3})?$/i.test(l.text)) return false;
      const on = seen.get(shape(l));
      return on.size < 2 || (at === 'top' && i === Math.min(...on));
    }) }));
  }

  // ── lines to paragraphs ──────────────────────────────────────────────────────────────────────────
  const MARKED = /^(?:•\s|[-–—]\s|\(?(?:\d{1,2}|[IVXLCivxlc]{1,6}|[A-Za-z])[.)]\s+\S|(?:main\s+|key\s+)?(?:point|step|lesson|reason)\s+\w+\s*[:.\-–—])/i;
  const TIMED = /^\d{1,2}[:.]\d{2}\b.*\p{L}{3}/u;   // a row of an order of service
  const REFERENCE = /^(?:[1-3I]{1,3}\s?)?[A-Z][A-Za-z]{1,12}\.?\s?\d{1,3}\s*:\s*[\d\s,–—-]+$/;
  // Whether a line goes on into the next. A page breaks a line only when the next word would not fit, so a line with room to
  // spare for it ended there on purpose.
  function continues(line, next, page) {
    if (MARKED.test(next.text) || REFERENCE.test(line.text) || (TIMED.test(line.text) && TIMED.test(next.text))) return false;
    // A reference cut in two, the book on one line and its numbers on the next.
    if (/[A-Za-z]\.?$/.test(line.text) && /^\d{1,3}:\d[\d\s:,;–—-]*\.?$/.test(next.text) && line.y - next.y < 3 * line.h) return true;
    // … or the reference left for the next line: "– " then "Matt. 1:21".
    if (/[/,–—-]$/.test(line.text) && /^(?:[1-3I]{1,3}\s?)?[A-Z][A-Za-z]{1,12}\.?\s?\d{1,3}:\d/.test(next.text) && line.y - next.y < 3 * line.h) return true;
    if (line.bold !== next.bold) return false;
    if (Math.abs(line.h - next.h) > 0.12 * line.h) return false;
    const large = line.h > 1.15 * page.body;
    const drop = line.y - next.y;
    if (drop > 0 && drop > (large ? Math.max(1.25 * page.leading, 1.6 * line.h) : 1.25 * page.leading)) return false;
    const filled = (line.right - page.left) / Math.max(1, page.right - page.left);
    // Broken off in the middle: "… – Matt. 1:21/", "… Matt." then "28:20", or a word in small letters next.
    if (filled > 0.6 && (/[/,–—-]$/.test(line.text) || (/[A-Za-z]\.?$/.test(line.text) && /^\d{1,3}:\d/.test(next.text)) || (/[\p{L},]$/u.test(line.text) && /^\p{Ll}/u.test(next.text)))) return true;
    if (REFERENCE.test(next.text)) return false;
    const centred = (l) => Math.abs((l.x + l.right) / 2 - page.width / 2) < 0.02 * page.width && l.x > page.left + l.h;
    if (large && centred(line) && centred(next)) return line.right - line.x > 0.6 * page.width && !/[.?!:]$/.test(line.text);   // a heading over two lines
    if (next.x > line.x + 0.8 * line.h && !MARKED.test(line.text) && !line.marked) return false;   // set in: a paragraph's first line, or a list
    const first = next.text.split(' ')[0];
    const wide = (next.right - next.x) * (first.length + 1) / Math.max(1, next.text.length);
    return line.right + wide > page.right - 0.5 * line.h;
  }
  // Some programs draw their bullets instead of writing them: with no bullet in the text, short paragraphs set in from the
  // margin are the list.
  function drawnBullets(out, body) {
    if (out.some(p => p.text.startsWith('• '))) return;
    const left = Math.min(...out.map(p => p.x));
    // A verse typed out under its reference is set in too, and is not a point.
    const verse = (p, i) => /^\d{1,3}\s+\S/.test(p.text) || REFERENCE.test(p.text) || (i > 0 && REFERENCE.test(out[i - 1].text));
    const list = out.filter((p, i) => !MARKED.test(p.text) && !verse(p, i) && !p.centred && !p.firstIn && p.x > left + 1.2 * body && wordCount(p.text) <= 40);
    if (list.length >= 2) list.forEach((p) => { p.text = `• ${p.text}`; });
  }
  // The pages' paragraphs, as sermon_slides.js reads them: { text, list, family, level, heading, bold, gap }.
  function paragraphsOf(source) {
    const pages = withoutFurniture(source.map(p => ({ width: p.width, height: p.height, lines: linesOf(p) })));
    const all = pages.flatMap(p => p.lines);
    if (!all.length) return [];
    const body = median(all.flatMap(l => Array(Math.max(1, wordCount(l.text))).fill(l.h)));
    // Where nearly everything is bold, bold says nothing.
    const boldTells = all.filter(l => l.bold).length <= 0.6 * all.length;
    const out = [];
    let last = null;   // the line before, on this page or the one before it
    for (const p of pages) {
      const drops = p.lines.slice(1).map((l, i) => p.lines[i].y - l.y).filter(d => d > 0);
      const page = { width: p.width, right: Math.max(0.6 * p.width, ...pages.filter(q => q.width === p.width).flatMap(q => q.lines.map(l => l.right))), left: Math.min(...p.lines.map(l => l.x)), leading: Math.min(quarter(drops) || 14, 2.2 * body), body };
      for (const l of p.lines) {
        const para = out[out.length - 1];
        const line = { ...l, bold: boldTells && l.bold };
        if (last && continues(last, line, last.page === p ? page : { ...page, leading: Infinity })) {
          para.text = /\u00AD$/.test(para.text) ? para.text.slice(0, -1) + line.text : para.text + (/\p{L}-$/u.test(para.text) ? '' : ' ') + line.text;
          if (line.x < para.x - 0.8 * line.h) para.firstIn = true;   // only its first line is set in: not a list
        } else {
          const apart = last && last.page === p ? last.y - line.y > 1.25 * page.leading : false;
          out.push({ text: line.text, list: false, family: null, level: 0, bold: line.bold, size: line.h, x: line.x, centred: Math.abs((line.x + line.right) / 2 - p.width / 2) < 0.02 * p.width, gap: apart ? 1 : 0 });
        }
        last = { ...line, page: p, marked: MARKED.test(out[out.length - 1].text) };
      }
    }
    drawnBullets(out, body);
    out.forEach((p, i) => {
      const prev = out[i - 1], bullet = (q) => !!q && q.text.startsWith('• ');
      if (bullet(p) && bullet(prev) && (p.x > prev.x + body * 0.8 || (prev.level && p.x > prev.x - body * 0.8))) p.level = 1;   // a bullet set in under another
      p.heading = wordCount(p.text) <= 12 && !/[.?!,;]$/.test(p.text) && (p.bold || p.size > 1.15 * body);
    });
    return out.map(({ size, x, centred, firstIn, ...p }) => p);
  }

  // ── the file ─────────────────────────────────────────────────────────────────────────────────────
  let library = null;
  async function pdfjs() {
    try {
      library = library || await import('./vendor/pdfjs/pdf.min.mjs');
    } catch (err) {
      if (err instanceof SyntaxError) throw new Error('This computer is too old for Kairo to read PDFs on it. Save the file as Word or PowerPoint and import that.');
      throw new Error('Kairo’s PDF reader didn’t open. Restart Kairo and try again, or save the file as Word or PowerPoint and import that.');
    }
    library.GlobalWorkerOptions.workerSrc = new URL('vendor/pdfjs/pdf.worker.min.mjs', document.baseURI).href;
    return library;
  }
  async function open(buf) {
    const lib = await pdfjs();
    const task = lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, enableXfa: false, useSystemFonts: true, useWasm: false, stopAtErrors: false,
      wasmUrl: new URL('vendor/pdfjs/wasm/', document.baseURI).href, verbosity: 0 });
    try {
      return { lib, doc: await task.promise, close: () => task.destroy() };
    } catch (err) {
      await task.destroy().catch(() => {});   // already failing: the reason is what matters
      if (err && err.name === 'PasswordException') throw new Error('That PDF is locked with a password. Save a copy without one and import that.');
      if (err && err.name && err.name !== 'InvalidPDFException') throw new Error(`This computer couldn’t open that PDF (${err.message || err.name}). Save the file as Word or PowerPoint and import that.`);
      throw new Error('That PDF couldn’t be read. It may be damaged: open it, save a new copy and try again.');
    }
  }
  // One page's text, with where each piece sits and whether its font is bold.
  async function pageText(doc, n) {
    const page = await doc.getPage(n);
    const { width, height } = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    if (content.items.length) await page.getOperatorList();   // loads the page's fonts, whose names say which are bold
    const bold = {};
    for (const f of new Set(content.items.map(i => i.fontName).filter(Boolean))) {
      try { bold[f] = /bold|black|heavy/i.test(page.commonObjs.get(f)?.name || ''); } catch { bold[f] = false; }   // not loaded: told apart by size
    }
    const [x0, y0] = page.view;
    const items = content.items.filter(i => typeof i.str === 'string').map(i => ({ str: i.str, x: i.transform[4] - x0, y: i.transform[5] - y0, w: i.width, h: i.height || Math.hypot(i.transform[2], i.transform[3]), bold: bold[i.fontName] }));
    return { page, width, height, items };
  }
  async function picture(lib, page) {
    const view = page.getViewport({ scale: SLIDE_W / page.getViewport({ scale: 1 }).width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(view.width);
    canvas.height = Math.round(view.height);
    // 'print' draws straight through; the usual way waits for the window to refresh, and stops while it is hidden.
    await page.render({ intent: 'print', canvas, viewport: view, background: '#ffffff', annotationMode: lib.AnnotationMode.DISABLE }).promise;
    const src = canvas.toDataURL('image/jpeg', 0.88);
    const size = { w: canvas.width, h: canvas.height };
    canvas.width = canvas.height = 0;   // a page's picture is 8 MB of memory: given back now, not when the app gets to it
    return { src, size };
  }

  // The PDF as notes ({ paras }) or as slides ({ blocks }), by what its pages are. `notes`: the operator asked for its words.
  async function read(buf, { notes = false } = {}) {
    const { lib, doc, close } = await open(buf);
    try {
      const count = doc.numPages;
      if (count > MAX_PAGES) throw new Error(`That PDF has ${count} pages, and Kairo reads up to ${MAX_PAGES}. Save the pages you need as their own PDF.`);
      const texts = [];
      for (let n = 1; n <= count; n += 1) texts.push(await pageText(doc, n));
      const wordy = texts.some(t => t.items.some(i => i.str.trim()));
      const sideways = texts.filter(t => t.width > 1.05 * t.height).length > count / 2;
      if (notes && !wordy) throw new Error('That PDF is a scan: a picture of the words, so there is no text to read.');
      if (wordy && (notes || !sideways)) return { paras: paragraphsOf(texts) };
      const blocks = [];
      for (const t of texts) {
        const { src, size } = await picture(lib, t.page);
        const text = linesOf(t).map(l => l.text).join('\n');
        blocks.push({ label: `Page ${blocks.length + 1}`, text, canvasSize: size, layers: [{ id: 'pdf-page', type: 'image', name: 'Page', visible: true, src, fit: 'contain', opacity: 100, pos: { x: 0, y: 0, ...size } }] });
        t.page.cleanup();
      }
      return { blocks };
    } finally {
      await close();
    }
  }

  // The app's own rules don't let a page fetch a data: address.
  const blobOf = (src) => new Blob([Uint8Array.from(atob(src.slice(src.indexOf(',') + 1)), (c) => c.charCodeAt(0))], { type: 'image/jpeg' });
  // Each page's words with their places, down from the top (order_read.js); a page that is only a picture is handed to `readPicture`.
  const MAX_SCANNED = 6;
  async function pieces(buf, readPicture) {
    const { lib, doc, close } = await open(buf);
    try {
      const pages = [];
      for (let n = 1; n <= Math.min(doc.numPages, 20); n += 1) {
        const t = await pageText(doc, n);
        const items = t.items.filter(i => i.str.trim()).map(i => ({ text: i.str, x: i.x, y: t.height - i.y - i.h, w: i.w, h: i.h }));
        if (items.length) pages.push({ pieces: items });
        else if (pages.length < MAX_SCANNED) { const { src } = await picture(lib, t.page); pages.push(await readPicture(blobOf(src))); }
        t.page.cleanup();
      }
      return pages;
    } finally {
      await close();
    }
  }

  const api = { linesOf, paragraphsOf, read, pieces };
  if (typeof window !== 'undefined') window.KairoPdf = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
