//! Which slide is being spoken? The same detector engine that finds verses finds slides, from the playlists the page hands it.
//!
//! Two jobs, both moved here from the page (`src/slide_finder.js`, `src/content_lookup.js`) so the same audio gives the same
//! offers on every device and a recorded service replays to the same ones:
//!
//! - the **slide finder**: every slide of every deck (and every song title) is indexed by its own distinctive words, and a slide whose
//!   words are clearly being said, with a clear lead over the next, held for a moment, is found. Never more than once per two minutes.
//! - the **deck lookup**: the opening of a staged deck is heard, and the deck is brought up.
//!
//! Whether a found slide is only offered or put up by itself (the file's Auto-Deploy switch, the master switch, a verse just up, the cooldown)
//! is the page's business: the engine says what was found, and whether the file was armed.

use std::collections::{HashMap, HashSet};

use crate::songs::{key, tokenize_keys};

/// Two keys match if equal, or one is a prefix of the other and the shorter is at least 4 characters ("believ"/"believed").
fn key_match(a: &str, b: &str) -> bool {
    if a.is_empty() || b.is_empty() {
        return false;
    }
    if a == b {
        return true;
    }
    let (s, l) = if a.chars().count() <= b.chars().count() { (a, b) } else { (b, a) };
    s.chars().count() >= 4 && l.starts_with(s)
}

/// A slide, or a song's title, as the page hands it over.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct SlideEntry {
    /// The page's own name for this slide: sent back when it is found.
    pub key: String,
    /// The file's Auto-Deploy switch is on.
    #[serde(default)]
    pub auto: bool,
    /// A song or hymn, found by its title being said.
    #[serde(default)]
    pub song: bool,
    /// The deck or song the slide belongs to: the live one is not offered (it is followed, not found).
    #[serde(default)]
    pub item: String,
    pub text: String,
}

/// A staged deck, found by its opening being said.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct DeckEntry {
    pub id: String,
    pub opening: String,
}

/// A slide found.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct SlideOffer {
    pub key: String,
    /// Sent by itself only when it is the one armed slide that clearly won.
    pub auto: bool,
    /// Armed slides that could not be told apart are offered together.
    pub ambiguous: bool,
    pub confidence: f64,
}

/// A deck found by its opening.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct DeckFound {
    pub id: String,
    pub confidence: f64,
}

// ── the slide finder ────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug)]
pub struct FinderConfig {
    pub tail_words: usize,
    pub min_keys: usize,
    pub min_title_keys: usize,
    pub min_hits: usize,
    pub conf_match: f64,
    pub lead_margin: f64,
    pub sustain_ms: u64,
    pub miss_grace_ms: u64,
    pub repeat_ms: u64,
    /// The same for a slide whose file goes up by itself: the page may have had reason not to put it up the first time.
    pub repeat_armed_ms: u64,
    /// A run of a slide's words said in order also finds it (ENTRY_RUN_WORDS); off, only the share of its key words does
    /// (the page's original rule, which tests/slides_vs_node.rs holds the port to).
    pub read_runs: bool,
}

impl Default for FinderConfig {
    fn default() -> Self {
        FinderConfig { tail_words: 40, min_keys: 5, min_title_keys: 2, min_hits: 5, conf_match: 0.6, lead_margin: 1.5, sustain_ms: 1500, miss_grace_ms: 800, repeat_ms: 120_000, repeat_armed_ms: 10_000, read_runs: true }
    }
}

/// Words that say nothing about WHICH slide: function words, and what every sermon and song says anyway.
fn stop() -> &'static HashSet<String> {
    use std::sync::OnceLock;
    static STOP: OnceLock<HashSet<String>> = OnceLock::new();
    STOP.get_or_init(|| {
        ("the a an and or but of to in on at is are be am was were been i you he she it we they me my your his her our their us him them this that these those \
          with for as by from not no so do did does done have has had will would shall can could should may might must if then than there here what which who whom when where why how \
          all any some every one oh yeah now let lets just also very lord god jesus christ holy hallelujah hosanna amen")
            .split_whitespace()
            .map(|w| key(w, None))
            .collect()
    })
}

