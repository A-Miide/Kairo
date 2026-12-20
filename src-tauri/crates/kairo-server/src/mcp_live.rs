//! What an assistant may do during a service, by the access the operator gives it (setting `mcpAccess`):
//!
//! - **Prepare only** (`prepare`, the default): the preparation tools in mcp.rs, and where to drop files for Kairo.
//! - **Watch and suggest** (`suggest`): also reads what is live (each layer, the Live Queue, the lights, the last words
//!   heard) and offers verses in Possible Matches, where the operator decides.
//! - **Run the service** (`control`): also puts scripture and playlist items on screen, clears layers, presses the same
//!   buttons a remote control may (osc.rs `ACTIONS`, less listening, streaming, recording and Auto-send), calls lighting
//!   looks and cues, sets the room's mood and sends the stage a message.
//!
//! Every tool goes through [`needs`] in mcp.rs `call`: one check, so no tool can be reached past the access given. A
//! live change is told to the operator in the bell (`notice`, source "assistant") and logged; nothing here listens,
//! streams, records, changes settings or deletes.

use serde_json::{json, Value};

use super::{tool, translation_prop, verses_for, Args};
use crate::Shared;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub(super) enum Access {
    Prepare,
    Suggest,
    Control,
}

impl Access {
    pub(super) fn from_setting(v: Option<&str>) -> Access {
        match v {
            Some("control") => Access::Control,
            Some("suggest") => Access::Suggest,
            _ => Access::Prepare,
        }
    }

    pub(super) fn as_str(self) -> &'static str {
        match self {
            Access::Prepare => "prepare",
            Access::Suggest => "suggest",
            Access::Control => "control",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Access::Prepare => "Prepare only",
            Access::Suggest => "Watch and suggest",
            Access::Control => "Run the service",
        }
    }
}

pub(super) async fn access(app: &Shared) -> Access {
    Access::from_setting(app.settings.str("mcpAccess").await.as_deref())
}

/// The access a tool needs; `None` for a tool Kairo doesn't have.
pub(super) fn needs(tool: &str) -> Option<Access> {
    Some(match tool {
        "search_songs" | "get_song" | "add_song" | "search_bible" | "get_passage" | "list_bible_translations" | "list_playlists"
        | "get_playlist" | "create_playlist" | "add_to_playlist" | "create_slides_deck" | "get_received_folder" => Access::Prepare,
        "get_live_state" | "list_lights" | "offer_scripture" => Access::Suggest,
        "show_scripture" | "show_playlist_item" | "clear_screen" | "run_action" | "set_lights" | "fire_cue" | "set_mood"
        | "stage_message" => Access::Control,
        _ => return None,
    })
}

/// Why a tool was refused, for the assistant to tell the person it works with.
pub(super) fn refusal(tool: &str, need: Access, have: Access) -> String {
    format!(
        "{tool} needs Kairo's assistant access set to “{}”; it is “{}”. The operator changes it in Kairo: Settings → Integrations → AI assistant.",
        need.label(),
        have.label()
    )
}

/// Remote-control actions an assistant may never press: listening, streaming and recording are the operator's, and
/// Auto-send is a setting.
const NOT_FOR_ASSISTANTS: &[&str] =
    &["toggle-listening", "listen-start", "listen-stop", "stream-start", "stream-stop", "record-start", "record-stop", "auto-send-on", "auto-send-off"];

fn actions() -> Vec<&'static str> {
    crate::osc::ACTIONS.iter().copied().filter(|a| !NOT_FOR_ASSISTANTS.contains(a)).collect()
}

/// The page's line in the bell, and the log's.
fn tell(app: &Shared, what: &str) {
    eprintln!("[MCP] {what}");
    app.hub.broadcast(json!({ "type": "notice", "text": format!("Assistant: {what}"), "source": "assistant", "kind": "info", "at": crate::util::epoch_ms() }));
}

// ── Tool list ───────────────────────────────────────────────────────────────

