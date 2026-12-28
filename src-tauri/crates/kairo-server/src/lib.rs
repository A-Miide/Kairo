//! Kairo's backend: the HTTP routes and WebSocket the UI talks to (the same
//! contract the Node server served), the speech engines, detection and
//! outputs. Runs inside the Tauri app, or on its own for development
//! (`cargo run -p kairo-server`).

/// A file Kairo hosts itself, by its place under the repository's releases
/// ("offline-model-v1/<file>"): the one base every Kairo-hosted download
/// address is built from. `scripts/check-downloads.sh` (CI) checks each one is there.
#[macro_export]
macro_rules! kairo_download {
    ($path:literal) => {
        concat!("https://github.com/A-Miide/Kairo/releases/download/", $path)
    };
}

pub mod accuracy;
pub mod audio_stats;
pub mod awake;
pub mod bible;
pub mod capability;
pub mod config;
pub mod documents;
mod engine_choice;
pub mod detect;
pub mod hub;
pub mod meaning_multi;
pub mod interpretation;
mod clock;
mod kept;
mod learned;
mod lab;
mod lab_qwen3;
mod lab_ultra;
mod library;
mod media;
mod media_lanes;
mod backgrounds;
mod file_author;
mod inbox;
mod import;
mod installer;
mod bible_packs;
mod bible_import;
mod api_bible;
pub mod notes;
pub mod notes_writer;
pub mod offline;
pub mod coreml_encoder;
pub mod proc;
// Mapped weights are only used where they can be locked in memory (macOS so far; offline::map_weights).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod onnx_weights;
mod mt;
mod native_audio;
#[cfg(windows)]
mod wasapi_raw;
mod obs;
#[cfg(unix)]
pub mod one_copy;
mod output_links;
mod pdf;
pub mod easyworship;
pub mod propresenter;
mod pdf_metrics;
mod person_finder;
mod qr;
mod music;
mod report;
mod routes;
mod routes_library;
mod routes_misc;
mod routes_video_control;
mod service_bible;
mod service_report;
mod translate;
pub mod util;
pub mod settings;
mod spoken;
mod video;
mod video_control;
mod ndi_runtime;
mod lighting;
mod mood;
mod lighting_discovery;
mod lighting_library;
mod lighting_usb;
mod live_stats;
pub mod link;
mod osc;
mod guide;
mod midi;
mod midi_out;
mod midi_rules;
mod overlays;
mod playlists;
pub mod mcp;
mod photo_select;
mod related;
mod text_reader;
mod stream_check;
mod ws;

use std::sync::{Arc, OnceLock, RwLock};

use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::middleware::{self, Next};
use axum::response::Response;
use serde_json::json;

pub use config::Config;

use bible::Bible;
use detect::{Detector, Presentation};
use hub::Hub;
use settings::Settings;

pub struct App {
    pub cfg: Config,
    pub settings: Settings,
    pub hub: Arc<Hub>,
    /// Built in the background at startup; `None` until the engine is ready.
    pub bible: OnceLock<Arc<Bible>>,
    pub detector: OnceLock<Detector>,
    pub presentation: Arc<RwLock<Presentation>>,
    /// Where microphone audio goes while a speech engine is listening.
    pub audio: tokio::sync::Mutex<Option<tokio::sync::mpsc::Sender<bytes::Bytes>>>,
    pub listening: tokio::sync::Mutex<Option<offline::Session>>,
    /// The sound input captured here (native_audio.rs) while listening, when the page asked for it.
    pub(crate) capture: std::sync::Mutex<Option<native_audio::Capture>>,
    /// The Settings meter's capture while not listening (levels only).
    pub(crate) capture_preview: std::sync::Mutex<Option<native_audio::Capture>>,
    pub(crate) keep_awake: std::sync::Mutex<Option<awake::KeepAwake>>,
    pub(crate) songs: library::Songs,
    pub(crate) triggers: Arc<library::Triggers>,
    pub(crate) segments: library::Segments,
    pub(crate) media: Arc<media::Media>,
    pub(crate) overlays: overlays::Overlays,
    pub(crate) video: Arc<video::Video>,
    pub(crate) obs: obs::Obs,
    /// The video switcher and PTZ cameras (video_control.rs).
    pub(crate) video_control: video_control::VideoControl,
    /// The view keys of the links for OBS (output_links.rs).
    pub(crate) links: output_links::Links,
    pub(crate) translator: translate::Translator,
    pub(crate) meaning: std::sync::RwLock<Option<Arc<kairo_semantic::MeaningService>>>,
    pub(crate) log: detect::Log,
    /// Linked PCs: one director, workers that prepare for it (link/mod.rs).
    pub link: link::Link,
}

