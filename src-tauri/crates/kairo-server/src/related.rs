//! Verses on the same subject as the one on screen, for the line at the top of Possible Matches (related_verses.js). They are
//! looked up when the operator might want one and never sent by Kairo itself. The list is openbible.info's cross references
//! (CC BY), packed by scripts/make-related-verses.py. It holds only which verses go together, no wording: they are shown in the
//! church's own translation and language.

use crate::Shared;
use axum::extract::{Query, State};
use axum::{routing::get, Json, Router};
use kairo_bible::VerseId;
use serde::Deserialize;
use serde_json::{json, Value};

/// For each verse of the KJV in order, `KEEP` places of verses in it, the best first; `NONE` for no verse.
static LIST: &[u8] = include_bytes!("related.bin");
const KEEP: usize = 3;
const NONE: u16 = u16::MAX;

pub fn router() -> Router<Shared> {
    Router::new().route("/api/related", get(related))
}

fn related_to(v: VerseId) -> impl Iterator<Item = VerseId> {
    let row = LIST.chunks_exact(2 * KEEP).nth(v.index()).unwrap_or_default();
    row.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).filter(|p| *p != NONE).map(|p| VerseId(u32::from(p)))
}

#[derive(Deserialize)]
struct Of {
    book: String,
    chapter: u64,
    verse: u64,
}

async fn related(State(app): State<Shared>, Query(of): Query<Of>) -> Json<Value> {
    let Some((v, (bible, _))) = app.ready().and_then(|r| Some((r.0.find(&of.book, of.chapter, of.verse)?, r))) else {
        return Json(json!({ "verses": [] }));
    };
    let mut verses: Vec<Value> = related_to(v).map(|v| bible.verse_json(v, 1.0, "related")).collect();
    crate::routes::present(&app, bible, &mut verses);
    Json(json!({ "verses": verses }))
}

#[cfg(test)]
mod tests {
    use super::{related_to, KEEP, LIST};
    use kairo_bible::{Book, Corpus, VerseRef};

    fn corpus() -> Corpus {
        Corpus::load(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles")).unwrap()
    }

    #[test]
    fn the_list_lines_up_with_the_bible() {
        let c = corpus();
        assert_eq!(LIST.len(), c.len() * KEEP * 2);
        let of = |book: &str, chapter, verse| -> Vec<String> {
            let v = c.id(VerseRef::new(Book::from_name(book).unwrap(), chapter, verse)).unwrap();
            related_to(v).map(|v| c.verse_ref(v)).map(|r| format!("{} {}:{}", r.book.name(), r.chapter, r.verse)).collect()
        };
        assert_eq!(of("John", 3, 16), ["Romans 5:8", "1 John 4:9", "Romans 8:32"]);
        assert_eq!(of("Psalms", 23, 1), ["Philippians 4:19", "John 10:11", "Isaiah 40:11"]);
        assert_eq!(of("Numbers", 7, 13), Vec::<String>::new(), "too few readers found any of these helpful");
    }

    #[test]
    fn none_is_from_the_verses_own_chapter_or_given_twice() {
        let c = corpus();
        for v in c.ids() {
            let chapter = |v| { let r = c.verse_ref(v); (r.book, r.chapter) };
            let mut chapters: Vec<_> = related_to(v).map(chapter).collect();
            chapters.push(chapter(v));
            let all = chapters.len();
            chapters.sort();
            chapters.dedup();
            assert_eq!(chapters.len(), all, "{:?}", c.verse_ref(v));
        }
    }
}
