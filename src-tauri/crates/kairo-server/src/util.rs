//! Small helpers that were copied between the route files, media, overlays, settings and the
//! importers: poison-tolerant locks, the clock, random ids, percent-encoding, upload bodies and
//! the one way an upload is written to disk (`save_new`) and the one way a store's file is
//! saved and read back (`write_atomic`, `read_store`), always off the async runtime.

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use axum::{http::StatusCode, response::{IntoResponse, Response}, Json};
use serde_json::{json, Value};

/// The lock, even if a thread panicked while holding it: the data is plain state a later
/// request can still use, and one panic must not take every request after it down.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Puts this thread, and the threads it starts from now on, below live speech (macOS QoS): the
/// meaning models ran 4 threads each in bursts of 250% CPU while the speech worker needed 150%
/// (live, 2026-10-26). Until the guard drops, so a pooled thread goes back to what it was.
pub fn below_speech() -> BelowSpeech {
    #[cfg(target_os = "macos")]
    unsafe {
        libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_UTILITY, 0);
    }
    BelowSpeech
}

pub struct BelowSpeech;

impl Drop for BelowSpeech {
    fn drop(&mut self) {
        #[cfg(target_os = "macos")]
        unsafe {
            libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_DEFAULT, 0);
        }
    }
}

/// The user's home folder (`HOME`, or `USERPROFILE` on Windows).
pub fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from)
}

/// Milliseconds since the Unix epoch.
pub fn epoch_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// `n` random bytes as lower-case hex.
pub fn random_hex(n: usize) -> String {
    let mut b = vec![0u8; n];
    getrandom::fill(&mut b).ok();
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// "prefix-<ms>-<hex>": unique enough to name a thing made now.
pub fn uid(prefix: &str, random_bytes: usize) -> String {
    format!("{prefix}-{}-{}", epoch_ms(), random_hex(random_bytes))
}

/// A random version-4 UUID, as text.
pub fn uuid_v4() -> String {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).expect("os randomness");
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

/// Percent-encodes everything but letters, digits and `-_.~` — and the bytes in `keep`.
pub fn urlencode_keeping(s: &str, keep: &[u8]) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ if keep.contains(&b) => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

pub fn urlencode(s: &str) -> String {
    urlencode_keeping(s, b"")
}

// ── Request and response shapes ─────────────────────────────────────────────

/// The JSON body, or `{}` when there was none.
pub fn body_or_empty(b: Option<Json<Value>>) -> Value {
    b.map(|Json(v)| v).unwrap_or_else(|| json!({}))
}

/// The one shape every error answer has: `{ "error": "<snake_case_code>", "message": "<a
/// sentence an operator can read>" }`, with the status. The page shows `message` and may branch
/// on `error`.
pub fn error(status: StatusCode, code: &str, message: impl std::fmt::Display) -> Response {
    error_with(status, code, message, json!({}))
}

/// [`error`] with more fields beside the two, e.g. `{ "revision": 7 }` on a stale save.
pub fn error_with(status: StatusCode, code: &str, message: impl std::fmt::Display, extra: Value) -> Response {
    let mut body = json!({ "error": code, "message": message.to_string() });
    if let (Some(b), Value::Object(more)) = (body.as_object_mut(), extra) {
        b.extend(more);
    }
    (status, Json(body)).into_response()
}

pub fn bad_request(msg: impl std::fmt::Display) -> Response {
    error(StatusCode::BAD_REQUEST, "bad_request", msg)
}
pub fn not_found(msg: impl std::fmt::Display) -> Response {
    error(StatusCode::NOT_FOUND, "not_found", msg)
}
/// Something on this computer failed (a disk write, a worker thread): 500 with the reason.
pub fn internal(msg: impl std::fmt::Display) -> Response {
    error(StatusCode::INTERNAL_SERVER_ERROR, "internal", msg)
}

pub fn decode_b64(s: &str) -> Option<Vec<u8>> {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.decode(s).ok()
}

/// The last `max` bytes of `s` at most, never cutting a letter in half.
pub fn tail(s: &str, max: usize) -> &str {
    let mut at = s.len().saturating_sub(max);
    while !s.is_char_boundary(at) {
        at += 1;
    }
    &s[at..]
}

/// The lines a program prints, to its end. Bytes that aren't UTF-8 (a camera or file name on
/// Windows) are replaced: `BufRead::lines` gives an error there, and reading stopped.
pub fn printed_lines(out: impl std::io::Read) -> impl Iterator<Item = String> {
    use std::io::BufRead as _;
    std::io::BufReader::new(out).split(b'\n').map_while(Result::ok).map(|l| String::from_utf8_lossy(&l).trim_end_matches('\r').to_string())
}

/// Starts a program nobody waits for, and collects it when it ends (macOS and Linux keep an ended one listed until then).
pub fn start_and_forget(cmd: &mut std::process::Command) -> std::io::Result<()> {
    let mut child = cmd.spawn()?;
    std::thread::spawn(move || child.wait());
    Ok(())
}

/// Runs file or CPU work on the blocking pool so it never stalls the async runtime. A panic
/// in `f` comes back as an error, not a crash of the request task.
pub async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(f).await.map_err(|e| e.to_string())
}

