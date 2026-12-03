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
      row('Show what is live', `${w.name} sees the segment, screen, message and look that are live. It can’t change them.`, toggle(w.status, 'Show what is live', async (on) => { await call('PUT', `/peers/${w.id}`, { status: on }); refresh(true); })),
    ])));
  }

  function director() {
    if (state.self.role !== 'worker') return null;
    const d = state.peers.find((p) => p.role === 'director');
    if (!d) return null;
    return section('Your director', null, [],
      hint(`These changes go to ${d.name}. Nothing you do here goes on screen.`),
      rows([peerHeader(d), ...areaRows(d, 'send')]));
  }

  function live() {
    if (state.self.role !== 'worker') return null;
    const l = state.live;
    const d = directorName();
    if (!l || typeof l !== 'object') return section('Live on the director', null, [], hint(`Ask ${d} to switch on “Show what is live” for this PC to see it here.`));
    const item = (title, v) => row(title, null, el('span', 'set-row-sub', v || 'Nothing'));
    return section('Live on the director', null, [], rows([item('Segment', l.segment), item('On screen', l.screen), item('Message', l.message), item('Lights', l.lights)]));
  }

  function conflicts() {
    if (!(state.conflicts || []).length) return null;
    const d = directorName();
    return section('Not applied', null, [], rows(state.conflicts.map((c) => row(c.name, `${c.areaLabel}: ${d} changed it meanwhile. Nothing was changed there.`,
      button('Send mine again', 'secondary', async () => { await call('POST', '/conflicts', { area: c.area, item: c.item, choice: 'mine' }); refresh(true); }),
      button('Keep theirs', 'secondary', async () => { await call('POST', '/conflicts', { area: c.area, item: c.item, choice: 'dismiss' }); refresh(true); })))));
  }

  function changes() {
    if (state.self.role !== 'director') return null;
    const held = (state.held || []).map((h) => row(h.name, `${h.areaLabel} from ${h.from}. It is live now; it goes in when it isn’t.`,
      button('Apply now', 'secondary', async () => { await call('POST', `/held/${h.id}`, { accept: true }); refresh(true); }),
      button('Decline', 'secondary', async () => { await call('POST', `/held/${h.id}`, { accept: false }); refresh(true); })));
    const done = (state.changes || []).filter((c) => c.state !== 'held').slice(0, 15).map((c) => row(`${c.areaLabel}: ${c.name}`,
      `${{ applied: 'Applied', rejected: 'Not applied', reverted: 'Undone' }[c.state] || c.state} · ${c.by} · ${when(c.at)}${c.note ? ` · ${c.note}` : ''}`,
      c.revertable ? button('Undo', 'secondary', async () => { await call('POST', `/changes/${c.id}/revert`); refresh(true); }) : null));
    if (!held.length && !done.length) return null;
    return section('Changes from workers', null, [], rows([...held, ...done]));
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
    root.replaceChildren(...[thisPc(), codePanel(), joinPanel(), workers(), director(), live(), conflicts(), changes(), recent()].filter(Boolean));
  }

  function open() {
    call('POST', '/scan');
    refresh(true);
    if (timer) return;
    timer = setInterval(() => {
      const p = pane();
      if (!p || !p.classList.contains('active')) { clearInterval(timer); timer = null; return; }
      refresh(false);
    }, 2000);
  }

  document.querySelector('.settings-nav-item[data-pane="linked"]')?.addEventListener('click', open);
  window.KairoLink = { refresh };
})();
