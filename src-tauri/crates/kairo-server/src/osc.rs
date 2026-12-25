//! OSC remote control: control surfaces, lighting desks or another
//! show controller send `/kairo/<action>` over UDP and Kairo does what the
//! matching button does (the same actions as the Controls menu and hotkeys).
//!
//! Off until the operator turns it on (Settings → Remote control), and it only
//! ever runs the named actions. On, it hears only this computer, unless the
//! operator lists the addresses of the devices that may send (`oscAllowFrom`):
//! then it opens the port to the network and drops anything from another
//! address, so a phone on the guest Wi-Fi can't clear the screen.

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::net::UdpSocket;

use crate::Shared;

pub const DEFAULT_PORT: u16 = 8765;
/// Every action a remote may run; the UI maps each to its button.
pub const ACTIONS: &[&str] = &[
    "toggle-listening",
    "listen-start",
    "listen-stop",
    "slide-next",
    "slide-prev",
    "segment-next",
    "range-next",
    "range-end",
    "range-prev",
    // The old name of range-prev: remotes and macros saved with it still work.
    "output-back",
    "clear-bible",
    "clear-slide",
    "clear-media",
    "clear-timer",
    "clear-all",
    "audio-play",
    "audio-pause",
    "audio-stop",
    "audio-next",
    "audio-prev",
    "audio-fade-out",
    "overlays-off",
    "director-send",
    "stream-start",
    "stream-stop",
    "record-start",
    "record-stop",
    "director-fade-to-black",
    "director-undo",
    "auto-send-on",
    "auto-send-off",
    "director-layout-1",
    "director-layout-2",
    "director-layout-3",
    "director-layout-4",
    "director-layout-5",
    "director-layout-6",
    "director-layout-7",
    "director-layout-8",
    "director-layout-9",
    "director-input-1",
    "director-input-2",
    "director-input-3",
    "director-input-4",
    "director-input-5",
    "director-input-6",
    "director-input-7",
    "director-input-8",
    "director-input-9",
    "macro-1",
    "macro-2",
    "macro-3",
    "macro-4",
    "macro-5",
    "macro-6",
    "macro-7",
    "macro-8",
    "macro-9",
    "light-1",
    "light-2",
    "light-3",
    "light-4",
    "light-5",
    "light-6",
    "light-7",
    "light-8",
    "light-9",
    "column-1",
    "column-2",
    "column-3",
    "column-4",
    "column-5",
    "column-6",
    "column-7",
    "column-8",
    "column-9",
    "blackout-on",
    "blackout-off",
];
const PREFIX: &str = "/kairo/";
const SETTINGS_EVERY: Duration = Duration::from_secs(2);

#[derive(Clone, Debug, Default)]
struct Status {
    listening_on: Option<u16>,
    error: Option<String>,
    last: Option<String>,
    remote: bool,
    refused: Option<String>,
}

static STATUS: Mutex<Status> = Mutex::new(Status { listening_on: None, error: None, last: None, remote: false, refused: None });

pub fn status() -> Value {
    let s = STATUS.lock().map(|s| s.clone()).unwrap_or_default();
    json!({ "listening": s.listening_on.is_some(), "port": s.listening_on, "error": s.error, "last": s.last, "remote": s.remote, "refused": s.refused, "actions": ACTIONS })
}

fn set_status(f: impl FnOnce(&mut Status)) {
    if let Ok(mut s) = STATUS.lock() {
        f(&mut s);
    }
}

/// The devices allowed to send besides this computer (`oscAllowFrom`): IP
/// addresses, as a list or one string split on commas, spaces or new lines.
/// Anything that isn't an address is left out.
fn allow_list(v: Option<&Value>) -> Vec<IpAddr> {
    let words: Vec<String> = match v {
        Some(Value::Array(a)) => a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect(),
        Some(Value::String(s)) => s.split(|c: char| c == ',' || c.is_whitespace()).map(str::to_string).collect(),
        _ => Vec::new(),
    };
    words.iter().filter_map(|w| w.trim().parse().ok()).collect()
}

