//! Replays recorded sermons through the engine and scores what it decides.
//!
//! Inputs are the exact interim/final sequence the Node pipeline was fed
//! (`parity/golden/*.json`). Two clocks:
//!
//! - `--clock audio` (default): each segment at its real position in the
//!   sermon — the windows measured in seconds behave as they do in a service.
//! - `--clock golden`: the compressed wall clock the Node recording ran at,
//!   for comparing decision by decision with Node (`--parity`).
//!
//! `--offline` replays the offline engine's transcriptions instead
//! (`parity/offline/*.json`, made by `offline-transcribe`), on their own clock.
//!
//! Scoring follows `eval/run_eval.js`: a ground-truth verse counts
//! when it reaches the screen within 30 s of where it was said; a verse sent
//! that the sermon never cites is a wrong send (verses of a chapter cited
//! with no verse are exempt for 10 minutes); a miss offered in Possible
//! Matches is counted separately; suggestions per hour measure busyness.
//! A verse the preacher only paraphrased (`kind: "paraphrase"`) makes an
//! offer right but isn't expected on screen: paraphrases are only offered.
//!
//! Only the dev sermons are replayed unless `--held-out` is given
//! (docs/RUST_REWRITE_PLAN.md, "Evaluation split").
//!
//! Meaning-based detection runs when `--meaning <embedder.json>` names an
//! embedder config (in `kairo-semantic/bench`); `--reranker <config>`,
//! `--index KJV,NLT` and `--thresholds <file.json>` choose the rest.
//!
//!   cargo run --release -p kairo-eval --bin replay -- [--clock golden] [--parity] [--held-out] [--verbose] [--trace a..b] [--meaning bge-small.json] [name ...]

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Instant;

