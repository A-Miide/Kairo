//! A moving background under an NDI / Syphon / DeckLink output, at full
//! frame rate. Those outputs get the output's page as snapshots (capture.rs),
//! taken when it changes — fine for words, but a playing video would only
//! ever update as fast as a snapshot can be taken (~64 ms at 1080p).
//!
//! So when the page's background is a full-frame video, the page stops
//! drawing it (display.html, capture mode) and its snapshots carry only what
//! sits on top, with transparency. Here the bundled ffmpeg plays the video
//! file at the output's size and rate, and every frame the latest snapshot is
//! laid over it — blending old into new for a Fade — and handed to the
//! output's senders.
//!
//! On a computer with a usable GPU (docs/DIRECTOR_COMPOSITOR.md; `KAIRO_GPU_COMPOSITOR=0` turns
//! it off) the laying over happens on the GPU instead: ffmpeg hands over NV12 rather than converting to BGRA, the
//! snapshot is uploaded only when it changes, and the fade and the composite are drawn by
//! kairo-compositor. Without a usable GPU the CPU path below runs as before.

use std::io::Read;
use std::path::{Path, PathBuf};
use kairo_server::proc::Command;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::capture::{blend, Frame};
use kairo_compositor::{Canvas, Gpu, Layer, Rect, Source};

/// The GPU compositor, when it's switched on and there's a GPU to run it.
fn gpu() -> Option<Arc<Gpu>> {
    static GPU: std::sync::OnceLock<Option<Arc<Gpu>>> = std::sync::OnceLock::new();
    GPU.get_or_init(|| {
        // On unless KAIRO_GPU_COMPOSITOR=0 (the owner's call, 2026-10-31: the app is young enough
        // to make the change now). No usable GPU falls back to the CPU path.
        if std::env::var("KAIRO_GPU_COMPOSITOR").ok().as_deref() == Some("0") {
            return None;
        }
        match Gpu::new() {
            Ok(g) => {
                eprintln!("[Video] GPU compositor on {}", g.adapter);
                Some(g)
            }
            Err(e) => {
                eprintln!("[Video] GPU compositor unavailable ({e}); compositing on the CPU");
                None
            }
        }
    })
    .clone()
}

/// What's laid over the video: the latest snapshot, and the one before it
/// while a Fade runs.
#[derive(Default)]
struct Overlay {
    to: Option<Arc<Frame>>,
    from: Option<Arc<Frame>>,
    started: Option<Instant>,
    fade: Duration,
}

/// How a video background is played, as the page said it (display.html, capture mode).
#[derive(Clone, Debug, PartialEq, serde::Deserialize)]
#[serde(default)]
pub struct Play {
    /// `cover`, `contain` or `fill`.
    pub fit: String,
    /// The part of its canvas this output shows (x, y, width, height, each 0..1 of the canvas).
    pub part: Option<[f64; 4]>,
    pub speed: f64,
    /// Plays again from the start; off: it holds its last frame.
    pub repeat: bool,
    /// When it started, in ms since 1970: outputs sharing a canvas show the same moment of it.
    pub at: Option<f64>,
}

impl Default for Play {
    fn default() -> Self {
        Play { fit: "contain".into(), part: None, speed: 1.0, repeat: true, at: None }
    }
}

impl Play {
    /// ffmpeg's filters that fit the video to an output of `w`×`h`.
    fn filters(&self, w: u32, h: u32) -> String {
        if let Some([x, y, pw, ph]) = self.part.filter(|p| p.iter().all(|n| n.is_finite()) && p[2] > 0.0 && p[3] > 0.0) {
            // The whole canvas, in this output's pixels, is covered by the video; this output's
            // piece of it is cut from the source before scaling, so a wide canvas costs no more.
            let (pw, ph) = (pw.clamp(0.01, 1.0), ph.clamp(0.01, 1.0));
            let (fw, fh) = (w as f64 / pw, h as f64 / ph);
            let (left, top) = (x.clamp(0.0, 1.0 - pw) * fw, y.clamp(0.0, 1.0 - ph) * fh);
            let s = format!("max({fw:.3}/iw\\,{fh:.3}/ih)");
            return format!("crop=w={w}/{s}:h={h}/{s}:x=(iw-{fw:.3}/{s})/2+{left:.3}/{s}:y=(ih-{fh:.3}/{s})/2+{top:.3}/{s},scale={w}:{h},setsar=1");
        }
        match self.fit.as_str() {
            "fill" => format!("scale={w}:{h}"),
            "cover" => format!("scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h}"),
            _ => format!("scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=black"),
        }
    }
}

