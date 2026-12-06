//! Changes from a worker, and what the director does with them.
//!
//! The director keeps a version number per item, and a worker's change says which version it started from.
//! A change goes in at once or is refused with a plain reason; nothing waits for the director to pick.
//!
//! - A new item, or an empty slot (nothing set in it yet) whose segment has not been reached: it goes in.
//! - An item whose segment has not been reached, changed from the director's current version: it goes in.
//! - Anything else is refused: the director changed it meanwhile, its segment is live or over, or the director removed it.
//!
//! The other way, director to worker, is a read-only copy: with "Send my copy" on for an area, the director sends each
//! item of it (with its version), and the director's copy wins on the worker.

use serde_json::{json, Value};

use super::areas::{valid_item_id, Area, Reach, AREAS, MAX_CONTENT};
use super::proto::{canonical, fingerprint};
use super::store::{item_key, Known, Role, Version};
use super::Link;
use crate::util::{epoch_ms, lock};
use crate::Shared;

#[derive(Debug, PartialEq)]
pub(crate) enum Outcome {
    /// Taken into the director's data.
    Applied { version: u64 },
    /// Not taken, and why.
    Refused(&'static str),
    Invalid(String),
}

/// The item as it is on the director now and its version. An item edited on the director since its
/// last recorded version gets the next version here: that is how a director's own edit is noticed
/// without any edit route knowing about linking.
pub(crate) async fn observe(app: &Shared, area: Area, item: &str) -> (Option<super::areas::Item>, Option<Version>) {
    let cur = area.get(app, item).await;
    let key = item_key(area.id(), item);
    let (me, now) = (app.link.name(), epoch_ms());
    let (ver, changed) = {
        let mut d = lock(&app.link.inner.data);
        match &cur {
            Some(c) => {
                let h = fingerprint(&c.content);
                let mut changed = false;
                match d.versions.get_mut(&key) {
                    Some(v) if v.hash != h => {
                        *v = Version { v: v.v + 1, hash: h, by: me, at: now };
                        changed = true;
                    }
                    Some(_) => {}
                    None => {
                        d.versions.insert(key.clone(), Version { v: 1, hash: h, by: me, at: now });
                        changed = true;
                    }
                }
                (d.versions.get(&key).cloned(), changed)
            }
            None => {
                let had = d.versions.remove(&key).is_some();
                (None, had)
            }
        }
    };
    if changed {
        app.link.save_data();
    }
    (cur, ver)
}

/// Applies one change to the director's data, or says why not.
pub(crate) async fn apply(app: &Shared, area: Area, item: &str, name: &str, content: &Value, base: u64, from: &str) -> Outcome {
    let (cur, ver) = observe(app, area, item).await;
    let current = ver.as_ref().map_or(0, |v| v.v);
    let outcome = match &cur {
        None if base != 0 => Outcome::Refused("it was removed on the director"),
        None if has_twin(app, area, content).await => {
            app.link.log("info", format!("{}: {name} from {from} is already here", area.label()));
            return Outcome::Applied { version: 0 };
        }
        None => put(app, area, item, name, content, current, from).await,
        Some(c) if fingerprint(&c.content) == fingerprint(content) => return Outcome::Applied { version: current },
        Some(c) => match area.reach(app, item).await {
            Reach::Live => Outcome::Refused("it is live now"),
            Reach::Passed => Outcome::Refused("its segment is over"),
            Reach::NotYet if base == current || area.is_empty(&c.content) => put(app, area, item, name, content, current, from).await,
            Reach::NotYet => Outcome::Refused("it was changed on the director"),
        },
    };
    match &outcome {
        Outcome::Applied { .. } => app.link.log("applied", format!("{}: {name} from {from}", area.label())),
        Outcome::Refused(why) => app.link.log("rejected", format!("not applied: {name} from {from} ({why})")),
        Outcome::Invalid(e) => app.link.log("rejected", format!("not applied: {name} from {from} ({e})")),
    }
    outcome
}

/// The director already has an item exactly like this one under another id. Each PC makes its own starter
/// order of service and setlist, so "Send everything" would otherwise copy them in a second time.
async fn has_twin(app: &Shared, area: Area, content: &Value) -> bool {
    let without_id = |v: &Value| {
        let mut v = v.clone();
        if let Some(o) = v.as_object_mut() {
            o.remove("id");
        }
        fingerprint(&v)
    };
    let want = without_id(content);
    area.items(app).await.iter().any(|i| without_id(&i.content) == want)
}

/// Writes the change into the director's item and records it as the item's next version.
async fn put(app: &Shared, area: Area, item: &str, name: &str, content: &Value, current: u64, from: &str) -> Outcome {
    if let Err(e) = area.put(app, item, name, content).await {
        return Outcome::Invalid(e);
    }
    let version = current + 1;
    let after = area.get(app, item).await;
    {
        let mut d = lock(&app.link.inner.data);
        match &after {
            Some(a) => {
                d.versions.insert(item_key(area.id(), item), Version { v: version, hash: fingerprint(&a.content), by: from.to_string(), at: epoch_ms() });
            }
            None => {
                d.versions.remove(&item_key(area.id(), item));
            }
        }
    }
    app.link.save_data();
    Outcome::Applied { version }
}

fn reply_for(area: &str, item: &str, name: &str, hash: &str, o: &Outcome) -> (&'static str, Value) {
    let nack = |code: &str, reason: &str| ("nack", json!({ "area": area, "item": item, "name": name, "hash": hash, "code": code, "reason": reason }));
    match o {
        Outcome::Applied { version } => ("ack", json!({ "area": area, "item": item, "name": name, "hash": hash, "version": version })),
        Outcome::Refused(why) => nack("refused", why),
        Outcome::Invalid(e) => nack("invalid", e),
    }
}

/// A worker's `change` frame: the director's answer, to send back.
pub(crate) async fn on_change(app: &Shared, peer_id: &str, d: &Value) -> (&'static str, Value) {
    let link = &app.link;
    let (area_id, item) = (d["area"].as_str().unwrap_or("").to_string(), d["item"].as_str().unwrap_or("").to_string());
    let name = super::store::clean_name(d["name"].as_str().unwrap_or(&item));
    let hash = fingerprint(&d["content"]);
    let refuse = |code: &str, reason: &str| ("nack", json!({ "area": area_id, "item": item, "name": name, "hash": hash, "code": code, "reason": reason }));
    let Some((peer_name, on)) = ({
        let s = lock(&link.inner.store);
        s.peer(peer_id).filter(|_| s.role == Role::Director).map(|p| (p.name.clone(), p.areas.clone()))
    }) else {
        return refuse("invalid", "not linked");
    };
    let Some(area) = Area::from_id(&area_id) else { return refuse("invalid", "unknown area") };
    if !valid_item_id(&item) || !d["content"].is_object() || canonical(&d["content"]).len() > MAX_CONTENT {
        return refuse("invalid", "not a change Kairo can take");
    }
    if link.paused() {
        link.log("ignored", format!("ignored: {} from {peer_name} (linking is paused)", area.label()));
        return refuse("paused", "linking is paused on the director");
    }
    if !on.get(area.id()).copied().unwrap_or(false) {
        link.log("ignored", format!("ignored: {} from {peer_name} (switched off)", area.label()));
        return refuse("off", "the director isn't accepting this from this PC");
    }
    let base = d["base"].as_u64().unwrap_or(0);
    let outcome = apply(app, area, &item, &name, &d["content"], base, &peer_name).await;
    reply_for(&area_id, &item, &name, &hash, &outcome)
}

// ── A worker's side ─────────────────────────────────────────────────────────

/// What a worker has prepared since it last looked, sent to its director for the areas it sends.
pub(crate) async fn scan_and_send(app: &Shared) {
    let link = &app.link;
    let Some(dir) = link.director_id() else { return };
    if link.paused() || !link.connected(&dir) {
        return;
    }
    let (sends, policy) = (lock(&link.inner.store).peer(&dir).map(|p| p.areas.clone()).unwrap_or_default(), lock(&link.inner.policy).clone());
    for area in AREAS {
        if !sends.get(area.id()).copied().unwrap_or(false) {
            continue;
        }
        let token = area.token(app);
        let unchanged = token.as_ref().is_some_and(|t| lock(&link.inner.scanned).get(area.id()) == Some(t));
        if unchanged {
            continue;
        }
        let items = area.items(app).await;
        let baselined = lock(&link.inner.data).baselined.iter().any(|a| a == area.id());
        if !baselined {
            // What is here when sending is first switched on is the starting point, not a change.
            {
                let mut d = lock(&link.inner.data);
                for it in &items {
                    // What the director's copy already put here keeps its version.
                    d.known.entry(item_key(area.id(), &it.id)).or_insert_with(|| Known { name: it.name.clone(), v: 0, hash: fingerprint(&it.content), ..Default::default() });
                }
                d.baselined.push(area.id().into());
            }
            link.save_data();
        } else if policy.as_ref().is_some_and(|p| p["areas"][area.id()] == true) {
            for it in &items {
                if canonical(&it.content).len() > MAX_CONTENT {
                    continue;
                }
                let h = fingerprint(&it.content);
                let key = item_key(area.id(), &it.id);
                let (base, skip) = match lock(&link.inner.data).known.get(&key) {
                    Some(k) => (k.v, k.hash == h || k.refused.as_deref() == Some(h.as_str())),
                    None => (0, false),
                };
                let flight = format!("{key}/{h}");
                if skip || lock(&link.inner.inflight).contains(&flight) {
                    continue;
                }
                if link.send(&dir, "change", json!({ "area": area.id(), "item": it.id, "name": it.name, "base": base, "content": it.content })) {
                    lock(&link.inner.inflight).insert(flight);
                }
            }
        } else {
            // The director isn't taking this area from us (yet): look again when it says so.
            continue;
        }
        if let Some(t) = token {
            lock(&link.inner.scanned).insert(area.id().into(), t);
        }
    }
}

fn clear_flight(link: &Link, key: &str) {
    lock(&link.inner.inflight).retain(|f| !f.starts_with(&format!("{key}/")));
}

pub(super) fn director_name(link: &Link) -> String {
    let s = lock(&link.inner.store);
    s.peers.iter().find(|p| p.role == Role::Director).map_or("the director".into(), |p| p.name.clone())
}

/// The director took the change.
pub(crate) fn on_ack(link: &Link, d: &Value) {
    let (area, item) = (d["area"].as_str().unwrap_or(""), d["item"].as_str().unwrap_or(""));
    let key = item_key(area, item);
    let (name, hash) = (d["name"].as_str().unwrap_or(item).to_string(), d["hash"].as_str().unwrap_or("").to_string());
    {
        let mut data = lock(&link.inner.data);
        let k = data.known.entry(key.clone()).or_default();
        k.name = name.clone();
        k.hash = hash;
        k.refused = None;
        k.v = d["version"].as_u64().unwrap_or(k.v);
    }
    clear_flight(link, &key);
    link.save_data();
    let label = Area::from_id(area).map_or(area, |a| a.label());
    link.log("applied", format!("{} took {name} ({label})", director_name(link)));
}

/// The director did not take the change: it is not sent again until the item changes here.
pub(crate) fn on_nack(link: &Link, d: &Value) {
    let (area, item) = (d["area"].as_str().unwrap_or(""), d["item"].as_str().unwrap_or(""));
    let key = item_key(area, item);
    let name = d["name"].as_str().unwrap_or(item).to_string();
    let reason = d["reason"].as_str().unwrap_or("").to_string();
    {
        let mut data = lock(&link.inner.data);
        let k = data.known.entry(key.clone()).or_default();
        k.name = name.clone();
        k.refused = d["hash"].as_str().map(str::to_string);
    }
    clear_flight(link, &key);
    link.save_data();
    let label = Area::from_id(area).map_or(area, |a| a.label());
    link.log("rejected", format!("not taken: {name} ({label}), {reason} on {}", director_name(link)));
}

/// "Send everything now": every item of the area goes to the director as a change, not only what changed.
pub(crate) async fn push_all(app: &Shared, area: &str) -> Result<usize, &'static str> {
    let a = Area::from_id(area).ok_or("No such area.")?;
    let items = a.items(app).await;
    {
        let mut d = lock(&app.link.inner.data);
        for it in &items {
            let k = d.known.entry(item_key(area, &it.id)).or_default();
            k.name = it.name.clone();
            k.hash = String::new();
            k.refused = None;
        }
        if !d.baselined.iter().any(|b| b == area) {
            d.baselined.push(area.into());
        }
    }
    lock(&app.link.inner.scanned).remove(area);
    app.link.save_data();
    Ok(items.len())
}

