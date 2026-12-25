//! VISCA cameras: over IP (UDP 52381: Sony, BirdDog, newer PTZOptics, Panasonic in VISCA mode) and over TCP
//! (5678: PTZOptics and most budget cameras).
//!
//! Ported from Churchfront Video's `PTZ.swift` (Copyright 2026 Churchfront LLC, Apache License 2.0) and changed:
//! rewritten in Rust, exposure left out, and four things added so that a camera isn't left moving: a stop sent over UDP is
//! repeated until the camera acknowledges it, a zoom stop the camera had no room for is sent again as a pan and
//! tilt stop is, a camera that was moving when the connection dropped is stopped when it is back, and a UDP
//! camera that goes quiet is noticed.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpStream, UdpSocket};
use tokio::sync::oneshot;

use crate::config::{Camera, CameraKind};
use crate::net::resolve;
use crate::ptz::{LinkStatus, Mailbox, Order, Position, Reading, Tell};

const REDIAL: Duration = Duration::from_secs(3);
/// Redial sooner when the camera was moving: it has to be told to stop.
const REDIAL_MOVING: Duration = Duration::from_millis(500);
/// An acknowledgement comes within a tenth of a second; after one second it never will.
const ACK_WAIT: Duration = Duration::from_secs(1);
const STOP_AGAIN: Duration = Duration::from_millis(300);
const STOP_TRIES: u8 = 3;
/// After "no room for that command", the pause before it is sent again.
const BUSY_PAUSE: Duration = Duration::from_millis(30);
const POSITION_WAIT: Duration = Duration::from_millis(500);
/// Answers come within a tenth of a second at rest and about 0.4 s while a PTZOptics moves. An inquiry
/// unanswered after this never will be.
const INQUIRY_WAIT: Duration = Duration::from_millis(1500);
/// A UDP camera this quiet is asked if it is there, and then is gone if it stays quiet.
const QUIET: Duration = Duration::from_secs(5);
const GONE: Duration = Duration::from_secs(8);
const MAX_ASKING: usize = 32;

const POWER: [u8; 5] = [0x81, 0x09, 0x04, 0x00, 0xFF];
const PAN_TILT: [u8; 5] = [0x81, 0x09, 0x06, 0x12, 0xFF];
const ZOOM: [u8; 5] = [0x81, 0x09, 0x04, 0x47, 0xFF];

/// How one make of VISCA camera counts. VISCA fixes the commands but not the units.
struct Units {
    counts_per_degree: f64,
    /// Zoom position when zoomed all the way in.
    zoom_max: f64,
    /// Horizontal angle of view zoomed all the way out, in degrees, and the lens's zoom ratio.
    wide: f64,
    ratio: f64,
}

/// PTZOptics, and the other cameras built on the same firmware: 0x0990 counts is 170 degrees, zoom runs 0 to
/// 0x4000. The angle of view is an estimate for a 20x lens, assuming it narrows evenly along the zoom range.
const PTZ_OPTICS: Units = Units { counts_per_degree: 14.4, zoom_max: 16384.0, wide: 58.0, ratio: 20.0 };