// ── Files ───────────────────────────────────────────────────────────────────

/// The command that shows `path` in Finder / Explorer: a file selected in its folder, a folder
/// opened. Elsewhere, the folder (a file's own folder) in the desktop's file manager.
pub fn reveal_command(path: &Path) -> crate::proc::Command {
    let folder = path.is_dir();
    #[cfg(target_os = "macos")]
    {
        let mut c = crate::proc::Command::new("open");
        if !folder {
            c.arg("-R");
        }
        c.arg(path);
        c
    }
    #[cfg(windows)]
    {
        let mut c = crate::proc::Command::new("explorer");
        if folder {
            c.arg(path);
        } else {
            // Explorer only reads `/select,"<path>"` as written, not the whole argument quoted the way .arg() would.
            use std::os::windows::process::CommandExt;
            c.raw_arg(format!("/select,\"{}\"", path.display()));
        }
        c
    }
    #[cfg(all(not(target_os = "macos"), not(windows)))]
    {
        let mut c = crate::proc::Command::new("xdg-open");
        c.arg(if folder { path } else { path.parent().unwrap_or(path) });
        c
    }
}

/// Shows `path` in the file manager ([`reveal_command`]): `{ ok: true }`, or `500 open_failed`
/// naming `what` ("file", "folder") when the file manager couldn't be started.
pub fn reveal(path: &Path, what: &str) -> Response {
    match start_and_forget(&mut reveal_command(path)) {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(e) => error(StatusCode::INTERNAL_SERVER_ERROR, "open_failed", format!("The {what} couldn't be shown ({e})")),
    }
}

/// A file name safe on every system: no separators or control characters, at most 80 characters.
pub fn safe_file_name(t: &str) -> String {
    let s: String = t.chars().map(|c| if "\\/:*?\"<>|".contains(c) || c.is_control() { ' ' } else { c }).collect();
    s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(80).collect()
}

/// `name` in `dir`, numbered if it's taken: "x (2).txt".
pub fn numbered_path(dir: &Path, name: &str) -> std::path::PathBuf {
    let p = Path::new(name);
    let (stem, ext) = (p.file_stem().and_then(|s| s.to_str()).unwrap_or("file"), p.extension().and_then(|e| e.to_str()));
    let with = |n: Option<u32>| {
        let base = match n { Some(n) => format!("{stem} ({n})"), None => stem.to_string() };
        dir.join(match ext { Some(e) => format!("{base}.{e}"), None => base })
    };
    let mut c = with(None);
    let mut i = 2;
    while c.exists() {
        c = with(Some(i));
        i += 1;
    }
    c
}

/// `path` with `suffix` added to its file name: "songs.json" → "songs.json.bak".
fn beside(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(suffix);
    path.with_file_name(name)
}

/// The copy of a store's file kept from the save before the last one.
pub fn backup_of(path: &Path) -> PathBuf {
    beside(path, ".bak")
}

/// Saves a store's file so a crash, a full disk or a power cut mid-save never loses it: the new
/// contents go to a temporary file in the same folder and are flushed to disk, the current file
/// becomes `<name>.bak`, and the new one is renamed into place. Between the two renames only the
/// backup exists, and [`read_store`] reads it. Blocking.
pub fn write_atomic(path: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write as _;
    let dir = path.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir)?;
    let tmp = beside(path, &format!(".tmp-{}", random_hex(4)));
    let written = std::fs::File::create(&tmp).and_then(|mut f| {
        f.write_all(data)?;
        f.sync_all()
    });
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    let bak = backup_of(path);
    if path.is_file() {
        if let Err(e) = std::fs::rename(path, &bak) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
    }
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        let _ = std::fs::rename(&bak, path);
        return Err(e);
    }
    // The renames themselves reach the disk with the folder.
    #[cfg(unix)]
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

