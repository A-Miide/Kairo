//! What was said before the screen changed can't undo the change. A verse just replaced came straight
//! back four times in one service (church PC, 27 Dec 2026): a "verse three" heard before the operator
//! went on to verse four, the last words of a verse the operator had stepped off, a meaning search
//! asked before the next verse went up, and one word of a verse already read. The operator's own presses hold
//! the same way: what was heard before one never replaces what it put up, or fills the screen it cleared.

use kairo_bible::VerseId;

use super::core::{Candidate, Engine};
use super::evidence::evidence_words;
use super::event::Effect;
use super::types::{Hold, Method, Target};
use crate::reference::i18n::localize;
use crate::reference::numbers::consume_number;
use crate::reference::{Active, Citation, Verses};

/// A verse replaced this recently comes back only on what was said since.
const REPLACED_RECENTLY_MS: u64 = 60_000;
/// The rest of a reading the operator stepped off is still being heard this long.
const STEPPED_OFF_MS: u64 = 15_000;
/// This much of a verse said since the change is that verse being read.
const READ_SINCE_SHARE: f32 = 0.5;
/// This much of a cleared verse said since is that verse quoted again.
const SAID_AGAIN_SHARE: f32 = 0.6;
/// Words heard before the operator acted are still coming through the searches this long after.
const OPERATOR_HOLD_MS: u64 = 20_000;
/// A verse found by meaning needs this many words said since: the search reads back further than that.
const MEANT_SINCE_WORDS: u64 = 8;
/// A verse just replaced in its own chapter isn't gone back to on its words this soon: a reading that moved on a moment early
/// went 2:21, 2:20, 2:21 in four seconds (Ephesians, Baucham, 1 Jan 2027).
const JUST_LEFT_MS: u64 = 10_000;
/// Of two verses found in the same words, one this much surer keeps the screen.
const CLEARLY_SURER: f32 = 0.05;
/// A verse number's words before the change, when the number itself came after it ("verse" | "three").
const CALL_WORDS: u64 = 3;

impl Engine {
    /// The operator sent, stepped or cleared: nothing worked out from what was heard so far may change the screen after it.
    pub(crate) fn operator_acted(&mut self, now: u64) {
        self.screen.operator_at = Some(now);
        self.screen.taken_down = None;
        self.screen.last_sent = None;
        self.check = None;
        self.awaiting.clear();
        self.meaning.single = None;
        // "Next verse", heard as the operator pressed Next: the one step, not two.
        self.throttle.steps_heard_to = Some(now);
        self.throttle.next_verse_at = now;
    }

    /// The operator put `v` up by hand: the reading is followed from there. A passage called out stays, moved to `v` if it is one of its verses.
    pub(crate) fn follow_from(&mut self, v: VerseId, now: u64) {
        if self.range.all.contains(&v) {
            if self.range.current != Some(v) {
                self.jump_range_to(v, now);
            }
        } else if self.range.current.is_none() || self.range.soft {
            self.set_soft_range(v, now);
        }
    }

    /// The operator acted a moment ago and too little has been said since to move a passage on.
    pub(crate) fn nothing_since_the_operator(&self, now: u64) -> bool {
        let w = &self.t.words;
        self.screen.operator_at.is_some_and(|at| now.saturating_sub(at) < OPERATOR_HOLD_MS && w.end() - w.heard_since(at + 1) < CALL_WORDS)
    }

