//! The one place lighting state lives: what is on now, what it is fading to,
//! the master and the blackout. It has no clock and no sockets: the server
//! calls `tick` with the time that passed and sends `frames()`.

use std::collections::BTreeMap;

use crate::model::{fixture_values, head_values, level_channels, steady_channels, Config, Direction, EffectKind, FixtureKind, LightCue};
use crate::CHANNELS;

type Universe = [f32; CHANNELS];

/// How long a blink lasts, and how many flashes a second.
pub const BLINK_SECS: f32 = 6.0;
const BLINK_HZ: f32 = 2.0;
/// Seconds a followed colour takes to cover most of the way to a new one, and to come in or go out.
const FOLLOW_EASE: f32 = 1.5;
const FOLLOW_IN: f32 = 1.0;

pub struct Engine {
    cfg: Config,
    now: BTreeMap<u16, Universe>,
    from: BTreeMap<u16, Universe>,
    to: BTreeMap<u16, Universe>,
    /// Where the look's effect moves the lights: each light's second colour (Drift), or dark (Pulse).
    alt: BTreeMap<u16, Universe>,
    effect: crate::model::Effect,
    /// Which light (an index into `lights`) each channel belongs to, for effects that move across the
    /// stage; -1 where an effect leaves the channel be.
    owner: BTreeMap<u16, [i16; CHANNELS]>,
    /// Each light in the live look: where along the effect's direction it sits (0.0 to 1.0) and its
    /// step in a chase.
    lights: Vec<(f32, usize)>,
    steps: usize,
    /// A moving head being pointed by hand in setup: its id and raw pan and tilt (0.0 to 1.0).
    aim_test: Option<(String, f32, f32)>,
    /// A light being found by eye in setup: its id and seconds so far. It flashes full white, then ends by itself.
    blink: Option<(String, f32)>,
    /// Seconds the effect has run, and the tempo from MIDI clock.
    clock: f32,
    bpm: Option<f32>,
    elapsed: f32,
    duration: f32,
    scene: Option<String>,
    blackout: bool,
    master: f32,
    /// Levels set by physical faders, 0.0 to 1.0, by light id and by look id. Not saved; a light or look
    /// with none is at 1.0. A look's gain applies while that look is the one up.
    light_gain: BTreeMap<String, f32>,
    scene_gain: BTreeMap<String, f32>,
    /// Follow the screen: the colour on the output (`follow_to`), the eased colour the lights are at
    /// (`follow_now`) and how far the followed lights have moved from their look to it (`follow_mix`, 0.0 to 1.0).
    follow_to: Option<[f32; 3]>,
    follow_now: [f32; 3],
    follow_mix: f32,
    /// Each light in the live look: its level and the spot a head points at.
    live: BTreeMap<String, (u8, Option<[f32; 2]>)>,
    /// Pulse with the music: the latest input level (0.0 to 1.0), the smoothed level, and whether singing is going on.
    pulse_in: f32,
    pulse_now: f32,
    song_up: bool,
}

impl Default for Engine {
    fn default() -> Self {
        Engine { cfg: Config::default(), now: BTreeMap::new(), from: BTreeMap::new(), to: BTreeMap::new(), alt: BTreeMap::new(), effect: Default::default(), owner: BTreeMap::new(), lights: Vec::new(), steps: 0, aim_test: None, blink: None, clock: 0.0, bpm: None, elapsed: 0.0, duration: 0.0, scene: None, blackout: false, master: 1.0, light_gain: BTreeMap::new(), scene_gain: BTreeMap::new(), follow_to: None, follow_now: [0.0; 3], follow_mix: 0.0, live: BTreeMap::new(), pulse_in: 0.0, pulse_now: 0.0, song_up: false }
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
        self.alt.clear();
        self.owner.clear();
        self.lights.clear();
        self.aim_test = None;
        self.blink = None;
        self.effect = Default::default();
        self.live.clear();
        self.elapsed = 0.0;
        self.duration = 0.0;
        // Faders keep their levels across an edit, for lights and looks that still have a fader. One whose
        // fader was taken off goes back to full (nothing could bring it up again).
        let faders = &self.cfg.faders;
        self.light_gain.retain(|id, _| faders.iter().any(|f| matches!(&f.target, crate::model::FaderTarget::Light { id: t } if t == id)));
        self.scene_gain.retain(|id, _| faders.iter().any(|f| matches!(&f.target, crate::model::FaderTarget::Scene { id: t } if t == id)));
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
    /// The tempo a pulse follows (MIDI clock), or `None` for the look's own speed.
    pub fn set_bpm(&mut self, bpm: Option<f32>) {
        self.bpm = bpm.filter(|b| b.is_finite() && (20.0..=300.0).contains(b));
    }

    /// True while the live look has an effect running.
    pub fn animating(&self) -> bool {
        self.effect.kind != EffectKind::Still && !self.alt.is_empty()
    }

    /// Points one moving head by hand, lit white at full, over whatever look is on; `None` hands it back.
    /// Pan and tilt are 0.0 to 1.0 of the head's travel. The error is a light that isn't a moving head.
    pub fn set_aim_test(&mut self, test: Option<(&str, f32, f32)>) -> Result<(), String> {
        self.aim_test = match test {
            None => None,
            Some((id, pan, tilt)) => {
                let f = self.cfg.fixtures.iter().find(|f| f.id == id).ok_or("That light isn't there any more.")?;
                if f.kind != FixtureKind::Moving || f.profile.is_none() {
                    return Err(format!("{} isn't a moving head.", f.name));
                }
                let unit = |v: f32| if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.5 };
                Some((id.to_string(), unit(pan), unit(tilt)))
            }
        };
        Ok(())
    }

