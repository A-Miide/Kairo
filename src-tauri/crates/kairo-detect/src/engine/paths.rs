//! The text-matching paths: followed word by word (stream), read word for
//! word (verbatim), and loosely by identifying words (fingerprint) —
//! `detection-spec/03` and `06`.

use std::collections::{HashMap, HashSet};

use kairo_bible::{Book, VerseId, VerseRef};

use super::core::{Candidate, Engine, CONTEXT_WINDOW_MS, NAMED_PERSON_WINDOW_MS};
use super::correction::Match;
use super::decide::CORROBORATING_QUOTE_COVERAGE;
use super::event::Effect;
use super::evidence::{explained_better_by, meaningful_words, stem_lite};
use super::scoring::{SAME_BOOK_WINDOW_MS, STREAM_IDF_FULL_CONFIDENCE, VERBATIM_CERTAIN_IDF};
use super::twins::TwinOutcome;
use super::types::{Evidence, Hold, Method, Target};
use crate::lexical::text::norm;
use crate::lexical::{fingerprint, read_share, said_to_the_listener, topic_library, verbatim, verbatim_in_order, Confidence, RecentCitation, StreamMatcher, Tier, VerbatimHit};
use crate::reference::book_mentions;

/// A verse's words matched in its order, weighing this much, are a strong match: sent when no other
/// verse comes close, offered when one does (unique_phrase).
const UNIQUE_PHRASE_IDF: f32 = 11.0;
/// A strong match scores at least this (the search's own score) to be sent, this to be offered.
const UNIQUE_PHRASE_SEND_SCORE: f32 = 0.60;
const UNIQUE_PHRASE_OFFER_SCORE: f32 = 0.50;
/// Another verse scoring this share of the best one, and matching this share of its weight, is close
/// enough that the phrase isn't unique.
const UNIQUE_PHRASE_RIVAL: f32 = 0.8;
const UNIQUE_PHRASE_RIVAL_WEIGHT: f32 = 0.75;
/// The score a unique phrase is sent with.
const UNIQUE_PHRASE_SCORE: f32 = 0.90;
const VERBATIM_AUTOSEND_MIN: f32 = 0.95;
/// Words this rare of a verse the reading passed, this many of them said again, mean it's being read
/// again: one alone is talk about it ("by this anointing" put James 5:14 back, church PC, 6 Dec 2026).
const SAID_AGAIN_MIN_IDF: f32 = 5.0;
const SAID_AGAIN_MIN_WORDS: usize = 2;
/// said_whole: the shortest utterance, and the share of it found in the verse in order.
const WHOLE_MIN_WORDS: usize = 6;
const WHOLE_SHARE: f32 = 0.9;
const WHOLE_LONG_WORDS: usize = 10;
const WHOLE_LONG_SHARE: f32 = 0.8;
const WHOLE_MIN_WEIGHTY: u32 = 2;
/// A quote this complete feeds the sermon's context and reading mode.
const READ_SIMILARITY: f32 = 0.92;
const CLAUSE_WINDOW_WORDS: usize = 14;
const CLAUSE_WINDOW_STEP: usize = 7;
const VERBATIM_MIN_WORDS: usize = 6;
const VERBATIM_LIMIT: usize = 3;
/// Two verses carrying this share of each other's matched weight can't be told apart by what was said.
const SAME_WEIGHT: f32 = 0.98;
/// Enough results to see every verse the search weighs: whether a phrase is one verse's own.
const UNIQUE_PHRASE_SEARCH: usize = 300;
/// Two verses matched this evenly, in different places, are the same words.
/// A verse number said this recently picks between word-for-word matches.
const VERSE_NUMBER_SAID_MS: u64 = 20_000;
/// A verse read just before a partial quote of the next one vouches for it (in seconds of speech).
const READ_BEFORE_MS: u64 = 30_000;
/// Share of that verse's identifying weight read in one run.
const READ_BEFORE_SHARE: f32 = 0.85;
/// Word-for-word matches in other places this close to the best are the same saying.
const VERBATIM_TWIN_SPREAD: f32 = 0.10;
/// Shared opening wording: two confirmed alignments this close are tied.
const TIE_MATCHED: u32 = 2;
const TIE_BREAK_CONTINUITY_WINDOW_MS: u64 = 8_000;
const CROSSCHECK_MIN_IDF: f32 = 10.0;
const CROSSCHECK_COOLDOWN_MS: u64 = 20_000;
/// "The book of", a book's name and a chapter: the words that name a passage before it is read.
const BOOK_NAMED_WORDS: usize = 8;
const CROSSCHECK_WORDS: usize = 100;
const STREAM_MIN_WEIGHTY_WORDS: u32 = 3;
/// …and one word at least this identifying.
const STREAM_MIN_PEAK_IDF: f32 = 4.0;
const STREAM_RELATIVE_MS: u64 = 10_000;
const SHOWN_RECENTLY_MS: u64 = 60_000;
const ANCHOR_DEPTH: u32 = 4;
/// Fingerprint suggestions.
const SUGGESTION_MIN_SCORE: f32 = 0.87;
const SCOPED_MIN_SCORE: f32 = 0.60;
const SCOPED_MARGIN: f32 = 0.03;
const DIRECT_REF_SUPPRESS_MS: u64 = 4_000;
const FINGERPRINT_MIN_WORDS: usize = 4;
const FINGERPRINT_FALLBACK_WORDS: usize = 40;
const FINGERPRINT_LIMIT: usize = 5;
const TOPIC_BUILD_INTERVAL_MS: u64 = 60_000;
const TOPIC_WORD_MIN_COUNT: f32 = 2.0;
const TOPIC_WORD_MIN_IDF: f32 = 3.0;
const TOPIC_MAX_WORDS: usize = 20;
const TOPIC_DECAY: f32 = 0.5;
const READING_MODE_WINDOW_MS: u64 = 30_000;
const READING_MODE_HITS: u32 = 3;
/// Reading mode ends after this long with no passage read word for word.
const READING_MODE_LAPSE_MS: u64 = 90_000;

/// A phrase of the speech found in this few verses or fewer, one of them in the passage being read, is the passage
/// going on: a text match in another book for the same words is only offered (Psalm 79:11 for Ephesians 1:19, offline
/// and live, 13-19 Nov 2026).
const PASSAGE_ANCHOR_MAX_DF: u8 = 6;

/// A stream hit, as ranked and remembered.
#[derive(Clone, Copy, Debug)]
pub(crate) struct StreamHit {
    pub verse: VerseId,
    pub confirmed: bool,
    pub matched: u32,
    pub matched_idf: f32,
    pub via_backward: bool,
    pub backward_gap: u32,
    pub weighty: u32,
    /// The weightiest aligned word.
    pub peak_idf: f32,
    /// …that the other verses opening with the same phrase lack.
    pub distinct_peak_idf: f32,
    pub df: u8,
    pub idf: f32,
    pub similarity: f32,
}

impl StreamHit {
    fn evidence(&self) -> Evidence {
        Evidence {
            similarity: Some(self.similarity),
            matched_idf: self.confirmed.then_some(self.matched_idf),
            confirmed: self.confirmed,
            matched: Some(self.matched),
            df: (!self.confirmed).then_some(self.df),
            idf: (!self.confirmed).then_some(self.idf),
            ..Default::default()
        }
    }

    fn weight(&self) -> f32 {
        if self.confirmed { self.matched_idf } else { self.idf }
    }
}

/// A word of the live text the follower has heard, and how the follower stood just before it.
pub(crate) struct FedWord {
    word: String,
    before: StreamMatcher,
}

