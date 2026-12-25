//! Kairo Lab (never released): Parakeet Ultra on the ONNX runtime, for Windows, Linux and Intel Macs. Ultra is a whole-clip
//! model, so it is heard a sentence at a time, as the Core ML engine hears it on Apple Silicon (coreml-speech ultra.swift, the
//! same rules): every `HOP` seconds of sound it hears everything since the last settled pause (plus `CONTEXT` seconds before
//! it while the sentence is young); a sentence goes out whole when a pause settles it, and the words still changing go out as
//! they come. It speaks the speech worker's protocol (offline.rs run_worker); with KAIRO_SPEECH_ACK=1 (offline-transcribe)
//! every frame is heard in step and answered.
//!
//! A Lab folder is this engine when it holds sherpa-onnx's NeMo transducer files and a `kind.txt` saying "parakeet-tdt".

use std::sync::atomic::Ordering;

use serde_json::json;
use sherpa_onnx::{OfflineRecognizer, OfflineRecognizerConfig, OfflineTransducerModelConfig};

const SAMPLE_RATE: f64 = 16_000.0;
const HOP: f64 = 0.6;
const CONTEXT: f64 = 3.0;
/// A sentence running past this is settled at its widest pause.
const MAX_SENTENCE: f64 = 15.0;
/// A pause this long ends a sentence once it is `MIN_SENTENCE` long, or any pause past `LONG_PAUSE`.
const GAP: f64 = 0.35;
const MIN_SENTENCE: f64 = 6.0;
const LONG_PAUSE: f64 = 1.5;
/// A number ending this close to the newest sound isn't shown yet: it may still grow ("thirty" before "-two").
const NUMBER_SETTLE: f64 = 0.6;

pub fn is_ultra(dir: &std::path::Path) -> bool {
    std::fs::read_to_string(dir.join("kind.txt")).is_ok_and(|k| k.trim() == "parakeet-tdt")
}

