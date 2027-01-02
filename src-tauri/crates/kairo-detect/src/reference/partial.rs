//! "verse 17", "verses 3 through 5", "chapter 4 verse 2", "the last verse",
//! "…fifteen." — resolved against the book and chapter being read.
//!
//! In order of specificity:
//! 1. "chapter N verse M" with no book: the book being read, chapter N.
//! 2. "the first/last verse" (not "…of <something>", which names its own
//!    passage): that verse of the chapter being read.
//! 3. "verse N" (with ranges and "N and N+1" lists): the chapter being read —
//!    unless another passage is being named just before it (another book, a
//!    word that sounds like a book, or another chapter number), or "verse N
//!    of …" names one that isn't "this/that/the same chapter".
//! 4. A number said on its own (only filler before it, nothing after): a
//!    verse call. Off for interim transcripts — a fleeting partial transcript
//!    is often just a number before the sentence arrives. Never a number word
//!    that is mostly an ordinary word ("for", "first"), never "one" inside a
//!    longer phrase ("until one repents"), never right after a book name
//!    (that makes it a chapter).
//!
//! Spoken clock times ("4:10") are removed first: nobody says a colon in a
//! citation, so in a transcript it's the engine formatting a time.

use std::sync::LazyLock;

use super::books::{levenshtein, Books};
use kairo_bible::Book;
use super::citation::{Citation, Shape, Verses};
use super::i18n::Lang;
use super::numbers::{consume_number, is_ambiguous_number_word, Num};
use super::parse::{verse_put_right, Active};
use super::positions::Position;
use crate::re::re;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Partial {
    pub citation: Citation,
    /// The chapter was spoken ("chapter 4 verse 2"), not taken from context.
    pub chapter_given: bool,
}

/// Words that can come before a bare verse number and still leave it a
/// verse call.
pub(crate) const BARE_NUMBER_FILLER: &[&str] =
    &["and", "so", "now", "okay", "ok", "um", "uh", "then", "also", "yes", "yeah", "right", "alright", "verse", "verses", "next",
      // "Psalm twenty two. We'll read twenty seven and twenty eight": once a chapter is called, the numbers after it are its verses
      "read", "reading", "we'll", "well", "let's", "lets", "let", "us", "we", "will", "go", "going"];

/// Words skipped when looking back from "verse N" for another passage. "from" is one letter from
/// "rom" (Romans): "go from verse twenty one" was read as another book and the verse dropped (live,
/// 2026-10-27).
const LOOKBACK_SKIP: &[&str] = &["and", "i", "mean", "sorry", "uh", "um", "so", "now", "the", "in", "from", "at", "start", "starting", "read", "reading", "go", "let", "lets", "us"];

/// Everyday words one letter away from a book name, which often come right
/// before "verse" ("like verse 3 says").
const NOT_BOOK_NAMES: &[&str] = &[
    "like", "lake", "luck", "lure", "duke", "truth", "join", "jobs", "facts", "arts", "park", "dark", "mask", "marks",
    "games", "palm", "june", "ester",
];

/// "The last verse I'll read you for now", "the first verse we want to look at": which of the readings it is, not
/// which verse of the chapter. (2 Corinthians 9:15 stayed up over two minutes for the first, Furtick.)
fn said_of_the_reading(after: &[&str]) -> bool {
    let after = if matches!(after.first(), Some(&"that" | &"which")) { &after[1..] } else { after };
    let who = after.first().map_or("", |w| w.split('\'').next().unwrap_or(""));
    matches!(who, "i" | "we" | "ill" | "im" | "id" | "were")
        && after.iter().skip(1).take(5).any(|w| matches!(*w, "read" | "reading" | "share" | "give" | "show" | "look" | "use" | "quote" | "leave"))
}

/// "Let's read the first three verses", "look at the opening two verses": said to go there.
fn called_to_read(before: &[&str]) -> bool {
    before.iter().rev().take(4).any(|w| matches!(*w, "read" | "look" | "turn" | "go" | "take" | "start" | "see" | "open"))
}

pub struct PartialResolver<'a> {
    pub books: &'a Books,
    pub shape: &'a Shape,
    pub lang: Lang,
}

fn get<'a>(w: &[&'a str], i: usize) -> &'a str {
    w.get(i).copied().unwrap_or("")
}

