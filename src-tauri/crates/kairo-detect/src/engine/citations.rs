//! What happens to a spoken citation once it's parsed
//! (`detection-spec/02-citations.md`).

use std::collections::{HashMap, HashSet};

use kairo_bible::{Book, VerseId, VerseRef};

use super::core::{Candidate, ChapterPending, Engine};
use super::event::{Effect, TimerId};
use super::evidence::{evidence_words, fits_first_at_least_as_well, preaching_common};
use super::scoring::SAME_BOOK_WINDOW_MS;
use super::twins::TWIN_SPEECH_MARGIN;
use super::types::{Hold, Method, Target};
use crate::re::{re, re_kept};
use crate::reference::numbers::{consume_number, spoken_to_number, stops_inside_a_number};
use crate::reference::partial::Partial;
use crate::reference::{book_mentions, Citation, Verses};

/// A citation split by a pause is joined with the previous final this long after it.
pub const PREV_FINAL_JOIN_WINDOW_MS: u64 = 8_000;
/// How long a cited numbered book ("First John") claims its bare name.
const SIBLING_CONTEXT_MS: u64 = 120_000;
/// The longest range into a later chapter taken as cited; longer is read as the first chapter's part.
const CROSS_CHAPTER_MAX_VERSES: usize = 60;
/// A citation split by a pause is joined with at most this many words heard before it.
const JOIN_WORDS: usize = 24;
/// An unfinished interim citation acts only when parsed identically this recently.
pub const INTERIM_STABLE_WINDOW_MS: u64 = 3_000;
const CHAPTER_PENDING_TEXT_MAX_WORDS: usize = 50;
/// A named chapter's verse 1 goes up on its first this many words said in order, among the first
/// few words after the citation.
const VERSE_ONE_OPENING_WORDS: usize = 3;
const VERSE_ONE_LOOKAHEAD: usize = 12;
/// "Psalm 119 verse one" waits this long after it for "…hundred and five" or "oh five".
const VERSE_ONE_GROWS_MS: u64 = 1_500;
/// A named chapter's verse quoted: this many words said in a row hold at least QUOTE_IN_ORDER of
/// the verse's words in its order ("then the earth shall yield" for "Then shall the earth yield her
/// increase", Psalm 67:6), among them words this rare.
const QUOTE_WINDOW: usize = 5;
const QUOTE_IN_ORDER: usize = 4;
const QUOTE_MIN_IDF: f32 = 6.0;
/// …from at least two words this uncommon (not "you", "are").
const QUOTE_WORD_MIN_IDF: f32 = 3.0;
/// A chapter named alone this soon after another chapter's verse went up is mentioned in passing.
const PASSING_CHAPTER_MS: u64 = 60_000;
/// …while the verse up is being read: this much of it heard in that time.
const BEING_READ_SHARE: f32 = 0.5;
/// A chapter's verse picked by the words that followed goes up only with one this identifying among them.
const CHAPTER_PICK_SEND_MIN_IDF: f32 = 5.0;
/// …found in at most this many other verses of the chapter.
const CHAPTER_PICK_WORD_MAX_OTHERS: usize = 1;
/// …and the words said just before the chapter that count with those after it.
const CHAPTER_PICK_BEFORE_WORDS: usize = 20;
/// A verse resolved against a context or chosen within a named chapter.
pub const DIRECT_PARTIAL_SCORE: f32 = 0.90;
/// A citation in the last minute chooses among a stem's books.
const LAST_CITED_CHOOSES_MS: u64 = 60_000;
const ORDINAL_LOOKBACK_MS: u64 = 15_000;
const RESTATED_HOLD_MS: u64 = 3_000;
/// The same verses of the same book within this long are the same passage called again.
const SAME_VERSES_AGAIN_MS: u64 = 20_000;
const RESTATED_DECIDED_TTL_MS: u64 = 20_000;
const RESTATED_REHEAR_MS: u64 = 5_000;
/// Words that always continue a citation.
const DANGLING: &[&str] = &["and", "to", "through", "verse", "verses"];
/// Spoken numbers whose sound can still grow into a longer one (four → fourteen, forty).
const GROWABLE: &[i64] = &[4, 6, 7, 8, 9, 20, 30, 40, 50, 60, 70, 80, 90, 100];
const RECENT_TEXT_WORDS: usize = 60;

/// A citation held back for its book is remembered this long, to say where it was said when it goes up.
const CITED_HEARD_MS: u64 = 30_000;

/// A citation, and whether the choice among its books is still open.
#[derive(Clone, Debug)]
pub(crate) struct Cite {
    pub c: Citation,
    pub unresolved: bool,
}

pub(crate) fn cite_key(c: &Citation) -> String {
    format!("{}|{}|{:?}", c.book.index(), c.chapter, c.verses)
}

pub(crate) fn first_verse(c: &Citation) -> Option<u32> {
    match &c.verses {
        Verses::Chapter => None,
        Verses::One(v) | Verses::Span(v, _) => Some(*v),
        Verses::Spans(s) => s.first().map(|(a, _)| *a),
    }
}

fn last_verse(c: &Citation) -> Option<u32> {
    match &c.verses {
        Verses::Chapter => None,
        Verses::One(v) | Verses::Span(_, v) => Some(*v),
        Verses::Spans(s) => s.last().map(|(_, b)| *b),
    }
}

/// Lowercase words, punctuation removed.
pub(crate) fn tokens(text: &str) -> Vec<String> {
    text.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() || c.is_whitespace() || c == '-' { c } else { ' ' }).collect::<String>().split_whitespace().map(str::to_string).collect()
}

fn last_raw_word(text: &str) -> &str {
    text.split_whitespace().last().unwrap_or("")
}

fn last_n_words(text: &str, n: usize) -> String {
    let w: Vec<&str> = text.split_whitespace().collect();
    w[w.len().saturating_sub(n)..].join(" ")
}

fn is_number_word(w: &str) -> bool {
    w.chars().all(|c| c.is_ascii_digit()) && !w.is_empty() || spoken_to_number(w).is_some()
}

/// An interim still mid-citation: its last word a bare number or a word that
/// always continues one. Punctuation after it means the clause is committed.
pub(crate) fn interim_looks_incomplete(text: &str, lang: crate::reference::Lang) -> bool {
    let last = last_raw_word(text);
    if last.ends_with([',', '.', ';', '!', '?']) {
        return false;
    }
    if stops_inside_a_number(text) {
        return true;
    }
    // In the service's language too: "vinte", "vinte e…", "veinti".
    if crate::reference::i18n::ends_open_number(last, lang) {
        return true;
    }
    let w: String = last.to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
    !w.is_empty() && (is_number_word(&w) || w == "hundred" || DANGLING.contains(&w.as_str()))
}

/// The interim stops on a word that carries a citation on to where it ends ("nineteen to…").
pub(crate) fn ends_on_range_word(text: &str) -> bool {
    matches!(last_raw_word(text).to_lowercase().as_str(), "to" | "through" | "thru" | "and" | "till" | "until")
}

/// A number at the end whose own sound can still grow ("seven…teen"), in the service's
/// language ("vinte" → "vinte e oito").
pub(crate) fn ends_on_growable_number(text: &str, lang: crate::reference::Lang) -> bool {
    if ends_on_tens_and_unit(text) {
        return false;
    }
    let last = last_raw_word(text);
    if last.ends_with([',', '.', ';', '!', '?']) {
        return false;
    }
    if crate::reference::i18n::ends_open_number(last, lang) {
        return true;
    }
    let w: String = last.to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    // "Verse one oh…five", and a number stopped in the middle of its next word.
    if w == "hundred" || (w == "oh" && ends_on_digit_then_oh(text)) || stops_inside_a_number(text) {
        return true;
    }
    let n = if !w.is_empty() && w.chars().all(|c| c.is_ascii_digit()) { w.parse().ok() } else { spoken_to_number(&w) };
    n.is_some_and(|n| GROWABLE.contains(&n))
}

fn ends_on_digit_then_oh(text: &str) -> bool {
    text.split_whitespace().rev().nth(1).and_then(spoken_to_number).is_some_and(|n| (1..=9).contains(&n))
}

/// "Genesis 12 verse one and I will make of thee now verse" | "one now the Lord had said": the citation was said whole,
/// and the last word begins another. Dropped with it, its numbers were tried without their book, and the chapter being
/// read took them (Genesis 24:1). "Verse five to verse" still waits for its end.
fn another_verse_begins(text: &str, refs: &[Cite]) -> bool {
    let w = tokens(text);
    let [.., before, last] = w.as_slice() else { return false };
    matches!(last.as_str(), "verse" | "verses")
        && !matches!(before.as_str(), "to" | "through" | "and" | "from")
        && !is_number_word(before)
        && refs.last().is_some_and(|r| !matches!(r.c.verses, Verses::Chapter))
}

/// Stops on a number called as the verse ("…and verse fifteen"), and one that can't grow (`ends_on_growable_number` is asked
/// first). Without the word it may be the chapter's: "John twenty two" is John 20:2 until "verse three" is heard.
fn ends_on_called_verse(text: &str) -> bool {
    let w = tokens(text);
    let numbers = w.iter().rev().take_while(|x| is_number_word(x)).count();
    (1..=2).contains(&numbers) && w.len().checked_sub(numbers + 1).is_some_and(|i| w[i] == "verse")
}

/// "…verse three" | "One": the start of what is said next, not verse 31.
fn begins_next_sentence(prev: &str, text: &str) -> bool {
    let w = tokens(prev);
    tokens(text) == ["one"] && matches!(&w[..], [.., verse, n] if verse == "verse" && spoken_to_number(n).is_some_and(|n| (1..=9).contains(&n)))
}

/// "…twenty four": a tens word then a unit, a number that is complete — it can't grow into
/// another as "four" can into "fourteen".
pub(crate) fn ends_on_tens_and_unit(text: &str) -> bool {
    let w: Vec<String> = text.split_whitespace().rev().take(2).map(|x| x.to_lowercase().chars().filter(|c| c.is_ascii_alphabetic()).collect()).collect();
    let [unit, tens] = &w[..] else { return false };
    matches!(spoken_to_number(tens), Some(20 | 30 | 40 | 50 | 60 | 70 | 80 | 90)) && spoken_to_number(unit).is_some_and(|n| (1..=9).contains(&n))
}

pub(crate) fn opens_with_number(text: &str) -> bool {
    static DIGIT_RANGE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| re(r"^\s*\d+\s*[-\u{2013}]\s*\d+\b"));
    if DIGIT_RANGE.is_match(text) {
        return true; // "48-57"
    }
    let t = tokens(text);
    let w: Vec<&str> = t.iter().map(String::as_str).collect();
    !w.is_empty() && consume_number(&w, 0, None).is_some()
}

/// Opens where a citation goes on: a number ("6 verse 9"), or "chapter"/"verse" and its number ("chapter 21 verse 15").
fn opens_on_citation(text: &str) -> bool {
    let t = tokens(text);
    let w: Vec<&str> = t.iter().map(String::as_str).collect();
    opens_with_number(text) || matches!(w.first(), Some(&("chapter" | "verse" | "verses"))) && consume_number(&w, 1, None).is_some()
}

/// The cut falls inside a book's name ("Acts of" | "the Apostles chapter 20").
fn cut_in_book_name(prev: &str, text: &str) -> bool {
    let books = crate::reference::Books::get();
    let (a, b) = (tokens(prev), tokens(text));
    let (a, b) = (a[a.len().saturating_sub(3)..].join(" "), b[..b.len().min(3)].join(" "));
    books.apply_titles(&format!("{a} {b}")) != format!("{} {}", books.apply_titles(&a), books.apply_titles(&b))
}

/// The cut falls inside a range's "all the way to" ("Luke chapter two verse one all the" | "way to verse eleven").
fn cut_in_range(prev: &str, text: &str) -> bool {
    const WAY: [&str; 4] = ["all", "the", "way", "to"];
    let (a, b) = (tokens(prev), tokens(text));
    (1..WAY.len()).any(|k| a.len() > k && a[a.len() - k..] == WAY[..k] && is_number_word(&a[a.len() - k - 1]) && b.starts_with(&WAY[k..].iter().map(|w| w.to_string()).collect::<Vec<_>>()))
}

/// Two cuts of one citation as said: a word the recogniser wrote on both sides once ("in Mark chapter" | "chapter 9 and
/// verse 23").
fn join_cut(prev: &str, text: &str) -> String {
    let plain = |w: &str| w.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase();
    let twice = match (prev.split_whitespace().last(), text.split_whitespace().next()) {
        (Some(a), Some(b)) => plain(a) == plain(b) && matches!(plain(a).as_str(), "chapter" | "verse" | "verses"),
        _ => false,
    };
    let text = if twice { text.trim_start().split_once(char::is_whitespace).map_or("", |(_, rest)| rest) } else { text };
    format!("{prev} {text}")
}

/// Stops on "chapter"/"verse"/"and"/"to", on a number ("…John 6") or on a book's name.
fn ends_mid_citation(text: &str) -> bool {
    let t = text.trim().trim_end_matches(['.', ',', '!', '?']);
    let tail = t.split_whitespace().last().unwrap_or("").to_lowercase();
    // A book named last, its numbers in the next segment ("…safe and protected. Deuteronomy" |
    // "31 verse six", Deepgram, 13 Nov 2026).
    // One of several words too: "Acts of the Apostles" | "chapter 20 and verse 32" waited 6.6 s (sermon 1, 21 Dec 2026).
    let books = crate::reference::Books::get();
    let book = || books.apply_titles(&tokens(t).join(" ")).split(' ').next_back().is_some_and(|w| books.alias(w).is_some());
    DANGLING.contains(&tail.as_str()) || tail == "chapter" || t.ends_with(|c: char| c.is_ascii_digit()) || consume_number(&[tail.as_str()], 0, None).is_some() || book()
}

/// The text after the last mention of a book (or else of its chapter number).
pub(crate) fn text_after_book_mention(text: &str, book: Book, chapter: u32) -> String {
    let last = book.name().to_lowercase().split(' ').next_back().unwrap_or("").to_string();
    let stem = last.strip_suffix('s').unwrap_or(&last);
    let after = |pattern: String| re_kept(&pattern).find_iter(text).last().map(|m| m.end());
    if let Some(end) = after(format!(r"(?i)\b{}s?\b", regex::escape(stem))) {
        return text[end..].to_string();
    }
    match after(format!(r"\b{chapter}\b")) {
        Some(end) => text[end..].to_string(),
        None => text.to_string(),
    }
}

