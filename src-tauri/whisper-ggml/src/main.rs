// The offline speech engine for Windows and Intel Macs: Whisper large-v3-turbo on whisper.cpp, on the graphics card (Vulkan on
// Windows, Metal on a Mac). The same model as the Neural Engine engine (whisper-speech), and the same protocol as every speech
// worker (kairo-server/src/offline.rs, run_worker):
//   kairo-whisper-ggml <model file> <language|->
//   stdin: u32 length (little-endian) + 16 kHz 16-bit mono PCM; a zero length finishes;
//          u32::MAX + one byte: singing heard (1) or not (0) (not used: Whisper hears sung words as it hears speech).
//   stdout: "K1 ready", then "K1 " + JSON per line: {"k":"i"|"f","t":…} what was heard (interim, final).
// KAIRO_SPEECH_ACK=1 (offline-transcribe only): {"k":"a"} after each frame, so a recording is transcribed on its own clock.
//
// The live text comes from StreamPolicy (src/stream_policy.rs, the same rules as the Mac's). This program does the decoding
// itself, token by token, because whisper.cpp's own loop has no forced prefix: the words two passes agreed on are fed to the
// decoder as given, so a later pass can't rewrite them. They are fed as the tokens the model chose for them, not re-spelled.

use std::ffi::{c_char, c_void, CStr, CString};
use std::io::{Read, Write};
use std::sync::mpsc;
use std::time::Instant;
use stream_policy::{Output, Segment, StreamPolicy, HOP};
use whisper_rs_sys as w;

const SAMPLE_RATE: f64 = 16_000.0;
const SINGING_FRAME: u32 = u32::MAX;
/// Retries of a pass that looks unsure, at a higher temperature: the same count the Neural Engine engine measured best (5).
const FALLBACK_STEP: f32 = 0.2;
/// A pass slower than this keeps up with nobody (a pass is due every 1.5 s of speech; the processor alone takes 7 to 16 s).
const SLOWEST_PASS_S: f64 = 4.0;
/// A pass whose words compress this well is repeating itself.
const COMPRESSION_LIMIT: f64 = 2.4;
/// A pass less sure than this (mean log probability of its new tokens) is tried again warmer.
const LOGPROB_LIMIT: f64 = -1.0;
/// …unless the model thinks this likely that there is no speech at all.
const NO_SPEECH_LIMIT: f32 = 0.6;

fn say(line: &str) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "K1 {line}");
    let _ = out.flush();
}

fn json_str(s: &str) -> String {
    let mut o = String::with_capacity(s.len() + 2);
    o.push('"');
    for c in s.chars() {
        match c {
            '"' => o.push_str("\\\""),
            '\\' => o.push_str("\\\\"),
            '\n' => o.push_str("\\n"),
            '\r' => o.push_str("\\r"),
            '\t' => o.push_str("\\t"),
            c if (c as u32) < 0x20 => o.push_str(&format!("\\u{:04x}", c as u32)),
            c => o.push(c),
        }
    }
    o.push('"');
    o
}

fn emit(o: &Output) {
    for f in &o.finals {
        say(&format!("{{\"k\":\"f\",\"t\":{}}}", json_str(f)));
    }
    if let Some(i) = &o.interim {
        say(&format!("{{\"k\":\"i\",\"t\":{}}}", json_str(i)));
    }
}

fn note(text: &str) {
    eprintln!("{text}");
}

/// whisper.cpp's own messages: only its warnings and errors reach Kairo's log.
unsafe extern "C" fn quiet_log(level: w::ggml_log_level, text: *const c_char, _: *mut c_void) {
    if text.is_null() {
        return;
    }
    let line = CStr::from_ptr(text).to_string_lossy();
    // Warnings and errors, and the line that says which device it runs on.
    if level >= w::ggml_log_level_GGML_LOG_LEVEL_WARN || (line.contains("backend") && line.contains("using")) {
        eprint!("[Whisper] {line}");
    }
}

/// A word as heard, with the tokens the model spelled it with.
struct Word {
    text: String,
    tokens: Vec<i32>,
}

struct Heard {
    segments: Vec<Segment>,
    /// Every word of `segments`, in order, with its tokens.
    words: Vec<Word>,
}

struct Engine {
    ctx: *mut w::whisper_context,
    state: *mut w::whisper_state,
    threads: i32,
    lang: Option<i32>,
    n_vocab: usize,
    n_text_ctx: usize,
    eot: i32,
    sot: i32,
    beg: i32,
    nosp: i32,
    rng: u64,
}

