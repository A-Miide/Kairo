//! The owner's Lab test on 21 Dec 2026 (Ultra on the Neural Engine), replayed from its log's own transcript:
//! each line of `lab_21dec/*.txt` is "<ms> <F|I> <text>", a final or an interim.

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

/// "Timothy one verse seven says that the spirit of … can never give you a spirit of fear": no "first" or "second"
/// heard, so both readings wait as offers; the words read next quote 2 Timothy 1:7, and it goes up.
#[test]
fn the_words_after_an_unsure_book_pick_the_reading() {
    let d = sends(include_str!("lab_21dec/timothy.txt"));
    assert_eq!(d.iter().filter(|x| *x == "2 Timothy 1:7").count(), 1, "{d:?}");
    assert!(!d.contains(&"1 Timothy 1:7".to_string()), "{d:?}");
}

/// Jeremiah 23:33–40 read in the KJV, one verse after another: each verse goes up as it is read, in order, never
/// skipping ahead ("thus shall ye say", the start of 23:35, moved the reading to 23:38, and 35–37 were then held as
/// behind it; Lab, 21 Dec 2026).
#[test]
fn a_passage_read_in_order_goes_up_in_order() {
    let d: Vec<String> = sends(include_str!("lab_21dec/jeremiah.txt")).into_iter().filter(|v| v.starts_with("Jeremiah 23:")).collect();
    let n: Vec<u32> = d.iter().map(|v| v.rsplit(':').next().unwrap().parse().unwrap()).collect();
    assert!(n.windows(2).all(|w| w[1] >= w[0]), "{d:?}");
    for v in 33..=39 {
        assert!(n.contains(&v), "23:{v} missing: {d:?}");
    }
}
