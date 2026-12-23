//! The switcher and the cameras together, and the rules around them:
//!
//! - A camera is never left moving. A move lasts only as long as it is asked for (`HOLD_FOR`): the page repeats it
//!   while the stick is held, so a page that closes, hangs or loses the connection lets go. A camera being moved is
//!   also stopped when it is cut to live, when the setup drops it, and when Kairo quits.
//! - A camera that is live isn't moved unless the call says `allow_live`. One that already follows a person
//!   (`following.rs`) keeps doing so when it goes live: that is what it is for.
//!
//! The rules are ported from Churchfront Video's `PTZController` (`PTZ.swift`), `ControlTools.swift` and
//! `ShotDeck.swift` (Copyright 2026 Churchfront LLC, Apache License 2.0) and changed: the repeat-to-keep-moving
//! rule is added, because here the hands are in a web page and not in this process.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::sync::{oneshot, watch};

use crate::atem::{self, State};
use crate::config::{Camera, CameraKind, Setup, Shot, MAX_PRESET, MAX_SHOTS};
use crate::follow::{Look, Size};
use crate::ptz::{Link, LinkStatus, Order, Reading};

mod following;
pub use following::{FollowView, Seen};

/// How long a move lasts unless it is asked for again.
const HOLD_FOR: Duration = Duration::from_millis(1000);
/// A move for a set time (`duration_ms`).
const TIMED: std::ops::RangeInclusive<u64> = 50..=5000;
/// Stick movement smaller than this is a hand resting on it.
const DEAD_DRIVE: f64 = 0.08;
const DEAD_ZOOM: f64 = 0.05;
/// How long quitting waits for the stops to reach the cameras.
const QUIT_WAIT: Duration = Duration::from_millis(1500);

/// Why something wasn't done, in words for the operator.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Failure {
    NotFound(String),
    Invalid(String),
    /// The camera is live and the call didn't say `allow_live`.
    Live(String),
    /// The device isn't answering, or another controller has it.
    Unreachable(String),
    Busy,
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Failure::NotFound(m) | Failure::Invalid(m) | Failure::Live(m) | Failure::Unreachable(m) => f.write_str(m),
            Failure::Busy => f.write_str("Too much was asked at once. Try again."),
        }
    }
}

/// What a camera is asked to do, as the page sends it: `{ "action": "move", "x": 0.5, "y": 0 }`.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "action", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum CameraOrder {
    /// The stick, -1 to 1 each way: right and up are positive. Repeat it to keep moving.
    Move {
        #[serde(default)]
        x: f64,
        #[serde(default)]
        y: f64,
        #[serde(default = "normal")]
        speed: f64,
        duration_ms: Option<u64>,
    },
    /// -1 (wide) to 1 (tight). Repeat it to keep zooming.
    Zoom {
        z: f64,
        #[serde(default = "normal")]
        speed: f64,
        duration_ms: Option<u64>,
    },
    Stop,
    FocusOnce,
    AutoFocus { on: bool },
    Home,
    /// A shot kept by Kairo, by id or name.
    Shot { shot: String },
    /// A preset kept on the camera, from 1.
    Preset { preset: u16 },
    StorePreset { preset: u16 },
    /// Follow a person: the one at `at` (shares of the picture, from its top left), or the one nearest the middle.
    /// `size`: how to frame them; without it, as the shot is now. `known`: the person kept with `RememberPerson`, if
    /// there is one.
    Follow {
        at: Option<(f64, f64)>,
        size: Option<Size>,
        #[serde(default)]
        known: bool,
    },
    /// Frame the person followed another way.
    FollowSize { size: Size },
    StopFollowing,
    /// Keeps what the person followed looks like, to find them again on any camera until Kairo quits.
    RememberPerson,
}

fn normal() -> f64 {
    1.0
}

/// One place a camera can be sent, in button order: the shots kept by Kairo, then the camera's own presets.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum Place {
    Shot { id: String, name: String },
    Preset { preset: u16, name: String },
}