pub type Shared = Arc<App>;

impl App {
    pub fn meaning_ready(&self) -> bool {
        self.meaning.read().unwrap_or_else(std::sync::PoisonError::into_inner).is_some()
    }

    pub fn ready(&self) -> Option<(&Arc<Bible>, &Detector)> {
        Some((self.bible.get()?, self.detector.get()?))
    }

    /// Settings the decisions depend on, re-read after every change.
    pub async fn refresh_presentation(&self) {
        let s = &self.settings;
        let p = Presentation {
            translation: s.str("translation").await.unwrap_or_else(|| "KJV".into()),
            language: s.str("bibleLanguage").await.unwrap_or_else(|| "en".into()),
            auto_send: s.bool("autoSend").await != Some(false),
            hold: s.bool("autoSend").await == Some(false) && s.bool("videoDirector").await == Some(true),
            director: s.bool("videoDirector").await == Some(true),
        };
        let (auto_send, auto_correct) = (p.auto_send, s.bool("autoCorrect").await != Some(false));
        *self.presentation.write().unwrap_or_else(std::sync::PoisonError::into_inner) = p;
        if let Some(d) = self.detector.get() {
            d.configure(move |c| {
                c.auto_send = auto_send;
                c.auto_correct = auto_correct;
            });
        }
    }
}

/// Serves until the process ends.
/// The server running in this process, for shutdown.
static RUNNING: OnceLock<Shared> = OnceLock::new();

/// Stops the cameras Kairo is moving and the sound input before the app exits. Quitting while it ran crashed Kairo (4.2.3,
/// 2026-10-28): exit tore down the process's statics under the capture thread, which then
/// aborted. Bounded, so a stuck input can't hold up quitting.
pub fn shutdown() {
    let Some(app) = RUNNING.get() else { return };
    app.video_control.control.quit();
    let captures: Vec<native_audio::Capture> = [&app.capture, &app.capture_preview].into_iter().filter_map(|c| c.lock().unwrap_or_else(|p| p.into_inner()).take()).collect();
    if captures.is_empty() {
        return;
    }
    let (done, wait) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        captures.into_iter().for_each(native_audio::Capture::stop);
        let _ = done.send(());
    });
    let _ = wait.recv_timeout(std::time::Duration::from_millis(1500));
}

