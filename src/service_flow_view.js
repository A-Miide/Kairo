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
    b.lines.splice(slide.lineStart, slide.lineEnd - slide.lineStart, ...lines);
    shiftBreaks(b, slide.lineStart, lines.length - (slide.lineEnd - slide.lineStart));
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
function redrawFlowAfterEdit(item) {
  const redraw = () => setTimeout(() => { if (activeItem() === item) renderFlowView(item); }, 0);
  if (flowPointerDown) document.addEventListener('mouseup', redraw, { once: true });
  else redraw();
}

function caretCharOffset(el) {
  const sel = window.getSelection();
  if (!sel.rangeCount || !el.contains(sel.anchorNode)) return 0;
  const range = sel.getRangeAt(0).cloneRange();
  range.selectNodeContents(el);
  range.setEnd(sel.anchorNode, sel.anchorOffset);
  return range.toString().length;
}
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

// Where the caret sits, measured in lines from the start of the editable —
// used to translate "split here" into an absolute line index in the block.
function caretLineIndex(el) {
  const sel = window.getSelection();
  if (!sel.rangeCount) return 0;
  const range = sel.getRangeAt(0).cloneRange();
  range.selectNodeContents(el);
  range.setEnd(sel.anchorNode, sel.anchorOffset);
  return range.toString().split('\n').length - 1;
}

// Force a new slide to start at the caret's line. Only meaningful for songs
// — a 'slides' item splits via splitFlowSlideAtCaret instead (each block
// there already *is* one slide, no chunkable line array to split within).
// Split into two — the caret-taking `...At` variant lets a right-click
// context menu capture the caret position synchronously (while the
// contenteditable's selection is still live) and act on it later from a
// detached menu button click, after the field may have already blurred.
function splitSlideAtCaret(item, slide, el) {
  return splitSlideAtCaretAt(item, slide, el, caretLineIndex(el));
}
function splitSlideAtCaretAt(item, slide, el, rel) {
  if (item.type !== 'song' || slide.blockIndex == null) return;
  const abs = slide.lineStart + rel;
  // Commit whatever's been typed so far before touching the break array —
  // otherwise an edit made in this same pass would be lost.
  commitSlideText(item, null, slide, el.innerText);
  const block = item.blocks[slide.blockIndex];
  if (!block) return;
  block.breaks = block.breaks || [];
  if (abs > 0 && abs < block.lines.length && !block.breaks.includes(abs)) {
    block.breaks.push(abs);
    // Same gap as deleteFlowSlideOrSong's own fix — never called
    // renderStack(), so a split made via the grid view's own caret-split
    // path never showed up in the grid until some unrelated action
    // happened to re-render it.
    refreshAfterSlideEdit(item);
    if (typeof toast === 'function') toast('Slide split', 'success');
  }
}

