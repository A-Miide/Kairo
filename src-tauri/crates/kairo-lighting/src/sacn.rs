//! sACN, ANSI E1.31 (streaming ACN): the data packet, UDP port 5568.

use crate::CHANNELS;

pub const PORT: u16 = 5568;
const ACN_ID: &[u8; 12] = b"ASC-E1.17\0\0\0";
const ROOT_VECTOR: u32 = 0x0000_0004; // VECTOR_ROOT_E131_DATA
const FRAMING_VECTOR: u32 = 0x0000_0002; // VECTOR_E131_DATA_PACKET
const DMP_VECTOR: u8 = 0x02; // VECTOR_DMP_SET_PROPERTY
/// Priority 100 is the default, and what a console on the same universe also sends.
pub const DEFAULT_PRIORITY: u8 = 100;

/// The multicast group a universe's packets go to: 239.255.<high>.<low>.
pub fn multicast_group(universe: u16) -> [u8; 4] {
    [239, 255, (universe >> 8) as u8, (universe & 0xff) as u8]
}

/// One E1.31 data packet. `universe` counts from 1 (1..=63999). `cid` is this
/// sender's 16 byte id, `source` its name (cut at 63 bytes).
pub fn data_packet(cid: &[u8; 16], source: &str, priority: u8, sequence: u8, universe: u16, data: &[u8]) -> Vec<u8> {
    let used = &data[..data.len().min(CHANNELS)];
    let count = used.len() as u16 + 1; // the start code counts
    let dmp_len = 10 + count; // flags/length .. data
    let framing_len = 77 + dmp_len;
    let root_len = 22 + framing_len;
    let mut p = Vec::with_capacity(16 + root_len as usize);
    // Root layer
    p.extend_from_slice(&0x0010u16.to_be_bytes()); // preamble size
    p.extend_from_slice(&0u16.to_be_bytes()); // post-amble size
    p.extend_from_slice(ACN_ID);
    p.extend_from_slice(&(0x7000 | root_len).to_be_bytes());
    p.extend_from_slice(&ROOT_VECTOR.to_be_bytes());
    p.extend_from_slice(cid);
    // Framing layer
    p.extend_from_slice(&(0x7000 | framing_len).to_be_bytes());
    p.extend_from_slice(&FRAMING_VECTOR.to_be_bytes());
    let mut name = [0u8; 64];
    let bytes = source.as_bytes();
    // Cut on a character boundary so the name stays valid UTF-8, and keep the final NUL.
    let mut n = bytes.len().min(63);
    while n > 0 && !source.is_char_boundary(n) { n -= 1; }
    name[..n].copy_from_slice(&bytes[..n]);
    p.extend_from_slice(&name);
    p.push(priority.min(200));
    p.extend_from_slice(&0u16.to_be_bytes()); // synchronisation address: none
    p.push(sequence);
    p.push(0); // options
    p.extend_from_slice(&universe.to_be_bytes());
    // DMP layer
    p.extend_from_slice(&(0x7000 | dmp_len).to_be_bytes());
    p.push(DMP_VECTOR);
    p.push(0xa1); // address type and data type
    p.extend_from_slice(&0u16.to_be_bytes()); // first property address
    p.extend_from_slice(&1u16.to_be_bytes()); // address increment
    p.extend_from_slice(&count.to_be_bytes());
    p.push(0); // DMX start code
    p.extend_from_slice(used);
    p
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet(data: &[u8]) -> Vec<u8> {
        data_packet(&[0xab; 16], "Kairo", 100, 9, 0x0102, data)
    }

    #[test]
    fn root_layer() {
        let p = packet(&[1, 2, 3]);
        assert_eq!(&p[0..2], &[0x00, 0x10]);
        assert_eq!(&p[2..4], &[0, 0]);
        assert_eq!(&p[4..16], b"ASC-E1.17\0\0\0");
        // 3 channels + start code = 4; dmp 14; framing 91; root 113
        assert_eq!(&p[16..18], &[0x70, 113]);
        assert_eq!(&p[18..22], &[0, 0, 0, 4]);
        assert_eq!(&p[22..38], &[0xab; 16]);
    }

    #[test]
    fn framing_layer() {
        let p = packet(&[1, 2, 3]);
        assert_eq!(&p[38..40], &[0x70, 91]);
        assert_eq!(&p[40..44], &[0, 0, 0, 2]);
        assert_eq!(&p[44..49], b"Kairo");
        assert!(p[49..108].iter().all(|b| *b == 0), "name is padded with zeros");
        assert_eq!(p[108], 100, "priority");
        assert_eq!(&p[109..111], &[0, 0], "sync address");
        assert_eq!(p[111], 9, "sequence");
        assert_eq!(p[112], 0, "options");
        assert_eq!(&p[113..115], &[0x01, 0x02], "universe, high byte first");
    }

    #[test]
    fn dmp_layer_and_data() {
        let p = packet(&[1, 2, 3]);
        assert_eq!(&p[115..117], &[0x70, 14]);
        assert_eq!(p[117], 0x02);
        assert_eq!(p[118], 0xa1);
        assert_eq!(&p[119..121], &[0, 0]);
        assert_eq!(&p[121..123], &[0, 1]);
        assert_eq!(&p[123..125], &[0, 4], "property count includes the start code");
        assert_eq!(p[125], 0, "start code");
        assert_eq!(&p[126..], &[1, 2, 3]);
        assert_eq!(p.len(), 129);
    }

    #[test]
    fn full_universe_is_638_bytes() {
        let p = packet(&[7; 512]);
        assert_eq!(p.len(), 638, "the size every sACN receiver expects for 512 channels");
        assert_eq!(&p[16..18], &[0x72, 0x6e], "root length 622");
        assert_eq!(&p[123..125], &[0x02, 0x01], "513 properties");
    }

    #[test]
    fn long_names_are_cut_inside_the_field() {
        let p = data_packet(&[0; 16], &"é".repeat(80), 100, 0, 1, &[0]);
        assert_eq!(p[107], 0, "the last byte of the name field stays a NUL");
        assert!(std::str::from_utf8(&p[44..107]).is_ok() || std::str::from_utf8(&p[44..106]).is_ok());
    }

    #[test]
    fn multicast_group_from_universe() {
        assert_eq!(multicast_group(1), [239, 255, 0, 1]);
        assert_eq!(multicast_group(0x0102), [239, 255, 1, 2]);
    }
}
