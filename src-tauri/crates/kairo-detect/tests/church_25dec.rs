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

/// What each piece of live text puts on screen; a piece ending in "|" is finished speech.
fn on_screen(pieces: &[&str]) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config::default());
    let (mut now, mut up) = (10_000, Vec::new());
    for p in pieces {
        now += 500;
        let fin = p.ends_with('|');
        for effect in e.handle(Event::Speech(Segment { text: p.trim_end_matches('|').into(), is_final: fin, speech_final: fin, continues_live: false }), now).effects {
            if let Effect::Show { verses, target: Target::Screen, .. } = effect {
                up.push(if verses.len() > 1 { format!("{}-{}", label(verses[0]), K.verse_ref(verses[verses.len() - 1]).verse) } else { label(verses[0]) });
            }
        }
    }
    up
}

#[test]
fn a_chapter_put_right_in_the_same_breath_is_the_second_one() {
    let up = on_screen(&["mankind in John chapter two", "mankind in John chapter two, three and", "mankind in John chapter two, three and verse eight", "mankind in John chapter two, three and verse eight He said"]);
    assert_eq!(up, ["John 3:8"]);
}

#[test]
fn numbers_that_are_verses_stay_verses() {
    assert_eq!(on_screen(&["in John chapter three, sixteen and verse eighteen please"]), ["John 3:16-18"]);
    assert_eq!(on_screen(&["in Matthew chapter five, six and verse seven please"]), ["Matthew 5:6-7"]);
}

#[test]
fn all_the_way_to_a_verse_ends_a_range() {
    let whole = "We shall read Luke chapter two verse one all the way to verse eleven";
    assert_eq!(on_screen(&["We shall read Luke chapter two verse one all", whole, &format!("{whole} responsively|")]), ["Luke 2:1"]);
    let cut = on_screen(&["of Luke chapter two verse one", "of Luke chapter two verse one all the|", "way to", "way to verse eleven", "way to verse eleven and we shall be reading|"]);
    assert!(cut.iter().all(|v| v.starts_with("Luke 2:1") && v != "Luke 2:11"), "{cut:?}");
}

#[test]
fn a_passage_called_again_and_misheard_keeps_the_one_up() {
    let first = "in Isaiah chapter fifty three from verse one to four I want us to look at that together";
    for again in ["Isaiah chapter three four verse one to four one to go", "Isaiah chapter three from verse one to four one to go"] {
        let mut said = vec![first.to_string(), format!("{first} {again}"), format!("{first} {again}|")];
        said.extend((0..20).map(|_| "you must have it in your heart praise God|".to_string()));
        said.push("the next place continue verse two said for".into());
        said.push("the next place continue verse two said for he shall".into());
        let up = on_screen(&said.iter().map(String::as_str).collect::<Vec<_>>());
        assert_eq!(up, ["Isaiah 53:1-4", "Isaiah 53:2"], "{again}");
    }
}

#[test]
fn the_fuller_chapter_and_a_new_passage_still_go_up() {
    let up = on_screen(&["Isaiah chapter three from verse one to four please", "Isaiah chapter three from verse one to four please Isaiah chapter fifty three from verse one to four please"]);
    assert_eq!(up, ["Isaiah 3:1-4", "Isaiah 53:1-4"]);
    let up = on_screen(&["Romans chapter eight verse one to four please|", "now Romans chapter nine verse six to eight please|"]);
    assert_eq!(up, ["Romans 8:1-4", "Romans 9:6-8"]);
}
