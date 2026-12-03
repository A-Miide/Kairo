//! A chase: an ordered list of looks, each held for a time, fading from one to the next. It is run by
//! `Player`, which has no clock of its own: the server gives it the time that passed and calls the look
//! it names. (A look's own effects, such as its Chase effect, step through the *lights* of one look;
//! this steps through *looks*.)

use serde::{Deserialize, Serialize};

pub const MAX_CHASES: usize = 20;
pub const MAX_STEPS: usize = 32;
pub const MAX_HOLD: f32 = 600.0;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Step {
    /// The look's id.
    pub scene: String,
    /// Seconds to stay on it once it has faded in.
    #[serde(default = "two")]
    pub hold: f32,
    /// Seconds to fade to it.
    #[serde(default = "two")]
    pub fade: f32,
}

fn two() -> f32 {
    2.0
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Chase {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub steps: Vec<Step>,
    /// Go back to the first look after the last, or stop there.
    #[serde(default, rename = "loop")]
    pub looped: bool,
}

impl Step {
    /// Seconds this step takes: the fade, then the hold.
    pub fn length(&self) -> f32 {
        self.fade + self.hold
    }
}

/// Where a chase is: which step, and how long it has been there.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Player {
    index: usize,
    elapsed: f32,
    running: bool,
}

impl Player {
    pub fn running(&self) -> bool {
        self.running
    }
    pub fn index(&self) -> usize {
        self.index
    }

    /// Starts from the first step. Returns the step to call now (`None` for a chase with no steps).
    pub fn start(&mut self, chase: &Chase) -> Option<usize> {
        *self = Player::default();
        if chase.steps.is_empty() { return None; }
        self.running = true;
        Some(0)
    }

    pub fn stop(&mut self) {
        self.running = false;
    }

    /// Moves to the next step now (a tap), starting the chase if it is stopped. Past the end it goes back to
    /// the first step when the chase loops, and stops when it doesn't. Returns the step to call.
    pub fn tap(&mut self, chase: &Chase) -> Option<usize> {
        if chase.steps.is_empty() { return None; }
        if !self.running { return self.start(chase); }
        self.advance(chase)
    }

    /// Time passes. Returns the step to call when the current one has run its length.
    pub fn tick(&mut self, dt: f32, chase: &Chase) -> Option<usize> {
        if !self.running || chase.steps.is_empty() { return None; }
        self.elapsed += dt.max(0.0);
        let here = chase.steps.get(self.index)?;
        if self.elapsed < here.length() { return None; }
        self.advance(chase)
    }

    fn advance(&mut self, chase: &Chase) -> Option<usize> {
        let next = self.index + 1;
        if next < chase.steps.len() {
            self.index = next;
        } else if chase.looped {
            self.index = 0;
        } else {
            self.running = false;
            return None;
        }
        self.elapsed = 0.0;
        Some(self.index)
    }
}

