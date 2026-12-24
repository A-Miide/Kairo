//! The video switcher and PTZ cameras: the saved setup, what the pages are told, and the search for devices.
//!
//! `kairo-video-control` holds the connections and the rules (a camera is never left moving; a live one isn't moved
//! unless the call says so); the routes are in `routes_video_control.rs`. Kept in settings as `videoControl`, which
//! only these routes write, so it is always checked first. Nothing connects until it names a device.
//! docs/VIDEO_CONTROL.md.

use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

use kairo_video_control::discover::{self, Found, Kind};
use kairo_video_control::follow::{FindPeople, Size};
use kairo_video_control::{atem, CameraKind, CameraOrder, Control, Failure, Seen, Setup};
use mdns_sd::{ServiceDaemon, ServiceEvent};
use serde_json::{json, Map, Value};

use crate::Shared;

pub(crate) const SETTING: &str = "videoControl";
/// The pages are told of changes at most this often (a transition moves 30 times a second).
const TELL_EVERY: Duration = Duration::from_millis(100);
const SEARCH_FOR: Duration = Duration::from_secs(4);

/// The one switch: with `KAIRO_CAMERA_CONTROL=1` the pages show the camera controls, and cameras can follow a person.
/// Off for now, because no real camera has been tried (docs/CAMERA_FOLLOW.md).
fn switched_on() -> bool {
    std::env::var("KAIRO_CAMERA_CONTROL").as_deref() == Ok("1")
}

pub(crate) struct VideoControl {
    pub control: Control,
    pub shown: AtomicBool,
    /// What finds people in a picture; running only while a camera follows someone.
    pub finder: std::sync::Arc<std::sync::Mutex<Option<Box<dyn FindPeople>>>>,
    /// Pictures in a row the finder failed on.
    failures: AtomicU32,
    /// The camera a part of the service told to follow, until another part starts.
    by_part: std::sync::Mutex<Option<String>>,
    /// One change of the setup at a time, each saved before the next is made.
    pub changing: tokio::sync::Mutex<()>,
    pub searching: tokio::sync::Mutex<()>,
}

impl Default for VideoControl {
    fn default() -> Self {
        VideoControl {
            control: Control::default(),
            shown: AtomicBool::new(switched_on()),
            finder: Default::default(),
            failures: AtomicU32::new(0),
            by_part: Default::default(),
            changing: Default::default(),
            searching: Default::default(),
        }
    }
}

/// Connects what the saved setup names. A saved setup that no longer validates is left out, not used.
pub(crate) async fn load(app: &Shared) {
    // With the camera controls switched off nothing connects, even where a setup was saved: there would be no way to stop it.
    if !is_shown(app) {
        return;
    }
    let Some(v) = app.settings.get(SETTING).await else { return };
    match serde_json::from_value::<Setup>(v).map_err(|e| e.to_string()).and_then(|s| s.validate().map(|()| s)) {
        Ok(s) => app.video_control.control.configure(s),
        Err(e) => eprintln!("[Video control] The saved setup was not used: {e}"),
    }
}

/// Tells the pages what changed, for the life of the server. Sleeps until something does.
pub(crate) async fn run(app: Shared) {
    let mut changes = app.video_control.control.changes();
    let mut told = Value::Null;
    while changes.changed().await.is_ok() {
        let now = json!({ "type": "video-control", "status": app.video_control.control.status() });
        if now != told {
            app.hub.broadcast(now.clone());
            told = now;
        }
        // Only where a finder was started: with the camera controls off this costs nothing.
        let idle = app.video_control.finder.try_lock().is_ok_and(|f| f.is_some()) && !app.video_control.control.anyone_followed();
        if idle {
            let finder = app.video_control.finder.clone();
            // Taken out here, ended off this thread: it may be busy with a last picture.
            tokio::task::spawn_blocking(move || drop(crate::util::lock(&finder).take()));
        }
        tokio::time::sleep(TELL_EVERY).await;
    }
}

