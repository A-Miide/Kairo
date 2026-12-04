//! What a PC keeps about linking, in its own folder (`link/` under the app's data folder).
//!
//! `peers.json` holds this PC's identity, its role and the shared secrets. It is not in settings
//! (settings are exported and synced) and the folder is private to the user where the system allows.
//! `data.json` holds the version of each prepared item, the changes made and the newer versions waiting for a pick.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    /// Not linked to anyone.
    #[default]
    Standalone,
    /// Goes live. At most one in a group.
    Director,
    /// Prepares changes for the director. Never goes live.
    Worker,
}

impl Role {
    pub fn word(self) -> &'static str {
        match self {
            Role::Standalone => "standalone",
            Role::Director => "director",
            Role::Worker => "worker",
        }
    }
}

/// A PC this one is paired with.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Peer {
    pub id: String,
    pub name: String,
    /// The shared secret, hex. Never leaves this file, never shown.
    pub secret: String,
    /// Where a worker finds its director last: "192.168.1.20:7788".
    #[serde(default)]
    pub addr: Option<String>,
    /// What the other PC is: a worker of ours, or our director.
    pub role: Role,
    /// On a director, for a worker: the areas it accepts changes in. On a worker, for its director:
    /// the areas it sends changes in. Missing means off.
    #[serde(default)]
    pub areas: BTreeMap<String, bool>,
    /// On a director, for a worker: whether it is shown what is live.
    #[serde(default)]
    pub status: bool,
    /// On a director, for a worker: the areas whose current items are sent to it as a read-only copy. Missing means off.
    #[serde(default)]
    pub share: BTreeMap<String, bool>,
    #[serde(default)]
    pub paired_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Store {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub role: Role,
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub peers: Vec<Peer>,
}

pub(crate) const MAX_PEERS: usize = 8;

/// What the computer calls itself (the same name the network shows): the environment's, else `hostname`.
fn default_name() -> String {
    let from_env = ["COMPUTERNAME", "HOSTNAME", "HOST"].iter().find_map(|k| std::env::var(k).ok().filter(|v| !v.trim().is_empty()));
    let from_command = || crate::proc::Command::new("hostname").output().ok().and_then(|o| String::from_utf8(o.stdout).ok()).filter(|v| !v.trim().is_empty());
    from_env.or_else(from_command).map(|n| clean_name(n.trim_end_matches(".local"))).filter(|n| !n.is_empty()).unwrap_or_else(|| "This PC".into())
}

/// A PC's name as shown: one line, no control characters, at most 40 characters.
pub(crate) fn clean_name(s: &str) -> String {
    let n: String = s.chars().filter(|c| !c.is_control()).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ").chars().take(40).collect();
    n
}

pub(crate) fn dir(app_data: &Path) -> PathBuf {
    app_data.join("link")
}

fn make_private_dir(d: &Path) {
    let _ = std::fs::create_dir_all(d);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o700));
    }
}

impl Store {
    pub(crate) fn load(app_data: &Path) -> Store {
        let path = dir(app_data).join("peers.json");
        crate::util::read_store(&path, |b| serde_json::from_slice::<Store>(b).ok()).unwrap_or_else(|| Store { id: crate::util::random_hex(16), name: default_name(), role: Role::Standalone, paused: false, peers: Vec::new() })
    }

    pub(crate) fn save(&self, app_data: &Path) {
        let d = dir(app_data);
        make_private_dir(&d);
        match serde_json::to_vec_pretty(self) {
            Ok(b) => {
                if let Err(e) = crate::util::write_atomic(&d.join("peers.json"), &b) {
                    eprintln!("[Link] The link setup couldn't be saved: {e}");
                }
            }
            Err(e) => eprintln!("[Link] The link setup couldn't be saved: {e}"),
        }
    }

    pub(crate) fn peer(&self, id: &str) -> Option<&Peer> {
        self.peers.iter().find(|p| p.id == id)
    }

    pub(crate) fn peer_mut(&mut self, id: &str) -> Option<&mut Peer> {
        self.peers.iter_mut().find(|p| p.id == id)
    }
}

/// The version of one prepared item on the director.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Version {
    pub v: u64,
    pub hash: String,
    pub by: String,
    pub at: u64,
    /// The item's name when this version was taken (for showing it).
    #[serde(default)]
    pub name: String,
    /// A worker filled an empty slot or made a new item: shown as "ready", with who, until the director looks or edits it.
    #[serde(default)]
    pub ready: bool,
}

