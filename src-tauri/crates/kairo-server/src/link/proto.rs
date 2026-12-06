//! What goes over the link between two PCs: signed frames, and the keys they are signed with.
//!
//! A connection starts with a request signed by the pairing secret (guard.rs). After that every frame
//! is signed again with a key made from the secret and that connection's own nonce, with the
//! direction and a counter inside the signature, so a captured frame can't be replayed on another
//! connection, sent back the other way, or played twice on the same one.

use ring::hmac;
use serde_json::{json, Value};

/// The largest frame either side accepts.
pub(crate) const MAX_FRAME: usize = 320 * 1024;

pub(crate) fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub(crate) fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 || !s.is_ascii() {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}

/// A key derived from `secret`: HMAC(secret, "label|extra").
pub(crate) fn derive_key(secret: &[u8], label: &str, extra: &str) -> hmac::Key {
    let k = hmac::Key::new(hmac::HMAC_SHA256, secret);
    let tag = hmac::sign(&k, format!("{label}|{extra}").as_bytes());
    hmac::Key::new(hmac::HMAC_SHA256, tag.as_ref())
}

/// The key one connection's frames are signed with.
pub(crate) fn session_key(secret: &[u8], nonce: &str) -> hmac::Key {
    derive_key(secret, "kairo-link-session-v1", nonce)
}

/// Which end sent a frame: part of what is signed, so a frame can't be reflected back.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum End {
    Dialer,
    Listener,
}

impl End {
    fn byte(self) -> u8 {
        match self {
            End::Dialer => b'D',
            End::Listener => b'L',
        }
    }
    pub(crate) fn other(self) -> End {
        match self {
            End::Dialer => End::Listener,
            End::Listener => End::Dialer,
        }
    }
}

pub(crate) struct Sealer {
    key: hmac::Key,
    end: End,
    seq: u64,
}

impl Sealer {
    pub(crate) fn new(key: hmac::Key, end: End) -> Sealer {
        Sealer { key, end, seq: 0 }
    }

    /// One text frame: `{"b": "<body>", "m": "<signature>"}`.
    pub(crate) fn seal(&mut self, t: &str, d: Value) -> String {
        self.seq += 1;
        let body = json!({ "q": self.seq, "t": t, "d": d }).to_string();
        let mut msg = vec![self.end.byte()];
        msg.extend_from_slice(body.as_bytes());
        let tag = hmac::sign(&self.key, &msg);
        json!({ "b": body, "m": hex(tag.as_ref()) }).to_string()
    }
}

pub(crate) struct Opener {
    key: hmac::Key,
    /// The end the frames come from.
    from: End,
    last: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum OpenError {
    Malformed,
    BadSignature,
    Replay,
}

pub(crate) struct Opened {
    pub t: String,
    pub d: Value,
}

impl Opener {
    pub(crate) fn new(key: hmac::Key, from: End) -> Opener {
        Opener { key, from, last: 0 }
    }

    pub(crate) fn open(&mut self, text: &str) -> Result<Opened, OpenError> {
        if text.len() > MAX_FRAME {
            return Err(OpenError::Malformed);
        }
        let outer: Value = serde_json::from_str(text).map_err(|_| OpenError::Malformed)?;
        let (body, mac) = (outer["b"].as_str().ok_or(OpenError::Malformed)?, outer["m"].as_str().and_then(unhex).ok_or(OpenError::Malformed)?);
        let mut msg = vec![self.from.byte()];
        msg.extend_from_slice(body.as_bytes());
        hmac::verify(&self.key, &msg, &mac).map_err(|_| OpenError::BadSignature)?;
        let b: Value = serde_json::from_str(body).map_err(|_| OpenError::Malformed)?;
        let q = b["q"].as_u64().ok_or(OpenError::Malformed)?;
        if q <= self.last {
            return Err(OpenError::Replay);
        }
        self.last = q;
        Ok(Opened { t: b["t"].as_str().ok_or(OpenError::Malformed)?.to_string(), d: b["d"].clone() })
    }
}

/// The same JSON written the same way everywhere (keys in order), so two PCs agree on a change's fingerprint.
pub(crate) fn canonical(v: &Value) -> String {
    match v {
        Value::Object(m) => {
            let mut keys: Vec<&String> = m.keys().collect();
            keys.sort();
            let parts: Vec<String> = keys.into_iter().map(|k| format!("{}:{}", Value::String(k.clone()), canonical(&m[k]))).collect();
            format!("{{{}}}", parts.join(","))
        }
        Value::Array(a) => format!("[{}]", a.iter().map(canonical).collect::<Vec<_>>().join(",")),
        other => other.to_string(),
    }
}

pub(crate) fn fingerprint(v: &Value) -> String {
    use sha2::{Digest, Sha256};
    hex(&Sha256::digest(canonical(v).as_bytes()))[..32].to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pair() -> (Sealer, Opener, Sealer, Opener) {
        let key = || session_key(b"secret", "nonce-1");
        (Sealer::new(key(), End::Dialer), Opener::new(key(), End::Dialer), Sealer::new(key(), End::Listener), Opener::new(key(), End::Listener))
    }

    #[test]
    fn a_frame_opens_once_and_only_in_order() {
        let (mut d_seal, mut l_open, _, _) = pair();
        let a = d_seal.seal("ping", json!({}));
        let b = d_seal.seal("hello", json!({ "x": 1 }));
        assert_eq!(l_open.open(&a).unwrap().t, "ping");
        assert_eq!(l_open.open(&b).unwrap().d["x"], 1);
        assert_eq!(l_open.open(&a).err(), Some(OpenError::Replay), "played twice");
    }

    #[test]
    fn a_frame_sent_one_way_is_not_taken_the_other_way() {
        let (mut d_seal, _, _, mut d_open) = pair();
        // The listener's opener expects the dialer's end; this one expects the listener's.
        let f = d_seal.seal("ping", json!({}));
        assert_eq!(d_open.open(&f).err(), Some(OpenError::BadSignature));
    }

    #[test]
    fn another_connections_key_or_a_changed_body_is_refused() {
        let (mut d_seal, mut l_open, _, _) = pair();
        let mut other = Sealer::new(session_key(b"secret", "nonce-2"), End::Dialer);
        assert_eq!(l_open.open(&other.seal("ping", json!({}))).err(), Some(OpenError::BadSignature));
        let f = d_seal.seal("ping", json!({ "n": 1 })).replace("\\\"n\\\":1", "\\\"n\\\":2");
        assert_eq!(l_open.open(&f).err(), Some(OpenError::BadSignature));
        assert_eq!(l_open.open("not json").err(), Some(OpenError::Malformed));
    }

    #[test]
    fn the_same_content_has_the_same_fingerprint_whatever_the_key_order() {
        let a: Value = serde_json::from_str(r#"{"a":1,"b":{"x":[1,2],"y":null}}"#).unwrap();
        let b: Value = serde_json::from_str(r#"{"b":{"y":null,"x":[1,2]},"a":1}"#).unwrap();
        assert_eq!(fingerprint(&a), fingerprint(&b));
        assert_ne!(fingerprint(&a), fingerprint(&json!({ "a": 2 })));
    }
}
