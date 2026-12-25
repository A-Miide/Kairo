//! Everything the UI windows are told, and what's live on the output so a
//! window that connects (or reconnects) catches up — the same state the
//! Node server kept: the slide or verse up, media, timer, the range's next
//! verse, the monitor message, the Bible-over-slide layering, and the
//! history Back steps through.

use std::collections::VecDeque;
use std::sync::Mutex;

use serde_json::{json, Value};
use tokio::sync::broadcast;

const SCREEN_HISTORY_MAX: usize = 20;

/// What was on screen before a change, for Back: the message that was up, and what each layer held.
#[derive(Clone, Debug)]
pub struct Earlier {
    pub screen: Option<Value>,
    pub slide: Option<Value>,
    pub bible: Option<Value>,
}

/// A slide, song line or announcement as the output is sent it (book "Service", chapter 0): the one message that
/// puts it on screen and the one the slide layer keeps.
pub fn slide_message(verse: &Value, look: &Value, next: &Value, timestamp: u64) -> Value {
    json!({
        "type": "detection", "target": "viewer", "method": "service",
        "verses": [verse], "topScore": 1, "look": if look.is_null() { Value::Null } else { look.clone() },
        "next": next, "timestamp": timestamp,
    })
}

/// What each output layer holds now. A layer is its own slot: a verse going up or coming down changes the
/// Bible slot and nothing else, so the slide beneath it is simply still there (owner, 25 Nov 2026: one place per
/// layer). The windows are still sent the one message that is on top; the slide is re-sent when the verse clears.
#[derive(Default)]
pub struct Live {
    /// The slide layer: the last slide, song line or announcement sent, whether or not a verse covers it.
    pub slide: Option<Value>,
    /// The Bible layer: the verse (or range) up. Covers the slide.
    pub bible: Option<Value>,
    pub media: Option<Value>,
    pub timer: Option<Value>,
    /// Clear Timer took the running countdown off the screens. It still counts, and Monitors still show it: its ticks say
    /// `offScreen` until it is shown again or another starts (owner, 16 Dec 2026).
    pub timer_off: bool,
    pub range_state: Option<Value>,
    pub monitor_message: String,
    /// Who the message is for: "monitors", "screens" or "all".
    pub monitor_message_to: String,
    pub connection_state: String,
    /// The detection(viewer) message on screen, and what was before it.
    pub screen_now: Option<Value>,
    pub history: VecDeque<Earlier>,
    /// The last per-output themes sent ("look-update" with themes, look and layers): a window
    /// that connects later gets it with the rest of what's on screen.
    pub looks: Value,
    /// The last layer-state the windows were sent, so a change is told once.
    pub layers_sent: Value,
    /// The last finished lines of speech heard (time, words), oldest first: what an assistant reads to follow the service.
    pub heard: VecDeque<(u64, String)>,
}

/// Lines of speech kept in `Live::heard`.
pub const HEARD_KEEP: usize = 40;

pub struct Hub {
    tx: broadcast::Sender<String>,
    pub live: Mutex<Live>,
    /// What each window last said it shows (`state-report` over the socket): the main window's
    /// Live Queue, each output's words, switches and screen. Read by `/api/state-reports`, which
    /// the release smoke test (scripts/smoke-test.mjs) checks against what it sent.
    reports: std::sync::Mutex<std::collections::BTreeMap<String, Value>>,
}

/// At most this many windows' reports, each at most this big: a window can't grow the server.
const MAX_REPORTS: usize = 64;
const MAX_REPORT_BYTES: usize = 16 * 1024;

fn screen_key(m: Option<&Value>) -> String {
    m.map(|m| format!("{}|{}", m["verses"][0]["reference"].as_str().unwrap_or(""), m["verses"][0]["text"].as_str().unwrap_or(""))).unwrap_or_default()
}

/// A scripture (book, chapter) as against a slide or song sent as book "Service": the same rule as
/// the send route and the output window.
fn is_scripture(m: &Value) -> bool {
    if m["type"] == "range-active" {
        return true;
    }
    let v = &m["verses"][0];
    v["book"].as_str().is_some_and(|b| !b.is_empty() && b != "Service") && v["chapter"].as_u64().unwrap_or(0) > 0
}

