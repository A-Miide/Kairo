//! One running Kairo per signed-in user on Linux: opening it again brings the running copy forward. (macOS and Windows
//! do this through tauri-plugin-single-instance, whose Linux half needs a message-bus library Kairo has no other use for.)
//!
//! The running copy holds a lock on a file, which the system lets go of however that copy ends, and listens on a socket
//! beside it. A connection is the whole message: nothing is read from it.

use std::fs::{File, TryLockError};
use std::io;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// How long a copy that is just starting or closing (an update's restart) is waited for.
const SETTLE: Duration = Duration::from_secs(3);

/// Held by the running copy for as long as it is the one.
pub struct OneCopy {
    socket: PathBuf,
    _lock: File,
}

impl Drop for OneCopy {
    /// The socket goes while the lock is still held, so it is never the next copy's.
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.socket);
    }
}

/// Becomes the running copy, with `opened_again` called each time Kairo is opened after this; or None when a copy was
/// already running, and has been told.
pub fn claim(dir: &Path, name: &str, opened_again: impl Fn() + Send + 'static) -> io::Result<Option<OneCopy>> {
    std::fs::create_dir_all(dir)?;
    let socket = dir.join(format!("{name}.sock"));
    let lock = File::options().create(true).truncate(false).write(true).open(dir.join(format!("{name}.lock")))?;
    let until = Instant::now() + SETTLE;
    loop {
        match lock.try_lock() {
            Ok(()) => break,
            Err(TryLockError::Error(e)) => return Err(e),
            Err(TryLockError::WouldBlock) => {}
        }
        if UnixStream::connect(&socket).is_ok() {
            return Ok(None);
        }
        if Instant::now() >= until {
            return Err(io::Error::new(io::ErrorKind::TimedOut, "another copy holds the lock but doesn't answer"));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    // Left behind by a copy that crashed.
    let _ = std::fs::remove_file(&socket);
    let listener = UnixListener::bind(&socket)?;
    std::thread::spawn(move || {
        for opened in listener.incoming() {
            match opened {
                Ok(_) => opened_again(),
                Err(_) => std::thread::sleep(Duration::from_millis(200)),
            }
        }
    });
    Ok(Some(OneCopy { socket, _lock: lock }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("kairo-one-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn a_second_copy_tells_the_first_and_does_not_open() {
        let d = dir("second");
        let (told, heard) = channel();
        let first = claim(&d, "app", move || told.send(()).unwrap()).unwrap();
        assert!(first.is_some());
        for _ in 0..2 {
            assert!(claim(&d, "app", || {}).unwrap().is_none());
            heard.recv_timeout(Duration::from_secs(2)).expect("the running copy hears each time");
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn kairo_opens_again_after_it_was_closed_or_crashed() {
        let d = dir("closed");
        drop(claim(&d, "app", || {}).unwrap().unwrap());
        assert!(!d.join("app.sock").exists());
        // A crash leaves the socket behind with nobody listening.
        drop(UnixListener::bind(d.join("app.sock")).unwrap());
        assert!(claim(&d, "app", || {}).unwrap().is_some());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_restart_waits_for_the_old_copy_to_finish_closing() {
        let d = dir("restart");
        let old = claim(&d, "app", || {}).unwrap().unwrap();
        std::fs::remove_file(d.join("app.sock")).unwrap();
        let closing = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(300));
            drop(old);
        });
        assert!(claim(&d, "app", || {}).unwrap().is_some());
        closing.join().unwrap();
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn kairo_and_kairo_lab_run_side_by_side() {
        let d = dir("lab");
        let one = claim(&d, "app", || {}).unwrap();
        let lab = claim(&d, "lab", || {}).unwrap();
        assert!(one.is_some() && lab.is_some());
        let _ = std::fs::remove_dir_all(&d);
    }
}
