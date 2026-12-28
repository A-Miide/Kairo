'use strict';

// ── Chunking ────────────────────────────────────────────────────────────
// A song stores its lyrics as labelled stanzas. `linesPerSlide` decides how
// those stanzas break down for the screen:
//   0 → one slide per stanza (whatever the author wrote)
//   n → n lines per slide, stanzas never bleeding into each other
// `breaks` holds line indices the operator forced onto a new slide; those win
// over the delimiter, and the delimiter then chunks each resulting segment.
// A line too long for one row takes a slide to itself, set on two rows (`longAlone`, on songs added since 22 Dec 2026 and anything
// imported or cut again since 26 Dec: it moves the slides after it, so a song already set up stays as it is). Two such lines on a
// two-line slide showed as four.
const LONG_LINE = 44;   // letters: above this a line on one row is too small to read at the back
const isLongLine = (line) => String(line).trim().length > LONG_LINE;
// The line on two rows, broken near its middle, at its own punctuation when that is close enough.
function onTwoRows(line) {
  const words = String(line).trim().split(/\s+/), total = words.join(' ').length;
  let best = null, at = 0;
  for (let i = 1; i < words.length; i++) {
    at += words[i - 1].length + (i > 1 ? 1 : 0);
    const off = Math.abs(at - total / 2) / total - (/[.,;:!?)]$/.test(words[i - 1]) ? 0.15 : 0);
    if (!best || off < best.off) best = { off, i };
  }
  return best ? `${words.slice(0, best.i).join(' ')}\n${words.slice(best.i).join(' ')}` : String(line);
}

function chunkStanza(lines, n, breaks, longAlone) {
  const clean = lines.filter(l => l !== undefined && l !== null);
  const brk = new Set(breaks || []);

  const segments = [];
  let cur = [];
  clean.forEach((line, i) => {
    if (brk.has(i) && cur.length) { segments.push(cur); cur = []; }
    cur.push(line);
  });
  if (cur.length) segments.push(cur);

  if (!n || n < 1) return segments;
  const out = [];
  segments.forEach(seg => {
    let part = [], rows = 0;
    for (const line of seg) {
      const need = longAlone && n > 1 && isLongLine(line) ? 2 : 1;
      if (part.length && rows + need > n) { out.push(part); part = []; rows = 0; }
      part.push(line);
      rows += need;
    }
    if (part.length) out.push(part);
  });
  return out;
}

// Editing a song's slides by hand makes them its slides, as a deck's are: where each starts is written down, and Lines per slide
// no longer cuts the words again (owner, 23 Dec 2026: "songs should be edited as slides, no difference"). Each part keeps its
// name. A number typed in Lines per slide cuts the song afresh.
function keepSongSlides(item) {
  if (item.type !== 'song' || item.linesPerSlide === 0) return;
  const n = linesPerSlideValue(item);
  (item.blocks || []).forEach((b) => {
    let at = 0;
    b.breaks = chunkStanza(b.lines || [], n, b.breaks, item.longAlone).map(part => (at += part.length)).slice(0, -1);
  });
  item.linesPerSlide = 0;
}

// A deck's full-edit changes live on each slide (block.style), not in a list by position: item.slideStyles[i] read
// slide i's, so duplicating, pasting, deleting or moving slides gave each slide after it its neighbour's changes (church
// PC, 25 Nov 2026: a duplicated slide showed other words in the full editor than in quick edit). For a deck,
// item.slideStyles is a view onto its slides, so everything that reads or writes it (the full editor, undo, sending)
// stays as it is; saved decks are moved over once.
function bindDeckSlideStyles(item) {
  if (!item || item.type !== 'slides' || !Array.isArray(item.blocks)) return;
  const own = Object.getOwnPropertyDescriptor(item, 'slideStyles');
  if (own && own.get) return;
  const stored = own && own.value && typeof own.value === 'object' ? own.value : null;
  if (stored) for (const [k, v] of Object.entries(stored)) { const b = item.blocks[Number(k)]; if (b && v) b.style = v; }
  delete item.slideStyles;
  const blocks = () => item.blocks || [];
  const index = (k) => (typeof k === 'string' && /^\d+$/.test(k) ? Number(k) : -1);
  const view = new Proxy({}, {
    get: (_, k) => { const i = index(k); return i >= 0 ? blocks()[i]?.style : undefined; },
    set: (_, k, v) => { const i = index(k); if (i >= 0 && blocks()[i]) blocks()[i].style = v; return true; },
    deleteProperty: (_, k) => { const i = index(k); if (i >= 0 && blocks()[i]) delete blocks()[i].style; return true; },
    has: (_, k) => { const i = index(k); return i >= 0 && !!blocks()[i]?.style; },
    ownKeys: () => blocks().map((b, i) => (b && b.style ? String(i) : null)).filter(Boolean),
    getOwnPropertyDescriptor: (_, k) => { const i = index(k); const v = i >= 0 ? blocks()[i]?.style : undefined; return v ? { value: v, enumerable: true, configurable: true, writable: true } : undefined; },
  });
  Object.defineProperty(item, 'slideStyles', {
    enumerable: false, configurable: true,
    get: () => view,
    // A whole set written at once (undo, a theme switch): each slide gets its own, the others none.
    set: (all) => { blocks().forEach((b, i) => { const v = all && all[i]; if (v) b.style = v; else delete b.style; }); },
  });
}

