//! How Whisper, which hears a whole stretch of audio at a time, is turned into the live text the detector reads.
//!
//! The same rules as the Neural Engine engine's (`whisper-speech/Sources/StreamPolicy/StreamPolicy.swift`), line for line, so
//! both computers turn the same passes into the same text; the checks below are the Swift `policy-check` cases. Change both
//! together.
//!
//! Every `HOP` seconds the audio since the buffer's start is transcribed whole. Words two passes in a row agree on are
//! confirmed; what comes after is a tentative tail, shown at once so detection does not wait for it to settle. Confirmed
//! words are fed back as the decoder's forced prefix, so the next pass cannot rewrite them. A chapter or verse number is held
//! back from the tail until two passes agree on it: Whisper's first read of a number is often cut off mid-word and corrected a
//! pass later ("Psalm 82.2" then "82, verse 6"). The buffer is cut after a finished sentence, or once it has run `CUT_AFTER`
//! seconds.

#[derive(Clone, Debug, PartialEq)]
pub struct Segment {
    pub words: Vec<String>,
    pub start: f64,
    pub end: f64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Output {
    /// Sentences that ended, in order.
    pub finals: Vec<String>,
    /// The running text (confirmed words and the tail) when it changed.
    pub interim: Option<String>,
    /// Words of this pass that the buffer moved past (they are no longer in the forced prefix).
    pub cut_words: usize,
}

/// Seconds of audio between passes.
pub const HOP: f64 = 1.5;
/// A buffer this long confirms all but its last segment, agreed or not.
pub const MAX_BUFFER: f64 = 14.0;
/// …and is cut at the last confirmed segment even without a sentence end.
pub const CUT_AFTER: f64 = 14.0;
/// Whisper hears 30 s at most: a buffer this long is finished and started over.
pub const HARD_CUT: f64 = 25.0;
/// With nothing new this long, what was heard is a finished sentence.
pub const QUIET_FINAL: f64 = 2.5;
/// Loudness is measured in steps this long (seconds).
pub const FRAME: f64 = 0.1;
/// A pass that ends this long before its audio…
pub const STOPPED_GAP: f64 = 2.0;
/// …with at least this much speech-loud audio after its last word stopped early.
pub const STOPPED_SPEECH: f64 = 0.8;

/// The loudness of `pcm` (16 kHz) in `FRAME` steps.
pub fn loudness(pcm: &[f32]) -> Vec<f32> {
    pcm.chunks((16_000.0 * FRAME) as usize).map(|c| (c.iter().map(|x| x * x).sum::<f32>() / c.len() as f32).sqrt()).collect()
}

#[derive(Default)]
pub struct StreamPolicy {
    pub buffer_start: f64,
    /// Words confirmed in this buffer: the forced prefix of the next pass.
    pub confirmed: Vec<String>,
    done_in_buffer: usize,
    previous: Option<Vec<String>>,
    utterance: Vec<String>,
    last_interim: String,
    last_change: f64,
    /// The preacher is still talking at the end of the window (set by the caller before each pass from the audio's loudness).
    /// Words that stop changing while speech goes on are a stalled pass, not a finished sentence.
    pub speaking: bool,
}

const NUMBER_WORDS: &[&str] = &[
    "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen",
    "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty", "thirty", "forty", "fifty", "sixty", "seventy",
    "eighty", "ninety", "hundred", "first", "second", "third", "fourth", "fifth",
];

pub fn norm(w: &str) -> String {
    w.to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '\'').collect()
}

pub fn ends_sentence(w: &str) -> bool {
    let t = w.trim_end_matches(['"', '”', '\'', '’']);
    matches!(t.chars().last(), Some('.' | '?' | '!'))
}

pub fn is_number(w: &str) -> bool {
    w.chars().any(|c| c.is_ascii_digit()) || NUMBER_WORDS.contains(&norm(w).as_str())
}

/// `a`'s words are the first words of `b`, and `b` has more.
fn is_word_prefix(a: &str, b: &str) -> bool {
    let (a, b): (Vec<String>, Vec<String>) = (a.split_whitespace().map(norm).collect(), b.split_whitespace().map(norm).collect());
    a.len() < b.len() && b.starts_with(&a)
}

