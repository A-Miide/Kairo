// KAIRO — the helper's small jobs, done on the spot wherever someone is: playlists and decks by name, countdowns, the service that is
// running, alerts (helper_logic.js deedIn reads them). Each runs what the app's own buttons run. Deleting, and starting or ending the
// service, is asked about first.
(function () {
  'use strict';
  const { el } = window.KairoUI, H = window.KairoHelperLogic;
  const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const api = (method, path, body) => fetchWithTimeout(`${SERVER}/api/segments${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).then(kairoReply);
  const redraw = async () => { await loadSegments(); renderTimerGrid(); };
  // The things a name can mean: "this", or the ones whose name it is, else those that hold it.
  function named(name, kinds) {
    const all = [
      ...(service ? service.items.map((it) => ({ kind: 'item', id: it.id, name: it.title })) : []),
      ...playlists.filter((p) => !p.isDefault).map((p) => ({ kind: 'playlist', id: p.id, name: p.name })),
      ...segmentList.map((s) => ({ kind: 'part', id: s.id, name: s.name })),
    ].filter((x) => kinds.includes(x.kind));
    const only = /\b(playlist|deck|song|slides|timer|countdown|part)$/i.exec(name), kind = only && ({ playlist: 'playlist', deck: 'item', song: 'item', slides: 'item' }[only[1].toLowerCase()] || 'part');
    const q = plain(only ? name.slice(0, only.index) : name), fits = kind ? all.filter((x) => x.kind === kind) : all;
    if (!q || /^(?:this|that|it|current)$/.test(q)) return kind === 'playlist' ? fits.filter((x) => service && x.id === service.id) : fits.filter((x) => x.id === activeItemId);
    const same = fits.filter((x) => plain(x.name) === q);
    return same.length ? same : q.length > 2 ? fits.filter((x) => ` ${plain(x.name)} `.includes(` ${q} `)) : [];
  }
  const SORT = { item: '', playlist: 'playlist', part: 'countdown' };
  // One of them: at once when there is one, else asked. False when nothing has that name, so the request can mean something else.
  function one(ui, name, kinds, go) {
    const hits = named(name, kinds);
    if (!hits.length) return false;
    if (hits.length === 1) { go(hits[0]); return true; }
    ui.say('Which one?');
    ui.card(ui.row(...hits.slice(0, 10).map((x) => ui.button([x.name, SORT[x.kind]].filter(Boolean).join(' · '), () => go(x)))));
    return true;
  }
  function did(ui, text, undo, ...more) {
    ui.say(text);
    if (!undo && !more.length) return;
    const card = ui.card(ui.row(...more, ...(undo ? [ui.button('Undo', async () => { await undo(); card.replaceChildren(el('p', 'kh-note', 'Undone.')); })] : [])));
  }
  const sure = (ui, question, yes, go) => { ui.say(question); ui.card(ui.row(ui.button(yes, go, 'primary'), ui.button('No', () => ui.say('Left as it is.')))); ui.expect((t) => { const ok = /^\W*(?:yes|yeah|yep|sure|ok|okay|do it|go ahead|please do)(?:[\s,]+(?:please|do it|go ahead|thanks|delete it|take it out|start it|stop it))*\W*$/i.test(t); if (ok) go(); return ok; }); };

  async function call(x, name) {
    if (x.kind === 'playlist') { renamePlaylist(x.id, name); renderPlaylistsBlock(); return; }
    if (x.kind === 'item') { const it = findItem(x.id); if (it) { it.title = name; saveService(); renderSidebar(); renderStack(); } return; }
    await api('PUT', `/${x.id}`, { name }); await redraw();
  }
  function drop(ui, x) {
    if (x.kind === 'playlist') { sure(ui, `Delete the playlist “${x.name}” and everything in it?`, 'Yes, delete it', () => { deletePlaylist(x.id); renderPlaylistsBlock(); did(ui, `“${x.name}” is deleted.`); }); return; }
    if (x.kind === 'part') { sure(ui, `Delete the countdown “${x.name}”?`, 'Yes, delete it', async () => { await api('DELETE', `/${x.id}`); await redraw(); did(ui, `“${x.name}” is deleted.`); }); return; }
    const into = service;
    sure(ui, `Take “${x.name}” out of ${into.name}?`, 'Yes, take it out', () => {
      removeItems([x.id]);
      did(ui, `“${x.name}” is out of ${into.name}.`, () => undoSlideDelete());
    });
  }
  const DO = {
    playlist(ui, d) {
      const was = service && service.id, p = createPlaylist(d.name);
      switchPlaylist(p.id, { open: false }); renderPlaylistsBlock();
      did(ui, `Made the playlist “${p.name}”, and it’s the one open now.`, () => { deletePlaylist(p.id); if (was) switchPlaylist(was, { open: false }); renderPlaylistsBlock(); });
      return true;
    },
    rename(ui, d) {
      return one(ui, d.name, ['item', 'playlist', 'part'], async (x) => { const to = d.to.slice(0, 80); await call(x, to); did(ui, `“${x.name}” is now “${to}”.`, () => call(x, x.name)); });
    },
    copy(ui, d) {
      return one(ui, d.name, ['item', 'playlist', 'part'], async (x) => {
        if (x.kind === 'playlist') { const c = duplicatePlaylist(x.id); did(ui, `Copied to “${c.name}”.`, () => { deletePlaylist(c.id); renderPlaylistsBlock(); }); return; }
        if (x.kind === 'part') { await duplicateSegment(segmentList.find((s) => s.id === x.id)); did(ui, `Copied to “${x.name} copy”.`); return; }
        duplicateItem(findItem(x.id));
        const c = service.items[service.items.findIndex((i) => i.id === x.id) + 1];
        did(ui, `Copied “${x.name}”. The copy is right under it.`, () => removeItems([c.id]));
      });
    },
    delete(ui, d) {
      if (/^(?:all|every)\b.*\b(?:songs?|decks?|slides|playlists?|countdowns?|timers?)$/i.test(d.name)) { ui.say('I take things away one at a time, so nothing goes by mistake. Which one?'); return true; }
      return one(ui, d.name, ['item', 'playlist', 'part'], (x) => drop(ui, x));
    },
    countdown(ui, d) {
      (async () => {
        const { segment } = await api('POST', '', { name: d.name || `${d.minutes} minutes` });
        await api('PUT', `/${segment.id}`, { params: { mode: 'duration', durationSec: d.minutes * 60 } });
        await redraw();
        const seg = segmentList.find((s) => s.id === segment.id), begin = async () => { const r = await startSegmentNow(seg); ui.say(r.ok ? `“${seg.name}” is running.` : r.error); };
        did(ui, `Made “${seg.name}”, ${d.minutes} ${d.minutes === 1 ? 'minute' : 'minutes'}.`, async () => { await api('DELETE', `/${seg.id}`); await redraw(); }, ...(d.start ? [] : [ui.button('Start it', begin, 'primary')]));
        if (d.start) await begin();
      })().catch((err) => { kairoLogFailure('helper-countdown')(err); ui.say('The countdown couldn’t be made. Try again.'); });
      return true;
    },
    timer(ui, d) {
      return one(ui, `${d.name} timer`, ['part'], async (x) => {
        if (d.run) { const r = await startSegmentNow(segmentList.find((s) => s.id === x.id)); ui.say(r.ok ? `“${x.name}” is running.` : r.error); return; }
        await api('POST', `/${x.id}/stop`, { markDone: true }); await redraw(); ui.say(`“${x.name}” is stopped.`);
      });
    },
    part(ui) {
      const S = window.KairoServiceStrip;
      const go = async () => { await S.run('next'); await loadSegments(); const live = segmentList.find((s) => s.status === 'live'); ui.say(live ? `Now: ${live.name}.` : 'There is no part after this one.'); };
      if (S.running()) go(); else sure(ui, 'The service hasn’t started. Start it now?', 'Start service', go);
      return true;
    },
    extend(ui, d) {
      if (!window.KairoServiceStrip.running()) { ui.say('No part is running, so there is nothing to add time to.'); return true; }
      const live = segmentList.find((s) => s.status === 'live');
      if (!live) { ui.say('No part is running, so there is nothing to add time to.'); return true; }
      if (d.name && plain(d.name) !== plain(live.name) && !/^(?:service|current|part)$/i.test(d.name)) { ui.say(`${live.name} is the part running now. Time can only be added to that one.`); ui.card(ui.row(ui.button(`Add ${d.minutes} minutes to ${live.name}`, () => DO.extend(ui, { minutes: d.minutes })))); return true; }
      const add = (min) => api('POST', `/${live.id}/extend`, { seconds: min * 60 }).then(redraw);
      add(d.minutes).then(() => did(ui, `${live.name} has ${d.minutes} more minutes.`, () => add(-d.minutes))).catch((err) => { kairoLogFailure('helper-extend')(err); ui.say('The time couldn’t be added. Try again.'); });
      return true;
    },
    service(ui, d) {
      const S = window.KairoServiceStrip, on = S.running();
      if (d.run === on) { ui.say(on ? 'The service is already running.' : 'The service isn’t running.'); return true; }
      sure(ui, d.run ? 'Start the service now?' : 'End the service now?', d.run ? 'Start service' : 'End service', async () => { await S.run(d.run ? 'next' : 'finish'); ui.say(d.run ? 'The service has started.' : 'The service has ended.'); });
      return true;
    },
    alert(ui, d) {
      const put = async (to) => { const ok = await sendMonitorMessage(d.text, to); if (ok !== true) { ui.say('The alert didn’t get through. Try again.'); return; } if (d.text) did(ui, `“${d.text}” is up.`, null, ui.button('Take it down', async () => { await sendMonitorMessage('', to); ui.say('The alert is down.'); })); else ui.say('The alert is down.'); };
      if (!d.text) { put('all'); return true; }
      if (d.to) { put(d.to); return true; }
      ui.say('Who should see it?');
      ui.card(ui.row(ui.button('Stage monitors', () => put('monitors'), 'primary'), ui.button('The audience', () => put('screens')), ui.button('Everyone', () => put('all'))));
      return true;
    },
  };
  // Other things are renamed and taken away by name too (a mood, a layer, a screen): those are not for here.
  const OTHER = /\b(?:slides?|verses?|scriptures?|screens?|outputs?|display|moods?|themes?|layers?|timer|lights?|fixtures?|looks?|pictures?|photos?|images?|videos?|background|music|alert|everything|all|library|segments?|logo|overlay|macro|shortcut|word|line|text)\b/i;
  function take(ui, text) {
    const d = H.deedIn(text);
    if (!d) return false;
    if (DO[d.deed](ui, d) !== false) return true;
    if (OTHER.test(d.name) || window.KairoHelperControls.reads(text)) return false;
    ui.say(`I can’t find “${d.name}” in the playlists, this playlist or the countdowns.`);
    return true;
  }

  window.KairoHelperDeeds = { take, sure };
})();
