// ── Item mode's left panel: this item's slides instead of the themes list ──
// Renders into the same #looks-list container renderLooksList() uses — the
// two are mutually exclusive by mode, never both rendered for the same open
// modal, so reusing the element is simpler than adding a parallel one.
// The slide shown last time the list was drawn: a new one is scrolled into view, the same one isn't
// (an edit redraws the list too, and mustn't pull it back from where the operator scrolled it).
let tsListedSlide = null;
// The slide being edited, redrawn in the side list as it is edited (not once the edit is saved): painted from the
// canvas's own look, which already holds every change. Coalesced to one repaint a frame.
let tsThumbFrame = 0;
// The time a timer's small slides show: what it would start from, else a sample.
const timerSampleFor = (item) => (item.type === 'timer' ? configuredTimerText(item) || PREVIEW_TIMER_SAMPLE : '');
function refreshItemSlideThumb() {
  if (tsThumbFrame) return;
  tsThumbFrame = requestAnimationFrame(() => {
    tsThumbFrame = 0;
    if (tsMode !== 'item' || !tsItemCtx || !activeLook || !window.KairoService) return;
    const row = document.getElementById('looks-list')?.children[tsItemCtx.slideIndex];
    const thumb = row?.querySelector('.ts-item-slide-thumb');
    const { item, slideIndex } = tsItemCtx;
    const s = window.KairoService.slidesFor(item)[slideIndex];
    if (!thumb || !s || s.image) return;
    window.KairoService.paintLookLayers(thumb, activeLook, {}, { song: item.type === 'song', verseText: s.text, referenceText: s.reference || '', translatedText: '', timerText: timerSampleFor(item) }, { hideReference: true });
    const label = document.createElement('span');
    label.className = 'ts-item-slide-label';
    label.textContent = String(slideIndex + 1) + '.';
    thumb.appendChild(label);
    window.KairoService.markClipped(thumb);
  });
}
function renderItemSlidesList() {
  const el = document.getElementById('looks-list');
  if (!el || !tsItemCtx || !window.KairoService) return;
  refreshSermonPane();
  el.innerHTML = '';
  const { item, slideIndex, baseLook } = tsItemCtx;
  const slides = window.KairoService.slidesFor(item);
  slides.forEach((s, i) => {
    const row = document.createElement('div');
    row.className = 'ts-item-slide-row'
      + (i === slideIndex ? ' active' : '')
      + (window.KairoService.isSlideSelected(i) ? ' selected' : '');

    const thumb = document.createElement('div');
    thumb.className = 'ts-item-slide-thumb';
    if (s.image) {
      thumb.style.backgroundImage = cssUrl(s.image);
      thumb.style.backgroundSize = 'cover';
      thumb.style.backgroundPosition = 'center';
    } else {
      // paintLookLayers reads host.clientWidth to compute its scale — thumb
      // is still detached here, so clientWidth would read 0 and fall back
      // to a hardcoded 640px guess, rendering text far too large for this
      // 64px-wide thumbnail (same bug already fixed for stack-card previews
      // via __pendingPaint). Tag it and paint in one pass after every row is
      // attached below, instead of forcing a per-thumb synchronous reflow.
      thumb.__pendingPaint = { s, i };
    }
    row.appendChild(thumb);

    // A scene slide's "player" setting — how long the live countdown shows
    // it before advancing to the next one — lives right on its own row,
    // the same place slide editors keep a slide's advance timing next to the
    // slide itself rather than in a separate list somewhere else. Timer-
    // specific: a 'slides' item's own scene slides (a ProPresenter import
    // preserved as-authored, see slidesFor's 'slides' case) have no
    // item.scenes array or duration concept at all — s.isScene alone isn't
    // enough to gate this, item.type must be 'timer' too.
    const isTimerScene = item.type === 'timer' && s.isScene;
    if (isTimerScene) {
      const durRow = document.createElement('div');
      durRow.className = 'ts-item-slide-duration';
      // When the countdown sets the pace, a slide's own seconds don't apply.
      const countdownPaced = item.scenePace?.mode === 'countdown';
      if (countdownPaced) durRow.style.display = 'none';
      const durInp = document.createElement('input');
      durInp.type = 'number'; durInp.min = '1';
      durInp.value = s.durationSec || '';
      durInp.title = 'Seconds this slide stays on screen';
      durInp.addEventListener('click', (e) => e.stopPropagation());
      durInp.addEventListener('change', () => {
        const n = parseFloat(durInp.value);
        if (n > 0) { item.scenes[s.sceneIndex].durationSec = Math.round(n); window.KairoService.saveTimerScenes(item); }
      });
      durRow.appendChild(durInp);
      const durLbl = document.createElement('span');
      durLbl.textContent = 's';
      durRow.appendChild(durLbl);
      row.appendChild(durRow);

      const delBtn = document.createElement('button');
      delBtn.className = 'ts-item-slide-delete';
      delBtn.title = 'Delete slide';
      delBtn.innerHTML = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (item.scenes.length <= 1) return; // a timer slide with scenes always keeps at least one
        item.scenes.splice(s.sceneIndex, 1);
        window.KairoService.saveTimerScenes(item);
        if (slideIndex >= item.scenes.length) tsItemCtx.slideIndex = item.scenes.length - 1;
        selectItemSlide(tsItemCtx.slideIndex);
      });
      row.appendChild(delBtn);
    }

    // Cmd/Ctrl+Click toggle / Shift+Click range-select — same gesture as
    // Quick Edit and the Stack/Grid view, via the shared selection state
    // service.js owns. A plain click clears the selection and picks this
    // slide, same as always.
    row.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) {
        window.KairoService.handleSlideRowClick(i, e, renderItemSlidesList);
        return;
      }
      window.KairoService.clearSlideSelection();
      selectItemSlide(i);
    });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      settleItemEdits();
      const sections = [];
      const editGroup = [];
      if (isTimerScene) {
        editGroup.push({ label: 'Duplicate', onClick: () => duplicateTimerScene(item, s.sceneIndex) });
      } else if (window.KairoService.canDuplicateSlide(item, s)) {
        editGroup.push({ label: item.type === 'song' ? 'Duplicate verse' : 'Duplicate', onClick: () => window.KairoService.duplicateSlide(item, i) });
      }
      const selection = window.KairoService.selectedSlideIndices.size
        ? window.KairoService.selectedSlideIndices : new Set([i]);
      if (!isTimerScene && window.KairoService.anySlidesDuplicable(item, selection)) {
        editGroup.push({
          label: selection.size > 1 ? `Copy ${selection.size} slides` : 'Copy',
          onClick: () => window.KairoService.copySlides(item, selection),
        });
      }
      if (!isTimerScene && window.KairoService.slideClipboard && item.type === 'slides') {
        editGroup.push({ label: 'Paste', onClick: () => window.KairoService.pasteSlides(item, i) });
      }
      if (editGroup.length) sections.push(editGroup);
      // Delete was missing entirely from this menu — the Stack/Grid view's
      // own slide right-click (slideCard, service.js) already has it as
      // its own danger-styled section; this thumbnail list had nothing
      // beyond the scene case's small standalone X button, so a regular
      // (non-timer) slide couldn't be deleted from Full-scale edit's own
      // Slides panel at all without leaving to the Stack view first.
      if (isTimerScene) {
        sections.push([{
          label: 'Delete', danger: true, disabled: item.scenes.length <= 1,
          onClick: () => {
            if (item.scenes.length <= 1) return; // always keep at least one
            item.scenes.splice(s.sceneIndex, 1);
            window.KairoService.saveTimerScenes(item);
            if (slideIndex >= item.scenes.length) tsItemCtx.slideIndex = item.scenes.length - 1;
            selectItemSlide(tsItemCtx.slideIndex);
          },
        }]);
      } else {
        sections.push([{
          label: selection.size > 1 ? `Delete ${selection.size} slides` : 'Delete this slide',
          danger: true,
          onClick: () => window.KairoService.bulkDeleteSlides(item, selection),
        }]);
      }
      if (sections.length) window.KairoService.openContextMenu(e.clientX, e.clientY, sections);
    });
    el.appendChild(row);
  });

  // Each thumbnail's number goes on after its paint, which clears the thumbnail. A slide whose words run past a
  // text box is tagged (service.js markClipped).
  const paintThumb = (thumb) => {
    const pending = thumb.__pendingPaint;
    if (pending) {
      const { s, i } = pending;
      // A scene slide has no shared base theme to diff against — its own
      // layers are the whole thing, same as a real theme's are (see
      // buildSyntheticLook's own scenes branch for why editing works the
      // same way). Every other item type keeps the base-theme + per-slide-
      // override painting it always had. `s.layers` (a 'slides' item's own
      // scene slide — see slidesFor's 'slides' case — carries its layers
      // directly, no separate item.scenes array to index into the way Timer
      // needs) is checked first; Timer's own item.scenes lookup is the
      // fallback for its differently-shaped isScene slides.
      const look = s.isScene ? { layers: s.layers || item.scenes?.[s.sceneIndex]?.layers || [] } : i === slideIndex ? baseLook : slideLook(item, s, i);
      const style = s.isScene ? {} : (item.slideStyles?.[i] || {});
      window.KairoService.paintLookLayers(thumb, look, style, {
        song: item.type === 'song', verseText: s.text, referenceText: s.reference || '', translatedText: '', timerText: timerSampleFor(item),
      }, { hideReference: true });
    }
    const label = document.createElement('span');
    label.className = 'ts-item-slide-label';
    label.textContent = String(thumb.__number) + '.';
    thumb.appendChild(label);
    window.KairoService.markClipped(thumb);
  };

  // The slide shown is in view: a sermon deck's contents list (and Next) pick a slide the list may
  // have scrolled past (owner, 15 Nov 2026). Only the list scrolls, only as far as needed, and only
  // when the slide changed.
  const listed = `${item.id}:${slideIndex}`;
  if (listed !== tsListedSlide) {
    tsListedSlide = listed;
    const row = el.children[slideIndex];
    let scroller = el;
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
    if (row && scroller) {
      const r = row.getBoundingClientRect(), s = scroller.getBoundingClientRect();
      if (r.top < s.top) scroller.scrollTop -= s.top - r.top + 8;
      else if (r.bottom > s.bottom) scroller.scrollTop += r.bottom - s.bottom + 8;
    }
  }

  // Painted once the list is where it will stay.
  let list = el;
  while (list && !/auto|scroll/.test(getComputedStyle(list).overflowY)) list = list.parentElement;
  const thumbs = [...el.querySelectorAll('.ts-item-slide-thumb')];
  thumbs.forEach((thumb, i) => { thumb.__number = i + 1; });
  window.KairoService.paintNearView(list, thumbs, paintThumb);

  // "+ Add Slide" — a Timer segment's own affordance for building a
  // storyboard, right where the slides it creates will actually show up.
  // Available on every timer item, not just ones already using scenes:
  // the first click converts today's single placeholder slide into
  // scene 0 (carrying over whatever theme/background it already had, so
  // nothing already configured is lost) and adds a fresh scene 1 after it.
  if (item.type === 'slides' || item.type === 'song') {
    const addBtn = document.createElement('button');
    addBtn.className = 'ts-item-add-slide-btn';
    addBtn.textContent = '+ Add Slide';
    addBtn.addEventListener('click', () => {
      window.KairoService.clearSlideSelection();
      window.KairoService.addSlide(item);
      selectItemSlide(window.KairoService.slidesFor(item).length - 1);
    });
    el.appendChild(addBtn);
  }
  if (item.type === 'timer') {
    const addBtn = document.createElement('button');
    addBtn.className = 'ts-item-add-slide-btn';
    addBtn.textContent = '+ Add Slide';
    // The Design picker, adding: any template with the countdown on it (the
    // pre-service set, the Announcements pack — Ways to Give and Bible Study
    // included, which the built-in loops leave out until someone fills them
    // in), a background under a blank countdown, or just the countdown.
    addBtn.addEventListener('click', () => openDesignGallery({ addSlideFor: item }));
    el.appendChild(addBtn);
  }
}

