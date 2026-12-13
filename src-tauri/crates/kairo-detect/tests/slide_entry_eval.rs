//! How well a sermon deck is entered from speech with no slide of it up (the slide finder, slides.rs): five real sermons
//! replayed against their decks (eval/slide_decks), every slide armed. A slide found is right when the preacher is on it
//! (from 2 s before its `at` until the next slide's), wrong otherwise. Prints the scores; asserts nothing.
//!
//!   cargo test -p kairo-detect --test slide_entry_eval -- --ignored --nocapture

use kairo_detect::slides::{SlideEntry, SlideFinder};
use serde_json::Value;

const SERMONS: &[&str] = &["enough-is-enough", "oyedepo-meditation", "shiloh2025-impartation", "shiloh2025-love-mystery"];
/// Interims as the engine gives them: the sentence grows a few words at a time.
const WORDS_PER_INTERIM: usize = 2;
const MS_PER_WORD: u64 = 350;
const EARLY_MS: u64 = 2_000;

fn ms(at: &str) -> u64 {
    let (m, s) = at.split_once(':').expect("mm:ss");
    (m.parse::<u64>().unwrap() * 60 + s.parse::<u64>().unwrap()) * 1000
}

#[test]
#[ignore]
fn slides_entered_from_speech() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../eval");
    let (mut right_all, mut wrong_all, mut caught_all, mut due_all) = (0, 0, 0, 0);
    for name in SERMONS {
        let deck: Value = serde_json::from_slice(&std::fs::read(root.join(format!("slide_decks/{name}.json"))).unwrap()).unwrap();
        let fixture: Value = serde_json::from_slice(&std::fs::read(root.join(format!("fixtures/{name}.json"))).unwrap()).unwrap();
        let slides: Vec<(Option<u64>, String)> =
            deck["slides"].as_array().unwrap().iter().map(|s| (s["at"].as_str().map(ms), s["text"].as_str().unwrap_or("").to_string())).collect();
        // When the preacher leaves each slide: the next slide's time that is later.
        let until = |i: usize| -> u64 {
            let from = slides[i].0.unwrap();
            slides.iter().filter_map(|s| s.0).filter(|t| *t > from).min().unwrap_or(u64::MAX)
        };
        let mut finder = SlideFinder::default();
        finder.set_slides(
            &slides.iter().enumerate().map(|(i, s)| SlideEntry { key: i.to_string(), auto: true, song: false, item: (*name).into(), text: s.1.clone() }).collect::<Vec<_>>(),
        );
        let (mut right, mut wrong) = (0, 0);
        let mut caught = std::collections::HashSet::new();
        for seg in fixture["transcript"].as_array().unwrap() {
            let start = seg["startMs"].as_u64().unwrap_or(0);
            let words: Vec<&str> = seg["text"].as_str().unwrap_or("").split_whitespace().collect();
            let mut n = 0;
            while n < words.len() {
                n = (n + WORDS_PER_INTERIM).min(words.len());
                let now = start + n as u64 * MS_PER_WORD;
                for offer in finder.ingest(&words[..n].join(" "), now) {
                    let i: usize = offer.key.parse().unwrap();
                    let ok = slides[i].0.is_some_and(|at| now + EARLY_MS >= at && now < until(i));
                    if ok {
                        right += 1;
                        caught.insert(i);
                    } else {
                        wrong += 1;
                    }
                    if std::env::var_os("VERBOSE").is_some() {
                        println!("  {} {:>6.1} min slide {:>2} {}", if ok { "ok   " } else { "WRONG" }, now as f64 / 60_000.0, i + 1, slides[i].1.chars().take(60).collect::<String>());
                    }
                }
            }
        }
        let due = slides.iter().filter(|s| s.0.is_some()).count();
        println!("{name}: {right} right, {wrong} wrong, {} of {due} slides found", caught.len());
        (right_all, wrong_all, caught_all, due_all) = (right_all + right, wrong_all + wrong, caught_all + caught.len(), due_all + due);
    }
    println!("all: {right_all} right, {wrong_all} wrong, {caught_all} of {due_all} slides found");
}
