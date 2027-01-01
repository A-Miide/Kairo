'use strict';

// Write a flow row's edited text back into whatever storage that slide
// actually came from — the same slide can be a whole block (slides items),
// a spliced line-range within a block (song items, via lineStart/lineEnd),
// or the item's own text field (scripture, always exactly one slide).
// An imported slide (ProPresenter layers) whose words were edited keeps its design: its main text box
// is pointed at the slide's own words (binding 'verse', drawn in that box's first style by
// pp_render.js), so the edit shows instead of the words baked in at import (owner, 2026-10-18).
function sceneBlockWithText(b) {
  if (!b || !Array.isArray(b.layers)) return b;
  // Converted to Kairo's own boxes (pp_boxes.js): the words go into the slide's main box.
  const own = window.KairoPPBoxes?.mainBox(b.layers);
  // Marked as the slide's words when they are no longer the longest text on it, or none: another box would be taken for it.
  const said = String(b.text || '').trim().length;
  const marks = own && (!said || b.layers.some(l => l.id !== own.id && l.type === 'text' && String(l.customText || '').trim().length >= said));
  const worded = (layers) => layers.map(l => (l.id === own.id ? { ...l, customText: String(b.text || ''), ...(marks && { main: true }) } : l));
  if (own) return { ...b, layers: worded(b.layers), ...(b.themed ? { themed: { ...b.themed, layers: worded(b.themed.layers) } } : {}) };
  if (b.layers.some(l => l.type === 'pp' && l.binding === 'verse')) return b;
  const plain = (l) => (l.text && Array.isArray(l.text.paragraphs) ? l.text.paragraphs.map(p => (p.runs || []).map(r => r.t || '').join('')).join('\n') : '');
  const boxes = b.layers.filter(l => l.type === 'pp' && l.binding !== 'reference' && plain(l).trim());
  if (!boxes.length) {
    const layers = window.KairoPPBoxes?.wordsInEmptyBox?.(b.layers, b.text, b.canvasSize);
    return layers ? { ...b, layers } : b;
  }
  const main = boxes.reduce((a, l) => (plain(l).length > plain(a).length ? l : a));
  return { ...b, layers: b.layers.map(l => (l === main ? { ...l, binding: 'verse' } : l)) };
}
function commitSlideText(item, index, slide, text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n').map(l => l.trim());
  if (item.type === 'song' && slide.blockIndex != null) {
    const b = item.blocks[slide.blockIndex];
    if (!b) return;
    keepSongSlides(item);
    keepingSlideDesigns(item, () => {
      b.lines.splice(slide.lineStart, slide.lineEnd - slide.lineStart, ...lines);
      shiftBreaks(b, slide.lineStart, lines.length - (slide.lineEnd - slide.lineStart));
      // A slide left empty stays in the list, as in a deck.
      if (!lines.some(Boolean)) b.open = true; else if (b.lines.every(l => String(l).trim())) delete b.open;
    });
  } else if (item.type === 'slides') {
    const b = item.blocks[index];
    if (b) {
      const next = lines.join('\n');
      // A sermon slide is drawn again from its words, in its own look (sermon_slides.js).
      if (b.gen && window.KairoSermonSlides && next !== String(b.text || '')) { item.blocks[index] = window.KairoSermonSlides.withText(b, next); item.blocks[index].gen.edited = true; }
      else if (b.layers && next !== String(b.text || '')) item.blocks[index] = sceneBlockWithText({ ...b, text: next });
      else b.text = next;
    }
  } else if (item.type === 'scripture') {
    item.text = lines.join('\n');
  }
  saveService();
  renderSidebar();
  holdLiveSlideEdit(item.id, index);
}

// Leaving a slide's words saves them, and that happens on the mouse press that lands somewhere else.
// Redrawing the list right then took away what was being clicked (the next slide, a Send button), so
// the redraw waits for the press to finish.
let flowPointerDown = false;
let flowRedrawing = false;
document.addEventListener('mousedown', () => { flowPointerDown = true; }, true);
document.addEventListener('mouseup', () => { flowPointerDown = false; }, true);
function afterPress(draw) {
  const redraw = () => setTimeout(draw, 0);
  if (flowPointerDown) document.addEventListener('mouseup', redraw, { once: true });
  else redraw();
}
function redrawFlowAfterEdit(item) { afterPress(() => { if (activeItem() === item) renderFlowView(item); }); }

