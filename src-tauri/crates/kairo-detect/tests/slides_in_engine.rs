//! Slides are found by the engine itself: the playlists go in as an event, speech comes out as `SlideHeard`.

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::Corpus;
use kairo_detect::engine::{Config, Effect, Engine, Event, Segment};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;
use kairo_detect::slides::{DeckEntry, SlideEntry, SlideHeard};

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

const WELCOME: &str = "Welcome to Shiloh twenty twenty six and we are glad that you joined us this morning";
const OFFERING: &str = "Giving is an act of worship and every offering today supports the building project";

fn set(e: &mut Engine, on: bool) {
    let slides = vec![
        SlideEntry { key: "p|a|0".into(), auto: true, song: false, item: "a".into(), text: WELCOME.into() },
        SlideEntry { key: "p|b|0".into(), auto: false, song: false, item: "b".into(), text: OFFERING.into() },
    ];
    let decks = vec![DeckEntry { id: "a".into(), opening: WELCOME.into() }];
    e.handle(Event::SlidesSet { slides, decks, exclude: vec![] }, 0);
    e.handle(Event::SlideLookup(on), 0);
}

fn hear(e: &mut Engine, text: &str, is_final: bool, now: u64) -> Option<SlideHeard> {
    let seg = Segment { text: text.into(), is_final, speech_final: is_final, continues_live: false };
    e.handle(Event::Speech(seg), now).effects.into_iter().find_map(|f| if let Effect::SlideHeard(h) = f { Some(h) } else { None })
}

fn say_for(e: &mut Engine, text: &str, from: u64) -> Vec<SlideHeard> {
    (0..5).filter_map(|i| hear(e, text, i == 4, from + i * 700)).collect()
}

#[test]
fn a_slide_read_is_found_once_it_has_held_and_its_deck_is_brought_up_by_its_opening() {
    let mut e = Engine::new(K.clone(), Config::default());
    set(&mut e, true);
    let heard = say_for(&mut e, WELCOME, 10_000);
    let slides: Vec<_> = heard.iter().flat_map(|h| h.slides.iter()).collect();
    assert_eq!(slides.len(), 1, "{heard:?}");
    assert_eq!(slides[0].key, "p|a|0");
    assert!(slides[0].auto && !slides[0].ambiguous, "an armed slide that clearly won");
    assert_eq!(heard.iter().filter_map(|h| h.deck.as_ref()).count(), 1, "the deck opening is heard once");
    // Said on, it isn't found again at once; said again later it is: the page may not have been able to put it up the first time.
    assert!(say_for(&mut e, WELCOME, 13_500).iter().all(|h| h.slides.is_empty()));
    assert_eq!(say_for(&mut e, WELCOME, 40_000).iter().map(|h| h.slides.len()).sum::<usize>(), 1);
}

#[test]
fn another_slide_is_offered_but_not_armed() {
    let mut e = Engine::new(K.clone(), Config::default());
    set(&mut e, true);
    let heard = say_for(&mut e, OFFERING, 10_000);
    let slides: Vec<_> = heard.iter().flat_map(|h| h.slides.iter()).collect();
    assert_eq!(slides.len(), 1);
    assert_eq!(slides[0].key, "p|b|0");
    assert!(!slides[0].auto);
    // a slide that is only offered is not offered again for two minutes
    assert!(say_for(&mut e, OFFERING, 60_000).iter().all(|h| h.slides.is_empty()));
}

#[test]
fn a_slide_said_across_two_sentences_is_found() {
    let mut e = Engine::new(K.clone(), Config::default());
    set(&mut e, true);
    assert!(hear(&mut e, "remember that giving is an act", true, 10_000).is_none());
    let h = hear(&mut e, "of worship and every", false, 11_000).expect("found");
    assert_eq!(h.slides[0].key, "p|b|0");
    e.handle(Event::Reset, 20_000);
    assert!(hear(&mut e, "remember that giving is an act", true, 30_000).is_none());
    assert!(hear(&mut e, "of worship and every", false, 60_000).is_none(), "not half a minute apart");
}

#[test]
fn nothing_is_found_while_lookup_is_off() {
    let mut e = Engine::new(K.clone(), Config::default());
    set(&mut e, false);
    assert!(say_for(&mut e, WELCOME, 10_000).is_empty());
}

#[test]
fn a_new_service_keeps_the_slides_and_forgets_what_was_offered() {
    let mut e = Engine::new(K.clone(), Config::default());
    set(&mut e, true);
    assert_eq!(say_for(&mut e, OFFERING, 10_000).iter().map(|h| h.slides.len()).sum::<usize>(), 1);
    e.handle(Event::Reset, 30_000);
    assert_eq!(say_for(&mut e, OFFERING, 40_000).iter().map(|h| h.slides.len()).sum::<usize>(), 1, "offered again in the new service");
    let mut e = e.restarted(K.clone(), Config::default());
    assert_eq!(say_for(&mut e, WELCOME, 60_000).iter().map(|h| h.slides.len()).sum::<usize>(), 1, "an engine started again keeps the slides");
}