/// The layer-state message: which layer covers which, and what each layer holds now, so the
/// clear buttons can show which layers are on screen (owner, 24 Nov 2026).
fn layer_state_msg(l: &Live) -> Value {
    json!({
        "type": "layer-state", "bibleOnTop": l.bible.is_some(), "slideUnderneath": l.bible.is_some() && l.slide.is_some(),
        "on": { "media": l.media.is_some(), "slide": l.slide.is_some(), "timer": l.timer.is_some(), "bible": l.bible.is_some() },
    })
}

impl Default for Hub {
    fn default() -> Self {
        Self::new()
    }
}

impl Hub {
    pub fn new() -> Hub {
        let (tx, _) = broadcast::channel(1024);
        Hub { tx, live: Mutex::new(Live { connection_state: "disconnected".into(), ..Default::default() }), reports: Default::default() }
    }


    /// Keeps a window's `state-report` ({ key, ... }), replacing its last one. False when refused:
    /// no key, too big, or a new key past MAX_REPORTS.
    pub fn report_state(&self, report: Value, size: usize) -> bool {
        let Some(key) = report["key"].as_str().filter(|k| !k.is_empty() && k.len() <= 80).map(str::to_string) else { return false };
        if size > MAX_REPORT_BYTES {
            return false;
        }
        let mut reports = self.reports.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if !reports.contains_key(&key) && reports.len() >= MAX_REPORTS {
            return false;
        }
        reports.insert(key, report);
        true
    }

