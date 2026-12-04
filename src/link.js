// KAIRO — Settings → Linked PCs: several PCs on the same network, one of them the director.
//
// The director goes live. Workers prepare things for it (order of service, lights, setlists) and
// nothing they do goes on screen. This file draws the pane and sends the person's choices to the
// server (kairo-server link/, routes /api/link/*). The pane never decides anything itself: what a
// worker may do is enforced on the director's server (docs/LINKED_PCS.md).
'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  const pane = () => document.querySelector('.settings-pane[data-pane="linked"]');
  let state = null;
  let joinNote = '';
  let draftAddr = '';
  let draftCode = '';
  let timer = null;
  let comparing = null;   // the newer version being compared: { id, ...both sides }
  let pickNote = '';      // why a pick was refused (a live segment), shown in the compare panel
  let wantItem = null;    // an item the person opened from a card: its newer version is shown once the list is in

  async function call(method, path, body) {
    try {
      const r = await fetch(`${SERVER}/api/link${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const data = await r.json().catch(() => ({}));
      return { ok: r.ok, data };
    } catch (err) {
      kairoLogFailure('link-call-failed')(err);
      return { ok: false, data: {} };
    }
  }

  async function refresh(force) {
    const r = await call('GET', '/status');
    if (!r.ok) return;
    state = r.data;
    render(force);
  }

  // ── Small parts ──
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function button(label, kind, onClick) {
    const b = el('button', `modal-btn ${kind}`, label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  // A button that asks once more, in place, before it does something that changes who is who.
  function confirmButton(label, kind, sure, onConfirm) {
    const b = button(label, kind, () => {
      if (b.dataset.sure) { clearTimeout(Number(b.dataset.sure)); onConfirm(); return; }
      b.textContent = sure;
      b.dataset.sure = String(setTimeout(() => { b.textContent = label; delete b.dataset.sure; }, 6000));
    });
    return b;
  }

  function toggle(checked, label, onChange) {
    const wrap = el('label', 'output-toggle');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !!checked;
    input.setAttribute('aria-label', label);
    input.addEventListener('change', () => onChange(input.checked));
    wrap.append(input, el('span', 'output-toggle-track'));
    return wrap;
  }

  function row(title, sub, ...side) {
    const r = el('div', 'set-row');
    const text = el('div', 'set-row-text');
    text.appendChild(el('span', 'set-row-title', title));
    if (sub) text.appendChild(el('span', 'set-row-sub', sub));
    r.appendChild(text);
    if (side.length) { const s = el('div', 'set-row-side'); s.append(...side); r.appendChild(s); }
    return r;
  }

  function section(title, badge, actions, ...body) {
    const s = el('div', 'settings-section');
    const head = el('div', 'settings-section-head');
    const label = el('div', 'settings-section-label', title);
    if (badge) label.appendChild(el('span', 'link-badge', badge));
    head.appendChild(label);
    (actions || []).forEach((a) => head.appendChild(a));
    s.appendChild(head);
    body.filter(Boolean).forEach((b) => s.appendChild(b));
    return s;
  }

  function rows(list) {
    const box = el('div', 'set-rows');
    list.filter(Boolean).forEach((r) => box.appendChild(r));
    return list.filter(Boolean).length ? box : null;
  }

  const hint = (text) => el('p', 'setting-hint', text);
  const dot = (on) => el('span', `link-dot${on ? ' on' : ''}`);
  const when = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const ROLE = { standalone: 'Not linked', director: 'Director', worker: 'Worker' };

  // ── Sections ──
  function thisPc() {
    const me = state.self;
    const name = el('input', 'setting-input link-name');
    name.value = me.name;
    name.maxLength = 40;
    name.setAttribute('aria-label', 'This PC’s name');
    name.addEventListener('change', async () => { await call('PUT', '/name', { name: name.value }); refresh(true); });
    let action = null;
    if (me.role === 'standalone') {
      action = confirmButton('Make this PC the director', 'primary', 'Click again: this PC goes live', async () => {
        const r = await call('POST', '/director', { confirm: true });
        joinNote = r.ok ? '' : (r.data.message || 'This PC couldn’t become the director.');
        refresh(true);
      });
    } else if (me.role === 'director') {
      action = button('Show pairing code', 'primary', async () => { await call('POST', '/code'); refresh(true); });
    }
    const roleText = { standalone: 'Not linked to any PC.', director: 'This PC goes live. Workers prepare things for it.', worker: `Prepares things for ${directorName()}. Nothing here goes on screen.` }[me.role];
    const rest = [row('Name', 'How other PCs see this one.', name), row('Role', roleText, el('span', `link-badge${me.role === 'director' ? ' strong' : ''}`, ROLE[me.role]))];
    if (me.role !== 'standalone') {
      rest.push(row('Pause linking', 'Stops changes and live status. Pairing stays.', toggle(state.paused, 'Pause linking', async (on) => { await call('POST', '/pause', { paused: on }); refresh(true); })));
    }
    if (me.role === 'director') {
      rest.push(row('Step down', 'Unlinks every worker. This PC stops being the director.', confirmButton('Step down', 'secondary', 'Click again to confirm', async () => { await call('POST', '/director/stop', { confirm: true }); refresh(true); })));
    }
    return section('This PC', ROLE[me.role], action ? [action] : [], rows(rest));
  }

  function directorName() {
    const d = (state.peers || []).find((p) => p.role === 'director');
    return d ? d.name : 'the director';
  }

  function codePanel() {
    if (state.self.role !== 'director' || !state.code) return null;
    const code = el('div', 'link-code', state.code.code);
    return section('Pairing code', null, [button('Cancel', 'secondary', async () => { await call('DELETE', '/code'); refresh(true); })],
      rows([row('Type this on the other PC', `Works once, for about ${state.code.expiresIn} seconds.${state.listening ? ` This PC listens on port ${state.listening}.` : ''}`, code)]));
  }

  function joinPanel() {
    if (state.self.role !== 'standalone') return null;
    const list = (state.found || []).map((f) => row(f.name, f.addr, button('Choose', 'secondary', () => { draftAddr = f.addr; render(true); })));
    const addr = el('input', 'setting-input link-addr');
    addr.placeholder = '192.168.1.20:7788';
    addr.value = draftAddr;
    addr.setAttribute('aria-label', 'The director’s address');
    addr.addEventListener('input', () => { draftAddr = addr.value; });
    const code = el('input', 'setting-input link-codein');
    code.placeholder = '6 digits';
    code.inputMode = 'numeric';
    code.maxLength = 6;
    code.value = draftCode;
    code.setAttribute('aria-label', 'Pairing code');
    code.addEventListener('input', () => { draftCode = code.value.replace(/\D/g, ''); code.value = draftCode; });
    const join = confirmButton('Join as worker', 'primary', 'Click again: nothing here will go on screen', async () => {
      const r = await call('POST', '/join', { addr: draftAddr, code: draftCode, confirm: true });
      joinNote = r.ok ? '' : (r.data.message || 'That didn’t work.');
      if (r.ok) { draftCode = ''; draftAddr = ''; }
      refresh(true);
    });
    return section('Join a director', null, [join],
      rows(list),
      !list.length ? hint('Looking for directors on this network. If none show, type the address the director shows.') : null,
      rows([row('Address', 'The director’s address and port.', addr), row('Code', 'The six digits on the director’s screen.', code)]),
      joinNote ? hint(joinNote) : null);
  }

  function areaRows(peer, mode) {
    const policy = state.policy && state.policy.areas;
    return state.areas.map((a) => {
      let sub = '';
      if (!a.wired) sub = 'Not built yet.';
      else if (mode === 'accept') sub = `Accept changes from ${peer.name}.`;
      else sub = policy && policy[a.id] ? `Send changes to ${peer.name}.` : `${peer.name} isn’t accepting this from this PC yet.`;
      const side = [];
      if (mode === 'send' && a.wired && peer.areas[a.id] && policy && policy[a.id]) {
        side.push(button('Send everything', 'secondary', async () => { await call('POST', '/push', { area: a.id }); refresh(true); }));
      }
      if (mode === 'accept' && a.wired) {
        side.push(el('span', 'set-row-sub', 'Send my copy'), toggle(peer.share && peer.share[a.id], `Send my copy of ${a.label} to ${peer.name}`, async (on) => { await call('PUT', `/peers/${peer.id}`, { area: a.id, share: true, on }); refresh(true); }));
      }
      if (mode === 'accept' && a.wired) side.push(el('span', 'set-row-sub', 'Accept'));
      side.push(toggle(peer.areas[a.id], `${mode === 'accept' ? 'Accept' : 'Send'} ${a.label}`, async (on) => { await call('PUT', `/peers/${peer.id}`, { area: a.id, on }); refresh(true); }));
      return row(a.label, sub, ...side);
    });
  }

  function peerHeader(peer) {
    const unlink = confirmButton('Unlink', 'secondary', 'Click again to unlink', async () => { await call('DELETE', `/peers/${peer.id}`); refresh(true); });
    const status = el('span', 'set-row-sub', peer.connected ? 'Connected' : 'Not connected');
    const r = row(peer.name, ROLE[peer.role], status, unlink);
    r.querySelector('.set-row-text').prepend(dot(peer.connected));
    r.classList.add('link-peer-head');
    return r;
  }

  function workers() {
    if (state.self.role !== 'director') return null;
    const ws = state.peers.filter((p) => p.role === 'worker');
    if (!ws.length) return section('Workers', null, [], hint('No workers yet. Show a pairing code, then type it on the other PC. A new worker can change nothing until you switch an area on.'));
    return section('Workers', null, [], ...ws.map((w) => rows([
      peerHeader(w),
      ...areaRows(w, 'accept'),
      row('Show what is live', `${w.name} sees the segment, screen, message and look that are live, and the room’s colour. It can’t change them.`, toggle(w.status, 'Show what is live', async (on) => { await call('PUT', `/peers/${w.id}`, { status: on }); refresh(true); })),
    ])));
  }

  function director() {
    if (state.self.role !== 'worker') return null;
    const d = state.peers.find((p) => p.role === 'director');
    if (!d) return null;
    const shared = state.areas.filter((a) => state.policy && state.policy.share && state.policy.share[a.id]).map((a) => a.label);
    return section('Your director', null, [],
      hint(`These changes go to ${d.name}. Nothing you do here goes on screen.`),
      shared.length ? hint(`${d.name} sends its copy of: ${shared.join(', ')}. You edit from it; it never changes ${d.name} by itself.`) : null,
      rows([peerHeader(d), ...areaRows(d, 'send')]));
  }

  function live() {
    if (state.self.role !== 'worker') return null;
    const l = state.live;
    const d = directorName();
    if (!l || typeof l !== 'object') return section('Live on the director', null, [], hint(`Ask ${d} to switch on “Show what is live” for this PC to see it here.`));
    const item = (title, v) => row(title, null, el('span', 'set-row-sub', v || 'Nothing'));
    const swatch = (m) => { const s = el('span', 'set-row-sub', m && m.primary ? m.primary : 'None yet'); if (m && m.primary) { s.style.borderLeft = `14px solid ${m.primary}`; s.style.paddingLeft = '8px'; } return s; };
    const follow = row('Lights follow the room’s colour', 'This PC’s lights ease to the colour of what is on the director’s screen. Its screens follow it by the Room colour setting of each screen.',
      toggle(!!settings.moodLights, 'Lights follow the room’s colour', (on) => { settings.moodLights = on; saveSettingsPatch({ moodLights: on }); }));
    return section('Live on the director', null, [], rows([item('Segment', l.segment), item('On screen', l.screen), item('Message', l.message), item('Lights', l.lights), row('Room colour', null, swatch(l.mood)), follow]));
  }

  function conflicts() {
    if (!(state.conflicts || []).length) return null;
    const d = directorName();
    return section('Not applied', null, [], rows(state.conflicts.map((c) => row(c.name, `${c.areaLabel}: ${d} removed it. Nothing was changed there.`,
      button('Send mine again', 'secondary', async () => { await call('POST', '/conflicts', { area: c.area, item: c.item, choice: 'mine' }); refresh(true); }),
      button('Leave it removed', 'secondary', async () => { await call('POST', '/conflicts', { area: c.area, item: c.item, choice: 'dismiss' }); refresh(true); })))));
  }

  const WHY = { edited: 'You edited it meanwhile.', live: 'It is live now.', passed: 'Its segment is over.' };

  async function compare(id) {
    const r = await call('GET', `/staged/${id}`);
    comparing = r.ok ? r.data : null;
    render(true);
    $('link-root')?.querySelector('[data-compare]')?.scrollIntoView({ block: 'nearest' });
  }

  const show = (v) => {
    if (v === undefined || v === null || v === '') return 'Nothing';
    const t = typeof v === 'string' ? v : JSON.stringify(v);
    return t.length > 90 ? `${t.slice(0, 90)}…` : t;
  };

  // The director's copy and the newer one, only what differs.
  function comparePanel() {
    const c = comparing;
    if (!c || !(state.staged || []).some((s) => s.id === c.id)) return null;
    const cur = c.current || {};
    const keys = [...new Set([...Object.keys(cur), ...Object.keys(c.newer || {})])].filter((k) => JSON.stringify(cur[k]) !== JSON.stringify(c.newer[k]));
    const pick = (choice) => async () => {
      const r = await call('POST', `/staged/${c.id}`, { choice });
      pickNote = r.ok ? '' : (r.data.message || 'That didn’t work.');
      if (r.ok) comparing = null;
      refresh(true);
    };
    const body = keys.length ? keys.map((k) => {
      const r = row(k, null);
      const d = el('div', 'link-diff');
      d.append(el('div', 'link-diff-side', `Now: ${show(cur[k])}`), el('div', 'link-diff-side newer', `Newer: ${show(c.newer[k])}`));
      r.appendChild(d);
      return r;
    }) : [row('Nothing differs', 'The two versions have the same content.')];
    const panel = section(`Compare: ${c.name}`, null,
      [confirmButton('Use newer', 'primary', 'Click again to use it', pick('use')), button('Keep mine', 'secondary', pick('keep')), button('Close', 'secondary', () => { comparing = null; pickNote = ''; render(true); })],
      hint(`${c.areaLabel}. A newer version from ${c.from}. ${WHY[c.why] || ''} Nothing changes until you pick.`),
      pickNote ? hint(pickNote) : null,
      rows(body));
    panel.dataset.compare = '1';
    return panel;
  }

  function newer() {
    if (state.self.role !== 'director' || !(state.staged || []).length) return null;
    return section('Newer versions', String(state.staged.length), [], rows(state.staged.map((s) => row(s.name,
      `${s.areaLabel} · from ${s.from} · ${when(s.at)} · ${WHY[s.why] || ''}`,
      button('Compare', 'secondary', () => compare(s.id))))));
  }

  function ready() {
    if (state.self.role !== 'director' || !(state.ready || []).length) return null;
    return section('Ready', String(state.ready.length), [], rows(state.ready.map((r) => row(r.name,
      `${r.areaLabel} · filled in by ${r.by} · ${when(r.at)}`,
      button('Seen', 'secondary', async () => { await call('POST', '/ready', { area: r.area, item: r.item }); refresh(true); })))));
  }

  const DIFF = { changed: 'Changed here', moved: 'Moved here', deleted: 'Deleted here' };

  // Edits, moves and deletions made here stay here. The director's copy wins; this shows where this PC differs from it.
  function differs() {
    if (state.self.role !== 'worker' || !(state.differs || []).length) return null;
    const d = directorName();
    return section('Differs from the director', String(state.differs.length), [], hint(`${d}’s copy wins. Deleting or moving things here doesn’t change ${d}.`),
      rows(state.differs.map((x) => row(x.name, `${x.areaLabel} · ${DIFF[x.state] || x.state}`))));
  }

  function waiting() {
    if (state.self.role !== 'worker' || !(state.waiting || []).length) return null;
    const d = directorName();
    return section('Waiting for the director', null, [], rows(state.waiting.map((w) => row(w.name, `${w.areaLabel}. Sent as a newer version. ${d} picks which to keep.`))));
  }

  function changes() {
    if (state.self.role !== 'director') return null;
    const done = (state.changes || []).filter((c) => c.state !== 'staged').slice(0, 15).map((c) => row(`${c.areaLabel}: ${c.name}`,
      `${{ applied: 'Applied', rejected: 'Not applied', reverted: 'Undone' }[c.state] || c.state} · ${c.by} · ${when(c.at)}${c.note && c.note !== 'ready' ? ` · ${c.note}` : ''}`,
      c.revertable ? button('Undo', 'secondary', async () => { await call('POST', `/changes/${c.id}/revert`); refresh(true); }) : null));
    if (!done.length) return null;
    return section('Changes from workers', null, [], rows(done));
  }

  function recent() {
    const log = (state.log || []).slice(0, 12);
    if (!log.length) return null;
    return section('Recent', null, [], rows(log.map((e) => row(e.text, null, el('span', 'set-row-sub', when(e.at))))));
  }

  function render(force) {
    const root = $('link-root');
    if (!root || !state) return;
    const typing = root.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
    // A field being typed in, or a button waiting for its second click, keeps its place.
    if ((typing || root.querySelector('[data-sure]')) && !force) return;
    if (wantItem && state.staged) {
      const s = state.staged.find((x) => x.item === wantItem);
      wantItem = null;
      if (s) { compare(s.id); return; }
    }
    root.replaceChildren(...[thisPc(), codePanel(), joinPanel(), comparePanel(), newer(), ready(), waiting(), differs(), workers(), director(), live(), conflicts(), changes(), recent()].filter(Boolean));
  }

  function open(item) {
    wantItem = typeof item === 'string' ? item : null;
    call('POST', '/scan');
    refresh(true);
    if (timer) return;
    timer = setInterval(() => {
      const p = pane();
      if (!p || !p.classList.contains('active')) { clearInterval(timer); timer = null; return; }
      refresh(false);
    }, 2000);
  }

  document.querySelector('.settings-nav-item[data-pane="linked"]')?.addEventListener('click', () => open());
  window.KairoLink = { refresh, open };
})();
