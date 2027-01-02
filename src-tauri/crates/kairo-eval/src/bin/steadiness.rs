//! How steady the screen is over real sermons, and whether anything said before the operator acted can undo it.
//!
//!   cargo run --release -p kairo-eval --bin steadiness -- [-v] [recording ...]
//!
//! Recordings: `parity/offline/*.json` (every English one by default), fed with their own times, no meaning models.
//!
//! - **came back**: a verse that left the screen and returned within 30 s (A, B, A), and **brief**: one replaced within 3 s.
//!   Some are right (the preacher goes back to a verse, or puts himself right), so the lists are read, not only counted.
//! - **operator undone**: every 40 s of a recording, the two minutes before are heard and then the operator sends another
//!   verse, clears, or goes on to the next. Nothing more is said but what was being said is finished: whatever goes up
//!   after that came from words said before the operator acted, and there should be none.

use std::sync::Arc;

use kairo_bible::{Book, VerseId, VerseRef};
use kairo_detect::engine::{Config, Effect, Engine, Event, Segment, Target, TimerId};
use kairo_detect::knowledge::Knowledge;
use kairo_eval::{knowledge, root};
use serde_json::Value;

const BACK_WITHIN_MS: u64 = 30_000;
const BRIEF_MS: u64 = 3_000;
const ACT_EVERY_MS: u64 = 40_000;
const HEARD_BEFORE_MS: u64 = 120_000;
/// The recogniser ends the utterance this long after the last word, and the timers run out.
const ENDS_AFTER_MS: u64 = 1_200;
const SETTLES_AFTER_MS: u64 = 12_000;

struct Input {
    at: u64,
    seg: Segment,
}

fn trace() -> bool {
    std::env::args().any(|a| a == "-t")
}

/// What goes up, and the timers asked for.
struct Service {
    engine: Engine,
    wakes: Vec<(u64, TimerId)>,
    up: Vec<(u64, VerseId, &'static str)>,
    /// What the engine says of its decisions (`-t`).
    notes: Vec<String>,
    ended: Vec<String>,
}

impl Service {
    fn new(k: &Arc<Knowledge>) -> Service {
        Service { engine: Engine::new(k.clone(), Config { offline: true, explain: trace(), ..Config::default() }), wakes: vec![], up: vec![], notes: vec![], ended: vec![] }
    }

    fn take(&mut self, event: Event, now: u64) {
        let out = self.engine.handle(event, now);
        self.notes = out.notes;
        for e in out.effects {
            match e {
                Effect::Show { verses, target: Target::Screen, method, .. } => self.up.push((now, verses[0], method.wire())),
                Effect::WakeAt { id, at_ms } => self.wakes.push((at_ms, id)),
                _ => {}
            }
        }
    }

