//! Art-Net 4 packets for finding lighting boxes and the lights behind them: ArtPoll and its reply,
//! the table of devices (ArtTodControl, ArtTodRequest, ArtTodData) and ArtRdm, which carries an RDM
//! packet to one light. Only the bytes: the server sends and listens (`kairo-server/src/discovery.rs`).
//!
//! The builders for a reply and a table exist so a stand-in box can be written in the tests; no real
//! hardware has answered these yet.

use std::net::Ipv4Addr;

use crate::rdm::Uid;

const ID: &[u8; 8] = b"Art-Net\0";
const OP_POLL: u16 = 0x2000;
const OP_POLL_REPLY: u16 = 0x2100;
const OP_TOD_REQUEST: u16 = 0x8000;
const OP_TOD_DATA: u16 = 0x8100;
const OP_TOD_CONTROL: u16 = 0x8200;
const OP_RDM: u16 = 0x8300;
const VERSION: [u8; 2] = [0, 14];

pub const OPCODE_POLL: u16 = OP_POLL;
pub const OPCODE_POLL_REPLY: u16 = OP_POLL_REPLY;
pub const OPCODE_TOD_REQUEST: u16 = OP_TOD_REQUEST;
pub const OPCODE_TOD_DATA: u16 = OP_TOD_DATA;
pub const OPCODE_TOD_CONTROL: u16 = OP_TOD_CONTROL;
pub const OPCODE_RDM: u16 = OP_RDM;

/// Most universes (ports) one reply lists.
const PORTS: usize = 4;
const POLL_REPLY_LEN: usize = 239;

/// The Art-Net opcode of a packet, or `None` if it isn't one.
pub fn opcode(p: &[u8]) -> Option<u16> {
    if p.len() < 10 || &p[..8] != ID { return None; }
    Some(u16::from_le_bytes([p[8], p[9]]))
}

fn header(op: u16, len: usize) -> Vec<u8> {
    let mut p = Vec::with_capacity(len);
    p.extend_from_slice(ID);
    p.extend_from_slice(&op.to_le_bytes());
    p
}

/// ArtPoll: "who is there?". Boxes answer with an ArtPollReply.
pub fn poll() -> Vec<u8> {
    let mut p = header(OP_POLL, 14);
    p.extend_from_slice(&VERSION);
    p.push(0); // talk to me: reply to this poll only
    p.push(0); // priority
    p
}

/// A box, as it says in its ArtPollReply.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Node {
    pub ip: Ipv4Addr,
    /// The short name; the long name when that is all it gave.
    pub name: String,
    pub mac: [u8; 6],
    /// The Port-Addresses (0-based) it outputs to, one per output port.
    pub outputs: Vec<u16>,
}

fn text(b: &[u8]) -> String {
    b.iter().take_while(|c| **c != 0).filter(|c| (0x20..0x7f).contains(*c)).map(|c| *c as char).collect::<String>().trim().to_string()
}

/// Reads an ArtPollReply. `None` for anything that isn't one.
pub fn parse_poll_reply(p: &[u8]) -> Option<Node> {
    if opcode(p)? != OP_POLL_REPLY || p.len() < 207 { return None; }
    let (net, sub) = (u16::from(p[18] & 0x7f), u16::from(p[19] & 0x0f));
    let ports = usize::from(u16::from_be_bytes([p[172], p[173]])).min(PORTS);
    let outputs = (0..ports).filter(|i| p[174 + i] & 0x80 != 0).map(|i| (net << 8) | (sub << 4) | u16::from(p[190 + i] & 0x0f)).collect();
    let short = text(&p[26..44]);
    let name = if short.is_empty() { text(&p[44..108]) } else { short };
    let mut mac = [0u8; 6];
    mac.copy_from_slice(&p[201..207]);
    Some(Node { ip: Ipv4Addr::new(p[10], p[11], p[12], p[13]), name, mac, outputs })
}