    /// Every window's last report, by key.
    pub fn state_reports(&self) -> Value {
        let reports = self.reports.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        Value::Object(reports.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
    }

    pub fn subscribe(&self) -> broadcast::Receiver<String> {
        self.tx.subscribe()
    }

    /// Tells every window, and remembers what's live. The change and the send happen under one
    /// lock (a broadcast send never waits), so two broadcasts reach the windows in the order the
    /// state changed: sent after the lock, a later one could overtake an earlier one.
    pub fn broadcast(&self, mut data: Value) {
        let mut l = crate::util::lock(&self.live);
        if l.timer_off && data["actionId"] == "stage-timer" && data["payload"].is_object() {
            data["payload"]["offScreen"] = json!(true);
        }
        {
            let ty = data["type"].as_str().unwrap_or("");
            let viewer = data["target"] == "viewer";
            if ty == "detection" && viewer && data["verses"].as_array().is_some_and(|v| !v.is_empty()) {
                note_screen_change(&mut l, Some(&data), data["restoredByBack"] == true);
            } else if ty == "clear-layer" && matches!(data["layer"].as_str(), Some("slide") | Some("bible") | Some("all")) {
                note_screen_change(&mut l, None, data["restoredByBack"] == true);
            }
            match ty {
                // Each layer has its own slot: a verse changes the Bible layer and a slide the slide layer, neither the
                // other (owner, 26 Nov 2026: every output element owns its layer).
                "detection" if viewer => {
                    if is_scripture(&data) {
                        l.bible = Some(data.clone());
                    } else {
                        l.slide = Some(data.clone());
                    }
                }
                "range-active" => l.bible = Some(data.clone()),
                "media" => l.media = Some(data.clone()),
                // Repeat flipped on the video up now: a screen opened later gets it as it is.
                "media-control" if data["action"] == "loop" => {
                    if let Some(m) = l.media.as_mut() {
                        m["loop"] = json!(data["value"] != false);
                    }
                }
                "timer-slide" if data["clear"] == true => l.timer = None,
                "timer-slide" => {
                    l.timer = Some(data.clone());
                    l.timer_off = false;
                }
                "range-state" => l.range_state = (data["remaining"].as_u64().unwrap_or(0) > 0).then(|| data.clone()),
                // Stopped. (At 0:00 it counts on past its time, in its design, on every screen that has it.)
                "action" if data["actionId"] == "stage-timer" && data["payload"]["cleared"] == true => l.timer = None,
                "clear-layer" => {
                    let layer = data["layer"].as_str().unwrap_or("");
                    if layer == "slide" || layer == "all" {
                        l.slide = None;
                    }
                    if layer == "bible" || layer == "all" {
                        l.bible = None;
                    }
                    if layer == "media" || layer == "all" {
                        l.media = None;
                    }
                    if layer == "timer" || layer == "all" {
                        l.timer = None;
                        l.timer_off = true;
                    }
                }
                "transcript" if data["isFinal"] == true && data["interpretation"] != true => {
                    let words = data["text"].as_str().unwrap_or("").trim();
                    if !words.is_empty() {
                        if l.heard.len() >= HEARD_KEEP {
                            l.heard.pop_front();
                        }
                        l.heard.push_back((crate::util::epoch_ms(), words.chars().take(1000).collect()));
                    }
                }
                "connection-state" => l.connection_state = data["state"].as_str().unwrap_or("").to_string(),
                "monitor-message" => {
                    l.monitor_message = data["text"].as_str().unwrap_or("").to_string();
                    l.monitor_message_to = data["to"].as_str().unwrap_or("monitors").to_string();
                }
                _ => {}
            }
        }
        // What is on screen now is the top layer's message: the verse over a slide, else the slide.
        if matches!(data["type"].as_str(), Some("detection") | Some("range-active") | Some("clear-layer")) {
            l.screen_now = l.bible.clone().or_else(|| l.slide.clone());
        }
        let _ = self.tx.send(data.to_string());
        // A layer put up or cleared: the buttons learn which layers are on now.
        if data["type"] != "layer-state" {
            let now = layer_state_msg(&l);
            if now != l.layers_sent {
                l.layers_sent = now.clone();
                let _ = self.tx.send(now.to_string());
            }
        }
    }

    /// A countdown starts: it is for the screens, whatever was cleared before.
    pub fn timer_started(&self) {
        crate::util::lock(&self.live).timer_off = false;
    }

    pub fn timer_off(&self) -> bool {
        crate::util::lock(&self.live).timer_off
    }

    /// Keeps one part of the per-output settings (layers, keying, fit, frames, monitors, modes) in the look-update a
    /// window gets when it connects. Only the full theme push used to be kept, so a switch changed afterwards (Scripture
    /// off for an output) was sent to the open windows and then forgotten: a window that reopened or reconnected was
    /// handed the startup switches, and the verse came back (owner, 19 Nov 2026).
    pub fn remember_look_part(&self, part: &str, value: &Value) {
        let mut l = crate::util::lock(&self.live);
        if !l.looks.is_object() {
            l.looks = json!({ "type": "look-update" });
        }
        l.looks[part] = value.clone();
    }

    /// A full theme push replaces what is kept, but not the parts it leaves out (a theme push without layers kept no
    /// layers, so the switches fell back to their defaults for a window that connected afterwards).
    pub fn remember_looks(&self, mut msg: Value) {
        let mut l = crate::util::lock(&self.live);
        if let Some(old) = l.looks.as_object() {
            for (k, v) in old {
                if k != "type" && msg.get(k).is_none_or(|m| m.is_null()) {
                    msg[k.as_str()] = v.clone();
                }
            }
        }
        l.looks = msg;
    }

    /// What a window that just connected needs to catch up.
    pub fn catch_up(&self, worker_ready: bool, animation: Value, speed: Value) -> Vec<String> {
        let l = crate::util::lock(&self.live);
        let mut out = vec![
            json!({ "type": "worker-status", "ready": worker_ready }),
            json!({ "type": "connection-state", "state": l.connection_state }),
            layer_state_msg(&l),
            json!({ "type": "output-transition", "animation": animation, "speed": speed }),
        ];
        // Before the slide, so it is drawn in its output's theme.
        if !l.looks.is_null() {
            out.push(l.looks.clone());
        }
        // Each layer's own content: the slide first, the verse over it.
        out.extend([l.slide.as_ref(), l.bible.as_ref(), l.media.as_ref(), l.timer.as_ref(), l.range_state.as_ref()].into_iter().flatten().cloned());
        if !l.monitor_message.is_empty() {
            out.push(json!({ "type": "monitor-message", "text": l.monitor_message, "to": if l.monitor_message_to.is_empty() { "monitors" } else { l.monitor_message_to.as_str() } }));
        }
        out.into_iter().map(|v| v.to_string()).collect()
    }

    pub fn layer_state(&self) {
        let mut l = crate::util::lock(&self.live);
        Self::send_layer_state(&self.tx, &mut l);
    }

    /// The layer-state message, sent and remembered under the caller's lock.
    fn send_layer_state(tx: &broadcast::Sender<String>, l: &mut Live) {
        l.layers_sent = layer_state_msg(l);
        let _ = tx.send(l.layers_sent.to_string());
    }
}

/// `restored`: Back putting an earlier screen up again. It is what's on screen now, but not a new
/// step in the history. (Read from the message itself: a shared flag let a detection that went up
/// during Back be left out of the history.)
fn note_screen_change(l: &mut Live, next: Option<&Value>, restored: bool) {
    if restored {
        l.screen_now = next.cloned();
        return;
    }
    if screen_key(next) == screen_key(l.screen_now.as_ref()) {
        return;
    }
    let earlier = Earlier { screen: l.screen_now.take(), slide: l.slide.clone(), bible: l.bible.clone() };
    l.history.push_back(earlier);
    if l.history.len() > SCREEN_HISTORY_MAX {
        l.history.pop_front();
    }
    l.screen_now = next.cloned();
    // A verse from another passage, sent by anyone (the operator too, with Auto-send off), ends a
    // translation the preacher asked for (spoken.rs).
    // Not a slide changing beneath the verse, nor a repaint of what is up in another translation ("retranslated").
    if let Some(v) = next.filter(|n| n["retranslated"] != true && is_scripture(n)).and_then(|n| n["verses"].get(0)) {
        if let (Some(book), Some(chapter)) = (v["book"].as_str(), v["chapter"].as_u64()) {
            let _ = crate::spoken::on_send(book, chapter);
        }
    }
}

#[cfg(test)]
mod look_cache_tests {
    use super::*;

