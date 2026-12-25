//! Finds the people in a camera's picture for `kairo-video-control`, through a helper program: `kairo-person-finder` on
//! the Mac (src-tauri/person-finder, Apple's Vision). A computer without one can't follow a person, and says so.
//! Another computer needs only a program that answers the same way: docs/CAMERA_FOLLOW.md.

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::Duration;

use kairo_video_control::follow::{FindPeople, Person};

use crate::Shared;

/// A camera picture is made small before it is sent here; anything near this isn't one.
pub(crate) const MAX_PICTURE: usize = 2 * 1024 * 1024;
/// The first picture waits for the system to load what it needs.
const FIRST: Duration = Duration::from_secs(20);
const EACH: Duration = Duration::from_secs(3);

pub(crate) fn program(app: &Shared) -> Option<PathBuf> {
    // The Mac's finder is built for Apple silicon.
    if cfg!(all(target_os = "macos", not(target_arch = "aarch64"))) {
        return None;
    }
    crate::offline::find_program(app, "kairo-person-finder", "KAIRO_PERSON_FINDER")
}

/// The helper program, running until this is dropped.
pub(crate) struct Helper {
    child: Child,
    input: ChildStdin,
    lines: Receiver<String>,
    answered: bool,
}

impl Helper {
    pub(crate) fn start(exe: &Path) -> Result<Helper, String> {
        let mut child = Command::new(exe)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("the person finder didn't start: {e}"))?;
        let (Some(input), Some(out)) = (child.stdin.take(), child.stdout.take()) else { return Err("the person finder has no input".into()) };
        let (tx, lines) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in std::io::BufReader::new(out).lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    return;
                }
            }
        });
        Ok(Helper { child, input, lines, answered: false })
    }
}

impl FindPeople for Helper {
    fn find(&mut self, jpeg: &[u8]) -> Result<Vec<Person>, String> {
        let gone = |_| "the person finder stopped".to_string();
        self.input.write_all(&(jpeg.len() as u32).to_le_bytes()).and_then(|()| self.input.write_all(jpeg)).and_then(|()| self.input.flush()).map_err(gone)?;
        let wait = if self.answered { EACH } else { FIRST };
        loop {
            let line = self.lines.recv_timeout(wait).map_err(|e| match e {
                RecvTimeoutError::Timeout => "the person finder took too long".to_string(),
                RecvTimeoutError::Disconnected => "the person finder stopped".to_string(),
            })?;
            if let Some(why) = line.strip_prefix("E1 ") {
                return Err(why.chars().take(200).collect());
            }
            // Anything else on its output isn't an answer (a system framework talking).
            if let Some(people) = line.strip_prefix("P1 ") {
                self.answered = true;
                return serde_json::from_str(people).map_err(|_| "the person finder's answer made no sense".to_string());
            }
        }
    }
}

impl Drop for Helper {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn pretend(tag: &str, body: &str) -> (PathBuf, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let dir = crate::util::test_util::temp_dir(tag);
        let p = dir.join("finder");
        std::fs::write(&p, format!("#!/usr/bin/env python3\nimport sys, struct\nwhile True:\n    h = sys.stdin.buffer.read(4)\n    if len(h) < 4: break\n    b = sys.stdin.buffer.read(struct.unpack('<I', h)[0])\n    {body}\n    sys.stdout.flush()\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        (p, dir)
    }

    #[test]
    fn pictures_go_in_and_people_come_out() {
        let (exe, dir) = pretend("finder", r#"print('a framework talking'); print('P1 [{"body":{"x":0.1,"y":0,"w":0.2,"h":1},"core":{"x":0.1,"y":0,"w":0.2,"h":1},"eye":[0.2,%f],"look":[1,2]}]' % (len(b) / 10))"#);
        let mut h = Helper::start(&exe).unwrap();
        for n in [3, 5] {
            let p = h.find(&vec![0; n]).unwrap();
            assert_eq!((p.len(), p[0].eye, p[0].scale), (1, (0.2, n as f64 / 10.0), None));
        }
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_finder_that_fails_says_so() {
        for (tag, body, why) in [("finder-e", "print('E1 no')", "no"), ("finder-x", "sys.exit(1)", "the person finder stopped"), ("finder-n", "print('P1 {')", "the person finder's answer made no sense")] {
            let (exe, dir) = pretend(tag, body);
            assert_eq!(Helper::start(&exe).unwrap().find(&[1]).unwrap_err(), why);
            std::fs::remove_dir_all(dir).unwrap();
        }
        assert!(Helper::start(Path::new("/nowhere/finder")).is_err());
    }
}
