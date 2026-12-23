//! An AI assistant (Claude Desktop, Claude Code, any MCP client) preparing a service with Kairo on
//! this computer: songs, scripture, playlists and slide decks. Preparation only: no tool here puts
//! anything on screen, clears a screen, listens, changes outputs or settings, or deletes. The
//! operator reviews what was prepared and presents it in Kairo as usual. docs/MCP.md says how to
//! connect one.
//!
//! - `POST /mcp`: the Model Context Protocol over Streamable HTTP (JSON-RPC 2.0, one JSON answer per
//!   request; no event stream, so `GET` is 405). Off until the operator turns it on (setting
//!   `mcpEnabled`); then every request carries the assistant key (`Authorization: Bearer`), a key of its
//!   own kept in `mcp-key` in the app data folder (owner-only), never the page's per-run token.
//! - `kairo --mcp-stdio [--data-dir <dir>]`: the same over standard input and output, for assistants
//!   that start a command ([`stdio_main`]). It finds the server through `mcp-server.json` (the port,
//!   written at start) and the key file, and passes each message on.
//! - `/api/mcp`, `/api/mcp/key`, `/api/mcp/client-config`: Settings turns it on or off, makes a new key,
//!   and shows the client set-up to paste. The key itself is never sent to the page or logged.
//!
//! Playlists are the page's file (playlists.rs): additions go through the same lock, with a newer
//! `revision`, and the windows are told `{"type":"playlists-changed", ...}` so the page reads it again.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Map, Value};

use crate::Shared;

#[path = "mcp_live.rs"]
mod live;

/// The protocol versions this server speaks, newest first (modelcontextprotocol.io/specification).
const VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
/// Largest message an assistant may send.
const MAX_MESSAGE: usize = 1024 * 1024;
/// A playlists file bigger than this is not opened for an assistant's change (it is held whole in memory).
const MAX_PLAYLISTS_FILE: u64 = 100 * 1024 * 1024;
const KEY_FILE: &str = "mcp-key";
const SERVER_FILE: &str = "mcp-server.json";
/// Where Kairo keeps its data, by the app's identifier (tauri.conf.json), for a bridge started without `--data-dir`.
const APP_IDENTIFIER: &str = "com.kairo.scripture";
/// A picture the page packed once in the playlists file (service.js packPlaylists).
const MEDIA_REF: &str = "\u{0}kairo-media:";
/// Lines per slide of a song added to a playlist, the page's default (service.js DEFAULT_LINES_PER_SLIDE).
const LINES_PER_SLIDE: u64 = 2;
/// Verses one scripture addition may put in a playlist (each verse is its own item, one verse on screen).
const MAX_SCRIPTURE_ITEMS: usize = 40;

// ── Routes ──────────────────────────────────────────────────────────────────

/// `/mcp`, merged outside the page's token check: it checks the assistant key itself.
pub fn router() -> Router<Shared> {
    Router::new()
        .route("/mcp", post(endpoint).get(no_stream).delete(no_stream))
        .layer(axum::extract::DefaultBodyLimit::max(MAX_MESSAGE))
}

/// The routes Settings uses, behind the page's token like every other `/api` route.
pub fn ui_router() -> Router<Shared> {
    Router::new()
        .route("/api/mcp", get(status).post(set_enabled))
        .route("/api/mcp/key", post(new_key))
        .route("/api/mcp/client-config", get(client_config))
}

/// Records where the server listens, for the stdio bridge. Only the port and process: no secret.
pub fn announce(cfg: &crate::Config) {
    let body = json!({ "port": cfg.port, "pid": std::process::id() }).to_string();
    if let Err(e) = write_private(&cfg.app_data_dir.join(SERVER_FILE), body.as_bytes()) {
        eprintln!("[MCP] Couldn't record the server's port ({e}); assistants started as a command won't find Kairo.");
    }
}

async fn enabled(app: &Shared) -> bool {
    app.settings.bool("mcpEnabled").await == Some(true)
}

/// An assistant that last said hello: what it called itself and when it was last heard from.
#[derive(Clone)]
struct Client {
    name: String,
    version: String,
    at: u64,
}

static CLIENTS: Mutex<Vec<Client>> = Mutex::new(Vec::new());
static LAST_REQUEST: AtomicU64 = AtomicU64::new(0);

fn remember_client(name: &str, version: &str) {
    let mut c = crate::util::lock(&CLIENTS);
    c.retain(|x| !(x.name == name && x.version == version));
    c.push(Client { name: name.chars().take(80).collect(), version: version.chars().take(40).collect(), at: crate::util::epoch_ms() });
    let extra = c.len().saturating_sub(8);
    c.drain(..extra);
}

async fn status(State(app): State<Shared>) -> Json<Value> {
    Json(status_json(&app).await)
}

async fn status_json(app: &Shared) -> Value {
    let clients: Vec<Value> = crate::util::lock(&CLIENTS).iter().rev().map(|c| json!({ "name": c.name, "version": c.version, "connectedAt": c.at })).collect();
    let last = LAST_REQUEST.load(Ordering::Relaxed);
    json!({
        "enabled": enabled(app).await,
        "port": app.cfg.port,
        "hasKey": read_key(&app.cfg.app_data_dir).is_some(),
        "clients": clients,
        "lastRequestAt": if last == 0 { Value::Null } else { json!(last) },
        "access": live::access(app).await.as_str(),
    })
}

/// `{enabled: bool}` turns assistant access on (making the key the first time) or off; `{access}` (prepare, suggest or
/// control) sets what an assistant may do. Either or both.
async fn set_enabled(State(app): State<Shared>, body: Option<Json<Value>>) -> Response {
    let b = body.map(|Json(b)| b).unwrap_or(Value::Null);
    let access = match b.get("access").filter(|v| !v.is_null()) {
        None => None,
        Some(v) => match v.as_str().filter(|a| ["prepare", "suggest", "control"].contains(a)) {
            Some(a) => Some(a.to_string()),
            None => return crate::util::bad_request("access must be prepare, suggest or control"),
        },
    };
    if let Some(a) = access {
        let (_, err) = app.settings.merge(Map::from_iter([("mcpAccess".to_string(), json!(a))])).await;
        if let Some(e) = err {
            return crate::util::internal(format!("The setting couldn't be saved ({e})"));
        }
    }
    let Some(on) = b["enabled"].as_bool() else {
        if b.get("access").is_some() {
            return Json(status_json(&app).await).into_response();
        }
        return crate::util::bad_request("enabled (true or false) required");
    };
    if on && read_key(&app.cfg.app_data_dir).is_none() {
        if let Err(e) = make_key(&app.cfg.app_data_dir) {
            return crate::util::internal(format!("The assistant key couldn't be saved ({e})"));
        }
    }
    let (_, err) = app.settings.merge(Map::from_iter([("mcpEnabled".to_string(), json!(on))])).await;
    if let Some(e) = err {
        return crate::util::internal(format!("The setting couldn't be saved ({e})"));
    }
    Json(status_json(&app).await).into_response()
}

/// A new assistant key: the old one stops working at once. Assistants started as a command read the
/// new one by themselves; one given the key by hand needs it again.
async fn new_key(State(app): State<Shared>) -> Response {
    match make_key(&app.cfg.app_data_dir) {
        Ok(()) => Json(status_json(&app).await).into_response(),
        Err(e) => crate::util::internal(format!("The assistant key couldn't be saved ({e})")),
    }
}

/// What to paste into an assistant's settings: the command that starts the bridge. No key in it.
async fn client_config(State(app): State<Shared>) -> Response {
    let exe = match std::env::current_exe() {
        Ok(p) => p.to_string_lossy().into_owned(),
        Err(e) => return crate::util::internal(format!("Kairo couldn't tell where it is installed ({e})")),
    };
    let dir = app.cfg.app_data_dir.to_string_lossy().into_owned();
    let args = json!(["--mcp-stdio", "--data-dir", dir]);
    let quote = |s: &str| format!("\"{}\"", s.replace('"', "\\\""));
    Json(json!({
        "claudeDesktop": { "mcpServers": { "kairo": { "command": exe, "args": args } } },
        "claudeCodeCommand": format!("claude mcp add kairo -- {} --mcp-stdio --data-dir {}", quote(&exe), quote(&dir)),
    }))
    .into_response()
}

// ── The key ─────────────────────────────────────────────────────────────────

fn read_key(dir: &Path) -> Option<String> {
    let k = std::fs::read_to_string(dir.join(KEY_FILE)).ok()?;
    let k = k.trim();
    (k.len() >= 32).then(|| k.to_string())
}

fn make_key(dir: &Path) -> std::io::Result<()> {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).map_err(|e| std::io::Error::other(e.to_string()))?;
    let key: String = b.iter().map(|x| format!("{x:02x}")).collect();
    write_private(&dir.join(KEY_FILE), key.as_bytes())
}

/// Written whole (a temporary file renamed into place), readable by this user only on macOS and
/// Linux. On Windows the app data folder is already the user's own.
pub(crate) fn write_private(path: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write as _;
    let dir = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir)?;
    let tmp = path.with_file_name(format!(".{}.tmp-{}", path.file_name().and_then(|n| n.to_str()).unwrap_or("file"), crate::util::random_hex(4)));
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        o.mode(0o600);
    }
    let written = o.open(&tmp).and_then(|mut f| {
        f.write_all(data)?;
        f.sync_all()
    });
    if let Err(e) = written.and_then(|()| std::fs::rename(&tmp, path)) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(())
}

