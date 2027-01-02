//! The engine and its funnel: every segment of speech, from any recogniser,
//! goes through `on_speech` — one path, so every improvement reaches every
//! engine (`detection-spec/00-funnel.md`).

use std::collections::HashMap;
use std::sync::Arc;

use kairo_bible::{Book, VerseId, VerseRef};

use super::check::CitationCheck;
use super::citations::CitationState;
use super::event::{Answer, Effect, Event, Output, Segment, TimerId};
use super::meaning::{MeaningState, MeaningThresholds};
use super::paths::{PathState, ReadingMode};
use super::twins::TwinState;
use super::scoring::Ledger;
use super::state::{Cited, Range, Screen, Transcript};
use super::types::{Evidence, Hold, Method, Target};
use crate::knowledge::Knowledge;
use crate::lexical::StreamMatcher;
use crate::reference::{Active, Lang, ReadingContext};

#[derive(Clone)]
pub struct Config {
    pub lang: Lang,
    pub auto_send: bool,
    pub auto_correct: bool,
    /// The offline recogniser is running (for the log, `server:engine-config`).
    pub offline: bool,
    /// The runtime answers model requests (meaning search, cross-encoder).
    pub meaning: bool,
    /// Say why each decision went where it did (`Output::notes`).
    pub explain: bool,
    pub meaning_thresholds: MeaningThresholds,
    /// What this church's services taught (learned.rs); empty by default.
    pub learned: std::sync::Arc<super::learned::Learned>,
    /// Kinds of match that are only offered and wrong too often to show alone (the server's measured
    /// accuracy): kept out of Possible Matches unless another kind offers the same verse (decide.rs).
    pub hidden_offers: Vec<Method>,
    /// Measuring only (scripts/eval/rule_audit.sh, docs/DETECTOR_FOUNDATIONS.md stage 1): holds and methods switched
    /// off by name ("ThinStream", "fingerprint"), to see what each one earns. Always empty in the app.
    pub audit_off: Vec<String>,
    /// Who decides a verse found in the words: the rules, unless a replay says otherwise (judge.rs).
    pub judge: super::judge::Judge,
    /// Whether numbers the recogniser may have misheard are read again (second_reading.rs): off, unless a replay says otherwise.
    pub second_reading: super::second_reading::SecondReading,
}

impl Default for Config {
    fn default() -> Self {
        Config { lang: Lang::En, auto_send: true, auto_correct: true, offline: false, meaning: false, explain: false, meaning_thresholds: MeaningThresholds::LEGACY, learned: Default::default(), hidden_offers: Vec::new(), audit_off: Vec::new(), judge: Default::default(), second_reading: Default::default() }
    }
}

/// A verse (or several) a path proposes, and how sure it is.
#[derive(Clone, Debug)]
pub struct Candidate {
    pub verses: Vec<VerseId>,
    pub method: Method,
    /// The path's own score for the top verse.
    pub score: f32,
    /// Where the path would put it.
    pub intent: Target,
    pub evidence: Evidence,
    /// Why it may only be offered, if the path judged its evidence too weak to send alone.
    pub hold: Option<Hold>,
    /// A cited range moving on to its next verse: it goes up as the preacher named it.
    pub reading_on: bool,
    /// The operator's own press: it goes up, and the rules that judge speech don't apply.
    pub pressed: bool,
    /// The full-index cross-check picked another verse.
    pub verbatim_disagreed: bool,
    /// Already chosen over its near-duplicate twin.
    pub twin_resolved: bool,
    /// The verse called out a moment ago, read now after a detour: it goes back up even if it was
    /// on screen less than a minute ago (paths.rs called_alike).
    pub returning: bool,
    pub corrected_from: Option<VerseId>,
    /// Where in the words heard it was cited, when that was before now (its book or chapter settled by the words after
    /// it): what the preacher has said since then is talk about it (called.rs).
    pub said_from: Option<u64>,
    /// The speech the path found it in, when that's a stretch of its own.
    pub source: Option<String>,
    /// A stretch of speech found word for word in this verse alone, as the search box would find it:
    /// offered even where nothing in the sermon points at it (paths.rs unique_phrase). So is a meaning match
    /// with the verse's own words (meaning.rs own_words), and a famous line (named.rs LINES).
    pub unique_phrase: bool,
}

impl Candidate {
    pub fn new(verses: Vec<VerseId>, method: Method, score: f32, intent: Target) -> Candidate {
        Candidate {
            verses,
            method,
            score,
            intent,
            evidence: Evidence { similarity: Some(score), ..Default::default() },
            hold: None,
            reading_on: false,
            pressed: false,
            verbatim_disagreed: false,
            twin_resolved: false,
            returning: false,
            corrected_from: None,
            said_from: None,
            source: None,
            unique_phrase: false,
        }
    }

    pub fn from_text(mut self, text: &str) -> Candidate {
        self.source = Some(text.to_string());
        self
    }

    pub fn evidence(mut self, e: Evidence) -> Candidate {
        self.evidence = e;
        self
    }

    /// Cited where the words heard stood at `words`, not now.
    pub fn said_from(mut self, words: u64) -> Candidate {
        self.said_from = Some(words);
        self
    }

    /// Offered only, for this reason.
    pub fn held(mut self, why: Hold) -> Candidate {
        self.hold = Some(why);
        self
    }

    /// The next verse of a range the preacher cited.
    pub fn reading_on(mut self) -> Candidate {
        self.reading_on = true;
        self
    }

    /// Put up by the operator, not heard.
    pub fn pressed(mut self) -> Candidate {
        self.pressed = true;
        self
    }
}