function placeCaret(el, offset) {
  if (!el) return;
  (el.closest('.svc-flow-words') || el).focus({ preventScroll: true });
  const node = el.firstChild;
  const range = document.createRange();
  if (node && node.nodeType === Node.TEXT_NODE) range.setStart(node, Math.min(offset, node.length));
  else range.selectNodeContents(el);
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

// A field's words as typed. A line break can be a character or an element, by browser; innerText reads both, and adds
// one of its own at the end.
const fieldWords = (el) => el.innerText.replace(/\r/g, '').replace(/\n+$/, '');
// The words before a place in them, read the same way.
function wordsUpTo(el, at, offset) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.setEnd(at, offset);
  const read = (node) => [...node.childNodes].reduce((out, n) => {
    if (n.nodeType === Node.TEXT_NODE) return out + n.data;
    if (n.nodeName === 'BR') return `${out}\n`;
    return out + (out && /^(?:DIV|P)$/.test(n.nodeName) ? '\n' : '') + read(n);
  }, '');
  return read(range.cloneContents());
}
function wordsBeforeCaret(el) {
  const sel = window.getSelection();
  return sel.rangeCount && el.contains(sel.anchorNode) ? wordsUpTo(el, sel.anchorNode, sel.anchorOffset) : '';
}
// The words cut in two at the caret, or null when there is nothing on one side of it.
function cutAt(words, before) {
  const parts = [words.slice(0, before.length).trim(), words.slice(before.length).trim()];
  return parts[0] && parts[1] ? parts : null;
}

// Splits, joins, added slides and words typed, to be undone with ⌘Z from the words the caret is left in. A step goes only while the
// slides are still as it left them: words typed since are never lost to it.
const shapeSteps = [];
const shapeOf = (item) => (item.type === 'song' ? [item.blocks, item.slideThemes, item.slideStyles] : [item.blocks]);
const liveWordsOf = (item) => slidesFor(item)[liveSlideOf(item)]?.text;
function recordShape(item, i, before, key) {
  shapeSteps.push({ id: item.id, i, key, before, after: KairoKeyedList.text(shapeOf(item)) });
  if (shapeSteps.length > 40) shapeSteps.shift();
}
// `change` answers where the caret goes, [slide, place in its words], or null when nothing was changed.
function reshape(item, i, change) {
  keepSongSlides(item);
  const before = KairoKeyedList.copy(shapeOf(item)), live = liveWordsOf(item), to = keepingSlideDesigns(item, change);
  if (!to) return false;
  if (liveWordsOf(item) !== live) holdLiveSlideEdit(item.id);
  recordShape(item, i, before);
  refreshAfterSlideEdit(item);
  editSlide(...to);
  return true;
}
function undoReshape(item) {
  const last = shapeSteps[shapeSteps.length - 1];
  if (!last || last.id !== item.id || last.after !== KairoKeyedList.text(shapeOf(item))) return false;
  shapeSteps.pop();
  const [blocks, slideThemes, slideStyles] = last.before, live = liveWordsOf(item);
  keepingSlideDesigns(item, () => { item.blocks = blocks; });
  if (item.type === 'song') Object.assign(item, { slideThemes: slideThemes || undefined, slideStyles: slideStyles || undefined });
  if (liveWordsOf(item) !== live) holdLiveSlideEdit(item.id);
  refreshAfterSlideEdit(item);
  editSlide(last.i, Infinity, last.key);
  return true;
}

