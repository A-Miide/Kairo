//! Lights that react to the room: they take the colour of what is on the screen ("follow the screen").
//! Pure logic; the server tells the engine which colour is up and the engine eases the lights to it.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Most light groups one option can name, and the longest group name.
pub const MAX_GROUPS: usize = 64;
pub const MAX_GROUP_NAME: usize = 40;

/// Which light groups take the screen's colour. Empty is off (the default). The unnamed group is `""`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Follow {
    #[serde(default)]
    pub groups: Vec<String>,
}

/// Which light groups pulse with the music, and between what brightnesses (percent of the look's level).
/// Empty is off (the default). The floor keeps the lights from ever going fully dark.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pulse {
    #[serde(default)]
    pub groups: Vec<String>,
    #[serde(default = "floor")]
    pub floor: u8,
    #[serde(default = "ceiling")]
    pub ceiling: u8,
    /// Pulse only while singing is heard or a song slide is up (speaking does not move the lights).
    #[serde(default = "yes")]
    pub songs_only: bool,
}

fn floor() -> u8 { 40 }
fn ceiling() -> u8 { 100 }
fn yes() -> bool { true }

impl Default for Pulse {
    fn default() -> Self {
        Pulse { groups: Vec::new(), floor: floor(), ceiling: ceiling(), songs_only: true }
    }
}

/// The lowest floor and the lowest ceiling a pulse may have: the lights never go fully dark.
pub const MIN_FLOOR: u8 = 10;

impl Pulse {
    pub fn validate(&self) -> Result<(), String> {
        validate_groups("Pulse with the music", &self.groups)?;
        if !(MIN_FLOOR..=100).contains(&self.floor) || !(MIN_FLOOR..=100).contains(&self.ceiling) {
            return Err(format!("Pulse with the music: the lowest and highest brightness must be {MIN_FLOOR} to 100."));
        }
        if self.floor > self.ceiling {
            return Err("Pulse with the music: the lowest brightness can't be above the highest.".into());
        }
        Ok(())
    }

    /// The brightness (0.0 to 1.0 of the look's) for a smoothed input level (0.0 to 1.0).
    pub fn gain(&self, level: f32) -> f32 {
        let (lo, hi) = (f32::from(self.floor) / 100.0, f32::from(self.ceiling) / 100.0);
        lo + (hi - lo) * if level.is_finite() { level.clamp(0.0, 1.0) } else { 0.0 }
    }
}

/// How a level that jumps becomes a brightness that doesn't: it rises quickly and falls slowly.
pub fn smooth(now: f32, to: f32, dt: f32) -> f32 {
    let tau = if to > now { 0.08 } else { 0.8 };
    now + (to - now) * (1.0 - (-dt.max(0.0) / tau).exp())
}

/// Checks a list of group names: how many, how long, no control characters.
pub fn validate_groups(what: &str, groups: &[String]) -> Result<(), String> {
    if groups.len() > MAX_GROUPS {
        return Err(format!("{what}: at most {MAX_GROUPS} groups."));
    }
    if groups.iter().any(|g| g.chars().count() > MAX_GROUP_NAME || g.chars().any(char::is_control)) {
        return Err(format!("{what}: a group name isn't valid."));
    }
    Ok(())
}

