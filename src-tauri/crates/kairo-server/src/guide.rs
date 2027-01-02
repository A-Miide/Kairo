//! The guide track: a multitrack's spoken section calls ("Chorus, two, three, four") heard on one
//! channel of an audio input, and each call's section put up in the current song when it starts.
//!
//! Off until the operator turns it on (Settings → Audio → Guide track) and picks the input and
//! channel the guide comes in on. It hears with Kairo's own speech engine, a second copy of it run
//! on the guide alone, so it works with or without Start listening and the preacher's words never
//! mix with the guide's. The words become calls in `kairo_detect::guide_calls`; this file is the
//! audio, the engine and the timing. The operator window matches a call to the song's sections
//! (`src/section_cues.js`) and puts the slide up.
//!
//! The engine is fed only while the guide has sound, plus a moment after so it can end the
//! sentence: a guide is silent between calls, and silence costs the engine as much as speech.

use std::collections::VecDeque;
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kairo_detect::guide_calls::{Timing, TimingSettings, Tracker, WordClock, GUESS_LAG};
use serde_json::{json, Value};

use crate::offline::{FromWorker, Heard};
use crate::Shared;

/// How often the settings are looked at.
const SETTINGS_EVERY: Duration = Duration::from_secs(1);
/// A frame this loud is the guide speaking (16-bit full scale is 1.0).
const SOUND_PEAK: f32 = 0.02;
/// Fed on after the last sound, so the engine hears the pause that ends a sentence.
const TAIL: Duration = Duration::from_millis(2500);
/// Engine restarts allowed in a minute before the guide stops and says so.
const RESTARTS_PER_MINUTE: usize = 3;
/// Calls kept for the settings panel.
const CALLS_KEPT: usize = 8;

const RATE: u32 = 16_000;
const FRAME: usize = 1024;

#[derive(Clone, Default)]
struct Status {
    /// "off", "starting", "listening", "error".
    state: &'static str,
    detail: String,
    device: String,
    /// The latest calls, newest last: { name, at (ms since 1970) }.
    calls: VecDeque<Value>,
}

static STATUS: Mutex<Option<Status>> = Mutex::new(None);

pub fn status() -> Value {
    let s = crate::util::lock(&STATUS).clone().unwrap_or_default();
    json!({ "state": if s.state.is_empty() { "off" } else { s.state }, "detail": s.detail, "device": s.device, "calls": s.calls })
}

