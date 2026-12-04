//! Lighting: the one place that holds the lights' state and sends it.
//!
//! The patch, scenes and fades live in `kairo-lighting`; this is its sockets and clock. While
//! lighting is on, the current levels go out as Art-Net or sACN 30 times a second during a fade
//! and once a second otherwise (nodes drop a universe they stop hearing). A scene's cue for a
//! lighting program goes out once, as an OSC message, when the scene is called.
//!
//! While Practice is on (the setup is not sending), looks are tracked and shown on the page but nothing
//! goes out; the only things that do are a scan for boxes and a blink, each started by pressing a button.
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
use kairo_lighting::rdm::Uid;
use kairo_lighting::chase::Player;
use kairo_lighting::{artnet, catalog, osc, sacn, setup, Config, Engine, Fader, FaderTarget, Protocol, RdmRef};
use serde_json::{json, Map, Value};
use tokio::net::UdpSocket;

use crate::lighting_discovery as discovery;
use crate::lighting_usb as usb;
use crate::util::{bad_request, internal, not_found};
use crate::Shared;

const SETTING: &str = "lighting";
const FADE_STEP: Duration = Duration::from_millis(33);
const KEEP_ALIVE: Duration = Duration::from_secs(1);
const SOURCE_NAME: &str = "Kairo";

static ENGINE: Mutex<Option<Engine>> = Mutex::new(None);
static STATUS: Mutex<Status> = Mutex::new(Status { sent: 0, error: None, cue_error: None, dirty: true, announce: false });
/// The control being waited for, and when it started waiting: set by `Learn`, cleared by the next fader move.
static LEARN: Mutex<Option<(FaderTarget, Instant)>> = Mutex::new(None);
/// The chase being run, if any.
static CHASE: Mutex<Option<(String, Player)>> = Mutex::new(None);
static HANDLE: std::sync::OnceLock<tokio::runtime::Handle> = std::sync::OnceLock::new();
/// How long a Learn waits for a fader to be moved.
const LEARN_FOR: Duration = Duration::from_secs(20);

#[derive(Clone, Debug)]
struct Status {
    sent: u64,
    error: Option<String>,
    cue_error: Option<String>,
    /// Set when something changed, so the next step sends at once.
    dirty: bool,
    /// Set when a fader moved: the page is told at the next step (so a fast fader doesn't flood it).
    announce: bool,
}

/// The loudest the input has been since the lighting last looked, in millionths (0 to 1_000_000).
static AUDIO_PEAK: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// The audio input's level for a frame (0.0 to 1.0), from either way audio arrives. Cheap: it only notes the peak.
pub fn note_level(peak: f32) {
    if peak.is_finite() {
        AUDIO_PEAK.fetch_max((peak.clamp(0.0, 1.0) * 1_000_000.0) as u32, std::sync::atomic::Ordering::Relaxed);
    }
}