#[derive(Default)]
pub(crate) struct PathState {
    /// The live text's words the follower has heard, oldest first.
    pub(crate) fed: Vec<FedWord>,
    /// Verses the stream anchored on lately, for siblings and rivals.
    anchors: HashMap<VerseId, (StreamHit, u64)>,
    crosscheck_rejected: HashMap<VerseId, u64>,
    topic_counts: HashMap<String, f32>,
    topic_built_at: u64,
    pub(crate) topic_library: Option<HashSet<VerseId>>,
    /// While the stream's newest words are being decided: the chapter on screen, when those same words
    /// also matched a verse further on in it. A text match from another book then waits to be offered
    /// (see `decide`): the preacher is going on in the passage, not leaving it.
    pub(crate) passage_competes: Option<(Book, u16)>,
    /// A word-for-word quote held for a second opinion: its chapter, and when (decide.rs).
    pub(crate) held_quote: Option<(Book, u16, u64)>,
}

#[derive(Default)]
pub(crate) struct ReadingMode {
    active: bool,
    chapter: Option<(Book, u16)>,
    /// When each recent near-complete quote was heard (only the last half minute's count).
    hits: Vec<u64>,
    last_reset: u64,
    /// The last near-complete quote.
    last_hit: u64,
}

impl ReadingMode {
    pub fn chapter(&self) -> Option<(Book, u16)> {
        if self.active { self.chapter } else { None }
    }
}

/// Words that introduce a quote.
static QUOTE_LEAD_IN: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
    regex::Regex::new(r"(?i)\b(?:the bible says|bible says|it is written|the scripture says|scripture says|the word says|god says|jesus said|paul said|he said|it says)\b,?").unwrap()
});

/// Clauses at punctuation (6+ words), long ones also cut into overlapping
/// windows, and the whole text last.
fn clause_list(text: &str, min_words: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for clause in text.split(['.', '!', '?', ',', ';']).map(str::trim) {
        let words: Vec<&str> = clause.split_whitespace().collect();
        if words.len() < min_words {
            continue;
        }
        out.push(clause.to_string());
        if words.len() > CLAUSE_WINDOW_WORDS + CLAUSE_WINDOW_STEP {
            let mut i = 0;
            while i + CLAUSE_WINDOW_WORDS < words.len() {
                out.push(words[i..i + CLAUSE_WINDOW_WORDS].join(" "));
                i += CLAUSE_WINDOW_STEP;
            }
            out.push(words[words.len() - CLAUSE_WINDOW_WORDS..].join(" "));
        }
    }
    // The words after a lead-in, on their own: "you know the Bible says I can do all things through
    // Christ" scored whole was diluted by the five words before the quote (path audit).
    if let Some(m) = QUOTE_LEAD_IN.find_iter(text).last() {
        out.push(text[m.end()..].trim().to_string());
    }
    out.push(text.to_string());
    let mut seen = HashSet::new();
    out.into_iter().filter(|c| c.split_whitespace().count() >= min_words && seen.insert(c.clone())).collect()
}

impl Engine {
    /// The best verbatim results over several texts (stopping at a near-complete quote).
    /// The best results over several texts, and the text they came from.
    /// `passed`: verses not to be found (the reading has gone beyond them).
    fn verbatim_batch(&self, texts: &[String], min_words: usize, passed: impl Fn(VerseId) -> bool) -> (Vec<VerbatimHit>, String) {
        // Another verse carries the same weight of what was said: this much of the speech can't
        // tell them apart yet (John 3:15 and 3:16 share "should not perish, but have").
        let ambiguous = |r: &[VerbatimHit]| {
            r.get(1).is_some_and(|b| matches!((r[0].matched_idf, b.matched_idf), (Some(x), Some(y)) if y >= x * SAME_WEIGHT))
        };
        let mut best: (Vec<VerbatimHit>, String) = (Vec::new(), String::new());
        for t in texts {
            let mut r = verbatim(&self.k.lexicon, t, min_words, VERBATIM_LIMIT);
            r.retain(|h| !passed(h.verse));
            if r.is_empty() {
                continue;
            }
            // A clear result beats an ambiguous one: the longer text that follows tells them apart.
            if best.0.is_empty() || r[0].score > best.0[0].score || (ambiguous(&best.0) && !ambiguous(&r)) {
                best = (r, t.clone());
            }
            // A near-complete, unambiguous quote ends the search.
            if best.0[0].score >= READ_SIMILARITY && !ambiguous(&best.0) {
                break;
            }
        }
        best
    }

    /// What the search box would find in this stretch of speech: the verse's words in its order (a run,
    /// or in order with gaps), carrying real weight. Sent only when they are an unbroken run of the
    /// verse's words, no other verse comes close and the words have settled (a final, not the
    /// recogniser's first guess): "the same yesterday today and forever", Hebrews 13:8. Offered when
    /// the match needed gaps, another verse comes close, or the words may still change. A verse
    /// worded like another ("whosoever shall call upon the name of the Lord shall be saved": Romans
    /// 10:13, Acts 2:21) is offered with it, never sent alone (owner decisions 2026-11-05).
    fn unique_phrase(&mut self, results: &[VerbatimHit], found_in: &str) -> Option<Candidate> {
        let first = *results.first()?;
        let weight = first.matched_idf?;
        if first.tier == Tier::Phrases4 || weight < UNIQUE_PHRASE_IDF || first.score < UNIQUE_PHRASE_OFFER_SCORE {
            return None;
        }
        // Close: near on score and on the weight matched ("cast me not away" in Psalm 51:11 scores near
        // Hebrews 10:35 on few words; Mark 7:13 "of none effect" is close to Romans 3:3 on both).
        let close: Vec<VerseId> = results
            .iter()
            .skip(1)
            .filter(|h| h.score >= first.score * UNIQUE_PHRASE_RIVAL && h.matched_idf.is_none_or(|m| m >= weight * UNIQUE_PHRASE_RIVAL_WEIGHT))
            .map(|h| h.verse)
            .collect();
        let twins: Vec<VerseId> = close.iter().copied().filter(|v| self.k.lexicon.twins(first.verse).iter().any(|t| t.verse == *v)).collect();
        let evidence = Evidence { similarity: Some(first.score), matched_idf: Some(weight), ..Default::default() };
        let settled = self.t.interim.is_empty();
        // Only an unbroken run of the verse's words is sent (or one whose only gaps are filler words); a
        // match that needed gaps is offered (owner, 2026-11-05: "I think it should be offered").
        let run = || matches!(first.tier, Tier::Phrase | Tier::LongVerse | Tier::NearRun) && first.score >= UNIQUE_PHRASE_SEND_SCORE;
        // A rival need not cover as much of itself as this verse does: "this is what the Lord, the God of
        // Israel, says" is nearly all of Jeremiah 45:2 and a small part of many longer verses.
        let held_elsewhere = || {
            verbatim_in_order(&self.k.lexicon, found_in, VERBATIM_MIN_WORDS, UNIQUE_PHRASE_SEARCH)
                .iter()
                .any(|h| h.verse != first.verse && matches!(h.tier, Tier::Phrase | Tier::LongVerse | Tier::NearRun) && h.matched_idf.is_some_and(|m| m >= weight * SAME_WEIGHT))
        };
        // A verse turned to the listener is an instruction to the room, not the verse read (process_verbatim).
        let to_the_room = || said_to_the_listener(&self.k.lexicon, first.verse, found_in);
        let mut c = if close.is_empty() && settled && run() && !held_elsewhere() && !to_the_room() {
            let mut c = Candidate::new(vec![first.verse], Method::Verbatim, UNIQUE_PHRASE_SCORE, Target::Screen);
            c.evidence = Evidence { similarity: Some(UNIQUE_PHRASE_SCORE), ..evidence };
            c
        } else {
            let mut verses = vec![first.verse];
            verses.extend(twins);
            // Offered at how closely the words match in order, not at the weight they add up to: that
            // weight scores like a certain quote, and put every loose match over the 0.80 Possible Matches
            // shows (English: 1.2 → 4.0 noise an hour). Only a strong match, or one another method
            // backs, is seen.
            let mut c = Candidate::new(verses, Method::Verbatim, first.score, Target::Suggestions).held(Hold::QuoteBelowBar);
            c.evidence = Evidence { similarity: Some(first.score), ..Default::default() };
            c
        };
        c.unique_phrase = true;
        self.note(|e| format!("unique phrase {} → {:?}, close {:?}", c.verses.iter().map(|v| e.label(*v)).collect::<Vec<_>>().join(", "), c.intent, close.iter().map(|v| e.label(*v)).collect::<Vec<_>>()));
        Some(c.from_text(found_in))
    }

