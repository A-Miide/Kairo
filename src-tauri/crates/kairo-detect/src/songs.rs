//! Which song is being sung? The same detector engine that finds verses finds songs.
//!
//! The matching is the one the page used to do on its own (`src/song_identify.js`, `src/song_pack.js`), moved here so that the
//! same audio gives the same songs on every device and a recorded service replays to the same offers:
//!
//! - every lyric line becomes character 3-grams of its space-free text (2-grams for Chinese, Japanese, Thai and the like), so a
//!   misheard word costs little and any script works;
//! - grams are weighted by how rare they are across all the lines, and the last few heard words are scored (Dice) against the
//!   lines they share grams with;
//! - one line that fits is a hint; two different lines of one song heard within a minute, or one long line matched well, is
//!   a match; a line sung over and over adds little.
//!
//! Two indexes feed the one scorer: the church's own songs (held in full) and the worship pack (thousands of songs, held as
//! hashed gram samples with no lyric text, see `docs/WORSHIP_PACK.md`). The offer rules (the singing gate, once per song for
//! a few minutes, a held song never offered from the pack) are here too; where an offer goes (a slide, the library, the
//! playlist) is the page's business.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use regex::Regex;
use unicode_normalization::UnicodeNormalization;

// ── words ───────────────────────────────────────────────────────────────────────────────────────

fn is_mark(c: char) -> bool {
    matches!(c as u32,
        0x0300..=0x036F | 0x1AB0..=0x1AFF | 0x1DC0..=0x1DFF | 0x20D0..=0x20FF | 0xFE20..=0xFE2F
        | 0x0E31 | 0x0E34..=0x0E3A | 0x0E47..=0x0E4E | 0x0EB1 | 0x0EB4..=0x0EBC | 0x0EC8..=0x0ECD
        | 0x0900..=0x0903 | 0x093A..=0x094F | 0x0951..=0x0957 | 0x0962..=0x0963)
}

/// Scripts written without spaces between words: one character per token.
fn is_char_script(c: char) -> bool {
    matches!(c as u32,
        0x4E00..=0x9FFF | 0x3400..=0x4DBF | 0x20000..=0x2A6DF | 0xF900..=0xFAFF
        | 0x3040..=0x309F | 0x30A0..=0x30FF | 0x31F0..=0x31FF
        | 0x0E00..=0x0E7F | 0x0E80..=0x0EFF | 0x1780..=0x17FF | 0x1000..=0x109F)
}

fn fold(c: char) -> Option<&'static str> {
    Some(match c {
        'ɓ' => "b", 'ɗ' => "d", 'ƙ' => "k", 'ß' => "ss", 'æ' => "ae", 'œ' => "oe", 'ø' => "o",
        'đ' => "d", 'ł' => "l", 'ı' => "i", 'ɛ' => "e", 'ɔ' => "o", 'ŋ' => "ng",
        _ => return None,
    })
}

/// Language-neutral word normal form.
fn norm(w: &str) -> String {
    let mut out = String::new();
    for c in w.nfd().filter(|c| !is_mark(*c)) {
        for l in c.to_lowercase() {
            match fold(l) {
                Some(f) => out.push_str(f),
                None => out.push(l),
            }
        }
    }
    out.retain(|c| c.is_alphanumeric());
    out
}

/// Common sung-worship / speech-engine confusions folded so "thee"/"the" and "o"/"oh" don't cost a match. English only.
fn stt_swap(w: &str) -> &str {
    match w {
        "thee" | "thou" | "thy" | "thine" => "the",
        "ye" => "you",
        "o" | "ah" => "oh",
        "tis" => "itis",
        "twas" => "itwas",
        "ere" => "before",
        "unto" => "to",
        "upon" => "on",
        "art" => "are",
        "hath" => "has",
        "doth" => "does",
        "gonna" => "goingto",
        "wanna" => "wantto",
        _ => w,
    }
}

fn english_rules(w: &str) -> String {
    let w = stt_swap(w);
    let mut s = String::with_capacity(w.len());
    let mut prev: Option<char> = None;
    for c in w.chars() {
        if prev != Some(c) {
            s.push(c);
        }
        prev = Some(c);
    }
    let mut s = s.replace("ph", "f").replace("wr", "r").replace("kn", "n").replace("gh", "");
    if let Some(t) = s.strip_suffix("ing") {
        s = format!("{t}in");
    }
    if s.chars().count() > 3 && s.ends_with('e') {
        s.pop();
    }
    s
}

/// The word as the matcher sees it: English rules unless another language is named.
pub fn key(raw: &str, lang: Option<&str>) -> String {
    let w = norm(raw);
    if w.is_empty() {
        return w;
    }
    match lang {
        Some(l) if l != "en" => w,
        _ => english_rules(&w),
    }
}

fn split_words(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for piece in text.split_whitespace() {
        if !piece.chars().any(is_char_script) {
            out.push(piece.to_string());
            continue;
        }
        let mut buf = String::new();
        for ch in piece.chars() {
            if is_char_script(ch) {
                if !buf.is_empty() {
                    out.push(std::mem::take(&mut buf));
                }
                out.push(ch.to_string());
            } else {
                buf.push(ch);
            }
        }
        if !buf.is_empty() {
            out.push(buf);
        }
    }
    out
}

pub fn tokenize_keys(text: &str, lang: Option<&str>) -> Vec<String> {
    split_words(text).iter().map(|w| key(w, lang)).filter(|k| !k.is_empty()).collect()
}

/// The text with no accents or tone marks on its letters.
fn without_marks(t: &str) -> String {
    if t.is_ascii() { t.to_string() } else { t.nfd().filter(|c| !is_mark(*c)).collect() }
}

// ── titles ──────────────────────────────────────────────────────────────────────────────────────

/// A title with what marks a variant taken off, so "Mercy Said No (Dedicated To Ronald)", "CeCe Winans: Mercy Said No" and
/// "Mercy Said No [Trax]" are one song. No marks on the letters: "Comblé" is found by "comble", "Olúwatóṣìn" by "oluwatosin".
pub fn norm_title(t: &str) -> String {
    use std::sync::OnceLock;
    static RES: OnceLock<[Regex; 5]> = OnceLock::new();
    let r = RES.get_or_init(|| {
        [
            Regex::new(r"\(.*?\)|\[.*?\]").unwrap(),
            Regex::new(r"^[^:]{2,40}:\s+").unwrap(),
            Regex::new(r"\b(feat|ft)\.?\s.*$").unwrap(),
            Regex::new(r"[-–]\s*(live|lyrics?|remix|radio edit|instrumental|trax|acoustic)\b.*$").unwrap(),
            Regex::new(r"[^\p{L}\p{N}]+").unwrap(),
        ]
    });
    let s = without_marks(t).to_lowercase();
    let s = r[0].replace_all(&s, " ");
    let s = r[1].replace(&s, "");
    let s = r[2].replace(&s, " ");
    let s = r[3].replace(&s, " ");
    r[4].replace_all(&s, " ").trim().to_string()
}

// ── the songs the page hands over ───────────────────────────────────────────────────────────────

/// A song of the church's own, as the page holds it: its lines in order.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct SongEntry {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub author: String,
    /// Forces the language ("en" or anything else); absent means English rules.
    #[serde(default)]
    pub lang: Option<String>,
    pub lines: Vec<String>,
}

pub(crate) struct LineKeys {
    pub(crate) text: String,
    pub(crate) s: String,
    pub(crate) words: usize,
}

/// The lines of a song as the matcher sees them: space-free keys, one entry per distinct text.
pub(crate) fn song_lines(lines: &[String], lang: Option<&str>) -> Vec<LineKeys> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in lines {
        for part in raw.split('\n').filter(|p| !p.is_empty()) {
            let toks = tokenize_keys(part, lang);
            let s: String = toks.concat();
            if s.chars().count() < 6 || !seen.insert(s.clone()) {
                continue;
            }
            out.push(LineKeys { text: part.trim().to_string(), s, words: toks.len() });
        }
    }
    out
}

// ── the scorer ──────────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Debug)]
pub struct Config {
    pub window_words: usize,
    pub min_window_chars: usize,
    pub min_line_score: f64,
    pub min_line_mass: f64,
    pub memory_ms: u64,
    pub repeat_credit: f64,
    pub solo_words: usize,
    pub solo_score: f64,
    pub match_score: f64,
    pub lead: f64,
    pub max_offers: usize,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            window_words: 12,
            min_window_chars: 14,
            min_line_score: 0.35,
            min_line_mass: 2.5,
            memory_ms: 60_000,
            repeat_credit: 0.25,
            solo_words: 8,
            solo_score: 0.75,
            match_score: 0.62,
            lead: 0.15,
            max_offers: 3,
        }
    }
}

#[derive(Clone, Debug)]
struct Scored {
    li: usize,
    score: f64,
}

/// What an index must say about its lines.
trait Index {
    fn score_window(&self, window: &[String], cfg: &Config) -> Vec<Scored>;
    fn line_song(&self, li: usize) -> usize;
    fn line_words(&self, li: usize) -> usize;
    fn line_text(&self, li: usize) -> &str;
    fn song_title(&self, si: usize) -> &str;
    fn song_author(&self, si: usize) -> &str;
    fn song_id(&self, si: usize) -> &str;
    /// Songs holding these words anywhere, in any order: `(song, share of the words' letter-runs by rarity)`, share at least `min`.
    fn anywhere(&self, keys: &[String], min: f64) -> Vec<(usize, f64)>;
    /// The songs these words fit best, best first: `(song, its line that fits best, how well)`. See `line_fit`.
    fn fits(&self, keys: &[String]) -> Vec<(usize, usize, f64)>;
}

/// How well a line fits the words heard: the letter-runs they share (by rarity), counted less the more either says that the
/// other doesn't. So a long, unusual line heard well counts for more than a common phrase heard perfectly. Nothing when the line
/// holds too little of what was heard.
pub(crate) fn line_fit(shared: f64, heard: f64, line: f64) -> Option<f64> {
    (shared >= SUGGEST_SHARE * heard).then(|| shared * 2.0 * shared / (heard + line))
}

/// Each song once, by its best line, best first.
pub(crate) fn best_fits(lines: impl Iterator<Item = (usize, usize, f64)>) -> Vec<(usize, usize, f64)> {
    let mut best: HashMap<usize, (usize, f64)> = HashMap::new();
    for (si, li, fit) in lines {
        let b = best.entry(si).or_insert((li, fit));
        if fit > b.1 || (fit == b.1 && li < b.0) {
            *b = (li, fit);
        }
    }
    let mut out: Vec<(usize, usize, f64)> = best.into_iter().map(|(si, (li, fit))| (si, li, fit)).collect();
    out.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
    out.truncate(SUGGEST_LOOK);
    out
}

#[derive(Clone, Debug, PartialEq)]
pub struct Match {
    pub id: String,
    pub title: String,
    pub author: String,
    pub score: f64,
    /// Different lines of the song heard.
    pub lines: usize,
    /// The best-matching line (empty for the pack, which keeps no text).
    pub line: String,
    /// Every recording of this song that fits what was heard, the best first (this one among them): the same song under
    /// one title by several artists ("Waymaker", Sinach; "Way Maker", Leeland), for the church to choose from.
    pub versions: Vec<Version>,
}

/// One recording of a song: the copy to add when it is chosen.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Version {
    pub id: String,
    pub title: String,
    pub author: String,
}

/// A title as one song's name, whatever its spacing, punctuation and accents: "Waymaker" and "Way Maker" are one song, and so are
/// "Olúwa O Tóbi" and "Oluwa O Tobi".
pub fn song_key(title: &str) -> String {
    norm_title(title).replace(' ', "")
}

struct Evidence {
    score: f64,
    at: u64,
    seen: u32,
}

struct Scorer<I: Index> {
    cfg: Config,
    index: Arc<I>,
    evidence: HashMap<usize, HashMap<usize, Evidence>>,
    heard: Vec<String>,
}

impl<I: Index> Scorer<I> {
    fn new(index: Arc<I>, cfg: Config) -> Self {
        Scorer { cfg, index, evidence: HashMap::new(), heard: Vec::new() }
    }

    /// The same index with nothing heard yet.
    fn fresh(&self) -> Self {
        Scorer::new(self.index.clone(), self.cfg.clone())
    }