// A fresh slide starts with one full-bleed background (a bundled picture) and
// a centered Countdown, matching timer-big's own defaults — a real, visible
// starting point rather than a blank canvas with nothing to select. Captions
// and pictures get added from inside the slide editor the same way any
// theme's do (Theme Studio's toolbar).
function defaultSceneLayers() {
  return [
    poolCanvas('midnight'),
    { id: 'timer', type: 'text', name: 'Countdown', visible: true, binding: 'timer', customText: '',
      pos: { x: 160, y: 380, w: 1600, h: 320 },
      font: { family: 'Manrope', size: 180, weight: 800, italic: false, lineHeight: 1, letterSpacing: 0, transform: 'none' },
      color: '#ffffff', opacity: 100, align: 'center',
      shadow: { ...TXT_SHADOW_SOFT }, outline: { ...NO_OUTLINE } },
  ];
}
function addTimerSlide(item, template = null) {
  if (!item.scenes || !item.scenes.length) {
    // Carry over whatever the segment's single slide already had (a real
    // theme, custom layers) as scene 0, rather than discarding it the
    // moment scenes mode turns on.
    const base = resolveItemBaseLook(item);
    const first = deepClone(base?.layers || defaultSceneLayers());
    // The item's own custom text-layer overrides (position/font/etc.,
    // stored in slideStyles[0] up to now) apply on top, same field-by-field
    // merge buildSyntheticLook already does for the diff-based case —
    // otherwise anything already customized here would silently vanish
    // the moment this becomes scene 0's own standalone layers.
    const overrides = item.slideStyles?.[0] || {};
    first.forEach(layer => {
      if (layer.type !== 'text') return;
      const ov = overrides[layer.id];
      if (!ov) return;
      if (ov.pos) layer.pos = { ...ov.pos };
      if (ov.font) layer.font = { ...layer.font, ...ov.font };
      if (ov.align) layer.align = ov.align;
      if (ov.color) layer.color = ov.color;
      if (ov.opacity !== undefined) layer.opacity = ov.opacity;
      if (ov.shadow) layer.shadow = { ...layer.shadow, ...ov.shadow };
      if (ov.outline) layer.outline = { ...layer.outline, ...ov.outline };
      if (ov.visible === false) layer.visible = false;
    });
    item.scenes = [{ id: 'scene-' + Date.now(), name: item.name || 'Slide 1', durationSec: 60, layers: first }];
  }
  const scene = template
    ? { ...deepClone(template), id: 'scene-' + (Date.now() + 1) }
    : { id: 'scene-' + (Date.now() + 1), name: `Slide ${item.scenes.length + 1}`, durationSec: 60, layers: defaultSceneLayers() };
  // The pre-service loop ends on Service Begins, which holds the final
  // minute — a new slide goes in before it, so it stays the finale. (Loops
  // made before scenes carried `finale` are known by the finale's id.)
  const isFinale = (sc) => !!sc && (sc.finale || /^scene-begins-/.test(sc.id || ''));
  const last = item.scenes[item.scenes.length - 1];
  const beforeFinale = isFinale(last) && !isFinale(template);
  const at = beforeFinale ? item.scenes.length - 1 : item.scenes.length;
  item.scenes.splice(at, 0, scene);
  window.KairoService.saveTimerScenes(item);
  renderItemSlidesList();
  selectItemSlide(at);
}
function duplicateTimerScene(item, index) {
  const src = item.scenes[index];
  if (!src) return;
  const copy = deepClone(src);
  copy.id = 'scene-' + Date.now();
  copy.name = `${src.name || 'Slide'} copy`;
  item.scenes.splice(index + 1, 0, copy);
  window.KairoService.saveTimerScenes(item);
  renderItemSlidesList();
  selectItemSlide(index + 1);
}

