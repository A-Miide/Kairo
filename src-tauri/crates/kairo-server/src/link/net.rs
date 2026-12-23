//! The connection between two PCs. A director listens (on its own port, apart from Kairo's own pages,
//! and only for paired workers and the pairing steps). A worker connects to its director over a
//! WebSocket, signed, and keeps trying quietly with a growing wait when it is down. A dropped link
//! never stops anything: each PC carries on alone and the worker sends again when it is back.

use std::net::SocketAddr;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Extension, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{middleware, Json, Router};
use futures_util::{SinkExt, StreamExt};
use ring::hmac;
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message as WsMessage;

use super::guard::{self, Admit, Authed};
use super::pairing::{self, PairError};
use super::proto::{hex, session_key, End, Opener, Sealer, MAX_FRAME};
use super::store::{clean_name, Peer, Role, MAX_PEERS};
use super::{Conn, Listen};
use crate::util::{epoch_ms, lock};
use crate::Shared;

/// Each PC says it is there this often, and one not heard from for `LOST` is gone.
const PING_EVERY: Duration = Duration::from_secs(1);
pub(crate) const LOST: Duration = Duration::from_secs(3);
/// The same for a Kairo from before that (4.9.1 and older), which speaks every 15 seconds.
const LOST_OLD: Duration = Duration::from_secs(50);
/// How long one address is given to answer: on a local network it does at once or not at all.
const DIAL_WAIT: Duration = Duration::from_secs(3);
/// How long a new connection may take to say hello.
const HELLO_WAIT: Duration = Duration::from_secs(10);
/// The longest wait between tries to reach the director: a service can't wait half a minute for its lights PC.
const RETRY_MAX: u64 = 5;

pub(crate) fn peer_router(app: Shared) -> Router {
    Router::new()
        .route("/link/ws", get(ws_upgrade))
        .route("/link/pair/start", post(pair_start))
        .route("/link/pair/finish", post(pair_finish))
        // The one guard, over every route above.
        .layer(middleware::from_fn_with_state(app.clone(), guard::guard))
        .with_state(app)
}

/// Opens the director's door (once). Returns the port.
pub(crate) async fn ensure_listener(app: &Shared) -> Result<u16, String> {
    if app.link.role() != Role::Director {
        return Err("Only the director listens.".into());
    }
    if let Some(l) = lock(&app.link.inner.listen).as_ref() {
        if !l.task.is_finished() {
            return Ok(l.port);
        }
    }
    let pref = app.link.inner.port_pref;
    let candidates: Vec<u16> = if pref == 0 { vec![0] } else { (pref..pref.saturating_add(10)).collect() };
    let mut bound = None;
    for p in candidates {
        if let Ok(l) = tokio::net::TcpListener::bind(("0.0.0.0", p)).await {
            bound = Some(l);
            break;
        }
    }
    let listener = bound.ok_or("No free port to listen on.")?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let router = peer_router(app.clone());
    let task = tokio::spawn(async move {
        // A cue is a few bytes: sent at once, not held back to fill a packet.
        let listener = axum::serve::ListenerExt::tap_io(listener, |s: &mut tokio::net::TcpStream| {
            let _ = s.set_nodelay(true);
        });
        let _ = axum::serve(listener, router.into_make_service_with_connect_info::<SocketAddr>()).await;
    });
    *lock(&app.link.inner.listen) = Some(Listen { port, task });
    super::discovery::advertise(app, port);
    Ok(port)
}

pub(crate) fn listening_port(app: &Shared) -> Option<u16> {
    lock(&app.link.inner.listen).as_ref().filter(|l| !l.task.is_finished()).map(|l| l.port)
}

// ── Pairing (the director's side) ──────────────────────────────────────────

fn pair_error(e: PairError) -> Response {
    crate::util::error(e.status(), "pairing", e.message())
}

async fn pair_start(State(app): State<Shared>, Json(b): Json<Value>) -> Response {
    let link = &app.link;
    // A PC that is already linked must unlink first: a PC is a worker of one director, or the director.
    if b["role"].as_str() != Some("standalone") {
        return crate::util::error(StatusCode::CONFLICT, "already_linked", "That PC is already linked. Unlink it first.");
    }
    let id = b["id"].as_str().unwrap_or("").to_string();
    {
        let s = lock(&link.inner.store);
        if s.peers.len() >= MAX_PEERS && s.peer(&id).is_none() {
            return crate::util::error(StatusCode::CONFLICT, "full", "This director has all the workers it takes.");
        }
    }
    let msg = b["msg"].as_str().and_then(super::proto::unhex).unwrap_or_default();
    let name = clean_name(b["name"].as_str().unwrap_or("Worker"));
    let me = link.self_id();
    let r = lock(&link.inner.pairing).start(std::time::Instant::now(), &me, &id, &name, &msg);
    match r {
        Ok(s) => Json(json!({ "attempt": s.attempt, "msg": hex(&s.msg), "id": me, "name": link.name(), "role": "director" })).into_response(),
        Err(e) => pair_error(e),
    }
}