/// A chapter named with no verse yet: the live citation context. What's been said since is
/// read from the word buffer, whichever segments carried it (`detection-spec/08-word-buffer.md`).
#[derive(Clone, Debug)]
pub struct ChapterPending {
    pub book: Book,
    pub chapter: u16,
    /// The buffer position where the citation was said.
    pub from: u64,
    pub at: u64,
}

/// A stream match waiting for a second method.
#[derive(Clone, Debug)]
pub struct Held {
    pub candidate: Candidate,
    pub at: u64,
}

#[derive(Clone, Debug, Default)]
pub struct Throttles {
    pub next_verse_at: u64,
    /// Calls of a step ("next verse") in words heard up to here were acted on, or let go (steps.rs).
    pub steps_heard_to: Option<u64>,
    /// When "the next chapter" was last gone to.
    pub chapter_step_at: Option<u64>,
    pub bare_number_at: u64,
    pub verse_jump_at: u64,
    pub verse_end_at: u64,
}

/// A song is taken to be going on this long after the singing check went off (it flickers between lines), and after a song matched.
/// A quote is looked for live in at least this many of the newest words, however they were cut into segments…
const LIVE_QUOTE_WORDS: usize = 24;
/// …back to the last pause, and must be in the newest of them.
const LIVE_QUOTE_LATEST: usize = 8;
const SONG_HOLD_AFTER_SINGING_MS: u64 = 12_000;
const SONG_HOLD_AFTER_MATCH_MS: u64 = 45_000;

pub struct Engine {
    pub(crate) k: Arc<Knowledge>,
    pub(crate) cfg: Config,
    pub(crate) t: Transcript,
    pub(crate) screen: Screen,
    pub(crate) range: Range,
    /// The live slide deck, followed as a range is (deck.rs).
    pub(crate) deck: super::deck::Deck,
    /// Which song is being sung (songs.rs).
    pub(crate) songs: crate::songs::Songs,
    /// Which slide is being spoken (slides.rs).
    pub(crate) slides: crate::slides::Slides,
    pub(crate) ledger: Ledger,
    pub(crate) reading: ReadingContext,
    pub(crate) sermon: Vec<Cited>,
    pub(crate) stream: StreamMatcher,
    /// The person most recently named, and when.
    pub(crate) person: Option<(String, u64)>,
    /// When Jesus or Christ was last named: the talk is about him, so of two look-alike verses the New Testament one is meant.
    pub(crate) jesus_at: Option<u64>,
    pub(crate) chapter_pending: Option<ChapterPending>,
    /// A verse called out, and the digression away from it (detour.rs).
    pub(crate) called: Option<super::detour::Called>,
    /// Verses called together with the one up, waiting for their reading, and when (called.rs).
    pub(crate) called_waiting: Vec<(VerseId, u64)>,
    /// Where in the word buffer the newest called verse was heard: a list's next reference counts its words from there.
    pub(crate) called_words: u64,
    /// A verse cited in passing while a chapter waits for its verse (book, chapter, verse, when).
    pub(crate) passing: Option<(Book, u16, u16, u64)>,
    pub(crate) chapter_resolved_for: Option<(Book, u16)>,
    pub(crate) awaiting: HashMap<VerseId, Held>,
    pub(crate) throttle: Throttles,
    /// Decisions to re-run once the current one is done (late corroboration).
    pub(crate) redo: Vec<Candidate>,
    pub(crate) cites: CitationState,
    pub(crate) twins: TwinState,
    pub(crate) paths: PathState,
    pub(crate) reading_mode: ReadingMode,
    /// The passages the sermon announced ("Mark chapter four verses twenty one to thirty four"):
    /// book, chapter and when, newest last. They stay in play far longer than a passing citation;
    /// a later one (MacArthur's aside to "chapter six, verses seven to thirteen") doesn't end the first.
    pub(crate) announced: Vec<(Book, u16, u64)>,
    pub(crate) check: Option<CitationCheck>,
    pub(crate) meaning: MeaningState,
    pub(crate) read_in: super::read_in::ReadIn,
    pub(crate) back_to: super::back_to::BackTo,
    next_id: u32,
    /// The time of the event being handled.
    pub(crate) last_now: u64,
    pub(crate) out: Output,
}

/// A person named this recently still counts.
pub const NAMED_PERSON_WINDOW_MS: u64 = 45_000;
const MAX_CITED: usize = 8;
pub const CONTEXT_WINDOW_MS: u64 = 5 * 60 * 1000;
/// How long a chapter named without a verse waits for its verse ("go to Ezekiel twelve", then the
/// introduction, then "verse twenty one").
pub const CHAPTER_NAMED_WAITS_MS: u64 = 3 * 60 * 1000;
/// A stretch with no final this long (words) is locked in pieces by the engine itself (Engine::on_speech).
pub const SELF_LOCK_AFTER: usize = 30;
pub const SELF_LOCK_MIN: usize = 20;
pub const SELF_LOCK_TAIL: usize = 8;
/// …and waits this long for a verse number called out.
pub const VERSE_CALL_WAITS_MS: u64 = 10 * 60 * 1000;
/// An announced passage stays in play this long (a sermon spends most of its time on its text).
pub const ANNOUNCED_PASSAGE_MS: u64 = 40 * 60 * 1000;
/// Announced passages kept.
pub const ANNOUNCED_MAX: usize = 3;

