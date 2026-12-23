//! The cloud folder ("Received"): a folder on this computer that the church's own sync app keeps
//! in step with volunteers' computers. Kairo checks it every few seconds and lists what arrived;
//! the operator brings an item in with one click. Kairo never talks to a cloud service and never
//! writes to, moves or deletes anything in the folder: what it remembers (imported, dismissed)
//! is kept in its own data folder (`inbox.json`), by folder.
//!
//! Settings: `inboxEnabled` (bool) and `inboxFolder` (the folder's full path). See
//! docs/CLOUD_FOLDER.md.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

use axum::extract::{Path as UrlPath, Query, Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use serde_json::{json, Map, Value};

use crate::media::{Media, MediaError};
use crate::Shared;

/// How often the folder is checked. A sync app writes in bursts; a plain listing this often is
/// cheap, and works the same on network and cloud drives, where change notifications don't.
const POLL_EVERY: Duration = Duration::from_secs(10);
/// How long a file must stay the same size and date before it is listed: still growing means
/// the sync app is still writing it.
const SETTLE: Duration = Duration::from_secs(5);
/// Most files listed (newest first), and most folder entries looked at in one check.
const MAX_ITEMS: usize = 500;
const MAX_ENTRIES: usize = 5000;
/// Imported and dismissed marks kept per folder (oldest forgotten first).
const MAX_MARKS: usize = 2000;
/// Largest deck or song file read for import: the size `/api/service/import` takes.
const MAX_IMPORT_BYTES: u64 = 380 * 1024 * 1024;

/// What a file is, by its extension: what Kairo can bring in, and how.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Kind {
    Deck,
    ProPresenter,
    PowerPoint,
    Word,
    Pdf,
    Text,
    EasyWorship,
    Theme,
    Image,
    Video,
    Audio,
    Unsupported,
}

impl Kind {
    pub(crate) fn of(name: &str) -> Kind {
        let ext = Path::new(name).extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
        match ext.as_str() {
            "kairo" => Kind::Deck,
            "pro" | "pro6" | "pro7" | "probundle" | "proplaylist" => Kind::ProPresenter,
            "pptx" => Kind::PowerPoint,
            "docx" => Kind::Word,
            "pdf" => Kind::Pdf,
            "txt" | "md" | "rtf" => Kind::Text,
            // A song library's .db needs its companion file picked with it: not on its own.
            "ews" | "ewsx" => Kind::EasyWorship,
            "protheme" | "kairotheme" => Kind::Theme,
            _ if crate::media::is_audio(name) => Kind::Audio,
            _ => match crate::media::kind_for(name) {
                Some("image") => Kind::Image,
                Some("video") => Kind::Video,
                _ => Kind::Unsupported,
            },
        }
    }

    /// The Received view's filter it falls under: slides and songs, pictures and video, sound, or
    /// what Kairo can't bring in.
    fn group(self) -> &'static str {
        match self {
            Kind::Image | Kind::Video => "media",
            Kind::Audio => "audio",
            Kind::Unsupported => "unsupported",
            _ => "slides",
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Kind::Deck => "deck",
            Kind::ProPresenter => "propresenter",
            Kind::PowerPoint => "powerpoint",
            Kind::Word => "word",
            Kind::Pdf => "pdf",
            Kind::Text => "text",
            Kind::EasyWorship => "easyworship",
            Kind::Theme => "theme",
            Kind::Image => "image",
            Kind::Video => "video",
            Kind::Audio => "audio",
            Kind::Unsupported => "unsupported",
        }
    }
}

/// A name a sync app or an editor writes while it works, or a system file: never listed.
fn ignored(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    const PARTIAL: &[&str] = &[".tmp", ".temp", ".part", ".partial", ".crdownload", ".download", ".downloading", ".gdoc", ".gsheet", ".gslides", ".gdraw", ".gform", ".gmap", ".gsite"];
    name.starts_with('.')
        || name.starts_with('~')
        || PARTIAL.iter().any(|s| lower.ends_with(s))
        || matches!(lower.as_str(), "thumbs.db" | "desktop.ini" | "icon\r")
}

