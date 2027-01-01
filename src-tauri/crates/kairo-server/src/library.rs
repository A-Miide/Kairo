//! The service's lists, each a JSON file in the app-data directory, as the
//! Node server kept them: songs, triggers (stage timers) and
//! service segments (Preservice, Worship, The Word…), each with its timer.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::detect::epoch_ms;
use crate::hub::Hub;

fn new_id() -> String {
    crate::util::uuid_v4()
}

/// A list's file; a damaged one is read from its backup, never taken as empty (util::read_store).
fn load(path: &PathBuf) -> Vec<Value> {
    crate::util::read_store(path, |b| serde_json::from_slice::<Value>(b).ok()?.as_array().cloned()).unwrap_or_default()
}

fn save(path: &PathBuf, items: &[Value]) {
    if let Ok(b) = serde_json::to_vec_pretty(items) {
        if let Err(e) = crate::util::write_atomic(path, &b) {
            eprintln!("[Library] Save failed ({}): {e}", path.display());
        }
    }
}

// ── Songs ───────────────────────────────────────────────────────────────────

pub const SONG_CATEGORIES: [&str; 3] = ["worship", "praise", "hymn"];

pub struct Songs {
    path: PathBuf,
    items: Mutex<Vec<Value>>,
}

fn category(v: &Value) -> Value {
    v.as_str().filter(|c| SONG_CATEGORIES.contains(c)).map_or(Value::Null, |c| json!(c))
}

impl Songs {
    pub fn open(app_data: &std::path::Path) -> Songs {
        let path = app_data.join("songs").join("songs.json");
        Songs { items: Mutex::new(load(&path)), path }
    }

    pub fn list(&self) -> Vec<Value> {
        crate::util::lock(&self.items).clone()
    }

    pub fn add(&self, r: &Value) -> Value {
        let mut song = json!({
            "id": new_id(),
            "title": r["title"].as_str().filter(|t| !t.is_empty()).unwrap_or("Untitled"),
            "author": r["author"].as_str().unwrap_or(""),
            "year": if r["year"].is_null() || r["year"] == "" { Value::Null } else { r["year"].clone() },
            "themeId": if r["themeId"].is_null() || r["themeId"] == "" { Value::Null } else { r["themeId"].clone() },
            "category": category(&r["category"]),
            "blocks": if r["blocks"].is_array() { r["blocks"].clone() } else { json!([]) },
        });
        // A copyright line, when one was given (an assistant adding a song, mcp.rs).
        if let Some(c) = r["copyright"].as_str().map(str::trim).filter(|c| !c.is_empty()) {
            song["copyright"] = json!(c);
        }
        // The CCLI song number, kept for the usage report (Settings → Integrations).
        if let Some(c) = r["ccli"].as_str().map(str::trim).filter(|c| !c.is_empty()) {
            song["ccli"] = json!(c);
        }
        let mut items = crate::util::lock(&self.items);
        items.push(song.clone());
        save(&self.path, &items);
        song
    }

    pub fn update(&self, id: &str, r: &Value) -> Option<Value> {
        let mut items = crate::util::lock(&self.items);
        let song = items.iter_mut().find(|s| s["id"] == id)?;
        for k in ["title", "author", "year", "themeId", "blocks", "copyright", "ccli"] {
            if let Some(v) = r.get(k) {
                song[k] = v.clone();
            }
        }
        if let Some(c) = r.get("category") {
            song["category"] = category(c);
        }
        let out = song.clone();
        save(&self.path, &items);
        Some(out)
    }

    pub fn remove(&self, id: &str) -> bool {
        let mut items = crate::util::lock(&self.items);
        let before = items.len();
        items.retain(|s| s["id"] != id);
        save(&self.path, &items);
        items.len() != before
    }
}

// ── Triggers ────────────────────────────────────────────────────────────────

pub struct Triggers {
    path: PathBuf,
    items: Mutex<Vec<Value>>,
    active: Mutex<HashMap<String, tokio::task::JoinHandle<()>>>,
    hub: Arc<Hub>,
    /// Milliseconds added to a running timer's end ("Add 5 min"), by trigger id.
    extra: Arc<Mutex<HashMap<String, i64>>>,
}

/// The next "HH:MM" after `now`, as epoch milliseconds (clock.rs `next_at`).
fn end_at_time(hhmm: &str, now: u64) -> Option<u64> {
    let (h, m) = hhmm.split_once(':')?;
    if h.len() != 2 || m.len() != 2 {
        return None;
    }
    let (h, m): (u32, u32) = (h.parse().ok()?, m.parse().ok()?);
    if h > 23 || m > 59 {
        return None;
    }
    crate::clock::next_at(h, m, now)
}

fn end_at(t: &Value, now: u64) -> Option<u64> {
    if t["params"]["mode"] == "duration" {
        let sec = t["params"]["durationSec"].as_f64().or_else(|| t["params"]["durationSec"].as_str().and_then(|s| s.parse().ok())).unwrap_or(0.0);
        return (sec > 0.0).then(|| now + (sec * 1000.0) as u64);
    }
    end_at_time(t["params"]["endAtTime"].as_str().unwrap_or(""), now)
}

pub fn trigger_types() -> Value {
    json!([
        { "id": "stage-timer", "label": "Stage Timer", "paramsSchema": {
            "mode": { "type": "string", "label": "Mode (endAt/duration)", "default": "endAt" },
            "endAtTime": { "type": "time", "label": "Ends at", "default": "" },
            "durationSec": { "type": "number", "label": "Duration (seconds)", "default": 0 },
        } },
    ])
}

impl Triggers {
    pub fn open(app_data: &std::path::Path, hub: Arc<Hub>) -> Triggers {
        let path = app_data.join("triggers").join("triggers.json");
        Triggers { items: Mutex::new(load(&path)), path, active: Mutex::new(HashMap::new()), extra: Arc::new(Mutex::new(HashMap::new())), hub }
    }