impl Engine {
    pub fn new(k: Arc<Knowledge>, cfg: Config) -> Engine {
        Engine {
            k,
            cfg,
            t: Transcript::default(),
            screen: Screen::default(),
            range: Range::default(),
            deck: super::deck::Deck::default(),
            songs: crate::songs::Songs::default(),
            slides: crate::slides::Slides::default(),
            ledger: Ledger::default(),
            reading: ReadingContext::new(),
            sermon: Vec::new(),
            stream: StreamMatcher::new(),
            person: None,
            jesus_at: None,
            chapter_pending: None,
            called: None,
            called_waiting: Vec::new(),
            called_words: 0,
            passing: None,
            chapter_resolved_for: None,
            awaiting: HashMap::new(),
            throttle: Throttles::default(),
            redo: Vec::new(),
            cites: CitationState::default(),
            twins: TwinState::default(),
            paths: PathState::default(),
            reading_mode: ReadingMode::default(),
            announced: Vec::new(),
            check: None,
            meaning: MeaningState::default(),
            read_in: Default::default(),
            back_to: Default::default(),
            next_id: 0,
            last_now: 0,
            out: Output::default(),
        }
    }

    pub fn knowledge(&self) -> &Knowledge {
        &self.k
    }

    pub fn config(&self) -> &Config {
        &self.cfg
    }

    /// Settings changed mid-service (auto-send, auto-correct, the engine, meaning models).
    pub fn config_mut(&mut self) -> &mut Config {
        &mut self.cfg
    }

    /// Handle one event that happened at `now` (ms).
    pub fn handle(&mut self, event: Event, now: u64) -> Output {
        self.last_now = now;
        match event {
            Event::Doubted(doubts) => self.t.doubts = doubts,
            Event::Speech(mut seg) => {
                seg.text = self.settle_doubts(seg.text, now);
                // Slides are found from interims too: the words grow while the preacher reads, and the finder holds a match a moment.
                if let Some(h) = self.slides.hear(&seg.text, seg.is_final, now) {
                    self.effect(Effect::SlideHeard(h));
                }
                let songs = if seg.is_final { self.songs.hear(&seg.text, now, self.screen.singing) } else { None };
                // Before the songs of the whole pack: a planned song comes first.
                if let Some(p) = self.songs.hear_planned(&seg.text, seg.is_final, now, self.screen.singing) {
                    self.effect(Effect::PlannedHeard(p));
                }
                if seg.is_final {
                    if let Some(h) = songs {
                        if h.strong || (h.matched && self.screen.singing) {
                            self.screen.song_matched_at = Some(now);
                        }
                        self.effect(Effect::SongHeard(h));
                    }
                }
                self.on_speech(seg, now)
            }
            Event::OperatorSent(v) => {
                self.operator_acted(now);
                self.stepped_to(v, now);
                self.follow_from(v, now);
                self.mark_shown(v, now);
            }
            Event::OperatorCited(verses) => {
                self.operator_acted(now);
                self.operator_cited(verses, now);
            }
            Event::OperatorStep(verse) => {
                self.operator_acted(now);
                self.operator_cited(vec![verse], now);
                self.mark_shown(verse, now);   // up with Auto-send off too
            }
            Event::Restored { up, taken_down } => {
                self.operator_acted(now);
                self.restored(up, taken_down, now);
            }
            Event::Singing(on) => {
                if self.screen.singing && !on {
                    self.screen.singing_off_at = Some(now);
                }
                self.screen.singing = on;
            }
            Event::SongsSet(songs) => self.songs.set_library(songs),
            Event::SongsPlanned(songs) => self.songs.set_planned(songs),
            Event::SongPack(pack) => self.songs.set_pack(pack),
            Event::SlidesSet { slides, decks, exclude } => self.slides.set(slides, decks, exclude),
            Event::SlideLookup(on) => self.slides.set_on(on),
            Event::ScreenCleared => {
                self.operator_acted(now);
                self.screen.up = None;
            }
            Event::RangeNext => {
                self.operator_acted(now);
                self.screen.stepped_off = None;   // their press moves the passage wherever it goes next
                self.request_range_advance("the operator's Next", now);
            }
            Event::RangeJump(v) => {
                self.operator_acted(now);
                self.jump_range_to(v, now);
            }
            Event::RangeClear => self.clear_range(now),
            Event::DeckSet { deck, slides, current } => self.set_deck(deck, slides, current),
            Event::DeckAt(i) => self.deck_at(i),
            Event::DeckClear => self.clear_deck(),
            Event::Reset => self.reset(),
            Event::UtteranceEnd => {
                if let Some(chunk) = self.t.sentence.flush() {
                    self.t.last_fingerprint = now;
                    self.process_verbatim(&chunk, false, "", now);
                    self.process_fingerprint(&chunk, now);
                }
            }
            Event::Reconnected => self.forget_utterance(),
            Event::Timer(TimerId::RestatedChapter(id)) => self.on_restated_timer(id, now),
            Event::Timer(TimerId::VerseOneSaid(id)) => self.on_verse_one_said(id, now),
            Event::Timer(TimerId::ParaphrasePause(id)) => self.on_paraphrase_pause(id, now),
            Event::Answer(Answer::Compare { id, scores }) => self.on_compare(id, &scores, now),
            Event::Answer(Answer::Paraphrase { id, candidates }) => self.on_paraphrase(id, candidates, now),
            Event::Answer(Answer::Slides { id, near }) => self.deck_meaning(id, &near),
            Event::Answer(Answer::Scoped { id, hits }) => self.on_scoped(id, &hits, now),
            Event::Timer(TimerId::SentenceBuffer | TimerId::MeaningAnswer(_)) | Event::SecondarySpeech { .. } => {}
        }
        while let Some(c) = self.redo.pop() {
            self.decide(c, now);
        }
        let mut out = std::mem::take(&mut self.out);
        self.drop_misheard_in_same_breath(&mut out.effects);
        one_change_at_a_time(&mut out.effects);
        out
    }

