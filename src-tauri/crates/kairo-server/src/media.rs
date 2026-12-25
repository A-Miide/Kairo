//! The media library: the app's own bin of uploaded images and videos, and
//! folders on disk the operator links (watched, so new files appear).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::hub::Hub;

const MAX_FOLDER_ITEMS: usize = 600;
/// How often linked folders are checked for changes (cloud folders sync in bursts).
const WATCH_EVERY: Duration = Duration::from_secs(3);

pub fn kind_for(name: &str) -> Option<&'static str> {
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" => Some("image"),
        "mp4" | "webm" | "mov" | "m4v" | "mkv" | "avi" | "wmv" | "asf" | "flv" | "f4v" | "mpg" | "mpeg" | "ts" | "mts"
        | "m2ts" | "3gp" | "3g2" | "ogv" | "vob" | "mxf" | "divx" => Some("video"),
        _ => None,
    }
}

/// A sound file the audio lane can play (kept apart from pictures and video).
pub fn is_audio(name: &str) -> bool {
    let ext = Path::new(name).extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
    matches!(ext.as_str(), "mp3" | "wav" | "m4a" | "aac" | "ogg" | "oga" | "opus" | "flac" | "aif" | "aiff")
}

/// The folder of motion backgrounds that comes with Kairo: read only, and not one of the operator's linked folders.
const BUILT_IN: &str = "kairo";

#[derive(Clone)]
struct Folder {
    id: String,
    name: String,
    dir: PathBuf,
}

pub struct Media {
    bin: PathBuf,
    audio: PathBuf,
    manifest: PathBuf,
    folders: Mutex<Vec<Folder>>,
    built_in: PathBuf,
    /// The motion backgrounds in `built_in`'s catalogue that are downloaded on first use.
    pub backgrounds: Arc<crate::backgrounds::Backgrounds>,
}

/// What went wrong: a snake_case code and a sentence for the operator.
#[derive(Debug)]
pub struct MediaError(pub &'static str, pub String);

impl MediaError {
    pub fn respond(self, status: axum::http::StatusCode) -> axum::response::Response {
        crate::util::error(status, self.0, self.1)
    }
}

/// A linked folder's file: on this computer, or being downloaded from iCloud.
pub enum FolderFile {
    Here(PathBuf),
    Downloading,
}

fn mtime_ms(p: &Path) -> u64 {
    std::fs::metadata(p).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

/// `name` inside `root`, refusing anything that escapes it (`..`, links out).
fn inside(root: &Path, name: &str) -> Option<PathBuf> {
    let full = root.join(name);
    let real = full.canonicalize().ok()?;
    let real_root = root.canonicalize().ok()?;
    (real.starts_with(&real_root) && real != real_root).then_some(real)
}

/// An iCloud Drive file not downloaded to this Mac is a placeholder named ".<name>.icloud": the
/// name it stands for.
fn icloud_placeholder(file: &str) -> Option<&str> {
    file.strip_prefix('.')?.strip_suffix(".icloud").filter(|n| !n.is_empty())
}

/// A file a cloud app (Google Drive, OneDrive, Dropbox) keeps online-only: its name and size are
/// here, its content isn't ("dataless"), so reading it waits on the download or fails.
fn online_only(path: &Path) -> bool {
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        const SF_DATALESS: u32 = 0x4000_0000;
        std::fs::symlink_metadata(path).is_ok_and(|m| m.st_flags() & SF_DATALESS != 0)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        false
    }
}

/// Which cloud a folder is kept by, by where macOS puts each app's files, for the words on its cards.
fn cloud_name(dir: &Path) -> &'static str {
    let d = dir.to_string_lossy();
    if d.contains("/Library/CloudStorage/GoogleDrive") { "Google Drive" }
    else if d.contains("/Library/CloudStorage/OneDrive") { "OneDrive" }
    else if d.contains("/Library/CloudStorage/Dropbox") || d.contains("/Dropbox") { "Dropbox" }
    else if d.contains("/Library/Mobile Documents/") { "iCloud" }
    else { "the cloud" }
}

/// A file failed to come down is not asked for again on its own for this long (a click still asks).
const FETCH_RETRY_AFTER: Duration = Duration::from_secs(60);

/// Cloud files waiting to come to this Mac, fetched one at a time so a folder of videos doesn't
/// start dozens of downloads at once.
#[derive(Default)]
struct Fetches {
    queue: std::collections::VecDeque<PathBuf>,
    pending: std::collections::HashSet<PathBuf>,
    failed: std::collections::HashMap<PathBuf, std::time::Instant>,
    running: bool,
}

static FETCHES: Mutex<Option<Fetches>> = Mutex::new(None);

/// Queues `path` (an online-only file, or an iCloud placeholder) to be brought to this Mac.
/// `urgent` (the operator clicked it) puts it first and ignores an earlier failure.
fn fetch_cloud_file(path: PathBuf, urgent: bool) {
    let mut guard = crate::util::lock(&FETCHES);
    let q = guard.get_or_insert_with(Default::default);
    if urgent {
        q.failed.remove(&path);
    } else if q.failed.get(&path).is_some_and(|t| t.elapsed() < FETCH_RETRY_AFTER) {
        return;
    }
    if q.pending.contains(&path) {
        if urgent {
            q.queue.retain(|p| p != &path);
            q.queue.push_front(path);
        }
        return;
    }
    q.pending.insert(path.clone());
    if urgent { q.queue.push_front(path) } else { q.queue.push_back(path) }
    if !q.running {
        q.running = true;
        std::thread::spawn(fetch_worker);
    }
}

