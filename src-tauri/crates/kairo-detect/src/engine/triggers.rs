//! Spoken triggers: "next verse", a verse number called on its own, "verse N"
//! against the passage being read (`detection-spec/07-ranges-triggers-context.md`).

use std::collections::HashSet;
use std::sync::LazyLock;

use kairo_bible::{VerseId, VerseRef};

use super::citations::{n16, ends_on_growable_number, ends_on_tens_and_unit, interim_looks_incomplete, opens_with_number, tokens, DIRECT_PARTIAL_SCORE, PREV_FINAL_JOIN_WINDOW_MS};
use super::core::{Candidate, ChapterPending, Engine};
use super::evidence::{meaningful_words, stem_lite};
use super::steps::back_to_verse;
use super::types::{Hold, Method, Target};
use crate::re::re;
use crate::reference::i18n::localize;
use crate::reference::numbers::{consume_number, is_ambiguous_number_word, stops_inside_a_number};
use crate::reference::partial::BARE_NUMBER_FILLER;
use crate::reference::{Active, Citation, Partial, Verses};

pub(crate) const NEXT_VERSE_COOLDOWN_MS: u64 = 4_000;
pub(crate) const NEXT_VERSE_MAX_GAP_MS: u64 = 180_000;
const BARE_NUMBER_COOLDOWN_MS: u64 = 2_000;
const BARE_NUMBER_TAIL_WORDS: usize = 4;
const BARE_NUMBER_MAX_GAP_MS: u64 = 15_000;
/// With a range still queued the gap is longer (a long verse takes time to read), but never minutes:
/// "which was later reduced to five", three and a half minutes after Revelation 19:10, went up as 19:5 (live 15 Nov 2026).
const BARE_NUMBER_MAX_GAP_RANGE_MS: u64 = 45_000;
const VERSE_END_NUMBER_WINDOW_MS: u64 = 8_000;
const VERSE_JUMP_MAX_WORDS: usize = 4;
const VERSE_JUMP_COOLDOWN_MS: u64 = 2_000;
/// How soon after a named chapter its first number still counts as the verse, in time and in words
/// (owner, 2026-10-30: a time limit between book, chapter and verse).
const NEXT_NUMBER_WITHIN_MS: u64 = 15_000;
const NEXT_NUMBER_WITHIN_WORDS: usize = 15;
/// A number counting something is not a verse: "I have three points", "forty days", "the two
/// things". Words before it that make it a count, and words after it that it counts.
const COUNTING: &[&str] = &[
    "have", "has", "had", "got", "are", "were", "about", "over", "than", "only", "just", "all", "those", "these", "the", "my", "our",
    "your", "his", "her", "their", "every", "some", "nearly", "almost", "around",
];
const COUNTED: &[&str] = &["day", "year", "people", "men", "women", "thousand", "million", "billion", "o'clock", "percent", "times", "a", "of", "thing", "point", "reason", "man", "woman", "person", "more"];
/// Words ending in "s" that aren't a plural being counted.
const NOT_PLURAL: &[&str] = &["says", "is", "was", "this", "us", "yes", "thus", "has", "does", "goes", "jesus", "his", "its", "lets", "let's", "as"];

fn counted(w: &str) -> bool {
    COUNTED.contains(&w) || (w.len() > 3 && w.ends_with('s') && !NOT_PLURAL.contains(&w))
}
/// A word this identifying, heard, lets a bare "verse N" in a chapter never named go up.
const PARTIAL_OWN_WORD_MIN_IDF: f32 = 4.0;
/// A verse of the same chapter on screen this recently also lets a bare "verse N" go up.
const PARTIAL_CHAPTER_UP_MS: u64 = 60_000;
/// A "verse N" resolution renews the context only if it reached the screen,
/// or that verse is already up from this recently.
const PARTIAL_CONFIRM_MAX_AGE_MS: u64 = 15_000;
/// After the reading context lapses, "verse N" still means a verse of the
/// passage on screen for this long after it went up.
/// The verse up stays context for a verse number this long; past the announced passage, without
/// the verse's own words, it is only offered.
const ON_SCREEN_CONTEXT_MS: u64 = 600_000;

static NEXT: LazyLock<regex::Regex> = LazyLock::new(|| re(r"\b(next verse|following verse|verse after (that|this|it))\b"));
static BACK: LazyLock<regex::Regex> = LazyLock::new(|| re(r"\b(previous verse|verse before|preceding verse)\b"));
/// "We've looked at this verse before", "the verse before us": the verse up, not the one before it (Baucham, 1 Jan 2027).
static VERSE_UP_ITSELF: LazyLock<regex::Regex> = LazyLock::new(|| re(r"\b(?:(?:this|that|same|a|any|another|bible) verse before|verse before (?:us|you|me|them|him|her))\b"));
/// A verse spoken of, not called: "this is similar to the previous verse" (church PC, 6 Dec 2026).
static COMPARED_WITH: LazyLock<regex::Regex> = LazyLock::new(|| re(r"\b(similar to|same as|just like|much like|compared (?:to|with))\W+(?:(?:the|that|this)\W+)?(previous verse|verse before|preceding verse|next verse|following verse|verse after)\b"));
/// A preacher taking back the number just said: "Romans 8:28, sorry, verse 31".
pub(crate) static CORRECTION_WORD: LazyLock<regex::Regex> = LazyLock::new(|| re(r"(?i)\b(sorry|i mean|i meant|rather|correction|pardon me|excuse me|my mistake)\b[\s,.;:!-]*"));
static VERSE_OR_CHAPTER_NEXT: LazyLock<regex::Regex> = LazyLock::new(|| re(r"(?i)^(verses?|chapter)\b"));
/// The next step of a reading announced after a citation, in the same breath: "Genesis chapter 21
/// verse 1 and then we go to verse 6" (owner, 2026-10-31). What follows it is a verse call of its own.
static NEXT_STEP: LazyLock<regex::Regex> = LazyLock::new(|| re(r"(?i)\b(then|next|after that|later|(?:we|let us|let's|i want us to)?\s*(?:go|move|jump|skip|come|turn|look)\s+(?:down |on |over |back )?to)\b[\s,.;:!-]*(?:(?:we|let us|let's)\s+(?:go|move|jump|skip|come|turn|look)\s+(?:down |on |over |back )?to\s+)?"));

