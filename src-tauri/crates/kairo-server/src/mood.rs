//! The room's mood: the colours of what is on screen, shared so the lights and the other screens can follow.
//!
//! The PC that puts a slide up works the palette out of its look (`kairo_lighting::live::screen_palette`) and
//! publishes it here. The output pages tint their clips to it (display.html), the lights ease to its colour, and
//! another PC can send one in (`POST /api/mood`). The last mood is kept, so a window that opens later gets it.

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Map, Value};
use std::sync::Mutex;

use crate::util::bad_request;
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

/// Keeps a mood and tells the output pages. Returns false when it is the one already kept (nothing is sent).
pub fn set(app: &Shared, mood: Value) -> bool {
    {
        let mut last = crate::util::lock(&LAST);
        if last.as_ref() == Some(&mood) {
            return false;
        }
        *last = Some(mood.clone());
    }
    app.hub.remember_look_part("mood", &mood);
    app.hub.broadcast(json!({ "type": "look-update", "mood": mood }));
    true
}

/// A slide has gone up with this look: its palette becomes the room's mood. A look with no colour to read leaves it.
pub fn from_look(app: &Shared, look: &Value) {
    if let Some(p) = kairo_lighting::live::screen_palette(look) {
        if let Ok(v) = serde_json::to_value(p) {
            set(app, v);
        }
    }
}

/// The mood kept now, if any.
pub fn kept() -> Option<Value> {
    crate::util::lock(&LAST).clone()
}

/// The director's mood has reached this PC (it rides the director's status, link/sync.rs). The screens tint to it by
/// their own strength; the lights follow it only if this PC has been set to (`moodLights`).
pub async fn from_director(app: &Shared, raw: &Value) {
    let Some(mood) = clean(raw) else { return };
    if app.settings.get("moodLights").await == Some(json!(true)) {
        if let Some(c) = mood["primary"].as_str().and_then(kairo_lighting::model::parse_color) {
            crate::lighting::follow(c);
        }
    }
    set(app, mood);
}

async fn current() -> Json<Value> {
    Json(json!({ "mood": kept() }))
}

/// Another PC (or a test) sets the mood: the screens tint to it and the lights follow its primary colour.
async fn receive(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    use axum::response::IntoResponse;
    let Some(mood) = clean(&body) else { return bad_request("A mood needs a primary colour like #336699.") };
    if let Some(c) = mood["primary"].as_str().and_then(kairo_lighting::model::parse_color) {
        crate::lighting::follow(c);
    }
    let changed = set(&app, mood);
    Json(json!({ "ok": true, "changed": changed })).into_response()
}

pub fn router() -> Router<Shared> {
    Router::new().route("/api/mood", get(current).post(receive))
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
