//! The one place a candidate becomes a decision (`detection-spec/01-decision.md`).

use std::ops::ControlFlow::{self, Break, Continue};

use kairo_bible::VerseId;

use super::core::{Candidate, Engine, Held};
use super::judge::{judges, Judge, Judged};
use super::evidence::fits_first_at_least_as_well;
use super::scoring::{self, ScoreContext, SAME_BOOK_WINDOW_MS};
use super::twins::TwinOutcome;
use super::types::{Hold, Method, OnScreen, Target};

use std::collections::HashSet;

/// A verse shown and replaced comes back only on words of its own at least this rare.
const RETURN_MIN_IDF: f32 = 3.0;
/// A verse quoted again this closely comes back past the repeat filter.
const REQUOTE_MIN_SCORE: f32 = 0.95;
/// A verse matched this closely, word for word, goes up on its words alone (step 5b).
const NEAR_EXACT_SCORE: f32 = 0.95;

/// How long a finished range (its last verse reached) still holds off other books.
const FINISHED_RANGE_HOLD_MS: u64 = 30_000;
const SUGGESTION_DEDUP_MS: u64 = 180_000;
/// Two different kinds of match offering the same verse this close together agree.
const AGREE_WITHIN_MS: u64 = 20_000;
/// A word-for-word quote held for a second opinion keeps its passage in play this long.
const HELD_QUOTE_MS: u64 = 20_000;
/// A verse shown this recently is still in the operator's hands.
const SHOWN_RECENTLY_MS: u64 = 60_000;
/// "What is being said now", for a text match against the verse on screen: this much speech.
pub(crate) const NEWEST_SPEECH_MS: u64 = 6_000;
const DETECT_DEDUP_MS: u64 = 45_000;
const DIRECT_DEDUP_MS: u64 = 5_000;
const SEND_DEDUP_MS: u64 = 8_000;
const CORRECTED_AWAY_WINDOW_MS: u64 = 15_000;
const LATE_CORROBORATION_WINDOW_MS: u64 = 20_000;
/// A partial quote corroborates another method only with half the verse heard in order.
pub const CORROBORATING_QUOTE_COVERAGE: f32 = 0.5;
/// A near-complete quote is the verse being said; the on-screen comparison doesn't apply.
const ON_SCREEN_GUARD_MAX_COVERAGE: f32 = 0.8;
/// How long a book just named, numbers still to come, holds back readings of other books.
const CITATION_PENDING_MS: u64 = 8_000;
/// A chapter just named holds text matches elsewhere this long.
const CHAPTER_NAMED_HOLD_MS: u64 = 30_000;
const VERBATIM_AUTOSEND_MIN: f32 = 0.95;
/// "The newest speech" is at least this many words (one Deepgram sentence;
/// several of the offline engine's short locked runs).
pub(crate) const RECENT_SPEECH_WORDS: usize = 12;
/// Matched wording this identifying is a quote, not a coincidence ("no
/// respecter of persons" 15.8, "our light affliction" 15.1; "in the name of
/// Jesus Christ" 10.6, "all the days of our life" 12.4). On the dev sermons'
/// dropped offers: 12 of 13 real at or above, 3 of 16 below.
const DISTINCTIVE_WORDING_IDF: f32 = 14.5;

fn distinctive_wording(c: &Candidate) -> bool {
    let e = &c.evidence;
    let weight = match c.method {
        Method::Verbatim => e.matched_idf,
        Method::Stream => e.matched_idf.or(e.idf),
        _ => None,
    };
    weight.is_some_and(|w| w >= DISTINCTIVE_WORDING_IDF)
}

/// Cross-encoder score from which a paraphrase offer needs no support from the sermon's context.
const PARAPHRASE_STANDS_ALONE: f32 = 0.995;
/// …and only when it shares this much of the verse's identifying wording. Measured
/// 2026-10-16 (replay, meaning on, dev): the near-certain offers with less were
/// congregational instructions ("lift up your right hand", "stand to your feet");
/// every right one that relied on standing alone shared 15 or more but one.
const PARAPHRASE_STANDS_ALONE_LEX: f32 = 13.0;

/// What steps 0–4 found about the moment a candidate came in.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Moment {
    /// It goes on with the chapter on screen.
    pub continuity: bool,
    pub score: scoring::Score,
    /// Where the score alone would put it.
    pub decided: Target,
    pub corroborated: bool,
}

impl Engine {
    /// Decides a candidate and applies the decision. Returns where it landed.
    pub(crate) fn decide(&mut self, mut c: Candidate, now: u64) -> Target {
        let m = match self.weigh(&mut c, now) {
            Continue(m) => m,
            Break(done) => return done,
        };
        if c.pressed {
            return self.put_out(c, Target::Screen, 1.0, now);
        }
        let score = if m.continuity { c.score.max(m.score.total) } else { m.score.total };
        if c.hold.is_none() && self.surer_at_this_moment(&c, score) {
            c.hold = Some(Hold::SaidBeforeTheChange);
        }
        let judge = self.cfg.judge.clone();
        let seen = (judge != Judge::Rules && judges(c.method)).then(|| (c.verses[0], c.method, self.screen.up_verse() == Some(c.verses[0]), self.evidence_for(&c, &m, now)));
        let judged = match &judge {
            Judge::Evidence(w) if judges(c.method) => self.judge_by_evidence(&mut c, &m, w, now),
            _ => self.judge_by_rules(&mut c, &m, now),
        };
        let target = match judged {
            Continue(target) => self.put_out(c, target, score, now),
            Break(done) => done,
        };
        if let Some((verse, method, already_up, evidence)) = seen {
            self.out.judged.push(Judged { verse, method, evidence, already_up, target });
        }
        target
    }