    pub(crate) fn process_verbatim(&mut self, text: &str, rescan: bool, latest: &str, now: u64) {
        let texts = clause_list(text, VERBATIM_MIN_WORDS);
        if texts.is_empty() {
            return;
        }
        // An earlier verse of the passage up, still in the end-of-utterance window, is not looked
        // for again: read near-complete, it ended the search before the verse being read was tried
        // (Psalm 149:4 found again while 149:6 was read, live 2026-10-26).
        let certain = |h: &VerbatimHit| h.score >= VERBATIM_AUTOSEND_MIN || h.matched_idf.is_some_and(|m| m >= VERBATIM_CERTAIN_IDF);
        let (results, found_in) = {
            // Nor the verse up once none of the newest words are its own: still in the window, it was found first and kept
            // the next verse waiting (Mark 6:13 3 s, 21 Dec 2026).
            let left = self.screen.up_verse().filter(|u| rescan && !self.shares_words_with(*u, latest));
            let behind = |v: VerseId| self.behind_up(v) || left == Some(v);
            self.verbatim_batch(&texts, VERBATIM_MIN_WORDS, |v| rescan && behind(v))
        };
        // Nothing certain word for word, and the words have settled: what the search box would find, the
        // verse's words in its order with gaps allowed.
        if !rescan && self.t.interim.is_empty() && !results.iter().any(certain) {
            let in_order = verbatim_in_order(&self.k.lexicon, text, VERBATIM_MIN_WORDS, VERBATIM_LIMIT);
            if let Some(c) = self.unique_phrase(&in_order, text) {
                self.decide(c, now);
                return;
            }
        }
        let behind = |v: VerseId| self.behind_up(v);
        let Some(first) = results.first().copied() else { return };
        let screen: Vec<VerbatimHit> = results.iter().copied().filter(certain).collect();
        let evidence = |h: &VerbatimHit| Evidence { similarity: Some(h.score), matched_idf: h.matched_idf, ..Default::default() };

        let Some(&top) = screen.first() else {
            // Below the bar: offered (the scorer's floor drops weak ones).
            self.decide(Candidate::new(vec![first.verse], Method::Verbatim, first.score, Target::Suggestions).evidence(evidence(&first)).from_text(&found_in).held(Hold::QuoteBelowBar), now);
            return;
        };
        let steps_back = behind(top.verse);
        // The end-of-utterance sweep mustn't resurrect a quote the reading has moved past.
        if rescan && (!self.shares_words_with(top.verse, latest) || steps_back) {
            self.decide(Candidate::new(vec![top.verse], Method::Verbatim, top.score, Target::Suggestions).evidence(evidence(&top)).from_text(&found_in).held(Hold::QuoteBehindReading), now);
            return;
        }
        let as_match = |h: &VerbatimHit| Match { verse: h.verse, similarity: h.score, matched_idf: h.matched_idf, method: Method::Verbatim };
        let alternates: Vec<Match> = results.iter().filter(|h| h.verse != top.verse).map(as_match).collect();
        if self.maybe_correct_miscitation(&as_match(&top), text, &alternates, now) {
            return;
        }
        let via_idf = top.score < VERBATIM_AUTOSEND_MIN;
        // A partial quote: another verse the speech touched may explain more of it.
        if via_idf && top.score < CORROBORATING_QUOTE_COVERAGE {
            let mut rivals: Vec<VerseId> = self.stream_anchors_near(top.verse, now);
            rivals.extend(results.iter().map(|h| h.verse).filter(|v| *v != top.verse));
            let texts: Vec<String> = rivals.iter().map(|v| self.match_text(*v)).collect();
            let refs: Vec<&str> = texts.iter().map(String::as_str).collect();
            if explained_better_by(&self.match_text(top.verse), &refs, if rescan { latest } else { text }).is_some() {
                self.decide(Candidate::new(vec![top.verse], Method::Verbatim, top.score, Target::Suggestions).evidence(evidence(&top)).from_text(&found_in).held(Hold::QuoteExplainedElsewhere), now);
                return;
            }
        }
        let score = if via_idf { top.score.max(0.90) } else { top.score };
        // The reading's own verse is vouched for by the passage being read (Romans 8:30 read after a
        // detour to Ephesians 1:5 was held as a lone quote).
        // …and so is the verse after the one on screen: the reading has gone on (Genesis 24:17 quoted with
        // 24:16 up was offered, then sent 17 s late, Oyedepo dev sermon).
        let next_after_screen = self.screen.up_verse().is_some_and(|u| {
            let (u, r) = (self.r(u), self.r(top.verse));
            u.book == r.book && u.chapter == r.chapter && u.verse + 1 == r.verse
        });
        let corroborated = self.ledger.corroborated(self.r(top.verse), Method::Verbatim) || self.read_verse_before(top.verse, now) || self.range.current == Some(top.verse) || next_after_screen;
        // Certain by weight alone (a partial quote) and no other method agrees:
        // offered, never put on screen alone (03-verbatim-and-correction.md).
        // Capped, not just "intent": `intent` is never read, so a four-word
        // phrase like "Jesus Christ from the dead" (weight 18.3) put 1 Peter 1:3
        // on screen on its own (live test, 2026-10-14).
        // Nearly all of the verse, though, is no four-word phrase: read at 0.93 it is the verse (French and
        // Yoruba packs read Matthew 26:28 word for word at 0.93-0.95, their elisions costing the rest).
        // A verse turned to the listener ("put your right hand upon your head", said to the congregation, for "upon his
        // head") is an instruction or an application, not the verse read: offered, never put on screen alone. Cited, or
        // in the passage being read, it goes up as before.
        let to_the_room = !corroborated && said_to_the_listener(&self.k.lexicon, top.verse, &found_in);
        let mut hold = ((via_idf && !corroborated && top.score < READ_SIMILARITY) || to_the_room).then_some(Hold::QuoteUncorroborated);
        // A quote running over into the next verses of the same passage goes up with them.
        let place = |v: VerseId| (self.r(v).book, self.r(v).chapter);
        // Only the verses after it in a row: a refrain matched in several places of one chapter isn't
        // a quote running over (Psalm 136:8, 136:17 and 136:7 went up together, path audit).
        // Verses worded exactly alike stay (a refrain: the refrain rules pick where the reading is).
        let mut verses: Vec<VerseId> = vec![top.verse];
        loop {
            let last = self.r(*verses.last().unwrap());
            match screen.iter().map(|h| h.verse).find(|v| place(*v) == place(top.verse) && self.r(*v).verse == last.verse + 1) {
                Some(next) => verses.push(next),
                None => break,
            }
        }
        for h in screen.iter() {
            if h.verse != top.verse && !verses.contains(&h.verse) && place(h.verse) == place(top.verse) && self.verse_text(h.verse) == self.verse_text(top.verse) {
                verses.push(h.verse);
            }
        }
        // Word for word in more than one place ("heaven and earth shall pass away": Matthew,
        // Mark and Luke; "if any man have ears to hear" scored under "he that hath ears to hear"):
        // the verse number just said or the passage in play picks one, else every one is offered.
        // Never all of them on screen: Matthew 11:15, 13:9 and Mark 4:23 went up together, and
        // Matthew 11 then took "verse twenty four" (MacArthur, Mark 4, dev build 2026-10-20).
        let tied: Vec<VerseId> = screen.iter().filter(|h| top.score - h.score < VERBATIM_TWIN_SPREAD && place(h.verse) != place(top.verse)).map(|h| h.verse).collect();
        // Worded exactly like a verse called out a moment ago: the reading has come back to it.
        // "Go from verse twenty one" (Ezekiel 12:21 up), a word on Matthew 5:45, then "Again a
        // message came to me from the Lord": Ezekiel says it fifty times, and 6:1 was offered (live,
        // 2026-10-27).
        let called = self.called_alike(top.verse, now);
        if let Some(c) = called {
            verses = vec![c];
            hold = None;
        } else if !tied.is_empty() {
            let all: Vec<VerseId> = std::iter::once(top.verse).chain(tied).collect();
            // The number said most ("go to verse twenty three. Verse twenty three … he said that back
            // in verse nine").
            let said = self.verse_numbers_said(now);
            let times = |v: VerseId| said.iter().filter(|n| **n == self.r(v).verse).count();
            let most = all.iter().map(|v| times(*v)).max().unwrap_or(0);
            let numbered: Vec<VerseId> = all.iter().copied().filter(|v| most > 0 && times(*v) == most).collect();
            // …or words only one of them has, said (Matthew 26:28 over Mark 14:24: "for the remission of sins").
            let own_words = || all[1..].iter().all(|t| self.own_words_heard(top.verse, *t)).then_some(top.verse);
            match (numbered.len() == 1).then(|| numbered[0]).or_else(|| self.settle_stream_tie(&all, now)).or_else(own_words) {
                Some(w) => verses = vec![w],
                None => {
                    verses = all;
                    hold = Some(Hold::QuoteTie);
                }
            }
        }
        let intent = if hold.is_some() { Target::Suggestions } else { Target::Screen };
        let one_place = verses.iter().all(|v| place(*v) == place(verses[0]));
        let first = verses[0];
        let mut candidate = Candidate::new(verses, Method::Verbatim, score, intent).evidence(evidence(&top)).from_text(&found_in);
        // The verse called out already chose among the verses worded like it.
        candidate.twin_resolved = called.is_some();
        // …but not once the reading has gone on past it in its chapter (Ezekiel 6:1, worded like 12:21,
        // took the reading back from 12:22, live 2026-10-28).
        candidate.returning = called.is_some_and(|c| self.screen.up_verse() != Some(c) && !self.behind_up(c));
        self.decide(match hold { Some(why) => candidate.held(why), None => candidate }, now);
        // Read word for word, so cited — but not one of several places offered together: Matthew
        // 11:15 counted as cited then sent on "not everybody has ears to hear".
        if top.score >= READ_SIMILARITY && one_place {
            let top = screen.iter().find(|h| h.verse == first).copied().unwrap_or(top);
            let r = self.r(top.verse);
            self.note_cited(r.book, Some(r.chapter), Some(r.verse), false, now);
            self.track_reading_mode(top.verse, top.score, now);
        }
    }