/// The same length and bytes, compared without stopping at the first difference.
pub(crate) fn same_secret(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// ── The endpoint ────────────────────────────────────────────────────────────

/// A browser page may never call `/mcp`; an assistant sends no `Origin`, or this computer's.
fn origin_allowed(headers: &HeaderMap) -> bool {
    let Some(o) = headers.get(header::ORIGIN) else { return true };
    let Ok(o) = o.to_str() else { return false };
    let Some(rest) = o.strip_prefix("http://").or_else(|| o.strip_prefix("https://")) else { return false };
    crate::is_local_host(rest.split('/').next().unwrap_or(""))
}

fn rpc_error_body(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

async fn no_stream(headers: HeaderMap) -> Response {
    if !origin_allowed(&headers) {
        return crate::util::error(StatusCode::FORBIDDEN, "forbidden_origin", "Web pages can't reach Kairo's assistant connection.");
    }
    let body = json!({ "error": "method_not_allowed", "message": "Kairo answers each assistant message directly; there is no event stream." });
    (StatusCode::METHOD_NOT_ALLOWED, [(header::ALLOW, "POST")], Json(body)).into_response()
}

async fn endpoint(State(app): State<Shared>, headers: HeaderMap, body: Bytes) -> Response {
    if !origin_allowed(&headers) {
        return crate::util::error(StatusCode::FORBIDDEN, "forbidden_origin", "Web pages can't reach Kairo's assistant connection.");
    }
    if !enabled(&app).await {
        return crate::util::error(StatusCode::FORBIDDEN, "mcp_disabled", "Assistant access is off. Turn it on in Kairo's Settings to let an assistant prepare services.");
    }
    let given = headers.get(header::AUTHORIZATION).and_then(|h| h.to_str().ok()).and_then(|h| h.strip_prefix("Bearer ")).map(str::trim);
    let key = read_key(&app.cfg.app_data_dir);
    if !matches!((given, key.as_deref()), (Some(g), Some(k)) if same_secret(g, k)) {
        return crate::util::error(StatusCode::UNAUTHORIZED, "unauthorized", "This connection needs Kairo's assistant key.");
    }
    if let Some(v) = headers.get("mcp-protocol-version") {
        if !v.to_str().is_ok_and(|v| VERSIONS.contains(&v)) {
            return (StatusCode::BAD_REQUEST, Json(rpc_error_body(Value::Null, -32600, "Unsupported MCP-Protocol-Version"))).into_response();
        }
    }
    LAST_REQUEST.store(crate::util::epoch_ms(), Ordering::Relaxed);
    let msg: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(_) => return (StatusCode::BAD_REQUEST, Json(rpc_error_body(Value::Null, -32700, "Parse error"))).into_response(),
    };
    if !msg.is_object() || msg["jsonrpc"] != "2.0" {
        let why = if msg.is_array() { "Batches aren't accepted: send one message per request" } else { "Not a JSON-RPC 2.0 message" };
        return (StatusCode::BAD_REQUEST, Json(rpc_error_body(Value::Null, -32600, why))).into_response();
    }
    let Some(method) = msg["method"].as_str() else {
        // A response to us (we never ask anything): taken and ignored.
        return StatusCode::ACCEPTED.into_response();
    };
    let Some(id) = msg.get("id").cloned().filter(|i| i.is_string() || i.is_number()) else {
        // A notification (notifications/initialized, cancelled): nothing to answer.
        return StatusCode::ACCEPTED.into_response();
    };
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let answer = match method {
        "initialize" => Ok(initialize(&params)),
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools().into_iter().chain(live::tools()).collect::<Vec<_>>() })),
        "tools/call" => call(&app, &params).await,
        _ => Err((-32601, format!("Method not found: {method}"))),
    };
    let body = match answer {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err((code, message)) => rpc_error_body(id, code, &message),
    };
    Json(body).into_response()
}

fn initialize(params: &Value) -> Value {
    let asked = params["protocolVersion"].as_str().unwrap_or("");
    let version = VERSIONS.iter().find(|v| **v == asked).copied().unwrap_or(VERSIONS[0]);
    let info = &params["clientInfo"];
    remember_client(info["name"].as_str().unwrap_or("assistant"), info["version"].as_str().unwrap_or(""));
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": { "listChanged": false } },
        "serverInfo": { "name": "kairo", "title": "Kairo", "version": env!("CARGO_PKG_VERSION") },
        "instructions": "Kairo is a church presentation app. Its tools prepare services (find and add songs, look scripture up \
            in the church's translation, build playlists, turn sermon outlines into slide decks) and, as far as the operator \
            allows in Settings, follow and help run a service: read what is live and what was just said, offer verses, put \
            scripture and playlist items on screen, call lights and cues, set the mood and message the stage. A tool beyond \
            the access given says so; tell the person, don't retry. During a service, read get_live_state first, prefer \
            offering to showing when unsure, and never undo what the operator just did. Add to playlists rather than \
            recreating them, and look scripture up rather than writing verse text yourself.",
    })
}

async fn call(app: &Shared, params: &Value) -> Result<Value, (i64, String)> {
    let Some(name) = params["name"].as_str() else { return Err((-32602, "tools/call needs a tool name".into())) };
    let args = params.get("arguments").cloned().unwrap_or(Value::Null);
    let Some(need) = live::needs(name) else { return Err((-32602, format!("Unknown tool: {name}"))) };
    let have = live::access(app).await;
    if need > have {
        return Ok(json!({ "content": [{ "type": "text", "text": live::refusal(name, need, have) }], "isError": true }));
    }
    let outcome = if let Some(done) = live::call(app, name, &args).await { done } else { match name {
        "search_songs" => search_songs(app, &args).await,
        "get_song" => get_song(app, &args).await,
        "add_song" => add_song(app, &args).await,
        "search_bible" => search_bible(app, &args).await,
        "get_passage" => get_passage(app, &args).await,
        "list_bible_translations" => list_translations(app, &args),
        "list_playlists" => list_playlists(app, &args).await,
        "get_playlist" => get_playlist(app, &args).await,
        "create_playlist" => create_playlist(app, &args).await,
        "add_to_playlist" => add_to_playlist(app, &args).await,
        "create_slides_deck" => create_slides_deck(app, &args).await,
        _ => return Err((-32602, format!("Unknown tool: {name}"))),
    } };
    Ok(match outcome {
        Ok(v) => json!({
            "content": [{ "type": "text", "text": serde_json::to_string_pretty(&v).unwrap_or_default() }],
            "structuredContent": v,
            "isError": false,
        }),
        // A tool that can't do what was asked says why, for the assistant to correct itself.
        Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
    })
}

// ── Tool list ───────────────────────────────────────────────────────────────

fn tool(name: &str, title: &str, description: &str, read_only: bool, properties: Value, required: &[&str]) -> Value {
    json!({
        "name": name,
        "title": title,
        "description": description,
        "inputSchema": { "type": "object", "properties": properties, "required": required, "additionalProperties": false },
        "annotations": { "title": title, "readOnlyHint": read_only, "destructiveHint": false, "idempotentHint": read_only, "openWorldHint": false },
    })
}

fn translation_prop() -> Value {
    json!({ "type": "string", "pattern": "^[A-Za-z0-9_-]{1,24}$", "description": "A translation code from list_bible_translations (\"KJV\", \"BSB\", the church's own). Leave out for the church's chosen translation and language." })
}

fn slides_prop() -> Value {
    json!({
        "type": "array", "minItems": 1, "maxItems": 200,
        "description": "The slides in order. A slide with a scripture is followed by the verse, looked up in the church's translation, one verse per slide.",
        "items": {
            "type": "object",
            "properties": {
                "title": { "type": "string", "maxLength": 200, "description": "A short label for the slide (\"Point 1\")." },
                "body": { "type": "string", "minLength": 1, "maxLength": 2000, "description": "The words on the slide. New lines are kept." },
                "scripture": { "type": "string", "maxLength": 100, "description": "A Bible reference for this point (\"Romans 8:28\", \"John 3:16-18\")." }
            },
            "required": ["body"], "additionalProperties": false
        }
    })
}