pub async fn serve(cfg: Config) -> anyhow::Result<()> {
    routes::set_debug_log_path(cfg.app_data_dir.join("debug.log"));
    // An internal error leaves a small crash file the Report window can offer (report.rs).
    report::install_crash_hook(cfg.app_data_dir.clone());
    interpretation::set_model_path(cfg.db_dir.parent().map(|d| d.join("vad/silero_vad.onnx")).unwrap_or_default());
    let settings = Settings::load(cfg.app_data_dir.join("settings.json"));
    let hub = Arc::new(Hub::new());
    // One Kairo folder in Documents (documents.rs); before the media folders are read, so their places follow.
    if let Some(home) = util::home_dir() {
        documents::migrate(&home, &cfg.app_data_dir);
    }
    let triggers = Arc::new(library::Triggers::open(&cfg.app_data_dir, hub.clone()));
    let app: Shared = Arc::new(App {
        cfg: cfg.clone(),
        settings,
        songs: library::Songs::open(&cfg.app_data_dir),
        segments: library::Segments::open(&cfg.app_data_dir, triggers.clone()),
        triggers,
        media: media::Media::open(&cfg.app_data_dir, &cfg.ui_dir, hub.clone()),
        overlays: overlays::Overlays::open(&cfg.app_data_dir),
        video: video::Video::open(&cfg.app_data_dir, &cfg.ui_dir),
        obs: obs::Obs::new(),
        video_control: Default::default(),
        links: output_links::Links::open(&cfg.app_data_dir),
        translator: translate::Translator::default(),
        meaning: std::sync::RwLock::new(None),
        log: Default::default(),
        link: link::Link::open(&cfg.app_data_dir, link::Link::default_port()),
        hub,
        bible: OnceLock::new(),
        detector: OnceLock::new(),
        presentation: Arc::new(RwLock::new(Presentation::default())),
        audio: tokio::sync::Mutex::new(None),
        listening: tokio::sync::Mutex::new(None),
        capture: std::sync::Mutex::new(None),
        capture_preview: std::sync::Mutex::new(None),
        keep_awake: std::sync::Mutex::new(None),
    });
    let _ = RUNNING.set(app.clone());
    link::Link::start(&app);
    app.refresh_presentation().await;
    tokio::spawn(osc::run(app.clone()));
    tokio::spawn(midi::run(app.clone()));
    lighting::load(&app).await;
    tokio::spawn(lighting::run(app.clone()));
    tokio::spawn(video_control::run(app.clone()));
    video_control::load(&app).await;
    audio_stats::spawn_reporter(app.clone());
    let other_model = match lab::choice(&app).await {
        Some(lab::Choice::Model(dir, _)) if lab::coreml(&dir) && lab::own_engine(&dir).is_none() => Some(dir),
        _ => (engine_choice::now(&app).listen == engine_choice::Engine::Ultra).then(|| engine_choice::ultra_dir(&app)),
    };
    offline::prepare_at_launch(app.clone(), other_model);
    engine_choice::follow(app.clone());
    // After the launch load is under way, so the guide's own engine waits for it (offline::wait_prepared).
    tokio::spawn(guide::run(app.clone()));
    // Motion backgrounds saved data uses come down quietly once the app has started (they are no longer inside it).
    app.media.backgrounds.fetch_used_at_launch(cfg.app_data_dir.clone());
    // Singing heard in the room (a sound classifier beside the speech detector), when installed.
    music::start(&cfg.db_dir.parent().map(|d| d.join("vad/yamnet.onnx")).unwrap_or_default(), app.clone());
    let obs_app = app.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        routes_misc::connect_obs(&obs_app).await;
        follow_screen_in_obs(obs_app).await;
    });

    // The engine's knowledge takes a moment: listen first, announce readiness after.
    LOADING.send_replace(true);
    let starting = app.clone();
    let rt = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        let t = std::time::Instant::now();
        let db = &starting.cfg.db_dir;
        // Matched against the KJV and the Bible of the service's spoken language (service_bible.rs).
        let spoken = rt.block_on(starting.settings.str("sttLanguage")).unwrap_or_else(|| "en-US".into());
        let (k, lang, from) = match service_bible::build(&starting, &spoken) {
            Ok(built) => built,
            Err(e) => {
                eprintln!("[Server] Bible data unavailable: {e}");
                LOADING.send_replace(false);
                starting.hub.broadcast(json!({ "type": "worker-error", "error": e.to_string() }));
                return;
            }
        };
        service_bible::built(&from);
        let k = Arc::new(k);
        // The modern wording the meaning models rerank with: the BSB, in whatever language the service is.
        let modern = service_bible::english_modern(&k.corpus, db).unwrap_or_else(|| k.corpus.kjv().clone());
        let bible = Arc::new(Bible::new(k, modern, db.clone(), starting.cfg.app_data_dir.join("packs")));
        let p = starting.presentation.read().unwrap_or_else(std::sync::PoisonError::into_inner).clone();
        let cfg = kairo_detect::engine::Config { auto_send: p.auto_send, lang, hidden_offers: detect::hidden_offers(), ..Default::default() };
        let detector = Detector::start(bible.clone(), starting.hub.clone(), cfg, starting.presentation.clone(), rt.clone(), starting.log.clone());
        let (a, h) = (starting.clone(), rt);
        let (a2, h2, h3) = (a.clone(), h.clone(), h.clone());
        detector.on_translation(move |code, heard, read| {
            let (a, code) = (a.clone(), code.to_string());
            h.spawn(async move { routes::spoken_translation(&a, &code, heard, read).await });
        });
        spoken::on_restore(move |code| {
            let a = a2.clone();
            h2.spawn(async move { routes::restore_translation(&a, code).await });
        });
        learned::start(&starting.cfg.app_data_dir, bible.clone(), detector.clone());
        detect::load_song_pack(&starting.cfg.ui_dir, &starting.cfg.app_data_dir, &detector);
        h3.spawn(detect::update_song_pack(starting.cfg.app_data_dir.clone(), detector.clone()));
        let _ = starting.bible.set(bible);
        let _ = starting.detector.set(detector);
        LOADING.send_replace(false);
        // Chapters of a Bible the church connected through API.Bible are fetched as verses are shown.
        let for_api = starting.clone();
        h3.spawn(async move {
            api_bible::start(&for_api);
            routes::drop_missing_translation(&for_api).await;
        });
        eprintln!("[Server] Detection engine ready in {:.1}s (reference + verbatim + stream + fingerprint).", t.elapsed().as_secs_f32());
        starting.hub.broadcast(json!({ "type": "worker-ready" }));
        // The meaning model that fits the service language: the multilingual one when it is installed.
        let spoken = h3.block_on(starting.settings.str("sttLanguage")).unwrap_or_else(|| "en-US".into());
        load_meaning(&starting, meaning_multi::serves(&spoken) && meaning_multi::present(&meaning_multi::dir(&starting)));
    });

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", cfg.port)).await?;
    let router = media_lanes::open(router(&app), cfg.port).await;
    mcp::announce(&cfg);
    // What this computer is, once per start, in the console and in the saved log, so any log says which machine it came from.
    let capability = capability::detect();
    eprintln!("{}", capability::log_line(&capability));
    routes::write_debug_global("server:capability", serde_json::json!({ "capability": capability, "suited_to": capability::tier(&capability) }));
    eprintln!("[Server] Listening on http://127.0.0.1:{}{}", cfg.port, if cfg.auth_required() { " (token required)" } else { "" });
    axum::serve(listener, router).await?;
    Ok(())
}