/// Reads a store's file with `parse`. A file that can't be read or parsed is never taken as
/// empty: the backup from the save before ([`write_atomic`]) is read instead, and the damaged
/// file is moved aside as `<name>.damaged-<ms>` so the next save can't replace it, or the
/// backup, with less. `None` only when there is neither file, or neither parses (then the
/// damaged one is kept aside for recovery by hand). Blocking.
pub fn read_store<T>(path: &Path, parse: impl Fn(&[u8]) -> Option<T>) -> Option<T> {
    let main = match std::fs::read(path) {
        Ok(b) => match parse(&b) {
            Some(v) => return Some(v),
            None => true,
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        Err(_) => true,
    };
    if main {
        let keep = beside(path, &format!(".damaged-{}", epoch_ms()));
        let moved = std::fs::rename(path, &keep).is_ok();
        eprintln!("[Store] {} couldn't be read{}", path.display(), if moved { format!("; kept as {}", keep.display()) } else { String::new() });
    }
    let bak = backup_of(path);
    let restored = std::fs::read(&bak).ok().and_then(|b| parse(&b));
    match (&restored, main) {
        (Some(_), true) => eprintln!("[Store] {} read from its backup {}", path.display(), bak.display()),
        (Some(_), false) => eprintln!("[Store] {} was missing (a save cut short); read from {}", path.display(), bak.display()),
        (None, true) => eprintln!("[Store] no usable backup of {}: starting empty", path.display()),
        (None, false) => {}
    }
    restored
}

/// The bytes of a file being written in pieces: an upload's body as it arrives or is decoded.
pub type Fill<'a> = &'a mut dyn FnMut(&mut std::fs::File) -> std::io::Result<()>;

/// Writes an upload into `dir` as `name`, never over another file: if `name` is taken it becomes
/// "name (2).ext", and so on. The bytes go to a hidden temporary file in `dir` first and are
/// moved into place only when complete; a failure removes that temporary file and nothing else.
/// Returns the name it was saved as. Blocking.
pub fn save_new(dir: &Path, name: &str, fill: Fill<'_>) -> std::io::Result<String> {
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!(".kairo-upload-{}.part", random_hex(6)));
    let written = std::fs::File::create(&tmp).and_then(|mut f| fill(&mut f));
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    let placed = place_new(&tmp, dir, name);
    if placed.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    placed
}

/// Moves `tmp` to a free name in `dir`. A hard link fails if the name was taken in the meantime,
/// so two uploads of the same name can't replace each other; a drive without links (FAT, exFAT)
/// takes a plain rename into a name that was free just before.
fn place_new(tmp: &Path, dir: &Path, name: &str) -> std::io::Result<String> {
    for _ in 0..1000 {
        let dest = numbered_path(dir, name);
        let placed = match std::fs::hard_link(tmp, &dest) {
            Ok(()) => std::fs::remove_file(tmp).map(|()| true),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
            Err(_) if !dest.exists() => std::fs::rename(tmp, &dest).map(|()| true),
            Err(_) => Ok(false),
        };
        if placed? {
            return Ok(dest.file_name().and_then(|n| n.to_str()).unwrap_or(name).to_string());
        }
    }
    Err(std::io::Error::other("no free file name"))
}

/// A unique stored name for an upload: "<ms>-<hex>-<name>", `name` cut down to its last path part.
pub fn unique_name(name: &str) -> String {
    let base = Path::new(name).file_name().and_then(|n| n.to_str()).unwrap_or("file");
    format!("{}-{}-{base}", epoch_ms(), random_hex(4))
}

/// Decodes standard base64 into `out` a few megabytes at a time, so a big upload is never held
/// decoded in memory as well as encoded.
pub fn decode_b64_into(s: &str, out: &mut impl std::io::Write) -> std::io::Result<()> {
    use base64::Engine as _;
    const CHUNK: usize = 4 * 1024 * 1024; // a multiple of 4: only the last piece has padding
    let s = s.trim();
    let mut buf = Vec::with_capacity(CHUNK / 4 * 3);
    for piece in s.as_bytes().chunks(CHUNK) {
        buf.clear();
        base64::engine::general_purpose::STANDARD
            .decode_vec(piece, &mut buf)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        out.write_all(&buf)?;
    }
    Ok(())
}