    fn kept(hub: &Hub) -> Value {
        let msgs = hub.catch_up(true, Value::Null, Value::Null);
        msgs.iter().map(|m| serde_json::from_str::<Value>(m).unwrap()).find(|m| m["type"] == "look-update").unwrap_or(Value::Null)
    }

    #[test]
    fn a_window_that_connects_gets_the_switches_changed_after_the_theme_push() {
        let hub = Hub::new();
        hub.remember_looks(json!({ "type": "look-update", "themes": { "display-1": {} }, "look": null, "layers": { "display-1": { "bible": true } } }));
        // Scripture switched off for the External Display afterwards (a layers-only push).
        hub.remember_look_part("layers", &json!({ "display-1": { "bible": false } }));
        assert_eq!(kept(&hub)["layers"]["display-1"]["bible"], false, "a reopened window must not get Scripture back");
        assert!(kept(&hub)["themes"].is_object(), "the themes are kept too");
    }

    #[test]
    fn a_theme_push_without_switches_keeps_the_switches() {
        let hub = Hub::new();
        hub.remember_look_part("layers", &json!({ "monitor-1": { "bible": false } }));
        hub.remember_look_part("keying", &json!({ "ndi-1": "alpha" }));
        hub.remember_looks(json!({ "type": "look-update", "themes": { "monitor-1": {} }, "look": null, "layers": null }));
        let k = kept(&hub);
        assert_eq!(k["layers"]["monitor-1"]["bible"], false);
        assert_eq!(k["keying"]["ndi-1"], "alpha");
    }

    #[test]
    fn a_theme_push_keeps_the_clip_layers_for_a_window_that_opens_later() {
        let hub = Hub::new();
        hub.remember_look_part("clips", &json!({ "*": { "background": { "kind": "file", "src": "/api/media/bin/file/a.mp4" } } }));
        hub.remember_looks(json!({ "type": "look-update", "themes": { "display-1": {} }, "look": null, "layers": null }));
        assert_eq!(kept(&hub)["clips"]["*"]["background"]["src"], "/api/media/bin/file/a.mp4");
    }

    #[test]
    fn a_test_pattern_is_kept_for_a_window_that_opens_later() {
        let hub = Hub::new();
        hub.remember_look_part("patterns", &json!({ "display-1": "grid" }));
        hub.remember_looks(json!({ "type": "look-update", "themes": { "display-1": {} }, "look": null, "layers": null }));
        assert_eq!(kept(&hub)["patterns"]["display-1"], "grid");
        hub.remember_look_part("patterns", &json!({ "display-1": null }));
        assert!(kept(&hub)["patterns"]["display-1"].is_null(), "taking it down is kept too");
    }

    #[test]
    fn state_reports_are_kept_per_window_and_bounded() {
        let hub = Hub::new();
        assert!(hub.report_state(json!({ "key": "main", "liveQueue": ["John 3:16"] }), 40));
        assert!(hub.report_state(json!({ "key": "main", "liveQueue": ["Romans 8:28"] }), 40));
        assert_eq!(hub.state_reports()["main"]["liveQueue"][0], "Romans 8:28", "the newest report replaces the last");
        assert!(!hub.report_state(json!({ "liveQueue": [] }), 10), "no key");
        assert!(!hub.report_state(json!({ "key": "big" }), MAX_REPORT_BYTES + 1), "too big");
        for i in 0..MAX_REPORTS { hub.report_state(json!({ "key": format!("output:{i}") }), 10); }
        assert!(!hub.report_state(json!({ "key": "one-too-many" }), 10));
        assert!(hub.report_state(json!({ "key": "main", "liveQueue": [] }), 10), "a known window can still update");
    }
}


#[cfg(test)]
mod layer_slot_tests {
    use super::*;