    /// Steps 0–4: what the moment says about a candidate, before anything is judged.
    fn weigh(&mut self, c: &mut Candidate, now: u64) -> ControlFlow<Target, Moment> {
        let Some(&top) = c.verses.first() else { return Break(Target::Drop) };
        if !self.cfg.audit_off.is_empty() && self.cfg.audit_off.iter().any(|o| o == c.method.wire()) {
            return Break(Target::Drop);
        }
        self.detour_seen(&c, now);

        // 0a. A refrain put up on its words alone: the verse any path finds next tells which it was.
        if c.verses.len() == 1 && c.corrected_from.is_none() {
            self.refrain_followed_by(top, now);
        }

        // 0'. What was said before the operator acted can't replace what they put up, or fill the screen they cleared.
        match self.before_the_operator(c, now) {
            Some(Ok(())) => {
                self.note(|e| format!("{} {} dropped: said before the operator acted", c.method.wire(), e.label(top)));
                return Break(Target::Drop);
            }
            Some(Err(hold)) => c.hold = Some(hold),
            None => {}
        }

        // 0. A range the preacher cited moving on: its next verse goes up as named, no scoring.
        if c.reading_on {
            self.put_up(top, c.method, now);
            return Break(Target::Screen);
        }

        // 0b. A quote of a verse just cited by its numbers alone names the book.
        if c.method.is_text_match() {
            if let Some(cited) = self.bare_citation_quoted(&c, now) {
                return Break(self.decide(cited, now));
            }
            // …and one whose book was taken from the sermon so far, then quoted in another book.
            if let Some(named) = self.quote_names_borrowed_book(&c, now) {
                return Break(self.decide(named, now));
            }
            // …and a quote of a verse with other numbers waits: "chapter seven verse twenty two …
            // unless the beast of the field multiply" put Exodus 23:29 up before "little by little"
            // showed it was Deuteronomy 7:22 (Oyedepo, dev build 2026-10-21).
            if self.bare_numbers_disagree(&c, now) {
                c.hold = Some(Hold::BareNumbersDisagree);
            }
        }

        // 0c. A number read out of the passage ("…fifty and six") isn't the preacher calling a verse.
        if c.hold.is_none() && matches!(c.method, Method::DirectPartial | Method::Continuation) && self.number_read_in_passage() {
            c.hold = Some(Hold::NumberReadInPassage);
        }
        // …nor is a word of it that sounds like a book ("…and Levites: one" is not Leviticus 1).
        if matches!(c.method, Method::Direct | Method::ContextCitation | Method::DirectPartial) && c.hold.is_none() && self.book_word_read_in_passage(top, now) {
            c.hold = Some(Hold::BookWordReadInPassage);
            // Nor does its chapter wait for a verse: retried after the words moved on, it went up.
            let b = self.r(top).book;
            if self.chapter_pending.as_ref().is_some_and(|p| p.book == b) {
                self.chapter_pending = None;
            }
        }

        // 0d. What was said before the screen changed can't undo the change.
        if self.undoes_the_screen(&c, now) {
            c.hold = Some(Hold::SaidBeforeTheChange);
        }

        // 1. A cited range's next verse moves the range, from any method.
        let advance = if matches!(c.hold, Some(Hold::NumberReadInPassage | Hold::BookWordReadInPassage | Hold::SaidBeforeTheChange)) { RangeAdvance::No } else { self.try_range_advance_by_detection(&c, now) };
        match advance {
            RangeAdvance::Moved => return Break(Target::Screen),
            RangeAdvance::Held => c.hold = Some(Hold::RangeNotReadOnYet),
            RangeAdvance::No => {}
        }

        // 1b, 1c. A text match held back by the passage being read, or by the verse up.
        if c.method.is_text_match() && c.hold.is_none() {
            c.hold = self.held_by_what_is_read(c, top, now);
        }

        // 2. A verse continuing the chapter on screen is promoted.
        let continuity = !c.verbatim_disagreed && c.hold.is_none() && self.continues_chapter(&c, now);
        if continuity {
            c.intent = Target::Screen;
        }

        // 3. One score.
        let r = self.r(top);
        // When the verse up went up, however it got there (an operator's send counts as much as Kairo's).
        let on_screen = self.screen.up.map(|(v, at)| OnScreen { verse: self.r(v), at_ms: at });
        // A range read to its last verse holds only a little while after:
        // with nothing left to read, a quote from elsewhere is the sermon
        // moving on (Joel 2 finished, then Acts 2:16 "spoken by the prophet Joel").
        let range_holds = self.range.current.is_some() && !self.range.soft && (!self.range.queue.is_empty() || now.saturating_sub(self.range.moved_at) < FINISHED_RANGE_HOLD_MS);
        // A verse number called in the range's own chapter is the preacher moving within it ("skip to
        // verse thirty five" during 29:20–25), not a stray match to hold off.
        let called_in_chapter = matches!(c.method, Method::DirectPartial | Method::ContextCitation | Method::Continuation)
            && self.range.current.is_some_and(|cur| (self.r(cur).book, self.r(cur).chapter) == (r.book, r.chapter));
        let range_collision = match self.range.current {
            Some(_) if range_holds && !self.range.all.contains(&top) && !called_in_chapter => Some(!self.speech_favours_over_range(top)),
            _ => None,
        };
        let ctx = ScoreContext {
            now_ms: now,
            on_screen,
            already_shown: self.screen.shown_this_book.contains(&top),
            range_book: self.range.current.filter(|_| range_holds).map(|v| self.r(v).book),
            range_collision,
            named_person_in_chapter: self.person_in_chapter(r, now),
            // Only a verse that is itself a near-duplicate of one in the
            // chapter on screen: Acts 2:17 (Joel 2:28) waits, Peter's own
            // "this is that which was spoken by the prophet Joel" doesn't. Nor does one whose own words,
            // which its twin lacks, are being said ("for the remission of sins" with Luke 22:20 up).
            confusable_with_screen: on_screen.is_some_and(|s| {
                self.k.confusable((r.book, r.chapter), (s.verse.book, s.verse.chapter))
                    && self.k.lexicon.twins(top).iter().any(|t| {
                        let tr = self.r(t.verse);
                        tr.book == s.verse.book && tr.chapter == s.verse.chapter && !self.own_words_heard(top, t.verse)
                    })
            }),
        };
        let s = scoring::score(r, c.method, &c.evidence, &ctx, &self.ledger);
        // A second opinion: another method that landed the verse and may vouch for this one (scoring::vouches).
        let corroborated = self.ledger.corroborated(r, c.method);
        let decided = scoring::target(s.total, c.method, corroborated, s.very_high);
        let second_opinion = (decided != Target::Drop || continuity)
            && !(c.method == Method::Verbatim && c.evidence.similarity.unwrap_or(0.0) < CORROBORATING_QUOTE_COVERAGE);
        let evidence = c.source.as_deref().map(|s| self.evidence_key(top, s));
        self.ledger.record_evidence(r, c.method, now, second_opinion, evidence);

        if second_opinion {
            self.second_opinion_for(top, c.method, now);
        }
        self.note(|e| {
            format!(
                "{} {} {:.3}: B {:.2} D {:+.2} A {:+.2} = {:.2} → {decided:?}{}{}{}",
                c.method.wire(),
                e.label(top),
                c.score,
                s.b,
                s.d,
                s.a,
                s.total,
                if continuity { " (continues the chapter)" } else { "" },
                if corroborated { " (corroborated)" } else { "" },
                c.hold.map_or(String::new(), |h| format!(" (held: {h:?})"))
            )
        });
        Continue(Moment { continuity, score: s, decided, corroborated })
    }

