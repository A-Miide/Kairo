// KAIRO — the helper works what is running now (helper_live_logic.js reads the request): puts a verse, a deck or a song on the screens,
// steps through it, starts and stops listening, the moods, the countdown, the music, and opens a playlist. Said in so many words, it is
// done at once, by what the app's own buttons run. Going live and recording are asked about first.
(function () {
  'use strict';
  const L = window.KairoHelperLiveLogic, { el } = window.KairoUI;
  const ctx = () => window.KairoShow.moodCtx();
  const versionList = () => [...document.querySelectorAll('#settings-panes select')].find((s) => /^bible version$/i.test(s.getAttribute('aria-label') || '')) || document.getElementById('translation-select');
  const here = () => ({
    items: service ? service.items.map((x) => ({ id: x.id, name: x.title || '' })) : [],
    moods: ctx().columns().map((c) => ({ id: c.id, name: c.name || '' })),
    playlists: playlists.map((p) => ({ id: p.id, name: p.name })),
    macros: window.KairoMacros.searchList().map((m) => ({ id: m.id, name: m.name || '' })),
    screens: window.KairoHelperJobs.screens(),
    views: [...document.getElementById('monitor-view-select').options].map((o) => ({ id: o.value, name: o.textContent })),
    versions: window.KairoHelperControls.all().filter((c) => /^bible version$/i.test(c.name) && c.kind === 'list').flatMap((c) => c.options.map((o) => o.text)),
  });
  function after(ui, text, label, back) {
    ui.say(text);
    if (!back) return;
    const card = ui.card(ui.row(ui.button(label, async () => { await back(); card.replaceChildren(el('p', 'kh-note', 'Done.')); })));
  }
  const down = (layer) => () => clearOutputLayer(layer);

  async function verse(ui, query) {
    const done = ui.working(`Looking up ${query}…`);
    let found = null;
    try {
      const d = await fetchWithTimeout(`${SERVER}/api/search/lookup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, limit: 40 }) }, 8000).then(kairoReply);
      found = d.reference ? (d.results || [])[0] || null : null;
    } catch (err) { kairoLogFailure('helper-live-lookup')(err); done(); ui.say('Kairo couldn’t look that up just now. Try again.'); return; }
    done();
    if (!found) { ui.say(`I couldn’t find ${query} in the Bible. Check the reference, like John 3:16.`); return; }
    showInViewer([found], 'search', 1.0);
    if (await sendVerseToServer(found, null, { direct: true })) after(ui, `${found.reference || query} is on the screens. Say “next verse” to go on.`, 'Take it off', down('bible'));
    else ui.say(`${found.reference || query} didn’t reach the screens. Try again.`);
  }
  async function slide(ui, item, i) {
    const n = slidesFor(item).length;
    if (i < 0 || i >= n) { ui.say(n ? `“${item.title}” has ${n} ${n === 1 ? 'slide' : 'slides'}.` : `“${item.title}” has no slides.`); return; }
    await sendSlide(item, i, { direct: true });
    after(ui, `Slide ${i + 1} of “${item.title}” is on the screens.`, 'Take it off', down('slide'));
  }
  // The deck or song that is up, else the one that is open.
  const current = () => { const live = String(liveSlideKey || ''), at = live.lastIndexOf(':'); return (at > 0 && findItem(live.slice(0, at))) || findItem(activeItemId); };

  const DO = {
    verse: (ui, d) => verse(ui, d.query),
    item(ui, d) {
      const it = findItem(d.id);
      if (it.type === 'scripture' || it.type === 'timer' || !slidesFor(it).length) { focusInStack(it.id); ui.say(`“${it.title}” is open. Press it to put it up.`); return null; }
      return slide(ui, it, 0);
    },
    slide(ui, d) {
      const it = current();
      if (!it) { ui.say('Which deck or song? Open it first, or say its name.'); return null; }
      return slide(ui, it, d.n - 1);
    },
    async step(ui, d) {
      if (!liveSlideKey && !screenVerseRef) { ui.say('Nothing is on the screens to move on from.'); return; }
      const was = `${liveSlideKey}|${screenVerseRef}`;
      await stepVerse(d.dir);
      for (let i = 0; i < 12 && `${liveSlideKey}|${screenVerseRef}` === was; i++) await new Promise((r) => setTimeout(r, 80));
      const same = `${liveSlideKey}|${screenVerseRef}` === was;
      ui.say(same ? `That is the ${d.dir > 0 ? 'last' : 'first'} one.` : screenVerseRef ? `Now: ${screenVerseRef}.` : `Now: slide ${Number(String(liveSlideKey).split(':').pop()) + 1}.`);
    },
    listen(ui, d) {
      if (isListening === d.run) { ui.say(d.run ? 'Kairo is already listening.' : 'Kairo isn’t listening.'); return; }
      listenBtn.click();
      ui.say(d.run ? 'Starting to listen.' : 'Stopped listening.');
    },
    stream(ui, d) {
      const S = window.KairoStreaming, on = S.isLive();
      if (on === d.run) { ui.say(on ? 'You are already live.' : 'There is no stream running.'); return; }
      window.KairoHelperDeeds.sure(ui, d.run ? 'Go live now?' : 'Stop the stream on every destination?', d.run ? 'Go live' : 'Stop stream', () => { ui.leave(); return d.run ? S.start() : S.stop(false); });
    },
    record(ui, d) {
      const S = window.KairoStreaming, on = S.isRecording();
      if (on === d.run) { ui.say(on ? 'It is already recording.' : 'Nothing is being recorded.'); return; }
      window.KairoHelperDeeds.sure(ui, d.run ? 'Start recording now?' : 'Stop recording? What was recorded is kept.', d.run ? 'Start recording' : 'Stop recording', () => { ui.leave(); return d.run ? S.startRecording() : S.stopRecording(false); });
    },
    mood(ui, d) {
      const c = ctx();
      if (d.name && !d.id) {
        ui.say(`There is no mood called “${d.name}”.`);
        if (c.columns().length) ui.card(ui.row(...c.columns().slice(0, 12).map((m) => ui.button(m.name, () => DO.mood(ui, { ...d, id: m.id, name: m.name })))));
        return;
      }
      if (d.does === 'delete') { window.KairoHelperDeeds.sure(ui, `Delete the mood “${d.name}”?`, 'Yes, delete it', () => { ctx().deleteMood(d.id); ui.say(`“${d.name}” is deleted.`); }); return; }
      if (d.id) {
        const on = c.running(d.id);
        if (on === (d.does === 'on')) { ui.say(`“${d.name}” is already ${on ? 'on' : 'off'}.`); return; }
        if (on) { c.takeDown(); ui.say(`“${d.name}” is off.`); return; }
        c.fire(c.mood(d.id));
        after(ui, `“${d.name}” is on.`, 'Turn it off', () => { if (ctx().running(d.id)) ctx().takeDown(); });
        return;
      }
      if (d.does === 'on' && !c.columns().length) { ui.say('There are no moods yet. Say “make a blue mood” and I’ll make one.'); return; }
      if (d.does === 'off') { if (c.serviceMoods()) window.KairoShow.setMoods(false); else c.takeDown(); ui.say('The moods are off.'); return; }
      window.KairoShow.setMoods(true);
      after(ui, 'The moods are on.', 'Turn them off', () => window.KairoShow.setMoods(false));
    },
    async countdown(ui) {
      await loadSegments();
      const live = segmentList.find((s) => s.status === 'live');
      if (!live) { ui.say('No countdown is running.'); return; }
      const stop = async () => { await fetchWithTimeout(`${SERVER}/api/segments/${live.id}/stop`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(kairoReply); await loadSegments(); renderTimerGrid(); ui.say(`“${live.name}” is stopped.`); };
      // A part of the service that is running: the service stops being followed with it.
      if (window.KairoServiceStrip.running()) window.KairoHelperDeeds.sure(ui, `“${live.name}” is running as part of the service. Stop it?`, 'Stop it', stop); else await stop();
    },
    playlist(ui, d) {
      const was = service && service.id;
      if (!d.id) {
        ui.say(`There is no playlist called “${d.name}”.`);
        ui.card(ui.row(...playlists.slice(0, 12).map((p) => ui.button(p.name, () => DO.playlist(ui, { id: p.id, name: p.name })))));
        return;
      }
      if (d.id === was) { ui.say(`“${d.name}” is already open.`); return; }
      switchPlaylist(d.id);
      after(ui, `“${d.name}” is open.`, 'Go back', () => switchPlaylist(was));
    },
    macro(ui, d) {
      const list = window.KairoMacros.searchList();
      if (!d.id) {
        ui.say(list.length ? `There is no macro called “${d.name}”.` : 'There are no macros yet.');
        if (list.length) ui.card(ui.row(...list.slice(0, 12).map((m) => ui.button(m.name, () => DO.macro(ui, m)))));
        return;
      }
      window.KairoMacros.runIndex(list.findIndex((m) => m.id === d.id) + 1);
      ui.say(`Running “${d.name}”.`);
    },
    music(ui, d) {
      const A = window.KairoAudioLane;
      if (!A || !A.tracks.length) { ui.say('There is no background music yet. Add some in Media first.'); return; }
      A[d.does]();
      ui.say({ play: 'The music is playing.', pause: 'The music is paused.', fadeOut: 'The music is fading out.', next: 'On to the next track.', prev: 'Back to the track before.' }[d.does]);
    },
    screens(ui, d) {
      const on = screensOf(d.group).some(isOutputEnabled), name = d.group === 'stage' ? 'stage' : 'audience';
      if (!screensOf(d.group).length) { ui.say(`There are no ${name} screens yet.`); return; }
      if (on === d.run) { ui.say(`The ${name} screens are already ${on ? 'on' : 'off'}.`); return; }
      toggleScreens(d.group);
      ui.say(`Turned the ${name} screens ${d.run ? 'on' : 'off'}.`);
    },
    async level(ui, d) {
      const K = window.KairoLighting;
      if (!ctx().lightsState().setUp) { ui.say('No lights are set up yet.'); return; }
      const was = K.status().master;
      await K.master(d.to);
      window.KairoLightsStudio?.onStatus();
      after(ui, `The lights are at ${d.to}%.`, 'Undo', was == null ? null : () => K.master(was));
    },
    async lights(ui, d) {
      const K = window.KairoLighting;
      if (!ctx().lightsState().setUp) { ui.say('No lights are set up yet.'); return; }
      await K.colors({ main: d.colour, second: d.colour });
      after(ui, `The lights that take colours are ${d.name}.`, 'Undo', () => K.colors(null));
    },
    version(ui, d) {
      if (d.name) return window.KairoHelperControls.take(ui, `set bible version to ${d.name}`);
      ui.say(`${d.asked} isn’t one of the Bibles here. Which one?`);
      ui.card(ui.row(...here().versions.filter((v, i, all) => all.indexOf(v) === i).slice(0, 10).map((v) => ui.button(v, () => window.KairoHelperControls.take(ui, `set bible version to ${v}`)))));
      return null;
    },
    async clear(ui, d) {
      await clearOutputLayer(d.layer);
      after(ui, { all: 'The screens are clear.', bible: 'The verse is off the screens.', slide: 'The slide is off the screens.', media: 'The picture or video is off the screens.', timer: 'The timer is off the screens. It keeps running.' }[d.layer], 'Put it back', () => DO.back(ui));
    },
    back: (ui) => fetchWithTimeout(`${SERVER}/api/output/back`, { method: 'POST' }).then(kairoReply).then(() => ui.say('Put back what was up before.')),
    layers(ui, d) {
      const list = window.KairoHelperJobs.screens(), names = { bible: 'Bible', slide: 'Slides and songs', media: 'Media', timer: 'Timer' };
      if (!d.screens.length) {
        ui.say('On which screen?');
        ui.card(ui.row(...list.slice(0, 10).map((s) => ui.button(s.name, () => DO.layers(ui, { ...d, screens: [s.id] }))), ...(list.length > 1 ? [ui.button('All of them', () => DO.layers(ui, { ...d, screens: list.map((s) => s.id) }))] : [])));
        return;
      }
      const map = outputLayerMap(), was = [], want = (k) => (d.does === 'only' ? d.keys.includes(k) : d.does === 'on');
      for (const id of d.screens) for (const k of d.does === 'only' ? Object.keys(names) : d.keys) if (map[id] && map[id][k] !== want(k)) { was.push([id, k, map[id][k]]); setOutputLayer(id, k, want(k)); }
      const where = list.filter((s) => d.screens.includes(s.id)).map((s) => s.name).join(', '), what = d.keys.map((k) => names[k]).join(' and ');
      const state = d.does === 'only' ? `${where} shows only: ${what}.` : `${what} ${d.does === 'on' ? 'on' : 'off'}: ${where}.`;
      after(ui, was.length ? state : `It is like that already. ${state}`, 'Undo', was.length ? () => was.forEach(([id, k, v]) => setOutputLayer(id, k, v)) : null);
    },
    transition(ui, d) {
      const list = document.getElementById('media-bin-transition'), btns = [...document.querySelectorAll('#rs-anim-picker [data-anim]')];
      const now = () => (d.of === 'media' ? list.value : (btns.find((b) => b.classList.contains('active')) || {}).dataset?.anim), was = now();
      const set = (v) => { if (d.of === 'media') { list.value = v; list.dispatchEvent(new Event('change', { bubbles: true })); } else { const b = btns.find((x) => x.dataset.anim === v); if (b) b.click(); } };
      set(d.to);
      after(ui, `${d.of === 'media' ? 'Pictures and videos' : 'Words'} now change with a ${d.to}.`, 'Undo', was && was !== d.to ? () => set(was) : null);
    },
    preview(ui, d) {
      const s = document.getElementById('monitor-view-select'), was = s.value, set = (v) => { s.value = v; s.dispatchEvent(new Event('change', { bubbles: true })); };
      if (d.id == null) { ui.say(`There is no screen called “${d.name}”.`); ui.card(ui.row(...[...s.options].map((o) => ui.button(o.textContent, () => DO.preview(ui, { id: o.value, name: o.textContent }))))); return; }
      set(d.id);
      after(ui, `The preview shows ${d.name}.`, 'Go back', was === d.id ? null : () => set(was));
    },
    mute(ui, d) {
      const was = savedMediaVolume();
      if (d.run) { setMediaVolume(0); after(ui, 'Videos are muted.', 'Undo', () => setMediaVolume(was)); return; }
      setMediaVolume(was || 100); ui.say(`Videos are at ${was || 100}%.`);
    },
    async blackout(ui, d) {
      if (!ctx().lightsState().setUp) { ui.say('No lights are set up yet.'); return; }
      await window.KairoLighting.blackout(d.run);
      after(ui, d.run ? 'The lights are out.' : 'The lights are back on.', 'Undo', () => window.KairoLighting.blackout(!d.run));
    },
    async mic(ui, d) {
      const list = document.getElementById('audio-source-settings');
      if (![...list.options].some((x) => x.value)) await populateAudioDevices();   // read when Settings first opens
      if (window.KairoHelperControls.setList(ui, list.id, d.to)) return;
      const o = [...list.options].filter((x) => x.value);
      ui.say(o.length ? `I can’t find a microphone called “${d.to}”. Which one?` : 'No microphone is plugged in, or this computer hasn’t let Kairo use one yet.');
      if (o.length) ui.card(ui.row(...o.slice(0, 10).map((x) => ui.button(x.textContent, () => window.KairoHelperControls.setList(ui, list.id, x.textContent)))));
    },
    async undo(ui, d) {
      const shut = !document.querySelector('.ls-overlay'), find = () => [...document.querySelectorAll('.ls-overlay button')].find((b) => /^undo\b/i.test(b.getAttribute('aria-label') || b.title || b.textContent.trim()));
      if (shut) await window.KairoTours.open({ app: d.of, quiet: true });
      let b = null;
      for (let i = 0; i < 12 && !(b = find()); i++) await new Promise((r) => setTimeout(r, 80));
      const can = b && !b.disabled;
      if (can) { b.click(); await new Promise((r) => setTimeout(r, 500)); }   // it saves as it is changed
      if (shut) (d.of === 'lights' ? window.KairoLightsStudio : window.KairoShow).close();
      ui.say(can ? `The last change to the ${d.of} is undone.` : `There is nothing to undo in the ${d.of}.`);
    },
    language(ui, d) {
      const id = d.of === 'second' ? 'bible-translate-to-select' : 'stt-language';
      if (window.KairoHelperControls.setList(ui, id, d.to)) return;
      // The list is put away while the engine hears English only.
      if (d.of === 'preacher' && [...document.getElementById(id).options].some((o) => o.textContent.toLowerCase().includes(d.to.toLowerCase()))) {
        ui.say(`Kairo is using a speech model that hears English only. To hear ${d.to}, change the model first.`);
        ui.card(ui.row(ui.button('Open Language', () => { ui.leave(); showSettingsPane('language'); }, 'primary')));
        return;
      }
      ui.say(`${d.to} isn’t one of the languages here yet. These are:`);
      ui.card(ui.row(...[...document.getElementById(id).options].filter((o) => o.value).map((o) => ui.button(o.textContent, () => window.KairoHelperControls.setList(ui, id, o.textContent)))));
    },
    find(ui, d) { ui.leave(); showSongsLibrary(); const box = document.getElementById('hymn-search'); box.value = d.query; box.dispatchEvent(new Event('input', { bubbles: true })); },
    async look(ui, d) {
      const got = await fetchWithTimeout(`${SERVER}/api/search/lookup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query: d.query, limit: 40 }) }, 8000).then(kairoReply);
      if (!got.reference || !(got.results || []).length) { ui.say(`I couldn’t find ${d.query} in the Bible. Check the reference, like John 3:16.`); return; }
      showCenterView('bible'); showInViewer(got.results, 'search', 1.0);
      after(ui, `${got.results[0].reference || d.query} is open in Bible.`, 'Put it up', () => verse(ui, d.query));
    },
  };
  const read = (text) => L.read(text, here());
  function take(ui, text) {
    const d = read(text);
    if (!d || (d.live === 'find' && (d.of === 'bible' || !uniqueHymns(searchHymns(d.query)).length))) return false;
    Promise.resolve(DO[d.live](ui, d)).catch((err) => { kairoLogFailure('helper-live')(err); ui.say('That didn’t work. Try it again.'); });
    return true;
  }
  // "Add way maker and amazing grace": songs in the library, by their titles, without being called songs. False when any of them isn't one.
  function songsIn(text) {
    const m = /^\s*(?:please\s+)?(?:add|include|put in|put)\s+(?:the\s+)?(?:songs?\s+)?(.+?)(?:\s+(?:to|in|into)\s+(?:the\s+|my\s+|this\s+)?(?:playlist|service|set ?list|list))?[.!]*\s*$/i.exec(text);
    const plain = window.KairoHelperLogic.plainText;
    if (!m || window.KairoHelperLogic.isVerse(m[1])) return null;
    const titled = (name) => { const q = plain(name), found = q.length > 2 ? uniqueHymns(searchHymns(name)) : []; return found.find((h) => plain(h.title) === q) || (q.includes(' ') && found.find((h) => plain(h.title).startsWith(`${q} `))) || null; };
    const whole = titled(m[1]);
    if (whole) return [whole];
    const list = m[1].split(/\s*,\s*(?:and\s+)?|\s+and\s+/i).filter(Boolean).map(titled);
    return list.length > 1 && list.every(Boolean) ? list : null;
  }
  function addSongs(ui, text) {
    const songs = songsIn(text);
    if (!songs) return false;
    (async () => {
      const into = service, items = [];
      for (const h of songs) { const it = await addHymnToPlaylist(h, into); if (it) items.push(it); }
      if (!items.length) { ui.say('That couldn’t be added. Try again.'); return; }
      after(ui, `${items.map((x) => `“${x.title}”`).join(' and ')} ${items.length > 1 ? 'are' : 'is'} in ${into.name}.`, 'Undo', () => { if (service.id !== into.id) switchPlaylist(into.id); removeItems(items.map((x) => x.id), { alsoDefault: true }); });
    })().catch((err) => { kairoLogFailure('helper-add-songs')(err); ui.say('That couldn’t be added. Try again.'); });
    return true;
  }
  window.KairoHelperLive = { addSongs, take, reads: (text) => !!read(text) };
})();