    /// Feed the words just heard (a final); returns the songs that now look right, best first.
    fn feed(&mut self, text: &str, now: u64) -> Vec<Match> {
        let keys = tokenize_keys(text, None);
        self.heard.extend(keys);
        let n = self.heard.len();
        if n > 60 {
            self.heard.drain(..n - 60);
        }
        let from = self.heard.len().saturating_sub(self.cfg.window_words);
        let win = &self.heard[from..];
        // One line per song per hearing: a phrase that fits two lines of one hymn ("Jesus Christ") is one piece of evidence.
        let mut best_per_song: Vec<(usize, Scored)> = Vec::new();
        for m in self.index.score_window(win, &self.cfg) {
            let si = self.index.line_song(m.li);
            if !best_per_song.iter().any(|(s, _)| *s == si) {
                best_per_song.push((si, m));
            }
        }
        for (si, m) in best_per_song {
            let by_line = self.evidence.entry(si).or_default();
            match by_line.get_mut(&m.li) {
                None => {
                    by_line.insert(m.li, Evidence { score: m.score, at: now, seen: 1 });
                }
                Some(prev) => {
                    prev.score = prev.score.max(m.score);
                    prev.at = now;
                    prev.seen += 1;
                }
            }
        }
        self.matches(now)
    }

    fn matches(&mut self, now: u64) -> Vec<Match> {
        struct Ranked {
            si: usize,
            score: f64,
            lines: usize,
            line: usize,
            title: String,
            n: String,
        }
        let cfg = self.cfg.clone();
        let mut ranked: Vec<Ranked> = Vec::new();
        self.evidence.retain(|_, by_line| {
            by_line.retain(|_, e| now.saturating_sub(e.at) <= cfg.memory_ms);
            !by_line.is_empty()
        });
        for (&si, by_line) in &self.evidence {
            let mut live: Vec<(usize, f64, u32)> = by_line.iter().map(|(li, e)| (*li, e.score, e.seen)).collect();
            // best first; ties by line index so the result does not depend on hash order
            live.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
            // The best line counts whole; every other distinct line adds, a line heard again adds a little.
            let mut total = 0.0;
            for (i, x) in live.iter().take(4).enumerate() {
                total += (if i == 0 { 1.0 } else { 0.8 }) * x.1 * (1.0 + if x.2 > 1 { cfg.repeat_credit } else { 0.0 });
            }
            let best = live[0];
            // Two different lines of one song, or one long line matched well. A short phrase alone is everyday speech.
            let solo = self.index.line_words(best.0) >= cfg.solo_words && best.1 >= cfg.solo_score;
            if live.len() < 2 && !solo {
                continue;
            }
            let title = self.index.song_title(si).to_string();
            let n = norm_title(&title);
            ranked.push(Ranked { si, score: total, lines: live.len(), line: best.0, title, n });
        }
        ranked.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal).then(a.si.cmp(&b.si)));
        let joined = |t: &str| t.replace(' ', "");
        let same = |a: &str, b: &str| joined(a) == joined(b) || a.starts_with(&format!("{b} ")) || b.starts_with(&format!("{a} "));
        // Offers: (ranked index, title shown, normalised title, the other recordings)
        let mut out: Vec<(usize, String, String, Vec<usize>)> = Vec::new();
        for (i, r) in ranked.iter().enumerate() {
            if r.score < cfg.match_score {
                break;
            }
            // The same song under two titles or by several artists: one card, from the best-scoring copy, named by the shortest
            // title, the others its versions.
            if let Some(dup) = out.iter_mut().find(|o| same(&o.2, &r.n)) {
                if r.n.len() < dup.2.len() {
                    dup.1 = r.title.clone();
                    dup.2 = r.n.clone();
                }
                dup.3.push(i);
                continue;
            }
            if out.len() >= cfg.max_offers {
                continue;
            }
            // Songs sharing their words (a hymn in two collections) are alternatives; a clear leader stands alone.
            if i > 0 && ranked[0].score - r.score > cfg.lead {
                continue;
            }
            out.push((i, r.title.clone(), r.n.clone(), Vec::new()));
        }
        let version = |si: usize| Version { id: self.index.song_id(si).to_string(), title: self.index.song_title(si).to_string(), author: self.index.song_author(si).to_string() };
        out.into_iter()
            .map(|(i, title, _, others)| {
                let r = &ranked[i];
                Match {
                    id: self.index.song_id(r.si).to_string(),
                    title,
                    author: self.index.song_author(r.si).to_string(),
                    score: r.score,
                    lines: r.lines,
                    line: self.index.line_text(r.line).to_string(),
                    versions: std::iter::once(r.si).chain(others.into_iter().map(|o| ranked[o].si)).map(version).collect(),
                }
            })
            .collect()
    }

    fn reset(&mut self) {
        self.evidence.clear();
        self.heard.clear();
    }
}

// ── the church's own songs: held in full ────────────────────────────────────────────────────────

struct LibLine {
    song: usize,
    text: String,
    words: usize,
    total: f64,
}

struct Library {
    songs: Vec<SongEntry>,
    lines: Vec<LibLine>,
    weights: HashMap<String, f64>,
    inv: HashMap<String, Vec<usize>>,
}

fn grams(s: &str, n: usize) -> HashSet<String> {
    let c: Vec<char> = s.chars().collect();
    let mut out = HashSet::new();
    if c.is_empty() {
        return out;
    }
    if c.len() <= n {
        out.insert(s.to_string());
        return out;
    }
    for i in 0..=c.len() - n {
        out.insert(c[i..i + n].iter().collect());
    }
    out
}

pub(crate) fn gram_n(s: &str) -> usize {
    if s.chars().any(is_char_script) {
        2
    } else {
        3
    }
}

impl Library {
    fn build(songs: Vec<SongEntry>) -> Library {
        let mut kept = Vec::new();
        let mut lines = Vec::new();
        let mut gsets: Vec<HashSet<String>> = Vec::new();
        let mut df: HashMap<String, usize> = HashMap::new();
        let mut inv: HashMap<String, Vec<usize>> = HashMap::new();
        for song in songs {
            if song.id.is_empty() {
                continue;
            }
            let si = kept.len();
            for l in song_lines(&song.lines, song.lang.as_deref()) {
                let n = gram_n(&l.s);
                let g = grams(&l.s, n);
                let li = lines.len();
                for gr in &g {
                    *df.entry(gr.clone()).or_insert(0) += 1;
                    inv.entry(gr.clone()).or_default().push(li);
                }
                lines.push(LibLine { song: si, text: l.text, words: l.words, total: 0.0 });
                gsets.push(g);
            }
            kept.push(song);
        }
        let big_n = lines.len().max(2) as f64;
        let log_n = (1.0 + big_n).ln();
        let weights: HashMap<String, f64> = df.iter().map(|(g, d)| (g.clone(), (1.0 + big_n / *d as f64).ln() / log_n)).collect();
        for (li, g) in gsets.iter().enumerate() {
            lines[li].total = g.iter().map(|x| weights[x]).sum();
        }
        Library { songs: kept, lines, weights, inv }
    }
}

impl Index for Library {
    fn score_window(&self, window: &[String], cfg: &Config) -> Vec<Scored> {
        let s: String = window.concat();
        if s.chars().count() < cfg.min_window_chars {
            return Vec::new();
        }
        let wg = grams(&s, gram_n(&s));
        let mut w = 0.0;
        let mut hit: HashMap<usize, f64> = HashMap::new();
        for g in &wg {
            let Some(wt) = self.weights.get(g) else { continue };
            w += wt;
            for li in &self.inv[g] {
                *hit.entry(*li).or_insert(0.0) += wt;
            }
        }
        if w <= 0.0 {
            return Vec::new();
        }
        let mut out: Vec<(Scored, f64)> = hit
            .into_iter()
            .filter_map(|(li, i)| {
                let l = &self.lines[li];
                let score = (2.0 * i) / (w + l.total);
                (score >= cfg.min_line_score && i >= cfg.min_line_mass).then_some((Scored { li, score }, i))
            })
            .collect();
        out.sort_by(|a, b| b.0.score.partial_cmp(&a.0.score).unwrap_or(std::cmp::Ordering::Equal).then(a.0.li.cmp(&b.0.li)));
        out.into_iter().take(12).map(|(s, _)| s).collect()
    }
    fn line_song(&self, li: usize) -> usize {
        self.lines[li].song
    }
    fn line_words(&self, li: usize) -> usize {
        self.lines[li].words
    }
    fn line_text(&self, li: usize) -> &str {
        &self.lines[li].text
    }
    fn song_title(&self, si: usize) -> &str {
        &self.songs[si].title
    }
    fn song_author(&self, si: usize) -> &str {
        &self.songs[si].author
    }
    fn song_id(&self, si: usize) -> &str {
        &self.songs[si].id
    }
    fn anywhere(&self, keys: &[String], min: f64) -> Vec<(usize, f64)> {
        // As the pack does it (Pack::held_anywhere), with the library's own letter-runs.
        let mut total = 0.0f64;
        let mut per_song: HashMap<usize, f64> = HashMap::new();
        let mut seen: HashSet<String> = HashSet::new();
        for k in keys {
            if k.chars().count() < 3 {
                continue;
            }
            for g in grams(k, gram_n(k)) {
                if !seen.insert(g.clone()) {
                    continue;
                }
                let Some(wt) = self.weights.get(&g) else {
                    total += 1.0;
                    continue;
                };
                total += wt;
                let songs: HashSet<usize> = self.inv[&g].iter().map(|li| self.lines[*li].song).collect();
                for si in songs {
                    *per_song.entry(si).or_insert(0.0) += wt;
                }
            }
        }
        if total <= 0.0 {
            return Vec::new();
        }
        let mut out: Vec<(usize, f64)> = per_song.into_iter().map(|(si, w)| (si, w / total)).filter(|(_, c)| *c >= min).collect();
        out.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
        out
    }
    fn fits(&self, keys: &[String]) -> Vec<(usize, usize, f64)> {
        let s = keys.concat();
        let mut heard = 0.0;
        let mut shared: HashMap<usize, f64> = HashMap::new();
        for g in &grams(&s, gram_n(&s)) {
            let Some(wt) = self.weights.get(g) else { continue };
            heard += wt;
            for li in &self.inv[g] {
                *shared.entry(*li).or_insert(0.0) += wt;
            }
        }
        best_fits(shared.into_iter().filter_map(|(li, w)| Some((self.lines[li].song, li, line_fit(w, heard, self.lines[li].total)?))))
    }
}

// ── the worship pack: thousands of songs, no lyric text ─────────────────────────────────────────

/// The pack's song table entry.
#[derive(Clone, Debug, PartialEq, serde::Deserialize)]
pub struct PackSong {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub author: String,
    /// How many recordings of it the lyrics database holds: how well known it is.
    #[serde(default, rename = "n")]
    pub known: Option<u32>,
}

#[derive(serde::Deserialize)]
struct PackHead {
    version: u32,
    sample: u32,
    songs: Vec<PackSong>,
    lines: usize,
    grams: usize,
    #[serde(rename = "listBytes")]
    list_bytes: usize,
}

pub const PACK_VERSION: u32 = 2;

/// A parsed worship pack (see `src/song_pack.js` for the format and `docs/WORSHIP_PACK.md`).
pub struct Pack {
    sample: u32,
    songs: Vec<PackSong>,
    hashes: Vec<u32>,
    weights: Vec<f32>,
    held_by: LineLists,
    line_song: Vec<u32>,
    line_total: Vec<f32>,
    line_words: Vec<u8>,
    /// Some of each song's grams (places in `hashes`, in order), to tell recordings of one song from other songs (`same_words`).
    words_of: Vec<u16>,
    words_from: Vec<u32>,
    room: std::sync::Mutex<Room>,
}

/// The lines that hold each gram, in order. Each line is kept as the step from the one before, in as few bytes as that needs: the
/// 43 million of a 71,000-song pack are 56 MB this way and 172 MB as numbers.
#[derive(Default)]
struct LineLists {
    bytes: Vec<u8>,
    /// Where each gram's lines end in `bytes`.
    ends: Vec<u32>,
}

