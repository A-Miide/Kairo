//! What the operator sets up: the output, the patch of fixtures and the scenes.
//! Saved by the server as the `lighting` setting; `Config::validate` is the one
//! gate every change passes, so nothing the UI (or anything else on this
//! computer) sends can reach a socket unchecked.

use std::collections::{BTreeMap, HashSet};
use std::net::Ipv4Addr;

use serde::{Deserialize, Serialize};

use crate::CHANNELS;

pub const MAX_FIXTURES: usize = 128;
pub const MAX_SCENES: usize = 100;
pub const MAX_FADE: f32 = 60.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    /// Art-Net 4, UDP 6454.
    #[default]
    Artnet,
    /// sACN (E1.31), UDP 5568.
    Sacn,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FixtureKind {
    /// One channel: intensity.
    Dimmer,
    /// Three channels: red, green, blue.
    Rgb,
    /// Four channels: red, green, blue, white.
    Rgbw,
}

impl FixtureKind {
    pub fn channels(self) -> usize {
        match self {
            FixtureKind::Dimmer => 1,
            FixtureKind::Rgb => 3,
            FixtureKind::Rgbw => 4,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Fixture {
    pub id: String,
    pub name: String,
    pub kind: FixtureKind,
    /// 1-based. Art-Net sends it as universe - 1 (a console's "universe 1" is Art-Net 0).
    pub universe: u16,
    /// First channel, 1..=512.
    pub address: u16,
}

/// How one fixture looks in a scene: a level from 0 to 100 and, for colour fixtures, a colour.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SceneLevel {
    pub fixture: String,
    pub level: u8,
    #[serde(default = "white")]
    pub color: String,
}

fn white() -> String {
    "#ffffff".into()
}

/// A cue in a lighting program (Lightkey) that goes with the scene.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LightCue {
    pub page: String,
    pub name: String,
}

/// A look: every fixture not named here goes dark. `fade` is the seconds to get there.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Scene {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub fade: f32,
    #[serde(default)]
    pub levels: Vec<SceneLevel>,
    #[serde(default)]
    pub cue: Option<LightCue>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub protocol: Protocol,
    /// Where DMX goes: an IPv4 address (a node, or a broadcast address such as
    /// 255.255.255.255), or `multicast` for sACN's own groups.
    #[serde(default = "broadcast")]
    pub address: String,
    /// Where a lighting program that takes OSC listens, for a scene's cue.
    #[serde(default = "local")]
    pub cue_host: String,
    #[serde(default = "cue_port")]
    pub cue_port: u16,
    #[serde(default)]
    pub fixtures: Vec<Fixture>,
    #[serde(default)]
    pub scenes: Vec<Scene>,
}

fn broadcast() -> String {
    "255.255.255.255".into()
}
fn local() -> String {
    "127.0.0.1".into()
}
fn cue_port() -> u16 {
    crate::osc::LIGHTKEY_PORT
}

impl Default for Config {
    fn default() -> Self {
        Config { enabled: false, protocol: Protocol::Artnet, address: broadcast(), cue_host: local(), cue_port: cue_port(), fixtures: vec![], scenes: vec![] }
    }
}

fn valid_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 40 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// `#rrggbb` as three bytes.
pub fn parse_color(s: &str) -> Option<[u8; 3]> {
    let h = s.strip_prefix('#')?;
    if h.len() != 6 || !h.is_ascii() { return None; }
    let n = u32::from_str_radix(h, 16).ok()?;
    Some([(n >> 16) as u8, (n >> 8) as u8, n as u8])
}

impl Config {
    /// The destination for a unicast or broadcast send, or `None` for multicast.
    pub fn destination(&self) -> Option<Ipv4Addr> {
        self.address.trim().parse().ok()
    }

