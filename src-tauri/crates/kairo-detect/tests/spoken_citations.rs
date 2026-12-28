//! Every book of the Bible cited the ways preachers say it, as the speech engine writes it: the verse named goes up, and no
//! other. The chapters and verses are picked by a fixed sequence, so a failure comes back the same; KAIRO_CITATIONS sets how
//! many in each book (6).

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::{Book, Corpus, VerseRef};
use kairo_detect::engine::{Config, Effect, Engine, Event, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

const ONES: [&str; 20] = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS: [&str; 10] = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

fn below_hundred(n: u16) -> String {
    let n = usize::from(n);
    if n < 20 { ONES[n].into() } else { format!("{} {}", TENS[n / 10], ONES[n % 10]).trim().into() }
}

/// "one hundred and nineteen"; `short`: "one nineteen", "one oh three".
fn said(n: u16, short: bool) -> String {
    match (n / 100, n % 100) {
        (0, r) => below_hundred(r),
        (h, 0) => format!("{} hundred", ONES[usize::from(h)]),
        (h, r) if short && r < 10 => format!("{} oh {}", ONES[usize::from(h)], below_hundred(r)),
        (h, r) if short => format!("{} {}", ONES[usize::from(h)], below_hundred(r)),
        (h, r) => format!("{} hundred and {}", ONES[usize::from(h)], below_hundred(r)),
    }
}

fn spoken_book(book: Book) -> String {
    let name = book.name().to_string();
    match name.split_once(' ') {
        Some(("1", rest)) => format!("First {rest}"),
        Some(("2", rest)) => format!("Second {rest}"),
        Some(("3", rest)) => format!("Third {rest}"),
        _ if name == "Psalms" => "Psalm".into(),
        _ => name,
    }
}

/// The verses put on screen, first of each send, for one stretch of speech given word by word and then finished.
fn on_screen(text: &str) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config::default());
    let words: Vec<&str> = text.split(' ').collect();
    let (mut now, mut up) = (1_000, Vec::new());
    let mut hear = |text: String, fin: bool| {
        now += 350;
        for effect in e.handle(Event::Speech(Segment { text, is_final: fin, speech_final: fin, continues_live: false }), now).effects {
            if let Effect::Show { verses, target: Target::Screen, .. } = effect {
                let r = K.verse_ref(verses[0]);
                up.push(format!("{} {}:{}", r.book.name(), r.chapter, r.verse));
            }
        }
    };
    for n in (2..words.len()).step_by(2) {
        hear(words[..n].join(" "), false);
    }
    hear(format!("{text}."), true);
    up.dedup();
    up
}

/// Chapters and verses the book has, spread over it.
fn places(book: Book, count: u32, seed: u32) -> Vec<(u16, u16)> {
    let has = |c: u16, v: u16| K.id(VerseRef::new(book, c, v)).is_some();
    let chapters = (1..=150).take_while(|&c| has(c, 1)).count() as u32;
    let mut x = seed.wrapping_mul(2_654_435_761).wrapping_add(book.name().bytes().fold(1, |h: u32, b| h.wrapping_mul(31).wrapping_add(u32::from(b))) | 1);
    let mut next = move |n: u32| { x ^= x << 13; x ^= x >> 17; x ^= x << 5; x % n };
    (0..count).map(|_| {
        let c = next(chapters) as u16 + 1;
        let verses = (1..=176).take_while(|&v| has(c, v)).count() as u32;
        (c, next(verses) as u16 + 1)
    }).collect()
}

/// Each place in each book said in one `style`; what went wrong, as "said → shown".
fn wrong(style: impl Fn(&str, u16, u16) -> String, seed: u32) -> Vec<String> {
    let count = std::env::var("KAIRO_CITATIONS").ok().and_then(|n| n.parse().ok()).unwrap_or(6);
    let mut out = Vec::new();
    for book in Book::all() {
        for (c, v) in places(book, count, seed) {
            let text = style(&spoken_book(book), c, v);
            let (want, up) = (format!("{} {c}:{v}", book.name()), on_screen(&text));
            if up.last() != Some(&want) {
                out.push(format!("{text} → {}, not {want}", if up.is_empty() { "nothing".into() } else { up.join(", ") }));
            }
        }
    }
    out
}

fn none_wrong(wrong: Vec<String>) {
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn book_chapter_and_verse() {
    none_wrong(wrong(|b, c, v| format!("let us turn to {b} chapter {} verse {}", said(c, false), said(v, false)), 1));
}

#[test]
fn the_book_of_with_and() {
    none_wrong(wrong(|b, c, v| format!("we are reading from the book of {b} chapter {} and verse {}", said(c, true), said(v, true)), 2));
}

#[test]
fn no_word_chapter() {
    none_wrong(wrong(|b, c, v| format!("the Bible says in {b} {} verse {}", said(c, true), said(v, false)), 3));
}

#[test]
fn chapter_first() {
    none_wrong(wrong(|b, c, v| format!("look at verse {} of {b} chapter {}", said(v, false), said(c, false)), 4));
}

#[test]
fn written_in_figures() {
    none_wrong(wrong(|b, c, v| format!("open your Bibles to {b} {c}:{v}"), 5));
    none_wrong(wrong(|b, c, v| format!("open your Bibles to {b} chapter {c} verse {v}"), 6));
}

#[test]
fn the_verse_a_breath_later() {
    none_wrong(wrong(|b, c, v| format!("open to {b} chapter {}, we will read from verse {}", said(c, false), said(v, false)), 7));
}

/// A verse worded like its own citation is not a sign that verse was meant.
#[test]
fn the_words_of_a_citation_are_no_evidence_for_another_verse() {
    for (said, want) in [
        ("open to Jonah chapter two, we will read from verse six", "Jonah 2:6"),            // "six waterpots", John 2:6
        ("let us turn to Song of Solomon chapter one verse eleven", "Song of Solomon 1:11"), // "the song of songs, which is Solomon's", 1:1
    ] {
        assert_eq!(on_screen(said).last().map(String::as_str), Some(want), "{said}");
    }
}
