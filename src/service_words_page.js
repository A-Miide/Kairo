'use strict';

// ── Quick edit: all the words of a deck or song as one page, with its slides beside it ──
// One press on the deck opens it (church, 25 Dec 2026). The words are cut into slides and set in the slides' own typeface; the
// picture beside each slide's words follows as they are typed. The rows are service_flow_view.js's.
const quickEditable = (item) => ['slides', 'song'].includes(item.type) && slidesFor(item).some((s) => !s.image);
function quickEditButton(item) {
  if (!quickEditable(item)) return [];
  const b = KairoUI.el('button', 'svc-card-icon-btn svc-card-quick-btn');
  b.type = 'button';
  b.title = 'Edit all the words, with the slides beside them';
  b.innerHTML = `${window.KairoUI.icon('pencil', 11)}<span>Quick edit</span>`;
  b.addEventListener('click', (e) => { e.stopPropagation(); openFullEdit(item.id, Math.max(0, liveSlideOf(item))); });
  return [b];
}

const wordsPane = () => document.querySelector('#svc-flow .svc-flow-words');
const rowOfSlide = (i) => wordsPane()?.querySelector(`.svc-flow-row[data-slide="${i}"]`);
// Scrolls the page, never the window, until `el` is in view.
function keepInPane(pane, el) {
  if (!pane || !el) return;
  const r = el.getBoundingClientRect(), v = pane.getBoundingClientRect();
  if (r.top < v.top || r.height > v.height) pane.scrollTop -= v.top - r.top + 8;
  else if (r.bottom > v.bottom) pane.scrollTop += r.bottom - v.bottom + 8;
}
function showFlowSlide(i) {
  const page = wordsPane(), row = rowOfSlide(i);
  if (row) page.scrollTop += row.getBoundingClientRect().top - page.getBoundingClientRect().top;
}

