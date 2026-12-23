//! Linked PCs: several PCs on the same network, one of them the director.
//!
//! The director goes live: it is the only PC that starts a segment, fires lights or puts anything on
//! screen. The others are workers that prepare things for it (the order of service, the lights'
//! looks, setlists) so the person at the director stays focused. A worker's change is a change to the
//! director's data, never to what is live, and only in areas the director has switched on for that
//! worker. Read docs/LINKED_PCS.md first.
//!
//! - `proto`: signed frames. `guard`: the one guard, and what a worker may say.
//! - `pairing`: the six-digit code. `store`: what is kept on disk.
//! - `areas`: the data each area prepares. `sync`: versions, changes taken or refused, the director's copy.
//! - `net`: the listener, the worker's connection and its reconnecting. `discovery`: mDNS.
//! - `live`: live areas, the PC that runs each part of the service (lights for now).
//! - `api`: what Kairo's own pages call.

mod api;
mod areas;
mod discovery;
mod guard;
mod live;
mod net;
mod pairing;
mod proto;
mod store;
mod sync;
#[cfg(test)]
mod tests;

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex};

use serde_json::Value;
use tokio::sync::mpsc;

use crate::util::lock;
use crate::Shared;

pub(crate) use api::router;
pub use live::LightsRoute;
pub use store::Role;
pub(crate) use sync::send_looks;
use store::{Data, Store};

/// How many lines of the recent-actions log are kept.
const LOG_MAX: usize = 60;

pub(crate) struct LogEntry {
    pub at: u64,
    /// info, applied, ignored or rejected.
    pub kind: &'static str,
    pub text: String,
}

/// A live connection to a peer: frames to send, as (type, data).
pub(crate) struct Conn {
    pub tx: mpsc::Sender<(String, Value)>,
    pub gen: u64,
    /// It runs a Kairo from before cues were answered (4.9.1 and older): nothing is waited for.
    pub old: bool,
}

pub(crate) struct Listen {
    pub port: u16,
    pub task: tokio::task::JoinHandle<()>,
}

/// A PC seen on the network.
#[derive(Clone)]
pub(crate) struct Found {
    pub full: String,
    pub id: String,
    pub name: String,
    pub addr: String,
    /// Every private address it gave, `addr` among them.
    pub addrs: Vec<String>,
    pub seen: std::time::Instant,
}

pub(crate) struct Inner {
    pub dir: PathBuf,
    pub port_pref: u16,
    pub store: Mutex<Store>,
    pub data: Mutex<Data>,
    pub conns: Mutex<HashMap<String, Conn>>,
    pub log: Mutex<VecDeque<LogEntry>>,
    pub pairing: Mutex<pairing::Pairing>,
    pub nonces: Mutex<guard::NonceCache>,
    pub listen: Mutex<Option<Listen>>,
    pub found: Mutex<HashMap<String, Found>>,
    pub mdns: Mutex<Option<mdns_sd::ServiceDaemon>>,
    pub browsing: std::sync::atomic::AtomicBool,
    /// On a worker: the areas the director says it accepts from this PC.
    pub policy: Mutex<Option<Value>>,
    /// On a worker: what the director says is live (read-only).
    pub live: Mutex<Value>,
    /// On a director: the last live status sent to each worker.
    pub sent_live: Mutex<HashMap<String, String>>,
    /// On a director: the copies already sent to each worker ("peer|area/item" to "version:fingerprint").
    pub sent_copy: Mutex<HashMap<String, String>>,
    /// On a worker: changes sent and not yet answered ("area/item/hash").
    pub inflight: Mutex<HashSet<String>>,
    /// On a worker: the token each area had at its last read.
    pub scanned: Mutex<HashMap<String, String>>,
    pub gen: AtomicU64,
    /// The page's live socket, set at start: each log line also goes to the notification list.
    pub hub: std::sync::OnceLock<Arc<crate::hub::Hub>>,
    /// On a worker: the last state reported for each area it runs.
    pub sent_state: Mutex<HashMap<String, String>>,
    /// On a director: what the PC running each live area reports. Kept while that PC is away: its lights hold it.
    pub area_state: Mutex<HashMap<String, Value>>,
    /// On a director: the newest cue of each kind sent to the PC that runs the lights, until it is answered (live.rs).
    pub cues: Mutex<std::collections::BTreeMap<&'static str, live::Cue>>,
    /// Numbers the cues. Starts from the clock, so a restarted director never repeats one.
    pub cue_n: AtomicU64,
    /// On a director: a PC that has just connected and hasn't reported what is up yet.
    pub returned: Mutex<HashSet<String>>,
    /// On a worker: the cues already taken, so one sent twice runs once.
    pub taken: Mutex<VecDeque<u64>>,
    /// On a worker: the director's looks that couldn't come in (id to the frame and why).
    pub refused: Mutex<std::collections::BTreeMap<String, (Value, String)>>,
    /// On a worker: how the director's clock compares with this one, on the current connection.
    pub clock: Mutex<live::Clock>,
    /// The PCs whose clock is too far from this one's to link, until they connect.
    pub clock_off: Mutex<HashSet<String>>,
}

