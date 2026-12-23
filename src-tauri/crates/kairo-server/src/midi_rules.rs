//! What MIDI messages mean to Kairo: pure functions on bytes, no ports and no clock of their own.
//!
//! `midi.rs` owns the devices and the settings; this file reads a message (`parse`), says which
//! section marker it is (`marker`), which Kairo action a note runs (`map_fn`), and turns MIDI
//! clock ticks into a tempo (`ClockTempo`). Channels are 1 to 16 here, as musicians number them.
//!
//! The tempo thresholds below were reasoned, not measured: nobody on this project has had a MIDI
//! rig to test with. Tune them in one place if a real device behaves differently.

/// Ticks of MIDI clock per beat, fixed by the MIDI standard.
const TICKS_PER_BEAT: usize = 24;
/// Ticks kept: two beats' worth, plus one because spacing needs a tick at each end. Long enough
/// that a tempo change shows within a couple of beats and short enough to average out jitter.
const WINDOW_TICKS: usize = 2 * TICKS_PER_BEAT + 1;
/// Ticks needed before a tempo is given: one beat's worth of spacing (24 gaps, 25 ticks), so
/// a single jittery gap cannot swing the number.
const MIN_TICKS: usize = TICKS_PER_BEAT + 1;
/// A gap this long between ticks means the clock stopped and started again. The slowest tempo
/// anyone plays (about 30 bpm) has 83 ms between ticks, so half a second is a real stop.
const RESTART_GAP: f64 = 0.5;
/// No tempo is given when the last tick is this old: the clock has gone quiet.
const QUIET_AFTER: f64 = 0.5;

/// The channel (1 to 16) the section markers come on unless the settings say otherwise.
pub const DEFAULT_SECTION_CHANNEL: u8 = 16;
/// The channel the note map listens on unless the settings say otherwise.
pub const DEFAULT_MAP_CHANNEL: u8 = 2;

/// The section each marker number means, by index. The layout is the one track apps use for their
/// section markers, so a marker set up there means the right section here.
pub const DEFAULT_SECTIONS: &[&str] = &[
    "Intro",
    "Verse 1",
    "Verse 2",
    "Verse 3",
    "Verse 4",
    "Pre-Chorus",
    "Chorus",
    "Chorus 2",
    "Chorus 3",
    "Bridge",
    "Bridge 2",
    "Interlude",
    "Instrumental",
    "Turnaround",
    "Tag",
    "Vamp",
    "Refrain",
    "Breakdown",
    "Outro",
    "Ending",
    "Next",
];

/// A MIDI message, as far as Kairo cares.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Msg {
    /// A note on. Velocity 0 still parses as this (it means note off to many devices); callers decide.
    NoteOn { channel: u8, note: u8, velocity: u8 },
    Program { channel: u8, number: u8 },
    /// A control change: a fader or knob (`controller` 0 to 127, `value` 0 to 127).
    Control { channel: u8, controller: u8, value: u8 },
    Clock,
    Start,
    Continue,
    Stop,
    Other,
}

pub fn parse(bytes: &[u8]) -> Msg {
    let Some(&status) = bytes.first() else { return Msg::Other };
    let data = |i: usize| bytes.get(i).map(|b| b & 0x7F);
    let channel = (status & 0x0F) + 1;
    match status {
        0x90..=0x9F => match (data(1), data(2)) {
            (Some(note), Some(velocity)) => Msg::NoteOn { channel, note, velocity },
            _ => Msg::Other,
        },
        0xB0..=0xBF => match (data(1), data(2)) {
            (Some(controller), Some(value)) => Msg::Control { channel, controller, value },
            _ => Msg::Other,
        },
        0xC0..=0xCF => data(1).map_or(Msg::Other, |number| Msg::Program { channel, number }),
        0xF8 => Msg::Clock,
        0xFA => Msg::Start,
        0xFB => Msg::Continue,
        0xFC => Msg::Stop,
        _ => Msg::Other,
    }
}

