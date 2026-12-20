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
/// An effect's cycle, in seconds.
pub const MIN_PERIOD: f32 = 0.25;
pub const MAX_PERIOD: f32 = 120.0;
pub const MAX_SWATCHES: usize = 24;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    /// Art-Net 4, UDP 6454.
    #[default]
    Artnet,
    /// sACN (E1.31), UDP 5568.
    Sacn,
    /// A USB DMX adapter on this computer: one universe, set in `Config::usb`.
    Usb,
}

/// What a physical fader sets: one light's level, or the master level of a look (a mood).
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum FaderTarget {
    Light { id: String },
    Scene { id: String },
}

/// A fader on a MIDI controller (a control change on `channel`, number `controller`) and what it sets.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Fader {
    /// 1 to 16.
    pub channel: u8,
    /// 0 to 127.
    pub controller: u8,
    pub target: FaderTarget,
}

pub const MAX_FADERS: usize = 64;
pub const MAX_BUTTONS: usize = 96;
pub const MAX_CUE_STEPS: usize = 200;
/// The button grid is this many squares each way.
pub const BUTTON_GRID: u16 = 12;

/// The USB DMX adapter lights are sent to when the protocol is `Usb`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsbOutput {
    /// The serial port's name ("COM3", "/dev/cu.usbserial-X").
    #[serde(default)]
    pub port: String,
    #[serde(default)]
    pub family: crate::usb::Family,
    /// The one universe (from 1) the adapter sends.
    #[serde(default = "first_universe")]
    pub universe: u16,
}

fn first_universe() -> u16 {
    1
}

impl Default for UsbOutput {
    fn default() -> Self {
        UsbOutput { port: String::new(), family: Default::default(), universe: 1 }
    }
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
    /// A moving head: its channels are its profile's, in order.
    Moving,
}

impl FixtureKind {
    /// Channels of the fixed kinds; a moving head's come from its profile.
    pub fn channels(self) -> usize {
        match self {
            FixtureKind::Dimmer => 1,
            FixtureKind::Rgb => 3,
            FixtureKind::Rgbw => 4,
            FixtureKind::Moving => 0,
        }
    }
}

/// What one channel of a moving head does.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Role {
    Pan,
    PanFine,
    Tilt,
    TiltFine,
    Dimmer,
    Red,
    Green,
    Blue,
    White,
    /// Open (255) while the light is on, closed (0) when it is off.
    Shutter,
    /// Held at 0 (speed "fastest", colour wheel "open", gobo "none" on most fixtures).
    None,
}

/// Where the head points for one spot on the stage, set once by the operator: pan and tilt from 0 to 1.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct AimPoint {
    pub x: f32,
    pub y: f32,
    pub pan: f32,
    pub tilt: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Profile {
    pub channels: Vec<Role>,
    /// Two spots on the stage and where the head pointed for each. With both, any spot is reached by
    /// going between them (pan with the stage's width, tilt with its depth); without, the head stays home.
    #[serde(default)]
    pub aim: Vec<AimPoint>,
    /// The value each `None` channel is held at (an open shutter, a "no effect" range), in channel order;
    /// a channel past the end of this list is held at 0. Set for lights imported from a fixture library.
    #[serde(default)]
    pub hold: Vec<u8>,
}

pub const MAX_PROFILE_CHANNELS: usize = 40;

impl Profile {
    /// Pan and tilt (0 to 1) that point at a spot on the stage, from the two set spots; home (the middle) until both are set.
    pub fn pan_tilt(&self, x: f32, y: f32) -> (f32, f32) {
        let [a, b] = match self.aim.as_slice() {
            [a, b, ..] => [*a, *b],
            _ => return (0.5, 0.5),
        };
        let between = |v: f32, va: f32, vb: f32, oa: f32, ob: f32| {
            if (vb - va).abs() < 1e-3 { return (oa + ob) / 2.0; }
            (oa + (v - va) / (vb - va) * (ob - oa)).clamp(0.0, 1.0)
        };
        (between(x, a.x, b.x, a.pan, b.pan), between(y, a.y, b.y, a.tilt, b.tilt))
    }
}