impl LineLists {
    /// The next gram's lines, in order.
    fn push(&mut self, lines: impl IntoIterator<Item = u32>) {
        let mut before = 0;
        for li in lines {
            let mut step = li - before;
            before = li;
            while step > 127 {
                self.bytes.push(step as u8 | 128);
                step >>= 7;
            }
            self.bytes.push(step as u8);
        }
        self.ends.push(self.bytes.len() as u32);
    }
    fn of(&self, gram: usize) -> Lines<'_> {
        let from = if gram == 0 { 0 } else { self.ends[gram - 1] };
        Lines { bytes: self.bytes[from as usize..self.ends[gram] as usize].iter(), at: 0 }
    }
}

struct Lines<'a> {
    bytes: std::slice::Iter<'a, u8>,
    at: u32,
}

impl Iterator for Lines<'_> {
    type Item = u32;
    fn next(&mut self) -> Option<u32> {
        let mut b = *self.bytes.next()?;
        let (mut step, mut shift) = (u32::from(b & 127), 7);
        while b > 127 {
            b = *self.bytes.next()?;
            step |= u32::from(b & 127) << shift;
            shift += 7;
        }
        self.at += step;
        Some(self.at)
    }
}

/// Room for one sum per line (or per song), kept between finals: adding up the pack's lists this way is several times faster
/// than in a hash map, and nothing is allocated while listening.
#[derive(Default)]
struct Room {
    /// All zeros when not in use.
    sums: Vec<f32>,
    /// The places in `sums` that were added to.
    touched: Vec<u32>,
}

impl Room {
    fn ready(&mut self, places: usize) {
        self.sums.resize(places, 0.0);
        self.touched.clear();
    }
    fn add(&mut self, at: u32, weight: f32) {
        let sum = &mut self.sums[at as usize];
        if *sum == 0.0 {
            self.touched.push(at);
        }
        *sum += weight;
    }
    /// What was added up, place by place, leaving the room empty.
    fn take(&mut self) -> impl Iterator<Item = (usize, f64)> + '_ {
        let sums = &mut self.sums;
        self.touched.iter().map(move |&at| (at as usize, std::mem::take(&mut sums[at as usize]) as f64))
    }
}

/// A pack shared between the detection thread and whoever loaded it.
#[derive(Clone)]
pub struct PackHandle(pub Arc<Pack>);

impl std::fmt::Debug for PackHandle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "PackHandle({} songs)", self.0.songs.len())
    }
}
impl PartialEq for PackHandle {
    fn eq(&self, o: &Self) -> bool {
        Arc::ptr_eq(&self.0, &o.0)
    }
}
impl Default for PackHandle {
    fn default() -> Self {
        PackHandle(Arc::new(Pack::empty()))
    }
}

fn fnv1a(g: &str) -> u32 {
    let mut h: u32 = 0x811c9dc5;
    for u in g.encode_utf16() {
        h ^= u as u32;
        h = h.wrapping_mul(0x01000193);
    }
    h
}

/// In order, so that adding up their weights gives the same sum every time and equal songs keep their places.
pub(crate) fn gram_hashes(s: &str, n: usize, sample: u32) -> BTreeSet<u32> {
    let c: Vec<char> = s.chars().collect();
    let mut out = BTreeSet::new();
    if c.is_empty() {
        return out;
    }
    if c.len() <= n {
        let h = fnv1a(s);
        if h % sample == 0 {
            out.insert(h);
        }
        return out;
    }
    for i in 0..=c.len() - n {
        let g: String = c[i..i + n].iter().collect();
        let h = fnv1a(&g);
        if h % sample == 0 {
            out.insert(h);
        }
    }
    out
}

/// The artists in a credit line, each by itself: "Maverick City Music, Chandler Moore (feat. Naomi Raine)".
fn credited(author: &str) -> Vec<String> {
    use std::sync::OnceLock;
    static SPLIT: OnceLock<Regex> = OnceLock::new();
    let split = SPLIT.get_or_init(|| Regex::new(r"(?i)[,&/;•+()\[\]]|\b(?:feat|ft)\b\.?|\b(?:featuring|with|and|x|y)\b").unwrap());
    let mut out = vec![artist_key(author)];
    out.extend(split.split(author).map(artist_key));
    out.retain(|a| !a.is_empty());
    out.sort();
    out.dedup();
    out
}
fn artist_key(name: &str) -> String {
    without_marks(name).to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}
/// A credit line with an artist of data/not_worship_artists.txt on it: never suggested, however churchly the words.
fn not_worship(author: &str) -> bool {
    use std::sync::OnceLock;
    static NAMES: OnceLock<HashSet<String>> = OnceLock::new();
    let names = NAMES.get_or_init(|| include_str!("../data/not_worship_artists.txt").lines().filter(|l| !l.starts_with('#')).map(artist_key).filter(|a| !a.is_empty()).collect());
    credited(author).iter().any(|a| names.contains(a))
}
/// Songs in the pack that make an artist one the pack knows as a worship artist.
const KNOWN_ARTIST_SONGS: usize = 3;

/// One gram in this many is kept for each song: about 22 MB for 72,000 songs. Chosen by the gram itself: taken by its place in the
/// pack, 332 songs added to 71,000 changed which were kept for every song, and so which songs were named (24 Dec 2026).
const SAME_WORDS_EVERY: usize = 2;
/// Two songs sharing this much of the shorter one's grams, by rarity, are one song. Of 832 pairs suggested together on the test
/// songs, 20 were one song: this finds 17, and joins no two different songs (22 Dec 2026).
const SAME_WORDS: f32 = 0.75;
/// Songs with fewer grams kept than this are too short to compare.
const SAME_WORDS_FEWEST: usize = 24;

fn kept_gram(hash: u32) -> bool {
    hash % SAME_WORDS_EVERY as u32 == 0
}

/// `Pack::words_of` and where each song's part of it begins.
fn some_words(songs: usize, hashes: &[u32], held_by: &LineLists, line_song: &[u32]) -> (Vec<u16>, Vec<u32>) {
    let each = |f: &mut dyn FnMut(usize, u16)| {
        for g in (0..hashes.len().min(u16::MAX as usize)).filter(|g| kept_gram(hashes[*g])) {
            // A song's lines stand together, so its repeats in a list do too.
            let mut last = u32::MAX;
            for li in held_by.of(g) {
                let si = line_song[li as usize];
                if si != last {
                    f(si as usize, g as u16);
                    last = si;
                }
            }
        }
    };
    let mut from = vec![0u32; songs + 1];
    each(&mut |si, _| from[si + 1] += 1);
    for i in 0..songs {
        from[i + 1] += from[i];
    }
    let mut at = from.clone();
    let mut words = vec![0u16; from[songs] as usize];
    each(&mut |si, g| {
        words[at[si] as usize] = g;
        at[si] += 1;
    });
    (words, from)
}

impl Pack {
    pub fn empty() -> Pack {
        Pack { sample: 1, songs: vec![], hashes: vec![], weights: vec![], held_by: LineLists::default(), line_song: vec![], line_total: vec![], line_words: vec![], words_of: vec![], words_from: vec![], room: Default::default() }
    }

    pub fn song_count(&self) -> usize {
        self.songs.len()
    }

    /// Which of these songs (id "lrclib:123", title, artist) are worship as the pack knows it: that recording, that title by that
    /// artist, or anything by an artist the pack holds several songs of. A title alone says nothing: "Arise" by a pop group went
    /// up as a suggestion because the pack has worship songs called Arise (owner, 20 Dec 2026).
    pub fn holds(&self, songs: &[(&str, &str, &str)]) -> Vec<bool> {
        let ids: HashSet<&str> = self.songs.iter().map(|s| s.id.as_str()).collect();
        let wanted: HashSet<String> = songs.iter().flat_map(|s| credited(s.2)).collect();
        let mut by_artist: HashMap<String, Vec<String>> = HashMap::new();   // the artists asked about -> their titles here
        for s in &self.songs {
            let line = artist_key(&s.author);   // splitting every credit of a large pack takes far longer than this look first
            if !wanted.iter().any(|a| line.contains(a.as_str())) {
                continue;
            }
            for a in credited(&s.author) {
                if wanted.contains(&a) {
                    by_artist.entry(a).or_default().push(norm_title(&s.title));
                }
            }
        }
        songs
            .iter()
            .map(|(id, title, author)| {
                let title = norm_title(title);
                !not_worship(author)
                    && (ids.contains(id) || credited(author).iter().filter_map(|a| by_artist.get(a)).any(|t| t.len() >= KNOWN_ARTIST_SONGS || t.contains(&title)))
            })
            .collect()
    }

