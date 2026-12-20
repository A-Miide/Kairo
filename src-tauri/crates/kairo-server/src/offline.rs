//! Offline transcription: NVIDIA Nemotron Speech Streaming through
//! sherpa-onnx, on this machine, into the same detection funnel as Deepgram.
//!
//! Words are locked in a few at a time while the sentence runs on (the
//! newest few stay live, so a recogniser still revising them can), and the
//! utterance ends at a pause.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bytes::Bytes;
use serde_json::{json, Value};
use sherpa_onnx::{OnlineModelConfig, OnlineRecognizer, OnlineRecognizerConfig, OnlineTransducerModelConfig};

use crate::Shared;

const SAMPLE_RATE: i32 = 16_000;
const FEATURE_DIM: i32 = 128;
/// How often the recogniser is asked what it heard.
pub const POLL: Duration = Duration::from_millis(120);
pub const SAMPLE_RATE_HZ: usize = SAMPLE_RATE as usize;
/// The newest words kept live; words are locked in runs of at least this many.
const LIVE_TAIL_WORDS: usize = 4;
const MIN_LOCK_WORDS: usize = 3;
const MAX_LIVE_WORDS: usize = LIVE_TAIL_WORDS + 4;
/// The recogniser restarts its context after an utterance this long.
const RESET_AFTER_WORDS: usize = 300;
const UTTERANCE_END_SECS: f32 = 1.2;
/// How long a model may take to load. The Core ML model's first load after an
/// install or update (macOS preparing it for the Neural Engine) took 34 s on
/// an idle M1 and passed a minute on a busy one.
pub(crate) const START_WAIT: Duration = Duration::from_secs(240);
/// How long the Core ML engine may take to load the model in `prepare_coreml_now`.
const PREPARE_WAIT: Duration = Duration::from_secs(600);
/// Kairo Lab's Core ML test models load on the Neural Engine: on an 8 GB M1 (29 Nov 2026) the 1120 ms one took about a
/// minute, the 560 ms one about six every time.
const LAB_COREML_WAIT: Duration = PREPARE_WAIT;

/// Live speech stays live: audio still waiting to be decoded when it is older than this is
/// dropped and recognition starts again at the newest audio, unless this computer is catching up
/// ([`MAX_BEHIND_HARD`]). On a computer too busy to decode in real time the backlog otherwise
/// grew for the whole service (measured 2026-10-16: 5.4 minutes behind after an hour), detection
/// reacting to things said minutes before. The live worker and `offline-transcribe --realtime`
/// both use this rule (see [`too_far_behind`]).
pub const MAX_BEHIND: Duration = Duration::from_secs(4);

/// While singing is heard, no backlog at all is kept. Singing costs the recogniser half as much
/// again as speech (lyrics, word after word) and on an 8 GB M1 playing the service in Safari it
/// fell behind only then: 15 skips in 15 minutes, every one in a song (2026-10-27). Dropped at
/// once, the song costs what the computer can spare, and the preacher who speaks after it is
/// heard live, not 4 s late.
pub const MAX_BEHIND_SINGING: Duration = Duration::from_secs(1);

/// Past [`MAX_BEHIND`] the waiting audio is kept while this computer decodes fast enough to catch up
/// on it ([`Pace`]); this is as late as live speech may run even then. Dropping at 4 s whatever the
/// pace lost speech to a stall alone: on an 8 GB M1 under memory pressure (2026-10-31) the engine
/// decoded at 7x real time between stalls and dropped 54 s of 80 s of speech.
pub const MAX_BEHIND_HARD: Duration = Duration::from_secs(15);

/// Decoding at least this much faster than real time catches up on a backlog instead of dropping it.
pub const MIN_PACE: f64 = 1.25;

/// The pace is measured over this much of the latest audio, in seconds.
const PACE_WINDOW: f64 = 30.0;

/// How fast this computer decodes: seconds of audio per second spent decoding, over the latest
/// [`PACE_WINDOW`] of audio. A stall (the disk, a busy moment) barely moves it; a computer that
/// can't keep up shows it within half a minute.
#[derive(Default)]
pub struct Pace {
    spans: std::collections::VecDeque<(f64, f64)>,
    audio: f64,
    busy: f64,
}

impl Pace {
    pub fn add(&mut self, audio: f64, busy: Duration) {
        let busy = busy.as_secs_f64();
        self.spans.push_back((audio, busy));
        self.audio += audio;
        self.busy += busy;
        while let Some(&(a, b)) = self.spans.front() {
            if self.audio - a < PACE_WINDOW {
                break;
            }
            self.audio -= a;
            self.busy -= b;
            self.spans.pop_front();
        }
    }
    pub fn value(&self) -> f64 {
        if self.busy > 0.0 { self.audio / self.busy } else { f64::INFINITY }
    }
    /// A whole window of audio measured: the pace is the computer's, not one stall's.
    pub fn full(&self) -> bool {
        self.audio >= PACE_WINDOW * 0.9
    }
}

/// The catch-up rule: audio that arrived `waited` ago and isn't decoded yet is dropped only when
/// this computer can't catch up on it (`pace`, [`Pace::value`]), or it's too old to use.
pub fn too_far_behind(waited: Duration, pace: f64) -> bool {
    waited > MAX_BEHIND_HARD || (waited > MAX_BEHIND && pace < MIN_PACE)
}

/// A frame length that isn't audio: one byte follows, 1 while singing is heard, else 0.
const SINGING_FRAME: u32 = u32::MAX;
/// The same for music heard, singing or not (`crate::music::MUSIC_HEARD`): the engine decodes for a song.
const MUSIC_FRAME: u32 = u32::MAX - 1;
const REQUIRED: [&str; 4] = ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"];

static NUMBER_WORD: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
    regex::Regex::new(r"(?i)^(\d+|zero|oh|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|first|second|third|fourth|fifth)$").unwrap()
});
static LANGUAGE_TAG: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"\s*<[a-z]{2,3}(?:-[A-Za-z]{2,4})?>").unwrap());

/// The model for a spoken language: English, or the multilingual one with the language pinned.
pub fn model_for(stt_language: &str) -> (&'static str, Option<String>) {
    if stt_language.to_lowercase().starts_with("en") {
        return ("en", None);
    }
    let lang = match stt_language {
        "multi" => "auto",
        "id" => "id-ID",
        "ja" => "ja-JP",
        "zh" => "zh-CN",
        other => other,
    };
    ("multi", Some(lang.to_string()))
}

/// English on Apple Silicon runs on the Neural Engine: the same model as Core ML, in a program of
/// its own (src-tauri/coreml-speech) that speaks this worker's protocol. Measured on an 8 GB M1
/// playing the service in Safari (2026-10-27): ~4% of one core live on singing against ~155%,
/// 94 MB against ~707, and detection on the eval sermons the same or better (44/53 = 44/53,
/// 22/29 against 18/29). Intel Macs, Windows and Linux keep the ONNX engine below.
pub fn coreml() -> bool {
    cfg!(all(target_os = "macos", target_arch = "aarch64"))
}

/// Core ML's streaming models need macOS 14; every Apple Silicon Mac can run it.
fn coreml_supported() -> bool {
    #[cfg(target_os = "macos")]
    {
        let mut buf = [0u8; 32];
        let mut len = buf.len();
        let ok = unsafe { libc::sysctlbyname(c"kern.osproductversion".as_ptr(), buf.as_mut_ptr().cast(), &mut len, std::ptr::null_mut(), 0) } == 0;
        let version = std::str::from_utf8(&buf[..len.saturating_sub(1)]).unwrap_or("");
        return ok && version.split('.').next().and_then(|m| m.parse::<u32>().ok()).is_some_and(|m| m >= 14);
    }
    #[allow(unreachable_code)]
    false
}

/// Whether the model for `model` ("en" or "multi") runs through the Core ML engine here.
pub fn uses_coreml(model: &str) -> bool {
    model == "en" && coreml()
}

pub fn model_dir(app: &Shared, model: &str) -> std::path::PathBuf {
    let override_var = if model == "multi" { "KAIRO_OFFLINE_MODEL_MULTI" } else { "KAIRO_OFFLINE_MODEL" };
    if let Some(p) = std::env::var_os(override_var) {
        return p.into();
    }
    app.cfg.models_dir.join(if model == "multi" {
        "sherpa-streaming-multi"
    } else if uses_coreml(model) {
        "coreml-nemotron-en"
    } else {
        "sherpa-streaming-en"
    })
}

/// The model for `model` is installed in `dir`.
pub fn present_for(model: &str, dir: &std::path::Path) -> bool {
    if uses_coreml(model) { coreml_present(dir) } else { present(dir) }
}

pub fn coreml_present(dir: &std::path::Path) -> bool {
    crate::installer::coreml_files().all(|f| dir.join(f).exists())
}

/// The Core ML engine's program: inside the app beside the UI (`bin`, as ffmpeg), or in the
/// source tree when running from it (scripts/build-coreml-speech.sh).
pub fn coreml_worker(app: &Shared) -> Option<std::path::PathBuf> {
    find_program(app, "kairo-coreml-speech", "KAIRO_COREML_SPEECH")
}

/// Whisper's program, found the same way: the Neural Engine one (scripts/build-whisper-speech.sh) or the graphics card one
/// (scripts/build-whisper-ggml.sh), as this computer suits.
pub fn whisper_worker(app: &Shared) -> Option<std::path::PathBuf> {
    if whisper_kind() == Some(WhisperKind::GraphicsCard) {
        // No Neural Engine preparation to keep, so it runs from where it is.
        return find_program(app, &format!("kairo-whisper-ggml{}", std::env::consts::EXE_SUFFIX), "KAIRO_WHISPER_SPEECH");
    }
    let bundled = find_program(app, "kairo-whisper-speech", "KAIRO_WHISPER_SPEECH")?;
    if std::env::var_os("KAIRO_WHISPER_SPEECH").is_some() {
        return Some(bundled);
    }
    Some(stable_copy(&bundled, &app.cfg.models_dir.join("engine").join("kairo-whisper-speech")).unwrap_or(bundled))
}

/// macOS keeps the Neural Engine copy of Whisper's model against the program file that made it (measured 2026-11-28: the same
/// bytes replaced at the same path were prepared again, 5 minutes). Every Kairo update replaces the app, and the program inside
/// it, so the program runs from a copy in the models folder that is touched only when the program really changed. "Changed" is
/// its code identity, not its bytes: each release is signed again with a new timestamp, which changes the bytes and not the
/// identity (the CDHash `codesign` reports); where that can't be read, the bytes decide.
fn stable_copy(bundled: &std::path::Path, copy: &std::path::Path) -> Option<std::path::PathBuf> {
    let want = program_identity(bundled)?;
    let marker = copy.with_extension("identity");
    if copy.is_file() && std::fs::read_to_string(&marker).map(|have| have == want).unwrap_or(false) {
        return Some(copy.to_path_buf());
    }
    std::fs::create_dir_all(copy.parent()?).ok()?;
    let tmp = copy.with_extension("new");
    std::fs::copy(bundled, &tmp).ok()?;
    std::fs::rename(&tmp, copy).ok()?;
    std::fs::write(&marker, &want).ok()?;
    eprintln!("[Offline] Whisper engine program updated in {}", copy.display());
    Some(copy.to_path_buf())
}

