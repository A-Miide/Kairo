//! MIDI in: a track app's section markers move the current song's slides, its MIDI clock gives the
//! tempo (the guide track's "bars after the call"), and a note map runs Kairo's actions: clear a
//! layer, choose a playlist or item, put up a slide, run a macro.
//!
//! Off until the operator turns markers or the note map on (Settings → Integrations → MIDI). Kairo
//! then listens to every MIDI input on this computer, or the one chosen, and finds inputs plugged
//! in later. Only input: Kairo sends nothing to a MIDI device. What each message means is in
//! `midi_rules.rs`; markers become the guide track's `section-call`, the note map a
//! `midi-map` message the operator window runs (app_startup.js).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::midi_rules::{self, ClockTempo, MapFn, Marker, Msg};
use crate::Shared;

const SETTINGS_EVERY: Duration = Duration::from_secs(2);

#[derive(Clone, Default, PartialEq)]
struct Config {
    sections: bool,
    section_channel: u8,
    section_names: Vec<String>,
    map: bool,
    map_channel: u8,
    /// Each function's note; a function missing here is on its default note, null is off.
    map_notes: HashMap<String, Option<u8>>,
    /// The input heard ("" for all).
    source: String,
}

impl Config {
    fn note_for(&self, f: MapFn) -> Option<u8> {
        match self.map_notes.get(f.id()) {
            Some(n) => *n,
            None => Some(f.default_note()),
        }
    }
}

async fn config(app: &Shared) -> Config {
    let s = &app.settings;
    let channel = |v: Option<Value>, d: u8| v.and_then(|v| v.as_u64()).filter(|c| *c <= 16).map_or(d, |c| c as u8);
    let names = s.get("midiSectionNames").await.and_then(|v| v.as_array().cloned()).map(|a| a.iter().map(|n| n.as_str().unwrap_or("").to_string()).collect());
    let notes = s
        .get("midiMapNotes")
        .await
        .and_then(|v| v.as_object().cloned())
        .map(|o| o.into_iter().map(|(k, v)| (k, v.as_u64().filter(|n| *n <= 127).map(|n| n as u8))).collect())
        .unwrap_or_default();
    Config {
        sections: s.bool("midiSectionsEnabled").await.unwrap_or(false),
        section_channel: channel(s.get("midiSectionChannel").await, midi_rules::DEFAULT_SECTION_CHANNEL),
        section_names: names.unwrap_or_else(|| midi_rules::DEFAULT_SECTIONS.iter().map(|n| n.to_string()).collect()),
        map: s.bool("midiMapEnabled").await.unwrap_or(false),
        map_channel: channel(s.get("midiMapChannel").await, 1),
        map_notes: notes,
        source: s.str("midiSource").await.unwrap_or_default(),
    }
}

#[derive(Default)]
struct State {
    clock: ClockTempo,
    /// The inputs connected now.
    inputs: Vec<String>,
    /// The last message acted on: "Chorus (note 6, channel 16)".
    last: Option<String>,
    error: Option<String>,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);
/// Seconds since Kairo opened, for the clock.
static EPOCH: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();

fn secs() -> f64 {
    EPOCH.get_or_init(Instant::now).elapsed().as_secs_f64()
}

fn with_state<T>(f: impl FnOnce(&mut State) -> T) -> T {
    f(crate::util::lock(&STATE).get_or_insert_with(State::default))
}

/// The tempo from MIDI clock, while it arrives.
pub fn bpm() -> Option<f64> {
    with_state(|s| s.clock.bpm(secs()))
}

pub fn status() -> Value {
    let now = secs();
    with_state(|s| json!({ "inputs": s.inputs, "last": s.last, "error": s.error, "bpm": s.clock.bpm(now) }))
}

/// Every input port's name.
pub fn input_names() -> Vec<String> {
    let Ok(m) = midir::MidiInput::new("Kairo") else { return Vec::new() };
    m.ports().iter().filter_map(|p| m.port_name(p).ok()).collect()
}

