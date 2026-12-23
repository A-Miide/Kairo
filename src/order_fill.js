// KAIRO — filling the Order of service window without typing a row at a time: a line of plain words ("prayer 10 min, worship 55 min",
// "add testimony 5 min after worship"), or a photo, scan, Word or PDF file of the sheet. Rows are only put in the window; Save saves them.
// The words are read by order_spoken.js and order_read.js, and what else is on the sheet is set up by the helper after Save.
(function () {
  'use strict';
  const { el } = window.KairoUI, CLIP = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/></svg>';
  const plain = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  // Lines on a sheet with no time are not parts: named once, in case one was.
  function leftOut(orders) {
    const names = orders.flatMap((o) => o.leftOut || []);
    return names.length ? `Left out, no time on the sheet: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}.` : '';
  }
  let now = null;   // the open window's hooks

  // `w`, from the window: rows (their box), rowEl(row), preview(), start(hhmm), adopt(orders, then), then(fn): called with the parts once saved.
  function mount(host, w) {
    const box = el('input', 'setting-input oos-type'), file = el('input'), pick = el('button', 'svp-addbtn oos-attach'), says = el('p', 'oos-check oos-fill-says');
    now = { ...w, extra: [] };
    box.type = 'text'; box.maxLength = 1500; box.placeholder = 'Or type them: prayer 10 min, worship 55 min'; box.setAttribute('aria-label', 'Type the parts and their lengths');
    file.type = 'file'; file.hidden = true; file.accept = 'image/*,.pdf,.docx,.doc,.rtf,.txt,.md';
    pick.type = 'button'; pick.innerHTML = CLIP; pick.append(' Attach a sheet');
    pick.title = 'A photo, scan, Word or PDF file of the order of service';
    const say = (t) => { says.textContent = t; says.hidden = !t; };
    const type = () => { const t = box.value.trim(); if (!t) return; const done = put(t); if (done) { box.value = ''; say(leftOut([done.order])); } else say('Say each part with its length, such as “prayer 10 min, worship 55 min”.'); };
    async function take(f) {
      if (!f || pick.disabled) return;
      pick.disabled = true; say(''); pick.lastChild.data = ' Reading…';
      try {
        const orders = await window.KairoHelperOrder.ordersIn(f);
        if (!host.isConnected) return;
        if (orders.length) { w.adopt(orders, (rows, ids) => window.KairoHelperOrder.after(orders, rows, ids)); say(leftOut(orders)); } else say(`There are no parts or times to read in ${f.name}.`);
      } catch (err) { kairoLogFailure('order-fill')(err); say(`${f.name} couldn’t be read: ${String((err && err.message) || err).replace(/\.$/, '')}.`); }
      pick.disabled = false; pick.lastChild.data = ' Attach a sheet';
    }
    // Enter is this box's own: the window doesn't take it for Save.
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); type(); } });
    box.addEventListener('input', () => say(''));
    // A list pasted on several lines is read as it is: a one-line box would run them together.
    box.addEventListener('paste', (e) => { const t = e.clipboardData.getData('text/plain'), f = [...e.clipboardData.files][0]; if (f) { e.preventDefault(); take(f); } else if (/\n\s*\S/.test(t)) { e.preventDefault(); box.value = t.replace(/\s*\n\s*/g, '; '); if (put(t)) box.value = ''; else type(); } });
    pick.addEventListener('click', () => file.click());
    file.addEventListener('change', () => { take(file.files[0]); file.value = ''; });
    say('');
    host.append(pick, box, file); host.parentElement.after(says);
  }

  // What was typed, as rows in the open window. False when no parts could be told from it.
  function put(text) {
    const S = window.KairoOrderSpoken.order(text, { sure: true }), O = window.KairoOrderRead, sheet = S ? null : O.readAll(O.rowsOfText(text)).filter(O.isOrder)[0], order = S || sheet;
    if (!order || !now) return false;
    const rows = [...now.rows.querySelectorAll('.oos-row')];
    rows.filter((r) => !r.querySelector('.oos-name').value.trim()).forEach((r) => r.remove());
    const at = order.place && rows.find((r) => plain(r.querySelector('.oos-name').value).includes(plain(order.place.name)));
    const fresh = order.parts.map((p) => now.rowEl({ name: p.name, who: p.who, len: p.len, fixed: '', include: p.include, check: p.check }));
    if (at) at[order.place.side](...fresh); else now.rows.append(...fresh);
    if (order.start) now.start(order.start);
    now.preview();
    fresh[fresh.length - 1].scrollIntoView({ block: 'nearest' });
    // Songs and verses said with a part are offered for the playlist once it is saved.
    now.extra.push(order);
    const all = now.extra;
    if (all.some((o) => o.parts.some((p) => p.songs.length || p.verses.length))) now.then((saved) => window.KairoHelperOrder.after(all, saved));
    return { at: at ? at.querySelector('.oos-name').value : '', order };
  }
  window.KairoOrderFill = { mount, put, leftOut };
})();
