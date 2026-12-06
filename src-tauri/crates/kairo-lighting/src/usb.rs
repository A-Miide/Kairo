//! USB DMX adapters, without any serial port: how to recognise one from its USB ids, and the bytes
//! each family takes. The server opens the port (`kairo-server/src/lighting_usb.rs`) and writes what
//! is built here, so framing is tested without hardware.
//!
//! Two families are supported:
//! - **Open**: a raw serial device (250000 baud, 8 data bits, 2 stop bits). Kairo makes the DMX break itself
//!   by holding the line low, then writes the start code and the levels. It can only send.
//! - **Pro**: an adapter with its own chip that takes framed messages over serial. A message is
//!   `0x7E`, a label, the length (two bytes, low first), the data and `0xE7`. Label 6 sends a DMX frame.

use serde::{Deserialize, Serialize};

/// Serial speed DMX needs.
pub const DMX_BAUD: u32 = 250_000;
/// The Pro family's message markers and the labels used here.
pub const START: u8 = 0x7E;
pub const END: u8 = 0xE7;
pub const LABEL_SEND_DMX: u8 = 6;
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
/// 1. A product name that says it is a Pro-type is Pro.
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


/// The bytes an Open-type adapter is sent after the break: start code 0, then the levels padded to 512.
pub fn open_frame(levels: &[u8]) -> Vec<u8> {
    let mut f = vec![0u8; 513];
    let n = levels.len().min(512);
    f[1..=n].copy_from_slice(&levels[..n]);
    f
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
    fn an_open_frame_is_start_code_levels_and_padding() {
        let f = open_frame(&[10, 20]);
        assert_eq!(f.len(), 513);
        assert_eq!(&f[..4], &[0, 10, 20, 0]);
    }

    #[test]
    fn adapters_are_recognised_by_their_names_and_ids() {
        let pro = classify(&info(0x0403, 0x6001, "Maker", "DMX USB PRO")).unwrap();
        assert_eq!(pro.family, Family::Pro);
        let open = classify(&info(0x0403, 0x6001, "FTDI", "FT232R USB UART")).unwrap();
        assert_eq!(open.family, Family::Open);
        assert_eq!(classify(&info(0x0403, 0x6001, "", "OPEN DMX USB")).unwrap().family, Family::Open);
        assert_eq!(classify(&info(0x0403, 0x6001, "Maker", "ultraDMX Micro")).unwrap().family, Family::Pro);
        assert!(classify(&info(0x1234, 0x0001, "Acme", "Phone modem")).is_none());
        assert!(classify(&info(0x0403, 0x6001, "Arduino", "Mega")).is_none(), "another maker on the same chip is left alone");
        assert!(classify(&info(0x2341, 0x0043, "Arduino", "Uno")).is_none());
    }
}