fn mtime_ms(m: &std::fs::Metadata) -> u64 {
    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

/// A file found in the folder.
struct Found {
    rel: String,
    name: String,
    size: u64,
    modified: u64,
}

/// The files in `root` and in its folders one level down (not deeper), skipping links, hidden
/// folders and the names in [`ignored`]. Only names, sizes and dates are read here, never contents.
fn list_files(root: &Path) -> Result<Vec<Found>, String> {
    let mut out = Vec::new();
    let mut looked = 0;
    let top = std::fs::read_dir(root).map_err(|e| e.to_string())?;
    for e in top.flatten() {
        looked += 1;
        if looked > MAX_ENTRIES {
            break;
        }
        let Ok(name) = e.file_name().into_string() else { continue };
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_symlink() || ignored(&name) {
            continue;
        }
        if ft.is_dir() {
            // A folder that can't be read right now is skipped; the next check tries again.
            let Ok(sub) = std::fs::read_dir(e.path()) else { continue };
            for s in sub.flatten() {
                looked += 1;
                if looked > MAX_ENTRIES {
                    break;
                }
                let Ok(n) = s.file_name().into_string() else { continue };
                if ignored(&n) || !s.file_type().is_ok_and(|t| t.is_file()) {
                    continue;
                }
                if let Ok(m) = s.metadata() {
                    out.push(Found { rel: format!("{name}/{n}"), name: n, size: m.len(), modified: mtime_ms(&m) });
                }
            }
        } else if ft.is_file() {
            if let Ok(m) = e.metadata() {
                out.push(Found { rel: name.clone(), name, size: m.len(), modified: mtime_ms(&m) });
            }
        }
    }
    Ok(out)
}

/// The same file, the same id; a file replaced with a new version (new size or date) is new again.
fn item_id(rel: &str, size: u64, modified: u64) -> String {
    use sha2::{Digest, Sha256};
    let h = Sha256::digest(format!("{rel}\0{size}\0{modified}").as_bytes());
    h.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

#[derive(Clone)]
struct Item {
    id: String,
    rel: String,
    name: String,
    kind: Kind,
    size: u64,
    modified: u64,
    /// Who last saved it, for the kinds of file that say (file_author.rs). None: not looked up yet.
    author: Option<Option<String>>,
}

/// A file's size and date, and since when it has had them.
struct Seen {
    sig: (u64, u64),
    since: Instant,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Mark {
    Imported,
    Dismissed,
}

impl Mark {
    fn as_str(self) -> &'static str {
        match self {
            Mark::Imported => "imported",
            Mark::Dismissed => "dismissed",
        }
    }
}

/// Imported and dismissed items, by folder then id: (mark, when, in ms, where an imported item
/// went, as the page named it).
type Marks = HashMap<String, HashMap<String, (Mark, u64, Option<String>)>>;

#[derive(Default)]
struct InboxState {
    /// The folder last checked (its real path), when there is one.
    folder: Option<PathBuf>,
    reachable: bool,
    message: Option<String>,
    items: Vec<Item>,
    /// Files seen but not listed yet: still being written, or not checked twice yet.
    arriving: usize,
    seen: HashMap<String, Seen>,
    marks: Marks,
    /// The count last told to the windows.
    sent: Option<usize>,
}

impl InboxState {
    fn key(&self) -> String {
        self.folder.as_deref().map(|f| f.to_string_lossy().into_owned()).unwrap_or_default()
    }

    fn status(&self, id: &str) -> Option<Mark> {
        self.marks.get(&self.key()).and_then(|m| m.get(id)).map(|m| m.0)
    }

    /// Where an imported item went ("Sunday Service", "Song Library · Worship"), when the page said.
    fn went_to(&self, id: &str) -> Option<&str> {
        self.marks.get(&self.key()).and_then(|m| m.get(id)).and_then(|m| m.2.as_deref())
    }

    fn new_count(&self) -> usize {
        self.items.iter().filter(|i| self.status(&i.id).is_none()).count()
    }
}

pub(crate) struct Inbox {
    store: PathBuf,
    settle: Duration,
    state: Mutex<InboxState>,
    /// One check at a time: a check that finds one running is skipped (a hung network drive
    /// must not pile them up).
    scanning: Mutex<()>,
}

/// What a check found that the windows should hear: the new count.
type Notify = Option<usize>;

/// What `GET /api/inbox` lists: `kind` (a group: `slides`, `media`, `audio` or `unsupported`),
/// `q` (words in the file's name, folder or author), `status` (`new`, `imported` or `dismissed`), and a
/// page of it (`offset`, `limit`). Left out, each lists everything.
#[derive(Default, Debug, PartialEq)]
pub(crate) struct Filter {
    group: Option<String>,
    q: String,
    status: Option<String>,
    offset: usize,
    limit: Option<usize>,
}

impl Filter {
    /// From the query string; Err with a sentence when a value can't be used.
    fn from_query(q: &HashMap<String, String>) -> Result<Filter, String> {
        let pick = |key: &str, allowed: &[&str]| -> Result<Option<String>, String> {
            match q.get(key).map(|v| v.trim()).filter(|v| !v.is_empty() && *v != "all") {
                None => Ok(None),
                Some(v) if allowed.contains(&v) => Ok(Some(v.to_string())),
                Some(v) => Err(format!("{key} can't be \"{v}\"; it is one of {}.", allowed.join(", "))),
            }
        };
        let number = |key: &str| -> Result<Option<usize>, String> {
            q.get(key).filter(|v| !v.is_empty()).map(|v| v.parse::<usize>().map_err(|_| format!("{key} must be a whole number."))).transpose()
        };
        Ok(Filter {
            group: pick("kind", &["slides", "media", "audio", "unsupported"])?,
            q: q.get("q").map(|v| v.trim().chars().take(200).collect()).unwrap_or_default(),
            status: pick("status", &["new", "imported", "dismissed"])?,
            offset: number("offset")?.unwrap_or(0),
            limit: number("limit")?.map(|n| n.clamp(1, MAX_ITEMS)),
        })
    }
}

impl Inbox {
    pub(crate) fn open(store: PathBuf, settle: Duration) -> Inbox {
        let marks = crate::util::read_store(&store, |b| serde_json::from_slice::<Value>(b).ok()).map(|v| marks_from(&v)).unwrap_or_default();
        Inbox { store, settle, state: Mutex::new(InboxState { reachable: true, marks, ..Default::default() }), scanning: Mutex::new(()) }
    }

    /// Checks `folder` (None: the cloud folder is off). Never fails: a folder that can't be read
    /// is reported as not reachable and checked again next time. Blocking.
    pub(crate) fn scan(&self, folder: Option<&Path>, home: Option<&Path>) -> Notify {
        let Ok(_one) = self.scanning.try_lock() else { return None };
        let now = Instant::now();
        let found = folder.map(|f| match crate::media::linkable(f, home) {
            Ok(real) => list_files(&real).map(|v| (real, v)),
            Err(_) if !f.exists() => Err("The cloud folder can't be reached right now (a drive unplugged or the sync app not running). Kairo keeps checking.".to_string()),
            Err(MediaError(_, why)) => Err(why),
        });
        let mut st = crate::util::lock(&self.state);
        let (real, files) = match found {
            None => {
                st.folder = None;
                st.reachable = true;
                st.message = None;
                st.items.clear();
                st.arriving = 0;
                st.seen.clear();
                return self.notify(&mut st, false);
            }
            Some(Err(why)) => {
                if st.reachable {
                    eprintln!("[Inbox] {} can't be read ({why}); checking again in {}s.", folder.map(|f| f.display().to_string()).unwrap_or_default(), POLL_EVERY.as_secs());
                }
                st.reachable = false;
                st.message = Some(why);
                st.items.clear();
                st.arriving = 0;
                return self.notify(&mut st, false);
            }
            Some(Ok(x)) => x,
        };
        if !st.reachable {
            eprintln!("[Inbox] {} can be read again.", real.display());
        }
        if st.folder.as_deref() != Some(real.as_path()) {
            st.seen.clear();
            st.items.clear();
        }
        st.folder = Some(real.clone());
        st.reachable = true;
        st.message = None;
        let before: HashMap<String, Option<Option<String>>> = st.items.iter().map(|i| (i.id.clone(), i.author.clone())).collect();
        let mut seen = HashMap::new();
        let mut items = Vec::new();
        let mut arriving = 0;
        for f in files {
            // An empty file is one a sync app has only just created.
            if f.size == 0 {
                continue;
            }
            let sig = (f.size, f.modified);
            let prev = st.seen.get(&f.rel).filter(|s| s.sig == sig).map(|s| s.since);
            seen.insert(f.rel.clone(), Seen { sig, since: prev.unwrap_or(now) });
            if prev.is_some_and(|t| now.duration_since(t) >= self.settle) {
                let (id, kind) = (item_id(&f.rel, f.size, f.modified), Kind::of(&f.name));
                // Looked up once for each file: the id changes when the file does.
                let author = if matches!(kind, Kind::Word | Kind::PowerPoint) { before.get(&id).cloned().flatten() } else { Some(None) };
                items.push(Item { id, kind, rel: f.rel, name: f.name, size: f.size, modified: f.modified, author });
            } else {
                arriving += 1;
            }
        }
        items.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.rel.cmp(&b.rel)));
        items.truncate(MAX_ITEMS);
        st.seen = seen;
        st.arriving = arriving;
        st.items = items;
        // The files are read with the list free, so a slow drive never holds up the page.
        let unread: Vec<(String, PathBuf)> = st.items.iter().filter(|i| i.author.is_none()).map(|i| (i.id.clone(), real.join(&i.rel))).collect();
        drop(st);
        let read: HashMap<String, Option<String>> = unread.into_iter().filter_map(|(id, p)| Some((id, crate::file_author::of(&p)?))).collect();
        let mut st = crate::util::lock(&self.state);
        for i in &mut st.items {
            if let Some(a) = read.get(&i.id) {
                i.author = Some(a.clone());
            }
        }
        let grew = st.items.iter().any(|i| !before.contains_key(&i.id) && st.status(&i.id).is_none());
        self.notify(&mut st, grew)
    }

    fn notify(&self, st: &mut InboxState, grew: bool) -> Notify {
        let n = st.new_count();
        if grew || st.sent != Some(n) {
            st.sent = Some(n);
            return Some(n);
        }
        None
    }

    /// The listing the page shows (without the settings, which the route adds): everything.
    pub(crate) fn listing(&self) -> Value {
        self.listing_by(&Filter::default())
    }

    /// The listing narrowed by `f` (see [`Filter`]). Items come newest first, gathered by the
    /// folder they are in (the folder with the newest file first), so a page that shows them in
    /// order can put a heading over each folder. `total` is how many match; `counts` says how many
    /// match in each group with the same status and search, for the filter's labels.
    pub(crate) fn listing_by(&self, f: &Filter) -> Value {
        let st = crate::util::lock(&self.state);
        let folder_of = |i: &Item| i.rel.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();
        let status = |i: &Item| st.status(&i.id).map_or("new", Mark::as_str);
        let q = f.q.to_lowercase();
        let shown: Vec<&Item> = st.items.iter().filter(|i| f.status.as_deref().is_none_or(|s| s == status(i)) && (q.is_empty() || i.rel.to_lowercase().contains(&q) || i.author.as_ref().and_then(|a| a.as_deref()).is_some_and(|a| a.to_lowercase().contains(&q)))).collect();
        let mut counts: Map<String, Value> = ["slides", "media", "audio", "unsupported"].iter().map(|g| (g.to_string(), json!(0))).collect();
        for i in &shown {
            if let Some(n) = counts.get_mut(i.kind.group()) {
                *n = json!(n.as_u64().unwrap_or(0) + 1);
            }
        }
        let all = shown.len();
        let mut matching: Vec<&Item> = shown.into_iter().filter(|i| f.group.as_deref().is_none_or(|g| g == i.kind.group())).collect();
        // Items are kept newest first, so a folder's first item is its newest.
        let mut order: HashMap<String, usize> = HashMap::new();
        for i in &matching {
            let n = order.len();
            order.entry(folder_of(i)).or_insert(n);
        }
        matching.sort_by_key(|i| order[&folder_of(i)]);
        let total = matching.len();
        let items: Vec<Value> = matching
            .into_iter()
            .skip(f.offset)
            .take(f.limit.unwrap_or(MAX_ITEMS))
            .map(|i| {
                json!({
                    "id": i.id, "name": i.name, "path": i.rel, "folder": folder_of(i), "kind": i.kind.as_str(), "group": i.kind.group(),
                    "supported": i.kind != Kind::Unsupported, "size": i.size, "modified": i.modified, "author": i.author.as_ref().and_then(|a| a.as_deref()), "status": status(i),
                    "to": st.went_to(&i.id),
                })
            })
            .collect();
        let has_folders = st.items.iter().any(|i| i.rel.contains('/'));
        json!({
            "ok": true, "reachable": st.reachable, "message": st.message, "arriving": st.arriving, "newCount": st.new_count(),
            "total": total, "offset": f.offset, "counts": { "all": all, "groups": counts }, "hasFolders": has_folders, "items": items,
        })
    }

    /// Marks a listed item and saves the marks. Err((code, message)) when there is no such
    /// item, or the marks couldn't be saved (the mark holds until Kairo quits). Blocking.
    /// `to`: where an imported item went, kept to show beside it.
    pub(crate) fn mark(&self, id: &str, mark: Mark, to: Option<&str>) -> Result<Notify, (&'static str, String)> {
        match self.mark_many(&[id.to_string()], mark, to)? {
            (_, 0) => Err(("not_found", "That file is no longer in the cloud folder.".into())),
            (n, _) => Ok(n),
        }
    }

    /// Marks the listed items among `ids` with one save, and answers how many were marked (an
    /// id no longer listed is skipped). Blocking.
    pub(crate) fn mark_many(&self, ids: &[String], mark: Mark, to: Option<&str>) -> Result<(Notify, usize), (&'static str, String)> {
        let mut st = crate::util::lock(&self.state);
        let listed: HashSet<&str> = st.items.iter().map(|i| i.id.as_str()).collect();
        let ids: Vec<String> = ids.iter().filter(|id| listed.contains(id.as_str())).cloned().collect();
        if ids.is_empty() {
            return Ok((None, 0));
        }
        let key = st.key();
        let list = st.marks.entry(key).or_default();
        let at = crate::util::epoch_ms();
        for id in &ids {
            list.insert(id.clone(), (mark, at, to.map(str::to_string)));
        }
        if list.len() > MAX_MARKS {
            let mut by_age: Vec<(u64, String)> = list.iter().map(|(k, v)| (v.1, k.clone())).collect();
            by_age.sort();
            for (_, k) in by_age.into_iter().take(list.len() - MAX_MARKS) {
                list.remove(&k);
            }
        }
        let bytes = serde_json::to_vec_pretty(&marks_to(&st.marks)).unwrap_or_default();
        let n = self.notify(&mut st, false);
        drop(st);
        crate::util::write_atomic(&self.store, &bytes).map_err(|e| {
            eprintln!("[Inbox] could not save {}: {e}", self.store.display());
            ("save_failed", format!("Kairo couldn't save that ({e}); it is forgotten after a restart."))
        })?;
        Ok((n, ids.len()))
    }

    /// A listed item and its file, checked to be inside the folder.
    fn source(&self, id: &str) -> Option<(Item, PathBuf)> {
        let st = crate::util::lock(&self.state);
        let item = st.items.iter().find(|i| i.id == id)?.clone();
        let root = st.folder.clone()?;
        drop(st);
        let path = item.rel.split('/').fold(root.clone(), |p, part| p.join(part)).canonicalize().ok()?;
        (path.starts_with(&root) && path.is_file()).then_some((item, path))
    }
}

