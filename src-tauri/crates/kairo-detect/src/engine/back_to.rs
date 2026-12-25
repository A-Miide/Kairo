//! "Go back to Romans 10": a chapter cited earlier in the service, returned to. The preacher means
//! the verse called there, not wherever the reading of it ended (owner, 2026-11-04): Romans 10:10
//! cited, read on to 10:13, a detour elsewhere, then "let's go back to Romans 10" is 10:10 again; a
//! range called (10:9–13) comes back at its first verse. A chapter not cited before in the service,
//! or a chapter named without a return cue, is handled as any chapter named alone; a verse named or
//! read after the return takes over as usual.
//!
//! "Back to our text", "back to our first scripture" and "let us go back to John" name no chapter: the passages
//! called this service say which is meant. When they leave it open, the likeliest is offered, not sent.

use std::sync::LazyLock;

use kairo_bible::{Book, VerseId};

use super::citations::interim_looks_incomplete;
use super::core::{Candidate, Engine};
use super::types::{Hold, Method, Target};
use crate::re::{re, re_kept};

/// What comes just before the book when the preacher returns to it: "go back to", "let's go back in",
/// "let's return to the book of", "come back again to First". "Back in" alone is a pointer to the past,
/// not a return ("as Paul said back in Romans ten, faith cometh by hearing" put 10:10 back up; detector
/// audit, 19 Nov 2026), so it counts only after a verb of going there.
static RETURN_CUE: LazyLock<regex::Regex> = LazyLock::new(|| {
    re(r"(?i)(\b(back|return|returning)\s+(again\s+)?(to|into|unto)?|\b(go|going|goes|turn|turning|come|coming|head|flip|get)\s+back\s+(again\s+)?in)\s*(the\s+book\s+of\s+)?((first|second|third|1st|2nd|3rd|[123]|one|two|three|i{1,3})\s+)?$")
});

/// A return to the sermon's text, or to the first scripture called: "go back to our text", "back to the opening scripture".
static TO_THE_TEXT: LazyLock<regex::Regex> = LazyLock::new(|| {
    re(r"(?i)\b(?:back|return|returning)\s+(?:again\s+)?(?:to|into)\s+(?:our|the|my|that|this)\s+(?:(first|opening|main|key|anchor|foundation|foundational|original|golden)\s+)?(?:bible\s+)?(?:text|scripture|passage|reading)\b(?:\s+(?:now|again|please|this morning|today|tonight|this evening))*[\s.,!?]*$")
});
/// "Let us go back to John", said to the room, with nothing after the name: "going back to John, he was in prison" is talk.
static TO_A_BOOK: LazyLock<regex::Regex> = LazyLock::new(|| {
    re(r"(?i)\b(?:(?:let us|let's|lets|please|now|so|and)\s+)*(?:go|turn|come|flip|return)\s+(?:back\s+)?(?:again\s+)?to\s+(?:the\s+(?:book|gospel)\s+of\s+)?((?:(?:first|second|third|1st|2nd|3rd|[123])\s+)?[a-z]+)(?:\s+(?:now|again|please))*[\s.,!?]*$")
});
/// A return told as a story: "we went back to the text".
static TOLD: LazyLock<regex::Regex> = LazyLock::new(|| re(r"(?i)\b(?:went|came|gone|goes|comes|got)\s*$"));
/// The word that makes it a return, not a first call.
static RETURN_WORD: LazyLock<regex::Regex> = LazyLock::new(|| re(r"(?i)\b(?:back|return)\b"));
/// The same return said again this soon is the one already acted on.
const RETURN_AGAIN_MS: u64 = 15_000;
/// A passage called again this long after its last call is a second call of it, not the first one re-heard.
const CALLED_AGAIN_MS: u64 = 30_000;

/// A chapter called this service.
struct CalledChapter {
    chapter: (Book, u16),
    /// Its verse last called.
    verse: VerseId,
    at: u64,
    times: u32,
}

#[derive(Default)]
pub(crate) struct BackTo {
    /// Every chapter called this service, in the order first called.
    order: Vec<CalledChapter>,
    /// When a return with no chapter named was last acted on.
    returned_at: Option<u64>,
    /// Each chapter's verse last called this service (a range: its first verse).
    called: std::collections::HashMap<(Book, u16), VerseId>,
    /// The return already acted on: its chapter and where in the word buffer it was said, so the
    /// interims and final that repeat it don't send it again.
    done: Option<(Book, u16, u64)>,
    /// How far the words were looked at for a return with no chapter named.
    looked_to: u64,
}

/// The newest words a return with no chapter named is looked for in: "let us go back to the Gospel of First Timothy now please".
const RETURN_WORDS: u64 = 16;

impl Engine {
    /// A verse was called by reference (or its chapter's verse chosen for a citation).
    pub(crate) fn note_called(&mut self, v: VerseId) {
        let r = self.r(v);
        self.back_to.called.insert((r.book, r.chapter), v);
        let now = self.last_now;
        match self.back_to.order.iter_mut().find(|c| c.chapter == (r.book, r.chapter)) {
            Some(c) => {
                c.times += u32::from(now.saturating_sub(c.at) >= CALLED_AGAIN_MS);
                (c.verse, c.at) = (v, now);
            }
            None => self.back_to.order.push(CalledChapter { chapter: (r.book, r.chapter), verse: v, at: now, times: 1 }),
        }
    }

