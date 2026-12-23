//! The original's own tests of following a person (`StageTests.swift`), ported: see `src/follow/mod.rs`. The ones about its
//! setup file and its reading of a Canon's page are left out; those parts are Kairo's own (`config.rs`, `canon.rs`).

use kairo_video_control::follow::identity::{choose, find, Candidate, Choice, Model};
use kairo_video_control::follow::motion::*;
use kairo_video_control::follow::scan::{angles, shot, Limits, View};
use kairo_video_control::follow::{Rect, Size};

const LEARNED: Model = Model { own: Some(0.2), others: Some(0.9) };

fn at(position: f64, appearance: impl Into<Option<f64>>) -> Candidate {
    Candidate { position, appearance: appearance.into() }
}

fn take(index: usize, sure: bool) -> Choice {
    Choice::Take { index, sure }
}

#[test]
fn a_crossing_keeps_the_person_who_looks_right() {
    assert_eq!(choose(&[at(0.03, 0.9), at(0.12, 0.2)], 0.4, 0.1, LEARNED), take(1, true));
}

#[test]
fn lookalikes_go_by_place_and_after_a_gap_nobody_is_guessed() {
    let people = [at(0.05, 0.50), at(0.2, 0.55)];
    assert_eq!(choose(&people, 0.4, 0.1, LEARNED), take(0, false));
    assert_eq!(choose(&people, 0.4, 2.0, LEARNED), Choice::Wait);
}

#[test]
fn a_stranger_in_the_gap_is_not_picked_up_and_the_right_person_is() {
    assert_eq!(choose(&[at(0.05, 0.85)], 0.5, 3.0, LEARNED), Choice::Wait);
    assert_eq!(choose(&[at(0.3, 0.3)], 0.5, 3.0, LEARNED), take(0, true));
}

#[test]
fn without_looks_it_follows_the_nearest_within_reach() {
    assert_eq!(choose(&[at(0.3, None), at(0.1, None)], 0.4, 0.1, Model::default()), take(1, false));
    assert_eq!(choose(&[at(0.1, 0.4)], 0.4, 3.0, Model::default()), take(0, false));
    assert_eq!(choose(&[at(0.6, 0.1)], 0.4, 0.1, LEARNED), Choice::Wait);
    assert_eq!(choose(&[], 0.4, 0.1, LEARNED), Choice::Wait);
}

#[test]
fn how_different_someone_may_look() {
    assert_eq!(Model::default().limit(), None);
    assert!((Model { own: Some(0.1), others: None }.limit().unwrap() - 0.6).abs() < 0.001);
    assert!((LEARNED.limit().unwrap() - 0.55).abs() < 0.001);
}

#[test]
fn someone_known_is_found_only_when_clearly_them() {
    assert_eq!(find(&[Some(0.8), Some(0.3), Some(0.9)]), Some(1));
    assert_eq!(find(&[Some(0.5), Some(0.52)]), None);
    assert_eq!(find(&[None]), Some(0), "the only person in the shot");
    assert_eq!(find(&[None, None]), None);
    assert_eq!(find(&[Some(0.9), None]), None, "one unknown, one who looks wrong");
    assert_eq!(find(&[]), None);
}

const RAD: f64 = std::f64::consts::PI / 180.0;

#[test]
fn a_shot_puts_the_person_on_the_framing_mark() {
    let wide = View { pan: -3.0, tilt: 0.0, fov: 63.4 };
    for eye in [(0.5, 0.5), (0.82, 0.61), (0.12, 0.4)] {
        let to = shot(eye, 0.02, wide, Size::Waist, &Limits::default());
        let (right, up) = angles(eye, wide.fov);
        let t = (to.fov / 2.0 * RAD).tan();
        let landed = (0.5 + ((right - (to.pan - wide.pan)) * RAD).tan() / (2.0 * t), 0.5 - ((up - (to.tilt - wide.tilt)) * RAD).tan() / (2.0 * t * 9.0 / 16.0));
        assert!((landed.0 - 0.5).abs() < 0.02 && (landed.1 - 0.29).abs() < 0.02, "{landed:?}");
        assert!((0.02 * (wide.fov / 2.0 * RAD).tan() / t - 0.21).abs() < 0.002);
    }
}

