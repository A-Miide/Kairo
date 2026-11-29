//! A preacher who cites one verse and reads another: the verse read replaces
//! the citation (`detection-spec/03-verbatim-and-correction.md`).

use std::collections::HashSet;

use kairo_bible::VerseId;

use super::core::{Candidate, Engine};
use super::evidence::{fits_first_at_least_as_well, meaningful_words};
use super::state::CorrectedAway;
use super::types::{Method, Target};
use crate::reference::book_mentions;

/// Words heard after a citation during which a reading can correct it.
pub const CORRECTION_WINDOW_WORDS: u64 = 35;
const CORRECTION_MIN_SIMILARITY: f32 = 0.95;
const CORRECTION_MIN_IDF: f32 = 15.0;
const CORRECTION_IMMUNITY_MS: u64 = 3_000;
/// …and within this long of it.
const CORRECTION_WINDOW_MS: u64 = 20_000;
/// A cited verse this much read since the citation stands.
const CITED_READ_SHARE: f32 = 0.5;
/// Reading on a few verses past the citation is reading, not a miscitation.
const FORWARD_EXEMPT_VERSES: u16 = 5;
/// An alternate in another book this close in weight makes the reading ambiguous.
const COMPARABLE_ALTERNATE: f32 = 0.7;
/// Speech this much the cited verse's own words is still the citation being read.
const CITED_OVERLAP: f32 = 0.7;

/// A text match offered as the verse really being read.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Match {
    pub verse: VerseId,
    pub similarity: f32,
    pub matched_idf: Option<f32>,
    pub method: Method,
}

/// The newest words name a book with no number after it yet: a citation
/// is being spoken.
pub(crate) fn ends_naming_a_book(source: &str, books: &crate::reference::Books, lang: crate::reference::Lang) -> bool {
    const NUMBER: &[&str] = &["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty", "thirty", "forty", "fifty", "hundred", "chapter", "verse"];
    let words: Vec<String> = source.split_whitespace().map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase()).filter(|w| !w.is_empty()).collect();
    let Some(last) = words.last() else { return false };
    if last.chars().any(|c| c.is_ascii_digit()) || NUMBER.contains(&last.as_str()) {
        return false; // the chapter is already being said
    }
    let tail = words[words.len().saturating_sub(3)..].join(" ");
    !book_mentions(&tail, books, lang).is_empty()
}

impl Engine {
    /// Numbers said without a book went up in the book of the sermon so far, and the words read next
    /// are the verse at the same numbers in another book: the book was misheard or never heard, and
    /// the quote names it. "…genes each one from verse twenty six … let us make man in our image" put
    /// Acts 1:26 up (Acts 1:8 just read) for Genesis 1:26; "[2 Timothy] one verse seven … the spirit of
    /// fear" put Acts 1:7 up (dev build, 24 Nov 2026). The same numbers in both books are the second
    /// opinion a quote this loose otherwise lacks.
    pub(crate) fn quote_names_borrowed_book(&mut self, c: &Candidate, now: u64) -> Option<Candidate> {
        if !self.cfg.auto_correct {
            return None;
        }
        let (cited, at) = self.screen.bookless.filter(|(_, at)| now.saturating_sub(*at) <= CORRECTION_WINDOW_MS)?;
        if self.screen.up_verse() != Some(cited) {
            return None;
        }
        let cr = self.r(cited);
        let top = c.verses.iter().copied().find(|v| {
            let r = self.r(*v);
            r.book != cr.book && r.chapter == cr.chapter && r.verse == cr.verse
        })?;
        let since = self.t.words.since(at.saturating_sub(1_000));
        if self.share_said(cited, &since) >= CITED_READ_SHARE || fits_first_at_least_as_well(self.verse_text(cited), self.verse_text(top), &since) {
            return None;
        }
        self.note(|e| format!("{} quoted at the numbers of {} (its book not said): the book was {}", e.label(top), e.label(cited), self_book(e, top)));
        self.screen.bookless = None;
        let mut named = Candidate::new(vec![top], Method::Direct, 1.0, Target::Screen);
        named.corrected_from = Some(cited);
        named.source = c.source.clone();
        Some(named)
    }

