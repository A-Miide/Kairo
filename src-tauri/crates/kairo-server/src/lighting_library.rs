//! The light library: fixture definitions the volunteer brought in (kairo-lighting's `ofl`), kept
//! in `lighting-fixtures.json` in the app's data folder and searched by maker and model.
//!
//! Nothing is bundled (docs/THIRD_PARTY.md): a definition arrives as a file, a folder of files, or the
//! library's zip, through the two import routes below. The Open Fixture Library's own layout is
//! understood (`fixtures/<maker>/<model>.json`, with `manufacturers.json` giving the makers' names).

use std::collections::BTreeSet;
use std::sync::Mutex;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::routing::{get, post};
use axum::{Json, Router};
use kairo_lighting::ofl::{self, Definition};
use serde::Serialize;
use serde_json::{json, Value};

use crate::util::{bad_request, internal};
use crate::Shared;

const FILE: &str = "lighting-fixtures.json";
/// Most definitions kept, the longest file read, and how many files one request may carry.
pub const MAX_DEFINITIONS: usize = 10_000;
const MAX_FILE_BYTES: usize = 1 << 20;
const MAX_FILES: usize = 5_000;
const MAX_RESULTS: usize = 40;

static LIBRARY: Mutex<Option<Vec<Definition>>> = Mutex::new(None);

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Report {
    pub added: usize,
    pub updated: usize,
    /// Files that were fixtures but could not be used, and files that weren't fixtures at all.
    pub skipped: usize,
    pub ignored: usize,
    /// The first few reasons, "Mega Par: it has nothing Kairo can set".
    pub problems: Vec<String>,
}

fn path_of(app: &Shared) -> std::path::PathBuf {
    app.cfg.app_data_dir.join(FILE)
}

/// Runs `f` on the library, reading it from the disk the first time.
fn with_library<T>(app: &Shared, f: impl FnOnce(&mut Vec<Definition>) -> T) -> T {
    let mut g = crate::util::lock(&LIBRARY);
    let all = g.get_or_insert_with(|| crate::util::read_store(&path_of(app), |b| serde_json::from_slice::<Vec<Definition>>(b).ok()).unwrap_or_default());
    f(all)
}

/// The definition with this id, for adding a light.
pub fn find(app: &Shared, id: &str) -> Option<Definition> {
    with_library(app, |all| all.iter().find(|d| d.id == id).cloned())
}

/// A file's name and its text, from a request or a zip.
pub type File = (String, String);

/// Reads definitions out of `files` into `all`. Paths use `/`; the folder a file sits in is its maker.
pub fn import(all: &mut Vec<Definition>, files: &[File]) -> Report {
    let mut report = Report::default();
    let usable = |p: &str| !p.split('/').any(|c| c.starts_with('.') || c == "__MACOSX" || c == "node_modules");
    let makers = files.iter().filter(|(p, _)| p.rsplit('/').next() == Some("manufacturers.json") && usable(p)).map(|(_, t)| ofl::manufacturers(t)).fold(std::collections::BTreeMap::new(), |mut a, m| {
        a.extend(m);
        a
    });
    for (path, text) in files {
        let path = path.replace('\\', "/");
        let name = path.rsplit('/').next().unwrap_or("");
        if !name.to_lowercase().ends_with(".json") || name == "manufacturers.json" || !usable(&path) {
            report.ignored += 1;
            continue;
        }
        let parts: Vec<&str> = path.split('/').filter(|c| !c.is_empty()).collect();
        let stem = name.rsplit_once('.').map_or(name, |(s, _)| s);
        let folder = if parts.len() >= 2 { parts[parts.len() - 2] } else { "" };
        let maker = makers.get(folder).cloned().unwrap_or_else(|| ofl::pretty(folder));
        let key = if folder.is_empty() { stem.to_string() } else { format!("{folder}/{stem}") };
        // Files that are not fixtures (a package file, a schema) are not worth a line.
        let fixture_like = text.contains("availableChannels");
        if text.len() > MAX_FILE_BYTES || !fixture_like {
            if fixture_like { report.skipped += 1 } else { report.ignored += 1 }
            continue;
        }
        match ofl::parse(text, &maker, &key) {
            Ok(d) => {
                if !all.iter().any(|x| x.id == d.id) && all.len() >= MAX_DEFINITIONS {
                    report.skipped += 1;
                    if report.problems.len() < 5 {
                        report.problems.push(format!("The library is full ({MAX_DEFINITIONS} lights)."));
                    }
                    continue;
                }
                if ofl::merge(all, d) { report.updated += 1 } else { report.added += 1 }
            }
            Err(e) => {
                report.skipped += 1;
                if report.problems.len() < 5 {
                    report.problems.push(format!("{stem}: {e}."));
                }
            }
        }
    }
    report
}