function shiftBreaks(block, from, delta) {
  block.breaks = (block.breaks || [])
    .map(b => (b >= from ? b + delta : b))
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
  const typingCaret = typing ? caretCharOffset(typing) : 0;
  const typedWords = typing ? typing.innerText.replace(/\n$/, '') : '';
  const typedFrom = typing ? typing.dataset.startWords : '';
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
  slides.forEach((s, i) => list.appendChild(flowRow(item, s, i, slides.length)));
  host.appendChild(list);
  if (typingAt >= 0) {
    const field = host.querySelectorAll('.svc-flow-text')[typingAt];
    // Words typed but not yet saved come along, unless the redraw moved another slide into this place.
    if (field && field.textContent === typedFrom && typedWords !== typedFrom) field.textContent = typedWords;
    placeCaret(field, typingCaret);
  }
  host.scrollTop = outerScroll;

  if (item.type === 'slides' || item.type === 'song') {
    const add = document.createElement('button');
    add.className = 'svc-add-line';
    add.style.margin = '4px auto';
    add.textContent = '+ slide';
    add.addEventListener('click', () => {
      if (item.type === 'slides') item.blocks.push({ label: `Slide ${item.blocks.length + 1}`, text: '' });
      else item.blocks.push({ label: `Verse ${item.blocks.length + 1}`, lines: [''] });
      saveService(); renderFullEdit(); renderSidebar();
    });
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
  hint.textContent = KS.platformText(item.type === 'slides'
    ? 'Drag the grip to reorder · Shift+Enter or ⌘Enter splits at the caret · Backspace at the start joins onto the slide before · Text edits it all at once'
    : item.type === 'song'
    ? 'Shift+Enter or ⌘Enter splits at the caret · Backspace at the start joins onto the slide before · Text edits it all at once'
    : 'Click text to edit', KS.isMac());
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
    const kinds = { title: 'Title', story: 'Introduction', section: 'Section', closing: 'Closing' };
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

function flowRow(item, slide, i, total) {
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
    // A click on the slide sends it, as a click on its card does. The buttons and fields in the row keep their own jobs.
    if (e.target.closest('button, input, select, textarea, .svc-flow-under, .svc-flow-fields')) return;
    sendSlide(item, i, { direct: true });
  });

  const grip = document.createElement('span');
  grip.className = 'svc-flow-grip' + (canReorder ? '' : ' is-disabled');
  grip.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"><line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/></svg>`;
  // draggable is switched on only for the duration of a press on the grip
  // itself (see the confirmed top-bar-disappearing bug fix on the sidebar
  // row/stack card above) rather than left permanently true and merely
  // cancelled at dragstart-time — the previous pattern here still let
  // WebKit enter native drag-session preparation on any stray mousedown.
  if (canReorder) grip.addEventListener('mousedown', () => { row.draggable = true; });

  const num = document.createElement('span');
  num.className = 'svc-flow-num';
  num.textContent = i + 1;

  let content;
  if (slide.image) {
    content = document.createElement('div');
    content.className = 'svc-flow-image';
    const img = document.createElement('img');
    img.src = window.kairoSmall(slide.image, 1280);
    img.style.objectFit = item.fit || 'contain';
    content.appendChild(img);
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
    text.contentEditable = 'true';
    text.spellcheck = false;
    // A designed slide's label and scriptures are in its bar; here are its words.
    text.textContent = designed ? (block.gen.lines || []).join('\n') : (slide.text || '');
    text.addEventListener('mousedown', (e) => e.stopPropagation());
    const wordsAtStart = text.textContent;
    text.dataset.startWords = wordsAtStart;
    text.addEventListener('blur', () => {
      // Taken out by a redraw, or left as it was: nothing to save.
      if (flowRedrawing || text.innerText.replace(/\n$/, '') === wordsAtStart) return;
      // Fresh, not the block this row was drawn with: the words may have been saved since.
      const now = item.type === 'slides' ? item.blocks[i] : null;
      commitSlideText(item, i, slide, now && now.gen ? composeDesigned(now.gen, text.innerText) : text.innerText);
    });
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); text.blur(); return; }
      // Shift+Enter or Cmd/Ctrl+Enter splits the slide at the caret.
      if (e.key === 'Enter' && (e.shiftKey || e.metaKey || e.ctrlKey) && canSplit) {
        e.preventDefault();
        if (item.type === 'slides') splitFlowSlideAtCaret(item, i, text);
        else splitSlideAtCaret(item, slide, text);
        return;
      }
      // Backspace at the very start joins this slide onto the one before (Shift+Enter's undo).
      if (e.key === 'Backspace' && canSplit && i > 0 && caretAtStart(text)) {
        if (joinSlideWithPrevious(item, i, slide, text.innerText)) e.preventDefault();
      }
    });
    content = text;
  }

  let refsBox = null;
  // The slide's menu, from a right-click on its words or the row's menu button, through the shared
  // context-menu primitive: split (text slides), Fit Mode (image slides), Duplicate/Copy/Paste, Delete.
  // The caret position is taken when the menu is asked for, not later from a selection that a click
  // on a menu item (a detached popover) will have lost.
  const openSlideMenu = (x, y, rel) => {
    const sections = [];
    if (canSplit && rel != null) {
      sections.push([{ label: 'Split slide here', onClick: () =>
        item.type === 'slides' ? splitFlowSlideAtCaretAt(item, i, content, rel) : splitSlideAtCaretAt(item, slide, content, rel) }]);
    }
    if (slide.image) sections.push([{ label: 'Fit mode', submenu: fitModeMenuItems(item) }]);
    if (window.KairoLighting?.available()) sections.push([{ label: 'Lights', submenu: window.KairoLighting.menuItems(item, i) }]);
    if (window.KairoMidiOut?.available()) sections.push([{ label: 'MIDI', submenu: window.KairoMidiOut.menuItems(item, i) }]);
    if (refsBox) sections.push([{ label: (item.blocks[i].gen.refs || []).length ? 'Edit scriptures' : 'Add scriptures', onClick: () => refsBox.edit() }]);
    // Duplicate/Copy/Paste are omitted (not just disabled) when they don't apply: this slide
    // can't be duplicated, or nothing's been copied yet, or this item type can't take a paste.
    const editGroup = [];
    if (canDuplicateSlide(item, slide)) {
      editGroup.push({ label: item.type === 'song' ? 'Duplicate verse' : 'Duplicate', onClick: () => duplicateSlide(item, i) });
    }
    const selection = selectedSlideIndices.size ? selectedSlideIndices : new Set([i]);
    if (anySlidesDuplicable(item, selection)) {
      editGroup.push({
        label: selection.size > 1 ? `Copy ${selection.size} slides` : 'Copy',
        onClick: () => copySlides(item, selection),
      });
    }
    if (slideClipboard && item.type === 'slides') {
      editGroup.push({ label: 'Paste', onClick: () => pasteSlides(item, i) });
    }
    if (editGroup.length) sections.push(editGroup);
    if (canUndoSlideDelete(item.id)) sections.push([{ label: 'Undo delete', onClick: undoSlideDelete }]);
    sections.push([{ label: 'Delete this slide', danger: true, disabled: !canDelete,
      onClick: () => deleteFlowSlideOrSong(item, i, slide) }]);
    openContextMenu(x, y, sections);
  };
  if (canSplit || slide.image || designed) {
    content.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openSlideMenu(e.clientX, e.clientY, canSplit ? caretLineIndex(content) : null);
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
  if (meta.label) {
    const label = document.createElement('span');
    label.className = 'svc-flow-label';
    label.textContent = meta.label;
    under.appendChild(label);
  }
  // Scriptures go on a title, an introduction or a point; a section or closing line carries none.
  if (designed && !['section', 'closing'].includes(block.gen.kind)) {
    refsBox = flowRefs(item, i, slide, block);
    under.appendChild(refsBox);
  }
  main.appendChild(under);
  const extra = flowExtraFields(item, i, block);
  if (extra) main.appendChild(extra);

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
  more.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>`;
  let caretAtPress = null;
  more.addEventListener('mousedown', () => { caretAtPress = canSplit && document.activeElement === content ? caretLineIndex(content) : null; });
  more.addEventListener('click', (e) => {
    e.stopPropagation();
    const r = more.getBoundingClientRect();
    openSlideMenu(r.right, r.bottom + 2, caretAtPress);
  });
  actions.appendChild(more);
  row.append(gutter, main, actions);

  // Reorder by dragging the grip specifically — the row itself hosts an
  // editable text area, so a drag started from anywhere else would fight
  // with text selection. Only 'slides' items support this (see canReorder).
  if (canReorder) {
    row.draggable = false;
    row.addEventListener('mouseup', () => { row.draggable = false; });
    row.addEventListener('dragstart', (e) => {
      if (!grip.contains(e.target)) { e.preventDefault(); return; }
      dragFlowIndex = i;
      row.classList.add('svc-item-dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', String(i)); } catch {}
    });
    row.addEventListener('dragend', () => {
      dragFlowIndex = null;
      document.querySelectorAll('.svc-flow-row').forEach(r => {
        r.classList.remove('svc-item-dragging', 'svc-drop-before', 'svc-drop-after');
        r.draggable = false;
      });
    });
    row.addEventListener('dragover', (e) => {
      if (dragFlowIndex == null || dragFlowIndex === i) return;
      e.preventDefault();
      const r = row.getBoundingClientRect();
      const after = (e.clientY - r.top) > r.height / 2;
      row.classList.toggle('svc-drop-after', after);
      row.classList.toggle('svc-drop-before', !after);
    });
    row.addEventListener('dragleave', () => row.classList.remove('svc-drop-before', 'svc-drop-after'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      const after = row.classList.contains('svc-drop-after');
      row.classList.remove('svc-drop-before', 'svc-drop-after');
      reorderFlowSlide(item, dragFlowIndex, i, after);
    });
  }

  return row;
}

function reorderFlowSlide(item, fromIndex, toIndex, after) {
  if (fromIndex == null || fromIndex === toIndex) return;
  const blocks = item.blocks;
  const targetBlock = blocks[toIndex];
  const [moved] = blocks.splice(fromIndex, 1);
  let to = blocks.indexOf(targetBlock);
  if (to < 0) to = blocks.length - 1;
  blocks.splice(after ? to + 1 : to, 0, moved);
  saveService(); renderFullEdit(); renderSidebar();
}

// Split a 'slides' block at the caret. Unlike splitSlideAtCaret (songs,
// where one block chunks across several slides via linesPerSlide), each
// block here already *is* one slide — so "splitting" means inserting a
// whole new block right after, carrying everything past the caret.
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
        if (typeof toast === 'function') toast('These two are split by the Lines count: lower Lines, or use Text to join them', 'error');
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
  refreshAfterSlideEdit(item);
  if (typeof toast === 'function') toast('Slides joined', 'success');
  return true;
}

function splitFlowSlideAtCaret(item, index, el) {
  return splitFlowSlideAtCaretAt(item, index, el, caretLineIndex(el));
}
function splitFlowSlideAtCaretAt(item, index, el, rel) {
  const block = item.blocks[index];
  if (!block) return;
  const lines = el.innerText.replace(/\r/g, '').split('\n');
  const before = lines.slice(0, rel).join('\n');
  const after  = lines.slice(rel).join('\n');
  if (!after.trim()) return; // nothing past the caret to break off
  block.text = before;
  item.blocks.splice(index + 1, 0, { label: `Slide ${index + 2}`, text: after });
  // Same gap as deleteFlowSlideOrSong's own fix — never called renderStack().
  refreshAfterSlideEdit(item);
  if (typeof toast === 'function') toast('Slide split', 'success');
}

// hexA now lives in color_utils.js (as window.hexA, an alias for
// hexOpacity) — shared with app.js and display.html, which had two more
// divergent copies of this same logic.

async function resolveScripture(item, btn) {
  const ref = (item.ref || '').trim();
  if (!ref) return;
  btn.disabled = true; btn.textContent = 'Looking up…';
  try {
    const r = await fetchWithTimeout(`${SERVER}/api/search`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: ref, limit: 1 }),
    });
    const d = await r.json();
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