impl Units {
    fn reading(&self, p: Position) -> Reading {
        let round = |v: f64| (v * 100.0).round() / 100.0;
        Reading {
            position: p,
            pan_degrees: round(f64::from(p.pan) / self.counts_per_degree),
            tilt_degrees: round(f64::from(p.tilt) / self.counts_per_degree),
            view_degrees: round(self.wide * (1.0 / self.ratio).powf((f64::from(p.zoom) / self.zoom_max).clamp(0.0, 1.0))),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Slot {
    Drive = 0,
    Zoom = 1,
    Other = 2,
}

/// A command to send, or sent and not yet acknowledged.
#[derive(Clone, Debug)]
struct Sent {
    slot: Slot,
    bytes: Vec<u8>,
    at: Instant,
    tries: u8,
}

impl Sent {
    fn is_stop(&self) -> bool {
        match self.slot {
            Slot::Drive => self.bytes[6..8] == [0x03, 0x03],
            Slot::Zoom => self.bytes[4] == 0,
            Slot::Other => false,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Inquiry {
    PanTilt,
    Zoom,
}

impl Inquiry {
    /// The length of its answer.
    fn length(self) -> usize {
        match self {
            Inquiry::PanTilt => 11,
            Inquiry::Zoom => 7,
        }
    }
}

enum Out {
    Command(Sent),
    Inquiry([u8; 5]),
    /// Resets the camera's count of our messages (VISCA over IP).
    Reset,
}

/// The conversation with a camera, without the socket.
struct Visca {
    udp: bool,
    first_preset: u8,
    online: bool,
    seq: u32,
    rx: Vec<u8>,
    out: VecDeque<Out>,
    /// Commands written and not yet acknowledged, oldest first. The camera acknowledges a connection's commands
    /// in the order sent (y0 4z FF, z its socket), then completes each (y0 5z FF) or reports an error (y0 6z ee FF).
    unacked: VecDeque<Sent>,
    /// The last drive and the last zoom sent; None once something else (a shot) took over.
    last: [Option<Vec<u8>>; 2],
    /// Panning or tilting, and zooming, as far as the camera has been told.
    moving: [bool; 2],
    /// Was moving when the connection was lost: stop it as soon as it is back.
    owed: [bool; 2],
    /// When to send the last drive or zoom again, after the camera had no room for it.
    again: [Option<Instant>; 2],
    pending: VecDeque<(Inquiry, Instant)>,
    asking: Vec<oneshot::Sender<Option<Reading>>>,
    asked: Instant,
    pan_tilt: Option<(i32, i32)>,
    zoom: Option<i32>,
    settling: Vec<oneshot::Sender<()>>,
    /// When the connection was opened, and when the camera last said anything.
    opened: Instant,
    heard: Instant,
    probed: bool,
}

fn drive_bytes(pan: f64, tilt: f64) -> Vec<u8> {
    let speed = |v: f64, top: u8| if v == 0.0 { 1 } else { ((v * v * f64::from(top)).round() as u8).clamp(1, top) };
    let way = |v: f64, positive: u8, negative: u8| if v == 0.0 { 0x03 } else if v > 0.0 { positive } else { negative };
    vec![0x81, 0x01, 0x06, 0x01, speed(pan, 0x18), speed(tilt, 0x14), way(pan, 0x02, 0x01), way(tilt, 0x01, 0x02), 0xFF]
}

/// The speed, -1 to 1, that turns a camera about this many hundredths of a degree a second.
fn from_exact(v: i32) -> f64 {
    f64::from(v.signum()) * ((f64::from(v.abs()) / 10000.0).sqrt() * 1.8).min(1.0)
}

fn zoom_bytes(v: f64) -> Vec<u8> {
    let p = ((v.abs() * 7.0).round() as u8).min(7);
    let byte = if v == 0.0 { 0x00 } else { (if v > 0.0 { 0x20 } else { 0x30 }) | p };
    vec![0x81, 0x01, 0x04, 0x07, byte, 0xFF]
}

fn nibbles(v: i32) -> [u8; 4] {
    [12, 8, 4, 0].map(|s| ((v >> s) & 0x0F) as u8)
}

impl Visca {
    fn new(camera: &Camera) -> Visca {
        let now = Instant::now();
        Visca {
            udp: camera.kind == CameraKind::ViscaUdp,
            first_preset: camera.first_preset,
            online: false,
            seq: 0,
            rx: Vec::new(),
            out: VecDeque::new(),
            unacked: VecDeque::new(),
            last: [None, None],
            moving: [false; 2],
            owed: [false; 2],
            again: [None; 2],
            pending: VecDeque::new(),
            asking: Vec::new(),
            asked: now,
            pan_tilt: None,
            zoom: None,
            settling: Vec::new(),
            opened: now,
            heard: now,
            probed: false,
        }
    }

    fn status(&self) -> LinkStatus {
        LinkStatus { online: self.online, control: self.online, ..LinkStatus::default() }
    }

    fn opened(&mut self, now: Instant) {
        self.rx.clear();
        self.opened = now;
        if self.udp {
            // Reset the camera's sequence number, then ask for power so we know it answers.
            // Ahead of anything asked meanwhile.
            self.seq = 0;
            self.out.push_front(Out::Inquiry(POWER));
            self.out.push_front(Out::Reset);
        } else {
            self.back(now);
        }
    }

    /// The camera is there. One that was moving when it was lost is stopped first.
    fn back(&mut self, now: Instant) {
        self.online = true;
        if std::mem::take(&mut self.owed[0]) {
            self.command(Slot::Drive, drive_bytes(0.0, 0.0), now);
        }
        if std::mem::take(&mut self.owed[1]) {
            self.command(Slot::Zoom, zoom_bytes(0.0), now);
        }
    }

    fn lost(&mut self) {
        self.online = false;
        for i in 0..2 {
            self.owed[i] |= std::mem::take(&mut self.moving[i]);
            self.again[i] = None;
        }
        self.out.clear();
        self.unacked.clear();
        self.pending.clear();
        self.answer(None);
    }

    fn order(&mut self, o: Order, now: Instant) {
        match o {
            Order::Drive(pan, tilt) => self.command(Slot::Drive, drive_bytes(pan, tilt), now),
            Order::DriveExact(pan, tilt) => self.command(Slot::Drive, drive_bytes(from_exact(pan), from_exact(tilt)), now),
            Order::Zoom(v) => self.command(Slot::Zoom, zoom_bytes(v), now),
            Order::AutoFocus(on) => self.command(Slot::Other, vec![0x81, 0x01, 0x04, 0x38, if on { 0x02 } else { 0x03 }, 0xFF], now),
            Order::FocusOnce => self.command(Slot::Other, vec![0x81, 0x01, 0x04, 0x18, 0x01, 0xFF], now),
            Order::Store(n) => self.command(Slot::Other, vec![0x81, 0x01, 0x04, 0x3F, 0x01, self.preset(n), 0xFF], now),
            Order::Recall(n) => {
                self.elsewhere();
                self.command(Slot::Other, vec![0x81, 0x01, 0x04, 0x3F, 0x02, self.preset(n), 0xFF], now);
            }
            Order::Home => {
                self.elsewhere();
                self.command(Slot::Other, vec![0x81, 0x01, 0x06, 0x04, 0xFF], now);
            }
            // Pan and tilt together at a brisk speed, and zoom.
            Order::GoTo(p) => {
                self.elsewhere();
                self.command(Slot::Other, [&[0x81, 0x01, 0x06, 0x02, 0x14, 0x12][..], &nibbles(p.pan), &nibbles(p.tilt), &[0xFF]].concat(), now);
                self.command(Slot::Other, [&[0x81, 0x01, 0x04, 0x47][..], &nibbles(p.zoom.max(0)), &[0xFF]].concat(), now);
            }
            Order::Read(done) => self.read(done, now),
            Order::Settled(done) => self.settling.push(done),
        }
    }

    /// The same orders while there is no connection: nothing is kept but what will be asked again.
    fn order_offline(&mut self, o: Order) {
        match o {
            Order::Read(done) => drop(done.send(None)),
            Order::Settled(done) => self.settling.push(done),
            _ => {}
        }
    }

    fn preset(&self, n: u16) -> u8 {
        n.saturating_sub(1).saturating_add(u16::from(self.first_preset)).min(255) as u8
    }

    /// The camera is being sent somewhere: a stop still waiting to be repeated must not cut that short.
    fn elsewhere(&mut self) {
        self.last = [None, None];
        self.moving = [false; 2];
        self.again = [None; 2];
    }

    fn command(&mut self, slot: Slot, bytes: Vec<u8>, now: Instant) {
        let sent = Sent { slot, bytes, at: now, tries: 0 };
        if slot != Slot::Other {
            let i = slot as usize;
            self.again[i] = None;
            self.moving[i] |= !sent.is_stop();
            self.last[i] = Some(sent.bytes.clone());
        }
        self.out.push_back(Out::Command(sent));
    }

    /// The bytes as they go on the wire. VISCA over IP puts an 8-byte header in front of each message.
    fn frame(&mut self, o: &Out) -> Vec<u8> {
        let (visca, kind) = match o {
            Out::Reset => return vec![0x02, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0x01],
            Out::Command(s) => (&s.bytes[..], 0x00),
            Out::Inquiry(b) => (&b[..], 0x10),
        };
        if !self.udp {
            return visca.to_vec();
        }
        self.seq = self.seq.wrapping_add(1);
        [&[0x01, kind][..], &(visca.len() as u16).to_be_bytes(), &self.seq.to_be_bytes(), visca].concat()
    }

    fn written(&mut self, o: Out, now: Instant) {
        let Out::Command(mut s) = o else { return };
        s.at = now;
        // TCP delivers what it takes, or the connection fails. UDP has to hear back.
        if s.is_stop() && !self.udp {
            self.moving[s.slot as usize] = false;
        }
        self.unacked.push_back(s);
    }

    fn read(&mut self, done: oneshot::Sender<Option<Reading>>, now: Instant) {
        if self.asking.len() >= MAX_ASKING {
            let _ = done.send(None);
            return;
        }
        self.asking.push(done);
        // Already asking: this one gets the same answer.
        if self.asking.len() > 1 {
            return;
        }
        (self.pan_tilt, self.zoom, self.asked) = (None, None, now);
        for (kind, bytes) in [(Inquiry::PanTilt, PAN_TILT), (Inquiry::Zoom, ZOOM)] {
            // An inquiry that never was answered is dropped, so it doesn't put later answers against the wrong question.
            self.pending.retain(|(_, at)| now.duration_since(*at) <= INQUIRY_WAIT);
            self.pending.push_back((kind, now));
            self.out.push_back(Out::Inquiry(bytes));
        }
    }

    fn answer(&mut self, r: Option<Reading>) {
        for done in self.asking.drain(..) {
            let _ = done.send(r);
        }
    }

    fn heard(&mut self, data: &[u8], now: Instant) {
        self.heard = now;
        self.probed = false;
        if !self.online {
            self.back(now);
        }
        // Over IP, 0x01 is a VISCA reply and 0x02 an answer about the sequence number.
        let visca = match (self.udp, data) {
            (false, _) => data,
            (true, [0x01, _, _, _, _, _, _, _, visca @ ..]) => visca,
            _ => return,
        };
        self.rx.extend_from_slice(visca);
        while let Some(end) = self.rx.iter().position(|b| *b == 0xFF) {
            let m: Vec<u8> = self.rx.drain(..=end).collect();
            if m.len() >= 3 {
                self.reply(&m, now);
            }
        }
        if self.rx.len() > 256 {
            self.rx.clear();
        }
    }

    /// A reply says what it is in its second byte (the first is the camera): 4z acknowledges the oldest
    /// unacknowledged command and gives it socket z; 5z with z a socket completes that command; 50 answers an
    /// inquiry; 6z ee reports error ee, on socket z, or with z 0 for an inquiry or a command that got no socket
    /// (03: both the camera's command sockets were busy, as when another controller drives it too). Each reply is
    /// matched by its kind, never just by order, and nothing waits on a reply that may not come.
    fn reply(&mut self, m: &[u8], now: Instant) {
        let (kind, socket) = (m[1] & 0xF0, m[1] & 0x0F);
        match kind {
            0x40 => {
                self.expire(now);
                if let Some(c) = self.unacked.pop_front().filter(Sent::is_stop) {
                    self.moving[c.slot as usize] = false;
                }
            }
            // A command completed, or failed after it was acknowledged.
            0x50 | 0x60 if socket != 0 => {}
            0x60 => {
                let code = if m.len() > 3 { m[2] } else { 0 };
                if code == 0x03 || (code == 0x02 && self.unacked_is_older()) {
                    // A command the camera had no room for. Send the latest drive again, so a stop is never lost.
                    if let Some(c) = self.unacked.pop_front() {
                        if c.slot == Slot::Drive || c.is_stop() {
                            self.again[c.slot as usize] = Some(now + BUSY_PAUSE);
                        }
                    }
                } else {
                    // An inquiry refused.
                    self.pending.pop_front();
                }
            }
            0x50 => {
                // The camera answers its lens questions in the order asked, but pan and tilt are a separate part of
                // it and can answer before or after them. So an answer goes to the oldest inquiry it has the right
                // shape for.
                let Some(at) = self.pending.iter().position(|(k, _)| k.length() == m.len()) else { return };
                let Some((what, _)) = self.pending.remove(at) else { return };
                let word = |at: usize| i32::from(m[at..at + 4].iter().fold(0u16, |v, b| (v << 4) | u16::from(b & 0x0F)) as i16);
                match what {
                    Inquiry::PanTilt => self.pan_tilt = Some((word(2), word(6))),
                    Inquiry::Zoom => self.zoom = Some(word(2)),
                }
                if let (Some((pan, tilt)), Some(zoom)) = (self.pan_tilt, self.zoom) {
                    self.answer(Some(PTZ_OPTICS.reading(Position { pan, tilt, zoom })));
                }
            }
            _ => {}
        }
    }

    fn unacked_is_older(&self) -> bool {
        match (self.unacked.front(), self.pending.front()) {
            (Some(c), Some((_, at))) => c.at < *at,
            (c, None) => c.is_some(),
            _ => false,
        }
    }

    /// Commands with no acknowledgement never get one (the reply was lost, or another controller's traffic
    /// confused the camera): forget them, so later replies match.
    fn expire(&mut self, now: Instant) {
        while self.unacked.front().is_some_and(|c| now.duration_since(c.at) > ACK_WAIT) {
            self.unacked.pop_front();
        }
    }

    /// A stop sent over UDP that hasn't been acknowledged, while it is still the last thing asked.
    fn unheard_stop(&self) -> Option<usize> {
        self.unacked.iter().position(|c| self.udp && c.is_stop() && self.last[c.slot as usize].as_ref() == Some(&c.bytes))
    }

    /// True when the camera has gone and has to be dialled again.
    fn tick(&mut self, now: Instant) -> bool {
        for i in 0..2 {
            if self.again[i].is_some_and(|at| at <= now) {
                self.again[i] = None;
                if let Some(bytes) = self.last[i].clone() {
                    self.command([Slot::Drive, Slot::Zoom][i], bytes, now);
                }
            }
        }
        if let Some(at) = self.unheard_stop().filter(|at| now.duration_since(self.unacked[*at].at) >= STOP_AGAIN) {
            if let Some(mut c) = self.unacked.remove(at) {
                if c.tries < STOP_TRIES {
                    c.tries += 1;
                    self.out.push_back(Out::Command(c));
                } else if self.online {
                    self.lost();
                    return true;
                } else {
                    // A camera that has never answered at all: it was told four times, which is all that can be done.
                    self.moving[c.slot as usize] = false;
                }
            }
        }
        self.expire(now);
        if !self.asking.is_empty() && now.duration_since(self.asked) >= POSITION_WAIT {
            self.answer(None);
        }
        if self.udp {
            if !self.online {
                return now.duration_since(self.opened) >= REDIAL;
            }
            if now.duration_since(self.heard) >= GONE {
                self.lost();
                return true;
            }
            if !self.probed && now.duration_since(self.heard) >= QUIET {
                self.probed = true;
                self.out.push_back(Out::Inquiry(POWER));
            }
        }
        false
    }

    fn next_tick(&self) -> Option<Instant> {
        let quiet = if !self.udp {
            None
        } else if !self.online {
            Some(self.opened + REDIAL)
        } else {
            Some(self.heard + if self.probed { GONE } else { QUIET })
        };
        let asking = (!self.asking.is_empty()).then(|| self.asked + POSITION_WAIT);
        let stop = self.unheard_stop().map(|at| self.unacked[at].at + STOP_AGAIN);
        [quiet, asking, stop, self.again[0], self.again[1]].into_iter().flatten().min()
    }

    fn settle(&mut self) {
        let waiting = self.owed.contains(&true) || self.again.iter().any(Option::is_some) || self.unheard_stop().is_some();
        if !waiting {
            for done in self.settling.drain(..) {
                let _ = done.send(());
            }
        }
    }
}

enum Conn {
    Udp(UdpSocket),
    Tcp(TcpStream),
}

impl Conn {
    async fn dial(camera: &Camera) -> Result<Conn, String> {
        let to = resolve(&camera.host, camera.port).await?;
        let open = async {
            if camera.kind == CameraKind::ViscaUdp {
                let s = UdpSocket::bind(if to.is_ipv6() { "[::]:0" } else { "0.0.0.0:0" }).await?;
                s.connect(to).await?;
                return Ok(Conn::Udp(s));
            }
            let s = tokio::time::timeout(Duration::from_secs(5), TcpStream::connect(to)).await.map_err(|_| std::io::ErrorKind::TimedOut)??;
            // Each command goes out the moment it's written. With Nagle's delay on, a drive written while an
            // inquiry's bytes were still unacknowledged waited for that, which a moving PTZOptics can hold until it
            // answers the inquiry (about 0.4 s).
            s.set_nodelay(true)?;
            // Notices a camera that lost power or was unplugged, which never closes the connection.
            let alive = socket2::TcpKeepalive::new().with_time(Duration::from_secs(5)).with_interval(Duration::from_secs(2)).with_retries(3);
            socket2::SockRef::from(&s).set_tcp_keepalive(&alive)?;
            Ok(Conn::Tcp(s))
        };
        open.await.map_err(|e: std::io::Error| e.to_string())
    }

    /// False when the connection is gone. UDP has none to lose: a packet the network refuses is a lost packet.
    async fn write(&mut self, bytes: &[u8]) -> bool {
        match self {
            Conn::Udp(s) => {
                let _ = s.send(bytes).await;
                true
            }
            Conn::Tcp(s) => matches!(tokio::time::timeout(Duration::from_secs(2), s.write_all(bytes)).await, Ok(Ok(()))),
        }
    }

    /// None when the connection is gone.
    async fn read(&mut self, buf: &mut [u8]) -> Option<usize> {
        match self {
            Conn::Udp(s) => match s.recv(buf).await {
                Ok(n) => Some(n),
                Err(_) => {
                    // Nothing listening there: the same error at once, over and over.
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    Some(0)
                }
            },
            Conn::Tcp(s) => s.read(buf).await.ok().filter(|n| *n > 0),
        }
    }
}

/// Runs until the mailbox is closed.
pub(crate) async fn run(camera: Camera, mail: std::sync::Arc<Mailbox>, tell: Tell) {
    let mut v = Visca::new(&camera);
    let mut told = LinkStatus::default();
    let mut report = |v: &Visca| {
        let now = v.status();
        if now != told {
            tell(&now);
            told = now;
        }
    };
    while !mail.closed() {
        let dialled = Conn::dial(&camera).await;
        let reached = dialled.is_ok();
        if let Ok(conn) = dialled {
            if !v.udp {
                // What was asked while there was no connection is out of date.
                while let Some(o) = mail.take() {
                    v.order_offline(o);
                }
            }
            talk(&mut v, conn, &mail, &mut report).await;
        }
        report(&v);
        // A UDP camera that went quiet is asked again at once: there is no connection to wait for.
        if v.udp && reached {
            continue;
        }
        let until = tokio::time::Instant::now() + if v.owed.contains(&true) { REDIAL_MOVING } else { REDIAL };
        while !mail.closed() {
            while let Some(o) = mail.take() {
                v.order_offline(o);
            }
            v.settle();
            tokio::select! {
                () = tokio::time::sleep_until(until) => break,
                () = mail.arrived.notified() => {}
            }
        }
    }
}

/// Until the connection or the camera is gone, or the mailbox is closed.
async fn talk(v: &mut Visca, mut conn: Conn, mail: &Mailbox, report: &mut impl FnMut(&Visca)) {
    v.opened(Instant::now());
    let mut buf = [0u8; 4096];
    loop {
        if mail.closed() {
            return;
        }
        while let Some(o) = mail.take() {
            v.order(o, Instant::now());
        }
        if v.tick(Instant::now()) {
            return;
        }
        while let Some(o) = v.out.pop_front() {
            let bytes = v.frame(&o);
            if !conn.write(&bytes).await {
                v.lost();
                return;
            }
            v.written(o, Instant::now());
        }
        report(v);
        v.settle();
        let next = v.next_tick();
        tokio::select! {
            got = conn.read(&mut buf) => match got {
                Some(0) => {}
                Some(n) => v.heard(&buf[..n], Instant::now()),
                None => {
                    v.lost();
                    return;
                }
            },
            () = mail.arrived.notified() => {}
            () = async { match next { Some(at) => tokio::time::sleep_until(at.into()).await, None => std::future::pending().await } } => {}
        }
    }
}
