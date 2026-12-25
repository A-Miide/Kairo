//! The one guard every link request goes through, and the one rule for what a worker may say.
//!
//! Network level (`guard`): the address must be on a private network, and every request except the
//! two pairing steps must be signed with a pairing secret this PC holds (a fresh nonce, a recent
//! time). Nothing is checked route by route: a route added to the link router is behind this guard.
//!
//! Message level (`admit`): once a connection is open, what each side may send is a short list. The
//! director refuses anything from a worker except preparation changes, so a live action (start a
//! segment, fire lights, put something on screen) from a worker never reaches any code that could do
//! it, whatever sent it.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};

use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::Next;
use axum::response::Response;
use ring::hmac;

use super::proto::{hex, unhex};
use super::Role;
use crate::Shared;

pub(crate) const H_PEER: &str = "x-kairo-peer";
pub(crate) const H_TS: &str = "x-kairo-ts";
pub(crate) const H_NONCE: &str = "x-kairo-nonce";
pub(crate) const H_SIG: &str = "x-kairo-sig";
/// On a refusal: why, where the other PC may know (only its clock).
pub(crate) const H_WHY: &str = "x-kairo-why";
pub(crate) const WHY_CLOCK: &str = "clock";

/// The pairing steps: they carry no signature (the two PCs have no secret yet) and prove the code instead.
pub(crate) const OPEN_PATHS: [&str; 2] = ["/link/pair/start", "/link/pair/finish"];

/// A request is accepted this far from this PC's clock (church PCs' clocks drift).
const MAX_SKEW_MS: u64 = 5 * 60 * 1000;
const NONCE_KEEP_MS: u64 = 10 * 60 * 1000;
const NONCE_MAX: usize = 4096;

/// RFC 1918, link-local and loopback (and the IPv6 equivalents). Anything else is a public address.
pub(crate) fn is_private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(a) => a.is_loopback() || a.is_private() || a.is_link_local(),
        IpAddr::V6(a) => {
            if let Some(v4) = a.to_ipv4_mapped() {
                return is_private(IpAddr::V4(v4));
            }
            let first = a.segments()[0];
            a.is_loopback() || (first & 0xfe00) == 0xfc00 || (first & 0xffc0) == 0xfe80
        }
    }
}

pub(crate) fn request_signature(secret: &[u8], method: &str, path: &str, ts: u64, nonce: &str) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret);
    hex(hmac::sign(&key, format!("kairo-link-v1\n{method}\n{path}\n{ts}\n{nonce}").as_bytes()).as_ref())
}

fn signature_ok(secret: &[u8], method: &str, path: &str, ts: u64, nonce: &str, sig: &str) -> bool {
    let (Some(sig), key) = (unhex(sig), hmac::Key::new(hmac::HMAC_SHA256, secret)) else { return false };
    hmac::verify(&key, format!("kairo-link-v1\n{method}\n{path}\n{ts}\n{nonce}").as_bytes(), &sig).is_ok()
}

/// Nonces already seen: a captured request can't be sent again.
#[derive(Default)]
pub(crate) struct NonceCache(HashMap<String, u64>);

impl NonceCache {
    /// False when `key` was seen already.
    pub(crate) fn fresh(&mut self, key: String, now: u64) -> bool {
        if self.0.len() >= NONCE_MAX {
            self.0.retain(|_, at| now.saturating_sub(*at) < NONCE_KEEP_MS);
            if self.0.len() >= NONCE_MAX {
                let oldest = self.0.iter().min_by_key(|(_, at)| **at).map(|(k, _)| k.clone());
                if let Some(k) = oldest {
                    self.0.remove(&k);
                }
            }
        }
        match self.0.get(&key) {
            Some(at) if now.saturating_sub(*at) < NONCE_KEEP_MS => false,
            _ => {
                self.0.insert(key, now);
                true
            }
        }
    }
}

/// Who the guard let in (set on the request for the route behind it).
#[derive(Clone, Debug)]
pub(crate) struct Authed {
    pub peer_id: String,
    pub nonce: String,
}

fn refuse(status: StatusCode, code: &str) -> Response {
    // The same words whatever was wrong: no PC id or secret is confirmed or denied.
    crate::util::error(status, code, "Not allowed.")
}

fn header<'a>(h: &'a HeaderMap, name: &str) -> Option<&'a str> {
    h.get(name).and_then(|v| v.to_str().ok())
}