impl Engine {
    fn load(model: &str, language: Option<&str>) -> Result<Engine, String> {
        let path = CString::new(model).map_err(|_| "bad model path")?;
        unsafe {
            let mut params = w::whisper_context_default_params();
            params.use_gpu = std::env::var("KAIRO_WHISPER_COMPUTE").map(|v| v != "cpu").unwrap_or(true);
            let ctx = w::whisper_init_from_file_with_params_no_state(path.as_ptr(), params);
            if ctx.is_null() {
                return Err(format!("could not load the model at {model}"));
            }
            let state = w::whisper_init_state(ctx);
            if state.is_null() {
                w::whisper_free(ctx);
                return Err("could not make room for the model's working memory".into());
            }
            let lang = match language {
                Some(l) => {
                    let c = CString::new(l).unwrap();
                    let id = w::whisper_lang_id(c.as_ptr());
                    if id < 0 {
                        None
                    } else {
                        Some(id)
                    }
                }
                None => None,
            };
            let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
            Ok(Engine {
                ctx,
                state,
                threads: cores.clamp(1, 4) as i32,
                lang,
                n_vocab: w::whisper_n_vocab(ctx) as usize,
                n_text_ctx: w::whisper_n_text_ctx(ctx) as usize,
                eot: w::whisper_token_eot(ctx),
                sot: w::whisper_token_sot(ctx),
                beg: w::whisper_token_beg(ctx),
                nosp: w::whisper_token_nosp(ctx),
                rng: 0x9E37_79B9_7F4A_7C15,
            })
        }
    }

    fn piece(&self, t: i32) -> &[u8] {
        unsafe {
            let p = w::whisper_token_to_str(self.ctx, t);
            if p.is_null() {
                &[]
            } else {
                CStr::from_ptr(p).to_bytes()
            }
        }
    }

    /// Text spelled with the model's tokens (for a prefix whose own tokens aren't known).
    fn tokenize(&self, text: &str) -> Vec<i32> {
        let Ok(c) = CString::new(text) else { return vec![] };
        let mut buf = vec![0i32; 512];
        let n = unsafe { w::whisper_tokenize(self.ctx, c.as_ptr(), buf.as_mut_ptr(), buf.len() as i32) };
        buf.truncate(n.max(0) as usize);
        buf.retain(|&t| t < self.eot);
        buf
    }

    /// Reads the window's audio once (mel + encoder); `decode` can then run on it several times.
    fn hear(&mut self, pcm: &[f32]) -> Result<(), String> {
        unsafe {
            if w::whisper_pcm_to_mel_with_state(self.ctx, self.state, pcm.as_ptr(), pcm.len() as i32, self.threads) != 0 {
                return Err("mel failed".into());
            }
            if w::whisper_encode_with_state(self.ctx, self.state, 0, self.threads) != 0 {
                return Err("encoder failed".into());
            }
            if self.lang.is_none() {
                let id = w::whisper_lang_auto_detect_with_state(self.ctx, self.state, 0, self.threads, std::ptr::null_mut());
                if id >= 0 {
                    self.lang = Some(id);
                }
            }
        }
        Ok(())
    }

    fn run(&self, tokens: &[i32], n_past: usize) -> Result<&[f32], String> {
        unsafe {
            if w::whisper_decode_with_state(self.ctx, self.state, tokens.as_ptr(), tokens.len() as i32, n_past as i32, self.threads) != 0 {
                return Err("decoder failed".into());
            }
            let all = w::whisper_get_logits_from_state(self.state);
            Ok(std::slice::from_raw_parts(all, tokens.len() * self.n_vocab))
        }
    }

    fn random(&mut self) -> f64 {
        self.rng ^= self.rng << 13;
        self.rng ^= self.rng >> 7;
        self.rng ^= self.rng << 17;
        (self.rng >> 11) as f64 / (1u64 << 53) as f64
    }

