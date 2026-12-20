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
use kairo_lighting::{artnet, catalog, osc, sacn, setup, Config, Control, Engine, Fader, FaderTarget, Protocol, RdmRef, Scene};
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

fn with_engine<T>(f: impl FnOnce(&mut Engine) -> T) -> T {
    let mut g = ENGINE.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    f(g.get_or_insert_with(Engine::default))
}

fn with_status<T>(f: impl FnOnce(&mut Status) -> T) -> T {
    f(&mut STATUS.lock().unwrap_or_else(std::sync::PoisonError::into_inner))
}

/// The levels stopped reaching the lights (an adapter unplugged, the network gone), or reach them again. The pages are
/// told when that changes, not on every send, so the status dot can say it while the service runs.
fn output_error(error: Option<String>) {
    with_status(|s| {
        if s.error != error {
            s.error = error;
            s.announce = true;
        }
    });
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
                "moodColors": e.mood_colors(),
            }
        })
    })
}

fn announce(app: &Shared) {
    app.hub.broadcast(json!({ "type": "lighting", "status": status_with(&app.link) }));
}

/// The status the pages show, with where the lights run (`remote`, link/live.rs). While another PC runs them, the
/// look, blackout and master are that PC's, as it last reported them: what the room sees.
pub(crate) fn status_with(link: &crate::link::Link) -> Value {
    let mut st = snapshot()["status"].take();
    let remote = link.lights_view();
    if let Some(r) = remote.get("state").filter(|r| r.is_object()) {
        let name = r["look"].as_str().unwrap_or("");
        st["scene"] = json!(with_engine(|e| e.config().scenes.iter().find(|s| !name.is_empty() && s.name.eq_ignore_ascii_case(name)).map(|s| s.id.clone())));
        st["blackout"] = r["blackout"].clone();
        st["master"] = r["master"].clone();
        st["fading"] = json!(false);
        // A chase is found here by name, as a look is: each PC has its own.
        let chase = r["chase"]["name"].as_str().unwrap_or("");
        st["chase"] = with_engine(|e| e.config().chases.iter().find(|c| !chase.is_empty() && c.name.eq_ignore_ascii_case(chase)).map(|c| json!({ "id": c.id, "running": true }))).unwrap_or(Value::Null);
    }
    st["remote"] = remote;
    st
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
        let here = app.link.lights_here();
        let (cfg, frames, moved, was_fading) = with_engine(|e| {
            e.set_bpm(bpm);
            let was = e.fading();
            let moved = e.tick(dt);
            // On linked PCs only the one that runs the lights sends them anything: two would fight over them.
            (e.config().clone(), if here { outgoing(e) } else { Vec::new() }, moved, was)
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
                Ok(()) => {
                    with_status(|s| s.sent += 1);
                    output_error(None);
                }
                Err(e) => {
                    output_error(Some(e));
                    // An adapter that is not there is looked for again in a moment, not 30 times a second.
                    tokio::time::sleep(KEEP_ALIVE).await;
                }
            }
        } else {
            if sender.is_none() {
                match Sender::new(artnet::PORT, sacn::PORT).await {
                    Ok(s) => sender = Some(s),
                    Err(e) => {
                        output_error(Some(format!("Couldn't open the network for lighting: {e}")));
                        tokio::time::sleep(KEEP_ALIVE).await;
                        continue;
                    }
                }
            }
            match sender.as_mut().unwrap().send(&cfg, &frames).await {
                Ok(n) => {
                    with_status(|s| s.sent += n as u64);
                    output_error(None);
                }
                Err(e) => output_error(Some(format!("Lights didn't get the levels: {e}"))),
            }
        }
        if was_fading && !with_engine(|e| e.fading()) {
            announce(&app);
        }
    }
}

