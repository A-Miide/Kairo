//! Meaning-based detection: which stretches of recent speech to search by
//! meaning (`detection-spec/04-meaning-and-evidence.md`).
//!
//! A paraphrase arrives wrapped in commentary and recogniser noise; embedding
//! a whole segment dilutes it. So several short windows are searched at once —
//! the last sentence or two, the last few seconds, and the words right after a
//! quote signal ("the Bible says", "Paul wrote") — and the best-fitting window
//! speaks for each verse.

use std::collections::HashSet;
use std::sync::LazyLock;

use kairo_bible::VerseId;

use super::core::{Candidate, Engine};
use super::event::{Effect, MeaningHit, Request, TimerId};
use super::types::{Evidence, Hold, Method, Target};
use crate::lexical::stem::heal;
use crate::lexical::text::{is_stop_word, norm};
use crate::re::re;

const MAX_WINDOW_WORDS: usize = 30;
const MAX_WINDOWS: usize = 5;
/// An aside between two parts of a verse.
const SHORT_SENTENCE_WORDS: usize = 7;
const AFTER_SIGNAL_WORDS: usize = 28;
const FUSED_WORDS: usize = 26;
const TAIL_WORDS: usize = 24;
const SHORT_TAIL_WORDS: usize = 14;

/// Crowd work and fillers dropped into the middle of a verse — only phrases
/// that are never scripture wording themselves.
static INTERJECTION: LazyLock<regex::Regex> = LazyLock::new(|| {
    let phrases = [
        "(?:somebody |can i get an? |let me hear (?:you )?)?say amen",
        "amen",
        "hallelujah",
        "glory to god",
        "thank you jesus",
        "are you (?:with me|listening|there|still with me)",
        "can you hear me",
        "do you hear me",
        "listen to me",
        "listen",
        "(?:turn to|look at|tell) (?:your|the person next to you|somebody)(?: neighbou?r)?(?: and say)?",
        "say it with me",
        "say it",
        "watch this",
        "come on",
        "i said",
        "you know",
        "i mean",
        "right",
        "okay",
        "alright",
        "hello",
        "church",
        "uh+",
        "um+",
        "hmm+",
    ];
    re(&format!(r"(?i)\b(?:{})\b[,.!?]*", phrases.join("|")))
});
static SPACE_BEFORE_PUNCT: LazyLock<regex::Regex> = LazyLock::new(|| re(r"\s+([,.!?;])"));

