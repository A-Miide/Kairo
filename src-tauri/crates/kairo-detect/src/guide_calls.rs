//! A multitrack guide's spoken section calls, turned into "section X starts at time T".
//!
//! A guide is a voice on a click track that says the next section a little before it begins: the
//! name alone ("Chorus"), or the name and then a count-in to the downbeat ("Chorus, two, three,
//! four", "Verse two, two, three, four"). Kairo's speech engine delivers the words as text with
//! times. This file has no audio and no clock of its own: it parses words into calls (`calls`),
//! says when a call's section starts (`fire_time`), follows a live stream of guesses and settled
//! words (`Tracker`), and gives the engine's whole-sentence text word times (`WordClock`).
//!
//! Every tunable is a named constant in the block below, with the reason for its value. None of
//! them has been tested on real guide-track audio: they come from reasoning about tempo and about
//! how a streaming recogniser behaves. Tune them here, in one place.

// ── Tunables ─────────────────────────────────────────────────────────────

/// Longest time between two count words (and between a section word and its first count). A
/// count-in is one word per beat; the slowest tempo a worship band plays is about 40 bpm, a 1.5 s
/// beat. The engine's word times wobble by a few tenths of a second, so 2.2 s keeps a slow count
/// together without letting two unrelated numbers in running speech join up.
const COUNT_GAP: f64 = 2.2;
/// Two calls with the same name this close are one call said (or heard) twice. A guide never
/// repeats a section within a few seconds; a recogniser revising a sentence does.
const MERGE_WINDOW: f64 = 4.0;
/// A bare count that starts above 2 ("three, four") and isn't continuing a call is believed only
/// this long after the previous call's last word. Closer than this it is most likely a piece of
/// the previous call's count that was split by a stray word.
const BARE_COUNT_AFTER: f64 = 6.0;
/// A run of numbers that starts at one and is this long is a whole bar counted ("one two three
/// four") rather than a section number followed by a count.
const FULL_COUNT_RUN: usize = 4;
/// Fewest beats in a bar for counting purposes. Guides in 3/4 or 6/8 are rare and the settings
/// default to four; a bar is never taken as shorter than this.
const MIN_BAR_BEATS: u32 = 4;
/// Below this a tempo is not believed (a stalled or mis-measured clock), and Bars timing falls
/// back to seconds.
const MIN_BPM: f64 = 30.0;
/// Shortest believable beat from counted words, in seconds. Words at the same moment (guesses are
/// stamped alike) or in a burst are not a count.
const MIN_BEAT: f64 = 0.15;

/// The engine shows a guess a short while after the word was said (a streaming recogniser holds
/// a word until it is fairly sure). Guessed words are stamped this long before they were seen.
pub const GUESS_LAG: f64 = 0.6;
/// How long settled words are remembered for re-parsing. A call is a few seconds long; half a
/// minute holds a whole call and the one before it for the clean-up rules, and no more.
const WORD_WINDOW: f64 = 30.0;
/// A settled call this old (against now) is no longer news: it is not added, only refines a
/// pending one. Stops the re-parse of remembered words from re-adding a call that was dropped.
const RECENT_CALL: f64 = 12.0;
/// A guess or settled call matches a pending one when their times are within this. Wider than
/// the lag error, narrower than the shortest gap between two real calls of one name.
const MATCH_WINDOW: f64 = 4.0;
/// A guess that renames a pending call (the recogniser changing its mind, "Verse" to "Intro")
/// must be this close in time to it, and the call must have been heard this recently.
const REVISE_NEAR: f64 = 1.5;
const REVISE_WITHIN: f64 = 1.5;
/// A guess that is only numbers is a count for the pending call if the call was heard this
/// recently: a bit over one count gap, so a slow count is still followed.
const NUMBERS_AFTER: f64 = 4.0;
/// A named call with no count is believed to come from a guide that does not count only once
/// this long has passed since it was said, so the count has had time to arrive in later words.
const LEARN_SETTLE: f64 = 3.0;
/// A pending call is kept this long after its fire time (so a re-parse or a repeated guess
/// finds it and does not fire it twice), then dropped.
const KEEP_AFTER: f64 = 20.0;
/// Tempo assumed for the safety wait when none is known (a common worship tempo).
const DEFAULT_BPM: f64 = 90.0;
/// In a guide known to count, a call heard without its count waits this many bars for it
/// ("a bar and a half") before firing anyway.
const SAFETY_BARS: f64 = 1.5;
/// ... and never less than this many seconds, so a fast tempo does not fire before a count
/// could arrive.
const SAFETY_MIN: f64 = 3.0;

// ── Words and calls ──────────────────────────────────────────────────────

