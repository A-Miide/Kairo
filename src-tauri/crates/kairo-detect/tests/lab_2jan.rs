//! The owner's Lab test on 2 Jan 2027, replayed from its log's own transcript:
//! each line of `lab_2jan/*.txt` is "<ms> <F|I> <text>", a final or an interim.

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::{Corpus, VerseId};
use kairo_detect::engine::{Config, Effect, Engine, Event, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    // As the Lab had it with the KJV set: the BSB held beside it.
    let corpus = Corpus::load(&dir).unwrap();
    let bsb = corpus.load_flat("BSB", &dir.join("translations/BSB.json")).unwrap();
    Arc::new(Knowledge::build(corpus, Wordings { own: None, also: vec![bsb] }))
});

fn label(v: VerseId) -> String {
    let r = K.verse_ref(v);
    format!("{} {}:{}", r.book.name(), r.chapter, r.verse)
}

/// Every screen send in order.
fn sends(script: &str) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config::default());
    let mut out = Vec::new();
    for line in script.lines().filter(|l| !l.is_empty()) {
        let mut parts = line.splitn(3, ' ');
        let (Some(ms), Some(kind), text) = (parts.next(), parts.next(), parts.next().unwrap_or("")) else { continue };
        let fin = kind == "F";
        let t = 10_000 + ms.parse::<u64>().unwrap();
        let res = e.handle(Event::Speech(Segment { text: text.to_string(), is_final: fin, speech_final: fin, continues_live: false }), t);
        for eff in res.effects {
            if let Effect::Show { verses, target: Target::Screen, .. } = eff {
                out.push(label(verses[0]));
            }
        }
    }
    out
}

/// Matthew 6:26 on, read from the KJV with no reference. Luke 12:27 says 6:28 and 6:29 in one verse, so its words were all
/// there once 6:28 had been read, and 6:29 was only offered.
#[test]
fn the_next_verse_of_a_reading_wins_over_its_look_alike() {
    let d = sends(include_str!("lab_2jan/matthew.txt"));
    let d: Vec<String> = d.into_iter().filter(|v| v.starts_with("Matthew 6:")).collect();
    assert_eq!(d, ["Matthew 6:26", "Matthew 6:27", "Matthew 6:28", "Matthew 6:29", "Matthew 6:30"]);
}

/// "First Corinthians seven" named with no verse, then five other references; two minutes on, words about Matthew 11:11
/// ("there are not reason except in John the Baptist…") picked 1 Corinthians 7:5.
#[test]
fn a_waiting_chapter_takes_no_verse_from_words_about_a_later_one() {
    let d = sends(include_str!("lab_2jan/corinthians.txt"));
    assert!(d.contains(&"Matthew 11:11".to_string()), "{d:?}");
    assert!(!d.iter().any(|v| v.starts_with("1 Corinthians 7:")), "{d:?}");
}
