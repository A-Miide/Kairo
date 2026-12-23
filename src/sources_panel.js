// KAIRO — Video Sources: cameras, capture cards and named placeholders for
// live video input.
//
// A Settings page: every configured input as a row (name, device, size, rate,
// on/off, reorder, remove) with one add flow below it, and which source is
// live on each output. The same add flow opens as a small panel on the
// Director screen. Pure list logic lives in
// video_sources.js. The display windows open the devices themselves
// (display_video.js); this file only holds a device open to draw previews
// while the Sources pane is showing, so a camera is not kept busy otherwise.
//
// Persistence: settings.videoSources [{id, name, deviceId, label, width,
// height, fps, enabled}] and settings.videoLive {[outputId]: sourceId|null}, saved and
// mirrored for the display windows by KairoCameras (settings_store.js), the one owner of
// the camera list.
// Lazy-loaded by video_director_boot.js only while Video director mode is on;
// startVideoSources() builds the pane and stopVideoSources() removes it again.
'use strict';

const VSRC = window.KairoVideoSources;
VSRC.setSourceList(() => videoSourceList());   // the inputs' own list: a name match never takes another input's device
const videoState = {
  devices: [],          // videoinput MediaDeviceInfo list
  blind: false,         // devices listed but unlabelled: camera access not granted yet
  error: '',            // last permission/detect problem, in operator words
  selectedId: null,
  leases: [],           // hub leases held by the thumbnails now drawn
  visible: false,
  root: null,
  built: false,
};

function videoSourceList() {
  const list = VSRC.normalizeSources(settings.videoSources);
  settings.videoSources = list;
  return list;
}
// Outputs that can take video in Phase 1: display windows and Monitors.
function videoOutputs() {
  // The display chosen for the multiview carries no output of its own.
  const mv = isDirectorOn() ? settings.videoMultiview : '';
  return displayOutputs().filter(d => d.id !== mv).map(d => ({ id: d.id, name: d.name, monitor: d.kind === 'monitor' }));
}
function videoLiveMap() {
  return VSRC.normalizeLive(settings.videoLive, videoSourceList(), videoOutputs().map(o => o.id));
}

// What display windows read: the source list and the live map.
function publishVideoState() {
  KairoCameras.mirror(videoSourceList(), videoLiveMap());
}

function saveVideoSources(list) {
  settings.videoSources = list;
  // A removed source drops out of every output.
  KairoCameras.save(list, videoLiveMap());
  renderVideoSources();
}

function setVideoLiveFor(outputIds, sourceId) {
  KairoCameras.saveLive(VSRC.setLive(videoLiveMap(), outputIds, sourceId));
  renderVideoSources();
}

// ── Devices and previews ───────────────────────────────────────────────────
async function refreshVideoDevices(askPermission) {
  videoState.error = '';
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
    videoState.error = 'This window cannot use cameras.';
    return;
  }
  const probe = async () => {
    // Labels (and every real camera beyond one blank entry) stay hidden until camera access
    // has been allowed once.
    videoState.asked = true;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      s.getTracks().forEach(t => t.stop());
    } catch (err) {
      videoState.error = VSRC.describeCaptureError(err);
      logVideoProblem('camera-access', err);
    }
  };
  if (askPermission) await probe();
  const list = async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      videoState.devices = all.filter(d => d.kind === 'videoinput');
      videoState.blind = videoState.devices.some(d => !d.label);
    } catch (err) {
      videoState.error = 'The device list could not be read.';
      logVideoProblem('device-list', err);
    }
  };
  await list();
  // The first look in a session asks for access by itself: otherwise a built-in camera
  // (FaceTime HD) only shows up after Detect devices, which nothing pointed to.
  if (videoState.blind && !videoState.asked && !askPermission) { await probe(); await list(); }
  // Nameless devices are WebKit's stand-in for cameras it won't name yet, not inputs.
  if (videoState.blind && !videoState.error) videoState.devices = videoState.devices.filter(d => d.label || d.deviceId);
}

