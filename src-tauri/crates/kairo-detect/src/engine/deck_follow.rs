//! Where in a slide deck the preacher is, judged from every word as it is said.
//!
//! Each slide keeps a share of belief that it is the one being spoken of. A word moves belief towards the slides that have
//! it: the rarer the word in preaching, and the less this sermon has used it, the more. A stretch of a slide said in order, and a
//! whole line of it said within a breath, move it further. Between words belief drifts on through the deck: mostly to the next
//! slide, a little to those after it, hardly at all back. The deck moves when one slide is believed enough, and a step on needs
//! less than a jump, a return to a slide already shown the most.
//! How it is scored, and what was tried: docs/SLIDE_FOLLOWING.md.
//!
//! This took the place of a list of rules borrowed from reading a Bible passage aloud, which waited for a slide to be said nearly
//! word for word. Few sermon notes are, and a deck once behind stayed behind.

use crate::reference::i18n::fold;
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

/// A word is the slide's own this often while the slide is spoken of, shared between the words of its line…
const FROM_SLIDE: f64 = 0.05;
/// …and this often when the word before it was the slide's too.
const READING_ON: f64 = 0.3;
/// A reading is the slide's next word, or the one after, this soon.
const RUN_GAP: usize = 2;
const RUN_WITHIN: u64 = 3;
/// The most one word, one word read on, and one everyday word read on can count for.
const WORD_MOST: f64 = 5.0;
const RUN_MOST: f64 = 10.0;
const STOP_WORD_MOST: f64 = 2.0;
/// A slide is left this often, a word: about once in 1,600.
const LEAVE: f64 = 0.000625;
/// Where to: the next slide, those after it (each less than the one before), any slide ahead at all, or back.
const TO_NEXT: f64 = 0.65;
const TO_AHEAD: f64 = 0.25;
const AHEAD_FALLS: f64 = 0.5;
const TO_ANY_AHEAD: f64 = 0.002;
const TO_BACK: f64 = 0.002;
/// Gone back to a slide, the sermon returns to where it had got to this many times as readily as a slide is left.
const RESUME: f64 = 3.0;
const RESUME_AT_FRONT: f64 = 0.4;
/// The words of the sermon so far weigh this many times those of preaching at large.
const SERMON_WEIGHT: f64 = 120.0;
/// A word said again within this many words is expected this much more.
const SAID_LATELY: u64 = 120;
const SAID_AGAIN: f64 = 0.08;
const RAREST: f64 = 2e-5;
/// A whole line said: its words within this many (and two more for each word of it), not said whole this lately.
const BREATH: u64 = 8;
const LINE_AGAIN: u64 = 20;
const LINE_WORDS: usize = 9;
const LINE_COUNTS: f64 = 0.4;
const LINE_MOST: f64 = 60.0;
const LINE_WORD_EXPECTED: f64 = 0.05;
const SERMON_IN_LINE: f64 = 0.3;
/// Belief needed to put up the next slide, the one after it, one further off, and one already shown.
const SURE_NEXT: f64 = 0.9;
const SURE_AFTER_NEXT: f64 = 0.95;
const SURE_JUMP: f64 = 0.97;
const SURE_RETURN: f64 = 0.9995;
/// A jump on is still believed this many words later, or it was a line of the slide said in passing; one this sure doesn't wait.
const JUMP_HOLDS: u64 = 20;
const JUMP_FORGOTTEN: u64 = 28;
const JUMP_AT_ONCE: f64 = 0.9999;
/// The next two slides are looked at first.
const NEAR_FIRST: f64 = 0.7;
/// The next slide's first words said in order.
const OPENING_WORDS: usize = 3;
const OPENING_COUNTS: f64 = 40.0;
/// …and once this much of the slide up has been said, they are the next slide being read: it goes up on them alone.
const READ_OUT: f64 = 0.8;
const OPENING_AFTER_READ: f64 = 5_000.0;
/// A slide this few back or fewer is spoken of again in passing: it stays down.
const JUST_LEFT: usize = 3;
/// …and each needs this much of its own said lately: a rare word counts one, an everyday one nearly nothing. A slide of very few
/// words needs this share of them.
const OWN_FOR_NEXT: f64 = 1.0;
const OWN_FOR_AFTER_NEXT: f64 = 1.5;
const OWN_FOR_JUMP: f64 = 1.0;
const OWN_SHARE: f64 = 0.6;
/// Believed this much, one of the next two goes up without.
const CERTAIN: f64 = 0.995;
const OWN_WITHIN: u64 = 40;
const OWN_WORD_COMMON: f64 = 0.02;
const OWN_WORD_RARE: f64 = 4.0;
const SERMON_IN_OWN: f64 = 0.5;
/// A heading of so few telling words ("Food") never leaves the mind while it is next, and said whole just now it needs this.
const HEADING_WORDS: usize = 2;
const HEADING_KEPT: f64 = 0.03;
const HEADING_JUST_SAID: u64 = 3;
const SURE_HEADING: f64 = 0.5;
/// A jump is a visit until a slide near where it went goes up too: the sermon is this many times as ready to go on from where
/// it was, at the slide it was on, the next, and the one after.
const VISIT_ENDS: f64 = 10.0;
const VISIT_BACK_TO: [f64; 3] = [0.3, 0.5, 0.2];
/// How much a slide's nearness in meaning to what was just said counts, above the middle slide's by this much, and at most each way.
const MEANING_COUNTS: f64 = 10.0;
const MEANING_ABOVE: f64 = 0.18;
const MEANING_FOR: f64 = 1.0;
const MEANING_AGAINST: f64 = 0.2;

