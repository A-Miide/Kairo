//! A camera must never be left moving: the real camera code against pretend devices on this computer. The first
//! part is the original's own tests (`CameraStopTests.swift`, `VISCATCPTests`), the rest is what was added here.

mod fakes;

use std::sync::atomic::Ordering::SeqCst;
use std::time::Duration;

use fakes::{pause, until, Canon, Switcher, Visca};
use kairo_video_control::atem::Command;
use kairo_video_control::{Camera, CameraKind, CameraOrder, Control, Failure, Setup, Switcher as SwitcherSetup};

fn camera(id: &str, kind: CameraKind, port: u16, input: u16) -> Camera {
    Camera { id: id.into(), name: format!("Camera {id}"), kind, host: "127.0.0.1".into(), port, switcher_input: Some(input), ..Camera::default() }
}

fn with(switcher: Option<&Switcher>, cameras: Vec<Camera>) -> Control {
    let control = Control::default();
    let switcher = switcher.map_or_else(SwitcherSetup::default, |s| SwitcherSetup { host: "127.0.0.1".into(), port: s.port });
    let setup = Setup { switcher, cameras };
    setup.validate().unwrap();
    control.configure(setup);
    control
}

fn right() -> CameraOrder {
    CameraOrder::Move { x: 1.0, y: 0.0, speed: 1.0, duration_ms: None }
}
fn tighter() -> CameraOrder {
    CameraOrder::Zoom { z: 1.0, speed: 1.0, duration_ms: None }
}

async fn online(control: &Control) {
    until("devices online", || {
        let s = control.status();
        matches!(s.switcher.link, "off" | "online") && s.cameras.iter().all(|c| c.control)
    })
    .await;
}

// ── The original's tests ────────────────────────────────────────────────────

/// Next is cut to live while the stick is held: that camera is told to stop, and the other one isn't touched.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_camera_cut_to_live_while_it_moves_is_stopped() {
    let (s, a, b) = (Switcher::start().await, Visca::udp().await, Visca::udp().await);
    let control = with(Some(&s), vec![camera("a", CameraKind::ViscaUdp, a.port, 2), camera("b", CameraKind::ViscaUdp, b.port, 1)]);
    online(&control).await;
    for by_panel in [false, true] {
        control.camera("a", right(), false).unwrap();
        until("moving", || a.drives().last().is_some_and(|d| !d.1.ends_with("0303ff"))).await;
        let asked = std::time::Instant::now();
        if by_panel {
            (s.program.store(2, SeqCst), s.preview.store(1, SeqCst));
            s.panel.notify_one();
        } else {
            control.switcher(Command::Cut { me: 0 }).unwrap();
        }
        until("stopped", || a.stopped()).await;
        assert!(asked.elapsed() < Duration::from_millis(500), "well before the move would have lapsed");
        until("live", || control.status().cameras[0].live).await;
        assert!(!control.status().cameras[0].moving);
        // Back to preview for the next round.
        control.switcher(Command::Cut { me: 0 }).unwrap();
        until("not live", || !control.status().cameras[0].live).await;
    }
    assert!(b.drives().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stopping_everything_stops_pan_and_zoom() {
    let a = Visca::udp().await;
    let control = with(None, vec![camera("a", CameraKind::ViscaUdp, a.port, 1)]);
    control.camera("a", right(), false).unwrap();
    control.camera("a", tighter(), false).unwrap();
    until("moving", || !a.drives().is_empty() && !a.zooms().is_empty()).await;
    control.stop_all();
    until("stopped", || a.stopped() && a.zooms().last().unwrap().1.ends_with("0700ff")).await;
}

/// Canon commands go one at a time. If one fails while a stop is waiting behind it, the stop must still be sent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_canon_stop_survives_a_failed_request() {
    let c = Canon::start().await;
    let control = with(None, vec![camera("c", CameraKind::Canon, c.port, 1)]);
    online(&control).await;
    c.slow_next.store(600, SeqCst);
    control.camera("c", right(), false).unwrap();
    until("the move is on its way", || c.controls().len() == 1).await;
    control.camera("c", CameraOrder::Preset { preset: 99 }, false).unwrap();
    control.camera("c", CameraOrder::Stop, false).unwrap();
    until("stopped", || c.controls().contains(&"pan=stop&tilt=stop".to_string())).await;
    let sent = c.controls();
    let at = |q: &str| sent.iter().position(|s| s == q);
    assert!(at("p=99").unwrap() < at("pan=stop&tilt=stop").unwrap(), "{sent:?}");
}

