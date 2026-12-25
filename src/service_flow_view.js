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
  const worded = (layers) => layers.map(l => (l.id === own.id ? { ...l, customText: String(b.text || '') } : l));
  if (own) return { ...b, layers: worded(b.layers), ...(b.themed ? { themed: { ...b.themed, layers: worded(b.themed.layers) } } : {}) };
  if (b.layers.some(l => l.type === 'pp' && l.binding === 'verse')) return b;
  const plain = (l) => (l.text && Array.isArray(l.text.paragraphs) ? l.text.paragraphs.map(p => (p.runs || []).map(r => r.t || '').join('')).join('\n') : '');
  const boxes = b.layers.filter(l => l.type === 'pp' && l.binding !== 'reference' && plain(l).trim());
  if (!boxes.length) return b;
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
  // A deck's slide is one block: its new words change nothing else in the list. A song's lines
  // are cut into slides by count, so its list has to be drawn again.
  if (item.type === 'song') redrawFlowAfterEdit(item);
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
  el.focus({ preventScroll: true });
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
// The words before the caret, read the same way.
function wordsBeforeCaret(el) {
  const sel = window.getSelection();
  if (!sel.rangeCount || !el.contains(sel.anchorNode)) return '';
  const range = sel.getRangeAt(0).cloneRange();
  range.selectNodeContents(el);
  range.setEnd(sel.anchorNode, sel.anchorOffset);
  const read = (node) => [...node.childNodes].reduce((out, n) => {
    if (n.nodeType === Node.TEXT_NODE) return out + n.data;
    if (n.nodeName === 'BR') return `${out}\n`;
    return out + (out && /^(?:DIV|P)$/.test(n.nodeName) ? '\n' : '') + read(n);
  }, '');
  return read(range.cloneContents());
}
// The words cut in two at the caret, or null when there is nothing on one side of it.
function cutAt(words, before) {
  const parts = [words.slice(0, before.length).trim(), words.slice(before.length).trim()];
  return parts[0] && parts[1] ? parts : null;
}

