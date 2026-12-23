//! The words in a picture, for an order of service that is a photo or a scan (src/helper_order.js). The computer's own
//! reader does it, so nothing is downloaded and nothing leaves the computer: on the Mac a program of its own
//! (src-tauri/text-reader, Apple's Vision), on Windows the reader built into it. Elsewhere it says it can't.

use axum::{body::Bytes, extract::{DefaultBodyLimit, State}, http::StatusCode, response::{IntoResponse, Response}, routing::post, Json, Router};
use serde_json::Value;

use crate::Shared;

/// The page makes a picture small before sending it (helper_order.js); anything near this isn't one.
const MAX_PICTURE: usize = 24 * 1024 * 1024;

pub fn router() -> Router<Shared> {
    Router::new().route("/api/text/read", post(read).layer(DefaultBodyLimit::max(MAX_PICTURE)))
}

/// POST a JPEG or PNG: `{ width, height, angle, pieces: [{ text, x, y, w, h, sure }] }`, in the picture's pixels.
async fn read(State(app): State<Shared>, picture: Bytes) -> Response {
    if !(picture.starts_with(&[0xFF, 0xD8]) || picture.starts_with(b"\x89PNG")) {
        return crate::util::bad_request("That isn't a picture Kairo can read.");
    }
    match words(&app, picture).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => crate::util::error(StatusCode::SERVICE_UNAVAILABLE, "text-reader", e),
    }
}

#[cfg(not(windows))]
async fn words(app: &Shared, picture: Bytes) -> Result<Value, String> {
    let exe = crate::offline::find_program(app, "kairo-text-reader", "KAIRO_TEXT_READER").ok_or("This computer has no way to read the words in a picture.")?;
    ask(&exe, &picture).await
}

/// The program reads the picture from its input and answers once. The first time, the system loads what it needs.
#[cfg(not(windows))]
async fn ask(exe: &std::path::Path, picture: &[u8]) -> Result<Value, String> {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt;
    let mut cmd = crate::proc::AsyncCommand::new(exe);
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| format!("The text reader didn't start: {e}"))?;
    let mut input = child.stdin.take().ok_or("The text reader has no input.")?;
    let work = async {
        // One that ends early says why in its answer, not here.
        let _ = input.write_all(picture).await;
        drop(input);
        child.wait_with_output().await
    };
    let out = tokio::time::timeout(std::time::Duration::from_secs(40), work).await.map_err(|_| "Reading the picture took too long.")?.map_err(|e| format!("The text reader stopped: {e}"))?;
    if !out.status.success() {
        return Err(format!("The picture couldn't be read: {}", String::from_utf8_lossy(&out.stderr).trim().chars().take(200).collect::<String>()));
    }
    serde_json::from_slice(&out.stdout).map_err(|_| "The text reader's answer made no sense.".into())
}

#[cfg(windows)]
async fn words(_app: &Shared, picture: Bytes) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || windows_words(&picture)).await.map_err(|e| e.to_string())?.map_err(|e| format!("Windows couldn't read that picture: {}", e.message()))
}

/// Windows' own reader, in the languages Windows is set to. It finds words, each with its place.
#[cfg(windows)]
fn windows_words(picture: &[u8]) -> windows::core::Result<Value> {
    use windows::{Graphics::Imaging::BitmapDecoder, Media::Ocr::OcrEngine, Storage::Streams::{DataWriter, InMemoryRandomAccessStream}};
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(picture)?;
    writer.StoreAsync()?.get()?;
    writer.DetachStream()?;
    stream.Seek(0)?;
    let bitmap = BitmapDecoder::CreateAsync(&stream)?.get()?.GetSoftwareBitmapAsync()?.get()?;
    let found = OcrEngine::TryCreateFromUserProfileLanguages()?.RecognizeAsync(&bitmap)?.get()?;
    let mut pieces = Vec::new();
    for line in found.Lines()? {
        for word in line.Words()? {
            let r = word.BoundingRect()?;
            pieces.push(serde_json::json!({ "text": word.Text()?.to_string(), "x": r.X, "y": r.Y, "w": r.Width, "h": r.Height, "sure": 1.0 }));
        }
    }
    // No angle when the page is straight.
    let angle = found.TextAngle().and_then(|a| a.Value()).unwrap_or(0.0);
    Ok(serde_json::json!({ "width": bitmap.PixelWidth()?, "height": bitmap.PixelHeight()?, "angle": angle, "pieces": pieces }))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    async fn pretend(tag: &str, body: &str) -> Result<Value, String> {
        use std::os::unix::fs::PermissionsExt;
        let dir = crate::util::test_util::temp_dir(tag);
        let p = dir.join("reader");
        std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        let r = ask(&p, &vec![7u8; 300_000]).await;
        std::fs::remove_dir_all(dir).unwrap();
        r
    }

    #[tokio::test]
    async fn the_whole_picture_goes_in_and_the_words_come_out() {
        assert_eq!(pretend("reader", r#"printf '{"pieces":[%d]}' "$(wc -c)""#).await.unwrap(), serde_json::json!({ "pieces": [300_000] }));
    }

    #[tokio::test]
    async fn a_reader_that_fails_says_why() {
        assert_eq!(pretend("reader-e", "echo 'not a picture' >&2; exit 1").await.unwrap_err(), "The picture couldn't be read: not a picture");
        assert_eq!(pretend("reader-n", "cat >/dev/null; echo '{'").await.unwrap_err(), "The text reader's answer made no sense.");
        assert!(ask(std::path::Path::new("/nowhere/reader"), &[1]).await.is_err());
    }
}