impl Profile {
    /// The spot on the stage a head points at for a pan and tilt (0 to 1), the other way round from `pan_tilt`;
    /// `None` until two spots are set, or when they don't tell the two directions apart.
    pub fn spot(&self, pan: f32, tilt: f32) -> Option<[f32; 2]> {
        let [a, b] = match self.aim.as_slice() {
            [a, b, ..] => [*a, *b],
            _ => return None,
        };
        let apart = |va: f32, vb: f32, oa: f32, ob: f32| (vb - va).abs() >= 1e-3 && (ob - oa).abs() >= 1e-3;
        if !apart(a.pan, b.pan, a.x, b.x) || !apart(a.tilt, b.tilt, a.y, b.y) { return None; }
        let x = a.x + (pan - a.pan) / (b.pan - a.pan) * (b.x - a.x);
        let y = a.y + (tilt - a.tilt) / (b.tilt - a.tilt) * (b.y - a.y);
        Some([x.clamp(0.0, 1.0), y.clamp(0.0, 1.0)])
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
    /// The group a look sets it with ("Front wash", "Stage"); empty for "Lights".
    #[serde(default)]
    pub group: String,
    /// Where it hangs on the stage picture, 0 to 1 across (left to right) and down (back to front).
    #[serde(default = "middle")]
    pub x: f32,
    #[serde(default = "middle")]
    pub y: f32,
    /// How high it hangs, 0 (floor) to 1 (the top of the rig). An older setup has none: it is taken as hung high.
    #[serde(default = "hung")]
    pub z: f32,
    /// A moving head's channels and aim.
    #[serde(default)]
    pub profile: Option<Profile>,
    /// The kind of light it is, by its id in `catalog` ("rgb-wash"); empty for one set up by hand.
    #[serde(default)]
    pub model: String,
    /// True once the light has been put on the stage picture (`x` and `y` mean something).
    #[serde(default)]
    pub placed: bool,
    /// Where RDM found it: the box it hangs off and its id, so it can be made to blink.
    #[serde(default)]
    pub rdm: Option<RdmRef>,
}

/// A light found through RDM: the Art-Net box it is behind and its RDM id (`mmmm:dddddddd`, hex).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RdmRef {
    pub node: String,
    pub uid: String,
}

/// `mmmm:dddddddd` in hex: a manufacturer id and a device id.
pub fn valid_rdm_uid(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 13 && b[4] == b':' && b.iter().enumerate().all(|(i, c)| i == 4 || c.is_ascii_hexdigit())
}

fn middle() -> f32 {
    0.5
}

fn hung() -> f32 {
    0.7
}

impl Fixture {
    pub fn channel_count(&self) -> usize {
        match (&self.kind, &self.profile) {
            (FixtureKind::Moving, Some(p)) => p.channels.len(),
            (FixtureKind::Moving, None) => 0,
            (k, _) => k.channels(),
        }
    }
}

/// How one fixture looks in a scene: a level from 0 to 100 and, for colour fixtures, a colour.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SceneLevel {
    pub fixture: String,
    pub level: u8,
    #[serde(default = "white")]
    pub color: String,
    /// The colour a slow fade drifts to and back from (the look's effect is `Drift`).
    #[serde(default)]
    pub color2: Option<String>,
    /// For a moving head: the spot on the stage it points at (x, y from 0 to 1); home when none.
    #[serde(default)]
    pub aim: Option<[f32; 2]>,
}

fn white() -> String {
    "#ffffff".into()
}

/// What controls the lights. Kairo sends light levels only when it is in control itself; a desk or a lighting program is
/// sent each look's cue, and does the rest.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Control {
    #[default]
    Kairo,
    Desk,
    Program,
}

/// A cue in a lighting program that goes with the scene.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LightCue {
    pub page: String,
    pub name: String,
}

/// What a look does once it is up.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum EffectKind {
    /// Holds still.
    #[default]
    Still,
    /// Drifts to each light's second colour and back, once a period.
    Drift,
    /// Flashes up on each beat and falls back: the tempo from MIDI clock, else once a period.
    Pulse,
    /// Brightness sweeps across the stage in the effect's direction.
    Wave,
    /// One light after another in the effect's direction (one a beat when MIDI clock arrives).
    Chase,
    /// Every light swells and dims together.
    Breathe,
    /// Lights twinkle at random over a dimmed look.
    Sparkle,
}