    /// A citation misheard and corrected in the same moment never reaches the screen: a
    /// number misheard within the chapter ("Genesis 24 verse 53" for the 24:63 being read) or a
    /// book misheard for one with the same chapter and verse (Ephesians 2:10 for Philippians
    /// 2:10). Only the corrected verse goes up; the citation as heard stays one click away in
    /// Possible Matches, and is not counted as shown.
    fn drop_misheard_in_same_breath(&mut self, effects: &mut [Effect]) {
        let fixes: Vec<(VerseId, VerseId)> = effects.iter().filter_map(|e| match e {
            Effect::Show { target: Target::Screen, corrected_from: Some(from), verses, .. } if verses.len() == 1 => Some((*from, verses[0])),
            _ => None,
        }).collect();
        if fixes.is_empty() { return; }
        let misheard = |e: &Engine, from: VerseId, to: VerseId| {
            let (a, b) = (e.r(from), e.r(to));
            (a.book == b.book && a.chapter == b.chapter) || (a.chapter == b.chapter && a.verse == b.verse)
        };
        let mut demoted = Vec::new();
        for e in effects.iter_mut() {
            if let Effect::Show { target, verses, corrected_from: None, .. } = e {
                if *target == Target::Screen && verses.len() == 1 && fixes.iter().any(|(from, to)| *from == verses[0] && misheard(self, *from, *to)) {
                    *target = Target::Suggestions;
                    demoted.push(verses[0]);
                }
            }
        }
        for v in demoted {
            self.screen.shown_this_book.remove(&v);
            self.screen.recent_detections.remove(&v);
        }
    }

    /// What belongs to the utterance being heard, not the sermon.
    fn forget_utterance(&mut self) {
        self.t.interim.clear();
        self.t.self_locked.clear();
        self.t.words.drop_live();
        self.t.interim_sent.clear();
        self.t.interim_seen.clear();
        self.paths.fed.clear();
        self.t.utterance_start = None;
        self.t.sentence = Default::default();
        self.t.last_interim_verbatim = 0;
        self.t.last_fingerprint = 0;
        self.stream.reset();
        self.check = None;
        self.cites = Default::default();
        self.range.heard.clear();
        self.range.heard_open.clear();
        self.range.spent = 0;
        self.deck.forget_utterance();
        self.screen.last_citation_at = 0;
    }

    /// A new service (listening started): everything about the last one is forgotten but the verse
    /// on the output, which is still showing. Singing is heard afresh (the classifier starts again
    /// with listening, music.rs), and request ids carry on, so a meaning answer to the last
    /// service's request can't pass for one of this one's.
    fn reset(&mut self) {
        let (k, cfg) = (self.k.clone(), self.cfg.clone());
        let mut e = Engine::new(k, cfg);
        e.screen.up = self.screen.up;
        e.next_id = self.next_id;
        e.last_now = self.last_now;
        e.songs = self.songs.fresh();
        e.slides = self.slides.fresh();
        *self = e;
    }

    /// A fresh engine mid-service (new knowledge, or after a panic) that keeps what is true of the
    /// room: singing heard, and the verse on the output. Started blank, a song going on was taken for
    /// speech (its lyrics could auto-send) and the verse up was forgotten. The live deck is followed on from the slide it is on.
    pub fn restarted(&mut self, k: Arc<Knowledge>, cfg: Config) -> Engine {
        let mut e = Engine::new(k, cfg);
        e.screen.singing = self.screen.singing;
        e.screen.singing_off_at = self.screen.singing_off_at;
        e.screen.song_matched_at = self.screen.song_matched_at;
        e.screen.up = self.screen.up;
        e.next_id = self.next_id;
        e.last_now = self.last_now;
        e.songs = self.songs.fresh();
        e.slides = self.slides.fresh();
        e.deck = std::mem::take(&mut self.deck);
        e.deck.forget_utterance();
        e
    }

    /// A song is going on: people are singing, or were a moment ago, or a song just matched what was heard. Scripture heard in it
    /// (a verse's words in the lyrics) is offered, never put up by itself.
    pub(crate) fn song_ongoing(&self, now: u64) -> bool {
        let within = |at: Option<u64>, ms: u64| at.is_some_and(|t| now.saturating_sub(t) < ms);
        self.screen.singing || within(self.screen.singing_off_at, SONG_HOLD_AFTER_SINGING_MS) || within(self.screen.song_matched_at, SONG_HOLD_AFTER_MATCH_MS)
    }

    pub(crate) fn effect(&mut self, e: Effect) {
        self.out.effects.push(e);
    }

    /// The text a verse is compared with speech in: the church's own wording,
    /// else the KJV.
    pub(crate) fn verse_text(&self, v: VerseId) -> &str {
        self.k.lexicon.own().and_then(|o| o.text(v)).or_else(|| self.k.corpus.kjv().text(v)).unwrap_or("")
    }

    /// Every wording of a verse the engine has (the KJV, the church's own, NLT, NIV…): a preacher
    /// reading the NLT says its words, not the KJV's.
    pub(crate) fn verse_wordings(&self, v: VerseId) -> Vec<&str> {
        std::iter::once(self.k.corpus.kjv().text(v)).chain(self.k.lexicon.others().iter().map(|o| o.text(v))).flatten().filter(|t| !t.is_empty()).collect()
    }

    pub(crate) fn r(&self, v: VerseId) -> VerseRef {
        self.k.verse_ref(v)
    }