/// This computer always may; another device only when it is listed.
fn sender_allowed(from: IpAddr, allow: &[IpAddr]) -> bool {
    from.is_loopback() || allow.contains(&from)
}

/// Where to listen: this computer only, unless some other device is allowed.
fn bind_address(port: u16, allow: &[IpAddr]) -> SocketAddr {
    let ip = if allow.is_empty() { Ipv4Addr::LOCALHOST } else { Ipv4Addr::UNSPECIFIED };
    SocketAddr::from((ip, port))
}

/// Runs for the life of the server, following the settings.
pub async fn run(app: Shared) {
    let mut socket: Option<(SocketAddr, UdpSocket)> = None;
    let mut buf = vec![0u8; 8192];
    loop {
        let enabled = app.settings.bool("oscEnabled").await.unwrap_or(false);
        let port = app.settings.get("oscPort").await.and_then(|v| v.as_u64()).and_then(|p| u16::try_from(p).ok()).filter(|p| *p >= 1024).unwrap_or(DEFAULT_PORT);
        let allow = allow_list(app.settings.get("oscAllowFrom").await.as_ref());
        let addr = bind_address(port, &allow);
        if !enabled {
            if socket.take().is_some() {
                eprintln!("[OSC] Off");
            }
            set_status(|s| *s = Status::default());
            tokio::time::sleep(SETTINGS_EVERY).await;
            continue;
        }
        if socket.as_ref().is_none_or(|(a, _)| *a != addr) {
            socket = None;
            match UdpSocket::bind(addr).await {
                Ok(s) => {
                    eprintln!("[OSC] Listening on UDP {addr}");
                    set_status(|st| {
                        st.listening_on = Some(port);
                        st.error = None;
                        st.remote = !allow.is_empty();
                    });
                    socket = Some((addr, s));
                }
                Err(e) => {
                    let msg = format!("Port {port} is in use or unavailable ({e}). Pick another port.");
                    eprintln!("[OSC] {msg}");
                    set_status(|st| {
                        st.listening_on = None;
                        st.error = Some(msg);
                    });
                    tokio::time::sleep(SETTINGS_EVERY).await;
                    continue;
                }
            }
        }
        let Some((_, sock)) = socket.as_ref() else { continue };
        match tokio::time::timeout(SETTINGS_EVERY, sock.recv_from(&mut buf)).await {
            Ok(Ok((n, from))) => {
                if !sender_allowed(from.ip(), &allow) {
                    let who = from.ip().to_string();
                    let first = STATUS.lock().map(|s| s.refused.as_deref() != Some(who.as_str())).unwrap_or(true);
                    if first {
                        eprintln!("[OSC] Ignored a message from {who}: not in the allowed senders");
                        set_status(|s| s.refused = Some(who));
                    }
                    continue;
                }
                for (address, args) in messages(&buf[..n]) {
                    let Some(action) = action_for(&address, &args) else { continue };
                    eprintln!("[OSC] {address} from {from} → {action}");
                    set_status(|s| s.last = Some(address.clone()));
                    app.hub.broadcast(json!({ "type": "remote", "action": action }));
                }
            }
            Ok(Err(e)) => {
                eprintln!("[OSC] Receive failed: {e}");
                // An error that stays would otherwise be met again at once, over and over.
                tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            }
            Err(_) => {} // no message: look at the settings again
        }
    }
}

/// The action an address names, unless its argument says "released"
/// (a button's 0 / false), so press-and-release sends act once.
fn action_for(address: &str, args: &[Arg]) -> Option<String> {
    let name = address.strip_prefix(PREFIX)?.trim_end_matches('/').replace('/', "-").to_ascii_lowercase();
    let released = match args.first() {
        Some(Arg::Int(0)) | Some(Arg::Bool(false)) => true,
        Some(Arg::Float(f)) => *f == 0.0,
        _ => false,
    };
    if released {
        return None;
    }
    if let Some(known) = ACTIONS.iter().copied().find(|a| *a == name) {
        return Some(known.to_string());
    }
    cue_action(&name)
}

