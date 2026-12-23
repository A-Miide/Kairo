'use strict';

// ── Stack: one card per section ──────────────────────────────────────────
// While anything is being dragged in the playlist (a slide, a card, a picture from the Media Bin), redraws wait for the
// drop: a live service redraws by itself (the follower, a theme refresh), and a redraw that replaces the card being held
// ends the drag and leaves the slide dimmed (church PC, 25 Nov 2026).
let stackDragging = false;
let stackRedrawWaiting = false;
document.addEventListener('dragstart', () => { stackDragging = true; }, true);
const endStackDrag = () => {
  if (!stackDragging) return;
  stackDragging = false;
  if (stackRedrawWaiting) { stackRedrawWaiting = false; setTimeout(renderStack, 0); }
};
document.addEventListener('dragend', endStackDrag, true);
document.addEventListener('drop', () => setTimeout(endStackDrag, 0), true);
// The mouse moving on its own (no events reach the page while something is being dragged) means no drag is on, whatever
// happened to the one that was: redraws never stay held.
document.addEventListener('mousemove', endStackDrag, true);

let slidePointerDrag = false;
let slideDragEndedAt = 0;
// The press on a slide still waiting for its release. A release can be lost (a dialog, the window losing focus); the
// press then stayed armed, and the next click anywhere dropped that slide there instead of sending (Lab, 19 Dec 2026).
let endSlidePress = null;
// A press shorter than this is a click however far the hand moved: it sends the slide and never moves it in the deck.
const SLIDE_DRAG_HOLD_MS = 180;
function wireSlidePointerDrag(card, item, index) {
  card.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || slidePointerDrag) return;
    endSlidePress?.();
    const grid = card.parentElement;
    if (!grid) return;
    const startX = e.clientX, startY = e.clientY, pressedAt = Date.now();
    let dragging = false, ghost = null, x = startX, y = startY, timer = null, slot = null;
    const scroller = (() => {
      let el = grid;
      while (el && !(el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
      return el;
    })();
    const place = () => {
      if (ghost) { ghost.style.left = (x + 12) + 'px'; ghost.style.top = (y + 12) + 'px'; }
      // Only over the list as it is visible: a pointer over the media bin or elsewhere drops nothing, and the line
      // never runs past the visible part of the list.
      const view = (scroller || grid).getBoundingClientRect();
      const gr = grid.getBoundingClientRect();
      const left = Math.max(view.left, gr.left), right = Math.min(view.right, gr.right);
      const top = Math.max(view.top, gr.top), bottom = Math.min(view.bottom, gr.bottom);
      if (x < left || x > right || y < top || y > bottom) {
        slot = null; hideMediaDropLine();
        return;
      }
      slot = dropSlot(grid, '.svc-slide', x, y);
      const l = slot.line, x0 = Math.max(l.x, left), y0 = Math.max(l.y, top);
      const x1 = Math.min(l.x + l.w, right), y1 = Math.min(l.y + l.h, bottom);
      if (x1 <= x0 || y1 <= y0) { hideMediaDropLine(); return; }
      showMediaDropLine({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    };
    const begin = () => {
      dragging = true;
      slidePointerDrag = true;
      card.classList.add('svc-item-dragging');
      const preview = card.querySelector('.svc-slide-preview') || card;
      ghost = preview.cloneNode(true);
      ghost.style.cssText = 'position:fixed;z-index:10001;pointer-events:none;opacity:.85;width:' + Math.min(220, preview.getBoundingClientRect().width) + 'px;box-shadow:0 8px 24px rgba(0,0,0,.5);border-radius:6px;';
      document.body.appendChild(ghost);
      document.body.style.userSelect = 'none';
      timer = setInterval(() => {
        if (!scroller) return;
        const r = scroller.getBoundingClientRect();
        const step = y < r.top + 48 ? -14 : y > r.bottom - 48 ? 14 : 0;
        if (step) { scroller.scrollTop += step; place(); }
      }, 30);
      place();
    };
    const finish = (commit) => {
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onCancel, true);
      document.removeEventListener('keydown', onKey, true);
      if (endSlidePress === onCancel) endSlidePress = null;
      if (!dragging) return;
      clearInterval(timer);
      ghost?.remove();
      document.body.style.userSelect = '';
      card.classList.remove('svc-item-dragging');
      hideMediaDropLine();
      // The release also clicks the card, which would send the slide: swallow that one click.
      slideDragEndedAt = Date.now();
      slidePointerDrag = false;
      if (commit && slot) moveDeckSlide(item, index, slot.index);
      if (stackRedrawWaiting) { stackRedrawWaiting = false; renderStack(); }
    };
    const onMove = (ev) => {
      // No button held: the release never reached the page, so this press is over and nothing moves.
      if (!(ev.buttons & 1)) { finish(false); return; }
      x = ev.clientX; y = ev.clientY;
      if (!dragging) {
        if (Date.now() - pressedAt < SLIDE_DRAG_HOLD_MS || Math.hypot(x - startX, y - startY) < 6) return;
        begin();
      }
      ev.preventDefault();
      place();
    };
    // It lands where it is let go, not at the last move seen before that.
    const onUp = (ev) => {
      if (dragging) { x = ev.clientX; y = ev.clientY; place(); }
      finish(true);
    };
    const onCancel = () => finish(false);
    endSlidePress = onCancel;
    const onKey = (ev) => { if (ev.key === 'Escape') finish(false); };
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onCancel, true);
    document.addEventListener('keydown', onKey, true);
  });
}

