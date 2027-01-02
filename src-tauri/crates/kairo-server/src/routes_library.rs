//! Routes for songs, triggers, service segments and the media library.

use axum::body::Body;
use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde_json::{json, Value};
use tower::ServiceExt;

use crate::Shared;

pub fn router() -> Router<Shared> {
    Router::new()
        .route("/api/songs", get(songs).post(add_song))
        .route("/api/songs/find", post(find_songs))
        .route("/api/songs/in-pack", post(songs_in_pack))
        .route("/api/songs/{id}", put(update_song).delete(remove_song))
        .route("/api/triggers", get(triggers).post(add_trigger))
        .route("/api/triggers/{id}", put(update_trigger).delete(remove_trigger))
        .route("/api/triggers/{id}/fire", post(fire_trigger))
        .route("/api/triggers/{id}/stop", post(stop_trigger))
        .route("/api/segments", get(segments).post(add_segment))
        .route("/api/segments/reorder", post(reorder_segments))
        .route("/api/segments/{id}", put(update_segment).delete(remove_segment))
        .route("/api/segments/{id}/start", post(start_segment))
        .route("/api/segments/{id}/stop", post(stop_segment))
        .route("/api/segments/{id}/reset", post(reset_segment))
        .route("/api/segments/{id}/extend", post(extend_segment))
        .route("/api/segments/{id}/style", post(apply_segment_style))
        .route("/api/timer-styles", get(timer_styles).post(add_timer_style))
        .route("/api/timer-styles/{id}", delete(remove_timer_style))
        .route("/api/media/bin", get(bin))
        .route("/api/media/bin/upload", post(bin_upload).layer(axum::extract::DefaultBodyLimit::max(crate::MAX_JSON_UPLOAD)))
        .route("/api/media/bin/{name}", delete(bin_delete))
        .route("/api/media/bin/{name}/rename", post(bin_rename))
        .route("/api/media/bin/file/{name}", get(bin_file))
        .route("/api/media/folders", get(folders).post(add_folder))
        .route("/api/media/built-in", get(built_in))
        .route("/api/backgrounds", get(backgrounds))
        .route("/api/backgrounds/download-all", post(backgrounds_download_all))
        .route("/api/backgrounds/stills/{name}", get(background_still))
        .route("/api/backgrounds/{name}/download", post(background_download))
        .route("/api/media/folders/{id}", delete(remove_folder))
        .route("/api/media/folders/{id}/items", get(folder_items))
        .route("/api/media/folders/{id}/upload", post(folder_upload).layer(axum::extract::DefaultBodyLimit::max(crate::MAX_JSON_UPLOAD)))
        .route("/api/media/folders/{id}/file/{name}", get(folder_file))
        .route("/api/media/folders/{id}/file/{name}/rename", post(folder_rename))
        .route("/api/audio/tracks", get(audio_tracks))
        .route("/api/audio/upload", post(audio_upload).layer(axum::extract::DefaultBodyLimit::max(crate::MAX_JSON_UPLOAD)))
        .route("/api/audio/file/{name}", get(audio_file))
        .route("/api/audio/{name}", delete(audio_delete))
        .route("/api/media/prepare", post(prepare_video))
        .route("/api/media/resolve", post(resolve_media))
        .route("/api/media/prepared/{file}", get(prepared_file))
        .route("/api/pp-assets/{file}", get(pp_asset))
        .route("/api/pp-assets", post(crate::routes_misc::picture_to_disk))
}

/// A picture or video imported from a ProPresenter file (see propresenter.rs's Assets).
/// With `?w=480` a picture comes back at most that wide (a copy made once and kept in
/// `small/`): the operator's tiles and previews don't need the 4K original, which the web view
/// decodes to ~33 MB however small it is drawn. The output screens ask without `w`.
async fn pp_asset(State(app): State<Shared>, Path(file): Path<String>, req: Request) -> Response {
    let ok = file.split_once('.').is_some_and(|(h, e)| h.len() == 32 && h.bytes().all(|c| c.is_ascii_hexdigit()) && !e.is_empty() && e.bytes().all(|c| c.is_ascii_alphanumeric()));
    let dir = crate::propresenter::Assets::new(&app.cfg.app_data_dir).dir().to_path_buf();
    let p = dir.join(&file);
    if !(ok && p.is_file()) {
        return not_found("No such file");
    }
    let width = req.uri().query().and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix("w="))).and_then(|w| w.parse::<u32>().ok());
    let p = match width {
        Some(w) => {
            let source = p.clone();
            tokio::task::spawn_blocking(move || smaller_copy(&dir, &source, w)).await.ok().flatten().unwrap_or(p)
        }
        None => p,
    };
    send_unchanging_file(p, req).await
}

/// The picture at `source` no wider than `width` (rounded up to a multiple of 160, at most 1920),
/// made once and kept under `dir/small/`. `None` when it is already that small, isn't a PNG or
/// JPEG, or can't be read: the caller then serves the original.
fn smaller_copy(dir: &std::path::Path, source: &std::path::Path, width: u32) -> Option<std::path::PathBuf> {
    smaller_copy_named(dir, source, width, source.file_stem()?.to_str()?)
}

