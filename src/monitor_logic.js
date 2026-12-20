// KAIRO — the Monitor's decisions, kept apart from the page so they can be tested: which screens the preview's dropdown lists and
// in what order, which screen the big preview shows, and when the preview says "Nothing on screen".
(function (root) {
  'use strict';

  const MAIN = 'main';

  // One entry per screen: Main first (the main screen's own page, so it is not listed twice), the other screens as they are set
  // up, Monitors (stage screens) last. OBS is a link to one of the screens, not a screen. `outputs` are allConfiguredOutputs()
  // rows; `isOn` says whether a screen is switched on.
  function tiles(outputs, { primaryId, isOn }) {
    const rest = (outputs || []).filter(o => o.type !== 'obs' && o.id !== primaryId);
    const tile = (o, main) => ({
      key: main ? MAIN : o.id, type: main ? 'main' : o.type, name: main ? 'Main' : o.name, output: main ? null : o,
      stage: !main && !!o.monitor, live: main || !!isOn(o),
    });
    const main = (outputs || []).find(o => o.id === primaryId);
    return [tile(main || { id: primaryId }, true), ...rest.filter(o => !o.monitor).map(o => tile(o)), ...rest.filter(o => o.monitor).map(o => tile(o))];
  }

  // A screen that is off is marked Off and can still be looked at: the preview shows what it would show, to set it up first.
  const options = (list) => list.map(t => ({ value: t.key, label: t.live ? t.name : `${t.name} · Off` }));

  // The screen the big preview shows: the one picked while it is still there, else Main.
  function bigScreen(list, key) {
    return list.find(t => t.key === key) || list[0];
  }

  // The preview says "Nothing on screen" when no layer holds anything, no overlay is up and no background is playing (`playing`:
  // a mood's clip, or the screen's own). Monitors always show their own clock or timer, so for them it never does.
  function nothingOnScreen(on, overlays, t, playing) {
    if (t && t.stage) return false;
    const o = on || {};
    return !(o.media || o.slide || o.timer || o.bible || overlays > 0 || playing);
  }

  // What is up now but switched off for this one screen, in the words of Style this screen and Output Control, so the
  // preview can say why it is missing there. `on`: the layers holding something (as for nothingOnScreen); `layers`: the
  // screen's own layer switches (settings.outputLayers[id], a missing one is on); `hide`: what its style hides on slides.
  const OFF_NAMES = [['bible', 'Scripture'], ['slide', 'Slides and songs'], ['timer', 'Timer'], ['media', 'Media']];
  function offHere(on, layers, hide, t) {
    if (t && t.stage) return [];
    const o = on || {}, l = layers || {}, h = Array.isArray(hide) ? hide : [];
    const off = OFF_NAMES.filter(([k]) => o[k] && l[k] === false).map(([, name]) => name);
    if (o.slide && l.slide !== false) {
      if (h.includes('words')) off.push('Words');
      if (h.includes('pictures')) off.push('Images');
    }
    return off;
  }

  const api = { MAIN, tiles, options, bigScreen, nothingOnScreen, offHere };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoMonitor = api;
})(typeof window !== 'undefined' ? window : globalThis);
