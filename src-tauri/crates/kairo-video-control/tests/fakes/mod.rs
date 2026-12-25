//! Pretend devices on this computer: a switcher, and cameras of each kind. Each writes down what it is sent.
#![allow(dead_code)]

use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU32, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, UdpSocket};

/// What a device was sent, with when.
#[derive(Clone, Default)]
pub struct Log(Arc<Mutex<Vec<(Instant, String)>>>);

impl Log {
    pub fn add(&self, line: String) {
        self.0.lock().unwrap().push((Instant::now(), line));
    }
    pub fn all(&self) -> Vec<String> {
        self.0.lock().unwrap().iter().map(|(_, l)| l.clone()).collect()
    }
    pub fn with(&self, part: &str) -> Vec<(Instant, String)> {
        self.0.lock().unwrap().iter().filter(|(_, l)| l.contains(part)).cloned().collect()
    }
    pub fn clear(&self) {
        self.0.lock().unwrap().clear();
    }
}

pub fn hex(b: &[u8]) -> String {
    b.iter().map(|b| format!("{b:02x}")).collect()
}

/// Until `ready`, or a failed test.
pub async fn until(what: &str, mut ready: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(12);
    while !ready() {
        assert!(Instant::now() < end, "never happened: {what}");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

pub async fn pause(ms: u64) {
    tokio::time::sleep(Duration::from_millis(ms)).await;
}

// ── The switcher ───────────────────────────────────────────────────────────

/// Two M/Es, two keys and two DSKs, with the inputs the tests use. Takes program, preview and cut.
#[derive(Clone)]
pub struct Switcher {
    pub port: u16,
    pub log: Log,
    /// Says nothing at all.
    pub silent: Arc<AtomicBool>,
    pub program: Arc<AtomicU16>,
    pub preview: Arc<AtomicU16>,
    pub greeted: Arc<AtomicU32>,
    /// A change made on the switcher's own panel.
    pub panel: Arc<tokio::sync::Notify>,
}

fn command(name: &[u8; 4], d: &[u8]) -> Vec<u8> {
    [&((8 + d.len()) as u16).to_be_bytes()[..], &[0, 0], name, d].concat()
}

impl Switcher {
    pub async fn start() -> Switcher {
        let socket = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let s = Switcher {
            port: socket.local_addr().unwrap().port(),
            log: Log::default(),
            silent: Arc::default(),
            program: Arc::new(1.into()),
            preview: Arc::new(2.into()),
            greeted: Arc::default(),
            panel: Arc::default(),
        };
        tokio::spawn(s.clone().run(socket));
        s
    }

    fn buses(&self) -> Vec<u8> {
        let (p, v) = (self.program.load(SeqCst), self.preview.load(SeqCst));
        let mut tally = vec![0, 9];
        for i in 1..=9u16 {
            tally.extend(i.to_be_bytes());
            tally.push(u8::from(i == p) | u8::from(i == v) << 1);
        }
        let bus = |me: u8, i: u16| [&[me, 0][..], &i.to_be_bytes()].concat();
        [command(b"PrgI", &bus(0, p)), command(b"PrvI", &bus(0, v)), command(b"TlSr", &tally)].concat()
    }

    fn everything(&self) -> Vec<u8> {
        let mut all = Vec::new();
        for i in (1..=9).chain([3010, 10010]) {
            let mut d = u16::to_be_bytes(i).to_vec();
            d.extend(format!("Input {i}").into_bytes());
            d.resize(22, 0);
            d.extend(format!("{i}").into_bytes());
            d.resize(36, 0);
            all.extend(command(b"InPr", &d));
        }
        all.extend(self.buses());
        all.extend(command(b"PrgI", &[1, 0, 0, 1]));
        all.extend(command(b"PrvI", &[1, 0, 0, 1]));
        for (me, k) in [(0, 0), (0, 1), (1, 0)] {
            all.extend(command(b"KeOn", &[me, k, 0, 0]));
        }
        for d in 0..2 {
            all.extend(command(b"DskS", &[d, 0, 0, 0]));
        }
        all.extend(command(b"AuxS", &[4, 0, 0, 1]));
        all.extend(command(b"MPrp", &[0, 3, 1, 0, 0, 4, 0, 0, b'W', b'i', b'd', b'e']));
        all.extend(command(b"StRS", &[0, 1, 0, 0]));
        all.extend(command(b"RTMS", &[0, 0, 0, 0]));
        all.extend(command(b"InCm", &[0; 4]));
        all
    }

    async fn run(self, socket: UdpSocket) {
        let (mut client, mut id, mut seen) = (None, 0u16, 0u16);
        let mut buf = [0u8; 2048];
        let mut ping = tokio::time::interval(Duration::from_millis(500));
        let packet = |id: u16, body: &[u8]| {
            let n = 12 + body.len();
            [&[1 << 3 | (n >> 8) as u8, n as u8, 0x80, 1, 0, 0, 0, 0, 0, 0][..], &id.to_be_bytes(), body].concat()
        };
        loop {
            let mut say = Vec::new();
            tokio::select! {
                Ok((n, from)) = socket.recv_from(&mut buf) => {
                    let b = &buf[..n];
                    if self.silent.load(SeqCst) {
                        continue;
                    }
                    if b[0] >> 3 & 2 != 0 {
                        self.log.add(format!("ATEM hello {}", hex(b)));
                        self.greeted.fetch_add(1, SeqCst);
                        (client, id, seen) = (Some(from), 0, 0);
                        socket.send_to(&[2 << 3, 20, 0x53, 0xAB, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 1, 0, 0, 0, 0], from).await.unwrap();
                        say = self.everything();
                    } else if b[0] >> 3 & 1 != 0 {
                        let this = u16::from_be_bytes([b[10], b[11]]);
                        let mut ack = vec![0x10 << 3, 12, 0x80, 1, b[10], b[11]];
                        ack.resize(12, 0);
                        socket.send_to(&ack, from).await.unwrap();
                        if this > seen {
                            seen = this;
                            self.log.add(format!("ATEM {}", hex(b)));
                            let (p, v) = (self.program.load(SeqCst), self.preview.load(SeqCst));
                            let input = u16::from_be_bytes([b[22], b[23]]);
                            match &b[16..20] {
                                b"CPgI" if b[20] == 0 => self.program.store(input, SeqCst),
                                b"CPvI" if b[20] == 0 => self.preview.store(input, SeqCst),
                                b"DCut" if b[20] == 0 => { self.program.store(v, SeqCst); self.preview.store(p, SeqCst); }
                                _ => continue,
                            }
                            say = self.buses();
                        }
                    } else {
                        self.log.add(format!("ATEM ack {}", hex(b)));
                    }
                }
                () = self.panel.notified() => say = self.buses(),
                _ = ping.tick() => {}
            }
            if let Some(to) = client.filter(|_| !self.silent.load(SeqCst)) {
                id += 1;
                let _ = socket.send_to(&packet(id, &say), to).await;
            }
        }
    }
}

// ── VISCA cameras ──────────────────────────────────────────────────────────

fn nibbles(v: u16) -> [u8; 4] {
    [12, 8, 4, 0].map(|s| (v >> s & 0x0F) as u8)
}

#[derive(Clone, Default)]
pub struct Visca {
    pub port: u16,
    pub log: Log,
    /// Answers questions after this long.
    pub slow_ms: Arc<AtomicU32>,
    /// Says "no room" to this many commands.
    pub refuse: Arc<AtomicU32>,
    /// Hears, and says nothing back.
    pub mute: Arc<AtomicBool>,
    /// Says nothing back to this many commands.
    pub ignore: Arc<AtomicU32>,
    pub connections: Arc<AtomicU32>,
    pub hang_up: Arc<tokio::sync::Notify>,
}

fn spend(n: &AtomicU32) -> bool {
    n.fetch_update(SeqCst, SeqCst, |v| v.checked_sub(1)).is_ok()
}

impl Visca {
    pub fn drives(&self) -> Vec<(Instant, String)> {
        self.log.with("81010601")
    }
    pub fn zooms(&self) -> Vec<(Instant, String)> {
        self.log.with("81010407")
    }
    pub fn stopped(&self) -> bool {
        self.drives().last().is_some_and(|(_, l)| l.ends_with("0303ff"))
    }

    /// Replies, each with how long to wait first.
    fn reply(&self, m: &[u8]) -> Vec<(u64, Vec<u8>)> {
        if self.mute.load(SeqCst) {
            return Vec::new();
        }
        let slow = u64::from(self.slow_ms.load(SeqCst));
        match m[1..4] {
            [9, 6, 0x12] => vec![(slow, [&[0x90, 0x50][..], &nibbles(0x0123), &nibbles(0xFEDC), &[0xFF]].concat())],
            [9, 4, 0x47] => vec![(slow, [&[0x90, 0x50][..], &nibbles(0x2000), &[0xFF]].concat())],
            [9, 4, 0] => vec![(0, vec![0x90, 0x50, 2, 0xFF])],
            [9, ..] => Vec::new(),
            _ if spend(&self.ignore) => Vec::new(),
            _ if spend(&self.refuse) => vec![(0, vec![0x90, 0x60, 0x03, 0xFF])],
            _ => vec![(0, vec![0x90, 0x41, 0xFF]), (5, vec![0x90, 0x51, 0xFF])],
        }
    }

    pub async fn udp() -> Visca {
        let socket = Arc::new(UdpSocket::bind("127.0.0.1:0").await.unwrap());
        let cam = Visca { port: socket.local_addr().unwrap().port(), ..Visca::default() };
        let c = cam.clone();
        tokio::spawn(async move {
            let mut buf = [0u8; 256];
            while let Ok((n, from)) = socket.recv_from(&mut buf).await {
                let b = buf[..n].to_vec();
                c.log.add(format!("VISCA-UDP {}", hex(&b)));
                if b[0] != 1 {
                    if !c.mute.load(SeqCst) {
                        let _ = socket.send_to(&[2, 1, 0, 1, 0, 0, 0, 0, 1], from).await;
                    }
                    continue;
                }
                for (ms, r) in c.reply(&b[8..]) {
                    let (socket, head) = (socket.clone(), [&[1, 0x11, 0, r.len() as u8][..], &b[4..8]].concat());
                    tokio::spawn(async move {
                        pause(ms).await;
                        let _ = socket.send_to(&[head, r].concat(), from).await;
                    });
                }
            }
        });
        cam
    }

    pub async fn tcp() -> Visca {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let cam = Visca { port: listener.local_addr().unwrap().port(), ..Visca::default() };
        let c = cam.clone();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                c.connections.fetch_add(1, SeqCst);
                let (mut read, write) = stream.into_split();
                let write = Arc::new(tokio::sync::Mutex::new(write));
                let (mut held, mut buf) = (Vec::new(), [0u8; 4096]);
                loop {
                    let n = tokio::select! {
                        n = read.read(&mut buf) => n.unwrap_or(0),
                        () = c.hang_up.notified() => 0,
                    };
                    if n == 0 {
                        break;
                    }
                    held.extend_from_slice(&buf[..n]);
                    while let Some(end) = held.iter().position(|b| *b == 0xFF) {
                        let m: Vec<u8> = held.drain(..=end).collect();
                        c.log.add(format!("VISCA-TCP {}", hex(&m)));
                        for (ms, r) in c.reply(&m) {
                            let write = write.clone();
                            tokio::spawn(async move {
                                pause(ms).await;
                                let _ = write.lock().await.write_all(&r).await;
                            });
                        }
                    }
                }
            }
        });
        cam
    }
}