use kairo_bible::{Book, VerseId, VerseRef};
use kairo_detect::engine::judge::{Judge, Judged};
use kairo_detect::engine::{Config, Doubt, Effect, Engine, Event, MeaningThresholds, Output, SecondReading, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_eval::{answer, knowledge, meaning, root};
use kairo_semantic::MeaningService;
use serde_json::{json, Value};

const DEV: &[&str] = &["enough-is-enough", "oyedepo-kingdomlaw", "shiloh2025-impartation", "2026-09-26-identity-in-christ-1", "2026-09-26-identity-in-christ-2", "2026-09-26-identity-in-christ-3"];
const HELD_OUT: &[&str] = &["oyedepo-meditation", "shiloh2025-love-mystery"];
const MATCH_WINDOW_MS: i64 = 30_000;
/// A suggestion is right when the sermon cites or reads that verse within this of it.
const SUGGESTION_RIGHT_MS: i64 = 60_000;
/// …or is a verse of a cited or read passage: same chapter, this close, this soon.
const PASSAGE_MS: i64 = 180_000;
const PASSAGE_VERSES: u16 = 5;
const BARE_CHAPTER_EXEMPT_MS: i64 = 10 * 60 * 1000;
/// Possible Matches hides anything scored under this (app.js SUGGESTION_DISPLAY_MIN,
/// PARAPHRASE_DISPLAY_MIN), so the operator only sees offers at or above it.
const DISPLAY_MIN: f32 = 0.80;
const PARAPHRASE_DISPLAY_MIN: f32 = 0.695;
/// Speaking pace assumed where a recording has no audio times (live runs).
const MS_PER_WORD: u64 = 400;

struct Decision {
    cue: usize,
    at_ms: i64,
    target: Target,
    method: String,
    verses: Vec<VerseId>,
    corrected: bool,
    score: f32,
}

struct GroundTruth {
    keys: Vec<VerseId>,
    bare: Option<(Book, u16)>,
    at_ms: i64,
    /// Said in the preacher's own words: right as an offer, not counted as found or missed.
    paraphrase: bool,
    /// "citation", "quote" or "paraphrase", as the answer key marks it.
    kind: String,
}

/// Every marked verse, by what happened to it.
#[derive(Default, Clone, Copy)]
struct Outcomes {
    total: usize,
    /// Sent to the screen within 30 s of being said.
    found: usize,
    /// Not sent again, but already the verse on screen (sent before and still up).
    on_screen: usize,
    /// Only offered in Possible Matches.
    offered: usize,
    missed: usize,
}

impl Outcomes {
    fn add(&mut self, o: Outcomes) {
        self.total += o.total;
        self.found += o.found;
        self.on_screen += o.on_screen;
        self.offered += o.offered;
        self.missed += o.missed;
    }
}

/// A verse sent this long ago and not replaced since is still the one on screen.
const STILL_UP_MS: i64 = 180_000;

#[derive(Default)]
struct Score {
    found: usize,
    total: usize,
    sent: usize,
    wrong: usize,
    offered: usize,
    suggestions: usize,
    hours: f64,
    wrong_list: Vec<String>,
    missed_list: Vec<String>,
    /// Method → (found, wrong).
    by_method: std::collections::BTreeMap<String, (usize, usize)>,
    /// (method, score shown in whole percent) → (screen sends, of them wrong).
    by_score: std::collections::BTreeMap<(String, u32), (usize, usize)>,
    /// Possible Matches the operator sees: (method, score in whole percent) → (shown, the verse cited).
    offers_by_score: std::collections::BTreeMap<(String, u32), (usize, usize)>,
    /// Method → (suggestions offered, of them the verse being cited or read then).
    offered_by: std::collections::BTreeMap<String, (usize, usize)>,
    /// Suggestions that are the verse being cited or read around then.
    suggestions_right: usize,
    /// …or a verse of the passage being cited or read then.
    suggestions_in_passage: usize,
    /// Of the suggestions, those Possible Matches shows; of them, right; of them, noise.
    shown: (usize, usize, usize),
    noise_list: Vec<String>,
    /// Missed (or only offered) marked verses with what was said then.
    missed_list_said: Vec<String>,
    /// Kind ("citation", "quote", "paraphrase") → what happened to its marked verses.
    outcomes: std::collections::BTreeMap<String, Outcomes>,
    /// Marked verses not sent but already up when said.
    on_screen_list: Vec<String>,
    /// Kind → how long after it was said each found verse went up (ms).
    delays: std::collections::BTreeMap<String, Vec<i64>>,
    /// Method → how long after it was said each verse it found went up (ms).
    method_delays: std::collections::BTreeMap<String, Vec<i64>>,
    /// Found verses that went up after the next marked verse had begun: the preacher had moved on (owner rule).
    after_moved_on: Vec<String>,
}

/// "1 John 5:4", "Psalms 23:1-3" → its first verse.
fn parse_ref(k: &Knowledge, s: &str) -> Option<VerseId> {
    let (book, cv) = s.rsplit_once(' ')?;
    let book = Book::from_name(book).or_else(|| Book::from_name(&format!("{book}s"))).or_else(|| Book::from_name(book.trim_end_matches('s')))?;
    let (c, v) = cv.split_once(':')?;
    let v = v.split(['-', ',']).next()?;
    k.id(VerseRef::new(book, c.parse().ok()?, v.parse().ok()?))
}

fn label(k: &Knowledge, v: VerseId) -> String {
    let r = k.verse_ref(v);
    format!("{} {}:{}", r.book.name(), r.chapter, r.verse)
}

fn ground_truth(k: &Knowledge, fixture: &Value) -> Vec<GroundTruth> {
    let mut out = Vec::new();
    for g in fixture["groundTruth"].as_array().into_iter().flatten() {
        let Some(book) = g["book"].as_str().and_then(|b| Book::from_name(b).or_else(|| Book::from_name(&format!("{b}s")))) else { continue };
        let ch = g["chapter"].as_u64().unwrap_or(0) as u16;
        let at_ms = g["startMs"].as_i64().unwrap_or(0);
        let id = |v: u64| k.id(VerseRef::new(book, ch, v as u16));
        let keys: Vec<VerseId> = if let Some(v) = g["verse"].as_u64() {
            id(v).into_iter().collect()
        } else if let (Some(a), Some(b)) = (g["verseStart"].as_u64(), g["verseEnd"].as_u64()) {
            (a..=b).filter_map(id).collect()
        } else if let Some(r) = g["ranges"].as_array() {
            // The fixtures spell them verseStart/verseEnd (start/end accepted too).
            let n = |x: &Value, a: &str, b: &str| x[a].as_u64().or_else(|| x[b].as_u64());
            r.iter().flat_map(|x| (n(x, "verseStart", "start").unwrap_or(1)..=n(x, "verseEnd", "end").unwrap_or(0)).filter_map(id)).collect()
        } else {
            Vec::new()
        };
        let bare = keys.is_empty().then_some((book, ch));
        out.push(GroundTruth { keys, bare, at_ms, paraphrase: g["kind"] == "paraphrase", kind: g["kind"].as_str().unwrap_or("citation").to_string() });
    }
    out
}

/// Verses the preacher said that the answer key lacks (`alsoSaid`, read in the transcripts of both engines):
/// a send of one near then isn't wrong, and isn't counted as found either.
fn also_said(k: &Knowledge, fixture: &Value) -> Vec<(VerseId, i64)> {
    let entry = |g: &Value| {
        let verse = VerseRef::new(Book::from_name(g["book"].as_str()?)?, g["chapter"].as_u64()? as u16, g["verse"].as_u64()? as u16);
        Some((k.id(verse)?, g["startMs"].as_i64()?))
    };
    fixture["alsoSaid"].as_array().into_iter().flatten().filter_map(entry).collect()
}

fn score(k: &Knowledge, gt: &[GroundTruth], also: &[(VerseId, i64)], decisions: &[Decision], last_ms: i64, said: &dyn Fn(i64) -> String) -> Score {
    let screen: Vec<&Decision> = decisions.iter().filter(|d| d.target == Target::Screen).collect();
    let mut s = Score { hours: (last_ms.max(1) as f64 / 3_600_000.0).max(1.0), ..Default::default() };
    let mut used: HashSet<usize> = HashSet::new();
    let mut missed: Vec<&GroundTruth> = Vec::new();
    for g in gt.iter().filter(|g| !g.keys.is_empty() && !g.paraphrase) {
        s.total += 1;
        // Every verse a send put up counts (John 18:4-6 is 18:5 on screen too), and one send answers the
        // same verse listed twice in the ground truth (a citation and the reading of it) once no other
        // send is left for it.
        let near = |d: &&Decision| d.verses.iter().any(|v| g.keys.contains(v)) && (d.at_ms - g.at_ms).abs() <= MATCH_WINDOW_MS;
        let hit = screen.iter().enumerate().find(|(i, d)| !used.contains(i) && near(d)).or_else(|| screen.iter().enumerate().find(|(_, d)| near(d)));
        match hit {
            Some((i, d)) => {
                used.insert(i);
                s.found += 1;
                s.delays.entry(g.kind.clone()).or_default().push(d.at_ms - g.at_ms);
                s.method_delays.entry(d.method.clone()).or_default().push(d.at_ms - g.at_ms);
                if gt.iter().any(|n| n.at_ms > g.at_ms && n.at_ms < d.at_ms && !n.keys.iter().any(|v| g.keys.contains(v)) && !n.paraphrase) {
                    s.after_moved_on.push(format!("{:>6.1}m {} ({}, {:.1}s after said)", g.at_ms as f64 / 60_000.0, label(k, g.keys[0]), d.method, (d.at_ms - g.at_ms) as f64 / 1000.0));
                }
                s.by_method.entry(d.method.clone()).or_default().0 += 1;
            }
            None => missed.push(g),
        }
    }
    let all_keys: HashSet<VerseId> = gt.iter().flat_map(|g| g.keys.iter().copied()).collect();
    let in_bare = |d: &Decision| {
        let r = k.verse_ref(d.verses[0]);
        gt.iter().any(|g| g.bare == Some((r.book, r.chapter)) && d.at_ms >= g.at_ms && d.at_ms - g.at_ms <= BARE_CHAPTER_EXEMPT_MS)
    };
    s.sent = screen.len();
    for (i, d) in screen.iter().enumerate() {
        let wrong = !used.contains(&i) && !d.verses.iter().any(|v| all_keys.contains(v)) && !in_bare(d) && !also.iter().any(|(v, at)| d.verses.contains(v) && (d.at_ms - at).abs() <= MATCH_WINDOW_MS);
        let e = s.by_score.entry((d.method.clone(), (d.score * 100.0).round() as u32)).or_default();
        e.0 += 1;
        e.1 += wrong as usize;
        if wrong {
            s.wrong += 1;
            s.by_method.entry(d.method.clone()).or_default().1 += 1;
            // How long it stayed: a slip put right at once is not a wrong verse left up.
            let stayed = screen.get(i + 1).map_or("until the end".into(), |n| format!("up {:.1}s, then {}", (n.at_ms - d.at_ms) as f64 / 1000.0, label(k, n.verses[0])));
            s.wrong_list.push(format!("{:>6.1}m {} ({}{}) {stayed}", d.at_ms as f64 / 60_000.0, label(k, d.verses[0]), d.method, if d.corrected { ", corrected" } else { "" }));
        }
    }
    let suggestions: Vec<&Decision> = decisions.iter().filter(|d| d.target == Target::Suggestions).collect();
    s.suggestions = suggestions.len();
    for d in &suggestions {
        let right = gt.iter().any(|g| g.keys.contains(&d.verses[0]) && (d.at_ms - g.at_ms).abs() <= SUGGESTION_RIGHT_MS) || in_bare(d);
        let r = k.verse_ref(d.verses[0]);
        let in_passage = right
            || gt.iter().any(|g| {
                (d.at_ms - g.at_ms).abs() <= PASSAGE_MS
                    && g.keys.iter().any(|x| {
                        let x = k.verse_ref(*x);
                        x.book == r.book && x.chapter == r.chapter && x.verse.abs_diff(r.verse) <= PASSAGE_VERSES
                    })
            });
        if in_passage {
            s.suggestions_in_passage += 1;
        }
        let e = s.offered_by.entry(d.method.clone()).or_default();
        e.0 += 1;
        if std::env::var("OFFERS").is_ok_and(|m| m == d.method) {
            println!("    offer {} {:.3} {:>6.1}m {}", if right { "RIGHT" } else { "noise" }, d.score, d.at_ms as f64 / 60_000.0, label(k, d.verses[0]));
        }
        let shown = d.score >= if d.method == "paraphrase" { PARAPHRASE_DISPLAY_MIN } else { DISPLAY_MIN };
        if shown {
            s.shown.0 += 1;
            let o = s.offers_by_score.entry((d.method.clone(), (d.score * 100.0).round() as u32)).or_default();
            o.0 += 1;
            o.1 += right as usize;
        }
        if right {
            e.1 += 1;
            s.suggestions_right += 1;
            s.shown.1 += shown as usize;
        } else if !in_passage {
            s.shown.2 += shown as usize;
            s.noise_list.push(format!("{:>6.1}m {} ({}, {:.2}{})", d.at_ms as f64 / 60_000.0, label(k, d.verses[0]), d.method, d.score, if shown { "" } else { ", hidden" }));
        }
    }
    let called = |g: &GroundTruth| decisions.iter().any(|d| d.target == Target::Drop && g.keys.contains(&d.verses[0]) && (d.at_ms - g.at_ms).abs() <= MATCH_WINDOW_MS);
    for g in &missed {
        let offered = suggestions.iter().any(|d| d.verses.iter().any(|v| g.keys.contains(v)) && (d.at_ms - g.at_ms).abs() <= MATCH_WINDOW_MS);
        if offered {
            s.offered += 1;
        }
        let note = if offered { " (offered)" } else if called(g) { " (called: waiting in the Live Queue)" } else { "" };
        s.missed_list.push(format!("{:>6.1}m {}{note}", g.at_ms as f64 / 60_000.0, label(k, g.keys[0])));
    }

    // The breakdown by kind. A marked verse is found (sent within 30 s), else already on screen (the
    // last send before it was said is that verse, and recent), else offered, else missed. Paraphrases
    // are counted here too, though they're only expected as offers.
    let up_when = |at: i64| screen.iter().rev().find(|d| d.at_ms <= at + 1_000).filter(|d| at - d.at_ms <= STILL_UP_MS);
    for g in gt.iter().filter(|g| !g.keys.is_empty()) {
        let o = s.outcomes.entry(g.kind.clone()).or_default();
        o.total += 1;
        let when = format!("{:>6.1}m {} [{}]", g.at_ms as f64 / 60_000.0, label(k, g.keys[0]), g.kind);
        let found = if g.paraphrase {
            screen.iter().any(|d| g.keys.contains(&d.verses[0]) && (d.at_ms - g.at_ms).abs() <= MATCH_WINDOW_MS)
        } else {
            !missed.iter().any(|m| std::ptr::eq(*m, g))
        };
        // A paraphrase's delay: from when it was said to its first offer or send.
        if g.paraphrase {
            let first = decisions.iter().filter(|d| d.target != Target::Drop && g.keys.contains(&d.verses[0]) && d.at_ms >= g.at_ms && d.at_ms - g.at_ms <= MATCH_WINDOW_MS).min_by_key(|d| d.at_ms);
            if let Some(d) = first {
                s.delays.entry("paraphrase-shown".into()).or_default().push(d.at_ms - g.at_ms);
            }
            // `PARA_LOG=1`: each paraphrase in the key, and when it was first offered or sent.
            if std::env::var("PARA_LOG").is_ok() {
                println!("    para {:>6.1}m {:<22} {}", g.at_ms as f64 / 60_000.0, label(k, g.keys[0]), first.map_or("not shown".into(), |d| format!("{:+.1}s {:?} {}", (d.at_ms - g.at_ms) as f64 / 1000.0, d.target, d.method)));
            }
        }
        if found {
            o.found += 1;
        } else if up_when(g.at_ms).is_some_and(|d| g.keys.contains(&d.verses[0])) {
            o.on_screen += 1;
            s.on_screen_list.push(when);
        } else if suggestions.iter().any(|d| g.keys.contains(&d.verses[0]) && (d.at_ms - g.at_ms).abs() <= MATCH_WINDOW_MS) {
            o.offered += 1;
            if !g.paraphrase {
                s.missed_list_said.push(format!("{when} (offered) «{}»", said(g.at_ms)));
            }
        } else {
            o.missed += 1;
            if !g.paraphrase {
                let note = if called(g) { " (called: waiting in the Live Queue)" } else { "" };
                s.missed_list_said.push(format!("{when}{note} «{}»", said(g.at_ms)));
            }
        }
    }
    s
}

/// The breakdown, one line per outcome, split by kind.
fn print_breakdown(indent: &str, s: &Score) {
    let kinds = ["citation", "quote", "paraphrase"];
    let get = |k: &str| s.outcomes.get(k).copied().unwrap_or_default();
    let mut all = Outcomes::default();
    for k in kinds {
        all.add(get(k));
    }
    let line = |what: &str, f: &dyn Fn(Outcomes) -> usize| {
        println!("{indent}{what:<22} {:>5}   {}", f(all), kinds.iter().map(|k| format!("{k} {}", f(get(k)))).collect::<Vec<_>>().join(", "));
    };
    line("marked verses", &|o| o.total);
    line("found and sent", &|o| o.found);
    line("already on screen", &|o| o.on_screen);
    line("offered, not sent", &|o| o.offered);
    line("missed", &|o| o.missed);
    let (cq, cqt) = (get("citation").found + get("citation").on_screen + get("quote").found + get("quote").on_screen, get("citation").total + get("quote").total);
    println!(
        "{indent}{:<22} {:>5}   covered (found or already up) {cq}/{cqt} citations and quotes ({:.1}%)",
        "wrong sends",
        s.wrong,
        if cqt == 0 { 0.0 } else { cq as f64 * 100.0 / cqt as f64 }
    );
    let wrong_by: Vec<String> = s.by_method.iter().filter(|(_, (_, w))| *w > 0).map(|(m, (_, w))| format!("{m} {w}")).collect();
    if !wrong_by.is_empty() {
        println!("{indent}{:<22}         by method: {}", "", wrong_by.join(", "));
    }
    for (method, ms) in &s.method_delays {
        println!("{indent}ms after said, {method}: {}", ms.iter().map(i64::to_string).collect::<Vec<_>>().join(" "));
    }
}

/// Each recorded input at its time on the chosen clock.
/// One input: when, which cue, the text, final, utterance end, continues live, what the engine doubted in it.
type Input = (u64, usize, String, bool, bool, bool, Vec<Doubt>);

fn timeline(golden: &Value, audio: bool) -> Vec<Input> {
    let cues = golden["cues"].as_array().unwrap();
    let inputs = golden["inputs"].as_array().unwrap();
    // Cue start and end on the audio clock (synthesised from word counts where there's no audio).
    let mut spans: Vec<(u64, u64)> = Vec::with_capacity(cues.len());
    let mut synth = 0u64;
    for (i, c) in cues.iter().enumerate() {
        let words = c["text"].as_str().unwrap_or("").split_whitespace().count() as u64;
        let start = c["audioMs"].as_u64().unwrap_or(synth);
        let end = cues.get(i + 1).and_then(|n| n["audioMs"].as_u64()).unwrap_or(start + words.max(1) * MS_PER_WORD);
        spans.push((start, end.max(start + 1)));
        synth = start + words.max(1) * MS_PER_WORD;
    }
    inputs
        .iter()
        .map(|x| {
            let cue = x["cue"].as_u64().unwrap() as usize;
            let text = x["text"].as_str().unwrap().to_string();
            let fin = x["isFinal"].as_bool().unwrap();
            let speech_final = x["speechFinal"].as_bool().unwrap_or(fin);
            let continues = x["continues"].as_bool().unwrap_or(false);
            // Recorded on the audio clock already (an offline transcription).
            let t = if let Some(t) = x["audioMs"].as_u64() {
                t
            } else if audio {
                let total = cues[cue]["text"].as_str().unwrap_or("").split_whitespace().count().max(1) as f64;
                let said = text.split_whitespace().count() as f64;
                let (a, b) = spans[cue];
                a + ((b - a) as f64 * 0.95 * (said / total)) as u64
            } else {
                x["t"].as_u64().unwrap()
            };
            let doubts = serde_json::from_value(x["doubts"].clone()).unwrap_or_default();
            (t, cue, text, fin, speech_final, continues, doubts)
        })
        .collect()
}

fn cue_ms(golden: &Value) -> Vec<i64> {
    let mut synth = 0i64;
    golden["cues"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| {
            let words = c["text"].as_str().unwrap_or("").split_whitespace().count() as i64;
            let at = c["audioMs"].as_i64().unwrap_or(synth);
            synth = at + words.max(1) * MS_PER_WORD as i64;
            at
        })
        .collect()
}

/// Cues to print every input and effect for (`--trace 60..75`).
fn trace_range() -> Option<(usize, usize)> {
    let args: Vec<String> = std::env::args().collect();
    let i = args.iter().position(|a| a == "--trace")?;
    let (a, b) = args.get(i + 1)?.split_once("..")?;
    Some((a.parse().ok()?, b.parse().ok()?))
}

/// `SONGS_FILE=<json>` (the hymn bank's shape, or `{ "songs": [...] }`) and `SONG_PACK=<file>`: the songs the engine hears for, and
/// `SONGS_LOG=1` prints every song offered ("[song] <source> <title> (<lines> lines, <score>) in <recording> at <minutes>").
/// `SONGS_LOG=json` prints all the page is told instead, for scripts/eval/song_answers.js.
fn load_songs(engine: &mut Engine) {
    if let Ok(path) = std::env::var("SONGS_FILE") {
        let raw: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("SONGS_FILE {path}: {e}"))).expect("SONGS_FILE json");
        let list = raw.get("songs").unwrap_or(&raw).as_array().cloned().unwrap_or_default();
        let songs: Vec<kairo_detect::songs::SongEntry> = list
            .iter()
            .map(|s| {
                let lines: Vec<String> = match s["lines"].as_array() {
                    Some(l) => l.iter().filter_map(|x| x.as_str().map(String::from)).collect(),
                    None => s["blocks"].as_array().into_iter().flatten().flat_map(|b| b["lines"].as_array().into_iter().flatten()).filter_map(|x| x.as_str().map(String::from)).collect(),
                };
                kairo_detect::songs::SongEntry { id: s["id"].as_str().unwrap_or("").into(), title: s["title"].as_str().unwrap_or("").into(), author: s["author"].as_str().unwrap_or("").into(), lang: None, lines }
            })
            .collect();
        engine.handle(Event::SongsSet(songs), 0);
    }
    if let Ok(path) = std::env::var("SONG_PACK") {
        let pack = kairo_detect::songs::Pack::parse(&std::fs::read(&path).unwrap_or_else(|e| panic!("SONG_PACK {path}: {e}"))).expect("SONG_PACK parse");
        engine.handle(Event::SongPack(kairo_detect::songs::PackHandle(Arc::new(pack))), 0);
    }
}