fn without_interjections(text: &str) -> String {
    let t = INTERJECTION.replace_all(text, " ");
    let t = SPACE_BEFORE_PUNCT.replace_all(&t, "$1");
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn norm_word(w: &str) -> String {
    w.to_lowercase().chars().filter(|c| c.is_alphanumeric() || *c == '\'').collect()
}

/// Sentences, split after `.`, `!` or `?` followed by a space.
fn sentences(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur: Vec<&str> = Vec::new();
    for w in text.split_whitespace() {
        cur.push(w);
        if w.ends_with(['.', '!', '?']) {
            out.push(cur.join(" "));
            cur.clear();
        }
    }
    if !cur.is_empty() {
        out.push(cur.join(" "));
    }
    out
}

impl Engine {
    /// Where the last phrase introducing scripture ends, as a word index:
    /// "the Bible says", "it is written", "Jesus said", "<a person> wrote"…
    /// A person is any proper name the Bible has.
    fn after_quote_signal(&self, words: &[String]) -> Option<usize> {
        let w = |i: usize| words.get(i).map_or("", String::as_str);
        let says = |s: &str| matches!(s, "says" | "said" | "tells" | "told" | "declares" | "teaches");
        let person_verb = |i: usize| -> Option<usize> {
            match w(i) {
                "says" | "said" | "wrote" | "writes" | "declared" => Some(i + 1),
                "told" if !w(i + 1).is_empty() => Some(i + 2),
                _ => None,
            }
        };
        let mut last = None;
        for i in 0..words.len() {
            let end = match w(i) {
                // the Bible / scripture / the word (of God) says
                "the" if matches!(w(i + 1), "bible" | "scripture" | "scriptures" | "word") => {
                    let j = if w(i + 1) == "word" && w(i + 2) == "of" && w(i + 3) == "god" { i + 4 } else { i + 2 };
                    match w(j) {
                        "tells" | "told" if w(j + 1) == "us" => Some(j + 2),
                        s if says(s) && s != "tells" && s != "told" => Some(j + 1),
                        _ => None,
                    }
                }
                "it" if matches!(w(i + 1), "is" | "was") && w(i + 2) == "written" => Some(i + 3),
                "thus" if matches!(w(i + 1), "says" | "saith") && w(i + 2) == "the" && w(i + 3) == "lord" => Some(i + 4),
                "jesus" | "christ" | "god" => match w(i + 1) {
                    "says" | "said" => Some(i + 2),
                    "told" if matches!(w(i + 2), "us" | "them" | "him" | "her") => Some(i + 3),
                    _ => None,
                },
                "the" if matches!(w(i + 1), "lord" | "spirit") => match w(i + 2) {
                    "says" | "said" => Some(i + 3),
                    "told" if matches!(w(i + 3), "us" | "them" | "him" | "her") => Some(i + 4),
                    _ => None,
                },
                "the" if matches!(w(i + 1), "psalmist" | "apostle" | "prophet") => person_verb(i + 2),
                "in" if w(i + 1) == "the" && w(i + 2) == "words" && w(i + 3) == "of" => {
                    let x = w(i + 4);
                    if x == "jesus" || x == "scripture" || self.k.is_name(x) {
                        Some(i + 5)
                    } else if x == "the" && w(i + 5) == "psalmist" {
                        Some(i + 6)
                    } else {
                        None
                    }
                }
                x if self.k.is_name(x) => person_verb(i + 1),
                // "…, said Abraham, …"
                "said" | "says" | "saith" if self.k.is_name(w(i + 1)) => Some(i + 2),
                _ => None,
            };
            if let Some(e) = end {
                last = Some(e.min(words.len()));
            }
        }
        last
    }

    /// Did the preacher just introduce scripture ("the Bible says", "said Abraham")?
    pub(crate) fn quote_signalled(&self, recent: &str) -> bool {
        let normed: Vec<String> = recent.split_whitespace().map(norm_word).collect();
        self.after_quote_signal(&normed).is_some()
    }

    /// Windows of recent speech to search by meaning, most specific first.
    pub(crate) fn paraphrase_windows(&self, recent: &str) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        let add = |out: &mut Vec<String>, text: &str| {
            let w: Vec<&str> = text.split_whitespace().collect();
            let t = w[w.len().saturating_sub(MAX_WINDOW_WORDS)..].join(" ");
            if t.split_whitespace().count() >= 6 && !out.contains(&t) {
                out.push(t);
            }
        };
        let raw: Vec<&str> = recent.split_whitespace().collect();
        let normed: Vec<String> = raw.iter().map(|w| norm_word(w)).collect();
        // After the last quote signal: the verse itself, asides taken out.
        if let Some(end) = self.after_quote_signal(&normed) {
            let after = without_interjections(&raw[end..].join(" "));
            add(&mut out, &after.split_whitespace().take(AFTER_SIGNAL_WORDS).collect::<Vec<_>>().join(" "));
        }
        // The last few seconds with the asides removed, so a verse's pieces read as one.
        let fused = without_interjections(recent);
        let fw: Vec<&str> = fused.split_whitespace().collect();
        add(&mut out, &fw[fw.len().saturating_sub(FUSED_WORDS)..].join(" "));
        // The last sentence, the last two, and two around a short aside.
        let s = sentences(recent);
        if let Some(last) = s.last() {
            add(&mut out, last);
        }
        if s.len() > 1 {
            add(&mut out, &s[s.len() - 2..].join(" "));
        }
        if s.len() > 2 && s[s.len() - 2].split_whitespace().count() <= SHORT_SENTENCE_WORDS {
            add(&mut out, &format!("{} {}", s[s.len() - 3], s[s.len() - 1]));
        }
        // The last few seconds regardless of punctuation, and the last breath of them: with no sentence
        // ends (the offline engine can run a minute without one) every other window is 24-30 words of
        // several thoughts, and a verse said in passing ("with him all things are possible") was lost
        // in them (14 Nov 2026). Kept within MAX_WINDOWS, the short one before the rest is cut.
        let short = raw[raw.len().saturating_sub(SHORT_TAIL_WORDS)..].join(" ");
        add(&mut out, &raw[raw.len().saturating_sub(TAIL_WORDS)..].join(" "));
        out.truncate(MAX_WINDOWS - 1);
        add(&mut out, &short);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asides_are_taken_out() {
        assert_eq!(without_interjections("come to me, church, are you with me? all you that labour"), "come to me, all you that labour");
    }

    #[test]
    fn sentence_split() {
        assert_eq!(sentences("One two. Three four! Five"), vec!["One two.", "Three four!", "Five"]);
    }
}

// ── Deciding on what meaning found ─────────────────────────────────────────

/// Words of speech between meaning searches while one is close: the cross-encoder gave some verse at
/// least CLOSE_RERANK in the last search, or scripture was just introduced ("the Bible says").
const CLOSE_EVERY_WORDS: u64 = 2;
/// …and otherwise: most sermon speech is no verse, and searching it every two words cost twice the CPU.
const QUIET_EVERY_WORDS: u64 = 6;
/// The cross-encoder score that makes a verse close: more likely than not. Two searches in three on a
/// real sermon (Shiloh 2026 day 5) have none.
const CLOSE_RERANK: f32 = 0.5;
/// Words said between a verse's first find and the search that confirms it.
const CONFIRM_WORDS: u64 = 6;
/// Searches out at once while words are still coming; a finished sentence is always searched.
const MAX_IN_FLIGHT: usize = 3;
/// A search unanswered this long is no longer waited for: its answer failed, or came too late to be taken (detect.rs Asked).
/// Counted for ever, three of them ended the search of live words until listening was started again.
const ANSWER_LOST_MS: u64 = 4_000;
/// When a search's answer is taken if no words come first.
const ANSWER_DUE_MS: u64 = 500;
/// The verse up counts as being read when this share of its words was heard in this long.
const READING_NOW_MS: u64 = 8_000;
const READING_NOW_SHARE: f32 = 0.3;
const PARAPHRASE_LIMIT: usize = 8;
const SCOPED_LIMIT: usize = 5;
/// A meaning match just after a spoken citation is offered, not sent.
const JUST_CITED_MS: u64 = 4_000;
const OFFER_SCORE: f32 = 0.7;
const SEND_SCORE: f32 = 0.9;

/// Where a meaning match needs to be, in the scales of the embedder and
/// cross-encoder in use (cosines differ between models; see the calibration
/// in `docs/RUST_REWRITE_LOG.md`).
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct MeaningThresholds {
    /// Possible Matches: cross-encoder, cosine, shared identifying wording.
    pub offer: (f32, f32, f32),
    /// …when the passage is already in play.
    pub offer_in_play: (f32, f32, f32),
    /// No cross-encoder (a service in another language): cosine, wording.
    pub offer_no_rerank: (f32, f32),
    /// No cross-encoder: sure enough for the screen: cosine, wording, and the lead in cosine over the
    /// next verse. Off (a cosine nothing reaches) for English, whose paraphrases are only offered.
    #[serde(default = "MeaningThresholds::never_send")]
    pub send_no_rerank: (f32, f32, f32),
    /// Read by the cross-encoder in modern wording: rr, cos, wording, lead over the next.
    pub offer_modern: (f32, f32, f32, f32),
    /// The screen: rr, cos, wording, lead over the next.
    pub send: (f32, f32, f32, f32),
    /// A meaning search within the chapters the sermon points at: cosine, lead.
    pub scoped: (f32, f32),
}

impl MeaningThresholds {
    /// The values tuned for the original model usage (mean-pooled
    /// EmbeddingGemma without prompts, MiniLM cross-encoder).
    pub const LEGACY: MeaningThresholds = MeaningThresholds {
        offer: (0.98, 0.80, 10.0),
        offer_in_play: (0.95, 0.78, 8.0),
        offer_no_rerank: (0.82, 10.0),
        send_no_rerank: (9.0, 0.0, 0.0),
        offer_modern: (0.98, 0.75, 15.0, 0.2),
        send: (0.99, 0.84, 15.0, 0.2),
        scoped: (0.60, 0.03),
    };

    /// bge-small-en-v1.5 (CLS pooling, its query prompt; MiniLM cross-encoder):
    /// LEGACY carried over by `calibrate` (the same share of sermon speech
    /// clears each cosine), then the offer cosines lowered so the cross-encoder
    /// decides — calibrated, right paraphrases sat a hair under them (John 3:16
    /// at 0.719, Matthew 26:75 at 0.725). Measured 2026-10-16 against LEGACY on
    /// EmbeddingGemma: dev found 225/259 both, wrong sends 2 both; held-out
    /// found 61/76 vs 62/76, 0 wrong both, Possible Matches 57% vs 54% right.
    pub const BGE_SMALL: MeaningThresholds = MeaningThresholds {
        offer: (0.98, 0.70, 10.0),
        offer_in_play: (0.95, 0.68, 8.0),
        offer_no_rerank: (0.748, 10.0),
        send_no_rerank: (9.0, 0.0, 0.0),
        offer_modern: (0.98, 0.65, 15.0, 0.2),
        send: (0.99, 0.767, 15.0, 0.2),
        scoped: (0.546, 0.03),
    };

    fn never_send() -> (f32, f32, f32) {
        (9.0, 0.0, 0.0)
    }

    /// multilingual-e5-small, trimmed (mean pooling, "query: " / "passage: "), for a service in another
    /// language: no cross-encoder, so only `offer_no_rerank`, `send_no_rerank` and `scoped` are used; the
    /// rest are the English calibration (`calibrate`: the same share of sermon speech clears each cosine).
    /// The two no-rerank bars were set on 360 verses read aloud from Spanish, French and Portuguese Bibles the
    /// detector had no wording of (2026-11-10, 954 meaning searches): a top verse at cosine 0.86 or more, a lead of
    /// 0.02 or more over the next and 4 or more shared identifying wording was right 32 times in 32; without the
    /// lead or the wording it was right 25% of the time. Cosine alone doesn't separate right from wrong here
    /// (right: median 0.888, wrong: 0.878).
    pub const E5_SMALL: MeaningThresholds = MeaningThresholds {
        offer: (0.98, 0.906, 10.0),
        offer_in_play: (0.95, 0.899, 8.0),
        offer_no_rerank: (0.86, 5.0),
        send_no_rerank: (0.87, 6.0, 0.025),
        offer_modern: (0.98, 0.891, 15.0, 0.2),
        send: (0.99, 0.916, 15.0, 0.2),
        scoped: (0.849, 0.03),
    };

    /// The lowest cosine any cross-encoder decision takes (offer, in play, modern wording,
    /// screen). Below it the cross-encoder's score changes nothing, so it isn't asked. The
    /// cross-encoder is most of Kairo's own CPU in a service (profiled 2026-10-30); this spares
    /// about a sixth of it on the dev sermons, with the same verses found and sent.
    pub fn rerank_from(&self) -> f32 {
        [self.offer.1, self.offer_in_play.1, self.offer_modern.1, self.send.1].into_iter().fold(f32::MAX, f32::min)
    }

    /// The thresholds for the embedder of this name (`EmbedderConfig::name`).
    pub fn for_embedder(name: &str) -> MeaningThresholds {
        match name {
            "bge-small" => MeaningThresholds::BGE_SMALL,
            "e5-small" => MeaningThresholds::E5_SMALL,
            _ => MeaningThresholds::LEGACY,
        }
    }
}

impl Default for MeaningThresholds {
    fn default() -> Self {
        MeaningThresholds::LEGACY
    }
}

#[derive(Default)]
pub(crate) struct MeaningState {
    /// Words heard when meaning was last searched.
    last_count: u64,
    /// The searches out, oldest first: id, windows, whether a citation had just been heard, and the words heard.
    asked: Vec<(u32, Vec<String>, bool, u64, u64)>,
    /// The verse the searches have agreed on so far, and the words heard when it was first found.
    pub(super) first: Option<(VerseId, u64)>,
    /// The verse the last search chose over others saying the same thing (alike_pick).
    picked: Option<VerseId>,
    /// The scoped search in flight, and the verses the full search already found.
    scoped: Option<(u32, Vec<VerseId>)>,
    /// The previous search's decision: a match must hold for two searches running.
    prev: Option<Decision>,
    /// The previous search's cross-encoder top, when it nearly made a decision.
    prev_near: Option<VerseId>,
    /// The last search answered found a verse the cross-encoder gave CLOSE_RERANK, or made a decision.
    close: bool,
    /// The newest search asked.
    last_asked: u32,
    /// The newest search's decision, not yet confirmed by a second search: its id, the decision, the
    /// window it was found in, and whether a citation had just been heard.
    pub(super) single: Option<(u32, Decision, String, bool)>,
}

/// A meaning search's words followed by this much quiet stand on their own (on_paraphrase_pause).
const PAUSE_MS: u64 = 2_500;

/// What a meaning search decided about one verse.
#[derive(Clone, Copy)]
pub(super) struct Decision {
    verse: VerseId,
    target: Target,
    score: f32,
    /// The cross-encoder's score.
    rerank: Option<f32>,
    /// Shared identifying wording.
    lex: f32,
    /// The verse's own words were said, not only its meaning (Weighed::own_words): an offer worth showing by itself.
    own_words: bool,
}

/// The second search of a pair may confirm with its cross-encoder top at this,
/// short of the offer's own bar, if the offer's similarity and wording floors
/// still hold. Measured 2026-10-17 (replay, meaning on, dev): John 3:16 topped
/// three searches running at 0.990, 0.977, 0.974 and Psalms 81:14 at 0.979 then
/// 1.000, and neither was offered; at 0.95 three noise offers came in too.
const NEAR_REPEAT_RR: f32 = 0.97;

/// A meaning match with the wording it shares with its window.
struct Weighed {
    hit: MeaningHit,
    lex: f32,
    /// A phrase of this verse's own found in at most a few verses (a stream anchor) was said.
    phrase: bool,
    /// The heaviest run of the verse's telling words said in its order (Engine::own_run).
    run: f32,
}

/// A run of a verse's own words this rare is a quote of it even when the small words between differ ("cast not therefore
/// away your confidence"). Praise and prayer sound like many verses at once and share no such run ("thank you Jesus", "lift
/// up your hands"), though the cross-encoder gives them 0.99 as well: it can't tell the two apart, the words can.
const OWN_RUN: f32 = 13.5;
/// …and this rare when four of the verse's words in a row were said exactly.
const OWN_RUN_WITH_PHRASE: f32 = 8.0;
/// Another verse the cross-encoder puts this close, with this share of the run, was quoted as much as the top one.
const RIVAL_RUN_RERANK: f32 = 0.2;
const RIVAL_RUN_SHARE: f32 = 0.7;

impl Weighed {
    /// The verse's own words were said, by a rare phrase or a rare run.
    fn own_words(&self) -> bool {
        self.phrase || self.run >= OWN_RUN
    }

    /// The verse was quoted, and no other verse in the search as much.
    fn quoted_alone(&self, results: &[Weighed]) -> bool {
        let rr = |w: &Weighed| w.hit.rerank.unwrap_or(0.0);
        (self.run >= OWN_RUN || self.phrase && self.run >= OWN_RUN_WITH_PHRASE)
            && !results.iter().any(|w| w.hit.verse != self.hit.verse && rr(w) >= rr(self) - RIVAL_RUN_RERANK && w.run >= self.run * RIVAL_RUN_SHARE)
    }
}

/// Identifying wording said beyond what a verse saying the same thing shares with it: about one telling word
/// ("seek ye first": Matthew 6:33, not Luke 12:31).
const ALIKE_WORDING_LEAD: f32 = 2.0;
/// Words that join a verse's clauses: said, dropped or moved without changing which verse it is.
const LINKING: &[&str] = &["therefore", "because", "even", "also", "then", "than", "when", "into", "upon"];
/// A verse close on the cross-encoder with under this share of the top verse's said wording is not in the race: the
/// cross-encoder rates a whole theme alike ("seek ye first the kingdom": Isaiah 55:6, "seek ye the LORD", 0.98 to
/// Matthew 6:33's 1.00, on "seek" alone); the words said tell them apart.
const RIVAL_WORDING_SHARE: f32 = 0.5;

impl Engine {
    /// Search the recent windows by meaning every couple of words while a verse is close (every six
    /// otherwise), while earlier searches are still out (up to MAX_IN_FLIGHT): a paraphrase is offered as
    /// its words come in, not after
    /// the sentence (owner, 12 Dec 2026: "suggest as the words come in, send when it confirms as
    /// more words arrive"; under 3 s at most).
    pub(crate) fn maybe_search_meaning(&mut self, finished: bool, now: u64) {
        // A song is going on: lyrics are full of Bible wording, and an engine that hears singing well offered a verse for nearly
        // every line (Ultra in Lab, 20 Dec 2026: 452 searches in 18 min). Verses named in a song still go through the citation path.
        if !self.cfg.meaning || self.song_ongoing(now) {
            return;
        }
        self.meaning.asked.retain(|a| now.saturating_sub(a.4) < ANSWER_LOST_MS);
        if self.meaning.asked.len() >= MAX_IN_FLIGHT && !finished {
            return;
        }
        let count = self.t.words_heard + self.t.interim.split_whitespace().count() as u64;
        // A sentence's end searches whatever is new: the paraphrase is whole now.
        let every = if finished { 1 } else if self.meaning.close || self.signalled_lately() { CLOSE_EVERY_WORDS } else { QUIET_EVERY_WORDS };
        if count.saturating_sub(self.meaning.last_count) < every {
            return;
        }
        // The verse up being read word for word: a search would only find it again, at 20 times the
        // CPU of everything else (path audit: 23 s of CPU against 1.2 s for 33 s of reading). The
        // count isn't spent, so the search runs as soon as the reading stops.
        if self.screen.up_verse().is_some_and(|u| self.share_said(u, &self.t.words.within(now, READING_NOW_MS)) >= READING_NOW_SHARE) {
            return;
        }
        self.meaning.last_count = count;
        let windows = self.paraphrase_windows(&self.paraphrase_recent_text());
        if windows.is_empty() {
            return;
        }
        let just_cited = now.saturating_sub(self.screen.last_citation_at) < JUST_CITED_MS;
        let id = self.next_request_id();
        self.out.requests.push(Request::Paraphrase { id, windows: windows.clone(), limit: PARAPHRASE_LIMIT, rerank_from: self.cfg.meaning_thresholds.rerank_from() });
        self.meaning.asked.push((id, windows, just_cited, count, now));
        self.meaning.last_asked = id;
        // If too little more is said for another search, none comes to confirm this one: a pause will.
        self.effect(Effect::WakeAt { id: TimerId::ParaphrasePause(id), at_ms: now + PAUSE_MS });
        // Its answer is taken once due, not at the next words: in a pause there are none.
        self.effect(Effect::WakeAt { id: TimerId::MeaningAnswer(id), at_ms: now + ANSWER_DUE_MS });
    }

    /// Scripture introduced ("the Bible says", "Paul wrote") within the words a search reads after it.
    fn signalled_lately(&self) -> bool {
        let normed: Vec<String> = self.paraphrase_recent_text().split_whitespace().map(norm_word).collect();
        self.after_quote_signal(&normed).is_some_and(|end| normed.len().saturating_sub(end) <= AFTER_SIGNAL_WORDS)
    }

    /// The newest meaning search's decision, followed by a pause: no second search will come to confirm
    /// it, so the pause does. "The Bible says God did not give us a spirit that makes us afraid, he gave
    /// us power and love and a sound mind" and then quiet was never offered: a decision must hold for
    /// two searches running, and the last few words were too few to ask again (14 Nov 2026). The
    /// decision met every bar of its own; where it goes is decided as for any other (sent only inside
    /// the passage in play, else offered). While words are still coming, the check waits for them.
    pub(crate) fn on_paraphrase_pause(&mut self, id: u32, now: u64) {
        let Some((single, d, window, just_cited)) = self.meaning.single.take() else { return };
        if single != id || self.meaning.last_asked != id {
            // A newer search has its own say.
            if self.meaning.last_asked == single {
                self.meaning.single = Some((single, d, window, just_cited));
            }
            return;
        }
        let w = &self.t.words;
        let last_word = w.end().checked_sub(1).and_then(|i| w.word(i)).map_or(0, |x| x.at);
        if now.saturating_sub(last_word) < PAUSE_MS {
            self.meaning.single = Some((single, d, window, just_cited));
            self.effect(Effect::WakeAt { id: TimerId::ParaphrasePause(id), at_ms: last_word + PAUSE_MS });
            return;
        }
        self.note(|e| format!("paraphrase {} stands on its own: a pause followed it", e.label(d.verse)));
        self.apply_paraphrase(d, &window, just_cited, now);
    }

    /// For the evaluation tools: the wording a window shares with a verse.
    pub fn shared_wording(&self, text: &str, v: VerseId) -> f32 {
        self.shared_identifying_weight(text, v)
    }

    /// `text` holds four words in a row that are `v`'s own and found in at most a few verses (ANCHOR_DF_MAX).
    fn said_rare_phrase(&self, text: &str, v: VerseId) -> bool {
        let lex = &self.k.lexicon;
        let stems: Vec<_> = norm(text).split(' ').filter(|w| !w.is_empty()).map(|w| lex.vocab().id(&heal(w))).collect();
        stems.windows(4).any(|g| match g {
            [Some(a), Some(b), Some(c), Some(d)] => lex.anchor(&[*a, *b, *c, *d]).is_some_and(|id| lex.anchor_entries(id).iter().any(|e| e.verse == v)),
            _ => false,
        })
    }

    /// The heaviest run of `v`'s telling words said in `text` in the verse's order, small words on either side left out
    /// (IDF sum).
    pub fn own_run(&self, text: &str, v: VerseId) -> f32 {
        let telling = |w: &str| w.len() >= 3 && !is_stop_word(w) && !LINKING.contains(&w);
        let said: Vec<String> = norm(text).split(' ').filter(|w| telling(w)).map(heal).collect();
        let lex = &self.k.lexicon;
        let mut best = 0.0f32;
        for words in [lex.kjv().words(v), lex.first_other().and_then(|o| o.words(v))].into_iter().flatten() {
            // ending[j]: the weight of the run ending at the verse word before this one and said[j - 1].
            let mut ending = vec![0.0f32; said.len() + 1];
            for &w in words.iter().filter(|w| telling(lex.vocab().word(**w))) {
                let stem = heal(lex.vocab().word(w));
                for j in (0..said.len()).rev() {
                    ending[j + 1] = if said[j] == stem { ending[j] + lex.idf(w) } else { 0.0 };
                    best = best.max(ending[j + 1]);
                }
            }
        }
        best
    }

    /// Identifying weight (IDF sum) of the verse's words said in `text`, each stem once.
    fn shared_identifying_weight(&self, text: &str, v: VerseId) -> f32 {
        let said: HashSet<String> = norm(text).split(' ').filter(|w| w.len() >= 3 && !is_stop_word(w)).map(heal).collect();
        let lex = &self.k.lexicon;
        let mut seen: HashSet<String> = HashSet::new();
        let mut idf = 0.0;
        for words in [lex.kjv().words(v), lex.first_other().and_then(|o| o.words(v))].into_iter().flatten() {
            for &w in words {
                let s = lex.vocab().word(w);
                if s.len() < 3 || is_stop_word(s) {
                    continue;
                }
                let stem = heal(s);
                if said.contains(&stem) && seen.insert(stem) {
                    idf += lex.idf(w);
                }
            }
        }
        idf
    }

    pub(crate) fn on_paraphrase(&mut self, id: u32, hits: Vec<MeaningHit>, now: u64) {
        let Some(i) = self.meaning.asked.iter().position(|a| a.0 == id) else { return };
        let (_, windows, just_cited, words, _) = self.meaning.asked.remove(i);
        let found: Vec<VerseId> = hits.iter().map(|h| h.verse).collect();
        let weighed: Vec<Weighed> = hits
            .into_iter()
            .map(|hit| {
                let said = windows.get(hit.window).map_or("", String::as_str);
                Weighed { lex: self.shared_identifying_weight(said, hit.verse), phrase: self.said_rare_phrase(said, hit.verse), run: self.own_run(said, hit.verse), hit }
            })
            .collect();
        let decision = self.decide_paraphrase(&weighed, now);
        self.meaning.picked = self.alike_pick(&weighed).map(|w| w.hit.verse);
        if let Some(d) = decision.filter(|d| d.target == Target::Screen) {
            let w = weighed.iter().find(|w| w.hit.verse == d.verse);
            let next = weighed.iter().filter(|w| w.hit.verse != d.verse).filter_map(|w| w.hit.rerank).fold(0.0f32, f32::max);
            self.note(|e| format!("meaning sure: {} rr {:.3} lead {:.3} cos {:.3} wording {:.1} phrase {} run {:.1}", e.label(d.verse), d.rerank.unwrap_or(0.0), d.rerank.unwrap_or(0.0) - next, w.map_or(0.0, |w| w.hit.cos), d.lex, w.is_some_and(|w| w.phrase), w.map_or(0.0, |w| w.run)));
        }
        self.meaning.close = decision.is_some() || weighed.iter().any(|w| w.hit.rerank.is_some_and(|r| r >= CLOSE_RERANK));
        let near = self.near_top(&weighed);
        // Two searches running on the same verse, or on two verses worded alike: Deuteronomy 31:6 and
        // 1 Chronicles 28:20 ("be strong and of good courage… he will not fail thee") took turns at the
        // top, so neither held twice and nothing was offered (24 Sep clip, 14 Nov 2026). The verses
        // worded alike are offered together (apply_paraphrase).
        let same = |a: VerseId, b: VerseId| a == b || self.k.lexicon.twins(a).iter().any(|t| t.verse == b);
        let agreed = match (decision, self.meaning.prev) {
            (Some(d), prev) if prev.is_some_and(|p| same(p.verse, d.verse)) || self.meaning.prev_near.is_some_and(|n| same(n, d.verse)) => Some(d),
            (None, Some(p)) if near.is_some_and(|n| same(n, p.verse)) => Some(p),
            _ => None,
        };
        // The run of searches on one verse: where it began, in words heard.
        self.meaning.first = match (agreed.or(decision), self.meaning.first) {
            (Some(d), Some((f, at))) if agreed.is_some() && same(f, d.verse) => Some((f, at)),
            (Some(d), _) => Some((d.verse, words)),
            (None, _) => None,
        };
        // A second search confirms only with CONFIRM_WORDS more said: searches two words apart read nearly the
        // same words, and agreeing put ordinary talk up as offers (12 Dec 2026).
        let confirmed = agreed.filter(|_| self.meaning.first.is_some_and(|(_, at)| words.saturating_sub(at) >= CONFIRM_WORDS));
        let held = match decision {
            // The surest kind of match needs no second search (paraphrase cases, 12 Dec 2026: 10 more
            // found, the same wrong offers, no wrong sends; where it goes is still decided as before).
            Some(d) if d.score >= SEND_SCORE => Some(d),
            _ => confirmed,
        };
        self.meaning.prev = decision;
        self.meaning.prev_near = near;
        // A decision no second search has confirmed yet: a pause may (on_paraphrase_pause).
        self.meaning.single = match (held, decision) {
            (None, Some(d)) => Some((id, d, windows[0].clone(), just_cited)),
            _ => None,
        };
        if let Some(d) = held {
            self.apply_paraphrase(d, &windows[0], just_cited, now);
        } else if let Some(d) = decision.filter(|d| self.clear_at_once(d, &weighed, now)) {
            // Offered at once; the screen waits for a second search or a pause to confirm it.
            self.apply_paraphrase(Decision { target: Target::Suggestions, ..d }, &windows[0], just_cited, now);
        }
        // Then within the chapters the sermon points at.
        if !just_cited {
            if let Some(scope) = self.scope_verses(now) {
                let id = self.next_request_id();
                let mut verses: Vec<VerseId> = scope.into_iter().collect();
                verses.sort();
                self.out.requests.push(Request::Scoped { id, text: windows[0].clone(), verses, limit: SCOPED_LIMIT });
                self.meaning.scoped = Some((id, found));
            }
        }
    }

    /// A paraphrase decision, confirmed: to the screen or Possible Matches.
    fn apply_paraphrase(&mut self, Decision { verse: v, target, score, rerank: rr, lex, own_words }: Decision, window: &str, just_cited: bool, now: u64) {
        {
            let target = if just_cited { Target::Suggestions } else { target };
            let on_screen = self.screen.last_detected.map(|(d, _, _)| d) == Some(v);
            let r = self.r(v);
            let in_cited_chapter = just_cited
                && (self.sermon.iter().rev().find(|c| c.named).is_some_and(|c| c.book == r.book && c.chapter == Some(r.chapter))
                    || self.screen.up_verse().is_some_and(|u| {
                        let u = self.r(u);
                        u.book == r.book && u.chapter == r.chapter
                    }));
            if !(target == Target::Suggestions && (on_screen || in_cited_chapter)) {
                // An offer comes with the verses worded the same (twins::worded_alike).
                let mut verses = vec![v];
                if target == Target::Suggestions {
                    verses.extend(self.worded_alike(v));
                }
                let mut c = Candidate::new(verses, Method::Paraphrase, score, target)
                    .evidence(Evidence { paraphrase_score: Some(score), rerank: rr, similarity: Some(score), matched_idf: Some(lex), ..Default::default() })
                    .from_text(window);
                c.hold = (target == Target::Suggestions).then_some(Hold::ParaphraseUnsure);
                c.unique_phrase = own_words;
                // Already chosen over the verses saying the same thing by the words said (alike_pick).
                c.twin_resolved = target == Target::Screen && self.meaning.picked == Some(v);
                self.decide(c, now);
            }
        }
    }

    pub(crate) fn on_scoped(&mut self, id: u32, hits: &[(VerseId, f32)], now: u64) {
        let Some((asked, found)) = self.meaning.scoped.take() else { return };
        if asked != id {
            self.meaning.scoped = Some((asked, found));
            return;
        }
        let Some(&(v, s)) = hits.first() else { return };
        let margin = hits.get(1).map_or(1.0, |h| s - h.1);
        let (min, lead) = self.cfg.meaning_thresholds.scoped;
        if s >= min && margin >= lead && !found.contains(&v) {
            self.decide(Candidate::new(vec![v], Method::Semantic, s, Target::Suggestions), now);
        }
    }

    /// A decision one search may offer before a second confirms it: in the passage in play, or a clear
    /// winner (the screen's cross-encoder bar and lead over the next verse). Anything else waits for the next
    /// search, two words on. Offering every first find put ordinary talk up as offers ("thank God victory is
    /// here" as 1 Corinthians 15:57, 23 of 332 paraphrase cases, 12 Dec 2026).
    fn clear_at_once(&self, d: &Decision, results: &[Weighed], now: u64) -> bool {
        if self.passage_named_in_play(d.verse, now) {
            return true;
        }
        let (s_rr, _, _, s_margin) = self.cfg.meaning_thresholds.send;
        let rr = d.rerank.unwrap_or(0.0);
        let next = results.iter().filter(|w| w.hit.verse != d.verse).filter_map(|w| w.hit.rerank).fold(0.0f32, f32::max);
        rr >= s_rr && rr - next >= s_margin
    }

    /// The cross-encoder's top verse, when it clears NEAR_REPEAT_RR and the offer's floors.
    fn near_top(&self, results: &[Weighed]) -> Option<VerseId> {
        let (_, cos, lex) = self.cfg.meaning_thresholds.offer;
        let top = results.iter().filter(|w| w.hit.rerank.is_some()).max_by(|a, b| a.hit.rerank.unwrap_or(0.0).total_cmp(&b.hit.rerank.unwrap_or(0.0)))?;
        (top.hit.rerank.unwrap_or(0.0) >= NEAR_REPEAT_RR && top.hit.cos >= cos && top.lex >= lex).then_some(top.hit.verse)
    }

    /// Of the verses at the top of a search that say the same thing (a gospel saying told twice, a verse
    /// repeated), the one whose own words were said, when its wording is clearly ahead. The cross-encoder
    /// scores such verses alike, so its lead can't part them; an operator goes by the words.
    fn alike_pick<'a>(&self, results: &'a [Weighed]) -> Option<&'a Weighed> {
        let rr_of = |w: &Weighed| w.hit.rerank.unwrap_or(-1.0);
        let top = results.iter().filter(|w| w.hit.rerank.is_some()).max_by(|a, b| rr_of(a).total_cmp(&rr_of(b)))?;
        let (_, _, _, s_margin) = self.cfg.meaning_thresholds.send;
        let most = results.iter().filter(|w| w.hit.rerank.is_some() && rr_of(top) - rr_of(w) < s_margin).map(|w| w.lex).fold(0.0f32, f32::max);
        let close: Vec<&Weighed> = results.iter().filter(|w| w.hit.rerank.is_some() && rr_of(top) - rr_of(w) < s_margin && w.lex >= most * RIVAL_WORDING_SHARE).collect();
        // Every verse in the race must say the same as the top one; a different verse this close is still a race.
        if !close.iter().all(|w| w.hit.verse == top.hit.verse || self.same_saying(top.hit.verse, w.hit.verse)) {
            return None;
        }
        let best = close.iter().copied().max_by(|a, b| a.lex.total_cmp(&b.lex))?;
        let runner = close.iter().filter(|w| w.hit.verse != best.hit.verse).map(|w| w.lex).fold(None, |m: Option<f32>, l| Some(m.map_or(l, |m| m.max(l))))?;
        (best.lex - runner >= ALIKE_WORDING_LEAD).then_some(best)
    }

    /// The paraphrase decision, or nothing.
    fn decide_paraphrase(&self, results: &[Weighed], now: u64) -> Option<Decision> {
        let t = self.cfg.meaning_thresholds;
        let rr_of = |w: &Weighed| w.hit.rerank.unwrap_or(-1.0);
        let mut ranked: Vec<&Weighed> = results.iter().collect();
        ranked.sort_by(|a, b| rr_of(b).total_cmp(&rr_of(a)).then(b.hit.cos.total_cmp(&a.hit.cos)));
        // Verses saying the same thing race as one, the one whose words were said (alike_pick).
        let pick = self.alike_pick(results);
        let top = pick.or(ranked.first().copied())?;
        let second = ranked.iter().find(|r| r.hit.verse != top.hit.verse && !(pick.is_some() && self.same_saying(top.hit.verse, r.hit.verse)));
        // The rival the screen's lead is measured against: one the words said don't rule out (RIVAL_WORDING_SHARE).
        let rival = ranked.iter().find(|r| r.hit.verse != top.hit.verse && !(pick.is_some() && self.same_saying(top.hit.verse, r.hit.verse)) && r.lex >= top.lex * RIVAL_WORDING_SHARE);
        let named = book_mentions_recent(self);
        // A verse the church has had up time and again (learned.rs) is offered as readily as a
        // passage in play; only offered, never sent.
        let affinity = |v: VerseId| {
            let familiar = named.contains(&self.r(v).book) || self.cfg.learned.familiar.contains(&v);
            self.passage_affinity(v, now).max(if familiar { 2.0 } else { 0.0 })
        };
        let of = |w: &Weighed, target: Target, score: f32| Decision { verse: w.hit.verse, target, score, rerank: w.hit.rerank, lex: w.lex, own_words: w.own_words() };
        let out = |target: Target, score: f32| Some(of(top, target, score));
        match top.hit.rerank {
            Some(rr) => {
                let (s_rr, s_cos, s_lex, s_margin) = t.send;
                let margin = rival.map_or(1.0, |s| rr - rr_of(s).max(0.0));
                let sendable = rr >= s_rr && top.hit.cos >= s_cos && top.lex >= s_lex;
                // The owner, 12 Dec 2026: "the beauty of paraphrase is putting the scripture on screen as he's speaking, not
                // after"; when sure, anywhere. Sure is the cross-encoder at the screen's bar, an offer's cosine and wording,
                // and the verse quoted, with no other quoted as much (Weighed::quoted_alone). The cross-encoder alone put
                // praise talk up ("stand to your feet" as Psalm 26:12), a phrase alone names the wrong verse about as often
                // as the right one, and both together still put "lift up your right hand to heaven" up as Deuteronomy 32:40.
                // Its lead over the next verse isn't asked for: it scores a whole theme alike (John 1:5, "the light shineth
                // in darkness", led Psalm 139:12 by 0.01), and the words part them. 12 recorded sermons, 2 Jan 2027: 161
                // matches sure against 96 with the lead and a phrase, right as often, and about half those not in the
                // answer key were said too. Sure without the verse's own words is offered at once instead.
                if rr >= s_rr && top.hit.cos >= t.offer.1 && top.lex >= t.offer.2 && top.quoted_alone(results) {
                    return out(Target::Screen, SEND_SCORE);
                }
                if rr >= s_rr && margin >= s_margin && top.hit.cos >= t.offer.1 {
                    return out(Target::Suggestions, OFFER_SCORE);
                }
                if sendable && second.is_some_and(|s| affinity(top.hit.verse) >= 2.0 && affinity(s.hit.verse) < 2.0) {
                    return out(Target::Suggestions, SEND_SCORE);
                }
                let (o_rr, o_cos, o_lex) = if affinity(top.hit.verse) >= 2.0 { t.offer_in_play } else { t.offer };
                if rr >= o_rr && top.hit.cos >= o_cos && top.lex >= o_lex {
                    return out(Target::Suggestions, OFFER_SCORE);
                }
                let (m_rr, m_cos, m_lex, m_margin) = t.offer_modern;
                let mut by_modern: Vec<&Weighed> = results.iter().filter(|r| r.hit.rerank_modern.is_some()).collect();
                by_modern.sort_by(|a, b| b.hit.rerank_modern.unwrap_or(0.0).total_cmp(&a.hit.rerank_modern.unwrap_or(0.0)));
                let m_top = by_modern.first()?;
                let m_second = by_modern.iter().find(|r| r.hit.verse != m_top.hit.verse).and_then(|r| r.hit.rerank_modern).unwrap_or(0.0);
                let m = m_top.hit.rerank_modern.unwrap_or(0.0);
                (m >= m_rr && m_top.hit.cos >= m_cos && m_top.lex >= m_lex && m - m_second.max(0.0) >= m_margin)
                    .then(|| of(m_top, Target::Suggestions, OFFER_SCORE))
            }
            None => {
                // A service in another language, with no cross-encoder: a match this sure goes up on its
                // own, as a quote read from a Bible the detector has no wording of. Surer than an offer in
                // cosine, shared wording and its lead over the next verse; the search must hold twice running.
                let (s_cos, s_lex, s_lead) = t.send_no_rerank;
                let lead = second.map_or(1.0, |s| top.hit.cos - s.hit.cos);
                if top.hit.cos >= s_cos && top.lex >= s_lex && lead >= s_lead {
                    return out(Target::Screen, SEND_SCORE);
                }
                let (n_cos, n_lex) = t.offer_no_rerank;
                (top.hit.cos >= n_cos && top.lex >= n_lex).then(|| of(top, Target::Suggestions, OFFER_SCORE))
            }
        }
    }
}

