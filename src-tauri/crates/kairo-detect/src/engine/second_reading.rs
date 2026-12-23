//! A number the recogniser wasn't sure of, read the other way when everything else says so.
//!
//! "Isaiah chapter sixty" was a coin flip to the recogniser (51% "sixty", 49% "sixteen", church PC recording, 22 Dec
//! 2026), and Kairo saw only the word it wrote down. With the doubt passed on ([`Doubt`]), each reading of the number is
//! weighed: how likely the recogniser thought it, whether the Bible has that verse, whether its chapter is the one being
//! preached from, and whether the words said next are that verse's. The likelier reading is what the rest of the engine
//! hears.
//!
//! Nothing waits: a citation goes up at once on the reading likeliest so far, and when the words that follow say
//! otherwise the text itself changes, exactly as when the recogniser revises a word.
//!
//! Without doubts from the recogniser (the ONNX engine doesn't report them), only the pairs that sound alike
//! ("sixteen", "sixty") are weighed, the written one much likelier.

use serde::{Deserialize, Serialize};

use super::citations::first_verse;
use super::core::Engine;
use crate::lexical::verbatim::read_share;
use crate::reference::numbers::plain_number;
use crate::reference::{Citation, Verses};

/// A word of the next stretch the recogniser wasn't sure of.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Doubt {
    /// Which of the stretch's words, from 0.
    #[serde(rename = "w")]
    pub word: usize,
    /// The word it wrote, lowercase: a doubt about a stretch that was held back or shortened on the way matches nothing.
    #[serde(rename = "t")]
    pub written: String,
    /// How sure it was, 0 to 1.
    #[serde(rename = "p")]
    pub sure: f32,
    /// What else it might have been and how likely, likeliest first.
    #[serde(rename = "o")]
    pub others: Vec<(String, f32)>,
}

/// Whether a number is read again.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SecondReading {
    /// Numbers are taken as written.
    #[default]
    Off,
    /// The recogniser says what it doubted: those numbers.
    Doubted,
    /// It doesn't: the pairs that sound alike.
    SoundAlikes,
}

/// How likely the written one of two sound-alikes is, from a recogniser that doesn't say.
const WRITTEN_SOUNDALIKE: f32 = 0.85;
/// A reading less likely than this isn't considered.
const LEAST_LIKELY: f32 = 0.03;
/// What a reading naming no verse the Bible has costs, in log-likelihood as all below.
const NO_SUCH_VERSE: f32 = -5.0;
/// What the whole verse said straight after the citation is worth; part of it, that share.
const READ_NEXT: f32 = 6.0;
/// The words after the number looked at for that.
const READ_NEXT_WORDS: usize = 30;
/// What the chapter being preached from is worth.
const SAME_CHAPTER: f32 = 0.7;

const TEENS_AND_TENS: [(&str, &str); 7] = [
    ("thirteen", "thirty"),
    ("fourteen", "forty"),
    ("fifteen", "fifty"),
    ("sixteen", "sixty"),
    ("seventeen", "seventy"),
    ("eighteen", "eighty"),
    ("nineteen", "ninety"),
];

fn bare(w: &str) -> String {
    w.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase()
}

fn sounds_like(w: &str) -> Option<&'static str> {
    TEENS_AND_TENS.iter().find_map(|&(a, b)| if w == a { Some(b) } else { (w == b).then_some(a) })
}

/// The number word `w` is, or the one it can only be the start of: the recogniser's other reading stops where the
/// words part ("sixte" for "sixteen").
fn number_word(w: &str) -> Option<String> {
    if plain_number(w).is_some() {
        return Some(w.to_string());
    }
    let mut whole = TEENS_AND_TENS.iter().flat_map(|&(a, b)| [a, b]).filter(|n| w.len() >= 4 && n.starts_with(w));
    whole.next().filter(|_| whole.next().is_none()).map(str::to_string)
}

impl Engine {
    /// `text` with each doubted number read as it most likely was.
    pub(crate) fn settle_doubts(&mut self, text: String, now: u64) -> String {
        let doubts = std::mem::take(&mut self.t.doubts);
        if self.cfg.second_reading == SecondReading::Off {
            return text;
        }
        let mut words: Vec<String> = text.split_whitespace().map(str::to_string).collect();
        let mut changed = false;
        for i in 0..words.len() {
            let written = bare(&words[i]);
            if plain_number(&written).is_none() {
                continue;
            }
            let (sure, others) = match doubts.iter().find(|d| d.word == i && d.written == written) {
                Some(d) => (d.sure, d.others.iter().filter_map(|(w, p)| Some((number_word(w)?, *p))).collect()),
                None if self.cfg.second_reading == SecondReading::Doubted => continue,
                None => (WRITTEN_SOUNDALIKE, sounds_like(&written).map(|w| (w.to_string(), 1.0 - WRITTEN_SOUNDALIKE)).into_iter().collect::<Vec<_>>()),
            };
            for (other, p) in others {
                if p < LEAST_LIKELY || other == written {
                    continue;
                }
                if let Some(better) = self.reads_better(&words, i, &other, p.ln() - sure.max(LEAST_LIKELY).ln(), now) {
                    self.note(|_| format!("'{}' read as '{other}' ({better:+.1})", words[i]));
                    let end: String = words[i].chars().rev().take_while(|c| !c.is_alphanumeric()).collect::<Vec<_>>().into_iter().rev().collect();
                    words[i] = other + &end;
                    changed = true;
                    break;
                }
            }
        }
        if changed { words.join(" ") } else { text }
    }

    /// By how much `other` is the better reading of the `i`th word, when it is: `odds` is how likely the recogniser
    /// thought it against the written one.
    fn reads_better(&self, words: &[String], i: usize, other: &str, odds: f32, now: u64) -> Option<f32> {
        let mut swapped = words.to_vec();
        swapped[i] = other.to_string();
        let (as_written, as_other) = (self.parse(&words.join(" "), now), self.parse(&swapped.join(" "), now));
        // A number that is no part of a citation changes nothing; one whose other reading unmakes the citation isn't it.
        if as_written.len() != as_other.len() {
            return None;
        }
        let (a, b) = as_written.iter().zip(&as_other).find(|(a, b)| a != b)?;
        let next = words[i + 1..].iter().take(READ_NEXT_WORDS).map(String::as_str).collect::<Vec<_>>().join(" ");
        let better = odds + self.fits(b, &next, now) - self.fits(a, &next, now);
        (better > 0.0).then_some(better)
    }

    /// How well a citation fits what is known besides its sound.
    fn fits(&self, c: &Citation, next: &str, now: u64) -> f32 {
        let same_chapter = self.recently_cited(now).any(|s| s.book == c.book && s.chapter.is_some_and(|ch| u32::from(ch) == c.chapter));
        let mut fit = if same_chapter { SAME_CHAPTER } else { 0.0 };
        if self.k.shape.verses(c.book, c.chapter).is_none() {
            return fit + NO_SUCH_VERSE;
        }
        if c.verses != Verses::Chapter {
            match first_verse(c).and_then(|_| self.citation_verses(c).first().copied()) {
                Some(v) => fit += READ_NEXT * read_share(&self.k.lexicon, v, next),
                None => fit += NO_SUCH_VERSE,
            }
        }
        fit
    }
}
