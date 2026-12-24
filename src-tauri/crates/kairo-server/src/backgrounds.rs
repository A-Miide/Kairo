//! The motion backgrounds are optional downloads. The app carries a still picture of each
//! (`backgrounds/stills/`) and a list with each video's size and SHA-256
//! (`data/background_catalog.json`, made by scripts/make-background-stills.js); a video is
//! fetched from the release files `backgrounds-v1` the first time it is wanted and kept in the
//! app data folder (`backgrounds/`), where it is looked for before the folder that comes with
//! the app (a development checkout still has them there).
//!
//! Saved slides, moods and screens hold `/api/media/folders/kairo/file/<Name>.mp4` and keep
//! doing so: media.rs answers that address from here. Downloads run one at a time, each into a
//! `.part` file that is renamed only once its checksum matches, so a half-fetched video is never
//! served. Only names in the list are accepted.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::hub::Hub;

const CATALOG: &str = include_str!("../data/background_catalog.json");

/// Where the videos are: the files of this release, each by its name in the list (scripts/check-downloads.sh asks for each).
const RELEASE: &str = crate::kairo_download!("backgrounds-v1");

/// The address media.rs serves a background at, and where saved data keeps it.
pub const BUILT_IN_ADDRESS: &str = "/api/media/folders/kairo/file/";

/// A download that fails is tried again on its own after this, and then twice as long, up to the last.
const RETRY_AFTER: [u64; 7] = [60, 120, 300, 600, 1200, 1800, 1800];
/// The launch scan waits, so the speech engine and the windows come first.
const LAUNCH_DELAY: Duration = Duration::from_secs(20);

/// Backgrounds of 4.9.2 that are no longer in the list, and the one each is now: a slide or a mood that was saved with one
/// shows that instead of nothing.
const RETIRED: [(&str, &str); 2] = [("Rings.mp4", "Arches.mp4"), ("Sweep.mp4", "Swell.mp4")];

fn current(name: &str) -> &str {
    RETIRED.iter().find(|(old, _)| *old == name).map_or(name, |(_, now)| now)
}

#[derive(Clone, Debug)]
pub struct Entry {
    pub name: String,
    pub bytes: u64,
    pub sha256: String,
}

fn bundled_catalog() -> Vec<Entry> {
    serde_json::from_str::<Vec<Value>>(CATALOG)
        .unwrap_or_default()
        .iter()
        .filter_map(|e| Some(Entry { name: e["name"].as_str()?.into(), bytes: e["bytes"].as_u64()?, sha256: e["sha256"].as_str()?.to_ascii_lowercase() }))
        .collect()
}

#[derive(Default)]
struct State {
    /// Waiting to be fetched, with whether the operator asked (first in line; the rest give up when one fails).
    queue: VecDeque<(String, bool)>,
    current: Option<String>,
    running: bool,
    /// Bytes received and expected, of the one being fetched.
    progress: HashMap<String, (u64, u64)>,
    /// Why the last try failed, until it is tried again.
    failed: HashMap<String, String>,
}

pub struct Backgrounds {
    dir: PathBuf,
    bundled: PathBuf,
    catalog: Vec<Entry>,
    /// Plain-HTTP address of a folder on this computer that stands in for the release (tests).
    base: Option<String>,
    hub: Arc<Hub>,
    state: Mutex<State>,
}

impl Backgrounds {
    /// `bundled` is the folder that comes with the app; downloads go under `app_data/backgrounds`.
    pub fn open(app_data: &Path, bundled: PathBuf, hub: Arc<Hub>) -> Arc<Backgrounds> {
        let base = std::env::var("KAIRO_BACKGROUNDS_URL").ok().filter(|u| crate::bible_packs::is_local_test_url(u));
        Arc::new(Self::with(app_data.join("backgrounds"), bundled, bundled_catalog(), base, hub))
    }

    pub(crate) fn with(dir: PathBuf, bundled: PathBuf, catalog: Vec<Entry>, base: Option<String>, hub: Arc<Hub>) -> Backgrounds {
        Backgrounds { dir, bundled, catalog, base, hub, state: Mutex::new(State::default()) }
    }

    pub fn entry(&self, name: &str) -> Option<&Entry> {
        self.catalog.iter().find(|e| e.name == current(name))
    }