// ── Uploads ─────────────────────────────────────────────────────────────────

/// Largest upload sent as a raw body (`Content-Type: application/octet-stream`, `?filename=`).
/// It goes to disk as it arrives, so its size costs no memory.
pub const MAX_RAW_UPLOAD: u64 = 8 * 1024 * 1024 * 1024;

/// An upload's body, read with nothing decoded yet. Either `{ filename, dataBase64 }` as JSON
/// (held whole, capped by the route's body limit), or the file's own bytes with
/// `Content-Type: application/octet-stream` and `?filename=`, streamed to disk.
pub enum Incoming {
    Json(bytes::Bytes),
    Raw { name: String, body: axum::body::Body, rt: tokio::runtime::Handle },
}

#[derive(serde::Deserialize)]
struct UploadJson<'a> {
    filename: String,
    #[serde(rename = "dataBase64", borrow)]
    data: std::borrow::Cow<'a, str>,
}

impl Incoming {
    pub async fn read(req: axum::extract::Request) -> Result<Incoming, Response> {
        use axum::extract::FromRequest as _;
        let raw = req.headers().get(axum::http::header::CONTENT_TYPE).and_then(|c| c.to_str().ok()).is_some_and(|c| c.starts_with("application/octet-stream"));
        if raw {
            let Some(name) = crate::query_param(req.uri().query().unwrap_or(""), "filename").filter(|n| !n.is_empty()) else {
                return Err(bad_request("filename required"));
            };
            return Ok(Incoming::Raw { name, body: req.into_body(), rt: tokio::runtime::Handle::current() });
        }
        bytes::Bytes::from_request(req, &()).await.map(Incoming::Json).map_err(IntoResponse::into_response)
    }