fn filler(w: &str) -> bool {
    BARE_NUMBER_FILLER.contains(&w)
}

/// A verse number this close after a verse cited in passing reads on from that verse.
const PASSING_READS_ON: u32 = 3;
/// Words that make a number after them a verse called ("goes to twenty three").
const LEAD_IN: &[&str] = &["to", "at", "from"];
/// "…5:18" then "to 20" this soon after the citation is the passage's end.
const CITED_RANGE_END_MS: u64 = 6_000;
/// …as far as this from the verse being read.
const LED_NUMBER_REACH: i64 = 5;

impl Engine {
    pub(crate) fn verse_in_chapter(&self, of: VerseId, verse: i64) -> Option<VerseId> {
        let r = self.r(of);
        u16::try_from(verse).ok().filter(|v| *v >= 1).and_then(|v| self.k.id(VerseRef::new(r.book, r.chapter, v)))
    }

    /// "next verse" / "previous verse" in the last 8 words, and the other calls made from where the service is.
    pub(crate) fn next_verse_trigger(&mut self, text: &str, is_final: bool, now: u64) {
        if self.step_called(text, is_final, now) {
            return;
        }
        let tail: Vec<&str> = text.split_whitespace().collect();
        let tail = localize(&tail[tail.len().saturating_sub(8)..].join(" "), self.cfg.lang).to_lowercase();
        // The last one called: "the previous verse … now the next verse" is the next.
        let itself = VERSE_UP_ITSELF.find_iter(&tail).last().map(|m| m.end());
        let back_call = BACK.find_iter(&tail).last().filter(|m| itself.is_none_or(|end| m.end() > end || m.start() > end));
        let next_call = NEXT.find_iter(&tail).last();
        let (back, call) = match (back_call, next_call) {
            (Some(b), Some(n)) if n.start() > b.start() => (false, n),
            (Some(b), _) => (true, b),
            (None, Some(n)) => (false, n),
            (None, None) => return,
        };
        // Heard again in a longer piece of the same speech: acted on already, or let go (a stretch of 30 words is settled 12 s
        // after the call in it, and 8:10 went on to 8:11 by itself; 17 of 51 runs, 1 Jan 2027).
        if !self.new_call(&tail, call.start(), is_final, now) {
            return;
        }
        // The comparing words may have come in the stretch of speech before this one.
        let said = localize(&self.t.words.within(now, super::decide::NEWEST_SPEECH_MS), self.cfg.lang).to_lowercase();
        let called = BACK.find_iter(&said).chain(NEXT.find_iter(&said)).map(|m| m.end()).max();
        if called.is_some() && COMPARED_WITH.find_iter(&said).last().map(|m| m.end()) == called {
            return;
        }
        if now.saturating_sub(self.throttle.next_verse_at) < NEXT_VERSE_COOLDOWN_MS {
            return;
        }
        self.throttle.next_verse_at = now;
        // The range moves only while its verse is the one up: "compare that with John 3:16 and the
        // next verse" during a Romans 8 range is John 3:17.
        if !self.range.queue.is_empty() && !back && self.range_is_up() {
            self.request_range_advance("'the next verse'", now);
            return;
        }
        let Some((up, at)) = self.screen.up else { return };
        if now.saturating_sub(at) > NEXT_VERSE_MAX_GAP_MS {
            return;
        }
        let verse = self.r(up).verse as i64 + if back { -1 } else { 1 };
        // After a chapter's last verse, the next chapter's first (the next book's after its last
        // chapter); nothing after Revelation 22:21.
        let next_in_order = || (!back).then(|| VerseId(up.0 + 1)).filter(|v| (v.0 as usize) < self.k.corpus.len());
        if let Some(v) = self.verse_in_chapter(up, verse).or_else(next_in_order) {
            if back {
                self.jump_range_to(v, now);
            }
            self.decide(Candidate::new(vec![v], Method::Continuation, 1.0, Target::Screen), now);
        }
    }

    /// "…so do you, 51" with verse 50 up: the next verse called by its number.
    pub(crate) fn bare_number_continuation(&mut self, text: &str, now: u64) -> bool {
        if now.saturating_sub(self.throttle.bare_number_at) < BARE_NUMBER_COOLDOWN_MS {
            return false;
        }
        let words = tokens(text);
        let tail: Vec<&str> = words[words.len().saturating_sub(BARE_NUMBER_TAIL_WORDS)..].iter().map(String::as_str).filter(|w| !filler(w)).collect();
        if tail.is_empty() {
            return false;
        }
        let Some(num) = (0..tail.len()).find_map(|s| consume_number(&tail, s, None).filter(|n| s + n.consumed == tail.len())) else { return false };
        if num.consumed == 1 && is_ambiguous_number_word(tail[tail.len() - 1]) {
            return false; // "…waiting for" is not verse 4
        }
        // "The next three verses", "go back two verses": how many, not which.
        if words.iter().rposition(|w| w == "verses").is_some_and(|i| i > 0 && consume_number(&[words[i - 1].as_str()], 0, None).is_some()) {
            return false;
        }
        // The number closes what was said, after a pause word or a lead-in ("…okay twenty five now",
        // "…goes to twenty three"): the recogniser writes no commas, so the clause is the whole
        // stretch (live 2026-10-28).
        let at = (0..words.len()).rev().find(|&i| !filler(&words[i])).map_or(0, |i| i + 1 - num.consumed);
        let before = at.checked_sub(1).map(|i| words[i].as_str());
        // …but "seven to eight" is a range, not "to eight".
        let range_end = at >= 2 && consume_number(&words.iter().map(String::as_str).collect::<Vec<_>>(), at - 2, None).is_some_and(|n| n.consumed == 1);
        let led = before.is_some_and(|b| LEAD_IN.contains(&b)) && !range_end;
        let clause = text.split(['.', '!', '?', ';', ',']).map(str::trim).rfind(|c| !c.is_empty()).unwrap_or("");
        let alone = tokens(clause).iter().filter(|w| !filler(w)).count() == num.consumed || before.is_none_or(filler);
        if !alone && !led {
            return false;
        }
        let Some(base) = (if self.range_is_up() { self.range.current } else { None }).or(self.screen.up_verse()) else { return false };
        // A lead-in ("go to") may name any verse near the reading; a number on its own only the next.
        let step = num.value - self.r(base).verse as i64;
        // "goes to twenty three" reads on; a number before the verse being read ("reduced to five") is talk.
        if !(step == 1 || led && step > 0 && step <= LED_NUMBER_REACH) {
            return false;
        }
        let gap = if self.range.queue.is_empty() { BARE_NUMBER_MAX_GAP_MS } else { BARE_NUMBER_MAX_GAP_RANGE_MS };
        if self.screen.up.is_none_or(|(_, at)| now.saturating_sub(at) > gap) {
            return false;
        }
        self.throttle.bare_number_at = now;
        // "2 Samuel chapter 5:18" then "to 20" after a pause: the passage's end, not a jump to verse 20
        // (Oyedepo, held-out replay). The verse cited stays up; the passage reads on from it.
        let just_cited = self.screen.last_detected.is_some_and(|(v, at, m)| v == base && matches!(m, Method::Direct | Method::ContextCitation) && now.saturating_sub(at) < CITED_RANGE_END_MS);
        // Only "to 20" said on its own: "…and then it goes to twelve" still reads on to verse 12.
        let to_alone = before == Some("to") && words[..at - 1].iter().all(|w| filler(w));
        // …and "verse 12 now to 14": the passage called, its first verse with it.
        let called = (before == Some("to"))
            .then(|| (0..at - 1).rev().find(|&i| !filler(&words[i])))
            .flatten()
            .and_then(|i| consume_number(&words.iter().map(String::as_str).collect::<Vec<_>>(), i, None).filter(|n| n.consumed == 1 && n.value == self.r(base).verse as i64))
            .is_some();
        if (to_alone && just_cited || called) && step > 0 {
            let first = self.r(base).verse as i64;
            let verses: Vec<VerseId> = (first..=num.value).filter_map(|n| self.verse_in_chapter(base, n)).collect();
            if verses.len() > 1 {
                self.set_range(verses.clone(), now);
                self.decide(Candidate::new(verses, Method::Direct, 1.0, Target::Screen), now);
            }
            return true;
        }
        if !self.range.queue.is_empty() && self.range_is_up() && step == 1 {
            self.request_range_advance("the next verse number", now);
            return true;
        }
        if let Some(v) = self.verse_in_chapter(base, num.value) {
            if step != 1 && !self.jump_range_to(v, now) {
                self.clear_range(now);
            }
            self.decide(Candidate::new(vec![v], Method::Continuation, 1.0, Target::Screen), now);
        }
        true
    }

