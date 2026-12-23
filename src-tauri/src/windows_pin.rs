//! Kairo's pinned taskbar icon on Windows, kept right through updates. Pinned from the Start menu of a `.msi` install, the
//! pin takes its picture from a folder of Windows' own named after that version's install, which the next update deletes:
//! the icon goes blank or stays old. Moving from the `.msi` to the `.exe` install also moves Kairo, and the pin would open
//! nothing. So at each start the pin is checked, and put right when an update has passed it by.

/// What is wrong with a pin: it opens a file that is gone, or its picture is gone, or Kairo is newer than it.
fn wrong(target: &str, icon: &str, exe_is_newer: bool, exists: impl Fn(&str) -> bool) -> (bool, bool) {
    let lost = target.is_empty() || !exists(target);
    let borrowed = icon.to_lowercase().contains("\\windows\\installer\\");
    (lost, lost || exe_is_newer || borrowed || (!icon.is_empty() && !exists(icon)))
}

#[cfg(windows)]
pub fn check(name: &str) {
    let Some(home) = std::env::var_os("APPDATA") else { return };
    let pin = std::path::Path::new(&home).join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar").join(format!("{name}.lnk"));
    if !pin.is_file() {
        return;
    }
    // COM is set up for this thread alone, and it must not hold up the start.
    std::thread::spawn(move || match mend(&pin) {
        Ok(true) => println!("[KAIRO] Pinned icon put right after an update."),
        Ok(false) => {}
        Err(e) => eprintln!("[KAIRO] Pinned icon not checked: {e}"),
    });
}

#[cfg(windows)]
fn mend(pin: &std::path::Path) -> windows::core::Result<bool> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{Interface, HSTRING, PCWSTR};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READWRITE};
    use windows::Win32::UI::Shell::{IShellLinkW, SHChangeNotify, ShellLink, SHCNE_UPDATEITEM, SHCNF_PATHW};

    let exe = std::env::current_exe()?;
    let changed = |p: &std::path::Path| std::fs::metadata(p).and_then(|m| m.modified()).ok();
    let newer = matches!((changed(&exe), changed(pin)), (Some(e), Some(p)) if e > p);
    let text = |b: &[u16]| String::from_utf16_lossy(&b[..b.iter().position(|c| *c == 0).unwrap_or(b.len())]);
    let path: Vec<u16> = pin.as_os_str().encode_wide().chain([0]).collect();
    let at = PCWSTR(path.as_ptr());
    let here = HSTRING::from(exe.as_os_str());
    // SAFETY: plain calls on objects made and dropped here; every buffer and string outlives its call.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        let file: IPersistFile = link.cast()?;
        file.Load(at, STGM_READWRITE)?;
        let (mut target, mut icon, mut which) = ([0u16; 1024], [0u16; 1024], 0i32);
        link.GetPath(&mut target, std::ptr::null_mut(), 0)?;
        link.GetIconLocation(&mut icon, &mut which)?;
        let (lost, stale) = wrong(&text(&target), &text(&icon), newer, |p| std::path::Path::new(p).exists());
        if !stale {
            return Ok(false);
        }
        if lost {
            link.SetPath(&here)?;
            if let Some(dir) = exe.parent() {
                link.SetWorkingDirectory(&HSTRING::from(dir.as_os_str()))?;
            }
        }
        link.SetIconLocation(&here, 0)?;
        // Saved again even when nothing in it changed: the taskbar then reads the picture afresh.
        file.Save(at, true)?;
        SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW, Some(at.0.cast()), None);
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::wrong;

    #[test]
    fn a_pin_is_put_right_only_when_an_update_passed_it_by() {
        let (old, new) = (r"C:\Program Files\Kairo\Kairo.exe", r"C:\Users\a\AppData\Local\Kairo\Kairo.exe");
        let have = |p: &str| p == new;
        assert_eq!(wrong(new, "", false, have), (false, false));
        assert_eq!(wrong(new, new, false, have), (false, false));
        assert_eq!(wrong(new, "", true, have), (false, true));
        assert_eq!(wrong(old, "", false, have), (true, true));
        assert_eq!(wrong(new, r"C:\Windows\Installer\{8E1B}\ProductIcon", false, |_| true), (false, true));
        assert_eq!(wrong(new, r"C:\gone\icon.ico", false, have), (false, true));
    }
}