struct Cam {
    camera: Camera,
    link: Link,
    status: LinkStatus,
    /// Moving by hand until then; None when it isn't.
    drive_until: Option<Instant>,
    zoom_until: Option<Instant>,
    /// Something is watching those times.
    watched: bool,
    /// The last direction and speed sent, in twelfths, so a repeat doesn't flood the camera.
    step: Option<(i32, i32, i32)>,
    live: bool,
    /// The place it was last sent: "shot:<id>" or "preset:<number>".
    last_used: Option<String>,
    following: Option<Box<following::Following>>,
}

impl Cam {
    fn new(camera: &Camera, inner: &Weak<Inner>) -> Cam {
        let (inner, id) = (inner.clone(), camera.id.clone());
        let link = Link::start(
            camera,
            Arc::new(move |status| {
                if let Some(i) = inner.upgrade() {
                    i.camera_said(&id, status);
                }
            }),
        );
        Cam { camera: camera.clone(), link, status: LinkStatus::default(), drive_until: None, zoom_until: None, watched: false, step: None, live: false, last_used: None, following: None }
    }

    fn stop_drive(&mut self) {
        self.drive_until = None;
        self.step = None;
        self.link.send(Order::Drive(0.0, 0.0));
    }

    fn stop_zoom(&mut self) {
        self.zoom_until = None;
        self.link.send(Order::Zoom(0.0));
    }

    fn moving(&self) -> bool {
        self.drive_until.is_some() || self.zoom_until.is_some()
    }

    /// Stops what is being moved by hand, if anything is.
    fn stop_manual(&mut self) -> bool {
        let was = self.moving();
        if self.drive_until.is_some() {
            self.stop_drive();
        }
        if self.zoom_until.is_some() {
            self.stop_zoom();
        }
        was
    }

    /// Stops it, whatever moves it. True if something did.
    fn stop_all(&mut self) -> bool {
        let followed = self.unfollow();
        self.stop_manual() || followed
    }

    /// The hand is off it: it is being sent somewhere, and must not be stopped on the way.
    fn let_go(&mut self) {
        (self.drive_until, self.zoom_until, self.step) = (None, None, None);
    }

    fn presets(&self) -> BTreeMap<u16, String> {
        let mut names = self.status.presets.clone();
        // What was typed wins over what the camera reports.
        names.extend(self.camera.preset_names.clone());
        names
    }

    fn places(&self) -> Vec<Place> {
        let shots = self.camera.shots.iter().map(|s| Place::Shot { id: s.id.clone(), name: s.name.clone() });
        let presets = self.presets().into_iter().filter(|(n, _)| !self.status.exposure_presets.contains(n));
        shots.chain(presets.map(|(preset, name)| Place::Preset { preset, name })).collect()
    }
}

#[derive(Default)]
struct Held {
    setup: Setup,
    switcher: Option<atem::Client>,
    state: State,
    link: atem::Link,
    cameras: BTreeMap<String, Cam>,
    /// The person kept with `RememberPerson`.
    person: Vec<Look>,
    /// Where connections run, for stopping them from outside.
    runtime: Option<tokio::runtime::Handle>,
}

struct Inner {
    held: Mutex<Held>,
    changes: watch::Sender<u64>,
}

/// The switcher and cameras of a setup. Nothing connects, and nothing runs, until a setup names a device.
#[derive(Clone)]
pub struct Control(Arc<Inner>);

impl Default for Control {
    fn default() -> Self {
        Control(Arc::new(Inner { held: Mutex::default(), changes: watch::Sender::new(0) }))
    }
}

impl Inner {
    fn lock(&self) -> MutexGuard<'_, Held> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn changed(&self) {
        self.changes.send_modify(|n| *n = n.wrapping_add(1));
    }

    fn camera_said(&self, id: &str, status: &LinkStatus) {
        if let Some(c) = self.lock().cameras.get_mut(id) {
            // It may have missed what it was last told: send the next move even if it is the same one.
            if c.status.control != status.control {
                c.step = None;
                if let Some(f) = &mut c.following {
                    f.forget_sent();
                }
            }
            c.status = status.clone();
        }
        self.changed();
    }

    fn switcher_said(&self, state: &State, link: &atem::Link) {
        {
            let mut h = self.lock();
            h.state = state.clone();
            h.link = link.clone();
            h.follow_live();
        }
        self.changed();
    }
}