/// The way a Wave or a Chase moves across the stage.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    #[default]
    LeftRight,
    RightLeft,
    CenterOut,
    BackFront,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Effect {
    #[serde(default)]
    pub kind: EffectKind,
    /// Seconds for one cycle.
    #[serde(default = "default_period")]
    pub period: f32,
    #[serde(default)]
    pub direction: Direction,
}

fn default_period() -> f32 {
    8.0
}

impl Default for Effect {
    fn default() -> Self {
        Effect { kind: EffectKind::Still, period: default_period(), direction: Direction::LeftRight }
    }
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
    /// The cue on a lighting desk, sent when a desk controls the lights.
    #[serde(default)]
    pub desk: Option<crate::desk::DeskCue>,
    #[serde(default)]
    pub effect: Effect,
}

/// How a cue button acts: a click switches its look on or off, or the look is up only while the button is held.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ButtonMode {
    #[default]
    Toggle,
    Flash,
}

/// One step of the cue list: GO calls the next step's look, with its own fade when it has one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CueStep {
    pub id: String,
    pub scene: String,
    /// Seconds to fade in; the look's own fade when left out.
    #[serde(default)]
    pub fade: Option<f32>,
}

/// A square on the cue-button grid that calls a look.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CueButton {
    pub id: String,
    pub scene: String,
    pub col: u16,
    pub row: u16,
    #[serde(default)]
    pub mode: ButtonMode,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub control: Control,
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
    /// The look each song section calls ("Verse" → a scene id), whatever the song.
    #[serde(default)]
    pub sections: BTreeMap<String, String>,
    /// The church's own colours, offered first when a look is made.
    #[serde(default)]
    pub swatches: Vec<String>,
    #[serde(default)]
    pub usb: UsbOutput,
    /// MIDI faders assigned to lights and looks.
    #[serde(default)]
    pub faders: Vec<Fader>,
    /// The cue-button grid: squares that each call a look.
    #[serde(default)]
    pub buttons: Vec<CueButton>,
    /// The cue list: looks in the order GO calls them.
    #[serde(default)]
    pub cue_list: Vec<CueStep>,
    /// Chases: ordered lists of looks.
    #[serde(default)]
    pub chases: Vec<crate::chase::Chase>,
    /// Light groups that take the colour of what is on the screen.
    #[serde(default)]
    pub follow: crate::live::Follow,
}

fn broadcast() -> String {
    "255.255.255.255".into()
}
fn local() -> String {
    "127.0.0.1".into()
}
fn cue_port() -> u16 {
    crate::osc::PROGRAM_CUE_PORT
}

