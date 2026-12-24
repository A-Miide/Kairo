//! `/api/video-control/…`: the switcher and the PTZ cameras (video_control.rs). All of it is behind the one guard
//! in lib.rs (`auth`), like every other route. docs/VIDEO_CONTROL.md has an example of each.

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use kairo_video_control::{atem, CameraOrder, Failure};
use serde_json::{json, Value};

use crate::person_finder::MAX_PICTURE;
use crate::util::{bad_request, error, internal, uuid_v4};
use crate::video_control::{can_follow, is_shown, keep, merged, search};
use crate::Shared;

pub fn router() -> Router<Shared> {
    Router::new()
        .route("/api/video-control", get(show))
        .route("/api/video-control/config", post(configure))
        .route("/api/video-control/switcher", post(switcher))
        .route("/api/video-control/stop", post(stop_all))
        .route("/api/video-control/discover", post(find))
        .route("/api/video-control/cameras/{id}", post(camera))
        .route("/api/video-control/cameras/{id}/picture", post(picture).layer(DefaultBodyLimit::max(MAX_PICTURE)))
        .route("/api/video-control/cameras/{id}/position", get(position))
        .route("/api/video-control/cameras/{id}/shots", post(save_shot))
        .route("/api/video-control/cameras/{id}/shots/{shot}", post(rename_shot).delete(delete_shot))
}

fn failed(f: Failure) -> Response {
    let (status, code) = match f {
        Failure::NotFound(_) => (StatusCode::NOT_FOUND, "not_found"),
        Failure::Invalid(_) => (StatusCode::BAD_REQUEST, "bad_request"),
        Failure::Live(_) => (StatusCode::CONFLICT, "live"),
        Failure::Unreachable(_) => (StatusCode::SERVICE_UNAVAILABLE, "unreachable"),
        Failure::Busy => (StatusCode::SERVICE_UNAVAILABLE, "busy"),
    };
    error(status, code, f)
}

fn done(r: Result<(), Failure>) -> Response {
    r.map_or_else(failed, |()| Json(json!({ "ok": true })).into_response())
}

/// The setup and what is happening now.
async fn show(State(app): State<Shared>) -> Json<Value> {
    let c = &app.video_control.control;
    Json(json!({ "ok": true, "config": c.setup(), "status": c.status(), "shown": is_shown(&app), "canFollow": can_follow(&app) }))
}

async fn configure(State(app): State<Shared>, Json(body): Json<Value>) -> Response {
    let _one = app.video_control.changing.lock().await;
    match merged(&app.video_control.control.setup(), &body) {
        Ok(setup) => app.video_control.control.configure(setup),
        Err(e) => return bad_request(e),
    }
    match keep(&app).await {
        Ok(()) => show(State(app.clone())).await.into_response(),
        Err(e) => internal(e),
    }
}

async fn switcher(State(app): State<Shared>, Json(body): Json<Value>) -> Response {
    match serde_json::from_value::<atem::Command>(body) {
        Ok(c) => done(app.video_control.control.switcher(c)),
        Err(e) => bad_request(format!("The switcher can't be asked that ({e}).")),
    }
}

async fn camera(State(app): State<Shared>, Path(id): Path<String>, Json(body): Json<Value>) -> Response {
    let allow_live = body["allowLive"] == true;
    match serde_json::from_value::<CameraOrder>(body) {
        Ok(o) => done(crate::video_control::order(&app, &id, o, allow_live)),
        Err(e) => bad_request(format!("A camera can't be asked that ({e}).")),
    }
}

/// One JPEG of what a camera sees, for a camera that follows a person. The page sends the next when this has answered.
async fn picture(State(app): State<Shared>, Path(id): Path<String>, jpeg: Bytes) -> Response {
    if !jpeg.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return bad_request("A camera's picture is a JPEG.");
    }
    match crate::video_control::picture(&app, &id, jpeg).await {
        Ok(seen) => Json(json!({ "ok": true, "following": seen.is_some(), "seen": seen })).into_response(),
        Err(e) => error(StatusCode::SERVICE_UNAVAILABLE, "unavailable", e),
    }
}

/// Stops every camera being moved by hand or following a person.
async fn stop_all(State(app): State<Shared>) -> Response {
    app.video_control.control.stop_all();
    done(Ok(()))
}

async fn position(State(app): State<Shared>, Path(id): Path<String>) -> Response {
    match app.video_control.control.position(&id).await {
        Ok(r) => Json(json!({ "ok": true, "reading": r })).into_response(),
        Err(e) => failed(e),
    }
}

