//! USB DMX adapters: finding them, and sending to (and listening through) one.
//!
//! The bytes each family takes are built in `kairo_lighting::usb`; this opens the serial port and
//! writes them. `Link` is the port as far as this file needs it, so the output logic is tested against
//! a stand-in port (and, on Unix, a pty pair) with no adapter plugged in.
//!
//! An Open-type adapter has no chip of its own to repeat the frame, so Kairo must keep sending it
//! (`refresh`). A Pro-type adapter repeats the last frame by itself.

use std::io::{self, Read, Write};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use kairo_lighting::usb::{self, Adapter, Family, PortInfo, ProReader};

/// How long the line is held low for the DMX break and kept high after it (the standard asks for at
/// least 88 and 8 microseconds; some fixtures want a little more).
const BREAK: Duration = Duration::from_micros(120);
const MARK_AFTER_BREAK: Duration = Duration::from_micros(20);
/// How long Capture waits for the desk.
pub const LISTEN_FOR: Duration = Duration::from_secs(3);

/// A serial port, as much as this file uses.
pub trait Link: Send {
    fn write_all(&mut self, bytes: &[u8]) -> io::Result<()>;
    fn set_break(&mut self, on: bool) -> io::Result<()>;
    /// Reads what has arrived; `Ok(0)` or a timeout error when nothing has.
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize>;
}

struct Serial(Box<dyn serialport::SerialPort>);

impl Link for Serial {
    fn write_all(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.0.write_all(bytes)?;
        self.0.flush()
    }
    fn set_break(&mut self, on: bool) -> io::Result<()> {
        let r = if on { self.0.set_break() } else { self.0.clear_break() };
        r.map_err(io::Error::other)
    }
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.0.read(buf)
    }
}

/// Waits a very short time precisely; a sleep is far too coarse for a break.
fn spin(d: Duration) {
    let t = Instant::now();
    while t.elapsed() < d {
        std::hint::spin_loop();
    }
}

/// An open adapter.
pub struct Output {
    link: Box<dyn Link>,
    family: Family,
}

impl Output {
    pub fn new(link: Box<dyn Link>, family: Family) -> Output {
        Output { link, family }
    }

    pub fn family(&self) -> Family {
        self.family
    }

    /// Sends one universe's levels (up to 512).
    pub fn send(&mut self, levels: &[u8]) -> Result<(), String> {
        let e = |e: io::Error| format!("The USB adapter didn't take the levels: {e}");
        match self.family {
            Family::Pro => self.link.write_all(&usb::pro_send(levels)).map_err(e),
            Family::Open => {
                self.link.set_break(true).map_err(e)?;
                spin(BREAK);
                self.link.set_break(false).map_err(e)?;
                spin(MARK_AFTER_BREAK);
                self.link.write_all(&usb::open_frame(levels)).map_err(e)
            }
        }
    }

