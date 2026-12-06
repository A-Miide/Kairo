//! Kairo Lab: a build for trying speech models side by side, never released. It exists only when `KAIRO_LAB_MODELS` names a
//! folder; every folder inside that holds a sherpa-onnx streaming model (its `tokens.txt`) or, on Apple Silicon, a Core ML
//! Nemotron 3.5 bundle (`encoder.mlmodelc` and language prompts in `metadata.json`, run by the Core ML engine) is offered in Settings → Audio, with
//! the normal engines ("nemotron", and "whisper" where Whisper is on). The choice is kept in the settings file as
//! `labSpeechModel` and used by the next Start (offline.rs).

use crate::Shared;
use axum::{extract::State, routing::{get, post}, Json, Router};
use serde_json::{json, Value};
use std::path::PathBuf;

pub fn router() -> Router<Shared> {
    Router::new().route("/api/lab/models", get(models)).route("/api/lab/model", post(choose))
}

/// This copy is Kairo Lab: the app runs as "Kairo Lab.app", or `KAIRO_LAB_MODELS` is set. Lab mode must not depend on how the app
/// was opened (from the Dock it starts without any variables).
pub fn is_lab() -> bool {
    std::env::var_os("KAIRO_LAB_MODELS").is_some()
        || std::env::current_exe().is_ok_and(|p| p.to_string_lossy().contains("Kairo Lab.app/"))
}

/// Whisper is the model chosen in Lab (`labSpeechModel` "whisper"): read at launch (`load`) and on every choice.
static WHISPER: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn whisper_chosen() -> bool {
    is_lab() && WHISPER.load(std::sync::atomic::Ordering::SeqCst)
}

/// Reads the Lab choice before anything is prepared at launch.
pub async fn load(app: &Shared) {
    let whisper = is_lab() && app.settings.str("labSpeechModel").await.as_deref() == Some("whisper");
    WHISPER.store(whisper, std::sync::atomic::Ordering::SeqCst);
}

/// The folder of test models, when this is a Lab build: `KAIRO_LAB_MODELS`, else "kairo-lab-models" in Application Support.
fn dir() -> Option<PathBuf> {
    if !is_lab() {
        return None;
    }
    let default = || std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support/kairo-lab-models"));
    std::env::var_os("KAIRO_LAB_MODELS").map(PathBuf::from).or_else(default).filter(|p| p.is_dir())
}

/// The test models in the Lab folder, by folder name.
fn folders() -> Vec<String> {
    let Some(d) = dir() else { return vec![] };
    let mut out: Vec<String> = std::fs::read_dir(d)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().join("tokens.txt").is_file() || qwen3(&e.path()) || (crate::offline::coreml() && coreml(&e.path())))
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    out.sort();
    out
}

/// A folder holds a Core ML Nemotron 3.5 bundle (FluidAudio's layout: one folder per chunk size; its metadata lists the
/// language prompts, which the English model's doesn't).
pub fn coreml(model: &std::path::Path) -> bool {
    model.join("encoder.mlmodelc").is_dir() && std::fs::read_to_string(model.join("metadata.json")).is_ok_and(|m| m.contains("\"prompt_dictionary\""))
}

/// A folder holds Qwen3-ASR as sherpa-onnx exports it (an offline model, run in short pieces by lab_qwen3.rs).
pub fn qwen3(model: &std::path::Path) -> bool {
    model.join("conv_frontend.onnx").is_file() && model.join("tokenizer").is_dir()
}

/// What the menu calls a folder: a Core ML bundle by its chunk size ("Nemotron 3.5, 1120 ms, Neural Engine"), others by name.
fn label(name: &str) -> String {
    if dir().is_some_and(|d| qwen3(&d.join(name))) {
        return "Qwen3-ASR 0.6B (ONNX, speech and songs)".into();
    }
    let Some(d) = dir().map(|d| d.join(name)).filter(|d| coreml(d)) else { return name.to_string() };
    let meta: Value = std::fs::read(d.join("metadata.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let ms = meta["chunk_ms"].as_u64().or_else(|| meta["chunk_mel_frames"].as_u64().map(|f| f * 10)).unwrap_or(0);
    let vocab = if meta["vocab_pruned"].as_bool() == Some(true) { "Latin" } else { "all languages" };
    format!("Nemotron 3.5 {vocab}, {ms} ms (Core ML, Neural Engine)")
}

/// A folder's model is multilingual (its vocabulary names languages such as `<en-US>`), so it is told the service's language.
pub fn multilingual(model: &std::path::Path) -> bool {
    std::fs::read_to_string(model.join("tokens.txt")).is_ok_and(|t| t.contains("<en-US>"))
}

/// What the next Start listens with, in a Lab build: "nemotron", "whisper", or a test model's folder.
pub enum Choice {
    Nemotron,
    Whisper,
    Model(PathBuf, String),
}

pub async fn choice(app: &Shared) -> Option<Choice> {
    let d = dir()?;
    match app.settings.str("labSpeechModel").await.as_deref() {
        Some("whisper") => Some(Choice::Whisper),
        Some("nemotron") | None | Some("") => Some(Choice::Nemotron),
        Some(name) if folders().iter().any(|f| f == name) => Some(Choice::Model(d.join(name), name.to_string())),
        Some(_) => Some(Choice::Nemotron),
    }
}

async fn models(State(app): State<Shared>) -> Json<Value> {
    if dir().is_none() {
        return Json(json!({ "enabled": false }));
    }
    let mut list = vec![json!({ "id": "nemotron", "label": "Nemotron (as released)" })];
    if crate::offline::whisper_kind_here().is_some() {
        list.push(json!({ "id": "whisper", "label": "Whisper turbo" }));
    }
    list.extend(folders().into_iter().map(|f| json!({ "id": f, "label": label(&f) })));
    let chosen = app.settings.str("labSpeechModel").await.unwrap_or_else(|| "nemotron".into());
    Json(json!({ "enabled": true, "models": list, "chosen": chosen }))
}

async fn choose(State(app): State<Shared>, Json(b): Json<Value>) -> Json<Value> {
    let id = b["id"].as_str().unwrap_or("nemotron").to_string();
    let known = id == "nemotron" || id == "whisper" || folders().contains(&id);
    if dir().is_none() || !known {
        return Json(json!({ "ok": false }));
    }
    let mut m = serde_json::Map::new();
    m.insert("labSpeechModel".into(), json!(id));
    app.settings.merge(m).await;
    WHISPER.store(id == "whisper", std::sync::atomic::Ordering::SeqCst);
    // Whisper is prepared only once chosen: the next Start uses it when it is ready, Nemotron until then.
    if id == "whisper" {
        let wdir = crate::offline::whisper_dir(&app);
        if crate::offline::whisper_present(&wdir) {
            crate::offline::prepare_whisper_in_background(&app, &wdir);
        }
    }
    // Chosen while listening offline: the engine is swapped now, the input left open (it feeds whichever engine is running).
    let mut listening = app.listening.lock().await;
    let swapped = if let Some(crate::Listening::Offline(s)) = listening.take() {
        s.stop().await;
        match crate::offline::start(app.clone()).await {
            Ok(session) => {
                *listening = Some(crate::Listening::Offline(session));
                true
            }
            Err(e) => {
                eprintln!("[Lab] Couldn't start {id}: {e}");
                false
            }
        }
    } else {
        false
    };
    Json(json!({ "ok": true, "chosen": id, "swapped": swapped }))
}
