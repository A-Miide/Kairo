//! Playing any common video. The app's web view decodes MP4 (H.264/AAC) and
//! little else, so a file in another container or codec is converted once, with
//! the ffmpeg that ships inside the app, to a standard MP4 kept in a cache
//! folder. The original is never touched, and the converted copy is reused
//! until the original changes.
//!
//! The same converter makes lighter copies of a video that is bigger than it is shown: a small one for the
//! previews inside the app, and one the size of the screen for an output ([`Copy`]). Every screen and preview
//! decodes its own video, so one 4K file on a few of them is a lot of work for nothing.

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use crate::proc::Command;
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// Containers a web view doesn't play, converted without trying first.
const CONVERT_ALWAYS: &[&str] = &[
    "mkv", "avi", "wmv", "asf", "flv", "f4v", "mpg", "mpeg", "ts", "mts", "m2ts", "3gp", "3g2", "ogv", "vob", "mxf",
    "divx", "rm", "rmvb",
];

/// Encoders that make something every web view plays, best first: H.264, else VP9
/// (what a Linux build without an H.264 encoder falls back to) — both in an MP4.
const ENCODERS: &[&str] = &[
    "libx264", "h264_videotoolbox", "h264_mf", "libopenh264", "h264_nvenc", "h264_qsv", "h264_amf", "libvpx-vp9",
];

pub fn needs_conversion(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| CONVERT_ALWAYS.contains(&e.to_ascii_lowercase().as_str()))
}

/// Which copy of a video is wanted.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Copy {
    /// One that plays at all, for a file the web view can't read.
    Play,
    /// A small silent one, for previews inside the app.
    Preview,
    /// One no longer than this on its longest side, for an output that has no more pixels than that.
    Screen(u32),
}

/// The sizes a copy for an output comes in, so screens of about the same size share one.
const SCREEN_SIDES: [u32; 2] = [1920, 3840];
const PREVIEW_SIDE: u32 = 640;
/// The converted copies may take this much disk in all; past it the ones not used for longest go.
const CACHE_LIMIT: u64 = 12_000_000_000;
/// No lighter copy is made with less than this free (GB): the original plays instead.
const DISK_LEFT_GB: f64 = 1.5;

impl Copy {
    /// The copy for an output `px` long: the smallest size that covers it.
    pub fn for_screen(px: u32) -> Self {
        Copy::Screen(SCREEN_SIDES.into_iter().find(|s| *s >= px).unwrap_or(SCREEN_SIDES[1]))
    }
    fn side(self) -> u32 {
        match self {
            Copy::Play => 1920,
            Copy::Preview => PREVIEW_SIDE,
            Copy::Screen(side) => side,
        }
    }
    /// Worth making from a video whose longest side is `long`: one only a little bigger is played as it is.
    fn worth(self, long: u32) -> bool {
        self == Copy::Play || long * 2 > self.side() * 3
    }
    fn key(self, source: &str) -> String {
        match self {
            Copy::Play => source.to_string(),
            _ => Sha256::digest(format!("{source}/{}/{}", self == Copy::Preview, self.side())).iter().take(12).map(|b| format!("{b:02x}")).collect(),
        }
    }
}

#[derive(Clone)]
enum Job {
    Running(u8),
    Failed(String),
}

pub struct Video {
    cache: PathBuf,
    ffmpeg: Option<PathBuf>,
    encoder: OnceLock<Option<&'static str>>,
    light_encoder: OnceLock<Option<&'static str>>,
    /// Set to an encoder name to use that one (for testing).
    forced_encoder: Option<String>,
    jobs: Mutex<HashMap<String, Job>>,
    /// The longest side of each video asked about, by its key (0: it could not be read).
    sides: Mutex<HashMap<String, u32>>,
    /// One conversion at a time: a folder of files all asking at once would otherwise start them all.
    gate: Mutex<()>,
    /// One poster frame is cut at a time.
    poster_gate: Mutex<()>,
}

