//! Downloading the offline speech models: resumable, retried, checked
//! against a known checksum, then unpacked into place — progress reported
//! line by line (NDJSON) as the UI expects. The translation models
//! (`mt.rs`) download through the same checked fetch.

use std::path::Path;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::{header, StatusCode};
use axum::response::Response;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::engine_choice::Engine;
use crate::Shared;

struct Spec {
    url: &'static str,
    fallback: &'static str,
    sha256: &'static str,
    top_dir: &'static str,
    dir: &'static str,
    version: &'static str,
    archive: &'static str,
    approx_mb: u64,
}

const EN: Spec = Spec {
    url: crate::kairo_download!("offline-model-v1/sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25.tar.bz2"),
    fallback: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25.tar.bz2",
    sha256: "78e2b79fcf7271553a74402a76b771b09ea40117a39566a79f52235b23db6358",
    top_dir: "sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25",
    dir: "sherpa-streaming-en",
    version: "v1",
    archive: "sherpa-en.tar.bz2",
    approx_mb: 465,
};
const MULTI: Spec = Spec {
    url: crate::kairo_download!("offline-model-v1/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11.tar.bz2"),
    fallback: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11.tar.bz2",
    sha256: "c6bf5e0df765f9d5b43bc9e0536d4b4b3e7d40bdf5ecf13e45f134c51c05ae3a",
    top_dir: "sherpa-onnx-nemotron-3.5-asr-streaming-0.6b-560ms-int8-2026-06-11",
    dir: "sherpa-streaming-multi",
    version: "v1",
    archive: "sherpa-multi.tar.bz2",
    approx_mb: 475,
};
/// English on Apple Silicon: the same model as Core ML, for the Neural Engine (offline::coreml),
/// file by file from FluidAudio's conversion, pinned to one revision and checked file by file.
/// The mel front-end is computed in the engine, so the conversion's preprocessor isn't needed.
const COREML_EN: CoreMlSpec = CoreMlSpec {
    base: "https://huggingface.co/FluidInference/nemotron-speech-streaming-en-0.6b-coreml/resolve/e673531caa6d25ab7baf5a8c14c9b99ba1551838/nemotron_coreml_560ms/",
    dir: "coreml-nemotron-en",
    version: "v1",
    files: &[
        ("decoder.mlmodelc/analytics/coremldata.bin", 243, "bca0e343fa0d698de8bdb22c66fd377b79104f606b1bfffc90931fe2161029b8"),
        ("decoder.mlmodelc/coremldata.bin", 493, "4d0549ac72a38abdcbe7927f2b7d488386d6b96f1f5e837d93ba9e379de04f4e"),
        ("decoder.mlmodelc/model.mil", 13093, "8298f16d3926565b77732b549fa9c64fedebb2e5a29a76e33d0b2e970e93ae69"),
        ("decoder.mlmodelc/weights/weight.bin", 14429952, "d9758e49f9b2b9a0462c933256663d4174209739e62f0ddc14e4147bc50e7818"),
        ("decoder_joint.mlmodelc/analytics/coremldata.bin", 243, "d46ecf790a728d91b8962ec62e597980e288e66c775e45429bf734b54c658ffc"),
        ("decoder_joint.mlmodelc/coremldata.bin", 514, "d9a7f7cfece967a69dca59b3fc3cc7d1ecff93ad2815ac3ba6b47e057db22172"),
        ("decoder_joint.mlmodelc/model.mil", 17146, "517bb31cf87eb8aa80adaa8c3fee2df0fd7d7dd0c8791e615c5023886c39d572"),
        ("decoder_joint.mlmodelc/weights/weight.bin", 17876866, "96cac67a1352e45a2418284779dbd5efe5865159b7b92f328247e5ed31485f52"),
        ("encoder/encoder_int8.mlmodelc/analytics/coremldata.bin", 243, "ef51dbab5c6ce310ce1a537538a4df6b88f13ad5c45c0acaddca055503896daa"),
        ("encoder/encoder_int8.mlmodelc/coremldata.bin", 608, "864a357ae2eb7d6b38ced73d5f23c908096a256516afa498c6730778767ec404"),
        ("encoder/encoder_int8.mlmodelc/model.mil", 968920, "4b903ee4f401d81add07d1252192a486bd07154174818902f03bca38b2f293f6"),
        ("encoder/encoder_int8.mlmodelc/weights/weight.bin", 589057600, "8ced31411f7903eaec52de85e94c7847228f3e44028d8f0040800e5603943a40"),
        ("joint.mlmodelc/analytics/coremldata.bin", 243, "478804308534c7f9cab1030aa9ce19ddf672fcd15deba633fe3ed5da8f53b103"),
        ("joint.mlmodelc/coremldata.bin", 401, "46363626fd89730ade6e6461e8be808c7fade198fb0df63db83fb00ed033abb2"),
        ("joint.mlmodelc/model.mil", 5064, "73bcc51b58ff73c7620e31a2c32dc5ef4939e8ec2a77ec22242303422bfafba4"),
        ("joint.mlmodelc/weights/weight.bin", 3446978, "d1d45514a91da39f24e264712a9f8b5a2a90e9cbce04bad3f3f74242bea106d5"),
        ("metadata.json", 438, "e8d93e5afa1e5c87257f6e31a5c336058eeba7d6cacd36ba80fbf9758c3916dc"),
        ("tokenizer.json", 18374, "a87b5b8a0e0a989fa7db3121f279ce6af70e337feb55ab553b8d0658db70b9d3"),
    ],
    also: &[],
};
pub(crate) const ULTRA_DIR: &str = "coreml-ultra";
pub(crate) const ULTRA_VERSION: &str = "v1";
/// Parakeet Ultra for the Neural Engine, from FluidAudio's conversion, pinned and checked the same way. Only downloaded where
/// the hardware chooses it (engine_choice.rs).
const COREML_ULTRA: CoreMlSpec = CoreMlSpec {
    base: "https://huggingface.co/FluidInference/parakeet-ultra-coreml/resolve/95eaa59a39d4394f047a4dc5cce480388a60d1b6/",
    dir: ULTRA_DIR,
    version: ULTRA_VERSION,
    files: &[
        ("Decoder.mlmodelc/analytics/coremldata.bin", 243, "fe92b6cfaa012abd5248c0bc877832f19807015abffc60d87b8ccc8ccb48b3b5"),
        ("Decoder.mlmodelc/coremldata.bin", 560, "3b06e66768f0df7e21795f50e2b29300e33eeb1a2579dc42c695279c2d308497"),
        ("Decoder.mlmodelc/model.mil", 13110, "956f600207f88396017ca5c96cfa3acd5bfee60835a5b44b762e033a8fb28955"),
        ("Decoder.mlmodelc/weights/weight.bin", 23604992, "02a0d219f281b9665bc10c8768649403b2eebbbf4b44c627041d948e0de11bb4"),
        ("Encoder.mlmodelc/analytics/coremldata.bin", 243, "d87101d824d6723cf95304da33755c3c60e762663b9ef2b0c4bd0aa166a09a0d"),
        ("Encoder.mlmodelc/coremldata.bin", 514, "397a84a4062f563cbc5f56077c674f09a61d85be5090f61d2f1932afb92ac0fe"),
        ("Encoder.mlmodelc/model.mil", 1002653, "f5d601568a4171d99a314c0fe3f6bc67715da2623732a3fb566e050ea83e5848"),
        ("Encoder.mlmodelc/weights/weight.bin", 594211328, "315ba01f33cadbf601d43ac7f5c86208b7aa75fdaa34705c9869d5abe3521c9b"),
        ("JointDecisionv3.mlmodelc/analytics/coremldata.bin", 243, "68d38ca646aebafa7a9329e2efda50f5767c49e89fdb5f77f212072bb66f97c4"),
        ("JointDecisionv3.mlmodelc/coremldata.bin", 592, "5e3af5a4ce686f6c237cadbd9284e10d333bc0e1546633cd0e430e6194044bc4"),
        ("JointDecisionv3.mlmodelc/model.mil", 11777, "791b3c3cf3eb2079c84623fc880f6bba008d1366e5f8b03e9a8ed8bd4d7194a0"),
        ("JointDecisionv3.mlmodelc/weights/weight.bin", 12642764, "3f310b85b82341c53ec383025ab094a4e462ee1c592e1ad7c6bfe39cff66ca25"),
        ("Preprocessor.mlmodelc/analytics/coremldata.bin", 243, "c9beeb989c8d66f8be11df59bc6df277ec76cee404f6865b46243835ef562f6d"),
        ("Preprocessor.mlmodelc/coremldata.bin", 486, "dbde3f2300842c1fd51ef3ff948a0bcffe65ffd2dca10707f2509f32c1d65b1d"),
        ("Preprocessor.mlmodelc/metadata.json", 2841, "2a98699e22d279dd37fa1d238aeb1c6db1df0d6fad687775324157689d8f3acf"),
        ("Preprocessor.mlmodelc/model.mil", 28181, "4b8518a956450fec57f06c2a21bdffc26973f7f1fa6842fb38fe917f896b6b93"),
        ("Preprocessor.mlmodelc/weights/weight.bin", 491072, "129b76e3aeafa8afa3ea76d995b964b145fe83700d579f6ff42c4c38fa0968ea"),
        ("parakeet_vocab.json", 151122, "7ec60e05f1b24480736ec0eed40900f4626bce1fa9a60fd700ec7e2a59198735"),
    ],
    also: &[],
};

