//! The songs planned for the service (the open playlist's), matched against their own words while they are still being sung.
//!
//! A praise leader sings a song a minute, and naming a song out of 71,000 takes most of that. Out of the few that were planned it
//! takes a line or two (owner's go, 22 Dec 2026). The page decides when one is far enough ahead (song_choice.js `planned`), and
//! only when none is does it turn to the songs of the whole pack (songs.rs `suggest`).

use crate::songs::{gram_hashes, gram_n, song_lines, title_heard, title_weight, tokenize_keys, without_stutter, Likely, Pack, SongEntry, SongOffer, Source, SUGGEST_LONG_WORDS, SUGGEST_MIN_WORDS, SUGGEST_PART, SUGGEST_WORDS};
use std::collections::{BTreeSet, HashMap};

/// New words of an unfinished sentence that are worth looking at the songs again.
const LIVE_WORDS: usize = 3;
/// More songs than this are a collection, not a plan: tested on 47.
const PLANNED_MOST: usize = 60;
/// Under this a song is not worth naming.
const PLANNED_BAR: f64 = 1.0;
const PLANNED_MAX: usize = 3;
/// How telling a letter-run is that no song of the pack has, and any at all when there is no pack to judge by.
const UNKNOWN_RUN: f64 = 1.0;
const NO_PACK_RUN: f64 = 0.5;

struct Line {
    song: usize,
    text: String,
    runs: BTreeSet<u32>,
    total: f64,
}

#[derive(Default)]
pub(crate) struct Planned {
    songs: Vec<SongEntry>,
    lines: Vec<Line>,
    /// How telling each letter-run of these songs is, by how rare it is in the whole pack: "Lord" says little, however few songs are planned.
    weights: HashMap<u32, f64>,
    /// Every letter-run of each song.
    runs: Vec<BTreeSet<u32>>,
    likely: Likely,
    last_words: Vec<String>,
    long_words: Vec<String>,
    /// How many words of the sentence being sung were matched already.
    had: usize,
}

impl Planned {
    pub fn set(&mut self, songs: Vec<SongEntry>, pack: Option<&Pack>) {
        *self = Planned::default();
        if songs.len() > PLANNED_MOST {
            return;
        }
        for (song, s) in songs.iter().enumerate() {
            for l in song_lines(&s.lines, s.lang.as_deref()) {
                self.lines.push(Line { song, runs: gram_hashes(&l.s, gram_n(&l.s), 1), text: l.text, total: 0.0 });
            }
        }
        self.songs = songs;
        self.weigh(pack);
    }

    /// The pack came, or changed: the same songs, weighed by it.
    pub fn weigh(&mut self, pack: Option<&Pack>) {
        self.weights = self.lines.iter().flat_map(|l| &l.runs).map(|&r| (r, pack.map_or(NO_PACK_RUN, |p| p.weight_of(r).unwrap_or(UNKNOWN_RUN)))).collect();
        self.runs = vec![BTreeSet::new(); self.songs.len()];
        for l in &mut self.lines {
            l.total = l.runs.iter().map(|r| self.weights[r]).sum();
            self.runs[l.song].extend(&l.runs);
        }
    }

    /// The same songs with nothing heard yet.
    pub fn fresh(&self, pack: Option<&Pack>) -> Planned {
        let mut p = Planned::default();
        p.set(self.songs.clone(), pack);
        p
    }

    /// The planned songs that these words could be, best first. `done`: the sentence is finished; until then `None` means too little
    /// is new to say.
    pub fn hear(&mut self, text: &str, done: bool, now: u64, singing: bool, pack: Option<&Pack>) -> Option<Vec<SongOffer>> {
        if self.lines.is_empty() {
            return None;
        }
        // The last word of an unfinished sentence may still be growing.
        let whole = if done { text } else { text.trim_end().rsplit_once(char::is_whitespace)?.0 };
        let mut keys = without_stutter(tokenize_keys(whole, None));
        let new = keys.split_off(self.had.min(keys.len()));
        if !done && new.len() < LIVE_WORDS {
            return None;
        }
        self.had = if done { 0 } else { self.had + new.len() };
        if !singing {
            // Talk before a song is not words the song should hold (`Songs::suggest`).
            self.long_words.clear();
            keep_last(&mut self.last_words, &new, SUGGEST_WORDS[2]);
            return Some(Vec::new());
        }
        keep_last(&mut self.long_words, &new, SUGGEST_LONG_WORDS);
        for part in new.chunks(SUGGEST_PART) {
            keep_last(&mut self.last_words, part, SUGGEST_WORDS[2]);
            if self.last_words.len() >= SUGGEST_MIN_WORDS {
                let (lines, weights) = (&self.lines, &self.weights);
                self.likely.hear(Source::Pack, |keys| fits(lines, weights, pack, keys), &self.last_words, now);
            }
        }
        Some(self.ranked(now, pack))
    }

