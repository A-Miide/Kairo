//! The rules, tested: who may reach a director, what a worker may say, what a switch does, what a
//! version conflict does, that no PC can end up with two directors, and the whole thing with two
//! Kairo servers in one process, a director and a worker, on real sockets.

use std::net::SocketAddr;
use std::path::PathBuf;

use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{Request, StatusCode};
use serde_json::{json, Value};
use tower::ServiceExt;

use super::guard::{self, H_NONCE, H_PEER, H_SIG, H_TS};
use super::store::{Peer, Role};
use super::{api, net, sync};
use crate::util::{epoch_ms, lock};
use crate::Shared;

fn pc(name: &str) -> Shared {
    let app = crate::util::test_util::app(&crate::util::test_util::temp_dir("link"), PathBuf::new());
    app.link.set_name(name).unwrap();
    app
}

/// A PC that is a director with one paired worker; the worker's secret.
fn director_with_worker(worker_id: &str) -> (Shared, Vec<u8>) {
    let d = pc("Sanctuary PC");
    d.link.make_director().unwrap();
    let secret = vec![7u8; 32];
    lock(&d.link.inner.store).peers.push(Peer { id: worker_id.into(), name: "Booth PC".into(), secret: super::proto::hex(&secret), addr: None, role: Role::Worker, areas: Default::default(), status: false, share: Default::default(), paired_at: 1 });
    (d, secret)
}

const W: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