/// `--second-reading doubted` reads again the numbers the engine doubted (recorded by `offline-transcribe --coreml`);
/// `--second-reading soundalikes`, those that sound like another (second_reading.rs).
fn second_reading() -> SecondReading {
    let args: Vec<String> = std::env::args().collect();
    match args.iter().position(|a| a == "--second-reading").and_then(|i| args.get(i + 1)).map(String::as_str) {
        None => SecondReading::Off,
        Some("doubted") => SecondReading::Doubted,
        Some("soundalikes") => SecondReading::SoundAlikes,
        Some(other) => panic!("--second-reading {other}: doubted or soundalikes"),
    }
}

/// `--judge watch` writes the evidence down; `--judge <weights.json>` lets it decide (judge.rs).
fn judge() -> Judge {
    let args: Vec<String> = std::env::args().collect();
    match args.iter().position(|a| a == "--judge").and_then(|i| args.get(i + 1)).map(String::as_str) {
        None => Judge::Rules,
        Some("watch") => Judge::Watch,
        Some(path) => Judge::Evidence(Arc::new(serde_json::from_slice(&std::fs::read(path).expect("judge weights")).expect("judge weights json"))),
    }
}

/// `JUDGE_LOG=<file>`: one JSON line for every verse the evidence was weighed for: right (being said within 30 s, or in
/// a chapter cited without a verse), wrong (nowhere in the sermon) or neither (said at another time).
fn log_judged(k: &Knowledge, fixture: &Value, recording: &str, judged: &[(u64, Judged)], decisions: &[Decision]) {
    log_decisions(k, recording, decisions);
    let Ok(path) = std::env::var("JUDGE_LOG") else { return };
    use std::io::Write;
    let (gt, also) = (ground_truth(k, fixture), also_said(k, fixture));
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
    for (t, j) in judged {
        let (at, r) = (*t as i64, k.verse_ref(j.verse));
        let near = |x: i64| (at - x).abs() <= MATCH_WINDOW_MS;
        let right = gt.iter().any(|g| {
            (g.keys.contains(&j.verse) && near(g.at_ms)) || (g.bare == Some((r.book, r.chapter)) && at >= g.at_ms && at - g.at_ms <= BARE_CHAPTER_EXEMPT_MS)
        }) || also.iter().any(|(v, x)| *v == j.verse && near(*x));
        let known = gt.iter().any(|g| g.keys.contains(&j.verse)) || also.iter().any(|(v, _)| *v == j.verse);
        let label = if right { "right" } else if known { "neither" } else { "wrong" };
        let evidence: serde_json::Map<String, Value> = j.evidence.iter().map(|(n, x)| (n.to_string(), json!(x))).collect();
        writeln!(f, "{}", json!({ "recording": recording, "t": t, "verse": self::label(k, j.verse), "method": j.method.wire(), "label": label, "alreadyUp": j.already_up, "target": format!("{:?}", j.target), "evidence": evidence })).unwrap();
    }
}