    /// Listens for the desk: the 512 levels of the first frame that arrives within `within`.
    pub fn capture(&mut self, within: Duration) -> Result<Vec<u8>, String> {
        if !self.family.can_receive() {
            return Err("This adapter can only send, not listen. A Pro-type adapter can listen.".into());
        }
        let e = |e: io::Error| format!("The USB adapter didn't answer: {e}");
        self.link.write_all(&usb::pro_listen(false)).map_err(e)?;
        let mut reader = ProReader::default();
        let mut buf = [0u8; 1024];
        let end = Instant::now() + within;
        while Instant::now() < end {
            let n = match self.link.read(&mut buf) {
                Ok(n) => n,
                Err(e) if matches!(e.kind(), io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock) => 0,
                Err(err) => return Err(e(err)),
            };
            for (label, data) in reader.feed(&buf[..n]) {
                if label == usb::LABEL_RECEIVED {
                    if let Some(levels) = usb::received_levels(&data) {
                        return Ok(levels);
                    }
                }
            }
            if n == 0 {
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        Err("Nothing came from the desk. Check its cable is in the adapter's input socket and the desk is on.".into())
    }
}

// ── Finding adapters ─────────────────────────────────────────────────────

/// The adapters on this computer. A port that is the same device under two names (macOS lists a
/// `tty.` and a `cu.` twin) is listed once, as the `cu.` one, the one to send on.
pub fn find() -> Vec<Adapter> {
    let ports = serialport::available_ports().unwrap_or_default();
    let mut out: Vec<Adapter> = Vec::new();
    for p in &ports {
        let serialport::SerialPortType::UsbPort(u) = &p.port_type else { continue };
        let info = PortInfo { port: p.port_name.clone(), vid: u.vid, pid: u.pid, manufacturer: u.manufacturer.clone().unwrap_or_default(), product: u.product.clone().unwrap_or_default() };
        if let Some(a) = usb::classify(&info) {
            out.push(a);
        }
    }
    let all: Vec<String> = out.iter().map(|a| a.port.clone()).collect();
    out.retain(|a| match a.port.strip_prefix("/dev/tty.") {
        Some(rest) => !all.contains(&format!("/dev/cu.{rest}")),
        None => true,
    });
    out
}

/// True when `port` is a serial port the system lists (any kind), so a name from the page can't point anywhere else.
pub fn is_listed(port: &str) -> bool {
    serialport::available_ports().map(|l| l.iter().any(|p| p.port_name == port)).unwrap_or(false)
}

/// A stand-in desk for trying Learn from my desk with no adapter: in debug builds the port named
/// `kairo-test-desk` answers a listen request with one canned frame (blue, orange and a dimmer at 200 on
/// the first channels). Release builds have no such port.
#[cfg(debug_assertions)]
pub const TEST_DESK: &str = "kairo-test-desk";

#[cfg(debug_assertions)]
#[derive(Default)]
struct TestDesk {
    pending: Vec<u8>,
}

#[cfg(debug_assertions)]
impl Link for TestDesk {
    fn write_all(&mut self, bytes: &[u8]) -> io::Result<()> {
        if bytes.get(1) == Some(&usb::LABEL_RECEIVE_MODE) {
            let mut frame = vec![0u8, 0, 0, 0, 255, 255, 100, 0, 200];
            frame.resize(2 + 512, 0);
            self.pending = usb::pro_message(usb::LABEL_RECEIVED, &frame);
        }
        Ok(())
    }
    fn set_break(&mut self, _: bool) -> io::Result<()> {
        Ok(())
    }
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.pending.len().min(buf.len());
        buf[..n].copy_from_slice(&self.pending[..n]);
        self.pending.drain(..n);
        Ok(n)
    }
}

fn open(port: &str, family: Family) -> Result<Output, String> {
    #[cfg(debug_assertions)]
    if port == TEST_DESK {
        return Ok(Output::new(Box::new(TestDesk::default()), family));
    }
    use serialport::{DataBits, Parity, StopBits};
    let (baud, stop) = match family {
        Family::Open => (usb::DMX_BAUD, StopBits::Two),
        // The Pro family ignores the speed; this is its documented default.
        Family::Pro => (57_600, StopBits::One),
    };
    let p = serialport::new(port, baud)
        .data_bits(DataBits::Eight)
        .parity(Parity::None)
        .stop_bits(stop)
        .timeout(Duration::from_millis(50))
        .open()
        .map_err(|e| format!("Couldn't open the USB adapter ({port}): {e}"))?;
    Ok(Output::new(Box::new(Serial(p)), family))
}

// ── The adapter in use ───────────────────────────────────────────────────

struct Held {
    port: String,
    out: Output,
}

static HELD: Mutex<Option<Held>> = Mutex::new(None);

/// Runs `f` on the adapter for `port`, opening it first (or again, when the port or family changed).
/// A failure closes it, so the next call opens it afresh (an adapter that was unplugged and plugged back in).
pub fn with_output<T>(port: &str, family: Family, f: impl FnOnce(&mut Output) -> Result<T, String>) -> Result<T, String> {
    let mut g = crate::util::lock(&HELD);
    if !g.as_ref().is_some_and(|h| h.port == port && h.out.family() == family) {
        *g = None;
        *g = Some(Held { port: port.into(), out: open(port, family)? });
    }
    let r = f(&mut g.as_mut().unwrap().out);
    if r.is_err() {
        *g = None;
    }
    r
}

/// Lets go of the adapter (when output moves elsewhere), so another program can use it.
pub fn release() {
    *crate::util::lock(&HELD) = None;
}

/// How often the levels are sent again with nothing changing: an Open-type adapter must be fed all the time.
pub fn refresh(family: Family) -> Duration {
    match family {
        Family::Open => Duration::from_millis(33),
        Family::Pro => Duration::from_secs(1),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex as M};

    #[derive(Clone, Debug, PartialEq)]
    enum Ev {
        Break(bool),
        Write(Vec<u8>),
    }

    #[derive(Clone, Default)]
    struct Fake {
        events: Arc<M<Vec<Ev>>>,
        incoming: Arc<M<Vec<u8>>>,
        fail_writes: bool,
    }

    impl Link for Fake {
        fn write_all(&mut self, b: &[u8]) -> io::Result<()> {
            if self.fail_writes { return Err(io::Error::other("unplugged")); }
            self.events.lock().unwrap().push(Ev::Write(b.to_vec()));
            Ok(())
        }
        fn set_break(&mut self, on: bool) -> io::Result<()> {
            self.events.lock().unwrap().push(Ev::Break(on));
            Ok(())
        }
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let mut inc = self.incoming.lock().unwrap();
            let n = inc.len().min(buf.len());
            buf[..n].copy_from_slice(&inc[..n]);
            inc.drain(..n);
            Ok(n)
        }
    }