/// One change to the director's data, kept so it can be read and undone.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Change {
    pub id: u64,
    pub area: String,
    pub item: String,
    pub name: String,
    /// The PC that made it (its name then).
    pub by: String,
    pub at: u64,
    pub version: u64,
    /// applied, held, rejected or reverted.
    pub state: String,
    #[serde(default)]
    pub note: String,
    /// The change made an item that was not there.
    #[serde(default)]
    pub created: bool,
    /// The item before (None when it was new or too big to keep) and after, for reading and for undoing.
    #[serde(default)]
    pub before: Option<Value>,
    #[serde(default)]
    pub after: Option<Value>,
}

/// A worker's newer version of an item, kept beside the director's own until the director picks one.
/// Nothing in it has touched the director's data.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Staged {
    pub id: u64,
    pub area: String,
    pub item: String,
    pub name: String,
    pub from_id: String,
    pub from_name: String,
    /// The director's version the worker started from.
    pub base: u64,
    pub hash: String,
    pub content: Value,
    pub at: u64,
    /// Why it was not applied: "edited" (the director changed it meanwhile), "live" (on now), "started" or "passed" (its segment has begun or is over).
    pub why: String,
}

/// A worker's record of one item it sent: what the director has, and what is in the way.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(crate) struct Known {
    pub name: String,
    /// The director's version of the item when it last took it (0: never).
    pub v: u64,
    /// The fingerprint of the content the director has (or this PC started from).
    pub hash: String,
    /// Set when the director edited the item meanwhile: its version now.
    #[serde(default)]
    pub conflict: Option<u64>,
    /// A fingerprint the director refused for a reason other than a conflict; not sent again until the item changes.
    #[serde(default)]
    pub refused: Option<String>,
    /// Sent as a newer version: waiting for the director to pick.
    #[serde(default)]
    pub pending: bool,
}

/// On a worker: what the director's copy of an item last said (not its content: that went into this PC's own item).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(crate) struct DirItem {
    pub name: String,
    pub v: u64,
    pub hash: String,
    /// Its place in the director's list.
    #[serde(default)]
    pub pos: usize,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(crate) struct Data {
    #[serde(default)]
    pub versions: BTreeMap<String, Version>,
    #[serde(default)]
    pub history: Vec<Change>,
    #[serde(default)]
    pub staged: Vec<Staged>,
    #[serde(default)]
    pub known: BTreeMap<String, Known>,
    /// Areas whose starting point a worker has noted: what existed then is not sent.
    #[serde(default)]
    pub baselined: Vec<String>,
    /// On a worker: the director's copies seen, by `area/item`. An item that differs from this here is shown as differing.
    #[serde(default)]
    pub dir_copy: BTreeMap<String, DirItem>,
    #[serde(default)]
    pub next_id: u64,
}

pub(crate) const MAX_HISTORY: usize = 300;

impl Data {
    pub(crate) fn load(app_data: &Path) -> Data {
        crate::util::read_store(&dir(app_data).join("data.json"), |b| serde_json::from_slice::<Data>(b).ok()).unwrap_or_default()
    }

    pub(crate) fn save(&self, app_data: &Path) {
        let d = dir(app_data);
        make_private_dir(&d);
        if let Ok(b) = serde_json::to_vec(self) {
            if let Err(e) = crate::util::write_atomic(&d.join("data.json"), &b) {
                eprintln!("[Link] The link's changes couldn't be saved: {e}");
            }
        }
    }

    pub(crate) fn next(&mut self) -> u64 {
        self.next_id += 1;
        self.next_id
    }

    pub(crate) fn push_change(&mut self, c: Change) {
        self.history.push(c);
        if self.history.len() > MAX_HISTORY {
            let over = self.history.len() - MAX_HISTORY;
            self.history.drain(..over);
        }
    }
}

pub(crate) fn item_key(area: &str, item: &str) -> String {
    format!("{area}/{item}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_and_secrets_are_kept_between_runs() {
        let dir = crate::util::test_util::temp_dir("link-store");
        let mut s = Store::load(&dir);
        assert_eq!(s.id.len(), 32);
        assert_eq!(s.role, Role::Standalone);
        s.role = Role::Director;
        s.peers.push(Peer { id: "p".into(), name: "Booth".into(), secret: "010203".into(), addr: None, role: Role::Worker, areas: BTreeMap::new(), status: false, share: Default::default(), paired_at: 1 });
        s.save(&dir);
        let back = Store::load(&dir);
        assert_eq!((back.id.as_str(), back.role, back.peers.len()), (s.id.as_str(), Role::Director, 1));
        assert_eq!(back.peers[0].secret, "010203");
        assert!(back.peers[0].areas.is_empty(), "a new peer starts with every area off");
        // The secret is in link/, never in settings.json.
        assert!(!dir.join("settings.json").exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn names_are_one_clean_line() {
        assert_eq!(clean_name("  Sanctuary \n PC\t"), "Sanctuary PC");
        assert_eq!(clean_name(&"x".repeat(80)).len(), 40);
        assert_eq!(clean_name("a\u{7}b"), "ab");
    }
}