#[derive(Clone)]
pub struct Link {
    pub(crate) inner: Arc<Inner>,
}

impl Link {
    /// Reads this PC's link setup from the app's data folder. `port` is where a director listens (0: any free port).
    pub fn open(app_data: &std::path::Path, port: u16) -> Link {
        let mut store = Store::load(app_data);
        let repaired = normalize(&mut store);
        if repaired {
            store.save(app_data);
        }
        Link {
            inner: Arc::new(Inner {
                dir: app_data.to_path_buf(),
                port_pref: port,
                store: Mutex::new(store),
                data: Mutex::new(Data::load(app_data)),
                conns: Default::default(),
                log: Default::default(),
                pairing: Default::default(),
                nonces: Default::default(),
                listen: Default::default(),
                found: Default::default(),
                mdns: Default::default(),
                browsing: Default::default(),
                policy: Default::default(),
                live: Mutex::new(Value::Null),
                sent_live: Default::default(),
                sent_copy: Default::default(),
                inflight: Default::default(),
                scanned: Default::default(),
                gen: AtomicU64::new(1),
                hub: Default::default(),
                sent_state: Default::default(),
                area_state: Default::default(),
                cues: Default::default(),
                cue_n: AtomicU64::new(crate::util::epoch_ms() * 1000),
                returned: Default::default(),
                taken: Default::default(),
                refused: Default::default(),
                clock: Default::default(),
                clock_off: Default::default(),
            }),
        }
    }