// A new slide starts at the caret, in the middle of a line too. With nothing after the caret it is an empty slide to
// type in. The words before the caret are taken by the caller while the field still has it: a click on a menu ends that.
function splitSlide(item, i, slide, el, before) {
  const words = fieldWords(el), cut = cutAt(words, before);
  if (!cut) return before.trim() ? addSlideAfter(item, i, slide, el) : null;
  return cutSlide(item, i, slide, cut) ? [i + 1, 0] : null;
}
// One slide made into several, each with its share of the words and the slide's own look.
function cutSlide(item, i, slide, pieces) {
  if (item.type === 'slides') {
    const block = item.blocks[i];
    if (!block) return false;
    item.blocks.splice(i, 1, ...pieces.map((text, n) => blockWithParts(n ? { ...block, label: `Slide ${i + n + 1}` } : block, { '': text })));
    return true;
  }
  if (slide.blockIndex == null) return false;
  // What has been typed is kept first, with the lines cut where the slides are; then the slide breaks there.
  commitSlideText(item, null, slide, pieces.join('\n'));
  const block = item.blocks[slide.blockIndex], breaks = new Set(block.breaks || []);
  let at = slide.lineStart;
  for (const text of pieces.slice(0, -1)) { at += text.split('\n').length; if (at < block.lines.length) breaks.add(at); }
  if (breaks.size) block.breaks = [...breaks];
  return true;
}
// The same from the slide editor, which has its own undo (theme_studio_overspill.js).
function splitSlideInto(item, i, slide, pieces) {
  if (keepingSlideDesigns(item, () => cutSlide(item, i, slide, pieces))) refreshAfterSlideEdit(item);
}
// A new slide of a deck, to type in: in the design of the slide it comes after, with no words yet.
function emptySlideAfter(item, i) {
  const own = { label: `Slide ${i + 2}`, text: '' }, designed = (b) => b?.layers && (b.gen || window.KairoPPBoxes?.mainBox(b.layers));
  const like = item.blocks[i];
  if (!designed(like)) return own;
  return like.gen ? { ...window.KairoSermonSlides.emptyLike(like), label: own.label } : blockWithParts({ ...like, short: undefined, ...own }, { '': '' });
}
// An empty slide after this one, to type in.
function addSlideAfter(item, i, slide, el) {
  const typed = el && fieldWords(el);
  if (el && typed !== el.dataset.startWords) saveFlowWords(item, i, slide, typed);
  if (item.type === 'slides') {
    item.blocks.splice(i + 1, 0, emptySlideAfter(item, i));
    return [i + 1, 0];
  }
  // For a song it is a part of its own; the part this slide is in goes on after it. `open` keeps it in the list while it has no words.
  const part = slide?.blockIndex ?? item.blocks.length - 1, block = item.blocks[part];
  const end = slide ? slide.lineStart + (el ? typed.split('\n').length : slide.lineEnd - slide.lineStart) : 0;
  const added = [{ label: `Verse ${item.blocks.length + 1}`, lines: [''], open: true }];
  if (slide && end < block.lines.length) {
    const breaks = block.breaks || [];
    added.push({ ...block, lines: block.lines.slice(end), breaks: breaks.filter(b => b > end).map(b => b - end) });
    item.blocks[part] = { ...block, lines: block.lines.slice(0, end), breaks: breaks.filter(b => b < end) };
  }
  item.blocks.splice(part + 1, 0, ...added);
  return [slidesFor(item).findIndex(s => s.blockIndex === part + 1), 0];
}
// The header's New slide: an empty one after the slide being typed in (or typed in last), else at the end.
let lastSlideTyped = null;   // { id, i }
function newSlideHere(item) {
  keepTypedWords();
  const slides = slidesFor(item), field = caretText();
  const last = lastSlideTyped?.id === item.id && slides[lastSlideTyped.i] ? lastSlideTyped.i : slides.length - 1;
  const i = field ? slideOfText(field) : last;
  return reshape(item, i, () => addSlideAfter(item, i, slides[i]));
}
// Words being typed are kept before what they are in goes away: leaving it isn't always told to the field.
let typingIn = null;
const keepTypedWords = () => { const page = typingIn; typingIn = null; page?.keepWords(); };
// Words still being typed are kept when the page goes; the app calls it before it quits, when no page event comes (leave in lib.rs).
window.kairoLeaving = () => { keepTypedWords(); window.kairoFinishEdits?.(); };
window.addEventListener?.('pagehide', window.kairoLeaving, true);
// Puts the caret in a slide's words, or in another of its texts (`key`), scrolled into view inside the list only.
function editSlide(i, at = 0, key = '') {
  const text = textOfSlide(i, key) || textOfSlide(i);
  if (!text) return;
  placeCaret(text, Math.min(at, text.textContent.length));
  keepInPane(wordsPane(), text);
}
// Whether the caret is on the field's first (or last) line as it shows, wrapped lines counted.
function caretOnEdge(el, last) {
  const sel = window.getSelection();
  if (!sel.rangeCount || !sel.isCollapsed) return false;
  const caret = sel.getRangeAt(0).getClientRects()[0];
  if (!caret) return last ? !fieldWords(el).slice(wordsBeforeCaret(el).length).includes('\n') : !wordsBeforeCaret(el).includes('\n');
  const box = el.getBoundingClientRect(), line = parseFloat(getComputedStyle(el).lineHeight) || 24;
  return last ? caret.bottom > box.bottom - line : caret.top < box.top + line;
}

