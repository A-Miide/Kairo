//! The kinds of light a volunteer can pick, in plain words, and the output kinds a setup can send to.
//!
//! A kind is a fixture kind plus, for a moving head, a channel profile. The page shows `name`,
//! `blurb` and `icon`; nothing here needs the words "channel" or "DMX" to be understood.
//! Output kinds are a list so another way to reach the lights can be added without touching the setup flow:
//! a network box (Art-Net, sACN) or a USB adapter.

use serde::Serialize;

use crate::model::{AimPoint, Fixture, FixtureKind, Profile, Protocol, Role};

/// What a light does in a mood: wash lights take a colour, spots a level, heads aim at a spot.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Job {
    Wash,
    Spot,
    Head,
}

#[derive(Clone, Debug, Serialize)]
pub struct LightType {
    pub id: &'static str,
    /// Plain name: "Colour wash".
    pub name: &'static str,
    /// One short line of what it is.
    pub blurb: &'static str,
    /// Which picture the page draws: `spot`, `wash` or `head`.
    pub icon: &'static str,
    pub job: Job,
    /// Channels it takes (shown only under Advanced).
    pub footprint: usize,
    #[serde(skip)]
    kind: FixtureKind,
    #[serde(skip)]
    roles: &'static [Role],
}

use Role::{Blue, Dimmer, Green, None as Unused, Pan, PanFine, Red, Shutter, Tilt, TiltFine, White};

const HEAD_8: &[Role] = &[Pan, Tilt, Dimmer, Red, Green, Blue, White, Shutter];
const HEAD_10: &[Role] = &[Pan, PanFine, Tilt, TiltFine, Dimmer, Red, Green, Blue, White, Shutter];
const HEAD_12: &[Role] = &[Pan, PanFine, Tilt, TiltFine, Unused, Dimmer, Shutter, Red, Green, Blue, White, Unused];

const TYPES: &[LightType] = &[
    LightType { id: "dimmer", name: "Single-colour light", blurb: "A light that only goes brighter or dimmer.", icon: "spot", job: Job::Spot, footprint: 1, kind: FixtureKind::Dimmer, roles: &[] },
    LightType { id: "rgb-wash", name: "Colour wash", blurb: "Floods the stage in any colour.", icon: "wash", job: Job::Wash, footprint: 3, kind: FixtureKind::Rgb, roles: &[] },
    LightType { id: "rgbw-wash", name: "Colour wash with white", blurb: "Any colour, plus a clean white.", icon: "wash", job: Job::Wash, footprint: 4, kind: FixtureKind::Rgbw, roles: &[] },
    LightType { id: "head-8", name: "Moving head", blurb: "Points a beam wherever you aim it.", icon: "head", job: Job::Head, footprint: 8, kind: FixtureKind::Moving, roles: HEAD_8 },
    LightType { id: "head-10", name: "Moving head, smooth", blurb: "A moving head with fine aim.", icon: "head", job: Job::Head, footprint: 10, kind: FixtureKind::Moving, roles: HEAD_10 },
    LightType { id: "head-12", name: "Moving head, wide range", blurb: "A moving head with fine aim and extras.", icon: "head", job: Job::Head, footprint: 12, kind: FixtureKind::Moving, roles: HEAD_12 },
];

/// Every kind a volunteer can pick, in the order the picker shows them.
pub fn types() -> &'static [LightType] {
    TYPES
}

pub fn by_id(id: &str) -> Option<&'static LightType> {
    TYPES.iter().find(|t| t.id == id)
}

/// The kinds a light with this many channels could be, best guess first. Used when RDM tells us a
/// light's size but not what it is: the volunteer still confirms.
pub fn by_footprint(footprint: usize) -> Vec<&'static LightType> {
    TYPES.iter().filter(|t| t.footprint == footprint).collect()
}

impl LightType {
    /// A fixture of this kind with the given identity and place; `profile` and `model` filled in.
    /// A moving head starts with an aim that spreads across the stage; it is a starting guess, not a
    /// measurement of the real light.
    pub fn fixture(&self, id: &str, name: &str, universe: u16, address: u16, x: f32, y: f32) -> Fixture {
        let profile = (self.kind == FixtureKind::Moving).then(|| Profile {
            channels: self.roles.to_vec(),
            aim: vec![
                AimPoint { x: 0.0, y: 0.0, pan: 0.25, tilt: 0.30 },
                AimPoint { x: 1.0, y: 1.0, pan: 0.75, tilt: 0.70 },
            ],
            hold: vec![],
        });
        Fixture { id: id.into(), name: name.into(), kind: self.kind, universe, address, group: String::new(), x, y, z: 0.7, profile, model: self.id.into(), placed: false, rdm: None }
    }
}

/// A way to reach the lights.
#[derive(Clone, Debug, Serialize)]
pub struct OutputKind {
    pub id: &'static str,
    pub name: &'static str,
    pub blurb: &'static str,
    /// False for kinds named but not built yet.
    pub available: bool,
}

const OUTPUTS: &[OutputKind] = &[
    OutputKind { id: "artnet", name: "Network box", blurb: "A lighting box on your network (Art-Net).", available: true },
    OutputKind { id: "sacn", name: "Network box, sACN", blurb: "A lighting box that listens for sACN.", available: true },
    OutputKind { id: "usb", name: "USB adapter", blurb: "A small box that plugs into this computer and into the lights' cable.", available: true },
];

pub fn outputs() -> &'static [OutputKind] {
    OUTPUTS
}

impl OutputKind {
    pub fn protocol(id: &str) -> Option<Protocol> {
        match id {
            "artnet" => Some(Protocol::Artnet),
            "sacn" => Some(Protocol::Sacn),
            "usb" => Some(Protocol::Usb),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_kind_has_its_own_size() {
        for t in types() {
            let f = t.fixture("a", "A", 1, 1, 0.5, 0.5);
            assert_eq!(f.channel_count(), t.footprint, "{} says {} channels", t.id, t.footprint);
            assert_eq!(f.model, t.id);
        }
        let ids: Vec<_> = types().iter().map(|t| t.id).collect();
        let mut sorted = ids.clone();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(ids.len(), sorted.len(), "ids are unique");
    }

    #[test]
    fn names_stay_plain() {
        for t in types() {
            let words = format!("{} {}", t.name, t.blurb).to_lowercase();
            for banned in ["universe", "channel", "dmx"] {
                assert!(!words.contains(banned), "{} mentions {banned}", t.id);
            }
        }
    }

    #[test]
    fn a_size_leads_to_the_kinds_that_fit() {
        assert_eq!(by_footprint(3).iter().map(|t| t.id).collect::<Vec<_>>(), vec!["rgb-wash"]);
        assert!(by_footprint(7).is_empty());
        assert!(by_id("head-8").is_some() && by_id("nope").is_none());
    }

    #[test]
    fn output_kinds_map_to_protocols() {
        assert_eq!(OutputKind::protocol("sacn"), Some(Protocol::Sacn));
        assert_eq!(OutputKind::protocol("usb"), Some(Protocol::Usb));
        assert_eq!(OutputKind::protocol("midi"), None);
        assert!(outputs().iter().all(|o| o.available && OutputKind::protocol(o.id).is_some()));
    }
}