/// The fixture files in a zip, as (path, text). Only `.json` members are unpacked, so the rest of a
/// library's download (pictures, code) is never read.
pub fn zip_files(buf: &[u8]) -> Result<Vec<File>, String> {
    let members = crate::import::unzip(buf, |n| n.to_lowercase().ends_with(".json") && !n.ends_with('/')).map_err(|e| format!("That isn't a zip file Kairo can read ({}).", e.0))?;
    if members.len() > MAX_FILES * 4 {
        return Err("That zip holds far more files than a fixture library.".into());
    }
    Ok(members.into_iter().filter(|(_, d)| d.len() <= MAX_FILE_BYTES).filter_map(|(n, d)| Some((n, String::from_utf8(d).ok()?))).collect())
}

async fn save(app: &Shared, report: Report, all: Vec<Definition>) -> axum::response::Response {
    use axum::response::IntoResponse;
    let path = path_of(app);
    let bytes = serde_json::to_vec(&all).unwrap_or_default();
    match crate::util::blocking(move || crate::util::write_atomic(&path, &bytes)).await {
        Ok(Ok(())) => Json(json!({ "report": report, "count": all.len() })).into_response(),
        Ok(Err(e)) => internal(format!("The library couldn't be saved: {e}")),
        Err(e) => internal(e),
    }
}

async fn import_files(State(app): State<Shared>, Json(body): Json<Value>) -> axum::response::Response {
    let Some(list) = body.get("files").and_then(Value::as_array) else { return bad_request("Say which files.") };
    if list.len() > MAX_FILES {
        return bad_request(format!("At most {MAX_FILES} files at a time."));
    }
    let files: Vec<File> = list.iter().filter_map(|f| Some((f.get("path")?.as_str()?.to_string(), f.get("text")?.as_str()?.to_string()))).collect();
    finish(&app, files).await
}

async fn import_zip(State(app): State<Shared>, body: Bytes) -> axum::response::Response {
    let buf = body.to_vec();
    let files = match crate::util::blocking(move || zip_files(&buf)).await {
        Ok(Ok(f)) => f,
        Ok(Err(e)) => return bad_request(e),
        Err(e) => return internal(e),
    };
    finish(&app, files).await
}

async fn finish(app: &Shared, files: Vec<File>) -> axum::response::Response {
    let (report, all) = with_library(app, |all| {
        let report = import(all, &files);
        (report, all.clone())
    });
    if report.added + report.updated == 0 {
        return bad_request(match report.problems.first() {
            Some(p) => format!("No light could be read from those files. {p}"),
            None => "No light could be read from those files. Choose fixture files in the Open Fixture Library format, a folder of them, or its zip.".to_string(),
        });
    }
    save(app, report, all).await
}

#[derive(Serialize)]
struct Summary<'a> {
    id: &'a str,
    maker: &'a str,
    name: &'a str,
    /// The settings it can be set to: their names and how many channels each takes.
    modes: Vec<Value>,
}

/// `GET /api/lighting/library?q=` the lights that match (up to 40) and how many are kept.
async fn search(State(app): State<Shared>, Query(q): Query<std::collections::HashMap<String, String>>) -> Json<Value> {
    let query = q.get("q").map(String::as_str).unwrap_or("");
    with_library(&app, |all| {
        let hits = ofl::search(all, query.chars().take(80).collect::<String>().as_str(), MAX_RESULTS);
        let results: Vec<Summary> = hits.into_iter().map(|d| Summary { id: &d.id, maker: &d.maker, name: &d.name, modes: d.modes.iter().map(|m| json!({ "name": m.name, "footprint": m.footprint })).collect() }).collect();
        let makers: BTreeSet<&str> = all.iter().map(|d| d.maker.as_str()).filter(|m| !m.is_empty()).collect();
        Json(json!({ "count": all.len(), "makers": makers.len(), "results": results }))
    })
}

async fn clear(State(app): State<Shared>) -> axum::response::Response {
    with_library(&app, |all| all.clear());
    save(&app, Report::default(), Vec::new()).await
}