/// What the page's stage picture needs between status messages: the colours the lights that follow one are at now.
fn live_state() -> Value {
    with_engine(|e| json!({ "type": "lighting-live", "follow": e.follow_color(), "moodColors": e.mood_colors() }))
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

/// The colours of the mood going up (none: the lights go back to their look's own), on the PC that runs Lights.
pub fn mood_colors(app: &Shared, colors: Option<[[u8; 3]; 2]>) -> Result<(), String> {
    let hex = colors.map(hex_pair);
    if let Some(r) = elsewhere(app, json!({ "kind": "colors", "colors": hex })) {
        return r;
    }
    put_mood_colors(colors);
    Ok(())
}

/// The colours of the mood that is up, as they were asked for (the engine eases toward them).
static MOOD_COLORS: Mutex<Option<[[u8; 3]; 2]>> = Mutex::new(None);

fn put_mood_colors(colors: Option<[[u8; 3]; 2]>) {
    *crate::util::lock(&MOOD_COLORS) = colors;
    with_engine(|e| e.set_mood_colors(colors));
}

fn hex_pair(c: [[u8; 3]; 2]) -> [String; 2] {
    c.map(|[r, g, b]| format!("#{r:02x}{g:02x}{b:02x}"))
}

/// A pair of colours as `["#rrggbb", "#rrggbb"]`; anything else is none.
fn color_pair(v: &Value) -> Option<[[u8; 3]; 2]> {
    let at = |i: usize| v[i].as_str().and_then(kairo_lighting::model::parse_color);
    Some([at(0)?, at(1)?])
}

/// A mood's main and second colour from the saved mood (`colors: { main, second, light }`), when the mood gives them to the
/// lights (`lightsTake`, an opt-in in the mood editor).
pub fn colors_of(mood: &Value) -> Option<[[u8; 3]; 2]> {
    if mood["lightsTake"] != true { return None; }
    color_pair(&json!([mood["colors"]["main"], mood["colors"]["second"]]))
}

/// POST /api/lighting/colors { colors: [main, second] | null }
async fn set_colors(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    use axum::response::IntoResponse;
    let pair = color_pair(&body["colors"]);
    if pair.is_none() && !body["colors"].is_null() { return bad_request("A mood's colours are two #rrggbb colours."); }
    match mood_colors(&app, pair) {
        Ok(()) => answer(&app).into_response(),
        Err(e) => crate::util::error(axum::http::StatusCode::CONFLICT, "lights", e),
    }
}

/// What goes out now. With sending on, every light's levels. With it off (Practice), nothing, except a
/// light being blinked by hand, alone on its own universe.
fn outgoing(e: &Engine) -> Vec<(u16, Vec<u8>)> {
    // Levels go out only when Kairo controls the lights: with a desk or a program in control they would fight it.
    if e.config().enabled && e.config().control == Control::Kairo { e.frames() } else { e.blink_frames() }
}

// ── Routes ───────────────────────────────────────────────────────────────

pub fn router() -> Router<Shared> {
    let r = Router::new()
        .route("/api/lighting", get(|State(app): State<Shared>| async move { answer(&app) }))
        .route("/api/lighting/config", post(set_config))
        .route("/api/lighting/go", post(go))
        .route("/api/lighting/colors", post(set_colors))
        .route("/api/lighting/cue-test", post(cue_test))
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
        Ok(()) => answer(&app).into_response(),
        Err(e) => crate::util::error(axum::http::StatusCode::CONFLICT, "lights", e),
    }
}

/// Calls a look and sends its cue to the lighting program: from the page, or from an order-of-service
/// segment starting. On linked PCs it runs on the PC that runs Lights. The error is a look that isn't
/// there, or a worker that doesn't run the lights.
pub async fn call(app: &Shared, id: &str, fade: Option<f32>) -> Result<(), String> {
    let name = with_engine(|e| e.config().scenes.iter().find(|s| s.id == id).map(|s| s.name.clone()));
    if let crate::link::LightsRoute::Forward(peer) = app.link.lights_route() {
        crate::link::send_looks(app, &peer).await;
    }
    if let Some(r) = elsewhere(app, json!({ "kind": "look", "id": id, "name": name, "fade": fade })) {
        return r;
    }
    call_here(app, id, fade).await
}

async fn call_here(app: &Shared, id: &str, fade: Option<f32>) -> Result<(), String> {
    // Anyone else calling a look takes over from a running chase.
    if with_chase(|c| c.take().is_some_and(|(_, p)| p.running())) {
        announce(app);
    }
    call_look(app, id, fade).await
}

// ── Linked PCs: the PC that runs the lights (docs/LINKED_PCS.md, live areas) ──

/// Where a live action goes. None: run it here. Some(Ok): sent to the PC that runs Lights. Some(Err): this
/// is a worker that doesn't run them, with sending on (in Practice a worker may still try its looks).
fn elsewhere(app: &Shared, cue: Value) -> Option<Result<(), String>> {
    use crate::link::LightsRoute;
    match app.link.lights_route() {
        LightsRoute::Here => None,
        // Answered or shown as missed (link/live.rs): never run here as well, or two PCs would drive the lights.
        LightsRoute::Forward(peer) => {
            app.link.cue(&peer, cue);
            Some(Ok(()))
        }
        LightsRoute::Refuse(why) => with_engine(|e| e.config().enabled).then_some(Err(why)),
    }
}

