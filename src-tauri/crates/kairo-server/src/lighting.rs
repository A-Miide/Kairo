//! Lighting: the one place that holds the lights' state and sends it.
//!
//! The patch, scenes and fades live in `kairo-lighting`; this is its sockets and clock. While
//! lighting is on, the current levels go out as Art-Net or sACN 30 times a second during a fade
//! and once a second otherwise (nodes drop a universe they stop hearing). A scene's cue for a
//! lighting program goes out once, as an OSC message, when the scene is called.
//!
//! Everything arrives through the routes below: the Settings page, a slide or item going live, a
//! macro, or `/kairo/light-1` over OSC (the page turns those into the same calls). Off until the
//! operator turns it on in Settings → Lighting; the setup is validated (`Config::validate`)
//! before it is kept.

use std::collections::BTreeMap;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use kairo_lighting::{artnet, osc, sacn, Config, Engine, Protocol};
use serde_json::{json, Map, Value};
use tokio::net::UdpSocket;

use crate::util::{bad_request, internal, not_found};
use crate::Shared;

const SETTING: &str = "lighting";
const FADE_STEP: Duration = Duration::from_millis(33);
const KEEP_ALIVE: Duration = Duration::from_secs(1);
const SOURCE_NAME: &str = "Kairo";

static ENGINE: Mutex<Option<Engine>> = Mutex::new(None);
static STATUS: Mutex<Status> = Mutex::new(Status { sent: 0, error: None, cue_error: None, dirty: true });

#[derive(Clone, Debug)]
struct Status {
    sent: u64,
    error: Option<String>,
    cue_error: Option<String>,
    /// Set when something changed, so the next step sends at once.
    dirty: bool,
}

fn with_engine<T>(f: impl FnOnce(&mut Engine) -> T) -> T {
    let mut g = ENGINE.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    f(g.get_or_insert_with(Engine::default))
}

fn with_status<T>(f: impl FnOnce(&mut Status) -> T) -> T {
    f(&mut STATUS.lock().unwrap_or_else(std::sync::PoisonError::into_inner))
}

fn mark_dirty() {
    with_status(|s| s.dirty = true);
}

/// What the page shows: the setup and what is happening now.
fn snapshot() -> Value {
    let s = with_status(|s| s.clone());
    with_engine(|e| {
        json!({
            "config": e.config(),
            "status": {
                "on": e.config().enabled,
                "scene": e.live_scene(),
                "fading": e.fading(),
                "blackout": e.blackout(),
                "master": (e.master() * 100.0).round(),
                "sent": s.sent,
                "error": s.error,
                "cueError": s.cue_error,
            }
        })
    })
}

fn announce(app: &Shared) {
    app.hub.broadcast(json!({ "type": "lighting", "status": snapshot()["status"] }));
}

/// Reads the saved setup at launch. A saved setup that no longer validates is left out, not used.
pub async fn load(app: &Shared) {
    let Some(v) = app.settings.get(SETTING).await else { return };
    match serde_json::from_value::<Config>(v).map_err(|e| e.to_string()).and_then(|c| c.validate().map(|()| c)) {
        Ok(c) => with_engine(|e| e.set_config(c)),
        Err(e) => eprintln!("[Lighting] The saved setup was not used: {e}"),
    }
}

// ── Sending ──────────────────────────────────────────────────────────────

/// The sockets, the sender's id and the packet counters of each universe.
struct Sender {
    socket: UdpSocket,
    cid: [u8; 16],
    seq: BTreeMap<u16, u8>,
    artnet_port: u16,
    sacn_port: u16,
}

impl Sender {
    async fn new(artnet_port: u16, sacn_port: u16) -> std::io::Result<Sender> {
        let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await?;
        socket.set_broadcast(true)?;
        // sACN multicast stays on the local network.
        let _ = socket.set_multicast_ttl_v4(4);
        let mut cid = [0u8; 16];
        getrandom::fill(&mut cid).map_err(|e| std::io::Error::other(e.to_string()))?;
        Ok(Sender { socket, cid, seq: BTreeMap::new(), artnet_port, sacn_port })
    }

