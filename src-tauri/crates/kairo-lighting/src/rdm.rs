//! RDM (ANSI E1.20, remote device management): the few requests setup needs, to ask a light on a
//! lighting box what it is and to make it blink. Packets are built and read here; the server sends
//! them inside Art-Net (`discovery::rdm_packet`).
//!
//! A packet in Art-Net starts at the sub-start code (0x01): the 0xCC start code is left out, but the
//! checksum still counts it.

use std::fmt;

pub const SUB_START: u8 = 0x01;
const START_CODE: u8 = 0xCC;

pub const GET: u8 = 0x20;
pub const SET: u8 = 0x30;
pub const GET_RESPONSE: u8 = 0x21;
pub const SET_RESPONSE: u8 = 0x31;

pub const PID_DEVICE_INFO: u16 = 0x0060;
pub const PID_MODEL_DESCRIPTION: u16 = 0x0080;
pub const PID_DEVICE_LABEL: u16 = 0x0082;
pub const PID_DMX_START_ADDRESS: u16 = 0x00F0;
pub const PID_IDENTIFY: u16 = 0x1000;

/// Response types in the port-id byte of a reply.
pub const ACK: u8 = 0x00;

/// Longest data a message carries.
const MAX_DATA: usize = 231;

/// A device id: a 16-bit manufacturer and a 32-bit device number.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Uid {
    pub manufacturer: u16,
    pub device: u32,
}

impl Uid {
    pub fn to_bytes(self) -> [u8; 6] {
        let m = self.manufacturer.to_be_bytes();
        let d = self.device.to_be_bytes();
        [m[0], m[1], d[0], d[1], d[2], d[3]]
    }
    pub fn from_bytes(b: &[u8]) -> Option<Uid> {
        let b: &[u8; 6] = b.get(..6)?.try_into().ok()?;
        Some(Uid { manufacturer: u16::from_be_bytes([b[0], b[1]]), device: u32::from_be_bytes([b[2], b[3], b[4], b[5]]) })
    }
    /// `mmmm:dddddddd` in hex, the form kept in the setup.
    pub fn parse(s: &str) -> Option<Uid> {
        if !crate::model::valid_rdm_uid(s) { return None; }
        Some(Uid { manufacturer: u16::from_str_radix(&s[..4], 16).ok()?, device: u32::from_str_radix(&s[5..], 16).ok()? })
    }
}

impl fmt::Display for Uid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:04x}:{:08x}", self.manufacturer, self.device)
    }
}

/// A request from the controller to one device.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Message {
    pub dest: Uid,
    pub src: Uid,
    /// Transaction number: a reply carries the one it answers.
    pub tn: u8,
    /// A request's port id; in a reply, the response type (`ACK` is 0).
    pub port: u8,
    pub cc: u8,
    pub pid: u16,
    pub data: Vec<u8>,
}

fn checksum(bytes: &[u8]) -> u16 {
    bytes.iter().fold(u16::from(START_CODE), |s, b| s.wrapping_add(u16::from(*b)))
}

/// The packet as Art-Net carries it: from the sub-start code to the checksum.
pub fn encode(m: &Message) -> Vec<u8> {
    let data = &m.data[..m.data.len().min(MAX_DATA)];
    let mut p = Vec::with_capacity(25 + data.len());
    p.push(SUB_START);
    p.push((24 + data.len()) as u8); // message length: the start code (not sent here) to the end of the data
    p.extend_from_slice(&m.dest.to_bytes());
    p.extend_from_slice(&m.src.to_bytes());
    p.push(m.tn);
    p.push(m.port);
    p.push(0); // message count
    p.extend_from_slice(&[0, 0]); // the device itself, not a sub-device
    p.push(m.cc);
    p.extend_from_slice(&m.pid.to_be_bytes());
    p.push(data.len() as u8);
    p.extend_from_slice(data);
    let sum = checksum(&p);
    p.extend_from_slice(&sum.to_be_bytes());
    p
}

/// Reads a packet in the same form. `None` for anything short, cut off or with a wrong checksum.
pub fn decode(b: &[u8]) -> Option<Message> {
    if b.len() < 25 || b[0] != SUB_START { return None; }
    let len = usize::from(b[1]);
    let pdl = usize::from(b[22]);
    // The message length counts the start code, which Art-Net leaves out: the data ends one byte earlier.
    let end = len.checked_sub(1)?;
    if len != 24 + pdl || pdl > MAX_DATA || b.len() < end + 2 { return None; }
    let sum = u16::from_be_bytes([b[end], b[end + 1]]);
    if sum != checksum(&b[..end]) { return None; }
    Some(Message {
        dest: Uid::from_bytes(&b[2..8])?,
        src: Uid::from_bytes(&b[8..14])?,
        tn: b[14],
        port: b[15],
        cc: b[19],
        pid: u16::from_be_bytes([b[20], b[21]]),
        data: b[23..23 + pdl].to_vec(),
    })
}

