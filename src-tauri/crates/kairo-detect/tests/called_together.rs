//! Two verses called in one breath: the first goes up, the others wait as called until they are read
//! (engine/called.rs). From the owner's service of 22 Nov 2026.

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::Corpus;
use kairo_detect::engine::{Config, Effect, Engine, Event, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

/// Finals after a pause of `gap` ms, each grown word by word at 400 ms a word: every verse sent to the
/// screen ("John 3:16") and every verse called ("called John 3:16"), in order.
fn run(finals: &[(u64, &str)]) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config::default());
    let label = |v| { let r = K.verse_ref(v); format!("{} {}:{}", r.book.name(), r.chapter, r.verse) };
    let mut out = Vec::new();
    let mut now = 1_000_000u64;
    for (gap, text) in finals {
        now += gap;
        let words: Vec<&str> = text.split_whitespace().collect();
        for n in 1..=words.len() {
            now += 400;
            let last = n == words.len();
            let seg = Segment { text: words[..n].join(" "), is_final: last, speech_final: last, continues_live: false };
            for eff in e.handle(Event::Speech(seg), now).effects {
                match eff {
                    Effect::Show { verses, target: Target::Screen, .. } => out.push(label(verses[0])),
                    Effect::Called { verse } => out.push(format!("called {}", label(verse))),
                    _ => {}
                }
            }
        }
    }
    out
}

const JONAH: &str = "they that observe lying vanities forsake their own mercy. When you observe lying vanity you forsake your own mercy";
const CORINTHIANS: &str = "now thanks be unto God which always causeth us to triumph in Christ";

#[test]
fn two_called_in_one_sentence_the_second_waits_for_its_reading() {
    let got = run(&[
        (0, "Jonah chapter two verse eight and also Second Corinthians two verse fourteen"),
        (1500, "I want to talk briefly on what are titled the glory of the church. The glory of the church."),
        (3000, JONAH),
        (4000, CORINTHIANS),
    ]);
    assert_eq!(got, ["Jonah 2:8", "called 2 Corinthians 2:14", "2 Corinthians 2:14"]);
}

#[test]
fn a_pause_between_the_two_citations_is_still_called_together() {
    let got = run(&[(0, "Jonah chapter two verse eight"), (1200, "and also Second Corinthians two verse fourteen"), (3000, JONAH), (4000, CORINTHIANS)]);
    assert_eq!(got, ["Jonah 2:8", "called 2 Corinthians 2:14", "2 Corinthians 2:14"]);
}

#[test]
fn a_verse_cited_after_the_first_was_read_goes_up_as_ever() {
    let got = run(&[(0, "Jonah chapter two verse eight"), (500, JONAH), (1000, "turn with me to Second Corinthians two verse fourteen")]);
    assert_eq!(got, ["Jonah 2:8", "2 Corinthians 2:14"]);
}

#[test]
fn a_correction_or_the_same_chapter_is_not_called_together() {
    assert_eq!(run(&[(0, "John three sixteen sorry Romans five eight")]).last().map(String::as_str), Some("Romans 5:8"));
    assert_eq!(run(&[(0, "John three sixteen and verse seventeen")]), ["John 3:16", "John 3:17"]);
}

// The preacher talking about one verse, then citing the next, is moving on, not listing: John 3:31 waited
// for good behind 1 John 5:19, and "John five verse nineteen" re-heard as John 5:19 waited beside it
// (dev build, 24 Nov 2026).
#[test]
fn a_verse_talked_about_then_another_cited_goes_up() {
    let got = run(&[
        (0, "But hear this say first John five verse nineteen have said the world where you are is under power controlled by the evil one but John three verse thirty one say he that is above is above what"),
    ]);
    assert_eq!(got, ["1 John 5:19", "John 3:31"]);
}

// "and sorry" in a list is a stumble, not a correction; a real one still replaces (live, 18 Dec 2026).
#[test]
fn a_stumble_between_listed_references_is_not_a_correction() {
    let got = run(&[(0, "second Corinthians chapter nine and verse fifteen and sorry um Luke chapter two and verse ten")]);
    assert_eq!(got, ["2 Corinthians 9:15", "called Luke 2:10"]);
}

// A verse whose book was settled by the words after it, or corrected, was still cited where its numbers were said: the
// preacher's talk since then isn't a list, and the next verse cited goes up.
#[test]
fn a_verse_whose_book_was_settled_late_does_not_hold_the_next() {
    let got = run(&[
        (0, "He said in chapter eight verse twenty eight all things work together for good."),
        (800, "Isaiah forty verse thirty one says they that wait"),
    ]);
    assert_eq!(got, ["Romans 8:28", "Isaiah 40:31"]);
}

#[test]
fn a_corrected_verse_does_not_hold_the_next() {
    let got = run(&[(0, "John four verse eight says he that loveth not knoweth not God."), (800, "But Isaiah forty verse thirty one says they that wait")]);
    assert_eq!(got, ["John 4:8", "1 John 4:8", "Isaiah 40:31"]);
}

// Settled late but with no talk in between, the second is still one of a list.
#[test]
fn a_list_still_waits_after_a_verse_whose_book_was_held_back() {
    let got = run(&[(0, "Jonah chapter two verse eight and Second Corinthians two verse fourteen and Luke chapter two verse ten")]);
    assert_eq!(got, ["Jonah 2:8", "called 2 Corinthians 2:14", "called Luke 2:10"]);
}

// A chapter waiting for its verse takes a later sentence's bare number, but never one said after another book's name.
#[test]
fn a_waiting_chapter_does_not_take_another_books_verse() {
    let got = run(&[(0, "Turn to Ephesians six. We will come to it. Isaiah for the verse ten says something else. Stay with me")]);
    assert!(!got.iter().any(|v| v.contains("Ephesians 6:10")), "{got:?}");
    let got = run(&[(0, "Turn to Psalm twenty two. We will read twenty seven and twenty eight. Praise the Lord")]);
    assert!(got.contains(&"Psalms 22:27".to_string()), "{got:?}");
}