    pub fn list(&self) -> Vec<Value> {
        crate::util::lock(&self.items).clone()
    }

    pub fn is_active(&self, id: &str) -> bool {
        crate::util::lock(&self.active).contains_key(id)
    }

    pub fn add(&self, r: &Value) -> Value {
        let type_label = match r["typeId"].as_str() {
            Some("stage-timer") => "Stage Timer",
            _ => "Trigger",
        };
        let t = json!({
            "id": new_id(),
            "typeId": r["typeId"],
            "label": r["label"].as_str().filter(|l| !l.is_empty()).unwrap_or(type_label),
            "params": if r["params"].is_object() { r["params"].clone() } else { json!({}) },
            "lastFiredAt": null,
        });
        let mut items = crate::util::lock(&self.items);
        items.push(t.clone());
        save(&self.path, &items);
        t
    }

    pub fn update(&self, id: &str, r: &Value) -> Option<Value> {
        let mut items = crate::util::lock(&self.items);
        let t = items.iter_mut().find(|t| t["id"] == id)?;
        if let Some(l) = r.get("label") {
            t["label"] = l.clone();
        }
        if let Some(Value::Object(p)) = r.get("params") {
            let mut merged = t["params"].as_object().cloned().unwrap_or_default();
            for (k, v) in p {
                merged.insert(k.clone(), v.clone());
            }
            t["params"] = Value::Object(merged);
        }
        let out = t.clone();
        save(&self.path, &items);
        Some(out)
    }

    /// More time for a running timer: its end moves out by `ms` and the next tick says so. False when it isn't running.
    pub fn extend(&self, id: &str, ms: i64) -> bool {
        if !self.is_active(id) {
            return false;
        }
        *crate::util::lock(&self.extra).entry(id.to_string()).or_insert(0) += ms;
        true
    }

    /// Ends the countdown without telling anyone: for one that starts again at once. True when it was running.
    fn halt(&self, id: &str) -> bool {
        crate::util::lock(&self.extra).remove(id);
        let running = crate::util::lock(&self.active).remove(id);
        if let Some(h) = &running {
            h.abort();
        }
        running.is_some()
    }

    /// Ends the countdown and says so. One that wasn't running says nothing: the notice takes the timer off the screens, and
    /// another may be on them.
    pub fn stop(&self, id: &str) {
        if !self.halt(id) {
            return;
        }
        if let Some(t) = crate::util::lock(&self.items).iter().find(|t| t["id"] == id) {
            self.hub.broadcast(json!({ "type": "action", "actionId": t["typeId"], "target": "viewer", "triggerId": id, "payload": { "cleared": true } }));
        }
    }

    pub fn remove(&self, id: &str) -> bool {
        self.stop(id);
        let mut items = crate::util::lock(&self.items);
        let before = items.len();
        items.retain(|t| t["id"] != id);
        save(&self.path, &items);
        items.len() != before
    }

    pub fn fire(&self, id: &str) -> Value {
        let Some(t) = crate::util::lock(&self.items).iter().find(|t| t["id"] == id).cloned() else { return json!({ "error": "No such trigger" }) };
        let kind = t["typeId"].as_str().unwrap_or("").to_string();
        if kind != "stage-timer" {
            return json!({ "error": format!("Unknown trigger type \"{kind}\"") });
        }
        if t["params"]["mode"] == "duration" {
            if end_at(&t, epoch_ms()).is_none() {
                return json!({ "error": "Enter a duration" });
            }
        } else {
            let now = epoch_ms();
            match end_at(&t, now) {
                None => return json!({ "error": "Enter an end time" }),
                Some(at) if at <= now => return json!({ "error": "That time has already passed today — pick a later time" }),
                _ => {}
            }
        }
        self.halt(id); // re-firing replaces the running one; a stop notice here would have every window mark the new one done
        let fired = {
            let mut items = crate::util::lock(&self.items);
            // Deleted between the check above and here: nothing to fire.
            let Some(t) = items.iter_mut().find(|t| t["id"] == id) else { return json!({ "error": "No such trigger" }) };
            t["lastFiredAt"] = json!(epoch_ms());
            let out = t.clone();
            save(&self.path, &items);
            out
        };
        let hub = self.hub.clone();
        let (tid, label) = (id.to_string(), fired["label"].clone());
        hub.timer_started();
        let now = epoch_ms();
        let end = end_at(&fired, now).unwrap_or(now);
        let total = end as i64 - now as i64;
        let style = fired["params"]["style"].clone();
        let extra = self.extra.clone();
        let handle = tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(1));
            loop {
                tick.tick().await;
                let more = crate::util::lock(&extra).get(&tid).copied().unwrap_or(0);
                let remaining = end as i64 + more - epoch_ms() as i64;
                hub.broadcast(json!({ "type": "action", "actionId": "stage-timer", "target": "viewer", "triggerId": tid,
                    "payload": { "remainingMs": remaining, "label": label, "style": style, "totalMs": total + more } }));
            }
        });
        // Started twice at once: the other one ends, or nothing could stop it.
        if let Some(twin) = crate::util::lock(&self.active).insert(id.to_string(), handle) {
            twin.abort();
        }
        json!({ "ok": true, "trigger": fired })
    }
}

// ── Segments ────────────────────────────────────────────────────────────────

const DEFAULT_SEGMENTS: [&str; 6] = ["Preservice", "Prayer", "Worship", "The Word", "Testimony", "Ministration"];
const PRESERVICE_2: &str = "Preservice 2";
const PACK: &str = include_str!("../data/announcement_pack.json");

/// Kairo opened this long after the last part started or ended: that service is over.
const SERVICE_OVER_MS: u64 = 6 * 60 * 60 * 1000;