fn fetch_worker() {
    loop {
        let Some(path) = ({
            let mut guard = crate::util::lock(&FETCHES);
            let q = guard.get_or_insert_with(Default::default);
            let next = q.queue.pop_front();
            if next.is_none() {
                q.running = false;
            }
            next
        }) else {
            return;
        };
        let ok = fetch_now(&path);
        let mut guard = crate::util::lock(&FETCHES);
        let q = guard.get_or_insert_with(Default::default);
        q.pending.remove(&path);
        if ok { q.failed.remove(&path); } else { q.failed.insert(path, std::time::Instant::now()); }
    }
}

/// Brings one file down. An online-only file is read through: reading is what has the cloud app
/// download it. An iCloud placeholder is handed to macOS, which downloads it on its own.
fn fetch_now(path: &Path) -> bool {
    let placeholder = path.file_name().and_then(|n| n.to_str()).and_then(icloud_placeholder).is_some();
    if placeholder {
        #[cfg(target_os = "macos")]
        return std::process::Command::new("/usr/bin/brctl").arg("download").arg(path).status().is_ok_and(|s| s.success());
        #[cfg(not(target_os = "macos"))]
        return false;
    }
    match std::fs::File::open(path).and_then(|mut f| std::io::copy(&mut f, &mut std::io::sink())) {
        Ok(_) => true,
        Err(e) => {
            eprintln!("[Media] a cloud file could not be downloaded: {e}");
            false
        }
    }
}

/// Queues every media file in `dir` that is still only in the cloud, so a linked cloud folder is
/// all on this Mac without a click on each file. Pictures and small files go first, so most cards
/// show their picture before one long video has finished downloading.
fn fetch_cloud_folder(dir: &Path) {
    for p in cloud_download_order(dir) {
        fetch_cloud_file(p, false);
    }
}

fn cloud_download_order(dir: &Path) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut wanted: Vec<(bool, u64, PathBuf)> = rd.flatten().filter_map(|e| {
        let name = e.file_name().into_string().ok()?;
        let p = dir.join(&name);
        let kind = match icloud_placeholder(&name) {
            Some(real) => kind_for(real)?,
            None if online_only(&p) => kind_for(&name)?,
            None => return None,
        };
        let size = e.metadata().map(|m| m.len()).unwrap_or(u64::MAX);
        Some((kind != "image", size, p))
    }).collect();
    wanted.sort();
    wanted.into_iter().map(|(_, _, p)| p).collect()
}

/// The media in `dir`, newest first, and whether there were more than are listed. A file still
/// in the cloud (an iCloud placeholder, or online-only) is listed with `"cloud": true` while the
/// folder watch downloads it; asking for it moves it to the front (see [`Media::folder_file`]). Err when the folder can't be read at all (a cloud
/// folder whose app isn't running, a drive unplugged): said, not shown as an empty folder.
fn items_in(dir: &Path, url: impl Fn(&str) -> String) -> Result<(Vec<Value>, bool), String> {
    let names: Vec<String> = std::fs::read_dir(dir).map_err(|e| e.to_string())?
        .flatten().filter_map(|e| e.file_name().into_string().ok()).collect();
    let here: std::collections::HashSet<&str> = names.iter().map(String::as_str).collect();
    let mut media: Vec<(String, &'static str, bool)> = names.iter().filter_map(|n| match icloud_placeholder(n) {
        Some(real) if !here.contains(real) => kind_for(real).map(|k| (real.to_string(), k, true)),
        Some(_) => None,
        None => kind_for(n).map(|k| (n.clone(), k, false)),
    }).collect();
    let truncated = media.len() > MAX_FOLDER_ITEMS;
    media.truncate(MAX_FOLDER_ITEMS);
    let mut items: Vec<(u64, Value)> = media
        .into_iter()
        .map(|(name, kind, cloud)| {
            let m = mtime_ms(&dir.join(if cloud { format!(".{name}.icloud") } else { name.clone() }));
            let mut v = json!({ "name": name, "kind": kind, "mtimeMs": m, "url": url(&name) });
            if cloud {
                v["cloud"] = json!(true);
                v["cloudName"] = json!("iCloud");
            } else if online_only(&dir.join(&name)) {
                v["cloud"] = json!(true);
                v["cloudName"] = json!(cloud_name(dir));
            }
            (m, v)
        })
        .collect();
    items.sort_by(|a, b| b.0.cmp(&a.0));
    Ok((items.into_iter().map(|(_, v)| v).collect(), truncated))
}

