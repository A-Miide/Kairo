//! The second judge (docs/DETECTOR_FOUNDATIONS.md, stage 3): one probability that a verse found in the
//! words is the verse being said, from all the evidence at once.
//!
//! It stands in for steps 5–9 of `decide.rs` only, and only for running words, word-for-word quotes and
//! fingerprints. What a path or the passage in play holds against a verse is evidence here among the
//! rest, never a veto. A verse the preacher names never comes here: citations go up at once.
//!
//! Off in the app (`Judge::Rules`). `Judge::Watch` lets the rules decide and writes down the evidence, which
//! is what the judge is fitted on (`scripts/eval/fit_judge.py`).

use std::collections::HashSet;
use std::ops::ControlFlow::{self, Break, Continue};
use std::sync::Arc;

use kairo_bible::VerseId;

use super::core::{Candidate, Engine, Held};
use super::decide::Moment;
use super::evidence::{evidence_words, meaningful_words, plain_tokens, stem_lite};
use super::types::{Hold, Method, Target};

/// Speech this recent can be the verse being said.
const HEARD_MS: u64 = 15_000;
/// Speech a whole verse can be read in: how much of it was said in order is looked for here.
const READ_MS: u64 = 25_000;

#[derive(Clone, Debug, Default, PartialEq)]
pub enum Judge {
    /// The rules of `decide.rs` decide.
    #[default]
    Rules,
    /// The rules decide; the evidence is written down (`Output::judged`).
    Watch,
    /// The evidence decides.
    Evidence(Arc<Learned>),
}

/// One question asked of the evidence, then another by its answer; `value` is what is known on reaching it.
#[derive(Clone, Debug, PartialEq, serde::Deserialize)]
pub struct Question {
    pub value: f32,
    #[serde(default)]
    pub ask: Option<Box<Ask>>,
}

#[derive(Clone, Debug, PartialEq, serde::Deserialize)]
pub struct Ask {
    pub evidence: String,
    pub at_most: f32,
    pub yes: Question,
    pub no: Question,
}

/// What the sermons taught: questions whose answers add up, and the bars a probability has to clear.
#[derive(Clone, Debug, Default, PartialEq, serde::Deserialize)]
pub struct Learned {
    pub trees: Vec<Question>,
    pub screen: f32,
    pub offer: f32,
}