    fn verse(r: &str) -> Value {
        json!({ "type": "detection", "target": "viewer", "method": "stream", "verses": [{ "book": "John", "chapter": 3, "verse": 16, "reference": r, "text": "For God so loved" }] })
    }
    fn slide(words: &str) -> Value {
        slide_message(&json!({ "book": "Service", "chapter": 0, "verse": 0, "reference": "", "text": words }), &Value::Null, &Value::Null, 1)
    }
    fn state(hub: &Hub) -> Value {
        crate::util::lock(&hub.live).layers_sent.clone()
    }
    fn caught_up(hub: &Hub) -> Vec<Value> {
        hub.catch_up(true, Value::Null, Value::Null).iter().map(|m| serde_json::from_str(m).unwrap()).collect()
    }

    #[test]
    fn a_verse_over_a_slide_leaves_the_slide_in_its_own_slot() {
        let hub = Hub::new();
        hub.broadcast(slide("Welcome"));
        hub.broadcast(verse("John 3:16"));
        {
            let l = crate::util::lock(&hub.live);
            assert!(l.slide.as_ref().is_some_and(|m| m["verses"][0]["text"] == "Welcome"), "the slide is still held");
            assert!(l.bible.as_ref().is_some_and(|m| m["verses"][0]["reference"] == "John 3:16"));
        }
        let st = state(&hub);
        assert_eq!(st["bibleOnTop"], true);
        assert_eq!(st["slideUnderneath"], true);
        assert_eq!((st["on"]["slide"].clone(), st["on"]["bible"].clone()), (json!(true), json!(true)));
    }

    #[test]
    fn a_slide_sent_while_a_verse_is_up_goes_in_its_own_layer_and_the_verse_stays() {
        let hub = Hub::new();
        hub.broadcast(verse("John 3:16"));
        hub.broadcast(slide("Next point"));
        let l = crate::util::lock(&hub.live);
        assert!(l.bible.as_ref().is_some_and(|m| m["verses"][0]["reference"] == "John 3:16"), "the verse is still up");
        assert!(l.slide.as_ref().is_some_and(|m| m["verses"][0]["text"] == "Next point"));
        assert_eq!(l.screen_now.as_ref().map(|m| m["verses"][0]["reference"].clone()), Some(json!("John 3:16")), "the verse is what shows");
        drop(l);
        assert_eq!(state(&hub)["bibleOnTop"], true);
    }

    #[test]
    fn each_layer_clears_alone_and_clearing_all_empties_everything() {
        let hub = Hub::new();
        hub.broadcast(slide("Welcome"));
        hub.broadcast(verse("John 3:16"));
        hub.broadcast(json!({ "type": "clear-layer", "target": "viewer", "layer": "slide" }));
        {
            let l = crate::util::lock(&hub.live);
            assert!(l.slide.is_none() && l.bible.is_some(), "clearing the slide leaves the verse");
        }
        assert_eq!(state(&hub)["on"]["slide"], false);
        hub.broadcast(slide("Welcome again"));
        hub.broadcast(json!({ "type": "clear-layer", "target": "viewer", "layer": "bible" }));
        {
            let l = crate::util::lock(&hub.live);
            assert!(l.bible.is_none() && l.slide.is_some(), "clearing the verse leaves the slide");
            assert_eq!(l.screen_now.as_ref().map(|m| m["verses"][0]["text"].clone()), Some(json!("Welcome again")), "the slide shows again");
        }
        hub.broadcast(slide("Again"));
        hub.broadcast(json!({ "type": "media", "target": "viewer", "src": "/m.png", "kind": "image" }));
        hub.broadcast(json!({ "type": "clear-layer", "target": "viewer", "layer": "all" }));
        let l = crate::util::lock(&hub.live);
        assert!(l.slide.is_none() && l.bible.is_none() && l.media.is_none());
    }