pub fn router() -> Router<Shared> {
    // The whole server accepts bodies up to 64 MB (`MAX_JSON_BODY`), enough for a library's zip.
    Router::new()
        .route("/api/lighting/library", get(search))
        .route("/api/lighting/library/import", post(import_files))
        .route("/api/lighting/library/import-zip", post(import_zip))
        .route("/api/lighting/library/clear", post(clear))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAR: &str = r#"{"name":"Mega Par","availableChannels":{"R":{"capability":{"type":"ColorIntensity","color":"Red"}},"G":{"capability":{"type":"ColorIntensity","color":"Green"}},"B":{"capability":{"type":"ColorIntensity","color":"Blue"}}},"modes":[{"name":"3ch","channels":["R","G","B"]}]}"#;
    const MAKERS: &str = r#"{"$schema":"x","american-dj":{"name":"American DJ"}}"#;

    fn f(p: &str, t: &str) -> File {
        (p.to_string(), t.to_string())
    }

    #[test]
    fn a_library_layout_gives_makers_from_folders_and_the_makers_list() {
        let mut all = vec![];
        let r = import(&mut all, &[f("fixtures/manufacturers.json", MAKERS), f("fixtures/american-dj/mega-par.json", PAR), f("fixtures/chauvet-dj/slim-par.json", PAR), f("README.md", "x"), f("package.json", "{\"name\":\"x\"}")]);
        assert_eq!((r.added, r.updated, r.skipped, r.ignored), (2, 0, 0, 3), "{r:?}");
        assert_eq!(all.iter().map(|d| (d.id.as_str(), d.maker.as_str())).collect::<Vec<_>>(), vec![("american-dj-mega-par", "American DJ"), ("chauvet-dj-slim-par", "Chauvet Dj")]);
        let again = import(&mut all, &[f("fixtures/american-dj/mega-par.json", PAR)]);
        assert_eq!((again.added, again.updated), (0, 1), "the same light again replaces it");
        assert_eq!(all.len(), 2);
    }

    #[test]
    fn a_single_file_comes_without_a_maker_and_bad_ones_say_why() {
        let mut all = vec![];
        let r = import(&mut all, &[f("mega-par.json", PAR), f("fog.json", r#"{"name":"Fog","availableChannels":{"F":{"capability":{"type":"Fog"}}},"modes":[{"name":"1","channels":["F"]}]}"#), f("__MACOSX/fixtures/x/._y.json", PAR), f("fixtures/.git/z.json", PAR)]);
        assert_eq!((r.added, r.skipped, r.ignored), (1, 1, 2));
        assert_eq!(all[0].maker, "");
        assert!(r.problems[0].starts_with("fog: it has nothing Kairo can set"), "{:?}", r.problems);
    }

    #[test]
    fn windows_paths_and_a_full_library_are_handled() {
        let mut all = vec![];
        import(&mut all, &[f("fixtures\\american-dj\\mega-par.json", PAR)]);
        assert_eq!(all[0].id, "american-dj-mega-par");
        let mut full: Vec<Definition> = (0..MAX_DEFINITIONS).map(|i| Definition { id: format!("d{i}"), maker: String::new(), name: "x".into(), modes: vec![] }).collect();
        let r = import(&mut full, &[f("new/one.json", PAR)]);
        assert_eq!((r.added, r.skipped), (0, 1));
        assert!(r.problems[0].contains("library is full"));
        assert_eq!(full.len(), MAX_DEFINITIONS);
    }

    /// A zip made by hand (stored, not compressed), the way the library's download is laid out.
    fn tiny_zip(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();
        for (name, data) in entries {
            let off = out.len() as u32;
            let crc = {
                let mut h = 0xFFFF_FFFFu32;
                for b in data.bytes() {
                    h ^= u32::from(b);
                    for _ in 0..8 {
                        h = if h & 1 != 0 { (h >> 1) ^ 0xEDB8_8320 } else { h >> 1 };
                    }
                }
                !h
            };
            let (n, d) = (name.as_bytes(), data.as_bytes());
            out.extend_from_slice(&[0x50, 0x4b, 3, 4, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            out.extend_from_slice(&crc.to_le_bytes());
            out.extend_from_slice(&(d.len() as u32).to_le_bytes());
            out.extend_from_slice(&(d.len() as u32).to_le_bytes());
            out.extend_from_slice(&(n.len() as u16).to_le_bytes());
            out.extend_from_slice(&[0, 0]);
            out.extend_from_slice(n);
            out.extend_from_slice(d);
            central.extend_from_slice(&[0x50, 0x4b, 1, 2, 20, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            central.extend_from_slice(&crc.to_le_bytes());
            central.extend_from_slice(&(d.len() as u32).to_le_bytes());
            central.extend_from_slice(&(d.len() as u32).to_le_bytes());
            central.extend_from_slice(&(n.len() as u16).to_le_bytes());
            central.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            central.extend_from_slice(&off.to_le_bytes());
            central.extend_from_slice(n);
        }
        let start = out.len() as u32;
        out.extend_from_slice(&central);
        out.extend_from_slice(&[0x50, 0x4b, 5, 6, 0, 0, 0, 0]);
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(central.len() as u32).to_le_bytes());
        out.extend_from_slice(&start.to_le_bytes());
        out.extend_from_slice(&[0, 0]);
        out
    }

    #[test]
    fn a_zip_gives_its_json_files_and_nothing_else() {
        let z = tiny_zip(&[("open-fixture-library-master/fixtures/american-dj/mega-par.json", PAR), ("open-fixture-library-master/fixtures/manufacturers.json", MAKERS), ("open-fixture-library-master/ui/logo.svg", "<svg/>")]);
        let files = zip_files(&z).unwrap();
        assert_eq!(files.len(), 2);
        let mut all = vec![];
        let r = import(&mut all, &files);
        assert_eq!((r.added, all[0].maker.as_str()), (1, "American DJ"));
        assert!(zip_files(b"not a zip at all").is_err());
    }
}