    /// The range's verse is the one on screen (or nothing else is).
    fn range_is_up(&self) -> bool {
        self.screen.up_verse().is_none_or(|u| self.range.current == Some(u))
    }

    /// The verse on screen was just read to its end.
    pub(crate) fn mark_verse_end(&mut self, text: &str, now: u64) {
        let Some(up) = self.screen.up_verse() else { return };
        let words = meaningful_words(self.verse_text(up));
        let tail3 = words[words.len().saturating_sub(3)..].join(" ");
        if !tail3.is_empty() && meaningful_words(text).join(" ").contains(&tail3) {
            self.throttle.verse_end_at = now;
        }
    }

    /// Just after finishing a verse, a number on its own jumps to that verse.
    pub(crate) fn verse_end_jump(&mut self, text: &str, now: u64) -> bool {
        if self.throttle.verse_end_at == 0 || now.saturating_sub(self.throttle.verse_end_at) > VERSE_END_NUMBER_WINDOW_MS {
            return false;
        }
        if now.saturating_sub(self.throttle.verse_jump_at) < VERSE_JUMP_COOLDOWN_MS {
            return false;
        }
        let Some(up) = self.screen.up_verse() else { return false };
        let all = tokens(text);
        // "thirty verse one" is chapter 30 verse 1, not "thirty one" with "verse" left out.
        if all.iter().position(|w| w == "verse").is_some_and(|i| i > 0 && consume_number(&all.iter().map(String::as_str).collect::<Vec<_>>(), i + 1, None).is_some()) {
            return false;
        }
        let words: Vec<&str> = all.iter().map(String::as_str).filter(|w| !filler(w)).collect();
        if words.is_empty() || words.len() > VERSE_JUMP_MAX_WORDS {
            return false;
        }
        let Some(num) = consume_number(&words, 0, None).filter(|n| n.consumed == words.len()) else { return false };
        if num.consumed == 1 && is_ambiguous_number_word(words[0]) {
            return false;
        }
        if num.value == self.r(up).verse as i64 {
            return false;
        }
        self.throttle.verse_end_at = 0;
        self.throttle.verse_jump_at = now;
        let Some(v) = self.verse_in_chapter(up, num.value) else { return false };
        if !self.jump_range_to(v, now) {
            self.clear_range(now);
        }
        self.decide(Candidate::new(vec![v], Method::Continuation, 1.0, Target::Screen), now);
        true
    }

    /// "verse N" in speech still in progress (never a bare number there: an
    /// outline's "number two?" isn't a verse).
    pub(crate) fn interim_partial(&mut self, text: &str, now: u64) {
        self.try_book_verse(now);
        self.retry_bare_fit(now, false);
        if self.book_named_without_chapter(text, now) {
            return;
        }
        let Some(p) = self.k.partials(self.cfg.lang).resolve(text, self.verse_call_context(now), false) else { return };
        let p = self.chapter_said_before(p, text, now);
        let p = self.announced_instead(p, text);
        if names_other_chapter(text, p.citation.chapter) {
            return;
        }
        if self.numbers_said_elsewhere(&p, now) {
            return;
        }
        let Verses::One(verse) = p.citation.verses else { return };
        // A complete number ("verse twenty four") needn't be heard twice: the offline engine's next
        // interim is half a second away, and its final over a second (live 2026-10-28).
        // …and so needn't one that can't grow ("fifteen", "three"); "four" or "twenty" may still be
        // "fourteen" or "twenty four", so those wait for the next word.
        if interim_looks_incomplete(text, self.cfg.lang) && ends_on_growable_number(text, self.cfg.lang) && !ends_on_tens_and_unit(text) {
            return;
        }
        let Some(v) = self.k.id(VerseRef::new(p.citation.book, n16(p.citation.chapter), n16(verse))) else { return };
        if self.called_partial(&p, v, text, now) {
            return;
        }
        let candidate = Candidate::new(vec![v], self.call_method(&p, text), DIRECT_PARTIAL_SCORE, Target::Screen);
        let sent = self.decide(if self.partial_may_send(&p, &[v], text) { candidate } else { candidate.held(Hold::StrayVerseNumber) }, now);
        // The range follows only a call that went up: one only offered mustn't make the verse look
        // up already, so its reading can't send it (Joel 2:11, "…before his army. Verse eleven").
        if sent == Target::Screen {
            self.jump_range_to(v, now);
        }
        self.partial_confirms_context(sent, v, &p, now);
    }