// The English of each line of a song's blocks, [[line, ...], ...], when the translations file holds the song and the church has
// not turned English off for it; else null. A line edited since it was added has no English: it is matched by its words.
function songEnglish(item) {
  const ST = window.KairoSongTranslations;
  if (!ST || item.showEnglish === false) return null;
  const store = ST.store(), id = ST.transIdOf(item);
  if (!store || !id) return null;
  // slidesFor runs on every repaint: the work is kept until the song's words or the file change.
  const sig = `${id}\u0001${(item.blocks || []).map((b) => (b.lines || []).join('\n')).join('\u0002')}`;
  const hit = englishCache.get(item);
  if (hit && hit.store === store && hit.sig === sig) return hit.value;
  const blocks = (item.blocks || []).map((b) => ST.englishFor(store, id, b.lines || []));
  const value = blocks.some(Boolean) ? { blocks } : null;
  englishCache.set(item, { store, sig, value });
  return value;
}
const englishCache = new WeakMap();
// What a slide shows on screen: for a song with English, each line followed by its English (marked, so a look can set it smaller).
function shownText(slide) {
  return slide && slide.sub && window.KairoSongTranslations ? window.KairoSongTranslations.interleave(slide.lines, slide.sub) : (slide && (slide.rows || slide.text)) || '';
}

// A slide's short version (block.short): its own few words for a screen that shows slides in its own layout. It travels with the slide's
// changes, so the outputs, the previews and the checks read it in one place (screens_logic.js wordsOnly).
function shortOf(item, i) {
  const short = item && item.type === 'slides' ? String(item.blocks?.[i]?.short || '').trim() : '';
  return short ? { __short: short } : null;
}
// A picture slide with a short version is sent as layers, so each screen can choose between the two; in the app it stays a picture.
function pictureWithShort(item, i) {
  const { image } = item.blocks?.[i] || {}, drawn = { image };
  if (!shortOf(item, i) || !window.KairoServiceLogic.pictureSlideLayers(drawn, item.fit, DESIGN_W, DESIGN_H)) return null;
  return { layers: drawn.layers, canvasSize: drawn.canvasSize };
}