/// `dir` as a folder that may be linked, or why not. Refused: a folder that doesn't exist or is
/// a file, a drive's root, the home folder or the folder of homes, and the system's own folders.
pub(crate) fn linkable(dir: &Path, home: Option<&Path>) -> Result<PathBuf, MediaError> {
    let bad = |why: &str| MediaError("bad_folder", why.to_string());
    let real = dir.canonicalize().map_err(|_| bad("That folder doesn't exist."))?;
    if !real.is_dir() {
        return Err(bad("That's a file, not a folder."));
    }
    // Compared without Windows' "\\?\" prefix and, on Windows, without case.
    let norm = |p: &Path| {
        let s = p.to_string_lossy().trim_start_matches(r"\\?\").replace('\\', "/").trim_end_matches('/').to_string();
        if cfg!(windows) { s.to_lowercase() } else { s }
    };
    let here = norm(&real);
    if real.parent().is_none() || here.is_empty() || (here.len() <= 2 && here.ends_with(':')) {
        return Err(bad("A whole drive can't be linked: pick a folder on it."));
    }
    let home = home.and_then(|h| h.canonicalize().ok()).map(|h| norm(&h));
    if home.as_deref() == Some(here.as_str()) || home.as_deref().and_then(|h| h.rsplit_once('/')).is_some_and(|(homes, _)| homes == here) {
        return Err(bad("The home folder can't be linked: pick a folder inside it."));
    }
    // Folders that only hold others' folders: linked whole, they'd serve everything below.
    const WHOLE: &[&str] = &["/users", "/home", "/volumes", "/applications", "/library", "/private", "/private/var", "/private/tmp", "/var", "/tmp", "/opt", "/mnt", "/media"];
    // The system's own folders and everything in them.
    const SYSTEM: &[&str] = &["/system", "/usr", "/bin", "/sbin", "/etc", "/dev", "/proc", "/sys", "/boot", "/cores", "/private/etc", "/windows", "/program files", "/program files (x86)", "/programdata"];
    // A Windows path is compared from just after its drive: "c:/windows" → "/windows".
    let rest = match here.split_once(':') { Some((d, r)) if d.len() == 1 => r.to_string(), _ => here.clone() };
    let lower = rest.to_lowercase();
    let under = |p: &str| lower == p || lower.starts_with(&format!("{p}/"));
    if WHOLE.contains(&lower.as_str()) || SYSTEM.iter().any(|p| under(p)) {
        return Err(bad("A system folder can't be linked: pick a folder of your own."));
    }
    // In the home folder: its Library / AppData (an app's own files; iCloud Drive and other
    // cloud folders inside them can still be linked) and its keys.
    if let Some(h) = home.as_deref().map(str::to_lowercase) {
        let at = here.to_lowercase();
        if [format!("{h}/library"), format!("{h}/appdata")].contains(&at) || at == format!("{h}/.ssh") || at.starts_with(&format!("{h}/.ssh/")) {
            return Err(bad("A system folder can't be linked: pick a folder of your own."));
        }
    }
    Ok(real)
}

fn urlencode(s: &str) -> String {
    crate::util::urlencode_keeping(s, b"!*'()")
}

impl Media {
    /// `ui_dir` is the app's `src` folder; the backgrounds that come with Kairo sit beside it.
    pub fn open(app_data: &Path, ui_dir: &Path, hub: Arc<Hub>) -> Arc<Media> {
        let bin = app_data.join("media").join("bin");
        let manifest = app_data.join("media").join("folders.json");
        let audio = app_data.join("media").join("audio");
        let _ = std::fs::create_dir_all(&bin);
        let folders: Vec<Folder> = crate::util::read_store(&manifest, |b| serde_json::from_slice::<Vec<Value>>(b).ok())
            .unwrap_or_default()
            .into_iter()
            .filter_map(|f| Some(Folder { id: f["id"].as_str()?.into(), name: f["name"].as_str().unwrap_or("").into(), dir: PathBuf::from(f["dirPath"].as_str()?) }))
            .collect();
        let built_in = ui_dir.parent().unwrap_or(ui_dir).join("backgrounds");
        let backgrounds = crate::backgrounds::Backgrounds::open(app_data, built_in.clone(), hub.clone());
        let me = Arc::new(Media { bin, audio, manifest, folders: Mutex::new(folders), built_in, backgrounds });
        let watcher = me.clone();
        tokio::spawn(async move { watcher.watch(hub).await });
        me
    }

    /// Writes the linked-folder list. A failure is logged and returned: the change works for now
    /// but would be gone at the next start, so the route says so instead of answering ok.
    fn save(&self) -> Result<(), MediaError> {
        let list: Vec<Value> = crate::util::lock(&self.folders).iter().map(|f| json!({ "id": f.id, "name": f.name, "dirPath": f.dir })).collect();
        crate::util::write_atomic(&self.manifest, &serde_json::to_vec_pretty(&list).unwrap_or_default()).map_err(|e| {
            crate::routes::write_debug_global("server:media-manifest-write-failed", json!({ "path": self.manifest.display().to_string(), "error": e.to_string() }));
            eprintln!("[Media] could not save the folder list {}: {e}", self.manifest.display());
            MediaError("save_failed", format!("The media folder list couldn't be saved ({e}). The change is gone after a restart."))
        })
    }

    /// Tells the UI when a linked folder's contents change.
    async fn watch(self: Arc<Self>, hub: Arc<Hub>) {
        let mut seen: std::collections::HashMap<String, Vec<(String, u64, bool)>> = std::collections::HashMap::new();
        let mut tick = tokio::time::interval(WATCH_EVERY);
        loop {
            tick.tick().await;
            let folders = crate::util::lock(&self.folders).clone();
            for f in folders {
                let dir = f.dir.clone();
                let sig = tokio::task::spawn_blocking(move || {
                    fetch_cloud_folder(&dir);
                    // A file arriving from the cloud keeps its name and time, so being online-only
                    // is part of what is compared: the cards change when the download lands.
                    let mut s: Vec<(String, u64, bool)> = std::fs::read_dir(&dir)
                        .map(|rd| rd.flatten().filter_map(|e| e.file_name().into_string().ok()).filter(|n| kind_for(n).is_some() || icloud_placeholder(n).is_some()).map(|n| {
                            let p = dir.join(&n);
                            (n, mtime_ms(&p), online_only(&p))
                        }).collect())
                        .unwrap_or_default();
                    s.sort();
                    s
                })
                .await
                .unwrap_or_default();
                match seen.insert(f.id.clone(), sig.clone()) {
                    Some(prev) if prev != sig => hub.broadcast(json!({ "type": "media-folder-changed", "folderId": f.id })),
                    _ => {}
                }
            }
        }
    }

    pub fn bin_items(&self) -> Vec<Value> {
        items_in(&self.bin, |n| format!("/api/media/bin/file/{}", urlencode(n))).map(|r| r.0).unwrap_or_default()
    }

    pub fn bin_file(&self, name: &str) -> Option<PathBuf> {
        inside(&self.bin, name)
    }

    pub fn write_to_bin(&self, filename: &str, fill: crate::util::Fill<'_>) -> Result<String, MediaError> {
        let base = Path::new(filename).file_name().and_then(|n| n.to_str()).unwrap_or("file").to_string();
        if kind_for(&base).is_none() {
            return Err(MediaError("bad_type", format!("Unsupported file type \"{}\"", Path::new(&base).extension().and_then(|e| e.to_str()).map(|e| format!(".{e}")).unwrap_or_default())));
        }
        crate::util::save_new(&self.bin, &crate::util::unique_name(&base), fill).map_err(|e| MediaError("write_failed", format!("The file couldn't be saved ({e})")))
    }

    pub fn delete_bin_item(&self, name: &str) -> bool {
        self.bin_file(name).is_some_and(|p| std::fs::remove_file(p).is_ok())
    }

    /// A Media Bin file renamed on disk to `label`: the saved name's "<ms>-<hex>-" front (which keeps two uploads of one
    /// name apart) and the file's own extension stay. Returns the saved name now.
    pub fn rename_bin_item(&self, name: &str, label: &str) -> Result<String, MediaError> {
        rename_in(&self.bin, name, label)
    }

    /// A file in a linked folder renamed on disk to `label` (the file's extension stays). Returns the name now.
    pub fn rename_folder_item(&self, id: &str, name: &str, label: &str) -> Result<String, MediaError> {
        let f = crate::util::lock(&self.folders).iter().find(|f| f.id == id).cloned().ok_or(MediaError("not_found", "No such folder".into()))?;
        ensure_sync_app_running(&f.dir)?;
        rename_in(&f.dir, name, label)
    }

    /// The audio lane's library, oldest first so a playlist keeps the order tracks were added.
    pub fn audio_items(&self) -> Vec<Value> {
        let mut v: Vec<(u64, Value)> = std::fs::read_dir(&self.audio)
            .map(|rd| rd.flatten().filter_map(|e| e.file_name().into_string().ok()).filter(|n| is_audio(n)).collect::<Vec<_>>())
            .unwrap_or_default()
            .into_iter()
            .map(|n| {
                let m = mtime_ms(&self.audio.join(&n));
                // Saved as "<ms>-<hex>-<original>": show the original name.
                let label = n.splitn(3, '-').nth(2).unwrap_or(&n).to_string();
                (m, json!({ "name": n, "label": label, "mtimeMs": m, "url": format!("/api/audio/file/{}", urlencode(&n)) }))
            })
            .collect();
        v.sort_by_key(|x| x.0);
        v.into_iter().map(|x| x.1).collect()
    }

    pub fn audio_file(&self, name: &str) -> Option<PathBuf> {
        let _ = std::fs::create_dir_all(&self.audio);
        inside(&self.audio, name).filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(is_audio))
    }

    pub fn write_to_audio(&self, filename: &str, fill: crate::util::Fill<'_>) -> Result<String, MediaError> {
        let base = Path::new(filename).file_name().and_then(|n| n.to_str()).unwrap_or("file").to_string();
        if !is_audio(&base) {
            return Err(MediaError("bad_type", format!("\"{base}\" isn't a sound file (mp3, wav, m4a, aac, ogg, flac or aiff).")));
        }
        crate::util::save_new(&self.audio, &crate::util::unique_name(&base), fill).map_err(|e| MediaError("write_failed", format!("The file couldn't be saved ({e})")))
    }

    pub fn delete_audio_item(&self, name: &str) -> bool {
        self.audio_file(name).is_some_and(|p| std::fs::remove_file(p).is_ok())
    }

    /// Every background, by name: the pictures that come with the app, and the videos (`here: false` with their size until downloaded).
    pub fn built_in_all(&self) -> Vec<Value> {
        let b = &self.backgrounds;
        let mut items = items_in(&self.built_in, |n| format!("/api/media/folders/{BUILT_IN}/file/{}", urlencode(n))).map(|r| r.0).unwrap_or_default();
        items.retain(|i| i["name"].as_str().is_none_or(|n| b.entry(n).is_none()));
        items.extend(b.list());
        items.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
        items
    }

    /// The ones on this computer.
    pub fn built_in(&self) -> Vec<Value> {
        self.built_in_all().into_iter().filter(|i| i["here"] != false).collect()
    }

    /// A folder that can be read: a linked one, or the one that comes with Kairo.
    fn readable(&self, id: &str) -> Option<Folder> {
        if id == BUILT_IN {
            return Some(Folder { id: id.into(), name: String::new(), dir: self.built_in.clone() });
        }
        crate::util::lock(&self.folders).iter().find(|f| f.id == id).cloned()
    }

    pub fn folders(&self) -> Vec<Value> {
        crate::util::lock(&self.folders).iter().map(|f| json!({ "id": f.id, "name": f.name, "path": f.dir })).collect()
    }

    fn register(&self, name: Option<&str>, dir: PathBuf) -> Result<Value, MediaError> {
        let mut list = crate::util::lock(&self.folders);
        if let Some(f) = list.iter().find(|f| f.dir == dir) {
            return Ok(json!({ "id": f.id, "name": f.name, "dirPath": f.dir }));
        }
        let id = crate::util::uuid_v4();
        let name = name.filter(|n| !n.is_empty()).map(str::to_string).unwrap_or_else(|| dir.file_name().and_then(|n| n.to_str()).unwrap_or("Folder").to_string());
        let f = Folder { id, name, dir };
        let out = json!({ "id": f.id, "name": f.name, "dirPath": f.dir });
        list.push(f);
        drop(list);
        self.save()?;
        Ok(out)
    }

    /// Links an existing folder: one that exists, is a folder, and isn't a drive's root, the
    /// home folder itself or a system folder (its pictures are served and uploads land in it).
    pub fn add_folder(&self, name: Option<&str>, dir: &str) -> Result<Value, MediaError> {
        self.register(name, linkable(Path::new(dir), crate::util::home_dir().as_deref())?)
    }

    /// Creates a folder under ~/Documents/Kairo/Media and links it.
    pub fn create_folder(&self, name: &str) -> Result<Value, MediaError> {
        let home = crate::util::home_dir().ok_or(MediaError("bad_folder", "No home folder".into()))?;
        let safe: String = name.chars().filter(|c| !"\\/:*?\"<>|".contains(*c)).collect::<String>().trim().to_string();
        let safe = if safe.is_empty() || safe == "." || safe == ".." { "New folder".to_string() } else { safe };
        let dir = crate::documents::media(&home).join(&safe);
        std::fs::create_dir_all(&dir).map_err(|e| MediaError("bad_folder", e.to_string()))?;
        self.register(Some(name).filter(|n| !n.is_empty()), dir)
    }

    pub fn remove_folder(&self, id: &str) -> Result<bool, MediaError> {
        let mut list = crate::util::lock(&self.folders);
        let before = list.len();
        list.retain(|f| f.id != id);
        let removed = list.len() != before;
        drop(list);
        if removed {
            self.save()?;
        }
        Ok(removed)
    }

    /// None for no such folder; Some(Err) when it can't be read right now.
    pub fn folder_items(&self, id: &str) -> Option<Result<(Vec<Value>, bool), String>> {
        if id == BUILT_IN {
            return Some(Ok((self.built_in(), false)));
        }
        let f = self.readable(id)?;
        Some(items_in(&f.dir, |n| format!("/api/media/folders/{}/file/{}", f.id, urlencode(n))))
    }

    pub fn folder_file(&self, id: &str, name: &str) -> Option<FolderFile> {
        let f = self.readable(id)?;
        // A motion background: downloaded, in the app, or asked for now (the address saved data holds stays the same).
        if id == BUILT_IN && self.backgrounds.entry(name).is_some() {
            return Some(match self.backgrounds.file(name) {
                Some(p) => FolderFile::Here(p),
                None => {
                    self.backgrounds.request(name, true);
                    FolderFile::Downloading
                }
            });
        }
        if let Some(p) = inside(&f.dir, name) {
            // Online-only: not served (it would hang or come back empty); it goes first in the downloads.
            if online_only(&p) {
                fetch_cloud_file(p, true);
                return Some(FolderFile::Downloading);
            }
            return Some(FolderFile::Here(p));
        }
        // Still in iCloud: macOS is asked to download it, and it is listed normally once it's here.
        let placeholder = inside(&f.dir, &format!(".{name}.icloud"))?;
        fetch_cloud_file(placeholder, true);
        Some(FolderFile::Downloading)
    }

    /// Saves an upload into a linked folder under a new name: a file already there with that
    /// name is never replaced ("photo (2).jpg"). Returns the name it was saved as.
    pub fn write_into_folder(&self, id: &str, filename: &str, fill: crate::util::Fill<'_>) -> Result<String, MediaError> {
        let f = crate::util::lock(&self.folders).iter().find(|f| f.id == id).cloned().ok_or(MediaError("not_found", "No such folder".into()))?;
        let safe = Path::new(filename).file_name().and_then(|n| n.to_str()).unwrap_or("file").to_string();
        if kind_for(&safe).is_none() {
            return Err(MediaError("bad_type", format!("Unsupported file type \"{safe}\"")));
        }
        crate::util::save_new(&f.dir, &safe, fill).map_err(|e| MediaError("write_failed", format!("The file couldn't be saved ({e})")))
    }
}