/// `{ "name": "Pulpit" }` keeps where the camera points now; with `"shot": "<id>"`, over that shot.
async fn save_shot(State(app): State<Shared>, Path(id): Path<String>, Json(body): Json<Value>) -> Response {
    let _one = app.video_control.changing.lock().await;
    let shot = app.video_control.control.save_shot(&id, body["name"].as_str().unwrap_or(""), body["shot"].as_str(), uuid_v4()).await;
    kept(&app, shot).await
}

async fn rename_shot(State(app): State<Shared>, Path((id, shot)): Path<(String, String)>, Json(body): Json<Value>) -> Response {
    let _one = app.video_control.changing.lock().await;
    let shot = app.video_control.control.rename_shot(&id, &shot, body["name"].as_str().unwrap_or(""));
    kept(&app, shot).await
}

async fn delete_shot(State(app): State<Shared>, Path((id, shot)): Path<(String, String)>) -> Response {
    let _one = app.video_control.changing.lock().await;
    let shot = app.video_control.control.delete_shot(&id, &shot);
    kept(&app, shot).await
}

/// A shot changed: saved, and said back.
async fn kept(app: &Shared, shot: Result<kairo_video_control::Shot, Failure>) -> Response {
    let shot = match shot {
        Ok(s) => s,
        Err(e) => return failed(e),
    };
    match keep(app).await {
        Ok(()) => Json(json!({ "ok": true, "shot": shot })).into_response(),
        Err(e) => internal(e),
    }
}