fn marks_from(v: &Value) -> Marks {
    let mut out = Marks::new();
    for (folder, list) in v.as_object().into_iter().flatten() {
        let m = out.entry(folder.clone()).or_default();
        for (id, x) in list.as_object().into_iter().flatten() {
            let mark = match x["status"].as_str() {
                Some("imported") => Mark::Imported,
                Some("dismissed") => Mark::Dismissed,
                _ => continue,
            };
            m.insert(id.clone(), (mark, x["at"].as_u64().unwrap_or(0), x["to"].as_str().map(str::to_string)));
        }
    }
    out
}

fn marks_to(marks: &Marks) -> Value {
    Value::Object(
        marks
            .iter()
            .map(|(folder, list)| (folder.clone(), Value::Object(list.iter().map(|(id, (m, at, to))| (id.clone(), json!({ "status": m.as_str(), "at": at, "to": to }))).collect::<Map<_, _>>())))
            .collect(),
    )
}

/// Copies a picture or video into the Media Bin, or into the linked media folder `folder` when one
/// is given, or a sound into the audio library, under a new name (a file already there is never
/// replaced). The source is only read, a piece at a time. Returns `{ name, url }`. Blocking.
fn copy_into_media(media: &Media, src: &Path, name: &str, kind: Kind, folder: Option<&str>) -> Result<Value, MediaError> {
    let mut from = std::fs::File::open(src).map_err(|e| MediaError("read_failed", format!("The file couldn't be read ({e}).")))?;
    let mut fill = |f: &mut std::fs::File| std::io::copy(&mut from, f).map(|_| ());
    let enc = |n: &str| crate::util::urlencode_keeping(n, b"!*'()");
    match (kind, folder) {
        (Kind::Audio, _) => {
            let saved = media.write_to_audio(name, &mut fill)?;
            Ok(json!({ "name": saved, "url": format!("/api/audio/file/{}", enc(&saved)) }))
        }
        (_, Some(id)) => {
            let saved = media.write_into_folder(id, name, &mut fill)?;
            Ok(json!({ "name": saved, "folderId": id, "url": format!("/api/media/folders/{id}/file/{}", enc(&saved)) }))
        }
        _ => {
            let saved = media.write_to_bin(name, &mut fill)?;
            Ok(json!({ "name": saved, "url": format!("/api/media/bin/file/{}", enc(&saved)) }))
        }
    }
}

// ── Routes ──────────────────────────────────────────────────────────────────

/// The cloud folder's routes, and its check every [`POLL_EVERY`].
pub fn router(app: &Shared) -> Router<Shared> {
    let inbox = Arc::new(Inbox::open(app.cfg.app_data_dir.join("inbox.json"), SETTLE));
    tokio::spawn(poll(app.clone(), inbox.clone()));
    routes(inbox)
}

