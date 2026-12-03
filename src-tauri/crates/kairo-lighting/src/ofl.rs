//! Fixture definitions in the Open Fixture Library's JSON format, read into what Kairo drives.
//!
//! Kairo does not bundle any of that library (see docs/THIRD_PARTY.md): the volunteer brings a
//! definition file, a folder of them, or the library's zip, and the server keeps what it reads.
//! This file only reads text: no files, no zips. A definition has modes (the channel layouts a
//! light can be set to); each mode becomes what Kairo calls a profile: one role per channel (pan,
//! tilt, dimmer, red, green, blue, white), and for every other channel the value to hold it at (an
//! open shutter, a "no effect" range) so an imported light does not come up dark or strobing.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::model::{FixtureKind, Role, MAX_PROFILE_CHANNELS};

pub const MAX_NAME: usize = 80;

/// One channel layout of a light.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Mode {
    pub name: String,
    pub kind: FixtureKind,
    /// A role for each channel; empty for the three fixed kinds (dimmer, RGB, RGBW).
    #[serde(default)]
    pub roles: Vec<Role>,
    /// The value each unused channel is held at, in the same order as `roles`.
    #[serde(default)]
    pub hold: Vec<u8>,
    /// How many channels the mode takes.
    pub footprint: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Definition {
    /// Unique: `maker/file`, lower case, letters, digits and dashes.
    pub id: String,
    pub maker: String,
    pub name: String,
    pub modes: Vec<Mode>,
}

/// Lower-case letters and digits, with single dashes between.
pub fn slug(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_end_matches('-').chars().take(60).collect()
}

fn clean(s: &str) -> String {
    s.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(MAX_NAME).collect()
}

/// A maker's name from its folder name: "american-dj" -> "American Dj" (a manufacturers list gives the real one).
pub fn pretty(slug: &str) -> String {
    slug.split(|c: char| c == '-' || c == '_').filter(|w| !w.is_empty()).map(|w| {
        let mut c = w.chars();
        c.next().map_or(String::new(), |f| f.to_uppercase().collect::<String>() + c.as_str())
    }).collect::<Vec<_>>().join(" ")
}

/// The makers' names from the library's `manufacturers.json`: folder name to display name.
pub fn manufacturers(text: &str) -> BTreeMap<String, String> {
    let Ok(Value::Object(m)) = serde_json::from_str::<Value>(text) else { return BTreeMap::new() };
    m.iter().filter(|(k, _)| !k.starts_with('$')).filter_map(|(k, v)| Some((k.clone(), clean(v.get("name")?.as_str()?)))).filter(|(_, n)| !n.is_empty()).collect()
}

/// A DMX value as the library writes it: a number, a number in a string, or a percentage.
fn dmx_value(v: &Value, max: f64) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => match s.trim().strip_suffix('%') {
            Some(p) => p.trim().parse::<f64>().ok().map(|p| p / 100.0 * max),
            None => s.trim().parse().ok(),
        },
        _ => None,
    }
}

/// A channel's definition, read for what Kairo needs.
struct Chan {
    role: Role,
    /// The value to hold when the role is `None`.
    hold: u8,
    /// How many fine channels it has (the value is in `8 * (fine + 1)` bits).
    fine: u32,
}

fn capabilities(ch: &Value) -> Vec<&Value> {
    match (ch.get("capability"), ch.get("capabilities").and_then(Value::as_array)) {
        (Some(c), _) => vec![c],
        (None, Some(a)) => a.iter().collect(),
        _ => vec![],
    }
}

fn read_channel(ch: &Value) -> Chan {
    let fine = ch.get("fineChannelAliases").and_then(Value::as_array).map_or(0, |a| a.len() as u32).min(2);
    let bits = 8 * (fine + 1);
    let max = f64::from(2u32.pow(bits) - 1);
    let to8 = |v: f64| ((v.max(0.0).min(max)) / 2f64.powi(8 * fine as i32)).floor().min(255.0) as u8;
    let caps = capabilities(ch);
    fn kind(c: &Value) -> &str {
        c.get("type").and_then(Value::as_str).unwrap_or("")
    }
    let first = caps.iter().find(|c| kind(c) != "NoFunction").copied();
    let role = match first {
        Some(c) => match (kind(c), c.get("color").and_then(Value::as_str)) {
            ("Pan", _) => Role::Pan,
            ("Tilt", _) => Role::Tilt,
            ("Intensity", _) => Role::Dimmer,
            ("ColorIntensity", Some("Red")) => Role::Red,
            ("ColorIntensity", Some("Green")) => Role::Green,
            ("ColorIntensity", Some("Blue")) => Role::Blue,
            ("ColorIntensity", Some("White")) => Role::White,
            _ => Role::None,
        },
        None => Role::None,
    };
    // Held at: the channel's own default; else, for a shutter or strobe, the start of its "open" range.
    let open = caps.iter().find(|c| c.get("shutterEffect").and_then(Value::as_str) == Some("Open")).and_then(|c| c.get("dmxRange")?.as_array()?.first().and_then(|v| dmx_value(v, max)));
    let hold = ch.get("defaultValue").and_then(|v| dmx_value(v, max)).or(open).map_or(0, to8);
    Chan { role, hold, fine }
}

