//! The slide matchers against the page's own on the same heard words (`parity/slides_node.json`, written by `parity/dump_slides.js`
//! from the public-domain hymn bank): the slide finder and the deck lookup answer the same, step by step.
//!
//!   cargo test -p kairo-detect --test slides_vs_node

use std::path::PathBuf;

use kairo_detect::slides::{DeckEntry, DeckLookup, FinderConfig, SlideEntry, SlideFinder};
use serde_json::Value;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../parity")
}

#[test]
fn slide_finder_and_deck_lookup_agree_with_the_page() {
    let raw: Value = serde_json::from_str(&std::fs::read_to_string(root().join("slides_node.json")).expect("run parity/dump_slides.js first")).unwrap();
    let slides: Vec<SlideEntry> = serde_json::from_value(raw["slides"].clone()).unwrap();
    let decks: Vec<DeckEntry> = serde_json::from_value(raw["decks"].clone()).unwrap();
    let exclude: Vec<String> = serde_json::from_value(raw["exclude"].clone()).unwrap();
    // The page's own rule only: the run of words said in order came after it (tests/slide_entry_eval.rs measures that).
    let mut finder = SlideFinder::with_config(FinderConfig { read_runs: false, ..Default::default() });
    finder.set_slides(&slides);
    finder.set_exclude(exclude);
    let mut lookup = DeckLookup::default();
    lookup.set_candidates(&decks);
    let (mut offers, mut finds) = (0, 0);
    for step in raw["steps"].as_array().unwrap() {
        let at = step["at"].as_u64().unwrap();
        let text = step["text"].as_str().unwrap();
        let got = finder.ingest(text, at);
        let want = step["slides"].as_array().unwrap();
        assert_eq!(got.len(), want.len(), "slides found at {at} for {text:?}: {got:?} vs {want:?}");
        for (g, w) in got.iter().zip(want) {
            assert_eq!(g.key, w["key"].as_str().unwrap(), "slide at {at}");
            assert_eq!(g.auto, w["auto"].as_bool().unwrap(), "auto at {at}");
            assert_eq!(g.ambiguous, w["ambiguous"].as_bool().unwrap(), "ambiguous at {at}");
            assert!((g.confidence - w["confidence"].as_f64().unwrap()).abs() < 1e-9, "confidence at {at}");
        }
        offers += got.len();
        let deck = lookup.ingest(text, at);
        match (&deck, step["deck"].as_object()) {
            (None, None) => {}
            (Some(d), Some(w)) => {
                assert_eq!(d.id, w["id"].as_str().unwrap(), "deck at {at}");
                assert!((d.confidence - w["confidence"].as_f64().unwrap()).abs() < 1e-9, "deck confidence at {at}");
                finds += 1;
            }
            _ => panic!("deck at {at} for {text:?}: rust {deck:?} vs page {:?}", step["deck"]),
        }
    }
    assert!(offers > 50 && finds > 20, "the fixture ran ({offers} slides, {finds} decks)");
}