    /// `Ok` when the whole setup can be used; otherwise the first problem, in plain words.
    pub fn validate(&self) -> Result<(), String> {
        let multicast = self.address.trim().eq_ignore_ascii_case("multicast");
        if multicast && self.protocol != Protocol::Sacn {
            return Err("Multicast is for sACN only. Enter the address of the lighting node.".into());
        }
        if !multicast && self.address.trim().parse::<Ipv4Addr>().is_err() {
            return Err("The output address must be an IP address such as 192.168.1.50.".into());
        }
        if self.cue_host.trim().parse::<Ipv4Addr>().is_err() {
            return Err("The lighting program's address must be an IP address such as 127.0.0.1.".into());
        }
        if self.cue_port < 1024 {
            return Err("The lighting program's port must be 1024 or higher.".into());
        }
        if self.fixtures.len() > MAX_FIXTURES { return Err(format!("At most {MAX_FIXTURES} fixtures.")); }
        if self.scenes.len() > MAX_SCENES { return Err(format!("At most {MAX_SCENES} scenes.")); }
        let max_universe = if self.protocol == Protocol::Sacn { 63999 } else { 32768 };
        let mut ids = HashSet::new();
        let mut used: BTreeMap<u16, Vec<(u16, u16, &str)>> = BTreeMap::new();
        for f in &self.fixtures {
            if !valid_id(&f.id) || !ids.insert(f.id.as_str()) { return Err("A fixture has a missing or repeated id.".into()); }
            if f.name.trim().is_empty() || f.name.chars().count() > 40 { return Err("Every fixture needs a name of up to 40 characters.".into()); }
            if f.universe < 1 || f.universe > max_universe { return Err(format!("{}: the universe must be 1 to {max_universe}.", f.name)); }
            let last = f.address as usize + f.kind.channels() - 1;
            if f.address < 1 || last > CHANNELS { return Err(format!("{}: its channels must fit in 1 to 512.", f.name)); }
            let (a, b) = (f.address, last as u16);
            if let Some((_, _, other)) = used.entry(f.universe).or_default().iter().find(|(x, y, _)| a <= *y && *x <= b) {
                return Err(format!("{} and {} share a channel in universe {}.", f.name, other, f.universe));
            }
            used.entry(f.universe).or_default().push((a, b, f.name.as_str()));
        }
        let mut scene_ids = HashSet::new();
        for s in &self.scenes {
            if !valid_id(&s.id) || !scene_ids.insert(s.id.as_str()) { return Err("A scene has a missing or repeated id.".into()); }
            if s.name.trim().is_empty() || s.name.chars().count() > 40 { return Err("Every scene needs a name of up to 40 characters.".into()); }
            if !s.fade.is_finite() || !(0.0..=MAX_FADE).contains(&s.fade) { return Err(format!("{}: the fade must be 0 to {MAX_FADE} seconds.", s.name)); }
            let mut seen = HashSet::new();
            for l in &s.levels {
                if !ids.contains(l.fixture.as_str()) { return Err(format!("{}: a level names a fixture that is no longer patched.", s.name)); }
                if !seen.insert(l.fixture.as_str()) { return Err(format!("{}: a fixture appears twice.", s.name)); }
                if l.level > 100 { return Err(format!("{}: a level is over 100.", s.name)); }
                if parse_color(&l.color).is_none() { return Err(format!("{}: a colour isn't in the form #rrggbb.", s.name)); }
            }
            if let Some(c) = &s.cue {
                if crate::osc::lightkey_address(&c.page, &c.name).is_none() {
                    return Err(format!("{}: the cue's page and name can't be empty or contain a /.", s.name));
                }
            }
        }
        Ok(())
    }
}