impl Default for Config {
    fn default() -> Self {
        Config { enabled: false, control: Control::Kairo, protocol: Protocol::Artnet, address: broadcast(), cue_host: local(), cue_port: cue_port(), fixtures: vec![], scenes: vec![], sections: BTreeMap::new(), swatches: vec![], usb: UsbOutput::default(), faders: vec![], buttons: vec![], cue_list: vec![], chases: vec![], follow: Default::default() }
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
    /// Gives a fader a job. Any fader on the same control, or already on the same light or look, is replaced.
    /// Returns an error when there is no room.
    pub fn assign_fader(&mut self, fader: Fader) -> Result<(), String> {
        self.faders.retain(|f| (f.channel, f.controller) != (fader.channel, fader.controller) && f.target != fader.target);
        if self.faders.len() >= MAX_FADERS { return Err(format!("At most {MAX_FADERS} faders.")); }
        self.faders.push(fader);
        Ok(())
    }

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
        if self.protocol == Protocol::Usb {
            let port = &self.usb.port;
            if port.chars().count() > 200 || port.chars().any(char::is_control) { return Err("The USB adapter's name isn't valid.".into()); }
            if self.enabled && port.trim().is_empty() { return Err("Choose the USB adapter first.".into()); }
            if !(1..=32768).contains(&self.usb.universe) { return Err("The adapter's universe must be 1 to 32768.".into()); }
        } else if !multicast && self.address.trim().parse::<Ipv4Addr>().is_err() {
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
            if f.group.chars().count() > 40 { return Err(format!("{}: a group name is at most 40 characters.", f.name)); }
            if !f.model.is_empty() && crate::catalog::by_id(&f.model).is_none() { return Err(format!("{}: Kairo doesn't know that kind of light.", f.name)); }
            if let Some(r) = &f.rdm {
                if r.node.parse::<Ipv4Addr>().is_err() || !valid_rdm_uid(&r.uid) { return Err(format!("{}: its remote-management details are not valid.", f.name)); }
            }
            if f.universe < 1 || f.universe > max_universe { return Err(format!("{}: the universe must be 1 to {max_universe}.", f.name)); }
            if !(f.x.is_finite() && f.y.is_finite() && f.z.is_finite() && (0.0..=1.0).contains(&f.x) && (0.0..=1.0).contains(&f.y) && (0.0..=1.0).contains(&f.z)) {
                return Err(format!("{}: its place on the stage is off the picture.", f.name));
            }
            match (&f.kind, &f.profile) {
                (FixtureKind::Moving, None) => return Err(format!("{}: a moving head needs its channels.", f.name)),
                (FixtureKind::Moving, Some(p)) => {
                    if p.channels.is_empty() || p.channels.len() > MAX_PROFILE_CHANNELS {
                        return Err(format!("{}: a moving head has 1 to {MAX_PROFILE_CHANNELS} channels.", f.name));
                    }
                    if p.hold.len() > p.channels.len() { return Err(format!("{}: its held values don't fit its channels.", f.name)); }
                    let ok = |v: f32| v.is_finite() && (0.0..=1.0).contains(&v);
                    if p.aim.len() > 2 || p.aim.iter().any(|a| !(ok(a.x) && ok(a.y) && ok(a.pan) && ok(a.tilt))) {
                        return Err(format!("{}: its aim setup is out of range.", f.name));
                    }
                }
                _ => {}
            }
            let last = f.address as usize + f.channel_count() - 1;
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
                if l.aim.is_some_and(|[x, y]| !(x.is_finite() && y.is_finite() && (0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y))) {
                    return Err(format!("{}: a light points off the stage.", s.name));
                }
                if parse_color(&l.color).is_none() || l.color2.as_deref().is_some_and(|c| parse_color(c).is_none()) {
                    return Err(format!("{}: a colour isn't in the form #rrggbb.", s.name));
                }
            }
            if !s.effect.period.is_finite() || !(MIN_PERIOD..=MAX_PERIOD).contains(&s.effect.period) {
                return Err(format!("{}: the effect's speed must be {MIN_PERIOD} to {MAX_PERIOD} seconds.", s.name));
            }
            if let Some(c) = &s.cue {
                if crate::osc::program_cue_address(&c.page, &c.name).is_none() {
                    return Err(format!("{}: the cue's page and name can't be empty or contain a /.", s.name));
                }
            }
        }
        for s in &self.scenes {
            if let Some(Err(e)) = s.desk.as_ref().map(|d| d.messages()) { return Err(format!("{}: {e}.", s.name)); }
        }
        for (section, scene) in &self.sections {
            if section.trim().is_empty() || section.chars().count() > 40 { return Err("A song section's name is empty or too long.".into()); }
            if !scene_ids.contains(scene.as_str()) { return Err(format!("{section}: its look isn't there any more.")); }
        }
        for groups in self.follow.lists() { crate::live::validate_groups("Follow colours", groups)?; }
        if self.chases.len() > crate::chase::MAX_CHASES { return Err(format!("At most {} chases.", crate::chase::MAX_CHASES)); }
        let mut chase_ids = HashSet::new();
        for c in &self.chases {
            if !chase_ids.insert(c.id.as_str()) { return Err("A chase has a repeated id.".into()); }
            crate::chase::validate(c, |id| scene_ids.contains(id))?;
        }
        if self.buttons.len() > MAX_BUTTONS { return Err(format!("At most {MAX_BUTTONS} cue buttons.")); }
        let mut button_ids = HashSet::new();
        let mut squares = HashSet::new();
        for b in &self.buttons {
            if !valid_id(&b.id) || !button_ids.insert(b.id.as_str()) { return Err("A cue button has a missing or repeated id.".into()); }
            if !scene_ids.contains(b.scene.as_str()) { return Err("A cue button's look isn't there any more.".into()); }
            if b.col >= BUTTON_GRID || b.row >= BUTTON_GRID { return Err("A cue button is off the grid.".into()); }
            if !squares.insert((b.col, b.row)) { return Err("Two cue buttons share a square.".into()); }
        }
        if self.cue_list.len() > MAX_CUE_STEPS { return Err(format!("At most {MAX_CUE_STEPS} cues in the list.")); }
        let mut step_ids = HashSet::new();
        for c in &self.cue_list {
            if !valid_id(&c.id) || !step_ids.insert(c.id.as_str()) { return Err("A cue in the list has a missing or repeated id.".into()); }
            if !scene_ids.contains(c.scene.as_str()) { return Err("A cue in the list names a look that isn't there any more.".into()); }
            if c.fade.is_some_and(|f| !f.is_finite() || !(0.0..=MAX_FADE).contains(&f)) { return Err(format!("A cue's fade must be 0 to {MAX_FADE} seconds.")); }
        }
        if self.faders.len() > MAX_FADERS { return Err(format!("At most {MAX_FADERS} faders.")); }
        let mut sources = HashSet::new();
        let mut targets = HashSet::new();
        for fd in &self.faders {
            if !(1..=16).contains(&fd.channel) || fd.controller > 127 { return Err("A fader's number isn't valid.".into()); }
            let ok = match &fd.target {
                FaderTarget::Light { id } => ids.contains(id.as_str()),
                FaderTarget::Scene { id } => scene_ids.contains(id.as_str()),
            };
            if !ok { return Err("A fader is set to a light or look that isn't there any more.".into()); }
            if !sources.insert((fd.channel, fd.controller)) || !targets.insert(fd.target.clone()) { return Err("A fader or what it sets appears twice.".into()); }
        }
        if self.swatches.len() > MAX_SWATCHES { return Err(format!("At most {MAX_SWATCHES} colours.")); }
        if self.swatches.iter().any(|c| parse_color(c).is_none()) { return Err("A colour isn't in the form #rrggbb.".into()); }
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
        FixtureKind::Moving => vec![],
    }
}