    #[test]
    fn an_open_adapter_gets_a_break_then_the_start_code_and_levels() {
        let f = Fake::default();
        let mut o = Output::new(Box::new(f.clone()), Family::Open);
        o.send(&[255, 0, 128]).unwrap();
        let ev = f.events.lock().unwrap().clone();
        assert_eq!(ev.len(), 3);
        assert_eq!(&ev[..2], &[Ev::Break(true), Ev::Break(false)], "line low, then high, before any data");
        let Ev::Write(w) = &ev[2] else { panic!("data last") };
        assert_eq!((w.len(), &w[..5]), (513, &[0u8, 255, 0, 128, 0][..]));
    }

    #[test]
    fn a_pro_adapter_gets_one_framed_message_and_no_break() {
        let f = Fake::default();
        let mut o = Output::new(Box::new(f.clone()), Family::Pro);
        o.send(&[1, 2, 3]).unwrap();
        assert_eq!(f.events.lock().unwrap().clone(), vec![Ev::Write(usb::pro_send(&[1, 2, 3]))]);
    }

    #[test]
    fn a_write_that_fails_says_so_in_plain_words() {
        let mut o = Output::new(Box::new(Fake { fail_writes: true, ..Fake::default() }), Family::Pro);
        let e = o.send(&[1]).unwrap_err();
        assert!(e.starts_with("The USB adapter didn't take the levels"), "{e}");
    }

    #[test]
    fn capture_asks_the_adapter_to_listen_and_returns_the_levels_it_reports() {
        let f = Fake::default();
        let mut frame = vec![0u8, 0, 10, 20, 30];
        frame.resize(2 + 512, 0);
        let mut stream = usb::pro_message(usb::LABEL_RECEIVED, &[1, 0, 9]); // flagged: skipped
        stream.extend(usb::pro_message(usb::LABEL_RECEIVED, &frame));
        *f.incoming.lock().unwrap() = stream;
        let mut o = Output::new(Box::new(f.clone()), Family::Pro);
        let levels = o.capture(Duration::from_secs(1)).unwrap();
        assert_eq!((levels.len(), &levels[..4]), (512, &[10u8, 20, 30, 0][..]));
        assert_eq!(f.events.lock().unwrap()[0], Ev::Write(usb::pro_listen(false)));
    }