/// A section marker.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Marker {
    Section(String),
    /// "Whatever section comes next".
    Next,
}

fn on_channel(channel: u8, want: u8) -> bool {
    want == 0 || channel == want
}

/// The marker a message is: a note on (with velocity) or a program change on `want_channel`
/// (0 for any) whose number is an index of `names`.
pub fn marker(m: Msg, want_channel: u8, names: &[String]) -> Option<Marker> {
    let (channel, number) = match m {
        Msg::NoteOn { channel, note, velocity } if velocity > 0 => (channel, note),
        Msg::Program { channel, number } => (channel, number),
        _ => return None,
    };
    if !on_channel(channel, want_channel) {
        return None;
    }
    let name = names.get(usize::from(number))?.trim();
    if name.is_empty() {
        None
    } else if name.eq_ignore_ascii_case("next") {
        Some(Marker::Next)
    } else {
        Some(Marker::Section(name.to_string()))
    }
}

/// Tempo from MIDI clock.
#[derive(Clone, Debug, Default)]
pub struct ClockTempo {
    ticks: std::collections::VecDeque<f64>,
}

impl ClockTempo {
    /// A tick arrived at time `t` (seconds).
    pub fn tick(&mut self, t: f64) {
        if self.ticks.back().is_some_and(|last| t - last > RESTART_GAP || t < *last) {
            self.ticks.clear();
        }
        self.ticks.push_back(t);
        while self.ticks.len() > WINDOW_TICKS {
            self.ticks.pop_front();
        }
    }

    pub fn reset(&mut self) {
        self.ticks.clear();
    }

    /// Beats per minute to one decimal, or None until a beat of ticks has come or once they stop.
    pub fn bpm(&self, now: f64) -> Option<f64> {
        let (first, last) = (*self.ticks.front()?, *self.ticks.back()?);
        if self.ticks.len() < MIN_TICKS || now - last > QUIET_AFTER || last <= first {
            return None;
        }
        let spacing = (last - first) / (self.ticks.len() - 1) as f64;
        Some((60.0 / (spacing * TICKS_PER_BEAT as f64) * 10.0).round() / 10.0)
    }
}

/// A Kairo action a MIDI note can run.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MapFn {
    ClearAll,
    ClearSlide,
    ClearMedia,
    ClearBible,
    ClearOverlays,
    ClearTimer,
    StopAudio,
    SelectPlaylist,
    SelectItem,
    TriggerSlide,
    NextSlide,
    PreviousSlide,
    NextSegment,
    TriggerMacro,
}

impl MapFn {
    pub const ALL: [MapFn; 14] = [
        MapFn::ClearAll,
        MapFn::ClearSlide,
        MapFn::ClearMedia,
        MapFn::ClearBible,
        MapFn::ClearOverlays,
        MapFn::ClearTimer,
        MapFn::StopAudio,
        MapFn::SelectPlaylist,
        MapFn::SelectItem,
        MapFn::TriggerSlide,
        MapFn::NextSlide,
        MapFn::PreviousSlide,
        MapFn::NextSegment,
        MapFn::TriggerMacro,
    ];