/// A new policy from the director: what was refused for being switched off is worth sending again.
pub(crate) fn on_policy(link: &Link, d: &Value) {
    let runs = |p: Option<&Value>| p.and_then(|p| p["runs"].as_array().cloned()).unwrap_or_default();
    let (was, now) = (runs(lock(&link.inner.policy).as_ref()), runs(Some(d)));
    *lock(&link.inner.policy) = Some(d.clone());
    if was != now {
        lock(&link.inner.sent_state).clear();
        let names: Vec<&str> = now.iter().filter_map(Value::as_str).collect();
        link.log("info", if names.is_empty() { "This PC no longer runs a live area.".to_string() } else { format!("This PC now runs: {}.", names.join(", ")) });
        link.announce_lights();
    }
    let mut data = lock(&link.inner.data);
    for k in data.known.values_mut() {
        k.refused = None;
    }
    drop(data);
    lock(&link.inner.scanned).clear();
}

// ── What is live, told to workers as a read-only picture ───────────────────

pub(crate) async fn live_snapshot(app: &Shared) -> Value {
    let segment = app.segments.list().into_iter().find(|s| s["status"] == "live").and_then(|s| s["name"].as_str().map(str::to_string));
    let (screen, message) = {
        let l = lock(&app.hub.live);
        let screen = l.screen_now.as_ref().map(|m| {
            let v = &m["verses"][0];
            let r = v["reference"].as_str().unwrap_or("");
            if r.is_empty() { v["text"].as_str().unwrap_or("").chars().take(60).collect::<String>() } else { r.to_string() }
        });
        (screen, l.monitor_message.clone())
    };
    json!({ "segment": segment, "screen": screen, "message": message, "lights": super::live::lights_now(&app.link), "mood": crate::mood::kept() })
}

