//! A wrong verse on screen at the church, Friday 25 Dec 2026, with the citation as the engine wrote it.

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::{Corpus, VerseId};
use kairo_detect::engine::{Answer, Config, Effect, Engine, Event, Request, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

fn label(v: VerseId) -> String {
    let r = K.verse_ref(v);
    format!("{} {}:{}", r.book.name(), r.chapter, r.verse)
}

/// The screen sends of `lines` (all interims) when the models score `likely` over the cited verse: (embedding, cross-encoder).
fn sends(lines: &[&str], likely: &str, scores: (f32, f32)) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config { meaning: true, ..Config::default() });
    let (mut t, mut out) = (10_000, Vec::new());
    for line in lines {
        t += 500;
        let mut events = vec![Event::Speech(Segment { text: line.to_string(), is_final: false, speech_final: false, continues_live: false })];
        while let Some(event) = events.pop() {
            let done = e.handle(event, t);
            for r in done.requests {
                if let Request::Compare { id, verses, .. } = r {
                    let score = |(i, v): (usize, &VerseId)| if i == 0 { (Some(0.6), Some(0.01)) } else if label(*v) == likely { (Some(scores.0), Some(scores.1)) } else { (Some(0.55), Some(0.01)) };
                    events.push(Event::Answer(Answer::Compare { id, scores: verses.iter().enumerate().map(score).collect() }));
                }
            }
            for eff in done.effects {
                if let Effect::Show { verses, target: Target::Screen, .. } = eff {
                    out.push(label(verses[0]));
                }
            }
        }
    }
    out
}

const BEFORE: &str = "except a man be born again he cannot see the kingdom of God";

#[test]
fn another_chapter_is_not_taken_on_meaning_alone() {
    let s = sends(&[BEFORE, &format!("{BEFORE} in John one and verse twelve."), &format!("{BEFORE} in John one and verse twelve. He said, but as many as")], "John 21:12", (0.721, 0.552));
    assert_eq!(s.last().map(String::as_str), Some("John 1:12"), "{s:?}");
    assert!(!s.iter().any(|v| v == "John 21:12"), "{s:?}");
}

#[test]
fn a_misheard_verse_number_still_is() {
    let s = sends(&[BEFORE, &format!("{BEFORE} in John one and verse twelve."), &format!("{BEFORE} in John one and verse twelve. He said, but as many as")], "John 1:2", (0.721, 0.552));
    assert_eq!(s.last().map(String::as_str), Some("John 1:2"), "{s:?}");
}

#[test]
fn another_chapter_whose_words_were_said_still_is() {
    const PEACE: &str = "what are we getting from His coming to restore peace to man";
    let s = sends(&[PEACE, &format!("{PEACE} Luke chapter twelve verse fourteen"), &format!("{PEACE} Luke chapter twelve verse fourteen glory be to God glory to God in the")], "Luke 2:14", (0.735, 0.765));
    assert_eq!(s.last().map(String::as_str), Some("Luke 2:14"), "{s:?}");
}