// A deck just opened starts at its top: the list is scrolled so its header sits at the top of the view, instead of
// wherever the old scroll position (of the deck that closed) landed. Scrolls the one list, never the page.
function alignCardTop(id) {
  const host = document.getElementById('svc-stack-list');
  const card = host && [...host.querySelectorAll('.svc-card')].find(c => c.dataset.id === id);
  if (card) host.scrollTop += card.getBoundingClientRect().top - host.getBoundingClientRect().top;
}

function renderStack() {
  keepOpenSections();
  if (stackDragging || slidePointerDrag) { stackRedrawWaiting = true; return; }
  const host = document.getElementById('svc-stack-list');
  if (!host) return;
  const outerScroll = host.scrollTop;

  const items = service ? service.items : [];
  if (!items.length) {
    host.innerHTML = '<div class="svc-empty">Nothing in this playlist yet.</div>';
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'modal-btn primary svc-empty-primary';
    add.textContent = 'Add a song or slides';
    add.addEventListener('click', (e) => {
      e.stopPropagation();   // the menu it opens would close again on this same click
      openAddContentPopover(add);
    });
    host.appendChild(add);
    return;
  }

  // Only the sections and slides that changed are drawn again (keyed_list.js).
  const cards = KairoKeyedList.draw(host, items.map((item, idx) => ({
    id: item.id, of: item, key: sectionKey(item, idx), make: (was) => sectionCard(item, idx, was),
  })));
  items.forEach((item, idx) => { if (expanded.has(item.id)) drawSlides(cards[idx].querySelector('.svc-card-body'), item); });
  moveLiveMarks();
  // A freshly-expanded card would otherwise render at the CSS default
  // (Grid, 190px) until the next unrelated Grid/List/slider interaction.
  // Must run BEFORE the scroll restore below: toggling Grid<->List changes
  // each card's height (list mode stacks slides in one column instead of
  // side-by-side), and doing that *after* setting scrollTop let the
  // browser's scroll-anchoring "helpfully" shift the restored position to
  // compensate for the layout change — the exact cause of the stack
  // visibly jumping on every send.
  // applyView() (below) also repaints every tagged thumbnail — see its
  // own comment — now that every card is attached and it has set each
  // grid's real --svc-card width.
  applyView(false);
  host.scrollTop = outerScroll;
  repaintSlidePreviews();   // after the scroll is back, so the slides on view are the ones painted
}

// Everything a section's card shows, apart from its slides.
function sectionKey(item, idx) {
  return JSON.stringify([idx, item.type, item.title, !!item.auto, expanded.has(item.id), item.id === activeItemId]);
}

// The slides of an open section. A card whose slide, look, notes and place are as they were stays; one that is drawn again
// for its place alone (a slide added, deleted or moved before it) keeps its painted picture.
function drawSlides(body, item) {
  const slides = slidesFor(item);
  if (!slides.length) {
    body.innerHTML = '<div class="svc-empty-sm">No slides yet — Edit to add content.</div>';
    // Still a valid drop target — an empty announcement deck is the
    // MOST likely case someone's about to build by dragging images in.
    if (item.type === 'slides') wireMediaBinDropTarget(body.firstElementChild, item);
    return;
  }
  let grid = body.querySelector(':scope > .svc-slides-grid, :scope > .svc-slides-text');
  if (!grid) {
    grid = document.createElement('div');
    if (item.type === 'slides') wireMediaBinDropTarget(grid, item);
    body.replaceChildren(grid);
  }
  // The fit marks are measured from the words, so they are checked again once a late font has arrived.
  const view = slideView(), screens = fitScreensKey() + fontsArrived;
  grid.className = view === 'text' ? 'svc-slides-text' : 'svc-slides-grid';
  const cards = KairoKeyedList.draw(grid, slides.map((s, i) => {
    const picture = JSON.stringify(slidePicture(item, s, i));
    return {
      id: i, of: item,
      key: JSON.stringify([view, s, item.fit, !!item.songBank, window.KairoServiceLogic.slideSeconds(item, s, i)]) + picture + screens,
      make: (_was, spare) => {
        const card = slideCard(item, s, i), preview = card.querySelector('.svc-slide-preview');
        if (!preview.__pendingPaint) return card;
        card.__picture = picture;
        const twin = [...spare].find(c => c.__picture === picture);
        if (!twin) return card;
        const painted = twin.querySelector('.svc-slide-preview');
        twin.__picture = null;
        painted.__pendingPaint = preview.__pendingPaint;
        preview.replaceWith(painted);
        return card;
      },
    };
  }));
  cards.forEach((card, i) => markSlidePicked(card, slides[i], i));
}
// Selected, or holding the words searched for: marks put on a card as it stands.
function markSlidePicked(card, s, i) {
  card.classList.toggle('selected', isSlideSelected(i));
  card.classList.toggle('search-match', !!slideSearchQuery && (s.text || '').toLowerCase().includes(slideSearchQuery));
}