    /// The port a director listens on: `KAIRO_LINK_PORT`, else 7788.
    pub fn default_port() -> u16 {
        std::env::var("KAIRO_LINK_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(7788)
    }

    pub fn role(&self) -> Role {
        lock(&self.inner.store).role
    }

    /// Why this PC may not go live, or None when it may. A worker prepares for its director and never
    /// starts anything itself (docs/LINKED_PCS.md).
    pub fn live_refusal(&self) -> Option<String> {
        (self.role() == Role::Worker).then(|| format!("This PC is a worker of {}. Only the director starts segments.", sync::director_name(self)))
    }

    pub(crate) fn self_id(&self) -> String {
        lock(&self.inner.store).id.clone()
    }

    pub(crate) fn name(&self) -> String {
        lock(&self.inner.store).name.clone()
    }

    pub(crate) fn paused(&self) -> bool {
        lock(&self.inner.store).paused
    }

    pub(crate) fn secret_of(&self, peer: &str) -> Option<Vec<u8>> {
        lock(&self.inner.store).peer(peer).and_then(|p| proto::unhex(&p.secret))
    }

    pub(crate) fn fresh_nonce(&self, key: String, now: u64) -> bool {
        lock(&self.inner.nonces).fresh(key, now)
    }

    pub(crate) fn save_store(&self) {
        lock(&self.inner.store).save(&self.inner.dir);
    }

    pub(crate) fn save_data(&self) {
        lock(&self.inner.data).save(&self.inner.dir);
    }

    pub(crate) fn log(&self, kind: &'static str, text: impl Into<String>) {
        let (at, text) = (crate::util::epoch_ms(), text.into());
        {
            let mut l = lock(&self.inner.log);
            l.push_back(LogEntry { at, kind, text: text.clone() });
            while l.len() > LOG_MAX {
                l.pop_front();
            }
        }
        if let Some(hub) = self.inner.hub.get() {
            hub.broadcast(serde_json::json!({ "type": "notice", "source": "link", "kind": kind, "text": text, "at": at }));
        }
    }

    /// The other PC's clock is too far from this one's, so the two can't link. Logged once, not at every try.
    pub(crate) fn clock_differs(&self, peer: &str) {
        if !lock(&self.inner.clock_off).insert(peer.to_string()) {
            return;
        }
        let name = lock(&self.inner.store).peer(peer).map_or("the other PC".to_string(), |p| p.name.clone());
        self.log("rejected", format!("Can't link to {name}: the two PCs' clocks differ by more than 5 minutes. Set both to the right time."));
        self.announce_live();
    }

    pub(crate) fn connected(&self, peer: &str) -> bool {
        lock(&self.inner.conns).contains_key(peer)
    }

    /// Whether a connected PC has a Kairo from 4.9.1 or older.
    pub(crate) fn old_kairo(&self, peer: &str) -> bool {
        lock(&self.inner.conns).get(peer).is_some_and(|c| c.old)
    }

    /// Queues a frame for a connected peer. False when it isn't connected or can't keep up (it re-syncs on reconnect).
    pub(crate) fn send(&self, peer: &str, t: &str, d: Value) -> bool {
        lock(&self.inner.conns).get(peer).is_some_and(|c| c.tx.try_send((t.to_string(), d)).is_ok())
    }

    /// Ends the connection to a peer (the frames already queued still go).
    pub(crate) fn drop_conn(&self, peer: &str) {
        lock(&self.inner.conns).remove(peer);
        self.forget_copies(peer);
    }

    /// The one PC this worker takes its changes to, if it is a worker.
    pub(crate) fn director_id(&self) -> Option<String> {
        let s = lock(&self.inner.store);
        (s.role == Role::Worker).then(|| s.peers.iter().find(|p| p.role == Role::Director).map(|p| p.id.clone())).flatten()
    }

    pub fn set_name(&self, name: &str) -> Result<String, &'static str> {
        let n = store::clean_name(name);
        if n.is_empty() {
            return Err("Give this PC a name.");
        }
        lock(&self.inner.store).name = n.clone();
        self.save_store();
        Ok(n)
    }

    pub fn set_paused(&self, paused: bool) {
        lock(&self.inner.store).paused = paused;
        self.save_store();
        // The other side is told; what is live is sent again once resumed.
        lock(&self.inner.sent_live).clear();
        let peers: Vec<String> = lock(&self.inner.store).peers.iter().map(|p| p.id.clone()).collect();
        for p in peers {
            self.send_policy(&p);
        }
        self.announce_live();
        self.log("info", if paused { "Linking paused." } else { "Linking resumed." });
    }

