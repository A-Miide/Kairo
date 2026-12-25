//! Live areas: the PC that runs each part of the service (docs/LINKED_PCS.md, "Live areas").
//!
//! Director and worker say who owns the plan; a live area says who runs it. Each area has one PC that
//! runs it, the director unless it gives the area to a worker. The one live area is Lights: the director's
//! live lighting actions (a segment's look, a look pressed by hand, blackout, master, a chase) go to the
//! PC that runs the lights as a `cue`, and that PC tells the director what is up with a `state`.
//!
//! The balance: the order of service leads (every cue is taken), the PC that runs an area may step in by
//! hand at any time, and the next cue takes over again. The director can take an area back at any time.
//!
//! The network is not trusted to be there. Every cue is answered (`done`), and one with no answer within
//! `CUE_LIFE` is shown as missed, never sent again by itself: a blackout from a minute ago must not arrive in
//! the middle of a song. A cue that was held up on the way is refused by age. When the PC that runs the lights drops, its
//! lights hold their look and the area stays with it until a person takes it over, so two PCs never drive
//! the same lights. Only the PC that runs the lights sends them levels (`lights_here`).

use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::store::Role;
use super::Link;
use crate::util::{epoch_ms, lock};
use crate::Shared;

/// The live areas, in the order shown.
pub(crate) const LIVE_AREAS: [(&str, &str); 1] = [("lights", "Lights")];

fn label(area: &str) -> &'static str {
    LIVE_AREAS.iter().find(|(id, _)| *id == area).map_or("", |(_, l)| l)
}

/// How long a cue is good for: not answered by then it is missed, and older than this on arrival it isn't run.
pub(crate) const CUE_LIFE: Duration = Duration::from_secs(2);
/// How many pings the clocks are compared over.
const CLOCK_KEEP: usize = 30;
/// How many cues a worker remembers having taken.
const TAKEN_KEEP: usize = 32;

/// A cue sent to the PC that runs the lights and not yet settled.
pub(crate) struct Cue {
    n: u64,
    sent: Instant,
    at: u64,
    cue: Value,
    /// Why it didn't arrive. None while its answer may still come.
    missed: Option<String>,
}

/// The cues a newer one replaces: a look or a chase, blackout, brightness, a mood's colours.
fn group(cue: &Value) -> &'static str {
    match cue["kind"].as_str().unwrap_or("") {
        "blackout" => "blackout",
        "master" => "master",
        "colors" => "colors",
        _ => "look",
    }
}

/// A cue in the operator's words.
fn what(cue: &Value) -> String {
    let name = cue["name"].as_str().filter(|n| !n.is_empty());
    match cue["kind"].as_str().unwrap_or("") {
        "blackout" => if cue["on"] == false { "Blackout off".into() } else { "Blackout".into() },
        "master" => format!("Brightness {:.0}%", cue["level"].as_f64().unwrap_or(100.0)),
        "colors" => "The mood\u{2019}s colours".into(),
        "all" => cue["cues"].as_array().and_then(|c| c.iter().rev().find(|c| group(c) == "look")).map_or_else(|| "What is on the lights".into(), what),
        _ => name.unwrap_or("A look").to_string(),
    }
}

/// How the director's clock compares with this PC's, from its once-a-second pings. The two clocks needn't agree:
/// the quickest recent ping is the measure, and what took longer than that was held up on the way.
#[derive(Default)]
pub(crate) struct Clock(VecDeque<i64>);

impl Clock {
    /// Takes a ping sent at `at` (their clock), here at `now` (ours). How long it was held up, in ms.
    pub(crate) fn note(&mut self, at: u64, now: u64) -> u64 {
        self.0.push_back(now as i64 - at as i64);
        if self.0.len() > CLOCK_KEEP {
            self.0.pop_front();
        }
        self.late(at, now)
    }

    fn late(&self, at: u64, now: u64) -> u64 {
        self.0.iter().min().map_or(0, |best| (now as i64 - at as i64 - best).max(0) as u64)
    }
}

