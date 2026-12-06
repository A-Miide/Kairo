//! OSC 1.0 messages, only as far as a lighting cue needs: an address and no
//! arguments, which is how a lighting program takes a cue to go (`/live/<page>/cue/<cue>/activate`).

/// The UDP port the lighting program listens on for OSC by default.
pub const PROGRAM_CUE_PORT: u16 = 21600;

fn push_padded(out: &mut Vec<u8>, s: &[u8]) {
    out.extend_from_slice(s);
    out.push(0);
    while out.len() % 4 != 0 { out.push(0); }
}

/// An OSC message with no arguments: the address, then an empty type tag string.
pub fn message(address: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(address.len() + 8);
    push_padded(&mut out, address.as_bytes());
    push_padded(&mut out, b",");
    out
}

/// The address that puts a lighting program's cue live. A page or cue name can't carry a
/// `/` (it would split the address) or a control character; `None` for those.
pub fn program_cue_address(page: &str, cue: &str) -> Option<String> {
    let ok = |s: &str| !s.trim().is_empty() && s.len() <= 64 && !s.chars().any(|c| c == '/' || c.is_control());
    if !ok(page) || !ok(cue) { return None; }
    Some(format!("/live/{}/cue/{}/activate", page.trim(), cue.trim()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn message_is_padded_to_four_bytes() {
        // "/a" + NUL pads to 4; "," + NUL pads to 4
        assert_eq!(message("/a"), b"/a\0\0,\0\0\0");
        // a length that is already a multiple of four still gets its NUL, so four more
        assert_eq!(message("/abc"), b"/abc\0\0\0\0,\0\0\0");
    }

    #[test]
    fn program_cue_packet_bytes() {
        let a = program_cue_address("Sunday", "Worship").unwrap();
        assert_eq!(a, "/live/Sunday/cue/Worship/activate");
        let m = message(&a);
        assert_eq!(m.len() % 4, 0);
        assert!(m.starts_with(b"/live/Sunday/cue/Worship/activate\0"));
        assert!(m.ends_with(b",\0\0\0"));
    }

    #[test]
    fn names_that_would_break_the_address_are_refused() {
        assert!(program_cue_address("A/B", "Cue").is_none());
        assert!(program_cue_address("Page", "").is_none());
        assert!(program_cue_address("Page", "x\ny").is_none());
        assert!(program_cue_address("  ", "Cue").is_none());
        assert_eq!(program_cue_address(" Page ", " My Cue ").unwrap(), "/live/Page/cue/My Cue/activate");
    }
}