    /// Steps 1b and 1c, for a match on the words alone.
    fn held_by_what_is_read(&self, c: &Candidate, top: VerseId, now: u64) -> Option<Hold> {
        // 1b. A cited passage being read doesn't go back on shared wording: a verse the reading has
        // passed is called back by its number (that's a citation, not a text match). Deuteronomy
        // 28:1–6 cited and read, then 28:13 ("…if that thou hearken unto the commandments of the LORD
        // thy God"): a fingerprint put 28:2 ("hearken unto the voice of the LORD thy God") back up,
        // its rare word "hearken" taken for 28:2 said again (church PC, 22 Nov 2026).
        if self.behind_in_passage(top, now) && !self.number_said(top, now) {
            return Some(Hold::QuoteBehindReading);
        }
        // 1c. While a passage is read, a verse elsewhere that looks like one of its verses waits in
        // Possible Matches: Psalm 103:8 went up over Exodus 34:6 read in the BSB, 1 Chronicles 1
        // over Genesis 36 (read-passage, 23 Nov 2026).
        if self.looks_like_passage(top) {
            return Some(Hold::LooksLikePassage);
        }
        // …and a look-alike of the verse on screen, cited or not.
        // Not a correction: the verse read next telling which of a refrain's verses it was ("then shall the
        // earth yield her increase" makes Psalm 67:3 up the refrain at 67:5) is exactly a look-alike
        // replacing the one up.
        (c.corrected_from.is_none() && self.looks_like_verse_up(top, now)).then_some(Hold::LooksLikeVerseUp)
    }

    /// Step 4: `method` landed `top`, which may be the second opinion a held match waited for.
    fn second_opinion_for(&mut self, top: VerseId, method: Method, now: u64) {
        // 4. A match held for want of a second method (running words, or a quote of the verse's own
        // words): another method has now landed it on the verse's words or its reference.
        if !self.passage_fits_as_well(top) && self.awaiting.get(&top).is_some_and(|h| scoring::vouches(method, h.candidate.method)) {
            if let Some(held) = self.awaiting.remove(&top) {
                if now.saturating_sub(held.at) < LATE_CORROBORATION_WINDOW_MS {
                    self.redo.push(held.candidate);
                }
            }
        }
    }

