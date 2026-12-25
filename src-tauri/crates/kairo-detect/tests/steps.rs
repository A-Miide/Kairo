//! A number that begins what is said next isn't part of the verse just called, and the steps called from the verse
//! up: "the next three verses", "the next chapter", "go back to verse 2".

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

/// The first verse of each screen change. Each line is final speech, or an interim when it starts with "~", heard at
/// the second given.
fn sends(lines: &[(u64, &str)]) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config { offline: true, ..Config::default() });
    let mut out = Vec::new();
    for (at, line) in lines {
        let text = line.trim_start_matches('~');
        let fin = text == *line;
        let seg = Segment { text: text.to_string(), is_final: fin, speech_final: fin, continues_live: !fin };
        for eff in e.handle(Event::Speech(seg), 10_000 + at * 1000).effects {
            if let Effect::Show { verses, target: Target::Screen, .. } = eff {
                let r = K.verse_ref(verses[0]);
                out.push(format!("{} {}:{}", r.book.name(), r.chapter, r.verse));
            }
        }
    }
    out
}

#[test]
fn a_number_that_begins_what_is_said_next_is_not_the_verses_second_digit() {
    for (cited, next, verse) in [
        ("Luke chapter nine verse three", "One thing I want you to see", "Luke 9:3"),
        ("Luke chapter nine verse three", "One of the things Jesus says", "Luke 9:3"),
        ("Romans chapter one verse two", "Two things I want you to see", "Romans 1:2"),
        ("Romans chapter one verse two", "Three things I want you to see", "Romans 1:2"),
        ("Romans chapter one verse twenty", "Two things I want you to see", "Romans 1:20"),
    ] {
        assert_eq!(sends(&[(0, &format!("{cited}. {next}"))]), [verse], "in one breath: {cited}. {next}");
        for gap in [1, 4, 7] {
            assert_eq!(sends(&[(0, cited), (gap, next)]), [verse], "{gap} s apart: {cited} | {next}");
        }
    }
    assert_eq!(sends(&[(0, "Luke chapter nine verse three"), (2, "~One"), (3, "One"), (4, "thing I want you to see")]), ["Luke 9:3"]);
    assert!(sends(&[(0, "Luke chapter nine"), (3, "One thing I want you to see")]).is_empty(), "a chapter named, no verse yet");
}

#[test]
fn a_verse_said_in_digits_or_across_a_pause_is_still_whole() {
    assert_eq!(sends(&[(0, "John chapter three verse one six")]), ["John 3:16"]);
    assert_eq!(sends(&[(0, "John chapter three verse one six says God so loved the world")]), ["John 3:16"]);
    // (Its words put it up, then the reference: the same verse both times.)
    let both = sends(&[(0, "Romans chapter eight verse two eight all things work together for good")]);
    assert!(!both.is_empty() && both.iter().all(|v| v == "Romans 8:28"), "{both:?}");
    assert_eq!(sends(&[(0, "Romans chapter eight verse two one says")]), ["Romans 8:21"]);
    assert_eq!(sends(&[(0, "Psalm 119 verse one"), (1, "zero five")]).last().unwrap(), "Psalms 119:105");
    assert_eq!(sends(&[(0, "Luke chapter nine verse twenty"), (2, "one")]).last().unwrap(), "Luke 9:21");
}

#[test]
fn the_next_three_verses_are_read_one_at_a_time() {
    for call in ["next three verses", "let us read the next three verses", "give me the next 3 verses"] {
        assert_eq!(sends(&[(0, "Psalm 23 verse 1"), (30, call)]), ["Psalms 23:1", "Psalms 23:2"], "{call}");
    }
    let read = [
        (0, "Psalm 23 verse 1"),
        (30, "~let us read the next three verses"),
        (36, "let us read the next three verses together"),
        (42, "he maketh me to lie down in green pastures he leadeth me beside the still waters"),
        (56, "he restoreth my soul he leadeth me in the paths of righteousness for his name's sake"),
    ];
    assert_eq!(sends(&read), ["Psalms 23:1", "Psalms 23:2", "Psalms 23:3", "Psalms 23:4"]);
    assert_eq!(sends(&[(0, "Psalm 23 verse 1"), (30, "in the next three verses David tells us about the shepherd")]), ["Psalms 23:1"]);
}

#[test]
fn the_next_chapter_goes_to_its_first_verse() {
    let after = |said: &[(u64, &str)]| sends(&[&[(0, "Psalm 23 verse 1")], said].concat())[1..].to_vec();
    assert_eq!(after(&[(30, "next chapter")]), ["Psalms 24:1"]);
    assert_eq!(after(&[(30, "let's go to the next chapter"), (34, "verse five")]), ["Psalms 24:1", "Psalms 24:5"]);
    assert_eq!(after(&[(30, "let's go back to the previous chapter")]), ["Psalms 22:1"]);
    // A verse said with it is that verse, and the chapter's first doesn't go up on the way.
    let growing = [(30, "~let's go to the next chapter"), (31, "~let's go to the next chapter verse five"), (32, "let's go to the next chapter verse five")];
    assert_eq!(after(&growing), ["Psalms 24:5"]);
    for talk in ["let us move to the next chapter of your life", "it is time to go to the next chapter", "God will take you to the next chapter", "and they went to the next chapter"] {
        assert!(after(&[(30, talk)]).is_empty(), "{talk}");
    }
}

#[test]
fn going_back_to_a_verse_puts_it_up() {
    assert_eq!(sends(&[(0, "Psalm 23 verse 4"), (30, "let's go back to verse 2")]), ["Psalms 23:4", "Psalms 23:2"]);
    assert_eq!(sends(&[(0, "Mark chapter four verse 20"), (200, "if you go back to verse eleven Jesus says to the disciples")]), ["Mark 4:20", "Mark 4:11"]);
    // Told, or a number on its own, is only offered.
    assert_eq!(sends(&[(0, "Psalm 23 verse 4"), (30, "and then he went back to verse 2")]), ["Psalms 23:4"]);
    assert_eq!(sends(&[(0, "Psalm 23 verse 4"), (30, "verse 2")]), ["Psalms 23:4"]);
}