/// Saves the setup as it is now. The error is for the operator: it is in use, but not on disk.
pub(crate) async fn keep(app: &Shared) -> Result<(), String> {
    let setup = serde_json::to_value(app.video_control.control.setup()).map_err(|e| e.to_string())?;
    let (_, error) = app.settings.merge(Map::from_iter([(SETTING.to_string(), setup)])).await;
    error.map_or(Ok(()), |e| Err(format!("The camera setup couldn't be saved to disk ({e}). It applies until Kairo restarts.")))
}

pub(crate) fn is_shown(app: &Shared) -> bool {
    app.video_control.shown.load(Ordering::SeqCst)
}

/// Whether this computer can follow a person at all.
pub(crate) fn can_follow(app: &Shared) -> bool {
    is_shown(app) && crate::person_finder::program(app).is_some()
}

/// Asks a camera something. Following also needs the switch and something that finds people.
pub(crate) fn order(app: &Shared, id: &str, order: CameraOrder, allow_live: bool) -> Result<(), Failure> {
    if matches!(order, CameraOrder::Follow { .. }) {
        if !can_follow(app) {
            return Err(Failure::Invalid("Following a person isn't available on this computer yet.".into()));
        }
        app.video_control.failures.store(0, Ordering::SeqCst);
    }
    app.video_control.control.camera(id, order, allow_live)
}

