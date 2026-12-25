//! Citations heard right and followed wrong: a range whose first number was started over, a number stopped halfway in
//! the live text, and a verse called "the last I'll read".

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

/// What each piece of live text put on screen; a piece ending in "|" is finished speech.
fn on_screen(pieces: &[&str]) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config::default());
    let (mut now, mut up) = (1_000, Vec::new());
    for p in pieces {
        let fin = p.ends_with('|');
        now += if p.starts_with('~') { 11 * 60_000 } else if fin { 6_000 } else { 560 };   // "~": said eleven minutes later
        let seg = Segment { text: p.trim_matches(['|', '~', ' ']).into(), is_final: fin, speech_final: fin, continues_live: false };
        for effect in e.handle(Event::Speech(seg), now).effects {
            let name = |v| {
                let r = K.verse_ref(v);
                format!("{} {}:{}", r.book.name(), r.chapter, r.verse)
            };
            if let Effect::RangeMoved { current, .. } = effect {
                up.push(name(current));
            } else if let Effect::Show { verses, target: Target::Screen, .. } = effect {
                up.push(if verses.len() > 1 { format!("{}-{}", name(verses[0]), K.verse_ref(verses[verses.len() - 1]).verse) } else { name(verses[0]) });
            }
        }
    }
    up
}

#[test]
fn a_range_started_over_opens_at_the_number_by_to() {
    assert_eq!(on_screen(&["Matthew chapter nine from verse two twenty seven to twenty nine|"]), ["Matthew 9:27-29"]);
    assert_eq!(on_screen(&["Acts chapter four and verse thirteen twenty nine to thirty three|"]), ["Acts 4:29-33"]);
}

#[test]
fn ranges_and_lists_said_plainly_are_as_before() {
    assert_eq!(on_screen(&["Matthew chapter nine verse twenty seven to twenty nine|"]), ["Matthew 9:27-29"]);
    assert_eq!(on_screen(&["Matthew chapter nine verses three to seven|"]), ["Matthew 9:3-7"]);
}

#[test]
fn a_number_stopped_halfway_is_not_acted_on() {
    let up = on_screen(&["in Psalm one one n", "in Psalm one one nine and verse one oh", "in Psalm one one nine and verse one oh five said"]);
    assert_eq!(up, ["Psalms 119:105"]);
    let up = on_screen(&["Matthew chapter nineteen twenty se", "Matthew chapter nineteen twenty seven said Peter"]);
    assert_eq!(up, ["Matthew 19:27"]);
}

#[test]
fn a_word_that_only_begins_like_a_number_holds_nothing_back() {
    // "s" may be "said" as well as "seven", and "for" is not "forty": the next piece of speech sends it.
    assert_eq!(on_screen(&["John chapter three verse sixteen", "John chapter three verse sixteen s"]), ["John 3:16"]);
    assert_eq!(on_screen(&["John chapter three verse sixteen for God so"]), ["John 3:16"]);
}

#[test]
fn a_citation_said_whole_stands_when_another_verse_begins() {
    let up = on_screen(&["turn to Genesis chapter twenty four and verse ten|", "he told Abraham Genesis 12 verse one and I will make of thee now verse|", "one now the Lord had said to Abraham|"]);
    assert_eq!(up, ["Genesis 24:10", "Genesis 12:1"]);
}

#[test]
fn the_last_verse_to_be_read_is_not_the_chapters_last() {
    let start = "Second Corinthians chapter nine verse six|";
    assert_eq!(on_screen(&[start, "and this is the last verse I'll read you for now|"]), ["2 Corinthians 9:6"]);
    assert_eq!(on_screen(&[start, "look at the last verse he says thanks be to God|"]).last().map(String::as_str), Some("2 Corinthians 9:15"));
}

#[test]
fn a_passed_verse_quoted_with_its_number_goes_back_up() {
    let read = "Second Corinthians chapter nine verses six to eight|";
    let on = [
        "he which soweth sparingly shall reap also sparingly and he which soweth bountifully shall reap also bountifully|",
        "every man according as he purposeth in his heart so let him give not grudgingly or of necessity|",
        "and God is able to make all grace abound toward you that ye always having all sufficiency in all things|",
    ];
    let again = [
        "not only does he say in verse six he which",
        "not only does he say in verse six he which soweth sparingly shall reap also",
        "not only does he say in verse six he which soweth sparingly shall reap also sparingly and he which soweth",
    ];
    let up = on_screen(&[&[read][..], &on[..], &["~and so my friends let us think about our giving today|"][..], &again[..]].concat());
    assert_eq!(up.last().map(String::as_str), Some("2 Corinthians 9:6"), "{up:?}");
    assert!(up.contains(&"2 Corinthians 9:8".to_string()), "{up:?}");
}
