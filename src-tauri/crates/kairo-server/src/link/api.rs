//! What Kairo's own pages call (Settings → Linked PCs). These routes sit on the normal server, behind
//! its token, on this computer only. They are the only place a person makes a PC the director, joins
//! one, flips a switch or undoes a change.

use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde_json::{json, Map, Value};

use super::areas::{Area, AREAS};
use super::store::{Peer, Role, MAX_PEERS};
use super::{discovery, net, pairing, sync};
use crate::util::{bad_request, epoch_ms, error, lock, not_found};
use crate::Shared;

pub(crate) fn router() -> Router<Shared> {
    Router::new()
        .route("/api/link/status", get(status))
        .route("/api/link/name", put(set_name))
        .route("/api/link/pause", post(pause))
        .route("/api/link/director", post(make_director))
        .route("/api/link/director/stop", post(step_down))
        .route("/api/link/code", post(show_code).delete(cancel_code))
        .route("/api/link/scan", post(scan))
        .route("/api/link/join", post(join))
        .route("/api/link/peers/{id}", put(set_switch).delete(unlink))
        .route("/api/link/push", post(push))
        .route("/api/link/changes/{id}/revert", post(revert))
        .route("/api/link/staged/{id}", get(compare_staged).post(decide_staged))
        .route("/api/link/ready", post(clear_ready))
        .route("/api/link/conflicts", post(resolve))
}

fn ok() -> Response {
    Json(json!({ "ok": true })).into_response()
}

/// Everything the pane draws, in one answer.
async fn status(State(app): State<Shared>) -> Json<Value> {
    let l = &app.link;
    let (me, role, paused, peers) = {
        let s = lock(&l.inner.store);
        (s.id.clone(), s.role, s.paused, s.peers.clone())
    };
    let areas: Vec<Value> = AREAS.iter().map(|a| json!({ "id": a.id(), "label": a.label(), "wired": a.wired() })).collect();
    let peers_json: Vec<Value> = peers
        .iter()
        .map(|p| {
            let switches: Map<String, Value> = AREAS.iter().map(|a| (a.id().to_string(), json!(p.areas.get(a.id()).copied().unwrap_or(false)))).collect();
            let shares: Map<String, Value> = AREAS.iter().map(|a| (a.id().to_string(), json!(p.share.get(a.id()).copied().unwrap_or(false)))).collect();
            json!({ "id": p.id, "name": p.name, "role": p.role.word(), "connected": l.connected(&p.id), "areas": switches, "share": shares, "status": p.status, "addr": p.addr })
        })
        .collect();
    let differs = if role == Role::Worker { sync::differs(&app).await } else { Vec::new() };
    let (changes, staged, ready, waiting, conflicts) = {
        let d = lock(&l.inner.data);
        let changes: Vec<Value> = d
            .history
            .iter()
            .rev()
            .take(40)
            .map(|c| {
                let latest = d.history.iter().rev().find(|x| x.area == c.area && x.item == c.item && x.state == "applied").map(|x| x.id);
                json!({ "id": c.id, "area": c.area, "areaLabel": Area::from_id(&c.area).map_or("", |a| a.label()), "item": c.item, "name": c.name, "by": c.by, "at": c.at, "version": c.version, "state": c.state, "note": c.note,
                    "revertable": c.state == "applied" && latest == Some(c.id) && (c.created || c.before.is_some()) })
            })
            .collect();
        let label = |a: &str| Area::from_id(a).map_or("", |x| x.label());
        let staged: Vec<Value> = d.staged.iter().map(|h| json!({ "id": h.id, "area": h.area, "areaLabel": label(&h.area), "item": h.item, "name": h.name, "from": h.from_name, "at": h.at, "why": h.why })).collect();
        let ready: Vec<Value> = d
            .versions
            .iter()
            .filter(|(_, v)| v.ready)
            .filter_map(|(k, v)| {
                let (area, item) = k.split_once('/')?;
                Some(json!({ "area": area, "areaLabel": label(area), "item": item, "name": v.name, "by": v.by, "at": v.at }))
            })
            .collect();
        let waiting: Vec<Value> = d
            .known
            .iter()
            .filter(|(_, v)| v.pending)
            .filter_map(|(k, v)| {
                let (area, item) = k.split_once('/')?;
                Some(json!({ "area": area, "areaLabel": label(area), "item": item, "name": v.name }))
            })
            .collect();
        let conflicts: Vec<Value> = d
            .known
            .iter()
            .filter_map(|(k, v)| {
                let (area, item) = k.split_once('/')?;
                v.conflict.map(|cur| json!({ "area": area, "areaLabel": Area::from_id(area).map_or("", |a| a.label()), "item": item, "name": v.name, "current": cur }))
            })
            .collect();
        (changes, staged, ready, waiting, conflicts)
    };
    let log: Vec<Value> = lock(&l.inner.log).iter().rev().take(30).map(|e| json!({ "at": e.at, "kind": e.kind, "text": e.text })).collect();
    let code = lock(&l.inner.pairing).showing(std::time::Instant::now()).map(|(c, s)| json!({ "code": c, "expiresIn": s }));
    let found: Vec<Value> = if role == Role::Standalone { discovery::found(l).iter().map(|f| json!({ "id": f.id, "name": f.name, "addr": f.addr })).collect() } else { Vec::new() };
    Json(json!({
        "self": { "id": me, "name": l.name(), "role": role.word() },
        "paused": paused,
        "listening": net::listening_port(&app),
        "code": code,
        "areas": areas,
        "peers": peers_json,
        "found": found,
        "policy": lock(&l.inner.policy).clone(),
        "live": lock(&l.inner.live).clone(),
        "changes": changes,
        "staged": staged,
        "ready": ready,
        "waiting": waiting,
        "differs": differs,
        "conflicts": conflicts,
        "log": log,
    }))
}