/// Every route, behind the guards: the auth guard first, then this computer's names only, the page policy.
pub(crate) fn router(app: &Shared) -> axum::Router {
    routes::router().merge(routes_library::router()).merge(overlays::router()).merge(lighting::router()).merge(lighting_library::router()).merge(midi_out::router()).merge(link::router()).merge(routes_misc::router()).merge(routes_video_control::router()).merge(lab::router()).merge(live_stats::router()).merge(related::router()).merge(playlists::router()).merge(kept::router()).merge(inbox::router(app)).merge(mcp::ui_router()).merge(output_links::router()).merge(photo_select::router()).merge(text_reader::router())
        .layer(middleware::from_fn(once_loaded))
        .layer(middleware::from_fn_with_state(app.clone(), auth))
        // The assistant connection checks its own key, not the page's token (mcp.rs).
        .merge(mcp::router())
        .layer(middleware::from_fn(local_host_only))
        .layer(middleware::from_fn(page_policy))
        // A request that panics answers 500 instead of dropping the
        // connection; shared state stays usable (locks recover from a
        // panic — `unwrap_or_else(PoisonError::into_inner)` throughout).
        .layer(tower_http::catch_panic::CatchPanicLayer::custom(|_: Box<dyn std::any::Any + Send>| {
            util::internal("Kairo hit a fault answering that request. Try again; the rest keeps working.")
        }))
        // Kairo's own pages load from this server and call it at the same address, so nothing
        // needs other sites' requests answered. Permissive CORS let any web page open in a
        // browser read files the token doesn't cover (pictures in the media folders).
        .layer(
            tower_http::cors::CorsLayer::new()
                .allow_origin(
                    [format!("http://127.0.0.1:{}", app.cfg.port), format!("http://localhost:{}", app.cfg.port)]
                        .into_iter()
                        .filter_map(|o| o.parse::<axum::http::HeaderValue>().ok())
                        .collect::<Vec<_>>(),
                )
                .allow_methods(tower_http::cors::Any)
                .allow_headers(tower_http::cors::Any),
        )
        // Ordinary requests are small; the routes that take files set their own, larger limit.
        .layer(axum::extract::DefaultBodyLimit::max(MAX_JSON_BODY))
        .with_state(app.clone())
}

