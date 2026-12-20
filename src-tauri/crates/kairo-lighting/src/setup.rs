//! What the guided setup does to a `Config`: add a light with an address that can't overlap, take one
//! away, and build the moods from the lights that have been placed. Each call leaves the setup
//! valid or returns the reason it could not; the server saves only what passes `Config::validate`.

use crate::catalog::{self, Job};
use crate::model::{AimPoint, Config, Effect, EffectKind, Fixture, FixtureKind, Profile, Protocol, Role, Scene, SceneLevel, MAX_FIXTURES, MAX_SCENES};
use crate::ofl::Definition;
use crate::CHANNELS;

fn top_universe(cfg: &Config) -> u16 {
    if cfg.protocol == Protocol::Sacn { 63999 } else { 32768 }
}

/// The first place `count` channels in a row are free: the lowest universe (from `from`, or from 1)
/// with room, then its lowest free channel. Lights never share a channel.
pub fn next_free(cfg: &Config, count: usize, from: Option<u16>) -> Option<(u16, u16)> {
    if count == 0 || count > CHANNELS { return None; }
    let first = from.unwrap_or(1).max(1);
    // Looking beyond the universes in use by one is enough: that one is empty.
    let last = cfg.fixtures.iter().map(|f| f.universe).max().unwrap_or(0).max(first).saturating_add(1).min(top_universe(cfg));
    for universe in first..=last {
        let mut taken: Vec<(usize, usize)> = cfg.fixtures.iter().filter(|f| f.universe == universe).map(|f| (f.address as usize, f.address as usize + f.channel_count() - 1)).collect();
        taken.sort_unstable();
        let mut start = 1;
        for (a, b) in taken {
            if start + count - 1 < a { break; }
            start = start.max(b + 1);
        }
        if start + count - 1 <= CHANNELS {
            return Some((universe, start as u16));
        }
    }
    None
}

/// "Colour wash 2": the kind's name and the next number not used by a light of that name.
fn next_name(cfg: &Config, base: &str) -> String {
    let n = (1..).find(|n| !cfg.fixtures.iter().any(|f| f.name == format!("{base} {n}"))).unwrap_or(1);
    format!("{base} {n}")
}

/// Adds a light of a kind from the catalog, given the id the server made for it. Its address is the first
/// free one (in `universe` when given). It starts off the stage picture; placing it is the next step.
pub fn add_light(cfg: &mut Config, type_id: &str, id: &str, name: Option<&str>, universe: Option<u16>) -> Result<String, String> {
    let kind = catalog::by_id(type_id).ok_or("Kairo doesn't know that kind of light.")?;
    if cfg.fixtures.len() >= MAX_FIXTURES { return Err(format!("At most {MAX_FIXTURES} lights.")); }
    let (u, a) = next_free(cfg, kind.footprint, universe).ok_or("There is no room left for another light of that kind.")?;
    let name = match name.map(str::trim).filter(|n| !n.is_empty()) {
        Some(n) => n.chars().take(40).collect(),
        None => next_name(cfg, kind.name),
    };
    cfg.fixtures.push(kind.fixture(id, &name, u, a, 0.5, 0.5));
    cfg.validate()?;
    Ok(id.to_string())
}

/// Adds a light from an imported definition, in one of its modes. Same rules as `add_light`: the first free
/// address, off the stage picture, never overlapping.
pub fn add_from_definition(cfg: &mut Config, def: &Definition, mode: usize, id: &str, name: Option<&str>, universe: Option<u16>) -> Result<String, String> {
    let m = def.modes.get(mode).ok_or("That light doesn't have that setting.")?;
    if cfg.fixtures.len() >= MAX_FIXTURES { return Err(format!("At most {MAX_FIXTURES} lights.")); }
    let (u, a) = next_free(cfg, m.footprint, universe).ok_or("There is no room left for another light of that kind.")?;
    let name = match name.map(str::trim).filter(|n| !n.is_empty()) {
        Some(n) => n.chars().take(40).collect(),
        None => {
            let base: String = def.name.chars().take(34).collect();
            next_name(cfg, &base)
        }
    };
    let profile = (m.kind == FixtureKind::Moving).then(|| Profile {
        channels: m.roles.clone(),
        // A head starts aimed across the stage, as the built-in heads do; it is a guess, not a measurement.
        aim: if m.roles.contains(&Role::Pan) || m.roles.contains(&Role::Tilt) {
            vec![AimPoint { x: 0.0, y: 0.0, pan: 0.25, tilt: 0.30 }, AimPoint { x: 1.0, y: 1.0, pan: 0.75, tilt: 0.70 }]
        } else {
            vec![]
        },
        hold: m.hold.clone(),
    });
    cfg.fixtures.push(Fixture { id: id.into(), name, kind: m.kind, universe: u, address: a, group: String::new(), x: 0.5, y: 0.5, z: 0.7, profile, model: String::new(), placed: false, rdm: None });
    cfg.validate().map_err(|e| {
        cfg.fixtures.pop();
        e
    })?;
    Ok(id.to_string())
}

