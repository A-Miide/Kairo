//! One camera following one person. See `mod.rs` for where this comes from. Times are in seconds on any clock that
//! only goes forward.

use std::collections::VecDeque;

use serde::Serialize;

use super::framing::{classify, Size};
use super::identity::{self, Candidate, Choice, Model};
use super::motion::{body_turn, camera_speed, ease_rate, edge_urgency, lead_target, sent_degrees, sent_speed, walk_confirm, walk_weight, Sent};
use super::person::{Look, Person};

/// How far the picture, and the finding of people in it, run behind the stage.
const LATENCY: f64 = 0.45;
/// How strongly the camera is pulled to the framing mark.
const CORRECTION: f64 = 1.2;
/// Frames a second that count as walking.
const WALKING: f64 = 0.12;
/// How wrong the size must look before zooming (a log ratio: about a third), and for how long.
const ZOOM_WRONG: f64 = 0.3;
const ZOOM_WAIT: f64 = 1.5;
/// How lively the camera is.
const SPEED: f64 = 1.0;
/// Looks kept of the person followed.
const LOOKS: usize = 6;
/// With no frame for this long the camera stops, so it never drifts on an old one.
const STALE: f64 = 0.6;
/// How long someone may take to be found before the operator is told that nobody is.
const FINDING: f64 = 4.0;
const LONG_AGO: f64 = -6.3e10;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Starting,
    Following,
    /// Out of sight for a moment: the shot is held.
    Searching,
    Lost,
}

/// How to begin.
#[derive(Clone, Debug, Default)]
pub struct Start {
    /// Follow whoever is here in the picture, or nearest it; without one, nearest the middle.
    pub pick: Option<(f64, f64)>,
    /// Frame them like this; without one, as the shot is now.
    pub size: Option<Size>,
    /// Follow whoever looks like this, wherever they stand.
    pub looks: Vec<Look>,
    /// The camera says where it points while it moves. Others are worked out from the speeds sent.
    pub measured: bool,
}

/// What to send to the camera: only what changed.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Orders {
    /// Pan and tilt, in hundredths of a degree a second; right and up are positive.
    pub drive: Option<(i32, i32)>,
    /// -1 (wide) to 1 (tight).
    pub zoom: Option<f64>,
}

/// Walking one way or the other: how sure it is (-1 to 1), and the steady speed, held through a moment's dip.
#[derive(Clone, Copy, Debug, Default)]
struct Walk {
    sure: f64,
    speed: f64,
}

impl Walk {
    /// The speed to give the camera. An on-off switch here sent it fast, then slow, then fast again.
    fn step(&mut self, v: f64, min: f64, toward: i32, dt: f64) -> f64 {
        let d = if v > min { 1 } else if v < -min { -1 } else { 0 };
        self.sure = walk_weight(self.sure, d, dt, walk_confirm(d, toward));
        if self.sure == 0.0 {
            self.speed = 0.0;
            return 0.0;
        }
        if d != 0 && (d > 0) == (self.sure > 0.0) {
            self.speed += (v - self.speed) * 0.15;
        }
        if (self.speed > 0.0) != (self.sure > 0.0) {
            return 0.0;
        }
        let a = self.sure.abs();
        self.speed * a * a * (3.0 - 2.0 * a)
    }
}

/// Holding the shot size, calmly.
#[derive(Clone, Copy, Debug)]
struct Zoom {
    going: bool,
    /// The last one's direction and when it ended.
    dir: i32,
    ended: f64,
    /// Since when the size has looked wrong.
    wrong_since: Option<f64>,
}