// Mirrors selectLook()'s fan-out (swap the data-source, reset history, then
// the same five renders) — the established idiom in this file for "point
// the whole engine at something else."
// "Apply this change to all slides?" for a sermon deck's shared parts: a bar over the canvas until
// answered or another slide is opened. Changes made while it's up gather into one offer.
let tsApplyAll = null;   // { item, slideIndex, changes, bar }
// The bar itself, made once per slide edited: `put` carries the change to the slides in its scope ('all' or 'after').
function applyBar(item, slideIndex, put) {
  if (tsApplyAll && (tsApplyAll.item !== item || tsApplyAll.slideIndex !== slideIndex)) hideApplyToAll();
  if (tsApplyAll) return true;
  const host = document.querySelector('.ts-tool-float')?.parentElement;
  if (!host) return false;
  const bar = document.createElement('div');
  bar.className = 'ts-apply-all';
  bar.setAttribute('role', 'status');
  const text = document.createElement('span');
  const btn = (label, cls) => Object.assign(document.createElement('button'), { type: 'button', className: `modal-btn ${cls}`, textContent: label });
  const one = btn('Just this slide', 'secondary');
  const later = btn('This and later slides', 'secondary');
  const all = btn('All slides', 'primary');
  bar.append(text, one, later, all);
  host.appendChild(bar);
  tsApplyAll = { item, slideIndex, changes: [], bar, text, all, later };
  const apply = (scope) => {
    settleItemEdits();   // an edit made a moment ago goes with it
    if (!tsApplyAll) return;
    put(scope); hideApplyToAll(); renderItemSlidesList();
  };
  all.addEventListener('click', () => apply('all'));
  later.addEventListener('click', () => apply('after'));
  one.addEventListener('click', hideApplyToAll);
  return true;
}
// A text's new look, offered to the slides with a text that looked the same (same_text.js): every kind of slide.
function offerSameText(item, slideIndex, before, after) {
  const T = window.KairoSameText, up = tsApplyAll && tsApplyAll.item === item && tsApplyAll.slideIndex === slideIndex;
  if (up && !tsApplyAll.others) return;   // the shared part's own offer is up
  const open = up ? tsApplyAll.changes : [];
  const changes = T.changes(before, after, open);
  if (!changes.length) { if (open.length) hideApplyToAll(); return; }
  if (JSON.stringify(changes) === JSON.stringify(open)) return;
  // A picture slide is left alone: reading it here would turn it into layers.
  const others = window.KairoService.slidesFor(item).map((_, i) => i).filter(i => i !== slideIndex && !(item.blocks?.[i]?.image && !item.blocks[i].layers) && T.matches(buildSyntheticLook(item, i).layers, changes));
  if (!others.length) { if (open.length) hideApplyToAll(); return; }
  if (!applyBar(item, slideIndex, (scope) => {
    tsApplyAll.others.filter(i => scope === 'all' || i > slideIndex).forEach((i) => {
      const look = buildSyntheticLook(item, i);
      T.put(look.layers, tsApplyAll.changes);
      writeSlideLook(item, i, look);
    });
    if (item.type === 'timer') window.KairoService?.saveTimerScenes?.(item);
    recordItemChange();
    window.KairoService?.refreshThumbnails?.();
  })) return;
  Object.assign(tsApplyAll, { changes, others });
  tsApplyAll.text.textContent = others.length === 1 ? 'Another slide has this text style. Change it there too?' : `${others.length} other slides have this text style. Change them too?`;
  tsApplyAll.later.hidden = !others.some(i => i > slideIndex) || others.every(i => i > slideIndex);
}
function offerApplyToAll(item, slideIndex, changes) {
  if (tsApplyAll?.others) hideApplyToAll();   // a text's own offer gives way to the part's
  if (!applyBar(item, slideIndex, (scope) => {
    window.KairoSermonSlides.applyCommon(item, tsApplyAll.changes, slideIndex, scope);
    if (item.type === 'timer') window.KairoService?.saveTimerScenes?.(item); else window.KairoService?.saveService?.();
  })) return;
  // The latest value of each part wins.
  for (const c of changes) {
    const had = tsApplyAll.changes.find(x => x.id === c.id);
    if (had) Object.assign(had, { sizeWas: had.sizeWas ?? c.sizeWas }, { props: { ...had.props, ...c.props, ...(c.props.font ? { font: { ...had.props.font, ...c.props.font } } : {}) } }); else tsApplyAll.changes.push({ ...c, props: { ...c.props } });
  }
  const names = [...new Set(tsApplyAll.changes.map(c => c.name))];
  const what = names.length > 2 ? `${names.length} parts` : names.length > 1 ? `${names[0]} and ${names[1]}` : names[0];
  const all = tsApplyAll.changes;
  tsApplyAll.text.textContent = all.every(c => c.removed) ? `Remove the ${what} from other slides too?`
    : all.every(c => c.added) ? `Add this ${what} to other slides too?`
    : `Use this ${what} change on other slides too?`;
  // Nothing comes after the last slide.
  tsApplyAll.later.hidden = slideIndex >= (item.blocks || item.scenes).length - 1;
}
function hideApplyToAll() {
  tsApplyAll?.bar.remove();
  tsApplyAll = null;
}