impl Held {
    /// A camera cut to live while it is being moved by hand is stopped, whoever made the cut.
    fn follow_live(&mut self) {
        for c in self.cameras.values_mut() {
            let live = c.camera.switcher_input.is_some_and(|i| self.state.on_program(i));
            if live && !c.live {
                c.stop_manual();
            }
            c.live = live;
        }
    }

    fn camera(&mut self, id: &str) -> Result<&mut Cam, Failure> {
        if self.cameras.contains_key(id) {
            return Ok(self.cameras.get_mut(id).unwrap());
        }
        Err(match self.setup.cameras.iter().find(|c| c.id == id) {
            Some(c) => Failure::Unreachable(format!("{} has no address yet.", c.name)),
            None => Failure::NotFound("There is no camera like that in the setup.".into()),
        })
    }

    /// The camera, if a move will reach it and is allowed.
    fn movable(&mut self, id: &str, allow_live: bool) -> Result<&mut Cam, Failure> {
        let c = self.camera(id)?;
        let name = &c.camera.name;
        if c.live && !allow_live {
            return Err(Failure::Live(format!("{name} is live. Everyone watching would see it move.")));
        }
        // A VISCA camera on UDP may never say it is there and still do as it is told.
        if c.camera.kind != CameraKind::ViscaUdp {
            if !c.status.online {
                return Err(Failure::Unreachable(format!("{name} isn't answering.")));
            }
            if !c.status.control {
                return Err(Failure::Unreachable(format!("Another controller has {name}. Kairo is asking for control.")));
            }
        }
        Ok(c)
    }
}

/// Stops a camera when nobody has asked it to keep moving for a while. Ends when it isn't moving.
async fn watch_holds(inner: Weak<Inner>, id: String) {
    loop {
        let next = {
            let Some(i) = inner.upgrade() else { return };
            let mut h = i.lock();
            let Some(c) = h.cameras.get_mut(&id) else { return };
            let now = Instant::now();
            let was = c.moving();
            if c.drive_until.is_some_and(|t| t <= now) {
                c.stop_drive();
            }
            if c.zoom_until.is_some_and(|t| t <= now) {
                c.stop_zoom();
            }
            let next = [c.drive_until, c.zoom_until].into_iter().flatten().min();
            if next.is_none() {
                c.watched = false;
                drop(h);
                if was {
                    i.changed();
                }
                return;
            }
            next
        };
        if let Some(at) = next {
            tokio::time::sleep_until(at.into()).await;
        }
    }
}

impl Control {
    /// Counts up at every change of `status`.
    pub fn changes(&self) -> watch::Receiver<u64> {
        self.0.changes.subscribe()
    }

    pub fn setup(&self) -> Setup {
        self.0.lock().setup.clone()
    }

    /// Takes a validated setup. Only what has a new address reconnects, not what has a new name or shot. Must be
    /// called on the runtime the connections are to live on.
    pub fn configure(&self, setup: Setup) {
        let retired = {
            let mut h = self.0.lock();
            h.runtime = Some(tokio::runtime::Handle::current());
            if h.setup.switcher != setup.switcher {
                h.switcher = None;
                h.state = State::default();
                h.link = atem::Link::Idle;
                if !setup.switcher.host.is_empty() {
                    h.link = atem::Link::Connecting;
                    let inner = Arc::downgrade(&self.0);
                    let (host, port) = (setup.switcher.host.clone(), setup.switcher.port);
                    let mine = (host.clone(), port);
                    h.switcher = Some(atem::Client::connect(
                        host,
                        port,
                        Arc::new(move |state, link| {
                            // A connection that was replaced may still have a word to say; only the current one is heard.
                            if let Some(i) = inner.upgrade() {
                                let now = i.lock().setup.switcher.clone();
                                if (now.host, now.port) == mine {
                                    i.switcher_said(state, link);
                                }
                            }
                        }),
                    ));
                }
            }
            let wiring = |c: &Camera| (c.host.clone(), c.port, c.kind, c.first_preset);
            let mut old = std::mem::take(&mut h.cameras);
            let weak = Arc::downgrade(&self.0);
            for c in setup.cameras.iter().filter(|c| !c.host.is_empty()) {
                let same = old.get(&c.id).is_some_and(|o| wiring(&o.camera) == wiring(c));
                let cam = match old.remove(&c.id).filter(|_| same) {
                    Some(mut kept) => {
                        kept.camera = c.clone();
                        kept
                    }
                    None => Cam::new(c, &weak),
                };
                h.cameras.insert(c.id.clone(), cam);
            }
            h.setup = setup;
            h.follow_live();
            old
        };
        for (_, mut c) in retired {
            c.stop_all();
            c.link.retire();
        }
        self.0.changed();
    }