/// When a part ran, and the time added to it: gone when it goes back to waiting.
fn forget_run(s: &mut Value) {
    if let Some(o) = s.as_object_mut() {
        o.remove("startedAt");
        o.remove("endedAt");
        o.remove("extendedSec");
    }
}

fn is_preservice(name: &str) -> bool {
    let n = name.trim().to_lowercase().replace(' ', "");
    n == "preservice" || n == "pre-service"
}

/// A design from the announcement pack (scenes and pace).
fn design(key: &str) -> Map<String, Value> {
    let pack: Value = serde_json::from_str(PACK).expect("bundled announcement pack");
    let mut m = Map::new();
    m.insert("scenes".into(), pack[key].clone());
    m.insert("scenePace".into(), pack["pace"].clone());
    m
}

pub struct Segments {
    path: PathBuf,
    items: Mutex<Vec<Value>>,
    triggers: Arc<Triggers>,
    pub styles: TimerStyles,
}

/// Saved looks for a timer: the slides (scenes), their pace, and the design under them. Anything edited can be saved as
/// another and applied to any timer.
/// (id, name, key in the announcement pack) of the ones Kairo ships: Shapes and Lines (the way into a service in eleven
/// slides, the time set in the picture).
const BUILT_IN_TEMPLATES: [(&str, &str, &str); 2] = [
    ("builtin-shapes", "Shapes", "shapes"),
    ("builtin-lines", "Lines", "lines"),
];

/// The slides about what is on this week, in every template. Their events are examples for the church to change.
const EXAMPLE_EVENTS: [&str; 4] = ["this-week", "daily-prayer", "midweek", "fellowship"];

/// What a Preservice timer starts with: a built-in template (Shapes, unless `template` is the other) without its example
/// events, so no made-up time reaches a screen by itself.
fn preservice_design(template: &Value) -> Map<String, Value> {
    let (id, _, key) = BUILT_IN_TEMPLATES.iter().find(|t| template == t.0).unwrap_or(&BUILT_IN_TEMPLATES[0]);
    let mut m = design(key);
    if let Some(slides) = m["scenes"].as_array_mut() {
        slides.retain(|s| !EXAMPLE_EVENTS.iter().any(|e| s["id"] == format!("{key}-{e}")));
    }
    m.insert("templateId".into(), json!(id));
    m.insert("loopSeeded".into(), json!(true));
    m
}

/// Every design Kairo has shipped for a timer. A design that is replaced moves from the announcement pack to
/// data/retired_timer_designs.json, named with the version it came in, so timers still on it are known.
struct Shipped {
    todays: Vec<Value>,
    retired: Vec<Value>,
}

static SHIPPED: LazyLock<Shipped> = LazyLock::new(|| {
    let old: Map<String, Value> = serde_json::from_str(include_str!("../data/retired_timer_designs.json")).expect("bundled retired timer designs");
    let mut todays: Vec<Value> = BUILT_IN_TEMPLATES.iter().map(|(_, _, key)| Value::Object(design(key))).collect();
    todays.extend(BUILT_IN_TEMPLATES.iter().map(|(id, _, _)| Value::Object(preservice_design(&json!(id)))));
    Shipped { todays, retired: old.into_iter().map(|(_, scenes)| json!({ "scenes": scenes })).collect() }
});

impl Shipped {
    fn designs(&self) -> impl Iterator<Item = &Value> {
        self.todays.iter().chain(&self.retired)
    }

    fn slides(&self) -> impl Iterator<Item = &Value> {
        self.designs().flat_map(|d| list(&d["scenes"]))
    }

    /// Nothing on this slide is the church's. Choosing a template on a timer that had slides mixed the two: from 4.9.2 the
    /// new slide with the old one's words, before that (`restyled`) the new pictures with the old slide's text.
    fn made(&self, slide: &Value) -> bool {
        let layers = list(&slide["layers"]);
        let words = |l: &Value| self.slides().flat_map(|s| list(&s["layers"])).any(|x| x["name"] == l["name"] && x["customText"] == l["customText"]);
        slide.get("canvasSize").is_none()
            && layers.iter().filter(|l| is_text(l)).all(words)
            && self.slides().any(|s| {
                let pictures = |of: &[Value]| of.iter().filter(|l| !is_text(l)).cloned().collect::<Vec<_>>();
                self.fits(layers, list(&s["layers"]))
                    || self.fits(&pictures(layers), &pictures(list(&s["layers"])))
                        && self.slides().filter(|from| from["name"] == slide["name"]).any(|from| self.fits(layers, &restyled(from, s)))
            })
            && self.slides().any(|s| s["name"] == slide["name"] && same(&s["durationSec"], &slide["durationSec"]))
    }

    /// `layers` are `design`'s, whatever their words. A drawing that stood in for the church's photo in an older design was
    /// carried along from template to template, so an extra one is Kairo's too.
    fn fits(&self, layers: &[Value], design: &[Value]) -> bool {
        let mut left = design.iter().peekable();
        layers.iter().all(|l| {
            let stand_in = || l["type"] == "image" && l["src"].as_str().is_some_and(|s| s.starts_with("data:")) && self.slides().flat_map(|s| list(&s["layers"])).any(|x| same(x, l));
            left.next_if(|d| same_layer(l, d)).is_some() || stand_in()
        }) && left.next().is_none()
    }
}

fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn is_text(layer: &Value) -> bool {
    layer["type"] == "text"
}

/// Equal, with whole numbers the same however they are written (1 or 1.0: the page saves its own way).
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64().zip(y.as_f64()).is_some_and(|(x, y)| (x - y).abs() < 1e-9),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w))),
        _ => a == b,
    }
}

fn same_layer(a: &Value, b: &Value) -> bool {
    let (Some(x), Some(y)) = (a.as_object(), b.as_object()) else { return false };
    x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| k == "customText" || same(v, w)))
}

