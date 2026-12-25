//! The HTTP routes, as the Node server served them.

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use kairo_bible::VerseId;
use kairo_detect::engine::Event;
use kairo_detect::reference::{Active, Lang, Verses};
use serde_json::{json, Map, Value};

use crate::detect::epoch_ms;
use crate::hub::slide_message;
use crate::bible::Bible;
use crate::{ws, Shared};

pub fn router() -> Router<Shared> {
    Router::new()
        .route("/", get(ws::root))
        .route("/health", get(health))
        .route("/api/state-reports", get(state_reports))
        .route("/api/settings", get(get_settings).post(post_settings))
        .route("/api/test-transcript", post(test_transcript))
        .route("/api/learned", get(learned).delete(learned_forget))
        .route("/api/start-listening", post(start_listening))
        .route("/api/stop-listening", post(stop_listening))
        .route("/api/service-report", get(service_report))
        .route("/api/audio-inputs", get(audio_inputs))
        .route("/api/audio-preview", post(audio_preview))
        .route("/api/capture", post(capture_open).get(capture_status))
        .route("/api/stop-capture", post(capture_stop))
        .route("/api/lookup", post(lookup))
        .route("/api/search", post(search))
        .route("/api/search/lookup", post(search_lookup))
        .route("/api/search/suggest", post(search_suggest))
        .route("/api/slides/scripture", post(slides_scripture))
        .route("/api/range/next", post(range_next))
        .route("/api/verse/step", post(verse_step))
        .route("/api/range/clear", post(range_clear))
        .route("/api/range/jump-to", post(range_jump))
        .route("/api/capability", get(capability_get))
        .route("/api/detect/songs", post(songs_set))
        .route("/api/detect/planned-songs", post(planned_songs_set))
        .route("/api/detect/slides", post(slides_set))
        .route("/api/follow/deck", post(deck_set))
        .route("/api/follow/deck/at", post(deck_at))
        .route("/api/follow/deck/clear", post(deck_clear))
        .route("/api/service/send", post(service_send))
        .route("/api/service/send-media", post(send_media))
        .route("/api/service/send-timer", post(send_timer))
        .route("/api/service/clear-layer", post(clear_layer_route))
        .route("/api/service/media-control", post(media_control))
        .route("/api/service/audio-output", post(audio_output))
        .route("/api/output/back", post(output_back))
        .route("/api/output/leave", post(output_leave))
        .route("/api/look/apply", post(look_apply))
        .route("/api/monitor-message", post(monitor_message))
        .route("/api/debug-log", post(debug_log))
        .route("/api/report/preview", get(crate::report::preview))
        .route("/api/report/send", post(crate::report::send))
        .route("/api/translate", post(crate::translate::route))
        .fallback(get(static_file))
}

/// The UI's page.
pub async fn index(app: &Shared) -> Response {
    serve_file(app, "index.html").await
}

async fn static_file(State(app): State<Shared>, uri: axum::http::Uri) -> Response {
    let path = percent_decode_path(uri.path());
    serve_file(&app, &path).await
}

fn percent_decode_path(p: &str) -> String {
    crate::query_param(&format!("p={}", p.replace('+', "%2B")), "p").unwrap_or_default()
}

async fn serve_file(app: &Shared, rel: &str) -> Response {
    let rel = rel.trim_start_matches('/');
    // Only plain names below the UI folder: no "..", hidden files, drive or
    // root prefixes, and no backslashes (a separator on Windows).
    let plain = std::path::Path::new(rel).components().all(|c| matches!(c, std::path::Component::Normal(_)));
    if rel.contains('\\') || !plain || rel.split('/').any(|p| p.starts_with('.')) {
        return crate::util::not_found("No such file");
    }
    let path = app.cfg.ui_dir.join(rel);
    match tokio::fs::read(&path).await {
        Ok(bytes) => ([(axum::http::header::CONTENT_TYPE, mime(rel)), (axum::http::header::CACHE_CONTROL, cache_policy(rel))], bytes).into_response(),
        Err(_) => crate::util::not_found("No such file"),
    }
}

/// The page and its code are read from disk on every request and never kept by the web view: an old
/// copy of a script or style left in its cache shows up as "the app didn't change" after the files
/// were updated. Pictures, fonts and clips (a theme's background) may be kept for an hour: with
/// no-store, WebKit fetched and decoded a theme's background again for every slide, because the
/// output builds each slide afresh, so the words showed before their background (24 Nov 2026).
fn cache_policy(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "html" | "htm" | "js" | "mjs" | "css" | "json" | "map" => "no-store",
        _ => "max-age=3600",
    }
}

fn mime(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        _ => "application/octet-stream",
    }
}

async fn health(State(app): State<Shared>) -> Json<Value> {
    Json(json!({ "ok": true, "workerBasicReady": app.ready().is_some() }))
}

/// What each window last reported it shows (hub.rs `report_state`): for the release smoke test.
async fn state_reports(State(app): State<Shared>) -> Json<Value> {
    Json(app.hub.state_reports())
}

// ── Settings ────────────────────────────────────────────────────────────────

async fn get_settings(State(app): State<Shared>) -> Json<Value> {
    let mut s = app.settings.snapshot().await;
    // The OBS password never goes back to the page: only whether one is saved.
    let obs_saved = s.get("obsPassword").and_then(Value::as_str).is_some_and(|p| !p.is_empty());
    s.insert("obsPassword".into(), json!(""));
    s.insert("obsPasswordSaved".into(), json!(obs_saved));
    s.insert("appVersion".into(), json!(env!("CARGO_PKG_VERSION")));
    Json(Value::Object(s))
}

async fn post_settings(State(app): State<Shared>, Json(mut body): Json<Map<String, Value>>) -> Response {
    // Checked and saved by its own route (routes_video_control.rs).
    body.remove(crate::video_control::SETTING);
    // The operator choosing a translation ends a spoken one: nothing to put back later.
    if body.contains_key("translation") {
        crate::spoken::clear(passage_up(&app, u64::MAX));
        body.insert(crate::settings::CHURCH_TRANSLATION.into(), json!(""));
    }
    let animation_changed = body.contains_key("outputAnimation") || body.contains_key("outputAnimationSpeed");
    let obs_changed = ["obsEnabled", "obsUrl", "obsPassword"].iter().any(|k| body.contains_key(*k));
    let wording_changed = body.contains_key("sttLanguage") || body.contains_key("translation");
    let language_changed = body.contains_key("sttLanguage");
    let (s, save_error) = app.settings.merge(body).await;
    app.refresh_presentation().await;
    // Detection matches the Bible of the language spoken, and the church's own Bible in English (service_bible.rs).
    if wording_changed {
        crate::service_bible::rebuild_soon(&app);
    }
    if language_changed {
        let spoken = app.settings.str("sttLanguage").await.unwrap_or_else(|| "en-US".into());
        crate::meaning_multi::follow_language(&app, &spoken);
    }
    if obs_changed {
        let a = app.clone();
        tokio::spawn(async move { crate::routes_misc::connect_obs(&a).await });
    }
    if animation_changed {
        app.hub.broadcast(json!({
            "type": "output-transition", "target": "viewer",
            "animation": s.get("outputAnimation").cloned().unwrap_or_else(|| json!("cut")),
            "speed": s.get("outputAnimationSpeed").cloned().unwrap_or_else(|| json!(1)),
        }));
    }
    // In use either way, but not on disk: say so, so the operator knows it won't survive a restart.
    if let Some(e) = save_error {
        return crate::util::error(StatusCode::INTERNAL_SERVER_ERROR, "write_failed", format!("Settings couldn't be saved to disk ({e}). They apply until Kairo restarts."));
    }
    Json(json!({ "ok": true })).into_response()
}

// ── Detection input ─────────────────────────────────────────────────────────

async fn test_transcript(State(app): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    let Some(text) = body["text"].as_str() else { return Json(json!({ "error": "no text" })) };
    let Some((_, d)) = app.ready() else { return Json(json!({ "error": "engine not ready" })) };
    let is_final = body["isFinal"] != false;
    d.speech(&app.hub, text, is_final, 1.0, is_final, None, false);
    Json(json!({ "ok": true }))
}