    /// One decode of the heard window after a forced prefix. The returned history starts at the first timestamp.
    fn decode(&mut self, prefix: &[i32], seconds: f64, temperature: f32) -> Result<(Vec<i32>, f64, f32), String> {
        let lang = unsafe { w::whisper_token_lang(self.ctx, self.lang.unwrap_or(0)) };
        let transcribe = unsafe { w::whisper_token_transcribe(self.ctx) };
        let mut input = vec![self.sot, lang, transcribe, self.beg];
        input.extend_from_slice(prefix);
        let mut history: Vec<i32> = input[3..].to_vec();
        let budget = (self.n_text_ctx / 2).saturating_sub(input.len()).max(8);
        let rows = self.run(&input, 0)?;
        let v = self.n_vocab;
        let no_speech = softmax_at(&rows[..v], self.nosp);
        let mut logits = rows[(input.len() - 1) * v..input.len() * v].to_vec();
        let last_ts = self.beg + (seconds / 0.02).ceil() as i32;
        let (mut sum_logprob, mut sampled) = (0.0f64, 0usize);
        let mut n_past = input.len();
        for _ in 0..budget {
            self.rules(&mut logits, &history, last_ts, prefix.is_empty() && sampled == 0);
            let logprobs = log_softmax(&logits);
            let next = if temperature <= 0.0 {
                argmax(&logits)
            } else {
                let r = self.random();
                sample(&logits, temperature, r)
            };
            sum_logprob += logprobs[next as usize] as f64;
            sampled += 1;
            if next == self.eot {
                break;
            }
            history.push(next);
            let rows = self.run(&[next], n_past)?;
            n_past += 1;
            logits = rows.to_vec();
        }
        Ok((history, sum_logprob / sampled.max(1) as f64, no_speech))
    }

    /// What the next token may be (the same rules as Whisper's reference decoder): no special tokens but the end; timestamps
    /// in pairs, never going back, never past the audio; a timestamp when the model is surer of one than of any word.
    fn rules(&self, logits: &mut [f32], history: &[i32], last_ts: i32, first: bool) {
        let ninf = f32::NEG_INFINITY;
        for x in &mut logits[(self.eot + 1) as usize..self.beg as usize] {
            *x = ninf;
        }
        if first {
            logits[self.eot as usize] = ninf;
        }
        let is_ts = |t: i32| t >= self.beg;
        let n = history.len();
        let last_was = n >= 1 && is_ts(history[n - 1]);
        let penult_was = n < 2 || is_ts(history[n - 2]);
        if last_was {
            if penult_was {
                for x in &mut logits[self.beg as usize..] {
                    *x = ninf;
                }
            } else {
                for x in &mut logits[..self.eot as usize] {
                    *x = ninf;
                }
            }
        }
        if let Some(&prev) = history.iter().rev().find(|&&t| is_ts(t)) {
            let floor = if last_was && !penult_was { prev } else { prev + 1 };
            let len = logits.len();
            for x in &mut logits[self.beg as usize..(floor as usize).min(len)] {
                *x = ninf;
            }
        }
        let cap = ((last_ts + 1) as usize).min(logits.len());
        for x in &mut logits[cap..] {
            *x = ninf;
        }
        let lp = log_softmax(logits);
        let ts_sum = log_sum_exp(&lp[self.beg as usize..]);
        let text_max = lp[..self.beg as usize].iter().cloned().fold(ninf, f32::max);
        if ts_sum > text_max {
            for x in &mut logits[..self.beg as usize] {
                *x = ninf;
            }
        }
    }

    /// The history as segments of words, each word with its tokens.
    fn segments(&self, history: &[i32], seconds: f64) -> Heard {
        let mut heard = Heard { segments: vec![], words: vec![] };
        let mut start = 0.0;
        let mut seg_words: Vec<Word> = vec![];
        let mut bytes: Vec<u8> = vec![];
        let mut toks: Vec<i32> = vec![];
        let flush_word = |bytes: &mut Vec<u8>, toks: &mut Vec<i32>, seg_words: &mut Vec<Word>| {
            let text = String::from_utf8_lossy(bytes).trim().to_string();
            if !text.is_empty() {
                seg_words.push(Word { text, tokens: std::mem::take(toks) });
            } else if let Some(last) = seg_words.last_mut() {
                last.tokens.append(toks);
            }
            toks.clear();
            bytes.clear();
        };
        let close = |seg_words: &mut Vec<Word>, start: f64, end: f64, heard: &mut Heard| {
            if !seg_words.is_empty() {
                heard.segments.push(Segment { words: seg_words.iter().map(|w| w.text.clone()).collect(), start, end: end.max(start) });
                heard.words.append(seg_words);
            }
        };
        let mut open = false;
        for &t in history {
            if t >= self.beg {
                let time = (t - self.beg) as f64 * 0.02;
                flush_word(&mut bytes, &mut toks, &mut seg_words);
                if open && !seg_words.is_empty() {
                    close(&mut seg_words, start, time, &mut heard);
                    open = false;
                } else {
                    start = time;
                    open = true;
                }
                continue;
            }
            let p = self.piece(t);
            if p.first() == Some(&b' ') && !bytes.is_empty() {
                flush_word(&mut bytes, &mut toks, &mut seg_words);
            }
            bytes.extend_from_slice(p);
            toks.push(t);
            open = true;
        }
        flush_word(&mut bytes, &mut toks, &mut seg_words);
        close(&mut seg_words, start, seconds, &mut heard);
        heard
    }

