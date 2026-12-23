//! Canon cameras over their own HTTP control (CR-N and other Canon PTZ cameras): open a session, claim control,
//! then `control.cgi` with pan=left|right|stop, tilt=up|down|stop, zoom=tele|wide|stop, p=<preset>. A Canon
//! gives control to one session at a time.
//!
//! Ported from Churchfront Video's `PTZ.swift` (Copyright 2026 Churchfront LLC, Apache License 2.0) and changed:
//! rewritten in Rust, exposure and the camera's admin login left out, waiting requests bounded, a newer move goes
//! after what was asked before it, a camera that was moving when its session was lost is stopped when it is back,
//! and the repeat of a stop doesn't cut short a preset or home asked for straight after it.

use std::collections::{BTreeMap, VecDeque};
use std::time::{Duration, Instant};

use tokio::sync::{mpsc, oneshot};

use crate::config::{Camera, MAX_PRESET};
use crate::net::http_get;
use crate::ptz::{LinkStatus, Mailbox, Order, Position, Reading, Tell};

const WAIT: Duration = Duration::from_secs(3);
/// Position reads have their own connection and never hold up a move.
const READ_WAIT: Duration = Duration::from_secs(2);
const REOPEN: Duration = Duration::from_secs(3);
/// While another controller has the camera, how often to ask for control.
const RECLAIM: Duration = Duration::from_millis(1500);
const KEEP_ALIVE: Duration = Duration::from_secs(10);
const PRESETS_EVERY: Duration = Duration::from_secs(60);
/// A stop is sent once more after this, unless something newer was asked.
const STOP_AGAIN: Duration = Duration::from_millis(300);
const STOP_TRIES: u8 = 3;
const MAX_QUEUED: usize = 32;
const MAX_ASKING: usize = 32;

const STOP: [&str; 2] = ["pan=stop&tilt=stop", "zoom=stop"];

/// Canon replies with "key:=value" lines ("key==value" while a value is changing).
fn parse(text: &str) -> BTreeMap<&str, &str> {
    text.lines().filter_map(|l| l.split_once(":=").or_else(|| l.split_once("=="))).collect()
}

/// Speeds run 10 to 10000 for pan and tilt (very fast at the top), 0 to 127 for zoom.
fn drive_query(pan: f64, tilt: f64) -> String {
    let axis = |name: &str, v: f64, positive: &str, negative: &str| {
        if v == 0.0 {
            return format!("{name}=stop");
        }
        format!("{name}={}&{name}.speed={}", if v > 0.0 { positive } else { negative }, ((10.0 + v * v * 3000.0) as u32).min(10000))
    };
    format!("{}&{}", axis("pan", pan, "right", "left"), axis("tilt", tilt, "up", "down"))
}

/// The same in the camera's own units, hundredths of a degree a second.
fn exact_query(pan: i32, tilt: i32) -> String {
    let axis = |name: &str, v: i32, positive: &str, negative: &str| match v {
        0 => format!("{name}=stop"),
        _ => format!("{name}={}&{name}.speed={}", if v > 0 { positive } else { negative }, v.abs().clamp(20, 10000)),
    };
    format!("{}&{}", axis("pan", pan, "right", "left"), axis("tilt", tilt, "up", "down"))
}

fn zoom_query(v: f64) -> String {
    if v == 0.0 {
        return STOP[1].into();
    }
    format!("zoom={}&zoom.speed={}", if v > 0.0 { "tele" } else { "wide" }, ((1.0 + v.abs() * 60.0) as u32).min(127))
}

/// One control request. `slot`: 0 pan and tilt, 1 zoom; a newer one for the same slot replaces it.
#[derive(Clone, Debug, PartialEq)]
struct Request {
    slot: Option<usize>,
    query: String,
    tries: u8,
}

impl Request {
    fn is_stop(&self) -> bool {
        STOP.contains(&self.query.as_str())
    }
}

/// What a request to the camera came back with; None when it was turned down or not answered.
enum Event {
    Opened(Option<String>),
    /// The session it was for.
    Claimed(String, Option<String>),
    Answered(String, Request, Option<String>),
    Info(Option<String>),
    Where(Option<String>),
}

