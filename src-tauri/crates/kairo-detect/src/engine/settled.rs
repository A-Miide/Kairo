//! What was said before the screen changed can't undo the change. A verse just replaced came straight
//! back four times in one service (church PC, 27 Dec 2026): a "verse three" heard before the operator
//! went on to verse four, the last words of a verse the operator had stepped off, a meaning search
//! asked before the next verse went up, and one word of a verse already read.

use kairo_bible::VerseId;

use super::core::{Candidate, Engine};
use super::types::Method;
use crate::reference::{Active, Verses};

/// A verse replaced this recently comes back only on what was said since.
const REPLACED_RECENTLY_MS: u64 = 60_000;
/// The rest of a reading the operator stepped off is still being heard this long.
const STEPPED_OFF_MS: u64 = 15_000;
/// This much of a verse said since the change is that verse being read.
const READ_SINCE_SHARE: f32 = 0.5;
/// A verse number's words before the change, when the number itself came after it ("verse" | "three").
const CALL_WORDS: u64 = 3;

impl Engine {
    /// The operator put `v` up over another verse.
    pub(crate) fn stepped_to(&mut self, v: VerseId, now: u64) {
        if let Some(left) = self.screen.up_verse().filter(|u| *u != v) {
            self.screen.stepped_off = Some((left, now));
        }
    }

    /// `c` would put a verse back up that was replaced a moment ago, on words from before it was replaced.
    pub(crate) fn undoes_the_screen(&self, c: &Candidate, now: u64) -> bool {
        let top = c.verses[0];
        if c.pressed || c.returning || c.corrected_from.is_some() {
            return false;
        }
        // "The next verse" is called as it's said, never found again in older words.
        if c.method != Method::Continuation && self.stepped_off_unsaid(top, now) {
            return true;
        }
        let Some((up, at)) = self.screen.up else { return false };
        let replaced = top != up && self.screen.recent_detections.get(&top).is_some_and(|t| *t <= at && now.saturating_sub(*t) < REPLACED_RECENTLY_MS);
        let (r, u) = (self.r(top), self.r(up));
        if !replaced || (r.book, r.chapter) != (u.book, u.chapter) {
            return false;
        }
        match c.method {
            Method::DirectPartial => !self.called_since(top, at),
            // A match of the words themselves is weighed against the verse up (decide.rs, step 9).
            Method::Paraphrase | Method::Semantic | Method::Fingerprint => r.verse < u.verse && !self.read_since(top, at),
            _ => false,
        }
    }

    /// `v` is the verse the operator just stepped off, and nothing said since calls for it: not its number, nor
    /// its words, unless it follows the verse stepped to and the reading has come to it.
    pub(crate) fn stepped_off_unsaid(&self, v: VerseId, now: u64) -> bool {
        let Some((_, at)) = self.screen.stepped_off.filter(|(left, at)| *left == v && now.saturating_sub(*at) < STEPPED_OFF_MS) else { return false };
        let Some(up) = self.screen.up_verse().filter(|u| *u != v) else { return false };
        let (r, u) = (self.r(v), self.r(up));
        let before = (r.book, r.chapter) == (u.book, u.chapter) && r.verse < u.verse;
        let read_to = !before && (self.read_since(v, at) || self.read_since(up, at));
        !read_to && !self.called_since(v, at)
    }

    fn read_since(&self, v: VerseId, at: u64) -> bool {
        self.share_said(v, &self.t.words.since(at + 1)) >= READ_SINCE_SHARE
    }

    /// The number of `v` was said after `at`.
    fn called_since(&self, v: VerseId, at: u64) -> bool {
        let r = self.r(v);
        let calls = |text: &str| {
            let active = Active { book: Some(r.book), chapter: Some(r.chapter as u32) };
            self.k.partials(self.cfg.lang).resolve(text, active, true).is_some_and(|p| {
                let first = match p.citation.verses {
                    Verses::One(n) => Some(n),
                    Verses::Span(from, _) => Some(from),
                    _ => None,
                };
                p.citation.chapter == r.chapter as u32 && first == Some(r.verse as u32)
            })
        };
        let w = &self.t.words;
        let from = w.heard_since(at + 1);
        let before = from.saturating_sub(CALL_WORDS);
        calls(&w.text(from..w.end())) || (from < w.end() && calls(&w.text(before..w.end())) && !calls(&w.text(before..from)))
    }
}
