//! A citation goes up as heard; what's read around it then decides whether a
//! sibling was meant (`detection-spec/05-citation-check.md`).

use std::collections::HashSet;

use kairo_bible::{Book, VerseId, VerseRef};

use super::citations::text_after_book_mention;
use super::core::{Candidate, Engine};
use super::event::Request;
use super::evidence::{meaningful_words, stem_lite};
use super::ranges::CHAPTER_KEYWORD_MIN_IDF;
use super::state::CorrectedAway;
use super::twins::TWIN_SPEECH_MARGIN;
use super::types::{Method, Target};
use crate::re::re_kept;
use crate::reference::numbers::plain_number;

const CHECK_WORDS: usize = 35;
const CHECK_MS: u64 = 25_000;
const MEANING_MIN_WORDS: usize = 6;
const MEANING_EVERY_WORDS: usize = 8;
const MAX_SIBLINGS: usize = 8;
/// The cross-encoder says "this is the verse" / "this is not".
const RR_FITS: f32 = 0.5;
const RR_NOT: f32 = 0.1;
const COS_LEAD: f32 = 0.1;
/// The cross-encoder this sure needs the embedding only to agree.
const RR_SURE: f32 = 0.9;
/// "world" 4.3, "greater" 5.5, "knee" 8.5; "God" 1.9, "Lord" 1.5.
const WORD_MIN_IDF: f32 = 3.5;
const BEFORE_MS: u64 = 8_000;
const BEFORE_WORDS: usize = 30;
const READING_FINALS_MS: u64 = 6_000;
/// A sentence holding this much of a verse was that verse being read.
const READ_BEFORE_SHARE: f32 = 0.6;
const MEANING_WINDOW_WORDS: usize = 40;

#[derive(Clone, Debug)]
struct Sibling {
    verse: VerseId,
    /// Another chapter of the same book: a misheard chapter number, which needs more than a misheard verse number to switch
    /// ("thirty one" heard as "one"; a wrong switch put John 10:25 up for a cited verse, 26 Nov 2026).
    far: bool,
    words: HashSet<String>,
    /// Its rare words only in the other wordings loaded (`rare_words`): counted in speech after the citation only.
    extra: HashSet<String>,
}

#[derive(Clone, Debug)]
pub(crate) struct CitationCheck {
    verse: VerseId,
    words: HashSet<String>,
    extra: HashSet<String>,
    siblings: Vec<Sibling>,
    /// Finished speech since the citation.
    finals: String,
    /// The citation's own utterance is still being spoken.
    in_utterance: bool,
    at: u64,
    /// Words spoken when meaning was last checked.
    meaning_at: usize,
    /// The meaning comparison in flight, and the word-based pick when it was asked.
    asked: Option<(u32, Option<(VerseId, usize, usize)>, String)>,
    /// Speech before the citation (preachers paraphrase, then cite).
    before: String,
    /// Started for a reading match (looser siblings), not a citation.
    reading: bool,
}

/// Verse numbers that sound like `v`: tens off by one, teen ↔ -ty, a dropped or extra "1".
fn sound_alike_numbers(v: u16) -> Vec<u16> {
    let mut out: Vec<i32> = vec![v as i32 - 10, v as i32 + 10];
    let v = v as i32;
    if v < 10 {
        out.push(v + 10);
    }
    if v > 10 && v < 20 {
        out.push(v - 10);
        out.push((v - 10) * 10);
    }
    if (20..=90).contains(&v) && v % 10 == 0 {
        out.push(v / 10 + 10);
    }
    // The tens word lost: "thirty one" heard as "one" (Deuteronomy 31:6 taken for 1:6, identity clip, 25 Nov 2026).
    if v < 10 {
        out.extend((2..=9).map(|t| v + t * 10));
    }
    let mut seen = HashSet::new();
    out.into_iter().filter(|n| *n >= 1 && *n != v && seen.insert(*n)).map(|n| n as u16).collect()
}

