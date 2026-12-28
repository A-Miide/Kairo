//! The screen flipped between verses at the church, Sunday 27 Dec 2026: a verse just replaced came back
//! on words said before it was replaced. What was said before a change can't undo it (settled.rs).

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::{Book, Corpus, VerseId, VerseRef};
use kairo_detect::engine::{Answer, Config, Effect, Engine, Event, MeaningHit, MeaningThresholds, Output, Request, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

fn verse(book: &str, chapter: u16, n: u16) -> VerseId {
    K.id(VerseRef::new(Book::from_name(book).unwrap(), chapter, n)).unwrap()
}

/// A service being heard: what goes up, in order.
struct Service {
    engine: Engine,
    now: u64,
    up: Vec<String>,
    searches: Vec<u32>,
    checks: Vec<(u32, Vec<VerseId>)>,
}

impl Service {
    fn new() -> Service {
        let config = Config { meaning: true, meaning_thresholds: MeaningThresholds::BGE_SMALL, ..Config::default() };
        Service { engine: Engine::new(K.clone(), config), now: 10_000, up: vec![], searches: vec![], checks: vec![] }
    }

    fn event(&mut self, event: Event, after_ms: u64) {
        self.now += after_ms;
        let Output { effects, requests, .. } = self.engine.handle(event, self.now);
        for effect in effects {
            if let Effect::Show { verses, target: Target::Screen, .. } = effect {
                let r = K.verse_ref(verses[0]);
                self.up.push(format!("{} {}:{}", r.book.name(), r.chapter, r.verse));
            }
        }
        for request in requests {
            match request {
                Request::Paraphrase { id, .. } => self.searches.push(id),
                Request::Compare { id, verses, .. } => self.checks.push((id, verses)),
                _ => {}
            }
        }
    }

    /// Live words, half a second after the last. Ending in "|" they are finished speech; in "+", settled while more
    /// of the same speech is coming (the offline engine).
    fn hears(&mut self, text: &str) {
        let ends = text.ends_with('|');
        let settles = text.ends_with('+');
        self.event(Event::Speech(Segment { text: text.trim_end_matches(['|', '+']).into(), is_final: ends || settles, speech_final: ends, continues_live: settles }), if settles { 0 } else { 500 });
    }

    /// `text` read out, two more words at a time, then finished.
    fn hears_read(&mut self, text: &str) {
        let words: Vec<&str> = text.split_whitespace().collect();
        for n in (2..words.len()).step_by(2) {
            self.hears(&words[..n].join(" "));
        }
        self.hears(&format!("{text}|"));
    }

    /// The newest meaning search is sure of `v`.
    fn meant(&mut self, v: VerseId) {
        let id = *self.searches.last().expect("a meaning search");
        self.event(Event::Answer(Answer::Paraphrase { id, candidates: vec![MeaningHit { verse: v, cos: 0.76, window: 0, rerank: Some(0.999), rerank_modern: Some(0.998) }] }), 100);
    }

    fn showing(&self) -> &str {
        self.up.last().map_or("", String::as_str)
    }
}

#[test]
fn a_number_called_before_the_operator_moved_on_does_not_undo_it() {
    let mut s = Service::new();
    s.event(Event::OperatorCited(vec![verse("Psalms", 124, 2)]), 0);
    s.hears("verse three");
    s.hears("verse three. Then they had");
    assert_eq!(s.showing(), "Psalms 124:3");
    s.event(Event::OperatorCited(vec![verse("Psalms", 124, 4)]), 80);
    s.hears("verse three. Then they had swallowed");
    s.hears("verse three. Then they had swallowed us up quick|");
    s.hears("when their wrath was kindled");
    s.hears("when their wrath was kindled against us|");
    assert_eq!(s.showing(), "Psalms 124:4", "{:?}", s.up);
    // Called after it, it goes back at once.
    s.hears("verse three");
    assert_eq!(s.showing(), "Psalms 124:3", "{:?}", s.up);
}

#[test]
fn a_verse_the_operator_stepped_off_does_not_come_back_on_the_rest_of_its_words() {
    let mut s = Service::new();
    s.event(Event::OperatorCited(vec![verse("Isaiah", 48, 21)]), 0);
    s.hears("And they thirsted not when he led them through the deserts|");
    s.hears("he caused the");
    s.event(Event::OperatorStep(verse("Isaiah", 48, 20)), 400);
    s.hears("he caused the waters to flow out");
    assert_eq!(s.showing(), "Isaiah 48:20", "{:?}", s.up);
    // The verse stepped to read, the next one follows as in any reading.
    s.hears("he caused the waters to flow out|");
    s.hears_read("Go ye forth of Babylon flee ye from the Chaldeans with a voice of singing declare ye tell this utter it even to the end of the earth say ye The LORD hath redeemed his servant Jacob");
    s.hears_read("And they thirsted not when he led them through the deserts");
    assert_eq!(s.showing(), "Isaiah 48:21", "{:?}", s.up);
}

#[test]
fn a_meaning_answer_to_older_words_does_not_go_back_a_verse() {
    let mut s = Service::new();
    for piece in [
        "in Zephaniah", "in Zephaniah chapter three", "in Zephaniah chapter+", "three and verse seventeen", "three and verse seventeen, it",
        "three and verse seventeen, it+", "said the Lord thy", "said the Lord thy+", "God in the midst of thee", "God in the midst+",
        "of thee he will save. He", "of thee he will save.+", "He will rejoice over thee.", "he will rejoice+", "over thee. With joy. He will",
        "over thee. With joy he+", "will rest in his love.", "will rest in his love.|", "He said, behold,", "He said, behold, at that time",
        "He said, behold, at+", "that time I will", "that time I will undo all",
    ] {
        s.hears(piece);
    }
    assert_eq!(s.showing(), "Zephaniah 3:19", "{:?}", s.up);
    s.meant(verse("Zephaniah", 3, 17));
    assert_eq!(s.showing(), "Zephaniah 3:19", "{:?}", s.up);
}

#[test]
fn one_word_of_the_verse_before_does_not_bring_it_back() {
    let mut s = Service::new();
    s.hears("Psalm ninety two verse one to two|");
    s.hears_read("It is a good thing to give thanks unto the LORD and to sing praises unto thy name O most High");
    assert_eq!(s.showing(), "Psalms 92:2", "{:?}", s.up);
    s.hears("to sing of this");
    s.hears("and this is a glad thing to do|");
    s.meant(verse("Psalms", 92, 1));
    assert_eq!(s.showing(), "Psalms 92:2", "{:?}", s.up);
}

#[test]
fn the_name_of_the_book_cited_is_not_a_word_of_the_verse() {
    let mut s = Service::new();
    for piece in [
        "and that is where the reading ends today|", "In Isaiah chapter forty eight and", "In Isaiah chapter+", "forty eight and verse twenty one",
    ] {
        s.hears(piece);
    }
    let (id, verses) = s.checks.last().cloned().expect("a check of the citation");
    // Isaiah 38:21 opens "For Isaiah had said".
    let sibling = verse("Isaiah", 38, 21);
    let scores = verses.iter().enumerate().map(|(i, v)| if i == 0 { (Some(0.52), Some(0.0003)) } else if *v == sibling { (Some(0.62), Some(0.82)) } else { (Some(0.5), Some(0.0002)) }).collect();
    s.event(Event::Answer(Answer::Compare { id, scores }), 100);
    assert_eq!(s.showing(), "Isaiah 48:21", "{:?}", s.up);
}