pub(super) fn tools() -> Vec<Value> {
    vec![
        tool("get_received_folder", "Where to drop files",
            "The folder on this computer that Kairo watches for files (its Received list): a slide deck (.pptx, .kairo, ProPresenter), a Word or text document, a song file, a theme, a picture, a video or audio. A file saved there shows in Kairo for the operator to bring in with one click. Off until the operator picks the folder.",
            true, json!({}), &[]),
        tool("get_live_state", "What's live now",
            "What is on each screen layer now (scripture, slide or song line, media, timer), the stage message, the Live Queue, whether Kairo is listening, the playlist open in Kairo and the slide up from it, the lights and the room's mood, and the last lines of speech heard with how long ago. Read this before advising or changing anything live.",
            true, json!({
                "heardLines": { "type": "integer", "minimum": 1, "maximum": 40, "description": "How many of the last lines heard to include (default 15)." }
            }), &[]),
        tool("list_lights", "List lights and cues",
            "The lighting looks (id and name, for set_lights), the cues (for fire_cue) and the remote-control actions run_action takes.",
            true, json!({}), &[]),
        tool("offer_scripture", "Offer a verse to the operator",
            "Puts verses in Kairo's Possible Matches, where the operator sends them or not. Nothing goes on screen. At most 5 verses.",
            false, json!({ "reference": { "type": "string", "minLength": 1, "maxLength": 100 }, "translation": translation_prop() }), &["reference"]),
        tool("show_scripture", "Put a verse on screen",
            "Puts one verse on the screens now, in the church's translation, on the Bible layer (over any slide), as Kairo's detector would. One verse at a time: for a passage, show each verse as it is read.",
            false, json!({ "reference": { "type": "string", "minLength": 1, "maxLength": 100, "description": "One verse (\"John 3:16\")." } }), &["reference"]),
        tool("show_playlist_item", "Put a playlist item on screen",
            "Sends one slide of an item in the playlist open in Kairo (a song, a slide deck, scripture, media): the same as the operator pressing it. Ids from get_playlist; get_live_state says which playlist is open.",
            false, json!({
                "playlistId": { "type": "string", "minLength": 1, "maxLength": 100 },
                "itemId": { "type": "string", "minLength": 1, "maxLength": 100 },
                "slide": { "type": "integer", "minimum": 1, "maximum": 1000, "description": "Which slide of the item, from 1 (default 1)." }
            }), &["playlistId", "itemId"]),
        tool("clear_screen", "Clear a screen layer",
            "Takes one layer off the screens: bible (the verse; a slide beneath shows), slide, media, timer, or all.",
            false, json!({ "layer": { "type": "string", "enum": ["bible", "slide", "media", "timer", "all"] } }), &["layer"]),
        tool("run_action", "Press a control",
            "Does what a button in Kairo's Controls does: next or previous slide, next segment, previous verse, clear a layer, audio play/pause/next, the video director's layouts and inputs, macros, light buttons, cue columns, blackout. list_lights lists them all.",
            false, json!({ "action": { "type": "string", "enum": actions() } }), &["action"]),
        tool("set_lights", "Call a lighting look",
            "Calls one of the church's lighting looks (by id or name from list_lights), with an optional fade in seconds; or turns blackout on or off.",
            false, json!({
                "look": { "type": "string", "maxLength": 100, "description": "A look's id or name." },
                "fade": { "type": "number", "minimum": 0, "maximum": 30, "description": "Fade time in seconds (the look's own when left out)." },
                "blackout": { "type": "boolean", "description": "true turns every light off; false brings them back." }
            }), &[]),
        tool("fire_cue", "Fire a cue",
            "Runs one of the cues set up in Kairo's Screens → Cues by its name (list_lights): its layers and its lights, all together.",
            false, json!({ "cue": { "type": "string", "minLength": 1, "maxLength": 80 } }), &["cue"]),
        tool("set_mood", "Set the room's mood",
            "Sets the room's colours: the lights set to follow the screen ease to the primary colour, and linked Kairo PCs share it. Colours as #rrggbb.",
            false, json!({
                "primary": { "type": "string", "pattern": "^#[0-9A-Fa-f]{6}$" },
                "secondary": { "type": "string", "pattern": "^#[0-9A-Fa-f]{6}$" }
            }), &["primary"]),
        tool("stage_message", "Message the stage",
            "Shows a short message on the stage monitors (to the preacher or band), the audience screens, or both. An empty text takes it down.",
            false, json!({
                "text": { "type": "string", "maxLength": 200 },
                "to": { "type": "string", "enum": ["monitors", "screens", "all"], "description": "Default monitors." }
            }), &["text"]),
    ]
}

