//! USB DMX adapters, without any serial port: how to recognise one from its USB ids, and the bytes
//! each family takes. The server opens the port (`kairo-server/src/lighting_usb.rs`) and writes what
//! is built here, so framing is tested without hardware.
//!
//! Two families are supported:
//! - **Open**: a raw serial device (250000 baud, 8 data bits, 2 stop bits). Kairo makes the DMX break itself
//!   by holding the line low, then writes the start code and the levels. It can only send.
//! - **Pro**: an adapter with its own chip that takes framed messages over serial. A message is
//!   `0x7E`, a label, the length (two bytes, low first), the data and `0xE7`. Label 6 sends a DMX
//!   frame; label 8 asks it to report what arrives on its input, which comes back as label 5.

use serde::{Deserialize, Serialize};

/// Serial speed DMX needs.
pub const DMX_BAUD: u32 = 250_000;
/// The Pro family's message markers and the labels used here.
pub const START: u8 = 0x7E;
pub const END: u8 = 0xE7;
pub const LABEL_RECEIVED: u8 = 5;
pub const LABEL_SEND_DMX: u8 = 6;
pub const LABEL_RECEIVE_MODE: u8 = 8;
/// A DMX frame is a start code and up to 512 levels.
pub const MAX_DATA: usize = 513;
/// The shortest frame the Pro family takes (start code and 24 levels).
pub const MIN_DATA: usize = 25;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Family {
    #[default]
    Open,
    Pro,
}

impl Family {
    /// Only the Pro family can listen to a desk.
    pub fn can_receive(self) -> bool {
        self == Family::Pro
    }
}

/// An adapter recognised from a serial port's USB details.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Adapter {
    pub port: String,
    pub name: String,
    pub family: Family,
}

/// What the system says about a serial port.
#[derive(Clone, Debug, Default)]
pub struct PortInfo {
    pub port: String,
    pub vid: u16,
    pub pid: u16,
    pub manufacturer: String,
    pub product: String,
}

const FTDI: u16 = 0x0403;

/// Names the adapter on a port, or `None` when it is not one we recognise. The common adapters
/// share one chip maker's ids, so the product name decides the family, in this order:
/// 1. A product name that says it is a Pro-type (a "DMX USB PRO", an "ultraDMX", a "DMXking") is Pro.
/// 2. An Open-type's name ("OPEN DMX") or a bare FTDI serial chip (its default name) is Open.
/// 3. Anything else is not offered.
pub fn classify(p: &PortInfo) -> Option<Adapter> {
    let product = p.product.to_lowercase();
    let maker = p.manufacturer.to_lowercase();
    let pro = ["dmx usb pro", "usb pro", "ultradmx", "dmxking", "dmx512 pro"].iter().any(|k| product.contains(k));
    let open = product.contains("open dmx") || product.contains("opendmx");
    let (family, name) = match (p.vid, pro, open) {
        (_, true, _) => (Family::Pro, "USB DMX adapter (Pro type)"),
        (_, _, true) => (Family::Open, "USB DMX adapter (Open type)"),
        // The bare FTDI chip with its default name: how an Open-type adapter shows up on most computers.
        (FTDI, _, _) if p.pid == 0x6001 && (product.contains("ft232r") || product.is_empty()) && (maker.is_empty() || maker.contains("ftdi")) => (Family::Open, "USB DMX adapter (Open type)"),
        _ => return None,
    };
    Some(Adapter { port: p.port.clone(), name: name.into(), family })
}

/// One Pro-family message.
pub fn pro_message(label: u8, data: &[u8]) -> Vec<u8> {
    let n = data.len().min(MAX_DATA);
    let mut m = Vec::with_capacity(n + 5);
    m.extend_from_slice(&[START, label, (n & 0xFF) as u8, (n >> 8) as u8]);
    m.extend_from_slice(&data[..n]);
    m.push(END);
    m
}

/// The message that sends one universe: start code 0 then the levels, padded to the shortest the adapter takes.
pub fn pro_send(levels: &[u8]) -> Vec<u8> {
    let mut data = Vec::with_capacity(MAX_DATA);
    data.push(0);
    data.extend_from_slice(&levels[..levels.len().min(512)]);
    if data.len() < MIN_DATA {
        data.resize(MIN_DATA, 0);
    }
    pro_message(LABEL_SEND_DMX, &data)
}

/// The message that asks the adapter to report every frame it receives (`on_change` false) or only changes.
pub fn pro_listen(on_change: bool) -> Vec<u8> {
    pro_message(LABEL_RECEIVE_MODE, &[u8::from(on_change)])
}

/// The bytes an Open-type adapter is sent after the break: start code 0, then the levels padded to 512.
pub fn open_frame(levels: &[u8]) -> Vec<u8> {
    let mut f = vec![0u8; 513];
    let n = levels.len().min(512);
    f[1..=n].copy_from_slice(&levels[..n]);
    f
}

/// Reads Pro-family messages out of a stream of bytes that may arrive in any pieces.
#[derive(Default)]
pub struct ProReader {
    buf: Vec<u8>,
}

