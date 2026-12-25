// KAIRO — Director: auto framing, a PTZ camera that keeps a person in the picture.
//
// Two places, both about the camera on Preview: the person to click is on the Preview picture, and the framing is under
// the cameras in Inputs. A camera set up for it carries a mark on its tile. The following is camera_follow.js, the
// decisions are in camera_control_logic.js, the engine and its safeguards on the server (docs/VIDEO_CONTROL.md).
'use strict';
(function () {
  const L = window.KairoCameraLogic, Follow = window.KairoCameraFollow;
  const S = { status: { cameras: [] }, config: { cameras: [] }, host: null, lock: null, box: null, unlocked: null, note: '', noteTimer: null };
  const mark = (size) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><circle cx="12" cy="10" r="2.2"/><path d="M8 16.5a4 4 0 0 1 8 0"/></svg>`;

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

  async function send(id, order) {
    const live = now().live && now().on?.id === id;
    const r = await call('POST', `/cameras/${encodeURIComponent(id)}`, live ? { ...order, allowLive: true } : order);
    if (!r.ok) say(r.message);
  }

  // On the Preview picture. The page inside stays as it is; these sit over it.
  function mountPreview(frameBox) {
    S.lock = vBtn('', 'This camera is on a screen now: everyone sees it move', () => { S.unlocked = now().on?.id || null; paint(); }, 'cc-lock');
    S.lock.hidden = true;
    Follow.mount(frameBox, send);
    frameBox.append(S.lock);
  }

  // Under the cameras in Inputs.
  function mountBox() { S.box = vEl('div', 'cc-box'); S.box.hidden = true; return S.box; }

  function paintBox(v) {
    const key = JSON.stringify([v.kind, v.on?.id, v.on?.name, v.live, v.cam?.online, S.note, Follow.state(v.on?.id)]);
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
      head.append(vEl('span', 'cc-title', 'Auto framing'), x);
      S.box.appendChild(head);
      line('A PTZ camera keeps a person in the picture.');
      S.box.appendChild(setUp('Set up a camera'));
      return;
    }
    if (v.kind === 'pick') {
      const p = line('Click a camera marked ');
      const m = vEl('span', 'cc-mark-in'); m.innerHTML = mark(11);
      p.append(m, ' for auto framing.');
      return;
    }
    if (v.kind === 'away') {
      line(v.cam.online ? `${v.on.name} is being moved by another controller.` : `${v.on.name} isn’t answering. Kairo keeps trying.`);
      S.box.appendChild(setUp('Check its address'));
      return;
    }
    S.box.appendChild(vEl('span', 'cc-title', `${v.on.name}: auto framing`));
    const follow = Follow.section(v.on.id, v.kind === 'ready');
    if (follow) S.box.appendChild(follow); else line('Live now. Unlock it on Preview to frame someone.');
    if (S.note) line(S.note);
  }

  function paint() {
    if (!S.host || !S.lock) return;
    const v = viewNow();
    S.lock.hidden = v.kind !== 'locked';
    if (v.kind === 'locked') S.lock.textContent = `${v.on.name} is live. Move it anyway`;
    Follow.paint(v.cam?.control ? v.on.id : null, v.kind === 'ready');
    paintBox(v);
    const can = new Set((S.status.cameras || []).map((c) => c.id));
    S.host.tiles().forEach(([id, tile]) => {
      const has = tile.querySelector('.cc-mark');
      if (can.has(id) === !!has) return;
      if (has) { has.remove(); return; }
      const m = vEl('span', 'cc-mark'); m.innerHTML = mark(12);
      m.setAttribute('role', 'img'); m.setAttribute('aria-label', 'Set up for auto framing');
      tile.appendChild(m);
    });
  }

  // ── Setting a camera up ──
  function openCameraSetup(sourceId, anchor) {
    const inputs = videoSourceList().filter((x) => x.enabled !== false);
    openVideoPanel(anchor, 'Auto framing', (close) => {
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
      const off = vBtn('Turn off', 'Kairo stops moving this camera', async () => {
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
    start(host, frameBox) { S.host = host; mountPreview(frameBox); load(); },
    stop() { Follow.unmount(); S.host = S.lock = S.box = S.unlocked = null; },
    box: mountBox, paint, forget, setUp: openCameraSetup,
    controls: (id) => (S.config.cameras || []).some((c) => c.id === id),
    onStatus(status) { S.status = status; Follow.onStatus(status); paint(); },
  };
})();
