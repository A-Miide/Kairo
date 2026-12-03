//! "Learn from my desk": the 512 levels a hardware desk is sending, turned into a look for the lights
//! that are set up. Each light reads its own channels (its address in the universe): a dimmer gives a
//! level, a colour light a colour and a level, a moving head also where it points.

use crate::model::{Config, Effect, FixtureKind, Role, Scene, SceneLevel, MAX_SCENES};
use crate::CHANNELS;

fn pct(v: f32) -> u8 {
    (v / 255.0 * 100.0).round().clamp(0.0, 100.0) as u8
}

fn hex(c: [f32; 3]) -> String {
    let b = |v: f32| v.round().clamp(0.0, 255.0) as u8;
    format!("#{:02x}{:02x}{:02x}", b(c[0]), b(c[1]), b(c[2]))
}

/// A colour and a level from red, green and blue as sent: the brightest part sets the level, the colour is
/// scaled up to full so the level and colour are separate, as in every other look.
fn colour_and_level(rgb: [f32; 3]) -> (String, u8) {
    let top = rgb[0].max(rgb[1]).max(rgb[2]);
    if top <= 0.0 { return ("#ffffff".into(), 0); }
    let k = 255.0 / top;
    (hex([rgb[0] * k, rgb[1] * k, rgb[2] * k]), pct(top))
}

