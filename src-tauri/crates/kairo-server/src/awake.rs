//! Keeps this computer and its screens awake while one is held: while listening, and while a projector window is open (a service
//! mustn't go dark mid-sermon, nor a countdown before it).

#[cfg(target_os = "macos")]
pub struct KeepAwake(Option<std::process::Child>);

#[cfg(target_os = "macos")]
impl KeepAwake {
    pub fn hold() -> KeepAwake {
        let pid = std::process::id().to_string();
        KeepAwake(std::process::Command::new("caffeinate").args(["-di", "-w", &pid]).spawn().ok())
    }
}

#[cfg(target_os = "macos")]
impl Drop for KeepAwake {
    fn drop(&mut self) {
        if let Some(c) = self.0.as_mut() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

/// Windows ties the request to the thread that made it, so a thread of its own makes it and waits: dropping this ends the
/// wait, and the thread takes the request back.
#[cfg(windows)]
pub struct KeepAwake { _held: std::sync::mpsc::Sender<()> }

#[cfg(windows)]
impl KeepAwake {
    pub fn hold() -> KeepAwake {
        use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED};
        let (held, released) = std::sync::mpsc::channel::<()>();
        let waiting = std::thread::Builder::new().name("keep-awake".into()).spawn(move || {
            // SAFETY: takes flags and returns the flags before; 0 is a refusal.
            if unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED) } == 0 {
                eprintln!("[Server] Windows would not keep the screens awake");
            }
            let _ = released.recv();
            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
        });
        if let Err(e) = waiting {
            eprintln!("[Server] Could not keep the screens awake: {e}");
        }
        KeepAwake { _held: held }
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
pub struct KeepAwake;

#[cfg(not(any(target_os = "macos", windows)))]
impl KeepAwake {
    pub fn hold() -> KeepAwake {
        KeepAwake
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::KeepAwake;

    #[test]
    fn the_screens_stay_awake_while_held_and_may_sleep_after() {
        let held = KeepAwake::hold();
        let pid = held.0.as_ref().expect("caffeinate starts").id().to_string();
        let running = || std::process::Command::new("ps").args(["-p", &pid]).output().unwrap().status.success();
        assert!(running());
        drop(held);
        assert!(!running());
    }
}
