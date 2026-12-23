//! A translation the preacher asks for out loud ("Isaiah seven seven, NLT or Message") is for
//! that passage: reading on stays in it, a verse from another passage goes up in the church's
//! translation, and coming back to the passage brings the asked-for one back ("go from verse twenty
//! one, give me the NLT", a word on Matthew 5:45, then the reading of Ezekiel 12 in the NLT: live,
//! 2026-10-27). The operator changing the translation themselves ends it, and so does a new
//! passage cited once the asked-for one has been left a while.
//!
//! A passage heard being read in another translation (kairo-detect read_in.rs) is kept the same way,
//! unless the preacher asked for one there or the operator chose one: hearing it is only the best guess.

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Away from the passage this long, the asked-for translation is over.
const AWAY_ENDS: Duration = Duration::from_secs(5 * 60);

/// A book and chapter.
pub(crate) type Passage = (String, u64);

struct Spoken {
    /// What the church had before the preacher asked.
    previous: String,
    /// What the preacher asked for.
    asked: String,
    /// Asked for by name, not only heard being read.
    by_name: bool,
    /// The passage it belongs to: the verse on screen when asked, else the next one sent.
    passage: Option<Passage>,
    /// Since when a verse from another passage has been up (in the church's translation).
    away: Option<Instant>,
}

static SPOKEN: Mutex<Option<Spoken>> = Mutex::new(None);
/// The passage up when the operator chose the translation: what is heard being read there doesn't change it.
static CHOSEN: Mutex<Option<Passage>> = Mutex::new(None);
static ON_RESTORE: OnceLock<Box<dyn Fn(String) + Send + Sync>> = OnceLock::new();

/// What to do when the translation must change for the verse going up (set once, at start).
pub(crate) fn on_restore(f: impl Fn(String) + Send + Sync + 'static) {
    let _ = ON_RESTORE.set(Box::new(f));
}

/// The preacher asked for `asked`; `previous` is what was set before.
pub(crate) fn begin(previous: String, asked: &str, passage: Option<Passage>) {
    start(previous, asked, passage, true);
}

/// The Bible every Kairo has beside the KJV. Preachers seldom read from it: words that fit it best are
/// mostly the NIV, ESV or NASB, which a church may not have (22 Dec 2026: all 14 such readings, five preachers).
const STAND_IN: &str = "BSB";

/// `passage` is heard being read in `read`. False when it stays as it is: the operator chose its
/// translation, the preacher asked for one, or the one it fits is only the nearest Kairo has.
pub(crate) fn begin_read(previous: String, read: &str, passage: Passage) -> bool {
    if read == STAND_IN && church().is_none_or(|c| c != STAND_IN) {
        return false;
    }
    let asked_here = crate::util::lock(&SPOKEN).as_ref().is_some_and(|s| s.by_name && s.passage.as_ref().is_none_or(|p| *p == passage));
    if asked_here || crate::util::lock(&CHOSEN).as_ref() == Some(&passage) {
        return false;
    }
    start(previous, read, Some(passage), false);
    true
}

fn start(previous: String, asked: &str, passage: Option<Passage>, by_name: bool) {
    let mut s = crate::util::lock(&SPOKEN);
    // Asked again in the same breath ("NIV … no, NLT"): the church's own translation is still the one to go back to.
    let previous = s.take().map_or(previous, |old| old.previous);
    *s = Some(Spoken { previous, asked: asked.to_string(), by_name, passage, away: None });
}

/// The church's own translation, while a passage has another.
pub(crate) fn church() -> Option<String> {
    crate::util::lock(&SPOKEN).as_ref().map(|s| s.previous.clone())
}

/// The operator chose a translation, with `up` on screen: nothing to go back to.
pub(crate) fn clear(up: Option<Passage>) {
    *crate::util::lock(&SPOKEN) = None;
    *crate::util::lock(&CHOSEN) = up;
}

