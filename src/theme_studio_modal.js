// ── Wire modal open/close ─────────────────────────────────────────────────
const looksBtn     = document.getElementById('looks-btn');
const looksModal   = document.getElementById('looks-modal');
const newLookBtn   = document.getElementById('new-look-btn');
// (No global "apply" button — themes are assigned per output in Settings.
// No delete button here either — deleting a theme happens on its own row
// in the themes list now, see renderLooksList/deleteLook.)

// Theme Studio is a full in-window view, not an overlay: opening it swaps the
// dashboard out so the canvas gets the whole content region.
function openThemeStudio() {
  // The top-nav "Theme Studio" tab stays clickable even while item mode's
  // modal is showing (same modal, both reachable independent of each
  // other) — without this, tsMode would stay 'item' while the left panel
  // switched back to the themes list below, desyncing every mode-aware
  // check (renderLayersList's text-only filter, undo/redo routing, etc.)
  // from what's actually on screen.
  // Leaving it also puts back what closeItemStyleEditor does — a theme on the
  // canvas, not the item's slide, and nothing selected.
  if (tsMode === 'item') {
    settleItemEdits();
    tsMode = 'theme'; tsItemCtx = null; toggleItemModeChrome(false);
    activeLook = looks[0];
    activeLayer = null; multiSelectedLayerIds.clear();
  }
  activePropsTab = 'props';
  document.querySelector('.main-layout')?.classList.add('hidden-el');
  // Only one full-window view at a time.
  document.getElementById('service-view')?.classList.add('hidden');
  looksModal?.classList.remove('hidden');
  looksBtn?.classList.add('active');
  resetThemeHistory();
  // Every group starts collapsed on each fresh visit to Theme Studio — a
  // long theme list (Bible/Lyrics/Slides plus every imported bundle) reading
  // as one tall wall of slides otherwise. Toggling a group back open still
  // sticks for the rest of this Theme Studio session (renderLooksList's own
  // re-renders, e.g. after import/delete, don't touch this set).
  collapsedThemeGroups = new Set(looks.filter(l => l.groupId).map(l => l.groupId));
  renderLooksList();
  renderLayersList();
  renderThemeCanvasSizeSelect();
  renderProps();
  // Render after layout settles so the stage has real dimensions — the preview
  // scale and verse auto-fit both measure the stage.
  requestAnimationFrame(() => renderPreview());
}