async fn pair_finish(State(app): State<Shared>, Json(b): Json<Value>) -> Response {
    let link = &app.link;
    let proof = b["proof"].as_str().and_then(super::proto::unhex).unwrap_or_default();
    let r = lock(&link.inner.pairing).finish(std::time::Instant::now(), b["attempt"].as_str().unwrap_or(""), &proof);
    match r {
        Ok(f) => {
            {
                let mut s = lock(&link.inner.store);
                s.peers.retain(|p| p.id != f.worker_id);
                s.peers.push(Peer { id: f.worker_id.clone(), name: f.worker_name.clone(), secret: hex(&f.secret), addr: None, role: Role::Worker, areas: Default::default(), status: false, share: Default::default(), paired_at: epoch_ms() });
                s.save(&link.inner.dir);
            }
            link.log("info", format!("{} is now a worker of this PC. Everything is off until you switch it on.", f.worker_name));
            Json(json!({ "ok": true, "proof": hex(&f.proof) })).into_response()
        }
        Err(e) => pair_error(e),
    }
}

// ── The connection ─────────────────────────────────────────────────────────

/// The writer ends when the session lets go of its sender, closing the socket after what was queued. On a
/// network that is gone that would wait for ever, so it is given a second.
async fn finish(writer: tokio::task::JoinHandle<()>) {
    let stop = writer.abort_handle();
    if tokio::time::timeout(Duration::from_secs(1), writer).await.is_err() {
        stop.abort();
    }
}

async fn ws_upgrade(State(app): State<Shared>, Extension(auth): Extension<Authed>, ws: WebSocketUpgrade) -> Response {
    let Some(secret) = app.link.secret_of(&auth.peer_id) else { return StatusCode::UNAUTHORIZED.into_response() };
    let key = session_key(&secret, &auth.nonce);
    ws.max_message_size(MAX_FRAME).max_frame_size(MAX_FRAME).on_upgrade(move |socket| listener_session(app, auth.peer_id, key, socket))
}