/// One word from the engine with its time in seconds.
#[derive(Clone, Debug, PartialEq)]
pub struct Word {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

impl Word {
    pub fn new(start: f64, text: impl Into<String>) -> Self {
        Word { start, end: start, text: text.into() }
    }
}

/// A section call: its name (None for a count heard with no name), the time of its first word,
/// the times of its count words, and the last number counted.
#[derive(Clone, Debug, PartialEq)]
pub struct Call {
    pub name: Option<String>,
    pub time: f64,
    pub counts: Vec<f64>,
    pub last_count: Option<u32>,
}

/// The single section words the guide listens for, by display name. Compound names (Turnaround
/// and the pre- and post- forms) are matched separately; Pre-Chorus and Post-Chorus are listed
/// because they are the ones a settings list or hint wants to show.
pub const VOCABULARY: &[&str] = &[
    "Intro", "Verse", "Pre-Chorus", "Chorus", "Post-Chorus", "Refrain", "Bridge", "Tag", "Interlude", "Instrumental", "Outro", "Ending", "Vamp", "Breakdown",
    "Channel", "Hook", "Solo", "Coda", "Exhortation", "Spontaneous",
];

/// Lowercase words of `s`: hyphens are spaces, anything that is not a letter or digit splits.
pub fn tokens(s: &str) -> Vec<String> {
    s.to_lowercase().replace('-', " ").split(|c: char| !c.is_alphanumeric()).filter(|t| !t.is_empty()).map(str::to_string).collect()
}

/// A number word or digits. Words that sound like numbers (to, too, for, won, tree) count only
/// when `strict` is false: "go to the bridge" must not be read as a count.
pub fn number(t: &str, strict: bool) -> Option<u32> {
    if !t.is_empty() && t.bytes().all(|b| b.is_ascii_digit()) {
        return t.parse().ok();
    }
    let n = match t {
        "one" => 1,
        "two" => 2,
        "three" => 3,
        "four" => 4,
        "five" => 5,
        "six" => 6,
        "seven" => 7,
        "eight" => 8,
        "nine" => 9,
        "ten" => 10,
        _ if strict => return None,
        "won" => 1,
        "to" | "too" => 2,
        "tree" => 3,
        "for" => 4,
        _ => return None,
    };
    Some(n)
}

/// A token and the time of the word it came from.
struct Tok {
    t: String,
    at: f64,
}

fn flatten(words: &[Word]) -> Vec<Tok> {
    words.iter().flat_map(|w| tokens(&w.text).into_iter().map(move |t| Tok { t, at: w.start })).collect()
}

fn titled(w: &str) -> String {
    let mut c = w.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
}

/// The section word at `i`: its display name and how many tokens it takes. Longest match first.
fn section_at(toks: &[Tok], i: usize) -> Option<(String, usize)> {
    let t = toks[i].t.as_str();
    let next = toks.get(i + 1).map(|n| n.t.as_str());
    match (t, next) {
        ("pre", Some("chorus")) => return Some(("Pre-Chorus".into(), 2)),
        ("post", Some("chorus")) => return Some(("Post-Chorus".into(), 2)),
        ("turn", Some("around")) => return Some(("Turnaround".into(), 2)),
        _ => {}
    }
    match t {
        "prechorus" => Some(("Pre-Chorus".into(), 1)),
        "postchorus" => Some(("Post-Chorus".into(), 1)),
        "turnaround" => Some(("Turnaround".into(), 1)),
        "intro" | "verse" | "chorus" | "refrain" | "bridge" | "tag" | "interlude" | "instrumental" | "outro" | "ending" | "vamp" | "breakdown" | "channel" | "hook"
        | "solo" | "coda" | "exhortation" | "spontaneous" => Some((titled(t), 1)),
        _ => None,
    }
}

/// A run of consecutive numbers from `from`, each one above the last and within the count gap of
/// the previous (the first within the gap of `after`). Only the first number is read strictly
/// when `strict_first`; the rest may be sound-alikes, since a recogniser's "four" is often "for".
fn run(toks: &[Tok], from: usize, after: f64, strict_first: bool) -> Vec<(u32, f64)> {
    let mut out: Vec<(u32, f64)> = Vec::new();
    for tok in &toks[from.min(toks.len())..] {
        let Some(n) = number(&tok.t, strict_first && out.is_empty()) else { break };
        let (prev_n, prev_at) = out.last().copied().map_or((None, after), |(n, a)| (Some(n), a));
        if (prev_at.is_finite() && tok.at - prev_at > COUNT_GAP) || prev_n.is_some_and(|p| n != p + 1) {
            break;
        }
        out.push((n, tok.at));
    }
    out
}

/// A call while it is being built, with what the merge rules need.
struct Built {
    call: Call,
    /// Time of the last word of the call (name, section number or count).
    last_at: f64,
    /// The section's own number and when it was said.
    number: Option<(u32, f64)>,
    base: String,
}

impl Built {
    fn new(base: &str, time: f64, last_at: f64) -> Self {
        Built { call: Call { name: Some(base.to_string()), time, counts: Vec::new(), last_count: None }, last_at, number: None, base: base.to_string() }
    }
}

/// The calls in `words`, oldest first.
pub fn calls(words: &[Word]) -> Vec<Call> {
    let toks = flatten(words);
    let mut out: Vec<Built> = Vec::new();
    let mut i = 0;
    while i < toks.len() {
        if let Some((base, len)) = section_at(&toks, i) {
            let j = i + len;
            let name_at = toks[j - 1].at;
            let mut b = Built::new(&base, toks[i].at, name_at);
            let counted = run(&toks, j, name_at, false);
            let first = counted.first().copied();
            let first_is_strict = toks.get(j).is_some_and(|t| number(&t.t, true).is_some());
            // The first number is the start of a count when it is two or more and the next number
            // up follows; a one needs a whole bar after it; a sound-alike needs a second number.
            let starts_count = counted.len() >= 2 && first.is_some_and(|(n, _)| n >= 2 || !first_is_strict || counted.len() >= FULL_COUNT_RUN);
            if starts_count {
                b.set_counts(&counted);
                i = j + counted.len();
            } else if let (true, Some((n, at))) = (first_is_strict, first) {
                // The section's own number ("Verse two"); a run of two or more after it is the count.
                b.call.name = Some(format!("{base} {n}"));
                b.number = Some((n, at));
                b.last_at = at;
                let after = run(&toks, j + 1, at, true);
                if after.len() >= 2 {
                    b.set_counts(&after);
                    i = j + 1 + after.len();
                } else {
                    i = j + 1;
                }
            } else {
                i = j;
            }
            out.push(b);
        } else if number(&toks[i].t, true).is_some() {
            let bare = run(&toks, i, f64::NEG_INFINITY, true);
            if bare.len() >= 2 {
                bare_count(&mut out, &bare);
                i += bare.len();
            } else {
                i += 1;
            }
        } else {
            i += 1;
        }
    }
    cleanup(out)
}

impl Built {
    fn set_counts(&mut self, run: &[(u32, f64)]) {
        self.call.counts = run.iter().map(|(_, at)| *at).collect();
        self.call.last_count = run.last().map(|(n, _)| *n);
        self.last_at = run.last().map_or(self.last_at, |(_, at)| *at);
    }
}

/// A count of two or more numbers with no section word before it.
fn bare_count(out: &mut Vec<Built>, run: &[(u32, f64)]) {
    // Before any call has been heard it is the click's count-in at the song start.
    let Some(prev) = out.last_mut() else { return };
    let (first, at) = run[0];
    let close = at - prev.last_at <= COUNT_GAP;
    let last_number = prev.call.last_count.or(prev.number.map(|(n, _)| n));
    let continues = match last_number {
        Some(l) => first == l + 1 && close,
        // Nothing counted yet and no number said: a count right after the name is its count.
        None => close,
    };
    if continues {
        if prev.call.counts.is_empty() {
            if let Some((_, num_at)) = prev.number.take() {
                // The section "number" was really the first count.
                prev.call.name = Some(prev.base.clone());
                prev.call.counts.push(num_at);
            }
        }
        prev.call.counts.extend(run.iter().map(|(_, a)| *a));
        prev.call.last_count = run.last().map(|(n, _)| *n);
        prev.last_at = run.last().map_or(prev.last_at, |(_, a)| *a);
    } else if first <= 2 || at - prev.last_at > BARE_COUNT_AFTER {
        let mut b = Built { call: Call { name: None, time: at, counts: Vec::new(), last_count: None }, last_at: at, number: None, base: String::new() };
        b.set_counts(&run[1..]);
        b.call.last_count = run.last().map(|(n, _)| *n);
        out.push(b);
    }
}

/// Same name heard twice within a few seconds is one call; a "Breakdown" right after a named
/// call is how to play it, not a section.
fn cleanup(built: Vec<Built>) -> Vec<Call> {
    let mut kept: Vec<Built> = Vec::new();
    for b in built {
        if let Some(last) = kept.last_mut() {
            let breakdown = b.base == "Breakdown" && last.call.name.is_some() && b.call.time - last.last_at <= COUNT_GAP;
            let repeat = b.call.name.is_some() && b.call.name == last.call.name && b.call.time - last.call.time <= MERGE_WINDOW;
            if breakdown || repeat {
                // Its counts are not lost when the earlier one has none.
                if last.call.counts.is_empty() && !b.call.counts.is_empty() {
                    last.call.counts = b.call.counts;
                    last.call.last_count = b.call.last_count;
                    last.last_at = b.last_at;
                }
                continue;
            }
        }
        kept.push(b);
    }
    kept.into_iter().map(|b| b.call).collect()
}

// ── When the section starts ──────────────────────────────────────────────

/// What a call's time means.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Timing {
    /// From the count: the downbeat after the bar's last beat.
    #[default]
    Count,
    /// A number of bars after the call, at the MIDI-clock tempo.
    Bars,
    /// A fixed number of seconds after the call.
    Seconds,
    /// The moment the call is heard.
    Call,
}