// `was`: the card this section had. Its slides move over when they are still of the same kind.
function sectionCard(item, idx, was) {
  const isOpen = expanded.has(item.id);
  const card = document.createElement('div');
  card.className = 'svc-card' + (isOpen ? ' open' : '') + (item.id === activeItemId ? ' active' : '');
  card.dataset.id = item.id;
  // Confirmed by isolation test: native HTML5 drag-and-drop was the
  // top-bar-disappearing bug's trigger (see the matching comment on the
  // sidebar row above). draggable is only switched on for the duration of
  // a press on the grip below, not permanently on the whole card.
  card.draggable = false;

  const head = document.createElement('div');
  head.className = 'svc-card-head';

  const grip = document.createElement('span');
  grip.className = 'svc-card-grip';
  grip.innerHTML = `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"><line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/></svg>`;
  grip.addEventListener('mousedown', () => { card.draggable = true; });
  card.addEventListener('mouseup', () => { card.draggable = false; });

  const chevron = document.createElement('button');
  chevron.className = 'svc-card-chevron';
  chevron.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><polyline points="6 9 12 15 18 9"/></svg>`;
  chevron.title = isOpen ? 'Collapse' : 'Expand';
  chevron.addEventListener('click', (e) => {
    // Without this the click bubbles to the head's own toggle handler below,
    // firing twice per click and cancelling itself out — the chevron looked
    // unresponsive when in fact it was toggling and un-toggling in one go.
    e.stopPropagation();
    if (expanded.has(item.id)) expanded.delete(item.id); else expandOnly(item.id);
    renderStack();
    if (expanded.has(item.id)) alignCardTop(item.id);
  });

  const num = document.createElement('span');
  num.className = 'svc-card-num';
  num.textContent = idx + 1;

  // Read-only here — renaming happens exactly one place: the sidebar row
  // (double-click), not the stack accordion and not the Slides tab card.
  // No click guard either — clicking the title is just clicking the
  // header, same as clicking anywhere else in it (toggles the chevron).
  const title = document.createElement('span');
  title.className = 'svc-card-title';
  title.textContent = item.title || '(untitled)';
  title.title = item.title || '';   // the whole title, when the header can only show part of it

  head.appendChild(chevron);
  head.appendChild(grip);
  head.appendChild(num);
  head.appendChild(title);
  // Theme / Full-scale edit / Quick edit / Remove section used to
  // be four separate icon-only buttons crammed into this header. Right-
  // clicking the head already opens openItemContextMenu (below) with
  // Theme/Delete — this labeled "Actions" button is the same menu (now
  // also carrying Full-scale edit/Quick edit), just with a visible,
  // discoverable trigger instead of relying on an undiscoverable
  // right-click for an operator who's never found it.
  const moreBtn = document.createElement('button');
  moreBtn.className = 'svc-card-icon-btn svc-card-actions-btn';
  moreBtn.title = 'More actions';
  moreBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg><span>Actions</span>`;
  moreBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openItemContextMenu(e.clientX, e.clientY, item, title, moreBtn);
  });
  // One Auto-Deploy switch per file (deck, song or hymn), beside Actions: the file's only control. On, the file is a
  // candidate: a slide of it that Kairo hears goes up by itself with no click, and the file is then followed. Off, it
  // never moves by itself and a slide heard is offered in Possible Matches.
  if (item.type === 'song' || item.type === 'slides') {
    const sw = document.createElement('span');
    sw.className = 'svc-auto-switch in-head' + (item.auto ? ' on' : '');
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', String(!!item.auto));
    sw.setAttribute('aria-label', 'Follow speaker: show this file by itself when it is heard');
    sw.tabIndex = 0;
    sw.innerHTML = '<span class="svc-auto-knob"></span><span class="svc-auto-text">Follow speaker</span>';
    const paintSwitch = () => {
      sw.classList.toggle('on', !!item.auto);
      sw.setAttribute('aria-checked', String(!!item.auto));
      sw.title = item.auto
        ? 'On: when Kairo hears a slide of this file it goes up by itself, and Kairo follows the speaker through the file. Click to turn off.'
        : 'Off: this file never moves by itself. A slide of it that Kairo hears is offered in Possible Matches. Turn on to let it.';
    };
    paintSwitch();
    const flip = (e) => { e.stopPropagation(); e.preventDefault(); setItemAuto(item, !item.auto); paintSwitch(); };
    sw.addEventListener('click', flip);
    sw.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') flip(e); });
    head.appendChild(sw);
  }
  head.appendChild(moreBtn);

  head.addEventListener('click', () => {
    activeItemId = item.id;
    if (expanded.has(item.id)) expanded.delete(item.id); else expandOnly(item.id);
    renderStack(); renderSidebar();
    if (expanded.has(item.id)) alignCardTop(item.id);
  });
  head.addEventListener('contextmenu', (e) => {
    if (e.target.closest('input,button')) return;
    e.preventDefault();
    openItemContextMenu(e.clientX, e.clientY, item, title, head);
  });

  card.appendChild(head);

  if (isOpen) {
    const body = was?.querySelector('.svc-card-body');
    if (body && was.__drawn.of === item && body.dataset.type === item.type) card.appendChild(body);
    else card.appendChild(Object.assign(document.createElement('div'), { className: 'svc-card-body' })).dataset.type = item.type;
  }

  // Reorder by dragging the grip (draggable is only switched on for the
  // duration of a press on it — see the grip's mousedown listener above).
  card.addEventListener('dragstart', (e) => {
    if (e.target.closest('input,button,textarea')) { e.preventDefault(); return; }
    dragItemId = item.id;
    card.classList.add('svc-item-dragging');
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', item.id); } catch {}
  });
  card.addEventListener('dragend', () => {
    dragItemId = null;
    document.querySelectorAll('.svc-card').forEach(c => {
      c.classList.remove('svc-item-dragging', 'svc-drop-before', 'svc-drop-after');
      c.draggable = false;
    });
  });
  card.addEventListener('dragover', (e) => {
    if (!dragItemId || dragItemId === item.id) return;
    e.preventDefault();
    const r = card.getBoundingClientRect();
    const after = (e.clientY - r.top) > r.height / 2;
    card.classList.toggle('svc-drop-after', after);
    card.classList.toggle('svc-drop-before', !after);
  });
  card.addEventListener('dragleave', () => card.classList.remove('svc-drop-before', 'svc-drop-after'));
  card.addEventListener('drop', (e) => {
    e.preventDefault();
    const after = card.classList.contains('svc-drop-after');
    card.classList.remove('svc-drop-before', 'svc-drop-after');
    moveItem(dragItemId, item.id, after);
  });

  return card;
}