/// The numbers and joining words that finish a citation ("forty one from verse thirty seven to forty four"),
/// cut from the front of the speech after it. They name the verse; they say nothing of which verse is read, and a
/// number word is also a word of the sibling verse ("seven" in Genesis 41:27 when 41:37 was cited, 25 Nov 2026).
fn without_citation_tail(text: &str) -> String {
    const TAIL: &[&str] = &[
        "chapter", "chapters", "verse", "verses", "from", "to", "through", "and", "colon", "one", "two", "three", "four", "five", "six", "seven",
        "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
        "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety", "hundred",
    ];
    let is_tail = |w: &str| {
        let w = w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
        w.is_empty() || w.chars().all(|c| c.is_ascii_digit()) || TAIL.contains(&w.as_str())
    };
    let mut rest = text.trim_start();
    while let Some(w) = rest.split_whitespace().next() {
        if !is_tail(w) {
            break;
        }
        rest = rest[rest.find(w).map_or(0, |i| i + w.len())..].trim_start();
    }
    rest.to_string()
}

impl Engine {
    /// Books a citation of `book` could have been: one that sounds like it, and
    /// the same name with another number.
    fn sibling_books(&self, book: Book) -> Vec<Book> {
        let mut out: Vec<Book> = self.k.books.sound_alikes(book).into_iter().take(1).collect();
        let base = book.name().trim_start_matches(|c: char| c.is_ascii_digit() || c == ' ');
        for name in [base.to_string(), format!("1 {base}"), format!("2 {base}"), format!("3 {base}")] {
            if let Some(b) = Book::from_name(&name) {
                if b != book && !out.contains(&b) {
                    out.push(b);
                }
            }
        }
        out
    }

    /// The rare words of `v` in the KJV and the church's own wording, and those only in the other wordings loaded.
    /// The others count only in speech after a spoken citation: "John five verse nineteen … the world … under power
    /// controlled by the evil one" is 1 John 5:19 in the BSB, NIV and NLT ("under the control of the evil one"); the
    /// KJV's "lieth in wickedness" shares only "world", and John 5:19 stayed up (dev build, 24 Nov 2026). Speech
    /// before the citation, or a reading match's look-alikes, against every wording switched James 2:14 to Joshua 2:14
    /// and John 8:8 to 8:6 (church PC 22 Nov, oyedepo-meditation).
    fn rare_words(&self, v: VerseId, every_wording: bool) -> (HashSet<String>, HashSet<String>) {
        let lex = &self.k.lexicon;
        // The book's own name is said to cite it: "Isaiah chapter forty eight" is no sign of 38:21, "For Isaiah had said"
        // (church PC, 27 Dec 2026). Nor is its number: "verse six" of Jonah 2 is no sign of John 2:6, "six waterpots".
        let name: Vec<String> = self.r(v).book.name().to_lowercase().split(' ').map(stem_lite).collect();
        let rare = |text: &str| -> HashSet<String> { meaningful_words(text).into_iter().filter(|w| lex.idf_of(w) >= WORD_MIN_IDF && !name.contains(&stem_lite(w.trim_end_matches("'s"))) && !(every_wording && plain_number(w).is_some())).map(|w| stem_lite(&w)).collect() };
        let base = rare(&self.match_text(v));
        let others: Vec<String> = lex.others().iter().filter(|_| every_wording).filter_map(|o| o.text(v)).map(str::to_string).collect();
        let extra = rare(&others.join(" ")).into_iter().filter(|w| !base.contains(w)).collect();
        (base, extra)
    }