/// Looks for devices on the network. Only ever runs when asked, one search at a time.
async fn find(State(app): State<Shared>) -> Response {
    let Ok(_one) = app.video_control.searching.try_lock() else {
        return error(StatusCode::CONFLICT, "searching", "Kairo is already looking.");
    };
    Json(json!({ "ok": true, "found": search().await })).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Method, Request};
    use tower::ServiceExt as _;

    fn app(tag: &str) -> (Shared, std::path::PathBuf) {
        let dir = crate::util::test_util::temp_dir(tag);
        (crate::util::test_util::app(&dir, dir.join("ui")), dir)
    }

    async fn call(app: &Shared, method: Method, path: &str, body: Value, token: bool) -> (StatusCode, Value) {
        let mut r = Request::builder().method(method).uri(format!("/api/video-control{path}")).header("host", "127.0.0.1:7777").header("content-type", "application/json");
        if token {
            r = r.header("authorization", "Bearer page-token");
        }
        let res = crate::router(app).oneshot(r.body(Body::from(body.to_string())).unwrap()).await.unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    async fn ask(app: &Shared, path: &str, body: Value) -> (StatusCode, Value) {
        call(app, Method::POST, path, body, true).await
    }

    /// A camera over UDP that writes down what it is sent and says where it points.
    async fn pretend_camera() -> (u16, std::sync::Arc<std::sync::Mutex<Vec<Vec<u8>>>>) {
        let socket = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let (port, log) = (socket.local_addr().unwrap().port(), std::sync::Arc::new(std::sync::Mutex::new(Vec::new())));
        let seen = log.clone();
        tokio::spawn(async move {
            let mut buf = [0u8; 64];
            while let Ok((n, from)) = socket.recv_from(&mut buf).await {
                if buf[0] != 1 {
                    continue;
                }
                let m = buf[8..n].to_vec();
                let reply: &[u8] = match m[1..4] {
                    [9, 6, 0x12] => &[0x90, 0x50, 0, 0, 0, 5, 0, 0, 0, 6, 0xFF],
                    [9, 4, 0x47] => &[0x90, 0x50, 0, 0, 0, 7, 0xFF],
                    [9, ..] => &[0x90, 0x50, 2, 0xFF],
                    _ => &[0x90, 0x41, 0xFF],
                };
                seen.lock().unwrap().push(m);
                let _ = socket.send_to(&[&[1, 0x11, 0, reply.len() as u8, 0, 0, 0, 0], reply].concat(), from).await;
            }
        });
        (port, log)
    }

    #[tokio::test]
    async fn every_route_is_behind_the_guard() {
        let (app, dir) = app("video-guard");
        for (method, path) in [
            (Method::GET, ""),
            (Method::POST, "/config"),
            (Method::POST, "/switcher"),
            (Method::POST, "/stop"),
            (Method::POST, "/discover"),
            (Method::POST, "/cameras/a"),
            (Method::GET, "/cameras/a/position"),
            (Method::POST, "/cameras/a/picture"),
            (Method::POST, "/cameras/a/shots"),
            (Method::POST, "/cameras/a/shots/b"),
            (Method::DELETE, "/cameras/a/shots/b"),
        ] {
            assert_eq!(call(&app, method.clone(), path, json!({}), false).await.0, StatusCode::UNAUTHORIZED, "{method} {path}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_setup_is_checked_before_it_is_kept_and_a_password_never_is() {
        let (app, dir) = app("video-config");
        for bad in [json!([]), json!({ "cameras": 3 }), json!({ "switcher": { "host": "http://10.0.0.1/" } }), json!({ "cameras": [{ "host": "8.8.8.8" }] }), json!({ "cameras": [{ "host": "admin:pw@10.0.0.4" }] })] {
            assert_eq!(ask(&app, "/config", bad.clone()).await.0, StatusCode::BAD_REQUEST, "{bad}");
        }
        assert!(app.settings.get(crate::video_control::SETTING).await.is_none());
        let (s, r) = ask(&app, "/config", json!({ "cameras": [{ "id": "left", "name": "Left", "password": "hunter2", "switcherInput": 2, "shots": [{ "id": "s1", "name": "Pulpit", "pan": 1, "tilt": 2, "zoom": 3 }] }] })).await;
        assert_eq!((s, r["config"]["cameras"][0]["port"].as_u64()), (StatusCode::OK, Some(52381)));
        let saved = std::fs::read_to_string(dir.join("settings.json")).unwrap();
        assert!(!saved.contains("hunter2") && !r.to_string().contains("hunter2"));
        // The settings route can't slip an unchecked one in.
        let post = Request::post("/api/settings").header("host", "127.0.0.1:7777").header("content-type", "application/json").header("authorization", "Bearer page-token");
        crate::router(&app).oneshot(post.body(Body::from(json!({ "videoControl": { "password": "hunter2" }, "theme": "dark" }).to_string())).unwrap()).await.unwrap();
        assert_eq!(app.settings.str("theme").await.as_deref(), Some("dark"));
        assert_eq!(app.settings.get("videoControl").await.unwrap()["cameras"][0]["id"], "left");
        // A page that edits a name keeps the rest; null clears; another kind has its own usual port.
        let (_, r) = ask(&app, "/config", json!({ "cameras": [{ "id": "left", "name": "Pulpit cam", "kind": "canon", "switcherInput": null }] })).await;
        let c = &r["config"]["cameras"][0];
        assert_eq!((c["name"].as_str(), c["port"].as_u64(), c["switcherInput"].is_null(), c["shots"][0]["name"].as_str()), (Some("Pulpit cam"), Some(80), true, Some("Pulpit")));
        // The same after a restart.
        let again = crate::util::test_util::app(&dir, dir.join("ui"));
        again.video_control.shown.store(false, std::sync::atomic::Ordering::SeqCst);
        crate::video_control::load(&again).await;
        assert!(again.video_control.control.setup().cameras.is_empty(), "nothing connects while the controls are switched off");
        again.video_control.shown.store(true, std::sync::atomic::Ordering::SeqCst);
        crate::video_control::load(&again).await;
        assert_eq!(serde_json::to_value(again.video_control.control.setup()).unwrap(), r["config"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Kairo with the switch on, a camera and a pretend finder that sees `people`.
    #[cfg(unix)]
    async fn with_finder(tag: &str, people: &str) -> (Shared, std::path::PathBuf, std::sync::Arc<std::sync::Mutex<Vec<Vec<u8>>>>) {
        use std::os::unix::fs::PermissionsExt;
        let (app, dir) = app(tag);
        let exe = dir.join("bin/kairo-person-finder");
        std::fs::create_dir_all(dir.join("bin")).unwrap();
        std::fs::write(&exe, format!("#!/usr/bin/env python3\nimport sys, struct\nwhile True:\n    h = sys.stdin.buffer.read(4)\n    if len(h) < 4: break\n    sys.stdin.buffer.read(struct.unpack('<I', h)[0])\n    {people}\n    sys.stdout.flush()\n")).unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        app.video_control.shown.store(true, std::sync::atomic::Ordering::SeqCst);
        let (port, sent) = pretend_camera().await;
        ask(&app, "/config", json!({ "cameras": [{ "id": "a", "name": "A", "host": "127.0.0.1", "port": port }] })).await;
        (app, dir, sent)
    }

    /// A camera's picture, as the page sends it.
    async fn show_picture(app: &Shared, bytes: &'static [u8]) -> (StatusCode, Value) {
        let r = Request::post("/api/video-control/cameras/a/picture").header("host", "127.0.0.1:7777").header("authorization", "Bearer page-token");
        let res = crate::router(app).oneshot(r.body(Body::from(bytes)).unwrap()).await.unwrap();
        let status = res.status();
        let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    #[cfg(unix)]
    const STANDING_RIGHT: &str = r#"print('P1 [{"body":{"x":0.7,"y":0.1,"w":0.2,"h":0.8},"core":{"x":0.7,"y":0.1,"w":0.2,"h":0.8},"eye":[0.8,0.29],"scale":0.21,"hips":true,"look":[1,0]}]')"#;
    const JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0];

    #[cfg(unix)]
    #[tokio::test]
    async fn a_picture_moves_a_camera_that_follows() {
        let (app, dir, sent) = with_finder("follow", STANDING_RIGHT).await;
        let (_, r) = call(&app, Method::GET, "", Value::Null, true).await;
        assert_eq!((&r["shown"], &r["canFollow"]), (&json!(true), &json!(true)));
        assert_eq!(show_picture(&app, JPEG).await.1["following"], false, "nobody is followed yet");
        assert_eq!(show_picture(&app, b"GIF89a").await.0, StatusCode::BAD_REQUEST);
        assert_eq!(ask(&app, "/cameras/a", json!({ "action": "follow", "at": [0.8, 0.3], "size": "waist" })).await.0, StatusCode::OK);
        let turned_right = || sent.lock().unwrap().iter().any(|m| m[2..4] == [6, 1] && m[6] == 2);
        for _ in 0..40 {
            let (_, r) = show_picture(&app, JPEG).await;
            assert_eq!((&r["following"], &r["seen"]["phase"], &r["seen"]["size"], &r["seen"]["person"]["x"]), (&json!(true), &json!("following"), &json!("waist"), &json!(0.7)), "{r}");
            if turned_right() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert!(turned_right());
        for (body, code) in [(json!({ "action": "follow", "at": [2, 0] }), StatusCode::BAD_REQUEST), (json!({ "action": "follow", "size": "huge" }), StatusCode::BAD_REQUEST), (json!({ "action": "remember-person" }), StatusCode::OK), (json!({ "action": "stop-following" }), StatusCode::OK)] {
            assert_eq!(ask(&app, "/cameras/a", body.clone()).await.0, code, "{body}");
        }
        assert_eq!(show_picture(&app, JPEG).await.1["following"], false);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_finder_that_keeps_failing_ends_it_and_a_computer_without_one_says_so() {
        let (app, dir, _) = with_finder("follow-broken", "sys.exit(1)").await;
        let follow = json!({ "action": "follow" });
        assert_eq!(ask(&app, "/cameras/a", follow.clone()).await.0, StatusCode::OK);
        let answers = [show_picture(&app, JPEG).await.0, show_picture(&app, JPEG).await.0, show_picture(&app, JPEG).await.0];
        assert_eq!(answers, [StatusCode::OK, StatusCode::OK, StatusCode::SERVICE_UNAVAILABLE]);
        assert!(!app.video_control.control.is_following("a"));
        std::fs::remove_file(dir.join("bin/kairo-person-finder")).unwrap();
        let (s, r) = ask(&app, "/cameras/a", follow.clone()).await;
        assert!(s == StatusCode::BAD_REQUEST && r["message"].as_str().unwrap().contains("isn't available"), "{r}");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_part_of_the_service_has_a_camera_follow_the_preacher() {
        let (app, dir, _) = with_finder("follow-part", STANDING_RIGHT).await;
        let part = |name: &str, follow: Value| {
            let id = app.segments.add(name, &json!({}))["id"].as_str().unwrap().to_string();
            app.segments.update(&id, &json!({ "follow": follow, "params": { "mode": "duration", "durationSec": 600 } }));
            id
        };
        let (sermon, closing) = (part("Sermon", json!({ "camera": "a", "size": "waist" })), part("Closing", Value::Null));
        let run = async |id: &str, what: &str| {
            let r = Request::post(format!("/api/segments/{id}/{what}")).header("host", "127.0.0.1:7777").header("content-type", "application/json").header("authorization", "Bearer page-token");
            assert_eq!(crate::router(&app).oneshot(r.body(Body::from("{}")).unwrap()).await.unwrap().status(), StatusCode::OK);
        };
        let following = || app.video_control.control.status().cameras[0].following;
        run(&sermon, "start").await;
        assert_eq!(serde_json::to_value(following()).unwrap()["size"], "waist");
        run(&closing, "start").await;
        assert_eq!(following(), None, "the next part ends it");
        run(&sermon, "start").await;
        assert!(following().is_some());
        run(&sermon, "stop").await;
        assert_eq!(following(), None);
        // Off, a part's camera is left alone.
        app.video_control.shown.store(false, std::sync::atomic::Ordering::SeqCst);
        run(&sermon, "start").await;
        assert_eq!(following(), None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test]
    async fn a_camera_is_moved_and_its_shots_are_kept() {
        let (app, dir) = app("video-camera");
        let (port, sent) = pretend_camera().await;
        tokio::spawn(crate::video_control::run(app.clone()));
        let mut heard = app.hub.subscribe();
        ask(&app, "/config", json!({ "cameras": [{ "id": "a", "name": "A", "host": "127.0.0.1", "port": port }] })).await;
        assert_eq!(ask(&app, "/cameras/a", json!({ "action": "move", "x": 1 })).await.0, StatusCode::OK);
        // A stop drops a move that hasn't gone out yet, so this one is waited for.
        while !sent.lock().unwrap().iter().any(|m| m[2..4] == [6, 1]) {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert_eq!(ask(&app, "/cameras/a", json!({ "action": "stop" })).await.0, StatusCode::OK);
        for (path, body, status, code) in [
            ("/cameras/nope", json!({ "action": "stop" }), StatusCode::NOT_FOUND, "not_found"),
            ("/cameras/a", json!({ "action": "explode" }), StatusCode::BAD_REQUEST, "bad_request"),
            ("/cameras/a", json!({ "action": "move", "x": "fast" }), StatusCode::BAD_REQUEST, "bad_request"),
            ("/cameras/a", json!({ "action": "shot", "shot": "none" }), StatusCode::NOT_FOUND, "not_found"),
            ("/switcher", json!({ "action": "cut" }), StatusCode::NOT_FOUND, "not_found"),
            ("/switcher", json!({ "action": "record" }), StatusCode::BAD_REQUEST, "bad_request"),
        ] {
            let (s, r) = ask(&app, path, body.clone()).await;
            assert_eq!((s, r["error"].as_str()), (status, Some(code)), "{path} {body}: {r}");
        }
        let (s, r) = ask(&app, "/cameras/a/shots", json!({ "name": "Choir" })).await;
        assert_eq!((s, &r["shot"]["pan"], &r["shot"]["tilt"], &r["shot"]["zoom"]), (StatusCode::OK, &json!(5), &json!(6), &json!(7)), "{r}");
        let id = r["shot"]["id"].as_str().unwrap().to_string();
        assert_eq!(call(&app, Method::GET, "/cameras/a/position", Value::Null, true).await.1["reading"]["position"], json!({ "pan": 5, "tilt": 6, "zoom": 7 }));
        ask(&app, &format!("/cameras/a/shots/{id}"), json!({ "name": "Choir left" })).await;
        assert_eq!(app.settings.get("videoControl").await.unwrap()["cameras"][0]["shots"][0]["name"], "Choir left", "saved");
        assert_eq!(ask(&app, "/cameras/a", json!({ "action": "shot", "shot": id })).await.0, StatusCode::OK);
        assert_eq!(call(&app, Method::DELETE, &format!("/cameras/a/shots/{id}"), Value::Null, true).await.0, StatusCode::OK);
        assert_eq!(app.settings.get("videoControl").await.unwrap()["cameras"][0]["shots"], json!([]));
        let sent = sent.lock().unwrap().clone();
        let drives: Vec<_> = sent.iter().filter(|m| m[2..4] == [6, 1]).map(|m| m[6..8].to_vec()).collect();
        assert_eq!(drives, [[2, 3], [3, 3]], "right, then stop");
        let told = async {
            loop {
                let m: Value = serde_json::from_str(&heard.recv().await.unwrap()).unwrap();
                if m["type"] == "video-control" && m["status"]["cameras"][0]["online"] == true {
                    return;
                }
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(3), told).await.expect("the pages are told");
        let _ = std::fs::remove_dir_all(dir);
    }
}