async fn set_name(State(app): State<Shared>, Json(b): Json<Value>) -> Response {
    match app.link.set_name(b["name"].as_str().unwrap_or("")) {
        Ok(n) => Json(json!({ "ok": true, "name": n })).into_response(),
        Err(e) => bad_request(e),
    }
}

async fn pause(State(app): State<Shared>, Json(b): Json<Value>) -> Response {
    app.link.set_paused(b["paused"].as_bool().unwrap_or(true));
    ok()
}

/// "Make this PC the director". The page asks first; `confirm` says it did.
async fn make_director(State(app): State<Shared>, Json(b): Json<Value>) -> Response {
    if b["confirm"] != true {
        return bad_request("Confirm that this PC is the director.");
    }
    if let Err(e) = app.link.make_director() {
        return error(axum::http::StatusCode::CONFLICT, "is_worker", e);
    }
    match net::ensure_listener(&app).await {
        Ok(port) => Json(json!({ "ok": true, "port": port })).into_response(),
        Err(e) => error(axum::http::StatusCode::INTERNAL_SERVER_ERROR, "no_listener", e),
    }
}

async fn step_down(State(app): State<Shared>, Json(b): Json<Value>) -> Response {
    if b["confirm"] != true {
        return bad_request("Confirm that this PC stops being the director.");
    }
    app.link.step_down();
    ok()
}

async fn show_code(State(app): State<Shared>) -> Response {
    if app.link.role() != Role::Director {
        return error(axum::http::StatusCode::CONFLICT, "not_director", "Make this PC the director first.");
    }
    if lock(&app.link.inner.store).peers.len() >= MAX_PEERS {
        return error(axum::http::StatusCode::CONFLICT, "full", "This director has all the workers it takes.");
    }
    let port = match net::ensure_listener(&app).await {
        Ok(p) => p,
        Err(e) => return error(axum::http::StatusCode::INTERNAL_SERVER_ERROR, "no_listener", e),
    };
    let code = lock(&app.link.inner.pairing).show(std::time::Instant::now());
    Json(json!({ "ok": true, "code": code, "expiresIn": pairing::CODE_TTL.as_secs(), "port": port })).into_response()
}

async fn cancel_code(State(app): State<Shared>) -> Response {
    lock(&app.link.inner.pairing).cancel();
    ok()
}

/// A PC that isn't linked starts looking for directors on the network.
async fn scan(State(app): State<Shared>) -> Response {
    if app.link.role() == Role::Standalone {
        discovery::browse(&app);
    }
    ok()
}