    /// A chapter named without a verse, then its verses said as bare numbers in a sentence of their own:
    /// "Psalm twenty two. We'll read twenty seven and twenty eight." Looked for in each sentence finished
    /// since the chapter was named, as the words come in: the offline engine locks text only at a pause,
    /// and the preacher went on for half a minute, so waiting for the final put the verses up late
    /// (live, 2026-10-29). A sentence still being said may grow, so it waits for its full stop.
    /// A chapter named in the words just heard, waiting for its verse: its numbers may be in the same
    /// words ("Psalm twenty two will read twenty seven and twenty eight." in one final).
    pub(crate) fn chapter_named_now(&self, now: u64) -> bool {
        self.chapter_pending.as_ref().is_some_and(|p| p.at == now)
    }

    /// A chapter named lately still waiting for its verse.
    pub(crate) fn chapter_still_waiting(&self, now: u64) -> bool {
        self.chapter_pending.as_ref().is_some_and(|p| now.saturating_sub(p.at) <= NEXT_NUMBER_WITHIN_MS)
    }

    pub(crate) fn pending_chapter_numbers(&mut self, now: u64) -> bool {
        let Some(p) = self.chapter_pending.clone() else { return false };
        if now.saturating_sub(p.at) > super::core::CHAPTER_NAMED_WAITS_MS || stops_inside_a_number(&self.t.interim) {
            return false;
        }
        let since = self.t.words.text(p.from..self.t.words.end());
        let active = Active { book: Some(p.book), chapter: Some(p.chapter as u32) };
        // The first number said after the chapter is its verse, whatever words come between (owner,
        // 2026-10-30: "Psalm twenty two will read twenty seven and twenty eight", one sentence, went
        // up only when the reading was matched). Then, as before, a later sentence's own bare numbers.
        let next = (now.saturating_sub(p.at) <= NEXT_NUMBER_WITHIN_MS).then(|| self.next_numbers_after_chapter(&since, &p)).flatten();
        // A sentence naming another book has that book's numbers, its chapter misheard or not: "Romans ten … Deuteronomy
        // that one verse six is a fear not." put up Romans 10:6 (live, 2 Jan 2027).
        let others = |s: &str| crate::reference::book_mentions(s, self.k.books, self.cfg.lang).iter().any(|&b| b != p.book);
        let later = since.split_inclusive(['.', '?', '!']).skip(1).filter(|s| s.trim_end().ends_with(['.', '?', '!']) && !others(s));
        for part in next.into_iter().chain(later.filter_map(|s| self.k.partials(self.cfg.lang).resolve(s, active, true))) {
            if part.citation.book != p.book || part.citation.chapter != p.chapter as u32 {
                continue;
            }
            let verses = self.citation_verses(&part.citation);
            let Some(&first) = verses.first() else { continue };
            if verses.len() == 1 && self.called_partial(&part, first, &since, now) {
                self.chapter_resolved_for = Some((p.book, p.chapter));
                self.chapter_pending = None;
                return true;
            }
            if verses.len() > 1 {
                self.set_range(verses.clone(), now);
            }
            let sent = self.decide(Candidate::new(verses, self.partial_method(&part), DIRECT_PARTIAL_SCORE, Target::Screen), now);
            if sent == Target::Screen {
                self.jump_range_to(first, now);
                self.chapter_resolved_for = Some((p.book, p.chapter));
                self.chapter_pending = None;
            }
            self.partial_confirms_context(sent, first, &part, now);
            return true;
        }
        false
    }

    /// The first number said after the waiting chapter's own number, as its verse, or "N and/to M" as
    /// its verses, when the chapter has them. Not when another book, "chapter" or "verse" comes first
    /// (the parser's), when the number counts something ("forty days"), or while it may still grow
    /// ("twenty" of "twenty seven"): a word or a full stop must follow.
    fn next_numbers_after_chapter(&self, since: &str, p: &ChapterPending) -> Option<Partial> {
        let raw: Vec<&str> = since.split_whitespace().collect();
        let owned: Vec<String> = raw.iter().map(|w| w.trim_matches(|c: char| !c.is_alphanumeric() && c != '\'' && c != '-').to_lowercase()).collect();
        let words: Vec<&str> = owned.iter().map(String::as_str).collect();
        let number = |i: usize| (!is_ambiguous_number_word(words.get(i)?)).then(|| consume_number(&words, i, None)).flatten();
        // The chapter's own number, said with the book.
        let at = (0..words.len().min(6)).find(|&i| number(i).is_some())?;
        let chapter = number(at)?;
        if chapter.value != p.chapter as i64 {
            return None;
        }
        let count = self.k.shape.verses(p.book, p.chapter as u32)? as i64;
        let from = at + chapter.consumed;
        // "Psalm one of um, one…": the chapter said again, not its verse (church PC, 6 Dec 2026).
        let mut after = words[from..].iter().filter(|w| !matches!(**w, "um" | "uh" | ""));
        if after.next() == Some(&"of") && after.next().and_then(|w| consume_number(&[w], 0, None)).is_some_and(|n| n.value == chapter.value) {
            return None;
        }
        for i in from..words.len().min(from + NEXT_NUMBER_WITHIN_WORDS) {
            let w = words[i];
            if matches!(w, "verse" | "verses" | "chapter" | "chapters") || self.k.books.alias(w).is_some() {
                return None;
            }
            let Some(a) = number(i) else { continue };
            let mut end = i + a.consumed;
            // A number with "verse" after it is the chapter of the next citation, its book lost: "Proverbs eighteen …
            // [Deuteronomy thirty] one verse six" isn't Proverbs 18:1 (dev build, 24 Nov 2026).
            if matches!(words.get(end).copied(), Some("verse" | "verses" | "chapter" | "chapters")) {
                return None;
            }
            let mut b = None;
            if matches!(words.get(end).copied(), Some("and" | "to" | "through" | "thru" | "till" | "until")) {
                if let Some(n) = number(end + 1) {
                    b = Some(n.value);
                    end += 1 + n.consumed;
                }
            }
            let closed = end < words.len() || raw[end - 1].ends_with(['.', '?', '!', ',']);
            let counts = i.checked_sub(1).is_some_and(|j| COUNTING.contains(&words[j])) || words.get(end).is_some_and(|w| counted(w));
            if !closed || counts || !(1..=count).contains(&a.value) {
                return None;
            }
            let verses = match b {
                Some(b) if b > a.value && b <= count => Verses::Span(a.value as u32, b as u32),
                Some(_) => return None,
                None => Verses::One(a.value as u32),
            };
            return Some(Partial { citation: Citation::new(p.book, p.chapter as u32, verses), chapter_given: false });
        }
        None
    }