/// [`smaller_copy`] with the copy filed under `stem` (a media file's name alone is not unique across folders).
fn smaller_copy_named(dir: &std::path::Path, source: &std::path::Path, width: u32, stem: &str) -> Option<std::path::PathBuf> {
    let width = width.clamp(160, 1920).div_ceil(160) * 160;
    let ext = source.extension()?.to_str()?.to_ascii_lowercase();
    let format = match ext.as_str() {
        "png" => image::ImageFormat::Png,
        "jpg" | "jpeg" => image::ImageFormat::Jpeg,
        _ => return None,
    };
    let out = dir.join("small").join(format!("{stem}-{width}.{ext}"));
    if out.is_file() {
        return Some(out);
    }
    let img = image::open(source).ok()?;
    if img.width() <= width {
        return None;
    }
    let height = ((img.height() as u64 * width as u64) / img.width() as u64).max(1) as u32;
    let small = img.resize_exact(width, height, image::imageops::FilterType::Triangle);
    std::fs::create_dir_all(out.parent()?).ok()?;
    let tmp = out.with_extension(format!("{ext}.tmp"));
    // A JPEG has no alpha channel; a PNG keeps its own.
    let saved = if format == image::ImageFormat::Jpeg { image::DynamicImage::ImageRgb8(small.to_rgb8()).save_with_format(&tmp, format) } else { small.save_with_format(&tmp, format) };
    if saved.is_err() || std::fs::rename(&tmp, &out).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return None;
    }
    Some(out)
}

/// The file on disk behind one of the media addresses the UI uses.
fn media_path(app: &Shared, url: &str) -> Option<std::path::PathBuf> {
    let path = url.split(['?', '#']).next().unwrap_or("");
    let dec = |s: &str| crate::percent_decode(s);
    if let Some(name) = path.strip_prefix("/api/media/bin/file/") {
        return app.media.bin_file(&dec(name));
    }
    let rest = path.strip_prefix("/api/media/folders/")?;
    let (id, name) = rest.split_once("/file/")?;
    // A file still in iCloud has no path yet (asking starts its download).
    match app.media.folder_file(id, &dec(name))? {
        crate::media::FolderFile::Here(p) => Some(p),
        crate::media::FolderFile::Downloading => None,
    }
}

/// The file behind an address a screen plays: media, a converted copy of one, or a ProPresenter asset.
fn played_path(app: &Shared, url: &str) -> Option<std::path::PathBuf> {
    let path = url.split(['?', '#']).next().unwrap_or("");
    if let Some(f) = path.strip_prefix("/api/media/prepared/") {
        let key = f.strip_suffix(".mp4").or_else(|| f.strip_suffix(".webm")).unwrap_or("");
        if key.is_empty() || !key.bytes().all(|c| c.is_ascii_hexdigit()) { None } else { app.video.prepared(key).map(|(p, _)| p) }
    } else if let Some(f) = path.strip_prefix("/api/pp-assets/") {
        let ok = f.split_once('.').is_some_and(|(h, e)| h.len() == 32 && h.bytes().all(|c| c.is_ascii_hexdigit()) && !e.is_empty() && e.bytes().all(|c| c.is_ascii_alphanumeric()));
        let p = crate::propresenter::Assets::new(&app.cfg.app_data_dir).dir().join(f);
        (ok && p.is_file()).then_some(p)
    } else {
        media_path(app, path)
    }
}

/// `{ url }` in → `{ path, ffmpeg }`: the file behind a media address the
/// display plays, and this copy's ffmpeg — for the app to play a moving
/// background itself under an NDI / Syphon / DeckLink output (src-tauri
/// video_bg.rs). Media, converted copies and ProPresenter assets only.
async fn resolve_media(State(app): State<Shared>, b: Option<Json<Value>>) -> Response {
    let b = body_or_empty(b);
    let file = played_path(&app, b["url"].as_str().unwrap_or(""));
    match (file, app.video.ffmpeg_path()) {
        (Some(p), Some(ff)) => Json(json!({ "path": p, "ffmpeg": ff })).into_response(),
        (None, _) => not_found("No such file"),
        (_, None) => not_found("This copy of Kairo has no ffmpeg"),
    }
}

/// Makes a video playable: `{ url }` in, where it stands out. A file the web
/// view plays as it is comes back `native`; with `force` (it failed to play) or
/// for a container it can't read, it's converted once and `ready` carries the
/// address of the converted copy.
/// With `for`, a lighter copy of a video bigger than it is shown: `"preview"`, or a screen's longest side in pixels.
async fn prepare_video(State(app): State<Shared>, b: Option<Json<Value>>) -> Response {
    let b = body_or_empty(b);
    let url = b["url"].as_str().unwrap_or("").to_string();
    let force = b["force"].as_bool().unwrap_or(false);
    let copy = match &b["for"] {
        Value::String(s) if s == "preview" => Some(crate::video::Copy::Preview),
        v => v.as_u64().map(|px| crate::video::Copy::for_screen(px.min(16384) as u32)),
    };
    // One of Kairo's backgrounds still being fetched: the page keeps asking and shows its picture meanwhile.
    if let Some(name) = url.split(['?', '#']).next().and_then(|u| u.strip_prefix(crate::backgrounds::BUILT_IN_ADDRESS)) {
        let b = &app.media.backgrounds;
        let name = crate::percent_decode(name);
        if b.missing(&name) {
            b.request(&name, true);
            // The one from before a redraw plays meanwhile.
            if b.file(&name).is_none() {
                return Json(json!({ "state": "downloading" })).into_response();
            }
        }
    }
    let found = if copy.is_some() { played_path(&app, &url) } else { media_path(&app, &url) };
    let Some(path) = found else { return not_found("No such file") };
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
    if copy.is_none() && !force && !crate::video::needs_conversion(&name) {
        return Json(json!({ "state": "native" })).into_response();
    }
    let v = app.video.clone();
    let out = tokio::task::spawn_blocking(move || v.start(path, copy.unwrap_or(crate::video::Copy::Play))).await.unwrap_or_else(|_| json!({ "state": "failed" }));
    Json(out).into_response()
}