/// What goes on screen is written into OBS's text source, and cleared with it.
async fn follow_screen_in_obs(app: Shared) {
    let mut rx = app.hub.subscribe();
    loop {
        let m = match rx.recv().await {
            Ok(m) => m,
            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
            Err(_) => return,
        };
        // Only what goes on screen or comes off it matters here: skip transcripts and the meter
        // (several a second) before parsing them.
        if !m.contains("\"detection\"") && !m.contains("\"clear-layer\"") {
            continue;
        }
        if !app.obs.connected().await {
            continue;
        }
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&m) else { continue };
        let source = app.settings.str("obsTextSource").await.unwrap_or_else(|| "Scripture".into());
        match v["type"].as_str() {
            Some("detection") if v["target"] == "viewer" => {
                let auto = app.presentation.read().unwrap_or_else(std::sync::PoisonError::into_inner).auto_send;
                if v["method"] != "service" && !auto {
                    continue;
                }
                let verse = &v["verses"][0];
                let t = app.settings.str("translation").await.unwrap_or_else(|| "KJV".into());
                let text = format!("{}\n{} ({t})", verse["text"].as_str().unwrap_or(""), verse["reference"].as_str().unwrap_or(""));
                app.obs.set_text(&source, &text).await;
            }
            Some("clear-layer") if matches!(v["layer"].as_str(), Some("slide") | Some("all")) => app.obs.set_text(&source, "").await,
            _ => {}
        }
    }
}

/// Which meaning model is loaded: `Some(true)` the multilingual one, `Some(false)` the English one.
static MEANING_MULTI: std::sync::Mutex<Option<bool>> = std::sync::Mutex::new(None);

pub(crate) fn meaning_is_multi() -> Option<bool> {
    *crate::util::lock(&MEANING_MULTI)
}

/// The meaning models (embedding model, verse index, cross-encoder): the
/// paraphrase and meaning paths turn on once they're loaded. `multi`: the multilingual model for a
/// service in another language (no cross-encoder; see `meaning_multi`), else the English one. Loading
/// one replaces the other, so only one is in memory.
pub(crate) fn load_meaning(app: &Shared, multi: bool) {
    use kairo_semantic::{Embedder, EmbedderConfig, MeaningService, Pooling, Reranker, RerankerConfig, VerseIndex};
    let t = std::time::Instant::now();
    // The models' thread pools are started here and keep this priority.
    let _below = crate::util::below_speech();
    let db = &app.cfg.db_dir;
    let multi_dir = crate::meaning_multi::dir(app);
    // bge-small-en-v1.5 (int8, 34 MB): as good as the 207 MB EmbeddingGemma on the
    // sermons, at half the search time.
    let bge = db.join("model/Xenova/bge-small-en-v1.5");
    let cfg = if multi {
        EmbedderConfig {
            name: "e5-small".into(),
            model: multi_dir.join("model.onnx"),
            tokenizer: multi_dir.join("tokenizer.json"),
            pooling: Pooling::Mean,
            query_prefix: "query: ".into(),
            document_prefix: "passage: ".into(),
            truncate_dims: 0,
            max_tokens: 256,
            threads: 0,
        }
    } else {
        EmbedderConfig {
            name: "bge-small".into(),
            model: bge.join("onnx/model_quantized.onnx"),
            tokenizer: bge.join("tokenizer.json"),
            pooling: Pooling::Cls,
            query_prefix: "Represent this sentence for searching relevant passages: ".into(),
            document_prefix: String::new(),
            truncate_dims: 0,
            max_tokens: 256,
            threads: 0,
        }
    };
    let index_name = format!("verse_index.{}.kvx", cfg.name);
    let thresholds = kairo_detect::engine::MeaningThresholds::for_embedder(&cfg.name);
    let embedder = match Embedder::load(cfg) {
        Ok(e) => e,
        Err(e) => {
            eprintln!("[Server] Meaning model unavailable ({e}) — meaning-based detection off.");
            return;
        }
    };
    let built = if multi { multi_dir.join("verse_index.kvx") } else { app.cfg.app_data_dir.join("models").join(&index_name) };
    let verses = app.bible.get().map_or(0, |b| b.k().corpus.len());
    // An index built for another numbering of the Bible would point at the wrong verses.
    let fits = |i: VerseIndex| if i.len() == verses { Ok(i) } else { Err(()) };
    let bundled = if multi { built.clone() } else { db.join(&index_name) };
    let index = match VerseIndex::load(&bundled).map_err(|_| ()).and_then(fits).or_else(|_| VerseIndex::load(&built).map_err(|_| ()).and_then(fits)) {
        Ok(i) => i,
        Err(_) => {
            let Some(bible) = app.bible.get() else { return };
            eprintln!("[Server] Building the verse index (first run, a few minutes)…");
            let cache = app.cfg.app_data_dir.join("models");
            let k = bible.k();
            let b = kairo_semantic::Builder { embedder: &embedder, corpus: &k.corpus, cache_dir: cache };
            match b.build(&[k.corpus.kjv()], |_, _, _| {}) {
                Ok(i) => {
                    if let Err(e) = std::fs::create_dir_all(built.parent().unwrap_or(db)).map_err(|e| e.to_string()).and_then(|()| i.save(&built).map_err(|e| e.to_string())) {
                        eprintln!("[Server] The verse index couldn't be saved to {} ({e}); it is built again next start.", built.display());
                    }
                    i
                }
                Err(e) => {
                    eprintln!("[Server] Verse index build failed ({e}) — meaning-based detection off.");
                    return;
                }
            }
        }
    };
    // The 6-layer cross-encoder: the 12-layer one was most of Kairo's own CPU in a service. On
    // the dev sermons (replay, CPU transcripts, 2026-10-30) the 6-layer found the same 67/82 with
    // the same 3 wrong, and offered 10 of the missed 15 to the 12-layer's 9, in half the time.
    // The multilingual model has none: the cross-encoder only reads English.
    let reranker = if multi {
        None
    } else {
        let rr_dir = db.join("reranker_model/Xenova/ms-marco-MiniLM-L-6-v2");
        Reranker::load(RerankerConfig { name: "minilm-l6".into(), model: rr_dir.join("onnx/model_int8.onnx"), tokenizer: rr_dir.join("tokenizer.json"), max_tokens: 256, threads: 0 }).ok()
    };
    let Some((bible, detector)) = app.ready() else { return };
    let m = Arc::new(MeaningService::new(embedder, index, reranker, bible.k().corpus.kjv().clone(), vec![bible.modern.clone()]));
    // Cosines differ between embedders: the thresholds go with the model, ahead of it.
    detector.configure(move |c| c.meaning_thresholds = thresholds);
    detector.meaning_ready(m.clone());
    // The old model is let go here: nothing else holds it once the detector's thread has taken this one.
    *app.meaning.write().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(m);
    *crate::util::lock(&MEANING_MULTI) = Some(multi);
    eprintln!("[Server] Meaning-based detection ready in {:.1}s ({}).", t.elapsed().as_secs_f32(), if multi { "multilingual" } else { "English" });
}