    pub(crate) fn start_citation_check(&mut self, v: VerseId, text: &str, is_final: bool, given: Option<Vec<VerseId>>, now: u64) {
        if self.check.as_ref().is_some_and(|c| c.verse == v && now.saturating_sub(c.at) < CHECK_MS) {
            return; // the same citation re-parsed
        }
        self.check = None;
        let r = self.r(v);
        let reading = given.is_some();
        // Still being said ("Luke chapter 10 verse 1 to" | "20"): the number that ends it comes first. Judged on the talk before
        // it, 10:11 went up for a second (live, 21 Dec 2026).
        if !reading && super::citations::ends_on_range_word(text) {
            return;
        }
        let mut siblings: Vec<VerseId> = match given {
            Some(g) => g,
            None => {
                let books = self.sibling_books(r.book).into_iter().filter_map(|b| self.k.id(VerseRef::new(b, r.chapter, r.verse)));
                let numbers = sound_alike_numbers(r.verse).into_iter().filter_map(|n| self.k.id(VerseRef::new(r.book, r.chapter, n)));
                // The chapter can be misheard the same way as the verse; the words read decide, as for the verse number.
                let chapters = sound_alike_numbers(r.chapter).into_iter().filter_map(|n| self.k.id(VerseRef::new(r.book, n, r.verse)));
                books.chain(numbers).chain(chapters).collect()
            }
        };
        if siblings.is_empty() {
            return;
        }
        siblings.truncate(MAX_SIBLINGS);
        let (words, extra) = self.rare_words(v, !reading);
        let mut check = CitationCheck {
            verse: v,
            words,
            extra,
            siblings: siblings.iter().map(|s| { let (words, extra) = self.rare_words(*s, !reading); Sibling { verse: *s, far: self.r(*s).book == r.book && self.r(*s).chapter != r.chapter, words, extra } }).collect(),
            finals: String::new(),
            in_utterance: !is_final,
            at: now,
            meaning_at: 0,
            asked: None,
            before: String::new(),
            reading,
        };
        if reading {
            // What was read of the verse up before is that verse's, not a look-alike's: Luke 22:20 read, then Matthew 26:28,
            // put 1 Corinthians 11:25 up on Luke's "cup" (French pack, 22 Dec 2026).
            let read_before: Vec<VerseId> = self.screen.recent_detections.keys().copied().filter(|x| *x != v).collect();
            let another_read = |text: &str| read_before.iter().any(|x| self.share_said(*x, text) >= READ_BEFORE_SHARE && self.share_said(v, text) < READ_BEFORE_SHARE);
            let finals: Vec<&str> = self.t.finals.iter().filter(|f| now.saturating_sub(f.at) < READING_FINALS_MS && !another_read(&f.text)).map(|f| f.text.as_str()).collect();
            check.finals = finals.join(" ");
            check.in_utterance = false;
            self.check = Some(check);
            return;
        }
        check.before = self.speech_before_citation(text, r.book, is_final, now);
        if is_final {
            check.finals = without_citation_tail(&text_after_book_mention(text, r.book, r.chapter as u32));
        }
        self.check = Some(check);
        self.check_citation_siblings(text, is_final, true, now);
    }

    fn speech_before_citation(&self, text: &str, book: Book, is_final: bool, now: u64) -> String {
        let last = book.name().to_lowercase().split(' ').next_back().unwrap_or("").to_string();
        let stem = last.strip_suffix('s').unwrap_or(&last).to_string();
        let cut = re_kept(&format!(r"(?i)\b{}s?\b", regex::escape(&stem))).find_iter(text).last().map_or(0, |m| m.start());
        let here = if cut > 0 { &text[..cut] } else { "" };
        let mut earlier: Vec<&str> = self.t.finals.iter().filter(|f| now.saturating_sub(f.at) < BEFORE_MS).map(|f| f.text.as_str()).collect();
        if is_final && earlier.last() == Some(&text) {
            earlier.pop();
        }
        let all = format!("{} {here}", earlier.join(" "));
        let words: Vec<&str> = all.split_whitespace().collect();
        words[words.len().saturating_sub(BEFORE_WORDS)..].join(" ")
    }

    /// The verse cited is still the one the screen is on: a check puts its sibling in its place, never in another's.
    fn still_cited(&self, v: VerseId) -> bool {
        self.screen.last_detected.map(|(d, _, _)| d) == Some(v) && !(self.cfg.auto_send && self.screen.up_verse().is_some_and(|u| u != v))
    }