async fn prepared_file(State(app): State<Shared>, Path(file): Path<String>, req: Request) -> Response {
    let key = file.strip_suffix(".mp4").or_else(|| file.strip_suffix(".webm")).unwrap_or("");
    if key.is_empty() || !key.bytes().all(|c| c.is_ascii_hexdigit()) {
        return not_found("No such file");
    }
    match app.video.prepared(key) {
        Some((p, _)) => send_file(p, req).await,
        None => not_found("No such file"),
    }
}

use crate::util::{bad_request, body_or_empty, not_found};

/// An upload: the file is decoded (or streamed) straight to disk on the blocking pool, so a big
/// video never holds up the async runtime (every other request waits behind a blocked worker)
/// and is never held decoded in memory. `Ok(None)`: the body had no usable file.
async fn upload<T: Send + 'static>(req: Request, save: impl FnOnce(&str, crate::util::Fill<'_>) -> T + Send + 'static) -> Result<Option<T>, Response> {
    let body = crate::util::Incoming::read(req).await?;
    crate::util::blocking(move || body.save(save))
        .await
        .map_err(crate::util::internal)
}

// ── Songs ───────────────────────────────────────────────────────────────────

async fn songs(State(app): State<Shared>) -> Json<Value> {
    Json(json!({ "ok": true, "songs": app.songs.list(), "categories": crate::library::SONG_CATEGORIES }))
}
async fn add_song(State(app): State<Shared>, b: Option<Json<Value>>) -> Json<Value> {
    Json(json!({ "ok": true, "song": app.songs.add(&body_or_empty(b)) }))
}
/// Songs a typed phrase brings. A few common words ("there is no place") are in more songs than one screen shows, and the one wanted
/// is among them: on 92 songs, four words of a line list it 83 times in 20 and 76 in 6 (24 Dec 2026).
const SONGS_FOUND: usize = 20;

/// `{ text }`: worship songs whose lines a typed phrase resembles, from the worship pack (no network, no lyrics kept): the page
/// fetches the words of the one chosen by its id. `{ results: [{ id, title, author, score }] }`.
async fn find_songs(Json(b): Json<Value>) -> Json<Value> {
    let text: String = b["text"].as_str().unwrap_or("").chars().take(300).collect();
    let results: Vec<Value> = crate::detect::song_pack()
        .map(|p| p.search(&text, SONGS_FOUND))
        .unwrap_or_default()
        .iter()
        .map(|m| json!({ "id": m.id, "title": m.title, "author": m.author, "score": m.score }))
        .collect();
    Json(json!({ "ok": true, "results": results }))
}

/// POST /api/songs/in-pack {songs: [{id, title, author}]}: which songs found online are worship by the worship pack (song_lookup.js offers only those).
/// `pack: false` when there is none, and then nothing is left out.
async fn songs_in_pack(Json(b): Json<Value>) -> Json<Value> {
    let songs: Vec<(&str, &str, &str)> = b["songs"].as_array().map(|a| a.iter().take(200).map(|x| (x["id"].as_str().unwrap_or(""), x["title"].as_str().unwrap_or(""), x["author"].as_str().unwrap_or(""))).collect()).unwrap_or_default();
    match crate::detect::song_pack() {
        Some(p) if p.song_count() > 0 => Json(json!({ "ok": true, "pack": true, "held": p.holds(&songs) })),
        _ => Json(json!({ "ok": true, "pack": false })),
    }
}

async fn update_song(State(app): State<Shared>, Path(id): Path<String>, b: Option<Json<Value>>) -> Response {
    match app.songs.update(&id, &body_or_empty(b)) {
        Some(song) => Json(json!({ "ok": true, "song": song })).into_response(),
        None => not_found("No such song"),
    }
}
async fn remove_song(State(app): State<Shared>, Path(id): Path<String>) -> Json<Value> {
    Json(json!({ "ok": app.songs.remove(&id) }))
}

/// A store's answer: `{ "error": msg }` from it goes out as `fail(msg)`.
fn answer(r: Value, fail: fn(String) -> Response) -> Response {
    match r["error"].as_str() {
        Some(msg) => fail(msg.to_string()),
        None => Json(r).into_response(),
    }
}

// ── Triggers ────────────────────────────────────────────────────────────────

async fn triggers(State(app): State<Shared>) -> Json<Value> {
    Json(json!({ "ok": true, "triggers": app.triggers.list(), "types": crate::library::trigger_types() }))
}
async fn add_trigger(State(app): State<Shared>, b: Option<Json<Value>>) -> Json<Value> {
    Json(json!({ "ok": true, "trigger": app.triggers.add(&body_or_empty(b)) }))
}
async fn update_trigger(State(app): State<Shared>, Path(id): Path<String>, b: Option<Json<Value>>) -> Response {
    match app.triggers.update(&id, &body_or_empty(b)) {
        Some(t) => Json(json!({ "ok": true, "trigger": t })).into_response(),
        None => not_found("No such trigger"),
    }
}
async fn remove_trigger(State(app): State<Shared>, Path(id): Path<String>) -> Json<Value> {
    Json(json!({ "ok": app.triggers.remove(&id) }))
}
async fn fire_trigger(State(app): State<Shared>, Path(id): Path<String>) -> Response {
    if let Some(why) = app.link.live_refusal() {
        return crate::util::error(StatusCode::CONFLICT, "worker", why);
    }
    let r = app.triggers.fire(&id);
    answer(r, not_found)
}
async fn stop_trigger(State(app): State<Shared>, Path(id): Path<String>) -> Json<Value> {
    // A part's countdown ends that part.
    match app.segments.live_with(&id) {
        Some(part) => drop(app.segments.stop(&part, true)),
        None => app.triggers.stop(&id),
    }
    Json(json!({ "ok": true }))
}

// ── Segments ────────────────────────────────────────────────────────────────