fn tools() -> Vec<Value> {
    vec![
        tool("search_songs", "Search songs",
            "Finds songs in the church's song library and Kairo's hymn bank by title, author or words. An empty query lists them. Returns ids for get_song and add_to_playlist.",
            true, json!({
                "query": { "type": "string", "maxLength": 200, "description": "Words from the title, author or lyrics." },
                "limit": { "type": "integer", "minimum": 1, "maximum": 50, "description": "At most this many results (default 20)." }
            }), &[]),
        tool("get_song", "Get a song", "A song's full lyrics by section, by its id from search_songs.",
            true, json!({ "id": { "type": "string", "minLength": 1, "maxLength": 100 } }), &["id"]),
        tool("add_song", "Add a song to the library",
            "Saves a new song to the church's song library (not to a playlist; use add_to_playlist after). Give its sections in singing order. A song with the same title and words already there is returned instead of added twice. Only add lyrics the church may use.",
            false, json!({
                "title": { "type": "string", "minLength": 1, "maxLength": 200 },
                "sections": {
                    "type": "array", "minItems": 1, "maxItems": 100,
                    "items": {
                        "type": "object",
                        "properties": {
                            "label": { "type": "string", "maxLength": 60, "description": "\"Verse 1\", \"Chorus\", \"Bridge\"." },
                            "lines": { "type": "array", "minItems": 1, "maxItems": 60, "items": { "type": "string", "maxLength": 300 } }
                        },
                        "required": ["lines"], "additionalProperties": false
                    }
                },
                "author": { "type": "string", "maxLength": 200 },
                "copyright": { "type": "string", "maxLength": 300, "description": "The copyright line (\"© 2004 sixsteps Music\", a CCLI number)." },
                "category": { "type": "string", "enum": ["worship", "praise", "hymn"] }
            }), &["title", "sections"]),
        tool("search_bible", "Search the Bible",
            "A reference (\"John 3:16\", \"rom 8 28-30\", \"Psalm 23\") gives those verses; other words find verses that contain them. Verse text is in the church's translation unless one is named.",
            true, json!({
                "query": { "type": "string", "minLength": 1, "maxLength": 300 },
                "translation": translation_prop(),
                "limit": { "type": "integer", "minimum": 1, "maximum": 50, "description": "At most this many verses for a word search (default 10)." }
            }), &["query"]),
        tool("get_passage", "Get a passage", "The verses of one reference (a verse, a range or a whole chapter), in order.",
            true, json!({ "reference": { "type": "string", "minLength": 1, "maxLength": 100 }, "translation": translation_prop() }), &["reference"]),
        tool("list_bible_translations", "List Bible translations", "The translations on this computer and the church's chosen one.",
            true, json!({}), &[]),
        tool("list_playlists", "List playlists", "Every playlist (service) in Kairo, with its id and how many items it has.",
            true, json!({}), &[]),
        tool("get_playlist", "Get a playlist", "A playlist's items in order: songs, scripture and slide decks, with their words in short.",
            true, json!({ "playlistId": { "type": "string", "minLength": 1, "maxLength": 100 } }), &["playlistId"]),
        tool("create_playlist", "Create a playlist", "Makes a new, empty playlist (a service) at the end of the list. Returns its id.",
            false, json!({ "name": { "type": "string", "minLength": 1, "maxLength": 120, "description": "\"Sunday 30 November\"" } }), &["name"]),
        tool("add_to_playlist", "Add to a playlist",
            "Adds one thing at the end of a playlist: a song (songId from search_songs), scripture (a reference; each verse becomes its own item, at most 40), or a copy of a slide deck already in a playlist (itemId from get_playlist). Nothing already there changes.",
            false, json!({
                "playlistId": { "type": "string", "minLength": 1, "maxLength": 100 },
                "item": {
                    "type": "object",
                    "properties": {
                        "kind": { "type": "string", "enum": ["song", "scripture", "deck"] },
                        "songId": { "type": "string", "maxLength": 100, "description": "For kind song." },
                        "reference": { "type": "string", "maxLength": 100, "description": "For kind scripture." },
                        "translation": translation_prop(),
                        "itemId": { "type": "string", "maxLength": 100, "description": "For kind deck: a slides item's id." }
                    },
                    "required": ["kind"], "additionalProperties": false
                }
            }), &["playlistId", "item"]),
        tool("create_slides_deck", "Create a slide deck",
            "Turns a sermon outline into a slide deck at the end of a playlist: one slide per point, each scripture's verses after its point. The operator picks the look in Kairo.",
            false, json!({
                "playlistId": { "type": "string", "minLength": 1, "maxLength": 100 },
                "title": { "type": "string", "minLength": 1, "maxLength": 200 },
                "slides": slides_prop(),
                "translation": translation_prop()
            }), &["playlistId", "title", "slides"]),
    ]
}

// ── Reading arguments ───────────────────────────────────────────────────────

/// A tool's arguments: an object with only the names its schema lists.
struct Args<'a>(&'a Map<String, Value>);

static EMPTY: std::sync::LazyLock<Map<String, Value>> = std::sync::LazyLock::new(Map::new);

impl<'a> Args<'a> {
    fn new(v: &'a Value, allowed: &[&str], what: &str) -> Result<Args<'a>, String> {
        let map = match v {
            Value::Null => &*EMPTY,
            Value::Object(m) => m,
            _ => return Err(format!("{what} must be an object.")),
        };
        if let Some(k) = map.keys().find(|k| !allowed.contains(&k.as_str())) {
            return Err(format!("Unknown argument \"{k}\" in {what}. Allowed: {}.", allowed.join(", ")));
        }
        Ok(Args(map))
    }

    fn text(&self, key: &str, max: usize, lines: bool) -> Result<Option<String>, String> {
        match self.0.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(s)) => clean(s, max, lines).map(|s| Some(s).filter(|s| !s.is_empty())).map_err(|e| format!("\"{key}\" {e}")),
            Some(_) => Err(format!("\"{key}\" must be a string.")),
        }
    }

    fn required(&self, key: &str, max: usize, lines: bool) -> Result<String, String> {
        self.text(key, max, lines)?.ok_or_else(|| format!("\"{key}\" is required."))
    }

    fn count(&self, key: &str, default: usize, max: usize) -> Result<usize, String> {
        match self.0.get(key) {
            None | Some(Value::Null) => Ok(default),
            Some(v) => v.as_u64().filter(|n| (1..=max as u64).contains(n)).map(|n| n as usize).ok_or_else(|| format!("\"{key}\" must be a whole number from 1 to {max}.")),
        }
    }

    fn list(&self, key: &str, max: usize) -> Result<&'a Vec<Value>, String> {
        match self.0.get(key) {
            Some(Value::Array(a)) if !a.is_empty() && a.len() <= max => Ok(a),
            Some(Value::Array(_)) => Err(format!("\"{key}\" must have from 1 to {max} entries.")),
            None | Some(Value::Null) => Err(format!("\"{key}\" is required.")),
            Some(_) => Err(format!("\"{key}\" must be an array.")),
        }
    }
}

/// Text as it may be stored: trimmed, Windows line ends made plain, no control characters (new lines
/// and tabs only where `lines`), at most `max` characters.
fn clean(s: &str, max: usize, lines: bool) -> Result<String, String> {
    let s = s.replace("\r\n", "\n").replace('\r', "\n");
    let s = s.trim();
    if s.chars().count() > max {
        return Err(format!("is longer than {max} characters."));
    }
    if s.chars().any(|c| c.is_control() && !(lines && (c == '\n' || c == '\t'))) {
        return Err(if lines { "has control characters.".into() } else { "must be one line, without control characters.".into() });
    }
    Ok(s.to_string())
}

// ── Songs ───────────────────────────────────────────────────────────────────

/// The hymn bank that ships with Kairo (`src/hymn-bank.json`, the page's loadHymnBank), read once.
static BANK: Mutex<Option<(PathBuf, Arc<Vec<Value>>)>> = Mutex::new(None);

fn bank(ui_dir: &Path) -> Arc<Vec<Value>> {
    let path = ui_dir.join("hymn-bank.json");
    let mut held = crate::util::lock(&BANK);
    if let Some((p, b)) = held.as_ref() {
        if *p == path {
            return b.clone();
        }
    }
    let songs: Vec<Value> = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice::<Vec<Value>>(&b).ok()).unwrap_or_default();
    let songs: Vec<Value> = songs
        .into_iter()
        .filter(|h| h["id"].is_string() && h["blocks"].as_array().is_some_and(|b| !b.is_empty()))
        .map(|mut h| {
            if let Some(blocks) = h["blocks"].as_array_mut() {
                for b in blocks {
                    let lines: Vec<Value> = b["lines"].as_array().into_iter().flatten().map(|l| json!(clean_bank_line(l.as_str().unwrap_or("")))).collect();
                    b["lines"] = Value::Array(lines);
                }
            }
            h
        })
        .collect();
    let songs = Arc::new(songs);
    *held = Some((path, songs.clone()));
    songs
}

/// The bank's lyrics read clean, as the page shows them (hymns.js cleanBankLine).
fn clean_bank_line(line: &str) -> String {
    static RUN_TOGETHER: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"([a-z]{3})([A-Z][a-z])").expect("pattern"));
    static STAR: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"\*\s*").expect("pattern"));
    let s = STAR.replace_all(line, "").replace('\u{FFFD}', "\u{2019}");
    let s = RUN_TOGETHER.replace_all(&s, "$1 $2");
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Lower case, letters, digits and spaces only (hymns.js searchHymns).
fn fold(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric() || c.is_whitespace()).collect()
}

fn song_lines(s: &Value) -> impl Iterator<Item = &str> {
    s["blocks"].as_array().into_iter().flatten().flat_map(|b| b["lines"].as_array().into_iter().flatten()).filter_map(Value::as_str)
}

/// Every song an assistant can find: the church's library first, then the bank. (source, song)
fn all_songs(app: &Shared) -> Vec<(&'static str, Value)> {
    let library = app.songs.list();
    let bank = bank(&app.cfg.ui_dir);
    let mut out: Vec<(&'static str, Value)> = library.into_iter().map(|s| ("library", s)).collect();
    for h in bank.iter() {
        if !out.iter().any(|(_, s)| s["id"] == h["id"]) {
            out.push(("bank", h.clone()));
        }
    }
    out
}

fn find_song(app: &Shared, id: &str) -> Option<(&'static str, Value)> {
    all_songs(app).into_iter().find(|(_, s)| s["id"] == id)
}

async fn search_songs(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["query", "limit"], "the arguments")?;
    let q = fold(&a.text("query", 200, false)?.unwrap_or_default());
    let q = q.trim();
    let limit = a.count("limit", 20, 50)?;
    let app2 = app.clone();
    let songs = crate::util::blocking(move || all_songs(&app2)).await?;
    let matches = |s: &Value| {
        let hay = [s["title"].as_str().unwrap_or(""), s["author"].as_str().unwrap_or("")].into_iter().chain(song_lines(s)).collect::<Vec<_>>().join(" ");
        fold(&hay).contains(q)
    };
    let found: Vec<&(&str, Value)> = songs.iter().filter(|(_, s)| q.is_empty() || matches(s)).collect();
    let results: Vec<Value> = found
        .iter()
        .take(limit)
        .map(|(source, s)| json!({
            "id": s["id"], "source": source, "title": s["title"], "author": s["author"],
            "sections": s["blocks"].as_array().map_or(0, Vec::len),
            "firstLine": song_lines(s).next().unwrap_or(""),
        }))
        .collect();
    Ok(json!({ "total": found.len(), "songs": results }))
}

async fn get_song(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["id"], "the arguments")?;
    let id = a.required("id", 100, false)?;
    let app2 = app.clone();
    let (source, s) = crate::util::blocking(move || find_song(&app2, &id)).await?.ok_or("No song has that id. Use search_songs to find one.")?;
    let sections: Vec<Value> = s["blocks"].as_array().into_iter().flatten().map(|b| json!({ "label": b["label"], "lines": b["lines"] })).collect();
    let mut out = json!({ "id": s["id"], "source": source, "title": s["title"], "author": s["author"], "year": s["year"], "sections": sections });
    for k in ["copyright", "category"] {
        if s[k].is_string() {
            out[k] = s[k].clone();
        }
    }
    Ok(out)
}