// A sermon deck's own panel under the Look tab (sermon_slides_ui.js): its look, background, footer
// and contents, and this slide's background. A change there makes the deck's slides anew (slides
// edited by hand are kept), so the editor is pointed at the new slides without saving the old one.
function refreshSermonPane() {
  const host = document.getElementById('ts-sermon-pane');
  if (!host) return;
  const item = tsMode === 'item' && tsItemCtx ? tsItemCtx.item : null;
  // A sermon deck has its own look; the item's theme picker means nothing for it.
  document.getElementById('ts-item-theme-header')?.classList.toggle('hidden', tsMode !== 'item' || !!item?.sermon);
  if (!item?.sermon || !window.KairoSermonSlides?.mountPanel) { host.hidden = true; host.replaceChildren(); return; }
  window.KairoSermonSlides.mountPanel(host, tsItemCtx, (index) => {
    window.KairoService?.saveService?.();
    tsItemCtx.slideIndex = index;
    resetItemHistory();
    activeLayer = null; multiSelectedLayerIds.clear();
    activeLook = buildSyntheticLook(tsItemCtx.item, index);
    renderItemSlidesList(); renderLayersList(); renderPreview(); renderProps();
  });
}

function selectItemSlide(index) {
  if (!tsItemCtx) return;
  tsCommitActiveEdit(null);
  settleItemEdits();   // the slide being left keeps its last edit
  recordItemChange();  // and a slide just removed or added can be undone
  hideApplyToAll();
  tsItemCtx.slideIndex = index;
  rebaseItemHistory();
  activeLayer = null; multiSelectedLayerIds.clear();
  activeLook = buildSyntheticLook(tsItemCtx.item, index);
  renderItemSlidesList(); renderLayersList(); renderPreview(); renderProps();
}