    /// The id the operator window and the settings use.
    pub fn id(self) -> &'static str {
        match self {
            MapFn::ClearAll => "clear-all",
            MapFn::ClearSlide => "clear-slide",
            MapFn::ClearMedia => "clear-media",
            MapFn::ClearBible => "clear-bible",
            MapFn::ClearOverlays => "overlays-off",
            MapFn::ClearTimer => "clear-timer",
            MapFn::StopAudio => "audio-stop",
            MapFn::SelectPlaylist => "select-playlist",
            MapFn::SelectItem => "select-item",
            MapFn::TriggerSlide => "trigger-slide",
            MapFn::NextSlide => "slide-next",
            MapFn::PreviousSlide => "slide-prev",
            MapFn::NextSegment => "segment-next",
            MapFn::TriggerMacro => "trigger-macro",
        }
    }

    /// Whether the note's velocity is a number (the playlist, item, slide or macro).
    pub fn numbered(self) -> bool {
        matches!(self, MapFn::SelectPlaylist | MapFn::SelectItem | MapFn::TriggerSlide | MapFn::TriggerMacro)
    }

    /// The note the action is on until the settings change it. These follow the layout show
    /// controllers publish for this kind of map, so a controller set up for it works as is.
    pub fn default_note(self) -> u8 {
        match self {
            MapFn::ClearAll => 100,
            MapFn::ClearSlide => 101,
            MapFn::ClearMedia => 102,
            MapFn::ClearOverlays => 104,
            MapFn::StopAudio => 106,
            MapFn::ClearBible => 111,
            MapFn::NextSlide => 112,
            MapFn::PreviousSlide => 113,
            MapFn::NextSegment => 115,
            MapFn::ClearTimer => 114,
            MapFn::SelectPlaylist => 117,
            MapFn::SelectItem => 118,
            MapFn::TriggerSlide => 119,
            MapFn::TriggerMacro => 127,
        }
    }
}

/// The action a note on `channel` (0 for any) runs, with its velocity. `note_for` gives each
/// action's note; None turns that action off.
pub fn map_fn(m: Msg, channel: u8, note_for: impl Fn(MapFn) -> Option<u8>) -> Option<(MapFn, u8)> {
    let Msg::NoteOn { channel: on, note, velocity } = m else { return None };
    if velocity == 0 || !on_channel(on, channel) {
        return None;
    }
    MapFn::ALL.into_iter().find(|f| note_for(*f) == Some(note)).map(|f| (f, velocity))
}

/// A cue that starts from a MIDI note: `channel` 0 hears any channel.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CueNote {
    pub channel: u8,
    pub note: u8,
    pub cue: String,
}

/// The cue a message starts: a note on with velocity (a velocity 0 is the note being released) that a cue listens for.
/// The first cue listed wins when two share a note.
pub fn cue_for<'a>(m: Msg, cues: &'a [CueNote]) -> Option<&'a str> {
    let Msg::NoteOn { channel, note, velocity } = m else { return None };
    if velocity == 0 {
        return None;
    }
    cues.iter().find(|c| c.note == note && on_channel(channel, c.channel)).map(|c| c.cue.as_str())
}

/// What Learn keeps of a message, and what a learned cue is matched on: the channel, the number, and
/// whether it was a program change. A note off, a release (velocity 0) and everything else is None.
pub fn trigger(m: Msg) -> Option<(u8, u8, bool)> {
    match m {
        Msg::NoteOn { channel, note, velocity } if velocity > 0 => Some((channel, note, false)),
        Msg::Program { channel, number } => Some((channel, number, true)),
        _ => None,
    }
}

/// A band cue taught with Learn (Settings → MIDI → Band cues).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BandCue {
    pub id: String,
    pub channel: u8,
    pub number: u8,
    pub program: bool,
}

/// What a band cue does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Band {
    /// Go to this section of the live song.
    Section(&'static str),
    Next,
    Previous,
    Clear,
}

/// The band cues there are, by the id the settings use (midi_settings.js BAND keeps the same list).
pub const BAND: &[(&str, Band)] = &[
    ("next", Band::Next),
    ("prev", Band::Previous),
    ("verse-1", Band::Section("Verse 1")),
    ("verse-2", Band::Section("Verse 2")),
    ("verse-3", Band::Section("Verse 3")),
    ("verse-4", Band::Section("Verse 4")),
    ("chorus", Band::Section("Chorus")),
    ("bridge", Band::Section("Bridge")),
    ("pre-chorus", Band::Section("Pre-Chorus")),
    ("tag", Band::Section("Tag")),
    ("ending", Band::Section("Ending")),
    ("clear", Band::Clear),
];

