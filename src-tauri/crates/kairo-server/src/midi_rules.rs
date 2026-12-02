//! What a MIDI message means to Kairo, with no MIDI ports here so tests can run it: section
//! markers from a track app, the tempo from MIDI clock, and the note map.
//!
//! Section markers and the clock's tempo are ported logic (`Sources/CueScreens/Sync/MIDISections.swift`),
//! Apache License 2.0: the credit, licence and NOTICE are in docs/THIRD_PARTY.md and
//! licenses/ported-apache-2.0. Changed for Kairo: the note map runs Kairo's own actions (its layers,
//! playlists and macros).

/// A MIDI channel message, or a system real-time one. Channels are 1-16.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Msg {
    NoteOn { channel: u8, note: u8, velocity: u8 },
    Program { channel: u8, number: u8 },
    Clock,
    Start,
    Continue,
    Stop,
    Other,
}

/// One message's bytes (a running status isn't used by the operating systems' MIDI layers).
pub fn parse(b: &[u8]) -> Msg {
    let Some(&status) = b.first() else { return Msg::Other };
    let channel = (status & 0x0F) + 1;
    match status {
        0xF8 => Msg::Clock,
        0xFA => Msg::Start,
        0xFB => Msg::Continue,
        0xFC => Msg::Stop,
        s if s & 0xF0 == 0x90 && b.len() >= 3 => Msg::NoteOn { channel, note: b[1] & 0x7F, velocity: b[2] & 0x7F },
        s if s & 0xF0 == 0xC0 && b.len() >= 2 => Msg::Program { channel, number: b[1] & 0x7F },
        _ => Msg::Other,
    }
}

/// The section each marker number means, on the markers' channel (16 by default), note or program:
/// the table track apps' templates use. "Next" is the song's next section, whatever it is.
pub const DEFAULT_SECTIONS: &[&str] = &[
    "Intro", "Verse 1", "Verse 2", "Verse 3", "Verse 4", "Pre-Chorus", "Chorus", "Chorus 2", "Chorus 3", "Bridge", "Bridge 2", "Interlude",
    "Instrumental", "Turnaround", "Tag", "Vamp", "Refrain", "Breakdown", "Outro", "Ending", "Next",
];
pub const DEFAULT_SECTION_CHANNEL: u8 = 16;
/// The note map's channel unless the operator changes it, as in the original.
pub const DEFAULT_MAP_CHANNEL: u8 = 2;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Marker {
    Section(String),
    Next,
}

/// The section marker a message is: `want_channel` 0 hears every channel. A note on with velocity
/// 0 is a note off, not a marker.
pub fn marker(m: Msg, want_channel: u8, names: &[String]) -> Option<Marker> {
    let (channel, number) = match m {
        Msg::NoteOn { channel, note, velocity } if velocity > 0 => (channel, note),
        Msg::Program { channel, number } => (channel, number),
        _ => return None,
    };
    if want_channel != 0 && channel != want_channel {
        return None;
    }
    let name = names.get(number as usize)?.trim();
    if name.is_empty() {
        return None;
    }
    Some(if name.eq_ignore_ascii_case("next") { Marker::Next } else { Marker::Section(name.to_string()) })
}

/// The tempo from MIDI clock: 24 ticks a beat, the mean over the last two beats (one late tick
/// barely moves it), gone half a second after the clock stops.
#[derive(Default)]
pub struct ClockTempo {
    ticks: std::collections::VecDeque<f64>,
}

impl ClockTempo {
    pub fn tick(&mut self, t: f64) {
        if self.ticks.back().is_some_and(|&last| t - last > 0.5) {
            self.ticks.clear();
        }
        self.ticks.push_back(t);
        while self.ticks.len() > 49 {
            self.ticks.pop_front();
        }
    }

    pub fn reset(&mut self) {
        self.ticks.clear();
    }

    /// Beats a minute, to a tenth, while the clock is arriving.
    pub fn bpm(&self, now: f64) -> Option<f64> {
        let (&first, &last) = (self.ticks.front()?, self.ticks.back()?);
        if self.ticks.len() < 13 || now - last >= 0.5 {
            return None;
        }
        let per = (last - first) / (self.ticks.len() - 1) as f64;
        (per > 0.0).then(|| (60.0 / (per * 24.0) * 10.0).round() / 10.0)
    }
}

/// What a note of the note map does. Its velocity is the number for the numbered ones (1-based).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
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
    TriggerMacro,
}

impl MapFn {
    pub const ALL: &'static [MapFn] = &[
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
        MapFn::TriggerMacro,
    ];

    /// Its name in settings and in the message to the operator window.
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
            MapFn::TriggerMacro => "trigger-macro",
        }
    }

    /// The note it is on unless the operator moves it: the published layout show controllers use
    /// (100 up), the same numbers as the original, so a controller set up for it works unchanged.
    /// That layout's functions Kairo has no part for (announcements 103, messages 105, logo 107,
    /// timers 108-110, media 121, audio playlists 122-123, overlay and macro collections 124-126)
    /// are left unused; Kairo's own (Clear Bible, Clear timer, Next and Previous slide) sit on notes
    /// the layout leaves free.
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
            MapFn::ClearTimer => 114,
            MapFn::SelectPlaylist => 117,
            MapFn::SelectItem => 118,
            MapFn::TriggerSlide => 119,
            MapFn::TriggerMacro => 127,
        }
    }

    /// Whether it takes a number (the note's velocity).
    pub fn numbered(self) -> bool {
        matches!(self, MapFn::SelectPlaylist | MapFn::SelectItem | MapFn::TriggerSlide | MapFn::TriggerMacro)
    }
}