impl Learned {
    pub fn probability(&self, evidence: &[(&'static str, f32)]) -> f32 {
        let start: f32 = self.trees.iter().map(|t| t.value).sum();
        let sum: f32 = self.counted(evidence).iter().map(|(_, x)| x).sum();
        1.0 / (1.0 + (-(start + sum)).exp())
    }

    /// What each piece of evidence added or took away.
    fn counted(&self, evidence: &[(&'static str, f32)]) -> Vec<(&'static str, f32)> {
        let mut out: Vec<(&'static str, f32)> = evidence.iter().map(|(name, _)| (*name, 0.0)).collect();
        for tree in &self.trees {
            let mut here = tree;
            while let Some(ask) = &here.ask {
                let i = evidence.iter().position(|(name, _)| *name == ask.evidence);
                let next = if i.map_or(0.0, |i| evidence[i].1) <= ask.at_most { &ask.yes } else { &ask.no };
                match i {
                    Some(i) => out[i].1 += next.value - here.value,
                    None => debug_assert!(false, "no such evidence: {}", ask.evidence),
                }
                here = next;
            }
        }
        out
    }

    /// Why: the evidence that counted most, for (+) and against (−), strongest first.
    pub fn reasons(&self, evidence: &[(&'static str, f32)], most: usize) -> Vec<(&'static str, f32)> {
        let mut counted = self.counted(evidence);
        counted.retain(|(_, x)| x.abs() >= 0.1);
        counted.sort_by(|a, b| b.1.abs().total_cmp(&a.1.abs()));
        counted.truncate(most);
        counted
    }
}

/// One candidate's evidence and where it landed.
#[derive(Clone, Debug, PartialEq)]
pub struct Judged {
    pub verse: VerseId,
    pub method: Method,
    pub evidence: Vec<(&'static str, f32)>,
    /// It was already the verse on screen: nothing hung on the judgement.
    pub already_up: bool,
    pub target: Target,
}

/// The matches this judge knows: those made on the verse's own words.
pub(crate) fn judges(m: Method) -> bool {
    matches!(m, Method::Stream | Method::Verbatim | Method::Fingerprint)
}

/// How much of `verse` was said in its own order: the share of its words, and the longest unbroken run of them.
fn said_in_order(verse: &[String], said: &[String]) -> (f32, usize) {
    if verse.is_empty() {
        return (0.0, 0);
    }
    let mut common = vec![0usize; said.len() + 1];
    let mut run = vec![0usize; said.len() + 1];
    let mut longest = 0;
    for v in verse {
        let (mut common_before, mut run_before) = (0, 0);
        for (j, w) in said.iter().enumerate() {
            let (common_here, run_here) = (common[j + 1], run[j + 1]);
            (common[j + 1], run[j + 1]) = if v == w { (common_before + 1, run_before + 1) } else { (common_here.max(common[j]), 0) };
            longest = longest.max(run[j + 1]);
            (common_before, run_before) = (common_here, run_here);
        }
    }
    (common[said.len()] as f32 / verse.len() as f32, longest)
}

fn stems(text: &str) -> Vec<String> {
    plain_tokens(text).iter().map(|w| stem_lite(w)).collect()
}

fn yes(b: bool) -> f32 {
    f32::from(u8::from(b))
}

impl Engine {
    /// `said_in_order` for the wording of `v` that fits best.
    fn verse_said_in_order(&self, v: VerseId, said: &[String]) -> (f32, usize) {
        self.verse_wordings(v).into_iter().map(|t| said_in_order(&stems(t), said)).max_by(|a, b| a.0.total_cmp(&b.0)).unwrap_or_default()
    }

    /// Everything known for and against `c`, as numbers of about one.
    pub(crate) fn evidence_for(&self, c: &Candidate, m: &Moment, now: u64) -> Vec<(&'static str, f32)> {
        let top = c.verses[0];
        let r = self.r(top);
        let e = &c.evidence;
        let method = |of: Method| yes(c.method == of);
        let weight = e.matched_idf.or(e.idf).unwrap_or(0.0);
        let held = |h: Hold| yes(c.hold == Some(h));

        let up = self.screen.up.map(|(v, at)| (self.r(v), v, at));
        let fresh = |at: u64| (1.0 - now.saturating_sub(at) as f32 / super::scoring::SAME_BOOK_WINDOW_MS as f32).max(0.0);
        let same_chapter = up.filter(|(u, ..)| (u.book, u.chapter) == (r.book, r.chapter));
        let ahead = same_chapter.map_or(0, |(u, ..)| i32::from(r.verse) - i32::from(u.verse));

        // The verse's own rare words said lately, and of them those said since the verse up went up.
        let heard_from = now.saturating_sub(HEARD_MS);
        let up_at = up.map_or(0, |(_, _, at)| at + 1);
        let lately = evidence_words(&self.t.words.since(heard_from));
        let since_up = evidence_words(&self.t.words.since(heard_from.max(up_at)));
        let mine = evidence_words(self.verse_text(top));
        let others: HashSet<String> = up.filter(|(_, v, _)| *v != top).map(|(_, v, _)| evidence_words(self.verse_text(v))).unwrap_or_default();
        let rarity = |verse: VerseId, heard: &HashSet<String>, not_in: &HashSet<String>| -> f32 {
            let mut seen = HashSet::new();
            let said = meaningful_words(self.verse_text(verse)).into_iter().filter(|w| {
                let stem = stem_lite(w);
                heard.contains(&stem) && !not_in.contains(&stem) && seen.insert(stem)
            });
            (said.map(|w| self.k.lexicon.idf_of(&w)).sum::<f32>() / 20.0).min(2.0)
        };
        let covered = if mine.is_empty() { 0.0 } else { mine.intersection(&lately).count() as f32 / mine.len() as f32 };

        let read = stems(&self.t.words.since(now.saturating_sub(READ_MS)));
        let (in_order, longest_run) = self.verse_said_in_order(top, &read);
        let rival = self.k.lexicon.twins(top).iter().map(|t| t.verse).chain(self.worded_alike(top)).map(|v| self.verse_said_in_order(v, &read).0).fold(0.0, f32::max);
        let up_in_order = up.filter(|(_, v, _)| *v != top).map_or(0.0, |(_, v, _)| self.verse_said_in_order(v, &read).0);

        vec![
            ("said_in_order", in_order),
            ("longest_run", (longest_run as f32 / 10.0).min(1.5)),
            ("words_in_order", (in_order * stems(self.verse_text(top)).len() as f32 / 20.0).min(1.5)),
            ("rival_fits_better", (rival - in_order).max(0.0)),
            ("rival_fits_as_well", yes(rival > 0.0 && rival >= in_order)),
            ("up_said_in_order", up_in_order),
            ("stream", method(Method::Stream)),
            ("verbatim", method(Method::Verbatim)),
            ("fingerprint", method(Method::Fingerprint)),
            ("own_score", m.score.b),
            ("stream_confirmed", yes(e.confirmed)),
            ("stream_words", e.matched.unwrap_or(0) as f32 / 10.0),
            ("only_verse_with_phrase", yes(e.df == Some(1))),
            ("quote_coverage", method(Method::Verbatim) * e.similarity.unwrap_or(0.0)),
            ("wording_weight", (weight / 20.0).min(2.0)),
            ("unique_phrase", yes(c.unique_phrase)),
            ("said_lately", covered),
            ("rare_words_lately", rarity(top, &lately, &HashSet::new())),
            ("own_words_since_up", rarity(top, &since_up, &others)),
            ("up_words_since_up", up.filter(|(_, v, _)| *v != top).map_or(0.0, |(_, v, _)| rarity(v, &since_up, &mine))),
            ("corroborated", yes(m.corroborated)),
            ("agreement", m.score.a),
            ("sermon_points_here", yes(self.context_supports(top, now))),
            ("affinity", self.passage_affinity(top, now).min(3.0)),
            ("continues", yes(m.continuity)),
            ("next_verse", yes(ahead == 1)),
            ("further_on", yes(ahead > 1)),
            ("behind_up", yes(ahead < 0)),
            ("other_chapter_up", up.filter(|_| same_chapter.is_none()).map_or(0.0, |(.., at)| fresh(at))),
            ("other_book_up", up.filter(|(u, ..)| u.book != r.book).map_or(0.0, |(.., at)| fresh(at))),
            ("already_shown", yes(self.screen.shown_this_book.contains(&top))),
            ("against_range", yes(m.score.capped)),
            ("passage_goes_on", yes(c.method == Method::Stream && self.paths.passage_competes.is_some_and(|p| p != (r.book, r.chapter)))),
            ("quote_held_elsewhere", yes(self.held_quote_elsewhere(r, now))),
            ("screen_or_citation_first", yes(!c.returning && self.text_match_held(c, top, now).is_some())),
            ("worded_alike", yes(!self.worded_alike(top).is_empty())),
            ("disagreed", yes(c.verbatim_disagreed)),
            ("thin_stream", held(Hold::ThinStream)),
            ("below_quote_bar", held(Hold::QuoteBelowBar)),
            ("uncorroborated_quote", held(Hold::QuoteUncorroborated)),
            ("behind_reading", held(Hold::QuoteBehindReading)),
            ("explained_elsewhere", held(Hold::QuoteExplainedElsewhere)),
            ("tied", held(Hold::QuoteTie)),
            ("numbers_disagree", held(Hold::BareNumbersDisagree)),
            ("range_not_read_on", held(Hold::RangeNotReadOnYet)),
            ("looks_like_passage", held(Hold::LooksLikePassage)),
            ("looks_like_up", held(Hold::LooksLikeVerseUp)),
        ]
    }

    /// Where the evidence puts `c`. Three things are not weighed: words being sung, several verses the same
    /// words fit, and a verse offered as the other reading are never sent.
    pub(crate) fn judge_by_evidence(&mut self, c: &mut Candidate, m: &Moment, w: &Learned, now: u64) -> ControlFlow<Target, Target> {
        let evidence = self.evidence_for(c, m, now);
        let p = w.probability(&evidence);
        let only_offered = c.verses.len() > 1 || c.hold == Some(Hold::OtherReading) || self.song_ongoing(now);
        let target = if p >= w.screen && !only_offered {
            Target::Screen
        } else if p >= w.offer {
            Target::Suggestions
        } else {
            Target::Drop
        };
        self.note(|e| {
            let why: Vec<String> = w.reasons(&evidence, 5).iter().map(|(name, x)| format!("{name} {x:+.1}")).collect();
            format!("{} {} by evidence: {p:.3} → {target:?} ({})", c.method.wire(), e.label(c.verses[0]), why.join(", "))
        });
        // Weighed again when another method lands the verse (weigh, step 4); one that already has is not waited for.
        if target != Target::Screen && !only_offered && !m.corroborated && c.method != Method::Fingerprint {
            self.awaiting.insert(c.verses[0], Held { candidate: c.clone(), at: now });
        }
        if target == Target::Drop || (target == Target::Suggestions && c.method == Method::Fingerprint) {
            return Break(Target::Drop);
        }
        Continue(target)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_question_counts_for_the_evidence_it_asks_about() {
        let leaf = |value| Question { value, ask: None };
        let tree = Question { value: 0.5, ask: Some(Box::new(Ask { evidence: "for".into(), at_most: 0.5, yes: leaf(-1.0), no: leaf(2.0) })) };
        let w = Learned { trees: vec![tree], screen: 0.9, offer: 0.5 };
        assert!((w.probability(&[("for", 1.0)]) - 1.0 / (1.0 + (-2.0f32).exp())).abs() < 1e-6);
        assert!((w.probability(&[("for", 0.0)]) - 1.0 / (1.0 + 1.0f32.exp())).abs() < 1e-6);
        assert_eq!(w.reasons(&[("for", 1.0)], 5), vec![("for", 1.5)]);
    }

    #[test]
    fn a_passing_phrase_is_little_of_the_verse_and_a_quote_most_of_it() {
        let verse = stems("But ye are a chosen generation, a royal priesthood, an holy nation, a peculiar people");
        let (phrase, run) = said_in_order(&verse, &stems("I'm a royal priesthood now I need to move to the next level"));
        assert!(phrase < 0.3 && run == 3, "{phrase} {run}");
        let (quote, run) = said_in_order(&verse, &stems("he said ye are a chosen generation a royal uh priesthood an holy nation a peculiar people"));
        assert!(quote > 0.85 && run >= 7, "{quote} {run}");
        assert_eq!(said_in_order(&verse, &[]), (0.0, 0));
    }

    #[test]
    fn reasons_come_strongest_first_and_leave_out_what_counted_for_nothing() {
        let leaf = |value| Question { value, ask: None };
        let ask = |evidence: &str, no| Question { value: 0.0, ask: Some(Box::new(Ask { evidence: evidence.into(), at_most: 0.5, yes: leaf(0.0), no: leaf(no) })) };
        let w = Learned { trees: vec![ask("for", 2.0), ask("against", -3.0), ask("absent", 4.0)], screen: 0.9, offer: 0.5 };
        assert_eq!(w.reasons(&[("for", 1.0), ("absent", 0.0), ("against", 1.0)], 5), vec![("against", -3.0), ("for", 2.0)]);
    }
}