    /// Steps 5–9: the score, then what the paths and the passage in play hold against it.
    fn judge_by_rules(&mut self, c: &mut Candidate, m: &Moment, now: u64) -> ControlFlow<Target, Target> {
        let Moment { continuity, score: s, decided, corroborated } = *m;
        let top = c.verses[0];
        let r = self.r(top);
        let mut target = if continuity { Target::Screen } else { decided };

        // 5. What the path knew and the score can't see only ever demotes: a named hold (types::Hold)
        // keeps it to Possible Matches whatever the score.
        // The one hold a second method can lift is a part-quote below the word-for-word bar: two
        // methods independently landing the verse, and the score clearing the screen bar with them,
        // is a preacher giving a verse in their own order ("believe in your heart the Lord Jesus,
        // confess with your mouth…" for Romans 10:9, live-clip test 2026-11-09).
        let hold = c.hold.filter(|h| !(*h == Hold::QuoteBelowBar && corroborated && !c.verbatim_disagreed) && !self.cfg.audit_off.iter().any(|o| *o == format!("{h:?}")));
        if target == Target::Screen && ((c.verbatim_disagreed && !continuity) || hold.is_some()) {
            target = Target::Suggestions;
        }

        // 5a. The same new words also matched a verse further on in the chapter on screen: a text match
        // from another book is only offered. A lone match elsewhere never replaces the passage in play
        // (Psalm 79:11 for Ephesians 1:19, live 13 Nov 2026).
        let mut demoted = false;
        if target == Target::Screen && !continuity && c.method == Method::Stream && self.paths.passage_competes.is_some_and(|p| p != (r.book, r.chapter)) {
            self.note(|e| format!("{} offered, not sent: the passage on screen goes on in the same words", e.label(top)));
            target = Target::Suggestions;
            demoted = true;
        }
        // …and while a word-for-word quote of one passage is held for a second opinion, a lone
        // running-words match in another passage is only offered: Ephesians 1:18 held, Psalm 79:11
        // went up on seven words it shares (handover 13 Nov 2026, open item 1).
        if target == Target::Screen && !continuity && !corroborated && c.method == Method::Stream && self.held_quote_elsewhere(r, now) {
            self.note(|e| format!("{} offered, not sent: a quote of another passage is being held", e.label(top)));
            target = Target::Suggestions;
            demoted = true;
        }
        // A word-for-word quote held for want of a second opinion is the passage the speech is in, and
        // waits for that opinion (step 4): the meaning match of the same verse often comes after it.
        if target == Target::Suggestions && c.method == Method::Verbatim && c.verses.len() == 1 && matches!(c.hold, Some(Hold::QuoteUncorroborated | Hold::QuoteBelowBar)) {
            if c.hold == Some(Hold::QuoteUncorroborated) {
                self.paths.held_quote = Some((r.book, r.chapter, now));
            }
            self.hold_for_corroboration(c.clone(), now);
        }

        // 5b. Said almost word for word, one verse: it goes up (owner, 2026-10-30: "if it matches 99%
        // it is correct"). Only the words matched in order (not a meaning or keyword match), only a
        // verse no other verse's wording ties with once the tie-breaker has had its say, never one
        // held for a reason of its own, already up, or behind the passage being read.
        // Never past a cap (a cited range, a twin chapter on screen) or step 5a's demotion: 5b used to
        // run after them and could undo both.
        if target == Target::Suggestions
            && !s.capped
            && !demoted
            && matches!(c.method, Method::Stream | Method::Verbatim)
            && c.score >= NEAR_EXACT_SCORE
            && c.verses.len() == 1
            && c.hold.is_none()
            && !c.verbatim_disagreed
            && self.worded_alike(top).is_empty()
            && self.screen.up_verse() != Some(top)
            && !self.screen.up_verse().is_some_and(|u| {
                let ur = self.r(u);
                ur.book == r.book && ur.chapter == r.chapter && r.verse < ur.verse
            })
        {
            self.note(|e| format!("{} said almost word for word ({:.2}): up", e.label(top), c.score));
            target = Target::Screen;
        }

        // 6. A verse's identifying words in any order are a second opinion,
        // never an offer of their own: in a sermon those words recur, and on
        // their own they were mostly wrong.
        // The same for a meaning search within the chapters in play: never right
        // on its own (0 of 21 on the dev sermons), so it only corroborates.
        if target == Target::Drop || (target == Target::Suggestions && matches!(c.method, Method::Fingerprint | Method::Semantic)) {
            return Break(Target::Drop);
        }

        // 7. A twin of the passage in play is explained by it — unless it's the other reading
        // offered on purpose (a refrain's other verses).
        if target == Target::Suggestions && c.method.is_text_match() && c.hold != Some(Hold::OtherReading) && self.twin_in_play(top, now) {
            return Break(Target::Drop);
        }

        // 7b. Part of a verse's wording (a phrase, a fragment of a quote) is
        // offered only where the sermon supports it: its passage is in play, it
        // belongs to what the sermon is about, or another method agrees. A
        // near-complete quote, or wording found almost nowhere else, stands on
        // its own.
        if target == Target::Suggestions && self.partial_text_match(&c) && distinctive_wording(&c) && !corroborated && !self.context_supports(top, now) {
            self.note(|e| format!("{} offer of {} stands on its distinctive wording «{}»", c.method.wire(), e.label(top), c.source.as_deref().unwrap_or("")));
        }
        if target == Target::Suggestions && self.partial_text_match(&c) && !distinctive_wording(&c) && !corroborated && !c.unique_phrase && !self.context_supports(top, now) {
            self.note(|e| format!("{} offer of {} dropped: partial wording, nothing in the sermon points at it [{:?}] «{}»", c.method.wire(), e.label(top), c.evidence, c.source.as_deref().unwrap_or("")));
            return Break(Target::Drop);
        }

        target = match self.settle_twins(c, target, now) {
            Continue(t) => t,
            done => return done,
        };

        // 9. A text match doesn't replace what's on screen unless what's being said favours it.
        if target == Target::Screen && c.method.is_text_match() && !c.returning {
            if let Some(why) = self.text_match_held(c, top, now) {
                self.note(|e| format!("{} offered, not sent: {why}", e.label(top)));
                target = Target::Suggestions;
            }
        }
        Continue(target)
    }

    /// Step 8, for whatever judged the candidate.
    fn settle_twins(&mut self, c: &mut Candidate, mut target: Target, now: u64) -> ControlFlow<Target, Target> {
        let top = c.verses[0];
        // 8. Near-duplicate twins: the better-supported one, or both offered.
        if target == Target::Screen && !c.twin_resolved && !c.method.names_its_verse() {
            match self.resolve_twin(top, now) {
                Some(TwinOutcome::Switch(twin)) => {
                    let mut t = c.clone();
                    t.verses = vec![twin];
                    t.twin_resolved = true;
                    t.intent = Target::Screen;
                    return Break(self.decide(t, now));
                }
                Some(TwinOutcome::Hold(twin)) => {
                    if let Some((reached, others)) = self.refrain_reached(top, now) {
                        self.note(|e| format!("{} is a refrain of its chapter: {} reached, the rest offered", e.label(top), e.label(reached)));
                        let mut t = c.clone();
                        t.verses = vec![reached];
                        t.twin_resolved = true;
                        t.intent = Target::Screen;
                        let sent = self.decide(t, now);
                        if sent == Target::Screen {
                            self.refrain_up(reached, others.clone(), now);
                            let mut o = Candidate::new(others, c.method, c.score, Target::Suggestions).held(Hold::OtherReading);
                            o.twin_resolved = true;
                            self.decide(o, now);
                        }
                        return Break(sent);
                    }
                    target = Target::Suggestions;
                    c.verses = vec![top, twin];
                }
                None => {}
            }
        }

        Continue(target)
    }