/// `slide` as 4.6 to 4.9.1 gave it the template slide `to`: its pictures, then `slide`'s text in `to`'s colours and faces.
fn restyled(slide: &Value, to: &Value) -> Vec<Value> {
    let (text, mut layers): (Vec<Value>, Vec<Value>) = list(&to["layers"]).iter().cloned().partition(is_text);
    for l in list(&slide["layers"]).iter().filter(|l| is_text(l)) {
        let mut l = l.clone();
        let like = text.iter().find(|t| t["binding"] == l["binding"] && t["name"] == l["name"])
            .or_else(|| text.iter().find(|t| t["binding"] == l["binding"])).or(text.first());
        if let Some(t) = like {
            for k in ["color", "shadow"] {
                l[k] = t[k].clone();
            }
            for k in ["family", "weight"] {
                l["font"][k] = t["font"][k].clone();
            }
        }
        layers.push(l);
    }
    layers
}

/// A timer or template on a design Kairo has replaced, with nothing in it changed by the church: choosing templates is the
/// only thing that was ever done to it.
fn is_retired(v: &Value) -> bool {
    let restyled = v["slideStyles"].as_object().is_some_and(|m| !m.is_empty());
    let (slides, names) = (list(&v["scenes"]), scene_names(v));
    let is_todays = |s: &Value| {
        let mut slides = SHIPPED.todays.iter().flat_map(|d| list(&d["scenes"]));
        slides.any(|t| t["name"] == s["name"] && SHIPPED.fits(list(&s["layers"]), list(&t["layers"])))
    };
    !restyled && !slides.is_empty() && SHIPPED.designs().any(|d| scene_names(d) == names)
        && !slides.iter().all(is_todays) && slides.iter().all(|s| SHIPPED.made(s))
}

/// The names of a timer's slides, in order.
fn scene_names(v: &Value) -> Vec<String> {
    v["scenes"].as_array().into_iter().flatten().map(|s| s["name"].as_str().unwrap_or("").to_string()).collect()
}

pub struct TimerStyles {
    path: PathBuf,
    items: Mutex<Vec<Value>>,
}

impl TimerStyles {
    pub fn open(app_data: &std::path::Path) -> TimerStyles {
        let path = app_data.join("segments").join("timer_styles.json");
        let mut items = load(&path);
        // The built-in templates are Kairo's own: a version that ships replaces an older copy, and one it no longer ships goes.
        let before = items.len();
        // So does a stock "Preservice 2" that an earlier version had put among the church's own.
        items.retain(|s| {
            let shipped = s["builtIn"] != true || BUILT_IN_TEMPLATES.iter().any(|(id, _, _)| s["id"] == *id);
            shipped && !(s["name"] == PRESERVICE_2 && is_retired(s))
        });
        let mut changed = items.len() != before;
        for (id, name, key) in BUILT_IN_TEMPLATES {
            let mut style = Value::Object(design(key));
            style["id"] = json!(id);
            style["name"] = json!(name);
            style["builtIn"] = json!(true);
            match items.iter_mut().find(|s| s["id"] == id) {
                Some(have) if *have == style => {}
                Some(have) => {
                    *have = style;
                    changed = true;
                }
                None => {
                    items.push(style);
                    changed = true;
                }
            }
        }
        if changed {
            save(&path, &items);
        }
        TimerStyles { path, items: Mutex::new(items) }
    }

    pub fn list(&self) -> Vec<Value> {
        crate::util::lock(&self.items).clone()
    }

    /// Saves `from` (a segment, or any value with scenes / scenePace / themeId / slideStyles) as a style called `name`.
    pub fn add(&self, name: &str, from: &Value) -> Value {
        let style = json!({
            "id": new_id(), "name": name,
            "scenes": from["scenes"].clone(), "scenePace": from["scenePace"].clone(),
            "themeId": from["themeId"].clone(), "slideStyles": if from["slideStyles"].is_object() { from["slideStyles"].clone() } else { json!({}) },
        });
        let mut items = crate::util::lock(&self.items);
        items.push(style.clone());
        save(&self.path, &items);
        style
    }

    pub fn get(&self, id: &str) -> Option<Value> {
        crate::util::lock(&self.items).iter().find(|s| s["id"] == id).cloned()
    }

    /// The built-in styles stay; any other can be removed.
    pub fn remove(&self, id: &str) -> bool {
        let mut items = crate::util::lock(&self.items);
        let before = items.len();
        items.retain(|s| !(s["id"] == id && s["builtIn"] != true));
        save(&self.path, &items);
        items.len() != before
    }
}

impl Segments {
    pub fn open(app_data: &std::path::Path, triggers: Arc<Triggers>) -> Segments {
        let path = app_data.join("segments").join("segments.json");
        let mut items = load(&path);
        for s in items.iter_mut() {
            for (k, d) in [("themeId", Value::Null), ("slideStyles", json!({})), ("scenes", json!([])), ("scenePace", Value::Null)] {
                if s.get(k).is_none() {
                    s[k] = d;
                }
            }
        }
        let me = Segments { path, items: Mutex::new(items), triggers, styles: TimerStyles::open(app_data) };
        me.seed();
        me
    }