    /// "Make this PC the director": the one explicit step. Refused on a worker, so a group never has two.
    pub(crate) fn make_director(&self) -> Result<(), &'static str> {
        let mut s = lock(&self.inner.store);
        match s.role {
            Role::Worker => Err("This PC is a worker. Unlink it from its director first."),
            Role::Director => Ok(()),
            Role::Standalone => {
                s.role = Role::Director;
                s.save(&self.inner.dir);
                drop(s);
                self.log("info", "This PC is now the director.");
                Ok(())
            }
        }
    }

    /// Removes a pairing on this side: the secret goes with it. A worker whose director goes is standalone again.
    /// Returns the peer's name.
    pub(crate) fn forget_peer(&self, id: &str) -> Option<String> {
        let name = {
            let mut s = lock(&self.inner.store);
            let i = s.peers.iter().position(|p| p.id == id)?;
            let gone = s.peers.remove(i);
            s.owners.retain(|_, p| p != id);
            if s.role == Role::Worker && s.peers.is_empty() {
                s.role = Role::Standalone;
                s.runs.clear();
            }
            s.save(&self.inner.dir);
            gone.name
        };
        self.drop_conn(id);
        lock(&self.inner.sent_live).remove(id);
        self.forget_copies(id);
        if self.role() != Role::Worker {
            *lock(&self.inner.policy) = None;
            *lock(&self.inner.live) = Value::Null;
        }
        self.log("info", format!("Unlinked from {name}."));
        self.announce_live();
        Some(name)
    }

    /// A director lets every worker go and becomes standalone again.
    pub(crate) fn step_down(&self) {
        let ids: Vec<String> = lock(&self.inner.store).peers.iter().map(|p| p.id.clone()).collect();
        for id in ids {
            self.send(&id, "unlink", Value::Null);
            self.forget_peer(&id);
        }
        let mut s = lock(&self.inner.store);
        if s.role == Role::Director {
            s.role = Role::Standalone;
            s.save(&self.inner.dir);
        }
        drop(s);
        lock(&self.inner.pairing).cancel();
        if let Some(l) = lock(&self.inner.listen).take() {
            l.task.abort();
        }
        self.log("info", "This PC is no longer the director.");
    }

    /// Switch for one area, for one peer: on a director "accept changes from this PC", on a worker "send changes".
    pub(crate) fn set_area(&self, peer: &str, area: &str, on: bool) -> Result<(), &'static str> {
        areas::Area::from_id(area).ok_or("No such area.")?;
        {
            let mut s = lock(&self.inner.store);
            let p = s.peer_mut(peer).ok_or("No such PC.")?;
            p.areas.insert(area.to_string(), on);
            s.save(&self.inner.dir);
        }
        // The worker is told at once what the director accepts now.
        self.send_policy(peer);
        Ok(())
    }

    /// "Send my copy to workers", for one area and one worker. Off by default.
    pub(crate) fn set_share(&self, peer: &str, area: &str, on: bool) -> Result<(), &'static str> {
        areas::Area::from_id(area).ok_or("No such area.")?;
        {
            let mut s = lock(&self.inner.store);
            let p = s.peer_mut(peer).ok_or("No such PC.")?;
            p.share.insert(area.to_string(), on);
            s.save(&self.inner.dir);
        }
        self.forget_copies(peer);
        self.send_policy(peer);
        Ok(())
    }

    /// The copies sent to a worker are sent again the next time it is due.
    pub(crate) fn forget_copies(&self, peer: &str) {
        let prefix = format!("{peer}|");
        lock(&self.inner.sent_copy).retain(|k, _| !k.starts_with(&prefix));
    }

    pub(crate) fn forget_looks(&self, peer: &str) {
        let prefix = format!("{peer}|lights/");
        lock(&self.inner.sent_copy).retain(|k, _| !k.starts_with(&prefix));
    }

    pub(crate) fn set_status_switch(&self, peer: &str, on: bool) -> Result<(), &'static str> {
        {
            let mut s = lock(&self.inner.store);
            let p = s.peer_mut(peer).ok_or("No such PC.")?;
            p.status = on;
            s.save(&self.inner.dir);
        }
        lock(&self.inner.sent_live).remove(peer);
        self.send_policy(peer);
        Ok(())
    }

    /// Tells a connected worker what the director accepts from it.
    pub(crate) fn send_policy(&self, peer: &str) {
        self.send_policy_with(peer, None);
    }

    /// The same, with what is on the lights when they are being handed over (live.rs `hand`).
    pub(crate) fn send_policy_with(&self, peer: &str, start: Option<Value>) {
        let old = self.old_kairo(peer);
        let mut d = {
            let s = lock(&self.inner.store);
            if s.role != Role::Director {
                return;
            }
            let Some(p) = s.peer(peer) else { return };
            let runs: Vec<&String> = s.owners.iter().filter(|(_, id)| *id == peer).map(|(a, _)| a).collect();
            let mut share = p.share.clone();
            if s.gave_lights(peer) && !old {
                share.insert("lights".into(), true);
            }
            serde_json::json!({ "areas": p.areas, "status": p.status || s.gave_lights(peer), "share": share, "runs": runs, "paused": s.paused })
        };
        if let Some(s) = start {
            d["start"] = s;
        }
        self.send(peer, "policy", d);
    }

    /// Starts what runs for the life of the server: a worker's connection to its director, and the
    /// housekeeping of both. A director listens from launch; nothing else opens a door.
    pub fn start(app: &Shared) {
        let _ = app.link.inner.hub.set(app.hub.clone());
        tokio::spawn(net::worker_loop(app.clone()));
        tokio::spawn(sync::tick_loop(app.clone()));
        if app.link.role() == Role::Director {
            let a = app.clone();
            tokio::spawn(async move {
                if let Err(e) = net::ensure_listener(&a).await {
                    eprintln!("[Link] Not listening for workers: {e}");
                }
            });
        }
    }
}