/// Runs a tool of this module; `None` for a tool that is mcp.rs's own.
pub(super) async fn call(app: &Shared, name: &str, args: &Value) -> Option<Result<Value, String>> {
    Some(match name {
        "get_received_folder" => received_folder(app, args).await,
        "get_live_state" => live_state(app, args).await,
        "list_lights" => list_lights(app, args),
        "offer_scripture" => offer_scripture(app, args).await,
        "show_scripture" => show_scripture(app, args).await,
        "show_playlist_item" => show_playlist_item(app, args).await,
        "clear_screen" => clear_screen(app, args).await,
        "run_action" => run_action(app, args),
        "set_lights" => set_lights(app, args).await,
        "fire_cue" => fire_cue(app, args),
        "set_mood" => set_mood(app, args),
        "stage_message" => stage_message(app, args),
        _ => return None,
    })
}

// ── Reading ─────────────────────────────────────────────────────────────────

async fn received_folder(app: &Shared, args: &Value) -> Result<Value, String> {
    Args::new(args, &[], "the arguments")?;
    let on = app.settings.bool("inboxEnabled").await == Some(true);
    let folder = app.settings.str("inboxFolder").await.filter(|f| !f.trim().is_empty());
    let accepts = ["pptx", "kairo", "pro", "probundle", "proplaylist", "docx", "txt", "md", "rtf", "ews", "ewsx", "protheme", "kairotheme", "jpg", "png", "mp4", "mov", "mp3", "wav"];
    match (on, folder) {
        (true, Some(f)) => Ok(json!({ "folder": f, "accepts": accepts, "note": "Save a finished file here (not one still being written); it shows in Kairo's Received list for the operator to bring in." })),
        _ => Err("Kairo isn't watching a folder for files. The operator turns it on in Settings → Integrations → Cloud folder.".into()),
    }
}

/// A layer's message, in short: what a person would read off the screen.
fn layer_summary(msg: &Option<Value>) -> Value {
    let Some(m) = msg else { return Value::Null };
    let v = &m["verses"][0];
    let text = |s: &Value| super::short(s, 300);
    if v.is_object() {
        let is_verse = v["book"].as_str().is_some_and(|b| !b.is_empty() && b != "Service") && v["chapter"].as_u64().unwrap_or(0) > 0;
        return json!({
            "kind": if is_verse { "scripture" } else if v["songSlide"] == true { "song" } else { "slide" },
            "reference": if is_verse { v["reference"].clone() } else { Value::Null },
            "label": super::short(&v["label"], 80),
            "text": text(&v["text"]),
        });
    }
    match m["type"].as_str() {
        Some("media") => json!({ "kind": m["kind"], "file": m["src"].as_str().and_then(|s| s.rsplit(['/', '\\']).next()).map(|s| s.chars().take(120).collect::<String>()) }),
        Some("timer-slide") => json!({ "kind": "timer", "label": super::short(&m["label"], 80), "showing": m["timerText"] }),
        _ => json!({ "kind": m["type"], "reference": m["reference"] }),
    }
}

