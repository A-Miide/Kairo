//! Changes from a worker, and what the director does with them.
//!
//! Workers stage; nothing replaces the director's items silently. The director keeps a version number
//! per item, and a worker's change says which version it started from. What happens to it:
//!
//! - The item is not there (a new item) or is an empty slot (nothing set in it yet): it goes in at once
//!   and is marked "ready", with who made it.
//! - The item exists, its segment has not been reached, and the worker started from the director's
//!   current version: the worker updates it directly (a last-minute note to a segment still to come).
//! - Anything else (the director edited it meanwhile, or its segment is live or over): the worker's
//!   edit becomes a newer version kept beside the director's. The director sees a "newer version"
//!   badge, compares old and new, and picks one. Nothing of the director's is touched until then.
//!
//! A segment that has started or passed takes no direct change from any worker. The director's own pick
//! is the director's act: allowed for an upcoming or finished segment, refused while it is live.
//!
//! The other way, director to worker, is a read-only copy: with "Send my copy to workers" on for an area,
//! the director sends each item of it (with its version) so a worker has the current version to edit from.
//! A worker's deletions and reordering stay on that worker and are shown as differing from the director.
//!
//! Every applied change keeps what was there before, so the director can undo the last one per item.

use serde_json::{json, Value};

use super::areas::{valid_item_id, Area, Reach, AREAS, MAX_CONTENT};
use super::proto::{canonical, fingerprint};
use super::store::{item_key, Change, DirItem, Known, Role, Staged, Version};
use super::Link;
use crate::util::{epoch_ms, lock};
use crate::Shared;

/// A change's old and new content are kept for undo up to this size.
const MAX_KEPT: usize = 512 * 1024;
/// Newer versions waiting for a pick, in all and for one item.
const MAX_STAGED: usize = 200;
const MAX_STAGED_PER_ITEM: usize = 5;