impl Timing {
    pub fn parse(s: &str) -> Timing {
        match s.trim().to_lowercase().as_str() {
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
    pub bpm: Option<f64>,
    pub beats_per_bar: u32,
}

impl Default for TimingSettings {
    fn default() -> Self {
        TimingSettings { timing: Timing::Count, bars: 1.0, seconds: 2.0, bpm: None, beats_per_bar: 4 }
    }
}

fn median(v: &mut [f64]) -> Option<f64> {
    if v.is_empty() {
        return None;
    }
    v.sort_by(f64::total_cmp);
    let m = v.len() / 2;
    Some(if v.len() % 2 == 1 { v[m] } else { (v[m - 1] + v[m]) / 2.0 })
}

fn bar_beats(s: &TimingSettings) -> u32 {
    s.beats_per_bar.max(MIN_BAR_BEATS)
}

/// Bars timing, or seconds when no usable tempo is known.
fn after_bars(c: &Call, s: &TimingSettings) -> f64 {
    match s.bpm.filter(|b| *b >= MIN_BPM) {
        Some(bpm) => c.time + s.bars * f64::from(s.beats_per_bar.max(1)) * 60.0 / bpm,
        None => c.time + s.seconds,
    }
}

/// The time the call's section starts. A call is "next is X", said about a bar before X.
pub fn fire_time(c: &Call, s: &TimingSettings) -> f64 {
    match s.timing {
        Timing::Call => c.time,
        Timing::Seconds => c.time + s.seconds,
        Timing::Bars => after_bars(c, s),
        Timing::Count => {
            let gaps: Vec<f64> = c.counts.windows(2).map(|w| w[1] - w[0]).collect();
            match (c.counts.last(), median(&mut gaps.clone())) {
                (Some(last), Some(beat)) if c.counts.len() >= 2 && beat >= MIN_BEAT => {
                    let bar = bar_beats(s);
                    // The section starts on the beat after the bar's last; a count cut short of
                    // the bar's length has the missing beats still to come.
                    let counted = c.last_count.unwrap_or(bar);
                    last + f64::from(bar.saturating_sub(counted) + 1) * beat
                }
                _ => after_bars(c, s),
            }
        }
    }
}

// ── Comparing names ──────────────────────────────────────────────────────

/// A name's comparable base and number: "Verse One" is ("verse", 1), "Pre-Chorus" is
/// ("prechorus", None), "Chorus x2" is ("chorus", None).
pub fn key(s: &str) -> (String, Option<u32>) {
    let cleaned: String = s.to_lowercase().replace('\u{d7}', "x").chars().filter(|c| c.is_alphanumeric() || c.is_whitespace()).collect();
    let mut words: Vec<&str> = cleaned.split_whitespace().filter(|w| !is_repeat_marker(w)).collect();
    let mut n = None;
    if words.len() > 1 {
        if let Some(v) = words.last().and_then(|w| number(w, true)) {
            n = Some(v);
            words.pop();
        }
    }
    let base = match words.concat().as_str() {
        "turn" => "turnaround".to_string(),
        "pre" => "prechorus".to_string(),
        "end" => "ending".to_string(),
        other => other.to_string(),
    };
    (base, n)
}

/// A repeat marker such as "x2" or "2x" (joined forms only; "x 2" is not recognised).
fn is_repeat_marker(w: &str) -> bool {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    w.strip_prefix('x').is_some_and(digits) || w.strip_suffix('x').is_some_and(digits)
}

// ── Following the guide live ─────────────────────────────────────────────

#[derive(Clone, Debug)]
struct Pending {
    call: Call,
    fire: f64,
    /// Made from settled words.
    exact: bool,
    fired: bool,
    /// The time (call-time scale) of the latest evidence for it, so guesses that drift later as
    /// the sentence grows still find it.
    seen: f64,
    /// The `now` of the latest evidence.
    heard_at: f64,
}

/// Follows the engine's guesses and settled words and says which calls are due.
#[derive(Clone, Debug)]
pub struct Tracker {
    pub settings: TimingSettings,
    pub guess_lag: f64,
    words: Vec<Word>,
    pending: Vec<Pending>,
    /// Whether this guide counts into sections: Some(true) once a call with a count was seen,
    /// Some(false) once a named call settled with none while nothing was known.
    counting: Option<bool>,
}

fn same_name(a: &Option<String>, b: &Option<String>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => key(a).0 == key(b).0,
        _ => false,
    }
}

impl Tracker {
    pub fn new(settings: TimingSettings) -> Self {
        Tracker { settings, guess_lag: GUESS_LAG, words: Vec::new(), pending: Vec::new(), counting: None }
    }