    fn address(&self, name: &str) -> String {
        format!("{}/{name}", self.base.as_deref().unwrap_or(RELEASE).trim_end_matches('/'))
    }

    /// The video on this computer. One downloaded before it was redrawn still plays until the new one is here.
    pub fn file(&self, name: &str) -> Option<PathBuf> {
        self.latest(name).or_else(|| Some(self.dir.join(&self.entry(name)?.name)).filter(|p| p.is_file()))
    }

    /// The video as it is drawn now: the downloaded one, else the one in the app's own folder. A download of another size is
    /// from before a redraw.
    fn latest(&self, name: &str) -> Option<PathBuf> {
        let entry = self.entry(name)?;
        let downloaded = self.dir.join(&entry.name);
        if std::fs::metadata(&downloaded).is_ok_and(|m| m.is_file() && m.len() == entry.bytes) {
            return Some(downloaded);
        }
        Some(self.bundled.join(&entry.name)).filter(|p| p.is_file())
    }

    /// The bundled still picture of a video.
    pub fn still(&self, name: &str) -> Option<PathBuf> {
        let name = &self.entry(name)?.name;
        let p = self.bundled.join("stills").join(Path::new(name).with_extension("jpg"));
        p.is_file().then_some(p)
    }

    pub fn missing(&self, name: &str) -> bool {
        self.entry(name).is_some() && self.latest(name).is_none()
    }

    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.catalog.iter().map(|e| e.name.as_str())
    }

    /// Asks for a video: nothing when it is here or already asked for. `urgent` (the operator picked it) goes first.
    pub fn request(self: &Arc<Self>, name: &str, urgent: bool) -> bool {
        let name = current(name);
        if !self.missing(name) {
            return false;
        }
        {
            let mut s = crate::util::lock(&self.state);
            if s.current.as_deref() == Some(name) {
                return true;
            }
            if urgent {
                s.failed.remove(name);
            }
            match s.queue.iter().position(|(n, _)| n == name) {
                Some(i) if urgent => {
                    s.queue.remove(i);
                    s.queue.push_front((name.into(), true));
                }
                Some(_) => {}
                None if urgent => s.queue.push_front((name.into(), true)),
                None => s.queue.push_back((name.into(), false)),
            }
        }
        self.start();
        true
    }

    /// Asks for every video that isn't here, as the operator's own request. Returns how many.
    pub fn request_all(self: &Arc<Self>) -> usize {
        let names: Vec<String> = self.names().filter(|n| self.missing(n)).map(String::from).collect();
        names.iter().filter(|n| self.request(n, true)).count()
    }

    fn start(self: &Arc<Self>) {
        let Ok(rt) = tokio::runtime::Handle::try_current() else { return };
        {
            let mut s = crate::util::lock(&self.state);
            if s.running || s.queue.is_empty() {
                return;
            }
            s.running = true;
        }
        let me = self.clone();
        rt.spawn(async move { me.run().await });
    }

    async fn run(self: Arc<Self>) {
        loop {
            let next = {
                let mut s = crate::util::lock(&self.state);
                let next = s.queue.pop_front();
                s.current = next.as_ref().map(|(n, _)| n.clone());
                if next.is_none() {
                    s.running = false;
                }
                next
            };
            let Some((name, urgent)) = next else { return };
            self.changed(&name, None);
            let result = match self.entry(&name).cloned() {
                Some(e) => self.fetch(&e).await,
                None => Err("No such background.".into()),
            };
            let mut s = crate::util::lock(&self.state);
            s.current = None;
            s.progress.remove(&name);
            match result {
                Ok(()) => { s.failed.remove(&name); }
                Err(e) => {
                    eprintln!("[Backgrounds] {name} was not downloaded: {e}");
                    s.failed.insert(name.clone(), e);
                    // Offline: the ones nobody asked for wait for the next try instead of failing one by one.
                    if !urgent {
                        s.queue.retain(|(_, asked)| *asked);
                    }
                }
            }
            drop(s);
            self.changed(&name, None);
        }
    }

    fn changed(&self, name: &str, pct: Option<i64>) {
        let mut m = json!({ "type": "backgrounds-changed", "name": name });
        if let Some(p) = pct {
            m["pct"] = json!(p);
        }
        self.hub.broadcast(m);
    }

    async fn fetch(&self, e: &Entry) -> Result<(), String> {
        if self.latest(&e.name).is_some() {
            return Ok(());
        }
        let url = self.address(&e.name);
        tokio::fs::create_dir_all(&self.dir).await.map_err(|err| err.to_string())?;
        let part = self.dir.join(format!("{}.part", e.name));
        let have = tokio::fs::metadata(&part).await.map_or(0, |m| m.len());
        if let Some(gb) = crate::offline::free_disk_gb(&self.dir) {
            if gb < (e.bytes.saturating_sub(have) as f64) / 1e9 + 0.5 {
                return Err("There isn't enough free space on this computer for that background.".into());
            }
        }
        let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(20)).build().map_err(|err| err.to_string())?;
        // Nobody reads the retry lines here: the operator sees the percent.
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel::<Value>();
        let last = std::sync::atomic::AtomicI64::new(-1);
        let name = e.name.clone();
        let on = |got: u64, total: u64| {
            crate::util::lock(&self.state).progress.insert(name.clone(), (got, total));
            let pct = (got.min(total) * 100 / total.max(1)) as i64;
            if last.swap(pct, std::sync::atomic::Ordering::Relaxed) != pct {
                self.changed(&name, Some(pct));
            }
        };
        crate::installer::fetch_verified(&client, &url, &part, e.bytes, &e.sha256, &on, &tx).await?;
        tokio::fs::rename(&part, self.dir.join(&e.name)).await.map_err(|err| err.to_string())
    }

    /// Every background, here or not, as the UI lists them.
    pub fn list(&self) -> Vec<Value> {
        let s = crate::util::lock(&self.state);
        self.catalog
            .iter()
            .map(|e| {
                let here = self.file(&e.name).is_some();
                let busy = s.current.as_deref() == Some(e.name.as_str());
                let pct = s.progress.get(&e.name).map(|(got, total)| (got.min(total) * 100 / (*total).max(1)) as i64);
                let mut v = json!({
                    "name": e.name, "kind": "video", "url": format!("{BUILT_IN_ADDRESS}{}", e.name), "here": here, "bytes": e.bytes,
                    "downloading": !here && (busy || s.queue.iter().any(|(n, _)| *n == e.name)),
                });
                if !here && busy {
                    v["pct"] = json!(pct.unwrap_or(0));
                }
                if let Some(err) = s.failed.get(&e.name) {
                    v["error"] = json!(err);
                }
                v
            })
            .collect()
    }

    /// The names used by saved data (playlists, themes, moods, screens, settings): any of the list's whose address is in a
    /// JSON file in `app_data` (or one folder down). Plain text matching, so it needs no knowledge of how each file is laid out.
    pub fn used_in(&self, app_data: &Path) -> Vec<String> {
        let entries = |d: &Path| std::fs::read_dir(d).into_iter().flatten().flatten().map(|e| e.path()).collect::<Vec<_>>();
        let mut files = entries(app_data);
        files.extend(files.clone().iter().filter(|p| p.is_dir()).flat_map(|d| entries(d)));
        files.retain(|p| p.extension().is_some_and(|x| x == "json") && std::fs::metadata(p).is_ok_and(|m| m.is_file()));
        let mut seen: std::collections::HashSet<&str> = std::collections::HashSet::new();
        let addresses: Vec<(&str, String)> = self.names().chain(RETIRED.iter().map(|(old, _)| *old)).map(|n| (current(n), format!("{BUILT_IN_ADDRESS}{n}"))).collect();
        for p in files {
            let _ = in_pieces(&p, |text| seen.extend(addresses.iter().filter(|(_, address)| text.contains(address.as_str())).map(|(n, _)| *n)));
        }
        self.names().filter(|n| seen.contains(n)).map(String::from).collect()
    }

    /// After an update the videos are no longer inside the app: fetches, quietly and in the background, the ones saved
    /// data already uses. With no internet it tries again later, and at the next launch.
    pub fn fetch_used_at_launch(self: &Arc<Self>, app_data: PathBuf) {
        let me = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(LAUNCH_DELAY).await;
            me.fetch_used(&app_data, &RETRY_AFTER.map(Duration::from_secs)).await;
        });
    }

    async fn fetch_used(self: &Arc<Self>, app_data: &Path, pauses: &[Duration]) {
        for pause in pauses {
            let (me, dir) = (self.clone(), app_data.to_path_buf());
            let wanted: Vec<String> = tokio::task::spawn_blocking(move || me.used_in(&dir).into_iter().filter(|n| me.missing(n)).collect()).await.unwrap_or_default();
            if wanted.is_empty() {
                return;
            }
            for n in &wanted {
                self.request(n, false);
            }
            while crate::util::lock(&self.state).running {
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
            if !wanted.iter().any(|n| self.missing(n)) {
                return;
            }
            tokio::time::sleep(*pause).await;
        }
    }
}