struct CoreMlSpec {
    base: &'static str,
    dir: &'static str,
    version: &'static str,
    /// Path in the model folder, size, SHA-256.
    files: &'static [(&'static str, u64, &'static str)],
    /// More files from another place: its base address, the folder they go in, and the files as above.
    also: &'static [(&'static str, &'static str, &'static [(&'static str, u64, &'static str)])],
}

pub(crate) fn coreml_files() -> impl Iterator<Item = &'static str> {
    COREML_EN.files.iter().map(|f| f.0)
}

pub(crate) fn ultra_present(dir: &Path) -> bool {
    COREML_ULTRA.files.iter().all(|f| dir.join(f.0).exists())
}

/// Ultra's download, in MB.
pub(crate) fn ultra_mb() -> u32 {
    (COREML_ULTRA.files.iter().map(|f| f.1).sum::<u64>() / 1_000_000) as u32
}

const ATTEMPTS: u32 = 6;
const IDLE_TIMEOUT: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 30 });
const PRUNE: [&str; 2] = ["test_wavs", "README.md"];

static INSTALLING: std::sync::Mutex<Vec<&'static str>> = std::sync::Mutex::new(Vec::new());
/// How far each running install is (percent), for whoever asks — Settings
/// shows a download the tour started, not just "in progress".
static PROGRESS: std::sync::Mutex<Vec<(&'static str, i64)>> = std::sync::Mutex::new(Vec::new());

pub fn installing(model: &str) -> bool {
    INSTALLING.lock().unwrap_or_else(std::sync::PoisonError::into_inner).contains(&model)
}

/// A running install's last reported percent.
pub fn progress(model: &str) -> Option<i64> {
    PROGRESS.lock().unwrap_or_else(std::sync::PoisonError::into_inner).iter().find(|(m, _)| *m == model).map(|(_, p)| *p)
}

fn set_progress(model: &'static str, pct: Option<i64>) {
    let mut p = PROGRESS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    p.retain(|(m, _)| *m != model);
    if let Some(pct) = pct {
        p.push((model, pct));
    }
}

pub(crate) type Progress = tokio::sync::mpsc::UnboundedSender<Value>;

/// Bytes received so far and the total, as a download runs.
pub(crate) type OnBytes<'a> = &'a (dyn Fn(u64, u64) + Send + Sync);

async fn download(client: &reqwest::Client, url: &str, dest: &Path, total: u64, on: OnBytes<'_>) -> Result<(), String> {
    let start = tokio::fs::metadata(dest).await.map_or(0, |m| m.len());
    if total > 0 && start >= total {
        on(total, total);
        return Ok(());
    }
    let mut req = client.get(url);
    if start > 0 {
        req = req.header(header::RANGE, format!("bytes={start}-"));
    }
    // The same limit for the answer to start: a connection that is accepted and then says nothing.
    let stalled = |_| format!("Download stalled (no activity for {}s)", IDLE_TIMEOUT.as_secs());
    let mut resp = tokio::time::timeout(IDLE_TIMEOUT, req.send()).await.map_err(stalled)?.map_err(|e| e.to_string())?;
    let status = resp.status().as_u16();
    let mut received = start;
    let mut file = if status == 206 {
        tokio::fs::OpenOptions::new().append(true).open(dest).await.map_err(|e| e.to_string())?
    } else if status == 200 {
        received = 0; // the server ignored the range: start over
        tokio::fs::File::create(dest).await.map_err(|e| e.to_string())?
    } else if status == 416 && start > 0 {
        return Ok(());
    } else {
        // A busy or failing server says nothing about the part already here: the next try goes on from it.
        if status != 429 && status < 500 {
            let _ = tokio::fs::remove_file(dest).await;
        }
        return Err(format!("HTTP {status}"));
    };
    let total = if total > 0 { total } else { received + resp.content_length().unwrap_or(0) };
    loop {
        let chunk = tokio::time::timeout(IDLE_TIMEOUT, resp.chunk()).await.map_err(stalled)?.map_err(|e| e.to_string())?;
        let Some(chunk) = chunk else { break };
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        received += chunk.len() as u64;
        on(received, total);
    }
    file.flush().await.map_err(|e| e.to_string())?;
    on(received, total.max(received));
    Ok(())
}

/// A plain download of a file whose size isn't known in advance (no checksum:
/// the caller verifies it another way, e.g. ndi_runtime's signature checks).
pub(crate) async fn download_plain(client: &reqwest::Client, url: &str, dest: &Path, on: OnBytes<'_>) -> Result<(), String> {
    download(client, url, dest, 0, on).await
}

/// Downloads `url` to `dest` (resuming, retrying) and checks its SHA-256;
/// a file that doesn't match is deleted.
pub(crate) async fn fetch_verified(client: &reqwest::Client, url: &str, dest: &Path, total: u64, sha256: &str, on: OnBytes<'_>, progress: &Progress) -> Result<(), String> {
    let mut last_err = None;
    for attempt in 1..=ATTEMPTS {
        match download(client, url, dest, total, on).await {
            Ok(()) => {
                last_err = None;
                break;
            }
            Err(e) => {
                if attempt < ATTEMPTS {
                    let _ = progress.send(json!({ "phase": "retry", "attempt": attempt, "maxAttempts": ATTEMPTS, "error": e }));
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
                last_err = Some(e);
            }
        }
    }
    if let Some(e) = last_err {
        return Err(format!("Download failed after {ATTEMPTS} attempts: {e}"));
    }
    if sha256_file(dest).await? != sha256 {
        let _ = tokio::fs::remove_file(dest).await;
        return Err("The downloaded file did not match the expected one (checksum). Nothing was installed — try again.".into());
    }
    Ok(())
}

/// Download progress as the UI reads it: whole percents, each sent once.
pub(crate) fn percent_reporter(progress: Progress) -> impl Fn(u64, u64) + Send + Sync {
    let last = std::sync::atomic::AtomicI64::new(-1);
    move |received, total| {
        if total == 0 {
            return;
        }
        let pct = (received.min(total) * 100 / total) as i64;
        if last.swap(pct, std::sync::atomic::Ordering::Relaxed) != pct {
            let _ = progress.send(json!({ "phase": "download", "pct": pct, "received": received, "total": total }));
        }
    }
}

async fn sha256_file(path: &Path) -> Result<String, String> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || {
        use std::io::Read;
        let mut f = std::fs::File::open(&path).map_err(|e| e.to_string())?;
        let mut h = Sha256::new();
        let mut buf = vec![0u8; 1 << 20];
        loop {
            let n = f.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            h.update(&buf[..n]);
        }
        Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

async fn install(app: &Shared, s: &Spec, progress: &Progress) -> Result<std::path::PathBuf, String> {
    let dir = app.cfg.models_dir.clone();
    let final_dir = dir.join(s.dir);
    let version = std::fs::read_to_string(final_dir.join(".kairo-model-version")).ok();
    if crate::offline::present(&final_dir) && version.as_deref().map(str::trim) == Some(s.version) {
        let _ = progress.send(json!({ "phase": "done", "already": true, "modelPath": final_dir }));
        return Ok(final_dir);
    }
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    let archive = dir.join(s.archive);
    let _ = progress.send(json!({ "phase": "download", "pct": 0 }));
    let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(20)).build().map_err(|e| e.to_string())?;
    let head = |url: &str| {
        let c = client.clone();
        let url = url.to_string();
        async move { c.head(&url).timeout(IDLE_TIMEOUT).send().await.ok().filter(|r| r.status().is_success()).and_then(|r| r.content_length()) }
    };
    let (url, total) = match head(s.url).await {
        Some(t) => (s.url, t),
        None => (s.fallback, head(s.fallback).await.unwrap_or(0)),
    };
    let on = percent_reporter(progress.clone());
    fetch_verified(&client, url, &archive, total, s.sha256, &on, progress).await?;
    let _ = progress.send(json!({ "phase": "extract" }));
    let top = dir.join(s.top_dir);
    let _ = tokio::fs::remove_dir_all(&top).await;
    let out = crate::proc::AsyncCommand::new("tar").arg("xjf").arg(&archive).arg("-C").arg(&dir).output().await.map_err(|e| format!("tar extract failed: {e}"))?;
    if !out.status.success() {
        return Err(format!("tar extract failed: {}", String::from_utf8_lossy(&out.stderr)));
    }
    if !top.exists() {
        return Err("Extraction produced no model directory".into());
    }
    for p in PRUNE {
        let _ = std::fs::remove_dir_all(top.join(p)).or_else(|_| std::fs::remove_file(top.join(p)));
    }
    swap_in(&top, &final_dir).await?;
    let _ = tokio::fs::remove_file(&archive).await;
    if !crate::offline::present(&final_dir) {
        return Err("Model files missing after extraction — the archive layout may have changed.".into());
    }
    // Done now so the first service doesn't wait for it (loading would do it otherwise).
    let d = final_dir.clone();
    let _ = tokio::task::spawn_blocking(move || crate::offline::map_weights(&d)).await;
    mark_version(&final_dir, s.version);
    let _ = progress.send(json!({ "phase": "done", "already": false, "modelPath": final_dir }));
    Ok(final_dir)
}

/// Puts a finished download where the model in use is. The old one is only deleted once the new one is in place: if that
/// fails (Windows keeps a folder whose files are open), the old one goes back and the church still has a working model.
pub(crate) async fn swap_in(new: &Path, dir: &Path) -> Result<(), String> {
    let mut old = dir.as_os_str().to_os_string();
    old.push(".old");
    let old = std::path::PathBuf::from(old);
    let _ = tokio::fs::remove_dir_all(&old).await;
    let had = dir.exists();
    if had {
        tokio::fs::rename(dir, &old).await.map_err(|e| format!("The model in use couldn't be replaced ({e}). Stop listening and try again."))?;
    }
    if let Err(e) = tokio::fs::rename(new, dir).await {
        if had {
            let _ = tokio::fs::rename(&old, dir).await;
        }
        return Err(format!("The new model couldn't be put in place ({e})."));
    }
    let _ = tokio::fs::remove_dir_all(&old).await;
    Ok(())
}

/// Records which version of a model is in `dir`, so the next install of the same one is skipped.
/// Unrecorded, the model still works; only the next install downloads it again.
pub(crate) fn mark_version(dir: &std::path::Path, version: &str) {
    let marker = dir.join(".kairo-model-version");
    if let Err(e) = std::fs::write(&marker, version) {
        eprintln!("[Installer] {} couldn't be written: {e}", marker.display());
    }
}

/// The Core ML model, file by file into a scratch folder that becomes the model folder once every
/// file checks out; then loaded once, so macOS prepares it for the Neural Engine now (~45 s on an
/// M1) rather than when someone first presses Start.
async fn install_coreml(app: &Shared, s: &CoreMlSpec, progress: &Progress) -> Result<std::path::PathBuf, String> {
    let dir = app.cfg.models_dir.clone();
    let final_dir = dir.join(s.dir);
    let version = std::fs::read_to_string(final_dir.join(".kairo-model-version")).ok();
    let ultra = s.dir == ULTRA_DIR;
    let present = if ultra { ultra_present(&final_dir) } else { crate::offline::coreml_present(&final_dir) };
    if present && version.as_deref().map(str::trim) == Some(s.version) {
        let _ = progress.send(json!({ "phase": "done", "already": true, "modelPath": final_dir }));
        return Ok(final_dir);
    }
    let partial = dir.join(format!("{}.partial", s.dir));
    tokio::fs::create_dir_all(&partial).await.map_err(|e| e.to_string())?;
    let _ = progress.send(json!({ "phase": "download", "pct": 0 }));
    let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(20)).build().map_err(|e| e.to_string())?;
    // Every file, with where it comes from: the model's own, then any from another place.
    let mut all: Vec<(String, String, u64, &'static str)> = s.files.iter().map(|&(p, size, sha)| (format!("{}{p}", s.base), p.to_string(), size, sha)).collect();
    for &(base, into, files) in s.also {
        all.extend(files.iter().map(|&(p, size, sha)| (format!("{base}{p}"), format!("{into}{p}"), size, sha)));
    }
    let total: u64 = all.iter().map(|f| f.2).sum();
    let report = percent_reporter(progress.clone());
    let mut done = 0u64;
    for (url, path, size, sha) in &all {
        let (size, sha) = (*size, *sha);
        let dest = partial.join(path);
        if let Some(parent) = dest.parent() {
            tokio::fs::create_dir_all(parent).await.map_err(|e| e.to_string())?;
        }
        // A file already here and whole (an earlier, interrupted install) isn't fetched again.
        let whole = tokio::fs::metadata(&dest).await.is_ok_and(|m| m.len() == size) && sha256_file(&dest).await.ok().as_deref() == Some(sha);
        if !whole {
            let base = done;
            let on = |received: u64, _: u64| report(base + received.min(size), total);
            fetch_verified(&client, url, &dest, size, sha, &on, progress).await?;
        }
        done += size;
        report(done, total);
    }
    swap_in(&partial, &final_dir).await?;
    // Shown as the unpacking step: the UI has no other for it.
    let _ = progress.send(json!({ "phase": "extract" }));
    if ultra {
        // Timed on this computer, which prepares it too. Too slow here: it goes, and Nemotron comes instead.
        if crate::engine_choice::check(app).await == Some(false) {
            let _ = tokio::fs::remove_dir_all(&final_dir).await;
            return Err(NOT_FOR_THIS_COMPUTER.into());
        }
    } else {
        let (a, d) = (app.clone(), final_dir.clone());
        tokio::task::spawn_blocking(move || crate::offline::prepare_coreml(&a, &d)).await.map_err(|e| e.to_string())??;
    }
    mark_version(&final_dir, s.version);
    let _ = progress.send(json!({ "phase": "done", "already": false, "modelPath": final_dir }));
    Ok(final_dir)
}

const NOT_FOR_THIS_COMPUTER: &str = "Ultra doesn't keep up on this computer";

/// The English model for this computer: the engine its hardware is meant to have, or Nemotron when that one turns out not to
/// keep up here.
async fn install_english(app: &Shared, engine: Engine, progress: &Progress) -> Result<std::path::PathBuf, String> {
    if engine == Engine::Ultra {
        match install_coreml(app, &COREML_ULTRA, progress).await {
            Err(e) if e == NOT_FOR_THIS_COMPUTER && !crate::offline::present_for("en", &crate::offline::nemotron_dir(app)) => {}
            done => return done,
        }
    }
    if crate::offline::coreml() { install_coreml(app, &COREML_EN, progress).await } else { install(app, &EN, progress).await }
}

/// Downloads `engine` with nothing shown: another engine is listening meanwhile, or the one here failed.
pub(crate) async fn fetch_quietly(app: &Shared, engine: Engine) -> Result<(), String> {
    const KEY: &str = "en-quiet";
    {
        let mut busy = INSTALLING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if busy.contains(&KEY) || busy.contains(&"en") {
            return Err("a download is already running".into());
        }
        busy.push(KEY);
    }
    let (quiet, _keep) = tokio::sync::mpsc::unbounded_channel::<Value>();
    let done = install_english(app, engine, &quiet).await;
    INSTALLING.lock().unwrap_or_else(std::sync::PoisonError::into_inner).retain(|k| *k != KEY);
    done.map(|_| ())
}

/// POST /api/offline/install?model=en|multi — progress as NDJSON. English on Apple Silicon is
/// the Core ML model (offline::coreml); everywhere else, and other languages, the ONNX one.
pub async fn route(State(app): State<Shared>, Query(q): Query<std::collections::HashMap<String, String>>) -> Response {
    let multi = q.get("model").is_some_and(|m| m == "multi");
    let (key, spec): (&'static str, &'static Spec) = if multi { ("multi", &MULTI) } else { ("en", &EN) };
    {
        let mut busy = INSTALLING.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if busy.contains(&key) {
            return crate::util::error(StatusCode::CONFLICT, "in_progress", "That download is already running.");
        }
        busy.push(key);
    }
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Value>();
    // Every progress line is remembered on its way to the caller.
    let (step_tx, mut step_rx) = tokio::sync::mpsc::unbounded_channel::<Value>();
    tokio::spawn(async move {
        while let Some(v) = step_rx.recv().await {
            if v["phase"] == "download" {
                if let Some(pct) = v["pct"].as_i64() {
                    set_progress(key, Some(pct));
                }
            }
            let _ = tx.send(v);
        }
    });
    set_progress(key, Some(0));
    tokio::spawn(async move {
        let result = if multi { install(&app, spec, &step_tx).await } else { install_english(&app, crate::engine_choice::to_install(&app), &step_tx).await };
        // The multilingual speech model comes with the multilingual meaning model (it replaces the English
        // one for services in other languages; 39 MB). Its own failure doesn't undo the speech model: the
        // meaning model can be fetched again, and detection works without it.
        if multi && result.is_ok() {
            let (quiet, _keep) = tokio::sync::mpsc::unbounded_channel::<Value>();
            if let Err(e) = crate::meaning_multi::install(&app, &quiet).await {
                eprintln!("[Installer] the multilingual meaning model wasn't installed: {e}");
            }
            let spoken = app.settings.str("sttLanguage").await.unwrap_or_default();
            crate::meaning_multi::follow_language(&app, &spoken);
        }
        let _ = step_tx.send(match result {
            Ok(_) => json!({ "phase": "complete", "ok": true }),
            Err(e) => json!({ "phase": "complete", "ok": false, "error": e }),
        });
        INSTALLING.lock().unwrap_or_else(std::sync::PoisonError::into_inner).retain(|k| *k != key);
        set_progress(key, None);
    });
    let _ = spec.approx_mb;
    ndjson_stream(rx)
}

/// Progress lines as they come, one JSON object per line.
pub(crate) fn ndjson_stream(rx: tokio::sync::mpsc::UnboundedReceiver<Value>) -> Response {
    let stream = futures_util::stream::unfold(rx, |mut rx| async move { rx.recv().await.map(|v| (Ok::<_, std::convert::Infallible>(format!("{v}\n")), rx)) });
    Response::builder()
        .header(header::CONTENT_TYPE, "application/x-ndjson")
        .header(header::CACHE_CONTROL, "no-cache")
        .header("X-Accel-Buffering", "no")
        .body(Body::from_stream(stream))
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_model_is_replaced_only_when_the_new_one_is_in_place() {
        let d = std::env::temp_dir().join(format!("kairo-swap-{}", crate::util::random_hex(4)));
        let (dir, new) = (d.join("model"), d.join("model.partial"));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("v"), "old").unwrap();
        // The new one isn't there: the old one stays in use.
        assert!(swap_in(&new, &dir).await.is_err());
        assert_eq!(std::fs::read_to_string(dir.join("v")).unwrap(), "old");
        std::fs::create_dir_all(&new).unwrap();
        std::fs::write(new.join("v"), "new").unwrap();
        swap_in(&new, &dir).await.unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("v")).unwrap(), "new");
        assert!(!new.exists() && !d.join("model.old").exists());
        // A first install: nothing to replace.
        std::fs::rename(&dir, &new).unwrap();
        swap_in(&new, &dir).await.unwrap();
        assert!(dir.join("v").is_file());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[tokio::test]
    async fn a_server_that_accepts_and_says_nothing_is_given_up_on() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/x", l.local_addr().unwrap());
        let held = tokio::spawn(async move {
            let s = l.accept().await;
            std::future::pending::<()>().await;
            drop(s);
        });
        let f = std::env::temp_dir().join(format!("kairo-stall-{}", crate::util::random_hex(4)));
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let e = download(&client, &url, &f, 0, &|_, _| {}).await.unwrap_err();
        assert!(e.contains("stalled"), "{e}");
        held.abort();
    }

    #[tokio::test]
    async fn a_busy_server_leaves_the_part_already_here_and_a_refusal_does_not() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let f = std::env::temp_dir().join(format!("kairo-busy-{}", crate::util::random_hex(4)));
        for (status, kept) in [("503 Service Unavailable", true), ("429 Too Many Requests", true), ("404 Not Found", false)] {
            std::fs::write(&f, "part").unwrap();
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}/x", l.local_addr().unwrap());
            let served = tokio::spawn(async move {
                let (mut s, _) = l.accept().await.unwrap();
                let _ = s.read(&mut [0u8; 2048]).await;
                s.write_all(format!("HTTP/1.1 {status}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n").as_bytes()).await.unwrap();
            });
            let client = reqwest::Client::builder().no_proxy().build().unwrap();
            assert!(download(&client, &url, &f, 0, &|_, _| {}).await.is_err());
            served.await.unwrap();
            assert_eq!(f.exists(), kept, "{status}");
        }
        let _ = std::fs::remove_file(&f);
    }
}
