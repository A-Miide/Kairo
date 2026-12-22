//! Blackmagic ATEM control over the network (UDP 9910), with no Blackmagic software installed. The switcher
//! sends its whole state when we connect and every change after, so the state here always matches the panel.
//!
//! Ported from Churchfront Video's `ATEM.swift` (Copyright 2026 Churchfront LLC, Apache License 2.0) and
//! changed: rewritten in Rust with the protocol (`Session`) apart from the socket, waiting packets bounded,
//! the switcher's names length-limited, and the 20 ms clock running only while a command waits for its answer.

use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::net::UdpSocket;
use tokio::sync::mpsc;

use crate::net::resolve;

pub const PORT: u16 = 9910;
/// The first packet of a session; every ATEM answers it.
pub(crate) const HELLO: [u8; 20] = [0x10, 0x14, 0x53, 0xAB, 0, 0, 0, 0, 0, 0x3A, 0, 0, 0x01, 0, 0, 0, 0, 0, 0, 0];

const ACK_REQUEST: u8 = 0x01;
const NEW_SESSION: u8 = 0x02;
const RETRANSMIT: u8 = 0x04;
const RETRANSMIT_REQUEST: u8 = 0x08;
const ACK_REPLY: u8 = 0x10;

/// Nothing heard for this long: the switcher is gone. It speaks about twice a second.
const SILENCE: Duration = Duration::from_secs(3);
const RESEND_AFTER: Duration = Duration::from_millis(60);
const RESENDS: u8 = 10;
/// Commands sent and not yet acknowledged. A switcher that answers never has more than a few.
const MAX_IN_FLIGHT: usize = 128;
const MAX_WAITING: usize = 64;
const MAX_TEXT: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Input {
    pub long: String,
    pub short: String,
}

/// Sources a program or preview bus can take: black, cameras and other inputs, bars, colours, media players
/// and SuperSource.
pub fn is_bus_source(id: u16) -> bool {
    matches!(id, 0..=1000 | 2001 | 2002 | 6000..=6099) || ((3000..4000).contains(&id) && id % 10 == 0)
}

/// Aux outputs can also take clean feeds and M/E program and preview.
pub fn is_aux_source(id: u16) -> bool {
    is_bus_source(id) || matches!(id, 7000..=7099 | 10000..=10999)
}

/// The switcher's state, by M/E (from 0) where there is one of a thing on each.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct State {
    pub product: String,
    pub version: String,
    pub inputs: BTreeMap<u16, Input>,
    pub program: BTreeMap<u8, u16>,
    pub preview: BTreeMap<u8, u16>,
    /// The transition handle, 0 to 1, while a transition is under way.
    pub position: BTreeMap<u8, f64>,
    pub in_transition: BTreeMap<u8, bool>,
    /// Style of the next transition: 0 mix, 1 dip, 2 wipe, 3 DVE, 4 sting.
    pub style: BTreeMap<u8, u8>,
    /// The next transition: bit 0 background, bit 1 key 1, bit 2 key 2 and so on.
    pub next_selection: BTreeMap<u8, u8>,
    pub mix_rate: BTreeMap<u8, u8>,
    /// Upstream keys, by M/E then keyer: on air, and the fill and key (cut) inputs.
    pub key_on_air: BTreeMap<(u8, u8), bool>,
    pub key_fill: BTreeMap<(u8, u8), u16>,
    pub key_cut: BTreeMap<(u8, u8), u16>,
    pub dsk_fill: BTreeMap<u8, u16>,
    pub dsk_cut: BTreeMap<u8, u16>,
    pub dsk_on_air: BTreeMap<u8, bool>,
    pub dsk_in_transition: BTreeMap<u8, bool>,
    pub dsk_tie: BTreeMap<u8, bool>,
    pub ftb_black: BTreeMap<u8, bool>,
    pub ftb_in_transition: BTreeMap<u8, bool>,
    pub aux: BTreeMap<u8, u16>,
    /// Recorded macros by index, from 0.
    pub macros: BTreeMap<u16, String>,
    pub macro_running: Option<u16>,
    pub stream_status: u16,
    pub record_status: u16,
    /// Only switchers with a built-in encoder or recorder report these.
    pub has_streaming: bool,
    pub has_recording: bool,
    /// Tally by source: bit 0 program, bit 1 preview (keys and DSKs included).
    pub tally: BTreeMap<u16, u8>,
    /// Which end of the T-bar is at rest, per M/E. Flips when a transition finishes, as on a hardware panel.
    pub bar_at_top: BTreeMap<u8, bool>,
}