// Swaps a title label for an inline input, in place — same rename gesture
// as the playlist switcher's startRenamingSwitcher(), just reusable for any
// item title (stack accordion cards and sidebar rows both use this).
function startRenamingItemTitle(titleEl, item, onCommit) {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = titleEl.className;
  input.value = item.title || '';
  titleEl.replaceWith(input);
  input.focus();
  input.select();

  let settled = false;
  // The label goes back in its place: a redraw leaves a card alone when its title is still the same.
  const commit = () => {
    if (settled) return;
    settled = true;
    item.title = input.value.trim() || item.title;
    input.replaceWith(titleEl);
    saveService();
    onCommit();
  };
  input.addEventListener('click', e => e.stopPropagation());
  input.addEventListener('blur', commit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commit(); }
    else if (e.key === 'Escape') { e.preventDefault(); settled = true; input.replaceWith(titleEl); onCommit(); }
  });
}
// Destructive actions get an explicit confirm step — a stray click on a
// small "×" shouldn't be able to drop a section with no way back.
// `offerDefault`: the items have a copy in Default, so the operator is asked whether it goes too
// (unticked: only this playlist's copy is deleted). onConfirm gets { alsoDefault }.
function confirmDeletePopover(anchor, message, onConfirm, { offerDefault = false, checkLabel = '' } = {}) {
  openPopover(anchor, (pop) => {
    pop.classList.add('svc-popover-wide');
    const msg = document.createElement('div');
    msg.className = 'svc-popover-hint';
    msg.textContent = message;
    pop.appendChild(msg);
    let also = null;
    if (offerDefault || checkLabel) {
      const label = document.createElement('label');
      label.className = 'svc-popover-check';
      also = document.createElement('input');
      also.type = 'checkbox';
      label.append(also, document.createTextNode(` ${checkLabel || 'Also delete from Default'}`));
      pop.appendChild(label);
    }

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:6px;margin-top:8px;';
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'modal-btn secondary';
    cancelBtn.style.cssText = 'flex:1;justify-content:center;';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', closePopover);
    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'modal-btn primary ts-danger-btn';
    deleteBtn.style.cssText = 'flex:1;justify-content:center;';
    deleteBtn.textContent = 'Delete';
    deleteBtn.addEventListener('click', () => { const alsoDefault = !!(also && also.checked); closePopover(); onConfirm({ alsoDefault, checked: alsoDefault }); });
    row.appendChild(cancelBtn); row.appendChild(deleteBtn);
    pop.appendChild(row);
  });
}

