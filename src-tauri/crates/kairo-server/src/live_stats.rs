//! How listening is running on this computer, for the card shown over the status pill (listening_stats.js): how long each pass of
//! the speech engine takes, how long matching by meaning takes, and the memory in use. Kept in memory only, since the last Start.

use crate::Shared;
use axum::{routing::get, Json, Router};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Meaning answers kept: enough for an average that still follows a computer slowing down.
const ANSWERS_KEPT: usize = 20;
/// How far back a late answer still counts.
const LATE_FOR: Duration = Duration::from_secs(5 * 60);

#[derive(Default)]
struct Stats {
    started: Option<Instant>,
    engine: String,
    helper: Option<u32>,
    /// Seconds a pass of speech took: on average, and at most in the last minute.
    speech: Option<(f64, f64)>,
    meaning_ms: VecDeque<u64>,
    late: VecDeque<Instant>,
}

static STATS: Mutex<Option<Stats>> = Mutex::new(None);

fn with<T>(f: impl FnOnce(&mut Stats) -> T) -> T {
    f(crate::util::lock(&STATS).get_or_insert_with(Stats::default))
}

pub fn router() -> Router<Shared> {
    Router::new().route("/api/live-stats", get(|| async { Json(crate::util::blocking(read).await.unwrap_or_default()) }))
}

/// Listening began with this engine; a restart of the engine within a session keeps the time.
pub fn started(engine: &str, helper: u32) {
    with(|s| {
        s.started.get_or_insert_with(Instant::now);
        s.engine = engine.to_string();
        s.helper = Some(helper);
        s.speech = None;
    });
}
pub fn stopped() {
    with(|s| *s = Stats::default());
}
/// A line the speech engine writes each minute: "2274 passes, 0.17 s each, slowest 0.25 s in the last minute".
pub fn engine_note(note: &str) {
    if let Some(speech) = passes(note) {
        with(|s| s.speech = Some(speech));
    }
}
pub fn meaning_answered(took: Duration) {
    with(|s| {
        s.meaning_ms.push_back(took.as_millis() as u64);
        if s.meaning_ms.len() > ANSWERS_KEPT {
            s.meaning_ms.pop_front();
        }
    });
}
pub fn meaning_late() {
    with(|s| s.late.push_back(Instant::now()));
}

fn passes(note: &str) -> Option<(f64, f64)> {
    let (_, rest) = note.split_once(" passes, ")?;
    let (each, rest) = rest.split_once(" s each, slowest ")?;
    Some((each.parse().ok()?, rest.split_once(' ')?.0.parse().ok()?))
}

fn read() -> Value {
    let (helper, mut out) = with(|s| {
        while s.late.front().is_some_and(|t| t.elapsed() > LATE_FOR) {
            s.late.pop_front();
        }
        let n = s.meaning_ms.len() as u64;
        (
            s.helper,
            json!({
                "listeningSecs": s.started.map(|t| t.elapsed().as_secs()),
                "engine": s.engine,
                "speechSecs": s.speech.map(|p| p.0),
                "speechSlowestSecs": s.speech.map(|p| p.1),
                "meaningMs": (n > 0).then(|| s.meaning_ms.iter().sum::<u64>() / n.max(1)),
                "meaningSlowestMs": s.meaning_ms.iter().max(),
                "meaningLate": s.late.len(),
            }),
        )
    });
    // Looked up outside the lock: it runs a program.
    let own = crate::offline::memory_mb(std::process::id());
    let speech = helper.and_then(crate::offline::memory_mb);
    out["memoryMB"] = json!(own.map(|m| m + speech.unwrap_or(0)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_engines_own_line_gives_its_speed() {
        assert_eq!(passes("2274 passes, 0.17 s each, slowest 0.25 s in the last minute"), Some((0.17, 0.25)));
        assert_eq!(passes("slow pass: 2.7 s for 6.4 s of sound"), None);
    }
}