/// A moving PTZOptics takes about 0.4 s to say where it is. A drive sent meanwhile must reach it straight away.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_drive_is_not_held_behind_a_slow_answer() {
    let t = Visca::tcp().await;
    t.slow_ms.store(400, SeqCst);
    let control = with(None, vec![camera("t", CameraKind::ViscaTcp, t.port, 1)]);
    online(&control).await;
    let reading = tokio::spawn({
        let c = control.clone();
        async move { c.position("t").await }
    });
    until("asked", || !t.log.with("81090447").is_empty()).await;
    let asked = std::time::Instant::now();
    control.camera("t", right(), false).unwrap();
    until("the drive", || !t.drives().is_empty()).await;
    assert!(t.drives()[0].0.duration_since(asked) < Duration::from_millis(100), "the drive waited for the answer");
    // Acknowledgements arriving before the answer aren't taken for it.
    assert_eq!(reading.await.unwrap().unwrap().view_degrees, 12.97);
}

/// Both of the camera's command sockets busy (another controller is driving it): what it refused is sent again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stop_the_camera_had_no_room_for_is_sent_again() {
    let t = Visca::tcp().await;
    let control = with(None, vec![camera("t", CameraKind::ViscaTcp, t.port, 1)]);
    online(&control).await;
    t.refuse.store(2, SeqCst);
    control.camera("t", CameraOrder::Stop, false).unwrap();
    until("both again", || t.drives().len() == 2 && t.zooms().len() == 2).await;
    pause(150).await;
    assert_eq!((t.drives().len(), t.zooms().len()), (2, 2), "once each");
}

// ── What was added ─────────────────────────────────────────────────────────

/// The page stopped asking (closed, hung, lost its connection): the camera stops by itself.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_move_nobody_repeats_stops_by_itself() {
    let a = Visca::udp().await;
    let control = with(None, vec![camera("a", CameraKind::ViscaUdp, a.port, 1)]);
    online(&control).await;
    let began = std::time::Instant::now();
    for _ in 0..5 {
        control.camera("a", right(), false).unwrap();
        pause(300).await;
    }
    assert_eq!(a.drives().len(), 1, "kept moving, and the same move wasn't sent over and over");
    assert!(!a.stopped() && control.status().cameras[0].moving);
    until("stopped", || a.stopped()).await;
    let ran = a.drives().last().unwrap().0.duration_since(began);
    assert!(ran >= Duration::from_millis(2100) && ran < Duration::from_millis(2700), "{ran:?}");
    until("said so", || !control.status().cameras[0].moving).await;
    // A move for a set time needs no repeating.
    a.log.clear();
    control.camera("a", CameraOrder::Zoom { z: -1.0, speed: 1.0, duration_ms: Some(150) }, false).unwrap();
    until("stopped", || a.zooms().len() == 2).await;
    let (from, to) = (a.zooms()[0].0, a.zooms()[1].0);
    assert!(to.duration_since(from) >= Duration::from_millis(140) && to.duration_since(from) < Duration::from_millis(500));
}

/// A place a camera was sent to isn't cut short by the end of a move made before it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_camera_sent_somewhere_gets_there() {
    let (a, c) = (Visca::udp().await, Canon::start().await);
    let control = with(None, vec![camera("a", CameraKind::ViscaUdp, a.port, 1), camera("c", CameraKind::Canon, c.port, 2)]);
    online(&control).await;
    for id in ["a", "c"] {
        control.camera(id, right(), false).unwrap();
        pause(50).await;
        control.camera(id, CameraOrder::Move { x: 0.0, y: 0.0, speed: 1.0, duration_ms: None }, false).unwrap();
        control.camera(id, CameraOrder::Preset { preset: 3 }, false).unwrap();
    }
    pause(1500).await;
    assert_eq!(c.controls().last().unwrap(), "p=3", "{:?}", c.controls());
    assert!(a.log.all().last().unwrap().ends_with("8101043f0202ff"), "{:?}", a.log.all());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_live_camera_is_moved_only_when_the_call_says_so() {
    let (s, a) = (Switcher::start().await, Visca::udp().await);
    let mut cam = camera("a", CameraKind::ViscaUdp, a.port, 1);
    cam.shots = serde_json::from_value(serde_json::json!([{ "id": "s1", "name": "Pulpit", "pan": 5, "tilt": 6, "zoom": 7 }])).unwrap();
    let control = with(Some(&s), vec![cam]);
    online(&control).await;
    until("live", || control.status().cameras[0].live).await;
    a.log.clear();
    for o in [right(), tighter(), CameraOrder::Home, CameraOrder::FocusOnce, CameraOrder::AutoFocus { on: true }, CameraOrder::Preset { preset: 1 }, CameraOrder::Shot { shot: "s1".into() }] {
        assert!(matches!(control.camera("a", o.clone(), false), Err(Failure::Live(_))), "{o:?}");
    }
    pause(100).await;
    assert!(a.log.with("810101").is_empty() && a.drives().is_empty() && a.zooms().is_empty(), "{:?}", a.log.all());
    // Letting go is never refused.
    control.camera("a", CameraOrder::Stop, false).unwrap();
    control.camera("a", CameraOrder::Shot { shot: "pulpit".into() }, true).unwrap();
    until("sent", || !a.log.with("81010602").is_empty()).await;
    assert_eq!(control.status().cameras[0].last_used.as_deref(), Some("shot:s1"));
}