/// Reads one definition. `maker` is the maker's display name ("" when the file came alone) and `key` the
/// `maker/file` name the id is made from. The error says why a file was passed over.
pub fn parse(text: &str, maker: &str, key: &str) -> Result<Definition, String> {
    let v: Value = serde_json::from_str(text).map_err(|_| "not a fixture file".to_string())?;
    let name = clean(v.get("name").and_then(Value::as_str).ok_or("no name")?);
    if name.is_empty() {
        return Err("no name".into());
    }
    let avail = v.get("availableChannels").and_then(Value::as_object).ok_or("no channels listed")?;
    let mut chans: BTreeMap<&str, Chan> = BTreeMap::new();
    // A fine channel is named by its coarse one: alias name -> (coarse name, which fine channel).
    let mut alias: BTreeMap<&str, (&str, usize)> = BTreeMap::new();
    for (k, ch) in avail {
        chans.insert(k, read_channel(ch));
        if let Some(a) = ch.get("fineChannelAliases").and_then(Value::as_array) {
            for (i, n) in a.iter().filter_map(Value::as_str).enumerate() {
                alias.insert(n, (k, i));
            }
        }
    }
    // Pixel-matrix lights name their channels by a rule; the modes that use one are passed over.
    let mut modes = Vec::new();
    for m in v.get("modes").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]) {
        let Some(list) = m.get("channels").and_then(Value::as_array) else { continue };
        let mode_name = clean(m.get("name").and_then(Value::as_str).unwrap_or(""));
        if mode_name.is_empty() || list.is_empty() || list.len() > MAX_PROFILE_CHANNELS || list.iter().any(Value::is_object) {
            continue;
        }
        let (mut roles, mut hold) = (Vec::new(), Vec::new());
        for entry in list {
            let (role, held) = match entry.as_str() {
                None => (Role::None, 0),
                Some(n) => match (chans.get(n), alias.get(n)) {
                    (Some(c), _) => (c.role, if c.role == Role::None { c.hold } else { 0 }),
                    (None, Some((parent, i))) => {
                        let p = &chans[parent];
                        // Only the first fine channel of a pan or tilt is used; any other is held at 0.
                        match (p.role, *i, p.fine) {
                            (Role::Pan, 0, _) => (Role::PanFine, 0),
                            (Role::Tilt, 0, _) => (Role::TiltFine, 0),
                            _ => (Role::None, 0),
                        }
                    }
                    (None, None) => (Role::None, 0),
                },
            };
            roles.push(role);
            hold.push(held);
        }
        let usable = roles.iter().any(|r| !matches!(r, Role::None | Role::PanFine | Role::TiltFine));
        if !usable {
            continue;
        }
        let kind = match roles.as_slice() {
            [Role::Dimmer] => Some(FixtureKind::Dimmer),
            [Role::Red, Role::Green, Role::Blue] => Some(FixtureKind::Rgb),
            [Role::Red, Role::Green, Role::Blue, Role::White] => Some(FixtureKind::Rgbw),
            _ => None,
        };
        let footprint = roles.len();
        modes.push(match kind {
            Some(kind) => Mode { name: mode_name, kind, roles: vec![], hold: vec![], footprint },
            None => Mode { name: mode_name, kind: FixtureKind::Moving, roles, hold, footprint },
        });
    }
    if modes.is_empty() {
        return Err("it has nothing Kairo can set (no dimmer, colour or aim), or only a pixel layout".into());
    }
    let id = slug(key);
    if id.is_empty() {
        return Err("no file name".into());
    }
    Ok(Definition { id, maker: clean(maker), name, modes })
}

/// The definitions that match what was typed: every word must be in the maker's name or the model's,
/// those that start with the first word first. At most `limit`.
pub fn search<'a>(all: &'a [Definition], query: &str, limit: usize) -> Vec<&'a Definition> {
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    let mut hits: Vec<(bool, &Definition)> = all.iter().filter_map(|d| {
        let text = format!("{} {}", d.maker, d.name).to_lowercase();
        words.iter().all(|w| text.contains(w.as_str())).then(|| (words.first().is_some_and(|w| text.starts_with(w.as_str())), d))
    }).collect();
    hits.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| (a.1.maker.to_lowercase(), a.1.name.to_lowercase()).cmp(&(b.1.maker.to_lowercase(), b.1.name.to_lowercase()))));
    hits.into_iter().take(limit).map(|(_, d)| d).collect()
}