fn program_identity(program: &std::path::Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    #[cfg(target_os = "macos")]
    if let Ok(out) = std::process::Command::new("/usr/bin/codesign").arg("-dvvv").arg(program).output() {
        let text = String::from_utf8_lossy(&out.stderr);
        if let Some(h) = text.lines().find_map(|l| l.strip_prefix("CDHash=")) {
            return Some(format!("cdhash:{}", h.trim()));
        }
    }
    Some(format!("sha256:{:x}", Sha256::digest(std::fs::read(program).ok()?)))
}

fn find_program(app: &Shared, exe: &str, env: &str) -> Option<std::path::PathBuf> {
    if let Some(p) = std::env::var_os(env).map(std::path::PathBuf::from).filter(|p| p.is_file()) {
        return Some(p);
    }
    let mut candidates = Vec::new();
    if let Some(res) = app.cfg.ui_dir.parent() {
        candidates.push(res.join("bin").join(exe));
        candidates.push(res.join("src-tauri").join("bin").join(exe));
    }
    if let Some(dir) = std::env::current_exe().ok().and_then(|me| me.parent().map(std::path::Path::to_path_buf)) {
        candidates.push(dir.join(exe));
    }
    candidates.into_iter().find(|p| p.is_file())
}

// ── Whisper turbo on the Neural Engine ───────────────────────────────────
// The better engine on an Apple Silicon Mac (capability.rs decides which computers). Its model is prepared for the Neural
// Engine by macOS on first load and again after every macOS or Kairo update, which took 9 to 25 minutes on an 8 GB M1 and
// longer when the disk was nearly full. So it is prepared in the background at launch, and until it says ready (or if it
// ever doesn't start) Nemotron listens if it is installed. Once Whisper is ready on a suited Mac, Nemotron's English model is
// removed: one speech model per device (owner, 2026-11-28).

/// How long Whisper's first load may take (macOS preparing the model).
const WHISPER_PREPARE_WAIT: Duration = Duration::from_secs(45 * 60);
/// How long a start waits for a Whisper that was ready: a load that takes longer means macOS dropped what it prepared.
const WHISPER_START_WAIT: Duration = Duration::from_secs(45);

/// Which build of Whisper turbo a computer runs: one model, two runtimes (owner, 2026-11-28: "just 2 models").
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WhisperKind {
    /// Apple Silicon: Core ML on the Neural Engine (src-tauri/whisper-speech).
    NeuralEngine,
    /// Windows and Intel Macs with a graphics card: whisper.cpp on the card (src-tauri/whisper-ggml).
    GraphicsCard,
}

/// What this computer is (capability.rs), looked at once: on an Intel Mac the graphics check takes a moment.
fn capability() -> &'static crate::capability::Capability {
    static CAP: std::sync::OnceLock<crate::capability::Capability> = std::sync::OnceLock::new();
    CAP.get_or_init(crate::capability::detect)
}

/// The Whisper build this computer is suited to, if any. Whisper is off unless `KAIRO_WHISPER=1` (owner, 28 Nov 2026: the next
/// release ships everything but the switch to Whisper; Nemotron stays the speech engine until Whisper is ready for a service).
/// `KAIRO_NO_WHISPER` turns it off for comparison runs. In Kairo Lab it is on only while Whisper is the model chosen there, so
/// Lab otherwise runs as released (nothing loaded in the background that the release wouldn't load).
pub fn whisper_kind() -> Option<WhisperKind> {
    let on = std::env::var("KAIRO_WHISPER").as_deref() == Ok("1") || crate::lab::whisper_chosen();
    if !on {
        return None;
    }
    whisper_kind_here()
}

/// The Whisper build this computer could run, whether or not Whisper is on (Lab's model menu offers it by this).
pub fn whisper_kind_here() -> Option<WhisperKind> {
    if std::env::var_os("KAIRO_NO_WHISPER").is_some() {
        return None;
    }
    match crate::capability::tier(capability()) {
        crate::capability::Tier::Neural if coreml() && coreml_supported() => Some(WhisperKind::NeuralEngine),
        crate::capability::Tier::Gpu => Some(WhisperKind::GraphicsCard),
        _ => None,
    }
}

pub fn whisper_dir(app: &Shared) -> std::path::PathBuf {
    let name = if whisper_kind() == Some(WhisperKind::GraphicsCard) { "whisper-turbo-ggml" } else { "whisper-turbo-coreml" };
    std::env::var_os("KAIRO_WHISPER_MODEL").map(Into::into).unwrap_or_else(|| app.cfg.models_dir.join(name))
}

/// Nemotron's English model is installed: the person listens offline.
pub fn offline_en_installed(app: &Shared) -> bool {
    present_for("en", &model_dir(app, "en"))
}

/// Gigabytes free on the disk `path` is on, where it can be read.
pub fn free_disk_gb(path: &std::path::Path) -> Option<f64> {
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::ffi::OsStrExt;
        let c = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
        let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
        (unsafe { libc::statvfs(c.as_ptr(), &mut st) } == 0).then(|| st.f_bavail as f64 * st.f_frsize as f64 / 1e9)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        None
    }
}

pub fn whisper_present(dir: &std::path::Path) -> bool {
    crate::installer::whisper_files().all(|f| dir.join(f).exists())
}

/// This computer is suited to Whisper turbo (capability.rs), and it hasn't been turned off (KAIRO_NO_WHISPER, for comparison runs).
pub fn whisper_suited() -> bool {
    whisper_kind().is_some()
}

/// Whisper's state on this Mac: "preparing", "ready", "failed", or "" before anything was tried.
static WHISPER_STATE: std::sync::Mutex<&'static str> = std::sync::Mutex::new("");
static WHISPER_PREPARING: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn whisper_state() -> &'static str {
    *crate::util::lock(&WHISPER_STATE)
}

/// When "preparing" began, in milliseconds since 1970, so every window can show how long it has been going.
static WHISPER_SINCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn whisper_since() -> u64 {
    WHISPER_SINCE.load(Ordering::SeqCst)
}

fn set_whisper_state(app: &Shared, state: &'static str) {
    *crate::util::lock(&WHISPER_STATE) = state;
    if state == "preparing" {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        WHISPER_SINCE.store(now, Ordering::SeqCst);
    }
    eprintln!("[Offline] Whisper turbo: {state}");
    app.hub.broadcast(json!({ "type": "speech-engine", "engine": "whisper", "state": state, "since": whisper_since() }));
}

/// One speech model per device: when Whisper is ready on a Mac suited to it, Nemotron's English model is deleted to give the
/// space back. A Mac where Whisper isn't ready keeps it, and `KAIRO_KEEP_NEMOTRON` keeps it for comparison runs.
fn retire_nemotron(app: &Shared) {
    if std::env::var_os("KAIRO_KEEP_NEMOTRON").is_some() || std::env::var_os("KAIRO_OFFLINE_MODEL").is_some() || crate::lab::is_lab() {
        return;
    }
    // On a graphics card Whisper hasn't yet listened to a live service: Nemotron stays as the fallback until it has.
    if whisper_kind() == Some(WhisperKind::GraphicsCard) {
        return;
    }
    let dir = model_dir(app, "en");
    if dir.exists() && whisper_suited() && whisper_state() == "ready" && std::fs::remove_dir_all(&dir).is_ok() {
        eprintln!("[Offline] Whisper turbo is ready: Nemotron's English model removed from {} to give the space back.", dir.display());
    }
}

/// Loads Whisper's model once, so macOS prepares it for the Neural Engine now and not when someone presses Start.
pub fn prepare_whisper(app: &Shared, dir: &std::path::Path) -> Result<(), String> {
    let _held = crate::util::lock(&WHISPER_PREPARING);
    set_whisper_state(app, "preparing");
    let started = Instant::now();
    let result = match whisper_worker(app) {
        Some(exe) => prepare_engine_now(exe, dir, WHISPER_PREPARE_WAIT),
        None => Err("the Whisper speech engine is missing from this copy of Kairo".to_string()),
    };
    // How long macOS took to prepare the model for the Neural Engine: seconds when it kept what it prepared, many minutes after
    // an update or a install. In the log, so every computer says what it took.
    let secs = started.elapsed().as_secs();
    eprintln!("[Offline] Whisper turbo: {} after {secs} s", if result.is_ok() { "prepared" } else { "not prepared" });
    crate::routes::write_debug_global("server:engine-prepared", json!({ "engine": "whisper-turbo", "ok": result.is_ok(), "seconds": secs }));
    set_whisper_state(app, if result.is_ok() { "ready" } else { "failed" });
    retire_nemotron(app);
    result
}

pub fn prepare_whisper_in_background(app: &Shared, dir: &std::path::Path) {
    let (app, dir) = (app.clone(), dir.to_path_buf());
    let _ = std::thread::Builder::new().name("whisper-prepare".into()).spawn(move || {
        if let Err(e) = prepare_whisper(&app, &dir) {
            eprintln!("[Offline] {e}");
        }
    });
}

/// Whisper, for this start, when this Mac is suited to it, its model is installed and prepared, and the preacher speaks
/// English (other languages are Nemotron's until Whisper's are measured): its program and model folder.
fn pick_whisper(app: &Shared, model: &str) -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    if model != "en" || !whisper_suited() {
        return None;
    }
    let dir = whisper_dir(app);
    if !whisper_present(&dir) {
        return None;
    }
    if whisper_state() != "ready" {
        eprintln!("[Offline] Whisper turbo isn't ready yet ({}): listening with Nemotron.", whisper_state());
        return None;
    }
    whisper_worker(app).map(|exe| (exe, dir))
}

/// Held while the Core ML model loads in the background, so Start listening
/// waits for that load instead of starting a second one beside it.
static PREPARING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// macOS drops what it prepared for the Neural Engine when Kairo is updated (the engine's program
/// changes), so the first load after an update takes 30 s or more again, and every load takes a
/// second. Loading the model in the background when Kairo opens, and keeping that engine waiting,
/// takes both out of Start listening.
/// On the CPU (the speech engine's default since 2026-10-30) a load takes half a second, or about
/// 4 s the first time after an install: done once at launch, so Start is quick, then let go, not kept
/// loaded (up to 1.3 GB on an 8 GB Mac while nothing is being listened to).
pub fn prepare_at_launch(app: Shared) {
    // Whisper turbo, where this Mac is suited to it and its model is installed: prepared in the background now, so it is
    // ready before anyone presses Start. (Nemotron is prepared below as it always was, and listens until Whisper is ready.)
    if whisper_suited() {
        let wdir = whisper_dir(&app);
        if whisper_present(&wdir) {
            prepare_whisper_in_background(&app, &wdir);
        }
    }
    if !coreml() || !coreml_supported() {
        return;
    }
    let dir = model_dir(&app, "en");
    if !coreml_present(&dir) {
        return;
    }
    WARMING_UP.store(true, Ordering::SeqCst);
    let started = std::thread::Builder::new().name("coreml-prepare".into()).spawn(move || {
        if let Err(e) = prepare_coreml(&app, &dir) {
            eprintln!("[Offline] {e}");
        }
    });
    if started.is_err() {
        WARMING_UP.store(false, Ordering::SeqCst);
    }
}