/// Longest one poster frame may take: a damaged or network file must not hold the poster gate
/// (and every card waiting on it) for ever.
const POSTER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// Waits for `child`; past [`POSTER_TIMEOUT`] it is killed. True when it finished in time and succeeded.
fn finished_in_time(mut child: std::process::Child) -> bool {
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if start.elapsed() < POSTER_TIMEOUT => std::thread::sleep(std::time::Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

impl Video {
    /// The ffmpeg this copy of Kairo uses, if any.
    pub fn ffmpeg_path(&self) -> Option<&std::path::Path> {
        self.ffmpeg.as_deref()
    }

    /// One frame of `source`, `width` pixels wide (a multiple of 160, at most 1280), as a JPEG kept under `dir`:
    /// what a Media Bin card shows for a video, so no video element (and no decoder) sits behind each card.
    /// `None` without an ffmpeg, or when the file can't be read: the card then falls back to the video itself.
    pub fn poster(&self, dir: &Path, source: &Path, width: u32) -> Option<PathBuf> {
        let ff = self.ffmpeg.as_deref()?;
        let width = width.clamp(160, 1280).div_ceil(160) * 160;
        let out = dir.join(format!("poster-{}-{width}.jpg", Self::key(source)?));
        if out.is_file() {
            return Some(out);
        }
        std::fs::create_dir_all(dir).ok()?;
        // One at a time: a folder of videos opening at once would start an ffmpeg for each.
        let _one = self.poster_gate.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if out.is_file() {
            return Some(out);
        }
        let tmp = out.with_extension("jpg.tmp");
        let ok = Command::new(ff)
            .args(["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-ss", "1", "-i"]).arg(source)
            .args(["-frames:v", "1", "-an", "-sn", "-vf"]).arg(format!("scale={width}:-2"))
            .args(["-c:v", "mjpeg", "-q:v", "5", "-f", "image2"]).arg(&tmp)
            .stdout(Stdio::null()).stderr(Stdio::null()).spawn().is_ok_and(finished_in_time);
        // A clip shorter than a second has no frame there: the first frame, then.
        let ok = ok && tmp.is_file() || Command::new(ff)
            .args(["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-i"]).arg(source)
            .args(["-frames:v", "1", "-an", "-sn", "-vf"]).arg(format!("scale={width}:-2"))
            .args(["-c:v", "mjpeg", "-q:v", "5", "-f", "image2"]).arg(&tmp)
            .stdout(Stdio::null()).stderr(Stdio::null()).spawn().is_ok_and(finished_in_time);
        if !ok || !tmp.is_file() || std::fs::rename(&tmp, &out).is_err() {
            let _ = std::fs::remove_file(&tmp);
            return None;
        }
        Some(out)
    }

    /// `ui_dir` is the app's `src` folder; the bundled ffmpeg sits beside it in `bin`.
    pub fn open(app_data_dir: &Path, ui_dir: &Path) -> Arc<Self> {
        let cache = app_data_dir.join("media-cache");
        let _ = std::fs::create_dir_all(&cache);
        Arc::new(Self {
            cache,
            ffmpeg: find_ffmpeg(ui_dir),
            encoder: OnceLock::new(),
            light_encoder: OnceLock::new(),
            forced_encoder: std::env::var("KAIRO_VIDEO_ENCODER").ok().filter(|e| !e.is_empty()), jobs: Mutex::new(HashMap::new()), sides: Mutex::new(HashMap::new()), gate: Mutex::new(()), poster_gate: Mutex::new(()) })
    }

    /// The cache key for a file: changes when the file does.
    pub fn key(path: &Path) -> Option<String> {
        let meta = std::fs::metadata(path).ok()?;
        let mtime = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis();
        let mut h = Sha256::new();
        h.update(path.to_string_lossy().as_bytes());
        h.update(meta.len().to_le_bytes());
        h.update(mtime.to_le_bytes());
        Some(h.finalize().iter().take(12).map(|b| format!("{b:02x}")).collect())
    }

    /// The converted copy, if there is one, and which kind it is.
    pub fn prepared(&self, key: &str) -> Option<(PathBuf, &'static str)> {
        ["mp4", "webm"].into_iter().map(|e| (self.cache.join(format!("{key}.{e}")), e)).find(|(p, _)| p.is_file())
    }

    pub fn prepared_url(key: &str, ext: &str) -> String {
        format!("/api/media/prepared/{key}.{ext}")
    }

    /// The longest side of a video in pixels, read once with ffmpeg.
    fn long_side(&self, src: &Path) -> Option<u32> {
        let key = Self::key(src)?;
        if let Some(n) = crate::util::lock(&self.sides).get(&key) {
            return (*n > 0).then_some(*n);
        }
        let out = Command::new(self.ffmpeg.as_deref()?).args(["-hide_banner", "-nostdin", "-i"]).arg(src).stdin(Stdio::null()).output().ok()?;
        let side = frame_size(&String::from_utf8_lossy(&out.stderr)).map(|(w, h)| w.max(h));
        crate::util::lock(&self.sides).insert(key, side.unwrap_or(0));
        side
    }

    /// Where a copy stands: ready (with its address), converting, failed, not needed (`native`: the original is
    /// right as it is), or not possible here (no ffmpeg).
    pub fn status(&self, src: &Path, copy: Copy) -> Value {
        let Some(source) = Self::key(src) else { return json!({ "state": "failed", "error": "The file can't be read." }) };
        let key = copy.key(&source);
        if let Some((file, ext)) = self.prepared(&key) {
            // Its date says when it was last asked for (see `make_room`).
            let _ = std::fs::File::options().append(true).open(file).and_then(|f| f.set_modified(std::time::SystemTime::now()));
            return json!({ "state": "ready", "url": Self::prepared_url(&key, ext) });
        }
        match crate::util::lock(&self.jobs).get(&key) {
            Some(Job::Running(p)) => return json!({ "state": "converting", "progress": p }),
            Some(Job::Failed(e)) => return json!({ "state": "failed", "error": e }),
            None if self.ffmpeg.is_none() => return json!({ "state": "unavailable" }),
            None => {}
        }
        match self.long_side(src) {
            _ if copy == Copy::Play => json!({ "state": "idle" }),
            Some(long) if copy.worth(long) => json!({ "state": "idle" }),
            _ => json!({ "state": "native" }),
        }
    }

    /// Starts making a copy (if it isn't already, and isn't done) and returns the status.
    pub fn start(self: &Arc<Self>, src: PathBuf, copy: Copy) -> Value {
        let st = self.status(&src, copy);
        if st["state"] != "idle" {
            return st;
        }
        let Some(key) = Self::key(&src).map(|k| copy.key(&k)) else { return st };
        if copy != Copy::Play && crate::offline::free_disk_gb(&self.cache).is_some_and(|gb| gb < DISK_LEFT_GB) {
            return json!({ "state": "native" });
        }
        crate::util::lock(&self.jobs).insert(key.clone(), Job::Running(0));
        let me = self.clone();
        std::thread::spawn(move || {
            let result = me.convert(&src, &key, copy);
            let mut jobs = crate::util::lock(&me.jobs);
            match result {
                Ok(()) => { jobs.remove(&key); }
                Err(e) => { jobs.insert(key, Job::Failed(e)); }
            }
        });
        json!({ "state": "converting", "progress": 0 })
    }

    /// A copy made already that is bigger than the one wanted: far quicker to read than an 8K original.
    fn bigger_copy(&self, src: &Path, copy: Copy) -> Option<PathBuf> {
        let source = Self::key(src)?;
        SCREEN_SIDES.into_iter().filter(|side| copy != Copy::Play && *side > copy.side())
            .find_map(|side| self.prepared(&Copy::Screen(side).key(&source))).map(|(file, _)| file)
    }

    /// Takes away the copies not asked for lately until the folder is under its limit.
    fn make_room(&self) {
        let mut files: Vec<_> = std::fs::read_dir(&self.cache).into_iter().flatten().flatten()
            .filter_map(|e| { let m = e.metadata().ok()?; m.is_file().then(|| (m.modified().ok(), m.len(), e.path())) }).collect();
        files.sort();
        let mut total: u64 = files.iter().map(|f| f.1).sum();
        for (_, len, path) in files {
            if total <= CACHE_LIMIT { break; }
            if std::fs::remove_file(path).is_ok() { total -= len; }
        }
    }

    fn encoder(&self) -> Option<&'static str> {
        *self.encoder.get_or_init(|| {
            let ff = self.ffmpeg.as_ref()?;
            let out = Command::new(ff).args(["-hide_banner", "-encoders"]).output().ok()?;
            let listing = String::from_utf8_lossy(&out.stdout).to_string();
            let has = |name: &str| listing.lines().any(|l| l.split_whitespace().nth(1) == Some(name));
            if let Some(f) = self.forced_encoder.as_deref() {
                return ENCODERS.iter().copied().find(|n| *n == f && has(n));
            }
            ENCODERS.iter().copied().find(|name| has(name))
        })
    }
    /// For the lighter copies, the computer's own video engine first: they are made while Kairo is in use.
    fn light_encoder(&self) -> Option<&'static str> {
        *self.light_encoder.get_or_init(|| {
            if self.forced_encoder.is_some() { return self.encoder(); }
            let ff = self.ffmpeg.as_ref()?;
            let engine = if cfg!(target_os = "macos") { "h264_videotoolbox" } else { "h264_mf" };
            let ok = Command::new(ff).args(["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=s=640x360:d=0.2", "-c:v", engine, "-f", "null", "-"])
                .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success());
            if ok { Some(engine) } else { self.encoder() }
        })
    }

    fn set_progress(&self, key: &str, pct: u8) {
        if let Some(Job::Running(p)) = crate::util::lock(&self.jobs).get_mut(key) {
            *p = pct.min(99);
        }
    }

    fn convert(&self, src: &Path, key: &str, copy: Copy) -> Result<(), String> {
        let _turn = self.gate.lock().unwrap_or_else(|e| e.into_inner());
        let ff = self.ffmpeg.as_ref().ok_or("This copy of Kairo can't convert video.")?;
        self.make_room();
        let light = copy != Copy::Play;
        let enc = if light { self.light_encoder() } else { self.encoder() }.ok_or("No video encoder is available to convert this file.")?;
        let out = self.cache.join(format!("{key}.mp4"));
        let partial = self.cache.join(format!("{key}.partial.mp4"));
        let _ = std::fs::remove_file(&partial);

        let n = copy.side();
        let scale = format!("{}scale='if(gt(iw,ih),min({n},iw),-2)':'if(gt(iw,ih),-2,min({n},ih))',format=yuv420p", if copy == Copy::Preview { "fps='min(30,source_fps)'," } else { "" });
        // A lighter copy can wait: what is on the screens now comes first.
        let mut cmd = if light { Command::in_background(ff) } else { Command::new(ff) };
        // Decoded on the computer's video engine where there is one (the CPU otherwise).
        let from = self.bigger_copy(src, copy);
        cmd.args(["-hide_banner", "-nostdin", "-y", "-hwaccel", "auto", "-i"]).arg(from.as_deref().unwrap_or(src));
        cmd.args(["-map", "0:v:0"]);
        if copy == Copy::Preview { cmd.arg("-an"); } else { cmd.args(["-map", "0:a:0?"]); }
        cmd.args(["-sn", "-dn", "-vf", &scale, "-c:v", enc]);
        match enc {
            "libx264" => { cmd.args(["-preset", "veryfast", "-crf", "20"]); }
            "libvpx-vp9" => { cmd.args(["-b:v", "0", "-crf", "32", "-deadline", "realtime", "-cpu-used", "5", "-row-mt", "1"]); }
            _ => { cmd.args(["-b:v", match n { PREVIEW_SIDE => "1500k", 3840 => "30M", _ => "10M" }]); }
        }
        if copy != Copy::Preview { cmd.args(["-c:a", "aac", "-b:a", "160k"]); }
        cmd.args(["-movflags", "+faststart", "-progress", "pipe:1", "-nostats"]);
        cmd.arg(&partial).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| format!("Couldn't start the converter: {e}"))?;

        // Duration comes on stderr; progress on stdout. Read stderr on its own thread.
        let duration_us = Arc::new(Mutex::new(0u64));
        let tail = Arc::new(Mutex::new(String::new()));
        let stderr = child.stderr.take();
        let (d2, t2) = (duration_us.clone(), tail.clone());
        let reader = std::thread::spawn(move || {
            if let Some(e) = stderr {
                for line in BufReader::new(e).lines().map_while(Result::ok) {
                    if let Some(i) = line.find("Duration: ") {
                        if let Some(us) = parse_clock(&line[i + 10..]) {
                            let mut d = crate::util::lock(&d2);
                            if *d == 0 { *d = us; }
                        }
                    }
                    let mut t = crate::util::lock(&t2);
                    t.push_str(&line);
                    t.push('\n');
                    if t.len() > 4000 { let cut = t.len() - 3000; *t = t[cut..].to_string(); }
                }
            }
        });
        if let Some(o) = child.stdout.take() {
            for line in BufReader::new(o).lines().map_while(Result::ok) {
                if let Some(v) = line.strip_prefix("out_time_us=") {
                    let total = *crate::util::lock(&duration_us);
                    if let (Ok(done), true) = (v.trim().parse::<u64>(), total > 0) {
                        self.set_progress(key, ((done * 100) / total) as u8);
                    }
                }
            }
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        let _ = reader.join();
        if !status.success() || !partial.is_file() {
            let _ = std::fs::remove_file(&partial);
            let t = crate::util::lock(&tail);
            let last = t.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("conversion failed");
            return Err(format!("This video couldn't be converted ({last})."));
        }
        std::fs::rename(&partial, &out).map_err(|e| e.to_string())
    }
}

