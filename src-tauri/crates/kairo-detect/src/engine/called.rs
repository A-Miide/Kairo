//! Two verses called in one breath: send the first, hold the rest (`detection-spec/02-citations.md`).
//!
//! "Jonah chapter two verse eight, and also Second Corinthians two verse fourteen. I want to talk
//! briefly on…" (live, 22 Nov 2026). Both went up at once, the second over the first before either
//! was read, and when 2 Corinthians 2:14 was read a minute later it was dropped as a repeat of what
//! had gone up. Now the first goes up and the others wait, shown in the Live Queue as called
//! (`Effect::Called`), so the operator sees they weren't missed. A waiting verse goes up the usual
//! ways: its words read, the operator sending it, or the preacher calling it again on its own.

use kairo_bible::VerseId;

use super::{Effect, Engine};

/// A citation this soon after the verse up was itself cited, with none of it read yet, was called
/// with it.
const CALLED_TOGETHER_MS: u64 = 8_000;
/// The same numbers with a namesake book this soon after are the citation heard again: a sentence's final can come
/// half a minute after its live words put the verse up (Mac engine, dev build 24 Nov 2026).
const REHEARD_MS: u64 = 30_000;
/// …and in one breath: at most this many words of the preacher's own between the two citations.
const CALLED_TOGETHER_MAX_WORDS: usize = 3;
/// "None of it read": less than this share of the first verse's own words said since it was cited.
const FIRST_READ_SHARE: f32 = 0.25;
/// A verse called and never read stops waiting after this long, and at most this many wait.
const WAITS_MS: u64 = 15 * 60_000;
const MAX_WAITING: usize = 6;

impl Engine {
    /// Was `v`, cited in `text`, called together with the verse up? Not when it is in the same chapter
    /// (a range, or the reading moving on), and not when the preacher takes the first back ("sorry").
    pub(crate) fn called_with_another(&self, v: VerseId, text: &str, now: u64) -> bool {
        let Some((first, at, words_from)) = self.screen.last_citation else { return false };
        if first == v || now.saturating_sub(at) > CALLED_TOGETHER_MS || self.screen.up_verse() != Some(first) {
            return false;
        }
        let (a, b) = (self.r(first), self.r(v));
        let since = self.t.words.text(words_from..self.t.words.end());
        let list_since = self.t.words.text(self.called_words.max(words_from)..self.t.words.end());
        if (a.book, a.chapter) == (b.book, b.chapter) || takes_back(text) || takes_back(&since) {
            return false;
        }
        // Talk between the two is the preacher moving on, not a list: "John five verse nineteen … under
        // power controlled by the evil one, but John three verse thirty one" left John 3:31 waiting for
        // good, its loose reading ("he that is above is above") never enough (dev build, 24 Nov 2026).
        // …counted from the last verse called in the list, if any: "…verse fifteen and sorry um Luke chapter two and
        // verse ten and first Peter one and verse eight again" has three references, none with talk between them.
        if self.own_words(&list_since) > CALLED_TOGETHER_MAX_WORDS {
            return false;
        }
        self.share_said(first, &since) < FIRST_READ_SHARE
    }

    /// The words since the verse up was cited name a chapter or a book: a verse number said with the chapter
    /// in this breath is a citation; a bare "verse twenty eight" in the chapter being read is not called with it.
    pub(crate) fn names_chapter_since_citation(&self) -> bool {
        let Some((_, _, from)) = self.screen.last_citation else { return false };
        self.t.words.text(from..self.t.words.end()).split_whitespace().any(|w| {
            let w = w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
            w == "chapter" || self.k.books.alias(&w).is_some()
        })
    }

    /// A verse just sent, heard again with its namesake book: "John five verse nineteen" re-heard as
    /// John 5:19 after 1 John 5:19, called by the same words, went up. Not a second citation.
    pub(crate) fn rehears_namesake(&self, v: VerseId, now: u64) -> bool {
        let b = self.r(v);
        let bare = |n: &'static str| n.trim_start_matches(|c: char| c.is_ascii_digit() || c == ' ');
        self.screen.recent_detections.iter().any(|(&sent, &at)| {
            let a = self.r(sent);
            now.saturating_sub(at) <= REHEARD_MS && a.book != b.book && (a.chapter, a.verse) == (b.chapter, b.verse) && bare(a.book.name()) == bare(b.book.name())
        })
    }

    /// Words in `text` that aren't a citation's own: numbers, "verse", "chapter", book names, "also".
    fn own_words(&self, text: &str) -> usize {
        const CITING: &[&str] = &[
            "verse", "verses", "chapter", "chapters", "also", "then", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
            "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
            "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety", "hundred", "first", "second", "third",
        ];
        super::evidence::meaningful_words(text)
            .iter()
            .filter(|w| !w.chars().all(|c| c.is_ascii_digit()) && !CITING.contains(&w.as_str()) && self.k.books.alias(w).is_none())
            .count()
    }

    /// `v` waits for its reading; the app shows it as called. Once per verse while it waits.
    pub(crate) fn wait_called(&mut self, v: VerseId, now: u64) {
        self.called_waiting.retain(|(_, at)| now.saturating_sub(*at) < WAITS_MS);
        if self.called_waiting.iter().any(|(w, _)| *w == v) {
            return;
        }
        if self.called_waiting.len() >= MAX_WAITING {
            self.called_waiting.remove(0);
        }
        self.called_waiting.push((v, now));
        self.called_words = self.t.words.end();
        self.note(|e| format!("{} called with {}: waits for its reading", e.label(v), self_label_up(e)));
        self.effect(Effect::Called { verse: v });
    }

    /// Up at last (or sent by the operator): no longer waiting.
    pub(crate) fn called_shown(&mut self, v: VerseId) {
        self.called_waiting.retain(|(w, _)| *w != v);
    }
}

/// "Romans 8:28, sorry, verse 31": a correction word that takes back the number just said. Not "and sorry" before the
/// next reference of a list ("…nine and verse fifteen and sorry um Luke chapter two and verse ten and first Peter one
/// and verse eight", live 18 Dec 2026): there the preacher stumbles on, nothing is replaced.
fn takes_back(text: &str) -> bool {
    use super::triggers::CORRECTION_WORD;
    const LIST_WORDS: &[&str] = &["and", "also", "then", "plus", "but"];
    const FILLERS: &[&str] = &["um", "uh", "er", "erm", "ah"];
    CORRECTION_WORD.find_iter(text).any(|m| {
        let before = text[..m.start()].split_whitespace().rev().map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase());
        !before.filter(|w| !FILLERS.contains(&w.as_str())).next().is_some_and(|w| LIST_WORDS.contains(&w.as_str()))
    })
}

fn self_label_up(e: &Engine) -> String {
    e.screen.up_verse().map_or_else(|| "the verse up".into(), |u| e.label(u))
}