function shiftBreaks(block, from, delta) {
  block.breaks = (block.breaks || [])
    .map(b => (b > from ? b + delta : b))
    .filter(b => b > 0 && b < block.lines.length);
}

// ── Flow view: the words of every slide of the item, as one page.
// Built off slidesFor() rather than item.blocks directly — for 'slides'
// items a block already *is* one slide, but for 'song' items one block can
// span several slides via linesPerSlide chunking, so this is the only view
// that lines up 1:1 with what's actually sent/shown. Reordering and
// Shift+Enter splitting only make sense for the two multi-slide types
// ('slides' and 'song'); scripture/image are always exactly one slide.
function renderFlowView(item) {
  const host = document.getElementById('svc-flow');
  if (!host) return;
  // Same class of bug as renderStack: a full rebuild on every call (every
  // send while browsing a multi-slide item in Full-Edit view) reset scroll
  // to the top with nothing to restore it — the operator's position in a
  // long song/slide deck kept getting yanked out from under them.
  const outerScroll = wordsPane()?.scrollTop || 0;
  // The page being typed in stays that way through a redraw: the caret, and words not saved yet.
  const old = wordsPane(), mine = old?.dataset.item === item.id, at = mine && document.activeElement === old ? caretText() : null;
  const caret = at && [slideOfText(at), wordsBeforeCaret(at).length, keyOf(at)];
  const unsaved = mine && !old.broken ? pageTexts(old).filter(isTyped).map((t) => [slideOfText(t), keyOf(t), t.dataset.startWords, fieldWords(t)]) : [];
  // The pictures already drawn are used again: a redraw after a send repaints only what changed.
  const pictures = [...host.querySelectorAll('.svc-flow-pic .svc-slide-preview')];
  flowRedrawing = true;
  host.innerHTML = '';
  flowRedrawing = false;
  const slides = slidesFor(item);
  if (!slides.length) {
    host.innerHTML = '<div class="svc-flow-hint">No slides yet.</div>';
    return;
  }
  // The words, each slide's beside its picture (service_words_page.js).
  const list = wordsPage(item);
  const heads = KairoUI.el('div', 'svc-flow-heads');
  heads.append(KairoUI.el('span', 'setting-label', 'Edit words'), KairoUI.el('span', 'setting-label', 'Slide'));
  host.append(heads, list);
  slides.forEach((s, i) => list.appendChild(flowRow(item, s, i, slides.length, pictures[i])));
  list.shape = pageShape(list);
  paintFlowPictures(list);
  flowWidths?.disconnect();
  flowWidths?.observe(list);
  for (const [i, key, from, words] of unsaved) {
    const text = textOfSlide(i, key);
    // Unless the redraw moved another slide into this place.
    if (text?.dataset.startWords === from) { text.textContent = words; typingIn = list; }
  }
  if (caret) placeCaret(textOfSlide(caret[0], caret[2]), caret[1]);
  list.scrollTop = outerScroll;

  // Image slides only make sense for a plain 'slides' deck (a song's
  // blocks are lyric text, chunked into slides by line count — an
  // image doesn't fit that shape). See openSlideMediaLibraryPicker.
  if (item.type === 'slides') {
    const addMedia = document.createElement('button');
    addMedia.className = 'svc-add-line';
    addMedia.textContent = '+ from Media Library';
    addMedia.contentEditable = 'false';
    addMedia.addEventListener('click', () => openSlideMediaLibraryPicker(item));
    list.appendChild(addMedia);
  }

  const hint = document.createElement('div');
  hint.className = 'svc-flow-hint';
  hint.contentEditable = 'false';
  const KS = window.KairoShortcuts;
  hint.textContent = item.type === 'slides' || item.type === 'song'
    ? KS.platformText('⌘Enter starts a new slide at the caret · Backspace at its start joins it to the one before', KS.isMac())
    : 'Click the words to change them';
  list.appendChild(hint);
}