    /// A return that names no chapter ("back to our text", "let us go back to John"): the passage meant goes back up,
    /// or is offered when several fit. Asked once the sentence is over: "back to the scripture" may be growing into "…in Isaiah
    /// fifty three", and "go back to John" into "John chapter four".
    pub(crate) fn back_to_text(&mut self, now: u64) {
        let end = self.t.words.end();
        if end <= std::mem::replace(&mut self.back_to.looked_to, end) {
            return;
        }
        // The buffer, not the last piece: a long sentence settles in pieces, and one can end inside the call.
        let text = self.t.words.text(end.saturating_sub(RETURN_WORDS)..end).replace('\u{2019}', "'");
        let up = self.screen.up_verse().map(|v| (self.r(v).book, self.r(v).chapter));
        let elsewhere = |c: &&CalledChapter| Some(c.chapter) != up;
        let order = &self.back_to.order;
        let (verse, sure) = if let Some(said) = TO_THE_TEXT.captures(&text).filter(|m| !TOLD.is_match(&text[..m.get(0).map_or(0, |all| all.start())])) {
            let first = said.get(1).is_some_and(|w| matches!(w.as_str().to_lowercase().as_str(), "first" | "opening"));
            if first {
                // The first scripture called, unless it is the one up.
                match order.first().filter(elsewhere) {
                    Some(c) => (c.verse, true),
                    None => return,
                }
            } else {
                // The sermon's text: the passage called most; the only other one called; else the earliest is offered.
                let others: Vec<&CalledChapter> = order.iter().filter(elsewhere).collect();
                let most = others.iter().map(|c| c.times).max().unwrap_or(0);
                let mut top = others.iter().filter(|c| c.times == most);
                match (top.next(), top.next()) {
                    (Some(c), None) => (c.verse, true),
                    (Some(c), Some(_)) => (c.verse, false),
                    _ => return,
                }
            }
        } else if let Some(said) = TO_A_BOOK.captures(&text).filter(|m| RETURN_WORD.is_match(&m[0])) {
            let name = said[1].to_lowercase();
            let words: Vec<&str> = name.split_whitespace().collect();
            let Some((book, n)) = self.k.books.match_at(&words, 0) else { return };
            if n != words.len() || up.is_some_and(|(b, _)| b == book) {
                return;
            }
            match order.iter().filter(|c| c.chapter.0 == book).max_by_key(|c| c.at) {
                Some(c) => (c.verse, true),
                None => return,
            }
        } else {
            return;
        };
        if self.back_to.returned_at.is_some_and(|at| now.saturating_sub(at) < RETURN_AGAIN_MS) {
            return;
        }
        self.back_to.returned_at = Some(now);
        self.note(|e| format!("a return with no chapter said: {} called earlier{}", e.label(verse), if sure { "" } else { ", several fit" }));
        if !sure {
            self.decide(Candidate::new(vec![verse], Method::ContextCitation, 1.0, Target::Suggestions).held(Hold::AmbiguousCitation), now);
            return;
        }
        self.put_back(verse, now);
    }

    /// A passage called earlier goes back up, and is the one being read.
    fn put_back(&mut self, v: VerseId, now: u64) {
        let r = self.r(v);
        self.chapter_pending = None;
        self.screen.last_citation_at = now;
        self.reading.update(r.book, Some(u32::from(r.chapter)), now);
        self.set_soft_range(v, now);
        let mut back = Candidate::new(vec![v], Method::Direct, 1.0, Target::Screen);
        back.returning = true;
        self.decide(back, now);
    }

    /// `book` `chapter` named alone with a return cue before it, and called earlier this service: its
    /// verse goes back up. True when the citation is handled.
    pub(crate) fn back_to_chapter(&mut self, book: Book, chapter: u16, text: &str, is_final: bool, now: u64) -> bool {
        let Some(&v) = self.back_to.called.get(&(book, chapter)) else { return false };
        let Some(before) = text_before_book(text, book) else { return false };
        if !RETURN_CUE.is_match(before) {
            return false;
        }
        // "…back to Romans ten" may still be growing into "ten thirteen": the final or more words decide.
        if !is_final && interim_looks_incomplete(text, self.cfg.lang) {
            return true;
        }
        let from = self.said_at(book, text);
        if self.back_to.done == Some((book, chapter, from)) {
            return true;
        }
        self.back_to.done = Some((book, chapter, from));
        self.note(|e| format!("back to {} {chapter}: {} called there earlier", book.name(), e.label(v)));
        self.chapter_pending = None;
        self.chapter_resolved_for = Some((book, chapter));
        self.screen.last_citation_at = now;
        self.reading.update(book, Some(chapter as u32), now);
        self.set_soft_range(v, now);
        self.decide(Candidate::new(vec![v], Method::Direct, 1.0, Target::Screen), now);
        true
    }
}

/// The text before the last mention of `book`.
fn text_before_book(text: &str, book: Book) -> Option<&str> {
    named(text, book, "").last().map(|at| &text[..*at])
}

/// Where each mention of `book` starts, its number included ("First John").
pub(crate) fn mentions(text: &str, book: Book) -> Vec<usize> {
    named(text, book, r"(?:(?:first|second|third|1st|2nd|3rd|[123]|one|two|three)\s+)?")
}

fn named(text: &str, book: Book, number: &str) -> Vec<usize> {
    let last = book.name().to_lowercase().split(' ').next_back().unwrap_or("").to_string();
    let stem = last.strip_suffix('s').unwrap_or(&last);
    re_kept(&format!(r"(?i)\b{number}{}s?\b", regex::escape(stem))).find_iter(text).map(|m| m.start()).collect()
}
