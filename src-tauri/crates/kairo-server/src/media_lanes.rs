//! Video and sound travel on addresses of their own, so Kairo's own requests never wait behind them.
//!
//! A browser opens at most six connections to one address, for all its windows together, and a long video holds one for as
//! long as it plays. With six on the outputs and in the app, everything else Kairo asked for stood in line: at a church on
//! 27 Dec 2026 nothing was answered for 52 seconds, with the server idle. A video asked for at the main address is therefore
//! sent on to one of these, the one with the least on it. The same routes and the same guards answer there, for reading
//! video and sound only.

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt as _;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

/// Room for 36 long videos at once: more than any computer plays.
const LANES: usize = 6;

struct Lane {
    port: u16,
    /// Videos being read here now.
    busy: AtomicUsize,
}

/// Counts one video on a lane until its answer has been read or given up.
struct OnLane(Arc<Lane>);
impl Drop for OnLane {
    fn drop(&mut self) {
        self.0.busy.fetch_sub(1, Ordering::Relaxed);
    }
}

#[derive(Clone)]
struct Lanes {
    main: u16,
    lanes: Arc<Vec<Arc<Lane>>>,
    /// Where the next look for a free lane begins.
    turn: Arc<AtomicUsize>,
}

impl Lanes {
    /// The lane with the least on it. Videos that open together are all sent before the first is counted, so each look
    /// begins one further on.
    fn free(&self) -> Option<&Arc<Lane>> {
        let n = self.lanes.len();
        let from = self.turn.fetch_add(1, Ordering::Relaxed);
        (0..n).map(|i| &self.lanes[from.wrapping_add(i) % n]).min_by_key(|l| l.busy.load(Ordering::Relaxed))
    }
}

/// Opens the lanes and returns `router` with its videos sent on to them. With none open (no free port) it answers them itself.
pub(crate) async fn open(router: axum::Router, main: u16) -> axum::Router {
    let mut lanes = Vec::new();
    for _ in 0..LANES {
        let listener = match tokio::net::TcpListener::bind(("127.0.0.1", 0)).await {
            Ok(l) => l,
            Err(e) => {
                eprintln!("[Server] No separate address for video: {e}");
                break;
            }
        };
        let Ok(at) = listener.local_addr() else { break };
        let lane = Arc::new(Lane { port: at.port(), busy: AtomicUsize::new(0) });
        let on_it = router.clone().layer(middleware::from_fn_with_state(lane.clone(), media_only));
        tokio::spawn(async move {
            if let Err(e) = axum::serve(listener, on_it).await {
                eprintln!("[Server] An address for video closed: {e}");
            }
        });
        lanes.push(lane);
    }
    router.layer(middleware::from_fn_with_state(Lanes { main, lanes: Arc::new(lanes), turn: Arc::default() }, send_on))
}

fn is_media(res: &Response) -> bool {
    let kind = res.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
    res.status().is_success() && (kind.starts_with("video/") || kind.starts_with("audio/"))
}

/// A player asking, in a way that lets the page go on reading the pictures it plays (client_common.js marks every one so).
/// Anything else is answered where it asked: a file fetched by the page, a player in another program.
fn asked_by_a_player(method: &Method, headers: &HeaderMap) -> bool {
    let says = |name: &str| headers.get(name).and_then(|v| v.to_str().ok()).unwrap_or("");
    method == Method::GET && matches!(says("sec-fetch-dest"), "video" | "audio") && says("sec-fetch-mode") == "cors"
}

async fn send_on(State(to): State<Lanes>, req: Request, next: Next) -> Response {
    // Only when it was asked for at this very address: through a tunnel or a proxy the lanes can't be reached.
    let name = req.headers().get(header::HOST).and_then(|h| h.to_str().ok()).and_then(|h| h.strip_suffix(&format!(":{}", to.main))).map(str::to_string);
    let path = req.uri().path_and_query().map(|p| p.as_str().to_string()).unwrap_or_default();
    // Sent on before the file is looked at: on a busy disk that took seconds, with one of the six connections held. Whether it
    // may be read, and is there, is answered on the lane.
    if !asked_by_a_player(req.method(), req.headers()) {
        return next.run(req).await;
    }
    let (Some(name), Some(lane)) = (name, to.free()) else { return next.run(req).await };
    let Ok(there) = HeaderValue::from_str(&format!("http://{name}:{}{path}", lane.port)) else { return next.run(req).await };
    (StatusCode::TEMPORARY_REDIRECT, [(header::LOCATION, there), (header::CACHE_CONTROL, HeaderValue::from_static("no-store"))]).into_response()
}

