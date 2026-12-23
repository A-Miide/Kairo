//! A number the recogniser wasn't sure of is read as everything else says (second_reading.rs).

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::Corpus;
use kairo_detect::engine::{Config, Doubt, Effect, Engine, Event, SecondReading, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

fn doubt(word: usize, written: &str, sure: f32, other: &str, p: f32) -> Doubt {
    Doubt { word, written: written.into(), sure, others: vec![(other.into(), p)] }
}

/// What went up, a word or two at a time as a recogniser says it, the doubts said with each piece that holds their word.
fn on_screen(how: SecondReading, text: &str, doubts: &[Doubt]) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config { second_reading: how, ..Config::default() });
    let words: Vec<&str> = text.split_whitespace().collect();
    let mut up = Vec::new();
    for n in (2..=words.len()).step_by(2).chain([words.len()]) {
        let now = 1_000 + n as u64 * 400;
        e.handle(Event::Doubted(doubts.iter().filter(|d| d.word < n).cloned().collect()), now);
        let last = n == words.len();
        for effect in e.handle(Event::Speech(Segment { text: words[..n].join(" "), is_final: false, speech_final: false, continues_live: !last }), now).effects {
            if let Effect::Show { verses, target: Target::Screen, .. } = effect {
                let r = K.verse_ref(verses[0]);
                up.push(format!("{} {}:{}", r.book.name(), r.chapter, r.verse));
            }
        }
    }
    up
}

const CLOUD: &str = "Isaiah chapter sixteen and verse eight who are these that fly as a cloud and as the doves to their windows";

#[test]
fn the_words_that_follow_settle_a_coin_flip() {
    let d = [doubt(2, "sixteen", 0.51, "sixty", 0.49)];
    let up = on_screen(SecondReading::Doubted, CLOUD, &d);
    assert_eq!(up.last().map(String::as_str), Some("Isaiah 60:8"), "{up:?}");
}

#[test]
fn off_or_sure_a_number_is_taken_as_written() {
    let d = [doubt(2, "sixteen", 0.51, "sixty", 0.49)];
    let off = on_screen(SecondReading::Off, "Isaiah chapter sixteen and verse eight for the fields of Heshbon languish", &d);
    assert_eq!(off, ["Isaiah 16:8"]);
    let sure = on_screen(SecondReading::Doubted, "Isaiah chapter sixteen and verse eight for the fields of Heshbon languish", &[]);
    assert_eq!(sure, ["Isaiah 16:8"]);
}

#[test]
fn a_doubt_alone_neither_changes_nor_delays_a_citation() {
    let d = [doubt(4, "three", 0.83, "two", 0.17)];
    assert_eq!(on_screen(SecondReading::Doubted, "Hebrews four and verse three it says", &d), on_screen(SecondReading::Off, "Hebrews four and verse three it says", &[]));
}

#[test]
fn a_doubt_about_other_words_is_ignored() {
    // Said of a stretch that was shortened on the way: its third word was another.
    let d = [doubt(2, "seventeen", 0.5, "sixty", 0.5)];
    assert_eq!(on_screen(SecondReading::Doubted, "Isaiah chapter sixteen and verse eight for the fields", &d), ["Isaiah 16:8"]);
}

#[test]
fn a_verse_the_bible_lacks_is_read_as_its_sound_alike() {
    // James 1 has 27 verses; no doubt is reported.
    let up = on_screen(SecondReading::SoundAlikes, "James chapter one and verse thirty my brethren", &[]);
    assert_eq!(up, ["James 1:13"]);
}