/// The page's answer: this PC's lights, and which PC runs them when it isn't this one.
fn answer(app: &Shared) -> Json<Value> {
    let mut s = snapshot();
    s["status"] = status_with(&app.link);
    Json(s)
}

/// A live action from the director, on the PC that runs the lights (link/live.rs). A look is found by id,
/// else by name (a look made on each PC separately). The error says what wasn't there.
pub(crate) async fn run_cue(app: &Shared, d: &Value) -> Result<String, String> {
    match d["kind"].as_str().unwrap_or("") {
        "look" => {
            let id = d["id"].as_str().unwrap_or("");
            let name = d["name"].as_str().unwrap_or("");
            let found = with_engine(|e| {
                let s = &e.config().scenes;
                s.iter().find(|s| s.id == id).or_else(|| s.iter().find(|s| !name.is_empty() && s.name.eq_ignore_ascii_case(name))).map(|s| (s.id.clone(), s.name.clone()))
            });
            let Some((id, name)) = found else { return Err(format!("the look {} isn't on this PC", if name.is_empty() { id } else { name })) };
            call_here(app, &id, d["fade"].as_f64().map(|f| f as f32)).await?;
            Ok(name)
        }
        "colors" => {
            put_mood_colors(color_pair(&d["colors"]));
            Ok("Mood colours".into())
        }
        "blackout" => {
            let on = d["on"].as_bool().unwrap_or(true);
            set_blackout(app, on);
            Ok(if on { "Blackout".into() } else { "Blackout off".into() })
        }
        "master" => {
            let level = d["level"].as_f64().unwrap_or(100.0).clamp(0.0, 100.0);
            set_master(app, level as f32 / 100.0);
            Ok(format!("Master {level:.0}%"))
        }
        "chase" => {
            let (id, name, action) = (d["id"].as_str().unwrap_or(""), d["name"].as_str().unwrap_or(""), d["action"].as_str().unwrap_or(""));
            let found = with_engine(|e| {
                let c = &e.config().chases;
                c.iter().find(|c| c.id == id).or_else(|| c.iter().find(|c| !name.is_empty() && c.name.eq_ignore_ascii_case(name))).map(|c| c.id.clone())
            });
            let Some(id) = found else { return Err(format!("the chase {} isn't on this PC", if name.is_empty() { id } else { name })) };
            run_chase(app, &id, action).await?;
            Ok(format!("Chase {action}"))
        }
        k => Err(format!("an unknown lighting action ({k})")),
    }
}

/// What the PC that runs the lights reports to the director: the look or chase up, blackout, master, the mood's
/// colours, and whether it is sending at all.
pub(crate) fn report() -> Value {
    let running = with_chase(|c| c.as_ref().filter(|(_, p)| p.running()).map(|(id, _)| id.clone()));
    let colors = crate::util::lock(&MOOD_COLORS).map(hex_pair);
    with_engine(|e| {
        let look = e.live_scene().and_then(|id| e.config().scenes.iter().find(|s| s.id == id).map(|s| s.name.clone()));
        let chase = running.and_then(|id| e.config().chases.iter().find(|c| c.id == id).map(|c| json!({ "id": c.id, "name": c.name })));
        json!({ "look": look, "chase": chase, "blackout": e.blackout(), "master": (e.master() * 100.0).round(), "colors": colors, "on": e.config().enabled })
    })
}

/// Another PC runs the lights from now on: a chase left running here would keep calling looks.
pub(crate) fn stop_chase() {
    with_chase(|c| *c = None);
}

/// This PC was unlinked by its director, which has its lights now: sending goes off here, so the two don't fight
/// over them. It is switched on again in Lights.
pub(crate) async fn stop_sending(app: &Shared) {
    let mut cfg = with_engine(|e| e.config().clone());
    if cfg.enabled {
        cfg.enabled = false;
        let _ = keep(app, cfg).await;
    }
}

async fn call_look(app: &Shared, id: &str, fade: Option<f32>) -> Result<(), String> {
    let (cfg, look) = with_engine(|e| e.go(id, fade).map(|_| (e.config().clone(), e.config().scenes.iter().find(|s| s.id == id).cloned())))?;
    mark_dirty();
    let failed = match look {
        Some(look) if cfg.enabled => send_cue(app, &cfg, &look).await.err(),
        _ => None,
    };
    with_status(|s| s.cue_error = failed);
    announce(app);
    Ok(())
}

