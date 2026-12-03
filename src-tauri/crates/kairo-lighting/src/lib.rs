//! Lighting for Kairo, without any network code: the packets a lighting network
//! takes (Art-Net, sACN, and the OSC cue a lighting program takes), the patch of
//! fixtures, scenes, and the fades between them. The server owns the sockets and
//! the clock (`kairo-server/src/lighting.rs`) and calls into this, so every byte
//! and every fade is tested here without a network.

pub mod artnet;
pub mod capture;
pub mod catalog;
pub mod chase;
pub mod discovery;
pub mod engine;
pub mod live;
pub mod model;
pub mod ofl;
pub mod osc;
pub mod rdm;
pub mod sacn;
pub mod setup;
pub mod usb;

pub use engine::Engine;
pub use model::{AimPoint, Config, Direction, Effect, EffectKind, Fixture, FixtureKind, LightCue, Profile, Protocol, RdmRef, Role, Scene, SceneLevel, UsbOutput};
pub use model::{Fader, FaderTarget};
pub use chase::Chase;
pub use live::{Follow, Pulse, SlideText};

/// Channels in one DMX universe.
pub const CHANNELS: usize = 512;