    /// Reads the file the pack builder writes: a JSON header, the fixed arrays, then the gram lists as delta varints.
    pub fn parse(buf: &[u8]) -> Result<Pack, String> {
        let u32_at = |o: usize| -> Result<u32, String> {
            buf.get(o..o + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).ok_or_else(|| "worship pack is cut short".to_string())
        };
        let hl = u32_at(0)? as usize;
        let head: PackHead = serde_json::from_slice(buf.get(4..4 + hl).ok_or("worship pack is cut short")?).map_err(|e| format!("worship pack header: {e}"))?;
        if head.version != PACK_VERSION {
            return Err(format!("worship pack version {}", head.version));
        }
        let pad = |n: usize| (4 - n % 4) % 4;
        let mut off = 4 + hl;
        off += pad(off);
        let take = |off: &mut usize, count: usize, size: usize| -> Result<std::ops::Range<usize>, String> {
            let r = *off..*off + count * size;
            if r.end > buf.len() {
                return Err("worship pack is cut short".into());
            }
            *off = r.end + pad(count * size);
            Ok(r)
        };
        let hashes: Vec<u32> = buf[take(&mut off, head.grams, 4)?].chunks_exact(4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        let weights: Vec<f32> = buf[take(&mut off, head.grams, 4)?].chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        let line_total: Vec<f32> = buf[take(&mut off, head.lines, 4)?].chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        let line_words: Vec<u8> = buf[take(&mut off, head.lines, 1)?].to_vec();
        let lists = buf.get(off..off + head.list_bytes).ok_or("worship pack is cut short")?;
        let next = |at: &mut usize| -> Result<u64, String> {
            let (mut v, mut m) = (0u64, 1u64);
            loop {
                let b = *lists.get(*at).ok_or("worship pack lists are cut short")?;
                *at += 1;
                v += (b & 127) as u64 * m;
                m = m.saturating_mul(128);
                if b & 128 == 0 {
                    return Ok(v);
                }
            }
        };
        // Whose line each one is comes after the lists in the file.
        let mut at = 0usize;
        for _ in 0..head.grams {
            for _ in 0..next(&mut at)? {
                next(&mut at)?;
            }
        }
        let mut line_song = Vec::with_capacity(head.lines);
        let mut song = 0u64;
        for _ in 0..head.lines {
            song += next(&mut at)?;
            line_song.push(song as u32);
        }
        if line_song.iter().any(|s| *s as usize >= head.songs.len()) {
            return Err("worship pack points outside itself".into());
        }
        // Songs by artists who are not worship artists are left out of the lists, so nothing heard or typed can find them.
        let left_out: Vec<bool> = head.songs.iter().map(|s| not_worship(&s.author)).collect();
        let mut held_by = LineLists { bytes: Vec::with_capacity(head.list_bytes), ends: Vec::with_capacity(head.grams) };
        let (mut at, mut lines) = (0usize, Vec::new());
        for _ in 0..head.grams {
            lines.clear();
            let mut li = 0u64;
            for _ in 0..next(&mut at)? {
                li += next(&mut at)?;
                let song = *line_song.get(li as usize).ok_or("worship pack points outside itself")?;
                if !left_out[song as usize] {
                    lines.push(li as u32);
                }
            }
            held_by.push(lines.iter().copied());
        }
        held_by.bytes.shrink_to_fit();
        let (words_of, words_from) = some_words(head.songs.len(), &hashes, &held_by, &line_song);
        Ok(Pack { sample: head.sample.max(1), songs: head.songs, hashes, weights, held_by, line_song, line_total, line_words, words_of, words_from, room: Default::default() })
    }

    /// How telling a letter-run is, by how rare it is.
    pub(crate) fn weight_of(&self, run: u32) -> Option<f64> {
        self.hashes.binary_search(&run).ok().map(|at| self.weights[at] as f64)
    }

    /// The grams of these words that are kept for each song (`words_of`), in order.
    fn some_grams(&self, keys: &[String]) -> Vec<u16> {
        let s = keys.concat();
        let mut out: Vec<u16> =
            gram_hashes(&s, gram_n(&s), self.sample).into_iter().filter(|h| kept_gram(*h)).filter_map(|h| self.hashes.binary_search(&h).ok()).filter_map(|g| u16::try_from(g).ok()).collect();
        out.sort_unstable();
        out
    }

    fn grams_of(&self, si: usize) -> &[u16] {
        match (self.words_from.get(si), self.words_from.get(si + 1)) {
            (Some(&from), Some(&to)) => &self.words_of[from as usize..to as usize],
            _ => &[],
        }
    }

    /// How much of what was heard over a longer stretch the song holds, in any order: 1 when it holds half. A long song holds more
    /// of anything, so it counts for a little less.
    fn holds_heard(&self, si: usize, heard: &[u16]) -> f64 {
        let of = self.grams_of(si);
        let weight = |g: &&u16| self.weights[**g as usize] as f64;
        let all: f64 = heard.iter().map(|g| weight(&g)).sum();
        if all == 0.0 || of.is_empty() {
            return 1.0;
        }
        let held: f64 = heard.iter().filter(|g| of.binary_search(g).is_ok()).map(|g| weight(&g)).sum();
        holds(held / all, of.len() * SAME_WORDS_EVERY)
    }

    /// Whether two songs have the same words: recordings of one song, whatever they are called ("Tis So Sweet" and "'Tis So Sweet to
    /// Trust in Jesus"). The rarer letter-runs of the shorter one are nearly all in the other.
    fn same_words(&self, a: usize, b: usize) -> bool {
        let (x, y) = (self.grams_of(a), self.grams_of(b));
        if x.len().min(y.len()) < SAME_WORDS_FEWEST {
            return false;
        }
        let weigh = |l: &[u16]| l.iter().map(|&g| self.weights[g as usize]).sum::<f32>();
        let shared: f32 = x.iter().filter(|g| y.binary_search(g).is_ok()).map(|&g| self.weights[g as usize]).sum();
        shared >= SAME_WORDS * weigh(x).min(weigh(y))
    }
}

impl Pack {
    /// Songs whose lines a typed phrase resembles ("anywhere your name is glorified"), best first, one per song and one per title.
    /// Not the offer rules of a sung song (those need several lines heard): a person typed this, and wants the likely titles.
    pub fn search(&self, text: &str, max: usize) -> Vec<Match> {
        let cfg = Config { min_window_chars: 8, min_line_score: 0.35, min_line_mass: 2.0, ..Config::default() };
        let keys = tokenize_keys(text, None);
        let window: Vec<String> = keys.into_iter().rev().take(cfg.window_words).collect::<Vec<_>>().into_iter().rev().collect();
        let mut best: Vec<(usize, f64)> = Vec::new();   // (song, best line score)
        for hit in self.score_window(&window, &cfg) {
            let si = self.line_song(hit.li);
            match best.iter_mut().find(|b| b.0 == si) {
                Some(b) => b.1 = b.1.max(hit.score),
                None => best.push((si, hit.score)),
            }
        }
        // One or two words shared with another song's title ("oruko" in two Yoruba songs) is no match: a short phrase must be nearly all of one.
        // And the bar for anything: a real match scores 0.86 at the median and 0.70 at its weakest tenth, a guess 0.55-0.65 (measured on
        // typed lines of the pack's own songs and on preaching): shown below it, a list of weak guesses is decision fatigue.
        let short = tokenize_keys(text, None).len() <= 2;
        best.retain(|b| b.1 >= if short { 0.8 } else { 0.7 });
        // Words remembered from different lines, in any order ("zion king kadosh": "you ancient Zion's king" is one line, "Kadosh"
        // another): a song that holds nearly all of the typed words anywhere. Only when the words single out a handful of songs, so
        // common words ("lord jesus king") can't fill the list with guesses (owner, 29 Nov 2026).
        if !short {
            let held = self.held_anywhere(&tokenize_keys(text, None), ANYWHERE_COVER);
            if (1..=ANYWHERE_MAX_SONGS).contains(&held.len()) {
                for (si, cover) in held {
                    let score = ANYWHERE_SCORE * cover;
                    match best.iter_mut().find(|b| b.0 == si) {
                        Some(b) => b.1 = b.1.max(score),
                        None => best.push((si, score)),
                    }
                }
            }
        }
        // Any part of the lyrics: a few words from the middle of a line, or running from one line into the next.
        for (si, cover) in self.holds_phrase(&tokenize_keys(text, None)) {
            let score = PHRASE_SCORE * cover;
            match best.iter_mut().find(|b| b.0 == si) {
                Some(b) => b.1 = b.1.max(score),
                None => best.push((si, score)),
            }
        }
        // A typed title, any part of one, or one with the artist or a few of its words beside it, is that song, above a line of its
        // words: a title is often not sung ("Oluwatosin" found nothing by its title, owner, 30 Nov 2026).
        let typed = norm_title(text);
        if typed.chars().count() >= 3 {
            let by_words = best.len();
            // What is typed beside a title -> the songs holding it, so that it is looked up once for the many songs of one title.
            let mut beside: HashMap<String, HashSet<usize>> = HashMap::new();
            // The title is there, and what is beside it isn't known of the song (an artist it isn't filed under): shown below what fits better.
            let mut title_only: Vec<(usize, f64)> = Vec::new();
            for (si, song) in self.songs.iter().enumerate() {
                let title = norm_title(&song.title);
                let score = match by_title(&typed, &title, &song.author) {
                    ByTitle::Fits(score) => score,
                    ByTitle::Beside(rest) => {
                        // A short title in a long line is as likely just words of the line ("Greater" in "our God is greater, our God…").
                        let most = words_in(&title) * 2 >= words_in(&typed);
                        let holding = beside.entry(rest).or_insert_with_key(|rest| self.held_anywhere(&tokenize_keys(rest, None), ANYWHERE_COVER).into_iter().map(|h| h.0).collect());
                        if !holding.contains(&si) {
                            if most && words_in(&title) >= 2 && !not_worship(&song.author) {
                                title_only.push((si, TITLE_ONLY_SCORE));
                            }
                            continue;
                        }
                        if most { TITLE_WORDS_SCORE } else { TITLE_LOOSE_SCORE }
                    }
                    ByTitle::No => continue,
                };
                if not_worship(&song.author) {
                    continue;
                }
                match best[..by_words].iter_mut().find(|b| b.0 == si) {
                    Some(b) => b.1 = b.1.max(score),
                    None => best.push((si, score)),
                }
            }
            for t in title_only {
                if best[..by_words].iter().all(|b| b.0 != t.0) {
                    best.push(t);
                }
            }
        }
        // Songs that match about as well: the best known first.
        let close = |score: f64| (score * 20.0).round() as i64;
        let known = |si: usize| self.songs[si].known.unwrap_or(1);
        best.sort_by(|a, b| close(b.1).cmp(&close(a.1)).then(known(b.0).cmp(&known(a.0))).then(a.0.cmp(&b.0)));
        // One result per song: per title and any artist credited on both ("Believe For It" by CeCe Winans, and by CeCe Winans with
        // Gabriela Rocha). "Oluwatosin" is two different songs, by Greatman Takit and by TKeyz.
        let mut seen: Vec<(String, Vec<String>)> = Vec::new();
        let mut out = Vec::new();
        for (si, score) in best {
            let title = self.song_title(si).to_string();
            let n = norm_title(&title);
            let by = credited(self.song_author(si));
            if seen.iter().any(|(x, a)| (a == &by || a.iter().any(|one| by.contains(one))) && (x == &n || x.starts_with(&format!("{n} ")) || n.starts_with(&format!("{x} ")))) {
                continue;
            }
            seen.push((n, by));
            let version = Version { id: self.song_id(si).to_string(), title: title.clone(), author: self.song_author(si).to_string() };
            out.push(Match { id: self.song_id(si).to_string(), title, author: self.song_author(si).to_string(), score, lines: 1, line: String::new(), versions: vec![version] });
            if out.len() >= max {
                break;
            }
        }
        out
    }
}

/// Where a song whose title was typed ranks: above any line of words (a whole line typed scores about 0.86), the start of a
/// title just below the whole title.
const TITLE_SCORE: f64 = 1.0;
const TITLE_START_SCORE: f64 = 0.9;
/// Any other part of a title, or words of one and of its artist in any order.
const TITLE_PART_SCORE: f64 = 0.85;
/// The whole title with its artist typed beside it, or with some of its words.
const TITLE_ARTIST_SCORE: f64 = 0.95;
const TITLE_WORDS_SCORE: f64 = 0.9;
/// The same when the title is the lesser part of what was typed: below a line of words, which it may only be a part of.
const TITLE_LOOSE_SCORE: f64 = 0.75;
/// The same when what is beside the title isn't known of the song: below anything that fits.
const TITLE_ONLY_SCORE: f64 = 0.7;

fn words_in(text: &str) -> usize {
    text.split_whitespace().count()
}

/// What a typed text says of a song by its title.
#[derive(Debug, PartialEq)]
enum ByTitle {
    No,
    Fits(f64),
    /// The whole title, with this beside it that isn't the artist: words of the song, perhaps.
    Beside(String),
}

/// `typed` and `title` as `norm_title` gives them. A typed word may be the start of one, as it is while it is being typed.
fn by_title(typed: &str, title: &str, author: &str) -> ByTitle {
    if title.is_empty() {
        return ByTitle::No;
    }
    if title == typed {
        return ByTitle::Fits(TITLE_SCORE);
    }
    let starts = |word: &str, words: &str| words.split(' ').any(|w| w.starts_with(word));
    if !typed.split(' ').any(|w| starts(w, title)) {
        return ByTitle::No;   // nearly every song, and this is asked of all 71,000
    }
    let long = typed.chars().count() >= 5;
    let part_of = |part: &str, whole: &str| if long { format!(" {whole}").contains(&format!(" {part}")) } else { format!(" {whole} ").contains(&format!(" {part} ")) };
    if part_of(typed, title) {
        return ByTitle::Fits(if title.starts_with(typed) { TITLE_START_SCORE } else { TITLE_PART_SCORE });
    }
    let artist = artist_key(author);
    if let Some((before, after)) = format!(" {typed} ").split_once(&format!(" {title} ")) {
        let rest = format!("{before} {after}").trim().to_string();
        return if rest.split_whitespace().all(|w| starts(w, &artist)) { ByTitle::Fits(TITLE_ARTIST_SCORE) } else { ByTitle::Beside(rest) };
    }
    let words: Vec<&str> = typed.split(' ').collect();
    let of_title = |w: &&str| w.chars().count() >= 3 && starts(w, title);
    if words.len() >= 2 && words.iter().any(of_title) && words.iter().all(|w| starts(w, title) || starts(w, &artist)) {
        return ByTitle::Fits(TITLE_PART_SCORE);
    }
    ByTitle::No
}

/// A typed phrase that a song holds anywhere, in any order, must cover this share of the phrase's letter-runs (by rarity)…
const ANYWHERE_COVER: f64 = 0.9;
/// …and single out no more songs than this, or it says too little to name one.
const ANYWHERE_MAX_SONGS: usize = 10;
/// Where such a song ranks: below a whole line typed word for word (about 0.86), above the bar of 0.7.
const ANYWHERE_SCORE: f64 = 0.82;

/// Where a song holding a typed phrase inside its lines ranks: with the start of a title.
const PHRASE_SCORE: f64 = 0.9;
/// The share of the phrase's letter-runs (by rarity) that two neighbouring lines must hold.
const PHRASE_COVER: f64 = 0.78;
/// The same when no song holds that much: a word was misspelt, or remembered wrong.
const PHRASE_COVER_LOOSE: f64 = 0.58;
/// A phrase shorter than this many letters says too little.
const PHRASE_MIN_CHARS: usize = 8;
/// The lines looked at closely, likeliest first.
const PHRASE_LOOK: usize = 1500;

impl Pack {
    /// The songs with a typed phrase inside one line or across two neighbouring ones: `(song, share of the phrase held)`. Unlike
    /// `score_window`, the rest of a long line does not count against it.
    fn holds_phrase(&self, keys: &[String]) -> Vec<(usize, f64)> {
        let s = keys.concat();
        if s.chars().count() < PHRASE_MIN_CHARS {
            return Vec::new();
        }
        let mut total = 0.0f64;
        let mut lists: Vec<(usize, f64)> = Vec::new();
        for h in gram_hashes(&s, gram_n(&s), self.sample) {
            let Ok(at) = self.hashes.binary_search(&h) else {
                total += 1.0;
                continue;
            };
            total += self.weights[at] as f64;
            lists.push((at, self.weights[at] as f64));
        }
        let mut lines: Vec<(usize, f64)> = {
            let mut room = self.room.lock().unwrap_or_else(|e| e.into_inner());
            room.ready(self.line_song.len());
            for &(gram, wt) in &lists {
                for li in self.held_by.of(gram) {
                    room.add(li, wt as f32);
                }
            }
            room.take().collect()
        };
        lines.sort_unstable_by_key(|l| l.0);
        // The most a line and the next can hold between them, then what the likeliest really hold (a letter-run in both counts once).
        let next = |i: usize| lines.get(i + 1).filter(|n| n.0 == lines[i].0 + 1 && self.line_song[n.0] == self.line_song[lines[i].0]).map_or(0.0, |n| n.1);
        let mut pairs: Vec<(usize, f64)> = (0..lines.len()).map(|i| (lines[i].0, lines[i].1 + next(i))).filter(|p| p.1 >= PHRASE_COVER_LOOSE * total).collect();
        pairs.sort_unstable_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
        pairs.truncate(PHRASE_LOOK);
        let both: Vec<bool> = pairs.iter().map(|(li, _)| self.line_song.get(li + 1) == Some(&self.line_song[*li])).collect();
        let mut wanted: Vec<u32> = pairs.iter().zip(&both).flat_map(|((li, _), both)| [Some(*li as u32), both.then_some(*li as u32 + 1)]).flatten().collect();
        wanted.sort_unstable();
        wanted.dedup();
        let mut sums = vec![0.0f64; pairs.len()];
        for &(gram, wt) in &lists {
            let mut has = vec![false; wanted.len()];
            let mut k = 0;
            for li in self.held_by.of(gram) {
                while k < wanted.len() && wanted[k] < li {
                    k += 1;
                }
                if k == wanted.len() {
                    break;
                }
                has[k] |= wanted[k] == li;
            }
            let holds = |li: usize| wanted.binary_search(&(li as u32)).is_ok_and(|k| has[k]);
            for (i, (li, _)) in pairs.iter().enumerate() {
                if holds(*li) || (both[i] && holds(li + 1)) {
                    sums[i] += wt;
                }
            }
        }
        let mut held: HashMap<usize, f64> = HashMap::new();
        for ((li, _), sum) in pairs.into_iter().zip(sums) {
            let song = self.line_song[li];
            let share = sum / total;
            if share >= PHRASE_COVER_LOOSE {
                let best = held.entry(song as usize).or_insert(0.0);
                *best = best.max(share);
            }
        }
        if held.values().any(|share| *share >= PHRASE_COVER) {
            held.retain(|_, share| *share >= PHRASE_COVER);
        }
        held.into_iter().collect()
    }

