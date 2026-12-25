//! Control of an ATEM video switcher and PTZ cameras over the network.
//!
//! `atem` speaks the switcher's own protocol and keeps its whole state; `visca` and `canon` drive cameras;
//! `Control` holds them all and the rules around them: a camera is never left moving, and one that is live
//! isn't moved unless the caller says so. The server's routes (`kairo-server/src/video_control.rs`) are a thin
//! layer over `Control`. docs/VIDEO_CONTROL.md has the whole picture.
//!
//! The protocol code is ported from an Apache 2.0 project; see docs/THIRD_PARTY.md. Each ported file says so.

pub mod atem;
mod canon;
pub mod config;
mod control;
pub mod discover;
pub mod follow;
pub mod net;
mod ptz;
mod visca;

pub use config::{Camera, CameraKind, Setup, Shot, Switcher};
pub use control::{CameraOrder, CameraView, Control, Failure, FollowView, Place, Seen, Status};
pub use ptz::{Position, Reading};