// ── Item mode open/close (mirrors openThemeStudio/closeThemeStudio above) ──
function openItemStyleEditor(itemId, slideIndex = 0) {
  if (typeof keepTypedWords === 'function') keepTypedWords();   // quick edit's words first
  // Timer segments aren't playlist items — they live in the server's Segments (kairo-server library.rs),
  // not service.items — so they don't show up in the normal lookup at all.
  // getTimerItem adapts one into the same {id, type, themeId, slideStyles}
  // shape a real item has (see service.js), which is all this editor and
  // slidesFor/themeForItem actually require; everything downstream (undo,
  // autosave, theme resolution) then runs completely unmodified.
  const item = window.KairoService?.service?.items.find(i => i.id === itemId)
    || (typeof playlists !== 'undefined' ? playlists.flatMap(p => p.items || []).find(i => i.id === itemId) : null)   // a reading's slides wait in a playlist of their own
    || window.KairoService?.getTimerItem?.(itemId);
  if (!item) return;
  tsMode = 'item';
  tsItemCtx = { item, slideIndex, baseLook: resolveItemBaseLook(item, slideIndex) };
  document.querySelector('.main-layout')?.classList.add('hidden-el');
  document.getElementById('service-view')?.classList.add('hidden');
  looksModal?.classList.remove('hidden');
  toggleItemModeChrome(true);
  resetItemHistory();
  tsResetView();
  activeLayer = null; multiSelectedLayerIds.clear();
  activeLook = buildSyntheticLook(item, slideIndex);
  renderItemSlidesList(); renderLayersList(); renderProps();
  // Render after layout settles so the stage has real dimensions — same
  // reason openThemeStudio defers its own first paint.
  requestAnimationFrame(() => renderPreview());
}
function closeItemStyleEditor() {
  // Called unconditionally from showCenterView() on every top-nav tab
  // switch (mirroring window.KairoThemeStudio.close's own call site) — must
  // be a safe no-op when item mode isn't actually open, otherwise it would
  // reset activeLook/activeLayer and clobber whatever theme the operator
  // has open in ordinary Theme Studio.
  if (tsMode !== 'item') return;
  tsCommitActiveEdit(null);
  looksModal?.classList.add('hidden');
  // The screen comes back first: a panel that fails to redraw must never leave the app blank.
  document.querySelector('.main-layout')?.classList.remove('hidden-el');
  try { toggleItemModeChrome(false); } catch (err) { console.warn('[Theme Studio] closing the slide editor:', err); }
  settleItemEdits();
  // A slide that is up still has changes the screens have not got: ask once. Not now keeps the edits in the slide.
  window.KairoLiveEdit.askToSave(document.querySelector('.tb-group .tb-studio-btn.active') || looksBtn, 'slide');
  tsMode = 'theme';
  tsItemCtx = null;
  activeLook = looks[0];
  activeLayer = null; multiSelectedLayerIds.clear();
  resetThemeHistory(); // otherwise item mode's undo stack would carry over onto whichever theme this lands back on
}