async fn live_state(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["heardLines"], "the arguments")?;
    let lines = a.count("heardLines", 15, crate::hub::HEARD_KEEP)?;
    let now = crate::util::epoch_ms();
    let mut out = {
        let l = crate::util::lock(&app.hub.live);
        let heard: Vec<Value> = l.heard.iter().rev().take(lines).rev().map(|(at, words)| json!({ "secondsAgo": now.saturating_sub(*at) / 1000, "words": words })).collect();
        json!({
            "screen": {
                "bible": layer_summary(&l.bible),
                "slide": layer_summary(&l.slide),
                "media": layer_summary(&l.media),
                "timer": layer_summary(&l.timer),
                "stageMessage": if l.monitor_message.is_empty() { Value::Null } else { json!({ "text": l.monitor_message, "to": l.monitor_message_to }) },
            },
            "speech": l.connection_state,
            "heard": heard,
        })
    };
    let main = &app.hub.state_reports()["main"];
    out["listening"] = json!(main["listening"] == true);
    out["liveQueue"] = main["liveQueue"].clone();
    out["openPlaylist"] = json!({ "id": main["activePlaylistId"], "name": main["activePlaylistName"] });
    out["liveItem"] = main["liveSlide"].clone();
    out["lights"] = app.link.lights_elsewhere().unwrap_or_else(crate::lighting::report);
    out["mood"] = crate::mood::kept().unwrap_or(Value::Null);
    Ok(out)
}

fn list_lights(app: &Shared, args: &Value) -> Result<Value, String> {
    Args::new(args, &[], "the arguments")?;
    let looks: Vec<Value> = crate::lighting::scenes().iter().map(|s| json!({ "id": s["id"], "name": s["name"] })).collect();
    let cues = app.hub.state_reports()["main"]["cues"].clone();
    Ok(json!({ "looks": looks, "cues": if cues.is_array() { cues } else { json!([]) }, "actions": actions() }))
}

// ── Suggesting ──────────────────────────────────────────────────────────────

async fn offer_scripture(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["reference", "translation"], "the arguments")?;
    let reference = a.required("reference", 100, false)?;
    let verses = verses_for(app, &reference, a.text("translation", 24, false)?, 5).await?;
    let refs: Vec<Value> = verses.iter().map(|v| v["reference"].clone()).collect();
    app.hub.broadcast(json!({ "type": "detection", "verses": verses, "method": "assistant", "target": "suggestions", "timestamp": crate::util::epoch_ms() }));
    eprintln!("[MCP] Offered {reference}");
    Ok(json!({ "offered": refs }))
}

// ── Running the service ─────────────────────────────────────────────────────

async fn show_scripture(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["reference"], "the arguments")?;
    let reference = a.required("reference", 100, false)?;
    let mut verses = verses_for(app, &reference, None, 1)
        .await
        .map_err(|e| if e.contains("at most") { "Show one verse at a time (\"John 3:16\"), each as it is read.".to_string() } else { e })?;
    let verse = verses.remove(0);
    let shown = verse["reference"].clone();
    crate::routes::send_service_slide(app, verse, Value::Null, true, false, Value::Null).await;
    tell(app, &format!("put {} on screen", shown.as_str().unwrap_or(&reference)));
    Ok(json!({ "onScreen": shown }))
}

async fn show_playlist_item(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["playlistId", "itemId", "slide"], "the arguments")?;
    let playlist = a.required("playlistId", 100, false)?;
    let item = a.required("itemId", 100, false)?;
    let slide = a.count("slide", 1, 1000)?;
    let open = app.hub.state_reports()["main"]["activePlaylistId"].as_str().map(str::to_string);
    if open.as_deref().is_some_and(|o| o != playlist) {
        return Err("That playlist isn't the one open in Kairo. Only items of the open playlist (get_live_state, openPlaylist) are shown, so the operator's view doesn't change under them.".into());
    }
    let p = crate::playlists::path(app);
    let doc = crate::util::blocking(move || super::read_playlists(&p)).await??.ok_or("No playlists are saved on this computer yet.")?;
    let pl = doc["playlists"].as_array().into_iter().flatten().find(|pl| pl["id"] == playlist.as_str()).ok_or("No playlist has that id. Use list_playlists.")?;
    let it = pl["items"].as_array().into_iter().flatten().find(|it| it["id"] == item.as_str()).ok_or("That playlist has no item with that id. Use get_playlist.")?;
    let title = it["title"].as_str().unwrap_or("an item").chars().take(80).collect::<String>();
    app.hub.broadcast(json!({ "type": "action", "actionId": "assistant-send-item", "payload": { "playlistId": playlist, "itemId": item, "slide": slide - 1 } }));
    tell(app, &format!("sent {title}, slide {slide}"));
    Ok(json!({ "sent": { "itemId": item, "title": title, "slide": slide } }))
}

