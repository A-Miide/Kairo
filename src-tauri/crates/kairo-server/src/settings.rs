//! `settings.json`: kept as the UI writes it — every key it knows, untouched.

use std::path::PathBuf;

use serde_json::{Map, Value};
use tokio::sync::RwLock;

/// The church's own translation, while "translation" is a passage's (empty otherwise).
pub(crate) const CHURCH_TRANSLATION: &str = "churchTranslation";

pub struct Settings {
    path: PathBuf,
    values: RwLock<Map<String, Value>>,
    /// One save at a time, each writing the newest values: two quick saves can't land in the
    /// wrong order and leave the older one on disk.
    saving: tokio::sync::Mutex<()>,
}

impl Settings {
    /// A damaged file is read from its backup and kept aside, never replaced by empty settings
    /// on the next save (util::read_store).
    pub fn load(path: PathBuf) -> Settings {
        let mut values = crate::util::read_store(&path, |b| serde_json::from_slice::<Map<String, Value>>(b).ok()).unwrap_or_default();
        // The cloud speech engine is gone (21 Dec 2026): its key isn't kept, and everyone listens on this computer.
        for gone in ["deepgramApiKey", "speechEngine"] {
            values.remove(gone);
        }
        // Closed while a passage was up in the translation its preacher asked for or read (spoken.rs): the church's own again.
        if let Some(own) = values.remove(CHURCH_TRANSLATION).filter(|v| v.as_str().is_some_and(|c| !c.is_empty())) {
            values.insert("translation".into(), own);
        }
        Settings { path, values: RwLock::new(values), saving: tokio::sync::Mutex::new(()) }
    }

    pub async fn snapshot(&self) -> Map<String, Value> {
        self.values.read().await.clone()
    }

    pub async fn get(&self, key: &str) -> Option<Value> {
        self.values.read().await.get(key).cloned()
    }

    pub async fn str(&self, key: &str) -> Option<String> {
        self.get(key).await.and_then(|v| v.as_str().map(str::to_string))
    }

    pub async fn bool(&self, key: &str) -> Option<bool> {
        self.get(key).await.and_then(|v| v.as_bool())
    }

    /// Merges `incoming` and writes the file with util::write_atomic, so a crash or full disk
    /// mid-save never leaves half a settings file. The error, when the file couldn't be written
    /// (the values are still in use).
    pub async fn merge(&self, incoming: Map<String, Value>) -> (Map<String, Value>, Option<String>) {
        {
            let mut v = self.values.write().await;
            for (k, x) in incoming {
                v.insert(k, x);
            }
        }
        self.save().await
    }

    /// Changes one key from its own value, with no other save in between (a linked PC's mood joining the list).
    /// `change` says why not, or gives the new value. The new value is in use even if the file couldn't be written.
    pub async fn update(&self, key: &str, change: impl FnOnce(Option<&Value>) -> Result<Value, String>) -> Result<Value, String> {
        let new = {
            let mut v = self.values.write().await;
            let new = change(v.get(key))?;
            v.insert(key.to_string(), new.clone());
            new
        };
        match self.save().await.1 {
            Some(e) => Err(e),
            None => Ok(new),
        }
    }

    async fn save(&self) -> (Map<String, Value>, Option<String>) {
        let _one = self.saving.lock().await;
        let snapshot = self.values.read().await.clone();
        let result = match serde_json::to_vec_pretty(&snapshot) {
            Ok(bytes) => {
                let path = self.path.clone();
                crate::util::blocking(move || crate::util::write_atomic(&path, &bytes).map_err(|e| e.to_string())).await.and_then(|r| r)
            }
            Err(e) => Err(e.to_string()),
        };
        let err = result.err();
        if let Some(e) = &err {
            eprintln!("[Settings] Save failed: {e}");
            crate::routes::write_debug_global("server:settings-save-failed", serde_json::json!({ "error": e }));
        }
        (snapshot, err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_passages_translation_doesnt_outlast_the_run() {
        let dir = crate::util::test_util::temp_dir("church-translation");
        let path = dir.join("settings.json");
        std::fs::write(&path, r#"{"translation":"NLT","churchTranslation":"KJV"}"#).unwrap();
        assert_eq!(Settings::load(path.clone()).str("translation").await.as_deref(), Some("KJV"));
        std::fs::write(&path, r#"{"translation":"NLT","churchTranslation":""}"#).unwrap();
        assert_eq!(Settings::load(path).str("translation").await.as_deref(), Some("NLT"), "the church's own");
    }

    fn one(k: &str, v: Value) -> Map<String, Value> {
        Map::from_iter([(k.to_string(), v)])
    }

    #[tokio::test]
    async fn the_old_cloud_engines_key_and_choice_are_dropped() {
        let path = crate::util::test_util::temp_dir("settings-cloud").join("settings.json");
        std::fs::write(&path, r#"{"deepgramApiKey":"secret-key","speechEngine":"deepgram","translation":"KJV"}"#).unwrap();
        let s = Settings::load(path.clone());
        assert_eq!(s.snapshot().await.keys().collect::<Vec<_>>(), ["translation"]);
        s.merge(one("autoSend", Value::Bool(true))).await;
        assert!(!std::fs::read_to_string(&path).unwrap().contains("secret-key"), "gone from the file at the next save");
    }

    #[tokio::test]
    async fn saves_keep_a_backup_and_a_damaged_file_reads_it() {
        let path = crate::util::test_util::temp_dir("settings").join("settings.json");
        let s = Settings::load(path.clone());
        assert!(s.merge(one("theme", "dark".into())).await.1.is_none());
        assert!(s.merge(one("sttLanguage", "en-US".into())).await.1.is_none());
        assert_eq!(Settings::load(path.clone()).str("sttLanguage").await.as_deref(), Some("en-US"));
        std::fs::write(&path, b"{\"theme\":").unwrap();
        let back = Settings::load(path.clone());
        assert_eq!(back.str("theme").await.as_deref(), Some("dark"), "read from the backup, not empty");
        assert!(back.get("sttLanguage").await.is_none());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