/// `DECISIONS_LOG=<file>`: everything sent or offered, one JSON line each, for scripts/eval/quote_timing.py.
fn log_decisions(k: &Knowledge, recording: &str, decisions: &[Decision]) {
    use std::io::Write;
    let Ok(path) = std::env::var("DECISIONS_LOG") else { return };
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
    for d in decisions {
        let verses: Vec<String> = d.verses.iter().map(|v| label(k, *v)).collect();
        writeln!(f, "{}", json!({ "recording": recording, "t": d.at_ms, "target": format!("{:?}", d.target), "method": d.method, "score": d.score, "verses": verses })).unwrap();
    }
}

fn replay(k: &Arc<Knowledge>, golden: &Value, audio: bool, m: Option<&MeaningService>, thresholds: MeaningThresholds) -> (Vec<Decision>, Vec<(u64, Judged)>, f64) {
    let trace = trace_range();
    // A recording can say which language the service was in ("lang": "es"), as Settings does.
    let lang = golden["lang"].as_str().map(kairo_detect::reference::Lang::from_code).unwrap_or_default();
    let mut engine = Engine::new(k.clone(), Config { judge: judge(), second_reading: second_reading(), explain: trace.is_some(), meaning: m.is_some(), meaning_thresholds: thresholds, offline: golden["offline"].as_bool().unwrap_or(false), lang, audit_off: std::env::var("KAIRO_AUDIT_OFF").map(|v| v.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()).unwrap_or_default(), ..Config::default() });
    let cue_at = cue_ms(golden);
    let mut out = Vec::new();
    load_songs(&mut engine);
    let mut wakes: Vec<(u64, Event)> = Vec::new();
    let started = Instant::now();
    // Meaning requests sent and not yet answered, oldest first; and the time of the last input.
    let mut owed: std::collections::VecDeque<(kairo_detect::engine::Request, u64)> = std::collections::VecDeque::new();
    let mut last_t = 0u64;
    let mut heard = 0u64;
    // A recording whose every input has its own time on the audio clock (an offline transcription, a live run) is
    // scored at the moment each verse went up; one without (Deepgram's goldens) at its utterance's start. Stamped at
    // the utterance, a verse sent from the live words of a 30 s Mac-engine sentence looked 30 s late.
    let input_clock = golden["inputs"].as_array().and_then(|a| a.first()).is_some_and(|x| x["audioMs"].is_u64());
    let judged = std::cell::RefCell::new(Vec::new());
    let collect = |o: Output, cue: usize, at: u64, wakes: &mut Vec<(u64, Event)>, out: &mut Vec<Decision>| {
        let stamp = if input_clock { at } else { cue_at[cue.min(cue_at.len() - 1)] as u64 };
        judged.borrow_mut().extend(o.judged.into_iter().map(|j| (stamp, j)));
        for e in o.effects {
            match e {
                Effect::Show { verses, method, target, corrected_from, score } => {
                    let at_ms = if input_clock { at as i64 } else { cue_at[cue.min(cue_at.len() - 1)] };
                    out.push(Decision { cue, at_ms, target, method: method.wire().to_string(), verses, corrected: corrected_from.is_some(), score })
                }
                // Called with the verse up, waiting for its reading in the Live Queue (called.rs): kept apart from sends
                // and offers, so a miss it explains is marked as called.
                Effect::Called { verse } => {
                    let at_ms = if input_clock { at as i64 } else { cue_at[cue.min(cue_at.len() - 1)] };
                    out.push(Decision { cue, at_ms, target: Target::Drop, method: "called".into(), verses: vec![verse], corrected: false, score: 0.0 })
                }
                Effect::WakeAt { id, at_ms } => wakes.push((at_ms, Event::Timer(id))),
                // `READ_IN_LOG=1`: each translation a passage was told to be read in (read_in.rs).
                Effect::ReadIn { verse, translation } if std::env::var("READ_IN_LOG").is_ok() => {
                    println!("[read-in] {translation} at {} in {} at {:.1}m", label(k, verse), golden["source"].as_str().unwrap_or(""), at as f64 / 60000.0);
                }
                Effect::SongHeard(h) if std::env::var("SONGS_LOG").is_ok_and(|v| v == "json") => {
                    println!("[song-heard] {}", json!({ "recording": golden["source"], "t": at, "heard": h }));
                }
                Effect::SongHeard(h) if std::env::var("SONGS_LOG").is_ok() => {
                    for o in h.offers {
                        println!("[song] {:?} {} ({} lines, {:.2}) in {} at {:.1}m", o.source, o.title, o.lines, o.score, golden["source"].as_str().unwrap_or(""), at as f64 / 60000.0);
                    }
                }
                _ => {}
            }
        }
    };
    // `MUSIC_DIR=<dir>`: the sound classifier's frames for this recording (<dir>/<source>.csv,
    // from `music-check`) switch singing on and off as the app would.
    let mut singing: std::collections::VecDeque<(u64, bool)> = std::env::var("MUSIC_DIR")
        .ok()
        .and_then(|dir| std::fs::read_to_string(std::path::Path::new(&dir).join(format!("{}.csv", golden["source"].as_str().unwrap_or("")))).ok())
        .map(|csv| {
            let mut gate = kairo_detect::music::MusicGate::default();
            csv.lines()
                .skip(1)
                .filter_map(|l| {
                    let f: Vec<f32> = l.split(',').filter_map(|x| x.parse().ok()).collect();
                    (f.len() == 4).then(|| gate.push(f[1], f[3]).map(|on| ((f[0] * 1000.0) as u64, on))).flatten()
                })
                .collect()
        })
        .unwrap_or_default();
    for (t, cue, text, fin, speech_final, continues_live, doubts) in timeline(golden, audio) {
        while singing.front().is_some_and(|s| s.0 <= t) {
            let (at, on) = singing.pop_front().unwrap();
            if std::env::var("MUSIC_LOG").is_ok() {
                eprintln!("[music] {} singing {}", golden["source"].as_str().unwrap_or(""), if on { format!("on at {:.1}m", at as f64 / 60000.0) } else { format!("off at {:.1}m", at as f64 / 60000.0) });
            }
            engine.handle(Event::Singing(on), at);
        }
        // The answers owed, before anything but words still being said, at the time of the input
        // before (detect.rs settle): the app no longer waits for them on words still being said.
        heard += 1;
        if fin || owed.front().is_some_and(|(_, at)| heard.saturating_sub(*at) > kairo_server::detect::OWED_INPUTS) || wakes.iter().any(|w| w.0 <= t) {
            let mut requests: std::collections::VecDeque<kairo_detect::engine::Request> = std::mem::take(&mut owed).into_iter().map(|(r, _)| r).collect();
            while let (Some(m), Some(r)) = (m, requests.pop_front()) {
                if let (Ok(path), kairo_detect::engine::Request::Scoped { text, verses, .. }) = (std::env::var("SCOPED_LOG"), &r) {
                    use std::io::Write;
                    let line = serde_json::json!({ "text": text, "verses": verses.iter().map(|v| v.0).collect::<Vec<_>>() });
                    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
                    writeln!(f, "{line}").unwrap();
                }
                let a = answer(m, &r);
                // `MEANING_LOG=<file>`: every meaning search and what it found, one JSON line each.
                if let (Ok(path), kairo_detect::engine::Request::Paraphrase { windows, .. }, kairo_detect::engine::Answer::Paraphrase { candidates, .. }) = (std::env::var("MEANING_LOG"), &r, &a) {
                    use std::io::Write;
                    let hits: Vec<Value> = candidates.iter().map(|h| json!({ "verse": label(k, h.verse), "cos": h.cos, "rr": h.rerank, "rrm": h.rerank_modern, "window": h.window })).collect();
                    let line = json!({ "sermon": golden["source"].as_str().unwrap_or(""), "t": t, "windows": windows, "hits": hits });
                    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
                    writeln!(f, "{line}").unwrap();
                }
                let o = engine.handle(Event::Answer(a), last_t);
                if trace.is_some_and(|(a, b)| cue >= a && cue <= b) {
                    for n in &o.notes {
                        println!("      .. {n}");
                    }
                    for e in &o.effects {
                        println!("      -> {e:?}");
                    }
                }
                requests.extend(o.requests.iter().cloned());
                collect(o, cue, last_t, &mut wakes, &mut out);
            }
        }
        // Timers due before this input fire first.
        wakes.sort_by_key(|w| w.0);
        while wakes.first().is_some_and(|w| w.0 <= t) {
            let (at, ev) = wakes.remove(0);
            let o = engine.handle(ev, at);
            collect(o, cue, at, &mut wakes, &mut out);
        }
        let traced = trace.is_some_and(|(a, b)| cue >= a && cue <= b);
        if traced {
            println!("  [{cue} t={t}] {} \"{text}\"", if fin { "FINAL" } else { "interim" });
        }
        engine.handle(Event::Doubted(doubts), t);
        let o = engine.handle(Event::Speech(Segment { text, is_final: fin, speech_final, continues_live }), t);
        if traced {
            for n in &o.notes {
                println!("      .. {n}");
            }
            for e in &o.effects {
                match e {
                    Effect::Show { verses, method, score, target, corrected_from } => println!(
                        "      -> {target:?} {} {:.3} {}{}",
                        method.wire(),
                        score,
                        verses.iter().map(|v| label(k, *v)).collect::<Vec<_>>().join(", "),
                        corrected_from.map_or(String::new(), |c| format!(" (corrects {})", label(k, c)))
                    ),
                    other => println!("      -> {other:?}"),
                }
            }
        }
        owed.extend(o.requests.iter().cloned().map(|r| (r, heard)));
        collect(o, cue, t, &mut wakes, &mut out);
        last_t = t;
    }
    (out, judged.into_inner(), started.elapsed().as_secs_f64())
}