async fn add_song(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["title", "sections", "author", "copyright", "category"], "the arguments")?;
    let title = a.required("title", 200, false)?;
    let author = a.text("author", 200, false)?.unwrap_or_default();
    let copyright = a.text("copyright", 300, false)?;
    let category = a.text("category", 20, false)?;
    if let Some(c) = &category {
        if !crate::library::SONG_CATEGORIES.contains(&c.as_str()) {
            return Err(format!("\"category\" must be one of {}.", crate::library::SONG_CATEGORIES.join(", ")));
        }
    }
    let mut blocks = Vec::new();
    for (i, sec) in a.list("sections", 100)?.iter().enumerate() {
        let what = format!("sections[{i}]");
        let s = Args::new(sec, &["label", "lines"], &what)?;
        let label = s.text("label", 60, false).map_err(|e| format!("{what}: {e}"))?.unwrap_or_else(|| format!("Verse {}", i + 1));
        let mut lines = Vec::new();
        for (j, l) in s.list("lines", 60).map_err(|e| format!("{what}: {e}"))?.iter().enumerate() {
            let l = l.as_str().ok_or_else(|| format!("{what}.lines[{j}] must be a string."))?;
            let l = clean(l, 300, false).map_err(|e| format!("{what}.lines[{j}] {e}"))?;
            if !l.is_empty() {
                lines.push(l);
            }
        }
        if lines.is_empty() {
            return Err(format!("{what} has no words."));
        }
        blocks.push(json!({ "label": label, "lines": lines }));
    }
    let words = |b: &[Value]| b.iter().map(|x| x["lines"].as_array().into_iter().flatten().filter_map(Value::as_str).collect::<Vec<_>>().join("\n")).collect::<Vec<_>>().join("\n\n");
    let mine = words(&blocks);
    // The same song twice isn't added again (service.js inLibraryAlready).
    if let Some(have) = app.songs.list().into_iter().find(|s| {
        s["title"].as_str().unwrap_or("").trim().eq_ignore_ascii_case(&title) && words(s["blocks"].as_array().map_or(&[][..], Vec::as_slice)) == mine
    }) {
        return Ok(json!({ "id": have["id"], "title": have["title"], "added": false, "note": "This song is already in the library." }));
    }
    let mut record = json!({ "title": title, "author": author, "category": category, "blocks": blocks });
    if let Some(c) = copyright {
        record["copyright"] = json!(c);
    }
    let app2 = app.clone();
    let song = crate::util::blocking(move || app2.songs.add(&record)).await?;
    app.hub.broadcast(json!({ "type": "songs-changed", "by": "assistant", "songId": song["id"] }));
    Ok(json!({ "id": song["id"], "title": song["title"], "sections": song["blocks"].as_array().map_or(0, Vec::len), "added": true }))
}

// ── Scripture ───────────────────────────────────────────────────────────────

fn bible(app: &Shared) -> Result<Arc<crate::bible::Bible>, String> {
    app.bible.get().cloned().ok_or_else(|| "Kairo's Bible is still loading. Try again in a few seconds.".to_string())
}

fn valid_code(code: &str) -> bool {
    (1..=24).contains(&code.len()) && code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The wording verses are given in: the one asked for (checked to be on this computer), else the
/// church's translation and service language, as the page shows them.
fn wording(app: &Shared, bible: &crate::bible::Bible, asked: Option<String>) -> Result<(String, Option<String>), String> {
    let Some(code) = asked.map(|c| c.to_uppercase()) else {
        let p = app.presentation.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
        return Ok((p.translation.to_uppercase(), Some(p.language)));
    };
    if !valid_code(&code) {
        return Err("\"translation\" must be a code such as KJV (letters, digits, - and _).".into());
    }
    let here = code == "KJV" || bible.translation_path(&code).is_file() || crate::api_bible::connected(&app.cfg.app_data_dir, &code).is_some();
    if !here {
        return Err(format!("The translation {code} isn't on this computer. Use list_bible_translations."));
    }
    Ok((code, None))
}

fn in_wording(bible: &crate::bible::Bible, verses: &mut [Value], (code, lang): &(String, Option<String>)) {
    bible.apply_translation(verses, code);
    if let Some(l) = lang {
        bible.apply_language(verses, l);
    }
    for v in verses.iter_mut() {
        if let Some(o) = v.as_object_mut() {
            o.remove("similarity");
            o.remove("method");
        }
    }
}

/// The verses of a reference, in the wording; `None` when the text isn't a reference.
fn passage(bible: &crate::bible::Bible, reference: &str, max: usize) -> Option<(Vec<Value>, usize)> {
    let c = crate::routes::typed_reference(bible, &reference.replace('–', "-"))?;
    let ids = crate::routes::citation_verses(bible, &c);
    let total = ids.len();
    Some((ids.into_iter().take(max).map(|v| bible.verse_json(v, 1.0, "direct")).collect(), total))
}

async fn search_bible(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["query", "translation", "limit"], "the arguments")?;
    let query = a.required("query", 300, false)?;
    let asked = a.text("translation", 24, false)?;
    let limit = a.count("limit", 10, 50)?;
    let bible = bible(app)?;
    let w = wording(app, &bible, asked)?;
    let b = bible.clone();
    let (kind, mut verses, total) = crate::util::blocking(move || match passage(&b, &query, 200) {
        Some((v, total)) if !v.is_empty() => ("reference", v, total),
        _ => {
            let v: Vec<Value> = b.text_search(&query, limit).into_iter().map(|id| b.verse_json(id, 1.0, "text")).collect();
            let n = v.len();
            ("words", v, n)
        }
    })
    .await?;
    in_wording(&bible, &mut verses, &w);
    Ok(json!({ "match": kind, "translation": w.0, "total": total, "verses": verses }))
}

async fn get_passage(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["reference", "translation"], "the arguments")?;
    let reference = a.required("reference", 100, false)?;
    let asked = a.text("translation", 24, false)?;
    let bible = bible(app)?;
    let w = wording(app, &bible, asked)?;
    let (b, r) = (bible.clone(), reference.clone());
    let (mut verses, total) = crate::util::blocking(move || passage(&b, &r, 200))
        .await?
        .filter(|(v, _)| !v.is_empty())
        .ok_or_else(|| format!("\"{reference}\" isn't a Bible reference Kairo knows (try \"John 3:16\" or \"Psalm 23\")."))?;
    in_wording(&bible, &mut verses, &w);
    let mut out = json!({ "reference": reference, "translation": w.0, "verses": verses });
    if total > 200 {
        out["note"] = json!(format!("The first 200 of {total} verses."));
    }
    Ok(out)
}

fn list_translations(app: &Shared, args: &Value) -> Result<Value, String> {
    Args::new(args, &[], "the arguments")?;
    let bible = bible(app)?;
    let stems = |d: &Path| -> Vec<String> {
        std::fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "json"))
            .filter_map(|p| p.file_stem().and_then(|s| s.to_str()).map(str::to_uppercase))
            .filter(|c| valid_code(c))
            .collect()
    };
    let mut codes = vec!["KJV".to_string()];
    for c in stems(bible.user_translations_dir()).into_iter().chain(stems(&bible.db_dir.join("translations"))).chain(stems(&crate::api_bible::dir(&app.cfg.app_data_dir))) {
        if !codes.contains(&c) {
            codes.push(c);
        }
    }
    codes[1..].sort();
    let chosen = app.presentation.read().unwrap_or_else(std::sync::PoisonError::into_inner).translation.to_uppercase();
    Ok(json!({ "churchTranslation": chosen, "translations": codes }))
}

// ── Playlists ───────────────────────────────────────────────────────────────

/// The page's playlists file as JSON. `Ok(None)` before the page first saved it.
fn read_playlists(p: &Path) -> Result<Option<Value>, String> {
    if std::fs::metadata(p).is_ok_and(|m| m.len() > MAX_PLAYLISTS_FILE) {
        return Err("The playlists file is too big for an assistant to open. Make changes in Kairo.".into());
    }
    Ok(crate::util::read_store(p, |b| serde_json::from_slice::<Value>(b).ok().filter(|v| v["playlists"].is_array())))
}

/// A short, readable piece of an item's text (never a packed picture).
fn short(v: &Value, max: usize) -> Value {
    match v.as_str() {
        Some(s) if s.starts_with(MEDIA_REF) || s.starts_with("data:") => Value::Null,
        Some(s) if s.chars().count() > max => json!(format!("{}…", s.chars().take(max).collect::<String>())),
        Some(s) => json!(s),
        None => Value::Null,
    }
}

fn item_summary(it: &Value) -> Value {
    let ty = it["type"].as_str().unwrap_or("");
    let mut s = json!({ "id": it["id"], "type": ty, "title": short(&it["title"], 200) });
    let blocks = it["blocks"].as_array();
    match ty {
        "scripture" => {
            s["reference"] = short(&it["ref"], 100);
            s["text"] = short(&it["text"], 400);
        }
        "song" => {
            s["sections"] = json!(blocks.map_or(0, Vec::len));
            s["firstLine"] = short(&json!(song_lines(it).next().unwrap_or("")), 120);
        }
        "slides" => {
            s["slides"] = json!(blocks.map_or(0, Vec::len));
            let texts: Vec<Value> = blocks.into_iter().flatten().take(40).map(|b| json!({ "label": short(&b["label"], 80), "text": short(&b["text"], 160) })).collect();
            s["slideTexts"] = json!(texts);
        }
        _ => {}
    }
    s
}