/// A group never has two directors: a setup that says otherwise (an edited file) is cut back to standalone.
/// True when it changed something.
fn normalize(s: &mut Store) -> bool {
    let ok = match s.role {
        Role::Standalone => s.peers.is_empty(),
        Role::Director => s.peers.iter().all(|p| p.role == Role::Worker),
        Role::Worker => s.peers.len() == 1 && s.peers[0].role == Role::Director,
    };
    if ok {
        let ran = s.runs.len();
        if s.role != Role::Worker {
            s.runs.clear();
        }
        // A live area can only be given to one of this director's workers.
        let before = s.owners.len();
        let keep: Vec<String> = if s.role == Role::Director { s.peers.iter().map(|p| p.id.clone()).collect() } else { Vec::new() };
        s.owners.retain(|area, p| keep.contains(p) && live::LIVE_AREAS.iter().any(|(id, _)| *id == area));
        return s.owners.len() != before || s.runs.len() != ran;
    }
    s.owners.clear();
    s.runs.clear();
    s.peers.clear();
    s.role = Role::Standalone;
    true
}

#[cfg(test)]
mod normalize_tests {
    use super::*;
    use store::Peer;

    fn peer(role: Role) -> Peer {
        Peer { id: "p".into(), name: "x".into(), secret: "00".into(), addr: None, role, areas: Default::default(), status: false, share: Default::default(), paired_at: 0 }
    }

    #[test]
    fn a_setup_with_two_directors_is_cut_back() {
        let mut s = Store { id: "i".into(), name: "n".into(), role: Role::Director, paused: false, peers: vec![peer(Role::Director)], owners: Default::default(), runs: Vec::new() };
        assert!(normalize(&mut s));
        assert_eq!((s.role, s.peers.len()), (Role::Standalone, 0));
        let mut ok = Store { id: "i".into(), name: "n".into(), role: Role::Worker, paused: false, peers: vec![peer(Role::Director)], owners: Default::default(), runs: Vec::new() };
        assert!(!normalize(&mut ok));
        let mut two = Store { id: "i".into(), name: "n".into(), role: Role::Worker, paused: false, peers: vec![peer(Role::Director), peer(Role::Director)], owners: Default::default(), runs: Vec::new() };
        assert!(normalize(&mut two));
    }

    #[test]
    fn an_area_that_isnt_there_is_never_given_away() {
        let owners = [("lights", "p"), ("timer", "p"), ("screens", "p")].into_iter().map(|(a, p)| (a.to_string(), p.to_string())).collect();
        let mut s = Store { id: "i".into(), name: "n".into(), role: Role::Director, paused: false, peers: vec![peer(Role::Worker)], owners, runs: Vec::new() };
        assert!(normalize(&mut s));
        assert_eq!(s.owners.keys().collect::<Vec<_>>(), ["lights"]);
    }
}
