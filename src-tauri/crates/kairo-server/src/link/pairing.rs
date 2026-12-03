//! Pairing: the director shows a six-digit code, the worker types it.
//!
//! The code is never sent. Both PCs run SPAKE2 (a password-authenticated key exchange) with it, so a
//! PC listening on the network learns nothing it can test guesses against, and each wrong guess
//! costs one attempt. The worker proves it knew the code first; only then does the director prove
//! it back and hand over nothing at all: the shared secret is worked out on both sides from the
//! exchange. The code lives two minutes, works once, and dies after five wrong tries.

use std::collections::VecDeque;
use std::net::SocketAddr;
use std::time::{Duration, Instant};

use ring::hmac;
use serde_json::{json, Value};
use spake2::{Ed25519Group, Identity, Password, Spake2};

use super::proto::{hex, unhex};

pub(crate) const CODE_TTL: Duration = Duration::from_secs(120);
const ATTEMPT_TTL: Duration = Duration::from_secs(30);
const MAX_FAILURES: u8 = 5;
const MAX_STARTS: usize = 8;
const START_WINDOW: Duration = Duration::from_secs(60);
const LOCKOUT: Duration = Duration::from_secs(1);

/// The two roles in the exchange. Fixed names; the PCs' own ids go into the proofs.
const WORKER: &[u8] = b"kairo-link-worker";
const DIRECTOR: &[u8] = b"kairo-link-director";

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum PairError {
    /// No code is showing.
    NoCode,
    /// Too many tries, too fast.
    TooMany,
    /// The request was not what a PC sends.
    Bad,
    /// The code did not match.
    Wrong,
}

impl PairError {
    pub(crate) fn status(&self) -> axum::http::StatusCode {
        use axum::http::StatusCode as S;
        match self {
            PairError::NoCode => S::CONFLICT,
            PairError::TooMany => S::TOO_MANY_REQUESTS,
            PairError::Bad => S::BAD_REQUEST,
            PairError::Wrong => S::FORBIDDEN,
        }
    }
    pub(crate) fn message(&self) -> &'static str {
        match self {
            PairError::NoCode => "That PC isn't showing a pairing code.",
            PairError::TooMany => "Too many tries. Wait a minute.",
            PairError::Bad => "That wasn't a pairing request.",
            PairError::Wrong => "That code didn't match.",
        }
    }
}

struct Attempt {
    id: String,
    key: Vec<u8>,
    transcript: Vec<u8>,
    worker_id: String,
    worker_name: String,
    until: Instant,
}

struct Code {
    code: String,
    until: Instant,
    failures: u8,
    starts: VecDeque<Instant>,
    attempt: Option<Attempt>,
    locked_until: Option<Instant>,
}

/// The director's side of pairing: at most one code at a time.
#[derive(Default)]
pub(crate) struct Pairing {
    code: Option<Code>,
}

pub(crate) struct Started {
    pub attempt: String,
    pub msg: Vec<u8>,
}

pub(crate) struct Finished {
    pub secret: Vec<u8>,
    pub worker_id: String,
    pub worker_name: String,
    /// The director's proof, for the worker to check.
    pub proof: Vec<u8>,
}

fn random_code() -> String {
    loop {
        let mut b = [0u8; 4];
        if getrandom::fill(&mut b).is_err() {
            continue;
        }
        let n = u32::from_le_bytes(b);
        // Whole range of 4_294_967_296 divided evenly by 1_000_000: drop the uneven tail.
        if n < 4_294_000_000 {
            return format!("{:06}", n % 1_000_000);
        }
    }
}

fn transcript(worker_id: &str, director_id: &str, msg_w: &[u8], msg_d: &[u8]) -> Vec<u8> {
    let mut t = format!("kairo-link-pair-v1|{worker_id}|{director_id}|").into_bytes();
    t.extend_from_slice(msg_w);
    t.push(b'|');
    t.extend_from_slice(msg_d);
    t
}

fn tag(key: &[u8], label: u8, transcript: &[u8]) -> Vec<u8> {
    let k = hmac::Key::new(hmac::HMAC_SHA256, key);
    let mut m = vec![label];
    m.extend_from_slice(transcript);
    hmac::sign(&k, &m).as_ref().to_vec()
}