async fn list_playlists(app: &Shared, args: &Value) -> Result<Value, String> {
    Args::new(args, &[], "the arguments")?;
    let p = crate::playlists::path(app);
    let Some(doc) = crate::util::blocking(move || read_playlists(&p)).await?? else {
        return Ok(json!({ "playlists": [], "note": "No playlists are saved on this computer yet. Open Kairo once and they will appear." }));
    };
    let active = &doc["activePlaylistId"];
    let list: Vec<Value> = doc["playlists"].as_array().into_iter().flatten().map(|pl| json!({
        "id": pl["id"], "name": pl["name"], "isDefault": pl["isDefault"] == true, "active": &pl["id"] == active,
        "items": pl["items"].as_array().map_or(0, Vec::len),
    })).collect();
    Ok(json!({ "playlists": list }))
}

async fn get_playlist(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["playlistId"], "the arguments")?;
    let id = a.required("playlistId", 100, false)?;
    let p = crate::playlists::path(app);
    let doc = crate::util::blocking(move || read_playlists(&p)).await??.ok_or("No playlists are saved on this computer yet.")?;
    let pl = doc["playlists"].as_array().into_iter().flatten().find(|pl| pl["id"] == id.as_str()).ok_or("No playlist has that id. Use list_playlists.")?;
    let items: Vec<Value> = pl["items"].as_array().into_iter().flatten().map(item_summary).collect();
    Ok(json!({ "id": pl["id"], "name": pl["name"], "isDefault": pl["isDefault"] == true, "items": items }))
}

/// An id in the page's own form (service.js uid): "<prefix>-<time base 36>-<4 random>".
fn page_uid(prefix: &str) -> String {
    fn base36(mut n: u64) -> String {
        let digits = b"0123456789abcdefghijklmnopqrstuvwxyz";
        let mut out = Vec::new();
        loop {
            out.push(digits[(n % 36) as usize]);
            n /= 36;
            if n == 0 {
                break;
            }
        }
        out.reverse();
        String::from_utf8(out).unwrap_or_default()
    }
    let mut r = [0u8; 4];
    getrandom::fill(&mut r).ok();
    let tail: String = r.iter().map(|b| char::from(b"0123456789abcdefghijklmnopqrstuvwxyz"[(*b % 36) as usize])).collect();
    format!("{prefix}-{}-{tail}", base36(crate::util::epoch_ms()))
}

/// Changes the playlists file (playlists.rs, under its lock), then tells the windows.
async fn change_playlists<T: Send + 'static>(app: &Shared, change: impl FnOnce(&mut Value) -> Result<T, String> + Send + 'static) -> Result<(T, u64), String> {
    let p = crate::playlists::path(app);
    let (out, revision) = crate::util::blocking(move || crate::playlists::update(&p, MAX_PLAYLISTS_FILE, change)).await??;
    Ok((out, revision))
}

fn told(app: &Shared, revision: u64, playlist: &str, items: &[String]) {
    app.hub.broadcast(json!({ "type": "playlists-changed", "by": "assistant", "revision": revision, "playlistId": playlist, "itemIds": items }));
}

async fn create_playlist(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["name"], "the arguments")?;
    let name = a.required("name", 120, false)?;
    let id = page_uid("pl");
    let pl = json!({ "id": id, "name": name, "items": [] });
    let ((), revision) = change_playlists(app, move |doc| {
        doc["playlists"].as_array_mut().ok_or("no playlists")?.push(pl);
        Ok(())
    })
    .await?;
    told(app, revision, &id, &[]);
    Ok(json!({ "id": id, "name": name }))
}

/// Puts `items` at the end of the playlist, each also kept in Default as the page does
/// (service.js archiveImportToDefault). The ids added.
fn append(doc: &mut Value, playlist: &str, items: Vec<Value>) -> Result<Vec<String>, String> {
    let lists = doc["playlists"].as_array_mut().ok_or("no playlists")?;
    let at = lists.iter().position(|p| p["id"] == playlist).ok_or("No playlist has that id. Use list_playlists.")?;
    if !lists[at]["items"].is_array() {
        return Err("That playlist can't take items.".into());
    }
    let into_default = lists[at]["isDefault"] != true;
    let default = lists.iter().position(|p| p["isDefault"] == true && p["items"].is_array());
    let mut ids = Vec::new();
    for mut item in items {
        if let (true, Some(d)) = (into_default, default) {
            let mut copy = item.clone();
            copy["id"] = json!(page_uid(item["type"].as_str().unwrap_or("item")));
            item["libraryId"] = copy["id"].clone();
            if let Some(a) = lists[d]["items"].as_array_mut() {
                a.push(copy);
            }
        }
        ids.push(item["id"].as_str().unwrap_or("").to_string());
        if let Some(a) = lists[at]["items"].as_array_mut() {
            a.push(item);
        }
    }
    Ok(ids)
}

/// A song as a playlist item (service.js addHymnViaConfirm).
fn song_item(s: &Value) -> Value {
    let blocks: Vec<Value> = s["blocks"].as_array().into_iter().flatten().map(|b| json!({ "label": b["label"].as_str().unwrap_or(""), "lines": b["lines"].as_array().cloned().unwrap_or_default() })).collect();
    let mut item = json!({
        "id": page_uid("song"), "type": "song", "songBank": true,
        "title": s["title"], "author": s["author"], "year": s["year"],
        "linesPerSlide": LINES_PER_SLIDE, "longAlone": true, "blocks": blocks,
    });
    if s["themeId"].is_string() {
        item["themeId"] = s["themeId"].clone();
    }
    item
}

/// A verse as a playlist item (service.js resolveScripture): one verse, one item.
fn scripture_item(v: &Value) -> Value {
    json!({
        "id": page_uid("scr"), "type": "scripture",
        "title": v["reference"], "ref": v["reference"], "text": v["text"],
        "book": v["book"], "chapter": v["chapter"], "verse": v["verse"],
    })
}

/// The verses of a reference for a playlist, in the wording, at most `max`.
async fn verses_for(app: &Shared, reference: &str, asked: Option<String>, max: usize) -> Result<Vec<Value>, String> {
    let bible = bible(app)?;
    let w = wording(app, &bible, asked)?;
    let (b, r) = (bible.clone(), reference.to_string());
    let (mut verses, total) = crate::util::blocking(move || passage(&b, &r, max))
        .await?
        .filter(|(v, _)| !v.is_empty())
        .ok_or_else(|| format!("\"{reference}\" isn't a Bible reference Kairo knows (try \"John 3:16\")."))?;
    if total > max {
        return Err(format!("\"{reference}\" has {total} verses; add at most {max} at a time."));
    }
    in_wording(&bible, &mut verses, &w);
    Ok(verses)
}

async fn add_to_playlist(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["playlistId", "item"], "the arguments")?;
    let playlist = a.required("playlistId", 100, false)?;
    let item = a.0.get("item").ok_or("\"item\" is required.")?;
    let it = Args::new(item, &["kind", "songId", "reference", "translation", "itemId"], "item")?;
    let kind = it.required("kind", 20, false)?;
    let (ids, revision) = match kind.as_str() {
        "song" => {
            let id = it.required("songId", 100, false).map_err(|e| format!("item {e}"))?;
            let app2 = app.clone();
            let (_, s) = crate::util::blocking(move || find_song(&app2, &id)).await?.ok_or("No song has that songId. Use search_songs.")?;
            let item = song_item(&s);
            let pl = playlist.clone();
            change_playlists(app, move |doc| append(doc, &pl, vec![item])).await?
        }
        "scripture" => {
            let reference = it.required("reference", 100, false).map_err(|e| format!("item {e}"))?;
            let verses = verses_for(app, &reference, it.text("translation", 24, false)?, MAX_SCRIPTURE_ITEMS).await?;
            let items = verses.iter().map(scripture_item).collect();
            let pl = playlist.clone();
            change_playlists(app, move |doc| append(doc, &pl, items)).await?
        }
        "deck" => {
            let source = it.required("itemId", 100, false).map_err(|e| format!("item {e}"))?;
            let pl = playlist.clone();
            change_playlists(app, move |doc| {
                let found = doc["playlists"].as_array().into_iter().flatten().flat_map(|p| p["items"].as_array().into_iter().flatten()).find(|i| i["id"] == source.as_str() && i["type"] == "slides").cloned();
                let mut copy = found.ok_or("No slide deck has that itemId. Use get_playlist to find one.")?;
                copy["id"] = json!(page_uid("slides"));
                if let Some(o) = copy.as_object_mut() {
                    o.remove("libraryId");
                }
                append(doc, &pl, vec![copy])
            })
            .await?
        }
        _ => return Err("item \"kind\" must be song, scripture or deck.".into()),
    };
    told(app, revision, &playlist, &ids);
    Ok(json!({ "playlistId": playlist, "added": ids }))
}

async fn create_slides_deck(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["playlistId", "title", "slides", "translation"], "the arguments")?;
    let playlist = a.required("playlistId", 100, false)?;
    let title = a.required("title", 200, false)?;
    let asked = a.text("translation", 24, false)?;
    let mut blocks = Vec::new();
    for (i, s) in a.list("slides", 200)?.iter().enumerate() {
        let what = format!("slides[{i}]");
        let s = Args::new(s, &["title", "body", "scripture"], &what)?;
        let label = s.text("title", 200, false).map_err(|e| format!("{what}: {e}"))?.unwrap_or_else(|| format!("Slide {}", blocks.len() + 1));
        let body = s.required("body", 2000, true).map_err(|e| format!("{what}: {e}"))?;
        blocks.push(json!({ "label": label, "text": body }));
        if let Some(r) = s.text("scripture", 100, false).map_err(|e| format!("{what}: {e}"))? {
            for v in verses_for(app, &r, asked.clone(), 20).await.map_err(|e| format!("{what}: {e}"))? {
                blocks.push(json!({ "label": v["reference"], "text": v["text"] }));
            }
        }
        if blocks.len() > 400 {
            return Err("That deck would have more than 400 slides. Split it.".into());
        }
    }
    let count = blocks.len();
    let deck = json!({ "id": page_uid("slides"), "type": "slides", "title": title, "blocks": blocks });
    let pl = playlist.clone();
    let (ids, revision) = change_playlists(app, move |doc| append(doc, &pl, vec![deck])).await?;
    told(app, revision, &playlist, &ids);
    Ok(json!({ "playlistId": playlist, "itemId": ids.first(), "slides": count }))
}

