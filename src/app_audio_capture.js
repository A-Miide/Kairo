'use strict';

// ── Listening / Audio ──────────────────────────────────────────────────────
listenBtn?.addEventListener('click', async () => {
  // While connecting (a model loading) the button stops too: the start is given up.
  if (isListening || _startingListening) {
    await stopListening();
  } else {
    await startListening();
  }
});

// Both engines use the same client-side audio capture: PCM16 over the
// existing WebSocket. Only the body of /api/start-listening differs —
// the server uses `engine` to choose between Deepgram (cloud) and the
// offline (sherpa-onnx, on-device) engine.
// ── Audio capture ──────────────────────────────────────────────────────────
// Frames go to the local server over the app socket. While that socket is
// reconnecting they are held (~20s) and sent the moment it reopens — the
// server keeps the Deepgram session up the whole time, so a socket hiccup no
// longer drops what was said.
const PENDING_AUDIO_MAX_FRAMES = 16 * 20;   // 1024-sample frames at 16 kHz
let pendingAudioFrames = [];
function sendAudioFrame(buf) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    if (pendingAudioFrames.length) flushPendingAudio();
    ws.send(buf);
  } else if (isListening) {
    pendingAudioFrames.push(buf);
    if (pendingAudioFrames.length > PENDING_AUDIO_MAX_FRAMES) pendingAudioFrames.shift();
  }
}
function flushPendingAudio() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const frames = pendingAudioFrames; pendingAudioFrames = [];
  for (const f of frames) ws.send(f);
}

// Virtual/loopback inputs (BlackHole and friends) output exact digital
// silence whenever nothing is playing — for them "all zeros" is normal, not a
// dead device, and must never trigger a rebuild or a fallback to another mic.
const VIRTUAL_INPUT_RE = /blackhole|loopback|soundflower|vb-?cable|virtual|aggregate|ishowu/i;
// Pure digital loopbacks, with nothing analog in the path: no hiss for the
// level control to raise, so it may go further for them (audio_level.js).
// Narrower than the above: an aggregate or "virtual" device can include a mic.
const LOOPBACK_INPUT_RE = /blackhole|loopback|soundflower|vb-?cable|ishowu/i;
function captureIsVirtualInput() {
  return VIRTUAL_INPUT_RE.test(mediaStream?.getAudioTracks?.()[0]?.label || '');
}