// ── A Canon camera ─────────────────────────────────────────────────────────

#[derive(Clone, Default)]
pub struct Canon {
    pub port: u16,
    pub log: Log,
    /// Holds back the answer to the next control request by this many milliseconds.
    pub slow_next: Arc<AtomicU32>,
    /// Has forgotten every session: each answer is an error until a new one is opened.
    pub forgot: Arc<AtomicBool>,
    pub elsewhere: Arc<AtomicBool>,
}

impl Canon {
    pub async fn start() -> Canon {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let cam = Canon { port: listener.local_addr().unwrap().port(), ..Canon::default() };
        let c = cam.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let c = c.clone();
                tokio::spawn(async move {
                    let (mut got, mut buf) = (Vec::new(), [0u8; 4096]);
                    while !got.windows(4).any(|w| w == b"\r\n\r\n") {
                        match stream.read(&mut buf).await {
                            Ok(n) if n > 0 => got.extend_from_slice(&buf[..n]),
                            _ => return,
                        }
                    }
                    let path = String::from_utf8_lossy(&got).split(' ').nth(1).unwrap().to_string();
                    c.log.add(format!("CANON {path}"));
                    let (status, body) = c.answer(&path);
                    if path.contains("control.cgi") {
                        pause(c.slow_next.swap(0, SeqCst).into()).await;
                    }
                    let _ = stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).as_bytes()).await;
                });
            }
        });
        cam
    }

    fn answer(&self, path: &str) -> (&'static str, &'static str) {
        const REFUSED: (&str, &str) = ("406 Not Acceptable", "--- WebView Livescope Http Server Error ---\nParameter Error\n");
        if path.contains("open.cgi") {
            self.forgot.store(false, SeqCst);
            return ("200 OK", "s:=abc123\n");
        }
        if self.forgot.load(SeqCst) {
            return REFUSED;
        }
        match path {
            p if p.contains("claim.cgi") && self.elsewhere.load(SeqCst) => ("200 OK", "s.control:=waiting\n"),
            p if p.contains("claim.cgi") => ("200 OK", "s.control:=enabled\n"),
            p if p.contains("item=") => ("200 OK", "c.1.pan:=-1234\nc.1.tilt==567\nc.1.zoom:=2100\n"),
            p if p.contains("info.cgi") => ("200 OK", "s.hardware:=Pretend\np.1.name.utf8:=Pulpit\np.2.name.utf8:=Dark\np.2.content.ptz:=disabled\n"),
            // A preset the camera doesn't have.
            p if p.ends_with("&p=99") => REFUSED,
            _ => ("200 OK", "OK\n"),
        }
    }

    pub fn controls(&self) -> Vec<String> {
        self.log.with("control.cgi").into_iter().map(|(_, l)| l.split_once("abc123&").unwrap().1.to_string()).collect()
    }
}