function slidesFor(item) {
  if (!item) return [];
  bindDeckSlideStyles(item);
  switch (item.type) {
    case 'song': {
      const n = item.linesPerSlide == null ? DEFAULT_LINES_PER_SLIDE : item.linesPerSlide;
      const out = [];
      (item.blocks || []).forEach((b, bi) => {
        const parts = chunkStanza(b.lines || [], n, b.breaks, item.longAlone);
        let cursor = 0;
        parts.forEach((lines, i) => {
          const start = cursor;
          cursor += lines.length;
          if (!lines.length || (!b.open && lines.every(l => !String(l).trim()))) return;
          // b.label is empty for a Custom-lines import's single flattened
          // block (see confirmAddConfirm) — that block never had a real
          // section name, just the deck's own title, which repeated on
          // every single chunked slide was pure noise (owner: "title in
          // all slide is not required, slide numbers are more important" —
          // applies here too, not just the 'slides' case above, since a
          // song saved to the library from that same flow keeps carrying
          // this same blank label). Also catches decks saved to the
          // library BEFORE this fix, whose block label is still the
          // deck's own title verbatim — same noise, just pre-existing
          // data rather than a fresh blank string. Either way, fall back
          // to a bare slide number instead of prefixing " · N" with
          // something that isn't a real section name. A real song's
          // genuine stanza label (e.g. "Verse 1") is untouched.
          const hasRealLabel = b.label && b.label.trim().toLowerCase() !== String(item.title || '').trim().toLowerCase();
          const english = songEnglish(item);
          out.push({
            label: parts.length > 1 ? (hasRealLabel ? `${b.label} · ${i + 1}` : `${i + 1}`) : (hasRealLabel ? b.label : ''),
            // No title under the words: the church knows which song it is singing.
            lines, text: lines.join('\n'), reference: '',
            ...(item.longAlone && (n > 1 || (n === 0 && lines.length === 1)) && lines.some(isLongLine) ? { rows: lines.map((l) => (isLongLine(l) ? onTwoRows(l) : l)).join('\n') } : {}),
            // English under each line, for a song of the translations file (docs/SONG_TRANSLATIONS.md); '' where a line has none.
            ...(english ? { sub: english.blocks[bi] ? lines.map((_, k) => english.blocks[bi][start + k] || '') : null } : {}),
            blockIndex: bi, lineStart: start, lineEnd: start + lines.length,
            themeId: (item.slideThemes && item.slideThemes[out.length]) || null,
          });
        });
      });
      return out;
    }
    case 'slides':
      // No per-slide reference caption here, unlike scripture/song — an
      // imported deck's file title repeated under every single slide (e.g.
      // "FINANCIAL FORTUNE IS MY HERITAGE" under all 181 slides) is just
      // noise, not information; each slide already carries its own text.
      // A block carrying `.image` instead of `.text` is a pure-image cue
      // from a ProPresenter import (see slide_import.js) — rendered the
      // same shape as an 'image'-type item's own single slide so every
      // existing image-slide code path (flowRow, slideCard, fit mode)
      // handles it with no further branching.
      //
      // A block carrying `.layers` is a REAL ProPresenter scene (position/
      // font/color/images, preserved as-authored rather than re-themed —
      // see slide_import.js's decodeCueSceneLayers). Unlike Timer's own
      // isScene slides (which look up item.scenes[sceneIndex].layers by
      // index), this item type carries its layers directly on the slide
      // object — a 'slides' item's blocks are already 1:1 with its
      // slides, with no separate scenes array to index into.
      // Until a theme is chosen for it (Change Theme on the slide or the whole deck): then it is the
      // slide's words in that theme, like any other slide (owner, 2026-10-18: changing an imported
      // slide's theme did nothing). Its imported layers stay on the block, so choosing "Same as the
      // deck" / "Output default" brings the imported design back.
      // Its boxes converted to Kairo's own (pp_boxes.js), a theme restyles the slide instead: the theme's background
      // and text style, every box kept in its place with its words (church PC, 25 Nov 2026: choosing a theme merged
      // "PRAYER 4", the prayer and "Ezk. 37:12" into one centred box).
      return (item.blocks || []).map((b, i) => b.layers && b.pictureLayers
        ? { label: b.label || `Slide ${i + 1}`, isScene: true, blockIndex: i, layers: b.layers, canvasSize: b.canvasSize, text: '', reference: '' }
        : isThemedScene(item, b)
        ? { label: b.label || `Slide ${i + 1}`, isScene: true, blockIndex: i, layers: themedSceneOf(item, b), canvasSize: b.canvasSize, text: b.text || '', reference: '', themeId: b.themeId || null }
        : b.layers && !(b.themeId || item.themeId)
        ? { label: b.label || `Slide ${i + 1}`, isScene: true, blockIndex: i, layers: b.layers, canvasSize: b.canvasSize, text: b.text || '', reference: '' }
        : b.image
        ? { label: b.label || `Slide ${i + 1}`, image: b.image, text: '', reference: '', themeId: b.themeId || null }
        : {
            label: b.label || `Slide ${i + 1}`,
            lines: (b.text || '').split('\n'),
            // A call-and-response deck's title is its header (the theme's reference line).
            text: b.text || '', reference: b.ref || ((item.titleHeader || String(b.themeId || item.themeId || '').startsWith('dox-')) ? (item.title || '') : ''), themeId: b.themeId || null,
            // A verse of a scripture passage keeps its place in the Bible, so it goes out as that verse.
            ...(b.book && Number(b.chapter) > 0 ? { book: b.book, chapter: b.chapter, verse: b.verse || null } : {}),
          });
    case 'image':
      return [{ label: item.title, image: item.src, text: '', reference: item.title }];
    case 'scripture':
      return [{ label: item.ref, lines: [item.text || item.ref], text: item.text || '', reference: item.ref,
                book: item.book || null, chapter: item.chapter || null, verse: item.verse || null }];
    // A segment (the server's Segments (kairo-server library.rs)) is a real item for editing purposes
    // ("a slide with a timer component"). Scenes (segment.scenes — a
    // storyboard, played in order across the live countdown, each with
    // its own explicit duration and complete layer set) show up here as
    // real slides, exactly like a Song/Slides deck's own multiple
    // slides — same thumbnail panel, same click-to-select, same
    // Duplicate/Copy/Paste right-click menu, rather than a separate
    // bespoke list. A plain segment with no scenes still gets the one
    // placeholder slide it always had.
    case 'timer':
      if (item.scenes && item.scenes.length) {
        return item.scenes.map((sc, i) => ({
          label: sc.name || `Slide ${i + 1}`, text: '', reference: '', timerText: '',
          isScene: true, sceneIndex: i, durationSec: sc.durationSec,
        }));
      }
      return [{ label: item.name || item.title || 'Timer', text: '', reference: '', timerText: '' }];
    default:
      return [];
  }
}

