//! Typed searches against a built worship pack (docs/WORSHIP_PACK.md). Needs the pack, which git does not hold:
//!   KAIRO_PACK=src/worship-songs.pack cargo test -p kairo-detect --test pack_search_check -- --ignored --nocapture

use kairo_detect::songs::{song_key, Pack};

#[test]
#[ignore]
fn typed_lyrics_find_their_songs() {
    let path = std::env::var("KAIRO_PACK").expect("KAIRO_PACK");
    let pack = Pack::parse(&std::fs::read(path).unwrap()).unwrap();
    println!("{} songs", pack.song_count());
    for q in ["zion king kadosh", "our god is greater our god is stronger", "worthy lamb kadosh throne", "mercy said no", "way maker miracle worker promise keeper", "oluwatosin", "this jesus that i know", "god we believe fot", "they say this mountain", "chains will never break", "please remember to switch off the lights", "good morning everyone welcome to church", "turn to your neighbour and say hello"] {
        let hits = pack.search(q, 5);
        println!("{q:45} -> {}", hits.iter().map(|m| format!("{} / {} ({:.2})", m.title, m.author, m.score)).collect::<Vec<_>>().join("; "));
    }
    println!("holds {:?}", pack.holds(&[("lrclib:1", "nope", ""), ("other-recording", "Oluwatosin", "TKeyz"), ("lrclib:14621088", "Arise", "Mavins")]));
}

/// How often a typed part of the lyrics finds its song, in the first six and in all the search box lists. `KAIRO_CASES`: [{ title, kind, typed }].
#[test]
#[ignore]
fn any_part_of_the_lyrics_finds_the_song() {
    let pack = Pack::parse(&std::fs::read(std::env::var("KAIRO_PACK").expect("KAIRO_PACK")).unwrap()).unwrap();
    let cases: Vec<serde_json::Value> = serde_json::from_str(&std::fs::read_to_string(std::env::var("KAIRO_CASES").expect("KAIRO_CASES")).unwrap()).unwrap();
    let mut by_kind: std::collections::BTreeMap<&str, (usize, usize, usize, usize)> = Default::default();
    let start = std::time::Instant::now();
    for c in &cases {
        let (title, typed) = (song_key(c["title"].as_str().unwrap()), c["typed"].as_str().unwrap());
        let at = pack.search(typed, 20).iter().position(|m| { let k = song_key(&m.title); k == title || (title.len() > 5 && (k.contains(&title) || title.contains(&k))) });
        let e = by_kind.entry(c["kind"].as_str().unwrap()).or_default();
        e.0 += 1;
        e.1 += at.is_some_and(|i| i < 6) as usize;
        e.2 += (at == Some(0)) as usize;
        e.3 += at.is_some() as usize;
    }
    for (kind, (n, six, first, listed)) in by_kind {
        println!("{kind:20} {listed}/{n} listed, {six} in the first six, {first} first");
    }
    println!("{:.1} ms a search", start.elapsed().as_secs_f64() * 1000.0 / cases.len() as f64);
}
