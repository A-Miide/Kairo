//! MIDI out: a slide or an item going live sends a MIDI cue to a tracks app, a lighting desk, a
//! keyboard or a video switcher (Settings → Integrations → MIDI → MIDI out).
//!
//! A cue is a note, a program change or a control change on a channel. The operator names cues in
//! Settings and puts them on slides and items (right-click → MIDI); `midi_out.js` sends the cue
//! when its slide or item goes live, with `POST /api/midi/send`. The output port is the setting
//! `midiOutput`; its connection is kept open and opened again if the device went away.

use std::sync::Mutex;
use std::time::Duration;

use axum::{extract::State, http::StatusCode, response::IntoResponse, routing::{get, post}, Json, Router};
use serde_json::{json, Value};

use crate::Shared;

/// How long a note is held before its note off: long enough for every app to see it.
const NOTE_HOLD: Duration = Duration::from_millis(80);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Note,
    Program,
    Control,
}

/// One cue. Channel 1-16; number and value 0-127 (a note's velocity, a control's value).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cue {
    pub kind: Kind,
    pub channel: u8,
    pub number: u8,
    pub value: u8,
}

impl Cue {
    /// A cue from the page's JSON, checked: `{ kind: "note" | "program" | "control", channel, number, value }`.
    pub fn from_json(v: &Value) -> Result<Cue, String> {
        let kind = match v.get("kind").and_then(Value::as_str) {
            Some("note") => Kind::Note,
            Some("program") => Kind::Program,
            Some("control") => Kind::Control,
            _ => return Err("A MIDI cue is a note, a program change or a control change.".into()),
        };
        let num = |k: &str, lo: u64, hi: u64, d: u64| -> Result<u8, String> {
            match v.get(k) {
                None | Some(Value::Null) => Ok(d as u8),
                Some(x) => x.as_u64().filter(|n| (lo..=hi).contains(n)).map(|n| n as u8).ok_or_else(|| format!("The cue's {k} must be {lo} to {hi}.")),
            }
        };
        Ok(Cue { kind, channel: num("channel", 1, 16, 1)?, number: num("number", 0, 127, 0)?, value: num("value", 0, 127, 127)? })
    }

    /// The bytes to send, in order; a note is its note on, then its note off after `NOTE_HOLD`.
    pub fn messages(&self) -> Vec<Vec<u8>> {
        let ch = self.channel.clamp(1, 16) - 1;
        let (n, v) = (self.number & 0x7F, self.value & 0x7F);
        match self.kind {
            // A note on with velocity 0 is a note off to most receivers: velocity at least 1.
            Kind::Note => vec![vec![0x90 | ch, n, v.max(1)], vec![0x80 | ch, n, 0]],
            Kind::Program => vec![vec![0xC0 | ch, n]],
            Kind::Control => vec![vec![0xB0 | ch, n, v]],
        }
    }

    pub fn describe(&self) -> String {
        match self.kind {
            Kind::Note => format!("note {} on channel {}", self.number, self.channel),
            Kind::Program => format!("program {} on channel {}", self.number, self.channel),
            Kind::Control => format!("control {} = {} on channel {}", self.number, self.value, self.channel),
        }
    }
}

/// The open output: its port's name and id (a device that goes and comes back gets a new one), and the connection.
static OPEN: Mutex<Option<(String, String, midir::MidiOutputConnection)>> = Mutex::new(None);
static LAST: Mutex<Option<String>> = Mutex::new(None);

/// Every output port's name.
pub fn output_names() -> Vec<String> {
    crate::midi::watch_devices();
    let Ok(m) = midir::MidiOutput::new("Kairo") else { return Vec::new() };
    m.ports().iter().filter_map(|p| m.port_name(p).ok()).collect()
}


/// Opens `name`, or keeps it open. The device is looked for every time: the system takes a message for one that was
/// unplugged without an error, so a kept connection alone can't be trusted.
fn ready(slot: &mut Option<(String, String, midir::MidiOutputConnection)>, name: &str) -> Result<(), String> {
    crate::midi::watch_devices();
    let m = midir::MidiOutput::new("Kairo").map_err(|e| e.to_string())?;
    let Some(port) = m.ports().into_iter().find(|p| m.port_name(p).ok().as_deref() == Some(name)) else {
        *slot = None;
        return Err(format!("{name} isn't connected."));
    };
    let id = port.id();
    if slot.as_ref().map_or(true, |(n, i, _)| n != name || *i != id) {
        *slot = None;
        *slot = Some((name.to_string(), id, m.connect(&port, "kairo-out").map_err(|e| e.to_string())?));
    }
    Ok(())
}