/// Largest ordinary JSON request body.
pub(crate) const MAX_JSON_BODY: usize = 64 * 1024 * 1024;
/// Largest upload sent the old way, as base64 inside JSON (about 380 MB of file). The body is held
/// whole while it is decoded to disk; a bigger file goes as a raw body (util::Incoming), which
/// streams to disk.
pub(crate) const MAX_JSON_UPLOAD: usize = 512 * 1024 * 1024;

/// The server listens on this computer only, so every real request names it: 127.0.0.1,
/// localhost or [::1]. Any other Host is a web page that pointed its own name at 127.0.0.1 (DNS
/// rebinding) to read the files served without a token (media pictures and videos). A request
/// with no Host at all (a plain HTTP/1.0 client on this computer) is let through.
async fn local_host_only(req: Request, next: Next) -> Response {
    let host = req.headers().get(axum::http::header::HOST).and_then(|h| h.to_str().ok()).map(str::to_string).or_else(|| req.uri().host().map(str::to_string));
    match host {
        Some(h) if !is_local_host(&h) => crate::util::error(StatusCode::FORBIDDEN, "forbidden_host", "This server answers only requests addressed to this computer."),
        _ => next.run(req).await,
    }
}

/// What Kairo's own pages may load: scripts only from this server (no outside script can be
/// pulled in by an imported file), no plugins, no `<base>` redirects. Pictures and media may still
/// come from the web, since themes and decks can point at them.
const PAGE_POLICY: &str = "default-src 'self'; \
    script-src 'self' 'unsafe-inline'; \
    style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; \
    font-src 'self' data: https://fonts.gstatic.com; \
    img-src 'self' data: blob: https: http://127.0.0.1:* http://localhost:*; \
    media-src 'self' data: blob: mediastream: https: http://127.0.0.1:* http://localhost:*; \
    connect-src 'self' ws://127.0.0.1:* ws://localhost:* http://127.0.0.1:* http://localhost:* https: ipc: http://ipc.localhost; \
    worker-src 'self' blob:; frame-src 'self' blob:; object-src 'none'; base-uri 'self'";

