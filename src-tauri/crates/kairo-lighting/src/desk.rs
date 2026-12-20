//! A look's cue on a lighting desk, as the MIDI bytes a desk takes: GO on a numbered cue (MIDI Show Control, which desks
//! with a cue list understand), a note, or a program change. No ports here: the server sends the bytes.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeskKind {
    #[default]
    Cue,
    Note,
    Program,
}

fn first_channel() -> u8 {
    1
}

/// `number` is a cue's number as the desk shows it ("12" or "12.5"), or a note's or program's, 0 to 127.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeskCue {
    #[serde(default)]
    pub kind: DeskKind,
    pub number: String,
    /// MIDI channel 1 to 16, for a note or a program change.
    #[serde(default = "first_channel")]
    pub channel: u8,
}

impl DeskCue {
    /// The messages to send, in order (a note's off comes last, after a short hold), or why they can't be made.
    pub fn messages(&self) -> Result<Vec<Vec<u8>>, String> {
        if !(1..=16).contains(&self.channel) {
            return Err("the MIDI channel must be 1 to 16".into());
        }
        let ch = self.channel - 1;
        let small = || self.number.parse::<u8>().ok().filter(|n| *n < 128).ok_or_else(|| "the number must be 0 to 127".to_string());
        Ok(match self.kind {
            DeskKind::Cue => {
                let parts: Vec<&str> = self.number.split('.').collect();
                let digits = |p: &&str| !p.is_empty() && p.len() <= 5 && p.bytes().all(|b| b.is_ascii_digit());
                if parts.len() > 2 || !parts.iter().all(digits) {
                    return Err("the cue must be a number such as 12 or 12.5".into());
                }
                // Real-time, every device, Show Control, lighting, GO, the cue's number in ASCII.
                let mut m = vec![0xF0, 0x7F, 0x7F, 0x02, 0x01, 0x01];
                m.extend_from_slice(self.number.as_bytes());
                m.push(0xF7);
                vec![m]
            }
            DeskKind::Note => {
                let n = small()?;
                vec![vec![0x90 | ch, n, 127], vec![0x80 | ch, n, 0]]
            }
            DeskKind::Program => vec![vec![0xC0 | ch, small()?]],
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cue(kind: DeskKind, number: &str, channel: u8) -> DeskCue {
        DeskCue { kind, number: number.into(), channel }
    }

    #[test]
    fn a_desk_cue_becomes_the_bytes_a_desk_takes() {
        assert_eq!(cue(DeskKind::Cue, "12.5", 1).messages().unwrap(), vec![vec![0xF0, 0x7F, 0x7F, 0x02, 0x01, 0x01, b'1', b'2', b'.', b'5', 0xF7]]);
        assert_eq!(cue(DeskKind::Note, "60", 2).messages().unwrap(), vec![vec![0x91, 60, 127], vec![0x81, 60, 0]]);
        assert_eq!(cue(DeskKind::Program, "5", 16).messages().unwrap(), vec![vec![0xCF, 5]]);
    }

    #[test]
    fn a_number_a_desk_could_misread_is_refused() {
        for n in ["", ".", "1.", "1.2.3", "a", "1 2", "123456", "١"] {
            assert!(cue(DeskKind::Cue, n, 1).messages().is_err(), "{n:?}");
        }
        assert!(cue(DeskKind::Note, "128", 1).messages().is_err());
        assert!(cue(DeskKind::Program, "1.5", 1).messages().is_err());
        assert!(cue(DeskKind::Note, "1", 0).messages().is_err());
        assert!(cue(DeskKind::Note, "1", 17).messages().is_err());
    }
}