pub struct Session {
    start: Start,
    pub phase: Phase,
    pub size: Size,
    hold_scale: Option<f64>,
    /// For the first moments the size to hold follows the size they are at.
    learn_scale_until: f64,
    target: Option<Person>,
    // Smoothed.
    eye: (f64, f64),
    scale: Option<f64>,
    lead: f64,
    started: f64,
    last_seen: f64,
    last_frame: f64,
    manual_zoom_at: Option<f64>,
    panning: bool,
    tilting: bool,
    zoom: Zoom,
    sent: (f64, f64),
    sent_zoom: f64,
    sent_log: VecDeque<Sent>,
    // The camera, measured: its angle of view, and how fast it really turns against how fast it was asked.
    fov: f64,
    gain: (f64, f64),
    polls: VecDeque<Sent>,
    reading: bool,
    zoom_read_at: Option<f64>,
    // The person's motion: in the picture, and for real.
    last_eye: Option<((f64, f64), f64)>,
    in_picture: (f64, f64),
    real: (f64, f64),
    walk: (Walk, Walk),
    /// Their shoulder span square to the camera, and which way their body has been turned since when.
    square_span: Option<f64>,
    turn: (i32, f64),
    /// Looks of them: the first `anchors` are kept for good, the rest are the most recent.
    looks: Vec<Look>,
    anchors: usize,
    looked_at: f64,
    model: Model,
    alone_since: Option<f64>,
    /// Since when only their outline shows.
    hidden_since: Option<f64>,
}

fn dist(a: (f64, f64), b: (f64, f64)) -> f64 {
    (a.0 - b.0).hypot(a.1 - b.1)
}

fn keep(log: &mut VecDeque<Sent>, entry: Sent, most: usize) {
    log.push_back(entry);
    while log.len() > most {
        log.pop_front();
    }
}

impl Session {
    pub fn new(start: Start, now: f64) -> Session {
        let looks: Vec<Look> = start.looks.iter().take(4).cloned().collect();
        Session {
            phase: Phase::Starting,
            size: start.size.unwrap_or(Size::Waist),
            hold_scale: None,
            learn_scale_until: LONG_AGO,
            target: None,
            eye: (0.0, 0.0),
            scale: None,
            lead: 0.0,
            started: now,
            last_seen: now,
            last_frame: now,
            manual_zoom_at: None,
            panning: false,
            tilting: false,
            zoom: Zoom { going: false, dir: 0, ended: LONG_AGO, wrong_since: None },
            sent: (0.0, 0.0),
            sent_zoom: 0.0,
            sent_log: VecDeque::new(),
            fov: 40.0,
            gain: (1.0, 1.0),
            polls: VecDeque::new(),
            reading: false,
            zoom_read_at: Some(now),
            last_eye: None,
            in_picture: (0.0, 0.0),
            real: (0.0, 0.0),
            walk: Default::default(),
            square_span: None,
            turn: (0, now),
            anchors: if looks.is_empty() { 1 } else { looks.len() },
            looks,
            looked_at: LONG_AGO,
            model: Model::default(),
            alone_since: None,
            hidden_since: None,
            start,
        }
    }

    /// Where they are in the picture, once found.
    pub fn target(&self) -> Option<&Person> {
        self.target.as_ref()
    }

    /// Nobody was found in the time that takes.
    pub fn nobody(&self, now: f64) -> bool {
        self.target.is_none() && now - self.started > FINDING
    }

    /// Looks of the person followed, for finding them again.
    pub fn looks(&self) -> &[Look] {
        &self.looks
    }

    /// The camera is turning or zooming because of this.
    pub fn moving(&self) -> bool {
        self.sent != (0.0, 0.0) || self.sent_zoom != 0.0
    }

    /// Another shot size: reframes at once.
    pub fn set_size(&mut self, size: Size) {
        self.start.size = Some(size);
        self.size = size;
        self.hold_scale = Some(size.rule().scale);
        self.manual_zoom_at = None;
        self.zoom.wrong_since = Some(LONG_AGO);
        self.zoom.ended = LONG_AGO;
        self.zoom.dir = 0;
    }

    /// The operator zoomed: let go of the old size, and hold theirs once they have settled on one.
    pub fn zoomed_by_hand(&mut self, now: f64) {
        self.manual_zoom_at = Some(now);
        self.zoom.going = false;
        self.sent_zoom = 0.0;
        self.zoom_read_at = None;
    }

