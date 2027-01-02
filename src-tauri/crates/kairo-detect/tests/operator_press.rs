//! The operator's own press is never held back: a verse they step to or look up goes up, whatever the
//! rules that judge speech would say of it (24 Dec 2026: Next, then Back, put the verse in Possible Matches).

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::{Book, Corpus, VerseId, VerseRef};
use kairo_detect::engine::{Config, Effect, Engine, Event, Output, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

/// Where each verse shown landed.
fn landed(o: &Output) -> Vec<(VerseId, Target)> {
    o.effects.iter().filter_map(|e| match e {
        Effect::Show { verses, target, .. } => Some((verses[0], *target)),
        _ => None,
    }).collect()
}

fn verse(n: u16) -> VerseId {
    let esther = Book::from_name("Esther").unwrap();
    K.id(VerseRef { book: esther, chapter: 8, verse: n }).unwrap()
}

#[test]
fn back_puts_each_earlier_verse_up_again() {
    // Slowly, and faster than the repeat window.
    for gap in [30_000, 700] {
        let mut e = Engine::new(K.clone(), Config::default());
        let mut t = 10_000;
        for n in [9, 10, 11, 10, 9, 10, 9, 8] {
            t += gap;
            let o = e.handle(Event::OperatorStep(verse(n)), t);
            assert_eq!(landed(&o), [(verse(n), Target::Screen)], "8:{n}, {gap} ms apart");
        }
    }
}

#[test]
fn a_verse_looked_up_goes_up_though_it_was_passed() {
    let mut e = Engine::new(K.clone(), Config::default());
    for (n, t) in [(9, 10_000), (11, 20_000), (9, 30_000)] {
        let o = e.handle(Event::OperatorCited(vec![verse(n)]), t);
        assert_eq!(landed(&o), [(verse(n), Target::Screen)], "8:{n}");
    }
}

#[test]
fn old_words_cannot_drag_the_screen_back_but_a_new_call_can() {
    let said = |is_final| Event::Speech(Segment { text: "Esther chapter 8 verse 9".into(), is_final, speech_final: is_final, continues_live: false });
    let up = |o: &Output| landed(o).contains(&(verse(9), Target::Screen));
    // Heard before the operator went on, finished by the recogniser after.
    let mut e = Engine::new(K.clone(), Config::default());
    e.handle(said(false), 10_000);
    e.handle(Event::OperatorStep(verse(9)), 11_000);
    e.handle(Event::OperatorStep(verse(10)), 12_000);
    assert!(!up(&e.handle(said(true), 13_000)));
    // Called in full since: it goes up, earlier in the chapter or not.
    let mut e = Engine::new(K.clone(), Config::default());
    e.handle(Event::OperatorStep(verse(9)), 10_000);
    e.handle(Event::OperatorStep(verse(10)), 20_000);
    assert!(up(&e.handle(said(true), 100_000)));
}