async fn clear_screen(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["layer"], "the arguments")?;
    let layer = a.required("layer", 10, false)?;
    if !["bible", "slide", "media", "timer", "all"].contains(&layer.as_str()) {
        return Err("\"layer\" must be bible, slide, media, timer or all.".into());
    }
    crate::routes::clear_layer(app, &layer).await;
    tell(app, &format!("cleared {}", if layer == "all" { "every layer".to_string() } else { format!("the {layer} layer") }));
    Ok(json!({ "cleared": layer }))
}

fn run_action(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["action"], "the arguments")?;
    let action = a.required("action", 40, false)?;
    if !actions().contains(&action.as_str()) {
        return Err(format!("\"{action}\" isn't a control an assistant may press. list_lights lists them."));
    }
    app.hub.broadcast(json!({ "type": "remote", "action": action }));
    tell(app, &format!("pressed {action}"));
    Ok(json!({ "pressed": action }))
}

async fn set_lights(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["look", "fade", "blackout"], "the arguments")?;
    if let Some(on) = args.get("blackout").filter(|v| !v.is_null()) {
        let on = on.as_bool().ok_or("\"blackout\" must be true or false.")?;
        let action = if on { "blackout-on" } else { "blackout-off" };
        app.hub.broadcast(json!({ "type": "remote", "action": action }));
        tell(app, if on { "turned blackout on" } else { "turned blackout off" });
        return Ok(json!({ "blackout": on }));
    }
    let want = a.required("look", 100, false)?;
    let fade = match args.get("fade") {
        None | Some(Value::Null) => None,
        Some(v) => Some(v.as_f64().filter(|f| (0.0..=30.0).contains(f)).ok_or("\"fade\" must be from 0 to 30 seconds.")? as f32),
    };
    let looks = crate::lighting::scenes();
    let found = looks
        .iter()
        .find(|s| s["id"] == want.as_str())
        .or_else(|| looks.iter().find(|s| s["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(&want))))
        .ok_or_else(|| format!("No lighting look is called \"{want}\". list_lights lists them."))?;
    let (id, name) = (found["id"].as_str().unwrap_or("").to_string(), found["name"].as_str().unwrap_or(&want).to_string());
    crate::lighting::call(app, &id, fade).await?;
    tell(app, &format!("called the {name} lights"));
    Ok(json!({ "look": name }))
}

/// A cue's name as the page knows it (clip_grid_logic.js cueSlug): "cue-<slug>", letters and digits, one hyphen
/// between words, at most 40 characters.
fn cue_slug(name: &str) -> Option<String> {
    let s = name.trim().strip_prefix("cue-").unwrap_or(name.trim()).to_lowercase();
    let mut slug: String = s.split(|c: char| !c.is_ascii_alphanumeric()).filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    slug.truncate(40);
    let slug = slug.trim_end_matches('-').to_string();
    (!slug.is_empty()).then_some(slug)
}

/// The page's action id for a cue named `name`: found in the cues it reports (by id or by name), else made from the name.
fn cue_action(name: &str, cues: &Value) -> Option<String> {
    let slug = cue_slug(name).map(|s| format!("cue-{s}"));
    let label = format!("Cue: {}", name.trim());
    if let Some(list) = cues.as_array() {
        return list
            .iter()
            .find(|c| slug.as_deref().is_some_and(|s| c["id"] == s) || c["label"].as_str().is_some_and(|l| l.eq_ignore_ascii_case(&label)))
            .and_then(|c| c["id"].as_str().map(str::to_string));
    }
    slug
}

fn fire_cue(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["cue"], "the arguments")?;
    let name = a.required("cue", 80, false)?;
    let action = cue_action(&name, &app.hub.state_reports()["main"]["cues"]).ok_or_else(|| format!("No cue is called \"{name}\". list_lights lists them."))?;
    app.hub.broadcast(json!({ "type": "remote", "action": action }));
    tell(app, &format!("fired the {name} cue"));
    Ok(json!({ "fired": action }))
}

fn set_mood(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["primary", "secondary"], "the arguments")?;
    a.required("primary", 7, false)?;
    let mood = crate::mood::clean(args).ok_or("\"primary\" must be a colour as #rrggbb.")?;
    if let Some(c) = mood["primary"].as_str().and_then(kairo_lighting::model::parse_color) {
        crate::lighting::follow(c);
    }
    crate::mood::set(mood.clone());
    tell(app, &format!("set the mood to {}", mood["primary"].as_str().unwrap_or("")));
    Ok(json!({ "mood": mood }))
}