// Every text on a slide, from its top to its bottom, each written back to the layer it is on: { key, words, layer }. The slide's
// words have the key ''; the rest go by their layer's id. A text that writes itself (a timer) and a theme's own aren't here.
const SERMON_TEXTS = /^(?:ss-headline|ss-label|ss-subtitle|ss-script|ss-refs|ss-chip-\d+-text)$/;
function slideParts(item, i, slide) {
  const block = item.type === 'slides' ? item.blocks[i] : null, gen = block?.gen, layers = block?.layers || [];
  const box = wordsLayerOf(item, slide, i), at = (id) => layers.find((l) => l.id === id), parts = [];
  if (!block?.layers || box || layers.some((l) => l.binding === 'verse') || window.KairoPPBoxes.emptyBoxes(layers).length) parts.push({ key: '', words: gen ? (gen.lines || []).join('\n') : slide.text || '', layer: box });
  // (Some designs set the heading and the scriptures in one small line under the words.)
  const under = (words) => (gen.kind !== 'title' && at('ss-subtitle')?.customText.includes(words) ? at('ss-subtitle') : null);
  const heading = gen?.label && (at('ss-label') || under(gen.label)), scriptures = gen?.refs?.length && (at('ss-refs') || at('ss-chip-0-text') || under(gen.refs[0]));
  if (heading) parts.push({ key: 'ss-label', words: gen.label, layer: heading });
  if (scriptures) parts.push({ key: 'ss-refs', words: gen.refs.join(' · '), layer: scriptures });
  for (const l of [...layers, ...(block?.style?.__customLayers || [])]) {
    if (l.type !== 'text' || l.visible === false || l.id === box?.id || (l.binding || 'custom') !== 'custom' || (gen && SERMON_TEXTS.test(l.id))) continue;
    if (typeof l.customText === 'string' && l.customText.trim() && !/\{\w+\}/.test(l.customText)) parts.push({ key: l.id, words: l.customText, layer: (slide.layers || []).find((o) => o.id === l.id) || l });   // as the deck's theme sets it
  }
  const middle = (p) => (p.layer?.pos?.y || 0) + (p.layer?.pos?.h || 0) / 2;
  return parts.sort((a, b) => middle(a) - middle(b));
}
// A deck's slide with some of its texts changed, by key.
function blockWithParts(block, parts) {
  let next = block;
  const words = parts[''], lines = (t) => t.split('\n').map((l) => l.trim()).filter(Boolean);
  if (block.gen) {
    const own = {};
    if (words != null) own.lines = lines(words);
    if (parts['ss-label'] != null) own.label = parts['ss-label'].trim();
    if (parts['ss-refs'] != null) own.refs = parts['ss-refs'].split(/\s*[·|;\n]\s*/).map((r) => r.trim()).filter(Boolean);
    next = window.KairoSermonSlides.withParts(block, own);
    next.gen.edited = true;
  } else if (words != null) {
    const text = words.split('\n').map((l) => l.trim()).join('\n');
    next = block.layers ? sceneBlockWithText({ ...block, text }) : { ...block, text };
  }
  const others = Object.keys(parts).filter((k) => k && !(block.gen && SERMON_TEXTS.test(k)));
  if (!others.length) return next;
  const written = (layers) => layers.map((l) => (others.includes(l.id) ? { ...l, customText: parts[l.id] } : l));
  next = { ...next };
  if (next.layers) next.layers = written(next.layers);
  if (next.themed?.layers) next.themed = { ...next.themed, layers: written(next.themed.layers) };
  if (next.style?.__customLayers) next.style = { ...next.style, __customLayers: written(next.style.__customLayers) };
  return next;
}
function slideWithParts(item, i, slide, parts) {
  if (item.type !== 'slides') return { ...slide, text: parts[''] ?? slide.text };
  const next = blockWithParts(item.blocks[i], parts);
  return next.layers ? { ...slide, text: next.text, layers: themedSceneOf(item, next) } : { ...slide, text: next.text };
}
function saveSlideParts(item, i, slide, parts) {
  if (item.type !== 'slides') { commitSlideText(item, i, slide, parts['']); return; }
  item.blocks[i] = blockWithParts(item.blocks[i], parts);
  saveService();
  renderSidebar();
  holdLiveSlideEdit(item.id, i);
}

// One of a slide's texts in the edit field, in the app's own type: the picture beside it shows how it looks on the slide.
function slidePart({ key, words, layer }) {
  const text = KairoUI.el('div', 'svc-flow-text', words);
  if (key) text.dataset.layer = key;
  text.dataset.empty = key ? layer.name || 'Text' : 'Type this slide’s words';
  text.dataset.startWords = fieldWords(text) || words;
  text.classList.toggle('is-empty', !words);
  if (!words) text.appendChild(document.createElement('br'));   // a line for the caret to stand on
  return text;
}

// On a slide with more words than fit, one press that carries the rest on to a new slide after it.
function flowRest(item, slide, i, text, picture) {
  const b = Object.assign(KairoUI.el('button', 'svc-flow-next-btn is-rest', 'Move the rest to a new slide'), { type: 'button', hidden: true });
  b.title = 'Keeps what fits here. The other words go on slides of their own, in the same design';
  // An imported slide has no size that was set for good: too many words have shrunk well under the size it was opened at.
  const layer = slide.isScene && wordsLayerOf(item, slide, i);
  const drawn = () => layer && picture.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
  const sizeOf = (t) => parseFloat(getComputedStyle(t).fontSize);
  let opened = 0, drawnAt = 0;
  // The size it was opened at, for a picture drawn larger or smaller since.
  const openedSize = () => opened * picture.clientWidth / drawnAt;
  const pieces = () => {
    const words = fieldWords(text).trim(), t = drawn();
    if (!layer) return wordsAsSlides(item, i, slide, words);
    return t && opened && sizeOf(t) < openedSize() * CARD_WORDS_SHRUNK ? drawnAsSlides(t, words, openedSize(), false) : [words];
  };
  b.entered = () => { const t = drawn(); if (t && !opened) { opened = sizeOf(t); drawnAt = picture.clientWidth; } };
  b.check = () => { b.hidden = pieces().length < 2; };
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    const parts = pieces();
    if (parts.length < 2) return;
    keepTypedWords();
    reshape(item, i, () => (cutSlide(item, i, slidesFor(item)[i], parts) ? [i + 1, 0] : null));
  });
  if (!layer) b.check();
  return b;
}

