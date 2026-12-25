//! MIDI in: a track app's section markers move the current song's slides, its MIDI clock gives the
//! tempo (the guide track's "bars after the call"), band cues taught with Learn move the live song,
//! and a note map runs Kairo's actions: clear a layer, choose a playlist or item, put up a slide,
//! run a macro.
//!
//! Off until the operator turns band cues, markers or the note map on (Settings → MIDI). Kairo
//! then listens to every MIDI input on this computer, or the one chosen, and finds inputs plugged
//! in later. This is input only; cues Kairo sends are `midi_out.rs`. What each message means is in
//! `midi_rules.rs`; markers become the guide track's `section-call`, the note map a
//! `midi-map` message the operator window runs (app_startup.js).

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::midi_rules::{self, Band, ClockTempo, MapFn, Marker, Msg};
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
    /// Lighting faders are mapped, or one is being learned.
    faders: bool,
    /// Cues that start from a note (`midiTrigger` on a cue in the Screens grid).
    cues: Vec<midi_rules::CueNote>,
    /// A cue's note is being learned (the Screens tab asked in the last half minute).
    learning: bool,
    /// Band cues are on, and what each was learned from.
    band_on: bool,
    band: Vec<midi_rules::BandCue>,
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
    let band_on = s.bool("midiBandEnabled").await.unwrap_or(false);
    let band = if band_on { band_cues(s.get("midiBandCues").await.as_ref()) } else { Vec::new() };
    Config {
        sections: s.bool("midiSectionsEnabled").await.unwrap_or(false),
        section_channel: channel(s.get("midiSectionChannel").await, midi_rules::DEFAULT_SECTION_CHANNEL),
        section_names: names.unwrap_or_else(|| midi_rules::DEFAULT_SECTIONS.iter().map(|n| n.to_string()).collect()),
        map: s.bool("midiMapEnabled").await.unwrap_or(false),
        map_channel: channel(s.get("midiMapChannel").await, midi_rules::DEFAULT_MAP_CHANNEL),
        map_notes: notes,
        source: s.str("midiSource").await.unwrap_or_default(),
        faders: crate::lighting::wants_midi(),
        cues: cue_notes(s.get("clipGrid").await.as_ref()),
        learning: learning_note() || learning_band(),
        band_on,
        band,
    }
}

/// The saved band cues: { id: { channel 1 to 16, number 0 to 127, program } }. Anything else is left out.
fn band_cues(saved: Option<&Value>) -> Vec<midi_rules::BandCue> {
    let Some(all) = saved.and_then(|v| v.as_object()) else { return Vec::new() };
    all.iter()
        .filter_map(|(id, c)| {
            let channel = c.get("channel")?.as_u64().filter(|n| (1..=16).contains(n))? as u8;
            let number = c.get("number")?.as_u64().filter(|n| *n <= 127)? as u8;
            let program = c.get("program").and_then(Value::as_bool).unwrap_or(false);
            Some(midi_rules::BandCue { id: id.clone(), channel, number, program })
        })
        .collect()
}

/// The notes cues listen for: each cue's `midiTrigger` { channel 0 to 16, note 0 to 127 }. Anything else is left out.
fn cue_notes(grid: Option<&Value>) -> Vec<midi_rules::CueNote> {
    let Some(cols) = grid.and_then(|g| g.get("columns")).and_then(|c| c.as_array()) else { return Vec::new() };
    cols.iter()
        .filter_map(|c| {
            let id = c.get("id")?.as_str().filter(|s| !s.is_empty() && s.len() <= 80)?;
            let t = c.get("midiTrigger")?;
            let note = t.get("note")?.as_u64().filter(|n| *n <= 127)? as u8;
            let channel = t.get("channel")?.as_u64().filter(|n| *n <= 16)? as u8;
            Some(midi_rules::CueNote { channel, note, cue: id.to_string() })
        })
        .collect()
}

/// While a cue's note is being learned the input is open whatever else is on; it times out so a forgotten Learn does not keep it open.
static LEARN_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);
const LEARN_FOR: Duration = Duration::from_secs(30);

fn learning_note() -> bool {
    crate::util::lock(&LEARN_UNTIL).is_some_and(|t| t > Instant::now())
}