    /// A bare "verse N" goes up when its chapter was named aloud. A chapter in play only because a
    /// quote of it was matched may be one the recogniser lost the book of ("Psalm one ten, verse one
    /// to three" heard as "someone wants the rule, verse one to three" with Matthew 24 in play): then,
    /// as for a lapsed context, only the verse's own words in what was just said put it up.
    fn partial_may_send(&self, p: &Partial, verses: &[VerseId], text: &str) -> bool {
        if p.chapter_given || self.sermon.iter().any(|c| c.named && c.book == p.citation.book && c.chapter == Some(n16(p.citation.chapter))) {
            return true;
        }
        // The chapter named without a verse, waiting for it: "go to Ezekiel twelve…", then "go from
        // verse twenty one" is that chapter's verse 21, called out (live, 2026-10-27).
        if self.chapter_pending.as_ref().is_some_and(|c| c.book == p.citation.book && c.chapter as u32 == p.citation.chapter) {
            return true;
        }
        // The sermon's announced passage, however long ago: "Mark chapter four verses twenty one
        // to thirty four" at the start, "verse twenty four" eight minutes in (MacArthur, dev build).
        if self.in_announced_passage(p.citation.book, n16(p.citation.chapter)) {
            return true;
        }
        // A verse of the chapter went up moments ago: the reading is still there ("…verse 12 and
        // then gets us up on our high places, verse 14", Isaiah 58:12 up 9 s before).
        if let Some((up, at)) = self.screen.up {
            let u = self.r(up);
            if u.book == p.citation.book && u.chapter as u32 == p.citation.chapter && self.last_now.saturating_sub(at) < PARTIAL_CHAPTER_UP_MS {
                return true;
            }
        }
        self.own_word_heard(verses, text)
    }

    /// "verse N" taken against the chapter cited in passing, when the words fit verse N of the
    /// sermon's announced passage better: Luke 6:38 cited, then "whoever has, verse twenty five, to
    /// him more shall be given" is Mark 4:25, not Luke 6:25 (MacArthur, dev build 2026-10-20).
    fn announced_instead(&self, mut p: Partial, text: &str) -> Partial {
        let Verses::One(n) = p.citation.verses else { return p };
        // "the next chapter verse one" taken already, on an earlier part of the same speech: the chapter
        // it moved to is now the one in play, so it mustn't move again (30:1, then 31:1).
        let lower = text.to_lowercase();
        let step: i64 = if lower.contains("next chapter") || lower.contains("following chapter") { 1 } else if lower.contains("previous chapter") || lower.contains("last chapter") { -1 } else { 0 };
        if step != 0 && p.chapter_given {
            let up = self.screen.up_verse().map(|u| self.r(u));
            if up.is_some_and(|u| u.book == p.citation.book && u.verse as u32 == n && u.chapter as i64 == p.citation.chapter as i64 - step) {
                p.citation.chapter = (p.citation.chapter as i64 - step) as u32;
                return p;
            }
        }
        // Just after the verse cited in passing, the number reads on from it ("John 3:16 … verse 17").
        if let Some((book, chapter, v, _)) = self.passing.filter(|_| self.chapter_pending.is_some() && !p.chapter_given) {
            if (v as u32 + 1..=v as u32 + PASSING_READS_ON).contains(&n) {
                p.citation.book = book;
                p.citation.chapter = chapter as u32;
                return p;
            }
        }
        if p.chapter_given {
            return p;
        }
        if let Some(q) = self.passage_read_before(&p, n) {
            return q;
        }
        if self.in_announced_passage(p.citation.book, n16(p.citation.chapter)) {
            return p;
        }
        if let Some(q) = self.sermon_passage_instead(&p, n, false) {
            return q;
        }
        let spoken = format!("{} {text}", self.recent_speech_seconds(20).join(" "));
        let here = self.k.id(VerseRef::new(p.citation.book, n16(p.citation.chapter), n16(n))).map_or(0.0, |h| self.shared_weight(h, &spoken).0);
        let best = self
            .announced
            .iter()
            .filter(|(b, c, _)| self.in_announced_passage(*b, *c))
            .filter_map(|(b, c, _)| self.k.id(VerseRef::new(*b, *c, n16(n))).map(|id| (*b, *c, self.shared_weight(id, &spoken).0)))
            .max_by(|x, y| x.2.total_cmp(&y.2));
        if let Some((book, chapter, w)) = best {
            if w >= here + super::ranges::CHAPTER_KEYWORD_MIN_MARGIN * 2.0 {
                p.citation.book = book;
                p.citation.chapter = chapter as u32;
            }
        }
        p
    }

    /// "verse N" that is the next verse of the passage read just before one verse of another chapter
    /// went up: "…bring it to me. And God is able to make all grace abound to you… For this, verse 14"
    /// is the 1 Kings 17 reading going on from 13, not 2 Corinthians 9:14. Not when the number also
    /// reads on from the verse quoted.
    fn passage_read_before(&self, p: &Partial, n: u32) -> Option<Partial> {
        let here = (p.citation.book, n16(p.citation.chapter));
        let lately = || {
            self.screen
                .recent_detections
                .iter()
                .filter(|(_, at)| self.last_now.saturating_sub(**at) <= super::scoring::SAME_BOOK_WINDOW_MS)
                .map(|(v, at)| (self.r(*v), *at))
        };
        let mut up_here = lately().filter(|(r, _)| (r.book, r.chapter) == here);
        let (quoted, quoted_at) = up_here.next()?;
        if up_here.next().is_some() || (quoted.verse as u32..=quoted.verse as u32 + PASSING_READS_ON).contains(&n) {
            return None;
        }
        let (read, _) = lately()
            .filter(|(r, at)| (r.book, r.chapter) != here && r.verse as u32 + 1 == n && *at <= quoted_at)
            .max_by_key(|(_, at)| *at)?;
        self.k.id(VerseRef::new(read.book, read.chapter, n16(n)))?;
        let mut q = p.clone();
        q.citation.book = read.book;
        q.citation.chapter = read.chapter as u32;
        Some(q)
    }