/// What a light says about itself (DEVICE_INFO): how many channels it takes and where it listens.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DeviceInfo {
    pub footprint: u16,
    pub start_address: u16,
}

pub fn parse_device_info(data: &[u8]) -> Option<DeviceInfo> {
    if data.len() < 19 { return None; }
    Some(DeviceInfo { footprint: u16::from_be_bytes([data[10], data[11]]), start_address: u16::from_be_bytes([data[14], data[15]]) })
}

/// A text answer (model name, label): printable ASCII only, at most 32 characters.
pub fn parse_text(data: &[u8]) -> String {
    data.iter().take_while(|b| **b != 0).filter(|b| (0x20..0x7f).contains(*b)).take(32).map(|b| *b as char).collect::<String>().trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    const US: Uid = Uid { manufacturer: 0x7ff0, device: 1 };
    const LIGHT: Uid = Uid { manufacturer: 0x4a50, device: 0x1234_5678 };

    fn get(pid: u16) -> Message {
        Message { dest: LIGHT, src: US, tn: 9, port: 1, cc: GET, pid, data: vec![] }
    }

    #[test]
    fn a_get_request_has_the_documented_layout() {
        let p = encode(&get(PID_DEVICE_INFO));
        assert_eq!(p.len(), 25, "23 bytes, then the checksum");
        assert_eq!(&p[..2], &[0x01, 24], "sub-start code, then 24 bytes from the start code to the end of the data");
        assert_eq!(&p[2..8], &[0x4a, 0x50, 0x12, 0x34, 0x56, 0x78], "destination");
        assert_eq!(&p[8..14], &[0x7f, 0xf0, 0, 0, 0, 1], "source");
        assert_eq!((p[14], p[15], p[16]), (9, 1, 0), "transaction, port id, message count");
        assert_eq!(&p[17..19], &[0, 0], "sub-device");
        assert_eq!((p[19], &p[20..22], p[22]), (GET, &[0x00, 0x60][..], 0), "command class, parameter, no data");
        let sum: u32 = 0xCC + p[..23].iter().map(|b| u32::from(*b)).sum::<u32>();
        assert_eq!(&p[23..], &(sum as u16).to_be_bytes(), "the checksum counts the start code too");
    }

    #[test]
    fn packets_read_back_and_bad_ones_are_refused() {
        let m = Message { dest: LIGHT, src: US, tn: 3, port: 1, cc: SET, pid: PID_IDENTIFY, data: vec![1] };
        let p = encode(&m);
        assert_eq!(decode(&p), Some(m));
        let mut bad = p.clone();
        bad[5] ^= 1;
        assert_eq!(decode(&bad), None, "checksum");
        assert_eq!(decode(&p[..p.len() - 1]), None, "cut off");
        assert_eq!(decode(&[]), None);
        let mut long = p.clone();
        long[22] = 200;
        assert_eq!(decode(&long), None, "length that disagrees");
    }

    #[test]
    fn ids_print_and_parse_the_same_way() {
        assert_eq!(LIGHT.to_string(), "4a50:12345678");
        assert_eq!(Uid::parse("4a50:12345678"), Some(LIGHT));
        assert_eq!(Uid::parse("4a50-12345678"), None);
        assert_eq!(Uid::parse("zzzz:12345678"), None);
        assert_eq!(Uid::from_bytes(&LIGHT.to_bytes()), Some(LIGHT));
    }

    #[test]
    fn device_info_and_text_are_read() {
        let mut d = vec![0u8; 19];
        d[10..12].copy_from_slice(&4u16.to_be_bytes());
        d[14..16].copy_from_slice(&101u16.to_be_bytes());
        assert_eq!(parse_device_info(&d), Some(DeviceInfo { footprint: 4, start_address: 101 }));
        assert_eq!(parse_device_info(&d[..18]), None);
        assert_eq!(parse_text(b"Par RGBW\0\0junk"), "Par RGBW");
        assert_eq!(parse_text(&[0x41, 0x07, 0x42]), "AB", "control characters are dropped");
    }
}