// ── Is the slide built so every screen can show it? (slide_fit_logic.js) An attention icon by its number, saying where not. ──
let fitScreensNow = null;
function fitScreens() {
  if (fitScreensNow) return fitScreensNow;
  const SC = window.KairoScreens, modes = outputModeMap(), fits = outputFitMap();
  const list = SC.fromSettings(settings, typeof cachedScreens !== 'undefined' ? cachedScreens : [], typeof PRIMARY_DISPLAY !== 'undefined' ? PRIMARY_DISPLAY : null);
  const styles = outputStyleMap();
  fitScreensNow = list.filter(x => x.kind !== 'stage' && x.shows.layers.slide !== false)
    .map(x => Object.assign({ name: x.name, words: (styles[x.id] || {}).words || null, textOnly: modes[x.id] === 'text', cover: fits[x.id] === 'cover' }, SC.wordsSize((settings.screenSetup || {})[x.id], x.size.width, x.size.height)));
  setTimeout(() => { fitScreensNow = null; }, 0);   // one reading serves a whole deck of cards
  return fitScreensNow;
}
// The screens the marks are checked against, as text. Before the outputs are known there are none, and no marks either.
function fitScreensKey() {
  try { return JSON.stringify(fitScreens()); } catch { return ''; }
}
const wordWidths = new Map();
let wordPen = null;
function wordWidth(word, font) {
  const face = `${font.italic ? 'italic ' : ''}${font.weight || 400} 100px ${textFontFamilyCss(font)}`, said = font.transform === 'uppercase' ? word.toUpperCase() : word, key = `${face}|${said}`;
  if (!wordWidths.has(key)) {
    if (wordWidths.size > 20000) wordWidths.clear();
    wordPen = wordPen || document.createElement('canvas').getContext('2d');
    wordPen.font = face;
    wordWidths.set(key, wordPen.measureText(said).width);
  }
  return wordWidths.get(key);
}
// A slide to try a screen's style on while nothing is up: the open deck's or song's first with something on it, else the
// playlist's. Told the way an output tells what it shows (display.html KairoOutputNow). Null: no slides.
function sampleSlide() {
  const fits = (i) => i && (i.type === 'slides' || i.type === 'song');
  const items = (service && service.items) || [], open = items.find(i => i.id === activeItemId);
  for (const item of [open, ...items].filter(fits)) {
    const all = slidesFor(item), i = all.findIndex(s => s.image || shownText(s) || (s.layers || []).some(l => l.type !== 'background'));
    if (i < 0) continue;
    const s = all[i];
    // An item on the output's own theme has none here: each screen draws it in its own.
    const look = s.image ? null : s.isScene || item.themeId || slideThemeIdOf(item, i) ? slideLook(item, s, i) : undefined;
    return { look, image: s.image || null, style: s.isScene ? {} : item.slideStyles?.[i] || {}, white: false, verseText: shownText(s), referenceText: '', translatedText: '', timerText: '' };
  }
  return null;
}
const FIT_ICON = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5 2.5 20h19L12 3.5Z"/><path d="M12 10v4.5M12 17.4v.1"/></svg>';
const fitLine = (x) => (x.screen ? `${x.screen}: ${x.why}` : x.why);
function markSlideFit(card) {
  const { item, s, i } = card.__fit;
  let found = [];
  try {
    found = window.KairoSlideFit.check({ look: s.image ? null : slideLook(item, s, i), image: s.image, style: s.isScene ? {} : item.slideStyles?.[i] || {}, content: { verseText: shownText(s), referenceText: s.reference || '' } }, fitScreens(), wordWidth);
  } catch (err) { console.warn('[Slides] Could not check the slide against the screens:', err && err.message); }
  card.querySelector('.svc-fit-mark')?.remove();
  if (!found.length) return;
  const mark = document.createElement('span');
  mark.className = 'svc-fit-mark';
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', `May not display as designed. ${found.map(fitLine).join('. ')}`);
  mark.innerHTML = FIT_ICON;
  mark.addEventListener('mouseenter', () => showFitTip(mark, found));
  mark.addEventListener('mouseleave', hideFitTip);
  card.querySelector('.svc-slide-label').appendChild(mark);
}
// How many slides of the open playlist come out too small to read on a screen with these words settings (Style this
// screen's text box), so the box can be set where it is set rather than found on the wall (owner, 19 Dec 2026).
function slidesTooSmallIn(words, size) {
  const screen = Object.assign({ name: 'here', words: words || null, textOnly: false, cover: false }, size || {});
  let small = 0, all = 0;
  for (const item of (service ? service.items : [])) {
    if (item.type === 'timer') continue;
    slidesFor(item).forEach((s, i) => {
      if (s.image || !String(shownText(s) || '').trim()) return;
      all++;
      try {
        const found = window.KairoSlideFit.check({ look: slideLook(item, s, i), style: s.isScene ? {} : item.slideStyles?.[i] || {}, content: { verseText: shownText(s), referenceText: s.reference || '' } }, [screen], wordWidth);
        if (found.some(x => x.screen && /too small to read/.test(x.why))) small++;
      } catch { /* not measurable: left out */ }
    });
  }
  return { small, all };
}
// The note beside the icon, at once (a browser's own tooltip takes a second and would say the card's).
let fitTip = null, fitTitle = null;
function showFitTip(mark, found) {
  hideFitTip();
  const card = mark.closest('.svc-slide'), label = mark.closest('.svc-slide-label');
  fitTitle = [[card, card.title], [label, label.title]];
  fitTitle.forEach(([n]) => n.removeAttribute('title'));
  fitTip = document.createElement('div');
  fitTip.className = 'svc-fit-tip';
  fitTip.setAttribute('role', 'tooltip');
  fitTip.appendChild(Object.assign(document.createElement('b'), { textContent: 'May not display as designed' }));
  found.forEach(x => { const p = document.createElement('p'); if (x.screen) p.append(Object.assign(document.createElement('span'), { textContent: `${x.screen}: ` })); p.append(`${x.why}.`); fitTip.appendChild(p); });
  document.body.appendChild(fitTip);
  const r = mark.getBoundingClientRect(), t = fitTip.getBoundingClientRect();
  fitTip.style.left = `${Math.max(8, Math.min(innerWidth - t.width - 8, r.left + r.width / 2 - t.width / 2))}px`;
  fitTip.style.top = `${r.top - t.height - 8 < 8 ? r.bottom + 8 : r.top - t.height - 8}px`;
  window.addEventListener('scroll', hideFitTip, { capture: true, once: true });
}
function hideFitTip() {
  if (fitTip) fitTip.remove();
  if (fitTitle) fitTitle.forEach(([n, title]) => { n.title = title; });
  fitTip = fitTitle = null;
}
// A screen's text area, shape or layers changed: the cards on show are checked again.
function refreshSlideFit() {
  fitScreensNow = null; hideFitTip();
  document.querySelectorAll('.svc-slide').forEach(c => { if (c.__fit) markSlideFit(c); });
}

