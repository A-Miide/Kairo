//! Links for OBS's Browser Source (Room → Screens → Copy link for OBS). Each output can have a
//! view key, kept in `output-links.json` so a link pasted into OBS keeps working after a restart
//! (the page token is new every launch). A view key reads one output's page and nothing else: the
//! live socket (read-only, display messages only) and the pictures and media it shows. What a key
//! may reach is decided in one place, `view_access`, called from the auth guard (lib.rs `auth`).
//! The page's own files need no key (the guard lets them through for anyone on this computer).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use axum::extract::{Query, State};
use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};

use crate::Shared;

const FILE: &str = "output-links.json";
/// 32 random bytes, as hex.
const KEY_LEN: usize = 64;

/// What a request may do: set by the auth guard on every request it lets through.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Access {
    /// Kairo's own windows (the page token, or a server run without one).
    Full,
    /// A link for OBS: reads this output's page, nothing else.
    View(String),
}

/// The message types the output page draws (display.html `handleMessage`). A view socket is sent
/// these and nothing else: no transcripts, no meter, no settings.
pub(crate) const DISPLAY_MESSAGES: &[&str] = &[
    "action", "audio-output", "clear", "clear-layer", "detection", "layer-state", "look-update", "media", "media-control",
    "monitor-message", "output-transition", "overlays", "range-active", "range-end", "range-state", "timer-slide",
];

/// What a view key may read besides the page's own files: its pictures, videos and sounds, the
/// overlays, and the link check.
const VIEW_READS: &[&str] = &["/api/overlays", "/api/output-link/check"];
const VIEW_READ_PREFIXES: &[&str] = &["/api/overlays/file/", "/api/media/bin/file/", "/api/media/prepared/", "/api/pp-assets/", "/api/audio/file/"];

pub(crate) struct Links {
    path: PathBuf,
    keys: std::sync::Mutex<BTreeMap<String, String>>,
}

impl Links {
    pub(crate) fn open(dir: &Path) -> Links {
        let path = dir.join(FILE);
        let keys = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice::<BTreeMap<String, String>>(&b).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|(o, k)| valid_output(o) && valid_key(k))
            .collect();
        Links { path, keys: std::sync::Mutex::new(keys) }
    }

    /// The output a key belongs to. Every stored key is compared whole, so the time taken says
    /// nothing about how much of a guess was right.
    pub(crate) fn output_for(&self, key: &str) -> Option<String> {
        if !valid_key(key) {
            return None;
        }
        let keys = crate::util::lock(&self.keys);
        keys.iter().fold(None, |found, (o, k)| if crate::mcp::same_secret(k, key) { Some(o.clone()) } else { found })
    }

    /// The output's key, made the first time it is asked for.
    fn key_for(&self, output: &str) -> std::io::Result<String> {
        if let Some(k) = crate::util::lock(&self.keys).get(output) {
            return Ok(k.clone());
        }
        self.reset(output)
    }

    /// A new key for the output: links with the old one stop working.
    fn reset(&self, output: &str) -> std::io::Result<String> {
        let mut b = [0u8; KEY_LEN / 2];
        getrandom::fill(&mut b).map_err(|e| std::io::Error::other(e.to_string()))?;
        let key: String = b.iter().map(|x| format!("{x:02x}")).collect();
        let mut keys = crate::util::lock(&self.keys);
        let mut next = keys.clone();
        next.insert(output.to_string(), key.clone());
        let bytes = serde_json::to_vec_pretty(&next).map_err(std::io::Error::other)?;
        // Kept only once it is on disk: a key that would be gone after a restart is never handed out.
        crate::mcp::write_private(&self.path, &bytes)?;
        *keys = next;
        Ok(key)
    }
}

