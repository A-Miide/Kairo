//! How long a paraphrase takes to reach Possible Matches or the screen, measured from the last word
//! of the paraphrase, with the meaning models and the app's own answer timing.
//!
//! Each case of `eval/paraphrase_cases.json` and `eval/paraphrase_cases_hard.json` (positives and
//! gapped) is spoken into a fresh engine at 400 ms a word: interims every two words, a final 300 ms
//! after an utterance's last word, 700 ms between utterances. Meaning answers are taken as the app
//! takes them (kairo-server `detect.rs`): before the next final, after `OWED_INPUTS` interims, or
//! when a timer is due, stamped at the input before. Four ways of saying each case:
//!
//! - `pause`: a sentence of ordinary sermon speech, the paraphrase, then quiet.
//! - `talk`: the same, then two more sentences of ordinary speech.
//! - `passage`: the verse's chapter named first ("turn with me to John chapter 8"), a sentence, the
//!   paraphrase, then ordinary speech: inside the passage in play, where a sure paraphrase may go up.
//! - `negatives`: ordinary speech only (the sets' decoys), three sentences at a time; anything sent is wrong.
//!
//! Prints found (offered or sent, within 30 s), sent to the screen, wrong sends, wrong offers, and the
//! delay (median and 90th) per way; and the meaning search's own time.
//!
//!   cargo run --release -p kairo-eval --bin paraphrase-timing -- [--verbose] [--only pause|talk|passage|negatives]

use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Instant;

