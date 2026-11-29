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
    whisper: false,
};
/// English, and every language Whisper hears, on Apple Silicon: Whisper large-v3-turbo as Core ML (WhisperKit's conversion), for
/// the Neural Engine, with its tokenizer's files beside it. Pinned to one revision of each repository and checked file by file.
const WHISPER_COREML: CoreMlSpec = CoreMlSpec {
    base: "https://huggingface.co/argmaxinc/whisperkit-coreml/resolve/0f63a7800b00dd0226abd051b906c246e1907482/openai_whisper-large-v3-v20240930_turbo_632MB/",
    dir: "whisper-turbo-coreml",
    version: "v1",
    files: &[
        ("config.json", 1149, "f01d83dd891791d6f12421c05d3ed8ebbe70866f10d6c9a7a7e80b558ce5a0f1"),
        ("generation_config.json", 2767, "7fbb053a023be11fbeccd8421811610308143daa93d9617c52aab4a0fa1491c6"),
        ("AudioEncoder.mlmodelc/coremldata.bin", 348, "ffa9eb76e8e9d9be75a4d527e5249e61d67fd43081c5aa110fd24efa6c8c5ea3"),
        ("AudioEncoder.mlmodelc/metadata.json", 1974, "2cd0538f90a012de3f07d38669026d527490eff1dcfd2479a81c48206a90f0a2"),
        ("AudioEncoder.mlmodelc/model.mil", 7589739, "ef5a252831e61bb91d6547fe1add3d0658895b518d47d70004322b40a2192668"),
        ("AudioEncoder.mlmodelc/weights/weight.bin", 421968768, "e4740fa28ed65907af754af893dfce98473fafb84dd8d718ad346985fe7678c1"),
        ("AudioEncoder.mlmodelc/analytics/coremldata.bin", 243, "0dd9f529c744ed3c6be67f699588f7aadc4f366b5b7301dc31bd3f199944fbcc"),
        ("TextDecoderContextPrefill.mlmodelc/coremldata.bin", 380, "2c159f5c862ec187092ea58e755d8c0b298952e22f3d75da023d7693c1c7389e"),
        ("TextDecoderContextPrefill.mlmodelc/metadata.json", 2240, "eb88dc350fa6748a8bc3fa5fb10958152c138752ebbbac1824d2f99b4c9fc068"),
        ("TextDecoderContextPrefill.mlmodelc/model.mil", 4092, "990ff5052fd817e28ba7c34d9d06d324c69c7c0630b6eaac9cfdf08329dbcb34"),
        ("TextDecoderContextPrefill.mlmodelc/weights/weight.bin", 12288192, "1310070082639173e9d81508c5f220692d489e85655aa6883cc1c7506da7fcfd"),
        ("TextDecoderContextPrefill.mlmodelc/analytics/coremldata.bin", 243, "97639d36c7b137ea51c3c39b175911788f4d4a601ab03cd67a4b14164c3145e1"),
        ("MelSpectrogram.mlmodelc/coremldata.bin", 329, "98efa1e351b759e078c4044668926d32bee886caf7596ae897e08e21da45565a"),
        ("MelSpectrogram.mlmodelc/metadata.json", 1850, "2bc552e09a6f124d9e6c178dd1a6979e010206acb26308b2224887c9dcbeb35f"),
        ("MelSpectrogram.mlmodelc/model.mil", 10143, "c270b95b5f81d7f7d0b8a3e8f991d4e5812a37cad29349868a35b91f3a6a4463"),
        ("MelSpectrogram.mlmodelc/weights/weight.bin", 373376, "009d9fb8f6b589accfa08cebf1c712ef07c3405229ce3cfb3a57ee033c9d8a49"),
        ("MelSpectrogram.mlmodelc/analytics/coremldata.bin", 243, "c5be419f8622083ac7046306400643539f0e7577c843448c36defc090d41e7ce"),
        ("TextDecoder.mlmodelc/coremldata.bin", 633, "605dad4099a82cf2c7afe93e6d8e322f1c16d4160ab27bd017ec2517b81c1bdd"),
        ("TextDecoder.mlmodelc/metadata.json", 4924, "e3ce6d83884552ffcc2c34799e8e1211dcda59f1aaea5a79bf988c6cd16abbf0"),
        ("TextDecoder.mlmodelc/model.mil", 217177, "ebaf8566f367b6465276c3ed57bb99063888fa955b67828585bf19db24c85f56"),
        ("TextDecoder.mlmodelc/weights/weight.bin", 203199860, "d69700903d518ada33170ab77faaaf464496fb9ff65752c6d5a6109aa2fb02db"),
        ("TextDecoder.mlmodelc/analytics/coremldata.bin", 243, "4b5119bdc621c3c494f63846dc3ed43852e88826fc3b6345d42272d4b7e67724"),
    ],
    also: &[(
        "https://huggingface.co/openai/whisper-large-v3-turbo/resolve/41f01f3fe87f28c78e2fbf8b568835947dd65ed9/",
        "tokenizer/",
        &[
        ("added_tokens.json", 34648, "3c51f66c4c21f9e126970078f11ae77a78c74aee8df606ee9daba86e467108e0"),
        ("config.json", 1256, "c5b526b3e3cd64cd8940dabb45e8ba726629e22d8ed389c29b552f9140daf04a"),
        ("generation_config.json", 3772, "cce11bfe3aaa6ae9e072ea2637caaec8795e68d9b67e655a5af16ee509681a4c"),
        ("merges.txt", 493869, "2df2990a395e35e8dfbc7511e08c12d56018d8d04691e0133e5d63b21e154dc6"),
        ("normalizer.json", 52666, "bf1c507dc8724ca9cf9903640dacfb69dae2f00edee4f21ceba106a7392f26dd"),
        ("preprocessor_config.json", 340, "7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711"),
        ("special_tokens_map.json", 2186, "baea4ea09372eb4fca86b4e4346139fd73cb807d5087e9de0948e971739c3e74"),
        ("tokenizer.json", 2710337, "297b13372ac43916285644fb9687add3cc62ee2a1adb60da3dc25cc94c1871fd"),
        ("tokenizer_config.json", 282843, "844b642c73a91359722f47b35705f7174686df33d252695d8572cf9ac03a6389"),
        ("vocab.json", 1036558, "e2aa043ef015641d363d8288e7c241c85e36a5c761fb303598e0710233344387"),
        ],
    )],
    whisper: true,
};
/// The same Whisper large-v3-turbo for Windows and Intel Macs: whisper.cpp's 8-bit file, run on the graphics card. 8-bit and
/// 5-bit heard the same within a word in a hundred against the Core ML model (2026-11-27); 8-bit is the faster where the
/// processor has to help. Pinned to one revision and checked.
const WHISPER_GGML: CoreMlSpec = CoreMlSpec {
    base: "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/",
    dir: "whisper-turbo-ggml",
    version: "v1",
    files: &[("ggml-large-v3-turbo-q8_0.bin", 874188075, "317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1")],
    also: &[],
    whisper: true,
};