impl Pairing {
    /// A new code, replacing any showing. Returns it.
    pub(crate) fn show(&mut self, now: Instant) -> String {
        let code = random_code();
        self.code = Some(Code { code: code.clone(), until: now + CODE_TTL, failures: 0, starts: VecDeque::new(), attempt: None, locked_until: None });
        code
    }

    pub(crate) fn cancel(&mut self) {
        self.code = None;
    }

    /// The code and how long it has left, while it is showing.
    pub(crate) fn showing(&mut self, now: Instant) -> Option<(String, u64)> {
        self.live(now).map(|c| (c.code.clone(), c.until.saturating_duration_since(now).as_secs()))
    }

    fn live(&mut self, now: Instant) -> Option<&mut Code> {
        if self.code.as_ref().is_some_and(|c| now >= c.until || c.failures >= MAX_FAILURES) {
            self.code = None;
        }
        self.code.as_mut()
    }

    /// The worker's first message. Counts toward the rate limit whether or not it goes on.
    pub(crate) fn start(&mut self, now: Instant, director_id: &str, worker_id: &str, worker_name: &str, msg_w: &[u8]) -> Result<Started, PairError> {
        let c = self.live(now).ok_or(PairError::NoCode)?;
        if c.locked_until.is_some_and(|t| now < t) {
            return Err(PairError::TooMany);
        }
        c.starts.retain(|t| now.duration_since(*t) < START_WINDOW);
        if c.starts.len() >= MAX_STARTS {
            return Err(PairError::TooMany);
        }
        c.starts.push_back(now);
        if worker_id.len() < 8 || worker_id.len() > 64 || !worker_id.bytes().all(|b| b.is_ascii_hexdigit()) || worker_id == director_id || msg_w.len() > 64 {
            return Err(PairError::Bad);
        }
        let (state, msg_d) = Spake2::<Ed25519Group>::start_b(&Password::new(c.code.as_bytes()), &Identity::new(WORKER), &Identity::new(DIRECTOR));
        let key = match state.finish(msg_w) {
            Ok(k) => k,
            Err(_) => {
                c.failures += 1;
                return Err(PairError::Bad);
            }
        };
        let attempt = crate::util::random_hex(16);
        c.attempt = Some(Attempt {
            id: attempt.clone(),
            key,
            transcript: transcript(worker_id, director_id, msg_w, &msg_d),
            worker_id: worker_id.to_string(),
            worker_name: worker_name.to_string(),
            until: now + ATTEMPT_TTL,
        });
        Ok(Started { attempt, msg: msg_d })
    }

    /// The worker's proof that it knew the code. A wrong one costs an attempt; the fifth ends the code.
    /// A right one uses the code up.
    pub(crate) fn finish(&mut self, now: Instant, attempt_id: &str, worker_proof: &[u8]) -> Result<Finished, PairError> {
        let c = self.live(now).ok_or(PairError::NoCode)?;
        let attempt = c.attempt.take().filter(|a| a.id == attempt_id && now < a.until).ok_or(PairError::Bad)?;
        let key = hmac::Key::new(hmac::HMAC_SHA256, &attempt.key);
        let mut m = vec![b'W'];
        m.extend_from_slice(&attempt.transcript);
        if hmac::verify(&key, &m, worker_proof).is_err() {
            c.failures += 1;
            c.locked_until = Some(now + LOCKOUT);
            return Err(PairError::Wrong);
        }
        let secret = tag(&attempt.key, b'S', &attempt.transcript);
        let proof = tag(&attempt.key, b'D', &attempt.transcript);
        self.code = None;
        Ok(Finished { secret, worker_id: attempt.worker_id, worker_name: attempt.worker_name, proof })
    }
}

/// A private address, from what a person typed: "192.168.1.20:7788".
pub(crate) fn parse_addr(text: &str) -> Result<SocketAddr, &'static str> {
    let addr: SocketAddr = text.trim().parse().map_err(|_| "Type the address like 192.168.1.20:7788.")?;
    if !super::guard::is_private(addr.ip()) {
        return Err("That isn't an address on this network.");
    }
    Ok(addr)
}