/// The colour of what is up on the output, from the look the slide went out with: its background, a
/// gradient averaged over its two colours. No pixels are read, so a picture background gives `None`
/// (the lights keep the colour they had). The top-most visible full-screen background wins.
pub fn screen_color(look: &Value) -> Option<[u8; 3]> {
    let layers = look.get("layers")?.as_array()?;
    let full = |l: &Value| match l.get("pos") {
        None | Some(Value::Null) => true,
        Some(p) => p.get("w").and_then(Value::as_f64).unwrap_or(0.0) >= 1824.0 && p.get("h").and_then(Value::as_f64).unwrap_or(0.0) >= 1026.0,
    };
    let layer = layers.iter().rev().find(|l| {
        l.get("type").and_then(Value::as_str) == Some("background")
            && l.get("visible").and_then(Value::as_bool) != Some(false)
            && !matches!(l.get("fill").and_then(Value::as_str), Some("none" | "transparent" | "image"))
            && l.get("opacity").and_then(Value::as_f64).is_none_or(|o| o >= 50.0)
            && l.get("color").and_then(Value::as_str).and_then(crate::model::parse_color).is_some()
            && full(l)
    })?;
    let a = crate::model::parse_color(layer.get("color")?.as_str()?)?;
    let b = match layer.get("fill").and_then(Value::as_str) {
        Some("gradient") => layer.get("color2").and_then(Value::as_str).and_then(crate::model::parse_color).unwrap_or(a),
        _ => a,
    };
    Some([0, 1, 2].map(|i| ((u16::from(a[i]) + u16::from(b[i])) / 2) as u8))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_solid_background_is_its_colour_and_a_gradient_is_the_middle() {
        assert_eq!(screen_color(&json!({"layers":[{"type":"background","fill":"solid","color":"#102030"}]})), Some([16, 32, 48]));
        assert_eq!(screen_color(&json!({"layers":[{"type":"background","fill":"gradient","color":"#ff0000","color2":"#0000ff"}]})), Some([127, 0, 127]));
    }

    #[test]
    fn the_top_most_full_screen_background_wins_and_small_shapes_are_ignored() {
        let look = json!({"layers":[
            {"type":"background","fill":"solid","color":"#111111"},
            {"type":"background","fill":"solid","color":"#ffffff","pos":{"x":0,"y":0,"w":300,"h":200}},
            {"type":"background","fill":"solid","color":"#336699","pos":{"x":0,"y":0,"w":1920,"h":1080}},
            {"type":"text","color":"#ff0000"}]});
        assert_eq!(screen_color(&look), Some([0x33, 0x66, 0x99]));
    }

    #[test]
    fn hidden_clear_picture_and_missing_backgrounds_give_nothing() {
        for fill in ["none", "transparent", "image"] {
            assert_eq!(screen_color(&json!({"layers":[{"type":"background","fill":fill,"color":"#123456"}]})), None, "{fill}");
        }
        assert_eq!(screen_color(&json!({"layers":[{"type":"background","fill":"solid","color":"#123456","visible":false}]})), None);
        assert_eq!(screen_color(&json!({"layers":[{"type":"background","fill":"solid","color":"nonsense"}]})), None);
        assert_eq!(screen_color(&json!({"layers":[]})), None);
        assert_eq!(screen_color(&json!(null)), None);
    }

    #[test]
    fn a_pulse_stays_between_its_floor_and_ceiling_and_is_checked() {
        let p = Pulse { groups: vec![String::new()], floor: 30, ceiling: 90, songs_only: true };
        assert_eq!(p.validate(), Ok(()));
        assert!((p.gain(0.0) - 0.3).abs() < 1e-6 && (p.gain(1.0) - 0.9).abs() < 1e-6);
        assert!((p.gain(5.0) - 0.9).abs() < 1e-6 && (p.gain(-1.0) - 0.3).abs() < 1e-6 && (p.gain(f32::NAN) - 0.3).abs() < 1e-6);
        assert!(Pulse { floor: 5, ..p.clone() }.validate().is_err(), "never fully dark");
        assert!(Pulse { floor: 80, ceiling: 40, ..p.clone() }.validate().is_err());
        assert!(Pulse { ceiling: 101, ..p.clone() }.validate().is_err());
        assert!(Pulse { groups: vec!["x".repeat(41)], ..p }.validate().is_err());
        assert!(Pulse::default().groups.is_empty(), "off by default");
    }

    #[test]
    fn the_level_rises_fast_and_falls_slowly() {
        let up = smooth(0.0, 1.0, 0.1);
        let down = smooth(1.0, 0.0, 0.1);
        assert!(up > 0.6, "{up}");
        assert!(down > 0.85, "{down}");
        assert_eq!(smooth(0.5, 0.5, 0.1), 0.5);
    }

    #[test]
    fn group_lists_are_checked() {
        assert!(validate_groups("x", &["Front wash".into(), String::new()]).is_ok());
        assert!(validate_groups("x", &vec!["a".to_string(); MAX_GROUPS + 1]).is_err());
        assert!(validate_groups("x", &["a".repeat(MAX_GROUP_NAME + 1)]).is_err());
        assert!(validate_groups("x", &["bad\nname".into()]).is_err());
    }
}