/// A chapter said twice, waiting for the words read after it.
#[derive(Clone, Debug)]
pub(crate) struct Restated {
    id: u32,
    key: String,
    plain: Citation,
    alt: Citation,
    plain_words: HashSet<String>,
    alt_words: HashSet<String>,
    words: HashSet<String>,
    at: u64,
    text: String,
}

#[derive(Clone, Debug)]
pub(crate) struct RestatedDecided {
    key: String,
    plain: Citation,
    alt: Citation,
    chosen: Citation,
    at: u64,
}

#[derive(Default)]
pub(crate) struct CitationState {
    /// Psalm 119:1 called at the end of what was said: the wait's id, where the words after it begin, and when.
    verse_one: Option<(u32, u64, u64)>,
    restated: Option<Restated>,
    decided: Vec<RestatedDecided>,
    seq: u32,
    pub(crate) bare: Option<BareCitation>,
    pub(crate) book_verse: Option<BookVerse>,
    pub(crate) unsure_book: Option<UnsureBook>,
}

/// "Timothy one verse seven" with no "first" or "second" heard: every reading is offered, and the words read next pick
/// the one they quote ("…never give you a spirit of fear" is 2 Timothy 1:7; both waited as offers, Lab, 21 Dec 2026).
#[derive(Clone, Debug)]
pub(crate) struct UnsureBook {
    verses: Vec<VerseId>,
    at: u64,
    words_from: u64,
}

/// "Philippians [two, misheard] verse ten": a book and a verse heard, the chapter lost. The words said next pick
/// the chapter among that book's (dev build, 24 Nov 2026: "Philippians over verse ten … in my name Jesus … every
/// knee" took the chapter of the reading before, Genesis 1).
#[derive(Clone, Copy, Debug)]
pub(crate) struct BookVerse {
    book: Book,
    verse: u16,
    at: u64,
    words_from: u64,
}

/// "17 verse seven to eight" with no book heard (dropped, or misheard): the
/// numbers wait for a quote of a verse they fit to name the book.
#[derive(Clone, Copy, Debug)]
pub(crate) struct BareCitation {
    chapter: u16,
    from: u16,
    to: u16,
    at: u64,
    /// A quote named its book already: the verse that quote first matched (its look-alike at
    /// other numbers) is still held off while the numbers are fresh.
    resolved: Option<VerseId>,
    /// Sentences of later speech already tried for the quote the numbers are followed by.
    fit_tries: u8,
    /// Where in the word buffer the words after the numbers begin: each try reads all of them so far.
    words_from: u64,
    /// Said under a book that hasn't got them ("Isaiah sixty eight and verse eleven"): the book or a number is wrong, and
    /// only the words read next tell which.
    under_a_book: bool,
}

const BARE_CITATION_MS: u64 = 30_000;
/// The verse at a bare citation's numbers that the quote's own words pick: at least this weight,
/// and twice any other book's verse at those numbers.
const BARE_FIT_MIN_IDF: f32 = 8.0;
const BARE_RANGE_MAX: i64 = 6;
/// With no quote match to back it, the words after the numbers must weigh more, though the margin may be smaller:
/// "who is in you is greater than the devils in the world" fits 1 John 4:4 at 15, 2 Corinthians 4:4 at 10.
const BARE_FIT_ALONE_MIN_IDF: f32 = 12.0;
const BARE_FIT_ALONE_MARGIN: f32 = 1.5;
/// …and at least this many different words of the verse.
const BARE_FIT_ALONE_MIN_WORDS: usize = 3;
/// …or, standing this far clear of every other book's verse at those numbers, the plain minimum weight: "[First
/// John] four verse four … who is in you is greater than the devils in the world" fit 1 John 4:4 at 9.9 and the
/// next book at 3.2 in the BSB, and went up late or not at all (dev build, 24 Nov 2026).
const BARE_FIT_CLEAR_MARGIN: f32 = 3.0;
/// How much of the speech after the numbers is read to pick the book: a few seconds of quote, not half a minute
/// of preaching (some verse 1:13 somewhere fits that).
const BARE_FIT_WORDS: usize = 20;
/// …and only a sentence or two of it, and not a few words.
const BARE_FIT_TRIES: u8 = 2;
const BARE_FIT_MIN_WORDS: usize = 6;

/// The chapter and verses of "<n> verse <n> [to|through|and <n>]".
fn bare_citation(text: &str) -> Option<(u16, u16, u16)> {
    bare_citation_at(text).map(|(found, _)| found)
}

/// …and the words said right after the numbers (at most `BARE_FIT_WORDS`), the quote the verse is picked from.
fn bare_citation_at(text: &str) -> Option<((u16, u16, u16), String)> {
    let words = tokens(text);
    let w: Vec<&str> = words.iter().map(String::as_str).collect();
    for i in 1..w.len() {
        if w[i] != "verse" && w[i] != "verses" {
            continue;
        }
        // The longest number ending just before "verse" ("one twenty five").
        // …and that isn't a verse number itself: "go to verse twenty three. Verse twenty three" is
        // verse 23 said twice, not chapter 23 verse 23 (MacArthur, dev build).
        // "sixty eight and verse eleven" too.
        let end = if w[i - 1] == "and" { i - 1 } else { i };
        let Some((j, chapter)) = (1..=3).rev().filter_map(|back| end.checked_sub(back)).find_map(|j| consume_number(&w, j, Some(150)).filter(|n| j + n.consumed == end).map(|n| (j, n))) else {
            continue;
        };
        if matches!(j.checked_sub(1).map(|p| w[p]), Some("verse" | "verses")) {
            continue;
        }
        // "I'll read four verses, fifteen through eighteen": a count of verses, not chapter 4. Taken as a citation
        // with no book, it held every quote at other numbers for half a minute (detector audit, 19 Nov 2026).
        const COUNTING: [&str; 12] = ["read", "next", "first", "last", "these", "those", "the", "few", "all", "just", "only", "about"];
        if w[i] == "verses" && j.checked_sub(1).is_some_and(|p| COUNTING.contains(&w[p])) {
            continue;
        }
        let Some(from) = consume_number(&w, i + 1, Some(176)) else { continue };
        let mut to = from.value;
        let k = i + 1 + from.consumed;
        if matches!(w.get(k), Some(&("to" | "through" | "and"))) {
            if let Some(n) = consume_number(&w, k + 1, Some(176)) {
                if n.value > from.value && n.value - from.value <= BARE_RANGE_MAX {
                    to = n.value;
                }
            }
        }
        if chapter.value >= 1 && from.value >= 1 {
            let end = if to > from.value { k + 1 + consume_number(&w, k + 1, Some(176)).map_or(0, |n| n.consumed) } else { k };
            let after = w.iter().skip(end).take(BARE_FIT_WORDS).copied().collect::<Vec<_>>().join(" ");
            return Some(((n16(chapter.value), n16(from.value), n16(to)), after));
        }
    }
    None
}

/// The same citation under either of its two chapters.
fn is_restated(r: &Citation, plain: &Citation, alt: &Citation) -> bool {
    r.book == plain.book && (r.chapter == plain.chapter || r.chapter == alt.chapter) && r.verses == plain.verses
}

impl Restated {
    fn choice(&self) -> Option<Citation> {
        let (mut plain_only, mut alt_only) = (0, 0);
        for w in &self.words {
            if preaching_common(w) {
                continue;
            }
            match (self.plain_words.contains(w), self.alt_words.contains(w)) {
                (true, false) => plain_only += 1,
                (false, true) => alt_only += 1,
                _ => {}
            }
        }
        if alt_only >= plain_only + TWIN_SPEECH_MARGIN {
            Some(self.alt.clone())
        } else if plain_only >= alt_only + TWIN_SPEECH_MARGIN {
            Some(self.plain.clone())
        } else {
            None
        }
    }
}

/// The words after a citation's "verse N": what was read after it.
fn words_after_citation(text: &str, verse: Option<u32>) -> String {
    let Some(verse) = verse else { return String::new() };
    let t = tokens(text);
    let w: Vec<&str> = t.iter().map(String::as_str).collect();
    let mut start = None;
    for i in (0..w.len()).rev() {
        if w[i] != "verse" && w[i] != "verses" {
            continue;
        }
        if let Some(n) = consume_number(&w, i + 1, None) {
            if n.value == verse as i64 {
                start = Some(i + 1 + n.consumed);
                break;
            }
        }
    }
    // Said without "verse" ("Joshua 1: 18 this book of the law…"): after the number that
    // follows the chapter's own number.
    let start = start.or_else(|| {
        let n = verse.to_string();
        (1..w.len()).find(|&i| w[i] == n && w[i - 1].chars().all(|c| c.is_ascii_digit())).map(|i| i + 1)
    });
    let Some(mut start) = start else { return String::new() };
    if matches!(w.get(start), Some(&"to") | Some(&"through") | Some(&"-")) {
        start += 1 + consume_number(&w, start + 1, None).map_or(0, |n| n.consumed);
    }
    w.get(start..).unwrap_or(&[]).join(" ")
}

impl Engine {
    pub(crate) fn citation_verses(&self, c: &Citation) -> Vec<VerseId> {
        let spans: Vec<(u32, u32)> = match &c.verses {
            Verses::Chapter => Vec::new(),
            Verses::One(v) => vec![(*v, *v)],
            Verses::Span(a, b) => vec![(*a, *b)],
            Verses::Spans(s) => s.clone(),
        };
        let ch = n16(c.chapter);
        let mut out: Vec<VerseId> = spans.iter().flat_map(|&(a, b)| (a..=b.min(a.saturating_add(200))).filter_map(move |v| self.k.id(VerseRef::new(c.book, ch, n16(v))))).collect();
        // A range into a later chapter ("Romans 8:28 to 9:5") runs on through the verses between.
        if let (Some((end_chapter, end_verse)), Some(&first)) = (c.through, out.first()) {
            if let Some(end) = self.k.id(VerseRef::new(c.book, n16(end_chapter), n16(end_verse))) {
                if end.0 > first.0 && ((end.0 - first.0) as usize) < CROSS_CHAPTER_MAX_VERSES {
                    out = (first.0..=end.0).map(VerseId).collect();
                }
            }
        }
        out
    }

    pub(crate) fn process_references(&mut self, text: &str, is_final: bool, now: u64) -> bool {
        self.references(text, is_final, &HashSet::new(), now)
    }

    pub(crate) fn process_references_final(&mut self, text: &str, sent_from_interim: &HashSet<VerseId>, now: u64) -> bool {
        self.references(text, true, sent_from_interim, now)
    }

