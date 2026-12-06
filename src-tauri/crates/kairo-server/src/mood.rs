//! The room's mood: the colours of what is on screen, kept so the director can share them with linked PCs.
//!
//! The PC that puts a slide up works the palette out of its look (`kairo_lighting::live::screen_palette`) and keeps it
//! here. The director's status carries it to workers (link/sync.rs), whose lights follow it if set to (`moodLights`).

use serde_json::{json, Map, Value};
use std::sync::Mutex;

use crate::Shared;

static LAST: Mutex<Option<Value>> = Mutex::new(None);

fn is_hex(v: &Value) -> bool {
    v.as_str().and_then(kairo_lighting::model::parse_color).is_some()
}

/// A mood from outside, cleaned: a `primary` colour is required; `secondary` and `text` are kept only if they are colours.
pub fn clean(raw: &Value) -> Option<Value> {
    if !is_hex(&raw["primary"]) {
        return None;
    }
    let mut m = Map::new();
    for k in ["primary", "secondary", "text"] {
        if is_hex(&raw[k]) {
            m.insert(k.to_string(), json!(raw[k].as_str().unwrap_or_default().to_lowercase()));
        }
    }
    Some(Value::Object(m))
}

/// Keeps a mood. Returns false when it is the one already kept.
pub fn set(mood: Value) -> bool {
    let mut last = crate::util::lock(&LAST);
    if last.as_ref() == Some(&mood) {
        return false;
    }
    *last = Some(mood);
    true
}

/// A slide has gone up with this look: its palette becomes the room's mood. A look with no colour to read leaves it.
pub fn from_look(look: &Value) {
    if let Some(p) = kairo_lighting::live::screen_palette(look) {
        if let Ok(v) = serde_json::to_value(p) {
            set(v);
        }
    }
}

/// The mood kept now, if any.
pub fn kept() -> Option<Value> {
    crate::util::lock(&LAST).clone()
}

/// The director's mood has reached this PC (it rides the director's status, link/sync.rs). The lights follow it only
/// if this PC has been set to (`moodLights`).
pub async fn from_director(app: &Shared, raw: &Value) {
    let Some(mood) = clean(raw) else { return };
    if app.settings.get("moodLights").await == Some(json!(true)) {
        if let Some(c) = mood["primary"].as_str().and_then(kairo_lighting::model::parse_color) {
            crate::lighting::follow(c);
        }
    }
    set(mood);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_mood_needs_a_real_primary_colour() {
        assert!(clean(&json!({})).is_none());
        assert!(clean(&json!({ "primary": "blue" })).is_none());
        let m = clean(&json!({ "primary": "#336699", "secondary": "nope", "text": "#FFEEDD", "extra": 1 })).unwrap();
        assert_eq!(m, json!({ "primary": "#336699", "text": "#ffeedd" }));
    }
}