/// An ArtPollReply, as a box would send it: for a stand-in box in tests.
pub fn poll_reply(node: &Node) -> Vec<u8> {
    let mut p = header(OP_POLL_REPLY, POLL_REPLY_LEN);
    p.extend_from_slice(&node.ip.octets());
    p.extend_from_slice(&0x1936u16.to_le_bytes());
    p.resize(POLL_REPLY_LEN, 0);
    let first = node.outputs.first().copied().unwrap_or(0);
    p[18] = (first >> 8) as u8 & 0x7f;
    p[19] = (first >> 4) as u8 & 0x0f;
    for (i, b) in node.name.bytes().take(17).enumerate() { p[26 + i] = b; }
    for (i, b) in node.name.bytes().take(63).enumerate() { p[44 + i] = b; }
    let n = node.outputs.len().min(PORTS);
    p[173] = n as u8;
    for (i, pa) in node.outputs.iter().take(n).enumerate() {
        p[174 + i] = 0x80; // outputs DMX from the network
        p[190 + i] = (*pa & 0x0f) as u8;
    }
    p[201..207].copy_from_slice(&node.mac);
    p
}

/// ArtTodControl: "look for lights again" on these Port-Addresses.
pub fn tod_flush(port_address: u16) -> Vec<u8> {
    let mut p = header(OP_TOD_CONTROL, 24);
    p.extend_from_slice(&VERSION);
    p.extend_from_slice(&[0; 2 + 7]); // fillers and spare
    p.push((port_address >> 8) as u8);
    p.push(0x01); // flush: discover again
    p.push(port_address as u8);
    p
}

/// ArtTodRequest: "list the lights on these Port-Addresses" (all of them on the box's ports).
pub fn tod_request(port_addresses: &[u16]) -> Vec<u8> {
    let net = port_addresses.first().map_or(0, |a| (a >> 8) as u8);
    let list: Vec<u8> = port_addresses.iter().filter(|a| (*a >> 8) as u8 == net).take(32).map(|a| *a as u8).collect();
    let mut p = header(OP_TOD_REQUEST, 56);
    p.extend_from_slice(&VERSION);
    p.extend_from_slice(&[0; 2 + 7]);
    p.push(net);
    p.push(0); // all of the table
    p.push(list.len() as u8);
    p.extend_from_slice(&list);
    p.resize(56, 0);
    p
}

/// One Port-Address's table of lights, in one or more packets.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tod {
    pub port_address: u16,
    pub total: u16,
    pub uids: Vec<Uid>,
}

pub fn parse_tod(p: &[u8]) -> Option<Tod> {
    if opcode(p)? != OP_TOD_DATA || p.len() < 28 { return None; }
    let count = usize::from(p[27]);
    let list = p.get(28..28 + count * 6)?;
    Some(Tod { port_address: (u16::from(p[21] & 0x7f) << 8) | u16::from(p[23]), total: u16::from_be_bytes([p[24], p[25]]), uids: list.chunks(6).filter_map(Uid::from_bytes).collect() })
}

/// ArtTodData, as a box would send it: for a stand-in box in tests.
pub fn tod_data(t: &Tod) -> Vec<u8> {
    let mut p = header(OP_TOD_DATA, 28);
    p.extend_from_slice(&VERSION);
    p.extend_from_slice(&[1, 1]); // RDM version, port
    p.extend_from_slice(&[0; 6]);
    p.push(0); // bind index
    p.push((t.port_address >> 8) as u8);
    p.push(0); // full table
    p.push(t.port_address as u8);
    p.extend_from_slice(&t.total.to_be_bytes());
    p.push(0); // block
    p.push(t.uids.len().min(200) as u8);
    for u in t.uids.iter().take(200) { p.extend_from_slice(&u.to_bytes()); }
    p
}

/// ArtRdm: one RDM packet (from `rdm::encode`) for a light on a Port-Address.
pub fn rdm_packet(port_address: u16, rdm: &[u8]) -> Vec<u8> {
    let mut p = header(OP_RDM, 24 + rdm.len());
    p.extend_from_slice(&VERSION);
    p.push(1); // RDM standard version 1.0
    p.push(0);
    p.extend_from_slice(&[0; 7]);
    p.push((port_address >> 8) as u8);
    p.push(0); // process
    p.push(port_address as u8);
    p.extend_from_slice(rdm);
    p
}