// The live slide, and a song's per-slide themes and designs, are kept by the slide's place in the list, so a change that adds,
// takes out, cuts or moves slides goes through here: they move along with their slides. A slide cut in two leaves its look on both
// halves, and stays live as the first. The live slide taken out leaves the mark at its place, on the one that follows it.
let movingDesigns = false;
// The same words in the same order cut in other places (another number of lines a slide): for each new slide the old one its
// first word was on, and in `start` the new slide each old one now begins on. Null for any other change.
function sameWordsCutAnew(was, now) {
  const words = (list) => list.map(s => String(s.text || '').split(/\s+/).filter(Boolean));
  const a = words(was), b = words(now);
  if (a.flat().join(' ') !== b.flat().join(' ')) return null;
  // Where each slide begins in the words; one without words (a picture) counts as one of its own.
  const find = (list, others) => {
    const spans = (l) => { let at = 0; return l.map(w => { const s = { at, end: at + w.length, none: !w.length }; at = s.end; return s; }); };
    const to = spans(others);
    return spans(list).map(s => to.findIndex(o => (s.none ? o.none && o.at === s.at : o.at <= s.at && s.at < o.end)));
  };
  return Object.assign(find(b, a), { start: find(a, b) });
}
const sameSlide = (a, b) => a.text === b.text && a.image === b.image && a.label === b.label && a.layers?.length === b.layers?.length;
function keepingSlideDesigns(item, change) {
  const kept = ['slideThemes', 'slideStyles'].filter(k => item.type === 'song' && Object.keys(item[k] || {}).length);
  const live = liveSlideOf(item);
  if (movingDesigns || (!kept.length && live < 0)) return change();
  // A deck's slides are its blocks, as they were before the change; a song's are cut from them afresh each time.
  const slides = () => (item.type === 'slides' ? item.blocks.map(b => ({ ...b })) : slidesFor(item).map(s => ({ text: s.text })));
  const was = slides(), block = item.type === 'slides' ? item.blocks[live] : null;
  let answer;
  movingDesigns = true;
  try { answer = change(); } finally { movingDesigns = false; }
  const now = slides(), least = Math.min(was.length, now.length);
  let top = 0, end = 0;
  while (top < least && sameSlide(was[top], now[top])) top++;
  while (end < least - top && sameSlide(was[was.length - 1 - end], now[now.length - 1 - end])) end++;
  const recut = sameWordsCutAnew(was, now);
  const from = (i) => {
    if (i < top) return i;
    if (i >= now.length - end) return i - now.length + was.length;
    if (recut) return recut[i];
    return was.length - end - top === 1 ? top : (i < was.length - end ? i : -1);
  };
  for (const k of kept) {
    const old = item[k];
    item[k] = {};
    now.forEach((_, i) => { const d = old[from(i)]; if (d) item[k][i] = typeof d === 'object' ? JSON.parse(JSON.stringify(d)) : d; });
  }
  if (live >= 0 && was[live]) {
    const own = block ? item.blocks.indexOf(block) : -1, same = own < 0 && recut ? recut.start[live] : own, changed = now.length - end - top;
    // Joined to the slide before, its words are on that one.
    const joined = live >= top && live < was.length - end && changed > 0 ? top + Math.min(live - top, changed - 1) : -1;
    const at = same >= 0 ? same : now.findIndex((_, i) => from(i) === live);
    moveLiveTo(item, at >= 0 ? at : joined);
  }
  return answer;
}

const hasAddedPicture = (style) => (style?.__customLayers || []).some(l => l.type === 'image');
// A deck whose slides carry a design, theme or picture of their own: cut into shorter slides it stays a deck, each piece
// looking as its slide did. As a song it kept the words alone, and the deck changed its look (church PC, 20 Dec 2026).
function hasDesignedSlides(item) {
  return (item.blocks || []).some(b => b.layers || b.image || b.themeId || b.style);
}

// The delimiter's display value for whichever type the item currently is ('slides': 0, one block per slide, unless its
// designed slides were cut).
function linesPerSlideValue(item) {
  if (item.type === 'slides') return item.linesPerSlide || 0;
  return item.linesPerSlide == null ? DEFAULT_LINES_PER_SLIDE : item.linesPerSlide;
}

// Cuts each designed slide into slides of at most n lines (0: each whole again). The pieces of one slide share a `cut` id,
// which puts them back together, with any words edited since.
function cutDesignedSlides(blocks, n) {
  const whole = [];
  for (const b of blocks) {
    const last = whole[whole.length - 1];
    if (b.cut && last && last.cut === b.cut) last.lines.push(...String(b.text || '').split('\n'));
    else whole.push({ b, cut: b.cut, lines: String(b.text || '').split('\n') });
  }
  const worded = (b, lines) => {
    const { cut: _cut, ...rest } = b, text = lines.join('\n');
    if (text === String(b.text || '')) return rest;
    if (b.gen && window.KairoSermonSlides) return window.KairoSermonSlides.withText(rest, text);
    return sceneBlockWithText({ ...rest, text });
  };
  return whole.flatMap(({ b, lines }) => {
    const full = lines.filter(l => l.trim());
    const parts = chunkStanza(full, n, null, true);
    if (!n || parts.length < 2) return [worded(b, lines)];
    const cut = uid('cut'), out = [];
    for (const part of parts) {
      const piece = JSON.parse(JSON.stringify(worded(b, part)));
      if (out.length && /^slide\s+\d+$/i.test(piece.label || '')) piece.label = '';
      out.push({ ...piece, cut });
    }
    return out;
  });
}

// Re-chunks (n > 0) or un-chunks (n === 0) an item's slides. A deck of plain words becomes a song and back, the same way
// confirmAddConfirm does at import time; a deck of designed slides stays one (cutDesignedSlides).
function setLinesPerSlide(item, n) {
  keepingSlideDesigns(item, () => cutToLines(item, n));
}
function cutToLines(item, n) {
  n = Math.max(0, Math.floor(Number(n)) || 0);
  if (item.type === 'slides' && (item.linesPerSlide || hasDesignedSlides(item))) {
    item.blocks = cutDesignedSlides(item.blocks || [], n);
    if (n) item.linesPerSlide = n; else delete item.linesPerSlide;
    return;
  }
  if (item.type === 'song' && item.linesPerSlide === 0) {
    if (!n) return;   // its slides are as they were made by hand
    item.blocks.forEach(b => { delete b.breaks; });
  }
  if (n === 0) {
    if (item.type === 'song') {
      item.blocks = (item.blocks || []).map(b => ({ label: b.label, text: (b.lines || []).join('\n'), ...(b.short && { short: b.short }) }));
      item.type = 'slides';
    }
    delete item.linesPerSlide;
    delete item.longAlone;
    return;
  }
  if (item.type === 'slides') {
    item.blocks = (item.blocks || []).map(b => ({ label: b.label, lines: (b.text || '').split('\n'), ...(b.short && { short: b.short }) }));
    item.type = 'song';
  }
  item.linesPerSlide = n;
  item.longAlone = true;   // cut afresh, so by rows on the screen
}