#[derive(Debug, PartialEq)]
pub(crate) enum Outcome {
    /// Taken into the director's data. `ready`: it filled an empty slot or made a new item.
    Applied { version: u64, ready: bool },
    /// Kept as a newer version beside the director's, for the director to pick.
    Staged { why: &'static str },
    /// The item was removed on the director. `current` is 0.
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
                        // The director's own edit: a new version, and no longer "ready".
                        *v = Version { v: v.v + 1, hash: h, by: me, at: now, name: c.name.clone(), ready: false };
                        changed = true;
                    }
                    Some(_) => {}
                    None => {
                        d.versions.insert(key.clone(), Version { v: 1, hash: h, by: me, at: now, name: c.name.clone(), ready: false });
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

/// Applies one change to the director's data, or keeps it as a newer version, or says why not.
pub(crate) async fn apply(app: &Shared, area: Area, item: &str, name: &str, content: &Value, base: u64, from: (&str, &str)) -> Outcome {
    let (cur, ver) = observe(app, area, item).await;
    let current = ver.as_ref().map_or(0, |v| v.v);
    let Some(c) = &cur else {
        if base != 0 {
            record(app, area, item, name, from.1, 0, "rejected", "it was removed on the director", false, None, None);
            return Outcome::Conflict { current: 0, why: "it was removed on the director" };
        }
        return put_direct(app, area, item, name, content, current, from, cur, true).await;
    };
    if fingerprint(&c.content) == fingerprint(content) {
        return Outcome::Applied { version: current, ready: false };
    }
    let reach = area.reach(app, item).await;
    if reach == Reach::NotYet {
        let empty = area.is_empty(&c.content);
        if empty || base == current {
            return put_direct(app, area, item, name, content, current, from, cur, empty).await;
        }
    }
    let why = match reach {
        Reach::Live => "live",
        Reach::Passed => "passed",
        Reach::NotYet => "edited",
    };
    stage(app, area, item, name, content, base, from, why);
    Outcome::Staged { why }
}

/// Writes the change into the director's item and records it as the item's next version.
#[allow(clippy::too_many_arguments)]
async fn put_direct(app: &Shared, area: Area, item: &str, name: &str, content: &Value, current: u64, from: (&str, &str), before: Option<super::areas::Item>, ready: bool) -> Outcome {
    if let Err(e) = area.put(app, item, name, content).await {
        return Outcome::Invalid(e);
    }
    let after = area.get(app, item).await;
    let version = current + 1;
    {
        let mut d = lock(&app.link.inner.data);
        match &after {
            Some(a) => {
                d.versions.insert(item_key(area.id(), item), Version { v: version, hash: fingerprint(&a.content), by: from.1.to_string(), at: epoch_ms(), name: a.name.clone(), ready });
            }
            None => {
                d.versions.remove(&item_key(area.id(), item));
            }
        }
    }
    let created = before.is_none();
    record(app, area, item, name, from.1, version, "applied", if ready { "ready" } else { "" }, created, keep(before.map(|c| c.content)), keep(after.map(|a| a.content)));
    Outcome::Applied { version, ready }
}

/// Keeps a worker's edit as a newer version of the item. A worker's second edit replaces its first.
#[allow(clippy::too_many_arguments)]
fn stage(app: &Shared, area: Area, item: &str, name: &str, content: &Value, base: u64, from: (&str, &str), why: &str) {
    {
        let mut d = lock(&app.link.inner.data);
        d.staged.retain(|s| !(s.area == area.id() && s.item == item && s.from_id == from.0));
        while d.staged.iter().filter(|s| s.area == area.id() && s.item == item).count() >= MAX_STAGED_PER_ITEM || d.staged.len() >= MAX_STAGED {
            let Some(oldest) = d.staged.iter().enumerate().min_by_key(|(_, s)| s.at).map(|(i, _)| i) else { break };
            d.staged.remove(oldest);
        }
        let id = d.next();
        d.staged.push(Staged { id, area: area.id().into(), item: item.into(), name: name.into(), from_id: from.0.into(), from_name: from.1.into(), base, hash: fingerprint(content), content: content.clone(), at: epoch_ms(), why: why.into() });
    }
    let note = match why {
        "live" => "it is live now",
        "passed" => "its segment is over",
        _ => "it was edited on the director",
    };
    record(app, area, item, name, from.1, 0, "staged", note, false, None, None);
}

#[allow(clippy::too_many_arguments)]
fn record(app: &Shared, area: Area, item: &str, name: &str, by: &str, version: u64, state: &str, note: &str, created: bool, before: Option<Value>, after: Option<Value>) {
    {
        let mut d = lock(&app.link.inner.data);
        let id = d.next();
        d.push_change(Change { id, area: area.id().into(), item: item.into(), name: name.into(), by: by.into(), at: epoch_ms(), version, state: state.into(), note: note.into(), created, before, after });
    }
    app.link.save_data();
    let (kind, text) = match (state, note) {
        ("applied", "ready") => ("applied", format!("{}: {name} is ready, from {by}", area.label())),
        ("applied", _) => ("applied", format!("{}: {name} from {by}", area.label())),
        ("staged", _) => ("staged", format!("newer version of {name} from {by} ({note}). Pick one.")),
        _ => ("rejected", format!("not applied: {name} from {by} ({note})")),
    };
    app.link.log(kind, text);
}

fn reply_for(area: &str, item: &str, name: &str, hash: &str, o: &Outcome) -> (&'static str, Value) {
    let nack = |code: &str, reason: &str, current: u64| ("nack", json!({ "area": area, "item": item, "name": name, "hash": hash, "code": code, "reason": reason, "current": current }));
    match o {
        Outcome::Applied { version, ready } => ("ack", json!({ "area": area, "item": item, "name": name, "hash": hash, "version": version, "state": "applied", "ready": ready })),
        Outcome::Staged { why } => ("ack", json!({ "area": area, "item": item, "name": name, "hash": hash, "version": 0, "state": "staged", "why": why })),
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
    let outcome = apply(app, area, &item, &name, &d["content"], base, (peer_id, &peer_name)).await;
    reply_for(&area_id, &item, &name, &hash, &outcome)
}

/// The director picks: "use" puts the newer version in (the director's own act, undoable), "keep" keeps the director's
/// version and tells the worker.
pub(crate) async fn decide_staged(app: &Shared, id: u64, choice: &str) -> Result<(), String> {
    let s = lock(&app.link.inner.data).staged.iter().find(|s| s.id == id).cloned().ok_or("That version isn't waiting any more.")?;
    let area = Area::from_id(&s.area).ok_or("No such area.")?;
    match choice {
        "use" => {
            // Nothing on screen changes mid-service: an upcoming or finished segment can take it, a live one can't.
            if area.reach(app, &s.item).await == Reach::Live {
                return Err("It’s live now. Pick when it isn’t.".into());
            }
            let (cur, ver) = observe(app, area, &s.item).await;
            let current = ver.as_ref().map_or(0, |v| v.v);
            match put_direct(app, area, &s.item, &s.name, &s.content, current, (&s.from_id, &s.from_name), cur, false).await {
                Outcome::Applied { version, .. } => {
                    lock(&app.link.inner.data).staged.retain(|x| x.id != id);
                    app.link.save_data();
                    app.link.send(&s.from_id, "ack", json!({ "area": s.area, "item": s.item, "name": s.name, "hash": s.hash, "version": version, "state": "applied" }));
                    Ok(())
                }
                Outcome::Invalid(e) => Err(e),
                _ => Err("That couldn't be applied.".into()),
            }
        }
        "keep" => {
            lock(&app.link.inner.data).staged.retain(|x| x.id != id);
            app.link.save_data();
            app.link.log("info", format!("Kept the director's {} over the newer version from {}.", s.name, s.from_name));
            app.link.send(&s.from_id, "nack", json!({ "area": s.area, "item": s.item, "name": s.name, "hash": s.hash, "code": "declined", "reason": "the director kept its own version", "current": 0 }));
            Ok(())
        }
        _ => Err("Choose use or keep.".into()),
    }
}

/// What the director sees when it selects an item that has a newer version: its own and the newer one.
pub(crate) async fn compare(app: &Shared, id: u64) -> Option<Value> {
    let s = lock(&app.link.inner.data).staged.iter().find(|s| s.id == id).cloned()?;
    let area = Area::from_id(&s.area)?;
    let cur = area.get(app, &s.item).await;
    Some(json!({ "id": s.id, "area": s.area, "areaLabel": area.label(), "item": s.item, "name": s.name, "from": s.from_name, "at": s.at, "why": s.why,
        "current": cur.map(|c| c.content), "newer": s.content }))
}

/// The director has seen a "ready" item: the marker goes.
pub(crate) fn clear_ready(link: &Link, area: &str, item: &str) {
    if let Some(v) = lock(&link.inner.data).versions.get_mut(&item_key(area, item)) {
        v.ready = false;
    }
    link.save_data();
}

/// Per item, what the lists should flag: how many newer versions wait, and who made it ready.
pub(crate) fn flags(link: &Link, area: &str) -> std::collections::BTreeMap<String, Value> {
    let d = lock(&link.inner.data);
    let mut out = std::collections::BTreeMap::new();
    for s in d.staged.iter().filter(|s| s.area == area) {
        let e = out.entry(s.item.clone()).or_insert_with(|| json!({ "newer": 0 }));
        e["newer"] = json!(e["newer"].as_u64().unwrap_or(0) + 1);
        e["from"] = json!(s.from_name);
    }
    for (k, v) in d.versions.iter().filter(|(k, v)| v.ready && k.starts_with(&format!("{area}/"))) {
        let item = &k[area.len() + 1..];
        let e = out.entry(item.to_string()).or_insert_with(|| json!({ "newer": 0 }));
        e["ready"] = json!(v.by);
    }
    out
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

/// The director took the change, or kept it as a newer version for its person to pick.
pub(crate) fn on_ack(link: &Link, d: &Value) {
    let (area, item) = (d["area"].as_str().unwrap_or(""), d["item"].as_str().unwrap_or(""));
    let key = item_key(area, item);
    let (name, hash) = (d["name"].as_str().unwrap_or(item).to_string(), d["hash"].as_str().unwrap_or("").to_string());
    let staged = d["state"] == "staged";
    {
        let mut data = lock(&link.inner.data);
        let k = data.known.entry(key.clone()).or_default();
        k.name = name.clone();
        k.hash = hash;
        k.conflict = None;
        k.refused = None;
        k.pending = staged;
        if !staged {
            k.v = d["version"].as_u64().unwrap_or(k.v);
        }
    }
    clear_flight(link, &key);
    link.save_data();
    let who = director_name(link);
    let label = Area::from_id(area).map_or(area, |a| a.label());
    if staged {
        link.log("staged", format!("sent as a newer version: {name} ({label}). {who} picks which to keep"));
    } else if d["ready"] == true {
        link.log("applied", format!("{who} has {name} ({label}), marked ready"));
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
        k.pending = false;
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
    } else if code == "declined" {
        link.log("info", format!("{who} kept its own version of {name} ({label})"));
    } else {
        link.log("ignored", format!("not sent: {name} ({label}), {reason}"));
    }
}

/// The director's answer to an item it removed: "mine" sends this PC's version again on top of the director's;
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
    json!({ "segment": segment, "screen": screen, "message": message, "lights": crate::lighting::live_scene_name(), "mood": crate::mood::kept() })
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
    for area in AREAS.into_iter().filter(|a| a.wired() && shared.get(a.id()).copied().unwrap_or(false)) {
        for (pos, it) in area.items(app).await.into_iter().enumerate() {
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
            out.push((format!("{key}={mark}"), json!({ "area": area.id(), "item": it.id, "name": it.name, "v": v, "pos": pos, "content": it.content })));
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

/// A copy of one of the director's items arrives on a worker. It goes into this PC's own item only when that is safe:
/// - never seen here: the item is made;
/// - seen, and not edited here since: it is brought up to the director's version (and the next edit starts from it);
/// - edited here, or deleted here: left alone. It shows as differing, and an edit here goes to the director as a newer version.
/// Nothing goes live and nothing is sent back.
pub(crate) async fn on_copy(app: &Shared, d: &Value) {
    let link = &app.link;
    if link.paused() || link.role() != Role::Worker {
        return;
    }
    let (area_id, item) = (d["area"].as_str().unwrap_or(""), d["item"].as_str().unwrap_or(""));
    let Some(area) = Area::from_id(area_id).filter(|a| a.wired()) else { return };
    if !valid_item_id(item) || !d["content"].is_object() || canonical(&d["content"]).len() > MAX_CONTENT {
        return;
    }
    let name = super::store::clean_name(d["name"].as_str().unwrap_or(item));
    let (v, pos) = (d["v"].as_u64().unwrap_or(0), d["pos"].as_u64().unwrap_or(0) as usize);
    let key = item_key(area_id, item);
    let theirs = fingerprint(&d["content"]);
    let local = area.get(app, item).await;
    let (seen, known_hash) = {
        let data = lock(&link.inner.data);
        // An edit still waiting on the director's pick, or that it kept its own over, is this PC's work: never overwritten.
        (data.dir_copy.contains_key(&key), data.known.get(&key).filter(|k| !k.pending && k.refused.is_none() && k.conflict.is_none()).map(|k| k.hash.clone()))
    };
    let take = match &local {
        None => !seen,
        Some(l) => {
            let mine = fingerprint(&l.content);
            mine == theirs || known_hash.as_deref() == Some(mine.as_str())
        }
    };
    let mut hash = theirs;
    if take {
        if local.as_ref().is_some_and(|l| fingerprint(&l.content) == hash) {
            // Already the same.
        } else if area.put(app, item, &name, &d["content"]).await.is_err() {
            return;
        }
        if let Some(now) = area.get(app, item).await {
            hash = fingerprint(&now.content);
        }
        let mut data = lock(&link.inner.data);
        let k = data.known.entry(key.clone()).or_default();
        *k = Known { name: name.clone(), v, hash: hash.clone(), ..Default::default() };
        data.dir_copy.insert(key, DirItem { name: name.clone(), v, hash, pos });
        drop(data);
        lock(&link.inner.scanned).remove(area_id);
        if local.is_none() {
            link.log("info", format!("Got {name} from {}'s copy ({}).", director_name(link), area.label()));
        }
    } else {
        lock(&link.inner.data).dir_copy.insert(key, DirItem { name, v, hash, pos });
    }
    link.save_data();
}

/// The indices of a longest increasing run in `v` (the first one found).
fn longest_in_order(v: &[usize]) -> Vec<usize> {
    let n = v.len();
    let (mut len, mut prev) = (vec![1usize; n], vec![usize::MAX; n]);
    for i in 0..n {
        for j in 0..i {
            if v[j] < v[i] && len[j] + 1 > len[i] {
                len[i] = len[j] + 1;
                prev[i] = j;
            }
        }
    }
    let Some(mut at) = (0..n).max_by_key(|i| (len[*i], std::cmp::Reverse(*i))) else { return Vec::new() };
    let mut out = vec![at];
    while prev[at] != usize::MAX {
        at = prev[at];
        out.push(at);
    }
    out
}

/// On a worker: what differs from the director's copy. An item edited here, moved here or deleted here stays as it is here.
pub(crate) async fn differs(app: &Shared) -> Vec<Value> {
    let copy = lock(&app.link.inner.data).dir_copy.clone();
    let mut out = Vec::new();
    for area in AREAS.into_iter().filter(|a| a.wired()) {
        let prefix = format!("{}/", area.id());
        let mine: Vec<super::areas::Item> = area.items(app).await;
        // Order among the items both sides have: the longest run that is still in the director's order stays, the rest count as moved.
        let seq: Vec<(&str, usize)> = mine.iter().filter_map(|m| copy.get(&format!("{prefix}{}", m.id)).map(|c| (m.id.as_str(), c.pos))).collect();
        let kept = longest_in_order(&seq.iter().map(|(_, p)| *p).collect::<Vec<_>>());
        let moved: Vec<&str> = seq.iter().enumerate().filter(|(i, _)| !kept.contains(i)).map(|(_, (id, _))| *id).collect();
        for (k, c) in copy.iter().filter(|(k, _)| k.starts_with(&prefix)) {
            let id = &k[prefix.len()..];
            let state = match mine.iter().find(|m| m.id == id) {
                None => "deleted",
                Some(m) if fingerprint(&m.content) != c.hash => "changed",
                Some(_) if moved.contains(&id) => "moved",
                Some(_) => continue,
            };
            out.push(json!({ "area": area.id(), "areaLabel": area.label(), "item": id, "name": c.name, "state": state }));
        }
    }
    out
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
            Role::Worker if n % 3 == 0 => scan_and_send(&app).await,
            _ => {}
        }
    }
}