/// Set from the moment the launch load is decided until it holds PREPARING, so nothing slips in
/// between (the guide track starts in the same instant).
static WARMING_UP: AtomicBool = AtomicBool::new(false);

/// Waits until no engine is being loaded in the background: a second engine loading beside it,
/// right after an update when macOS rebuilds the model, ran an 8 GB Mac out of memory (Kairo Lab,
/// 14 Dec 2026). False when `stop` is set first.
pub(crate) fn wait_prepared(stop: &AtomicBool) -> bool {
    loop {
        if stop.load(Ordering::SeqCst) {
            return false;
        }
        let busy = WARMING_UP.load(Ordering::SeqCst)
            || matches!(PREPARING.try_lock(), Err(std::sync::TryLockError::WouldBlock))
            || matches!(WHISPER_PREPARING.try_lock(), Err(std::sync::TryLockError::WouldBlock));
        if !busy {
            return true;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// A started speech engine and what it says.
pub(crate) type Worker = (std::process::Child, std::sync::mpsc::Receiver<FromWorker>);

/// The Core ML engine's model on this Mac: "preparing" while it loads (after a macOS or Kairo update,
/// macOS rebuilds it for the Neural Engine: minutes), "ready", "failed", or "" when not used. Shown in
/// Settings → Audio's Offline card (owner, 2026-10-30), with "speech-engine" messages as it changes.
static ENGINE_STATE: std::sync::Mutex<&'static str> = std::sync::Mutex::new("");
/// A load that takes longer than this is "preparing" (macOS rebuilding the model); a usual one takes
/// a second, and says nothing (owner, 2026-10-30: it flashed at every launch).
const PREPARING_AFTER: Duration = Duration::from_secs(3);
/// Loads under way (the launch-time one, setup's, a start's): one still running after
/// PREPARING_AFTER says the engine is being prepared.
static LOADS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Says "preparing" if this load (`id`, from LOADS) is still running after PREPARING_AFTER.
fn preparing_if_slow(app: &Shared, id: u64, waiting: bool) {
    let app = app.clone();
    let _ = std::thread::Builder::new().name("coreml-slow-load".into()).spawn(move || {
        std::thread::sleep(PREPARING_AFTER);
        if LOADS.load(Ordering::SeqCst) == id && engine_state() != "ready" {
            set_engine_state(&app, "preparing", waiting);
        }
    });
}

pub fn engine_state() -> &'static str {
    *crate::util::lock(&ENGINE_STATE)
}

fn set_engine_state(app: &Shared, state: &'static str, waiting: bool) {
    *crate::util::lock(&ENGINE_STATE) = state;
    app.hub.broadcast(json!({ "type": "speech-engine", "state": state, "waiting": waiting }));
}


/// Waits for a started engine's model to load: the engine, or why it didn't.
/// Stop pressed while a start was still loading its model (routes.rs stop_listening): the load is given up within a moment
/// instead of Stop waiting for it (a Lab test model takes about 40 s). Cleared by the next start.
static START_CANCELLED: AtomicBool = AtomicBool::new(false);

pub fn begin_start() {
    START_CANCELLED.store(false, Ordering::SeqCst);
}

pub fn cancel_start() {
    START_CANCELLED.store(true, Ordering::SeqCst);
}

pub fn start_cancelled() -> bool {
    START_CANCELLED.load(Ordering::SeqCst)
}

pub(crate) fn wait_ready((mut child, from): Worker, stopping: &AtomicBool, wait: Duration) -> Result<Worker, String> {
    let deadline = Instant::now() + wait;
    loop {
        match from.recv_timeout(Duration::from_millis(100)) {
            Ok(FromWorker::Ready) => return Ok((child, from)),
            Ok(FromWorker::Gone) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                // Its output closed; make sure it's gone too (one hung on teardown would block here).
                let _ = child.kill();
                let _ = child.wait();
                return Err("the offline model could not be loaded".to_string());
            }
            _ if stopping.load(Ordering::SeqCst) || start_cancelled() || Instant::now() > deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return Err("the engine didn't start in time".to_string());
            }
            _ => {}
        }
    }
}

/// Loads the Core ML model once, so macOS prepares it for the Neural Engine at install (~45 s on an
/// M1) and not when someone first presses Start; it keeps what it prepared.
pub fn prepare_coreml(app: &Shared, dir: &std::path::Path) -> Result<(), String> {
    // Start listening meanwhile waits for this load rather than starting a second one beside it,
    // and Settings → Audio says the engine is being prepared (a fresh install, 2026-10-30).
    let _held = PREPARING.lock();
    WARMING_UP.store(false, Ordering::SeqCst);
    let load = LOADS.fetch_add(1, Ordering::SeqCst) + 1;
    if engine_state() != "ready" {
        preparing_if_slow(app, load, false);
    }
    // Before anything loads it (Start waits for this lock): an install, or the first launch after an
    // update, keeps part of the encoder int8 (coreml_encoder) once the engine has checked, on this
    // Mac, that it computes what the published one does; Core ML then compiles it once.
    if let Some(exe) = coreml_worker(app) {
        crate::coreml_encoder::rewrite_installed(dir, |a, b| crate::coreml_encoder::compare_with_engine(&exe, a, b));
    }
    let started = Instant::now();
    let mut result = prepare_coreml_now(app, dir);
    let secs = started.elapsed().as_secs_f32();
    eprintln!("[Offline] Nemotron: {} after {secs:.1} s", if result.is_ok() { "loaded" } else { "not loaded" });
    crate::routes::write_debug_global("server:engine-prepared", json!({ "engine": "nemotron-coreml", "ok": result.is_ok(), "seconds": secs }));
    // Not loaded with the encoder rewritten (or cut short by a crash): the published one back, and
    // the rewrite given up here only if that one loads, so it was the reason.
    if result.is_err() && crate::coreml_encoder::restore(dir) {
        eprintln!("[Offline] the encoder didn't load as rewritten: back to the published one");
        result = prepare_coreml_now(app, dir);
        if result.is_ok() {
            crate::coreml_encoder::decline(dir);
        }
    }
    LOADS.fetch_add(1, Ordering::SeqCst);
    set_engine_state(app, if result.is_ok() { "ready" } else { "failed" }, false);
    result
}

fn prepare_coreml_now(app: &Shared, dir: &std::path::Path) -> Result<(), String> {
    let exe = coreml_worker(app).ok_or("the offline speech engine is missing from this copy of Kairo")?;
    prepare_engine_now(exe, dir, PREPARE_WAIT)
}

/// Starts an engine's program on its model folder and waits for its "ready", then lets it go.
fn prepare_engine_now(exe: std::path::PathBuf, dir: &std::path::Path, wait: Duration) -> Result<(), String> {
    use std::io::BufRead;
    let mut child = std::process::Command::new(exe)
        .arg(dir)
        .arg("-")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("couldn't start the speech engine: {e}"))?;
    // Its stderr read alongside: an engine that writes a lot before "ready" would otherwise fill
    // the pipe and stall, and Start (waiting on PREPARING) with it.
    let err_reader = child.stderr.take().map(|mut e| std::thread::spawn(move || {
        use std::io::Read;
        let mut s = String::new();
        let _ = e.read_to_string(&mut s);
        s
    }));
    let (tx, rx) = std::sync::mpsc::channel();
    if let Some(o) = child.stdout.take() {
        std::thread::spawn(move || {
            let _ = tx.send(std::io::BufReader::new(o).lines().map_while(Result::ok).any(|l| l == "K1 ready"));
        });
    }
    // Generous (the first load after an install compiles the model) but not forever.
    let ready = rx.recv_timeout(wait);
    if ready.is_err() {
        let _ = child.kill();
    }
    drop(child.stdin.take());
    let _ = child.wait();
    let err = err_reader.and_then(|h| h.join().ok()).unwrap_or_default();
    match ready {
        Ok(true) => Ok(()),
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Err("the offline model didn't load in time".into()),
        _ => Err(format!("the offline model couldn't be loaded: {}", err.trim())),
    }
}

pub fn present(dir: &std::path::Path) -> bool {
    let encoder = dir.join("encoder.int8.onnx");
    REQUIRED.iter().all(|f| dir.join(f).exists())
        && (std::fs::metadata(&encoder).is_ok_and(|m| m.len() > 5_000_000) || crate::onnx_weights::external(&encoder))
}

/// The encoder's weights mapped from their own file rather than copied onto the heap (see
/// `onnx_weights`), then locked in memory once loaded ([`pin_weights`]), done once per model
/// folder (and again after an app update or on another computer). Measured on an 8 GB M1
/// (2026-10-27): footprint 726-1,111 MB → ~117 MB (plus the 629 MB locked) while decoding, the
/// same CPU and the transcript word for word the same; under a live test's memory pressure, the
/// same audio dropped as on the heap (mapped but not locked: four times as much). The model takes
/// ~1.19 GB of disk instead of 650 MB. If the weights can't be prepacked they're still mapped,
/// with ONNX Runtime's prepacking (which copies them onto the heap) off: ~12-15% more CPU.
/// Only where they can be locked (macOS so far): elsewhere the weights stay on the heap.
/// Returns the provider string for sherpa-onnx.
pub(crate) fn map_weights(dir: &std::path::Path) -> String {
    if !cfg!(target_os = "macos") {
        return "cpu".into();
    }
    let encoder = dir.join("encoder.int8.onnx");
    let stamp = crate::onnx_weights::stamp();
    if crate::onnx_weights::prepacked(&encoder, &stamp) {
        return "cpu".into();
    }
    match prepack(&encoder, &stamp) {
        Ok(()) => {
            let _ = std::fs::remove_file(dir.join("kairo-ort.cfg"));
            return "cpu".into();
        }
        // Another start is preparing it: this one loads the model as it is, and leaves the files
        // alone (the fallback below rewrites the model, which would race with that prepack).
        Err(e) if e.contains(crate::onnx_weights::PREPACK_BUSY) => {
            eprintln!("[Offline] {e}: loading it as it is this time");
            return "cpu".into();
        }
        Err(e) => eprintln!("[Offline] the model's weights couldn't be prepacked: {e}"),
    }
    // Next best: the weights mapped as they are, ONNX Runtime's prepacking off.
    if !crate::onnx_weights::external(&encoder) {
        if let Err(e) = crate::onnx_weights::externalize(&encoder) {
            eprintln!("[Offline] the model's weights stay in memory: {e}");
            return "cpu".into();
        }
    }
    // sherpa-onnx reads "cpu:<file>" and passes each SessionConfig.* line to ONNX Runtime.
    let cfg = dir.join("kairo-ort.cfg");
    match std::fs::write(&cfg, "SessionConfig.session.disable_prepacking=1\n") {
        Ok(()) => format!("cpu:{}", cfg.display()),
        Err(_) => "cpu".into(),
    }
}

