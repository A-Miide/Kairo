//! The song matchers against the page's own on the same heard lines (`parity/songs_node.json`, `parity/songs_pack.bin`,
//! written by `parity/dump_songs.js` from the public-domain hymn bank).
//!
//!   cargo test -p kairo-detect --test songs_vs_node

use std::path::PathBuf;

use kairo_detect::songs::{LibraryMatcher, Match, Pack, PackHandle, PackMatcher, SongEntry};
use serde_json::Value;
use std::sync::Arc;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../parity")
}

fn same(rust: &[Match], node: &Value, what: &str, text: &str) {
    let node = node.as_array().unwrap();
    assert_eq!(rust.len(), node.len(), "{what}: number of songs for {text:?}: rust {:?} node {node:?}", rust.iter().map(|m| &m.title).collect::<Vec<_>>());
    for (r, n) in rust.iter().zip(node) {
        assert_eq!(r.id, n["id"].as_str().unwrap(), "{what}: song for {text:?}");
        assert_eq!(r.lines as u64, n["lines"].as_u64().unwrap(), "{what}: lines for {text:?}");
        assert!((r.score - n["score"].as_f64().unwrap()).abs() < 1e-6, "{what}: score for {text:?}: {} vs {}", r.score, n["score"]);
        assert_eq!(r.line, n["line"].as_str().unwrap(), "{what}: line for {text:?}");
    }
}

#[test]
fn library_and_pack_agree_with_the_page() {
    let raw: Value = serde_json::from_str(&std::fs::read_to_string(root().join("songs_node.json")).expect("run parity/dump_songs.js first")).unwrap();
    let songs: Vec<SongEntry> = raw["songs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| SongEntry {
            id: s["id"].as_str().unwrap().into(),
            title: s["title"].as_str().unwrap().into(),
            author: s["author"].as_str().unwrap().into(),
            lang: None,
            lines: s["lines"].as_array().unwrap().iter().map(|l| l.as_str().unwrap().to_string()).collect(),
        })
        .collect();
    let pack = PackHandle(Arc::new(Pack::parse(&std::fs::read(root().join("songs_pack.bin")).unwrap()).unwrap()));
    let mut lib = LibraryMatcher::new(songs);
    let mut pk = PackMatcher::new(pack);
    let mut last = 0u64;
    let (mut n, mut offers) = (0, 0);
    for step in raw["steps"].as_array().unwrap() {
        let at = step["at"].as_u64().unwrap();
        // the dump starts a hearing afresh after a long gap
        if at - last > 100_000 {
            lib.reset();
            pk.reset();
        }
        last = at;
        let text = step["text"].as_str().unwrap();
        let l = lib.feed(text, at);
        let p = pk.feed(text, at);
        same(&l, &step["library"], "library", text);
        same(&p, &step["pack"], "pack", text);
        n += 1;
        offers += (!l.is_empty()) as usize + (!p.is_empty()) as usize;
    }
    assert!(n > 200 && offers > 300, "the fixture ran ({n} steps, {offers} offers)");
}

#[test]
fn a_typed_line_finds_its_song() {
    let pack = Pack::parse(&std::fs::read(root().join("songs_pack.bin")).unwrap()).unwrap();
    let raw: Value = serde_json::from_str(&std::fs::read_to_string(root().join("songs_node.json")).unwrap()).unwrap();
    // a line from each of several hymns, typed with a word or two missing and no capitals or punctuation
    let (mut right, mut tried) = (0, 0);
    for s in raw["songs"].as_array().unwrap().iter().step_by(4).take(25) {
        let line = s["lines"].as_array().unwrap().iter().map(|l| l.as_str().unwrap().replace(['*', '\u{fffd}'], "")).find(|l| l.split_whitespace().count() >= 6);
        let Some(line) = line else { continue };
        let typed: String = line.to_lowercase().chars().filter(|c| c.is_alphanumeric() || c.is_whitespace()).collect::<String>().split_whitespace().skip(1).collect::<Vec<_>>().join(" ");
        tried += 1;
        let hits = pack.search(&typed, 3);
        if hits.iter().any(|m| m.id == s["id"].as_str().unwrap()) {
            right += 1;
        }
    }
    assert!(tried >= 15 && right as f64 / tried as f64 >= 0.8, "the song was among the first three for {right} of {tried} typed lines");
    // nothing like a song: nothing offered
    assert!(pack.search("please remember to switch off the lights", 6).len() <= 1);
}