/// The unique front of a saved name ("<ms>-<hex8>-"), or "" for a file that has none.
fn saved_prefix(name: &str) -> &str {
    let mut parts = name.splitn(3, '-');
    match (parts.next(), parts.next(), parts.next()) {
        (Some(ms), Some(hex), Some(_)) if ms.len() >= 10 && ms.bytes().all(|b| b.is_ascii_digit()) && hex.len() == 8 && hex.bytes().all(|b| b.is_ascii_hexdigit()) => &name[..ms.len() + hex.len() + 2],
        _ => "",
    }
}

/// The sync app behind a folder in macOS's cloud storage (`~/Library/CloudStorage/GoogleDrive-…`), if it is one.
fn sync_app_for(dir: &Path) -> Option<&'static str> {
    let s = dir.to_string_lossy();
    let provider = s.split("/Library/CloudStorage/").nth(1)?.split('/').next()?;
    [("GoogleDrive", "Google Drive"), ("OneDrive", "OneDrive"), ("Dropbox", "Dropbox")].into_iter().find(|(prefix, _)| provider.starts_with(prefix)).map(|(_, app)| app)
}

/// A file renamed in a cloud folder while its sync app is off is synced as a delete (a Media Bin rename in Google
/// Drive's folder put the file in Drive's Trash, 26 Nov 2026). So the app is started first, and given a moment to
/// take up the folder, before the rename. Only on macOS, where those folders are File Provider folders.
fn ensure_sync_app_running(dir: &Path) -> Result<(), MediaError> {
    let Some(app) = sync_app_for(dir) else { return Ok(()) };
    let running = || std::process::Command::new("/usr/bin/pgrep").args(["-x", app]).stdout(std::process::Stdio::null()).status().is_ok_and(|s| s.success());
    if running() {
        return Ok(());
    }
    let _ = std::process::Command::new("/usr/bin/open").args(["-a", app]).status();
    for _ in 0..40 {
        std::thread::sleep(std::time::Duration::from_secs(1));
        if running() {
            // Up, but it has to pick the folder up before a change in it is safe.
            std::thread::sleep(std::time::Duration::from_secs(8));
            return Ok(());
        }
    }
    Err(MediaError("sync_app_off", format!("{app} isn't running. Start it, wait for it to finish syncing, and rename again.")))
}