// Camera trouble goes to the debug log (databases/debug.log), so it can be looked at later.
function logVideoProblem(what, err) {
  window.kairoLog('video-problem', { what, name: err && err.name, message: String(err && err.message || err).slice(0, 300) });
}

// Thumbnails and the properties preview take their stream from the hub: one
// low-rate capture per device, shared with the director's Preview and Program.
function releaseAllPreviews() {
  videoState.leases.forEach(release => release());
  videoState.leases = [];
}
function attachVideoPreview(el, deviceId, statusEl) {
  const release = window.KairoVideoHub.lease(deviceId, 'thumb', (stream) => {
    if (!el.isConnected) return;
    el.srcObject = stream;
    el.play().catch(() => {});
    if (statusEl) statusEl.textContent = '';
  }, (err) => { if (statusEl) statusEl.textContent = VSRC.describeCaptureError(err); });
  videoState.leases.push(release);
}

// ── DOM helpers ────────────────────────────────────────────────────────────
// Global: video_director.js builds with it too.
function vEl(tag, cls, text) { return window.KairoUI.el(tag, cls, text); }
function vBtn(label, title, onClick, cls = 'modal-btn') {
  const b = vEl('button', cls, label);
  b.type = 'button';
  if (title) b.title = title;
  b.addEventListener('click', onClick);
  return b;
}
function vSelect(options, value, onChange) {
  const sel = vEl('select', 'setting-input');
  options.forEach(([v, l]) => sel.add(new Option(l, v, false, v === value)));
  sel.value = value;
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}
function sourceStatusText(src) {
  const st = VSRC.stateOf(src, videoState.devices);
  if (st === 'placeholder') return 'No device yet';
  if (st === 'missing') return 'Not connected';
  const res = src.width && src.height ? `${src.width} × ${src.height}` : 'Automatic size';
  return src.fps ? `${res} · ${src.fps} fps` : res;
}

// ── The pane ───────────────────────────────────────────────────────────────
function buildVideoPane() {
  const panes = document.getElementById('settings-panes');
  const nav = document.getElementById('settings-nav');
  if (!panes || !nav || videoState.built) return;
  videoState.built = true;

  const navBtn = vEl('button', 'settings-nav-item');
  navBtn.dataset.pane = 'sources';
  navBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="14" height="12" rx="2"/><path d="M16 10l6-3v10l-6-3z"/></svg><span>Video Sources</span>';
  const anchor = nav.querySelector('[data-pane="director"]') || nav.querySelector('[data-pane="outputs"]');
  anchor ? anchor.after(navBtn) : nav.appendChild(navBtn);

  const pane = vEl('section', 'settings-pane');
  pane.dataset.pane = 'sources';
  videoState.root = vEl('div', 'vsrc-root');
  pane.appendChild(videoState.root);
  panes.appendChild(pane);

  // Previews run only while this pane is on screen.
  videoState.observer = new IntersectionObserver(async (entries) => {
    const on = entries.some(e => e.isIntersecting);
    if (on === videoState.visible) return;
    videoState.visible = on;
    if (on) { await refreshVideoDevices(false); renderVideoSources(); }
    else releaseAllPreviews();
  });
  videoState.observer.observe(videoState.root);
  videoState.onDeviceChange = async () => {
    await refreshVideoDevices(false);
    renderVideoSources();
  };
  navigator.mediaDevices?.addEventListener?.('devicechange', videoState.onDeviceChange);
  // The window's web view does not always say when a camera is plugged in or allowed: the list is read
  // again when the window comes back to the front and every few seconds while Director mode is on, and the
  // board redraws when it changed. (A new camera used to show only after Director mode was switched off and on.)
  const devSig = () => videoState.devices.map(d => `${d.deviceId}|${d.label}`).join(',');
  let checking = false;
  videoState.recheck = async () => {
    if (checking || document.hidden || !videoState.built) return;
    checking = true;
    try { const before = devSig(); await refreshVideoDevices(false); if (devSig() !== before) renderVideoSources(); } finally { checking = false; }
  };
  videoState.recheckTimer = setInterval(videoState.recheck, 4000);
  window.addEventListener('focus', videoState.recheck);
  document.addEventListener('visibilitychange', videoState.recheck);
}