// Shared by the flow row's own delete button and its context menu's
// "Delete this slide" — extracted so both call one implementation instead
// of duplicating the type-branch. Only 'slides'/'song' items support
// per-slide deletion (image/scripture items are always exactly one slide;
// deleting that is deleting the whole item, via removeItem elsewhere).
function deleteFlowSlideOrSong(item, index, slide) {
  const canDelete = slidesFor(item).length > 1 && (item.type === 'slides' || item.type === 'song');
  if (!canDelete) {
    if (typeof toast === 'function') toast('A section needs at least one slide', 'error');
    return;
  }
  const restore = deleteSlideAt(item, index, slide);
  recordSlideDeletion(item, restore ? [restore] : []);
  // Real incident, owner: "when you right click on a slide to delete the
  // slide, it never works." This function is reached from BOTH the Flow
  // view's own delete button AND the grid card's right-click "Delete
  // this slide" (slideCard's own contextmenu handler) — but it only ever
  // called renderFullEdit()/renderSidebar(), never renderStack(). Flow
  // view (which calls renderFullEdit itself right after) never noticed;
  // the grid view did — the slide was genuinely deleted from item.blocks,
  // saved, everything, the GRID just never re-rendered to show it, so it
  // looked like the delete silently did nothing. refreshAfterSlideEdit
  // (the fan-out duplicateSlide/pasteSlides/bulkDeleteSlides already use —
  // this exact same context menu's OTHER actions, which is why only
  // Delete looked broken) covers both views correctly, including only
  // calling renderFullEdit() when that view is actually the one open.
  refreshAfterSlideEdit(item);
}

// `total` is passed in (computed once by renderFlowView) rather than
// recomputed here — slidesFor() re-chunks every block for 'song' items,
// so calling it again inside every one of N rows turned one N-row render
// into O(N²) work. For a real multi-hundred-slide song this was the
// actual few-second stall between hitting send and the row/board
// updating, not anything about the send itself.
// What a slide's bar says about it: what kind a sermon slide with no label of its own is,
// any other slide's label unless it is only a number ("4", "Slide 4").
function flowMeta(item, slide, block) {
  if (block && block.gen) {
    const kinds = { title: 'Title', story: 'Text', section: 'Section', closing: 'Closing' };
    return { label: block.gen.label ? '' : kinds[block.gen.kind] || '' };
  }
  const l = String(slide.label || '');
  return { label: /^(?:slide\s+)?[\d\s]+$/i.test(l.trim()) ? '' : l };
}
// What a slide would show with `words` in place of its own, for its picture while they are typed.
const slideWithWords = (item, i, slide, words) => slideWithParts(item, i, slide, { '': words });
const saveFlowWords = (item, i, slide, words) => saveSlideParts(item, i, slide, { '': words });
// The slide as the screen gets it, beside its words. Pressing it sends the slide; pressing the words only edits them.
function flowPicture(item, slide, i, drawn) {
  const pic = document.createElement('button');
  pic.type = 'button';
  pic.className = 'svc-flow-pic';
  pic.title = 'Send to the screens';
  pic.setAttribute('aria-label', `Send slide ${i + 1}`);
  pic.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;   // picking slides, not sending: the row's own click
    sendSlide(item, i, { direct: true });
  });
  let preview = document.createElement('span');
  if (slide.image) {
    preview.style.backgroundImage = cssUrl(window.kairoSmall(slide.image, 480));
    preview.style.backgroundSize = item.fit === 'fill' ? '100% 100%' : (item.fit || 'contain');
  } else {
    if (drawn?.__pendingPaint) preview = drawn;
    preview.__pendingPaint = { item, s: slide, i };
  }
  preview.className = 'svc-slide-preview' + (slide.image ? ' is-image' : '');
  pic.appendChild(preview);
  return pic;
}