/// Locks the loaded encoder's weights in memory, when they're mapped (see `onnx_weights::pin`).
#[cfg(target_os = "macos")]
fn pin_weights(dir: &std::path::Path) -> Option<crate::onnx_weights::Pinned> {
    let encoder = dir.join("encoder.int8.onnx");
    if !crate::onnx_weights::external(&encoder) {
        return None;
    }
    match crate::onnx_weights::pin(&encoder) {
        Ok(p) => {
            eprintln!("[Offline] {} MB of the model's weights locked in memory", p.bytes >> 20);
            Some(p)
        }
        Err(e) => {
            eprintln!("[Offline] the model's weights aren't locked in memory: {e}");
            None
        }
    }
}

/// How the recogniser decodes. Beam search can lean towards words a service
/// is likely to hear (the Bible's book names, which the model otherwise
/// mishears: "Proverbate", "someone 25"); greedy is the fastest.
///
/// Beam search for NeMo streaming models arrived in sherpa-onnx 2.0 (k2-fsa/sherpa-onnx#3895).
/// Live, the app decodes with it and the book names on a computer with cores to spare
/// ([`Decoding::live`]), and goes back to greedy for the rest of the service if that computer
/// falls behind ([`BEAM_MIN_PACE`]). Measured on Enough is Enough (2026-11-23): the same words,
/// one more book name heard, the slowest tenth of quotes up in 3.8 s instead of 10.3 s, about
/// 5% more CPU.
#[derive(Clone, Debug, PartialEq)]
pub struct Decoding {
    pub beam: bool,
    /// How strongly the book names are favoured (0: not at all).
    pub hotwords_score: f32,
    /// Taken off the "nothing said" score at every step. The model otherwise
    /// hears a phrase right after a pause as silence ("Romans five five" |
    /// "…shed abroad in our heart" lost); at 1.0 drops of 4+ words fell from
    /// 39 to 23 on two sermons, wrong sends 4 -> 1, at no extra CPU.
    pub blank_penalty: f32,
}

/// Measured on the eval sermons (`offline-transcribe --blank-penalty`). 1.5 from 30 Nov 2026: on a sermon (Oyedepo,
/// 6 min) the same verses found, nothing wrong, no more offers than at 1.0; on clipped singing 7% more of the song heard.
pub const BLANK_PENALTY: f32 = 1.5;
/// While music plays: the engine says much less of a song than of speech, and nothing at all through a loud band
/// (church PC, 29 Nov 2026). On 3 min of sung worship clipped like that church's feed, 1.0 heard 106 of the song's words,
/// 2.5 heard 136 (+28%; clean audio +19%), at about the same share of stray words as 2.0. Swapped in only after
/// `SONG_DECODING_AFTER` of music and out after as long without, so preaching keeps `BLANK_PENALTY`.
pub const SONG_BLANK_PENALTY: f32 = 2.5;
const SONG_DECODING_AFTER_MS: u64 = 8_000;

/// Whether the engine decodes for a song: music heard for a while turns it on, its absence for as long turns it off.
#[derive(Default)]
pub struct SongDecoding {
    pub on: bool,
    other_for_ms: u64,
}

impl SongDecoding {
    /// Audio of `ms` heard with music (`music`) or without: the new state when it changes.
    pub fn chunk(&mut self, music: bool, ms: u64) -> Option<bool> {
        if music == self.on {
            self.other_for_ms = 0;
            return None;
        }
        self.other_for_ms += ms;
        if self.other_for_ms < SONG_DECODING_AFTER_MS {
            return None;
        }
        self.on = music;
        self.other_for_ms = 0;
        Some(music)
    }
}

/// Beam search and the book names live only with this many cores: two decode, the rest is the app.
const BEAM_MIN_CORES: usize = 4;
/// …and only while this computer decodes at least this much faster than real time; below it, the
/// rest of the service is decoded greedily (a busy or small computer keeps up first).
pub const BEAM_MIN_PACE: f64 = 2.0;
/// Book names favoured this much (measured with `offline-transcribe --hotwords`).
const HOTWORDS_SCORE: f32 = 1.5;

impl Decoding {
    /// How the app decodes live on this computer.
    pub fn live() -> Decoding {
        let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
        if cores >= BEAM_MIN_CORES { Decoding { beam: true, hotwords_score: HOTWORDS_SCORE, ..Decoding::default() } } else { Decoding::default() }
    }
}

impl Default for Decoding {
    fn default() -> Decoding {
        Decoding { beam: false, hotwords_score: 0.0, blank_penalty: BLANK_PENALTY }
    }
}

/// Book names that aren't everyday words — favouring "Acts" or "Numbers"
/// would put them where nobody said them.
const EVERYDAY_WORDS: &[&str] = &["Acts", "Numbers", "Judges", "Kings", "Job", "Mark", "John", "James", "Jude", "Ruth"];

/// The book names as the model's own word pieces, one per line.
pub fn hotwords(tokens: &std::path::Path) -> String {
    let vocab: std::collections::HashSet<String> = std::fs::read_to_string(tokens)
        .unwrap_or_default()
        .lines()
        .filter_map(|l| l.rsplit_once(' ').map(|(t, _)| t.to_string()))
        .collect();
    let mut names: Vec<String> = Vec::new();
    for b in kairo_bible::Book::all() {
        let name = b.name().trim_start_matches(|c: char| c.is_ascii_digit() || c == ' ').to_string();
        if EVERYDAY_WORDS.contains(&name.as_str()) || names.contains(&name) {
            continue;
        }
        if name == "Psalms" {
            names.push("Psalm".into());
        }
        names.push(name);
    }
    names.iter().filter_map(|n| pieces(n, &vocab)).map(|p| p.join(" ")).collect::<Vec<_>>().join("\n")
}

/// A phrase in the vocabulary's pieces, longest first ("▁Jer" "em" "iah").
fn pieces(phrase: &str, vocab: &std::collections::HashSet<String>) -> Option<Vec<String>> {
    let mut out = Vec::new();
    for word in phrase.split_whitespace() {
        let chars: Vec<char> = format!("\u{2581}{word}").chars().collect();
        let mut i = 0;
        while i < chars.len() {
            let piece = (i + 1..=chars.len()).rev().map(|j| chars[i..j].iter().collect::<String>()).find(|p| vocab.contains(p))?;
            i += piece.chars().count();
            out.push(piece);
        }
    }
    Some(out)
}

/// One loaded recogniser, shared by sessions, released a while after the last.
struct Loaded {
    dir: std::path::PathBuf,
    decoding: Decoding,
    recognizer: Arc<OnlineRecognizer>,
    /// The encoder's weights locked in memory while it's loaded (onnx_weights::pin).
    #[cfg(target_os = "macos")]
    _pinned: Option<crate::onnx_weights::Pinned>,
}
static LOADED: Mutex<Option<Loaded>> = Mutex::new(None);
static GENERATION: AtomicU64 = AtomicU64::new(0);

pub fn recognizer(dir: &std::path::Path, decoding: &Decoding) -> Result<Arc<OnlineRecognizer>, String> {
    let mut l = LOADED.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    GENERATION.fetch_add(1, Ordering::SeqCst);
    if let Some(r) = l.as_ref().filter(|r| r.dir == dir && r.decoding == *decoding) {
        return Ok(r.recognizer.clone());
    }
    *l = None;
    let p = |f: &str| Some(dir.join(f).to_string_lossy().into_owned());
    // Two at most: measured on a 3-minute sermon under a full service's load (2026-10-16), 2
    // threads decoded fastest; 4 took longer and twice the CPU (the runtime's idle threads
    // spin), which is what a small laptop can't spare. KAIRO_ASR_THREADS overrides it.
    let threads = std::env::var("KAIRO_ASR_THREADS").ok().and_then(|v| v.parse::<i32>().ok()).filter(|n| (1..=8).contains(n))
        .unwrap_or_else(|| std::thread::available_parallelism().map_or(2, |n| n.get()).saturating_sub(2).clamp(1, 2) as i32);
    let provider = map_weights(dir);
    // Locked before the runtime maps the weights: once it has, macOS refuses to lock them.
    #[cfg(target_os = "macos")]
    let _pinned = pin_weights(dir);
    let mut cfg = OnlineRecognizerConfig {
        model_config: OnlineModelConfig {
            transducer: OnlineTransducerModelConfig { encoder: p("encoder.int8.onnx"), decoder: p("decoder.int8.onnx"), joiner: p("joiner.int8.onnx") },
            tokens: p("tokens.txt"),
            num_threads: threads,
            provider: Some(provider),
            ..Default::default()
        },
        decoding_method: Some(if decoding.beam { "modified_beam_search" } else { "greedy_search" }.into()),
        max_active_paths: 4,
        enable_endpoint: true,
        rule1_min_trailing_silence: 2.4,
        rule2_min_trailing_silence: UTTERANCE_END_SECS,
        rule3_min_utterance_length: 1e6,
        blank_penalty: decoding.blank_penalty,
        ..Default::default()
    };
    if decoding.beam && decoding.hotwords_score > 0.0 {
        cfg.hotwords_buf = Some(hotwords(&dir.join("tokens.txt")).into_bytes());
        cfg.hotwords_score = decoding.hotwords_score;
    }
    cfg.feat_config.sample_rate = SAMPLE_RATE;
    cfg.feat_config.feature_dim = FEATURE_DIM;
    let r = Arc::new(OnlineRecognizer::create(&cfg).ok_or("the offline model could not be loaded")?);
    *l = Some(Loaded {
        dir: dir.to_path_buf(),
        decoding: decoding.clone(),
        recognizer: r.clone(),
        #[cfg(target_os = "macos")]
        _pinned,
    });
    Ok(r)
}


/// What the recogniser has heard, as the detection funnel takes it.
#[derive(Debug, Clone, PartialEq)]
pub enum Heard {
    /// The words still live (the recogniser may revise them).
    Interim(String),
    /// Words locked in while the sentence runs on.
    Locked(String),
    /// The rest of an utterance, ended by a pause.
    Final(String),
}

/// One recognition stream with the locking rules: audio in, [`Heard`] out.
/// The app's offline sessions and the evaluation tools both use it.
pub struct Transcriber {
    rec: Arc<OnlineRecognizer>,
    stream: sherpa_onnx::OnlineStream,
    language: Option<String>,
    locked: usize,
    last_partial: String,
    /// Restart the recogniser's context at a pause once this many words are in it.
    pub reset_after: usize,
}

impl Transcriber {
    pub fn new(rec: Arc<OnlineRecognizer>, language: Option<String>) -> Transcriber {
        let stream = rec.create_stream();
        let t = Transcriber { rec, stream, language, locked: 0, last_partial: String::new(), reset_after: RESET_AFTER_WORDS };
        t.pin();
        t
    }

    fn pin(&self) {
        if let Some(l) = &self.language {
            self.stream.set_option("language", l);
        }
    }

    /// 16 kHz mono samples in [-1, 1].
    pub fn accept(&self, samples: &[f32]) {
        self.stream.accept_waveform(SAMPLE_RATE, samples);
    }

    fn words(&self) -> Vec<String> {
        let text = self.rec.get_result(&self.stream).map(|r| r.text).unwrap_or_default();
        LANGUAGE_TAG.replace_all(&text, "").split_whitespace().map(str::to_string).collect()
    }