// ── Add flow: one input at a time, as a placeholder or from a detected device ──
// Used by the Video Sources page and by the small panel the Director screen
// opens, so inputs can be added one after another without leaving either.
videoState.addFlows = new Set();
videoState.dismissed = new Set();

// part: 'offer' shows only the offer to use a newly plugged-in device for a waiting placeholder;
// anything else is the whole add form.
function buildAddFlow(part) {
  const wrap = vEl('div', 'vsrc-add');
  const flow = { el: wrap, render };

  function render() {
    wrap.replaceChildren();
    const list = videoSourceList();
    const free = VSRC.freeDevices(list, videoState.devices);

    // Offer: a device appeared that a placeholder was waiting for.
    const waiting = list.filter(x => VSRC.stateOf(x, videoState.devices) === 'placeholder' && x.enabled !== false);
    outer: for (const src of waiting) for (const d of free) {
      if (videoState.dismissed.has(src.id + '|' + d.deviceId)) continue;
      const offer = vEl('div', 'vsrc-offer');
      offer.append(vEl('span', null, `Use ${d.label || 'this device'} for ${src.name}?`),
        vBtn('Use', 'Use this device for this input', () => saveVideoSources(VSRC.assignDevice(list, src.id, d)), 'vd-mini vd-mini-primary'),
        vBtn('Not now', 'Ask again later', () => { videoState.dismissed.add(src.id + '|' + d.deviceId); render(); }, 'vd-mini'));
      wrap.appendChild(offer);
      break outer;
    }

    if (part === 'offer') return;
    // Detected devices, each with its own Add.
    const head = vEl('div', 'vsrc-det-head');
    head.appendChild(vEl('span', 'vd-label', 'Detected devices'));
    head.appendChild(vBtn('Detect devices', 'Look for cameras and capture cards, and ask for camera access if needed', async () => {
      await refreshVideoDevices(true);
      renderVideoSources();
    }, 'vd-mini' + (videoState.devices.length ? '' : ' vd-mini-primary')));
    const addAllBtn = vBtn('Add all', 'Add an input for every detected device not used yet', () => saveVideoSources(VSRC.addAll(videoSourceList(), videoState.devices)), 'vd-mini');
    addAllBtn.disabled = !free.length;
    head.appendChild(addAllBtn);
    wrap.appendChild(head);
    if (videoState.error) wrap.appendChild(vEl('p', 'setting-hint vsrc-error', videoState.error));
    else if (videoState.blind) wrap.appendChild(vEl('p', 'setting-hint', 'Click Detect devices and allow camera access.'));
    const det = vEl('div', 'vsrc-det');
    if (!videoState.devices.length && !videoState.error && !videoState.blind) det.appendChild(vEl('p', 'setting-hint', 'No cameras found. Connect one, then click Detect devices.'));
    videoState.devices.forEach((d, i) => {
      const used = list.find(x => VSRC.resolveDevice(x, [d]) === d.deviceId);
      const r = vEl('div', 'vsrc-det-row' + (used ? ' is-added' : ''));
      r.appendChild(vEl('span', 'vsrc-det-name', d.label || `Camera ${i + 1}`));
      if (used) r.appendChild(vEl('span', 'vsrc-det-added', `Added as ${used.name}`));
      else r.appendChild(vBtn('Add', 'Add this device as an input', () => {
        const res = VSRC.addSource(videoSourceList(), d);
        videoState.selectedId = res.added.id;
        saveVideoSources(res.list);
      }, 'vd-mini'));
      det.appendChild(r);
    });
    wrap.appendChild(det);

    // No device yet: a name now, a device any time later.
    wrap.appendChild(vEl('span', 'vd-label', 'No camera connected yet?'));
    const row = vEl('div', 'vsrc-add-row');
    const name = vEl('input', 'setting-input'); name.type = 'text'; name.maxLength = 60;
    name.placeholder = 'Name it, e.g. Pulpit camera';
    name.setAttribute('aria-label', 'Name for the new input');
    const add = () => {
      const r = VSRC.addSource(videoSourceList(), null, { name: name.value });
      videoState.selectedId = r.added.id;
      name.value = '';
      saveVideoSources(r.list);
    };
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    row.append(name, vBtn('+ Add input', 'Add an input with this name. Choose its device now or later.', add, 'modal-btn secondary'));
    wrap.appendChild(row);
  }
  videoState.addFlows.add(flow);
  render();
  return flow;
}