    /// "verse N" said while a chapter only quoted in passing is in play: the sermon's own passage instead
    /// (the chapter waiting for its verse, the announced passage, or the chapter named last). After the
    /// reading has lapsed (`lapsed`), only when the number points back before the verses of it put up.
    fn sermon_passage_instead(&self, p: &Partial, n: u32, lapsed: bool) -> Option<Partial> {
        // The sermon's own passage stays, wherever in it the number points ("in Vers 4" after 2:13 in an
        // Ephesians 2 sermon, de-dalinger-epheser2).
        if self.in_announced_passage(p.citation.book, n16(p.citation.chapter)) {
            return None;
        }
        // A chapter in play only because a verse of it was matched on its wording, never named: a verse
        // number said now belongs to the sermon's announced passage. "Escondidas con Cristo en Dios"
        // matched Colossians 3:3 in a Romans 8 sermon, and "noten el versículo 2" went up as Colossians
        // 3:2 (es-michelen-romanos8; also Romans 10:8, pt Ephesians 1:17).
        // Being read (two of its verses up lately) is not in passing: "verse 12 … verse 14" in Isaiah 58,
        // matched on its words, never named (oyedepo-kingdomlaw).
        let named = self.sermon.iter().any(|c| c.named && c.book == p.citation.book && c.chapter == Some(n16(p.citation.chapter)))
            || self.chapter_pending.as_ref().is_some_and(|c| (c.book, c.chapter) == (p.citation.book, n16(p.citation.chapter)));
        // Its verses up lately.
        let up: Vec<u32> = self
            .screen
            .recent_detections
            .iter()
            .filter(|(v, at)| self.last_now.saturating_sub(**at) <= super::core::CONTEXT_WINDOW_MS && (self.r(**v).book, self.r(**v).chapter as u32) == (p.citation.book, p.citation.chapter))
            .map(|(v, _)| self.r(*v).verse as u32)
            .collect();
        let (up_lately, lowest_up) = (up.len(), up.iter().min().copied());
        // …or, named or not, only a verse or two of it up, and the number points back before them: the
        // preacher has left it ("1 Corintios 6:19-20" in a Romans 8 sermon, then "vean el versículo 11"
        // is Romans 8:11; es-michelen-romanos8). A reading going on moves forward.
        let left_behind = up_lately <= 2 && lowest_up.is_some_and(|low| n < low);
        if (!lapsed && !named && up_lately <= 1) || left_behind {
            // The chapter named and waiting for its verse, else the announced passage, else the chapter
            // named last ("Pablo nos dice también en romanos capítulo 8…").
            let here = (p.citation.book, n16(p.citation.chapter));
            let waiting = self.chapter_pending.as_ref().map(|c| (c.book, c.chapter)).filter(|bc| *bc != here);
            let announced = || self.announced.iter().rev().find(|(b, c, _)| self.in_announced_passage(*b, *c) && (*b, *c) != here).map(|(b, c, _)| (*b, *c));
            let named_last = || {
                self.sermon.iter().rev().filter(|c| c.named && self.last_now.saturating_sub(c.at) <= super::core::CONTEXT_WINDOW_MS).find_map(|c| c.chapter.map(|ch| (c.book, ch))).filter(|bc| *bc != here)
            };
            if let Some((b, c)) = waiting.or_else(announced).or_else(named_last) {
                if self.k.id(VerseRef::new(b, c, n16(n))).is_some() {
                    let mut q = p.clone();
                    q.citation.book = b;
                    q.citation.chapter = c as u32;
                    return Some(q);
                }
            }
        }
        None
    }

    /// An identifying word of one of the verses in what was just said, not two everyday ones
    /// ("one", "down" for Matthew 24:2 in "verse one to three. Sit down").
    fn own_word_heard(&self, verses: &[VerseId], text: &str) -> bool {
        let spoken = format!("{} {text}", self.recent_speech_seconds(20).join(" "));
        let said: HashSet<String> = meaningful_words(&spoken).iter().map(|w| stem_lite(w)).collect();
        verses.iter().any(|v| meaningful_words(self.verse_text(*v)).iter().any(|w| self.k.lexicon.idf_of(w) >= PARTIAL_OWN_WORD_MIN_IDF && said.contains(&stem_lite(w))))
    }

    /// "Romans 8:28 — sorry, verse 31": the verse named after a correction word
    /// replaces the one just cited in the same breath. (Said in a later
    /// segment, "sorry, verse 31" is an ordinary "verse N" already.)
    pub(crate) fn spoken_correction(&mut self, text: &str, is_final: bool, now: u64) -> bool {
        let Some(m) = CORRECTION_WORD.find_iter(text).last() else { return false };
        let tail = text[m.end()..].trim_start();
        if !VERSE_OR_CHAPTER_NEXT.is_match(tail) || !self.reading.is_valid(now) {
            return false;
        }
        if is_final {
            self.final_partial(tail, None, now)
        } else {
            self.interim_partial(tail, now);
            false
        }
    }