    pub(crate) fn parse(&self, text: &str, now: u64) -> Vec<Citation> {
        // The preacher asking the room and answering: "Daniel chapter what? Chapter six".
        static ASKED: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| re(r"(?i)\b(chapter|verse)\s+what\W*\s+(chapter|verse)\b"));
        let text = ASKED.replace_all(text, "$2");
        // …or answered straight away: "John chapter what twelve from verse ten?" (dev build 2026-10-20).
        static ASKED_THEN_NUMBER: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            re(r"(?i)\b(chapter|verse)\s+what[?!.,]*\s+(\d|one\b|two\b|three\b|four\b|five\b|six\b|seven\b|eight\b|nine\b|ten\b|eleven\b|twelve\b|thirteen\b|fourteen\b|fifteen\b|sixteen\b|seventeen\b|eighteen\b|nineteen\b|twenty\b|thirty\b|forty\b|fifty\b|sixty\b|seventy\b|eighty\b|ninety\b|hundred\b)")
        });
        let text = ASKED_THEN_NUMBER.replace_all(&text, "$1 $2");
        // …nor is one counting what is said next, straight after the citation: "verse three. One thing I want you to
        // see" is verse 3, not 31, and "verse two. Three things" isn't verses 2 and 3.
        static COUNTS_NEXT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            let n = r"(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)";
            let noun = r"thing|point|reason|way|key|step|question|word|lesson|truth|principle|kind|type|part|fact|story";
            re(&format!(r"(?i)\b({n}[\s.,;:!?]+)(?:(?:one|1)\s+({noun}|man|woman|person|more|other|another)|(?:[2-9]|two|three|four|five|six|seven|eight|nine)\s+((?:{noun})s|stories|men|women|people|children|others))\b"))
        });
        let text = COUNTS_NEXT.replace_all(&text, "${1}many $2$3");
        // A number counting something isn't a verse: "Luke three. Eighteen years" (Oyedepo on the
        // silent years, dev build 2026-10-21) is Luke 3, not Luke 3:18.
        // Only the number just before the unit: "Matthew eighteen twenty two, seventy times seven"
        // keeps Matthew 18:22, and "Luke three twenty two years" keeps Luke 3.
        static COUNTED: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            let unit = r"(?:one|two|three|four|five|six|seven|eight|nine)";
            let tens = r"(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)";
            let single = r"(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)";
            re(&format!(r"(?i)\b(?:{tens}[\s-]+{unit}|{single})\s+(years?|months?|weeks?|days?|hours?|minutes?|times)\b"))
        });
        let text = COUNTED.replace_all(&text, "many $1");
        // The offline recogniser spells a book's number ("one John chapter five", "Two Chronicles
        // chapter twenty", "one Samuel chapter one"): read as the digit, as "1 John" is.
        static BOOK_NUMBER: std::sync::LazyLock<regex::Regex> =
            std::sync::LazyLock::new(|| re(r"(?i)\b(one|two|three)\s+(samuel|kings|chronicles|corinthians|thessalonians|timothy|peter|john)\b"));
        let text = BOOK_NUMBER.replace_all(&text, |c: &regex::Captures| {
            let n = match c[1].to_lowercase().as_str() {
                "one" => "1",
                "two" => "2",
                _ => "3",
            };
            format!("{n} {}", &c[2])
        });
        // "Psalm" misheard by the offline recogniser ("I'm thirty and plus five", "some seventy eight
        // verse sixty nine", "some one one nine from verse nine seven"), only in a citation's shape:
        // a number, then verse/and/plus, then a number. In every transcript we have, nothing else matches.
        static PSALM_HEARD: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            let n = r"(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|zero|\d+)";
            re(&format!(r"(?i)\b(?:i'm|im|i am|sam|some|sum|song|salm|sarm)\s+({n}(?:[\s-]+{n}){{0,3}})\s*,?\s+(?:and\s+plus|and\s+verse|from\s+verse|verses|verse|plus|and)\s+({n}(?:[\s-]+{n}){{0,3}})\b"))
        });
        // Said digit by digit ("one one nine", "nine seven"), a number is the digits in turn.
        let digits = |s: &str| -> String {
            const D: [&str; 10] = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
            let words: Vec<String> = s.split(|c: char| c.is_whitespace() || c == '-').filter(|w| !w.is_empty()).map(str::to_lowercase).collect();
            let each: Option<String> = words.iter().map(|w| D.iter().position(|d| d == w).map(|i| char::from(b'0' + i as u8))).collect();
            match each {
                Some(d) if words.len() > 1 => d,
                _ => s.to_string(),
            }
        };
        // "verse" then a book's name then numbers is a slip or a mishearing, never a new citation:
        // the numbers are the verse ("Psalm one twenty five verse Psalm" | "one and two" is 125:1-2,
        // offline, 13 Nov 2026; it put up Psalm 1:2).
        static VERSE_THEN_BOOK: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            let n = r"(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)";
            re(&format!(r"(?i)\b({n}\s+verse)\s+([a-z]+)\s+({n})\b"))
        });
        // The offline recogniser writes a reference with a point: "Luke 1.45" is Luke 1:45.
        static POINT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| re(r"(?-u:\b)([0-9]{1,3})\.([0-9]{1,3})(?-u:\b)"));
        let text = POINT.replace_all(&text, "$1:$2");
        let books = crate::reference::Books::get();
        let text = VERSE_THEN_BOOK.replace_all(&text, |c: &regex::Captures| {
            if books.alias(&c[2].to_lowercase()).is_some() { format!("{} {}", &c[1], &c[3]) } else { c[0].to_string() }
        });
        let text = self.cfg.learned.books_put_back(&text);
        let text = PSALM_HEARD.replace_all(&text, |c: &regex::Captures| format!("Psalm {} verse {}", digits(&c[1]), digits(&c[2])));
        let active = self.active(now);
        let parser = self.k.parser(self.cfg.lang);
        let parsed = parser.parse_all(&text, active);
        // A chapter that was only named (heard in the interim of this same line) is not a passage being read, so "N and M"
        // after it is the chapter's verse, not a second verse: "Isaiah forty five", then "and nineteen", is Isaiah 45:19.
        if let (Some(b), Some(c)) = (active.book, active.chapter) {
            let chapter_only = parsed.iter().any(|x| x.book == b && x.chapter == c && matches!(x.verses, Verses::Chapter));
            let verses_heard = self.sermon.iter().any(|e| e.book == b && e.chapter == Some(n16(c)) && e.verse.is_some())
                || self.screen.up.is_some_and(|(u, _)| (self.r(u).book, u32::from(self.r(u).chapter)) == (b, c));
            if chapter_only && !verses_heard {
                let named_only = parser.parse_all(&text, crate::reference::Active { book: Some(b), chapter: None });
                if named_only.iter().any(|x| x.book == b && x.chapter == c && !matches!(x.verses, Verses::Chapter)) {
                    return named_only;
                }
            }
        }
        parsed
    }

    /// A citation that could be more than one book's: never sent, every reading is offered for the operator to pick.
    fn offer_readings(&mut self, verses: Vec<VerseId>, hold: Hold, now: u64) {
        let words_end = self.t.words.end();
        self.screen.cited_heard.retain(|_, (at, _)| now.saturating_sub(*at) < CITED_HEARD_MS);
        for v in &verses {
            self.screen.cited_heard.entry(*v).or_insert((now, words_end));
        }
        // Each reading comes as its own citation ("Timothy": 1 Timothy, then 2 Timothy), so those of one
        // utterance are gathered; the same readings heard again keep their first words_from.
        match self.cites.unsure_book.as_mut() {
            Some(u) if u.at == now => {
                for v in &verses {
                    if !u.verses.contains(v) {
                        u.verses.push(*v);
                    }
                }
            }
            Some(u) if now.saturating_sub(u.at) < BARE_CITATION_MS && verses.iter().all(|v| u.verses.contains(v)) => {}
            _ => self.cites.unsure_book = Some(UnsureBook { verses: verses.clone(), at: now, words_from: words_end }),
        }
        self.decide(Candidate::new(verses, Method::Direct, 1.0, Target::Suggestions).held(hold), now);
    }

    /// "I am not reading Romans five eight today": named to say it won't be read, so it is only offered.
    /// The others, each with its place in the sentence.
    fn without_refused(&mut self, refs: Vec<Cite>, heard: &str, is_final: bool, now: u64) -> Vec<(usize, Cite)> {
        let mut kept = Vec::with_capacity(refs.len());
        for (i, r) in refs.into_iter().enumerate() {
            if !self.said_not_to_be_read(heard, &r.c, now) {
                kept.push((i, r));
                continue;
            }
            let verses = self.citation_verses(&r.c);
            self.note(|_| format!("{} {}: said not to be read", r.c.book.name(), r.c.chapter));
            if is_final && !verses.is_empty() {
                self.offer_readings(verses, Hold::SaidNotToBeRead, now);
            }
        }
        kept
    }

    /// "I'm not reading", "we won't turn to", said right before the mention of the book these numbers follow: "we're not going to
    /// Romans, turn to Romans eight" refuses neither. Never "have you not read Matthew nineteen", which points at it.
    fn said_not_to_be_read(&self, heard: &str, c: &Citation, now: u64) -> bool {
        static REFUSED: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
            re(r"(?i)\b(?:(?:i|we)(?:'m|'re|\s+am|\s+are)?\s+not|(?:i|we)\s+(?:won't|will not|don't want to|do not want to|don't have time to))\s+(?:(?:going to|gonna|even|actually)\s+)*(?:read|reading|open|opening|turn|turning|go|going)\s+(?:(?:to|into|from|in|the|book|of|gospel|back)\s+)*$")
        });
        let text = heard.replace('\u{2019}', "'");
        let at = super::back_to::mentions(&text, c.book);
        let refused = |i: usize| REFUSED.is_match(&text[..at[i]]);
        if !(0..at.len()).any(refused) {
            return false;
        }
        let key = cite_key(c);
        let says_it = |i: &usize| self.parse(&text[at[*i]..at.get(i + 1).copied().unwrap_or(text.len())], now).iter().any(|p| cite_key(p) == key);
        (0..at.len()).rev().find(says_it).is_some_and(refused)
    }

    fn references(&mut self, text: &str, is_final: bool, sent_from_interim: &HashSet<VerseId>, now: u64) -> bool {
        let parsed = self.parse(text, now);
        let mut refs = self.resolve_ambiguous(parsed, now);
        self.prefer_cited_sibling(&mut refs, now);
        let tail = last_raw_word(text).trim_end_matches(['.', ',', '!', '?']).to_lowercase();
        // Psalm 119 is the one chapter with verses past 100: a "verse one" said last may still grow ("Psalm one
        // nineteen verse one" | "oh five" flashed 119:1 before 119:105; detector audit, 19 Nov 2026).
        let may_grow = tail == "one" && refs.iter().any(|r| r.c.book.name() == "Psalms" && r.c.chapter == 119 && matches!(r.c.verses, Verses::One(1)));
        if !refs.is_empty() && may_grow {
            if is_final { self.wait_for_longer_number(now) }
            // Handled meanwhile, so neither its numbers alone nor "verse one" in the chapter being read send 119:1.
            return true;
        }
        if !refs.is_empty() && is_final && DANGLING.contains(&tail.as_str()) && !another_verse_begins(text, &refs) {
            refs.clear(); // the next segment's join finishes it
        }

        // A citation split by a pause: the words before joined with this segment's.
        let mut joined_text: Option<String> = None;
        let prev_words = self.prev_words();
        if is_final {
            if let Some((prev, at)) = prev_words.clone() {
                let goes_on = opens_on_citation(text) && ends_mid_citation(&prev) || cut_in_book_name(&prev, text) || cut_in_range(&prev, text);
                let split = !refs.is_empty() && goes_on;
                if (refs.is_empty() || split) && !begins_next_sentence(&prev, text) && self.t.segment_started.saturating_sub(at) < PREV_FINAL_JOIN_WINDOW_MS {
                    // Only citations the join creates or extends.
                    let prev_keys: HashSet<String> = self.parse(&self.prev_settled_words(), now).iter().map(cite_key).collect();
                    let joined = join_cut(&prev, text);
                    // Several verses called in this stretch ("verse twenty three … from verse twenty"):
                    // the last one is the call (partial.rs), not the first joined to the chapter.
                    let calls = tokens(text).iter().filter(|w| matches!(w.as_str(), "verse" | "verses")).count();
                    // A chapter mentioned in passing in the last stretch doesn't take this one's verse
                    // number while another chapter is being read ("…Romans eight, you can read it
                    // later" | "now verse twenty six" during Genesis 29).
                    let names_book = !book_mentions(text, self.k.books, self.cfg.lang).is_empty();
                    let reading_other = |c: &Citation| {
                        !names_book
                            && !goes_on
                            && !opens_with_number(text)
                            && !super::detour::READING_CUE.is_match(&joined)
                            && self.screen.up.is_some_and(|(u, at)| {
                                now.saturating_sub(at) < PASSING_CHAPTER_MS
                                    && (self.r(u).book, self.r(u).chapter as u32) != (c.book, c.chapter)
                                    && self.share_said(u, &self.t.words.within(now, PASSING_CHAPTER_MS)) >= BEING_READ_SHARE
                            })
                    };
                    let fresh: Vec<Citation> = self.parse(&joined, now).into_iter().filter(|c| !prev_keys.contains(&cite_key(c)) && !self.chapter_waiting(c) && calls < 2 && !reading_other(c)).collect();
                    let joined_refs = if fresh.is_empty() { Vec::new() } else { self.resolve_ambiguous(fresh, now) };
                    if !joined_refs.is_empty() && split {
                        let own: HashSet<String> = refs.iter().map(|r| cite_key(&r.c)).collect();
                        // Already put up from the live text, before what followed it.
                        let added: Vec<Cite> = joined_refs
                            .into_iter()
                            .filter(|r| !own.contains(&cite_key(&r.c)) && !self.citation_verses(&r.c).first().is_some_and(|v| sent_from_interim.contains(v)))
                            .collect();
                        if !added.is_empty() {
                            refs = self.with_joined(added, refs, names_book);
                        }
                    } else if !joined_refs.is_empty() {
                        refs = joined_refs;
                        joined_text = Some(joined);
                    }
                }
            }
        } else if text.split_whitespace().count() > 1 {
            // Live text finishing the previous final's citation ("…John 6" |
            // "48-57 …") goes up now, before whatever is said after it.
            if let Some((prev, at)) = prev_words {
                let goes_on = opens_on_citation(text) && ends_mid_citation(&prev) || cut_in_book_name(&prev, text) || cut_in_range(&prev, text);
                if goes_on && now.saturating_sub(at) < PREV_FINAL_JOIN_WINDOW_MS {
                    let prev_keys: HashSet<String> = self.parse(&self.prev_settled_words(), now).iter().map(cite_key).collect();
                    let fresh: Vec<Citation> = self.parse(&join_cut(&prev, text), now).into_iter().filter(|c| !prev_keys.contains(&cite_key(c)) && !self.chapter_waiting(c)).collect();
                    let own: HashSet<String> = refs.iter().map(|r| cite_key(&r.c)).collect();
                    let added: Vec<Cite> = if fresh.is_empty() { Vec::new() } else { self.resolve_ambiguous(fresh, now) }.into_iter().filter(|r| !own.contains(&cite_key(&r.c))).collect();
                    if !added.is_empty() {
                        refs = self.with_joined(added, refs, !book_mentions(text, self.k.books, self.cfg.lang).is_empty());
                    }
                }
            }
        }
        let (settled, held) = self.settle_restated(refs, text, now);
        let refs = settled;
        if refs.is_empty() {
            return held || self.no_citation(text, is_final, now);
        }
        if is_final {
            self.retry_bare_fit(now, true);
            self.try_book_verse(now);
        }

        let cited_now: HashSet<VerseId> = refs
            .iter()
            .filter_map(|r| first_verse(&r.c).and_then(|v| self.k.id(VerseRef::new(r.c.book, n16(r.c.chapter), n16(v)))))
            .collect();
        let count = refs.len();
        for (i, Cite { c, mut unresolved }) in self.without_refused(refs, joined_text.as_deref().unwrap_or(text), is_final, now) {
            let (book, chapter) = (c.book, c.chapter);
            let ch = n16(chapter);
            if self.same_verses_called_again(&c, now) {
                self.decide(Candidate::new(self.citation_verses(&c), Method::Direct, 1.0, Target::Suggestions).held(Hold::OtherReading), now);
                continue;
            }
            // Even a chapter alone is context for what's said next — unless it's mentioned in passing
            // while another chapter is being read ("…Romans eight, you can read it later", then "now
            // verse twenty six" during Genesis 29 is Genesis 29:26).
            // Being read: most of the verse up heard lately, not just cited ("In Matthew 11, say, come
            // to me … 28" after John 3:31 was named is a new citation).
            let in_passing = matches!(c.verses, Verses::Chapter)
                && !super::detour::READING_CUE.is_match(text)
                && self.screen.up.is_some_and(|(u, at)| {
                    now.saturating_sub(at) < PASSING_CHAPTER_MS
                        && (self.r(u).book, self.r(u).chapter) != (book, ch)
                        && self.share_said(u, &self.t.words.within(now, PASSING_CHAPTER_MS)) >= BEING_READ_SHARE
                });
            if !unresolved && !in_passing {
                self.reading.update(book, Some(chapter), now);
                if self.chapter_resolved_for != Some((book, ch)) {
                    self.chapter_resolved_for = None;
                }
            }

            if matches!(c.verses, Verses::Chapter) {
                self.chapter_named(book, chapter, unresolved, joined_text.as_deref().unwrap_or(text), is_final, now);
                continue;
            }
            // One verse of another chapter cited in passing, no reading announced: the chapter
            // waiting for its verse keeps waiting (verse_call_context). Unless that chapter was this
            // citation heard before its number was finished, the same mention of the book
            // ("Jeremiah thirty" in an interim, then "…thirty one and verse thirty four"): chapter
            // 30 was never named.
            let unfinished = self.chapter_pending.as_ref().is_some_and(|p| p.book == book && p.from == self.said_at(book, joined_text.as_deref().unwrap_or(text)));
            let passing = match (&self.chapter_pending, &c.verses) {
                (Some(p), Verses::One(v)) if !unfinished && (p.book, p.chapter) != (book, ch) && !super::detour::READING_CUE.is_match(text) => Some((book, ch, n16(*v), now)),
                _ => None,
            };
            if passing.is_none() {
                self.chapter_pending = None;
            }
            self.passing = passing;

            let mut verses = self.citation_verses(&c);
            let mut guessed = false;
            if let (true, Verses::One(v)) = (verses.is_empty(), &c.verses) {
                (verses, guessed) = self.nearest_verse(book, chapter, *v);
                unresolved |= !verses.is_empty() && !guessed;
            }
            if verses.is_empty() {
                continue;
            }
            // Not the verse said, only one the words fit: offered, never sent.
            if guessed {
                self.decide(Candidate::new(verses, Method::Direct, 1.0, Target::Suggestions).held(Hold::ChapterPickUnsure), now);
                continue;
            }

            // A citation at the end of a growing interim may be half-heard (each reading of an unsure book is that citation).
            if !is_final && (unresolved || i + 1 == count) && interim_looks_incomplete(text, self.cfg.lang) {
                if ends_on_growable_number(text, self.cfg.lang) {
                    continue;
                }

                // "chapter six nineteen to…": the same verse twice isn't settled while a range is
                // being said; the next word says where it ends (live, 2026-10-29: 6:19 went up
                // alone, and "to twenty" never made it a range).
                if ends_on_range_word(text) {
                    continue;
                }
                // A verse number that can't grow is said in full: heard once is enough, as for a verse called alone
                // (interim_partial).
                let key = cite_key(&c);
                let confirmed = ends_on_called_verse(text) || self.t.interim_seen.get(&key).is_some_and(|t| now.saturating_sub(*t) < INTERIM_STABLE_WINDOW_MS);
                self.t.interim_seen.retain(|_, t| now.saturating_sub(*t) < INTERIM_STABLE_WINDOW_MS);
                self.t.interim_seen.insert(key, now);
                if !confirmed {
                    continue;
                }
            }

            self.screen.last_citation_at = now;
            if !unresolved {
                let v = self.r(verses[0]).verse;
                self.note_cited(book, Some(ch), Some(v), true, now);
                self.reading.update(book, Some(chapter), now);
                if self.try_range_advance_by_ref(&verses, now) {
                    return true;
                }
            } else {
                self.offer_readings(verses, Hold::AmbiguousCitation, now);
                continue;
            }

            if is_final {
                if verses.len() > 1 {
                    // Set from the live text already (and maybe moved on): keep it.
                    if self.range.all != verses {
                        self.set_range(verses.clone(), now);
                    }
                } else if !(self.range.soft && self.range.all.first() == verses.first()) {
                    self.set_soft_range(verses[0], now);   // the next verses held in case they're read on
                }
                // Already put up from this utterance's interim.
                if verses.len() == 1 && sent_from_interim.contains(&verses[0]) {
                    continue;
                }
                // The final re-hears the chapter of a citation already up from this
                // sentence's live text: the words read decide.
                if verses.len() == 1 {
                    if let Some(up) = self.screen.up_verse() {
                        let (u, v) = (self.r(up), self.r(verses[0]));
                        if u.book == v.book
                            && u.chapter != v.chapter
                            && sent_from_interim.contains(&up)
                            && !cited_now.contains(&up)
                            && fits_first_at_least_as_well(self.verse_text(up), self.verse_text(verses[0]), text)
                        {
                            continue;
                        }
                    }
                }
                if verses.len() == 1 && self.rehears_namesake(verses[0], now) {
                    continue;
                }
                // Called in the same breath as the verse up: it waits for its reading (called.rs).
                if verses.len() == 1 && self.called_with_another(verses[0], text, now) {
                    self.wait_called(verses[0], now);
                    continue;
                }
                let sent = self.decide(Candidate::new(verses.clone(), Method::Direct, 1.0, Target::Screen), now);
                if sent == Target::Screen && verses.len() == 1 {
                    self.start_citation_check(verses[0], text, true, None, now);
                }
            } else {
                let top = verses[0];
                if self.t.interim_sent.contains(&top) {
                    continue;
                }
                // Another chapter of a book already up from this sentence: the
                // recogniser re-hearing it waits for the final. A second citation
                // of the same book (the first still in the sentence) goes up.
                let tr = self.r(top);
                let rehears = self.t.interim_sent.iter().any(|k| {
                    let kr = self.r(*k);
                    kr.book == tr.book && kr.chapter != tr.chapter && !cited_now.contains(k)
                });
                if rehears {
                    continue;
                }
                if verses.len() == 1 && self.rehears_namesake(top, now) {
                    continue;
                }
                if verses.len() == 1 && self.called_with_another(top, text, now) {
                    self.wait_called(top, now);
                    continue;
                }
                self.t.interim_sent.insert(top);
                let single = verses.len() == 1;
                let sent = self.decide(Candidate::new(verses.clone(), Method::Direct, 1.0, Target::Screen), now);
                if sent == Target::Screen && single {
                    self.start_citation_check(top, text, false, None, now);
                }
                // A range is in play as soon as it's up: its next verse, read
                // before the sentence ends, follows it.
                if sent == Target::Screen && !single {
                    self.set_range(verses, now);
                }
            }
        }
        true
    }

    /// A verse the chapter doesn't have: the chapter's verse that fits what was said (`true`: guessed), or that verse in a
    /// book that sounds like this one.
    fn nearest_verse(&self, book: Book, chapter: u32, verse: u32) -> (Vec<VerseId>, bool) {
        // Not for one-chapter books: there the chapter was never said, so the citation itself is unreliable.
        if self.k.shape.chapters(book) != 1 {
            if let Some(found) = self.pick_chapter_verse_by_idf(book, chapter, &self.t.last_words(RECENT_TEXT_WORDS)) {
                return (vec![found], true);
            }
        }
        let alike = self.k.books.sound_alikes(book).into_iter().find_map(|b| self.k.id(VerseRef::new(b, n16(chapter), n16(verse))));
        (alike.into_iter().collect(), false)
    }

    /// The passage just put up, called again with its chapter heard another way ("Isaiah chapter fifty three from verse one
    /// to four… Isaiah chapter three from verse one to four", 25 Dec 2026: Isaiah 3 went up, and "verse two" was then
    /// Isaiah 34's). It is offered, and the words read next decide. A chapter the first was only the end of (3, then 53)
    /// is the fuller hearing, and goes up.
    fn same_verses_called_again(&self, c: &Citation, now: u64) -> bool {
        let Verses::Span(from, to) = c.verses else { return false };
        let (Some(&first), Some(&last)) = (self.range.all.first(), self.range.all.last()) else { return false };
        let (a, b) = (self.r(first), self.r(last));
        !self.range.soft
            && self.range.current == Some(first)
            && now.saturating_sub(self.range.moved_at) < SAME_VERSES_AGAIN_MS
            && a.book == c.book
            && (u32::from(a.verse), u32::from(b.verse)) == (from, to)
            && a.chapter == b.chapter
            && u32::from(a.chapter) != c.chapter
            && !c.chapter.to_string().ends_with(&a.chapter.to_string())
    }

    /// The words heard just before this segment's, while speech ran on into it: where a
    /// citation split by a pause began ("…Daniel" | "chapter what? Chapter" | "six from verse
    /// three"), however the recogniser cut it — interim words a final dropped included
    /// (`detection-spec/08-word-buffer.md`). With when the last of them was heard.
    pub(crate) fn prev_words(&self) -> Option<(String, u64)> {
        let w = &self.t.words;
        let r = w.before(w.changed().start, JOIN_WORDS, self.t.segment_started, PREV_FINAL_JOIN_WINDOW_MS);
        let at = w.word(r.end.checked_sub(1)?)?.at;
        (!r.is_empty()).then(|| (w.text(r), at))
    }

    /// The citations a join found, ahead of the segment's own. Where the segment names no book, its own numbers had taken the
    /// book in play: the same numbers under the book just said replace them ("in Mark chapter" | "9 and verse 23" in a sermon
    /// on Luke put Luke 9:23 up, then Mark's 3 s later; sermon 1, 21 Dec 2026).
    fn with_joined(&self, added: Vec<Cite>, own: Vec<Cite>, names_book: bool) -> Vec<Cite> {
        let numbers = |c: &Citation| (c.chapter, first_verse(c), last_verse(c));
        let kept: Vec<Cite> = own.into_iter().filter(|r| names_book || !added.iter().any(|a| a.c.book != r.c.book && numbers(&a.c) == numbers(&r.c))).collect();
        added.into_iter().chain(kept).collect()
    }

    /// A chapter named with no verse that is already waiting for its verse (or just resolved): an
    /// interim named it, and the words before every later segment still hold it. Found again by a
    /// join it isn't a new citation — the chapter goes on waiting, retrying on the newest words
    /// ("Psalm sixty seven it" | "says let the people praise thee" | … | "thee then the earth shall
    /// yield" is 67:6).
    fn chapter_waiting(&self, c: &Citation) -> bool {
        let ch = n16(c.chapter);
        matches!(c.verses, Verses::Chapter)
            && (self.chapter_pending.as_ref().is_some_and(|p| p.book == c.book && p.chapter == ch) || self.chapter_resolved_for == Some((c.book, ch)))
    }

    /// Of those, the ones up to the last a final settled: their citations were handled with that
    /// final (a book only an interim heard, before numbers a later final settled, was joined to
    /// them then: "Jeremiah" | "17 verse seven to eight"). Words only an interim heard after the
    /// last settled one may hold one never acted on ("…John chapter three verse sixteen" | "for
    /// God so loved the world").
    fn prev_settled_words(&self) -> String {
        let w = &self.t.words;
        let r = w.before(w.changed().start, JOIN_WORDS, self.t.segment_started, PREV_FINAL_JOIN_WINDOW_MS);
        let end = (r.start..r.end).rev().find(|&i| w.word(i).is_some_and(|x| x.status == super::words::Status::Settled)).map_or(r.start, |i| i + 1);
        w.text(r.start..end)
    }

    /// "First John 4:4 … John 5:19": a preacher staying in a numbered book
    /// drops its number. A book named bare while its numbered sibling was just
    /// cited, and not itself in play, is that sibling (when it has the verse).
    fn prefer_cited_sibling(&self, refs: &mut [Cite], now: u64) {
        for r in refs.iter_mut() {
            let book = r.c.book;
            let siblings: Vec<Book> = Book::all()
                .filter(|s| s.name().split_once(' ').is_some_and(|(n, rest)| n.parse::<u8>().is_ok() && rest == book.name()))
                .collect();
            if siblings.is_empty() {
                continue;
            }
            let recent = |b: Book| self.sermon.iter().any(|c| c.named && c.book == b && now.saturating_sub(c.at) < SIBLING_CONTEXT_MS);
            if recent(book) || self.active(now).book == Some(book) {
                continue;
            }
            let Some(sibling) = siblings.into_iter().filter(|s| recent(*s)).max_by_key(|s| self.sermon.iter().filter(|c| c.book == *s).map(|c| c.at).max()) else { continue };
            let first = match r.c.verses {
                Verses::One(v) | Verses::Span(v, _) => v,
                _ => continue,
            };
            if self.k.id(VerseRef::new(sibling, n16(r.c.chapter), n16(first))).is_some() {
                r.c.book = sibling;
            }
        }
    }

    /// No citation: a bare book mention is context; a chapter waiting for its
    /// verse tries again with what's been said since.
    /// A text match of a verse the numbers just cited without a book fit:
    /// the quote names the book, and the citation goes up as said.
    /// A chapter and verse were just said without a book, and the text match is at other numbers.
    pub(crate) fn bare_numbers_disagree(&self, c: &Candidate, now: u64) -> bool {
        let Some(b) = self.cites.bare.filter(|b| now.saturating_sub(b.at) < BARE_CITATION_MS) else { return false };
        // Resolved: only the look-alike the quote first matched waits, not every other quote.
        if let Some(rival) = b.resolved {
            return c.verses.contains(&rival);
        }
        !c.verses.iter().map(|v| self.r(*v)).any(|r| r.chapter == b.chapter && (b.from..=b.to).contains(&r.verse))
    }

    /// `v` is at the chapter and verse just said without a book, not yet matched to one.
    pub(crate) fn at_bare_numbers(&self, v: VerseId, now: u64) -> bool {
        self.cites.bare.filter(|b| b.resolved.is_none() && now.saturating_sub(b.at) < BARE_CITATION_MS).is_some_and(|b| {
            let r = self.r(v);
            r.chapter == b.chapter && (b.from..=b.to).contains(&r.verse)
        })
    }

    pub(crate) fn bare_citation_quoted(&mut self, c: &Candidate, now: u64) -> Option<Candidate> {
        let b = self.cites.bare.filter(|b| now.saturating_sub(b.at) < BARE_CITATION_MS && b.resolved.is_none())?;
        // …or its twin: "chapter seven verse twenty two … unless the beast of the field multiply" is
        // Deuteronomy 7:22, though the words matched Exodus 23:29 first (Oyedepo, dev build).
        let with_twins: Vec<VerseId> = c.verses.iter().flat_map(|v| std::iter::once(*v).chain(self.k.lexicon.twins(*v).iter().map(|t| t.verse))).collect();
        let r = match with_twins.iter().map(|v| self.r(*v)).find(|r| r.chapter == b.chapter && (b.from..=b.to).contains(&r.verse)) {
            Some(r) => r,
            // …or the book whose verse at those numbers the speech clearly fits ("…little by little"
            // is Deuteronomy 7:22, not Exodus 23:29 it was matched to).
            None => {
                // Only the words the match was found in: half a minute of preaching fits some
                // verse 1:13 somewhere ("…sound teaching" → Habakkuk 1:13, Piper, dev build).
                let spoken = c.source.clone().unwrap_or_default();
                let said: HashSet<String> = super::evidence::evidence_words(&spoken);
                let mut rows: Vec<(VerseId, f32)> = Book::all()
                    .filter_map(|book| self.k.id(VerseRef::new(book, b.chapter, b.from)))
                    .map(|id| {
                        let w: f32 = super::evidence::meaningful_words(self.verse_text(id)).iter().filter(|w| said.contains(&super::evidence::stem_lite(w))).map(|w| self.k.lexicon.idf_of(w)).sum();
                        (id, w)
                    })
                    .collect();
                rows.sort_by(|x, y| y.1.total_cmp(&x.1));
                let (best, second) = (rows.first()?, rows.get(1).map_or(0.0, |r| r.1));
                if best.1 < BARE_FIT_MIN_IDF || best.1 < second * 2.0 {
                    return None;
                }
                self.r(best.0)
            }
        };
        self.bare_put_up(b, r.book, c.verses.first().copied(), c.method.wire(), now)
    }

    /// "verse N" whose chapter was said with it, its book unheard ("Titles one and verse two", for Titus): not verse N of the
    /// chapter in play.
    pub(crate) fn numbers_said_elsewhere(&self, p: &Partial, now: u64) -> bool {
        let Verses::One(n) = p.citation.verses else { return false };
        !p.chapter_given
            && self.cites.bare.is_some_and(|b| {
                now.saturating_sub(b.at) < BARE_CITATION_MS && b.resolved.is_none() && u32::from(b.from) == n && u32::from(b.chapter) != p.citation.chapter
            })
    }

    /// The numbers of a bare citation fit one book's verse by the words said right after them (the preacher's
    /// own wording, too loose for a quote match: "four verse four, who is in you is greater than the devils in the
    /// world" is 1 John 4:4, 19 Nov 2026): the same weight and margin as for a quote.
    pub(crate) fn bare_fit(&mut self, spoken: &str, now: u64) -> Option<Candidate> {
        let b = self.cites.bare.filter(|b| now.saturating_sub(b.at) < BARE_CITATION_MS && b.resolved.is_none())?;
        // Numbers only one book has name it: "eighty two verse six" is Psalm 82:6 (19 Nov 2026, the Core ML engine
        // never heard "Psalm", and "heaven say you are a God" shares too few words with "Ye are gods" to fit).
        let mut books = Book::all().filter(|&book| (b.from..=b.to).all(|n| self.k.id(VerseRef::new(book, b.chapter, n)).is_some()));
        if let (false, Some(book), None) = (b.under_a_book, books.next(), books.next()) {
            let shown = self.bare_put_up(b, book, None, "the only book with those numbers", now);
            // Fully named: nothing waits on these numbers (they went up again with the next citation, and held
            // every other quote for half a minute).
            self.cites.bare = None;
            return shown;
        }
        let ids: Vec<VerseId> = Book::all().filter_map(|book| self.k.id(VerseRef::new(book, b.chapter, b.from))).collect();
        let (best, second) = match self.fit_words(&ids, spoken) {
            Ok(best) => best,
            Err(Some((best, w, second))) => {
                self.note(|e| format!("{}:{} without a book: the words after it fit {} at {w:.1}, the next at {second:.1}: not enough to name the book", b.chapter, b.from, e.label(best)));
                return None;
            }
            Err(None) => return None,
        };
        let _ = second;
        let book = self.r(best).book;
        self.bare_put_up(b, book, Some(best), "the words after the numbers", now)
    }

    /// Which of `ids` the words in `spoken` pick, by the weight of each verse's distinct words said: the best
    /// and the next best weight. Err with them when the pick isn't clear enough to send.
    fn fit_words(&self, ids: &[VerseId], spoken: &str) -> Result<(VerseId, f32), Option<(VerseId, f32, f32)>> {
        let said: HashSet<String> = super::evidence::evidence_words(spoken);
        // Each distinct word of a verse counts once: "world" and "God" twice over made James 4:4 fit a sentence about
        // the church and the world.
        let mut rows: Vec<(VerseId, f32, usize)> = ids
            .iter()
            .map(|&id| {
                let mut seen = HashSet::new();
                let (mut w, mut n) = (0.0_f32, 0);
                for word in super::evidence::meaningful_words(self.verse_text(id)) {
                    let stem = super::evidence::stem_lite(&word);
                    if said.contains(&stem) && seen.insert(stem) {
                        w += self.k.lexicon.idf_of(&word);
                        n += 1;
                    }
                }
                (id, w, n)
            })
            .collect();
        rows.sort_by(|x, y| y.1.total_cmp(&x.1));
        let Some(&(best, w, n)) = rows.first() else { return Err(None) };
        let second = rows.get(1).map_or(0.0, |r| r.1);
        // Clear of every other: two of its words are enough ("greater" and "world" are all "who is in you is greater
        // than the devils in the world" shares with 1 John 4:4, 9.9 against 3.2; 21:01 run, 24 Nov 2026).
        let clear = n >= 2 && w >= BARE_FIT_MIN_IDF && w >= second * BARE_FIT_CLEAR_MARGIN;
        if !clear && (n < BARE_FIT_ALONE_MIN_WORDS || w < BARE_FIT_ALONE_MIN_IDF || w < second * BARE_FIT_ALONE_MARGIN) {
            return Err(Some((best, w, second)));
        }
        Ok((best, second))
    }

    /// A book named just before "verse N" with no chapter between ("Philippians over verse ten"), another book than the
    /// reading in play: the verse waits for the words said next to pick its chapter. True when it does.
    pub(crate) fn book_named_without_chapter(&mut self, text: &str, now: u64) -> bool {
        let w = tokens(text);
        let Some(i) = w.iter().rposition(|t| t == "verse" || t == "verses") else { return false };
        let refs: Vec<&str> = w.iter().map(String::as_str).collect();
        let Some(n) = super::super::reference::numbers::consume_number(&refs, i + 1, Some(176)) else { return false };
        let before = w[i.saturating_sub(3)..i].join(" ");
        let Some(&book) = book_mentions(&before, self.k.books, self.cfg.lang).last() else { return false };
        // A number between the book and "verse" is its chapter: an ordinary citation.
        if w[i.saturating_sub(3)..i].iter().any(|t| t.chars().all(|c| c.is_ascii_digit())) || self.verse_call_context(now).book == Some(book) {
            return false;
        }
        let verse = n16(n.value as u32);
        if !self.cites.book_verse.is_some_and(|b| b.book == book && b.verse == verse && now.saturating_sub(b.at) < BARE_CITATION_MS) {
            let after = w.len().saturating_sub(i + 1 + n.consumed) as u64;
            let words_from = self.t.words.end().saturating_sub(after).max(self.t.words.start());
            self.cites.book_verse = Some(BookVerse { book, verse, at: now, words_from });
            self.note(|_| format!("{} verse {verse} named without its chapter: waiting for the words that follow", book.name()));
        }
        self.try_book_verse(now);
        true
    }

    /// The words said since a book's "verse N" pick its chapter.
    /// A citation whose book wasn't sure (the readings offered): the words read since pick the one they quote.
    pub(crate) fn try_unsure_book(&mut self, now: u64) {
        let Some(u) = self.cites.unsure_book.clone().filter(|u| now.saturating_sub(u.at) < BARE_CITATION_MS && u.verses.len() > 1) else {
            self.cites.unsure_book = None;
            return;
        };
        let since = self.t.words.text(u.words_from..self.t.words.end());
        // "Timothy three sixteen" | "second Timothy": the book said in full settles it.
        let named = book_mentions(&since, self.k.books, self.cfg.lang);
        if let [v] = u.verses.iter().copied().filter(|&v| named.contains(&self.r(v).book)).collect::<Vec<_>>()[..] {
            self.send_settled_book(v, u.words_from, now);
            return;
        }
        let quote = tokens(&since).into_iter().take(BARE_FIT_WORDS).collect::<Vec<_>>().join(" ");
        if quote.split_whitespace().count() < BARE_FIT_ALONE_MIN_WORDS {
            return;
        }
        // One of them was cited, so the bar is the readings' own words: two or more of one's heard, none of any other's.
        let heard = super::evidence::evidence_words(&quote);
        let words: Vec<HashSet<String>> = u.verses.iter().map(|&v| super::evidence::evidence_words(self.verse_text(v))).collect();
        let own_heard: Vec<usize> = (0..words.len())
            .map(|i| words[i].iter().filter(|w| heard.contains(*w) && words.iter().enumerate().all(|(j, o)| j == i || !o.contains(*w))).count())
            .collect();
        let Some(i) = (0..own_heard.len()).find(|&i| own_heard[i] >= 2 && own_heard.iter().enumerate().all(|(j, &n)| j == i || n == 0)) else { return };
        self.send_settled_book(u.verses[i], u.words_from, now);
    }

    /// The one book of an unsure citation (try_unsure_book): its verse goes up.
    fn send_settled_book(&mut self, v: VerseId, words_from: u64, now: u64) {
        self.cites.unsure_book = None;
        // Already up by the quote itself.
        if self.screen.up_verse() == Some(v) {
            return;
        }
        let r = self.r(v);
        self.note(|_| format!("the words after the citation settle {} {}:{}, its book unsure", r.book.name(), r.chapter, r.verse));
        self.set_soft_range(v, now);
        self.note_cited(r.book, Some(r.chapter), Some(r.verse), true, now);
        self.reading.update(r.book, Some(r.chapter as u32), now);
        self.decide(Candidate::new(vec![v], Method::Direct, 1.0, Target::Screen).said_from(words_from), now);
    }

    pub(crate) fn try_book_verse(&mut self, now: u64) {
        let Some(b) = self.cites.book_verse.filter(|b| now.saturating_sub(b.at) < BARE_CITATION_MS) else { return };
        let quote = tokens(&self.t.words.text(b.words_from..self.t.words.end())).into_iter().take(BARE_FIT_WORDS).collect::<Vec<_>>().join(" ");
        if quote.split_whitespace().count() < BARE_FIT_ALONE_MIN_WORDS {
            return;
        }
        let ids: Vec<VerseId> = (1..=self.k.corpus.chapter_count(b.book)).filter_map(|c| self.k.id(VerseRef::new(b.book, c, b.verse))).collect();
        let Ok((v, _)) = self.fit_words(&ids, &quote) else { return };
        self.cites.book_verse = None;
        let r = self.r(v);
        self.note(|_| format!("the words after the verse number quote {} {}:{}, named without its chapter", r.book.name(), r.chapter, r.verse));
        self.set_soft_range(v, now);
        self.note_cited(r.book, Some(r.chapter), Some(r.verse), true, now);
        self.reading.update(r.book, Some(r.chapter as u32), now);
        self.decide(Candidate::new(vec![v], Method::Direct, 1.0, Target::Screen).said_from(b.words_from), now);
    }

    /// Puts up the verses at a bare citation's numbers in `book`.
    fn bare_put_up(&mut self, b: BareCitation, book: Book, matched: Option<VerseId>, how: &str, now: u64) -> Option<Candidate> {
        let verses: Vec<VerseId> = (b.from..=b.to).filter_map(|n| self.k.id(VerseRef::new(book, b.chapter, n))).collect();
        if verses.is_empty() {
            return None;
        }
        // Kept while fresh: Exodus 23:29 came straight back over Deuteronomy 7:22 once it was gone.
        if let Some(b) = self.cites.bare.as_mut() {
            b.resolved = matched;
        }
        self.note(|_| format!("{how} quotes {} {}:{}–{}, cited without its book", book.name(), b.chapter, b.from, b.to));
        if verses.len() > 1 {
            self.set_range(verses.clone(), now);
        } else {
            self.set_soft_range(verses[0], now);   // the next verses held in case they're read on
        }
        self.note_cited(book, Some(b.chapter), Some(b.from), true, now);
        self.reading.update(book, Some(b.chapter as u32), now);
        Some(Candidate::new(verses, Method::Direct, 1.0, Target::Screen).said_from(b.words_from))
    }

    /// Numbers said without a book still waiting: tried again on every word said since them, up to the quote's
    /// length. Also before a final's own citations go up, so the verse goes up in the order said.
    /// `counts`: a final's try, of which there are `BARE_FIT_TRIES`; the words in progress are tried as they come
    /// ("…two verse ten in my name Jesus" | "every knee shall do what" waited for the next final, 14 s, and went up
    /// after the citation that followed it, dev build 24 Nov 2026).
    pub(crate) fn retry_bare_fit(&mut self, now: u64, counts: bool) {
        let Some(b) = self.cites.bare.filter(|b| b.resolved.is_none() && b.fit_tries < BARE_FIT_TRIES && now.saturating_sub(b.at) < BARE_CITATION_MS) else { return };
        // Another citation went up since the numbers: the preacher moved on, and these going up now would go back.
        if self.screen.last_citation_at > b.at {
            self.cites.bare = None;
            return;
        }
        // The numbers came at the end of a sentence, or the recogniser split the quote off: every word said
        // since the numbers, up to the quote's length. "…four verse four says who" | "is in you is greater
        // than the devils in the world" was tried on "says who", then on a later sentence about something
        // else (Mac engine, dev build, 24 Nov 2026).
        let quote = tokens(&self.t.words.text(b.words_from..self.t.words.end())).into_iter().take(BARE_FIT_WORDS).collect::<Vec<_>>().join(" ");
        if quote.split_whitespace().count() >= BARE_FIT_MIN_WORDS {
            if counts {
                if let Some(b) = self.cites.bare.as_mut() { b.fit_tries += 1; }
            }
            if let Some(cited) = self.bare_fit(&quote, now) {
                self.decide(cited, now);
            }
        }
    }

    fn no_citation(&mut self, text: &str, is_final: bool, now: u64) -> bool {
        if is_final {
            // Split over two finals: "chapter seven verse" | "twenty two is" (Oyedepo, dev build).
            let prev = self.t.finals.len().checked_sub(2).and_then(|i| self.t.finals.get(i)).filter(|f| now.saturating_sub(f.at) < PREV_FINAL_JOIN_WINDOW_MS && bare_citation(&f.text).is_none());
            let found = bare_citation_at(text).or_else(|| prev.and_then(|p| bare_citation_at(&format!("{} {text}", p.text))));
            // Said just after a book that has them ("ecclesiastes eleven and verse" | "seven"), they are that book's, not
            // numbers without one (Isaiah 11:7 went up over Ecclesiastes 11:7, 20 Dec 2026 replayed).
            let named = book_mentions(&prev.map_or_else(|| text.to_string(), |p| format!("{} {text}", p.text)), self.k.books, self.cfg.lang);
            let found = found.filter(|((chapter, from, _), _)| !named.iter().any(|&b| self.k.id(VerseRef::new(b, *chapter, *from)).is_some()));
            if let Some(((chapter, from, to), after)) = found {
                let words_from = self.t.words.end().saturating_sub(tokens(&after).len() as u64).max(self.t.words.start());
                self.cites.bare = Some(BareCitation { chapter, from, to, at: now, resolved: None, fit_tries: 0, words_from, under_a_book: !named.is_empty() });
                self.note(|_| format!("chapter {chapter} verses {from}–{to} cited without a book"));
                // The quote is the rest of the sentence the numbers are in.
                let quote = text.split(['.', '?', '!']).find_map(|sentence| bare_citation_at(sentence).map(|(_, a)| a)).unwrap_or(after);
                if let Some(cited) = self.bare_fit(&quote, now) {
                    self.decide(cited, now);
                }
            } else {
                self.retry_bare_fit(now, true);
            }
            self.try_book_verse(now);
            self.try_unsure_book(now);
        } else if let Some(((chapter, from, to), after)) = bare_citation_at(text).filter(|(_, after)| !after.trim().is_empty()) {
            // The live words too: the Mac engine can run a sentence on for a minute, and "[Philippians, misheard] two
            // verse ten … every knee" waited for its final until Jeremiah 17 was up (dev build, 24 Nov 2026). Once per
            // numbers; the words after them are tried as they come (retry_bare_fit).
            let fresh = self.cites.bare.is_some_and(|b| (b.chapter, b.from, b.to) == (chapter, from, to) && now.saturating_sub(b.at) < BARE_CITATION_MS);
            let words_from = self.t.words.end().saturating_sub(tokens(&after).len() as u64).max(self.t.words.start());
            // A book named just before the numbers (the sentence before, the recogniser's cut between): its citation,
            // not numbers without a book. "…in Revelations chapter" | "five verse twenty" held Revelation 5:12 read
            // next for half a minute (church PC, 22 Nov 2026).
            let lead = self.t.words.text(words_from.saturating_sub(12).max(self.t.words.start())..words_from);
            let lead: Vec<String> = tokens(&lead);
            let named_before = !book_mentions(&lead[lead.len().saturating_sub(8)..].join(" "), self.k.books, self.cfg.lang).is_empty();
            if !fresh && !named_before {
                self.cites.bare = Some(BareCitation { chapter, from, to, at: now, resolved: None, fit_tries: 0, words_from, under_a_book: false });
                self.note(|_| format!("chapter {chapter} verses {from}–{to} cited without a book (live words)"));
                self.retry_bare_fit(now, false);
            }
        }
        let books = book_mentions(text, self.k.books, self.cfg.lang);
        if let Some(&book) = books.last() {
            let a = self.active(now);
            // A book mentioned in passing doesn't wipe an active chapter; an announced one does.
            if a.book == Some(book) || a.chapter.is_none() || book_is_announced(&tokens(text), book) {
                self.reading.update(book, None, now);
            }
        }
        let Some(pending) = self.chapter_pending.clone() else { return false };
        // Past three minutes only a verse number called out resolves it (verse_call_context), not
        // a verse picked from the words said.
        if now.saturating_sub(pending.at) > super::core::CHAPTER_NAMED_WAITS_MS {
            return false;
        }
        let a = self.verse_call_context(now);
        // Named after the verse now up, it is the newer call: the words that follow pick its verse
        // ("In Romans 10, whosoever call upon the name of Jesus shall be saved" with Matthew 11:28 up
        // is Romans 10:13; it waited, and went up 12 s late over Deuteronomy, 13 Nov 2026).
        let named_since_up = self.screen.up.is_none_or(|(_, at)| pending.at > at);
        if !named_since_up && (a.book != Some(pending.book) || a.chapter != Some(pending.chapter as u32)) {
            self.note(|_| format!("chapter {} of {} is waiting, but the reading context moved on", pending.chapter, pending.book.name()));
            return false;
        }
        let since = self.t.words.text(pending.from..self.t.words.end());
        // The chapter named, and the reading starts at verse 1 word for word ("Psalm one forty nine…
        // Praise ye the LORD. Sing…"): its first words in order are enough, as they are for reading on
        // (ranges.rs advance_range_on_next_opening); its rarer words came five seconds in.
        if let Some(first) = self.k.id(VerseRef::new(pending.book, pending.chapter, 1)) {
            let opening: Vec<String> = super::evidence::plain_tokens(self.verse_text(first)).into_iter().take(VERSE_ONE_OPENING_WORDS).collect();
            let after = super::evidence::plain_tokens(&text_after_book_mention(&since, pending.book, pending.chapter as u32));
            if opening.len() == VERSE_ONE_OPENING_WORDS && after.windows(VERSE_ONE_OPENING_WORDS).take(VERSE_ONE_LOOKAHEAD).any(|w| w == &opening[..]) {
                return self.send_chapter_keyword(pending.book, pending.chapter as u32, first, true, now);
            }
        }
        if self.send_quoted(pending.book, pending.chapter, &since, now) {
            return true;
        }
        if !is_final {
            let found = self.chapter_callout(pending.book, pending.chapter as u32, &since);
            return found.is_some_and(|v| self.send_chapter_keyword(pending.book, pending.chapter as u32, v, true, now));
        }
        // Another passage named and put up since: what is said now is about that one, and everyday words don't pick a verse here.
        let active = self.active(now);
        if !named_since_up && active.chapter.is_some() && (active.book, active.chapter) != (Some(pending.book), Some(u32::from(pending.chapter))) {
            self.note(|_| format!("chapter {} of {} is waiting, but another passage is being read", pending.chapter, pending.book.name()));
            return false;
        }
        let accumulated = last_n_words(&since, CHAPTER_PENDING_TEXT_MAX_WORDS);
        match self.chapter_by_keywords(pending.book, pending.chapter as u32, &accumulated) {
            Some((v, explicit)) => self.send_chapter_keyword(pending.book, pending.chapter as u32, v, explicit, now),
            None => {
                // Earlier words keep favouring the verse they were said about; the newest alone may name another.
                // Only words said since the chapter was named: a final can arrive late with words from before
                // it. "…like a tree planted by the rivers… you will never" came after "Psalm one twent[y five]"
                // was heard, and put Psalm 1:3 up on words said of Jeremiah 17:8, the verse up (dev build,
                // 24 Nov 2026).
                let newest = text_after_book_mention(text, pending.book, pending.chapter as u32);
                let (heard, said) = (super::evidence::plain_tokens(&since), super::evidence::plain_tokens(&newest));
                if said.is_empty() || !heard.ends_with(&said) {
                    self.note(|_| format!("chapter {} of {} still waiting; no verse stands out from «{accumulated}»", pending.chapter, pending.book.name()));
                    return false;
                }
                let latest = format!("{} {} {newest}", pending.book.name(), pending.chapter);
                if let Some((v, explicit)) = self.chapter_by_keywords(pending.book, pending.chapter as u32, &latest) {
                    return self.send_chapter_keyword(pending.book, pending.chapter as u32, v, explicit, now);
                }
                self.note(|_| format!("chapter {} of {} still waiting; no verse stands out from «{accumulated}»", pending.chapter, pending.book.name()));
                false
            }
        }
    }

    /// "Book chapter N" with no verse: the words that follow choose the verse.
    fn chapter_named(&mut self, book: Book, chapter: u32, unresolved: bool, text: &str, is_final: bool, now: u64) {
        let ch = n16(chapter);
        if !unresolved && self.back_to_chapter(book, ch, text, is_final, now) {
            return;
        }
        // Re-parsed after it was resolved a moment ago.
        if self.chapter_resolved_for == Some((book, ch)) {
            return;
        }
        // The verse up read aloud, not a chapter named: "Fear not, Daniel: for from the first day" is
        // Daniel 10:12's own "Daniel, for", heard as "Daniel four"; that chapter then waited for minutes.
        if self.reads_as_number_in_verse_up(book, text) {
            return;
        }
        // The chapter on screen named again: the preacher pointing at what's up.
        if let Some((up, at)) = self.screen.up {
            let u = self.r(up);
            if u.book == book && u.chapter == ch && now.saturating_sub(at) < SAME_BOOK_WINDOW_MS {
                // Only that chapter's own wait ends: Romans 8 announced keeps waiting through
                // "…that is Matthew eleven" said of the Matthew 11:28 on screen.
                if self.chapter_pending.as_ref().is_some_and(|p| (p.book, p.chapter) == (book, ch)) {
                    self.chapter_pending = None;
                }
                return;
            }
        }
        if unresolved {
            return;
        }
        if !is_final {
            // Speech in progress: only a verse number called out on its own.
            if let Some(v) = self.chapter_callout(book, chapter, text) {
                self.send_chapter_keyword(book, chapter, v, true, now);
                return;
            }
            // The reference can end an interim and be missing from the final that follows
            // ("Psalm sixty seven it" | "says let the people praise thee…", live log 2026-10-26),
            // so the chapter waits from here, not only from a final that repeats it.
            let waiting = self.chapter_pending.as_ref().is_some_and(|p| p.book == book && p.chapter == ch);
            // …but an unfinished "Matthew eleven" (of "Matthew eleven twenty eight") doesn't replace
            // another chapter already waiting: the final says whether it was a chapter or a verse.
            let other_waiting = self.chapter_pending.as_ref().is_some_and(|p| (p.book, p.chapter) != (book, ch) && now.saturating_sub(p.at) < super::core::CHAPTER_NAMED_WAITS_MS);
            if !waiting && !other_waiting && self.chapter_resolved_for != Some((book, ch)) {
                self.chapter_pending = Some(ChapterPending { book, chapter: ch, from: self.said_at(book, text), at: now });
            }
            self.send_quoted(book, ch, text, now);
            return;
        }
        if self.send_quoted(book, ch, text, now) {
            return;
        }
        if let Some((v, explicit)) = self.chapter_by_keywords(book, chapter, text) {
            if self.send_chapter_keyword(book, chapter, v, explicit, now) {
                return;
            }
        }
        if self.chapter_resolved_for != Some((book, ch)) {
            self.note(|_| format!("chapter {ch} of {} named without a verse: waiting for the words that follow", book.name()));
            self.chapter_pending = Some(ChapterPending { book, chapter: ch, from: self.said_at(book, text), at: now });
        }
    }

    /// `text` says `book` and then a word that only sounds like a number ("for"), as the verse on screen does.
    fn reads_as_number_in_verse_up(&self, book: Book, text: &str) -> bool {
        let Some(up) = self.screen.up_verse() else { return false };
        let name = book.name().to_lowercase();
        let last = name.split(' ').next_back().unwrap_or("");
        let after = |t: &str| -> Vec<String> { super::evidence::plain_tokens(t).windows(2).filter(|w| w[0] == last).map(|w| w[1].clone()).collect() };
        let Some(said) = after(text).pop().filter(|w| matches!(w.as_str(), "for" | "won" | "too" | "ate")) else { return false };
        self.verse_wordings(up).iter().any(|v| after(v).contains(&said))
    }

    /// Where in the word buffer `text` (the newest words) names `book`: its last mention, else
    /// where `text` begins.
    pub(crate) fn said_at(&self, book: Book, text: &str) -> u64 {
        let w = &self.t.words;
        let n = text.split_whitespace().count() as u64;
        let begins = w.end().saturating_sub(n).max(w.start());
        let last = book.name().to_lowercase().split(' ').next_back().unwrap_or("").to_string();
        let stem = last.strip_suffix('s').unwrap_or(&last).to_string();
        let lookback = w.end().saturating_sub(n + 8).max(w.start());
        (lookback..w.end()).rev().find(|&i| w.word(i).is_some_and(|x| tokens(&x.text).first().is_some_and(|t| *t == last || *t == stem || *t == format!("{stem}s")))).unwrap_or(begins)
    }

    /// `explicit`: the verse number was called out ("…Matthew 11, say, come to me. 28, …"),
    /// or the words read after the chapter chose it; otherwise offered, not sent.
    pub(crate) fn send_chapter_keyword(&mut self, book: Book, chapter: u32, v: VerseId, explicit: bool, now: u64) -> bool {
        let mut candidate = Candidate::new(vec![v], Method::ChapterKeyword, DIRECT_PARTIAL_SCORE, Target::Screen);
        if !explicit {
            candidate = candidate.held(Hold::ChapterPickUnsure);
        }
        if self.decide(candidate, now) != Target::Screen {
            return false;
        }
        let ch = n16(chapter);
        self.chapter_resolved_for = Some((book, ch));
        self.chapter_pending = None;
        self.screen.last_citation_at = now;
        let verse = self.r(v).verse;
        self.note_cited(book, Some(ch), Some(verse), true, now);
        true
    }

    /// The named chapter's verse quoted in what followed it (QUOTE_WINDOW), sent: the last one quoted
    /// ("let the people praise thee… then the earth shall yield" is read up to Psalm 67:6). A verse
    /// worded like another (67:3 and 67:5) counts only beside another quoted verse; on its own the
    /// refrain rules place it.
    fn send_quoted(&mut self, book: Book, chapter: u16, text: &str, now: u64) -> bool {
        let quoted = self.quoted_in_chapter(book, chapter, &text_after_book_mention(text, book, chapter as u32));
        let Some(&last) = quoted.last() else { return false };
        let alike = |a: VerseId, b: VerseId| self.verse_text(a) == self.verse_text(b);
        let refrain = self.k.corpus.verse_count(book, chapter).is_some_and(|n| {
            (1..=n).filter_map(|i| self.k.id(VerseRef::new(book, chapter, i))).any(|o| o != last && alike(o, last))
        });
        let beside = quoted.iter().any(|q| !alike(*q, last) && self.r(*q).verse.abs_diff(self.r(last).verse) == 1);
        if refrain && !beside {
            return false;
        }
        let n = self.r(last).verse;
        self.note(|_| format!("{} {chapter}:{n} quoted", book.name()));
        if self.decide(Candidate::new(vec![last], Method::ChapterKeyword, DIRECT_PARTIAL_SCORE, Target::Screen), now) != Target::Screen {
            return false;
        }
        self.chapter_resolved_for = Some((book, chapter));
        self.chapter_pending = None;
        self.screen.last_citation_at = now;
        self.note_called(last);
        // The chapter was cited, not the verse: a verse quoted isn't one named, which would make it
        // win over its twin read next (1 John 5:7 kept over 5:8, Oyedepo replay).
        self.note_cited(book, Some(chapter), None, true, now);
        true
    }

    /// The verses of a chapter whose words `said` quotes in order, in the order said. Words several
    /// verses share pick none: "fear not, be strong, be of courage" fits Deuteronomy 31:6, 7 and 23,
    /// and "the word and the blood" nearly fits both 1 John 5:7 and 5:8.
    fn quoted_in_chapter(&self, book: Book, chapter: u16, said: &str) -> Vec<VerseId> {
        let said = super::evidence::plain_tokens(said);
        if said.len() < QUOTE_WINDOW {
            return Vec::new();
        }
        let windows: Vec<&[String]> = said.windows(QUOTE_WINDOW).collect();
        // Each window: the verses it quotes.
        let mut fits: Vec<Vec<VerseId>> = vec![Vec::new(); windows.len()];
        // …and the verses it comes close to: a window nearly as good for another verse is shared words.
        let mut near: Vec<Vec<VerseId>> = vec![Vec::new(); windows.len()];
        // Each window's meaningful words and their weight, worked out once (this runs on every
        // interim while a chapter waits for its verse, over every verse and wording of it).
        let weighed: Vec<Vec<(String, f32)>> = windows.iter()
            .map(|w| super::evidence::meaningful_words(&w.join(" ")).into_iter().map(|m| (m.to_lowercase(), self.k.lexicon.idf_of(&m))).collect())
            .collect();
        for n in 1..=self.k.corpus.verse_count(book, chapter).unwrap_or(0) {
            let Some(id) = self.k.id(VerseRef::new(book, chapter, n)) else { continue };
            let wordings: Vec<Vec<String>> = self.verse_wordings(id).into_iter().map(super::evidence::plain_tokens).collect();
            for (i, w) in windows.iter().enumerate() {
                // Two of the verse's own words at least, rare enough together: one word and
                // everyday ones ("while you are turning remember that", NLT Romans 8:9) isn't a quote.
                let rare = |verse: &Vec<String>| {
                    let own = weighed[i].iter().filter(|(m, _)| verse.contains(m));
                    let (strong, sum) = own.fold((0, 0.0f32), |(c, s), (_, idf)| (c + usize::from(*idf >= QUOTE_WORD_MIN_IDF), s + idf));
                    strong >= 2 && sum >= QUOTE_MIN_IDF
                };
                // Quoted (in order) and close (one word short): "the earth shall" is in 67:7 too,
                // but not "yield": a rival shares the rare words.
                let (mut close, mut quotes) = (false, false);
                for verse in &wordings {
                    let k = in_order(w, verse);
                    if k + 1 >= QUOTE_IN_ORDER && rare(verse) {
                        close = true;
                        quotes |= k >= QUOTE_IN_ORDER;
                    }
                    if close && quotes {
                        break;
                    }
                }
                if close {
                    near[i].push(id);
                }
                if quotes {
                    fits[i].push(id);
                }
            }
        }
        let mut out: Vec<VerseId> = Vec::new();
        for (f, close) in fits.into_iter().zip(near) {
            let one_wording = close.iter().all(|v| f.first().is_some_and(|f0| self.verse_text(*v) == self.verse_text(*f0)));
            if !f.is_empty() && one_wording {
                for v in f {
                    if !out.contains(&v) {
                        out.push(v);
                    }
                }
            }
        }
        out
    }

    /// "In Matthew 11, say, come to me. 28, all you…": a verse number called
    /// out on its own after the chapter.
    pub(crate) fn chapter_callout(&self, book: Book, chapter: u32, text: &str) -> Option<VerseId> {
        let after = text_after_book_mention(text, book, chapter);
        let scan = after.split_whitespace().take(40).collect::<Vec<_>>().join(" ");
        static CALLOUT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| re(r"(?:^|[.!?;,]\s+)(\d{1,3})\s*[,.](?:\s|$)"));
        for cap in CALLOUT.captures_iter(&scan) {
            let n: u32 = cap[1].parse().ok()?;
            if n == chapter {
                continue;
            }
            if let Some(id) = self.k.id(VerseRef::new(book, n16(chapter), n16(n))) {
                return Some(id);
            }
        }
        None
    }

    /// The verse, and whether it may go up: its number was called out, or the
    /// words said after the chapter pick it on their own. A pick that leans on
    /// words from before the chapter ("…the sky became black … First Kings 18
    /// and | 46") is only offered: the verse number may still be coming.
    pub(crate) fn chapter_by_keywords(&self, book: Book, chapter: u32, text: &str) -> Option<(VerseId, bool)> {
        if let Some(v) = self.chapter_callout(book, chapter, text) {
            return Some((v, true));
        }
        // Only the words just before the chapter count with those after it: a minute of talk before
        // "…go to Ezekiel twelve, are you ready" added up for 12:23 on its own (live 2026-10-28).
        let after = text_after_book_mention(text, book, chapter);
        let before: Vec<&str> = text[..text.len() - after.len()].split_whitespace().collect();
        let near = format!("{} {after}", before[before.len().saturating_sub(CHAPTER_PICK_BEFORE_WORDS)..].join(" "));
        let v = self.pick_chapter_verse_by_idf(book, chapter, &near)?;
        // …and among those words one that identifies the verse: "then this script, this verse
        // should strike you. He said, but the chief priest" adds up for John 11:40 on everyday
        // words alone (dev build 2026-10-20) — that is offered, not sent.
        // The word as said must be rare too: "they call him" shares a stem with "calleth", rare only
        // because it is archaic (John 11:28 sent, dev build 2026-10-20).
        if self.pick_chapter_verse_by_idf(book, chapter, &after) != Some(v) {
            return Some((v, false));
        }
        let said: HashMap<String, f32> = super::evidence::meaningful_words(&after).iter().map(|w| (super::evidence::stem_lite(w), self.k.lexicon.idf_of(w))).collect();
        // …and one the chapter's other verses don't share: "Pharisees" is in four verses of Luke 5,
        // "parables" in six of Matthew 13 (MacArthur, dev build).
        let chapter_words: Vec<HashSet<String>> = (1..=self.k.corpus.verse_count(book, n16(chapter)).unwrap_or(0))
            .filter_map(|n| self.k.id(VerseRef::new(book, n16(chapter), n)))
            .filter(|id| *id != v)
            .map(|id| super::evidence::meaningful_words(&self.every_wording(id)).iter().map(|w| super::evidence::stem_lite(w)).collect())
            .collect();
        // In every wording loaded: "Proverbs eighteen … run to me and they are safe" is 18:10 in the BSB and NIV
        // ("the righteous run to it"); the KJV's "runneth" left it only offered (dev build, 24 Nov 2026).
        let identifying = super::evidence::meaningful_words(&self.every_wording(v)).iter().any(|w| {
            let idf = self.k.lexicon.idf_of(w);
            let stem = super::evidence::stem_lite(w);
            let elsewhere = chapter_words.iter().filter(|ws| ws.contains(&stem)).count();
            elsewhere <= CHAPTER_PICK_WORD_MAX_OTHERS
                && said.get(&stem).is_some_and(|&spoken| (if spoken > 0.0 { idf.min(spoken) } else { idf }) >= CHAPTER_PICK_SEND_MIN_IDF)
        });
        Some((v, identifying))
    }

    /// A verse in the KJV and every other wording loaded, one after another.
    pub(crate) fn every_wording(&self, v: VerseId) -> String {
        std::iter::once(self.match_text(v)).chain(self.k.lexicon.others().iter().filter_map(|o| o.text(v)).map(str::to_string)).collect::<Vec<_>>().join(" ")
    }

    /// The chapter's verse sharing clearly the most identifying words with `text`.
    pub(crate) fn pick_chapter_verse_by_idf(&self, book: Book, chapter: u32, text: &str) -> Option<VerseId> {
        use super::ranges::{CHAPTER_KEYWORD_MIN_IDF, CHAPTER_KEYWORD_MIN_MARGIN};
        let rows = self.score_chapter_all(book, n16(chapter), text);
        // A verse worded exactly like the best one (Psalm 67:3 and 67:5) is the same answer, not a rival.
        let best = rows.first()?;
        let second = rows.iter().skip(1).find(|r| self.verse_text(r.0) != self.verse_text(best.0)).map_or(0.0, |r| r.1);
        (best.1 >= CHAPTER_KEYWORD_MIN_IDF && best.1 - second >= CHAPTER_KEYWORD_MIN_MARGIN).then_some(best.0)
    }

    /// A stem with several books ("Timothy"): the ordinal said just before it,
    /// else the book being read, else the last citation's book; otherwise every
    /// reading stays open.
    fn resolve_ambiguous(&self, cites: Vec<Citation>, now: u64) -> Vec<Cite> {
        let mut out = Vec::new();
        for c in cites {
            let mut c = self.prefer_numbered_variant(c, now);
            if c.alternatives.is_empty() {
                out.push(Cite { c, unresolved: false });
                continue;
            }
            let mut group: Vec<Book> = std::iter::once(c.book).chain(c.alternatives.iter().copied()).collect();
            // The books that have this chapter and verse: "the Apostle Peter, chapter five and verse eight" is 1 Peter 5:8,
            // since 2 Peter has three chapters (church PC dev run, 26 Nov 2026). One book left settles it; several shrink the
            // offer to those.
            let verse = first_verse(&c);
            let exists = |b: &Book| self.k.corpus.verse_count(*b, c.chapter as u16).is_some_and(|n| verse.is_none_or(|v| v >= 1 && v <= n as u32));
            let real: Vec<Book> = group.iter().copied().filter(exists).collect();
            // Only among books that share the name word ("Peter": 1 and 2 Peter). A book that merely sounds like the one heard
            // (James for Joshua) is still a guess, offered and not sent (audit_wrong_sends).
            let name_word = |b: &Book| b.name().to_lowercase().split(' ').next_back().unwrap_or("").to_string();
            let numbered_siblings = group.iter().all(|b| name_word(b) == name_word(&group[0]));
            if !numbered_siblings {
                // fall through to the sound-alike handling below
            } else if let [only] = real.as_slice() {
                c.book = *only;
                c.alternatives.clear();
                out.push(Cite { c, unresolved: false });
                continue;
            }
            if numbered_siblings && !real.is_empty() && real.len() < group.len() {
                group = real;
            }
            let word = c.book.name().to_lowercase().split(' ').next_back().unwrap_or("").to_string();
            let said = self.ordinal_said_before(&word, c.chapter);
            let ordinal = said.and_then(|n| group.iter().copied().find(|b| b.name().starts_with(&format!("{n} "))));
            // A number was said before the book, but no book of that number has this chapter ("third
            // John five verse nineteen": 3 John has one chapter): it was still a numbered book, never the
            // plain one. The one numbered book that has it is meant; with several, each is offered. The
            // plain John 5:19 went up when "John three verse thirty one" followed (live clip, 14 Nov 2026).
            if said.is_some() && ordinal.is_none() {
                let plain = group.iter().copied().filter(|b| !b.name().starts_with(|ch: char| ch.is_ascii_digit())).collect::<Vec<_>>();
                let numbered: Vec<Book> = group.iter().copied().filter(|b| !plain.contains(b)).collect();
                match numbered.as_slice() {
                    [one] => {
                        c.book = *one;
                        c.alternatives.clear();
                        out.push(Cite { c, unresolved: false });
                    }
                    many => {
                        for b in many.iter().copied() {
                            let mut v = c.clone();
                            v.book = b;
                            v.alternatives.clear();
                            out.push(Cite { c: v, unresolved: true });
                        }
                    }
                }
                continue;
            }
            let active = self.active(now).book.filter(|b| group.contains(b));
            let last_cited = self.sermon.iter().rev().find(|s| s.named && now.saturating_sub(s.at) < LAST_CITED_CHOOSES_MS).map(|s| s.book).filter(|b| group.contains(b));
            match ordinal.or(active).or(last_cited) {
                Some(book) => {
                    c.book = book;
                    c.alternatives.clear();
                    out.push(Cite { c, unresolved: false });
                }
                None => {
                    for b in group {
                        let mut v = c.clone();
                        v.book = b;
                        v.alternatives.clear();
                        out.push(Cite { c: v, unresolved: true });
                    }
                }
            }
        }
        out
    }

    /// A book named without its number continues the numbered book being read
    /// ("First John 4… John 5:19"), when that verse exists there.
    fn prefer_numbered_variant(&self, mut c: Citation, now: u64) -> Citation {
        if !c.alternatives.is_empty() {
            return c;
        }
        let Some(active) = self.active(now).book else { return c };
        if active == c.book {
            return c;
        }
        let Some(variants) = self.k.books.numbered_variants(&c.book.name().to_lowercase()) else { return c };
        if !variants.contains(&active) || c.chapter > self.k.shape.chapters(active) {
            return c;
        }
        if let Some(v) = first_verse(&c) {
            if self.k.id(VerseRef::new(active, n16(c.chapter), n16(v))).is_none() {
                return c;
            }
        }
        c.book = active;
        c
    }

    /// "first"/"second"/"third" said right before the last mention of `word`
    /// in the last few seconds, across segment breaks.
    /// The number said before `word` where it was followed by `chapter` ("third John five"): the book
    /// named again later with another chapter ("…John three verse thirty one") is another citation.
    fn ordinal_said_before(&self, word: &str, chapter: u32) -> Option<u8> {
        let all = tokens(&self.t.words.recent(self.last_now, ORDINAL_LOOKBACK_MS));
        let words: Vec<&str> = all.iter().map(String::as_str).collect();
        let ordinal = |w: &str| match w {
            "first" | "1st" => Some(1),
            "second" | "2nd" => Some(2),
            "third" | "3rd" => Some(3),
            _ => None,
        };
        let followed = |at: usize| {
            words.get(at + 1).is_some_and(|w| *w == "chapter")
                || crate::reference::numbers::consume_number(&words, at + 1, Some(150)).is_some_and(|n| n.value == chapter as i64)
                || crate::reference::numbers::consume_number(&words, at + 2, Some(150)).is_some_and(|n| n.value == chapter as i64 && words[at + 1] == "chapter")
        };
        let mentions: Vec<usize> = words.iter().enumerate().filter(|(_, w)| **w == word).map(|(i, _)| i).collect();
        // The mention followed by this chapter, else (as before) the last one.
        let at = mentions.iter().rev().copied().find(|&i| followed(i)).or(mentions.last().copied())?;
        ordinal(words.get(at.checked_sub(1)?)?)
    }

    /// Is a different book being announced (followed by a chapter number, or
    /// introduced: "the book of", "turn to")? Includes the unfinished tail of
    /// the previous final ("…in the book of Acts" | "one verse eight").
    pub(crate) fn announces_different_book(&self, text: &str, prev: Option<(String, u64)>, now: u64) -> bool {
        let mut prev_tail = match prev {
            Some((p, at)) if self.t.segment_started.max(at).saturating_sub(at) < PREV_FINAL_JOIN_WINDOW_MS => last_n_words(&p, 8),
            _ => String::new(),
        };
        if !prev_tail.is_empty() && self.parse(&prev_tail, now).iter().any(|c| !matches!(c.verses, Verses::Chapter)) {
            prev_tail.clear(); // a complete citation was handled with its own segment
        }
        let combined = format!("{prev_tail} {text}");
        let toks = tokens(&combined);
        let current = self.active(now).book;
        book_mentions(&combined, self.k.books, self.cfg.lang).into_iter().any(|b| Some(b) != current && book_is_announced(&toks, b))
    }

    /// "Joshua one, eight" can reach us as "Joshua 1: 18": a verse from 11 to 19 written
    /// straight after the chapter's number (not after "verse") may be its last digit alone.
    /// Returns that other reading when it is a real verse, so the words read next decide.
    pub(crate) fn glued_verse_alt(&self, c: &Citation, text: &str) -> Option<Citation> {
        let Verses::One(v) = c.verses else { return None };
        if c.alt_chapter.is_some() {
            return None;
        }
        // German verses in the twenties lose their tens in the transcript: "Jeremia zwei,
        // einundzwanzig" written "Jeremia 2.1", "Johannes 12.4" for 12,24, "1. Mose 32.6" for 32,26
        // (de-malgo-johannes15). A one-digit verse written after a dot may be that.
        if self.cfg.lang == crate::reference::Lang::De && (1..=9).contains(&v) {
            static DOTTED: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| crate::re::re(r"(?-u:\b)([0-9]{1,3})\.([0-9])(?-u:\b)"));
            let dotted = DOTTED.captures_iter(text).any(|m| m[1].parse::<u32>().ok() == Some(c.chapter) && m[2].parse::<u32>().ok() == Some(v));
            if !dotted {
                return None;
            }
            let mut alt = c.clone();
            alt.verses = Verses::One(20 + v);
            return (!self.citation_verses(&alt).is_empty()).then_some(alt);
        }
        if !(11..=19).contains(&v) {
            return None;
        }
        let words: Vec<String> = text.split_whitespace()
            .map(|w| w.trim_matches(|ch: char| !ch.is_alphanumeric()).to_lowercase()).collect();
        let (ch, vs) = (c.chapter.to_string(), v.to_string());
        // Right after the book's name: "Joshua 1: 18", not some other "1 18" in the sentence.
        let glued = words.windows(3).any(|w| w[1] == ch && w[2] == vs && self.k.books.alias(&w[0]).is_some());
        if !glued {
            return None;
        }
        let mut alt = c.clone();
        alt.verses = Verses::One(v % 10);
        (!self.citation_verses(&alt).is_empty()).then_some(alt)
    }

    /// Settles citations whose chapter was said twice ("Luke chapter six four
    /// and verse 14"): chosen already, chosen now by the words after it, or
    /// held until the words read next (or the hold) decide.
    fn settle_restated(&mut self, refs: Vec<Cite>, text: &str, now: u64) -> (Vec<Cite>, bool) {
        if let Some(mut p) = self.cites.restated.take() {
            if !refs.iter().any(|r| is_restated(&r.c, &p.plain, &p.alt)) {
                p.words.extend(evidence_words(text));
                if let Some(chosen) = p.choice() {
                    self.send_restated_choice(p, chosen, true, now);
                } else {
                    self.cites.restated = Some(p);
                }
            } else {
                self.cites.restated = Some(p);
            }
        }
        self.cites.decided.retain(|d| now.saturating_sub(d.at) <= RESTATED_DECIDED_TTL_MS);
        let glued: Vec<Option<Citation>> = refs.iter().map(|r| self.glued_verse_alt(&r.c, text)).collect();
        if !refs.iter().any(|r| r.c.alt_chapter.is_some()) && glued.iter().all(Option::is_none) && self.cites.restated.is_none() && self.cites.decided.is_empty() {
            return (refs, false);
        }
        let mut out = Vec::new();
        let mut held = false;
        for (r, glued_alt) in refs.into_iter().zip(glued) {
            // The other reading: a chapter said twice, or a verse number heard glued to the
            // chapter's ("Joshua one, eight" written "1: 18").
            let other = match r.c.alt_chapter {
                Some(alt_chapter) => {
                    let mut alt = r.c.clone();
                    alt.alt_chapter = None;
                    alt.chapter = alt_chapter;
                    Some((format!("{alt_chapter}"), alt))
                }
                None => glued_alt.map(|alt| (format!("v{}", first_verse(&alt).unwrap_or(0)), alt)),
            };
            if let Some((alt_key, alt_reading)) = other {
                let mut plain = r.c.clone();
                plain.alt_chapter = None;
                let key = format!("{}|{alt_key}", cite_key(&plain));
                if let Some(d) = self.cites.decided.iter().find(|d| d.key == key) {
                    out.push(Cite { c: d.chosen.clone(), unresolved: r.unresolved });
                    continue;
                }
                if self.cites.restated.as_ref().is_none_or(|p| p.key != key) {
                    let alt = alt_reading;
                    let (pv, av) = (self.citation_verses(&plain), self.citation_verses(&alt));
                    if av.is_empty() {
                        out.push(Cite { c: plain, unresolved: r.unresolved });
                        continue;
                    }
                    if pv.is_empty() {
                        out.push(Cite { c: alt, unresolved: r.unresolved });
                        continue;
                    }
                    self.cites.seq += 1;
                    let id = self.cites.seq;
                    self.cites.restated = Some(Restated {
                        id,
                        key,
                        plain,
                        alt,
                        plain_words: evidence_words(&self.match_text(pv[0])),
                        alt_words: evidence_words(&self.match_text(av[0])),
                        words: HashSet::new(),
                        at: now,
                        text: text.to_string(),
                    });
                    self.effect(Effect::WakeAt { id: TimerId::RestatedChapter(id), at_ms: now + RESTATED_HOLD_MS });
                }
            } else if let Some(p) = self.cites.restated.clone().filter(|p| is_restated(&r.c, &p.plain, &p.alt)) {
                // Re-heard without the extra number: the second chapter alone is the one meant.
                if p.alt.chapter != p.plain.chapter && r.c.chapter == p.alt.chapter {
                    self.settle(p.clone(), p.alt.clone(), now);
                    out.push(Cite { c: p.alt, unresolved: r.unresolved });
                    continue;
                }
            } else {
                // Decided for the second chapter, then re-heard with only the first.
                let decided = self.cites.decided.iter().find(|d| {
                    now.saturating_sub(d.at) < RESTATED_REHEAR_MS && d.chosen == d.alt && r.c.chapter == d.plain.chapter && is_restated(&r.c, &d.plain, &d.alt)
                });
                out.push(Cite { c: decided.map_or(r.c.clone(), |d| d.chosen.clone()), unresolved: r.unresolved });
                continue;
            }
            let Some(mut p) = self.cites.restated.take() else { continue };
            p.words.extend(evidence_words(&words_after_citation(text, first_verse(&p.plain))));
            match p.choice() {
                Some(chosen) => {
                    self.settle(p, chosen.clone(), now);
                    out.push(Cite { c: chosen, unresolved: r.unresolved });
                }
                None => {
                    self.cites.restated = Some(p);
                    held = true;
                }
            }
        }
        (out, held)
    }

    fn settle(&mut self, p: Restated, chosen: Citation, now: u64) {
        self.cites.decided.push(RestatedDecided { key: p.key.clone(), plain: p.plain.clone(), alt: p.alt.clone(), chosen, at: now });
        if self.cites.restated.as_ref().is_some_and(|r| r.id == p.id) {
            self.cites.restated = None;
        }
    }

    /// Psalm 119:1 was the last thing said: the words after it have a moment to make it a longer number (the next segment's
    /// join finishes that).
    fn wait_for_longer_number(&mut self, now: u64) {
        let id = self.next_request_id();
        self.cites.verse_one = Some((id, self.t.words.live_from(), now));
        self.effect(Effect::WakeAt { id: TimerId::VerseOneSaid(id), at_ms: now + VERSE_ONE_GROWS_MS });
    }

    /// Psalm 119:1 was called and waited for a longer number. None came: it goes up. It never did, and a pause after the
    /// call is how the psalm is opened (1 Jan 2027).
    pub(crate) fn on_verse_one_said(&mut self, id: u32, now: u64) {
        let Some((_, end, at)) = self.cites.verse_one.take_if(|v| v.0 == id) else { return };
        let after = tokens(&self.t.words.text(end..self.t.words.end()));
        let grew = after.first().is_some_and(|w| is_number_word(w) || matches!(w.as_str(), "hundred" | "oh" | "o" | "zero" | "and" | "to" | "through"));
        if grew || self.screen.last_citation_at > at || self.screen.operator_at.is_some_and(|t| t >= at) {
            return;
        }
        let Some(v) = Book::from_name("Psalms").and_then(|b| self.k.id(VerseRef::new(b, 119, 1))) else { return };
        let to = self.r(v);
        self.chapter_pending = None;
        self.note_cited(to.book, Some(to.chapter), Some(1), true, now);
        self.reading.update(to.book, Some(u32::from(to.chapter)), now);
        self.set_soft_range(v, now);
        self.decide(Candidate::new(vec![v], Method::Direct, 1.0, Target::Screen), now);
    }

    /// The hold for a chapter said twice is over.
    pub(crate) fn on_restated_timer(&mut self, id: u32, now: u64) {
        let Some(p) = self.cites.restated.take() else { return };
        if p.id != id {
            self.cites.restated = Some(p);
            return;
        }
        match p.choice() {
            Some(chosen) => self.send_restated_choice(p, chosen, true, now),
            None => {
                let plain = p.plain.clone();
                self.send_restated_choice(p, plain, false, now)
            }
        }
    }

    /// Decided after the citation's own segment: up as the citation, unless
    /// the screen has moved on.
    fn send_restated_choice(&mut self, p: Restated, chosen: Citation, by_words: bool, now: u64) {
        self.settle(p.clone(), chosen.clone(), now);
        let shows = |e: &Engine, c: &Citation| {
            e.screen.up.is_some_and(|(up, at)| {
                let u = e.r(up);
                at >= p.at && u.book == c.book && u.chapter as u32 == c.chapter && first_verse(c).is_some_and(|f| u.verse as u32 >= f) && last_verse(c).is_some_and(|l| u.verse as u32 <= l)
            })
        };
        if shows(self, &p.plain) || shows(self, &p.alt) || self.screen.last_citation_at > p.at {
            return;
        }
        let verses = self.citation_verses(&chosen);
        if verses.is_empty() {
            return;
        }
        self.screen.last_citation_at = now;
        let first = self.r(verses[0]).verse;
        self.note_cited(chosen.book, Some(n16(chosen.chapter)), Some(first), true, now);
        self.reading.update(chosen.book, Some(chosen.chapter), now);
        if verses.len() > 1 {
            self.set_range(verses.clone(), now);
        } else {
            self.clear_range(now);
        }
        let sent = self.decide(Candidate::new(verses.clone(), Method::Direct, 1.0, Target::Screen), now);
        if sent == Target::Screen && verses.len() == 1 {
            self.start_citation_check(verses[0], &p.text, true, None, now);
        }
        // Undecided: the other reading stays a click away.
        if sent == Target::Screen && !by_words {
            let other = if chosen == p.plain { &p.alt } else { &p.plain };
            if let Some(&v) = self.citation_verses(other).first() {
                self.decide(Candidate::new(vec![v], Method::Direct, 1.0, Target::Suggestions).held(Hold::OtherReading), now);
            }
        }
    }
}