// Every open floating panel, so leaving Director mode can close them all.
const videoPanelClosers = new Set();
window.KairoVideoPanels = { closeAll() { [...videoPanelClosers].forEach(c => { try { c(); } catch (e) { kairoLogFailure('video-panel-close')(e); } }); } };

// A small floating panel for the Director screen (and the device picker).
function openVideoPanel(anchor, title, build) {
  document.querySelectorAll('.vd-add-panel').forEach(p => p.remove());
  const panel = vEl('div', 'vd-add-panel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', title);
  const head = vEl('div', 'vd-add-head');
  head.appendChild(vEl('span', 'vd-add-title', title));
  const flows = [];
  const close = () => {
    videoPanelClosers.delete(close);
    panel.remove();
    flows.forEach(f => videoState.addFlows.delete(f));
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('keydown', esc, true);
    try { if (anchor && anchor.isConnected) anchor.focus(); } catch {}   // focus goes back to what opened it
  };
  const outside = (e) => { if (!panel.contains(e.target) && !(anchor && anchor.contains(e.target))) close(); };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };   // the Director's own Esc (clear staging) must not also fire
  head.appendChild(vBtn('Close', 'Close', close, 'vd-mini'));
  panel.appendChild(head);
  const body = build(close, (f) => flows.push(f));
  panel.appendChild(body);
  document.body.appendChild(panel);
  const r = anchor ? anchor.getBoundingClientRect() : { left: 40, top: 80, bottom: 80 };
  const w = 340;
  panel.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + 'px';
  const h = panel.offsetHeight;
  panel.style.top = Math.max(8, Math.min(window.innerHeight - h - 8, r.top - h - 6 > 8 ? r.top - h - 6 : r.bottom + 6)) + 'px';
  document.addEventListener('mousedown', outside, true);
  document.addEventListener('keydown', esc, true);
  videoPanelClosers.add(close);
  // Keyboard users land inside the panel: the first control after Close.
  const controls = panel.querySelectorAll('button:not(:disabled), input, select');
  const first = controls[1] || controls[0];
  if (first) try { first.focus({ preventScroll: true }); } catch {}
  return close;
}

// The Director screen's "+": the same add flow in a small panel.
function openAddInputPanel(anchor) {
  openVideoPanel(anchor, 'Add input', (close, track) => { const f = buildAddFlow(); track(f); return f.el; });
}

// Click on an input with no device: choose one for it.
function openDevicePicker(sourceId, anchor) {
  const src = videoSourceList().find(x => x.id === sourceId);
  if (!src) return;
  openVideoPanel(anchor, `Choose a device for ${src.name}`, (close) => {
    const box = vEl('div', 'vsrc-det');
    const draw = () => {
      box.replaceChildren();
      const list = videoSourceList();
      const free = VSRC.freeDevices(list, videoState.devices);
      if (!free.length) {
        box.appendChild(vEl('p', 'setting-hint', 'No free devices found. Connect one, then detect again.'));
        box.appendChild(vBtn('Detect devices', 'Look for cameras and capture cards', async () => { await refreshVideoDevices(true); draw(); }, 'vd-mini'));
      }
      free.forEach((d, i) => {
        const r = vEl('div', 'vsrc-det-row');
        r.appendChild(vEl('span', 'vsrc-det-name', d.label || `Camera ${i + 1}`));
        r.appendChild(vBtn('Use', `Use this device for ${src.name}`, () => { saveVideoSources(VSRC.assignDevice(videoSourceList(), sourceId, d)); close(); }, 'vd-mini vd-mini-primary'));
        box.appendChild(r);
      });
    };
    draw();
    return box;
  });
}

