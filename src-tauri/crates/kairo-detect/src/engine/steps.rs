//! Steps called from the verse up: "go back three verses", "the next three verses", "let's go to the next chapter",
//! "go back to verse 2".

use std::sync::LazyLock;

use kairo_bible::{VerseId, VerseRef};

use super::core::{Candidate, Engine};
use super::triggers::{NEXT_VERSE_COOLDOWN_MS, NEXT_VERSE_MAX_GAP_MS};
use super::types::{Method, Target};
use crate::re::re;
use crate::reference::i18n::localize;
use crate::reference::numbers::{consume_number, is_ambiguous_number_word};

/// "Skip down two verses": the way and how many, closing what was said.
static STEP_VERSES: LazyLock<regex::Regex> = LazyLock::new(|| {
    re(r"\b(?:skip|go|move|jump|come|drop|step)\s+(down|forward|ahead|on|back|up)\s+(?:by\s+|another\s+)?([a-z0-9]+)\s+(?:more\s+)?verses?[\s.,!?]*$")
});
/// "Let us read the next three verses": called to be read, or said on their own; "the next three verses tell us" is talk.
static NEXT_VERSES: LazyLock<regex::Regex> = LazyLock::new(|| {
    re(r"(?:^[\s,]*(?:(?:and|so|now|okay|ok|then|the)[\s,]+)*|\b(?:read|take|see|show|give|have|go|look)\s+(?:(?:on|to|at|me|us|through|from|now)\s+)*(?:the\s+)?)(?:next|following)\s+([a-z0-9]+)\s+verses\b")
});
/// "Let's go to the next chapter", "next chapter, please": an instruction. "Move into the next chapter of your life",
/// "it's time to go to the next chapter" and "we went to the next chapter" are talk.
static CHAPTER_STEP: LazyLock<regex::Regex> = LazyLock::new(|| {
    re(r"(?:^[\s,]*|\b(?:let us|let's|lets|please|now|okay|ok|so|and|then|we|we'll)[\s,]+|[.!?,]\s*)(?:(?:go|turn|flip|move|jump|skip|come|continue)\s+(?:back\s+|on\s+|over\s+)?to\s+|(?:read|open|take|see|look at)\s+)?(?:the\s+)?(next|following|previous)\s+chapter\b[\s.,!?]*(?:please\b[\s.,!?]*)?")
});
/// "Go back to verse two": the verse is named and so is the going there.
static BACK_TO_VERSE: LazyLock<regex::Regex> = LazyLock::new(|| re(r"(?i)(?:\b(\w+)\s+)?\b(?:back|return)\s+(?:again\s+)?to\s+(?:the\s+)?verses?\s"));
static VERSE_WORD: LazyLock<regex::Regex> = LazyLock::new(|| re(r"(?i)\bverses?\b"));
/// Words after "next chapter" that make it part of a citation, or something else's chapter.
const NOT_THE_STEP: &[&str] = &["verse", "verses", "from", "and", "of", "in", "is", "says", "was", "to"];
/// "Go back ten verses" at most: further than that the verse is called by its number.
const STEP_VERSES_MAX: i64 = 10;
/// A word or two put in before a call moves it on to words heard this much later.
const RESTATED_MS: u64 = 1_500;

impl Engine {
    /// The other calls made from where the service is.
    pub(crate) fn step_called(&mut self, text: &str, is_final: bool, now: u64) -> bool {
        let lower = localize(text, self.cfg.lang).to_lowercase().replace('\u{2019}', "'");
        self.verses_away(&lower, is_final, now) || self.next_verses(&lower, is_final, now) || self.chapter_step(&lower, is_final, now)
    }

    /// The verse up, while a step from it still means something and none was just taken.
    fn stepping_from(&self, now: u64) -> Option<VerseId> {
        let (up, at) = self.screen.up?;
        let fresh = now.saturating_sub(at) <= NEXT_VERSE_MAX_GAP_MS && now.saturating_sub(self.throttle.next_verse_at) >= NEXT_VERSE_COOLDOWN_MS;
        fresh.then_some(up)
    }

    /// `count` as a number of verses to step ("three"); "second verse" is a place, not a count.
    fn verses_counted(count: &str) -> Option<i64> {
        (!is_ambiguous_number_word(count)).then(|| consume_number(&[count], 0, None)).flatten().map(|n| n.value).filter(|n| (1..=STEP_VERSES_MAX).contains(n))
    }