/// The note map's function for a message, with its number: `note_for` gives each function's note.
pub fn map_fn(m: Msg, channel: u8, note_for: impl Fn(MapFn) -> Option<u8>) -> Option<(MapFn, u8)> {
    let Msg::NoteOn { channel: c, note, velocity } = m else { return None };
    if velocity == 0 || (channel != 0 && c != channel) {
        return None;
    }
    MapFn::ALL.iter().copied().find(|f| note_for(*f) == Some(note)).map(|f| (f, velocity))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names() -> Vec<String> {
        DEFAULT_SECTIONS.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn messages_parse() {
        assert_eq!(parse(&[0x9F, 6, 100]), Msg::NoteOn { channel: 16, note: 6, velocity: 100 });
        assert_eq!(parse(&[0xC0, 9]), Msg::Program { channel: 1, number: 9 });
        assert_eq!(parse(&[0xF8]), Msg::Clock);
        assert_eq!(parse(&[0x80, 6, 0]), Msg::Other);
        assert_eq!(parse(&[]), Msg::Other);
    }

    #[test]
    fn markers_name_sections_on_their_channel() {
        let n = names();
        assert_eq!(marker(parse(&[0x9F, 6, 100]), 16, &n), Some(Marker::Section("Chorus".into())));
        assert_eq!(marker(parse(&[0xCF, 1]), 16, &n), Some(Marker::Section("Verse 1".into())));
        assert_eq!(marker(parse(&[0x9F, 20, 1]), 16, &n), Some(Marker::Next));
        assert_eq!(marker(parse(&[0x90, 6, 100]), 16, &n), None, "another channel");
        assert_eq!(marker(parse(&[0x90, 6, 100]), 0, &n), Some(Marker::Section("Chorus".into())), "any channel");
        assert_eq!(marker(parse(&[0x9F, 6, 0]), 16, &n), None, "a note off");
        assert_eq!(marker(parse(&[0x9F, 90, 100]), 16, &n), None, "not in the table");
    }

    #[test]
    fn clock_gives_the_tempo_and_forgets_it_when_it_stops() {
        let mut c = ClockTempo::default();
        let per = 60.0 / 120.0 / 24.0;
        for i in 0..30 {
            c.tick(i as f64 * per);
        }
        let last = 29.0 * per;
        assert_eq!(c.bpm(last + 0.01), Some(120.0));
        assert_eq!(c.bpm(last + 0.6), None);
        let mut few = ClockTempo::default();
        few.tick(0.0);
        assert_eq!(few.bpm(0.0), None);
    }

    /// The original's own checks of its note map (its self-test `compat.midi*`), on Kairo's.
    #[test]
    fn the_note_map_passes_the_originals_checks() {
        let note_for = |f: MapFn| Some(f.default_note());
        let ch = DEFAULT_MAP_CHANNEL;
        // compat.midiWrongChannel, compat.midiNoteOffIgnored
        assert_eq!(map_fn(parse(&[0x90, 100, 127]), ch, note_for), None, "channel 1 when the map is on 2");
        assert_eq!(map_fn(parse(&[0x91, 100, 0]), ch, note_for), None, "a note off");
        // compat.midiTriggersSlide: select playlist, item 2, slide 3
        assert_eq!(map_fn(parse(&[0x91, 117, 1]), ch, note_for), Some((MapFn::SelectPlaylist, 1)));
        assert_eq!(map_fn(parse(&[0x91, 118, 2]), ch, note_for), Some((MapFn::SelectItem, 2)));
        assert_eq!(map_fn(parse(&[0x91, 119, 3]), ch, note_for), Some((MapFn::TriggerSlide, 3)));
        // compat.midiClearSlide, compat.midiMissingHandled (a macro that isn't there is still the map's)
        assert_eq!(map_fn(parse(&[0x91, 101, 127]), ch, note_for), Some((MapFn::ClearSlide, 127)));
        assert_eq!(map_fn(parse(&[0x91, 127, 50]), ch, note_for), Some((MapFn::TriggerMacro, 50)));
        // compat.midiRemapped: channel 5, Clear all moved to 60
        let moved = |f: MapFn| if f == MapFn::ClearAll { Some(60) } else { Some(f.default_note()) };
        assert_eq!(map_fn(parse(&[0x94, 60, 127]), 5, moved), Some((MapFn::ClearAll, 127)));
        assert_eq!(map_fn(parse(&[0x94, 100, 127]), 5, moved), None);
        // The published layout's numbers.
        for (f, n) in [(MapFn::ClearAll, 100), (MapFn::ClearSlide, 101), (MapFn::ClearMedia, 102), (MapFn::ClearOverlays, 104), (MapFn::StopAudio, 106),
            (MapFn::SelectPlaylist, 117), (MapFn::SelectItem, 118), (MapFn::TriggerSlide, 119), (MapFn::TriggerMacro, 127)] {
            assert_eq!(f.default_note(), n, "{f:?}");
        }
        let mut notes: Vec<u8> = MapFn::ALL.iter().map(|f| f.default_note()).collect();
        notes.sort();
        notes.dedup();
        assert_eq!(notes.len(), MapFn::ALL.len(), "two functions on one note");
        assert_eq!(map_fn(parse(&[0x91, 50, 1]), ch, note_for), None, "not mapped");
        // A function moved to another note, and one turned off.
        let moved = |f: MapFn| match f {
            MapFn::ClearAll => Some(60),
            MapFn::ClearSlide => None,
            f => Some(f.default_note()),
        };
        assert_eq!(map_fn(parse(&[0x90, 60, 1]), 1, moved), Some((MapFn::ClearAll, 1)));
        assert_eq!(map_fn(parse(&[0x90, 101, 1]), 1, moved), None);
    }
}
