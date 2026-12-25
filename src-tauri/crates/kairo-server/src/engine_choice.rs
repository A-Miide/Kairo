//! Which engine listens to an English service, chosen from this computer's hardware (`capability::tier`): Parakeet Ultra where
//! the graphics hardware runs it, Nemotron everywhere else. The operator never picks one, and only the one that fits is
//! downloaded.
//!
//! **Off for now** ([`on`]): Ultra hasn't been shown to beat Nemotron. Off, everything here answers "Nemotron" and does nothing.
//!
//! Ultra listens only once it is downloaded and has passed [`time_engine`] on this computer. Until then, and whenever it is
//! missing, doesn't load, keeps stopping or is too slow, Nemotron listens and nothing is said on screen; the log says why
//! ("server:engine-choice"). What the check found is kept in `engine-check.json` beside the models.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::capability::Tier;
use crate::Shared;

/// The one switch for developers: `KAIRO_ENGINE_BY_HARDWARE=1` lets Kairo choose the engine. Without it, Nemotron as always.
pub fn on() -> bool {
    std::env::var("KAIRO_ENGINE_BY_HARDWARE").as_deref() == Ok("1")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Engine {
    Nemotron,
    Ultra,
}

/// The engine this kind of computer is meant to have. A graphics card counts once there is an Ultra that runs on one
/// (docs/ENGINE_BY_HARDWARE.md says what that takes); until then those computers keep Nemotron.
pub fn suited(tier: Tier) -> Engine {
    match tier {
        Tier::Neural => Engine::Ultra,
        Tier::Gpu | Tier::Standard => Engine::Nemotron,
    }
}

/// What the check of Ultra found on this computer, for one version of the model.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Checked {
    pub version: String,
    pub ok: bool,
    /// Why not, for the log.
    #[serde(default)]
    pub why: String,
    /// Seconds of sound heard per second of work.
    #[serde(default)]
    pub pace: f64,
}