/// The central guard (a middleware on the whole link router).
pub(crate) async fn guard(State(app): State<Shared>, ConnectInfo(remote): ConnectInfo<SocketAddr>, mut req: Request, next: Next) -> Response {
    if !is_private(remote.ip()) {
        return refuse(StatusCode::FORBIDDEN, "forbidden_network");
    }
    // Only a director answers. A worker or a standalone PC has no door open for this.
    if app.link.role() != Role::Director {
        return refuse(StatusCode::NOT_FOUND, "not_found");
    }
    let path = req.uri().path().to_string();
    if OPEN_PATHS.contains(&path.as_str()) {
        return next.run(req).await;
    }
    let h = req.headers();
    let (Some(peer), Some(ts), Some(nonce), Some(sig)) = (header(h, H_PEER), header(h, H_TS).and_then(|t| t.parse::<u64>().ok()), header(h, H_NONCE), header(h, H_SIG)) else {
        return refuse(StatusCode::UNAUTHORIZED, "unauthorized");
    };
    let (peer, nonce, sig) = (peer.to_string(), nonce.to_string(), sig.to_string());
    let now = crate::util::epoch_ms();
    if nonce.len() < 16 || nonce.len() > 64 {
        return refuse(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    let Some(secret) = app.link.secret_of(&peer) else {
        return refuse(StatusCode::UNAUTHORIZED, "unauthorized");
    };
    if !signature_ok(&secret, req.method().as_str(), &path, ts, &nonce, &sig) {
        return refuse(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    // Said only to a PC that signed with the right secret: a person can put a clock right, but not guess that it is wrong.
    if now.abs_diff(ts) > MAX_SKEW_MS {
        app.link.clock_differs(&peer);
        let mut r = refuse(StatusCode::UNAUTHORIZED, "clock");
        r.headers_mut().insert(H_WHY, axum::http::HeaderValue::from_static(WHY_CLOCK));
        return r;
    }
    if !app.link.fresh_nonce(format!("{peer}|{nonce}"), now) {
        return refuse(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    req.extensions_mut().insert(Authed { peer_id: peer, nonce });
    next.run(req).await
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Admit {
    Ok,
    /// A live action from a worker: never allowed.
    LiveFromWorker,
    Unknown,
}

/// Names a worker might use for something live. Only used to say why a message was refused.
const LIVE_NAMES: [&str; 13] = ["start", "stop", "go", "show", "clear", "lights", "message", "timer", "segment", "screen", "action", "live", "cue"];

/// What the PC in role `local` accepts from the PC on the other end.
pub(crate) fn admit(local: Role, t: &str) -> Admit {
    let allowed: &[&str] = match local {
        // From a worker: preparation and housekeeping only.
        Role::Director => &["hello", "ping", "unlink", "change", super::live::STATE, super::live::DONE],
        // From the director: housekeeping, answers to changes, read-only live status, a read-only copy of its items,
        // and live actions for an area it gave this PC (live.rs takes them only for such an area).
        Role::Worker => &["hello", "ping", "unlink", "policy", "ack", "nack", "status", "copy", super::live::CUE],
        Role::Standalone => &[],
    };
    if allowed.contains(&t) {
        Admit::Ok
    } else if local == Role::Director && (LIVE_NAMES.contains(&t) || t.starts_with("live") || t.contains("segment") || t.contains("lights")) {
        Admit::LiveFromWorker
    } else {
        Admit::Unknown
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_private_addresses_pass() {
        for ok in ["10.0.0.4", "172.16.5.1", "172.31.255.255", "192.168.1.20", "169.254.3.3", "127.0.0.1", "::1", "fd12:3456::1", "fe80::1", "::ffff:192.168.0.9"] {
            assert!(is_private(ok.parse().unwrap()), "{ok}");
        }
        for bad in ["8.8.8.8", "172.32.0.1", "11.0.0.1", "100.64.0.1", "2001:4860:4860::8888", "::ffff:8.8.8.8", "192.169.0.1"] {
            assert!(!is_private(bad.parse().unwrap()), "{bad}");
        }
    }

    #[test]
    fn signatures_need_the_right_secret_and_every_part() {
        let sig = request_signature(b"s1", "GET", "/link/ws", 100, "n".repeat(16).as_str());
        let n = "n".repeat(16);
        assert!(signature_ok(b"s1", "GET", "/link/ws", 100, &n, &sig));
        assert!(!signature_ok(b"s2", "GET", "/link/ws", 100, &n, &sig));
        assert!(!signature_ok(b"s1", "POST", "/link/ws", 100, &n, &sig));
        assert!(!signature_ok(b"s1", "GET", "/link/other", 100, &n, &sig));
        assert!(!signature_ok(b"s1", "GET", "/link/ws", 101, &n, &sig));
        assert!(!signature_ok(b"s1", "GET", "/link/ws", 100, &n, "zz"));
    }

    #[test]
    fn a_nonce_is_good_once() {
        let mut c = NonceCache::default();
        assert!(c.fresh("a|1".into(), 1_000));
        assert!(!c.fresh("a|1".into(), 2_000));
        assert!(c.fresh("a|2".into(), 2_000));
        assert!(c.fresh("a|1".into(), 1_000 + NONCE_KEEP_MS + 1), "old enough to be forgotten");
    }

    #[test]
    fn a_worker_can_prepare_but_never_go_live() {
        assert_eq!(admit(Role::Director, "change"), Admit::Ok);
        assert_eq!(admit(Role::Director, "hello"), Admit::Ok);
        for live in ["start", "stop", "lights", "segment-start", "screen", "message", "live-event", "go", "timer", "action", "cue"] {
            assert_eq!(admit(Role::Director, live), Admit::LiveFromWorker, "{live}");
        }
        assert_eq!(admit(Role::Director, "status"), Admit::Unknown, "status flows only from the director");
        assert_eq!(admit(Role::Director, "ack"), Admit::Unknown);
        assert_eq!(admit(Role::Worker, "change"), Admit::Unknown, "the director never sends changes");
        assert_eq!(admit(Role::Worker, "status"), Admit::Ok);
        assert_eq!(admit(Role::Worker, "cue"), Admit::Ok, "the director's live action for an area it gave");
        assert_eq!(admit(Role::Director, "state"), Admit::Ok, "what the PC running an area reports");
        assert_eq!(admit(Role::Director, "done"), Admit::Ok, "its answer to a cue");
        assert_eq!(admit(Role::Worker, "done"), Admit::Unknown);
        assert_eq!(admit(Role::Standalone, "hello"), Admit::Unknown);
    }
}