    /// The songs that hold the typed words anywhere in their lines, in any order: each word's own letter-runs (not across words,
    /// whose order differs) weighted by rarity, the share of them a song holds. `(song, share)` for songs at or above `min`.
    fn held_anywhere(&self, keys: &[String], min: f64) -> Vec<(usize, f64)> {
        let mut total = 0.0f64;
        let mut room = self.room.lock().unwrap_or_else(|e| e.into_inner());
        room.ready(self.line_song.len());
        let mut seen_grams: HashSet<u32> = HashSet::new();
        for k in keys {
            if k.chars().count() < 3 {
                continue;
            }
            for h in gram_hashes(k, gram_n(k), self.sample) {
                if !seen_grams.insert(h) {
                    continue;
                }
                let Ok(at) = self.hashes.binary_search(&h) else {
                    total += 1.0;
                    continue;
                };
                let wt = self.weights[at];
                total += wt as f64;
                // A song's lines stand together, so its repeats in a list do too: each song counts once.
                let mut last = u32::MAX;
                for li in self.held_by.of(at) {
                    let si = self.line_song[li as usize];
                    if si == last {
                        continue;
                    }
                    last = si;
                    room.add(si, wt);
                }
            }
        }
        let mut out: Vec<(usize, f64)> = Vec::new();
        for (si, held) in room.take() {
            let share = held / total;
            if share >= min {
                out.push((si, share));
            }
        }
        out.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
        out
    }
}

impl Index for Pack {
    fn score_window(&self, window: &[String], cfg: &Config) -> Vec<Scored> {
        let s: String = window.concat();
        if s.chars().count() < cfg.min_window_chars {
            return Vec::new();
        }
        let wg = gram_hashes(&s, gram_n(&s), self.sample);
        let mut w = 0.0f64;
        let mut room = self.room.lock().unwrap_or_else(|e| e.into_inner());
        room.ready(self.line_song.len());
        for h in wg {
            let Ok(at) = self.hashes.binary_search(&h) else { continue };
            let wt = self.weights[at];
            w += wt as f64;
            for li in self.held_by.of(at) {
                room.add(li, wt);
            }
        }
        let mut out: Vec<Scored> = Vec::new();
        for (li, i) in room.take() {
            let score = (2.0 * i) / (w + self.line_total[li] as f64);
            if score >= cfg.min_line_score && i >= cfg.min_line_mass {
                out.push(Scored { li, score });
            }
        }
        out.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal).then(a.li.cmp(&b.li)));
        out.truncate(12);
        out
    }
    fn line_song(&self, li: usize) -> usize {
        self.line_song[li] as usize
    }
    fn line_words(&self, li: usize) -> usize {
        self.line_words[li] as usize
    }
    fn line_text(&self, _: usize) -> &str {
        ""
    }
    fn song_title(&self, si: usize) -> &str {
        &self.songs[si].title
    }
    fn song_author(&self, si: usize) -> &str {
        &self.songs[si].author
    }
    fn song_id(&self, si: usize) -> &str {
        &self.songs[si].id
    }
    fn anywhere(&self, keys: &[String], min: f64) -> Vec<(usize, f64)> {
        self.held_anywhere(keys, min)
    }
    fn fits(&self, keys: &[String]) -> Vec<(usize, usize, f64)> {
        let s = keys.concat();
        let mut heard = 0.0f64;
        let mut room = self.room.lock().unwrap_or_else(|e| e.into_inner());
        room.ready(self.line_song.len());
        for h in gram_hashes(&s, gram_n(&s), self.sample) {
            let Ok(at) = self.hashes.binary_search(&h) else { continue };
            let wt = self.weights[at];
            heard += wt as f64;
            for li in self.held_by.of(at) {
                room.add(li, wt);
            }
        }
        best_fits(room.take().filter_map(|(li, w)| Some((self.line_song[li] as usize, li, line_fit(w, heard, self.line_total[li] as f64)?))))
    }
}

// ── the songs it could be, from the first few words ─────────────────────────────────────────────
//
// A suggestion is for the operator to pick from, so it comes from about three sung words and may be wrong; an offer (below)
// waits until one song is clearly the one. Measured on 35 sung songs (docs/WORSHIP_PACK.md).

/// The last words heard are tried at these lengths: a sung line can be four words or twelve.
pub(crate) const SUGGEST_WORDS: [usize; 3] = [4, 7, 12];
/// The songs so found are weighed by how much they hold of this many words: the last few can be in many songs, a minute of singing
/// is in one. With it and copies joined, the one answer is right for 25 of 35 test songs and never wrong; it was 16 (22 Dec 2026).
pub(crate) const SUGGEST_LONG_WORDS: usize = 60;
const SUGGEST_WEIGHED: usize = 200;
/// How many words of what was heard are looked for at a time. A praise song gives 40 or more at once, and only the last 12 used to
/// be matched: "In the Sanctuary" was heard and not found (22 Dec 2026).
pub(crate) const SUGGEST_PART: usize = 9;
/// Fewest words in a title for hearing it sung to count.
const TITLE_HEARD_WORDS: usize = 3;
/// What it adds to a song's score: sung once, and more than once ("See How Far" was heard five times and not named, 22 Dec 2026).
const TITLE_HEARD: f64 = 1.25;
const TITLE_HEARD_AGAIN: f64 = 1.5;
/// Fewest words heard before anything is suggested.
pub(crate) const SUGGEST_MIN_WORDS: usize = 3;
/// A line must hold this share of the words tried.
const SUGGEST_SHARE: f64 = 0.4;
/// Songs looked at for each length.
const SUGGEST_LOOK: usize = 60;
/// A line heard counts half as much after this long, and not at all after `SUGGEST_MEMORY_MS`.
const SUGGEST_FADE_MS: f64 = 20_000.0;
const SUGGEST_MEMORY_MS: u64 = 45_000;
/// A line that comes round again (a chorus) this long after it was first heard counts a quarter more.
const SUGGEST_AGAIN_MS: u64 = 6_000;
/// Weaker songs than this are not worth a look.
const SUGGEST_BAR: f64 = 3.0;
/// A song the church holds is likelier than one it doesn't.
const SUGGEST_HELD: f64 = 1.25;
/// Songs suggested at once, and how far one may slip down before it leaves the list: a list that changes on every line can't be
/// clicked.
const SUGGEST_MAX: usize = 3;
/// Of two uploads of one song, the one with the plainer title is listed when it fits this nearly as well.
const SUGGEST_PLAINER: f64 = 0.8;
const SUGGEST_KEEP: usize = 6;

/// Words an upload adds after a song's title: they aren't its name ("So Will I (100 Billion X) Official Lyric Video").
const UPLOAD_WORDS: [&str; 9] = ["official", "lyric", "lyrics", "video", "audio", "live", "version", "acoustic", "cover"];

/// A fast beat can make the engine stutter ("you you you you"): a word over again says nothing more after the second time.
pub(crate) fn without_stutter(mut keys: Vec<String>) -> Vec<String> {
    let mut said = (String::new(), 0);
    keys.retain(|k| {
        said = if *k == said.0 { (std::mem::take(&mut said.0), said.1 + 1) } else { (k.clone(), 1) };
        said.1 <= 2
    });
    keys
}

/// `Pack::holds_heard` for a song of this many letter-runs that holds this share of what was heard.
pub(crate) fn holds(share: f64, runs: usize) -> f64 {
    2.0 * share / ((runs as f64 / SAME_WORDS_EVERY as f64).max(20.0) / 60.0).powf(0.15)
}

/// How many times a song's title was sung in these words, whole and in order. A title of one or two words is in too many songs to say
/// anything.
pub(crate) fn title_heard(title: &str, heard: &[String]) -> usize {
    let plain = title.split(['(', '[', '|']).next().unwrap_or(title).split(" - ").next().unwrap_or(title);
    let keys = tokenize_keys(plain, None);
    if keys.len() < TITLE_HEARD_WORDS {
        return 0;
    }
    heard.windows(keys.len()).filter(|w| *w == keys.as_slice()).count()
}

pub(crate) fn title_weight(times: usize) -> f64 {
    match times {
        0 => 1.0,
        1 => TITLE_HEARD,
        _ => TITLE_HEARD_AGAIN,
    }
}

/// A title as its song's name, whoever uploaded it: `song_key` without the upload's own words or the artist's name.
fn upload_key(title: &str, author: &str) -> String {
    let by = song_key(author);
    let name = title.split(['|', '–', '—']).flat_map(|p| p.split(" - ")).find(|p| !song_key(p).is_empty() && song_key(p) != by).unwrap_or(title);
    let n = norm_title(name);
    let mut words: Vec<&str> = n.split(' ').collect();
    while words.len() > 1 && words.last().is_some_and(|w| UPLOAD_WORDS.contains(w)) {
        words.pop();
    }
    words.concat()
}

struct Fit {
    fit: f64,
    first: u64,
    last: u64,
    again: bool,
}

/// The lines of each song that fitted what was heard lately.
#[derive(Default)]
pub(crate) struct Likely {
    songs: HashMap<(Source, usize), HashMap<usize, Fit>>,
    /// The songs shown, by `upload_key`, in the order shown.
    shown: Vec<String>,
}