    fn counted_out(&self, last: Option<u32>) -> bool {
        self.settings.timing == Timing::Count && last.is_some_and(|n| n >= bar_beats(&self.settings))
    }

    /// How long a call in a counting guide waits for its count before it fires regardless.
    fn safety(&self) -> f64 {
        let bpm = self.settings.bpm.filter(|b| *b >= MIN_BPM).unwrap_or(DEFAULT_BPM);
        (SAFETY_BARS * f64::from(bar_beats(&self.settings)) * 60.0 / bpm).max(SAFETY_MIN)
    }

    fn waits_for_count(&self, c: &Call) -> bool {
        self.settings.timing == Timing::Count && self.counting == Some(true) && c.counts.len() < 2
    }

    /// The pending call nearest in time to `time` that has this name and is within the window.
    fn find(&self, name: &Option<String>, time: f64) -> Option<usize> {
        let dist = |p: &Pending| (p.call.time - time).abs().min((p.seen - time).abs());
        (0..self.pending.len())
            .filter(|&i| same_name(&self.pending[i].call.name, name) && dist(&self.pending[i]) <= MATCH_WINDOW)
            .min_by(|&a, &b| dist(&self.pending[a]).total_cmp(&dist(&self.pending[b])))
    }

    /// Words from the engine at time `now`: settled (they have their own times) or guesses (they
    /// do not, and may be revised).
    pub fn heard(&mut self, words: &[Word], settled: bool, now: f64) {
        if words.is_empty() {
            return;
        }
        if settled {
            self.settled(words, now);
        } else {
            self.guessed(words, now);
        }
        self.pending.retain(|p| now < p.fire + KEEP_AFTER);
    }

    fn settled(&mut self, words: &[Word], now: f64) {
        self.words.extend(words.iter().cloned());
        self.words.retain(|w| w.start >= now - WORD_WINDOW);
        for c in calls(&self.words) {
            if c.counts.len() >= 2 {
                self.counting = Some(true);
            } else if c.name.is_some() && c.counts.is_empty() && self.counting.is_none() && now - c.time >= LEARN_SETTLE {
                self.counting = Some(false);
            }
            let waiting = self.waits_for_count(&c);
            match self.find(&c.name, c.time) {
                Some(i) => {
                    let fire = fire_time(&c, &self.settings);
                    let p = &mut self.pending[i];
                    p.call = c.clone();
                    p.exact = true;
                    p.seen = c.time;
                    p.heard_at = now;
                    // A counting guide's call with no count yet keeps waiting for the count.
                    if !p.fired && !waiting {
                        p.fire = fire;
                    }
                }
                None if c.time >= now - RECENT_CALL => {
                    let fire = if waiting { c.time + self.safety() } else { fire_time(&c, &self.settings) };
                    self.pending.push(Pending { seen: c.time, heard_at: now, call: c, fire, exact: true, fired: false });
                }
                None => {}
            }
        }
    }

    fn guessed(&mut self, words: &[Word], now: f64) {
        let at = now - self.guess_lag;
        let stamped: Vec<Word> = words.iter().map(|w| Word::new(at, w.text.as_str())).collect();
        let toks = flatten(&stamped);
        if toks.is_empty() {
            return;
        }
        if toks.iter().all(|t| number(&t.t, false).is_some()) {
            self.numbers_guessed(toks.last().and_then(|t| number(&t.t, false)), now);
            return;
        }
        for g in calls(&stamped) {
            if let Some(i) = self.find(&g.name, at) {
                let counted_out = self.counted_out(g.last_count);
                let p = &mut self.pending[i];
                p.seen = at;
                p.heard_at = now;
                // Settled and already-fired calls are left alone.
                if !p.exact && !p.fired {
                    p.call.name = g.name.clone();
                    p.call.last_count = g.last_count;
                    if counted_out {
                        p.fire = p.fire.min(now);
                    }
                }
                continue;
            }
            // The recogniser changing its mind about a name it heard moments ago.
            let revised = (0..self.pending.len()).find(|&i| {
                let p = &self.pending[i];
                !p.exact && !p.fired && p.call.name.is_some() && g.name.is_some() && now - p.heard_at <= REVISE_WITHIN && (p.seen - at).abs() <= REVISE_NEAR
            });
            if let Some(i) = revised {
                let counted_out = self.counted_out(g.last_count);
                let p = &mut self.pending[i];
                p.call.name = g.name.clone();
                p.call.last_count = g.last_count;
                p.seen = at;
                p.heard_at = now;
                if counted_out {
                    p.fire = p.fire.min(now);
                }
                continue;
            }
            let call = Call { counts: Vec::new(), ..g };
            let fire = if self.counted_out(call.last_count) {
                now
            } else if self.settings.timing == Timing::Count && self.counting == Some(true) {
                now + self.safety()
            } else {
                fire_time(&call, &self.settings)
            };
            self.pending.push(Pending { seen: at, heard_at: now, call, fire, exact: false, fired: false });
        }
    }

    /// A guess of only numbers, shortly after a pending call: the count moves on.
    fn numbers_guessed(&mut self, last: Option<u32>, now: f64) {
        let Some(n) = last else { return };
        if self.settings.timing != Timing::Count {
            return;
        }
        let bar = bar_beats(&self.settings);
        let newest = (0..self.pending.len()).filter(|&i| !self.pending[i].fired && now - self.pending[i].heard_at <= NUMBERS_AFTER).max_by(|&a, &b| self.pending[a].heard_at.total_cmp(&self.pending[b].heard_at));
        if let Some(i) = newest {
            let p = &mut self.pending[i];
            if n > p.call.last_count.unwrap_or(0) {
                p.call.last_count = Some(n);
                p.heard_at = now;
                if n >= bar {
                    p.fire = p.fire.min(now);
                }
            }
        }
    }

    /// The calls whose time has come, each returned once.
    pub fn due(&mut self, now: f64) -> Vec<Call> {
        let mut ready: Vec<usize> = (0..self.pending.len()).filter(|&i| !self.pending[i].fired && self.pending[i].fire <= now).collect();
        ready.sort_by(|&a, &b| self.pending[a].fire.total_cmp(&self.pending[b].fire));
        let out = ready
            .into_iter()
            .map(|i| {
                self.pending[i].fired = true;
                self.pending[i].call.clone()
            })
            .collect();
        self.pending.retain(|p| now < p.fire + KEEP_AFTER);
        out
    }