/// Adds `new` to `all`, replacing a definition with the same id. True when it replaced one.
pub fn merge(all: &mut Vec<Definition>, new: Definition) -> bool {
    match all.iter().position(|d| d.id == new.id) {
        Some(i) => {
            all[i] = new;
            true
        }
        None => {
            all.push(new);
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAR: &str = r#"{
        "name": "Mega Par",
        "availableChannels": {
            "Dimmer": {"capability": {"type": "Intensity"}},
            "Red": {"capability": {"type": "ColorIntensity", "color": "Red"}},
            "Green": {"capability": {"type": "ColorIntensity", "color": "Green"}},
            "Blue": {"capability": {"type": "ColorIntensity", "color": "Blue"}},
            "Strobe": {"defaultValue": 0, "capabilities": [
                {"dmxRange": [0, 9], "type": "ShutterStrobe", "shutterEffect": "Open"},
                {"dmxRange": [10, 255], "type": "ShutterStrobe", "shutterEffect": "Strobe", "speedStart": "slow", "speedEnd": "fast"}]}
        },
        "modes": [
            {"name": "3-channel", "channels": ["Red", "Green", "Blue"]},
            {"name": "5-channel", "channels": ["Dimmer", "Red", "Green", "Blue", "Strobe"]},
            {"name": "Matrix", "channels": [{"insert": "matrixChannels", "repeatFor": "eachPixelXYZ", "channelOrder": "perPixel", "templateChannels": []}]}
        ]
    }"#;

    const HEAD: &str = r#"{
        "name": "Spot 60",
        "availableChannels": {
            "Pan": {"fineChannelAliases": ["Pan fine"], "capability": {"type": "Pan", "angleStart": "0deg", "angleEnd": "540deg"}},
            "Tilt": {"fineChannelAliases": ["Tilt fine"], "capability": {"type": "Tilt"}},
            "Shutter": {"defaultValue": "50%", "capabilities": [{"dmxRange": [0, 3], "type": "ShutterStrobe", "shutterEffect": "Closed"}, {"dmxRange": [4, 7], "type": "ShutterStrobe", "shutterEffect": "Open"}]},
            "Dimmer": {"capability": {"type": "Intensity"}},
            "Gobo": {"capability": {"type": "WheelSlot", "slotNumber": 1}},
            "Colour": {"capability": {"type": "NoFunction"}}
        },
        "modes": [{"name": "16-bit", "channels": ["Pan", "Pan fine", "Tilt", "Tilt fine", "Shutter", "Dimmer", "Gobo", null, "Colour"]}]
    }"#;

    #[test]
    fn a_par_gives_its_exact_kinds_and_a_profile_for_the_rest() {
        let d = parse(PAR, "American DJ", "american-dj/mega-par").unwrap();
        assert_eq!((d.id.as_str(), d.maker.as_str(), d.name.as_str()), ("american-dj-mega-par", "American DJ", "Mega Par"));
        assert_eq!(d.modes.len(), 2, "the pixel-matrix mode is passed over");
        assert_eq!((d.modes[0].kind, d.modes[0].footprint, d.modes[0].name.as_str()), (FixtureKind::Rgb, 3, "3-channel"));
        let m = &d.modes[1];
        assert_eq!(m.kind, FixtureKind::Moving, "five channels with a strobe is a profile");
        assert_eq!(m.roles, vec![Role::Dimmer, Role::Red, Role::Green, Role::Blue, Role::None]);
        assert_eq!(m.hold, vec![0, 0, 0, 0, 0], "the strobe channel is held in its open range");
    }

    #[test]
    fn a_head_gets_pan_tilt_fine_channels_and_held_values() {
        let d = parse(HEAD, "", "spot-60").unwrap();
        let m = &d.modes[0];
        assert_eq!(m.roles, vec![Role::Pan, Role::PanFine, Role::Tilt, Role::TiltFine, Role::None, Role::Dimmer, Role::None, Role::None, Role::None]);
        assert_eq!(m.hold[4], 127, "the shutter's own default (50%) keeps it open, not closed");
        assert_eq!(d.maker, "");
    }

    #[test]
    fn a_shutter_with_no_default_is_held_where_it_opens() {
        let t = r#"{"name":"X","availableChannels":{"S":{"capabilities":[{"dmxRange":[0,31],"type":"ShutterStrobe","shutterEffect":"Closed"},{"dmxRange":[32,63],"type":"ShutterStrobe","shutterEffect":"Open"}]},"D":{"capability":{"type":"Intensity"}}},"modes":[{"name":"2","channels":["S","D"]}]}"#;
        assert_eq!(parse(t, "", "x").unwrap().modes[0].hold, vec![32, 0]);
    }

    #[test]
    fn a_default_on_a_16_bit_channel_is_cut_to_its_coarse_byte() {
        let t = r#"{"name":"X","availableChannels":{"Z":{"fineChannelAliases":["Z fine"],"defaultValue":"50%","capability":{"type":"Zoom"}},"D":{"capability":{"type":"Intensity"}}},"modes":[{"name":"2","channels":["Z","Z fine","D"]}]}"#;
        assert_eq!(parse(t, "", "x").unwrap().modes[0].hold, vec![127, 0, 0]);
    }

    #[test]
    fn single_dimmers_and_rgbw_are_the_fixed_kinds() {
        let t = r#"{"name":"X","availableChannels":{"D":{"capability":{"type":"Intensity"}},"R":{"capability":{"type":"ColorIntensity","color":"Red"}},"G":{"capability":{"type":"ColorIntensity","color":"Green"}},"B":{"capability":{"type":"ColorIntensity","color":"Blue"}},"W":{"capability":{"type":"ColorIntensity","color":"White"}}},"modes":[{"name":"1","channels":["D"]},{"name":"4","channels":["R","G","B","W"]}]}"#;
        let d = parse(t, "", "x").unwrap();
        assert_eq!(d.modes.iter().map(|m| m.kind).collect::<Vec<_>>(), vec![FixtureKind::Dimmer, FixtureKind::Rgbw]);
    }

    #[test]
    fn files_that_are_not_fixtures_or_have_nothing_to_set_are_passed_over_with_a_reason() {
        assert!(parse("not json", "", "x").unwrap_err().contains("not a fixture"));
        assert!(parse("{}", "", "x").unwrap_err().contains("no name"));
        assert!(parse(r#"{"name":"Fog"}"#, "", "x").unwrap_err().contains("no channels"));
        let smoke = r#"{"name":"Fog","availableChannels":{"F":{"capability":{"type":"Fog"}}},"modes":[{"name":"1","channels":["F"]}]}"#;
        assert!(parse(smoke, "", "x").unwrap_err().contains("nothing Kairo can set"));
        let many = format!(r#"{{"name":"Big","availableChannels":{{"D":{{"capability":{{"type":"Intensity"}}}}}},"modes":[{{"name":"Big","channels":[{}]}}]}}"#, vec![r#""D""#; 41].join(","));
        assert!(parse(&many, "", "x").is_err(), "more channels than Kairo takes");
    }

    #[test]
    fn names_are_cleaned_and_ids_are_slugs() {
        assert_eq!(slug("American DJ/Mega Par 64!"), "american-dj-mega-par-64");
        assert_eq!(slug("///"), "");
        assert_eq!(pretty("american-dj"), "American Dj");
        let t = "{\"name\":\"A\\u0007B\",\"availableChannels\":{\"D\":{\"capability\":{\"type\":\"Intensity\"}}},\"modes\":[{\"name\":\"m\",\"channels\":[\"D\"]}]}";
        assert_eq!(parse(t, "", "k").unwrap().name, "AB");
    }

    #[test]
    fn the_makers_list_gives_display_names() {
        let m = manufacturers(r#"{"$schema":"x","american-dj":{"name":"American DJ","website":"x"},"bad":{"name":""},"worse":5}"#);
        assert_eq!(m.get("american-dj").map(String::as_str), Some("American DJ"));
        assert_eq!(m.len(), 1);
        assert!(manufacturers("nope").is_empty());
    }

    #[test]
    fn search_matches_every_word_in_maker_or_model_and_puts_prefixes_first() {
        let mk = |maker: &str, name: &str| Definition { id: slug(&format!("{maker}-{name}")), maker: maker.into(), name: name.into(), modes: vec![] };
        let all = vec![mk("Chauvet", "SlimPAR 56"), mk("American DJ", "Mega Par"), mk("Eurolite", "LED PAR 64"), mk("Par Co", "X")];
        let names = |q: &str| search(&all, q, 10).iter().map(|d| d.name.as_str()).collect::<Vec<_>>();
        assert_eq!(names("par"), vec!["X", "Mega Par", "SlimPAR 56", "LED PAR 64"], "a maker that starts with it comes first, then by maker");
        assert_eq!(names("euro 64"), vec!["LED PAR 64"]);
        assert_eq!(names("zzz"), Vec::<&str>::new());
        assert_eq!(search(&all, "par", 2).len(), 2, "capped");
        assert_eq!(search(&all, "", 10).len(), 4, "no words lists everything, up to the cap");
    }

    #[test]
    fn importing_again_replaces_the_same_light() {
        let mut all = vec![];
        let d = parse(PAR, "A", "a/par").unwrap();
        assert!(!merge(&mut all, d.clone()));
        assert!(merge(&mut all, d));
        assert_eq!(all.len(), 1);
    }
}