/// What is known when choosing.
#[derive(Clone, Copy, Debug)]
pub struct Known {
    pub suited: Engine,
    pub nemotron_installed: bool,
    pub ultra_installed: bool,
    /// The check's answer; `None`: not checked yet.
    pub ultra_ok: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Plan {
    /// What listens now. It may not be installed: then `fetch` is what to download.
    pub listen: Engine,
    /// The one engine worth downloading here, if any.
    pub fetch: Option<Engine>,
}

pub fn plan(k: Known) -> Plan {
    let nemotron = Plan { listen: Engine::Nemotron, fetch: (!k.nemotron_installed).then_some(Engine::Nemotron) };
    if k.suited == Engine::Nemotron || k.ultra_ok == Some(false) {
        return nemotron;
    }
    match (k.ultra_installed, k.ultra_ok) {
        (true, Some(true)) => Plan { listen: Engine::Ultra, fetch: None },
        // Not checked yet: Nemotron meanwhile, where there is one.
        (true, _) => Plan { listen: if k.nemotron_installed { Engine::Nemotron } else { Engine::Ultra }, fetch: None },
        (false, _) => Plan { listen: Engine::Nemotron, fetch: Some(Engine::Ultra) },
    }
}

fn this_computer() -> Engine {
    static SUITED: std::sync::OnceLock<Engine> = std::sync::OnceLock::new();
    *SUITED.get_or_init(|| if crate::offline::coreml_supported() { suited(crate::capability::tier(&crate::capability::detect())) } else { Engine::Nemotron })
}

/// The plan for this computer now. Kairo Lab keeps its own picker (lab.rs).
pub fn now(app: &Shared) -> Plan {
    if !on() || crate::lab::is_lab() {
        return Plan { listen: Engine::Nemotron, fetch: None };
    }
    plan(Known {
        suited: this_computer(),
        nemotron_installed: crate::offline::present_for("en", &crate::offline::nemotron_dir(app)),
        ultra_installed: crate::installer::ultra_present(&ultra_dir(app)),
        ultra_ok: checked(&app.cfg.models_dir).map(|c| c.ok),
    })
}

pub fn ultra_dir(app: &Shared) -> PathBuf {
    app.cfg.models_dir.join(crate::installer::ULTRA_DIR)
}

/// The engine to download when the operator asks for the English model: the one that fits, or what is there already.
pub fn to_install(app: &Shared) -> Engine {
    let p = now(app);
    p.fetch.unwrap_or(p.listen)
}

fn check_file(models: &Path) -> PathBuf {
    models.join("engine-check.json")
}

/// The check's answer for the version of Ultra this Kairo uses.
pub fn checked(models: &Path) -> Option<Checked> {
    let c: Checked = serde_json::from_slice(&std::fs::read(check_file(models)).ok()?).ok()?;
    (c.version == crate::installer::ULTRA_VERSION).then_some(c)
}

fn remember(models: &Path, ok: bool, why: &str, pace: f64) {
    let c = Checked { version: crate::installer::ULTRA_VERSION.into(), ok, why: why.into(), pace };
    crate::routes::write_debug_global("server:engine-choice", json!({ "engine": if ok { "ultra" } else { "nemotron" }, "why": why, "pace": (pace * 10.0).round() / 10.0 }));
    eprintln!("[Engine] Ultra {} on this computer{}", if ok { "keeps up" } else { "is not used" }, if why.is_empty() { format!(" ({pace:.1}x real time)") } else { format!(": {why}") });
    if let Err(e) = std::fs::write(check_file(models), serde_json::to_vec_pretty(&c).unwrap_or_default()) {
        eprintln!("[Engine] the check's answer couldn't be kept: {e}");
    }
}

/// Ultra let a service down (didn't load, or kept stopping): Nemotron from now on, on this computer.
pub fn failed(app: &Shared, why: &str) {
    remember(&app.cfg.models_dir, false, why, 0.0);
    follow(app.clone());
}

/// What takes over from Ultra during a service: Nemotron's folder, when it is installed.
pub fn stand_in(app: &Shared, listening_from: &Path) -> Option<PathBuf> {
    let dir = crate::offline::nemotron_dir(app);
    (on() && listening_from == ultra_dir(app) && crate::offline::present_for("en", &dir)).then_some(dir)
}

// ── Does it keep up here? ────────────────────────────────────────────────

/// Ultra must hear sound at least this much faster than it is spoken. It hears the sentence so far every 0.6 s, so at this
/// pace a pass takes 0.3 s at most on average and leaves the computer half free. The sound has no pauses, which is the
/// hardest case: an 8 GB M1 busy with other work did 1.4 to 2.0 (22 December 2026).
pub const MIN_PACE: f64 = 2.0;
const TRIES: usize = 3;
/// The sound it is timed on, in seconds; the first [`WARM_UP`] of it are not counted.
const TIMED: usize = 20;
const WARM_UP: usize = 4;
const FRAMES_A_SECOND: usize = 10;

/// Fast enough? `spans`: how long each tenth of a second of sound took, in order.
pub fn pace_of(spans: &[Duration]) -> f64 {
    let counted = spans.get(WARM_UP * FRAMES_A_SECOND..).unwrap_or(&[]);
    let busy: f64 = counted.iter().map(Duration::as_secs_f64).sum();
    if counted.is_empty() || busy <= 0.0 { 0.0 } else { counted.len() as f64 / FRAMES_A_SECOND as f64 / busy }
}

/// Steady noise, 16 kHz 16-bit: loud enough that the engine listens to every bit of it.
fn sound(n: usize, seed: &mut u32) -> Vec<u8> {
    (0..n)
        .flat_map(|_| {
            *seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (((*seed >> 16) as i32 - 32_768) as i16 / 8).to_le_bytes()
        })
        .collect()
}

/// Starts the engine on `dir` and times it on [`TIMED`] seconds of sound, every frame answered before the next. `None` when
/// `give_way` was set meanwhile (someone pressed Start).
pub fn time_engine(exe: &Path, dir: &Path, give_way: &AtomicBool, load: Duration) -> Option<Result<f64, String>> {
    let result = time_now(exe, dir, give_way, load);
    if give_way.load(Ordering::SeqCst) { None } else { Some(result) }
}

fn time_now(exe: &Path, dir: &Path, give_way: &AtomicBool, load: Duration) -> Result<f64, String> {
    use std::io::{BufRead, Write};
    use std::process::Stdio;
    let mut child = std::process::Command::new(exe)
        .arg(dir)
        .arg("-")
        .env("KAIRO_SPEECH_ACK", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("it couldn't be started: {e}"))?;
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    if let Some(out) = child.stdout.take() {
        std::thread::spawn(move || {
            for line in std::io::BufReader::new(out).lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    return;
                }
            }
        });
    }
    let wait_for = |what: &str, wait: Duration| -> Result<(), String> {
        let until = Instant::now() + wait;
        while Instant::now() < until && !give_way.load(Ordering::SeqCst) {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(line) if line.contains(what) => return Ok(()),
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return Err("it stopped".into()),
                _ => {}
            }
        }
        Err("it took too long".into())
    };
    let mut timed = || -> Result<f64, String> {
        wait_for("K1 ready", load)?;
        let mut input = child.stdin.take().ok_or("it has no input")?;
        let (mut spans, mut seed) = (Vec::new(), 7);
        // Hopelessly slow is known long before the end.
        let give_up = Instant::now() + Duration::from_secs(TIMED as u64);
        for _ in 0..TIMED * FRAMES_A_SECOND {
            let frame = sound(crate::offline::SAMPLE_RATE_HZ / FRAMES_A_SECOND, &mut seed);
            let started = Instant::now();
            input.write_all(&(frame.len() as u32).to_le_bytes()).and_then(|()| input.write_all(&frame)).map_err(|_| "it stopped")?;
            wait_for("\"a\"", give_up.saturating_duration_since(started))?;
            spans.push(started.elapsed());
        }
        Ok(pace_of(&spans))
    };
    let result = timed();
    let _ = child.kill();
    let _ = child.wait();
    result
}