/// The tail (`words` from `start`) up to its first number the last pass didn't also hear: that waits for a second pass to
/// agree on it. "Agree" is local: the same number after the same word ("Psalm 82", "verse 6") in the last pass, wherever it
/// stood there. Agreement from the start of the stretch let an unsettled word earlier in the sentence hold a citation back
/// for the whole sentence (the accented clip, 28 Nov 2026: "Psalm 82 verse 6" shown 6 to 10 s late).
fn holding_numbers<'a>(words: &'a [String], start: usize, last_pass: &[String]) -> &'a [String] {
    let heard: std::collections::HashSet<(String, String)> = last_pass.windows(2).map(|w| (norm(&w[0]), norm(&w[1]))).collect();
    let tail = &words[start..];
    for (i, w) in tail.iter().enumerate() {
        if !is_number(w) {
            continue;
        }
        let k = start + i;
        // A number with two words after it in this pass wasn't cut off by the end of the audio: it shows at once. Only one
        // at the very end waits for the next pass ("Psalm 82.2" read as the audio ended, "82, verse 6" a pass later).
        let settled_by_what_follows = words.len() - k > 2;
        let agreed = k > 0 && heard.contains(&(norm(&words[k - 1]), norm(w)));
        if !agreed && !settled_by_what_follows {
            return &tail[..i];
        }
    }
    tail
}

impl StreamPolicy {
    pub fn new() -> StreamPolicy {
        StreamPolicy::default()
    }

    pub fn prefix(&self) -> String {
        self.confirmed.join(" ")
    }

    /// A pass came back with fewer words than the last one although more audio has arrived: the model stopped right after the
    /// forced prefix and the words it had heard a pass ago are gone. The caller decodes again from a shorter prefix.
    pub fn shrank(&self, count: usize) -> bool {
        match &self.previous {
            Some(p) if !self.confirmed.is_empty() => count + 1 < p.len(),
            _ => false,
        }
    }

    /// The model stopped well before the audio did while the preacher was still talking: its last word ends more than
    /// `STOPPED_GAP` seconds before the window's end, and the audio after it is as loud as the speech it did hear. Then words
    /// were dropped, and the caller decodes again from a shorter prefix, keeping the longer result. `frames` is the window's
    /// loudness (RMS) in `FRAME` second steps from its start.
    pub fn stopped_early(segments: &[Segment], window: f64, frames: &[f32]) -> bool {
        let Some(last_end) = segments.iter().rev().find(|s| !s.words.is_empty()).map(|s| s.end) else { return false };
        if window - last_end < STOPPED_GAP || frames.is_empty() {
            return false;
        }
        let split = ((last_end / FRAME) as usize + 3).min(frames.len());
        let (heard, after) = frames.split_at(split);
        let mut loud: Vec<f32> = heard.to_vec();
        loud.sort_by(|a, b| a.total_cmp(b));
        let Some(&speech) = loud.get(loud.len() * 3 / 4) else { return false };
        let speaking = after.iter().filter(|&&f| f >= speech * 0.5).count() as f64 * FRAME;
        speech > 0.0 && speaking >= STOPPED_SPEECH
    }

    /// Whether the last second of the window is speech: as loud as the speech in the window (its 75th loudest step) by half.
    /// A quiet room, or a pause, is not.
    pub fn still_speaking(frames: &[f32]) -> bool {
        let tail = (1.0 / FRAME) as usize;
        if frames.len() <= tail {
            return false;
        }
        let mut sorted = frames.to_vec();
        sorted.sort_by(|a, b| a.total_cmp(b));
        let speech = sorted[sorted.len() * 3 / 4];
        let last = frames[frames.len() - tail..].iter().cloned().fold(0.0f32, f32::max);
        speech > 0.002 && last >= speech * 0.5
    }

    /// Whether the audio window since `buffer_start` is worth transcribing at all.
    pub fn worth_pass(&self, audio_end: f64, peak: f32) -> bool {
        audio_end - self.buffer_start >= 0.5 && peak >= 0.003
    }