    fn decode(&self) {
        while self.rec.is_ready(&self.stream) {
            self.rec.decode(&self.stream);
        }
    }

    /// Decodes what has arrived and says what changed.
    pub fn pump(&mut self) -> Vec<Heard> {
        self.decode();
        let words = self.words();
        self.locked = self.locked.min(words.len());
        let mut out = Vec::new();
        if self.rec.is_endpoint(&self.stream) {
            let rest = words[self.locked..].join(" ");
            if !rest.is_empty() {
                out.push(Heard::Final(rest));
            }
            self.last_partial.clear();
            self.locked = words.len();
            if words.len() >= self.reset_after {
                self.rec.reset(&self.stream);
                self.pin();
                self.locked = 0;
            }
            return out;
        }
        // Lock in all but the newest few words — and not a number its own
        // sound may still be growing.
        let mut up_to = words.len().saturating_sub(LIVE_TAIL_WORDS);
        while up_to > self.locked && words.len() - up_to < MAX_LIVE_WORDS && NUMBER_WORD.is_match(&words[up_to - 1]) {
            up_to -= 1;
        }
        if up_to >= self.locked + MIN_LOCK_WORDS {
            out.push(Heard::Locked(words[self.locked..up_to].join(" ")));
            self.locked = up_to;
        }
        let live = words[self.locked..].join(" ");
        if !live.is_empty() && live != self.last_partial {
            self.last_partial = live.clone();
            out.push(Heard::Interim(live));
        }
        out
    }

    /// Recognition fell behind and the waiting audio was dropped: what was heard so far ends
    /// as a final, and the recogniser starts fresh at the next audio (no half-sentence glued
    /// across the gap).
    pub fn cut(&mut self) -> Option<Heard> {
        self.decode();
        let words = self.words();
        let rest = words.get(self.locked.min(words.len())..).unwrap_or(&[]).join(" ");
        self.rec.reset(&self.stream);
        self.pin();
        self.locked = 0;
        self.last_partial.clear();
        (!rest.is_empty()).then_some(Heard::Final(rest))
    }

    /// The audio has ended: whatever is left, as a final.
    pub fn finish(&mut self) -> Option<Heard> {
        self.stream.input_finished();
        self.decode();
        let words = self.words();
        let rest = words.get(self.locked.min(words.len())..).unwrap_or(&[]).join(" ");
        (!rest.is_empty()).then_some(Heard::Final(rest))
    }
}

pub struct Session {
    stop: Arc<AtomicBool>,
    done: Option<std::thread::JoinHandle<()>>,
}

impl Session {
    pub fn alive(&self) -> bool {
        self.done.as_ref().is_some_and(|h| !h.is_finished())
    }

    pub async fn stop(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.done.take() {
            let _ = tokio::task::spawn_blocking(move || h.join()).await;
        }
    }
}

fn state(app: &Shared, state: &str, error: Option<(&str, String)>) {
    let mut m = json!({ "type": "connection-state", "state": state, "engine": "offline" });
    if let Some((kind, msg)) = error {
        m["error"] = json!(msg);
        m["errorKind"] = json!(kind);
    }
    app.hub.broadcast(m);
}

pub async fn start(app: Shared) -> Result<Session, Value> {
    let Some((_, detector)) = app.ready() else { return Err(json!({ "error": "The detection engine is still loading" })) };
    let detector = detector.clone();
    let spoken = app.settings.str("sttLanguage").await.unwrap_or_else(|| "en-US".into());
    let (model, language) = model_for(&spoken);
    state(&app, "connecting", None);
    // Kairo Lab (never released): the speech model chosen in Settings → Audio listens instead (lab.rs). A test model runs on the
    // ONNX engine, told the service's language when it is multilingual; a Core ML bundle runs on the Core ML engine, told the
    // language as Settings has it ("en-US", which the model's prompts are keyed by).
    let lab = crate::lab::choice(&app).await;
    if let Some(crate::lab::Choice::Model(dir, name)) = &lab {
        if crate::lab::coreml(dir) {
            let Some(exe) = coreml_worker(&app) else {
                let msg = "The Core ML speech engine is missing from this copy of Kairo Lab.";
                state(&app, "error", Some(("unknown", msg.into())));
                return Err(json!({ "error": msg }));
            };
            crate::routes::write_debug_global("server:lab-model", json!({ "model": name, "language": spoken, "engine": "coreml" }));
            eprintln!("[Lab] Listening with {name} on Core ML ({spoken}).");
            return launch(&app, &detector, dir.clone(), Some(spoken.clone()), Some(exe), LAB_COREML_WAIT, false, "lab").await;
        }
        let lang = crate::lab::multilingual(dir).then(|| spoken.split('-').next().unwrap_or("en").to_lowercase());
        crate::routes::write_debug_global("server:lab-model", json!({ "model": name, "language": lang }));
        eprintln!("[Lab] Listening with {name} ({}).", lang.as_deref().unwrap_or("English model"));
        return launch(&app, &detector, dir.clone(), lang, None, START_WAIT, false, "lab").await;
    }
    let lab_nemotron = matches!(lab, Some(crate::lab::Choice::Nemotron));
    // Whisper is being prepared and Nemotron isn't installed (a new person, who downloaded Whisper only): Start waits for it, saying so,
    // and doesn't fail. With Nemotron installed it listens at once, as below.
    if !lab_nemotron && model == "en" && whisper_suited() && whisper_present(&whisper_dir(&app)) && whisper_state() == "preparing" && !offline_en_installed(&app) {
        app.hub.broadcast(json!({ "type": "speech-engine", "engine": "whisper", "state": "preparing", "waiting": true, "since": whisper_since() }));
        let deadline = Instant::now() + WHISPER_PREPARE_WAIT;
        while whisper_state() == "preparing" && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }
    // Whisper turbo first, where this Mac is suited to it and it is ready. If it doesn't start (macOS dropped what it prepared,
    // the disk is nearly full), Nemotron listens at once and Whisper is prepared again in the background.
    if let Some((exe, wdir)) = pick_whisper(&app, model).filter(|_| !lab_nemotron) {
        match launch(&app, &detector, wdir.clone(), language.clone(), Some(exe), WHISPER_START_WAIT, true, model).await {
            Ok(session) => return Ok(session),
            Err(e) if start_cancelled() => return Err(e),
            Err(e) => {
                eprintln!("[Offline] Whisper turbo didn't start ({e}): listening with Nemotron, and preparing Whisper again.");
                set_whisper_state(&app, "preparing");
                prepare_whisper_in_background(&app, &wdir);
                // With no Nemotron to listen with (one model per device), Start waits for Whisper and tries it once more.
                if !offline_en_installed(&app) {
                    app.hub.broadcast(json!({ "type": "speech-engine", "engine": "whisper", "state": "preparing", "waiting": true, "since": whisper_since() }));
                    let deadline = Instant::now() + WHISPER_PREPARE_WAIT;
                    while whisper_state() == "preparing" && Instant::now() < deadline {
                        tokio::time::sleep(Duration::from_secs(1)).await;
                    }
                    if let Some((exe, wdir)) = pick_whisper(&app, model) {
                        if let Ok(session) = launch(&app, &detector, wdir, language.clone(), Some(exe), WHISPER_START_WAIT, true, model).await {
                            return Ok(session);
                        }
                    }
                }
            }
        }
    }
    let dir = model_dir(&app, model);
    // The Core ML engine's program, where this machine uses it.
    let coreml_exe = if uses_coreml(model) {
        if !coreml_supported() {
            let msg = "Offline listening on this Mac needs macOS 14 (Sonoma) or later: update macOS in System Settings → General → Software Update.";
            state(&app, "error", Some(("unsupported", msg.into())));
            return Err(json!({ "error": msg }));
        }
        match coreml_worker(&app) {
            Some(exe) => Some(exe),
            None => {
                let msg = "The offline speech engine is missing from this copy of Kairo: reinstall Kairo.";
                state(&app, "error", Some(("unknown", msg.into())));
                return Err(json!({ "error": msg }));
            }
        }
    } else {
        None
    };
    if !present_for(model, &dir) {
        let msg = if model == "multi" {
            "Offline model missing for this language: offline listening in it needs the offline model for other languages. Download it from Settings → Language, or listen with Deepgram."
        } else {
            "Offline model missing: download it from Settings → Language, or listen with Deepgram."
        };
        state(&app, "error", Some(("model-missing", msg.into())));
        return Err(json!({ "error": msg }));
    }
    launch(&app, &detector, dir, language, coreml_exe, START_WAIT, false, model).await
}

/// Starts one engine on a model folder and waits for it to be listening.
#[allow(clippy::too_many_arguments)]
async fn launch(
    app: &Shared,
    detector: &crate::detect::Detector,
    dir: std::path::PathBuf,
    language: Option<String>,
    coreml_exe: Option<std::path::PathBuf>,
    wait: Duration,
    whisper: bool,
    model: &str,
) -> Result<Session, Value> {
    let detector = detector.clone();
    detector.send(kairo_detect::engine::Event::Reset);
    detector.configure(|c| c.offline = true);
    let (tx, rx) = tokio::sync::mpsc::channel::<Bytes>(1024);
    *app.audio.lock().await = Some(tx);
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    // The engine runs in its own process (worker_main); this thread starts
    // it, feeds it and restarts it if it dies. Started: Ok once the model is
    // loaded and listening, or why it couldn't.
    let (started_tx, started_rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);
    let app2 = app.clone();
    if coreml_exe.is_some() && !whisper {
        // The engine being prepared (at launch, by setup, or by this start): Settings → Audio says
        // why Start is waiting (owner, 2026-10-30); a usual load of a second says nothing.
        if engine_state() == "preparing" {
            set_engine_state(app, "preparing", true);
        } else if engine_state() != "ready" {
            preparing_if_slow(app, LOADS.load(Ordering::SeqCst), true);
        }
        let _ = tokio::task::spawn_blocking(|| drop(PREPARING.lock())).await;
    }
    let uses_coreml = coreml_exe.is_some() && !whisper;
    let worker = std::thread::Builder::new()
        .name("offline-speech".into())
        .spawn(move || supervise(app2, detector, dir, language, coreml_exe, rx, flag, started_tx))
        .map_err(|e| json!({ "error": e.to_string() }))?;
    let started = tokio::task::spawn_blocking(move || started_rx.recv_timeout(wait).unwrap_or_else(|_| Err("the engine didn't start in time".into())))
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
    if let Err(e) = started {
        stop.store(true, Ordering::SeqCst);
        if start_cancelled() {
            return Err(json!({ "cancelled": true }));
        }
        if whisper {
            // The caller listens with Nemotron instead: no error to the screens.
            return Err(json!({ "error": e }));
        }
        let msg = format!("Offline engine failed to start: {e}");
        state(app, "error", Some(("unknown", msg.clone())));
        return Err(json!({ "error": msg }));
    }
    if uses_coreml && engine_state() != "ready" {
        set_engine_state(app, "ready", false);
    }
    // Which engine is listening, named on the operator's screen and in the log: with two engines on a Mac, a Start pressed
    // while Whisper was still being prepared left the owner unsure which one heard the service (28 Nov 2026).
    let using = if whisper { "Whisper turbo" } else { "Nemotron" };
    app.hub.broadcast(json!({ "type": "connection-state", "state": "connected", "engine": "offline", "using": using }));
    crate::routes::write_debug_global("server:listening-with", json!({ "using": using, "model": model }));
    eprintln!("[Offline] Listening ({}).", if whisper { "Whisper turbo".to_string() } else { format!("{model} model") });
    Ok(Session { stop, done: Some(worker) })
}