    /// The colour now on the output, or `None` when it can't be told (the lights keep the last one). The first
    /// colour is taken as it is; after that the lights ease to each new one.
    pub fn set_follow_color(&mut self, color: Option<[u8; 3]>) {
        let Some(c) = color else { return };
        let c = c.map(f32::from);
        if self.follow_to.is_none() && self.follow_mix < 0.002 { self.follow_now = c; }
        self.follow_to = Some(c);
    }

    /// The loudest the input has been since the last call, 0.0 to 1.0. The brightness follows it, smoothed.
    pub fn set_pulse_level(&mut self, level: f32) {
        self.pulse_in = if level.is_finite() { level.clamp(0.0, 1.0) } else { 0.0 };
    }

    /// Singing is going on (a song slide is up, or singing is heard), for a pulse that is only for singing.
    pub fn set_song_up(&mut self, up: bool) {
        self.song_up = up;
    }

    /// True when some light is set to pulse.
    pub fn pulses(&self) -> bool {
        !self.cfg.pulse.groups.is_empty()
    }

    /// How bright the pulsing lights are now, in percent of their look: between the floor and the ceiling.
    /// `None` when none pulse.
    pub fn pulse_percent(&self) -> Option<u8> {
        self.pulse_gain().map(|g| (g * 100.0).round() as u8)
    }

    fn pulse_gain(&self) -> Option<f32> {
        if !self.pulses() { return None; }
        let level = if self.cfg.pulse.songs_only && !self.song_up { 0.0 } else { self.pulse_now };
        Some(self.cfg.pulse.gain(level))
    }

    /// True when some light is set to follow the screen.
    pub fn follows(&self) -> bool {
        !self.cfg.follow.groups.is_empty()
    }

    /// The colour the followed lights are at now (`#rrggbb`), once there is one and they are following it.
    pub fn follow_color(&self) -> Option<String> {
        if !self.follows() || self.follow_mix < 0.002 { return None; }
        let [r, g, b] = self.follow_now.map(|v| v.round().clamp(0.0, 255.0) as u8);
        Some(format!("#{r:02x}{g:02x}{b:02x}"))
    }

    /// What a followed light takes in place of its look, per channel of universe `u` up to `top`:
    /// (weight 0.0 to 1.0, value). Weight 0 where nothing is followed. Empty when nothing is.
    fn follow_layer(&self, u: u16, top: usize) -> Vec<(f32, f32)> {
        let Some(hex) = self.follow_color() else { return Vec::new() };
        let t = if self.duration > 0.0 { (self.elapsed / self.duration).clamp(0.0, 1.0) } else { 1.0 };
        let w = self.follow_mix * t;
        let mut out = vec![(0.0f32, 0.0f32); top];
        for f in self.cfg.fixtures.iter().filter(|f| f.universe == u && self.cfg.follow.groups.iter().any(|g| g == &f.group)) {
            let (level, aim) = self.live.get(&f.id).copied().unwrap_or((0, None));
            let values = fixture_values(f, level, &hex, aim);
            let steady = steady_channels(f);
            for (i, v) in values.iter().enumerate() {
                // A head's aim and shutter stay as the look has them.
                if steady.contains(&i) { continue; }
                if let Some(slot) = out.get_mut(f.address as usize - 1 + i) { *slot = (w, *v); }
            }
        }
        out
    }

    /// A fader moved: sets one light's level (0.0 to 1.0). The error is a light that isn't there.
    pub fn set_light_gain(&mut self, id: &str, gain: f32) -> Result<(), String> {
        if !self.cfg.fixtures.iter().any(|f| f.id == id) { return Err("That light isn't there any more.".into()); }
        self.light_gain.insert(id.to_string(), unit(gain));
        Ok(())
    }