    /// Steps 10–13: repeats, corrections and the one way out, whatever judged the candidate.
    fn put_out(&mut self, mut c: Candidate, mut target: Target, score: f32, now: u64) -> Target {
        let top = c.verses[0];
        let r = self.r(top);
        // 10. Offer a verse once per three minutes, and never one the operator has on screen or just
        // had there. Another kind of match finding it again does offer it again: two kinds agreeing
        // are shown even where one alone wouldn't be (the meaning match for Romans 10:9 was hidden,
        // and the word-for-word match 4 s later was dropped as a repeat, 13 Nov 2026).
        if target == Target::Suggestions {
            let method = c.method;
            // Kinds of match wrong too often to show alone (Config::hidden_offers) are kept out of
            // Possible Matches, unless another kind offered the same verse within AGREE_WITHIN_MS:
            // two kinds agreeing are shown (Romans 10:9 by meaning and word for word, 13 Nov 2026).
            // This was the server's, on its own wall clock, outside what a replay sees; and a hidden
            // offer still counted as offered here, so the verse couldn't be offered for 3 minutes.
            let mut agreed = false;
            self.screen.offers.retain(|_, seen| {
                seen.retain(|(t, _)| now.saturating_sub(*t) < AGREE_WITHIN_MS);
                !seen.is_empty()
            });
            for v in &c.verses {
                let seen = self.screen.offers.entry(*v).or_default();
                agreed |= seen.iter().any(|(_, m)| *m != method);
                seen.push((now, method));
            }
            if !agreed && self.hidden_alone(&c) {
                self.note(|e| format!("{} offer of {} hidden: that kind is right too seldom alone", method.wire(), e.label(top)));
                self.show(c.verses.clone(), method, score, Target::Drop, c.corrected_from);
                return Target::Drop;
            }
            let fresh: Vec<VerseId> = c
                .verses
                .iter()
                .copied()
                .filter(|v| self.screen.recent_suggestions.get(v).is_none_or(|(t, kinds)| now.saturating_sub(*t) >= SUGGESTION_DEDUP_MS || !kinds.contains(&method)))
                .filter(|v| self.screen.up_verse() != Some(*v) && self.screen.recent_detections.get(v).is_none_or(|t| now.saturating_sub(*t) >= SHOWN_RECENTLY_MS))
                .collect();
            if self.screen.recent_suggestions.len() > 200 {
                self.screen.recent_suggestions.retain(|_, (t, _)| now.saturating_sub(*t) < SUGGESTION_DEDUP_MS);
            }
            for v in &fresh {
                let e = self.screen.recent_suggestions.entry(*v).or_insert((now, Vec::new()));
                if now.saturating_sub(e.0) >= SUGGESTION_DEDUP_MS {
                    e.1.clear();
                }
                e.0 = now;
                e.1.push(method);
            }
            if fresh.is_empty() {
                return Target::Drop;
            }
            c.verses = fresh;
        }

        // 11. Nor does a citation bring back what was left behind.
        if target == Target::Screen && c.method == Method::Direct && !c.pressed && self.left_behind(top, now) {
            target = Target::Suggestions;
        }

        // 11a. A verse this church's operator has taken back down after it went up on wording alone
        // (learned.rs) is offered, not sent, when only wording brings it up again.
        if target == Target::Screen && !c.method.names_its_verse() && self.cfg.learned.taken_down.contains(&top) {
            target = Target::Suggestions;
        }

        // 12a. Don't flood the screen with the same verse. A verse the operator steps back to isn't up.
        if target == Target::Screen {
            let spoken = matches!(c.method, Method::Direct | Method::Continuation);
            let window = if spoken { DIRECT_DEDUP_MS } else { DETECT_DEDUP_MS };
            let same_book_continuation = self.screen.last_sent_book.is_some_and(|(b, t)| b == r.book && now.saturating_sub(t) < SAME_BOOK_WINDOW_MS)
                && self.screen.last_detected.map(|(v, _, _)| v) != Some(top);
            let overrides_weaker = spoken && self.screen.last_detected.is_some_and(|(_, _, m)| !matches!(m, Method::Direct | Method::Continuation));
            // …or a range called from the verse up that isn't the range in play yet: "John 3:16" heard
            // live, then "…to 17" in the final, is that range from now on (its first verse stays up,
            // the rest follow the reading).
            let wider_range = c.method == Method::Direct
                && c.verses.len() > 1
                && self.screen.last_detected.map(|(v, _, _)| v) == Some(top)
                && self.range.all != c.verses;
            let stepped_to = c.pressed && self.screen.up_verse() != Some(top);
            if !same_book_continuation && !overrides_weaker && !wider_range && !c.returning && !stepped_to {
                // …nor held to the repeat window once the operator cleared it or went on, and it was said again.
                let again = self.screen.up_verse() != Some(top) && self.screen.recent_detections.get(&top).is_some_and(|t| self.said_since_the_operator(top, c.method, *t));
                if !again && self.screen.last_detected.is_some_and(|(v, t, _)| v == top && now.saturating_sub(t) < window) {
                    return Target::Drop;
                }
                // …but a verse replaced since may come back when it's clearly said again, or when it's
                // the reading's own verse after a detour: John 3:16 quoted in full again 25 s after
                // Romans 5:8 replaced it, and Romans 8:30 read after Ephesians 1:5 (path audit), were dropped.
                let back = again || self.screen.up_verse() != Some(top) && (c.score >= REQUOTE_MIN_SCORE || self.range.current == Some(top));
                if !back && self.screen.recent_detections.get(&top).is_some_and(|t| now.saturating_sub(*t) < window) {
                    return Target::Drop;
                }
            }
            self.screen.last_detected = Some((top, now, c.method));
            self.screen.recent_detections.insert(top, now);
            self.detour_shown(top, c.method, c.returning, now);
            // Whatever put a verse up, its next verses are held, so a reading on goes up at the next
            // verse's opening words as in a range called out. Only a verse cited by reference held
            // them: Psalm 149:1 up from "Psalm one forty nine" and its words, every later verse waited
            // ~6 words to be found again, read word for word (owner, live 2026-10-27).
            if self.cfg.auto_send && c.verses.len() == 1 && (self.range.current.is_none() || self.range.soft) && !self.range.all.contains(&top) {
                self.set_soft_range(top, now);
                self.range.soft_quoted = c.method.is_text_match();
            }
            if self.screen.recent_detections.len() > 100 {
                self.screen.recent_detections.retain(|_, t| now.saturating_sub(*t) <= DETECT_DEDUP_MS);
            }
        }

        // 13. Out, the one way a verse leaves the engine.
        self.show(c.verses.clone(), c.method, score, target, c.corrected_from);
        if target == Target::Screen && self.cfg.auto_send {
            let fresh_send = c.pressed || self.screen.last_sent.is_none_or(|(v, t)| v != top || now.saturating_sub(t) >= SEND_DEDUP_MS);
            if fresh_send {
                self.screen.last_sent = Some((top, now));
                self.screen.last_sent_book = Some((r.book, now));
                self.screen.bookless = (c.method == Method::DirectPartial).then_some((top, now));
                if c.method == Method::Direct {
                    let said_at = self.cited_where(&c, now);
                    self.screen.last_citation = Some((top, now, said_at));
                } else {
                    if c.method != Method::Continuation {
                        self.note_replaced_citation(top, now);
                    }
                    // A chapter and verse said (book from context, or said before) is a citation too: the next
                    // verse called in the same breath waits for this one's reading (called.rs).
                    if c.method == Method::ContextCitation && !c.returning {
                        self.screen.last_citation = Some((top, now, self.cited_where(&c, now)));
                    }
                }
                // "verse N" now means a verse of the passage on screen.
                if c.method != Method::Direct && c.method != Method::DirectPartial {
                    self.reading.update(r.book, Some(r.chapter as u32), now);
                }
                self.mark_shown(top, now);
            }
        }
        target
    }