async fn start_listening(State(app): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    let mut listening = app.listening.lock().await;
    if listening.as_ref().is_some_and(|l| !l.alive()) {
        *listening = None;
    }
    if listening.is_some() {
        return Json(json!({ "error": "Already listening" }));
    }
    crate::offline::begin_start();
    let spoken = app.settings.str("sttLanguage").await.unwrap_or_else(|| "en-US".into());
    if let Some((bible, _)) = app.ready() {
        let bible = bible.clone();
        // The Bible itself, not its knowledge now: knowledge rebuilt for another language mustn't be kept alive here.
        crate::interpretation::with(|i| i.set_known(std::sync::Arc::new(move |w: &str| bible.k().lexicon.vocab().id(w).is_some())));
        crate::meaning_multi::follow_language(&app, &spoken);
    }
    crate::interpretation::with(|i| i.reset(&spoken));
    crate::music::reset();
    // Which recogniser this run used, so two runs of the same audio can be told apart in the log.
    crate::routes::write_debug_global("server:listening", json!({
        "engine": if crate::offline::coreml() { "coreml" } else { "onnx" },
        "language": spoken,
    }));
    match crate::offline::start(app.clone()).await {
        Ok(session) => {
            *listening = Some(session);
            *crate::util::lock(&app.keep_awake) = Some(crate::awake::KeepAwake::hold());
            // The page asked for the input to be captured here (native_audio.rs): open it. If it
            // can't be, the answer says so and the page captures it itself, as before.
            let mut native = Value::Null;
            if let Some(want) = body.get("nativeInput").and_then(|v| v.as_str()) {
                native = open_capture(&app, want).await;
            }
            // Stop was pressed while this start was connecting: what was started is stopped again.
            if crate::offline::start_cancelled() {
                end_session(&app, &mut listening).await;
                return Json(json!({ "cancelled": true }));
            }
            Json(json!({ "ok": true, "native": native }))
        }
        Err(e) => {
            if e["cancelled"] == true {
                crate::offline::stopped(&app).await;
            }
            Json(e)
        }
    }
}

/// The Settings meter while not listening: `{ input, on }` opens that input here only to report
/// its level (input-level broadcasts); `{ on: false }` closes it. While listening the meter
/// follows the listening capture instead.
async fn audio_preview(State(app): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    let prev = crate::util::lock(&app.capture_preview).take();
    if let Some(c) = prev { let _ = tokio::task::spawn_blocking(move || c.stop()).await; }
    if body["on"] != json!(true) || crate::util::lock(&app.capture).is_some() {
        return Json(json!({ "ok": true }));
    }
    let want = body["input"].as_str().unwrap_or("").to_string();
    // Opening a device can wait seconds: off the async workers, as open_capture does.
    let a = app.clone();
    match tokio::task::spawn_blocking(move || crate::native_audio::start(a, &want, false)).await {
        Ok(Ok(c)) => { let device = c.device.clone(); *crate::util::lock(&app.capture_preview) = Some(c); Json(json!({ "ok": true, "device": device })) }
        Ok(Err(e)) => Json(json!({ "error": e })),
        Err(_) => Json(json!({ "error": "the input couldn't be opened here" })),
    }
}

/// Opens `want` (the system default when empty) as the listening capture, replacing any open
/// one: `{ device }` or `{ error }`.
async fn open_capture(app: &Shared, want: &str) -> Value {
    let old = crate::util::lock(&app.capture).take();
    if let Some(c) = old { let _ = tokio::task::spawn_blocking(move || c.stop()).await; }
    let prev = crate::util::lock(&app.capture_preview).take();
    if let Some(c) = prev { let _ = tokio::task::spawn_blocking(move || c.stop()).await; }
    let (a, w) = (app.clone(), want.to_string());
    let started = tokio::task::spawn_blocking(move || crate::native_audio::start(a, &w, true)).await;
    match started {
        Ok(Ok(c)) => {
            let device = c.device.clone();
            *crate::util::lock(&app.capture) = Some(c);
            write_debug_global("server:native-capture", json!({ "device": device }));
            json!({ "device": device })
        }
        Ok(Err(e)) => {
            write_debug_global("server:native-capture-failed", json!({ "error": e, "wanted": want }));
            json!({ "error": e })
        }
        Err(_) => json!({ "error": "the input couldn't be opened here" }),
    }
}

/// `{ input }`: (re)open the listening capture on that input while listening.
async fn capture_open(State(app): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    Json(open_capture(&app, body["input"].as_str().unwrap_or("")).await)
}

async fn capture_stop(State(app): State<Shared>) -> Json<Value> {
    let c = crate::util::lock(&app.capture).take();
    if let Some(c) = c { let _ = tokio::task::spawn_blocking(move || c.stop()).await; }
    Json(json!({ "ok": true }))
}

/// Whether the server is capturing the input (a window opened mid-session asks).
async fn capture_status(State(app): State<Shared>) -> Json<Value> {
    let device = crate::util::lock(&app.capture).as_ref().map(|c| c.device.clone());
    Json(json!({ "native": device }))
}

/// The sound inputs the server can capture itself, by name.
async fn audio_inputs() -> Json<Value> {
    let names = tokio::task::spawn_blocking(crate::native_audio::inputs).await.unwrap_or_default();
    Json(json!({ "inputs": names }))
}

/// Stops the capture and the listening session, and lets the screen keep sleeping again.
async fn end_session(app: &Shared, listening: &mut Option<crate::offline::Session>) {
    let capture = crate::util::lock(&app.capture).take();
    if let Some(c) = capture {
        let _ = tokio::task::spawn_blocking(move || c.stop()).await;
    }
    if let Some(s) = listening.take() {
        s.stop().await;
        crate::offline::stopped(app).await;
    }
    crate::util::lock(&app.keep_awake).take();
}

async fn stop_listening(State(app): State<Shared>) -> Json<Value> {
    // A start still connecting holds the listening lock while its model loads (up to a minute for a Lab test model): it is
    // told to give up, and stops itself within a moment, so Stop answers at once.
    crate::offline::cancel_start();
    let Ok(mut listening) = app.listening.try_lock() else {
        return Json(json!({ "ok": true, "cancelled": true }));
    };
    end_session(&app, &mut listening).await;
    drop(listening);
    // The service's one-page summary, from what was logged (service_report.rs). Written after the
    // log thread has caught up with the last lines.
    let data = app.cfg.app_data_dir.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        if let Ok(Some(path)) = tokio::task::spawn_blocking(move || crate::service_report::write(&data)).await {
            eprintln!("[Server] Service summary: {}", path.display());
        }
    });
    Json(json!({ "ok": true }))
}

/// The newest service summary (service_report.rs), as text.
async fn service_report(State(app): State<Shared>) -> Json<Value> {
    let data = app.cfg.app_data_dir.clone();
    let text = tokio::task::spawn_blocking(move || crate::service_report::latest(&data)).await.ok().flatten();
    Json(json!({ "text": text }))
}

// ── Lookups and search ──────────────────────────────────────────────────────

fn not_ready() -> Response {
    crate::util::error(StatusCode::SERVICE_UNAVAILABLE, "not_ready", "The detection engine is still loading.")
}

async fn lookup(State(app): State<Shared>, Json(body): Json<Value>) -> Response {
    let Some((bible, _)) = app.ready() else { return not_ready() };
    let (Some(book), Some(chapter)) = (body["book"].as_str(), body["chapter"].as_u64()) else {
        return crate::util::bad_request("book and chapter required");
    };
    let verse = body["verse"].as_u64();
    match (verse, body["verseEnd"].as_u64()) {
        (Some(v), Some(e)) if e != v => {
            let results: Vec<Value> = bible.range(book, chapter, v, e).into_iter().map(|id| bible.verse_json(id, 1.0, "direct")).collect();
            Json(json!({ "results": results })).into_response()
        }
        (Some(v), _) => Json(json!({ "result": bible.find(book, chapter, v).map(|id| bible.verse_json(id, 1.0, "direct")) })).into_response(),
        _ => crate::util::bad_request("verse required"),
    }
}

/// A typed reference ("john 3 16", "rom 8:28-30"), tried as spoken and then
/// with "chapter" put after each leading word.
/// POST /api/slides/scripture {texts: [..]} → {refs: [[{book, chapter, verse,
/// verseEnd, raw}], ..]}: the scripture references written on each slide of a
/// deck ("– Eph. 2:6-8", "Matt. 21:23-27/ Mak. 11:28-33"), for the slide
/// follower and its verse buttons to line up with what is read and detected.
async fn slides_scripture(State(app): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    static WRITTEN: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?:\b[1-3]\s?)?\b[A-Za-z]{2,}\.?\s*\d{1,3}\s*:\s*\d{1,3}(?:\s*[-–]\s*\d{1,3})?").expect("reference pattern")
    });
    let Some((bible, _)) = app.ready() else { return Json(json!({ "refs": [] })) };
    let texts = body["texts"].as_array().cloned().unwrap_or_default();
    let refs: Vec<Value> = texts
        .iter()
        .map(|t| {
            let text = t.as_str().unwrap_or("");
            let found: Vec<Value> = WRITTEN
                .find_iter(text)
                .filter_map(|m| {
                    let raw = m.as_str();
                    let c = typed_reference(bible, &raw.replace('–', "-"))?;
                    let (verse, end) = match &c.verses {
                        Verses::One(v) => (*v, *v),
                        Verses::Span(a, b) => (*a, *b),
                        Verses::Spans(s) => (s.first()?.0, s.last()?.1),
                        Verses::Chapter => return None,
                    };
                    Some(json!({ "book": c.book.name(), "chapter": c.chapter, "verse": verse, "verseEnd": end, "raw": raw }))
                })
                .collect();
            Value::Array(found)
        })
        .collect();
    Json(json!({ "refs": refs }))
}