    /// Every segment while a check is open: the rare words, then meaning, decide.
    pub(crate) fn check_citation_siblings(&mut self, text: &str, is_final: bool, just_started: bool, now: u64) {
        let Some(mut c) = self.check.take() else { return };
        if now.saturating_sub(c.at) > CHECK_MS || !self.still_cited(c.verse) {
            self.note(|e| format!("citation check of {} closed", e.label(c.verse)));
            return;
        }
        let r = self.r(c.verse);
        let mut after = c.finals.clone();
        if !(just_started && is_final) {
            let part = if c.in_utterance { without_citation_tail(&text_after_book_mention(text, r.book, r.chapter as u32)) } else { text.to_string() };
            after = format!("{} {part}", c.finals);
            if is_final {
                c.finals = after.clone();
                c.in_utterance = false;
            }
        }
        let judged_text = format!("{} {after}", c.before).trim().to_string();
        let spoken = after.split_whitespace().count();
        let judged = judged_text.split_whitespace().count();

        let speech: HashSet<String> = meaningful_words(&judged_text).iter().map(|w| stem_lite(w)).collect();
        let said_after: HashSet<String> = meaningful_words(&after).iter().map(|w| stem_lite(w)).collect();
        let mut by_words: Option<(VerseId, usize, usize)> = None;
        for s in &c.siblings {
            let only_after = |own: &HashSet<String>, other: &Sibling| own.iter().filter(|w| !other.words.contains(*w) && !other.extra.contains(*w) && said_after.contains(*w)).count();
            let cited = Sibling { verse: c.verse, far: false, words: c.words.clone(), extra: c.extra.clone() };
            let heard_only = c.words.iter().filter(|w| !s.words.contains(*w) && speech.contains(*w)).count() + only_after(&c.extra, s);
            let sibling_only = s.words.iter().filter(|w| !c.words.contains(*w) && speech.contains(*w)).count() + only_after(&s.extra, &cited);
            if heard_only >= sibling_only + TWIN_SPEECH_MARGIN {
                return; // the cited verse is being read: settled
            }
            // A misheard chapter is only believed when nothing of the cited verse was heard and the other verse's words are plain.
            let believed = !s.far || (heard_only == 0 && sibling_only > TWIN_SPEECH_MARGIN);
            if believed && sibling_only >= heard_only + TWIN_SPEECH_MARGIN && by_words.is_none_or(|(_, hits, _)| sibling_only > hits) {
                by_words = Some((s.verse, sibling_only, heard_only));
            }
        }

        if judged >= MEANING_MIN_WORDS && c.asked.is_none() && (is_final || just_started || spoken.saturating_sub(c.meaning_at) >= MEANING_EVERY_WORDS) {
            c.meaning_at = spoken;
            // The rare words already say which verse is being read: switch now, in the same
            // breath, with or without the models. Asking the cross-encoder first left the
            // misspoken citation on screen while it answered (measured: "Ephesians two verse
            // ten … every knee" showed Ephesians 2:10 before Philippians 2:10). The models
            // are asked only when the words don't settle it.
            if let Some((v, _, _)) = by_words {
                self.check = Some(c);
                self.switch_citation_to_sibling(v, &judged_text, now);
                return;
            }
            if self.cfg.meaning {
                let id = self.next_request_id();
                let words: Vec<&str> = judged_text.split_whitespace().collect();
                let window = words[words.len().saturating_sub(MEANING_WINDOW_WORDS)..].join(" ");
                let mut texts = vec![window];
                for w in self.paraphrase_windows(&judged_text).into_iter().take(2) {
                    if !texts.contains(&w) {
                        texts.push(w);
                    }
                }
                let verses = std::iter::once(c.verse).chain(c.siblings.iter().map(|s| s.verse)).collect();
                self.out.requests.push(Request::Compare { id, texts, verses });
                c.asked = Some((id, by_words, judged_text));
            }
        }
        if spoken < CHECK_WORDS {
            self.check = Some(c);
        }
    }