async fn page_policy(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let html = res.headers().get(axum::http::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).is_some_and(|v| v.starts_with("text/html"));
    if html {
        res.headers_mut().insert(axum::http::header::CONTENT_SECURITY_POLICY, axum::http::HeaderValue::from_static(PAGE_POLICY));
    }
    res
}

fn is_local_host(host: &str) -> bool {
    let name = if let Some(rest) = host.strip_prefix('[') {
        rest.split_once(']').map_or(rest, |(n, _)| n)
    } else {
        host.rsplit_once(':').filter(|(_, port)| port.bytes().all(|b| b.is_ascii_digit())).map_or(host, |(n, _)| n)
    };
    name.eq_ignore_ascii_case("localhost") || name == "127.0.0.1" || name == "::1"
}

fn is_static_asset(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    path == "/"
        || ["html", "css", "js", "mjs", "map", "png", "jpg", "jpeg", "webp", "gif", "svg", "ico", "woff", "woff2", "ttf", "otf"]
            .iter()
            .any(|ext| lower.ends_with(&format!(".{ext}")))
}

/// Whether the Bible and the detector are still loading (`serve`).
static LOADING: std::sync::LazyLock<tokio::sync::watch::Sender<bool>> = std::sync::LazyLock::new(|| tokio::sync::watch::channel(false).0);
/// The longest a request waits for them: after that it is answered as it can be.
const LOADING_AT_MOST: std::time::Duration = std::time::Duration::from_secs(20);

/// The window opens while the Bible loads (about 3 seconds): what the page asks for meanwhile waits here, so nothing it sends at
/// the start is refused or lost. The page's own files and what it keeps (kept.rs) are answered at once, for the window to show.
async fn once_loaded(req: Request, next: Next) -> Response {
    let path = req.uri().path();
    let socket = req.headers().contains_key(axum::http::header::UPGRADE);
    if socket || (path.starts_with("/api/") && path != "/api/kept" && !is_static_asset(path)) {
        let mut loading = LOADING.subscribe();
        let _ = tokio::time::timeout(LOADING_AT_MOST, loading.wait_for(|on| !on)).await;
    }
    next.run(req).await
}

/// The one place that decides who may do what. Every request carries the page token (header or
/// `?token=`), except `/health` and reading the UI's own files (the output page itself included);
/// a link for OBS carries its output's view key (`?view=`) instead, which reads that output's
/// socket and media and nothing else
/// (output_links.rs `view_access`). The WebSocket upgrade on `/` needs one or the other. What was
/// allowed goes on the request (`output_links::Access`) for the routes that serve both.
async fn auth(State(app): State<Shared>, mut req: Request, next: Next) -> Response {
    use output_links::Access;
    if !app.cfg.auth_required() {
        req.extensions_mut().insert(Access::Full);
        return next.run(req).await;
    }
    let path = req.uri().path().to_string();
    let query = req.uri().query().unwrap_or("").to_string();
    let upgrade = path == "/" && req.headers().get(axum::http::header::UPGRADE).and_then(|h| h.to_str().ok()).is_some_and(|h| h.eq_ignore_ascii_case("websocket"));
    if path == "/health" {
        return next.run(req).await;
    }
    if token_from(req.headers(), req.uri()).is_some_and(|t| mcp::same_secret(&t, &app.cfg.token)) {
        req.extensions_mut().insert(Access::Full);
        return next.run(req).await;
    }
    // Reading the UI's files (and media images, which the pages reference
    // by address) needs no token; changing or deleting anything always does
    // — a DELETE to /api/media/bin/<name>.png used to pass as an "asset".
    let reading = matches!(*req.method(), axum::http::Method::GET | axum::http::Method::HEAD);
    if reading && !upgrade && is_static_asset(&path) {
        return next.run(req).await;
    }
    if let Some(key) = query_param(&query, "view") {
        return match output_links::view_access(&app, &key, req.method(), &path, &query, upgrade).await {
            Ok(access) => {
                req.extensions_mut().insert(access);
                next.run(req).await
            }
            Err(refused) => refused,
        };
    }
    crate::util::error(StatusCode::UNAUTHORIZED, "unauthorized", "This request needs Kairo's access token.")
}

