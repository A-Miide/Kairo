//! The one folder Kairo keeps in the person's Documents: `~/Documents/Kairo`, holding what they open in Finder, the exports
//! (`Exports`) and the linked media folders Kairo creates (`Media/<name>`). Its working files (models, settings, logs) stay in
//! the app's data folder. Earlier versions made `Kairo Exports` and `Kairo Media` beside each other in Documents; `migrate`
//! moves them in on first start (owner, 2026-11-28).

use std::path::{Path, PathBuf};

use serde_json::Value;

pub fn root(home: &Path) -> PathBuf {
    home.join("Documents").join("Kairo")
}

pub fn exports(home: &Path) -> PathBuf {
    root(home).join("Exports")
}

pub fn media(home: &Path) -> PathBuf {
    root(home).join("Media")
}

/// Moves `Kairo Exports` and `Kairo Media` into `Kairo` (a folder is never merged into one that is already there), and
/// points the linked media folders that were inside the old one at their new place. Nothing is deleted.
pub fn migrate(home: &Path, app_data: &Path) {
    let docs = home.join("Documents");
    for (old, new) in [(docs.join("Kairo Exports"), exports(home)), (docs.join("Kairo Media"), media(home))] {
        if !old.is_dir() || new.exists() {
            continue;
        }
        let moved = new.parent().is_some_and(|p| std::fs::create_dir_all(p).is_ok()) && std::fs::rename(&old, &new).is_ok();
        eprintln!("[Documents] {} -> {}: {}", old.display(), new.display(), if moved { "moved" } else { "could not be moved, left where it is" });
    }
    relink_media(&app_data.join("media").join("folders.json"), &docs.join("Kairo Media"), &media(home));
}

/// The linked folders whose place was the old media folder, now its new one.
fn relink_media(manifest: &Path, old: &Path, new: &Path) {
    if old.exists() || !new.is_dir() {
        return;
    }
    let Some(mut list) = std::fs::read(manifest).ok().and_then(|b| serde_json::from_slice::<Vec<Value>>(&b).ok()) else { return };
    let mut changed = false;
    for f in &mut list {
        let Some(dir) = f["dirPath"].as_str().map(PathBuf::from) else { continue };
        if let Ok(rest) = dir.strip_prefix(old) {
            f["dirPath"] = Value::String(new.join(rest).to_string_lossy().into_owned());
            changed = true;
        }
    }
    if changed {
        let _ = crate::util::write_atomic(manifest, &serde_json::to_vec_pretty(&list).unwrap_or_default());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_old_folders_move_in_and_linked_media_follows() {
        let home = std::env::temp_dir().join(format!("kairo-docs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let data = home.join("data");
        std::fs::create_dir_all(home.join("Documents/Kairo Media/Worship")).unwrap();
        std::fs::create_dir_all(home.join("Documents/Kairo Exports")).unwrap();
        std::fs::write(home.join("Documents/Kairo Exports/a.pptx"), b"x").unwrap();
        std::fs::create_dir_all(data.join("media")).unwrap();
        let old_dir = home.join("Documents/Kairo Media/Worship");
        std::fs::write(data.join("media/folders.json"), serde_json::to_vec(&serde_json::json!([{ "id": "1", "name": "Worship", "dirPath": old_dir }, { "id": "2", "name": "Cloud", "dirPath": "/elsewhere/Cloud" }])).unwrap()).unwrap();
        migrate(&home, &data);
        assert!(exports(&home).join("a.pptx").is_file());
        assert!(media(&home).join("Worship").is_dir());
        assert!(!home.join("Documents/Kairo Media").exists() && !home.join("Documents/Kairo Exports").exists());
        let list: Vec<Value> = serde_json::from_slice(&std::fs::read(data.join("media/folders.json")).unwrap()).unwrap();
        assert_eq!(list[0]["dirPath"].as_str().unwrap(), media(&home).join("Worship").to_string_lossy());
        assert_eq!(list[1]["dirPath"], "/elsewhere/Cloud");
        migrate(&home, &data); // again: nothing changes
        let _ = std::fs::remove_dir_all(&home);
    }
}