// ── The speech engine in its own process ─────────────────────────────────
// sherpa-onnx is C++: an error inside it can't be caught here, and it used
// to end the whole app mid-service (live, 2026-10-14). So the engine runs as
// a second copy of this program (`<exe> --kairo-speech-worker <model dir>
// <language|->`): audio in on stdin (u32 length + 16 kHz 16-bit PCM, a zero
// length to finish), what it heard out on stdout ("K1 " + JSON per line). If
// it dies, it's restarted; the audio meanwhile waits in the session's queue
// (~65 s) and is fed in once it's back, so nothing is lost and the screens
// never notice. Three deaths in a minute: it stops and says so.

/// Run as the first thing in `main`: if this process was started as the
/// speech engine, runs it and returns the exit code.
pub fn worker_main() -> Option<i32> {
    DISPATCHES.store(true, Ordering::SeqCst);
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some(PREPACK_FLAG) {
        let model = std::path::PathBuf::from(args.get(2)?);
        return Some(match crate::onnx_weights::prepack(&model, &crate::onnx_weights::stamp()) {
            Ok(()) => 0,
            Err(e) => {
                eprintln!("{e}");
                1
            }
        });
    }
    if args.get(1).map(String::as_str) != Some(WORKER_FLAG) {
        return None;
    }
    let dir = std::path::PathBuf::from(args.get(2)?);
    let language = args.get(3).filter(|l| l.as_str() != "-").cloned();
    Some(run_worker(&dir, language))
}

pub const WORKER_FLAG: &str = "--kairo-speech-worker";
/// Prepacks a model's weights (onnx_weights::prepack) in a process of its own: it briefly
/// needs 1.3 GB, which the caller's heap would otherwise keep until it exits.
const PREPACK_FLAG: &str = "--kairo-prepack-speech-model";
/// Whether this program runs [`worker_main`] first, so its own executable takes [`PREPACK_FLAG`].
static DISPATCHES: AtomicBool = AtomicBool::new(false);

fn prepack(encoder: &std::path::Path, stamp: &str) -> Result<(), String> {
    if !DISPATCHES.load(Ordering::SeqCst) {
        return crate::onnx_weights::prepack(encoder, stamp);
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut cmd = std::process::Command::new(exe);
    cmd.arg(PREPACK_FLAG).arg(encoder).stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let out = cmd.output().map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
}
const RESTARTS_PER_MINUTE: usize = 3;
/// Audio already sent that a restarted engine hears again first: the words
/// the old one hadn't settled, with lead-in for it to find its feet (8 s of
/// 64 ms frames).
const REPLAY_FRAMES: usize = 125;
/// Settled words remembered, so a restarted engine doesn't repeat them.
const REMEMBERED_WORDS: usize = 60;
/// Sound fed to the engine with nothing back for this long is noted in the log, and the engine is left running.
/// Restarting it then (as this did) only cost it the song or speech that followed: on the church PC (18 Dec 2026) every
/// one of the six restarts came in the hush or room tone around a song, the engine was never stuck, and each reload lost
/// what was sung next. The engine stops only when asked to, or when its process ends by itself.
const STUCK_SPEECH: Duration = Duration::from_secs(30);
/// A frame this loud somewhere is speech (or song), not room tone (deepgram.rs SPEECH_PEAK_MIN).
const SPEECH_PEAK_MIN: i32 = 1500;

/// Milliseconds of sound in a frame of 16 kHz 16-bit PCM (0 if it's quiet).
fn sound_ms(chunk: &[u8]) -> u64 {
    let peak = chunk.chunks_exact(2).step_by(4).map(|b| (i16::from_le_bytes([b[0], b[1]]) as i32).abs()).max().unwrap_or(0);
    if peak >= SPEECH_PEAK_MIN { (chunk.len() / 2) as u64 / 16 } else { 0 }
}

fn plain(w: &str) -> String {
    w.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase()
}

/// `text` without its opening words that were already settled (`said`): a restarted engine re-hears
/// the last few seconds. Its first words may be the end of what was settled (they're cut off), or
/// lie wholly inside it, the replay having started further back (then all of it is a repeat, and
/// `None` says the engine hasn't caught up yet). Only the end of what was settled was looked for, so
/// a replay starting mid-way went to the detector again, as new speech.
fn without_repeat(said: &std::collections::VecDeque<String>, text: &str) -> (String, bool) {
    let words: Vec<&str> = text.split_whitespace().collect();
    let said: Vec<&String> = said.iter().collect();
    let max = words.len().min(said.len());
    // The end of what was settled.
    let k = (1..=max).rev().find(|&k| said[said.len() - k..].iter().zip(&words[..k]).all(|(a, b)| **a == plain(b))).unwrap_or(0);
    if k > 0 {
        return (words[k..].join(" "), true);
    }
    // All of it inside what was settled, further back.
    let inside = !words.is_empty() && said.windows(words.len()).any(|w| w.iter().zip(&words).all(|(a, b)| **a == plain(b)));
    if inside {
        return (String::new(), false);
    }
    (text.to_string(), true)
}

/// Windows' counterpart of the worker's QoS: the whole process above normal (Windows threads don't
/// inherit a thread's priority, but every thread takes the process's class, the runtime's too), and
/// out of EcoQoS, which on a laptop puts a process it thinks is background on the efficiency cores
/// at low clock. Neither costs memory (the owner: nothing that grows Kairo's footprint on Windows,
/// so the weights aren't locked here as on macOS). Best effort: Windows before 10 1709 has no EcoQoS.
#[cfg(windows)]
fn above_normal_unthrottled() {
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, ProcessPowerThrottling, SetPriorityClass, SetProcessInformation, ABOVE_NORMAL_PRIORITY_CLASS, PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        PROCESS_POWER_THROTTLING_EXECUTION_SPEED, PROCESS_POWER_THROTTLING_STATE,
    };
    // The setting named in ControlMask and left out of StateMask: never throttled.
    let state = PROCESS_POWER_THROTTLING_STATE { Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION, ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED, StateMask: 0 };
    unsafe {
        let me = GetCurrentProcess();
        SetPriorityClass(me, ABOVE_NORMAL_PRIORITY_CLASS);
        SetProcessInformation(me, ProcessPowerThrottling, (&state as *const PROCESS_POWER_THROTTLING_STATE).cast(), std::mem::size_of_val(&state) as u32);
    }
}

/// What the server sends the worker: each chunk with when it arrived (for the catch-up rule), and what it says about
/// singing and music. `gone`: the server closed our input (stopped listening, or the server itself went): no one is
/// listening any more, so nothing still queued is decoded (it used to decode minutes of backlog for no one).
pub(crate) struct Input {
    pub(crate) rx: std::sync::mpsc::Receiver<Option<(Instant, Vec<u8>)>>,
    pub(crate) gone: Arc<AtomicBool>,
    pub(crate) singing: Arc<AtomicBool>,
    pub(crate) music: Arc<AtomicBool>,
}

pub(crate) fn read_input() -> Input {
    use std::io::Read;
    let (tx, rx) = std::sync::mpsc::channel::<Option<(Instant, Vec<u8>)>>();
    let gone = Arc::new(AtomicBool::new(false));
    let gone_reader = gone.clone();
    let singing = Arc::new(AtomicBool::new(false));
    let singing_reader = singing.clone();
    let music = Arc::new(AtomicBool::new(false));
    let music_reader = music.clone();
    std::thread::spawn(move || {
        let mut input = std::io::stdin().lock();
        loop {
            let mut len = [0u8; 4];
            if input.read_exact(&mut len).is_err() {
                gone_reader.store(true, Ordering::SeqCst);
                let _ = tx.send(None);
                return;
            }
            let frame = u32::from_le_bytes(len);
            if frame == SINGING_FRAME || frame == MUSIC_FRAME {
                let mut on = [0u8; 1];
                if input.read_exact(&mut on).is_err() {
                    gone_reader.store(true, Ordering::SeqCst);
                    let _ = tx.send(None);
                    return;
                }
                (if frame == SINGING_FRAME { &singing_reader } else { &music_reader }).store(on[0] == 1, Ordering::Relaxed);
                continue;
            }
            let n = u32::from_le_bytes(len) as usize;
            let mut buf = vec![0u8; n];
            if n == 0 || input.read_exact(&mut buf).is_err() {
                // A zero length is the server's "finish": the last words still matter.
                if n != 0 { gone_reader.store(true, Ordering::SeqCst); }
                let _ = tx.send(None);
                return;
            }
            if tx.send(Some((Instant::now(), buf))).is_err() {
                return;
            }
        }
    });
    Input { rx, gone, singing, music }
}