    /// One pass: the window heard, decoded after the prefix, warmer again while it looks unsure.
    fn pass(&mut self, pcm: &[f32], prefix: &[i32], fallbacks: usize) -> Result<Heard, String> {
        let seconds = pcm.len() as f64 / SAMPLE_RATE;
        self.hear(pcm)?;
        let mut best: Option<(Vec<i32>, f64)> = None;
        for i in 0..=fallbacks {
            let temperature = i as f32 * FALLBACK_STEP;
            let (history, avg, no_speech) = self.decode(prefix, seconds, temperature)?;
            if no_speech > NO_SPEECH_LIMIT && avg < LOGPROB_LIMIT {
                return Ok(Heard { segments: vec![], words: vec![] });
            }
            let text: Vec<u8> = history.iter().filter(|&&t| t < self.eot).flat_map(|&t| self.piece(t).to_vec()).collect();
            let ok = compression_ratio(&text) <= COMPRESSION_LIMIT && avg >= LOGPROB_LIMIT;
            if best.as_ref().is_none_or(|(_, b)| avg > *b) {
                best = Some((history.clone(), avg));
            }
            if ok {
                return Ok(self.segments(&history, seconds));
            }
        }
        Ok(self.segments(&best.map(|b| b.0).unwrap_or_default(), seconds))
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        // Freed before the program ends: the graphics card's memory is checked on the way out.
        unsafe {
            w::whisper_free_state(self.state);
            w::whisper_free(self.ctx);
        }
    }
}

fn argmax(x: &[f32]) -> i32 {
    let mut best = 0;
    for (i, &v) in x.iter().enumerate() {
        if v > x[best] {
            best = i;
        }
    }
    best as i32
}

fn sample(logits: &[f32], temperature: f32, r: f64) -> i32 {
    let m = logits.iter().cloned().fold(f32::NEG_INFINITY, f32::max);
    let weights: Vec<f64> = logits.iter().map(|&l| if l.is_finite() { (((l - m) / temperature) as f64).exp() } else { 0.0 }).collect();
    let total: f64 = weights.iter().sum();
    let mut target = r * total;
    for (i, wgt) in weights.iter().enumerate() {
        target -= wgt;
        if target <= 0.0 {
            return i as i32;
        }
    }
    argmax(logits)
}

fn log_sum_exp(x: &[f32]) -> f32 {
    let m = x.iter().cloned().fold(f32::NEG_INFINITY, f32::max);
    if !m.is_finite() {
        return m;
    }
    m + x.iter().map(|&v| (v - m).exp()).sum::<f32>().ln()
}

fn log_softmax(x: &[f32]) -> Vec<f32> {
    let z = log_sum_exp(x);
    x.iter().map(|&v| v - z).collect()
}

fn softmax_at(x: &[f32], i: i32) -> f32 {
    (x[i as usize] - log_sum_exp(x)).exp()
}

/// How well the text compresses: a pass stuck repeating a phrase compresses far better than speech does.
fn compression_ratio(text: &[u8]) -> f64 {
    if text.len() < 24 {
        return 1.0;
    }
    // A pass that repeats itself shows it in its repeated 4-byte runs; this is Whisper's zlib ratio's job without zlib.
    let mut seen = std::collections::HashSet::new();
    let grams = text.len() - 3;
    let fresh = (0..grams).filter(|&i| seen.insert(&text[i..i + 4])).count();
    grams as f64 / fresh.max(1) as f64
}

fn read_exactly(input: &mut impl Read, n: usize) -> Option<Vec<u8>> {
    let mut buf = vec![0u8; n];
    input.read_exact(&mut buf).ok()?;
    Some(buf)
}