fn is_verse_word(w: &str) -> bool {
    matches!(w, "verse" | "verses" | "vers" | "ver")
}

fn n32(v: i64) -> u32 {
    v.clamp(0, u32::MAX as i64) as u32
}

impl PartialResolver<'_> {
    /// "verse N" against the passage in play, numbered as the KJV numbers it.
    pub fn resolve(&self, text: &str, active: Active, allow_bare_number: bool) -> Option<Partial> {
        self.resolve_as_said(text, active, allow_bare_number).map(|p| Partial { citation: p.citation.in_kjv_numbering(self.lang), ..p })
    }

    /// "chapter 12 verse 1": both said, the chapter one `book` has. The last one called, as with verses: "chapter three verse five
    /// and then chapter four verse two" in one breath never got past the first. Not the end of a range ("…to chapter four verse two").
    fn chapter_and_verse(&self, w: &[&str], book: kairo_bible::Book) -> Option<(u32, u32)> {
        let mut called = None;
        for i in 0..w.len() {
            if called.is_some() && matches!(w[i.saturating_sub(1)], "to" | "through" | "till" | "until") {
                continue;
            }
            if w[i] != "chapter" {
                continue;
            }
            let Some(ch) = consume_number(w, i + 1, None) else { continue };
            // A word or two may come between: "chapter 12 … in verse 1" ("Er geht im Kapitel 12 los, in
            // Vers 1", de-reger-roemer12), never a number or a book.
            let mut j = i + 1 + ch.consumed;
            let gap = |x: &str| consume_number(&[x], 0, None).is_none() && self.books.alias(x).is_none() && x != "chapter";
            for _ in 0..2 {
                if !is_verse_word(get(w, j)) && j < w.len() && gap(w[j]) {
                    j += 1;
                }
            }
            if !is_verse_word(get(w, j)) {
                continue;
            }
            let Some(v) = consume_number(w, j + 1, None) else { continue };
            if n32(ch.value) > self.shape.chapters(book) {
                continue;
            }
            called = Some((n32(ch.value), n32(v.value)));
        }
        called
    }

    /// The number at `at` of a verse called in the chapter in play, one put right in the same breath included.
    fn verse_number(&self, w: &[&str], at: usize, book: Book, chapter: Option<u32>) -> Option<Num> {
        let said = consume_number(w, at, None)?;
        let right = chapter.and_then(|c| verse_put_right(w, at, self.shape.verses(book, c)));
        Some(right.map_or(said, |r| Num { value: r.value, consumed: r.consumed + 1 }))
    }

    /// "The first verse", "the last two verses of that chapter": verses of `chapter` called by where they stand in it, and whether
    /// the chapter was said.
    fn called_by_position(&self, w: &[&str], book: Book, chapter: u32) -> Option<(u32, Verses, bool)> {
        for i in 0..w.len().saturating_sub(1) {
            let of_this_chapter = |k: usize| matches!(get(w, k + 1), "this" | "that" | "the" | "same") && (get(w, k + 2) == "chapter" || get(w, k + 3) == "chapter");
            let (at, taken) = match super::positions::position_at(w, i) {
                // "The last two verses" alone are as likely the two just read as the chapter's.
                Some((Position::LastOf(_), n)) if get(w, i + n) != "of" => continue,
                // A count of verses said in talk ("the story goes first seven verses which you saw read") isn't a call.
                Some((Position::First(_), n)) if get(w, i + n) != "of" && !called_to_read(&w[..i]) => continue,
                Some(said) => said,
                None if matches!(w[i], "first" | "opening") && w[i + 1] == "verse" => (Position::First(1), 2),
                None => continue,
            };
            let after = i + taken;
            if get(w, after) == "of" && !of_this_chapter(after) || said_of_the_reading(&w[after..]) {
                continue;
            }
            if let Some((a, b)) = self.shape.verses(book, chapter).and_then(|n| at.verses(n)) {
                // "…of that chapter" says which chapter.
                return Some((chapter, if a == b { Verses::One(a) } else { Verses::Span(a, b) }, get(w, after) == "of"));
            }
        }
        None
    }

    fn resolve_as_said(&self, text: &str, active: Active, allow_bare_number: bool) -> Option<Partial> {
        // "1:45", or "1.45" as the offline engine writes it: a time or a whole reference, never "verse 1" then "45"
        // ("Luke" | "1.45" put Luke 1:1 up over the 1:45 just sent).
        static CLOCK: LazyLock<regex::Regex> = LazyLock::new(|| re(r"(?-u:\b)[0-9]{1,2}[:.][0-9]{2}(?-u:\b)"));
        let book = active.book?;
        let text = CLOCK.replace_all(text, " ");
        let prepared = super::normalize::normalize(&text, self.books, self.lang);
        let w: Vec<&str> = prepared.split(' ').filter(|s| !s.is_empty()).collect();
        let found = |chapter: u32, verses: Verses, chapter_given: bool| Some(Partial { citation: Citation::new(book, chapter, verses), chapter_given });

        if let Some((chapter, verse)) = self.chapter_and_verse(&w, book) {
            return found(chapter, Verses::One(verse), true);
        }

        if let Some((chapter, verses, chapter_given)) = active.chapter.and_then(|c| self.called_by_position(&w, book, c)) {
            return found(chapter, verses, chapter_given);
        }

        // The last verse called counts: "go to verse twenty three … I believe from verse twenty three
        // or twenty one … let's go from verse twenty" is verse 20 (live 2026-10-28); "verse twenty four,
        // no, verse twenty two" is 22.
        let mut last = None;
        let mut i = 0;
        while i < w.len() {
            if !is_verse_word(w[i]) {
                i += 1;
                continue;
            }
            let Some(v) = self.verse_number(&w, i + 1, book, active.chapter) else {
                i += 1;
                continue;
            };
            let start = n32(v.value);
            // "…all the" | "way to verse eleven" is where a range ends, not a verse called.
            if w[..i].ends_with(&["way", "to"]) || start < 1 || start > self.shape.max_verse() {
                i += 1;
                continue;
            }
            // "…seventeen to verse nineteen": the passage's end, its first number said without "verse" (or in the words before these).
            let opens = (i >= 2 && matches!(w[i - 1], "to" | "through")).then(|| (i.saturating_sub(4)..i - 1).find_map(|k| consume_number(&w, k, None).filter(|n| k + n.consumed == i - 1))).flatten();
            if let (Some(n), Some(chapter), None) = (opens, active.chapter, last) {
                if (1..start).contains(&n32(n.value)) {
                    last = Some((chapter, Verses::Span(n32(n.value), start), false));
                    i += 1 + v.consumed;
                    continue;
                }
            }
            let mut chapter = active.chapter?;
            // "the next chapter verse one": the chapter after the one in play, said outright.
            let mut moved = false;
            if i >= 2 && w[i - 1] == "chapter" {
                match w[i - 2] {
                    "next" | "following" if self.shape.chapters(book) > chapter => (chapter, moved) = (chapter + 1, true),
                    "previous" | "last" if chapter > 1 => (chapter, moved) = (chapter - 1, true),
                    _ => {}
                }
            }
            if self.names_other_passage_before(&w, i, active) {
                return None;
            }
            let mut j = i + 1 + v.consumed;
            if get(&w, j) == "of" {
                let k = j + 1 + usize::from(matches!(get(&w, j + 1), "this" | "that" | "the" | "same")) + usize::from(get(&w, j + 2) == "same");
                if !(k > j + 1 && matches!(get(&w, k), "chapter" | "passage")) {
                    return None;
                }
            }
            // "Verse twenty five and read right through verse thirty four".
            let to = (j..j + 5).find(|k| !matches!(get(&w, *k), "and" | "read" | "reading" | "go" | "going" | "on" | "right" | "down" | "now" | "all" | "the" | "way")).unwrap_or(j);
            if matches!(get(&w, to), "to" | "through") {
                let mut a = to + 1;
                if matches!(get(&w, a), "verse" | "verses") {
                    a += 1;
                }
                let end = if get(&w, a) == "end" { self.shape.verses(book, chapter) } else { consume_number(&w, a, None).map(|e| n32(e.value)) };
                if let Some(end) = end.filter(|e| *e >= start) {
                    let used = if get(&w, a) == "end" { a + 1 } else { a + consume_number(&w, a, None).map_or(1, |e| e.consumed) };
                    last = Some((chapter, Verses::Span(start, end), moved));
                    i = used;
                    continue;
                }
            }
            let mut end = start;
            while get(&w, j) == "and" {
                let mut a = j + 1;
                if matches!(get(&w, a), "verse" | "verses") {
                    a += 1;
                }
                let Some(n) = consume_number(&w, a, None) else { break };
                if n32(n.value) != end + 1 || (n.consumed == 1 && is_ambiguous_number_word(get(&w, a))) {
                    break;
                }
                end = n32(n.value);
                j = a + n.consumed;
            }
            last = Some((chapter, if end > start { Verses::Span(start, end) } else { Verses::One(start) }, moved));
            i = j.max(i + 1);
        }
        if let Some((chapter, verses, moved)) = last {
            return found(chapter, verses, moved);
        }

        if allow_bare_number {
            // A chapter called, then numbers: they are its verses, unless the chapter has no verse that
            // high ("twenty seven and twenty eight" after Psalm 22; "forty" after it is not a verse).
            let chapter = active.chapter?;
            let fits = |v: u32| v >= 1 && v <= self.shape.verses(book, chapter).unwrap_or(0).min(self.shape.max_verse());
            for i in 0..w.len().min(5) {
                if i > 0 && !BARE_NUMBER_FILLER.contains(&w[i - 1]) {
                    break;
                }
                let Some(n) = consume_number(&w, i, None) else { continue };
                if i > 0 && (self.books.alias(w[i - 1]).is_some() || self.books.numbered_variants(w[i - 1]).is_some()) {
                    continue;
                }
                let ambiguous = |at: usize, c: usize| c == 1 && (is_ambiguous_number_word(w[at]) || w[at] == "one");
                let first = n32(n.value);
                let end = i + n.consumed;
                if end == w.len() {
                    if (n.consumed == 1 && (is_ambiguous_number_word(w[i]) || (w[i] == "one" && w.len() > 1))) || !fits(first) {
                        continue;
                    }
                    return found(chapter, Verses::One(first), false);
                }
                // "twenty seven and twenty eight", "five to eight": a pair that closes the sentence.
                let joiner = get(&w, end);
                if matches!(joiner, "and" | "to" | "through") && !ambiguous(i, n.consumed) {
                    let Some(m) = consume_number(&w, end + 1, None) else { continue };
                    if end + 1 + m.consumed != w.len() || ambiguous(end + 1, m.consumed) {
                        continue;
                    }
                    let last = n32(m.value);
                    let ok = if joiner == "and" { last == first + 1 } else { last > first };
                    if ok && fits(first) && fits(last) {
                        return found(chapter, Verses::Span(first, last), false);
                    }
                }
            }
        }
        None
    }

    /// Is another passage named just before "verse" at `i`?
    fn names_other_passage_before(&self, w: &[&str], i: usize, active: Active) -> bool {
        let mut looked = 0;
        let mut k = i;
        while k > 0 && looked < 4 {
            k -= 1;
            looked += 1;
            let word = w[k];
            if LOOKBACK_SKIP.contains(&word) {
                continue;
            }
            if is_verse_word(word) {
                return false;
            }
            let alias = if k > 0 { self.books.alias(&format!("{} {}", w[k - 1], word)) } else { None }.or_else(|| self.books.alias(word));
            if let Some(b) = alias {
                return Some(b) != active.book;
            }
            if self.sounds_like_a_book(word) {
                return true;
            }
            for st in k.saturating_sub(2)..=k {
                let Some(n) = consume_number(w, st, None) else { continue };
                if st + n.consumed != k + 1 {
                    continue;
                }
                if n.consumed == 1 && (is_ambiguous_number_word(word) || word == "one" || word == "oh") {
                    return false;
                }
                if st > 0 && is_verse_word(w[st - 1]) {
                    return false;
                }
                return Some(n32(n.value)) != active.chapter;
            }
            return false;
        }
        false
    }

    fn sounds_like_a_book(&self, w: &str) -> bool {
        let len = w.chars().count();
        if len < 4 || NOT_BOOK_NAMES.contains(&w) || self.books.is_single_word(w) {
            return false;
        }
        self.books.single_words().any(|a| a.chars().count().abs_diff(len) <= 1 && levenshtein(w, a) == 1)
    }
}
