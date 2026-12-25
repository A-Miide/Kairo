//! Following a person on (pretend) cameras: they are moved the right way, and never left moving.

mod fakes;

use std::sync::atomic::Ordering::SeqCst;

use fakes::{pause, until, Canon, Switcher, Visca};
use kairo_video_control::follow::{Look, Person, Phase, Rect, Size};
use kairo_video_control::{Camera, CameraKind, CameraOrder, Control, Failure, FollowView, Setup, Shot, Switcher as SwitcherSetup};

const STANDING: &str = "0303ff";

fn camera(id: &str, kind: CameraKind, port: u16) -> Camera {
    let shots = vec![Shot { id: "s".into(), name: "Pulpit".into(), ..Shot::default() }];
    Camera { id: id.into(), name: format!("Camera {id}"), kind, host: "127.0.0.1".into(), port, shots, switcher_input: Some(2), ..Camera::default() }
}

fn with(cameras: Vec<Camera>) -> Control {
    let control = Control::default();
    control.configure(Setup { cameras, ..Setup::default() });
    control
}

/// Someone standing waist up with the eyes at `x`, on the eye line.
fn someone(x: f64, look: [f64; 2]) -> Person {
    let core = Rect { x: x - 0.08, y: 0.16, w: 0.16, h: 0.8 };
    Person { body: core, core, eye: (x, 0.29), scale: Some(0.21), hips: true, shoulder_span: Some(1.8), look: Some(Look(look.to_vec())), ..Person::default() }
}

fn follow() -> CameraOrder {
    CameraOrder::Follow { at: None, size: None, known: false }
}

fn following(control: &Control) -> Option<FollowView> {
    control.status().cameras[0].following
}