    #[test]
    fn repeat_flipped_on_the_video_up_is_kept_for_screens_opened_later() {
        let hub = Hub::new();
        hub.broadcast(json!({ "type": "media", "target": "viewer", "src": "/v.mp4", "kind": "video", "loop": true }));
        hub.broadcast(json!({ "type": "media-control", "target": "viewer", "action": "loop", "value": false }));
        assert_eq!(crate::util::lock(&hub.live).media.as_ref().unwrap()["loop"], false);
        hub.broadcast(json!({ "type": "media-control", "target": "viewer", "action": "loop", "value": true }));
        assert_eq!(crate::util::lock(&hub.live).media.as_ref().unwrap()["loop"], true);
    }

    #[test]
    fn a_cleared_timer_keeps_counting_and_says_it_is_off_the_screens() {
        let hub = Hub::new();
        let mut rx = hub.subscribe();
        let mut tick = || {
            hub.broadcast(json!({ "type": "action", "actionId": "stage-timer", "target": "viewer", "payload": { "remainingMs": 60_000 } }));
            let mut last = Value::Null;
            while let Ok(m) = rx.try_recv() {
                let v: Value = serde_json::from_str(&m).unwrap();
                if v["type"] == "action" {
                    last = v;
                }
            }
            last["payload"].clone()
        };
        assert_eq!(tick(), json!({ "remainingMs": 60_000 }));
        hub.broadcast(json!({ "type": "clear-layer", "target": "viewer", "layer": "bible" }));
        assert!(tick()["offScreen"].is_null(), "another layer's clear leaves it");
        for layer in ["timer", "all"] {
            hub.broadcast(json!({ "type": "clear-layer", "target": "viewer", "layer": layer }));
            assert_eq!(tick(), json!({ "remainingMs": 60_000, "offScreen": true }), "still counting after clearing {layer}");
            hub.broadcast(json!({ "type": "timer-slide", "target": "viewer", "look": {} }));
            assert!(tick()["offScreen"].is_null(), "shown again");
        }
        hub.broadcast(json!({ "type": "clear-layer", "target": "viewer", "layer": "timer" }));
        hub.timer_started();
        assert!(tick()["offScreen"].is_null(), "the next one is on screen");
    }

    #[test]
    fn a_timer_past_its_time_keeps_its_design_for_screens_opened_later() {
        let hub = Hub::new();
        let at = |payload: Value| hub.broadcast(json!({ "type": "action", "actionId": "stage-timer", "target": "viewer", "payload": payload }));
        hub.broadcast(json!({ "type": "timer-slide", "target": "viewer", "look": {} }));
        at(json!({ "remainingMs": 0 }));
        at(json!({ "remainingMs": -5_000 }));
        assert!(crate::util::lock(&hub.live).timer.is_some());
        at(json!({ "remainingMs": 0, "cleared": true }));
        assert!(crate::util::lock(&hub.live).timer.is_none());
    }

    #[test]
    fn a_window_that_connects_is_sent_each_layer_the_slide_first() {
        let hub = Hub::new();
        hub.broadcast(slide("Welcome"));
        let ours = |msgs: &[Value]| msgs.iter().filter(|m| m["type"] == "detection").map(|m| m["verses"][0]["text"].clone()).collect::<Vec<_>>();
        assert_eq!(ours(&caught_up(&hub)), vec![json!("Welcome")]);
        hub.broadcast(verse("John 3:16"));
        assert_eq!(ours(&caught_up(&hub)), vec![json!("Welcome"), json!("For God so loved")], "the slide, then the verse over it");
    }

    #[test]
    fn back_snapshots_each_layer() {
        let hub = Hub::new();
        hub.broadcast(slide("Welcome"));
        hub.broadcast(verse("John 3:16"));
        hub.broadcast(verse("Romans 8:28"));
        let l = crate::util::lock(&hub.live);
        assert_eq!(l.history.len(), 3);
        // Before the slide: nothing on any layer.
        let first = &l.history[0];
        assert!(first.screen.is_none() && first.slide.is_none() && first.bible.is_none());
        // Before the first verse: the slide was up, the Bible layer empty.
        let second = &l.history[1];
        assert!(second.screen.as_ref().is_some_and(|m| m["verses"][0]["text"] == "Welcome"));
        assert!(second.slide.is_some() && second.bible.is_none());
        // Before the second verse: the first verse on the Bible layer, the slide still beneath it.
        let third = &l.history[2];
        assert!(third.bible.as_ref().is_some_and(|m| m["verses"][0]["reference"] == "John 3:16"));
        assert!(third.slide.as_ref().is_some_and(|m| m["verses"][0]["text"] == "Welcome"), "the slide beneath the verse");
    }
}
