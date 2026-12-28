//! The playlists, kept in a file under the app's data folder (`playlists.json`).
//!
//! They lived only in the page's own storage, which WebView2 caps at a few megabytes: a 151-slide
//! ProPresenter deck with its pictures filled it, and every change after that was lost on restart
//! (church PC, 22 Nov 2026). The page still keeps a copy there when it fits; this file is the one that
//! always holds. The page sends each picture once (service.js packPlaylists), so a background used on
//! every slide is stored once.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::de::IgnoredAny;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::Shared;

/// One write at a time, and the revision each file last saved (read from the file on the first
/// write): two saves landing together can't interleave, and an older one can't land last.
static WRITING: std::sync::Mutex<Option<HashMap<PathBuf, f64>>> = std::sync::Mutex::new(None);

pub fn router() -> Router<Shared> {
    Router::new().route(
        "/api/playlists",
        get(read).put(write).layer(axum::extract::DefaultBodyLimit::max(400 * 1024 * 1024)),
    )
}

pub(crate) fn path(app: &Shared) -> PathBuf {
    app.cfg.app_data_dir.join("playlists.json")
}

/// The saved playlists as they were sent, or `{"none": true}` before the first save. A damaged
/// file is read from its backup (util::read_store).
async fn read(State(app): State<Shared>) -> Response {
    let p = path(&app);
    match crate::util::blocking(move || crate::util::read_store(&p, |b| head(b).ok().map(|_| b.to_vec()))).await {
        Ok(Some(bytes)) => ([(header::CONTENT_TYPE, "application/json")], bytes).into_response(),
        _ => Json(json!({ "none": true })).into_response(),
    }
}

/// Replaces the saved playlists. Only a JSON object with a `playlists` array is taken. With a
/// `revision` (a number that grows with each change, such as the time it was made), a save older
/// than the one stored is refused (409) instead of replacing it; a save without one is taken.
async fn write(State(app): State<Shared>, body: Bytes) -> Response {
    let p = path(&app);
    // Reading a big body through is real work: off the async runtime, with the save.
    match crate::util::blocking(move || head(&body).map(|h| save(&p, &body, h.revision))).await {
        Ok(Err(e)) => crate::util::bad_request(e),
        Ok(Ok(Ok(Saved::Done))) => Json(json!({ "ok": true })).into_response(),
        Ok(Ok(Ok(Saved::Stale(have)))) => crate::util::error_with(StatusCode::CONFLICT, "stale", "A newer copy of the playlists is already saved.", json!({ "revision": have })),
        Ok(Ok(Err(e))) => crate::util::error(StatusCode::INTERNAL_SERVER_ERROR, "write_failed", format!("The playlists couldn't be saved ({e})")),
        Err(e) => crate::util::internal(e),
    }
}

/// What is read of a playlists file: that it has a `playlists` array, and its revision. The
/// pictures inside are skipped over, never built in memory.
#[derive(Deserialize)]
struct Head {
    /// Must be an array; what's in it isn't read.
    #[serde(rename = "playlists")]
    _playlists: Vec<IgnoredAny>,
    #[serde(default)]
    revision: Option<f64>,
}

fn head(body: &[u8]) -> Result<Head, &'static str> {
    serde_json::from_slice(body).map_err(|e| if e.is_data() { "no playlists" } else { "not JSON" })
}

enum Saved {
    Done,
    /// Refused: the stored revision is newer.
    Stale(f64),
}

/// Written atomically with the last good file kept as `playlists.json.bak` (util::write_atomic).
fn save(p: &Path, body: &[u8], rev: Option<f64>) -> std::io::Result<Saved> {
    let mut writing = WRITING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let revisions = writing.get_or_insert_with(HashMap::new);
    if !revisions.contains_key(p) {
        if let Some(have) = crate::util::read_store(p, |b| head(b).ok()).and_then(|h| h.revision) {
            revisions.insert(p.to_path_buf(), have);
        }
    }
    let have = revisions.get(p).copied();
    if let (Some(new), Some(have)) = (rev, have) {
        if new < have {
            return Ok(Saved::Stale(have));
        }
    }
    crate::util::write_atomic(p, body)?;
    match rev {
        Some(r) => revisions.insert(p.to_path_buf(), r),
        None => revisions.remove(p),
    };
    Ok(Saved::Done)
}