fn routes(inbox: Arc<Inbox>) -> Router<Shared> {
    Router::new()
        .route("/api/inbox", get(status))
        .route("/api/inbox/folder", post(set_folder))
        .route("/api/inbox/enable", post(enable))
        .route("/api/inbox/rescan", post(rescan))
        .route("/api/inbox/reveal", post(reveal))
        .route("/api/inbox/dismiss", post(dismiss_many))
        .route("/api/inbox/{id}/import", post(import))
        .route("/api/inbox/{id}/done", post(done))
        .route("/api/inbox/{id}/dismiss", post(dismiss))
        .route("/api/inbox/{id}/file", get(file))
        .layer(Extension(inbox))
}

type Ext = Extension<Arc<Inbox>>;

async fn poll(app: Shared, inbox: Arc<Inbox>) {
    let mut tick = tokio::time::interval(POLL_EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tick.tick().await;
        check(&app, &inbox).await;
    }
}

/// Checks the folder now and answers the listing with the settings. Tells the windows when the
/// count of new items changed (`inbox-changed`): a quiet badge, never an alert.
async fn check(app: &Shared, inbox: &Arc<Inbox>) -> Value {
    let on = app.settings.bool("inboxEnabled").await == Some(true);
    let folder = app.settings.str("inboxFolder").await.filter(|f| !f.trim().is_empty());
    let watch = folder.clone().filter(|_| on).map(PathBuf::from);
    let i = inbox.clone();
    match crate::util::blocking(move || i.scan(watch.as_deref(), crate::util::home_dir().as_deref())).await {
        Ok(Some(n)) => app.hub.broadcast(json!({ "type": "inbox-changed", "newCount": n })),
        Ok(None) => {}
        Err(e) => eprintln!("[Inbox] check failed ({e}); trying again next time."),
    }
    with_settings(inbox.listing(), on, folder)
}

fn with_settings(mut listing: Value, on: bool, folder: Option<String>) -> Value {
    listing["enabled"] = json!(on);
    listing["folder"] = json!(folder);
    listing
}

/// `GET /api/inbox`: what the last check found (checks run every 10 s; `rescan` checks now),
/// narrowed and paged by the query (see [`Filter`]).
async fn status(State(app): State<Shared>, Extension(inbox): Ext, Query(q): Query<HashMap<String, String>>) -> Response {
    let filter = match Filter::from_query(&q) {
        Ok(f) => f,
        Err(why) => return crate::util::bad_request(why),
    };
    let on = app.settings.bool("inboxEnabled").await == Some(true);
    let folder = app.settings.str("inboxFolder").await.filter(|f| !f.trim().is_empty());
    Json(with_settings(inbox.listing_by(&filter), on, folder)).into_response()
}

async fn rescan(State(app): State<Shared>, Extension(inbox): Ext) -> Json<Value> {
    Json(check(&app, &inbox).await)
}

async fn save(app: &Shared, key: &str, value: Value) -> Result<(), Response> {
    let (_, err) = app.settings.merge(Map::from_iter([(key.to_string(), value)])).await;
    match err {
        Some(e) => Err(crate::util::error(StatusCode::INTERNAL_SERVER_ERROR, "save_failed", format!("The setting couldn't be saved ({e})."))),
        None => Ok(()),
    }
}

/// `POST /api/inbox/folder {path}`: the folder to watch, checked by the same rules as linking a
/// media folder. An empty or missing path forgets the folder.
async fn set_folder(State(app): State<Shared>, Extension(inbox): Ext, b: Option<Json<Value>>) -> Response {
    let b = crate::util::body_or_empty(b);
    let value = match b["path"].as_str().map(str::trim).filter(|p| !p.is_empty()) {
        None => Value::Null,
        Some(p) => {
            let p = PathBuf::from(p);
            match crate::util::blocking(move || crate::media::linkable(&p, crate::util::home_dir().as_deref())).await {
                Ok(Ok(real)) => json!(real.to_string_lossy()),
                Ok(Err(e)) => return e.respond(StatusCode::UNPROCESSABLE_ENTITY),
                Err(e) => return crate::util::internal(e),
            }
        }
    };
    if let Err(r) = save(&app, "inboxFolder", value).await {
        return r;
    }
    Json(check(&app, &inbox).await).into_response()
}

/// `POST /api/inbox/enable {on}`.
async fn enable(State(app): State<Shared>, Extension(inbox): Ext, b: Option<Json<Value>>) -> Response {
    let Some(on) = crate::util::body_or_empty(b)["on"].as_bool() else {
        return crate::util::bad_request("Say on: true or on: false.");
    };
    if let Err(r) = save(&app, "inboxEnabled", json!(on)).await {
        return r;
    }
    Json(check(&app, &inbox).await).into_response()
}

/// `POST /api/inbox/reveal`: opens the chosen folder in Finder / Explorer. No folder chosen is
/// `400 bad_request`; one that isn't there now is `404 not_found`.
async fn reveal(State(app): State<Shared>) -> Response {
    let Some(folder) = app.settings.str("inboxFolder").await.filter(|f| !f.trim().is_empty()) else {
        return crate::util::bad_request("No cloud folder is chosen.");
    };
    let folder = PathBuf::from(folder);
    if !folder.is_dir() {
        return crate::util::not_found("The cloud folder can't be found. Check the drive or the sync app.");
    }
    crate::util::reveal(&folder, "folder")
}

async fn set_mark(app: &Shared, inbox: &Arc<Inbox>, id: String, mark: Mark, to: Option<String>) -> Result<(), Response> {
    let i = inbox.clone();
    match crate::util::blocking(move || i.mark(&id, mark, to.as_deref())).await {
        Ok(Ok(n)) => {
            if let Some(n) = n {
                app.hub.broadcast(json!({ "type": "inbox-changed", "newCount": n }));
            }
            Ok(())
        }
        Ok(Err(("not_found", m))) => Err(crate::util::not_found(m)),
        Ok(Err((code, m))) => Err(crate::util::error(StatusCode::INTERNAL_SERVER_ERROR, code, m)),
        Err(e) => Err(crate::util::internal(e)),
    }
}

async fn dismiss(State(app): State<Shared>, Extension(inbox): Ext, UrlPath(id): UrlPath<String>) -> Response {
    match set_mark(&app, &inbox, id, Mark::Dismissed, None).await {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(r) => r,
    }
}

/// `POST /api/inbox/dismiss {ids}`: dismisses several at once (one save, one message to the
/// windows). Answers `{ ok, dismissed }`, the number of ids still listed.
async fn dismiss_many(State(app): State<Shared>, Extension(inbox): Ext, b: Option<Json<Value>>) -> Response {
    let b = crate::util::body_or_empty(b);
    let Some(ids) = b["ids"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect::<Vec<_>>()) else {
        return crate::util::bad_request("Say which items: ids: [\"…\"].");
    };
    let i = inbox.clone();
    match crate::util::blocking(move || i.mark_many(&ids, Mark::Dismissed, None)).await {
        Ok(Ok((n, count))) => {
            if let Some(n) = n {
                app.hub.broadcast(json!({ "type": "inbox-changed", "newCount": n }));
            }
            Json(json!({ "ok": true, "dismissed": count })).into_response()
        }
        Ok(Err((code, m))) => crate::util::error(StatusCode::INTERNAL_SERVER_ERROR, code, m),
        Err(e) => crate::util::internal(e),
    }
}