pub(crate) fn typed_reference(app: &crate::bible::Bible, query: &str) -> Option<kairo_detect::reference::Citation> {
    let q: String = query.trim().to_lowercase().chars().map(|c| if ".,!?;".contains(c) { ' ' } else { c }).collect();
    let k = app.k();
    let parser = k.parser(Lang::En);
    if let Some(c) = parser.parse_one(&q, Active::default()) {
        return Some(c);
    }
    let words: Vec<&str> = q.split_whitespace().collect();
    if words.len() <= 8 && !words.contains(&"chapter") {
        for i in 1..words.len() {
            let t = [&words[..i], &["chapter"], &words[i..]].concat().join(" ");
            if let Some(c) = parser.parse_one(&t, Active::default()) {
                return Some(c);
            }
        }
    }
    None
}

pub(crate) fn citation_verses(bible: &crate::bible::Bible, c: &kairo_detect::reference::Citation) -> Vec<VerseId> {
    let book = c.book.name();
    let chapter = c.chapter as u64;
    // "Romans 8:28 – 9:5": `verses` holds the first chapter's part, `through` where the range ends.
    if let (Some((end_chapter, end_verse)), Verses::Span(a, _) | Verses::One(a)) = (c.through, &c.verses) {
        let mut all = bible.range(book, chapter, *a as u64, u64::MAX);
        for ch in chapter + 1..end_chapter as u64 {
            all.extend(bible.chapter(book, ch));
        }
        all.extend(bible.range(book, end_chapter as u64, 1, end_verse as u64));
        return all;
    }
    match &c.verses {
        Verses::Chapter => bible.chapter(book, chapter),
        Verses::One(v) => bible.find(book, chapter, *v as u64).into_iter().collect(),
        Verses::Span(a, b) => bible.range(book, chapter, *a as u64, *b as u64),
        Verses::Spans(s) => s.iter().flat_map(|(a, b)| bible.range(book, chapter, *a as u64, *b as u64)).collect(),
    }
}

async fn search(State(app): State<Shared>, Json(body): Json<Value>) -> Response {
    let Some((bible, d)) = app.ready() else { return not_ready() };
    let Some(query) = body["query"].as_str().filter(|q| !q.trim().is_empty()) else {
        return crate::util::bad_request("query required");
    };
    if let Some(c) = typed_reference(bible, query) {
        let verses = citation_verses(bible, &c);
        if !verses.is_empty() {
            let json_verses: Vec<Value> = verses.iter().map(|v| bible.verse_json(*v, 1.0, "direct")).collect();
            let method = if matches!(c.verses, Verses::One(_)) { "reference" } else { "range" };
            if let Some(&v) = verses.first() {
                crate::learned::operator_put_up(v);
            }
            d.send(Event::OperatorCited(verses));
            let mut out = json!({ "result": json_verses[0], "method": method });
            if method == "range" {
                out["range"] = json!(json_verses);
            }
            return Json(out).into_response();
        }
    }
    let limit = body["limit"].as_u64().unwrap_or(8) as usize;
    let p = app.presentation.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
    let mut results: Vec<Value> = bible.search_shown(query, limit, &p.translation, &p.language).into_iter().map(|v| bible.verse_json(v, 0.9, "text")).collect();
    present(&app, bible, &mut results);
    Json(json!({ "results": results, "method": "text" })).into_response()
}

async fn search_lookup(State(app): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    let query = body["query"].as_str().unwrap_or("").trim().to_string();
    let limit = body["limit"].as_u64().unwrap_or(30).clamp(1, 60) as usize;
    let Some((bible, _)) = app.ready().filter(|_| !query.is_empty()) else { return Json(json!({ "results": [], "reference": false })) };
    let mut out: Vec<Value> = Vec::new();
    let mut reference = false;
    if let Some(c) = typed_reference(bible, &query) {
        for v in citation_verses(bible, &c).into_iter().take(limit) {
            let mut j = bible.verse_json(v, 1.0, "direct");
            j["match"] = json!("reference");
            out.push(j);
        }
        reference = !out.is_empty();
    }
    // The Add dialog can ask for another version than the operator's own without changing it.
    let p = app.presentation.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
    let translation = body["translation"].as_str().filter(|t| !t.is_empty()).unwrap_or(&p.translation);
    if !reference {
        for v in bible.search_shown(&query, limit, translation, &p.language) {
            let mut j = bible.verse_json(v, 0.9, "text");
            j["match"] = json!("words");
            out.push(j);
        }
    }
    bible.apply_translation(&mut out, translation);
    bible.apply_language(&mut out, &p.language);
    Json(json!({ "results": out, "reference": reference }))
}

async fn search_suggest(State(app): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    let query = body["query"].as_str().unwrap_or("").trim().to_string();
    let Some((bible, _)) = app.ready().filter(|_| query.split_whitespace().count() >= 3) else { return Json(json!({ "results": [] })) };
    let k = bible.k();
    let parser = k.parser(Lang::En);
    let q: String = query.to_lowercase().chars().map(|c| if ".,!?;".contains(c) { ' ' } else { c }).collect();
    let mut out: Vec<Value> = Vec::new();
    if let Some(c) = parser.parse_one(&q, Active::default()) {
        if let Verses::One(v) = c.verses {
            if let Some(id) = bible.find(c.book.name(), c.chapter as u64, v as u64) {
                let mut j = bible.verse_json(id, 1.0, "direct");
                j["match"] = json!("reference");
                out.push(j);
            }
        }
    }
    if out.is_empty() {
        // The verse's words in its order, gaps allowed: "cast not therefore away your confidence" finds
        // Hebrews 10:35 ("cast not away therefore"), "all things have become new" 2 Corinthians 5:17.
        // It matches across wordings, so keep only verses whose shown text has the words typed (one may differ).
        let words: Vec<String> = kairo_detect::lexical::text::norm(&query).split_whitespace().map(str::to_string).collect();
        for h in kairo_detect::lexical::verbatim_in_order(&k.lexicon, &query, 3, 30) {
            let mut j = [bible.verse_json(h.verse, h.score, "verbatim")];
            present(&app, bible, &mut j);
            let [mut j] = j;
            let shown = kairo_detect::lexical::text::norm(j["text"].as_str().unwrap_or(""));
            let shown: std::collections::HashSet<&str> = shown.split_whitespace().collect();
            if words.iter().filter(|w| !shown.contains(w.as_str())).count() <= 1 {
                j["match"] = json!("phrase");
                out.push(j);
            }
            if out.len() == 6 {
                break;
            }
        }
    }
    present(&app, bible, &mut out);
    Json(json!({ "results": out }))
}

/// The church's translation and language on verses the operator will see.
pub(crate) fn present(app: &Shared, bible: &crate::bible::Bible, verses: &mut [Value]) {
    let p = app.presentation.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
    bible.apply_translation(verses, &p.translation);
    bible.apply_language(verses, &p.language);
}

// ── Ranges ──────────────────────────────────────────────────────────────────

async fn range_next(State(app): State<Shared>) -> Json<Value> {
    let Some((_, d)) = app.ready() else { return Json(json!({ "ok": false, "reason": "no range active" })) };
    let active = crate::util::lock(&app.hub.live).range_state.clone();
    if active.is_none() {
        return Json(json!({ "ok": false, "reason": "no range active" }));
    }
    d.send(Event::RangeNext);
    Json(json!({ "ok": true, "verse": active.and_then(|r| r["next"]["reference"].as_str().map(str::to_string)) }))
}

/// Settings → Bible → Learned from your services (learned.rs).
async fn learned() -> Json<Value> {
    Json(crate::learned::summary())
}

async fn learned_forget() -> Json<Value> {
    crate::learned::forget();
    Json(crate::learned::summary())
}