/// Is `book` announced in `tokens` — followed by a chapter number, or after
/// "the book of", "turn to"…? A book found only through an alias this scan
/// can't see counts as announced.
pub(crate) fn book_is_announced(tokens: &[String], book: Book) -> bool {
    const BIGRAMS: &[&str] = &["book of", "gospel of", "according to", "epistle of", "epistle to", "letter of", "letter to"];
    const VERBS: &[&str] = &["turn", "turning", "open", "go", "look"];
    let last = book.name().to_lowercase().split(' ').next_back().unwrap_or("").to_string();
    let stem = last.strip_suffix('s').unwrap_or(&last).to_string();
    let plural = format!("{stem}s");
    let mut found = false;
    for (i, t) in tokens.iter().enumerate() {
        if *t != last && *t != stem && *t != plural {
            continue;
        }
        found = true;
        if let Some(next) = tokens.get(i + 1) {
            if is_number_word(next) || next == "chapter" {
                return true;
            }
        }
        let mut j = i as isize - 1;
        if j >= 0 && tokens[j as usize] == "the" {
            j -= 1;
        }
        if j >= 1 && BIGRAMS.contains(&format!("{} {}", tokens[j as usize - 1], tokens[j as usize]).as_str()) {
            return true;
        }
        if j >= 0 && matches!(tokens[j as usize].as_str(), "to" | "at") {
            let from = (j - 3).max(0) as usize;
            if tokens[from..j as usize].iter().any(|w| VERBS.contains(&w.as_str())) {
                return true;
            }
        }
    }
    !found
}