    /// The earliest time a pending call is due.
    pub fn next_due(&self) -> Option<f64> {
        self.pending.iter().filter(|p| !p.fired).map(|p| p.fire).min_by(f64::total_cmp)
    }
}

// ── Giving words times ───────────────────────────────────────────────────

/// The engine's text is a whole sentence that grows and is revised; this gives each word the
/// moment it was first seen at its position (less the lag), so a revision later in the sentence
/// does not move the words before it.
#[derive(Clone, Debug)]
pub struct WordClock {
    pub lag: f64,
    settled: Vec<Word>,
    live: Vec<Word>,
}

impl Default for WordClock {
    fn default() -> Self {
        WordClock::new(GUESS_LAG)
    }
}

fn same_word(a: &str, b: &str) -> bool {
    let plain = |s: &str| s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect::<String>();
    plain(a) == plain(b)
}

impl WordClock {
    pub fn new(lag: f64) -> Self {
        WordClock { lag, settled: Vec::new(), live: Vec::new() }
    }

    /// `text` as words, each keeping the time the live word at its position had when it is the
    /// same word, and `now - lag` otherwise.
    fn timed(&self, text: &str, now: f64) -> Vec<Word> {
        text.split_whitespace()
            .enumerate()
            .map(|(i, w)| match self.live.get(i) {
                Some(old) if same_word(&old.text, w) => Word { text: w.to_string(), ..old.clone() },
                _ => Word::new(now - self.lag, w),
            })
            .collect()
    }

    /// The sentence so far, still revisable: the settled words then the live ones.
    pub fn interim(&mut self, text: &str, now: f64) -> Vec<Word> {
        self.live = self.timed(text, now);
        self.settled.iter().chain(&self.live).cloned().collect()
    }

    /// The oldest live words are settled now.
    pub fn locked(&mut self, text: &str, now: f64) -> Vec<Word> {
        let out = self.timed(text, now);
        self.live.drain(..out.len().min(self.live.len()));
        self.settled.extend(out.iter().cloned());
        out
    }