/// Previous / Next under the monitor (owner, 2026-10-30): the verse before what is up, or after it,
/// across a chapter's end; Next inside a cited range moves the range as its own button did. A range
/// shows a verse at a time (owner, 2026-11-01), so what is up is the first verse sent: a range
/// called "Luke 10:1-2 and 17-19" and still on 10:1 steps to 10:2, not past 10:19.
async fn verse_step(State(app): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    let Some((bible, d)) = app.ready() else { return Json(json!({ "ok": false, "reason": "still loading" })) };
    let forward = body["dir"].as_i64().unwrap_or(1) >= 0;
    let (now, range_refs) = {
        let l = crate::util::lock(&app.hub.live);
        let refs: Vec<String> = l.range_state.as_ref().and_then(|r| r["refs"].as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
        (l.screen_now.clone(), refs)
    };
    let verses = now.as_ref().and_then(|n| n["verses"].as_array().cloned()).unwrap_or_default();
    let edge = verses.first();
    let Some((book, chapter, verse)) = edge.and_then(|v| Some((v["book"].as_str()?.to_string(), v["chapter"].as_u64()?, v["verse"].as_u64()?))) else {
        return Json(json!({ "ok": false, "reason": "no verse on screen" }));
    };
    // The passage steps only while one of its verses is on screen. A verse put up by hand in the
    // middle of it steps from that verse (owner, 2026-11-04: John 3:16 up during Luke 10:1-5 →
    // Next is John 3:17); the passage resumes once one of its verses is up again.
    let in_range = bible.find(&book, chapter, verse).is_some_and(|id| range_refs.contains(&bible.reference(id)));
    if forward && in_range {
        d.send(Event::RangeNext);
        return Json(json!({ "ok": true }));
    }
    let step = if forward {
        bible.find(&book, chapter, verse + 1).or_else(|| bible.find(&book, chapter + 1, 1))
    } else if verse > 1 {
        bible.find(&book, chapter, verse - 1)
    } else {
        // The last verse of the chapter before.
        let last = chapter.checked_sub(1).filter(|c| *c > 0).map(|c| bible.chapter(&book, c));
        last.and_then(|vs| vs.last().copied())
    };
    let Some(v) = step else { return Json(json!({ "ok": false, "reason": if forward { "last verse of the book" } else { "first verse of the book" } })) };
    // Back inside a cited range: the window sends it as a range card's Send does (the range stays,
    // its position moves); anywhere else it's the operator citing that verse.
    // (Only when the verse it lands on is in the passage too: Back from its first verse is an
    // ordinary step, or the passage's position wouldn't move with it.)
    if in_range && range_refs.contains(&bible.reference(v)) {
        let mut list = vec![bible.verse_json(v, 1.0, "direct")];
        present(&app, bible, &mut list);
        return Json(json!({ "ok": true, "inRange": true, "send": list.remove(0) }));
    }
    d.send(Event::OperatorStep(v));
    Json(json!({ "ok": true, "verse": bible.reference(v) }))
}

// ── The church's songs, for the engine to hear which one is sung (kairo-detect songs.rs) ────────

static PLANNED_SENT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static SONGS_SENT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static SLIDES_SENT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Whether this is what the engine was last given (by a hash of its JSON); remembers it when it is not.
fn unchanged<T: serde::Serialize>(last: &std::sync::atomic::AtomicU64, what: &T) -> bool {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    serde_json::to_string(what).unwrap_or_default().hash(&mut h);
    let v = h.finish() | 1;   // never 0, the "nothing sent yet" value
    last.swap(v, std::sync::atomic::Ordering::Relaxed) == v
}

/// `{ songs: [{ id, title, author, lang?, lines: [text] }] }`: replaces the last set. Cut, not refused, when it is huge.
/// What this computer can run, and the engine it is suited to.
async fn capability_get() -> Json<Value> {
    let c = crate::capability::detect();
    let tier = crate::capability::tier(&c);
    Json(json!({ "capability": c, "suited_to": tier, "suited_to_text": tier.describe() }))
}

fn song_entries(b: &Value, most: usize) -> Vec<kairo_detect::songs::SongEntry> {
    let text = |v: &Value, n: usize| v.as_str().unwrap_or("").chars().take(n).collect::<String>();
    b["songs"]
        .as_array()
        .into_iter()
        .flatten()
        .take(most)
        .map(|s| kairo_detect::songs::SongEntry {
            id: text(&s["id"], 200),
            title: text(&s["title"], 300),
            author: text(&s["author"], 300),
            lang: s["lang"].as_str().map(|l| l.chars().take(12).collect()),
            lines: s["lines"].as_array().into_iter().flatten().take(1000).map(|l| text(l, 600)).collect(),
        })
        .collect()
}

/// `{ songs }` as `songs_set` takes them: the songs of the open playlist, which are looked for first.
async fn planned_songs_set(State(app): State<Shared>, Json(b): Json<Value>) -> Json<Value> {
    let Some((_, d)) = app.ready() else { return Json(json!({ "ok": false })) };
    let songs = song_entries(&b, 1000);
    let n = songs.len();
    if unchanged(&PLANNED_SENT, &songs) {
        return Json(json!({ "ok": true, "songs": n, "unchanged": true }));
    }
    d.send(Event::SongsPlanned(songs));
    Json(json!({ "ok": true, "songs": n }))
}

async fn songs_set(State(app): State<Shared>, Json(b): Json<Value>) -> Json<Value> {
    let Some((_, d)) = app.ready() else { return Json(json!({ "ok": false })) };
    let songs = song_entries(&b, 20_000);
    let n = songs.len();
    // The page sends the set at every load, library change and start; the engine (and the log that records what it was given, which
    // a replay needs) takes it only when it differs from the last.
    if unchanged(&SONGS_SENT, &songs) {
        return Json(json!({ "ok": true, "songs": n, "unchanged": true }));
    }
    d.send(Event::SongsSet(songs));
    Json(json!({ "ok": true, "songs": n }))
}

// ── The slides to find from speech (kairo-detect slides.rs) ─────────────────────────────────────

/// `{ on?, slides: [{ key, auto, song, item, text }], decks: [{ id, opening }], exclude: [item ids] }`: replaces the last set; `on` switches
/// slide lookup (the page's auto-follow). Cut, not refused, when it is huge.
async fn slides_set(State(app): State<Shared>, Json(b): Json<Value>) -> Json<Value> {
    let Some((_, d)) = app.ready() else { return Json(json!({ "ok": false })) };
    let text = |v: &Value, n: usize| v.as_str().unwrap_or("").chars().take(n).collect::<String>();
    let slides: Vec<kairo_detect::slides::SlideEntry> = b["slides"]
        .as_array()
        .into_iter()
        .flatten()
        .take(50_000)
        .map(|s| kairo_detect::slides::SlideEntry { key: text(&s["key"], 300), auto: s["auto"].as_bool().unwrap_or(false), song: s["song"].as_bool().unwrap_or(false), item: text(&s["item"], 200), text: text(&s["text"], 4000) })
        .collect();
    let decks: Vec<kairo_detect::slides::DeckEntry> = b["decks"].as_array().into_iter().flatten().take(5_000).map(|s| kairo_detect::slides::DeckEntry { id: text(&s["id"], 200), opening: text(&s["opening"], 4000) }).collect();
    let exclude: Vec<String> = b["exclude"].as_array().into_iter().flatten().take(100).map(|s| text(s, 200)).collect();
    let n = slides.len();
    if unchanged(&SLIDES_SENT, &(&slides, &decks, &exclude)) {
        if let Some(on) = b["on"].as_bool() {
            d.send(Event::SlideLookup(on));
        }
        return Json(json!({ "ok": true, "slides": n, "unchanged": true }));
    }
    d.send(Event::SlidesSet { slides, decks, exclude });
    if let Some(on) = b["on"].as_bool() {
        d.send(Event::SlideLookup(on));
    }
    Json(json!({ "ok": true, "slides": n }))
}

// ── A live slide deck, followed by the engine's reading rules (kairo-detect engine/deck.rs) ─────

/// The live deck: `{ deck, slides: [words of each slide], index }`. The engine answers with
/// `{ type: "slide-follow", deck, index }` when the speaker reaches another slide.
async fn deck_set(State(app): State<Shared>, Json(b): Json<Value>) -> Json<Value> {
    let Some((_, d)) = app.ready() else { return Json(json!({ "ok": false })) };
    let deck = b["deck"].as_str().unwrap_or("").chars().take(120).collect::<String>();
    // A deck as the page has it; a long one is cut, not refused (each slide's words, at most 4000 characters).
    let slides: Vec<String> = b["slides"].as_array().into_iter().flatten().take(2000).map(|t| t.as_str().unwrap_or("").chars().take(4000).collect()).collect();
    let current = b["index"].as_u64().unwrap_or(0) as usize;
    d.send(Event::DeckSet { deck, slides, current });
    Json(json!({ "ok": true }))
}

/// The operator put this slide up: the deck follows on from there.
async fn deck_at(State(app): State<Shared>, Json(b): Json<Value>) -> Json<Value> {
    if let (Some((_, d)), Some(i)) = (app.ready(), b["index"].as_u64()) {
        d.send(Event::DeckAt(i as usize));
    }
    Json(json!({ "ok": true }))
}

async fn deck_clear(State(app): State<Shared>) -> Json<Value> {
    if let Some((_, d)) = app.ready() {
        d.send(Event::DeckClear);
    }
    Json(json!({ "ok": true }))
}

async fn range_clear(State(app): State<Shared>) -> Json<Value> {
    if let Some((_, d)) = app.ready() {
        d.send(Event::RangeClear);
    }
    Json(json!({ "ok": true }))
}

async fn range_jump(State(app): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    let Some((bible, d)) = app.ready() else { return Json(json!({ "ok": false, "reason": "no range active" })) };
    let v = body["book"].as_str().and_then(|b| bible.find(b, body["chapter"].as_u64().unwrap_or(0), body["verse"].as_u64().unwrap_or(0)));
    match v {
        Some(v) => {
            d.send(Event::RangeJump(v));
            Json(json!({ "ok": true }))
        }
        None => Json(json!({ "ok": false, "reason": "verse not in active range" })),
    }
}

// ── The output: slides, layers, media, timers ───────────────────────────────

fn clean_next(next: &Value) -> Value {
    if !next.is_object() {
        return Value::Null;
    }
    let s = |k: &str, n: usize| next[k].as_str().unwrap_or("").chars().take(n).collect::<String>();
    json!({ "text": s("text", 2000), "reference": s("reference", 200), "label": s("label", 60), "group": s("group", 80), "image": next["image"].as_bool().unwrap_or(false) })
}

/// Is a Live Queue slide really a Bible passage — one the Bible layer should
/// show instead? Only when the slide IS the passage: it opens with a
/// reference ("Romans 8:28 And we know…"), is nothing but a reference
/// ("Joel 2:1-11"), or its whole text is a verse word for word. A statement
/// that cites a verse at the end ("…lost it to abuse – Gen. 3:1-19") is a
/// slide like any other.
fn is_scripture_slide(bible: &crate::bible::Bible, verse: &Value) -> bool {
    let text = format!("{} {}", verse["reference"].as_str().unwrap_or(""), verse["text"].as_str().unwrap_or(""));
    let words: Vec<&str> = text.split_whitespace().collect();
    if words.is_empty() {
        return false;
    }
    let k = bible.k();
    let parser = k.parser(Lang::En);
    let cites = |t: &str| parser.parse_all(t, Active::default()).into_iter().any(|c| !matches!(c.verses, Verses::Chapter));
    let opening = words.iter().take(4).copied().collect::<Vec<_>>().join(" ");
    if cites(&opening) {
        return true;
    }
    words.len() >= 6
        && kairo_detect::lexical::verbatim(&bible.k().lexicon, &words.join(" "), 6, 1).first().is_some_and(|h| h.score >= 0.95)
}

/// Puts a Live Queue slide (or a verse) up. Returns where it landed.
pub(crate) async fn send_service_slide(app: &Shared, mut verse: Value, look: Value, auto: bool, follow: bool, next: Value) -> &'static str {
    // A real verse has a book and a chapter; a playlist slide is sent as
    // book "Service", chapter 0 (display.html tells them apart the same way).
    let is_bible = verse["book"].as_str().is_some_and(|b| !b.is_empty() && b != "Service") && verse["chapter"].as_u64().unwrap_or(0) > 0;
    // A verse sent by hand (search, the Bible tab) carries no version label: the translation chosen,
    // shown after its reference on screen ("Ezekiel 12:21 (NLT)").
    if is_bible && verse["translation"].as_str().is_none_or(str::is_empty) && verse.is_object() {
        let p = app.presentation.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
        verse["translation"] = json!(p.translation.to_uppercase());
    }
    // The slide follower leaves a playlist Scripture item to Bible detection, now that it goes out as its verse too.
    if follow && is_bible && verse["method"] == "service" {
        eprintln!("[Service] Follower skipped a scripture item — Bible detection handles it");
        return "scripture-slide";
    }
    if follow && !is_bible {
        if let Some((bible, _)) = app.ready() {
            if is_scripture_slide(bible, &verse) {
                eprintln!("[Service] Follower skipped a scripture slide — Bible detection handles it");
                return "scripture-slide";
            }
        }
    }
    // A verse goes on the Bible layer and a slide on the slide layer, each when it is broadcast below; neither touches the other.
    if let Some((bible, d)) = app.ready() {
        match verse["book"].as_str().and_then(|b| bible.find(b, verse["chapter"].as_u64().unwrap_or(0), verse["verse"].as_u64().unwrap_or(0))) {
            // The next part of a long verse that is already up (app_range.js stepVersePart): not another send.
            Some(_) if verse["slideStyle"]["__part"].is_u64() => {}
            Some(v) => {
                d.send(Event::OperatorSent(v));
                // A verse the slide follower put up is not the operator's choice: it teaches no book word.
                if !auto {
                    crate::learned::operator_put_up(v);
                }
                crate::learned::shown(v);
                song_live(app, false);
                crate::util::lock(&app.log).shown.push(crate::notes::Shown { verse: v, at: epoch_ms(), how: crate::notes::How::Cited });
            }
            None if !is_bible => {
                // A slide holds nothing back: scripture read over it goes up as it would over a blank screen.
                // (Whether a song is up still tells the interpreter to stand down.)
                song_live(app, verse["songSlide"] == true);
            }
            None => {}
        }
    }
    app.hub.broadcast(slide_message(&verse, &look, &next, epoch_ms()));
    crate::lighting::screen_live(&look);
    crate::mood::from_look(&look);
    "sent"
}