/// Set while the check may be interrupted: Start listening goes first, and the check runs again another time.
static GIVE_WAY: AtomicBool = AtomicBool::new(false);

/// Start was pressed: a check under way beside it stops at once.
pub fn give_way() {
    GIVE_WAY.store(true, Ordering::SeqCst);
}

/// Checks the downloaded Ultra and remembers the answer: `Some(true)`, it listens from the next Start. `None`: not now,
/// something is being listened to.
pub async fn check(app: &Shared) -> Option<bool> {
    {
        let listening = app.listening.lock().await;
        if listening.is_some() {
            return None;
        }
        GIVE_WAY.store(false, Ordering::SeqCst);   // with the lock held: a Start after this is heard
    }
    let app = app.clone();
    tokio::task::spawn_blocking(move || check_now(&app)).await.ok().flatten()
}

/// The best of up to `tries` timings, stopping at the first that is fast enough: a computer busy with something else for a
/// moment must not lose the engine for good.
fn best_of(tries: usize, mut time: impl FnMut() -> Option<Result<f64, String>>) -> Option<Result<f64, String>> {
    let mut best = time()?;
    for _ in 1..tries {
        if !matches!(best, Ok(pace) if pace < MIN_PACE) {
            break;
        }
        let next = time()?;
        if matches!((&next, &best), (Ok(a), Ok(b)) if a > b) {
            best = next;
        }
    }
    Some(best)
}

fn check_now(app: &Shared) -> Option<bool> {
    let exe = crate::offline::coreml_worker(app)?;
    let nothing_else = !crate::offline::present_for("en", &crate::offline::nemotron_dir(app));
    // With no other engine Start has to wait for this one anyway, rather than load it a second time beside the check.
    let _held = nothing_else.then(crate::offline::hold_loading);
    let never = AtomicBool::new(false);
    let give_way = if nothing_else { &never } else { &GIVE_WAY };
    let (ok, why, pace) = match best_of(TRIES, || time_engine(&exe, &ultra_dir(app), give_way, crate::offline::PREPARE_WAIT))? {
        Ok(pace) if pace >= MIN_PACE => (true, String::new(), pace),
        Ok(pace) => (false, "it is too slow".to_string(), pace),
        Err(e) => (false, e, 0.0),
    };
    remember(&app.cfg.models_dir, ok, &why, pace);
    Some(ok)
}