/// The look a set of levels makes. `levels` is the universe as the desk sends it (channel 1 first, any
/// length). Lights in other universes, and lights that are out, are left out of the look (they go dark when it is called).
/// The error says why there is nothing to save.
pub fn look_from_levels(cfg: &Config, universe: u16, levels: &[u8], id: &str, name: &str) -> Result<Scene, String> {
    let name: String = name.trim().chars().take(40).collect();
    if name.is_empty() { return Err("Give the look a name.".into()); }
    if cfg.scenes.len() >= MAX_SCENES { return Err(format!("At most {MAX_SCENES} looks.")); }
    let at = |i: usize| f32::from(levels.get(i).copied().unwrap_or(0));
    let mut out = Vec::new();
    for f in cfg.fixtures.iter().filter(|f| f.universe == universe) {
        let a = f.address as usize - 1;
        if a + f.channel_count() > CHANNELS { continue; }
        let (color, level, aim) = match (&f.kind, &f.profile) {
            (FixtureKind::Dimmer, _) => ("#ffffff".to_string(), pct(at(a)), None),
            (FixtureKind::Rgb, _) => {
                let (c, l) = colour_and_level([at(a), at(a + 1), at(a + 2)]);
                (c, l, None)
            }
            (FixtureKind::Rgbw, _) => {
                let w = at(a + 3);
                let (c, l) = colour_and_level([(at(a) + w).min(255.0), (at(a + 1) + w).min(255.0), (at(a + 2) + w).min(255.0)]);
                (c, l, None)
            }
            (FixtureKind::Moving, Some(p)) => {
                let get = |role: Role| p.channels.iter().position(|r| *r == role).map(|i| at(a + i));
                let w = get(Role::White).unwrap_or(0.0);
                let rgb = [get(Role::Red).unwrap_or(0.0), get(Role::Green).unwrap_or(0.0), get(Role::Blue).unwrap_or(0.0)];
                let has_colour = [Role::Red, Role::Green, Role::Blue, Role::White].iter().any(|r| p.channels.contains(r));
                let (color, from_colour) = if has_colour { colour_and_level([(rgb[0] + w).min(255.0), (rgb[1] + w).min(255.0), (rgb[2] + w).min(255.0)]) } else { ("#ffffff".into(), 100) };
                let level = match get(Role::Dimmer) {
                    // With a dimmer the colour channels are not the level: the dimmer is.
                    Some(d) => if has_colour && from_colour == 0 { 0 } else { pct(d) },
                    None => from_colour,
                };
                let wide = |coarse: Role, fine: Role| get(coarse).map(|c| (c * 256.0 + get(fine).unwrap_or(0.0)) / 65535.0);
                let aim = match (wide(Role::Pan, Role::PanFine), wide(Role::Tilt, Role::TiltFine)) {
                    (Some(pan), Some(tilt)) => p.spot(pan, tilt),
                    _ => None,
                };
                (color, level, aim)
            }
            (FixtureKind::Moving, None) => continue,
        };
        if level > 0 {
            out.push(SceneLevel { fixture: f.id.clone(), level, color, color2: None, aim });
        }
    }
    Ok(Scene { id: id.into(), name, fade: 2.0, levels: out, cue: None, effect: Effect::default() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AimPoint, Fixture, Profile};

    fn fixture(id: &str, kind: FixtureKind, universe: u16, address: u16, profile: Option<Profile>) -> Fixture {
        Fixture { id: id.into(), name: id.into(), kind, universe, address, group: String::new(), x: 0.5, y: 0.5, z: 0.7, profile, model: String::new(), placed: true, rdm: None }
    }

    fn cfg() -> Config {
        let head = Profile { channels: vec![Role::Pan, Role::Tilt, Role::Dimmer, Role::Red, Role::Green, Role::Blue], aim: vec![AimPoint { x: 0.0, y: 0.0, pan: 0.25, tilt: 0.30 }, AimPoint { x: 1.0, y: 1.0, pan: 0.75, tilt: 0.70 }], hold: vec![] };
        Config {
            fixtures: vec![
                fixture("wash", FixtureKind::Rgb, 1, 1, None),
                fixture("spot", FixtureKind::Dimmer, 1, 4, None),
                fixture("white", FixtureKind::Rgbw, 1, 5, None),
                fixture("head", FixtureKind::Moving, 1, 9, Some(head)),
                fixture("other", FixtureKind::Dimmer, 2, 1, None),
            ],
            ..Config::default()
        }
    }

    fn levels(f: impl FnOnce(&mut [u8; 512])) -> Vec<u8> {
        let mut l = [0u8; 512];
        f(&mut l);
        l.to_vec()
    }

    #[test]
    fn each_light_reads_its_own_channels() {
        let l = levels(|l| {
            l[..3].copy_from_slice(&[128, 0, 0]); // wash: half red
            l[3] = 255; // spot: full
            l[4..8].copy_from_slice(&[0, 0, 0, 255]); // rgbw: white only
            l[8..14].copy_from_slice(&[127, 128, 255, 255, 0, 0]); // head: centre, dimmer full, red
            l[0 + 511] = 9; // not a light: ignored
        });
        let s = look_from_levels(&cfg(), 1, &l, "look-1", "  Sunday start ").unwrap();
        assert_eq!((s.name.as_str(), s.fade), ("Sunday start", 2.0));
        let by = |id: &str| s.levels.iter().find(|x| x.fixture == id).unwrap();
        assert_eq!((by("wash").level, by("wash").color.as_str()), (50, "#ff0000"), "the level is the brightest part, the colour is scaled up");
        assert_eq!((by("spot").level, by("spot").color.as_str()), (100, "#ffffff"));
        assert_eq!((by("white").level, by("white").color.as_str()), (100, "#ffffff"), "RGBW white is white");
        let head = by("head");
        assert_eq!((head.level, head.color.as_str()), (100, "#ff0000"));
        let [x, y] = head.aim.unwrap();
        assert!((x - 0.5).abs() < 0.02 && (y - 0.5).abs() < 0.02, "pan and tilt in the middle point at the middle of the stage: {x} {y}");
        assert!(s.levels.iter().all(|x| x.fixture != "other"), "a light in another universe is not in this one");
    }

    #[test]
    fn lights_that_are_out_are_left_out_so_they_go_dark_with_the_look() {
        let s = look_from_levels(&cfg(), 1, &[0; 512], "look-1", "Dark").unwrap();
        assert!(s.levels.is_empty());
        let short = look_from_levels(&cfg(), 1, &[255, 255, 255], "look-1", "Short").unwrap();
        assert_eq!(short.levels.len(), 1, "a short frame reads as zeros after it");
        let other = look_from_levels(&cfg(), 2, &[200], "look-1", "U2").unwrap();
        assert_eq!(other.levels[0].fixture, "other");
    }

    #[test]
    fn a_head_with_a_dimmer_takes_its_level_from_the_dimmer() {
        let l = levels(|l| l[8..14].copy_from_slice(&[127, 128, 51, 255, 255, 255]));
        let s = look_from_levels(&cfg(), 1, &l, "x", "Dim").unwrap();
        let h = s.levels.iter().find(|x| x.fixture == "head").unwrap();
        assert_eq!((h.level, h.color.as_str()), (20, "#ffffff"));
    }

    #[test]
    fn the_name_and_room_are_checked_and_the_result_is_a_valid_setup() {
        assert!(look_from_levels(&cfg(), 1, &[], "x", "   ").is_err());
        let mut c = cfg();
        let l = levels(|l| l[0] = 255);
        let s = look_from_levels(&c, 1, &l, "look-abc", &"n".repeat(60)).unwrap();
        assert_eq!(s.name.chars().count(), 40);
        c.scenes.push(s);
        assert_eq!(c.validate(), Ok(()));
        c.scenes = (0..MAX_SCENES).map(|i| Scene { id: format!("s{i}"), name: "x".into(), fade: 0.0, levels: vec![], cue: None, effect: Effect::default() }).collect();
        assert!(look_from_levels(&c, 1, &l, "x", "One more").unwrap_err().contains("At most"));
    }

    #[test]
    fn the_spot_a_head_points_at_comes_back_from_its_pan_and_tilt() {
        let p = cfg().fixtures[3].profile.clone().unwrap();
        let (pan, tilt) = p.pan_tilt(0.2, 0.9);
        let [x, y] = p.spot(pan, tilt).unwrap();
        assert!((x - 0.2).abs() < 1e-4 && (y - 0.9).abs() < 1e-4);
        assert_eq!(Profile { channels: vec![], aim: vec![], hold: vec![] }.spot(0.5, 0.5), None);
    }
}