/// The Port-Address and the RDM packet inside an ArtRdm.
pub fn parse_rdm(p: &[u8]) -> Option<(u16, &[u8])> {
    if opcode(p)? != OP_RDM || p.len() < 24 { return None; }
    Some(((u16::from(p[21] & 0x7f) << 8) | u16::from(p[23]), &p[24..]))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node() -> Node {
        Node { ip: Ipv4Addr::new(192, 168, 1, 50), name: "Stage box".into(), mac: [1, 2, 3, 4, 5, 6], outputs: vec![0x0102, 0x0103] }
    }

    #[test]
    fn a_poll_is_the_documented_fourteen_bytes() {
        let p = poll();
        assert_eq!(p.len(), 14);
        assert_eq!(&p[..8], b"Art-Net\0");
        assert_eq!(&p[8..10], &[0x00, 0x20], "OpPoll 0x2000, low byte first");
        assert_eq!(&p[10..12], &[0, 14]);
        assert_eq!(opcode(&p), Some(OP_POLL));
    }

    #[test]
    fn a_poll_reply_gives_name_address_and_universes() {
        let r = poll_reply(&node());
        assert_eq!(r.len(), 239);
        assert_eq!(&r[10..14], &[192, 168, 1, 50]);
        assert_eq!(&r[14..16], &[0x36, 0x19], "port 6454, low byte first");
        assert_eq!(parse_poll_reply(&r), Some(node()));
    }

    #[test]
    fn a_reply_lists_only_ports_that_output_and_ignores_other_packets() {
        let mut r = poll_reply(&node());
        r[175] = 0x40; // the second port is an input
        assert_eq!(parse_poll_reply(&r).unwrap().outputs, vec![0x0102]);
        assert_eq!(parse_poll_reply(&poll()), None);
        assert_eq!(parse_poll_reply(&r[..100]), None);
        assert_eq!(parse_poll_reply(b"nonsense"), None);
    }

    #[test]
    fn a_long_name_stands_in_when_the_short_one_is_empty() {
        let mut r = poll_reply(&node());
        r[26..44].fill(0);
        assert_eq!(parse_poll_reply(&r).unwrap().name, "Stage box");
    }

    #[test]
    fn table_packets_have_the_documented_layout() {
        let f = tod_flush(0x0102);
        assert_eq!((f.len(), &f[8..10]), (24, &[0x00u8, 0x82][..]));
        assert_eq!((f[21], f[22], f[23]), (0x01, 0x01, 0x02), "net, flush, address");
        let r = tod_request(&[0x0102, 0x0103]);
        assert_eq!((r.len(), &r[8..10]), (56, &[0x00u8, 0x80][..]));
        assert_eq!((r[21], r[22], r[23], r[24], r[25]), (1, 0, 2, 2, 3), "net, whole table, two addresses");
    }

    #[test]
    fn a_table_reads_back() {
        let t = Tod { port_address: 0x0102, total: 2, uids: vec![Uid { manufacturer: 0x4a50, device: 7 }, Uid { manufacturer: 0x4a50, device: 8 }] };
        let p = tod_data(&t);
        assert_eq!(&p[8..10], &[0x00, 0x81]);
        assert_eq!(parse_tod(&p), Some(t));
        assert_eq!(parse_tod(&p[..30]), None, "a table cut off mid-list");
    }

    #[test]
    fn an_rdm_packet_rides_inside_art_rdm() {
        let inner = [1, 24, 9];
        let p = rdm_packet(0x0102, &inner);
        assert_eq!(&p[8..10], &[0x00, 0x83]);
        assert_eq!(parse_rdm(&p), Some((0x0102, &inner[..])));
        assert_eq!(parse_rdm(&poll()), None);
    }
}