    /// One pass's result, heard at audio time `t` (seconds since the stream began). `segments` are the words with their
    /// times relative to the window that was transcribed (which began at `buffer_start`).
    pub fn apply(&mut self, segments: &[Segment], t: f64) -> Output {
        let mut out = Output::default();
        let words: Vec<String> = segments.iter().flat_map(|s| s.words.iter().cloned()).collect();
        let last_pass = self.previous.clone().unwrap_or_default();
        let mut agree = 0;
        if let Some(prev) = &self.previous {
            while agree < words.len() && agree < prev.len() && norm(&words[agree]) == norm(&prev[agree]) {
                agree += 1;
            }
        }
        if t - self.buffer_start > MAX_BUFFER && segments.len() >= 2 {
            agree = agree.max(segments[..segments.len() - 1].iter().map(|s| s.words.len()).sum());
        }
        if agree > self.done_in_buffer {
            for w in &words[self.done_in_buffer..agree] {
                self.utterance.push(w.clone());
                if ends_sentence(w) {
                    out.finals.push(self.utterance.join(" "));
                    self.utterance.clear();
                }
            }
            self.done_in_buffer = agree;
            self.confirmed = words[..agree].to_vec();
        }
        // Move the buffer on past the last segment wholly confirmed, at a sentence end or once it has run long.
        let (mut cum, mut cut_words) = (0, 0);
        let mut cut_at: Option<f64> = None;
        let mut sentence_end = false;
        for s in segments {
            cum += s.words.len();
            if cum <= self.done_in_buffer {
                cut_at = Some(s.end);
                cut_words = cum;
                sentence_end = s.words.last().is_some_and(|w| ends_sentence(w));
            }
        }
        let mut current = words.clone();
        if let Some(c) = cut_at {
            if c > 0.5 && (sentence_end || t - self.buffer_start > CUT_AFTER) {
                self.buffer_start += c;
                self.confirmed.drain(..cut_words.min(self.confirmed.len()));
                current = words[cut_words..].to_vec();
                self.done_in_buffer -= cut_words;
                out.cut_words = cut_words;
            }
        }
        self.previous = Some(current.clone());
        let tail = &current[self.done_in_buffer.min(current.len())..];
        let shown_tail = holding_numbers(&current, self.done_in_buffer.min(current.len()), &last_pass);
        let shown_words: Vec<String> = self.utterance.iter().cloned().chain(shown_tail.iter().cloned()).collect();
        let mut shown = shown_words.join(" ");
        // Steady text: a pass that only stops short of what is on screen takes nothing back (Whisper's last words flicker
        // from pass to pass). A different word, or a finished sentence, still replaces it.
        if out.finals.is_empty() && is_word_prefix(&shown, &self.last_interim) {
            shown = self.last_interim.clone();
        }
        if shown != self.last_interim {
            self.last_change = t;
            self.last_interim = shown.clone();
            if !shown.is_empty() {
                out.interim = Some(shown);
            }
        }
        // A buffer that has run to Whisper's limit, or a long quiet: what was heard is finished, and the stream starts afresh.
        if t - self.buffer_start > HARD_CUT || (!self.utterance.is_empty() && t - self.last_change >= QUIET_FINAL && !self.speaking) {
            let rest: Vec<String> = self.utterance.iter().cloned().chain(tail.iter().cloned()).collect();
            if !rest.is_empty() {
                out.finals.push(rest.join(" "));
            }
            // After a quiet the stream starts again where the words stopped changing, not now, so speech the model stopped
            // short of is read afresh. A hard cut has read to its end, so it starts at now.
            let quiet = t - self.buffer_start <= HARD_CUT;
            let at = if quiet { self.buffer_start.max(self.last_change) } else { t };
            self.restart(at);
            if quiet {
                self.last_change = t;
            }
        }
        out
    }

    /// The audio ended: what is left, as a final.
    pub fn finish(&mut self) -> Output {
        let prev = self.previous.clone().unwrap_or_default();
        let rest: Vec<String> =
            self.utterance.iter().cloned().chain(prev[self.done_in_buffer.min(prev.len())..].iter().cloned()).collect();
        let start = self.buffer_start;
        self.restart(start);
        Output { finals: if rest.is_empty() { vec![] } else { vec![rest.join(" ")] }, interim: None, cut_words: 0 }
    }

    /// Starts over at `t`: nothing confirmed, nothing waiting.
    pub fn restart(&mut self, t: f64) {
        self.buffer_start = t;
        self.confirmed.clear();
        self.done_in_buffer = 0;
        self.previous = None;
        self.utterance.clear();
        self.last_interim.clear();
        self.last_change = t;
    }
}

// The Swift `policy-check` cases, the same inputs and the same expectations.
#[cfg(test)]
mod tests {
    use super::*;