enum Inbox {
    Audio(Vec<f32>),
    /// The server's "finish": the last words still matter.
    Finish,
    /// Stdin closed: no one is listening any more.
    Gone,
}

#[cfg(target_os = "macos")]
fn memory_mb() -> u64 {
    extern "C" {
        fn getrusage(who: i32, usage: *mut [i64; 18]) -> i32;
    }
    let mut u = [0i64; 18];
    if unsafe { getrusage(0, &mut u) } == 0 {
        (u[4] as u64) >> 20
    } else {
        0
    }
}

#[cfg(not(target_os = "macos"))]
fn memory_mb() -> u64 {
    0
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        note("usage: kairo-whisper-ggml <model file> <language|->");
        std::process::exit(2);
    }
    unsafe { w::whisper_log_set(Some(quiet_log), std::ptr::null_mut()) };
    // Stdin is read from the start, so a Kairo that goes away while the model loads (closing the pipe) ends this program too.
    let (tx, rx) = mpsc::channel::<Inbox>();
    std::thread::spawn(move || {
        let mut input = std::io::stdin().lock();
        loop {
            let Some(len) = read_exactly(&mut input, 4) else {
                let _ = tx.send(Inbox::Gone);
                return;
            };
            let n = u32::from_le_bytes([len[0], len[1], len[2], len[3]]);
            if n == SINGING_FRAME {
                if read_exactly(&mut input, 1).is_none() {
                    let _ = tx.send(Inbox::Gone);
                    return;
                }
                continue;
            }
            if n == 0 {
                let _ = tx.send(Inbox::Finish);
                return;
            }
            let Some(pcm) = read_exactly(&mut input, n as usize) else {
                let _ = tx.send(Inbox::Gone);
                return;
            };
            let samples = pcm.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect();
            if tx.send(Inbox::Audio(samples)).is_err() {
                return;
            }
        }
    });

    let language = match args[2].as_str() {
        "-" | "auto" | "" => None,
        l => Some(&l[..l.len().min(2)]),
    };
    let loading = Instant::now();
    // The model file, or the folder it was installed in.
    let mut model = std::path::PathBuf::from(&args[1]);
    if model.is_dir() {
        if let Some(f) = std::fs::read_dir(&model).ok().and_then(|d| {
            d.flatten().map(|e| e.path()).find(|p| p.extension().is_some_and(|x| x == "bin") && p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("ggml-")))
        }) {
            model = f;
        }
    }
    let mut engine = match Engine::load(&model.to_string_lossy(), language) {
        Ok(e) => e,
        Err(e) => {
            note(&format!("[Whisper] {e}"));
            std::process::exit(2);
        }
    };
    // The first pass sets up the graphics card's programs; done now on a second of silence, so the first words aren't slow. The
    // second says how fast a pass is here: one that takes several hops means the card isn't being used and speech would fall
    // further behind every minute, so this engine gives way and Kairo keeps the one it has.
    let _ = engine.pass(&vec![0.0; 16_000], &[], 0);
    let timed = Instant::now();
    let _ = engine.pass(&vec![0.0; 16_000], &[], 0);
    let pass_s = timed.elapsed().as_secs_f64();
    note(&format!("[Whisper] model loaded in {:.1} s; a pass takes {pass_s:.2} s here", loading.elapsed().as_secs_f64()));
    if pass_s > SLOWEST_PASS_S && std::env::var_os("KAIRO_WHISPER_ANY_SPEED").is_none() {
        note(&format!("[Whisper] too slow on this computer ({pass_s:.1} s a pass, the limit is {SLOWEST_PASS_S} s): not listening with it"));
        drop(engine);
        std::process::exit(3);
    }
    let fallbacks: usize = std::env::var("KAIRO_WHISPER_FALLBACKS").ok().and_then(|v| v.parse().ok()).unwrap_or(5);
    let ack = std::env::var("KAIRO_SPEECH_ACK").as_deref() == Ok("1");
    say("ready");

    let mut policy = StreamPolicy::new();
    // The audio from the buffer's start on, and the sample count before it.
    let mut samples: Vec<f32> = vec![];
    let mut origin = 0usize;
    let mut last_pass = 0.0;
    let mut passes: Vec<f64> = vec![];
    let mut last_report = 0.0;
    let mut shrink_retries = 0;
    let mut early_retries = 0;
    // The words of the last pass with their tokens, and how many of them the buffer has moved past.
    let mut last_words: Vec<Word> = vec![];
    let mut words_cut = 0usize;

    loop {
        let mut items = vec![match rx.recv() {
            Ok(i) => i,
            Err(_) => return,
        }];
        items.extend(rx.try_iter());
        let mut end = None;
        for item in items {
            match item {
                Inbox::Audio(a) => samples.extend(a),
                Inbox::Finish => end = Some(true),
                Inbox::Gone => end = Some(false),
            }
            if end.is_some() {
                break;
            }
        }
        let audio_end = (origin + samples.len()) as f64 / SAMPLE_RATE;
        if let Some(finish) = end {
            if finish {
                emit(&policy.finish());
            }
            return;
        }
        if audio_end - last_pass >= HOP {
            last_pass = audio_end;
            let from = ((policy.buffer_start * SAMPLE_RATE) as usize).saturating_sub(origin).min(samples.len());
            let window = &samples[from..];
            let peak = window.iter().fold(0f32, |m, &s| m.max(s.abs()));
            let mut heard = Heard { segments: vec![], words: vec![] };
            let ran = policy.worth_pass(audio_end, peak);
            if ran {
                let prefix = prefix_tokens(&engine, &policy, &last_words, words_cut, 0);
                let started = Instant::now();
                match engine.pass(window, &prefix, fallbacks) {
                    Ok(h) => {
                        heard = h;
                        // Shorter than the last pass although more audio came: the model stopped right after the forced prefix and
                        // the words it had just heard are gone. Once more from a prefix four words shorter, keeping the longer.
                        let count = heard.words.len();
                        let early = StreamPolicy::stopped_early(&heard.segments, window.len() as f64 / SAMPLE_RATE, &stream_policy::loudness(window));
                        if policy.shrank(count) || (early && !policy.confirmed.is_empty()) {
                            let shorter = prefix_tokens(&engine, &policy, &last_words, words_cut, 4);
                            if let Ok(again) = engine.pass(window, &shorter, fallbacks) {
                                if again.words.len() > count {
                                    heard = again;
                                    shrink_retries += 1;
                                }
                                if early {
                                    early_retries += 1;
                                }
                            }
                        }
                    }
                    Err(e) => note(&format!("[Whisper] a pass failed: {e}")),
                }
                passes.push(started.elapsed().as_secs_f64());
            }
            let before = policy.buffer_start;
            policy.speaking = StreamPolicy::still_speaking(&stream_policy::loudness(window));
            let out = policy.apply(&heard.segments, audio_end);
            emit(&out);
            if ran {
                last_words = heard.words;
                words_cut = out.cut_words;
            }
            // The audio before the buffer's start is not heard again.
            let drop = (((policy.buffer_start - before) * SAMPLE_RATE).max(0.0) as usize).min(samples.len());
            if drop > 0 {
                samples.drain(..drop);
                origin += drop;
            }
        }
        // One line a minute in the log: how this engine is doing on this computer.
        if audio_end - last_report >= 60.0 && !passes.is_empty() {
            last_report = audio_end;
            passes.sort_by(|a, b| a.total_cmp(b));
            let n = passes.len();
            note(&format!(
                "[Whisper] {n} passes in the last minute: median {:.2} s, 95th {:.2} s, longest {:.2} s; peak memory {} MB; {shrink_retries} short passes redone and kept ({early_retries} stopped early)",
                passes[n / 2],
                passes[((n as f64 * 0.95) as usize).min(n - 1)],
                passes[n - 1],
                memory_mb()
            ));
            passes.clear();
        }
        if ack {
            say("{\"k\":\"a\"}");
        }
    }
}

/// The forced prefix for the next pass (the confirmed words, less the last `drop`), as the tokens the model chose for them on
/// the last pass; spelled afresh only if those words aren't the last pass's.
fn prefix_tokens(engine: &Engine, policy: &StreamPolicy, last: &[Word], cut: usize, drop: usize) -> Vec<i32> {
    let n = policy.confirmed.len().saturating_sub(drop);
    if n == 0 {
        return vec![];
    }
    let own = last.get(cut..cut + n);
    match own {
        Some(ws) if ws.iter().zip(&policy.confirmed).all(|(w, c)| stream_policy::norm(&w.text) == stream_policy::norm(c)) => {
            ws.iter().flat_map(|w| w.tokens.iter().copied()).collect()
        }
        _ => engine.tokenize(&format!(" {}", policy.confirmed[..n].join(" "))),
    }
}