// A theme that lights one line of the song at a time (lyric_layout.js, Flow). `id` null: the output's own theme.
function oneLineTheme(id) {
  const look = id ? looks.find(l => l.id === id) : (typeof primaryOutputLook === 'function' ? primaryOutputLook() : null);
  return look?.textAnimation === 'flow';
}
// Cuts a song (or a deck of plain words) to one line per slide for such a theme, and back to the slides it had for any other. How it was cut
// is kept on it (`linesBefore`); a cut made by hand since then stays. Returns { was, now }, its slide counts, when a theme cut it.
function linesForTheme(item, id) {
  const plainDeck = item.type === 'slides' && !item.sermon && !item.titleHeader && (item.blocks || []).length > 0
    && item.blocks.every(b => typeof b.text === 'string' && Object.keys(b).every(k => ['label', 'text', 'short'].includes(k)));
  const lines = linesPerSlideValue(item), before = item.linesBefore;
  const counts = () => (item.blocks || []).map(b => (b.lines || []).length);
  if (oneLineTheme(id)) {
    if (lines === 1 || !(item.type === 'song' || plainDeck)) return null;
    const was = slidesFor(item).length;
    const kept = { type: item.type, lines, longAlone: !!item.longAlone, breaks: item.blocks.map(b => b.breaks || null) };
    setLinesPerSlide(item, 1);
    item.linesBefore = { ...kept, counts: counts() };
    return { was, now: slidesFor(item).length };
  }
  delete item.linesBefore;
  if (!before || lines !== 1 || item.type !== 'song') return null;
  if (before.type === 'slides') { setLinesPerSlide(item, 0); return null; }
  keepingSlideDesigns(item, () => {
    const same = String(counts()) === String(before.counts);   // slide breaks belong to the words they were put in
    item.linesPerSlide = same || before.lines ? before.lines : DEFAULT_LINES_PER_SLIDE;
    if (!before.longAlone) delete item.longAlone;
    if (same) item.blocks.forEach((b, i) => { if (before.breaks[i]) b.breaks = before.breaks[i]; else delete b.breaks; });
  });
  return null;
}

// Theme this section renders with, if the operator overrode the output default.
// Falls back to the REAL configured primary-output default theme
// (app.js's primaryOutputLook, backed by Settings' per-output theme map) —
// not just "whichever theme happens to be first in the array", which
// previously made an item left on "Output default" silently preview (and
// need-translation-check) as an arbitrary, unrelated theme whenever the
// operator had reordered/deleted themes such that a different one ended
// up at index 0.
// A timer segment nobody has designed yet: the plain countdown on one of three
// Night gradients (gradients.js), taken in turn down the
// list, so the Timer cards differ and still read as one set (owner, 2026-10-01: the mesh pictures
// "lack the visual balance, and it's very stimulating to the eye"; before
// them the stage-lights picture on every card was "hideous"). A real
// gradient fill, not a picture, so the canvas opens on Gradient and its
// colours can be changed ("it should be gradient"). Only while the countdown
// theme still has its stock picture — a canvas someone has changed is theirs.
// Seven tone gradients (gradients.js `tone-*`), hues spread round the wheel and alternating warm and cool, taken
// in turn down the list so neighbours never match and up to seven segments never repeat a colour (owner,
// 2026-10-19: bright gradients "have no harmony"; the Night set "ran out of colors" and looked the same).
// Drawn without a glow: a radial spot read as a smudge on a small card.
const SEGMENT_GRADIENT_POOL = ['tone-crimson', 'tone-teal', 'tone-purple', 'tone-green', 'tone-magenta', 'tone-blue', 'tone-indigo'];
function segmentDefaultLook(item, base) {
  const canvas = (base?.layers || []).find(l => l.role === 'backdrop') || (base?.layers || []).find(l => l.type === 'background' && !l.pos);
  // Stock: the old stage-lights picture, or the brand gradient the countdown theme opens on now (its guard
  // only knew the picture, so every card came out the same orange-red; owner, 2026-10-19: "so orange").
  const brand = (window.KairoGradients || []).find(x => x.id === 'kairo');
  const stops = (c) => JSON.stringify((c.gradientStops || []).map(st => [st.pos, st.color]));
  const stock = !!canvas && (canvas.fill === 'image'
    ? /backgrounds\/stage\.jpg$/.test(canvas.src || '')
    : canvas.fill === 'gradient' && !!brand && canvas.angle === brand.angle && stops(canvas) === JSON.stringify(brand.stops.map(st => [st.pos, st.color])));
  if (!stock) return base;
  const name = String(item.name || item.title || '').trim().toLowerCase();
  // Its place in the Timer list (not the raw order number, which can skip), so the colours really do run in turn.
  // Only cards on this default count: one with a theme or scenes of its own does not use up a colour.
  let n = (typeof segmentList !== 'undefined' ? segmentList : []).filter(x => !x.themeId && !(x.scenes && x.scenes.length)).sort((a, b) => a.order - b.order).findIndex(x => x.id === item.id);
  if (n < 0) n = Number(item.order);
  if (!Number.isFinite(n)) {
    n = 0;
    for (const ch of String(item.id || name)) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  }
  const id = SEGMENT_GRADIENT_POOL[((n % SEGMENT_GRADIENT_POOL.length) + SEGMENT_GRADIENT_POOL.length) % SEGMENT_GRADIENT_POOL.length];
  const p = (window.KairoGradients || []).find(x => x.id === id);
  if (!p) return base;
  const { src, ...rest } = canvas;
  const fill = {
    ...rest, fill: 'gradient', angle: p.angle,
    color: p.stops[0].color, color2: p.stops[p.stops.length - 1].color,
    gradientStops: p.stops.map(st => ({ ...st })),
  };
  return { ...base, layers: base.layers.map(l => (l === canvas ? fill : l)) };
}

