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

/// Where a slide's words go when it is put up: one UDP datagram of plain text, for a screen or an app that
/// shows them. Off by default, and only while sending is on (never in Practice).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlideText {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "local")]
    pub address: String,
    #[serde(default = "text_port")]
    pub port: u16,
}

fn local() -> String { "127.0.0.1".into() }
fn text_port() -> u16 { 9000 }

impl Default for SlideText {
    fn default() -> Self {
        SlideText { enabled: false, address: local(), port: text_port() }
    }
}

/// The most bytes of text sent: one datagram that fits a network packet without being split.
pub const MAX_TEXT_BYTES: usize = 1400;

impl SlideText {
    pub fn validate(&self) -> Result<(), String> {
        if self.address.trim().parse::<std::net::Ipv4Addr>().is_err() {
            return Err("Slide text: the address must be an IP address such as 192.168.1.50.".into());
        }
        if self.port == 0 {
            return Err("Slide text: the port must be 1 to 65535.".into());
        }
        Ok(())
    }

    /// Where it goes, once checked.
    pub fn destination(&self) -> Option<std::net::SocketAddrV4> {
        let ip = self.address.trim().parse().ok()?;
        (self.port != 0).then(|| std::net::SocketAddrV4::new(ip, self.port))
    }
}

/// The plain text of a slide as it goes out: tags and entities removed, lines kept, blank runs and trailing
/// spaces trimmed, cut at a letter boundary to fit one datagram. `None` for a slide with no words.
pub fn slide_text(slide: &Value) -> Option<Vec<u8>> {
    let raw = slide.get("text")?.as_str()?;
    let mut plain = String::with_capacity(raw.len());
    let mut in_tag = false;
    for c in raw.replace("<br>", "\n").replace("<br/>", "\n").replace("</p>", "\n").chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if in_tag => {}
            '\r' => {}
            c if c.is_control() && c != '\n' && c != '\t' => {}
            c => plain.push(c),
        }
    }
    let plain = plain.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&nbsp;", " ").replace("&quot;", "\"");
    let mut lines: Vec<&str> = Vec::new();
    for l in plain.split('\n') {
        let l = l.trim_end();
        if l.is_empty() && lines.last().is_none_or(|p| p.is_empty()) { continue; }
        lines.push(l);
    }
    let mut text = lines.join("\n");
    text.truncate(text.trim_end().len());
    let text = text.trim_start_matches('\n');
    if text.is_empty() { return None; }
    let mut end = text.len().min(MAX_TEXT_BYTES);
    while !text.is_char_boundary(end) { end -= 1; }
    Some(text.as_bytes()[..end].to_vec())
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

/// The colours of what is up on the output, for the room to share: the background (`primary`), the second colour of a
/// gradient (`secondary`), and the first visible text colour (`text`), each as `#rrggbb`. Read from the look, not the
/// pixels, like `screen_color`; a look with no background colour to read gives `None`.
pub fn screen_palette(look: &Value) -> Option<Palette> {
    let primary = screen_color(look)?;
    let layers = look.get("layers")?.as_array()?;
    let hex = |c: [u8; 3]| format!("#{:02x}{:02x}{:02x}", c[0], c[1], c[2]);
    let color = |l: &Value, k: &str| l.get(k).and_then(Value::as_str).and_then(crate::model::parse_color);
    let secondary = layers.iter().rev().find_map(|l| {
        let bg = l.get("type").and_then(Value::as_str) == Some("background") && l.get("fill").and_then(Value::as_str) == Some("gradient") && l.get("visible").and_then(Value::as_bool) != Some(false);
        if bg { color(l, "color2") } else { None }
    });
    let text = layers.iter().find_map(|l| {
        let t = l.get("type").and_then(Value::as_str) == Some("text") && l.get("visible").and_then(Value::as_bool) != Some(false);
        if t { color(l, "color") } else { None }
    });
    Some(Palette { primary: hex(primary), secondary: secondary.map(hex), text: text.map(hex) })
}

/// What the room shares about the colour on screen.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct Palette {
    pub primary: String,
    pub secondary: Option<String>,
    pub text: Option<String>,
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
    fn a_slide_goes_out_as_plain_text_in_one_datagram() {
        let t = |s: &str| slide_text(&json!({ "text": s })).map(|b| String::from_utf8(b).unwrap());
        assert_eq!(t("Amazing grace\nhow sweet"), Some("Amazing grace\nhow sweet".into()));
        assert_eq!(t("<b>Holy</b> &amp; true<br>Lord\r\n\n\n\nGod  "), Some("Holy & true\nLord\n\nGod".into()));
        assert_eq!(t("Grâce • 恩典 ✝"), Some("Grâce • 恩典 ✝".into()), "UTF-8 is kept");
        assert_eq!(t("   \n  "), None);
        assert_eq!(t(""), None);
        assert_eq!(slide_text(&json!({})), None);
        assert_eq!(slide_text(&json!({ "text": 5 })), None);
        let long = "恩".repeat(1000);
        let cut = slide_text(&json!({ "text": long })).unwrap();
        assert!(cut.len() <= MAX_TEXT_BYTES && cut.len() > MAX_TEXT_BYTES - 3);
        assert!(String::from_utf8(cut).is_ok(), "cut on a letter, not in the middle of one");
    }

    #[test]
    fn slide_text_is_off_by_default_and_the_address_and_port_are_checked() {
        let d = SlideText::default();
        assert!(!d.enabled);
        assert_eq!(d.validate(), Ok(()));
        assert_eq!(d.destination().unwrap().to_string(), "127.0.0.1:9000");
        for bad in ["", "localhost", "192.168.1", "999.1.1.1", "1.2.3.4:5", "::1", "a b"] {
            assert!(SlideText { address: bad.into(), ..d.clone() }.validate().is_err(), "{bad}");
        }
        let zero = SlideText { port: 0, ..d.clone() };
        assert!(zero.validate().is_err() && zero.destination().is_none());
        assert_eq!(SlideText { address: " 10.0.0.5 ".into(), port: 65535, ..d }.validate(), Ok(()));
    }

    #[test]
    fn group_lists_are_checked() {
        assert!(validate_groups("x", &["Front wash".into(), String::new()]).is_ok());
        assert!(validate_groups("x", &vec!["a".to_string(); MAX_GROUPS + 1]).is_err());
        assert!(validate_groups("x", &["a".repeat(MAX_GROUP_NAME + 1)]).is_err());
        assert!(validate_groups("x", &["bad\nname".into()]).is_err());
    }

    #[test]
    fn the_palette_has_background_second_colour_and_text() {
        let look = json!({"layers":[
            {"type":"background","fill":"gradient","color":"#ff0000","color2":"#0000ff"},
            {"type":"text","color":"#ffeedd"}]});
        let p = screen_palette(&look).unwrap();
        assert_eq!(p.primary, "#7f007f");
        assert_eq!(p.secondary.as_deref(), Some("#0000ff"));
        assert_eq!(p.text.as_deref(), Some("#ffeedd"));
        let solid = screen_palette(&json!({"layers":[{"type":"background","fill":"solid","color":"#102030"}]})).unwrap();
        assert_eq!((solid.secondary, solid.text), (None, None));
        assert_eq!(screen_palette(&json!({"layers":[{"type":"background","fill":"image","color":"#123456"}]})), None);
    }
}