// ── The page of words ──
// One field for the whole deck, so words can be typed, selected and deleted straight through it (owner, 25 Dec 2026: "text
// forward, not broken into layers, just free edit"). A bar starts each slide and a thin line parts its texts; each is saved into
// its own layer. The browser does the typing inside a text; anything that reaches over a line or a bar is done here, on the slides.
const pageTexts = (page) => [...page.querySelectorAll('.svc-flow-text')];
const slideOfText = (text) => Number(text.closest('.svc-flow-row').dataset.slide);
const keyOf = (text) => text.dataset.layer || '';
const textsOfSlide = (i) => [...(wordsPane()?.querySelectorAll(`.svc-flow-row[data-slide="${i}"] .svc-flow-text`) || [])];
const textOfSlide = (i, key = '') => textsOfSlide(i).find((t) => keyOf(t) === key);
const isTyped = (text) => fieldWords(text) !== text.dataset.startWords;
// The words the caret is in, if it is on the page.
function caretText() {
  const page = wordsPane(), node = window.getSelection().focusNode;
  const text = page?.contains(node) && (node.nodeType === Node.TEXT_NODE ? node.parentElement : node).closest('.svc-flow-text');
  return text || null;
}
// What is selected: from one place to another, each [a slide's words, how far into them]. `across` when it reaches over a line or a bar.
function selectedWords(page) {
  const sel = window.getSelection();
  if (!sel.rangeCount || sel.isCollapsed || !page.contains(sel.anchorNode)) return null;
  const range = sel.getRangeAt(0), texts = pageTexts(page).filter((t) => range.intersectsNode(t));
  if (!texts.length) return null;
  const place = (text, node, offset, outside) => ({ text, i: slideOfText(text), at: text.contains(node) ? wordsUpTo(text, node, offset).length : outside });
  const end = (text) => fieldWords(text).length, last = texts[texts.length - 1], before = texts[texts.length - 2];
  const from = place(texts[0], range.startContainer, range.startOffset, 0);
  let to = place(last, range.endContainer, range.endOffset, end(last));
  // Three clicks select a line up to the start of the next text: that one isn't part of it.
  if (before && !to.at && (before !== from.text || end(before) > from.at)) to = { text: before, i: slideOfText(before), at: end(before) };
  return { from, to, across: from.text !== to.text || !from.text.contains(range.startContainer) || !to.text.contains(range.endContainer) };
}
// Three clicks take a text to the start of the next one: only its own words are meant, so they are typed over in place.
function pickedWords(page) {
  const picked = selectedWords(page), text = picked?.from.text, words = text?.firstChild;
  if (!picked?.across || text !== picked.to.text || words?.nodeType !== Node.TEXT_NODE || words !== text.lastChild) return picked;
  window.getSelection().setBaseAndExtent(words, picked.from.at, words, Math.min(picked.to.at, words.length));
  return selectedWords(page);
}
const caretPlace = () => { const text = caretText(), at = text && { text, i: slideOfText(text), at: wordsBeforeCaret(text).length }; return at && { from: at, to: at }; };
const cutsIntoSlides = (item, i) => item.type === 'song' || (item.type === 'slides' && !item.blocks[i]?.image);
// A text that says what the same one on slide i does (a heading or a footer carried on): joining the two loses nothing.
const saidOn = (i) => (t) => { const same = textOfSlide(i, keyOf(t)); return !!same && fieldWords(same) === fieldWords(t); };