#[cfg(test)]
mod bare_tests {
    use super::bare_citation;

    #[test]
    fn numbers_without_a_book() {
        assert_eq!(bare_citation("17 verse seven to eight."), Some((17, 7, 8)));
        assert_eq!(bare_citation("chapter one twenty five verse one and two"), Some((125, 1, 2)));
        assert_eq!(bare_citation("sixty eight and verse eleven"), Some((68, 11, 11)));
        assert_eq!(bare_citation("and verse seven"), None);
        assert_eq!(bare_citation("in verse seven he said"), None);
        assert_eq!(bare_citation("three verses later"), None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unfinished_interims() {
        assert!(interim_looks_incomplete("Romans chapter eight verse", crate::reference::Lang::En));
        assert!(interim_looks_incomplete("Isaiah 41 from verse seven", crate::reference::Lang::En));
        assert!(!interim_looks_incomplete("Isaiah 41 verse seven,", crate::reference::Lang::En));
        assert!(ends_on_growable_number("from verse seven", crate::reference::Lang::En));
        assert!(!ends_on_growable_number("from verse three", crate::reference::Lang::En));
        assert!(ends_on_growable_number("verse 20", crate::reference::Lang::En));
        assert!(ends_on_growable_number("Romanos oito versículo vinte", crate::reference::Lang::Pt));
        assert!(ends_on_growable_number("Romanos oito versículo vinte e", crate::reference::Lang::Pt));
        assert!(ends_on_growable_number("Romains huit verset vingt", crate::reference::Lang::Fr));
        assert!(!ends_on_growable_number("Romains huit verset vingt-huit", crate::reference::Lang::Fr));
    }

    #[test]
    fn announced_books() {
        let b = Book::from_name("Acts").unwrap();
        assert!(book_is_announced(&tokens("in the book of Acts"), b));
        assert!(book_is_announced(&tokens("turn with me to Acts"), b));
        assert!(!book_is_announced(&tokens("the acts of the people verse 6"), b));
    }

    #[test]
    fn words_read_after_the_verse() {
        assert_eq!(words_after_citation("Luke chapter six four and verse 14 and Jesus returned", Some(14)), "and jesus returned");
        assert_eq!(words_after_citation("verses 3 to 5 blessed is the man", Some(3)), "blessed is the man");
    }
}

/// How many of `a`'s words appear in `b` in the same order (longest common subsequence).
pub(crate) fn in_order(a: &[String], b: &[String]) -> usize {
    let mut row = vec![0usize; b.len() + 1];
    for x in a {
        let mut diag = 0;
        for (j, y) in b.iter().enumerate() {
            let up = row[j + 1];
            row[j + 1] = if x == y { diag + 1 } else { up.max(row[j]) };
            diag = up;
        }
    }
    row[b.len()]
}

/// A chapter or verse number as the corpus keys it. Out of range ("verse ninety thousand" from a
/// misheard number) it clamps to one no book has, so it finds nothing, instead of wrapping round
/// to a small verse that does exist (65,537 → 1).
pub(crate) fn n16<T: TryInto<u16>>(n: T) -> u16 {
    n.try_into().unwrap_or(u16::MAX)
}
