// KAIRO — Director: moving a camera and going back to its saved shots.
//
// Two places, both about the camera on Preview: arrows and zoom on the Preview picture, and its shots under the
// cameras in Inputs. A camera Kairo can move carries a mark on its tile. The decisions are in camera_control_logic.js,
// the engine and its safeguards on the server (docs/VIDEO_CONTROL.md).
'use strict';
(function () {
  const L = window.KairoCameraLogic, Follow = window.KairoCameraFollow;
  const S = { status: { cameras: [] }, config: { cameras: [] }, host: null, pad: null, box: null, unlocked: null, order: null, orderFor: null, note: '', noteTimer: null };
  const ICON = {
    move: '<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>',
    up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>', left: '<path d="m15 6-6 6 6 6"/>', right: '<path d="m9 6 6 6-6 6"/>',
    in: '<path d="M12 5v14M5 12h14"/>', out: '<path d="M5 12h14"/>',
  };
  const icon = (k, size) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;

  // Answers the server's own sentence when it says no.
  async function call(method, path, body) {
    try {
      const r = await fetch(`${SERVER}/api/video-control${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const data = await r.json().catch(() => ({}));
      return { ok: r.ok, data, message: r.ok ? '' : data.message || 'Kairo couldn’t do that.' };
    } catch (err) {
      kairoLogFailure('camera-control-failed')(err);
      return { ok: false, data: {}, message: 'Kairo couldn’t do that.' };
    }
  }
  function took(r) {
    if (!r.ok) return;
    S.config = r.data.config; S.status = r.data.status;
    if (r.data.canFollow !== undefined) Follow.available(r.data.canFollow);
    Follow.onStatus(S.status);
    changed();
  }
  const load = async () => took(await call('GET', ''));
  const changed = () => { S.host?.refresh(); };

  const now = () => S.host.preview();   // { on, live, inputs }
  const viewNow = () => {
    const p = now();
    if (S.unlocked && (!p.on || p.on.id !== S.unlocked || !p.live)) S.unlocked = null;   // once per time on air
    return { ...L.view({ ...p, unlocked: !!S.unlocked, cameras: S.status.cameras, tipOff: settings.cameraControlTipOff === true }), on: p.on, live: p.live };
  };
  const say = (text) => {
    S.note = text; paint();
    clearTimeout(S.noteTimer);
    if (text) S.noteTimer = setTimeout(() => { S.note = ''; paint(); }, 6000);
  };

  // ── Moving ──
  async function send(id, order) {
    const live = now().live && now().on?.id === id;
    const r = await call('POST', `/cameras/${encodeURIComponent(id)}`, live ? { ...order, allowLive: true } : order);
    if (!r.ok && order.action !== 'stop') say(r.message);
  }
  function orderTo(order) {
    const id = S.orderFor;
    if (id) S.order(order);
  }
  const mover = L.hold({ order: orderTo, may: () => { const v = viewNow(); return v.kind === 'ready' && v.on.id === S.orderFor; } });
  function press(way) {
    const v = viewNow();
    if (v.kind !== 'ready') return;
    if (S.orderFor !== v.on.id) { const id = v.on.id; S.orderFor = id; S.order = L.sender((o) => send(id, o)); }
    mover.start(way);
  }
  window.addEventListener('blur', () => mover.end());

  function padButton(way, label) {
    const b = vEl('button', `cc-btn cc-${way}`);
    b.type = 'button'; b.setAttribute('aria-label', label); b.title = `${label}: hold`;
    b.innerHTML = icon(way, 18);
    b.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; b.setPointerCapture(e.pointerId); press(way); });
    for (const k of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(k, () => mover.end());
    b.addEventListener('click', (e) => { if (e.detail === 0) { press(way); mover.end(); } });   // from the keyboard: a small move
    return b;
  }

  // On the Preview picture. The page inside stays as it is; these sit over it.
  function mountPad(frameBox) {
    const pad = vEl('div', 'cc-pad'); pad.hidden = true;
    pad.setAttribute('role', 'group'); pad.setAttribute('aria-label', 'Move the camera');
    const zoom = vEl('div', 'cc-zoom');
    zoom.append(padButton('out', 'Zoom out'), vEl('span', 'cc-zoom-word', 'Zoom'), padButton('in', 'Zoom in'));
    pad.append(padButton('up', 'Tilt up'), padButton('down', 'Tilt down'), padButton('left', 'Pan left'), padButton('right', 'Pan right'), zoom);
    const lock = vBtn('', 'This camera is on a screen now: everyone sees it move', () => { S.unlocked = now().on?.id || null; paint(); }, 'cc-lock');
    lock.hidden = true;
    Follow.mount(frameBox, send);
    frameBox.append(pad, lock);
    S.pad = pad; S.lock = lock;
  }

  // ── Shots ──
  function go(place) {
    const v = viewNow();
    const run = () => send(v.on.id, place.type === 'shot' ? { action: 'shot', shot: place.id } : { action: 'preset', preset: place.preset });
    if (v.kind === 'ready') run();
  }
  function nameShot(anchor, title, value, done) {
    openVideoPanel(anchor, title, (close) => {
      const box = vEl('form', 'cc-name');
      const input = vEl('input', 'setting-input'); input.type = 'text'; input.maxLength = 60; input.value = value; input.placeholder = 'Pulpit';
      input.setAttribute('aria-label', 'Shot name');
      const ok = vEl('button', 'vd-mini vd-mini-primary', 'Save'); ok.type = 'submit';
      const why = vEl('p', 'setting-hint'); why.hidden = true;
      box.append(input, ok, why);
      box.addEventListener('submit', async (e) => {
        e.preventDefault(); ok.disabled = true;
        const r = await done(input.value.trim());
        ok.disabled = false;
        if (r.ok) { close(); load(); } else { why.textContent = r.message; why.hidden = false; }
      });
      setTimeout(() => { input.focus(); input.select(); });
      return box;
    });
  }
  const shotsPath = (id, shot) => `/cameras/${encodeURIComponent(id)}/shots${shot ? `/${encodeURIComponent(shot)}` : ''}`;
  function shotMenu(e, cam, place, anchor) {
    e.preventDefault();
    const act = async (p) => { const r = await p; if (r.ok) load(); else say(r.message); };
    window.KairoService.openContextMenu(e.clientX, e.clientY, [[
      { label: 'Save over with this view', onClick: () => act(call('POST', shotsPath(cam.id), { shot: place.id })) },
      { label: 'Rename…', onClick: () => nameShot(anchor, 'Rename shot', place.name, (name) => call('POST', shotsPath(cam.id, place.id), { name })) },
    ], [{ label: 'Delete shot', danger: true, onClick: () => act(call('DELETE', shotsPath(cam.id, place.id))) }]]);
  }

  // Under the cameras in Inputs.
  function mountBox() { S.box = vEl('div', 'cc-box'); S.box.hidden = true; return S.box; }

  function paintBox(v) {
    const key = JSON.stringify([v.kind, v.on?.id, v.on?.name, v.live, v.cam?.places, v.cam?.lastUsed, S.note, Follow.state(v.on?.id)]);
    if (S.box.dataset.key === key) return;
    S.box.dataset.key = key;
    S.box.hidden = v.kind === 'hidden';
    S.box.replaceChildren();
    const line = (text) => S.box.appendChild(vEl('p', 'cc-line', text));
    const setUp = (text) => vBtn(text, 'Choose a camera and give its address', (e) => openCameraSetup(v.on?.id || null, e.currentTarget), 'vd-mini');
    if (v.kind === 'none') {
      const head = vEl('div', 'cc-head');
      const x = vBtn('×', 'Hide this. Right-click a camera to set it up later', () => { settings.cameraControlTipOff = true; saveSettingsPatch({ cameraControlTipOff: true }); paint(); }, 'cc-x');
      x.setAttribute('aria-label', 'Hide this');
      head.append(vEl('span', 'cc-title', 'Move your cameras from here'), x);
      S.box.appendChild(head);
      line('Pan, tilt, zoom and saved shots, for PTZ cameras.');
      S.box.appendChild(setUp('Set up a camera'));
      return;
    }
    if (v.kind === 'pick') {
      const p = line('Click a camera marked ');
      const m = vEl('span', 'cc-mark-in'); m.innerHTML = icon('move', 11);
      p.append(m, ' to move it.');
      return;
    }
    if (v.kind === 'away') {
      line(v.cam.online ? `${v.on.name} is being moved by another controller.` : `${v.on.name} isn’t answering. Kairo keeps trying.`);
      S.box.appendChild(setUp('Check its address'));
      return;
    }
    const follow = Follow.section(v.on.id, v.kind === 'ready');
    if (follow) S.box.append(vEl('span', 'cc-title', `${v.on.name}: follow a person`), follow);
    S.box.appendChild(vEl('span', 'cc-title', `${v.on.name} shots`));
    const row = vEl('div', 'cc-shots');
    for (const p of v.cam.places || []) {
      const used = v.cam.lastUsed === (p.type === 'shot' ? `shot:${p.id}` : `preset:${p.preset}`);
      const b = vBtn(p.name, `Move ${v.on.name} to ${p.name}`, () => go(p), `vd-mini cc-shot${used ? ' is-on' : ''}`);
      b.disabled = v.kind === 'locked';
      if (p.type === 'shot') b.addEventListener('contextmenu', (e) => shotMenu(e, v.cam, p, b));
      row.appendChild(b);
    }
    row.appendChild(vBtn('+ Save shot', `Keep where ${v.on.name} points now, to come back to`, (e) => nameShot(e.currentTarget, 'Save this shot', '', (name) => call('POST', shotsPath(v.cam.id), { name })), 'vd-mini'));
    S.box.appendChild(row);
    if (S.note) line(S.note);
  }

  function paint() {
    if (!S.host || !S.pad) return;
    const v = viewNow();
    S.pad.hidden = v.kind !== 'ready';
    S.lock.hidden = v.kind !== 'locked';
    if (v.kind === 'locked') S.lock.textContent = `${v.on.name} is live. Move it anyway`;
    if (S.pad.hidden && mover.held) mover.end();
    Follow.paint(v.cam?.control ? v.on.id : null, v.kind === 'ready');
    paintBox(v);
    const can = new Set((S.status.cameras || []).map((c) => c.id));
    S.host.tiles().forEach(([id, tile]) => {
      const has = tile.querySelector('.cc-mark');
      if (can.has(id) === !!has) return;
      if (has) { has.remove(); return; }
      const m = vEl('span', 'cc-mark'); m.innerHTML = icon('move', 12);
      m.setAttribute('role', 'img'); m.setAttribute('aria-label', 'Kairo can move this camera');
      tile.appendChild(m);
    });
  }

  // ── Setting a camera up ──
  function openCameraSetup(sourceId, anchor) {
    const inputs = videoSourceList().filter((x) => x.enabled !== false);
    openVideoPanel(anchor, 'Control a camera', (close) => {
      const box = vEl('div', 'vsrc-det vsrc-props');
      const field = (label, control) => { const r = vEl('label', 'vsrc-prop'); r.append(vEl('span', 'vsrc-prop-label', label), control); box.appendChild(r); return control; };
      const saved = (id) => (S.config.cameras || []).find((c) => c.id === id);
      let id = sourceId || inputs.find((x) => !saved(x.id))?.id || inputs[0]?.id;
      let kind = saved(id)?.kind || L.KINDS[0].value;
      const host = vEl('input', 'setting-input'); host.type = 'text'; host.placeholder = '192.168.1.40'; host.spellcheck = false;
      const who = vSelect(inputs.map((x) => [x.id, x.name]), id, (v) => { id = v; fill(); });
      const make = vSelect(L.KINDS.map((k) => [k.value, k.label]), kind, (v) => { kind = v; });
      field('Camera', who); field('Make', make); field('Address', host);
      const note = vEl('p', 'setting-hint', 'The address is in the camera’s own network menu.');
      const finds = vEl('div', 'cc-finds');
      const off = vBtn('Stop controlling', 'Kairo stops moving this camera. Its shots go too.', async () => {
        const r = await call('POST', '/config', L.withoutCamera(S.config, id));
        if (r.ok) { took(r); close(); } else note.textContent = r.message;
      }, 'vd-mini');
      const find = vBtn('Find cameras', 'Look for cameras on this network', async () => {
        find.disabled = true; find.textContent = 'Looking…'; finds.replaceChildren();
        const r = await call('POST', '/discover');
        find.disabled = false; find.textContent = 'Find cameras';
        const list = r.ok ? L.cameraFinds(r.data.found) : [];
        note.textContent = !r.ok ? r.message : list.length ? 'Pick yours.' : 'None found. Some cameras don’t announce themselves: type the address.';
        list.forEach((f) => finds.appendChild(vBtn(`${f.name || 'Camera'} · ${f.host}`, 'Use this one', () => { host.value = f.host; kind = L.kindOf(f); make.value = kind; make.dispatchEvent(new Event('change')); }, 'vd-mini')));
      }, 'vd-mini');
      const save = vBtn('Save', 'Kairo connects to the camera', async () => {
        if (!host.value.trim()) { note.textContent = 'Type the camera’s address, or find it.'; host.focus(); return; }
        save.disabled = true;
        const name = inputs.find((x) => x.id === id)?.name || 'Camera';
        const r = await call('POST', '/config', L.withCamera(S.config, { id, name, kind, host: host.value.trim() }));
        save.disabled = false;
        if (!r.ok) { note.textContent = r.message; return; }
        took(r); close(); S.host.show(id);
      }, 'vd-mini vd-mini-primary');
      const fill = () => { const c = saved(id); host.value = c?.host || ''; if (c) { kind = c.kind; make.value = kind; make.dispatchEvent(new Event('change')); } off.hidden = !c; };
      const actions = vEl('div', 'vsrc-prop-actions');
      actions.append(find, off, save);
      box.append(note, finds, actions);
      fill();
      return box;
    });
  }

  // An input taken out of Kairo is no longer moved by it.
  async function forget(id) {
    if ((S.config.cameras || []).some((c) => c.id === id)) took(await call('POST', '/config', L.withoutCamera(S.config, id)));
  }

  window.KairoCameraControl = {
    // `host`: { preview(), tiles(), refresh(), show(id) } from the Director.
    start(host, frameBox) { S.host = host; mountPad(frameBox); load(); },
    stop() { mover.end(); Follow.unmount(); S.host = S.pad = S.box = S.unlocked = null; },
    box: mountBox, paint, forget, setUp: openCameraSetup,
    controls: (id) => (S.config.cameras || []).some((c) => c.id === id),
    onStatus(status) { S.status = status; Follow.onStatus(status); paint(); },
  };
})();