/// `name` in `root` renamed to `label`; see `Media::rename_bin_item`.
fn rename_in(root: &Path, name: &str, label: &str) -> Result<String, MediaError> {
    let from = inside(root, name).ok_or_else(|| MediaError("not_found", "No such file".into()))?;
    let old = from.file_name().and_then(|n| n.to_str()).unwrap_or(name).to_string();
    let ext = Path::new(&old).extension().and_then(|e| e.to_str()).unwrap_or("").to_string();
    // Only a file's name: no folders, no characters a disk refuses, no leading dot, and the extension is the file's own.
    let typed = Path::new(label.trim()).file_name().and_then(|n| n.to_str()).unwrap_or("");
    let mut clean: String = typed.chars().filter(|c| !c.is_control() && !"/\\:*?\"<>|".contains(*c)).collect();
    clean = clean.trim().trim_start_matches('.').trim().to_string();
    if !ext.is_empty() && clean.to_lowercase().ends_with(&format!(".{}", ext.to_lowercase())) {
        clean.truncate(clean.len() - ext.len() - 1);
        clean = clean.trim().to_string();
    }
    let clean: String = clean.chars().take(120).collect();
    if clean.is_empty() {
        return Err(MediaError("empty_name", "Type a name for the file".into()));
    }
    let new = format!("{}{}{}", saved_prefix(&old), clean, if ext.is_empty() { String::new() } else { format!(".{ext}") });
    if new == old {
        return Ok(old);
    }
    let to = root.join(&new);
    if to.exists() {
        return Err(MediaError("name_taken", format!("A file named \"{clean}\" is already there")));
    }
    std::fs::rename(&from, &to).map_err(|e| MediaError("rename_failed", format!("The file couldn't be renamed ({e})")))?;
    Ok(new)
}

