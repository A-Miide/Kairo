//! Numbers said one way and heard another, and a book named that was taken for a verse naming it.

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

/// The verses each piece of live text put on screen; a piece ending in "|" is finished speech.
fn on_screen(pieces: &[&str]) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config::default());
    let (mut now, mut up) = (1_000, Vec::new());
    for p in pieces {
        let fin = p.ends_with('|');
        now += 500;
        let seg = Segment { text: p.trim_end_matches('|').into(), is_final: fin, speech_final: fin, continues_live: false };
        for effect in e.handle(Event::Speech(seg), now).effects {
            if let Effect::Show { verses, target: Target::Screen, .. } = effect {
                let r = K.verse_ref(verses[0]);
                up.push(format!("{} {}:{}", r.book.name(), r.chapter, r.verse));
            }
        }
    }
    up.dedup();
    up
}

#[test]
fn a_hundred_said_as_a_chapter_and_a_number_it_cannot_have_as_a_verse() {
    assert_eq!(on_screen(&["we are reading from the book of Psalm, chapter one, twenty four. We'll read from verse|", "one to verse eight|"]), ["Psalms 124:1"]);
    assert_eq!(on_screen(&["the book of Psalm, chapter one, nineteen, verse eleven|"]), ["Psalms 119:11"]);
    assert_eq!(on_screen(&["Psalm chapter one, five|"]), ["Psalms 1:5"], "a verse the chapter has");
}

#[test]
fn a_chapter_the_book_does_not_have_is_not_cut_down_to_one_it_has() {
    assert_eq!(on_screen(&["Isaiah sixty eight and verse eleven|"]), Vec::<String>::new());
    assert_eq!(on_screen(&["Isaiah sixty eight, verse eleven|"]), Vec::<String>::new());
    assert_eq!(on_screen(&["Isaiah sixty and verse eleven|"]), ["Isaiah 60:11"]);
    assert_eq!(on_screen(&["Isaiah sixty eight|"]), ["Isaiah 60:8"], "a chapter and its verse");
}

#[test]
fn numbers_under_a_book_that_cannot_have_them_still_name_the_verse_read_next() {
    let read = ["Isaiah sixty eight and verse eleven.|", "God gave the word, and great was the|", "company of those that published it|"];
    assert_eq!(on_screen(&read), ["Psalms 68:11"]);
    let other = ["Isaiah sixty eight and verse eleven.|", "and the Lord shall guide thee continually|", "and satisfy thy soul in drought|"];
    assert!(!on_screen(&other).contains(&"Psalms 68:11".to_string()), "the number misheard, not the book");
}

#[test]
fn a_verse_number_put_right_in_the_same_breath_is_the_last_one_said() {
    assert_eq!(on_screen(&["Psalm one one eight and|", "verse eight twenty three|"]), ["Psalms 118:23"]);
    assert_eq!(on_screen(&["Psalm one one eight and verse eight twenty three|"]), ["Psalms 118:23"]);
    assert_eq!(on_screen(&["Psalm one one nine verse one twenty three|"]), ["Psalms 119:123"], "a verse the chapter has");
}

#[test]
fn a_book_named_is_not_a_quote_of_a_verse_that_names_it() {
    assert_eq!(on_screen(&["the teacher said|", "in the book of", "in the book of Psalm one", "in the book of Psalm one, oh three, verse one", "in the book of Psalm one, oh three, verse one|"]), ["Psalms 103:1"]);
    let read = on_screen(&["and David himself saith|", "in the book of Psalms", "in the book of Psalms the LORD said unto my Lord", "in the book of Psalms the LORD said unto my Lord sit thou on my right hand|"]);
    assert_eq!(read.first().map(String::as_str), Some("Luke 20:42"), "read out, it is still found");
}

#[test]
fn a_citation_cut_before_its_verse_number_stays_in_its_book() {
    let said = ["Ecclesiastes chapter eleven and verse seven|", "ecclesiastes eleven and verse|", "seven shall read|", "that together one to go|"];
    assert_eq!(on_screen(&said), ["Ecclesiastes 11:7"]);
    let read = ["Isaiah|", "sixty eight and verse eleven.|", "God gave the word, and great was the|", "company of those that published it|"];
    assert_eq!(on_screen(&read), ["Psalms 68:11"], "a book that hasn't got them");
}