async fn segments(State(app): State<Shared>) -> Json<Value> {
    Json(json!({ "ok": true, "segments": app.segments.list() }))
}
async fn add_segment(State(app): State<Shared>, b: Option<Json<Value>>) -> Json<Value> {
    let b = body_or_empty(b);
    let name = b["name"].as_str().filter(|n| !n.is_empty()).unwrap_or("Segment").to_string();
    let opts = json!({ "themeId": b["themeId"], "slideStyles": b["slideStyles"], "scenes": b["scenes"], "scenePace": b["scenePace"] });
    Json(json!({ "ok": true, "segment": app.segments.add(&name, &opts) }))
}
async fn update_segment(State(app): State<Shared>, Path(id): Path<String>, b: Option<Json<Value>>) -> Response {
    match app.segments.update(&id, &body_or_empty(b)) {
        Some(s) => Json(json!({ "ok": true, "segment": s })).into_response(),
        None => not_found("No such segment"),
    }
}
async fn remove_segment(State(app): State<Shared>, Path(id): Path<String>) -> Json<Value> {
    Json(json!({ "ok": app.segments.remove(&id) }))
}
async fn reorder_segments(State(app): State<Shared>, b: Option<Json<Value>>) -> Json<Value> {
    let ids = body_or_empty(b)["orderedIds"].as_array().cloned().unwrap_or_default();
    Json(json!({ "ok": true, "segments": app.segments.reorder(&ids) }))
}
/// What a moment says about the lights' colours, from the saved grid: None leaves them (it sets neither colours nor a look).
fn moment_colors(grid: &Value, id: &str) -> Option<Option<[[u8; 3]; 2]>> {
    let c = grid["columns"].as_array()?.iter().find(|c| c["id"] == id)?;
    let colors = crate::lighting::colors_of(c);
    (colors.is_some() || c["light"].as_str().is_some_and(|l| !l.is_empty())).then_some(colors)
}
/// The lights look a Show-grid moment calls, from the saved grid.
fn moment_light(grid: &Value, id: &str) -> Option<String> {
    grid["columns"].as_array()?.iter().find(|c| c["id"] == id)?["light"].as_str().filter(|l| !l.is_empty()).map(str::to_string)
}
/// The MIDI cue a Show-grid moment sends, from the saved grid and the saved MIDI cues: None when the moment sends none,
/// Err (said to the operator) when it names a MIDI cue that no longer exists.
fn moment_midi(grid: &Value, midi_cues: &Value, id: &str) -> Option<Result<Value, String>> {
    let want = grid["columns"].as_array()?.iter().find(|c| c["id"] == id)?["midiCue"].as_str().filter(|m| !m.is_empty())?;
    Some(midi_cues.as_array().and_then(|l| l.iter().find(|c| c["id"] == want)).cloned().ok_or_else(|| "The MIDI cue this segment's cue sends no longer exists.".to_string()))
}

/// A cue's MIDI goes out from here when its segment starts, so it does not depend on a window being open.
async fn send_moment_midi(app: &Shared, moment: &str) {
    let (Some(grid), midi_cues) = (app.settings.get("clipGrid").await, app.settings.get("midiCues").await.unwrap_or(Value::Null)) else { return };
    let Some(found) = moment_midi(&grid, &midi_cues, moment) else { return };
    let said = match found {
        Err(e) => Err(e),
        Ok(v) => match crate::midi_out::Cue::from_json(&v) {
            Err(e) => Err(e),
            Ok(cue) => {
                let out = app.settings.str("midiOutput").await.unwrap_or_default();
                match tokio::task::spawn_blocking(move || crate::midi_out::send(&out, cue)).await {
                    Ok(r) => r,
                    Err(_) => Err("The MIDI cue wasn't sent.".to_string()),
                }
            }
        },
    };
    if let Err(e) = said {
        eprintln!("[MIDI] The segment's cue didn't send its MIDI: {e}");
        app.hub.broadcast(json!({ "type": "cue-problem", "message": format!("The cue's MIDI wasn't sent. {e}") }));
    }
}
async fn start_segment(State(app): State<Shared>, Path(id): Path<String>, b: Option<Json<Value>>) -> Response {
    if let Some(why) = app.link.live_refusal() {
        return crate::util::error(StatusCode::CONFLICT, "worker", why);
    }
    let b = body_or_empty(b);
    let r = app.segments.start(&id, b.get("endAtTime"));
    // A segment with a lighting look calls it as it starts, whatever started it. A segment that names a moment in
    // the Show grid also tells the page to put that moment's layers up, and uses the moment's lights look unless
    // the segment has its own. With the order of service's moods switched off (one of the operator's own moods may be up
    // instead), a segment changes neither the screens nor the lights.
    if r.get("error").is_none() && app.settings.get("serviceMoods").await != Some(Value::Bool(false)) {
        let seg = app.segments.get(&id);
        let text = |k: &str| seg.as_ref().and_then(|s| s[k].as_str()).filter(|v| !v.is_empty()).map(str::to_string);
        let mut look = text("light");
        if let Some(moment) = text("column") {
            let grid = app.settings.get("clipGrid").await.unwrap_or(Value::Null);
            if look.is_none() {
                look = moment_light(&grid, &moment);
            }
            if let Some(Err(e)) = moment_colors(&grid, &moment).map(|c| crate::lighting::mood_colors(&app, c)) {
                eprintln!("[Lighting] The mood's colours didn't reach the lights: {e}");
            }
            app.hub.broadcast(json!({ "type": "column-call", "id": moment }));
            send_moment_midi(&app, &moment).await;
        }
        if let Some(look) = look {
            if let Err(e) = crate::lighting::call(&app, &look, None).await {
                eprintln!("[Lighting] The segment's look wasn't called: {e}");
            }
        }
    }
    if r.get("error").is_none() {
        crate::video_control::part_started(&app, app.segments.get(&id).as_ref());
    }
    answer(r, bad_request)
}
async fn stop_segment(State(app): State<Shared>, Path(id): Path<String>, b: Option<Json<Value>>) -> Response {
    let r = app.segments.stop(&id, body_or_empty(b)["markDone"] == true);
    if app.segments.list().iter().all(|s| s["status"] != "live") {
        crate::video_control::part_started(&app, None);
    }
    answer(r, not_found)
}
async fn timer_styles(State(app): State<Shared>) -> Json<Value> {
    Json(json!({ "ok": true, "styles": app.segments.styles.list() }))
}
/// POST /api/timer-styles {name, segmentId}: the segment's slides and design saved as a style.
async fn add_timer_style(State(app): State<Shared>, b: Option<Json<Value>>) -> Response {
    let b = body_or_empty(b);
    let name = b["name"].as_str().map(str::trim).filter(|n| !n.is_empty() && n.len() <= 60);
    let seg = app.segments.list().into_iter().find(|s| s["id"] == b["segmentId"]);
    match (name, seg) {
        (Some(n), Some(s)) => Json(json!({ "ok": true, "style": app.segments.styles.add(n, &s) })).into_response(),
        (None, _) => bad_request("Give the style a name"),
        _ => not_found("No such segment"),
    }
}
async fn remove_timer_style(State(app): State<Shared>, Path(id): Path<String>) -> Json<Value> {
    Json(json!({ "ok": app.segments.styles.remove(&id) }))
}
async fn apply_segment_style(State(app): State<Shared>, Path(id): Path<String>, b: Option<Json<Value>>) -> Response {
    let r = app.segments.apply_style(&id, body_or_empty(b)["styleId"].as_str().unwrap_or(""));
    answer(r, bad_request)
}
async fn extend_segment(State(app): State<Shared>, Path(id): Path<String>, b: Option<Json<Value>>) -> Response {
    let seconds = body_or_empty(b)["seconds"].as_i64().unwrap_or(0).clamp(-3600, 3600);
    let r = app.segments.extend(&id, seconds);
    answer(r, bad_request)
}
async fn reset_segment(State(app): State<Shared>, Path(id): Path<String>) -> Response {
    let r = app.segments.reset(&id);
    answer(r, not_found)
}