// Leaving Theme Studio or a slide's editor with changes the screens have not got: asked first, and the editor stays until
// answered. Returns true when it asked; `go` runs after Save or Not now.
function askBeforeLeaving(anchor, go) {
  let scope = null;
  if (!looksModal.classList.contains('hidden')) {
    if (tsMode === 'item') { settleItemEdits(); scope = 'slide'; } else { tsCommitActiveEdit(null); themeHistory.settle(); scope = 'theme'; }
  } else if (document.getElementById('svc-fullscreen')?.checkVisibility()) scope = 'slide';
  return !!scope && window.KairoLiveEdit.askToSave(anchor, scope, { dismiss: 'stay', onDone: go });
}
// Every way out is a top-bar tab or the slide editor's Back (the shortcuts and the menu bar press the same ones).
document.addEventListener('click', (e) => {
  const btn = e.target.closest?.('.tb-group .tb-studio-btn, #ts-item-back-btn, #svc-back-to-stack');
  if (!btn || (btn === looksBtn && tsMode !== 'item' && !looksModal.classList.contains('hidden'))) return;
  if (askBeforeLeaving(btn, () => btn.click())) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);

// Changing tab puts the keyboard down: the Bible search is only out of sight behind an editor, and a number typed there with
// no field picked went into it, where Return sends the verse.
document.addEventListener('click', (e) => {
  if (!e.target.closest?.('.tb-group .tb-studio-btn')) return;
  const at = document.activeElement;
  if (at?.matches('input, textarea, [contenteditable]') && at.closest('.main-layout')) at.blur();
}, true);

function closeThemeStudio() {
  tsCommitActiveEdit(null);
  // An edit still waiting to save is saved now, while the studio is open, so it is held back and offered.
  if (tsMode !== 'item') themeHistory.settle();
  looksModal?.classList.add('hidden');
  looksBtn?.classList.remove('active');
  document.querySelector('.main-layout')?.classList.remove('hidden-el');
  offerThemeUpdate(looksBtn);
}

// Item mode reuses this same modal shell (left/center/right three-pane
// layout) but has no use for whole-theme concerns: creating/importing/
// exporting/renaming/deleting themes, and the theme's own settings (its
// layout, reveal and language — renderProps leaves those out in item mode).
// Hiding these wholesale (plain classList toggles, no per-control changes) is
// simpler and safer than threading tsMode checks into each of those unrelated
// render paths. Adding new layers IS supported in item mode (per-slide custom
// text/shape/image layers, stored on the item) — Text, Shape, Image and
// Library all stay visible.
// Back says in its tooltip where it goes: the top-bar tab whose screen is waiting behind the editor. The tab's name on the
// button itself read as the list's heading ("Bible" over the Bible themes).
function nameBackButton() {
  const btn = document.getElementById('ts-item-back-btn');
  if (!btn) return;
  const where = document.querySelector('.tb-group .tb-studio-btn.active:not(#looks-btn) span')?.textContent.trim();
  btn.title = where ? `Back to ${where}` : 'Back';
  btn.setAttribute('aria-label', btn.title);
}

function toggleItemModeChrome(isItem) {
  nameBackButton();
  document.querySelector('#ts-pane-themes .ts-col-header')?.classList.toggle('hidden', isItem);
  document.getElementById('ts-item-mode-header')?.classList.toggle('hidden', !isItem);
  document.getElementById('ts-item-theme-header')?.classList.toggle('hidden', !isItem);
  refreshSermonPane();
  // Canvas Size is a whole-theme concern too, same as Layout — both are
  // renderSlideLayout's, which (like the rest of the "nothing selected"
  // panel) only ever renders outside item mode; nothing to toggle here now
  // that it lives in the properties panel instead of floating over the
  // preview on its own.
  const hint = document.querySelector('.ts-layers-hint');
  if (hint) hint.style.visibility = isItem ? 'hidden' : '';
  if (isItem) updateItemThemeLabel();
  renderItemTimerControls();   // hides itself outside a countdown's editor
  activePropsTab = isItem ? 'item' : 'layout';
  renderProps();
}
document.getElementById('ts-item-back-btn')?.addEventListener('click', () => closeItemStyleEditor());
// Save sits at the top of the left column, and shows only while a change is waiting for the screens (live_edit.js).
{
  const themeSave = window.KairoLiveEdit.saveButton('theme');
  themeSave.id = 'ts-save-btn';
  document.querySelector('#ts-pane-themes .ts-col-header-actions')?.prepend(themeSave);
  const itemSave = window.KairoLiveEdit.saveButton('slide');
  itemSave.id = 'ts-item-save-btn';
  document.getElementById('ts-item-mode-header')?.appendChild(itemSave);
}

// Shows which theme this item is currently resolving to (its own override,
// or the output default) on the right-panel theme picker button — same
// label text openThemePopover's own rows use ("Output default" vs a theme's
// name).
function updateItemThemeLabel() {
  const label = document.getElementById('ts-item-theme-picker-label');
  if (!label || !tsItemCtx) return;
  const { item, slideIndex } = tsItemCtx;
  const slideThemeId = slideIndex != null ? window.KairoService.slideThemeIdOf(item, slideIndex) : null;
  if (slideThemeId) {
    label.textContent = looks.find(l => l.id === slideThemeId)?.name || 'Theme';
    return;
  }
  const resolved = window.KairoService.themeForItem(item);
  label.textContent = item.themeId ? (resolved?.name || 'Theme') : (window.KairoService.hasSlideThemes(item) ? 'Same as the item' : 'Output default');
}

// resolveFlexibleTime — "Ends at" used to require strict 24-hour HH:MM;
// see src/layer_geometry.js for the shared, relaxed parser (loaded via
// index.html before this script) — was a byte-identical copy-paste shared
// with service.js's openSegmentTimePopover.

// "HH:MM" (24-hour, as stored) the way this computer shows a time.
function clockTime(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  const d = new Date(); d.setHours(h, m, 0, 0);
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

// The countdown a timer segment will start from — its length, or the time
// left until its end time — formatted as the output shows it, so the editor
// shows the real number rather than a sample. '' when nothing is set yet.
function configuredTimerText(item) {
  const p = item?.trigger?.params || {};
  let sec = 0;
  if (p.mode === 'duration') sec = p.durationSec || 0;
  else if (/^\d{2}:\d{2}$/.test(p.endAtTime || '')) {
    const [h, m] = p.endAtTime.split(':').map(Number);
    const end = new Date(); end.setHours(h, m, 0, 0);
    sec = Math.max(0, Math.ceil((end.getTime() - Date.now()) / 1000));
  }
  if (!(sec > 0)) return '';
  const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60;
  return hh > 0 ? `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${mm}:${String(ss).padStart(2, '0')}`;
}

// The countdown's actual target — this is the thing that makes a timer
// segment a timer, and it used to live ONLY behind the separate Quick-edit
// popover on the card, with nothing about it visible from inside Edit
// itself ("I don't see any controls for the user to set the timer"). Lives
// in the item-mode header rather than the per-layer props panel below
// because it's a property of the SEGMENT, not of whichever text/image
// layer happens to be selected (or unselected) on the canvas right now.

// Templates: what a timer looks like, kept under a name, so any timer can use it. Choosing one gives this timer's
// slides its design (its words stay); edit freely, then "Save as template" to keep what you made. Three ship with Kairo.
function timerStyleSection(item) {
  const sel = document.createElement('select');
  sel.className = 'ts-select';
  sel.add(new Option('Choose a template', ''));
  sel.add(new Option('No template (plain timer)', '__plain'));
  const server = `${location.protocol}//${location.host}`;
  const json = { 'Content-Type': 'application/json' };
  let saved = [];
  const refreshStyles = (select) => fetch(`${server}/api/timer-styles`).then(kairoReply).then(d => {
    saved = d.styles || [];
    sel.length = 2;
    sel.querySelectorAll('optgroup').forEach(g => g.remove());
    const mine = document.createElement('optgroup'); mine.label = 'Timer templates';
    saved.forEach(st => mine.appendChild(new Option(st.name, st.id)));
    sel.appendChild(mine);
    // The template this timer uses is the one shown.
    const shown = select || item.templateId || ((item.scenes && item.scenes.length) ? '' : '__plain');
    sel.value = shown;
    if (sel.value !== shown) sel.value = '';
  }).catch(kairoLogFailure('timer-styles-load-failed'));   // the two fixed choices stay
  refreshStyles();
  sel.addEventListener('change', async () => {
    if (!sel.value) return;
    if (sel.value === '__plain') {
      // Back to the plain timer: no slides, no template, its time on black.
      try {
        await fetch(`${server}/api/segments/${item.id}`, { method: 'PUT', headers: json, body: JSON.stringify({ scenes: [], scenePace: null, themeId: null, slideStyles: {}, templateId: null }) }).then(kairoReply);
        await window.KairoService.loadSegments();
        window.KairoService.refreshTimerGrid?.();
        window.KairoItemStyleEditor?.open?.(item.id, 0);
      } catch (e) { toast(`The template wasn’t cleared: ${e.message}`, 'error'); }
      return;
    }
    try {
      // Slides nobody has changed give way to the whole template; the church's own words and pictures are kept.
      const hasSlides = !!(item.scenes && item.scenes.length) && !window.KairoTimerTemplates.untouched(item.scenes, saved);
      let sources;
      const st = saved.find(x => x.id === sel.value);
      sources = (st && st.scenes) || [];
      // Slides in three colours hand them on to a template that takes them too.
      const SC = window.KairoSlideColors, tint = SC.tintOfScenes(item.scenes), wearing = tint && SC.tintOfScenes(sources);
      if (wearing) sources = SC.recolourScenes(sources, tint);
      if (!hasSlides && st) {
        // A timer with no slides of its own making takes the whole template.
        await fetch(`${server}/api/segments/${item.id}/style`, { method: 'POST', headers: json, body: JSON.stringify({ styleId: sel.value }) }).then(kairoReply);
        if (!wearing) sources = null;
      }
      if (sources) {
        const scenes = hasSlides ? window.KairoTimerTemplates.restyleScenes(item.scenes, sources) : sources;
        await fetch(`${server}/api/segments/${item.id}`, { method: 'PUT', headers: json, body: JSON.stringify({ scenes, themeId: null, slideStyles: {}, templateId: sel.value }) }).then(kairoReply);
      }
      await window.KairoService.loadSegments();
      window.KairoService.refreshTimerGrid?.();
      window.KairoItemStyleEditor?.open?.(item.id, 0);   // the editor opens again on the segment as it is now
    } catch (e) { toast(`The template wasn’t applied: ${e.message}`, 'error'); }
  });
  const name = document.createElement('input');
  name.type = 'text'; name.className = 'ts-prop-input'; name.placeholder = 'New template'; name.maxLength = 60;
  name.setAttribute('aria-label', 'Template name');
  const save = fieldBtn('Save', async () => {
    const n = name.value.trim();
    if (!n) { name.focus(); return; }
    try {
      const res = await fetch(`${server}/api/timer-styles`, { method: 'POST', headers: json, body: JSON.stringify({ name: n, segmentId: item.id }) });
      const made = (await kairoReply(res)).style;
      name.value = '';
      if (made) {
        // This timer now uses the template it was saved as.
        item.templateId = made.id;
        await fetch(`${server}/api/segments/${item.id}`, { method: 'PUT', headers: json, body: JSON.stringify({ templateId: made.id }) });
        refreshStyles(made.id);
      }
    } catch (err) { kairoLogFailure('timer-template-save-failed')(err); toast(`The template wasn’t saved: ${err.message}`, 'error'); }
  });
  const box = document.createElement('label');
  box.className = 'ts-field ts-labeled-field';
  box.appendChild(name);
  const saving = fieldRow([box, save]);
  saving.classList.add('ts-name-save');
  return section('item', 'Template', prop('Template', sel), propField('Save as', saving));
}

function renderItemTimerControls() {
  const host = document.getElementById('ts-item-timer-header');
  if (!host) return;
  const item = tsItemCtx?.item;
  const isTimer = item?.type === 'timer';
  host.classList.toggle('hidden', !isTimer);
  host.innerHTML = '';
  if (!isTimer) return;

  const params = item.trigger?.params || {};
  const mode = params.mode === 'duration' ? 'duration' : 'endAt';

  // One label and one control per row, as in any inspector: how it counts
  // down, then its length or its end time, then the colours it turns.
  const modeSel = makeSelect([
    { label: 'For a length of time', value: 'duration' },
    { label: 'To a time of day', value: 'endAt' },
  ], mode, (v) => {
    // A countdown with no length yet starts at ten minutes, so choosing a
    // length always leaves a timer that runs.
    const unset = !(item.trigger?.params?.durationSec > 0);
    save(v === 'duration' && unset ? { mode: v, durationSec: 600 } : { mode: v });
    renderItemTimerControls(); renderPreview();
  });

  let valueRow;
  if (mode === 'duration') {
    // Saved when the number is done ('change'), not on each keystroke — a
    // live countdown would otherwise be re-timed to "1" on the way to "15".
    const length = numField('', params.durationSec ? Math.round(params.durationSec / 60) : '', {
      min: 1, max: 600, unit: 'min', placeholder: '10', title: 'Minutes', onChange: () => {},
    });
    length.querySelector('input').addEventListener('change', (e) => {
      const min = parseFloat(e.target.value);
      if (min > 0) { save({ mode: 'duration', durationSec: Math.round(min * 60) }); renderPreview(); }
    });
    valueRow = propField('Length', length);
  } else {
    // Plain validated text, not <input type="time"> — WebKit's native time
    // control (Tauri's real webview on macOS) can show a complete-looking
    // value while .value still reads back empty until every sub-segment is
    // explicitly confirmed, which silently defeated this exact field. Same
    // fix as the Quick-edit popover in service.js — which now also accepts
    // 12-hour input (see resolveFlexibleTime there for the full reasoning);
    // duplicated here rather than imported, per this codebase's usual
    // per-file convention.
    const timeInp = document.createElement('input');
    timeInp.type = 'text'; timeInp.placeholder = 'e.g. 9:30 AM'; timeInp.maxLength = 11;
    timeInp.className = 'ts-prop-input';
    timeInp.setAttribute('aria-label', 'Ends at');
    // Shown the way this computer shows times ("9:30 AM", or "09:30").
    timeInp.value = params.endAtTime ? clockTime(params.endAtTime) : '';
    timeInp.addEventListener('input', () => {
      if (/^[0-9:]*$/.test(timeInp.value)) {
        const digits = timeInp.value.replace(/\D/g, '').slice(0, 4);
        timeInp.value = digits.length > 2 ? `${digits.slice(0, 2)}:${digits.slice(2)}` : digits;
      }
    });
    timeInp.addEventListener('change', () => {
      const resolved = resolveFlexibleTime(timeInp.value);
      if (resolved) { save({ mode: 'endAt', endAtTime: resolved }); timeInp.value = clockTime(resolved); renderPreview(); }
    });
    valueRow = prop('Ends at', timeInp);
  }

  // Warning / overtime colours — the countdown recolours through these as it
  // runs down (last minute → warning, past zero → overtime). The base colour
  // is the timer text layer's own colour, edited on the canvas like any layer.
  const timerLayer = (item.scenes?.length ? item.scenes.flatMap(s => s.layers || []) : resolveItemBaseLook(item)?.layers || []).find(l => l.binding === 'timer');
  const colors = [
    propField('Last minute', colorField(params.warnColor || timerLayer?.warnColor || '#e8a64a', (v) => save({ warnColor: v }), 'The countdown turns this colour for its final minute')),
    propField('Overtime', colorField(params.overtimeColor || timerLayer?.overtimeColor || '#ed1c24', (v) => save({ overtimeColor: v }), 'The colour once it passes zero and counts up')),
  ];
  host.appendChild(timerStyleSection(item));
  host.appendChild(section('item', 'Timer', prop('Counts down', modeSel), valueRow));

  // Scenes (segment.scenes — a storyboard, see segments.js) are managed
  // as real SLIDES in the Slides panel to the left (renderItemSlidesList/
  // addTimerSlide) — one thumbnail per scene, click to edit its layers,
  // "+ Add Slide" to add another; how they share the countdown is here.
  if (item.scenes && item.scenes.length) renderScenePaceControls(host, item);
  const slideColours = sceneColoursRow(item);
  host.appendChild(section('item', 'Colours', ...(slideColours ? [slideColours] : []), ...colors));

  // Local echo so the field reflects the change immediately even before
  // the PUT round-trips — item.trigger is the same live segmentList
  // reference getTimerItem handed out, so this mutation is visible to
  // anything else reading item.trigger.params too (e.g. re-opening Quick
  // edit on this same segment without a full reload in between).
  function save(patch) {
    item.trigger = item.trigger || { params: {} };
    item.trigger.params = { ...item.trigger.params, ...patch };
    // updateSegmentParams repaints the Timer cards and, for the segment that is live, starts it again on a new
    // time (a re-timed countdown) or re-sends it (a colour), so the output follows the edit without a stop and start.
    const retimed = ['mode', 'endAtTime', 'durationSec'].some(k => k in patch);
    window.KairoService.updateSegmentParams(item.id, item.trigger.params, { retimed });
  }
}
// How a timer's slides share its countdown (segment.scenePace — see
// KairoMotion.sceneAt). "Countdown sets the pace": every slide gets an equal
// share of the time, so a shorter countdown moves faster; a long one repeats
// the set so no slide outstays "Longest on screen"; the finale holds the last
// slide for the final minute. "Each slide's own time" is the original
// behaviour: the seconds on each slide's row, in order, then hold.
function renderScenePaceControls(host, item) {
  const M = window.KairoMotion;
  if (!M) return;
  const pace = M.normalizePace(item.scenePace);
  // Sliders save without rebuilding the panel (it would drop the drag);
  // chips and toggles rebuild it so dependent rows appear or go.
  const savePace = (patch, rerender) => {
    item.scenePace = { ...M.normalizePace(item.scenePace), ...patch };
    window.KairoService?.saveScenePace?.(item);
    if (rerender) { renderItemTimerControls(); renderItemSlidesList(); }
    else { try { paceRow.setAttribute('title', paceReadout()); } catch {} }   // the row isn't built yet on the first call
  };
  const totalSec = item.trigger?.params?.mode === 'duration' ? Number(item.trigger.params.durationSec) || 0 : 0;
  const paceReadout = () => {
    const p = M.normalizePace(item.scenePace);
    if (p.mode !== 'countdown') return 'Each slide uses its own seconds.';
    if (!totalSec) return 'Set a length to pace the slides.';
    const first = M.sceneAt(item.scenes, p, 0, totalSec * 1000);
    const per = Math.round(first.slotMs / 1000);
    const finale = p.finaleSec > 0 && item.scenes.length > 1;
    return `About ${per} s per slide` + (finale ? `, then ${item.scenes[item.scenes.length - 1].name || 'the last slide'}.` : '.');
  };
  const rows = [prop('Pace', makeSelect([
    { label: 'The countdown sets it', value: 'countdown' },
    { label: 'Each slide\'s own time', value: 'fixed' },
  ], pace.mode, v => savePace({ mode: v }, true)))];
  if (pace.mode === 'countdown') {
    rows.push(
      propField('Longest', numField('', pace.maxSec, { min: 5, max: 120, unit: 's', title: 'The longest any slide stays up', onChange: v => { if (v) savePace({ maxSec: v }); } })),
      propField('Last slide', toggleField('Holds the final minute', pace.finaleSec > 0, v => savePace({ finaleSec: v ? 60 : 0 }, true), 'The last slide stays up for the final minute')),
    );
  }
  rows.push(prop('Transition', makeSelect([
    { label: 'Blur', value: 'blur' }, { label: 'Fade', value: 'fade' }, { label: 'Cut', value: 'cut' },
  ], pace.transition, v => savePace({ transition: v }, true))));
  // The pace detail is a tooltip on the Pace row, not a paragraph in the panel.
  const paceRow = rows[0];
  if (paceRow && paceRow.setAttribute) paceRow.setAttribute('title', paceReadout());
  host.appendChild(section('item', 'Slides', ...rows));
}

// Slides drawn in three colours (slide_colors.js): one choice colours the picture, the time and the small accents of all of them.
function sceneColoursRow(item) {
  const SC = window.KairoSlideColors, tint = SC.tintOfScenes(item.scenes);
  if (!tint) return null;
  const wear = (next, redraw) => {
    const id = activeLayer && activeLayer.id;
    item.scenes = SC.recolourScenes(item.scenes, next);
    activeLook.layers = SC.recolour(activeLook.layers, next);
    activeLayer = activeLook.layers.find(l => l.id === id) || null;
    scheduleItemStyleAutosave();
    renderPreview(); renderItemSlidesList();
    if (redraw) { renderLayersList(); renderProps(); renderItemTimerControls(); }
  };
  const MC = window.KairoMoodColors, F = window.KairoMoodColorsField, ctx = window.KairoShow.moodCtx();
  const moods = ctx.columns().map(m => ({ name: m.name, colors: MC.clean(m.colors) })).filter(m => m.colors);
  const now = () => MC.clean(Object.fromEntries(MC.KEYS.map((k, i) => [k, SC.tintOfScenes(item.scenes)[i]])));
  const set = (colors, redraw) => wear(MC.KEYS.map(k => colors[k]), redraw);
  const row = propField('Slides', F.field(ctx, { state: {}, colors: now, file: null, set: (c) => set(c, true), quiet: (c) => c && set(c, false), always: true, moods }));
  row.title = 'For all of these slides. While a mood with its own colours is up, they show in those.';
  return row;
}

document.getElementById('ts-item-theme-picker-btn')?.addEventListener('click', (e) => {
  if (!tsItemCtx) return;
  // Editing one slide of a Slides deck: the pick is that slide's own theme.
  const { item, slideIndex } = tsItemCtx;
  window.KairoService.openThemePopover(e.currentTarget, item, window.KairoService.hasSlideThemes(item) && slideIndex != null ? { slideIndices: [slideIndex] } : {});
});

// Small duplicate of service.js's themeForItem resolution logic (item.themeId
// lookup, else the primary output's assigned theme, else the first theme) —
// matches this codebase's existing precedent of each context owning its own
// small layer-renderer/resolver rather than cross-file exporting one.
function resolveItemBaseLook(item, slideIndex) {
  // A slide of a Slides deck can carry its own theme (block.themeId).
  const slideTheme = slideIndex != null ? window.KairoService?.slideThemeIdOf?.(item, slideIndex) : null;
  const versionOf = (id) => window.KairoService?.themeLookFor ? window.KairoService.themeLookFor(item, id) : looks.find(l => l.id === id);
  const own = slideTheme ? versionOf(slideTheme) : null;
  if (own) return own;
  // A theme on the whole deck restyles it and leaves its typed text off, here as on the output (deckLevelLook).
  const explicit = item.themeId ? (window.KairoService?.deckLevelLook ? window.KairoService.deckLevelLook(versionOf(item.themeId), item) : versionOf(item.themeId)) : null;
  if (explicit) return explicit;
  // A fresh timer segment has no themeId yet, and falling through to the
  // output's own assigned theme (built for verse/reference bindings) meant
  // Edit opened on a blank canvas with nothing showing what the countdown
  // would even look like. 'timer-big' always exists (a DEFAULT_LOOKS
  // entry, never deletable) so this never itself falls through to null.
  if (item.type === 'timer') {
    const countdown = looks.find(l => l.id === 'timer-big');
    // A timer with no design of its own is the plain one, the same as its card and the screen show: its time on black.
    if (countdown) {
      const plain = deepClone(countdown);
      plain.layers = (plain.layers || []).map(l => (l.type === 'background' && (l.role === 'backdrop' || !l.pos))
        ? { ...l, fill: 'solid', src: undefined, gradientStops: undefined, color: '#000000', color2: '#000000', opacity: 100 } : l);
      return plain;
    }
    return primaryOutputLook() || defaultLook() || null;
  }
  return primaryOutputLook() || defaultLook() || null;
}

// Builds the synthetic "look" item mode points activeLook at: a deep clone
// of the item's real base theme, namespaced so it can never collide with an
// actual theme id, with this specific slide's stored overrides (if any)
// merged field-by-field onto each text layer — a partial override (say, just
// font.size) must not blow away the rest of the base theme's settings.
// Media Bin support (index.html/service.js) — "set as background" doesn't
// touch the theme itself, it stores {src,kind} in the SAME per-slide
// override bag slideStyles already is (bgMedia is just one more field
// alongside __customLayers), then this prepends a real layer for it at
// render time and drops the theme's own flat background so the media
// actually shows instead of being covered by an opaque canvas fill drawn
// after it. Reuses the video-aware image-layer rendering already built for
// theme "image" layers (isVideoLayerSrc) — a background picked from the
// bin can be a video just as validly as a static image.
function applyBgMediaOverride(layers, bgMedia) {
  if (!bgMedia?.src) return layers;
  const synthetic = {
    id: '__bg-media', type: 'image', name: 'Background (Media Bin)', visible: true,
    src: bgMedia.src, fit: 'cover', opacity: 100, radius: 0,
    pos: { x: 0, y: 0, w: TS_DESIGN_W, h: TS_DESIGN_H },
  };
  return [synthetic, ...layers.filter(l => l.type !== 'background')];
}

function buildSyntheticLook(item, slideIndex) {
  // A timer item's scenes (segment.scenes — its slide storyboard) have no
  // shared base theme to diff against at all: each one IS a whole,
  // standalone layer set, same as a real theme is. So this is a straight
  // clone of that scene's own layers, not the base-theme-plus-per-slide-
  // override merge below — writeItemSlideStyleFromSynthetic's own scenes
  // branch is the reciprocal save path.
  if (item.type === 'timer' && item.scenes && item.scenes.length) {
    const scene = item.scenes[slideIndex] || item.scenes[0];
    return { id: `scene:${item.id}:${slideIndex}`, layers: deepClone(scene?.layers || []), ...(scene?.canvasSize ? { canvasSize: { ...scene.canvasSize } } : {}) };
  }
  // Same idea for a 'slides' item's own scene blocks (a ProPresenter
  // import preserved as-authored — see slidesFor's 'slides' case) — its
  // layers live directly on the block, not a separate item.scenes array.
  // A picture slide becomes picture layers the first time it is opened here (service_logic.js pictureSlideLayers).
  if (item.type === 'slides' && window.KairoServiceLogic?.pictureSlideLayers(item.blocks?.[slideIndex], item.fit, TS_DESIGN_W, TS_DESIGN_H)) window.KairoService?.saveService?.();
  if (item.type === 'slides' && item.blocks?.[slideIndex]?.layers) {
    return { id: `scene:${item.id}:${slideIndex}`, layers: deepClone(window.KairoService.themedSceneOf(item, item.blocks[slideIndex])), ...(item.blocks[slideIndex].canvasSize ? { canvasSize: { ...item.blocks[slideIndex].canvasSize } } : {}) };
  }
  const base = resolveItemBaseLook(item, slideIndex);
  const clone = deepClone(base) || { layers: [] };
  clone.id = `item-edit:${item.id}:${slideIndex}`;
  const overrides = item.slideStyles?.[slideIndex] || {};
  if (overrides.__canvasSize) clone.canvasSize = { ...overrides.__canvasSize };
  clone.layers = applyBgMediaOverride(clone.layers || [], overrides.bgMedia);
  (clone.layers || []).forEach(layer => {
    const ov = overrides[layer.id];
    if (!ov) return;
    // Was gated to text-only, same reason/fix as writeItemSlideStyleFromSynthetic's
    // matching guard above it (see that comment) — pos/opacity/fit/radius/
    // visible now apply to any layer type; font/shadow/outline/align/color
    // stay meaningful only for text since that's the only override shape
    // that ever gets computed for a non-text layer to begin with.
    if (ov.pos) layer.pos = { ...ov.pos };
    if (ov.font) layer.font = { ...layer.font, ...ov.font };
    if (ov.align) layer.align = ov.align;
    if (ov.color) layer.color = ov.color;
    if (ov.opacity !== undefined) layer.opacity = ov.opacity;
    if (ov.shadow) layer.shadow = { ...layer.shadow, ...ov.shadow };
    if (ov.outline) layer.outline = { ...layer.outline, ...ov.outline };
    if (ov.fit) layer.fit = ov.fit;
    if (ov.radius !== undefined) layer.radius = ov.radius;
    if (ov.graphic) layer.graphic = deepClone(ov.graphic);
    // Rotation, accent colour, photo look, a background's fill, build-in and
    // idle motion — the same merge every renderer does (layer_geometry.js).
    const ovKeys = [...overrideKeysOf(layer), ...(layer.type === 'background' ? FILL_OVERRIDE_KEYS : [])];
    Object.assign(layer, withLayerOverride(layer, deepClone(ov), ovKeys));
    // null: the slide took the setting away (glows switched off, say).
    ovKeys.forEach(k => { if (ov[k] === null) delete layer[k]; });
    ['build', 'idle'].forEach(k => {
      if (ov[k] === null) delete layer[k];
      else if (ov[k] !== undefined) layer[k] = deepClone(ov[k]);
    });
    if (ov.visible === false) layer.visible = false;
    if (ov.locked) layer.locked = true;
    if (ov.name) layer.name = ov.name;
  });
  // Item/slide-specific layers the operator added in Full-scale edit — not
  // part of the theme, so they're stored whole (see writeItemSlideStyleFromSynthetic)
  // rather than diffed. Appended last so they paint on top, matching Theme
  // Studio's own "new layer always goes on top" convention — reordered next
  // if this slide has its own saved z-order.
  (overrides.__customLayers || []).forEach(l => clone.layers.push(deepClone(l)));
  if (overrides.__layerOrder) clone.layers = applyLayerOrder(clone.layers, overrides.__layerOrder);
  return clone;
}