    pub(crate) fn active(&self, now: u64) -> Active {
        self.reading.active(now)
    }

    /// What a "verse N" is said against: the passage being read, else a chapter named without a verse
    /// and still waiting for one. "Go to Ezekiel twelve…" then three-quarters of a minute of
    /// introduction, then "go from verse twenty one": the reading context (45 s) had lapsed, and the
    /// verse called never went up (live, 2026-10-27). A named chapter waits up to CHAPTER_NAMED_WAITS_MS.
    pub(crate) fn verse_call_context(&self, now: u64) -> Active {
        // A chapter waiting for its verse outlasts a verse cited in passing meanwhile ("turn to Romans
        // 8 … you know John 3:16 tells us … look at verse 28" is Romans 8:28).
        if let (Some(p), Some((_, _, _, at))) = (&self.chapter_pending, self.passing) {
            if at >= p.at && now.saturating_sub(p.at) < CHAPTER_NAMED_WAITS_MS {
                return Active { book: Some(p.book), chapter: Some(p.chapter as u32) };
            }
        }
        let a = self.active(now);
        if a.chapter.is_some() {
            return a;
        }
        // Lapsed, or only the book still in play (named again, no chapter): the chapter waiting for its
        // verse, if it's that book's or nothing else is in play.
        // A verse number may come long after ("go to Ezekiel twelve", five minutes of introduction,
        // "go to verse twenty three"): ten minutes for that, where picking its verse from the words
        // said stops after three (citations.rs no_citation).
        match &self.chapter_pending {
            Some(p) if now.saturating_sub(p.at) < VERSE_CALL_WAITS_MS && a.book.is_none_or(|b| b == p.book) => {
                Active { book: Some(p.book), chapter: Some(p.chapter as u32) }
            }
            _ => a,
        }
    }

    /// Records a passage as in play: named (a citation) or read (a strong text match).
    pub(crate) fn note_cited(&mut self, book: Book, chapter: Option<u16>, verse: Option<u16>, named: bool, now: u64) {
        let entry = Cited { book, chapter, verse, at: now, named };
        if let (true, Some(c), Some(v)) = (named, chapter, verse) {
            if let Some(id) = self.k.id(VerseRef::new(book, c, v)) {
                self.note_called(id);
            }
        }
        if let Some(i) = self.sermon.iter().position(|c| c.book == book && c.chapter == chapter && c.verse == verse) {
            // A reading of a named passage leaves the citation as it was.
            if !named && self.sermon[i].named {
                return;
            }
            self.sermon.remove(i);
        }
        self.sermon.push(entry);
        self.sermon.retain(|c| now.saturating_sub(c.at) <= CONTEXT_WINDOW_MS);
        while self.sermon.len() > MAX_CITED {
            let at = self.sermon.iter().position(|c| !c.named).unwrap_or(0);
            self.sermon.remove(at);
        }
    }

    /// `book` `chapter` is (again) one of the sermon's passages.
    pub(crate) fn announce(&mut self, book: Book, chapter: u16, now: u64) {
        self.announced.retain(|(b, c, _)| (*b, *c) != (book, chapter));
        self.announced.push((book, chapter, now));
        if self.announced.len() > ANNOUNCED_MAX {
            self.announced.remove(0);
        }
    }

    /// The announced passage's chapter is `book` `chapter`.
    pub(crate) fn in_announced_passage(&self, book: Book, chapter: u16) -> bool {
        self.announced.iter().any(|(b, c, at)| *b == book && *c == chapter && self.last_now.saturating_sub(*at) <= ANNOUNCED_PASSAGE_MS)
    }

    pub(crate) fn recently_cited(&self, now: u64) -> impl Iterator<Item = &Cited> {
        self.sermon.iter().filter(move |c| now.saturating_sub(c.at) <= CONTEXT_WINDOW_MS)
    }

    pub(crate) fn note(&mut self, f: impl FnOnce(&Engine) -> String) {
        if self.cfg.explain {
            let n = f(self);
            self.out.notes.push(n);
        }
    }

    pub(crate) fn label(&self, v: VerseId) -> String {
        let r = self.r(v);
        format!("{} {}:{}", r.book.name(), r.chapter, r.verse)
    }

    pub(crate) fn next_request_id(&mut self) -> u32 {
        self.next_id += 1;
        self.next_id
    }