// ── Media ───────────────────────────────────────────────────────────────────

/// Serves a file with byte ranges (videos seek).
async fn send_file(path: std::path::PathBuf, req: Request) -> Response {
    match tower_http::services::ServeFile::new(path).oneshot(req).await {
        Ok(r) => r.map(Body::new).into_response(),
        Err(e) => crate::util::internal(e),
    }
}

/// [`send_file`] for an address that never names other content (a ProPresenter asset is named by its
/// hash, a Media Bin file gets a new name on every upload): the web view keeps it, so the output does
/// not fetch and decode the picture again each time it is shown.
async fn send_unchanging_file(path: std::path::PathBuf, req: Request) -> Response {
    let mut res = send_file(path, req).await;
    if res.status().is_success() {
        res.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("max-age=31536000, immutable"));
    }
    res
}


async fn bin(State(app): State<Shared>) -> Json<Value> {
    let m = app.media.clone();
    let items = tokio::task::spawn_blocking(move || m.bin_items()).await.unwrap_or_default();
    Json(json!({ "ok": true, "items": items }))
}
async fn bin_upload(State(app): State<Shared>, req: Request) -> Response {
    let m = app.media.clone();
    match upload(req, move |name, fill| m.write_to_bin(name, fill)).await {
        Err(r) => r,
        Ok(None) => bad_request("filename and dataBase64 required"),
        Ok(Some(Ok(saved))) => Json(json!({ "ok": true, "name": saved })).into_response(),
        Ok(Some(Err(e))) => e.respond(StatusCode::UNPROCESSABLE_ENTITY),
    }
}
async fn bin_delete(State(app): State<Shared>, Path(name): Path<String>) -> Json<Value> {
    Json(json!({ "ok": app.media.delete_bin_item(&name) }))
}
async fn bin_rename(State(app): State<Shared>, Path(name): Path<String>, b: Option<Json<Value>>) -> Response {
    let b = body_or_empty(b);
    match app.media.rename_bin_item(&name, b["label"].as_str().unwrap_or("")) {
        Ok(saved) => Json(json!({ "ok": true, "name": saved, "url": format!("/api/media/bin/file/{}", crate::util::urlencode(&saved)) })).into_response(),
        Err(e) if e.0 == "not_found" => e.respond(StatusCode::NOT_FOUND),
        Err(e) if e.0 == "rename_failed" => e.respond(StatusCode::INTERNAL_SERVER_ERROR),
        Err(e) => e.respond(StatusCode::UNPROCESSABLE_ENTITY),
    }
}
async fn folder_rename(State(app): State<Shared>, Path((id, name)): Path<(String, String)>, b: Option<Json<Value>>) -> Response {
    let b = body_or_empty(b);
    // Can wait on a sync app starting: off the async threads.
    let (media, label, folder, file) = (app.media.clone(), b["label"].as_str().unwrap_or("").to_string(), id.clone(), name.clone());
    let done = tokio::task::spawn_blocking(move || media.rename_folder_item(&folder, &file, &label)).await.unwrap_or_else(|_| Err(crate::media::MediaError("rename_failed", "The rename didn't finish".into())));
    match done {
        Ok(saved) => Json(json!({ "ok": true, "name": saved, "url": format!("/api/media/folders/{}/file/{}", crate::util::urlencode(&id), crate::util::urlencode(&saved)) })).into_response(),
        Err(e) if e.0 == "not_found" => e.respond(StatusCode::NOT_FOUND),
        Err(e) if e.0 == "rename_failed" => e.respond(StatusCode::INTERNAL_SERVER_ERROR),
        Err(e) => e.respond(StatusCode::UNPROCESSABLE_ENTITY),
    }
}
async fn bin_file(State(app): State<Shared>, Path(name): Path<String>, req: Request) -> Response {
    match app.media.bin_file(&name) {
        Some(p) => {
            match media_thumb(&app, p, thumb_width(&req)).await {
                Some(p) => send_unchanging_file(p, req).await,
                None => not_found("No such file"),
            }
        }
        None => not_found("No such file"),
    }
}