    /// The packet for one universe and where it goes. `universe` counts from 1.
    fn packet(&mut self, cfg: &Config, universe: u16, data: &[u8]) -> (SocketAddr, Vec<u8>) {
        let seq = self.seq.entry(universe).or_insert(0);
        *seq = match cfg.protocol {
            Protocol::Artnet => artnet::next_sequence(*seq),
            Protocol::Sacn => seq.wrapping_add(1),
        };
        match cfg.protocol {
            Protocol::Artnet => {
                let to = cfg.destination().unwrap_or(Ipv4Addr::BROADCAST);
                (SocketAddr::from((to, self.artnet_port)), artnet::dmx_packet(*seq, universe - 1, data))
            }
            Protocol::Sacn => {
                let to = cfg.destination().unwrap_or_else(|| Ipv4Addr::from(sacn::multicast_group(universe)));
                (SocketAddr::from((to, self.sacn_port)), sacn::data_packet(&self.cid, SOURCE_NAME, sacn::DEFAULT_PRIORITY, *seq, universe, data))
            }
        }
    }

    async fn send(&mut self, cfg: &Config, frames: &[(u16, Vec<u8>)]) -> std::io::Result<usize> {
        let mut n = 0;
        for (universe, data) in frames {
            let (to, bytes) = self.packet(cfg, *universe, data);
            self.socket.send_to(&bytes, to).await?;
            n += 1;
        }
        Ok(n)
    }

    /// A scene's cue for the lighting program: one OSC message.
    async fn cue(&self, cfg: &Config, page: &str, name: &str) -> Result<(), String> {
        let address = osc::lightkey_address(page, name).ok_or("The cue's page and name can't be empty or contain a /.")?;
        let host: Ipv4Addr = cfg.cue_host.trim().parse().map_err(|_| "The lighting program's address isn't an IP address.".to_string())?;
        self.socket.send_to(&osc::message(&address), SocketAddr::from((host, cfg.cue_port))).await.map(|_| ()).map_err(|e| e.to_string())
    }
}

/// Runs for the life of the server: steps the fades and sends.
pub async fn run(app: Shared) {
    let mut sender: Option<Sender> = None;
    let mut last_send = Instant::now() - KEEP_ALIVE;
    let mut last_step = Instant::now();
    loop {
        tokio::time::sleep(FADE_STEP).await;
        let dt = last_step.elapsed().as_secs_f32();
        last_step = Instant::now();
        let bpm = crate::midi::bpm().map(|b| b as f32);
        let (cfg, frames, moved, was_fading) = with_engine(|e| {
            e.set_bpm(bpm);
            let was = e.fading();
            let moved = e.tick(dt);
            (e.config().clone(), e.frames(), moved, was)
        });
        if !cfg.enabled || cfg.fixtures.is_empty() {
            continue;
        }
        let due = with_status(|s| std::mem::replace(&mut s.dirty, false)) || moved || last_send.elapsed() >= KEEP_ALIVE;
        if !due {
            continue;
        }
        if sender.is_none() {
            match Sender::new(artnet::PORT, sacn::PORT).await {
                Ok(s) => sender = Some(s),
                Err(e) => {
                    with_status(|s| s.error = Some(format!("Couldn't open the network for lighting: {e}")));
                    tokio::time::sleep(KEEP_ALIVE).await;
                    continue;
                }
            }
        }
        last_send = Instant::now();
        match sender.as_mut().unwrap().send(&cfg, &frames).await {
            Ok(n) => with_status(|s| {
                s.sent += n as u64;
                s.error = None;
            }),
            Err(e) => with_status(|s| s.error = Some(format!("Lights didn't get the levels: {e}"))),
        }
        if was_fading && !with_engine(|e| e.fading()) {
            announce(&app);
        }
    }
}

// ── Routes ───────────────────────────────────────────────────────────────

pub fn router() -> Router<Shared> {
    Router::new()
        .route("/api/lighting", get(|| async { Json(snapshot()) }))
        .route("/api/lighting/config", post(set_config))
        .route("/api/lighting/go", post(go))
        .route("/api/lighting/blackout", post(blackout))
        .route("/api/lighting/master", post(master))
        .route("/api/lighting/aim-test", post(aim_test))
}

async fn set_config(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    use axum::response::IntoResponse;
    let cfg: Config = match serde_json::from_value(body) {
        Ok(c) => c,
        Err(_) => return bad_request("That lighting setup isn't in a form Kairo understands."),
    };
    if let Err(e) = cfg.validate() {
        return bad_request(e);
    }
    let value = serde_json::to_value(&cfg).unwrap_or(Value::Null);
    let (_, saved) = app.settings.merge(Map::from_iter([(SETTING.to_string(), value)])).await;
    if let Some(e) = saved {
        return internal(format!("The lighting setup couldn't be saved: {e}"));
    }
    with_engine(|e| e.set_config(cfg));
    mark_dirty();
    announce(&app);
    Json(snapshot()).into_response()
}