/// Every channel value (0.0 to 255.0) of one fixture for a level, a colour and, for a moving head, a spot
/// on the stage to point at (home when `None`).
pub fn fixture_values(f: &Fixture, level: u8, color: &str, aim: Option<[f32; 2]>) -> Vec<f32> {
    match f.profile.as_ref().filter(|_| f.kind == FixtureKind::Moving) {
        Some(p) => {
            let (pan, tilt) = aim.map_or((0.5, 0.5), |[x, y]| p.pan_tilt(x, y));
            head_values(p, level, color, pan, tilt)
        }
        None => channel_values(f.kind, level, color),
    }
}

/// A moving head's channels with pan and tilt given directly (0.0 to 1.0 of their travel). Its colour is
/// full and its dimmer carries the level; one with no dimmer channel has its colour scaled instead.
pub fn head_values(p: &Profile, level: u8, color: &str, pan: f32, tilt: f32) -> Vec<f32> {
    let k = f32::from(level.min(100)) / 100.0;
    let [r, g, b] = parse_color(color).unwrap_or([255, 255, 255]).map(f32::from);
    let w = if p.channels.contains(&Role::White) { r.min(g).min(b) } else { 0.0 };
    let c = if p.channels.contains(&Role::Dimmer) { 1.0 } else { k };
    let wide = |v: f32| (v.clamp(0.0, 1.0) * 65535.0).round() as u32;
    p.channels.iter().enumerate().map(|(i, role)| match role {
        Role::Pan => (wide(pan) >> 8) as f32,
        Role::PanFine => (wide(pan) & 0xFF) as f32,
        Role::Tilt => (wide(tilt) >> 8) as f32,
        Role::TiltFine => (wide(tilt) & 0xFF) as f32,
        Role::Dimmer => k * 255.0,
        Role::Red => (r - w) * c,
        Role::Green => (g - w) * c,
        Role::Blue => (b - w) * c,
        Role::White => w * c,
        Role::Shutter => if level > 0 { 255.0 } else { 0.0 },
        Role::None => f32::from(p.hold.get(i).copied().unwrap_or(0)),
    }).collect()
}

/// The channels (offsets from the fixture's first) a fader's level scales: all of a fixed kind's; for a
/// profile, its dimmer (or, with no dimmer, its colours). Never pan, tilt, a shutter or a held value.
pub fn level_channels(f: &Fixture) -> Vec<usize> {
    match f.profile.as_ref().filter(|_| f.kind == FixtureKind::Moving) {
        None => (0..f.channel_count()).collect(),
        Some(p) => {
            let has_dimmer = p.channels.contains(&Role::Dimmer);
            p.channels.iter().enumerate().filter(|(_, r)| match r {
                Role::Dimmer => true,
                Role::Red | Role::Green | Role::Blue | Role::White => !has_dimmer,
                _ => false,
            }).map(|(i, _)| i).collect()
        }
    }
}