/// A stop over UDP that gets lost is sent until the camera says it heard.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stop_that_got_lost_is_sent_again() {
    let a = Visca::udp().await;
    let control = with(None, vec![camera("a", CameraKind::ViscaUdp, a.port, 1)]);
    online(&control).await;
    control.camera("a", right(), false).unwrap();
    until("moving", || !a.drives().is_empty()).await;
    pause(50).await;
    a.ignore.store(2, SeqCst);
    control.camera("a", CameraOrder::Move { x: 0.0, y: 0.0, speed: 1.0, duration_ms: None }, false).unwrap();
    pause(1300).await;
    assert_eq!(a.log.with("0303ff").len(), 3, "sent, lost twice, heard the third time");
}

/// The connection drops while the camera moves: the first thing it hears when it is back is to stop.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_camera_moving_when_its_connection_dropped_is_stopped() {
    let t = Visca::tcp().await;
    let control = with(None, vec![camera("t", CameraKind::ViscaTcp, t.port, 1)]);
    online(&control).await;
    control.camera("t", right(), false).unwrap();
    until("moving", || !t.drives().is_empty()).await;
    t.hang_up.notify_one();
    until("noticed", || !control.status().cameras[0].online).await;
    assert!(matches!(control.camera("t", right(), false), Err(Failure::Unreachable(_))));
    until("stopped", || t.stopped()).await;
    assert_eq!(t.connections.load(SeqCst), 2);
    // One that wasn't moving isn't sent anything.
    until("back", || control.status().cameras[0].online).await;
    pause(50).await;
    t.log.clear();
    t.hang_up.notify_one();
    until("back again", || t.connections.load(SeqCst) == 3).await;
    pause(200).await;
    assert!(t.log.all().is_empty(), "{:?}", t.log.all());
}

/// A UDP camera that goes quiet while moving is noticed, and stopped when it answers again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_camera_that_went_quiet_while_moving_is_stopped_when_it_answers() {
    let a = Visca::udp().await;
    let control = with(None, vec![camera("a", CameraKind::ViscaUdp, a.port, 1)]);
    online(&control).await;
    control.camera("a", right(), false).unwrap();
    until("moving", || !a.drives().is_empty()).await;
    pause(50).await;
    a.mute.store(true, SeqCst);
    until("noticed", || !control.status().cameras[0].online).await;
    a.log.clear();
    a.mute.store(false, SeqCst);
    until("stopped", || a.stopped()).await;
}

/// The Canon's session is gone (it restarted, or someone took it) while the camera moves.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_canon_that_lost_its_session_while_moving_is_stopped() {
    let c = Canon::start().await;
    let control = with(None, vec![camera("c", CameraKind::Canon, c.port, 1)]);
    online(&control).await;
    control.camera("c", right(), false).unwrap();
    until("moving", || c.controls().len() == 1).await;
    pause(50).await;
    c.log.clear();
    c.forgot.store(true, SeqCst);
    // Something is asked, and turned down: that is how the loss is noticed.
    control.camera("c", CameraOrder::FocusOnce, false).unwrap();
    until("stopped", || c.controls().contains(&"pan=stop&tilt=stop".to_string())).await;
    assert!(c.log.all().iter().any(|l| l.ends_with("open.cgi")), "in a new session: {:?}", c.log.all());
}