// ── Theme versions (safety, with a way forward) ──────
// Editing a theme never changes a deck that already uses it: the first
// time a theme changes, every deck using it keeps the version it had
// (item.themePins[themeId] = that version's hash; the version itself is
// stored once, in THEME_VERSIONS_KEY, however many decks share it). New
// decks, imports and a deliberate theme pick use the theme as it is now,
// and "Update to the current theme" brings a deck forward. Outputs and
// verses always follow the theme live.
const THEME_VERSIONS_KEY = 'kairo-theme-versions-v1';
let themeVersions = {};
try { themeVersions = JSON.parse(localStorage.getItem(THEME_VERSIONS_KEY) || '{}') || {}; } catch { themeVersions = {}; }
const parsedThemeVersions = new Map();
const allItems = () => playlists.flatMap(p => p.items || []);
function themeIdsOf(item) {
  const ids = new Set();
  if (!item) return ids;
  if (item.themeId) ids.add(item.themeId);
  (item.blocks || []).forEach(b => { if (b && b.themeId) ids.add(b.themeId); });
  Object.values(item.slideThemes || {}).forEach(id => { if (id) ids.add(id); });
  return ids;
}
// The look this item shows for theme `id`: the version it's pinned to, or
// the theme as it is now.
// An imported slide in a theme: the theme's own non-text layers (its background, shapes, pictures) under the slide's
// boxes; each box keeps its place, size, words and alignment and takes the theme's text style (from its slide-words
// box). The slide's own full-screen background gives way to the theme's.
const isSlideBackdrop = (l, b) => {
  const W = (b.canvasSize && b.canvasSize.w) || 1920, H = (b.canvasSize && b.canvasSize.h) || 1080;
  return l.type === 'background' || (l.type === 'pp' && l.pos && l.pos.w >= W * 0.95 && l.pos.h >= H * 0.95 && !String(window.KairoPP?.plainText?.(l) || '').trim());
};
// What a new slide at `index` stands on in an imported deck with no theme of its own, where each slide carries its
// design: the background of the slide before it (else after it). Null: the deck's theme does that.
function deckBackdropAt(item, index) {
  if (item.themeId) return null;
  const near = item.blocks[index - 1] || item.blocks[index];
  if (!near || !near.layers || near.pictureLayers || near.themeId) return null;
  const layers = near.layers.filter(l => isSlideBackdrop(l, near));
  return layers.length ? JSON.parse(JSON.stringify({ layers, canvasSize: near.canvasSize })) : null;
}
function themedSceneLayers(b, look) {
  const theme = (look && look.layers) || [];
  const style = theme.find(l => l.type === 'text' && l.binding === 'verse') || theme.find(l => l.type === 'text');
  const restyle = (l) => (l.type !== 'text' || !style ? l : {
    ...l,
    font: { ...l.font, family: style.font.family, ps: null, weight: style.font.weight, italic: style.font.italic },
    color: style.color, colorFill: style.colorFill, color2: style.color2, gradientStops: style.gradientStops, angle: style.angle,
    shadow: style.shadow, outline: style.outline,
  });
  return [...theme.filter(l => l.type !== 'text' && l.type !== 'pp'), ...b.layers.filter(l => !isSlideBackdrop(l, b)).map(restyle)];
}