    #[test]
    fn what_the_fake_desk_sends_becomes_a_look_for_the_lights_at_those_addresses() {
        use kairo_lighting::{capture, Config, Fixture, FixtureKind};
        let f = Fake::default();
        let mut frame = vec![0u8, 0, 255, 128, 0];
        frame.resize(2 + 512, 0);
        *f.incoming.lock().unwrap() = usb::pro_message(usb::LABEL_RECEIVED, &frame);
        let levels = Output::new(Box::new(f), Family::Pro).capture(Duration::from_secs(1)).unwrap();
        let cfg = Config { fixtures: vec![Fixture { id: "wash".into(), name: "Wash".into(), kind: FixtureKind::Rgb, universe: 1, address: 1, group: String::new(), x: 0.5, y: 0.5, z: 0.7, profile: None, model: String::new(), placed: true, rdm: None }], ..Config::default() };
        let look = capture::look_from_levels(&cfg, 1, &levels, "look-1", "From the desk").unwrap();
        assert_eq!((look.levels[0].level, look.levels[0].color.as_str()), (100, "#ff8000"));
    }

    #[test]
    fn capture_times_out_when_the_desk_is_silent_and_an_open_adapter_cannot_listen() {
        let mut o = Output::new(Box::new(Fake::default()), Family::Pro);
        assert!(o.capture(Duration::from_millis(60)).unwrap_err().contains("Nothing came from the desk"));
        let mut open = Output::new(Box::new(Fake::default()), Family::Open);
        assert!(open.capture(Duration::from_millis(60)).unwrap_err().contains("can only send"));
    }

    #[test]
    fn an_open_adapter_is_fed_all_the_time_and_a_pro_one_once_a_second() {
        assert!(refresh(Family::Open) < Duration::from_millis(100));
        assert_eq!(refresh(Family::Pro), Duration::from_secs(1));
    }

    /// A real serial interface (a pty pair), so the `serialport` calls and the framing meet each other.
    #[cfg(unix)]
    #[test]
    fn the_pro_framing_crosses_a_real_serial_interface() {
        use serialport::{SerialPort, TTYPort};
        let (mut master, mut slave) = TTYPort::pair().expect("a pty pair");
        master.set_timeout(Duration::from_millis(200)).unwrap();
        slave.set_timeout(Duration::from_millis(200)).unwrap();
        // A pty has no wire to drain, and waiting for its other end to read would block: no flush here.
        struct Pty(TTYPort);
        impl Link for Pty {
            fn write_all(&mut self, b: &[u8]) -> io::Result<()> {
                Write::write_all(&mut self.0, b)
            }
            fn set_break(&mut self, _: bool) -> io::Result<()> {
                Ok(())
            }
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                Read::read(&mut self.0, buf)
            }
        }
        let mut out = Output::new(Box::new(Pty(master)), Family::Pro);
        out.send(&[7, 8, 9]).unwrap();
        let mut got = vec![0u8; 64];
        let n = slave.read(&mut got).unwrap();
        assert_eq!(&got[..n], &usb::pro_send(&[7, 8, 9])[..]);
        // And the other way: the "adapter" reports a frame; the output reads it.
        let mut frame = vec![0u8, 0, 42];
        frame.resize(2 + 512, 0);
        slave.write_all(&usb::pro_message(usb::LABEL_RECEIVED, &frame)).unwrap();
        let levels = out.capture(Duration::from_secs(1)).unwrap();
        assert_eq!(levels[0], 42);
    }
}