/// `Ok` when a chase can be kept: a name, 1 to 32 steps that name looks that exist, times in range.
pub fn validate(chase: &Chase, scene_exists: impl Fn(&str) -> bool) -> Result<(), String> {
    let id_ok = !chase.id.is_empty() && chase.id.len() <= 40 && chase.id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !id_ok { return Err("A chase has a missing or invalid id.".into()); }
    if chase.name.trim().is_empty() || chase.name.chars().count() > 40 { return Err("Every chase needs a name of up to 40 characters.".into()); }
    if chase.steps.len() > MAX_STEPS { return Err(format!("{}: at most {MAX_STEPS} steps.", chase.name)); }
    for s in &chase.steps {
        if !scene_exists(&s.scene) { return Err(format!("{}: a step uses a look that isn't there any more.", chase.name)); }
        if !s.hold.is_finite() || !(0.0..=MAX_HOLD).contains(&s.hold) { return Err(format!("{}: a hold must be 0 to {MAX_HOLD} seconds.", chase.name)); }
        if !s.fade.is_finite() || !(0.0..=crate::model::MAX_FADE).contains(&s.fade) { return Err(format!("{}: a fade must be 0 to {} seconds.", chase.name, crate::model::MAX_FADE)); }
        if s.length() <= 0.0 && chase.looped { return Err(format!("{}: a chase that loops needs some time in its steps.", chase.name)); }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chase(looped: bool) -> Chase {
        let step = |scene: &str, hold, fade| Step { scene: scene.into(), hold, fade };
        Chase { id: "c".into(), name: "Walk".into(), steps: vec![step("a", 1.0, 1.0), step("b", 2.0, 0.0), step("c", 1.0, 1.0)], looped }
    }

    #[test]
    fn it_starts_on_the_first_step_and_moves_on_when_a_step_has_run_its_length() {
        let (c, mut p) = (chase(false), Player::default());
        assert!(!p.running());
        assert_eq!(p.start(&c), Some(0));
        assert_eq!(p.tick(1.9, &c), None, "the fade and hold of step 1 take 2 s");
        assert_eq!(p.tick(0.2, &c), Some(1));
        assert_eq!(p.tick(1.9, &c), None);
        assert_eq!(p.tick(0.2, &c), Some(2));
        assert_eq!(p.index(), 2);
    }

    #[test]
    fn at_the_end_it_stops_or_loops() {
        let mut p = Player::default();
        let c = chase(false);
        p.start(&c);
        p.tap(&c);
        p.tap(&c);
        assert_eq!(p.tap(&c), None, "past the last step a chase that doesn't loop stops");
        assert!(!p.running());
        let c = chase(true);
        p.start(&c);
        p.tap(&c);
        p.tap(&c);
        assert_eq!(p.tap(&c), Some(0), "a loop goes back to the first look");
        assert!(p.running());
    }

    #[test]
    fn a_tap_starts_a_stopped_chase_and_stopping_halts_the_clock() {
        let (c, mut p) = (chase(false), Player::default());
        assert_eq!(p.tap(&c), Some(0));
        assert_eq!(p.tap(&c), Some(1));
        p.stop();
        assert_eq!(p.tick(100.0, &c), None, "a stopped chase stays on its look");
        assert_eq!(p.tap(&c), Some(0), "a tap starts it again from the first");
        let empty = Chase { steps: vec![], ..chase(true) };
        assert_eq!(p.start(&empty), None);
        assert_eq!(p.tap(&empty), None);
        assert_eq!(p.tick(1.0, &empty), None);
    }

    #[test]
    fn a_tap_restarts_the_step_clock() {
        let (c, mut p) = (chase(false), Player::default());
        p.start(&c);
        p.tick(1.5, &c);
        assert_eq!(p.tap(&c), Some(1));
        assert_eq!(p.tick(1.9, &c), None, "the new step gets its whole time");
        assert_eq!(p.tick(-5.0, &c), None, "time doesn't run backwards");
    }

    #[test]
    fn a_chase_is_checked_before_it_is_kept() {
        let exists = |s: &str| s == "a" || s == "b" || s == "c";
        let mut c = chase(true);
        assert_eq!(validate(&c, exists), Ok(()));
        c.steps[0].scene = "gone".into();
        assert!(validate(&c, exists).unwrap_err().contains("isn't there"));
        c = chase(false);
        c.steps[1].hold = -1.0;
        assert!(validate(&c, exists).is_err());
        c.steps[1].hold = f32::NAN;
        assert!(validate(&c, exists).is_err());
        c = chase(false);
        c.steps[0].fade = 61.0;
        assert!(validate(&c, exists).is_err());
        c = chase(true);
        c.steps = vec![Step { scene: "a".into(), hold: 0.0, fade: 0.0 }];
        assert!(validate(&c, exists).unwrap_err().contains("needs some time"), "a loop with no time would spin");
        c = chase(false);
        c.name = " ".into();
        assert!(validate(&c, exists).is_err());
        c = chase(false);
        c.steps = vec![c.steps[0].clone(); MAX_STEPS + 1];
        assert!(validate(&c, exists).is_err());
        c = chase(false);
        c.id = "bad id".into();
        assert!(validate(&c, exists).is_err());
    }

    #[test]
    fn the_saved_form_uses_loop_and_fills_in_times() {
        let c: Chase = serde_json::from_str(r#"{"id":"c","name":"N","loop":true,"steps":[{"scene":"a"}]}"#).unwrap();
        assert!(c.looped);
        assert_eq!((c.steps[0].hold, c.steps[0].fade), (2.0, 2.0));
        assert!(serde_json::to_string(&c).unwrap().contains("\"loop\":true"));
    }
}