fn set_status(app: &Shared, f: impl FnOnce(&mut Status)) {
    {
        let mut g = crate::util::lock(&STATUS);
        f(g.get_or_insert_with(Status::default));
    }
    let mut m = status();
    m["type"] = json!("guide-state");
    app.hub.broadcast(m);
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

/// The settings the guide runs with.
#[derive(Clone, PartialEq)]
struct Config {
    device: String,
    /// 1-based; 0 mixes every channel.
    channel: usize,
    timing: TimingSettings,
}

async fn config(app: &Shared) -> Option<Config> {
    if !app.settings.bool("guideEnabled").await.unwrap_or(false) {
        return None;
    }
    let num = |v: Option<Value>, d: f64| v.and_then(|v| v.as_f64()).unwrap_or(d);
    let timing = TimingSettings {
        timing: Timing::parse(&app.settings.str("guideTiming").await.unwrap_or_default()),
        bars: num(app.settings.get("guideBars").await, 1.0).max(0.25),
        seconds: num(app.settings.get("guideSeconds").await, 2.0).max(0.0),
        bpm: crate::midi::bpm(),
        beats_per_bar: 4,
    };
    Some(Config {
        device: app.settings.str("guideDevice").await.unwrap_or_default(),
        channel: app.settings.get("guideChannel").await.and_then(|v| v.as_u64()).unwrap_or(0) as usize,
        timing,
    })
}

/// A guide track that failed is tried again after this long.
const RETRY_AFTER: Duration = Duration::from_secs(30);

struct Running {
    device: String,
    channel: usize,
    timing: Arc<Mutex<TimingSettings>>,
    stop: Arc<AtomicBool>,
    thread: std::thread::JoinHandle<()>,
}

impl Running {
    async fn stop(self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = tokio::task::spawn_blocking(move || self.thread.join()).await;
    }
}

/// Runs for the life of the server, following the settings.
pub async fn run(app: Shared) {
    let mut running: Option<Running> = None;
    loop {
        let want = config(&app).await;
        match (&want, running.take()) {
            (None, Some(r)) => {
                r.stop().await;
                set_status(&app, |s| *s = Status { state: "off", ..Status::default() });
            }
            (None, None) => {}
            (Some(c), Some(r)) if r.device == c.device && r.channel == c.channel && !r.thread.is_finished() => {
                // Only the timing changed (or nothing): no restart.
                *crate::util::lock(&r.timing) = c.timing.clone();
                running = Some(r);
            }
            (Some(c), old) => {
                if let Some(r) = old {
                    r.stop().await;
                }
                running = Some(start(&app, c));
            }
        }
        tokio::time::sleep(SETTINGS_EVERY).await;
    }
}

fn start(app: &Shared, c: &Config) -> Running {
    let timing = Arc::new(Mutex::new(c.timing.clone()));
    let stop = Arc::new(AtomicBool::new(false));
    let (app2, t2, s2, device, channel) = (app.clone(), timing.clone(), stop.clone(), c.device.clone(), c.channel);
    let thread = std::thread::Builder::new()
        .name("guide-track".into())
        .spawn(move || {
            if let Err(e) = listen(&app2, &device, channel, &t2, &s2) {
                eprintln!("[Guide] {e}");
                set_status(&app2, |s| {
                    s.state = "error";
                    s.detail = e;
                });
                // A while, then it ends and the settings loop starts it again: an input plugged in late, or a busy one freed, is
                // found with nothing for the operator to press.
                let failed = Instant::now();
                while !s2.load(Ordering::SeqCst) && failed.elapsed() < RETRY_AFTER {
                    std::thread::sleep(Duration::from_millis(200));
                }
            }
        })
        .expect("a thread for the guide track");
    Running { device: c.device.clone(), channel: c.channel, timing, stop, thread }
}

/// The engine for the guide: Kairo's English model, on the engine this computer uses.
fn engine(app: &Shared, stop: &AtomicBool) -> Result<crate::offline::Worker, String> {
    let dir = crate::offline::model_dir(app, "en");
    if !crate::offline::present_for("en", &dir) {
        return Err("The guide needs the offline speech model: download it in Settings → Language.".into());
    }
    let coreml = if crate::offline::uses_coreml("en") { crate::offline::coreml_worker(app) } else { None };
    // Not beside the engine Kairo loads at launch: two loading at once, after an update, ran an 8 GB Mac out of memory.
    if !crate::offline::wait_prepared(stop) {
        return Err("The guide was stopped.".into());
    }
    let w = crate::offline::spawn_worker(&dir, &None, coreml.as_deref())?;
    crate::offline::wait_ready(w, || stop.load(Ordering::SeqCst), crate::offline::START_WAIT)
}

/// One frame of 16 kHz audio to the engine (offline.rs's protocol: u32 length, 16-bit PCM).
fn feed(child: &mut std::process::Child, frame: &[f32]) -> bool {
    let bytes: Vec<u8> = frame.iter().flat_map(|s| ((s * 32767.0).round().clamp(-32768.0, 32767.0) as i16).to_le_bytes()).collect();
    let Some(stdin) = child.stdin.as_mut() else { return false };
    stdin.write_all(&(bytes.len() as u32).to_le_bytes()).and_then(|_| stdin.write_all(&bytes)).and_then(|_| stdin.flush()).is_ok()
}

fn listen(app: &Shared, device: &str, channel: usize, timing: &Mutex<TimingSettings>, stop: &AtomicBool) -> Result<(), String> {
    set_status(app, |s| {
        s.state = "starting";
        s.detail = "Starting the speech engine".into();
    });
    // The input first: a missing one is known at once, with no model loaded for nothing at each try.
    let mut input = crate::native_audio::open_channel(device, channel).map_err(|e| format!("The guide's input didn't open: {e}"))?;
    let (mut child, mut from) = engine(app, stop)?;
    while input.rx.try_recv().is_ok() {} // what came while the model loaded is past
    let name = input.name.clone();
    let on = if channel == 0 { "all channels".to_string() } else { format!("channel {channel}") };
    set_status(app, |s| {
        s.state = "listening";
        s.detail = format!("Listening on {name}, {on}");
        s.device = name.clone();
    });
    eprintln!("[Guide] listening on {name}, {on}");
    let clock0 = Instant::now();
    let secs = || clock0.elapsed().as_secs_f64();
    let mut tracker = Tracker::new(crate::util::lock(timing).clone());
    let mut words = WordClock::new(GUESS_LAG);
    let mut lowpass = crate::native_audio::Biquad::lowpass(input.rate as f32, 7000.0);
    let mut resample = crate::native_audio::Resampler::new(input.rate, RATE);
    let mut level = crate::native_audio::LevelControl::new(true);
    let (mut pending, mut resampled) = (Vec::with_capacity(FRAME * 2), Vec::with_capacity(FRAME));
    let mut last_sound: Option<Instant> = None;
    let mut frames = 0u64;
    let mut deaths: VecDeque<Instant> = VecDeque::new();
    let mut last_block = Instant::now();
    while !stop.load(Ordering::SeqCst) {
        // The input went away: open it again every 2 s.
        if input.failed.load(Ordering::Relaxed) || last_block.elapsed() > Duration::from_secs(3) {
            std::thread::sleep(Duration::from_secs(2));
            if let Ok(i) = crate::native_audio::open_channel(device, channel) {
                lowpass = crate::native_audio::Biquad::lowpass(i.rate as f32, 7000.0);
                resample = crate::native_audio::Resampler::new(i.rate, RATE);
                input = i;
            }
            last_block = Instant::now();
            continue;
        }
        if let Ok(mut block) = input.rx.recv_timeout(Duration::from_millis(20)) {
            last_block = Instant::now();
            if input.rate != RATE {
                block.iter_mut().for_each(|s| *s = lowpass.run(*s));
            }
            resampled.clear();
            resample.push(&block, &mut resampled);
            pending.extend_from_slice(&resampled);
            while pending.len() >= FRAME {
                let mut frame: Vec<f32> = pending.drain(..FRAME).collect();
                let raw_peak = frame.iter().fold(0f32, |m, s| m.max(s.abs()));
                let (peak, _) = level.apply(&mut frame);
                if raw_peak >= SOUND_PEAK {
                    last_sound = Some(Instant::now());
                }
                if last_sound.is_some_and(|t| t.elapsed() < TAIL) && !feed(&mut child, &frame) {
                    // The engine went away: its output says so below.
                    break;
                }
                frames += 1;
                if frames.is_multiple_of(5) {
                    app.hub.broadcast(json!({ "type": "guide-level", "peak": peak.min(1.0) }));
                }
            }
        }
        // What the engine heard.
        loop {
            match from.try_recv() {
                Ok(FromWorker::Heard(h)) => {
                    tracker.settings = crate::util::lock(timing).clone();
                    let now = secs();
                    match h {
                        Heard::Interim(t) => {
                            let w = words.interim(&t, now);
                            tracker.heard(&w, false, now);
                        }
                        Heard::Locked(t) => {
                            let w = words.locked(&t, now);
                            tracker.heard(&w, true, now);
                        }
                        Heard::Final(t) => {
                            let w = words.sentence_end(&t, now);
                            tracker.heard(&w, true, now);
                        }
                    }
                }
                Ok(FromWorker::Gone) | Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    deaths.push_back(Instant::now());
                    deaths.retain(|t| t.elapsed() < Duration::from_secs(60));
                    if deaths.len() > RESTARTS_PER_MINUTE {
                        return Err("The guide's speech engine kept stopping: turn the guide off and on to try again.".into());
                    }
                    eprintln!("[Guide] the speech engine stopped: starting it again");
                    (child, from) = engine(app, stop)?;
                    words = WordClock::new(GUESS_LAG);
                    break;
                }
                Ok(_) => {}
                Err(std::sync::mpsc::TryRecvError::Empty) => break,
            }
        }
        for c in tracker.due(secs()) {
            let name = c.name.clone();
            eprintln!("[Guide] {}", name.as_deref().unwrap_or("next section"));
            crate::routes::write_debug_global("server:guide-call", json!({ "name": name, "counts": c.last_count }));
            let call = json!({ "name": name, "at": now_ms() });
            set_status(app, |s| {
                s.calls.push_back(call.clone());
                while s.calls.len() > CALLS_KEPT {
                    s.calls.pop_front();
                }
            });
            app.hub.broadcast(json!({ "type": "section-call", "name": name, "source": "guide" }));
        }
    }
    drop(child.stdin.take());
    let _ = child.kill();
    let _ = child.wait();
    Ok(())
}

/// The inputs and how many channels each has (Settings → Audio → Guide track).
pub fn inputs() -> Value {
    let list: Vec<Value> = crate::native_audio::inputs_with_channels().into_iter().map(|(name, channels)| json!({ "name": name, "channels": channels })).collect();
    json!({ "inputs": list })
}
