// KAIRO — the helper's biggest job: an order of service from a photo, a scan, a Word or PDF file, or pasted text (order_read.js reads
// it). The parts go to the order-of-service window to be looked over; once saved there, what follows from them is offered with ticks:
// a mood for each part, the songs, the scriptures. The moods stay off until they are turned on. A picture is read by this computer.
(function () {
  'use strict';
  const { el } = window.KairoUI;
  const O = window.KairoOrderRead, H = () => window.KairoHelperLogic, J = () => window.KairoHelperJobs;
  const PICTURE = /\.(jpe?g|png|heic|heif|webp|gif|bmp|tiff?)$/i, SHEET = /\.(docx|pdf|txt|md)$/i, SIDE = 2400;
  const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
  const isPicture = (f) => /^image\//.test(f.type) || PICTURE.test(f.name);

  // ── the words ──
  // A photo the right way up, no bigger than the reader needs.
  async function asJpeg(file) {
    const src = URL.createObjectURL(file), img = new Image();
    try {
      img.src = src;
      try { await img.decode(); } catch { throw new Error('this computer can’t open that kind of picture. Save it as a JPEG and try again'); }
      const k = Math.min(1, SIDE / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      g.drawImage(img, 0, 0, c.width, c.height);
      const out = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.92));
      c.width = c.height = 0;
      return out;
    } finally { URL.revokeObjectURL(src); }
  }
  async function readPicture(blob) {
    const r = await fetchWithTimeout(`${SERVER}/api/text/read`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob }, 45000);
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((d.message || 'the picture couldn’t be read').replace(/\.$/, ''));
    seen = true;
    if (d.rough) rough = true;
    return d;
  }
  let rough = false, seen = false;   // the last file: hard to read, and read off a picture
  const pictured = (p) => O.mended(O.tidied(O.rowsOf(p.pieces)), p.rough);
  async function rowsIn(file) {
    rough = seen = false;
    if (isPicture(file)) { const p = await readPicture(await asJpeg(file)); return pictured(p); }
    if (/\.pdf$/i.test(file.name)) return (await window.KairoPdf.pieces(await file.arrayBuffer(), readPicture)).flatMap((p) => (p.rough === undefined ? O.rowsOf(p.pieces) : pictured(p)));
    if (/\.docx$/i.test(file.name)) { const xml = await window.KairoSermonSlides.zipEntry(await file.arrayBuffer(), 'word/document.xml'); return xml ? O.rowsOfWord(new TextDecoder().decode(xml)) : []; }
    return O.rowsOfText(await file.text());
  }
  const textOf = (rows) => rows.map((r) => r.map((c) => c.text).join(' ')).join('\n');

  // A file given to the helper: true when it was this job's. A document that reads as a sermon goes on to be slides.
  async function file(ui, f, asked) {
    const wanted = asked && asked.job === 'order';
    if (!wanted && ((asked && asked.job === 'slides' && !isPicture(f)) || !(isPicture(f) || SHEET.test(f.name)))) return false;
    if (wanted && !isPicture(f) && !SHEET.test(f.name)) { ui.say(`Kairo can’t read an order of service from ${f.name}. A picture, Word, PDF or text file works.`); return true; }
    const done = ui.working(`Reading ${f.name}…`);
    let rows = [], why = '';
    try { rows = await rowsIn(f); } catch (err) { why = (err && err.message) || String(err); kairoLogFailure('helper-order-read')(err); }
    done();
    const orders = rows.length ? O.readAll(rows) : [], sure = orders.some(O.isOrder), notes = textOf(rows);
    if (!wanted && !seen && !isPicture(f) && !sure) return false;   // the sermon reader says what is wrong with a file neither can read
    if (!rows.length) { ui.say(why ? `I couldn’t read ${f.name}: ${why}.` : `I couldn’t find any words in ${f.name}.`); return true; }
    const slides = () => { const S = window.KairoSermonSlides, outline = S.readNotes(notes); if (outline) J().style(ui, { colour: null }, outline, f.name.replace(/\.[^.]+$/, '')); else ui.say('I couldn’t find any text in that.'); };
    if (rough) ui.say('That was hard to read, so check the words.');
    if (wanted && orders.length) { found(ui, orders, asked.text); return true; }
    // What is on it says what it is for: times down the page, an order of service.
    const make = () => (orders.length ? found(ui, orders, '') : ui.say('I couldn’t tell its parts apart.'));
    ui.say(!sure ? 'There are no times on it, so I’m not sure what it is. Which one?' : orders.length > 1 ? `This looks like ${orders.length} services: ${orders.map((o) => o.name).join(', ')}. Do you want to make an order of service for each?` : 'This looks like an order of service. Do you want to make one?');
    ui.card(ui.row(ui.button(sure && orders.length > 1 ? 'Make them' : sure ? 'Make it' : 'Order of service', make, sure ? 'primary' : ''), ui.button(sure ? 'No, it’s sermon notes' : 'Sermon notes', slides)));
    ui.expect((t) => { const yes = sure && /^\s*(?:yes|yeah|yep|sure|ok(?:ay)?|please|(?:please )?(?:make|do) (?:it|them|one))\b/i.test(t); if (yes) make(); return yes; });
    return true;
  }
  function job(ui, asked) {
    if (asked.orders && asked.orders[0].add) { addTo(ui, asked.text || asked.said, asked.orders[0]); return; }
    if (asked.orders) { found(ui, asked.orders, asked.text); return; }
    ui.say('Attach a photo, scan, Word or PDF file of it, or type it here, such as “prayer 10 min, worship 55 min”. You check the parts before anything is saved.');
    ui.card(ui.row(ui.button('Choose a file', () => ui.chooseFile(asked), 'primary'), ui.button('Type it myself', () => { ui.leave(); window.KairoServiceStrip.openEditor(); })));
  }

  // "Add testimony 5 min after worship": into the order of service there is, and saved.
  async function addTo(ui, text, order) {
    const S = window.KairoServiceStrip, names = order.parts.map((p) => p.name).join(', ');
    ui.leave();
    S.openEditor();
    const put = window.KairoOrderFill.put(text), save = document.getElementById('svp-save');
    if (!put || !save) { window.KairoHelper.open(); ui.say('I couldn’t add that. Try it in the order of service window.'); return; }
    // With no such part to put it beside, they place it themselves.
    if (order.place && !put.at) return;
    save.click();
    for (let i = 0; i < 40 && document.getElementById('svp-editor'); i += 1) await new Promise((r) => setTimeout(r, 100));
    if (document.getElementById('svp-editor')) return;   // it says there what stopped it
    window.KairoHelper.open();
    ui.say(`${names} ${order.parts.length > 1 ? 'are' : 'is'} in the order of service${put.at ? `, ${order.place.side} ${put.at}` : ', at the end'}.`);
    ui.card(ui.row(ui.button('Open the order of service', () => { ui.leave(); S.openEditor(); })));
  }

  // ── what was read ──
  const clock = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };
  const earlier = (hhmm, min) => { const t = hhmm.split(':').reduce((h, m) => +h * 60 + +m) - min; return t < 0 ? null : `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
  const BEFORE = /\b(?:pre-?\s?service|countdown|doors?|arrival|rehearsal|sound ?check|set ?up|walk ?in|prayer meeting)\b/i;

  // `text`: what was said with it ("blue for worship").
  function found(ui, orders, text) {
    for (const o of orders) {
      const n = o.parts.filter((p) => p.include).length, look = o.parts.filter((p) => p.check).length;
      ui.say(`${orders.length > 1 ? `${o.name}: ` : 'I read '}${many(n, 'part')}${o.start ? `, starting at ${clock(o.start)}` : ''}.${look ? ` ${many(look, 'needs', 'need')} a look.` : ''}`);
      const out = window.KairoOrderFill.leftOut([o]); if (out) ui.say(out);
    }
    if (window.KairoServiceStrip.running()) { ui.say('The service is running now. Attach it again when it has ended, so its parts don’t change under you.'); return; }
    const bare = orders.filter((o) => o.start && !BEFORE.test(o.parts[0].name));
    if (!bare.length) { check(ui, orders, text); return; }
    ui.say(bare.length > 1 ? 'Add a pre-service part before each one?' : `Add a pre-service part before ${clock(bare[0].start)}?`);
    const add = (min) => check(ui, orders.map((o) => {
      const at = bare.includes(o) && earlier(o.start, min);
      return at ? { ...o, start: at, parts: [{ name: 'Pre-service', who: '', len: min, fixed: '', songs: [], verses: [], check: '', include: true }, ...o.parts] } : o;
    }), text);
    ui.card(ui.row(...[10, 15, 30].map((m) => ui.button(`${m} min`, () => add(m))), ui.button('No', () => check(ui, orders, text))));
    ui.expect((t) => {
      if (/^\s*(?:no|nope|skip|don.?t)\b/i.test(t)) { check(ui, orders, text); return true; }
      const n = parseInt((/\d{1,3}/.exec(t) || [])[0], 10) || (/^\s*(?:yes|yeah|sure|ok)/i.test(t) ? 15 : 0);
      if (n) add(n);
      return !!n;
    });
  }
  const asPreset = (o) => ({ name: o.name || 'New order of service', start: o.start, segments: o.parts.map(({ name, who, len, fixed, include, check }) => ({ name, who, len, fixed, include, check })) });
  function check(ui, orders, text) {
    ui.say(orders.length > 1 ? 'Look over the parts, then press Save. Switch between them by the name at the top.' : 'Look over the parts, then press Save. Nothing changes until you do.');
    if (segmentList.length) ui.say('The one in use now stays saved, in the list at the top.');
    const open = () => {
      if (window.KairoServiceStrip.running()) { ui.say('The service has started. Wait until it ends.'); return; }
      ui.leave();
      window.KairoServiceStrip.openEditor({
        fresh: orders.map(asPreset),
        saved: (rows) => { window.KairoHelper.open(); follow(ui, orders, rows, text); },
      });
    };
    ui.card(ui.row(ui.button('Open it again', open)));
    open();
  }

  // ── what follows from it ──
  const KIND = [[/\b(?:worship|adoration)\b/i, 'purple'], [/\b(?:praise|thanksgiving|testimon|celebrat|dance|welcome|offering|tithe|giving|birthday)/i, 'orange'], [/\b(?:communion|altar|cross)\b/i, 'red'], [/\b(?:scripture|reading|bible|sunday school)\b/i, 'green']];
  const usual = (name) => (KIND.find(([re]) => re.test(name)) || [])[1] || 'blue';
  const tick = (ui, label, on, change) => { const b = ui.button(label, () => { on = !on; paint(); change(on); }, 'kh-tick'), paint = () => b.setAttribute('aria-pressed', String(on)); paint(); return b; };

  function follow(ui, orders, rows, text) {
    const used = rows.filter((r) => r.include), c = window.KairoShow.moodCtx(), screens = J().screens();
    const free = used.filter((r) => { const s = c.segments().find((x) => x.id === r.id); return s && !c.mood(s.column); });
    const songs = [...new Set(orders.flatMap((o) => o.parts).flatMap((p) => p.songs))], verses = [...new Set(orders.flatMap((o) => o.parts).flatMap((p) => p.verses))];
    const want = { moods: free.length > 0 && screens.length > 0, songs: new Set(songs), verses: new Set(verses) };
    const colours = free.map((r) => usual(r.name));
    const say = (t0) => { const got = O.coloursFor(t0, free.map((r) => `${r.name} ${r.who || ''}`), (t) => (H().colourIn(t) || {}).id || null); if (got) got.forEach((g, i) => { if (g) colours[i] = g; }); return !!got; };
    say(text);
    if (orders.length > 1) ui.say(`All ${orders.length} are saved. The parts in use now are the ones you had open; pick another by its name in the order of service window.`);
    ui.say(want.moods || songs.length || verses.length ? 'Saved. What else should I set up?' : 'Saved. Each part has its own timer.');
    if (!(want.moods || songs.length || verses.length)) return;
    const blocks = [], list = el('div', 'kh-list');
    const go = ui.button('Set it up', () => { card.replaceChildren(el('p', 'kh-note', 'Setting it up…')); make(ui, card, { screens, songs: songs.filter((s) => want.songs.has(s)), verses: verses.filter((v) => want.verses.has(v)), parts: want.moods ? free.map((r, i) => ({ ...r, colour: colours[i] })) : [] }); }, 'primary');
    const ready = () => { go.disabled = !(want.moods || want.songs.size || want.verses.size); list.hidden = !want.moods; };
    if (want.moods) {
      const swatch = (id) => { const i = el('i'); i.style.background = { blue: '#2f6bff', green: '#16a37b', purple: '#8b3dff', pink: '#e83e8c', red: '#e0322f', orange: '#ff8a1f' }[id]; return i; };
      const draw = () => list.replaceChildren(...free.map((r, i) => {
        const all = H().COLOURS, at = all.findIndex((x) => x.id === colours[i]), b = ui.button('', () => { colours[i] = all[(at + 1) % all.length].id; draw(); list.querySelectorAll('button')[i].focus(); });
        b.append(swatch(colours[i]), all[at].name); b.title = 'Next colour';
        const line = el('div', 'kh-line'); line.append(el('span', '', r.name), b); return line;
      }));
      draw();
      blocks.push(ui.row(tick(ui, 'A mood for each part', true, (on) => { want.moods = on; ready(); })), list, el('p', 'kh-note', 'Say it your way too: “red for the sermon, the rest blue”.'));
      const listen = (t) => { if (!card.isConnected || !go.isConnected || !say(t)) return false; draw(); ui.expect(listen); return true; };
      ui.expect(listen);
    }
    const group = (title, items, set) => { if (items.length) blocks.push(el('h3', '', title), ui.row(...items.map((x) => tick(ui, x, true, (on) => { if (on) set.add(x); else set.delete(x); ready(); })))); };
    group('Songs for the playlist', songs, want.songs);
    group('Scriptures for the playlist', verses, want.verses);
    const card = ui.card(...blocks, ui.row(go));
    ready();
    ui.end();
  }

  // The song with that very title, the church's own first; one that only sounds like it is not added for them.
  async function songNamed(title) {
    const SI = window.KairoSongIdentify, want = SI.normTitle(title), same = (h) => SI.normTitle(h.title) === want;
    const own = uniqueHymns(searchHymns(title)).find(same);
    if (own) return () => addHymnToPlaylist(own);
    if (settings.songLookupOnline === false) return null;
    const hit = (await packSongsFor(title)).find(same);
    return hit ? () => addFoundSong(hit.title, hit.author, hit.lyrics, false, hit.id) : null;
  }
  async function make(ui, card, { screens, songs, verses, parts }) {
    const into = service, items = [], missed = [], made = [], c = window.KairoShow.moodCtx(), seen = {};
    for (const p of parts) {
      const family = J().backgrounds().filter((b) => b.family === p.colour), n = seen[p.colour] = (seen[p.colour] ?? -1) + 1;
      const seg = c.segments().find((x) => x.id === p.id), mood = seg && family.length ? await c.moodForPart(seg) : null;
      if (!mood) break;   // no room for more, or not saved: said by the mood's own maker
      J().dress(mood.id, { colour: p.colour, name: mood.name }, screens, family[n % family.length]);
      made.push(mood.id);
    }
    // Off until they are looked over: a part that starts changes nothing on the screens before then.
    if (made.length && c.serviceMoods()) c.setServiceMoods(false);
    const add = async (what, put) => { let item = null; try { item = await put(); } catch (err) { kairoLogFailure('helper-order-add')(err); } if (item) items.push(item); else missed.push(what); };
    if (into) {
      for (const s of songs) await add(s, async () => { const put = await songNamed(s); return put && put(); });
      for (const v of verses) await add(v, async () => { const item = await J().passage(v); if (item) commitItem(into, item, true); return item; });
    } else if (songs.length || verses.length) missed.push(...songs, ...verses);
    const say = [made.length && `${many(made.length, 'mood')} made, one for each part. They are off.`, items.length && `${many(items.length, 'item')} added to ${into.name}.`].filter(Boolean).join(' ');
    const buttons = [];
    if (made.length) {
      const on = ui.button('Turn the moods on', () => { const m = window.KairoShow.moodCtx(); m.setServiceMoods(!m.serviceMoods()); paint(); }, 'primary');
      const paint = () => { const is = window.KairoShow.moodCtx().serviceMoods(); on.textContent = is ? 'Turn the moods off' : 'Turn the moods on'; };
      buttons.push(on, ui.button('See the moods', () => { ui.leave(); window.KairoShow.openMoods({ mood: made[0] }); }));
    }
    buttons.push(ui.button('Undo', () => {
      made.forEach((id) => window.KairoShow.moodCtx().deleteMood(id));
      if (items.length) { if (service.id !== into.id) switchPlaylist(into.id); removeItems(items.map((x) => x.id), { alsoDefault: true }); }
      card.replaceChildren(el('p', 'kh-note', 'Undone. The order of service itself is still saved.'));
    }));
    const notes = [say, made.length && 'Once on, each part puts its mood up as it starts.', missed.length && `Not found, so not added: ${missed.join(', ')}. ${into ? 'Add them by hand, or try a line from the song.' : 'Make a playlist first.'}`].filter(Boolean);
    card.replaceChildren(...notes.map((t) => el('p', 'kh-note', t)), ...(made.length || items.length ? [ui.row(...buttons)] : []));
    ui.end();
  }

  // From the Order of service window: a file's services, and what follows once they are saved.
  const ordersIn = async (f) => O.readAll(await rowsIn(f));
  const after = (orders, rows) => window.KairoHelper.talk((ui) => follow(ui, orders, rows, ''));
  window.KairoHelperOrder = { file, job, ordersIn, after, asPreset };
})();