    pub fn switcher(&self, c: atem::Command) -> Result<(), Failure> {
        use atem::Command::*;
        let mut h = self.0.lock();
        if h.switcher.is_none() {
            return Err(Failure::NotFound("No switcher is set up.".into()));
        }
        if h.link != atem::Link::Online {
            return Err(Failure::Unreachable("The switcher isn't connected.".into()));
        }
        let s = &h.state;
        let has_me = |me: u8| s.program.contains_key(&me).then_some(()).ok_or_else(|| Failure::Invalid(format!("The switcher has no M/E {}.", u16::from(me) + 1)));
        let has_dsk = |d: u8| s.dsk_on_air.contains_key(&d).then_some(()).ok_or_else(|| Failure::Invalid(format!("The switcher has no downstream key {}.", u16::from(d) + 1)));
        let source = |i: u16, fits: fn(u16) -> bool| (s.inputs.contains_key(&i) && fits(i)).then_some(()).ok_or_else(|| Failure::Invalid(format!("The switcher has no input {i} for that.")));
        match c {
            Program { input, me } | Preview { input, me } => {
                has_me(me)?;
                source(input, atem::is_bus_source)?;
            }
            Cut { me } | Auto { me } | FadeToBlack { me } | TransitionPosition { me, .. } | TransitionRate { me, .. } | NextTransition { me, .. } => has_me(me)?,
            TransitionStyle { style, me } => {
                has_me(me)?;
                if style > 4 {
                    return Err(Failure::Invalid("A transition's style is 0 to 4.".into()));
                }
            }
            Key { key, me, .. } => {
                if !s.key_on_air.contains_key(&(me, key)) {
                    return Err(Failure::Invalid(format!("The switcher has no key {} there.", u16::from(key) + 1)));
                }
            }
            Dsk { dsk, .. } | DskTie { dsk, .. } | DskAuto { dsk } => has_dsk(dsk)?,
            Aux { aux, input } => {
                if !s.aux.contains_key(&aux) {
                    return Err(Failure::Invalid(format!("The switcher has no aux {}.", u16::from(aux) + 1)));
                }
                source(input, atem::is_aux_source)?;
            }
            Macro { index } => {
                if !s.macros.contains_key(&index) {
                    return Err(Failure::Invalid("The switcher has no macro there.".into()));
                }
            }
            StopMacro => {}
            Stream { .. } if !s.has_streaming => return Err(Failure::Invalid("This switcher can't stream.".into())),
            Record { .. } if !s.has_recording => return Err(Failure::Invalid("This switcher can't record.".into())),
            Stream { .. } | Record { .. } => {}
        }
        // The camera about to go live is let go before the cut, not after the switcher reports it.
        let going_live = match c {
            Program { input, .. } => Some(input),
            Cut { me } | Auto { me } | TransitionPosition { me, .. } => s.preview.get(&me).copied(),
            _ => None,
        };
        let sent = h.switcher.as_ref().is_some_and(|w| w.send(c));
        if !sent {
            return Err(Failure::Busy);
        }
        let mut stopped = false;
        for cam in h.cameras.values_mut().filter(|c| going_live.is_some() && c.camera.switcher_input == going_live && !c.live) {
            stopped |= cam.stop_manual();
        }
        drop(h);
        if stopped {
            self.0.changed();
        }
        Ok(())
    }