    /// The camera may have missed what it was last told, or been stopped meanwhile: it is told again.
    pub fn forget_sent(&mut self) {
        self.sent = (0.0, 0.0);
        self.sent_zoom = 0.0;
    }

    /// The people in a new frame.
    pub fn update(&mut self, now: f64, people: &[Person]) -> Orders {
        self.last_frame = now;
        let Some(last) = self.target.clone() else {
            self.first_sight(now, people);
            return Orders::default();
        };
        // The same person: by where they were and by what they look like.
        let gone = now - self.last_seen;
        let reach = (0.2 + last.core.w.max(last.core.h) * 0.6 + gone * 0.15).min(0.5);
        let looks = identity::against(people.iter().map(|p| p.look.as_ref()), &self.looks);
        let candidates: Vec<Candidate> = people.iter().zip(looks).map(|(p, appearance)| Candidate { position: dist(p.core.center(), last.core.center()), appearance }).collect();
        let Choice::Take { index, sure } = identity::choose(&candidates, reach, gone, self.model) else {
            self.phase = if gone > 5.0 { Phase::Lost } else { Phase::Searching };
            return if gone > STALE { self.hold(now) } else { Orders::default() };
        };
        let mut next = people[index].clone();
        // Arms up or across the body can hide the landmarks for a moment, leaving an outline whose middle shifts with
        // the arms: for that moment the head stays where it was last really seen.
        if next.outline && (!last.outline || self.hidden_since.is_some()) {
            if now - *self.hidden_since.get_or_insert(now) < 0.8 {
                (next.eye, next.core, next.outline) = (last.eye, last.core, last.outline);
            }
        } else {
            self.hidden_since = None;
        }
        self.learn(&next, &candidates, index, sure, reach, gone, now);
        self.last_seen = now;
        self.phase = Phase::Following;
        self.eye.0 += (next.eye.0 - self.eye.0) * 0.5;
        self.eye.1 += (next.eye.1 - self.eye.1) * 0.4;
        if let Some(n) = next.scale {
            self.scale = Some(self.scale.map_or(n, |s| s + (n - s) * 0.08));
        }
        let orders = self.steer(&next, now);
        self.target = Some(next);
        orders
    }

    fn first_sight(&mut self, now: f64, people: &[Person]) {
        let pick = if self.start.looks.is_empty() {
            let p = self.start.pick.unwrap_or((0.5, 0.5));
            let nearest = || people.iter().min_by(|a, b| dist(a.core.center(), p).total_cmp(&dist(b.core.center(), p)));
            people.iter().find(|x| x.body.contains(p)).or_else(nearest)
        } else {
            identity::find(&identity::against(people.iter().map(|p| p.look.as_ref()), &self.looks)).map(|i| &people[i])
        };
        let Some(pick) = pick else { return };
        self.eye = pick.eye;
        self.scale = pick.scale;
        // As asked; otherwise the shot that was set up, at its exact size, with no zoom at the start.
        self.size = self.start.size.or(pick.size()).unwrap_or(Size::Waist);
        self.hold_scale = if self.start.size.is_some() { Some(self.size.rule().scale) } else { pick.scale };
        self.learn_scale_until = now + 1.5;
        self.last_seen = now;
        self.phase = Phase::Following;
        if let (true, Some(look)) = (self.looks.is_empty(), &pick.look) {
            self.looks.push(look.clone());
            self.looked_at = now;
        }
        self.target = Some(pick.clone());
    }