/// The size of the picture in what ffmpeg says of a file: "Stream #0:0: Video: hevc (Main), yuv420p, 3840x2160 [SAR…".
fn frame_size(text: &str) -> Option<(u32, u32)> {
    let line = text.lines().find(|l| l.contains("Video:"))?;
    line.split([' ', ',']).find_map(|w| {
        let (a, b) = w.split_once('x')?;
        let (a, b) = (a.parse().ok()?, b.parse().ok()?);
        (a >= 16 && b >= 16).then_some((a, b))
    })
}

/// "00:01:23.45" → microseconds.
fn parse_clock(s: &str) -> Option<u64> {
    let t = s.split(',').next()?.trim();
    let mut parts = t.split(':');
    let h: f64 = parts.next()?.parse().ok()?;
    let m: f64 = parts.next()?.parse().ok()?;
    let sec: f64 = parts.next()?.parse().ok()?;
    Some(((h * 3600.0 + m * 60.0 + sec) * 1_000_000.0) as u64)
}

/// The ffmpeg that ships inside the app, else one on the machine.
fn find_ffmpeg(ui_dir: &Path) -> Option<PathBuf> {
    let exe = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    if let Some(p) = std::env::var_os("KAIRO_FFMPEG").map(PathBuf::from).filter(|p| p.is_file()) {
        return Some(p);
    }
    // The app's resources: `src` (the UI) and `bin` sit side by side on every OS
    // (Contents/Resources on macOS, the install folder on Windows, /usr/lib/<app> on Linux).
    let mut candidates = Vec::new();
    if let Some(res) = ui_dir.parent() {
        candidates.push(res.join("bin").join(exe));
        // Running from the source tree (npm run dev): src-tauri/bin beside src.
        candidates.push(res.join("src-tauri").join("bin").join(exe));
    }
    if let Some(dir) = std::env::current_exe().ok().and_then(|me| me.parent().map(Path::to_path_buf)) {
        candidates.push(dir.join(exe));
        candidates.push(dir.join("bin").join(exe));
    }
    if let Some(p) = candidates.into_iter().find(|p| p.is_file()) {
        return Some(p);
    }
    // A copy on the machine is better than none.
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut dirs: Vec<PathBuf> = std::env::split_paths(&path).collect();
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].iter().map(PathBuf::from));
    dirs.into_iter().map(|d| d.join(exe)).find(|p| p.is_file())
}