// Splits, joins and added slides, to be undone with ⌘Z from the words the caret is left in. A step goes only while the
// slides are still as it left them: words typed since are never lost to it.
const shapeSteps = [];
const shapeOf = (item) => (item.type === 'song' ? [item.blocks, item.slideThemes, item.slideStyles] : [item.blocks]);
// `change` answers where the caret goes, [slide, place in its words], or null when nothing was changed.
function reshape(item, i, change) {
  keepSongSlides(item);
  const before = KairoKeyedList.copy(shapeOf(item)), to = keepingSlideDesigns(item, change);
  if (!to) return false;
  shapeSteps.push({ id: item.id, i, before, after: KairoKeyedList.text(shapeOf(item)) });
  if (shapeSteps.length > 20) shapeSteps.shift();
  refreshAfterSlideEdit(item);
  editSlide(...to);
  return true;
}
function undoReshape(item) {
  const last = shapeSteps[shapeSteps.length - 1];
  if (!last || last.id !== item.id || last.after !== KairoKeyedList.text(shapeOf(item))) return false;
  shapeSteps.pop();
  const [blocks, slideThemes, slideStyles] = last.before;
  keepingSlideDesigns(item, () => { item.blocks = blocks; });
  if (item.type === 'song') Object.assign(item, { slideThemes: slideThemes || undefined, slideStyles: slideStyles || undefined });
  refreshAfterSlideEdit(item);
  editSlide(last.i, Infinity);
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
    // One made in another program has its words in a box of its own.
    const part = (own) => (block.layers ? sceneBlockWithText({ ...block, ...own }) : { ...block, ...own });
    item.blocks.splice(i, 1, ...pieces.map((text, n) => part(n ? { text, label: `Slide ${i + n + 1}` } : { text })));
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
// An empty slide after this one, to type in.
function addSlideAfter(item, i, slide, el) {
  const typed = el && fieldWords(el);
  if (el && typed !== el.dataset.startWords) saveFlowWords(item, i, slide, typed);
  if (item.type === 'slides') {
    item.blocks.splice(i + 1, 0, { label: `Slide ${i + 2}`, text: '' });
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
  const field = document.activeElement?.closest?.('#svc-flow .svc-flow-text'), slides = slidesFor(item);
  const last = lastSlideTyped?.id === item.id && slides[lastSlideTyped.i] ? lastSlideTyped.i : slides.length - 1;
  const i = field ? Number(field.closest('.svc-flow-row').dataset.slide) : last;
  return reshape(item, i, () => addSlideAfter(item, i, slides[i], field));
}
// Words being typed are kept before what they are in goes away: leaving it isn't always told to the field.
let typingIn = null;
const keepTypedWords = () => { const field = typingIn; typingIn = null; field?.keepWords(); };
window.addEventListener?.('pagehide', () => { keepTypedWords(); if (typeof tsCommitActiveEdit === 'function') tsCommitActiveEdit(null); }, true);
// Puts the caret in a slide's words, scrolled into view inside the list only.
function editSlide(i, at = 0) {
  const host = document.getElementById('svc-flow'), row = host?.querySelector(`.svc-flow-row[data-slide="${i}"]`), text = row?.querySelector('.svc-flow-text');
  if (!text) return;
  placeCaret(text, Math.min(at, text.textContent.length));
  const r = row.getBoundingClientRect(), v = host.getBoundingClientRect();
  if (r.top < v.top) host.scrollTop -= v.top - r.top + 8;
  else if (r.bottom > v.bottom) host.scrollTop += r.bottom - v.bottom + 8;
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

// ── Flow view: every slide of the item, stacked and editable at once.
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
  const outerScroll = host.scrollTop;
  // The slide being typed in stays that way through a redraw, caret and all.
  const typing = document.activeElement?.closest?.('#svc-flow .svc-flow-text');
  const typingAt = typing ? [...host.querySelectorAll('.svc-flow-text')].indexOf(typing) : -1;
  const typingCaret = typing ? wordsBeforeCaret(typing).length : 0;
  const typedWords = typing ? fieldWords(typing) : '';
  const typedFrom = typing ? typing.dataset.startWords : '';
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
  // Every slide in one box, a single line between each.
  const list = document.createElement('div');
  list.className = 'svc-flow-list';
  list.addEventListener('focusin', (e) => { const row = e.target.closest('.svc-flow-row'); if (row) lastSlideTyped = { id: item.id, i: Number(row.dataset.slide) }; });
  slides.forEach((s, i) => list.appendChild(flowRow(item, s, i, slides.length, pictures[i])));
  host.appendChild(list);
  paintNearView(host, [...list.querySelectorAll('.svc-slide-preview')].filter(p => p.__pendingPaint), paintSlidePreview);
  if (typingAt >= 0) {
    const field = host.querySelectorAll('.svc-flow-text')[typingAt];
    // Words typed but not yet saved come along, unless the redraw moved another slide into this place.
    if (field && field.textContent === typedFrom && typedWords !== typedFrom) { field.textContent = typedWords; typingIn = field; }
    placeCaret(field, typingCaret);
  }
  host.scrollTop = outerScroll;

  if (item.type === 'slides' || item.type === 'song') {
    const add = document.createElement('button');
    add.className = 'svc-add-line';
    add.style.margin = '4px auto';
    add.textContent = '+ slide';
    add.addEventListener('click', () => reshape(item, slides.length - 1, () => addSlideAfter(item, slides.length - 1, slides[slides.length - 1])));
    host.appendChild(add);
    // Image slides only make sense for a plain 'slides' deck (a song's
    // blocks are lyric text, chunked into slides by line count — an
    // image doesn't fit that shape). See openSlideMediaLibraryPicker.
    if (item.type === 'slides') {
      const addMedia = document.createElement('button');
      addMedia.className = 'svc-add-line';
      addMedia.style.margin = '4px auto';
      addMedia.textContent = '+ image from library';
      addMedia.addEventListener('click', () => openSlideMediaLibraryPicker(item));
      host.appendChild(addMedia);
    }
  }

  const hint = document.createElement('div');
  hint.className = 'svc-flow-hint';
  const KS = window.KairoShortcuts;
  hint.textContent = item.type === 'slides' || item.type === 'song'
    ? KS.platformText('⌘Enter starts a new slide at the caret · Backspace at its start joins it to the one before', KS.isMac())
    : 'Click the words to change them';
  host.appendChild(hint);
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
// What a slide's bar says about it: a sermon slide's own label (Title, Point 3 of 26) and scriptures,
// any other slide's label unless it is only a number ("4", "Slide 4").
function flowMeta(item, slide, block) {
  if (block && block.gen) {
    const kinds = { title: 'Title', story: 'Text', section: 'Section', closing: 'Closing' };
    return { label: block.gen.label || kinds[block.gen.kind] || '' };
  }
  const l = String(slide.label || '');
  return { label: /^(?:slide\s+)?\d+$/i.test(l.trim()) ? '' : l };
}
// A designed slide's text as the deck stores it: label, words, then its scriptures.
function composeDesigned(gen, words) {
  const refs = (gen.refs || []).length ? 'Scriptures: ' + gen.refs.join(' \u00b7 ') : '';
  return [gen.label, String(words || '').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean).join('\n'), refs].filter(Boolean).join('\n');
}
// A designed slide's scriptures as chips under its words; a click turns them into a field to retype
// them. With none there is nothing to show, and the slide's menu offers to add them (box.edit).
function flowRefs(item, i, slide, block) {
  const box = document.createElement('div');
  box.className = 'svc-flow-refs';
  const edit = () => {
    const input = document.createElement('input');
    input.className = 'svc-flow-refs-input';
    input.value = (block.gen.refs || []).join(' · ');
    input.placeholder = 'Romans 4:16–21 · Heb. 11:17';
    input.setAttribute('aria-label', 'Scriptures on this slide');
    box.replaceChildren(input);
    input.focus();
    let done = false;
    const commit = (keep) => {
      if (done) return;
      done = true;
      if (!keep) { draw(); return; }
      const next = input.value.split(/\s*[·|;]\s*/).map(x => x.trim()).filter(Boolean);
      const now = item.blocks[i] || block;
      commitSlideText(item, i, slide, composeDesigned({ ...now.gen, refs: next }, (now.gen.lines || []).join('\n')));
      redrawFlowAfterEdit(item);
    };
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); commit(true); }
      else if (ev.key === 'Escape') { ev.preventDefault(); commit(false); }
    });
    input.addEventListener('blur', () => commit(true));
  };
  const draw = () => {
    box.replaceChildren();
    const refs = (item.blocks[i] || block).gen.refs || [];
    if (!refs.length) return;
    const btn = document.createElement('button');
    btn.className = 'svc-flow-refs-btn';
    btn.title = 'Edit the scriptures on this slide';
    refs.forEach(r => { const c = document.createElement('span'); c.className = 'svc-flow-chip'; c.textContent = r; btn.appendChild(c); });
    btn.addEventListener('click', (e) => { e.stopPropagation(); edit(); });
    box.appendChild(btn);
  };
  draw();
  box.edit = edit;
  return box;
}

