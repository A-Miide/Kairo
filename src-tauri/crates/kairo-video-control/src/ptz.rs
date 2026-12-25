//! What every camera connection shares: the orders it takes, the box they wait in, and what it reports.
//!
//! Ported from Churchfront Video's `PTZ.swift` (Copyright 2026 Churchfront LLC, Apache License 2.0) and changed;
//! see `visca.rs` and `canon.rs`.

use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::{oneshot, Notify};

use crate::config::{Camera, CameraKind};

/// Orders waiting for a camera, besides the latest drive and zoom, which replace the ones before them.
const MAX_WAITING: usize = 32;

/// Where a camera points, in its own units. Canon: pan and tilt in hundredths of a degree. VISCA: the camera's
/// own counts.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Position {
    pub pan: i32,
    pub tilt: i32,
    pub zoom: i32,
}

impl Position {
    /// What VISCA's four hex digits, and Canon's ±170 degrees, can hold.
    pub(crate) fn in_range(&self) -> bool {
        let turn = -32768..=32767;
        turn.contains(&self.pan) && turn.contains(&self.tilt) && (0..=65535).contains(&self.zoom)
    }
}

/// Where a camera points now: as it says itself, and in degrees. On a VISCA camera the degrees and the angle of
/// view are an estimate (`visca::Units`).
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    pub position: Position,
    pub pan_degrees: f64,
    pub tilt_degrees: f64,
    /// The horizontal angle of view: small is zoomed in.
    pub view_degrees: f64,
}

pub(crate) enum Order {
    /// Speeds from -1 to 1, up is positive tilt. Zero stops that axis.
    Drive(f64, f64),
    /// Speeds in hundredths of a degree a second (0 to 10000), right and up positive: for following a person.
    DriveExact(i32, i32),
    /// -1 (wide) to 1 (tight); zero stops.
    Zoom(f64),
    GoTo(Position),
    /// Presets count from 1 here, whatever the camera counts from.
    Recall(u16),
    Store(u16),
    Home,
    FocusOnce,
    AutoFocus(bool),
    Read(oneshot::Sender<Option<Reading>>),
    /// Answered once every stop asked for has reached the camera.
    Settled(oneshot::Sender<()>),
}

/// The orders waiting for one camera. Only the newest drive and the newest zoom are kept: a drag makes dozens a
/// second and only the latest matters. A stop always gets in.
#[derive(Default)]
pub(crate) struct Mailbox {
    waiting: Mutex<(VecDeque<Order>, bool)>,
    pub(crate) arrived: Notify,
}

impl Mailbox {
    fn lock(&self) -> std::sync::MutexGuard<'_, (VecDeque<Order>, bool)> {
        self.waiting.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// False when too many are waiting already.
    pub(crate) fn put(&self, o: Order) -> bool {
        {
            let mut w = self.lock();
            match o {
                Order::Drive(..) | Order::DriveExact(..) => w.0.retain(|x| !matches!(x, Order::Drive(..) | Order::DriveExact(..))),
                Order::Zoom(_) => w.0.retain(|x| !matches!(x, Order::Zoom(_))),
                _ if w.0.len() >= MAX_WAITING => return false,
                _ => {}
            }
            w.0.push_back(o);
        }
        self.arrived.notify_one();
        true
    }

    pub(crate) fn take(&self) -> Option<Order> {
        self.lock().0.pop_front()
    }

    pub(crate) fn closed(&self) -> bool {
        self.lock().1
    }

    fn close(&self) {
        self.lock().1 = true;
        self.arrived.notify_one();
    }
}

/// What a camera says of itself.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct LinkStatus {
    pub online: bool,
    /// Whether moves will reach it: Canon gives control to one controller at a time.
    pub control: bool,
    pub model: String,
    /// Preset names the camera reports, by number from 1.
    pub presets: BTreeMap<u16, String>,
    /// Presets that hold only exposure, not a position.
    pub exposure_presets: BTreeSet<u16>,
}

pub(crate) type Tell = Arc<dyn Fn(&LinkStatus) + Send + Sync>;

/// A connection to a camera, kept up until this is dropped or retired.
pub(crate) struct Link {
    mail: Arc<Mailbox>,
}

impl Link {
    pub(crate) fn start(camera: &Camera, tell: Tell) -> Link {
        let mail = Arc::new(Mailbox::default());
        let (camera, inbox) = (camera.clone(), mail.clone());
        match camera.kind {
            CameraKind::Canon => drop(tokio::spawn(crate::canon::run(camera, inbox, tell))),
            CameraKind::ViscaUdp | CameraKind::ViscaTcp => drop(tokio::spawn(crate::visca::run(camera, inbox, tell))),
        }
        Link { mail }
    }

    pub(crate) fn send(&self, o: Order) -> bool {
        self.mail.put(o)
    }

    /// Resolves when the stops asked for have reached the camera, or `wait` has passed.
    pub(crate) fn settled(&self, wait: Duration) -> impl std::future::Future<Output = ()> + Send + 'static {
        let (tx, rx) = oneshot::channel();
        self.mail.put(Order::Settled(tx));
        async move {
            let _ = tokio::time::timeout(wait, rx).await;
        }
    }

    /// Lets the camera go once what it was last told has reached it.
    pub(crate) fn retire(self) {
        let last = self.settled(Duration::from_secs(2));
        tokio::spawn(async move {
            last.await;
            drop(self);
        });
    }
}

impl Drop for Link {
    fn drop(&mut self) {
        self.mail.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_newest_move_waits_and_a_stop_always_gets_in() {
        let m = Mailbox::default();
        for i in 0..500 {
            assert!(m.put(Order::Drive(f64::from(i) / 500.0, 0.0)));
            assert!(m.put(Order::Zoom(0.5)));
        }
        while m.put(Order::Home) {}
        assert_eq!(m.lock().0.len(), MAX_WAITING, "bounded");
        assert!(m.put(Order::Drive(0.0, 0.0)) && m.put(Order::Zoom(0.0)));
        let left: Vec<Order> = std::iter::from_fn(|| m.take()).collect();
        assert_eq!(left.len(), MAX_WAITING);
        assert!(matches!(left[left.len() - 2..], [Order::Drive(0.0, 0.0), Order::Zoom(0.0)]), "the stops go last, after everything asked before them");
    }
}