    /// Feeds the words not yet fed. Where the engine has since corrected a word it guessed, the
    /// follower goes back to just before it and hears the corrected wording: "that the works of the
    /// world" became "…of God might be displayed", and counting words alone left the follower with
    /// the first guess (22 Dec 2026). So the newest word, which may still be growing ("bel…"), is fed
    /// too: waiting for the next one cost every quote up to half a second (24 Dec 2026).
    pub(crate) fn stream_new_words(&mut self, text: &str, is_final: bool, continues_live: bool, now: u64) {
        let words: Vec<&str> = text.split_whitespace().collect();
        let same = |fed: &FedWord, said: &str| norm(&fed.word) == norm(said);
        let agreed = self.paths.fed.iter().zip(&words).take_while(|(fed, said)| same(fed, said)).count();
        // A shorter guess takes nothing back from the follower; only a different word does. A sentence that ended without its last
        // guessed word does too: "…arm of the Lord revealed", ended at "Lord", hears "revealed" again as the next one's first
        // word (Isaiah 53:1, church PC, 22 Nov 2026).
        let ended_short = is_final && !continues_live && words.len() < self.paths.fed.len();
        if agreed < self.paths.fed.len().min(words.len()) || ended_short {
            self.stream = self.paths.fed.swap_remove(agreed).before;
            self.paths.fed.truncate(agreed);
        }
        let fresh: Vec<String> = words.get(self.paths.fed.len()..).unwrap_or(&[]).iter().map(|w| w.to_string()).collect();
        if !fresh.is_empty() {
            self.process_stream(&fresh, now);
        }
        if is_final {
            let settled = if continues_live { words.len().min(self.paths.fed.len()) } else { self.paths.fed.len() };
            self.paths.fed.drain(..settled);
        }
    }

    /// The last words heard name a book of the Bible: "…said in the book of Psalm one". A verse that names it in the same
    /// words ("David himself saith in the book of Psalms", Luke 20:42, up on 27 Dec 2026) wasn't quoted; read on, it is
    /// found by what follows.
    fn just_named_a_book(&self) -> bool {
        let last = self.paths.fed.len().saturating_sub(BOOK_NAMED_WORDS);
        let heard = norm(&self.paths.fed.iter().skip(last).map(|f| f.word.as_str()).collect::<Vec<_>>().join(" "));
        let fed: Vec<&str> = heard.split(' ').collect();
        fed.windows(2).enumerate().any(|(i, pair)| {
            let name = i + 2 + usize::from(fed.get(i + 2) == Some(&"the"));
            pair == ["book", "of"] && self.k.books.match_at(&fed, name).is_some()
        })
    }

    fn process_stream(&mut self, words: &[String], now: u64) {
        let mut confirmed: Vec<StreamHit> = Vec::new();
        let mut anchors: Vec<StreamHit> = Vec::new();
        for w in words {
            self.paths.fed.push(FedWord { word: w.clone(), before: self.stream.clone() });
            let tick = self.stream.push(&self.k.lexicon, w, now);
            for a in tick.anchors {
                let hit = StreamHit { verse: a.verse, confirmed: false, matched: ANCHOR_DEPTH, matched_idf: 0.0, via_backward: false, backward_gap: 0, weighty: 0, peak_idf: 0.0, distinct_peak_idf: 0.0, df: a.df, idf: a.idf, similarity: anchor_similarity(a.df) };
                match anchors.iter_mut().find(|h| h.verse == a.verse) {
                    Some(h) if a.df < h.df => *h = hit,
                    Some(_) => {}
                    None => anchors.push(hit),
                }
            }
            for c in tick.confirmed {
                let similarity = (0.90 + (c.matched as f32 - 6.0) * 0.01).min(0.97);
                let hit = StreamHit { verse: c.verse, confirmed: true, matched: c.matched, matched_idf: c.matched_idf, via_backward: c.via_backward_extension, backward_gap: c.backward_gap, weighty: c.weighty_words, peak_idf: c.peak_idf, distinct_peak_idf: c.distinct_peak_idf, df: 0, idf: 0.0, similarity };
                match confirmed.iter_mut().find(|h| h.verse == c.verse) {
                    Some(h) if c.matched > h.matched => *h = hit,
                    Some(_) => {}
                    None => confirmed.push(hit),
                }
            }
        }
        anchors.retain(|a| !confirmed.iter().any(|c| c.verse == a.verse));
        let mut ranked: Vec<StreamHit> = confirmed.into_iter().chain(anchors).collect();
        if self.just_named_a_book() {
            ranked.retain(|h| self.passage_pointed_at(h.verse, now) || !norm(&self.match_text(h.verse)).contains("book of"));
        }
        if ranked.is_empty() {
            return;
        }
        let ranks: Vec<f32> = ranked.iter().map(|h| self.stream_rank(h, now)).collect();
        let mut order: Vec<usize> = (0..ranked.len()).collect();
        order.sort_by(|a, b| ranks[*b].total_cmp(&ranks[*a]));
        ranked = order.into_iter().map(|i| ranked[i]).collect();
        for h in &ranked {
            self.paths.anchors.insert(h.verse, (*h, now));
        }
        self.paths.anchors.retain(|_, (_, at)| now.saturating_sub(*at) <= STREAM_RELATIVE_MS);

        // Live, 13 Nov 2026: Ephesians 1:18 was up; "according to the greatness of his power which he
        // wrought" matched Psalm 79:11 (7 words, a phrase only it has) and Ephesians 1:19 at once. The
        // Psalm was decided first, replaced the passage on screen, and so cost 1:19 its place. When the
        // same words also found a verse further on in the chapter on screen, the passage wins. The verse
        // on screen itself counts too: with 1:19 already up (the range moved on at "…the greatness of his
        // power"), the same words matched Psalm 79:11 again and it replaced 1:19 (last test, 19 Nov 2026).
        self.paths.passage_competes = self.passage_on_screen(now).filter(|&(book, chapter, verse)| {
            ranked.iter().any(|h| {
                let r = self.r(h.verse);
                r.book == book && r.chapter == chapter && r.verse >= verse && (h.confirmed || h.df <= PASSAGE_ANCHOR_MAX_DF)
            })
        }).map(|(book, chapter, _)| (book, chapter));

        let text = words.join(" ");
        let confirmed: Vec<StreamHit> = ranked.iter().copied().filter(|h| h.confirmed).collect();
        if !confirmed.is_empty() {
            self.stream_confirmed(confirmed, &text, now);
        }
        let anchors: Vec<StreamHit> = ranked.iter().copied().filter(|h| !h.confirmed).collect();
        if let Some(unique) = anchors.iter().copied().find(|a| a.df == 1 && a.idf >= STREAM_IDF_FULL_CONFIDENCE) {
            let top = Match { verse: unique.verse, similarity: unique.similarity, matched_idf: Some(unique.idf), method: Method::Stream };
            let others: Vec<Match> = anchors.iter().filter(|a| a.verse != unique.verse).map(|a| Match { verse: a.verse, similarity: a.similarity, matched_idf: Some(a.idf), method: Method::Stream }).collect();
            if !self.maybe_correct_miscitation(&top, &text, &others, now) {
                self.decide(Candidate::new(vec![unique.verse], Method::Stream, unique.similarity.max(0.90), Target::Screen).evidence(unique.evidence()), now);
            }
        }
        self.paths.passage_competes = None;
    }