/// Everyday words, which tell one slide from another only when a slide is read out.
static STOP: LazyLock<HashSet<String>> = LazyLock::new(|| {
    "a about all also am amen an and any are as at be because been being but by can come could did do does dont for from get \
     go going got had has have he her here hes him his how i if im in into is it its just know let lets like may me might \
     must my no not now of okay on one or our out over said say see shall she should so some than that thats the their them \
     then there these they this those to too up us very want was we well were what when where which who why will with would \
     yes you your youre"
        .split(' ')
        .flat_map(|w| [w.to_string(), stem(w)])
        .collect()
});

/// How often preachers say each everyday word.
struct Spoken {
    times: HashMap<&'static str, f64>,
    all: f64,
}
static SPOKEN: LazyLock<Spoken> = LazyLock::new(|| {
    let times: HashMap<&str, f64> = include_str!("../../data/spoken_words.txt").lines().filter(|l| !l.starts_with('#')).filter_map(|l| l.split_once(' ')).filter_map(|(w, n)| Some((w, n.parse().ok()?))).collect();
    Spoken { times, all: 35212.0 }
});

/// A word without its ending, so "seeking" is "seek" and "worries" "worry". Rough on purpose: both sides get the same.
fn stem(word: &str) -> String {
    const ENDINGS: [(&str, &str); 22] = [
        ("fulness", ""), ("iness", "i"), ("ations", ""), ("ation", ""), ("ingly", ""), ("ments", "ment"), ("fully", ""), ("ful", ""), ("ings", ""), ("ing", ""), ("ness", ""),
        ("ities", "ity"), ("ies", "i"), ("eth", ""), ("est", ""), ("ed", ""), ("es", ""), ("ly", ""), ("er", ""), ("s", ""), ("y", "i"), ("e", ""),
    ];
    let mut w = word.to_string();
    if let Some((end, to)) = ENDINGS.iter().find(|(end, _)| w.ends_with(end) && w.len() - end.len() >= 3) {
        w.truncate(w.len() - end.len());
        w.push_str(to);
    }
    let b = w.as_bytes();
    if b.len() > 3 && b[b.len() - 1] == b[b.len() - 2] && !b"aeiouls".contains(&b[b.len() - 1]) {
        w.pop();
    }
    if w.len() > 3 && w.ends_with('e') {
        w.pop();
    }
    w
}