    /// The sentence ended: its last words, and all state cleared.
    pub fn sentence_end(&mut self, text: &str, now: f64) -> Vec<Word> {
        let out = self.timed(text, now);
        self.settled.clear();
        self.live.clear();
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ws(items: &[(&str, f64)]) -> Vec<Word> {
        items.iter().map(|(t, s)| Word::new(*s, *t)).collect()
    }

    fn one(items: &[(&str, f64)]) -> Call {
        let c = calls(&ws(items));
        assert_eq!(c.len(), 1, "{c:?}");
        c.into_iter().next().unwrap()
    }

    #[test]
    fn tokens_split_and_lowercase() {
        assert_eq!(tokens("Pre-Chorus,"), ["pre", "chorus"]);
        assert_eq!(tokens("2."), ["2"]);
        assert!(tokens(" ,. ").is_empty());
    }

    #[test]
    fn numbers_and_sound_alikes() {
        assert_eq!(number("7", true), Some(7));
        assert_eq!(number("ten", true), Some(10));
        assert_eq!(number("to", true), None);
        assert_eq!(number("to", false), Some(2));
        assert_eq!(number("for", false), Some(4));
        assert_eq!(number("won", false), Some(1));
        assert_eq!(number("tree", false), Some(3));
        assert_eq!(number("chorus", false), None);
    }

    #[test]
    fn name_alone() {
        let c = one(&[("Chorus", 0.0)]);
        assert_eq!(c, Call { name: Some("Chorus".into()), time: 0.0, counts: vec![], last_count: None });
    }

    #[test]
    fn name_and_count_in() {
        let c = one(&[("Chorus", 0.0), ("two", 1.0), ("three", 2.0), ("four", 3.0)]);
        assert_eq!(c.name.as_deref(), Some("Chorus"));
        assert_eq!(c.counts, [1.0, 2.0, 3.0]);
        assert_eq!(c.last_count, Some(4));
    }

    #[test]
    fn section_number() {
        let c = one(&[("Verse", 0.0), ("two", 1.0)]);
        assert_eq!(c.name.as_deref(), Some("Verse 2"));
        assert!(c.counts.is_empty());
    }

    #[test]
    fn section_number_then_count_that_repeats_the_number() {
        // "Verse two, two, three, four": the first two is the number, the next run is the count.
        let c = one(&[("Verse", 0.0), ("two", 1.0), ("two", 2.0), ("three", 3.0), ("four", 4.0)]);
        assert_eq!(c.name.as_deref(), Some("Verse 2"));
        assert_eq!(c.counts, [2.0, 3.0, 4.0]);
        assert_eq!(c.last_count, Some(4));
    }

    #[test]
    fn a_number_followed_by_the_next_is_a_count_not_a_section_number() {
        let c = one(&[("Verse", 0.0), ("two", 1.0), ("three", 2.0)]);
        assert_eq!(c.name.as_deref(), Some("Verse"));
        assert_eq!(c.counts, [1.0, 2.0]);
    }

    #[test]
    fn a_stray_number_after_a_section_number_is_not_a_count() {
        let c = one(&[("Verse", 0.0), ("two", 1.0), ("two", 2.0)]);
        assert_eq!(c.name.as_deref(), Some("Verse 2"));
        assert!(c.counts.is_empty());
    }

    #[test]
    fn a_whole_bar_counted_from_one() {
        let c = one(&[("Chorus", 0.0), ("one", 1.0), ("two", 2.0), ("three", 3.0), ("four", 4.0)]);
        assert_eq!(c.name.as_deref(), Some("Chorus"));
        assert_eq!(c.counts.len(), 4);
        // Short of a bar, a one is the section's number.
        let c = one(&[("Chorus", 0.0), ("one", 1.0), ("two", 2.0)]);
        assert_eq!(c.name.as_deref(), Some("Chorus 1"));
    }

    #[test]
    fn sound_alike_is_not_a_number_on_its_own() {
        let c = one(&[("go", 0.0), ("to", 1.0), ("the", 2.0), ("bridge", 3.0)]);
        assert_eq!(c.name.as_deref(), Some("Bridge"));
        assert!(c.counts.is_empty());
        let c = one(&[("Verse", 0.0), ("to", 1.0)]);
        assert_eq!(c.name.as_deref(), Some("Verse"));
    }

    #[test]
    fn sound_alike_may_start_a_count_of_two_or_more() {
        let c = one(&[("Chorus", 0.0), ("to", 1.0), ("three", 2.0), ("for", 3.0)]);
        assert_eq!(c.name.as_deref(), Some("Chorus"));
        assert_eq!(c.counts, [1.0, 2.0, 3.0]);
        assert_eq!(c.last_count, Some(4));
    }

    #[test]
    fn compound_names() {
        assert_eq!(one(&[("Pre-Chorus", 0.0)]).name.as_deref(), Some("Pre-Chorus"));
        assert_eq!(one(&[("pre", 0.0), ("chorus", 0.5)]).name.as_deref(), Some("Pre-Chorus"));
        assert_eq!(one(&[("prechorus", 0.0)]).name.as_deref(), Some("Pre-Chorus"));
        assert_eq!(one(&[("Post", 0.0), ("Chorus", 0.5)]).name.as_deref(), Some("Post-Chorus"));
        assert_eq!(one(&[("turn", 0.0), ("around", 0.5)]).name.as_deref(), Some("Turnaround"));
        assert_eq!(one(&[("Turnaround", 0.0)]).name.as_deref(), Some("Turnaround"));
        assert!(calls(&ws(&[("pre", 0.0), ("game", 1.0), ("turn", 2.0), ("left", 3.0)])).is_empty());
    }

    #[test]
    fn plain_speech_is_no_calls() {
        assert!(calls(&ws(&[("the", 0.0), ("lord", 1.0), ("is", 2.0), ("good", 3.0)])).is_empty());
        assert!(calls(&[]).is_empty());
    }

    #[test]
    fn count_split_across_a_pause_merges() {
        let c = one(&[("Interlude", 10.0), ("two", 11.0), ("three", 12.0), ("four", 13.0)]);
        assert_eq!(c.name.as_deref(), Some("Interlude"));
        assert_eq!(c.counts, [11.0, 12.0, 13.0]);
        // A stray word between the number and the rest of the count.
        let c = one(&[("Interlude", 10.0), ("two", 11.0), ("uh", 11.5), ("three", 12.0), ("four", 13.0)]);
        assert_eq!(c.name.as_deref(), Some("Interlude"));
        assert_eq!(c.counts, [11.0, 12.0, 13.0]);
        assert_eq!(c.last_count, Some(4));
    }

    #[test]
    fn bare_count_continues_a_calls_count() {
        let c = one(&[("Chorus", 0.0), ("two", 1.0), ("uh", 1.5), ("three", 2.0), ("four", 3.0)]);
        assert_eq!(c.counts, [1.0, 2.0, 3.0]);
        let c = one(&[("Chorus", 0.0), ("two", 1.0), ("three", 2.0), ("so", 2.5), ("four", 3.0), ("five", 4.0)]);
        assert_eq!(c.last_count, Some(5));
    }

    #[test]
    fn bare_count_before_any_call_is_the_songs_count_in() {
        assert!(calls(&ws(&[("one", 0.0), ("two", 1.0), ("three", 2.0), ("four", 3.0)])).is_empty());
    }

    #[test]
    fn bare_count_after_a_call_is_an_unnamed_call() {
        let c = calls(&ws(&[("Chorus", 0.0), ("two", 1.0), ("three", 2.0), ("four", 3.0), ("one", 20.0), ("two", 21.0), ("three", 22.0), ("four", 23.0)]));
        assert_eq!(c.len(), 2);
        assert_eq!(c[1].name, None);
        assert_eq!(c[1].time, 20.0);
        assert_eq!(c[1].counts, [21.0, 22.0, 23.0]);
        assert_eq!(c[1].last_count, Some(4));
    }

    #[test]
    fn bare_count_starting_high_needs_to_be_well_after() {
        let near = calls(&ws(&[("Chorus", 0.0), ("two", 1.0), ("three", 2.0), ("four", 3.0), ("six", 5.0), ("seven", 6.0)]));
        assert_eq!(near.len(), 1);
        let far = calls(&ws(&[("Chorus", 0.0), ("two", 1.0), ("three", 2.0), ("four", 3.0), ("six", 20.0), ("seven", 21.0)]));
        assert_eq!(far.len(), 2);
    }

    #[test]
    fn a_single_bare_number_is_nothing() {
        assert_eq!(calls(&ws(&[("Chorus", 0.0), ("two", 1.0), ("three", 2.0), ("four", 3.0), ("one", 20.0)])).len(), 1);
    }

    #[test]
    fn same_name_close_together_is_one_call() {
        let c = calls(&ws(&[("Chorus", 0.0), ("Chorus", 2.0)]));
        assert_eq!(c.len(), 1);
        assert_eq!(c[0].time, 0.0);
        assert_eq!(calls(&ws(&[("Chorus", 0.0), ("Chorus", 20.0)])).len(), 2);
        // The second one's count is not lost.
        let c = one(&[("Chorus", 0.0), ("Chorus", 1.0), ("two", 2.0), ("three", 3.0), ("four", 4.0)]);
        assert_eq!(c.counts.len(), 3);
    }

    #[test]
    fn breakdown_after_a_call_is_dropped() {
        let c = one(&[("Chorus", 0.0), ("breakdown", 1.0)]);
        assert_eq!(c.name.as_deref(), Some("Chorus"));
        let c = calls(&ws(&[("Chorus", 0.0), ("breakdown", 10.0)]));
        assert_eq!(c.len(), 2);
        assert_eq!(calls(&ws(&[("breakdown", 0.0)])).len(), 1);
    }

    fn settings() -> TimingSettings {
        TimingSettings::default()
    }

    fn call(time: f64, counts: &[f64], last: Option<u32>) -> Call {
        Call { name: Some("Chorus".into()), time, counts: counts.to_vec(), last_count: last }
    }

    #[test]
    fn timing_parse() {
        assert_eq!(Timing::parse("bars"), Timing::Bars);
        assert_eq!(Timing::parse("Seconds"), Timing::Seconds);
        assert_eq!(Timing::parse("call"), Timing::Call);
        assert_eq!(Timing::parse("count"), Timing::Count);
        assert_eq!(Timing::parse("nonsense"), Timing::Count);
        let d = TimingSettings::default();
        assert_eq!((d.timing, d.bars, d.seconds, d.bpm, d.beats_per_bar), (Timing::Count, 1.0, 2.0, None, 4));
    }

    #[test]
    fn fire_time_call_and_seconds() {
        let c = call(5.0, &[], None);
        assert_eq!(fire_time(&c, &TimingSettings { timing: Timing::Call, ..settings() }), 5.0);
        assert_eq!(fire_time(&c, &TimingSettings { timing: Timing::Seconds, seconds: 3.0, ..settings() }), 8.0);
    }

    #[test]
    fn fire_time_bars_uses_tempo_or_falls_back() {
        let c = call(10.0, &[], None);
        let s = TimingSettings { timing: Timing::Bars, bars: 2.0, bpm: Some(120.0), ..settings() };
        assert!((fire_time(&c, &s) - 14.0).abs() < 1e-9);
        let s = TimingSettings { bpm: None, seconds: 2.5, ..s };
        assert_eq!(fire_time(&c, &s), 12.5);
        let s = TimingSettings { bpm: Some(5.0), seconds: 2.5, timing: Timing::Bars, ..settings() };
        assert_eq!(fire_time(&c, &s), 12.5);
    }

    #[test]
    fn fire_time_count_lands_after_the_bars_last_beat() {
        // Counted two, three, four a half second apart: the section is a beat after four.
        let c = call(0.0, &[1.0, 1.5, 2.0], Some(4));
        assert!((fire_time(&c, &settings()) - 2.5).abs() < 1e-9);
        // Cut short at three: the missing beat comes too.
        let c = call(0.0, &[1.0, 1.5], Some(3));
        assert!((fire_time(&c, &settings()) - 2.5).abs() < 1e-9);
    }

    #[test]
    fn fire_time_count_uses_the_median_gap_and_a_longer_bar() {
        let c = call(0.0, &[1.0, 1.5, 2.5], Some(4));
        // Gaps 0.5 and 1.0: median 0.75.
        assert!((fire_time(&c, &settings()) - 3.25).abs() < 1e-9);
        let s = TimingSettings { beats_per_bar: 6, ..settings() };
        let c = call(0.0, &[1.0, 2.0], Some(4));
        assert!((fire_time(&c, &s) - 5.0).abs() < 1e-9);
    }

    #[test]
    fn fire_time_count_falls_back_without_a_usable_count() {
        let c = call(10.0, &[11.0], Some(2));
        assert_eq!(fire_time(&c, &settings()), 12.0);
        let s = TimingSettings { bpm: Some(60.0), ..settings() };
        assert_eq!(fire_time(&c, &s), 14.0);
        let same = call(10.0, &[11.0, 11.0], Some(3));
        assert_eq!(fire_time(&same, &settings()), 12.0);
    }

    #[test]
    fn key_forms() {
        assert_eq!(key("Verse One"), ("verse".into(), Some(1)));
        assert_eq!(key("Verse 2"), ("verse".into(), Some(2)));
        assert_eq!(key("Pre-Chorus"), ("prechorus".into(), None));
        assert_eq!(key("Chorus x2"), ("chorus".into(), None));
        assert_eq!(key("Chorus 2 x2"), ("chorus".into(), Some(2)));
        assert_eq!(key("Turn"), ("turnaround".into(), None));
        assert_eq!(key("pre"), ("prechorus".into(), None));
        assert_eq!(key("End"), ("ending".into(), None));
        assert_eq!(key("Chorus"), ("chorus".into(), None));
        // A trailing sound-alike is not a number; a lone word is never split.
        assert_eq!(key("Go To"), ("goto".into(), None));
        assert_eq!(key("Ten"), ("ten".into(), None));
    }

    fn tracker(timing: Timing) -> Tracker {
        Tracker::new(TimingSettings { timing, ..settings() })
    }

    fn texts(t: &[&str]) -> Vec<Word> {
        t.iter().map(|s| Word::new(0.0, *s)).collect()
    }

    #[test]
    fn settled_call_fires_once_at_its_time() {
        let mut t = tracker(Timing::Count);
        t.heard(&ws(&[("Chorus", 0.0), ("two", 0.5), ("three", 1.0), ("four", 1.5)]), true, 2.0);
        assert!(t.due(1.9).is_empty());
        assert!((t.next_due().unwrap() - 2.0).abs() < 1e-9);
        let due = t.due(2.0);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].name.as_deref(), Some("Chorus"));
        assert!(t.due(5.0).is_empty());
        assert_eq!(t.next_due(), None);
        // The same words arriving again do not fire it again.
        t.heard(&ws(&[("Chorus", 0.0), ("two", 0.5), ("three", 1.0), ("four", 1.5)]), true, 6.0);
        assert!(t.due(10.0).is_empty());
    }