async fn service_send(State(app): State<Shared>, Json(body): Json<Value>) -> Response {
    let verse = body["verse"].clone();
    if verse.is_null() {
        return crate::util::bad_request("No slide provided");
    }
    let landed = send_service_slide(&app, verse, body["look"].clone(), body["auto"] == true, body["follow"] == true, clean_next(&body["next"])).await;
    Json(json!({ "ok": true, "skipped": if landed == "scripture-slide" { json!("scripture") } else { Value::Null } })).into_response()
}

async fn send_media(State(app): State<Shared>, Json(body): Json<Value>) -> Response {
    let (Some(src), Some(kind)) = (body["src"].as_str(), body["kind"].as_str()) else {
        return crate::util::bad_request("src and kind required");
    };
    let fit = body["fit"].as_str().unwrap_or("contain");
    // One of Kairo's own backgrounds goes out in its three colours: kept only as three #rrggbb codes.
    let tint = body["tint"].as_array().filter(|t| t.len() == 3 && t.iter().all(is_hex_colour)).cloned().map(Value::Array).unwrap_or(Value::Null);
    app.hub.broadcast(json!({ "type": "media", "target": "viewer", "src": src, "kind": kind, "fit": fit, "tint": tint, "loop": body["loop"] != false, "timestamp": epoch_ms() }));
    Json(json!({ "ok": true })).into_response()
}

fn is_hex_colour(v: &Value) -> bool {
    v.as_str().is_some_and(|s| s.len() == 7 && s.starts_with('#') && s[1..].bytes().all(|b| b.is_ascii_hexdigit()))
}

async fn send_timer(State(app): State<Shared>, Json(b): Json<Value>) -> Json<Value> {
    if b["clear"] == true {
        // A window noticing that the segment before has stopped asks for the screen to be cleared; with another
        // segment now running that would wipe its countdown, so it is ignored.
        if app.segments.has_live() {
            return Json(json!({ "ok": true, "kept": true }));
        }
        app.hub.broadcast(json!({ "type": "timer-slide", "target": "viewer", "clear": true }));
    } else if b["resend"] == true && app.hub.timer_off() {
        // An edit to a countdown that was cleared from the screens: it stays off them.
        return Json(json!({ "ok": true, "kept": true }));
    } else {
        let or_null = |k: &str| if b[k].is_null() { Value::Null } else { b[k].clone() };
        app.hub.broadcast(json!({
            "type": "timer-slide", "target": "viewer",
            "look": or_null("look"), "style": if b["style"].is_object() { b["style"].clone() } else { json!({}) },
            "label": or_null("label"), "timerText": b["timerText"].as_str().unwrap_or("0:00"),
            "scenes": or_null("scenes"), "pace": or_null("pace"), "resend": b["resend"] == true, "timestamp": epoch_ms(),
        }));
    }
    Json(json!({ "ok": true }))
}