    pub fn camera(&self, id: &str, order: CameraOrder, allow_live: bool) -> Result<(), Failure> {
        let mut h = self.0.lock();
        let held = |ms: Option<u64>| match ms {
            Some(ms) if !TIMED.contains(&ms) => Err(Failure::Invalid(format!("A timed move lasts {} to {} ms.", TIMED.start(), TIMED.end()))),
            Some(ms) => Ok(Instant::now() + Duration::from_millis(ms)),
            None => Ok(Instant::now() + HOLD_FOR),
        };
        let fits = |speed: f64| if (0.25..=2.0).contains(&speed) { Ok(()) } else { Err(Failure::Invalid("Speed is 0.25 to 2.".into())) };
        let numbered = |n: u16| if (1..=MAX_PRESET).contains(&n) { Ok(n) } else { Err(Failure::Invalid(format!("Presets are 1 to {MAX_PRESET}."))) };
        let ok = |sent: bool| if sent { Ok(()) } else { Err(Failure::Busy) };
        let mut watch = false;
        let mut tend = None;
        match order {
            // Letting go is always allowed, and always sent.
            CameraOrder::Stop => {
                let c = h.camera(id)?;
                c.unfollow();
                c.stop_drive();
                c.stop_zoom();
            }
            CameraOrder::Move { x, y, speed, duration_ms } => {
                let (until, ()) = (held(duration_ms)?, fits(speed)?);
                let rest = |v: f64| if v.abs() < DEAD_DRIVE { 0.0 } else { v.clamp(-1.0, 1.0) };
                let (px, py) = (rest(x), rest(y));
                if px == 0.0 && py == 0.0 {
                    let c = h.camera(id)?;
                    if c.following.is_none() {
                        c.stop_drive();
                    }
                } else {
                    let c = h.movable(id, allow_live)?;
                    c.unfollow();
                    let twelfths = |v: f64| (v * 12.0).round() as i32;
                    let step = (twelfths(px), twelfths(py), (speed * 100.0).round() as i32);
                    c.drive_until = Some(until);
                    if c.step != Some(step) {
                        c.step = Some(step);
                        c.link.send(Order::Drive(px * speed, py * speed));
                    }
                    watch = !std::mem::replace(&mut c.watched, true);
                }
            }
            CameraOrder::Zoom { z, speed, duration_ms } => {
                let (until, ()) = (held(duration_ms)?, fits(speed)?);
                if z.abs() < DEAD_ZOOM {
                    let c = h.camera(id)?;
                    if c.following.is_none() || c.zoom_until.is_some() {
                        c.stop_zoom();
                    }
                } else {
                    let c = h.movable(id, allow_live)?;
                    if let Some(f) = &mut c.following {
                        f.zoomed_by_hand();
                    }
                    c.zoom_until = Some(until);
                    c.link.send(Order::Zoom(z.clamp(-1.0, 1.0) * speed));
                    watch = !std::mem::replace(&mut c.watched, true);
                }
            }
            CameraOrder::FocusOnce => ok(h.movable(id, allow_live)?.link.send(Order::FocusOnce))?,
            CameraOrder::AutoFocus { on } => ok(h.movable(id, allow_live)?.link.send(Order::AutoFocus(on)))?,
            CameraOrder::Home => {
                let c = h.movable(id, allow_live)?;
                c.unfollow();
                ok(c.link.send(Order::Home))?;
                c.let_go();
            }
            CameraOrder::Shot { shot } => {
                let c = h.movable(id, allow_live)?;
                let named = |s: &&Shot| s.name.to_lowercase() == shot.trim().to_lowercase();
                let found = c.camera.shots.iter().find(|s| s.id == shot).or_else(|| c.camera.shots.iter().find(named)).cloned();
                let s = found.ok_or_else(|| Failure::NotFound(format!("{} has no shot like that.", c.camera.name)))?;
                c.unfollow();
                ok(c.link.send(Order::GoTo(s.position)))?;
                c.let_go();
                c.last_used = Some(format!("shot:{}", s.id));
            }
            CameraOrder::Preset { preset } => {
                let c = h.movable(id, allow_live)?;
                let n = numbered(preset)?;
                c.unfollow();
                ok(c.link.send(Order::Recall(n)))?;
                c.let_go();
                c.last_used = Some(format!("preset:{preset}"));
            }
            CameraOrder::StorePreset { preset } => {
                // Storing doesn't move the camera, so a live one may be stored.
                let c = h.movable(id, true)?;
                if !c.camera.kind.stores_presets() {
                    return Err(Failure::Invalid("This camera's presets are stored on its own web page. Save a shot in Kairo instead.".into()));
                }
                ok(c.link.send(Order::Store(numbered(preset)?)))?;
            }
            CameraOrder::Follow { at, size, known } => {
                if at.is_some_and(|(x, y)| !(0.0..=1.0).contains(&x) || !(0.0..=1.0).contains(&y)) {
                    return Err(Failure::Invalid("A place in the picture is 0 to 1 across and down.".into()));
                }
                let looks = if known { h.person.clone() } else { Vec::new() };
                let c = h.movable(id, allow_live)?;
                tend = Some(c.follow(following::Whom { at, size }, looks));
            }
            CameraOrder::FollowSize { size } => h.follower(id)?.set_size(size),
            CameraOrder::StopFollowing => {
                h.camera(id)?.unfollow();
            }
            CameraOrder::RememberPerson => {
                let looks = h.follower(id)?.looks().to_vec();
                if looks.is_empty() {
                    return Err(Failure::Invalid("They are too small in the picture to remember. Zoom in and try again.".into()));
                }
                h.person = looks;
            }
        }
        let run = h.runtime.clone();
        drop(h);
        if let Some(run) = &run {
            if watch {
                run.spawn(watch_holds(Arc::downgrade(&self.0), id.to_string()));
            }
            if let Some(serial) = tend {
                run.spawn(following::tend(Arc::downgrade(&self.0), id.to_string(), serial));
            }
        }
        self.0.changed();
        Ok(())
    }

