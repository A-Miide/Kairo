'use strict';

// ── Edit a slide's words from its card ──
// The pencil on a slide's card (service_stack.js) opens the slide's words and their size in a small panel beside the card, with
// the deck still in view and running (church, 25 Dec 2026: a slide that came out wrong could not be put right in time). The
// card's picture follows as they change. Save, or leaving the panel, keeps the change, and a slide that is up changes on the
// screens at once; Esc or Cancel puts it back as it was. The words flow: breaks left in the middle of a sentence are taken out, and
// with too many words for the slide the rest goes on to a new one, in the same design.
// The pencil itself, for a slide with words of its own; a picture has none to edit.
function cardEditButton(card, item, s, i) {
  if (!['slides', 'song'].includes(item.type) || s.image) return [];
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'svc-slide-edit';
  edit.title = 'Edit text';
  edit.setAttribute('aria-label', `Edit the text on slide ${i + 1}`);
  edit.innerHTML = window.KairoUI.icon('pencil', 13);
  edit.addEventListener('click', (e) => { e.stopPropagation(); openCardEdit(card, item, s, i); });
  return [edit];
}

// The text layer that holds the slide's words, in the slide's own design or its theme. Null where their size isn't one number
// (an imported element, a numbered theme).
function wordsLayerOf(item, s, i) {
  const look = slideLook(item, s, i);
  if (!look || KairoNumbered.used(look)) return null;
  const layers = look.layers || [];
  if (!s.isScene) return layers.find(l => l.type === 'text' && l.binding === 'verse' && l.visible !== false) || null;
  return (item.blocks[i].gen ? layers.find(l => l.id === 'ss-headline') : window.KairoPPBoxes?.mainBox(layers)) || null;
}
const withSize = (layers, id, size) => layers.map(l => (l.id === id ? { ...l, font: { ...l.font, size } } : l));
// The slide's words at a size of its own: in its own design, or over its theme's as the full editor keeps it.
function setWordsSize(item, s, i, id, size) {
  if (s.isScene) {
    const b = item.blocks[i];
    b.layers = withSize(b.layers, id, size);
    if (b.themed) b.themed = { ...b.themed, layers: withSize(b.themed.layers, id, size) };
    if (b.gen) b.gen.edited = true;
    return;
  }
  item.slideStyles = item.slideStyles || {};
  const own = item.slideStyles[i] || {};
  item.slideStyles[i] = { ...own, [id]: { ...own[id], font: { ...(own[id] || {}).font, size } } };
}
// What Cancel puts back. A song's slides share their blocks, so only its own style is a slide's; a deck's is in its block.
function slideAsItWas(item, i) {
  const at = item.type === 'slides' ? { of: item.blocks, key: i } : { of: item.slideStyles || {}, key: i };
  const was = JSON.stringify(at.of[at.key]);
  return () => { if (was === undefined) delete at.of[at.key]; else at.of[at.key] = JSON.parse(was); };
}

// The words as the slides they need with their box at `px`, from a copy of the drawn box `el` that is never seen.
function drawnAsSlides(el, words, px, song) {
  const probe = el.cloneNode(false), room = el.style.height ? el.clientHeight : el.parentElement.clientHeight - el.offsetTop;
  Object.assign(probe.style, { height: 'auto', visibility: 'hidden', animation: 'none' });
  el.parentElement.appendChild(probe);
  const fits = (text) => {
    probe.style.fontSize = `${px}px`;
    probe.textContent = text;
    if (song) fitSongLines(probe, el.parentElement.clientHeight / 1080);
    return probe.scrollHeight <= room * 1.02 + 1;
  };
  try { return fits(words) ? [words] : window.KairoSlideFit.splitToFit(words, fits, song); } finally { probe.remove(); }
}
// The slide made into several, each in its design. ⌘Z on the cards makes it one again, with the words as they were typed.
function cutFromCard(item, i, pieces) {
  keepSongSlides(item);
  const before = KairoKeyedList.copy(item.blocks);
  if (!keepingSlideDesigns(item, () => cutSlide(item, i, slidesFor(item)[i], pieces))) return;
  recordSlideCut(item, i, before);
  refreshAfterSlideEdit(item);
  holdLiveSlideEdit(item.id, i);
}

