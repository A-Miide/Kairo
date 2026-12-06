//! Typed words remembered from different lines of a song, in any order, find it (the worship pack in src/, which git ignores:
//! the test is skipped without it).
use kairo_detect::songs::Pack;

fn pack() -> Option<Pack> {
    let p = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../src/worship-songs.pack");
    Pack::parse(&std::fs::read(p).ok()?).ok()
}

#[test]
fn words_from_different_lines_in_any_order_find_the_song() {
    let Some(p) = pack() else { return };
    let found = p.search("worthy lamb kadosh throne", 3);
    assert!(found.iter().any(|m| m.title.to_lowercase().contains("kadosh")), "{found:?}");
}