    /// "Genesis chapter 21 verse 1 and then we go to verse 6", said as one breath, is a range call
    /// (owner, 2026-10-31): 21:1 up, then 21:6 as the reading reaches it, as "verses 1 and 6"
    /// already were. Missed before: the citation took the stretch and its trailing
    /// verse went unread.
    pub(crate) fn next_step_verse(&mut self, text: &str, now: u64) -> bool {
        let Some(m) = NEXT_STEP.find_iter(text).last() else { return false };
        let tail = text[m.end()..].trim_start();
        if !VERSE_OR_CHAPTER_NEXT.is_match(tail) || !self.reading.is_valid(now) {
            return false;
        }
        let Some(p) = self.k.partials(self.cfg.lang).resolve(tail, self.verse_call_context(now), true) else { return false };
        let next = self.citation_verses(&p.citation);
        let Some(&first_next) = next.first() else { return false };
        // What this breath's citation called, in the same chapter: the range it set ("verses 1 and 2,
        // then we go to verse 6"), else the verse up.
        let up = self.screen.up_verse();
        let mut verses: Vec<VerseId> = match up {
            Some(u) if !self.range.soft && self.range.all.contains(&u) => self.range.all.clone(),
            _ => up.into_iter().collect(),
        };
        let same_chapter = |e: &Self, v: VerseId| {
            let (a, b) = (e.r(v), e.r(first_next));
            a.book == b.book && a.chapter == b.chapter
        };
        if verses.is_empty() || !verses.iter().all(|&v| same_chapter(self, v)) {
            return false;
        }
        for v in next {
            if !verses.contains(&v) {
                verses.push(v);
            }
        }
        verses.sort();
        if verses.len() < 2 {
            return false;
        }
        self.set_range(verses.clone(), now);
        self.decide(Candidate::new(verses, Method::Direct, 1.0, Target::Screen), now) == Target::Screen
    }

    /// "verse N" said once the reading context has lapsed, against the
    /// passage still on screen ("…direct thy paths. Verse six"). Only with
    /// "verse" said: a bare number long after the reading means nothing.
    pub(crate) fn on_screen_partial(&mut self, text: &str, is_final: bool, now: u64) -> bool {
        let Some((up, at)) = self.screen.up else { return false };
        if self.reading.is_valid(now) || now.saturating_sub(at) > ON_SCREEN_CONTEXT_MS {
            return false;
        }
        if !is_final && interim_looks_incomplete(text, self.cfg.lang) && !ends_on_tens_and_unit(text) {
            return false;
        }
        let r = self.r(up);
        let active = Active { book: Some(r.book), chapter: Some(r.chapter as u32) };
        let Some(p) = self.k.partials(self.cfg.lang).resolve(text, active, false) else { return false };
        // A number pointing back before the verse or two of a passage quoted in passing is the sermon's
        // passage again (1 Corinthians 6:19-20 up, then "vean el versículo 11" in a Romans 8 sermon).
        let p = match p.citation.verses {
            Verses::One(n) if !p.chapter_given => self.passage_read_before(&p, n).or_else(|| self.sermon_passage_instead(&p, n, true)).unwrap_or(p),
            _ => p,
        };
        let verses = self.citation_verses(&p.citation);
        if verses.is_empty() || verses.contains(&up) {
            return false;
        }
        // The context has lapsed, so the preacher may have moved to a passage
        // never named: only an identifying word of the verse in what was just
        // said puts it up; otherwise it is offered. Not in the sermon's announced passage: that is
        // where the preacher is (MacArthur's "go back to verse thirteen" in Mark 4), nor when going back is said.
        if !self.in_announced_passage(r.book, r.chapter) && !back_to_verse(text) && !self.own_word_heard(&verses, text) {
            self.decide(Candidate::new(verses, partial_method(&p), DIRECT_PARTIAL_SCORE, Target::Suggestions).held(Hold::VerseNumberAfterLapse), now);
            return true;
        }
        if verses.len() > 1 {
            self.set_range(verses.clone(), now);
        }
        let sent = self.decide(Candidate::new(verses.clone(), self.call_method(&p, text), DIRECT_PARTIAL_SCORE, Target::Screen), now);
        self.partial_confirms_context(sent, verses[0], &p, now);
        true
    }

    /// "verse N" (or "verses 3 to 5") in a final, against the passage being read.
    pub(crate) fn final_partial(&mut self, text: &str, prev: Option<&(String, u64)>, now: u64) -> bool {
        if self.book_named_without_chapter(text, now) {
            return true;
        }
        if self.announces_different_book(text, prev.cloned(), now) {
            return false;
        }
        // "…start from verse" | "one": joined across the split, but only if the
        // verse fits what's being said.
        let prev_tail = prev.map(|(p, _)| p.trim().trim_end_matches(['.', ',', '!', '?']).split_whitespace().last().unwrap_or("").to_lowercase()).unwrap_or_default();
        let carried = matches!(prev_tail.as_str(), "verse" | "verses")
            && prev.is_some_and(|(_, at)| self.t.segment_started.saturating_sub(*at) < PREV_FINAL_JOIN_WINDOW_MS)
            && opens_with_number(text);
        let query = if carried { format!("verse {text}") } else { text.to_string() };
        let Some(p) = self.k.partials(self.cfg.lang).resolve(&query, self.verse_call_context(now), true) else { return false };
        let p = self.chapter_said_before(p, &query, now);
        if names_other_chapter(&query, p.citation.chapter) || self.numbers_said_elsewhere(&p, now) {
            return false;
        }
        let p = self.announced_instead(p, &query);
        let verses = self.citation_verses(&p.citation);
        if verses.is_empty() || !carried && self.number_said_alone_points_back(text, &p) {
            return false;
        }
        if verses.len() == 1 && self.called_partial(&p, verses[0], &query, now) {
            return true;
        }
        if carried && matches!(p.citation.verses, Verses::One(_)) {
            let spoken = format!("{} {text}", prev.map_or("", |(t, _)| t.as_str()));
            if !self.shares_words_with(verses[0], &spoken) {
                return false;
            }
        }
        let one = verses.len() == 1;
        let outside_range = one && !self.range.all.contains(&verses[0]);
        if !one {
            self.set_range(verses.clone(), now);
        }
        let candidate = Candidate::new(verses.clone(), self.call_method(&p, text), DIRECT_PARTIAL_SCORE, Target::Screen);
        let sent = self.decide(if self.partial_may_send(&p, &verses, text) { candidate } else { candidate.held(Hold::StrayVerseNumber) }, now);
        // A demoted stray number mustn't destroy the range, nor move it: "he says in verse three" of another chapter, only
        // offered, took a passage read minutes before back to its third verse, and it read on by itself (Stanley, 22 Dec 2026).
        if sent == Target::Screen {
            if outside_range {
                self.clear_range(now);
            } else if one {
                self.jump_range_to(verses[0], now);
            }
        }
        self.partial_confirms_context(sent, verses[0], &p, now);
        true
    }

