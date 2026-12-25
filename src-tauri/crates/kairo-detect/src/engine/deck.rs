//! The live slide deck: which slide the preacher is on. The page sets the deck when it goes live (`Event::DeckSet`), moves it
//! when the operator picks a slide (`Event::DeckAt`), and hears `Effect::DeckMoved` when the speaker reaches another slide.
//!
//! The deck's slides are its words (a picture's name for a picture). Every word said is weighed by deck_follow.rs, interims too;
//! a verse going up takes the deck to the slide that carries it.

use super::core::Engine;
use super::deck_follow::Follower;
use super::event::{Effect, Request};
use crate::reference::{Active, Verses};
use crate::slide_words::{as_spoken, verse_numbered, written_reference};
use kairo_bible::{Book, VerseId};

/// A verse put up moves the deck to a slide this many ahead at most that carries it.
const VERSE_LOOKAHEAD: usize = 5;
/// What was just said is compared in meaning with the slides this often, by its last few words.
const MEANING_EVERY_MS: u64 = 2_000;
const MEANING_WORDS: usize = 16;
const MEANING_FROM_WORDS: usize = 6;

/// The reference a slide is led by ("Romans 10:17 So then faith…", "– Eph. 2:6-8"): its book,
/// chapter and verses.
type SlideRef = (Book, u32, u32, u32);

#[derive(Debug, Default)]
pub struct Deck {
    /// The page's name for the deck (its playlist item), sent back with every move.
    pub id: String,
    /// The scripture each slide carries, when it's led by a written reference.
    pub refs: Vec<Option<SlideRef>>,
    pub current: Option<usize>,
    follower: Follower,
    /// Words of the open segment already weighed.
    taken: usize,
    /// The last words said, for their meaning, and the slides' own: a slide whole, then each of its lines when it has several.
    recent: Vec<String>,
    lines: Vec<String>,
    line_of: Vec<usize>,
    asked: Option<u32>,
    asked_at: u64,
}

impl Deck {
    /// The sentence being heard starts over: none of its words have been weighed.
    pub(crate) fn forget_utterance(&mut self) {
        self.taken = 0;
    }
}

impl Engine {
    pub(crate) fn set_deck(&mut self, id: String, slides: Vec<String>, current: usize) {
        let at = current.min(slides.len().saturating_sub(1));
        let refs = slides.iter().map(|t| self.slide_ref(t)).collect();
        let spoken = as_spoken(&slides);
        let (mut lines, mut line_of) = (Vec::new(), Vec::new());
        for (i, slide) in spoken.iter().enumerate() {
            let parts: Vec<&str> = slide.lines().map(|l| l.trim_matches(|c: char| !c.is_alphanumeric())).filter(|l| !l.is_empty()).collect();
            let each = if parts.len() > 1 { parts.as_slice() } else { &[] };
            for line in std::iter::once(parts.join(" ")).chain(each.iter().map(|l| l.to_string())) {
                lines.push(line);
                line_of.push(i);
            }
        }
        let taken = self.t.interim.split_whitespace().count();
        self.deck = Deck { id, refs, current: (!slides.is_empty()).then_some(at), follower: Follower::new(&spoken, at), taken, lines, line_of, ..Deck::default() };
    }

    /// The operator picked a slide: the deck follows on from there.
    pub(crate) fn deck_at(&mut self, index: usize) {
        if index < self.deck.refs.len() {
            self.deck.current = Some(index);
            self.deck.follower.put(index);
            self.deck.taken = self.t.interim.split_whitespace().count();
        }
    }

    pub(crate) fn clear_deck(&mut self) {
        self.deck = Deck::default();
    }