    /// The meaning comparison for an open check: (cosine, cross-encoder) per
    /// verse, the cited verse first.
    pub(crate) fn on_compare(&mut self, id: u32, scores: &[(Option<f32>, Option<f32>)], now: u64) {
        if self.check.as_ref().is_some_and(|c| !self.still_cited(c.verse)) {
            self.check = None;
        }
        let Some(c) = self.check.as_mut() else { return };
        let Some((asked, by_words, text)) = c.asked.take().filter(|(a, _, _)| *a == id) else { return };
        let _ = asked;
        let Some(&(heard_cos, heard_rr)) = scores.first() else { return };
        let siblings = c.siblings.clone();
        let reading = c.reading;
        let cited = c.verse;
        let cited_words = c.words.clone();
        self.note(|e| {
            let all: Vec<String> = std::iter::once(cited)
                .chain(siblings.iter().map(|s| s.verse))
                .zip(scores)
                .map(|(v, (cos, rr))| format!("{} cos {:.2} rr {:.2}", e.label(v), cos.unwrap_or(0.0), rr.unwrap_or(-1.0)))
                .collect();
            format!("citation check \"{text}\": {}; words pick {:?}", all.join(", "), by_words.map(|(v, s, h)| (e.label(v), s, h)))
        });
        match heard_rr {
            Some(heard_rr) => {
                let mut pick: Option<(VerseId, f32)> = None;
                let speech: HashSet<String> = meaningful_words(&text).iter().map(|w| stem_lite(w)).collect();
                let heard = |own: &HashSet<String>, other: &HashSet<String>| own.iter().filter(|w| !other.contains(*w) && speech.contains(*w)).count();
                for (i, s) in siblings.iter().enumerate() {
                    // Another chapter is not taken on meaning alone, some of its own words must have been said: on "He said, but as
                    // many as", the start of the cited John 1:12, John 21:12 scored 0.53 and went up (church, 25 Dec 2026).
                    if s.far && heard(&s.words, &cited_words) <= heard(&cited_words, &s.words) {
                        continue;
                    }
                    let Some(&(cos, rr)) = scores.get(i + 1) else { continue };
                    let Some(rr) = rr else { continue };
                    let lead = cos.unwrap_or(0.0) - heard_cos.unwrap_or(0.0);
                    let agrees = lead >= COS_LEAD || (rr >= RR_SURE && lead > 0.0);
                    if rr >= RR_FITS && heard_rr <= RR_NOT && agrees && pick.is_none_or(|(_, p)| rr > p) {
                        pick = Some((s.verse, rr));
                    }
                }
                if let Some((v, _)) = pick {
                    self.switch_citation_to_sibling(v, &text, now);
                    return;
                }
                if let Some((v, _, _)) = by_words {
                    let i = siblings.iter().position(|s| s.verse == v).unwrap_or(0);
                    let (cos, rr) = scores.get(i + 1).copied().unwrap_or((None, None));
                    // Both read as said (a phrase they share): the rare words decide.
                    let both_fit = !reading && heard_rr >= RR_FITS && rr.is_some_and(|rr| rr >= RR_FITS);
                    // The cited verse plainly isn't what's said, and the sibling's
                    // words and meaning both are.
                    let only_sibling = heard_rr <= RR_NOT && cos.unwrap_or(0.0) >= heard_cos.unwrap_or(0.0) + COS_LEAD;
                    if both_fit || only_sibling {
                        self.switch_citation_to_sibling(v, &text, now);
                    }
                }
            }
            None => {
                if let Some((v, _, _)) = by_words {
                    self.switch_citation_to_sibling(v, &text, now);
                }
            }
        }
    }

    fn switch_citation_to_sibling(&mut self, v: VerseId, spoken: &str, now: u64) {
        let Some(c) = self.check.clone() else { return };
        let (from, to) = (self.r(c.verse), self.r(v));
        // Another verse number of the same chapter must also be the chapter's
        // best match for what was said.
        if from.book == to.book && from.chapter == to.chapter {
            let text = if spoken.is_empty() { format!("{} {}", c.before, c.finals) } else { spoken.to_string() };
            if let Some(&(best, idf)) = self.score_chapter(to.book, to.chapter, &text).first() {
                if best != v && idf >= CHAPTER_KEYWORD_MIN_IDF {
                    return; // keep listening
                }
            }
        }
        self.check = None;
        self.screen.corrected_away = Some(CorrectedAway { verse: c.verse, replaced_by: v, at: now });
        let mut cand = Candidate::new(vec![v], Method::Direct, 1.0, Target::Screen);
        cand.corrected_from = Some(c.verse);
        self.decide(cand, now);
        self.note_cited(to.book, Some(to.chapter), Some(to.verse), true, now);
        self.reading.update(to.book, Some(to.chapter as u32), now);
    }
}

#[cfg(test)]
mod tests {
    use super::{sound_alike_numbers, without_citation_tail};

    #[test]
    fn the_citations_own_numbers_are_not_evidence() {
        assert_eq!(without_citation_tail(" forty one from verse thirty seven to forty four talking about"), "talking about");
        assert_eq!(without_citation_tail("chapter 2 verse 10 every knee shall bow"), "every knee shall bow");
        assert_eq!(without_citation_tail("the seven years of famine"), "the seven years of famine");
    }

    #[test]
    fn verse_numbers_that_sound_alike() {
        assert!(sound_alike_numbers(13).contains(&30));
        assert!(sound_alike_numbers(30).contains(&13));
        assert!(sound_alike_numbers(8).contains(&18));
        assert!(sound_alike_numbers(53).contains(&63));
        assert!(!sound_alike_numbers(5).contains(&5));
    }
}