// Manage (Director screen): every input in an overlay over the board, not in Settings (owner,
// 2026-10-17). The Video Sources page's own rendering, into the overlay's container: add, rename,
// device, resolution, frame rate, on/off, order, remove, the live look, and which input is live
// on each output. Closing puts the page's container back and lets go of the previews.
// `prefs` (optional): the caller's own switches, shown above the list.
function openCameraManager(anchor, prefs) {
  document.querySelectorAll('.vd-cam-modal').forEach(m => m.remove());
  const back = vEl('div', 'vd-cam-modal');
  const card = vEl('div', 'vd-cam-card');
  card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-label', 'Cameras and inputs');
  const head = vEl('div', 'vd-cam-head');
  head.appendChild(vEl('span', 'vd-cam-title', 'Cameras and inputs'));
  const body = vEl('div', 'vsrc-root');
  const prev = { root: videoState.root, visible: videoState.visible };
  const close = () => {
    videoPanelClosers.delete(close);
    document.removeEventListener('keydown', esc, true);
    back.remove();
    releaseAllPreviews();
    videoState.root = prev.root; videoState.visible = prev.visible;
    if (prev.root && prev.visible) renderVideoSources();
    try { if (anchor && anchor.isConnected) anchor.focus(); } catch {}
  };
  const esc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
  const done = vBtn('Done', 'Close', close, 'vd-mini vd-mini-primary');
  head.appendChild(done);
  card.append(head);
  if (prefs) card.append(prefs);
  card.append(body);
  back.appendChild(card);
  back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
  document.body.appendChild(back);
  videoState.root = body; videoState.visible = true;
  renderVideoSources();
  refreshVideoDevices(false).then(() => { if (back.isConnected) renderVideoSources(); });
  document.addEventListener('keydown', esc, true);
  videoPanelClosers.add(close);
  try { done.focus({ preventScroll: true }); } catch {}
  return close;
}

