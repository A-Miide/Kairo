//! The one place lighting state lives: what is on now, what it is fading to,
//! the master and the blackout. It has no clock and no sockets: the server
//! calls `tick` with the time that passed and sends `frames()`.

use std::collections::BTreeMap;

use crate::model::{channel_values, Config, LightCue};
use crate::CHANNELS;

type Universe = [f32; CHANNELS];

pub struct Engine {
    cfg: Config,
    now: BTreeMap<u16, Universe>,
    from: BTreeMap<u16, Universe>,
    to: BTreeMap<u16, Universe>,
    elapsed: f32,
    duration: f32,
    scene: Option<String>,
    blackout: bool,
    master: f32,
}

impl Default for Engine {
    fn default() -> Self {
        Engine { cfg: Config::default(), now: BTreeMap::new(), from: BTreeMap::new(), to: BTreeMap::new(), elapsed: 0.0, duration: 0.0, scene: None, blackout: false, master: 1.0 }
    }
}

impl Engine {
    pub fn config(&self) -> &Config {
        &self.cfg
    }

    /// Takes a new setup (already validated). Editing the setup while a scene is
    /// live must not turn the lights off: that scene, if it is still there, is
    /// called again at once with no fade. Anything else starts dark.
    pub fn set_config(&mut self, cfg: Config) {
        let live = self.scene.take();
        self.cfg = cfg;
        self.now.clear();
        self.from.clear();
        for f in &self.cfg.fixtures {
            self.now.entry(f.universe).or_insert([0.0; CHANNELS]);
        }
        self.to = self.now.clone();
        self.from = self.now.clone();
        self.elapsed = 0.0;
        self.duration = 0.0;
        if let Some(id) = live {
            let _ = self.go(&id, Some(0.0));
        }
    }

    /// The scene most recently called, once it has been, until the setup changes.
    pub fn live_scene(&self) -> Option<&str> {
        self.scene.as_deref()
    }

    /// True while a fade is still running.
    pub fn fading(&self) -> bool {
        self.elapsed < self.duration
    }

    pub fn blackout(&self) -> bool {
        self.blackout
    }
    pub fn set_blackout(&mut self, on: bool) {
        self.blackout = on;
    }
    pub fn master(&self) -> f32 {
        self.master
    }
    /// 0.0 to 1.0.
    pub fn set_master(&mut self, level: f32) {
        self.master = if level.is_finite() { level.clamp(0.0, 1.0) } else { 1.0 };
    }

    /// Calls a scene: every fixture fades from where it is to the scene's look
    /// over `fade` seconds (the scene's own when `None`). Returns the scene's
    /// cue for the lighting program, if it has one. The error is a missing scene.
    pub fn go(&mut self, scene_id: &str, fade: Option<f32>) -> Result<Option<LightCue>, String> {
        let scene = self.cfg.scenes.iter().find(|s| s.id == scene_id).ok_or_else(|| "That scene isn't there any more.".to_string())?.clone();
        let mut target: BTreeMap<u16, Universe> = self.now.keys().map(|u| (*u, [0.0; CHANNELS])).collect();
        for level in &scene.levels {
            let Some(f) = self.cfg.fixtures.iter().find(|f| f.id == level.fixture) else { continue };
            let values = channel_values(f.kind, level.level, &level.color);
            let u = target.entry(f.universe).or_insert([0.0; CHANNELS]);
            for (i, v) in values.iter().enumerate() {
                u[f.address as usize - 1 + i] = *v;
            }
        }
        self.from = self.now.clone();
        self.to = target;
        self.elapsed = 0.0;
        self.duration = fade.unwrap_or(scene.fade).clamp(0.0, crate::model::MAX_FADE);
        if self.duration == 0.0 {
            self.now = self.to.clone();
        }
        self.scene = Some(scene.id);
        Ok(scene.cue)
    }

    /// Moves the fade on by `dt` seconds. True when the levels changed.
    pub fn tick(&mut self, dt: f32) -> bool {
        if !self.fading() { return false; }
        self.elapsed = (self.elapsed + dt.max(0.0)).min(self.duration);
        let t = if self.duration > 0.0 { self.elapsed / self.duration } else { 1.0 };
        for (u, to) in &self.to {
            let from = self.from.get(u).copied().unwrap_or([0.0; CHANNELS]);
            let now = self.now.entry(*u).or_insert([0.0; CHANNELS]);
            for c in 0..CHANNELS {
                now[c] = from[c] + (to[c] - from[c]) * t;
            }
        }
        true
    }