    /// A number with no "verse" said, before the verse up in its chapter, is talk, as in `bare_number_continuation`: "you go and
    /// walk for an hour or" | "two" put Jeremiah 23:2 up after 23:40 (live, 21 Dec 2026).
    fn number_said_alone_points_back(&self, text: &str, p: &Partial) -> bool {
        let (Verses::One(n), Some(up)) = (&p.citation.verses, self.screen.up_verse()) else { return false };
        let up = self.r(up);
        !p.chapter_given
            && (up.book, up.chapter as u32) == (p.citation.book, p.citation.chapter)
            && *n < up.verse as u32
            && self.k.partials(self.cfg.lang).resolve(text, Active { book: Some(up.book), chapter: Some(up.chapter as u32) }, false).is_none()
    }

    /// "verse N" whose chapter was said in the finals just before: "Er geht im Kapitel 12" | "los," |
    /// "in Vers 1 und Vers 2" is Romans 12:1, not verse 1 of the chapter being read (de-reger-roemer12).
    fn chapter_said_before(&self, p: Partial, text: &str, now: u64) -> Partial {
        if p.chapter_given {
            return p;
        }
        let n = self.t.finals.len();
        let before: Vec<&str> = self.t.finals.iter().take(n.saturating_sub(1)).skip(n.saturating_sub(3))
            .filter(|f| now.saturating_sub(f.at) < super::citations::PREV_FINAL_JOIN_WINDOW_MS)
            .map(|f| f.text.as_str())
            .collect();
        if before.is_empty() {
            return p;
        }
        let joined = format!("{} {text}", before.join(" "));
        // "Let's go to the next chapter" | "verse five": the chapter was already moved to.
        if self.throttle.chapter_step_at.is_some_and(|at| now.saturating_sub(at) < super::citations::PREV_FINAL_JOIN_WINDOW_MS) {
            return p;
        }
        match self.k.partials(self.cfg.lang).resolve(&joined, self.verse_call_context(now), true) {
            Some(q) if q.chapter_given && q.citation.book == p.citation.book && q.citation.verses == p.citation.verses => q,
            _ => p,
        }
    }

    /// A verse cited with its chapter in the same breath as the verse up waits for its reading (called.rs): "…the
    /// second Corinthians chapter nine and verse fifteen and Luke chapter two and verse ten" is the citation
    /// path's case too, whether the verse came up through the full citation or through the chapter and verse said
    /// in parts (live, 18 Dec 2026: three verses on the screen in six seconds).
    fn called_partial(&mut self, p: &Partial, v: VerseId, text: &str, now: u64) -> bool {
        if self.partial_method(p) != Method::ContextCitation || !self.names_chapter_since_citation() || !self.called_with_another(v, text, now) {
            return false;
        }
        self.wait_called(v, now);
        true
    }

    fn partial_confirms_context(&mut self, sent: Target, v: VerseId, p: &Partial, now: u64) {
        // "chapter one verse thirteen" resolved in the book being read: no longer a citation
        // waiting for its book (Habakkuk 1:13 took it, Piper, dev build).
        if sent == Target::Screen && p.chapter_given {
            self.cites.bare = None;
        }
        let up_already = self.screen.recent_detections.get(&v).is_some_and(|t| now.saturating_sub(*t) < PARTIAL_CONFIRM_MAX_AGE_MS);
        if sent == Target::Screen || up_already {
            self.reading.update(p.citation.book, Some(p.citation.chapter), now);
            self.chapter_pending = None;
        }
    }

    /// At least two (or all, if fewer) of the meaningful words said are the verse's.
    pub(crate) fn shares_words_with(&self, v: VerseId, spoken: &str) -> bool {
        let said: HashSet<String> = meaningful_words(spoken).iter().map(|w| stem_lite(w)).collect();
        let need = said.len().min(2);
        if need == 0 {
            return false;
        }
        let verse: HashSet<String> = meaningful_words(&self.match_text(v)).iter().map(|w| stem_lite(w)).collect();
        verse.iter().filter(|w| said.contains(*w)).count() >= need
    }
}

/// The last "verse N" said has another chapter's number just before it ("…the throne in that one
/// verse six" while Proverbs 18 waited: chapter one, a book misheard, not Proverbs 18:6, 13 Nov 2026).
fn names_other_chapter(text: &str, chapter: u32) -> bool {
    let words: Vec<String> = text.split_whitespace().map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase()).collect();
    let Some(at) = words.iter().rposition(|w| w == "verse" || w == "verses") else { return false };
    let before: Vec<&str> = words[at.saturating_sub(3)..at].iter().map(String::as_str).collect();
    // The number that ends right before "verse", read from as early as it can start ("twenty one").
    let said = (0..before.len()).find_map(|s| consume_number(&before, s, None).filter(|n| s + n.consumed == before.len()).map(|n| (s, n)));
    // A number that is itself a verse in a list ("verse five, verse seven") isn't a chapter.
    // Nor is a count of verses ("the first three verses").
    let listed = |s: usize| s > 0 && matches!(before[s - 1], "verse" | "verses" | "and" | "to" | "through" | "first" | "last" | "opening" | "final" | "closing");
    said.is_some_and(|(s, n)| !listed(s) && n.value != i64::from(chapter))
}

fn partial_method(p: &Partial) -> Method {
    if p.chapter_given { Method::ContextCitation } else { Method::DirectPartial }
}

impl Engine {
    /// "Go back to verse two" says to go there; a verse number on its own may lean on a chapter left behind.
    fn call_method(&self, p: &Partial, text: &str) -> Method {
        if !p.chapter_given && back_to_verse(text) { Method::Continuation } else { self.partial_method(p) }
    }

    /// A verse called out for the chapter named and waiting for it ("go to Ezekiel twelve", then "go
    /// from verse twenty one") is a citation said in two parts, not a guess from context.
    fn partial_method(&self, p: &Partial) -> Method {
        // In another language, "el versículo 5" in the sermon's announced passage is the preacher citing
        // it: a reading in an old translation's words can't confirm it as English readings do
        // (es-michelen-romanos8, pt-elizeu-romanos1). Once the words have settled: "versículo 23, Juan
        // 14" names its book after the number.
        let announced_elsewhere_lang = self.cfg.lang != crate::reference::Lang::En && self.t.interim.is_empty() && self.in_announced_passage(p.citation.book, n16(p.citation.chapter));
        if announced_elsewhere_lang || self.chapter_pending.as_ref().is_some_and(|c| c.book == p.citation.book && c.chapter as u32 == p.citation.chapter) {
            Method::ContextCitation
        } else {
            partial_method(p)
        }
    }

}