/// The channel values (0.0 to 255.0) a fixture takes for a level and colour.
/// Dimmer: intensity. RGB: the colour scaled by the level. RGBW: the white part
/// of the colour moves to the white channel, so white is a true white.
pub fn channel_values(kind: FixtureKind, level: u8, color: &str) -> Vec<f32> {
    let k = f32::from(level.min(100)) / 100.0;
    let [r, g, b] = parse_color(color).unwrap_or([255, 255, 255]).map(f32::from);
    match kind {
        FixtureKind::Dimmer => vec![k * 255.0],
        FixtureKind::Rgb => vec![r * k, g * k, b * k],
        FixtureKind::Rgbw => {
            let w = r.min(g).min(b);
            vec![(r - w) * k, (g - w) * k, (b - w) * k, w * k]
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn config() -> Config {
        Config {
            enabled: true,
            fixtures: vec![
                Fixture { id: "wash".into(), name: "Stage wash".into(), kind: FixtureKind::Rgb, universe: 1, address: 1 },
                Fixture { id: "spot".into(), name: "Pulpit".into(), kind: FixtureKind::Dimmer, universe: 1, address: 4 },
            ],
            scenes: vec![Scene {
                id: "worship".into(),
                name: "Worship".into(),
                fade: 2.0,
                levels: vec![SceneLevel { fixture: "wash".into(), level: 50, color: "#ff0000".into() }],
                cue: None,
            }],
            ..Config::default()
        }
    }

    #[test]
    fn a_good_setup_passes() {
        assert_eq!(config().validate(), Ok(()));
    }

    #[test]
    fn fixtures_cannot_share_channels() {
        let mut c = config();
        c.fixtures[1].address = 3; // the wash uses 1-3
        assert!(c.validate().unwrap_err().contains("share a channel"));
        c.fixtures[1].address = 4;
        assert!(c.validate().is_ok());
        c.fixtures[1].universe = 2;
        c.fixtures[1].address = 1;
        assert!(c.validate().is_ok(), "the same channels in another universe are fine");
    }

    #[test]
    fn channels_must_fit_the_universe() {
        let mut c = config();
        c.fixtures[0].address = 511; // an RGB needs 511-513
        assert!(c.validate().unwrap_err().contains("512"));
        c.fixtures[0].address = 510;
        assert!(c.validate().is_ok());
        c.fixtures[0].address = 0;
        assert!(c.validate().is_err());
    }

    #[test]
    fn universe_limits_follow_the_protocol() {
        let mut c = config();
        c.fixtures[0].universe = 40000;
        assert!(c.validate().is_err(), "Art-Net has 15 bits");
        c.protocol = Protocol::Sacn;
        c.address = "multicast".into();
        assert!(c.validate().is_ok());
        c.fixtures[0].universe = 64000;
        assert!(c.validate().is_err());
    }

    #[test]
    fn addresses_are_ip_addresses_only() {
        let mut c = config();
        c.address = "lights.local".into();
        assert!(c.validate().is_err(), "no name lookups");
        c.address = "multicast".into();
        assert!(c.validate().is_err(), "multicast is sACN's");
        c.address = "192.168.1.50".into();
        assert!(c.validate().is_ok());
        c.cue_host = "evil.example.com".into();
        assert!(c.validate().is_err());
        c.cue_host = "127.0.0.1".into();
        c.cue_port = 80;
        assert!(c.validate().is_err());
    }

    #[test]
    fn scenes_are_checked() {
        let mut c = config();
        c.scenes[0].fade = 61.0;
        assert!(c.validate().is_err());
        c.scenes[0].fade = f32::NAN;
        assert!(c.validate().is_err());
        c.scenes[0].fade = 1.0;
        c.scenes[0].levels[0].color = "red".into();
        assert!(c.validate().is_err());
        c.scenes[0].levels[0].color = "#00ff00".into();
        c.scenes[0].levels[0].fixture = "gone".into();
        assert!(c.validate().unwrap_err().contains("no longer patched"));
        c.scenes[0].levels[0].fixture = "wash".into();
        c.scenes[0].levels[0].level = 101;
        assert!(c.validate().is_err());
        c.scenes[0].levels[0].level = 100;
        c.scenes[0].cue = Some(LightCue { page: "A/B".into(), name: "x".into() });
        assert!(c.validate().is_err());
        c.scenes[0].cue = Some(LightCue { page: "Sunday".into(), name: "Worship".into() });
        assert!(c.validate().is_ok());
    }

    #[test]
    fn ids_must_be_safe_and_unique() {
        let mut c = config();
        c.fixtures[1].id = "wash".into();
        assert!(c.validate().is_err());
        c.fixtures[1].id = "a b".into();
        assert!(c.validate().is_err());
    }

    #[test]
    fn channel_values_by_kind() {
        assert_eq!(channel_values(FixtureKind::Dimmer, 100, "#123456"), vec![255.0]);
        assert_eq!(channel_values(FixtureKind::Dimmer, 0, "#ffffff"), vec![0.0]);
        assert_eq!(channel_values(FixtureKind::Rgb, 50, "#ff8000"), vec![127.5, 64.0, 0.0]);
        // white moves to the white channel
        assert_eq!(channel_values(FixtureKind::Rgbw, 100, "#ffffff"), vec![0.0, 0.0, 0.0, 255.0]);
        assert_eq!(channel_values(FixtureKind::Rgbw, 100, "#ff8080"), vec![127.0, 0.0, 0.0, 128.0]);
    }
}