/// One message from `input`, as the settings say.
fn handle(app: &Shared, cfg: &Mutex<Config>, input: &str, bytes: &[u8]) {
    let m = midi_rules::parse(bytes);
    match m {
        Msg::Clock => return with_state(|s| s.clock.tick(secs())),
        Msg::Start | Msg::Stop => return with_state(|s| s.clock.reset()),
        Msg::Continue | Msg::Other => return,
        _ => {}
    }
    let what = match m {
        Msg::NoteOn { channel, note, .. } => format!("note {note}, channel {channel}"),
        Msg::Program { channel, number } => format!("program {number}, channel {channel}"),
        _ => String::new(),
    };
    let cfg = crate::util::lock(cfg).clone();
    if cfg.sections {
        if let Some(mark) = midi_rules::marker(m, cfg.section_channel, &cfg.section_names) {
            let name = match &mark {
                Marker::Section(n) => Some(n.clone()),
                Marker::Next => None,
            };
            let said = name.clone().unwrap_or_else(|| "Next section".into());
            crate::routes::write_debug_global("server:midi-section", json!({ "name": name, "input": input, "message": what }));
            with_state(|s| s.last = Some(format!("{said} ({what})")));
            app.hub.broadcast(json!({ "type": "section-call", "name": name, "source": "midi" }));
            return;
        }
    }
    if cfg.map {
        if let Some((f, n)) = midi_rules::map_fn(m, cfg.map_channel, |f| cfg.note_for(f)) {
            crate::routes::write_debug_global("server:midi-map", json!({ "action": f.id(), "n": n, "input": input }));
            with_state(|s| s.last = Some(format!("{} ({what})", f.id())));
            let msg = if f.numbered() { json!({ "type": "midi-map", "action": f.id(), "n": n }) } else { json!({ "type": "remote", "action": f.id() }) };
            app.hub.broadcast(msg);
        }
    }
}

/// Runs for the life of the server, following the settings and the inputs plugged in.
pub async fn run(app: Shared) {
    let cfg: Arc<Mutex<Config>> = Arc::default();
    let mut open: HashMap<String, midir::MidiInputConnection<()>> = HashMap::new();
    loop {
        let want = config(&app).await;
        *crate::util::lock(&cfg) = want.clone();
        let on = want.sections || want.map;
        let ports = if on { tokio::task::spawn_blocking(input_names).await.unwrap_or_default() } else { Vec::new() };
        let wanted: Vec<String> = ports.into_iter().filter(|p| want.source.is_empty() || *p == want.source).collect();
        // Inputs gone, or no longer wanted.
        open.retain(|name, _| wanted.contains(name));
        // New ones.
        let new: Vec<String> = wanted.iter().filter(|n| !open.contains_key(*n)).cloned().collect();
        for name in &new {
            match connect(&app, name, cfg.clone()) {
                Ok(c) => {
                    eprintln!("[MIDI] listening to {name}");
                    open.insert(name.clone(), c);
                    with_state(|s| s.error = None);
                }
                Err(e) => {
                    eprintln!("[MIDI] {name}: {e}");
                    with_state(|s| s.error = Some(format!("{name}: {e}")));
                }
            }
        }
        let mut names: Vec<String> = open.keys().cloned().collect();
        names.sort();
        with_state(|s| s.inputs = names);
        tokio::time::sleep(SETTINGS_EVERY).await;
    }
}

fn connect(app: &Shared, name: &str, cfg: Arc<Mutex<Config>>) -> Result<midir::MidiInputConnection<()>, String> {
    let mut m = midir::MidiInput::new("Kairo").map_err(|e| e.to_string())?;
    // Clock arrives 48 times a second at 120 bpm: kept, not ignored.
    m.ignore(midir::Ignore::Sysex | midir::Ignore::ActiveSense);
    let port = m.ports().into_iter().find(|p| m.port_name(p).is_ok_and(|n| n == name)).ok_or("the input went away")?;
    let (app, input) = (app.clone(), name.to_string());
    m.connect(
        &port,
        "kairo-in",
        move |_, bytes, _| handle(&app, &cfg, &input, bytes),
        (),
    )
    .map_err(|e| e.to_string())
}