    fn seed(&self) {
        let is_second = |s: &Value| s["name"].as_str().unwrap_or("").trim().eq_ignore_ascii_case(PRESERVICE_2) && s["status"] != "live";
        let mut changed = false;
        {
            let mut items = crate::util::lock(&self.items);
            // A segment live when the app last closed isn't running now.
            for s in items.iter_mut() {
                if s["status"] == "live" && !self.triggers.is_active(s["triggerId"].as_str().unwrap_or("")) {
                    s["status"] = json!("pending");
                    changed = true;
                }
            }
            // Nor is an earlier service: its parts are ready for this one. A restart in the middle of a service keeps what is done.
            let last = items.iter().flat_map(|s| [s["startedAt"].as_u64(), s["endedAt"].as_u64()]).flatten().max();
            if last.is_some_and(|at| epoch_ms().saturating_sub(at) > SERVICE_OVER_MS) && !items.iter().any(|s| s["status"] == "live") {
                for s in items.iter_mut().filter(|s| s["status"] == "done") {
                    s["status"] = json!("pending");
                    forget_run(s);
                    changed = true;
                }
            }
            // A timer on a design Kairo has replaced takes today's, at its own pace. One the church changed in any way, or
            // saved as a template of its own, is theirs.
            let own_template = |s: &Value| s["templateId"].as_str().and_then(|id| self.styles.get(id)).is_some_and(|t| t["builtIn"] != true);
            for s in items.iter_mut().filter(|s| !is_second(s)) {
                let empty = list(&s["scenes"]).is_empty() && s["themeId"].is_null();
                let as_it_came = is_retired(s) && !own_template(s);
                if as_it_came || (is_preservice(s["name"].as_str().unwrap_or("")) && s["loopSeeded"] != true && empty) {
                    for (k, v) in preservice_design(&s["templateId"]) {
                        if k != "scenePace" || s["scenePace"].is_null() {
                            s[k.as_str()] = v;
                        }
                    }
                    changed = true;
                }
            }
        }
        // "Preservice 2" is a style of the one Preservice timer now. An existing card that isn't running becomes a saved
        // style (so nothing the church edited is lost) and leaves the list.
        let second = crate::util::lock(&self.items).iter()
            .find(|s| is_second(s)).cloned();
        if let Some(sec) = second {
            // Kept as a template only when it isn't one we already have (a church that edited it, not the stock one).
            if !is_retired(&sec) && !self.styles.list().iter().any(|t| same(&t["scenes"], &sec["scenes"])) {
                self.styles.add("Preservice 2", &sec);
            }
            self.triggers.remove(sec["triggerId"].as_str().unwrap_or(""));
            let mut items = crate::util::lock(&self.items);
            items.retain(|x| x["id"] != sec["id"]);
            for (i, seg) in items.iter_mut().enumerate() {
                seg["order"] = json!(i);
            }
            changed = true;
        }
        if changed {
            save(&self.path, &crate::util::lock(&self.items));
        }
        if crate::util::lock(&self.items).is_empty() {
            for name in DEFAULT_SEGMENTS {
                let mut opts = Map::new();
                if is_preservice(name) {
                    opts = preservice_design(&Value::Null);
                }
                self.add(name, &Value::Object(opts));
            }
        }
    }

    fn with_trigger(&self, s: &Value) -> Value {
        let mut out = s.clone();
        out["trigger"] = self.triggers.list().into_iter().find(|t| t["id"] == s["triggerId"]).unwrap_or(Value::Null);
        out
    }

    pub fn add(&self, name: &str, opts: &Value) -> Value {
        let trigger = self.triggers.add(&json!({ "typeId": "stage-timer", "label": name }));
        let mut items = crate::util::lock(&self.items);
        let or = |k: &str, d: Value| if opts[k].is_null() { d } else { opts[k].clone() };
        // A segment made for a linked PC's change keeps the id the other PC knows it by (link/areas.rs).
        let id = opts["id"].as_str().filter(|i| !i.is_empty()).map_or_else(new_id, str::to_string);
        let mut seg = json!({
            "id": id, "name": name, "order": items.len(), "triggerId": trigger["id"], "status": "pending",
            "themeId": or("themeId", Value::Null), "slideStyles": or("slideStyles", json!({})),
            "scenes": or("scenes", json!([])), "scenePace": or("scenePace", Value::Null),
        });
        if opts["templateId"].is_string() {
            seg["templateId"] = opts["templateId"].clone();
        }
        for flag in ["loopSeeded", "preservice2Seeded"] {
            if opts[flag] == true {
                seg[flag] = json!(true);
            }
        }
        items.push(seg.clone());
        save(&self.path, &items);
        drop(items);
        self.with_trigger(&seg)
    }

    pub fn list(&self) -> Vec<Value> {
        let mut items = crate::util::lock(&self.items).clone();
        items.sort_by_key(|s| s["order"].as_i64().unwrap_or(0));
        items.iter().map(|s| self.with_trigger(s)).collect()
    }

    /// One segment, with its timer. (`start_segment` reads its look from it.)
    pub fn get(&self, id: &str) -> Option<Value> {
        let seg = crate::util::lock(&self.items).iter().find(|s| s["id"] == id).cloned()?;
        Some(self.with_trigger(&seg))
    }

    pub fn update(&self, id: &str, r: &Value) -> Option<Value> {
        let mut items = crate::util::lock(&self.items);
        let s = items.iter_mut().find(|s| s["id"] == id)?;
        let trigger_id = s["triggerId"].as_str().unwrap_or("").to_string();
        if let Some(n) = r.get("name") {
            s["name"] = n.clone();
            self.triggers.update(&trigger_id, &json!({ "label": n }));
        }
        if let Some(p) = r.get("params") {
            self.triggers.update(&trigger_id, &json!({ "params": p }));
        }
        for k in ["themeId", "slideStyles", "scenes", "scenePace", "fixedAt", "included", "templateId", "light", "column", "follow", "who"] {
            if let Some(v) = r.get(k) {
                s[k] = v.clone();
            }
        }
        let out = s.clone();
        save(&self.path, &items);
        drop(items);
        Some(self.with_trigger(&out))
    }

    pub fn remove(&self, id: &str) -> bool {
        let mut items = crate::util::lock(&self.items);
        let Some(s) = items.iter().find(|s| s["id"] == id).cloned() else { return false };
        self.triggers.remove(s["triggerId"].as_str().unwrap_or(""));
        items.retain(|x| x["id"] != id);
        for (i, seg) in items.iter_mut().enumerate() {
            seg["order"] = json!(i);
        }
        save(&self.path, &items);
        true
    }