/// The band cue a message is: exactly the note or program change, on the channel, it was learned from.
pub fn band_cue(m: Msg, cues: &[BandCue]) -> Option<(&str, Band)> {
    let (channel, number, program) = trigger(m)?;
    let cue = cues.iter().find(|c| c.channel == channel && c.number == number && c.program == program)?;
    BAND.iter().find(|(id, _)| *id == cue.id).map(|(id, band)| (*id, *band))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_note_starts_the_cue_that_listens_for_it() {
        let cues = vec![
            CueNote { channel: 3, note: 60, cue: "worship".into() },
            CueNote { channel: 0, note: 61, cue: "prayer".into() },
            CueNote { channel: 0, note: 60, cue: "second".into() },
        ];
        assert_eq!(cue_for(Msg::NoteOn { channel: 3, note: 60, velocity: 90 }, &cues), Some("worship"));
        // another channel: only the cue that hears any channel
        assert_eq!(cue_for(Msg::NoteOn { channel: 1, note: 60, velocity: 90 }, &cues), Some("second"));
        assert_eq!(cue_for(Msg::NoteOn { channel: 9, note: 61, velocity: 1 }, &cues), Some("prayer"));
        // a release, another note, or another kind of message starts nothing
        assert_eq!(cue_for(Msg::NoteOn { channel: 3, note: 60, velocity: 0 }, &cues), None);
        assert_eq!(cue_for(Msg::NoteOn { channel: 3, note: 62, velocity: 90 }, &cues), None);
        assert_eq!(cue_for(Msg::Program { channel: 3, number: 60 }, &cues), None);
        assert_eq!(cue_for(Msg::Clock, &cues), None);
    }

    #[test]
    fn a_learned_band_cue_is_its_own_message_only() {
        let cues = vec![
            BandCue { id: "chorus".into(), channel: 3, number: 60, program: false },
            BandCue { id: "next".into(), channel: 3, number: 60, program: true },
            BandCue { id: "nonsense".into(), channel: 3, number: 61, program: false },
        ];
        assert_eq!(band_cue(parse(&[0x92, 60, 1]), &cues), Some(("chorus", Band::Section("Chorus"))));
        assert_eq!(band_cue(parse(&[0xC2, 60]), &cues), Some(("next", Band::Next)));
        // another channel, a release, a note off, a fader, an id Kairo doesn't have
        assert_eq!(band_cue(parse(&[0x90, 60, 100]), &cues), None);
        assert_eq!(band_cue(parse(&[0x92, 60, 0]), &cues), None);
        assert_eq!(band_cue(parse(&[0x82, 60, 0]), &cues), None);
        assert_eq!(band_cue(parse(&[0xB2, 60, 100]), &cues), None);
        assert_eq!(band_cue(parse(&[0x92, 61, 100]), &cues), None);
    }

    #[test]
    fn learn_keeps_a_note_or_program_and_nothing_else() {
        assert_eq!(trigger(parse(&[0x90, 7, 9])), Some((1, 7, false)));
        assert_eq!(trigger(parse(&[0xC1, 4])), Some((2, 4, true)));
        assert_eq!(trigger(parse(&[0x90, 7, 0])), None);
        assert_eq!(trigger(parse(&[0xF8])), None);
        assert_eq!(trigger(parse(&[0xB0, 1, 1])), None);
    }

    fn names() -> Vec<String> {
        DEFAULT_SECTIONS.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn parses_the_messages_kairo_uses() {
        assert_eq!(parse(&[0x90, 60, 100]), Msg::NoteOn { channel: 1, note: 60, velocity: 100 });
        assert_eq!(parse(&[0x9F, 6, 1]), Msg::NoteOn { channel: 16, note: 6, velocity: 1 });
        assert_eq!(parse(&[0x91, 5, 0]), Msg::NoteOn { channel: 2, note: 5, velocity: 0 });
        assert_eq!(parse(&[0xC3, 9]), Msg::Program { channel: 4, number: 9 });
        assert_eq!(parse(&[0xF8]), Msg::Clock);
        assert_eq!(parse(&[0xFA]), Msg::Start);
        assert_eq!(parse(&[0xFB]), Msg::Continue);
        assert_eq!(parse(&[0xFC]), Msg::Stop);
    }

    #[test]
    fn short_or_other_messages_are_other() {
        assert_eq!(parse(&[]), Msg::Other);
        assert_eq!(parse(&[0x90]), Msg::Other);
        assert_eq!(parse(&[0x90, 60]), Msg::Other);
        assert_eq!(parse(&[0xC0]), Msg::Other);
        assert_eq!(parse(&[0x80, 60, 0]), Msg::Other);
        assert_eq!(parse(&[0xB2, 7, 100]), Msg::Control { channel: 3, controller: 7, value: 100 });
        assert_eq!(parse(&[0xB0, 7]), Msg::Other);
        assert_eq!(parse(&[0xB0, 0xFF, 0xFF]), Msg::Control { channel: 1, controller: 127, value: 127 }, "data bytes are 7 bits");
        assert_eq!(parse(&[0xFE]), Msg::Other);
    }

    #[test]
    fn data_bytes_are_seven_bits() {
        assert_eq!(parse(&[0x90, 0xFF, 0x80 | 5]), Msg::NoteOn { channel: 1, note: 127, velocity: 5 });
    }

    #[test]
    fn markers_by_note_and_program() {
        let n = names();
        assert_eq!(marker(parse(&[0x9F, 6, 100]), 16, &n), Some(Marker::Section("Chorus".into())));
        assert_eq!(marker(parse(&[0xCF, 1]), 16, &n), Some(Marker::Section("Verse 1".into())));
        assert_eq!(marker(parse(&[0x9F, 20, 100]), 16, &n), Some(Marker::Next));
    }

    #[test]
    fn markers_respect_channel_velocity_and_range() {
        let n = names();
        assert_eq!(marker(parse(&[0x90, 6, 100]), 16, &n), None);
        assert_eq!(marker(parse(&[0x90, 6, 100]), 0, &n), Some(Marker::Section("Chorus".into())));
        assert_eq!(marker(parse(&[0x9F, 6, 0]), 16, &n), None);
        assert_eq!(marker(parse(&[0x9F, 21, 100]), 16, &n), None);
        assert_eq!(marker(Msg::Clock, 0, &n), None);
    }

    #[test]
    fn marker_names_are_trimmed_and_next_is_any_case() {
        let n = vec!["  Chorus ".to_string(), "   ".to_string(), "NEXT".to_string()];
        assert_eq!(marker(Msg::Program { channel: 1, number: 0 }, 1, &n), Some(Marker::Section("Chorus".into())));
        assert_eq!(marker(Msg::Program { channel: 1, number: 1 }, 1, &n), None);
        assert_eq!(marker(Msg::Program { channel: 1, number: 2 }, 1, &n), Some(Marker::Next));
    }

    #[test]
    fn default_sections_table() {
        assert_eq!(DEFAULT_SECTIONS.len(), 21);
        assert_eq!(DEFAULT_SECTIONS[0], "Intro");
        assert_eq!(DEFAULT_SECTIONS[6], "Chorus");
        assert_eq!(DEFAULT_SECTIONS[13], "Turnaround");
        assert_eq!(DEFAULT_SECTIONS[20], "Next");
        assert_eq!((DEFAULT_SECTION_CHANNEL, DEFAULT_MAP_CHANNEL), (16, 2));
    }

    fn feed(c: &mut ClockTempo, start: f64, bpm: f64, ticks: usize) -> f64 {
        let step = 60.0 / bpm / 24.0;
        let mut t = start;
        for _ in 0..ticks {
            c.tick(t);
            t += step;
        }
        t - step
    }

    #[test]
    fn tempo_from_ticks() {
        let mut c = ClockTempo::default();
        assert_eq!(c.bpm(0.0), None);
        let last = feed(&mut c, 0.0, 120.0, 10);
        assert_eq!(c.bpm(last), None, "not a beat of ticks yet");
        let last = feed(&mut c, last + 60.0 / 120.0 / 24.0, 120.0, 40);
        assert_eq!(c.bpm(last), Some(120.0));
        let mut c = ClockTempo::default();
        let last = feed(&mut c, 3.0, 87.3, 60);
        assert_eq!(c.bpm(last + 0.01), Some(87.3));
    }

    #[test]
    fn tempo_follows_a_change_within_two_beats() {
        let mut c = ClockTempo::default();
        let last = feed(&mut c, 0.0, 100.0, 60);
        let last = feed(&mut c, last + 60.0 / 140.0 / 24.0, 140.0, 60);
        assert_eq!(c.bpm(last), Some(140.0));
    }

    #[test]
    fn tempo_goes_quiet_and_restarts() {
        let mut c = ClockTempo::default();
        let last = feed(&mut c, 0.0, 120.0, 40);
        assert!(c.bpm(last + 0.1).is_some());
        assert_eq!(c.bpm(last + 0.6), None);
        // A long silence restarts the window rather than averaging across it.
        let last = feed(&mut c, last + 5.0, 90.0, 30);
        assert_eq!(c.bpm(last), Some(90.0));
        c.reset();
        assert_eq!(c.bpm(last), None);
    }

    #[test]
    fn tempo_window_is_bounded() {
        let mut c = ClockTempo::default();
        feed(&mut c, 0.0, 120.0, 500);
        assert!(c.ticks.len() <= WINDOW_TICKS);
    }

    #[test]
    fn map_fn_ids_and_notes() {
        let ids: Vec<&str> = MapFn::ALL.iter().map(|f| f.id()).collect();
        assert_eq!(
            ids,
            ["clear-all", "clear-slide", "clear-media", "clear-bible", "overlays-off", "clear-timer", "audio-stop", "select-playlist", "select-item", "trigger-slide", "slide-next", "slide-prev", "segment-next", "trigger-macro"]
        );
        let mut notes: Vec<u8> = MapFn::ALL.iter().map(|f| f.default_note()).collect();
        notes.sort_unstable();
        notes.dedup();
        assert_eq!(notes.len(), MapFn::ALL.len());
        assert_eq!(MapFn::ClearAll.default_note(), 100);
        assert_eq!(MapFn::TriggerMacro.default_note(), 127);
        assert_eq!(MapFn::ClearBible.default_note(), 111);
        let numbered: Vec<&str> = MapFn::ALL.iter().filter(|f| f.numbered()).map(|f| f.id()).collect();
        assert_eq!(numbered, ["select-playlist", "select-item", "trigger-slide", "trigger-macro"]);
    }

    #[test]
    fn map_fn_by_note_channel_and_velocity() {
        let on = |f: MapFn| Some(f.default_note());
        assert_eq!(map_fn(parse(&[0x91, 112, 64]), 2, on), Some((MapFn::NextSlide, 64)));
        assert_eq!(map_fn(parse(&[0x91, 119, 7]), 2, on), Some((MapFn::TriggerSlide, 7)));
        assert_eq!(map_fn(parse(&[0x90, 112, 64]), 2, on), None);
        assert_eq!(map_fn(parse(&[0x90, 112, 64]), 0, on), Some((MapFn::NextSlide, 64)));
        assert_eq!(map_fn(parse(&[0x91, 112, 0]), 2, on), None);
        assert_eq!(map_fn(parse(&[0x91, 60, 64]), 2, on), None);
        assert_eq!(map_fn(parse(&[0xC1, 112]), 2, on), None);
    }

    #[test]
    fn map_fn_note_for_none_is_off_and_notes_can_move() {
        let moved = |f: MapFn| match f {
            MapFn::NextSlide => Some(30),
            MapFn::PreviousSlide => None,
            other => Some(other.default_note()),
        };
        assert_eq!(map_fn(parse(&[0x91, 30, 90]), 2, moved), Some((MapFn::NextSlide, 90)));
        assert_eq!(map_fn(parse(&[0x91, 112, 90]), 2, moved), None);
        assert_eq!(map_fn(parse(&[0x91, 113, 90]), 2, moved), None);
    }
}