    /// Where a camera points now.
    pub async fn position(&self, id: &str) -> Result<Reading, Failure> {
        let (tx, rx) = oneshot::channel();
        let name = {
            let mut h = self.0.lock();
            let c = h.camera(id)?;
            if !c.link.send(Order::Read(tx)) {
                return Err(Failure::Busy);
            }
            c.camera.name.clone()
        };
        let read = tokio::time::timeout(Duration::from_secs(4), rx).await;
        read.ok().and_then(Result::ok).flatten().ok_or_else(|| Failure::Unreachable(format!("{name} didn't say where it is pointing. Check that it's answering and try again.")))
    }

    /// Keeps where a camera points now as a shot: a new one, or over `replacing` (its name stays if `name` is empty).
    pub async fn save_shot(&self, id: &str, name: &str, replacing: Option<&str>, new_id: String) -> Result<Shot, Failure> {
        let name = name.trim();
        if !name.is_empty() && !crate::config::valid_name(name) {
            return Err(Failure::Invalid("That shot's name is too long.".into()));
        }
        let position = self.position(id).await?.position;
        self.edit_shots(id, |shots| {
            if let Some(r) = replacing {
                let s = shots.iter_mut().find(|s| s.id == r).ok_or_else(no_shot)?;
                s.position = position;
                if !name.is_empty() {
                    s.name = name.to_string();
                }
                return Ok(s.clone());
            }
            if shots.len() >= MAX_SHOTS {
                return Err(Failure::Invalid(format!("A camera can have up to {MAX_SHOTS} shots.")));
            }
            let name = if name.is_empty() { format!("Shot {}", shots.len() + 1) } else { name.to_string() };
            shots.push(Shot { id: new_id, name, position });
            Ok(shots[shots.len() - 1].clone())
        })
    }

    pub fn rename_shot(&self, id: &str, shot: &str, name: &str) -> Result<Shot, Failure> {
        let name = name.trim();
        if !crate::config::valid_name(name) {
            return Err(Failure::Invalid("Give the shot a name, up to 60 characters.".into()));
        }
        self.edit_shots(id, |shots| {
            let s = shots.iter_mut().find(|s| s.id == shot).ok_or_else(no_shot)?;
            s.name = name.to_string();
            Ok(s.clone())
        })
    }

    pub fn delete_shot(&self, id: &str, shot: &str) -> Result<Shot, Failure> {
        self.edit_shots(id, |shots| {
            let at = shots.iter().position(|s| s.id == shot).ok_or_else(no_shot)?;
            Ok(shots.remove(at))
        })
    }