    /// Timers due by `now`, then the event.
    fn at(&mut self, event: Option<Event>, now: u64) {
        self.wakes.sort_by_key(|w| w.0);
        while self.wakes.first().is_some_and(|w| w.0 <= now) {
            let (due, id) = self.wakes.remove(0);
            self.take(Event::Timer(id), due);
        }
        if let Some(e) = event {
            self.take(e, now);
        }
    }
}

fn name(k: &Knowledge, v: VerseId) -> String {
    let r = k.verse_ref(v);
    format!("{} {}:{}", r.book.name(), r.chapter, r.verse)
}

fn inputs(recording: &str) -> Option<Vec<Input>> {
    let j: Value = serde_json::from_slice(&std::fs::read(root().join(format!("parity/offline/{recording}.json"))).ok()?).ok()?;
    let inputs = j["inputs"].as_array()?;
    let mut out: Vec<Input> = inputs
        .iter()
        .filter_map(|x| {
            let fin = x["isFinal"].as_bool()?;
            let seg = Segment { text: x["text"].as_str()?.to_string(), is_final: fin, speech_final: x["speechFinal"].as_bool().unwrap_or(fin), continues_live: x["continues"].as_bool().unwrap_or(false) };
            Some(Input { at: x["audioMs"].as_u64()? + 10_000, seg })
        })
        .collect();
    out.sort_by_key(|i| i.at);
    Some(out)
}

#[derive(Default)]
struct Found {
    hours: f64,
    sends: usize,
    back: Vec<String>,
    brief: Vec<String>,
    acted: usize,
    undone: Vec<String>,
}

fn said(heard: &[Input], from: u64, to: u64) -> String {
    let all: Vec<&str> = heard.iter().filter(|i| i.at <= to).next_back().map(|i| i.seg.text.split_whitespace().collect()).unwrap_or_default();
    let _ = from;
    all[all.len().saturating_sub(16)..].join(" ")
}

fn natural(k: &Arc<Knowledge>, heard: &[Input], f: &mut Found) {
    let mut s = Service::new(k);
    for i in heard {
        s.at(Some(Event::Speech(i.seg.clone())), i.at);
    }
    f.hours += heard.last().map_or(0, |i| i.at) as f64 / 3.6e6;
    // A verse sent again while it is up changes nothing on the screen.
    let mut up: Vec<(u64, VerseId, &str)> = vec![];
    for x in s.up {
        if up.last().is_none_or(|l| l.1 != x.1) {
            up.push(x);
        }
    }
    f.sends += up.len();
    for i in 1..up.len() {
        let (at, v, how) = up[i];
        let (before, was, was_how) = up[i - 1];
        let clock = format!("{}:{:02}", at / 60_000, at / 1000 % 60);
        if at - before < BRIEF_MS {
            f.brief.push(format!("{clock} {} ({was_how}) for {} ms, then {} ({how}) «{}»", name(k, was), at - before, name(k, v), said(heard, before, at)));
        }
        if i >= 2 && up[i - 2].1 == v && at - before < BACK_WITHIN_MS {
            f.back.push(format!("{clock} {} back ({how}) after {} ({was_how}) for {:.1} s «{}»", name(k, v), name(k, was), (at - before) as f64 / 1000.0, said(heard, before, at)));
        }
    }
}

fn operator(k: &Arc<Knowledge>, heard: &[Input], f: &mut Found) {
    let end = heard.last().map_or(0, |i| i.at);
    let sent = k.id(VerseRef::new(Book::from_name("Obadiah").unwrap(), 1, 7)).unwrap();
    let (mut t, mut turn) = (30_000, 0);
    while t < end {
        let mut s = Service::new(k);
        let from = heard.partition_point(|i| i.at + HEARD_BEFORE_MS < t);
        let to = heard.partition_point(|i| i.at <= t);
        for i in &heard[from..to] {
            s.at(Some(Event::Speech(i.seg.clone())), i.at);
        }
        let last = s.up.last().map(|x| x.1);
        let next = last.map(|v| VerseId(v.0 + 1)).filter(|v| (v.0 as usize) < k.corpus.len());
        let (what, act) = match turn % 3 {
            0 => ("sent another", Event::OperatorSent(sent)),
            1 => ("cleared", Event::ScreenCleared),
            _ => match next {
                Some(v) => ("went on", Event::OperatorStep(v)),
                None => ("cleared", Event::ScreenCleared),
            },
        };
        turn += 1;
        s.at(Some(act), t);
        let acted = s.up.len();
        if let Some(open) = heard[from..to].last().filter(|i| !i.seg.is_final) {
            s.at(Some(Event::Speech(Segment { is_final: true, speech_final: true, continues_live: false, ..open.seg.clone() })), t + ENDS_AFTER_MS);
        }
        s.ended = s.notes.clone();
        s.at(None, t + SETTLES_AFTER_MS);
        f.acted += 1;
        if trace() && s.up.len() > acted {
            eprintln!("{}:{:02} {what}: {:?}\n  last words as finished: {:?}", t / 60_000, t / 1000 % 60, s.ended, heard[from..to].iter().rev().take(3).map(|i| (i.at, i.seg.is_final, i.seg.continues_live, &i.seg.text)).collect::<Vec<_>>());
        }
        for (at, v, how) in &s.up[acted..] {
            f.undone.push(format!("{}:{:02} {what}{}, then {} ({how}) after {:.1} s «{}»", t / 60_000, t / 1000 % 60, last.map_or(String::new(), |l| format!(" (up: {})", name(k, l))), name(k, *v), (at - t) as f64 / 1000.0, said(heard, 0, t)));
        }
        t += ACT_EVERY_MS;
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let verbose = args.iter().any(|a| a == "-v");
    let mut names: Vec<String> = args.into_iter().filter(|a| !a.starts_with('-')).collect();
    if names.is_empty() {
        let other_language = |n: &str| ["de-", "es-", "fr-", "pt-"].iter().any(|p| n.starts_with(p));
        names = std::fs::read_dir(root().join("parity/offline")).expect("parity/offline").flatten().filter_map(|e| e.file_name().to_str()?.strip_suffix(".json").map(str::to_string)).filter(|n| !other_language(n) && !n.contains(".live-")).collect();
        names.sort();
    }
    let k = Arc::new(knowledge());
    let queue = std::sync::Mutex::new(names.clone());
    let done = std::sync::Mutex::new(Vec::new());
    std::thread::scope(|s| {
        for _ in 0..3 {
            s.spawn(|| loop {
                let Some(n) = queue.lock().unwrap().pop() else { return };
                let mut f = Found::default();
                if let Some(heard) = inputs(&n) {
                    natural(&k, &heard, &mut f);
                    operator(&k, &heard, &mut f);
                }
                done.lock().unwrap().push((n, f));
            });
        }
    });
    let mut done = done.into_inner().unwrap();
    done.sort_by(|a, b| a.0.cmp(&b.0));
    println!("{:<44} {:>5} {:>6} {:>9} {:>6} {:>6} {:>7}", "recording", "hours", "sends", "came back", "brief", "acted", "undone");
    let mut all = Found::default();
    for (n, f) in &done {
        println!("{n:<44} {:>5.2} {:>6} {:>9} {:>6} {:>6} {:>7}", f.hours, f.sends, f.back.len(), f.brief.len(), f.acted, f.undone.len());
        if verbose {
            for (what, list) in [("back", &f.back), ("brief", &f.brief), ("undone", &f.undone)] {
                list.iter().for_each(|l| println!("    {what}: {l}"));
            }
        }
        all.hours += f.hours;
        all.sends += f.sends;
        all.acted += f.acted;
        all.back.extend(f.back.iter().cloned());
        all.brief.extend(f.brief.iter().cloned());
        all.undone.extend(f.undone.iter().cloned());
    }
    println!("{:<44} {:>5.2} {:>6} {:>9} {:>6} {:>6} {:>7}", "all", all.hours, all.sends, all.back.len(), all.brief.len(), all.acted, all.undone.len());
}