    fn seg(text: &str, start: f64, end: f64) -> Segment {
        Segment { words: text.split(' ').map(String::from).collect(), start, end }
    }

    #[test]
    fn agreed_words_are_confirmed_and_the_tail_shows_at_once() {
        let mut p = StreamPolicy::new();
        let first = p.apply(&[seg("Turn to the book of", 0.0, 1.5)], 1.5);
        assert_eq!(first.interim.as_deref(), Some("Turn to the book of"));
        assert_eq!(p.prefix(), "");
        let second = p.apply(&[seg("Turn to the book of Romans", 0.0, 3.0)], 3.0);
        assert_eq!(p.prefix(), "Turn to the book of");
        assert_eq!(second.interim.as_deref(), Some("Turn to the book of Romans"));
    }

    #[test]
    fn a_number_waits_for_a_second_pass() {
        let mut p = StreamPolicy::new();
        let a0 = p.apply(&[seg("In Psalm 82.2", 0.0, 2.0)], 2.0);
        assert_eq!(a0.interim.as_deref(), Some("In Psalm"));
        let a = p.apply(&[seg("In Psalm 82, verse 6", 0.0, 3.5)], 3.5);
        assert_eq!(a.interim.as_deref(), Some("In Psalm 82, verse"), "82 has words after it; 6 is the last word and waits");
        assert_eq!(p.prefix(), "In Psalm");
        let b = p.apply(&[seg("In Psalm 82, verse 6 Heaven", 0.0, 5.0)], 5.0);
        assert_eq!(b.interim.as_deref(), Some("In Psalm 82, verse 6 Heaven"));
    }

    #[test]
    fn a_citation_shows_once_two_passes_agree_on_it_whatever_came_before() {
        let mut p = StreamPolicy::new();
        p.apply(&[seg("never recognized whom God created here. In Psalm 82, verse 6", 0.0, 5.0)], 5.0);
        // The words before the citation changed; "Psalm 82" and "verse 6" were heard the same.
        let b = p.apply(&[seg("never let organized whom God created here. In Psalm 82, verse 6, Heaven", 0.0, 6.5)], 6.5);
        assert!(b.interim.as_deref().unwrap_or("").contains("Psalm 82, verse 6"), "got {:?}", b.interim);
    }

    #[test]
    fn a_finished_sentence_is_a_final_and_the_buffer_moves_past_it() {
        let mut p = StreamPolicy::new();
        let mut finals = vec![];
        finals.extend(p.apply(&[seg("God is good.", 0.0, 1.5), seg("He is", 1.5, 3.0)], 3.0).finals);
        finals.extend(p.apply(&[seg("God is good.", 0.0, 1.5), seg("He is faithful", 1.5, 4.5)], 4.5).finals);
        finals.extend(p.apply(&[seg("God is good.", 0.0, 1.5), seg("He is faithful and", 1.5, 6.0)], 6.0).finals);
        assert_eq!(finals, vec!["God is good."]);
        assert!(p.buffer_start > 0.0);
        assert!(!p.prefix().starts_with("God is good."));
    }

    #[test]
    fn a_long_quiet_finishes_once_and_starts_afresh() {
        let mut p = StreamPolicy::new();
        let mut finals = vec![];
        finals.extend(p.apply(&[seg("Amen", 0.0, 1.0)], 1.5).finals);
        finals.extend(p.apply(&[seg("Amen", 0.0, 1.0)], 3.0).finals);
        let mut t = 4.5;
        while t <= 10.5 {
            finals.extend(p.apply(&[], t).finals);
            t += 1.5;
        }
        assert_eq!(finals, vec!["Amen"]);
        assert_eq!(p.prefix(), "");
    }

    #[test]
    fn a_shorter_pass_is_spotted() {
        let mut p = StreamPolicy::new();
        p.apply(&[seg("Now his older son was in the field and as he came near the house he heard music", 0.0, 6.0)], 6.0);
        p.apply(&[seg("Now his older son was in the field and as he came near the house he heard music and dancing", 0.0, 7.5)], 7.5);
        assert!(!p.shrank(19));
        assert!(p.shrank(15));
        assert!(!StreamPolicy::new().shrank(0));
    }