// ── The stdio bridge ────────────────────────────────────────────────────────

/// `kairo --mcp-stdio [--data-dir <dir>]`: an assistant that starts a command talks to the Kairo
/// running on this computer through this. Each line on standard input is one message, passed to
/// `/mcp` with the key from the data folder; each answer is one line on standard output. `None` when
/// not started that way. Kairo must be open with assistant access on; otherwise each request is
/// answered with an error that says so.
pub fn stdio_main() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();
    if !args.iter().any(|a| a == "--mcp-stdio") {
        return None;
    }
    let dir = args.iter().position(|a| a == "--data-dir").and_then(|i| args.get(i + 1)).map(PathBuf::from).or_else(default_data_dir);
    let Some(dir) = dir else {
        eprintln!("[Kairo MCP] Couldn't find Kairo's data folder; pass --data-dir <folder>.");
        return Some(2);
    };
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("[Kairo MCP] {e}");
            return Some(1);
        }
    };
    Some(rt.block_on(bridge(dir)))
}

/// Kairo's data folder where the app keeps it (Tauri's app data folder for its identifier).
fn default_data_dir() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    return crate::util::home_dir().map(|h| h.join("Library/Application Support").join(APP_IDENTIFIER));
    #[cfg(windows)]
    return std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join(APP_IDENTIFIER));
    #[cfg(not(any(target_os = "macos", windows)))]
    return std::env::var_os("XDG_DATA_HOME").map(PathBuf::from).or_else(|| crate::util::home_dir().map(|h| h.join(".local/share"))).map(|d| d.join(APP_IDENTIFIER));
}

async fn bridge(dir: PathBuf) -> i32 {
    use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _};
    let client = match reqwest::Client::builder().no_proxy().timeout(std::time::Duration::from_secs(120)).build() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[Kairo MCP] {e}");
            return 1;
        }
    };
    let mut lines = tokio::io::BufReader::new(tokio::io::stdin()).lines();
    let mut out = tokio::io::stdout();
    let mut version: Option<String> = None;
    loop {
        let line = match lines.next_line().await {
            Ok(Some(l)) => l,
            Ok(None) => return 0,
            Err(e) => {
                eprintln!("[Kairo MCP] {e}");
                return 1;
            }
        };
        if line.trim().is_empty() {
            continue;
        }
        if let Some(answer) = forward(&client, &dir, &line, &mut version).await {
            let mut text = answer.to_string();
            text.push('\n');
            if out.write_all(text.as_bytes()).await.and(out.flush().await).is_err() {
                return 0;
            }
        }
    }
}

