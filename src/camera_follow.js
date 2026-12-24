// KAIRO — a camera that follows a person: click them on Preview. The decisions are in camera_follow_logic.js, the
// moving is the server's (docs/CAMERA_FOLLOW.md). While a camera follows, its picture is sent to the server on this
// computer, on Preview or not. Loaded only with the camera controls (video_director_boot.js).
'use strict';
(function () {
  const F = window.KairoFollowLogic;
  const S = { cameras: [], known: false, can: false, pumps: new Map(), seen: new Map(), box: null, catcher: null, outline: null, send: null };
  const followOf = (id) => S.cameras.find((c) => c.id === id)?.following || null;

  // ── The pictures ──
  const waiting = new Map();
  let timer = null, turn = 0;
  function later(f, ms) {
    if (!timer) {
      timer = new Worker('camera_follow_timer.js');
      timer.onmessage = (e) => { const g = waiting.get(e.data); waiting.delete(e.data); g?.(); };
    }
    waiting.set(++turn, f);
    timer.postMessage({ id: turn, ms });
  }
  // A small copy of the camera, shared with Preview (video_hub.js), so following opens no second capture.
  function pictures(id) {
    const video = document.createElement('video');
    video.muted = true; video.playsInline = true;
    const canvas = document.createElement('canvas');
    let release = null, closed = false;
    const close = () => { release?.(); release = null; video.srcObject = null; };
    async function open() {
      const source = videoSourceList().find((x) => x.id === id);
      const device = source && await window.KairoVideoHub.resolve(source);
      if (!device || closed) return;   // stopped while the camera was being found
      release = window.KairoVideoHub.lease(device, 'mid', (stream) => { video.srcObject = stream; video.play().catch(kairoLogFailure('camera-follow-play')); }, close);
    }
    async function take() {
      const track = video.srcObject?.getVideoTracks()[0];
      if (track && track.readyState === 'ended') close();   // the Director screen closed, and its cameras with it
      if (!release) await open();
      if (!video.videoWidth) return null;
      const w = Math.min(640, video.videoWidth), h = Math.round(w * video.videoHeight / video.videoWidth);
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
      canvas.getContext('2d').drawImage(video, 0, 0, w, h);
      return new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.85));
    }
    return { take, close: () => { closed = true; close(); } };
  }
  function startPump(id) {
    const from = pictures(id);
    const stop = F.pump({
      later,
      take: from.take,
      send: async (jpeg) => {
        const r = await fetch(`${SERVER}/api/video-control/cameras/${encodeURIComponent(id)}/picture`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: jpeg });
        const data = await r.json();
        if (!r.ok) window.kairoProblem?.(data.message, 'camera-follow');
        if (!r.ok || !data.following) { end(id); return false; }
        S.seen.set(id, data.seen.person);
        drawOutline();
        return true;
      },
    });
    S.pumps.set(id, () => { stop(); from.close(); });
  }
  function end(id) {
    S.pumps.get(id)?.(); S.pumps.delete(id); S.seen.delete(id);
    drawOutline();
  }

  function onStatus(status) {
    S.cameras = status.cameras || []; S.known = !!status.personKnown;
    for (const id of [...S.pumps.keys()]) if (!followOf(id)) end(id);
    for (const c of S.cameras) if (c.following && !S.pumps.has(c.id)) startPump(c.id);
  }

  // ── On Preview ──
  // Where the camera's whole picture is on Preview: its page is drawn at another size than its frame.
  function pictureOnPreview() {
    const frame = S.box?.querySelector('iframe');
    const layer = frame?.contentDocument?.getElementById('video-layer');
    const video = layer && [...layer.querySelectorAll('video')].filter((v) => v.videoWidth).pop();
    if (!video) return null;
    const v = video.getBoundingClientRect(), f = frame.getBoundingClientRect(), b = S.box.getBoundingClientRect();
    const k = f.width / frame.clientWidth;
    const box = { left: f.left - b.left - S.box.clientLeft + v.left * k, top: f.top - b.top - S.box.clientTop + v.top * k, width: v.width * k, height: v.height * k };
    return F.pictureIn(box, video.videoWidth, video.videoHeight, frame.contentWindow.getComputedStyle(video).objectFit);
  }
  function mount(box, send) {
    S.box = box; S.send = send;
    S.catcher = vEl('div', 'cf-catch'); S.catcher.hidden = true;
    S.catcher.title = 'Click a person: the camera follows them';
    S.outline = vEl('div', 'cf-outline'); S.outline.hidden = true;
    S.catcher.addEventListener('click', (e) => {
      const b = S.catcher.getBoundingClientRect();
      const at = F.shareOf(e.clientX - b.left, e.clientY - b.top, pictureOnPreview());
      if (at && S.on) S.send(S.on, { action: 'follow', at, ...(followOf(S.on) ? { size: followOf(S.on).size } : {}) });
    });
    box.append(S.outline, S.catcher);
  }
  function drawOutline() {
    if (!S.outline) return;
    const person = S.on && S.seen.get(S.on);
    const pic = person && pictureOnPreview();
    S.outline.hidden = !pic;
    if (!pic) return;
    for (const [k, v] of Object.entries(F.boxOf(person, pic))) S.outline.style[k] = `${v}px`;
  }

  // `on`: the camera on Preview, when Kairo controls it; `may`: it may be moved now.
  function paint(on, may) {
    if (!S.catcher) return;
    S.on = on;
    S.catcher.hidden = !(S.can && on && may);
    drawOutline();
  }

  // Under the cameras, above the shots.
  function section(on, may) {
    const follow = followOf(on);
    if (!follow && !(S.can && may)) return null;
    const box = vEl('div', 'cf-section');
    if (!follow) { box.append(vEl('p', 'cc-line', 'Click a person on Preview and the camera follows them.')); return box; }
    box.append(vEl('p', 'cc-line', F.words(follow)));
    const row = vEl('div', 'cc-shots');
    row.setAttribute('role', 'group'); row.setAttribute('aria-label', 'Framing');
    for (const [size, name] of F.SIZES) {
      const b = vBtn(name, `Frame them: ${name.toLowerCase()}`, () => S.send(on, { action: 'follow-size', size }), `vd-mini cc-shot${follow.size === size ? ' is-on' : ''}`);
      b.setAttribute('aria-pressed', String(follow.size === size));
      row.append(b);
    }
    const act = vEl('div', 'cc-shots');
    act.append(vBtn('Stop following', 'The camera stays where it is', () => S.send(on, { action: 'stop-following' }), 'vd-mini'));
    const keep = vBtn('This is the preacher', 'A part of the service set to follow the preacher finds this person, until Kairo closes', () => S.send(on, { action: 'remember-person' }), 'vd-mini');
    keep.disabled = follow.phase !== 'following';
    act.append(keep);
    box.append(row, act);
    if (S.known) box.append(vEl('p', 'cc-line', 'Kairo knows the preacher.'));
    return box;
  }

  // With video off no picture comes in: nothing may be left following.
  onDirectorChange((d) => { if (d.reason === 'stopped' && S.pumps.size) fetch(`${SERVER}/api/video-control/stop`, { method: 'POST' }).catch(kairoLogFailure('camera-follow-stop')); });

  window.KairoCameraFollow = {
    mount, paint, section, onStatus,
    available(yes) { S.can = yes; },
    // What the box shows depends on it (camera_control.js redraws only on a change).
    state: (id) => [S.can, S.known, followOf(id)],
    unmount() { S.box = S.catcher = S.outline = S.send = S.on = null; },
  };
})();