    #[test]
    fn a_quiet_restart_keeps_the_audio_since_the_words_stopped() {
        let mut p = StreamPolicy::new();
        let s = [seg("There is joy before the angels of God", 0.0, 3.0)];
        p.apply(&s, 3.0);
        p.apply(&s, 4.5);
        p.apply(&s, 6.0);
        p.apply(&s, 7.5);
        assert!(p.buffer_start <= 4.5 + 0.001, "got {}", p.buffer_start);
    }

    #[test]
    fn a_buffer_at_the_limit_is_finished_and_restarted() {
        let mut p = StreamPolicy::new();
        let mut words = String::from("one");
        let mut finals = vec![];
        let mut t = 1.5;
        while t <= 28.0 {
            words += &format!(" w{}", t as i64);
            finals.extend(p.apply(&[seg(&words, 0.0, t)], t).finals);
            t += 1.5;
        }
        assert!(!finals.is_empty());
        assert!(p.buffer_start < 28.0);
    }

    #[test]
    fn finish_gives_what_is_left() {
        let mut p = StreamPolicy::new();
        p.apply(&[seg("Let us pray", 0.0, 2.0)], 2.0);
        assert_eq!(p.finish().finals, vec!["Let us pray"]);
    }

    #[test]
    fn words_that_stop_changing_while_speech_goes_on_are_not_a_finished_sentence() {
        let mut p = StreamPolicy::new();
        p.speaking = true;
        let mut finals = vec![];
        let mut t = 1.5;
        while t <= 9.0 {
            finals.extend(p.apply(&[seg("When you understand who you are", 0.0, 2.0)], t).finals);
            t += 1.5;
        }
        assert!(finals.is_empty(), "no final while the preacher talks (got {finals:?})");
        p.speaking = false;
        assert_eq!(p.apply(&[seg("When you understand who you are", 0.0, 2.0)], 10.5).finals, vec!["When you understand who you are"]);
    }

    #[test]
    fn still_speaking_reads_the_last_second() {
        assert!(StreamPolicy::still_speaking(&vec![0.1f32; 40]));
        let mut paused = vec![0.1f32; 30];
        paused.extend(vec![0.001f32; 10]);
        assert!(!StreamPolicy::still_speaking(&paused));
        assert!(!StreamPolicy::still_speaking(&vec![0.0001f32; 40]), "silence throughout");
    }

    #[test]
    fn a_pass_that_stops_short_takes_nothing_back() {
        let mut p = StreamPolicy::new();
        p.apply(&[seg("When you understand who you are in Christ the devil", 0.0, 3.0)], 3.0);
        let short = p.apply(&[seg("When you understand who you are in Christ", 0.0, 3.0)], 4.5);
        assert_eq!(short.interim, None, "the shorter pass changes nothing on screen");
        let other = p.apply(&[seg("When you understand who you are in Christ the devils and", 0.0, 6.0)], 6.0);
        assert_eq!(other.interim.as_deref(), Some("When you understand who you are in Christ the devils and"), "a different word still replaces it");
    }

    #[test]
    fn a_pass_that_stops_while_speech_goes_on_is_spotted() {
        // 6 s of speech, the model's words end at 3 s.
        let speech = vec![0.1f32; 60];
        assert!(StreamPolicy::stopped_early(&[seg("Now his older son", 0.0, 3.0)], 6.0, &speech));
        // The same, but silence after 3 s: the preacher paused.
        let mut paused = vec![0.1f32; 30];
        paused.extend(vec![0.001f32; 30]);
        assert!(!StreamPolicy::stopped_early(&[seg("Now his older son", 0.0, 3.0)], 6.0, &paused));
        // Words up to the end of the audio: nothing was dropped.
        assert!(!StreamPolicy::stopped_early(&[seg("Now his older son was in the field", 0.0, 5.5)], 6.0, &speech));
        // Nothing heard at all is not this case (the quiet rules handle it).
        assert!(!StreamPolicy::stopped_early(&[], 6.0, &speech));
    }

    #[test]
    fn loudness_is_measured_in_tenths_of_a_second() {
        let l = loudness(&vec![0.5f32; 16_000]);
        assert_eq!(l.len(), 10);
        assert!((l[0] - 0.5).abs() < 1e-6);
    }

    #[test]
    fn silence_is_not_worth_a_pass() {
        let p = StreamPolicy::new();
        assert!(!p.worth_pass(3.0, 0.001));
        assert!(!p.worth_pass(0.3, 0.5));
        assert!(p.worth_pass(3.0, 0.2));
    }
}