impl Engine {
    /// `v`'s chapter is the passage the sermon is on, by what was said or put up, not by matches
    /// alone: in a range being read, announced, named in the last few minutes, waiting for its
    /// verse, or on screen in the last minute.
    pub(crate) fn passage_named_in_play(&self, v: VerseId, now: u64) -> bool {
        let r = self.r(v);
        let same = |x: VerseId| {
            let x = self.r(x);
            (x.book, x.chapter) == (r.book, r.chapter)
        };
        self.range.all.iter().any(|x| same(*x))
            || self.in_announced_passage(r.book, r.chapter)
            || self.sermon.iter().any(|c| c.named && c.book == r.book && c.chapter == Some(r.chapter) && now.saturating_sub(c.at) < super::core::CONTEXT_WINDOW_MS)
            || self.chapter_pending.as_ref().is_some_and(|p| (p.book, p.chapter) == (r.book, r.chapter))
            || self.screen.up.is_some_and(|(u, at)| same(u) && now.saturating_sub(at) < super::scoring::SAME_BOOK_WINDOW_MS)
    }
}

/// Books named in the last 25 words of speech.
fn book_mentions_recent(e: &Engine) -> Vec<kairo_bible::Book> {
    let recent = e.paraphrase_recent_text();
    let words: Vec<&str> = recent.split_whitespace().collect();
    crate::reference::book_mentions(&words[words.len().saturating_sub(25)..].join(" "), e.k.books, e.cfg.lang)
}