/// One message passed to Kairo; the answer to write back, if the message wants one.
async fn forward(client: &reqwest::Client, dir: &Path, line: &str, version: &mut Option<String>) -> Option<Value> {
    let msg: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(_) => return Some(rpc_error_body(Value::Null, -32700, "Parse error")),
    };
    // Only a request (a method and an id) is answered; a failure is said to that request.
    let id = msg.get("id").filter(|_| msg["method"].is_string()).cloned();
    let fail = |text: &str| id.clone().map(|i| rpc_error_body(i, -32000, text));
    let port = std::fs::read(dir.join(SERVER_FILE)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v["port"].as_u64());
    let Some(port) = port else { return fail("Kairo isn't running on this computer. Open Kairo, then try again.") };
    let Some(key) = read_key(dir) else { return fail("Assistant access hasn't been turned on in Kairo. Turn it on in Kairo's Settings.") };
    let mut req = client
        .post(format!("http://127.0.0.1:{port}/mcp"))
        .bearer_auth(key)
        .header(header::ACCEPT, "application/json, text/event-stream")
        .header(header::CONTENT_TYPE, "application/json")
        .body(line.to_string());
    if let Some(v) = version.as_deref() {
        req = req.header("MCP-Protocol-Version", v);
    }
    let res = match req.send().await {
        Ok(r) => r,
        Err(_) => return fail("Kairo isn't open. Open Kairo on this computer and try again."),
    };
    let status = res.status();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    if status == StatusCode::ACCEPTED {
        return None;
    }
    if status.is_success() {
        if msg["method"] == "initialize" {
            *version = body["result"]["protocolVersion"].as_str().map(str::to_string);
        }
        return id.is_some().then_some(body);
    }
    if body["jsonrpc"] == "2.0" && id.is_some() {
        let mut b = body;
        b["id"] = id.clone().unwrap_or(Value::Null);
        return Some(b);
    }
    fail(body["message"].as_str().unwrap_or("Kairo couldn't answer that request."))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use std::sync::LazyLock;
    use tower::ServiceExt as _;

    const KEY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    async fn test_app(tag: &str) -> Shared {
        let dir = crate::util::test_util::temp_dir(&format!("mcp-{tag}"));
        let ui = dir.join("ui");
        std::fs::create_dir_all(&ui).unwrap();
        std::fs::write(
            ui.join("hymn-bank.json"),
            br#"[{"id":"amazing-grace","title":"Amazing Grace","author":"John Newton","year":1779,"blocks":[{"label":"Verse 1","lines":["Amazing grace! how sweet the sound,","That saved a wret* ch like me!"]}]}]"#,
        )
        .unwrap();
        crate::util::test_util::app(&dir, ui)
    }

    async fn turn_on(app: &Shared) {
        app.settings.merge(Map::from_iter([("mcpEnabled".to_string(), json!(true))])).await;
        write_private(&app.cfg.app_data_dir.join(KEY_FILE), KEY.as_bytes()).unwrap();
    }

    async fn post(app: &Shared, key: Option<&str>, body: Value) -> (StatusCode, Value) {
        let mut req = Request::post("/mcp").header("content-type", "application/json");
        if let Some(k) = key {
            req = req.header("authorization", format!("Bearer {k}"));
        }
        let res = router().with_state(app.clone()).oneshot(req.body(Body::from(body.to_string())).unwrap()).await.unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn tool_call(app: &Shared, name: &str, args: Value) -> Value {
        let (s, b) = post(app, Some(KEY), json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": { "name": name, "arguments": args } })).await;
        assert_eq!(s, StatusCode::OK, "{b}");
        b["result"].clone()
    }

    fn ok(r: &Value) -> &Value {
        assert_eq!(r["isError"], false, "{r}");
        &r["structuredContent"]
    }

    fn err(r: &Value) -> String {
        assert_eq!(r["isError"], true, "{r}");
        r["content"][0]["text"].as_str().unwrap().to_string()
    }

    fn seed_playlists(app: &Shared, revision: u64) {
        let doc = json!({ "v": 2, "savedAt": 5, "revision": revision, "activePlaylistId": "pl-a",
            "playlists": [
                { "id": "pl-d", "name": "Default", "isDefault": true, "items": [] },
                { "id": "pl-a", "name": "Sunday", "items": [{ "id": "slides-1", "type": "slides", "title": "Old", "blocks": [{ "label": "A", "text": "\u{0}kairo-media:0" }] }] }
            ],
            "media": ["data:image/png;base64,AAAA"] });
        std::fs::write(app.cfg.app_data_dir.join("playlists.json"), doc.to_string()).unwrap();
    }

    fn read_doc(app: &Shared) -> Value {
        serde_json::from_slice(&std::fs::read(app.cfg.app_data_dir.join("playlists.json")).unwrap()).unwrap()
    }

    #[tokio::test]
    async fn access_is_off_by_default_and_needs_the_key() {
        let app = test_app("auth").await;
        let hello = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });
        let (s, b) = post(&app, Some(KEY), hello.clone()).await;
        assert_eq!((s, b["error"].as_str()), (StatusCode::FORBIDDEN, Some("mcp_disabled")));
        turn_on(&app).await;
        assert_eq!(post(&app, None, hello.clone()).await.0, StatusCode::UNAUTHORIZED);
        assert_eq!(post(&app, Some("page-token"), hello.clone()).await.0, StatusCode::UNAUTHORIZED, "the page's token isn't the assistant key");
        assert_eq!(post(&app, Some(&KEY[1..]), hello.clone()).await.0, StatusCode::UNAUTHORIZED);
        let (s, b) = post(&app, Some(KEY), hello.clone()).await;
        assert_eq!((s, &b["result"]), (StatusCode::OK, &json!({})));
        // A web page can't reach it, even with the key.
        let req = Request::post("/mcp").header("origin", "https://evil.example").header("authorization", format!("Bearer {KEY}")).body(Body::from(hello.to_string())).unwrap();
        assert_eq!(router().with_state(app.clone()).oneshot(req).await.unwrap().status(), StatusCode::FORBIDDEN);
        let req = Request::get("/mcp").body(Body::empty()).unwrap();
        assert_eq!(router().with_state(app.clone()).oneshot(req).await.unwrap().status(), StatusCode::METHOD_NOT_ALLOWED);
    }

    #[tokio::test]
    async fn live_tools_need_the_access_the_operator_gives() {
        let app = test_app("access").await;
        turn_on(&app).await;
        // Prepare only, the default: a live tool says what it needs and does nothing.
        let e = err(&tool_call(&app, "stage_message", json!({ "text": "Two minutes" })).await);
        assert!(e.contains("Run the service") && e.contains("Prepare only"), "{e}");
        assert!(crate::util::lock(&app.hub.live).monitor_message.is_empty(), "refused means nothing changed");
        assert!(err(&tool_call(&app, "get_live_state", json!({})).await).contains("Watch and suggest"));
        // Watch and suggest: it reads what's live, and still can't change it.
        app.settings.merge(Map::from_iter([("mcpAccess".to_string(), json!("suggest"))])).await;
        app.hub.broadcast(json!({ "type": "transcript", "text": "turn with me to John three", "isFinal": true }));
        let state = tool_call(&app, "get_live_state", json!({})).await;
        assert_eq!(ok(&state)["heard"][0]["words"], "turn with me to John three");
        assert!(err(&tool_call(&app, "run_action", json!({ "action": "slide-next" })).await).contains("Run the service"));
        // Run the service: it may, and the operator is told.
        app.settings.merge(Map::from_iter([("mcpAccess".to_string(), json!("control"))])).await;
        let mut seen = app.hub.subscribe();
        ok(&tool_call(&app, "stage_message", json!({ "text": "Two  minutes", "to": "monitors" })).await);
        assert_eq!(crate::util::lock(&app.hub.live).monitor_message, "Two minutes");
        let mut told = false;
        while let Ok(m) = seen.try_recv() {
            told |= m.contains("\"notice\"") && m.contains("Assistant: sent the monitors");
        }
        assert!(told, "the change shows in the bell");
        assert!(err(&tool_call(&app, "run_action", json!({ "action": "stream-stop" })).await).contains("isn't a control"));
        // An unknown access is Prepare only.
        app.settings.merge(Map::from_iter([("mcpAccess".to_string(), json!("everything"))])).await;
        assert!(err(&tool_call(&app, "clear_screen", json!({ "layer": "all" })).await).contains("Prepare only"));
    }

    #[tokio::test]
    async fn the_handshake_and_the_tool_list() {
        let app = test_app("hello").await;
        turn_on(&app).await;
        let (s, b) = post(&app, Some(KEY), json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test-client", "version": "1" } } })).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(b["result"]["protocolVersion"], "2025-06-18", "a version it speaks is answered with the same");
        assert_eq!(b["result"]["serverInfo"]["name"], "kairo");
        assert!(b["result"]["capabilities"]["tools"].is_object());
        let (_, b) = post(&app, Some(KEY), json!({ "jsonrpc": "2.0", "id": 2, "method": "initialize", "params": { "protocolVersion": "1999-01-01" } })).await;
        assert_eq!(b["result"]["protocolVersion"], VERSIONS[0]);
        assert!(crate::util::lock(&CLIENTS).iter().any(|c| c.name == "test-client"));
        assert_eq!(post(&app, Some(KEY), json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).await.0, StatusCode::ACCEPTED);
        let (_, b) = post(&app, Some(KEY), json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list" })).await;
        let names: Vec<&str> = b["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(&names[..11], ["search_songs", "get_song", "add_song", "search_bible", "get_passage", "list_bible_translations", "list_playlists", "get_playlist", "create_playlist", "add_to_playlist", "create_slides_deck"]);
        // What "Prepare only" allows changes nothing live: nothing that sends, shows, clears, listens, changes settings or deletes.
        for n in names.iter().filter(|n| live::needs(n) == Some(live::Access::Prepare)) {
            for word in ["send", "live", "show", "clear", "listen", "output", "screen", "setting", "delete", "remove", "present", "light", "cue", "mood", "stage"] {
                assert!(!n.contains(word), "{n}");
            }
        }
        // Nothing anywhere listens, streams, records, changes settings or deletes.
        for n in &names {
            for word in ["listen", "stream", "record", "setting", "delete", "remove"] {
                assert!(!n.contains(word), "{n}");
            }
        }
        for t in b["result"]["tools"].as_array().unwrap() {
            assert_eq!(t["inputSchema"]["type"], "object");
            assert_eq!(t["annotations"]["destructiveHint"], false);
        }
        let (_, b) = post(&app, Some(KEY), json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "go_live" } })).await;
        assert_eq!(b["error"]["code"], -32602);
        let (_, b) = post(&app, Some(KEY), json!({ "jsonrpc": "2.0", "id": 5, "method": "resources/list" })).await;
        assert_eq!(b["error"]["code"], -32601);
        let (s, _) = post(&app, Some(KEY), json!([{ "jsonrpc": "2.0", "id": 6, "method": "ping" }])).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "no batches");
    }

    #[tokio::test]
    async fn songs_are_found_read_and_added() {
        let app = test_app("songs").await;
        turn_on(&app).await;
        let r = tool_call(&app, "search_songs", json!({ "query": "WRETCH like" })).await;
        assert_eq!(ok(&r)["songs"][0]["id"], "amazing-grace");
        let r = tool_call(&app, "get_song", json!({ "id": "amazing-grace" })).await;
        assert_eq!(ok(&r)["sections"][0]["lines"][1], "That saved a wretch like me!", "bank marks read clean");
        assert!(err(&tool_call(&app, "get_song", json!({ "id": "nope" })).await).contains("No song"));
        assert!(err(&tool_call(&app, "get_song", json!({ "id": 5 })).await).contains("string"));
        assert!(err(&tool_call(&app, "search_songs", json!({ "limit": 500 })).await).contains("limit"));
        assert!(err(&tool_call(&app, "search_songs", json!({ "sneaky": 1 })).await).contains("Unknown argument"));
        assert!(err(&tool_call(&app, "add_song", json!({ "title": "X", "sections": [] })).await).contains("sections"));
        assert!(err(&tool_call(&app, "add_song", json!({ "title": "X", "sections": [{ "lines": ["a\u{7}"] }] })).await).contains("control"));
        assert!(err(&tool_call(&app, "add_song", json!({ "title": "X", "sections": [{ "lines": ["a"] }], "category": "rock" })).await).contains("category"));

        let mut rx = app.hub.subscribe();
        let song = json!({ "title": "New Song", "author": "Someone", "copyright": "© 2026 Someone", "category": "worship",
            "sections": [{ "label": "Verse 1", "lines": ["Line one", "Line two"] }, { "label": "Chorus", "lines": ["Sing"] }] });
        let r = tool_call(&app, "add_song", song.clone()).await;
        let id = ok(&r)["id"].as_str().unwrap().to_string();
        assert_eq!(ok(&r)["added"], true);
        let saved = app.songs.list().into_iter().find(|s| s["id"] == id.as_str()).unwrap();
        assert_eq!((saved["copyright"].as_str(), saved["blocks"][1]["label"].as_str()), (Some("© 2026 Someone"), Some("Chorus")));
        let msgs: Vec<Value> = std::iter::from_fn(|| rx.try_recv().ok()).map(|m| serde_json::from_str(&m).unwrap()).collect();
        assert!(msgs.iter().any(|m| m["type"] == "songs-changed" && m["songId"] == id.as_str()));
        assert_eq!(ok(&tool_call(&app, "add_song", song).await)["added"], false, "the same song isn't added twice");
        assert_eq!(ok(&tool_call(&app, "search_songs", json!({ "query": "new song" })).await)["songs"][0]["source"], "library");
    }

    #[tokio::test]
    async fn playlist_changes_append_bump_the_revision_and_tell_the_page() {
        let app = test_app("playlists").await;
        turn_on(&app).await;
        // Before the page has saved any, nothing is written (its own copy would be replaced on its next start).
        assert!(ok(&tool_call(&app, "list_playlists", json!({})).await)["playlists"].as_array().unwrap().is_empty());
        assert!(err(&tool_call(&app, "create_playlist", json!({ "name": "X" })).await).contains("Open Kairo"));
        seed_playlists(&app, 1_000);
        let r = tool_call(&app, "list_playlists", json!({})).await;
        assert_eq!(ok(&r)["playlists"][1]["active"], true);
        assert!(err(&tool_call(&app, "create_playlist", json!({ "name": "" })).await).contains("required"));
        assert!(err(&tool_call(&app, "create_playlist", json!({ "name": "a\nb" })).await).contains("one line"));

        let mut rx = app.hub.subscribe();
        let r = tool_call(&app, "create_playlist", json!({ "name": "Sunday 30 November" })).await;
        let new_id = ok(&r)["id"].as_str().unwrap().to_string();
        assert!(new_id.starts_with("pl-"));
        let doc = read_doc(&app);
        let rev = doc["revision"].as_u64().unwrap();
        assert!(rev > 1_000 && doc["savedAt"].as_u64().unwrap() > 5);
        assert_eq!(doc["playlists"].as_array().unwrap().len(), 3);
        assert_eq!(doc["playlists"][1]["items"][0]["blocks"][0]["text"], "\u{0}kairo-media:0", "what the page stored is kept as it was");
        assert_eq!(doc["media"][0], "data:image/png;base64,AAAA");
        let msgs: Vec<Value> = std::iter::from_fn(|| rx.try_recv().ok()).map(|m| serde_json::from_str(&m).unwrap()).collect();
        let told = msgs.iter().find(|m| m["type"] == "playlists-changed").expect("the page is told");
        assert_eq!((told["revision"].as_u64(), told["by"].as_str(), told["playlistId"].as_str()), (Some(rev), Some("assistant"), Some(new_id.as_str())));

        // A deck from an outline, into the new playlist; Default keeps a copy as the page does.
        assert!(err(&tool_call(&app, "create_slides_deck", json!({ "playlistId": new_id, "title": "Faith", "slides": [{ "title": "1" }] })).await).contains("body"));
        assert!(err(&tool_call(&app, "create_slides_deck", json!({ "playlistId": "missing", "title": "Faith", "slides": [{ "body": "x" }] })).await).contains("No playlist"));
        let r = tool_call(&app, "create_slides_deck", json!({ "playlistId": new_id, "title": "Faith", "slides": [{ "title": "Point 1", "body": "Faith comes\nby hearing" }, { "body": "Act on it" }] })).await;
        assert_eq!(ok(&r)["slides"], 2);
        let doc = read_doc(&app);
        assert!(doc["revision"].as_u64().unwrap() > rev);
        let deck = &doc["playlists"][2]["items"][0];
        assert_eq!((deck["type"].as_str(), deck["blocks"][0]["text"].as_str(), deck["blocks"][1]["label"].as_str()), (Some("slides"), Some("Faith comes\nby hearing"), Some("Slide 2")));
        assert_eq!(doc["playlists"][0]["items"][0]["id"], deck["libraryId"], "Default holds a copy, linked");

        // A song and a copy of a deck, appended after what is there.
        let r = tool_call(&app, "add_to_playlist", json!({ "playlistId": "pl-a", "item": { "kind": "song", "songId": "amazing-grace" } })).await;
        ok(&r);
        let r = tool_call(&app, "add_to_playlist", json!({ "playlistId": "pl-a", "item": { "kind": "deck", "itemId": "slides-1" } })).await;
        ok(&r);
        let doc = read_doc(&app);
        let items = doc["playlists"][1]["items"].as_array().unwrap();
        assert_eq!(items.iter().map(|i| i["type"].as_str().unwrap()).collect::<Vec<_>>(), ["slides", "song", "slides"]);
        assert_eq!(items[0]["id"], "slides-1");
        assert_eq!((items[1]["linesPerSlide"].as_u64(), items[1]["blocks"][0]["lines"][1].as_str()), (Some(2), Some("That saved a wretch like me!")));
        assert_ne!(items[2]["id"], "slides-1");
        assert!(err(&tool_call(&app, "add_to_playlist", json!({ "playlistId": "pl-a", "item": { "kind": "video" } })).await).contains("kind"));
        assert!(err(&tool_call(&app, "add_to_playlist", json!({ "playlistId": "pl-a", "item": { "kind": "song" } })).await).contains("songId"));
        // Scripture needs the Bible, still loading here.
        assert!(err(&tool_call(&app, "add_to_playlist", json!({ "playlistId": "pl-a", "item": { "kind": "scripture", "reference": "John 3:16" } })).await).contains("loading"));
        let r = tool_call(&app, "get_playlist", json!({ "playlistId": "pl-a" })).await;
        assert_eq!(ok(&r)["items"][0]["slideTexts"][0]["text"], Value::Null, "a packed picture isn't shown as text");
    }

    #[tokio::test]
    async fn a_page_save_older_than_an_addition_is_refused() {
        let app = test_app("stale").await;
        turn_on(&app).await;
        seed_playlists(&app, 1_000);
        tool_call(&app, "create_playlist", json!({ "name": "Next week" })).await;
        let rev = read_doc(&app)["revision"].as_u64().unwrap();
        // A page save stamped before the addition is refused (409), not written over it.
        let body = format!(r#"{{"playlists":[],"revision":{}}}"#, rev - 1);
        let res = crate::playlists::router()
            .with_state(app.clone())
            .oneshot(Request::put("/api/playlists").body(Body::from(body)).unwrap())
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::CONFLICT);
    }

    static K: LazyLock<Arc<kairo_detect::knowledge::Knowledge>> = LazyLock::new(|| {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
        Arc::new(kairo_detect::knowledge::Knowledge::build(kairo_bible::Corpus::load(&dir).unwrap(), kairo_detect::lexical::Wordings { own: None, also: vec![] }))
    });

    #[tokio::test]
    async fn word_search_reads_only_the_selected_bible() {
        let app = test_app("search-shown").await;
        let db = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
        let bible = crate::bible::Bible::new(K.clone(), K.corpus.kjv().clone(), db, app.cfg.app_data_dir.join("packs"));
        let refs = |code: &str| -> Vec<String> { bible.search_shown("screen off the ark", 10, code, "en").into_iter().map(|v| bible.reference(v)).collect() };
        assert_eq!(refs("KJV"), Vec::<String>::new(), "only the BSB says it");
        assert_eq!(refs("BSB"), vec!["Exodus 40:3".to_string()]);
    }

    #[tokio::test]
    async fn scripture_is_looked_up_in_the_churchs_translation() {
        let app = test_app("bible").await;
        turn_on(&app).await;
        let db = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
        let k = K.clone();
        let modern = k.corpus.kjv().clone();
        let _ = app.bible.set(Arc::new(crate::bible::Bible::new(k, modern, db, app.cfg.app_data_dir.join("packs"))));
        let r = tool_call(&app, "get_passage", json!({ "reference": "John 3:16-17" })).await;
        let v = ok(&r);
        assert_eq!((v["verses"].as_array().unwrap().len(), v["verses"][0]["reference"].as_str()), (2, Some("John 3:16")));
        assert!(v["verses"][0]["text"].as_str().unwrap().starts_with("For God so loved"));
        let r = tool_call(&app, "get_passage", json!({ "reference": "John 3:16", "translation": "BSB" })).await;
        assert_eq!(ok(&r)["verses"][0]["translation"], "BSB");
        assert!(err(&tool_call(&app, "get_passage", json!({ "reference": "John 3:16", "translation": "../../x" })).await).contains("code"));
        assert!(err(&tool_call(&app, "get_passage", json!({ "reference": "John 3:16", "translation": "NOPE" })).await).contains("isn't on this computer"));
        assert!(err(&tool_call(&app, "get_passage", json!({ "reference": "not a verse at all" })).await).contains("isn't a Bible reference"));
        let r = tool_call(&app, "search_bible", json!({ "query": "the truth shall make you free" })).await;
        assert_eq!((ok(&r)["match"].as_str(), ok(&r)["verses"][0]["reference"].as_str()), (Some("words"), Some("John 8:32")));
        let r = tool_call(&app, "list_bible_translations", json!({})).await;
        assert!(ok(&r)["translations"].as_array().unwrap().iter().any(|c| c == "BSB"));

        seed_playlists(&app, 1);
        let r = tool_call(&app, "add_to_playlist", json!({ "playlistId": "pl-a", "item": { "kind": "scripture", "reference": "Romans 8:28-29" } })).await;
        assert_eq!(ok(&r)["added"].as_array().unwrap().len(), 2, "one verse, one item");
        assert!(err(&tool_call(&app, "add_to_playlist", json!({ "playlistId": "pl-a", "item": { "kind": "scripture", "reference": "Psalm 119" } })).await).contains("at most 40"));
        let r = tool_call(&app, "create_slides_deck", json!({ "playlistId": "pl-a", "title": "Faith", "slides": [{ "body": "Faith pleases God", "scripture": "Hebrews 11:6" }] })).await;
        assert_eq!(ok(&r)["slides"], 2);
        let doc = read_doc(&app);
        let items = doc["playlists"][1]["items"].as_array().unwrap();
        assert_eq!((items[1]["type"].as_str(), items[1]["ref"].as_str()), (Some("scripture"), Some("Romans 8:28")));
        assert_eq!(items[3]["blocks"][1]["label"], "Hebrews 11:6");
    }

    #[tokio::test]
    async fn the_bridge_passes_messages_to_the_running_server() {
        let app = test_app("bridge").await;
        let dir = app.cfg.app_data_dir.clone();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let mut version = None;
        let hello = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18", "clientInfo": { "name": "bridge-test" } } }).to_string();
        // Kairo not running: the request is answered with an error that says so.
        let a = forward(&client, &dir, &hello, &mut version).await.unwrap();
        assert_eq!((a["id"].as_i64(), a["error"]["code"].as_i64()), (Some(1), Some(-32000)));
        assert!(a["error"]["message"].as_str().unwrap().contains("isn't running"));

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let served = router().with_state(app.clone());
        tokio::spawn(async move { axum::serve(listener, served).await });
        std::fs::write(dir.join(SERVER_FILE), json!({ "port": port }).to_string()).unwrap();
        let a = forward(&client, &dir, &hello, &mut version).await.unwrap();
        assert!(a["error"]["message"].as_str().unwrap().contains("turned on"), "no key yet: {a}");
        make_key(&dir).unwrap();
        let a = forward(&client, &dir, &hello, &mut version).await.unwrap();
        assert!(a["error"]["message"].as_str().unwrap().contains("Assistant access is off"), "{a}");

        app.settings.merge(Map::from_iter([("mcpEnabled".to_string(), json!(true))])).await;
        let a = forward(&client, &dir, &hello, &mut version).await.unwrap();
        assert_eq!(a["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(version.as_deref(), Some("2025-06-18"), "later requests carry the agreed version");
        assert!(forward(&client, &dir, r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#, &mut version).await.is_none());
        let a = forward(&client, &dir, r#"{"jsonrpc":"2.0","id":"x","method":"tools/list"}"#, &mut version).await.unwrap();
        assert_eq!((a["id"].as_str(), a["result"]["tools"].as_array().map(Vec::len)), (Some("x"), Some(tools().len() + live::tools().len())));
        assert!(!a.to_string().contains('\n'), "one line per message");
        let a = forward(&client, &dir, "not json", &mut version).await.unwrap();
        assert_eq!(a["error"]["code"], -32700);
    }

    #[test]
    fn origins_and_secrets() {
        let h = |o: &str| HeaderMap::from_iter([(header::ORIGIN, o.parse().unwrap())]);
        assert!(origin_allowed(&HeaderMap::new()));
        assert!(origin_allowed(&h("http://127.0.0.1:7777")));
        assert!(!origin_allowed(&h("http://127.0.0.1.evil.example")));
        assert!(!origin_allowed(&h("null")));
        assert!(same_secret("abc", "abc") && !same_secret("abc", "abd") && !same_secret("abc", "ab"));
        assert_eq!(clean_bank_line("Ho* liness bless\u{FFFD}d disdainethMy soul"), "Holiness bless\u{2019}d disdaineth My soul");
    }

    #[cfg(unix)]
    #[test]
    fn the_key_is_readable_by_its_owner_only() {
        use std::os::unix::fs::PermissionsExt as _;
        let d = crate::util::test_util::temp_dir("mcp-key");
        make_key(&d).unwrap();
        let mode = std::fs::metadata(d.join(KEY_FILE)).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        assert_eq!(read_key(&d).unwrap().len(), 64);
        let _ = std::fs::remove_dir_all(&d);
    }
}