// At the end of a slide's bar: send it, look the verse up again (scripture), and the slide's menu.
function flowActions(item, slide, i, content, canSplit, openSlideMenu) {
  const actions = document.createElement('div');
  actions.className = 'svc-flow-actions';
  const send = KairoUI.el('button', 'svc-flow-send', 'Send');
  send.type = 'button';
  send.title = 'Send this slide to the screens';
  send.setAttribute('aria-label', `Send slide ${i + 1}`);
  send.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;   // picking slides: the bar's own click
    e.stopPropagation();
    keepTypedWords();
    sendSlide(item, i, { direct: true });
  });
  actions.appendChild(send);
  if (item.type === 'scripture') {
    const lookup = document.createElement('button');
    lookup.className = 'svc-flow-send';
    lookup.title = 'Re-look-up this verse by its reference';
    lookup.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg><span>Look up</span>`;
    lookup.addEventListener('click', (e) => { e.stopPropagation(); resolveScripture(item, lookup); });
    actions.appendChild(lookup);
  }
  const more = document.createElement('button');
  more.className = 'svc-flow-more';
  more.title = 'Slide options';
  more.setAttribute('aria-label', 'Slide options');
  more.innerHTML = window.KairoUI.icon('more', 14);
  let caretAtPress = null;
  more.addEventListener('mousedown', () => { caretAtPress = canSplit && caretText() === content ? wordsBeforeCaret(content) : null; });
  more.addEventListener('click', (e) => {
    e.stopPropagation();
    const r = more.getBoundingClientRect();
    openSlideMenu(r.right, r.bottom + 2, caretAtPress);
  });
  actions.appendChild(more);
  return actions;
}

// The words as the slides they need, each full at the size that was set: one when they fit, or when their box can't be measured.
function wordsAsSlides(item, i, slide, words) {
  const style = (item.slideStyles || {})[i] || {}, look = slideLook(item, slide, i);
  // A numbered theme measures its words alone, and each slide keeps the number and heading.
  const numbered = KairoNumbered.split(look, words, style, item.type === 'song');
  if (numbered) return numbered;
  const own = (look?.layers || []).find(l => l.type === 'text' && l.binding === 'verse' && l.visible !== false);
  const layer = own && { ...own, ...style[own.id], font: { ...own.font, ...style[own.id]?.font } };
  if (!layer?.pos?.h || !layer.font.size || layer.scroll?.enabled) return [words];
  return window.KairoSlideFit.splitToFit(words, (t) => window.KairoSlideFit.heightOf(t, layer.font, layer.font.size, layer.pos.w, wordWidth).h <= layer.pos.h * 1.02, item.type === 'song');
}
function flowRow(item, slide, i, total, drawn) {
  const canReorder = item.type === 'slides';
  // Excludes image slides — a 'slides' item can now mix text and
  // pure-image blocks (ProPresenter imports), and there's no caret/text to
  // split at on an image block.
  const block = item.type === 'slides' ? item.blocks[i] : null;
  const parts = slide.image ? [] : slideParts(item, i, slide);
  const canSplit   = cutsIntoSlides(item, i) && parts.some((p) => !p.key);
  const canDelete  = total > 1 && (item.type === 'slides' || item.type === 'song');
  const isLive = liveSlideKey === `${item.id}:${i}`;
  const row = document.createElement('div');
  row.dataset.slide = String(i);
  row.className = 'svc-flow-row' + (isLive ? ' live' : '') + (isSlideSelected(i) ? ' selected' : '');
  // On its bar or its picture, Cmd/Ctrl+Click and Shift+Click pick slides, as in the playlist. In the words they select words.
  const pickSlide = (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) { e.stopPropagation(); handleSlideRowClick(i, e, () => renderFlowView(item)); } };

  const grip = document.createElement('span');
  grip.className = 'svc-flow-grip' + (canReorder ? '' : ' is-disabled');
  grip.innerHTML = window.KairoUI.icon('grip', 11);
  // draggable is switched on only for the duration of a press on the grip
  // itself (see the confirmed top-bar-disappearing bug fix on the sidebar
  // row/stack card above) rather than left permanently true and merely
  // cancelled at dragstart-time — the previous pattern here still let
  // WebKit enter native drag-session preparation on any stray mousedown.
  if (canReorder) grip.addEventListener('mousedown', () => { row.draggable = true; });

  const num = document.createElement('span');
  num.className = 'svc-flow-num';
  num.textContent = i + 1;

  const picture = flowPicture(item, slide, i, drawn);
  const words = KairoUI.el('div', 'svc-flow-texts');
  let content;
  if (!parts.length) {
    content = document.createElement('div');
    content.contentEditable = 'false';
    content.className = 'svc-flow-image';
    if (!slide.image) content.textContent = 'No words on this slide';
    const replace = document.createElement('button');
    replace.className = 'modal-btn secondary';
    replace.textContent = 'Replace image…';
    replace.addEventListener('click', (e) => {
      e.stopPropagation();
      replaceImageTarget = { item, blockIndex: item.type === 'slides' ? i : null };
      document.getElementById('svc-image-file')?.click();
    });
    if (slide.image) content.appendChild(replace);
  } else {
    const texts = parts.map(slidePart);
    words.append(...texts);
    content = texts.find((t) => !keyOf(t)) || texts[0];
  }

  // The slide's menu, from a right-click on its words or the row's menu button, through the shared
  // context-menu primitive: split (text slides), Fit Mode (image slides), Duplicate/Copy/Paste, Delete.
  // The caret position is taken when the menu is asked for, not later from a selection that a click
  // on a menu item (a detached popover) will have lost.
  const openSlideMenu = (x, y, before) => {
    const sections = [[...shortEntry(() => bar, item, i), { label: 'Design', onClick: () => window.KairoItemStyleEditor?.open?.(item.id, i) }]];
    if (before && cutAt(fieldWords(content), before)) sections[0].push({ label: 'Split here', onClick: () => { keepTypedWords(); reshape(item, i, () => splitSlide(item, i, slidesFor(item)[i], content, before)); } });
    if (canReorder || item.type === 'song') sections[0].push({ label: 'New slide below', onClick: () => { keepTypedWords(); reshape(item, i, () => addSlideAfter(item, i, slidesFor(item)[i])); } });
    if (item.type === 'song') sections[0].push({ label: 'Section', submenu: sectionMenuItems(item, slide, i).map((m) => ({ ...m, onClick: () => { m.onClick(); renderFlowView(item); } })) });
    if (slide.image) sections.push([{ label: 'Fit to screen', submenu: fitModeMenuItems(item) }]);
    if (window.KairoLighting?.available()) sections.push([{ label: 'Lights', submenu: window.KairoLighting.menuItems(item, i) }]);
    if (window.KairoMidiOut?.available()) sections.push([{ label: 'MIDI', submenu: window.KairoMidiOut.menuItems(item, i) }]);
    sections.push(...slideEditSections(item, slide, i, { canDelete }));
    openContextMenu(x, y, sections);
  };

  // A slide's words under a bar of their own: its number, what it is, and its menu, where Delete lives so that a stray click
  // can't remove a slide, and its picture beside them.
  const bar = document.createElement('div');
  bar.className = 'svc-flow-bar';
  bar.contentEditable = 'false';
  bar.addEventListener('mousedown', (e) => { if (!grip.contains(e.target)) e.preventDefault(); });   // the caret stays in the words
  bar.addEventListener('click', pickSlide);
  const gutter = document.createElement('div');
  gutter.className = 'svc-flow-gutter';
  gutter.append(num, grip);
  bar.append(gutter, KairoUI.el('span', 'svc-flow-label', flowMeta(item, slide, block).label));
  if (canSplit) bar.appendChild(row.rest = flowRest(item, slide, i, content, picture));
  bar.appendChild(flowActions(item, slide, i, content, canSplit, openSlideMenu));
  if (!parts.length) words.append(content);
  picture.contentEditable = 'false';
  picture.addEventListener('click', pickSlide);
  row.append(bar, words, picture);
  row.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openSlideMenu(e.clientX, e.clientY, canSplit && content.contains(e.target) ? wordsBeforeCaret(content) : null);
  });

  // Reorder by dragging the grip specifically — the row itself hosts an
  // editable text area, so a drag started from anywhere else would fight
  // with text selection. Only 'slides' items support this (see canReorder).
  if (canReorder) {
    wireReorder(row, '.svc-flow-row', {
      startsOn: (el) => el === row, id: i, getDragged: () => dragFlowIndex, setDragged: (v) => { dragFlowIndex = v; },
      onDrop: (from, after) => reorderFlowSlide(item, from, i, after),
    });
  }

  return row;
}

function reorderFlowSlide(item, fromIndex, toIndex, after) {
  if (fromIndex == null || fromIndex === toIndex) return;
  moveSlideTo(item, fromIndex, toIndex - (fromIndex < toIndex ? 1 : 0) + (after ? 1 : 0));
  saveService(); renderFullEdit(); renderSidebar();
}

function caretAtStart(el) {
  const sel = window.getSelection();
  if (!sel.rangeCount || !sel.isCollapsed) return false;
  const r = sel.getRangeAt(0).cloneRange();
  r.selectNodeContents(el);
  r.setEnd(sel.anchorNode, sel.anchorOffset);
  return r.toString() === '';
}
// Joins slide `index` onto the one before it, which keeps its own design; false when they can't be joined (a picture, or a
// slide with no box for words).
function joinSlideWithPrevious(item, index, slide, typed) {
  if (item.type === 'slides') {
    const prev = item.blocks[index - 1], cur = item.blocks[index];
    if (!prev || !cur || prev.image || cur.image) return false;
    const wordsOf = (b) => (b.gen ? (b.gen.lines || []).join('\n') : String(b.text || '')).trim();
    const own = String(typed ?? wordsOf(cur)).replace(/\r/g, '').trim();
    const joined = blockWithParts(prev, { '': [wordsOf(prev), own].filter(Boolean).join('\n') });
    if (prev.layers && !prev.gen && joined.layers === prev.layers && !prev.layers.some(l => l.binding === 'verse')) return false;
    item.blocks.splice(index - 1, 2, joined);
  } else if (item.type === 'song' && slide.blockIndex != null) {
    const b = item.blocks[slide.blockIndex];
    if (!b) return false;
    if (typed == null) keepSongSlides(item); else commitSlideText(item, null, slide, typed);
    if (slide.lineStart > 0) {
      b.breaks = (b.breaks || []).filter(x => x !== slide.lineStart);
    } else {
      const prev = item.blocks[slide.blockIndex - 1];
      if (!prev) return false;
      const at = (prev.lines || []).length;
      prev.lines = [...(prev.lines || []), ...(b.lines || [])];
      const moved = (b.breaks || []).map(x => x + at);
      if (moved.length || prev.breaks) prev.breaks = [...(prev.breaks || []), ...moved];
      item.blocks.splice(slide.blockIndex, 1);
    }
  } else return false;
  return true;
}

// hexA now lives in color_utils.js (as window.hexA, an alias for
// hexOpacity) — shared with app.js and display.html, which had two more
// divergent copies of this same logic.

async function resolveScripture(item, btn) {
  const ref = (item.ref || '').trim();
  if (!ref) return;
  btn.disabled = true; btn.textContent = 'Looking up…';
  try {
    const d = await fetchWithTimeout(`${SERVER}/api/search`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: ref, limit: 1 }),
    }).then(kairoReply);
    const hit = d.result || (d.results || [])[0];
    if (hit) {
      item.text = hit.text || ''; item.title = hit.reference || ref;
      // Structured book/chapter/verse — needed so the Multi-Language theme
      // can look up the real verse in the target language instead of
      // falling back to an AI translation of the English text.
      item.book = hit.book || null; item.chapter = hit.chapter || null; item.verse = hit.verse || null;
      saveService(); renderSidebar(); renderStack(); renderFullEdit();
    } else if (typeof toast === 'function') {
      toast('No verse found for ' + ref, 'error');
    }
  } catch (err) {
    if (typeof toast === 'function') toast('Lookup failed: ' + err.message, 'error');
  } finally {
    btn.disabled = false; btn.textContent = 'Look up verse';
  }
}

// Mirrors any newly-created item (file/clipboard import, hymn bank, manual
// song/slides/scripture/image) into Default with a fresh id, and stamps
// `libraryId` on the item actually being placed so removeItem's cascade
// can find it later. Deep-cloned (not shared by reference) — editing the
// copy in its destination playlist must not retroactively change
// Default's copy or vice versa; only deletion is meant to cascade.
function archiveImportToDefault(item, target) {
  if (target.isDefault) return; // already the canonical copy
  const dflt = playlists.find(p => p.isDefault);
  if (!dflt) return; // defensive — ensureDefaultPlaylist guarantees this exists
  const clone = JSON.parse(JSON.stringify(item));
  clone.id = uid(item.type);
  delete clone.libraryId;
  dflt.items.push(clone);
  item.libraryId = clone.id;
}