// The words between two places give way to `typed`: one piece, or several that each take a slide. Each text keeps what wasn't
// selected, a slide between them goes unless it is a picture, and the last joins the first, as two lines of writing do, unless
// it says something more than its words that wasn't selected.
function replaceWords(item, { from, to }, typed) {
  const all = pageTexts(wordsPane()), picked = all.slice(all.indexOf(from.text), all.indexOf(to.text) + 1);
  const head = fieldWords(from.text).slice(0, from.at), tail = fieldWords(to.text).slice(to.at), key = keyOf(from.text);
  const cuts = !key && cutsIntoSlides(item, from.i), pieces = cuts ? typed : [typed.join('\n')], n = pieces.length - 1;
  const joins = to.i > from.i && cuts && !keyOf(to.text) && textsOfSlide(to.i).filter((t) => !picked.includes(t)).every(saidOn(from.i));
  const left = (i) => Object.fromEntries(picked.filter((t) => slideOfText(t) === i && t !== from.text).map((t) => [keyOf(t), t === to.text ? tail : '']));
  const gone = (i) => cutsIntoSlides(item, i) && textsOfSlide(i).length && (i < to.i || joins || (!tail && textsOfSlide(i).pop() === to.text));
  keepTypedWords();
  return reshape(item, from.i, () => {
    for (let i = to.i; i > from.i; i--) {
      const slide = slidesFor(item)[i], parts = left(i);
      if (gone(i)) window.KairoServiceLogic.removeSlide(item.type, item.blocks, i, slide, shiftBreaks);
      else if (Object.keys(parts).length) saveSlideParts(item, i, slide, parts);
    }
    const words = pieces.map((p, k) => (k ? '' : head) + p), caret = words[n].length;
    if (joins || from.text === to.text) words[n] += tail;
    saveSlideParts(item, from.i, slidesFor(item)[from.i], { ...left(from.i), [key]: words.join('\n') });
    if (n && !cutSlide(item, from.i, slidesFor(item)[from.i], words)) return null;
    return [from.i + n, caret, key];
  });
}
// Backspace at the start of a text, or Delete at the end of the one before. A slide that says nothing more than its words joins
// the one above, with the caret where they meet; texts on layers of their own stay apart, and the caret goes over the line.
function joinSlides(item, above, below) {
  const i = slideOfText(below), into = textOfSlide(i - 1), seam = into ? fieldWords(into).length + 1 : 0;
  keepTypedWords();
  if (into && !keyOf(below) && textsOfSlide(i).filter((t) => t !== below).every(saidOn(i - 1))
    && reshape(item, i, () => (joinSlideWithPrevious(item, i, slidesFor(item)[i]) ? [i - 1, seam] : null))) return;
  editSlide(slideOfText(above), Infinity, keyOf(above));
}