// Right-click on an input in Director mode: its settings in a small panel, the same ones as
// on the Video Sources page (name, on/off, device, resolution, frame rate, remove).
function openInputSettings(sourceId, anchor) {
  const src0 = videoSourceList().find(x => x.id === sourceId);
  if (!src0) return;
  openVideoPanel(anchor, `${src0.name} settings`, (close) => {
    const box = vEl('div', 'vsrc-det vsrc-props');
    const src = () => videoSourceList().find(x => x.id === sourceId) || src0;
    const field = (label, control) => { const r = vEl('label', 'vsrc-prop'); r.append(vEl('span', 'vsrc-prop-label', label), control); box.appendChild(r); };

    const name = vEl('input', 'setting-input vsrc-name'); name.type = 'text'; name.value = src().name; name.maxLength = 60;
    name.addEventListener('change', () => saveVideoSources(VSRC.renameSource(videoSourceList(), sourceId, name.value)));
    field('Name', name);

    const devices = videoState.devices;
    const st = VSRC.stateOf(src(), devices);
    const devOpts = [['', 'No device yet']].concat(devices.map((d, k) => [d.deviceId, d.label || `Camera ${k + 1}`]));
    if (st === 'missing') devOpts.push(['__gone', `${src().label || 'Saved device'} (not connected)`]);
    const dev = vSelect(devOpts, st === 'missing' ? '__gone' : (VSRC.resolveDevice(src(), devices) || ''), (v) => {
      if (v === '__gone') return;
      saveVideoSources(VSRC.assignDevice(videoSourceList(), sourceId, devices.find(x => x.deviceId === v) || null));
    });
    field('Device', dev);

    const resValue = `${src().width}x${src().height}`;
    const resOpts = VSRC.RESOLUTIONS.map(r => [r.value, r.label]);
    field('Resolution', vSelect(resOpts, resOpts.some(o => o[0] === resValue) ? resValue : '0x0', (v) => {
      const r = VSRC.RESOLUTIONS.find(x => x.value === v);
      saveVideoSources(VSRC.updateSource(videoSourceList(), sourceId, { width: r.width, height: r.height }));
    }));
    field('Frame rate', vSelect(VSRC.FPS_OPTIONS.map(f => [String(f), f ? `${f} fps` : 'Automatic rate']), String(src().fps), (v) => {
      saveVideoSources(VSRC.updateSource(videoSourceList(), sourceId, { fps: Number(v) }));
    }));

    // A key of its own for this input: press it to put the input on air (Shift+key stages it on Preview).
    const keyBtn = vBtn('', 'Click, then press the key to use. Backspace removes it.', () => {}, 'setting-input vsrc-key-btn');
    const keyNote = vEl('p', 'setting-hint vsrc-key-note', 'Putting this input on air with one key: 1–9 already do it by place. Shift+key stages it on Preview.');
    const paintKey = () => { keyBtn.textContent = src().key ? src().key.toUpperCase() : 'None'; keyBtn.classList.remove('is-listening'); };
    keyBtn.addEventListener('click', () => {
      keyBtn.textContent = 'Press a key…'; keyBtn.classList.add('is-listening');
      const onKeyDown = (e) => {
        e.preventDefault(); e.stopPropagation();
        document.removeEventListener('keydown', onKeyDown, true);
        if (e.key === 'Escape') { paintKey(); return; }
        if (e.key === 'Backspace' || e.key === 'Delete') { saveVideoSources(VSRC.updateSource(videoSourceList(), sourceId, { key: '' })); paintKey(); keyNote.textContent = 'No key for this input.'; return; }
        const k = VSRC.keyName(e.key);
        if (!k) { paintKey(); keyNote.textContent = 'That key has another job (Space, Enter, Esc, arrows). Pick a letter, a number or F1–F12.'; return; }
        const other = videoSourceList().find(x => x.id !== sourceId && x.key && x.key.toLowerCase() === k.toLowerCase());
        if (other) { paintKey(); keyNote.textContent = `${k.toUpperCase()} is already ${other.name}'s key.`; return; }
        saveVideoSources(VSRC.updateSource(videoSourceList(), sourceId, { key: k }));
        paintKey(); keyNote.textContent = `${k.toUpperCase()} puts this input on air. Shift+${k.toUpperCase()} stages it on Preview.`;
      };
      document.addEventListener('keydown', onKeyDown, true);
    });
    paintKey();
    field('Key', keyBtn);
    box.appendChild(keyNote);

    if (window.KairoCameraControl) field('Movement', vBtn(KairoCameraControl.controls(sourceId) ? 'Change…' : 'Set up…', 'Pan, tilt, zoom and saved shots, for a PTZ camera', () => { close(); KairoCameraControl.setUp(sourceId, anchor); }, 'vd-mini'));

    const actions = vEl('div', 'vsrc-prop-actions');
    actions.appendChild(vBtn('Switch off', 'Hide this input in Director mode (it goes off air)', () => {
      saveVideoSources(VSRC.setEnabled(videoSourceList(), sourceId, false));
      const live = videoLiveMap(); const ids = Object.keys(live).filter(k => live[k] === sourceId);
      if (ids.length) setVideoLiveFor(ids, null);
      close();
    }, 'vd-mini'));
    actions.appendChild(vBtn('Remove', `Remove ${src().name}`, () => { saveVideoSources(VSRC.removeSource(videoSourceList(), sourceId)); window.KairoCameraControl?.forget(sourceId); close(); }, 'vd-mini vsrc-remove'));
    box.appendChild(actions);
    return box;
  });
}

