//! What goes into the engine and what comes out.

use kairo_bible::VerseId;

use super::second_reading::Doubt;
use super::types::{Method, Target};

/// One recognised stretch of speech.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Segment {
    pub text: String,
    /// Settled (true) or still growing (an interim).
    pub is_final: bool,
    /// The engine heard the end of an utterance (endpointing).
    pub speech_final: bool,
    /// The live text continues straight on from this final (an engine that
    /// locks words a few at a time while the sentence runs on).
    pub continues_live: bool,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub enum Event {
    /// Words of the next stretch of speech the recogniser wasn't sure of (second_reading.rs), sent just before it.
    Doubted(Vec<Doubt>),
    /// Speech from the primary recogniser.
    Speech(Segment),
    /// A final from an extra, time-offset recogniser stream (citation voting).
    SecondarySpeech { text: String, stream: u8 },
    /// The operator put a verse up (Live Queue send).
    OperatorSent(VerseId),
    /// The operator typed a citation (search): its verses go up as a spoken
    /// one's would, several as a range.
    OperatorCited(Vec<VerseId>),
    /// The operator's Next or Back, to this verse.
    OperatorStep(VerseId),
    /// The operator stepped the screen back: what's up again, and what came down.
    Restored { up: Option<VerseId>, taken_down: Option<VerseId> },
    /// Singing heard in the room (a sound classifier), or no longer.
    Singing(bool),
    /// The screen was cleared or stepped back.
    ScreenCleared,
    RangeNext,
    RangeJump(VerseId),
    RangeClear,
    /// A slide deck went live, on this slide: the engine follows the speaker through it (deck.rs).
    DeckSet { deck: String, slides: Vec<String>, current: usize },
    /// The operator put this slide of the deck up.
    DeckAt(usize),
    /// The deck is no longer live.
    DeckClear,
    /// A timer the engine asked for has fired.
    Timer(TimerId),
    /// A model request has been answered.
    Answer(Answer),
    /// The recogniser heard the end of an utterance.
    UtteranceEnd,
    /// The recogniser reconnected mid-service: forget the half-heard
    /// utterance, keep the sermon's context.
    Reconnected,
    /// The church's songs, for finding which one is being sung (songs.rs). The page sends them when listening starts and
    /// whenever its songs change; they replace the last set.
    SongsSet(Vec<crate::songs::SongEntry>),
    /// The songs planned for the service: the open playlist's, replacing the last plan (planned.rs).
    SongsPlanned(Vec<crate::songs::SongEntry>),
    /// The slides and decks to find from speech (slides.rs), and the deck that is live (its own slides are followed, not found).
    /// The page sends them when listening starts and whenever its playlists or the live deck change; they replace the last set.
    SlidesSet { slides: Vec<crate::slides::SlideEntry>, decks: Vec<crate::slides::DeckEntry>, exclude: Vec<String> },
    /// Slide lookup on or off: the page's auto-follow switch.
    SlideLookup(bool),
    /// The worship pack, read from disk by the server (not part of a recorded run: it is a file, not something that happened).
    #[serde(skip)]
    SongPack(crate::songs::PackHandle),
    /// A new service: forget everything about the last one.
    Reset,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum TimerId {
    /// A chapter said twice: the hold for the words read after it is over.
    RestatedChapter(u32),
    /// "Psalm 119 verse one" and nothing after it: the number hasn't grown.
    VerseOneSaid(u32),
    /// The sentence buffer has gone quiet.
    SentenceBuffer,
    /// A meaning search's words were followed by a pause (meaning.rs).
    ParaphrasePause(u32),
    /// A meaning search's answer is due: nothing to do but take it (the app and the replays take
    /// the answers owed before any timer).
    MeaningAnswer(u32),
}

/// What the server shows or tells the UI.
#[derive(Clone, Debug, PartialEq)]
pub enum Effect {
    Show {
        verses: Vec<VerseId>,
        method: Method,
        score: f32,
        target: Target,
        /// The verse this replaces as a correction, if it is one.
        corrected_from: Option<VerseId>,
    },
    /// A range was set (all its verses) or moved (the current one).
    RangeSet { verses: Vec<VerseId>, current: VerseId },
    RangeMoved { current: VerseId, remaining: usize },
    RangeCleared,
    ReadingMode { active: bool, chapter: Option<VerseId> },
    TopicLibrary { size: usize, words: Vec<String> },
    /// The passage of the verse up is being read in this translation (read_in.rs).
    ReadIn { verse: VerseId, translation: String },
    /// Ask to be woken with `Event::Timer(id)` at `at_ms`.
    WakeAt { id: TimerId, at_ms: u64 },
    /// A verse called together with the one up ("Jonah 2:8, and also 2 Corinthians 2:14"), waiting for
    /// its reading (called.rs): shown as called, not sent.
    Called { verse: VerseId },
    /// The speaker reached this slide of the live deck (deck.rs).
    DeckMoved { deck: String, index: usize },
    /// A staged deck's opening was heard, or slides were found (slides.rs).
    SlideHeard(crate::slides::SlideHeard),
    /// What a final said about songs (songs.rs): a song matched, and the songs newly worth offering.
    SongHeard(crate::songs::SongHeard),
    /// The planned songs that what is being sung could be, best first; none when it is none of them.
    PlannedHeard(Vec<crate::songs::SongOffer>),
    /// The opening of a long stretch still being said, settled for detection (core.rs on_speech):
    /// the transcript shows it locked too, not waiting for the speech engine's pause.
    Settled { text: String },
}

/// Model-backed work the runtime does off the detection thread.
#[derive(Clone, Debug, PartialEq)]
pub enum Request {
    /// Meaning search over several windows of recent speech. Only the verses at
    /// `rerank_from` cosine or above go to the cross-encoder: no decision takes one below it.
    Paraphrase { id: u32, windows: Vec<String>, limit: usize, rerank_from: f32 },
    /// Meaning search restricted to these verses.
    Scoped { id: u32, text: String, verses: Vec<VerseId>, limit: usize },
    /// Meaning and cross-encoder scores of a few verses against speech.
    Compare { id: u32, texts: Vec<String>, verses: Vec<VerseId> },
    /// How near in meaning what was just said is to each line of the live deck.
    Slides { id: u32, said: String, lines: Vec<String> },
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub enum Answer {
    Paraphrase { id: u32, candidates: Vec<MeaningHit> },
    Scoped { id: u32, hits: Vec<(VerseId, f32)> },
    Compare { id: u32, scores: Vec<(Option<f32>, Option<f32>)> },
    /// None for a line not worked out yet: a deck's lines are read a few at a time.
    Slides { id: u32, near: Vec<Option<f32>> },
}

/// A verse found by meaning, with the evidence the paraphrase decision weighs.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct MeaningHit {
    pub verse: VerseId,
    /// Best cosine over the windows.
    pub cos: f32,
    /// Which window found it.
    pub window: usize,
    /// Cross-encoder against the KJV and against a modern wording.
    pub rerank: Option<f32>,
    pub rerank_modern: Option<f32>,
}

/// Everything one event produced.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Output {
    pub effects: Vec<Effect>,
    pub requests: Vec<Request>,
    /// Why each decision went where it did (when `Config::explain` is on).
    pub notes: Vec<String>,
    /// The evidence behind each verse found in the words (when `Config::judge` isn't the rules).
    pub judged: Vec<super::judge::Judged>,
}