    /// What `c` rests on was said before the operator's last press: how it is held (`Ok`: dropped), if it is.
    pub(crate) fn before_the_operator(&self, c: &Candidate, now: u64) -> Option<Result<(), Hold>> {
        let at = self.screen.operator_at.filter(|at| !c.pressed && now.saturating_sub(*at) < OPERATOR_HOLD_MS)?;
        let top = c.verses[0];
        let w = &self.t.words;
        let from = w.heard_since(at + 1);
        let since = w.text(from..w.end());
        let said_since = if since.is_empty() {
            false
        } else if c.method == Method::NamedPassage {
            w.end() - from >= CALL_WORDS
        } else if c.method.names_its_verse() && c.method != Method::ChapterKeyword && !c.returning {
            let t = super::citations::tokens(&localize(&since, self.cfg.lang));
            let t: Vec<&str> = t.iter().map(String::as_str).collect();
            // A step is called in words, counted from where they were heard (steps.rs).
            c.reading_on || (0..t.len()).any(|i| matches!(t[i], "verse" | "verses" | "chapter") || consume_number(&t, i, None).is_some())
        } else if matches!(c.method, Method::Paraphrase | Method::Semantic) {
            w.end() - from >= MEANT_SINCE_WORDS
        } else {
            let own = evidence_words(&self.match_text(top));
            let heard = |text: &str| evidence_words(text).iter().filter(|x| own.contains(*x)).count();
            heard(&since) * 2 >= heard(&w.recent(now, OPERATOR_HOLD_MS)).max(1)
        };
        if said_since {
            return None;
        }
        // A whole citation or a quote is worth offering; a number or a word taken against the passage just left isn't.
        Some(if matches!(c.method, Method::Direct | Method::Verbatim | Method::Stream) { Err(Hold::SaidBeforeTheChange) } else { Ok(()) })
    }

    /// `v` was said again since the operator acted after it was up: it may come back without waiting out the repeat window.
    pub(crate) fn said_since_the_operator(&self, v: VerseId, method: Method, shown: u64) -> bool {
        self.screen.operator_at.is_some_and(|at| {
            at >= shown && self.screen.taken_down != Some(v) && if method.names_its_verse() { self.called_since(v, at) } else { self.share_said(v, &self.t.words.since(at + 1)) >= SAID_AGAIN_SHARE }
        })
    }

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
            Method::Direct | Method::ContextCitation | Method::DirectPartial => !self.called_since(top, at),
            // A match of the words themselves is weighed against the verse up (decide.rs, step 9).
            Method::Paraphrase | Method::Semantic | Method::Fingerprint => r.verse < u.verse && !self.read_since(top, at),
            Method::Verbatim | Method::Stream => r.verse < u.verse && now.saturating_sub(at) < JUST_LEFT_MS,
            _ => false,
        }
    }

    /// What was heard at this moment has already put another verse up, and is clearly surer of it: an unusual phrase (0.86)
    /// took the screen from a verse quoted word for word (0.99) in the same words (Shiloh 2025).
    pub(crate) fn surer_at_this_moment(&self, c: &Candidate, score: f32) -> bool {
        !c.method.names_its_verse()
            && self.out.effects.iter().rev().find_map(|e| match e {
                Effect::Show { verses, score, target: Target::Screen, .. } if verses.first() != c.verses.first() => Some(*score),
                _ => None,
            }).is_some_and(|sent| sent > score + CLEARLY_SURER)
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
    pub(crate) fn called_since(&self, v: VerseId, at: u64) -> bool {
        let r = self.r(v);
        let calls = |text: &str| {
            let active = Active { book: Some(r.book), chapter: Some(r.chapter as u32) };
            let is_v = |c: &Citation| {
                let first = match c.verses {
                    Verses::One(n) => Some(n),
                    Verses::Span(from, _) => Some(from),
                    _ => None,
                };
                c.book == r.book && c.chapter == r.chapter as u32 && first == Some(r.verse as u32)
            };
            self.k.partials(self.cfg.lang).resolve(text, active, true).is_some_and(|p| is_v(&p.citation)) || self.k.parser(self.cfg.lang).parse_all(text, active).iter().any(is_v)
        };
        let w = &self.t.words;
        let from = w.heard_since(at + 1);
        let before = from.saturating_sub(CALL_WORDS);
        calls(&w.text(from..w.end())) || (from < w.end() && calls(&w.text(before..w.end())) && !calls(&w.text(before..from)))
    }
}
