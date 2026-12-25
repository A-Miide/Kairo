//! The translation the preacher is reading from. Every Bible the church has is matched, but the
//! screen stayed in the church's while Daniel 9:5–6 was read word for word in the NLT (live,
//! 2026-10-28). A verse read clearly in one wording and in no other says which it is; the server
//! then shows the passage in it, as if it had been asked for ("give me the NLT"), and the church's
//! own comes back at the next passage (kairo-server spoken.rs).
//!
//! Read, not told: the words heard are laid along the verse up (and the one before it) in each
//! wording, and only a long stretch that agrees nearly word for word counts. The preacher's own
//! words never agree that well with any wording, and versions that read alike never leave one
//! clearly ahead, so both change nothing.

use std::ops::Range;

use kairo_bible::{Book, VerseRef};

use super::core::Engine;
use super::event::Effect;
use super::evidence::plain_tokens;

/// The newest words compared: two long verses.
const HEARD_WORDS: usize = 80;
/// Laying speech along a wording, a word they share is worth this many missed, added or misheard:
/// low enough that a misheard word doesn't cut a reading short.
const SAME: i32 = 3;
/// The wording read agrees on this many words (one long verse, or two), and on 85 in 100 of the stretch.
/// Fewer, and a version the church doesn't have is taken for the nearest one it has…
const MIN_SAME: usize = 25;
const AGREES: usize = 85;
/// …and is this many words ahead of every other wording on that stretch.
const MIN_LEAD: i32 = 9 * SAME;

#[derive(Default)]
pub struct ReadIn {
    /// The passage the server was told about, and in what.
    told: Option<(Book, u16, String)>,
}

/// Speech laid along a wording: how well, how many words are the same, and the words it covers.
struct Stretch {
    score: i32,
    same: usize,
    said: Range<usize>,
    text: Range<usize>,
}

/// The stretch of `text` best read in `said`, words in order, the last of them at or after `said[from]`.
fn read_stretch(said: &[String], text: &[String], from: usize) -> Option<Stretch> {
    // (score, words the same, where it began in `said`, in `text`) of the best stretch ending at each word.
    type Cell = (i32, usize, usize, usize);
    let mut above: Vec<Cell> = vec![(0, 0, 0, 0); text.len() + 1];
    let mut best: Option<Stretch> = None;
    for (i, heard) in said.iter().enumerate() {
        let mut row: Vec<Cell> = Vec::with_capacity(text.len() + 1);
        row.push((0, 0, 0, 0));
        for (j, word) in text.iter().enumerate() {
            let (s, n, a, b) = above[j];
            let along = match (heard == word, s > 0) {
                (true, true) => (s + SAME, n + 1, a, b),
                (true, false) => (SAME, 1, i, j),
                (false, _) => (s - 1, n, a, b),
            };
            let skipped = |c: Cell| (c.0 - 1, c.1, c.2, c.3);
            let cell = [skipped(above[j + 1]), skipped(row[j])].into_iter().fold(along, |x, y| if y.0 > x.0 { y } else { x });
            if i >= from && heard == word && cell.0 > best.as_ref().map_or(0, |b| b.score) {
                best = Some(Stretch { score: cell.0, same: cell.1, said: cell.2..i + 1, text: cell.3..j + 1 });
            }
            row.push(if cell.0 > 0 { cell } else { (0, 0, 0, 0) });
        }
        above = row;
    }
    best
}

/// Which of `wordings` the end of `said` (from `newest` on) was read in; none unless it is clear.
fn wording_read(said: &[String], newest: usize, wordings: &[Vec<String>]) -> Option<usize> {
    let (which, s) = wordings.iter().enumerate().filter_map(|(i, w)| Some((i, read_stretch(said, w, newest)?))).reduce(|a, b| if b.1.score > a.1.score { b } else { a })?;
    if s.same < MIN_SAME || s.same * 100 < s.said.len().max(s.text.len()) * AGREES {
        return None;
    }
    // The others on the same stretch: the verse read in one version just before being read in this one is no rival.
    let stretch = &said[s.said.clone()];
    let ahead = |w: &Vec<String>| s.score - read_stretch(stretch, w, 0).map_or(0, |o| o.score) >= MIN_LEAD;
    wordings.iter().enumerate().all(|(i, w)| i == which || ahead(w)).then_some(which)
}

