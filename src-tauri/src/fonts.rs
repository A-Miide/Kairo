// Lists font FAMILY names actually installed on the user's machine, for
// Theme Studio's font picker (makeFontSelect, app.js) — that dropdown used
// to only offer a small curated list of bundled Google Fonts, so a font the
// operator already has installed (a church brand font, something from a
// design pack) was never selectable at all, even though the real output
// (a WebKit view, same as any browser) would happily render it by name if
// it were only in the list.
//
// macOS asks Core Text (CTFontManagerCopyAvailableFontFamilyNames) — reuses core-foundation, already a dependency for
// Syphon. Windows and Linux have no such one call, so they read the font folders themselves (scan_font_dirs): every
// font file there, whoever installed it, for the machine or just that user. Any font a person has installed is offered.

#[cfg(target_os = "macos")]
mod platform {
    use core_foundation::array::{CFArray, CFArrayRef};
    use core_foundation::base::TCFType;
    use core_foundation::string::CFString;

    #[link(name = "CoreText", kind = "framework")]
    extern "C" {
        fn CTFontManagerCopyAvailableFontFamilyNames() -> CFArrayRef;
    }

    pub fn list_system_fonts() -> Vec<String> {
        unsafe {
            let arr_ref = CTFontManagerCopyAvailableFontFamilyNames();
            if arr_ref.is_null() {
                return Vec::new();
            }
            // wrap_under_create_rule takes ownership of the +1 retain
            // CTFontManagerCopy... already handed back, so this frees it
            // correctly when `arr` drops — no separate CFRelease needed.
            let arr: CFArray<CFString> = TCFType::wrap_under_create_rule(arr_ref);
            // CTFontManagerCopyAvailableFontFamilyNames returns EVERY family
            // macOS knows about, including the private, dot-prefixed ones the
            // OS uses for its own UI chrome (".SF NS", ".AppleSystemUIFont",
            // ".Keyboard", ".LastResort", etc.) — these carry glyphs for
            // system icons/UI substitution, not real Latin text coverage, so
            // rendering an operator's own font name in one of them produces
            // exactly the garbled/overlapping tofu the picker was showing.
            // Font Book and every other font-facing macOS app hide this same
            // "." prefix by convention; do the same here at the source so
            // every consumer of this list (not just today's picker) is clean.
            let mut names: Vec<String> = arr.iter()
                .map(|s| s.to_string())
                .filter(|n| !n.starts_with('.'))
                .collect();
            names.sort();
            names.dedup();
            names
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use std::path::PathBuf;

    pub fn list_system_fonts() -> Vec<String> {
        let mut dirs: Vec<PathBuf> = Vec::new();
        #[cfg(target_os = "windows")]
        {
            let windir = std::env::var_os("WINDIR").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
            dirs.push(windir.join("Fonts"));
            // Fonts installed for just this user (Windows 10 1809 and later).
            if let Some(local) = std::env::var_os("LOCALAPPDATA") {
                dirs.push(PathBuf::from(local).join(r"Microsoft\Windows\Fonts"));
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            dirs.push(PathBuf::from("/usr/share/fonts"));
            dirs.push(PathBuf::from("/usr/local/share/fonts"));
            if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
                dirs.push(home.join(".fonts"));
                dirs.push(home.join(".local/share/fonts"));
            }
        }
        super::scan_font_dirs(&dirs)
    }
}

/// Every font family named by the font files under `dirs` (.ttf .otf .ttc .otc, folders searched to any depth),
/// sorted and without repeats. A file that cannot be read or parsed is skipped, never fatal.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn scan_font_dirs(dirs: &[std::path::PathBuf]) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    let mut stack: Vec<std::path::PathBuf> = dirs.to_vec();
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            let ext = path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase());
            if !matches!(ext.as_deref(), Some("ttf" | "otf" | "ttc" | "otc")) {
                continue;
            }
            let Ok(file) = std::fs::File::open(&path) else { continue };
            // Mapped, not read: only the font's name table is ever touched, however large the file.
            let Ok(map) = (unsafe { memmap2::Mmap::map(&file) }) else { continue };
            let count = ttf_parser::fonts_in_collection(&map).unwrap_or(1);
            for index in 0..count {
                if let Ok(face) = ttf_parser::Face::parse(&map, index) {
                    family_names(&face, &mut names);
                }
            }
        }
    }
    names.sort();
    names.dedup();
    names
}

/// A face's family names as a browser matches them: the legacy family (name ID 1) and the typographic one (ID 16),
/// in English where the font has English names, else the first it has. Names starting with "." are the system's own.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn family_names(face: &ttf_parser::Face, out: &mut Vec<String>) {
    for id in [ttf_parser::name_id::FAMILY, ttf_parser::name_id::TYPOGRAPHIC_FAMILY] {
        let mut chosen: Option<String> = None;
        for name in face.names().into_iter().filter(|n| n.name_id == id) {
            let Some(text) = name.to_string() else { continue };
            let english = name.language().primary_language() == "English";
            if english { chosen = Some(text); break; }
            if chosen.is_none() { chosen = Some(text); }
        }
        if let Some(text) = chosen {
            let text = text.trim().to_string();
            if !text.is_empty() && !text.starts_with('.') { out.push(text); }
        }
    }
}

#[tauri::command]
pub async fn list_system_fonts() -> Vec<String> {
    // Off the main thread — a big font folder takes a moment to read — and only once: the answer is kept.
    static FONTS: std::sync::OnceLock<Vec<String>> = std::sync::OnceLock::new();
    if let Some(done) = FONTS.get() { return done.clone(); }
    let found = tauri::async_runtime::spawn_blocking(platform::list_system_fonts).await.unwrap_or_default();
    FONTS.get_or_init(|| found).clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_a_real_font_folder() {
        let dirs = vec![std::path::PathBuf::from("/System/Library/Fonts"), std::path::PathBuf::from("/Library/Fonts")];
        if !dirs[0].exists() { return; }
        let names = scan_font_dirs(&dirs);
        assert!(names.iter().any(|n| n == "Helvetica" || n == "Arial" || n == "Menlo" || n == "Times"), "{names:?}");
        assert!(names.windows(2).all(|w| w[0] < w[1]), "sorted and unique");
        assert!(names.iter().all(|n| !n.starts_with('.')));
    }

    #[test]
    fn a_missing_folder_gives_nothing() {
        assert!(scan_font_dirs(&[std::path::PathBuf::from("/no/such/folder")]).is_empty());
    }
}