struct Canon {
    host: String,
    port: u16,
    events: mpsc::Sender<Event>,
    status: LinkStatus,
    session: Option<String>,
    opening: bool,
    /// Read the camera's name and presets once control has been claimed.
    info_after_claim: bool,
    open_at: Option<Instant>,
    claim_at: Option<Instant>,
    keep_at: Instant,
    info_at: Option<Instant>,
    /// One control request at a time. Sent in parallel they could land out of order, so a stop overtaken by an
    /// older move left the camera drifting.
    sending: bool,
    queued: VecDeque<Request>,
    /// The last drive and the last zoom asked for.
    last: [String; 2],
    /// Told to move, and not yet told to stop.
    moving: [bool; 2],
    again: [Option<Instant>; 2],
    asking: Vec<oneshot::Sender<Option<Reading>>>,
    settling: Vec<oneshot::Sender<()>>,
}

impl Canon {
    fn new(camera: &Camera, events: mpsc::Sender<Event>, now: Instant) -> Canon {
        Canon {
            host: camera.host.clone(),
            port: camera.port,
            events,
            status: LinkStatus::default(),
            session: None,
            opening: false,
            info_after_claim: false,
            open_at: Some(now),
            claim_at: None,
            keep_at: now + KEEP_ALIVE,
            info_at: None,
            sending: false,
            queued: VecDeque::new(),
            last: [String::new(), String::new()],
            moving: [false; 2],
            again: [None; 2],
            asking: Vec::new(),
            settling: Vec::new(),
        }
    }

    /// Asks the camera for a page of its control interface; the answer comes back as an event.
    fn get(&self, page: String, wait: Duration, event: impl FnOnce(Option<String>) -> Event + Send + 'static) {
        let (host, port, events) = (self.host.clone(), self.port, self.events.clone());
        tokio::spawn(async move {
            let text = match http_get(&host, port, &format!("/-wvhttp-01-/{page}"), wait).await {
                // An error page isn't an answer, and neither is being sent somewhere else.
                Some((status, text)) if status == 200 || !((300..400).contains(&status) || text.contains("Error")) => Some(text),
                _ => None,
            };
            let _ = events.send(event(text)).await;
        });
    }

    fn open(&mut self) {
        if !self.opening {
            self.opening = true;
            self.open_at = None;
            self.get("open.cgi".into(), WAIT, Event::Opened);
        }
    }

    /// Asks for control and reads the answer.
    fn claim(&self, session: &str) {
        let s = session.to_string();
        self.get(format!("claim.cgi?s={session}"), WAIT, move |text| Event::Claimed(s, text));
    }

    fn info(&mut self, now: Instant) {
        self.info_at = Some(now);
        self.get("info.cgi".into(), WAIT, Event::Info);
    }

    /// The session is gone. A camera that was moving is told to stop as soon as there is a new one.
    fn lost(&mut self) {
        self.session = None;
        self.status.online = false;
        self.status.control = false;
        self.stop_what_moves();
    }

    fn stop_what_moves(&mut self) {
        for i in 0..2 {
            if self.moving[i] && !self.queued.iter().any(|q| q.slot == Some(i)) {
                self.last[i] = STOP[i].into();
                self.queued.push_back(Request { slot: Some(i), query: STOP[i].into(), tries: 0 });
            }
        }
    }