    /// The words of a call, from `from` in the end of what was said, were heard since the last call was taken or let go.
    /// Told by when they were heard: two calls with little said between ("next verse", read silently, "next verse") are two.
    pub(crate) fn new_call(&mut self, said: &str, from: usize, is_final: bool, now: u64) -> bool {
        let w = &self.t.words;
        // A long stretch settles a piece at a time, its newest words still live after the piece.
        let end = if is_final { w.live_from() } else { w.end() };
        let at = end.saturating_sub(said[from..].split_whitespace().count() as u64);
        let heard = w.word(at).map_or(now, |x| x.at);
        let again = self.throttle.steps_heard_to.is_some_and(|to| heard <= to + RESTATED_MS);
        if !again {
            self.throttle.steps_heard_to = Some(now);
        }
        !again
    }

    /// "Skip down two verses", "go back three verses": that many from the verse up.
    fn verses_away(&mut self, lower: &str, is_final: bool, now: u64) -> bool {
        let Some(said) = STEP_VERSES.captures(lower) else { return false };
        let Some(n) = Self::verses_counted(&said[2]) else { return false };
        let Some(up) = self.stepping_from(now) else { return false };
        let back = matches!(&said[1], "back" | "up");
        let Some(v) = self.verse_in_chapter(up, i64::from(self.r(up).verse) + if back { -n } else { n }) else { return false };
        if !self.new_call(lower, said.get(1).map_or(0, |m| m.start()), is_final, now) {
            return false;
        }
        self.throttle.next_verse_at = now;
        if !self.jump_range_to(v, now) {
            self.clear_range(now);
        }
        self.decide(Candidate::new(vec![v], Method::Continuation, 1.0, Target::Screen), now);
        true
    }

    /// "Let us read the next three verses": a range from the verse after the one up, read a verse at a time.
    fn next_verses(&mut self, lower: &str, is_final: bool, now: u64) -> bool {
        let Some(said) = NEXT_VERSES.captures(lower) else { return false };
        let Some(n) = Self::verses_counted(&said[1]) else { return false };
        let Some(up) = self.stepping_from(now) else { return false };
        let from = i64::from(self.r(up).verse);
        let verses: Vec<VerseId> = (from + 1..=from + n).filter_map(|v| self.verse_in_chapter(up, v)).collect();
        if verses.is_empty() || !self.new_call(lower, said.get(1).map_or(0, |m| m.start()), is_final, now) {
            return false;
        }
        self.throttle.next_verse_at = now;
        self.set_range(verses.clone(), now);
        self.decide(Candidate::new(verses, Method::Direct, 1.0, Target::Screen), now);
        true
    }

    /// "Let's go to the next chapter": its first verse. While the words are still coming it waits to hear that no
    /// verse follows ("…the next chapter, verse five" is that verse).
    fn chapter_step(&mut self, lower: &str, is_final: bool, now: u64) -> bool {
        let Some(said) = CHAPTER_STEP.captures_iter(lower).last() else { return false };
        let all = said.get(0).map_or(0..0, |m| m.range());
        match lower[all.end..].split_whitespace().next() {
            Some(next) if NOT_THE_STEP.contains(&next) || consume_number(&[next], 0, None).is_some() => return false,
            None if !is_final => return false,
            _ => {}
        }
        let Some(up) = self.stepping_from(now) else { return false };
        let r = self.r(up);
        let chapter = if &said[1] == "previous" { r.chapter.checked_sub(1) } else { r.chapter.checked_add(1) };
        let Some(v) = chapter.and_then(|c| self.k.id(VerseRef::new(r.book, c, 1))) else { return false };
        if !self.new_call(lower, said.get(1).map_or(0, |m| m.start()), is_final, now) {
            return false;
        }
        self.throttle.next_verse_at = now;
        self.throttle.chapter_step_at = Some(now);
        self.chapter_pending = None;
        let to = self.r(v);
        self.note_cited(to.book, Some(to.chapter), Some(1), true, now);
        self.reading.update(to.book, Some(u32::from(to.chapter)), now);
        self.set_soft_range(v, now);
        self.decide(Candidate::new(vec![v], Method::Continuation, 1.0, Target::Screen), now);
        true
    }
}

/// The last verse called is one gone back to, said as an instruction: not "we went back to verse two".
pub(crate) fn back_to_verse(text: &str) -> bool {
    let Some(said) = BACK_TO_VERSE.captures_iter(text).last() else { return false };
    let told = said.get(1).is_some_and(|w| matches!(w.as_str().to_lowercase().as_str(), "went" | "came" | "gone" | "goes" | "comes" | "got"));
    !told && !VERSE_WORD.is_match(&text[said.get(0).map_or(0, |all| all.end())..])
}