// A slide that carries its own boxes and shows them in a theme chosen for it or its deck.
function isThemedScene(item, b) {
  return !!(item && item.type === 'slides' && b && b.layers && !b.pictureLayers && (b.themeId || item.themeId)
    && (window.KairoPPBoxes?.mainBox(b.layers) || b.layers.some(l => l.type === 'image')));
}
// What a designed slide shows: its own boxes, the slide in its theme, or what it was made into in the full editor while in that theme (`themed`).
function themedSceneOf(item, b) {
  if (!isThemedScene(item, b)) return b.layers;
  const id = b.themeId || item.themeId;
  return b.themed && b.themed.id === id ? b.themed.layers : themedSceneLayers(b, themeLookFor(item, id));
}
// Saved from the full editor. What was made of it is kept for that theme; the slide's own boxes take their new words and
// places (and boxes added or deleted), so another theme, or the imported design again, has them too.
function saveThemedScene(item, b, next) {
  if (JSON.stringify(next) === JSON.stringify(themedSceneOf(item, b))) return;
  const own = new Map(b.layers.filter(l => !isSlideBackdrop(l, b)).map(l => [l.id, l]));
  const ofTheme = new Set(themedSceneLayers(b, themeLookFor(item, b.themeId || item.themeId)).map(l => l.id).filter(id => !own.has(id)));
  const boxes = next.filter(l => !ofTheme.has(l.id)).map(l => {
    const was = own.get(l.id);
    return was ? { ...was, pos: l.pos, visible: l.visible, ...(l.type === 'text' ? { customText: l.customText } : {}) } : l;
  });
  b.themed = { id: b.themeId || item.themeId, layers: next };
  window.KairoPPBoxes.applyEditedLayers(b, JSON.parse(JSON.stringify([...b.layers.filter(l => isSlideBackdrop(l, b)), ...boxes])));
}

function themeLookFor(item, id) {
  if (!id) return null;
  const list = (typeof looks !== 'undefined' && Array.isArray(looks)) ? looks : [];
  const live = list.find(l => l.id === id) || null;
  const pin = item && item.themePins && item.themePins[id];
  if (pin && themeVersions[pin]) {
    let v = parsedThemeVersions.get(pin);
    if (!v) { try { v = JSON.parse(themeVersions[pin]); } catch { v = null; } if (v) parsedThemeVersions.set(pin, v); }
    if (v) return { ...v, id, name: live ? live.name : (v.name || 'Theme') };
  }
  return live;
}
function saveThemeVersions() {
  const used = new Set();
  allItems().forEach(it => Object.values(it.themePins || {}).forEach(h => used.add(h)));
  Object.keys(themeVersions).forEach(h => { if (!used.has(h)) { delete themeVersions[h]; parsedThemeVersions.delete(h); } });
  try { localStorage.setItem(THEME_VERSIONS_KEY, JSON.stringify(themeVersions)); return true; }
  catch (err) { console.warn('[KAIRO] theme versions not saved (storage full?):', err.message); return false; }
}
// Theme Studio, just before it saves a changed theme: decks using it keep
// the version they had. Returns how many decks that was.
function keepThemeVersion(id, hash, json) {
  const decks = allItems().filter(it => themeIdsOf(it).has(id) && !(it.themePins && it.themePins[id]));
  if (!decks.length) return 0;
  themeVersions[hash] = json;
  decks.forEach(it => { (it.themePins || (it.themePins = {}))[id] = hash; });
  if (!saveThemeVersions()) {
    // No room to keep the old version: the decks follow the theme, as before.
    decks.forEach(it => { delete it.themePins[id]; if (!Object.keys(it.themePins).length) delete it.themePins; });
    return 0;
  }
  saveAll();
  try { renderSidebar(); } catch (err) { debugLog('render-failed', { where: 'sidebar', msg: String((err && err.message) || err).slice(0, 200) }); }
  return decks.length;
}
const onOlderTheme = (item) => !!(item && item.themePins && Object.keys(item.themePins).length);
// A theme's reach, for Theme Studio: decks using it, and those still on an
// earlier version.
function themeUsage(id) {
  const using = allItems().filter(it => themeIdsOf(it).has(id));
  return { decks: using.length, older: using.filter(it => it.themePins && it.themePins[id]).length };
}
// Brings decks forward to the current theme: one deck (all its themes),
// or every deck pinned to theme `id`.
function updateToCurrentTheme(item, id) {
  const targets = item ? [item] : allItems().filter(it => it.themePins && it.themePins[id]);
  targets.forEach(it => {
    if (!it.themePins) return;
    if (item && !id) delete it.themePins; else { delete it.themePins[id]; if (!Object.keys(it.themePins).length) delete it.themePins; }
  });
  saveThemeVersions();
  saveService();
  try { renderSidebar(); renderStack(); } catch (err) { debugLog('render-failed', { where: 'sidebar-stack', msg: String((err && err.message) || err).slice(0, 200) }); }
  if (liveSlideKey && targets.some(it => liveSlideKey.split(':')[0] === it.id)) resendLiveForThemeEdit(null);
}