    fn edit_shots(&self, id: &str, edit: impl FnOnce(&mut Vec<Shot>) -> Result<Shot, Failure>) -> Result<Shot, Failure> {
        let done = {
            let mut h = self.0.lock();
            let i = h.setup.cameras.iter().position(|c| c.id == id).ok_or_else(|| Failure::NotFound("There is no camera like that in the setup.".into()))?;
            let done = edit(&mut h.setup.cameras[i].shots)?;
            let shots = h.setup.cameras[i].shots.clone();
            if let Some(c) = h.cameras.get_mut(id) {
                c.camera.shots = shots;
            }
            done
        };
        self.0.changed();
        Ok(done)
    }

    /// Stops every camera being moved by hand or following a person.
    pub fn stop_all(&self) {
        let stopped = self.0.lock().cameras.values_mut().filter_map(|c| c.stop_all().then_some(())).count();
        if stopped > 0 {
            self.0.changed();
        }
    }

    /// Kairo is quitting: stops every camera it is moving, and waits (a moment at most) for the stops to reach
    /// them. A camera keeps turning at the last speed it was given until it's told to stop. Not to be called from
    /// the runtime itself.
    pub fn quit(&self) {
        let (runtime, stops) = {
            let mut h = self.0.lock();
            let stops: Vec<_> = h.cameras.values_mut().filter_map(|c| c.stop_all().then(|| c.link.settled(QUIT_WAIT))).collect();
            (h.runtime.clone(), stops)
        };
        let Some(runtime) = runtime.filter(|_| !stops.is_empty()) else { return };
        let (done, wait) = std::sync::mpsc::channel();
        runtime.spawn(async move {
            for s in stops {
                s.await;
            }
            let _ = done.send(());
        });
        let _ = wait.recv_timeout(QUIT_WAIT + Duration::from_millis(200));
    }

    pub fn status(&self) -> Status {
        let h = self.0.lock();
        let next = h.state.preview.get(&0).copied();
        let cameras = h.setup.cameras.iter().map(|c| {
            let cam = h.cameras.get(&c.id);
            CameraView {
                id: c.id.clone(),
                name: c.name.clone(),
                online: cam.is_some_and(|c| c.status.online),
                control: cam.is_some_and(|c| c.status.control),
                model: cam.map(|c| c.status.model.clone()).unwrap_or_default(),
                live: cam.is_some_and(|c| c.live),
                next: c.switcher_input.is_some() && c.switcher_input == next,
                moving: cam.is_some_and(Cam::moving),
                stores_presets: c.kind.stores_presets(),
                places: cam.map(Cam::places).unwrap_or_default(),
                last_used: cam.and_then(|c| c.last_used.clone()),
                following: cam.and_then(|c| c.following.as_ref().map(|f| f.view())),
            }
        });
        Status { switcher: SwitcherView::new(&h), cameras: cameras.collect(), person_known: !h.person.is_empty() }
    }
}

fn no_shot() -> Failure {
    Failure::NotFound("That shot isn't there any more.".into())
}