/// A song slide is on the screen: for a pulse that is only for singing.
static SONG_SLIDE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// A song slide has gone up, or something else has (a verse, say).
pub fn song_up(up: bool) {
    SONG_SLIDE.store(up, std::sync::atomic::Ordering::Relaxed);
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
    let learning = learning();
    with_engine(|e| {
        let (lights, scenes) = e.gains();
        json!({
            "config": e.config(),
            "status": {
                "on": e.config().enabled,
                "scene": e.live_scene(),
                "fading": e.fading(),
                "blackout": e.blackout(),
                "blink": e.blinking(),
                "master": (e.master() * 100.0).round(),
                "sent": s.sent,
                "error": s.error,
                "cueError": s.cue_error,
                "faders": e.config().faders,
                "gains": { "lights": lights, "scenes": scenes },
                "learning": learning,
                "chase": chase_status(),
                "follow": e.follow_color(),
                "pulse": e.pulse_percent(),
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
            Protocol::Sacn | Protocol::Usb => seq.wrapping_add(1),
        };
        match cfg.protocol {
            Protocol::Artnet => {
                let to = cfg.destination().unwrap_or(Ipv4Addr::BROADCAST);
                (SocketAddr::from((to, self.artnet_port)), artnet::dmx_packet(*seq, universe - 1, data))
            }
            Protocol::Usb => (SocketAddr::from((Ipv4Addr::LOCALHOST, 0)), Vec::new()),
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
        let address = osc::program_cue_address(page, name).ok_or("The cue's page and name can't be empty or contain a /.")?;
        let host: Ipv4Addr = cfg.cue_host.trim().parse().map_err(|_| "The lighting program's address isn't an IP address.".to_string())?;
        self.socket.send_to(&osc::message(&address), SocketAddr::from((host, cfg.cue_port))).await.map(|_| ()).map_err(|e| e.to_string())
    }
}

/// Runs for the life of the server: steps the fades and sends.
pub async fn run(app: Shared) {
    let _ = HANDLE.set(tokio::runtime::Handle::current());
    let mut sender: Option<Sender> = None;
    let mut had_usb = false;
    let mut last_send = Instant::now() - KEEP_ALIVE;
    let mut last_step = Instant::now();
    let mut ticks = 0u32;
    let mut told = String::new();
    loop {
        tokio::time::sleep(FADE_STEP).await;
        let dt = last_step.elapsed().as_secs_f32();
        last_step = Instant::now();
        let bpm = crate::midi::bpm().map(|b| b as f32);
        if with_status(|s| std::mem::take(&mut s.announce)) {
            announce(&app);
        }
        step_chase(&app, dt).await;
        // The page's stage picture follows the screen's colour too, about five times a second while it moves.
        ticks = ticks.wrapping_add(1);
        if ticks % 6 == 0 {
            let live = live_state();
            if live.to_string() != told {
                told = live.to_string();
                app.hub.broadcast(live);
            }
        }
        let (cfg, frames, moved, was_fading) = with_engine(|e| {
            e.set_bpm(bpm);
            e.set_song_up(SONG_SLIDE.load(std::sync::atomic::Ordering::Relaxed) || crate::music::SINGING.load(std::sync::atomic::Ordering::Relaxed));
            e.set_pulse_level(AUDIO_PEAK.swap(0, std::sync::atomic::Ordering::Relaxed) as f32 / 1_000_000.0);
            let was = e.fading();
            let moved = e.tick(dt);
            (e.config().clone(), outgoing(e), moved, was)
        });
        if cfg.protocol != Protocol::Usb && std::mem::take(&mut had_usb) {
            usb::release();
        }
        if cfg.fixtures.is_empty() || frames.is_empty() {
            continue;
        }
        let keep = if cfg.protocol == Protocol::Usb { usb::refresh(cfg.usb.family) } else { KEEP_ALIVE };
        let due = with_status(|s| std::mem::replace(&mut s.dirty, false)) || moved || last_send.elapsed() >= keep;
        if !due {
            continue;
        }
        last_send = Instant::now();
        if cfg.protocol == Protocol::Usb {
            had_usb = true;
            let (port, family) = (cfg.usb.port.clone(), cfg.usb.family);
            let levels = frames.into_iter().find(|(u, _)| *u == cfg.usb.universe).map(|(_, d)| d);
            let Some(levels) = levels else { continue };
            let sent = crate::util::blocking(move || usb::with_output(&port, family, |o| o.send(&levels))).await.unwrap_or_else(Err);
            match sent {
                Ok(()) => with_status(|s| {
                    s.sent += 1;
                    s.error = None;
                }),
                Err(e) => {
                    with_status(|s| s.error = Some(e));
                    // An adapter that is not there is looked for again in a moment, not 30 times a second.
                    tokio::time::sleep(KEEP_ALIVE).await;
                }
            }
        } else {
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
            match sender.as_mut().unwrap().send(&cfg, &frames).await {
                Ok(n) => with_status(|s| {
                    s.sent += n as u64;
                    s.error = None;
                }),
                Err(e) => with_status(|s| s.error = Some(format!("Lights didn't get the levels: {e}"))),
            }
        }
        if was_fading && !with_engine(|e| e.fading()) {
            announce(&app);
        }
    }
}

/// What the page's stage picture needs between status messages: the colour the followed lights are at now.
fn live_state() -> Value {
    with_engine(|e| json!({ "type": "lighting-live", "follow": e.follow_color(), "pulse": e.pulse_percent() }))
}

/// A slide has gone up on the output with this look: the lights that follow the screen ease to its colour.
/// A look with no colour to read leaves them where they are.
pub fn screen_live(look: &Value) {
    if let Some(c) = kairo_lighting::live::screen_color(look) {
        with_engine(|e| e.set_follow_color(Some(c)));
    }
}

/// The lights that follow the screen ease to this colour (a mood another PC sent).
pub fn follow(color: [u8; 3]) {
    with_engine(|e| e.set_follow_color(Some(color)));
}

/// Where a slide's words go and what is sent, or nothing: not in Practice (sending off), not with the
/// option off, not for a slide with no words.
fn text_to_send(cfg: &Config, slide: &Value) -> Option<(std::net::SocketAddrV4, Vec<u8>)> {
    if !cfg.enabled || !cfg.slide_text.enabled {
        return None;
    }
    Some((cfg.slide_text.destination()?, kairo_lighting::live::slide_text(slide)?))
}

static TEXT_SOCKET: tokio::sync::OnceCell<Option<UdpSocket>> = tokio::sync::OnceCell::const_new();

/// A slide has gone up: its words go out as one UDP datagram when the setup says so.
pub async fn slide_text(slide: &Value) {
    let Some((to, bytes)) = with_engine(|e| text_to_send(e.config(), slide)) else { return };
    let socket = TEXT_SOCKET
        .get_or_init(|| async {
            let s = UdpSocket::bind("0.0.0.0:0").await.ok()?;
            let _ = s.set_broadcast(true);
            Some(s)
        })
        .await;
    match socket {
        Some(s) => {
            if let Err(e) = s.send_to(&bytes, to).await {
                eprintln!("[Lighting] The slide text didn't go out: {e}");
            }
        }
        None => eprintln!("[Lighting] The slide text didn't go out: no network socket"),
    }
}

/// What goes out now. With sending on, every light's levels. With it off (Practice), nothing, except a
/// light being blinked by hand, alone on its own universe.
fn outgoing(e: &Engine) -> Vec<(u16, Vec<u8>)> {
    if e.config().enabled { e.frames() } else { e.blink_frames() }
}

// ── Routes ───────────────────────────────────────────────────────────────

pub fn router() -> Router<Shared> {
    let r = Router::new()
        .route("/api/lighting", get(|| async { Json(snapshot()) }))
        .route("/api/lighting/config", post(set_config))
        .route("/api/lighting/go", post(go))
        .route("/api/lighting/blackout", post(blackout))
        .route("/api/lighting/master", post(master))
        .route("/api/lighting/aim-test", post(aim_test))
        .route("/api/lighting/types", get(|| async { Json(json!({ "types": catalog::types(), "outputs": catalog::outputs() })) }))
        .route("/api/lighting/add-light", post(add_light))
        .route("/api/lighting/moods", post(moods))
        .route("/api/lighting/discover", post(discover))
        .route("/api/lighting/blink", post(blink))
        .route("/api/lighting/fader/learn", post(fader_learn))
        .route("/api/lighting/fader/clear", post(fader_clear))
        .route("/api/lighting/capture", post(capture))
        .route("/api/lighting/chase", post(chase))
        .route("/api/lighting/usb", get(usb_list))
        .route("/api/lighting/usb/use", post(usb_use));
    // A stand-in for a fader controller, for trying Learn without one. Debug builds only.
    #[cfg(debug_assertions)]
    let r = r.route("/api/lighting/fader/test-input", post(fader_test_input));
    r
}

#[cfg(debug_assertions)]
async fn fader_test_input(State(app): State<Shared>, Json(body): Json<Value>) -> Json<Value> {
    let n = |k: &str| body.get(k).and_then(Value::as_u64).and_then(|n| u8::try_from(n).ok()).unwrap_or(0);
    on_control(&app, n("channel"), n("controller"), n("value"));
    Json(json!({ "ok": true }))
}

async fn set_config(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    match serde_json::from_value::<Config>(body) {
        Ok(cfg) => keep(&app, cfg).await,
        Err(_) => bad_request("That lighting setup isn't in a form Kairo understands."),
    }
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
    // Anyone else calling a look takes over from a running chase.
    if with_chase(|c| c.take().is_some_and(|(_, p)| p.running())) {
        announce(app);
    }
    call_look(app, id, fade).await
}

async fn call_look(app: &Shared, id: &str, fade: Option<f32>) -> Result<(), String> {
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

// ── Guided setup ─────────────────────────────────────────────────────────

/// Saves a changed setup the way `set_config` does: validated, kept, handed to the engine, announced.
async fn keep(app: &Shared, cfg: Config) -> axum::response::Response {
    use axum::response::IntoResponse;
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
    announce(app);
    Json(snapshot()).into_response()
}

fn new_id() -> String {
    let mut b = [0u8; 4];
    let _ = getrandom::fill(&mut b);
    format!("fx-{:08x}", u32::from_be_bytes(b))
}

/// Adds the light a request describes to `cfg`: `{type, name?, universe?}` for one picked by hand
/// (the address is the first free one), or with `{address, rdm: {node, uid}}` as well for one a box
/// listed (it keeps the address it is set to, and may not overlap another).
fn apply_add(cfg: &mut Config, body: &Value, id: &str) -> Result<(), String> {
    let kind = body.get("type").and_then(Value::as_str).ok_or("Say which kind of light.")?;
    let name = body.get("name").and_then(Value::as_str);
    let number = |k: &str| match body.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v.as_u64().and_then(|n| u16::try_from(n).ok()).map(Some).ok_or_else(|| format!("{k} isn't a number Kairo can use.")),
    };
    let universe = number("universe")?;
    match (number("address")?, body.get("rdm").filter(|v| !v.is_null())) {
        (None, None) => setup::add_light(cfg, kind, id, name, universe).map(|_| ()),
        (Some(address), rdm) => {
            let t = catalog::by_id(kind).ok_or("Kairo doesn't know that kind of light.")?;
            let mut f = t.fixture(id, "", universe.unwrap_or(1), address, 0.5, 0.5);
            f.name = name.map(str::trim).filter(|n| !n.is_empty()).map_or_else(|| t.name.to_string(), |n| n.chars().take(40).collect());
            f.rdm = rdm.map(|r| serde_json::from_value::<RdmRef>(r.clone()).map_err(|_| "That light's details aren't valid.".to_string())).transpose()?;
            cfg.fixtures.push(f);
            cfg.validate().map_err(|e| {
                cfg.fixtures.pop();
                format!("{e} Change that light's address, then look again.")
            })
        }
        (None, Some(_)) => Err("A light that was found needs its address.".into()),
    }
}

/// Adds a light from the library: `{library, mode, name?, universe?}`.
fn apply_library(cfg: &mut Config, def: &kairo_lighting::ofl::Definition, body: &Value, id: &str) -> Result<(), String> {
    let mode = body.get("mode").and_then(Value::as_u64).and_then(|n| usize::try_from(n).ok()).ok_or("Say which setting the light is on.")?;
    let universe = match body.get("universe") {
        None | Some(Value::Null) => None,
        Some(v) => Some(v.as_u64().and_then(|n| u16::try_from(n).ok()).ok_or("universe isn't a number Kairo can use.")?),
    };
    setup::add_from_definition(cfg, def, mode, id, body.get("name").and_then(Value::as_str), universe).map(|_| ())
}

async fn add_light(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    let mut cfg = with_engine(|e| e.config().clone());
    let added = match body.get("library").and_then(Value::as_str) {
        Some(lib) => match crate::lighting_library::find(&app, lib) {
            Some(def) => apply_library(&mut cfg, &def, &body, &new_id()),
            None => Err("That light isn't in the library any more.".to_string()),
        },
        None => apply_add(&mut cfg, &body, &new_id()),
    };
    match added {
        Ok(()) => keep(&app, cfg).await,
        Err(e) => bad_request(e),
    }
}

/// Makes the moods (Welcome, Worship, Prayer, Preaching, Off) from the lights on the stage.
async fn moods(State(app): State<Shared>) -> axum::response::Response {
    let mut cfg = with_engine(|e| e.config().clone());
    match setup::apply_moods(&mut cfg) {
        Ok(_) => keep(&app, cfg).await,
        Err(e) => bad_request(e),
    }
}

static SCANNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Looks for boxes and the lights behind them. One at a time.
async fn discover() -> axum::response::Response {
    use axum::response::IntoResponse;
    use std::sync::atomic::Ordering;
    if SCANNING.swap(true, Ordering::SeqCst) {
        return bad_request("Already looking. Give it a few seconds.");
    }
    let result = discovery::scan(&discovery::Options::default()).await;
    SCANNING.store(false, Ordering::SeqCst);
    match result {
        Ok(s) => Json(s).into_response(),
        Err(e) => internal(e),
    }
}

/// How long a light found through RDM is left blinking.
const IDENTIFY_SECS: u64 = 8;

/// Makes one light blink so it can be told apart: through its box when it was found that way, otherwise
/// by flashing its own channels. `{fixture, on?}`.
async fn blink(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    use axum::response::IntoResponse;
    let Some(id) = body.get("fixture").and_then(Value::as_str) else { return bad_request("Say which light.") };
    let on = body.get("on").and_then(Value::as_bool).unwrap_or(true);
    let Some(f) = with_engine(|e| e.config().fixtures.iter().find(|f| f.id == id).cloned()) else { return not_found("That light isn't there any more.") };
    let box_light = f.rdm.as_ref().and_then(|r| Some((r.node.parse::<Ipv4Addr>().ok()?, Uid::parse(&r.uid)?)));
    match box_light {
        Some((node, uid)) => {
            let to = SocketAddr::from((node, artnet::PORT));
            let (o, universe) = (discovery::Options::default(), f.universe);
            if let Err(e) = discovery::identify(&o, to, universe, uid, on).await {
                return bad_request(e);
            }
            if on {
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(IDENTIFY_SECS)).await;
                    let _ = discovery::identify(&o, to, universe, uid, false).await;
                });
            }
        }
        None => {
            if let Err(e) = with_engine(|e| e.set_blink(on.then_some(id))) {
                return not_found(e);
            }
            mark_dirty();
        }
    }
    announce(&app);
    Json(snapshot()).into_response()
}

// ── MIDI faders ──────────────────────────────────────────────────────────

/// The control being learned, while there is one and it has not timed out.
fn learning() -> Option<FaderTarget> {
    let mut g = crate::util::lock(&LEARN);
    if g.as_ref().is_some_and(|(_, t)| t.elapsed() > LEARN_FOR) {
        *g = None;
    }
    g.as_ref().map(|(t, _)| t.clone())
}

/// True when the MIDI input should be open for faders: some are mapped, or one is being learned.
pub fn wants_midi() -> bool {
    learning().is_some() || with_engine(|e| !e.config().faders.is_empty())
}

/// What a control change does. A control being learned is given to the light or look waiting for it;
/// otherwise a mapped fader moves its target. Faders work the same in Practice and live: they set levels,
/// and whether anything is sent is still `enabled`'s decision (`outgoing`).
pub fn on_control(app: &Shared, channel: u8, controller: u8, value: u8) {
    if let Some(target) = learning() {
        *crate::util::lock(&LEARN) = None;
        let mut cfg = with_engine(|e| e.config().clone());
        if learn_into(&mut cfg, target, channel, controller).is_err() {
            return announce(app);
        }
        if let Some(h) = HANDLE.get() {
            let app = app.clone();
            h.spawn(async move {
                keep(&app, cfg).await;
            });
        }
        return;
    }
    if with_engine(|e| move_fader(e, channel, controller, value)) {
        with_status(|s| {
            s.dirty = true;
            s.announce = true;
        });
    }
}

/// Gives the control that was moved to `target`, if the setup stays valid.
fn learn_into(cfg: &mut Config, target: FaderTarget, channel: u8, controller: u8) -> Result<(), String> {
    let mut next = cfg.clone();
    next.assign_fader(Fader { channel, controller, target })?;
    next.validate()?;
    *cfg = next;
    Ok(())
}

/// Moves what a control is mapped to. True when it was mapped.
fn move_fader(e: &mut Engine, channel: u8, controller: u8, value: u8) -> bool {
    let Some(target) = e.config().faders.iter().find(|f| f.channel == channel && f.controller == controller).map(|f| f.target.clone()) else { return false };
    let gain = f32::from(value.min(127)) / 127.0;
    match &target {
        FaderTarget::Light { id } => e.set_light_gain(id, gain),
        FaderTarget::Scene { id } => e.set_scene_gain(id, gain),
    }
    .is_ok()
}

/// `{kind, id}`: waits for the next fader move and gives it to that light or look. Asking again for
/// another target changes what is waited for; `{cancel: true}` stops waiting.
async fn fader_learn(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    use axum::response::IntoResponse;
    if body.get("cancel").and_then(Value::as_bool) == Some(true) {
        *crate::util::lock(&LEARN) = None;
        announce(&app);
        return Json(snapshot()).into_response();
    }
    let Ok(target) = serde_json::from_value::<FaderTarget>(body) else { return bad_request("Say which light or look.") };
    let there = with_engine(|e| match &target {
        FaderTarget::Light { id } => e.config().fixtures.iter().any(|f| &f.id == id),
        FaderTarget::Scene { id } => e.config().scenes.iter().any(|s| &s.id == id),
    });
    if !there {
        return not_found("That light or look isn't there any more.");
    }
    *crate::util::lock(&LEARN) = Some((target, Instant::now()));
    crate::midi::wake();
    announce(&app);
    Json(snapshot()).into_response()
}

/// `{kind, id}`: takes the fader off that light or look.
async fn fader_clear(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    let Ok(target) = serde_json::from_value::<FaderTarget>(body) else { return bad_request("Say which light or look.") };
    let mut cfg = with_engine(|e| e.config().clone());
    cfg.faders.retain(|f| f.target != target);
    keep(&app, cfg).await
}

// ── Chases ───────────────────────────────────────────────────────────────

fn with_chase<T>(f: impl FnOnce(&mut Option<(String, Player)>) -> T) -> T {
    f(&mut crate::util::lock(&CHASE))
}

fn chase_status() -> Value {
    with_chase(|c| match c {
        Some((id, p)) => json!({ "id": id, "index": p.index(), "running": p.running() }),
        None => Value::Null,
    })
}

/// Moves the running chase on by `dt` seconds and calls the look when a step comes up.
async fn step_chase(app: &Shared, dt: f32) {
    let due = with_chase(|c| {
        let (id, player) = c.as_mut()?;
        if !player.running() { return None; }
        let chase = with_engine(|e| e.config().chases.iter().find(|x| &x.id == id).cloned())?;
        let was = player.running();
        let step = player.tick(dt, &chase).and_then(|i| chase.steps.get(i).cloned());
        // A chase that ran out (not looping) has stopped: tell the page.
        Some((step, was && !player.running()))
    });
    let Some((step, ended)) = due else { return };
    if let Some(s) = step {
        let _ = call_look(app, &s.scene, Some(s.fade)).await;
    }
    if ended {
        announce(app);
    }
}

/// `{id, action}`: `start` a chase from its first look, `stop` it where it is, or `tap` to step to the next
/// look (a tap starts a stopped chase). The chase's looks are called like any other, so Practice sends nothing.
async fn chase(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    use axum::response::IntoResponse;
    let (Some(id), Some(action)) = (body.get("id").and_then(Value::as_str), body.get("action").and_then(Value::as_str)) else { return bad_request("Say which chase and what to do.") };
    let Some(chase) = with_engine(|e| e.config().chases.iter().find(|c| c.id == id).cloned()) else { return not_found("That chase isn't there any more.") };
    let step = match action {
        "start" => with_chase(|c| {
            let mut p = Player::default();
            let s = p.start(&chase);
            *c = Some((chase.id.clone(), p));
            s
        }),
        "tap" => with_chase(|c| {
            let mut p = match c.take() {
                Some((cid, p)) if cid == chase.id => p,
                _ => Player::default(),
            };
            let s = p.tap(&chase);
            *c = Some((chase.id.clone(), p));
            s
        }),
        "stop" => {
            with_chase(|c| {
                if let Some((cid, p)) = c.as_mut() {
                    if *cid == chase.id { p.stop(); }
                }
            });
            None
        }
        _ => return bad_request("A chase can be started, stopped or tapped."),
    };
    if let Some(s) = step.and_then(|i| chase.steps.get(i)) {
        if let Err(e) = call_look(&app, &s.scene, Some(s.fade)).await {
            return not_found(e);
        }
    }
    announce(&app);
    Json(snapshot()).into_response()
}

// ── Learn from my desk ───────────────────────────────────────────────────

/// What a capture needs from the setup: the adapter's port and family and the universe it listens to. The
/// error says, in one plain line, why it can't be done.
fn capture_source(cfg: &Config) -> Result<(String, kairo_lighting::usb::Family, u16), String> {
    if cfg.protocol != Protocol::Usb || cfg.usb.port.is_empty() {
        return Err("Learning from your desk needs a USB adapter that can listen. Choose it under Find.".into());
    }
    if !cfg.usb.family.can_receive() {
        return Err("This adapter can only send, not listen. A Pro-type adapter can.".into());
    }
    Ok((cfg.usb.port.clone(), cfg.usb.family, cfg.usb.universe))
}

/// `{name}`: listens to the desk through the adapter for a moment, and saves what its lights are showing as a
/// new look of that name. The look is returned as `scene`. It sends no levels to the lights.
async fn capture(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    use axum::response::IntoResponse;
    let Some(name) = body.get("name").and_then(Value::as_str).map(str::to_string) else { return bad_request("Give the look a name.") };
    let cfg = with_engine(|e| e.config().clone());
    let (port, family, universe) = match capture_source(&cfg) {
        Ok(s) => s,
        Err(e) => return bad_request(e),
    };
    let levels = match crate::util::blocking(move || usb::with_output(&port, family, |o| o.capture(usb::LISTEN_FOR))).await {
        Ok(Ok(l)) => l,
        Ok(Err(e)) | Err(e) => return bad_request(e),
    };
    let id = new_scene_id();
    let scene = match kairo_lighting::capture::look_from_levels(&cfg, universe, &levels, &id, &name) {
        Ok(s) => s,
        Err(e) => return bad_request(e),
    };
    let mut next = cfg;
    next.scenes.push(scene.clone());
    let kept = keep(&app, next).await;
    if !kept.status().is_success() {
        return kept;
    }
    let mut v = serde_json::to_value(snapshot()).unwrap_or(Value::Null);
    v["scene"] = serde_json::to_value(&scene).unwrap_or(Value::Null);
    Json(v).into_response()
}

fn new_scene_id() -> String {
    let mut b = [0u8; 4];
    let _ = getrandom::fill(&mut b);
    format!("look-{:08x}", u32::from_be_bytes(b))
}

/// The USB adapters on this computer and the one in use now.
async fn usb_list() -> axum::response::Response {
    use axum::response::IntoResponse;
    let adapters = crate::util::blocking(usb::find).await.unwrap_or_default();
    let current = with_engine(|e| {
        let c = e.config();
        (c.protocol == Protocol::Usb).then(|| json!({ "port": c.usb.port, "family": c.usb.family, "universe": c.usb.universe }))
    });
    Json(json!({ "adapters": adapters, "current": current })).into_response()
}

/// Sends the lights through a USB adapter: `{port, family?, universe?}`. The port must be one the
/// system lists; the family is the one recognised unless it is given (Advanced).
async fn usb_use(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    let Some(port) = body.get("port").and_then(Value::as_str).map(str::to_string) else { return bad_request("Say which adapter.") };
    let listed = {
        let p = port.clone();
        crate::util::blocking(move || usb::is_listed(&p)).await.unwrap_or(false)
    };
    if !listed {
        return bad_request("That adapter isn't plugged in any more. Look again.");
    }
    let found = {
        let p = port.clone();
        crate::util::blocking(move || usb::find().into_iter().find(|a| a.port == p)).await.ok().flatten()
    };
    let family = match body.get("family").and_then(Value::as_str) {
        Some("open") => kairo_lighting::usb::Family::Open,
        Some("pro") => kairo_lighting::usb::Family::Pro,
        Some(_) => return bad_request("Kairo knows two kinds of adapter: open and pro."),
        None => match found {
            Some(a) => a.family,
            None => return bad_request("Kairo doesn't recognise that adapter. Choose its kind under Advanced."),
        },
    };
    let universe = match body.get("universe") {
        None | Some(Value::Null) => None,
        Some(v) => match v.as_u64().and_then(|n| u16::try_from(n).ok()) {
            Some(n) => Some(n),
            None => return bad_request("The universe isn't a number Kairo can use."),
        },
    };
    let mut cfg = with_engine(|e| e.config().clone());
    cfg.protocol = Protocol::Usb;
    cfg.usb.port = port;
    cfg.usb.family = family;
    if let Some(u) = universe {
        cfg.usb.universe = u;
    }
    keep(&app, cfg).await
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
            fixtures: vec![Fixture { id: "wash".into(), name: "Wash".into(), kind: FixtureKind::Rgb, universe: 3, address: 1, group: String::new(), x: 0.5, y: 0.5, z: 0.7, profile: None, model: String::new(), placed: false, rdm: None }],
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

    #[test]
    fn a_light_picked_by_hand_gets_a_free_address() {
        let mut c = Config::default();
        apply_add(&mut c, &json!({"type": "rgb-wash"}), "fx-a").unwrap();
        apply_add(&mut c, &json!({"type": "dimmer", "name": "Pulpit"}), "fx-b").unwrap();
        assert_eq!(c.fixtures.iter().map(|f| (f.name.as_str(), f.universe, f.address)).collect::<Vec<_>>(), vec![("Colour wash 1", 1, 1), ("Pulpit", 1, 4)]);
    }

    #[test]
    fn a_light_a_box_listed_keeps_its_own_address_and_may_not_overlap() {
        let mut c = Config::default();
        let found = json!({"type": "rgb-wash", "universe": 2, "address": 10, "rdm": {"node": "192.168.1.50", "uid": "4a50:00000001"}});
        apply_add(&mut c, &found, "fx-a").unwrap();
        assert_eq!((c.fixtures[0].universe, c.fixtures[0].address), (2, 10));
        assert_eq!(c.fixtures[0].rdm, Some(RdmRef { node: "192.168.1.50".into(), uid: "4a50:00000001".into() }));
        let clash = json!({"type": "dimmer", "universe": 2, "address": 11});
        let err = apply_add(&mut c, &clash, "fx-b").unwrap_err();
        assert!(err.contains("share a channel") && err.contains("address"), "{err}");
        assert_eq!(c.fixtures.len(), 1, "a light that doesn't fit is not added");
    }

    #[test]
    fn nonsense_in_a_request_is_refused() {
        let c = Config::default();
        for bad in [
            json!({}),
            json!({"type": "toaster"}),
            json!({"type": "dimmer", "universe": -1}),
            json!({"type": "dimmer", "universe": 70000}),
            json!({"type": "dimmer", "address": 600, "universe": 1}),
            json!({"type": "dimmer", "universe": 1, "address": 1, "rdm": {"node": "not an ip", "uid": "4a50:00000001"}}),
            json!({"type": "dimmer", "universe": 1, "address": 1, "rdm": {"node": "10.0.0.2", "uid": "nope"}}),
            json!({"type": "dimmer", "rdm": {"node": "10.0.0.2", "uid": "4a50:00000001"}}),
        ] {
            let mut t = c.clone();
            assert!(apply_add(&mut t, &bad, "fx-a").is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn a_learned_control_is_kept_and_a_moved_one_sets_its_target() {
        let mut c = cfg(Protocol::Artnet, "127.0.0.1");
        learn_into(&mut c, FaderTarget::Light { id: "wash".into() }, 1, 21).unwrap();
        learn_into(&mut c, FaderTarget::Scene { id: "a".into() }, 1, 22).unwrap();
        assert_eq!(c.faders.len(), 2);
        assert!(learn_into(&mut c, FaderTarget::Light { id: "gone".into() }, 1, 23).is_err(), "a light that isn't there is refused");
        assert_eq!(c.faders.len(), 2, "and nothing changed");
        learn_into(&mut c, FaderTarget::Scene { id: "a".into() }, 1, 30).unwrap();
        assert_eq!(c.faders.iter().filter(|f| matches!(f.target, FaderTarget::Scene { .. })).count(), 1, "a look has one fader: moving it to another control replaces the first");
        let mut e = Engine::default();
        e.set_config(c);
        e.go("a", Some(0.0)).unwrap();
        assert!(move_fader(&mut e, 1, 21, 127));
        assert_eq!(e.frames()[0].1[..3], [0, 128, 255]);
        assert!(move_fader(&mut e, 1, 21, 0));
        assert_eq!(e.frames()[0].1[..3], [0, 0, 0], "the light's fader at the bottom puts it out");
        assert!(!move_fader(&mut e, 2, 21, 64), "another MIDI channel is a different control");
        assert!(move_fader(&mut e, 1, 30, 64));
        assert_eq!(e.gains().1.get("a"), Some(&50));
    }

    #[test]
    fn learning_from_the_desk_needs_a_usb_adapter_that_can_listen_and_says_so_plainly() {
        let mut c = cfg(Protocol::Artnet, "127.0.0.1");
        assert!(capture_source(&c).unwrap_err().contains("needs a USB adapter"));
        c.protocol = Protocol::Usb;
        assert!(capture_source(&c).is_err(), "no adapter chosen");
        c.usb.port = "COM3".into();
        assert_eq!(capture_source(&c).unwrap_err(), "This adapter can only send, not listen. A Pro-type adapter can.");
        c.usb.family = kairo_lighting::usb::Family::Pro;
        c.usb.universe = 2;
        assert_eq!(capture_source(&c), Ok(("COM3".into(), kairo_lighting::usb::Family::Pro, 2)));
    }

    #[test]
    fn faders_move_levels_in_practice_but_nothing_is_sent() {
        let mut c = cfg(Protocol::Artnet, "127.0.0.1");
        c.enabled = false;
        learn_into(&mut c, FaderTarget::Light { id: "wash".into() }, 1, 21).unwrap();
        let mut e = Engine::default();
        e.set_config(c);
        e.go("a", Some(0.0)).unwrap();
        assert!(move_fader(&mut e, 1, 21, 64));
        assert_eq!(e.gains().0.get("wash"), Some(&50), "the stage picture can show it");
        assert!(outgoing(&e).is_empty(), "a fader doesn't turn sending on");
    }

    #[test]
    fn following_the_screen_in_practice_shows_on_the_stage_and_sends_nothing() {
        let mut c = cfg(Protocol::Artnet, "127.0.0.1");
        c.enabled = false;
        c.follow.groups = vec![String::new()];
        let mut e = Engine::default();
        e.set_config(c.clone());
        e.go("a", Some(0.0)).unwrap();
        let look = json!({ "layers": [{ "type": "background", "fill": "solid", "color": "#00ff00" }] });
        e.set_follow_color(kairo_lighting::live::screen_color(&look));
        e.tick(10.0);
        e.tick(10.0);
        assert_eq!(e.follow_color().as_deref(), Some("#00ff00"), "the stage picture can show it");
        assert!(outgoing(&e).is_empty(), "practice sends nothing");
        c.enabled = true;
        e.set_config(c);
        e.go("a", Some(0.0)).unwrap();
        e.set_follow_color(Some([0, 255, 0]));
        e.tick(10.0);
        e.tick(10.0);
        assert_eq!(outgoing(&e), vec![(3, vec![0, 255, 0])], "with sending on the light goes green");
    }

    #[test]
    fn the_input_level_keeps_its_peak_until_it_is_read_and_ignores_nonsense() {
        AUDIO_PEAK.store(0, std::sync::atomic::Ordering::Relaxed);
        note_level(0.2);
        note_level(0.7);
        note_level(0.4);
        note_level(f32::NAN);
        note_level(9.0);
        assert_eq!(AUDIO_PEAK.swap(0, std::sync::atomic::Ordering::Relaxed), 1_000_000, "clamped to 1");
        note_level(0.25);
        assert_eq!(AUDIO_PEAK.swap(0, std::sync::atomic::Ordering::Relaxed), 250_000);
    }

    #[test]
    fn pulsing_with_the_music_in_practice_shows_on_the_stage_and_sends_nothing() {
        let mut c = cfg(Protocol::Artnet, "127.0.0.1");
        c.enabled = false;
        c.pulse = kairo_lighting::Pulse { groups: vec![String::new()], floor: 40, ceiling: 100, songs_only: false };
        let mut e = Engine::default();
        e.set_config(c.clone());
        e.go("a", Some(0.0)).unwrap();
        e.set_pulse_level(1.0);
        e.tick(1.0);
        assert_eq!(e.pulse_percent(), Some(100), "the stage picture can show it");
        e.set_pulse_level(0.0);
        e.tick(20.0);
        assert_eq!(e.pulse_percent(), Some(40));
        assert!(outgoing(&e).is_empty(), "practice sends nothing");
        c.enabled = true;
        e.set_config(c);
        e.go("a", Some(0.0)).unwrap();
        e.tick(20.0);
        assert_eq!(outgoing(&e), vec![(3, vec![0, 51, 102])], "the quiet floor, not dark: 40% of 0, 128, 255");
    }

    #[test]
    fn slide_text_goes_only_with_sending_on_the_option_on_and_words_to_send() {
        let slide = json!({ "text": "Amazing grace" });
        let mut c = cfg(Protocol::Artnet, "127.0.0.1");
        assert_eq!(text_to_send(&c, &slide), None, "off by default");
        c.slide_text.enabled = true;
        c.slide_text.port = 9100;
        c.enabled = false;
        assert_eq!(text_to_send(&c, &slide), None, "nothing is sent in practice");
        c.enabled = true;
        let (to, bytes) = text_to_send(&c, &slide).unwrap();
        assert_eq!((to.to_string(), bytes), ("127.0.0.1:9100".into(), b"Amazing grace".to_vec()));
        assert_eq!(text_to_send(&c, &json!({ "text": "  " })), None, "no words, nothing to send");
    }

    #[tokio::test]
    async fn slide_text_arrives_as_one_utf8_datagram() {
        let (l, port) = listener().await;
        let mut c = cfg(Protocol::Artnet, "127.0.0.1");
        c.slide_text.enabled = true;
        c.slide_text.port = port;
        let (to, bytes) = text_to_send(&c, &json!({ "text": "Grâce\n恩典" })).unwrap();
        let s = UdpSocket::bind("0.0.0.0:0").await.unwrap();
        s.send_to(&bytes, to).await.unwrap();
        assert_eq!(String::from_utf8(recv(&l).await).unwrap(), "Grâce\n恩典");
    }

    #[test]
    fn in_practice_nothing_goes_out_but_a_blink() {
        let mut e = Engine::default();
        let mut c = cfg(Protocol::Artnet, "127.0.0.1");
        c.enabled = false;
        e.set_config(c.clone());
        e.go("a", Some(0.0)).unwrap();
        assert!(outgoing(&e).is_empty(), "a look is not sent in practice");
        e.set_blink(Some("wash")).unwrap();
        assert_eq!(outgoing(&e), vec![(3, vec![255, 255, 255])], "only the blinking light, alone");
        e.tick(7.0);
        assert!(outgoing(&e).is_empty(), "the blink ends by itself");
        c.enabled = true;
        e.set_config(c);
        e.go("a", Some(0.0)).unwrap();
        assert_eq!(outgoing(&e).len(), 1, "with sending on, the look goes out");
    }
}