/// A file's text a few MB at a time (playlists with their pictures inside reach hundreds of MB). Each piece starts with the
/// end of the one before, so an address across two pieces is whole in one of them.
fn in_pieces(path: &Path, mut each: impl FnMut(&str)) -> std::io::Result<()> {
    use std::io::Read;
    const PIECE: u64 = if cfg!(test) { 64 } else { 4 << 20 };
    const OVERLAP: usize = if cfg!(test) { 48 } else { 1024 };
    let mut file = std::fs::File::open(path)?;
    let mut piece = Vec::new();
    while file.by_ref().take(PIECE).read_to_end(&mut piece)? > 0 {
        each(&String::from_utf8_lossy(&piece));
        piece.drain(..piece.len().saturating_sub(OVERLAP));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::test_util::temp_dir;
    use sha2::{Digest, Sha256};
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn hex(b: &[u8]) -> String {
        Sha256::digest(b).iter().map(|x| format!("{x:02x}")).collect()
    }

    fn entry(name: &str, body: &[u8]) -> Entry {
        Entry { name: name.into(), bytes: body.len() as u64, sha256: hex(body) }
    }

    fn make(d: &Path, catalog: Vec<Entry>, base: Option<String>) -> Arc<Backgrounds> {
        Arc::new(Backgrounds::with(d.join("data").join("backgrounds"), d.join("app").join("backgrounds"), catalog, base, Arc::new(Hub::new())))
    }

    /// A server on this computer that gives `body` for any name and counts the requests.
    async fn serve(body: Vec<u8>, hits: Arc<AtomicUsize>, wait_ms: u64) -> String {
        let app = axum::Router::new().route(
            "/{name}",
            axum::routing::get(move || {
                let (body, hits) = (body.clone(), hits.clone());
                async move {
                    hits.fetch_add(1, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(wait_ms)).await;
                    body
                }
            }),
        );
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://127.0.0.1:{}", l.local_addr().unwrap().port());
        tokio::spawn(async move { axum::serve(l, app).await.ok() });
        url
    }

    async fn settled(b: &Arc<Backgrounds>) {
        for _ in 0..200 {
            tokio::time::sleep(Duration::from_millis(25)).await;
            let s = crate::util::lock(&b.state);
            if !s.running && s.queue.is_empty() {
                return;
            }
        }
        panic!("downloads did not finish");
    }

    #[test]
    fn every_video_in_the_list_has_a_size_and_a_checksum() {
        let list = bundled_catalog();
        assert_eq!(list.len(), 24);
        for e in list {
            assert!(e.sha256.len() == 64 && e.bytes > 1_000_000, "{}", e.name);
        }
    }

    #[test]
    fn only_names_in_the_list_are_accepted() {
        let d = temp_dir("bg-names");
        let b = make(&d, vec![entry("Rays.mp4", b"video")], None);
        std::fs::create_dir_all(d.join("app/backgrounds")).unwrap();
        std::fs::write(d.join("app/backgrounds/Other.mp4"), b"x").unwrap();
        std::fs::write(d.join("app/backgrounds/Rays.mp4"), b"video").unwrap();
        assert!(b.file("Rays.mp4").is_some());
        for bad in ["Other.mp4", "../Rays.mp4", "rays.mp4", "Rays.mp4.part", "Rays", "", "Rays.mp4/../Rays.mp4"] {
            assert!(b.entry(bad).is_none() && b.file(bad).is_none() && !b.request(bad, true), "{bad}");
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_downloaded_video_is_used_before_the_one_in_the_app() {
        let d = temp_dir("bg-wins");
        let b = make(&d, vec![entry("Rays.mp4", b"video")], None);
        std::fs::create_dir_all(d.join("app/backgrounds")).unwrap();
        std::fs::write(d.join("app/backgrounds/Rays.mp4"), b"in the app").unwrap();
        assert_eq!(b.file("Rays.mp4"), Some(d.join("app/backgrounds/Rays.mp4")));
        std::fs::create_dir_all(d.join("data/backgrounds")).unwrap();
        std::fs::write(d.join("data/backgrounds/Rays.mp4"), b"VIDEO").unwrap();
        assert_eq!(b.file("Rays.mp4"), Some(d.join("data/backgrounds/Rays.mp4")));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_download_from_before_a_redraw_is_fetched_again() {
        let d = temp_dir("bg-redrawn");
        let b = make(&d, vec![entry("Silk.mp4", b"the new silk")], None);
        let dir = d.join("data").join("backgrounds");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Silk.mp4"), b"old silk").unwrap();
        assert!(b.missing("Silk.mp4"));
        assert!(b.file("Silk.mp4").is_some(), "with no internet the old one still plays");
        std::fs::write(dir.join("Silk.mp4"), b"the new silk").unwrap();
        assert!(!b.missing("Silk.mp4"));
    }

    #[test]
    fn an_address_across_two_pieces_of_a_big_file_is_found() {
        let d = temp_dir("bg-pieces");
        for before in 0..200 {
            let p = d.join("playlists.json");
            std::fs::write(&p, format!("{}{BUILT_IN_ADDRESS}Silk.mp4{}", "é".repeat(before), "x".repeat(90))).unwrap();
            let mut found = false;
            in_pieces(&p, |t| found |= t.contains(&format!("{BUILT_IN_ADDRESS}Silk.mp4"))).unwrap();
            assert!(found, "{before} characters before it");
        }
    }

    #[test]
    fn the_list_has_every_video_here_or_not() {
        let d = temp_dir("bg-list");
        let b = make(&d, vec![entry("Rays.mp4", b"video"), entry("Silk.mp4", b"more")], None);
        std::fs::create_dir_all(d.join("data/backgrounds")).unwrap();
        std::fs::write(d.join("data/backgrounds/Silk.mp4"), b"more").unwrap();
        let items = b.list();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["name"], "Rays.mp4");
        assert_eq!(items[0]["here"], false);
        assert_eq!(items[0]["bytes"], 5);
        assert_eq!(items[0]["url"], "/api/media/folders/kairo/file/Rays.mp4");
        assert_eq!(items[1]["here"], true);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_partial_file_is_never_served() {
        let d = temp_dir("bg-part");
        let b = make(&d, vec![entry("Rays.mp4", b"video")], None);
        std::fs::create_dir_all(d.join("data/backgrounds")).unwrap();
        std::fs::write(d.join("data/backgrounds/Rays.mp4.part"), b"vid").unwrap();
        assert!(b.file("Rays.mp4").is_none());
        assert!(b.file("Rays.mp4.part").is_none());
        assert_eq!(b.list()[0]["here"], false);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn two_requests_for_one_video_make_one_download() {
        let d = temp_dir("bg-once");
        let body = vec![7u8; 200_000];
        let hits = Arc::new(AtomicUsize::new(0));
        let url = serve(body.clone(), hits.clone(), 200).await;
        let b = make(&d, vec![entry("Rays.mp4", &body)], Some(url));
        assert!(b.request("Rays.mp4", true));
        assert!(b.request("Rays.mp4", false));
        assert!(b.request("Rays.mp4", true));
        settled(&b).await;
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert_eq!(std::fs::read(b.file("Rays.mp4").unwrap()).unwrap(), body);
        assert!(!d.join("data/backgrounds/Rays.mp4.part").exists());
        assert!(!b.request("Rays.mp4", true), "nothing to fetch once it is here");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn downloads_run_one_at_a_time() {
        let d = temp_dir("bg-serial");
        let body = vec![1u8; 50_000];
        let hits = Arc::new(AtomicUsize::new(0));
        let url = serve(body.clone(), hits.clone(), 150).await;
        let b = make(&d, vec![entry("A.mp4", &body), entry("B.mp4", &body), entry("C.mp4", &body)], Some(url));
        assert_eq!(b.request_all(), 3);
        tokio::time::sleep(Duration::from_millis(60)).await;
        assert_eq!(hits.load(Ordering::SeqCst), 1, "the others wait");
        assert_eq!(b.list().iter().filter(|i| i["downloading"] == true).count(), 3);
        settled(&b).await;
        assert!(b.list().iter().all(|i| i["here"] == true));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn a_wrong_file_is_refused_and_leaves_nothing_behind() {
        let d = temp_dir("bg-bad");
        let hits = Arc::new(AtomicUsize::new(0));
        let url = serve(b"not the video".to_vec(), hits, 0).await;
        let b = make(&d, vec![entry("Rays.mp4", b"the video")], Some(url));
        b.request("Rays.mp4", true);
        settled(&b).await;
        assert!(b.file("Rays.mp4").is_none());
        assert!(!d.join("data/backgrounds/Rays.mp4.part").exists());
        assert!(b.list()[0]["error"].is_string());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_retired_background_shows_the_one_that_took_its_place() {
        let d = temp_dir("bg-retired");
        let b = make(&d, vec![entry("Arches.mp4", b"arches"), entry("Swell.mp4", b"swell")], None);
        assert!(b.missing("Rings.mp4") && b.entry("Rings.mp4").is_some());
        let data = d.join("data");
        std::fs::create_dir_all(data.join("backgrounds")).unwrap();
        std::fs::write(data.join("settings.json"), r#"{"src":"/api/media/folders/kairo/file/Rings.mp4"}"#).unwrap();
        assert_eq!(b.used_in(&data), ["Arches.mp4"]);
        std::fs::write(data.join("backgrounds/Arches.mp4"), b"arches").unwrap();
        assert!(b.file("Rings.mp4").unwrap().ends_with("Arches.mp4"));
        assert!(!b.list().iter().any(|v| v["name"] == "Rings.mp4"));
        for (old, now) in RETIRED {
            assert!(bundled_catalog().iter().any(|e| e.name == now) && !bundled_catalog().iter().any(|e| e.name == old));
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_launch_scan_finds_the_names_saved_data_uses() {
        let d = temp_dir("bg-scan");
        let b = make(&d, vec![entry("Rays.mp4", b"1"), entry("Silk.mp4", b"2"), entry("Wall.mp4", b"3")], None);
        let data = d.join("data");
        std::fs::create_dir_all(data.join("segments")).unwrap();
        std::fs::write(data.join("settings.json"), r#"{"screenStyles":{"a":{"background":{"kind":"file","src":"/api/media/folders/kairo/file/Rays.mp4"}}}}"#).unwrap();
        std::fs::write(data.join("segments/segments.json"), r#"[{"src":"/api/media/folders/kairo/file/Silk.mp4?x=1"},{"src":"/api/media/folders/kairo/file/Gone.mp4"}]"#).unwrap();
        std::fs::write(data.join("notes.txt"), "/api/media/folders/kairo/file/Wall.mp4").unwrap();
        assert_eq!(b.used_in(&data), ["Rays.mp4", "Silk.mp4"]);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn the_launch_fetch_takes_only_what_saved_data_uses_and_tries_again_when_offline() {
        let d = temp_dir("bg-launch");
        let body = vec![3u8; 20_000];
        let data = d.join("data");
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("playlists.json"), r#"[{"bg":"/api/media/folders/kairo/file/Rays.mp4"}]"#).unwrap();
        // Nothing listens at first: the try fails quietly.
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        drop(l);
        let b = make(&d, vec![entry("Rays.mp4", &body), entry("Silk.mp4", &body)], Some(format!("http://127.0.0.1:{port}")));
        let (b2, data2) = (b.clone(), data.clone());
        let task = tokio::spawn(async move { b2.fetch_used(&data2, &[Duration::from_millis(100); 3]).await });
        tokio::time::sleep(Duration::from_millis(300)).await;
        let hits = Arc::new(AtomicUsize::new(0));
        let app = axum::Router::new().route("/{name}", axum::routing::get({ let (body, hits) = (body.clone(), hits.clone()); move || { let (body, hits) = (body.clone(), hits.clone()); async move { hits.fetch_add(1, Ordering::SeqCst); body } } }));
        let l = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap();
        tokio::spawn(async move { axum::serve(l, app).await.ok() });
        tokio::time::timeout(Duration::from_secs(60), task).await.expect("the launch fetch ends").unwrap();
        assert!(b.file("Rays.mp4").is_some());
        assert!(b.file("Silk.mp4").is_none(), "one nothing uses is left alone");
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        let _ = std::fs::remove_dir_all(&d);
    }
}
