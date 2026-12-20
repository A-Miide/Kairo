'use strict';

// ── Where a theme is used, for Theme Studio ────────────────────────────────
// themeUsers: the screens whose theme it is, the playlists and timer segments that pick it, and whether it is on a
// screen now (a screen shows it, or what is live does). Monitors have their own themes and are left out by the caller.

// screens: [{ id, name, ownStyle }] (`ownStyle`: its settings change how words look, so the theme is not the whole story); themeMap: output id → theme id; playlists: [{ name, items }]; itemThemeIds(item): the
// theme ids an item picks; liveThemeId: the theme of what is live, or null.
function themeUsers(themeId, { screens = [], themeMap = {}, playlists = [], itemThemeIds, liveThemeId = null }) {
  const onScreens = screens.filter(s => themeMap[s.id] === themeId).map(s => (s.ownStyle ? `${s.name} (own style)` : s.name));
  const items = [];
  for (const pl of playlists) {
    const using = (pl.items || []).filter(it => itemThemeIds(it).has(themeId));
    if (using.some(it => it.type !== 'timer')) items.push(`${pl.name} playlist`);
    using.filter(it => it.type === 'timer').forEach(it => items.push(`${it.title || 'Timer'} timer`));
  }
  return { screens: onScreens, items, onScreen: onScreens.length > 0 || liveThemeId === themeId };
}

// The outputs a theme can be used on: every one but the Monitors (they have their own themes), the main one named so.
// outputs: [{ id, name, monitor }] as Settings → Outputs lists them.
function themeTargets(outputs, primaryId) {
  return outputs.filter(o => !o.monitor).map(o => ({ id: o.id, name: o.id === primaryId ? 'Main screen' : (o.name || 'Screen') }));
}

if (typeof module !== 'undefined') module.exports = { themeUsers, themeTargets };