    pub fn reorder(&self, ids: &[Value]) -> Vec<Value> {
        {
            let mut items = crate::util::lock(&self.items);
            for (i, id) in ids.iter().enumerate() {
                if let Some(s) = items.iter_mut().find(|s| s["id"] == *id) {
                    s["order"] = json!(i);
                }
            }
            save(&self.path, &items);
        }
        self.list()
    }

    pub fn start(&self, id: &str, end_at_time: Option<&Value>) -> Value {
        let (trigger_id, was_live) = {
            let items = crate::util::lock(&self.items);
            let Some(s) = items.iter().find(|s| s["id"] == id) else { return json!({ "error": "No such segment" }) };
            let was = items.iter().find(|x| x["status"] == "live" && x["id"] != id).map(|x| (x["id"].clone(), x["triggerId"].as_str().unwrap_or("").to_string()));
            (s["triggerId"].as_str().unwrap_or("").to_string(), was)
        };
        if let Some(e) = end_at_time {
            self.triggers.update(&trigger_id, &json!({ "params": { "endAtTime": e } }));
        }
        let result = self.triggers.fire(&trigger_id);
        if result.get("error").is_some() {
            return result;
        }
        if let Some((_, t)) = &was_live {
            self.triggers.stop(t);
        }
        let out = {
            let mut items = crate::util::lock(&self.items);
            if let Some((wid, _)) = &was_live {
                if let Some(w) = items.iter_mut().find(|x| x["id"] == *wid) {
                    w["status"] = json!("done");
                    w["endedAt"] = json!(epoch_ms());
                }
            }
            let s = items.iter_mut().find(|s| s["id"] == id).expect("found above");
            s["status"] = json!("live");
            s["startedAt"] = json!(epoch_ms());
            if let Some(o) = s.as_object_mut() {
                o.remove("endedAt");
                o.remove("extendedSec");
            }
            let out = s.clone();
            save(&self.path, &items);
            out
        };
        json!({ "ok": true, "segment": self.with_trigger(&out) })
    }

    fn set_status(&self, id: &str, status: &str) -> Value {
        let trigger_id = {
            let items = crate::util::lock(&self.items);
            let Some(s) = items.iter().find(|s| s["id"] == id) else { return json!({ "error": "No such segment" }) };
            s["triggerId"].as_str().unwrap_or("").to_string()
        };
        self.triggers.stop(&trigger_id);
        let out = {
            let mut items = crate::util::lock(&self.items);
            let s = items.iter_mut().find(|s| s["id"] == id).expect("found above");
            s["status"] = json!(status);
            // How long it really ran: kept when it is marked done, forgotten when it goes back to waiting.
            if status == "done" {
                s["endedAt"] = json!(epoch_ms());
            } else {
                forget_run(s);
            }
            let out = s.clone();
            save(&self.path, &items);
            out
        };
        json!({ "ok": true, "segment": self.with_trigger(&out) })
    }

    /// Gives a segment a saved style's slides, pace and design (its length, name and times stay).
    pub fn apply_style(&self, id: &str, style_id: &str) -> Value {
        let Some(style) = self.styles.get(style_id) else { return json!({ "error": "No such style" }) };
        let out = {
            let mut items = crate::util::lock(&self.items);
            let Some(s) = items.iter_mut().find(|s| s["id"] == id) else { return json!({ "error": "No such segment" }) };
            for k in ["scenes", "scenePace", "themeId", "slideStyles"] {
                s[k] = if style[k].is_null() && k == "slideStyles" { json!({}) } else { style[k].clone() };
            }
            s["templateId"] = json!(style_id);
            let out = s.clone();
            save(&self.path, &items);
            out
        };
        json!({ "ok": true, "segment": self.with_trigger(&out) })
    }

    /// "Add 5 min": the live segment gets `seconds` more (or fewer, negative), on screen at the next tick.
    pub fn extend(&self, id: &str, seconds: i64) -> Value {
        let trigger_id = {
            let items = crate::util::lock(&self.items);
            let Some(s) = items.iter().find(|s| s["id"] == id) else { return json!({ "error": "No such segment" }) };
            if s["status"] != "live" {
                return json!({ "error": "That segment isn't running" });
            }
            s["triggerId"].as_str().unwrap_or("").to_string()
        };
        if !self.triggers.extend(&trigger_id, seconds * 1000) {
            return json!({ "error": "That segment isn't running" });
        }
        let out = {
            let mut items = crate::util::lock(&self.items);
            let s = items.iter_mut().find(|s| s["id"] == id).expect("found above");
            let so_far = s["extendedSec"].as_i64().unwrap_or(0);
            s["extendedSec"] = json!(so_far + seconds);
            let out = s.clone();
            save(&self.path, &items);
            out
        };
        json!({ "ok": true, "segment": self.with_trigger(&out) })
    }

    pub fn stop(&self, id: &str, mark_done: bool) -> Value {
        self.set_status(id, if mark_done { "done" } else { "pending" })
    }

    pub fn reset(&self, id: &str) -> Value {
        self.set_status(id, "pending")
    }

    pub fn has_live(&self) -> bool {
        crate::util::lock(&self.items).iter().any(|s| s["status"] == "live")
    }

    /// The part a countdown belongs to, while it runs.
    pub fn live_with(&self, trigger_id: &str) -> Option<String> {
        crate::util::lock(&self.items).iter().find(|s| s["status"] == "live" && s["triggerId"] == trigger_id).and_then(|s| s["id"].as_str().map(str::to_string))
    }
}

#[cfg(test)]
mod template_tests {
    use super::*;

    fn old_designs() -> Map<String, Value> {
        serde_json::from_str(include_str!("../data/retired_timer_designs.json")).unwrap()
    }

    fn old_design(name: &str) -> Value {
        old_designs()[name].clone()
    }