/// The distinctive words of a text, each once, in the order first said.
pub fn slide_keys(text: &str) -> Vec<String> {
    let stop = stop();
    let mut seen = HashSet::new();
    tokenize_keys(text, None).into_iter().filter(|k| k.chars().count() >= 3 && !stop.contains(k) && seen.insert(k.clone())).collect()
}

/// Every word of a text in order, for a stretch said word for word. A hyphen or slash parts words, so a slide's "end-time"
/// and the speech's "end time" are the same two words.
fn run_words(text: &str) -> Vec<String> {
    crate::engine::evidence::plain_tokens(&text.replace(['-', '–', '—', '/'], " "))
}

struct Indexed {
    key: String,
    auto: bool,
    song: bool,
    item: String,
    keys: Vec<String>,
    /// Every word of the slide, in order, for a stretch of it said word for word.
    words: Vec<String>,
}

/// A slide is also found when a stretch of it is said word for word, the deck follower's rule for skipping ahead
/// (engine/deck.rs `deck_by_content`), held to a higher bar for entering a deck from nothing (SLIDES_OUTPUT_FOUNDATIONS.md
/// rule 2). Sermon slides are paraphrased around and quoted in part, so the share of a slide's words in one sentence
/// (the finder's own rule) rarely reached 0.6: on 6 Dec 2026 (church PC) nothing was found all service.
/// Measured on four sermons and their decks (tests/slide_entry_eval.rs, 238 slides): the share rule alone found 5 with
/// 0 wrong; this run of 6 words (2 of them the slide's own) adds enough to find 52 with 5 wrong, the wrong ones mostly a
/// Bible verse read that sits on another slide of the deck. 5/2 found 62 with 8 wrong; 8/4 found 21 with none. Short
/// slides said whole (SHORT_SLIDE_KEYS) and the longest run winning among slides sharing an opening: 60 with 7 wrong.
/// Offered at once rather than after the 1.5 s hold: 124 with 16 wrong, the wrong ones a verse, point or title of the
/// deck said again at another moment.
const ENTRY_RUN_WORDS: usize = 6;
const ENTRY_RUN_OWN: usize = 2;
/// A slide with fewer key words than `min_keys` (a sermon point, "Generational groundbreakers") is kept from this many.
const SHORT_SLIDE_KEYS: usize = 2;

#[derive(Default)]
pub struct SlideFinder {
    cfg: FinderConfig,
    slides: Vec<Indexed>,
    by_key: HashMap<String, Vec<usize>>,
    exclude: HashSet<String>,
    offered_at: HashMap<String, u64>,
    best_key: Option<String>,
    best_since: u64,
    best_last_seen_at: u64,
}

impl SlideFinder {
    pub fn with_config(cfg: FinderConfig) -> SlideFinder {
        SlideFinder { cfg, ..Default::default() }
    }

    /// The slides to find, the live playlist's first. The same words in several places (a deck copied into two playlists) count
    /// once, where they come first.
    pub fn set_slides(&mut self, slides: &[SlideEntry]) {
        self.slides.clear();
        self.by_key.clear();
        let mut seen = HashSet::new();
        // Each file's slides, as a speaker would say them (slide_words.rs).
        let mut said_of: HashMap<usize, String> = HashMap::new();
        if self.cfg.read_runs {
            let mut files: HashMap<&str, Vec<usize>> = HashMap::new();
            for (i, s) in slides.iter().enumerate().filter(|(_, s)| !s.song) {
                files.entry(s.item.as_str()).or_default().push(i);
            }
            for at in files.into_values() {
                let texts: Vec<&str> = at.iter().map(|i| slides[*i].text.as_str()).collect();
                said_of.extend(at.iter().copied().zip(crate::slide_words::as_spoken(&texts)));
            }
        }
        for (i, s) in slides.iter().enumerate() {
            let text = said_of.get(&i).unwrap_or(&s.text);
            let keys = slide_keys(text);
            // A short slide (a sermon point) is kept too: it is found only when said whole (`ingest`).
            if keys.len() < if s.song { self.cfg.min_title_keys } else if self.cfg.read_runs { SHORT_SLIDE_KEYS } else { self.cfg.min_keys } {
                continue;
            }
            let words = run_words(text);
            let mut sig = keys.clone();
            sig.sort();
            if !seen.insert(sig.join(" ")) {
                continue;
            }
            let at = self.slides.len();
            for k in &keys {
                self.by_key.entry(k.clone()).or_default().push(at);
            }
            self.slides.push(Indexed { key: s.key.clone(), auto: s.auto, song: s.song, item: s.item.clone(), keys, words });
        }
    }