/// The translation a verse about to go up should be shown in, when it isn't the current one (what
/// `on_send` will switch to), without changing anything: detection puts the verse in it before
/// sending, and the switch itself happens once it's on screen (hub.rs), so the repaint lands on the
/// new verse and nothing on screen flickers through the other translation (review).
pub(crate) fn translation_for(book: &str, chapter: u64) -> Option<String> {
    let s = crate::util::lock(&SPOKEN);
    let spoken = s.as_ref()?;
    match &spoken.passage {
        None => None,
        Some((b, c)) if b == book && *c == chapter => spoken.away.map(|_| spoken.asked.clone()),
        Some(_) => match spoken.away {
            Some(since) if since.elapsed() >= AWAY_ENDS => None,
            Some(_) => None,
            None => Some(spoken.previous.clone()),
        },
    }
}

/// A verse went on screen. Returns the translation it goes up in when that changes: the
/// church's for another passage, the asked-for one back in its passage.
pub(crate) fn on_send(book: &str, chapter: u64) -> Option<String> {
    crate::util::lock(&CHOSEN).take_if(|(b, c)| b != book || *c != chapter);
    let mut s = crate::util::lock(&SPOKEN);
    let spoken = s.as_mut()?;
    let change = match &spoken.passage {
        None => {
            spoken.passage = Some((book.to_string(), chapter));
            None
        }
        Some((b, c)) if b == book && *c == chapter => spoken.away.take().map(|_| spoken.asked.clone()),
        Some(_) => match spoken.away {
            Some(since) if since.elapsed() >= AWAY_ENDS => {
                // Left a while: a new passage, and the church's translation stays.
                *s = None;
                None
            }
            Some(_) => None,
            None => {
                spoken.away = Some(Instant::now());
                Some(spoken.previous.clone())
            }
        },
    };
    drop(s);
    if let (Some(code), Some(f)) = (change.as_ref(), ON_RESTORE.get()) {
        f(code.clone());
    }
    change
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lasts_for_the_passage() {
        begin("KJV".into(), "NLT", Some(("Isaiah".into(), 7)));
        assert_eq!(on_send("Isaiah", 7), None, "reading on stays in it");
        assert_eq!(on_send("John", 3), Some("KJV".into()), "another passage goes up in the church's");
        assert_eq!(on_send("Romans", 8), None, "still away");
        assert_eq!(translation_for("Isaiah", 7), Some("NLT".into()), "told before it's sent");
        assert_eq!(on_send("Isaiah", 7), Some("NLT".into()), "back in the passage, back in what was asked for");
        assert_eq!(on_send("Isaiah", 7), None);

        begin("KJV".into(), "NIV", None);
        assert_eq!(on_send("John", 3), None, "the verse cited with the request");
        assert_eq!(on_send("John", 3), None);
        assert_eq!(on_send("Psalms", 23), Some("KJV".into()));

        clear(None);
        begin("ESV".into(), "NIV", Some(("Isaiah".into(), 7)));
        begin("NIV".into(), "NLT", Some(("Isaiah".into(), 7)));
        assert_eq!(on_send("Mark", 1), Some("ESV".into()), "asked twice: back to the church's own");

        begin("KJV".into(), "NLT", Some(("Isaiah".into(), 7)));
        clear(None);
        assert_eq!(on_send("John", 3), None, "the operator changed it");

        // Heard being read: kept for the passage like one asked for…
        let john = || ("John".to_string(), 3);
        assert!(begin_read("KJV".into(), "NLT", john()));
        assert_eq!(on_send("Mark", 1), Some("KJV".into()));
        assert_eq!(on_send("John", 3), Some("NLT".into()));
        assert!(!begin_read("NLT".into(), "BSB", john()), "nearest, not read");
        // …never over one asked for by name…
        begin("NLT".into(), "NIV", Some(john()));
        assert!(!begin_read("NIV".into(), "NLT", john()), "asked for by name");
        // …nor over the operator's, until another passage is up.
        clear(Some(john()));
        assert!(!begin_read("ESV".into(), "NLT", john()), "the operator chose it");
        assert_eq!(on_send("John", 3), None);
        assert!(!begin_read("ESV".into(), "NLT", john()), "still the operator's");
        assert_eq!(on_send("Mark", 1), None);
        assert!(begin_read("ESV".into(), "NLT", ("Mark".into(), 1)));
        clear(None);
    }
}
