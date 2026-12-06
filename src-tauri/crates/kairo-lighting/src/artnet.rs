//! Art-Net 4 (Artistic Licence): the ArtDmx packet, UDP port 6454.

use crate::CHANNELS;

pub const PORT: u16 = 6454;
const ID: &[u8; 8] = b"Art-Net\0";
const OP_DMX: u16 = 0x5000;
const PROTOCOL_VERSION: u16 = 14;

/// One ArtDmx packet. `universe` is the 15-bit Port-Address (net, sub-net and
/// universe), counted from 0. `sequence` 1..=255 lets a node drop packets that
/// arrive out of order; 0 turns that off, so callers wrap 255 to 1.
/// Data is padded to an even length (the spec wants 2 to 512, even).
pub fn dmx_packet(sequence: u8, universe: u16, data: &[u8]) -> Vec<u8> {
    let used = &data[..data.len().min(CHANNELS)];
    let len = (used.len().max(2) + 1) & !1;
    let mut p = Vec::with_capacity(18 + len);
    p.extend_from_slice(ID);
    p.extend_from_slice(&OP_DMX.to_le_bytes());
    p.extend_from_slice(&PROTOCOL_VERSION.to_be_bytes());
    p.push(sequence);
    p.push(0); // physical input port, informational only
    p.extend_from_slice(&(universe & 0x7fff).to_le_bytes());
    p.extend_from_slice(&(len as u16).to_be_bytes());
    p.extend_from_slice(used);
    p.resize(18 + len, 0);
    p
}

/// The next sequence number: 1..=255, never 0.
pub fn next_sequence(seq: u8) -> u8 {
    if seq == 255 { 1 } else { seq + 1 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_is_the_documented_layout() {
        let p = dmx_packet(7, 0x0102, &[10, 20, 30, 40]);
        assert_eq!(&p[..8], b"Art-Net\0");
        assert_eq!(&p[8..10], &[0x00, 0x50], "OpOutput/OpDmx 0x5000, low byte first");
        assert_eq!(&p[10..12], &[0x00, 14], "protocol version 14, high byte first");
        assert_eq!(p[12], 7, "sequence");
        assert_eq!(p[13], 0, "physical");
        assert_eq!(&p[14..16], &[0x02, 0x01], "universe, low byte first");
        assert_eq!(&p[16..18], &[0x00, 0x04], "length, high byte first");
        assert_eq!(&p[18..], &[10, 20, 30, 40]);
    }

    #[test]
    fn full_universe_is_530_bytes() {
        let p = dmx_packet(1, 0, &[255; 512]);
        assert_eq!(p.len(), 18 + 512);
        assert_eq!(&p[16..18], &[0x02, 0x00]);
    }

    #[test]
    fn odd_lengths_pad_to_even_and_short_to_two() {
        assert_eq!(dmx_packet(1, 0, &[1, 2, 3]).len(), 18 + 4);
        assert_eq!(&dmx_packet(1, 0, &[1, 2, 3])[21], &0);
        assert_eq!(dmx_packet(1, 0, &[]).len(), 18 + 2);
    }

    #[test]
    fn universe_is_fifteen_bits_and_data_is_capped() {
        let p = dmx_packet(1, 0xffff, &[0; 600]);
        assert_eq!(&p[14..16], &[0xff, 0x7f]);
        assert_eq!(p.len(), 18 + 512);
    }

    #[test]
    fn sequence_never_returns_to_zero() {
        assert_eq!(next_sequence(1), 2);
        assert_eq!(next_sequence(255), 1);
        assert_eq!(next_sequence(0), 1);
    }
}