// A theme on a whole deck (or a song, or a passage) restyles its slides: the background, colors and fonts, and the slide's words in the theme's
// words box. Text typed into the theme itself ("WELCOME") belongs to a slide the theme was chosen for on its own, as in
// ProPresenter where a theme's title slide is a template (owner, 26 Nov 2026). A copy without those boxes is what a deck
// paints; a slide with a theme of its own paints the whole design.
const deckLookCache = new WeakMap();
function deckLevelLook(look, item) {
  if (!look || !item || !['slides', 'song', 'scripture'].includes(item.type) || !Array.isArray(look.layers)) return look;
  const fixed = (l) => l.type === 'text' && l.binding === 'custom' && !l.decor && String(l.customText || '').trim() && !/\{\w+\}/.test(l.customText);
  if (!look.layers.some(fixed)) return look;
  let own = deckLookCache.get(look);
  if (!own) { own = { ...look, layers: look.layers.filter(l => !fixed(l)) }; deckLookCache.set(look, own); }
  return own;
}
function themeForItem(item) {
  const list = (typeof looks !== 'undefined' && Array.isArray(looks)) ? looks : [];
  if (!list.length) return null;
  const explicit = item.themeId ? deckLevelLook(themeLookFor(item, item.themeId), item) : null;
  if (explicit) return explicit;
  // Mirrors resolveItemBaseLook's timer branch in app.js — a segment
  // nobody's assigned a theme to yet must still resolve to something with
  // an actual 'timer'-bound layer, not whichever verse/reference theme
  // the output happens to be running, or the countdown silently never
  // shows up on the real output even though Edit previewed it correctly.
  if (item.type === 'timer') {
    const timerDefault = list.find(l => l.id === 'timer-big');
    // A timer with no design of its own is the plain one: its time on black (not a gradient, and not a colour per card).
    if (timerDefault) {
      const plain = JSON.parse(JSON.stringify(timerDefault));
      plain.layers = (plain.layers || []).map(l => (l.type === 'background' && (l.role === 'backdrop' || !l.pos))
        ? { ...l, fill: 'solid', src: undefined, gradientStops: undefined, color: '#000000', color2: '#000000', opacity: 100 } : l);
      return plain;
    }
  }
  if (typeof primaryOutputLook === 'function') {
    const primary = primaryOutputLook();
    if (primary) return primary;
  }
  return list[0];
}
// Where a slide's own theme lives: on the slide's block in a Slides deck (it
// moves with the slide), by slide position for a song.
const hasSlideThemes = (item) => item.type === 'slides' || item.type === 'song';
function slideThemeIdOf(item, i) {
  if (item.type === 'slides') return (item.blocks && item.blocks[i] && item.blocks[i].themeId) || null;
  return (item.slideThemes && item.slideThemes[i]) || null;
}
function setSlideThemeId(item, i, id) {
  if (item.type === 'slides') {
    const b = item.blocks && item.blocks[i];
    if (b) { if (id) b.themeId = id; else delete b.themeId; }
  } else {
    if (!item.slideThemes) item.slideThemes = {};
    if (id) item.slideThemes[i] = id; else delete item.slideThemes[i];
  }
}
// A slide of a Slides deck can carry its own theme (block.themeId); it wins
// over the deck's, which wins over the output's default.
// A plain item resized in the editor keeps its own canvas size in its slide style (__canvasSize, app_theme_studio.js).
function withOwnCanvas(look, item, index) {
  const own = item && item.slideStyles && item.slideStyles[index] && item.slideStyles[index].__canvasSize;
  return look && own && own.w > 0 && own.h > 0 ? { ...look, canvasSize: { w: own.w, h: own.h } } : look;
}
function slideThemeLook(slide, item) {
  if (!slide || !slide.themeId) return null;
  return themeLookFor(item, slide.themeId);
}
function itemLookOverride(item) {
  if (!item || !item.themeId) return null;
  return deckLevelLook(themeLookFor(item, item.themeId), item);
}

// ── Multi-Language translation ────────────────────────────────────────────
// Cache is keyed by language + a natural key (book/chapter/verse for
// scripture, the raw text otherwise) so re-sending or re-previewing the
// same content — or two different items that happen to share a verse —
// never re-fetches. Scripture resolves against a real bundled translation
// server-side; anything else goes through Claude. See kairo-server translate.rs.
const translationCache = new Map();

function themeNeedsTranslation(look) {
  return !!(look?.layers || []).some(l => l.type === 'text' && l.binding === 'verse_translated');
}

function translationCacheKey(lang, slide) {
  if (slide.book && slide.chapter && slide.verse) return `${lang}|${slide.book}|${slide.chapter}|${slide.verse}`;
  return `${lang}|${slide.text || ''}`;
}

// Returns the translation NOW if cached (else ''), and — if a fetch is
// needed — kicks it off in the background and calls `onReady(text)` once
// it resolves. Callers render immediately with whatever comes back and
// re-render on `onReady`, rather than blocking the current paint on a
// network round-trip.
function getTranslatedText(item, slide, onReady) {
  const lang = effectiveTranslateTo(item);
  if (!lang || !themeNeedsTranslation(themeForItem(item))) return '';
  const key = translationCacheKey(lang, slide);
  if (translationCache.has(key)) return translationCache.get(key);
  if (!slide.text && !(slide.book && slide.chapter && slide.verse)) return '';

  translationCache.set(key, ''); // placeholder so concurrent renders don't double-fetch
  fetchWithTimeout(`${SERVER}/api/translate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: slide.text || '', lang,
      book: slide.book, chapter: slide.chapter, verse: slide.verse,
    }),
  }).then(r => r.json()).then(d => {
    if (!d.ok) throw new Error(kairoErrorText(d, 'Translation failed'));
    translationCache.set(key, d.text || '');
    onReady?.(d.text || '');
  }).catch(() => {
    translationCache.delete(key); // let the next render retry rather than sticking on a transient failure
    // Silent — a translation miss just means that panel stays blank until
    // the next retry; it's not worth interrupting a live service over.
  });
  return '';
}