/// A worker joins a director: its address (from the list or typed) and the code on the director's screen.
async fn join(State(app): State<Shared>, Json(b): Json<Value>) -> Response {
    let l = &app.link;
    if b["confirm"] != true {
        return bad_request("Confirm that this PC joins as a worker.");
    }
    if l.role() != Role::Standalone {
        return error(axum::http::StatusCode::CONFLICT, "already_linked", "This PC is already linked. Unlink it first.");
    }
    let addr = match pairing::parse_addr(b["addr"].as_str().unwrap_or("")) {
        Ok(a) => a,
        Err(e) => return bad_request(e),
    };
    let code = b["code"].as_str().unwrap_or("").trim().to_string();
    if code.len() != 6 || !code.bytes().all(|c| c.is_ascii_digit()) {
        return bad_request("The code is six digits.");
    }
    let joined = match pairing::join(addr, &code, &l.self_id(), &l.name()).await {
        Ok(j) => j,
        Err(e) => return error(axum::http::StatusCode::BAD_GATEWAY, "join_failed", e),
    };
    {
        let mut s = lock(&l.inner.store);
        // Checked again here: nothing may have linked this PC while it waited.
        if s.role != Role::Standalone {
            return error(axum::http::StatusCode::CONFLICT, "already_linked", "This PC is already linked. Unlink it first.");
        }
        s.role = Role::Worker;
        s.peers = vec![Peer { id: joined.director_id, name: joined.director_name.clone(), secret: super::proto::hex(&joined.secret), addr: Some(addr.to_string()), role: Role::Director, areas: Default::default(), status: false, share: Default::default(), paired_at: epoch_ms() }];
        s.save(&l.inner.dir);
    }
    l.log("info", format!("Joined {} as a worker. Nothing is sent until you switch an area on.", joined.director_name));
    Json(json!({ "ok": true, "director": joined.director_name })).into_response()
}

/// An area's switch (`{area, on}`) or, on a director, the live-status switch (`{status}`).
async fn set_switch(State(app): State<Shared>, Path(id): Path<String>, Json(b): Json<Value>) -> Response {
    let r = match (b["area"].as_str(), b["status"].as_bool()) {
        (Some(area), _) if b["share"] == true && app.link.role() == Role::Director => app.link.set_share(&id, area, b["on"].as_bool().unwrap_or(false)),
        (Some(area), _) => app.link.set_area(&id, area, b["on"].as_bool().unwrap_or(false)),
        (None, Some(on)) if app.link.role() == Role::Director => app.link.set_status_switch(&id, on),
        _ => Err("Say which switch."),
    };
    match r {
        Ok(()) => ok(),
        Err(e) => bad_request(e),
    }
}

async fn unlink(State(app): State<Shared>, Path(id): Path<String>) -> Response {
    // The other PC is told, so its side goes too; if it is offline it can no longer connect and can be unlinked there.
    app.link.send(&id, "unlink", Value::Null);
    match app.link.forget_peer(&id) {
        Some(_) => ok(),
        None => not_found("No such PC."),
    }
}

async fn push(State(app): State<Shared>, Json(b): Json<Value>) -> Response {
    match sync::push_all(&app, b["area"].as_str().unwrap_or("")).await {
        Ok(n) => Json(json!({ "ok": true, "items": n })).into_response(),
        Err(e) => bad_request(e),
    }
}

async fn revert(State(app): State<Shared>, Path(id): Path<u64>) -> Response {
    if app.link.role() != Role::Director {
        return bad_request("Only the director can undo changes.");
    }
    match sync::revert(&app, id).await {
        Ok(name) => Json(json!({ "ok": true, "name": name })).into_response(),
        Err(e) => error(axum::http::StatusCode::CONFLICT, "cannot_undo", e),
    }
}

async fn decide_staged(State(app): State<Shared>, Path(id): Path<u64>, Json(b): Json<Value>) -> Response {
    if app.link.role() != Role::Director {
        return bad_request("Only the director picks.");
    }
    match sync::decide_staged(&app, id, b["choice"].as_str().unwrap_or("")).await {
        Ok(()) => ok(),
        Err(e) => error(axum::http::StatusCode::CONFLICT, "cannot_pick", &e),
    }
}

/// The director's copy and the newer one, side by side.
async fn compare_staged(State(app): State<Shared>, Path(id): Path<u64>) -> Response {
    match sync::compare(&app, id).await {
        Some(v) => Json(v).into_response(),
        None => not_found("That version isn't waiting any more."),
    }
}

async fn clear_ready(State(app): State<Shared>, Json(b): Json<Value>) -> Response {
    sync::clear_ready(&app.link, b["area"].as_str().unwrap_or(""), b["item"].as_str().unwrap_or(""));
    ok()
}

async fn resolve(State(app): State<Shared>, Json(b): Json<Value>) -> Response {
    match sync::resolve_conflict(&app, b["area"].as_str().unwrap_or(""), b["item"].as_str().unwrap_or(""), b["choice"].as_str().unwrap_or("")).await {
        Ok(()) => ok(),
        Err(e) => bad_request(e),
    }
}