#[derive(Clone, Debug, PartialEq)]
pub struct Word {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

impl Word {
    fn mid(&self) -> f64 {
        (self.start + self.end) / 2.0
    }
    fn is_number(&self) -> bool {
        crate::offline::is_number_word(&self.text.chars().filter(|c| c.is_alphanumeric()).collect::<String>())
    }
}

/// Word pieces with their start times (seconds, from the window's start) as whole words. A word starts at a piece beginning
/// with the word mark; the mark can come alone (before a number: "▁", "2", "0"), and then the next piece starts the word.
pub fn words(tokens: &[String], starts: &[f32], from: f64, until: f64) -> Vec<Word> {
    let mut out: Vec<Word> = Vec::new();
    let mut new_word = true;
    for (i, piece) in tokens.iter().enumerate() {
        let at = from + *starts.get(i).unwrap_or(&0.0) as f64;
        let next = starts.get(i + 1).map_or(until, |s| from + *s as f64);
        let starts_word = new_word || piece.starts_with('\u{2581}') || piece.starts_with(' ') || out.is_empty();
        let text = piece.replace('\u{2581}', "").trim().to_string();
        new_word = text.is_empty() && starts_word;
        if text.is_empty() {
            continue;
        }
        let end = next.min(at + 0.6);
        if starts_word {
            out.push(Word { start: at, end, text });
        } else if let Some(w) = out.last_mut() {
            w.text.push_str(&text);
            w.end = end;
        }
    }
    out
}

/// Ultra writes punctuation; Nemotron never did, and the verse finder was tuned on its text (stripped, five sermons went from
/// 43 wrong sends to 32, 20 Dec 2026).
pub fn plain(text: &str) -> String {
    text.split_whitespace()
        .map(|w| w.trim_end_matches(['.', ',', '!', '?', ';', ':']))
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// What a pass says: the words still changing, and sentences settled.
#[derive(Debug, PartialEq)]
pub enum Said {
    Interim(String),
    Final(String),
}

/// The sentence-at-a-time rules, apart from the model: `hear(from, to)` is one pass over that stretch of sound.
pub struct Listener {
    pub audio: Vec<f32>,
    base: f64,
    pub end: f64,
    next_pass: f64,
    cut: f64,
    heard: Vec<Word>,
    live: String,
}

impl Default for Listener {
    fn default() -> Self {
        Listener { audio: Vec::new(), base: 0.0, end: 0.0, next_pass: HOP, cut: 0.0, heard: Vec::new(), live: String::new() }
    }
}

impl Listener {
    pub fn add(&mut self, samples: &[f32]) {
        self.audio.extend_from_slice(samples);
        self.end += samples.len() as f64 / SAMPLE_RATE;
    }

    fn span(&self, a: f64, b: f64) -> &[f32] {
        let i = (((a - self.base) * SAMPLE_RATE) as usize).min(self.audio.len());
        let j = (((b - self.base) * SAMPLE_RATE) as usize).clamp(i, self.audio.len());
        &self.audio[i..j]
    }

    /// The newest 1.2 s quiet next to the loudest tenth of the 10 s before: nothing new to hear.
    fn quiet(&self, now: f64) -> bool {
        if now <= 3.0 {
            return false;
        }
        let x = self.span((now - 10.0).max(0.0), now);
        let mut db: Vec<f32> = x.chunks_exact(320).map(|f| 10.0 * (f.iter().map(|s| s * s).sum::<f32>() / 320.0 + 1e-9).log10()).collect();
        if db.len() <= 60 {
            return false;
        }
        let recent: Vec<f32> = db[db.len() - 60..].to_vec();
        db.sort_by(|a, b| a.total_cmp(b));
        let floor = (db[db.len() * 9 / 10] - 12.0).max(-55.0);
        (recent.iter().filter(|d| **d > floor).count() as f64 / 60.0) < 0.04
    }

    /// A pass when one is due, on the newest sound.
    pub fn due(&mut self, hear: &mut impl FnMut(&[f32], f64, f64) -> Vec<Word>) -> Vec<Said> {
        if self.end < self.next_pass {
            return vec![];
        }
        let said = self.step(self.end, false, hear);
        self.next_pass = self.end + HOP;
        let keep_from = (self.cut - CONTEXT - 1.0).max(0.0);
        if keep_from - self.base > 30.0 {
            let drop = (((keep_from - self.base) * SAMPLE_RATE) as usize).min(self.audio.len());
            self.audio.drain(..drop);
            self.base += drop as f64 / SAMPLE_RATE;
        }
        said
    }

    pub fn finish(&mut self, hear: &mut impl FnMut(&[f32], f64, f64) -> Vec<Word>) -> Vec<Said> {
        if self.end > self.cut { self.step(self.end, true, hear) } else { vec![] }
    }

    fn step(&mut self, now: f64, last: bool, hear: &mut impl FnMut(&[f32], f64, f64) -> Vec<Word>) -> Vec<Said> {
        let from = (self.cut - if now - self.cut < 5.0 { CONTEXT } else { 0.0 }).max(0.0);
        if last || !self.quiet(now) {
            let span = self.span(from, now).to_vec();
            self.heard = if span.len() >= SAMPLE_RATE as usize / 4 { hear(&span, from, now) } else { vec![] };
        }
        let cut = self.cut;
        let mut w: Vec<Word> = self.heard.iter().filter(|x| x.mid() >= cut).cloned().collect();
        let mut out = Vec::new();
        let text = |ws: &[Word]| plain(&ws.iter().map(|x| x.text.as_str()).collect::<Vec<_>>().join(" "));
        if last {
            let t = text(&w);
            if !t.is_empty() {
                out.push(Said::Final(t));
            }
            self.live.clear();
            return out;
        }
        // Settle at the latest pause that has passed, else at the widest one once the sentence runs too long.
        let mut gaps: Vec<(f64, usize)> = (0..w.len().saturating_sub(1)).filter(|&j| now - w[j + 1].start >= 0.8).map(|j| (w[j + 1].start - w[j].end, j)).collect();
        if let Some(l) = w.last() {
            if now - l.end >= GAP.max(0.5) + 0.3 {
                gaps.push((now - l.end, w.len() - 1));
            }
        }
        let ok: Vec<(f64, usize)> = gaps
            .iter()
            .copied()
            .filter(|&(g, j)| (g >= GAP || (w[j].text.ends_with(['.', '?', '!']) && w[j].end - cut > 3.0)) && (w[j].end - cut >= MIN_SENTENCE || g > LONG_PAUSE))
            .collect();
        let pick = ok.last().copied().or_else(|| if !gaps.is_empty() && now - cut > MAX_SENTENCE { gaps.iter().copied().max_by(|a, b| a.0.total_cmp(&b.0)) } else { None });
        if let Some((_, j)) = pick {
            let t = text(&w[..=j]);
            if !t.is_empty() {
                out.push(Said::Final(t));
            }
            self.live.clear();
            let next = w.get(j + 1).map_or(now - 0.2, |x| x.start);
            self.cut = (w[j].end + next) / 2.0;
            w.drain(..=j);
        } else if w.is_empty() && now - cut > 3.0 {
            self.cut = now - 1.0;
        }
        while w.last().is_some_and(|l| l.is_number() && now - l.end < NUMBER_SETTLE) {
            w.pop();
        }
        let t = text(&w);
        if !t.is_empty() && t != self.live {
            out.push(Said::Interim(t.clone()));
        }
        self.live = t;
        out
    }
}

pub fn run(dir: &std::path::Path) -> i32 {
    use std::io::Write;
    let path = |n: &str| Some(dir.join(n).to_string_lossy().into_owned());
    let mut config = OfflineRecognizerConfig::default();
    config.model_config.transducer = OfflineTransducerModelConfig { encoder: path("encoder.int8.onnx"), decoder: path("decoder.int8.onnx"), joiner: path("joiner.int8.onnx") };
    config.model_config.tokens = path("tokens.txt");
    config.model_config.model_type = Some("nemo_transducer".into());
    config.model_config.num_threads = std::env::var("KAIRO_ASR_THREADS").ok().and_then(|v| v.parse().ok()).unwrap_or(4);
    config.feat_config.feature_dim = 128;
    let started = std::time::Instant::now();
    let Some(rec) = OfflineRecognizer::create(&config) else {
        eprintln!("[Offline] Parakeet Ultra could not be loaded from {}", dir.display());
        return 2;
    };
    eprintln!("[Ultra] loaded in {:.1} s", started.elapsed().as_secs_f64());
    let ack = std::env::var("KAIRO_SPEECH_ACK").as_deref() == Ok("1");
    let out = std::io::stdout();
    let say = |line: String| {
        let mut o = out.lock();
        let _ = writeln!(o, "K1 {line}");
        let _ = o.flush();
    };
    let emit = |s: Said| match s {
        Said::Interim(t) => say(json!({ "k": "i", "t": t }).to_string()),
        Said::Final(t) => say(json!({ "k": "f", "t": t }).to_string()),
    };
    let mut hear = |samples: &[f32], from: f64, to: f64| -> Vec<Word> {
        let stream = rec.create_stream();
        stream.accept_waveform(SAMPLE_RATE as i32, samples);
        rec.decode(&stream);
        stream.get_result().map(|r| words(&r.tokens, r.timestamps.as_deref().unwrap_or(&[]), from, to)).unwrap_or_default()
    };
    say("ready".into());
    let input = crate::offline::read_input();
    let mut listener = Listener::default();
    loop {
        if input.gone.load(Ordering::SeqCst) {
            return 0;
        }
        let Ok(first) = input.rx.recv() else { return 0 };
        let mut items = vec![first];
        if !ack {
            items.extend(input.rx.try_iter());
        }
        for item in items {
            let Some((_, chunk)) = item else {
                for s in listener.finish(&mut hear) {
                    emit(s);
                }
                if ack {
                    say(json!({ "k": "a" }).to_string());
                }
                return 0;
            };
            let samples: Vec<f32> = chunk.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
            listener.add(&samples);
            if ack {
                for s in listener.due(&mut hear) {
                    emit(s);
                }
                say(json!({ "k": "a" }).to_string());
            }
        }
        if !ack {
            for s in listener.due(&mut hear) {
                emit(s);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(s: &[&str]) -> Vec<String> {
        s.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn a_lone_word_mark_starts_the_next_piece() {
        let w = words(&t(&["▁chap", "ter", "▁", "2", "0", "▁verse", "▁", "1"]), &[0.0, 0.1, 0.4, 0.45, 0.5, 0.7, 1.0, 1.05], 10.0, 12.0);
        let texts: Vec<&str> = w.iter().map(|x| x.text.as_str()).collect();
        assert_eq!(texts, ["chapter", "20", "verse", "1"]);
        assert!((w[1].start - 10.45).abs() < 1e-6);
    }

    #[test]
    fn punctuation_is_left_out_but_not_inside_numbers() {
        assert_eq!(plain("Exodus chapter 30, from verse 35 to 30. John 3:16, said: Amen! 2.5"), "Exodus chapter 30 from verse 35 to 30 John 3:16 said Amen 2.5");
    }

    #[test]
    fn a_sentence_goes_out_whole_after_its_pause() {
        let mut l = Listener::default();
        let sentence = ["In", "Romans", "chapter", "ten", "and", "verse", "seventeen", "it", "says", "faith", "comes", "by", "hearing."];
        // Words 0.4 s apart from 0.5 s to 5.3 s; then silence.
        let mut hear = |_: &[f32], from: f64, to: f64| -> Vec<Word> {
            sentence.iter().enumerate().map(|(i, s)| Word { start: 0.5 + i as f64 * 0.4, end: 0.8 + i as f64 * 0.4, text: s.to_string() }).filter(|w| w.end <= to && w.start >= from).collect()
        };
        let mut said = Vec::new();
        for _ in 0..90 {
            l.add(&vec![0.1; 1600]);
            said.extend(l.due(&mut hear));
        }
        let finals: Vec<&Said> = said.iter().filter(|s| matches!(s, Said::Final(_))).collect();
        assert_eq!(finals, [&Said::Final("In Romans chapter ten and verse seventeen it says faith comes by hearing".into())]);
        assert!(said.iter().any(|s| matches!(s, Said::Interim(t) if t.starts_with("In Romans"))));
    }

    #[test]
    fn a_number_still_growing_is_not_shown() {
        let mut l = Listener::default();
        let mut hear = |_: &[f32], _: f64, to: f64| -> Vec<Word> {
            vec![Word { start: 0.2, end: 0.5, text: "verse".into() }, Word { start: to - 0.3, end: to - 0.1, text: "thirty".into() }]
        };
        l.add(&vec![0.1; 16_000]);
        let said = l.due(&mut hear);
        assert_eq!(said, [Said::Interim("verse".into())]);
    }
}
