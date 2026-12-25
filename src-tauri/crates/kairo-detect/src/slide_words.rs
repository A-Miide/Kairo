//! What a speaker would say of a slide. A slide also carries words nobody says: the line the deck repeats ("Point 9 of 30",
//! "Pastor X · Nov 15"), the verse's number in a box of its own, "Romans 4:20-21" written before the verse, a list's "2.". Left
//! in, they hide the slide's opening words, and a slide that is all but its number said looks half said.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;

use crate::engine::evidence::meaningful_words;

/// A slide whose own words come to fewer than this keeps every word it has.
const OWN_WORDS: usize = 2;
/// A line of the same shape on this many slides, and on this share of them, is the deck's, not the slide's.
const REPEATED_SLIDES: usize = 3;
const REPEATED_SHARE: f32 = 0.15;

const REFERENCE: &str = r"(?:[1-3]\s?)?[A-Za-z]{2,}\.?(?:\s+of\s+[A-Za-z]+)?\s*\d{1,3}\s*:\s*\d{1,3}(?:\s*[-–—]\s*\d{1,3})?";
static LED_BY: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!(r"^[^A-Za-z0-9]{{0,6}}({REFERENCE})\b[\s:.,–—-]*")).expect("reference pattern"));
static ALONE: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!(r"^[^A-Za-z0-9]*({REFERENCE})[^A-Za-z0-9]*$")).expect("reference pattern"));
static ANYWHERE: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!(r"\b{REFERENCE}\b")).expect("reference pattern"));
static NUMBER_ALONE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[(\[]?\s*(\d{1,3})(?:\s*[-–—]\s*(\d{1,3}))?\s*[.):\]]?$").expect("number pattern"));
static LISTED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\d{1,2}[.)]\s+").expect("list number pattern"));

/// The reference written at the start of a slide, or on a line of its own.
pub(crate) fn written_reference(text: &str) -> Option<&str> {
    LED_BY.captures(text).or_else(|| text.lines().find_map(|l| ALONE.captures(l.trim()))).and_then(|c| c.get(1)).map(|m| m.as_str())
}

/// The number a slide gives on a line of its own ("48.", "3-4"): the first and last it covers.
pub(crate) fn verse_numbered(text: &str) -> Option<(u32, u32)> {
    let c = text.lines().find_map(|l| NUMBER_ALONE.captures(l.trim()))?;
    let first = c[1].parse().ok()?;
    Some((first, c.get(2).and_then(|m| m.as_str().parse().ok()).unwrap_or(first)))
}

/// A line with its numbers aside: "Point 9 of 30" and "Point 10 of 30" are one.
fn shape(line: &str) -> String {
    static DIGITS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\d+").expect("digits"));
    DIGITS.replace_all(&line.trim().to_lowercase(), "#").into_owned()
}

/// A line that only says where to read ("Read: Psalm 16:11 · Psalm 22:3").
fn only_references(line: &str) -> bool {
    ANYWHERE.is_match(line) && meaningful_words(&ANYWHERE.replace_all(line, " ")).len() < OWN_WORDS
}

/// The slides of one deck, each with only the words a speaker would say.
pub(crate) fn as_spoken<T: AsRef<str>>(deck: &[T]) -> Vec<String> {
    let mut on: HashMap<String, usize> = HashMap::new();
    for slide in deck {
        for s in slide.as_ref().lines().map(shape).filter(|s| !s.is_empty()).collect::<HashSet<_>>() {
            *on.entry(s).or_default() += 1;
        }
    }
    let many = REPEATED_SLIDES.max((deck.len() as f32 * REPEATED_SHARE).ceil() as usize);
    let own = |slide: &str| -> String {
        let lines = slide.lines().map(str::trim).filter(|l| !l.is_empty() && on.get(&shape(l)).is_none_or(|n| *n < many) && !NUMBER_ALONE.is_match(l) && !only_references(l));
        let kept = lines.collect::<Vec<_>>().join("\n");
        let kept = LED_BY.replace(&kept, "");
        LISTED.replace(&kept, "").into_owned()
    };
    deck.iter()
        .map(|slide| {
            let (slide, own) = (slide.as_ref(), own(slide.as_ref()));
            if meaningful_words(&own).len() >= OWN_WORDS { own } else { slide.to_string() }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_is_said_of_a_slide_is_kept() {
        let deck = ["Romans 4:20-21 He staggered not at the promise", "2. Reasoning through scriptures", "I am that bread of life.\n48.\nJohn 6:48-58", "Ephesians 5:22-32"];
        assert_eq!(as_spoken(&deck), ["He staggered not at the promise", "Reasoning through scriptures", "I am that bread of life.", "Ephesians 5:22-32"]);
    }

    #[test]
    fn a_line_the_whole_deck_repeats_is_left_out() {
        let points = ["Diligence brings harvest", "Prayer moves heaven", "Obedience opens doors", "Giving opens windows"];
        let deck: Vec<String> = points.iter().enumerate().map(|(n, p)| format!("Point {} of 4\n{p}", n + 1)).collect();
        assert_eq!(as_spoken(&deck), points);
        let twice = ["Give thanks always\nPraise him today", "Give thanks always\nServe him gladly"];
        assert_eq!(as_spoken(&twice), twice, "two slides sharing a line are not a deck's pattern");
    }

    #[test]
    fn the_reference_and_the_verse_it_numbers_are_read() {
        assert_eq!(written_reference("– Eph. 2:6-8 And hath raised us up"), Some("Eph. 2:6-8"));
        assert_eq!(written_reference("I am that bread of life.\n48.\nJohn 6:48-58"), Some("John 6:48-58"));
        assert_eq!(written_reference("We read Romans 8:28 last week"), None);
        assert_eq!(verse_numbered("I am that bread of life.\n48.\nJohn 6:48-58"), Some((48, 48)));
    }
}