/// Sends one message on `name`, opening it if needed, and once more on a fresh connection if the kept one failed.
fn send_bytes(name: &str, bytes: &[u8]) -> Result<(), String> {
    let mut slot = crate::util::lock(&OPEN);
    for _ in 0..2 {
        ready(&mut slot, name)?;
        if slot.as_mut().is_some_and(|(_, _, c)| c.send(bytes).is_ok()) {
            return Ok(());
        }
        *slot = None;
    }
    Err(format!("The message didn't reach {name}."))
}

/// Sends a cue on the chosen output (blocking: the note's hold sleeps).
pub fn send(name: &str, cue: Cue) -> Result<(), String> {
    send_messages(name, &cue.messages(), &cue.describe())
}

/// Sends messages in order with the note hold between them; `what` says what they were, for Settings.
pub fn send_messages(name: &str, msgs: &[Vec<u8>], what: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("Choose a MIDI output in Settings → Integrations → MIDI.".into());
    }
    for (i, m) in msgs.iter().enumerate() {
        if i > 0 {
            std::thread::sleep(NOTE_HOLD);
        }
        send_bytes(name, m)?;
    }
    *crate::util::lock(&LAST) = Some(format!("{what} to {name}"));
    Ok(())
}

pub fn router() -> Router<Shared> {
    Router::new()
        .route("/api/midi/outputs", get(|| async { Json(json!({ "outputs": tokio::task::spawn_blocking(output_names).await.unwrap_or_default(), "last": crate::util::lock(&LAST).clone() })) }))
        .route("/api/midi/send", post(send_route))
}

async fn send_route(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    let cue = match Cue::from_json(&body) {
        Ok(c) => c,
        Err(e) => return (StatusCode::BAD_REQUEST, Json(json!({ "message": e }))).into_response(),
    };
    let name = app.settings.str("midiOutput").await.unwrap_or_default();
    let what = cue.describe();
    match tokio::task::spawn_blocking(move || send(&name, cue)).await {
        Ok(Ok(())) => {
            crate::routes::write_debug_global("server:midi-out", json!({ "cue": what }));
            Json(json!({ "ok": true, "sent": what })).into_response()
        }
        Ok(Err(e)) => (StatusCode::CONFLICT, Json(json!({ "message": e }))).into_response(),
        Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "message": "The MIDI cue wasn't sent." }))).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cues_encode() {
        let note = Cue { kind: Kind::Note, channel: 16, number: 60, value: 100 };
        assert_eq!(note.messages(), vec![vec![0x9F, 60, 100], vec![0x8F, 60, 0]]);
        let quiet = Cue { kind: Kind::Note, channel: 1, number: 1, value: 0 };
        assert_eq!(quiet.messages()[0], vec![0x90, 1, 1], "velocity 0 would read as a note off");
        assert_eq!(Cue { kind: Kind::Program, channel: 2, number: 5, value: 0 }.messages(), vec![vec![0xC1, 5]]);
        assert_eq!(Cue { kind: Kind::Control, channel: 10, number: 7, value: 64 }.messages(), vec![vec![0xB9, 7, 64]]);
    }

    #[test]
    fn cues_are_checked() {
        let ok = Cue::from_json(&json!({ "kind": "program", "channel": 3, "number": 12 })).unwrap();
        assert_eq!(ok, Cue { kind: Kind::Program, channel: 3, number: 12, value: 127 });
        assert!(Cue::from_json(&json!({ "kind": "sysex" })).is_err());
        assert!(Cue::from_json(&json!({ "kind": "note", "channel": 0 })).is_err());
        assert!(Cue::from_json(&json!({ "kind": "note", "channel": 17 })).is_err());
        assert!(Cue::from_json(&json!({ "kind": "note", "number": 128 })).is_err());
        assert!(Cue::from_json(&json!({ "kind": "control", "value": -1 })).is_err());
    }

    #[test]
    fn no_output_chosen_is_said_plainly() {
        let e = send("", Cue { kind: Kind::Note, channel: 1, number: 1, value: 1 }).unwrap_err();
        assert!(e.contains("Choose a MIDI output"));
    }
}
