//! The things a worker prepares for the director, one area each. An area says how to list its items,
//! read one, write one, remove one, and whether one is live now. The link itself (sync.rs) knows
//! nothing else about the data.
//!
//! The areas: the order of service (segments), the lights' looks, the setlists (playlists file) and the moods
//! (the saved mood list, settings `clipGrid`).

use serde_json::{json, Map, Value};

use crate::Shared;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Area {
    Service,
    Lights,
    Setlists,
    Moods,
}

/// Moods before the order of service: a part names its mood, so the mood is there when the part arrives.
pub(crate) const AREAS: [Area; 4] = [Area::Moods, Area::Service, Area::Lights, Area::Setlists];

/// A change this big is not sent (it would be a deck with its pictures).
pub(crate) const MAX_CONTENT: usize = 200 * 1024;

/// How far the show has got with an item. A segment that has started or is over is frozen for workers.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Reach {
    NotYet,
    Live,
    Passed,
}

pub(crate) struct Item {
    pub id: String,
    pub name: String,
    pub content: Value,
}

/// An item id as another PC may name it: short, and nothing that is a path or markup.
pub(crate) fn valid_item_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

const SEGMENT_KEYS: [&str; 9] = ["themeId", "slideStyles", "scenes", "scenePace", "fixedAt", "included", "templateId", "light", "column"];

/// The most moods a PC keeps (clip_grid_logic.js MAX_COLUMNS).
const MAX_MOODS: usize = 64;

fn segment_item(s: &Value) -> Option<Item> {
    let id = s["id"].as_str()?.to_string();
    let mut o = Map::new();
    for k in SEGMENT_KEYS {
        if let Some(v) = s.get(k) {
            o.insert(k.into(), v.clone());
        }
    }
    let name = s["name"].as_str().unwrap_or("Segment").to_string();
    o.insert("name".into(), json!(name));
    if let Some(p) = s["trigger"]["params"].as_object() {
        o.insert("params".into(), Value::Object(p.clone()));
    }
    Some(Item { id, name, content: Value::Object(o) })
}

fn id_of(v: &Value) -> Option<String> {
    v["id"].as_str().map(str::to_string).or_else(|| v["id"].as_u64().map(|n| n.to_string()))
}

fn moods_of(grid: Option<&Value>) -> Vec<Value> {
    grid.and_then(|g| g["columns"].as_array()).cloned().unwrap_or_default()
}

/// A mood as another PC sent it: only the fields a mood has, each the kind it should be. The page cleans what is
/// inside them before it draws or plays anything (clip_grid_logic.js normalize).
fn clean_mood(id: &str, name: &str, content: &Value) -> Value {
    let mut o = Map::new();
    o.insert("id".into(), json!(id));
    o.insert("name".into(), json!(name));
    for (keys, ok) in [
        (&["themeId", "light", "midiCue"][..], Value::is_string as fn(&Value) -> bool),
        (&["sound", "colors", "every", "screens", "canvases", "midiTrigger", "cells"][..], Value::is_object),
        (&["lightsTake"][..], Value::is_boolean),
    ] {
        for k in keys {
            if let Some(v) = content.get(*k).filter(|v| v.is_null() || ok(v)) {
                o.insert((*k).into(), v.clone());
            }
        }
    }
    Value::Object(o)
}

/// Writes a mood into the saved list and tells this PC's pages, which hold the list too and would otherwise save
/// their old one over it. Nothing is put up: the screens change only when someone here or the service fires a mood.
async fn put_mood(app: &Shared, id: &str, name: &str, content: &Value) -> Result<(), String> {
    let mood = clean_mood(id, name, content);
    let grid = app
        .settings
        .update("clipGrid", |grid| {
            let mut grid = grid.filter(|g| g.is_object()).cloned().unwrap_or_else(|| json!({}));
            let mut moods = moods_of(Some(&grid));
            let full = moods.len() >= MAX_MOODS;
            match moods.iter_mut().find(|m| m["id"] == id) {
                Some(m) => *m = mood,
                None if full => return Err("There is no room for more moods.".into()),
                None => moods.push(mood),
            }
            grid["columns"] = Value::Array(moods);
            Ok(grid)
        })
        .await?;
    app.hub.broadcast(json!({ "type": "link-moods", "clipGrid": grid }));
    Ok(())
}

async fn playlists_read(app: &Shared) -> Vec<Value> {
    let p = crate::playlists::path(app);
    crate::util::blocking(move || crate::util::read_store(&p, |b| serde_json::from_slice::<Value>(b).ok().filter(|v| v["playlists"].is_array())))
        .await
        .ok()
        .flatten()
        .and_then(|d| d["playlists"].as_array().cloned())
        .unwrap_or_default()
}