// Exposed so service.js's sectionCard() icon and showCenterView() (top-nav
// tab switch) can open/close this — same pattern as window.KairoThemeStudio.
// Called by service.js's refreshAfterSlideEdit after any slide-level
// duplicate/copy/paste/bulk-delete — item.blocks may have shifted under
// whichever slide index was open, so the synthetic look and both left/right
// panels need rebuilding from scratch, same as switching slides normally.
// A safe no-op when Full-scale edit isn't open, or open for a different item.
function refreshItemStyleEditorSlides(itemId) {
  if (tsMode !== 'item' || !tsItemCtx || tsItemCtx.item.id !== itemId) return;
  tsCommitActiveEdit(null);
  const slides = window.KairoService.slidesFor(tsItemCtx.item);
  tsItemCtx.slideIndex = Math.max(0, Math.min(tsItemCtx.slideIndex, slides.length - 1));
  recordItemChange();
  activeLayer = null; multiSelectedLayerIds.clear();
  activeLook = buildSyntheticLook(tsItemCtx.item, tsItemCtx.slideIndex);
  renderItemSlidesList(); renderLayersList(); renderPreview(); renderProps();
}
// Called by service.js's openThemePopover after the operator picks a new
// theme (or "Output default") for this item from the right-panel button
// above — item.themeId changing means resolveItemBaseLook(item) now
// resolves differently, so baseLook itself needs re-resolving too, not just
// the slide/synthetic-look rebuild refreshItemStyleEditorSlides already does.
function refreshItemStyleEditorTheme(itemId) {
  if (tsMode !== 'item' || !tsItemCtx || tsItemCtx.item.id !== itemId) return;
  tsItemCtx.baseLook = resolveItemBaseLook(tsItemCtx.item, tsItemCtx.slideIndex);
  updateItemThemeLabel();
  refreshItemStyleEditorSlides(itemId);
}
window.KairoItemStyleEditor = {
  open: openItemStyleEditor,
  close: closeItemStyleEditor,
  isOpen: () => tsMode === 'item',
  getItem: () => tsItemCtx?.item || null,
  refreshSlides: refreshItemStyleEditorSlides,
  refreshTheme: refreshItemStyleEditorTheme,
};

// A tab like Bible/Slides/Songs/Media, not a toggle — leaving happens by
// clicking a different top-nav tab (which calls closeThemeStudio via
// window.KairoThemeStudio, see service.js's showCenterView), not by
// re-clicking this same button or a separate "Back" control.
looksBtn?.addEventListener('click', openThemeStudio);

// Exposed so service.js's showCenterView() can close this out when the
// operator switches to Bible/Slides/Songs/Media — the top nav is the one
// master controller for the whole body, Theme Studio included.
window.KairoThemeStudio = {
  close: closeThemeStudio,
  isOpen: () => !looksModal?.classList.contains('hidden'),
};

function tsDeselect() {
  activeLayer = null;
  multiSelectedLayerIds = new Set();
  renderLayersList();
  renderProps();
  renderPreview();
}
// Esc closes an open Motion or Background gallery, then lets a selection go. It never leaves the editor: one press too many
// must not take anyone out of their slide. Not while a text field has focus.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || looksModal?.classList.contains('hidden')) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if (galleryEl) { e.preventDefault(); closeGallery(); return; }
  if (activeLayer || multiSelectedLayerIds.size) { e.preventDefault(); tsDeselect(); }
});