    /// Learns what they look like, only from frames where it is certain who they are: their look said so, or nobody else
    /// has been near for a second. Two people crossing never teaches it the wrong one.
    #[allow(clippy::too_many_arguments)]
    fn learn(&mut self, next: &Person, candidates: &[Candidate], index: usize, sure: bool, reach: f64, gone: f64, now: f64) {
        let near = |c: &Candidate| c.position < reach * 1.5;
        if candidates.iter().filter(|c| near(c)).count() != 1 {
            self.alone_since = None;
        } else if self.alone_since.is_none() {
            self.alone_since = Some(now);
        }
        let settled = gone < 0.7 && self.alone_since.is_some_and(|t| now - t > 1.0);
        let Some(look) = next.look.as_ref().filter(|_| sure || settled) else { return };
        let toward = |old: Option<f64>, d: f64| Some(old.map_or(d, |o| o + (d - o) * 0.2));
        if let Some(d) = candidates[index].appearance {
            self.model.own = toward(self.model.own, d);
        }
        if sure {
            for (_, c) in candidates.iter().enumerate().filter(|(j, c)| *j != index && near(c)) {
                if let Some(d) = c.appearance {
                    self.model.others = toward(self.model.others, d);
                }
            }
        }
        if now - self.looked_at <= 0.7 {
            return;
        }
        self.looked_at = now;
        if self.looks.len() >= LOOKS && self.looks.len() > self.anchors {
            self.looks.remove(self.anchors);
        }
        if self.looks.len() < LOOKS {
            self.looks.push(look.clone());
        }
    }

    /// Pan, tilt and zoom toward the framing for this size.
    fn steer(&mut self, person: &Person, now: f64) -> Orders {
        // Once a zoom by hand has settled, hold the size it left.
        if self.manual_zoom_at.is_some_and(|m| now - m > 0.8) {
            self.manual_zoom_at = None;
            self.zoom_read_at = Some(now);
            if let Some(s) = self.scale {
                self.hold_scale = Some(s);
                self.size = classify(Some(s), person.ankles, person.hips).unwrap_or(self.size);
            }
        }
        if let (None, true, Some(s)) = (self.start.size, now < self.learn_scale_until, self.scale) {
            self.hold_scale = Some(s);
        }
        let rule = self.size.rule();
        let fov = (self.fov, self.fov * 9.0 / 16.0);
        let dt = self.last_eye.map_or(0.07, |(_, at)| now - at).clamp(0.03, 0.3);
        self.measure(person, fov, now);

        // The body turned, not only the head (looking to one side of the room leaves the shoulders square).
        if let Some(span) = person.shoulder_span {
            self.square_span = Some(span.max(self.square_span.unwrap_or(span) * 0.995));
        }
        let turned = body_turn(person.facing, person.shoulder_span, self.square_span);
        if turned != self.turn.0 {
            self.turn = (turned, now);
        }
        let body = if now - self.turn.1 > 0.3 { self.turn.0 } else { 0 };
        let walk_x = self.walk.0.step(self.real.0, WALKING, body, dt);
        let walk_y = self.walk.1.step(self.real.1, WALKING * 1.25, 0, dt);
        let (walking_x, walking_y) = (self.walk.0.sure.abs() > 0.3, self.walk.1.sure.abs() > 0.3);

        // Never from which way the camera is panning: that fed on itself.
        let ahead = if self.walk.0.sure.abs() > 0.5 { walk_x } else { 0.0 };
        self.lead += (lead_target(ahead, body, rule.lead_room) - self.lead) * 0.06;
        let ex = self.eye.0 - (0.5 + self.lead); // right of the mark: pan right
        let ey = rule.eye_line - self.eye.1; // above the line: tilt up
        let urgency = edge_urgency(&person.core, self.eye.0, ex > 0.0);

        // Move while they are off the mark or walking; settle once they stand still on it.
        if ex.abs() > rule.dead_x || walking_x || urgency > 0.0 {
            self.panning = true;
        } else if ex.abs() < rule.dead_x * 0.5 {
            self.panning = false;
        }
        if ey.abs() > rule.dead_y || walking_y {
            self.tilting = true;
        } else if ey.abs() < rule.dead_y * 0.5 {
            self.tilting = false;
        }

        // Their own speed, plus a gentle pull toward the mark, stronger near the edge; every change eased.
        let rate = |e: f64, walk: f64, on: bool, before: f64| {
            let pull = ((CORRECTION * SPEED).min(1.6) * (1.0 + 1.5 * urgency)).min(2.5);
            ease_rate(before, if on { walk + pull * e } else { 0.0 }, dt, urgency > 0.3, SPEED)
        };
        let rx = rate(ex, walk_x, self.panning, self.sent.0 / 100.0 * self.gain.0 / fov.0);
        let ry = rate(ey, walk_y, self.tilting, self.sent.1 / 100.0 * self.gain.1 / fov.1);
        // Back into the camera's units, allowing for how it really turns.
        let units = |r: f64, fov: f64, gain: f64, on: bool| camera_speed(r * fov * 100.0 / gain.max(0.05), on);
        let drive = (units(rx, fov.0, self.gain.0, self.panning), units(ry, fov.1, self.gain.1, self.tilting));
        let zoom = self.hold_size(person, now);
        self.send(drive, zoom, now)
    }