// ── Input level, in Settings → Audio ───────────────────────────────────────
// What the selected input is delivering: its raw level (before the automatic
// level control, audio_level.js) on a dB scale so ordinary speech sits
// mid-bar, and a one-line verdict. While listening it reads the live capture;
// with Settings open on Audio and not listening, it previews the selected
// input on its own, so the feed can be checked before a service.
const inputLevel = { recent: [], clippedAt: 0, gain: null, meterPeak: 0, wavePeak: 0 };
function noteInputLevel(peak, clipped, gain) {
  const now = Date.now();
  inputLevel.recent.push({ at: now, peak });
  while (inputLevel.recent.length && inputLevel.recent[0].at < now - 3000) inputLevel.recent.shift();
  if (clipped) inputLevel.clippedAt = now;
  inputLevel.gain = gain;
  if (peak > inputLevel.meterPeak) inputLevel.meterPeak = peak;
  if (peak > inputLevel.wavePeak) inputLevel.wavePeak = peak;
}
// The first-run tour's microphone step draws the same meter (its own copy of the markup), over Settings if both are open.
const tourListeningStep = () => !!document.querySelector('#first-run-modal:not(.hidden) .onboarding-step[data-step="1"]:not(.hidden)');
setInterval(() => {
  const inTour = tourListeningStep();
  const wrap = document.getElementById(inTour ? 'ob-input-level' : 'input-level');
  if (!wrap || (!inTour && settingsModal?.classList.contains('hidden'))) { inputLevel.meterPeak = 0; return; }
  const bar = wrap.querySelector('.input-level-meter i');
  const status = wrap.querySelector('.input-level-status');
  const dbText = wrap.querySelector('.input-level-db');
  if (!isListening && !inputPreview?.ctx && !inputPreview?.live) {
    bar.style.width = '0%';
    if (dbText) dbText.textContent = '';
    wrap.dataset.state = 'idle';
    status.textContent = inputPreviewFailed ? 'This input isn’t available' : '';
    return;
  }
  const p = Math.min(1, inputLevel.meterPeak);
  inputLevel.meterPeak = 0;
  const db = p > 0 ? 20 * Math.log10(p) : -90;
  bar.style.width = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`;
  // The same level as a number: the loudest point of the last second (the bar flickers at 10 a second).
  if (dbText) {
    inputLevel.dbHold = inputLevel.dbHold || [];
    inputLevel.dbHold.push(p); if (inputLevel.dbHold.length > 10) inputLevel.dbHold.shift();
    const held = Math.max(...inputLevel.dbHold);
    dbText.textContent = held > 0.001 ? `${Math.round(20 * Math.log10(held))} dB` : '−∞ dB';
  }
  const recentPeak = inputLevel.recent.reduce((m, x) => Math.max(m, x.peak), 0);
  const verdict = window.KairoLevel.describeLevel({
    peak: recentPeak, clipped: Date.now() - inputLevel.clippedAt < 2000, gain: inputLevel.gain,
  });
  wrap.dataset.state = verdict.state;
  status.textContent = verdict.text;
}, 100);

// The Start Listening button shows the input level as a moving wave while listening (owner, 2026-10-19), and
// the microphone's name is its tooltip rather than text in the top bar (Settings → Audio has it too).
(function wireListenWave() {
  const wrap = listenBtn?.querySelector('.listen-wave');
  if (!wrap) return;
  const bars = [...wrap.children];
  const hist = new Array(bars.length).fill(0);
  setInterval(() => {
    const p = Math.min(1, inputLevel.wavePeak);
    inputLevel.wavePeak = 0;
    if (!isListening) { if (hist.some(v => v)) { hist.fill(0); bars.forEach(b => { b.style.transform = ''; }); } return; }
    const db = p > 0 ? 20 * Math.log10(p) : -90;
    hist.push(Math.max(0, Math.min(1, (db + 54) / 54)));
    hist.shift();
    bars.forEach((b, i) => { b.style.transform = `scaleY(${(0.16 + 0.84 * hist[i]).toFixed(3)})`; });
  }, 80);
  const name = () => (micDisplay?.textContent || '').trim();
  const sync = () => {
    const n = name();
    const t = !n || /no mic/i.test(n) ? 'No microphone selected: choose one in Settings → Audio' : `Microphone: ${n}`;
    listenBtn.title = t;
    listenBtn.setAttribute('aria-label', `${listenText?.textContent || 'Start Listening'}. ${t}`);
  };
  if (micDisplay) new MutationObserver(sync).observe(micDisplay, { childList: true, characterData: true, subtree: true });
  sync();
})();

// The Settings preview: its own short-lived capture of the selected input,
// only while Settings shows Audio and nothing is listening.
let inputPreview = null;         // { deviceId, stream, ctx, timer }
let inputPreviewFailed = null;   // { deviceId, at } — retried after 3 s
async function startInputPreview(deviceId) {
  stopInputPreview();
  // The server opens the input just to report its level (the same capture listening uses);
  // this window's web view only if the server can't.
  const label = nativeInputWantedFor(deviceId);
  if (label !== null) {
    const np = { deviceId, native: true };
    inputPreview = np;
    try {
      const d = await (await fetch(`${SERVER}/api/audio-preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: true, input: label }) })).json();
      if (inputPreview !== np) return;   // superseded
      if (!d.error) { np.live = true; inputPreviewFailed = null; return; }
      kairoLog('audio-preview-refused', { why: kairoErrorText(d, d.error) });
    } catch (err) { kairoLogFailure('audio-preview-failed')(err); }
    if (inputPreview !== np) return;
    inputPreview = null;
  }
  const p = { deviceId };
  inputPreview = p;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      },
    });
    if (inputPreview !== p) { stream.getTracks().forEach(t => t.stop()); return; }
    const ctx = new AudioContext();
    if (ctx.state === 'suspended') await ctx.resume().catch(kairoLogFailure('audio-preview-resume'));
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    p.timer = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) { const a = buf[i] < 0 ? -buf[i] : buf[i]; if (a > peak) peak = a; }
      noteInputLevel(peak, peak >= 0.999, null);
    }, 100);
    p.stream = stream; p.ctx = ctx;
    inputPreviewFailed = null;
    if (inputPreview !== p) stopPreviewCapture(p);
  } catch (err) {
    console.warn('[KAIRO] Input level preview unavailable:', err.name, err.message);
    if (inputPreview === p) { inputPreview = null; inputPreviewFailed = { deviceId, at: Date.now() }; }
  }
}
function stopPreviewCapture(p) {
  clearInterval(p.timer);
  try { p.stream?.getTracks().forEach(t => t.stop()); } catch {}
  try { p.ctx?.close(); } catch {}
}
function stopInputPreview() {
  const p = inputPreview;
  inputPreview = null;
  if (p && p.native) { fetch(`${SERVER}/api/audio-preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: false }) }).catch(kairoLogFailure('audio-preview-off')); return; }
  if (p) stopPreviewCapture(p);
}
setInterval(() => {
  const showing = tourListeningStep() || (settingsModal && !settingsModal.classList.contains('hidden')
    && document.querySelector('.settings-pane[data-pane="audio"]')?.classList.contains('active'));
  if (!showing || isListening || mediaStream) {
    stopInputPreview();
    inputPreviewFailed = null;
    return;
  }
  const deviceId = audioSourceSettings?.value || '';
  if (inputPreview?.deviceId === deviceId) return;
  if (inputPreviewFailed?.deviceId === deviceId && Date.now() - inputPreviewFailed.at < 3000) return;
  startInputPreview(deviceId);
}, 500);

let lastNonZeroAudioAt = 0;   // any non-zero sample at all (a real mic always has some noise)
// A virtual input's silent spell (checkAudioSilence): the last real sample
// this session (never reset by a rebuild), the spell already reopened once,
// and the reopen still waiting to hear whether sound came back.
let lastHeardSignalAt = 0;
let _inputSilentShown = false;   // the "gone silent" warning is up
let _silentReopenFor = 0;
let _silentReopenPending = null;
let _lastLevelLogAt = 0;
// One capture graph: getUserMedia stream -> 16 kHz AudioContext -> frames to
// the server. Shared by Start and every rebuild (they used to be two copies).
async function buildCaptureGraph(deviceId, existingStream = null) {
  const stream = existingStream || await navigator.mediaDevices.getUserMedia({
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: false, noiseSuppression: false, autoGainControl: false, sampleRate: 16000,
    },
  });
  const ctx = new AudioContext({ sampleRate: 16000 });
  if (ctx.state === 'suspended') await ctx.resume();
  if (ctx.state !== 'running') console.error('[KAIRO] AudioContext still not running after resume():', ctx.state);
  const source = ctx.createMediaStreamSource(stream);
  // The level control's settings for this input: how far it may raise
  // (further for a digital loopback) and where it starts (what this input
  // needed last time — see audio_level.js).
  const inputLabel = stream.getAudioTracks?.()[0]?.label || '';
  const levelOptions = { digital: LOOPBACK_INPUT_RE.test(inputLabel), initialGain: rememberedInputGain(inputLabel) };
  // On the audio thread, sent by a worker — the page's main thread never
  // handles the audio (see audio_capture_worklet.js for the live-test stalls
  // this ends). The main-thread processor below is the fallback.
  if (ctx.audioWorklet && typeof AudioWorkletNode === 'function') {
    try {
      await ctx.audioWorklet.addModule('audio_level.js');   // the level control, shared into the worklet's scope
      await ctx.audioWorklet.addModule('audio_capture_worklet.js');
      const node = new AudioWorkletNode(ctx, 'kairo-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], processorOptions: levelOptions });
      node.port.onmessage = (e) => {
        const d = e.data;
        if (d instanceof ArrayBuffer) sendAudioFrame(d);          // only until the worker's port is in place
        else if (d && typeof d.peak === 'number') {
          pipeline.noInput += d.noInput || 0;
          pipeline.frames += d.frames || 0;
          noteCaptureLevel(d.peak, 1024, d.gain, d.clipped);
        }
      };
      const worker = captureSenderWorker();
      if (worker) {
        const channel = new MessageChannel();
        worker.postMessage({ type: 'port', port: channel.port2 }, [channel.port2]);
        node.port.postMessage({ port: channel.port1 }, [channel.port1]);
      }
      source.connect(node);
      node.connect(ctx.destination);   // keeps the graph pulling (the node outputs silence)
      return { stream, ctx, proc: node };
    } catch (err) {
      console.warn('[KAIRO] Audio-thread capture unavailable, using the main-thread fallback:', err);
    }
  }
  const proc = ctx.createScriptProcessor(1024, 1, 1);
  const level = window.KairoLevel ? new window.KairoLevel.LevelControl(ctx.sampleRate, levelOptions) : null;
  const block = new Float32Array(1024);
  proc.onaudioprocess = (e) => {
    const float32 = e.inputBuffer.getChannelData(0);
    const out = block.length === float32.length ? block : new Float32Array(float32.length);
    let peak = 0, clipped = false;
    if (level) ({ peak, clipped } = level.apply(float32, out));
    else {
      for (let i = 0; i < float32.length; i++) {
        const v = float32[i], a = v < 0 ? -v : v;
        if (a > peak) peak = a;
        out[i] = v > 1 ? 1 : v < -1 ? -1 : v;
      }
      clipped = peak >= 0.999;
    }
    const int16 = new Int16Array(out.length);
    for (let i = 0; i < out.length; i++) int16[i] = out[i] * 32767;
    pipeline.frames++;
    noteCaptureLevel(peak * 32768, float32.length, level ? level.gain : 1, clipped);
    sendAudioFrame(int16.buffer);
  };
  source.connect(proc);
  proc.connect(ctx.destination);
  return { stream, ctx, proc };
}

// The capture level — the meter, the dead-device checks and a debug-log line
// every 3 s. From the worklet ten times a second, or per fallback frame. The
// peak is the raw input (int16 scale, before the level control); gain is what
// the level control applied.
function noteCaptureLevel(peak, bufferLength, gain = 1, clipped = false) {
  const now = Date.now();
  noteInputLevel(peak / 32768, clipped, gain);
  noteInputSummary(peak / 32768, clipped, gain);
  if (peak > 0) rememberInputGain(captureLabel(), gain);
  if (peak > 0) {
    lastNonZeroAudioAt = lastHeardSignalAt = now;
    if (_inputSilentShown) { _inputSilentShown = false; window.kairoProblemCleared?.('input-silent'); }
    if (_silentReopenPending) {
      _healLog('sound came back after reopening the silent input', { input: _silentReopenPending.input, afterMs: now - _silentReopenPending.at });
      _silentReopenPending = null;
    }
  }
  if (peak > AUDIO_PEAK_NOISE_FLOOR) lastRealAudioAt = now;
  if (now - _lastLevelLogAt > 3000) {
    _lastLevelLogAt = now;
    logAudioPipeline(peak, bufferLength, gain, clipped);
  }
}

// Every 3 s while capturing, one line for each step the audio passes through
// in the app — the input track, the audio processing, what the audio thread
// handed on (and render blocks that brought NO input, which reads as a level
// of 0 but isn't silence), and the sender's connection to the server. With
// the server's own line (server:audio) a silent spell shows where it began.
const pipeline = { noInput: 0, frames: 0 };
let _senderStatus = null;
function logAudioPipeline(peak, bufferLength, gain, clipped) {
  const track = mediaStream?.getAudioTracks?.()[0];
  const settingsNow = track?.getSettings?.() || {};
  const data = {
    peak, bufferLength, gain: Math.round(gain * 100) / 100, clipped,
    input: track ? { label: track.label, state: track.readyState, muted: track.muted, enabled: track.enabled, rate: settingsNow.sampleRate || null } : null,
    audio: audioContext ? { state: audioContext.state, rate: audioContext.sampleRate } : null,
    framesOut: pipeline.frames, noInputBlocks: pipeline.noInput,
    sender: _senderStatus,
  };
  pipeline.frames = 0; pipeline.noInput = 0;
  try { _captureWorker?.postMessage({ type: 'status' }); } catch {}
  kairoLog('audio-pipeline', data);
}

// The gain the level control settled on, per input, so the next session — or
// a rebuilt capture — starts there instead of catching up from scratch (a
// quiet feed used to lose the first seconds of every session to the ramp).
const INPUT_GAIN_KEY = 'kairo-input-gain';
const inputGains = (() => {
  try { return JSON.parse(localStorage.getItem(INPUT_GAIN_KEY) || '{}') || {}; } catch { return {}; }
})();
let _inputGainSavedAt = 0;
function rememberedInputGain(label) {
  const g = Number(inputGains[label]);
  return g > 0 ? g : 1;
}
function rememberInputGain(label, gain) {
  if (!label || !(gain > 0)) return;
  inputGains[label] = Math.round(gain * 100) / 100;
  const now = Date.now();
  if (now - _inputGainSavedAt < 5000) return;
  _inputGainSavedAt = now;
  try { localStorage.setItem(INPUT_GAIN_KEY, JSON.stringify(inputGains)); } catch {}
}

// Every 30 s of listening, one line in server.log on what the input delivered
// (next to the server's own frame counts): which input, its typical level,
// how much of it was silent or clipped, and the gain the level control used.
// Enough to tell a feed problem from anything else without a re-test.
const inputSummary = { since: 0, reports: 0, silent: 0, clipped: 0, peaks: [], gainDbSum: 0 };
function noteInputSummary(peak, clipped, gain) {
  const now = Date.now();
  const s = inputSummary;
  if (!s.since) s.since = now;
  s.reports++;
  if (clipped) s.clipped++;
  if (peak <= 0.001) s.silent++;
  else { s.peaks.push(peak); s.gainDbSum += 20 * Math.log10(gain || 1); }
  if (now - s.since < 30000) return;
  const sorted = s.peaks.sort((a, b) => a - b);
  const typical = sorted.length ? sorted[sorted.length >> 1] : 0;
  const data = {
    device: captureLabel(),
    typicalPeakDb: typical > 0 ? Math.round(20 * Math.log10(typical)) : null,
    silentPct: Math.round((s.silent / s.reports) * 100),
    clippedPct: Math.round((s.clipped / s.reports) * 1000) / 10,
    gainDb: sorted.length ? Math.round(s.gainDbSum / sorted.length) : 0,
  };
  Object.assign(s, { since: now, reports: 0, silent: 0, clipped: 0, peaks: [], gainDbSum: 0 });
  kairoLog('audio-input', data);
  noteFaintInput(data);
}

// What the server read about the input it opened (Windows): muted by the system, which nothing in Kairo can hear past, is said at
// once; USB selective suspend is kept for the faint-input warning below.
let _inputUsbSuspend = false;
function onInputMuted(msg) {
  _inputUsbSuspend = !!msg.usbSuspend;
  if (msg.muted) window.kairoProblem?.(`Windows has ${msg.device || 'the input'} muted. Unmute it in Windows Sound settings → Recording.`, 'input-muted');
  else window.kairoProblemCleared?.('input-muted');
  // Windows' own filtering couldn't be avoided: it takes music for noise and removes it.
  const p = msg.processed, name = msg.device || 'the input';
  if (p) {
    window.kairoProblem?.(p.inUse
      ? `Another app is using ${name}, so Windows may filter its sound and music can go missing. Close that app, then stop and start listening.`
      : `Windows may be filtering ${name}, so music can go missing. In Windows Sound settings, allow apps to take exclusive control of it, then stop and start listening.`, 'input-filtered');
  } else window.kairoProblemCleared?.('input-filtered');
}

// An input that delivers only its own hiss: a steady level this low through a whole minute is no feed at all, not a
// quiet room (29 Nov 2026, church PC: "Microphone (USB Audio)" sat at -49 dB through the worship, and its hiss passed
// every check for sound, so nothing was said; disabling and enabling it in Windows brought the feed back). Said once
// per spell, and cleared as soon as real sound arrives.
// Two minutes, not one: the quiet between two songs, with the band stopped and no one at a mic, sat at -47 dB for a minute
// and was called a dead feed (18 Dec 2026, church PC); the dead feeds seen stayed silent through a whole worship.
const FAINT_INPUT_DB = -45;
const FAINT_INPUT_SPELLS = 4;   // 30-second summaries in a row
let _faintSpells = 0;
let _faintShown = false;
function noteFaintInput(d) {
  const faint = isListening && d.typicalPeakDb != null && d.typicalPeakDb <= FAINT_INPUT_DB && d.clippedPct === 0;
  _faintSpells = faint ? _faintSpells + 1 : 0;
  if (_faintSpells >= FAINT_INPUT_SPELLS && !_faintShown) {
    _faintShown = true;
    _healLog('the input carries almost no sound', { input: d.device, typicalPeakDb: d.typicalPeakDb });
    const win = document.documentElement.classList.contains('platform-win32');
    const usb = win && _inputUsbSuspend && /usb/i.test(d.device || '');
    // A loopback (BlackHole…) has no cable or feed: it carries only what an app plays into it.
    const loopback = LOOPBACK_INPUT_RE.test(d.device || '');
    const fix = loopback
      ? `Check the app playing into it: its output should be ${d.device} and its volume up.`
      : `Check the sound desk feed, then ${win ? 'disable and enable it in Windows Sound settings' : 'unplug it and plug it back in'}.`;
    window.kairoProblem?.(`Almost no sound from ${d.device || 'the input'}. ${fix}${usb ? ' Windows may be powering the USB adapter down: turn off "USB selective suspend" in Power Options.' : ''}`, 'input-faint');
  }
  if (!faint && _faintShown) {
    _faintShown = false;
    window.kairoProblemCleared?.('input-faint');
  }
}

// One sender worker for the session (audio_sender_worker.js): its own
// connection to the server, started when capture starts, stopped on Stop.
let _captureWorker = null;
function captureSenderWorker() {
  try {
    if (!_captureWorker) {
      _captureWorker = new Worker('audio_sender_worker.js');
      _captureWorker.onmessage = (e) => { if (e.data?.type === 'status') { const { type, ...st } = e.data; _senderStatus = st; } };
    }
    _captureWorker.postMessage({ type: 'start', url: authedWsUrl(`${WS_URL}/?audio=1`) });
    return _captureWorker;
  } catch (err) {
    console.warn('[KAIRO] Audio sender worker unavailable:', err);
    return null;
  }
}
function stopCaptureSender() { try { _captureWorker?.postMessage({ type: 'stop' }); } catch {} }
function teardownCaptureGraph(g) {
  try { if (g.proc) { g.proc.disconnect(); g.proc.onaudioprocess = null; if (g.proc.port) { g.proc.port.postMessage({ port: null }); g.proc.port.onmessage = null; } } } catch {}
  try { g.stream?.getTracks().forEach(t => t.stop()); } catch {}
  try { g.ctx?.close(); } catch {}
}

// This window is starting a session itself (it knows what it is capturing): the "connected"
// message that arrives mid-start must not trigger resumeCaptureIfNeeded (for a reloaded window).
let _startingListening = false;
let _startCancelled = false;   // Stop pressed while connecting
async function startListening() {
  if (isListening || _startingListening) return;
  _startingListening = true;
  _startCancelled = false;
  try { await startListeningInner(); } finally { _startingListening = false; }
}
async function startListeningInner() {
  // New session — reset accumulators so Content Studio doesn't bundle the
  // previous sermon's transcript and verses into the next save. Counters and
  // timers are reset in handleConnectionState when we actually connect.
  sessionVerses = [];
  sessionTranscriptParts = [];
  // A previous session's fallback shouldn't carry into this one — always
  // start a fresh session on whatever Settings actually has configured.
  capturingFallbackDevice = false;
  confidenceSum   = 0;
  confidenceCount = 0;
  const engine = (settings.speechEngine || 'deepgram').toLowerCase();
  // Both the current 'offline' value and the legacy 'browser' value (the
  // Settings toggle's data-engine, kept as an alias for anyone with an old
  // saved setting) route to the server's sherpa-onnx offline engine.
  const serverEngine = (engine === 'offline' || engine === 'browser') ? 'offline' : 'deepgram';
  stopInputPreview();   // the Settings meter's own capture of the same input
  try {
    // The inputs as they are now: one that dropped may be back under another name and id.
    await populateAudioDevices();
    const deviceId = audioSourceSettings?.value || '';
    // echoCancellation/noiseSuppression/autoGainControl are voice-call DSP
    // effects tuned for a real mic in a real room. A confirmed incident:
    // applied to BlackHole (a pure virtual loopback), they crushed real,
    // strong signal (independent ffmpeg capture showed -2.9dB peaks at the
    // same moment) down to a peak of ~1/32767 — near total silence,
    // explaining "input level shows something, transcript shows nothing"
    // exactly. The app is line-in-first now (a board/interface feed, not a
    // room mic) — a fixed sound-desk output that these effects only harm,
    // never help — and autoGainControl in particular is a plausible cause
    // of intermittent "audio just stopped" reports as it hunts the level.
    // So: DSP off, unconditionally. A room-mic user loses noise
    // suppression, an acceptable trade for never silently crushing a clean
    // line feed.
    // The server opens the input itself when it can name it (see nativeCapture); otherwise, or
    // if it can't open it, this window captures it as before.
    const wantNative = nativeInputWanted();
    if (wantNative === null) {
      mediaStream = await navigator.mediaDevices.getUserMedia(captureConstraints(deviceId));
      if (micDisplay) micDisplay.textContent = mediaStream.getAudioTracks()[0]?.label || 'Microphone';
    }

    // Start the server-side engine (Deepgram or the offline sherpa-onnx engine)
    window.KairoInterpreter?.reset();
    window.KairoService?.syncSongsToEngine?.(true);
    window.KairoService?.syncSlidesToEngine?.(true);   // the engine finds songs from what it holds: send the church's songs as listening starts
    const r = await fetch(`${SERVER}/api/start-listening`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ engine: serverEngine, ...(wantNative !== null ? { nativeInput: wantNative } : {}) }),
    });
    const d = await r.json();
    if (d.cancelled || _startCancelled) {
      stopAudioCapture();
      return;
    }
    if (d.error) {
      stopAudioCapture();
      // Without a jump to Settings, a missing key or offline model just reverts the button.
      // Both are missing setup with one fix, unlike a runtime error (a rejected key, a
      // network failure) that Settings wouldn't solve, so only these two error strings from
      // kairo-server take the operator there.
      const missingKey   = serverEngine === 'deepgram' && /no deepgram api key/i.test(d.error);
      const missingModel = serverEngine === 'offline'  && /model missing/i.test(d.error);
      if (missingKey || missingModel) {
        // Both offline models are offered in Settings → Audio, under Offline; before, the
        // other-languages error didn't match /model missing/ and Listen failed silently.
        showSettingsPane('audio');
        if (missingModel) window.renderLangCapability?.();
        const field = document.getElementById(missingKey ? 'deepgram-key' : 'offline-models');
        field?.scrollIntoView({ block: 'center' });
        field?.focus?.();
      } else {
        kairoLog('start-listening-refused', { why: String(d.error).slice(0, 200) });
      }
      return;
    }

    if (d.native && d.native.device) {
      window.kairoProblemCleared?.('mic');
      beginNativeSession(d.native.device);
      return;
    }
    if (d.native && d.native.error) kairoLog('native-capture-failed', { error: d.native.error, wanted: wantNative });
    if (!mediaStream) {
      mediaStream = await navigator.mediaDevices.getUserMedia(captureConstraints(deviceId));
      if (micDisplay) micDisplay.textContent = mediaStream.getAudioTracks()[0]?.label || 'Microphone';
    }
    await openCaptureGraph();
    window.kairoProblemCleared?.('mic');
  } catch (err) {
    console.error('[KAIRO] Mic error:', err.name, err.message);
    // A stale device, denied permission or unplugged mic lights the problem dot. A TypeError or SyntaxError is the
    // server not answering, not the microphone.
    if (!(err instanceof TypeError || err instanceof SyntaxError)) {
      const why = 'The microphone didn’t start. Check the input in Settings → Audio.';
      window.kairoProblem?.(why, 'mic');
      window.KairoInlineError?.show(why, '.ls-transcript-section');
    }
    stopAudioCapture();
  }
}

function captureConstraints(deviceId) {
  return {
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      sampleRate: 16000,
    },
  };
}

// Stream PCM16 to the server via WebSocket — same path for both engines.
// The server is capturing the input: this window only watches its levels and silence.
function beginNativeSession(device) {
  nativeCapture = { device };
  if (micDisplay) micDisplay.textContent = device;
  lastRealAudioAt = lastNonZeroAudioAt = Date.now();
  lastHeardSignalAt = _silentReopenFor = 0; _silentReopenPending = null;
  audioSilenceWarning = false;
  clearInterval(audioSilenceWatchdog);
  audioSilenceWatchdog = setInterval(checkAudioSilence, 5000);
  showEmptyTranscript(false);
  kairoLog('native-capture', { device });
}
// A level report from the server's capture (about six a second).
function onNativeLevel(msg) {
  if (!msg || typeof msg.peak !== 'number') return;
  // Not listening: the Settings meter's own preview, which only drives the meter.
  if (!isListening || !nativeCapture) { noteInputLevel(msg.peak, !!msg.clipped, msg.gain || 1); return; }
  noteCaptureLevel(msg.peak * 32768, 0, msg.gain || 1, !!msg.clipped);
}
// The server's capture lost its input (unplugged) and is trying to open it again.
let _inputLostName = '';   // the input the server lost (unplugged); the indicator says so
function onNativeLost(msg, back) {
  const name = msg?.device || captureLabel() || 'The sound input';
  if (back) {
    _inputLostName = '';
    kairoLog('native-capture-back', { device: name });
    // Sound has to be heard again to clear the indicator; until then the silence rules apply.
    lastRealAudioAt = Date.now();
    setAudioSilenceWarning(false);
    return;
  }
  _inputLostName = name;
  setAudioSilenceWarning(true);
  kairoLog('native-capture-lost', { device: name });
}

async function openCaptureGraph() {
  const g = await buildCaptureGraph(null, mediaStream);
  audioContext = g.ctx; audioProcessor = g.proc;
  watchAudioTrackHealth();   // OS-level "track died" → immediate rebuild

  lastRealAudioAt = lastNonZeroAudioAt = Date.now(); // don't warn before real audio has had a chance to arrive at all
  lastHeardSignalAt = _silentReopenFor = 0; _silentReopenPending = null; // a new session: nothing heard yet
  audioSilenceWarning = false;
  clearInterval(audioSilenceWatchdog);
  resetSleepCheck();
  audioSilenceWatchdog = setInterval(checkAudioSilence, 5000);

  showEmptyTranscript(false);
}

// The server is listening but this window isn't capturing: the window was reloaded, or
// macOS ended its page under memory pressure and WebKit brought it back. Without this the
// button said Stop Listening while nothing was heard. The input is picked up again here.
let _resumingCapture = false;
async function resumeCaptureIfNeeded() {
  if (mediaStream || nativeCapture || _resumingCapture || _startingListening) return;
  _resumingCapture = true;
  try {
    // The server may be capturing the input itself: this window was reloaded, nothing to open.
    try {
      const st = await (await fetch(`${SERVER}/api/capture`)).json();
      if (st && st.native) { beginNativeSession(st.native); return; }
    } catch (err) { kairoLogFailure('capture-state-failed')(err); }   // this window opens the input itself
    stopInputPreview();
    mediaStream = await navigator.mediaDevices.getUserMedia(captureConstraints(audioSourceSettings?.value || ''));
    if (micDisplay) micDisplay.textContent = mediaStream.getAudioTracks()[0]?.label || 'Microphone';
    await openCaptureGraph();
    kairoLog('capture-resumed', { device: micDisplay?.textContent || '' });
  } catch (err) {
    console.error('[KAIRO] Mic error on resume:', err.name, err.message);
    stopAudioCapture();
    showListeningProblem(`The input couldn't be opened again (${err.message}). Stop and start listening.`, 'mic');
  } finally { _resumingCapture = false; }
}

async function stopListening() {
  if (_startingListening) _startCancelled = true;
  await fetch(`${SERVER}/api/stop-listening`, { method: 'POST' }).catch(err => console.warn('[KAIRO] stop-listening request failed:', err.message));
  stopAudioCapture();
  clearInterval(elapsedInterval); elapsedInterval = null;
}

function stopAudioCapture() {
  pendingAudioFrames = [];
  if (nativeCapture) { nativeCapture = null; _inputLostName = ''; fetch(`${SERVER}/api/stop-capture`, { method: 'POST' }).catch(kairoLogFailure('stop-capture-failed')); }
  Object.assign(inputSummary, { since: 0, reports: 0, silent: 0, clipped: 0, peaks: [], gainDbSum: 0 });
  stopCaptureSender();
  if (audioProcessor) { try { audioProcessor.disconnect(); if (audioProcessor.port) audioProcessor.port.onmessage = null; } catch {} audioProcessor = null; }
  if (audioContext)   { try { audioContext.close(); }       catch {} audioContext   = null; }
  if (mediaStream)    { mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null; }
  clearInterval(audioSilenceWatchdog);
  audioSilenceWatchdog = null;
  resetSleepCheck();
  setAudioSilenceWarning(false);
}

// Real, sustained silence on the raw captured buffer, made immediately
// visible on the same status pill the operator already watches for
// "Listening"/"Idle" (handleConnectionState), not a popup. Also self-heals the
// one client-side cause that's cheap and safe to guard against regardless
// of root cause: startAudioCapture only ever called audioContext.resume()
// once, at the very start — if the browser suspends it again later for any
// reason, nothing before this ever noticed or retried.
let silenceText = '';   // the full words for the silence warning, for Settings → Audio
function setAudioSilenceWarning(on) {
  if (audioSilenceWarning === on) return;
  audioSilenceWarning = on;
  const dot = document.getElementById('ls-bcast-dot');
  const lbl = document.getElementById('ls-bcast-label');
  if (on) {
    dot?.classList.remove('broadcasting');
    dot?.classList.add('warning');
    if (lbl) { lbl.classList.remove('broadcasting'); lbl.classList.add('warning'); lbl.textContent = 'No audio!'; }
    // Say where to look: a loopback (BlackHole…) only carries what's played
    // into it, and macOS can drop the playing app's link to it (live: output
    // set to BlackHole, the file still playing, BlackHole silent until the
    // output was switched away and back). The status dot's list says it, with a
    // button that opens the inputs.
    const input = _inputLostName || captureLabel() || 'the selected input';
    silenceText = _inputLostName
      ? `${_inputLostName} was disconnected. Kairo is still listening and reconnects it as soon as it is back.`
      : LOOPBACK_INPUT_RE.test(input)
      ? `Nothing is reaching ${input}. Check the sound is playing and the Mac's Sound output is ${input} (or a Multi-Output Device that includes it). If it is and it's still silent, macOS has dropped the playing app's link to it: in System Settings → Sound, switch the output to something else and back.`
      : `Nothing is coming from ${input}. Check it's connected, switched on and not muted.`;
    window.kairoProblem?.(silenceText, 'input-silent', [{ label: 'Audio settings', run: openAudioSettings }]);
  } else {
    silenceText = '';
    window.kairoProblemCleared?.('input-silent');
    // Back to the listening state — or Idle when this clears because
    // listening just stopped (it used to leave "Listening" up after Stop).
    dot?.classList.remove('warning');
    dot?.classList.toggle('broadcasting', isListening);
    if (lbl) {
      lbl.classList.remove('warning');
      lbl.classList.toggle('broadcasting', isListening);
      lbl.textContent = isListening ? 'Listening' : 'Idle';
    }
  }
  renderInputProblem();
}

// Settings → Audio says in full, beside the input, what the status dot says in short about it: silence, only hiss, muted,
// or an input that would not open. It goes when the input works again.
const INPUT_PROBLEM_KEYS = ['input-lost', 'input-muted', 'input-filtered', 'input-faint'];
function renderInputProblem() {
  const line = document.getElementById('audio-input-problem');
  if (!line) return;
  const said = (window.kairoProblemList?.() || []).filter(p => INPUT_PROBLEM_KEYS.includes(p.key)).map(p => p.text);
  if (silenceText) said.unshift(silenceText);
  line.textContent = said.join(' ');
  line.hidden = !said.length;
}
document.addEventListener('kairo-problems', renderInputProblem);

// The input is chosen in Settings → Audio only; a silent or lost input's fix button opens it there.
function openAudioSettings() {
  showSettingsPane('audio');
}

let _audioHealAt = 0;
let _audioHealing = false;
// True while capture is running on the SYSTEM DEFAULT device as a transient
// stand-in for the operator's own explicitly-configured Audio Input,
// because that device recently looked silent. Real incident: BlackHole
// (a loopback device) briefly had nothing playing through it right as the
// silence checks fired, so the old code below overwrote the Settings
// dropdown itself to blank — which resolves to the room mic — with no
// visible sign anything changed, and no way back to BlackHole short of the
// operator noticing and manually reselecting it. This flag keeps the
// fallback purely internal to capture: audioSourceSettings.value (what
// Settings actually shows, and what gets persisted) is never touched, and
// checkAudioSilence periodically retries the operator's real choice below
// so a loopback device that starts carrying real audio again is picked
// back up automatically.
let capturingFallbackDevice = false;
let _fallbackRetryAt = 0;
function _healLog(msg, extra) {
  console.warn('[KAIRO]', msg);
  kairoLog('audio-heal', { msg, ...(extra || {}) });
}

let _lastSilenceCheckAt = 0;
let _lastSilenceCheckAudioTime = 0;
// A new session or a rebuilt capture brings a new audio clock: start over.
function resetSleepCheck() { _lastSilenceCheckAt = 0; _lastSilenceCheckAudioTime = 0; }
function checkAudioSilence() {
  if (!isListening) return;
  const now = Date.now();
  // The server is capturing: silence here means nothing arrives from the input (whatever plays
  // into it stopped, or was sent elsewhere), never a capture problem on this side, so there is
  // nothing to rebuild; it is said on screen, and clears the moment sound returns.
  if (nativeCapture) {
    // The Listening / No audio! indicator carries it (its hover says what to check).
    setAudioSilenceWarning(!!_inputLostName || now - lastRealAudioAt > AUDIO_SILENCE_WARN_MS);
    if (lastHeardSignalAt && now - lastHeardSignalAt > 20000 && !_inputSilentShown) {
      _inputSilentShown = true;
      _healLog('the input has gone silent', { input: nativeCapture.device });
    }
    return;
  }
  // This runs every 5s — a much longer gap can mean the machine was asleep,
  // and waking from sleep is what leaves a WKWebView capture delivering zeros.
  // But a long gap alone isn't sleep: the page's timers are throttled while
  // Kairo sits behind another window, and the previous session's last check
  // is long past when listening starts again — both rebuilt the capture for
  // nothing (live: a "woke-from-sleep" rebuild with no sleep in the Mac's
  // power log), resetting the level control mid-sermon. During real sleep the
  // audio clock stops too, so it counts as sleep only when the audio clock
  // fell well behind the wall clock.
  const audioTime = audioContext?.currentTime ?? 0;
  const wallGap = (now - _lastSilenceCheckAt) / 1000;
  const audioGap = audioTime - _lastSilenceCheckAudioTime;
  const wokeFromSleep = _lastSilenceCheckAt > 0 && wallGap > 20 && audioGap < wallGap - 10;
  _lastSilenceCheckAt = now;
  _lastSilenceCheckAudioTime = audioTime;
  if (audioContext && audioContext.state !== 'running') {
    audioContext.resume().catch(kairoLogFailure('audio-resume-failed'));
  }
  setAudioSilenceWarning(now - lastRealAudioAt > AUDIO_SILENCE_WARN_MS);
  // Rebuild the capture ONLY when it is actually broken: after sleep, or a
  // real microphone stuck at exact zeros for 45s (a real mic always has a
  // noise floor). Quiet audio — a pause, prayer, BlackHole with nothing
  // playing — is never a reason: silence used to trigger a rebuild, which the
  // operator saw as the mic "reconnecting". The Deepgram connection is never
  // touched here either way.
  // A virtual input (BlackHole…) that carried sound and then gives exact
  // zeros for 20 s: reopen it ONCE for that silent spell, seamlessly, and
  // log whether sound came back. Live, such a spell (4½ minutes) couldn't
  // be placed: nothing playing into the input, or WebKit's link to it gone
  // quiet (its audio runs on the Mac's output device, which can be the same
  // BlackHole). If the reopen brings sound back, it was the link — and this
  // fixed it; if not, nothing is reaching the input (the warning says what
  // to check). Never the room mic, and never a loop.
  if (captureIsVirtualInput() && lastHeardSignalAt && audioContext && !_audioHealing
      && now - lastHeardSignalAt > 20000 && _silentReopenFor !== lastHeardSignalAt) {
    _silentReopenFor = lastHeardSignalAt;
    const input = mediaStream?.getAudioTracks?.()[0]?.label || '';
    const pending = { at: now, input };
    _silentReopenPending = pending;
    _audioHealAt = now;
    restartAudioCapture('virtual-input-silent', false);
    setTimeout(() => {
      if (_silentReopenPending !== pending) return;
      _healLog('still silent after reopening the input — nothing is reaching it', { input });
      _silentReopenPending = null;
    }, 30000);
    return;
  }
  const stuckAtZero = !captureIsVirtualInput() && now - lastNonZeroAudioAt > 45000;
  if ((wokeFromSleep || stuckAtZero) && audioContext && !_audioHealing && now - _audioHealAt > 20000) {
    _audioHealAt = now;
    restartAudioCapture(wokeFromSleep ? 'woke-from-sleep' : 'microphone-stuck-at-zero');
    return;
  }
  // Self-recovery: while parked on the fallback device, periodically retry
  // the operator's actually-configured one — otherwise a loopback device
  // that only LOOKED silent for a moment (content hadn't started, a brief
  // pause) stays abandoned for the rest of the service even once it's
  // carrying real audio again, and the operator has to notice and manually
  // reselect it. Independent of the 20s heal throttle above (this isn't a
  // "something's broken" heal, just a routine re-check) but still gated on
  // !_audioHealing so it can't overlap an unrelated rebuild in progress.
  const configuredDeviceId = audioSourceSettings?.value || '';
  if (capturingFallbackDevice && configuredDeviceId && !_audioHealing
      && Date.now() - _fallbackRetryAt > 30000) {
    _fallbackRetryAt = Date.now();
    _healLog('retrying operator-configured device after fallback', { device: configuredDeviceId });
    capturingFallbackDevice = false;
    restartAudioCapture('fallback-retry');
  }
}

// Fires the moment the OS reports a captured track died/muted — faster than
// waiting for the silence watchdog. Attached fresh on every (re)build.
function watchAudioTrackHealth() {
  const track = mediaStream?.getAudioTracks?.()[0];
  if (!track) return;
  const onDead = () => {
    if (!isListening || _audioHealing) return;
    if (Date.now() - _audioHealAt < 5000) return;
    _audioHealAt = Date.now();
    restartAudioCapture('track-' + (track.muted ? 'muted' : 'ended'));
  };
  track.addEventListener('ended', onDead);
  track.addEventListener('mute', onDead);
}

// Tear down just the capture graph (NOT the WS or the server-side engine,
// which are both still fine) and rebuild it. Self-contained — does not touch
// startListening()'s session-reset / start-listening POST / WS setup, only
// the getUserMedia + AudioContext + ScriptProcessor chain that stalls. Falls
// back to the system-default input if the explicitly-selected device keeps
// coming back silent.
async function restartAudioCapture(reason, allowDeviceFallback = true) {
  if (_audioHealing || !isListening) return;
  _audioHealing = true;
  try {
    _healLog('rebuilding audio capture', { reason });
    const configuredDeviceId = audioSourceSettings?.value || '';
    const deviceId = capturingFallbackDevice ? '' : configuredDeviceId;
    // Build the NEW capture first and only then retire the old one, so the
    // swap has no gap and nothing on screen changes. (The old code tore the
    // capture down first — every rebuild was an audible, visible reconnect.)
    const next = await buildCaptureGraph(deviceId);
    const prev = { stream: mediaStream, ctx: audioContext, proc: audioProcessor };
    mediaStream = next.stream; audioContext = next.ctx; audioProcessor = next.proc;
    resetSleepCheck();
    teardownCaptureGraph(prev);
    watchAudioTrackHealth();
    lastRealAudioAt = lastNonZeroAudioAt = Date.now();
    if (micDisplay) micDisplay.textContent = mediaStream.getAudioTracks()[0]?.label || 'Microphone';
    _healLog('audio capture rebuilt', { reason, device: deviceId || 'default' });

    // A REAL microphone that still delivers exact zeros right after a fresh
    // capture is dead (a real mic always has a noise floor) — fall back to
    // the default input. Never for a virtual input like BlackHole: its
    // digital silence just means nothing is playing, and switching the
    // service over to the room mic (then back, every 30s) is exactly the
    // "mic keeps reconnecting" loop this used to cause.
    if (deviceId && allowDeviceFallback && !captureIsVirtualInput()) {
      const checkpoint = lastNonZeroAudioAt;
      setTimeout(() => {
        if (isListening && lastNonZeroAudioAt === checkpoint && !_audioHealing) {
          _healLog('selected microphone still outputs exact zeros after rebuild — falling back to default input');
          capturingFallbackDevice = true;
          _fallbackRetryAt = Date.now();
          _audioHealAt = Date.now();
          restartAudioCapture('device-fallback', false);
        }
      }, 3000);
    }
  } catch (err) {
    // The old capture is still running (nothing was torn down) — keep it.
    _healLog('audio capture rebuild FAILED — keeping the current capture', { reason, error: err.message });
    // The selected device may have gone away (unplugged, renamed): only then
    // fall back to the default input.
    const failedDeviceId = audioSourceSettings?.value || '';
    if (failedDeviceId && allowDeviceFallback && !capturingFallbackDevice) {
      _healLog('selected device unavailable — falling back to default input');
      capturingFallbackDevice = true;
      _fallbackRetryAt = Date.now();
      setTimeout(() => { if (isListening) { _audioHealing = false; restartAudioCapture('device-fallback-after-error', false); } }, 500);
    }
  } finally {
    _audioHealing = false;
  }
}