/// What a media address asks for beyond the file itself: a small copy of a picture (`w=`), or one frame of a video (`poster=`).
#[derive(Clone, Copy)]
enum Thumb {
    Picture(u32),
    Poster(u32),
}

fn thumb_width(req: &Request) -> Option<Thumb> {
    let ask = |key: &str| req.uri().query().and_then(|q| q.split('&').find_map(|kv| kv.strip_prefix(key))).and_then(|w| w.parse::<u32>().ok());
    ask("poster=").map(Thumb::Poster).or_else(|| ask("w=").map(Thumb::Picture))
}

/// `?w=640` on a media address: a card in the Media Bin or Media tab shows a small copy of the picture, made
/// once and kept under the app's data folder, not the original (a 4800×2700 PNG is 52 MB once decoded, for a
/// card the size of a stamp; church PC, 15 Nov 2026). The output and the sends use the address without `w`.
/// None: a video's picture was asked for and none could be cut. Never the video itself in its place: an
/// image tag in WebKit plays a video file, muted and looping, with a decoder for every card (no picture was
/// ever cut with 4.7.2's ffmpeg, so every Media Bin card played its clip; 21 Nov 2026). The card then shows
/// a paused video instead (service.js buildMediaThumb).
async fn media_thumb(app: &Shared, original: std::path::PathBuf, ask: Option<Thumb>) -> Option<std::path::PathBuf> {
    let Some(ask) = ask else { return Some(original) };
    let dir = app.cfg.app_data_dir.join("media-thumbs");
    let source = original.clone();
    if let Thumb::Poster(width) = ask {
        let video = app.video.clone();
        let is_video = source.file_name().and_then(|n| n.to_str()).and_then(crate::media::kind_for) == Some("video");
        return if is_video { tokio::task::spawn_blocking(move || video.poster(&dir, &source, width)).await.ok().flatten() } else { Some(original) };
    }
    let Thumb::Picture(width) = ask else { return Some(original) };
    tokio::task::spawn_blocking(move || {
        // Named for the file's place, size and age, so another folder's picture of the same name, or an edited file, gets its own.
        let meta = std::fs::metadata(&source).ok()?;
        let modified = meta.modified().ok().and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_secs());
        let mut h = std::collections::hash_map::DefaultHasher::new();
        std::hash::Hash::hash(&(source.to_string_lossy().as_ref(), meta.len(), modified), &mut h);
        let stem = format!("{:016x}", std::hash::Hasher::finish(&h));
        smaller_copy_named(&dir, &source, width, &stem)
    })
    .await
    .ok()
    .flatten()
    .or(Some(original))
}
async fn audio_tracks(State(app): State<Shared>) -> Json<Value> {
    let m = app.media.clone();
    let items = tokio::task::spawn_blocking(move || m.audio_items()).await.unwrap_or_default();
    Json(json!({ "ok": true, "items": items }))
}
async fn audio_upload(State(app): State<Shared>, req: Request) -> Response {
    let m = app.media.clone();
    match upload(req, move |name, fill| m.write_to_audio(name, fill)).await {
        Err(r) => r,
        Ok(None) => bad_request("filename and dataBase64 required"),
        Ok(Some(Ok(saved))) => Json(json!({ "ok": true, "name": saved })).into_response(),
        Ok(Some(Err(e))) => e.respond(StatusCode::UNPROCESSABLE_ENTITY),
    }
}
async fn audio_delete(State(app): State<Shared>, Path(name): Path<String>) -> Json<Value> {
    Json(json!({ "ok": app.media.delete_audio_item(&name) }))
}
async fn audio_file(State(app): State<Shared>, Path(name): Path<String>, req: Request) -> Response {
    match app.media.audio_file(&name) {
        Some(p) => send_file(p, req).await,
        None => not_found("No such file"),
    }
}
async fn folders(State(app): State<Shared>) -> Json<Value> {
    Json(json!({ "ok": true, "folders": app.media.folders() }))
}
async fn built_in(State(app): State<Shared>) -> Json<Value> {
    let m = app.media.clone();
    Json(json!({ "ok": true, "items": tokio::task::spawn_blocking(move || m.built_in_all()).await.unwrap_or_default() }))
}

/// GET /api/backgrounds → `{ ok, items }`: every motion background, with `here`, `bytes`, and while one is being fetched
/// `downloading` and `pct`; `error` after a failed try.
async fn backgrounds(State(app): State<Shared>) -> Json<Value> {
    Json(json!({ "ok": true, "items": app.media.backgrounds.list() }))
}

/// POST /api/backgrounds/{name}/download → `{ ok, started }`: first in line. Progress is in the list; a name not in it is a 404.
async fn background_download(State(app): State<Shared>, Path(name): Path<String>) -> Response {
    let b = &app.media.backgrounds;
    if b.entry(&name).is_none() {
        return not_found("No such background");
    }
    Json(json!({ "ok": true, "started": b.request(&name, true) })).into_response()
}

/// POST /api/backgrounds/download-all → `{ ok, started }`: how many were not here and are now asked for.
async fn backgrounds_download_all(State(app): State<Shared>) -> Json<Value> {
    Json(json!({ "ok": true, "started": app.media.backgrounds.request_all() }))
}

