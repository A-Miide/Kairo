//! The detection engine, one JSON line in and one out, for the whole-loop slide eval (scripts/slide-loop-eval.js): what
//! the engine hears decides what the page puts up, which decides what the engine listens for next.
//!
//! In: `{"find":{slides,exclude}}`, `{"deck":id,"slides":[..],"index":n}`, `{"at":n}`, `{"clear":true}` or
//! `{"say":text,"final":bool,"now":ms}`. Out, for each: `{"found":[..],"opening":deck or null,"moved":slide or null,"verse":bool}`.

use std::io::{BufRead, Write};
use std::sync::Arc;

use kairo_detect::engine::{Config, Effect, Engine, Event, Segment, Target};
use kairo_detect::slides::{DeckEntry, SlideEntry};
use kairo_eval::knowledge;
use serde_json::{json, Value};

fn main() {
    let mut e = Engine::new(Arc::new(knowledge()), Config::default());
    let mut now = 1u64;
    let stdout = std::io::stdout();
    for line in std::io::stdin().lock().lines() {
        let v: Value = serde_json::from_str(&line.expect("a line")).expect("JSON");
        let text = |x: &Value| x.as_str().unwrap_or("").to_string();
        now = v["now"].as_u64().unwrap_or(now).max(now);
        let event = if v["find"].is_object() {
            let slides: Vec<SlideEntry> = serde_json::from_value(v["find"]["slides"].clone()).expect("slides");
            let decks: Vec<DeckEntry> = serde_json::from_value(v["find"]["decks"].clone()).expect("decks");
            e.handle(Event::SlideLookup(true), now);
            Event::SlidesSet { slides, decks, exclude: serde_json::from_value(v["find"]["exclude"].clone()).expect("exclude") }
        } else if v["deck"].is_string() {
            Event::DeckSet { deck: text(&v["deck"]), slides: v["slides"].as_array().expect("slides").iter().map(text).collect(), current: v["index"].as_u64().unwrap_or(0) as usize }
        } else if let Some(i) = v["at"].as_u64() {
            Event::DeckAt(i as usize)
        } else if v["clear"] == true {
            Event::DeckClear
        } else {
            let is_final = v["final"] == true;
            Event::Speech(Segment { text: text(&v["say"]), is_final, speech_final: is_final, continues_live: false })
        };
        let mut out = json!({ "found": [], "opening": null, "moved": null, "verse": false });
        for f in e.handle(event, now).effects {
            match f {
                Effect::SlideHeard(h) => {
                    out["found"] = json!(h.slides);
                    out["opening"] = json!(h.deck.map(|d| d.id));
                }
                Effect::DeckMoved { index, .. } => out["moved"] = json!(index),
                Effect::Show { target: Target::Screen, .. } => out["verse"] = json!(true),
                _ => {}
            }
        }
        writeln!(stdout.lock(), "{out}").expect("stdout");
    }
}