fn decision_key(k: &Knowledge, cue: usize, target: &str, method: &str, refs: &[String]) -> String {
    let _ = k;
    format!("{cue}|{target}|{method}|{}", refs.join("+"))
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let audio = !args.windows(2).any(|w| w[0] == "--clock" && w[1] == "golden");
    let parity = args.iter().any(|a| a == "--parity");
    let verbose = args.iter().any(|a| a == "--verbose");
    let held_out = args.iter().any(|a| a == "--held-out");
    // Transcribed by the offline engine (`offline-transcribe`) instead of Deepgram.
    let offline = args.iter().any(|a| a == "--offline");
    const TAKES_VALUE: &[&str] = &["--clock", "--trace", "--meaning", "--index", "--reranker", "--thresholds", "--judge"];
    let names: Vec<&str> = args
        .iter()
        .enumerate()
        .filter(|(i, a)| !a.starts_with("--") && !(*i > 0 && TAKES_VALUE.contains(&args[i - 1].as_str())))
        .map(|(_, a)| a.as_str())
        .collect();
    let chosen: Vec<&str> = if !names.is_empty() {
        names
    } else if held_out {
        DEV.iter().chain(HELD_OUT).copied().collect()
    } else {
        DEV.to_vec()
    };

    let opt = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let t0 = Instant::now();
    let k = Arc::new(knowledge());
    let m = opt("--meaning").map(|e| {
        let codes = opt("--index").unwrap_or_else(|| "KJV".into());
        let codes: Vec<&str> = codes.split(',').collect();
        meaning(&e, Some(opt("--reranker").as_deref().unwrap_or("minilm.json")).filter(|r| *r != "none"), &codes)
    });
    let thresholds: MeaningThresholds = opt("--thresholds")
        .map(|p| serde_json::from_slice(&std::fs::read(root().join("src-tauri/crates/kairo-semantic/bench").join(p)).expect("thresholds")).expect("thresholds"))
        // Otherwise the ones the app uses with this embedder.
        .unwrap_or_else(|| {
            let name = opt("--meaning").and_then(|e| std::fs::read(root().join("src-tauri/crates/kairo-semantic/bench").join(e)).ok()).and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v["name"].as_str().map(str::to_string));
            name.map_or_else(MeaningThresholds::default, |n| MeaningThresholds::for_embedder(&n))
        });
    eprintln!("[replay] knowledge built in {:.1}s; clock: {}", t0.elapsed().as_secs_f64(), if audio { "audio" } else { "golden (Node's)" });

    let (mut rust_total, mut node_total) = (Score::default(), Score::default());
    let mut parity_totals = (0usize, 0usize, 0usize);
    println!("{:<34} {:>13} {:>9} {:>9} {:>9}   {:>13} {:>9} {:>9} {:>9}", "", "Rust found", "wrong", "offered", "sugg/h", "Node found", "wrong", "offered", "sugg/h");
    for name in chosen {
        let golden_path = root().join(if offline { "parity/offline" } else { "parity/golden" }).join(format!("{name}.json"));
        let Ok(raw) = std::fs::read_to_string(&golden_path) else {
            eprintln!("[replay] no recording for {name}");
            continue;
        };
        let golden: Value = serde_json::from_str(&raw).unwrap();
        let (decisions, judged, secs) = replay(&k, &golden, audio, m.as_ref(), thresholds);
        let sermon = name.split('.').next().unwrap_or(name); // "enough-is-enough.beam": another transcription of it
        let fixture_path = root().join("eval/fixtures").join(format!("{sermon}.json"));
        let fixture: Option<Value> = std::fs::read_to_string(&fixture_path).ok().and_then(|s| serde_json::from_str(&s).ok());
        let cue_at = cue_ms(&golden);
        let last_ms = *cue_at.last().unwrap_or(&0);

        // Node's run, as recorded (stable + run 0's unstable decisions).
        let node: Vec<Decision> = golden["stable"]
            .as_array()
            .unwrap()
            .iter()
            .chain(golden["unstable"].as_array().unwrap().iter().filter(|o| o["run"].as_u64() == Some(0)))
            .filter_map(|o| {
                let cue = o["cue"].as_u64()? as usize;
                let verses: Vec<VerseId> = o["refs"].as_array()?.iter().filter_map(|r| parse_ref(&k, r.as_str()?)).collect();
                if verses.is_empty() {
                    return None;
                }
                let target = if o["target"] == "viewer" { Target::Screen } else { Target::Suggestions };
                Some(Decision { cue, at_ms: cue_at[cue.min(cue_at.len() - 1)], target, method: o["method"].as_str()?.to_string(), verses, corrected: o.get("correctedFrom").is_some(), score: 0.0 })
            })
            .collect();

        // SENDS_JSON=<dir>: what reached the screen, when — the slide-follow
        // eval (scripts/slide-follow-eval.js) feeds these to the follower.
        if let Ok(dir) = std::env::var("SENDS_JSON") {
            let sends: Vec<Value> = decisions
                .iter()
                .filter(|d| d.target == Target::Screen)
                .map(|d| json!({ "atMs": d.at_ms, "verses": d.verses.iter().map(|v| label(&k, *v)).collect::<Vec<_>>() }))
                .collect();
            let _ = std::fs::create_dir_all(&dir);
            let _ = std::fs::write(std::path::Path::new(&dir).join(format!("{name}.json")), serde_json::to_string(&sends).unwrap_or_default());
        }

        match &fixture {
            Some(f) => {
                log_judged(&k, f, name, &judged, &decisions);
                let (gt, also) = (ground_truth(&k, f), also_said(&k, f));
                // The transcript around a time: the cue it falls in and the next.
                let cues = golden["cues"].as_array().cloned().unwrap_or_default();
                let said = |at: i64| {
                    let i = cue_at.iter().rposition(|t| *t <= at + 50).unwrap_or(0);
                    cues.iter().skip(i).take(2).filter_map(|c| c["text"].as_str()).collect::<Vec<_>>().join(" | ")
                };
                let (r, n) = (score(&k, &gt, &also, &decisions, last_ms, &said), score(&k, &gt, &also, &node, last_ms, &said));
                println!(
                    "{:<34} {:>6}/{:<6} {:>9} {:>9} {:>9.0}   {:>6}/{:<6} {:>9} {:>9} {:>9.0}   ({:.2}s)",
                    name, r.found, r.total, format!("{}/{}", r.wrong, r.sent), r.offered, r.suggestions as f64 / r.hours, n.found, n.total, format!("{}/{}", n.wrong, n.sent), n.offered, n.suggestions as f64 / n.hours, secs
                );
                if verbose {
                    for w in &r.wrong_list {
                        println!("    wrong   {w}");
                    }
                    for m in &r.missed_list {
                        println!("    missed  {m}");
                    }
                    print_breakdown("    | ", &r);
                    for m in &r.on_screen_list {
                        println!("    | already up  {m}");
                    }
                    for m in &r.missed_list_said {
                        println!("    | missed      {m}");
                    }
                    if args.iter().any(|a| a == "--noise") {
                        for n in &r.noise_list {
                            println!("    noise   {n}");
                        }
                    }
                }
                for (t, s) in [(&mut rust_total, r), (&mut node_total, n)] {
                    t.found += s.found;
                    t.total += s.total;
                    t.sent += s.sent;
                    t.wrong += s.wrong;
                    t.offered += s.offered;
                    t.suggestions += s.suggestions;
                    t.hours += s.hours;
                    t.suggestions_right += s.suggestions_right;
                    t.suggestions_in_passage += s.suggestions_in_passage;
                    t.shown.0 += s.shown.0;
                    t.shown.1 += s.shown.1;
                    t.shown.2 += s.shown.2;
                    for (kind, o) in s.outcomes {
                        t.outcomes.entry(kind).or_default().add(o);
                    }
                    for (kind, d) in s.delays {
                        t.delays.entry(kind).or_default().extend(d);
                    }
                    t.after_moved_on.extend(s.after_moved_on.iter().map(|l| format!("{name:<28} {l}")));
                    for (m, (n, r)) in s.offered_by {
                        let e = t.offered_by.entry(m).or_default();
                        e.0 += n;
                        e.1 += r;
                    }
                    for (m, (f, w)) in s.by_method {
                        let e = t.by_method.entry(m).or_default();
                        e.0 += f;
                        e.1 += w;
                    }
                    for (k, (n, w)) in s.by_score {
                        let e = t.by_score.entry(k).or_default();
                        e.0 += n;
                        e.1 += w;
                    }
                    for (k, (n, r)) in s.offers_by_score {
                        let e = t.offers_by_score.entry(k).or_default();
                        e.0 += n;
                        e.1 += r;
                    }
                }
            }
            None => {
                let on = decisions.iter().filter(|d| d.target == Target::Screen).count();
                let node_on = node.iter().filter(|d| d.target == Target::Screen).count();
                println!("{name:<34} {on:>6} sent (no ground truth)              {node_on:>6} sent   ({secs:.2}s)");
                // `DECISIONS=1`: every send and offer, with the words heard just before it (a recording with no answer key).
                if std::env::var("DECISIONS").is_ok() {
                    let inputs = golden["inputs"].as_array().cloned().unwrap_or_default();
                    for d in &decisions {
                        let heard = inputs.iter().rev().find(|x| x["audioMs"].as_i64().is_some_and(|t| t <= d.at_ms)).and_then(|x| x["text"].as_str()).unwrap_or("");
                        let tail: Vec<&str> = heard.split_whitespace().collect();
                        println!(
                            "    {:>5.1}m {:<11} {:<15} {:.2} {:<24} «{}»",
                            d.at_ms as f64 / 60_000.0,
                            format!("{:?}", d.target),
                            d.method,
                            d.score,
                            d.verses.iter().map(|v| label(&k, *v)).collect::<Vec<_>>().join(", "),
                            tail[tail.len().saturating_sub(25)..].join(" ")
                        );
                    }
                }
            }
        }

        if parity {
            let to_key = |d: &Decision| decision_key(&k, d.cue, if d.target == Target::Screen { "viewer" } else { "suggestions" }, &d.method, &d.verses.iter().map(|v| label(&k, *v)).collect::<Vec<_>>());
            let mut rust: HashMap<String, usize> = HashMap::new();
            for d in decisions.iter().filter(|d| d.target != Target::Drop) {
                *rust.entry(to_key(d)).or_default() += 1;
            }
            let stable: Vec<Decision> = golden["stable"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|o| {
                    let verses: Vec<VerseId> = o["refs"].as_array()?.iter().filter_map(|r| parse_ref(&k, r.as_str()?)).collect();
                    let target = if o["target"] == "viewer" { Target::Screen } else { Target::Suggestions };
                    Some(Decision { cue: o["cue"].as_u64()? as usize, at_ms: 0, target, method: o["method"].as_str()?.to_string(), verses, corrected: false, score: 0.0 })
                })
                .collect();
            let (mut same, mut missing): (usize, Vec<String>) = (0, Vec::new());
            for d in &stable {
                let key = to_key(d);
                match rust.get_mut(&key) {
                    Some(n) if *n > 0 => {
                        *n -= 1;
                        same += 1;
                    }
                    _ => missing.push(key),
                }
            }
            let by_cue = |k: &String| k.split('|').next().and_then(|c| c.parse::<usize>().ok());
            let mut extra: Vec<String> = rust.into_iter().flat_map(|(k, n)| std::iter::repeat_n(k, n)).collect();
            extra.sort_by_key(by_cue);
            missing.sort_by_key(by_cue);
            println!("    parity: {same}/{} of Node's stable decisions reproduced; {} missing, {} extra", stable.len(), missing.len(), extra.len());
            if verbose {
                for m in &missing {
                    println!("      - {m}");
                }
                for e in &extra {
                    println!("      + {e}");
                }
            }
            parity_totals.0 += same;
            parity_totals.1 += stable.len();
            parity_totals.2 += extra.len();
        }
    }
    let pct = |a: usize, b: usize| if b == 0 { 0.0 } else { a as f64 * 100.0 / b as f64 };
    println!();
    for (who, s) in [("Rust", &rust_total), ("Node", &node_total)] {
        println!(
            "{who}: found {}/{} ({:.1}%), precision {:.1}% ({} wrong of {} sent), missed but offered {}/{}, {:.0} suggestions/hour",
            s.found,
            s.total,
            pct(s.found, s.total),
            100.0 - pct(s.wrong, s.sent),
            s.wrong,
            s.sent,
            s.offered,
            s.total - s.found,
            s.suggestions as f64 / s.hours.max(1e-9)
        );
    }
    // How soon found verses went up after they were said, by kind: the median and the slowest tenth.
    let mut delays = String::new();
    for (kind, d) in &rust_total.delays {
        let mut d = d.clone();
        d.sort_unstable();
        let at = |q: f64| d.get(((d.len() as f64 - 1.0) * q) as usize).map_or(0.0, |x| *x as f64 / 1000.0);
        delays.push_str(&format!("  {kind} {:.1}s (90th {:.1}s, {} found)", at(0.5), at(0.9), d.len()));
    }
    println!("Rust delay after said:{delays}");
    println!("Rust sent after the preacher moved on: {} of {} found", rust_total.after_moved_on.len(), rust_total.found);
    for l in &rust_total.after_moved_on {
        println!("    late {l}");
    }
    println!("Rust breakdown:");
    print_breakdown("  ", &rust_total);
    for (who, s) in [("Rust", &rust_total), ("Node", &node_total)] {
        println!("{who} by method (found/wrong): {}", s.by_method.iter().map(|(m, (f, w))| format!("{m} {f}/{w}")).collect::<Vec<_>>().join(", "));
        println!(
            "{who} Possible Matches: {:.0}/hour, {:.0}% the verse cited, {:.0}% in the passage, {:.1} noise/hour — by method (offered/right): {}",
            s.suggestions as f64 / s.hours,
            pct(s.suggestions_right, s.suggestions),
            pct(s.suggestions_in_passage, s.suggestions),
            (s.suggestions - s.suggestions_in_passage) as f64 / s.hours,
            s.offered_by.iter().map(|(m, (n, r))| format!("{m} {n}/{r}")).collect::<Vec<_>>().join(", ")
        );
        println!(
            "{who} Possible Matches shown (score >= {DISPLAY_MIN:.2}, paraphrase {PARAPHRASE_DISPLAY_MIN:.2}): {} offered, {} the verse cited, {} noise ({:.1}/hour)",
            s.shown.0,
            s.shown.1,
            s.shown.2,
            s.shown.2 as f64 / s.hours.max(1e-9)
        );
    }
    // `--by-score`: how often a screen send at each score shown was right (not a wrong send).
    if args.iter().any(|a| a == "--by-score") {
        println!("Rust screen sends by method and score shown: method, score, sends, right, wrong, accuracy");
        for ((m, pc), (n, w)) in &rust_total.by_score {
            println!("  {m:<16} {pc:>3}% {n:>5} {:>5} {w:>5} {:>5.1}%", n - w, pct(n - w, *n));
        }
        println!("Rust Possible Matches shown by method and score: method, score, shown, the verse cited, accuracy");
        for ((m, pc), (n, r)) in &rust_total.offers_by_score {
            println!("  {m:<16} {pc:>3}% {n:>5} {r:>5} {:>5.1}%", pct(*r, *n));
        }
    }
    if parity {
        println!("Parity: {}/{} of Node's stable decisions reproduced ({:.1}%), {} extra", parity_totals.0, parity_totals.1, pct(parity_totals.0, parity_totals.1), parity_totals.2);
    }
}