    /// The verse on screen, as (book, chapter, verse), while it is recent enough to be the passage in play.
    fn passage_on_screen(&self, now: u64) -> Option<(Book, u16, u16)> {
        let (up, sent_at) = self.screen.up?;
        if now.saturating_sub(sent_at) >= SAME_BOOK_WINDOW_MS {
            return None;
        }
        let r = self.r(up);
        Some((r.book, r.chapter, r.verse))
    }

    /// Confirmed first; then longer; the topic library; near a recent citation.
    fn stream_rank(&self, h: &StreamHit, now: u64) -> f32 {
        let mut score = if h.confirmed { 1000.0 } else { 0.0 };
        score += h.matched as f32 * 10.0;
        if self.paths.topic_library.as_ref().is_some_and(|l| l.contains(&h.verse)) {
            score += 50.0;
        }
        let r = self.r(h.verse);
        for c in self.recently_cited(now) {
            if c.book != r.book {
                continue;
            }
            let delta = (c.chapter.unwrap_or(0) as i32 - r.chapter as i32).unsigned_abs();
            if delta > 5 {
                continue;
            }
            let recency = (1.0 - now.saturating_sub(c.at) as f32 / CONTEXT_WINDOW_MS as f32).max(0.0);
            score += (40.0 - delta as f32 * 6.0) * recency;
        }
        score
    }

    fn stream_confirmed(&mut self, confirmed: Vec<StreamHit>, text: &str, now: u64) {
        let mut top: Vec<StreamHit> = confirmed.into_iter().take(5).collect();
        let behind = |e: &Engine, v: VerseId| {
            e.screen.up_verse().is_some_and(|u| {
                let (u, r) = (e.r(u), e.r(v));
                r.book == u.book && r.chapter == u.chapter && r.verse < u.verse
            })
        };
        // Shared opening wording: a different verse aligned nearly as far.
        if let Some(runner) = top.iter().copied().find(|h| h.verse != top[0].verse) {
            if top[0].matched.abs_diff(runner.matched) < TIE_MATCHED {
                let fresh = self.screen.up.is_some_and(|(_, at)| now.saturating_sub(at) < TIE_BREAK_CONTINUITY_WINDOW_MS);
                let up_book = self.screen.up_verse().map(|u| self.r(u).book);
                let active = |e: &Engine, v: VerseId| fresh && up_book == Some(e.r(v).book) && !behind(e, v);
                let (top_active, runner_active) = (active(self, top[0].verse), active(self, runner.verse));
                let winner = if top_active != runner_active {
                    if top_active { top[0].verse } else { runner.verse }
                } else {
                    let tied: Vec<VerseId> = top.iter().filter(|h| top[0].matched.abs_diff(h.matched) < TIE_MATCHED).map(|h| h.verse).collect();
                    match self.settle_stream_tie(&tied, now) {
                        Some(w) => w,
                        None => return, // near-duplicate wording: hold both back
                    }
                };
                top.retain(|h| h.verse == winner);
            }
        }
        // Worded alike in several places, one in the chapter just named: that one. "Psalm one forty
        // nine", then "Sing unto the Lord a new song" put 149:1 up with Psalm 96:1, 98:1 and Isaiah
        // 42:10, and with four verses up none was held for the reading that followed.
        if top.len() > 1 {
            if let Some(p) = self.chapter_pending.as_ref() {
                let named: Vec<VerseId> = top.iter().map(|h| h.verse).filter(|v| { let r = self.r(*v); r.book == p.book && r.chapter == p.chapter }).collect();
                if named.len() == 1 {
                    top.retain(|h| h.verse == named[0]);
                }
            }
        }
        let lead = top[0];
        let alternates: Vec<Match> = top[1..].iter().map(|h| Match { verse: h.verse, similarity: h.similarity, matched_idf: Some(h.matched_idf), method: Method::Stream }).collect();
        let as_match = Match { verse: lead.verse, similarity: lead.similarity, matched_idf: Some(lead.matched_idf), method: Method::Stream };
        if self.maybe_correct_miscitation(&as_match, text, &alternates, now) {
            return;
        }
        // Only the lead's own passage goes up with it: Psalm 37:9, aligned behind Isaiah 40:31 on "they
        // that wait upon the LORD", went up beside it.
        let lead_place = (self.r(lead.verse).book, self.r(lead.verse).chapter);
        let verses: Vec<VerseId> = top.iter().map(|h| h.verse).filter(|v| (self.r(*v).book, self.r(*v).chapter) == lead_place).collect();
        let candidate = |verses: Vec<VerseId>, intent: Target| Candidate::new(verses, Method::Stream, lead.similarity, intent).evidence(lead.evidence());
        let lead_ref = self.r(lead.verse);
        let corroborated = self.ledger.corroborated(lead_ref, Method::Stream);
        let mut intent = Target::Screen;
        if lead.via_backward && !corroborated {
            intent = Target::Suggestions;
            self.hold_for_corroboration(candidate(verses.clone(), Target::Screen), now);
        }

        // A verbatim search of recent speech picking another verse disagrees
        // (not for reading on in the chapter on screen).
        let sequential = self.screen.up.is_some_and(|(_, at)| now.saturating_sub(at) < SAME_BOOK_WINDOW_MS)
            && self.screen.up_verse().is_some_and(|u| {
                let u = self.r(u);
                lead_ref.book == u.book && lead_ref.chapter == u.chapter && lead_ref.verse >= u.verse
            });
        let mut disagreed = false;
        if intent == Target::Screen && self.paths.crosscheck_rejected.get(&lead.verse).is_some_and(|at| now.saturating_sub(*at) < CROSSCHECK_COOLDOWN_MS) {
            intent = Target::Suggestions;
            disagreed = true;
        } else if intent == Target::Screen && !sequential {
            let recent = self.t.last_words(CROSSCHECK_WORDS);
            if !recent.is_empty() {
                let v = verbatim(&self.k.lexicon, &recent, 4, VERBATIM_LIMIT);
                if v.first().is_some_and(|h| h.verse != lead.verse && h.matched_idf.is_some_and(|m| m >= CROSSCHECK_MIN_IDF) && self.screen.recent_detections.get(&h.verse).is_none_or(|t| now.saturating_sub(*t) >= SHOWN_RECENTLY_MS)) {
                    intent = Target::Suggestions;
                    self.paths.crosscheck_rejected.insert(lead.verse, now);
                    disagreed = true;
                }
            }
        }

        // Thin on its own: nothing points at it and few weighty words aligned.
        let pointed_at = self.passage_pointed_at(lead.verse, now);
        // …or no aligned word identifies anything: "and all those things … has been" (a
        // YouTube ad) lined up with Isaiah 66:2 on everyday words (dev build 2026-10-21).
        let light = lead.peak_idf < STREAM_MIN_PEAK_IDF || (!pointed_at && lead.distinct_peak_idf < STREAM_MIN_PEAK_IDF);
        // The passage in play excuses few weighty words, never none: an announced passage lasts 40 minutes.
        // What was just said is the verse's own words, nearly all of them, in order: "the joy of the
        // LORD is your strength" has two weighty words but nothing else it could be (path audit).
        // …with two weighty words at least: "in the name of Jesus Christ" is in Acts 2:38 word for
        // word, and in every prayer.
        let whole = lead.weighty >= WHOLE_MIN_WEIGHTY && self.said_whole(lead.verse, now);
        let thin = intent == Target::Screen && ((!pointed_at && lead.weighty < STREAM_MIN_WEIGHTY_WORDS) || light) && !(corroborated && !self.passage_fits_as_well(lead.verse)) && !whole;
        let mut twin_took = false;
        if thin {
            let outcome = self.resolve_twin(lead.verse, now);
            let better_rival = match outcome {
                Some(TwinOutcome::Switch(_)) => None,
                _ => {
                    let near = self.stream_anchors_near(lead.verse, now);
                    let texts: Vec<String> = near.iter().map(|v| self.match_text(*v)).collect();
                    let refs: Vec<&str> = texts.iter().map(String::as_str).collect();
                    let said = self.recent_speech_seconds(40).join(" ");
                    explained_better_by(&self.match_text(lead.verse), &refs, &said).map(|(i, _)| (near[i], false))
                }
            };
            let better = match outcome {
                Some(TwinOutcome::Switch(t)) => Some((t, true)),
                _ => None,
            }
            .or(better_rival);
            if let Some((other, twin)) = better {
                // A rival that explains more of the last 40 s is offered, not shown: "and it came to
                // pass that the people went out" before "he that dwelleth in the secret place" put
                // Judges 9:42 up over Psalm 91:1.
                let mut c = candidate(vec![other], Target::Screen);
                if !twin {
                    c = c.held(Hold::ThinStream);
                }
                c.twin_resolved = true;
                twin_took = self.decide(c, now) == Target::Screen;
            }
        }
        if thin && !twin_took {
            intent = Target::Suggestions;
            self.hold_for_corroboration(candidate(verses.clone(), Target::Screen), now);
        }
        if twin_took {
            return;
        }
        let mut c = candidate(verses, intent);
        c.verbatim_disagreed = disagreed;
        // Credit for words before the phrase across several words that aren't the verse's is the
        // phrase alone: "things we say will begin to come to pass" isn't Luke 21:28 ("when these
        // things begin to come to pass") without a second opinion (church PC, 22 Nov 2026).
        let gapped = lead.via_backward && lead.backward_gap > 1 && !corroborated && !pointed_at;
        c.hold = (thin || gapped).then_some(Hold::ThinStream);
        let sent = self.decide(c, now);
        if sent == Target::Screen && !pointed_at && lead.matched_idf < VERBATIM_CERTAIN_IDF {
            let relatives = self.stream_anchors_near(lead.verse, now);
            if !relatives.is_empty() {
                self.start_citation_check(lead.verse, "", false, Some(relatives), now);
            }
        }
    }

