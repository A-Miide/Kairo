// KAIRO — the helper builds the moods of an order of service, or of every one saved: each part gets a background in a colour that suits
// it, on the screens asked for, and the lights take the colour when lights are set up. Done at once with the usual choices; what it
// chose is said, and can be undone or said another way. A service that isn't the one in use keeps its moods with its parts
// (service_strip.js), and brings them along when it is picked.
(function () {
  'use strict';
  const { el } = window.KairoUI;
  const J = () => window.KairoHelperJobs, H = () => window.KairoHelperLogic, S = () => window.KairoServiceStrip, C = () => window.KairoShow.moodCtx();
  const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
  const KIND = [[/\b(?:worship|adoration)\b/i, 'purple'], [/\b(?:praise|thanksgiving|testimon|celebrat|dance|welcome|offering|tithe|giving|birthday)/i, 'orange'], [/\b(?:communion|altar|cross)\b/i, 'red'], [/\b(?:scripture|reading|bible|sunday school)\b/i, 'green']];
  const usual = (name) => (KIND.find(([re]) => re.test(name)) || [])[1] || 'blue';

  // "Worship (Midweek)", within a mood name's 40 letters: the service's name gives way first.
  function titled(part, service) {
    const room = 37 - part.length;
    return room < 6 ? part.slice(0, 40) : `${part} (${service.length > room ? `${service.slice(0, room - 1).trim()}…` : service})`;
  }

  // The saved services with their parts: [{ id, name, inUse, parts: [{ id or at, name, who, mood }] }]. The one in use is read from its
  // parts as they stand now.
  function services() {
    const c = C();
    return S().orders().map((o) => ({ ...o, parts: o.inUse ? c.segments().map((x) => ({ id: x.id, name: x.name, who: x.who || '', mood: x.column || null })) : o.parts.filter((p) => p.include !== false) }))
      .filter((o) => o.parts.length);
  }
  // A mood for each part given a colour. `work`: [{ service, parts: [{ ...part, colour }] }]. Returns what was made, by service.
  async function build(work, screens, asked = {}) {
    const made = [], seen = {}, was = [], before = [], on = C().serviceMoods();
    let lights = '';
    for (const { service, parts } of work) {
      const kept = {};
      for (const p of parts) {
        const family = J().backgrounds().filter((b) => b.family === p.colour), n = seen[p.colour] = (seen[p.colour] ?? -1) + 1;
        let id = null, name = p.name;
        if (service.inUse) {
          const seg = C().segments().find((x) => x.id === p.id), mood = seg && await C().moodForPart(seg);
          if (mood) { id = mood.id; name = mood.name; if (p.mood) was.push([p.id, p.mood]); }
        } else { id = C().newMood(); name = titled(p.name, service.name); }
        if (!id) break;   // no room for more, or not saved: said by the mood's own maker
        const done = J().dress(id, { ...asked, colour: p.colour, name }, screens, family[n % family.length]);
        lights = J().lightsLine(asked, done.set, done.lights);
        made.push({ id, service });
        if (!service.inUse) kept[p.at] = id;
      }
      if (Object.keys(kept).length) {
        before.push([service.id, Object.fromEntries(parts.filter((p) => p.at in kept).map((p) => [p.at, p.mood || null]))]);
        await S().keepMoods(service.id, kept);
      }
    }
    // Off until they are looked over: a part that starts changes nothing on the screens before then.
    if (made.some((m) => m.service.inUse) && on) C().setServiceMoods(false);
    const undo = async () => {
      made.forEach((m) => C().deleteMood(m.id));
      for (const [id, moods] of before) await S().keepMoods(id, moods);
      for (const [part, mood] of was) { const seg = C().segments().find((x) => x.id === part); if (seg && C().mood(mood)) await C().setPartMood(seg, mood); }
      if (on && !C().serviceMoods()) C().setServiceMoods(true);
    };
    return { made, lights, undo };
  }
  const switchOn = (ui) => {
    const on = ui.button('', () => { C().setServiceMoods(!C().serviceMoods()); paint(); }, 'primary');
    const paint = () => { on.textContent = C().serviceMoods() ? 'Turn the moods off' : 'Turn the moods on'; };
    paint();
    return on;
  };

  // "Build moods for every order of service", "moods for each part, red for the sermon", "backgrounds and lights for the Midweek service".
  async function job(ui, asked) {
    const all = services(), said = ` ${H().plainText(asked.text)} `;
    if (!all.length) { ui.say('There is no order of service yet. Make one first, then I’ll give each part its mood.'); J().run.order(ui, { text: '' }); return; }
    if (S().running()) { ui.say('The service is running now. Ask again when it has ended, so the screens don’t change under you.'); return; }
    if (!J().screens().length) { J().run.mood(ui, asked); return; }   // it asks for a screen
    const named = all.filter((o) => said.includes(` ${H().plainText(o.name)} `));
    const mine = asked.every ? all : named.length ? named : [all.find((o) => o.inUse) || all[0]];
    const screens = asked.screens.length ? J().screens().filter((x) => asked.screens.includes(x.id)) : J().screens();
    const has = (p) => !!(p.mood && C().mood(p.mood)), bare = mine.map((o) => ({ ...o, parts: o.parts.filter((p) => !has(p)) })).filter((o) => o.parts.length);
    const which = mine.length > 1 ? `all ${mine.length} services` : mine[0].name;
    const go = (list) => run(ui, asked, list, screens, asked.every ? [] : all.filter((o) => !mine.includes(o) && o.parts.some((p) => !has(p))));
    if (bare.length) { await go(bare); return; }
    ui.say(`Every part of ${which} already has a mood. Make new ones in their place?`);
    const yes = () => go(mine);
    ui.card(ui.row(ui.button('Make new ones', yes, 'primary'), ui.button('Keep them', () => ui.say('Left as they are.'))));
    ui.expect((t) => { const ok = /^\s*(?:yes|yeah|yep|sure|ok(?:ay)?|do it|please)\b/i.test(t); if (ok) yes(); return ok; });
  }
  async function run(ui, asked, list, screens, others) {
    const parts = list.flatMap((o) => o.parts), done = ui.working(`Making ${many(parts.length, 'mood')}…`);
    const said = window.KairoOrderRead.coloursFor(asked.text, parts.map((p) => `${p.name} ${p.who || ''}`), (t) => (H().colourIn(t) || {}).id || null) || [];
    const colour = new Map(parts.map((p, i) => [p, said[i] || usual(p.name)]));
    let r;
    try { r = await build(list.map((o) => ({ service: o, parts: o.parts.map((p) => ({ ...p, colour: colour.get(p) })) })), screens, { dim: asked.dim }); } finally { done(); }
    if (!r.made.length) return;
    const live = r.made.some((m) => m.service.inUse), count = (o) => r.made.filter((m) => m.service.id === o.id).length;
    ui.say(`Made ${many(r.made.length, 'mood')}${list.length > 1 ? ` for ${list.length} services` : ` for ${list[0].name}`}, each with its own background and colours.`);
    if (r.made.length < parts.length) ui.say(`${many(parts.length - r.made.length, 'part')} had to be left without one: there is no room for more moods.`);
    const lines = el('div', 'kh-list');
    if (list.length > 1) lines.append(...list.map((o) => { const line = el('div', 'kh-line'); line.append(el('span', '', o.name), el('span', 'kh-note', many(count(o), 'mood'))); return line; }));
    const notes = [`On ${screens.map((s) => s.name).join(', ')}.`, r.lights, live ? 'They are off until you turn them on.' : '', list.some((o) => !o.inUse) ? 'Each service brings its own when you pick it in the order of service.' : ''].filter(Boolean).join(' ');
    const card = ui.card(...(list.length > 1 ? [lines] : []), el('p', 'kh-note', notes), ui.row(...(live ? [switchOn(ui)] : []),
      ui.button('See them', () => { ui.leave(); window.KairoShow.openMoods({ mood: r.made[0].id }); }),
      ui.button('Undo', async () => { await r.undo(); card.replaceChildren(el('p', 'kh-note', 'Undone: those moods are gone.')); }),
      ...(others.length ? [ui.button(others.length > 1 ? `Do the other ${others.length} services` : `Do ${others[0].name} too`, () => job(ui, { ...asked, every: true }))] : [])));
    // "Red for the sermon": made again that way.
    ui.then((t) => {
      const text = `${asked.text}, ${t}`;
      if (!H().colourIn(t) || !card.isConnected || !window.KairoOrderRead.coloursFor(t, parts.map((p) => p.name), (x) => (H().colourIn(x) || {}).id || null)) return false;
      r.undo().then(() => { card.replaceChildren(el('p', 'kh-note', 'Changed below.')); return run(ui, { ...asked, text }, list, screens, others); }).catch(kairoLogFailure('helper-moods'));
      return true;
    });
    ui.end();
  }

  window.KairoHelperMoods = { job, build, usual, services, switchOn };
})();
