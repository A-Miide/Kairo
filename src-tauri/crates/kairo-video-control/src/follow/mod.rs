//! Following a person: a camera keeps one person framed as they move about the stage.
//!
//! - `person`: what a frame says about the people in it, and the interface to whatever finds them (`FindPeople`).
//! - `framing`: the three shot sizes and where the person sits in each.
//! - `identity`: which person in a new frame is the one being followed.
//! - `motion`: the sums, each a plain function.
//! - `session`: one camera following one person: frames and camera readings in, speeds out. It has no clock, no
//!   network and no pictures, so the same cases give the same speeds as the program it came from
//!   (`tests/follow_original.rs`).
//! - `scan`: from a place in a wide picture to where to point a camera, and who is who across cameras.
//!
//! `control.rs` gives each session its frames and sends what it asks to the camera.
//!
//! Ported from Churchfront Video's `Tracker.swift`, `Identity.swift` and `StageScan.swift` (Copyright 2026 Churchfront
//! LLC, Apache License 2.0) and changed: rewritten in Rust, the time and what the camera says are handed in, the finding
//! of people is behind an interface, and the tuning file, the log for tuning and the running of a stage scan are left out.
//! The numbers are the original's.

mod framing;
pub mod identity;
pub mod motion;
mod person;
pub mod scan;
mod session;

pub use framing::{classify, Rule, Size};
pub use person::{FindPeople, Look, Person, Rect};
pub use session::{Orders, Phase, Session, Start};