    /// Items whose slides are not offered (the deck that is live: the deck follower has it).
    pub fn set_exclude(&mut self, items: impl IntoIterator<Item = String>) {
        self.exclude = items.into_iter().collect();
    }

    pub fn reset(&mut self) {
        self.offered_at.clear();
        self.best_key = None;
    }

    pub fn ingest(&mut self, text: &str, now: u64) -> Vec<SlideOffer> {
        if self.slides.is_empty() {
            return Vec::new();
        }
        let mut heard = slide_keys(text);
        if heard.len() > self.cfg.tail_words {
            heard.drain(..heard.len() - self.cfg.tail_words);
        }
        if heard.is_empty() {
            return Vec::new();
        }
        // Only slides sharing at least two exact words with the speech are scored, in the order they were first shared.
        let mut order: Vec<usize> = Vec::new();
        let mut shared: HashMap<usize, u32> = HashMap::new();
        for k in &heard {
            for at in self.by_key.get(k).into_iter().flatten() {
                if !shared.contains_key(at) {
                    order.push(*at);
                }
                *shared.entry(*at).or_insert(0) += 1;
            }
        }
        let said = run_words(text);
        // (slide, words of it said in order, whether that is enough to find it, its share of key words heard, short)
        let mut seen = Vec::new();
        for at in order {
            if shared[&at] < 2 {
                continue;
            }
            let s = &self.slides[at];
            if self.exclude.contains(&s.item) {
                continue;
            }
            let hits = s.keys.iter().filter(|k| heard.iter().any(|h| key_match(h, k))).count();
            // A stretch of the slide said word for word finds it outright (a song's title is found by its words alone).
            let (run, own) = if s.song || !self.cfg.read_runs { (0, 0) } else { crate::engine::ranges::read_run(&said, &s.words) };
            let short = !s.song && s.keys.len() < self.cfg.min_keys;
            let read = run >= if short { s.words.len().min(ENTRY_RUN_WORDS) } else { ENTRY_RUN_WORDS } && own >= ENTRY_RUN_OWN;
            // A song's title must be heard whole; a slide needs enough of its own words, a short one all of them in order.
            if !read && (short || hits < if s.song { s.keys.len() } else { self.cfg.min_hits }) {
                continue;
            }
            seen.push((at, run, read, hits as f64 / s.keys.len() as f64, short));
        }
        // Slides sharing an opening (a hymn's verses, "Breathe on me, breath of God") are all read by it: the one read
        // furthest is found; the others count by their share of words, as any slide not read does.
        let longest = seen.iter().filter(|c| c.2).map(|c| c.1).max().unwrap_or(0);
        let (mut best, mut second): (Option<(usize, f64)>, Option<(usize, f64)>) = (None, None);
        let mut shorts = Vec::new();
        let mut reads = HashSet::new();
        for (at, run, read, share, short) in seen {
            let score = if read && run == longest { 1.0 } else { share };
            if read && run == longest {
                reads.insert(at);
            }
            if short {
                shorts.push((at, score));
                continue;
            }
            if best.map_or(true, |b| score > b.1) {
                second = best;
                best = Some((at, score));
            } else if second.map_or(true, |x| score > x.1) {
                second = Some((at, score));
            }
        }
        // A short slide said inside a longer one found here (a point that is also a line of it) is no rival to it.
        for (at, score) in shorts {
            if best.is_some_and(|b| self.slides[at].keys.iter().all(|k| self.slides[b.0].keys.contains(k))) {
                continue;
            }
            if best.map_or(true, |b| score > b.1) {
                second = best;
                best = Some((at, score));
            } else if second.map_or(true, |x| score > x.1) {
                second = Some((at, score));
            }
        }
        let second_score = second.map_or(0.0, |x| x.1);
        let clear = best.is_some_and(|b| b.1 >= self.cfg.conf_match && !(second_score > 0.0 && b.1 < second_score * self.cfg.lead_margin));
        // Armed slides that can't be told apart are offered together, not sent.
        let ambiguous = match (best, second) {
            (Some(b), Some(s)) => b.1 >= self.cfg.conf_match && !clear && (self.slides[b.0].auto || self.slides[s.0].auto),
            _ => false,
        };
        if !clear && !ambiguous {
            if self.best_key.is_some() && now.saturating_sub(self.best_last_seen_at) > self.cfg.miss_grace_ms {
                self.best_key = None;
            }
            return Vec::new();
        }
        let group: Vec<(usize, f64)> = if ambiguous { vec![best.unwrap(), second.unwrap()] } else { vec![best.unwrap()] };
        let group_key = group.iter().map(|g| self.slides[g.0].key.as_str()).collect::<Vec<_>>().join("|");
        // Words of a slide said in order are their own proof: offered at once, with no hold (a point said at the end of a
        // sentence is gone from the next one before the hold is over).
        let read = !ambiguous && best.is_some_and(|b| reads.contains(&b.0));
        if !read && self.best_key.as_deref() != Some(group_key.as_str()) {
            self.best_key = Some(group_key);
            self.best_since = now;
            self.best_last_seen_at = now;
            return Vec::new();
        }
        self.best_last_seen_at = now;
        if !read && now.saturating_sub(self.best_since) < self.cfg.sustain_ms {
            return Vec::new();
        }
        let fresh: Vec<(usize, f64)> = group
            .into_iter()
            .filter(|g| !self.offered_at.get(&self.slides[g.0].key).is_some_and(|last| now.saturating_sub(*last) < if self.slides[g.0].auto && !self.slides[g.0].song { self.cfg.repeat_armed_ms } else { self.cfg.repeat_ms }))
            .collect();
        if fresh.is_empty() {
            return Vec::new();
        }
        for g in &fresh {
            self.offered_at.insert(self.slides[g.0].key.clone(), now);
        }
        self.best_key = None;
        fresh.into_iter().map(|g| SlideOffer { key: self.slides[g.0].key.clone(), auto: self.slides[g.0].auto && !ambiguous, ambiguous, confidence: g.1 }).collect()
    }
}