/// Clears a layer, and only that layer: `bible` takes the verse down and the slide layer beneath it is simply there;
/// `slide` clears the slide and leaves a verse up. `all` clears every layer. The running segment is not stopped: its
/// countdown leaves the screens and goes on for the operator and the Monitors (`Live::timer_off`).
pub(crate) async fn clear_layer(app: &Shared, layer: &str) -> Value {
    if layer == "timer" || layer == "all" {
        for id in app.triggers.active_clocks() {
            app.triggers.stop(&id);
        }
    }
    app.hub.broadcast(json!({ "type": "clear-layer", "target": "viewer", "layer": layer }));
    if layer == "all" {
        clear_extras(app);
    }
    app.hub.layer_state();
    // The detector hears the verse is off the screen, so the same verse can go up again.
    if layer == "bible" || layer == "all" {
        screen_cleared(app);
    }
    json!({})
}

/// Clear everything means everything on the screens: the overlays, the Show grid's clips and the stage message come
/// down with the layers. A screen's own background (set in Screens, or by a mood) is its look, not something shown, and stays.
fn clear_extras(app: &Shared) {
    app.overlays.clear_live();
    crate::overlays::changed(app);
    let none = json!({ "*": { "background": null, "motion": null } });
    app.hub.remember_look_part("clips", &none);
    app.hub.broadcast(json!({ "type": "look-update", "clips": none }));
    if !crate::util::lock(&app.hub.live).monitor_message.is_empty() {
        app.hub.broadcast(json!({ "type": "monitor-message", "text": "", "to": "monitors" }));
    }
}

fn screen_cleared(app: &Shared) {
    if let Some((_, d)) = app.ready() {
        d.send(Event::ScreenCleared);
    }
}

async fn clear_layer_route(State(app): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    let layer = body["layer"].as_str().unwrap_or("all").to_string();
    let mut out = clear_layer(&app, &layer).await;
    out["ok"] = json!(true);
    Json(out)
}

/// Back pressed soon after Kairo put a verse up by itself: most likely a wrong send. Logged
/// (debug.log "server:likely-wrong-send", and server.log) with what was taken down and how it was
/// found, so real services show which detections go wrong.
const LIKELY_WRONG_WITHIN_MS: u64 = 20_000;

fn note_likely_wrong_send(app: &Shared, undone: Option<&Value>, restored: Option<&Value>) {
    let Some(m) = undone else { return };
    if m["type"] != "detection" { return; }
    let method = m["method"].as_str().unwrap_or("");
    // Sent by the operator (search, a click), not by detection.
    if method.is_empty() || method == "service" { return; }
    let at = m["timestamp"].as_u64().unwrap_or(0);
    let on_screen = epoch_ms().saturating_sub(at);
    if at == 0 || on_screen > LIKELY_WRONG_WITHIN_MS { return; }
    let reference = m["verses"][0]["reference"].as_str().unwrap_or("").to_string();
    let back_to = restored.and_then(|r| r["verses"][0]["reference"].as_str()).unwrap_or("").to_string();
    eprintln!("[Detect] Back {:.1}s after {reference} went up by itself ({method}): likely a wrong send", on_screen as f64 / 1000.0);
    if let Some((bible, _)) = app.ready() {
        let v = &m["verses"][0];
        if let Some(id) = bible.find(v["book"].as_str().unwrap_or(""), v["chapter"].as_u64().unwrap_or(0), v["verse"].as_u64().unwrap_or(0)) {
            crate::learned::taken_down(id, method);
        }
    }
    write_debug_line(app, "server:likely-wrong-send", json!({
        "reference": reference, "method": method, "score": m["topScore"], "secondsOnScreen": (on_screen as f64 / 100.0).round() / 10.0,
        "correctedFrom": m["correctedFrom"], "backTo": back_to,
    }));
}

/// Back: undoes the last change to what's on screen.
/// An output covering the operator's own screen, left with its × (display.html): the operator
/// window takes it off that screen, as choosing None for it in Room → Screens does.
async fn output_leave(State(app): State<Shared>, Json(b): Json<Value>) -> Json<Value> {
    let Some(output) = b["output"].as_str().filter(|o| !o.is_empty()) else { return Json(json!({ "ok": false })) };
    app.hub.broadcast(json!({ "type": "output-leave", "output": output }));
    Json(json!({ "ok": true }))
}

async fn output_back(State(app): State<Shared>) -> Json<Value> {
    let (prev, undone) = {
        let mut l = crate::util::lock(&app.hub.live);
        let Some(prev) = l.history.pop_back() else { return Json(json!({ "ok": false, "reason": "Nothing earlier to go back to" })) };
        (prev, l.screen_now.clone())
    };
    // Each layer goes back as it was: its content sent again, or cleared.
    let restore = |slot: &Option<Value>, layer: &str| match slot {
        Some(m) => {
            let mut m = m.clone();
            m["timestamp"] = json!(epoch_ms());
            m["restoredByBack"] = json!(true);
            app.hub.broadcast(m);
        }
        None => app.hub.broadcast(json!({ "type": "clear-layer", "target": "viewer", "layer": layer, "restoredByBack": true })),
    };
    restore(&prev.slide, "slide");
    restore(&prev.bible, "bible");
    {
        let mut l = crate::util::lock(&app.hub.live);
        l.slide = prev.slide.clone();
        l.bible = prev.bible.clone();
        l.screen_now = prev.screen.clone();
    }
    app.hub.layer_state();
    note_likely_wrong_send(&app, undone.as_ref(), prev.screen.as_ref());
    let restored_ref = prev.screen.as_ref().and_then(|s| s["verses"][0]["reference"].as_str().map(str::to_string));
    if let Some((bible, d)) = app.ready() {
        let id = |m: Option<&Value>| {
            let v = &m?["verses"][0];
            bible.find(v["book"].as_str()?, v["chapter"].as_u64()?, v["verse"].as_u64()?)
        };
        d.send(Event::Restored { up: id(prev.screen.as_ref()), taken_down: id(undone.as_ref()) });
    }
    Json(json!({ "ok": true, "restored": restored_ref }))
}

async fn media_control(State(app): State<Shared>, Json(b): Json<Value>) -> Response {
    let Some(action) = b["action"].as_str() else { return crate::util::bad_request("action required") };
    app.hub.broadcast(json!({ "type": "media-control", "target": "viewer", "action": action, "value": b["value"] }));
    Json(json!({ "ok": true })).into_response()
}

async fn audio_output(State(app): State<Shared>, Json(b): Json<Value>) -> Json<Value> {
    app.hub.broadcast(json!({ "type": "audio-output", "target": "viewer", "deviceId": if b["deviceId"].is_string() { b["deviceId"].clone() } else { Value::Null } }));
    Json(json!({ "ok": true }))
}