// Select-all/copy/paste for layers — the same gesture as copying files or
// text, applied to a theme's layer stack. Copy works on whatever's selected
// (select-all's whole set, or otherwise just the single clicked layer);
// paste always lands in whichever theme is currently open, so this is how a
// layer moves from one theme into another — build a look from pieces of
// others instead of only ever duplicating a whole theme.
// Disabled entirely in item mode: a pasted layer has no counterpart on the
// base theme to diff against, so it could never be written into
// item.slideStyles — there's nothing sensible for paste to do there.
// Extracted into standalone functions so both the keydown shortcut below and
// the layer row's right-click menu (renderLayersList) call one
// implementation each, not two.
function selectAllLayers() {
  // What is on the slide, as dragging a box round it picks: not the canvas, nor what fills it behind (film grain, a background).
  const all = activeLook.layers.filter(l => !l.locked && l !== baseBgLayer() && !tsCoversCanvas(l));
  multiSelectedLayerIds = new Set(all.length > 1 ? all.map(l => l.id) : []);
  activeLayer = all[all.length - 1] || null;
  renderLayersList(); renderPreview(); renderProps();
}
function copyLayers() {
  // The canvas is the artboard — there's only ever the one (deleteLayer
  // refuses it the same way).
  const toCopy = (multiSelectedLayerIds.size
    ? activeLook.layers.filter(l => multiSelectedLayerIds.has(l.id))
    : (activeLayer ? [activeLayer] : [])).filter(l => l !== baseBgLayer());
  if (!toCopy.length) return;
  layerClipboard = deepClone(toCopy);
  layerClipboardReveal = toCopy.some(l => l.binding === 'verse') ? revealOf(activeLook) : null;
  toast(`Copied ${toCopy.length} layer${toCopy.length === 1 ? '' : 's'}${layerClipboardReveal ? `, with the ${revealName(layerClipboardReveal)} reveal` : ''}`, 'success');
}
function pasteLayers() {
  if (!layerClipboard.length) return;
  const pasted = deepClone(layerClipboard).map((l, i) => {
    l.id = `layer-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`;
    return l;
  });
  activeLook.layers.push(...pasted);
  const reveal = layerClipboardReveal && pasted.some(l => l.binding === 'verse') ? layerClipboardReveal : null;
  if (reveal) Object.assign(activeLook, deepClone(reveal));
  multiSelectedLayerIds = new Set(pasted.length > 1 ? pasted.map(l => l.id) : []);
  activeLayer = pasted[pasted.length - 1];
  tsSave();
  renderLayersList(); renderPreview(); renderProps(); renderThemeCanvasSizeSelect();
  toast(`Pasted ${pasted.length} layer${pasted.length === 1 ? '' : 's'}${reveal ? `, with the ${revealName(reveal)} reveal` : ''}`, 'success');
}
// The slide editor has two lists the same keys could mean: the slides on the left and the layers. They go to
// whichever was clicked last.
let tsSlideListClicked = false;
document.addEventListener('mousedown', (e) => {
  if (e.target.closest?.('.svc-popover')) return;
  tsSlideListClicked = tsMode === 'item' && !!e.target.closest?.('#looks-list');
}, true);
function tsSlidesFocused() { return tsMode === 'item' && !!tsItemCtx && tsSlideListClicked; }

// With the slide list in focus: Delete, ⌘A, ⌘C, ⌘V, ⌘D and the up and down arrows act on slides.
document.addEventListener('keydown', (e) => {
  if (looksModal?.classList.contains('hidden') || !tsSlidesFocused()) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  const S = window.KairoService;
  const { item, slideIndex } = tsItemCtx;
  const slides = S.slidesFor(item);
  const scenes = item.type === 'timer' && item.scenes?.length;
  const mod = e.metaKey || e.ctrlKey;
  const key = e.key.toLowerCase();
  const picked = () => (S.selectedSlideIndices.size ? [...S.selectedSlideIndices] : [slideIndex]);
  if (mod && (key === 'v' || key === 'd') || e.key === 'Delete' || e.key === 'Backspace') settleItemEdits();   // so Undo steps over this on its own

  if (!mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    const next = slideIndex + (e.key === 'ArrowUp' ? -1 : 1);
    if (next >= 0 && next < slides.length) { S.clearSlideSelection(); selectItemSlide(next); }
  } else if (!mod && (e.key === 'Delete' || e.key === 'Backspace')) {
    e.preventDefault();
    const indices = picked();
    if (slides.length <= 1) { toast('This is the only slide.', 'error'); return; }
    const row = document.getElementById('looks-list').children[indices[0]];
    S.confirmDeletePopover(row, indices.length === 1 ? 'Remove this slide?' : `Remove ${indices.length} slides?`, () => {
      if (scenes) {
        [...indices].sort((a, b) => b - a).forEach(i => { if (item.scenes.length > 1) item.scenes.splice(i, 1); });
        S.clearSlideSelection();
        S.saveTimerScenes(item);
      } else S.bulkDeleteSlides(item, new Set(indices));
      selectItemSlide(Math.min(slideIndex, S.slidesFor(item).length - 1));
    });
  } else if (mod && key === 'a') {
    e.preventDefault();
    slides.forEach((_, i) => { if (!S.isSlideSelected(i)) S.handleSlideRowClick(i, { metaKey: true }, () => {}); });
    renderItemSlidesList();
  } else if (mod && key === 'c') {
    e.preventDefault();
    if (!scenes) S.copySlides(item, new Set(picked()));
  } else if (mod && key === 'v') {
    e.preventDefault();
    if (S.slideClipboard && item.type === 'slides') S.pasteSlides(item, slideIndex);
  } else if (mod && key === 'd') {
    e.preventDefault();
    if (scenes) duplicateTimerScene(item, slides[slideIndex].sceneIndex);
    else S.duplicateSlide(item, slideIndex);
  }
});