    /// Among tied alignments, exactly one in the passage in play (not behind
    /// the verse on screen) wins.
    /// Verse numbers said in the last few seconds ("go to verse twenty three").
    fn verse_numbers_said(&self, now: u64) -> Vec<u16> {
        let text = self.t.words.recent(now, VERSE_NUMBER_SAID_MS).to_lowercase().replace(|c: char| !c.is_alphanumeric() && c != ' ', " ");
        let words: Vec<&str> = text.split_whitespace().collect();
        let mut out = Vec::new();
        for (i, w) in words.iter().enumerate() {
            if matches!(*w, "verse" | "verses") {
                if let Some(n) = crate::reference::numbers::consume_number(&words, i + 1, Some(176)) {
                    out.push(n.value as u16);
                }
            }
        }
        out
    }

    /// `v` just called by its number: "he says in verse six that whoever sows sparingly" (Furtick).
    pub(crate) fn number_said(&self, v: VerseId, now: u64) -> bool {
        self.verse_numbers_said(now).contains(&self.r(v).verse)
    }

    /// One of the two verses before `v` was just read word for word: "Again a message came to me
    /// from the Lord: Son of man, you've heard that proverb they quote in Israel" is Ezekiel 12:21
    /// running on into 12:22, though 12:21's words open a dozen chapters (live, 2026-10-26).
    fn read_verse_before(&self, v: VerseId, now: u64) -> bool {
        let r = self.r(v);
        let heard = self.t.words.recent(now, READ_BEFORE_MS);
        (1..=2u16).filter_map(|back| self.k.id(VerseRef::new(r.book, r.chapter, r.verse.checked_sub(back)?))).any(|p| read_share(&self.k.lexicon, p, &heard) >= READ_BEFORE_SHARE)
    }

    fn settle_stream_tie(&self, tied: &[VerseId], now: u64) -> Option<VerseId> {
        let behind = |v: VerseId| {
            self.screen.up_verse().is_some_and(|u| {
                let (u, r) = (self.r(u), self.r(v));
                r.book == u.book && r.chapter == u.chapter && r.verse < u.verse
            })
        };
        let scored: Vec<(VerseId, f32)> =
            tied.iter().map(|v| (*v, if !behind(*v) && self.passage_pointed_at(*v, now) { self.passage_affinity(*v, now) } else { 0.0 })).collect();
        let best = scored.iter().map(|s| s.1).fold(0.0, f32::max);
        let top: Vec<VerseId> = scored.iter().filter(|s| s.1 == best).map(|s| s.0).collect();
        (best >= 2.0 && top.len() == 1).then(|| top[0])
    }

    /// Other verses the stream anchored on lately: most specific phrase
    /// first, then most identifying, then most recent — not the verse's twins,
    /// nor verses on screen in the last minute.
    pub(crate) fn stream_anchors_near(&self, v: VerseId, now: u64) -> Vec<VerseId> {
        let twins: HashSet<VerseId> = self.k.lexicon.twins(v).iter().map(|t| t.verse).collect();
        let mut near: Vec<&(StreamHit, u64)> = self
            .paths
            .anchors
            .iter()
            .filter(|(k, (_, at))| {
                **k != v
                    && now.saturating_sub(*at) <= STREAM_RELATIVE_MS
                    && self.screen.recent_detections.get(*k).is_none_or(|t| now.saturating_sub(*t) >= SHOWN_RECENTLY_MS)
                    && !twins.contains(*k)
            })
            .map(|(_, a)| a)
            .collect();
        let df = |h: &StreamHit| if h.confirmed { 0 } else { h.df };
        near.sort_by(|(x, xa), (y, ya)| df(x).cmp(&df(y)).then(y.weight().total_cmp(&x.weight())).then(ya.cmp(xa)).then(x.verse.cmp(&y.verse)));
        near.into_iter().take(5).map(|(h, _)| h.verse).collect()
    }