use kairo_bible::{Book, VerseId, VerseRef};
use kairo_detect::engine::{Answer, Config, Effect, Engine, Event, MeaningThresholds, Request, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_eval::{answer, knowledge, meaning, root};
use kairo_semantic::MeaningService;
use serde_json::Value;

const MS_PER_WORD: u64 = 400;
const FINAL_AFTER_MS: u64 = 300;
const GAP_MS: u64 = 700;
const QUIET_MS: u64 = 20_000;
const FOUND_WITHIN_MS: i64 = 30_000;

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

/// One input to the engine at its time.
enum Input {
    Speech(u64, Segment),
    /// Nothing more is said until then.
    Quiet(u64),
}

/// The inputs for these utterances, from `start`; and each utterance's last word time.
fn speak(utterances: &[String], start: u64) -> (Vec<Input>, Vec<u64>, u64) {
    let mut out = Vec::new();
    let mut ends = Vec::new();
    let mut t = start;
    for u in utterances {
        let words: Vec<&str> = u.split_whitespace().collect();
        for i in 0..words.len() {
            t += MS_PER_WORD;
            if (i + 1) % 2 == 0 && i + 1 < words.len() {
                out.push(Input::Speech(t, Segment { text: words[..=i].join(" "), is_final: false, speech_final: false, continues_live: false }));
            }
        }
        ends.push(t);
        let mut text = words.join(" ");
        if !text.ends_with(['.', '!', '?']) {
            text.push('.');
        }
        out.push(Input::Speech(t + FINAL_AFTER_MS, Segment { text, is_final: true, speech_final: true, continues_live: false }));
        t += FINAL_AFTER_MS + GAP_MS;
    }
    out.push(Input::Quiet(t + QUIET_MS));
    (out, ends, t)
}

struct Shown {
    at: u64,
    target: Target,
    method: String,
    score: f32,
    verses: Vec<VerseId>,
}

/// Wall time of each meaning search, in ms.
#[derive(Default)]
struct SearchTimes(Vec<f64>);

/// Runs the inputs through a fresh engine as the app would; every verse shown.
fn run(k: &Arc<Knowledge>, m: &MeaningService, thresholds: MeaningThresholds, inputs: Vec<Input>, times: &mut SearchTimes, verbose: bool) -> Vec<Shown> {
    let mut engine = Engine::new(k.clone(), Config { explain: verbose, meaning: true, meaning_thresholds: thresholds, audit_off: std::env::var("KAIRO_AUDIT_OFF").map(|v| v.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()).unwrap_or_default(), ..Config::default() });
    let mut shown = Vec::new();
    let mut wakes: Vec<(u64, Event)> = Vec::new();
    let mut owed: VecDeque<(Request, u64)> = VecDeque::new();
    let mut heard = 0u64;
    let mut clock = 0u64;
    let mut collect = |o: kairo_detect::engine::Output, at: u64, wakes: &mut Vec<(u64, Event)>, owed: &mut VecDeque<(Request, u64)>, heard: u64| {
        if verbose {
            for n in &o.notes {
                println!("        .. {n}");
            }
        }
        for r in o.requests {
            owed.push_back((r, heard));
        }
        for e in o.effects {
            match e {
                Effect::Show { verses, method, target, score, .. } => {
                    if verbose {
                        println!("      {:>6.1}s -> {target:?} {} {}", at as f64 / 1000.0, method.wire(), verses.iter().map(|v| label(k, *v)).collect::<Vec<_>>().join(", "));
                    }
                    shown.push(Shown { at, target, method: method.wire().to_string(), score, verses })
                }
                Effect::WakeAt { id, at_ms } => wakes.push((at_ms, Event::Timer(id))),
                _ => {}
            }
        }
    };
    // Takes the answers owed, in the order asked (an answer may ask again: that one too), at `at`.
    let settle = |engine: &mut Engine, owed: &mut VecDeque<(Request, u64)>, at: u64, times: &mut SearchTimes| -> Vec<kairo_detect::engine::Output> {
        let mut outs = Vec::new();
        while let Some((r, _)) = owed.pop_front() {
            let t0 = Instant::now();
            let a: Answer = answer(m, &r);
            if matches!(r, Request::Paraphrase { .. }) {
                times.0.push(t0.elapsed().as_secs_f64() * 1000.0);
            }
            let o = engine.handle(Event::Answer(a), at);
            for r in &o.requests {
                owed.push_back((r.clone(), 0));
            }
            let mut o = o;
            o.requests.clear();
            outs.push(o);
        }
        outs
    };
    for input in inputs {
        let (now, seg) = match input {
            Input::Speech(t, s) => (t, Some(s)),
            Input::Quiet(t) => (t, None),
        };
        if seg.is_some() {
            heard += 1;
        }
        let is_final = seg.as_ref().is_some_and(|s| s.is_final);
        let overdue = owed.front().is_some_and(|(_, at)| heard.saturating_sub(*at) > kairo_server::detect::OWED_INPUTS) || wakes.iter().any(|w| w.0 <= now);
        if seg.is_none() || is_final || overdue {
            for o in settle(&mut engine, &mut owed, clock, times) {
                collect(o, clock, &mut wakes, &mut owed, heard);
            }
        }
        // Timers due by now, each at its own time (a timer may set another, or ask a search).
        loop {
            wakes.sort_by_key(|w| w.0);
            if !wakes.first().is_some_and(|w| w.0 <= now) {
                break;
            }
            let (due, ev) = wakes.remove(0);
            clock = due.max(clock);
            let o = engine.handle(ev, clock);
            collect(o, clock, &mut wakes, &mut owed, heard);
            // A search asked by a timer is answered before the next timer, as settle would.
            for o in settle(&mut engine, &mut owed, clock, times) {
                collect(o, clock, &mut wakes, &mut owed, heard);
            }
        }
        clock = now;
        if let Some(s) = seg {
            if verbose {
                println!("    {:>6.1}s {} {}", now as f64 / 1000.0, if s.is_final { "FINAL" } else { "     " }, s.text);
            }
            let o = engine.handle(Event::Speech(s), now);
            collect(o, now, &mut wakes, &mut owed, heard);
        }
    }
    shown
}

#[derive(Default)]
struct Tally {
    cases: usize,
    found: usize,
    screen: usize,
    wrong_sends: usize,
    wrong_offers: usize,
    /// Cases where another verse was offered first and the right one replaced it.
    flicker: usize,
    delays: Vec<i64>,
    /// From the last word to the first offer of the verse, and to the screen (where it went up).
    to_offer: Vec<i64>,
    to_screen: Vec<i64>,
    /// Method of the first hit → delays.
    by_method: std::collections::BTreeMap<String, Vec<i64>>,
    missed: Vec<String>,
    wrong: Vec<String>,
}

fn pct(d: &[i64], p: f64) -> f64 {
    if d.is_empty() {
        return f64::NAN;
    }
    let mut d = d.to_vec();
    d.sort();
    d[((d.len() - 1) as f64 * p).round() as usize] as f64 / 1000.0
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let verbose = args.iter().any(|a| a == "--verbose");
    let verbose_hits = args.iter().any(|a| a == "--hits");
    let only = args.iter().position(|a| a == "--only").and_then(|i| args.get(i + 1)).cloned();
    let limit: usize = args.iter().position(|a| a == "--limit").and_then(|i| args.get(i + 1)).and_then(|n| n.parse().ok()).unwrap_or(usize::MAX);
    let k = Arc::new(knowledge());
    let m = meaning("bge-small.json", Some("minilm.json"), &["KJV"]);
    let thresholds = MeaningThresholds::for_embedder("bge-small");

    let mut positives: Vec<(String, Vec<VerseId>)> = Vec::new();
    let mut negatives: Vec<String> = Vec::new();
    for f in ["eval/paraphrase_cases.json", "eval/paraphrase_cases_hard.json"] {
        let d: Value = serde_json::from_str(&std::fs::read_to_string(root().join(f)).unwrap()).unwrap();
        for c in d["positives"].as_array().into_iter().flatten().chain(d["gapped"].as_array().into_iter().flatten()) {
            let refs: Vec<VerseId> = c["refs"].as_array().into_iter().flatten().filter_map(|r| parse_ref(&k, r.as_str()?)).collect();
            if !refs.is_empty() {
                positives.push((c["said"].as_str().unwrap().to_string(), refs));
            }
        }
        negatives.extend(d["negatives"].as_array().into_iter().flatten().filter_map(|n| n.as_str().map(String::from)));
    }
    positives.truncate(limit);
    let neg = |i: usize| negatives[i % negatives.len()].clone();
    let mut times = SearchTimes::default();
    let ways = ["pause", "talk", "passage", "negatives"];
    for way in ways {
        if only.as_deref().is_some_and(|o| o != way) {
            continue;
        }
        let mut t = Tally::default();
        if way == "negatives" {
            for i in (0..negatives.len()).step_by(3) {
                let utt: Vec<String> = (0..3).map(|j| neg(i + j)).collect();
                let (inputs, _, _) = speak(&utt, 0);
                t.cases += 1;
                for s in run(&k, &m, thresholds, inputs, &mut times, verbose) {
                    if s.target == Target::Screen {
                        t.wrong_sends += 1;
                        t.wrong.push(format!("SENT {} ({}) on «{}»", label(&k, s.verses[0]), s.method, utt.join(" / ")));
                    } else if matches!(s.method.as_str(), "paraphrase" | "semantic") {
                        t.wrong_offers += 1;
                        t.wrong.push(format!("offer {} on «{}»", label(&k, s.verses[0]), utt.join(" / ")));
                    }
                }
            }
        } else {
            for (i, (said, refs)) in positives.iter().enumerate() {
                let r = k.verse_ref(refs[0]);
                let mut utt = Vec::new();
                if way == "passage" {
                    utt.push(format!("turn with me to {} chapter {}", r.book.name(), r.chapter));
                }
                utt.push(neg(i));
                let said_at = utt.len();
                utt.push(said.clone());
                if way != "pause" {
                    utt.push(neg(i + 7));
                    utt.push(neg(i + 13));
                }
                if verbose {
                    println!("  [{way}] {} «{said}»", label(&k, refs[0]));
                }
                let (inputs, ends, _) = speak(&utt, 0);
                let start = ends[said_at - 1] + FINAL_AFTER_MS + GAP_MS;
                let end = ends[said_at];
                t.cases += 1;
                let shown = run(&k, &m, thresholds, inputs, &mut times, verbose);
                let hit = shown.iter().filter(|s| s.at >= start && (s.at as i64 - end as i64) <= FOUND_WITHIN_MS).find(|s| s.verses.iter().any(|v| refs.contains(v)));
                match hit {
                    Some(h) => {
                        t.found += 1;
                        t.delays.push(h.at as i64 - end as i64);
                        t.by_method.entry(h.method.clone()).or_default().push(h.at as i64 - end as i64);
                        if verbose_hits && h.method == "paraphrase" {
                            println!("    hit {way} {:+.1}s {:?} {} «{said}»", (h.at as i64 - end as i64) as f64 / 1000.0, h.target, label(&k, refs[0]));
                        }
                        if shown.iter().any(|s| s.target == Target::Screen && s.verses.iter().any(|v| refs.contains(v))) {
                            t.screen += 1;
                        }
                        if shown.iter().any(|s| s.at >= start && s.at < h.at && s.target == Target::Suggestions && matches!(s.method.as_str(), "paraphrase" | "semantic") && !s.verses.iter().any(|v| refs.contains(v))) {
                            t.flicker += 1;
                        }
                        let first = |target: Target| shown.iter().filter(|s| s.at >= start && s.target == target && s.verses.iter().any(|v| refs.contains(v))).map(|s| s.at as i64 - end as i64).min();
                        if let Some(d) = first(Target::Suggestions) {
                            t.to_offer.push(d);
                        }
                        if let Some(d) = first(Target::Screen) {
                            t.to_screen.push(d);
                        }
                    }
                    None => t.missed.push(format!("{} «{said}»", label(&k, refs[0]))),
                }
                // Wrong: a verse sent that isn't the paraphrase's (the named chapter's own verses aside: a
                // chapter named with no verse may put its first verse up), or a paraphrase offer that isn't it.
                for s in &shown {
                    let right = s.verses.iter().any(|v| refs.contains(v));
                    let sr = k.verse_ref(s.verses[0]);
                    let in_named = way == "passage" && sr.book == r.book && sr.chapter == r.chapter && s.at < start;
                    if right || in_named {
                        continue;
                    }
                    if s.target == Target::Screen {
                        t.wrong_sends += 1;
                        t.wrong.push(format!("SENT {} ({}) for {} «{said}»", label(&k, s.verses[0]), s.method, label(&k, refs[0])));
                    } else if matches!(s.method.as_str(), "paraphrase" | "semantic") && s.at >= start {
                        t.wrong_offers += 1;
                        t.wrong.push(format!("offer {} ({} {:.2}) {:+.1}s for {} «{said}»", label(&k, s.verses[0]), s.method, s.score, (s.at as i64 - end as i64) as f64 / 1000.0, label(&k, refs[0])));
                    }
                }
            }
        }
        if way == "negatives" {
            println!("{way:<9} {} runs: wrong sends {}, wrong offers {}", t.cases, t.wrong_sends, t.wrong_offers);
        } else {
            println!(
                "{way:<9} found {}/{} (on screen {}), wrong sends {}, wrong offers {}, flicker {}, delay median {:.1}s, 90th {:.1}s",
                t.found,
                t.cases,
                t.screen,
                t.wrong_sends,
                t.wrong_offers,
                t.flicker,
                pct(&t.delays, 0.5),
                pct(&t.delays, 0.9)
            );
        }
        for (name, d) in [("to offer", &t.to_offer), ("to screen", &t.to_screen)] {
            println!("    {name:<16} {:>4}, median {:.1}s, 90th {:.1}s, worst {:.1}s, over 3 s: {}", d.len(), pct(d, 0.5), pct(d, 0.9), pct(d, 1.0), d.iter().filter(|x| **x > 3_000).count());
        }
        for (m, d) in &t.by_method {
            println!("    by {m:<14} {:>4} found, delay median {:.1}s, 90th {:.1}s, worst {:.1}s", d.len(), pct(d, 0.5), pct(d, 0.9), pct(d, 1.0));
        }
        if args.iter().any(|a| a == "--list") {
            for w in &t.wrong {
                println!("    {w}");
            }
            for w in &t.missed {
                println!("    missed {w}");
            }
        }
    }
    let mut st = times.0.clone();
    st.sort_by(f64::total_cmp);
    if !st.is_empty() {
        println!("meaning search: {} searches, median {:.0} ms, 90th {:.0} ms", st.len(), st[st.len() / 2], st[(st.len() - 1) * 9 / 10]);
    }
}