impl State {
    pub fn on_program(&self, input: u16) -> bool {
        self.tally.get(&input).is_some_and(|t| t & 1 != 0)
    }
    pub fn streaming(&self) -> bool {
        self.stream_status & 4 != 0
    }
    pub fn stream_connecting(&self) -> bool {
        self.stream_status & 2 != 0
    }
    pub fn recording(&self) -> bool {
        self.record_status & 1 != 0
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Link {
    #[default]
    Idle,
    Connecting,
    Online,
    Offline(String),
}

/// A command, as the page sends it: `{ "action": "preview", "input": 3 }`. `me` counts from 0.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "kebab-case")]
pub enum Command {
    Program { input: u16, #[serde(default)] me: u8 },
    Preview { input: u16, #[serde(default)] me: u8 },
    Cut { #[serde(default)] me: u8 },
    /// The transition set on the switcher, at its rate.
    Auto { #[serde(default)] me: u8 },
    FadeToBlack { #[serde(default)] me: u8 },
    /// The T-bar: 0 to 1 from the start of the transition.
    TransitionPosition { position: f64, #[serde(default)] me: u8 },
    TransitionStyle { style: u8, #[serde(default)] me: u8 },
    TransitionRate { frames: u8, #[serde(default)] me: u8 },
    NextTransition { selection: u8, #[serde(default)] me: u8 },
    Key { key: u8, on: bool, #[serde(default)] me: u8 },
    Dsk { dsk: u8, on: bool },
    DskTie { dsk: u8, on: bool },
    DskAuto { dsk: u8 },
    Aux { aux: u8, input: u16 },
    Macro { index: u16 },
    StopMacro,
    Stream { on: bool },
    Record { on: bool },
}

impl Command {
    /// The command's four-letter name and its bytes.
    fn encode(&self) -> (&'static [u8; 4], Vec<u8>) {
        use Command::*;
        let source = |a: u8, b: u8, v: u16| [&[a, b][..], &v.to_be_bytes()].concat();
        match *self {
            Program { input, me } => (b"CPgI", source(me, 0, input)),
            Preview { input, me } => (b"CPvI", source(me, 0, input)),
            Cut { me } => (b"DCut", vec![me, 0, 0, 0]),
            Auto { me } => (b"DAut", vec![me, 0, 0, 0]),
            FadeToBlack { me } => (b"FtbA", vec![me, 0, 0, 0]),
            TransitionPosition { position, me } => (b"CTPs", source(me, 0, (position.clamp(0.0, 1.0) * 10000.0).round() as u16)),
            TransitionStyle { style, me } => (b"CTTp", vec![1, me, style, 0]),
            NextTransition { selection, me } => (b"CTTp", vec![2, me, 0, selection.max(1)]),
            TransitionRate { frames, me } => (b"CTMx", vec![me, frames.clamp(1, 250), 0, 0]),
            Key { key, on, me } => (b"CKOn", vec![me, key, on.into(), 0]),
            Dsk { dsk, on } => (b"CDsL", vec![dsk, on.into(), 0, 0]),
            DskTie { dsk, on } => (b"CDsT", vec![dsk, on.into(), 0, 0]),
            DskAuto { dsk } => (b"DDsA", vec![dsk, 0, 0, 0]),
            Aux { aux, input } => (b"CAuS", source(1, aux, input)),
            Macro { index } => (b"MAct", [index.to_be_bytes(), [0, 0]].concat()),
            StopMacro => (b"MAct", vec![0xFF, 0xFF, 1, 0]),
            Stream { on } => (b"StrR", vec![on.into(), 0, 0, 0]),
            Record { on } => (b"RcTM", vec![on.into(), 0, 0, 0]),
        }
    }
}

fn word(d: &[u8], i: usize) -> u16 {
    d.get(i..i + 2).map_or(0, |b| u16::from_be_bytes([b[0], b[1]]))
}

/// Text up to its first zero byte.
fn text(d: &[u8], from: usize, to: usize) -> String {
    let part = d.get(from..to.min(d.len())).unwrap_or(&[]);
    let end = part.iter().position(|b| *b == 0).unwrap_or(part.len()).min(MAX_TEXT);
    String::from_utf8_lossy(&part[..end]).into_owned()
}

struct Waiting {
    id: u16,
    packet: Vec<u8>,
    sent: Instant,
    tries: u8,
}

/// The conversation with a switcher, without the socket: bytes in, bytes to send out.
struct Session {
    host: String,
    state: State,
    link: Link,
    session: u16,
    local: u16,
    waiting: VecDeque<Waiting>,
    last_inbound: Instant,
    last_remote: Option<u16>,
    connected: bool,
    ready: bool,
    last_position: BTreeMap<u8, f64>,
    /// Packets to send, in order.
    out: Vec<Vec<u8>>,
}

/// How far packet `a` is ahead of `b` (ids wrap at 32768).
fn ahead(a: u16, b: u16) -> u16 {
    (i32::from(a) - i32::from(b)).rem_euclid(32768) as u16
}

impl Session {
    fn new(host: &str, now: Instant) -> Session {
        Session {
            host: host.to_string(),
            state: State::default(),
            link: Link::Connecting,
            session: 0x53AB,
            local: 0,
            waiting: VecDeque::new(),
            last_inbound: now,
            last_remote: None,
            connected: false,
            ready: false,
            last_position: BTreeMap::new(),
            out: Vec::new(),
        }
    }

    /// Starts a session. What was known of the switcher stays until it sends its state again.
    fn open(&mut self, now: Instant) {
        self.connected = false;
        self.ready = false;
        self.waiting.clear();
        self.session = 0x53AB;
        self.local = 0;
        self.last_inbound = now;
        self.out = vec![HELLO.to_vec()];
    }

    /// When `tick` next has something to do.
    fn next_tick(&self) -> Instant {
        let resend = self.waiting.iter().map(|w| w.sent + RESEND_AFTER).min();
        let silent = self.last_inbound + SILENCE;
        resend.map_or(silent, |r| r.min(silent))
    }

    /// Resends what wasn't acknowledged. True when the switcher is gone and the session has to be opened again.
    fn tick(&mut self, now: Instant) -> bool {
        if now.duration_since(self.last_inbound) >= SILENCE {
            self.link = Link::Offline(format!("No answer from {}", self.host));
            return true;
        }
        for w in &mut self.waiting {
            if now.duration_since(w.sent) < RESEND_AFTER {
                continue;
            }
            if w.tries >= RESENDS {
                self.link = Link::Offline("The switcher stopped answering".into());
                return true;
            }
            let mut again = w.packet.clone();
            again[0] |= RETRANSMIT << 3;
            self.out.push(again);
            w.sent = now;
            w.tries += 1;
        }
        false
    }

    fn handle(&mut self, b: &[u8], now: Instant) {
        if b.len() < 12 {
            return;
        }
        self.last_inbound = now;
        let flags = b[0] >> 3;
        let length = usize::from(b[0] & 0x07) << 8 | usize::from(b[1]);
        self.session = word(b, 2);
        let remote = word(b, 10);
        if flags & NEW_SESSION != 0 {
            self.connected = true;
            self.last_remote = None;
            self.acknowledge(remote);
            self.link = Link::Connecting;
            return;
        }
        if flags & ACK_REQUEST != 0 {
            self.acknowledge(remote);
            // The switcher resends packets it isn't sure we got. Apply each packet once, or an old update can
            // land after a newer one and undo it.
            let fresh = self.last_remote.map_or(1, |last| ahead(remote, last));
            if fresh > 0 && fresh < 16384 {
                self.last_remote = Some(remote);
                if length > 12 && b.len() >= length {
                    self.commands(&b[12..length]);
                }
            }
        }
        if flags & ACK_REPLY != 0 {
            let acked = word(b, 4);
            self.waiting.retain(|w| ahead(acked, w.id) >= 16384);
        }
        if flags & RETRANSMIT_REQUEST != 0 {
            self.out.extend(self.waiting.iter().map(|w| w.packet.clone()));
        }
    }

    fn header(&self, flags: u8, length: usize) -> Vec<u8> {
        let mut p = vec![0u8; 12];
        p[0] = (flags << 3) | ((length >> 8) & 0x07) as u8;
        p[1] = (length & 0xFF) as u8;
        p[2..4].copy_from_slice(&self.session.to_be_bytes());
        p
    }

    fn acknowledge(&mut self, id: u16) {
        let mut p = self.header(ACK_REPLY, 12);
        p[4..6].copy_from_slice(&id.to_be_bytes());
        self.out.push(p);
    }

    /// False when it couldn't be sent: the switcher isn't connected, or isn't keeping up.
    fn command(&mut self, c: &Command, now: Instant) -> bool {
        if !(self.connected && self.ready) || self.waiting.len() >= MAX_IN_FLIGHT {
            return false;
        }
        let (name, data) = c.encode();
        self.local = (self.local + 1) % 32768;
        let mut p = self.header(ACK_REQUEST, 12 + 8 + data.len());
        p[10..12].copy_from_slice(&self.local.to_be_bytes());
        p.extend_from_slice(&((8 + data.len()) as u16).to_be_bytes());
        p.extend_from_slice(&[0, 0]);
        p.extend_from_slice(name);
        p.extend_from_slice(&data);
        self.out.push(p.clone());
        self.waiting.push_back(Waiting { id: self.local, packet: p, sent: now, tries: 0 });
        true
    }

    fn commands(&mut self, payload: &[u8]) {
        let mut off = 0;
        while off + 8 <= payload.len() {
            let len = usize::from(word(payload, off));
            if len < 8 || off + len > payload.len() {
                break;
            }
            self.apply(&payload[off + 4..off + 8], &payload[off + 8..off + len]);
            off += len;
        }
    }

    fn apply(&mut self, name: &[u8], d: &[u8]) {
        let s = &mut self.state;
        let n = d.len();
        match name {
            b"InCm" => {
                self.ready = true;
                self.link = Link::Online;
            }
            b"_ver" if n >= 4 => s.version = format!("{}.{}", word(d, 0), word(d, 2)),
            b"_pin" => s.product = text(d, 0, 44),
            b"InPr" if n >= 26 => {
                s.inputs.insert(word(d, 0), Input { long: text(d, 2, 22), short: text(d, 22, 26) });
            }
            b"PrgI" if n >= 4 => {
                let (me, src) = (d[0], word(d, 2));
                // A finished transition changes program; the switcher doesn't always send a last "not in
                // transition" update after it, so end it here.
                if s.program.get(&me) != Some(&src) && s.in_transition.get(&me) == Some(&true) {
                    self.end_transition(me);
                }
                self.state.program.insert(me, src);
            }
            b"PrvI" if n >= 4 => {
                s.preview.insert(d[0], word(d, 2));
            }
            b"TrPs" if n >= 6 => {
                let (me, on, pos) = (d[0], d[1] != 0, f64::from(word(d, 4)) / 10000.0);
                if s.in_transition.get(&me) == Some(&true) && !on {
                    self.end_transition(me);
                }
                self.state.in_transition.insert(me, on);
                self.state.position.insert(me, pos);
                self.last_position.insert(me, if on { pos } else { 0.0 });
            }
            b"TrSS" if n >= 5 => {
                s.style.insert(d[0], d[3]);
                s.next_selection.insert(d[0], d[4]);
            }
            b"TMxP" if n >= 2 => {
                s.mix_rate.insert(d[0], d[1]);
            }
            b"KeOn" if n >= 3 => {
                s.key_on_air.insert((d[0], d[1]), d[2] != 0);
            }
            b"DskS" if n >= 3 => {
                s.dsk_on_air.insert(d[0], d[1] != 0);
                s.dsk_in_transition.insert(d[0], d[2] != 0);
            }
            b"DskP" if n >= 2 => {
                s.dsk_tie.insert(d[0], d[1] != 0);
            }
            b"KeBP" if n >= 10 => {
                s.key_fill.insert((d[0], d[1]), word(d, 6));
                s.key_cut.insert((d[0], d[1]), word(d, 8));
            }
            b"DskB" if n >= 6 => {
                s.dsk_fill.insert(d[0], word(d, 2));
                s.dsk_cut.insert(d[0], word(d, 4));
            }
            b"FtbS" if n >= 3 => {
                s.ftb_black.insert(d[0], d[1] != 0);
                s.ftb_in_transition.insert(d[0], d[2] != 0);
            }
            b"AuxS" if n >= 4 => {
                s.aux.insert(d[0], word(d, 2));
            }
            b"MPrp" if n >= 8 => {
                let i = word(d, 0);
                if d[2] != 0 {
                    let name = text(d, 8, 8 + usize::from(word(d, 4)));
                    s.macros.insert(i, if name.is_empty() { format!("Macro {}", u32::from(i) + 1) } else { name });
                } else {
                    s.macros.remove(&i);
                }
            }
            b"MRPr" if n >= 4 => s.macro_running = (d[0] & 1 != 0).then(|| word(d, 2)),
            b"StRS" if n >= 2 => {
                s.stream_status = word(d, 0);
                s.has_streaming = true;
            }
            b"RTMS" if n >= 2 => {
                s.record_status = word(d, 0);
                s.has_recording = true;
            }
            b"TlSr" if n >= 2 => {
                s.tally = d[2..].chunks_exact(3).take(usize::from(word(d, 0))).map(|t| (word(t, 0), t[2])).collect();
            }
            _ => {}
        }
    }

    /// The T-bar's rest end flips when a transition ran past halfway, as on a hardware panel.
    fn end_transition(&mut self, me: u8) {
        if self.last_position.get(&me).is_some_and(|p| *p > 0.5) {
            let top = self.state.bar_at_top.entry(me).or_default();
            *top = !*top;
        }
        self.state.in_transition.insert(me, false);
        self.state.position.insert(me, 0.0);
        self.last_position.insert(me, 0.0);
    }
}

/// Told of every change: the state once the switcher has sent it whole, and the connection.
pub(crate) type Tell = Arc<dyn Fn(&State, &Link) + Send + Sync>;

/// A connection to a switcher, kept up until this is dropped.
pub(crate) struct Client {
    orders: mpsc::Sender<Command>,
}

impl Client {
    pub(crate) fn connect(host: String, port: u16, tell: Tell) -> Client {
        let (orders, rx) = mpsc::channel(MAX_WAITING);
        tokio::spawn(run(host, port, rx, tell));
        Client { orders }
    }

    /// False when too many are waiting already.
    pub(crate) fn send(&self, c: Command) -> bool {
        self.orders.try_send(c).is_ok()
    }
}

async fn run(host: String, port: u16, mut orders: mpsc::Receiver<Command>, tell: Tell) {
    let mut s = Session::new(&host, Instant::now());
    let mut told = (State::default(), Link::Idle);
    let mut buf = vec![0u8; 2048];
    loop {
        // What the pages know of the switcher follows its state once it has sent all of it.
        let mut report = |s: &Session| {
            if told.1 != s.link || (s.ready && told.0 != s.state) {
                if s.ready {
                    told.0 = s.state.clone();
                }
                told.1 = s.link.clone();
                tell(&told.0, &told.1);
            }
        };
        let socket = match dial(&host, port).await {
            Ok(socket) => socket,
            Err(why) => {
                s.link = Link::Offline(why);
                s.ready = false;
                report(&s);
                let wait = tokio::time::sleep(SILENCE);
                tokio::pin!(wait);
                loop {
                    tokio::select! {
                        () = &mut wait => break,
                        c = orders.recv() => if c.is_none() { return },
                    }
                }
                continue;
            }
        };
        s.open(Instant::now());
        loop {
            for p in s.out.drain(..) {
                // A packet the network refuses is one that was lost: it is sent again, or the silence is noticed.
                let _ = socket.send(&p).await;
            }
            report(&s);
            tokio::select! {
                got = socket.recv(&mut buf) => match got {
                    Ok(n) => s.handle(&buf[..n], Instant::now()),
                    // Nothing listening there: the same error at once, over and over, until the silence is noticed.
                    Err(_) => tokio::time::sleep(Duration::from_millis(200)).await,
                },
                c = orders.recv() => match c {
                    Some(c) => { s.command(&c, Instant::now()); }
                    None => return,
                },
                () = tokio::time::sleep_until(s.next_tick().into()) => if s.tick(Instant::now()) { break },
            }
        }
        s.ready = false;
        report(&s);
    }
}

async fn dial(host: &str, port: u16) -> Result<UdpSocket, String> {
    let to = resolve(host, port).await?;
    let from = if to.is_ipv6() { "[::]:0" } else { "0.0.0.0:0" };
    let open = async {
        let socket = UdpSocket::bind(from).await?;
        socket.connect(to).await?;
        Ok(socket)
    };
    open.await.map_err(|e: std::io::Error| format!("Couldn't reach {host}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The original's state after each step of a session with its own pretend switcher, and the packets that led
    /// there, recorded on 2026-12-21 (`tests/original`). The same packets must leave the same state here.
    #[test]
    fn the_same_packets_leave_the_same_state_as_the_original() {
        let now = Instant::now();
        let mut s = Session::new("test", now);
        let mut checked = 0;
        for line in include_str!("../tests/original/switcher_session.txt").lines() {
            let (kind, rest) = line.split_at(2);
            if kind == "P " {
                let packet: Vec<u8> = (0..rest.len() / 2).map(|i| u8::from_str_radix(&rest[i * 2..i * 2 + 2], 16).unwrap()).collect();
                s.handle(&packet, now);
                continue;
            }
            checked += 1;
            assert_eq!(said(&s.state), rest, "after step {checked}");
        }
        assert_eq!(checked, 26);
        assert_eq!(s.link, Link::Online);
    }

    fn said(s: &State) -> String {
        fn list<K: std::fmt::Display, V>(m: &BTreeMap<K, V>, f: impl Fn(&V) -> String) -> String {
            m.iter().map(|(k, v)| format!("{k}={}", f(v))).collect::<Vec<_>>().join(",")
        }
        let bit = |b: &bool| u8::from(*b).to_string();
        let text = |v: &String| v.clone();
        fn num<T: std::fmt::Display>(v: &T) -> String {
            v.to_string()
        }
        let inputs = s.inputs.iter().map(|(id, i)| format!("{id}={}/{}/{}{}", i.long, i.short, u8::from(is_bus_source(*id)), u8::from(is_aux_source(*id)))).collect::<Vec<_>>().join(",");
        let keys: BTreeMap<u8, bool> = s.key_on_air.iter().filter(|((me, _), _)| *me == 0).map(|((_, k), on)| (*k, *on)).collect();
        let top: BTreeMap<u8, bool> = s.bar_at_top.iter().filter(|(_, t)| **t).map(|(m, t)| (*m, *t)).collect();
        [
            format!("product {}", s.product),
            format!("version {}", s.version),
            format!("inputs {inputs}"),
            format!("program {}", list(&s.program, num)),
            format!("preview {}", list(&s.preview, num)),
            format!("position {}", list(&s.position, |p| (p * 10000.0).round().to_string())),
            format!("transition {}", list(&s.in_transition, bit)),
            format!("style {}", list(&s.style, num)),
            format!("next {}", list(&s.next_selection, num)),
            format!("rate {}", list(&s.mix_rate, num)),
            format!("keys {}", list(&keys, bit)),
            format!("dsk {}", list(&s.dsk_on_air, bit)),
            format!("dskmoving {}", list(&s.dsk_in_transition, bit)),
            format!("tie {}", list(&s.dsk_tie, bit)),
            format!("black {}", list(&s.ftb_black, bit)),
            format!("fading {}", list(&s.ftb_in_transition, bit)),
            format!("aux {}", list(&s.aux, num)),
            format!("macros {}", list(&s.macros, text)),
            format!("running {}", s.macro_running.map_or(-1, i32::from)),
            format!("stream {} {} {}", s.has_streaming, s.streaming(), s.stream_connecting()),
            format!("record {} {}", s.has_recording, s.recording()),
            format!("tally {}", list(&s.tally, num)),
            format!("top {}", list(&top, bit)),
        ]
        .join(" | ")
        .trim_end()
        .to_string()
    }

    fn packet(id: u16, commands: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
        let body: Vec<u8> = commands.iter().flat_map(|(n, d)| [&((8 + d.len()) as u16).to_be_bytes()[..], &[0, 0], &n[..], d].concat()).collect();
        let n = 12 + body.len();
        [&[(ACK_REQUEST << 3) | (n >> 8) as u8, n as u8, 0x80, 1, 0, 0, 0, 0, 0, 0][..], &id.to_be_bytes(), &body].concat()
    }

    fn online(now: Instant) -> Session {
        let mut s = Session::new("test", now);
        s.open(now);
        s.handle(&[NEW_SESSION << 3, 20, 0x53, 0xAB, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 1, 0, 0, 0, 0], now);
        s.handle(&packet(1, &[(b"PrgI", &[0, 0, 0, 1]), (b"InCm", &[0; 4])]), now);
        s.out.clear();
        s
    }

    #[test]
    fn a_packet_sent_twice_or_late_is_acknowledged_and_not_applied_again() {
        let now = Instant::now();
        let mut s = online(now);
        s.handle(&packet(2, &[(b"PrgI", &[0, 0, 0, 2])]), now);
        s.handle(&packet(3, &[(b"PrgI", &[0, 0, 0, 3])]), now);
        s.handle(&packet(2, &[(b"PrgI", &[0, 0, 0, 2])]), now);
        assert_eq!(s.state.program[&0], 3);
        assert_eq!(s.out.len(), 3, "each one acknowledged");
        // Ids wrap at 32768.
        s.last_remote = Some(32767);
        s.handle(&packet(0, &[(b"PrgI", &[0, 0, 0, 7])]), now);
        assert_eq!(s.state.program[&0], 7);
    }

    #[test]
    fn a_command_is_sent_again_until_it_is_acknowledged() {
        let t = Instant::now();
        let mut s = online(t);
        assert!(s.command(&Command::Cut { me: 0 }, t));
        let first = s.out.pop().unwrap();
        assert!(!s.tick(t + Duration::from_millis(59)) && s.out.is_empty());
        assert!(!s.tick(t + Duration::from_millis(61)));
        let again = s.out.pop().unwrap();
        assert_eq!((again[0], &again[1..]), (first[0] | RETRANSMIT << 3, &first[1..]));
        let mut ack = vec![ACK_REPLY << 3, 12, 0x80, 1, first[10], first[11]];
        ack.resize(12, 0);
        s.handle(&ack, t);
        assert!(s.waiting.is_empty() && !s.tick(t + Duration::from_millis(200)) && s.out.is_empty());
        // Never acknowledged: ten times, and then the session is opened again.
        s.command(&Command::Cut { me: 0 }, t);
        let mut at = t;
        let mut gone = false;
        for _ in 0..11 {
            at += Duration::from_millis(61);
            gone = s.tick(at);
        }
        assert!(gone && matches!(&s.link, Link::Offline(w) if w == "The switcher stopped answering"));
    }

    #[test]
    fn commands_never_pile_up_and_none_go_out_before_the_state_is_in() {
        let t = Instant::now();
        let mut s = Session::new("test", t);
        s.open(t);
        assert!(!s.command(&Command::Cut { me: 0 }, t));
        let mut s = online(t);
        let sent = (0..1000).filter(|_| s.command(&Command::Cut { me: 0 }, t)).count();
        assert_eq!((sent, s.waiting.len()), (MAX_IN_FLIGHT, MAX_IN_FLIGHT));
    }

    #[test]
    fn a_packet_that_makes_no_sense_is_left_alone() {
        let t = Instant::now();
        let mut s = online(t);
        let before = s.state.clone();
        for bad in [
            &[][..],
            &[0xFF; 12],
            &[0xFF; 40],
            &packet(2, &[(b"PrgI", &[0]), (b"TlSr", &[0xFF, 0xFF, 0, 1]), (b"MPrp", &[0, 9, 0, 0, 0xFF, 0xFF, 0, 0])])[..],
            &[&packet(9, &[(b"PrvI", &[0, 0, 0, 1])])[..14], &[0, 3]].concat(),
        ] {
            s.handle(bad, t);
        }
        assert_eq!(s.state, before);
    }
}