async fn listener_session(app: Shared, peer: String, key: hmac::Key, socket: WebSocket) {
    let (mut sink, mut stream) = socket.split();
    let (in_tx, in_rx) = mpsc::channel::<String>(64);
    let (out_tx, mut out_rx) = mpsc::channel::<String>(64);
    let reader = tokio::spawn(async move {
        while let Some(Ok(m)) = stream.next().await {
            match m {
                Message::Text(t) => {
                    if in_tx.send(t.to_string()).await.is_err() {
                        break;
                    }
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
    });
    let writer = tokio::spawn(async move {
        while let Some(t) = out_rx.recv().await {
            if sink.send(Message::Text(t.into())).await.is_err() {
                break;
            }
        }
        let _ = sink.close().await;
    });
    session(app, peer, End::Listener, key, in_rx, out_tx).await;
    reader.abort();
    finish(writer).await;
}

/// Everything that happens on one open connection, from either end.
pub(crate) async fn session(app: Shared, peer: String, me: End, key: hmac::Key, mut rx: mpsc::Receiver<String>, tx: mpsc::Sender<String>) {
    let link = app.link.clone();
    let (ftx, mut frx) = mpsc::channel::<(String, Value)>(256);
    let gen = link.inner.gen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    lock(&link.inner.conns).insert(peer.clone(), Conn { tx: ftx, gen, old: false });
    lock(&link.inner.sent_live).remove(&peer);
    lock(&link.inner.sent_state).clear();
    *lock(&link.inner.clock) = Default::default();
    lock(&link.inner.clock_off).remove(&peer);
    let mut sealer = Sealer::new(key.clone(), me);
    let writer = tokio::spawn(async move {
        let mut tick = tokio::time::interval(PING_EVERY);
        loop {
            tokio::select! {
                f = frx.recv() => match f {
                    Some((t, d)) => if tx.send(sealer.seal(&t, d)).await.is_err() { break },
                    None => break,
                },
                _ = tick.tick() => if tx.send(sealer.seal("ping", json!({ "at": epoch_ms() }))).await.is_err() { break },
            }
        }
    });
    let peer_name = lock(&link.inner.store).peer(&peer).map_or("a PC".to_string(), |p| p.name.clone());
    link.send(&peer, "hello", json!({ "role": link.role().word(), "name": link.name(), "beat": true }));
    link.send_policy(&peer);
    link.log("info", format!("Connected to {peer_name}."));
    super::live::on_connect(&link, &peer);
    link.announce_live();
    let mut opener = Opener::new(key, me.other());
    let mut lost = HELLO_WAIT;
    loop {
        match tokio::time::timeout(lost, rx.recv()).await {
            Ok(Some(text)) => match opener.open(&text) {
                Ok(o) => {
                    if o.t == "hello" {
                        lost = if o.d["beat"] == true { LOST } else { LOST_OLD };
                    }
                    if !handle(&app, &peer, &o.t, &o.d).await {
                        break;
                    }
                }
                Err(e) => {
                    link.log("rejected", format!("rejected: a message from {peer_name} that wasn't signed right ({e:?}). Connection closed."));
                    break;
                }
            },
            _ => break,
        }
    }
    // A PC that came back on a new connection before this one was given up is not gone.
    let replaced = {
        let mut c = lock(&link.inner.conns);
        let newer = c.get(&peer).is_some_and(|x| x.gen != gen);
        if !newer {
            c.remove(&peer);
        }
        newer
    };
    writer.abort();
    if replaced {
        return;
    }
    lock(&link.inner.inflight).clear();
    link.log("info", format!("{peer_name} is not connected. This PC carries on alone."));
    super::live::on_drop(&link, &peer, &peer_name);
    link.announce_live();
}

/// One frame from the other PC. False ends the connection.
pub(crate) async fn handle(app: &Shared, peer: &str, t: &str, d: &Value) -> bool {
    let link = &app.link;
    let role = link.role();
    let peer_name = lock(&link.inner.store).peer(peer).map_or("a PC".to_string(), |p| p.name.clone());
    match guard::admit(role, t) {
        Admit::Ok => {}
        Admit::LiveFromWorker => {
            link.log("rejected", format!("rejected: a live action ({t}) from {peer_name}. Workers can't go live."));
            return true;
        }
        Admit::Unknown => {
            link.log("rejected", format!("rejected: an unexpected message ({t}) from {peer_name}."));
            return true;
        }
    }
    match t {
        "hello" => {
            let claimed = d["role"].as_str().unwrap_or("");
            let expected = if role == Role::Director { "worker" } else { "director" };
            if claimed != expected {
                // Two directors, or two workers, can't be linked: the connection ends.
                link.log("rejected", format!("rejected: {peer_name} says it is a {claimed}, which can't be linked to this PC."));
                link.drop_conn(peer);
                return false;
            }
            if d["beat"] != true {
                if let Some(c) = lock(&link.inner.conns).get_mut(peer) {
                    c.old = true;
                }
            }
            if let Some(n) = d["name"].as_str().map(clean_name).filter(|n| !n.is_empty()) {
                let mut s = lock(&link.inner.store);
                if let Some(p) = s.peer_mut(peer) {
                    if p.name != n {
                        p.name = n;
                        s.save(&link.inner.dir);
                    }
                }
            }
        }
        // What arrives now was sent long ago (this PC slept, or the network held it back): nothing else on this
        // connection can be trusted to be new either, so it is made again.
        "ping" if role == Role::Worker => {
            if let Some(at) = d["at"].as_u64() {
                if lock(&link.inner.clock).note(at, epoch_ms()) > LOST.as_millis() as u64 {
                    return false;
                }
            }
        }
        "unlink" => {
            super::live::before_unlink(app, peer).await;
            if role == Role::Worker {
                crate::lighting::stop_sending(app).await;
            }
            link.forget_peer(peer);
            return false;
        }
        "change" => {
            let (rt, rd) = super::sync::on_change(app, peer, d).await;
            link.send(peer, rt, rd);
        }
        "policy" => {
            super::live::on_start(app, &d["start"]).await;
            super::sync::on_policy(link, d);
        }
        "copy" => super::sync::on_copy(app, d).await,
        "ack" => super::sync::on_ack(link, d),
        "cue" => super::live::on_cue(app, d).await,
        "state" => super::live::on_state(link, peer, d),
        "done" => super::live::on_done(link, peer, d),
        "nack" => super::sync::on_nack(link, d),
        "status" => {
            if !link.paused() {
                let was = std::mem::replace(&mut *lock(&link.inner.live), d.clone());
                if was["plan"] != d["plan"] {
                    link.announce_lights();
                }
                if was != *d {
                    link.announce_live();
                }
                // The room's colour travels with the status: this PC's screens and lights follow it as they are set to.
                if !d["mood"].is_null() {
                    crate::mood::from_director(app, &d["mood"]).await;
                }
            }
        }
        _ => {}
    }
    true
}

// ── The worker's side ──────────────────────────────────────────────────────

/// Keeps a worker connected to its director.
pub(crate) async fn worker_loop(app: Shared) {
    let mut backoff = 1u64;
    loop {
        let Some(dir) = app.link.director_id() else {
            tokio::time::sleep(Duration::from_secs(2)).await;
            backoff = 1;
            continue;
        };
        if app.link.connected(&dir) {
            tokio::time::sleep(Duration::from_secs(2)).await;
            continue;
        }
        let started = std::time::Instant::now();
        if dial(&app, &dir).await.is_err() {
            // Not where it was: it may have another address now, so look for it on the network from here on.
            super::discovery::browse(&app);
        }
        if started.elapsed() > Duration::from_secs(10) {
            backoff = 1;
        }
        // A little spread, so PCs that lost the same director don't all knock at once.
        let jitter = epoch_ms() % 500;
        tokio::time::sleep(Duration::from_millis(backoff * 1000 + jitter)).await;
        backoff = (backoff * 2).min(RETRY_MAX);
    }
}

async fn dial(app: &Shared, dir: &str) -> Result<(), String> {
    let stored = lock(&app.link.inner.store).peer(dir).and_then(|p| p.addr.clone());
    let mut last = Err("no address".to_string());
    for addr in super::discovery::addresses(&app.link, dir, stored) {
        last = dial_at(app, dir, &addr).await;
        if last.is_ok() {
            break;
        }
    }
    last
}

async fn dial_at(app: &Shared, dir: &str, addr: &str) -> Result<(), String> {
    let link = &app.link;
    let (secret, stored) = {
        let s = lock(&link.inner.store);
        let p = s.peer(dir).ok_or("no director")?;
        (super::proto::unhex(&p.secret).ok_or("bad secret")?, p.addr.clone())
    };
    let addr = pairing::parse_addr(addr)?;
    let (ts, nonce) = (epoch_ms(), crate::util::random_hex(16));
    let sig = guard::request_signature(&secret, "GET", "/link/ws", ts, &nonce);
    let mut req = format!("ws://{addr}/link/ws").into_client_request().map_err(|e| e.to_string())?;
    for (k, v) in [(guard::H_PEER, link.self_id()), (guard::H_TS, ts.to_string()), (guard::H_NONCE, nonce.clone()), (guard::H_SIG, sig)] {
        req.headers_mut().insert(k, v.parse().map_err(|_| "bad header")?);
    }
    let cfg = WebSocketConfig::default().max_message_size(Some(MAX_FRAME)).max_frame_size(Some(MAX_FRAME));
    let (ws, _) = tokio::time::timeout(DIAL_WAIT, tokio_tungstenite::connect_async_with_config(req, Some(cfg), true)).await.map_err(|_| "timed out")?.map_err(|e| {
        if let tokio_tungstenite::tungstenite::Error::Http(r) = &e {
            if r.headers().get(guard::H_WHY).is_some_and(|w| w == guard::WHY_CLOCK) {
                link.clock_differs(dir);
            } else if lock(&link.inner.clock_off).remove(dir) {
                // Refused for something else now: the clocks have been put right.
                link.announce_live();
            }
        }
        e.to_string()
    })?;
    if stored.as_deref() != Some(&addr.to_string()) {
        let mut s = lock(&link.inner.store);
        if let Some(p) = s.peer_mut(dir) {
            p.addr = Some(addr.to_string());
            s.save(&link.inner.dir);
        }
    }
    let (mut sink, mut stream) = ws.split();
    let (in_tx, in_rx) = mpsc::channel::<String>(64);
    let (out_tx, mut out_rx) = mpsc::channel::<String>(64);
    let reader = tokio::spawn(async move {
        while let Some(Ok(m)) = stream.next().await {
            match m {
                WsMessage::Text(t) => {
                    if in_tx.send(t.to_string()).await.is_err() {
                        break;
                    }
                }
                WsMessage::Close(_) => break,
                _ => {}
            }
        }
    });
    let writer = tokio::spawn(async move {
        while let Some(t) = out_rx.recv().await {
            if sink.send(WsMessage::Text(t.into())).await.is_err() {
                break;
            }
        }
        let _ = sink.close().await;
    });
    session(app.clone(), dir.to_string(), End::Dialer, session_key(&secret, &nonce), in_rx, out_tx).await;
    reader.abort();
    finish(writer).await;
    Ok(())
}