// The marks of the slide on screen: its edge, the LIVE tag, and how long it has left under its picture.
function markCardLive(card, key) {
  card.classList.add('live');
  const left = advanceProgress(key);
  if (left) {
    const bar = Object.assign(document.createElement('i'), { className: 'svc-slide-clock' });
    bar.style.animationDuration = `${left.ms}ms`;
    bar.style.animationDelay = `-${left.elapsed}ms`;   // a redraw picks up where the clock is
    card.insertBefore(bar, card.querySelector('.svc-slide-label'));
  }
  card.appendChild(Object.assign(document.createElement('span'), { className: 'svc-live-tag', textContent: 'LIVE' }));
}
// Another slide went up: only the marks move. Redrawing every card of a long deck held the app up at each slide, and for
// seconds on a computer busy listening (church PC, 20 Dec 2026).
function moveLiveMarks() {
  if (stackDragging || slidePointerDrag) { stackRedrawWaiting = true; return; }
  document.querySelectorAll('#svc-stack-list .svc-slide.live').forEach(card => {
    card.classList.remove('live');
    card.querySelectorAll(':scope > .svc-live-tag, :scope > .svc-slide-clock').forEach(x => x.remove());
  });
  if (!liveSlideKey) return;
  const at = liveSlideKey.lastIndexOf(':');
  const card = document.querySelector(`#svc-stack-list .svc-card[data-id="${CSS.escape(liveSlideKey.slice(0, at))}"] .svc-slide[data-index="${liveSlideKey.slice(at + 1)}"]`);
  if (card) markCardLive(card, liveSlideKey);
}

