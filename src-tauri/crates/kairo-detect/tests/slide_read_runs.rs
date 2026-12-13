//! The slide finder's run rule (slides.rs ENTRY_RUN_WORDS): a sermon point said whole is found, and of slides sharing an
//! opening the one read furthest is.

use kairo_detect::slides::{SlideEntry, SlideFinder};

fn finder(texts: &[&str]) -> SlideFinder {
    let mut f = SlideFinder::default();
    f.set_slides(&texts.iter().enumerate().map(|(i, t)| SlideEntry { key: i.to_string(), auto: false, song: false, item: "deck".into(), text: (*t).into() }).collect::<Vec<_>>());
    f
}

/// Says `line` two words at a time, 400 ms apart, then keeps talking past it: the keys of the slides found.
fn hear(f: &mut SlideFinder, line: &str) -> Vec<String> {
    let mut found = Vec::new();
    let words: Vec<&str> = line.split_whitespace().chain("and that is the word for you this morning church".split_whitespace()).collect();
    for n in (2..=words.len()).step_by(2) {
        found.extend(f.ingest(&words[..n].join(" "), n as u64 * 400).into_iter().map(|o| o.key));
    }
    found
}

#[test]
fn a_short_point_said_whole_is_found() {
    let mut f = finder(&["Generational groundbreakers", "Their greatness is supernatural: the hand of God lifting them to unimaginable heights"]);
    assert_eq!(hear(&mut f, "so we are generational groundbreakers in this house"), vec!["0"]);
}

#[test]
fn a_hyphenated_point_is_found_from_its_words_said_apart() {
    let mut f = finder(&["Generational groundbreakers", "Prophetic characteristics of the end-time church"]);
    assert_eq!(hear(&mut f, "let us look at the prophetic characteristics of the end time church"), vec!["1"]);
}

#[test]
fn of_verses_sharing_an_opening_the_one_read_furthest_is_found() {
    let mut f = finder(&[
        "Breathe on me, breath of God, Fill me with life anew, That I may love what Thou dost love",
        "Breathe on me, breath of God, Until my heart is pure, Until with Thee I will one will",
        "Breathe on me, breath of God, So shall I never die, But live with Thee the perfect life",
    ]);
    assert_eq!(hear(&mut f, "breathe on me breath of God until my heart is pure until with thee"), vec!["1"]);
}