    /// A fader moved: sets a look's master level (0.0 to 1.0), applied while that look is up.
    pub fn set_scene_gain(&mut self, id: &str, gain: f32) -> Result<(), String> {
        if !self.cfg.scenes.iter().any(|s| s.id == id) { return Err("That look isn't there any more.".into()); }
        self.scene_gain.insert(id.to_string(), unit(gain));
        Ok(())
    }

    /// The levels faders have set: by light id and by look id, as percentages.
    pub fn gains(&self) -> (BTreeMap<String, u8>, BTreeMap<String, u8>) {
        let pct = |m: &BTreeMap<String, f32>| m.iter().map(|(k, v)| (k.clone(), (v * 100.0).round() as u8)).collect();
        (pct(&self.light_gain), pct(&self.scene_gain))
    }

    /// What multiplies each channel of universe `u` (up to `top`): a light's fader and the live look's.
    fn channel_gains(&self, u: u16, top: usize) -> Vec<f32> {
        let mut g = vec![1.0f32; top];
        let scene = self.scene.as_ref().and_then(|s| self.scene_gain.get(s)).copied().unwrap_or(1.0);
        let pulse = self.pulse_gain();
        if scene >= 1.0 && self.light_gain.is_empty() && pulse.is_none() { return g; }
        for f in self.cfg.fixtures.iter().filter(|f| f.universe == u) {
            let beat = pulse.filter(|_| self.cfg.pulse.groups.iter().any(|x| x == &f.group)).unwrap_or(1.0);
            let k = self.light_gain.get(&f.id).copied().unwrap_or(1.0) * scene * beat;
            if k >= 1.0 { continue; }
            for c in level_channels(f) {
                if let Some(slot) = g.get_mut(f.address as usize - 1 + c) { *slot = k; }
            }
        }
        g
    }

    pub fn master(&self) -> f32 {
        self.master
    }

    /// Makes one light flash full white for `BLINK_SECS` so someone can see which it is; `None` stops it.
    /// The error is a light that isn't there.
    pub fn set_blink(&mut self, id: Option<&str>) -> Result<(), String> {
        self.blink = match id {
            None => None,
            Some(id) => {
                if !self.cfg.fixtures.iter().any(|f| f.id == id) { return Err("That light isn't there any more.".into()); }
                Some((id.to_string(), 0.0))
            }
        };
        Ok(())
    }

    /// The light flashing now, if any.
    pub fn blinking(&self) -> Option<&str> {
        self.blink.as_ref().map(|(id, _)| id.as_str())
    }

    /// What the blinking light takes now: full white on the flash, dark between (a head's shutter closes).
    fn blink_values(&self) -> Option<(u16, usize, Vec<u8>)> {
        let (id, t) = self.blink.as_ref()?;
        let f = self.cfg.fixtures.iter().find(|f| &f.id == id)?;
        let on = ((t * BLINK_HZ * 2.0) as u32) % 2 == 0;
        let values = fixture_values(f, if on { 100 } else { 0 }, "#ffffff", None);
        Some((f.universe, f.address as usize - 1, values.iter().map(|v| v.round().clamp(0.0, 255.0) as u8).collect()))
    }