    /// How fast they are really moving: their motion in the picture plus the camera's own when that picture was taken.
    fn measure(&mut self, person: &Person, fov: (f64, f64), now: f64) {
        if let Some((p, at)) = self.last_eye {
            let dt = now - at;
            if dt > 0.02 && dt < 0.6 {
                self.in_picture.0 += ((person.eye.0 - p.0) / dt - self.in_picture.0) * 0.35;
                self.in_picture.1 += ((person.eye.1 - p.1) / dt - self.in_picture.1) * 0.35;
            } else {
                self.in_picture = (0.0, 0.0);
            }
        }
        self.last_eye = Some((person.eye, now));
        let taken = now - LATENCY + 0.05;
        let mut camera = (0.0, 0.0);
        if self.start.measured {
            // Over the last three readings, so the camera's own starts and stops don't look like the person moving.
            let before = self.polls.iter().filter(|p| p.0 <= taken).count();
            if before >= 2 {
                let (a, b) = (self.polls[before.saturating_sub(3)], self.polls[before - 1]);
                let dt = b.0 - a.0;
                if dt > 0.05 && dt < 1.0 {
                    camera = ((b.1 - a.1) / dt / fov.0, (b.2 - a.2) / dt / fov.1);
                }
            }
        } else {
            // From the speeds sent: a camera is moving about 0.1 s after it was told to.
            let v = sent_speed(self.sent_log.make_contiguous(), taken - 0.4, taken - 0.1);
            camera = (v.0 / 100.0 * self.gain.0 / fov.0, v.1 / 100.0 * self.gain.1 / fov.1);
        }
        self.real.0 += ((self.in_picture.0 + camera.0) - self.real.0) * 0.2;
        self.real.1 += ((camera.1 - self.in_picture.1) - self.real.1) * 0.2;
    }

    /// The zoom that keeps their size as they come nearer or move away: only once it has been clearly wrong for a while,
    /// slowly, with a rest after each and no quick reversing, so bending or nodding never sets it hunting.
    fn hold_size(&mut self, person: &Person, now: f64) -> f64 {
        let z = &mut self.zoom;
        let (Some(hold), Some(scale), Some(_), None) = (self.hold_scale, self.scale, person.scale, self.manual_zoom_at) else {
            if std::mem::take(&mut z.going) {
                z.ended = now;
            }
            return 0.0;
        };
        let r = (hold / scale).ln(); // positive: they look too small, zoom in
        let dir = if r > 0.0 { 1 } else { -1 };
        if z.going {
            if r.abs() < 0.08 || dir != z.dir {
                (z.going, z.ended, z.wrong_since) = (false, now, None);
            }
        } else if r.abs() > ZOOM_WRONG {
            let since = *z.wrong_since.get_or_insert(now);
            let reversing = dir != z.dir && now - z.ended < 5.0;
            if now - since > ZOOM_WAIT && now - z.ended > 2.0 && !reversing {
                (z.going, z.dir) = (true, dir);
            }
        } else {
            z.wrong_since = None;
        }
        if !z.going {
            return 0.0;
        }
        let v = (r.abs() * 0.3).clamp(0.04, 0.45);
        ((if r > 0.0 { v } else { -v }) * 50.0).round() / 50.0
    }