/// The channels (offsets from the fixture's first) an effect leaves be: where a head points, and its
/// shutter (half-open is a strobe on most heads).
pub fn steady_channels(f: &Fixture) -> Vec<usize> {
    f.profile.as_ref().filter(|_| f.kind == FixtureKind::Moving).map_or_else(Vec::new, |p| {
        p.channels.iter().enumerate().filter(|(_, r)| matches!(r, Role::Pan | Role::PanFine | Role::Tilt | Role::TiltFine | Role::Shutter)).map(|(i, _)| i).collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn config() -> Config {
        Config {
            enabled: true,
            fixtures: vec![
                Fixture { id: "wash".into(), name: "Stage wash".into(), kind: FixtureKind::Rgb, universe: 1, address: 1, group: String::new(), x: 0.5, y: 0.5, z: 0.7, profile: None, model: String::new(), placed: false, rdm: None },
                Fixture { id: "spot".into(), name: "Pulpit".into(), kind: FixtureKind::Dimmer, universe: 1, address: 4, group: String::new(), x: 0.5, y: 0.5, z: 0.7, profile: None, model: String::new(), placed: false, rdm: None },
            ],
            scenes: vec![Scene {
                id: "worship".into(),
                name: "Worship".into(),
                fade: 2.0,
                levels: vec![SceneLevel { fixture: "wash".into(), level: 50, color: "#ff0000".into(), color2: None, aim: None }],
                cue: None, desk: None,
                effect: Effect::default(),
            }],
            ..Config::default()
        }
    }

    #[test]
    fn the_extras_are_checked_with_the_setup_and_an_old_setup_still_loads() {
        let mut c = config();
        assert_eq!(c.validate(), Ok(()));
        c.follow.groups = vec!["x\ny".into()];
        assert!(c.validate().is_err());
        let old: Config = serde_json::from_str("{\"protocol\":\"artnet\"}").unwrap();
        assert!(old.follow.groups.is_empty(), "all off");
        let saved: Config = serde_json::from_str("{\"protocol\":\"artnet\",\"pulse\":{\"groups\":[\"Front\"]},\"slideText\":{\"enabled\":true}}").unwrap();
        let json = serde_json::to_value(&saved).unwrap();
        assert!(json.get("pulse").is_none() && json.get("slideText").is_none(), "a setup saved with cut options still loads, without them");
    }

    #[test]
    fn cue_buttons_are_checked_and_an_old_setup_has_none() {
        let mut c = config();
        let b = |id: &str, col: u16, row: u16| CueButton { id: id.into(), scene: "worship".into(), col, row, mode: ButtonMode::Toggle };
        c.buttons = vec![b("a", 0, 0), b("b", 1, 0)];
        assert_eq!(c.validate(), Ok(()));
        c.buttons.push(b("c", 1, 0));
        assert!(c.validate().unwrap_err().contains("share a square"));
        c.buttons = vec![b("a", BUTTON_GRID, 0)];
        assert!(c.validate().unwrap_err().contains("off the grid"));
        c.buttons = vec![b("a", 0, 0), b("a", 1, 0)];
        assert!(c.validate().is_err(), "a repeated id");
        c.buttons = vec![CueButton { scene: "gone".into(), ..b("a", 0, 0) }];
        assert!(c.validate().unwrap_err().contains("isn't there"));
        c.buttons = (0..=MAX_BUTTONS as u16).map(|i| b(&format!("b{i}"), i % BUTTON_GRID, i / BUTTON_GRID)).collect();
        assert!(c.validate().is_err(), "too many");
        let old: Config = serde_json::from_str("{\"protocol\":\"artnet\"}").unwrap();
        assert!(old.buttons.is_empty());
        let flash: CueButton = serde_json::from_str("{\"id\":\"a\",\"scene\":\"worship\",\"col\":0,\"row\":0,\"mode\":\"flash\"}").unwrap();
        assert_eq!(flash.mode, ButtonMode::Flash);
    }

    #[test]
    fn the_cue_list_is_checked_and_an_old_setup_has_none() {
        let mut c = config();
        let step = |id: &str, fade: Option<f32>| CueStep { id: id.into(), scene: "worship".into(), fade };
        c.cue_list = vec![step("a", None), step("b", Some(3.0))];
        assert_eq!(c.validate(), Ok(()));
        c.cue_list = vec![step("a", None), step("a", None)];
        assert!(c.validate().is_err(), "a repeated id");
        c.cue_list = vec![CueStep { scene: "gone".into(), ..step("a", None) }];
        assert!(c.validate().unwrap_err().contains("isn't there"));
        c.cue_list = vec![step("a", Some(-1.0))];
        assert!(c.validate().is_err(), "a negative fade");
        c.cue_list = vec![step("a", Some(f32::NAN))];
        assert!(c.validate().is_err(), "a fade that is not a number");
        c.cue_list = (0..=MAX_CUE_STEPS).map(|i| step(&format!("c{i}"), None)).collect();
        assert!(c.validate().is_err(), "too many");
        let old: Config = serde_json::from_str("{\"protocol\":\"artnet\"}").unwrap();
        assert!(old.cue_list.is_empty());
    }

    #[test]
    fn a_usb_output_needs_an_adapter_only_when_sending_is_on() {
        let mut c = config();
        c.protocol = Protocol::Usb;
        c.address = "not an ip".into();
        c.enabled = false;
        assert_eq!(c.validate(), Ok(()), "the address is not used with an adapter, and practice needs no adapter");
        c.enabled = true;
        assert!(c.validate().unwrap_err().contains("Choose the USB adapter"));
        c.usb.port = "COM3".into();
        assert_eq!(c.validate(), Ok(()));
        c.usb.universe = 0;
        assert!(c.validate().is_err());
        c.usb.universe = 1;
        c.usb.port = "bad\nname".into();
        assert!(c.validate().is_err());
        let back: Config = serde_json::from_str(&serde_json::to_string(&c).unwrap()).unwrap();
        assert_eq!(back.protocol, Protocol::Usb);
        let old: Config = serde_json::from_str("{\"protocol\":\"artnet\"}").unwrap();
        assert_eq!(old.usb, UsbOutput::default(), "a setup saved before adapters existed still loads");
    }

    #[test]
    fn assigning_a_fader_replaces_one_on_the_same_control_or_the_same_target() {
        let mut c = config();
        let light = |id: &str| FaderTarget::Light { id: id.into() };
        c.assign_fader(Fader { channel: 1, controller: 7, target: light("wash") }).unwrap();
        c.assign_fader(Fader { channel: 1, controller: 8, target: light("spot") }).unwrap();
        c.assign_fader(Fader { channel: 1, controller: 7, target: light("spot") }).unwrap();
        assert_eq!(c.faders, vec![Fader { channel: 1, controller: 7, target: light("spot") }], "the control and the light each had one; both are replaced");
        assert_eq!(c.validate(), Ok(()));
    }

    #[test]
    fn faders_must_point_at_something_and_not_repeat() {
        let mut c = config();
        let fader = |channel, controller, target| Fader { channel, controller, target };
        let light = |id: &str| FaderTarget::Light { id: id.into() };
        c.faders = vec![fader(1, 7, light("wash")), fader(1, 8, FaderTarget::Scene { id: "worship".into() })];
        assert_eq!(c.validate(), Ok(()));
        for (bad, why) in [
            (vec![fader(0, 7, light("wash"))], "channel 0"),
            (vec![fader(17, 7, light("wash"))], "channel 17"),
            (vec![fader(1, 128, light("wash"))], "controller 128"),
            (vec![fader(1, 7, light("gone"))], "no such light"),
            (vec![fader(1, 7, FaderTarget::Scene { id: "gone".into() })], "no such look"),
            (vec![fader(1, 7, light("wash")), fader(1, 7, light("spot"))], "one fader twice"),
            (vec![fader(1, 7, light("wash")), fader(1, 8, light("wash"))], "one light on two faders"),
        ] {
            c.faders = bad;
            assert!(c.validate().is_err(), "{why} should be refused");
        }
        let json = serde_json::to_string(&Fader { channel: 2, controller: 3, target: light("wash") }).unwrap();
        assert_eq!(json, r#"{"channel":2,"controller":3,"target":{"kind":"light","id":"wash"}}"#);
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

    fn head() -> Fixture {
        Fixture { id: "head".into(), name: "Head".into(), kind: FixtureKind::Moving, universe: 1, address: 10, group: String::new(), x: 0.5, y: 0.2, z: 0.7, model: String::new(), placed: false, rdm: None,
            profile: Some(Profile { channels: vec![Role::Pan, Role::PanFine, Role::Tilt, Role::Dimmer, Role::Red, Role::Green, Role::Blue, Role::White, Role::Shutter, Role::None],
                aim: vec![AimPoint { x: 0.0, y: 0.0, pan: 0.2, tilt: 0.3 }, AimPoint { x: 1.0, y: 1.0, pan: 0.8, tilt: 0.7 }], hold: vec![] }) }
    }

    #[test]
    fn a_moving_head_points_between_its_two_set_spots() {
        let h = head();
        let p = h.profile.as_ref().unwrap();
        assert_eq!(p.pan_tilt(0.5, 0.5), (0.5, 0.5));
        let (pan, tilt) = p.pan_tilt(0.25, 1.0);
        assert!((pan - 0.35).abs() < 1e-4 && (tilt - 0.7).abs() < 1e-4);
        assert_eq!(p.pan_tilt(-5.0, 9.0), (0.0, 1.0), "never past the ends of pan and tilt");
        let unset = Profile { channels: vec![Role::Pan], aim: vec![], hold: vec![] };
        assert_eq!(unset.pan_tilt(0.1, 0.9), (0.5, 0.5), "home until both spots are set");
    }

    #[test]
    fn a_moving_heads_channels_follow_its_profile() {
        let h = head();
        assert_eq!(h.channel_count(), 10);
        let v = fixture_values(&h, 50, "#ff8000", Some([1.0, 0.0]));
        let pan = (0.8f32 * 65535.0).round() as u32;
        assert_eq!(v[0], (pan >> 8) as f32);
        assert_eq!(v[1], (pan & 0xFF) as f32);
        assert_eq!(v[2], (((0.3f32 * 65535.0).round() as u32) >> 8) as f32);
        assert_eq!(&v[3..], &[127.5, 255.0, 128.0, 0.0, 0.0, 255.0, 0.0], "the dimmer carries the level; the colour is full; the shutter opens");
        assert_eq!(fixture_values(&h, 0, "#ffffff", None)[8], 0.0, "off closes the shutter");
        assert_eq!(steady_channels(&h), vec![0, 1, 2, 8]);
    }

    #[test]
    fn moving_heads_and_places_are_checked() {
        let mut c = config();
        c.fixtures.push(head());
        assert!(c.validate().is_ok());
        c.fixtures[2].profile = None;
        assert!(c.validate().unwrap_err().contains("needs its channels"));
        c.fixtures[2] = head();
        c.fixtures[2].address = 505;
        assert!(c.validate().unwrap_err().contains("fit in 1 to 512"), "its profile's channels count");
        c.fixtures[2] = head();
        c.fixtures[2].x = 1.5;
        assert!(c.validate().unwrap_err().contains("off the picture"));
        c.fixtures[2] = head();
        c.scenes[0].levels.push(SceneLevel { fixture: "head".into(), level: 100, color: "#ffffff".into(), color2: None, aim: Some([0.5, 2.0]) });
        assert!(c.validate().unwrap_err().contains("points off the stage"));
    }

    #[test]
    fn a_light_has_a_height_and_an_old_setup_gets_one() {
        let mut c = Config::default();
        c.fixtures.push(Fixture { id: "a".into(), name: "A".into(), kind: FixtureKind::Rgb, universe: 1, address: 1, group: String::new(), x: 0.5, y: 0.5, z: 0.7, profile: None, model: String::new(), placed: true, rdm: None });
        assert!(c.validate().is_ok());
        c.fixtures[0].z = 1.2;
        assert!(c.validate().unwrap_err().contains("off the picture"));
        c.fixtures[0].z = f32::NAN;
        assert!(c.validate().is_err());
        let old: Fixture = serde_json::from_str(r#"{"id":"a","name":"A","kind":"rgb","universe":1,"address":1}"#).unwrap();
        assert_eq!(old.z, 0.7, "a light saved before heights existed hangs high");
    }

}
