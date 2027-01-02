// KAIRO — the colours field shared by the mood window, Style this screen and a timer's slides: one field showing the three colours in use and
// their name. A click opens every way to choose them: one colour of your own (the others made from it), a slide look, a blend
// read from the background, and each of the three by hand. The caller keeps the colours (mood_colors.js says what they are).
(function () {
  'use strict';
  const MC = () => window.KairoMoodColors;

  // The slide creator's looks as colours: the one last used for slides first (with its own colours), then the rest.
  function slideLooks() {
    const SS = window.KairoSermonSlides;
    if (!SS || !SS.KITS) return [];
    let last = null;
    try { last = JSON.parse(localStorage.getItem('kairo-sermon-slides') || 'null'); } catch { /* none kept */ }
    const out = [];
    if (last && last.kit) out.push({ name: `${SS.kitById(last.kit).name} (your slides)`, colors: MC().fromLook(SS.withColors(SS.kitById(last.kit), last.colors)) });
    SS.KITS.forEach(k => out.push({ name: k.name, colors: MC().fromLook(k) }));
    const seen = new Set();
    return out.filter(l => l.colors && !seen.has(JSON.stringify(l.colors)) && seen.add(JSON.stringify(l.colors)));
  }

  // The theme editor's colour field: its swatch and hex code.
  function colorInput(el, value, onChange, label) {
    if (typeof colorField === 'function') return colorField(value, onChange, label);
    const i = el('input');
    i.type = 'color'; i.value = value; i.setAttribute('aria-label', label);
    i.addEventListener('change', () => onChange(i.value));
    return i;
  }

  // Reads the blends of the background now, so they are ready when the field is opened. `state.blends` is `{ key, list }`.
  function prepare(state, file) {
    const key = file ? file.src : '';
    if (!(state.blends && state.blends.key === key)) MC().suggestFor(file).then(list => { state.blends = { key, list }; });
  }

  // `o`: { state, colors() (the colours now), file (the background they colour, or null), set(colors, tint) (a pick from the list),
  // quiet(colors, extra) (a colour being dragged), tintOn (the change that makes the background wear them, or null), always (there
  // are always colours: no way to have none), moods (the church's moods to pick from, each { name, colors }) }.
  function field({ el, button }, o) {
    const same = (a, b) => !!a && !!b && MC().KEYS.every(k => a[k] === b[k]);
    const bar = (colors) => { const b = el('span', 'me-blend-bar'); MC().KEYS.forEach(k => { const x = el('span'); x.style.background = colors[k]; b.appendChild(x); }); return b; };
    const colors = o.colors();
    const named = () => {
      const all = (o.moods || []).concat(slideLooks(), (o.state.blends && o.state.blends.list) || [], MC().ownBlend(o.file));   // its own colours have their name at once, before the blends are read
      const hit = colors && all.find(x => same(x.colors, colors));
      return !colors ? 'None' : hit ? hit.name.replace(/ \(your slides\)$/, '') : 'Custom';
    };
    const f = button('', 'ts-field me-colors-field', () => open(), 'Choose colours');
    f.setAttribute('aria-haspopup', 'dialog');
    if (colors) f.appendChild(bar(colors)); else f.appendChild(el('span', 'me-blend-bar me-none'));
    const name = el('span', 'me-colors-name', named());
    f.append(name, el('span', 'ts-props-chevron'));
    // A blend read from the background: it has its name once they are read.
    if (name.textContent === 'Custom') MC().suggestFor(o.file).then(list => { const hit = list.find(x => same(x.colors, colors)); if (hit) name.textContent = hit.name; });
    const open = () => openPopover(f, (pop) => {
      const now = o.colors(), box = el('div', 'me-color-pop');
      const pick = (c) => { closePopover(); o.set(c, true); };
      const swatch = (x, cls) => {
        const on = same(now, x.colors);
        const n = button('', cls + (on ? ' active' : ''), () => pick(x.colors), x.name);
        n.setAttribute('aria-pressed', String(on));
        n.appendChild(bar(x.colors));
        return n;
      };
      const group = (title, ...kids) => { const g = el('div', 'me-pop-group'); g.append(el('div', 'me-sub', title), ...kids); box.appendChild(g); };
      group('Your colour', colorInput(el, (now || {}).main || '#2f86ff', (v) => o.quiet(MC().fromOne(v), o.tintOn), 'One colour; the others are made from it'));
      if ((o.moods || []).length) { const g = el('div', 'me-looks'); g.append(...o.moods.map(x => swatch(x, 'me-look-swatch'))); group('Your moods', g); }
      const looks = slideLooks();
      if (looks.length) { const g = el('div', 'me-looks'); g.append(...looks.map(x => swatch(x, 'me-look-swatch'))); group('Slide looks', g); }
      const blends = el('div', 'me-looks');
      const fill = (list) => blends.replaceChildren(...list.map(x => swatch(x, 'me-look-swatch')));
      if (o.state.blends) fill(o.state.blends.list);
      else { blends.appendChild(el('span', 'ss-dim', 'Reading its colours…')); MC().suggestFor(o.file).then(list => { o.state.blends = { key: o.file ? o.file.src : '', list }; fill(list); }); }
      group(o.file ? 'From this background' : 'Suggested', blends);
      if (now) {
        const fine = el('div', 'me-fine');
        MC().KEYS.forEach(k => { const r = el('label', 'me-fine-row'); r.append(el('span', '', { main: 'Main', second: 'Second', light: 'Light' }[k]), colorInput(el, now[k], (v) => o.quiet(Object.assign({}, o.colors(), { [k]: v })), `${k} colour`)); fine.appendChild(r); });
        group('Fine-tune', fine);
        if (!o.always && !(o.file && MC().ownColors(o.file.src))) box.appendChild(button('No colours', 'ts-field-btn', () => { closePopover(); o.set(null, false); }, 'The background as it was made'));
      }
      pop.appendChild(box);
    });
    return f;
  }

  const style = document.createElement('style');
  style.textContent = `
    .me-blend-bar { display: flex; height: 28px; border-radius: 4px; overflow: hidden; }
    .me-blend-bar > span { flex: 1; }
    .me-colors-field { display: flex; align-items: center; gap: 8px; width: 100%; cursor: pointer; text-align: left; }
    .me-colors-field .me-blend-bar { width: 54px; height: 18px; flex: none; }
    .me-colors-field .me-none { background: repeating-linear-gradient(135deg, var(--border-md) 0 4px, transparent 4px 8px); border-radius: 4px; }
    .me-colors-field .ts-props-chevron { transform: rotate(45deg) translate(-2px, -2px); }   /* points down: it opens */
    .me-colors-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .svc-popover:has(.me-color-pop) { max-width: 320px; width: 300px; z-index: 950; }   /* over the mood window and the screen's style window (900) */
    .me-color-pop { display: flex; flex-direction: column; gap: var(--space-3); padding: 4px; }
    .me-pop-group .me-sub { margin-top: 0; }
    .me-fine { display: flex; flex-direction: column; gap: 6px; }
    .me-fine-row { display: grid; grid-template-columns: 64px 1fr; align-items: center; gap: 8px; font-size: var(--fs-sm); color: var(--text-2); }
    .me-sub { font-size: var(--fs-xs); color: var(--text-3); margin: var(--space-2) 0 4px; }
    .me-looks { display: grid; grid-template-columns: repeat(auto-fill, minmax(34px, 1fr)); gap: 6px; }
    .me-look-swatch { padding: 3px; border: 1px solid var(--border-md); border-radius: var(--radius-sm); background: none; cursor: pointer; }
    .me-look-swatch .me-blend-bar { height: 22px; }
    .me-look-swatch:hover { border-color: var(--text-3); }
    .me-look-swatch.active { border-color: var(--brand); }
  `;
  document.head.appendChild(style);

  window.KairoMoodColorsField = { field, prepare };
})();