/// A cue called by its name: `cue-` and a slug of letters, digits and single hyphens (`/kairo/cue/sunday-worship`).
/// Which cues exist is the page's to say; here only the shape is checked, so nothing else can ride in on the address.
fn cue_action(name: &str) -> Option<String> {
    let slug = name.strip_prefix("cue-")?;
    let well_formed = !slug.is_empty()
        && slug.len() <= 40
        && !slug.starts_with('-')
        && !slug.ends_with('-')
        && !slug.contains("--")
        && slug.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    well_formed.then(|| name.to_string())
}

#[derive(Clone, Debug, PartialEq)]
enum Arg {
    Int(i32),
    Float(f32),
    Str(String),
    Bool(bool),
    Other,
}

/// Every message in a packet (bundles opened, nested ones too).
fn messages(packet: &[u8]) -> Vec<(String, Vec<Arg>)> {
    let mut out = Vec::new();
    collect(packet, &mut out, 0);
    out
}

fn collect(p: &[u8], out: &mut Vec<(String, Vec<Arg>)>, depth: usize) {
    if depth > 4 {
        return;
    }
    if p.starts_with(b"#bundle\0") {
        let mut i = 16; // "#bundle\0" + 8-byte time tag
        while i + 4 <= p.len() {
            let size = u32::from_be_bytes([p[i], p[i + 1], p[i + 2], p[i + 3]]) as usize;
            i += 4;
            if size == 0 || i + size > p.len() {
                return;
            }
            collect(&p[i..i + size], out, depth + 1);
            i += size;
        }
        return;
    }
    if let Some(m) = message(p) {
        out.push(m);
    }
}

fn message(p: &[u8]) -> Option<(String, Vec<Arg>)> {
    let (address, mut i) = osc_string(p, 0)?;
    if !address.starts_with('/') {
        return None;
    }
    let mut args = Vec::new();
    if i >= p.len() {
        return Some((address, args));
    }
    let (tags, next) = osc_string(p, i)?;
    i = next;
    for t in tags.strip_prefix(',')?.chars() {
        let arg = match t {
            'i' => {
                let b = p.get(i..i + 4)?;
                i += 4;
                Arg::Int(i32::from_be_bytes([b[0], b[1], b[2], b[3]]))
            }
            'f' => {
                let b = p.get(i..i + 4)?;
                i += 4;
                Arg::Float(f32::from_be_bytes([b[0], b[1], b[2], b[3]]))
            }
            's' => {
                let (s, next) = osc_string(p, i)?;
                i = next;
                Arg::Str(s)
            }
            'T' => Arg::Bool(true),
            'F' => Arg::Bool(false),
            _ => {
                // Unknown sizes: stop reading, keep what was understood.
                args.push(Arg::Other);
                break;
            }
        };
        args.push(arg);
    }
    Some((address, args))
}