// Every other text on a slide (a sermon slide's number and footer, anything added in the full editor) as a small field
// under its words, so quick edit reaches all of a slide but its background. The words, label and scriptures have their own
// places above. Written straight into that layer's text; the slide keeps its look.
const FLOW_OWN_PLACES = /^(?:ss-headline|ss-label|ss-subtitle|ss-script|ss-chip-\d+-text)$/;
function flowExtraFields(item, i, block) {
  if (!block || !Array.isArray(block.layers)) return null;
  const wordsBox = !block.gen && window.KairoPPBoxes ? window.KairoPPBoxes.mainBox(block.layers) : null;   // the slide's words are above
  const mine = block.layers.filter(l => l !== wordsBox && l.type === 'text' && l.visible !== false && (l.binding || 'custom') === 'custom' && !FLOW_OWN_PLACES.test(l.id || '')
    && typeof l.customText === 'string' && !l.customText.includes('{timer}'));
  if (!mine.length) return null;
  const box = document.createElement('div');
  box.className = 'svc-flow-fields';
  for (const layer of mine) {
    const id = layer.id;
    const field = document.createElement('label');
    field.className = 'svc-flow-field';
    const name = document.createElement('span');
    name.textContent = String(layer.name || 'Text');
    const input = document.createElement('input');
    input.type = 'text';
    input.value = layer.customText;
    input.spellcheck = false;
    input.setAttribute('aria-label', `${layer.name || 'Text'} on slide ${i + 1}`);
    input.addEventListener('mousedown', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { if (e.key === 'Escape') input.value = input.dataset.saved; e.preventDefault(); input.blur(); } });
    input.dataset.saved = layer.customText;
    input.addEventListener('blur', () => {
      const now = item.blocks[i];
      const l = now && (now.layers || []).find(x => x.id === id);
      if (!l || input.value === l.customText) return;
      l.customText = input.value;
      input.dataset.saved = input.value;
      if (now.gen) now.gen.edited = true;
      saveService();
      if (typeof refreshThumbnails === 'function') refreshThumbnails();
      holdLiveSlideEdit(item.id, i);
    });
    field.append(name, input);
    box.appendChild(field);
  }
  return box;
}