fn stage_message(app: &Shared, args: &Value) -> Result<Value, String> {
    let a = Args::new(args, &["text", "to"], "the arguments")?;
    let text: String = a.text("text", 200, false)?.unwrap_or_default().split_whitespace().collect::<Vec<_>>().join(" ");
    let to = match a.text("to", 10, false)?.as_deref() {
        None | Some("monitors") => "monitors",
        Some("screens") => "screens",
        Some("all") => "all",
        Some(_) => return Err("\"to\" must be monitors, screens or all.".into()),
    };
    app.hub.broadcast(json!({ "type": "monitor-message", "text": text, "to": to }));
    tell(app, &if text.is_empty() { "took the stage message down".to_string() } else { format!("sent the {to} “{text}”") });
    Ok(json!({ "text": text, "to": to }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_tool_has_a_level_and_the_default_is_prepare() {
        for t in tools() {
            assert!(needs(t["name"].as_str().unwrap()).is_some(), "{} has no access level", t["name"]);
        }
        assert_eq!(Access::from_setting(None), Access::Prepare);
        assert_eq!(Access::from_setting(Some("anything")), Access::Prepare);
        assert_eq!(needs("show_scripture"), Some(Access::Control));
        assert_eq!(needs("get_live_state"), Some(Access::Suggest));
        assert_eq!(needs("no_such_tool"), None);
    }

    #[test]
    fn an_assistant_never_listens_streams_records_or_changes_auto_send() {
        let a = actions();
        for no in NOT_FOR_ASSISTANTS {
            assert!(crate::osc::ACTIONS.contains(no), "{no} is no longer a remote action");
            assert!(!a.contains(no));
        }
        assert!(a.contains(&"slide-next") && a.contains(&"blackout-on"));
    }

    #[test]
    fn a_cue_name_becomes_the_pages_slug() {
        assert_eq!(cue_slug("Worship").as_deref(), Some("worship"));
        assert_eq!(cue_slug("cue-altar-call").as_deref(), Some("altar-call"));
        assert_eq!(cue_slug("Altar Call!").as_deref(), Some("altar-call"));
        assert_eq!(cue_slug("  "), None);
        let cues = json!([{ "id": "cue-louange", "label": "Cue: Louangé" }]);
        assert_eq!(cue_action("Louangé", &cues).as_deref(), Some("cue-louange"), "found by its name, accents and all");
        assert_eq!(cue_action("Prayer", &cues), None, "a cue the page doesn't have");
        assert_eq!(cue_action("Prayer", &Value::Null).as_deref(), Some("cue-prayer"), "no list yet: made from the name");
    }
}