    fn hold(&mut self, now: f64) -> Orders {
        (self.panning, self.tilting, self.zoom.going) = (false, false, false);
        self.send((0.0, 0.0), 0.0, now)
    }

    fn send(&mut self, drive: (f64, f64), zoom: f64, now: f64) -> Orders {
        let mut out = Orders::default();
        if drive != self.sent {
            self.sent = drive;
            keep(&mut self.sent_log, (now, drive.0, drive.1), 40);
            out.drive = Some((drive.0 as i32, drive.1 as i32));
        }
        if zoom != self.sent_zoom {
            // Read where the zoom ended up once the camera has stopped.
            if zoom == 0.0 {
                self.zoom_read_at = Some(now + 0.4);
            }
            self.sent_zoom = zoom;
            out.zoom = Some(zoom);
        }
        out
    }

    /// To be called four times a second. Stops a camera whose picture no longer comes in.
    pub fn tick(&mut self, now: f64) -> Orders {
        if now - self.last_frame > STALE && self.moving() {
            self.phase = Phase::Searching;
            return self.hold(now);
        }
        Orders::default()
    }

    /// Whether to ask the camera where it points now; `read` takes the answer. One that isn't measured is asked only for
    /// its zoom, at the start and after a zoom, never while it moves.
    pub fn wants_reading(&mut self, now: f64) -> bool {
        let due = self.start.measured || (self.sent_zoom == 0.0 && self.zoom_read_at.is_some_and(|at| at <= now));
        let ask = due && !self.reading;
        self.reading |= ask;
        ask
    }

    /// The camera's answer in degrees: pan, tilt and angle of view. None when it didn't say.
    pub fn read(&mut self, now: f64, answer: Option<(f64, f64, f64)>) {
        self.reading = false;
        let seen = answer.filter(|a| a.2 > 0.5);
        if let Some((_, _, fov)) = seen {
            self.fov = fov;
        }
        if !self.start.measured {
            self.zoom_read_at = if seen.is_some() { None } else { Some(now + 1.0) };
            return;
        }
        let Some((pan, tilt, _)) = answer else { return };
        if let Some((at, last_pan, last_tilt)) = self.polls.back().copied().filter(|p| now - p.0 > 0.1) {
            // Degrees it was asked to turn over that time (it reacts about 0.15 s late) against how far it really did.
            let want = sent_degrees(self.sent_log.make_contiguous(), at - 0.15, now - 0.15);
            let learn = |gain: &mut f64, moved: f64, want: f64| {
                if want.abs() > 0.3 && moved * want > 0.0 {
                    *gain += ((moved.abs() / want.abs()).clamp(0.05, 1.5) - *gain) * 0.35;
                }
            };
            learn(&mut self.gain.0, pan - last_pan, want.0);
            learn(&mut self.gain.1, tilt - last_tilt, want.1);
        }
        keep(&mut self.polls, (now, pan, tilt), 16);
    }

    /// Every number that decides what is sent, for comparing with the original.
    #[doc(hidden)]
    pub fn numbers(&self) -> Vec<Option<f64>> {
        let eye = |v: f64| self.target.as_ref().map(|_| v);
        let plain = [self.lead, self.walk.0.sure, self.walk.0.speed, self.gain.0, self.fov, self.real.0].map(Some);
        let mut all = vec![Some(self.sent.0), Some(self.sent.1), Some(self.sent_zoom), self.hold_scale, eye(self.eye.0), eye(self.eye.1), self.scale];
        all.extend(plain);
        all.extend([self.model.own, self.model.others, Some(self.looks.len() as f64)]);
        all
    }
}