impl Likely {
    /// `fits`: the lines that some words could be (`Index::fits`).
    pub(crate) fn hear(&mut self, source: Source, fits: impl Fn(&[String]) -> Vec<(usize, usize, f64)>, heard: &[String], now: u64) {
        for (i, n) in SUGGEST_WORDS.into_iter().enumerate() {
            // A longer stretch that isn't much longer than the one before says the same again.
            if i > 0 && heard.len() <= n - 3 {
                break;
            }
            for (si, li, fit) in fits(&heard[heard.len().saturating_sub(n)..]) {
                let line = self.songs.entry((source, si)).or_default().entry(li).or_insert(Fit { fit, first: now, last: now, again: false });
                line.fit = line.fit.max(fit);
                line.last = now;
                line.again |= now.saturating_sub(line.first) > SUGGEST_AGAIN_MS;
            }
        }
    }

    /// Every song a line of which was heard lately, best first: `(source, song, score)`. Under `SUGGEST_BAR` it is not worth a look.
    pub(crate) fn ranked(&mut self, now: u64) -> Vec<(Source, usize, f64)> {
        self.songs.retain(|_, lines| {
            lines.retain(|_, l| now.saturating_sub(l.last) <= SUGGEST_MEMORY_MS);
            !lines.is_empty()
        });
        let mut out: Vec<(Source, usize, f64)> = self
            .songs
            .iter()
            .map(|(&(source, si), lines)| {
                let mut fits: Vec<f64> =
                    lines.values().map(|l| l.fit * if l.again { 1.25 } else { 1.0 } * 0.5f64.powf(now.saturating_sub(l.last) as f64 / SUGGEST_FADE_MS)).collect();
                fits.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
                let score = fits[0] + 0.8 * fits[1..].iter().take(3).sum::<f64>();
                (source, si, if source == Source::Library { score * SUGGEST_HELD } else { score })
            })
            .collect();
        out.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal).then(a.1.cmp(&b.1)));
        out
    }

    /// The line of a song heard last, the best of them when several were.
    pub(crate) fn line_now(&self, source: Source, si: usize) -> Option<usize> {
        let lines = self.songs.get(&(source, si))?.iter();
        lines.max_by(|a, b| a.1.last.cmp(&b.1.last).then(a.1.fit.partial_cmp(&b.1.fit).unwrap_or(std::cmp::Ordering::Equal)).then(b.0.cmp(a.0))).map(|l| *l.0)
    }

    /// The songs to show, from the likeliest (best first, one per title): those shown before keep their place while they are
    /// still likely, the best always shows.
    fn show(&mut self, likeliest: Vec<SongOffer>) -> Vec<SongOffer> {
        let keys: Vec<String> = likeliest.iter().map(|s| upload_key(&s.title, &s.author)).collect();
        let place = |k: &String| keys.iter().position(|x| x == k);
        self.shown.retain(|k| place(k).is_some());
        for k in keys.iter().take(SUGGEST_MAX) {
            if self.shown.contains(k) {
                continue;
            }
            if self.shown.len() < SUGGEST_MAX {
                self.shown.push(k.clone());
            } else if k == &keys[0] {
                let worst = (0..self.shown.len()).max_by_key(|&i| place(&self.shown[i])).unwrap_or(0);
                self.shown[worst] = k.clone();
            }
        }
        self.shown.iter().filter_map(|k| place(k).map(|i| likeliest[i].clone())).collect()
    }
}

// ── what the engine offers ──────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// A song the church holds.
    Library,
    /// A song only the worship pack knows: its words are fetched when someone adds it.
    Pack,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct SongOffer {
    pub source: Source,
    pub id: String,
    pub title: String,
    pub author: String,
    pub line: String,
    pub lines: usize,
    pub score: f64,
    /// Every recording that fits what was heard, the church's own first: one card, the church picks the one it sings.
    pub versions: Vec<OfferVersion>,
    /// A suggestion whose whole title was just sung: the page needs less to show it (song_choice.js).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub titled: bool,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct OfferVersion {
    pub source: Source,
    pub id: String,
    pub title: String,
    pub author: String,
}

/// What one final said about songs: whether anything matched at all (a match already offered still counts, it tells the page
/// not to search online) and what is newly worth offering.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize)]
pub struct SongHeard {
    pub matched: bool,
    /// A match strong enough to offer without the singing check (several lines, a high score): a song is certainly going on.
    pub strong: bool,
    pub offers: Vec<SongOffer>,
    /// While singing: the few songs it could be, for the operator to pick from. They replace the last ones; none means none now.
    pub suggestions: Vec<SongOffer>,
}

/// A song is offered only with at least this much evidence: the weakest offers in a live run (0.90, 0.97) were wrong more often than not.
const MIN_OFFER_SCORE: f64 = 1.0;

/// The same song is offered again only after this long.
const OFFER_AGAIN_MS: u64 = 5 * 60 * 1000;

/// While the singing check is off (it comes on late, and not at all under speech over music) only a strong match is offered:
/// four different lines and a high score. On a sermon recording that gave no offer in 31,444 lines, where two lines gave
/// hundreds ("thank you Jesus", "in Jesus' name").
const QUIET_LIBRARY_LINES: usize = 4;
const QUIET_LIBRARY_SCORE: f64 = 1.2;
/// A pack of thousands of songs also finds look-alikes in preaching (on 2,500 songs: 36 moments in 31,444 sermon lines at four
/// lines, 4 at eight lines and a score of 2), so without the singing check it needs eight different lines and a high score.
const QUIET_PACK_LINES: usize = 8;
const QUIET_PACK_SCORE: f64 = 2.0;

/// While singing, the last words heard are also matched as the typed search does it: a song holding them anywhere, in any order
/// (a sung transcript runs lines together and drops words, so no stretch of it may look like one line). These many words…
const SINGING_ANYWHERE_WORDS: usize = 20;
/// …at least this many of them…
const SINGING_ANYWHERE_MIN_WORDS: usize = 8;
/// …of which one song holds this share (by rarity), with no other song within `SINGING_ANYWHERE_LEAD`…
const SINGING_ANYWHERE_COVER: f64 = 0.75;
const SINGING_ANYWHERE_LEAD: f64 = 0.1;
/// …on this many finals in a row.
const SINGING_ANYWHERE_RUN: u32 = 2;

/// Words heard faster than this over the last `TALK_WINDOW_MS` are talk, not singing: a worship leader praying or exhorting over
/// the keys, which the singing check takes for singing. Sung lines are drawn out. On the 7 Nov worship recording heard by Ultra
/// (21 Dec 2026) offers during real singing came at 0–1.5 words a second (a few up to 3, just after talk), offers during talk
/// at 2–3.8. At 2.0 offers outside songs went 67 → 45 and suggestion lists 647 → 305, the songs found and how fast unchanged
/// (1.5 cost speed on the YouTube songs).
const TALK_WORDS_PER_SEC: f64 = 2.0;
const TALK_WINDOW_MS: u64 = 15_000;
const TALK_MIN_SPAN_MS: u64 = 4_000;

/// A pack song matched on fewer lines than this is offered only if it was also among the songs suggested within `AGREED_MS`:
/// the lines matched and the last words heard then name the same song. On the 7 Nov worship recording (21 Dec 2026) nearly every
/// right offer had both, and the songs offered over prayer and talk had the lines alone ("we give you glory" is in hundreds).
const SURE_LINES: usize = 4;
/// One line alone ("Glory to Your name") is in many songs: the song must then be suggested at least this strongly.
const ONE_LINE_SCORE: f64 = 6.0;
const AGREED_MS: u64 = 20_000;

pub struct Songs {
    library: Option<Scorer<Library>>,
    pack: Option<Scorer<Pack>>,
    held: HashSet<String>,
    offered_at: HashMap<String, u64>,
    /// The song the any-order match singled out on the last finals, and on how many in a row.
    anywhere_run: Option<(Source, usize, u32)>,
    /// The last words heard, and the songs they could be from.
    last_words: Vec<String>,
    /// The same over a longer stretch (`SUGGEST_LONG_WORDS`).
    long_words: Vec<String>,
    likely: Likely,
    /// The songs planned for the service (planned.rs).
    planned: crate::planned::Planned,
    /// Whether the last finished sentence came as fast as talk.
    talk: bool,
    /// When each song was last among the songs suggested (`AGREED_MS`).
    suggested_at: HashMap<String, u64>,
    /// When each recent final was heard and how many words it had (`talking`).
    pace: std::collections::VecDeque<(u64, usize)>,
}

impl Default for Songs {
    fn default() -> Self {
        Songs { library: None, pack: None, held: HashSet::new(), offered_at: HashMap::new(), anywhere_run: None, last_words: Vec::new(), long_words: Vec::new(), likely: Likely::default(), planned: Default::default(), talk: false, suggested_at: HashMap::new(), pace: Default::default() }
    }
}

/// The one song that holds the last words heard anywhere, clearly ahead of any other: `(song, share)`.
fn sung_anywhere<I: Index>(s: &Scorer<I>) -> Option<(usize, f64)> {
    let keys = &s.heard[s.heard.len().saturating_sub(SINGING_ANYWHERE_WORDS)..];
    if keys.len() < SINGING_ANYWHERE_MIN_WORDS {
        return None;
    }
    let hits = s.index.anywhere(keys, SINGING_ANYWHERE_COVER - SINGING_ANYWHERE_LEAD);
    let (si, cover) = *hits.first()?;
    (cover >= SINGING_ANYWHERE_COVER && hits.get(1).is_none_or(|b| b.1 < cover - SINGING_ANYWHERE_LEAD)).then_some((si, cover))
}

impl Songs {
    /// The church's songs, replacing the last set. What was heard is forgotten: it is kept by each song's place in the set, and a
    /// song deleted while it was sung left a place with no song in it.
    pub fn set_library(&mut self, songs: Vec<SongEntry>) {
        self.forget_likely();
        self.held = songs.iter().map(|s| song_key(&s.title)).collect();
        self.library = if songs.is_empty() { None } else { Some(Scorer::new(Arc::new(Library::build(songs)), Config::default())) };
    }

    fn forget_likely(&mut self) {
        self.likely = Likely::default();
        self.anywhere_run = None;
    }

    pub fn set_pack(&mut self, pack: PackHandle) {
        self.forget_likely();
        // A pack with no songs is no pack.
        self.pack = if pack.0.song_count() == 0 { None } else { Some(Scorer::new(pack.0, Config::default())) };
        self.planned.weigh(self.pack.as_ref().map(|p| &*p.index));
    }

    fn pack_index(&self) -> Option<&Pack> {
        self.pack.as_ref().map(|p| &*p.index)
    }

    /// The songs planned for the service, replacing the last plan.
    pub fn set_planned(&mut self, songs: Vec<SongEntry>) {
        self.planned.set(songs, self.pack.as_ref().map(|p| &*p.index));
    }

    /// The planned songs that what is being sung could be (planned.rs), from every update, finished (`done`) or not; after `hear`
    /// for a finished one.
    pub fn hear_planned(&mut self, text: &str, done: bool, now: u64, singing: bool) -> Option<Vec<SongOffer>> {
        let heard = self.planned.hear(text, done, now, singing, self.pack.as_ref().map(|p| &*p.index));
        if done && self.talk {
            self.planned.forget_talk();
        }
        heard
    }

    /// The same songs and pack with nothing heard and nothing offered yet (a new service, or an engine started again).
    pub fn fresh(&self) -> Songs {
        Songs { library: self.library.as_ref().map(Scorer::fresh), pack: self.pack.as_ref().map(Scorer::fresh), held: self.held.clone(), offered_at: HashMap::new(), anywhere_run: None, last_words: Vec::new(), long_words: Vec::new(), likely: Likely::default(), planned: self.planned.fresh(self.pack_index()), talk: false, suggested_at: HashMap::new(), pace: Default::default() }
    }

    pub fn reset(&mut self) {
        if let Some(l) = &mut self.library {
            l.reset();
        }
        if let Some(p) = &mut self.pack {
            p.reset();
        }
        self.offered_at.clear();
        self.anywhere_run = None;
        self.last_words.clear();
        self.long_words.clear();
        self.likely = Likely::default();
        self.planned = self.planned.fresh(self.pack_index());
        self.talk = false;
        self.suggested_at.clear();
        self.pace.clear();
    }