/// Brings this computer to the engine that fits it, quietly: downloads it beside the one in use and checks it, between
/// services. A computer with no speech model yet waits for the operator's own Download (Settings, or the first tour).
pub fn follow(app: Shared) {
    if !on() || crate::lab::is_lab() {
        return;
    }
    tokio::spawn(async move {
        let has_one = |app: &Shared| crate::routes_misc::offline_present(app, "en") || checked(&app.cfg.models_dir).is_some();
        if !has_one(&app) {
            return;
        }
        if let Some(engine) = now(&app).fetch {
            if engine == Engine::Ultra && !room_for_both(&app) {
                crate::routes::write_debug_global("server:engine-choice", json!({ "engine": "nemotron", "why": "the disk has no room for Ultra beside it" }));
                return;
            }
            if let Err(e) = crate::installer::fetch_quietly(&app, engine).await {
                eprintln!("[Engine] {engine:?} wasn't downloaded: {e}");
                return;
            }
        }
        let unchecked = |app: &Shared| crate::installer::ultra_present(&ultra_dir(app)) && this_computer() == Engine::Ultra && checked(&app.cfg.models_dir).is_none();
        while unchecked(&app) {
            if check(&app).await.is_none() {
                tokio::time::sleep(Duration::from_secs(60)).await;
            }
        }
    });
}