/// `POST /api/inbox/{id}/done`: the item was brought in. The page says so once the operator has
/// confirmed the import (a picture or sound: once it is copied), so one closed without adding
/// anything stays new. Body (optional): `{ "to": "Sunday Service" }`, where it went, listed
/// beside it from then on (at most 120 characters). Importing it again replaces it.
async fn done(State(app): State<Shared>, Extension(inbox): Ext, UrlPath(id): UrlPath<String>, b: Option<Json<Value>>) -> Response {
    let b = crate::util::body_or_empty(b);
    let to = match &b["to"] {
        Value::Null => None,
        Value::String(t) if t.trim().chars().count() <= 120 => Some(t.trim().to_string()).filter(|t| !t.is_empty()),
        _ => return crate::util::bad_request("to must be a short name (at most 120 characters)."),
    };
    match set_mark(&app, &inbox, id, Mark::Imported, to).await {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(r) => r,
    }
}

async fn find(inbox: &Arc<Inbox>, id: String) -> Result<(Item, PathBuf), Response> {
    let i = inbox.clone();
    crate::util::blocking(move || i.source(&id)).await.ok().flatten().ok_or_else(|| crate::util::not_found("That file is no longer in the cloud folder."))
}

/// `POST /api/inbox/{id}/import`. Pictures, videos and sounds are copied into Kairo's own
/// library; decks, songs, PowerPoint and ProPresenter files answer what `/api/service/import`
/// answers, for the page's usual import step; a .kairo deck or a theme answers the address of
/// the file (`fileUrl`), which the page opens as it opens a picked file. The file in the cloud
/// folder is only read. Nothing is marked here: the page calls `done` once the operator has added
/// it, so an import step closed without adding leaves the item new.
///
/// Body (optional): `{ "folderId": "<linked media folder>" }` puts a picture or video in that
/// folder instead of the Media Bin; an unknown folder is `404 not_found`. Sounds always go to the
/// audio library, which has no folders, so a folder given for one is refused (`400`).
async fn import(State(app): State<Shared>, Extension(inbox): Ext, UrlPath(id): UrlPath<String>, b: Option<Json<Value>>) -> Response {
    let b = crate::util::body_or_empty(b);
    let folder = match &b["folderId"] {
        Value::Null => None,
        Value::String(f) if !f.trim().is_empty() => Some(f.trim().to_string()),
        _ => return crate::util::bad_request("folderId must be a linked media folder's id."),
    };
    let (item, path) = match find(&inbox, id.clone()).await {
        Ok(x) => x,
        Err(r) => return r,
    };
    if folder.is_some() && !matches!(item.kind, Kind::Image | Kind::Video) {
        return crate::util::bad_request("Only a picture or video can be put in a media folder.");
    }
    match item.kind {
        Kind::Unsupported => crate::util::error(StatusCode::UNPROCESSABLE_ENTITY, "unsupported", "Kairo can't bring in this kind of file."),
        Kind::Image | Kind::Video | Kind::Audio => {
            let (media, name, kind) = (app.media.clone(), item.name.clone(), item.kind);
            match crate::util::blocking(move || copy_into_media(&media, &path, &name, kind, folder.as_deref())).await {
                Ok(Ok(mut v)) => {
                    v["ok"] = json!(true);
                    v["kind"] = json!(item.kind.as_str());
                    Json(v).into_response()
                }
                Ok(Err(e)) if e.0 == "not_found" => crate::util::not_found("That media folder isn't linked any more."),
                Ok(Err(e)) => e.respond(StatusCode::UNPROCESSABLE_ENTITY),
                Err(e) => crate::util::internal(e),
            }
        }
        // The page reads these itself.
        Kind::Deck | Kind::Theme | Kind::Pdf => Json(json!({
            "ok": true, "format": match item.kind { Kind::Deck => "kairo", Kind::Pdf => "pdf", _ => "theme" }, "name": item.name, "fileUrl": format!("/api/inbox/{id}/file"),
        }))
        .into_response(),
        _ => {
            if item.size > MAX_IMPORT_BYTES {
                return crate::util::error(StatusCode::UNPROCESSABLE_ENTITY, "too_large", "That file is too large to import.");
            }
            let data = match crate::util::blocking(move || std::fs::read(&path)).await {
                Ok(Ok(d)) => d,
                Ok(Err(e)) => return crate::util::error(StatusCode::UNPROCESSABLE_ENTITY, "read_failed", format!("The file couldn't be read ({e}).")),
                Err(e) => return crate::util::internal(e),
            };
            crate::routes_misc::import_bytes(&app, item.name.clone(), data, Vec::new()).await
        }
    }
}