fn valid_key(k: &str) -> bool {
    k.len() == KEY_LEN && k.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Output ids are made by the page (app_outputs.js): "display-1", "monitor-…", "ndi-…".
fn valid_output(o: &str) -> bool {
    (1..=80).contains(&o.len()) && o.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Is it one of the church's outputs that draws the output page (a screen, a Monitor, NDI or
/// Syphon)? A removed output's link stops working with it.
async fn output_exists(app: &Shared, output: &str) -> bool {
    if output == "display-1" {
        return true;
    }
    for list in ["extraDisplays", "ndiOutputs", "syphonOutputs"] {
        if let Some(Value::Array(items)) = app.settings.get(list).await {
            if items.iter().any(|i| i["id"].as_str() == Some(output)) {
                return true;
            }
        }
    }
    false
}

/// Is this key still the output's, for an output that still exists? (A socket open with it
/// closes once it isn't.)
pub(crate) async fn still_valid(app: &Shared, key: &str, output: &str) -> bool {
    app.links.output_for(key).as_deref() == Some(output) && output_exists(app, output).await
}

/// The guard's rule for a request carrying `view=<key>`: reading its own output's page, socket
/// and media, or a refusal (401 for a key that isn't one, 403 for anything else it asks for).
pub(crate) async fn view_access(app: &Shared, key: &str, method: &Method, path: &str, query: &str, upgrade: bool) -> Result<Access, Response> {
    let Some(output) = app.links.output_for(key) else { return Err(link_gone()) };
    if !output_exists(app, &output).await {
        return Err(link_gone());
    }
    let reading = matches!(*method, Method::GET | Method::HEAD);
    let names_its_output = crate::query_param(query, "output").as_deref() == Some(output.as_str());
    let reachable = (path == "/" && upgrade)
        || (!upgrade && (VIEW_READS.contains(&path) || VIEW_READ_PREFIXES.iter().any(|p| path.starts_with(p)) || is_folder_file(path)));
    if reading && names_its_output && reachable {
        Ok(Access::View(output))
    } else {
        Err(crate::util::error(StatusCode::FORBIDDEN, "view_only", "This link only shows its output."))
    }
}

/// `/api/media/folders/{id}/file/{name}`: a picture or video in a media folder.
fn is_folder_file(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/media/folders/") else { return false };
    matches!(rest.split_once('/'), Some((id, tail)) if !id.is_empty() && tail.strip_prefix("file/").is_some_and(|n| !n.is_empty() && !n.contains('/')))
}

fn link_gone() -> Response {
    crate::util::error(StatusCode::UNAUTHORIZED, "link_reset", "This link was reset or its output removed. Copy a new link in Kairo.")
}

/// Is this a message the output page draws?
pub(crate) fn for_display(message: &str) -> bool {
    #[derive(serde::Deserialize)]
    struct Kind<'a> {
        #[serde(borrow, rename = "type")]
        kind: Option<&'a str>,
    }
    serde_json::from_str::<Kind>(message).ok().and_then(|k| k.kind).is_some_and(|k| DISPLAY_MESSAGES.contains(&k))
}

pub fn router() -> Router<Shared> {
    Router::new()
        .route("/api/output-link", get(link))
        .route("/api/output-link/reset", post(reset))
        .route("/api/output-link/check", get(check))
}

#[derive(serde::Deserialize)]
struct Which {
    output: Option<String>,
}

fn link_url(app: &Shared, output: &str, key: &str) -> String {
    format!("http://127.0.0.1:{}/display.html?output={output}&view={key}", app.cfg.port)
}

async fn known_output(app: &Shared, output: Option<&str>) -> Result<String, Response> {
    let Some(o) = output.filter(|o| valid_output(o)) else { return Err(crate::util::bad_request("output (an output id) required")) };
    if !output_exists(app, o).await {
        return Err(crate::util::not_found("No such output"));
    }
    Ok(o.to_string())
}

/// `GET ?output=<id>`: the output's link for OBS (its key is made the first time).
async fn link(State(app): State<Shared>, Query(q): Query<Which>) -> Response {
    let output = match known_output(&app, q.output.as_deref()).await {
        Ok(o) => o,
        Err(r) => return r,
    };
    match app.links.key_for(&output) {
        Ok(key) => Json(json!({ "output": output, "url": link_url(&app, &output, &key) })).into_response(),
        Err(e) => crate::util::internal(format!("The link couldn't be saved ({e})")),
    }
}

/// `{output}`: a new link for the output; the old one stops working.
async fn reset(State(app): State<Shared>, body: Option<Json<Value>>) -> Response {
    let b = crate::util::body_or_empty(body);
    let output = match known_output(&app, b["output"].as_str()).await {
        Ok(o) => o,
        Err(r) => return r,
    };
    match app.links.reset(&output) {
        Ok(key) => Json(json!({ "output": output, "url": link_url(&app, &output, &key) })).into_response(),
        Err(e) => crate::util::internal(format!("The link couldn't be saved ({e})")),
    }
}

/// The output page opened from a link asks first, so a reset link says so on screen instead of
/// trying to connect for ever.
async fn check(access: Option<axum::Extension<Access>>) -> Json<Value> {
    let output = match access.map(|axum::Extension(a)| a) {
        Some(Access::View(o)) => Value::String(o),
        _ => Value::Null,
    };
    Json(json!({ "ok": true, "output": output }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use serde_json::Map;
    use tower::ServiceExt as _;

    async fn test_app(tag: &str) -> Shared {
        let dir = crate::util::test_util::temp_dir(&format!("links-{tag}"));
        let ui = dir.join("ui");
        std::fs::create_dir_all(&ui).unwrap();
        std::fs::write(ui.join("display.html"), b"<!doctype html><title>out</title>").unwrap();
        let app = crate::util::test_util::app(&dir, ui);
        let outputs = json!([{ "id": "display-2", "name": "Stream" }, { "id": "monitor-a1", "name": "Monitor", "kind": "monitor" }]);
        app.settings.merge(Map::from_iter([("extraDisplays".to_string(), outputs)])).await;
        app
    }

    async fn send(app: &Shared, req: Request<Body>) -> (StatusCode, Value) {
        let res = crate::router(app).oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    fn get(uri: &str) -> Request<Body> {
        Request::get(uri).header("host", "127.0.0.1:7777").body(Body::empty()).unwrap()
    }

    fn with_token(mut req: Request<Body>) -> Request<Body> {
        req.headers_mut().insert("authorization", "Bearer page-token".parse().unwrap());
        req
    }

    fn post_json(uri: &str, body: Value) -> Request<Body> {
        Request::post(uri).header("host", "127.0.0.1:7777").header("content-type", "application/json").body(Body::from(body.to_string())).unwrap()
    }

    fn upgrade(uri: &str) -> Request<Body> {
        Request::get(uri)
            .header("host", "127.0.0.1:7777")
            .header("connection", "upgrade")
            .header("upgrade", "websocket")
            .header("sec-websocket-version", "13")
            .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
            .body(Body::empty())
            .unwrap()
    }

    /// The output's link from the page's own route, and its key.
    async fn link_for(app: &Shared, output: &str) -> (String, String) {
        let (s, b) = send(app, with_token(get(&format!("/api/output-link?output={output}")))).await;
        assert_eq!(s, StatusCode::OK, "{b}");
        let url = b["url"].as_str().unwrap().to_string();
        let key = crate::query_param(url.split_once('?').unwrap().1, "view").unwrap();
        (url, key)
    }

    #[tokio::test]
    async fn a_link_names_this_server_and_its_output_and_survives_a_restart() {
        let app = test_app("restart").await;
        let (url, key) = link_for(&app, "display-2").await;
        assert_eq!(url, format!("http://127.0.0.1:7777/display.html?output=display-2&view={key}"));
        assert!(valid_key(&key));
        assert_eq!(link_for(&app, "display-2").await.1, key, "asking again gives the same link");
        assert_eq!(Links::open(&app.cfg.app_data_dir).output_for(&key).as_deref(), Some("display-2"), "kept on disk");
        // Only Kairo's own windows can ask for a link.
        assert_eq!(send(&app, get("/api/output-link?output=display-2")).await.0, StatusCode::UNAUTHORIZED);
        assert_eq!(send(&app, with_token(get("/api/output-link?output=nope"))).await.0, StatusCode::NOT_FOUND);
        assert_eq!(send(&app, with_token(get("/api/output-link?output=a%20b"))).await.0, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn a_view_key_reads_its_output_and_nothing_else() {
        let app = test_app("reads").await;
        let (_, key) = link_for(&app, "display-2").await;
        let q = |path: &str| format!("{path}{}output=display-2&view={key}", if path.contains('?') { '&' } else { '?' });

        // Its socket, its overlays, the link check (the page's own files need no key).
        assert_eq!(send(&app, get(&q("/display.html"))).await.0, StatusCode::OK);
        let (s, b) = send(&app, get(&q("/api/output-link/check"))).await;
        assert_eq!((s, b["output"].as_str()), (StatusCode::OK, Some("display-2")));
        assert_eq!(send(&app, get(&q("/api/overlays"))).await.0, StatusCode::OK);
        // (A test request can't finish the handshake, so the socket answers as the page would:
        // what matters is that the guard let it past.)
        let passed = |s: StatusCode| s != StatusCode::UNAUTHORIZED && s != StatusCode::FORBIDDEN;
        assert!(passed(crate::router(&app).oneshot(upgrade(&q("/"))).await.unwrap().status()));
        // A media file is let through to its route (404: there is no such file in the test).
        assert_eq!(send(&app, get(&q("/api/media/bin/file/clip.mp4"))).await.0, StatusCode::NOT_FOUND);

        // No control or write route, whatever the method.
        for path in ["/api/settings", "/api/state-reports", "/api/output-link", "/api/media/bin", "/api/songs", "/api/inbox/x/file", "/api/report/preview"] {
            assert_eq!(send(&app, get(&q(path))).await.0, StatusCode::FORBIDDEN, "GET {path}");
        }
        for path in ["/api/service/send", "/api/service/clear-layer", "/api/settings", "/api/output-link/reset", "/api/debug-log", "/api/overlays/clear", "/api/media/folders/f1/file/a.png/rename"] {
            assert_eq!(send(&app, post_json(&q(path), json!({ "output": "display-2" }))).await.0, StatusCode::FORBIDDEN, "POST {path}");
        }
        let del = Request::delete(q("/api/media/bin/file/clip.mp4")).header("host", "127.0.0.1:7777").body(Body::empty()).unwrap();
        assert_eq!(send(&app, del).await.0, StatusCode::FORBIDDEN);

        // Not another output's socket or data.
        let other = format!("output=monitor-a1&view={key}");
        assert_eq!(send(&app, get(&format!("/api/output-link/check?{other}"))).await.0, StatusCode::FORBIDDEN);
        assert_eq!(crate::router(&app).oneshot(upgrade(&format!("/?{other}"))).await.unwrap().status(), StatusCode::FORBIDDEN);
        assert_eq!(send(&app, get(&format!("/api/overlays?view={key}"))).await.0, StatusCode::FORBIDDEN, "must name its output");

        // A key that isn't one, and the socket with no key at all.
        assert_eq!(send(&app, get(&format!("/api/overlays?output=display-2&view={}", "0".repeat(64)))).await.0, StatusCode::UNAUTHORIZED);
        assert_eq!(crate::router(&app).oneshot(upgrade("/?output=display-2")).await.unwrap().status(), StatusCode::UNAUTHORIZED);
        // The page token still opens the socket.
        assert!(passed(crate::router(&app).oneshot(upgrade("/?token=page-token")).await.unwrap().status()));
    }

    #[tokio::test]
    async fn a_reset_or_removed_output_ends_the_old_link() {
        let app = test_app("reset").await;
        let (_, old) = link_for(&app, "display-2").await;
        let (_, monitor) = link_for(&app, "monitor-a1").await;
        assert_eq!(send(&app, post_json("/api/output-link/reset", json!({ "output": "display-2" }))).await.0, StatusCode::UNAUTHORIZED, "only Kairo's windows reset");
        let (s, b) = send(&app, with_token(post_json("/api/output-link/reset", json!({ "output": "display-2" })))).await;
        assert_eq!(s, StatusCode::OK, "{b}");
        let new = crate::query_param(b["url"].as_str().unwrap().split_once('?').unwrap().1, "view").unwrap();
        assert_ne!(new, old);

        let check = |key: &str, output: &str| get(&format!("/api/output-link/check?output={output}&view={key}"));
        assert_eq!(send(&app, check(&old, "display-2")).await.0, StatusCode::UNAUTHORIZED);
        assert_eq!(crate::router(&app).oneshot(upgrade(&format!("/?output=display-2&view={old}"))).await.unwrap().status(), StatusCode::UNAUTHORIZED);
        assert_eq!(send(&app, check(&new, "display-2")).await.0, StatusCode::OK);
        assert!(!still_valid(&app, &old, "display-2").await, "an open socket with the old key closes");
        assert_eq!(send(&app, check(&monitor, "monitor-a1")).await.0, StatusCode::OK, "other outputs keep theirs");
        assert_eq!(Links::open(&app.cfg.app_data_dir).output_for(&old), None, "the old key is gone from disk too");

        // Removing the output ends its link.
        app.settings.merge(Map::from_iter([("extraDisplays".to_string(), json!([{ "id": "display-2", "name": "Stream" }]))])).await;
        assert_eq!(send(&app, check(&monitor, "monitor-a1")).await.0, StatusCode::UNAUTHORIZED);
    }

    #[test]
    fn a_view_socket_gets_only_what_the_output_page_draws() {
        assert!(for_display(r#"{"type":"detection","target":"viewer","verses":[]}"#));
        assert!(for_display(r#"{"verses":[],"type":"look-update"}"#));
        for other in [r#"{"type":"transcript","text":"…"}"#, r#"{"type":"audio-level","level":0.3}"#, r#"{"type":"settings"}"#, "not json", r#"{"no":"type"}"#] {
            assert!(!for_display(other), "{other}");
        }
    }

    /// Every message type the output page handles is one a view socket is sent: a new one added
    /// to display.html without adding it here would never reach OBS.
    #[test]
    fn the_display_list_matches_the_output_page() {
        let page = std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../src/display.html")).unwrap();
        let mut handled: Vec<&str> = page.split("msg.type === '").skip(1).filter_map(|s| s.split('\'').next()).collect();
        handled.sort_unstable();
        handled.dedup();
        let mut listed = DISPLAY_MESSAGES.to_vec();
        listed.sort_unstable();
        assert_eq!(handled, listed);
    }

    #[test]
    fn folder_files_are_recognised_exactly() {
        assert!(is_folder_file("/api/media/folders/f1/file/a.png"));
        for no in ["/api/media/folders/f1/items", "/api/media/folders/f1/file/a.png/rename", "/api/media/folders//file/a.png", "/api/media/folders/f1/file/"] {
            assert!(!is_folder_file(no), "{no}");
        }
    }
}