// ── the deck lookup ─────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug)]
pub struct DeckConfig {
    pub tail_words: usize,
    pub conf_match: f64,
    pub lead_margin: f64,
    pub min_hits: usize,
    pub sustain_ms: u64,
    pub miss_grace_ms: u64,
    pub cooldown_ms: u64,
}

impl Default for DeckConfig {
    fn default() -> Self {
        DeckConfig { tail_words: 30, conf_match: 0.55, lead_margin: 1.5, min_hits: 4, sustain_ms: 1500, miss_grace_ms: 800, cooldown_ms: 20_000 }
    }
}

struct Candidate {
    id: String,
    keys: Vec<String>,
    unique: Vec<String>,
}

#[derive(Default)]
pub struct DeckLookup {
    cfg: DeckConfig,
    candidates: Vec<Candidate>,
    best_id: Option<String>,
    best_since: u64,
    best_last_seen_at: u64,
    last_fire_at: Option<u64>,
}

impl DeckLookup {
    pub fn set_candidates(&mut self, decks: &[DeckEntry]) {
        self.candidates = decks
            .iter()
            .map(|d| {
                let keys = tokenize_keys(&d.opening, None);
                let mut seen = HashSet::new();
                let unique = keys.iter().filter(|k| seen.insert((*k).clone())).cloned().collect();
                Candidate { id: d.id.clone(), keys, unique }
            })
            .filter(|c| c.keys.len() >= self.cfg.min_hits)
            .collect();
    }

    pub fn reset(&mut self) {
        self.best_id = None;
        self.last_fire_at = None;
    }