/// Sends a look's cue to what controls the lights: the desk's over MIDI, or the lighting program's over the network.
/// A look with no cue is fine when Kairo controls the lights itself, and said when nothing else would happen.
async fn send_cue(app: &Shared, cfg: &Config, look: &Scene) -> Result<(), String> {
    if cfg.control == Control::Desk {
        let desk = look.desk.as_ref().ok_or_else(|| format!("{} has no cue on the lighting desk yet. Set it in Room → Lights.", look.name))?;
        let msgs = desk.messages()?;
        let out = app.settings.str("midiOutput").await.unwrap_or_default();
        if out.is_empty() {
            return Err("Choose how the lighting desk is connected, in Room → Lights.".into());
        }
        let what = format!("{} (lights)", look.name);
        return match tokio::task::spawn_blocking(move || crate::midi_out::send_messages(&out, &msgs, &what)).await {
            Ok(r) => r.map_err(|e| format!("The cue didn't reach the lighting desk. {e}")),
            Err(_) => Err("The cue didn't reach the lighting desk.".into()),
        };
    }
    let Some(c) = &look.cue else {
        return if cfg.control == Control::Program { Err(format!("{} has no cue in the lighting program yet. Set it in Room → Lights.", look.name)) } else { Ok(()) };
    };
    let sent = match Sender::new(artnet::PORT, sacn::PORT).await {
        Ok(s) => s.cue(cfg, &c.page, &c.name).await,
        Err(e) => Err(e.to_string()),
    };
    sent.map_err(|e| format!("The cue didn't reach the lighting program: {e}"))
}

/// POST /api/lighting/cue-test {scene}: sends that look's cue now, with sending on or off. Nothing else changes.
async fn cue_test(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    use axum::response::IntoResponse;
    let (cfg, look) = with_engine(|e| (e.config().clone(), e.config().scenes.iter().find(|s| body["scene"] == s.id.as_str()).cloned()));
    let Some(look) = look else { return bad_request("That look isn't there any more.") };
    match send_cue(&app, &cfg, &look).await {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(e) => crate::util::error(axum::http::StatusCode::CONFLICT, "lights", e),
    }
}

/// The looks, for a linked PC's preparation (link/areas.rs).
pub(crate) fn scenes() -> Vec<Value> {
    with_engine(|e| {
        let cfg = e.config();
        cfg.scenes
            .iter()
            .filter_map(|s| {
                let mut v = serde_json::to_value(s).ok()?;
                // The lights the look names travel with it: another PC may not have them yet.
                let rig: Vec<&kairo_lighting::Fixture> = cfg.fixtures.iter().filter(|f| s.levels.iter().any(|l| l.fixture == f.id)).collect();
                v["rig"] = serde_json::to_value(rig).ok()?;
                Some(v)
            })
            .collect()
    })
}