async fn media_only(State(lane): State<Arc<Lane>>, req: Request, next: Next) -> Response {
    if !matches!(*req.method(), Method::GET | Method::HEAD) || req.headers().contains_key(header::UPGRADE) {
        return crate::util::error(StatusCode::METHOD_NOT_ALLOWED, "media_only", "This address only plays video and sound.");
    }
    let res = next.run(req).await;
    if res.status().is_success() && !is_media(&res) {
        return crate::util::error(StatusCode::NOT_FOUND, "media_only", "This address only plays video and sound.");
    }
    lane.busy.fetch_add(1, Ordering::Relaxed);
    let on = OnLane(lane);
    res.map(|body| {
        Body::from_stream(body.into_data_stream().inspect(move |_| {
            let _until_read = &on;
        }))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    struct Kairo {
        dir: std::path::PathBuf,
        port: u16,
    }
    async fn kairo(tag: &str) -> Kairo {
        let dir = crate::util::test_util::temp_dir(tag);
        let bin = dir.join("media").join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("long.mp4"), vec![7u8; 32 * 1024 * 1024]).unwrap();
        std::fs::write(dir.join("page.html"), "<p>Hello</p>").unwrap();
        let app = crate::util::test_util::app(&dir, dir.clone());
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let router = open(crate::router(&app), port).await;
        tokio::spawn(async move { axum::serve(listener, router).await.ok() });
        Kairo { dir, port }
    }
    fn client() -> reqwest::Client {
        reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(10)).build().unwrap()
    }
    impl Kairo {
        fn player(&self, path: &str) -> reqwest::RequestBuilder {
            client().get(format!("http://127.0.0.1:{}{path}", self.port)).header("sec-fetch-dest", "video").header("sec-fetch-mode", "cors")
        }
        async fn sent_on(&self) -> String {
            let res = self.player("/api/media/bin/file/long.mp4?token=page-token").send().await.unwrap();
            assert_eq!(res.status(), 307);
            res.headers()["location"].to_str().unwrap().to_string()
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_player_is_sent_to_an_address_of_its_own_and_can_seek_there() {
        let k = kairo("lanes-play").await;
        let there = k.sent_on().await;
        assert!(there.ends_with("/api/media/bin/file/long.mp4?token=page-token") && !there.contains(&format!(":{}/", k.port)), "{there}");
        let origin = "http://127.0.0.1:7777";   // the page's own address, as the test app is configured
        let part = client().get(&there).header("range", "bytes=10-19").header("origin", origin).send().await.unwrap();
        assert_eq!(part.status(), 206);
        assert_eq!(part.headers()["access-control-allow-origin"], origin, "the page may read its pictures");
        assert_eq!(part.headers()["content-length"], "10");
        assert_eq!(part.bytes().await.unwrap().len(), 10);
        assert_eq!(client().get(there.replace("page-token", "wrong")).send().await.unwrap().status(), 401, "the same guards");
        assert_eq!(client().get(there.replace("long.mp4", "gone.mp4")).send().await.unwrap().status(), 404, "a video that is not there");
        std::fs::remove_dir_all(&k.dir).ok();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn everything_else_is_answered_where_it_was_asked() {
        let k = kairo("lanes-rest").await;
        assert_eq!(client().get(format!("http://127.0.0.1:{}/page.html", k.port)).send().await.unwrap().status(), 200, "a page");
        assert_eq!(k.player("/api/media/bin/file/long.mp4?token=page-token").header("host", "127.0.0.1:9999").send().await.unwrap().status(), 200, "through a tunnel");
        let plain = client().get(format!("http://127.0.0.1:{}/api/media/bin/file/long.mp4?token=page-token", k.port));
        assert_eq!(plain.try_clone().unwrap().send().await.unwrap().status(), 200, "another program");
        let tainting = plain.header("sec-fetch-dest", "video").header("sec-fetch-mode", "no-cors").send().await.unwrap();
        assert_eq!(tainting.status(), 200, "a player whose pictures the page could no longer read");
        std::fs::remove_dir_all(&k.dir).ok();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_lane_only_plays() {
        let k = kairo("lanes-only").await;
        let there = k.sent_on().await;
        let base = there.split("/long.mp4").next().unwrap();
        for path in ["/page.html", "/api/settings", "/health"] {
            assert_eq!(client().get(format!("{base}{path}?token=page-token")).send().await.unwrap().status(), 404, "{path}");
        }
        assert_eq!(client().post(format!("{base}/api/settings?token=page-token")).body("{}").send().await.unwrap().status(), 405);
        std::fs::remove_dir_all(&k.dir).ok();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn videos_that_open_together_do_not_all_go_to_one() {
        let k = kairo("lanes-burst").await;
        let there = futures_util::future::join_all((0..LANES * 4).map(|_| k.sent_on())).await;
        let mut on = std::collections::HashMap::new();
        for t in there {
            *on.entry(t.split("/api/").next().unwrap().to_string()).or_insert(0) += 1;
        }
        assert_eq!(on.values().copied().collect::<Vec<_>>(), vec![4; LANES]);
        std::fs::remove_dir_all(&k.dir).ok();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn videos_being_played_are_spread_and_make_room_when_they_end() {
        let k = kairo("lanes-spread").await;
        let mut open = Vec::new();
        for _ in 0..LANES {
            // Read a little and no more, as a player does with a long video: the rest stays held.
            let there = k.sent_on().await;
            let (addr, path) = there.trim_start_matches("http://").split_once('/').unwrap();
            let mut s = tokio::net::TcpStream::connect(addr).await.unwrap();
            s.write_all(format!("GET /{path} HTTP/1.1\r\nHost: {addr}\r\n\r\n").as_bytes()).await.unwrap();
            s.read_exact(&mut [0u8; 512]).await.unwrap();
            open.push((addr.to_string(), s));
        }
        let used: std::collections::HashSet<_> = open.iter().map(|(a, _)| a.clone()).collect();
        assert_eq!(used.len(), LANES, "one on each");
        let (freed, s) = open.remove(2);
        drop(s);
        for _ in 0..50 {
            if k.sent_on().await.contains(&freed) {
                std::fs::remove_dir_all(&k.dir).ok();
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("a video that ended still counts");
    }
}
