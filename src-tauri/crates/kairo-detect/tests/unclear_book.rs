//! A verse called whose book could be several ("Timothy 3:16", no "first" or "second"): both are offered, whatever kinds
//! of match the app keeps out of Possible Matches, and the book said in full right after settles it.

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::Corpus;
use kairo_detect::engine::{Config, Effect, Engine, Event, Method, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

/// What went up and what was offered, with the app's own list of kinds kept out of Possible Matches. A line is final
/// speech, or an interim when it starts with "~".
fn heard(lines: &[(u64, &str)]) -> (Vec<String>, Vec<String>) {
    let hidden_offers = vec![Method::Direct, Method::ContextCitation, Method::Continuation, Method::DirectPartial, Method::Fingerprint, Method::Semantic, Method::Paraphrase, Method::NamedPassage];
    let mut e = Engine::new(K.clone(), Config { offline: true, hidden_offers, ..Config::default() });
    let (mut up, mut offered) = (Vec::new(), Vec::new());
    for (at, line) in lines {
        let text = line.trim_start_matches('~');
        let fin = text == *line;
        let seg = Segment { text: text.to_string(), is_final: fin, speech_final: fin, continues_live: !fin };
        for eff in e.handle(Event::Speech(seg), 10_000 + at * 1000).effects {
            if let Effect::Show { verses, target, .. } = eff {
                let r = K.verse_ref(verses[0]);
                let label = format!("{} {}:{}", r.book.name(), r.chapter, r.verse);
                match target {
                    Target::Screen => up.push(label),
                    Target::Suggestions => offered.push(label),
                    Target::Drop => {}
                }
            }
        }
    }
    (up, offered)
}

#[test]
fn both_books_are_offered_and_none_goes_up() {
    let (up, offered) = heard(&[(0, "turn with me to Timothy chapter three verse sixteen")]);
    assert!(up.is_empty(), "{up:?}");
    assert_eq!(offered, ["1 Timothy 3:16", "2 Timothy 3:16"]);
}

#[test]
fn a_verse_number_still_being_said_is_not_offered() {
    for (half, whole) in [("three verse six", "three verse sixteen"), ("3:1", "3:16"), ("three verse", "three verse sixteen")] {
        let (_, offered) = heard(&[
            (0, &format!("~turn with me to Timothy chapter {half}")),
            (1, &format!("~turn with me to Timothy chapter {whole}")),
            (2, &format!("turn with me to Timothy chapter {whole}")),
        ]);
        assert_eq!(offered, ["1 Timothy 3:16", "2 Timothy 3:16"], "{half}");
    }
}

#[test]
fn the_book_said_in_full_right_after_goes_up() {
    let (up, _) = heard(&[(0, "turn with me to Timothy chapter three verse sixteen"), (4, "second Timothy")]);
    assert_eq!(up, ["2 Timothy 3:16"]);
    let (up, _) = heard(&[(0, "turn with me to Kings chapter three verse nine"), (4, "that's first Kings")]);
    assert_eq!(up, ["1 Kings 3:9"]);
    // The name said again without its number settles nothing.
    let (up, _) = heard(&[(0, "turn with me to Timothy chapter three verse sixteen"), (4, "Paul wrote to Timothy")]);
    assert!(up.is_empty(), "{up:?}");
}

#[test]
fn guesses_stay_out_of_possible_matches() {
    for lines in [
        &[(0, "Psalm 23 verse 4"), (30, "verse 2")][..],
        &[(0, "you remember the prodigal son")][..],
        &[(0, "I am not reading Romans five verse eight today")][..],
    ] {
        assert!(heard(lines).1.is_empty(), "{lines:?}");
    }
}