pub(crate) struct Joined {
    pub director_id: String,
    pub director_name: String,
    pub secret: Vec<u8>,
}

/// The worker's side: pairs with the director at `addr` using the code a person typed.
pub(crate) async fn join(addr: SocketAddr, code: &str, my_id: &str, my_name: &str) -> Result<Joined, String> {
    let client = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(8)).build().map_err(|e| e.to_string())?;
    let (state, msg_w) = Spake2::<Ed25519Group>::start_a(&Password::new(code.as_bytes()), &Identity::new(WORKER), &Identity::new(DIRECTOR));
    let url = |p: &str| format!("http://{addr}{p}");
    let say = |r: Value| r["message"].as_str().unwrap_or("That PC didn't accept the pairing.").to_string();
    let r = client.post(url("/link/pair/start")).json(&json!({ "id": my_id, "name": my_name, "role": "standalone", "msg": hex(&msg_w) })).send().await.map_err(|_| "Couldn't reach that PC.".to_string())?;
    let ok = r.status().is_success();
    let body: Value = r.json().await.unwrap_or(Value::Null);
    if !ok {
        return Err(say(body));
    }
    if body["role"].as_str() != Some("director") {
        return Err("That PC isn't a director.".into());
    }
    let (attempt, director_id, director_name) = (body["attempt"].as_str().unwrap_or(""), body["id"].as_str().unwrap_or(""), body["name"].as_str().unwrap_or("Director").chars().take(40).collect::<String>());
    let msg_d = body["msg"].as_str().and_then(unhex).ok_or("That PC sent something unexpected.")?;
    let key = state.finish(&msg_d).map_err(|_| "That PC sent something unexpected.".to_string())?;
    let t = transcript(my_id, director_id, &msg_w, &msg_d);
    let r = client.post(url("/link/pair/finish")).json(&json!({ "attempt": attempt, "proof": hex(&tag(&key, b'W', &t)) })).send().await.map_err(|_| "Couldn't reach that PC.".to_string())?;
    let ok = r.status().is_success();
    let body: Value = r.json().await.unwrap_or(Value::Null);
    if !ok {
        return Err(say(body));
    }
    // The director proves it knew the code too: a PC that only relayed our messages can't.
    let key_hmac = hmac::Key::new(hmac::HMAC_SHA256, &key);
    let mut m = vec![b'D'];
    m.extend_from_slice(&t);
    if body["proof"].as_str().and_then(unhex).is_none_or(|p| hmac::verify(&key_hmac, &m, &p).is_err()) {
        return Err("That PC couldn't prove it is the one showing the code.".into());
    }
    Ok(Joined { director_id: director_id.to_string(), director_name, secret: tag(&key, b'S', &t) })
}

#[cfg(test)]
mod tests {
    use super::*;

    const D: &str = "aaaaaaaaaaaaaaaa";
    const W: &str = "bbbbbbbbbbbbbbbb";

    /// The worker's two steps against a `Pairing`, with a given code typed.
    fn run(p: &mut Pairing, now: Instant, typed: &str) -> Result<Finished, PairError> {
        let (state, msg_w) = Spake2::<Ed25519Group>::start_a(&Password::new(typed.as_bytes()), &Identity::new(WORKER), &Identity::new(DIRECTOR));
        let s = p.start(now, D, W, "Booth", &msg_w)?;
        let key = state.finish(&s.msg).unwrap();
        let t = transcript(W, D, &msg_w, &s.msg);
        p.finish(now, &s.attempt, &tag(&key, b'W', &t))
    }

    #[test]
    fn the_right_code_works_once() {
        let mut p = Pairing::default();
        let now = Instant::now();
        let code = p.show(now);
        assert_eq!(code.len(), 6);
        assert!(code.bytes().all(|b| b.is_ascii_digit()));
        let f = run(&mut p, now, &code).unwrap();
        assert_eq!((f.worker_id.as_str(), f.worker_name.as_str(), f.secret.len()), (W, "Booth", 32));
        assert_eq!(run(&mut p, now, &code).err(), Some(PairError::NoCode), "a used code is gone");
    }