/// The picture of a background that comes with the app (`Rays.jpg` for `Rays.mp4`).
async fn background_still(State(app): State<Shared>, Path(name): Path<String>, req: Request) -> Response {
    match name.strip_suffix(".jpg").and_then(|stem| app.media.backgrounds.still(&format!("{stem}.mp4"))) {
        Some(p) => send_unchanging_file(p, req).await,
        None => not_found("No such file"),
    }
}
async fn add_folder(State(app): State<Shared>, b: Option<Json<Value>>) -> Response {
    let b = body_or_empty(b);
    let name = b["name"].as_str().map(str::trim).filter(|n| !n.is_empty());
    let r = match b["dirPath"].as_str().filter(|d| !d.is_empty()) {
        Some(dir) => app.media.add_folder(name, dir),
        None => app.media.create_folder(name.unwrap_or("")),
    };
    match r {
        Ok(folder) => Json(json!({ "ok": true, "folder": folder })).into_response(),
        Err(e) if e.0 == "save_failed" => e.respond(StatusCode::INTERNAL_SERVER_ERROR),
        Err(e) => e.respond(StatusCode::UNPROCESSABLE_ENTITY),
    }
}
async fn remove_folder(State(app): State<Shared>, Path(id): Path<String>) -> Response {
    match app.media.remove_folder(&id) {
        Ok(removed) => Json(json!({ "ok": removed })).into_response(),
        Err(e) => e.respond(StatusCode::INTERNAL_SERVER_ERROR),
    }
}
async fn folder_items(State(app): State<Shared>, Path(id): Path<String>) -> Response {
    let m = app.media.clone();
    match tokio::task::spawn_blocking(move || m.folder_items(&id)).await.ok().flatten() {
        Some(Ok((items, truncated))) => Json(json!({ "ok": true, "items": items, "truncated": truncated })).into_response(),
        Some(Err(e)) => Json(json!({ "ok": false, "unreachable": true, "error": e })).into_response(),
        None => not_found("No such folder"),
    }
}
async fn folder_upload(State(app): State<Shared>, Path(id): Path<String>, req: Request) -> Response {
    let m = app.media.clone();
    match upload(req, move |name, fill| m.write_into_folder(&id, name, fill)).await {
        Err(r) => r,
        Ok(None) => bad_request("filename and dataBase64 required"),
        Ok(Some(Ok(saved))) => Json(json!({ "ok": true, "name": saved })).into_response(),
        Ok(Some(Err(e))) => e.respond(StatusCode::UNPROCESSABLE_ENTITY),
    }
}
async fn folder_file(State(app): State<Shared>, Path((id, name)): Path<(String, String)>, req: Request) -> Response {
    let m = app.media.clone();
    // A background not downloaded yet: its picture stands in wherever a picture of the video is asked for (a card, a preview's
    // poster), and that asks for nothing to be downloaded.
    if id == "kairo" && thumb_width(&req).is_some() && app.media.backgrounds.missing(&name) {
        return match app.media.backgrounds.still(&name) {
            Some(p) => send_file(p, req).await,
            None => (StatusCode::ACCEPTED, Json(json!({ "ok": true, "downloading": true }))).into_response(),
        };
    }
    match tokio::task::spawn_blocking(move || m.folder_file(&id, &name)).await.ok().flatten() {
        Some(crate::media::FolderFile::Here(p)) => {
            match media_thumb(&app, p, thumb_width(&req)).await {
                Some(p) => send_file(p, req).await,
                None => not_found("No such file"),
            }
        }
        Some(crate::media::FolderFile::Downloading) => (StatusCode::ACCEPTED, Json(json!({ "ok": true, "downloading": true }))).into_response(),
        None => not_found("No such file"),
    }
}

#[cfg(test)]
mod moment_tests {
    use super::moment_light;
    use serde_json::json;

    #[test]
    fn a_moment_gives_its_lights_look_and_nothing_when_it_has_none_or_is_missing() {
        let grid = json!({ "columns": [{ "id": "a", "light": "mood-worship" }, { "id": "b", "light": null }, { "id": "c", "light": "" }] });
        assert_eq!(moment_light(&grid, "a").as_deref(), Some("mood-worship"));
        assert_eq!(moment_light(&grid, "b"), None);
        assert_eq!(moment_light(&grid, "c"), None);
        assert_eq!(moment_light(&grid, "zzz"), None);
        assert_eq!(moment_light(&json!({}), "a"), None);
    }

    #[test]
    fn a_moment_with_colours_or_lights_sets_the_lights_mood_colours_and_any_other_leaves_them() {
        use super::moment_colors;
        let grid = json!({ "columns": [
            { "id": "a", "colors": { "main": "#102080", "second": "#c04040", "light": "#ffffff" }, "lightsTake": true },
            { "id": "e", "colors": { "main": "#102080", "second": "#c04040", "light": "#ffffff" } },
            { "id": "b", "colors": null, "light": "mood-worship" },
            { "id": "c", "colors": null, "light": null },
            { "id": "d", "colors": { "main": "blue", "second": "#c04040" } },
        ] });
        assert_eq!(moment_colors(&grid, "a"), Some(Some([[0x10, 0x20, 0x80], [0xc0, 0x40, 0x40]])));
        assert_eq!(moment_colors(&grid, "b"), Some(None), "a light look with no colours clears the last mood's");
        assert_eq!(moment_colors(&grid, "c"), None);
        assert_eq!(moment_colors(&grid, "d"), None, "a colour that isn't one is never sent");
        assert_eq!(moment_colors(&grid, "e"), None, "the lights take a mood's colours only when it says so");
    }

