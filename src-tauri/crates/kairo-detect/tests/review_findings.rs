//! Findings from the November 2026 code review, each reproduced through the engine as a preacher
//! would say it before it was fixed.

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::Corpus;
use kairo_detect::engine::{Config, Effect, Engine, Event, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;
use kairo_detect::reference::{Active, Books, Citation, Lang, Parser, Shape, Verses};

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

static SHAPE: LazyLock<Shape> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Shape::new(&Corpus::load(&dir).unwrap())
});

/// Every show, as (target, "Book c:v, Book c:v"), for lines said `gap` ms per word apart.
fn shows_at(lines: &[&str], start: u64, gap: i64) -> Vec<(Target, String)> {
    let mut e = Engine::new(K.clone(), Config::default());
    let mut t = start as i64;
    let mut out = Vec::new();
    for text in lines {
        t += gap * text.split_whitespace().count() as i64;
        let o = e.handle(Event::Speech(Segment { text: text.to_string(), is_final: true, speech_final: true, continues_live: false }), t.max(0) as u64);
        for eff in o.effects {
            if let Effect::Show { verses, target, .. } = eff {
                let s = verses.iter().map(|v| {
                    let r = K.verse_ref(*v);
                    format!("{} {}:{}", r.book.name(), r.chapter, r.verse)
                }).collect::<Vec<_>>().join(", ");
                out.push((target, s));
            }
        }
    }
    out
}

fn shows(lines: &[&str]) -> Vec<(Target, String)> {
    shows_at(lines, 10_000, 380)
}

fn screens(lines: &[&str]) -> Vec<String> {
    shows(lines).into_iter().filter(|(t, _)| *t == Target::Screen).map(|(_, s)| s).collect()
}

fn fmt(c: &Citation) -> String {
    let v = match &c.verses {
        Verses::Chapter => String::new(),
        Verses::One(v) => v.to_string(),
        Verses::Span(a, z) => format!("{a}-{z}"),
        Verses::Spans(s) => format!("{s:?}"),
    };
    format!("{} {}:{v}", c.book, c.chapter)
}

fn refs(text: &str, lang: Lang) -> Vec<String> {
    Parser { books: Books::get(), shape: &SHAPE, lang }.parse_all(text, Active::default()).iter().map(fmt).collect()
}

#[test]
fn a_correction_that_restates_the_chapter_keeps_the_verse_settled_on() {
    for said in ["Romans eight verse twenty eight, sorry, eight verse twenty nine", "Romans 8:28, sorry, 8 verse 29"] {
        let s = screens(&[said]);
        assert_eq!(s.last().map(String::as_str), Some("Romans 8:29"), "«{said}»: {s:?}");
        assert!(!s.iter().any(|x| x.contains("Romans 8:8")), "«{said}»: {s:?}");
    }
}

#[test]
fn a_range_across_chapters_goes_up_from_its_first_verse_to_its_last() {
    for said in ["Romans 8:28 to 9:5", "Romans chapter eight verse twenty eight to chapter nine verse five"] {
        let s = screens(&[said]);
        let first = s.first().unwrap_or_else(|| panic!("«{said}»: nothing up"));
        assert!(first.starts_with("Romans 8:28, Romans 8:29"), "«{said}»: {s:?}");
        assert!(first.ends_with("Romans 9:1, Romans 9:2, Romans 9:3, Romans 9:4, Romans 9:5"), "«{said}»: {s:?}");
    }
}

#[test]
fn a_verse_the_chapter_does_not_have_is_not_sent_as_a_guess() {
    // Romans 8 has 39 verses: "verse fifty" names none of them. A verse picked by the words around
    // it may be offered, never put on screen on its own.
    for said in ["Romans chapter eight verse fifty", "God works for the good of those who love him, called to his purpose. Romans chapter eight verse fifty"] {
        let all = shows(&[said]);
        let s: Vec<_> = all.iter().filter(|(t, _)| *t == Target::Screen).collect();
        assert!(s.is_empty(), "«{said}»: {all:?}");
    }
}

#[test]
fn german_genesis_32_1_is_the_kjv_31_55() {
    // German Bibles (Luther, Elberfelder) number Genesis 32 as the Hebrew does: their 32:1 is the
    // KJV's 31:55, their 32:2 the KJV's 32:1.
    assert_eq!(refs("1. Mose 32, Vers 1", Lang::De), ["Genesis 31:55"]);
    assert_eq!(refs("1. Mose 32, Vers 2", Lang::De), ["Genesis 32:1"]);
    assert_eq!(refs("1. Mose 32, Vers 26", Lang::De), ["Genesis 32:25"]);
}

#[test]
fn next_verse_rolls_over_into_the_next_chapter() {
    let s = screens(&["Romans 8:39", "next verse"]);
    assert_eq!(s, ["Romans 8:39", "Romans 9:1"]);
    let s = screens(&["Malachi 4:6", "next verse"]);
    assert_eq!(s, ["Malachi 4:6", "Matthew 1:1"]);
    // The Bible's last verse has nothing after it.
    let s = screens(&["Revelation 22:21", "next verse"]);
    assert_eq!(s, ["Revelation 22:21"]);
}

#[test]
fn huge_spoken_numbers_do_not_panic() {
    let _ = shows(&[
        "Romans chapter 99999999999999 verse 99999999999999",
        "Romans 8:28",
        "and on through chapter 99999 verse 99999",
        "verse 4294967297",
        "Romans 65537:65537",
    ]);
}

#[test]
fn speech_stamped_earlier_than_before_does_not_panic() {
    // Speech stamped earlier than what came before it (a clock reset): pace is still a factor of 1 to 2.
    let _ = shows_at(&["John 3:16", "for God so loved the world", "that he gave his only begotten son", "whosoever believeth in him", "should not perish"], 10_000_000, -400_000);
}