/// Another controller has the Canon: moves say so, and control is taken when it is free.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_canon_another_controller_has_is_waited_for() {
    let c = Canon::start().await;
    c.elsewhere.store(true, SeqCst);
    let control = with(None, vec![camera("c", CameraKind::Canon, c.port, 1)]);
    until("answering", || control.status().cameras[0].online).await;
    let refused = control.camera("c", right(), false).unwrap_err();
    assert!(refused.to_string().contains("Another controller"), "{refused}");
    assert!(c.controls().is_empty());
    c.elsewhere.store(false, SeqCst);
    until("control", || control.status().cameras[0].control).await;
    until("its presets", || control.status().cameras[0].places.len() == 1).await;
    assert_eq!(serde_json::to_value(&control.status().cameras[0].places).unwrap(), serde_json::json!([{ "type": "preset", "preset": 1, "name": "Pulpit" }]), "not the one that only holds exposure");
}

/// Taking a camera out of the setup, or giving it another address, stops it first.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_camera_taken_out_of_the_setup_is_stopped() {
    let (a, c) = (Visca::udp().await, Canon::start().await);
    let control = with(None, vec![camera("a", CameraKind::ViscaUdp, a.port, 1), camera("c", CameraKind::Canon, c.port, 2)]);
    online(&control).await;
    control.camera("a", right(), false).unwrap();
    control.camera("c", right(), false).unwrap();
    until("moving", || !a.drives().is_empty() && !c.controls().is_empty()).await;
    control.configure(Setup::default());
    until("stopped, and the session handed back", || a.stopped() && c.controls().contains(&"pan=stop&tilt=stop".to_string()) && !c.log.with("close.cgi").is_empty()).await;
}

/// A new name or shot doesn't disturb a camera that is moving.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn renaming_a_camera_leaves_its_connection_alone() {
    let t = Visca::tcp().await;
    let control = with(None, vec![camera("t", CameraKind::ViscaTcp, t.port, 1)]);
    online(&control).await;
    control.camera("t", right(), false).unwrap();
    let mut setup = control.setup();
    setup.cameras[0].name = "Pulpit cam".into();
    control.configure(setup);
    pause(200).await;
    let s = control.status().cameras[0].clone();
    assert!(s.moving && s.online && s.name == "Pulpit cam" && t.connections.load(SeqCst) == 1);
}

