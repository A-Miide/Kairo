'use strict';

// ── Edit a slide's words from its card ──
// The pencil on a slide's card (service_stack.js) opens the slide's words and their size in a small panel under the card, with
// the deck still in view and running (church, 25 Dec 2026: a slide that came out wrong could not be put right in time). The
// card's picture follows as they change. Save, or leaving the panel, keeps the change, and a slide that is up changes on the
// screens at once; Esc or Cancel puts it back as it was.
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

function openCardEdit(card, item, s, i) {
  const { el, icon, popover } = window.KairoUI;
  const gen = item.type === 'slides' && item.blocks[i].gen;
  const live = slideIsOnScreen(item.id, i), putBack = slideAsItWas(item, i);
  const button = (cls, text, title, fn) => { const b = el('button', cls, text); b.type = 'button'; if (title) { b.title = title; b.setAttribute('aria-label', title); } b.addEventListener('click', fn); return b; };

  const words = el('textarea', 'setting-input svc-card-words');
  words.value = gen ? (gen.lines || []).join('\n') : s.text || '';
  words.spellcheck = false;
  words.setAttribute('aria-label', `Words on slide ${i + 1}`);
  const start = words.value;
  let size = null, cancelled = false, timer = 0;

  // The card may have been drawn again since (the live slide moved on): its picture is looked up each time.
  const picture = () => (card.isConnected ? card : [...document.querySelectorAll('.svc-slide')].find(c => c.__fit && c.__fit.item === item && c.__fit.i === i))?.querySelector('.svc-slide-preview');
  const paint = () => {
    clearTimeout(timer);
    const p = picture();
    if (p) {
      const next = slideWithWords(item, i, slidesFor(item)[i], words.value);
      if (size && next.isScene) next.layers = withSize(next.layers, layer.id, size);   // a sermon slide is drawn again from its words
      p.__pendingPaint = { item, s: next, i };
      paintSlidePreview(p);
    }
    if (layer) showSize();
  };
  const grow = () => { words.style.height = 'auto'; words.style.height = `${Math.min(words.scrollHeight + 2, 260)}px`; };
  words.addEventListener('input', () => { grow(); clearTimeout(timer); timer = setTimeout(paint, 120); });

  // The size the words are drawn at: a long slide's have shrunk to fit, and a step starts from what is seen.
  const layer = wordsLayerOf(item, s, i);
  const drawn = () => {
    const p = picture(), t = p && layer && p.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`);
    const H = slideLook(item, slidesFor(item)[i], i)?.canvasSize?.h || 1080;
    return t && p.clientHeight ? Math.round(parseFloat(getComputedStyle(t).fontSize) / p.clientHeight * H) : layer?.font?.size || 0;
  };
  const shown = el('span', 'svc-card-size-n');
  const showSize = () => { shown.textContent = String(drawn()); };
  const step = (by) => {
    size = Math.max(12, Math.round(drawn() * by));
    setWordsSize(item, slidesFor(item)[i], i, layer.id, size);
    paint();
  };
  const foot = el('div', 'svc-card-foot');
  if (layer) {
    const box = el('div', 'svc-card-size');
    const less = button('set-btn modal-btn secondary', null, 'Smaller words', () => step(0.92)), more = button('set-btn modal-btn secondary', null, 'Larger words', () => step(1.08));
    less.innerHTML = icon('minus', 13); more.innerHTML = icon('plus', 13);
    box.append(el('span', 'setting-label', 'Size'), less, shown, more);
    foot.appendChild(box);
  }
  const save = () => pop.close();
  const cancel = () => { cancelled = true; pop.close(); };
  foot.append(button('modal-btn secondary', 'Cancel', '', cancel), button('modal-btn primary', live ? 'Update screen' : 'Save', '', save));
  const box = el('div', 'svc-card-edit');
  box.append(words, foot);

  const onKey = (e) => {
    if (e.key === 'Escape') cancelled = true;   // the panel closes itself on it
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); save(); }
  };
  // A press on the card itself leaves the panel too: it sends the slide, with its new words.
  const onPress = (e) => { if (card.contains(e.target)) pop.close(); };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('mousedown', onPress, true);
  card.classList.add('is-popover-anchor');
  const pop = popover(card, box, { label: `Edit slide ${i + 1}`, width: 380, onClose: () => {
    clearTimeout(timer);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onPress, true);
    card.classList.remove('is-popover-anchor');
    const typed = words.value !== start;
    if (cancelled) putBack();
    else if (typed || size) {
      if (typed) saveFlowWords(item, i, slidesFor(item)[i], words.value);
      if (size) { setWordsSize(item, slidesFor(item)[i], i, layer.id, size); saveService(); holdLiveSlideEdit(item.id, i); }
      window.KairoLiveEdit.commit(`slide:${item.id}:${i}`);   // it was opened to put right what is up
    }
    if (typed || size) afterPress(renderStack);
  } });
  grow();
  pop.place();
  showSize();
  words.focus({ preventScroll: true });
  words.setSelectionRange(words.value.length, words.value.length);
}
