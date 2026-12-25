// KAIRO — the helper works on slides and on where they are kept (helper_slides_logic.js reads the request), by what the item's own menu
// and the slide editor run. Every change to a deck or song can be undone; the deck is asked for when none was said and none is open.
(function () {
  'use strict';
  const L = window.KairoHelperSlidesLogic, { el } = window.KairoUI;
  const plain = (s) => window.KairoHelperLogic.plainText(s);
  const editable = (it) => it.type === 'slides' || it.type === 'song';
  const quoted = (it) => `“${it.title || 'Untitled'}”`;
  function after(ui, text, undo) {
    ui.say(text);
    const card = undo && ui.card(ui.row(ui.button('Undo', async () => { await undo(); card.replaceChildren(el('p', 'kh-note', 'Undone.')); })));
  }
  // The deck or song meant: by its name, else the one up or open, else the only one, else the one picked here.
  function which(ui, name, go, fits = editable) {
    const all = service ? service.items.filter(fits) : [], q = plain(name);
    if (!all.length) { ui.say('This playlist has nothing like that in it yet.'); return; }
    if (q) {
      const same = all.filter((x) => plain(x.title) === q), hits = same.length ? same : all.filter((x) => ` ${plain(x.title)} `.includes(` ${q} `));
      if (hits.length === 1) { go(hits[0]); return; }
      if (!hits.length) ui.say(`I can’t find “${name}” in ${service.name}.`);
      pick(ui, hits.length ? hits : all, go);
      return;
    }
    const live = String(liveSlideKey || ''), up = live && live.slice(0, live.lastIndexOf(':')), one = all.find((x) => x.id === activeItemId) || all.find((x) => x.id === up) || (all.length === 1 ? all[0] : null);
    if (one) go(one); else pick(ui, all, go);
  }
  function pick(ui, list, go) { ui.say('Which one?'); ui.card(ui.row(...list.slice(0, 12).map((x) => ui.button(x.title || 'Untitled', () => go(x))))); }
  // Changes an item, and answers how to put it back as it was.
  function keep(item) {
    const was = JSON.stringify(item);
    return () => {
      const it = findItem(item.id);
      if (!it) return;
      Object.keys(it).forEach((k) => { delete it[k]; });
      Object.assign(it, JSON.parse(was));
      refreshAfterSlideEdit(it);
    };
  }
  // Slide `n` of an item as an index (-1 is the last); null, and said, when it has none.
  function at(ui, item, n) {
    const many = slidesFor(item).length, i = n === -1 ? many - 1 : (n || 1) - 1;
    if (i >= 0 && i < many) return i;
    ui.say(`${quoted(item)} has ${many} ${many === 1 ? 'slide' : 'slides'}.`);
    return null;
  }
  const onSlide = (ui, d, go) => which(ui, d.name, (item) => { const i = at(ui, item, d.slide); if (i != null) go(item, i); });

  const DO = {
    lines: (ui, d) => which(ui, d.name, (item) => {
      const back = keep(item);
      setLinesPerSlide(item, d.n); refreshAfterSlideEdit(item);
      after(ui, `${quoted(item)} has ${d.n} ${d.n === 1 ? 'line' : 'lines'} on each slide.`, back);
    }),
    every: (ui, d) => which(ui, d.name, (item) => {
      const back = keep(item);
      if (d.sec) item.advanceSec = d.sec; else delete item.advanceSec;
      refreshAfterSlideEdit(item); retimeLive(item);
      after(ui, d.sec ? `${quoted(item)} moves on every ${d.sec} seconds once it is up.` : `${quoted(item)} waits for you now.`, () => { back(); retimeLive(findItem(item.id)); });
    }),
    duplicate: (ui, d) => onSlide(ui, d, (item, i) => {
      const back = keep(item);
      duplicateSlide(item, i);
      after(ui, `Copied slide ${i + 1} of ${quoted(item)}. The copy is right after it.`, back);
    }),
    delete: (ui, d) => onSlide(ui, d, (item, i) => {
      if (slidesFor(item).length < 2) { ui.say(`That is the only slide in ${quoted(item)}, so it stays.`); return; }
      bulkDeleteSlides(item, [i]);
      after(ui, `Slide ${i + 1} of ${quoted(item)} is deleted.`, () => undoSlideDelete());
    }),
    undelete(ui) {
      if (!slideDeletions.length) { ui.say('Nothing has been deleted since Kairo opened.'); return; }
      undoSlideDelete();
      ui.say('It’s back.');
    },
    edit: (ui, d) => onSlide(ui, d, (item, i) => { ui.leave(); openFullEdit(item.id, i); }),
    design: (ui, d) => onSlide(ui, d, (item, i) => { ui.leave(); window.KairoItemStyleEditor.open(item.id, i); }),
    layers: (ui) => which(ui, '', (item) => { ui.leave(); window.KairoItemStyleEditor.open(item.id, 0); }),
    put: (ui, d) => onSlide(ui, d, (item, i) => {
      ui.leave();
      window.KairoItemStyleEditor.open(item.id, i);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (d.what === 'picture' || d.what === 'qr') { document.getElementById(d.what === 'qr' ? 'ts-add-qr-btn' : 'ts-add-image-btn').click(); return; }
        if (d.what !== 'text') { tsShapeDefaults.shape = d.what; addShape({ x: TS_DESIGN_W / 2 - 240, y: TS_DESIGN_H / 2 - 160, w: 480, h: 320 }); return; }
        addTextBox({ x: TS_DESIGN_W / 2 - 450, y: Math.round(TS_DESIGN_H * 0.75), w: 0, h: 0 }, true);
        if (d.says) document.execCommand('insertText', false, d.says);
      }));
    }),
    to: (ui, d) => which(ui, d.name, (item) => {
      const dest = playlists.find((p) => p.name === d.playlist), from = service;
      if (dest.id === from.id) { ui.say(`${quoted(item)} is already in ${dest.name}.`); return; }
      if (dest.isDefault) { ui.say(`${dest.name} fills itself with what you import, so nothing is put there by hand.`); return; }
      const had = new Set(dest.items.map((x) => x.id)), index = from.items.indexOf(item);
      if (!(d.move ? moveItemToPlaylist(item.id, dest.id) !== false : copyItemToPlaylist(item.id, dest.id))) { ui.say('That couldn’t be done. Try again.'); return; }
      after(ui, `${quoted(item)} is in ${dest.name}${d.move && !from.isDefault ? ' now' : ' too'}.`, () => {
        dest.items = dest.items.filter((x) => had.has(x.id));
        if (d.move && !from.items.includes(item)) from.items.splice(index, 0, item);
        saveService(); renderSidebar(); renderStack();
      });
    }, () => true),
    place: (ui, d) => which(ui, d.name, (item) => {
      const list = service.items, was = list.map((x) => x.id), into = service;
      const put = (to, below) => {
        if (to.id !== item.id) moveItem(item.id, to.id, below);
        after(ui, `${quoted(item)} is ${d.by ? `${below ? 'below' : 'above'} ${quoted(to)}` : `at the ${d.at}`}.`, () => { into.items.sort((a, b) => was.indexOf(a.id) - was.indexOf(b.id)); saveService(); renderSidebar(); renderStack(); });
      };
      if (d.by) which(ui, d.by, (to) => put(to, d.at === 'below'), (x) => x.id !== item.id); else put(d.at === 'top' ? list[0] : list[list.length - 1], d.at === 'bottom');
    }, () => true),
    export(ui, d) {
      if (d.playlist == null) { which(ui, d.name, (item) => { ui.leave(); openExportDialog(item); }, canExportPptx); return; }
      const list = d.playlist ? playlists.find((p) => plain(p.name) === plain(d.playlist)) : service;
      if (!list) { ui.say(`There is no playlist called “${d.playlist}”.`); return; }
      ui.say(`Export ${list.name} as what?`);
      ui.card(ui.row(...[['PowerPoint', 'pptx'], ['ProPresenter', 'pro'], ['Kairo', 'kairo']].map(([label, format]) => ui.button(label, () => { ui.leave(); return exportPlaylist(list, format); }))));
    },
    find(ui, d) {
      const q = plain(d.text), hits = service.items.filter(editable).flatMap((it) => slidesFor(it).map((s, i) => ({ it, i, text: plain(s.text || (s.lines || []).join(' ')) }))).filter((x) => x.text.includes(q));
      if (!hits.length) { ui.say(`No slide in ${service.name} says “${d.text}”.`); return; }
      ui.say(hits.length === 1 ? 'Found one.' : `Found ${hits.length}.`);
      ui.card(ui.row(...hits.slice(0, 10).map((x) => ui.button(`${x.it.title} · slide ${x.i + 1}`, () => { ui.leave(); openFullEdit(x.it.id, x.i); }))));
    },
    thumbs(ui, d) {
      const bar = document.getElementById('svc-scale'), was = bar.value;
      const set = (v) => { bar.value = v; bar.dispatchEvent(new Event('input', { bubbles: true })); };
      showCenterView('stack');
      set(Number(was) + d.by * (Number(bar.max) - Number(bar.min)) / 4);
      after(ui, bar.value === was ? `They are as ${d.by > 0 ? 'big' : 'small'} as they go.` : `The slides are ${d.by > 0 ? 'bigger' : 'smaller'}.`, bar.value === was ? null : () => set(was));
    },
  };
  const read = (text) => L.read(text, playlists.map((p) => p.name));
  function take(ui, text) {
    const d = read(text);
    if (!d) return false;
    // "Add Way Maker to Midweek", with no Way Maker in the playlist that is open: Midweek is opened, and it is added there.
    if (d.slides === 'to' && !d.move && d.name && !service.items.some((x) => ` ${plain(x.title)} `.includes(` ${plain(d.name)} `))) {
      const dest = playlists.find((p) => p.name === d.playlist);
      if (dest.id !== service.id) switchPlaylist(dest.id);
      return false;
    }
    Promise.resolve(DO[d.slides](ui, d)).catch((err) => { kairoLogFailure('helper-slides')(err); ui.say('That didn’t work. Try it again.'); });
    return true;
  }
  window.KairoHelperSlides = { take, reads: (text) => !!read(text) };
})();