/// Changes the saved playlists here rather than in the page: an assistant's additions (mcp.rs). Under
/// the same lock as the page's saves, read from the file as it is now, changed by `change`, and written
/// with a `revision` newer than any saved (so a page save made before the change is refused, 409) and a
/// newer `savedAt` (so a page starting later takes the file over its own copy). An error from `change`
/// leaves the file as it was. Refused before the page's first save: the page's own copy would then be
/// replaced by the file on its next start. The new revision. Blocking.
pub(crate) fn update<T>(p: &Path, max_size: u64, change: impl FnOnce(&mut serde_json::Value) -> Result<T, String>) -> Result<(T, u64), String> {
    let mut writing = WRITING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let revisions = writing.get_or_insert_with(HashMap::new);
    if std::fs::metadata(p).is_ok_and(|m| m.len() > max_size) {
        return Err("The playlists file is too big to change here. Make changes in Kairo.".into());
    }
    let mut doc = crate::util::read_store(p, |b| serde_json::from_slice::<serde_json::Value>(b).ok().filter(|v| v["playlists"].is_array()))
        .ok_or("No playlists are saved on this computer yet. Open Kairo once, then try again.")?;
    let out = change(&mut doc)?;
    let have = revisions.get(p).copied().or_else(|| doc["revision"].as_f64()).unwrap_or(0.0);
    let now = crate::util::epoch_ms();
    let revision = now.max(have.max(0.0) as u64 + 1);
    let saved_at = now.max(doc["savedAt"].as_u64().unwrap_or(0) + 1);
    // When the page last saved, kept through any number of additions: a page with a later edit of its own never got it saved.
    if doc["pageSavedAt"].is_null() {
        doc["pageSavedAt"] = json!(doc["savedAt"].as_u64().unwrap_or(0));
    }
    doc["revision"] = json!(revision);
    doc["savedAt"] = json!(saved_at);
    let bytes = serde_json::to_vec(&doc).map_err(|e| e.to_string())?;
    crate::util::write_atomic(p, &bytes).map_err(|e| format!("The playlists couldn't be saved ({e})"))?;
    revisions.insert(p.to_path_buf(), revision as f64);
    Ok((out, revision))
}

#[cfg(test)]
mod tests {
    use super::{head, save, Saved};

    fn temp(tag: &str) -> std::path::PathBuf {
        crate::util::test_util::temp_dir(&format!("playlists-{tag}")).join("playlists.json")
    }

    #[test]
    fn only_playlists_are_taken() {
        assert!(head(br#"{"playlists":[],"activePlaylistId":null}"#).is_ok());
        assert!(head(br#"{"items":[]}"#).is_err());
        assert!(head(b"not json").is_err());
        assert_eq!(head(br#"{"playlists":[{"a":1}],"revision":5}"#).unwrap().revision, Some(5.0));
    }

    #[test]
    fn a_save_keeps_the_last_good_file() {
        let p = temp("bak");
        assert!(matches!(save(&p, br#"{"playlists":[1]}"#, None).unwrap(), Saved::Done));
        assert!(matches!(save(&p, br#"{"playlists":[2]}"#, None).unwrap(), Saved::Done));
        assert_eq!(std::fs::read_to_string(&p).unwrap(), r#"{"playlists":[2]}"#);
        assert_eq!(std::fs::read_to_string(crate::util::backup_of(&p)).unwrap(), r#"{"playlists":[1]}"#);
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn an_older_save_landing_last_is_refused() {
        let p = temp("stale");
        assert!(matches!(save(&p, br#"{"playlists":[2],"revision":200}"#, Some(200.0)).unwrap(), Saved::Done));
        // The older request finishes after the newer one.
        assert!(matches!(save(&p, br#"{"playlists":[1],"revision":100}"#, Some(100.0)).unwrap(), Saved::Stale(h) if h == 200.0));
        assert!(std::fs::read_to_string(&p).unwrap().contains("[2]"));
        // A client that sends no revision is still taken (older pages).
        assert!(matches!(save(&p, br#"{"playlists":[3]}"#, None).unwrap(), Saved::Done));
        assert!(std::fs::read_to_string(&p).unwrap().contains("[3]"));
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn additions_keep_when_the_page_last_saved() {
        let p = temp("page-saved");
        let add = |doc: &mut serde_json::Value| -> Result<(), String> { doc["playlists"].as_array_mut().unwrap().push(1.into()); Ok(()) };
        let read = || serde_json::from_slice::<serde_json::Value>(&std::fs::read(&p).unwrap()).unwrap();
        crate::util::write_atomic(&p, br#"{"playlists":[],"savedAt":50}"#).unwrap();
        super::update(&p, 1000, add).unwrap();
        super::update(&p, 1000, add).unwrap();
        assert_eq!((read()["pageSavedAt"].as_u64(), read()["playlists"].as_array().unwrap().len()), (Some(50), 2));
        assert!(read()["savedAt"].as_u64() > Some(50));
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn the_stored_revision_is_read_from_the_file_after_a_restart() {
        let p = temp("restart");
        crate::util::write_atomic(&p, br#"{"playlists":[9],"revision":900}"#).unwrap();
        assert!(matches!(save(&p, br#"{"playlists":[1],"revision":100}"#, Some(100.0)).unwrap(), Saved::Stale(_)));
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }
}