/// "God's" is "god" and "don't" "dont".
fn without_apostrophes(text: &str) -> String {
    let mut parts = text.split('\'');
    let mut out = parts.next().unwrap_or("").to_string();
    for part in parts {
        let owner = out.ends_with(char::is_alphabetic) && part.strip_prefix('s').is_some_and(|rest| !rest.starts_with(char::is_alphabetic));
        out.push_str(if owner { &part[1..] } else { part });
    }
    out
}

/// The words of a text, stemmed, with the Bible's old names for things as people say them now.
fn stems(text: &str) -> Vec<String> {
    let text = without_apostrophes(&fold(text).replace('’', "'"));
    let letters = char::is_alphabetic;
    let mut out = Vec::new();
    for part in text.split(|c: char| !c.is_alphanumeric()) {
        // "1st" is a number and a word.
        let mut rest = part;
        while let Some(first) = rest.chars().next() {
            let end = rest.find(|c: char| letters(c) != letters(first)).unwrap_or(rest.len());
            out.push(match &rest[..end] {
                "ghost" => stem("spirit"),
                "shew" => stem("show"),
                w => stem(w),
            });
            rest = &rest[end..];
        }
    }
    out
}

fn is_number(w: &str) -> bool {
    w.bytes().all(|b| b.is_ascii_digit())
}

#[derive(Debug, Default)]
struct Line {
    slide: usize,
    words: Vec<String>,
    /// When the whole of it was last said.
    said: Option<u64>,
}

#[derive(Debug, Default)]
pub struct Follower {
    belief: Vec<f64>,
    shown: Vec<bool>,
    current: usize,
    /// The furthest slide reached.
    front: usize,
    /// Jumped to a slide out of order: that slide, and how far the sermon had got.
    visit: Option<(usize, usize)>,
    /// A slide further on that is believed enough to jump to, and since when.
    waiting: Option<(usize, u64)>,
    /// Where each word stands in each slide that has it, and how many words its shortest line there has.
    places: HashMap<String, Vec<(usize, Vec<usize>, f64)>>,
    lines: Vec<Line>,
    lines_with: HashMap<String, Vec<usize>>,
    /// Per slide: the words it opens with; and how many of the next slide's were just said.
    openings: Vec<Vec<String>>,
    opening_said: usize,
    /// Per slide: the one before it has its opening words too (a heading over both, a list growing), so they tell nothing.
    opens_alike: Vec<bool>,
    /// The next slide's opening came right after the slide up was read out: when (the last word).
    opened: Option<u64>,
    /// The slide up's own words said since it went up.
    read: HashSet<String>,
    /// Per slide: its words that aren't everyday ones.
    own: Vec<Vec<String>>,
    /// Per slide: the last of its words said, and when.
    last: Vec<Option<(usize, u64)>>,
    /// What this sermon has said: how often, and when last. The clock is words.
    times: HashMap<String, f64>,
    lately: HashMap<String, u64>,
    clock: u64,
}

impl Follower {
    /// `slides` as they are spoken (slide_words.rs), taken up at `current`.
    pub fn new(slides: &[String], current: usize) -> Follower {
        let n = slides.len();
        let mut f = Follower { belief: vec![0.0; n], shown: (0..n).map(|i| i <= current).collect(), last: vec![None; n], ..Follower::default() };
        let mut before: Vec<String> = Vec::new();
        for (slide, text) in slides.iter().enumerate() {
            let mut line_len: HashMap<String, usize> = HashMap::new();
            for line in text.lines() {
                // A number is written one way and said another ("2026").
                let all: HashSet<String> = stems(line).into_iter().filter(|w| !is_number(w)).collect();
                let telling: HashSet<String> = all.iter().filter(|w| !STOP.contains(*w)).cloned().collect();
                let mut words: Vec<String> = if telling.is_empty() { all } else { telling }.into_iter().collect();
                words.sort_unstable();
                if words.is_empty() {
                    continue;
                }
                for w in &words {
                    let len = line_len.entry(w.clone()).or_insert(usize::MAX);
                    *len = (*len).min(words.len().max(2));
                    f.lines_with.entry(w.clone()).or_default().push(f.lines.len());
                }
                f.lines.push(Line { slide, words, said: None });
            }
            let mut places: HashMap<String, Vec<usize>> = HashMap::new();
            let words = stems(text);
            let opening: Vec<String> = words.iter().filter(|w| !is_number(w)).take(OPENING_WORDS).cloned().collect();
            f.opens_alike.push(before.windows(OPENING_WORDS).any(|run| run == opening));
            before = words.iter().filter(|w| !is_number(w)).cloned().collect();
            f.openings.push(opening);
            for (k, w) in words.into_iter().enumerate() {
                places.entry(w).or_default().push(k);
            }
            f.own.push(places.keys().filter(|w| !STOP.contains(*w) && !is_number(w)).cloned().collect());
            for (w, at) in places {
                let len = line_len.get(&w).map_or(12.0, |l| *l as f64);
                f.places.entry(w).or_default().push((slide, at, len));
            }
        }
        f.put(current);
        f
    }

