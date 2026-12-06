//! USB DMX adapters: finding them, and sending to one.
//!
//! The bytes each family takes are built in `kairo_lighting::usb`; this opens the serial port and
//! writes them. `Link` is the port as far as this file needs it, so the output logic is tested against
//! a stand-in port (and, on Unix, a pty pair) with no adapter plugged in.
//!
//! An Open-type adapter has no chip of its own to repeat the frame, so Kairo must keep sending it
//! (`refresh`). A Pro-type adapter repeats the last frame by itself.

use std::io::{self, Write};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use kairo_lighting::usb::{self, Adapter, Family, PortInfo};

/// How long the line is held low for the DMX break and kept high after it (the standard asks for at
/// least 88 and 8 microseconds; some fixtures want a little more).
const BREAK: Duration = Duration::from_micros(120);
const MARK_AFTER_BREAK: Duration = Duration::from_micros(20);

/// A serial port, as much as this file uses.
pub trait Link: Send {
    fn write_all(&mut self, bytes: &[u8]) -> io::Result<()>;
    fn set_break(&mut self, on: bool) -> io::Result<()>;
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

fn open(port: &str, family: Family) -> Result<Output, String> {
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
    fn an_open_adapter_is_fed_all_the_time_and_a_pro_one_once_a_second() {
        assert!(refresh(Family::Open) < Duration::from_millis(100));
        assert_eq!(refresh(Family::Pro), Duration::from_secs(1));
    }

    /// A real serial interface (a pty pair), so the `serialport` calls and the framing meet each other.
    #[cfg(unix)]
    #[test]
    fn the_pro_framing_crosses_a_real_serial_interface() {
        use serialport::{SerialPort, TTYPort};
        use std::io::Read;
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
        }
        let mut out = Output::new(Box::new(Pty(master)), Family::Pro);
        out.send(&[7, 8, 9]).unwrap();
        let mut got = vec![0u8; 64];
        let n = slave.read(&mut got).unwrap();
        assert_eq!(&got[..n], &usb::pro_send(&[7, 8, 9])[..]);
    }
}
