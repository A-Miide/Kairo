//! Live areas: the PC that runs each part of the service (docs/LINKED_PCS.md, "Live areas").
//!
//! Director and worker say who owns the plan; a live area says who runs it. Each area has one PC that
//! runs it, the director unless it gives the area to a worker. The one live area is Lights: the director's
//! live lighting actions (a segment's look, a look pressed by hand, blackout, master, a chase) go to the
//! PC that runs the lights as a `cue`, and that PC tells the director what is up with a `state`.
//!
//! The balance: the order of service leads (every cue is taken), the PC that runs an area may step in by
//! hand at any time, and the next cue takes over again. The director can **Take back** an area at any time. A PC that runs an area and drops
//! gives it back to the director by itself: the next cue runs on the director.

use std::collections::BTreeMap;

use serde_json::{json, Value};

use super::store::Role;
use super::Link;
use crate::util::lock;
use crate::Shared;

/// The live areas, in the order shown.
pub(crate) const LIVE_AREAS: [(&str, &str); 1] = [("lights", "Lights")];

fn label(area: &str) -> &'static str {
    LIVE_AREAS.iter().find(|(id, _)| *id == area).map_or("", |(_, l)| l)
}

/// Where a live lighting action runs.
#[derive(Debug, PartialEq, Eq)]
pub enum LightsRoute {
    Here,
    /// On the worker with this id.
    Forward(String),
    /// Nowhere: this is a worker that doesn't run the lights.
    Refuse(String),
}

impl Link {
    /// On a director: the worker that runs an area, if one does.
    pub(crate) fn owner(&self, area: &str) -> Option<String> {
        lock(&self.inner.store).owners.get(area).cloned()
    }

    /// On a worker: whether the director has given it this area.
    pub(crate) fn runs(&self, area: &str) -> bool {
        lock(&self.inner.policy).as_ref().and_then(|p| p["runs"].as_array().map(|a| a.iter().any(|x| x == area))).unwrap_or(false)
    }

    pub fn lights_route(&self) -> LightsRoute {
        match self.role() {
            Role::Standalone => LightsRoute::Here,
            Role::Director => match self.owner("lights") {
                Some(p) if self.connected(&p) => LightsRoute::Forward(p),
                _ => LightsRoute::Here,
            },
            Role::Worker if self.runs("lights") => LightsRoute::Here,
            Role::Worker => LightsRoute::Refuse(format!("The lights run on {}. Ask there, or have this PC given Lights.", super::sync::director_name(self))),
        }
    }

    /// What the Lights view needs to say about another PC, or null when the lights are this PC's alone:
    /// on a director, `{runsOn, state}` while a connected worker runs them; on a worker that runs them,
    /// `{runsFor}`; on one that doesn't, `{runsOn}`.
    pub fn lights_view(&self) -> Value {
        match self.lights_route() {
            LightsRoute::Forward(p) => json!({ "runsOn": lock(&self.inner.store).peer(&p).map(|x| x.name.clone()), "state": lock(&self.inner.area_state).get("lights").cloned() }),
            LightsRoute::Refuse(_) => json!({ "runsOn": super::sync::director_name(self) }),
            LightsRoute::Here if self.role() == Role::Worker => json!({ "runsFor": super::sync::director_name(self) }),
            LightsRoute::Here => Value::Null,
        }
    }

    /// Tells this PC's pages that where the lights run, or what that PC reports, changed.
    pub(crate) fn announce_lights(&self) {
        if let Some(hub) = self.inner.hub.get() {
            hub.broadcast(json!({ "type": "lighting", "status": crate::lighting::status_with(self) }));
        }
    }