    #[test]
    fn a_moments_midi_cue_is_found_or_said_missing() {
        use super::moment_midi;
        let grid = json!({ "columns": [{ "id": "a", "midiCue": "m1" }, { "id": "b", "midiCue": "gone" }, { "id": "c", "midiCue": "" }, { "id": "d" }] });
        let cues = json!([{ "id": "m1", "kind": "note", "channel": 2, "number": 60 }]);
        assert_eq!(moment_midi(&grid, &cues, "a"), Some(Ok(cues[0].clone())));
        assert!(matches!(moment_midi(&grid, &cues, "b"), Some(Err(_))));
        assert_eq!(moment_midi(&grid, &cues, "c"), None);
        assert_eq!(moment_midi(&grid, &cues, "d"), None);
        assert_eq!(moment_midi(&grid, &cues, "zzz"), None);
        assert!(matches!(moment_midi(&grid, &json!(null), "a"), Some(Err(_))));
    }
}

#[cfg(test)]
mod pp_asset_tests {
    use super::{smaller_copy, smaller_copy_named};

    use crate::util::test_util::temp_dir as temp;

    #[test]
    fn a_big_picture_gets_a_smaller_copy_made_once_and_a_small_one_is_left_alone() {
        let dir = temp("small");
        let big = dir.join("0123456789abcdef0123456789abcdef.png");
        image::RgbaImage::from_pixel(1600, 900, image::Rgba([10, 20, 30, 128])).save(&big).unwrap();
        let out = smaller_copy(&dir, &big, 500).expect("a smaller copy");
        let got = image::open(&out).unwrap();
        assert_eq!((got.width(), got.height()), (640, 360), "500 rounds up to 640, aspect kept");
        assert!(got.color().has_alpha(), "a PNG keeps its transparency");
        assert_eq!(smaller_copy(&dir, &big, 500).as_deref(), Some(out.as_path()), "the second ask reuses it");
        assert!(smaller_copy(&dir, &big, 1920).is_none(), "already narrower than the width asked: serve the original");
        let jpg = dir.join("fedcba9876543210fedcba9876543210.jpg");
        image::RgbImage::from_pixel(1000, 500, image::Rgb([200, 100, 50])).save(&jpg).unwrap();
        let j = smaller_copy(&dir, &jpg, 480).expect("a JPEG copy");
        assert_eq!(image::open(&j).unwrap().width(), 480);
        assert!(smaller_copy(&dir, &dir.join("x.gif"), 480).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn two_pictures_with_the_same_file_name_get_their_own_small_copies() {
        let dir = temp("named");
        let (a, b) = (dir.join("a"), dir.join("b"));
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        image::RgbaImage::from_pixel(1600, 900, image::Rgba([255, 0, 0, 255])).save(a.join("photo.png")).unwrap();
        image::RgbaImage::from_pixel(1600, 900, image::Rgba([0, 0, 255, 255])).save(b.join("photo.png")).unwrap();
        let (ca, cb) = (smaller_copy_named(&dir, &a.join("photo.png"), 320, "one").unwrap(), smaller_copy_named(&dir, &b.join("photo.png"), 320, "two").unwrap());
        assert_ne!(ca, cb);
        assert_eq!(image::open(&ca).unwrap().to_rgba8().get_pixel(0, 0).0[0], 255);
        assert_eq!(image::open(&cb).unwrap().to_rgba8().get_pixel(0, 0).0[2], 255);
    }
}

#[cfg(test)]
mod background_tests {
    use super::*;
    use axum::body::to_bytes;

    #[tokio::test]
    async fn a_background_still_downloading_answers_with_its_picture_and_a_state_the_page_waits_on() {
        // Nothing listens at this address: the fetch the requests start fails quietly.
        std::env::set_var("KAIRO_BACKGROUNDS_URL", "http://127.0.0.1:9");
        let d = crate::util::test_util::temp_dir("bg-routes");
        std::fs::create_dir_all(d.join("src")).unwrap();
        std::fs::create_dir_all(d.join("backgrounds/stills")).unwrap();
        std::fs::write(d.join("backgrounds/stills/Rays.jpg"), b"jpeg").unwrap();
        let app = crate::util::test_util::app(&d.join("data"), d.join("src"));

        let list = backgrounds(State(app.clone())).await.0;
        let items = list["items"].as_array().unwrap();
        assert!(!items.is_empty() && items.iter().all(|i| i["here"] == false));

        let ask = |uri: &str| Request::builder().uri(uri).body(axum::body::Body::empty()).unwrap();
        let name = || Path(("kairo".to_string(), "Rays.mp4".to_string()));
        let res = folder_file(State(app.clone()), name(), ask("/x?poster=640")).await;
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(to_bytes(res.into_body(), 1 << 16).await.unwrap().as_ref(), b"jpeg", "its picture stands in for the frame");
        assert!(app.media.backgrounds.list().iter().all(|i| i["downloading"] == false), "a card showing its picture downloads nothing");

        let body = Json(json!({ "url": "/api/media/folders/kairo/file/Rays.mp4", "for": "preview" }));
        let res = prepare_video(State(app.clone()), Some(body)).await;
        let said: Value = serde_json::from_slice(&to_bytes(res.into_body(), 1 << 16).await.unwrap()).unwrap();
        assert_eq!(said["state"], "downloading");

        let res = folder_file(State(app.clone()), name(), ask("/x")).await;
        assert_eq!(res.status(), StatusCode::ACCEPTED, "the video itself is not served until it is here");

        assert_eq!(background_download(State(app.clone()), Path("../x.mp4".into())).await.status(), StatusCode::NOT_FOUND);
        assert_eq!(background_still(State(app.clone()), Path("Rays.jpg".into()), ask("/x")).await.status(), StatusCode::OK);
        assert_eq!(background_still(State(app), Path("Nope.jpg".into()), ask("/x")).await.status(), StatusCode::NOT_FOUND);
        let _ = std::fs::remove_dir_all(&d);
    }
}
