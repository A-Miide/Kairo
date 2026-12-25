//! Kairo Lab: a build for trying speech models side by side, never released. It exists only when `KAIRO_LAB_MODELS` names a
//! folder; every folder inside that holds a sherpa-onnx streaming model (its `tokens.txt`) or, on Apple Silicon, a Core ML
//! Nemotron 3.5 bundle (`encoder.mlmodelc` and language prompts in `metadata.json`) or Parakeet Ultra (`JointDecisionv3.mlmodelc`),
//! both run by the Core ML engine, is offered in Settings → Audio, with
//! the normal engine ("nemotron"). The choice is kept in the settings file as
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
        .filter(|e| e.path().join("tokens.txt").is_file() || qwen3(&e.path()) || own_engine(&e.path()).is_some() || (crate::offline::coreml() && coreml(&e.path())))
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    out.sort();
    out
}

/// A folder holds a Core ML Nemotron 3.5 bundle (FluidAudio's layout: one folder per chunk size; its metadata lists the
/// language prompts, which the English model's doesn't).
pub fn coreml(model: &std::path::Path) -> bool {
    (model.join("encoder.mlmodelc").is_dir() && std::fs::read_to_string(model.join("metadata.json")).is_ok_and(|m| m.contains("\"prompt_dictionary\"")))
        || ultra(model)
}

/// A folder holds Parakeet Ultra as Core ML (FluidInference/parakeet-ultra-coreml), heard a sentence at a time by the Core ML
/// engine (coreml-speech ultra.swift).
pub fn ultra(model: &std::path::Path) -> bool {
    model.join("JointDecisionv3.mlmodelc").is_dir() && model.join("Encoder.mlmodelc").is_dir()
}

/// A folder brings its own engine program (`engine`, speaking the speech helpers' protocol, as scripts/lab/ultra_speech.py
/// does for Parakeet Ultra): Kairo starts it with the folder and the service's language.
pub fn own_engine(model: &std::path::Path) -> Option<PathBuf> {
    Some(model.join("engine")).filter(|e| e.is_file())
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
    if let Some(label) = dir().and_then(|d| std::fs::read_to_string(d.join(name).join("label.txt")).ok()) {
        return label.trim().to_string();
    }
    if dir().is_some_and(|d| crate::lab_ultra::is_ultra(&d.join(name))) {
        return "Parakeet Ultra (ONNX, CPU)".into();
    }
    if dir().is_some_and(|d| ultra(&d.join(name))) {
        return "Parakeet Ultra (Core ML, Neural Engine)".into();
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

/// What the next Start listens with, in a Lab build: "nemotron" or a test model's folder.
pub enum Choice {
    Nemotron,
    Model(PathBuf, String),
}

pub async fn choice(app: &Shared) -> Option<Choice> {
    let d = dir()?;
    match app.settings.str("labSpeechModel").await.as_deref() {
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
    list.extend(folders().into_iter().map(|f| json!({ "id": f, "label": label(&f) })));
    let chosen = app.settings.str("labSpeechModel").await.unwrap_or_else(|| "nemotron".into());
    Json(json!({ "enabled": true, "models": list, "chosen": chosen }))
}

async fn choose(State(app): State<Shared>, Json(b): Json<Value>) -> Json<Value> {
    let id = b["id"].as_str().unwrap_or("nemotron").to_string();
    let known = id == "nemotron" || folders().contains(&id);
    if dir().is_none() || !known {
        return Json(json!({ "ok": false }));
    }
    let mut m = serde_json::Map::new();
    m.insert("labSpeechModel".into(), json!(id));
    app.settings.merge(m).await;
    // Chosen while listening offline: the engine is swapped now, the input left open (it feeds whichever engine is running).
    let mut listening = app.listening.lock().await;
    let swapped = if let Some(s) = listening.take() {
        s.stop().await;
        match crate::offline::start(app.clone()).await {
            Ok(session) => {
                *listening = Some(session);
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