    /// Hands `save` the file's name and a [`Fill`] that writes its bytes. `None` when the body
    /// had no usable file (no name, no data). Blocking: call it inside `blocking`.
    pub fn save<T>(self, save: impl FnOnce(&str, Fill<'_>) -> T) -> Option<T> {
        match self {
            Incoming::Json(body) => {
                let u: UploadJson<'_> = serde_json::from_slice(&body).ok()?;
                Some(save(&u.filename, &mut |f| decode_b64_into(&u.data, f)))
            }
            Incoming::Raw { name, body, rt } => {
                let mut body = Some(body);
                Some(save(&name, &mut |f| {
                    use futures_util::StreamExt as _;
                    use std::io::Write as _;
                    let mut stream = body.take().ok_or_else(|| std::io::Error::other("body already read"))?.into_data_stream();
                    let mut total = 0u64;
                    rt.block_on(async {
                        while let Some(chunk) = stream.next().await {
                            let chunk = chunk.map_err(std::io::Error::other)?;
                            total += chunk.len() as u64;
                            if total > MAX_RAW_UPLOAD {
                                return Err(std::io::Error::other("file too large"));
                            }
                            f.write_all(&chunk)?;
                        }
                        Ok(())
                    })
                }))
            }
        }
    }
}

/// Helpers shared by the tests of every module.
#[cfg(test)]
pub(crate) mod test_util {
    /// A new, empty folder for one test: "kairo-<tag>-<pid>-<hex>" in the system's temp folder.
    pub fn temp_dir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("kairo-{tag}-{}-{}", std::process::id(), super::random_hex(3)));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// A whole server state over `dir` (settings, songs, media… all empty), for route tests.
    pub fn app(dir: &std::path::Path, ui_dir: std::path::PathBuf) -> crate::Shared {
        use std::sync::{Arc, OnceLock, RwLock};
        let cfg = crate::Config { port: 7777, token: "page-token".into(), db_dir: dir.join("db"), app_data_dir: dir.to_path_buf(), ui_dir, models_dir: dir.join("models") };
        let hub = Arc::new(crate::hub::Hub::new());
        let triggers = Arc::new(crate::library::Triggers::open(dir, hub.clone()));
        Arc::new(crate::App {
            settings: crate::settings::Settings::load(dir.join("settings.json")),
            songs: crate::library::Songs::open(dir),
            segments: crate::library::Segments::open(dir, triggers.clone()),
            triggers,
            media: crate::media::Media::open(dir, &cfg.ui_dir, hub.clone()),
            overlays: crate::overlays::Overlays::open(dir),
            video: crate::video::Video::open(dir, &cfg.ui_dir),
            obs: crate::obs::Obs::new(),
            video_control: Default::default(),
            links: crate::output_links::Links::open(dir),
            translator: Default::default(),
            meaning: RwLock::new(None),
            log: Default::default(),
            link: crate::link::Link::open(dir, 0),
            hub,
            bible: OnceLock::new(),
            detector: OnceLock::new(),
            presentation: Arc::new(RwLock::new(Default::default())),
            audio: tokio::sync::Mutex::new(None),
            listening: tokio::sync::Mutex::new(None),
            capture: std::sync::Mutex::new(None),
            capture_preview: std::sync::Mutex::new(None),
            keep_awake: std::sync::Mutex::new(None),
            cfg,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::test_util::temp_dir as temp;
    use super::*;

    fn put(data: &'static [u8]) -> impl FnMut(&mut std::fs::File) -> std::io::Result<()> {
        move |f| std::io::Write::write_all(f, data)
    }

    /// A file is shown selected in its folder; a folder is opened. Only the command is built here:
    /// starting it would open a window.
    #[test]
    fn reveal_selects_a_file_and_opens_a_folder() {
        let d = temp("reveal");
        let f = d.join("deck.pptx");
        std::fs::write(&f, b"x").unwrap();
        let args = |p: &Path| reveal_command(p).get_args().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>();
        let (file, folder) = (args(&f), args(&d));
        #[cfg(target_os = "macos")]
        {
            assert_eq!(file, ["-R".to_string(), f.display().to_string()]);
            assert_eq!(folder, [d.display().to_string()]);
        }
        #[cfg(windows)]
        {
            assert_eq!(file, [format!("/select,{}", f.display())]);
            assert_eq!(folder, [d.display().to_string()]);
        }
        #[cfg(all(not(target_os = "macos"), not(windows)))]
        {
            assert_eq!(file, [d.display().to_string()]);
            assert_eq!(folder, [d.display().to_string()]);
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn save_new_never_overwrites_and_keeps_only_the_file_name() {
        let d = temp("save");
        std::fs::write(d.join("x.png"), b"theirs").unwrap();
        let a = save_new(&d, "x.png", &mut put(b"one")).unwrap();
        let b = save_new(&d, "x.png", &mut put(b"two")).unwrap();
        assert_eq!((a.as_str(), b.as_str()), ("x (2).png", "x (3).png"));
        assert_eq!(std::fs::read(d.join("x.png")).unwrap(), b"theirs", "the file already there is untouched");
        assert_eq!(std::fs::read(d.join(&b)).unwrap(), b"two");
        let u = unique_name("../../etc/x.png");
        assert!(u.ends_with("-x.png") && !u.contains('/'));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_failed_upload_removes_only_its_own_temporary_file() {
        let d = temp("fail");
        std::fs::write(d.join("x.png"), b"theirs").unwrap();
        let r = save_new(&d, "x.png", &mut |f| {
            std::io::Write::write_all(f, b"half")?;
            Err(std::io::Error::other("connection dropped"))
        });
        assert!(r.is_err());
        let left: Vec<String> = std::fs::read_dir(&d).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(left, vec!["x.png".to_string()]);
        assert_eq!(std::fs::read(d.join("x.png")).unwrap(), b"theirs");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn base64_is_decoded_in_pieces_to_the_same_bytes() {
        use base64::Engine as _;
        let data: Vec<u8> = (0..10_000_000u32).map(|i| (i * 7 % 251) as u8).collect();
        let text = base64::engine::general_purpose::STANDARD.encode(&data);
        let mut out = Vec::new();
        decode_b64_into(&text, &mut out).unwrap();
        assert!(out == data);
        assert!(decode_b64_into("!!", &mut Vec::new()).is_err());
    }

    #[test]
    fn a_tail_never_cuts_a_letter() {
        assert_eq!(tail("abc", 10), "abc");
        assert_eq!(tail("abc", 2), "bc");
        // é is two bytes and 日 three: every cut gives whole letters, no longer than asked.
        let s = "é日é日é";
        for n in 0..=s.len() + 2 {
            assert!(tail(s, n).len() <= n && s.ends_with(tail(s, n)));
        }
    }

    #[test]
    fn printed_lines_go_on_past_bytes_that_are_not_utf8() {
        let got: Vec<String> = printed_lines(&b"one\r\nCam\xe9ra\nthree"[..]).collect();
        assert_eq!(got, ["one", "Cam\u{fffd}ra", "three"]);
    }

    #[test]
    fn write_atomic_keeps_the_previous_file_as_a_backup() {
        let d = temp("atomic");
        let p = d.join("songs.json");
        write_atomic(&p, b"[1]").unwrap();
        assert!(!backup_of(&p).exists());
        write_atomic(&p, b"[2]").unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"[2]");
        assert_eq!(std::fs::read(backup_of(&p)).unwrap(), b"[1]");
        let names: Vec<String> = std::fs::read_dir(&d).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names.len(), 2, "no temporary file left: {names:?}");
        let _ = std::fs::remove_dir_all(&d);
    }

    fn list(b: &[u8]) -> Option<Vec<Value>> {
        serde_json::from_slice::<Value>(b).ok()?.as_array().cloned()
    }

    #[test]
    fn a_damaged_file_is_read_from_its_backup_and_kept_aside() {
        let d = temp("damaged");
        let p = d.join("songs.json");
        write_atomic(&p, br#"[{"title":"A"}]"#).unwrap();
        write_atomic(&p, br#"[{"title":"A"},{"title":"B"}]"#).unwrap();
        // A crash mid-save left half a file.
        std::fs::write(&p, br#"[{"title":"A"},{"ti"#).unwrap();
        let got = read_store(&p, list).unwrap();
        assert_eq!(got.len(), 1, "the backup, not an empty list");
        assert!(!p.exists(), "the damaged file is moved aside, so a save can't turn the backup into it");
        let kept = std::fs::read_dir(&d).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("songs.json.damaged-"));
        assert!(kept);
        // The next save keeps the good backup.
        write_atomic(&p, br#"[{"title":"A"},{"title":"C"}]"#).unwrap();
        assert_eq!(read_store(&backup_of(&p), list).unwrap().len(), 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_save_cut_between_its_renames_reads_the_backup() {
        let d = temp("between");
        let p = d.join("folders.json");
        std::fs::write(backup_of(&p), b"[1,2]").unwrap();
        assert_eq!(read_store(&p, list).unwrap().len(), 2);
        assert!(read_store(&d.join("none.json"), list).is_none(), "nothing saved yet");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn numbered_path_counts_up() {
        let d = temp("num");
        assert_eq!(numbered_path(&d, "a.txt"), d.join("a.txt"));
        std::fs::write(d.join("a.txt"), "").unwrap();
        assert_eq!(numbered_path(&d, "a.txt"), d.join("a (2).txt"));
        std::fs::write(d.join("a (2).txt"), "").unwrap();
        assert_eq!(numbered_path(&d, "a.txt"), d.join("a (3).txt"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn urlencode_matches_what_the_three_copies_did() {
        assert_eq!(urlencode("a b/é.mp4"), "a%20b%2F%C3%A9.mp4");
        assert_eq!(urlencode_keeping("it's (1)!", b"!*'()"), "it's%20(1)!");
    }

    #[test]
    fn uuid_v4_has_the_version_and_variant_bits() {
        let u = uuid_v4();
        assert_eq!(u.len(), 36);
        assert_eq!(&u[14..15], "4");
        assert!("89ab".contains(&u[19..20]));
    }

    async fn body(r: Response) -> (StatusCode, Value) {
        let status = r.status();
        let bytes = axum::body::to_bytes(r.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    #[tokio::test]
    async fn every_error_has_a_code_and_a_message() {
        let (status, v) = body(error(StatusCode::CONFLICT, "in_progress", "That download is already running.")).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(v, json!({ "error": "in_progress", "message": "That download is already running." }));
        assert_eq!(body(bad_request("lang required")).await, (StatusCode::BAD_REQUEST, json!({ "error": "bad_request", "message": "lang required" })));
        assert_eq!(body(not_found("No such song")).await, (StatusCode::NOT_FOUND, json!({ "error": "not_found", "message": "No such song" })));
        assert_eq!(body(internal("disk full")).await.1["error"], "internal");
        let (status, v) = body(error_with(StatusCode::CONFLICT, "stale", "Newer saved.", json!({ "revision": 7 }))).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(v, json!({ "error": "stale", "message": "Newer saved.", "revision": 7 }));
    }

    #[test]
    fn safe_file_name_drops_separators() {
        assert_eq!(safe_file_name("a/b:c  d"), "a b c d");
    }
}