// ── The Video Sources page ────────────────────────────────────────────────
function renderVideoSources() {
  if (window.KairoVideoDirector) window.KairoVideoDirector.refresh();
  videoState.addFlows.forEach(f => f.render());
  const root = videoState.root;
  if (!root) return;
  const sources = videoSourceList();
  if (!sources.some(s => s.id === videoState.selectedId)) videoState.selectedId = null;
  root.replaceChildren();
  // Re-rendering takes new leases before the old ones go, so the hub keeps the open camera across the redraw.
  const old = videoState.leases;
  videoState.leases = [];

  const sec = vEl('div', 'settings-section');
  // The title, and Add at the top right: its own small panel (name, or a detected device).
  const titleRow = vEl('div', 'vsrc-title-row');
  titleRow.appendChild(vEl('div', 'settings-section-label', 'Video Sources'));
  const addTop = vBtn('+ Add', 'Add a camera or capture card, or a named placeholder for one that is not connected yet', () => openAddInputPanel(addTop), 'vd-mini vd-mini-primary');
  titleRow.appendChild(addTop);
  sec.appendChild(titleRow);
  sec.appendChild(vEl('p', 'setting-hint', 'Add every camera and capture card you use, or a named placeholder for one that is not connected yet.'));

  // Every configured input, one row each.
  const listEl = vEl('div', 'vsrc-inputs');
  listEl.setAttribute('role', 'list');
  sources.forEach((src, i) => {
    const st = VSRC.stateOf(src, videoState.devices);
    const row = vEl('div', 'vsrc-input' + (st !== 'ready' ? ' is-empty' : '') + (src.enabled === false ? ' is-off' : '') + (src.id === videoState.selectedId ? ' is-sel' : ''));
    row.setAttribute('role', 'listitem');
    const top = vEl('div', 'vsrc-input-top');
    const name = vEl('input', 'setting-input vsrc-name'); name.type = 'text'; name.value = src.name; name.maxLength = 60;
    name.setAttribute('aria-label', 'Input name');
    name.addEventListener('change', () => saveVideoSources(VSRC.renameSource(videoSourceList(), src.id, name.value)));
    const sw = vEl('label', 'output-toggle');
    sw.title = src.enabled === false ? 'Switched off: not shown in Director mode' : 'On: shown in Director mode';
    const cb = vEl('input'); cb.type = 'checkbox'; cb.checked = src.enabled !== false; cb.setAttribute('aria-label', `${src.name} on or off`);
    cb.addEventListener('change', () => {
      saveVideoSources(VSRC.setEnabled(videoSourceList(), src.id, cb.checked));
      // An input switched off while it is on air goes to no video.
      if (!cb.checked) { const live = videoLiveMap(); const ids = Object.keys(live).filter(k => live[k] === src.id); if (ids.length) setVideoLiveFor(ids, null); }
    });
    sw.append(cb, vEl('span', 'output-toggle-track'));
    const rm = vBtn('', `Remove ${src.name}`, () => { saveVideoSources(VSRC.removeSource(videoSourceList(), src.id)); window.KairoCameraControl?.forget(src.id); }, 'vsrc-trash');
    rm.setAttribute('aria-label', `Remove ${src.name}`);
    rm.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>';
    top.append(name, sw, rm);

    const sub = vEl('div', 'vsrc-input-sub');
    // Device: every detected one, or none.
    const devOpts = [['', 'No device yet']].concat(videoState.devices.map((d, k) => [d.deviceId, d.label || `Camera ${k + 1}`]));
    const cur = VSRC.resolveDevice(src, videoState.devices) || '';
    if (st === 'missing') devOpts.push(['__gone', `${src.label || 'Saved device'} (not connected)`]);
    const dev = vSelect(devOpts, st === 'missing' ? '__gone' : cur, (v) => {
      if (v === '__gone') return;
      const d = videoState.devices.find(x => x.deviceId === v);
      saveVideoSources(VSRC.assignDevice(videoSourceList(), src.id, d || null));
    });
    dev.setAttribute('aria-label', `Device for ${src.name}`);
    const resValue = `${src.width}x${src.height}`;
    const resOpts = VSRC.RESOLUTIONS.map(r => [r.value, r.label]);
    const res = vSelect(resOpts, resOpts.some(o => o[0] === resValue) ? resValue : '0x0', (v) => {
      const r = VSRC.RESOLUTIONS.find(x => x.value === v);
      saveVideoSources(VSRC.updateSource(videoSourceList(), src.id, { width: r.width, height: r.height }));
    });
    res.setAttribute('aria-label', `Resolution for ${src.name}`);
    const fps = vSelect(VSRC.FPS_OPTIONS.map(f => [String(f), f ? `${f} fps` : 'Automatic rate']), String(src.fps), (v) => {
      saveVideoSources(VSRC.updateSource(videoSourceList(), src.id, { fps: Number(v) }));
    });
    fps.setAttribute('aria-label', `Frame rate for ${src.name}`);
    sub.append(dev, res, fps);

    const status = vEl('div', 'vsrc-input-status', sourceStatusText(src));
    row.append(top, sub, status);
    // The selected input shows a live look (one camera at a time).
    row.addEventListener('click', (e) => {
      if (e.target.closest('input,select,button,label')) return;
      videoState.selectedId = videoState.selectedId === src.id ? null : src.id;
      renderVideoSources();
    });
    if (src.id === videoState.selectedId) {
      const box = vEl('div', 'vsrc-preview');
      const v = vEl('video'); v.muted = true; v.playsInline = true; v.setAttribute('aria-label', `Preview of ${src.name}`);
      const msg = vEl('span', 'vsrc-thumb-msg');
      box.append(v, msg);
      row.appendChild(box);
      const id = VSRC.resolveDevice(src, videoState.devices);
      if (id && videoState.visible && src.enabled !== false) attachVideoPreview(v, id, msg);
      else msg.textContent = st === 'placeholder' ? 'No device yet' : st === 'missing' ? 'Not connected' : '';
    }
    listEl.appendChild(row);
  });
  if (!sources.length) listEl.appendChild(vEl('p', 'setting-hint vsrc-empty', 'No inputs yet. Add one below.'));
  sec.appendChild(listEl);

  // A device plugged in that a placeholder was waiting for: offered here.
  if (videoState.pageFlow) videoState.addFlows.delete(videoState.pageFlow);   // the form of the last redraw is gone
  const flow = buildAddFlow('offer');
  videoState.pageFlow = flow;
  sec.appendChild(flow.el);
  root.appendChild(sec);

  // What goes out on a screen is set in Room → Screens → that screen → Content (Video input), and the
  // Director takes a camera live. Neither is repeated here.
  old.forEach(release => release());
}