/// Frames with one person at `x`, ten a second.
async fn watch(control: &Control, x: f64, frames: usize) {
    for _ in 0..frames {
        control.seen("a", &[someone(x, [1.0, 0.0])]);
        pause(100).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn it_turns_toward_the_person_and_stops_when_the_picture_does() {
    let a = Visca::udp().await;
    let control = with(vec![camera("a", CameraKind::ViscaUdp, a.port)]);
    assert_eq!(control.seen("a", &[]), None, "nobody is followed yet");
    control.camera("a", follow(), false).unwrap();
    assert_eq!(following(&control).unwrap().phase, Phase::Starting);
    watch(&control, 0.8, 8).await;
    let view = following(&control).unwrap();
    assert_eq!((view.phase, view.size), (Phase::Following, Size::Waist), "the shot as it was");
    until("turning right", || a.drives().last().is_some_and(|d| d.1.ends_with("0203ff"))).await;
    assert!(!control.status().cameras[0].moving, "that is for a hand on it");
    // No more frames: it stops, and says it is looking.
    until("stopped", || a.drives().last().is_some_and(|d| d.1.ends_with(STANDING))).await;
    assert_eq!(following(&control).unwrap().phase, Phase::Searching);
    // The person is seen again where they were, and walks across.
    for x in [0.7, 0.6, 0.5, 0.4, 0.3, 0.2] {
        watch(&control, x, 4).await;
    }
    until("turning left", || a.drives().last().is_some_and(|d| d.1.ends_with("0103ff"))).await;
    control.camera("a", CameraOrder::StopFollowing, false).unwrap();
    until("stopped", || a.stopped()).await;
    assert_eq!((following(&control), control.seen("a", &[])), (None, None));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_hand_a_shot_and_a_stop_end_it_and_a_zoom_does_not() {
    let a = Visca::udp().await;
    let control = with(vec![camera("a", CameraKind::ViscaUdp, a.port)]);
    let orders = [
        CameraOrder::Move { x: -1.0, y: 0.0, speed: 1.0, duration_ms: Some(100) },
        CameraOrder::Shot { shot: "s".into() },
        CameraOrder::Home,
        CameraOrder::Stop,
    ];
    for order in orders {
        control.camera("a", follow(), false).unwrap();
        watch(&control, 0.8, 6).await;
        control.camera("a", CameraOrder::Zoom { z: 0.5, speed: 1.0, duration_ms: Some(100) }, false).unwrap();
        // The page letting go of the stick doesn't stop a camera that follows.
        control.camera("a", CameraOrder::Move { x: 0.0, y: 0.0, speed: 1.0, duration_ms: None }, false).unwrap();
        assert!(following(&control).is_some());
        control.camera("a", order.clone(), false).unwrap();
        assert_eq!(following(&control), None, "{order:?}");
        until("stopped", || a.stopped()).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_camera_taken_out_and_quitting_stop_it() {
    let a = Visca::udp().await;
    let setup = vec![camera("a", CameraKind::ViscaUdp, a.port)];
    let control = with(setup.clone());
    for quit in [false, true] {
        control.camera("a", follow(), false).unwrap();
        watch(&control, 0.8, 6).await;
        assert!(!a.stopped());
        if quit {
            let c = control.clone();
            tokio::task::spawn_blocking(move || c.quit()).await.unwrap();
            assert!(a.stopped(), "before quitting returns");
        } else {
            control.configure(Setup::default());
            until("stopped", || a.stopped()).await;
            control.configure(Setup { cameras: setup.clone(), ..Setup::default() });
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_live_camera_is_asked_about_first_and_going_live_does_not_end_it() {
    let (s, a) = (Switcher::start().await, Visca::udp().await);
    let control = Control::default();
    control.configure(Setup { switcher: SwitcherSetup { host: "127.0.0.1".into(), port: s.port }, cameras: vec![camera("a", CameraKind::ViscaUdp, a.port)] });
    until("online", || control.status().switcher.link == "online").await;
    control.camera("a", follow(), false).unwrap();
    watch(&control, 0.8, 6).await;
    s.program.store(2, SeqCst);
    s.panel.notify_one();
    until("live", || control.status().cameras[0].live).await;
    watch(&control, 0.8, 3).await;
    assert!(following(&control).is_some() && !a.stopped());
    control.camera("a", CameraOrder::Stop, false).unwrap();
    assert!(matches!(control.camera("a", follow(), false), Err(Failure::Live(_))));
    control.camera("a", follow(), true).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_person_remembered_is_found_among_others() {
    let a = Visca::udp().await;
    let control = with(vec![camera("a", CameraKind::ViscaUdp, a.port)]);
    let known = CameraOrder::Follow { at: None, size: Some(Size::Shoulders), known: true };
    assert!(control.camera("a", CameraOrder::RememberPerson, false).is_err(), "nobody is followed");
    control.camera("a", follow(), false).unwrap();
    watch(&control, 0.5, 1).await;
    control.camera("a", CameraOrder::RememberPerson, false).unwrap();
    assert!(control.status().person_known);
    control.camera("a", known, false).unwrap();
    // Nearest the middle is someone else.
    let both = [someone(0.5, [0.0, 1.0]), someone(0.85, [0.95, 0.05])];
    assert_eq!(control.seen("a", &both).unwrap().person, Some(both[1].body));
    assert_eq!(following(&control).unwrap().size, Size::Shoulders);
    // Numbers no picture can give are left out.
    let broken = Person { eye: (f64::NAN, 0.3), ..someone(0.85, [1.0, 0.0]) };
    assert_eq!(control.seen("a", &[broken]).unwrap().view.phase, Phase::Searching);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_canon_is_given_the_speed_in_its_own_units() {
    let c = Canon::start().await;
    let control = with(vec![camera("a", CameraKind::Canon, c.port)]);
    until("online", || control.status().cameras[0].control).await;
    control.camera("a", follow(), false).unwrap();
    watch(&control, 0.8, 6).await;
    until("turning", || c.controls().iter().any(|q| q.contains("pan=right&pan.speed=") && q.contains("tilt=stop"))).await;
    control.camera("a", CameraOrder::StopFollowing, false).unwrap();
    until("stopped", || c.controls().iter().any(|q| q.contains("pan=stop&tilt=stop"))).await;
}