fn run_worker(dir: &std::path::Path, language: Option<String>) -> i32 {
    use std::io::Write;
    // Live speech goes before a browser tab or video player on a busy media machine (a YouTube
    // tab at 78% CPU had it skipping speech, 2026-10-26). Set before the model loads: the
    // runtime's threads, and the reader below, inherit it. Not user-interactive: that is the UI's.
    #[cfg(target_os = "macos")]
    unsafe {
        libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_USER_INITIATED, 0);
    }
    #[cfg(windows)]
    above_normal_unthrottled();
    if crate::lab::qwen3(dir) {
        return crate::lab_qwen3::run(dir);
    }
    let mut decoding = Decoding::live();
    let mut song = SongDecoding::default();
    let rec = match recognizer(dir, &decoding) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[Offline] {e}");
            return 2;
        }
    };
    let out = std::io::stdout();
    let say = |line: String| {
        let mut o = out.lock();
        let _ = writeln!(o, "K1 {line}");
        let _ = o.flush();
    };
    say("ready".into());
    let Input { rx, gone, singing, music } = read_input();
    eprintln!("[Offline] Decoding: {}", if decoding.beam { "beam search with the book names" } else { "greedy" });
    let mut heard = Transcriber::new(rec, language.clone());
    let emit = |h: Heard| {
        let (k, t) = match h {
            Heard::Interim(t) => ("i", t),
            Heard::Locked(t) => ("l", t),
            Heard::Final(t) => ("f", t),
        };
        say(json!({ "k": k, "t": t }).to_string());
    };
    let mut last_pump = Instant::now();
    let mut pace = Pace::default();
    loop {
        if gone.load(Ordering::SeqCst) {
            return 0;
        }
        match rx.recv_timeout(Duration::from_millis(15)) {
            Ok(Some((arrived, chunk))) => {
                let sung = singing.load(Ordering::Relaxed);
                if too_far_behind(arrived.elapsed(), pace.value()) || (sung && arrived.elapsed() > MAX_BEHIND_SINGING) {
                    // Behind live speech and not catching up: drop what is waiting, say so, start
                    // fresh at the newest.
                    let mut dropped = chunk.len() / 2;
                    let mut ended = false;
                    while let Ok(next) = rx.try_recv() {
                        match next {
                            Some((_, c)) => dropped += c.len() / 2,
                            None => { ended = true; break; }
                        }
                    }
                    if let Some(h) = heard.cut() {
                        emit(h);
                    }
                    say(json!({ "k": "s", "ms": dropped * 1000 / SAMPLE_RATE_HZ, "sung": sung }).to_string());
                    if ended {
                        return 0;
                    }
                    continue;
                }
                let samples: Vec<f32> = chunk.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
                let started = Instant::now();
                heard.accept(&samples);
                pace.add(samples.len() as f64 / SAMPLE_RATE_HZ as f64, started.elapsed());
                // Beam search costs more: a computer that falls behind with it decodes greedily
                // for the rest of the service, from the next sentence.
                // Music for a while: decoded for a song (more of it said); gone for a while: for speech again.
                let swap_song = song.chunk(music.load(Ordering::Relaxed), (samples.len() * 1000 / SAMPLE_RATE_HZ) as u64);
                if let Some(on) = swap_song {
                    decoding.blank_penalty = if on { SONG_BLANK_PENALTY } else { BLANK_PENALTY };
                    match recognizer(dir, &decoding) {
                        Ok(r) => {
                            if let Some(h) = heard.cut() {
                                emit(h);
                            }
                            heard = Transcriber::new(r, language.clone());
                            eprintln!("[Offline] Decoding for {} from now", if on { "a song" } else { "speech" });
                        }
                        Err(e) => eprintln!("[Offline] {e}"),
                    }
                }
                if decoding.beam && pace.full() && pace.value() < BEAM_MIN_PACE {
                    let slow = pace.value();
                    decoding = Decoding { blank_penalty: decoding.blank_penalty, ..Decoding::default() };
                    match recognizer(dir, &decoding) {
                        Ok(r) => {
                            if let Some(h) = heard.cut() {
                                emit(h);
                            }
                            heard = Transcriber::new(r, language.clone());
                            pace = Pace::default();
                            eprintln!("[Offline] Decoding greedy from now: beam search ran at {slow:.1}x real time");
                        }
                        Err(e) => eprintln!("[Offline] {e}"),
                    }
                }
            }
            Ok(None) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                if let Some(h) = heard.finish() {
                    emit(h);
                }
                return 0;
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
        }
        if last_pump.elapsed() >= POLL {
            last_pump = Instant::now();
            for h in heard.pump() {
                emit(h);
            }
            // Decoding happens here: its time counts against the audio accepted since.
            pace.add(0.0, last_pump.elapsed());
        }
    }
}

pub(crate) enum FromWorker {
    Ready,
    Heard(Heard),
    /// Recognition had fallen behind: this much waiting audio was dropped to stay live (and
    /// whether it was singing).
    Skipped(u64, bool),
    Gone,
}

/// One engine process, and a thread reading what it says.
/// `coreml`: the Core ML engine's program (coreml_worker), else this program's own ONNX engine.
pub(crate) fn spawn_worker(dir: &std::path::Path, language: &Option<String>, coreml: Option<&std::path::Path>) -> Result<(std::process::Child, std::sync::mpsc::Receiver<FromWorker>), String> {
    use std::io::BufRead;
    let mut cmd = match coreml {
        Some(exe) => std::process::Command::new(exe),
        None => {
            let mut c = std::process::Command::new(std::env::current_exe().map_err(|e| e.to_string())?);
            c.arg(WORKER_FLAG);
            c
        }
    };
    cmd.arg(dir).arg(language.as_deref().unwrap_or("-"));
    // A separate engine program's own notes (its load time, a line a minute on its passes) go to Kairo's log as well as the
    // console, so a service's log says how fast speech ran on that computer. The built-in engine writes to the console itself.
    let separate = coreml.is_some();
    cmd.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(if separate { std::process::Stdio::piped() } else { std::process::Stdio::inherit() });
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| format!("couldn't start the speech engine: {e}"))?;
    if let Some(err) = child.stderr.take() {
        std::thread::spawn(move || {
            for line in std::io::BufReader::new(err).lines() {
                let Ok(line) = line else { break };
                eprintln!("{line}");
                if line.starts_with("[Whisper]") {
                    crate::routes::write_debug_global("server:engine-note", json!({ "text": line }));
                }
            }
        });
    }
    let stdout = child.stdout.take().ok_or("the speech engine has no output")?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in std::io::BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            let Some(body) = line.strip_prefix("K1 ") else { continue };
            let msg = if body == "ready" {
                FromWorker::Ready
            } else {
                let Ok(v) = serde_json::from_str::<Value>(body) else { continue };
                let t = v["t"].as_str().unwrap_or("").to_string();
                if v["k"] == "s" {
                    if tx.send(FromWorker::Skipped(v["ms"].as_u64().unwrap_or(0), v["sung"].as_bool().unwrap_or(false))).is_err() { return; }
                    continue;
                }
                FromWorker::Heard(match v["k"].as_str() {
                    Some("f") => Heard::Final(t),
                    Some("l") => Heard::Locked(t),
                    _ => Heard::Interim(t),
                })
            };
            if tx.send(msg).is_err() {
                return;
            }
        }
        let _ = tx.send(FromWorker::Gone);
    });
    Ok((child, rx))
}

fn supervise(
    app: Shared,
    detector: crate::detect::Detector,
    dir: std::path::PathBuf,
    language: Option<String>,
    coreml: Option<std::path::PathBuf>,
    mut audio: tokio::sync::mpsc::Receiver<Bytes>,
    stopping: Arc<AtomicBool>,
    started: std::sync::mpsc::SyncSender<Result<(), String>>,
) {
    use std::io::Write;
    let hub = app.hub.clone();
    // What the engine is, and one line a minute about how it is doing, in the log: so a service's log shows the engine used, its updates
    // and sentences, and its memory on this computer.
    let engine = match coreml.as_deref().and_then(|p| p.file_stem()).and_then(|n| n.to_str()) {
        Some("kairo-whisper-speech") => "whisper-turbo",
        Some("kairo-whisper-ggml") => "whisper-turbo-gpu",
        Some(_) => "nemotron-coreml",
        None => "nemotron-onnx",
    };
    let updates = std::cell::Cell::new(0u32);
    let sentences = std::cell::Cell::new(0u32);
    let mut last_report = Instant::now();
    // Settled words so far (for a restarted engine's overlap), and whether
    // the engine was just restarted and may still be repeating them.
    let mut said: std::collections::VecDeque<String> = Default::default();
    let catching_up = std::cell::Cell::new(false);
    let mut tell = |h: Heard| {
        crate::audio_stats::STATS.engine_results.fetch_add(1, Ordering::Relaxed);
        match &h {
            Heard::Interim(_) => updates.set(updates.get() + 1),
            Heard::Final(_) | Heard::Locked(_) => sentences.set(sentences.get() + 1),
        }
        let h = if catching_up.get() {
            // Still re-hearing what was settled: nothing new yet, and still catching up.
            let mut caught = true;
            let mut strip = |t: &str| {
                let (rest, past) = without_repeat(&said, t);
                caught = past;
                rest
            };
            let h = match h {
                Heard::Interim(t) => Heard::Interim(strip(&t)),
                Heard::Locked(t) => Heard::Locked(strip(&t)),
                Heard::Final(t) => Heard::Final(strip(&t)),
            };
            if !caught {
                return;
            }
            h
        } else {
            h
        };
        if let Heard::Locked(t) | Heard::Final(t) = &h {
            if t.is_empty() {
                return;
            }
            catching_up.set(false);
            said.extend(t.split_whitespace().map(plain));
            while said.len() > REMEMBERED_WORDS {
                said.pop_front();
            }
        }
        if let Heard::Interim(t) = &h {
            if t.is_empty() {
                return;
            }
        }
        match h {
            Heard::Final(text) => detector.speech(&hub, &text, true, 0.9, true, None, false),
            Heard::Locked(text) => detector.speech(&hub, &text, true, 0.9, false, None, true),
            Heard::Interim(text) => detector.speech(&hub, &text, false, 0.85, false, None, false),
        }
    };
    let mut started = Some(started);
    let mut deaths: std::collections::VecDeque<Instant> = Default::default();
    let mut recent: std::collections::VecDeque<Bytes> = Default::default();
    loop {
        // Start (or restart) the engine and wait for its model to load. The
        // audio queue isn't read meanwhile: it holds what's said.
        let ready = spawn_worker(&dir, &language, coreml.as_deref()).and_then(|w| wait_ready(w, &stopping, if crate::lab::coreml(&dir) { LAB_COREML_WAIT } else { START_WAIT }));
        let (mut child, from) = match ready {
            Ok(w) => w,
            Err(e) => {
                if let Some(s) = started.take() {
                    let _ = s.send(Err(e));
                    return;
                }
                if stopping.load(Ordering::SeqCst) {
                    return;
                }
                eprintln!("[Offline] Speech engine couldn't restart: {e}");
                state(&app, "error", Some(("unknown", format!("The offline speech engine stopped and couldn't restart: {e}"))));
                return;
            }
        };
        if let Some(s) = started.take() {
            let _ = s.send(Ok(()));
        } else {
            state(&app, "connected", None);
            eprintln!("[Offline] Speech engine back — catching up on the audio held meanwhile");
        }
        let mut input = child.stdin.take();
        let mut dead = false;
        // Sound fed since the engine last said anything: an engine alive but stuck is restarted.
        let mut unanswered_ms = 0u64;
        // What this engine was last told about singing (a restarted one starts out not told).
        let mut told_singing = false;
        let mut told_music = false;
        let decodes_for_songs = coreml.as_deref().is_none_or(|exe| exe.file_stem().is_some_and(|n| n == "kairo-coreml-speech"));
        // After a restart: the last seconds again first (see REPLAY_FRAMES).
        if !recent.is_empty() {
            catching_up.set(true);
            let w = input.as_mut().expect("engine input");
            for chunk in &recent {
                if w.write_all(&(chunk.len() as u32).to_le_bytes()).and_then(|_| w.write_all(chunk)).is_err() {
                    dead = true;
                    break;
                }
            }
        }
        loop {
            if last_report.elapsed() >= Duration::from_secs(60) {
                last_report = Instant::now();
                let mem = helper_memory_mb(child.id());
                let (u, s) = (updates.take(), sentences.take());
                eprintln!("[Offline] last minute: {engine}, {u} updates, {s} sentences, helper memory {} MB", mem.map_or("?".to_string(), |m| m.to_string()));
                crate::routes::write_debug_global("server:engine-minute", json!({ "engine": engine, "updates": u, "sentences": s, "helperMemoryMB": mem }));
            }
            while let Ok(m) = from.try_recv() {
                match m {
                    FromWorker::Heard(h) => {
                        unanswered_ms = 0;
                        tell(h)
                    }
                    // A song dropped to stay live is no loss: logged, not put to the operator.
                    FromWorker::Skipped(ms, true) => {
                        unanswered_ms = 0;
                        crate::routes::write_debug_global("server:singing-skipped", json!({ "skippedMs": ms }))
                    }
                    FromWorker::Skipped(ms, false) => {
                        unanswered_ms = 0;
                        // Said, in the log and to the operator: this computer can't keep up.
                        crate::routes::write_debug_global("server:speech-behind", json!({ "skippedMs": ms }));
                        hub.broadcast(json!({ "type": "speech-behind", "skippedMs": ms }));
                        // Voice it dropped unheard is no interpreter.
                        if let Some(c) = crate::interpretation::with(|i| i.speech_dropped()) {
                            crate::detect::announce_interpretation(&hub, c);
                        }
                    }
                    FromWorker::Gone => dead = true,
                    FromWorker::Ready => {}
                }
            }
            if dead {
                break;
            }
            if stopping.load(Ordering::SeqCst) {
                // Finish: the last words, then the engine ends itself.
                if let Some(mut w) = input.take() {
                    let _ = w.write_all(&0u32.to_le_bytes());
                }
                let deadline = Instant::now() + Duration::from_secs(3);
                while Instant::now() < deadline {
                    match from.recv_timeout(Duration::from_millis(50)) {
                        Ok(FromWorker::Heard(h)) => tell(h),
                        Ok(FromWorker::Gone) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                        _ => {}
                    }
                }
                let _ = child.kill();
                let _ = child.wait();
                return;
            }
            let singing = crate::music::SINGING.load(Ordering::Relaxed);
            if singing != told_singing {
                told_singing = singing;
                let w = input.as_mut().expect("engine input");
                if w.write_all(&SINGING_FRAME.to_le_bytes()).and_then(|_| w.write_all(&[singing as u8])).is_err() {
                    dead = true;
                }
            }
            // The ONNX engine (this program's worker) and the Core ML Nemotron decode for a song; Whisper's helpers know the
            // singing frame alone.
            let music = crate::music::MUSIC_HEARD.load(Ordering::Relaxed);
            if decodes_for_songs && music != told_music {
                told_music = music;
                let w = input.as_mut().expect("engine input");
                if w.write_all(&MUSIC_FRAME.to_le_bytes()).and_then(|_| w.write_all(&[music as u8])).is_err() {
                    dead = true;
                }
            }
            let mut got = false;
            while let Ok(chunk) = audio.try_recv() {
                got = true;
                let w = input.as_mut().expect("engine input");
                if w.write_all(&(chunk.len() as u32).to_le_bytes()).and_then(|_| w.write_all(&chunk)).is_err() {
                    dead = true;
                    break;
                }
                crate::audio_stats::STATS.engine_frames.fetch_add(1, Ordering::Relaxed);
                // Music without words (a band playing, singing heard) is sound an engine rightly says nothing to.
                let music = crate::music::SINGING.load(Ordering::Relaxed) || crate::music::MUSIC_HEARD.load(Ordering::Relaxed);
                if music { unanswered_ms = 0 } else { unanswered_ms += sound_ms(&chunk) }
                recent.push_back(chunk);
                if recent.len() > REPLAY_FRAMES {
                    recent.pop_front();
                }
            }
            if dead {
                break;
            }
            if unanswered_ms > STUCK_SPEECH.as_millis() as u64 {
                eprintln!("[Offline] {} s of sound with nothing heard back", unanswered_ms / 1000);
                crate::routes::write_debug_global("server:speech-engine-stuck", json!({ "soundMs": unanswered_ms }));
                unanswered_ms = 0;
            }
            if !got {
                std::thread::sleep(Duration::from_millis(15));
            }
        }
        // It died. Restart it — unless it keeps dying. (Killed first: one that closed its output
        // but hangs on teardown would block this wait, and the restart, for good.)
        let _ = child.kill();
        let status = child.wait().map(|s| s.to_string()).unwrap_or_default();
        let now = Instant::now();
        deaths.push_back(now);
        while deaths.front().is_some_and(|t| now.duration_since(*t) > Duration::from_secs(60)) {
            deaths.pop_front();
        }
        crate::routes::write_debug_line(&app, "server:speech-engine", json!({ "stopped": status, "recentStops": deaths.len() }));
        if deaths.len() >= RESTARTS_PER_MINUTE {
            eprintln!("[Offline] Speech engine stopped {} times in a minute ({status}) — giving up", deaths.len());
            state(&app, "error", Some(("unknown", "The offline speech engine keeps stopping. Stop and start listening again; if it keeps happening, switch the Speech Engine in Settings → Audio.".into())));
            return;
        }
        eprintln!("[Offline] Speech engine stopped ({status}) — restarting; what's said meanwhile is kept");
        state(&app, "reconnecting", None);
    }
}