/// Room for Ultra, with what macOS needs free to keep a model prepared (offline.rs) still free afterwards.
fn room_for_both(app: &Shared) -> bool {
    let needed = crate::offline::ROOM_FOR_PREPARED_MODEL_GB + crate::installer::ultra_mb() as f64 / 1000.0;
    crate::offline::free_disk_gb(&app.cfg.app_data_dir).is_none_or(|free| free >= needed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn known(suited: Engine, nemotron_installed: bool, ultra_installed: bool, ultra_ok: Option<bool>) -> Known {
        Known { suited, nemotron_installed, ultra_installed, ultra_ok }
    }
    use Engine::{Nemotron, Ultra};

    #[test]
    fn it_is_off_unless_a_developer_switches_it_on() {
        assert!(std::env::var_os("KAIRO_ENGINE_BY_HARDWARE").is_some() || !on());
    }

    #[test]
    fn only_a_computer_with_an_ultra_made_for_it_is_suited_to_ultra() {
        assert_eq!(suited(Tier::Neural), Ultra);
        assert_eq!(suited(Tier::Gpu), Nemotron);
        assert_eq!(suited(Tier::Standard), Nemotron);
    }

    #[test]
    fn a_computer_that_cannot_run_ultra_never_downloads_it() {
        for nemo in [false, true] {
            for ultra in [false, true] {
                for ok in [None, Some(true), Some(false)] {
                    let p = plan(known(Nemotron, nemo, ultra, ok));
                    assert_eq!(p, Plan { listen: Nemotron, fetch: (!nemo).then_some(Nemotron) });
                }
            }
        }
    }

    #[test]
    fn a_new_computer_downloads_only_the_engine_that_fits() {
        assert_eq!(plan(known(Ultra, false, false, None)).fetch, Some(Ultra));
        assert_eq!(plan(known(Nemotron, false, false, None)).fetch, Some(Nemotron));
    }

    #[test]
    fn nemotron_listens_until_ultra_is_here_and_has_passed() {
        assert_eq!(plan(known(Ultra, true, false, None)), Plan { listen: Nemotron, fetch: Some(Ultra) });
        assert_eq!(plan(known(Ultra, true, true, None)), Plan { listen: Nemotron, fetch: None });
        assert_eq!(plan(known(Ultra, true, true, Some(true))), Plan { listen: Ultra, fetch: None });
    }

    #[test]
    fn an_ultra_that_failed_is_not_used_nor_downloaded_again() {
        assert_eq!(plan(known(Ultra, true, true, Some(false))), Plan { listen: Nemotron, fetch: None });
        assert_eq!(plan(known(Ultra, true, false, Some(false))), Plan { listen: Nemotron, fetch: None });
        // The only engine here failed: Nemotron is fetched.
        assert_eq!(plan(known(Ultra, false, true, Some(false))), Plan { listen: Nemotron, fetch: Some(Nemotron) });
    }

    #[test]
    fn the_answer_is_kept_for_this_version_of_the_model_only() {
        let d = std::env::temp_dir().join(format!("kairo-choice-{}", crate::util::random_hex(4)));
        std::fs::create_dir_all(&d).unwrap();
        assert_eq!(checked(&d), None);
        remember(&d, false, "it is too slow", 1.2);
        assert_eq!(checked(&d).map(|c| (c.ok, c.why)), Some((false, "it is too slow".into())));
        std::fs::write(check_file(&d), r#"{"version":"another","ok":true}"#).unwrap();
        assert_eq!(checked(&d), None);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn the_pace_leaves_out_the_warm_up() {
        let mut spans = vec![Duration::from_secs(1); WARM_UP * FRAMES_A_SECOND];
        assert_eq!(pace_of(&spans), 0.0);
        spans.extend(vec![Duration::from_millis(25); 100]);
        assert!((pace_of(&spans) - 4.0).abs() < 1e-6);
    }

    /// An engine that speaks the protocol: "ready", then an answer to every frame after `sleep` seconds.
    #[cfg(unix)]
    fn pretend(dir: &Path, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(dir).unwrap();
        let exe = dir.join("engine.py");
        std::fs::write(&exe, format!("#!/usr/bin/env python3\nimport sys, struct, time\nout = lambda s: print('K1 ' + s, flush=True)\n{body}\n")).unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        exe
    }
    #[cfg(unix)]
    const ANSWERS: &str = "out('ready')\nwhile True:\n    n = sys.stdin.buffer.read(4)\n    if len(n) < 4: break\n    sys.stdin.buffer.read(struct.unpack('<I', n)[0])\n    time.sleep(SLEEP)\n    out('{\"k\":\"a\"}')";

    #[cfg(unix)]
    #[test]
    fn a_quick_engine_passes_and_a_slow_or_broken_one_does_not() {
        let d = std::env::temp_dir().join(format!("kairo-time-{}", crate::util::random_hex(4)));
        let no = AtomicBool::new(false);
        let load = Duration::from_secs(20);
        let quick = pretend(&d.join("quick"), &ANSWERS.replace("SLEEP", "0.001"));
        assert!(time_engine(&quick, &d, &no, load).unwrap().unwrap() > MIN_PACE);
        let slow = pretend(&d.join("slow"), &ANSWERS.replace("SLEEP", "0.08"));
        assert!(time_engine(&slow, &d, &no, load).unwrap().unwrap() < MIN_PACE);
        let broken = pretend(&d.join("broken"), "sys.exit(2)");
        assert_eq!(time_engine(&broken, &d, &no, load), Some(Err("it stopped".into())));
        let stuck = pretend(&d.join("stuck"), "time.sleep(60)");
        assert_eq!(time_engine(&stuck, &d, &no, Duration::from_millis(300)), Some(Err("it took too long".into())));
        // Start pressed meanwhile: no answer, so it is checked another time.
        assert_eq!(time_engine(&stuck, &d, &AtomicBool::new(true), load), None);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_busy_moment_is_not_the_answer() {
        let run = |results: &[Option<Result<f64, String>>]| {
            let mut left = results.iter().cloned();
            let best = best_of(3, || left.next().unwrap());
            (best, left.count())
        };
        assert_eq!(run(&[Some(Ok(1.2)), Some(Ok(2.4)), Some(Ok(9.0))]), (Some(Ok(2.4)), 1), "fast enough once: done");
        assert_eq!(run(&[Some(Ok(1.2)), Some(Ok(1.6)), Some(Ok(1.4))]), (Some(Ok(1.6)), 0));
        assert_eq!(run(&[Some(Err("it stopped".into())), Some(Ok(9.0))]), (Some(Err("it stopped".into())), 1), "broken is broken");
        assert_eq!(run(&[Some(Ok(1.2)), None]), (None, 0), "Start was pressed: checked another time");
    }

    /// The real engine on this computer: `KAIRO_ULTRA_DIR=<model> KAIRO_COREML_SPEECH=<program> cargo test … -- --ignored`.
    #[test]
    #[ignore]
    fn the_real_engine_is_timed() {
        let of = |k: &str| PathBuf::from(std::env::var_os(k).unwrap());
        let started = Instant::now();
        let pace = time_engine(&of("KAIRO_COREML_SPEECH"), &of("KAIRO_ULTRA_DIR"), &AtomicBool::new(false), crate::offline::PREPARE_WAIT);
        println!("{pace:?} in {:.1} s", started.elapsed().as_secs_f32());
        assert!(pace.unwrap().unwrap() > MIN_PACE);
    }
}