    fn event(&mut self, e: Event, now: Instant) {
        match e {
            Event::Opened(text) => {
                self.opening = false;
                let session = text.as_deref().and_then(|t| parse(t).get("s").map(|s| s.to_string()));
                match session.filter(|s| !s.is_empty() && s.len() <= 128 && s.bytes().all(|b| b.is_ascii_graphic() && !b"&?#".contains(&b))) {
                    Some(s) => {
                        self.claim(&s);
                        self.session = Some(s);
                        self.info_after_claim = true;
                    }
                    None => {
                        self.status.online = false;
                        self.open_at = Some(now + REOPEN);
                    }
                }
            }
            Event::Claimed(s, text) if self.session.as_ref() == Some(&s) => {
                let Some(text) = text else {
                    self.lost();
                    self.open();
                    return;
                };
                self.status.online = true;
                self.status.control = parse(&text).get("s.control").is_some_and(|c| c.starts_with("enabled"));
                if self.status.control {
                    // Anything kept while control was away (a stop).
                    self.pump();
                } else if self.claim_at.is_none() {
                    self.claim_at = Some(now + RECLAIM);
                }
                if std::mem::take(&mut self.info_after_claim) {
                    self.info(now);
                }
            }
            Event::Claimed(..) => {}
            Event::Answered(s, request, text) => {
                self.sending = false;
                if text.is_some() {
                    if let Some(i) = request.slot.filter(|_| request.is_stop()) {
                        self.moving[i] = false;
                    }
                    self.pump();
                    return;
                }
                // The camera turned the request down, didn't answer, or control was taken. Drop the moves that were
                // waiting, but never a stop: keep any that is queued, and try a failed stop again (a few times) unless
                // something newer for the same control has replaced it. Then ask for control again; that opens a new
                // session if this one is gone, and sends what's kept.
                self.queued.retain(Request::is_stop);
                if request.is_stop() && request.tries < STOP_TRIES && !self.queued.iter().any(|q| q.slot == request.slot) {
                    self.queued.push_front(Request { tries: request.tries + 1, ..request });
                }
                self.status.control = false;
                self.claim(&s);
            }
            Event::Info(Some(text)) => self.read_info(&parse(&text)),
            Event::Info(None) => {}
            Event::Where(text) => {
                let position = text.as_deref().map(parse).and_then(|kv| {
                    let n = |k: &str| kv.get(k)?.trim().parse::<i32>().ok();
                    Some(Position { pan: n("c.1.pan")?, tilt: n("c.1.tilt")?, zoom: n("c.1.zoom")? })
                });
                let reading = position.map(|p| Reading {
                    position: p,
                    pan_degrees: f64::from(p.pan) / 100.0,
                    tilt_degrees: f64::from(p.tilt) / 100.0,
                    view_degrees: f64::from(p.zoom) / 100.0,
                });
                for done in self.asking.drain(..) {
                    let _ = done.send(reading);
                }
            }
        }
    }

    fn read_info(&mut self, kv: &BTreeMap<&str, &str>) {
        if let Some(model) = kv.get("s.hardware") {
            self.status.model = model.chars().take(60).collect();
        }
        self.status.presets.clear();
        self.status.exposure_presets.clear();
        for (k, name) in kv {
            let Some(n) = k.strip_prefix("p.").and_then(|k| k.strip_suffix(".name.utf8")).and_then(|n| n.parse::<u16>().ok()) else { continue };
            let is = |part: &str| kv.get(format!("p.{n}.{part}").as_str()) == Some(&"disabled");
            if name.is_empty() || !(1..=MAX_PRESET).contains(&n) || is("content") {
                continue;
            }
            self.status.presets.insert(n, name.chars().take(60).collect());
            // Presets like "Exposure" hold the picture's exposure but no position.
            if is("content.ptz") {
                self.status.exposure_presets.insert(n);
            }
        }
    }

    fn order(&mut self, o: Order, now: Instant) {
        match o {
            Order::Drive(pan, tilt) => self.steer(0, drive_query(pan, tilt), now),
            Order::DriveExact(pan, tilt) => self.steer(0, exact_query(pan, tilt), now),
            Order::Zoom(v) => self.steer(1, zoom_query(v), now),
            Order::GoTo(p) => {
                self.elsewhere();
                self.control(Some(0), format!("pan={}&tilt={}&zoom={}", p.pan, p.tilt, p.zoom));
            }
            Order::Home => {
                self.elsewhere();
                self.control(None, "pan=0&tilt=0".into());
            }
            Order::Recall(n) => {
                self.elsewhere();
                self.control(None, format!("p={n}"));
            }
            Order::FocusOnce => self.control(None, "focus.action=one_shot".into()),
            Order::AutoFocus(on) => self.control(None, format!("focus={}", if on { "auto" } else { "manual" })),
            // Needs the camera's admin login (`CameraKind::stores_presets`).
            Order::Store(_) => {}
            Order::Read(done) if self.asking.len() >= MAX_ASKING => drop(done.send(None)),
            Order::Read(done) => {
                self.asking.push(done);
                if self.asking.len() == 1 {
                    // Only pan, tilt and zoom: about 1 KB instead of the whole 30 KB page.
                    self.get("info.cgi?item=c.1.pan,c.1.tilt,c.1.zoom".into(), READ_WAIT, Event::Where);
                }
            }
            Order::Settled(done) => self.settling.push(done),
        }
    }