/// A mood's main, second and light colours, RGB 0..1.
pub type Colours = [[f32; 3]; 3];

/// The colours a video is drawn in, easing to new ones as the page's do (mood_colors.js EASE).
#[derive(Default)]
struct Tint {
    want: Option<Colours>,
    now: Option<Colours>,
    last: Option<Instant>,
}

impl Tint {
    fn step(&mut self) -> Option<Colours> {
        let dt = self.last.replace(Instant::now()).map_or(0.0, |l| l.elapsed().as_secs_f32()).min(0.1);
        self.now = match (self.now, self.want) {
            (Some(now), Some(want)) => {
                let k = 1.0 - (-dt / 1.5).exp();
                Some(std::array::from_fn(|i| std::array::from_fn(|j| {
                    let d = want[i][j] - now[i][j];
                    if d.abs() < 0.002 { want[i][j] } else { now[i][j] + d * k }
                })))
            }
            (_, want) => want,
        };
        self.now
    }
}

/// The CPU path's recolouring: the shader's three steps, from a table of 256 levels.
fn recolour(px: &mut [u8], c: &Colours) {
    let mix = |a: f32, b: f32, t: f32| a + (b - a) * t;
    let table: Vec<[u8; 3]> = (0..256).map(|i| {
        let l = i as f32 / 255.0;
        std::array::from_fn(|ch| {
            let ch = 2 - ch; // BGR
            let v = if l < 0.4 { mix(c[0][ch] * 0.08, c[0][ch], l / 0.4) }
                else if l < 0.72 { mix(c[0][ch], c[1][ch], (l - 0.4) / 0.32) }
                else { mix(c[1][ch], c[2][ch], (l - 0.72) / 0.28) };
            (v.clamp(0.0, 1.0) * 255.0).round() as u8
        })
    }).collect();
    for p in px.chunks_exact_mut(4) {
        let (b, g, r) = (p[0] as u32, p[1] as u32, p[2] as u32);
        // 0.3 luminance + 0.7 strongest channel, in 1/65536ths.
        let l = (r * 4180 + g * 14061 + b * 1419 + r.max(g).max(b) * 45876) >> 16;
        p[..3].copy_from_slice(&table[l.min(255) as usize]);
    }
}

pub struct VideoBg {
    /// The video file playing, to tell a new request for the same one apart.
    pub file: PathBuf,
    pub play: Play,
    tint: Arc<Mutex<Tint>>,
    stop: Arc<AtomicBool>,
    overlay: Arc<Mutex<Overlay>>,
    child: Arc<Mutex<Option<Child>>>,
    /// A camera's frames, held while this output shows it (camera.rs).
    _camera: Option<crate::camera::Held>,
}

