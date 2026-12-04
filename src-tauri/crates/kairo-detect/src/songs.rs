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

use std::collections::{HashMap, HashSet};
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

// ── titles ──────────────────────────────────────────────────────────────────────────────────────

/// A title with what marks a variant taken off, so "Mercy Said No (Dedicated To Ronald)", "CeCe Winans: Mercy Said No" and
/// "Mercy Said No [Trax]" are one song.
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
    let s = t.to_lowercase();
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

struct LineKeys {
    text: String,
    s: String,
    words: usize,
}

/// The lines of a song as the matcher sees them: space-free keys, one entry per distinct text.
fn song_lines(lines: &[String], lang: Option<&str>) -> Vec<LineKeys> {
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

/// A title as one song's name, whatever its spacing and punctuation: "Waymaker" and "Way Maker" are one song.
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
        let sis: Vec<usize> = self.evidence.keys().copied().collect();
        for si in sis {
            let by_line = self.evidence.get_mut(&si).unwrap();
            by_line.retain(|_, e| now.saturating_sub(e.at) <= cfg.memory_ms);
            if by_line.is_empty() {
                continue;
            }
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

fn gram_n(s: &str) -> usize {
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
}

// ── the worship pack: thousands of songs, no lyric text ─────────────────────────────────────────

/// The pack's song table entry.
#[derive(Clone, Debug, PartialEq, serde::Deserialize)]
pub struct PackSong {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub author: String,
}

#[derive(serde::Deserialize)]
struct PackHead {
    version: u32,
    sample: u32,
    songs: Vec<PackSong>,
    lines: usize,
    grams: usize,
    postings: usize,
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
    offsets: Vec<u32>,
    postings: Vec<u32>,
    line_song: Vec<u32>,
    line_total: Vec<f32>,
    line_words: Vec<u8>,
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

fn gram_hashes(s: &str, n: usize, sample: u32) -> HashSet<u32> {
    let c: Vec<char> = s.chars().collect();
    let mut out = HashSet::new();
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

impl Pack {
    pub fn empty() -> Pack {
        Pack { sample: 1, songs: vec![], hashes: vec![], weights: vec![], offsets: vec![0], postings: vec![], line_song: vec![], line_total: vec![], line_words: vec![] }
    }

    pub fn song_count(&self) -> usize {
        self.songs.len()
    }

    /// Which of these songs (id "lrclib:123", title) the pack holds: that recording, or a song of the same title (the pack keeps
    /// one recording of a song, and the lyrics source may answer with another).
    pub fn holds(&self, songs: &[(&str, &str)]) -> Vec<bool> {
        let ids: std::collections::HashSet<&str> = self.songs.iter().map(|s| s.id.as_str()).collect();
        let titles: std::collections::HashSet<String> = self.songs.iter().map(|s| norm_title(&s.title)).collect();
        songs.iter().map(|(id, title)| ids.contains(id) || (!title.is_empty() && titles.contains(&norm_title(title)))).collect()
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
        let mut at = 0usize;
        let mut next = || -> Result<u64, String> {
            let (mut v, mut m) = (0u64, 1u64);
            loop {
                let b = *lists.get(at).ok_or("worship pack lists are cut short")?;
                at += 1;
                v += (b & 127) as u64 * m;
                m = m.saturating_mul(128);
                if b & 128 == 0 {
                    return Ok(v);
                }
            }
        };
        let mut offsets = vec![0u32; head.grams + 1];
        let mut postings = Vec::with_capacity(head.postings);
        for i in 0..head.grams {
            let n = next()? as usize;
            let mut prev = 0u64;
            for _ in 0..n {
                prev += next()?;
                postings.push(prev as u32);
            }
            offsets[i + 1] = offsets[i] + n as u32;
        }
        let mut line_song = Vec::with_capacity(head.lines);
        let mut song = 0u64;
        for _ in 0..head.lines {
            song += next()?;
            line_song.push(song as u32);
        }
        if line_song.iter().any(|s| *s as usize >= head.songs.len().max(1) && !head.songs.is_empty()) || postings.iter().any(|l| *l as usize >= head.lines) {
            return Err("worship pack points outside itself".into());
        }
        Ok(Pack { sample: head.sample.max(1), songs: head.songs, hashes, weights, offsets, postings, line_song, line_total, line_words })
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
        // A typed title, or the start of one, is that song, above a line of its words: a title is often not sung
        // ("Oluwatosin" found nothing by its title, owner, 30 Nov 2026).
        let typed = norm_title(text);
        if typed.chars().count() >= 3 {
            let start = format!("{typed} ");
            for (si, song) in self.songs.iter().enumerate() {
                let title = norm_title(&song.title);
                let score = if title == typed {
                    TITLE_SCORE
                } else if title.starts_with(&start) || (typed.chars().count() >= 5 && title.starts_with(&typed)) {
                    TITLE_START_SCORE
                } else {
                    continue;
                };
                match best.iter_mut().find(|b| b.0 == si) {
                    Some(b) => b.1 = b.1.max(score),
                    None => best.push((si, score)),
                }
            }
        }
        best.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
        // One result per song: per title and artist ("Oluwatosin" is two different songs, by Greatman Takit and by TKeyz).
        let mut seen: Vec<(String, String)> = Vec::new();
        let mut out = Vec::new();
        for (si, score) in best {
            let title = self.song_title(si).to_string();
            let n = norm_title(&title);
            let by = self.song_author(si).trim().to_lowercase();
            if seen.iter().any(|(x, a)| a == &by && (x == &n || x.starts_with(&format!("{n} ")) || n.starts_with(&format!("{x} ")))) {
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

/// A typed phrase that a song holds anywhere, in any order, must cover this share of the phrase's letter-runs (by rarity)…
const ANYWHERE_COVER: f64 = 0.9;
/// …and single out no more songs than this, or it says too little to name one.
const ANYWHERE_MAX_SONGS: usize = 10;
/// Where such a song ranks: below a whole line typed word for word (about 0.86), above the bar of 0.7.
const ANYWHERE_SCORE: f64 = 0.82;

impl Pack {
    /// The songs that hold the typed words anywhere in their lines, in any order: each word's own letter-runs (not across words,
    /// whose order differs) weighted by rarity, the share of them a song holds. `(song, share)` for songs at or above `min`.
    fn held_anywhere(&self, keys: &[String], min: f64) -> Vec<(usize, f64)> {
        let mut total = 0.0f64;
        let mut per_song: HashMap<usize, f64> = HashMap::new();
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
                let wt = self.weights[at] as f64;
                total += wt;
                let mut songs: HashSet<usize> = HashSet::new();
                for p in self.offsets[at] as usize..self.offsets[at + 1] as usize {
                    songs.insert(self.line_song[self.postings[p] as usize] as usize);
                }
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
}

impl Index for Pack {
    fn score_window(&self, window: &[String], cfg: &Config) -> Vec<Scored> {
        let s: String = window.concat();
        if s.chars().count() < cfg.min_window_chars {
            return Vec::new();
        }
        let wg = gram_hashes(&s, gram_n(&s), self.sample);
        let mut w = 0.0f64;
        let mut hit: HashMap<usize, f64> = HashMap::new();
        for h in wg {
            let Ok(at) = self.hashes.binary_search(&h) else { continue };
            let wt = self.weights[at] as f64;
            w += wt;
            for k in self.offsets[at] as usize..self.offsets[at + 1] as usize {
                *hit.entry(self.postings[k] as usize).or_insert(0.0) += wt;
            }
        }
        if w <= 0.0 {
            return Vec::new();
        }
        let mut out: Vec<Scored> = hit
            .into_iter()
            .filter_map(|(li, i)| {
                let score = (2.0 * i) / (w + self.line_total[li] as f64);
                (score >= cfg.min_line_score && i >= cfg.min_line_mass).then_some(Scored { li, score })
            })
            .collect();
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
}

// ── what the engine offers ──────────────────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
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

pub struct Songs {
    library: Option<Scorer<Library>>,
    pack: Option<Scorer<Pack>>,
    held: HashSet<String>,
    offered_at: HashMap<String, u64>,
    /// The song the any-order match singled out on the last finals, and on how many in a row.
    anywhere_run: Option<(Source, usize, u32)>,
}

impl Default for Songs {
    fn default() -> Self {
        Songs { library: None, pack: None, held: HashSet::new(), offered_at: HashMap::new(), anywhere_run: None }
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
    /// The church's songs, replacing the last set. What was heard is kept only if the set is the same size (a refresh).
    pub fn set_library(&mut self, songs: Vec<SongEntry>) {
        self.held = songs.iter().map(|s| song_key(&s.title)).collect();
        self.library = if songs.is_empty() { None } else { Some(Scorer::new(Arc::new(Library::build(songs)), Config::default())) };
    }

    pub fn set_pack(&mut self, pack: PackHandle) {
        // A pack with no songs is no pack.
        self.pack = if pack.0.song_count() == 0 { None } else { Some(Scorer::new(pack.0, Config::default())) };
    }

    /// The same songs and pack with nothing heard and nothing offered yet (a new service, or an engine started again).
    pub fn fresh(&self) -> Songs {
        Songs { library: self.library.as_ref().map(Scorer::fresh), pack: self.pack.as_ref().map(Scorer::fresh), held: self.held.clone(), offered_at: HashMap::new(), anywhere_run: None }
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
    }

    /// One final heard at `now`; `singing` is the singing check's state.
    pub fn hear(&mut self, text: &str, now: u64, singing: bool) -> Option<SongHeard> {
        if self.library.is_none() && self.pack.is_none() {
            return None;
        }
        let lib = self.library.as_mut().map(|l| l.feed(text, now)).unwrap_or_default();
        let pack = self.pack.as_mut().map(|p| p.feed(text, now)).unwrap_or_default();
        let matched = !lib.is_empty() || !pack.is_empty();
        let strong = pack.iter().any(|m| m.lines >= QUIET_PACK_LINES && m.score >= QUIET_PACK_SCORE) || lib.iter().any(|m| m.lines >= QUIET_LIBRARY_LINES && m.score >= QUIET_LIBRARY_SCORE);
        let mut out = SongHeard { matched, strong, offers: Vec::new() };
        // One song at a time, the best of them: a list of candidates is decision fatigue. The others stay eligible for the next line.
        let fresh = |offered_at: &HashMap<String, u64>, m: &Match| {
            !offered_at.get(&song_key(&m.title)).is_some_and(|at| now.saturating_sub(*at) < OFFER_AGAIN_MS)
        };
        let mut candidates: Vec<(Source, &Match)> = Vec::new();
        for m in pack.iter().filter(|m| singing || (m.lines >= QUIET_PACK_LINES && m.score >= QUIET_PACK_SCORE)) {
            // A song the church holds is offered by its own path, as the church's copy.
            if !self.held.contains(&song_key(&m.title)) {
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
            out.offers.push(SongOffer { source, id: m.id.clone(), title: m.title.clone(), author: m.author.clone(), line: m.line.clone(), lines: m.lines, score: m.score, versions });
        }
        // While singing: the last words heard, in any order. The church's copy first; a pack song the church holds is left to it.
        let sung = if singing {
            let lib_hit = self.library.as_ref().and_then(sung_anywhere).map(|(si, c)| (Source::Library, si, c));
            lib_hit.or_else(|| {
                let p = self.pack.as_ref()?;
                sung_anywhere(p).filter(|(si, _)| !self.held.contains(&p.index.song_title(*si).trim().to_lowercase())).map(|(si, c)| (Source::Pack, si, c))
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
            let k = norm_title(&title);
            let fresh = !self.offered_at.get(&k).is_some_and(|at| now.saturating_sub(*at) < OFFER_AGAIN_MS);
            if out.offers.is_empty() && run >= SINGING_ANYWHERE_RUN && fresh {
                self.offered_at.insert(k, now);
                let versions = vec![OfferVersion { source: src, id: id.clone(), title: title.clone(), author: author.clone() }];
                out.offers.push(SongOffer { source: src, id, title, author, line: String::new(), lines: 0, score: cover, versions });
            }
        }
        if out.matched || !out.offers.is_empty() {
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