impl ProReader {
    /// Adds bytes and returns every message now complete, as (label, data). Bytes before a start marker
    /// are dropped; a message that doesn't end with the end marker is dropped.
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<(u8, Vec<u8>)> {
        self.buf.extend_from_slice(bytes);
        let mut out = Vec::new();
        loop {
            let Some(s) = self.buf.iter().position(|b| *b == START) else {
                self.buf.clear();
                break;
            };
            self.buf.drain(..s);
            if self.buf.len() < 4 { break; }
            let n = self.buf[2] as usize | (self.buf[3] as usize) << 8;
            if n > MAX_DATA + 1 {
                self.buf.drain(..1);
                continue;
            }
            if self.buf.len() < n + 5 { break; }
            if self.buf[n + 4] == END {
                out.push((self.buf[1], self.buf[4..4 + n].to_vec()));
                self.buf.drain(..n + 5);
            } else {
                self.buf.drain(..1);
            }
        }
        out
    }
}

/// The 512 levels in a received-frame message (label 5): a status byte, a start code, then the levels.
/// `None` for a frame with an error status or another start code (text, RDM).
pub fn received_levels(data: &[u8]) -> Option<Vec<u8>> {
    let (&status, rest) = data.split_first()?;
    let (&code, levels) = rest.split_first()?;
    if status != 0 || code != 0 { return None; }
    let mut out = levels.to_vec();
    out.resize(512, 0);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(vid: u16, pid: u16, maker: &str, product: &str) -> PortInfo {
        PortInfo { port: "/dev/x".into(), vid, pid, manufacturer: maker.into(), product: product.into() }
    }

    #[test]
    fn a_pro_message_is_framed_with_its_length_low_byte_first() {
        assert_eq!(pro_message(6, &[1, 2, 3]), vec![0x7E, 6, 3, 0, 1, 2, 3, 0xE7]);
        let big = pro_message(6, &[7; 513]);
        assert_eq!(&big[..4], &[0x7E, 6, 0x01, 0x02], "513 is 0x0201");
        assert_eq!(*big.last().unwrap(), 0xE7);
        assert_eq!(pro_message(6, &[0; 600]).len(), 513 + 5, "more than a frame is cut");
    }

    #[test]
    fn a_universe_goes_out_as_label_six_with_a_zero_start_code() {
        let m = pro_send(&[255, 128]);
        assert_eq!(&m[..4], &[0x7E, 6, 25, 0], "padded to the 25 bytes the adapter wants");
        assert_eq!(&m[4..7], &[0, 255, 128]);
        assert_eq!(pro_send(&[9; 512]).len(), 513 + 5);
        assert_eq!(pro_send(&[9; 900]).len(), 513 + 5, "never more than 512 levels");
    }

    #[test]
    fn listening_is_label_eight() {
        assert_eq!(pro_listen(false), vec![0x7E, 8, 1, 0, 0, 0xE7]);
        assert_eq!(pro_listen(true), vec![0x7E, 8, 1, 0, 1, 0xE7]);
    }

    #[test]
    fn an_open_frame_is_start_code_levels_and_padding() {
        let f = open_frame(&[10, 20]);
        assert_eq!(f.len(), 513);
        assert_eq!(&f[..4], &[0, 10, 20, 0]);
    }

    #[test]
    fn the_reader_finds_messages_across_pieces_and_skips_noise() {
        let mut r = ProReader::default();
        let mut stream = vec![1, 2, 3];
        stream.extend(pro_message(5, &[0, 0, 9, 8]));
        stream.extend(pro_message(9, &[1]));
        let (a, b) = stream.split_at(7);
        assert!(r.feed(a).is_empty());
        let got = r.feed(b);
        assert_eq!(got, vec![(5, vec![0, 0, 9, 8]), (9, vec![1])]);
        assert!(r.feed(&[0x7E, 5, 255, 255, 1]).is_empty(), "an impossible length is not waited for");
        assert_eq!(r.feed(&pro_message(5, &[0, 0, 1])), vec![(5, vec![0, 0, 1])], "and the reader recovers");
    }

    #[test]
    fn a_received_frame_gives_512_levels_or_nothing() {
        let mut data = vec![0, 0, 5, 6];
        assert_eq!(&received_levels(&data).unwrap()[..3], &[5, 6, 0]);
        assert_eq!(received_levels(&data).unwrap().len(), 512);
        data[0] = 1;
        assert_eq!(received_levels(&data), None, "a frame the adapter flagged is not used");
        assert_eq!(received_levels(&[0, 0xCC, 1]), None, "another start code is not levels");
        assert_eq!(received_levels(&[]), None);
    }

    #[test]
    fn adapters_are_recognised_by_their_names_and_ids() {
        let pro = classify(&info(0x0403, 0x6001, "ENTTEC", "DMX USB PRO")).unwrap();
        assert_eq!(pro.family, Family::Pro);
        let open = classify(&info(0x0403, 0x6001, "FTDI", "FT232R USB UART")).unwrap();
        assert_eq!(open.family, Family::Open);
        assert_eq!(classify(&info(0x0403, 0x6001, "", "OPEN DMX USB")).unwrap().family, Family::Open);
        assert_eq!(classify(&info(0x0403, 0x6001, "DMXking.com", "ultraDMX Micro")).unwrap().family, Family::Pro);
        assert!(classify(&info(0x1234, 0x0001, "Acme", "Phone modem")).is_none());
        assert!(classify(&info(0x0403, 0x6001, "Arduino", "Mega")).is_none(), "another maker on the same chip is left alone");
        assert!(classify(&info(0x2341, 0x0043, "Arduino", "Uno")).is_none());
        assert!(Family::Pro.can_receive() && !Family::Open.can_receive());
    }
}