async fn api_call(app: &Shared, method: &str, path: &str, body: Value) -> (StatusCode, Value) {
    let req = Request::builder().method(method).uri(path).header("content-type", "application/json").body(Body::from(body.to_string())).unwrap();
    let res = api::router().with_state(app.clone()).oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = axum::body::to_bytes(res.into_body(), 1 << 20).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn wait(what: &str, mut f: impl FnMut() -> bool) {
    for _ in 0..200 {
        if f() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    panic!("timed out waiting for: {what}");
}

/// A segment's change. Its timer has a length, so it can be started.
fn change(item: &str, name: &str, base: u64, mut content: Value) -> Value {
    if let Some(o) = content.as_object_mut() {
        o.entry("params").or_insert(json!({ "mode": "duration", "durationSec": 600 }));
    }
    json!({ "area": "service", "item": item, "name": name, "base": base, "content": content })
}

fn log_has(app: &Shared, needle: &str) -> bool {
    lock(&app.link.inner.log).iter().any(|e| e.text.contains(needle))
}

// ── The central guard ──────────────────────────────────────────────────────

fn request(path: &str, remote: &str, headers: &[(&str, String)]) -> Request<Body> {
    let mut b = Request::builder().uri(path);
    for (k, v) in headers {
        b = b.header(*k, v);
    }
    let mut r = b.body(Body::empty()).unwrap();
    r.extensions_mut().insert(ConnectInfo(remote.parse::<SocketAddr>().unwrap()));
    r
}

fn signed(path: &str, remote: &str, secret: &[u8], peer: &str, ts: u64, nonce: &str) -> Request<Body> {
    let sig = guard::request_signature(secret, "GET", path, ts, nonce);
    request(path, remote, &[(H_PEER, peer.into()), (H_TS, ts.to_string()), (H_NONCE, nonce.into()), (H_SIG, sig)])
}

async fn status_of(app: &Shared, req: Request<Body>) -> StatusCode {
    net::peer_router(app.clone()).oneshot(req).await.unwrap().status()
}

#[tokio::test]
async fn the_guard_refuses_public_addresses_unsigned_requests_and_wrong_secrets() {
    let (d, secret) = director_with_worker(W);
    let n = "n".repeat(20);
    // A public address is refused before anything else, even for the pairing steps.
    assert_eq!(status_of(&d, request("/link/pair/start", "8.8.8.8:5000", &[])).await, StatusCode::FORBIDDEN);
    assert_eq!(status_of(&d, signed("/link/ws", "203.0.113.9:5000", &secret, W, epoch_ms(), &n)).await, StatusCode::FORBIDDEN);
    // On the network but unsigned.
    assert_eq!(status_of(&d, request("/link/ws", "192.168.1.9:5000", &[])).await, StatusCode::UNAUTHORIZED);
    // A wrong secret, an unknown PC, a stale time.
    assert_eq!(status_of(&d, signed("/link/ws", "192.168.1.9:5000", &[1u8; 32], W, epoch_ms(), &n)).await, StatusCode::UNAUTHORIZED);
    assert_eq!(status_of(&d, signed("/link/ws", "192.168.1.9:5000", &secret, "cccccccccccccccccccccccccccccccc", epoch_ms(), &n)).await, StatusCode::UNAUTHORIZED);
    assert_eq!(status_of(&d, signed("/link/ws", "192.168.1.9:5000", &secret, W, epoch_ms() - 10 * 60 * 1000, &n)).await, StatusCode::UNAUTHORIZED);
    // A right signature gets past the guard (the route then wants a WebSocket upgrade, not 401/403/404).
    let ok = status_of(&d, signed("/link/ws", "192.168.1.9:5000", &secret, W, epoch_ms(), &n)).await;
    assert!(![StatusCode::UNAUTHORIZED, StatusCode::FORBIDDEN, StatusCode::NOT_FOUND].contains(&ok), "{ok}");
    // The same request again is a replay.
    assert_eq!(status_of(&d, signed("/link/ws", "192.168.1.9:5000", &secret, W, epoch_ms(), &n)).await, StatusCode::UNAUTHORIZED);
    // Another route is behind the same guard: a signature for one path doesn't carry to another.
    let sig = guard::request_signature(&secret, "GET", "/link/ws", epoch_ms(), "m".repeat(20).as_str());
    let other = request("/link/anything", "192.168.1.9:5000", &[(H_PEER, W.into()), (H_TS, epoch_ms().to_string()), (H_NONCE, "m".repeat(20)), (H_SIG, sig)]);
    assert_eq!(status_of(&d, other).await, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_pc_that_is_not_the_director_has_no_door() {
    let app = pc("Booth PC");
    assert_eq!(status_of(&app, request("/link/pair/start", "192.168.1.9:5000", &[])).await, StatusCode::NOT_FOUND);
    let (_, secret) = director_with_worker(W);
    let n = "n".repeat(20);
    assert_eq!(status_of(&app, signed("/link/ws", "192.168.1.9:5000", &secret, W, epoch_ms(), &n)).await, StatusCode::NOT_FOUND);
}

// ── Roles: two directors are impossible ────────────────────────────────────

#[tokio::test]
async fn no_pc_can_end_up_with_two_directors() {
    let (d, _) = director_with_worker(W);
    // A worker can't become a director or show a code.
    let worker = pc("Booth PC");
    {
        let mut s = lock(&worker.link.inner.store);
        s.role = Role::Worker;
        s.peers.push(Peer { id: "dddddddddddddddddddddddddddddddd".into(), name: "Sanctuary PC".into(), secret: "00".into(), addr: None, role: Role::Director, areas: Default::default(), status: false, share: Default::default(), paired_at: 1 });
    }
    assert!(worker.link.make_director().is_err());
    assert_eq!(api_call(&worker, "POST", "/api/link/director", json!({ "confirm": true })).await.0, StatusCode::CONFLICT);
    assert_eq!(api_call(&worker, "POST", "/api/link/code", json!({})).await.0, StatusCode::CONFLICT);
    // A director can't join another director.
    let (st, _) = api_call(&d, "POST", "/api/link/join", json!({ "addr": "192.168.1.2:7788", "code": "123456", "confirm": true })).await;
    assert_eq!(st, StatusCode::CONFLICT);
    // A joiner that says it is linked already is turned away by the director's own door.
    let (st, _) = {
        let mut r = Request::builder().method("POST").uri("/link/pair/start").header("content-type", "application/json").body(Body::from(json!({ "id": W, "name": "x", "role": "worker", "msg": "00" }).to_string())).unwrap();
        r.extensions_mut().insert(ConnectInfo("127.0.0.1:9".parse::<SocketAddr>().unwrap()));
        let res = net::peer_router(d.clone()).oneshot(r).await.unwrap();
        (res.status(), ())
    };
    assert_eq!(st, StatusCode::CONFLICT);
    // The pairing needs the explicit confirmation.
    let standalone = pc("Third PC");
    assert_eq!(api_call(&standalone, "POST", "/api/link/director", json!({})).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(api_call(&standalone, "POST", "/api/link/join", json!({ "addr": "192.168.1.2:7788", "code": "123456" })).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(standalone.link.role(), Role::Standalone);
}

// ── Switches and enforcement on the director ───────────────────────────────

#[tokio::test]
async fn a_new_worker_starts_with_everything_off_and_switches_are_independent() {
    let (d, _) = director_with_worker(W);
    let (_, s) = api_call(&d, "GET", "/api/link/status", Value::Null).await;
    let p = &s["peers"][0];
    assert!(p["areas"].as_object().unwrap().values().all(|v| *v == false), "every area off");
    assert_eq!(p["status"], false);
    lock(&d.link.inner.store).peers.push(Peer { id: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee".into(), name: "Lights PC".into(), secret: "00".into(), addr: None, role: Role::Worker, areas: Default::default(), status: false, share: Default::default(), paired_at: 1 });
    assert_eq!(api_call(&d, "PUT", &format!("/api/link/peers/{W}"), json!({ "area": "lights", "on": true })).await.0, StatusCode::OK);
    let (_, s) = api_call(&d, "GET", "/api/link/status", Value::Null).await;
    let on = |i: usize, a: &str| s["peers"][i]["areas"][a].as_bool().unwrap();
    assert!(on(0, "lights") && !on(0, "service") && !on(1, "lights"), "one area for one worker only");
    assert_eq!(api_call(&d, "PUT", &format!("/api/link/peers/{W}"), json!({ "area": "nonsense", "on": true })).await.0, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn the_director_enforces_its_own_accept_switch() {
    let (d, _) = director_with_worker(W);
    let (t, r) = sync::on_change(&d, W, &change("seg-1", "Worship", 0, json!({ "light": "warm" }))).await;
    assert_eq!((t, r["code"].as_str()), ("nack", Some("off")), "off means nothing arrives");
    assert!(d.segments.get("seg-1").is_none());
    assert!(log_has(&d, "switched off"));
    d.link.set_area(W, "service", true).unwrap();
    let (t, r) = sync::on_change(&d, W, &change("seg-1", "Worship", 0, json!({ "light": "warm" }))).await;
    assert_eq!((t, r["version"].as_u64()), ("ack", Some(1)));
    assert_eq!(d.segments.get("seg-1").unwrap()["light"], "warm");
    // Master pause stops it too.
    d.link.set_paused(true);
    let (t, r) = sync::on_change(&d, W, &change("seg-2", "Offering", 0, json!({}))).await;
    assert_eq!((t, r["code"].as_str()), ("nack", Some("paused")));
    assert!(d.segments.get("seg-2").is_none());
}

#[tokio::test]
async fn a_bad_change_is_refused_not_applied() {
    let (d, _) = director_with_worker(W);
    d.link.set_area(W, "service", true).unwrap();
    for bad in [change("../x", "x", 0, json!({})), change("ok", "x", 0, json!("not an object")), json!({ "area": "nope", "item": "a", "content": {} })] {
        assert_eq!(sync::on_change(&d, W, &bad).await.0, "nack");
    }
    assert_eq!(sync::on_change(&d, "unknown-peer", &change("a", "a", 0, json!({}))).await.0, "nack", "not a paired worker");
}

// ── Versions: a worker stages, nothing replaces the director's item silently ─

#[tokio::test]
async fn a_worker_edit_goes_in_or_is_refused_with_a_reason() {
    let (d, _) = director_with_worker(W);
    d.link.set_area(W, "service", true).unwrap();
    let (_, r) = sync::on_change(&d, W, &change("seg-1", "Worship", 0, json!({ "light": "warm" }))).await;
    assert_eq!(r["version"], 1);
    // Not reached yet and started from the director's version: it goes in.
    let (t, r) = sync::on_change(&d, W, &change("seg-1", "Worship", 1, json!({ "light": "blue" }))).await;
    assert_eq!((t, r["version"].as_u64()), ("ack", Some(2)));
    // The director edits it meanwhile: the worker's edit from the old version is refused, and the director's stands.
    d.segments.update("seg-1", &json!({ "light": "red" })).unwrap();
    let (t, r) = sync::on_change(&d, W, &change("seg-1", "Worship", 2, json!({ "light": "green" }))).await;
    assert_eq!((t, r["code"].as_str(), r["reason"].as_str()), ("nack", Some("refused"), Some("it was changed on the director")));
    assert_eq!(d.segments.get("seg-1").unwrap()["light"], "red");
    // A worker that never saw the item can't write over it either; the same content twice changes nothing.
    assert_eq!(sync::on_change(&d, W, &change("seg-1", "Worship", 0, json!({ "light": "teal" }))).await.0, "nack");
    let same = super::areas::Area::Service.get(&d, "seg-1").await.unwrap().content;
    assert_eq!(sync::on_change(&d, W, &json!({ "area": "service", "item": "seg-1", "name": "Worship", "base": 9, "content": same })).await.0, "ack");
    // An item the director removed is not brought back by an old edit.
    d.segments.remove("seg-1");
    let (t, r) = sync::on_change(&d, W, &change("seg-1", "Worship", 3, json!({ "light": "green" }))).await;
    assert_eq!((t, r["reason"].as_str()), ("nack", Some("it was removed on the director")));
    assert!(d.segments.get("seg-1").is_none());
}

#[tokio::test]
async fn a_segment_that_has_started_or_passed_is_frozen_for_workers_and_later_ones_stay_editable() {
    let (d, _) = director_with_worker(W);
    d.link.set_area(W, "service", true).unwrap();
    for id in ["seg-1", "seg-2"] {
        sync::on_change(&d, W, &change(id, id, 0, json!({ "light": "warm" }))).await;
    }
    d.segments.start("seg-1", None);
    let (t, r) = sync::on_change(&d, W, &change("seg-1", "seg-1", 1, json!({ "light": "blue" }))).await;
    assert_eq!((t, r["reason"].as_str()), ("nack", Some("it is live now")));
    assert_eq!(d.segments.get("seg-1").unwrap()["light"], "warm", "what is live isn't touched");
    d.segments.stop("seg-1", true);
    let (_, r) = sync::on_change(&d, W, &change("seg-1", "seg-1", 1, json!({ "light": "green" }))).await;
    assert_eq!(r["reason"], "its segment is over");
    assert_eq!(d.segments.get("seg-1").unwrap()["light"], "warm", "nobody edits the past");
    // The segment still to come takes a last-minute note.
    let (t, _) = sync::on_change(&d, W, &change("seg-2", "seg-2", 1, json!({ "light": "blue" }))).await;
    assert_eq!(t, "ack");
    assert_eq!(d.segments.get("seg-2").unwrap()["light"], "blue");
}

#[tokio::test]
async fn a_worker_fills_an_empty_slot_at_once() {
    let (d, _) = director_with_worker(W);
    d.link.set_area(W, "service", true).unwrap();
    let seg = d.segments.add("Worship", &json!({}));
    let id = seg["id"].as_str().unwrap().to_string();
    d.segments.update(&id, &json!({ "params": { "mode": "duration", "durationSec": 600 } })).unwrap();
    let (t, _) = sync::on_change(&d, W, &change(&id, "Worship", 0, json!({ "light": "warm", "scenes": ["a"] }))).await;
    assert_eq!(t, "ack", "an empty slot takes it whatever version the worker saw");
    assert_eq!(d.segments.get(&id).unwrap()["light"], "warm");
    // Filled in, the slot is no longer empty: the next edit from an old version is refused.
    d.segments.update(&id, &json!({ "light": "red" })).unwrap();
    assert_eq!(sync::on_change(&d, W, &change(&id, "Worship", 1, json!({ "light": "green", "scenes": ["a"] }))).await.0, "nack");
    // A started segment is frozen even when it is empty.
    let empty = d.segments.add("Offering", &json!({}));
    let eid = empty["id"].as_str().unwrap().to_string();
    d.segments.update(&eid, &json!({ "params": { "mode": "duration", "durationSec": 60 } })).unwrap();
    d.segments.start(&eid, None);
    assert_eq!(sync::on_change(&d, W, &change(&eid, "Offering", 0, json!({ "light": "warm" }))).await.0, "nack");
}

const DIR: &str = "dddddddddddddddddddddddddddddddd";

/// A PC that is a worker of a director whose id is `DIR`.
fn worker_pc() -> Shared {
    let w = pc("Booth PC");
    {
        let mut s = lock(&w.link.inner.store);
        s.role = Role::Worker;
        s.peers.push(Peer { id: DIR.into(), name: "Sanctuary PC".into(), secret: "00".into(), addr: None, role: Role::Director, areas: Default::default(), status: false, share: Default::default(), paired_at: 1 });
    }
    w
}

async fn deliver(d: &Shared, w: &Shared) -> usize {
    let frames = sync::copies_due(d, W).await;
    for (_, f) in &frames {
        sync::on_copy(w, f).await;
    }
    frames.len()
}

#[tokio::test]
async fn the_directors_copy_is_off_by_default_and_read_only_for_the_worker() {
    let (d, _) = director_with_worker(W);
    let w = worker_pc();
    d.link.set_area(W, "service", true).unwrap();
    let seg = d.segments.add("Opening", &json!({}));
    let id = seg["id"].as_str().unwrap().to_string();
    d.segments.update(&id, &json!({ "light": "warm", "params": { "mode": "duration", "durationSec": 600 } })).unwrap();
    // Off until the director switches it on, per area.
    assert!(sync::copies_due(&d, W).await.is_empty());
    d.link.set_share(W, "lights", true).unwrap();
    assert!(!sync::copies_due(&d, W).await.iter().any(|(_, f)| f["area"] == "service"), "another area's switch doesn't share this one");
    d.link.set_share(W, "service", true).unwrap();
    assert!(deliver(&d, &w).await > 0);
    let there = w.segments.get(&id).expect("the worker has the director's item to edit from");
    assert_eq!(there["light"], "warm");
    assert_eq!(there["status"], "pending", "a copy never goes live");
    let k = lock(&w.link.inner.data).known.get(&format!("service/{id}")).cloned().unwrap();
    assert_eq!(k.v, 1, "the worker's next edit starts from the director's version");
    // Nothing to send twice.
    d.link.inner.sent_copy.lock().unwrap().insert(format!("{W}|service/{id}"), format!("1:{}", super::proto::fingerprint(&super::areas::Area::Service.get(&d, &id).await.unwrap().content)));
    assert!(!sync::copies_due(&d, W).await.iter().any(|(_, f)| f["item"] == id.as_str()));

    // The director changes it; the worker had not touched it, so it follows.
    d.segments.update(&id, &json!({ "light": "red" })).unwrap();
    deliver(&d, &w).await;
    assert_eq!(w.segments.get(&id).unwrap()["light"], "red");
    assert_eq!(lock(&w.link.inner.data).known.get(&format!("service/{id}")).unwrap().v, 2);

    // The worker edits; the director changes it again. The director's copy wins.
    w.segments.update(&id, &json!({ "light": "blue" })).unwrap();
    d.segments.update(&id, &json!({ "light": "purple" })).unwrap();
    deliver(&d, &w).await;
    assert_eq!(w.segments.get(&id).unwrap()["light"], "purple");
    assert_eq!(lock(&w.link.inner.data).known.get(&format!("service/{id}")).unwrap().v, 3);

    // A deletion on the worker doesn't reach the director; its next copy brings the item back.
    w.segments.remove(&id);
    d.segments.update(&id, &json!({ "light": "gold" })).unwrap();
    deliver(&d, &w).await;
    assert_eq!(w.segments.get(&id).unwrap()["light"], "gold");
    assert!(d.segments.get(&id).is_some());
}

#[tokio::test]
async fn only_the_director_sends_a_copy() {
    let (d, _) = director_with_worker(W);
    d.link.set_share(W, "service", true).unwrap();
    assert!(matches!(guard::admit(Role::Worker, "copy"), guard::Admit::Ok));
    assert!(!matches!(guard::admit(Role::Director, "copy"), guard::Admit::Ok), "a worker can't send one");
    net::handle(&d, W, "copy", &json!({ "area": "service", "item": "x-1", "name": "x", "v": 1, "content": { "light": "red" } })).await;
    assert!(d.segments.get("x-1").is_none());
    assert!(log_has(&d, "unexpected message"));
    // A PC that isn't a worker ignores one too.
    sync::on_copy(&d, &json!({ "area": "service", "item": "x-1", "name": "x", "v": 1, "content": { "light": "red" } })).await;
    assert!(d.segments.get("x-1").is_none());
}

// ── A worker never goes live ───────────────────────────────────────────────

#[tokio::test]
async fn nothing_a_worker_sends_can_go_live() {
    let (d, _) = director_with_worker(W);
    d.link.set_area(W, "service", true).unwrap();
    d.link.set_area(W, "lights", true).unwrap();
    sync::on_change(&d, W, &change("seg-1", "Worship", 0, json!({}))).await;
    // The connection handler's own dispatch: a live action from a worker is refused before any code that could act.
    for t in ["start", "segment-start", "lights", "screen", "message", "go"] {
        net::handle(&d, W, t, &json!({ "segment": "seg-1", "id": "seg-1" })).await;
    }
    assert_eq!(d.segments.get("seg-1").unwrap()["status"], "pending");
    assert!(log_has(&d, "Workers can't go live"));
    assert!(lock(&d.hub.live).screen_now.is_none() && lock(&d.hub.live).monitor_message.is_empty());
}

#[tokio::test]
async fn a_worker_pc_does_not_start_segments_itself() {
    let w = worker_pc();
    let seg = w.segments.add("Worship", &json!({}));
    let id = seg["id"].as_str().unwrap().to_string();
    w.segments.update(&id, &json!({ "params": { "mode": "duration", "durationSec": 600 } })).unwrap();
    let call = |path: String| {
        let req = Request::builder().method("POST").uri(path).header("content-type", "application/json").body(Body::from("{}")).unwrap();
        crate::routes_library::router().with_state(w.clone()).oneshot(req)
    };
    let res = call(format!("/api/segments/{id}/start")).await.unwrap();
    assert_eq!(res.status(), StatusCode::CONFLICT);
    let body: Value = serde_json::from_slice(&axum::body::to_bytes(res.into_body(), 1 << 20).await.unwrap()).unwrap();
    assert!(body["message"].as_str().unwrap().contains("Sanctuary PC"), "{body}");
    assert_eq!(w.segments.get(&id).unwrap()["status"], "pending");
    let trigger = w.segments.get(&id).unwrap()["trigger"]["id"].as_str().unwrap().to_string();
    assert_eq!(call(format!("/api/triggers/{trigger}/fire")).await.unwrap().status(), StatusCode::CONFLICT);
}

#[tokio::test]
async fn sending_everything_does_not_copy_in_a_second_starter_list() {
    use super::areas::Area;
    let (d, _) = director_with_worker(W);
    d.link.set_area(W, "service", true).unwrap();
    let seg = d.segments.add("Prayer", &json!({}));
    let id = seg["id"].as_str().unwrap().to_string();
    let same = Area::Service.get(&d, &id).await.unwrap().content;
    let before = d.segments.list().len();
    // The worker's own "Prayer", made on that PC with its own id, exactly like the director's.
    let (t, _) = sync::on_change(&d, W, &json!({ "area": "service", "item": "worker-prayer", "name": "Prayer", "base": 0, "content": same })).await;
    assert_eq!(t, "ack");
    assert_eq!(d.segments.list().len(), before, "already here: not added again");
    assert!(log_has(&d, "is already here"));
    // One that differs is new and goes in.
    let mut other = same.clone();
    other["light"] = json!("warm");
    sync::on_change(&d, W, &json!({ "area": "service", "item": "worker-prayer", "name": "Prayer", "base": 0, "content": other })).await;
    assert_eq!(d.segments.list().len(), before + 1);
}

// ── Two Kairo servers in one process ───────────────────────────────────────

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_director_and_a_worker_pair_prepare_survive_a_dropped_link_and_resync() {
    let (d, w) = (pc("Sanctuary PC"), pc("Booth PC"));

    // Pairing: the director shows a code, the worker types it. A wrong code fails, the right one works once.
    assert_eq!(api_call(&d, "POST", "/api/link/director", json!({ "confirm": true })).await.0, StatusCode::OK);
    let port = net::listening_port(&d).expect("the director listens");
    let (_, c) = api_call(&d, "POST", "/api/link/code", json!({})).await;
    let code = c["code"].as_str().unwrap().to_string();
    let addr = format!("127.0.0.1:{port}");
    let wrong = if code == "000000" { "000001" } else { "000000" };
    let (st, _) = api_call(&w, "POST", "/api/link/join", json!({ "addr": addr, "code": wrong, "confirm": true })).await;
    assert_ne!(st, StatusCode::OK);
    assert_eq!(w.link.role(), Role::Standalone, "a wrong code links nothing");
    tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
    let (st, _) = api_call(&w, "POST", "/api/link/join", json!({ "addr": addr, "code": code, "confirm": true })).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!((w.link.role(), d.link.role()), (Role::Worker, Role::Director));
    let third = pc("Third PC");
    let (st, _) = api_call(&third, "POST", "/api/link/join", json!({ "addr": addr, "code": code, "confirm": true })).await;
    assert_ne!(st, StatusCode::OK, "a code works once");
    let (dir_id, w_id) = (d.link.self_id(), w.link.self_id());
    assert!(lock(&d.link.inner.store).peer(&w_id).is_some_and(|p| p.areas.is_empty() && p.role == Role::Worker), "new worker: everything off");
    let secrets_match = lock(&d.link.inner.store).peer(&w_id).unwrap().secret == lock(&w.link.inner.store).peer(&dir_id).unwrap().secret;
    assert!(secrets_match, "both PCs hold the same secret, and it never travelled");

    // The worker connects by itself.
    tokio::spawn(net::worker_loop(w.clone()));
    wait("the link to come up", || w.link.connected(&dir_id) && d.link.connected(&w_id)).await;

    // Switches: the worker sends, the director hasn't accepted yet: nothing goes anywhere.
    api_call(&w, "PUT", &format!("/api/link/peers/{dir_id}"), json!({ "area": "service", "on": true })).await;
    sync::scan_and_send(&w).await; // the starting point
    let seg = w.segments.add("Worship", &json!({}));
    let id = seg["id"].as_str().unwrap().to_string();
    w.segments.update(&id, &json!({ "light": "warm", "params": { "mode": "duration", "durationSec": 600 } })).unwrap();
    sync::scan_and_send(&w).await;
    tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    assert!(d.segments.get(&id).is_none(), "the director hasn't accepted this area");
    // Even if it were sent, the director's own switch decides.
    w.link.send(&dir_id, "change", change(&id, "Worship", 0, json!({})));
    wait("the director to refuse it", || log_has(&d, "switched off")).await;
    assert!(d.segments.get(&id).is_none());

    // The director accepts the area; the worker is told, and its change goes in.
    api_call(&d, "PUT", &format!("/api/link/peers/{w_id}"), json!({ "area": "service", "on": true })).await;
    wait("the worker to learn the policy", || lock(&w.link.inner.policy).as_ref().is_some_and(|p| p["areas"]["service"] == true)).await;
    sync::scan_and_send(&w).await;
    wait("the segment to arrive", || d.segments.get(&id).is_some()).await;
    assert_eq!(d.segments.get(&id).unwrap()["name"], "Worship");
    assert_eq!(d.segments.get(&id).unwrap()["status"], "pending", "arriving is not going live");
    wait("the worker to hear it was taken", || lock(&w.link.inner.data).known.get(&format!("service/{id}")).is_some_and(|k| k.v == 1)).await;

    // An edit follows; then the director edits too, and the worker's next edit is refused.
    w.segments.update(&id, &json!({ "name": "Worship set" })).unwrap();
    sync::scan_and_send(&w).await;
    wait("the rename", || d.segments.get(&id).unwrap()["name"] == "Worship set").await;
    wait("the ack", || lock(&w.link.inner.data).known.get(&format!("service/{id}")).is_some_and(|k| k.v == 2)).await;
    d.segments.update(&id, &json!({ "name": "Worship (director)" })).unwrap();
    w.segments.update(&id, &json!({ "name": "Worship W2" })).unwrap();
    sync::scan_and_send(&w).await;
    wait("the worker to hear it was refused", || log_has(&w, "it was changed on the director")).await;
    assert_eq!(d.segments.get(&id).unwrap()["name"], "Worship (director)", "the director's edit stands");

    // The segment goes live: the worker's next edit is refused, the live one is not touched.
    d.segments.start(&id, None);
    w.segments.update(&id, &json!({ "name": "Worship W3" })).unwrap();
    sync::scan_and_send(&w).await;
    wait("the live segment's refusal", || log_has(&w, "it is live now")).await;
    assert_eq!(d.segments.get(&id).unwrap()["name"], "Worship (director)");
    d.segments.stop(&id, true);

    // A live action from the worker is refused over the real connection too.
    w.link.send(&dir_id, "start", json!({ "segment": id }));
    wait("the director to refuse it", || log_has(&d, "Workers can't go live")).await;
    assert_eq!(d.segments.get(&id).unwrap()["status"], "done");

    // The director shows live status to a worker only when asked; the worker sees it and can do nothing with it.
    api_call(&d, "PUT", &format!("/api/link/peers/{w_id}"), json!({ "status": true })).await;
    d.segments.start(&id, None);
    for _ in 0..30 {
        sync::send_live(&d).await;
        if lock(&w.link.inner.live)["segment"].is_string() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(lock(&w.link.inner.live)["segment"], "Worship (director)");
    assert!(lock(&w.hub.live).screen_now.is_none(), "nothing goes up on the worker");
    d.segments.stop(&id, true);

    // The link drops. Both carry on alone.
    d.link.drop_conn(&w_id);
    wait("both to notice", || !d.link.connected(&w_id) && !w.link.connected(&dir_id)).await;
    d.segments.update(&id, &json!({ "name": "Director alone" })).unwrap();
    let second = w.segments.add("Offering", &json!({}));
    let second_id = second["id"].as_str().unwrap().to_string();
    w.segments.update(&second_id, &json!({ "name": "Offering and tithes" })).unwrap();
    assert_eq!(d.segments.get(&id).unwrap()["name"], "Director alone");
    assert!(w.segments.get(&second_id).is_some());

    // It comes back by itself, and what the worker prepared meanwhile goes across.
    wait("the worker to reconnect", || w.link.connected(&dir_id) && d.link.connected(&w_id)).await;
    wait("the policy again", || lock(&w.link.inner.policy).as_ref().is_some_and(|p| p["areas"]["service"] == true)).await;
    sync::scan_and_send(&w).await;
    wait("the offering to arrive after the link came back", || d.segments.get(&second_id).is_some()).await;
    assert_eq!(d.segments.get(&second_id).unwrap()["name"], "Offering and tithes");

    // The director shares its copy of the order of service: the worker gets it, read-only, over the real connection.
    let own = d.segments.add("From the director", &json!({}));
    let own_id = own["id"].as_str().unwrap().to_string();
    d.segments.update(&own_id, &json!({ "light": "warm", "params": { "mode": "duration", "durationSec": 300 } })).unwrap();
    sync::send_copies(&d).await;
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    assert!(w.segments.get(&own_id).is_none(), "off by default: nothing is shared");
    api_call(&d, "PUT", &format!("/api/link/peers/{w_id}"), json!({ "area": "service", "share": true, "on": true })).await;
    for _ in 0..50 {
        sync::send_copies(&d).await;
        if w.segments.get(&own_id).is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert!(w.segments.get(&own_id).is_some(), "the director's copy reaches the worker");
    assert_eq!(w.segments.get(&own_id).unwrap()["status"], "pending");

    // A PC that claims a role it can't have is cut off: two directors can't be linked.
    w.link.send(&dir_id, "hello", json!({ "role": "director", "name": "Booth PC" }));
    wait("the director to refuse a second director", || log_has(&d, "can't be linked")).await;

    // Unlinking from the worker removes the pairing on both sides, secrets and all.
    wait("the worker to be back", || w.link.connected(&dir_id)).await;
    assert_eq!(api_call(&w, "DELETE", &format!("/api/link/peers/{dir_id}"), Value::Null).await.0, StatusCode::OK);
    wait("the director to forget the worker", || lock(&d.link.inner.store).peers.is_empty()).await;
    assert_eq!((w.link.role(), d.link.role()), (Role::Standalone, Role::Director));
    assert!(super::store::Store::load(&d.link.inner.dir).peers.is_empty() && super::store::Store::load(&w.link.inner.dir).peers.is_empty(), "the secrets are gone from disk on both PCs");
    assert!(d.link.secret_of(&w_id).is_none() && w.link.secret_of(&dir_id).is_none());
    // Both still work alone.
    assert!(d.segments.get(&second_id).is_some() && w.segments.get(&second_id).is_some());
}

#[tokio::test]
async fn the_rooms_colour_travels_with_the_directors_status() {
    // One process shares one mood, so the director's side and the worker's side are checked in turn.
    let (d, _) = director_with_worker("w");
    assert!(crate::mood::set(serde_json::json!({ "primary": "#336699", "text": "#ffeedd" })));
    let snap = super::sync::live_snapshot(&d).await;
    assert_eq!(snap["mood"]["primary"], "#336699", "the status carries the mood");
    let w = pc("worker");
    lock(&w.link.inner.store).role = Role::Worker;
    // A bad mood from the director changes nothing; a good one is kept for the screens.
    assert!(super::net::handle(&w, "dir", "status", &serde_json::json!({ "mood": { "primary": "blue" } })).await);
    assert_eq!(crate::mood::kept().unwrap()["primary"], "#336699");
    assert!(super::net::handle(&w, "dir", "status", &serde_json::json!({ "mood": { "primary": "#112233" } })).await);
    assert_eq!(crate::mood::kept().unwrap()["primary"], "#112233");
}

// ── Live areas: the PC that runs the lights ───────────────────────────────

/// A stand-in connection to a peer: the frames the PC sends it.
fn fake_conn(app: &Shared, peer: &str) -> tokio::sync::mpsc::Receiver<(String, Value)> {
    let (tx, rx) = tokio::sync::mpsc::channel(64);
    lock(&app.link.inner.conns).insert(peer.into(), super::Conn { tx, gen: 0 });
    rx
}

#[tokio::test]
async fn the_director_gives_lights_to_a_worker_and_its_cues_go_there_while_it_is_connected() {
    use super::LightsRoute;
    let (d, _) = director_with_worker(W);
    assert_eq!(d.link.lights_route(), LightsRoute::Here, "the director runs every area by default");
    assert!(d.link.set_owner("screens", Some(W)).is_err(), "only Lights can be given away");
    assert!(d.link.set_owner("lights", Some("nobody")).is_err());
    d.link.set_owner("lights", Some(W)).unwrap();
    assert_eq!(d.link.lights_route(), LightsRoute::Here, "a worker that isn't connected: the lights stay here");
    let mut rx = fake_conn(&d, W);
    d.link.send_policy(W);
    let (t, policy) = rx.recv().await.unwrap();
    assert_eq!((t.as_str(), policy["runs"].clone()), ("policy", json!(["lights"])));
    assert_eq!(d.link.lights_route(), LightsRoute::Forward(W.into()));
    // A segment's look (or one pressed by hand) goes to the worker, by id and name.
    crate::lighting::call(&d, "warm", Some(2.0)).await.unwrap();
    let (t, cue) = rx.recv().await.unwrap();
    assert_eq!((t.as_str(), cue["kind"].as_str(), cue["id"].as_str(), cue["fade"].as_f64()), ("cue", Some("look"), Some("warm"), Some(2.0)));
    assert_eq!(d.link.lights_view()["runsOn"], "Booth PC");
    // Take back.
    d.link.set_owner("lights", None).unwrap();
    assert_eq!(d.link.lights_route(), LightsRoute::Here);
    // A worker that is unlinked gives its areas back.
    d.link.set_owner("lights", Some(W)).unwrap();
    d.link.forget_peer(W);
    assert!(d.link.owner("lights").is_none());
}

#[tokio::test]
async fn the_director_shows_what_the_pc_running_the_lights_reports_and_only_from_that_pc() {
    let (d, _) = director_with_worker(W);
    d.link.set_owner("lights", Some(W)).unwrap();
    let _rx = fake_conn(&d, W);
    super::live::on_state(&d.link, "someone-else", &json!({ "area": "lights", "state": { "look": "Fake", "blackout": false } }));
    assert!(super::live::lights_now(&d.link).is_none(), "a report from a PC that doesn't run the lights is dropped");
    super::live::on_state(&d.link, W, &json!({ "area": "lights", "state": { "look": "Warm", "blackout": false } }));
    assert_eq!(super::live::lights_now(&d.link).as_deref(), Some("Warm"));
    let st = crate::lighting::status_with(&d.link);
    assert_eq!((st["remote"]["runsOn"].as_str(), st["blackout"].as_bool()), (Some("Booth PC"), Some(false)), "the Lights view shows that PC's state");
    assert_eq!(sync::live_snapshot(&d).await["lights"], "Warm", "workers see what the room sees");
    let areas = d.link.live_areas_json();
    let lights = areas.as_array().unwrap().iter().find(|a| a["id"] == "lights").unwrap();
    assert_eq!((lights["owner"].as_str(), lights["connected"].as_bool(), lights["state"]["look"].as_str()), (Some(W), Some(true), Some("Warm")));
    super::live::on_state(&d.link, W, &json!({ "area": "lights", "state": { "look": "Warm", "blackout": true } }));
    assert_eq!(super::live::lights_now(&d.link).as_deref(), Some("Blackout"));
    // It drops: its report goes, and the lights are back on the director.
    lock(&d.link.inner.conns).remove(W);
    super::live::on_drop(&d.link, W, "Booth PC");
    assert!(log_has(&d, "Lights are on this PC while Booth PC is away."));
    assert_eq!(d.link.lights_route(), super::LightsRoute::Here);
}

#[tokio::test]
async fn a_worker_runs_the_lights_only_when_given_them() {
    use super::LightsRoute;
    let w = worker_pc();
    assert!(matches!(w.link.lights_route(), LightsRoute::Refuse(why) if why.contains("Sanctuary PC")));
    // Not given Lights: a cue is ignored.
    super::live::on_cue(&w, &json!({ "kind": "look", "id": "warm", "name": "Warm" })).await;
    assert!(log_has(&w, "this PC doesn't run them"));
    sync::on_policy(&w.link, &json!({ "areas": {}, "runs": ["lights"] }));
    assert!(log_has(&w, "This PC now runs: lights."));
    assert_eq!(w.link.lights_route(), LightsRoute::Here);
    assert_eq!(w.link.lights_view(), json!({ "runsFor": "Sanctuary PC" }));
    // A look that isn't on this PC is said plainly, not guessed.
    super::live::on_cue(&w, &json!({ "kind": "look", "id": "no-such-look", "name": "No Such Look" })).await;
    assert!(log_has(&w, "the look No Such Look isn't on this PC"));
    assert_eq!(w.link.live_areas_json(), json!([{ "id": "lights", "label": "Lights" }]));
    // Taken back.
    sync::on_policy(&w.link, &json!({ "areas": {}, "runs": [] }));
    assert!(matches!(w.link.lights_route(), LightsRoute::Refuse(_)));
}