    /// Timers as the releases named left them when one of their templates was chosen on an older design.
    fn mixes() -> Map<String, Value> {
        serde_json::from_str(include_str!("../tests/data/mixed_timer_designs.json")).unwrap()
    }

    /// An install with these timers and templates in it.
    fn install(timers: &[Value], templates: &[Value]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kairo-timers-{}", new_id()));
        std::fs::create_dir_all(dir.join("segments")).unwrap();
        std::fs::write(dir.join("segments").join("segments.json"), json!(timers).to_string()).unwrap();
        std::fs::write(dir.join("segments").join("timer_styles.json"), json!(templates).to_string()).unwrap();
        dir
    }

    fn open(dir: &std::path::Path) -> Segments {
        Segments::open(dir, Arc::new(Triggers::open(dir, Arc::new(Hub::new()))))
    }

    fn timer(id: &str, scenes: Value) -> Value {
        json!({ "id": id, "name": "Preservice", "order": 0, "loopSeeded": true, "status": "pending", "themeId": null, "slideStyles": {},
            "scenes": scenes, "scenePace": design("shapes")["scenePace"] })
    }

    fn template_names(s: &Segments) -> Vec<String> {
        s.styles.list().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect()
    }

    #[test]
    fn every_design_kairo_replaced_is_known_and_todays_are_not() {
        for (name, scenes) in old_designs().into_iter().chain(mixes()) {
            assert!(is_retired(&json!({ "scenes": scenes })), "{name}");
        }
        for d in &SHIPPED.todays {
            assert!(!is_retired(d), "{:?}", scene_names(d));
        }
        assert!(same(&json!([{ "a": 1, "b": 2.5 }]), &json!([{ "b": 2.5, "a": 1.0 }])));
    }

    #[test]
    fn an_update_from_any_older_version_leaves_only_todays_templates() {
        for (was, scenes) in old_designs().into_iter().chain(mixes()) {
            let mut mine = timer("mine", scenes);
            mine["name"] = json!("Before church");
            mine["scenePace"]["maxSec"] = json!(12);
            mine["fixedAt"] = json!("09:30");
            if was.contains("Lines") {
                mine["templateId"] = json!("builtin-lines");
            }
            let mut second = timer("second", old_design("preservice 2 3.2.3"));
            second["name"] = json!(PRESERVICE_2);
            let dir = install(&[mine.clone(), second], &[json!({ "id": "builtin-ember", "name": "Ember", "builtIn": true, "scenes": old_design("ember") })]);
            let now = open(&dir);
            assert_eq!(template_names(&now), ["Shapes", "Lines"], "{was}");
            let timers = now.list();
            assert_eq!(timers.len(), 1, "{was}");
            let key = if was.contains("Lines") { "lines" } else { "shapes" };
            assert_eq!(timers[0]["templateId"], format!("builtin-{key}"), "{was}");
            assert_eq!(timers[0]["scenes"], preservice_design(&timers[0]["templateId"])["scenes"], "{was}");
            for k in ["id", "name", "scenePace", "fixedAt"] {
                assert_eq!(timers[0][k], mine[k], "{was}: {k}");
            }
            // Opened again, nothing more changes.
            let again = open(&dir);
            assert_eq!((again.list(), again.styles.list()), (timers, now.styles.list()), "{was}");
            std::fs::remove_dir_all(&dir).ok();
        }
    }