async fn look_apply(State(app): State<Shared>, Json(b): Json<Value>) -> Response {
    let (look, themes, layers, keying, modes) = (&b["look"], &b["themes"], &b["layers"], &b["keying"], &b["modes"]);
    let layers_out = if layers.is_object() { layers.clone() } else { Value::Null };
    let count = |v: &Value| v.as_object().map_or(0, |o| o.len());
    if modes.is_object() && look.is_null() && themes.is_null() {
        app.hub.remember_look_part("modes", modes);
        app.hub.broadcast(json!({ "type": "look-update", "modes": modes }));
        return Json(json!({ "ok": true, "outputs": count(modes) })).into_response();
    }
    if themes.is_object() {
        let msg = json!({ "type": "look-update", "themes": themes, "look": look, "layers": layers_out });
        app.hub.remember_looks(msg.clone());
        app.hub.broadcast(msg);
        return Json(json!({ "ok": true, "outputs": count(themes) })).into_response();
    }
    if layers.is_object() && look.is_null() {
        app.hub.remember_look_part("layers", layers);
        app.hub.broadcast(json!({ "type": "look-update", "layers": layers }));
        return Json(json!({ "ok": true, "outputs": count(layers) })).into_response();
    }
    // One part of the looks per output, kept so a window that opens later gets it, each sent on its own:
    //   monitors   a Monitor output's layout (a Monitor layout from Theme Studio, or none for the built-in)
    //   frames     a layout's frame (Director mode): the screen around the slide or verse
    //   fit        how a design of another shape meets the output: contain or cover (display.html canvasRect)
    //   clips      the Show grid's clip layers (Background and Motion): { "*": { background, motion } }
    //   patterns   a test pattern, drawn by the output page over everything: "grid" | null
    //   canvases   the output's part of its canvas and the canvas's own media (screens_logic.js): { part, media, empty } | null
    //   shapes     the screen's corners, mask picture and edge blends (screens_logic.js): { radius, mask, blend, gamma } | null
    //   moods      the mood that is up over the screen's own style: { overlay, words, own, overlays } | null (screens_logic.js outputStyle)
    for part in ["monitors", "frames", "fit", "clips", "patterns", "canvases", "shapes", "moods"] {
        let v = &b[part];
        if v.is_object() && look.is_null() && themes.is_null() {
            app.hub.remember_look_part(part, v);
            app.hub.broadcast(json!({ "type": "look-update", part: v }));
            return Json(json!({ "ok": true, "outputs": count(v) })).into_response();
        }
    }
    if keying.is_object() && look.is_null() {
        app.hub.remember_look_part("keying", keying);
        app.hub.broadcast(json!({ "type": "look-update", "keying": keying }));
        return Json(json!({ "ok": true, "outputs": count(keying) })).into_response();
    }
    if !look.is_object() {
        return crate::util::bad_request("No look provided");
    }
    app.hub.broadcast(json!({ "type": "look-update", "look": look, "layers": layers_out }));
    Json(json!({ "ok": true })).into_response()
}

/// A message from the booth: to the Monitor outputs (the stage), one Monitor ("monitor:<output id>"), the audience
/// screens, or both.
async fn monitor_message(State(app): State<Shared>, Json(b): Json<Value>) -> Response {
    let text: String = b["text"].as_str().unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200).collect();
    let outputs = app.settings.get("extraDisplays").await.unwrap_or(Value::Null);
    let Some(to) = message_target(b["to"].as_str(), &outputs) else {
        return crate::util::bad_request("That monitor is not one of Kairo's outputs.");
    };
    app.hub.broadcast(json!({ "type": "monitor-message", "text": text, "to": to }));
    Json(json!({ "ok": true, "text": text, "to": to })).into_response()
}

/// Who a stage message is for. One Monitor must be a Monitor Kairo has (`extraDisplays`, kind "monitor"): a note meant for
/// one is never widened to every Monitor, and an unknown one is refused (None). "out:<id>,<id>" names any set of screens
/// (the main display or an extra one); every id must be one Kairo has, or the whole request is refused.
pub(crate) fn message_target(to: Option<&str>, outputs: &Value) -> Option<String> {
    match to {
        None | Some("monitors") => Some("monitors".into()),
        Some("screens") => Some("screens".into()),
        Some("all") => Some("all".into()),
        Some(t) if t.starts_with("out:") => {
            let ids: Vec<&str> = t["out:".len()..].split(',').collect();
            let known = |id: &str| id == "display-1" || outputs.as_array().is_some_and(|l| l.iter().any(|o| o["id"].as_str() == Some(id)));
            (!ids.is_empty() && ids.iter().all(|id| known(id))).then(|| t.to_string())
        }
        Some(t) => {
            let id = t.strip_prefix("monitor:")?;
            let known = outputs.as_array().is_some_and(|l| l.iter().any(|o| o["id"].as_str() == Some(id) && o["kind"] == "monitor"));
            known.then(|| t.to_string())
        }
    }
}

/// Where debug.log is, so code without the app state (the detection thread)
/// can log too. Set once at start.
static DEBUG_LOG_PATH: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();
/// The one thread that writes debug.log, fed in order: lines land in the order they were
/// logged, and logging costs a queue push, not a thread per line (which reordered lines and
/// piled threads up under load). Any thread can log, async or not.
static DEBUG_LOG_TX: std::sync::OnceLock<std::sync::Mutex<std::sync::mpsc::Sender<(std::path::PathBuf, String)>>> = std::sync::OnceLock::new();
fn debug_log_sender() -> &'static std::sync::Mutex<std::sync::mpsc::Sender<(std::path::PathBuf, String)>> {
    DEBUG_LOG_TX.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel::<(std::path::PathBuf, String)>();
        let _ = std::thread::Builder::new().name("debug-log".into()).spawn(move || {
            use std::io::Write;
            for (path, line) in rx {
                if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
                    let _ = f.write_all(line.as_bytes());
                }
                // It keeps itself small: past 8 MB a new one starts and the older ones move up a number. Halving it
                // in place lost the start of a long run, and rewrote 2 MB on every line once full.
                if std::fs::metadata(&path).is_ok_and(|m| m.len() > DEBUG_LOG_MAX_BYTES) {
                    roll_debug_log(&path);
                }
            }
        });
        std::sync::Mutex::new(tx)
    })
}

/// debug.log rolls over to debug.log.1 past this size.
const DEBUG_LOG_MAX_BYTES: u64 = 8 * 1024 * 1024;
/// Older files kept beside it: 8 MB is about 80 minutes of a service (measured, 23 Dec 2026), so a Sunday of two
/// services is still all there, 48 MB at most.
const DEBUG_LOGS_KEPT: usize = 5;

/// debug.log becomes debug.log.1, that one debug.log.2, and so on; the oldest goes.
fn roll_debug_log(path: &std::path::Path) {
    for n in (1..DEBUG_LOGS_KEPT).rev() {
        let _ = std::fs::rename(path.with_extension(format!("log.{n}")), path.with_extension(format!("log.{}", n + 1)));
    }
    let _ = std::fs::rename(path, path.with_extension("log.1"));
}

/// Every log file there can be, oldest first.
pub(crate) fn debug_log_files(app_data: &std::path::Path) -> Vec<std::path::PathBuf> {
    let now = app_data.join("debug.log");
    (1..=DEBUG_LOGS_KEPT).rev().map(|n| now.with_extension(format!("log.{n}"))).chain([now.clone()]).collect()
}

pub(crate) fn set_debug_log_path(path: std::path::PathBuf) {
    let _ = DEBUG_LOG_PATH.set(path);
}

/// One line in debug.log (app data). A debugging aid, not an audit log: it
/// keeps itself small.
pub(crate) fn write_debug_line(app: &Shared, event: &str, data: Value) {
    write_debug_to(app.cfg.app_data_dir.join("debug.log"), event, data);
}

/// The same, from code that has no app state (needs `set_debug_log_path` first).
pub(crate) fn write_debug_global(event: &str, data: Value) {
    if let Some(path) = DEBUG_LOG_PATH.get() {
        write_debug_to(path.clone(), event, data);
    }
}

fn write_debug_to(path: std::path::PathBuf, event: &str, data: Value) {
    let line = format!("{}\n", json!({ "t": epoch_ms(), "event": event, "data": data }));
    let tx = crate::util::lock(debug_log_sender()).clone();
    let _ = tx.send((path, line));
}

async fn debug_log(State(app): State<Shared>, Json(b): Json<Value>) -> Json<Value> {
    if let Some(event) = b["event"].as_str() {
        write_debug_line(&app, &format!("client:{event}"), b["data"].clone());
    }
    Json(json!({ "ok": true }))
}

/// A song (or other non-scripture) slide going up or coming down: an interpreter is not expected while it plays.
fn song_live(app: &Shared, live: bool) {
    if let Some(change) = crate::interpretation::with(|i| i.set_song_live(live)) {
        crate::detect::announce_interpretation(&app.hub, change);
    }
}

/// A verse on screen this recently is the one the spoken translation was asked for.
const SPOKEN_FOR_SCREEN_MS: u64 = 15_000;

/// The spoken translation's passage is over: the church's translation again, the windows' selects
/// with it, and what is on screen shown in it (an operator's send may have gone up in the spoken one).
/// The verse going up belongs elsewhere than the translation asked for, or back in its passage (spoken.rs).
pub(crate) async fn restore_translation(app: &Shared, code: String) {
    write_debug_global("server:translation-restored", json!({ "code": code }));
    set_translation(app, &code, &format!("{code} for this passage")).await;
}

/// The preacher asked for another translation ("switch to the NIV", "can I have it in NLT"):
/// it becomes the translation for this passage (spoken.rs), and the verse on screen is shown again
/// in it. One this install doesn't have (the Message) is only logged.
/// Bundled, or a Bible the church added (a file, or API.Bible) under that code: an NIV of its own.
fn translation_available(app: &Shared, bible: &Bible, code: &str) -> bool {
    code == "KJV" || bible.translation_path(code).is_file() || crate::api_bible::connected(&app.cfg.app_data_dir, code).is_some()
}

