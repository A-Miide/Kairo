//! Verses called by where they stand: "the last verse of Matthew chapter twenty eight", "the first three verses of
//! Genesis one", "the last chapter of Revelation, verse twenty". Put as a reference the grammar reads ("matthew chapter
//! 28 verse 20"), so they go through everything a reference does. Without a book, partial.rs reads them against the
//! chapter in play.

use super::books::{numbered_prefix, Books};
use super::citation::Shape;
use super::numbers::consume_number;
use super::parse::TITLE_WORDS;
use kairo_bible::Book;

/// Where in its chapter a verse stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Position {
    Last,
    SecondToLast,
    /// "the first three verses"
    First(u32),
    /// "the last two verses"
    LastOf(u32),
}

impl Position {
    /// Its verses in a chapter of `count`, first and last.
    pub(crate) fn verses(self, count: u32) -> Option<(u32, u32)> {
        match self {
            Position::Last => Some((count, count)),
            Position::SecondToLast => count.checked_sub(1).map(|v| (v, v)),
            Position::First(n) => (n <= count).then_some((1, n)),
            Position::LastOf(n) => (n <= count).then(|| (count - n + 1, count)),
        }
        .filter(|(a, _)| *a >= 1)
    }
}

fn is_last(w: &str) -> bool {
    matches!(w, "last" | "final" | "closing")
}

/// A position said at `w[i]`, up to and with its "verse(s)", and how many words it took.
pub(crate) fn position_at(w: &[&str], i: usize) -> Option<(Position, usize)> {
    let at = |k: usize| w.get(i + k).copied().unwrap_or("");
    const BEFORE_LAST: &[&[&str]] = &[&["second", "to", "last"], &["second", "to", "the", "last"], &["next", "to", "last"], &["second", "last"], &["last", "but", "one"], &["penultimate"]];
    for said in BEFORE_LAST {
        if w[i..].starts_with(said) && at(said.len()) == "verse" {
            return Some((Position::SecondToLast, said.len() + 1));
        }
    }
    if is_last(at(0)) && at(1) == "verse" {
        return Some((Position::Last, 2));
    }
    if is_last(at(0)) || matches!(at(0), "first" | "opening") {
        let n = consume_number(w, i + 1, None)?;
        let count = u32::try_from(n.value).ok().filter(|n| (2..=30).contains(n))?;
        if at(1 + n.consumed) == "verses" {
            return Some((if is_last(at(0)) { Position::LastOf(count) } else { Position::First(count) }, 2 + n.consumed));
        }
    }
    None
}

/// The book named at `w[i]`, after "of" and what kind of book it is, and the words taken.
fn book_after_of(w: &[&str], i: usize, books: &Books) -> Option<(Book, usize)> {
    if w.get(i) != Some(&"of") {
        return None;
    }
    let mut b = i + 1;
    while b < w.len() && b < i + 6 && (TITLE_WORDS.contains(&w[b]) || w[b] == "that" || w[b] == "this") {
        b += 1;
    }
    let first = w.get(b)?;
    let named = numbered_prefix(first).is_some() || books.is_single_word(first);
    named.then(|| books.match_at(w, b)).flatten().map(|(book, n)| (book, b + n - i))
}

/// `t` with each position of a named book put as its reference.
pub(crate) fn as_references(t: &str, books: &Books, shape: &Shape) -> String {
    if !t.contains(" of ") || !(t.contains("verse") || t.contains("chapter")) {
        return t.to_string();
    }
    let w: Vec<&str> = t.split(' ').filter(|s| !s.is_empty()).collect();
    let mut out: Vec<String> = Vec::with_capacity(w.len());
    let mut i = 0;
    while i < w.len() {
        // "the last chapter of Revelation"
        if is_last(w[i]) && w.get(i + 1) == Some(&"chapter") {
            if let Some((book, n)) = book_after_of(&w, i + 2, books) {
                out.push(format!("{} chapter {}", book.name().to_lowercase(), shape.chapters(book)));
                i += 2 + n;
                continue;
            }
        }
        if let Some((position, n)) = position_at(&w, i) {
            if let Some((book, m)) = book_after_of(&w, i + n, books) {
                let mut c = i + n + m;
                let said = usize::from(w.get(c) == Some(&"chapter"));
                let chapter = consume_number(&w, c + said, None).and_then(|x| Some((u32::try_from(x.value).ok()?, x.consumed)));
                let chapter = match chapter {
                    Some((ch, k)) => {
                        c += said + k;
                        Some(ch)
                    }
                    // A book of one chapter: "the last verse of Jude".
                    None => (shape.chapters(book) == 1).then_some(1),
                };
                if let Some((ch, (a, b))) = chapter.and_then(|ch| Some((ch, position.verses(shape.verses(book, ch)?)?))) {
                    let verses = if a == b { format!("verse {a}") } else { format!("verse {a} to {b}") };
                    out.push(format!("{} chapter {ch} {verses}", book.name().to_lowercase()));
                    i = c;
                    continue;
                }
            }
        }
        out.push(w[i].to_string());
        i += 1;
    }
    out.join(" ")
}

#[cfg(test)]
mod tests {
    use super::{position_at, Position};

    fn at_start(said: &str) -> Option<Position> {
        position_at(&said.split(' ').collect::<Vec<_>>(), 0).map(|(p, _)| p)
    }

    #[test]
    fn positions_are_read_only_with_their_verse() {
        assert_eq!(at_start("last verse of that chapter"), Some(Position::Last));
        assert_eq!(at_start("second to last verse"), Some(Position::SecondToLast));
        assert_eq!(at_start("last but one verse"), Some(Position::SecondToLast));
        assert_eq!(at_start("first three verses"), Some(Position::First(3)));
        assert_eq!(at_start("last two verses"), Some(Position::LastOf(2)));
        for talk in ["last chapter of his life", "second to last song", "first three years", "last two weeks", "second verse"] {
            assert_eq!(at_start(talk), None, "{talk}");
        }
    }

    #[test]
    fn a_position_past_the_chapter_is_no_verse() {
        assert_eq!(Position::Last.verses(20), Some((20, 20)));
        assert_eq!(Position::SecondToLast.verses(25), Some((24, 24)));
        assert_eq!(Position::SecondToLast.verses(1), None);
        assert_eq!(Position::LastOf(2).verses(20), Some((19, 20)));
        assert_eq!(Position::First(9).verses(6), None);
    }
}