    /// Every recogniser, on every platform, comes through here. One that ends an utterance only at a
    /// pause (the Core ML engine; any engine while a preacher talks on) sends a single interim that grows
    /// for half a minute or more, and everything that works on finished words (verse numbers after a
    /// chapter, reading through a passage, verse ends, chapter follow-ups, quotes) waited for it (live,
    /// 2026-10-29). So once a stretch runs past SELF_LOCK_AFTER words, its settled part is locked here, in
    /// pieces of at least SELF_LOCK_MIN words, the newest SELF_LOCK_TAIL kept live, and never cut where a
    /// citation may carry on ("John three", "verse", "and"). An engine that locks words itself (ONNX,
    /// Deepgram's finals) never reaches the threshold, so nothing changes for it.
    fn on_speech(&mut self, seg: Segment, now: u64) {
        let words: Vec<&str> = seg.text.split_whitespace().collect();
        let plain = |w: &str| w.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase();
        // The same stretch, its locked words already acted on: the recogniser may still revise a
        // word or two in them, and those words aren't to be handled (and settled) a second time.
        // A new stretch differs nearly everywhere.
        let locked = self.t.self_locked.len();
        // Where the locked words end now, found by their last few words: a word merged or split before the cut ("in
        // to" → "into", "twenty eight" → "28") moves everything after it, and counting by position skipped (or
        // repeated) the first word after the cut, or took the whole stretch for a new one (detector audit, 19 Nov
        // 2026). The revised wording of the locked part is kept, so positions line up again.
        // First by letters, spaces aside ("can not" and "cannot" read the same); else by the last three words.
        let letters: String = self.t.self_locked.iter().map(|w| plain(w)).collect();
        let by_letters = (locked > 0)
            .then(|| {
                let mut so_far = String::new();
                for (p, w) in words.iter().enumerate() {
                    so_far.push_str(&plain(w));
                    if so_far.len() >= letters.len() {
                        return (so_far == letters).then_some(p + 1);
                    }
                    if !letters.starts_with(&so_far) {
                        return None;
                    }
                }
                None
            })
            .flatten();
        let k = locked.min(3);
        let ends_at = by_letters.or_else(|| {
            (k > 0).then(|| {
                let tail: Vec<String> = self.t.self_locked[locked - k..].iter().map(|w| plain(w)).collect();
                (locked.saturating_sub(3).max(k)..=(locked + 3).min(words.len()))
                    .filter(|&p| words[p - k..p].iter().zip(&tail).all(|(w, t)| plain(w) == *t))
                    .min_by_key(|p| p.abs_diff(locked))
            })
            .flatten()
        });
        let revised = self.t.self_locked.iter().zip(&words).filter(|(a, b)| plain(a) != plain(b)).count();
        let carries = locked <= words.len() && locked > 0 && revised <= (locked / 10).max(2);
        if let Some(p) = ends_at.filter(|&p| p != locked || !carries) {
            self.t.self_locked = words[..p].iter().map(|w| w.to_string()).collect();
        } else if !carries {
            self.t.self_locked.clear();
        }
        let held = self.t.self_locked.len();
        if seg.is_final {
            self.t.self_locked.clear();
            let rest = words[held..].join(" ");
            return self.on_speech_heard(Segment { text: rest, ..seg }, now);
        }
        if words.len() - held >= SELF_LOCK_AFTER {
            if let Some(cut) = self.safe_lock_cut(&words, held + SELF_LOCK_MIN, words.len() - SELF_LOCK_TAIL) {
                let chunk = words[held..cut].join(" ");
                self.t.self_locked.extend(words[held..cut].iter().map(|w| w.to_string()));
                self.effect(Effect::Settled { text: chunk.clone() });
                self.on_speech_heard(Segment { text: chunk, is_final: true, speech_final: false, continues_live: true }, now);
            }
        }
        let held = self.t.self_locked.len();
        self.on_speech_heard(Segment { text: words[held..].join(" "), ..seg }, now);
    }

    /// Where a long stretch may be locked: the last place at or before `hi` (and after `lo`) that isn't
    /// right after a word a citation goes on from, nor next to a number.
    fn safe_lock_cut(&self, words: &[&str], lo: usize, hi: usize) -> Option<usize> {
        const CARRY: [&str; 16] = ["verse", "verses", "chapter", "chapters", "and", "to", "through", "of", "in", "the", "book", "first", "second", "third", "says", "read"];
        let books = crate::reference::Books::get();
        let plain = |w: &str| w.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase();
        let number = |w: &str| w.chars().any(|c| c.is_ascii_digit()) || crate::reference::numbers::word_value(w).is_some();
        let mut cut = hi;
        while cut > lo {
            let last = plain(words[cut - 1]);
            let next = words.get(cut).map(|w| plain(w)).unwrap_or_default();
            if !CARRY.contains(&last.as_str()) && !number(&last) && !number(&next) && books.alias(&last).is_none() && books.alias(&next).is_none() {
                return Some(cut);
            }
            cut -= 1;
        }
        None
    }

    /// Words still being said that held no citation: looked for as a quote, a passage's wording, then by meaning.
    fn search_live_text(&mut self, text: &str, now: u64) {
        let words = text.split_whitespace().count();
        if now.saturating_sub(self.t.last_interim_verbatim) > 500 {
            self.t.last_interim_verbatim = now;
            if words >= LIVE_QUOTE_WORDS {
                self.process_verbatim(text, false, "", now);
            } else {
                // An engine that settles words a few at a time leaves a live piece of four or so: the quote runs back
                // through the pieces before it. Looked for only in the live piece, it waited for a pause, 10 s
                // away on average and 27 s at worst (four services, 21 Dec 2026).
                let words = &self.t.words;
                let newest = |n: usize| words.text(words.end().saturating_sub(n as u64).max(self.t.stretch_from)..words.end());
                let (window, latest) = (newest(LIVE_QUOTE_WORDS), newest(LIVE_QUOTE_LATEST));
                self.process_verbatim(&window, true, &latest, now);
            }
        }
        if words >= 6 && now.saturating_sub(self.t.last_fingerprint) > 1000 {
            self.t.last_fingerprint = now;
            self.process_fingerprint(text, now);
        }
        self.maybe_search_meaning(false, now);
    }