    /// The speaker moved on? Every segment, interims too: all but an interim's last word, which may be half said.
    pub(crate) fn follow_deck(&mut self, text: &str, is_final: bool, continues_live: bool, now: u64) {
        if self.deck.current.is_none() {
            return;
        }
        let words: Vec<&str> = text.split_whitespace().collect();
        let settled = if is_final { words.len() } else { words.len().saturating_sub(1) };
        let fresh = words.get(self.deck.taken..settled).unwrap_or(&[]).join(" ");
        self.deck.taken = match (is_final, continues_live) {
            (false, _) => self.deck.taken.max(settled),
            (true, true) => self.deck.taken.saturating_sub(words.len()),
            (true, false) => 0,
        };
        if let Some(to) = self.deck.follower.hear(&fresh) {
            self.deck_moved(to, "its words said");
        }
        self.ask_deck_meaning(&fresh, now);
    }

    fn ask_deck_meaning(&mut self, fresh: &str, now: u64) {
        self.deck.recent.extend(fresh.split_whitespace().map(str::to_string));
        let old = self.deck.recent.len().saturating_sub(MEANING_WORDS);
        self.deck.recent.drain(..old);
        if !self.cfg.meaning || fresh.is_empty() || self.deck.recent.len() < MEANING_FROM_WORDS || now < self.deck.asked_at + MEANING_EVERY_MS {
            return;
        }
        let id = self.next_request_id();
        (self.deck.asked, self.deck.asked_at) = (Some(id), now);
        self.out.requests.push(Request::Slides { id, said: self.deck.recent.join(" "), lines: self.deck.lines.clone() });
    }

    /// Each slide is as near as its nearest line.
    pub(crate) fn deck_meaning(&mut self, id: u32, near: &[Option<f32>]) {
        if self.deck.asked != Some(id) {
            return;
        }
        let mut slides: Vec<Option<f32>> = vec![None; self.deck.refs.len()];
        for (slide, x) in self.deck.line_of.iter().zip(near) {
            slides[*slide] = slides[*slide].into_iter().chain(*x).reduce(f32::max);
        }
        self.deck.follower.meant(&slides);
    }

    /// The reference a slide is led by, or gives on a line of its own, read by the engine's own parser. A slide that numbers
    /// one verse of the passage ("48." of "John 6:48-58") carries that verse alone.
    fn slide_ref(&self, text: &str) -> Option<SlideRef> {
        let written = written_reference(text)?;
        let q: String = written.replace(['–', '—'], "-").to_lowercase().chars().map(|c| if ".,".contains(c) { ' ' } else { c }).collect();
        let c = self.k.parser(self.cfg.lang).parse_one(&q, Active::default())?;
        let (a, b) = match c.verses {
            Verses::One(v) => (v, v),
            Verses::Span(a, b) => (a, b),
            Verses::Spans(s) => (s.first()?.0, s.last()?.1),
            Verses::Chapter => return None,
        };
        let (a, b) = verse_numbered(text).filter(|(x, y)| (a..=b).contains(x) && (*x..=b).contains(y)).unwrap_or((a, b));
        Some((c.book, c.chapter, a, b))
    }

    /// A verse went up on the screen: the deck moves to the slide just ahead that carries it (the
    /// preacher cited the scripture the next slide shows). The slide up carrying it keeps it there.
    pub(crate) fn deck_on_verse(&mut self, v: VerseId) {
        let Some(current) = self.deck.current else { return };
        let r = self.r(v);
        let carries = |x: &Option<SlideRef>| x.is_some_and(|(b, c, a, e)| b == r.book && c == u32::from(r.chapter) && (a..=e).contains(&u32::from(r.verse)));
        let last = (current + VERSE_LOOKAHEAD).min(self.deck.refs.len().saturating_sub(1));
        if let Some(i) = (current..=last).find(|i| carries(&self.deck.refs[*i])) {
            if i > current {
                self.deck.follower.put(i);
                self.deck_moved(i, "its scripture went up");
            }
        }
    }

    fn deck_moved(&mut self, to: usize, why: &str) {
        self.deck.current = Some(to);
        self.note(|_| format!("deck moves to slide {}: {why}", to + 1));
        self.effect(Effect::DeckMoved { deck: self.deck.id.clone(), index: to });
    }
}