#[cfg(test)]
mod tests {
    use super::{frame_size, Copy};

    #[test]
    fn reads_the_size_of_the_picture() {
        let says = "  Duration: 00:00:12.00, start: 0.000000\n  Stream #0:0[0x1](und): Video: hevc (Main) (hvc1 / 0x31637668), yuv420p(tv, progressive), 7680x4320 [SAR 1:1 DAR 16:9], 60000 kb/s, 30 fps\n  Stream #0:1: Audio: aac";
        assert_eq!(frame_size(says), Some((7680, 4320)));
        assert_eq!(frame_size("  Stream #0:0: Audio: mp3, 44100 Hz"), None);
    }

    #[test]
    fn a_lighter_copy_only_where_it_saves_something() {
        assert!(Copy::for_screen(1920) == Copy::Screen(1920) && Copy::for_screen(2560) == Copy::Screen(3840) && Copy::for_screen(9000) == Copy::Screen(3840));
        assert!(Copy::Screen(1920).worth(3840) && !Copy::Screen(1920).worth(1920) && !Copy::Screen(1920).worth(2560));
        assert!(Copy::Screen(3840).worth(7680) && !Copy::Screen(3840).worth(3840));
        assert!(Copy::Preview.worth(1920) && !Copy::Preview.worth(848));
    }

    #[test]
    fn each_copy_has_its_own_name() {
        let names = [Copy::Play, Copy::Preview, Copy::Screen(1920), Copy::Screen(3840)].map(|c| c.key("0123456789abcdef01234567"));
        assert_eq!(names.iter().collect::<std::collections::HashSet<_>>().len(), 4);
        assert!(names.iter().all(|n| n.len() == 24 && n.bytes().all(|b| b.is_ascii_hexdigit())));
    }
}