    /// A citation can't resurrect what was corrected away, or drag the screen back over a verse already read past (a re-parse
    /// of old text), unless it was called again since the verse up went up. The operator can: Next, then Back, put the verse
    /// in Possible Matches (24 Dec 2026).
    fn left_behind(&self, v: VerseId, now: u64) -> bool {
        let corrected_back = self
            .screen
            .corrected_away
            .is_some_and(|ca| ca.verse == v && now.saturating_sub(ca.at) < CORRECTED_AWAY_WINDOW_MS && self.screen.up_verse() == Some(ca.replaced_by));
        let behind = self.screen.up_verse().is_some_and(|u| {
            let (ur, cr) = (self.r(u), self.r(v));
            ur.book == cr.book && ur.chapter == cr.chapter && cr.verse < ur.verse && self.screen.shown_this_book.contains(&v)
        });
        (corrected_back || behind) && !self.screen.up.is_some_and(|(_, at)| self.called_since(v, at))
    }

    /// Its kind of match is wrong too often to offer alone (Config::hidden_offers). Never a verse called whose book
    /// could be several ("Timothy 3:16"): nothing goes up for it, so hidden, the operator never knew it was called
    /// (24 Dec 2026). Nor a verse whose own words were said: a meaning match is right two times in three, but with the
    /// verse's own words eight in ten (Hebrews 10:35, "cast not therefore away your confidence", was hidden at 0.9995).
    fn hidden_alone(&self, c: &Candidate) -> bool {
        let called = c.method == Method::Direct && c.hold == Some(Hold::AmbiguousCitation);
        !called && !c.unique_phrase && self.cfg.hidden_offers.contains(&c.method)
    }

    /// A quote of another chapter than `r`'s was held for a second opinion just now.
    pub(crate) fn held_quote_elsewhere(&self, r: kairo_bible::VerseRef, now: u64) -> bool {
        self.paths.held_quote.is_some_and(|(b, ch, at)| (b, ch) != (r.book, r.chapter) && now.saturating_sub(at) < HELD_QUOTE_MS)
    }

    /// A text match resting on only part of a verse's wording.
    fn partial_text_match(&self, c: &Candidate) -> bool {
        let e = &c.evidence;
        match c.method {
            Method::Verbatim => e.similarity.unwrap_or(0.0) < ON_SCREEN_GUARD_MAX_COVERAGE && e.matched_idf.unwrap_or(0.0) < scoring::VERBATIM_CERTAIN_IDF,
            Method::Stream => !e.confirmed || e.matched_idf.unwrap_or(0.0) < scoring::STREAM_IDF_FULL_CONFIDENCE,
            // A paraphrase is the preacher's own words: the sermon must point at it too.
            Method::Fingerprint => true,
            // A paraphrase is the preacher's own words, so the sermon must point at it too —
            // unless the cross-encoder is nearly certain: that rule hid more right offers than
            // wrong ones (measured on the dev sermons: 15 of 26 dropped were right).
            Method::Paraphrase => e.rerank.unwrap_or(0.0) < PARAPHRASE_STANDS_ALONE || e.matched_idf.unwrap_or(0.0) < PARAPHRASE_STANDS_ALONE_LEX,
            _ => false,
        }
    }