function copyStyle(layer) {
  if (!layer || layer === baseBgLayer()) return;
  styleClipboard = {
    type: layer.type,
    style: deepClone(Object.fromEntries(Object.entries(layer).filter(([k]) => !STYLE_SKIP.has(k)))),
    reveal: layer.binding === 'verse' ? revealOf(activeLook) : null,
  };
  toast(`Copied the style of ${layer.name || 'the layer'}${styleClipboard.reveal ? `, with the ${revealName(styleClipboard.reveal)} reveal` : ''}`, 'success');
}
function pasteStyle(layer) {
  if (!styleClipboard || !layer || layer.type !== styleClipboard.type) { toast('Copy the style of a layer of the same kind first.', 'error'); return; }
  Object.assign(layer, deepClone(styleClipboard.style));
  const reveal = styleClipboard.reveal && layer.binding === 'verse' ? styleClipboard.reveal : null;
  if (reveal) Object.assign(activeLook, deepClone(reveal));
  tsSave();
  renderLayersList(); renderPreview(); renderProps();
  toast(`Pasted style${reveal ? `, with the ${revealName(reveal)} reveal` : ''}`, 'success');
}
document.addEventListener('keydown', (e) => {
  if (looksModal?.classList.contains('hidden') || !activeLook || tsSlidesFocused()) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if (!(e.metaKey || e.ctrlKey)) return;
  const key = e.key.toLowerCase();

  if (e.altKey && key === 'c' && activeLayer) { e.preventDefault(); copyStyle(activeLayer); return; }
  if (e.altKey && key === 'v' && activeLayer && styleClipboard) { e.preventDefault(); pasteStyle(activeLayer); return; }
  if (key === 'a') { e.preventDefault(); selectAllLayers(); }
  else if (key === 'c') { if (multiSelectedLayerIds.size || activeLayer) { e.preventDefault(); copyLayers(); } }
  else if (key === 'v') { if (layerClipboard.length) { e.preventDefault(); pasteLayers(); } }
  // ⌘J duplicates and ⌘D deselects, as in image editors.
  else if (key === 'd') { e.preventDefault(); tsDeselect(); }
  else if (key === 'j') { if (multiSelectedLayerIds.size || activeLayer) { e.preventDefault(); duplicateLayers(); } }
});
// A copy of the selection right above it, selected — a layer via
// copy. The clipboard is left as it was.
function duplicateLayers() {
  const src = (multiSelectedLayerIds.size
    ? activeLook.layers.filter(l => multiSelectedLayerIds.has(l.id))
    : (activeLayer ? [activeLayer] : [])).filter(l => l !== baseBgLayer());
  if (!src.length) return;
  const copies = deepClone(src).map((l, i) => {
    l.id = `layer-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`;
    tsCopiedFrom.set(l.id, src[i].id);
    return l;
  });
  const top = Math.max(...src.map(l => activeLook.layers.indexOf(l)));
  activeLook.layers.splice(top + 1, 0, ...copies);
  multiSelectedLayerIds = new Set(copies.length > 1 ? copies.map(l => l.id) : []);
  activeLayer = copies[copies.length - 1];
  up(); renderProps(); renderThemeCanvasSizeSelect();
}

// ⇧⌘L / Shift+Ctrl+L locks or unlocks the selection; in item mode too.
document.addEventListener('keydown', (e) => {
  if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.key.toLowerCase() !== 'l') return;
  if (looksModal?.classList.contains('hidden') || !activeLook) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  const layers = multiSelectedLayerIds.size ? activeLook.layers.filter(l => multiSelectedLayerIds.has(l.id)) : (activeLayer ? [activeLayer] : []);
  if (!layers.length) return;
  e.preventDefault();
  setLayersLocked(layers, !layers.every(l => l.locked));
});

// Delete/Backspace for the selected layer(s) — same gesture as removing a
// file in Finder or a shape in a design tool. Not folded into the Cmd/Ctrl block
// above since this needs no modifier key, and (unlike select-all/copy/paste)
// works in item mode too — deleteLayer removes a slide's own layers and
// only hides a theme layer on that slide, so no separate item-mode branch
// is needed here.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Delete' && e.key !== 'Backspace') return;
  if (looksModal?.classList.contains('hidden') || !activeLook || tsSlidesFocused()) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if (multiSelectedLayerIds.size) {
    e.preventDefault();
    const ids = [...multiSelectedLayerIds].filter(id => !activeLook.layers.find(l => l.id === id)?.locked);   // locked layers stay
    multiSelectedLayerIds = new Set();
    activeLayer = null;
    ids.forEach(id => deleteLayer(activeLook.layers.find(l => l.id === id)));
  } else if (activeLayer && !activeLayer.locked) {
    e.preventDefault();
    deleteLayer(activeLayer);
  }
});

// Arrow keys nudge the current selection (single or multi — tsSelectedLayers)
// by 1 design px, Shift+Arrow by 10 — the same increments (and the same
// gesture) as other design tools, for the exact positioning a
// drag alone can't reliably do. Works in item mode too, same as Delete —
// nudging is just a position edit, no different from typing into X/Y.
document.addEventListener('keydown', (e) => {
  const arrowDelta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!arrowDelta) return;
  if (looksModal?.classList.contains('hidden') || !activeLook || tsSlidesFocused()) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  const layers = tsSelectedLayers();
  if (!layers.length) return;
  e.preventDefault();
  const step = e.shiftKey ? 10 : 1;
  const [dx, dy] = arrowDelta;
  layers.forEach(l => {
    const y = tsFollowY(l), p = ensurePos(l);
    if (y != null && !layers.some(o => o.id === l.follows)) { p.y = y; delete l.follows; }
    p.x += dx * step;
    p.y += dy * step;
  });
  up();
});