// Called by setOutputLayer (app_outputs.js) when a Video input box changes.
function onVideoLayerChanged() { if (window.KairoVideoDirector) window.KairoVideoDirector.refresh(); if (videoState.visible) renderVideoSources(); }

async function startVideoSources() {
  buildVideoPane();
  videoSourceList();
  settings.videoLive = videoLiveMap();
  publishVideoState();
  await refreshVideoDevices(false);
  renderVideoSources();
}

// Mode off: take the pane and every capture away again.
function stopVideoSources() {
  videoState.observer?.disconnect();
  navigator.mediaDevices?.removeEventListener?.('devicechange', videoState.onDeviceChange);
  clearInterval(videoState.recheckTimer); videoState.recheckTimer = null;
  window.removeEventListener('focus', videoState.recheck);
  document.removeEventListener('visibilitychange', videoState.recheck);
  releaseAllPreviews();
  videoState.root?.closest('.settings-pane')?.remove();
  document.querySelector('#settings-nav .settings-nav-item[data-pane="sources"]')?.remove();
  if (document.querySelector('.settings-pane.active') == null && typeof showFirstSettingsPane === 'function') showFirstSettingsPane();
  videoState.root = null;
  videoState.built = false;
  videoState.visible = false;
  videoState.addFlows.clear();
  videoState.pageFlow = null;
}