#[test]
fn right_of_centre_is_pan_right_and_a_camera_stays_inside_what_it_can_do() {
    let to = shot((0.75, 0.9), 0.05, View { pan: 0.0, tilt: 0.0, fov: 60.0 }, Size::Waist, &Limits::default());
    assert!(to.pan > 5.0 && to.tilt < -5.0);
    let limits = Limits { fov: 5.7..=73.0, ..Limits::default() };
    let far = shot((0.5, 0.5), 0.004, View { pan: 0.0, tilt: 0.0, fov: 73.0 }, Size::Shoulders, &limits);
    assert!((far.fov - 5.7).abs() < 0.001);
    assert!(shot((0.5, 0.99), 0.05, View { pan: 0.0, tilt: -25.0, fov: 73.0 }, Size::Waist, &limits).tilt >= -30.0);
}

#[test]
fn an_outstretched_arm_is_not_near_the_edge_and_a_torso_is() {
    let torso = |x: f64, w: f64| Rect { x, y: 0.2, w, h: 0.5 };
    assert_eq!(edge_urgency(&torso(0.42, 0.16), 0.5, true), 0.0);
    assert!(edge_urgency(&torso(0.42, 0.47), 0.5, true) > 0.0);
    assert!(edge_urgency(&torso(0.78, 0.16), 0.86, true) > 0.5);
    assert_eq!(edge_urgency(&torso(0.78, 0.16), 0.86, false), 0.0);
}

#[test]
fn walking_gets_the_full_lead_and_turning_on_the_spot_only_nudges() {
    assert!((lead_target(0.3, 1, 0.11) + 0.11).abs() < 1e-9);
    assert!((lead_target(-0.3, 1, 0.11) - 0.11).abs() < 1e-9);
    assert!((lead_target(0.0, -1, 0.11) - lead_target(0.0, 1, 0.11)).abs() < 0.08);
    assert_eq!(lead_target(0.0, 0, 0.11), 0.0);
}

#[test]
fn a_head_turn_alone_is_not_a_body_turn() {
    assert_eq!(body_turn(1, Some(1.7), Some(1.8)), 0);
    assert_eq!(body_turn(-1, Some(1.0), Some(1.8)), -1);
    assert_eq!(body_turn(0, Some(1.0), Some(1.8)), 0);
    assert_eq!(body_turn(1, None, Some(1.8)), 0);
    assert_eq!((walk_confirm(1, 1), walk_confirm(-1, 1), walk_confirm(1, 0)), (0.25, 0.5, 0.5));
}

#[test]
fn a_brief_dip_does_not_end_a_walk() {
    let mut w = 0.0;
    for _ in 0..8 {
        w = walk_weight(w, 1, 0.07, 0.5);
    }
    assert!((w - 1.0f64).abs() < 1e-9);
    w = walk_weight(w, 0, 0.07, 0.5);
    assert!(w > 0.8);
    for _ in 0..20 {
        w = walk_weight(w, -1, 0.07, 0.5);
    }
    assert!(w <= 0.0);
}

#[test]
fn speeding_up_is_eased_and_small_corrections_still_move() {
    let mut r = ease_rate(0.1, 0.8, 0.07, false, 0.5);
    assert!(r < 0.25);
    for _ in 0..15 {
        r = ease_rate(r, 0.8, 0.07, false, 0.5);
    }
    assert!((r - 0.8).abs() < 0.05);
    let speeds = [(8.0, true), (-8.0, true), (8.0, false), (0.4, true), (1234.0, false)].map(|(raw, on)| camera_speed(raw, on));
    assert_eq!(speeds, [20.0, -20.0, 0.0, 0.0, 1230.0]);
}
