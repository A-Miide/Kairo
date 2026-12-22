//! Typed searches against a built worship pack (docs/WORSHIP_PACK.md). Needs the pack, which git does not hold:
//!   KAIRO_PACK=src/worship-songs.pack cargo test -p kairo-detect --test pack_search_check -- --ignored --nocapture

use kairo_detect::songs::Pack;

#[test]
#[ignore]
fn typed_lyrics_find_their_songs() {
    let path = std::env::var("KAIRO_PACK").expect("KAIRO_PACK");
    let pack = Pack::parse(&std::fs::read(path).unwrap()).unwrap();
    println!("{} songs", pack.song_count());
    for q in ["zion king kadosh", "our god is greater our god is stronger", "worthy lamb kadosh throne", "mercy said no", "way maker miracle worker promise keeper", "oluwatosin", "this jesus that i know"] {
        let hits = pack.search(q, 5);
        println!("{q:45} -> {}", hits.iter().map(|m| format!("{} / {} ({:.2})", m.title, m.author, m.score)).collect::<Vec<_>>().join("; "));
    }
    println!("holds {:?}", pack.holds(&[("lrclib:1", "nope", ""), ("other-recording", "Oluwatosin", "TKeyz"), ("lrclib:14621088", "Arise", "Mavins")]));
}