    /// The funnel.
    fn on_speech_heard(&mut self, seg: Segment, now: u64) {
        let text = fold_accents(&seg.text);
        if seg.is_final && !text.is_empty() {
            self.t.words_heard += text.split_whitespace().count() as u64;
        }
        self.note_named_person(&text, now);

        if !seg.is_final {
            let started = *self.t.utterance_start.get_or_insert(now);
            self.t.segment_started = started;
            self.t.interim = text.clone();
            self.t.words.interim(&text, now);
            self.stream_new_words(&text, false, false, now);
            self.next_verse_trigger(&text, false, now);
            let fresh = self.note_range_speech(&text, false, false);
            self.advance_range_on_last_words(now);
            self.advance_range_on_next_opening(&fresh, now);
            self.follow_deck(&text, false, false, now);
            let refs = self.process_references(&text, false, now);
            let found = self.citation_found(refs, now);
            self.check_citation_siblings(&text, false, false, now);
            if !found && self.verse_call_context(now).book.is_some() && !self.announces_different_book(&text, self.prev_words(), now) {
                self.interim_partial(&text, now);
            } else if !found {
                self.on_screen_partial(&text, false, now);
            }
            if !self.spoken_correction(&text, false, now) && found && !super::citations::ends_on_growable_number(&text, self.cfg.lang) {
                self.next_step_verse(&text, now);
            }
            // "…goes to twenty three" acts as the number is heard, once it can't grow further.
            if !found && !super::citations::ends_on_growable_number(&text, self.cfg.lang) {
                self.bare_number_continuation(&text, now);
            }
            // A digression's end can come in the middle of a long stretch (the offline engine sends a
            // final only at a pause), so the return is looked for as the words come in too.
            if !found {
                self.maybe_return_to_called(now);
            }
            if !found {
                self.search_live_text(&text, now);
            }
            return;
        }

        self.t.segment_started = self.t.utterance_start.take().unwrap_or(now);
        self.t.interim.clear();
        self.t.words.settle(&text, now, seg.continues_live);
        self.t.push_final(&text, now);
        self.lapse_reading_mode(now);
        let pace = self.t.pace_factor();
        self.reading.set_pace(pace);
        self.stream_new_words(&text, true, seg.continues_live, now);
        let sent_from_interim = std::mem::take(&mut self.t.interim_sent);
        if seg.speech_final && !seg.continues_live {
            self.back_to_text(now);
        }
        self.next_verse_trigger(&text, true, now);
        self.mark_verse_end(&text, now);
        self.note_topic_words(&text, now);

        let fresh = self.note_range_speech(&text, true, seg.continues_live);
        self.advance_range_on_last_words(now);
        self.advance_range_on_next_opening(&fresh, now);
        self.advance_range_by_content(now);
        self.follow_deck(&text, true, seg.continues_live, now);
        self.note_read_in(now);

        let prev_before = self.prev_words();
        let through = self.read_through_chapter(&text, prev_before.as_ref(), now);
        let mut found = through || {
            let refs = self.process_references_final(&text, &sent_from_interim, now);
            self.citation_found(refs, now)
        };
        self.check_citation_siblings(&text, true, false, now);
        if self.spoken_correction(&text, true, now) || (found && self.next_step_verse(&text, now)) {
            found = true;
        } else if !found && self.verse_call_context(now).book.is_some() {
            found = self.final_partial(&text, prev_before.as_ref(), now);
        } else if !found {
            found = self.on_screen_partial(&text, true, now);
        }
        if !found {
            found = self.bare_number_continuation(&text, now);
        }
        if !found {
            found = self.verse_end_jump(&text, now);
        }
        if !found {
            self.offer_named_passages(&text, now);
        }
        if let Some(last) = self.t.finals.back_mut() {
            last.has_ref = found;
        }
        if !found {
            self.maybe_return_to_called(now);
        }

        // The slower text searches: on every final while a range is being
        // read (verse transitions must feel immediate), else per sentence.
        let expensive = if self.range.current.is_some() && !self.range.soft {
            self.t.sentence.flush();
            Some(text.clone())
        } else if seg.speech_final {
            // Speech ended: the sentence goes now, whether or not its punctuation already closed it (a
            // final ending "…set you free." was flushed by append and dropped, and never searched).
            self.t.sentence.append(&text, now).or_else(|| self.t.sentence.flush())
        } else {
            self.t.sentence.append(&text, now).or_else(|| self.t.sentence.timed_out(now))
        };
        match &expensive {
            Some(chunk) => {
                let chunk = chunk.clone();
                self.process_verbatim(&chunk, false, "", now);
                if now.saturating_sub(self.t.last_fingerprint) > 1000 {
                    self.t.last_fingerprint = now;
                    self.process_fingerprint(&chunk, now);
                }
                self.maybe_search_meaning(true, now);
            }
            None if text.split_whitespace().count() >= 8 => self.process_verbatim(&text, false, "", now),
            None => {}
        }

        if seg.speech_final {
            self.t.stretch_from = self.t.words.end();
            // A quote spread over several segments: the last ~60 words, interim words a final
            // dropped included.
            let window = self.t.words.last(60);
            if !window.is_empty() && Some(&window) != expensive.as_ref() {
                let latest = self.t.words.text(self.t.words.brought());
                self.process_verbatim(&window, true, &latest, now);
                self.process_fingerprint(&window, now);
            }
        }
    }

    fn operator_cited(&mut self, verses: Vec<VerseId>, now: u64) {
        let Some(&first) = verses.first() else { return };
        self.stepped_to(first, now);
        if verses.len() > 1 {
            self.set_range(verses.clone(), now);
        } else {
            self.set_soft_range(first, now);   // the next verses held in case they're read on
        }
        let r = self.r(first);
        self.note_cited(r.book, Some(r.chapter), Some(r.verse), true, now);
        self.reading.update(r.book, Some(r.chapter as u32), now);
        self.screen.last_citation_at = now;
        self.decide(Candidate::new(verses, Method::Direct, 1.0, Target::Screen).pressed(), now);
    }