    /// The camera is being sent somewhere: a stop still waiting to be repeated must not cut that short.
    fn elsewhere(&mut self) {
        self.last = [String::new(), String::new()];
        self.moving = [false; 2];
        self.again = [None; 2];
    }

    fn steer(&mut self, slot: usize, query: String, now: Instant) {
        // Sends a stop once more shortly after, so a camera never keeps moving because one went missing.
        self.again[slot] = (query == STOP[slot]).then(|| now + STOP_AGAIN);
        self.last[slot] = query.clone();
        self.control(Some(slot), query);
    }

    fn control(&mut self, slot: Option<usize>, query: String) {
        if slot.is_some() {
            self.queued.retain(|q| q.slot != slot);
        } else if self.queued.len() >= MAX_QUEUED {
            return;
        }
        self.queued.push_back(Request { slot, query, tries: 0 });
        self.pump();
    }

    fn pump(&mut self) {
        if self.sending || self.queued.is_empty() {
            return;
        }
        // No session: moves that were waiting are dropped, but a stop is kept and sent as soon as the camera is
        // back, so it can't be left moving.
        let Some(s) = self.session.clone() else {
            self.queued.retain(Request::is_stop);
            self.open();
            return;
        };
        let Some(next) = self.queued.pop_front() else { return };
        self.sending = true;
        if let Some(i) = next.slot {
            // A saved position is a move that ends by itself; it isn't in `last`.
            self.moving[i] |= !next.is_stop() && next.query == self.last[i];
        }
        self.get(format!("control.cgi?s={s}&{}", next.query), WAIT, move |text| Event::Answered(s, next, text));
    }

    fn tick(&mut self, now: Instant) {
        let due = |at: &mut Option<Instant>| at.is_some_and(|t| t <= now) && at.take().is_some();
        for i in 0..2 {
            if due(&mut self.again[i]) && self.last[i] == STOP[i] {
                self.control(Some(i), STOP[i].into());
            }
        }
        if due(&mut self.open_at) {
            self.open();
        }
        if due(&mut self.claim_at) && !self.status.control {
            if let Some(s) = self.session.clone() {
                self.claim(&s);
            }
        }
        if self.keep_at <= now {
            self.keep_at = now + KEEP_ALIVE;
            match self.session.clone() {
                Some(s) => {
                    // A stop the camera turned down every time is tried again for as long as it may be moving.
                    if !self.sending && (0..2).all(|i| !self.moving[i] || self.last[i] == STOP[i]) {
                        self.stop_what_moves();
                    }
                    self.claim(&s);
                    if self.info_at.is_none_or(|at| now.duration_since(at) > PRESETS_EVERY) {
                        self.info(now);
                    }
                }
                None => self.open(),
            }
        }
    }

    fn next_tick(&self) -> Instant {
        [self.open_at, self.claim_at, self.again[0], self.again[1]].into_iter().flatten().fold(self.keep_at, Instant::min)
    }

    fn settle(&mut self) {
        if !self.sending && !self.queued.iter().any(Request::is_stop) {
            for done in self.settling.drain(..) {
                let _ = done.send(());
            }
        }
    }
}

/// Runs until the mailbox is closed, then hands the camera's session back.
pub(crate) async fn run(camera: Camera, mail: std::sync::Arc<Mailbox>, tell: Tell) {
    let (tx, mut events) = mpsc::channel(8);
    let mut c = Canon::new(&camera, tx, Instant::now());
    let mut told = LinkStatus::default();
    while !mail.closed() {
        while let Some(o) = mail.take() {
            c.order(o, Instant::now());
        }
        c.tick(Instant::now());
        c.settle();
        if c.status != told {
            told = c.status.clone();
            tell(&told);
        }
        tokio::select! {
            Some(e) = events.recv() => c.event(e, Instant::now()),
            () = mail.arrived.notified() => {}
            () = tokio::time::sleep_until(c.next_tick().into()) => {}
        }
    }
    if let Some(s) = c.session {
        http_get(&c.host, c.port, &format!("/-wvhttp-01-/close.cgi?s={s}"), WAIT).await;
    }
}
