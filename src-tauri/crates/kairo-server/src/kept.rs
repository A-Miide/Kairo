//! What the operator window keeps in its own storage that must outlast it: themes, the chosen
//! microphone and its level, and how each panel was left (`kept.json` in the app's data folder).
//!
//! The page's storage belongs to its address. When port 7777 is taken Kairo opens on another one, and the page
//! starts with nothing: every theme made in Theme Studio looked gone. The page still reads its own copy; this file
//! is the one that always holds, and src/kept.js keeps the two in step. Values are the page's strings, as stored.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use crate::Shared;

/// One save at a time: each reads the file, changes some keys and writes it back.
static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

const MAX_KEYS: usize = 200;
const MAX_KEY_LEN: usize = 80;

#[derive(Default, Serialize, Deserialize)]
struct Kept {
    /// Grows by one with every save, so a page can tell whether its own copy is behind.
    rev: u64,
    /// True while only a page that started with nothing has saved: a page that has been used wins over it.
    #[serde(default)]
    fresh: bool,
    values: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct Change {
    /// Keys to keep; null takes one away.
    values: BTreeMap<String, Option<String>>,
    #[serde(default)]
    fresh: bool,
}

pub fn router() -> Router<Shared> {
    Router::new().route("/api/kept", get(read).post(write).layer(axum::extract::DefaultBodyLimit::max(64 * 1024 * 1024)))
}

fn path(app: &Shared) -> PathBuf {
    app.cfg.app_data_dir.join("kept.json")
}

/// The file, or its backup when it is damaged (util::read_store); empty before the first save.
fn load(p: &Path) -> Kept {
    crate::util::read_store(p, |b| serde_json::from_slice(b).ok()).unwrap_or_default()
}

async fn read(State(app): State<Shared>) -> Response {
    let p = path(&app);
    match crate::util::blocking(move || load(&p)).await {
        Ok(kept) => Json(kept).into_response(),
        Err(e) => crate::util::internal(e),
    }
}

async fn write(State(app): State<Shared>, Json(change): Json<Change>) -> Response {
    if change.values.len() > MAX_KEYS || change.values.keys().any(|k| !k.starts_with("kairo") || k.len() > MAX_KEY_LEN) {
        return crate::util::bad_request("not a key Kairo keeps");
    }
    let p = path(&app);
    match crate::util::blocking(move || save(&p, change)).await {
        Ok(Ok(rev)) => Json(json!({ "ok": true, "rev": rev })).into_response(),
        Ok(Err(e)) => crate::util::error(StatusCode::INTERNAL_SERVER_ERROR, "write_failed", format!("Your themes and view settings couldn't be saved ({e})")),
        Err(e) => crate::util::internal(e),
    }
}

fn save(p: &Path, change: Change) -> std::io::Result<u64> {
    let _one = WRITING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut kept = load(p);
    for (key, value) in change.values {
        match value {
            Some(v) => kept.values.insert(key, v),
            None => kept.values.remove(&key),
        };
    }
    kept.fresh = change.fresh && (kept.rev == 0 || kept.fresh);
    kept.rev += 1;
    crate::util::write_atomic(p, &serde_json::to_vec(&kept)?)?;
    Ok(kept.rev)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn change(fresh: bool, values: &[(&str, Option<&str>)]) -> Change {
        Change { fresh, values: values.iter().map(|(k, v)| (k.to_string(), v.map(str::to_string))).collect() }
    }

    #[test]
    fn saves_merge_by_key_and_outlast_the_page() {
        let p = crate::util::test_util::temp_dir("kept").join("kept.json");
        assert_eq!(load(&p).rev, 0);
        assert_eq!(save(&p, change(false, &[("kairo-looks-v3", Some("[1]")), ("kairo-svc-view", Some("text"))])).unwrap(), 1);
        assert_eq!(save(&p, change(false, &[("kairo-svc-view", None), ("kairo-input-gain", Some("3"))])).unwrap(), 2);
        let kept = load(&p);
        assert_eq!(kept.values.get("kairo-looks-v3").map(String::as_str), Some("[1]"));
        assert_eq!(kept.values.get("kairo-input-gain").map(String::as_str), Some("3"));
        assert!(!kept.values.contains_key("kairo-svc-view"));
    }

    #[test]
    fn a_page_that_started_empty_never_marks_used_settings_as_fresh() {
        let p = crate::util::test_util::temp_dir("kept-fresh").join("kept.json");
        save(&p, change(true, &[("kairo-looks-v3", Some("[]"))])).unwrap();
        assert!(load(&p).fresh);
        save(&p, change(false, &[("kairo-looks-v3", Some("[1]"))])).unwrap();
        assert!(!load(&p).fresh);
        save(&p, change(true, &[("kairo-svc-view", Some("grid"))])).unwrap();
        assert!(!load(&p).fresh);
    }
}
