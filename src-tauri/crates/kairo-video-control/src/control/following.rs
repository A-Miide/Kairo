//! Cameras that follow a person: `follow::Session` decides, this gives it frames and the time, and sends what it asks.
//!
//! A camera that follows is never left moving either: it stops when no frame has come for a moment, when following ends,
//! when the setup drops the camera, and when Kairo quits. Moving it by hand, a shot, a preset or home ends following; a
//! zoom by hand doesn't, and its size is then the one that is held.

use std::sync::atomic::{AtomicU64, Ordering};

use super::*;
use crate::follow::{Look, Orders, Person, Phase, Rect, Session, Size, Start};

/// How often a camera that follows is looked after.
const TEND_EVERY: Duration = Duration::from_millis(250);

pub(super) struct Following {
    session: Session,
    began: Instant,
    /// Tells this one from a later one on the same camera.
    serial: u64,
}

impl Following {
    fn now(&self) -> f64 {
        self.began.elapsed().as_secs_f64()
    }

    pub(super) fn zoomed_by_hand(&mut self) {
        let now = self.now();
        self.session.zoomed_by_hand(now);
    }

    /// The camera may have missed what it was last told.
    pub(super) fn forget_sent(&mut self) {
        self.session.forget_sent();
    }

    pub(super) fn view(&self) -> FollowView {
        FollowView { phase: self.session.phase, size: self.session.size, nobody: self.session.nobody(self.now()) }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct FollowView {
    pub phase: Phase,
    pub size: Size,
    /// It has looked for a while and nobody is in the picture, or no picture comes in.
    pub nobody: bool,
}

/// Whom to follow, and how.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Whom {
    pub at: Option<(f64, f64)>,
    pub size: Option<Size>,
}

impl Cam {
    fn obey(&mut self, orders: Orders) {
        if let Some((pan, tilt)) = orders.drive {
            self.link.send(Order::DriveExact(pan, tilt));
        }
        if let Some(z) = orders.zoom {
            self.link.send(Order::Zoom(z));
        }
    }

    pub(super) fn follow(&mut self, whom: Whom, looks: Vec<Look>) -> u64 {
        static SERIAL: AtomicU64 = AtomicU64::new(0);
        self.unfollow();
        self.stop_manual();
        let start = Start { pick: whom.at, size: whom.size, looks, measured: self.camera.kind == CameraKind::Canon };
        let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
        self.following = Some(Box::new(Following { session: Session::new(start, 0.0), began: Instant::now(), serial }));
        serial
    }

    /// Ends following, and stops the camera if that was moving it. True if it was following.
    pub(super) fn unfollow(&mut self) -> bool {
        let Some(f) = self.following.take() else { return false };
        if f.session.moving() {
            self.obey(Orders { drive: Some((0, 0)), zoom: Some(0.0) });
        }
        true
    }
}

impl Held {
    pub(super) fn follower(&mut self, id: &str) -> Result<&mut Session, Failure> {
        let c = self.camera(id)?;
        let name = c.camera.name.clone();
        c.following.as_mut().map(|f| &mut f.session).ok_or_else(|| Failure::Invalid(format!("{name} isn't following anyone.")))
    }
}

/// Looks after one camera that follows, until it no longer does.
pub(super) async fn tend(inner: Weak<Inner>, id: String, serial: u64) {
    let mut told = None;
    loop {
        tokio::time::sleep(TEND_EVERY).await;
        let Some(i) = inner.upgrade() else { return };
        let answer = {
            let mut h = i.lock();
            let Some(c) = h.cameras.get_mut(&id) else { return };
            let Some(f) = c.following.as_mut().filter(|f| f.serial == serial) else { return };
            let now = f.now();
            let orders = f.session.tick(now);
            let ask = f.session.wants_reading(now);
            let view = f.view();
            c.obey(orders);
            let answer = ask.then(|| {
                let (tx, rx) = oneshot::channel();
                c.link.send(Order::Read(tx));
                rx
            });
            drop(h);
            if told.replace(view) != Some(view) {
                i.changed();
            }
            answer
        };
        if let Some(answer) = answer {
            let (inner, id) = (inner.clone(), id.clone());
            tokio::spawn(async move {
                let r = tokio::time::timeout(Duration::from_secs(4), answer).await.ok().and_then(Result::ok).flatten();
                let Some(i) = inner.upgrade() else { return };
                let mut h = i.lock();
                if let Some(f) = h.cameras.get_mut(&id).and_then(|c| c.following.as_mut()).filter(|f| f.serial == serial) {
                    let now = f.now();
                    f.session.read(now, r.map(|r| (r.pan_degrees, r.tilt_degrees, r.view_degrees)));
                }
            });
        }
    }
}

/// What a frame did.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Seen {
    #[serde(flatten)]
    pub view: FollowView,
    /// Where the person followed is in that frame.
    pub person: Option<Rect>,
}

impl Control {
    pub fn is_following(&self, id: &str) -> bool {
        self.0.lock().cameras.get(id).is_some_and(|c| c.following.is_some())
    }

    pub fn anyone_followed(&self) -> bool {
        self.0.lock().cameras.values().any(|c| c.following.is_some())
    }

    /// The people in a camera's newest frame. None when that camera follows nobody.
    pub fn seen(&self, id: &str, people: &[Person]) -> Option<Seen> {
        let people: Vec<Person> = people.iter().filter(|p| p.sound()).take(50).cloned().collect();
        let mut h = self.0.lock();
        let c = h.cameras.get_mut(id)?;
        let f = c.following.as_mut()?;
        let (now, before) = (f.now(), f.view());
        let orders = f.session.update(now, &people);
        let view = f.view();
        let person = f.session.target().filter(|_| view.phase == Phase::Following).map(|p| p.body);
        c.obey(orders);
        drop(h);
        if view != before {
            self.0.changed();
        }
        Some(Seen { view, person })
    }
}