// What has been typed on slide i and isn't saved yet, by key.
const typedOn = (i) => Object.fromEntries(textsOfSlide(i).filter(isTyped).map((t) => [keyOf(t), fieldWords(t)]));
function keepPageWords(item, page) {
  const typed = pageTexts(page).filter(isTyped);
  if (!typed.length) return;
  keepSongSlides(item);
  const before = KairoKeyedList.copy(shapeOf(item));
  for (const i of new Set(typed.map(slideOfText))) saveSlideParts(item, i, slidesFor(item)[i], typedOn(i));
  recordShape(item, slideOfText(typed[0]), before, keyOf(typed[0]));
  for (const i of new Set(typed.map(slideOfText))) followDesign(item, i);
  for (const text of typed) { text.dataset.startWords = fieldWords(text); if (keyOf(text)) paintTyped(item, text); }
}
// A design can write a text of its own from the slide's words (its big word): the field says what the slide now says.
function followDesign(item, i) {
  const parts = slideParts(item, i, slidesFor(item)[i]);
  for (const text of textsOfSlide(i)) {
    const words = parts.find((p) => p.key === keyOf(text))?.words;
    if (words == null || isTyped(text) || text === caretText() || words === fieldWords(text)) continue;
    text.textContent = words;
    text.dataset.startWords = fieldWords(text);
  }
}
const paintFlowPictures = (list) => paintNearView(list, [...list.querySelectorAll('.svc-slide-preview')].filter((p) => p.__pendingPaint), paintSlidePreview);
// A picture is drawn for the size it has: one made larger or smaller with the window is drawn again once that settles.
let flowSettling = 0;
const flowWidths = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
  clearTimeout(flowSettling);
  flowSettling = setTimeout(() => { const list = wordsPane(); if (list?.clientWidth) paintFlowPictures(list); }, 120);
}) : null;
// The picture follows the words as they are typed.
function paintTyped(item, text) {
  const i = slideOfText(text), row = text.closest('.svc-flow-row'), preview = row.querySelector('.svc-slide-preview');
  if (!preview) return;
  preview.__pendingPaint = { item, s: slideWithParts(item, i, slidesFor(item)[i], typedOn(i)), i };
  paintSlidePreview(preview);
  row.rest?.check();
}

// Typing not saved yet is undone as the browser keeps it, a few words at a time; all before it is in the steps kept here.
function undoTyped(item, page) {
  const now = () => pageTexts(page).filter(isTyped).map(fieldWords).join('\n'), was = now();
  if (was && document.execCommand('undo') && now() !== was) return;
  keepTypedWords();
  undoSlides(item);
}
// The latest of the two histories: a step in the words goes only while the slides are as it left them, so a slide moved, added
// or deleted since comes first.
function undoSlides(item) {
  if (undoReshape(item)) return true;
  if (!canUndoSlideDelete(item.id)) return false;
  undoSlideDelete();
  return true;
}
// In Quick edit with the cursor in no words: what was typed or changed last, whichever it was.
function undoInQuickEdit() {
  if (canUndoRemoval() || window.KairoItemStyleEditor?.isOpen?.() || !document.getElementById('svc-fullscreen')?.checkVisibility()) return false;
  const item = activeItem();
  return !!item && undoSlides(item);
}
// ⌘Z comes from the page's own key or from the Edit menu, which owns it in the app (editUndo in app_startup.js), or from both.
let wordsUndoGate = null;
function undoWords(item, page) {
  wordsUndoGate ||= pressGate();
  if (wordsUndoGate()) undoTyped(item, page);
}
function pageKeys(e, item, page) {
  const mod = e.metaKey || e.ctrlKey, plain = !mod && !e.shiftKey && !e.altKey;
  if (e.key === 'Escape') { e.preventDefault(); page.blur(); return; }
  if (mod && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); undoWords(item, page); return; }
  const picked = pickedWords(page);
  if (picked?.across) {
    if (e.key === 'Enter') { e.preventDefault(); replaceWords(item, picked, mod || e.shiftKey ? ['', ''] : ['\n']); }
    else if (e.key === 'Dead') replaceWords(item, picked, ['']);   // an accent being typed can't be stopped once it has begun
    return;
  }
  const text = caretText();
  if (!text) return;
  const i = slideOfText(text), all = pageTexts(page), above = all[all.indexOf(text) - 1], below = all[all.indexOf(text) + 1];
  const atStart = () => caretAtStart(text), atEnd = () => window.getSelection().isCollapsed && wordsBeforeCaret(text).length >= fieldWords(text).length;
  const go = (to, at) => { e.preventDefault(); editSlide(slideOfText(to), at, keyOf(to)); };
  if (plain && e.key === 'ArrowUp' && above && caretOnEdge(text, false)) go(above, Infinity);
  else if (plain && e.key === 'ArrowDown' && below && caretOnEdge(text, true)) go(below, 0);
  else if (plain && e.key === 'ArrowLeft' && above && atStart()) go(above, Infinity);
  else if (plain && e.key === 'ArrowRight' && below && atEnd()) go(below, 0);
  // Shift+Enter or Cmd/Ctrl+Enter splits the slide at the caret in its words; from a heading, a new one comes after it.
  else if (e.key === 'Enter' && (mod || (e.shiftKey && !keyOf(text) && cutsIntoSlides(item, i))) && ['slides', 'song'].includes(item.type)) {
    e.preventDefault();
    const before = wordsBeforeCaret(text);
    keepTypedWords();
    reshape(item, i, () => { const slide = slidesFor(item)[i]; return !keyOf(text) && cutsIntoSlides(item, i) ? splitSlide(item, i, slide, text, before) : addSlideAfter(item, i, slide); });
  } else if (e.key === 'Backspace' && atStart()) { e.preventDefault(); if (above) joinSlides(item, above, text); }
  else if (e.key === 'Delete' && atEnd()) { e.preventDefault(); if (below) joinSlides(item, text, below); }
}