pub(crate) async fn send_live(app: &Shared) {
    let link = &app.link;
    let targets: Vec<String> = {
        let s = lock(&link.inner.store);
        if s.role != Role::Director || s.paused {
            return;
        }
        s.peers.iter().filter(|p| p.status).map(|p| p.id.clone()).collect()
    };
    let targets: Vec<String> = targets.into_iter().filter(|p| link.connected(p)).collect();
    if targets.is_empty() {
        return;
    }
    let snap = live_snapshot(app).await;
    let fp = canonical(&snap);
    for t in targets {
        if lock(&link.inner.sent_live).get(&t) != Some(&fp) && link.send(&t, "status", snap.clone()) {
            lock(&link.inner.sent_live).insert(t, fp.clone());
        }
    }
}

// ── The director's read-only copy, for workers to edit from ────────────────

/// The copies due to one worker: every item of every area shared with it that it has not been sent in its current version.
/// Each is the frame to send and the mark to keep once it has gone.
pub(crate) async fn copies_due(app: &Shared, peer_id: &str) -> Vec<(String, Value)> {
    let (shared, paused) = {
        let s = lock(&app.link.inner.store);
        if s.role != Role::Director {
            return Vec::new();
        }
        (s.peer(peer_id).map(|p| p.share.clone()).unwrap_or_default(), s.paused)
    };
    if paused {
        return Vec::new();
    }
    let mut out = Vec::new();
    for area in AREAS.into_iter().filter(|a| shared.get(a.id()).copied().unwrap_or(false)) {
        for it in area.items(app).await {
            if !valid_item_id(&it.id) || canonical(&it.content).len() > MAX_CONTENT {
                continue;
            }
            let (_, ver) = observe(app, area, &it.id).await;
            let v = ver.map_or(0, |v| v.v);
            let mark = format!("{v}:{}", fingerprint(&it.content));
            let key = format!("{peer_id}|{}", item_key(area.id(), &it.id));
            if lock(&app.link.inner.sent_copy).get(&key) == Some(&mark) {
                continue;
            }
            out.push((format!("{key}={mark}"), json!({ "area": area.id(), "item": it.id, "name": it.name, "v": v, "content": it.content })));
        }
    }
    out
}