    /// Back: the screen shows `up` again; `taken_down` mustn't come straight back.
    fn restored(&mut self, up: Option<VerseId>, taken_down: Option<VerseId>, now: u64) {
        match up {
            Some(v) => {
                self.stepped_to(v, now);
                self.mark_shown(v, now);
                if !self.range.all.is_empty() && !self.jump_range_to(v, now) {
                    self.clear_range(now);
                }
            }
            None => {
                self.screen.up = None;
                self.clear_range(now);
            }
        }
        if let Some(d) = taken_down {
            self.screen.taken_down = Some(d);
            self.screen.recent_detections.insert(d, now);
            self.screen.corrected_away = up.map(|u| super::state::CorrectedAway { verse: d, replaced_by: u, at: now });
        }
    }

    /// The most recent person named in this segment (most recent wins outright).
    fn note_named_person(&mut self, text: &str, now: u64) {
        // Jesus and Christ name no chapter (they are in thousands), but they say whose words and deeds are being talked about.
        if text.split_whitespace().any(|w| matches!(w.trim_matches(|c: char| !c.is_alphabetic()).to_lowercase().as_str(), "jesus" | "christ")) {
            self.jesus_at = Some(now);
        }
        for w in text.split_whitespace().rev() {
            let w: String = w.chars().filter(|c| c.is_ascii_alphabetic()).collect::<String>().to_lowercase();
            if !w.is_empty() && self.k.is_name(&w) {
                self.person = Some((w, now));
                return;
            }
        }
    }

    /// A person named in the last 45 s appears in this verse's chapter.
    pub(crate) fn person_in_chapter(&self, v: VerseRef, now: u64) -> bool {
        self.person.as_ref().is_some_and(|(name, at)| {
            now.saturating_sub(*at) < NAMED_PERSON_WINDOW_MS && self.k.name_chapters(name).is_some_and(|c| c.binary_search(&(v.book, v.chapter)).is_ok())
        })
    }

    /// Whether this segment held a citation (`refs`). A verse number said after a chapter named
    /// earlier is looked for when nothing was cited, and also when the citation was only a chapter
    /// named just now ("Psalm twenty two… twenty seven"): its verse may be in the same breath.
    /// …and while a chapter named in this sentence still waits: the Mac engine runs a sentence on for a minute, so
    /// every update repeats its earlier citations, and "Matthew eleven say come to me twenty eight" waited for the
    /// next book named (Romans, 4 s later) to put 11:28 up (dev build, 24 Nov 2026).
    fn citation_found(&mut self, refs: bool, now: u64) -> bool {
        let try_numbers = !refs || self.chapter_named_now(now) || self.chapter_still_waiting(now);
        let numbers = try_numbers && self.pending_chapter_numbers(now);
        refs || numbers
    }

    /// The one way a verse leaves the engine, for the screen or Possible Matches (the server then
    /// routes a screen verse by Auto-send and Director mode).
    pub(crate) fn show(&mut self, verses: Vec<VerseId>, method: Method, score: f32, target: Target, corrected_from: Option<VerseId>) {
        let first = verses.first().copied();
        self.effect(Effect::Show { verses, method, score, target, corrected_from });
        // A live slide deck moves to the slide carrying it (deck.rs).
        if let (Target::Screen, Some(v)) = (target, first) {
            self.deck_on_verse(v);
        }
    }

    /// A cited range's next verse going up (decide's step 0, for `Candidate::reading_on`).
    pub(crate) fn put_up(&mut self, v: VerseId, method: Method, now: u64) {
        self.show(vec![v], method, 1.0, Target::Screen, None);
        // A text match of the same verse a moment later is then a repeat, not a new send,
        // and the next verse of the chapter is reading on (as after any send).
        self.screen.last_detected = Some((v, now, method));
        self.screen.recent_detections.insert(v, now);
        if self.cfg.auto_send {
            self.screen.last_sent = Some((v, now));
            self.screen.last_sent_book = Some((self.r(v).book, now));
        }
        self.mark_shown(v, now);
    }

    /// What going up changes: the verse up, the verses shown this book, a
    /// chapter no longer waiting for its verse.
    pub(crate) fn mark_shown(&mut self, v: VerseId, now: u64) {
        let r = self.r(v);
        if self.screen.up.is_none_or(|(u, _)| self.r(u).book != r.book) {
            self.screen.shown_this_book.clear();
        }
        self.screen.shown_this_book.insert(v);
        self.screen.up = Some((v, now));
        self.called_shown(v);
        if self.chapter_pending.as_ref().is_some_and(|p| p.book == r.book && p.chapter == r.chapter) {
            self.chapter_pending = None;
        }
    }
}

/// What was heard at one moment changes the screen once, to where it ended up: Hebrews 4:2 found in the words and 4:3 called
/// by its number, in the same words, flashed 4:2 (four services, 1 Jan 2027). The verses passed through are offered.
fn one_change_at_a_time(effects: &mut [Effect]) {
    let Some(last) = effects.iter().rev().find_map(|e| match e {
        Effect::Show { verses, target: Target::Screen, .. } => verses.first().copied(),
        _ => None,
    }) else { return };
    for e in effects.iter_mut() {
        if let Effect::Show { verses, target, .. } = e {
            if *target == Target::Screen && verses.first() != Some(&last) {
                *target = Target::Suggestions;
            }
        }
    }
}

/// Accents removed, case kept — detection sees "Joao" where the screen shows "João".
pub fn fold_accents(s: &str) -> String {
    if s.is_ascii() {
        return s.to_string();
    }
    use unicode_normalization::UnicodeNormalization;
    s.nfd().filter(|c| !('\u{0300}'..='\u{036f}').contains(c)).collect()
}