/// A null-terminated string padded to 4 bytes; returns it and the next offset.
fn osc_string(p: &[u8], start: usize) -> Option<(String, usize)> {
    let end = start + p.get(start..)?.iter().position(|b| *b == 0)?;
    let s = std::str::from_utf8(&p[start..end]).ok()?.to_string();
    let next = (end + 4) & !3;
    Some((s, next.min(p.len())))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pad(s: &str) -> Vec<u8> {
        let mut v = s.as_bytes().to_vec();
        v.push(0);
        while !v.len().is_multiple_of(4) {
            v.push(0);
        }
        v
    }

    fn msg(address: &str, tags: &str, args: &[u8]) -> Vec<u8> {
        let mut v = pad(address);
        if !tags.is_empty() {
            v.extend(pad(tags));
            v.extend_from_slice(args);
        }
        v
    }

    #[test]
    fn plain_messages_name_actions() {
        let m = messages(&msg("/kairo/slide-next", "", &[]));
        assert_eq!(action_for(&m[0].0, &m[0].1), Some("slide-next".to_string()));
        let m = messages(&msg("/kairo/slide/prev", ",i", &1i32.to_be_bytes()));
        assert_eq!(action_for(&m[0].0, &m[0].1), Some("slide-prev".to_string()));
    }

    #[test]
    fn a_release_or_an_unknown_address_does_nothing() {
        let m = messages(&msg("/kairo/clear-all", ",i", &0i32.to_be_bytes()));
        assert_eq!(action_for(&m[0].0, &m[0].1), None);
        let m = messages(&msg("/kairo/delete-everything", "", &[]));
        assert_eq!(action_for(&m[0].0, &m[0].1), None);
        let m = messages(&msg("/other/slide-next", "", &[]));
        assert_eq!(action_for(&m[0].0, &m[0].1), None);
    }

    #[test]
    fn a_cue_is_called_by_its_name() {
        let m = messages(&msg("/kairo/cue/sunday-worship", "", &[]));
        assert_eq!(action_for(&m[0].0, &m[0].1), Some("cue-sunday-worship".to_string()));
        let m = messages(&msg("/kairo/CUE-Prayer", ",i", &1i32.to_be_bytes()));
        assert_eq!(action_for(&m[0].0, &m[0].1), Some("cue-prayer".to_string()));
        // a release does nothing, and anything that is not a plain slug is refused
        let m = messages(&msg("/kairo/cue-prayer", ",i", &0i32.to_be_bytes()));
        assert_eq!(action_for(&m[0].0, &m[0].1), None);
        for bad in ["/kairo/cue-", "/kairo/cue--x", "/kairo/cue-x-", "/kairo/cue-a_b", "/kairo/cue-a.b", "/kairo/cue-é"] {
            let m = messages(&msg(bad, "", &[]));
            assert_eq!(action_for(&m[0].0, &m[0].1), None, "{bad}");
        }
        assert_eq!(cue_action(&format!("cue-{}", "a".repeat(41))), None);
    }

    #[test]
    fn bundles_are_opened() {
        let inner = msg("/kairo/clear-bible", ",f", &1.0f32.to_be_bytes());
        let mut b = pad("#bundle");
        b.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 1]);
        b.extend_from_slice(&(inner.len() as u32).to_be_bytes());
        b.extend(inner);
        let m = messages(&b);
        assert_eq!(m.len(), 1);
        assert_eq!(action_for(&m[0].0, &m[0].1), Some("clear-bible".to_string()));
    }

    #[test]
    fn only_this_computer_unless_senders_are_listed() {
        let none = allow_list(None);
        assert!(none.is_empty());
        assert_eq!(bind_address(8765, &none), "127.0.0.1:8765".parse().unwrap());
        assert!(sender_allowed("127.0.0.1".parse().unwrap(), &none));
        assert!(sender_allowed("::1".parse().unwrap(), &none));
        assert!(!sender_allowed("192.168.1.50".parse().unwrap(), &none));

        let listed = allow_list(Some(&json!("192.168.1.20, 10.0.0.7\nnot-an-ip")));
        assert_eq!(listed.len(), 2);
        assert_eq!(bind_address(8765, &listed), "0.0.0.0:8765".parse().unwrap());
        assert!(sender_allowed("192.168.1.20".parse().unwrap(), &listed));
        assert!(sender_allowed("10.0.0.7".parse().unwrap(), &listed));
        assert!(!sender_allowed("192.168.1.21".parse().unwrap(), &listed));

        let array = allow_list(Some(&json!(["192.168.1.20", 5, ""])));
        assert_eq!(array, vec!["192.168.1.20".parse::<IpAddr>().unwrap()]);
    }

    #[test]
    fn garbage_is_ignored() {
        assert!(messages(&[0xff, 0x00, 0x13]).is_empty());
        assert!(messages(b"#bundle\0\0\0\0\0\0\0\0\0\xff\xff\xff\xff").is_empty());
    }
}