    /// Only the blinking light, on its own universe and nothing else: what goes out in Practice, when
    /// the looks themselves are not sent. Empty when nothing blinks.
    pub fn blink_frames(&self) -> Vec<(u16, Vec<u8>)> {
        self.blink_values().map_or_else(Vec::new, |(u, a, v)| {
            let mut out = vec![0u8; a + v.len()];
            out[a..].copy_from_slice(&v);
            vec![(u, out)]
        })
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
        let mut alt = target.clone();
        let mut owner: BTreeMap<u16, [i16; CHANNELS]> = self.now.keys().map(|u| (*u, [-1; CHANNELS])).collect();
        let mut lights = Vec::new();
        let dark = scene.effect.kind != EffectKind::Drift;
        self.live = scene.levels.iter().map(|l| (l.fixture.clone(), (l.level, l.aim))).collect();
        for level in &scene.levels {
            let Some(f) = self.cfg.fixtures.iter().find(|f| f.id == level.fixture) else { continue };
            let values = fixture_values(f, level.level, &level.color, level.aim);
            // Where the effect takes the light: its second colour, or dark when it has none (a drift
            // with no second colour stays put).
            let second = match (&level.color2, dark) {
                (Some(c2), _) => fixture_values(f, level.level, c2, level.aim),
                (None, true) => fixture_values(f, 0, &level.color, level.aim),
                (None, false) => values.clone(),
            };
            let a = f.address as usize - 1;
            let u = target.entry(f.universe).or_insert([0.0; CHANNELS]);
            u[a..a + values.len()].copy_from_slice(&values);
            alt.entry(f.universe).or_insert([0.0; CHANNELS])[a..a + second.len()].copy_from_slice(&second);
            let steady = steady_channels(f);
            let o = owner.entry(f.universe).or_insert([-1; CHANNELS]);
            for i in 0..values.len() {
                o[a + i] = if steady.contains(&i) { -1 } else { lights.len() as i16 };
            }
            let along = match scene.effect.direction {
                Direction::LeftRight => f.x,
                Direction::RightLeft => 1.0 - f.x,
                Direction::CenterOut => (f.x - 0.5).abs() * 2.0,
                Direction::BackFront => f.y,
            };
            lights.push((along.clamp(0.0, 1.0), 0));
        }
        // A chase steps through the places in order; lights level with each other go together.
        let mut places: Vec<i32> = lights.iter().map(|(d, _)| (d * 100.0).round() as i32).collect();
        places.sort_unstable();
        places.dedup();
        for l in &mut lights {
            l.1 = places.binary_search(&((l.0 * 100.0).round() as i32)).unwrap_or(0);
        }
        self.steps = places.len();
        self.lights = lights;
        self.owner = owner;
        self.effect = scene.effect;
        self.alt = if scene.effect.kind == EffectKind::Still { BTreeMap::new() } else { alt };
        self.clock = 0.0;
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
        if let Some((_, t)) = &mut self.blink {
            *t += dt.max(0.0);
            if *t >= BLINK_SECS { self.blink = None; }
        }
        let blinking = self.blink.is_some();
        let following = self.ease_follow(dt) | self.ease_pulse(dt);
        if self.animating() {
            self.clock += dt.max(0.0);
        }
        if !self.fading() { return self.animating() || blinking || following; }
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

    /// Moves the smoothed input level on by `dt`. True while the pulsing lights are still changing.
    fn ease_pulse(&mut self, dt: f32) -> bool {
        if !self.pulses() { return false; }
        let before = self.pulse_gain();
        self.pulse_now = crate::live::smooth(self.pulse_now, self.pulse_in, dt);
        if (self.pulse_now - self.pulse_in).abs() < 0.002 { self.pulse_now = self.pulse_in; }
        before != self.pulse_gain()
    }

    /// Eases the followed colour and its weight on by `dt`. True while either is still moving.
    fn ease_follow(&mut self, dt: f32) -> bool {
        let dt = dt.max(0.0);
        let want = if self.follows() && self.follow_to.is_some() { 1.0 } else { 0.0 };
        let mut moving = false;
        if (want - self.follow_mix).abs() > 0.002 {
            self.follow_mix += (want - self.follow_mix) * (1.0 - (-dt / FOLLOW_IN).exp());
            moving = true;
        } else {
            self.follow_mix = want;
        }
        if let Some(to) = self.follow_to {
            let a = 1.0 - (-dt / FOLLOW_EASE).exp();
            for c in 0..3 {
                if (to[c] - self.follow_now[c]).abs() > 0.4 {
                    self.follow_now[c] += (to[c] - self.follow_now[c]) * a;
                    moving = true;
                } else {
                    self.follow_now[c] = to[c];
                }
            }
        }
        moving
    }

    /// How far the effect has moved each light of the look (in `lights` order) toward where it goes,
    /// 0.0 to 1.0, now. An effect grows in with the fade.
    fn effect_amounts(&self) -> Vec<f32> {
        use std::f32::consts::TAU;
        let arrived = if self.duration > 0.0 { (self.elapsed / self.duration).clamp(0.0, 1.0) } else { 1.0 };
        let (c, p) = (self.clock, self.effect.period);
        let beat = self.bpm.map(|b| 60.0 / b);
        let swell = |phase: f32| (1.0 - (TAU * phase).cos()) / 2.0;
        self.lights.iter().enumerate().map(|(n, &(along, step))| {
            let amount = match self.effect.kind {
                EffectKind::Still => 0.0,
                // Out and back once a period, easing at each end.
                EffectKind::Drift => swell(c / p),
                // Full on the beat, falling to 30% before the next.
                EffectKind::Pulse => 0.7 * (1.0 - (-5.0 * (c / beat.unwrap_or(p)).fract()).exp()),
                // The drift's swell, reaching each light later the further along it sits.
                EffectKind::Wave => 0.85 * swell(c / p - along),
                // One place lit at a time, a step a beat (or the period shared out).
                EffectKind::Chase => {
                    let each = beat.unwrap_or(p / self.steps.max(1) as f32);
                    if (c / each) as usize % self.steps.max(1) == step { 0.0 } else { 1.0 }
                }
                // Every light dims and comes back together.
                EffectKind::Breathe => 0.9 * swell(c / p),
                // Held at 60%, with lights flashing to full at random, about eight times a second.
                EffectKind::Sparkle => {
                    let slot = (c * 8.0) as u64;
                    let h = (n as u64 + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ slot.wrapping_mul(0xBF58_476D_1CE4_E5B9);
                    let h = (h ^ (h >> 31)).wrapping_mul(0x94D0_49BB_1331_11EB);
                    if (h >> 40) % 100 < 12 { 0.0 } else { 0.4 }
                }
            };
            amount * arrived
        }).collect()
    }

    /// What goes out now: for every patched universe, 512 channel values with the
    /// look's effect, the master and blackout applied. Only the channels of the highest patched
    /// fixture are trimmed to an even count by the packet encoders.
    pub fn frames(&self) -> Vec<(u16, Vec<u8>)> {
        let k = if self.blackout { 0.0 } else { self.master };
        let amounts = if self.animating() { self.effect_amounts() } else { Vec::new() };
        let test = self.aim_test.as_ref().and_then(|(id, pan, tilt)| {
            let f = self.cfg.fixtures.iter().find(|f| &f.id == id)?;
            Some((f.universe, f.address as usize - 1, head_values(f.profile.as_ref()?, 100, "#ffffff", *pan, *tilt)))
        });
        self.now
            .iter()
            .map(|(u, ch)| {
                let top = self.cfg.fixtures.iter().filter(|f| f.universe == *u).map(|f| f.address as usize - 1 + f.channel_count()).max().unwrap_or(CHANNELS);
                let (alt, owner) = (self.alt.get(u), self.owner.get(u));
                let gains = self.channel_gains(*u, top);
                let follow = self.follow_layer(*u, top);
                let mut out: Vec<u8> = ch[..top].iter().enumerate().map(|(i, v)| {
                    let (w, fv) = follow.get(i).copied().unwrap_or((0.0, 0.0));
                    let e = owner.and_then(|o| usize::try_from(o[i]).ok()).and_then(|n| amounts.get(n)).copied().unwrap_or(0.0) * (1.0 - w);
                    let v = alt.map_or(*v, |a| v + (a[i] - v) * e);
                    let v = v + (fv - v) * w;
                    (v * k * gains[i]).round().clamp(0.0, 255.0) as u8
                }).collect();
                if let Some((_, a, values)) = self.blink_values().as_ref().filter(|b| b.0 == *u && !self.blackout) {
                    out.resize(out.len().max(a + values.len()), 0);
                    out[*a..*a + values.len()].copy_from_slice(values);
                }
                if let Some((tu, a, values)) = test.as_ref().filter(|t| t.0 == *u && !self.blackout) {
                    let _ = tu;
                    for (i, v) in values.iter().enumerate() {
                        out[a + i] = v.round().clamp(0.0, 255.0) as u8;
                    }
                }
                (*u, out)
            })
            .collect()
    }
}

fn unit(v: f32) -> f32 {
    if v.is_finite() { v.clamp(0.0, 1.0) } else { 1.0 }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Effect, EffectKind, Fixture, FixtureKind, Scene, SceneLevel};

    fn engine() -> Engine {
        let mut e = Engine::default();
        e.set_config(Config {
            enabled: true,
            fixtures: vec![
                Fixture { id: "wash".into(), name: "Wash".into(), kind: FixtureKind::Rgb, universe: 1, address: 1, group: String::new(), x: 0.5, y: 0.5, z: 0.7, profile: None, model: String::new(), placed: false, rdm: None },
                Fixture { id: "spot".into(), name: "Spot".into(), kind: FixtureKind::Dimmer, universe: 2, address: 10, group: String::new(), x: 0.5, y: 0.5, z: 0.7, profile: None, model: String::new(), placed: false, rdm: None },
            ],
            scenes: vec![
                Scene { id: "red".into(), name: "Red".into(), fade: 2.0, levels: vec![SceneLevel { fixture: "wash".into(), level: 100, color: "#ff0000".into(), color2: None, aim: None }, SceneLevel { fixture: "spot".into(), level: 50, color: "#ffffff".into(), color2: None, aim: None }], cue: Some(LightCue { page: "Sunday".into(), name: "Red".into() }), effect: Effect::default() },
                Scene { id: "dark".into(), name: "Dark".into(), fade: 0.0, levels: vec![], cue: None, effect: Effect::default() },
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
    fn a_light_fader_scales_only_that_light_and_a_look_fader_the_look_that_is_up() {
        let mut e = engine();
        e.go("red", Some(0.0)).unwrap();
        e.set_light_gain("wash", 0.5).unwrap();
        assert_eq!(frame(&e, 1), vec![128, 0, 0], "the wash is at half");
        assert_eq!(frame(&e, 2)[9], 128, "the spot (50%) is untouched");
        e.set_scene_gain("red", 0.5).unwrap();
        assert_eq!(frame(&e, 1)[0], 64, "the look's fader multiplies the light's");
        assert_eq!(frame(&e, 2)[9], 64);
        e.go("dark", Some(0.0)).unwrap();
        e.go("red", Some(0.0)).unwrap();
        assert_eq!(frame(&e, 1)[0], 64, "faders stay where they were when the look is called again");
        assert_eq!(e.gains().0.get("wash"), Some(&50));
        assert!(e.set_light_gain("nobody", 1.0).is_err());
        e.set_light_gain("wash", f32::NAN).unwrap();
        assert_eq!(e.gains().0.get("wash"), Some(&100), "nonsense counts as full");
    }

    #[test]
    fn a_fader_on_a_head_scales_its_dimmer_not_its_aim_or_held_values() {
        use crate::model::{Profile, Role};
        let mut e = Engine::default();
        let head = Fixture { id: "h".into(), name: "H".into(), kind: FixtureKind::Moving, universe: 1, address: 1, group: String::new(), x: 0.5, y: 0.5, z: 0.7, model: String::new(), placed: false, rdm: None,
            profile: Some(Profile { channels: vec![Role::Pan, Role::Dimmer, Role::Red, Role::None], aim: vec![], hold: vec![0, 0, 0, 40] }) };
        e.set_config(Config { fixtures: vec![head], scenes: vec![Scene { id: "s".into(), name: "S".into(), fade: 0.0, levels: vec![SceneLevel { fixture: "h".into(), level: 100, color: "#ff0000".into(), color2: None, aim: None }], cue: None, effect: Effect::default() }], ..Config::default() });
        e.go("s", Some(0.0)).unwrap();
        e.set_light_gain("h", 0.5).unwrap();
        assert_eq!(frame(&e, 1), vec![128, 128, 255, 40], "pan stays, dimmer halves, colour stays with a dimmer, the held value stays");
    }

    #[test]
    fn editing_the_setup_keeps_fader_levels_and_taking_a_fader_off_puts_its_level_back_to_full() {
        use crate::model::{Fader, FaderTarget};
        let mut e = engine();
        let mut c = e.config().clone();
        c.faders = vec![Fader { channel: 1, controller: 1, target: FaderTarget::Light { id: "wash".into() } }, Fader { channel: 1, controller: 2, target: FaderTarget::Scene { id: "red".into() } }];
        e.set_config(c);
        e.set_light_gain("wash", 0.3).unwrap();
        e.set_scene_gain("red", 0.4).unwrap();
        let mut c = e.config().clone();
        c.fixtures.retain(|f| f.id != "spot");
        e.set_config(c);
        assert_eq!(e.gains().0.len() + e.gains().1.len(), 2, "an edit elsewhere keeps both");
        let mut c = e.config().clone();
        c.faders.remove(0);
        e.set_config(c);
        assert_eq!(e.gains().0.len(), 0, "the light lost its fader: back to full");
        assert_eq!(e.gains().1.len(), 1);
    }

    fn with_effect(kind: EffectKind, period: f32) -> Engine {
        let mut e = engine();
        let mut cfg = e.config().clone();
        cfg.scenes[0].effect = Effect { kind, period, direction: Direction::LeftRight };
        cfg.scenes[0].levels[0].color2 = Some("#0000ff".into());
        e.set_config(cfg);
        e
    }

    #[test]
    fn a_drift_goes_to_the_second_colour_and_back() {
        let mut e = with_effect(EffectKind::Drift, 4.0);
        e.go("red", Some(0.0)).unwrap();
        assert_eq!(frame(&e, 1), vec![255, 0, 0], "starts on the look");
        assert!(e.tick(2.0), "an effect keeps the lights moving");
        assert_eq!(frame(&e, 1), vec![0, 0, 255], "half a period: the second colour");
        e.tick(1.0);
        assert_eq!(frame(&e, 1), vec![128, 0, 128], "three quarters: halfway back");
        e.tick(1.0);
        assert_eq!(frame(&e, 1), vec![255, 0, 0], "a whole period: the look again");
        assert_eq!(frame(&e, 2)[9], 128, "a light with no second colour stays put");
    }

    #[test]
    fn a_pulse_follows_the_tempo_when_there_is_one() {
        let mut e = with_effect(EffectKind::Pulse, 2.0);
        e.go("red", Some(0.0)).unwrap();
        assert_eq!(frame(&e, 1)[0], 255, "full on the beat");
        e.tick(1.0);
        let low = frame(&e, 1)[0];
        assert!(low < 100, "falls back between beats, got {low}");
        e.set_bpm(Some(120.0));
        e.tick(0.5); // 1.5 s: on a 0.5 s beat
        assert_eq!(frame(&e, 1)[0], 255);
        e.set_bpm(Some(f32::NAN));
        e.tick(0.5); // own 2 s period again: 2.0 s is on the beat
        assert_eq!(frame(&e, 1)[0], 255);
    }

    #[test]
    fn an_effect_waits_for_the_fade_and_still_looks_hold() {
        let mut e = with_effect(EffectKind::Drift, 4.0);
        e.go("red", Some(4.0)).unwrap();
        e.tick(2.0);
        assert_eq!(frame(&e, 1), vec![64, 0, 128], "halfway in, the drift is only half applied");
        e.go("dark", None).unwrap();
        assert!(!e.animating());
        assert!(!e.tick(1.0));
    }

    /// The engine above with the wash in the group "Front" and the named groups set to follow the screen.
    fn following(groups: &[&str]) -> Engine {
        let mut c = engine().config().clone();
        c.fixtures[0].group = "Front".into();
        c.follow.groups = groups.iter().map(|g| g.to_string()).collect();
        let mut e = Engine::default();
        e.set_config(c);
        e.go("red", Some(0.0)).unwrap();
        e
    }

    fn settle(e: &mut Engine, secs: f32) {
        for _ in 0..(secs * 30.0) as usize { e.tick(1.0 / 30.0); }
    }

    #[test]
    fn nothing_follows_unless_a_group_is_chosen() {
        let mut e = following(&[]);
        let before = e.frames();
        e.set_follow_color(Some([0, 255, 0]));
        settle(&mut e, 5.0);
        assert_eq!(e.frames(), before);
        assert_eq!(e.follow_color(), None);
    }

    #[test]
    fn a_followed_group_eases_to_the_screens_colour_and_others_stay() {
        let mut e = following(&["Front"]);
        assert_eq!(frame(&e, 1)[..3], [255, 0, 0]);
        e.set_follow_color(Some([0, 0, 255]));
        e.tick(1.0 / 30.0);
        let early = frame(&e, 1);
        assert!(early[0] > 200 && early[2] < 100, "it eases rather than jumping: {early:?}");
        settle(&mut e, 8.0);
        assert_eq!(frame(&e, 1)[..3], [0, 0, 255]);
        assert_eq!(e.follow_color().as_deref(), Some("#0000ff"));
        // The unnamed group was not chosen: its light is as the look has it.
        assert_eq!(frame(&e, 2)[9], 128);
    }

    #[test]
    fn a_new_colour_is_reached_by_easing_and_an_unknown_one_changes_nothing() {
        let mut e = following(&["Front"]);
        e.set_follow_color(Some([255, 255, 0]));
        settle(&mut e, 5.0);
        e.set_follow_color(None);
        settle(&mut e, 5.0);
        assert_eq!(e.follow_color().as_deref(), Some("#ffff00"));
        e.set_follow_color(Some([0, 0, 255]));
        e.tick(0.1);
        let mid = e.follow_color().unwrap();
        assert!(mid != "#ffff00" && mid != "#0000ff", "{mid}");
        settle(&mut e, 10.0);
        assert_eq!(e.follow_color().as_deref(), Some("#0000ff"));
    }

    #[test]
    fn a_light_the_look_leaves_dark_stays_dark_while_it_follows() {
        let mut e = following(&["Front"]);
        e.set_follow_color(Some([255, 255, 255]));
        settle(&mut e, 8.0);
        e.go("dark", Some(0.0)).unwrap();
        settle(&mut e, 8.0);
        assert_eq!(frame(&e, 1)[..3], [0, 0, 0]);
    }

    #[test]
    fn turning_the_option_off_brings_the_look_back() {
        let mut e = following(&["Front"]);
        e.set_follow_color(Some([0, 0, 255]));
        settle(&mut e, 8.0);
        let mut c = e.config().clone();
        c.follow.groups.clear();
        e.set_config(c);
        e.go("red", Some(0.0)).unwrap();
        settle(&mut e, 4.0);
        assert_eq!(frame(&e, 1)[..3], [255, 0, 0]);
    }

    fn pulsing(songs_only: bool) -> Engine {
        let mut c = engine().config().clone();
        c.pulse = crate::live::Pulse { groups: vec![String::new()], floor: 40, ceiling: 100, songs_only };
        let mut e = Engine::default();
        e.set_config(c);
        e.go("red", Some(0.0)).unwrap();
        e
    }

    #[test]
    fn nothing_pulses_unless_a_group_is_chosen() {
        let mut e = engine();
        e.go("red", Some(0.0)).unwrap();
        let before = e.frames();
        e.set_pulse_level(1.0);
        settle(&mut e, 2.0);
        assert_eq!(e.frames(), before);
        assert_eq!(e.pulse_percent(), None);
    }

    #[test]
    fn a_pulse_follows_the_level_between_its_floor_and_ceiling_and_never_goes_dark() {
        let mut e = pulsing(false);
        settle(&mut e, 3.0);
        assert_eq!(e.pulse_percent(), Some(40), "silence is the floor, not dark");
        assert_eq!(frame(&e, 1)[0], 102, "40% of full red");
        e.set_pulse_level(1.0);
        settle(&mut e, 1.0);
        assert_eq!(e.pulse_percent(), Some(100));
        assert_eq!(frame(&e, 1)[0], 255);
        e.set_pulse_level(0.5);
        settle(&mut e, 8.0);
        assert_eq!(e.pulse_percent(), Some(70));
        e.set_pulse_level(f32::NAN);
        settle(&mut e, 8.0);
        assert_eq!(e.pulse_percent(), Some(40));
    }

    #[test]
    fn a_pulse_rises_quicker_than_it_falls() {
        let mut e = pulsing(false);
        e.set_pulse_level(1.0);
        settle(&mut e, 0.2);
        let up = e.pulse_percent().unwrap();
        settle(&mut e, 1.0);
        e.set_pulse_level(0.0);
        settle(&mut e, 0.2);
        let down = e.pulse_percent().unwrap();
        assert!(up > 80, "{up}");
        assert!(down > 85, "{down}: it falls slowly");
    }

    #[test]
    fn a_pulse_for_songs_waits_for_a_song() {
        let mut e = pulsing(true);
        e.set_pulse_level(1.0);
        settle(&mut e, 2.0);
        assert_eq!(e.pulse_percent(), Some(40), "speaking does not move the lights");
        e.set_song_up(true);
        settle(&mut e, 1.0);
        assert_eq!(e.pulse_percent(), Some(100));
    }

    #[test]
    fn a_pulse_only_moves_its_own_group_and_sits_with_the_faders() {
        let mut c = engine().config().clone();
        c.fixtures[0].group = "Front".into();
        c.pulse = crate::live::Pulse { groups: vec!["Front".into()], floor: 50, ceiling: 100, songs_only: false };
        let mut e = Engine::default();
        e.set_config(c);
        e.go("red", Some(0.0)).unwrap();
        settle(&mut e, 3.0);
        assert_eq!(frame(&e, 1)[0], 128);
        assert_eq!(frame(&e, 2)[9], 128, "the spot is in another group and keeps the look's level");
        e.set_light_gain("wash", 0.5).unwrap();
        assert_eq!(frame(&e, 1)[0], 64, "a fader scales the pulse too");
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

    #[test]
    fn a_blinking_light_flashes_then_stops_by_itself() {
        let mut e = engine();
        e.go("red", Some(0.0)).unwrap();
        assert!(e.set_blink(Some("gone")).is_err());
        e.set_blink(Some("wash")).unwrap();
        assert_eq!(frame(&e, 1), vec![255, 255, 255], "on the flash it is full white");
        assert_eq!(e.blink_frames(), vec![(1, vec![255, 255, 255])]);
        assert!(e.tick(0.3), "a blink keeps the output moving");
        assert_eq!(frame(&e, 1), vec![0, 0, 0], "dark between flashes");
        assert_eq!(frame(&e, 2)[9], 128, "other lights are left as the look has them");
        e.tick(0.3);
        assert_eq!(frame(&e, 1), vec![255, 255, 255]);
        e.tick(BLINK_SECS);
        assert_eq!(e.blinking(), None);
        assert_eq!(frame(&e, 1), vec![255, 0, 0], "back to the look");
        assert!(e.blink_frames().is_empty());
    }

    #[test]
    fn a_blink_on_a_head_closes_its_shutter_between_flashes() {
        let mut e = Engine::default();
        let mut c = Config { enabled: true, ..Config::default() };
        crate::setup::add_light(&mut c, "head-8", "h", None, None).unwrap();
        e.set_config(c);
        e.set_blink(Some("h")).unwrap();
        assert_eq!(e.blink_frames()[0].1[7], 255, "shutter open");
        e.tick(0.3);
        assert_eq!(e.blink_frames()[0].1[7], 0, "shutter closed");
    }
}