/// A newer picture from a camera that follows someone: finds the people in it and moves the camera. `Ok(None)`: that
/// camera follows nobody. A finder that fails is started again; at the third failure in a row following ends.
pub(crate) async fn picture(app: &Shared, id: &str, jpeg: axum::body::Bytes) -> Result<Option<Seen>, String> {
    const TRIES: u32 = 3;
    let v = &app.video_control;
    if !v.control.is_following(id) {
        return Ok(None);
    }
    let (finder, exe) = (v.finder.clone(), crate::person_finder::program(app));
    let found = tokio::task::spawn_blocking(move || {
        let mut finder = crate::util::lock(&finder);
        if finder.is_none() {
            let exe = exe.ok_or("there is no person finder")?;
            *finder = Some(Box::new(crate::person_finder::Helper::start(&exe)?));
        }
        let found = finder.as_mut().expect("just started").find(&jpeg);
        if found.is_err() {
            *finder = None;
        }
        found
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|r| r);
    match found {
        Ok(people) => {
            v.failures.store(0, Ordering::SeqCst);
            Ok(v.control.seen(id, &people))
        }
        Err(why) if v.failures.fetch_add(1, Ordering::SeqCst) + 1 < TRIES => {
            eprintln!("[Video control] {why}; trying again");
            Ok(v.control.seen(id, &[]))
        }
        Err(why) => {
            crate::routes::write_debug_global("server:follow-failed", json!({ "why": why }));
            let _ = v.control.camera(id, CameraOrder::StopFollowing, true);
            Err("Kairo can't find people in the picture on this computer, so the camera stopped following.".into())
        }
    }
}

/// A part of the service starts (`Some`) or stops (`None`). One that names a camera has it follow the preacher: the person
/// kept with "This is the preacher", or whoever is nearest the middle. It may be live: the part said so beforehand. A
/// camera an earlier part set following stops, unless this part wants the same one.
pub(crate) fn part_started(app: &Shared, part: Option<&Value>) {
    if !is_shown(app) {
        return;
    }
    let follow = part.map(|p| &p["follow"]);
    let camera = follow.and_then(|f| f["camera"].as_str()).filter(|c| !c.is_empty()).map(str::to_string);
    let before = std::mem::replace(&mut *crate::util::lock(&app.video_control.by_part), camera.clone());
    if let Some(old) = before.filter(|b| Some(b) != camera.as_ref()) {
        let _ = app.video_control.control.camera(&old, CameraOrder::StopFollowing, true);
    }
    let Some(camera) = camera else { return };
    let size: Option<Size> = follow.and_then(|f| serde_json::from_value(f["size"].clone()).ok());
    if let Err(e) = order(app, &camera, CameraOrder::Follow { at: None, size, known: true }, true) {
        eprintln!("[Video control] The part's camera doesn't follow: {e}");
        app.hub.broadcast(json!({ "type": "cue-problem", "message": format!("The part's camera doesn't follow the preacher. {e}") }));
    }
}

/// What the page sent laid over what is saved: a part, or a field of a camera, that is left out stays as it was,
/// so a page that only edits names can't lose the shots. `null` clears a field.
pub(crate) fn merged(saved: &Setup, sent: &Value) -> Result<Setup, String> {
    const FORM: &str = "That camera setup isn't in a form Kairo understands.";
    let sent = sent.as_object().ok_or(FORM)?;
    let mut all = serde_json::to_value(saved).map_err(|e| e.to_string())?;
    if let Some(s) = sent.get("switcher") {
        all["switcher"] = s.clone();
    }
    if let Some(cameras) = sent.get("cameras") {
        let cameras = cameras.as_array().ok_or(FORM)?;
        let known = all["cameras"].as_array().cloned().unwrap_or_default();
        let lay = |c: &Value| {
            let Some(mut camera) = known.iter().find(|k| k["id"] == c["id"]).cloned() else { return c.clone() };
            let (Some(old), Some(new)) = (camera.as_object_mut(), c.as_object()) else { return c.clone() };
            // Another kind of camera answers on another port.
            if new.get("kind").is_some_and(|k| Some(k) != old.get("kind")) {
                old.remove("port");
            }
            old.extend(new.clone());
            old.retain(|_, v| !v.is_null());
            camera
        };
        all["cameras"] = cameras.iter().map(lay).collect();
    }
    let mut setup: Setup = serde_json::from_value(all).map_err(|_| FORM)?;
    setup.tidy(crate::util::uuid_v4);
    setup.validate()?;
    Ok(setup)
}

/// Looks for switchers and cameras on the networks this computer is on. Changes nothing.
pub(crate) async fn search() -> Vec<Found> {
    let own = if_addrs::get_if_addrs().unwrap_or_default();
    let own = own.into_iter().filter(|i| !i.is_loopback()).filter_map(|i| match i.ip() {
        IpAddr::V4(a) => Some(a),
        IpAddr::V6(_) => None,
    });
    let near = discover::neighbours(own);
    let (mut found, announced) = tokio::join!(discover::ask(&near, atem::PORT, CameraKind::Canon.default_port(), SEARCH_FOR), announced(SEARCH_FOR));
    // A device already recognised isn't listed again for its control page.
    let known: Vec<String> = found.iter().map(|f| f.host.clone()).collect();
    found.extend(announced.into_iter().filter(|a| !known.contains(&a.host)));
    found.sort();
    found.dedup();
    found.truncate(200);
    found
}

/// What announces itself on the network: NDI cameras (PTZOptics, BirdDog and most others), Blackmagic devices, and
/// anything with a web page.
async fn announced(wait: Duration) -> Vec<Found> {
    const KINDS: [(&str, Kind); 3] = [("_ndi._tcp.local.", Kind::NdiSource), ("_blackmagic._tcp.local.", Kind::BlackmagicDevice), ("_http._tcp.local.", Kind::WebPage)];
    let Ok(daemon) = ServiceDaemon::new() else { return Vec::new() };
    let mut looking = tokio::task::JoinSet::new();
    for (service, kind) in KINDS {
        let Ok(events) = daemon.browse(service) else { continue };
        looking.spawn(async move {
            let mut found = Vec::new();
            let listen = async {
                while let Ok(event) = events.recv_async().await {
                    let ServiceEvent::ServiceResolved(info) = event else { continue };
                    let name = info.get_fullname().strip_suffix(service).unwrap_or("").trim_end_matches('.').replace('\\', "");
                    let name: String = name.chars().filter(|c| !c.is_control()).take(60).collect();
                    if let Some(host) = info.get_addresses().iter().find_map(|a| on_network(*a)) {
                        found.push(Found { kind, host, name });
                    }
                }
            };
            let _ = tokio::time::timeout(wait, listen).await;
            found
        });
    }
    let mut all = Vec::new();
    while let Some(found) = looking.join_next().await {
        all.extend(found.unwrap_or_default());
    }
    let _ = daemon.shutdown();
    all
}

fn on_network(a: IpAddr) -> Option<String> {
    match a {
        IpAddr::V4(a) if a.is_private() => Some(a.to_string()),
        _ => None,
    }
}