    /// On a director: gives an area to a worker, or takes it back (`peer` None).
    pub(crate) fn set_owner(&self, area: &str, peer: Option<&str>) -> Result<(), &'static str> {
        if !LIVE_AREAS.iter().any(|(id, _)| *id == area) {
            return Err("No such area.");
        }
        let before = {
            let mut s = lock(&self.inner.store);
            if s.role != Role::Director {
                return Err("Only the director gives out live areas.");
            }
            if let Some(p) = peer {
                if s.peer(p).is_none() {
                    return Err("No such PC.");
                }
            }
            let before = match peer {
                Some(p) => s.owners.insert(area.to_string(), p.to_string()),
                None => s.owners.remove(area),
            };
            s.save(&self.inner.dir);
            before
        };
        lock(&self.inner.area_state).remove(area);
        for p in before.iter().chain(peer.map(str::to_string).iter()) {
            self.send_policy(p);
        }
        let name = |id: &str| lock(&self.inner.store).peer(id).map_or("a PC".to_string(), |p| p.name.clone());
        match peer {
            Some(p) => self.log("info", format!("{} now run on {}.", label(area), name(p))),
            None => self.log("info", format!("{} are back on this PC.", label(area))),
        }
        self.announce_lights();
        Ok(())
    }

    /// What the pane shows about live areas: on a director, who runs each and what it reports; on a worker, the areas it runs.
    pub(crate) fn live_areas_json(&self) -> Value {
        match self.role() {
            Role::Director => {
                let owners = lock(&self.inner.store).owners.clone();
                let state = lock(&self.inner.area_state).clone();
                let areas: Vec<Value> = LIVE_AREAS
                    .iter()
                    .map(|(id, label)| {
                        let owner = owners.get(*id);
                        let connected = owner.is_some_and(|p| self.connected(p));
                        json!({ "id": id, "label": label, "owner": owner, "connected": connected, "state": if connected { state.get(*id).cloned() } else { None } })
                    })
                    .collect();
                json!(areas)
            }
            Role::Worker => {
                let areas: Vec<Value> = LIVE_AREAS.iter().filter(|(id, _)| self.runs(id)).map(|(id, label)| json!({ "id": id, "label": label })).collect();
                json!(areas)
            }
            Role::Standalone => json!([]),
        }
    }
}

/// A frame name the director sends for a live action. Kept here so the guard and this file agree.
pub(crate) const CUE: &str = "cue";
/// What the PC that runs an area reports back.
pub(crate) const STATE: &str = "state";
/// On a worker: a live action from the director. Taken only for an area this PC runs.
pub(crate) async fn on_cue(app: &Shared, d: &Value) {
    let link = &app.link;
    let area = d["area"].as_str().unwrap_or("lights");
    if area != "lights" || !link.runs(area) {
        link.log("ignored", format!("ignored: a {} action from {}; this PC doesn't run them.", label(area).to_lowercase(), super::sync::director_name(link)));
        return;
    }
    if let Err(e) = crate::lighting::run_cue(app, d).await {
        link.log("ignored", format!("ignored: {e}."));
    }
}

/// On a worker: tells the director what is up in each area it runs, when it changed.
pub(crate) fn report(link: &Link) {
    let Some(dir) = link.director_id() else { return };
    if !link.connected(&dir) || link.paused() {
        return;
    }
    let mut reports: BTreeMap<&str, Value> = BTreeMap::new();
    if link.runs("lights") {
        reports.insert("lights", crate::lighting::report());
    }
    for (area, r) in reports {
        let fp = super::proto::canonical(&r);
        if lock(&link.inner.sent_state).get(area) == Some(&fp) {
            continue;
        }
        if link.send(&dir, STATE, json!({ "area": area, "state": r })) {
            lock(&link.inner.sent_state).insert(area.to_string(), fp);
        }
    }
}

/// On a director: what a worker that runs an area reports. Taken only from the PC that runs it.
pub(crate) fn on_state(link: &Link, peer: &str, d: &Value) {
    let Some(area) = d["area"].as_str() else { return };
    if link.owner(area).as_deref() != Some(peer) {
        return;
    }
    let changed = lock(&link.inner.area_state).insert(area.to_string(), d["state"].clone()).as_ref() != Some(&d["state"]);
    if changed {
        link.announce_lights();
    }
}

/// On a director: the look the room sees, from the PC that runs the lights when one does.
pub(crate) fn lights_now(link: &Link) -> Option<String> {
    if link.owner("lights").is_some_and(|p| link.connected(&p)) {
        let s = lock(&link.inner.area_state).get("lights").cloned()?;
        return if s["blackout"] == true { Some("Blackout".into()) } else { s["look"].as_str().map(str::to_string) };
    }
    crate::lighting::live_scene_name()
}

/// On a director: a worker that ran an area dropped. Its areas are back here (quietly: the service carries on).
pub(crate) fn on_drop(link: &Link, peer: &str, peer_name: &str) {
    if link.role() != Role::Director {
        return;
    }
    let areas: Vec<String> = lock(&link.inner.store).owners.iter().filter(|(_, p)| *p == peer).map(|(a, _)| a.clone()).collect();
    for a in areas {
        lock(&link.inner.area_state).remove(&a);
        link.log("info", format!("{} are on this PC while {peer_name} is away.", label(&a)));
        link.announce_lights();
    }
}