/// Where a live lighting action runs.
#[derive(Debug, PartialEq, Eq)]
pub enum LightsRoute {
    Here,
    /// On the worker with this id, connected or not.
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
        let s = lock(&self.inner.store);
        s.role == Role::Worker && s.runs.iter().any(|x| x == area)
    }

    /// Whether this PC is the one that sends the lights their levels.
    pub fn lights_here(&self) -> bool {
        let s = lock(&self.inner.store);
        match s.role {
            Role::Standalone => true,
            Role::Director => !s.owners.contains_key("lights"),
            Role::Worker => s.runs.iter().any(|x| x == "lights"),
        }
    }

    /// What the PC that runs the lights last said is up, when it isn't this one.
    pub fn lights_elsewhere(&self) -> Option<Value> {
        self.owner("lights").and_then(|_| lock(&self.inner.area_state).get("lights").cloned())
    }

    fn peer_name(&self, id: &str) -> String {
        lock(&self.inner.store).peer(id).map_or("That PC".to_string(), |p| p.name.clone())
    }

    pub fn lights_route(&self) -> LightsRoute {
        match self.role() {
            Role::Standalone => LightsRoute::Here,
            Role::Director => match self.owner("lights") {
                Some(p) => LightsRoute::Forward(p),
                None => LightsRoute::Here,
            },
            Role::Worker if self.runs("lights") => LightsRoute::Here,
            Role::Worker => LightsRoute::Refuse(format!("The lights run on {}. Ask there, or have this PC given Lights.", super::sync::director_name(self))),
        }
    }

    /// What the Lights view needs to say about another PC, or null when the lights are this PC's alone:
    /// on a director whose worker runs them, `{runsOn, connected, state, missed}`; on a worker that runs them,
    /// `{runsFor, connected}`; on one that doesn't, `{runsOn}`.
    pub fn lights_view(&self) -> Value {
        match self.lights_route() {
            LightsRoute::Forward(p) => json!({ "runsOn": self.peer_name(&p), "connected": self.connected(&p), "state": self.lights_elsewhere(), "missed": self.missed_json(), "old": self.old_kairo(&p) }),
            LightsRoute::Refuse(_) => json!({ "runsOn": super::sync::director_name(self) }),
            LightsRoute::Here if self.role() == Role::Worker => {
                let mut v = json!({ "runsFor": super::sync::director_name(self), "connected": self.director_id().is_some_and(|d| self.connected(&d)) });
                if let Some(plan) = lock(&self.inner.live).get("plan") {
                    v["plan"] = plan.clone();
                }
                v
            }
            LightsRoute::Here => Value::Null,
        }
    }

    /// On a worker: what its director has live, for the order of service card on this PC. Null on any other PC.
    pub(crate) fn director_live(&self) -> Value {
        let Some(id) = self.director_id() else { return Value::Null };
        let clock_off = lock(&self.inner.clock_off).contains(&id);
        let paused = self.paused() || lock(&self.inner.policy).as_ref().is_some_and(|p| p["paused"] == true);
        json!({ "director": super::sync::director_name(self), "connected": self.connected(&id), "clockOff": clock_off, "paused": paused, "live": lock(&self.inner.live).clone() })
    }

    /// Tells this PC's pages that what the director has live, or the link to it, changed.
    pub(crate) fn announce_live(&self) {
        if let Some(hub) = self.inner.hub.get() {
            hub.broadcast(json!({ "type": "link-live", "view": self.director_live() }));
        }
    }

    /// Tells this PC's pages that where the lights run, or what that PC reports, changed.
    pub(crate) fn announce_lights(&self) {
        if let Some(hub) = self.inner.hub.get() {
            hub.broadcast(json!({ "type": "lighting", "status": crate::lighting::status_with(self) }));
        }
    }

    // ── Cues to the PC that runs the lights ──

    /// Sends a live action there and waits for its answer (`on_done`), or says at once that it can't go.
    pub(crate) fn cue(&self, peer: &str, cue: Value) {
        let n = self.inner.cue_n.fetch_add(1, Ordering::SeqCst);
        let at = epoch_ms();
        let there = self.connected(peer);
        let missed = (!there).then(|| format!("{} was away", self.peer_name(peer)));
        let was = lock(&self.inner.cues).insert(group(&cue), Cue { n, sent: Instant::now(), at, cue: cue.clone(), missed: missed.clone() });
        if there {
            self.send(peer, CUE, numbered(cue, n, at));
            let link = self.clone();
            tokio::spawn(async move {
                tokio::time::sleep(CUE_LIFE).await;
                link.no_answer(n);
            });
        }
        if missed.is_some() || was.is_some_and(|c| c.missed.is_some()) {
            self.announce_lights();
        }
    }

    /// A cue's time is up. With no answer it is missed, unless that PC runs a Kairo that doesn't answer.
    fn no_answer(&self, n: u64) {
        let Some(peer) = self.owner("lights") else { return };
        let old = lock(&self.inner.conns).get(&peer).is_some_and(|c| c.old);
        let why = format!("no answer from {}", self.peer_name(&peer));
        let missed = {
            let mut cues = lock(&self.inner.cues);
            let Some(g) = cues.iter().find(|(_, c)| c.n == n && c.missed.is_none()).map(|(g, _)| *g) else { return };
            if old {
                cues.remove(g);
                return;
            }
            cues.get_mut(g).map(|c| {
                c.missed = Some(why.clone());
                what(&c.cue)
            })
        };
        if let Some(w) = missed {
            self.log("info", format!("{w} didn\u{2019}t reach the lights: {why}."));
            self.announce_lights();
        }
    }

    fn missed_json(&self) -> Value {
        lock(&self.inner.cues).values().filter_map(|c| c.missed.as_ref().map(|why| json!({ "what": what(&c.cue), "why": why }))).collect()
    }

    /// The operator's answer to missed cues: send them now, or leave the lights as they are.
    pub(crate) fn settle_missed(&self, send: bool) -> Result<(), String> {
        let Some(peer) = self.owner("lights") else { return Ok(()) };
        if send && !self.connected(&peer) {
            return Err(format!("{} isn\u{2019}t connected.", self.peer_name(&peer)));
        }
        let cues: Vec<Value> = {
            let mut c = lock(&self.inner.cues);
            let keys: Vec<&str> = c.iter().filter(|(_, c)| c.missed.is_some()).map(|(g, _)| *g).collect();
            keys.iter().filter_map(|g| c.remove(g)).map(|c| c.cue).collect()
        };
        if send {
            cues.into_iter().for_each(|c| self.cue(&peer, c));
        }
        self.announce_lights();
        Ok(())
    }

    /// On a director: gives an area to a worker, or takes it back (`peer` None). `hand` is the one to call for a
    /// person's choice: it takes what is on the lights along.
    pub(crate) fn set_owner(&self, area: &str, peer: Option<&str>) -> Result<(), &'static str> {
        self.set_owner_with(area, peer, None)
    }

    fn set_owner_with(&self, area: &str, peer: Option<&str>, start: Option<Value>) -> Result<(), &'static str> {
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
        lock(&self.inner.cues).clear();
        // What is live goes to the new one whole, even if it ran the lights before.
        lock(&self.inner.sent_live).clear();
        // The PC that stops first, then the one that starts.
        for p in before.iter().filter(|p| peer != Some(p.as_str())) {
            self.send_policy(p);
        }
        if let Some(p) = peer {
            self.send_policy_with(p, start);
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
                        json!({ "id": id, "label": label, "owner": owner, "connected": connected, "state": state.get(*id), "missed": self.missed_json(), "old": owner.is_some_and(|p| self.old_kairo(p)) })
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
/// Its answer to a cue: `{n, ok, why?}`.
pub(crate) const DONE: &str = "done";

fn numbered(mut cue: Value, n: u64, at: u64) -> Value {
    cue["n"] = json!(n);
    cue["at"] = json!(at);
    cue
}

/// The cues that put a reported state up again, at once (no fade: it is what the room already sees).
fn state_cues(s: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    if let Some(look) = s["look"].as_str() {
        out.push(json!({ "kind": "look", "name": look, "fade": 0.0 }));
    }
    if let Some(level) = s["master"].as_f64() {
        out.push(json!({ "kind": "master", "level": level }));
    }
    if let Some(c) = s.get("colors") {
        out.push(json!({ "kind": "colors", "colors": c }));
    }
    if s["chase"].is_object() {
        out.push(json!({ "kind": "chase", "id": s["chase"]["id"], "name": s["chase"]["name"], "action": "start" }));
    }
    if let Some(on) = s["blackout"].as_bool() {
        out.push(json!({ "kind": "blackout", "on": on }));
    }
    out
}

/// On a director: what is on the lights now, wherever they run, with what the service asked for since on top.
fn up_now(link: &Link) -> Vec<Value> {
    if link.owner("lights").is_none() {
        return state_cues(&crate::lighting::report());
    }
    let mut out = link.lights_elsewhere().map(|s| state_cues(&s)).unwrap_or_default();
    for c in lock(&link.inner.cues).values() {
        match c.cue["cues"].as_array() {
            Some(all) => out.extend(all.iter().cloned()),
            None => out.push(c.cue.clone()),
        }
    }
    out
}

/// On a director: a person gives an area to a worker, or takes it back (`peer` None; Take over when that PC is
/// away). What is on the lights goes along, so the room doesn't change when the PC that drives it does. The looks go
/// first, so that PC has the one that is up; the order of service and what is live follow (sync.rs `send_live`).
pub(crate) async fn hand(app: &Shared, area: &str, peer: Option<&str>) -> Result<(), String> {
    let link = &app.link;
    let owner = link.owner(area);
    if owner.as_deref() == peer && owner.is_some() {
        return Ok(());
    }
    let Some(p) = peer else {
        if owner.is_some() {
            for c in up_now(link) {
                if let Err(e) = crate::lighting::run_cue(app, &c).await {
                    link.log("info", format!("Taking the lights over: {e}."));
                }
            }
        }
        return link.set_owner(area, None).map_err(str::to_string);
    };
    if lock(&link.inner.store).peer(p).is_some() && !link.connected(p) {
        return Err(format!("{} isn\u{2019}t connected.", link.peer_name(p)));
    }
    // All of them, whatever went there before: that PC may have lost some since.
    link.forget_looks(p);
    super::sync::send_looks(app, p).await;
    let n = link.inner.cue_n.fetch_add(1, Ordering::SeqCst);
    let all = json!({ "kind": "all", "cues": up_now(link) });
    link.set_owner_with(area, peer, Some(numbered(all.clone(), n, epoch_ms()))).map_err(str::to_string)?;
    lock(&link.inner.cues).insert("look", Cue { n, sent: Instant::now(), at: epoch_ms(), cue: all, missed: None });
    crate::lighting::stop_chase();
    let l = link.clone();
    tokio::spawn(async move {
        tokio::time::sleep(CUE_LIFE).await;
        l.no_answer(n);
    });
    Ok(())
}

/// A worker that runs the lights is about to be unlinked: the director takes them back first.
pub(crate) async fn before_unlink(app: &Shared, peer: &str) {
    if app.link.owner("lights").as_deref() == Some(peer) {
        let _ = hand(app, "lights", None).await;
    }
}

/// On a worker: the lights are being handed to this PC. What is on them goes up here before this PC starts sending.
pub(crate) async fn on_start(app: &Shared, start: &Value) {
    if start.is_object() && app.link.role() == Role::Worker {
        run(app, start).await;
    }
}

/// Runs a cue and answers it.
async fn run(app: &Shared, d: &Value) {
    let link = &app.link;
    let mut why = None;
    for c in d["cues"].as_array().map_or(std::slice::from_ref(d), Vec::as_slice) {
        if let Err(e) = crate::lighting::run_cue(app, c).await {
            link.log("ignored", format!("ignored: {e}."));
            why.get_or_insert(e);
        }
    }
    answer(link, d, why);
    report(link);
}

/// Tells the director what became of a cue. A director from before cues were numbered isn't waiting for it.
fn answer(link: &Link, d: &Value, why: Option<String>) {
    let (Some(dir), Some(n)) = (link.director_id(), d["n"].as_u64()) else { return };
    link.send(&dir, DONE, json!({ "n": n, "ok": why.is_none(), "why": why.map(|w| w.replace("this PC", &link.name())) }));
}

/// On a director: the answer to a cue, from the PC that runs the lights. One that comes after it was given up still settles it.
pub(crate) fn on_done(link: &Link, peer: &str, d: &Value) {
    if link.owner("lights").as_deref() != Some(peer) {
        return;
    }
    let why = (d["ok"] != true).then(|| d["why"].as_str().unwrap_or("it didn\u{2019}t work there").chars().take(200).collect::<String>());
    let shown = {
        let mut cues = lock(&link.inner.cues);
        let Some(g) = cues.iter().find(|(_, c)| d["n"].as_u64() == Some(c.n)).map(|(g, _)| *g) else { return };
        match why {
            None => cues.remove(g).is_some_and(|c| c.missed.is_some()),
            Some(w) => {
                if let Some(c) = cues.get_mut(g) {
                    c.missed = Some(w);
                }
                true
            }
        }
    };
    if shown {
        link.announce_lights();
    }
}

/// A connection is up. On a director, the PC that runs the lights gets the cues that are still good; older ones
/// stay missed until a person settles them.
pub(crate) fn on_connect(link: &Link, peer: &str) {
    if link.owner("lights").as_deref() == Some(peer) {
        lock(&link.inner.returned).insert(peer.to_string());
        // A look sent as the connection broke may not have arrived: they are all gone through again.
        link.forget_looks(peer);
        let due: Vec<Value> = lock(&link.inner.cues).values().filter(|c| c.missed.is_none() && c.sent.elapsed() < CUE_LIFE).map(|c| numbered(c.cue.clone(), c.n, c.at)).collect();
        for c in due {
            link.send(peer, CUE, c);
        }
    }
    link.announce_lights();
}

/// On a worker: a live action from the director. Taken only for an area this PC runs, once, and only fresh.
pub(crate) async fn on_cue(app: &Shared, d: &Value) {
    let link = &app.link;
    let area = d["area"].as_str().unwrap_or("lights");
    if area != "lights" || !link.runs(area) {
        link.log("ignored", format!("ignored: a {} action from {}; this PC doesn't run them.", label(area).to_lowercase(), super::sync::director_name(link)));
        return;
    }
    if let Some(n) = d["n"].as_u64() {
        let again = {
            let mut t = lock(&link.inner.taken);
            let again = t.contains(&n);
            if !again {
                t.push_back(n);
                if t.len() > TAKEN_KEEP {
                    t.pop_front();
                }
            }
            again
        };
        if again {
            return answer(link, d, None);
        }
        let late = d["at"].as_u64().map_or(0, |at| lock(&link.inner.clock).late(at, epoch_ms()));
        if late > CUE_LIFE.as_millis() as u64 {
            link.log("ignored", format!("ignored: {} arrived {:.0} seconds late.", what(d), late as f64 / 1000.0));
            return answer(link, d, Some("it arrived too late".into()));
        }
    }
    run(app, d).await;
}

/// On a worker: tells the director what is up in each area it runs, when it changed.
pub(crate) fn report(link: &Link) {
    let Some(dir) = link.director_id() else { return };
    if !link.connected(&dir) || link.paused() {
        return;
    }
    let mut reports: BTreeMap<&str, Value> = BTreeMap::new();
    if link.runs("lights") {
        let mut r = crate::lighting::report();
        r["refused"] = lock(&link.inner.refused).values().map(|(f, why)| json!({ "name": f["name"], "why": why })).collect();
        reports.insert("lights", r);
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
    let now = &d["state"];
    let was = lock(&link.inner.area_state).insert(area.to_string(), now.clone());
    let first = lock(&link.inner.returned).remove(peer);
    // It came back with nothing up (Kairo was restarted there): the look the room had goes up again.
    if let Some(w) = was.as_ref().filter(|w| first && w["look"].is_string() && now["look"].is_null()) {
        lock(&link.inner.area_state).insert(area.to_string(), w.clone());
        let all = json!({ "kind": "all", "cues": up_now(link) });
        lock(&link.inner.cues).clear();
        link.log("info", format!("{} restarted: its lights are put back as they were.", link.peer_name(peer)));
        link.cue(peer, all);
        link.announce_lights();
        return;
    }
    // A missed cue that PC's operator has since put up by hand needs nothing more.
    let settled = {
        let mut cues = lock(&link.inner.cues);
        let before = cues.len();
        cues.retain(|_, c| c.missed.is_none() || !match c.cue["kind"].as_str().unwrap_or("") {
            "look" => now["look"].is_string() && c.cue["name"] == now["look"],
            "blackout" => c.cue["on"] == now["blackout"],
            "master" => c.cue["level"].as_f64().map(f64::round) == now["master"].as_f64(),
            _ => false,
        });
        cues.len() != before
    };
    if settled || was.as_ref() != Some(now) {
        link.announce_lights();
    }
}

/// On a director: the look the room sees, from the PC that runs the lights when one does.
pub(crate) fn lights_now(link: &Link) -> Option<String> {
    if link.owner("lights").is_some() {
        let s = link.lights_elsewhere()?;
        return if s["blackout"] == true { Some("Blackout".into()) } else { s["look"].as_str().map(str::to_string) };
    }
    crate::lighting::live_scene_name()
}

/// The other PC dropped. One that ran the lights keeps them: they hold their look until it is back or a person here
/// takes them over. A worker that runs them carries on.
pub(crate) fn on_drop(link: &Link, peer: &str, peer_name: &str) {
    if link.owner("lights").as_deref() == Some(peer) {
        link.log("info", format!("{peer_name} isn\u{2019}t answering. Its lights hold their look."));
    }
    link.announce_lights();
}