    /// What goes out now: for every patched universe, 512 channel values with the
    /// master and blackout applied. Only the channels of the highest patched
    /// fixture are trimmed to an even count by the packet encoders.
    pub fn frames(&self) -> Vec<(u16, Vec<u8>)> {
        let k = if self.blackout { 0.0 } else { self.master };
        self.now
            .iter()
            .map(|(u, ch)| {
                let top = self.cfg.fixtures.iter().filter(|f| f.universe == *u).map(|f| f.address as usize - 1 + f.kind.channels()).max().unwrap_or(CHANNELS);
                (*u, ch[..top].iter().map(|v| (v * k).round().clamp(0.0, 255.0) as u8).collect())
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Fixture, FixtureKind, Scene, SceneLevel};

    fn engine() -> Engine {
        let mut e = Engine::default();
        e.set_config(Config {
            enabled: true,
            fixtures: vec![
                Fixture { id: "wash".into(), name: "Wash".into(), kind: FixtureKind::Rgb, universe: 1, address: 1 },
                Fixture { id: "spot".into(), name: "Spot".into(), kind: FixtureKind::Dimmer, universe: 2, address: 10 },
            ],
            scenes: vec![
                Scene { id: "red".into(), name: "Red".into(), fade: 2.0, levels: vec![SceneLevel { fixture: "wash".into(), level: 100, color: "#ff0000".into() }, SceneLevel { fixture: "spot".into(), level: 50, color: "#ffffff".into() }], cue: Some(LightCue { page: "Sunday".into(), name: "Red".into() }) },
                Scene { id: "dark".into(), name: "Dark".into(), fade: 0.0, levels: vec![], cue: None },
            ],
            ..Config::default()
        });
        e
    }

    fn frame(e: &Engine, u: u16) -> Vec<u8> {
        e.frames().into_iter().find(|(x, _)| *x == u).unwrap().1
    }

    #[test]
    fn starts_dark_in_every_patched_universe() {
        let e = engine();
        assert_eq!(e.frames().len(), 2);
        assert_eq!(frame(&e, 1), vec![0, 0, 0], "trimmed to the last patched channel");
        assert_eq!(frame(&e, 2).len(), 10);
        assert!(!e.fading());
    }

    #[test]
    fn a_scene_with_no_fade_is_instant_and_returns_its_cue() {
        let mut e = engine();
        assert!(e.go("red", Some(0.0)).unwrap().is_some());
        assert_eq!(frame(&e, 1), vec![255, 0, 0]);
        assert_eq!(frame(&e, 2)[9], 128);
        assert_eq!(e.live_scene(), Some("red"));
    }

    #[test]
    fn the_scene_fade_runs_in_even_steps() {
        let mut e = engine();
        e.go("red", None).unwrap();
        assert!(e.fading());
        assert_eq!(frame(&e, 1)[0], 0, "nothing moves until time passes");
        assert!(e.tick(0.5));
        assert_eq!(frame(&e, 1)[0], 64, "a quarter of a 2 s fade");
        e.tick(0.5);
        assert_eq!(frame(&e, 1)[0], 128);
        e.tick(5.0);
        assert_eq!(frame(&e, 1)[0], 255);
        assert!(!e.fading());
        assert!(!e.tick(1.0), "nothing changes once it has arrived");
    }

    #[test]
    fn a_new_scene_midway_fades_from_where_it_is() {
        let mut e = engine();
        e.go("red", None).unwrap();
        e.tick(1.0); // halfway: 128
        e.go("dark", Some(1.0)).unwrap();
        assert_eq!(frame(&e, 1)[0], 128, "starts from the level the lights had");
        e.tick(0.5);
        assert_eq!(frame(&e, 1)[0], 64);
    }

    #[test]
    fn fixtures_a_scene_leaves_out_go_dark() {
        let mut e = engine();
        e.go("red", Some(0.0)).unwrap();
        e.go("dark", None).unwrap();
        assert_eq!(frame(&e, 1), vec![0, 0, 0]);
        assert_eq!(frame(&e, 2)[9], 0);
    }

    #[test]
    fn master_and_blackout_scale_what_is_sent() {
        let mut e = engine();
        e.go("red", Some(0.0)).unwrap();
        e.set_master(0.5);
        assert_eq!(frame(&e, 1)[0], 128);
        e.set_blackout(true);
        assert_eq!(frame(&e, 1), vec![0, 0, 0]);
        e.set_blackout(false);
        assert_eq!(frame(&e, 1)[0], 128, "the look is still there under a blackout");
        e.set_master(f32::NAN);
        assert_eq!(e.master(), 1.0);
        e.set_master(7.0);
        assert_eq!(e.master(), 1.0);
    }

    #[test]
    fn an_unknown_scene_is_an_error_and_changes_nothing() {
        let mut e = engine();
        e.go("red", Some(0.0)).unwrap();
        assert!(e.go("nope", None).is_err());
        assert_eq!(frame(&e, 1)[0], 255);
        assert_eq!(e.live_scene(), Some("red"));
    }

    #[test]
    fn editing_the_setup_keeps_the_live_scene_on_and_a_removed_one_goes_dark() {
        let mut e = engine();
        e.go("red", Some(0.0)).unwrap();
        let mut cfg = e.config().clone();
        cfg.scenes[0].name = "Crimson".into();
        e.set_config(cfg.clone());
        assert_eq!(frame(&e, 1), vec![255, 0, 0], "the lights stay as they were");
        assert_eq!(e.live_scene(), Some("red"));
        cfg.scenes.remove(0);
        e.set_config(cfg);
        assert_eq!(frame(&e, 1), vec![0, 0, 0]);
        assert_eq!(e.live_scene(), None);
    }
}