// The page's bars and texts, to tell when the browser has taken one apart.
const pageShape = (page) => [...page.querySelectorAll('.svc-flow-row')].map((r) => [...r.children, ...r.querySelectorAll('.svc-flow-text')].map((c) => c.classList[0]).join()).join(';');
const KEEP_AFTER_MS = 700;
function wordsPage(item) {
  const page = KairoUI.el('div', 'svc-flow-words');
  page.dataset.item = item.id;
  // Words only: a paste brings no fonts or colours along, and a line break is a character.
  page.contentEditable = 'plaintext-only';
  if (page.contentEditable !== 'plaintext-only') page.contentEditable = 'true';
  page.setAttribute('role', 'textbox');
  page.setAttribute('aria-multiline', 'true');
  page.setAttribute('aria-label', 'The words of every slide');
  page.spellcheck = false;
  page.undoWords = () => undoWords(item, page);
  page.keepWords = () => { if (!flowRedrawing && page.isConnected) keepPageWords(item, page); };
  page.addEventListener('blur', () => { keepTypedWords(); page.querySelector('.svc-flow-row.typing')?.classList.remove('typing'); page.slideAt = null; });
  page.addEventListener('keydown', (e) => pageKeys(e, item, page));
  page.addEventListener('beforeinput', (e) => {
    if (e.isComposing || /^history/.test(e.inputType)) return;
    const picked = pickedWords(page);
    if (!picked?.across) {
      // Three clicks take a line with its line break: typing over it keeps the break, so the next line stays one.
      const line = picked?.from.text.firstChild, overLine = picked && e.inputType === 'insertText' && picked.to.at - picked.from.at > 1 && line.data?.[picked.to.at - 1] === '\n';
      if (overLine || !caretText() || /^format/.test(e.inputType)) e.preventDefault();
      if (overLine) { window.getSelection().setBaseAndExtent(line, picked.from.at, line, picked.to.at - 1); document.execCommand('insertText', false, e.data); }
      return;
    }
    e.preventDefault();
    const typed = /^delete/.test(e.inputType) ? '' : /^insert(?:LineBreak|Paragraph)$/.test(e.inputType) ? '\n' : e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
    replaceWords(item, picked, [typed]);
  });
  const changed = new Set();
  let painting = 0, keeping = 0;
  page.addEventListener('input', () => {
    // Whatever the browser did over a bar in spite of all that: the slides as they are kept.
    if (pageShape(page) !== page.shape) { page.broken = true; renderFlowView(item); return; }
    typingIn = page;
    const text = caretText();
    if (!text) return;
    text.classList.toggle('is-empty', !fieldWords(text));
    changed.add(text);
    clearTimeout(painting);
    // Kept at every pause in the typing: the app can be closed, or stop, with the caret still in the words.
    clearTimeout(keeping);
    keeping = setTimeout(() => { if (typingIn === page) keepTypedWords(); }, KEEP_AFTER_MS);
    // A moment behind, so a fast typist is never held up.
    painting = setTimeout(() => {
      for (const t of changed) if (t.isConnected) paintTyped(item, t);
      changed.clear();
      // On the slide that is up, the button that sends the change is there from the first words.
      if (slideOfText(text) === liveSlideOf(item) && !window.KairoLiveEdit.has('slide')) keepTypedWords();
    }, 120);
  });
  // Words pasted with blank lines between them are as many slides, and words copied over several slides have them.
  page.addEventListener('paste', (e) => {
    const pasted = (e.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n'), at = pickedWords(page) || caretPlace();
    const parts = pasted.replace(/^\s*\n|\n\s*$/g, '').split(/\n[^\S\n]*\n\s*/).filter((p) => p.trim());
    if (!at || (!at.across && (parts.length < 2 || keyOf(at.from.text) || !cutsIntoSlides(item, at.from.i)))) return;
    e.preventDefault();
    replaceWords(item, at, parts.length > 1 ? parts : [pasted]);
  });
  const copy = (e) => {
    const picked = pickedWords(page);
    if (!picked?.across) return;
    e.preventDefault();
    const { from, to } = picked, all = pageTexts(page);
    e.clipboardData.setData('text/plain', all.slice(all.indexOf(from.text), all.indexOf(to.text) + 1).map((t) => fieldWords(t).slice(t === from.text ? from.at : 0, t === to.text ? to.at : undefined)).join('\n\n'));
    if (e.type === 'cut') replaceWords(item, picked, ['']);
  };
  page.addEventListener('copy', copy);
  page.addEventListener('cut', copy);
  // Only a slide is dragged here, by its grip: words dragged over a bar would take it apart.
  page.addEventListener('dragstart', (e) => { if (!e.target.classList?.contains('svc-flow-row')) e.preventDefault(); });
  page.addEventListener('click', (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || !selectedSlideIndices.size) return;
    clearSlideSelection();
    document.querySelectorAll('#svc-flow .selected').forEach((r) => r.classList.remove('selected'));
  });
  return page;
}
// The caret going to another slide's words saves the ones it left, and marks the slide it is in.
document.addEventListener('selectionchange', () => {
  const page = wordsPane();
  if (!page || document.activeElement !== page) return;
  const text = caretText(), sel = window.getSelection();
  if (!text) {
    // Beside the words, where nothing can be typed: into the nearest.
    if (!sel.isCollapsed || !sel.rangeCount) return;
    const all = pageTexts(page), range = sel.getRangeAt(0), next = all.find((t) => range.comparePoint(t, 0) >= 0);
    if (next || all.length) placeCaret(next || all[all.length - 1], next ? 0 : Infinity);
    return;
  }
  const i = slideOfText(text);
  if (page.slideAt === i) return;
  page.slideAt = i;
  keepTypedWords();
  lastSlideTyped = { id: page.dataset.item, i };
  page.querySelector('.svc-flow-row.typing')?.classList.remove('typing');
  const row = text.closest('.svc-flow-row');
  row.classList.add('typing');
  row.rest?.entered();
});

// Line breaks left in the middle of sentences by the program a deck came from, taken out of every slide at once.
const flowingBlock = (b) => {
  const was = String(b.text || ''), text = b.image || b.gen ? was : window.KairoSlideFit.flowing(was);
  return text === was ? b : b.layers ? sceneBlockWithText({ ...b, text }) : { ...b, text };
};
const hasBrokenLines = (item) => item?.type === 'slides' && item.blocks.some((b) => flowingBlock(b) !== b);
function joinBrokenLines(item) {
  keepTypedWords();
  const at = lastSlideTyped?.id === item.id && item.blocks[lastSlideTyped.i] ? lastSlideTyped.i : 0;
  reshape(item, at, () => { item.blocks = item.blocks.map(flowingBlock); return [at, 0]; });
}