/// The Screens tab's Learn button: listen for the next note for half a minute. Its answer is `lastNote` in `status()`.
pub fn learn_note() {
    *crate::util::lock(&LEARN_UNTIL) = Some(Instant::now() + LEARN_FOR);
    wake();
}

/// While a band cue is being learned, the next note or program change is kept for the page and does nothing else.
static BAND_LEARN_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);

fn learning_band() -> bool {
    crate::util::lock(&BAND_LEARN_UNTIL).is_some_and(|t| t > Instant::now())
}

/// Settings → MIDI's Learn (and its Cancel). Answers how many messages had been learned, so the page knows a new one.
pub fn learn_band(on: bool) -> u64 {
    *crate::util::lock(&BAND_LEARN_UNTIL) = on.then(|| Instant::now() + LEARN_FOR);
    wake();
    with_state(|s| s.learn_count)
}

/// Keeps `m` if a band cue is being learned. True when it was kept.
fn take_for_learn(m: Msg) -> bool {
    let Some(heard) = midi_rules::trigger(m) else { return false };
    let mut until = crate::util::lock(&BAND_LEARN_UNTIL);
    if !until.is_some_and(|t| t > Instant::now()) {
        return false;
    }
    *until = None;
    with_state(|s| {
        s.learned = Some(heard);
        s.learn_count += 1;
    });
    true
}

#[derive(Default)]
struct State {
    clock: ClockTempo,
    /// The inputs connected now.
    inputs: Vec<String>,
    /// The last message acted on: "Chorus (note 6, channel 16)".
    last: Option<String>,
    /// The last note played (channel, note) and how many there have been, so the page can see a new one.
    last_note: Option<(u8, u8)>,
    note_count: u64,
    /// The last message Learn kept for a band cue (channel, number, program change) and how many there have been.
    learned: Option<(u8, u8, bool)>,
    learn_count: u64,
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
    with_state(|s| json!({ "inputs": s.inputs, "last": s.last, "error": s.error, "bpm": s.clock.bpm(now), "lastNote": s.last_note.map(|(channel, note)| json!({ "channel": channel, "note": note, "count": s.note_count })), "learned": s.learned.map(|(channel, number, program)| json!({ "channel": channel, "number": number, "program": program, "count": s.learn_count })) }))
}

/// On macOS the list of MIDI devices only changes for this program on the run loop where its first
/// MIDI client was made. Without one, a device plugged in after launch is never seen; so the first
/// client is made on a thread kept for it, which runs that loop for the life of the program. MIDI in and MIDI out
/// both call this before they make a client of their own.
pub(crate) fn watch_devices() {
    #[cfg(target_os = "macos")]
    {
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| {
            #[link(name = "CoreFoundation", kind = "framework")]
            extern "C" {
                fn CFRunLoopRun();
            }
            let (made, wait) = std::sync::mpsc::channel();
            let spawned = std::thread::Builder::new().name("kairo-midi-devices".into()).spawn(move || {
                let client = midir::MidiInput::new("Kairo");
                let _ = made.send(());
                if client.is_ok() {
                    // SAFETY: runs this thread's own run loop; it returns only if the loop has nothing to watch.
                    unsafe { CFRunLoopRun() };
                }
                drop(client);
            });
            if spawned.is_ok() {
                let _ = wait.recv_timeout(Duration::from_secs(5));
            }
        });
    }
}

/// Every input port: its id (a device that goes and comes back gets a new one) and its name.
fn ports() -> Vec<(String, String)> {
    watch_devices();
    let Ok(m) = midir::MidiInput::new("Kairo") else { return Vec::new() };
    m.ports().iter().filter_map(|p| Some((p.id(), m.port_name(p).ok()?))).collect()
}

/// Every input port's name.
pub fn input_names() -> Vec<String> {
    ports().into_iter().map(|(_, name)| name).collect()
}