/// The Whisper build for this computer.
fn whisper_spec() -> &'static CoreMlSpec {
    match crate::offline::whisper_kind() {
        Some(crate::offline::WhisperKind::GraphicsCard) => &WHISPER_GGML,
        _ => &WHISPER_COREML,
    }
}

struct CoreMlSpec {
    base: &'static str,
    dir: &'static str,
    version: &'static str,
    /// Path in the model folder, size, SHA-256.
    files: &'static [(&'static str, u64, &'static str)],
    /// More files from another place: its base address, the folder they go in, and the files as above.
    also: &'static [(&'static str, &'static str, &'static [(&'static str, u64, &'static str)])],
    /// Whisper's model (loaded and prepared by its own program, offline.rs), not Nemotron's.
    whisper: bool,
}

pub(crate) fn coreml_files() -> impl Iterator<Item = &'static str> {
    COREML_EN.files.iter().map(|f| f.0)
}

/// Every file of the Whisper model folder, tokenizer included, as a path inside it.
pub(crate) fn whisper_files() -> impl Iterator<Item = String> {
    let spec = whisper_spec();
    spec.files.iter().map(|f| f.0.to_string()).chain(spec.also.iter().flat_map(|(_, dir, files)| files.iter().map(move |f| format!("{dir}{}", f.0))))
}