    #[test]
    fn both_sides_work_out_the_same_secret() {
        let mut p = Pairing::default();
        let now = Instant::now();
        let code = p.show(now);
        let (state, msg_w) = Spake2::<Ed25519Group>::start_a(&Password::new(code.as_bytes()), &Identity::new(WORKER), &Identity::new(DIRECTOR));
        let s = p.start(now, D, W, "Booth", &msg_w).unwrap();
        let key = state.finish(&s.msg).unwrap();
        let t = transcript(W, D, &msg_w, &s.msg);
        let f = p.finish(now, &s.attempt, &tag(&key, b'W', &t)).unwrap();
        assert_eq!(f.secret, tag(&key, b'S', &t));
        assert_eq!(f.proof, tag(&key, b'D', &t));
    }

    #[test]
    fn a_wrong_code_is_refused_and_five_wrong_ones_end_the_code() {
        let mut p = Pairing::default();
        let mut now = Instant::now();
        let code = p.show(now);
        let wrong = if code == "000000" { "000001" } else { "000000" };
        for _ in 0..5 {
            assert_eq!(run(&mut p, now, wrong).err(), Some(PairError::Wrong));
            now += LOCKOUT + Duration::from_millis(1);
        }
        assert_eq!(run(&mut p, now, &code).err(), Some(PairError::NoCode), "the right code is dead too");
    }

    #[test]
    fn a_wrong_try_locks_out_the_next_for_a_moment() {
        let mut p = Pairing::default();
        let now = Instant::now();
        let code = p.show(now);
        let wrong = if code == "111111" { "111112" } else { "111111" };
        assert_eq!(run(&mut p, now, wrong).err(), Some(PairError::Wrong));
        assert_eq!(run(&mut p, now, &code).err(), Some(PairError::TooMany));
        assert!(run(&mut p, now + LOCKOUT + Duration::from_millis(1), &code).is_ok());
    }

    #[test]
    fn a_code_expires() {
        let mut p = Pairing::default();
        let now = Instant::now();
        let code = p.show(now);
        assert!(p.showing(now).is_some());
        assert_eq!(run(&mut p, now + CODE_TTL + Duration::from_secs(1), &code).err(), Some(PairError::NoCode));
        assert!(p.showing(now + CODE_TTL).is_none());
    }

    #[test]
    fn starts_are_rate_limited() {
        let mut p = Pairing::default();
        let now = Instant::now();
        p.show(now);
        let (_, msg_w) = Spake2::<Ed25519Group>::start_a(&Password::new(b"123456"), &Identity::new(WORKER), &Identity::new(DIRECTOR));
        for _ in 0..MAX_STARTS {
            assert!(p.start(now, D, W, "x", &msg_w).is_ok());
        }
        assert_eq!(p.start(now, D, W, "x", &msg_w).err(), Some(PairError::TooMany));
        assert!(p.start(now + START_WINDOW + Duration::from_secs(1), D, W, "x", &msg_w).is_ok(), "the window moves on");
    }

    #[test]
    fn no_code_showing_means_no_pairing() {
        let mut p = Pairing::default();
        assert_eq!(run(&mut p, Instant::now(), "123456").err(), Some(PairError::NoCode));
    }

    #[test]
    fn a_bad_id_or_this_pcs_own_id_is_refused() {
        let mut p = Pairing::default();
        let now = Instant::now();
        p.show(now);
        let (_, msg_w) = Spake2::<Ed25519Group>::start_a(&Password::new(b"123456"), &Identity::new(WORKER), &Identity::new(DIRECTOR));
        assert_eq!(p.start(now, D, "nothex!!", "x", &msg_w).err(), Some(PairError::Bad));
        assert_eq!(p.start(now, D, D, "x", &msg_w).err(), Some(PairError::Bad));
    }

    #[test]
    fn addresses_typed_by_hand_must_be_private() {
        assert!(parse_addr("192.168.1.20:7788").is_ok());
        assert!(parse_addr("127.0.0.1:9").is_ok());
        assert!(parse_addr("8.8.8.8:7788").is_err());
        assert!(parse_addr("kairo.example:7788").is_err());
    }
}