impl VideoBg {
    /// Plays `file` at `width`×`height`, `fps` frames a second, as the page said (`play`) and in
    /// the mood's `colours` if it has any, and calls `push` with each finished frame.
    #[allow(clippy::too_many_arguments)]
    pub fn start(ffmpeg: &Path, file: PathBuf, play: Play, colours: Option<Colours>, width: u32, height: u32, fps: u32, push: impl Fn(Arc<Frame>) + Send + 'static) -> Result<VideoBg, String> {
        let (w, h) = (width as usize, height as usize);
        // NV12 needs even sides; every output size is.
        let gpu = gpu().filter(|_| width % 2 == 0 && height % 2 == 0);
        let frame_len = if gpu.is_some() { w * h * 3 / 2 } else { w * h * 4 };
        let pix = if gpu.is_some() { "nv12" } else { "bgra" };
        let scale = play.filters(width, height);
        let speed = if play.speed.is_finite() { play.speed.clamp(0.25, 4.0) } else { 1.0 };
        let mut input: Vec<String> = ["-nostdin", "-loglevel", "error", "-hwaccel", "auto"].map(String::from).to_vec();
        if (speed - 1.0).abs() < 0.01 { input.push("-re".into()) } else { input.extend(["-readrate".into(), format!("{speed:.2}")]) }
        if play.repeat { input.extend(["-stream_loop".into(), "-1".into()]) }
        // On a canvas: the moment the others show.
        if let Some(from) = play.at.filter(|_| play.repeat && play.part.is_some()).and_then(|at| in_step(ffmpeg, &file, at, speed)) {
            input.extend(["-ss".into(), format!("{from:.3}")]);
        }
        input.push("-i".into());
        let mut child = Command::new(ffmpeg)
            // Decoded on the computer's video engine where there is one (VideoToolbox on a Mac,
            // D3D11 on Windows), on the CPU otherwise.
            .args(&input)
            .arg(&file)
            .args(["-an", "-vf", &format!("{scale},format={pix}"), "-r", &fps.to_string(), "-f", "rawvideo", "pipe:1"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("couldn't start ffmpeg: {e}"))?;
        let mut out = child.stdout.take().ok_or("ffmpeg gave no output")?;
        let stop = Arc::new(AtomicBool::new(false));
        let overlay = Arc::new(Mutex::new(Overlay::default()));
        let tint = Arc::new(Mutex::new(Tint { want: colours, ..Default::default() }));
        // The newest decoded frame, and whether the mixer has used it yet.
        let latest: Arc<Mutex<(Vec<u8>, bool)>> = Arc::new(Mutex::new((vec![0u8; frame_len], false)));

        // Decoder: whole frames from ffmpeg into `latest`. The first one says
        // ffmpeg can do this at all (an older bundled ffmpeg can't).
        let (first_tx, first_rx) = std::sync::mpsc::sync_channel::<bool>(1);
        {
            let (stop, latest) = (stop.clone(), latest.clone());
            thread::spawn(move || {
                let mut buf = vec![0u8; frame_len];
                let mut first = Some(first_tx);
                while !stop.load(Ordering::Relaxed) {
                    if out.read_exact(&mut buf).is_err() {
                        if let Some(tx) = first.take() { let _ = tx.send(false); }
                        break;
                    }
                    if let Some(tx) = first.take() { let _ = tx.send(true); }
                    // Handed over by swapping buffers, not copying 8 MB a frame.
                    if let Ok(mut l) = latest.lock() {
                        std::mem::swap(&mut l.0, &mut buf);
                        l.1 = true;
                    }
                }
            });
        }

        if first_rx.recv_timeout(Duration::from_secs(3)) != Ok(true) {
            stop.store(true, Ordering::Relaxed);
            let _ = child.kill();
            let _ = child.wait();
            return Err("this copy of Kairo's ffmpeg can't play video backgrounds".into());
        }

        if let Some(gpu) = gpu {
            let (s, o, l, t) = (stop.clone(), overlay.clone(), latest.clone(), tint.clone());
            // ffmpeg already fitted the video to the canvas.
            let feed = move |gpu: &Gpu, video: &mut Option<Source>| -> bool {
                let Ok(mut l) = l.lock() else { return false };
                if !l.1 {
                    return false;
                }
                l.1 = false;
                let v = video.get_or_insert_with(|| Source::nv12(gpu, width, height));
                v.upload_nv12(gpu, &l.0).is_ok()
            };
            thread::spawn(move || mix_on_gpu(gpu, s, o, t, true, "fill".into(), feed, width, height, fps, push));
            return Ok(VideoBg { file, play, tint, stop, overlay, child: Arc::new(Mutex::new(Some(child))), _camera: None });
        }

        // Mixer: every frame, the video with the overlay on top.
        {
            let (stop, overlay, latest, tint) = (stop.clone(), overlay.clone(), latest.clone(), tint.clone());
            let period = Duration::from_secs_f64(1.0 / fps.max(1) as f64);
            thread::spawn(move || {
                let mut next = Instant::now();
                let mut mixed_over = vec![0u8; w * h * 4];
                // Finished frames are written into ones no sender holds any more, so a frame costs
                // no 8 MB allocation (and the page faults of fresh memory) once the pool is warm.
                let mut pool: Vec<Arc<Frame>> = Vec::new();
                let mut have_video = false;
                // Diagnostics: KAIRO_VIDEO_DUMP=<dir> saves one mixed frame a second as a PNG.
                let dump = std::env::var_os("KAIRO_VIDEO_DUMP").map(PathBuf::from);
                let (mut frames, mut last_dump) = (0u64, Instant::now());
                while !stop.load(Ordering::Relaxed) {
                    // A frame no sender still holds; a new one only while every pooled one is held.
                    let slot = pool.iter_mut().position(|f| Arc::get_mut(f).is_some()).unwrap_or_else(|| {
                        pool.push(Arc::new(Frame { width, height, bgra: vec![0u8; w * h * 4] }));
                        pool.len() - 1
                    });
                    let px = &mut Arc::get_mut(&mut pool[slot]).expect("unshared pooled frame").bgra;
                    if let Ok(mut l) = latest.lock() {
                        have_video |= l.1;
                        if have_video {
                            px.copy_from_slice(&l.0);
                            l.1 = false;
                        }
                    }
                    if have_video && overlay.lock().is_ok_and(|o| o.to.is_some()) {
                        if let Some(c) = tint.lock().ok().and_then(|mut t| t.step()) { recolour(px, &c); }
                        let ov = overlay.lock().ok().map(|o| (o.to.clone(), o.from.clone(), o.started, o.fade));
                        if let Some((Some(to), from, started, fade)) = ov {
                            let t = started.map_or(1.0, |s| s.elapsed().as_secs_f32() / fade.as_secs_f32().max(0.001));
                            match from {
                                Some(f) if t < 1.0 && f.bgra.len() == to.bgra.len() => {
                                    blend(&mut mixed_over, &f.bgra, &to.bgra, t);
                                    over(px, &mixed_over);
                                }
                                _ => over(px, &to.bgra),
                            }
                        }
                        frames += 1;
                        if let Some(dir) = dump.as_ref().filter(|_| last_dump.elapsed() >= Duration::from_secs(1)) {
                            last_dump = Instant::now();
                            let rgba: Vec<u8> = px.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0], p[3]]).collect();
                            if let Some(img) = image::RgbaImage::from_raw(width, height, rgba) {
                                let _ = img.save(dir.join(format!("mix-{frames:06}.png")));
                            }
                        }
                        push(pool[slot].clone());
                    }
                    // Past the pool's size, a frame goes once sent: its senders free it.
                    if pool.len() > POOL {
                        pool.swap_remove(slot);
                    }
                    next += period;
                    let now = Instant::now();
                    if next > now { thread::sleep(next - now) } else { next = now }
                }
            });
        }

        Ok(VideoBg { file, play, tint, stop, overlay, child: Arc::new(Mutex::new(Some(child))), _camera: None })
    }

    /// Shows the camera `label` (the shared capture, camera.rs) under the output's page, fitted as
    /// the page fitted it, at `fps`. GPU compositor only: without it the page keeps drawing the
    /// camera itself, as before.
    pub fn start_camera(hub: &Arc<crate::camera::Hub>, ffmpeg: &Path, label: &str, fit: &str, width: u32, height: u32, fps: u32, push: impl Fn(Arc<Frame>) + Send + 'static) -> Result<VideoBg, String> {
        let gpu = gpu().ok_or("the GPU compositor is off")?;
        let held = hub.hold(ffmpeg, label)?;
        let latest = held.latest.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let overlay = Arc::new(Mutex::new(Overlay::default()));
        let mut seen = 0u64;
        let feed = move |gpu: &Gpu, video: &mut Option<Source>| -> bool {
            let Ok(l) = latest.lock() else { return false };
            if l.seq == seen {
                return false;
            }
            seen = l.seq;
            if video.as_ref().is_none_or(|v| (v.width, v.height) != (l.width, l.height)) {
                *video = Some(Source::nv12(gpu, l.width, l.height));
            }
            video.as_ref().is_some_and(|v| v.upload_nv12(gpu, &l.nv12).is_ok())
        };
        let (s, o) = (stop.clone(), overlay.clone());
        let fit_mode = fit.to_string();
        let tint = Arc::new(Mutex::new(Tint::default()));
        let t = tint.clone();
        thread::spawn(move || mix_on_gpu(gpu, s, o, t, false, fit_mode, feed, width, height, fps, push));
        Ok(VideoBg { file: PathBuf::from(format!("camera:{label}")), play: Play { fit: fit.to_string(), ..Default::default() }, tint, stop, overlay, child: Arc::new(Mutex::new(None)), _camera: Some(held) })
    }

    /// False when this shows a camera that went away (its frames stopped): asking for the same
    /// camera again then reopens it instead of keeping the frozen picture.
    pub fn camera_alive(&self) -> bool {
        self._camera.as_ref().is_none_or(|c| c.alive())
    }

    /// New colours for the video that is playing: it eases to them.
    pub fn set_colours(&self, colours: Option<Colours>) {
        if let Ok(mut t) = self.tint.lock() { t.want = colours; }
    }

    /// A new snapshot of what sits on top (blended in over `fade_ms`).
    pub fn set_overlay(&self, frame: Arc<Frame>, fade_ms: u32) {
        if let Ok(mut o) = self.overlay.lock() {
            let previous = o.to.take();
            o.from = if fade_ms > 0 { previous } else { None };
            o.to = Some(frame);
            o.started = (fade_ms > 0).then(Instant::now);
            o.fade = Duration::from_millis(fade_ms as u64);
        }
    }

    pub fn stop(&self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Ok(mut c) = self.child.lock() {
            if let Some(mut child) = c.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

impl Drop for VideoBg {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Where in `file` a loop that began `at` (ms since 1970) has got to by now, in seconds; None when
/// its length can't be read.
fn in_step(ffmpeg: &Path, file: &Path, at: f64, speed: f64) -> Option<f64> {
    let said = Command::new(ffmpeg).args(["-nostdin", "-hide_banner", "-i"]).arg(file).stdin(Stdio::null()).output().ok()?;
    let length = duration_in(&String::from_utf8_lossy(&said.stderr))?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_secs_f64();
    Some(((now - at / 1000.0).max(0.0) * speed) % length)
}

/// The seconds in ffmpeg's "Duration: 00:01:02.50" line.
fn duration_in(said: &str) -> Option<f64> {
    let t = said.split("Duration: ").nth(1)?.split(',').next()?;
    let mut secs = 0.0;
    for part in t.split(':') { secs = secs * 60.0 + part.trim().parse::<f64>().ok()?; }
    (secs > 0.05).then_some(secs)
}

/// Frames kept for reuse: one being written, and the ones senders still hold.
const POOL: usize = 4;

/// The mixer on the GPU: the NV12 video, the latest snapshot over it (faded from the one before),
/// read back into pooled frames for the senders, one frame behind.
#[allow(clippy::too_many_arguments)]
fn mix_on_gpu(
    gpu: Arc<Gpu>,
    stop: Arc<AtomicBool>,
    overlay: Arc<Mutex<Overlay>>,
    tint: Arc<Mutex<Tint>>,
    // Waits for the page before sending anything: a video the page drew until now takes over
    // with its words already on it (display.html asks for a snapshot once it is told).
    wait_for_page: bool,
    fit: String,
    // Uploads the newest video frame into the source (making it, or remaking it at a new size);
    // true when it did.
    mut feed: impl FnMut(&Gpu, &mut Option<Source>) -> bool,
    width: u32,
    height: u32,
    fps: u32,
    push: impl Fn(Arc<Frame>),
) {
    let period = Duration::from_secs_f64(1.0 / fps.max(1) as f64);
    let mut canvas = Canvas::new(&gpu, width, height);
    let mut video: Option<Source> = None;
    // Two page pictures: the one on air, and the one it fades from.
    let pages = [Source::bgra(&gpu, width, height), Source::bgra(&gpu, width, height)];
    let mut page_to: Option<usize> = None;
    let mut uploaded: Option<Arc<Frame>> = None;
    let mut have_video = false;
    let mut pool: Vec<Arc<Frame>> = Vec::new();
    let mut next = Instant::now();
    while !stop.load(Ordering::Relaxed) {
        have_video |= feed(&gpu, &mut video);
        let ov = overlay.lock().ok().map(|o| (o.to.clone(), o.from.is_some(), o.started, o.fade));
        let mut fade_t = None;
        if let Some((Some(to), fading, started, fade)) = ov {
            if to.width == width && to.height == height && !uploaded.as_ref().is_some_and(|u| Arc::ptr_eq(u, &to)) {
                // The new picture goes into the other slot; the one on air stays to fade from.
                let slot = page_to.map_or(0, |s| 1 - s);
                if pages[slot].upload_bgra(&gpu, &to.bgra).is_ok() {
                    page_to = Some(slot);
                    uploaded = Some(to);
                }
            }
            if fading {
                let t = started.map_or(1.0, |s| s.elapsed().as_secs_f32() / fade.as_secs_f32().max(0.001));
                if t < 1.0 {
                    fade_t = Some(t);
                }
            }
        }
        if let (true, Some(video)) = (have_video && (page_to.is_some() || !wait_for_page), video.as_ref()) {
            let full = Rect::full(width, height);
            let (rect, crop) = kairo_compositor::fit(&fit, video.width, video.height, full);
            let colours = tint.lock().ok().and_then(|mut t| t.step());
            let mut layers = vec![Layer { source: video, rect, crop: Some(crop), opacity: 1.0, fade_from: None, tint: colours }];
            if let Some(s) = page_to {
                layers.push(Layer { source: &pages[s], rect: full, crop: None, opacity: 1.0, fade_from: fade_t.map(|t| (&pages[1 - s], t)), tint: None });
            }
            canvas.render(&gpu, [0.0, 0.0, 0.0, 1.0], &layers);
            let slot = pool.iter_mut().position(|f| Arc::get_mut(f).is_some()).unwrap_or_else(|| {
                pool.push(Arc::new(Frame { width, height, bgra: Vec::new() }));
                pool.len() - 1
            });
            let frame = Arc::get_mut(&mut pool[slot]).expect("unshared pooled frame");
            if canvas.read_bgra(&gpu, &mut frame.bgra) {
                push(pool[slot].clone());
            }
            if pool.len() > POOL {
                pool.swap_remove(slot);
            }
        }
        next += period;
        let now = Instant::now();
        if next > now { thread::sleep(next - now) } else { next = now }
    }
}

/// `dst` (opaque video) with premultiplied `top` laid over it.
fn over(dst: &mut [u8], top: &[u8]) {
    for (d, t) in dst.chunks_exact_mut(4).zip(top.chunks_exact(4)) {
        let a = t[3] as u32;
        if a == 0 {
            continue;
        }
        if a == 255 {
            d.copy_from_slice(t);
            continue;
        }
        let k = 255 - a;
        for c in 0..3 {
            d[c] = (t[c] as u32 + (d[c] as u32 * k + 127) / 255).min(255) as u8;
        }
        d[3] = 255;
    }
}

#[cfg(test)]
mod tests {
    /// Plays KAIRO_TEST_VIDEO through ffmpeg (KAIRO_TEST_FFMPEG) for 10 s with a page fading in over
    /// it, and prints the frames delivered and the CPU this process used. Run once with and once
    /// without KAIRO_GPU_COMPOSITOR=1:
    ///   cargo test --release -p kairo --lib video_bg::tests::plays -- --ignored --nocapture
    #[cfg(unix)]
    #[test]
    #[ignore]
    fn plays() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        let (Ok(ff), Ok(video)) = (std::env::var("KAIRO_TEST_FFMPEG"), std::env::var("KAIRO_TEST_VIDEO")) else { return };
        let (w, h) = (1920u32, 1080u32);
        let frames = Arc::new(AtomicUsize::new(0));
        let sample = Arc::new(std::sync::Mutex::new(Vec::new()));
        let (f2, s2) = (frames.clone(), sample.clone());
        let cpu = || {
            let mut u: Rusage = unsafe { std::mem::zeroed() };
            unsafe { getrusage(0, &mut u) };
            u.utime[0] as f64 + u.utime[1] as f64 / 1e6 + u.stime[0] as f64 + u.stime[1] as f64 / 1e6
        };
        let before = cpu();
        let bg = super::VideoBg::start(std::path::Path::new(&ff), video.into(), super::Play { fit: "cover".into(), ..Default::default() }, None, w, h, 30, move |f| {
            f2.fetch_add(1, Ordering::Relaxed);
            let i = ((h / 4 * w + w / 4) * 4) as usize;
            *s2.lock().unwrap() = f.bgra[i..i + 4].to_vec();
        })
        .expect("start");
        // A page: a white box in the top-left quarter, faded in over 1 s.
        let mut page = vec![0u8; (w * h * 4) as usize];
        for y in 0..h / 2 {
            for x in 0..w / 2 {
                let i = ((y * w + x) * 4) as usize;
                page[i..i + 4].copy_from_slice(&[255, 255, 255, 255]);
            }
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
        bg.set_overlay(Arc::new(super::Frame { width: w, height: h, bgra: page }), 1000);
        std::thread::sleep(std::time::Duration::from_secs(9));
        bg.stop();
        let used = cpu() - before;
        let n = frames.load(Ordering::Relaxed);
        eprintln!("frames {n} in 10 s, CPU {used:.2} s ({:.0}% of a core), pixel under the page {:?}", used * 10.0, sample.lock().unwrap());
        assert!(n > 200, "about 30 fps");
        assert_eq!(*sample.lock().unwrap(), vec![255, 255, 255, 255], "the page is over the video");
    }

    /// Plays the right half of a two-output canvas in a mood's colours, then changes them, and saves
    /// a frame of each in KAIRO_TEST_OUT. Same variables as `plays`.
    #[test]
    #[ignore]
    fn plays_a_canvas_part_in_colours() {
        let (Ok(ff), Ok(video), Ok(out)) = (std::env::var("KAIRO_TEST_FFMPEG"), std::env::var("KAIRO_TEST_VIDEO"), std::env::var("KAIRO_TEST_OUT")) else { return };
        let (w, h) = (1280u32, 720u32);
        let last = std::sync::Arc::new(std::sync::Mutex::new((0, Vec::new())));
        let l2 = last.clone();
        let play = super::Play { fit: "cover".into(), part: Some([0.5, 0.0, 0.5, 1.0]), at: Some(1.0), speed: 1.5, ..Default::default() };
        let bg = super::VideoBg::start(std::path::Path::new(&ff), video.into(), play, Some([[0.4, 0.0, 0.8], [0.0, 0.6, 1.0], [1.0, 1.0, 1.0]]), w, h, 30, move |f| {
            let mut l = l2.lock().unwrap();
            *l = (l.0 + 1, f.bgra.clone());
        })
        .expect("start");
        let wait = |s| std::thread::sleep(std::time::Duration::from_secs(s));
        wait(1);
        assert_eq!(last.lock().unwrap().0, 0, "nothing goes out before the page has been drawn");
        bg.set_overlay(std::sync::Arc::new(super::Frame { width: w, height: h, bgra: vec![0; (w * h * 4) as usize] }), 0);
        let save = |name: &str| {
            let rgba = last.lock().unwrap().1.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0], 255]).collect();
            image::RgbaImage::from_raw(w, h, rgba).unwrap().save(std::path::Path::new(&out).join(name)).unwrap();
        };
        wait(2);
        save("first.png");
        bg.set_colours(Some([[0.8, 0.2, 0.0], [1.0, 0.6, 0.0], [1.0, 1.0, 1.0]]));
        wait(6);
        save("second.png");
        assert!(last.lock().unwrap().0 > 150, "about 30 frames a second");
    }

    #[cfg(unix)]
    #[repr(C)]
    struct Rusage {
        utime: [i64; 2],
        stime: [i64; 2],
        rest: [i64; 14],
    }
    #[cfg(unix)]
    extern "C" {
        fn getrusage(who: i32, usage: *mut Rusage) -> i32;
    }

    #[test]
    fn a_canvas_part_is_cut_from_the_video() {
        // The right half of a canvas two 1920x1080 outputs wide.
        let f = super::Play { part: Some([0.5, 0.0, 0.5, 1.0]), ..Default::default() }.filters(1920, 1080);
        assert!(f.starts_with("crop=") && f.contains("3840.000/iw") && f.contains("+1920.000/") && f.ends_with("scale=1920:1080,setsar=1"), "{f}");
        assert!(super::Play::default().filters(1920, 1080).contains("pad="));
    }

    #[test]
    fn the_length_is_read_from_ffmpeg() {
        assert_eq!(super::duration_in("  Duration: 00:01:02.50, start: 0.0"), Some(62.5));
        assert_eq!(super::duration_in("  Duration: N/A, start"), None);
    }

    #[test]
    fn colours_by_brightness_on_the_cpu() {
        let c = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
        let mut px = vec![0, 0, 0, 255, 255, 255, 255, 255, 102, 102, 102, 255];
        super::recolour(&mut px, &c);
        assert_eq!(&px[0..4], &[0, 0, 20, 255], "dark: nearly black, in the main colour");
        assert!(px[4] > 250 && px[5] < 5, "bright: the light colour");
        assert!(px[10] > 250 && px[8] == 0, "the main colour in between");
    }

    #[test]
    fn overlay_composites_premultiplied_over_opaque() {
        // video: opaque blue; overlay: transparent, opaque white, half-white
        let mut dst = vec![255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255];
        let top = vec![0, 0, 0, 0, 255, 255, 255, 255, 128, 128, 128, 128];
        super::over(&mut dst, &top);
        assert_eq!(&dst[0..4], &[255, 0, 0, 255]);
        assert_eq!(&dst[4..8], &[255, 255, 255, 255]);
        assert_eq!(&dst[8..12], &[255, 128, 128, 255]);
    }
}