    /// What was just heard was talk, though music was playing: not words the song sung next should hold.
    pub fn forget_talk(&mut self) {
        self.long_words.clear();
    }

    fn ranked(&mut self, now: u64, pack: Option<&Pack>) -> Vec<SongOffer> {
        let heard = weighed(&self.long_words, &self.weights, pack);
        let all: f64 = heard.iter().map(|h| h.1).sum();
        let mut out: Vec<(usize, f64)> = self
            .likely
            .ranked(now)
            .into_iter()
            .map(|(_, si, score)| {
                let held: f64 = heard.iter().filter(|h| self.runs[si].contains(&h.0)).map(|h| h.1).sum();
                let holds = if all > 0.0 { crate::songs::holds(held / all, self.runs[si].len()) } else { 1.0 };
                (si, score * holds * title_weight(title_heard(&self.songs[si].title, &self.long_words)))
            })
            .filter(|s| s.1 >= PLANNED_BAR)
            .collect();
        out.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
        out.truncate(PLANNED_MAX);
        out.into_iter()
            .map(|(si, score)| {
                let s = &self.songs[si];
                let line = self.likely.line_now(Source::Pack, si).map_or(String::new(), |li| self.lines[li].text.clone());
                SongOffer { source: Source::Library, id: s.id.clone(), title: s.title.clone(), author: s.author.clone(), line, lines: 0, score, versions: Vec::new(), titled: false }
            })
            .collect()
    }
}

fn keep_last(words: &mut Vec<String>, new: &[String], most: usize) {
    words.extend(new.iter().cloned());
    words.drain(..words.len().saturating_sub(most));
}

/// The letter-runs heard that any song has, planned or not, and how telling each is.
fn weighed(keys: &[String], weights: &HashMap<u32, f64>, pack: Option<&Pack>) -> Vec<(u32, f64)> {
    let s = keys.concat();
    gram_hashes(&s, gram_n(&s), 1).into_iter().filter_map(|r| Some((r, weights.get(&r).copied().or_else(|| pack.map_or(Some(NO_PACK_RUN), |p| p.weight_of(r)))?))).collect()
}

fn fits(lines: &[Line], weights: &HashMap<u32, f64>, pack: Option<&Pack>, keys: &[String]) -> Vec<(usize, usize, f64)> {
    let heard = weighed(keys, weights, pack);
    let all: f64 = heard.iter().map(|h| h.1).sum();
    crate::songs::best_fits(lines.iter().enumerate().filter_map(|(li, l)| {
        let shared: f64 = heard.iter().filter(|h| l.runs.contains(&h.0)).map(|h| h.1).sum();
        Some((l.song, li, crate::songs::line_fit(shared, all, l.total)?))
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan() -> Planned {
        let song = |id: &str, title: &str, lines: &[&str]| SongEntry { id: id.into(), title: title.into(), author: String::new(), lang: None, lines: lines.iter().map(|l| l.to_string()).collect() };
        let mut p = Planned::default();
        p.set(vec![song("a", "Lanterns", &["lanterns burning over quiet water", "carry all the children safely over"]), song("b", "Mountains", &["mountains answer when the thunder rises"])], None);
        p
    }

    #[test]
    fn a_planned_song_is_named_before_its_line_is_finished() {
        let mut p = plan();
        assert_eq!(p.hear("lanterns burning", false, 1000, true, None), None);
        let songs = p.hear("lanterns burning over quiet wat", false, 2000, true, None).unwrap();
        assert_eq!((songs[0].id.as_str(), songs[0].line.as_str()), ("a", "lanterns burning over quiet water"));
    }

    #[test]
    fn a_word_is_matched_once_and_the_next_sentence_starts_afresh() {
        let mut p = plan();
        p.hear("lanterns burning over quiet water", false, 1000, true, None);
        assert_eq!(p.had, 4);
        p.hear("lanterns burning over quiet water", true, 2000, true, None);
        assert_eq!((p.had, p.last_words.len()), (0, 5));
    }

    #[test]
    fn talk_and_other_songs_name_nothing() {
        let mut p = plan();
        assert_eq!(p.hear("lanterns burning over quiet water", true, 1000, false, None), Some(Vec::new()));
        assert_eq!(plan().hear("please turn to your neighbour and greet them warmly", true, 1000, true, None), Some(Vec::new()));
    }

    #[test]
    fn a_whole_collection_is_not_a_plan() {
        let mut p = Planned::default();
        p.set((0..=PLANNED_MOST).map(|i| SongEntry { id: i.to_string(), title: format!("Song {i}"), author: String::new(), lang: None, lines: vec!["lanterns burning over quiet water".into()] }).collect(), None);
        assert_eq!(p.hear("lanterns burning over quiet water", true, 1000, true, None), None);
    }
}