/// `GET /api/inbox/{id}/file`: the file itself, for a deck or theme the page opens.
async fn file(Extension(inbox): Ext, UrlPath(id): UrlPath<String>, req: Request) -> Response {
    use tower::ServiceExt as _;
    let (_, path) = match find(&inbox, id).await {
        Ok(x) => x,
        Err(r) => return r,
    };
    match tower_http::services::ServeFile::new(path).oneshot(req).await {
        Ok(r) => r.map(axum::body::Body::new).into_response(),
        Err(e) => crate::util::internal(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::test_util::temp_dir;

    fn inbox(tag: &str) -> (Inbox, PathBuf, PathBuf) {
        let data = temp_dir(&format!("{tag}-data"));
        let folder = temp_dir(&format!("{tag}-shared"));
        (Inbox::open(data.join("inbox.json"), Duration::ZERO), data, folder)
    }

    fn names(i: &Inbox) -> Vec<String> {
        let mut v: Vec<String> = i.listing()["items"].as_array().unwrap().iter().map(|x| x["path"].as_str().unwrap().to_string()).collect();
        v.sort();
        v
    }

    fn item<'a>(l: &'a Value, path: &str) -> &'a Value {
        l["items"].as_array().unwrap().iter().find(|x| x["path"] == path).unwrap()
    }

    #[test]
    fn a_document_says_who_last_saved_it_and_can_be_found_by_that_name() {
        let (i, _, folder) = inbox("author");
        let doc = crate::file_author::tests::office_file("<a><dc:creator>Grace</dc:creator><cp:lastModifiedBy>Tunde A</cp:lastModifiedBy></a>", true);
        std::fs::write(folder.join("Points.docx"), doc).unwrap();
        std::fs::write(folder.join("Lyrics.txt"), "words").unwrap();
        i.scan(Some(&folder), None);
        i.scan(Some(&folder), None);
        let l = i.listing();
        assert_eq!(item(&l, "Points.docx")["author"], "Tunde A");
        assert!(item(&l, "Points.docx")["modified"].as_u64().unwrap() > 0);
        assert!(item(&l, "Lyrics.txt")["author"].is_null(), "other files carry no name");
        i.scan(Some(&folder), None);
        assert_eq!(item(&i.listing(), "Points.docx")["author"], "Tunde A", "kept from check to check");
        let found = i.listing_by(&Filter { q: "tunde".into(), ..Default::default() });
        assert_eq!(found["total"], 1);
    }

    #[test]
    fn kinds_follow_what_kairo_can_import() {
        let k = |n| Kind::of(n).as_str();
        assert_eq!(k("Sunday.kairo"), "deck");
        assert_eq!(k("Song.PRO"), "propresenter");
        assert_eq!(k("Service.probundle"), "propresenter");
        assert_eq!(k("Talk.pptx"), "powerpoint");
        assert_eq!(k("Lyrics.docx"), "word");
        assert_eq!(k("Lyrics.txt"), "text");
        assert_eq!(k("Plan.ewsx"), "easyworship");
        assert_eq!(k("Look.protheme"), "theme");
        assert_eq!(k("photo.JPG"), "image");
        assert_eq!(k("walk-in.mov"), "video");
        assert_eq!(k("intro.mp3"), "audio");
        assert_eq!(k("handout.pdf"), "pdf");
        assert_eq!(k("Songs.db"), "unsupported");
        assert_eq!(k("README"), "unsupported");
    }

    #[test]
    fn sync_apps_partial_and_system_files_are_not_listed_and_unknown_files_are() {
        let (i, data, d) = inbox("inbox-ignore");
        for f in [".hidden.jpg", "~$Lyrics.docx", "song.tmp", "deck.kairo.part", "clip.mp4.crdownload", "x.download", "Notes.gdoc", "Thumbs.db", "desktop.ini", ".DS_Store"] {
            std::fs::write(d.join(f), b"partial").unwrap();
        }
        std::fs::write(d.join("empty.jpg"), b"").unwrap();
        std::fs::write(d.join("good.jpg"), b"jpg").unwrap();
        std::fs::write(d.join("handout.xlsx"), b"pdf").unwrap();
        for sub in ["Songs", "Songs/Deeper", ".sync"] {
            std::fs::create_dir_all(d.join(sub)).unwrap();
        }
        std::fs::write(d.join("Songs/Amazing Grace.txt"), b"words").unwrap();
        std::fs::write(d.join("Songs/Deeper/too-deep.jpg"), b"jpg").unwrap();
        std::fs::write(d.join(".sync/inside.jpg"), b"jpg").unwrap();
        i.scan(Some(&d), None);
        assert!(names(&i).is_empty(), "nothing listed before it has been seen twice");
        assert_eq!(i.listing()["arriving"], 3);
        i.scan(Some(&d), None);
        assert_eq!(names(&i), ["Songs/Amazing Grace.txt", "good.jpg", "handout.xlsx"]);
        let l = i.listing();
        assert_eq!(item(&l, "handout.xlsx")["supported"], false, "listed as not supported, not hidden");
        assert_eq!(item(&l, "good.jpg")["status"], "new");
        assert_eq!(l["newCount"], 3);
        let _ = (std::fs::remove_dir_all(&d), std::fs::remove_dir_all(&data));
    }

    #[test]
    fn a_file_still_growing_waits_until_it_stops() {
        let (i, data, d) = inbox("inbox-grow");
        std::fs::write(d.join("clip.mp4"), b"part one").unwrap();
        assert_eq!(i.scan(Some(&d), None), Some(0));
        use std::io::Write as _;
        std::fs::OpenOptions::new().append(true).open(d.join("clip.mp4")).unwrap().write_all(b" and part two").unwrap();
        i.scan(Some(&d), None);
        assert!(names(&i).is_empty(), "it grew since the last check");
        assert_eq!(i.listing()["arriving"], 1);
        assert_eq!(i.scan(Some(&d), None), Some(1), "settled: listed, and the windows are told");
        assert_eq!(names(&i), ["clip.mp4"]);
        assert_eq!(i.scan(Some(&d), None), None, "nothing new: nothing said");
        let _ = (std::fs::remove_dir_all(&d), std::fs::remove_dir_all(&data));
    }

    #[test]
    fn a_waiting_period_holds_files_back_until_it_passes() {
        let data = temp_dir("inbox-settle-data");
        let d = temp_dir("inbox-settle-shared");
        let i = Inbox::open(data.join("inbox.json"), Duration::from_secs(3600));
        std::fs::write(d.join("a.jpg"), b"jpg").unwrap();
        i.scan(Some(&d), None);
        i.scan(Some(&d), None);
        assert!(names(&i).is_empty(), "two quick checks are not enough");
        let _ = (std::fs::remove_dir_all(&d), std::fs::remove_dir_all(&data));
    }

    #[test]
    fn dismissed_and_imported_marks_persist_outside_the_shared_folder() {
        let (i, data, d) = inbox("inbox-marks");
        std::fs::write(d.join("a.jpg"), b"jpg").unwrap();
        std::fs::write(d.join("b.txt"), b"words").unwrap();
        i.scan(Some(&d), None);
        i.scan(Some(&d), None);
        let l = i.listing();
        let (a, b) = (item(&l, "a.jpg")["id"].as_str().unwrap().to_string(), item(&l, "b.txt")["id"].as_str().unwrap().to_string());
        assert_eq!(i.mark(&a, Mark::Dismissed, None).unwrap(), Some(1));
        i.mark(&b, Mark::Imported, Some("Sunday Service")).unwrap();
        assert!(i.mark("nope", Mark::Dismissed, None).is_err());

        let again = Inbox::open(data.join("inbox.json"), Duration::ZERO);
        again.scan(Some(&d), None);
        again.scan(Some(&d), None);
        let l = again.listing();
        assert_eq!(item(&l, "a.jpg")["status"], "dismissed");
        assert_eq!(item(&l, "b.txt")["status"], "imported");
        assert_eq!(item(&l, "b.txt")["to"], "Sunday Service", "where it went is kept too");
        assert_eq!(item(&l, "a.jpg")["to"], Value::Null);
        assert_eq!(l["newCount"], 0);
        let mut in_folder: Vec<_> = std::fs::read_dir(&d).unwrap().flatten().map(|e| e.file_name()).collect();
        in_folder.sort();
        assert_eq!(in_folder, ["a.jpg", "b.txt"], "nothing written into the shared folder");

        // A new version of a file is new again.
        std::fs::write(d.join("a.jpg"), b"a newer picture").unwrap();
        again.scan(Some(&d), None);
        again.scan(Some(&d), None);
        assert_eq!(item(&again.listing(), "a.jpg")["status"], "new");
        let _ = (std::fs::remove_dir_all(&d), std::fs::remove_dir_all(&data));
    }

    #[tokio::test]
    async fn importing_media_copies_it_and_leaves_the_source_alone() {
        let (i, data, d) = inbox("inbox-import");
        let media = Media::open(&data, &data, Arc::new(crate::hub::Hub::new()));
        let src = d.join("walk in.jpg");
        std::fs::write(&src, b"picture bytes").unwrap();
        std::fs::write(d.join("theme song.mp3"), b"sound bytes").unwrap();
        let before = std::fs::metadata(&src).unwrap().modified().unwrap();
        i.scan(Some(&d), None);
        i.scan(Some(&d), None);
        let l = i.listing();
        let id = item(&l, "walk in.jpg")["id"].as_str().unwrap().to_string();
        let (it, path) = i.source(&id).unwrap();
        let first = copy_into_media(&media, &path, &it.name, it.kind, None).ok().unwrap();
        let second = copy_into_media(&media, &path, &it.name, it.kind, None).ok().unwrap();
        assert_ne!(first["name"], second["name"], "each copy gets its own name");
        let saved = data.join("media/bin").join(first["name"].as_str().unwrap());
        assert_eq!(std::fs::read(&saved).unwrap(), b"picture bytes");
        assert!(first["url"].as_str().unwrap().starts_with("/api/media/bin/file/"));
        assert_eq!(std::fs::read(&src).unwrap(), b"picture bytes", "the source is untouched");
        assert_eq!(std::fs::metadata(&src).unwrap().modified().unwrap(), before);

        let id = item(&l, "theme song.mp3")["id"].as_str().unwrap().to_string();
        let (it, path) = i.source(&id).unwrap();
        let sound = copy_into_media(&media, &path, &it.name, it.kind, None).ok().unwrap();
        assert!(data.join("media/audio").join(sound["name"].as_str().unwrap()).is_file());
        assert!(d.join("theme song.mp3").is_file());
        let _ = (std::fs::remove_dir_all(&d), std::fs::remove_dir_all(&data));
    }

    /// Importing only reads: the item stays new until the page says the operator added it (`done`),
    /// so an import step closed without adding leaves it in the list.
    #[tokio::test]
    async fn an_item_is_marked_imported_only_when_the_page_says_it_was_added() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt as _;
        let (i, data, d) = inbox("inbox-done");
        std::fs::write(d.join("Amazing Grace.txt"), b"Amazing grace, how sweet the sound").unwrap();
        i.scan(Some(&d), None);
        i.scan(Some(&d), None);
        let id = item(&i.listing(), "Amazing Grace.txt")["id"].as_str().unwrap().to_string();
        let ui = data.join("ui");
        std::fs::create_dir_all(&ui).unwrap();
        let app = crate::util::test_util::app(&data, ui);
        let i = Arc::new(i);
        let post_with = |path: String, body: Option<Value>| {
            let (app, i) = (app.clone(), i.clone());
            async move {
                let req = match body {
                    Some(b) => Request::post(path).header("content-type", "application/json").body(Body::from(b.to_string())).unwrap(),
                    None => Request::post(path).body(Body::empty()).unwrap(),
                };
                let res = routes(i).with_state(app).oneshot(req).await.unwrap();
                let status = res.status();
                let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
                (status, serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null))
            }
        };
        let post = |path: String| post_with(path, None);
        let (s, b) = post(format!("/api/inbox/{id}/import")).await;
        assert_eq!(s, StatusCode::OK, "{b}");
        assert!(b["blocks"].is_array() || b["items"].is_array(), "the usual import answer: {b}");
        assert_eq!(item(&i.listing(), "Amazing Grace.txt")["status"], "new", "importing alone doesn't mark it");
        assert_eq!(i.listing()["newCount"], 1);

        let (s, _) = post(format!("/api/inbox/{id}/done")).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(item(&i.listing(), "Amazing Grace.txt")["status"], "imported");
        assert_eq!(item(&i.listing(), "Amazing Grace.txt")["to"], Value::Null);
        assert_eq!(i.listing()["newCount"], 0);
        assert_eq!(post("/api/inbox/nope/done".into()).await.0, StatusCode::NOT_FOUND);

        // Imported again, somewhere else: where it went is kept, the latest one.
        let (s, _) = post_with(format!("/api/inbox/{id}/done"), Some(json!({ "to": "  Sunday Service " }))).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(item(&i.listing(), "Amazing Grace.txt")["to"], "Sunday Service");
        let (s, _) = post_with(format!("/api/inbox/{id}/done"), Some(json!({ "to": "Song Library · Worship" }))).await;
        assert_eq!(s, StatusCode::OK);
        assert_eq!(item(&i.listing(), "Amazing Grace.txt")["to"], "Song Library · Worship");
        assert_eq!(post_with(format!("/api/inbox/{id}/done"), Some(json!({ "to": 7 }))).await.0, StatusCode::BAD_REQUEST);
        assert_eq!(post_with(format!("/api/inbox/{id}/done"), Some(json!({ "to": "x".repeat(121) }))).await.0, StatusCode::BAD_REQUEST);
        let _ = (std::fs::remove_dir_all(&d), std::fs::remove_dir_all(&data));
    }

    /// Open folder needs a chosen folder that is there; both refusals use the usual error shape.
    /// (Starting the file manager itself isn't tested: it would open a window.)
    #[tokio::test]
    async fn open_folder_refuses_without_a_folder_that_is_there() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt as _;
        let (i, data, d) = inbox("inbox-reveal");
        let ui = data.join("ui");
        std::fs::create_dir_all(&ui).unwrap();
        let app = crate::util::test_util::app(&data, ui);
        let i = Arc::new(i);
        let post = || {
            let (app, i) = (app.clone(), i.clone());
            async move {
                let res = routes(i).with_state(app).oneshot(Request::post("/api/inbox/reveal").body(Body::empty()).unwrap()).await.unwrap();
                let status = res.status();
                let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
                (status, serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null))
            }
        };
        let (s, b) = post().await;
        assert_eq!(s, StatusCode::BAD_REQUEST);
        assert_eq!(b["error"], "bad_request");
        let gone = d.join("gone");
        assert!(save(&app, "inboxFolder", json!(gone.to_string_lossy())).await.is_ok());
        let (s, b) = post().await;
        assert_eq!(s, StatusCode::NOT_FOUND);
        assert_eq!(b["error"], "not_found");
        assert!(b["message"].as_str().unwrap().contains("can't be found"));
        let _ = (std::fs::remove_dir_all(&d), std::fs::remove_dir_all(&data));
    }

    /// A picture can go to a linked media folder instead of the Media Bin; an unknown folder is a
    /// 404 with the usual error shape, and neither marks the item.
    #[tokio::test]
    async fn a_picture_goes_to_the_chosen_media_folder() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt as _;
        let (i, data, d) = inbox("inbox-folder-pick");
        let linked = temp_dir("inbox-linked");
        std::fs::write(d.join("welcome.jpg"), b"picture bytes").unwrap();
        std::fs::write(linked.join("welcome.jpg"), b"already there").unwrap();
        std::fs::write(d.join("theme song.mp3"), b"sound bytes").unwrap();
        std::fs::write(d.join("Amazing Grace.txt"), b"Amazing grace").unwrap();
        i.scan(Some(&d), None);
        i.scan(Some(&d), None);
        let l = i.listing();
        let id_of = |name: &str| item(&l, name)["id"].as_str().unwrap().to_string();
        let ui = data.join("ui");
        std::fs::create_dir_all(&ui).unwrap();
        let app = crate::util::test_util::app(&data, ui);
        let folder = app.media.add_folder(Some("Announcements"), linked.to_str().unwrap()).ok().unwrap();
        let folder_id = folder["id"].as_str().unwrap().to_string();
        let i = Arc::new(i);
        let post = |path: String, body: Option<Value>| {
            let (app, i) = (app.clone(), i.clone());
            async move {
                let req = match body {
                    Some(b) => Request::post(path).header("content-type", "application/json").body(Body::from(b.to_string())).unwrap(),
                    None => Request::post(path).body(Body::empty()).unwrap(),
                };
                let res = routes(i).with_state(app).oneshot(req).await.unwrap();
                let status = res.status();
                let bytes = axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap();
                (status, serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null))
            }
        };
        let pic = id_of("welcome.jpg");

        let (s, b) = post(format!("/api/inbox/{pic}/import"), Some(json!({ "folderId": "no-such-folder" }))).await;
        assert_eq!(s, StatusCode::NOT_FOUND, "{b}");
        assert_eq!(b["error"], "not_found");
        assert!(b["message"].is_string());

        let (s, b) = post(format!("/api/inbox/{pic}/import"), Some(json!({ "folderId": folder_id }))).await;
        assert_eq!(s, StatusCode::OK, "{b}");
        let saved = b["name"].as_str().unwrap();
        assert_ne!(saved, "welcome.jpg", "a file already in the folder is never replaced");
        assert_eq!(std::fs::read(linked.join(saved)).unwrap(), b"picture bytes");
        assert_eq!(std::fs::read(linked.join("welcome.jpg")).unwrap(), b"already there");
        assert_eq!(b["folderId"], folder_id.as_str());
        assert!(b["url"].as_str().unwrap().starts_with(&format!("/api/media/folders/{folder_id}/file/")));
        assert_eq!(std::fs::read_dir(data.join("media/bin")).unwrap().count(), 0, "nothing went to the Media Bin");

        let (s, b) = post(format!("/api/inbox/{pic}/import"), None).await;
        assert_eq!(s, StatusCode::OK, "{b}");
        assert!(data.join("media/bin").join(b["name"].as_str().unwrap()).is_file(), "no folder: the Media Bin");

        let (s, _) = post(format!("/api/inbox/{}/import", id_of("theme song.mp3")), Some(json!({ "folderId": folder_id }))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "sounds have no folders");
        let (s, _) = post(format!("/api/inbox/{}/import", id_of("Amazing Grace.txt")), Some(json!({ "folderId": folder_id }))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "a song goes to a playlist, not a media folder");
        let (s, _) = post(format!("/api/inbox/{pic}/import"), Some(json!({ "folderId": 7 }))).await;
        assert_eq!(s, StatusCode::BAD_REQUEST);

        assert_eq!(item(&i.listing(), "welcome.jpg")["status"], "new", "importing alone doesn't mark it");
        assert!(d.join("welcome.jpg").is_file(), "the source is untouched");
        let _ = (std::fs::remove_dir_all(&d), std::fs::remove_dir_all(&data), std::fs::remove_dir_all(&linked));
    }

    /// A long list is read a page at a time, narrowed by group, search and status, with each
    /// folder's files together (the folder with the newest file first).
    #[test]
    fn the_listing_filters_pages_and_keeps_folders_together() {
        let (i, data, d) = inbox("inbox-filter");
        std::fs::create_dir_all(d.join("Sunday")).unwrap();
        std::fs::create_dir_all(d.join("Youth")).unwrap();
        let files = ["a.txt", "b.jpg", "Sunday/c.pptx", "Sunday/d.mp4", "Youth/e.mp3", "Youth/f.xlsx", "g.png"];
        let base = std::time::SystemTime::now() - Duration::from_secs(3600);
        for (n, f) in files.iter().enumerate() {
            std::fs::write(d.join(f), b"x").unwrap();
            // a.txt oldest … g.png newest.
            std::fs::File::options().write(true).open(d.join(f)).unwrap().set_modified(base + Duration::from_secs(n as u64 * 60)).unwrap();
        }
        i.scan(Some(&d), None);
        i.scan(Some(&d), None);
        let q = |pairs: &[(&str, &str)]| Filter::from_query(&pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()).unwrap();
        let paths = |l: &Value| l["items"].as_array().unwrap().iter().map(|x| x["path"].as_str().unwrap().to_string()).collect::<Vec<_>>();

        let all = i.listing_by(&q(&[]));
        assert_eq!(paths(&all), ["g.png", "b.jpg", "a.txt", "Youth/f.xlsx", "Youth/e.mp3", "Sunday/d.mp4", "Sunday/c.pptx"], "top level has the newest file, then Youth, then Sunday");
        assert_eq!(all["total"], 7);
        assert_eq!(all["hasFolders"], true);
        assert_eq!(all["counts"]["groups"], json!({ "slides": 2, "media": 3, "audio": 1, "unsupported": 1 }));
        assert_eq!(item(&all, "Sunday/c.pptx")["folder"], "Sunday");
        assert_eq!(item(&all, "a.txt")["folder"], "");

        let media = i.listing_by(&q(&[("kind", "media")]));
        assert_eq!(paths(&media), ["g.png", "b.jpg", "Sunday/d.mp4"]);
        assert_eq!(media["total"], 3);
        assert_eq!(media["counts"]["all"], 7, "the labels count every group");

        let page = i.listing_by(&q(&[("offset", "2"), ("limit", "3")]));
        assert_eq!(paths(&page), ["a.txt", "Youth/f.xlsx", "Youth/e.mp3"]);
        assert_eq!(page["total"], 7);
        assert_eq!(page["offset"], 2);

        assert_eq!(paths(&i.listing_by(&q(&[("q", "SUNDAY")]))), ["Sunday/d.mp4", "Sunday/c.pptx"], "search ignores case and reads the folder too");

        let id = item(&all, "b.jpg")["id"].as_str().unwrap().to_string();
        i.mark(&id, Mark::Imported, None).unwrap();
        let new = i.listing_by(&q(&[("status", "new")]));
        assert!(!paths(&new).contains(&"b.jpg".to_string()));
        assert_eq!(new["total"], 6);
        assert_eq!(paths(&i.listing_by(&q(&[("status", "imported")]))), ["b.jpg"]);

        let bad = |pairs: &[(&str, &str)]| Filter::from_query(&pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()).is_err();
        assert!(bad(&[("kind", "songs")]));
        assert!(bad(&[("status", "gone")]));
        assert!(bad(&[("limit", "ten")]));
        assert_eq!(q(&[("kind", "all"), ("limit", "100000")]).limit, Some(MAX_ITEMS));

        let ids: Vec<String> = ["a.txt", "g.png"].iter().map(|p| item(&all, p)["id"].as_str().unwrap().to_string()).chain(["gone".to_string()]).collect();
        assert_eq!(i.mark_many(&ids, Mark::Dismissed, None).unwrap().1, 2, "an id no longer listed is skipped");
        assert_eq!(i.listing()["newCount"], 4);
        assert_eq!(Inbox::open(data.join("inbox.json"), Duration::ZERO).mark_many(&[], Mark::Dismissed, None).unwrap().1, 0);
        let _ = (std::fs::remove_dir_all(&d), std::fs::remove_dir_all(&data));
    }

    #[test]
    fn the_folder_follows_the_media_folder_rules() {
        let home = temp_dir("inbox-home");
        std::fs::create_dir_all(home.join("Dropped")).unwrap();
        let i = Inbox::open(home.join("store.json"), Duration::ZERO);
        i.scan(Some(&home), Some(&home));
        let l = i.listing();
        assert_eq!(l["reachable"], false);
        assert!(l["message"].as_str().unwrap().contains("home folder"));
        i.scan(Some(&home.join("Dropped")), Some(&home));
        assert_eq!(i.listing()["reachable"], true);
        #[cfg(unix)]
        {
            i.scan(Some(Path::new("/etc")), Some(&home));
            assert_eq!(i.listing()["reachable"], false);
        }
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn an_unreachable_folder_is_reported_quietly_and_checked_again() {
        let (i, data, d) = inbox("inbox-gone");
        std::fs::write(d.join("a.jpg"), b"jpg").unwrap();
        i.scan(Some(&d), None);
        i.scan(Some(&d), None);
        assert_eq!(names(&i), ["a.jpg"]);
        let away = d.with_extension("unplugged");
        std::fs::rename(&d, &away).unwrap();
        assert_eq!(i.scan(Some(&d), None), Some(0));
        let l = i.listing();
        assert_eq!(l["reachable"], false);
        assert!(l["message"].as_str().unwrap().contains("keeps checking"));
        assert!(l["items"].as_array().unwrap().is_empty());
        std::fs::rename(&away, &d).unwrap();
        i.scan(Some(&d), None);
        i.scan(Some(&d), None);
        assert_eq!(i.listing()["reachable"], true);
        assert_eq!(names(&i), ["a.jpg"]);
        let _ = (std::fs::remove_dir_all(&d), std::fs::remove_dir_all(&data));
    }

    #[test]
    fn turning_it_off_clears_the_list() {
        let (i, data, d) = inbox("inbox-off");
        std::fs::write(d.join("a.jpg"), b"jpg").unwrap();
        i.scan(Some(&d), None);
        i.scan(Some(&d), None);
        assert_eq!(i.scan(None, None), Some(0));
        assert!(names(&i).is_empty());
        let _ = (std::fs::remove_dir_all(&d), std::fs::remove_dir_all(&data));
    }
}