#[cfg(test)]
mod rename_tests {
    use super::{rename_in, sync_app_for};
    use std::path::Path;

    #[tokio::test]
    async fn the_backgrounds_that_come_with_kairo_are_read_only() {
        use super::{FolderFile, Hub, Media};
        use std::sync::Arc;
        let d = crate::util::test_util::temp_dir("built-in");
        std::fs::create_dir_all(d.join("backgrounds")).unwrap();
        for n in ["Rays.mp4", "Arches.mp4"] {
            std::fs::write(d.join("backgrounds").join(n), b"video").unwrap();
        }
        let m = Media::open(&d.join("data"), &d.join("src"), Arc::new(Hub::new()));
        let items = m.built_in();
        assert_eq!(items.iter().map(|i| i["name"].as_str().unwrap()).collect::<Vec<_>>(), ["Arches.mp4", "Rays.mp4"]);
        assert_eq!(items[0]["url"], "/api/media/folders/kairo/file/Arches.mp4");
        assert!(matches!(m.folder_file("kairo", "Arches.mp4"), Some(FolderFile::Here(_))));
        assert!(m.folder_file("kairo", "../data/media/folders.json").is_none());
        assert!(m.folders().is_empty(), "not one of the operator's folders");
        assert!(m.write_into_folder("kairo", "x.png", &mut |_| Ok(())).is_err());
        assert!(m.rename_folder_item("kairo", "Arches.mp4", "Mine").is_err());
        assert!(!m.remove_folder("kairo").unwrap());
        assert!(d.join("backgrounds").join("Arches.mp4").exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn a_background_not_downloaded_yet_is_listed_and_asked_for_when_opened() {
        use super::{FolderFile, Hub, Media};
        use crate::backgrounds::{Backgrounds, Entry};
        use std::sync::Arc;
        let d = crate::util::test_util::temp_dir("bg-missing");
        std::fs::create_dir_all(d.join("backgrounds/stills")).unwrap();
        std::fs::write(d.join("backgrounds/stills/Rays.jpg"), b"jpeg").unwrap();
        std::fs::write(d.join("backgrounds/Starfield.jpg"), b"jpeg").unwrap();
        std::fs::write(d.join("backgrounds/Arches.mp4"), b"video").unwrap();
        let catalog = ["Arches.mp4", "Rays.mp4"].map(|n| Entry { name: n.into(), bytes: 5, sha256: "0".repeat(64) }).to_vec();
        // Nothing listens at this address: the fetch it starts fails quietly.
        let bg = Arc::new(Backgrounds::with(d.join("data/backgrounds"), d.join("backgrounds"), catalog, Some("http://127.0.0.1:9".into()), Arc::new(Hub::new())));
        let m = Media::open(&d.join("data"), &d.join("src"), Arc::new(Hub::new()));
        let m = Arc::new(Media { bin: m.bin.clone(), audio: m.audio.clone(), manifest: m.manifest.clone(), folders: Default::default(), built_in: d.join("backgrounds"), backgrounds: bg });
        let all = m.built_in_all();
        let at = |n: &str| all.iter().find(|i| i["name"] == n).unwrap().clone();
        assert_eq!(all.len(), 3);
        assert_eq!(at("Rays.mp4")["here"], false);
        assert_eq!(at("Rays.mp4")["url"], "/api/media/folders/kairo/file/Rays.mp4");
        assert_eq!(at("Arches.mp4")["here"], true);
        assert!(at("Starfield.jpg").get("here").is_none(), "a picture that comes with the app is just there");
        assert_eq!(m.built_in().len(), 2, "only what is on this computer");
        assert!(m.backgrounds.still("Rays.mp4").is_some());
        assert!(matches!(m.folder_file("kairo", "Rays.mp4"), Some(FolderFile::Downloading)));
        assert!(matches!(m.folder_file("kairo", "Arches.mp4"), Some(FolderFile::Here(_))));
        assert!(m.folder_file("kairo", "Zoom.mp4").is_none(), "a name that is not in the list is not served, or fetched");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn cloud_storage_folders_name_their_sync_app() {
        let drive = Path::new("/Users/a/Library/CloudStorage/GoogleDrive-a@b.com/.shortcut-targets-by-id/x/Folder");
        assert_eq!(sync_app_for(drive), Some("Google Drive"));
        assert_eq!(sync_app_for(Path::new("/Users/a/Library/CloudStorage/OneDrive-Church/Media")), Some("OneDrive"));
        assert_eq!(sync_app_for(Path::new("/Users/a/Library/CloudStorage/Dropbox/Media")), Some("Dropbox"));
        assert_eq!(sync_app_for(Path::new("/Users/a/Documents/Kairo/Media/Worship")), None);
    }
    use crate::util::test_util::temp_dir as temp;

    #[test]
    fn a_bin_file_is_renamed_on_disk_keeping_its_front_and_extension() {
        let d = temp("rename");
        std::fs::write(d.join("1763600000000-1a2b3c4d-crimson.jpg"), b"x").unwrap();
        let new = rename_in(&d, "1763600000000-1a2b3c4d-crimson.jpg", "Sunday background.JPG").unwrap();
        assert_eq!(new, "1763600000000-1a2b3c4d-Sunday background.jpg", "the typed extension is the file's own");
        assert!(d.join(&new).is_file());
        assert!(!d.join("1763600000000-1a2b3c4d-crimson.jpg").exists());
        // unchanged, empty, folders, and a name already taken
        assert_eq!(rename_in(&d, &new, "Sunday background").unwrap(), new);
        assert_eq!(rename_in(&d, &new, "  ").unwrap_err().0, "empty_name");
        let nested = rename_in(&d, &new, "../../etc/passwd").unwrap();
        assert!(nested.ends_with("passwd.jpg") && d.join(&nested).is_file(), "folders in the name are dropped: {nested}");
        std::fs::write(d.join("other.png"), b"x").unwrap();
        std::fs::write(d.join("taken.png"), b"x").unwrap();
        assert_eq!(rename_in(&d, "other.png", "taken").unwrap_err().0, "name_taken");
        assert_eq!(rename_in(&d, "no-such.png", "x").unwrap_err().0, "not_found");
        assert_eq!(rename_in(&d, "../outside.png", "x").unwrap_err().0, "not_found");
        let _ = std::fs::remove_dir_all(&d);
    }
}

#[cfg(test)]
mod cloud_tests {
    use super::items_in;

    #[test]
    fn a_folder_that_cannot_be_read_says_so_and_icloud_placeholders_are_listed() {
        let missing = std::env::temp_dir().join(format!("kairo-no-such-{}", std::process::id()));
        assert!(items_in(&missing, |n| n.to_string()).is_err(), "an unreadable folder is an error, not an empty one");

        let d = std::env::temp_dir().join(format!("kairo-cloud-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        for f in ["here.jpg", ".away.mp4.icloud", ".here.jpg.icloud", ".notes.txt.icloud", "readme.txt"] {
            std::fs::write(d.join(f), b"x").unwrap();
        }
        let (items, _) = items_in(&d, |n| format!("/f/{n}")).unwrap();
        let mut got: Vec<(String, bool)> = items.iter().map(|v| (v["name"].as_str().unwrap().to_string(), v["cloud"] == true)).collect();
        got.sort();
        assert_eq!(got, vec![("away.mp4".to_string(), true), ("here.jpg".to_string(), false)]);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn pictures_and_small_files_download_before_videos() {
        let d = crate::util::test_util::temp_dir("cloud-order");
        for (f, len) in [(".big.mov.icloud", 900), (".small.mp4.icloud", 10), (".poster.png.icloud", 500), (".a.jpg.icloud", 50), ("local.jpg", 1), (".notes.txt.icloud", 1)] {
            std::fs::write(d.join(f), vec![0u8; len]).unwrap();
        }
        let got: Vec<String> = super::cloud_download_order(&d).iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(got, [".a.jpg.icloud", ".poster.png.icloud", ".small.mp4.icloud", ".big.mov.icloud"]);
        let _ = std::fs::remove_dir_all(&d);
    }

    fn state(p: &std::path::Path) -> (bool, Option<std::time::Instant>) {
        let mut g = crate::util::lock(&super::FETCHES);
        let q = g.get_or_insert_with(Default::default);
        (q.pending.contains(p), q.failed.get(p).copied())
    }

    #[test]
    fn a_failed_download_waits_before_retrying_unless_clicked() {
        let p = std::env::temp_dir().join(format!("kairo-gone-{}.jpg", std::process::id()));
        let before = std::time::Instant::now();
        crate::util::lock(&super::FETCHES).get_or_insert_with(Default::default).failed.insert(p.clone(), before);

        super::fetch_cloud_file(p.clone(), false);
        assert_eq!(state(&p), (false, Some(before)), "a recent failure is not asked for again on its own");

        super::fetch_cloud_file(p.clone(), true);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            let (pending, failed) = state(&p);
            if !pending && failed.is_some_and(|t| t > before) {
                break;
            }
            assert!(std::time::Instant::now() < deadline, "a click asks again, and the new failure is recorded");
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }
}

#[cfg(test)]
mod folder_tests {
    use super::linkable;
    use std::path::Path;

    use crate::util::test_util::temp_dir as temp;

    #[test]
    fn system_root_and_home_folders_cannot_be_linked() {
        let home = temp("home");
        std::fs::create_dir_all(home.join("Videos")).unwrap();
        std::fs::create_dir_all(home.join("Library")).unwrap();
        std::fs::write(home.join("a.mp4"), b"x").unwrap();
        let refused = |p: &Path| linkable(p, Some(&home)).is_err();
        assert!(refused(&home), "the home folder itself");
        assert!(refused(&home.join("Library")));
        assert!(refused(&home.join("a.mp4")), "a file");
        assert!(refused(&home.join("no-such-folder")), "a folder that doesn't exist");
        assert!(refused(home.parent().unwrap()), "the folder the home folder is in");
        #[cfg(unix)]
        for p in ["/", "/System", "/usr/lib", "/etc", "/tmp", "/Users", "/home"] {
            if Path::new(p).exists() {
                assert!(refused(Path::new(p)), "{p}");
            }
        }
        #[cfg(windows)]
        for p in [r"C:\", r"C:\Windows", r"C:\Windows\System32", r"C:\Program Files", r"C:\Users"] {
            assert!(refused(Path::new(p)), "{p}");
        }
        assert!(linkable(&home.join("Videos"), Some(&home)).is_ok(), "a folder of the user's own");
        let _ = std::fs::remove_dir_all(&home);
    }
}
