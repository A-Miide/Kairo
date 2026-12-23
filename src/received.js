// KAIRO — Received: what volunteers dropped in the cloud folder (inbox.rs, docs/CLOUD_FOLDER.md),
// in its own view so a few hundred files stay easy to work through. A search, folders kept
// together, pages of 50, and bulk Add to / Dismiss. Import first asks what each file comes in as
// (slides, a song, media, audio) and where that goes (a playlist, a song category, the Media Bin or
// a linked folder), one row per kind of file, and remembers the answer per kind.
// Opened from the status dot's list, the Import hub and Settings → Integrations.
// Nothing is marked imported until it is in: an import step closed without adding leaves it new.
'use strict';
(function () {
  // Each kind Kairo tells apart: what it can come in as (its best guess first) and its name.
  const DETECTED = {
    lyrics: { as: ['song', 'slides'], one: 'lyrics file', many: 'lyrics files' },
    text: { as: ['slides', 'song'], one: 'text file', many: 'text files' },
    word: { as: ['slides', 'song'], one: 'Word file', many: 'Word files' },
    pdf: { as: ['slides', 'song'], one: 'PDF', many: 'PDFs' },
    image: { as: ['media', 'slides'], one: 'picture', many: 'pictures' },
    video: { as: ['media'], one: 'video', many: 'videos' },
    audio: { as: ['audio'], one: 'sound', many: 'sounds' },
    deck: { as: ['slides'], one: 'Kairo deck', many: 'Kairo decks' },
    powerpoint: { as: ['slides'], one: 'PowerPoint file', many: 'PowerPoint files' },
    propresenter: { as: ['slides'], one: 'ProPresenter file', many: 'ProPresenter files' },
    easyworship: { as: ['slides', 'song'], one: 'EasyWorship file', many: 'EasyWorship files' },
    theme: { as: ['theme'], one: 'theme', many: 'themes' },
  };
  // Lyrics: song parts named (Verse, Chorus…), or short lines in several stanzas and no outline.
  const SECTION = /^[[(]?\s*(verse|chorus|pre-?chorus|bridge|refrain|tag|intro|outro|ending|vamp|interlude|coda)\b[\s\d:.)\]-]*$/i;
  function looksLikeLyrics(text, sermon) {
    const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 4) return false;
    if (lines.some(l => SECTION.test(l))) return true;
    if (lines.some(l => /^\d+[.)]\s/.test(l))) return false;
    const how = sermon?.readText?.(text)?.how;
    if (how && (how.mode === 'points' || how.mode === 'roles')) return false;
    const stanzas = String(text).split(/\r?\n\s*\r?\n/).filter(s => s.trim()).length;
    const avg = lines.reduce((n, l) => n + l.length, 0) / lines.length;
    return stanzas >= 2 && avg <= 48 && lines.every(l => l.length <= 90);
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { DETECTED, looksLikeLyrics };
  if (typeof document === 'undefined') return;

  const $ = (id) => document.getElementById(id);
  const modal = $('received-modal');
  if (!modal || !window.KairoUI) return;
  const { el } = window.KairoUI;

  const PAGE = 50;
  const KINDS = {
    deck: 'Kairo deck', propresenter: 'ProPresenter', powerpoint: 'PowerPoint', word: 'Word', text: 'Text',
    easyworship: 'EasyWorship', pdf: 'PDF', theme: 'Theme', image: 'Picture', video: 'Video', audio: 'Sound', unsupported: 'File',
  };
  const ICON_PATHS = {
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-5-5-9 8"/>',
    video: '<rect x="3" y="5" width="13" height="14" rx="2"/><path d="M16 10l5-3v10l-5-3z"/>',
    audio: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
    theme: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18c1.5 0 2-1 2-2s-1-1.5-1-2.5 1-1.5 2-1.5h2a4 4 0 0 0 4-4"/>',
    text: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h6"/>',
    slides: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
    file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>',
  };
  const iconFor = (kind) => ICON_PATHS[{ image: 'image', video: 'video', audio: 'audio', theme: 'theme', text: 'text', word: 'text', unsupported: 'file' }[kind] || 'slides'];
  const svg = (paths, size = 18) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const baseName = (name) => String(name || '').replace(/\.[^.]+$/, '');

  function size(n) {
    if (!(n > 0)) return '';
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  }
  async function call(path, body) {
    const r = await fetch(`${SERVER}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw new Error(kairoErrorText(d, 'That didn’t work.'));
    return d;
  }

  // ── What a file comes in as, and where it goes ──
  const AS_LABEL = { slides: 'Slides', song: 'Song', media: 'Media', audio: 'Audio', theme: 'Theme' };
  const CATEGORIES = [['worship', 'Worship'], ['praise', 'Praise'], ['hymn', 'Hymn']];
  const NEW = '__new__';
  const CHOICES_KEY = 'kairo-received-choices';
  let choosing = false;   // the step is open: the list isn't redrawn under it

  // What a text file holds decides Kairo's guess: lyrics come in as a song, anything else as slides.
  const lyricsSeen = new Map();   // id → looks like lyrics
  async function detect(it) {
    if (it.kind !== 'text') return it.kind;
    if (!lyricsSeen.has(it.id)) {
      let yes = false;
      if (/\.(txt|md)$/i.test(it.name) && it.size < 256 * 1024) {
        try {
          const r = await fetch(`${SERVER}/api/inbox/${encodeURIComponent(it.id)}/file`);
          if (r.ok) yes = looksLikeLyrics(await r.text(), window.KairoSermonSlides);
        } catch (err) { kairoLogFailure('received-peek-failed')(err); }
      }
      lyricsSeen.set(it.id, yes);
    }
    return lyricsSeen.get(it.id) ? 'lyrics' : 'text';
  }

  function remembered() {
    try { return JSON.parse(localStorage.getItem(CHOICES_KEY) || '{}') || {}; } catch { return {}; }
  }
  function remember(kind, choice) {
    const all = remembered();
    all[kind] = { ...(all[kind] || {}), ...choice };
    try { localStorage.setItem(CHOICES_KEY, JSON.stringify(all)); } catch {}
  }

  async function mediaFolders() {
    try {
      const d = await fetch(`${SERVER}/api/media/folders`).then(kairoReply);
      return Array.isArray(d.folders) ? d.folders : [];
    } catch (err) { kairoLogFailure('received-folders-failed')(err); return []; }
  }

  // The playlists as the app lists them, Default first.
  function playlists() {
    const all = window.KairoService?.playlistList?.() || [];
    return [...all.filter(p => p.isDefault), ...all.filter(p => !p.isDefault)];
  }

  function select(label, options, preset, onChange) {
    const s = el('select', 'setting-input rcv-select');
    s.setAttribute('aria-label', label);
    options.forEach(([v, text]) => { const o = el('option', null, text); o.value = v; s.appendChild(o); });
    s.value = options.some(([v]) => v === preset) ? preset : options[0][0];
    if (onChange) s.addEventListener('change', () => onChange(s.value));
    return s;
  }

  function field(label) {
    const row = el('div', 'rcv-field');
    const slot = el('div', 'rcv-field-control');
    row.append(el('span', 'rcv-field-label', label), slot);
    return { row, slot };
  }

  // One detected kind's choices: what it comes in as, and where that goes. Answers
  // { box, answer() } where answer() is null while a new playlist has no name.
  function kindStep(kind, its, single, lists, folders) {
    const d = DETECTED[kind];
    const saved = remembered()[kind] || {};
    const box = el('div', 'rcv-step-group');
    if (!single) box.appendChild(el('div', 'rcv-step-head', `${its.length} ${its.length === 1 ? d.one : d.many}`));
    let as = d.as.includes(saved.as) ? saved.as : d.as[0];
    const asField = field('Import as');
    asField.slot.appendChild(d.as.length > 1
      ? select('Import as', d.as.map(a => [a, AS_LABEL[a]]), as, (v) => { as = v; drawTo(); })
      : el('span', 'rcv-fixed', AS_LABEL[as]));
    const toField = field('Goes to');
    const alsoField = field('Also add to');
    box.append(asField.row, toField.row, alsoField.row);
    const sameFolder = its.every(it => (it.folder || '') === (its[0].folder || ''));
    const newName = single ? baseName(its[0].name) : (sameFolder && its[0].folder) || 'Received';
    let read = () => ({});

    function drawTo() {
      alsoField.row.hidden = as !== 'song';
      toField.slot.replaceChildren();
      alsoField.slot.replaceChildren();
      if (as === 'slides') {
        // Never chosen: a ProPresenter file is a playlist of its own, anything else the open one.
        const preset = saved.playlist === NEW || lists.some(p => p.id === saved.playlist) ? saved.playlist
          : kind === 'propresenter' ? NEW : window.KairoService?.activePlaylistId;
        const s = select('Playlist', [...lists.map(p => [p.id, p.name]), [NEW, 'New playlist']], preset);
        const name = el('input', 'setting-input rcv-new-name');
        name.type = 'text';
        name.maxLength = 80;
        name.value = newName;
        name.setAttribute('aria-label', 'New playlist name');
        const showName = () => { name.hidden = s.value !== NEW; };
        s.addEventListener('change', () => { showName(); if (s.value === NEW) name.select(); });
        showName();
        toField.slot.append(s, name);
        read = () => {
          if (s.value !== NEW) return { playlist: { playlistId: s.value }, to: lists.find(p => p.id === s.value)?.name, remember: { playlist: s.value } };
          const n = name.value.trim();
          if (!n) { name.focus(); return null; }
          return { playlist: { newPlaylistName: n }, to: n, remember: { playlist: NEW } };
        };
      } else if (as === 'song') {
        const cat = select('Category', CATEGORIES.map(([v, t]) => [v, `Song Library · ${t}`]), saved.category || 'worship');
        const also = select('Also add to playlist', [['', 'No playlist'], ...lists.map(p => [p.id, p.name])], saved.also || '');
        toField.slot.appendChild(cat);
        alsoField.slot.appendChild(also);
        read = () => ({
          category: cat.value, also: also.value ? { playlistId: also.value } : null,
          to: cat.selectedOptions[0]?.textContent, remember: { category: cat.value, also: also.value },
        });
      } else if (as === 'media') {
        const s = select('Media folder', [['', 'Media Bin'], ...folders.map(f => [f.id, f.name || 'Folder'])], saved.folderId || '');
        toField.slot.appendChild(s);
        read = () => ({ folderId: s.value || null, to: s.selectedOptions[0]?.textContent, remember: { folderId: s.value } });
      } else {
        const place = as === 'audio' ? 'Audio library' : 'Theme Studio';
        toField.slot.appendChild(el('span', 'rcv-fixed', place));
        read = () => ({ to: place });
      }
    }
    drawTo();
    return {
      box,
      answer: () => {
        const r = read();
        if (!r) return null;
        const { remember: keep, ...rest } = r;
        return { kind, items: its, as, ...rest, keep: { as, ...(keep || {}) } };
      },
    };
  }

  // The step under Import or Add to…: one row per detected kind. Answers a plan per kind, or null
  // when cancelled.
  async function chooseImport(anchor, picked) {
    choosing = true;
    const kinds = await Promise.all(picked.map(detect));
    const groups = new Map();
    picked.forEach((it, i) => { if (!groups.has(kinds[i])) groups.set(kinds[i], []); groups.get(kinds[i]).push(it); });
    const lists = playlists();
    const folders = [...groups.keys()].some(k => DETECTED[k].as.includes('media')) ? await mediaFolders() : [];
    const single = picked.length === 1;
    const steps = [...groups].map(([kind, its]) => kindStep(kind, its, single, lists, folders));
    const box = el('div', 'rcv-pop-body');
    steps.forEach(s => box.appendChild(s.box));

    return new Promise(resolve => {
      let answer = null;
      const actions = el('div', 'rcv-pop-actions');
      const cancel = el('button', 'modal-btn secondary set-btn', 'Cancel');
      cancel.type = 'button';
      const go = el('button', 'modal-btn primary set-btn', 'Import');
      go.type = 'button';
      actions.append(cancel, go);
      box.appendChild(actions);
      const pop = window.KairoUI.popover(anchor, box, { cls: 'rcv-pop', label: 'Import', width: 340, onClose: () => { choosing = false; resolve(answer); } });
      cancel.addEventListener('click', () => pop.close());
      const confirm = () => {
        const plans = steps.map(s => s.answer());
        if (plans.some(p => !p)) return;
        plans.forEach(p => remember(p.kind, p.keep));
        answer = plans;
        pop.close();
      };
      go.addEventListener('click', confirm);
      box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input[type=text]')) { e.preventDefault(); confirm(); } });
      go.focus({ preventScroll: true });
    });
  }

  // ── The list ──
  const view = { q: '' };
  let listing = null;
  let items = [];             // loaded so far, in the server's order
  let fetched = 0;            // how far into the server's list that is
  let total = 0;
  const selected = new Set(); // ids
  let anchorId = null;        // last checkbox clicked, for shift-click ranges
  const busy = new Set();
  const failed = new Map();   // id → short reason, until tried again
  let progress = '';
  let seq = 0;

  // What a listing counts without the files Kairo can't read (`counts` follow the same search and status).
  const readable = (d) => Math.max(0, (d.counts?.all || 0) - (d.counts?.groups?.unsupported || 0));
  const isOpen = () => !modal.classList.contains('hidden');

  function query(offset, limit) {
    const p = new URLSearchParams({ offset: String(offset), limit: String(limit) });
    if (view.q) p.set('q', view.q);
    return `${SERVER}/api/inbox?${p}`;
  }

  // `more`: the next page after what is shown; otherwise what is shown again (at least a page).
  async function load(more) {
    const mine = ++seq;
    const offset = more ? fetched : 0;
    const limit = more ? PAGE : Math.min(500, Math.max(PAGE, fetched));
    try {
      const r = await fetch(query(offset, limit));
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      if (mine !== seq) return;
      listing = d;
      const got = d.items || [];
      fetched = offset + got.length;
      total = d.total || 0;
      if (more) {
        const have = new Set(items.map(it => it.id));
        items = items.concat(got.filter(it => !have.has(it.id)));
      } else items = got;
      items = dismissedLast(items);
      const shown = new Set(items.map(it => it.id));
      [...selected].forEach(id => { if (!shown.has(id)) selected.delete(id); });
      render();
      summary();
    } catch (err) { kairoLogFailure('received-load-failed')(err); }
  }

  // Every file in the folder is listed, newest first in folder groups; a dismissed one goes to the
  // end of its group, so what is still to do stays together at the top.
  function dismissedLast(list) {
    const group = new Map();
    list.forEach(it => { if (!group.has(it.folder || '')) group.set(it.folder || '', group.size); });
    return list.map((it, n) => [it, n]).sort(([a, i], [b, j]) =>
      (group.get(a.folder || '') - group.get(b.folder || '')) || ((a.status === 'dismissed') - (b.status === 'dismissed')) || i - j).map(([it]) => it);
  }

  function render() {
    const l = listing || {};

    // Not set up, switched off or out of reach: one line, and the way to fix it.
    const msg = $('rcv-message');
    const off = !l.enabled || !l.folder;
    const out = !off && l.reachable === false;
    msg.hidden = !off && !out;
    $('rcv-message-text').textContent = !l.folder ? 'Choose a shared folder in Settings → Integrations.'
      : !l.enabled ? 'Receiving files is off. Turn it on in Settings.'
      : out ? 'The shared folder can’t be reached. Kairo keeps checking.' : '';
    msg.title = out ? (l.message || '') : '';
    $('rcv-setup').hidden = !off;
    $('rcv-tools').hidden = off;
    $('rcv-bar').hidden = off;

    const list = $('rcv-list');
    // A heading over each folder: its name and how many of its files are listed (more to come: "+").
    const perFolder = new Map();
    items.forEach(it => perFolder.set(it.folder || '', (perFolder.get(it.folder || '') || 0) + 1));
    const lastFolder = items.length ? items[items.length - 1].folder || '' : null;
    const rows = [];
    let folder = null;
    items.forEach(it => {
      const f = it.folder || '';
      if (l.hasFolders && f !== folder) {
        folder = f;
        const head = el('div', 'rcv-folder');
        head.setAttribute('role', 'presentation');
        head.innerHTML = svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>', 14);
        const more = f === lastFolder && items.length < total ? '+' : '';
        head.append(el('span', 'rcv-folder-name', f || 'Shared folder'), el('span', 'rcv-folder-n', `${perFolder.get(f)}${more}`));
        rows.push(head);
      }
      rows.push(row(it));
    });
    list.replaceChildren(...rows);

    const empty = $('rcv-empty');
    empty.hidden = items.length > 0 || off || out;
    empty.textContent = view.q ? 'Nothing matches.' : 'Nothing yet. Files dropped in the shared folder show up here.';
    const more = $('rcv-more');
    more.hidden = items.length >= total;
    more.textContent = `Show more (${total - items.length})`;
    renderBar();
  }

  function row(it) {
    const done = it.status === 'imported';
    const dismissed = it.status === 'dismissed';
    const r = el('div', 'rcv-item' + (dismissed ? ' is-dismissed' : '') + (it.supported ? '' : ' is-unsupported') + (selected.has(it.id) ? ' is-selected' : ''));
    r.setAttribute('role', 'listitem');
    const check = el('input', 'rcv-check');
    check.type = 'checkbox';
    check.checked = selected.has(it.id);
    check.setAttribute('aria-label', `Select ${it.name}`);
    check.addEventListener('click', (e) => pick(it, check.checked, e.shiftKey));
    const icon = el('span', 'int-item-icon');
    icon.innerHTML = svg(iconFor(it.kind));
    const text = el('div', 'rcv-text');
    const title = el('span', 'rcv-name', it.name);
    title.title = it.path || it.name;
    const head = el('div', 'rcv-name-line');
    head.appendChild(title);
    if (!it.supported) head.appendChild(el('span', 'int-tag', 'Not supported'));
    if (dismissed) head.appendChild(el('span', 'int-tag', 'Dismissed'));
    const sub = [it.author, kairoDateTime(it.modified), KINDS[it.kind] || 'File', size(it.size)].filter(Boolean).join(' · ');
    const meta = el('span', 'rcv-meta' + (failed.has(it.id) ? ' int-failed' : ''));
    if (failed.has(it.id)) meta.textContent = failed.get(it.id);
    else {
      // Imported: said in green first, with where it went when Kairo knows.
      if (done) meta.append(el('span', 'rcv-done', it.to ? `Imported · ${it.to}` : 'Imported'), ' · ');
      meta.append(sub);
      meta.title = [it.author && `Last saved by ${it.author}`, it.modified && `Last changed ${kairoDateTime(it.modified)} (${kairoAgo(it.modified)})`].filter(Boolean).join('\n');
    }
    text.append(head, meta);
    // Import in a column of its own so the rows line up; Dismiss a quiet × beside it.
    const side = el('div', 'rcv-side');
    if (it.supported && !done) {
      const imp = el('button', 'modal-btn secondary set-btn', busy.has(it.id) ? 'Importing…' : 'Import');
      imp.type = 'button';
      imp.disabled = busy.has(it.id);
      imp.addEventListener('click', () => importOne(it, imp));
      side.append(imp);
    }
    if (it.status === 'new') {
      const dis = el('button', 'rcv-x');
      dis.type = 'button';
      dis.title = 'Dismiss';
      dis.setAttribute('aria-label', `Dismiss ${it.name}`);
      dis.innerHTML = svg('<path d="M6 6l12 12M18 6L6 18"/>', 14);
      dis.addEventListener('click', () => dismiss([it.id]));
      side.append(dis);
    } else side.append(el('span', 'rcv-x-space'));   // keeps Import in line with the rows that have ×
    r.append(check, icon, text, side);
    return r;
  }

  // A checkbox clicked: shift-click sets everything between it and the last one clicked.
  function pick(it, on, range) {
    const order = items.map(x => x.id);
    const a = order.indexOf(anchorId), b = order.indexOf(it.id);
    const ids = range && a >= 0 && b >= 0 ? order.slice(Math.min(a, b), Math.max(a, b) + 1) : [it.id];
    ids.forEach(id => (on ? selected.add(id) : selected.delete(id)));
    anchorId = it.id;
    render();
  }

  // The bulk actions show only once something is picked.
  function renderBar() {
    const shown = items;
    const all = $('rcv-select-all');
    const n = selected.size;
    all.checked = n > 0 && shown.every(it => selected.has(it.id));
    all.indeterminate = n > 0 && !all.checked;
    all.disabled = shown.length === 0;
    $('rcv-selected').textContent = n ? `${n} selected` : 'Select all';
    $('rcv-actions').hidden = n === 0;
    const chosen = items.filter(it => selected.has(it.id));
    const add = $('rcv-add');
    add.disabled = !chosen.some(it => it.supported && it.kind !== 'theme' && it.status !== 'imported') || busy.size > 0;
    add.classList.toggle('primary', !add.disabled);
    add.classList.toggle('secondary', add.disabled);
    $('rcv-dismiss').disabled = !chosen.some(it => it.status === 'new') || busy.size > 0;
    const arriving = (listing && listing.arriving) || 0;
    $('rcv-note').textContent = progress || (arriving > 0 ? `${arriving} arriving…` : '');
  }

  // ── Bringing things in ──
  // `to`: where it went, shown beside it from then on.
  async function markDone(id, to) {
    try { await call(`/api/inbox/${encodeURIComponent(id)}/done`, to ? { to } : {}); } catch (err) { kairoLogFailure('inbox-done-failed')(err); }
  }

  async function dismiss(ids) {
    try { await call('/api/inbox/dismiss', { ids }); } catch (err) { kairoLogFailure('inbox-dismiss-failed')(err); }
    ids.forEach(id => selected.delete(id));
    load(false);
  }

  // A text or Word file may be a sermon outline: read here as one too, as when it is picked by hand.
  async function withOutline(d, it) {
    const S = window.KairoSermonSlides;
    if (!S || !['word', 'text'].includes(it.kind)) return d;
    try {
      const r = await fetch(`${SERVER}/api/inbox/${encodeURIComponent(it.id)}/file`);
      if (!r.ok) return d;
      d.outline = it.kind === 'word' ? await S.readDocx(await r.arrayBuffer()) : S.readText(await r.text());
    } catch (err) { kairoLogFailure('inbox-outline-failed')(err); }
    return d;
  }

  // Brings one item in as its plan says. `alone`: one item, so slides or a song open the usual
  // import step (the chosen playlist or category picked in it) and it is marked when the operator
  // adds it; in a batch it goes straight in. `target(choice)` is the playlist a choice names.
  // Answers whether it is in (or the step is open).
  async function bringIn(it, plan, target, alone) {
    const S = window.KairoService;
    const id = encodeURIComponent(it.id);
    const title = baseName(it.name);
    const done = () => markDone(it.id, plan.to);
    // The import step says where the operator finally put it.
    const doneLater = (info) => { markDone(it.id, info?.to || plan.to).then(() => load(false)); };
    if (plan.as === 'media' || plan.as === 'audio') {
      // Copied into Kairo's own library or a media folder.
      const d = await call(`/api/inbox/${id}/import`, plan.as === 'media' && plan.folderId ? { folderId: plan.folderId } : {});
      if (d.kind === 'audio') await window.KairoAudioLane?.refresh?.();
      else if (d.folderId) S?.onMediaFolderChanged?.(d.folderId);
      else S?.onMediaAdded?.();
      await done();
      return true;
    }
    if (it.kind === 'image') {
      // A picture as a playlist item of its own, read straight from the cloud folder.
      const url = `${SERVER}/api/inbox/${id}/file`;
      if (alone) { await S?.beginPictureImport?.(url, title, { ...plan.playlist, onDone: doneLater }); return true; }
      await S?.addPictureResult?.(url, title, target(plan.playlist));
      await done();
      return true;
    }
    let d = await call(`/api/inbox/${id}/import`);
    if (d.format === 'pdf') {
      const r = await fetch(`${SERVER}${d.fileUrl}`);
      if (!r.ok) throw new Error('The file couldn’t be read.');
      d = await S.importPdf(await r.blob(), { notes: plan.as === 'song' });
    }
    if (d.fileUrl) {
      const r = await fetch(`${SERVER}${d.fileUrl}`);
      if (!r.ok) throw new Error('The file couldn’t be read.');
      const file = new File([await r.blob()], d.name || it.name);
      // A theme opens in Theme Studio, a full view of its own: Received steps aside for it.
      if (d.format === 'theme') { close(); window.KairoImport?.importTheme?.(file); await done(); return true; }
      if (await S?.importKairoDeck?.(file, target(plan.playlist))) { await done(); return true; }
      return false;
    }
    if (!((d.items && d.items.length) || (d.blocks && d.blocks.length))) throw new Error('Nothing to bring in.');
    if (plan.as === 'song') {
      if (alone) {
        await S?.beginImportResult?.(d, title, { destination: 'library', category: plan.category, alsoPlaylist: plan.also, onDone: doneLater });
        return true;
      }
      if (await S?.addImportToLibrary?.(d, title, plan.category, plan.also ? target(plan.also) : null)) { await done(); return true; }
      throw new Error('No words to make a song from.');
    }
    if (alone) {
      await S?.beginImportResult?.(await withOutline(d, it), title, { destination: 'playlist', ...(plan.playlist || {}), onDone: doneLater });
      return true;
    }
    if (await S?.addImportResult?.(d, title, target(plan.playlist))) { await done(); return true; }
    throw new Error('Nothing to bring in.');
  }

  // The playlist a choice names, made once for the whole import (a new one only when needed).
  function playlistsOnce() {
    const made = new Map();
    return (choice) => {
      const key = JSON.stringify(choice || {});
      if (!made.has(key)) made.set(key, window.KairoService?.playlistForChoice?.(choice || {}));
      return made.get(key);
    };
  }

  const failReason = (err) => String(err && err.message || err).slice(0, 120);

  async function importOne(it, anchor) {
    const plans = await chooseImport(anchor, [it]);
    if (!plans) return;   // cancelled: still new
    busy.add(it.id);
    failed.delete(it.id);
    render();
    try {
      await bringIn(it, plans[0], playlistsOnce(), true);
    } catch (err) {
      failed.set(it.id, failReason(err));
      kairoLogFailure('inbox-import-failed', { kind: it.kind, as: plans[0].as })(err);
    } finally {
      busy.delete(it.id);
      load(false);
    }
  }

  async function importSelected() {
    const picked = items.filter(it => selected.has(it.id) && it.supported && it.kind !== 'theme' && it.status !== 'imported');
    if (!picked.length) return;
    const plans = await chooseImport($('rcv-add'), picked);
    if (!plans) return;
    const target = playlistsOnce();
    const work = plans.flatMap(p => p.items.map(it => [it, p]));
    work.forEach(([it]) => { busy.add(it.id); failed.delete(it.id); });
    let added = 0;
    for (const [n, [it, plan]] of work.entries()) {
      progress = `Adding ${n + 1} of ${work.length}…`;
      render();
      try {
        if (await bringIn(it, plan, target, false)) { added++; selected.delete(it.id); }
      } catch (err) {
        failed.set(it.id, failReason(err));
        kairoLogFailure('inbox-import-failed', { kind: it.kind, as: plan.as, batch: true })(err);
      } finally { busy.delete(it.id); }
    }
    progress = added === work.length ? `Added ${added}.` : `Added ${added} of ${work.length}. The rest say why.`;
    load(false);
    setTimeout(() => { progress = ''; if (isOpen()) renderBar(); }, 6000);
  }

  // ── The count and the ways in ──
  // New files Kairo can bring in: files it can't read don't count.
  let newCount = 0;
  // The count is a quiet row in the status dot's list (problems.js), shown again only when it changes,
  // so dismissing it isn't undone by the next refresh.
  function setCount(n) {
    const was = newCount;
    newCount = Math.max(0, Number(n) || 0);
    if (newCount === was) return;
    if (!newCount) { window.kairoProblemCleared?.('received'); return; }
    window.kairoNote?.(`${newCount} new ${newCount === 1 ? 'file' : 'files'} in the shared folder.`, 'received', [{ label: 'Open Received', run: open }]);
  }

  function syncEntryPoints(l) {
    const row = $('imp-received-row');
    if (row) {
      row.hidden = !(l.enabled && l.folder);
      const sub = $('imp-received-sub');
      if (sub) sub.textContent = newCount ? `${newCount} new from the shared folder` : 'Files volunteers dropped in the shared folder';
    }
  }

  function open() {
    window.KairoImport?.close?.();
    modal.classList.remove('hidden');
    load(false);
    $('rcv-search')?.focus({ preventScroll: true });
  }
  function close() { modal.classList.add('hidden'); }

  // While it is open: what is arriving changes without a message.
  setInterval(() => { if (isOpen() && !choosing) load(false); }, 10000);
  let soon = null;
  function onInboxChanged() {
    clearTimeout(soon);
    soon = setTimeout(() => (isOpen() && !choosing ? load(false) : summary()), 300);
  }
  // The count and the hub's row without the list (at start, and while the view is closed).
  async function summary() {
    try {
      const r = await fetch(`${SERVER}/api/inbox?limit=1&status=new`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      setCount(readable(d));
      syncEntryPoints(d);
      return d;
    } catch (err) { kairoLogFailure('inbox-load-failed')(err); return null; }
  }

  function reset() { items = []; fetched = 0; selected.clear(); load(false); }
  let typing = null;
  $('rcv-search')?.addEventListener('input', (e) => {
    clearTimeout(typing);
    typing = setTimeout(() => { view.q = e.target.value.trim(); reset(); }, 200);
  });
  // Enter searches at once; nothing else happens.
  $('rcv-search')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    clearTimeout(typing);
    if (view.q !== e.target.value.trim()) { view.q = e.target.value.trim(); reset(); }
  });
  $('rcv-select-all')?.addEventListener('change', (e) => {
    items.forEach(it => (e.target.checked ? selected.add(it.id) : selected.delete(it.id)));
    render();
  });
  $('rcv-add')?.addEventListener('click', importSelected);
  $('rcv-dismiss')?.addEventListener('click', () => {
    const ids = items.filter(it => selected.has(it.id) && it.status === 'new').map(it => it.id);
    if (ids.length) dismiss(ids);
  });
  $('rcv-clear')?.addEventListener('click', () => { selected.clear(); render(); $('rcv-select-all')?.focus({ preventScroll: true }); });
  $('rcv-more')?.addEventListener('click', () => load(true));
  // Not set up: Settings → Integrations, where the folder is chosen and switched on.
  $('rcv-setup')?.addEventListener('click', () => {
    close();
    $('settings-btn')?.click();
    document.querySelector('.settings-nav-item[data-pane="integrations"]')?.click();
  });
  $('close-received')?.addEventListener('click', close);
  modal.querySelector('.modal-overlay')?.addEventListener('click', close);
  // Escape: an open chooser closes first (its own handler stops the key), then the view.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !isOpen() || choosing) return;
    // The import step opened from here closes first.
    if (!$('add-confirm-modal')?.classList.contains('hidden')) return;
    close();
  });

  window.KairoReceived = { open, close, onInboxChanged, summary, newCount: () => newCount };
  // The count is there from the start; the server is up by the time this runs, or soon after.
  setTimeout(summary, 1500);
})();