async fn playlists_change(app: &Shared, f: impl FnOnce(&mut Vec<Value>) + Send + 'static) -> Result<(), String> {
    let p = crate::playlists::path(app);
    crate::util::blocking(move || {
        crate::playlists::update(&p, 64 * 1024 * 1024, |doc| {
            let list = doc["playlists"].as_array_mut().ok_or("No playlists are saved on this computer yet.")?;
            f(list);
            Ok(())
        })
        .map(|_| ())
    })
    .await?
}

impl Area {
    pub(crate) fn id(self) -> &'static str {
        match self {
            Area::Service => "service",
            Area::Lights => "lights",
            Area::Setlists => "setlists",
            Area::Moods => "moods",
        }
    }

    pub(crate) fn label(self) -> &'static str {
        match self {
            Area::Service => "Order of service",
            Area::Lights => "Lights",
            Area::Setlists => "Setlists",
            Area::Moods => "Moods",
        }
    }

    pub(crate) fn from_id(id: &str) -> Option<Area> {
        AREAS.into_iter().find(|a| a.id() == id)
    }

    /// Something cheap that changes when the area's data does, where reading it all is costly; None: always read.
    pub(crate) fn token(self, app: &Shared) -> Option<String> {
        match self {
            Area::Setlists => {
                let m = std::fs::metadata(crate::playlists::path(app)).ok()?;
                let t = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
                Some(format!("{}-{t}", m.len()))
            }
            _ => None,
        }
    }

    pub(crate) async fn items(self, app: &Shared) -> Vec<Item> {
        match self {
            Area::Service => app.segments.list().iter().filter_map(segment_item).collect(),
            Area::Lights => crate::lighting::scenes().into_iter().filter_map(|s| Some(Item { id: s["id"].as_str()?.to_string(), name: s["name"].as_str().unwrap_or("Look").to_string(), content: s })).collect(),
            Area::Setlists => playlists_read(app).await.into_iter().filter_map(|p| Some(Item { id: id_of(&p)?, name: p["name"].as_str().unwrap_or("Setlist").to_string(), content: p })).collect(),
            Area::Moods => moods_of(app.settings.get("clipGrid").await.as_ref()).into_iter().filter_map(|m| Some(Item { id: m["id"].as_str()?.to_string(), name: m["name"].as_str().unwrap_or("Mood").to_string(), content: m })).collect(),
        }
    }

    pub(crate) async fn get(self, app: &Shared, id: &str) -> Option<Item> {
        match self {
            Area::Service => app.segments.get(id).and_then(|s| segment_item(&s)),
            _ => self.items(app).await.into_iter().find(|i| i.id == id),
        }
    }

    /// Writes an item, new or changed. Never starts, calls or shows anything.
    pub(crate) async fn put(self, app: &Shared, id: &str, name: &str, content: &Value) -> Result<(), String> {
        if !content.is_object() {
            return Err("That change isn't in a form Kairo understands.".into());
        }
        match self {
            Area::Service => {
                let mut c = content.clone();
                c["name"] = json!(name);
                if app.segments.get(id).is_none() {
                    let mut opts = json!({ "id": id });
                    for k in ["themeId", "slideStyles", "scenes", "scenePace"] {
                        if let Some(v) = c.get(k) {
                            opts[k] = v.clone();
                        }
                    }
                    app.segments.add(name, &opts);
                }
                app.segments.update(id, &c).map(|_| ()).ok_or_else(|| "That segment couldn't be changed.".to_string())
            }
            Area::Lights => {
                let mut c = content.clone();
                c["id"] = json!(id);
                c["name"] = json!(name);
                crate::lighting::put_scene(app, c).await
            }
            Area::Setlists => {
                let (id, mut c) = (id.to_string(), content.clone());
                if c.get("id").is_none() {
                    c["id"] = json!(id);
                }
                playlists_change(app, move |list| match list.iter_mut().find(|p| id_of(p).as_deref() == Some(id.as_str())) {
                    Some(p) => *p = c,
                    None => list.push(c),
                })
                .await
            }
            Area::Moods => put_mood(app, id, name, content).await,
        }
    }

    /// Whether the show has reached the item. Only the order of service has a timeline (a segment is pending, live or done);
    /// a look is reached while it is the one lit, a mood while it is up. Everything else has no "time", so it is never reached.
    pub(crate) async fn reach(self, app: &Shared, id: &str) -> Reach {
        match self {
            Area::Service => match app.segments.get(id).as_ref().and_then(|s| s["status"].as_str()) {
                Some("live") => Reach::Live,
                Some("done") => Reach::Passed,
                _ => Reach::NotYet,
            },
            _ if self.is_live(app, id).await => Reach::Live,
            _ => Reach::NotYet,
        }
    }

    /// An empty slot: the item is there but nothing is set in it yet (no songs in a worship section, no items in a setlist).
    /// Filling it takes nothing from anyone.
    pub(crate) fn is_empty(self, content: &Value) -> bool {
        let blank = |v: &Value| match v {
            Value::Null => true,
            Value::String(s) => s.trim().is_empty(),
            Value::Array(a) => a.is_empty(),
            Value::Object(o) => o.is_empty(),
            _ => false,
        };
        let all_blank = |keys: &[&str]| keys.iter().all(|k| content.get(*k).map_or(true, blank));
        match self {
            Area::Service => all_blank(&["themeId", "slideStyles", "scenes", "included", "templateId", "light", "column"]),
            Area::Moods => all_blank(&["themeId", "light", "midiCue", "sound", "colors", "screens", "canvases", "cells"]) && content["every"]["layers"].as_object().map_or(true, Map::is_empty),
            Area::Setlists => all_blank(&["items"]),
            Area::Lights => all_blank(&["levels", "effect"]),
        }
    }

    /// Whether the item is on screen or lit right now. Only the director's own data answers.
    pub(crate) async fn is_live(self, app: &Shared, id: &str) -> bool {
        match self {
            Area::Service => app.segments.get(id).is_some_and(|s| s["status"] == "live"),
            Area::Lights => crate::lighting::live_scene_id().as_deref() == Some(id),
            Area::Moods => app.settings.get("moodUp").await.is_some_and(|m| m["id"] == id),
            _ => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app() -> Shared {
        crate::util::test_util::app(&crate::util::test_util::temp_dir("link-areas"), std::path::PathBuf::new())
    }

    #[test]
    fn item_ids_are_plain() {
        assert!(valid_item_id("3f2a-9b.c_d"));
        for bad in ["", "../x", "a/b", "a b", "<x>", &"x".repeat(65)] {
            assert!(!valid_item_id(bad), "{bad:?}");
        }
    }

    #[tokio::test]
    async fn a_segment_made_for_another_pc_keeps_its_id_and_a_change_reads_back() {
        let app = app();
        Area::Service.put(&app, "seg-1", "Worship", &json!({ "light": "warm", "params": { "durationSec": 900 } })).await.unwrap();
        let it = Area::Service.get(&app, "seg-1").await.unwrap();
        assert_eq!((it.id.as_str(), it.name.as_str(), it.content["light"].as_str()), ("seg-1", "Worship", Some("warm")));
        assert_eq!(it.content["params"]["durationSec"], 900);
        Area::Service.put(&app, "seg-1", "Worship set", &json!({ "light": "blue" })).await.unwrap();
        let it = Area::Service.get(&app, "seg-1").await.unwrap();
        assert_eq!((it.name.as_str(), it.content["light"].as_str()), ("Worship set", Some("blue")));
        assert!(!Area::Service.is_live(&app, "seg-1").await, "writing never starts a segment");
        app.segments.remove("seg-1");
        assert!(Area::Service.get(&app, "seg-1").await.is_none());
    }

    #[tokio::test]
    async fn setlists_are_read_and_written_in_the_playlists_file() {
        let app = app();
        std::fs::write(crate::playlists::path(&app), br#"{"playlists":[{"id":"a","name":"Sunday","items":[]}],"revision":1,"savedAt":1}"#).unwrap();
        Area::Setlists.put(&app, "b", "Midweek", &json!({ "name": "Midweek", "items": [1] })).await.unwrap();
        Area::Setlists.put(&app, "a", "Sunday", &json!({ "id": "a", "name": "Sunday 2", "items": [] })).await.unwrap();
        let items = Area::Setlists.items(&app).await;
        assert_eq!(items.iter().map(|i| i.name.as_str()).collect::<Vec<_>>(), ["Sunday 2", "Midweek"]);
        assert!(Area::Setlists.token(&app).is_some());
    }

    #[tokio::test]
    async fn reach_follows_the_segments_status_and_empty_slots_are_told_apart() {
        let app = app();
        Area::Service.put(&app, "seg-r", "Worship", &json!({ "params": { "mode": "duration", "durationSec": 60 } })).await.unwrap();
        assert_eq!(Area::Service.reach(&app, "seg-r").await, Reach::NotYet);
        app.segments.stop("seg-r", true);
        assert_eq!(Area::Service.reach(&app, "seg-r").await, Reach::Passed);
        assert!(Area::Service.is_empty(&json!({ "name": "Worship", "light": "", "scenes": [] })));
        assert!(!Area::Service.is_empty(&json!({ "name": "Worship", "light": "warm" })));
        assert!(Area::Setlists.is_empty(&json!({ "name": "Sunday", "items": [] })));
        assert!(!Area::Setlists.is_empty(&json!({ "items": [1] })));
    }

    #[tokio::test]
    async fn a_mood_joins_the_saved_list_and_nothing_goes_up() {
        let app = app();
        let grid = json!({ "version": 1, "columns": [{ "id": "a", "name": "Worship", "light": "warm" }] });
        app.settings.merge(Map::from_iter([("clipGrid".to_string(), grid)])).await;
        let screens = json!({ "d-not-here": { "layers": { "bible": false } } });
        Area::Moods.put(&app, "b", "Sermon", &json!({ "screens": screens, "themeId": 7, "extra": "<x>", "lightsTake": true })).await.unwrap();
        let got = Area::Moods.get(&app, "b").await.unwrap().content;
        assert_eq!(got, json!({ "id": "b", "name": "Sermon", "screens": screens, "lightsTake": true }), "only a mood's own fields, each of its kind");
        assert_eq!(Area::Moods.items(&app).await.len(), 2);
        assert_eq!(app.settings.get("clipGrid").await.unwrap()["version"], 1, "the rest of the list is kept");
        assert!(app.settings.get("moodUp").await.is_none() && app.settings.get("screenSetup").await.is_none(), "nothing went up and no screen changed");
        assert!(!Area::Moods.is_live(&app, "b").await);
        app.settings.merge(Map::from_iter([("moodUp".to_string(), json!({ "id": "b" }))])).await;
        assert_eq!(Area::Moods.reach(&app, "b").await, Reach::Live, "the mood that is up isn't changed from another PC");
        assert!(Area::Moods.is_empty(&json!({ "name": "Mood 1", "every": { "layers": {} }, "screens": {}, "cells": {}, "light": null })));
        assert!(!Area::Moods.is_empty(&got));
    }

    #[tokio::test]
    async fn a_parts_mood_travels_with_the_order_of_service() {
        let app = app();
        Area::Service.put(&app, "seg-m", "Worship", &json!({ "column": "a" })).await.unwrap();
        assert_eq!(Area::Service.get(&app, "seg-m").await.unwrap().content["column"], "a");
        app.segments.remove("seg-m");
    }

    #[tokio::test]
    async fn a_look_is_saved_without_being_called() {
        let app = app();
        let scene = json!({ "id": "link-test-look", "name": "Warm", "fade": 1.0, "levels": [], "effect": {} });
        Area::Lights.put(&app, "link-test-look", "Warm", &scene).await.unwrap();
        assert!(Area::Lights.get(&app, "link-test-look").await.is_some());
        assert!(!Area::Lights.is_live(&app, "link-test-look").await);
    }

    #[tokio::test]
    async fn a_look_brings_the_lights_it_names_and_a_clash_is_refused() {
        let app = app();
        let light = |id: &str| json!({ "id": id, "name": "Wash", "kind": "rgb", "model": "rgb-wash", "address": 500, "universe": 9, "group": "", "placed": true, "x": 0.5, "y": 0.5, "z": 0.7, "profile": null, "rdm": null });
        let look = |id: &str, fx: &str| json!({ "id": id, "name": "Blue", "fade": 1.0, "effect": {}, "levels": [{ "fixture": fx, "level": 60, "color": "#3355ff" }], "rig": [light(fx)] });
        Area::Lights.put(&app, "link-rig-look", "Blue", &look("link-rig-look", "fx-link-rig")).await.unwrap();
        let got = Area::Lights.get(&app, "link-rig-look").await.unwrap();
        assert_eq!(got.content["rig"][0]["id"], "fx-link-rig");
        // A light that overlaps one already here can't come in with a look: the look is refused, nothing changes.
        let mut clash = look("link-rig-clash", "fx-link-other");
        clash["rig"][0]["address"] = json!(501);
        let e = Area::Lights.put(&app, "link-rig-clash", "Blue", &clash).await.unwrap_err();
        assert!(e.contains("share a channel"), "{e}");
        assert!(Area::Lights.get(&app, "link-rig-clash").await.is_none());
    }

    #[tokio::test]
    async fn a_look_keeps_its_fingerprint_over_the_wire() {
        let app = app();
        let light = json!({ "id": "fx-link-wire", "name": "Wash", "kind": "rgb", "model": "rgb-wash", "address": 480, "universe": 9, "group": "", "placed": true, "x": 0.12, "y": 0.3, "z": 0.7, "profile": null, "rdm": null });
        let look = json!({ "id": "link-wire-look", "name": "Blue", "fade": 1.0, "effect": {}, "levels": [{ "fixture": "fx-link-wire", "level": 60, "color": "#3355ff" }], "rig": [light] });
        Area::Lights.put(&app, "link-wire-look", "Blue", &look).await.unwrap();
        let here = Area::Lights.get(&app, "link-wire-look").await.unwrap().content;
        let there: Value = serde_json::from_str(&serde_json::to_string(&here).unwrap()).unwrap();
        assert_eq!(super::super::proto::fingerprint(&here), super::super::proto::fingerprint(&there));
    }
}