async fn go(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    use axum::response::IntoResponse;
    let Some(id) = body.get("scene").and_then(Value::as_str) else { return bad_request("Say which scene.") };
    let fade = body.get("fade").and_then(Value::as_f64).map(|f| f as f32);
    match call(&app, id, fade).await {
        Ok(()) => Json(snapshot()).into_response(),
        Err(e) => not_found(e),
    }
}

/// Calls a look and sends its cue to the lighting program: from the page, or from an order-of-service
/// segment starting. The error is a look that isn't there.
pub async fn call(app: &Shared, id: &str, fade: Option<f32>) -> Result<(), String> {
    let (cue, cfg) = with_engine(|e| e.go(id, fade).map(|c| (c, e.config().clone())))?;
    mark_dirty();
    with_status(|s| s.cue_error = None);
    if let (true, Some(c)) = (cfg.enabled, cue) {
        match Sender::new(artnet::PORT, sacn::PORT).await {
            Ok(s) => {
                if let Err(e) = s.cue(&cfg, &c.page, &c.name).await {
                    with_status(|st| st.cue_error = Some(format!("The cue didn't reach the lighting program: {e}")));
                }
            }
            Err(e) => with_status(|st| st.cue_error = Some(format!("The cue didn't reach the lighting program: {e}"))),
        }
    }
    announce(app);
    Ok(())
}

/// The looks, for a linked PC's preparation (link/areas.rs).
pub(crate) fn scenes() -> Vec<Value> {
    with_engine(|e| e.config().scenes.iter().filter_map(|s| serde_json::to_value(s).ok()).collect())
}

/// The look up now, if one is.
pub(crate) fn live_scene_id() -> Option<String> {
    with_engine(|e| e.live_scene().map(str::to_string))
}

/// The name of the look up now.
pub(crate) fn live_scene_name() -> Option<String> {
    with_engine(|e| e.live_scene().and_then(|id| e.config().scenes.iter().find(|s| s.id == id).map(|s| s.name.clone())))
}

/// Adds a look or replaces the one with the same id, keeping the rest of the setup. Nothing is called.
pub(crate) async fn put_scene(app: &Shared, scene: Value) -> Result<(), String> {
    let scene: kairo_lighting::Scene = serde_json::from_value(scene).map_err(|_| "That look isn't in a form Kairo understands.".to_string())?;
    let mut cfg = with_engine(|e| e.config().clone());
    match cfg.scenes.iter_mut().find(|s| s.id == scene.id) {
        Some(s) => *s = scene,
        None => cfg.scenes.push(scene),
    }
    cfg.validate()?;
    save_config(app, cfg).await
}

pub(crate) async fn remove_scene(app: &Shared, id: &str) -> Result<(), String> {
    let mut cfg = with_engine(|e| e.config().clone());
    cfg.scenes.retain(|s| s.id != id);
    save_config(app, cfg).await
}

async fn save_config(app: &Shared, cfg: Config) -> Result<(), String> {
    let value = serde_json::to_value(&cfg).map_err(|e| e.to_string())?;
    let (_, saved) = app.settings.merge(Map::from_iter([(SETTING.to_string(), value)])).await;
    if let Some(e) = saved {
        return Err(format!("The lighting setup couldn't be saved: {e}"));
    }
    with_engine(|e| e.set_config(cfg));
    mark_dirty();
    announce(app);
    Ok(())
}

/// Setup: points one moving head by hand, lit white, to find where it aims. `{fixture, pan, tilt}` (0 to 1
/// of its travel), or `{off: true}` to hand it back to the look.
async fn aim_test(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    use axum::response::IntoResponse;
    let unit = |k: &str| body.get(k).and_then(Value::as_f64).map_or(0.5, |v| v as f32);
    let test = match (body.get("off").and_then(Value::as_bool), body.get("fixture").and_then(Value::as_str)) {
        (Some(true), _) => None,
        (_, Some(id)) => Some((id, unit("pan"), unit("tilt"))),
        _ => return bad_request("Say which light."),
    };
    if let Err(e) = with_engine(|e| e.set_aim_test(test)) {
        return bad_request(e);
    }
    mark_dirty();
    announce(&app);
    Json(snapshot()).into_response()
}

async fn blackout(State(app): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    let on = body.get("on").and_then(Value::as_bool).unwrap_or(true);
    with_engine(|e| e.set_blackout(on));
    mark_dirty();
    announce(&app);
    Json(snapshot())
}

