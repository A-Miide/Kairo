//! The sums behind a follow shot. See `mod.rs` for where they come from. Speeds are in frames a second unless said.

use super::person::Rect;

/// A speed sent to a camera and when: hundredths of a degree a second, right and up positive.
pub type Sent = (f64, f64, f64);

/// Where the lead room puts the mark, off the middle: the full lead ahead of someone walking, a little toward where
/// someone standing faces.
pub fn lead_target(walk: f64, facing: i32, lead_room: f64) -> f64 {
    if walk != 0.0 {
        return if walk > 0.0 { -lead_room } else { lead_room };
    }
    f64::from(-facing) * lead_room * 0.35
}

/// Which way the whole body is turned: the head's way, when the shoulders show under 70% of their squared-up width.
pub fn body_turn(facing: i32, span: Option<f64>, square: Option<f64>) -> i32 {
    match (span, square) {
        (Some(span), Some(square)) if square > 0.0 && span < square * 0.7 => facing,
        _ => 0,
    }
}

/// How sure it is that someone is walking, -1 to 1 (the sign is the direction), after one frame: clear movement one way
/// builds it up in `rise` seconds; anything else lets it fade over 0.6 seconds first.
pub fn walk_weight(w: f64, moving: i32, dt: f64, rise: f64) -> f64 {
    const FALL: f64 = 0.6;
    let dir = if w > 0.0 { 1 } else if w < 0.0 { -1 } else { 0 };
    if moving != 0 && (dir == 0 || dir == moving) {
        return (w + f64::from(moving) * dt / rise).clamp(-1.0, 1.0);
    }
    let faded = w - f64::from(dir) * dt / FALL;
    if dir > 0 { faded.max(0.0) } else { faded.min(0.0) }
}

/// Seconds of steady movement before it counts as a walk: sooner the way they are turned.
pub fn walk_confirm(direction: i32, body_turn: i32) -> f64 {
    if direction != 0 && direction == body_turn { 0.25 } else { 0.5 }
}

/// The next camera speed on the way from `from` to `want`, eased. `speed`: how lively the camera may be (1 is normal).
pub fn ease_rate(from: f64, want: f64, dt: f64, urgent: bool, speed: f64) -> f64 {
    let slowing = want.abs() < from.abs() || want * from < 0.0;
    let limit = (if slowing || urgent { 3.0 } else { 1.5 }) * speed.max(1.0) * dt;
    // Slows a little more readily than it speeds up, so it doesn't coast past someone stopping.
    let step = limit.min(((want - from).abs() * if slowing { 0.5 } else { 0.35 }).max(0.005));
    from + (want - from).min(step).max(-step)
}

/// A speed in the camera's units, where 20 is its slowest. Settled, anything under 15 is no move; correcting, a small
/// speed is still the slowest one, or a tight shot would never be put right.
pub fn camera_speed(raw: f64, correcting: bool) -> f64 {
    if raw.abs() < if correcting { 1.0 } else { 15.0 } {
        return 0.0;
    }
    (raw.abs().clamp(20.0, 10000.0) / 10.0).round() * 10.0 * if raw < 0.0 { -1.0 } else { 1.0 }
}

/// How close someone is to the side of the frame they are heading for: 0 comfortable, 1 touching. By head and torso,
/// or by the head on a tight shot.
pub fn edge_urgency(core: &Rect, eye_x: f64, right: bool) -> f64 {
    let gap = if core.w < 0.5 {
        if right { 1.0 - core.right() } else { core.x }
    } else {
        (if right { 1.0 - eye_x } else { eye_x }) - 0.1
    };
    ((0.2 - gap) / 0.2).clamp(0.0, 1.0)
}

/// How far the camera was asked to turn between two times (hundredths of a degree): each speed held until the next.
fn asked(log: &[Sent], from: f64, to: f64) -> (f64, f64) {
    let (mut pan, mut tilt) = (0.0, 0.0);
    for (i, (at, p, t)) in log.iter().enumerate() {
        let start = from.max(*at);
        let end = log.get(i + 1).map_or(to, |n| to.min(n.0));
        if end > start {
            pan += p * (end - start);
            tilt += t * (end - start);
        }
    }
    (pan, tilt)
}

/// The average speed asked for between two times.
pub fn sent_speed(log: &[Sent], from: f64, to: f64) -> (f64, f64) {
    let span = to - from;
    if span <= 0.0 {
        return (0.0, 0.0);
    }
    let (pan, tilt) = asked(log, from, to);
    (pan / span, tilt / span)
}

/// Degrees asked for between two times.
pub(crate) fn sent_degrees(log: &[Sent], from: f64, to: f64) -> (f64, f64) {
    let (pan, tilt) = asked(log, from, to);
    (pan / 100.0, tilt / 100.0)
}
