//! The owner's test of the dev build on 24 Nov 2026 ("identity in Christ" clip, Mac speech engine),
//! replayed from its log's own transcript: each line of `dev_build_24nov/*.txt` is "<ms> <F|I> <text>",
//! a final or an interim. The clean transcript is `eval/live_runs/2026-09-26-identity-in-christ-*.txt`.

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

fn label(v: VerseId) -> String {
    let r = K.verse_ref(v);
    format!("{} {}:{}", r.book.name(), r.chapter, r.verse)
}

/// Every screen send in order, and every verse left waiting as called ("called John 3:31").
fn decisions(script: &str) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config::default());
    let mut out = Vec::new();
    for line in script.lines().filter(|l| !l.is_empty()) {
        let mut parts = line.splitn(3, ' ');
        let (Some(ms), Some(kind), text) = (parts.next(), parts.next(), parts.next().unwrap_or("")) else { continue };
        let fin = kind == "F";
        let t = 10_000 + ms.parse::<u64>().unwrap();
        for eff in e.handle(Event::Speech(Segment { text: text.to_string(), is_final: fin, speech_final: fin, continues_live: false }), t).effects {
            match eff {
                Effect::Show { verses, target: Target::Screen, .. } => out.push(label(verses[0])),
                Effect::Called { verse } => out.push(format!("called {}", label(verse))),
                _ => {}
            }
        }
    }
    out
}

const CLIP: &str = include_str!("dev_build_24nov/identity-in-christ.txt");

/// Every verse the preacher cited reaches the screen.
#[test]
fn every_verse_cited_goes_up() {
    let d = decisions(CLIP);
    for v in ["Psalms 82:6", "Acts 1:8", "Genesis 1:26", "2 Timothy 1:7", "1 John 4:4", "1 John 5:19", "John 3:31", "Matthew 11:28", "Romans 10:13", "Proverbs 18:10"] {
        assert!(d.contains(&v.to_string()), "{v} missing: {d:?}");
    }
}

/// "Genes[is] one from verse twenty six" and "[Second Timothy, unheard] one verse seven" first went up
/// in Acts, the book just read; the quote that followed names the right book, and it replaces them.
#[test]
fn a_book_taken_from_the_sermon_is_replaced_by_the_book_quoted() {
    let d = decisions(CLIP);
    let pos = |v: &str| d.iter().position(|x| x == v);
    assert!(pos("Genesis 1:26") > pos("Acts 1:26"), "{d:?}");
    assert!(pos("2 Timothy 1:7") > pos("Acts 1:7"), "{d:?}");
}

/// John 3:31 was cited after the preacher spoke about 1 John 5:19: a new point, not a list, so it goes
/// up instead of waiting. "John five verse nineteen" heard again as John 5:19 is not a second citation.
#[test]
fn a_verse_cited_after_talking_about_another_is_not_held_or_duplicated() {
    let d = decisions(CLIP);
    for wrong in ["called John 3:31", "called John 5:19", "John 5:19"] {
        assert!(!d.contains(&wrong.to_string()), "{wrong}: {d:?}");
    }
}

const RUN2: &str = include_str!("dev_build_24nov/identity-in-christ-run2.txt");

/// The second run: a sentence ending "…like a tree planted by the rivers… you will never" (said of
/// Jeremiah 17:8, up) arrived after "Psalm one twent[y five]" was heard, and put Psalm 1:3 up for a second.
#[test]
fn words_said_before_a_chapter_do_not_pick_its_verse() {
    let d = decisions(RUN2);
    assert!(d.contains(&"Psalms 125:1".to_string()), "{d:?}");
    assert!(!d.contains(&"Psalms 1:3".to_string()), "{d:?}");
}

/// "Philippians [two, misheard] verse ten … in my name Jesus … every knee": the book and verse heard, the chapter
/// lost. The words that follow pick Philippians 2:10, not verse 10 of the chapter read before (Genesis 1).
#[test]
fn a_book_and_verse_without_a_chapter_are_completed_by_the_words() {
    let d = decisions(RUN2);
    assert!(d.contains(&"Philippians 2:10".to_string()), "{d:?}");
    assert!(!d.iter().any(|x| x.starts_with("Genesis 1:10")), "{d:?}");
}

/// "[First John, heard as Virgin] four verse four … who is in you is greater than the devils in the world": the
/// words said since the numbers, gathered across the recogniser's splits, name 1 John.
#[test]
fn bare_numbers_are_named_by_all_the_words_after_them() {
    let d = decisions(RUN2);
    assert!(d.contains(&"1 John 4:4".to_string()), "{d:?}");
}

const RUN3: &str = include_str!("dev_build_24nov/identity-in-christ-run3.txt");

/// The third run: the Mac engine ran one sentence on for forty seconds. "Instead the vibe two verse ten … every
/// knee" is found in the live words and goes up before Jeremiah 17, not after the sentence ends.
#[test]
fn bare_numbers_are_read_in_the_live_words() {
    let d = decisions(RUN3);
    let pos = |v: &str| d.iter().position(|x| x == v);
    assert!(pos("Philippians 2:10").is_some(), "{d:?}");
    assert!(pos("Philippians 2:10") < pos("Jeremiah 17:7"), "{d:?}");
}
