// KAIRO — the "Own style" tag: a screen whose own settings change how words look (smaller words, extra text areas, a shade, its
// own overlays) says so wherever screens are listed, so it is never a surprise that it differs from its theme. Hover tells what
// the style does, in plain words; a click opens that screen's settings in Room → Screens (show_studio.js).
// `ids`: the screen, or the screens that share a picture. Returns null when nothing is set.
function ownStyleTag(ids, mk) {
  const S = window.KairoScreens;
  const text = S && S.ownStyleOf(typeof settings !== 'undefined' ? settings : {}, ids);
  if (!text) return null;
  const tag = mk('span', 'own-style-tag', 'Own style');
  tag.setAttribute('role', 'button');
  tag.tabIndex = 0;
  tag.title = `${text}. Click to open this screen’s settings.`;
  const open = (e) => { e.stopPropagation(); e.preventDefault(); window.KairoShow?.openRoom(ids[0]); };
  tag.addEventListener('click', open);
  tag.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') open(e); });
  return tag;
}