    /// Something in the sermon points at this verse: its book or chapter is
    /// in play (cited, read, on screen, a range, a person named there, a book
    /// just named), it's among the verses the sermon keeps returning to, or
    /// the preacher has just introduced scripture ("the Bible says").
    pub(crate) fn context_supports(&self, v: VerseId, now: u64) -> bool {
        if self.passage_affinity(v, now) >= 1.0 {
            return true;
        }
        if self.paths.topic_library.as_ref().is_some_and(|l| l.contains(&v)) {
            return true;
        }
        let recent = self.paraphrase_recent_text();
        let words: Vec<&str> = recent.split_whitespace().collect();
        // While meaning searches agree on this verse, back to where the run began: waiting for a later search to
        // confirm must not carry "Jesus told them" out of reach (12 Dec 2026).
        let heard = self.t.words_heard + self.t.interim.split_whitespace().count() as u64;
        let since_run = self.meaning.first.filter(|f| f.0 == v).map_or(0, |f| heard.saturating_sub(f.1) as usize);
        let last = words[words.len().saturating_sub(25 + since_run)..].join(" ");
        crate::reference::book_mentions(&last, self.k.books, self.cfg.lang).contains(&self.r(v).book) || self.quote_signalled(&last)
    }

    /// Holds a stream match until a second method lands on the same verse.
    pub(crate) fn hold_for_corroboration(&mut self, c: Candidate, now: u64) {
        let top = c.verses[0];
        let mut held = c;
        held.hold = None;
        held.intent = Target::Screen;
        self.awaiting.insert(top, Held { candidate: held, at: now });
    }