/// The resident memory of the engine's process, in MB, where the system can say (macOS and Linux).
fn helper_memory_mb(pid: u32) -> Option<u64> {
    #[cfg(unix)]
    {
        let out = std::process::Command::new("ps").args(["-o", "rss=", "-p", &pid.to_string()]).output().ok()?;
        String::from_utf8_lossy(&out.stdout).trim().parse::<u64>().ok().map(|kb| kb / 1024)
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        None
    }
}

/// After a session: the audio channel closed, the state told.
pub async fn stopped(app: &Shared) {
    *app.audio.lock().await = None;
    if let Some((_, d)) = app.ready() {
        d.configure(|c| c.offline = false);
    }
    state(app, "disconnected", None);
}

#[cfg(test)]
mod tests {

    #[test]
    fn songs_are_decoded_for_after_a_while_of_music_and_speech_after_a_while_without() {
        let mut d = super::SongDecoding::default();
        assert_eq!((0..20).filter_map(|_| d.chunk(true, 500)).collect::<Vec<_>>(), vec![true], "on after 8 s of music, once");
        assert_eq!(d.chunk(false, 3000), None, "a pause in the song changes nothing");
        assert_eq!(d.chunk(true, 500), None);
        assert_eq!((0..20).filter_map(|_| d.chunk(false, 500)).collect::<Vec<_>>(), vec![false], "off after 8 s without");
    }
    #[test]
    fn live_speech_stays_live() {
        use std::time::Duration;
        let slow = 1.0;
        let fast = 7.0;
        assert!(!super::too_far_behind(Duration::from_millis(500), slow), "a normal wait is decoded");
        assert!(!super::too_far_behind(super::MAX_BEHIND, slow), "exactly at the limit is still decoded");
        assert!(super::too_far_behind(super::MAX_BEHIND + Duration::from_millis(1), slow), "too slow to catch up: dropped");
        assert!(!super::too_far_behind(super::MAX_BEHIND + Duration::from_secs(5), fast), "catching up: kept");
        assert!(super::too_far_behind(super::MAX_BEHIND_HARD + Duration::from_millis(1), fast), "too old even when catching up");
    }

    #[test]
    fn a_stall_barely_moves_the_pace() {
        use std::time::Duration;
        let mut pace = super::Pace::default();
        assert!(pace.value().is_infinite(), "nothing measured yet: assumed able");
        for _ in 0..50 {
            pace.add(0.56, Duration::from_millis(80));
        }
        pace.add(0.56, Duration::from_secs(5));
        assert!(pace.value() > super::MIN_PACE, "one 5 s stall in 30 s of audio: {}", pace.value());
        for _ in 0..60 {
            pace.add(0.56, Duration::from_millis(1100));
        }
        assert!(pace.value() < super::MIN_PACE, "slower than real time: {}", pace.value());
    }

    #[test]
    fn a_restarted_engine_does_not_repeat_settled_words() {
        let said: std::collections::VecDeque<String> = ["through", "this", "testimony"].iter().map(|w| w.to_string()).collect();
        let rest = |t: &str| super::without_repeat(&said, t).0;
        assert_eq!(rest("this testimony, Ephesians two six came"), "Ephesians two six came");
        assert_eq!(rest("Ephesians two six"), "Ephesians two six");
        assert_eq!(rest("Testimony."), "");
    }

    #[test]
    fn a_restarted_engine_replaying_from_further_back_says_nothing_new_yet() {
        // Remembered as the app remembers settled words: plain, lowercase.
        let said: std::collections::VecDeque<String> = "we read in Romans eight that all things work together".split(' ').map(super::plain).collect();
        assert_eq!(super::without_repeat(&said, "Romans eight that all"), (String::new(), false), "inside what was settled: still catching up");
        assert_eq!(super::without_repeat(&said, "work together for good"), ("for good".to_string(), true));
    }

    #[test]
    fn book_names_in_the_models_pieces() {
        let vocab: std::collections::HashSet<String> = ["\u{2581}J", "er", "em", "iah", "\u{2581}Song", "\u{2581}of", "\u{2581}Sol", "omon", "e", "r", "m", "i", "a", "h"].iter().map(|s| s.to_string()).collect();
        assert_eq!(super::pieces("Jeremiah", &vocab).unwrap(), ["\u{2581}J", "er", "em", "iah"]);
        assert_eq!(super::pieces("Song of Solomon", &vocab).unwrap().len(), 4);
        assert!(super::pieces("Zz", &vocab).is_none());
    }

    #[test]
    fn languages_choose_the_model() {
        assert_eq!(super::model_for("en-US").0, "en");
        assert_eq!(super::model_for("ja"), ("multi", Some("ja-JP".to_string())));
    }
}

#[cfg(test)]
mod stable_copy_tests {
    use super::stable_copy;

    #[test]
    fn the_copy_is_left_alone_unless_the_program_changed() {
        let dir = std::env::temp_dir().join(format!("kairo-stable-copy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (bundled, copy) = (dir.join("bundled"), dir.join("engine").join("program"));
        std::fs::write(&bundled, b"one").unwrap();
        assert_eq!(stable_copy(&bundled, &copy).as_deref(), Some(copy.as_path()));
        let first = std::fs::metadata(&copy).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        std::fs::write(&bundled, b"one").unwrap(); // an update that brought the same program
        stable_copy(&bundled, &copy).unwrap();
        assert_eq!(std::fs::metadata(&copy).unwrap().modified().unwrap(), first, "same bytes: not touched");
        std::fs::write(&bundled, b"two").unwrap();
        stable_copy(&bundled, &copy).unwrap();
        assert_eq!(std::fs::read(&copy).unwrap(), b"two", "changed program: replaced");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod one_load_at_a_time_tests {
    use super::{wait_prepared, PREPARING, WARMING_UP};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::{Duration, Instant};

    #[test]
    fn a_second_engine_waits_for_the_launch_load_and_gives_up_when_stopped() {
        let stop = AtomicBool::new(false);
        WARMING_UP.store(true, Ordering::SeqCst);
        let freed = std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(150));
            let _held = PREPARING.lock();
            WARMING_UP.store(false, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(300));
        });
        let t = Instant::now();
        assert!(wait_prepared(&stop));
        assert!(t.elapsed() >= Duration::from_millis(400), "waited for the launch load to finish, not just to start");
        freed.join().unwrap();

        WARMING_UP.store(true, Ordering::SeqCst);
        stop.store(true, Ordering::SeqCst);
        assert!(!wait_prepared(&stop), "a stopped guide stops waiting");
        WARMING_UP.store(false, Ordering::SeqCst);
    }
}