function slideCard(item, s, i) {
  const card = document.createElement('button');
  const isLive = liveSlideKey === `${item.id}:${i}`;
  card.className = 'svc-slide';
  markSlidePicked(card, s, i);
  card.dataset.index = i;
  card.title = 'Send to all outputs';

  const textMode = slideView() === 'text';
  const preview = document.createElement('div');
  preview.className = 'svc-slide-preview';
  if (textMode) {
    // Words only: no thumbnail is painted, so a long deck opens at once and every slide reads in one look.
    card.classList.add('svc-slide-text');
    preview.classList.add('svc-slide-textbody');
    preview.textContent = !s.text && (s.image || s.layers?.some(l => l.type === 'image') || hasAddedPicture(item.slideStyles?.[i])) ? '(picture)' : String(s.text || '').replace(/\n+/g, '\n').trim();
  } else if (s.image) {
    preview.style.backgroundImage = cssUrl(window.kairoSmall(s.image, 480));
    preview.classList.add('is-image');
    // Wins over .is-image's hardcoded `background-size: cover` (styles.css)
    // — background-size has no 'fill' keyword, unlike object-fit, so 'fill'
    // needs the explicit 100%/100% translation (same idiom Theme Studio's
    // own layer rendering already uses).
    preview.style.backgroundSize = item.fit === 'fill' ? '100% 100%' : (item.fit || 'contain');
  } else {
    // Same theme-layer renderer the full-edit canvas uses — the thumbnail
    // is just a smaller container, and the layout math is percentage-based
    // so it scales down correctly without any special-casing here... but
    // only once `preview` is actually attached to the document AND
    // applyView() has set its grid's real --svc-card width. Neither is
    // true yet at this exact point (this card hasn't been appended to the
    // live list, and applyView() runs once at the end of renderStack, not
    // per-card) — clientWidth reads 0 on a detached/unstyled element, so
    // paintLookLayers' scale calc always fell back to its hardcoded 640px
    // guess instead of this card's real (often much smaller) width,
    // rendering every thumbnail's text far too large regardless of the
    // size slider. Tag it and let renderStack's final pass (after
    // everything is attached and sized) do the actual paint — deferring
    // via requestAnimationFrame/setTimeout instead would silently stop
    // firing at all while the window is minimized/backgrounded, which is
    // worse than the original bug.
    preview.__pendingPaint = { item, s, i };
  }

  // Under the picture, never on it: a badge over the slide covered its words.
  const label = document.createElement('div');
  label.className = 'svc-slide-label';
  // Show the real section label (Verse/Chorus/Bridge/etc — from import
  // detection or the operator's own click-to-cycle edit) when this slide
  // has one, instead of always just the bare index. Real gap: this grid
  // is where an operator actually browses a song's slides (the usual
  // slide-library convention of labeling each slide),
  // but the label was previously only ever surfaced on the LIVE preview
  // badge for whichever slide happens to be on air — nowhere in the
  // browsing view itself. `b.label` falls back to a generic `Slide N`
  // string (see slidesFor) when nothing real was ever set, so exclude
  // that shape and fall back to the plain numeral exactly as before.
  // songBank distinguishes a real song (with genuine Verse/Chorus/Bridge
  // structure) from an imported deck that merely reuses the song type's
  // linesPerSlide chunking machinery internally (see confirmAddConfirm's
  // "Custom lines" import mode) — that import's single block is just
  // labelled with the deck's own title, not a real song section, so it
  // shouldn't get the colored section highlight below (same distinction
  // typeLabel() above already draws for the sidebar's type text).
  // A bare part number ("2", an unnamed stanza's second slide) is no section name: the card says the deck's own slide number.
  const isSection = (sl) => item.type === 'song' && item.songBank && sl?.label && !/^slide\s+\d+$/i.test(sl.label) && !/^\d+$/.test(sl.label.trim());
  const realLabel = isSection(s) ? s.label : null;
  // The slide's place in the deck is written "#2", never "2.": a slide's own words often carry a number
  // that looks just like it (a verse number "48.", a list's "2."), and the two must not read alike.
  label.textContent = realLabel || `#${i + 1}`;
  label.title = realLabel ? `${realLabel} (slide ${i + 1})` : `Slide ${i + 1} in this deck`;
  // Owner: "it needs a color shading with a frame around it to make the
  // user see it in first glance" — a plain-text label was easy to miss
  // among the thumbnails. Same color palette as the live-screen operator
  // badge, so Verse/Chorus/Bridge/etc read as a real category, not just
  // more dim text.
  const secCls = realLabel ? sectionTypeClass(realLabel) : null;
  if (secCls) {
    // A line in the section's colour along the picture's foot, and under it "1 • Verse 1": the group's word picks the
    // colour, its number the shade (Verse 1 / 2 / 3, Chorus).
    const group = realLabel.split(' \u00b7 ')[0].trim();
    label.textContent = '';
    label.append(Object.assign(document.createElement('b'), { textContent: String(i + 1) }),
      Object.assign(document.createElement('i'), { className: 'svc-sec-dot' }),
      Object.assign(document.createElement('span'), { textContent: group }));
    label.dataset.shade = card.dataset.shade = String(sectionShade(group));
    label.classList.add('sec-labeled', secCls);
    card.classList.add('sec-labeled', secCls);   // the colour line along the picture's foot
  }
  // A song section's label is a coloured bar under the picture, as ProPresenter shows it; a bare slide number is a
  // quiet caption in the same place.
  const secs = window.KairoServiceLogic.slideSeconds(item, s, i);
  if (secs) label.appendChild(Object.assign(document.createElement('em'), { className: 'svc-slide-secs', textContent: `${secs} s` }));
  card.appendChild(preview);
  card.appendChild(label);
  card.__fit = { item, s, i };
  markSlideFit(card);
  if (isLive) markCardLive(card, `${item.id}:${i}`);
  // Cmd/Ctrl+Click toggle / Shift+Click range-select, same gesture as the
  // sidebar and Quick Edit. A plain click sends the slide as before, after
  // clearing any existing selection in place (no full renderStack rebuild
  // needed just for that).
  card.addEventListener('click', (e) => {
    if (Date.now() - slideDragEndedAt < 300) return;   // the release of a drag, not a click
    if (e.metaKey || e.ctrlKey || e.shiftKey) {
      handleSlideRowClick(i, e, renderStack);
      return;
    }
    if (selectedSlideIndices.size) {
      clearSlideSelection();
      document.querySelectorAll('.svc-slide.selected').forEach(c => c.classList.remove('selected'));
    }
    sendSlide(item, i);
  });
  // One menu for the card, opened by right-click and by the ⋯ button on the card.
  const openCardMenu = (x, y) => {
    const sections = [];
    // Design/Theme were only ever reachable for the WHOLE item
    // (openItemContextMenu, the sidebar/stack-head menu) — a slide's own
    // right-click had Duplicate/Copy/Paste/Delete but no way to actually
    // style it or re-theme it without leaving to find that other menu.
    // Both jump straight to THIS slide (index i), not always slide 0.
    sections.push([
      { label: 'Edit text', onClick: () => openFullEdit(item.id, i) },
      { label: 'Design', onClick: () => window.KairoItemStyleEditor?.open?.(item.id, i) },
      (() => {
        // Right-clicking inside a multi-slide selection re-themes the whole
        // selection; otherwise just this slide. Songs and other items keep
        // one theme for the whole item.
        const many = hasSlideThemes(item) && selectedSlideIndices.size > 1 && selectedSlideIndices.has(i);
        const idx = many ? [...selectedSlideIndices].sort((a, b) => a - b) : [i];
        return { label: many ? `Theme (${idx.length} slides)` : 'Theme', theme: true, beside: () => openThemePopover(card, item, hasSlideThemes(item) ? { slideIndices: idx } : {}) };
      })(),
      ...(item.type === 'slides' && window.KairoSermonSlides ? [{ label: selectedSlideIndices.size > 1 && selectedSlideIndices.has(i) ? `Style (${selectedSlideIndices.size} slides)` : 'Style', beside: () => openDesignPopover(card, item, { slideIndices: selectedSlideIndices.size > 1 && selectedSlideIndices.has(i) ? [...selectedSlideIndices].sort((a, b) => a - b) : [i] }) }] : []),
    ]);
    if (canTime(item)) {
      const indices = selectedSlideIndices.size > 1 && selectedSlideIndices.has(i) ? [...selectedSlideIndices].sort((a, b) => a - b) : [i];
      sections[0].push({ label: indices.length > 1 ? `Timer (${indices.length} slides)` : 'Slide timer', beside: () => openTimerPopover(card, item, { indices }) });
    }
    if (s.image) sections.push([{ label: 'Fit mode', submenu: fitModeMenuItems(item) }]);
    if (window.KairoLighting?.available()) sections.push([{ label: 'Lights', submenu: window.KairoLighting.menuItems(item, i) }]);
    if (window.KairoMidiOut?.available()) sections.push([{ label: 'MIDI', submenu: window.KairoMidiOut.menuItems(item, i) }]);
    // Real gap: a song's section label (Verse/Chorus/Bridge/etc) was only
    // ever settable via the operator's own live-preview badge — cycling
    // through SECTION_CYCLE one click at a time, and only once THIS exact
    // slide happened to be live. An operator browsing/prepping the song
    // ahead of time (this grid, not yet on air) had no way to set it at
    // all. Direct pick here, same underlying block.label write-through.
    if (item.type === 'song' && s.blockIndex != null) {
      sections.push([{ label: 'Section', submenu: sectionMenuItems(item, s, i) }]);
    }
    const editGroup = [];
    if (canDuplicateSlide(item, s)) {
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
    sections.push([{ label: 'Delete this slide', danger: true, onClick: () => deleteFlowSlideOrSong(item, i, s) }]);
    openContextMenu(x, y, sections);
  };
  card.addEventListener('contextmenu', (e) => { e.preventDefault(); openCardMenu(e.clientX, e.clientY); });
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'svc-slide-more';
  more.title = 'Slide options';
  more.setAttribute('aria-label', `Slide ${i + 1} options`);
  more.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></svg>';
  more.addEventListener('click', (e) => {
    e.stopPropagation();   // a menu, not a send
    const r = more.getBoundingClientRect();
    openCardMenu(r.left, r.bottom + 2);
  });
  card.appendChild(more);
  // A deck's slides reorder by dragging. Followed with the mouse itself, not the browser's drag and drop: that one
  // started on these cards (they dim) but never reached the drop target in the desktop app (owner, 26 Nov 2026).
  // A press that moves a few pixels is a drag; one that doesn't is still a click that sends the slide.
  if (item.type === 'slides') wireSlidePointerDrag(card, item, i);
  return card;
}
