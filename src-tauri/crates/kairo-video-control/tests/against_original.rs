//! The commands sent, byte for byte, against the original's: `original/commands.txt` is what the original program
//! sent to pretend devices for this same list of calls, recorded on 2026-12-21.

mod fakes;

use fakes::{pause, until, Canon, Switcher, Visca};
use kairo_video_control::atem::Command::{self, *};
use kairo_video_control::{Camera, CameraKind, CameraOrder, Control, Position, Setup, Shot, Switcher as SwitcherSetup};

fn original(device: &str) -> Vec<String> {
    include_str!("original/commands.txt").lines().filter(|l| l.starts_with(device)).map(str::to_string).collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_switcher_is_sent_the_same_bytes() {
    let fake = Switcher::start().await;
    let control = Control::default();
    control.configure(Setup { switcher: SwitcherSetup { host: "127.0.0.1".into(), port: fake.port }, cameras: vec![] });
    until("online", || control.status().switcher.link == "online").await;
    let calls: Vec<Command> = vec![
        Preview { input: 3, me: 0 }, Program { input: 3010, me: 1 }, Cut { me: 0 }, Auto { me: 1 },
        TransitionPosition { position: 0.3333, me: 0 }, TransitionPosition { position: 2.0, me: 0 },
        TransitionStyle { style: 2, me: 0 }, NextTransition { selection: 0, me: 0 }, NextTransition { selection: 5, me: 1 },
        TransitionRate { frames: 255, me: 0 }, TransitionRate { frames: 25, me: 1 }, Key { key: 1, on: true, me: 0 }, Key { key: 0, on: false, me: 1 },
        Dsk { dsk: 1, on: true }, DskTie { dsk: 0, on: true }, DskAuto { dsk: 1 }, FadeToBlack { me: 0 }, Aux { aux: 4, input: 10010 },
        Macro { index: 3 }, StopMacro, Stream { on: true }, Stream { on: false }, Record { on: true }, Record { on: false },
    ];
    for c in calls {
        control.switcher(c).unwrap();
    }
    let sent = || fake.log.all().into_iter().filter(|l| !l.starts_with("ATEM ack")).collect::<Vec<_>>();
    let wanted: Vec<String> = original("ATEM").into_iter().filter(|l| !l.starts_with("ATEM ack")).collect();
    until("every command", || sent().len() >= wanted.len()).await;
    assert_eq!(sent(), wanted);
    // The acknowledgements of the first two packets.
    let acks = |all: Vec<String>| all.into_iter().filter(|l| l.starts_with("ATEM ack")).take(2).collect::<Vec<_>>();
    assert_eq!(acks(fake.log.all()), acks(original("ATEM")));
}

async fn drive(kind: CameraKind, port: u16, first_preset: u8) {
    let control = Control::default();
    let shot = Shot { id: "s".into(), name: "a".into(), position: Position { pan: -1234, tilt: 567, zoom: 2100 } };
    let camera = Camera { id: "c".into(), name: "C".into(), kind, host: "127.0.0.1".into(), port, first_preset, shots: vec![shot], ..Camera::default() };
    control.configure(Setup { cameras: vec![camera], ..Setup::default() });
    until("online", || control.status().cameras[0].control).await;
    pause(200).await;
    let go = async |o: CameraOrder, ms: u64| {
        control.camera("c", o, false).unwrap();
        pause(ms).await;
    };
    let mv = |x: f64, y: f64, speed: f64| CameraOrder::Move { x, y, speed, duration_ms: None };
    let zoom = |z: f64, speed: f64| CameraOrder::Zoom { z, speed, duration_ms: None };
    let v = [-1.0, -0.7, -0.33, -0.1, 0.05, 0.2, 0.5, 0.85, 1.0];
    for (i, x) in v.iter().enumerate() {
        go(mv(*x, v[(i * 4 + 2) % 9], 1.0), 50).await;
    }
    go(mv(0.9, -0.6, 0.25), 50).await;
    go(zoom(1.0, 0.25), 50).await;
    go(mv(-0.9, 0.9, 2.0), 50).await;
    go(zoom(-0.9, 2.0), 50).await;
    for z in [-1.0, -0.5, -0.04, 0.1, 0.6] {
        go(zoom(z, 1.0), 50).await;
    }
    go(mv(0.0, 0.0, 1.0), 500).await;
    go(zoom(0.0, 1.0), 500).await;
    go(CameraOrder::FocusOnce, 50).await;
    go(CameraOrder::AutoFocus { on: true }, 50).await;
    go(CameraOrder::AutoFocus { on: false }, 50).await;
    go(CameraOrder::Home, 50).await;
    go(CameraOrder::Preset { preset: 1 }, 50).await;
    go(CameraOrder::Preset { preset: 12 }, 50).await;
    if kind.stores_presets() {
        go(CameraOrder::StorePreset { preset: 7 }, 50).await;
    } else {
        assert!(control.camera("c", CameraOrder::StorePreset { preset: 7 }, false).is_err());
    }
    go(CameraOrder::Shot { shot: "A".into() }, 50).await;
    // The original's readings of the same answers: 2021 -2028 1297 hundredths of a degree, and 291 -292 8192 counts.
    let r = control.position("c").await.unwrap();
    let wanted = if kind == CameraKind::Canon { ((-1234, 567, 2100), (-12.34, 5.67, 21.0)) } else { ((291, -292, 8192), (20.21, -20.28, 12.97)) };
    assert_eq!(((r.position.pan, r.position.tilt, r.position.zoom), (r.pan_degrees, r.tilt_degrees, r.view_degrees)), wanted);
    control.position("c").await.unwrap();
    control.configure(Setup::default());
    pause(300).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_visca_camera_over_ip_is_sent_the_same_bytes() {
    let fake = Visca::udp().await;
    drive(CameraKind::ViscaUdp, fake.port, 0).await;
    assert_eq!(fake.log.all(), original("VISCA-UDP"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_visca_camera_over_tcp_is_sent_the_same_bytes() {
    let fake = Visca::tcp().await;
    drive(CameraKind::ViscaTcp, fake.port, 1).await;
    assert_eq!(fake.log.all(), original("VISCA-TCP"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_canon_camera_is_sent_the_same_requests() {
    let fake = Canon::start().await;
    drive(CameraKind::Canon, fake.port, 0).await;
    assert_eq!(fake.log.all(), original("CANON"));
}
