//! Kairo Lab (never released): Qwen3-ASR, to try live against Nemotron on preaching and on songs. It is an offline model
//! (sherpa-onnx has no streaming form of it), so it runs in short pieces: a piece ends at a pause or after `MAX_PIECE_MS`,
//! is read once more as a final, and while it grows it is read again every `INTERIM_EVERY_MS` for the screens. It speaks
//! the speech worker's protocol (offline.rs run_worker), so the server runs it as it runs any test model.
//!
//! Measured offline (30 Nov 2026, 5 s pieces): songs over a band came out as whole lines where Nemotron gave fragments;
//! on 13 sermon sets it found 103 of 126 verses against Nemotron's 118, and misheard the accented preacher's numbers.

use std::sync::atomic::Ordering;
use std::time::Duration;

use serde_json::json;
use sherpa_onnx::{OfflineQwen3ASRModelConfig, OfflineRecognizer, OfflineRecognizerConfig};

const SAMPLE_RATE: usize = 16_000;
/// A piece ends at a pause this long…
const PAUSE_MS: usize = 600;
/// …or once it is this long, at its quietest moment in the last `CUT_SEARCH_MS` (a word is less likely cut in two there).
const MAX_PIECE_MS: usize = 6_000;
const CUT_SEARCH_MS: usize = 1_500;
/// While a piece grows it is read again this often: the words the screens show as they come.
const INTERIM_EVERY_MS: usize = 1_500;
/// Quieter than this peak is a pause.
const PAUSE_PEAK: f32 = 0.02;
/// Audio that waited longer than this is behind: interim readings are skipped until it catches up.
const BEHIND: Duration = Duration::from_secs(2);
/// Silence kept before speech starts, so its first word is whole.
const LEAD_IN_MS: usize = 500;

pub fn run(dir: &std::path::Path) -> i32 {
    use std::io::Write;
    let path = |n: &str| Some(dir.join(n).to_string_lossy().into_owned());
    let mut config = OfflineRecognizerConfig::default();
    config.feat_config.feature_dim = 128;
    config.model_config.qwen3_asr = OfflineQwen3ASRModelConfig {
        conv_frontend: path("conv_frontend.onnx"),
        encoder: path("encoder.int8.onnx"),
        decoder: path("decoder.int8.onnx"),
        tokenizer: path("tokenizer"),
        ..Default::default()
    };
    config.model_config.num_threads = 4;
    let Some(rec) = OfflineRecognizer::create(&config) else {
        eprintln!("[Offline] Qwen3-ASR could not be loaded from {}", dir.display());
        return 2;
    };
    let out = std::io::stdout();
    let say = |line: String| {
        let mut o = out.lock();
        let _ = writeln!(o, "K1 {line}");
        let _ = o.flush();
    };
    say("ready".into());
    let input = crate::offline::read_input();
    let ms = |n: usize| n * 1000 / SAMPLE_RATE;
    let mut piece: Vec<f32> = Vec::new();
    let (mut voiced, mut quiet_ms, mut since_interim) = (false, 0usize, 0usize);
    loop {
        if input.gone.load(Ordering::SeqCst) {
            return 0;
        }
        match input.rx.recv_timeout(Duration::from_millis(15)) {
            Ok(Some((arrived, chunk))) => {
                let samples: Vec<f32> = chunk.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
                let peak = samples.iter().fold(0f32, |m, x| m.max(x.abs()));
                piece.extend_from_slice(&samples);
                if peak < PAUSE_PEAK {
                    quiet_ms += ms(samples.len());
                } else {
                    quiet_ms = 0;
                    voiced = true;
                }
                since_interim += ms(samples.len());
                if !voiced {
                    // Room tone before speech: only a short lead-in is kept.
                    let keep = LEAD_IN_MS * SAMPLE_RATE / 1000;
                    if piece.len() > keep {
                        piece.drain(..piece.len() - keep);
                    }
                    continue;
                }
                if quiet_ms >= PAUSE_MS || ms(piece.len()) >= MAX_PIECE_MS {
                    let cut = if quiet_ms >= PAUSE_MS { piece.len() } else { quietest(&piece) };
                    let rest = piece.split_off(cut);
                    let text = read(&rec, &piece);
                    if !text.is_empty() {
                        say(json!({ "k": "f", "t": text }).to_string());
                    }
                    piece = rest;
                    voiced = piece.iter().any(|x| x.abs() >= PAUSE_PEAK);
                    quiet_ms = 0;
                    since_interim = 0;
                } else if since_interim >= INTERIM_EVERY_MS && arrived.elapsed() < BEHIND {
                    since_interim = 0;
                    let text = read(&rec, &piece);
                    if !text.is_empty() {
                        say(json!({ "k": "i", "t": text }).to_string());
                    }
                }
            }
            Ok(None) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                if voiced {
                    let text = read(&rec, &piece);
                    if !text.is_empty() {
                        say(json!({ "k": "f", "t": text }).to_string());
                    }
                }
                return 0;
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
}

/// Where to cut a piece that ran long: the quietest 100 ms of its last `CUT_SEARCH_MS`.
fn quietest(piece: &[f32]) -> usize {
    let frame = SAMPLE_RATE / 10;
    let from = piece.len().saturating_sub(CUT_SEARCH_MS * SAMPLE_RATE / 1000);
    (from..piece.len().saturating_sub(frame))
        .step_by(frame / 2)
        .min_by(|a, b| energy(&piece[*a..*a + frame]).total_cmp(&energy(&piece[*b..*b + frame])))
        .map_or(piece.len(), |at| at + frame / 2)
}

fn energy(x: &[f32]) -> f32 {
    x.iter().map(|v| v * v).sum()
}

fn read(rec: &OfflineRecognizer, samples: &[f32]) -> String {
    let stream = rec.create_stream();
    stream.accept_waveform(SAMPLE_RATE as i32, samples);
    rec.decode(&stream);
    stream.get_result().map(|r| clean(&r.text)).unwrap_or_default()
}

/// What the model wrote, without what it is known to invent: words in another script (a stray Chinese phrase in an English
/// song) and a sentence said over and over (it loops on a long held note).
fn clean(text: &str) -> String {
    let latin: String = text.chars().filter(|c| (*c as u32) < 0x0250 || matches!(*c as u32, 0x2010..=0x206F)).collect();
    let mut out: Vec<&str> = Vec::new();
    for sentence in latin.split_inclusive(['.', '!', '?']) {
        let s = sentence.trim();
        if s.is_empty() || out.iter().rev().take(2).filter(|p| p.eq_ignore_ascii_case(s)).count() >= 2 {
            continue;
        }
        out.push(s);
    }
    out.join(" ").split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    #[test]
    fn other_scripts_and_loops_are_left_out() {
        assert_eq!(super::clean("I'm not gonna. 提问题 A beautiful night."), "I'm not gonna. A beautiful night.");
        assert_eq!(super::clean("He will never take your soul. He will never take your soul. He will never take your soul. Amen."), "He will never take your soul. He will never take your soul. Amen.");
    }

    #[test]
    fn a_long_piece_is_cut_where_it_is_quietest() {
        let mut piece = vec![0.5f32; 16_000 * 6];
        piece[16_000 * 5..16_000 * 5 + 1_600].fill(0.0);
        let cut = super::quietest(&piece);
        assert!((16_000 * 5..16_000 * 5 + 1_600).contains(&cut), "{cut}");
    }
}