/// Quitting waits for the stops to get there, and not for a camera that has gone.
#[test]
fn quitting_stops_what_is_moving() {
    let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
    let (control, a, c) = rt.block_on(async {
        let (a, c) = (Visca::udp().await, Canon::start().await);
        let control = with(None, vec![camera("a", CameraKind::ViscaUdp, a.port, 1), camera("c", CameraKind::Canon, c.port, 2)]);
        online(&control).await;
        control.camera("a", right(), false).unwrap();
        control.camera("a", tighter(), false).unwrap();
        control.camera("c", right(), false).unwrap();
        until("moving", || !a.zooms().is_empty() && !c.controls().is_empty()).await;
        (control, a, c)
    });
    let began = std::time::Instant::now();
    control.quit();
    assert!(a.stopped() && a.zooms().last().unwrap().1.ends_with("0700ff"), "{:?}", a.log.all());
    assert_eq!(c.controls().last().unwrap(), "pan=stop&tilt=stop");
    assert!(began.elapsed() < Duration::from_millis(1000), "{:?}", began.elapsed());
    let again = std::time::Instant::now();
    control.quit();
    assert!(again.elapsed() < Duration::from_millis(20), "nothing left to stop");
    rt.block_on(async {
        control.camera("a", right(), false).unwrap();
        pause(50).await;
        a.mute.store(true, SeqCst);
    });
    let gone = std::time::Instant::now();
    control.quit();
    assert!(gone.elapsed() < Duration::from_millis(1800), "{:?}", gone.elapsed());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_shot_is_kept_and_gone_back_to_exactly() {
    let (a, c) = (Visca::udp().await, Canon::start().await);
    let control = with(None, vec![camera("a", CameraKind::ViscaUdp, a.port, 1), camera("c", CameraKind::Canon, c.port, 2)]);
    online(&control).await;
    let s = control.save_shot("a", "", None, "s1".into()).await.unwrap();
    assert_eq!((s.name.as_str(), s.position.pan, s.position.tilt, s.position.zoom), ("Shot 1", 291, -292, 8192));
    control.save_shot("c", " Pulpit ", None, "s2".into()).await.unwrap();
    control.camera("a", CameraOrder::Shot { shot: "s1".into() }, false).unwrap();
    control.camera("c", CameraOrder::Shot { shot: "pulpit".into() }, false).unwrap();
    until("the same place", || a.log.all().iter().any(|l| l.ends_with("810106021412000102030f0e0d0cff")) && a.log.all().iter().any(|l| l.ends_with("8101044702000000ff"))).await;
    until("the same place", || c.controls().contains(&"pan=-1234&tilt=567&zoom=2100".to_string())).await;
    assert_eq!(control.rename_shot("a", "s1", "Choir").unwrap().name, "Choir");
    assert_eq!(control.save_shot("a", "", Some("s1"), String::new()).await.unwrap().name, "Choir", "saved over, its name kept");
    assert_eq!(control.setup().cameras[0].shots.len(), 1);
    control.delete_shot("a", "s1").unwrap();
    assert!(matches!(control.delete_shot("a", "s1"), Err(Failure::NotFound(_))));
    a.mute.store(true, SeqCst);
    assert!(matches!(control.save_shot("a", "x", None, "s3".into()).await, Err(Failure::Unreachable(_))), "a camera that doesn't say where it is saves nothing");
    assert!(control.setup().cameras[0].shots.is_empty());
}

// ── The switcher's connection ──────────────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_switcher_is_found_again_after_it_goes_away() {
    let s = Switcher::start().await;
    let control = with(Some(&s), vec![]);
    online(&control).await;
    assert_eq!(control.status().switcher.mix_effects[0].program, Some(1));
    s.silent.store(true, SeqCst);
    until("offline", || control.status().switcher.link == "offline").await;
    assert_eq!(control.status().switcher.problem.as_deref(), Some("No answer from 127.0.0.1"));
    assert!(matches!(control.switcher(Command::Cut { me: 0 }), Err(Failure::Unreachable(_))), "nothing is kept to be done later");
    s.program.store(4, SeqCst);
    s.silent.store(false, SeqCst);
    until("online", || control.status().switcher.link == "online").await;
    assert_eq!(control.status().switcher.mix_effects[0].program, Some(4));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_command_the_switcher_has_nothing_for_is_refused() {
    let s = Switcher::start().await;
    let control = with(Some(&s), vec![]);
    assert!(matches!(with(None, vec![]).switcher(Command::Cut { me: 0 }), Err(Failure::NotFound(_))));
    online(&control).await;
    for bad in [Command::Program { input: 77, me: 0 }, Command::Preview { input: 10010, me: 0 }, Command::Cut { me: 5 }, Command::Key { key: 9, on: true, me: 0 }, Command::Dsk { dsk: 7, on: true }, Command::Aux { aux: 0, input: 1 }, Command::Macro { index: 0 }, Command::TransitionStyle { style: 9, me: 0 }] {
        assert!(matches!(control.switcher(bad.clone()), Err(Failure::Invalid(_))), "{bad:?}");
    }
    assert!(s.log.all().iter().all(|l| l.starts_with("ATEM hello") || l.starts_with("ATEM ack")), "none of it was sent");
}

/// Nothing is opened, sent or kept running for a setup with no device in it.
#[tokio::test(flavor = "current_thread")]
async fn nothing_runs_until_a_device_is_set_up() {
    let before = tokio::runtime::Handle::current().metrics().num_alive_tasks();
    let control = with(None, vec![Camera { id: "x".into(), name: "New camera".into(), port: 80, ..Camera::default() }]);
    pause(50).await;
    assert_eq!(tokio::runtime::Handle::current().metrics().num_alive_tasks(), before);
    let s = control.status();
    assert_eq!((s.switcher.link, s.cameras[0].online), ("off", false));
    assert!(matches!(control.camera("x", right(), false), Err(Failure::Unreachable(_))));
    assert!(matches!(control.camera("y", right(), false), Err(Failure::NotFound(_))));
    control.quit();
    // And everything ends again when the device is taken out.
    let s = Switcher::start().await;
    let running = tokio::runtime::Handle::current().metrics().num_alive_tasks();
    control.configure(Setup { switcher: SwitcherSetup { host: "127.0.0.1".into(), port: s.port }, cameras: vec![] });
    online(&control).await;
    control.configure(Setup::default());
    until("ended", || tokio::runtime::Handle::current().metrics().num_alive_tasks() == running).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_search_finds_a_switcher_and_a_canon_camera() {
    use kairo_video_control::discover::{ask, Kind};
    let (s, c) = (Switcher::start().await, Canon::start().await);
    let found = ask(&["127.0.0.1".parse().unwrap(), "8.8.8.8".parse().unwrap()], s.port, c.port, Duration::from_millis(1200)).await;
    let said: Vec<_> = found.iter().map(|f| (f.kind, f.host.as_str(), f.name.as_str())).collect();
    assert_eq!(said, [(Kind::Switcher, "127.0.0.1", "ATEM switcher"), (Kind::CanonCamera, "127.0.0.1", "Pretend")]);
}