async fn master(State(app): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    let level = body.get("level").and_then(Value::as_f64).unwrap_or(100.0) as f32 / 100.0;
    with_engine(|e| e.set_master(level));
    mark_dirty();
    announce(&app);
    Json(snapshot())
}

#[cfg(test)]
mod tests {
    use super::*;
    use kairo_lighting::{Effect, Fixture, FixtureKind, Scene, SceneLevel};

    fn cfg(protocol: Protocol, address: &str) -> Config {
        Config {
            enabled: true,
            protocol,
            address: address.into(),
            cue_port: 21600,
            fixtures: vec![Fixture { id: "wash".into(), name: "Wash".into(), kind: FixtureKind::Rgb, universe: 3, address: 1, group: String::new(), x: 0.5, y: 0.5, profile: None }],
            scenes: vec![Scene { id: "a".into(), name: "A".into(), fade: 0.0, levels: vec![SceneLevel { fixture: "wash".into(), level: 100, color: "#0080ff".into(), color2: None, aim: None }], cue: None, effect: Effect::default() }],
            ..Config::default()
        }
    }

    async fn listener() -> (UdpSocket, u16) {
        let l = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let p = l.local_addr().unwrap().port();
        (l, p)
    }

    async fn recv(l: &UdpSocket) -> Vec<u8> {
        let mut buf = vec![0u8; 1024];
        let n = tokio::time::timeout(Duration::from_secs(2), l.recv(&mut buf)).await.expect("a packet within 2 s").unwrap();
        buf.truncate(n);
        buf
    }

    #[tokio::test]
    async fn art_net_levels_arrive_as_an_artdmx_packet() {
        let (l, port) = listener().await;
        let c = cfg(Protocol::Artnet, "127.0.0.1");
        let mut e = Engine::default();
        e.set_config(c.clone());
        e.go("a", None).unwrap();
        let mut s = Sender::new(port, 0).await.unwrap();
        assert_eq!(s.send(&c, &e.frames()).await.unwrap(), 1);
        let p = recv(&l).await;
        assert_eq!(&p[..8], b"Art-Net\0");
        assert_eq!(&p[14..16], &[2, 0], "universe 3 goes out as Art-Net universe 2");
        assert_eq!(&p[16..18], &[0, 4], "three channels, padded to four");
        assert_eq!(&p[18..22], &[0, 128, 255, 0]);
        assert_eq!(p[12], 1, "first sequence number");
        s.send(&c, &e.frames()).await.unwrap();
        assert_eq!(recv(&l).await[12], 2);
    }

    #[tokio::test]
    async fn sacn_levels_arrive_as_an_e131_packet() {
        let (l, port) = listener().await;
        let c = cfg(Protocol::Sacn, "127.0.0.1");
        let mut e = Engine::default();
        e.set_config(c.clone());
        e.go("a", None).unwrap();
        let mut s = Sender::new(0, port).await.unwrap();
        s.send(&c, &e.frames()).await.unwrap();
        let p = recv(&l).await;
        assert_eq!(&p[4..16], b"ASC-E1.17\0\0\0");
        assert_eq!(&p[113..115], &[0, 3], "sACN counts universes from 1");
        assert_eq!(&p[125..129], &[0, 0, 128, 255], "start code, then red, green, blue");
    }

    #[tokio::test]
    async fn a_cue_arrives_as_one_osc_message() {
        let (l, port) = listener().await;
        let mut c = cfg(Protocol::Artnet, "127.0.0.1");
        c.cue_host = "127.0.0.1".into();
        c.cue_port = port;
        let s = Sender::new(0, 0).await.unwrap();
        s.cue(&c, "Sunday", "Worship").await.unwrap();
        let p = recv(&l).await;
        assert!(p.starts_with(b"/live/Sunday/cue/Worship/activate\0"));
        assert_eq!(p.len() % 4, 0);
        assert!(s.cue(&c, "A/B", "x").await.is_err(), "a name that would change the address isn't sent");
    }

    #[tokio::test]
    async fn sacn_without_an_address_goes_to_the_universes_multicast_group() {
        let c = cfg(Protocol::Sacn, "multicast");
        let mut s = Sender::new(0, sacn::PORT).await.unwrap();
        let (to, _) = s.packet(&c, 258, &[0, 0]);
        assert_eq!(to, SocketAddr::from(([239, 255, 1, 2], sacn::PORT)));
    }
}