/// One message from `input`, as the settings say.
fn handle(app: &Shared, cfg: &Mutex<Config>, input: &str, bytes: &[u8]) {
    let m = midi_rules::parse(bytes);
    if let Msg::Control { channel, controller, value } = m {
        crate::lighting::on_control(app, channel, controller, value);
        return;
    }
    match m {
        Msg::Clock => return with_state(|s| s.clock.tick(secs())),
        Msg::Start | Msg::Stop => return with_state(|s| s.clock.reset()),
        Msg::Continue | Msg::Other => return,
        _ => {}
    }
    if take_for_learn(m) {
        return;
    }
    let what = match m {
        Msg::NoteOn { channel, note, .. } => format!("note {note}, channel {channel}"),
        Msg::Program { channel, number } => format!("program {number}, channel {channel}"),
        _ => String::new(),
    };
    let cfg = crate::util::lock(cfg).clone();
    if let Msg::NoteOn { channel, note, velocity } = m {
        if velocity > 0 {
            with_state(|s| { s.last_note = Some((channel, note)); s.note_count += 1; });
        }
    }
    // A note a cue listens for starts that cue, whatever the other settings do with it.
    if let Some(cue) = midi_rules::cue_for(m, &cfg.cues) {
        crate::routes::write_debug_global("server:midi-cue", json!({ "cue": cue, "input": input, "message": what }));
        with_state(|s| s.last = Some(format!("Cue ({what})")));
        app.hub.broadcast(json!({ "type": "cue-call", "id": cue }));
        return;
    }
    // Then what was taught with Learn, ahead of the numbered markers and the note map.
    if let Some((id, band)) = midi_rules::band_cue(m, &cfg.band) {
        crate::routes::write_debug_global("server:midi-band", json!({ "cue": id, "input": input, "message": what }));
        with_state(|s| s.last = Some(format!("{id} ({what})")));
        app.hub.broadcast(match band {
            Band::Section(name) => json!({ "type": "section-call", "name": name, "source": "band" }),
            Band::Next => json!({ "type": "midi-map", "action": "band-next" }),
            Band::Previous => json!({ "type": "midi-map", "action": "band-prev" }),
            Band::Clear => json!({ "type": "remote", "action": "clear-slide", "source": "band" }),
        });
        return;
    }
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
    // Open connections by port id, with the input's name.
    let mut open: HashMap<String, (String, midir::MidiInputConnection<()>)> = HashMap::new();
    loop {
        let want = config(&app).await;
        *crate::util::lock(&cfg) = want.clone();
        let on = want.band_on || want.sections || want.map || want.faders || !want.cues.is_empty() || want.learning;
        let found = if on { tokio::task::spawn_blocking(ports).await.unwrap_or_default() } else { Vec::new() };
        let wanted: Vec<(String, String)> = found.into_iter().filter(|(_, name)| want.source.is_empty() || *name == want.source).collect();
        // Inputs gone, or no longer wanted.
        open.retain(|id, _| wanted.iter().any(|(w, _)| w == id));
        // New ones.
        let new: Vec<(String, String)> = wanted.iter().filter(|(id, _)| !open.contains_key(id)).cloned().collect();
        for (id, name) in &new {
            match connect(&app, id, name, cfg.clone()) {
                Ok(c) => {
                    eprintln!("[MIDI] listening to {name}");
                    open.insert(id.clone(), (name.clone(), c));
                    with_state(|s| s.error = None);
                }
                Err(e) => {
                    eprintln!("[MIDI] {name}: {e}");
                    with_state(|s| s.error = Some(format!("{name}: {e}")));
                }
            }
        }
        let mut names: Vec<String> = open.values().map(|(name, _)| name.clone()).collect();
        names.sort();
        with_state(|s| s.inputs = names);
        tokio::select! {
            _ = tokio::time::sleep(SETTINGS_EVERY) => {}
            _ = WAKE.notified() => {}
        }
    }
}

/// Wakes the input loop now instead of at its next look at the settings (a fader is about to be learned).
static WAKE: tokio::sync::Notify = tokio::sync::Notify::const_new();

pub fn wake() {
    WAKE.notify_one();
}

fn connect(app: &Shared, id: &str, name: &str, cfg: Arc<Mutex<Config>>) -> Result<midir::MidiInputConnection<()>, String> {
    let mut m = midir::MidiInput::new("Kairo").map_err(|e| e.to_string())?;
    // Clock arrives 48 times a second at 120 bpm: kept, not ignored.
    m.ignore(midir::Ignore::Sysex | midir::Ignore::ActiveSense);
    let port = m.find_port_by_id(id.to_string()).ok_or("the input went away")?;
    let (app, input) = (app.clone(), name.to_string());
    m.connect(
        &port,
        "kairo-in",
        move |_, bytes, _| handle(&app, &cfg, &input, bytes),
        (),
    )
    .map_err(|e| e.to_string())
}