/// A saved translation whose Bible is gone (NIV, NLT, ESV, NASB and NKJV stopped shipping, 2026-10; a Bible
/// removed in Settings) goes back to the KJV, so a verse is never labelled with a version it isn't in.
pub(crate) async fn drop_missing_translation(app: &Shared) {
    let Some((bible, _)) = app.ready() else { return };
    let Some(code) = app.settings.str("translation").await.map(|c| c.to_uppercase()) else { return };
    if code.is_empty() || translation_available(app, bible, &code) {
        return;
    }
    write_debug_global("server:translation-missing", json!({ "code": code }));
    let mut patch = Map::new();
    patch.insert("translation".into(), json!("KJV"));
    let _ = app.settings.merge(patch).await;
    app.refresh_presentation().await;
}

/// `read`: not asked for, but the passage heard being read in it (kairo-detect read_in.rs).
pub(crate) async fn spoken_translation(app: &Shared, code: &str, heard: String, read: Option<crate::spoken::Passage>) {
    let Some((bible, _)) = app.ready() else { return };
    let available = translation_available(app, bible, code);
    let current = app.settings.str("translation").await.unwrap_or_else(|| "KJV".into());
    write_debug_global("server:translation-spoken", json!({ "code": code, "available": available, "from": current, "read": read }));
    if !available || current.eq_ignore_ascii_case(code) {
        return;
    }
    // For this passage only: the verse on screen if it went up just now (the one cited with the
    // request), else the next one sent.
    match read {
        Some(passage) => {
            // Another passage went up with the words that ended the reading: it is in the church's own.
            let up = crate::util::lock(&app.hub.live).bible.as_ref().and_then(passage_of);
            if up.as_ref() != Some(&passage) || !crate::spoken::begin_read(current, code, passage) {
                return;
            }
        }
        None => crate::spoken::begin(current, code, passage_up(app, SPOKEN_FOR_SCREEN_MS)),
    }
    set_translation(app, code, &heard).await;
}

/// The passage of the verse on screen, when it went up less than `within_ms` ago.
fn passage_up(app: &Shared, within_ms: u64) -> Option<crate::spoken::Passage> {
    let live = crate::util::lock(&app.hub.live);
    let now = live.screen_now.as_ref().filter(|n| crate::util::epoch_ms().saturating_sub(n["timestamp"].as_u64().unwrap_or(0)) < within_ms)?;
    passage_of(now)
}

fn passage_of(shown: &Value) -> Option<crate::spoken::Passage> {
    let v = shown["verses"].get(0)?;
    Some((v["book"].as_str()?.to_string(), v["chapter"].as_u64()?))
}

/// The translation changed by voice: the setting, the windows' selects ("translation-changed",
/// app.js), and the verse on screen repainted in it (no new send).
async fn set_translation(app: &Shared, code: &str, heard: &str) {
    let Some((bible, _)) = app.ready() else { return };
    let mut patch = Map::new();
    patch.insert("translation".into(), json!(code));
    patch.insert(crate::settings::CHURCH_TRANSLATION.into(), json!(crate::spoken::church().filter(|c| c != code).unwrap_or_default()));
    let _ = app.settings.merge(patch).await;
    app.refresh_presentation().await;
    app.hub.broadcast(json!({ "type": "translation-changed", "translation": code, "heard": heard }));
    let now = crate::util::lock(&app.hub.live).screen_now.clone();
    let Some(now) = now else { return };
    let ids: Vec<_> = now["verses"].as_array().into_iter().flatten()
        .filter_map(|v| bible.find(v["book"].as_str()?, v["chapter"].as_u64()?, v["verse"].as_u64()?))
        .collect();
    if ids.is_empty() {
        return;
    }
    let p = app.presentation.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
    let mut list: Vec<Value> = ids.iter().map(|v| bible.verse_json(*v, 1.0, now["method"].as_str().unwrap_or("direct"))).collect();
    bible.apply_translation(&mut list, &p.translation);
    bible.apply_language(&mut list, &p.language);
    let mut msg = now.clone();
    msg["verses"] = json!(list);
    msg["retranslated"] = json!(true);
    msg["timestamp"] = json!(crate::util::epoch_ms());
    app.hub.broadcast(msg);
}

#[cfg(test)]
mod tests {
    #[test]
    fn code_is_never_kept_and_pictures_are() {
        for code in ["index.html", "display.html", "service_stack.js", "styles.css", "backgrounds/backgrounds.js", "x.json"] {
            assert_eq!(super::cache_policy(code), "no-store", "{code}");
        }
        for asset in ["backgrounds/starfield.jpg", "backgrounds/thumbs/starfield.jpg", "fonts/a.woff2", "x.PNG"] {
            assert_eq!(super::cache_policy(asset), "max-age=3600", "{asset}");
        }
    }

    #[tokio::test]
    async fn secrets_never_go_back_to_the_page() {
        let dir = crate::util::test_util::temp_dir("settings-secrets");
        let app = crate::util::test_util::app(&dir, dir.join("ui"));
        let mut m = serde_json::Map::new();
        m.insert("obsPassword".into(), serde_json::json!("hunter2-obs"));
        app.settings.merge(m).await;
        let axum::Json(s) = super::get_settings(axum::extract::State(app.clone())).await;
        assert_eq!(s["obsPassword"], "");
        assert_eq!(s["obsPasswordSaved"], true);
        assert!(!s.to_string().contains("hunter2-obs"));
        assert_eq!(app.settings.str("obsPassword").await.as_deref(), Some("hunter2-obs"), "still kept for connecting");
    }

    #[tokio::test]
    async fn clearing_everything_takes_down_the_clips_and_the_stage_message() {
        let dir = crate::util::test_util::temp_dir("clear-all");
        let ui = dir.join("ui");
        std::fs::create_dir_all(&ui).unwrap();
        let app = crate::util::test_util::app(&dir, ui);
        app.hub.remember_look_part("clips", &serde_json::json!({ "*": { "background": { "kind": "file", "src": "/api/media/bin/file/a.mp4" } } }));
        app.hub.broadcast(serde_json::json!({ "type": "monitor-message", "text": "Two minutes", "to": "monitors" }));
        app.hub.broadcast(serde_json::json!({ "type": "media", "target": "viewer", "src": "/a.png", "kind": "image" }));
        super::clear_layer(&app, "all").await;
        let l = crate::util::lock(&app.hub.live);
        assert!(l.monitor_message.is_empty(), "the stage message comes down");
        assert!(l.media.is_none());
        assert_eq!(l.looks["clips"]["*"]["background"], serde_json::Value::Null, "a window opened later shows no clip");
    }

    #[test]
    fn a_stage_message_reaches_only_the_monitor_picked() {
        use super::message_target as to;
        let outputs = serde_json::json!([{ "id": "monitor-a", "kind": "monitor" }, { "id": "display-2", "kind": "screen" }]);
        assert_eq!(to(Some("monitor:monitor-a"), &outputs).as_deref(), Some("monitor:monitor-a"));
        assert_eq!(to(None, &outputs).as_deref(), Some("monitors"));
        assert_eq!(to(Some("monitors"), &outputs).as_deref(), Some("monitors"));
        assert_eq!(to(Some("screens"), &outputs).as_deref(), Some("screens"));
        assert_eq!(to(Some("all"), &outputs).as_deref(), Some("all"));
        // Never widened to every Monitor: an unknown Monitor, or an output that isn't one, is refused.
        assert_eq!(to(Some("monitor:monitor-gone"), &outputs), None);
        assert_eq!(to(Some("monitor:display-2"), &outputs), None);
        assert_eq!(to(Some("stage"), &outputs), None);
        assert_eq!(to(Some("monitor:monitor-a"), &serde_json::Value::Null), None);
    }

    #[test]
    fn a_message_can_name_any_set_of_known_screens() {
        use super::message_target as to;
        let outputs = serde_json::json!([{ "id": "monitor-a", "kind": "monitor" }, { "id": "display-2", "kind": "screen" }]);
        assert_eq!(to(Some("out:monitor-a,display-2"), &outputs).as_deref(), Some("out:monitor-a,display-2"));
        assert_eq!(to(Some("out:display-1"), &outputs).as_deref(), Some("out:display-1"), "the main display is always there");
        // One unknown id refuses the lot; an empty list is no list.
        assert_eq!(to(Some("out:monitor-a,display-9"), &outputs), None);
        assert_eq!(to(Some("out:"), &outputs), None);
        assert_eq!(to(Some("out:monitor-a,"), &outputs), None);
    }
}
