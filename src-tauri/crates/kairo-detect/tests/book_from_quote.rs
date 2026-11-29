//! Numbers said without their book go up in the sermon's book; a quote at the same numbers in another
//! book names the right one (engine/correction.rs). From the dev build's test clip, 24 Nov 2026.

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
                    Effect::Show { verses, target: Target::Suggestions, .. } => out.push(format!("offered {}", label(verses[0]))),
                    _ => {}
                }
            }
        }
    }
    out
}

#[test]
fn genesis_misheard_then_quoted_replaces_the_sermon_book() {
    let got = run(&[
        (0, "in a book of Acts of Apostles one verse eight he say when the Spirit of Christ enters in you what you shall receive is power"),
        (1500, "genes each one from verse twenty six to twenty eight say let us make man in our own image after our likeness"),
    ]);
    let screen: Vec<&String> = got.iter().filter(|g| !g.starts_with("offered")).collect();
    assert_eq!(screen.last().map(|s| s.as_str()), Some("Genesis 1:26"), "{got:?}");
}

#[test]
fn a_book_never_heard_is_named_by_the_quote() {
    let got = run(&[
        (0, "in a book of Acts of Apostles one verse eight he say when the Spirit of Christ enters in you what you shall receive is power"),
        (1500, "one verse seven says that God has not given us the spirit of fear but of power and of love and of a sound mind"),
    ]);
    let screen: Vec<&String> = got.iter().filter(|g| !g.starts_with("offered")).collect();
    assert_eq!(screen.last().map(|s| s.as_str()), Some("2 Timothy 1:7"), "{got:?}");
}

#[test]
fn a_book_taken_from_the_sermon_and_then_read_stays() {
    // Acts 1:7 read after its numbers: the sermon's book was right.
    let got = run(&[
        (0, "in a book of Acts of Apostles one verse eight he say when the Spirit of Christ enters in you what you shall receive is power"),
        (1500, "one verse seven it is not for you to know the times or the seasons which the Father hath put in his own power"),
    ]);
    assert!(!got.iter().any(|g| !g.starts_with("offered") && !g.starts_with("Acts")), "{got:?}");
}
