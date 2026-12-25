//! The setup: which switcher, which cameras, and each camera's saved shots. Kept in settings as `videoControl`.
//!
//! There is no password anywhere in it, and none is accepted: a field this doesn't name is dropped when the
//! setup is read.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::atem;
use crate::net::valid_host;
use crate::ptz::Position;

pub const MAX_CAMERAS: usize = 16;
pub const MAX_SHOTS: usize = 100;
const MAX_NAME: usize = 60;
/// Presets a camera's buttons can name (VISCA numbers them in one byte).
pub(crate) const MAX_PRESET: u16 = 255;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Setup {
    pub switcher: Switcher,
    pub cameras: Vec<Camera>,
}

/// An empty host is no switcher.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Switcher {
    pub host: String,
    pub port: u16,
}

impl Default for Switcher {
    fn default() -> Self {
        Switcher { host: String::new(), port: atem::PORT }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CameraKind {
    /// Canon's own control over HTTP (CR-N and other Canon PTZ cameras).
    Canon,
    /// VISCA over IP: Sony, BirdDog, newer PTZOptics, Panasonic in VISCA mode.
    #[default]
    ViscaUdp,
    /// VISCA over TCP: PTZOptics and most budget cameras.
    ViscaTcp,
}

impl CameraKind {
    pub fn default_port(self) -> u16 {
        match self {
            CameraKind::Canon => 80,
            CameraKind::ViscaUdp => 52381,
            CameraKind::ViscaTcp => 5678,
        }
    }

    /// Canon's control can't store a preset without the camera's admin login, which Kairo doesn't keep.
    pub fn stores_presets(self) -> bool {
        self != CameraKind::Canon
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Camera {
    pub id: String,
    pub name: String,
    pub kind: CameraKind,
    pub host: String,
    /// 0 in what is sent here means the usual port for the kind (`Setup::tidy`).
    pub port: u16,
    /// The switcher input this camera feeds: how Kairo knows it is live.
    pub switcher_input: Option<u16>,
    /// Some VISCA cameras count presets from 1 instead of 0.
    pub first_preset: u8,
    /// Names for the camera's own presets, by number from 1. A VISCA camera can't say which it holds, so only
    /// named ones are offered.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub preset_names: BTreeMap<u16, String>,
    /// Shots kept by Kairo, not on the camera, in button order.
    pub shots: Vec<Shot>,
}

/// Where a camera points, by name: in the camera's own units, so going back is exact.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Shot {
    pub id: String,
    pub name: String,
    #[serde(flatten)]
    pub position: Position,
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub(crate) fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.chars().count() <= MAX_NAME && !name.chars().any(char::is_control)
}

impl Setup {
    /// Trims what was typed and fills in what was left out: ids (from `new_id`), ports, names.
    pub fn tidy(&mut self, mut new_id: impl FnMut() -> String) {
        self.switcher.host = self.switcher.host.trim().to_string();
        for (i, c) in self.cameras.iter_mut().enumerate() {
            c.host = c.host.trim().to_string();
            c.name = c.name.trim().to_string();
            if c.name.is_empty() {
                c.name = format!("Camera {}", i + 1);
            }
            if c.id.is_empty() {
                c.id = new_id();
            }
            if c.port == 0 {
                c.port = c.kind.default_port();
            }
            c.preset_names.retain(|_, n| {
                *n = n.trim().to_string();
                !n.is_empty()
            });
            for (n, s) in c.shots.iter_mut().enumerate() {
                s.name = s.name.trim().to_string();
                if s.name.is_empty() {
                    s.name = format!("Shot {}", n + 1);
                }
                if s.id.is_empty() {
                    s.id = new_id();
                }
            }
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        const HOST: &str = "must be a device on this network: an address like 192.168.1.40, or its name";
        if !self.switcher.host.is_empty() && !valid_host(&self.switcher.host) {
            return Err(format!("The switcher's address {HOST}."));
        }
        if self.switcher.port == 0 {
            return Err("The switcher's port can't be 0.".into());
        }
        if self.cameras.len() > MAX_CAMERAS {
            return Err(format!("Kairo controls up to {MAX_CAMERAS} cameras."));
        }
        let mut ids = BTreeSet::new();
        for c in &self.cameras {
            if !valid_name(&c.name) {
                return Err(format!("A camera's name is 1 to {MAX_NAME} characters."));
            }
            let who = &c.name;
            if !valid_id(&c.id) || !ids.insert(&c.id) {
                return Err(format!("{who} needs an id of its own (letters, numbers and hyphens)."));
            }
            // A camera may be added before its address is known; it is left alone until it has one.
            if !c.host.is_empty() && !valid_host(&c.host) {
                return Err(format!("{who}'s address {HOST}."));
            }
            if c.port == 0 {
                return Err(format!("{who}'s port can't be 0."));
            }
            if c.switcher_input.is_some_and(|i| !(1..=999).contains(&i)) {
                return Err(format!("{who}'s switcher input is a number from 1 to 999."));
            }
            if c.first_preset > 1 {
                return Err(format!("{who} counts presets from 0 or from 1."));
            }
            if c.preset_names.iter().any(|(n, name)| !(1..=MAX_PRESET).contains(n) || !valid_name(name)) {
                return Err(format!("{who}'s preset names are for presets 1 to {MAX_PRESET}, up to {MAX_NAME} characters each."));
            }
            if c.shots.len() > MAX_SHOTS {
                return Err(format!("{who} can have up to {MAX_SHOTS} shots."));
            }
            let mut shots = BTreeSet::new();
            for s in &c.shots {
                if !valid_name(&s.name) {
                    return Err(format!("A shot's name is 1 to {MAX_NAME} characters."));
                }
                if !valid_id(&s.id) || !shots.insert(&s.id) {
                    return Err(format!("{who}'s shot \"{}\" needs an id of its own (letters, numbers and hyphens).", s.name));
                }
                if !s.position.in_range() {
                    return Err(format!("{who}'s shot \"{}\" points outside what a camera can do.", s.name));
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup(json: serde_json::Value) -> Result<Setup, String> {
        let mut s: Setup = serde_json::from_value(json).map_err(|e| e.to_string())?;
        let mut n = 0;
        s.tidy(|| {
            n += 1;
            format!("new-{n}")
        });
        s.validate().map(|()| s)
    }

    #[test]
    fn what_was_left_out_is_filled_in() {
        let s = setup(serde_json::json!({ "switcher": { "host": " 192.168.1.10 " }, "cameras": [
            { "host": "192.168.1.21", "kind": "canon", "switcherInput": 1, "shots": [{ "pan": -120, "tilt": 4, "zoom": 900 }] },
            { "name": "Left", "kind": "visca-tcp", "host": "cam-left.local" },
        ] }))
        .unwrap();
        assert_eq!((s.switcher.host.as_str(), s.switcher.port), ("192.168.1.10", 9910));
        assert_eq!((s.cameras[0].id.as_str(), s.cameras[0].name.as_str(), s.cameras[0].port), ("new-1", "Camera 1", 80));
        assert_eq!((s.cameras[0].shots[0].id.as_str(), s.cameras[0].shots[0].name.as_str()), ("new-2", "Shot 1"));
        assert_eq!(s.cameras[1].port, 5678);
        assert_eq!(serde_json::to_value(&s.cameras[0].shots[0]).unwrap(), serde_json::json!({ "id": "new-2", "name": "Shot 1", "pan": -120, "tilt": 4, "zoom": 900 }));
    }

    #[test]
    fn a_password_is_never_kept() {
        let s = setup(serde_json::json!({ "switcher": { "host": "" }, "password": "secret-1", "cameras": [{ "host": "10.0.0.2", "user": "admin", "password": "secret-2" }] })).unwrap();
        assert!(!serde_json::to_string(&s).unwrap().contains("secret"));
    }

    #[test]
    fn a_setup_that_could_do_harm_is_refused() {
        let cam = |extra: serde_json::Value| {
            let mut c = serde_json::json!({ "id": "a", "name": "A", "host": "10.0.0.2" });
            c.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            setup(serde_json::json!({ "cameras": [c] }))
        };
        assert!(cam(serde_json::json!({})).is_ok());
        for bad in [
            serde_json::json!({ "host": "http://10.0.0.2/x" }),
            serde_json::json!({ "host": "admin:pw@10.0.0.2" }),
            serde_json::json!({ "host": "8.8.8.8" }),
            serde_json::json!({ "id": "../a" }),
            serde_json::json!({ "id": "a.js" }),
            serde_json::json!({ "switcherInput": 0 }),
            serde_json::json!({ "firstPreset": 2 }),
            serde_json::json!({ "port": 70000 }),
            serde_json::json!({ "kind": "rtsp" }),
            serde_json::json!({ "name": "x".repeat(61) }),
            serde_json::json!({ "presetNames": { "0": "Zero" } }),
            serde_json::json!({ "shots": [{ "pan": 900000 }] }),
            serde_json::json!({ "shots": [{ "id": "s" }, { "id": "s" }] }),
        ] {
            assert!(cam(bad.clone()).is_err(), "{bad}");
        }
        assert!(setup(serde_json::json!({ "switcher": { "host": "example.com/x" } })).is_err());
        assert!(setup(serde_json::json!({ "cameras": [{ "id": "a" }, { "id": "a" }] })).is_err());
        assert!(setup(serde_json::json!({ "cameras": vec![serde_json::json!({}); 17] })).is_err());
    }
}