const ATTEMPTS: u32 = 6;
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);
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
    let mut resp = req.send().await.map_err(|e| e.to_string())?;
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
        let _ = tokio::fs::remove_file(dest).await;
        return Err(format!("HTTP {status}"));
    };
    let total = if total > 0 { total } else { received + resp.content_length().unwrap_or(0) };
    loop {
        let chunk = tokio::time::timeout(IDLE_TIMEOUT, resp.chunk()).await.map_err(|_| format!("Download stalled (no activity for {}s)", IDLE_TIMEOUT.as_secs()))?.map_err(|e| e.to_string())?;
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
        async move { c.head(&url).send().await.ok().filter(|r| r.status().is_success()).and_then(|r| r.content_length()) }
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
    let _ = tokio::fs::remove_dir_all(&final_dir).await;
    tokio::fs::rename(&top, &final_dir).await.map_err(|e| e.to_string())?;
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
    let present = if s.whisper { crate::offline::whisper_present(&final_dir) } else { crate::offline::coreml_present(&final_dir) };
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
    let _ = tokio::fs::remove_dir_all(&final_dir).await;
    tokio::fs::rename(&partial, &final_dir).await.map_err(|e| e.to_string())?;
    // Shown as the unpacking step: the UI has no other for it.
    let _ = progress.send(json!({ "phase": "extract" }));
    let (a, d) = (app.clone(), final_dir.clone());
    if s.whisper {
        // Whisper's model is prepared for the Neural Engine in the background (minutes, after an update or an install): the
        // download is done now, and Nemotron keeps listening until it is ready (offline.rs).
        mark_version(&final_dir, s.version);
        let _ = tokio::task::spawn_blocking(move || crate::offline::prepare_whisper_in_background(&a, &d)).await;
    } else {
        tokio::task::spawn_blocking(move || crate::offline::prepare_coreml(&a, &d)).await.map_err(|e| e.to_string())??;
        mark_version(&final_dir, s.version);
    }
    let _ = progress.send(json!({ "phase": "done", "already": false, "modelPath": final_dir }));
    Ok(final_dir)
}

/// A Mac suited to Whisper turbo that already listens offline (Nemotron installed) gets Whisper downloaded in the background, then
/// prepared by macOS, and starts using it once it is ready: the migration. Nemotron is never removed, and nothing is fetched
/// with under 3 GB of disk free (a nearly full disk made macOS throw away the prepared model, on the owner's Mac). Settings →
/// Audio shows the progress; `whisperMigration` set to "off" in the settings file stops it.
pub fn migrate_to_whisper(app: &Shared) {
    let app = app.clone();
    tokio::spawn(async move {
        if !crate::offline::whisper_suited() || app.settings.str("whisperMigration").await.as_deref() == Some("off") {
            return;
        }
        let dir = crate::offline::whisper_dir(&app);
        let version = std::fs::read_to_string(dir.join(".kairo-model-version")).ok();
        if crate::offline::whisper_present(&dir) && version.as_deref().map(str::trim) == Some(whisper_spec().version) {
            return;
        }
        if !crate::offline::offline_en_installed(&app) || installing("whisper") {
            return;
        }
        match crate::offline::free_disk_gb(&app.cfg.models_dir) {
            Some(gb) if gb < 3.0 => {
                eprintln!("[Installer] Whisper turbo is not downloaded: only {gb:.1} GB of disk is free (it needs 3 GB).");
                return;
            }
            _ => {}
        }
        eprintln!("[Installer] Downloading Whisper turbo in the background.");
        // The same download as Settings' button; nobody reads its progress stream here.
        let query = std::collections::HashMap::from([("model".to_string(), "whisper".to_string())]);
        let _ = route(State(app), Query(query)).await;
    });
}

/// POST /api/offline/install?model=en|multi|whisper — progress as NDJSON. English on Apple Silicon is
/// the Core ML model (offline::coreml); everywhere else, and other languages, the ONNX one.
pub async fn route(State(app): State<Shared>, Query(q): Query<std::collections::HashMap<String, String>>) -> Response {
    let multi = q.get("model").is_some_and(|m| m == "multi");
    let whisper = q.get("model").is_some_and(|m| m == "whisper");
    let (key, spec): (&'static str, &'static Spec) = if multi { ("multi", &MULTI) } else if whisper { ("whisper", &EN) } else { ("en", &EN) };
    let coreml = (!multi && !whisper && crate::offline::coreml()) || whisper;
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
        let result = if whisper { install_coreml(&app, whisper_spec(), &step_tx).await } else if coreml { install_coreml(&app, &COREML_EN, &step_tx).await } else { install(&app, spec, &step_tx).await };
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