pub(crate) fn token_from(headers: &axum::http::HeaderMap, uri: &axum::http::Uri) -> Option<String> {
    if let Some(b) = headers.get("authorization").and_then(|h| h.to_str().ok()).and_then(|h| h.strip_prefix("Bearer ")) {
        return Some(b.to_string());
    }
    query_param(uri.query().unwrap_or(""), "token")
}

pub(crate) fn query_param(query: &str, key: &str) -> Option<String> {
    query.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
        (k == key).then(|| percent_decode(v))
    })
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'%' if i + 2 < b.len() => {
                // Bytes, not a str slice: "%é" must not split a character (a panic).
                if let Some(x) = std::str::from_utf8(&b[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()) {
                    out.push(x);
                    i += 3;
                    continue;
                }
                out.push(b'%');
            }
            b'+' => out.push(b' '),
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod auth_tests {
    #[test]
    fn only_this_computers_names_pass_the_host_check() {
        for ok in ["127.0.0.1:7777", "localhost:7777", "LOCALHOST", "[::1]:7777", "127.0.0.1"] {
            assert!(super::is_local_host(ok), "{ok}");
        }
        for bad in ["evil.example:7777", "192.168.1.5:7777", "127.0.0.1.evil.example", "localhost.evil.example:7777", "[::2]:7777"] {
            assert!(!super::is_local_host(bad), "{bad}");
        }
    }

    /// A script or a picture the page asks for by its address can't carry the page token: a type missing from the list is
    /// refused in the installed app only, where a token is set.
    #[test]
    fn every_file_the_page_loads_by_address_needs_no_token() {
        let mut folders = vec![std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../src")];
        let mut seen = 0;
        while let Some(dir) = folders.pop() {
            for entry in std::fs::read_dir(&dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    folders.push(path);
                    continue;
                }
                let kind = path.extension().and_then(|e| e.to_str()).unwrap_or("");
                // Licences and notes, and data the page fetches with its token.
                if matches!(kind, "" | "md" | "json" | "pack" | "version") || path.file_name().is_some_and(|n| n.to_string_lossy().starts_with("LICENSE")) {
                    continue;
                }
                seen += 1;
                assert!(super::is_static_asset(&path.to_string_lossy()), "{} is refused without a token", path.display());
            }
        }
        assert!(seen > 200, "found only {seen} files");
    }

    #[test]
    fn decoding_a_malformed_address_never_panics() {
        assert_eq!(super::percent_decode("a%20b"), "a b");
        assert_eq!(super::percent_decode("%é"), "%é");
        assert_eq!(super::percent_decode("50%"), "50%");
    }
}

#[cfg(test)]
mod loading_tests {
    use super::*;
    use tower::ServiceExt;

    #[tokio::test]
    async fn requests_wait_while_the_bible_loads_and_the_window_can_still_open() {
        let dir = util::test_util::temp_dir("loading");
        let app = util::test_util::app(&dir, dir.clone());
        let ask = |path: &'static str| {
            let req = axum::http::Request::get(path).header("authorization", "Bearer page-token").header("host", "127.0.0.1:7777");
            router(&app).oneshot(req.body(axum::body::Body::empty()).unwrap())
        };
        let soon = std::time::Duration::from_millis(100);
        LOADING.send_replace(true);
        let mut settings = std::pin::pin!(ask("/api/settings"));
        assert!(tokio::time::timeout(soon, &mut settings).await.is_err(), "settings wait for the Bible");
        for open in ["/health", "/api/kept"] {
            assert_eq!(tokio::time::timeout(soon * 20, ask(open)).await.expect(open).unwrap().status(), StatusCode::OK, "{open} is answered at once");
        }
        LOADING.send_replace(false);
        assert_eq!(tokio::time::timeout(soon * 20, settings).await.expect("answered once loaded").unwrap().status(), StatusCode::OK);
        std::fs::remove_dir_all(&dir).ok();
    }
}