    #[test]
    fn guess_then_settled_fires_once() {
        let mut t = tracker(Timing::Call);
        t.heard(&texts(&["Chorus"]), false, 10.0);
        assert_eq!(t.due(10.0).len(), 1);
        t.heard(&ws(&[("Chorus", 9.5)]), true, 11.0);
        assert!(t.due(20.0).is_empty());
    }

    #[test]
    fn guesses_count_to_the_end_of_the_bar_and_fire_at_once() {
        let mut t = tracker(Timing::Count);
        // In a guide not yet known to count, the name alone waits the fallback time.
        t.heard(&texts(&["Chorus"]), false, 10.0);
        assert!(t.due(10.1).is_empty());
        t.heard(&texts(&["two"]), false, 10.5);
        assert!(t.due(10.6).is_empty());
        t.heard(&texts(&["two three"]), false, 11.0);
        t.heard(&texts(&["two three four"]), false, 11.4);
        let due = t.due(11.4);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].last_count, Some(4));
    }

    #[test]
    fn a_guess_with_its_count_fires_when_counted_out() {
        let mut t = tracker(Timing::Count);
        t.heard(&texts(&["Chorus two three four"]), false, 3.0);
        assert_eq!(t.due(3.0).len(), 1);
    }

    #[test]
    fn newest_guess_names_the_call_best() {
        let mut t = tracker(Timing::Call);
        let mut t2 = tracker(Timing::Seconds);
        t2.settings.seconds = 5.0;
        t2.heard(&texts(&["Chorus 2"]), false, 1.0);
        // "Chorus 2" becomes "Chorus" once "three" follows.
        t2.heard(&texts(&["Chorus two three"]), false, 2.0);
        let due = t2.due(10.0);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].name.as_deref(), Some("Chorus"));
        t.heard(&texts(&["Verse"]), false, 1.0);
        t.heard(&texts(&["Intro"]), false, 1.2);
        let due = t.due(5.0);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].name.as_deref(), Some("Intro"));
    }

    #[test]
    fn a_counting_guide_waits_for_the_count() {
        let mut t = tracker(Timing::Count);
        // A first call settles with a count: this guide counts.
        t.heard(&ws(&[("Verse", 0.0), ("two", 0.5), ("three", 1.0), ("four", 1.5)]), true, 2.0);
        assert_eq!(t.due(2.0).len(), 1);
        // The next call's name arrives alone: it waits (about 4 s at the assumed tempo).
        t.heard(&texts(&["Chorus"]), false, 40.0);
        assert!(t.due(42.0).is_empty());
        assert!(t.due(43.0).is_empty());
        t.heard(&texts(&["two"]), false, 40.6);
        t.heard(&texts(&["two three four"]), false, 41.8);
        assert_eq!(t.due(41.8).len(), 1);
    }

    #[test]
    fn a_counting_guide_fires_by_the_safety_time_without_a_count() {
        let mut t = tracker(Timing::Count);
        t.heard(&ws(&[("Verse", 0.0), ("two", 0.5), ("three", 1.0), ("four", 1.5)]), true, 2.0);
        let _ = t.due(2.0);
        t.heard(&texts(&["Chorus"]), false, 40.0);
        let at = t.next_due().unwrap();
        assert!(at > 42.0 && at < 50.0, "{at}");
        assert_eq!(t.due(at).len(), 1);
    }

    #[test]
    fn a_guide_that_does_not_count_is_learned() {
        let mut t = tracker(Timing::Count);
        t.heard(&ws(&[("Chorus", 0.0)]), true, 4.0);
        assert_eq!(t.counting, Some(false));
        // Just said: the count may still come, so nothing is learned yet.
        let mut t = tracker(Timing::Count);
        t.heard(&ws(&[("Chorus", 0.0)]), true, 0.5);
        assert_eq!(t.counting, None);
    }

    #[test]
    fn settled_refines_a_pending_guess_and_recomputes() {
        let mut t = tracker(Timing::Seconds);
        t.heard(&texts(&["Chorus"]), false, 10.0);
        let first = t.next_due().unwrap();
        // The settled word is earlier than the guess stamped it.
        t.heard(&ws(&[("Chorus", 9.0)]), true, 10.5);
        let second = t.next_due().unwrap();
        assert!(second < first, "{second} {first}");
        assert!((second - 11.0).abs() < 1e-9);
        assert_eq!(t.due(12.0).len(), 1);
        assert!(t.due(30.0).is_empty());
    }

    #[test]
    fn settled_and_fired_calls_are_not_changed_by_guesses() {
        let mut t = tracker(Timing::Call);
        t.heard(&ws(&[("Verse", 5.0)]), true, 5.5);
        assert_eq!(t.due(5.5).len(), 1);
        t.heard(&texts(&["Verse"]), false, 6.0);
        t.heard(&texts(&["Chorus"]), false, 6.3);
        // Only the Chorus is new; the Verse is not renamed.
        let due = t.due(7.0);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].name.as_deref(), Some("Chorus"));
    }

    #[test]
    fn two_different_sections_are_both_followed() {
        let mut t = tracker(Timing::Call);
        t.heard(&texts(&["Chorus"]), false, 10.0);
        t.heard(&texts(&["Bridge"]), false, 25.0);
        let due = t.due(26.0);
        assert_eq!(due.iter().filter_map(|c| c.name.as_deref()).collect::<Vec<_>>(), ["Chorus", "Bridge"]);
    }

    #[test]
    fn old_calls_are_dropped() {
        let mut t = tracker(Timing::Call);
        t.heard(&texts(&["Chorus"]), false, 10.0);
        assert_eq!(t.due(10.0).len(), 1);
        t.heard(&texts(&["Bridge"]), false, 100.0);
        assert_eq!(t.pending.len(), 1);
    }

    #[test]
    fn old_settled_words_do_not_start_calls() {
        let mut t = tracker(Timing::Call);
        t.heard(&ws(&[("Chorus", 0.0)]), true, 100.0);
        assert_eq!(t.next_due(), None);
    }

    #[test]
    fn word_clock_keeps_first_times() {
        let mut c = WordClock::new(0.5);
        let a = c.interim("go to", 10.0);
        assert_eq!(a.iter().map(|w| w.start).collect::<Vec<_>>(), [9.5, 9.5]);
        let b = c.interim("go to the bridge", 11.0);
        assert_eq!(b.iter().map(|w| w.start).collect::<Vec<_>>(), [9.5, 9.5, 10.5, 10.5]);
        // A revision at one position gives that word and not the earlier ones a new time.
        let r = c.interim("go two the bridge", 12.0);
        assert_eq!(r.iter().map(|w| w.start).collect::<Vec<_>>(), [9.5, 11.5, 10.5, 10.5]);
    }

    #[test]
    fn word_clock_locks_the_oldest_words() {
        let mut c = WordClock::new(0.5);
        c.interim("chorus two three", 10.0);
        let l = c.locked("chorus two", 10.2);
        assert_eq!(l.len(), 2);
        assert_eq!(l[0].start, 9.5);
        // What is left is live, after the settled words.
        let live = c.interim("three four", 11.0);
        assert_eq!(live.iter().map(|w| w.text.as_str()).collect::<Vec<_>>(), ["chorus", "two", "three", "four"]);
        assert_eq!(live[2].start, 9.5);
        assert_eq!(live[3].start, 10.5);
        let end = c.sentence_end("three four five", 12.0);
        assert_eq!(end.iter().map(|w| w.start).collect::<Vec<_>>(), [9.5, 10.5, 11.5]);
        // All state is cleared.
        assert!(c.interim("", 13.0).is_empty());
    }

    #[test]
    fn word_clock_works_end_to_end_with_calls() {
        let mut c = WordClock::default();
        let mut t = tracker(Timing::Count);
        let w = c.interim("Chorus", 20.0);
        t.heard(&w, false, 20.0);
        let w = c.interim("Chorus two three four", 22.0);
        t.heard(&w, false, 22.0);
        assert_eq!(t.due(22.0).len(), 1);
        let w = c.sentence_end("Chorus two three four", 23.0);
        t.heard(&w, true, 23.0);
        assert!(t.due(40.0).is_empty());
    }

    #[test]
    fn vocabulary_lists_the_names() {
        assert!(VOCABULARY.contains(&"Chorus") && VOCABULARY.contains(&"Pre-Chorus") && VOCABULARY.contains(&"Post-Chorus"));
        assert!(!VOCABULARY.contains(&"Turnaround"));
    }
}