/// What the page shows.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Status {
    pub switcher: SwitcherView,
    pub cameras: Vec<CameraView>,
    /// A person is kept for `follow` with `known`.
    #[serde(rename = "personKnown")]
    pub person_known: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraView {
    pub id: String,
    pub name: String,
    pub online: bool,
    pub control: bool,
    pub model: String,
    pub live: bool,
    pub next: bool,
    pub moving: bool,
    pub stores_presets: bool,
    pub places: Vec<Place>,
    pub last_used: Option<String>,
    /// The person it follows; None when it follows nobody.
    pub following: Option<FollowView>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitcherView {
    /// "off", "connecting", "online" or "offline".
    pub link: &'static str,
    pub problem: Option<String>,
    pub product: String,
    pub version: String,
    pub inputs: Vec<InputView>,
    pub mix_effects: Vec<MixView>,
    pub dsks: Vec<KeyView>,
    pub aux: Vec<u16>,
    pub macros: Vec<MacroView>,
    pub macro_running: Option<u16>,
    /// Sources seen on program and on preview, keys included.
    pub tally: Tally,
    /// None when the switcher has no recorder or encoder of its own.
    pub recording: Option<bool>,
    pub streaming: Option<Streaming>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct InputView {
    pub id: u16,
    pub name: String,
    pub short: String,
    /// Can go on program and preview.
    pub bus: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MixView {
    pub program: Option<u16>,
    pub preview: Option<u16>,
    pub transition: TransitionView,
    pub keys: Vec<KeyView>,
    pub black: bool,
    pub fading_to_black: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransitionView {
    pub active: bool,
    pub position: f64,
    pub style: u8,
    pub frames: u8,
    pub selection: u8,
    pub bar_at_top: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyView {
    pub on_air: bool,
    pub fill: Option<u16>,
    pub cut: Option<u16>,
    /// Downstream keys only.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tie: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct MacroView {
    pub index: u16,
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Tally {
    pub program: Vec<u16>,
    pub preview: Vec<u16>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Streaming {
    Off,
    Connecting,
    On,
}

impl SwitcherView {
    fn new(h: &Held) -> SwitcherView {
        let s = &h.state;
        let (link, problem) = match &h.link {
            atem::Link::Idle => ("off", None),
            atem::Link::Connecting => ("connecting", None),
            atem::Link::Online => ("online", None),
            atem::Link::Offline(why) => ("offline", Some(why.clone())),
        };
        let mut inputs: Vec<InputView> = s.inputs.iter().map(|(id, i)| InputView { id: *id, name: i.long.clone(), short: i.short.clone(), bus: atem::is_bus_source(*id) }).collect();
        // Inputs first in number order, then black, bars, colours, media players.
        inputs.sort_by_key(|i| (!(1..=999).contains(&i.id), i.id));
        let mixes = s.program.keys().next_back().map_or(0, |me| u16::from(*me) + 1);
        let mix = |me: u8| MixView {
            program: s.program.get(&me).copied(),
            preview: s.preview.get(&me).copied(),
            transition: TransitionView {
                active: s.in_transition.get(&me) == Some(&true),
                position: s.position.get(&me).copied().unwrap_or_default(),
                style: s.style.get(&me).copied().unwrap_or_default(),
                frames: s.mix_rate.get(&me).copied().unwrap_or_default(),
                selection: s.next_selection.get(&me).copied().unwrap_or_default(),
                bar_at_top: s.bar_at_top.get(&me) == Some(&true),
            },
            keys: s.key_on_air.iter().filter(|((m, _), _)| *m == me).map(|(k, on)| KeyView { on_air: *on, fill: s.key_fill.get(k).copied(), cut: s.key_cut.get(k).copied(), active: None, tie: None }).collect(),
            black: s.ftb_black.get(&me) == Some(&true),
            fading_to_black: s.ftb_in_transition.get(&me) == Some(&true),
        };
        let dsk = |(d, on): (&u8, &bool)| KeyView {
            on_air: *on,
            fill: s.dsk_fill.get(d).copied(),
            cut: s.dsk_cut.get(d).copied(),
            active: Some(s.dsk_in_transition.get(d) == Some(&true)),
            tie: Some(s.dsk_tie.get(d) == Some(&true)),
        };
        let seen = |bit: u8| s.tally.iter().filter(|(_, t)| **t & bit != 0).map(|(id, _)| *id).collect();
        SwitcherView {
            link,
            problem,
            product: s.product.clone(),
            version: s.version.clone(),
            inputs,
            mix_effects: (0..mixes).map(|me| mix(me as u8)).collect(),
            dsks: s.dsk_on_air.iter().map(dsk).collect(),
            aux: s.aux.values().copied().collect(),
            macros: s.macros.iter().map(|(index, name)| MacroView { index: *index, name: name.clone() }).collect(),
            macro_running: s.macro_running,
            tally: Tally { program: seen(1), preview: seen(2) },
            recording: s.has_recording.then(|| s.recording()),
            streaming: s.has_streaming.then(|| if s.streaming() { Streaming::On } else if s.stream_connecting() { Streaming::Connecting } else { Streaming::Off }),
        }
    }
}