// What a slide would show with `words` in place of its own, for its picture while they are typed.
function slideWithWords(item, i, slide, words) {
  const block = item.type === 'slides' ? item.blocks[i] : null;
  const next = block?.gen ? window.KairoSermonSlides?.withText(block, composeDesigned(block.gen, words)) : block?.layers ? sceneBlockWithText({ ...block, text: words }) : null;
  return next ? { ...slide, text: next.text, layers: next.layers } : { ...slide, text: words };
}
function saveFlowWords(item, i, slide, words) {
  // Fresh, not the block the row was drawn with: the words may have been saved since.
  const now = item.type === 'slides' ? item.blocks[i] : null;
  commitSlideText(item, i, slide, now && now.gen ? composeDesigned(now.gen, words) : words);
}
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

// At the end of a slide's row: look the verse up again (scripture), add a slide after this one, and the slide's menu.
function flowActions(item, slide, i, content, canSplit, openSlideMenu) {
  const actions = document.createElement('div');
  actions.className = 'svc-flow-actions';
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
  more.addEventListener('mousedown', () => { caretAtPress = canSplit && document.activeElement === content ? wordsBeforeCaret(content) : null; });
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
// Under a slide's words, said in words: a new slide after it, and with too many words for it, where the rest goes.
function flowNext(item, slide, i, text, canSplit) {
  const box = KairoUI.el('span', 'svc-flow-next');
  const button = (name, title, act) => {
    const b = Object.assign(KairoUI.el('button', 'svc-flow-next-btn'), { type: 'button', title });
    b.append(KairoUI.el('span', '', name));
    b.addEventListener('click', (e) => { e.stopPropagation(); reshape(item, i, act); });
    box.appendChild(b);
    return b;
  };
  const words = () => fieldWords(text).trim();
  if (canSplit) {
    const rest = button('Move the rest to a new slide', 'Keeps what fits here. The other words go on slides of their own, in the same design', () => {
      const pieces = wordsAsSlides(item, i, slide, words());
      if (pieces.length < 2) return null;
      if (fieldWords(text) !== text.dataset.startWords) saveFlowWords(item, i, slide, fieldWords(text));
      return cutSlide(item, i, slidesFor(item)[i], pieces) ? [i + 1, 0] : null;
    });
    rest.classList.add('is-rest');
    box.check = () => { rest.hidden = wordsAsSlides(item, i, slide, words()).length < 2; };
    box.check();
  }
  button('New slide below', 'Adds an empty slide after this one', () => addSlideAfter(item, i, slide, text)).insertAdjacentHTML('afterbegin', window.KairoUI.icon('plus', 12));
  return box;
}

function flowRow(item, slide, i, total, drawn) {
  const canReorder = item.type === 'slides';
  // Excludes image slides — a 'slides' item can now mix text and
  // pure-image blocks (ProPresenter imports), and there's no caret/text to
  // split at on an image block.
  // A designed slide (a sermon deck's) keeps its layout, so it isn't split or joined by text.
  const block = item.type === 'slides' ? item.blocks[i] : null;
  const designed = !!(block && block.gen);
  const canSplit   = (item.type === 'slides' || item.type === 'song') && !slide.image && !designed;
  const canDelete  = total > 1 && (item.type === 'slides' || item.type === 'song');
  const isLive = liveSlideKey === `${item.id}:${i}`;
  const row = document.createElement('div');
  row.dataset.slide = String(i);
  row.className = 'svc-flow-row' + (isLive ? ' live' : '') + (isSlideSelected(i) ? ' selected' : '');
  // Cmd/Ctrl+Click toggle / Shift+Click range-select — mirrors the
  // sidebar's own gesture. A plain click just clears the selection
  // in-place (no full renderFlowView rebuild — that would destroy the
  // very contenteditable the operator just clicked into, right as the
  // browser's native click-to-focus tries to land on it).
  row.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) {
      handleSlideRowClick(i, e, () => renderFlowView(item));
      return;
    }
    if (selectedSlideIndices.size) {
      clearSlideSelection();
      document.querySelectorAll('.svc-flow-row.selected').forEach(r => r.classList.remove('selected'));
    }
  });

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
  let content;
  if (slide.image) {
    content = document.createElement('div');
    content.className = 'svc-flow-image';
    const replace = document.createElement('button');
    replace.className = 'modal-btn secondary';
    replace.textContent = 'Replace image…';
    replace.addEventListener('click', (e) => {
      e.stopPropagation();
      replaceImageTarget = { item, blockIndex: item.type === 'slides' ? i : null };
      document.getElementById('svc-image-file')?.click();
    });
    content.appendChild(replace);
  } else {
    const text = document.createElement('div');
    text.className = 'svc-flow-text';
    // Words only: a paste brings no fonts or colours along, and a line break is a character.
    text.contentEditable = 'plaintext-only';
    if (text.contentEditable !== 'plaintext-only') text.contentEditable = 'true';
    text.setAttribute('role', 'textbox');
    text.setAttribute('aria-multiline', 'true');
    text.setAttribute('aria-label', `Words on slide ${i + 1}`);
    if (item.type !== 'scripture') text.dataset.empty = 'Type this slide’s words';
    text.spellcheck = false;
    // A designed slide's label and scriptures are in its bar; here are its words.
    text.textContent = designed ? (block.gen.lines || []).join('\n') : (slide.text || '');
    text.addEventListener('mousedown', (e) => e.stopPropagation());
    text.dataset.startWords = fieldWords(text) || text.textContent;
    // The picture follows the typing, a moment behind so a fast typist is never held up.
    let painting = 0;
    const paintWords = () => {
      row.querySelector('.svc-flow-next')?.check?.();
      const preview = picture.firstChild;
      if (!preview.isConnected) return;
      preview.__pendingPaint = { item, s: slideWithWords(item, i, slide, fieldWords(text)), i };
      paintSlidePreview(preview);
    };
    text.addEventListener('input', () => { typingIn = text; clearTimeout(painting); painting = setTimeout(paintWords, 120); });
    text.addEventListener('blur', text.keepWords = () => {
      clearTimeout(painting);
      // Taken out by a redraw, or left as it was: nothing to save.
      if (flowRedrawing || !text.isConnected || fieldWords(text) === text.dataset.startWords) return;
      saveFlowWords(item, i, slide, fieldWords(text));
      text.dataset.startWords = fieldWords(text);
      if (item.type !== 'song') paintWords();
    });
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); text.blur(); return; }
      // Up and Down go on to the slide above or below from the first or last line.
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && caretOnEdge(text, e.key === 'ArrowDown')) {
        const to = i + (e.key === 'ArrowDown' ? 1 : -1);
        if (to >= 0 && to < total) { e.preventDefault(); editSlide(to, e.key === 'ArrowUp' ? Infinity : 0); }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && fieldWords(text) === text.dataset.startWords && undoReshape(item)) { e.preventDefault(); return; }
      // Shift+Enter or Cmd/Ctrl+Enter splits the slide at the caret. A designed slide isn't cut: a new one comes after it.
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || (e.shiftKey && canSplit)) && (canSplit || designed)) {
        e.preventDefault();
        reshape(item, i, () => (canSplit ? splitSlide(item, i, slide, text, wordsBeforeCaret(text)) : addSlideAfter(item, i, slide, text)));
        return;
      }
      // Backspace at the very start joins this slide onto the one before (Shift+Enter's undo).
      if (e.key === 'Backspace' && canSplit && i > 0 && caretAtStart(text)) {
        const above = document.querySelector(`.svc-flow-row[data-slide="${i - 1}"] .svc-flow-text`);
        const seam = above ? fieldWords(above).length + 1 : 0;
        // The caret stays where it was, between the two.
        if (reshape(item, i, () => (joinSlideWithPrevious(item, i, slide, fieldWords(text)) ? [i - 1, seam] : null))) e.preventDefault();
      }
    });
    content = text;
  }

  let refsBox = null;
  // The slide's menu, from a right-click on its words or the row's menu button, through the shared
  // context-menu primitive: split (text slides), Fit Mode (image slides), Duplicate/Copy/Paste, Delete.
  // The caret position is taken when the menu is asked for, not later from a selection that a click
  // on a menu item (a detached popover) will have lost.
  const openSlideMenu = (x, y, before) => {
    const sections = [[{ label: 'Design', onClick: () => window.KairoItemStyleEditor?.open?.(item.id, i) }]];
    if (before && cutAt(fieldWords(content), before)) sections[0].push({ label: 'Split here', onClick: () => reshape(item, i, () => splitSlide(item, i, slide, content, before)) });
    if (slide.image) sections.push([{ label: 'Fit mode', submenu: fitModeMenuItems(item) }]);
    if (window.KairoLighting?.available()) sections.push([{ label: 'Lights', submenu: window.KairoLighting.menuItems(item, i) }]);
    if (window.KairoMidiOut?.available()) sections.push([{ label: 'MIDI', submenu: window.KairoMidiOut.menuItems(item, i) }]);
    if (refsBox) sections.push([{ label: (item.blocks[i].gen.refs || []).length ? 'Edit scriptures' : 'Add scriptures', onClick: () => refsBox.edit() }]);
    sections.push(...slideEditSections(item, slide, i, { canDelete }));
    openContextMenu(x, y, sections);
  };
  if (canSplit || slide.image || designed) {
    content.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openSlideMenu(e.clientX, e.clientY, canSplit ? wordsBeforeCaret(content) : null);
    });
  }

  // One row: the number, the words, then a menu, all level with the words' first line. What
  // the slide is and its scriptures sit in a small line under the words. Delete lives in the menu, so
  // a stray click can't remove a slide.
  const meta = flowMeta(item, slide, block);
  const gutter = document.createElement('div');
  gutter.className = 'svc-flow-gutter';
  gutter.append(num, grip);
  const main = document.createElement('div');
  main.className = 'svc-flow-main';
  main.appendChild(content);
  const under = document.createElement('div');
  under.className = 'svc-flow-under';
  if (meta.label) under.appendChild(KairoUI.el('span', 'svc-flow-label', meta.label));
  // Scriptures go on a title, an introduction or a point; a section or closing line carries none.
  if (designed && !['section', 'closing'].includes(block.gen.kind)) {
    refsBox = flowRefs(item, i, slide, block);
    under.appendChild(refsBox);
  }
  if (item.type === 'slides' || item.type === 'song') under.appendChild(flowNext(item, slide, i, slide.image ? null : content, canSplit));
  main.appendChild(under);
  const extra = flowExtraFields(item, i, block);
  if (extra) main.appendChild(extra);

  row.append(gutter, picture, main, flowActions(item, slide, i, content, canSplit, openSlideMenu));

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
  const blocks = item.blocks;
  const targetBlock = blocks[toIndex];
  keepingSlideDesigns(item, () => {
    const [moved] = blocks.splice(fromIndex, 1);
    let to = blocks.indexOf(targetBlock);
    if (to < 0) to = blocks.length - 1;
    blocks.splice(after ? to + 1 : to, 0, moved);
  });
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
// Joins slide `index` onto the one before it; false when they can't be joined (a picture
// slide, or two slides of a song part split only by the Lines count).
function joinSlideWithPrevious(item, index, slide, typed) {
  if (item.type === 'slides') {
    const prev = item.blocks[index - 1], cur = item.blocks[index];
    if (!prev || !cur || prev.image || prev.layers || cur.image || cur.layers) return false;
    const own = String(typed ?? cur.text ?? '').replace(/\r/g, '').trim();
    prev.text = [String(prev.text || '').trim(), own].filter(Boolean).join('\n');
    item.blocks.splice(index, 1);
  } else if (item.type === 'song' && slide.blockIndex != null) {
    const b = item.blocks[slide.blockIndex];
    if (!b) return false;
    commitSlideText(item, null, slide, typed);
    if (slide.lineStart > 0) {
      if (!(b.breaks || []).includes(slide.lineStart)) {
        if (typeof toast === 'function') toast('These two are split by Lines per slide: change it in Actions, or join them in Text', 'error');
        return true;
      }
      b.breaks = b.breaks.filter(x => x !== slide.lineStart);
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