    /// The text-match guards (rule 9): why a text match is only offered, if it is.
    pub(crate) fn text_match_held(&self, c: &Candidate, top: VerseId, now: u64) -> Option<&'static str> {
        let near_complete = c.method == Method::Verbatim && c.evidence.similarity.unwrap_or(0.0) >= ON_SCREEN_GUARD_MAX_COVERAGE && self.says_more_than_the_verse_up(top);
        Some(if self.song_ongoing(now) {
            "a song is being sung"
        } else if self.shown_verse_returns_without_new_evidence(top, now) || self.range_left_verse_returns_without_new_evidence(top, now) {
            "it was up already and nothing new was said of it"
        } else if self.chapter_just_named_elsewhere(top, c, now) {
            "another chapter was just named"
        } else if self.citation_pending_elsewhere(top, now) {
            "another book was just named"
        } else if !near_complete && self.on_screen_explains_speech_better(top, c.source.as_deref(), now) {
            "the verse on screen fits the words as well"
        } else {
            return None;
        })
    }

    /// Whether the verse has a word the one on screen lacks. A short verse is soon said in full: "God raised him from the dead", said
    /// of Romans 10:9, is all of Acts 13:30.
    fn says_more_than_the_verse_up(&self, v: VerseId) -> bool {
        let Some((up, _)) = self.screen.up else { return true };
        let (uw, vw) = (super::evidence::evidence_words(self.verse_text(up)), super::evidence::evidence_words(self.verse_text(v)));
        vw.iter().any(|w| !uw.contains(w))
    }

    /// The preacher has just named a book and its numbers are still coming ("…presses into
    /// his inheritance. Luke — 16:16"): a reading of a verse in another book waits for the
    /// citation instead of going up first (Matthew 11:12 is Luke 16:16's twin).
    fn citation_pending_elsewhere(&self, v: VerseId, now: u64) -> bool {
        // What is being said now (the interim, else the newest final), and the final before it.
        let w = &self.t.words;
        let current = w.newest();
        // The last word heard before it was a book's name…
        let before = w.newest_from();
        let Some(last) = before.checked_sub(1).and_then(|i| w.word(i)) else { return false };
        if now.saturating_sub(last.at) > CITATION_PENDING_MS {
            return false;
        }
        let Some(word) = last.text.split_whitespace().last() else { return false };
        let word: String = word.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase();
        let Some(book) = self.k.books.alias(&word) else { return false };
        // …and what is being said now starts with its chapter and verse ("16:16", "16 16",
        // "chapter …"), not just any number ("…the acts. 2 people were healed").
        let mut toks = current.split_whitespace();
        let first = toks.next().unwrap_or("");
        let second = toks.next().unwrap_or("");
        let digits = |w: &str| !w.is_empty() && w.trim_end_matches([',', '.']).chars().all(|c| c.is_ascii_digit() || c == ':');
        let reference = first.eq_ignore_ascii_case("chapter")
            || (first.contains(':') && first.chars().next().is_some_and(|c| c.is_ascii_digit()))
            || (digits(first) && digits(second));
        reference && self.r(v).book != book
    }

    fn chapter_just_named_elsewhere(&self, v: VerseId, c: &Candidate, now: u64) -> bool {
        let Some(p) = &self.chapter_pending else { return false };
        if now.saturating_sub(p.at) > CHAPTER_NAMED_HOLD_MS {
            return false;
        }
        let r = self.r(v);
        if r.book == p.book && r.chapter == p.chapter {
            return false;
        }
        !(c.method == Method::Verbatim && c.evidence.similarity.unwrap_or(0.0) >= VERBATIM_AUTOSEND_MIN)
    }

    /// The words the match was found in (else the newest speech) fit the verse
    /// on screen at least as well.
    fn on_screen_explains_speech_better(&self, v: VerseId, source: Option<&str>, now: u64) -> bool {
        let Some((up, at)) = self.screen.up else { return false };
        // A verse of the range being read is reading on — but in a hold from a single cited verse only
        // the next one is: Ezra 3:11 cited, "…shout when they praised the" jumped to 3:13 (dev build).
        let reading_on = self.range.all.contains(&v) && !(self.range.soft && self.range.queue.front() != Some(&v));
        // The verse after the one up is reading on too, range or not: "Psalm 149", verse 1 up (with
        // its twins, so no range), and 149:2 read word for word waited for the end of the sentence
        // (owner, live 2026-10-27).
        let (vr, ur) = (self.r(v), self.r(up));
        let next_verse = vr.book == ur.book && vr.chapter == ur.chapter && vr.verse == ur.verse + 1;
        if now.saturating_sub(at) > SAME_BOOK_WINDOW_MS || up == v || reading_on || next_verse {
            return false;
        }
        // Only the newest words: reaching further back reaches the verse on
        // screen being read (Isaiah 53:8 held back by 53:7's "open his mouth"). The newest stretch
        // of speech is no limit with the offline engine (it sends no words locked in, and a reading
        // can run a minute without a pause), so the last few seconds of it.
        // This stretch of speech (at most the last 6 s): the sentence before it, about the verse up,
        // held John 14:6 back after Nehemiah 8:10 went up (path audit).
        let newest = self.t.words.since(self.t.segment_started.max(now.saturating_sub(NEWEST_SPEECH_MS)));
        let said = source.unwrap_or(&newest);
        // The verse on screen read and then cited ("…established the heavens. Proverbs three
        // nineteen. How manifold are thy works…"): what follows its citation is something else.
        let u = self.r(up);
        let has_citation = crate::reference::book_mentions(said, self.k.books, self.cfg.lang).contains(&u.book);
        let after = if has_citation { super::citations::text_after_book_mention(said, u.book, u.chapter as u32) } else { said.to_string() };
        // A twin of the verse on screen shares its wording, and the shared words keep the verse up
        // (Habakkuk 2:14 against Isaiah 11:9, "as the waters cover the sea"). Any other verse needs
        // the one on screen to have words of its own heard: "O God, in wisdom" can't hold Proverbs
        // 3:19 up against Psalm 104:24 being quoted.
        // Its own words are looked for in everything said since it went up ("…power to get wealth
        // … his covenant … unto thy fathers" keeps Deuteronomy 8:18 up against 29:13).
        let twin = self.k.lexicon.twins(up).iter().any(|t| t.verse == v);
        let since = self.t.words.since(at);
        let since = if crate::reference::book_mentions(&since, self.k.books, self.cfg.lang).contains(&u.book) { super::citations::text_after_book_mention(&since, u.book, u.chapter as u32) } else { since };
        let heard = super::evidence::evidence_words(&format!("{since} {after}"));
        let (uw, vw) = (super::evidence::evidence_words(self.verse_text(up)), super::evidence::evidence_words(self.verse_text(v)));
        let up_own = uw.iter().any(|w| !vw.contains(w) && heard.contains(w));
        (twin || up_own) && fits_first_at_least_as_well(self.verse_text(up), self.verse_text(v), &after)
    }

    /// What a sighting rests on: the verse's own words found in the speech.
    fn evidence_key(&self, v: VerseId, source: &str) -> u64 {
        use std::hash::{Hash, Hasher};
        let heard = super::evidence::evidence_words(source);
        let mut words: Vec<String> = super::evidence::evidence_words(&self.match_text(v)).into_iter().filter(|w| heard.contains(w)).collect();
        words.sort();
        let mut h = std::collections::hash_map::DefaultHasher::new();
        words.hash(&mut h);
        h.finish()
    }

    /// A verse already shown and replaced goes back up only if the words said
    /// since the current verse went up are more its own than the current verse's.
    fn shown_verse_returns_without_new_evidence(&self, v: VerseId, _now: u64) -> bool {
        let Some((up, at)) = self.screen.up else { return false };
        if v == up || (!self.screen.shown_this_book.contains(&v) && !self.screen.recent_detections.contains_key(&v)) {
            return false;
        }
        // The reading's own verse, read again after a detour, is where the reading is.
        if self.range.current == Some(v) {
            return false;
        }
        let w = &self.t.words;
        let heard = super::evidence::evidence_words(&w.text(w.heard_since(at + 1).max(w.newest_from().saturating_sub(RECENT_SPEECH_WORDS as u64 * 2))..w.end()));
        let (cand, cur) = (super::evidence::evidence_words(self.verse_text(v)), super::evidence::evidence_words(self.verse_text(up)));
        // Everyday words don't bring it back: "…recruiting people to fight you" put Ezra 4:4 ("the
        // people of the land") back over 4:5 (dev build 2026-10-20).
        let rare = |verse: VerseId| -> HashSet<String> {
            super::evidence::meaningful_words(self.verse_text(verse)).iter().filter(|w| self.k.lexicon.idf_of(w) >= RETURN_MIN_IDF).map(|w| super::evidence::stem_lite(w)).collect()
        };
        let cand: HashSet<String> = cand.intersection(&rare(v)).cloned().collect();
        let (cand_only, cur_only) = super::evidence::own_words_heard(&cand, &cur, &heard);
        cand_only == 0 || cand_only <= cur_only
    }

    /// Where in the words heard a citation going up now was said: often before now, when its book was held back or
    /// settled by the words after it, or it corrects the one up. Counted from the send, the preacher's talk in between
    /// was lost, and the next verse cited waited as one of a list.
    fn cited_where(&mut self, c: &Candidate, now: u64) -> u64 {
        let held = self.screen.cited_heard.remove(&c.verses[0]).filter(|(at, _)| now.saturating_sub(*at) < 30_000).map(|(_, w)| w);
        let corrected = self.screen.last_citation.filter(|(v, _, _)| Some(*v) == c.corrected_from).map(|(_, _, w)| w);
        c.said_from.or(held).or(corrected).unwrap_or_else(|| self.t.words.end())
    }

    /// Replaces the just-cited verse with a text match: remember it, so a
    /// re-parse of the citation can't put it back.
    fn note_replaced_citation(&mut self, by: VerseId, now: u64) {
        let (Some((up, _)), Some((cited, _, words))) = (self.screen.up, self.screen.last_citation) else { return };
        if up != cited || self.t.words.end().saturating_sub(words) > super::correction::CORRECTION_WINDOW_WORDS {
            return;
        }
        let (u, b) = (self.r(up), self.r(by));
        if b.book == u.book && b.chapter == u.chapter && b.verse >= u.verse {
            return;
        }
        self.screen.corrected_away = Some(super::state::CorrectedAway { verse: up, replaced_by: by, at: now });
    }
}

pub(crate) enum RangeAdvance {
    Moved,
    Held,
    No,
}
