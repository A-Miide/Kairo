// KAIRO — the helper puts a theme on an output, a deck or song, or one slide, the way their own pickers do (pickOutputTheme,
// setItemTheme): "use the Midnight theme on the projector". It asks which theme, or where, when that wasn't said.
(function () {
  'use strict';
  const { el } = window.KairoUI, H = window.KairoHelperLogic;
  const outputs = () => themeScreens().map((o) => ({ id: o.id, name: o.name, type: o.type || 'display' }));
  const named = (id) => (looks.find((l) => l.id === id) || {}).name;
  const editable = (it) => it && (it.type === 'slides' || it.type === 'song');
  // The slide meant by "this slide": the number said, the ones picked, or the one on the screens.
  function slidesMeant(item, n) {
    const live = String(window.KairoService.liveSlideKey() || ''), many = slidesFor(item).length;
    const at = n ? [n - 1] : item.id === activeItemId && selectedSlideIndices.size ? [...selectedSlideIndices] : live.startsWith(`${item.id}:`) ? [Number(live.slice(item.id.length + 1))] : [];
    return at.filter((i) => i >= 0 && i < many);
  }

  function take(ui, text) {
    const asked = H.themeIn(text, looks, outputs());
    if (!asked) return false;
    // A deck or song by its name: "use Midnight on Way Maker".
    const said = ` ${H.plainText(text)} `, item = asked.screens.length || !service ? null : service.items.filter((it) => editable(it) && H.plainText(it.title).length > 2 && said.includes(` ${H.plainText(it.title)} `)).sort((a, b) => b.title.length - a.title.length)[0];
    if (item) { asked.where = asked.slide ? 'slide' : 'item'; asked.item = item; }
    const called = !asked.theme && /\b(?:use|put|apply|give|set)\b.*?\bthe ([\p{Lu}\d][\p{L}\d ]*?) theme\b/u.exec(text);
    if (called) ui.say(`There’s no theme called ${called[1]}.`);
    place(ui, asked, (spot) => (asked.theme ? put(ui, spot, asked.theme) : which(ui, spot)));
    return true;
  }
  // Where it goes: { name, was(), set(themeId) }.
  const onOutputs = (list) => ({ name: list.map((o) => o.name).join(', '), was: () => list.map((o) => [o.id, outputThemeMap()[o.id]]), back: (was) => was.forEach(([id, theme]) => pickOutputTheme(id, theme)), set: (id) => list.forEach((o) => pickOutputTheme(o.id, id)) });
  function onItem(item, idx) {
    const now = () => findItem(item.id);
    return {
      name: idx ? `${idx.length === 1 ? `slide ${idx[0] + 1}` : `${idx.length} slides`} of “${item.title}”` : `“${item.title}”`,
      was: () => JSON.parse(JSON.stringify({ themeId: now().themeId ?? null, slides: slidesFor(now()).map((_, i) => slideThemeIdOf(now(), i)) })),
      back: (was) => { const it = now(); if (!it) return; setItemTheme(it, null, was.themeId); if (hasSlideThemes(it)) was.slides.forEach((t, i) => { if (t) setItemTheme(it, [i], t); }); },
      set: (id) => now() && setItemTheme(now(), idx, id),
    };
  }
  function place(ui, asked, go) {
    const outs = outputs(), open = findItem(activeItemId), items = service ? service.items.filter(editable) : [];
    if (asked.where === 'output') {
      const list = asked.screens.length ? outs.filter((o) => asked.screens.includes(o.id)) : outs;
      if (asked.screens.length || outs.length === 1 || asked.verses) { go(onOutputs(list)); return; }
    } else if (asked.where) {
      const aim = (item) => {
        if (asked.where === 'item' || !hasSlideThemes(item)) { go(onItem(item, null)); return; }
        const idx = slidesMeant(item, asked.slide);
        if (idx.length) { go(onItem(item, idx)); return; }
        ui.say('Which slide?');
        ui.card(ui.row(...slidesFor(item).slice(0, 24).map((_, i) => ui.button(String(i + 1), () => go(onItem(item, [i]))))));
      };
      if (asked.item) { aim(asked.item); return; }
      if (editable(open)) { aim(open); return; }
      if (items.length === 1) { aim(items[0]); return; }
      if (!items.length) { ui.say('There are no slides or songs in this playlist yet.'); return; }
      ui.say('Which one?');
      ui.card(ui.row(...items.slice(0, 10).map((it) => ui.button(it.title, () => aim(it)))));
      return;
    }
    const pick = outs.map((o) => ui.button(o.name, () => go(onOutputs([o]))));
    if (outs.length > 1) pick.unshift(ui.button('Every output', () => go(onOutputs(outs))));
    if (!asked.where && editable(open)) pick.push(ui.button(open.title, () => go(onItem(open, null))));
    if (!pick.length) { ui.say('There are no outputs yet. Add one in Settings, Outputs.'); return; }
    ui.say('Where should the theme go?');
    ui.card(ui.row(...pick));
  }
  function which(ui, spot) {
    const n = 6;
    let at = 0;
    const host = el('div'), draw = () => host.replaceChildren(ui.tiles(looks.slice(at, at + n).map((l) => {
      const pic = el('span', 'kh-slide');
      requestAnimationFrame(() => window.KairoService.renderLookThumbnail(pic, l));
      return { name: l.name, picture: pic, pick: () => put(ui, spot, l.id) };
    })));
    draw();
    ui.say(`Which theme for ${spot.name}?`);
    ui.card(host, ...(looks.length > n ? [ui.row(ui.button('More themes', () => { at = at + n < looks.length ? at + n : 0; draw(); }))] : []));
    ui.expect((t) => { const l = looks.find((x) => x.name.toLowerCase() === t.trim().toLowerCase().replace(/\s+theme$/, '')); if (l) put(ui, spot, l.id); return !!l; });
  }
  function put(ui, spot, id) {
    const was = spot.was();
    const cut = spot.set(id);
    ui.say(`${spot.name[0].toUpperCase()}${spot.name.slice(1)} now ${/, /.test(spot.name) ? 'use' : 'uses'} ${named(id)}.${cut && cut.now ? ` It shows one line at a time, so ${cut.was} slides became ${cut.now}.` : ''}`);
    const card = ui.card(ui.row(ui.button('Undo', () => { spot.back(was); card.replaceChildren(el('p', 'kh-note', 'Undone.')); }), ui.button('Another theme', () => which(ui, spot))));
  }

  window.KairoHelperTheme = { take };
})();