    /// A song's id, title and artist.
    fn named(&self, source: Source, si: usize) -> Option<(&str, &str, &str)> {
        match (source, &self.library, &self.pack) {
            (Source::Library, Some(l), _) => Some((l.index.song_id(si), l.index.song_title(si), l.index.song_author(si))),
            (Source::Pack, _, Some(p)) => Some((p.index.song_id(si), p.index.song_title(si), p.index.song_author(si))),
            _ => None,
        }
    }

    /// How many recordings of a pack song there are.
    fn known(&self, source: Source, si: usize) -> u32 {
        match (source, &self.pack) {
            (Source::Pack, Some(p)) => p.index.songs[si].known.unwrap_or(1),
            _ => 0,
        }
    }

    fn same_words(&self, source: Source, a: usize, b: usize) -> bool {
        source == Source::Pack && self.pack.as_ref().is_some_and(|p| p.index.same_words(a, b))
    }

    /// Of a medley ("Is He Worthy / Agnus Dei / We Fall Down"), the pack's own copy of the song in it that fits best what was heard.
    fn song_of_medley(&self, title: &str, ranked: &[(Source, usize, f64)]) -> Option<(&str, &str, &str)> {
        if !title.contains('/') {
            return None;
        }
        let songs: Vec<String> = title.split('/').map(song_key).filter(|k| !k.is_empty()).collect();
        if songs.len() < 2 {
            return None;
        }
        ranked.iter().filter(|s| s.0 == Source::Pack).filter_map(|&(source, si, _)| self.named(source, si)).find(|s| songs.contains(&song_key(s.1)))
    }

    /// The few songs being sung now, judged on the last words heard.
    fn suggest(&mut self, text: &str, now: u64, singing: bool) -> Vec<SongOffer> {
        let keys = without_stutter(tokenize_keys(text, None));
        if singing {
            self.long_words.extend(keys.iter().cloned());
            let extra = self.long_words.len().saturating_sub(SUGGEST_LONG_WORDS);
            self.long_words.drain(..extra);
        } else if self.talk {
            // A song after talk is judged on what is sung from here on. The talk before it counted as words the song doesn't hold: "this
            // kind God another" had the right song first and at a sixth of its score (owner, 23 Dec 2026).
            self.long_words.clear();
            self.likely.songs.clear();
        }
        if !singing {
            self.last_words.extend(keys);
            let extra = self.last_words.len().saturating_sub(SUGGEST_WORDS[2]);
            self.last_words.drain(..extra);
            self.likely.shown.clear();
            return Vec::new();
        }
        // A fast song comes several lines at a time: each part of them is looked for, not only the last words.
        for part in keys.chunks(SUGGEST_PART) {
            self.last_words.extend(part.iter().cloned());
            let extra = self.last_words.len().saturating_sub(SUGGEST_WORDS[2]);
            self.last_words.drain(..extra);
            if self.last_words.len() < SUGGEST_MIN_WORDS {
                continue;
            }
            if let Some(l) = &self.library {
                self.likely.hear(Source::Library, |k| l.index.fits(k), &self.last_words, now);
            }
            if let Some(p) = &self.pack {
                self.likely.hear(Source::Pack, |k| p.index.fits(k), &self.last_words, now);
            }
        }
        if self.last_words.len() < SUGGEST_MIN_WORDS {
            return Vec::new();
        }
        // One per song, the likeliest copy; of a song the church holds, the church's.
        let mut songs: Vec<SongOffer> = Vec::new();
        let mut of: Vec<(Source, usize, u32)> = Vec::new();   // each one's place in its index, and how well known its name is
        let mut ranked = self.likely.ranked(now);
        ranked.truncate(SUGGEST_WEIGHED);
        let sung: Vec<usize> = ranked.iter().map(|&(source, si, _)| self.named(source, si).map_or(0, |s| title_heard(s.1, &self.long_words))).collect();
        for (r, times) in ranked.iter_mut().zip(&sung) {
            r.2 *= title_weight(*times);
        }
        if let Some(p) = &self.pack {
            let heard = p.index.some_grams(&self.long_words);
            for (_, si, score) in ranked.iter_mut().filter(|r| r.0 == Source::Pack) {
                *score *= p.index.holds_heard(*si, &heard);
            }
        }
        ranked.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal).then(a.1.cmp(&b.1)));
        for &(source, si, score) in ranked.iter().take_while(|s| s.2 >= SUGGEST_BAR).take(SUGGEST_LOOK) {
            let Some((id, title, author)) = self.named(source, si) else { continue };
            // A medley's words are its songs' words: the one being sung is the song to put up, not a recording of three. (The church's
            // own medley stays the church's: the song put in its place would be the pack's.)
            let (id, title, author) = (source == Source::Pack && songs.len() < SUGGEST_KEEP).then(|| self.song_of_medley(title, &ranked)).flatten().unwrap_or((id, title, author));
            let key = upload_key(title, author);
            if source == Source::Pack && (self.held.contains(&song_key(title)) || self.held.contains(&key)) {
                continue;
            }
            // Another upload of a song listed already: the plainer title names it, if it fits nearly as well.
            if let Some(s) = songs.iter_mut().find(|s| upload_key(&s.title, &s.author) == key) {
                if s.source == source && title.chars().count() < s.title.chars().count() && score >= s.score * SUGGEST_PLAINER {
                    (s.id, s.title, s.author) = (id.into(), title.into(), author.into());
                    s.titled = title_heard(title, &self.long_words) > 0;
                }
                continue;
            }
            // A recording of a song listed already under another title: one song, by its best known name if that fits nearly as well.
            let known = self.known(source, si);
            if let Some(i) = of.iter().position(|o| o.0 == source && self.same_words(source, o.1, si)) {
                if known > of[i].2 && score >= songs[i].score * SUGGEST_PLAINER && title_heard(&songs[i].title, &self.long_words) == 0 {
                    of[i].2 = known;
                    (songs[i].id, songs[i].title, songs[i].author) = (id.into(), title.into(), author.into());
                    songs[i].titled = title_heard(title, &self.long_words) > 0;
                }
                continue;
            }
            if songs.len() < SUGGEST_KEEP {
                songs.push(SongOffer { source, id: id.into(), title: title.into(), author: author.into(), line: String::new(), lines: 0, score, versions: Vec::new(), titled: title_heard(title, &self.long_words) > 0 });
                of.push((source, si, known));
            }
        }
        self.likely.show(songs)
    }

    /// Whether the words are coming as fast as talk (`TALK_WORDS_PER_SEC`), counting this final heard at `now`.
    fn talking(&mut self, text: &str, now: u64) -> bool {
        self.pace.push_back((now, text.split_whitespace().count()));
        while self.pace.front().is_some_and(|(at, _)| now.saturating_sub(*at) > TALK_WINDOW_MS) {
            self.pace.pop_front();
        }
        // Over the time actually heard: the words after the oldest final, since it ended (a window that began in silence
        // would otherwise dilute talk). Under `TALK_MIN_SPAN_MS` there's too little to judge.
        let Some(&(first, _)) = self.pace.front() else { return false };
        let span = now.saturating_sub(first);
        if span < TALK_MIN_SPAN_MS {
            return false;
        }
        let words: usize = self.pace.iter().skip(1).map(|(_, n)| *n).sum();
        words as f64 * 1000.0 / span as f64 > TALK_WORDS_PER_SEC
    }

    /// One final heard at `now`; `singing` is the singing check's state.
    pub fn hear(&mut self, text: &str, now: u64, singing: bool) -> Option<SongHeard> {
        // Talk over music isn't singing, whatever the singing check says.
        self.talk = self.talking(text, now);
        if self.library.is_none() && self.pack.is_none() {
            return None;
        }
        let singing = singing && !self.talk;
        let lib = self.library.as_mut().map(|l| l.feed(text, now)).unwrap_or_default();
        let pack = self.pack.as_mut().map(|p| p.feed(text, now)).unwrap_or_default();
        let matched = !lib.is_empty() || !pack.is_empty();
        let strong = pack.iter().any(|m| m.lines >= QUIET_PACK_LINES && m.score >= QUIET_PACK_SCORE) || lib.iter().any(|m| m.lines >= QUIET_LIBRARY_LINES && m.score >= QUIET_LIBRARY_SCORE);
        let shown = !self.likely.shown.is_empty();
        let mut out = SongHeard { matched, strong, offers: Vec::new(), suggestions: self.suggest(text, now, singing) };
        self.suggested_at.retain(|_, at| now.saturating_sub(*at) < AGREED_MS);
        for o in &out.suggestions {
            self.suggested_at.insert(upload_key(&o.title, &o.author), now);
        }
        // One song at a time, the best of them: a list of candidates is decision fatigue. The others stay eligible for the next line.
        let fresh = |offered_at: &HashMap<String, u64>, m: &Match| {
            !offered_at.get(&song_key(&m.title)).is_some_and(|at| now.saturating_sub(*at) < OFFER_AGAIN_MS)
        };
        let mut candidates: Vec<(Source, &Match)> = Vec::new();
        for m in pack.iter().filter(|m| singing || (m.lines >= QUIET_PACK_LINES && m.score >= QUIET_PACK_SCORE)) {
            let agreed = m.lines >= SURE_LINES || self.suggested_at.contains_key(&upload_key(&m.title, &m.author));
            let agreed = agreed && (m.lines > 1 || out.suggestions.iter().any(|o| o.score >= ONE_LINE_SCORE && upload_key(&o.title, &o.author) == upload_key(&m.title, &m.author)));
            // A song the church holds is offered by its own path, as the church's copy.
            if agreed && !self.held.contains(&song_key(&m.title)) {
                candidates.push((Source::Pack, m));
            }
        }
        for m in lib.iter().filter(|m| singing || (m.lines >= QUIET_LIBRARY_LINES && m.score >= QUIET_LIBRARY_SCORE)) {
            candidates.push((Source::Library, m));
        }
        let best = candidates
            .into_iter()
            .filter(|(_, m)| m.score >= MIN_OFFER_SCORE && fresh(&self.offered_at, m))
            .max_by(|a, b| a.1.score.partial_cmp(&b.1.score).unwrap_or(std::cmp::Ordering::Equal));
        if let Some((source, m)) = best {
            let key = song_key(&m.title);
            self.offered_at.insert(key.clone(), now);
            // Every recording of it heard: the church's own copies first, then the pack's by other artists (one the church
            // already holds by the same artist is left out).
            let mut versions: Vec<OfferVersion> = Vec::new();
            let mine = lib.iter().filter(|x| song_key(&x.title) == key).flat_map(|x| x.versions.iter().map(|v| (Source::Library, v)));
            let pack_versions = pack.iter().filter(|x| song_key(&x.title) == key).flat_map(|x| x.versions.iter().map(|v| (Source::Pack, v)));
            for (from, v) in mine.chain(pack_versions) {
                let artist = v.author.trim().to_lowercase();
                if versions.iter().any(|o| o.id == v.id || (o.source == Source::Library && from == Source::Pack && !artist.is_empty() && o.author.trim().to_lowercase() == artist)) {
                    continue;
                }
                versions.push(OfferVersion { source: from, id: v.id.clone(), title: v.title.clone(), author: v.author.clone() });
            }
            out.offers.push(SongOffer { source, id: m.id.clone(), title: m.title.clone(), author: m.author.clone(), line: m.line.clone(), lines: m.lines, score: m.score, versions, titled: false });
        }
        // While singing: the last words heard, in any order. The church's copy first; a pack song the church holds is left to it.
        let sung = if singing {
            let lib_hit = self.library.as_ref().and_then(sung_anywhere).map(|(si, c)| (Source::Library, si, c));
            lib_hit.or_else(|| {
                let p = self.pack.as_ref()?;
                sung_anywhere(p).filter(|(si, _)| !self.held.contains(&song_key(p.index.song_title(*si)))).map(|(si, c)| (Source::Pack, si, c))
            })
        } else {
            None
        };
        self.anywhere_run = sung.map(|(src, si, _)| match self.anywhere_run {
            Some((s0, s1, n)) if s0 == src && s1 == si => (src, si, n + 1),
            _ => (src, si, 1),
        });
        if let Some((src, si, cover)) = sung {
            out.matched = true;
            let (title, author, id) = match src {
                Source::Library => {
                    let l = &self.library.as_ref().unwrap().index;
                    (l.song_title(si).to_string(), l.song_author(si).to_string(), l.song_id(si).to_string())
                }
                Source::Pack => {
                    let p = &self.pack.as_ref().unwrap().index;
                    (p.song_title(si).to_string(), p.song_author(si).to_string(), p.song_id(si).to_string())
                }
            };
            let run = self.anywhere_run.map_or(0, |r| r.2);
            let k = song_key(&title);
            let fresh = !self.offered_at.get(&k).is_some_and(|at| now.saturating_sub(*at) < OFFER_AGAIN_MS);
            if out.offers.is_empty() && run >= SINGING_ANYWHERE_RUN && fresh {
                self.offered_at.insert(k, now);
                let versions = vec![OfferVersion { source: src, id: id.clone(), title: title.clone(), author: author.clone() }];
                out.offers.push(SongOffer { source: src, id, title, author, line: String::new(), lines: 0, score: cover, versions, titled: false });
            }
        }
        // A list shown that is empty now is news too.
        if out.matched || !out.offers.is_empty() || !out.suggestions.is_empty() || shown {
            Some(out)
        } else {
            None
        }
    }
}