// Shrunk to under this share of the size it was opened at, a slide has too many words.
const CARD_WORDS_SHRUNK = 0.85;

function openCardEdit(card, item, s, i) {
  const { el, icon, popover } = window.KairoUI;
  const gen = item.type === 'slides' && item.blocks[i].gen;
  const live = slideIsOnScreen(item.id, i), putBack = slideAsItWas(item, i), asRow = card.classList.contains('svc-slide-text');
  const button = (cls, text, title, fn) => { const b = el('button', cls, text); b.type = 'button'; if (title) { b.title = title; b.setAttribute('aria-label', title); } b.addEventListener('click', fn); return b; };

  const words = el('textarea', 'setting-input svc-card-words');
  words.value = gen ? (gen.lines || []).join('\n') : s.text || '';
  words.spellcheck = false;
  words.setAttribute('aria-label', `Words on slide ${i + 1}`);
  const start = words.value, flows = item.type === 'slides' && !gen ? window.KairoSlideFit.flowing(start) : start;
  let size = null, cancelled = false, saved = false, timer = 0, pieces = null, into = null;   // `into`: the slides it is left as
  let tooBig = 0;   // the size asked for that this many words can't have on one slide

  // The card may have been drawn again since (the live slide moved on): its picture is looked up each time.
  const picture = () => (card.isConnected ? card : [...document.querySelectorAll('.svc-slide')].find(c => c.__fit && c.__fit.item === item && c.__fit.i === i))?.querySelector('.svc-slide-preview');
  const draw = (s) => {
    const p = picture();
    if (!p || !s) return;
    if (asRow) { p.textContent = rowWords(item, s, i); return; }
    p.__pendingPaint = { ...p.__pendingPaint, item, s, i };
    paintSlidePreview(p);
  };
  const paint = () => {
    clearTimeout(timer);
    const next = slideWithWords(item, i, slidesFor(item)[i], words.value);
    if (size && next.isScene) next.layers = withSize(next.layers, layer.id, size);   // a sermon slide is drawn again from its words
    draw(next);
    if (layer) showSize();
    offerRest();
  };
  const grow = () => { words.style.height = 'auto'; words.style.height = `${Math.min(words.scrollHeight + 2, 260)}px`; pop.place(); };
  words.addEventListener('input', () => { tooBig = 0; grow(); clearTimeout(timer); timer = setTimeout(paint, 120); });

  // The size the words are drawn at: a long slide's have shrunk to fit, and a step starts from what is seen.
  // A row of the Text view has no picture to see a size on: it takes words, and leaves their size as it is.
  const layer = asRow ? null : wordsLayerOf(item, s, i);
  const box = () => (layer && picture()?.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`)) || null;
  const unit = () => (picture()?.clientHeight || 0) / (slideLook(item, slidesFor(item)[i], i)?.canvasSize?.h || 1080);
  const drawn = () => {
    const t = box();
    return t && unit() ? Math.round(parseFloat(getComputedStyle(t).fontSize) / unit()) : layer?.font?.size || 0;
  };
  const opened = drawn();
  const shown = el('span', 'svc-card-size-n');
  const showSize = () => { shown.textContent = String(drawn()); };
  const setSize = (to) => { size = to; setWordsSize(item, slidesFor(item)[i], i, layer.id, to); paint(); };
  const step = (by) => {
    const was = drawn(), to = Math.max(12, Math.round((by > 1 && tooBig || was) * by));
    tooBig = 0;
    setSize(to);
    if (by < 1 || drawn() > was) return;
    tooBig = to;   // their box is full: they stay as they were, and go larger over more slides, a step more with each press
    setSize(was);
  };

  // Where the words go on to a new slide: at the caret, or where this one is full. A sermon slide lays its words out itself.
  const flowRow = el('div', 'svc-flow-next');
  const splits = () => cutAt(words.value, words.value.slice(0, words.selectionStart));
  const cut = (parts, to) => {
    if (!parts || parts.length < 2) return;
    size = to;
    into = parts;
    save();
  };
  const splitHere = button('svc-flow-next-btn', 'Split here', 'Start a new slide at the cursor (Shift+Enter)', () => cut(splits(), size));
  const rest = button('svc-flow-next-btn is-rest', 'Move the rest to a new slide', '', () => cut(pieces, tooBig || size));
  const caretMoved = () => { splitHere.disabled = !splits(); };
  const offerRest = () => {
    const t = box(), full = tooBig || (drawn() < (size || opened) * CARD_WORDS_SHRUNK ? size || opened : 0);
    pieces = gen ? null : t && full ? drawnAsSlides(t, words.value.trim(), full * unit(), item.type === 'song') : layer ? null : wordsAsSlides(item, i, slidesFor(item)[i], words.value.trim());
    rest.hidden = !(pieces?.length > 1);
    rest.textContent = tooBig && !rest.hidden ? `Larger, on ${pieces.length} slides` : 'Move the rest to a new slide';
    caretMoved();
  };
  flowRow.append(splitHere, rest);
  ['keyup', 'mouseup', 'input'].forEach((on) => words.addEventListener(on, caretMoved));
  const foot = el('div', 'svc-card-foot');
  if (layer) {
    const sizes = el('div', 'svc-card-size');
    const less = button('set-btn modal-btn secondary', null, 'Smaller words', () => step(0.92)), more = button('set-btn modal-btn secondary', null, 'Larger words', () => step(1.08));
    less.innerHTML = icon('minus', 13); more.innerHTML = icon('plus', 13);
    sizes.append(el('span', 'setting-label', 'Size'), less, shown, more);
    foot.appendChild(sizes);
  }
  const save = () => { saved = true; pop.close(); };
  const cancel = () => { cancelled = true; pop.close(); };
  foot.append(button('modal-btn secondary', 'Cancel', '', cancel), button('modal-btn primary', live ? 'Update screen' : 'Save', '', save));
  const panel = el('div', 'svc-card-edit');
  panel.append(words, ...(gen ? [] : [flowRow]), foot);

  const onKey = (e) => {
    if (e.key === 'Escape') cancelled = true;   // the panel closes itself on it
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); save(); }
    if (e.key === 'Enter' && e.shiftKey && !gen) { e.preventDefault(); e.stopPropagation(); cut(splits(), size); }
  };
  // A press on the card itself leaves the panel too: it sends the slide, with its new words.
  const onPress = (e) => { if (card.contains(e.target)) pop.close(); };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('mousedown', onPress, true);
  card.classList.add('is-popover-anchor');
  card.scrollIntoView({ block: 'nearest' });
  const pop = popover(card, panel, { label: `Edit slide ${i + 1}`, width: 380, beside: true, onClose: () => {
    clearTimeout(timer);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onPress, true);
    card.classList.remove('is-popover-anchor');
    // Only opened and left again, the slide keeps the line breaks it came with.
    const typed = words.value !== start && (saved || words.value !== flows);
    if (cancelled) putBack();
    else if (typed || size || into) {
      if (typed) saveFlowWords(item, i, slidesFor(item)[i], words.value);
      if (size) { setWordsSize(item, slidesFor(item)[i], i, layer.id, size); saveService(); holdLiveSlideEdit(item.id, i); }
      if (into) cutFromCard(item, i, into);
      window.KairoLiveEdit.commit(`slide:${item.id}:${i}`);   // it was opened to put right what is up
    }
    if (words.value === start && !size) return;
    draw(slidesFor(item)[i]);   // a card whose slide didn't change is kept as it is, with the words typed in it
    afterPress(renderStack);
  } });
  grow();
  showSize();
  words.focus({ preventScroll: true });
  // Put in as typing is, so ⌘Z in the box brings the old line breaks back.
  if (flows !== start) { words.select(); document.execCommand('insertText', false, flows); }
  words.setSelectionRange(words.value.length, words.value.length);
  offerRest();
}
