//! Finding lighting boxes on the network and the lights behind them, for the guided lighting setup.
//!
//! Art-Net only (sACN has no discovery). A scan sends an ArtPoll and lists the boxes that answer. If a
//! box also answers a request for its table of devices, the lights behind it are asked what they are
//! (RDM, over Art-Net) and offered with their size and address. A box that stays silent to the table
//! request is reported as not supporting it, and the setup falls back to adding lights by hand.
//! `identify` makes one such light blink.
//!
//! The packets are in `kairo-lighting` (`discovery`, `rdm`). Nothing here has been tried against real
//! hardware: the tests use a stand-in box (below) that answers like the specification says.

use std::collections::BTreeMap;
use std::net::{Ipv4Addr, SocketAddr};
use std::time::{Duration, Instant};

use kairo_lighting::discovery::{self, Node};
use kairo_lighting::rdm::{self, Message, Uid};
use kairo_lighting::{artnet, catalog};
use serde::Serialize;
use tokio::net::UdpSocket;

/// Lights asked about in one scan: more than a church stage has, few enough to finish quickly.
const MAX_LIGHTS: usize = 64;

#[derive(Clone, Debug)]
pub struct Options {
    /// Where the poll goes (the network's broadcast address in real use).
    pub poll_to: Vec<SocketAddr>,
    /// The port to listen on for replies that are broadcast (Art-Net's own); falls back to any free port.
    pub listen_port: Option<u16>,
    /// How long boxes get to answer the poll, and how long a table request, and one light's question.
    pub poll_wait: Duration,
    pub search_wait: Duration,
    pub ask_wait: Duration,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            poll_to: vec![SocketAddr::from((Ipv4Addr::BROADCAST, artnet::PORT))],
            listen_port: Some(artnet::PORT),
            poll_wait: Duration::from_millis(1500),
            search_wait: Duration::from_millis(2500),
            ask_wait: Duration::from_millis(600),
        }
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct FoundLight {
    pub uid: String,
    pub node: String,
    /// Counted from 1, as the setup counts them.
    pub universe: u16,
    /// What the light calls itself (model, then its own label).
    pub model: String,
    pub label: String,
    pub address: u16,
    pub size: u16,
    /// Ids from the catalog that take this many channels; the volunteer picks.
    pub kinds: Vec<&'static str>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct FoundBox {
    pub name: String,
    pub ip: String,
    pub universes: Vec<u16>,
    /// True when the box answered a request for its lights, even with none.
    pub lists_lights: bool,
    pub lights: Vec<FoundLight>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Scan {
    pub boxes: Vec<FoundBox>,
}

fn reusable(port: u16) -> std::io::Result<UdpSocket> {
    use socket2::{Domain, Protocol, Socket, Type};
    let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    s.set_reuse_address(true)?;
    #[cfg(unix)]
    s.set_reuse_port(true)?;
    s.set_broadcast(true)?;
    s.set_nonblocking(true)?;
    s.bind(&SocketAddr::from((Ipv4Addr::UNSPECIFIED, port)).into())?;
    UdpSocket::from_std(s.into())
}

/// A socket for talking to boxes: Art-Net's port when it is free to share (so broadcast replies arrive),
/// otherwise any free port (unicast replies still do).
async fn bind(port: Option<u16>) -> std::io::Result<UdpSocket> {
    if let Some(p) = port {
        if let Ok(s) = reusable(p) { return Ok(s); }
    }
    let s = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await?;
    s.set_broadcast(true)?;
    Ok(s)
}

/// Reads packets until `until`, handing each to `f`; stops early when `f` returns true.
async fn listen(sock: &UdpSocket, until: Instant, mut f: impl FnMut(&[u8], SocketAddr) -> bool) {
    let mut buf = vec![0u8; 2048];
    loop {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() { return; }
        match tokio::time::timeout(left, sock.recv_from(&mut buf)).await {
            Ok(Ok((n, from))) => { if f(&buf[..n], from) { return; } }
            Ok(Err(_)) => continue,
            Err(_) => return,
        }
    }
}

fn our_uid() -> Uid {
    let mut b = [0u8; 4];
    let _ = getrandom::fill(&mut b);
    // 0x7ff0 is the range set aside for prototypes, so it can't be mistaken for a maker's id.
    Uid { manufacturer: 0x7ff0, device: u32::from_be_bytes(b) }
}

/// One question to one light and its answer, or `None` when it stays silent, refuses or garbles.
async fn ask(sock: &UdpSocket, to: SocketAddr, port_address: u16, us: Uid, light: Uid, tn: u8, cc: u8, pid: u16, data: Vec<u8>, wait: Duration) -> Option<Vec<u8>> {
    let request = rdm::encode(&Message { dest: light, src: us, tn, port: 1, cc, pid, data });
    sock.send_to(&discovery::rdm_packet(port_address, &request), to).await.ok()?;
    let mut answer = None;
    listen(sock, Instant::now() + wait, |p, _| {
        let Some((_, inner)) = discovery::parse_rdm(p) else { return false };
        let Some(m) = rdm::decode(inner) else { return false };
        if m.src != light || m.dest != us || m.tn != tn || m.pid != pid || m.cc != cc + 1 { return false; }
        if m.port == rdm::ACK { answer = Some(m.data); }
        true
    }).await;
    answer
}

/// Looks for boxes and, where they will say, the lights behind them.
pub async fn scan(o: &Options) -> Result<Scan, String> {
    let sock = bind(o.listen_port).await.map_err(|e| format!("Couldn't look on the network: {e}"))?;
    let poll = discovery::poll();
    let mut sent = false;
    for to in &o.poll_to {
        sent |= sock.send_to(&poll, to).await.is_ok();
    }
    if !sent { return Err("Couldn't look on the network. Check this computer is connected.".into()); }
    // A box with several outputs may answer once per output: those join into one.
    let mut found: BTreeMap<Ipv4Addr, (SocketAddr, Node)> = BTreeMap::new();
    listen(&sock, Instant::now() + o.poll_wait, |p, from| {
        if let Some(n) = discovery::parse_poll_reply(p) {
            let e = found.entry(n.ip).or_insert_with(|| (from, Node { outputs: vec![], ..n.clone() }));
            for u in n.outputs { if !e.1.outputs.contains(&u) { e.1.outputs.push(u); } }
        }
        false
    }).await;

    // Ask each box to look for its lights again.
    for (_, (to, n)) in found.iter().filter(|(_, (_, n))| !n.outputs.is_empty()) {
        for pa in &n.outputs { let _ = sock.send_to(&discovery::tod_flush(*pa), to).await; }
    }
    // A box takes a moment to look for its lights again; then it is asked for the table.
    let searching = found.values().any(|(_, n)| !n.outputs.is_empty());
    if searching { tokio::time::sleep(o.search_wait).await; }
    let mut tables: BTreeMap<Ipv4Addr, BTreeMap<u16, Vec<Uid>>> = BTreeMap::new();
    for (to, n) in found.values().filter(|(_, n)| !n.outputs.is_empty()) {
        let _ = sock.send_to(&discovery::tod_request(&n.outputs), to).await;
    }
    if searching {
        listen(&sock, Instant::now() + o.search_wait, |p, from| {
            if let (Some(t), std::net::IpAddr::V4(ip)) = (discovery::parse_tod(p), from.ip()) {
                if found.contains_key(&ip) {
                    let list = tables.entry(ip).or_default().entry(t.port_address).or_default();
                    for u in t.uids { if !list.contains(&u) { list.push(u); } }
                }
            }
            false
        }).await;
    }

    // Ask each light what it is.
    let us = our_uid();
    let mut tn = 0u8;
    let mut asked = 0;
    let mut boxes = Vec::new();
    for (ip, (to, n)) in &found {
        let mut lights = Vec::new();
        for (pa, uids) in tables.get(ip).into_iter().flatten() {
            for uid in uids {
                if asked >= MAX_LIGHTS { break; }
                asked += 1;
                tn = tn.wrapping_add(1);
                let Some(info) = ask(&sock, *to, *pa, us, *uid, tn, rdm::GET, rdm::PID_DEVICE_INFO, vec![], o.ask_wait).await.and_then(|d| rdm::parse_device_info(&d)) else { continue };
                tn = tn.wrapping_add(1);
                let model = ask(&sock, *to, *pa, us, *uid, tn, rdm::GET, rdm::PID_MODEL_DESCRIPTION, vec![], o.ask_wait).await.map(|d| rdm::parse_text(&d)).unwrap_or_default();
                tn = tn.wrapping_add(1);
                let label = ask(&sock, *to, *pa, us, *uid, tn, rdm::GET, rdm::PID_DEVICE_LABEL, vec![], o.ask_wait).await.map(|d| rdm::parse_text(&d)).unwrap_or_default();
                lights.push(FoundLight {
                    uid: uid.to_string(),
                    node: ip.to_string(),
                    universe: pa + 1,
                    model,
                    label,
                    address: info.start_address,
                    size: info.footprint,
                    kinds: catalog::by_footprint(usize::from(info.footprint)).iter().map(|t| t.id).collect(),
                });
            }
        }
        boxes.push(FoundBox { name: n.name.clone(), ip: ip.to_string(), universes: n.outputs.iter().map(|u| u + 1).collect(), lists_lights: tables.contains_key(ip), lights });
    }
    Ok(Scan { boxes })
}

/// Makes one light blink (`on`) or stops it, through the box it hangs off. The error is plain words.
pub async fn identify(o: &Options, node: SocketAddr, universe: u16, uid: Uid, on: bool) -> Result<(), String> {
    let sock = bind(o.listen_port).await.map_err(|e| format!("Couldn't reach the light: {e}"))?;
    let tn = 1;
    let ok = ask(&sock, node, universe.saturating_sub(1), our_uid(), uid, tn, rdm::SET, rdm::PID_IDENTIFY, vec![u8::from(on)], o.ask_wait).await;
    ok.map(|_| ()).ok_or_else(|| "The light didn't answer.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// What a stand-in box does, to test against.
    #[derive(Clone)]
    struct Fake {
        name: &'static str,
        outputs: Vec<u16>,
        /// Lights behind the box: id, footprint, start address, model, label. Empty when `rdm` is off.
        lights: Vec<(Uid, u16, u16, &'static str, &'static str)>,
        rdm: bool,
        /// Lights currently blinking.
        blinking: Arc<Mutex<Vec<Uid>>>,
    }

    impl Fake {
        fn new(rdm: bool) -> Fake {
            Fake {
                name: "Stage box",
                outputs: vec![0],
                lights: vec![
                    (Uid { manufacturer: 0x4a50, device: 1 }, 3, 1, "Par 3ch", "Left wash"),
                    (Uid { manufacturer: 0x4a50, device: 2 }, 4, 10, "Par 4ch", ""),
                    (Uid { manufacturer: 0x4a50, device: 3 }, 22, 40, "Odd one", "Back"),
                ],
                rdm,
                blinking: Arc::default(),
            }
        }

        /// Starts answering on a free local port; the address to poll.
        async fn start(self) -> SocketAddr {
            let sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
            let addr = sock.local_addr().unwrap();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 2048];
                loop {
                    let Ok((n, from)) = sock.recv_from(&mut buf).await else { return };
                    let p = &buf[..n];
                    match discovery::opcode(p) {
                        Some(discovery::OPCODE_POLL) => {
                            let node = Node { ip: Ipv4Addr::LOCALHOST, name: self.name.into(), mac: [9; 6], outputs: self.outputs.clone() };
                            let _ = sock.send_to(&discovery::poll_reply(&node), from).await;
                        }
                        Some(discovery::OPCODE_TOD_REQUEST) if self.rdm => {
                            for pa in &self.outputs {
                                let t = discovery::Tod { port_address: *pa, total: self.lights.len() as u16, uids: self.lights.iter().map(|l| l.0).collect() };
                                let _ = sock.send_to(&discovery::tod_data(&t), from).await;
                            }
                        }
                        Some(discovery::OPCODE_RDM) if self.rdm => {
                            let Some((pa, inner)) = discovery::parse_rdm(p) else { continue };
                            let Some(m) = rdm::decode(inner) else { continue };
                            let Some(light) = self.lights.iter().find(|l| l.0 == m.dest) else { continue };
                            let data = match (m.cc, m.pid) {
                                (rdm::GET, rdm::PID_DEVICE_INFO) => {
                                    let mut d = vec![0u8; 19];
                                    d[10..12].copy_from_slice(&light.1.to_be_bytes());
                                    d[14..16].copy_from_slice(&light.2.to_be_bytes());
                                    d
                                }
                                (rdm::GET, rdm::PID_MODEL_DESCRIPTION) => light.3.as_bytes().to_vec(),
                                (rdm::GET, rdm::PID_DEVICE_LABEL) => light.4.as_bytes().to_vec(),
                                (rdm::SET, rdm::PID_IDENTIFY) => {
                                    let mut b = self.blinking.lock().unwrap();
                                    b.retain(|u| *u != light.0);
                                    if m.data == [1] { b.push(light.0); }
                                    vec![]
                                }
                                _ => continue,
                            };
                            let reply = rdm::encode(&Message { dest: m.src, src: m.dest, tn: m.tn, port: rdm::ACK, cc: m.cc + 1, pid: m.pid, data });
                            let _ = sock.send_to(&discovery::rdm_packet(pa, &reply), from).await;
                        }
                        _ => {}
                    }
                }
            });
            addr
        }
    }

    fn quick(to: SocketAddr) -> Options {
        Options { poll_to: vec![to], listen_port: None, poll_wait: Duration::from_millis(250), search_wait: Duration::from_millis(400), ask_wait: Duration::from_millis(250) }
    }

    #[tokio::test]
    async fn a_box_that_speaks_rdm_is_found_with_its_lights() {
        let addr = Fake::new(true).start().await;
        let scan = scan(&quick(addr)).await.unwrap();
        assert_eq!(scan.boxes.len(), 1);
        let b = &scan.boxes[0];
        assert_eq!((b.name.as_str(), b.ip.as_str(), b.universes.clone(), b.lists_lights), ("Stage box", "127.0.0.1", vec![1], true));
        assert_eq!(b.lights.len(), 3);
        let l = &b.lights[0];
        assert_eq!((l.uid.as_str(), l.universe, l.address, l.size, l.model.as_str(), l.label.as_str()), ("4a50:00000001", 1, 1, 3, "Par 3ch", "Left wash"));
        assert_eq!(l.kinds, vec!["rgb-wash"], "a three-channel light could be an RGB wash");
        assert_eq!(b.lights[1].address, 10);
        assert!(b.lights[2].kinds.is_empty(), "a size nothing in the catalog matches is offered no kind");
    }

    #[tokio::test]
    async fn a_box_without_rdm_is_still_listed_and_says_so() {
        let addr = Fake::new(false).start().await;
        let scan = scan(&quick(addr)).await.unwrap();
        assert_eq!(scan.boxes.len(), 1);
        assert!(!scan.boxes[0].lists_lights);
        assert!(scan.boxes[0].lights.is_empty());
    }

    #[tokio::test]
    async fn no_answer_means_no_boxes() {
        let silent = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let scan = scan(&quick(silent.local_addr().unwrap())).await.unwrap();
        assert!(scan.boxes.is_empty());
    }

    #[tokio::test]
    async fn a_light_blinks_and_stops_when_asked() {
        let fake = Fake::new(true);
        let blinking = fake.blinking.clone();
        let addr = fake.start().await;
        let uid = Uid { manufacturer: 0x4a50, device: 2 };
        identify(&quick(addr), addr, 1, uid, true).await.unwrap();
        assert_eq!(*blinking.lock().unwrap(), vec![uid]);
        identify(&quick(addr), addr, 1, uid, false).await.unwrap();
        assert!(blinking.lock().unwrap().is_empty());
        let stranger = Uid { manufacturer: 1, device: 1 };
        assert!(identify(&quick(addr), addr, 1, stranger, true).await.is_err(), "a light that doesn't answer is reported");
    }

    #[tokio::test]
    async fn art_nets_own_port_can_be_shared() {
        let probe = reusable(0).unwrap();
        let port = probe.local_addr().unwrap().port();
        let a = bind(Some(port)).await.unwrap();
        assert_eq!(a.local_addr().unwrap().port(), port);
        let b = bind(Some(port)).await.unwrap();
        assert_eq!(b.local_addr().unwrap().port(), port, "a second program holding the port doesn't stop a scan");
    }
}
