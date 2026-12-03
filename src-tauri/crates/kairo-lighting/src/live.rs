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
    fn group_lists_are_checked() {
        assert!(validate_groups("x", &["Front wash".into(), String::new()]).is_ok());
        assert!(validate_groups("x", &vec!["a".to_string(); MAX_GROUPS + 1]).is_err());
        assert!(validate_groups("x", &["a".repeat(MAX_GROUP_NAME + 1)]).is_err());
        assert!(validate_groups("x", &["bad\nname".into()]).is_err());
    }
}
