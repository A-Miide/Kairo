'use strict';

// The plain rules behind saving the playlists and the slide follower, apart so node can test them
// (service.test.js). The page reads them as window.KairoServiceLogic.
(function (root) {
  // The wait between tries to reach the server: 1 s, doubling, at most 10 s. It never gives up.
  const diskRetryDelay = (attempt) => Math.min(10000, 1000 * 2 ** attempt);

  // Saves run one at a time. One asked for while another runs goes once more after it, with the
  // state as it is then, so an older save never lands after a newer one. `run` reports its own failures.
  function serialSaves(run) {
    let running = null, again = false;
    return function save() {
      if (running) { again = true; return running; }
      running = (async () => {
        try { do { again = false; await run(); } while (again); } finally { running = null; }
      })();
      return running;
    };
  }

  // A request sent as the window closes (fetch keepalive) carries at most 64 KB.
  const KEEPALIVE_MAX_BYTES = 64 * 1024;
  const fitsKeepalive = (body) => body.length <= KEEPALIVE_MAX_BYTES && new TextEncoder().encode(body).length <= KEEPALIVE_MAX_BYTES;

  // What a running follower does after the playlists changed: its item is gone, it stops; the item
  // was replaced or its slides changed (reordered, split, edited), it starts again on the new ones.
  function followerChange(started, item, key) {
    if (!item) return 'stop';
    return item !== started.item || key !== started.key ? 'restart' : null;
  }

  // Every playlist and item a set of playlists holds, as keys: 'p:<playlist id>', 'i:<playlist id>/<item id>'.
  function playlistKeys(list) {
    const keys = new Set();
    for (const p of list || []) {
      if (!p || p.id == null) continue;
      keys.add(`p:${p.id}`);
      for (const it of p.items || []) if (it && it.id != null) keys.add(`i:${p.id}/${it.id}`);
    }
    return keys;
  }

  // An assistant added to the saved playlists (mcp.rs): what it added comes into the page's own,
  // changed in place, so the page's order and its unsaved edits stay. Added is what the disk has and
  // the page has never had (`known`: the keys of what the page last saved or read). Something the
  // page had and has since removed stays removed. A new playlist goes at the end, new items at the
  // end of their playlist (an assistant only ever appends). Answers how many were added.
  function mergeAddedPlaylists(local, disk, known) {
    let added = 0;
    for (const dp of disk || []) {
      if (!dp || dp.id == null) continue;
      const lp = local.find(p => p && p.id === dp.id);
      if (!lp) {
        if (!known.has(`p:${dp.id}`)) { local.push(dp); added++; }
        continue;
      }
      if (!Array.isArray(lp.items)) lp.items = [];
      const have = new Set(lp.items.map(it => it && it.id));
      for (const it of dp.items || []) {
        if (!it || it.id == null || have.has(it.id) || known.has(`i:${dp.id}/${it.id}`)) continue;
        lp.items.push(it);
        have.add(it.id);
        added++;
      }
    }
    return added;
  }

  // A song's slides are cut from its verses a few lines at a time, but the lyric follower tracks the line being sung. Which slide
  // of the verse on screen holds that line: the first one at or after the slide up that has it (a line repeated in a verse is the
  // next time, not an earlier one), or -1 when it is the slide already up, or none of this verse's. `lineKey(text)` folds a lyric
  // line the way the follower does; `slides` are the song's slides ({ blockIndex, lines }).
  function slideForLine(slides, current, blockIdx, key, lineKey) {
    const cur = slides[current];
    if (!cur || cur.blockIndex !== blockIdx || !key) return -1;
    for (let i = current; i < slides.length && slides[i].blockIndex === blockIdx; i++) {
      if ((slides[i].lines || []).some((l) => lineKey(l) === key)) return i === current ? -1 : i;
    }
    return -1;
  }

  // Where each slide of a song ends in the follower's lines: a Map of the line's index to the slide's. A slide that ends inside a
  // line (a long one cut in two) has none. `lineKey` is as for slideForLine.
  function slideEnds(slides, lines, lineKey) {
    const ends = new Map(), sung = new Map();
    slides.forEach((s, i) => {
      const before = sung.get(s.blockIndex) || 0;
      const upTo = before + lineKey((s.lines || []).join(' ')).length;
      sung.set(s.blockIndex, upTo);
      let at = 0;
      for (const [n, l] of lines.entries()) {
        if (l.blockIdx !== s.blockIndex) continue;
        at += l.s.length;
        if (at === upTo && upTo > before) { ends.set(n, i); break; }
      }
    });
    return ends;
  }

  // 4.9.1 kept a Doxology section in a hidden playlist. It is an ordinary playlist now, so a church's decks stay, each
  // keeping its title as the header it showed on screen; an empty one is dropped.
  function showHiddenPlaylists(all) {
    const playlists = all.filter((p) => !p.hidden || (p.items || []).length);
    let changed = playlists.length !== all.length;
    playlists.forEach((p) => {
      if (!p.hidden) return;
      delete p.hidden;
      delete p.pinnedId;
      (p.items || []).forEach((it) => { if (it.type === 'slides') it.titleHeader = true; });
      changed = true;
    });
    return { playlists, changed };
  }

  // There is one Default playlist. A window that started with no playlists of its own makes an empty one, and
  // reading the disk's playlists in beside it then left two. The one holding the most stays; any items the others
  // hold move into it, so nothing is lost. Answers the id kept, or null when there was nothing to fix.
  function oneDefault(playlists) {
    const defaults = playlists.filter((p) => p.isDefault);
    if (defaults.length < 2) return null;
    const kept = defaults.reduce((a, b) => ((b.items || []).length > (a.items || []).length ? b : a));
    kept.items = kept.items || [];
    const have = new Set(kept.items.map((it) => it.id));
    defaults.forEach((p) => {
      if (p === kept) return;
      (p.items || []).forEach((it) => { if (!have.has(it.id)) { kept.items.push(it); have.add(it.id); } });
      playlists.splice(playlists.indexOf(p), 1);
    });
    return kept.id;
  }

  // Takes the items `gone(playlist, item)` picks out of every playlist and answers how to put them back where they
  // were: a function of the playlists as they are then. null when nothing was taken.
  function takeItems(playlists, gone) {
    const taken = [];
    for (const p of playlists) {
      const kept = [];
      p.items.forEach((item, at) => (gone(p, item) ? taken.push({ playlistId: p.id, at, item }) : kept.push(item)));
      if (kept.length < p.items.length) p.items = kept;
    }
    if (!taken.length) return null;
    return (now) => {
      for (const { playlistId, at, item } of taken) {
        const p = now.find((x) => x.id === playlistId);
        if (p && !p.items.some((i) => i.id === item.id)) p.items.splice(Math.min(at, p.items.length), 0, item);
      }
    };
  }

  // Removes one slide's content from a deck or song and answers how to put it back: a function of the item's blocks
  // as they are then. A song's verse that was typed into since is left alone rather than overwritten.
  function removeSlide(type, blocks, index, slide, shiftBreaks) {
    if (type === 'slides') {
      const [gone] = blocks.splice(index, 1);
      return gone ? (now) => { now.splice(Math.min(index, now.length), 0, gone); } : null;
    }
    const at = slide && slide.blockIndex;
    if (type !== 'song' || at == null) return null;
    const block = blocks[at];
    const was = JSON.parse(JSON.stringify(block));
    block.lines.splice(slide.lineStart, slide.lineEnd - slide.lineStart);
    shiftBreaks(block, slide.lineStart, -(slide.lineEnd - slide.lineStart));
    if (!block.lines.length && blocks.length > 1) {
      blocks.splice(at, 1);
      return (now) => { now.splice(Math.min(at, now.length), 0, was); };
    }
    const left = JSON.stringify(block);
    return (now) => {
      const k = now.findIndex((b) => JSON.stringify(b) === left);
      if (k >= 0) now[k] = was;
    };
  }

  // Seconds a slide stays up before the deck moves on by itself; 0 is "wait for the operator". The slide's own
  // time (its block's `sec`, 0 included) wins over the deck's.
  function slideSeconds(item, slide, index) {
    const block = item?.blocks?.[item.type === 'song' ? slide?.blockIndex : index];
    const sec = Number(block?.sec ?? item?.advanceSec ?? 0);
    return sec > 0 ? sec : 0;
  }

  // Where a timed slide goes next, or null to stay. Looping goes back to the first slide.
  function nextTimedSlide(count, index, loop) {
    if (index + 1 < count) return index + 1;
    return loop && count > 1 ? 0 : null;
  }

  // A deck with a time on it moves by the clock, not by what is heard.
  function isTimedDeck(item) {
    return !!item && (item.advanceSec > 0 || (item.blocks || []).some(b => b.sec > 0));
  }

  // ── The playlist menu (the ⋯ on a playlist row, and its right-click) ──────────────────────────────
  // What it offers, in groups. `id` names the action for the page to run; Default can only be exported, because it
  // can't be renamed, copied or deleted. Items that can't be exported (a timer, a Bible reading) are left out of
  // the files, so a playlist with none has nothing to export.
  const EXPORTABLE = ['slides', 'song', 'scripture', 'image'];
  const exportableItems = (p) => ((p && p.items) || []).filter((i) => EXPORTABLE.includes(i.type));
  function playlistMenuPlan(p) {
    const none = !exportableItems(p).length;
    return [
      ...(p && p.isDefault ? [] : [[{ id: 'rename', label: 'Rename' }, { id: 'duplicate', label: 'Duplicate' }, { id: 'delete', label: 'Delete', danger: true }]]),
      [{ id: 'export', label: 'Export playlist', disabled: none, submenu: [
        { id: 'export:pptx', label: 'PowerPoint' }, { id: 'export:pro', label: 'ProPresenter' }, { id: 'export:kairo', label: '.kairo' }] }],
      [{ id: 'notes', label: 'Recap' }, { id: 'transcript', label: 'Transcript' }, { id: 'verses', label: 'Verses' }],
    ];
  }

  // One file name for each exported item: its title, made safe for a file, and a number after a name already used,
  // so two items called the same never replace one another.
  function exportNames(items, clean) {
    const used = new Set();
    return items.map((item) => {
      const base = clean(item.title) || 'Kairo slides';
      let name = base;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`;
      used.add(name.toLowerCase());
      return { item, name };
    });
  }

  // A playlist copied: its items made new (own ids, no link to the Default copy they came from), named after the original.
  function copyPlaylist(p, uid, name) {
    return { id: uid('pl'), name, items: (p.items || []).map((i) => { const c = JSON.parse(JSON.stringify(i)); c.id = uid(i.type); delete c.libraryId; return c; }) };
  }

  // The verses a reference or phrase found, as one playlist item. One verse is the scripture item the assistant's
  // add-to-playlist makes (mcp.rs scripture_item). A run is a deck with a slide for each verse, which carries its own
  // reference and book/chapter/verse so each slide shows and sends as the verse it is, and Next/Previous stay inside it.
  function scriptureItem(verses, uid, themeId, title) {
    const list = verses || [];
    if (!list.length) return null;
    if (list.length === 1) {
      const v = list[0];
      return { id: uid('scr'), type: 'scripture', title: title || v.reference, ref: v.reference, text: v.text || '', book: v.book || null, chapter: v.chapter || null, verse: v.verse || null, themeId: themeId || null };
    }
    return {
      id: uid('slides'), type: 'slides', title: title || scriptureTitle(list), themeId: themeId || null,
      blocks: list.map((v) => ({ label: v.reference, text: v.text || '', ref: v.reference, book: v.book || null, chapter: v.chapter || null, verse: v.verse || null })),
    };
  }

  // The title a run of verses gets: "John 3:16–18", "John 3:16–4:2", or the one verse's own reference.
  function scriptureTitle(verses) {
    const list = verses || [];
    if (!list.length) return '';
    const first = list[0], last = list[list.length - 1];
    if (list.length === 1 || !first.book || first.book !== last.book) return first.reference || '';
    if (first.chapter === last.chapter) return `${first.book} ${first.chapter}:${first.verse}–${last.verse}`;
    return `${first.book} ${first.chapter}:${first.verse}–${last.chapter}:${last.verse}`;
  }

  // A picture as a layer of its own: its real shape, its real size unless that is more than the canvas, in the middle.
  function pictureLayer(src, name, w, h, W, H) {
    const k = w && h ? Math.min(W / w, H / h, 1) : 0;
    const pw = k ? Math.round(w * k) : Math.round(W / 2), ph = k ? Math.round(h * k) : Math.round(H / 2);
    return {
      id: 'image-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), type: 'image',
      name: String(name || '').replace(/\.[^.]+$/, '').slice(0, 24) || 'Image', visible: true, src, fit: 'fill', opacity: 100, radius: 0,
      naturalW: w, naturalH: h,
      pos: { x: Math.round((W - pw) / 2), y: Math.round((H - ph) / 2), w: pw, h: ph },
    };
  }
  // A picture dropped on a deck: a new slide of the deck (its theme behind), with the picture added to it as the editor's Image button does.
  // `backdrop` { layers, canvasSize }: the deck's own background, where its slides carry their design. The file's name is kept for the slide follower.
  function newPictureSlide(number, src, name, w, h, W, H, backdrop) {
    const block = { label: `Slide ${number}`, text: '', imageFileName: name }, picture = pictureLayer(src, name, w, h, W, H);
    return backdrop ? { ...block, ...backdrop, layers: [...backdrop.layers, picture] } : { ...block, style: { __customLayers: [picture] } };
  }

  // A picture slide (a block holding just `image`) made editable: the same picture as layers, on black, so the slide editor can move, resize,
  // crop, reorder and delete it like any image the operator adds. `fit` is how the deck showed it until now. Does nothing to a slide that
  // already has layers. The block keeps `image` (the slide follower and a later Replace read it) and gets `pictureLayers` so slidesFor draws the layers.
  function pictureSlideLayers(block, fit, W, H) {
    if (!block || !block.image || block.layers) return false;
    const full = { x: 0, y: 0, w: W, h: H };
    block.layers = [
      { id: 'picture-bg', type: 'background', name: 'Background', visible: true, fill: 'solid', color: '#000000', color2: '#000000', opacity: 100, angle: 0, radius: 0, pos: { ...full } },
      { id: 'picture-1', type: 'image', name: String(block.imageFileName || 'Picture').replace(/\.[^.]+$/, '').slice(0, 24) || 'Picture', visible: true, src: block.image, fit: fit === 'cover' || fit === 'fill' ? fit : 'contain', opacity: 100, radius: 0, pos: { ...full } },
    ];
    block.canvasSize = { w: W, h: H };
    block.pictureLayers = true;
    return true;
  }

  const API = { pictureLayer, newPictureSlide, pictureSlideLayers, scriptureItem, scriptureTitle, oneDefault, playlistMenuPlan, exportableItems, exportNames, copyPlaylist, slideSeconds, nextTimedSlide, isTimedDeck, removeSlide, takeItems, showHiddenPlaylists, slideForLine, slideEnds, diskRetryDelay, serialSaves, fitsKeepalive, followerChange, playlistKeys, mergeAddedPlaylists, KEEPALIVE_MAX_BYTES };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  if (root) root.KairoServiceLogic = API;
})(typeof window !== 'undefined' ? window : null);