    /// Words the sermon keeps coming back to, and the verses most about them.
    pub(crate) fn note_topic_words(&mut self, text: &str, now: u64) {
        for w in crate::lexical::text::norm(text).split(' ').filter(|w| w.len() >= 5) {
            *self.paths.topic_counts.entry(w.to_string()).or_default() += 1.0;
        }
        if now.saturating_sub(self.paths.topic_built_at) < TOPIC_BUILD_INTERVAL_MS {
            return;
        }
        self.paths.topic_built_at = now;
        let candidates: Vec<String> = self.paths.topic_counts.iter().filter(|(_, c)| **c >= TOPIC_WORD_MIN_COUNT).map(|(w, _)| w.clone()).collect();
        self.paths.topic_counts.retain(|_, c| {
            *c *= TOPIC_DECAY;
            *c >= 1.0
        });
        if candidates.len() < 3 {
            return;
        }
        let lex = &self.k.lexicon;
        let counts = &self.paths.topic_counts;
        let mut words: Vec<(String, f32)> = candidates.into_iter().map(|w| (lex.idf_of(&w), w)).filter(|(idf, _)| *idf >= TOPIC_WORD_MIN_IDF).map(|(idf, w)| (w, idf)).collect();
        words.sort_by(|a, b| {
            let (fa, fb) = (counts.get(&a.0).copied().unwrap_or(0.0), counts.get(&b.0).copied().unwrap_or(0.0));
            (fb * b.1).total_cmp(&(fa * a.1)).then(a.0.cmp(&b.0))
        });
        words.truncate(TOPIC_MAX_WORDS);
        if words.len() < 2 {
            return;
        }
        let list: Vec<&str> = words.iter().map(|(w, _)| w.as_str()).collect();
        if let Some(library) = topic_library(lex, &list) {
            if !library.is_empty() {
                let size = library.len();
                self.paths.topic_library = Some(library);
                self.effect(Effect::TopicLibrary { size, words: list.iter().take(6).map(|w| w.to_string()).collect() });
            }
        }
    }

    /// Three near-complete quotes in half a minute: the preacher is reading.
    fn track_reading_mode(&mut self, v: VerseId, similarity: f32, now: u64) {
        if similarity < READ_SIMILARITY {
            return;
        }
        let m = &mut self.reading_mode;
        // Only quotes inside the window count: three spread over twenty minutes once switched reading mode on
        // (detector audit, 19 Nov 2026).
        m.hits.retain(|&at| now.saturating_sub(at) < READING_MODE_WINDOW_MS);
        m.hits.push(now);
        m.last_hit = now;
        if now.saturating_sub(m.last_reset) < READING_MODE_WINDOW_MS {
            return;
        }
        m.last_reset = now;
        let was = m.active;
        m.active = m.hits.len() as u32 >= READING_MODE_HITS;
        let r = self.k.verse_ref(v);
        if m.active {
            m.chapter = Some((r.book, r.chapter));
        }
        m.hits.clear();
        if was != m.active {
            let (active, chapter) = (m.active, m.active.then_some(v));
            self.effect(Effect::ReadingMode { active, chapter });
        }
    }

    /// Reading mode ends once nothing has been read word for word for a while: it used to be judged
    /// only when the next quote came, so a reading an hour back still counted as the passage in play.
    pub(crate) fn lapse_reading_mode(&mut self, now: u64) {
        let m = &mut self.reading_mode;
        if m.active && now.saturating_sub(m.last_hit) > READING_MODE_LAPSE_MS {
            m.active = false;
            m.hits.clear();
            self.effect(Effect::ReadingMode { active: false, chapter: None });
        }
    }

    pub(crate) fn process_fingerprint(&mut self, segment: &str, now: u64) {
        let buffer: Vec<&str> = self.t.finals.iter().filter(|f| !f.has_ref).map(|f| f.text.as_str()).collect();
        let combined = format!("{} {segment}", buffer.join(" ")).trim().to_string();
        let names_book = |t: &str| t.split_whitespace().any(|w| self.k.books.is_single_word(&w.to_lowercase().chars().filter(|c| c.is_ascii_lowercase()).collect::<String>()));
        let mut texts: Vec<String> = combined
            .split(['.', '!', '?', ',', ';'])
            .map(str::trim)
            .filter(|c| c.split_whitespace().count() >= FINGERPRINT_MIN_WORDS && !names_book(c))
            .map(str::to_string)
            .collect();
        texts.reverse();
        let words: Vec<&str> = combined.split_whitespace().collect();
        let fallback = words[words.len().saturating_sub(FINGERPRINT_FALLBACK_WORDS)..].join(" ");
        if !names_book(&fallback) {
            texts.push(fallback);
        }
        let mut seen = HashSet::new();
        texts.retain(|t| t.split_whitespace().count() >= FINGERPRINT_MIN_WORDS && seen.insert(t.clone()));
        if texts.is_empty() {
            return;
        }

        let recent = self.recent_citations_for_nudge(now);
        let lex = &self.k.lexicon;
        let corpus = &self.k.corpus;
        let mut best = crate::lexical::FingerprintResult { hits: Vec::new(), confidence: Confidence::None };
        let mut found_in = String::new();
        if let Some(library) = &self.paths.topic_library {
            for t in &texts {
                let r = fingerprint(lex, corpus, t, FINGERPRINT_LIMIT, &recent, Some(library));
                if r.confidence > best.confidence {
                    best = r;
                    found_in = t.clone();
                }
                if best.confidence == Confidence::High {
                    break;
                }
            }
        }
        if best.confidence < Confidence::Medium {
            for t in &texts {
                let r = fingerprint(lex, corpus, t, FINGERPRINT_LIMIT, &recent, None);
                if r.confidence > best.confidence {
                    best = r;
                    found_in = t.clone();
                }
                if best.confidence == Confidence::High {
                    break;
                }
            }
        }
        if best.hits.is_empty() || best.confidence == Confidence::None {
            return;
        }
        let recent_direct = now.saturating_sub(self.screen.last_citation_at) < DIRECT_REF_SUPPRESS_MS;
        let confidence = best.confidence;
        let evidence = move |score: f32| Evidence { similarity: Some(score), confidence: Some(confidence), ..Default::default() };
        // Numbers just said without a book ("the Vien two verse ten"): a hit at exactly those numbers
        // is confirmed by them, whatever its score (Philippians 2:10 at 0.77, 12:38 run, 13 Nov 2026).
        let at_bare = |v: VerseId| self.at_bare_numbers(v, now);
        if !recent_direct {
            let qualifying: Vec<(VerseId, f32)> = best.hits.iter().copied().filter(|&(v, s)| s >= SUGGESTION_MIN_SCORE || at_bare(v)).take(3).collect();
            if let Some(&(v, s)) = qualifying.first() {
                let verses = qualifying.iter().map(|h| h.0).collect();
                let mut c = Candidate::new(verses, Method::Fingerprint, s, Target::Suggestions).evidence(evidence(s)).from_text(&found_in);
                // Words of a verse the reading has moved past, still in the buffer, don't take it
                // back: Ezekiel 12:23 sent over 12:25 at "Congratulations" (live 2026-10-28).
                if self.behind_up(v) && !self.said_again(v, now) {
                    c = c.held(Hold::QuoteBehindReading);
                }
                // Only a match that landed puts its passage in play: one dropped (a keyword match
                // alone always is) pointed the next five minutes' searches at a chapter never shown.
                if self.decide(c, now) != Target::Drop {
                    let r = self.r(v);
                    self.note_cited(r.book, Some(r.chapter), Some(r.verse), false, now);
                }
            }
        }
        // Within the chapters the sermon points at.
        if let Some(scope) = self.scope_verses(now) {
            let r = fingerprint(&self.k.lexicon, &self.k.corpus, &texts[0], FINGERPRINT_LIMIT, &recent, Some(&scope));
            if let Some(&(v, s)) = r.hits.first() {
                let margin = r.hits.get(1).map_or(1.0, |h| s - h.1);
                let repeats = !recent_direct && best.hits.iter().any(|h| h.0 == v);
                if s >= SCOPED_MIN_SCORE && margin >= SCOPED_MARGIN && !repeats {
                    let c = r.confidence;
                    let mut c = Candidate::new(vec![v], Method::Fingerprint, s, Target::Suggestions)
                        .evidence(Evidence { similarity: Some(s), confidence: Some(c), ..Default::default() })
                        .from_text(&texts[0]);
                    if self.behind_up(v) && !self.said_again(v, now) {
                        c = c.held(Hold::QuoteBehindReading);
                    }
                    self.decide(c, now);
                }
            }
        }
    }