/// Each look's name by its id.
pub(crate) fn scene_names() -> std::collections::HashMap<String, String> {
    with_engine(|e| e.config().scenes.iter().map(|s| (s.id.clone(), s.name.clone())).collect())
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
/// Lights the look names that this PC doesn't have (its `rig`) are added. The same kind of light on the same channels
/// is the same light, set up here under another id; any other light that shares a channel refuses the look.
pub(crate) async fn put_scene(app: &Shared, mut scene: Value) -> Result<(), String> {
    let rig: Vec<kairo_lighting::Fixture> = scene.as_object_mut().and_then(|o| o.remove("rig")).map_or(Ok(Vec::new()), serde_json::from_value).map_err(|_| "That look's lights aren't in a form Kairo understands.".to_string())?;
    let mut scene: kairo_lighting::Scene = serde_json::from_value(scene).map_err(|_| "That look isn't in a form Kairo understands.".to_string())?;
    // One at a time: each reads the whole setup and writes it back.
    static WRITING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _writing = WRITING.lock().await;
    let mut cfg = with_engine(|e| e.config().clone());
    for f in rig {
        if cfg.fixtures.iter().any(|have| have.id == f.id) {
            continue;
        }
        let same = cfg.fixtures.iter().find(|h| (h.universe, h.address, h.kind, &h.model) == (f.universe, f.address, f.kind, &f.model) && h.channel_count() == f.channel_count()).map(|h| h.id.clone());
        match same {
            Some(here) => scene.levels.iter_mut().filter(|l| l.fixture == f.id).for_each(|l| l.fixture = here.clone()),
            None => cfg.fixtures.push(f),
        }
    }
    match cfg.scenes.iter_mut().find(|s| s.id == scene.id) {
        Some(s) => *s = scene,
        None => cfg.scenes.push(scene),
    }
    cfg.validate()?;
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
    if on && f.rdm.is_none() && !app.link.lights_here() {
        return crate::util::error(axum::http::StatusCode::CONFLICT, "lights", "Another linked PC runs the lights. Blink it from there.");
    }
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
    if !["start", "stop", "tap"].contains(&action) {
        return bad_request("A chase can be started, stopped or tapped.");
    }
    let name = with_engine(|e| e.config().chases.iter().find(|c| c.id == id).map(|c| c.name.clone()));
    match elsewhere(&app, json!({ "kind": "chase", "id": id, "name": name, "action": action })) {
        Some(Err(e)) => crate::util::error(axum::http::StatusCode::CONFLICT, "lights", e),
        Some(Ok(())) => answer(&app).into_response(),
        None => match run_chase(&app, id, action).await {
            Ok(()) => answer(&app).into_response(),
            Err(e) => not_found(e),
        },
    }
}

async fn run_chase(app: &Shared, id: &str, action: &str) -> Result<(), String> {
    let Some(chase) = with_engine(|e| e.config().chases.iter().find(|c| c.id == id).cloned()) else { return Err("That chase isn't there any more.".into()) };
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
        _ => return Err("A chase can be started, stopped or tapped.".into()),
    };
    if let Some(s) = step.and_then(|i| chase.steps.get(i)) {
        call_look(app, &s.scene, Some(s.fade)).await?;
    }
    announce(app);
    Ok(())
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

async fn blackout(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    use axum::response::IntoResponse;
    let on = body.get("on").and_then(Value::as_bool).unwrap_or(true);
    match elsewhere(&app, json!({ "kind": "blackout", "on": on })) {
        Some(Err(e)) => return crate::util::error(axum::http::StatusCode::CONFLICT, "lights", e),
        Some(Ok(())) => {}
        None => set_blackout(&app, on),
    }
    answer(&app).into_response()
}

async fn master(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    use axum::response::IntoResponse;
    let level = body.get("level").and_then(Value::as_f64).unwrap_or(100.0);
    match elsewhere(&app, json!({ "kind": "master", "level": level })) {
        Some(Err(e)) => return crate::util::error(axum::http::StatusCode::CONFLICT, "lights", e),
        Some(Ok(())) => {}
        None => set_master(&app, level as f32 / 100.0),
    }
    answer(&app).into_response()
}

fn set_blackout(app: &Shared, on: bool) {
    with_engine(|e| e.set_blackout(on));
    mark_dirty();
    announce(app);
}

fn set_master(app: &Shared, level: f32) {
    with_engine(|e| e.set_master(level));
    mark_dirty();
    announce(app);
}

#[cfg(test)]
mod tests {
    use super::*;
    use kairo_lighting::{Effect, Fixture, FixtureKind, SceneLevel};

    fn cfg(protocol: Protocol, address: &str) -> Config {
        Config {
            enabled: true,
            protocol,
            address: address.into(),
            cue_port: 21600,
            fixtures: vec![Fixture { id: "wash".into(), name: "Wash".into(), kind: FixtureKind::Rgb, universe: 3, address: 1, group: String::new(), x: 0.5, y: 0.5, z: 0.7, profile: None, model: String::new(), placed: false, rdm: None }],
            scenes: vec![Scene { id: "a".into(), name: "A".into(), fade: 0.0, levels: vec![SceneLevel { fixture: "wash".into(), level: 100, color: "#0080ff".into(), color2: None, aim: None }], cue: None, desk: None, effect: Effect::default() }],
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

    #[test]
    fn with_a_desk_or_a_program_in_control_kairo_sends_no_levels() {
        for control in [Control::Desk, Control::Program] {
            let mut e = Engine::default();
            let mut c = cfg(Protocol::Artnet, "127.0.0.1");
            c.enabled = true;
            c.control = control;
            e.set_config(c);
            e.go("a", Some(0.0)).unwrap();
            assert!(outgoing(&e).is_empty(), "{control:?}");
        }
    }
}