pub(crate) async fn send_copies(app: &Shared) {
    let peers: Vec<String> = {
        let s = lock(&app.link.inner.store);
        s.peers.iter().filter(|p| p.share.values().any(|on| *on)).map(|p| p.id.clone()).collect()
    };
    for p in peers.into_iter().filter(|p| app.link.connected(p)) {
        for (mark, frame) in copies_due(app, &p).await {
            if app.link.send(&p, "copy", frame) {
                if let Some((k, m)) = mark.split_once('=') {
                    lock(&app.link.inner.sent_copy).insert(k.to_string(), m.to_string());
                }
            }
        }
    }
}

/// A copy of one of the director's items arrives on a worker: the director's copy wins, and the next edit here starts from
/// its version. Nothing goes live and nothing is sent back.
pub(crate) async fn on_copy(app: &Shared, d: &Value) {
    let link = &app.link;
    if link.paused() || link.role() != Role::Worker {
        return;
    }
    let (area_id, item) = (d["area"].as_str().unwrap_or(""), d["item"].as_str().unwrap_or(""));
    let Some(area) = Area::from_id(area_id) else { return };
    if !valid_item_id(item) || !d["content"].is_object() || canonical(&d["content"]).len() > MAX_CONTENT {
        return;
    }
    let name = super::store::clean_name(d["name"].as_str().unwrap_or(item));
    let local = area.get(app, item).await;
    let mut hash = fingerprint(&d["content"]);
    if local.as_ref().is_none_or(|l| fingerprint(&l.content) != hash) {
        if area.put(app, item, &name, &d["content"]).await.is_err() {
            return;
        }
        if let Some(now) = area.get(app, item).await {
            hash = fingerprint(&now.content);
        }
    }
    let key = item_key(area_id, item);
    lock(&link.inner.data).known.insert(key, Known { name: name.clone(), v: d["v"].as_u64().unwrap_or(0), hash, refused: None });
    lock(&link.inner.scanned).remove(area_id);
    link.save_data();
    if local.is_none() {
        link.log("info", format!("Got {name} from {}'s copy ({}).", director_name(link), area.label()));
    }
}

/// Once a second: the director shows workers what is live; a worker sends what it prepared.
pub(crate) async fn tick_loop(app: Shared) {
    let mut n: u64 = 0;
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        n += 1;
        match app.link.role() {
            Role::Director => {
                send_live(&app).await;
                if n % 3 == 0 {
                    send_copies(&app).await;
                }
            }
            Role::Worker => {
                super::live::report(&app.link);
                if n % 3 == 0 {
                    scan_and_send(&app).await;
                }
            }
            _ => {}
        }
    }
}