    /// Replaces the citation on screen with `top` when every condition holds.
    pub(crate) fn maybe_correct_miscitation(&mut self, top: &Match, source: &str, alternates: &[Match], now: u64) -> bool {
        if !self.cfg.auto_correct {
            return false;
        }
        let Some((cited, cited_at, cited_words)) = self.screen.last_citation else { return false };
        if self.screen.up_verse().is_some_and(|u| u != cited) {
            return false;
        }
        // Counted in words heard, in-progress ones too: the offline engine's finals can be a minute
        // apart, and 35 final words stretched to 40 s (Philippians 4:13 "corrected" Hebrews 11:6).
        if self.t.words.end().saturating_sub(cited_words) > CORRECTION_WINDOW_WORDS || now.saturating_sub(cited_at) > CORRECTION_WINDOW_MS || now.saturating_sub(cited_at) < CORRECTION_IMMUNITY_MS {
            return false;
        }
        // The cited verse read since: it was the right one (Romans 8:28 read, then John 3:16 quoted).
        if self.share_said(cited, &self.t.words.since(cited_at)) >= CITED_READ_SHARE {
            return false;
        }
        let (c, t) = (self.r(cited), self.r(top.verse));
        // The cited book confirmed again since: the citation stands.
        if self.screen.last_detected.is_some_and(|(v, at, _)| self.r(v).book == c.book && at > cited_at) {
            return false;
        }
        if self.screen.last_detected.is_some_and(|(v, _, _)| v == top.verse) || cited == top.verse {
            return false;
        }
        // The citation decides between twins.
        if self.k.lexicon.twins(cited).iter().any(|tw| tw.verse == top.verse) {
            return false;
        }
        // Naming the book aloud is a fresh citation still being parsed.
        if t.book != c.book && book_mentions(source, self.k.books, self.cfg.lang).contains(&t.book) {
            return false;
        }
        // So is a book just named, with no chapter after it yet — the cited
        // book too ("…far above principalities and powers in Ephesians…" is
        // the start of the next citation, not a label for the words before).
        let newest = self.t.words.newest();
        if ends_naming_a_book(source, self.k.books, self.cfg.lang) || ends_naming_a_book(&newest, self.k.books, self.cfg.lang) {
            return false;
        }
        // The cited verse number in the chapter beside the one named is the chapter misspoken or misheard,
        // and the citation still tells it from its twins elsewhere: "Isaiah fifty two verse one", then
        // 53:1 read ("who hath believed our report", quoted in John 12:38; church PC, 22 Nov 2026).
        let next_door = t.book == c.book && t.verse == c.verse && t.chapter.abs_diff(c.chapter) == 1;
        let strong = top.similarity >= CORRECTION_MIN_SIMILARITY || top.matched_idf.is_some_and(|m| m >= CORRECTION_MIN_IDF);
        if !strong && !next_door {
            return false;
        }
        if let Some(top_idf) = top.matched_idf.filter(|_| !next_door) {
            if alternates.iter().any(|a| self.r(a.verse).book != t.book && a.matched_idf.is_some_and(|m| m >= top_idf * COMPARABLE_ALTERNATE)) {
                return false;
            }
        }
        if self.k.confusable((c.book, c.chapter), (t.book, t.chapter)) {
            return false;
        }
        // Already on screen before the citation: stale reading text.
        if self.screen.recent_detections.get(&top.verse).is_some_and(|at| *at < cited_at) {
            return false;
        }
        if t.book == c.book && t.chapter == c.chapter && t.verse > c.verse && t.verse - c.verse <= FORWARD_EXEMPT_VERSES {
            return false;
        }
        if self.range.all.iter().any(|v| {
            let r = self.r(*v);
            r.book == t.book && r.chapter == t.chapter
        }) {
            return false;
        }
        let cited_text = self.verse_text(cited).to_string();
        let spoken = meaningful_words(source);
        if !spoken.is_empty() {
            let cited_words: HashSet<String> = meaningful_words(&cited_text).into_iter().collect();
            let overlap = spoken.iter().filter(|w| cited_words.contains(*w)).count();
            if overlap as f32 / spoken.len() as f32 >= CITED_OVERLAP {
                return false;
            }
        }
        let since = self.t.words.since(cited_at.saturating_sub(1_000));
        if fits_first_at_least_as_well(&cited_text, self.verse_text(top.verse), &since) {
            return false;
        }

        // The verse read must still earn the screen like any other detection: the same score,
        // twin and on-screen checks (a repeated word is not a reading). Short of that it is
        // offered in Possible Matches, and the citation stays up.
        let mut c = Candidate::new(vec![top.verse], top.method, top.similarity, Target::Screen);
        c.evidence.matched_idf = top.matched_idf;
        c.evidence.similarity = Some(top.similarity);
        // A running-words match only carries its weight once confirmed: without saying so it scored
        // nothing here and the correction was dropped unseen.
        c.evidence.confirmed = top.method == Method::Stream && top.matched_idf.is_some();
        c.corrected_from = Some(cited);
        // The book and verse named pick it over its twins elsewhere.
        c.twin_resolved = next_door;
        c.source = Some(source.to_string());
        if self.decide(c, now) != Target::Screen {
            return true;
        }
        self.screen.corrected_away = Some(CorrectedAway { verse: cited, replaced_by: top.verse, at: now });
        self.screen.last_citation = None;
        self.screen.last_sent_book = Some((t.book, now));
        self.screen.last_sent = Some((top.verse, now));
        self.mark_shown(top.verse, now);
        true
    }
}

fn self_book(e: &Engine, v: VerseId) -> &'static str {
    e.r(v).book.name()
}

#[cfg(test)]
mod tests {
    use super::ends_naming_a_book;
    use crate::reference::{Books, Lang};

    #[test]
    fn a_book_just_named_is_a_citation_on_its_way() {
        let b = Books::get();
        assert!(ends_naming_a_book("seated far above principalities and powers in Ephesians", b, Lang::En));
        assert!(!ends_naming_a_book("in Ephesians one twenty", b, Lang::En));
        assert!(!ends_naming_a_book("seated far above principalities and powers", b, Lang::En));
    }
}