    /// This slide is up now, whoever put it there.
    pub fn put(&mut self, slide: usize) {
        if slide >= self.belief.len() {
            return;
        }
        self.belief.fill(0.0);
        self.belief[slide] = 1.0;
        // Put there, not guessed: the sermon is here, and what comes after is still to come.
        (self.visit, self.waiting) = (None, None);
        if slide < self.front {
            (self.front, self.opening_said) = (slide, 0);
            self.shown[slide..].fill(false);
        }
        self.at(slide);
    }

    /// The words took the preacher to this slide.
    fn moved(&mut self, to: usize) {
        self.visit = match self.visit {
            // Back near where it was: the visit is over, and what was visited is still to come.
            Some((_, place)) if to <= place + 2 => {
                (self.front, self.opening_said) = (place, 0);
                self.shown[place + 1..].fill(false);
                None
            }
            Some((slide, _)) if to > slide && to <= slide + 2 => None,
            Some((_, place)) if to > self.front + 2 => Some((to, place)),
            None if to > self.front + 2 => Some((to, self.front)),
            _ => None,
        };
        self.at(to);
    }

    fn at(&mut self, to: usize) {
        self.current = to;
        self.read.clear();
        if to > self.front {
            (self.front, self.opening_said) = (to, 0);
        }
        self.shown[to] = true;
    }

    /// Words just said. The slide they took the preacher to, when that is another.
    pub fn hear(&mut self, text: &str) -> Option<usize> {
        let before = self.current;
        if self.belief.is_empty() {
            return None;
        }
        for w in stems(text) {
            self.word(&w);
        }
        (self.current != before).then_some(self.current)
    }

    /// How near in meaning each slide is to what was just said (cosine), where that is known.
    pub fn meant(&mut self, near: &[Option<f32>]) {
        let mut known: Vec<f32> = near.iter().copied().flatten().collect();
        if known.is_empty() || near.len() != self.belief.len() || known.len() * 2 < near.len() {
            return;
        }
        known.sort_unstable_by(f32::total_cmp);
        let middle = known[known.len() / 2];
        for (b, near) in self.belief.iter_mut().zip(near) {
            if let Some(x) = near {
                *b *= (MEANING_COUNTS * (f64::from(x - middle) - MEANING_ABOVE)).clamp(-MEANING_AGAINST, MEANING_FOR).exp();
            }
        }
        let all: f64 = self.belief.iter().sum();
        self.belief.iter_mut().for_each(|b| *b /= all);
    }

    fn word(&mut self, w: &str) {
        self.clock += 1;
        self.drift();
        if self.own[self.current].iter().any(|own| own == w) {
            self.read.insert(w.to_string());
        }
        if self.places.contains_key(w) {
            self.weigh(w);
        }
        self.weigh_opening(w);
        let all: f64 = self.belief.iter().sum();
        self.belief.iter_mut().for_each(|b| *b /= all);
        if self.own.get(self.front + 1).is_some_and(|own| (1..=HEADING_WORDS).contains(&own.len())) {
            self.belief[self.front + 1] = self.belief[self.front + 1].max(HEADING_KEPT);
        }
        *self.times.entry(w.to_string()).or_default() += 1.0;
        self.lately.insert(w.to_string(), self.clock);
        self.decide();
    }