impl Engine {
    /// On each final: the verse up read clearly in one wording tells the server which translation the
    /// passage is being read in.
    pub(crate) fn note_read_in(&mut self, now: u64) {
        // A verse in a song's words isn't a reading.
        let Some((v, _)) = self.screen.up.filter(|_| !self.song_ongoing(now)) else { return };
        let r = self.r(v);
        if self.read_in.told.as_ref().is_some_and(|(b, c, _)| (*b, *c) != (r.book, r.chapter)) {
            self.read_in.told = None;
        }
        // The verse before too: the next one goes up as this one's last words are said.
        let before = r.verse.checked_sub(1).and_then(|n| self.k.id(VerseRef::new(r.book, r.chapter, n)));
        let (codes, texts): (Vec<&str>, Vec<Vec<String>>) = std::iter::once(self.k.corpus.kjv())
            .map(|t| (t.code.as_str(), t.text(v), before.and_then(|b| t.text(b))))
            .chain(self.k.lexicon.others().iter().map(|o| (o.code.as_str(), o.text(v), before.and_then(|b| o.text(b)))))
            // A Bible without this verse can't be the one it's read from.
            .filter_map(|(code, text, before)| Some((code, plain_tokens(&format!("{} {}", before.unwrap_or(""), text.filter(|t| !t.is_empty())?)))))
            .unzip();
        let words = &self.t.words;
        let from = words.end().saturating_sub(HEARD_WORDS as u64).max(words.start());
        let older = plain_tokens(&words.text(from..words.brought().start));
        let newest = older.len();
        let said = [older, plain_tokens(&words.text(words.brought().start.max(from)..words.end()))].concat();
        let Some(code) = wording_read(&said, newest, &texts).map(|i| codes[i].to_string()) else { return };
        if self.read_in.told.as_ref().is_some_and(|(_, _, c)| *c == code) {
            return;
        }
        self.read_in.told = Some((r.book, r.chapter, code.clone()));
        self.note(|e| format!("{} read in the {code}", e.label(v)));
        self.effect(Effect::ReadIn { verse: v, translation: code });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KJV: &str = "We have sinned, and have committed iniquity, and have done wickedly, and have rebelled, even by departing from thy precepts and from thy judgments: Neither have we hearkened unto thy servants the prophets";
    const BSB: &str = "we have sinned and done wrong. We have acted wickedly and rebelled. We have turned away from Your commandments and ordinances. We have not listened to Your servants the prophets";

    fn read(said: &str, wordings: &[&str]) -> Option<usize> {
        wording_read(&plain_tokens(said), 0, &wordings.iter().map(|w| plain_tokens(w)).collect::<Vec<_>>())
    }

    #[test]
    fn the_wording_read_is_told_through_misheard_words() {
        assert_eq!(read("we have sin and have committed iniquity and have done wickedly and have rebel even by departing from the precepts and from thy judgments neither have we hearkened onto thy servants the prophets", &[KJV, BSB]), Some(0));
    }

    #[test]
    fn two_versions_that_read_alike_are_left_alone() {
        let nearly = KJV.replace("thy", "your").replace("iniquity", "sin").replace("unto", "to");
        assert_eq!(read(KJV, &[BSB, KJV, &nearly]), None);
    }

    #[test]
    fn a_version_the_church_doesnt_have_is_not_taken_for_one_it_has() {
        let other = "we have been wicked and unfaithful and have done wrong we have rebelled against you and turned away from your commands and laws we have not listened to your servants the prophets";
        assert_eq!(read(other, &[KJV, BSB]), None);
    }

    #[test]
    fn a_reading_that_ended_earlier_is_not_read_now() {
        let said = plain_tokens(&format!("{KJV} now that is what Paul is telling this church tonight"));
        let verse = [plain_tokens(KJV), plain_tokens(BSB)];
        assert_eq!(wording_read(&said, said.len() - 10, &verse), None);
        assert_eq!(wording_read(&said, 0, &verse), Some(0));
    }
}
