//! An engine that corrects its live text: the verse being quoted is followed in the corrected words, not the
//! first guess. Ultra wrote "that the works of the world", then "that the works of God might be displayed"
//! (sermon, 22 Dec 2026), and John 9:3 never went up.

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::{Corpus, VerseId};
use kairo_detect::engine::{Config, Effect, Engine, Event, Method, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

/// One hearing: the words, whether they are settled, and whether the live text goes straight on.
type Heard = (&'static str, bool, bool);

/// The verses put on screen from following the words one by one, in order.
fn followed(script: &[Heard]) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config { offline: true, ..Config::default() });
    let label = |v: VerseId| {
        let r = K.verse_ref(v);
        format!("{} {}:{}", r.book.name(), r.chapter, r.verse)
    };
    let (mut t, mut out) = (10_000, Vec::new());
    for (text, is_final, continues_live) in script {
        t += 600;
        let heard = Segment { text: text.to_string(), is_final: *is_final, speech_final: *is_final && !continues_live, continues_live: *continues_live };
        for eff in e.handle(Event::Speech(heard), t).effects {
            if let Effect::Show { verses, method: Method::Stream, target: Target::Screen, .. } = eff {
                out.push(label(verses[0]));
            }
        }
    }
    out
}

#[test]
fn a_corrected_guess_is_followed_as_corrected() {
    let s = followed(&[
        ("but that the works of the world and", false, false),
        ("but that the works of God should be made", false, false),
        ("but that the works of God should be made manifest in him", true, false),
    ]);
    assert_eq!(s, ["John 9:3"], "the verse goes up once, from the corrected words");
}

#[test]
fn a_correction_after_part_of_the_text_has_settled_is_followed() {
    let s = followed(&[
        ("but that the works of the world and", false, false),
        ("but that the works", true, true),
        ("of God should be made", false, false),
        ("of God should be made manifest in him", true, false),
    ]);
    assert_eq!(s, ["John 9:3"]);
}

#[test]
fn a_quote_broken_off_and_begun_again_is_followed_from_its_new_start() {
    let s = followed(&[
        ("friends but that the works of", true, false),
        ("amen church hallelujah somebody say glory", true, false),
        ("I said that the works of God should be made manifest in him", true, false),
    ]);
    assert_eq!(s, ["John 9:3"]);
}