    /// Between two words the preacher may have gone on.
    fn drift(&mut self) {
        let n = self.belief.len();
        let mut next = vec![0.0; n];
        let (mut skipped, mut before) = (0.0, 0.0);
        let mut after: f64 = self.belief.iter().sum();
        for i in 0..n {
            let from_last = if i > 0 { self.belief[i - 1] } else { 0.0 };
            after -= self.belief[i];
            let back = if self.shown[i] { TO_BACK } else { 2.0 * TO_BACK };
            let gone = from_last * TO_NEXT + TO_AHEAD * (1.0 - AHEAD_FALLS) * skipped + TO_ANY_AHEAD * before + back * after / 3.0;
            next[i] = self.belief[i] * (1.0 - LEAVE) + LEAVE * gone;
            skipped = skipped * AHEAD_FALLS + from_last;
            before += self.belief[i];
        }
        if self.current < self.front {
            let back = LEAVE * RESUME * self.belief[self.current];
            next[self.front] += back * RESUME_AT_FRONT;
            if let Some(b) = next.get_mut(self.front + 1) {
                *b += back * (1.0 - RESUME_AT_FRONT);
            }
        }
        if let Some((_, place)) = self.visit.filter(|(slide, _)| *slide == self.current) {
            for (b, share) in next[place..].iter_mut().zip(VISIT_BACK_TO) {
                *b += LEAVE * VISIT_ENDS * self.belief[self.current] * share;
            }
        }
        self.belief = next;
    }

    /// How likely the word is said whatever slide is up.
    fn expected(&self, w: &str) -> f64 {
        let sermon = self.times.get(w).copied().unwrap_or(0.0);
        let mut p = (SPOKEN.times.get(w).copied().unwrap_or(0.0) + 0.5 + SERMON_WEIGHT * sermon) / (SPOKEN.all + SERMON_WEIGHT * self.clock as f64);
        if let Some(ago) = self.lately.get(w).map(|at| self.clock - at).filter(|ago| *ago < SAID_LATELY) {
            p += SAID_AGAIN * (1.0 - ago as f64 / SAID_LATELY as f64);
        }
        p.max(RAREST)
    }

    fn weigh(&mut self, w: &str) {
        let expected = self.expected(w);
        let everyday = STOP.contains(w);
        for (slide, at, line_len) in &self.places[w] {
            let read_on = self.last[*slide].filter(|(_, when)| self.clock - when <= RUN_WITHIN).and_then(|(k, _)| at.iter().find(|p| **p > k && **p - k <= RUN_GAP));
            self.last[*slide] = Some((*read_on.unwrap_or(&at[0]), self.clock));
            self.belief[*slide] *= match read_on {
                Some(_) => ((1.0 - READING_ON) + READING_ON * 0.5 / expected).min(if everyday { STOP_WORD_MOST } else { RUN_MOST }),
                None if everyday => 1.0,
                None => ((1.0 - FROM_SLIDE) + FROM_SLIDE / line_len / expected).min(WORD_MOST),
            };
        }
        if !everyday {
            self.lately.insert(w.to_string(), self.clock);
            self.weigh_lines(w);
        }
    }

    /// How often the word is said: in preaching at large, and this much of how often in this sermon.
    fn usual(&self, w: &str, sermon: f64) -> f64 {
        let at_large = (SPOKEN.times.get(w).copied().unwrap_or(0.0) + 0.5) / SPOKEN.all;
        (at_large + sermon * self.times.get(w).copied().unwrap_or(0.0) / (self.clock as f64 + 300.0)).max(RAREST)
    }

    /// Enough of a slide's own words were said lately for it to go up as the next (or the one after).
    fn enough_said(&self, slide: usize, needed: f64) -> bool {
        let own = &self.own[slide];
        let lately = own.iter().filter(|w| self.lately.get(*w).is_some_and(|at| self.clock - at <= OWN_WITHIN));
        let said: f64 = lately.map(|w| ((OWN_WORD_COMMON / self.usual(w, SERMON_IN_OWN)).ln() / OWN_WORD_RARE).clamp(0.0, 1.0)).sum();
        said >= needed.min(OWN_SHARE * own.len() as f64)
    }

