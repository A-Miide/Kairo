//! Guide-track section calls: the spoken cues a multitrack's guide plays a bar before each section
//! ("Chorus, two, three, four", or just "Chorus"). Words in, calls out: when each call's section
//! starts, and which of the song's sections it means. No audio and no app here, so tests can run it.
//!
//! Ported logic (`Sources/CueScreens/Sync/GuideCalls.swift`), Apache License 2.0: the credit, licence
//! and NOTICE are in docs/THIRD_PARTY.md and licenses/ported-apache-2.0. Changed for
//! Kairo: words come from Kairo's own speech engine, whose settled words carry no times, so
//! `WordClock` gives them the moment they were first heard. Matching a call to a song's sections
//! lives with the songs, in `src/section_cues.js`. The rules are otherwise the original's, checked
//! case by case against it (docs/BAND_SYNC.md, "Checked against the original").

/// A heard word, with when it started and ended (seconds, the listener's clock).
#[derive(Clone, Debug, PartialEq)]
pub struct Word {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

impl Word {
    pub fn new(start: f64, text: &str) -> Word {
        Word { start, end: start, text: text.to_string() }
    }
}

/// A section call heard on the guide.
#[derive(Clone, Debug, PartialEq)]
pub struct Call {
    /// "Verse 2", "Chorus", "Pre-Chorus"; `None` for a count with no name ("two, three, four").
    pub name: Option<String>,
    /// When the call started.
    pub time: f64,
    /// When each count word after it started ("two", "three", "four").
    pub counts: Vec<f64>,
    /// The last number counted.
    pub last_count: Option<u32>,
}

/// What the guide calls each section, as heard, to the name shown. Two-word names come first.
const SECTIONS: &[(&[&str], &str)] = &[
    (&["pre", "chorus"], "Pre-Chorus"),
    (&["prechorus"], "Pre-Chorus"),
    (&["pre"], "Pre-Chorus"),
    (&["post", "chorus"], "Post-Chorus"),
    (&["postchorus"], "Post-Chorus"),
    (&["turn", "around"], "Turnaround"),
    (&["turnaround"], "Turnaround"),
    (&["turn"], "Turnaround"),
    (&["intro"], "Intro"),
    (&["verse"], "Verse"),
    (&["chorus"], "Chorus"),
    (&["refrain"], "Refrain"),
    (&["bridge"], "Bridge"),
    (&["tag"], "Tag"),
    (&["interlude"], "Interlude"),
    (&["instrumental"], "Instrumental"),
    (&["outro"], "Outro"),
    (&["ending"], "Ending"),
    (&["vamp"], "Vamp"),
    (&["breakdown"], "Breakdown"),
    (&["channel"], "Channel"),
    (&["hook"], "Hook"),
    (&["solo"], "Solo"),
    (&["coda"], "Coda"),
    (&["exhortation"], "Exhortation"),
    (&["spontaneous"], "Spontaneous"),
];

/// The section words, for the screen that says what the guide listens for.
pub const VOCABULARY: &[&str] = &[
    "Intro", "Verse", "Pre-Chorus", "Chorus", "Bridge", "Tag", "Turnaround", "Interlude", "Instrumental", "Refrain", "Outro", "Ending", "Vamp",
    "Breakdown", "Post-Chorus",
];

/// Words that sound like a number but are usually something else ("to", "for").
const HOMOPHONES: &[&str] = &["to", "too", "for", "won", "tree"];

fn number_word(t: &str) -> Option<u32> {
    Some(match t {
        "one" | "won" => 1,
        "two" | "to" | "too" => 2,
        "three" | "tree" => 3,
        "four" | "for" => 4,
        "five" => 5,
        "six" => 6,
        "seven" => 7,
        "eight" => 8,
        "nine" => 9,
        "ten" => 10,
        _ => return None,
    })
}

/// A heard word as plain lowercase tokens: "Pre-Chorus," is "pre chorus", "2." is "2".
pub fn tokens(s: &str) -> Vec<String> {
    s.to_lowercase().replace('-', " ").split(|c: char| !c.is_alphanumeric()).filter(|t| !t.is_empty()).map(str::to_string).collect()
}

/// The number a token says. `strict`: homophones ("to", "for") are not numbers.
pub fn number(t: &str, strict: bool) -> Option<u32> {
    if let Ok(n) = t.parse::<u32>() {
        return Some(n);
    }
    if strict && HOMOPHONES.contains(&t) {
        return None;
    }
    number_word(t)
}

/// Seconds between two count words beyond which the count has stopped.
const COUNT_GAP: f64 = 2.5;

/// How long after a word is said a guess shows it: the original's measured value. Kairo's engine is
/// not measured yet.
pub const GUESS_LAG: f64 = 1.5;

struct Tok {
    t: String,
    start: f64,
}

/// A run of counted numbers from `j`: their starts, the last number, and where the run ended.
fn count_run(toks: &[Tok], j: usize, first: Option<u32>) -> (Vec<f64>, Option<u32>, usize) {
    let (mut times, mut last, mut k, mut want) = (Vec::new(), None, j, first);
    while k < toks.len() {
        let Some(n) = number(&toks[k].t, false) else { break };
        if want.is_some_and(|w| n != w) {
            break;
        }
        if times.last().is_some_and(|&p: &f64| toks[k].start - p > COUNT_GAP) {
            break;
        }
        times.push(toks[k].start);
        last = Some(n);
        want = Some(n + 1);
        k += 1;
    }
    (times, last, k)
}

/// The number at the end of a call's name ("Verse 2" is 2).
fn trailing_number(name: &str) -> Option<u32> {
    name.rsplit(' ').next().and_then(|t| t.parse().ok())
}

/// Every call in a run of heard words, in order.
///
/// A number after a section word is the section's number ("Verse two") unless the next number
/// follows it ("Verse, two, three, four" counts the bar in, and the section is just Verse). The
/// count is kept: it gives the bar's tempo, and the section starts on the beat after it. A count
/// with no section word before it is a call with no name (something changes; the guide didn't
/// say what). A count-in before the song's first call is left out.
pub fn calls(words: &[Word]) -> Vec<Call> {
    let toks: Vec<Tok> = words.iter().flat_map(|w| tokens(&w.text).into_iter().map(move |t| Tok { t, start: w.start })).collect();
    let mut out: Vec<Call> = Vec::new();
    let mut i = 0;
    while i < toks.len() {
        let matched = SECTIONS.iter().find(|(ws, _)| i + ws.len() <= toks.len() && ws.iter().zip(&toks[i..]).all(|(w, t)| *w == t.t));
        if let Some((ws, name)) = matched {
            let start = toks[i].start;
            let mut j = i + ws.len();
            let mut name = name.to_string();
            let (mut counts, mut last) = (Vec::new(), None);
            if let Some(n) = toks.get(j).and_then(|t| number(&t.t, true)) {
                let followed = toks.get(j + 1).is_some_and(|nx| number(&nx.t, false) == Some(n + 1) && nx.start - toks[j].start < COUNT_GAP);
                if followed && n >= 2 {
                    // "Verse, two, three, four": the two is the count.
                    (counts, last, j) = count_run(&toks, j, Some(n));
                } else {
                    // "Verse two", then maybe its own count.
                    name = format!("{name} {n}");
                    j += 1;
                    let (t, l, k) = count_run(&toks, j, None);
                    if t.len() >= 2 {
                        (counts, last, j) = (t, l, k);
                    }
                }
            } else if toks.get(j).is_some_and(|t| number(&t.t, false).is_some()) {
                // A homophone after a section word: "Chorus to three four" is a count; "Verse to" isn't a number.
                let (t, l, k) = count_run(&toks, j, None);
                if t.len() >= 2 {
                    (counts, last, j) = (t, l, k);
                }
            }
            out.push(Call { name: Some(name), time: start, counts, last_count: last });
            i = j;
            continue;
        }
        // A bare count: two or more numbers in a row, after the song's first call.
        if number(&toks[i].t, true).is_some() {
            let (times, last, next) = count_run(&toks, i, None);
            let first = number(&toks[i].t, false).unwrap_or(0);
            if times.len() >= 2 && (first <= 2 || out.last().is_some_and(|c| toks[i].start - c.time > 6.0)) {
                let joins = out.last().and_then(|p| {
                    let pl = p.last_count.or_else(|| p.name.as_deref().and_then(trailing_number))?;
                    (first == pl + 1 && toks[i].start - p.counts.last().copied().unwrap_or(p.time) < COUNT_GAP).then_some(())
                });
                if joins.is_some() {
                    // The tail of a call's count ("Interlude 2." then "Three, four.") joins that call.
                    let prev = out.last_mut().expect("checked above");
                    if prev.last_count.is_none() {
                        // "Interlude 2, three, four": the 2 was the count's, so the section is Interlude.
                        if let Some(sp) = prev.name.as_deref().and_then(|n| n.rfind(' ')) {
                            prev.name.as_mut().expect("has a name").truncate(sp);
                        }
                    }
                    prev.counts.extend(times);
                    prev.last_count = last;
                } else if !out.is_empty() {
                    out.push(Call { name: None, time: toks[i].start, counts: times[1..].to_vec(), last_count: last });
                }
                i = next;
                continue;
            }
        }
        i += 1;
    }
    // The same call heard twice in a row is one call; "Bridge 1, breakdown" says how to play it.
    let mut merged: Vec<Call> = Vec::new();
    for c in out {
        if let Some(p) = merged.last() {
            if p.name == c.name && c.time - p.time < 3.0 {
                continue;
            }
            if c.name.as_deref() == Some("Breakdown") && p.name.is_some() && c.time - p.time < COUNT_GAP {
                continue;
            }
        }
        merged.push(c);
    }
    merged
}

/// When a call's section starts. The guide speaks a bar or so before the section, so a call says
/// "next is X", not "X now".
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Timing {
    /// On the beat after the guide's count ("Chorus, two, three, four" | here). A call with no
    /// count falls back to `Bars` when the tempo is known, else `Seconds`.
    Count,
    /// This many bars after the call, at the known tempo.
    Bars,
    /// This many seconds after the call.
    Seconds,
    /// The moment the call is heard (guides that speak on the downbeat).
    Call,
}

impl Timing {
    pub fn parse(s: &str) -> Timing {
        match s {
            "bars" => Timing::Bars,
            "seconds" => Timing::Seconds,
            "call" => Timing::Call,
            _ => Timing::Count,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct TimingSettings {
    pub timing: Timing,
    pub bars: f64,
    pub seconds: f64,
    /// The tempo, when something tells it (MIDI clock).
    pub bpm: Option<f64>,
    pub beats_per_bar: u32,
}

impl Default for TimingSettings {
    fn default() -> TimingSettings {
        TimingSettings { timing: Timing::Count, bars: 1.0, seconds: 2.0, bpm: None, beats_per_bar: 4 }
    }
}

/// The median gap between a call's count words: its beat.
fn beat(c: &Call) -> Option<f64> {
    if c.counts.len() < 2 {
        return None;
    }
    let mut gaps: Vec<f64> = c.counts.windows(2).map(|w| w[1] - w[0]).collect();
    gaps.sort_by(f64::total_cmp);
    Some(gaps[gaps.len() / 2])
}

pub fn fire_time(c: &Call, s: &TimingSettings) -> f64 {
    let by_bars = || s.bpm.filter(|b| *b > 20.0).map(|bpm| c.time + s.bars * s.beats_per_bar.max(1) as f64 * 60.0 / bpm);
    match s.timing {
        Timing::Call => c.time,
        Timing::Seconds => c.time + s.seconds,
        Timing::Bars => by_bars().unwrap_or(c.time + s.seconds),
        Timing::Count => {
            if let (Some(b), Some(&last)) = (beat(c), c.counts.last()) {
                // Counted to the bar's end: the section is on the next beat. Cut short ("two, three"
                // so far): the beats still to come.
                let target = s.beats_per_bar.max(c.last_count.unwrap_or(4)).max(4);
                let remaining = target.saturating_sub(c.last_count.unwrap_or(target)) + 1;
                return last + b * remaining as f64;
            }
            by_bars().unwrap_or(c.time + s.seconds)
        }
    }
}

/// The comparable form of a section name: lowercase, no punctuation, the number apart ("Verse One"
/// is ("verse", 1), "Pre-Chorus" is "prechorus", "Chorus x2" is "chorus").
pub fn key(s: &str) -> (String, Option<u32>) {
    let mut t: Vec<String> = tokens(s).into_iter().filter(|x| !(x.starts_with('x') && x[1..].parse::<u32>().is_ok())).collect();
    let mut n = None;
    if t.len() > 1 {
        let last = t.last().expect("len > 1");
        if let Some(v) = last.parse::<u32>().ok().or_else(|| if HOMOPHONES.contains(&last.as_str()) { None } else { number_word(last) }) {
            n = Some(v);
            t.pop();
        }
    }
    let base = match t.concat().as_str() {
        "turn" => "turnaround".to_string(),
        "pre" => "prechorus".to_string(),
        "end" => "ending".to_string(),
        b => b.to_string(),
    };
    (base, n)
}

/// Follows the engine as it hears the guide live and says when each call's section starts.
///
/// Guesses (the engine's live words, which it may still revise) name a call within a moment of
/// it being said; settled words correct the name and, when they come in time, the moment. In a
/// counting guide the section fires when the count reaches the bar's last beat. A call fires once.
pub struct Tracker {
    pub settings: TimingSettings,
    /// How long after a word is said the engine first guesses it.
    pub guess_lag: f64,
    pending: Vec<Pending>,
    /// Whether this guide counts its bars in (learned from settled words).
    counting: Option<bool>,
    finals: Vec<Word>,
}

#[derive(Clone, Debug)]
struct Pending {
    call: Call,
    fire_at: f64,
    /// Timed from settled words.
    exact: bool,
    fired: bool,
    heard_at: f64,
}

fn same(a: &Call, b: &Call, within: f64) -> bool {
    if (a.time - b.time).abs() >= within {
        return false;
    }
    match (&a.name, &b.name) {
        (None, None) => true,
        (Some(x), Some(y)) => key(x).0 == key(y).0,
        _ => false,
    }
}

impl Tracker {
    pub fn new(settings: TimingSettings) -> Tracker {
        Tracker { settings, guess_lag: GUESS_LAG, pending: Vec::new(), counting: None, finals: Vec::new() }
    }

    fn count_target(&self) -> u32 {
        self.settings.beats_per_bar.max(4)
    }

    /// When a call fires before its count is heard: a counting guide waits for its count (a safety
    /// a bar and a half on); otherwise the setting's bars or seconds.
    fn provisional(&self, c: &Call) -> f64 {
        if self.settings.timing == Timing::Count && self.counting == Some(true) {
            return c.time + 6.0;
        }
        fire_time(&Call { name: c.name.clone(), time: c.time, counts: Vec::new(), last_count: None }, &self.settings)
    }

    /// Words heard. `settled`: the engine won't revise them.
    pub fn heard(&mut self, words: &[Word], settled: bool, now: f64) {
        if settled {
            self.finals.extend_from_slice(words);
            if let Some(last) = self.finals.last().map(|w| w.start) {
                self.finals.retain(|w| last - w.start <= 30.0);
            }
            for c in calls(&self.finals) {
                if c.counts.len() >= 2 {
                    self.counting = Some(true);
                } else if c.name.is_some() && self.counting.is_none() {
                    self.counting = Some(false);
                }
                if let Some(k) = self.pending.iter().rposition(|p| same(&p.call, &c, 5.0)) {
                    if self.pending[k].fired {
                        continue;
                    }
                    let wait_for_count = self.settings.timing == Timing::Count && c.counts.len() < 2 && self.counting == Some(true);
                    let at = fire_time(&c, &self.settings);
                    let p = &mut self.pending[k];
                    p.call = c;
                    p.exact = true;
                    if !wait_for_count {
                        p.fire_at = at;
                    }
                } else if now - c.time < 15.0 {
                    let at = fire_time(&c, &self.settings);
                    self.pending.push(Pending { call: c, fire_at: at, exact: true, fired: false, heard_at: now });
                }
            }
        } else {
            // A guess: its words have no times of their own, so each is put the engine's lag before now.
            let t = now - self.guess_lag;
            let words: Vec<Word> = words.iter().map(|w| Word::new(t, &w.text)).collect();
            let found = calls(&words);
            let counting_by = self.settings.timing == Timing::Count;
            let target = self.count_target();
            // The count guessed on its own ("three, four" after "Turnaround two"): it carries on the
            // call just heard.
            if found.is_empty() && counting_by {
                let n = words.iter().flat_map(|w| tokens(&w.text)).filter_map(|t| number(&t, false)).max();
                if let (Some(n), Some(k)) = (n, self.pending.iter().rposition(|p| !p.fired && now - p.heard_at < 6.0)) {
                    self.pending[k].call.last_count = Some(n);
                    if n >= target {
                        self.pending[k].fire_at = self.pending[k].fire_at.min(now);
                    }
                }
            }
            for c in found {
                let k = self.pending.iter().rposition(|p| {
                    same(&p.call, &c, 5.0) || (!p.exact && (p.call.time - c.time).abs() < 5.0 && p.call.name.is_some() && c.name.is_some() && p.heard_at > now - 5.0)
                });
                let counted = counting_by && c.last_count.is_some_and(|n| n >= target);
                if let Some(k) = k {
                    if self.pending[k].fired || self.pending[k].exact {
                        continue;
                    }
                    // The newest guess names it best ("Chorus 2" becomes "Chorus" once "three" follows).
                    let p = &mut self.pending[k];
                    p.call.name = c.name.clone();
                    p.call.last_count = c.last_count;
                    if counted {
                        p.fire_at = p.fire_at.min(now);
                    }
                } else {
                    let fire_at = if counted { now } else { self.provisional(&c) };
                    self.pending.push(Pending { call: c, fire_at, exact: false, fired: false, heard_at: now });
                }
            }
        }
        self.pending.retain(|p| now - p.fire_at <= 60.0);
    }

    /// Calls whose section has started by `now`, each once.
    pub fn due(&mut self, now: f64) -> Vec<Call> {
        let mut out = Vec::new();
        for p in self.pending.iter_mut().filter(|p| !p.fired && p.fire_at <= now) {
            p.fired = true;
            out.push(p.call.clone());
        }
        out
    }

    /// The soonest a pending call fires, if any.
    pub fn next_due(&self) -> Option<f64> {
        self.pending.iter().filter(|p| !p.fired).map(|p| p.fire_at).min_by(f64::total_cmp)
    }
}

/// Gives each word the moment it was first heard, as the engine revises a sentence: its live
/// words (which it may still change), words it has settled, and the sentence's end.
#[derive(Default)]
pub struct WordClock {
    /// The sentence's settled words, with their times.
    settled: Vec<Word>,
    /// Its live words, with their times.
    live: Vec<Word>,
    /// How long after a word is said the engine first shows it.
    pub lag: f64,
}

impl WordClock {
    pub fn new(lag: f64) -> WordClock {
        WordClock { lag, ..WordClock::default() }
    }

    fn timed(&self, text: &str, now: f64) -> Vec<Word> {
        // A word the engine already showed at this place keeps its first time.
        text.split_whitespace()
            .enumerate()
            .map(|(i, w)| match self.live.get(i) {
                Some(old) if old.text == w => old.clone(),
                _ => Word::new(now - self.lag, w),
            })
            .collect()
    }

    /// The live words changed: the whole sentence so far, as a guess.
    pub fn interim(&mut self, text: &str, now: f64) -> Vec<Word> {
        self.live = self.timed(text, now);
        self.settled.iter().chain(&self.live).cloned().collect()
    }

    /// Words settled (the oldest of the live ones): them, timed.
    pub fn locked(&mut self, text: &str, now: f64) -> Vec<Word> {
        let words = self.timed(text, now);
        let n = words.len().min(self.live.len());
        self.live.drain(..n);
        self.settled.extend(words.iter().cloned());
        words
    }

    /// The sentence ended: its last words, timed.
    pub fn sentence_end(&mut self, text: &str, now: f64) -> Vec<Word> {
        let words = self.timed(text, now);
        self.live.clear();
        self.settled.clear();
        words
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Words said one after another, `gap` seconds apart, from `at`.
    fn said(at: f64, gap: f64, text: &str) -> Vec<Word> {
        text.split_whitespace().enumerate().map(|(i, w)| Word::new(at + i as f64 * gap, w)).collect()
    }

    fn names(cs: &[Call]) -> Vec<Option<&str>> {
        cs.iter().map(|c| c.name.as_deref()).collect()
    }

    #[test]
    fn a_counted_call_is_the_section_and_its_count() {
        let cs = calls(&said(10.0, 0.5, "Chorus, two, three, four"));
        assert_eq!(names(&cs), vec![Some("Chorus")]);
        assert_eq!(cs[0].counts, vec![10.5, 11.0, 11.5]);
        assert_eq!(cs[0].last_count, Some(4));
    }

    #[test]
    fn a_number_not_followed_by_the_next_is_the_sections_own() {
        assert_eq!(names(&calls(&said(0.0, 0.5, "Verse two"))), vec![Some("Verse 2")]);
        let cs = calls(&said(0.0, 0.5, "Verse 2 one two three four"));
        assert_eq!(names(&cs), vec![Some("Verse 2")]);
        assert_eq!(cs[0].last_count, Some(4));
    }

    #[test]
    fn two_word_names_and_homophones() {
        assert_eq!(names(&calls(&said(0.0, 0.4, "pre chorus"))), vec![Some("Pre-Chorus")]);
        assert_eq!(names(&calls(&said(0.0, 0.4, "Pre-Chorus"))), vec![Some("Pre-Chorus")]);
        assert_eq!(names(&calls(&said(0.0, 0.4, "turn around"))), vec![Some("Turnaround")]);
        // "to three four" after a section word is a count, not "Chorus 2".
        let cs = calls(&said(0.0, 0.5, "Chorus to three four"));
        assert_eq!(names(&cs), vec![Some("Chorus")]);
        assert_eq!(cs[0].last_count, Some(4));
        // "Verse to" alone is just Verse.
        assert_eq!(names(&calls(&said(0.0, 0.5, "Verse to"))), vec![Some("Verse")]);
    }

    #[test]
    fn a_count_split_from_its_call_joins_it() {
        let mut w = said(0.0, 0.5, "Interlude 2");
        w.extend(said(1.0, 0.5, "three four"));
        let cs = calls(&w);
        assert_eq!(names(&cs), vec![Some("Interlude")]);
        assert_eq!(cs[0].last_count, Some(4));
    }

    #[test]
    fn a_bare_count_after_a_call_is_an_unnamed_call_and_a_first_count_in_is_not() {
        assert!(calls(&said(0.0, 0.5, "one two three four")).is_empty());
        let mut w = said(0.0, 0.5, "Bridge go");
        w.extend(said(20.0, 0.5, "one two three four"));
        assert_eq!(names(&calls(&w)), vec![Some("Bridge"), None]);
        // As in the original: a count straight after a section's name and number is its count, however late.
        let mut w = said(0.0, 0.5, "Verse 1");
        w.extend(said(20.0, 0.5, "two three four"));
        assert_eq!(names(&calls(&w)), vec![Some("Verse 1")]);
    }

    #[test]
    fn repeats_and_a_breakdown_after_a_call_are_one_call() {
        assert_eq!(names(&calls(&said(0.0, 0.5, "Chorus chorus"))), vec![Some("Chorus")]);
        assert_eq!(names(&calls(&said(0.0, 0.5, "Bridge 1 breakdown"))), vec![Some("Bridge 1")]);
        assert_eq!(names(&calls(&said(0.0, 4.0, "Bridge breakdown"))), vec![Some("Bridge"), Some("Breakdown")]);
    }

    #[test]
    fn plain_speech_has_no_calls() {
        assert!(calls(&said(0.0, 0.3, "we are going to sing this together church")).is_empty());
    }

    #[test]
    fn timing_follows_the_count_or_the_settings() {
        let s = TimingSettings::default();
        let c = &calls(&said(10.0, 0.5, "Chorus two three four"))[0];
        assert!((fire_time(c, &s) - 12.0).abs() < 1e-9, "the beat after four");
        // Cut short at three: two beats to come.
        let short = &calls(&said(10.0, 0.5, "Chorus two three"))[0];
        assert!((fire_time(short, &s) - 12.0).abs() < 1e-9);
        let plain = Call { name: Some("Bridge".into()), time: 5.0, counts: vec![], last_count: None };
        assert_eq!(fire_time(&plain, &s), 7.0, "no count, no tempo: seconds");
        let at_120 = TimingSettings { bpm: Some(120.0), ..s.clone() };
        assert_eq!(fire_time(&plain, &at_120), 7.0, "one bar of four at 120");
        assert_eq!(fire_time(&plain, &TimingSettings { timing: Timing::Call, ..s.clone() }), 5.0);
        assert_eq!(fire_time(&plain, &TimingSettings { timing: Timing::Seconds, seconds: 3.0, ..s }), 8.0);
    }

    #[test]
    fn keys_compare_section_names() {
        assert_eq!(key("Verse One"), ("verse".into(), Some(1)));
        assert_eq!(key("Pre-Chorus"), ("prechorus".into(), None));
        assert_eq!(key("Turn Around"), ("turnaround".into(), None));
        assert_eq!(key("Chorus x2"), ("chorus".into(), None));
        assert_eq!(key("Verse to"), ("verseto".into(), None));
    }

    #[test]
    fn the_tracker_fires_once_when_the_count_reaches_four() {
        let mut t = Tracker::new(TimingSettings::default());
        let mut clock = WordClock::new(GUESS_LAG);
        // A guide that has counted before, so a call waits for its count.
        t.heard(&said(0.0, 0.5, "Verse two three four"), true, 3.0);
        assert_eq!(names(&t.due(3.0)), vec![Some("Verse")]);
        let words = ["Chorus", "two", "three", "four"];
        for (i, _) in words.iter().enumerate() {
            let now = 20.0 + i as f64 * 0.5;
            let guess = clock.interim(&words[..=i].join(" "), now);
            t.heard(&guess, false, now);
            if i < 3 {
                assert!(t.due(now).is_empty(), "nothing before the count is out");
            }
        }
        let fired = t.due(21.5);
        assert_eq!(names(&fired), vec![Some("Chorus")]);
        // Settled afterwards: no second firing.
        let settled = clock.sentence_end("Chorus two three four", 13.0);
        t.heard(&settled, true, 13.0);
        assert!(t.due(20.0).is_empty());
    }

    #[test]
    fn a_guide_that_only_names_fires_after_the_set_seconds() {
        let mut t = Tracker::new(TimingSettings::default());
        let mut clock = WordClock::new(GUESS_LAG);
        // Guessed at 5.5, so said at 4.0: two seconds on.
        t.heard(&clock.interim("Bridge", 5.5), false, 5.5);
        assert!(t.due(5.9).is_empty());
        assert_eq!(names(&t.due(6.0)), vec![Some("Bridge")]);
    }

    #[test]
    fn settled_words_keep_the_times_they_were_first_heard() {
        let mut clock = WordClock::new(0.5);
        clock.interim("Verse", 1.0);
        clock.interim("Verse two", 1.5);
        let locked = clock.locked("Verse two", 3.0);
        assert_eq!(locked.iter().map(|w| w.start).collect::<Vec<_>>(), vec![0.5, 1.0]);
        let rest = clock.interim("three", 3.2);
        assert_eq!(rest.len(), 3, "the guess carries the sentence so far");
    }
}
