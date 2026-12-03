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
    lock(&d.link.inner.store).peers.push(Peer { id: worker_id.into(), name: "Booth PC".into(), secret: super::proto::hex(&secret), addr: None, role: Role::Worker, areas: Default::default(), status: false, paired_at: 1 });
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
        s.peers.push(Peer { id: "dddddddddddddddddddddddddddddddd".into(), name: "Sanctuary PC".into(), secret: "00".into(), addr: None, role: Role::Director, areas: Default::default(), status: false, paired_at: 1 });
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
    lock(&d.link.inner.store).peers.push(Peer { id: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee".into(), name: "Lights PC".into(), secret: "00".into(), addr: None, role: Role::Worker, areas: Default::default(), status: false, paired_at: 1 });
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
    // An area that is on but not built says so, and writes nothing.
    d.link.set_paused(false);
    d.link.set_area(W, "slides", true).unwrap();
    let mut c = change("deck-1", "Welcome", 0, json!({}));
    c["area"] = json!("slides");
    assert_eq!(sync::on_change(&d, W, &c).await.1["code"], "unsupported");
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

// ── Versions: conflicts are detected, never guessed ────────────────────────

#[tokio::test]
async fn a_change_on_an_old_version_is_not_applied_and_the_director_keeps_its_edit() {
    let (d, _) = director_with_worker(W);
    d.link.set_area(W, "service", true).unwrap();
    let (_, r) = sync::on_change(&d, W, &change("seg-1", "Worship", 0, json!({ "light": "warm" }))).await;
    assert_eq!(r["version"], 1);
    let (_, r) = sync::on_change(&d, W, &change("seg-1", "Worship", 1, json!({ "light": "blue" }))).await;
    assert_eq!(r["version"], 2);
    // The director edits it meanwhile.
    d.segments.update("seg-1", &json!({ "light": "red" })).unwrap();
    let (t, r) = sync::on_change(&d, W, &change("seg-1", "Worship", 2, json!({ "light": "green" }))).await;
    assert_eq!((t, r["code"].as_str(), r["current"].as_u64()), ("nack", Some("conflict"), Some(3)));
    assert_eq!(d.segments.get("seg-1").unwrap()["light"], "red", "the director's edit wins");
    // A worker that never saw the item can't create over it either.
    let (t, r) = sync::on_change(&d, W, &change("seg-1", "Worship", 0, json!({ "light": "green" }))).await;
    assert_eq!((t, r["code"].as_str()), ("nack", Some("conflict")));
    // Starting again from the director's version is the worker's choice, and then it applies.
    let (t, r) = sync::on_change(&d, W, &change("seg-1", "Worship", 3, json!({ "light": "green" }))).await;
    assert_eq!((t, r["version"].as_u64()), ("ack", Some(4)));
    // The same change twice changes nothing.
    let (t, _) = sync::on_change(&d, W, &change("seg-1", "Worship", 4, json!({ "light": "green" }))).await;
    assert_eq!(t, "ack");
    let (_, s) = api_call(&d, "GET", "/api/link/status", Value::Null).await;
    let states: Vec<&str> = s["changes"].as_array().unwrap().iter().map(|c| c["state"].as_str().unwrap()).collect();
    assert!(states.contains(&"rejected") && states.contains(&"applied"));
}

#[tokio::test]
async fn a_change_to_something_live_is_held_and_goes_in_when_it_is_not_live() {
    let (d, _) = director_with_worker(W);
    d.link.set_area(W, "service", true).unwrap();
    sync::on_change(&d, W, &change("seg-1", "Worship", 0, json!({ "light": "warm" }))).await;
    d.segments.start("seg-1", None);
    assert_eq!(d.segments.get("seg-1").unwrap()["status"], "live");
    let (t, r) = sync::on_change(&d, W, &change("seg-1", "Worship", 1, json!({ "light": "blue" }))).await;
    assert_eq!((t, r["state"].as_str()), ("ack", Some("held")));
    assert_eq!(d.segments.get("seg-1").unwrap()["light"], "warm", "what is live isn't touched");
    sync::release_held(&d).await;
    assert_eq!(d.segments.get("seg-1").unwrap()["light"], "warm", "still live: still held");
    d.segments.stop("seg-1", true);
    sync::release_held(&d).await;
    assert_eq!(d.segments.get("seg-1").unwrap()["light"], "blue");
    assert!(lock(&d.link.inner.data).held.is_empty());
    // The director can also say "apply it now" while it is live, or decline it.
    d.segments.start("seg-1", None);
    sync::on_change(&d, W, &change("seg-1", "Worship", 2, json!({ "light": "green" }))).await;
    let id = lock(&d.link.inner.data).held[0].id;
    sync::decide_held(&d, id, false).await.unwrap();
    assert!(lock(&d.link.inner.data).held.is_empty());
    assert_eq!(d.segments.get("seg-1").unwrap()["light"], "blue");
    sync::on_change(&d, W, &change("seg-1", "Worship", 2, json!({ "light": "green" }))).await;
    let id = lock(&d.link.inner.data).held[0].id;
    sync::decide_held(&d, id, true).await.unwrap();
    assert_eq!(d.segments.get("seg-1").unwrap()["light"], "green");
    assert_eq!(d.segments.get("seg-1").unwrap()["status"], "live", "applying a change never stops what is live");
}

#[tokio::test]
async fn the_director_can_undo_the_last_change_to_an_item() {
    let (d, _) = director_with_worker(W);
    d.link.set_area(W, "service", true).unwrap();
    sync::on_change(&d, W, &change("seg-1", "Worship", 0, json!({ "light": "warm" }))).await;
    sync::on_change(&d, W, &change("seg-1", "Worship", 1, json!({ "light": "blue" }))).await;
    let ids: Vec<u64> = lock(&d.link.inner.data).history.iter().filter(|c| c.state == "applied").map(|c| c.id).collect();
    assert!(sync::revert(&d, ids[0]).await.is_err(), "only the last change to an item");
    sync::revert(&d, ids[1]).await.unwrap();
    assert_eq!(d.segments.get("seg-1").unwrap()["light"], "warm");
    // The first change made the item: undoing it removes it. A live item can't be undone.
    sync::revert(&d, ids[0]).await.unwrap();
    assert!(d.segments.get("seg-1").is_none());
    sync::on_change(&d, W, &change("seg-2", "Offering", 0, json!({}))).await;
    d.segments.start("seg-2", None);
    let last = lock(&d.link.inner.data).history.last().unwrap().id;
    assert!(sync::revert(&d, last).await.is_err());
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
    w.segments.update(&id, &json!({ "params": { "mode": "duration", "durationSec": 600 } })).unwrap();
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

    // An edit follows; then the director edits too, and the worker's next edit is not applied.
    w.segments.update(&id, &json!({ "name": "Worship set" })).unwrap();
    sync::scan_and_send(&w).await;
    wait("the rename", || d.segments.get(&id).unwrap()["name"] == "Worship set").await;
    wait("the ack", || lock(&w.link.inner.data).known.get(&format!("service/{id}")).is_some_and(|k| k.v == 2)).await;
    d.segments.update(&id, &json!({ "name": "Worship (director)" })).unwrap();
    w.segments.update(&id, &json!({ "name": "Worship W2" })).unwrap();
    sync::scan_and_send(&w).await;
    wait("the conflict to reach the worker", || lock(&w.link.inner.data).known.get(&format!("service/{id}")).is_some_and(|k| k.conflict.is_some())).await;
    assert_eq!(d.segments.get(&id).unwrap()["name"], "Worship (director)", "the director's edit stands");
    let (_, s) = api_call(&w, "GET", "/api/link/status", Value::Null).await;
    assert_eq!(s["conflicts"].as_array().unwrap().len(), 1, "the worker is told");

    // The worker chooses to send its version again; the segment is live, so it is held, then goes in.
    api_call(&w, "POST", "/api/link/conflicts", json!({ "area": "service", "item": id, "choice": "mine" })).await;
    d.segments.start(&id, None);
    sync::scan_and_send(&w).await;
    wait("the held change", || !lock(&d.link.inner.data).held.is_empty()).await;
    assert_eq!(d.segments.get(&id).unwrap()["name"], "Worship (director)");
    d.segments.stop(&id, true);
    sync::release_held(&d).await;
    assert_eq!(d.segments.get(&id).unwrap()["name"], "Worship W2");

    // The director can read who changed what, and undo the last change.
    let (_, s) = api_call(&d, "GET", "/api/link/status", Value::Null).await;
    let last = s["changes"].as_array().unwrap().iter().find(|c| c["state"] == "applied").unwrap().clone();
    assert_eq!(last["by"], "Booth PC");
    assert_eq!(last["revertable"], true);
    assert_eq!(api_call(&d, "POST", &format!("/api/link/changes/{}/revert", last["id"]), json!({})).await.0, StatusCode::OK);
    assert_eq!(d.segments.get(&id).unwrap()["name"], "Worship (director)");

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
