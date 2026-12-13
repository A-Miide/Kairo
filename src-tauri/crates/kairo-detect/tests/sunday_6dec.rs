//! Wrong verses on screen at the church, Sunday 6 Dec 2026, with the words as the engine wrote them.

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::{Corpus, VerseId};
use kairo_detect::engine::{Config, Effect, Engine, Event, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

const MS_PER_WORD: u64 = 380;

fn label(v: VerseId) -> String {
    let r = K.verse_ref(v);
    format!("{} {}:{}", r.book.name(), r.chapter, r.verse)
}

/// Every screen send in order. A line starting "~ " is an interim, any other a final.
fn sends(script: &str) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config::default());
    let (mut t, mut out) = (10_000, Vec::new());
    for line in script.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let (text, fin) = line.strip_prefix("~ ").map_or((line, true), |i| (i, false));
        t += MS_PER_WORD * text.split_whitespace().count().max(1) as u64;
        for eff in e.handle(Event::Speech(Segment { text: text.to_string(), is_final: fin, speech_final: fin, continues_live: false }), t).effects {
            if let Effect::Show { verses, target: Target::Screen, .. } = eff {
                out.push(label(verses[0]));
            }
        }
    }
    out
}

#[test]
fn a_chapter_started_again_is_the_one_said_the_second_time() {
    let s = sends(
        "Gospel speaking in
         ~ Psalm one of um
         ~ Psalm one of um one one
         Psalm one of um
         ~ one one oh five from verse
         one one oh five from verse
         thirteen and fif to
         fifteen it said as they",
    );
    assert!(!s.iter().any(|v| v == "Psalms 1:1"), "{s:?}");
    assert_eq!(s.first().map(String::as_str), Some("Psalms 105:13"), "{s:?}");
}

#[test]
fn a_verse_compared_with_the_one_before_is_not_called() {
    let reading = "Second Peter one verse nineteen\nwe have also a more sure word of prophecy";
    let up = sends(reading);
    assert_eq!(up.last().map(String::as_str), Some("2 Peter 1:19"), "{up:?}");
    let compared = sends(&format!("{reading}\nthis is similar\n~ to the previous verse"));
    assert_eq!(compared, up);
    let called = sends(&format!("{reading}\nlet us go back to the previous verse"));
    assert_eq!(called.last().map(String::as_str), Some("2 Peter 1:18"), "{called:?}");
}

#[test]
fn one_word_of_the_verse_before_does_not_take_the_reading_back() {
    let s = sends(
        "James five verse fifteen
         and the prayer of faith shall save the sick and the Lord shall raise him up
         and if he has committed any sin shall forgiven him
         and shall be raised by this
         anointed anyone who has any form of
         in any part of his body by
         this anointing today
         that yoke that sickness is removed",
    );
    assert_eq!(s.last().map(String::as_str), Some("James 5:15"), "{s:?}");
}
