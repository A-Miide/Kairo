//! Changes from a worker, and what the director does with them.
//!
//! The director keeps a version number per item. A worker's change says which version it started
//! from. It is applied only when that is still the director's version, which also means the director
//! has not edited the item since (an edit shows as content that no longer matches the version's
//! fingerprint, and counts as a new version). Otherwise it is not applied, and the worker is told.
//! Nothing is guessed and nothing is overwritten silently.
//!
//! A change to something live right now (the segment on screen, the look up) is held, and applied
//! when it stops being live, or when the director says apply it now.
//!
//! Every applied change keeps what was there before, so the director can undo the last one per item.

use serde_json::{json, Value};

use super::areas::{valid_item_id, Area, AREAS, MAX_CONTENT};
use super::proto::{canonical, fingerprint};
use super::store::{item_key, Change, Held, Known, Role, Version};
use super::Link;
use crate::util::{epoch_ms, lock};
use crate::Shared;

/// A change's old and new content are kept for undo up to this size.
const MAX_KEPT: usize = 512 * 1024;

#[derive(Debug, PartialEq)]
pub(crate) enum Outcome {
    Applied { version: u64 },
    Held,
    /// Edited on the director meanwhile, or no longer there. `current` is the director's version.
    Conflict { current: u64, why: &'static str },
    Invalid(String),
}

fn keep(v: Option<Value>) -> Option<Value> {
    v.filter(|v| canonical(v).len() <= MAX_KEPT)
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
#[allow(clippy::too_many_arguments)]
pub(crate) async fn apply(app: &Shared, area: Area, item: &str, name: &str, content: &Value, base: u64, from: (&str, &str), force: bool) -> Outcome {
    let (cur, ver) = observe(app, area, item).await;
    let current = ver.as_ref().map_or(0, |v| v.v);
    let fits = match (&cur, &ver) {
        (None, _) => base == 0,
        (Some(_), Some(v)) => v.v == base,
        (Some(_), None) => false,
    };
    if !fits {
        if cur.as_ref().is_some_and(|c| fingerprint(&c.content) == fingerprint(content)) {
            return Outcome::Applied { version: current };
        }
        let why = if cur.is_none() { "it was removed on the director" } else { "it was edited on the director" };
        record(app, area, item, name, from.1, current, "rejected", why, false, None, None);
        return Outcome::Conflict { current, why };
    }
    if !force && area.is_live(app, item).await {
        {
            let mut d = lock(&app.link.inner.data);
            d.held.retain(|h| !(h.area == area.id() && h.item == item && h.from_id == from.0));
            let id = d.next();
            d.held.push(Held { id, area: area.id().into(), item: item.into(), name: name.into(), from_id: from.0.into(), from_name: from.1.into(), base, hash: fingerprint(content), content: content.clone(), at: epoch_ms() });
        }
        record(app, area, item, name, from.1, current, "held", "it is live now", false, None, None);
        return Outcome::Held;
    }
    if let Err(e) = area.put(app, item, name, content).await {
        return Outcome::Invalid(e);
    }
    let after = area.get(app, item).await;
    let version = current + 1;
    {
        let mut d = lock(&app.link.inner.data);
        match &after {
            Some(a) => {
                d.versions.insert(item_key(area.id(), item), Version { v: version, hash: fingerprint(&a.content), by: from.1.to_string(), at: epoch_ms() });
            }
            None => {
                d.versions.remove(&item_key(area.id(), item));
            }
        }
    }
    record(app, area, item, name, from.1, version, "applied", "", cur.is_none(), keep(cur.map(|c| c.content)), keep(after.map(|a| a.content)));
    Outcome::Applied { version }
}

#[allow(clippy::too_many_arguments)]
fn record(app: &Shared, area: Area, item: &str, name: &str, by: &str, version: u64, state: &str, note: &str, created: bool, before: Option<Value>, after: Option<Value>) {
    {
        let mut d = lock(&app.link.inner.data);
        let id = d.next();
        d.push_change(Change { id, area: area.id().into(), item: item.into(), name: name.into(), by: by.into(), at: epoch_ms(), version, state: state.into(), note: note.into(), created, before, after });
    }
    app.link.save_data();
    let (kind, text) = match state {
        "applied" => ("applied", format!("{}: {name} from {by}", area.label())),
        "held" => ("held", format!("held: {name} from {by} (live now)")),
        _ => ("rejected", format!("not applied: {name} from {by} ({note})")),
    };
    app.link.log(kind, text);
}

fn reply_for(area: &str, item: &str, name: &str, hash: &str, o: &Outcome) -> (&'static str, Value) {
    let nack = |code: &str, reason: &str, current: u64| ("nack", json!({ "area": area, "item": item, "name": name, "hash": hash, "code": code, "reason": reason, "current": current }));
    match o {
        Outcome::Applied { version } => ("ack", json!({ "area": area, "item": item, "name": name, "hash": hash, "version": version, "state": "applied" })),
        Outcome::Held => ("ack", json!({ "area": area, "item": item, "name": name, "hash": hash, "version": 0, "state": "held" })),
        Outcome::Conflict { current, why } => nack("conflict", why, *current),
        Outcome::Invalid(e) => nack("invalid", e, 0),
    }
}

/// A worker's `change` frame: the director's answer, to send back.
pub(crate) async fn on_change(app: &Shared, peer_id: &str, d: &Value) -> (&'static str, Value) {
    let link = &app.link;
    let (area_id, item) = (d["area"].as_str().unwrap_or("").to_string(), d["item"].as_str().unwrap_or("").to_string());
    let name = super::store::clean_name(d["name"].as_str().unwrap_or(&item));
    let hash = fingerprint(&d["content"]);
    let refuse = |code: &str, reason: &str| ("nack", json!({ "area": area_id, "item": item, "name": name, "hash": hash, "code": code, "reason": reason, "current": 0 }));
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
    if !area.wired() {
        return refuse("unsupported", "not built yet");
    }
    let base = d["base"].as_u64().unwrap_or(0);
    let outcome = apply(app, area, &item, &name, &d["content"], base, (peer_id, &peer_name), false).await;
    reply_for(&area_id, &item, &name, &hash, &outcome)
}

/// Held changes whose item has stopped being live are applied now. The worker hears the result if it is connected.
pub(crate) async fn release_held(app: &Shared) {
    let held: Vec<Held> = lock(&app.link.inner.data).held.clone();
    for h in held {
        let Some(area) = Area::from_id(&h.area) else { continue };
        if area.is_live(app, &h.item).await {
            continue;
        }
        finish_held(app, h, false).await;
    }
}

async fn finish_held(app: &Shared, h: Held, force: bool) {
    lock(&app.link.inner.data).held.retain(|x| x.id != h.id);
    let Some(area) = Area::from_id(&h.area) else { return };
    let still_on = lock(&app.link.inner.store).peer(&h.from_id).is_some_and(|p| p.areas.get(&h.area).copied().unwrap_or(false));
    if !still_on || app.link.paused() {
        app.link.log("ignored", format!("dropped: held {} from {} (no longer accepted)", h.name, h.from_name));
        app.link.save_data();
        return;
    }
    let o = apply(app, area, &h.item, &h.name, &h.content, h.base, (&h.from_id, &h.from_name), force).await;
    let (t, d) = reply_for(&h.area, &h.item, &h.name, &h.hash, &o);
    app.link.send(&h.from_id, t, d);
    app.link.save_data();
}

/// The director says apply a held change now (even though it is live) or throw it away.
pub(crate) async fn decide_held(app: &Shared, id: u64, accept: bool) -> Result<(), &'static str> {
    let h = lock(&app.link.inner.data).held.iter().find(|h| h.id == id).cloned().ok_or("That change isn't waiting any more.")?;
    if accept {
        finish_held(app, h, true).await;
    } else {
        lock(&app.link.inner.data).held.retain(|x| x.id != id);
        app.link.save_data();
        app.link.log("ignored", format!("dropped: held {} from {}", h.name, h.from_name));
        app.link.send(&h.from_id, "nack", json!({ "area": h.area, "item": h.item, "name": h.name, "hash": h.hash, "code": "declined", "reason": "the director declined it", "current": 0 }));
    }
    Ok(())
}

/// Undoes the last applied change to an item. Refused while the item is live or when a later change has been made.
pub(crate) async fn revert(app: &Shared, change_id: u64) -> Result<String, String> {
    let ch = {
        let d = lock(&app.link.inner.data);
        let ch = d.history.iter().find(|c| c.id == change_id).cloned().ok_or("That change isn't kept any more.")?;
        let latest = d.history.iter().rev().find(|c| c.area == ch.area && c.item == ch.item && c.state == "applied").map(|c| c.id);
        if ch.state != "applied" || latest != Some(ch.id) {
            return Err("Only the last change to an item can be undone.".into());
        }
        ch
    };
    let area = Area::from_id(&ch.area).ok_or("No such area.")?;
    if area.is_live(app, &ch.item).await {
        return Err("It's live now. Undo it when it isn't.".into());
    }
    if ch.created {
        area.remove(app, &ch.item).await?;
    } else {
        let before = ch.before.clone().ok_or("That change was too big to keep, so it can't be undone.")?;
        // The name it had before is in its content: the item's own name goes back with it.
        let name = before["name"].as_str().unwrap_or(&ch.name).to_string();
        area.put(app, &ch.item, &name, &before).await?;
    }
    // The director's own act: the item moves on to a new version, so a worker still on the old one is told, not guessed.
    let (_, ver) = observe(app, area, &ch.item).await;
    let mut d = lock(&app.link.inner.data);
    if let Some(c) = d.history.iter_mut().find(|c| c.id == ch.id) {
        c.state = "reverted".into();
    }
    drop(d);
    app.link.save_data();
    app.link.log("info", format!("Undid {} ({}), version {}.", ch.name, area.label(), ver.map_or(0, |v| v.v)));
    Ok(ch.name)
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
    for area in AREAS.into_iter().filter(|a| a.wired()) {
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
                    d.known.insert(item_key(area.id(), &it.id), Known { name: it.name.clone(), v: 0, hash: fingerprint(&it.content), ..Default::default() });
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
                    Some(k) => (k.v, k.hash == h || k.conflict.is_some() || k.refused.as_deref() == Some(h.as_str())),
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

fn director_name(link: &Link) -> String {
    let s = lock(&link.inner.store);
    s.peers.iter().find(|p| p.role == Role::Director).map_or("the director".into(), |p| p.name.clone())
}

/// The director took the change (or is holding it).
pub(crate) fn on_ack(link: &Link, d: &Value) {
    let (area, item) = (d["area"].as_str().unwrap_or(""), d["item"].as_str().unwrap_or(""));
    let key = item_key(area, item);
    let (name, hash) = (d["name"].as_str().unwrap_or(item).to_string(), d["hash"].as_str().unwrap_or("").to_string());
    let held = d["state"] == "held";
    {
        let mut data = lock(&link.inner.data);
        let k = data.known.entry(key.clone()).or_default();
        k.name = name.clone();
        k.hash = hash;
        k.conflict = None;
        k.refused = None;
        if !held {
            k.v = d["version"].as_u64().unwrap_or(k.v);
        }
    }
    clear_flight(link, &key);
    link.save_data();
    let who = director_name(link);
    let label = Area::from_id(area).map_or(area, |a| a.label());
    if held {
        link.log("held", format!("held: {name} ({label}) is live on {who}; it goes in when it isn't"));
    } else {
        link.log("applied", format!("{who} took {name} ({label})"));
    }
}

/// The director did not apply the change. A conflict stays until the person chooses; anything else is not sent again until the item changes.
pub(crate) fn on_nack(link: &Link, d: &Value) {
    let (area, item) = (d["area"].as_str().unwrap_or(""), d["item"].as_str().unwrap_or(""));
    let key = item_key(area, item);
    let name = d["name"].as_str().unwrap_or(item).to_string();
    let (code, reason) = (d["code"].as_str().unwrap_or(""), d["reason"].as_str().unwrap_or("").to_string());
    {
        let mut data = lock(&link.inner.data);
        let k = data.known.entry(key.clone()).or_default();
        k.name = name.clone();
        if code == "conflict" {
            k.conflict = Some(d["current"].as_u64().unwrap_or(0));
        } else {
            k.refused = d["hash"].as_str().map(str::to_string);
        }
    }
    clear_flight(link, &key);
    link.save_data();
    let who = director_name(link);
    let label = Area::from_id(area).map_or(area, |a| a.label());
    if code == "conflict" {
        link.log("rejected", format!("not applied: {name} ({label}), {reason} on {who}. Nothing was changed there."));
    } else {
        link.log("ignored", format!("not sent: {name} ({label}), {reason}"));
    }
}

/// The director's answer to a conflict: "mine" sends this PC's version again on top of the director's;
/// "dismiss" keeps the director's and stops asking.
pub(crate) async fn resolve_conflict(app: &Shared, area: &str, item: &str, choice: &str) -> Result<(), &'static str> {
    let key = item_key(area, item);
    let a = Area::from_id(area).ok_or("No such area.")?;
    let mine = a.get(app, item).await.map(|i| fingerprint(&i.content));
    let mut d = lock(&app.link.inner.data);
    let k = d.known.get_mut(&key).ok_or("Nothing to resolve.")?;
    let current = k.conflict.take().ok_or("Nothing to resolve.")?;
    match choice {
        "mine" => {
            k.v = current;
            k.refused = None;
        }
        "dismiss" => {
            if let Some(h) = mine {
                k.hash = h;
            }
        }
        _ => {
            k.conflict = Some(current);
            return Err("Choose mine or dismiss.");
        }
    }
    drop(d);
    app.link.save_data();
    Ok(())
}

/// "Send everything now": every item of the area goes to the director as a change, not only what changed.
pub(crate) async fn push_all(app: &Shared, area: &str) -> Result<usize, &'static str> {
    let a = Area::from_id(area).ok_or("No such area.")?;
    if !a.wired() {
        return Err("That area isn't carried between PCs yet.");
    }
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
    *lock(&link.inner.policy) = Some(d.clone());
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
    json!({ "segment": segment, "screen": screen, "message": message, "lights": crate::lighting::live_scene_name() })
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

/// Once a second: the director shows workers what is live and lets held changes in; a worker sends what it prepared.
pub(crate) async fn tick_loop(app: Shared) {
    let mut n: u64 = 0;
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        n += 1;
        match app.link.role() {
            Role::Director => {
                send_live(&app).await;
                if n % 2 == 0 && !app.link.paused() {
                    release_held(&app).await;
                }
            }
            Role::Worker if n % 3 == 0 => scan_and_send(&app).await,
            _ => {}
        }
    }
}