/// Takes a light away, and its place in every look.
pub fn remove_light(cfg: &mut Config, id: &str) {
    cfg.fixtures.retain(|f| f.id != id);
    for s in &mut cfg.scenes {
        s.levels.retain(|l| l.fixture != id);
    }
}

/// What a light does in a mood.
pub fn job(f: &Fixture) -> Job {
    match f.kind {
        FixtureKind::Dimmer => Job::Spot,
        FixtureKind::Rgb | FixtureKind::Rgbw => Job::Wash,
        // A profile with no pan or tilt (a par with a strobe channel, from a fixture library) is a wash or a spot.
        FixtureKind::Moving => match &f.profile {
            Some(p) if !p.channels.iter().any(|r| matches!(r, Role::Pan | Role::Tilt)) => {
                if p.channels.iter().any(|r| matches!(r, Role::Red | Role::Green | Role::Blue | Role::White)) { Job::Wash } else { Job::Spot }
            }
            _ => Job::Head,
        },
    }
}

/// One mood: how the washes, spots and heads look, and how it comes in.
struct Mood {
    id: &'static str,
    name: &'static str,
    fade: f32,
    wash: Option<(&'static str, u8)>,
    spot: Option<u8>,
    /// Colour, level, and where it points: its own spot straight across, or one spot for all.
    head: Option<(&'static str, u8, Aim)>,
    effect: EffectKind,
    /// A wash drifts to this second colour.
    second: Option<&'static str>,
}

#[derive(Clone, Copy)]
enum Aim {
    /// Level with the head's own place across the stage, this far back (0) to front (1).
    Own(f32),
    At(f32, f32),
}

const MOODS: &[Mood] = &[
    Mood { id: "mood-welcome", name: "Welcome", fade: 3.0, wash: Some(("#fff4e0", 70)), spot: Some(60), head: Some(("#fff4e0", 60, Aim::Own(0.7))), effect: EffectKind::Still, second: None },
    Mood { id: "mood-worship", name: "Worship", fade: 4.0, wash: Some(("#5b5bff", 60)), spot: Some(30), head: Some(("#5b5bff", 70, Aim::Own(0.5))), effect: EffectKind::Drift, second: Some("#b14dff") },
    Mood { id: "mood-prayer", name: "Prayer", fade: 6.0, wash: Some(("#ff9a3c", 30)), spot: Some(15), head: None, effect: EffectKind::Still, second: None },
    Mood { id: "mood-preaching", name: "Preaching", fade: 2.0, wash: Some(("#fff4e0", 90)), spot: Some(100), head: Some(("#ffffff", 100, Aim::At(0.5, 0.5))), effect: EffectKind::Still, second: None },
    Mood { id: "mood-off", name: "Off", fade: 3.0, wash: None, spot: None, head: None, effect: EffectKind::Still, second: None },
];

/// The ids of the moods, in the order the page lists them.
pub fn mood_ids() -> Vec<&'static str> {
    MOODS.iter().map(|m| m.id).collect()
}

fn build(m: &Mood, lights: &[&Fixture]) -> Scene {
    let levels = lights.iter().filter_map(|f| {
        let (level, color, aim) = match job(f) {
            Job::Wash => { let (c, l) = m.wash?; (l, c, None) }
            Job::Spot => (m.spot?, "#ffffff", None),
            Job::Head => {
                let (c, l, aim) = m.head?;
                let at = match aim { Aim::Own(y) => [f.x, y], Aim::At(x, y) => [x, y] };
                (l, c, Some(at))
            }
        };
        let color2 = (job(f) == Job::Wash).then_some(m.second).flatten().map(String::from);
        Some(SceneLevel { fixture: f.id.clone(), level, color: color.into(), color2, aim })
    }).collect();
    Scene { id: m.id.into(), name: m.name.into(), fade: m.fade, levels, cue: None, desk: None, effect: Effect { kind: m.effect, ..Effect::default() } }
}

/// Makes (or remakes) the moods from the lights placed on the stage. Other looks are left alone; a
/// mood already there is replaced in the same place. Returns how many lights the moods use.
pub fn apply_moods(cfg: &mut Config) -> Result<usize, String> {
    let placed: Vec<Fixture> = cfg.fixtures.iter().filter(|f| f.placed).cloned().collect();
    if placed.is_empty() { return Err("Put at least one light on the stage first.".into()); }
    let lights: Vec<&Fixture> = placed.iter().collect();
    for m in MOODS {
        let scene = build(m, &lights);
        match cfg.scenes.iter().position(|s| s.id == scene.id) {
            Some(i) => cfg.scenes[i] = scene,
            None => {
                if cfg.scenes.len() >= MAX_SCENES { return Err(format!("At most {MAX_SCENES} looks.")); }
                cfg.scenes.push(scene);
            }
        }
    }
    cfg.validate()?;
    Ok(lights.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn add(cfg: &mut Config, t: &str, n: usize) {
        add_light(cfg, t, &format!("fx-{n}"), None, None).unwrap();
    }

    #[test]
    fn lights_get_the_next_free_channels_and_never_overlap() {
        let mut c = Config::default();
        add(&mut c, "rgb-wash", 1);
        add(&mut c, "rgbw-wash", 2);
        add(&mut c, "dimmer", 3);
        let at: Vec<_> = c.fixtures.iter().map(|f| (f.universe, f.address)).collect();
        assert_eq!(at, vec![(1, 1), (1, 4), (1, 8)]);
        assert_eq!(c.validate(), Ok(()));
        assert_eq!(c.fixtures[0].name, "Colour wash 1");
        assert_eq!(c.fixtures[1].name, "Colour wash with white 1");
    }

    #[test]
    fn a_gap_left_by_a_removed_light_is_used_when_it_fits() {
        let mut c = Config::default();
        for n in 1..=3 { add(&mut c, "rgb-wash", n); }
        remove_light(&mut c, "fx-2");
        add_light(&mut c, "dimmer", "fx-9", None, None).unwrap();
        assert_eq!((c.fixtures[2].universe, c.fixtures[2].address), (1, 4), "the one-channel light fills the gap");
        add_light(&mut c, "rgb-wash", "fx-10", None, None).unwrap();
        assert_eq!(c.fixtures[3].address, 10, "a three-channel one skips the two free channels");
        assert_eq!(c.validate(), Ok(()));
    }

    #[test]
    fn a_full_universe_moves_on_to_the_next() {
        let mut c = Config::default();
        for n in 0..51 { add(&mut c, "head-10", n); } // 510 channels
        add(&mut c, "head-10", 99);
        let last = c.fixtures.last().unwrap();
        assert_eq!((last.universe, last.address), (2, 1));
        assert_eq!(c.validate(), Ok(()));
    }

    #[test]
    fn a_chosen_universe_is_used_when_it_has_room() {
        let mut c = Config::default();
        add_light(&mut c, "dimmer", "fx-1", Some("Spot".into()), Some(5)).unwrap();
        assert_eq!((c.fixtures[0].universe, c.fixtures[0].address, c.fixtures[0].name.as_str()), (5, 1, "Spot"));
    }

    #[test]
    fn unknown_kinds_and_too_many_lights_are_refused() {
        let mut c = Config::default();
        assert!(add_light(&mut c, "disco-ball", "fx-1", None, None).is_err());
        for n in 0..MAX_FIXTURES { add(&mut c, "dimmer", n); }
        assert!(add_light(&mut c, "dimmer", "fx-x", None, None).unwrap_err().contains("At most"));
    }

    #[test]
    fn taking_a_light_away_takes_it_out_of_every_look() {
        let mut c = Config::default();
        add(&mut c, "rgb-wash", 1);
        c.fixtures[0].placed = true;
        apply_moods(&mut c).unwrap();
        remove_light(&mut c, "fx-1");
        assert!(c.scenes.iter().all(|s| s.levels.is_empty()));
        assert_eq!(c.validate(), Ok(()));
    }

    fn par_def() -> Definition {
        crate::ofl::parse(r#"{"name":"Mega Par","availableChannels":{"Dimmer":{"capability":{"type":"Intensity"}},"Red":{"capability":{"type":"ColorIntensity","color":"Red"}},"Green":{"capability":{"type":"ColorIntensity","color":"Green"}},"Blue":{"capability":{"type":"ColorIntensity","color":"Blue"}},"Strobe":{"defaultValue":10,"capability":{"type":"ShutterStrobe","shutterEffect":"Open"}}},"modes":[{"name":"3","channels":["Red","Green","Blue"]},{"name":"5","channels":["Dimmer","Red","Green","Blue","Strobe"]}]}"#, "ADJ", "adj/mega-par").unwrap()
    }

    #[test]
    fn an_imported_light_takes_the_next_free_channels_in_the_chosen_mode() {
        let mut c = Config::default();
        add(&mut c, "rgb-wash", 1);
        add_from_definition(&mut c, &par_def(), 1, "fx-9", None, None).unwrap();
        let f = &c.fixtures[1];
        assert_eq!((f.universe, f.address, f.channel_count(), f.name.as_str()), (1, 4, 5, "Mega Par 1"));
        assert_eq!(f.kind, FixtureKind::Moving);
        add_from_definition(&mut c, &par_def(), 0, "fx-10", Some("Pulpit par"), None).unwrap();
        assert_eq!((c.fixtures[2].kind, c.fixtures[2].address, c.fixtures[2].profile.is_none()), (FixtureKind::Rgb, 9, true), "a plain RGB mode is the built-in RGB kind");
        assert_eq!(c.validate(), Ok(()));
        assert!(add_from_definition(&mut c, &par_def(), 5, "fx-11", None, None).is_err(), "no such mode");
    }

    #[test]
    fn an_imported_par_with_a_strobe_is_a_wash_and_keeps_its_shutter_open() {
        let mut c = Config::default();
        add_from_definition(&mut c, &par_def(), 1, "fx-1", None, None).unwrap();
        let f = &c.fixtures[0];
        assert_eq!(job(f), Job::Wash, "no pan or tilt, so it is not treated as a head");
        let v = crate::model::fixture_values(f, 100, "#ff0000", None);
        assert_eq!(v, vec![255.0, 255.0, 0.0, 0.0, 10.0], "the strobe channel is held where the library says it is off");
        c.fixtures[0].placed = true;
        apply_moods(&mut c).unwrap();
        let prayer = c.scenes.iter().find(|s| s.id == "mood-prayer").unwrap();
        assert_eq!(prayer.levels.len(), 1, "a par takes a colour in a mood, unlike a moving head");
        assert!(prayer.levels[0].aim.is_none());
    }

    fn rig() -> Config {
        let mut c = Config::default();
        add(&mut c, "rgb-wash", 1);
        add(&mut c, "dimmer", 2);
        add(&mut c, "head-8", 3);
        add(&mut c, "dimmer", 4);
        for f in &mut c.fixtures { f.placed = true; }
        c.fixtures[2].x = 0.2;
        c.fixtures[3].placed = false;
        c
    }

    #[test]
    fn moods_come_from_the_placed_lights_by_type() {
        let mut c = rig();
        assert_eq!(apply_moods(&mut c), Ok(3));
        assert_eq!(c.scenes.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), mood_ids());
        let worship = c.scenes.iter().find(|s| s.id == "mood-worship").unwrap();
        let wash = worship.levels.iter().find(|l| l.fixture == "fx-1").unwrap();
        assert_eq!((wash.level, wash.color.as_str(), wash.color2.as_deref()), (60, "#5b5bff", Some("#b14dff")));
        assert_eq!(worship.effect.kind, EffectKind::Drift);
        let head = worship.levels.iter().find(|l| l.fixture == "fx-3").unwrap();
        assert_eq!(head.aim, Some([0.2, 0.5]), "a head aims level with where it hangs");
        assert!(worship.levels.iter().all(|l| l.fixture != "fx-4"), "a light that isn't on the stage yet is left out");
        let preach = c.scenes.iter().find(|s| s.id == "mood-preaching").unwrap();
        assert_eq!(preach.levels.iter().find(|l| l.fixture == "fx-3").unwrap().aim, Some([0.5, 0.5]));
        assert!(c.scenes.iter().find(|s| s.id == "mood-prayer").unwrap().levels.iter().all(|l| l.fixture != "fx-3"), "heads stay dark in prayer");
        assert!(c.scenes.iter().find(|s| s.id == "mood-off").unwrap().levels.is_empty());
        assert_eq!(c.validate(), Ok(()));
    }

    #[test]
    fn remaking_moods_replaces_them_and_keeps_other_looks() {
        let mut c = rig();
        c.scenes.push(Scene { id: "mine".into(), name: "Mine".into(), fade: 1.0, levels: vec![], cue: None, desk: None, effect: Effect::default() });
        apply_moods(&mut c).unwrap();
        c.scenes.iter_mut().find(|s| s.id == "mood-welcome").unwrap().fade = 40.0;
        apply_moods(&mut c).unwrap();
        assert_eq!(c.scenes.len(), 6);
        assert_eq!(c.scenes.iter().find(|s| s.id == "mood-welcome").unwrap().fade, 3.0);
        assert!(c.scenes.iter().any(|s| s.id == "mine"));
    }

    #[test]
    fn moods_need_a_placed_light() {
        let mut c = rig();
        for f in &mut c.fixtures { f.placed = false; }
        assert!(apply_moods(&mut c).is_err());
        assert!(c.scenes.is_empty());
    }
}
