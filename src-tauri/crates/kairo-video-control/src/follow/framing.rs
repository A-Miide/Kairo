//! The three follow shots, and how each is framed. See `mod.rs` for where this comes from.
//!
//! Standard broadcast practice: the eyes sit on or near the upper third line; the edges of the frame cut between joints,
//! not at them; a person facing or walking one way gets more room on that side; the camera lets them move a little
//! before it follows. Sizes are measured by the drop from the eyes to the shoulders, as a share of the frame's height.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Size {
    Shoulders,
    Waist,
    Full,
}

/// Shares of the frame.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rule {
    /// Where the eyes sit, down from the top.
    pub eye_line: f64,
    /// Eyes to shoulders.
    pub scale: f64,
    /// How far off centre someone walking sits, leaving room ahead of them.
    pub lead_room: f64,
    /// How far they can drift across, or up and down, before the camera moves.
    pub dead_x: f64,
    pub dead_y: f64,
}

impl Size {
    pub fn rule(self) -> Rule {
        match self {
            Size::Shoulders => Rule { eye_line: 0.29, scale: 0.36, lead_room: 0.09, dead_x: 0.08, dead_y: 0.05 },
            Size::Waist => Rule { eye_line: 0.29, scale: 0.21, lead_room: 0.11, dead_x: 0.07, dead_y: 0.05 },
            Size::Full => Rule { eye_line: 0.12, scale: 0.097, lead_room: 0.13, dead_x: 0.06, dead_y: 0.04 },
        }
    }
}

/// The size a framing is closest to, from its scale and what is in the shot.
pub fn classify(scale: Option<f64>, ankles: bool, hips: bool) -> Option<Size> {
    match scale {
        Some(s) if s < 0.145 => Some(Size::Full),
        Some(s) if s < 0.275 => Some(if ankles { Size::Full } else { Size::Waist }),
        Some(_) => Some(if hips { Size::Waist } else { Size::Shoulders }),
        None if ankles => Some(Size::Full),
        None => hips.then_some(Size::Waist),
    }
}