    /// A short heading, said whole a word or two ago.
    fn heading_just_said(&self, slide: usize) -> bool {
        self.own[slide].len() <= HEADING_WORDS && self.lines.iter().any(|l| l.slide == slide && l.said.is_some_and(|at| self.clock - at <= HEADING_JUST_SAID))
    }

    /// A whole line of a slide said within a breath.
    fn weigh_lines(&mut self, w: &str) {
        for q in self.lines_with.get(w).into_iter().flatten() {
            let line = &self.lines[*q];
            let within = BREATH + 2 * line.words.len() as u64;
            if line.words.len() > LINE_WORDS || !line.words.iter().all(|x| self.lately.get(x).is_some_and(|at| self.clock - at <= within)) {
                continue;
            }
            if line.said.is_none_or(|at| self.clock - at > LINE_AGAIN) {
                let surprise: f64 = line.words.iter().map(|x| (LINE_WORD_EXPECTED / self.usual(x, SERMON_IN_LINE)).ln()).sum();
                if surprise > 0.0 {
                    self.belief[line.slide] *= (surprise * LINE_COUNTS).exp().min(LINE_MOST);
                }
            }
            self.lines[*q].said = Some(self.clock);
        }
    }

    /// The next slide's opening words, said one after the other.
    fn weigh_opening(&mut self, w: &str) {
        let next = self.front + 1;
        let Some(opening) = self.openings.get(next).filter(|o| o.len() == OPENING_WORDS && !o.iter().all(|w| STOP.contains(w))) else { return };
        if self.opens_alike[next] {
            return;
        }
        self.opening_said = if opening[self.opening_said] == w { self.opening_said + 1 } else { usize::from(opening[0] == w) };
        if self.opening_said == OPENING_WORDS {
            let read_out = self.read.len() as f64 >= READ_OUT * self.own[self.current].len() as f64;
            self.belief[next] *= if read_out { OPENING_AFTER_READ } else { OPENING_COUNTS };
            self.opened = read_out.then_some(self.clock);
            self.opening_said = 0;
        }
    }

    /// A jump on waits to see whether the sermon stays there. Not back, and not on from a slide already jumped to.
    fn waits(&mut self, to: usize) -> bool {
        let goes_on = self.visit.is_some_and(|(slide, _)| to > slide && to <= slide + 2);
        if to <= self.front + 2 || self.shown[to] || goes_on || self.belief[to] >= JUMP_AT_ONCE {
            return false;
        }
        let since = match self.waiting {
            Some((slide, since)) if slide == to && self.clock - since <= JUMP_FORGOTTEN => since,
            _ => self.clock,
        };
        self.waiting = Some((to, since));
        self.clock - since < JUMP_HOLDS
    }

    fn decide(&mut self) {
        let near = self.front + 1..=self.front + 2;
        let weight = |i: usize| if near.contains(&i) { self.belief[i] / NEAR_FIRST } else { self.belief[i] };
        let best = (0..self.belief.len()).fold(0, |a, b| if weight(b) > weight(a) { b } else { a });
        if self.shown[best] && best < self.current && self.current - best <= JUST_LEFT {
            return;
        }
        let (sure, own) = match best {
            i if self.shown[i] => (SURE_RETURN, 0.0),
            i if i == self.front + 1 && self.heading_just_said(i) => (SURE_HEADING, OWN_FOR_NEXT),
            i if i == self.front + 1 => (SURE_NEXT, OWN_FOR_NEXT),
            i if i == self.front + 2 => (SURE_AFTER_NEXT, OWN_FOR_AFTER_NEXT),
            _ => (SURE_JUMP, OWN_FOR_JUMP),
        };
        let read = self.opened == Some(self.clock) && best == self.front + 1;
        let certain = near.contains(&best) && self.belief[best] >= CERTAIN;
        if best != self.current && self.belief[best] >= sure && (read || certain || self.enough_said(best, own)) && !self.waits(best) {
            self.moved(best);
        }
    }
}