    pub fn ingest(&mut self, text: &str, now: u64) -> Option<DeckFound> {
        if self.candidates.is_empty() || self.last_fire_at.is_some_and(|t| now.saturating_sub(t) < self.cfg.cooldown_ms) {
            return None;
        }
        let mut keys = tokenize_keys(text, None);
        if keys.len() > self.cfg.tail_words {
            keys.drain(..keys.len() - self.cfg.tail_words);
        }
        if keys.is_empty() {
            return None;
        }
        let (mut best, mut second_score): (Option<(usize, f64)>, f64) = (None, 0.0);
        for (ci, c) in self.candidates.iter().enumerate() {
            let mut seen: HashSet<&str> = HashSet::new();
            for r in &keys {
                for k in &c.unique {
                    if seen.contains(k.as_str()) {
                        continue;
                    }
                    if key_match(r, k) {
                        seen.insert(k);
                        break;
                    }
                }
            }
            if seen.len() < self.cfg.min_hits {
                continue;
            }
            let score = seen.len() as f64 / c.keys.len().max(1) as f64;
            if best.map_or(true, |b| score > b.1) {
                if let Some(b) = best {
                    second_score = second_score.max(b.1);
                }
                best = Some((ci, score));
            } else {
                second_score = second_score.max(score);
            }
        }
        let Some((bi, bs)) = best.filter(|b| b.1 >= self.cfg.conf_match && !(second_score > 0.0 && b.1 < second_score * self.cfg.lead_margin)) else {
            if self.best_id.is_some() && now.saturating_sub(self.best_last_seen_at) > self.cfg.miss_grace_ms {
                self.best_id = None;
            }
            return None;
        };
        let id = self.candidates[bi].id.clone();
        if self.best_id.as_deref() != Some(id.as_str()) {
            self.best_id = Some(id);
            self.best_since = now;
            self.best_last_seen_at = now;
            return None; // seen it once: it needs to hold before it is trusted
        }
        self.best_last_seen_at = now;
        if now.saturating_sub(self.best_since) < self.cfg.sustain_ms {
            return None;
        }
        self.last_fire_at = Some(now);
        self.best_id = None;
        Some(DeckFound { id, confidence: bs })
    }
}

// ── what the engine holds ───────────────────────────────────────────────────────────────────────

/// The slide finder and the deck lookup, which the page switches on and off with its auto-follow switch.
#[derive(Default)]
pub struct Slides {
    on: bool,
    entries: Vec<SlideEntry>,
    deck_entries: Vec<DeckEntry>,
    exclude: Vec<String>,
    finder: SlideFinder,
    decks: DeckLookup,
    /// The end of the last finished sentence, and when: a slide's words are often split between two.
    before: String,
    before_at: u64,
}

/// How much of the last sentence is heard with the next one, and for how long after it.
const BEFORE_WORDS: usize = 12;
const BEFORE_MS: u64 = 6_000;

impl Slides {
    pub fn set(&mut self, slides: Vec<SlideEntry>, decks: Vec<DeckEntry>, exclude: Vec<String>) {
        self.finder.set_slides(&slides);
        self.finder.set_exclude(exclude.clone());
        self.decks.set_candidates(&decks);
        self.entries = slides;
        self.deck_entries = decks;
        self.exclude = exclude;
    }
    pub fn set_on(&mut self, on: bool) {
        self.on = on;
    }
    pub fn reset(&mut self) {
        self.finder.reset();
        self.decks.reset();
        self.before.clear();
    }
    /// The same slides and switch with nothing heard yet (a new service, or an engine started again).
    pub fn fresh(&self) -> Slides {
        let mut s = Slides::default();
        s.on = self.on;
        s.set(self.entries.clone(), self.deck_entries.clone(), self.exclude.clone());
        s
    }
    pub fn hear(&mut self, text: &str, is_final: bool, now: u64) -> Option<SlideHeard> {
        if !self.on {
            return None;
        }
        let said = if now.saturating_sub(self.before_at) < BEFORE_MS { format!("{} {text}", self.before) } else { text.to_string() };
        if is_final && !text.trim().is_empty() {
            let words: Vec<&str> = said.split_whitespace().collect();
            self.before = words[words.len().saturating_sub(BEFORE_WORDS)..].join(" ");
            self.before_at = now;
        }
        let deck = self.decks.ingest(&said, now);
        let slides = self.finder.ingest(&said, now);
        (deck.is_some() || !slides.is_empty()).then_some(SlideHeard { deck, slides })
    }
}

/// What speech said about slides: a staged deck whose opening was heard, and slides found.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct SlideHeard {
    pub deck: Option<DeckFound>,
    pub slides: Vec<SlideOffer>,
}