    #[test]
    fn what_the_church_changed_or_saved_stays_as_it_is() {
        let was = old_design("welcome 3.2.3");
        let edit = |id: &str, change: &dyn Fn(&mut Value)| {
            let mut t = timer(id, was.clone());
            change(&mut t);
            t
        };
        let mut timers = vec![
            edit("words", &|t| t["scenes"][0]["layers"].as_array_mut().unwrap().iter_mut().find(|l| l["binding"] == "custom").unwrap()["customText"] = json!("Welcome home")),
            edit("moved", &|t| t["scenes"][1]["layers"].as_array_mut().unwrap().iter_mut().find(|l| is_text(l)).unwrap()["pos"]["x"] = json!(7)),
            edit("logo", &|t| t["scenes"][2]["layers"].as_array_mut().unwrap().push(json!({ "id": "image-1", "type": "image", "name": "Logo", "src": "/api/media/logo.png" }))),
            edit("fewer", &|t| drop(t["scenes"].as_array_mut().unwrap().remove(3))),
            edit("longer", &|t| t["scenes"][0]["durationSec"] = json!(45)),
            edit("template", &|t| t["templateId"] = json!("ours")),
        ];
        for (i, t) in timers.iter_mut().enumerate() {
            t["order"] = json!(i);
        }
        let ours = json!({ "id": "ours", "name": "Our welcome", "scenes": was });
        let mut second = timer("second", old_design("preservice 2 3.2.3"));
        second["name"] = json!(PRESERVICE_2);
        second["order"] = json!(timers.len());
        second["scenes"][0]["name"] = json!("Hello");
        let dir = install(&[timers.clone(), vec![second.clone()]].concat(), &[ours.clone()]);
        for _ in 0..2 {
            let now = open(&dir);
            for (t, kept) in timers.iter().zip(now.list()) {
                assert_eq!((&kept["id"], &kept["scenes"], &kept["templateId"]), (&t["id"], &t["scenes"], &t["templateId"]));
            }
            assert_eq!(template_names(&now), ["Our welcome", "Shapes", "Lines", PRESERVICE_2]);
            assert_eq!(now.styles.get("ours").unwrap(), ours);
            assert_eq!(now.styles.list()[3]["scenes"], second["scenes"]);
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn built_in_templates_are_refreshed_and_keep_their_own_slides() {
        let dir = std::env::temp_dir().join(format!("kairo-templates-{}", new_id()));
        std::fs::create_dir_all(dir.join("segments")).unwrap();
        // An install from before: an old copy of a built-in, one Kairo no longer ships, and one the church saved itself.
        let old = json!([
            {"id": "builtin-welcome", "name": "Starting soon", "builtIn": true, "scenes": []},
            {"id": "builtin-welcome-to-church", "name": "Welcome and invite", "builtIn": true, "scenes": []},
            {"id": "builtin-reach", "name": "Reach", "builtIn": true, "scenes": old_design("reach 4.9.2")},
            {"id": "kept", "name": "Preservice 2", "scenes": old_design("preservice 2")},
            {"id": "mine", "name": "Mine", "scenes": [{"name": "A"}]}
        ]);
        std::fs::write(dir.join("segments").join("timer_styles.json"), old.to_string()).unwrap();
        let styles = TimerStyles::open(&dir).list();
        let names: Vec<&str> = styles.iter().map(|s| s["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["Mine", "Shapes", "Lines"]);
        for s in styles.iter().filter(|s| s["builtIn"] == true) {
            let scenes = s["scenes"].as_array().unwrap();
            assert!(scenes.len() >= 3, "{} has {} slides", s["name"], scenes.len());
            for sc in scenes {
                // The time, whole or as its minutes and seconds.
                let has = |b: &str| sc["layers"].as_array().unwrap().iter().any(|l| l["binding"] == b);
                assert!(has("timer") || (has("timer-m") && has("timer-s")), "{} / {} has no countdown", s["name"], sc["name"]);
            }
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_preservice_timer_as_it_came_takes_the_new_design_and_an_edited_one_stays() {
        let dir = std::env::temp_dir().join(format!("kairo-preservice-{}", new_id()));
        std::fs::create_dir_all(dir.join("segments")).unwrap();
        let old = |id: &str, was: &str| {
            let mut s = json!({ "scenes": old_design(was), "scenePace": design("shapes")["scenePace"] });
            for (k, v) in [("id", json!(id)), ("name", json!("Preservice")), ("loopSeeded", json!(true)), ("status", json!("pending"))] {
                s[k] = v;
            }
            s
        };
        let mut edited = old("edited", "welcome 4.9.2");
        edited["scenes"][0]["layers"][6]["customText"] = json!("Welcome home");
        let mut second = old("second", "preservice 2");
        second["name"] = json!(PRESERVICE_2);
        let all = json!([old("came", "welcome 4.9.2"), edited.clone(), old("older", "welcome 4.6"), second]);
        std::fs::write(dir.join("segments").join("segments.json"), all.to_string()).unwrap();
        let open = || {
            let hub = Arc::new(Hub::new());
            Segments::open(&dir, Arc::new(Triggers::open(&dir, hub)))
        };
        let timers = open().list();
        assert_eq!(scene_names(&timers[0]), ["Welcome", "Settle", "First time here?", "Prayer", "Worship", "Nearly time", "Countdown to start"]);
        assert_eq!(timers[0]["templateId"], "builtin-shapes");
        assert_eq!(timers[1]["scenes"], edited["scenes"]);
        assert_eq!(timers[2]["templateId"], "builtin-shapes", "first installed before 4.9.2");
        let templates: Vec<Value> = open().styles.list().iter().map(|t| t["name"].clone()).collect();
        assert_eq!(templates, ["Shapes", "Lines"], "the old second timer leaves no template behind");
        // A first install starts on it too.
        std::fs::remove_file(dir.join("segments").join("segments.json")).unwrap();
        let first = &open().list()[0];
        assert_eq!((&first["name"], &first["templateId"]), (&json!("Preservice"), &json!("builtin-shapes")));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn a_part_started_again_says_nothing_of_the_old_countdown() {
        let dir = std::env::temp_dir().join(format!("kairo-restart-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let hub = Arc::new(Hub::new());
        let triggers = Triggers::open(&dir, hub.clone());
        let t = triggers.add(&json!({ "typeId": "stage-timer", "label": "Worship", "params": { "mode": "duration", "durationSec": 60 } }));
        let id = t["id"].as_str().unwrap();
        let mut rx = hub.subscribe();
        let mut cleared = || std::iter::from_fn(|| rx.try_recv().ok()).filter(|m| m.contains("\"cleared\":true")).count();
        assert_eq!(triggers.fire(id)["ok"], true);
        assert_eq!(triggers.fire(id)["ok"], true);
        assert!(triggers.is_active(id));
        assert_eq!(cleared(), 0, "every window marks a part done on a stop notice");
        triggers.stop(id);
        assert_eq!(cleared(), 1);
        triggers.stop(id);
        assert_eq!(cleared(), 0, "nothing was running: another part's countdown may be on the screens");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn an_earlier_services_parts_are_ready_again_and_a_restart_in_the_middle_keeps_them() {
        let dir = std::env::temp_dir().join(format!("kairo-next-sunday-{}", new_id()));
        std::fs::create_dir_all(dir.join("segments")).unwrap();
        let open = |ago_ms: u64| {
            let at = epoch_ms() - ago_ms;
            let parts = json!([
                { "id": "a", "name": "Prayer", "status": "done", "startedAt": at - 1000, "endedAt": at, "extendedSec": 60 },
                { "id": "b", "name": "Worship", "status": "live", "startedAt": at },
            ]);
            std::fs::write(dir.join("segments").join("segments.json"), parts.to_string()).unwrap();
            Segments::open(&dir, Arc::new(Triggers::open(&dir, Arc::new(Hub::new())))).list()
        };
        let soon = open(60_000);
        assert_eq!((&soon[0]["status"], &soon[1]["status"]), (&json!("done"), &json!("pending")));
        let later = open(7 * 24 * 60 * 60 * 1000);
        assert_eq!((&later[0]["status"], &later[1]["status"]), (&json!("pending"), &json!("pending")));
        assert!(later[0]["startedAt"].is_null() && later[0]["extendedSec"].is_null());
        std::fs::remove_dir_all(&dir).ok();
    }
}