    /// A rare word of `v` (any wording) in the newest speech: everyday words it shares ("says", "will")
    /// don't make a verse the reading has passed being read again (Ezekiel 12:23 over 12:25).
    fn said_again(&self, v: VerseId, now: u64) -> bool {
        let newest: HashSet<String> = meaningful_words(&self.t.words.within(now, super::decide::NEWEST_SPEECH_MS)).iter().map(|w| stem_lite(w)).collect();
        let again: HashSet<String> = self
            .verse_wordings(v)
            .into_iter()
            .flat_map(meaningful_words)
            .filter(|w| self.k.lexicon.idf_of(w) >= SAID_AGAIN_MIN_IDF)
            .map(|w| stem_lite(&w))
            .filter(|w| newest.contains(w))
            .collect();
        again.len() >= SAID_AGAIN_MIN_WORDS
    }

    /// The newest utterance (after any lead-in) is, nearly word for word, in `v`: at least
    /// WHOLE_MIN_WORDS words, WHOLE_SHARE of them in the verse's order, in any wording.
    fn said_whole(&self, v: VerseId, now: u64) -> bool {
        // This stretch of speech only, not the sentence before it.
        let newest = self.t.words.since(self.t.segment_started.max(now.saturating_sub(super::decide::NEWEST_SPEECH_MS)));
        let tail = QUOTE_LEAD_IN.find_iter(&newest).last().map_or(newest.as_str(), |m| &newest[m.end()..]);
        let said = super::evidence::plain_tokens(tail);
        if said.len() < WHOLE_MIN_WORDS {
            return false;
        }
        // Longer utterances may vary more: "this is the day that the Lord has made let us rejoice".
        let share = if said.len() >= WHOLE_LONG_WORDS { WHOLE_LONG_SHARE } else { WHOLE_SHARE };
        self.verse_wordings(v).into_iter().any(|t| super::citations::in_order(&said, &super::evidence::plain_tokens(t)) as f32 >= share * said.len() as f32)
    }

    /// An earlier verse of the chapter on screen.
    pub(crate) fn behind_up(&self, v: VerseId) -> bool {
        self.screen.up_verse().is_some_and(|u| {
            let (u, v) = (self.r(u), self.r(v));
            u.book == v.book && u.chapter == v.chapter && v.verse < u.verse
        })
    }

    fn recent_citations_for_nudge(&self, now: u64) -> Vec<RecentCitation> {
        let mut out: Vec<RecentCitation> = self
            .recently_cited(now)
            .filter_map(|c| {
                let chapter = c.chapter?;
                let verse = self.k.id(VerseRef::new(c.book, chapter, c.verse.unwrap_or(1)))?;
                Some(RecentCitation { verse, whole_chapter: c.verse.is_none(), age_ms: now.saturating_sub(c.at) })
            })
            .collect();
        out.reverse(); // most recent first
        out
    }

    /// The chapters the sermon points at: books named in the last few words,
    /// a person's chapters, the chapter on screen and its neighbours.
    pub(crate) fn scope_verses(&self, now: u64) -> Option<HashSet<VerseId>> {
        let mut chapters: HashSet<(Book, u16)> = HashSet::new();
        let recent = self.paraphrase_recent_text();
        let words: Vec<&str> = recent.split_whitespace().collect();
        for b in book_mentions(&words[words.len().saturating_sub(25)..].join(" "), self.k.books, self.cfg.lang) {
            for c in 1..=self.k.corpus.chapter_count(b) {
                chapters.insert((b, c));
            }
        }
        if let Some((name, at)) = &self.person {
            if now.saturating_sub(*at) < NAMED_PERSON_WINDOW_MS {
                if let Some(list) = self.k.name_chapters(name) {
                    chapters.extend(list.iter().copied());
                }
            }
        }
        if let Some((up, at)) = self.screen.up {
            if now.saturating_sub(at) < SAME_BOOK_WINDOW_MS {
                let u = self.r(up);
                for c in [u.chapter.saturating_sub(1), u.chapter, u.chapter + 1] {
                    if c >= 1 {
                        chapters.insert((u.book, c));
                    }
                }
            }
        }
        // The passage in play, with the chapters either side: a chapter named lately, the range being
        // read, a chapter waiting for its verse. Most paraphrases come from it (owner, 12 Dec 2026).
        let mut in_play: Vec<(Book, u16)> = self.sermon.iter().filter(|c| c.named && now.saturating_sub(c.at) < super::core::CONTEXT_WINDOW_MS).filter_map(|c| Some((c.book, c.chapter?))).collect();
        in_play.extend(self.range.all.iter().map(|v| {
            let r = self.r(*v);
            (r.book, r.chapter)
        }));
        in_play.extend(self.chapter_pending.as_ref().map(|p| (p.book, p.chapter)));
        for (b, c) in in_play {
            for c in [c.saturating_sub(1), c, c + 1] {
                if c >= 1 && c <= self.k.corpus.chapter_count(b) {
                    chapters.insert((b, c));
                }
            }
        }
        if chapters.is_empty() {
            return None;
        }
        let mut verses = HashSet::new();
        for (b, c) in chapters {
            for v in 1..=self.k.corpus.verse_count(b, c).unwrap_or(0) {
                if let Some(id) = self.k.id(VerseRef::new(b, c, v)) {
                    verses.insert(id);
                }
            }
        }
        Some(verses)
    }

    /// The last 60 words heard.
    pub(crate) fn paraphrase_recent_text(&self) -> String {
        self.t.words.last(60)
    }

    /// Words for comparing speech with a verse: the KJV and the church's own wording.
    /// The verse of a reading announced (detour.rs `called`), worded word for word as `v`, while it
    /// isn't up: the reading has come back to it. Only that verse: any verse shown lately sent a
    /// refrain back to its earlier repeat (Psalm 67:5 to 67:3; review).
    fn called_alike(&self, v: VerseId, _now: u64) -> Option<VerseId> {
        let called = self.called?.verse;
        if called == v || self.screen.up_verse() == Some(called) {
            return None;
        }
        let plain = |x: VerseId| self.k.corpus.kjv().text(x).map(super::evidence::plain_tokens);
        (plain(called).is_some() && plain(called) == plain(v)).then_some(called)
    }

    pub(crate) fn match_text(&self, v: VerseId) -> String {
        let kjv = self.k.corpus.kjv().text(v).unwrap_or("");
        match self.k.lexicon.own().and_then(|o| o.text(v)) {
            Some(own) if own != kjv => format!("{kjv} {own}"),
            _ => kjv.to_string(),
        }
    }
}

/// How much a shared 4-word phrase says, by how many verses have it.
fn anchor_similarity(df: u8) -> f32 {
    match df {
        0 | 1 => 0.85,
        2 => 0.80,
        3 => 0.76,
        4 => 0.72,
        _ => 0.68,
    }
}

#[cfg(test)]
mod tests {
    use super::clause_list;

    #[test]
    fn long_runs_are_cut_into_windows() {
        let run = (0..30).map(|i| format!("w{i}")).collect::<Vec<_>>().join(" ");
        let list = clause_list(&run, 6);
        assert!(list.iter().any(|c| c.split_whitespace().count() == 14));
        assert_eq!(list.iter().filter(|c| **c == run).count(), 1, "the whole text once");
    }
}
