//! The main window opens where it was left: its size, its place and whether it was maximised, kept in
//! `window.json` beside the settings.

use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, WebviewWindow};

/// The size is in points, so it is the same window on a display of another density; the place is in pixels, as displays are laid out.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
struct Kept { width: f64, height: f64, x: i32, y: i32, maximized: bool }

/// A display: its place and size in pixels, and its pixels to a point.
#[derive(Clone, Copy)]
struct Screen { x: i32, y: i32, width: u32, height: u32, scale: f64 }

/// How much of the window's top must be on a display for it to be dragged back.
const GRIP: i32 = 120;

/// The display the window's top bar can be reached on, if there still is one.
fn screen_of(kept: &Kept, screens: &[Screen]) -> Option<Screen> {
    screens.iter().copied().find(|s| {
        let wide = (kept.width * s.scale) as i32;
        let across = (kept.x + wide).min(s.x + s.width as i32) - kept.x.max(s.x);
        across >= GRIP.min(wide) && kept.y >= s.y && kept.y < s.y + s.height as i32 - GRIP / 2
    })
}

/// The size it opens at: no larger than the display it opens on.
fn size_on(kept: &Kept, screen: Screen) -> (f64, f64) {
    (kept.width.min(f64::from(screen.width) / screen.scale), kept.height.min(f64::from(screen.height) / screen.scale))
}

fn file(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("window.json"))
}

fn read(app: &AppHandle) -> Option<Kept> {
    let kept: Kept = serde_json::from_slice(&std::fs::read(file(app)?).ok()?).ok()?;
    (kept.width >= 100.0 && kept.height >= 100.0).then_some(kept)
}

fn screens(win: &WebviewWindow) -> Vec<Screen> {
    let on = |m: &tauri::Monitor| Screen { x: m.position().x, y: m.position().y, width: m.size().width, height: m.size().height, scale: m.scale_factor() };
    let mut all: Vec<_> = win.primary_monitor().ok().flatten().iter().map(on).collect();
    all.extend(win.available_monitors().unwrap_or_default().iter().map(on));
    all
}

/// Puts the window back, before it is shown. A display that is gone leaves it in the middle of the main one.
pub fn restore(win: &WebviewWindow) {
    let Some(kept) = read(win.app_handle()) else { return };
    let all = screens(win);
    let there = screen_of(&kept, &all);
    let Some(screen) = there.or(all.first().copied()) else { return };
    if there.is_some() { let _ = win.set_position(PhysicalPosition::new(kept.x, kept.y)); }
    let (width, height) = size_on(&kept, screen);
    let _ = win.set_size(LogicalSize::new(width, height));
    if there.is_none() { let _ = win.center(); }
    if kept.maximized { let _ = win.maximize(); }
}

/// Keeps how the window is now. Full screen and minimised are ways of looking at it for a while, not its size.
pub fn save(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else { return };
    if !win.is_visible().unwrap_or(false) || win.is_fullscreen().unwrap_or(true) || win.is_minimized().unwrap_or(true) { return }
    let (Ok(size), Ok(at), Ok(scale), Some(path)) = (win.inner_size(), win.outer_position(), win.scale_factor(), file(app)) else { return };
    let was = read(app);
    let now = Kept { width: f64::from(size.width) / scale, height: f64::from(size.height) / scale, x: at.x, y: at.y, maximized: win.is_maximized().unwrap_or(false) };
    // Maximised, the size it goes back to is the one it had before.
    let kept = match was { Some(w) if now.maximized => Kept { maximized: true, ..w }, _ => now };
    if was == Some(kept) { return }
    let written = serde_json::to_vec(&kept).map_err(std::io::Error::other).and_then(|b| kairo_server::util::write_atomic(&path, &b));
    if let Err(e) = written { eprintln!("[KAIRO] the window's size wasn't kept: {e}"); }
}

/// Keeps it once the window has stopped moving, so a drag is one write.
pub fn changed(app: &AppHandle) {
    static LAST: AtomicU64 = AtomicU64::new(0);
    let mine = LAST.fetch_add(1, Ordering::Relaxed) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        if LAST.load(Ordering::Relaxed) == mine { save(&app); }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAPTOP: Screen = Screen { x: 0, y: 0, width: 2880, height: 1800, scale: 2.0 };
    const BESIDE: Screen = Screen { x: 2880, y: 0, width: 1920, height: 1080, scale: 1.0 };
    fn at(x: i32, y: i32) -> Kept { Kept { width: 1400.0, height: 850.0, x, y, maximized: false } }

    #[test]
    fn a_window_goes_back_to_the_display_it_was_on() {
        assert_eq!(screen_of(&at(100, 60), &[LAPTOP, BESIDE]).unwrap().x, 0);
        assert_eq!(screen_of(&at(3000, 60), &[LAPTOP, BESIDE]).unwrap().x, 2880);
    }

    #[test]
    fn a_window_whose_display_is_gone_or_whose_top_is_out_of_reach_is_not_left_there() {
        assert!(screen_of(&at(3000, 60), &[LAPTOP]).is_none());
        assert!(screen_of(&at(-32000, -32000), &[LAPTOP, BESIDE]).is_none());
        assert!(screen_of(&at(100, 1790), &[LAPTOP]).is_none());
        assert!(screen_of(&at(-2750, 60), &[LAPTOP]).is_none(), "50 pixels of it are too few to take hold of");
    }

    #[test]
    fn a_window_is_never_larger_than_its_display() {
        let big = Kept { width: 3000.0, height: 2000.0, ..at(0, 0) };
        assert_eq!(size_on(&big, LAPTOP), (1440.0, 900.0));
        assert_eq!(size_on(&at(0, 0), BESIDE), (1400.0, 850.0));
    }
}