/// The church's songs scored on their own (what `Songs` runs inside the engine): for tests and tools.
pub struct LibraryMatcher(Scorer<Library>);

impl LibraryMatcher {
    pub fn new(songs: Vec<SongEntry>) -> LibraryMatcher {
        LibraryMatcher(Scorer::new(Arc::new(Library::build(songs)), Config::default()))
    }
    pub fn feed(&mut self, text: &str, now: u64) -> Vec<Match> {
        self.0.feed(text, now)
    }
    pub fn reset(&mut self) {
        self.0.reset();
    }
}

/// The worship pack scored on its own: for tests and tools.
pub struct PackMatcher(Scorer<Pack>);

impl PackMatcher {
    pub fn new(pack: PackHandle) -> PackMatcher {
        PackMatcher(Scorer::new(pack.0, Config::default()))
    }
    pub fn feed(&mut self, text: &str, now: u64) -> Vec<Match> {
        self.0.feed(text, now)
    }
    pub fn reset(&mut self) {
        self.0.reset();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uploads_of_one_song_share_a_name_and_other_songs_do_not() {
        let k = upload_key("So Will I (100 Billion X)", "Hillsong Worship");
        assert_eq!(upload_key("So Will I (100 Billion X) Official Lyric Video", "Hillsong UNITED"), k);
        assert_eq!(upload_key("Hosanna - Hillsong Worship", "Hillsong Worship"), upload_key("Hosanna", "Hillsong"));
        assert_eq!(upload_key("ADONAI  |  NATHANIEL BASSEY", "Nathaniel Bassey"), "adonai");
        assert_ne!(upload_key("We Live for You", ""), upload_key("We Cover the Earth", ""), "those words belong to the name inside it");
        assert_ne!(upload_key("Holy", ""), upload_key("Holy Forever", ""));
        assert_eq!(upload_key("Live", ""), "live");
    }

    #[test]
    fn a_title_alone_does_not_make_a_song_worship_and_listed_artists_never_are() {
        let song = |id: &str, title: &str, author: &str| PackSong { id: id.into(), title: title.into(), author: author.into(), known: None };
        let pack = Pack { songs: vec![song("1", "Arise", "Don Moen"), song("2", "Joy", "Chandler Moore"), song("3", "Feelings", "Chandler Moore"), song("4", "Refiner", "Maverick City Music, Chandler Moore"), song("5", "We Pray", "Coldplay & Burna Boy")], ..Pack::empty() };
        let asked = [("9", "Arise", "Mavins"), ("9", "Arise", "Some Pop Group"), ("9", "Arise (Live)", "Don Moen"), ("9", "Omemma", "Chandler Moore"), ("9", "Other", "Don Moen"), ("4", "Refiner", ""), ("5", "We Pray", "Coldplay & Burna Boy"), ("9", "Joy", "Chandler Moore, Justin Bieber")];
        assert_eq!(pack.holds(&asked), [false, false, true, true, false, true, false, false]);
    }

    #[test]
    fn a_medley_gives_way_to_its_song_that_was_heard() {
        let song = |id: &str, title: &str| PackSong { id: id.into(), title: title.into(), author: "A".into(), known: None };
        let pack = Pack { songs: vec![song("m", "Is He Worthy/ Agnus Dei / We Fall Down"), song("w", "Is He Worthy?"), song("f", "We Fall Down"), song("o", "Other")], ..Pack::empty() };
        let mut s = Songs::default();
        s.set_pack(PackHandle(Arc::new(pack)));
        let ranked = [(Source::Pack, 0, 9.0), (Source::Pack, 3, 5.0), (Source::Pack, 1, 2.0), (Source::Pack, 2, 1.0)];
        assert_eq!(s.song_of_medley("Is He Worthy/ Agnus Dei / We Fall Down", &ranked).map(|x| x.0), Some("w"));
        assert_eq!(s.song_of_medley("Is He Worthy/ Agnus Dei / We Fall Down", &ranked[..2]), None, "none of its songs was heard: the medley stays");
        assert_eq!(s.song_of_medley("Other", &ranked), None);
    }

    #[test]
    fn the_lines_of_each_gram_come_back_as_they_were_put_in() {
        let lists = [vec![0, 1, 127, 128, 16_511, 16_512, 2_023_731, u32::MAX], vec![], vec![5], vec![0]];
        let mut kept = LineLists::default();
        lists.iter().for_each(|l| kept.push(l.iter().copied()));
        for (gram, lines) in lists.iter().enumerate() {
            assert_eq!(kept.of(gram).collect::<Vec<_>>(), *lines);
        }
    }

    #[test]
    fn recordings_of_one_song_are_one_and_the_song_holding_more_of_what_was_heard_weighs_more() {
        let lines = ["the river runs beside the garden wall", "every morning finds the shepherd singing", "lanterns burning over quiet water", "carry all the children safely over"];
        let other = ["mountains answer when the thunder rises", "seven trumpets sounding from the tower", "bread and honey on the pilgrim table", "gather every nation to the valley"];
        let texts = [lines.to_vec(), [&lines[..], &["one more line the second singer added"]].concat(), other.to_vec()];
        let mut lists: std::collections::BTreeMap<u32, Vec<u32>> = Default::default();
        let mut line_song = Vec::new();
        for (si, t) in texts.iter().enumerate() {
            for l in t {
                let s = tokenize_keys(l, None).concat();
                for h in gram_hashes(&s, 3, 1) {
                    lists.entry(h).or_default().push(line_song.len() as u32);
                }
                line_song.push(si as u32);
            }
        }
        let mut held_by = LineLists::default();
        lists.values().for_each(|l| held_by.push(l.iter().copied()));
        let hashes: Vec<u32> = lists.keys().copied().collect();
        let (words_of, words_from) = some_words(3, &hashes, &held_by, &line_song);
        let pack = Pack { hashes, weights: vec![1.0; lists.len()], held_by, line_song, words_of, words_from, ..Pack::empty() };
        assert!(pack.same_words(0, 1) && pack.same_words(1, 0));
        assert!(!pack.same_words(0, 2));
        let heard = pack.some_grams(&tokenize_keys("lanterns burning over quiet water carry all the children", None));
        assert!(pack.holds_heard(0, &heard) > 3.0 * pack.holds_heard(2, &heard));
        assert_eq!(pack.holds_heard(0, &[]), 1.0, "nothing to go by changes nothing");
    }

    #[test]
    fn a_typed_title_is_found_from_any_part_and_with_words_beside_it() {
        let score = |typed: &str| match by_title(typed, "great is thy faithfulness", "Carrie Underwood & CeCe Winans") {
            ByTitle::Fits(s) => s,
            _ => 0.0,
        };
        assert_eq!(score("great is thy faithfulness"), TITLE_SCORE);
        assert_eq!(score("great is thy"), TITLE_START_SCORE);
        assert_eq!((score("thy faithfulness"), score("faithf")), (TITLE_PART_SCORE, TITLE_PART_SCORE));
        assert_eq!((score("great is thy faithfulness cece"), score("carrie underwood great is thy faithfulness")), (TITLE_ARTIST_SCORE, TITLE_ARTIST_SCORE));
        assert_eq!((score("faithfulness winans"), score("cece great faithfulness")), (TITLE_PART_SCORE, TITLE_PART_SCORE));
        assert_eq!((score("fulness"), score("winans"), score("great is our god")), (0.0, 0.0, 0.0), "the end of a word, an artist alone, another title");
        assert_eq!(by_title("morning by morning great is thy faithfulness", "great is thy faithfulness", ""), ByTitle::Beside("morning by morning".into()));
        assert_eq!(by_title("holy", "holy forever", ""), ByTitle::Fits(TITLE_START_SCORE));
    }

    #[test]
    fn a_title_counts_when_it_is_sung_whole() {
        let heard = tokenize_keys("one more time see how far you brought us see how far", None);
        assert_eq!(title_heard("See How Far (Live)", &heard), 2);
        assert_eq!(title_heard("See How Far You Fell", &heard), 0);
        assert_eq!(title_heard("How Far", &heard), 0);
    }

    #[test]
    fn a_song_heard_early_in_a_long_stretch_is_found() {
        let mut s = Songs::default();
        let song = |id: &str, title: &str, lines: &[&str]| SongEntry { id: id.into(), title: title.into(), author: String::new(), lang: None, lines: lines.iter().map(|l| l.to_string()).collect() };
        s.set_library(vec![song("w", "Lanterns", &["lanterns burning over quiet water", "carry all the children safely over"]), song("o", "Mountains", &["mountains answer when the thunder rises"])]);
        let heard = "lanterns burning over quiet water carry all the children safely over now everybody jump one more time come on somebody shout and dance and make some noise tonight";
        assert_eq!(s.suggest(heard, 1000, true).first().map(|x| x.title.clone()).as_deref(), Some("Lanterns"));
        let stuttered = format!("lanterns {}burning over quiet water", "you ".repeat(40));
        assert_eq!(s.fresh().suggest(&stuttered, 1000, true).first().map(|x| x.title.clone()).as_deref(), Some("Lanterns"));
    }

    #[test]
    fn a_library_song_deleted_while_it_is_sung_is_no_trouble() {
        let song = |id: &str, title: &str, line: &str| SongEntry { id: id.into(), title: title.into(), author: String::new(), lang: None, lines: vec![line.into()] };
        let (first, last) = (song("o", "Mountains", "mountains answer when the thunder rises"), song("w", "Lanterns", "lanterns burning over quiet water carry all the children"));
        let mut s = Songs::default();
        s.set_library(vec![first.clone(), last]);
        assert!(!s.suggest("lanterns burning over quiet water carry all the children", 1000, true).is_empty());
        s.set_library(vec![first]);
        assert!(s.suggest("lanterns burning over quiet water carry all the children", 2000, true).is_empty());
        assert_eq!(s.suggest("mountains answer when the thunder rises", 3000, true).first().map(|x| x.title.clone()).as_deref(), Some("Mountains"));
    }

    #[test]
    fn a_list_of_songs_holds_still_while_they_stay_likely() {
        let song = |t: &str| SongOffer { source: Source::Pack, id: t.into(), title: t.into(), author: String::new(), line: String::new(), lines: 0, score: 5.0, versions: vec![], titled: false };
        let show = |l: &mut Likely, t: &[&str]| l.show(t.iter().map(|x| song(x)).collect()).into_iter().map(|s| s.title).collect::<Vec<_>>();
        let mut l = Likely::default();
        assert_eq!(show(&mut l, &["a", "b", "c", "d"]), ["a", "b", "c"]);
        assert_eq!(show(&mut l, &["b", "d", "a", "c"]), ["a", "b", "c"], "each keeps its place");
        assert_eq!(show(&mut l, &["e", "b", "a", "d", "c"]), ["a", "b", "e"], "a new best song always shows, in place of the least likely");
        assert_eq!(show(&mut l, &["e", "b"]), ["b", "e"], "one no longer likely leaves");
    }
}
