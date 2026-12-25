//! The words in a picture, for an order of service that is a photo or a scan (src/helper_order.js). Two small models read
//! it on this computer, the same on every system: one finds the lines of writing, the other reads each line. They are
//! PaddleOCR's PP-OCRv6 small (Apache 2.0), in `reader/` beside the Bible data (bundle-data fetches them), loaded for a
//! picture and let go after it. A sheet that is sideways, upside down or leaning is put straight first.

use std::path::Path;

use axum::{body::Bytes, extract::{DefaultBodyLimit, State}, http::StatusCode, response::{IntoResponse, Response}, routing::post, Json, Router};
use image::{imageops, RgbImage};
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;
use serde_json::{json, Value};

use crate::Shared;

/// The page makes a picture small before sending it (helper_order.js); anything near this isn't one.
const MAX_PICTURE: usize = 24 * 1024 * 1024;
/// The most pixels a side of a picture may have, before any of it is unpacked.
const MAX_SIDE: u32 = 12_000;
/// The longest side a picture is read at.
const SIDE: u32 = 2400;
/// The finder's picture: its short side at least this, its long side at most FIND_MAX, both in steps of 32.
const FIND_MIN: f32 = 736.0;
const FIND_MAX: f32 = 1600.0;
/// How sure the finder must be that a point is writing, and that a whole line is.
const POINT: f32 = 0.2;
const LINE: f32 = 0.45;
/// The finder marks the middle of the letters; the line is this much bigger (area over edge length, times this).
const GROW: f32 = 1.5;
/// The reader's picture of a line: this high.
const TALL: usize = 48;
/// A line read less surely than this is a smudge or a drawing.
const SURE: f32 = 0.5;
/// Lines in a picture: more than this is not a sheet.
const MOST: usize = 400;
/// The Latin letters, digits and marks among the reader's 18,710 answers, as "answer letter". It reads other scripts too,
/// which a smudge would turn into.
const LETTERS: &str = include_str!("text_reader_letters.txt");

type P = (f32, f32);

pub fn router() -> Router<Shared> {
    Router::new().route("/api/text/read", post(read).layer(DefaultBodyLimit::max(MAX_PICTURE)))
}

/// POST a JPEG or PNG: `{ rough, pieces: [{ text, x, y, w, h, sure }] }`, in pixels of the page put straight.
async fn read(State(app): State<Shared>, picture: Bytes) -> Response {
    if !(picture.starts_with(&[0xFF, 0xD8]) || picture.starts_with(b"\x89PNG")) {
        return crate::util::bad_request("That isn't a picture Kairo can read.");
    }
    let dir = app.cfg.db_dir.join("reader");
    match tokio::task::spawn_blocking(move || words(&dir, &picture)).await.map_err(|e| e.to_string()).and_then(|r| r) {
        Ok(v) => Json(v).into_response(),
        Err(e) => crate::util::error(StatusCode::SERVICE_UNAVAILABLE, "text-reader", e),
    }
}

fn session(path: &Path) -> Result<Session, String> {
    if !path.exists() {
        return Err("The text reader isn't installed.".into());
    }
    Session::builder()
        .and_then(|b| Ok(b.with_optimization_level(GraphOptimizationLevel::Level3)?))
        // Live speech comes first: a sheet can wait a second.
        .and_then(|b| Ok(b.with_intra_threads(2)?))
        .and_then(|b| Ok(b.with_intra_op_spinning(false)?))
        .and_then(|mut b| b.commit_from_file(path))
        .map_err(|e| format!("model {}: {e}", path.display()))
}

fn open(picture: &[u8]) -> Result<RgbImage, String> {
    let bad = |e: image::ImageError| format!("The picture couldn't be opened: {e}");
    let mut reader = image::ImageReader::new(std::io::Cursor::new(picture)).with_guessed_format().map_err(|e| e.to_string())?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    reader.limits(limits);
    let img = reader.decode().map_err(bad)?.to_rgb8();
    let long = img.width().max(img.height());
    if long <= SIDE {
        return Ok(img);
    }
    let k = SIDE as f32 / long as f32;
    Ok(imageops::resize(&img, ((img.width() as f32 * k) as u32).max(1), ((img.height() as f32 * k) as u32).max(1), imageops::FilterType::Triangle))
}

fn words(dir: &Path, picture: &[u8]) -> Result<Value, String> {
    let mut img = open(picture)?;
    let (mut finder, mut reader, letters) = (session(&dir.join("det.onnx"))?, session(&dir.join("rec.onnx"))?, letters());
    let mut lines = find(&mut finder, &img)?;
    // Most of the writing runs up the picture: the sheet is on its side.
    let long = |up: bool| lines.iter().filter(|l| l.up == up).map(|l| l.w).sum::<f32>();
    if long(true) > long(false) {
        img = imageops::rotate90(&img);
        lines = find(&mut finder, &img)?;
    }
    // The longest lines read better the other way up: so is the sheet.
    lines.sort_by(|a, b| b.w.total_cmp(&a.w));
    let mut sure = [0f32; 2];
    for l in lines.iter().take(5) {
        sure[0] += read_line(&mut reader, &letters, &img, l)?.1;
        sure[1] += read_line(&mut reader, &letters, &img, &l.turned())?.1;
    }
    if sure[1] > sure[0] {
        img = imageops::rotate180(&img);
        lines = find(&mut finder, &img)?;
    }
    let lean = Lean::of(&lines);
    let mut found = Vec::new();
    for l in &lines {
        let (text, sure) = read_line(&mut reader, &letters, &img, l)?;
        if !text.trim().is_empty() && sure >= SURE {
            let (x, y) = lean.level(l.mid);
            found.push((l, text.trim().to_string(), sure, x, y));
        }
    }
    let count: f32 = found.iter().map(|f| f.1.len() as f32).sum();
    let mean = found.iter().map(|f| f.2 * f.1.len() as f32).sum::<f32>() / count.max(1.0);
    Ok(json!({ "rough": mean < ROUGH, "pieces": found.iter().map(|(l, text, sure, x, y)| json!({ "text": text, "x": x - l.w / 2.0, "y": y - l.h / 2.0, "w": l.w, "h": l.h, "sure": sure })).collect::<Vec<_>>() }))
}
/// A sheet read less surely than this on the whole has misread words in it.
const ROUGH: f32 = 0.93;

/// A line of writing: its middle, the way it runs, its length and height.
#[derive(Clone, Debug)]
struct Line {
    mid: P,
    dir: P,
    w: f32,
    h: f32,
    /// It runs up or down the picture.
    up: bool,
}

impl Line {
    fn turned(&self) -> Line {
        Line { dir: (-self.dir.0, -self.dir.1), ..self.clone() }
    }
}

/// Where the writing is.
fn find(finder: &mut Session, img: &RgbImage) -> Result<Vec<Line>, String> {
    let (w, h) = (img.width() as f32, img.height() as f32);
    let k = (FIND_MIN / w.min(h)).max(1.0).min(FIND_MAX / w.max(h));
    let step = |n: f32| ((n * k / 32.0).round() as u32).max(1) * 32;
    let (nw, nh) = (step(w), step(h));
    let small = imageops::resize(img, nw, nh, imageops::FilterType::Triangle);
    let (nw, nh) = (nw as usize, nh as usize);
    let mut data = vec![0f32; 3 * nw * nh];
    for (i, p) in small.pixels().enumerate() {
        // Blue first, as the model was taught.
        for (c, (mean, std)) in [(0.485, 0.229), (0.456, 0.224), (0.406, 0.225)].into_iter().enumerate() {
            data[c * nw * nh + i] = (f32::from(p.0[2 - c]) / 255.0 - mean) / std;
        }
    }
    let input = Tensor::from_array(([1usize, 3, nh, nw], data)).map_err(|e| e.to_string())?;
    let out = finder.run(ort::inputs![input]).map_err(|e| e.to_string())?;
    let (_, map) = out[0].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
    Ok(lines_in(map, nw, nh, w / nw as f32, h / nh as f32))
}

/// The lines in the finder's map (how likely each point is writing), at the picture's own size.
fn lines_in(map: &[f32], w: usize, h: usize, kx: f32, ky: f32) -> Vec<Line> {
    let mut seen = vec![false; w * h];
    let mut lines = Vec::new();
    for start in 0..w * h {
        if seen[start] || map[start] <= POINT {
            continue;
        }
        let (mut todo, mut edge) = (vec![start], Vec::new());
        seen[start] = true;
        while let Some(i) = todo.pop() {
            let (x, y) = (i % w, i / w);
            let mut inner = x > 0 && y > 0 && x + 1 < w && y + 1 < h;
            for ny in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for nx in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    let n = ny * w + nx;
                    if map[n] <= POINT {
                        inner = false;
                    } else if !seen[n] {
                        seen[n] = true;
                        todo.push(n);
                    }
                }
            }
            if !inner {
                edge.push((x as f32, y as f32));
            }
        }
        let Some((mid, dir, bw, bh)) = smallest_box(&hull(edge)) else { continue };
        if bw.min(bh) < 3.0 || likely(map, w, h, mid, dir, bw, bh) < LINE {
            continue;
        }
        let grow = GROW * bw * bh / (bw + bh);
        let (bw, bh) = (bw + grow, bh + grow);
        // At the picture's size, whose sides may have been squeezed a little differently.
        let along = (dir.0 * bw * kx, dir.1 * bw * ky);
        let across = (-dir.1 * bh * kx, dir.0 * bh * ky);
        lines.push(line((mid.0 * kx, mid.1 * ky), along, across));
        if lines.len() == MOST {
            break;
        }
    }
    lines
}

/// The box as a line that reads left to right, or upwards when it is much taller than wide.
fn line(mid: P, along: P, across: P) -> Line {
    let (mut a, mut b) = (along, across);
    if a.0.abs() < a.1.abs() {
        std::mem::swap(&mut a, &mut b);
    }
    let (w, h) = (a.0.hypot(a.1), b.0.hypot(b.1));
    let up = h >= 1.5 * w;
    let (d, w, h) = if up { (b, h, w) } else { (a, w, h) };
    let n = d.0.hypot(d.1).max(1e-6);
    let s = if (up && d.1 > 0.0) || (!up && d.0 < 0.0) { -1.0 } else { 1.0 };
    Line { mid, dir: (s * d.0 / n, s * d.1 / n), w, h, up }
}

/// The corners round a set of points.
fn hull(mut p: Vec<P>) -> Vec<P> {
    p.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.total_cmp(&b.1)));
    let half = |points: &mut dyn Iterator<Item = P>| {
        let mut out: Vec<P> = Vec::new();
        for c in points {
            while out.len() > 1 {
                let (a, b) = (out[out.len() - 2], out[out.len() - 1]);
                if (b.0 - a.0) * (c.1 - a.1) - (b.1 - a.1) * (c.0 - a.0) > 0.0 {
                    break;
                }
                out.pop();
            }
            out.push(c);
        }
        out.pop();
        out
    };
    let mut all = half(&mut p.iter().copied());
    all.extend(half(&mut p.iter().rev().copied()));
    all
}

/// The smallest leaning box round the corners: its middle, one side's direction, and its size along and across that.
fn smallest_box(hull: &[P]) -> Option<(P, P, f32, f32)> {
    let mut best: Option<(f32, (P, P, f32, f32))> = None;
    for (i, a) in hull.iter().enumerate() {
        let b = hull[(i + 1) % hull.len()];
        let n = (b.0 - a.0).hypot(b.1 - a.1);
        if n < 1e-3 {
            continue;
        }
        let d = ((b.0 - a.0) / n, (b.1 - a.1) / n);
        let (mut lo, mut hi) = ((f32::MAX, f32::MAX), (f32::MIN, f32::MIN));
        for p in hull {
            let (u, v) = (p.0 * d.0 + p.1 * d.1, -p.0 * d.1 + p.1 * d.0);
            lo = (lo.0.min(u), lo.1.min(v));
            hi = (hi.0.max(u), hi.1.max(v));
        }
        let (w, h) = (hi.0 - lo.0, hi.1 - lo.1);
        if best.as_ref().is_none_or(|b| w * h < b.0) {
            let (u, v) = ((lo.0 + hi.0) / 2.0, (lo.1 + hi.1) / 2.0);
            best = Some((w * h, ((u * d.0 - v * d.1, u * d.1 + v * d.0), d, w, h)));
        }
    }
    best.map(|b| b.1)
}

/// How likely the box is writing: the map's mean inside it.
fn likely(map: &[f32], w: usize, h: usize, mid: P, dir: P, bw: f32, bh: f32) -> f32 {
    let (mut sum, mut n) = (0f32, 0f32);
    for i in 0..=bw as usize {
        for j in 0..=bh as usize {
            let (u, v) = (i as f32 - bw / 2.0, j as f32 - bh / 2.0);
            let (x, y) = (mid.0 + u * dir.0 - v * dir.1, mid.1 + u * dir.1 + v * dir.0);
            if x >= 0.0 && y >= 0.0 && (x as usize) < w && (y as usize) < h {
                sum += map[y as usize * w + x as usize];
                n += 1.0;
            }
        }
    }
    sum / n.max(1.0)
}

/// A line cut out, laid flat and read: its words, and how sure the reader is of them.
fn read_line(reader: &mut Session, letters: &[(usize, char)], img: &RgbImage, l: &Line) -> Result<(String, f32), String> {
    let across = ((TALL as f32 * l.w / l.h.max(1.0)).ceil() as usize).clamp(16, 3200);
    let wide = across.max(320);
    let (sx, sy) = (l.w / across as f32, l.h / TALL as f32);
    // Big writing is averaged down, not skipped over.
    let n = (sy.ceil() as usize).clamp(1, 4);
    let mut data = vec![0f32; 3 * TALL * wide];
    for y in 0..TALL {
        for x in 0..across {
            let mut sum = [0f32; 3];
            for s in 0..n * n {
                let at = |i: usize, k: usize| i as f32 + (k as f32 + 0.5) / n as f32;
                let (u, v) = (at(x, s % n) * sx - l.w / 2.0, at(y, s / n) * sy - l.h / 2.0);
                let c = colour(img, l.mid.0 + u * l.dir.0 - v * l.dir.1, l.mid.1 + u * l.dir.1 + v * l.dir.0);
                (0..3).for_each(|i| sum[i] += c[i]);
            }
            for (c, s) in sum.iter().rev().enumerate() {
                data[(c * TALL + y) * wide + x] = s / (n * n) as f32 / 127.5 - 1.0;
            }
        }
    }
    let input = Tensor::from_array(([1usize, 3, TALL, wide], data)).map_err(|e| e.to_string())?;
    let out = reader.run(ort::inputs![input]).map_err(|e| e.to_string())?;
    let (shape, answers) = out[0].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
    let each = shape.last().copied().unwrap_or(0) as usize;
    if each == 0 || letters.iter().any(|l| l.0 >= each) {
        return Err("The text reader's letters don't fit its model.".into());
    }
    Ok(spell(answers, each, letters))
}

/// The picture's colour between its pixels.
fn colour(img: &RgbImage, x: f32, y: f32) -> [f32; 3] {
    let (x, y) = ((x - 0.5).clamp(0.0, img.width() as f32 - 1.0), (y - 0.5).clamp(0.0, img.height() as f32 - 1.0));
    let (x0, y0) = (x as u32, y as u32);
    let (x1, y1) = ((x0 + 1).min(img.width() - 1), (y0 + 1).min(img.height() - 1));
    let (fx, fy) = (x - x0 as f32, y - y0 as f32);
    let [a, b, c, d] = [(x0, y0), (x1, y0), (x0, y1), (x1, y1)].map(|(x, y)| img.get_pixel(x, y).0);
    std::array::from_fn(|i| {
        let top = f32::from(a[i]) * (1.0 - fx) + f32::from(b[i]) * fx;
        let low = f32::from(c[i]) * (1.0 - fx) + f32::from(d[i]) * fx;
        top * (1.0 - fy) + low * fy
    })
}

fn letters() -> Vec<(usize, char)> {
    LETTERS.lines().filter_map(|l| l.split_once(' ')).filter_map(|(n, c)| Some((n.parse().ok()?, c.chars().next()?))).collect()
}

/// The reader answers once for each narrow strip: a letter, a space (its last answer) or nothing (its first). The same
/// letter in strips side by side is one letter.
fn spell(answers: &[f32], each: usize, letters: &[(usize, char)]) -> (String, f32) {
    let (mut text, mut sum, mut n, mut last) = (String::new(), 0f32, 0f32, 0usize);
    for strip in answers.chunks_exact(each) {
        let mut best = if strip[each - 1] > strip[0] { (each - 1, ' ') } else { (0, '\0') };
        for &(i, c) in letters {
            if strip[i] > strip[best.0] {
                best = (i, c);
            }
        }
        if best.0 != 0 && best.0 != last {
            text.push(best.1);
            sum += strip[best.0];
            n += 1.0;
        }
        last = best.0;
    }
    (text, sum / n.max(1.0))
}

/// How the page leans, which in a photo taken at an angle differs from place to place: the slope at (x, y) is
/// a + b·x + c·y, fitted to the lines' own slopes, long lines counting for more.
struct Lean {
    a: f32,
    b: f32,
    c: f32,
}

impl Lean {
    fn of(lines: &[Line]) -> Lean {
        let mut flat: Vec<(f32, f32, f32, f32)> = lines.iter().filter(|l| !l.up && l.w > 3.0 * l.h).map(|l| (l.mid.0, l.mid.1, l.dir.1 / l.dir.0, l.w)).collect();
        if flat.is_empty() {
            return Lean { a: 0.0, b: 0.0, c: 0.0 };
        }
        flat.sort_by(|p, q| p.2.total_cmp(&q.2));
        let mid = flat[flat.len() / 2].2;
        flat.retain(|p| (p.2 - mid).abs() < 0.12);
        if flat.len() < 6 {
            return Lean { a: mid, b: 0.0, c: 0.0 };
        }
        // Weighted least squares about the middle, held back a little so that a few short lines can't bend the page.
        let all: f32 = flat.iter().map(|p| p.3).sum();
        let mean = |f: &dyn Fn(&(f32, f32, f32, f32)) -> f32| flat.iter().map(|p| f(p) * p.3).sum::<f32>() / all;
        let (mx, my, ms) = (mean(&|p| p.0), mean(&|p| p.1), mean(&|p| p.2));
        let (xx, yy, xy) = (mean(&|p| (p.0 - mx).powi(2)) * 1.05 + 1.0, mean(&|p| (p.1 - my).powi(2)) * 1.05 + 1.0, mean(&|p| (p.0 - mx) * (p.1 - my)));
        let (xs, ys) = (mean(&|p| (p.0 - mx) * (p.2 - ms)), mean(&|p| (p.1 - my) * (p.2 - ms)));
        let det = xx * yy - xy * xy;
        let (b, c) = if det > 1.0 { ((xs * yy - ys * xy) / det, (ys * xx - xs * xy) / det) } else { (0.0, 0.0) };
        Lean { a: ms - b * mx - c * my, b, c }
    }

    /// Where the point would be on a straight page: along its row to the left edge, then down.
    fn level(&self, (x, y): P) -> P {
        // The row y0 + a·x + b·x²/2 + c·y0·x goes through the point.
        ((x + self.a * y).max(0.0), (y - self.a * x - self.b * x * x / 2.0) / (1.0 + self.c * x).max(0.2))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_leaning_line_is_found_whole() {
        // A bar 60 by 8, leaning 10 degrees, in a map of 100 by 60.
        let (w, h, lean) = (100usize, 60usize, 10f32.to_radians());
        let map: Vec<f32> = (0..w * h)
            .map(|i| {
                let (x, y) = ((i % w) as f32 - 50.0, (i / w) as f32 - 30.0);
                let (u, v) = (x * lean.cos() + y * lean.sin(), -x * lean.sin() + y * lean.cos());
                if u.abs() <= 30.0 && v.abs() <= 4.0 { 0.9 } else { 0.0 }
            })
            .collect();
        let found = lines_in(&map, w, h, 2.0, 2.0);
        assert_eq!(found.len(), 1);
        let l = &found[0];
        assert!((l.mid.0 - 100.0).abs() < 2.0 && (l.mid.1 - 60.0).abs() < 2.0, "{l:?}");
        assert!((l.dir.1.atan2(l.dir.0) - lean).abs() < 0.03 && !l.up, "{l:?}");
        assert!((l.w - 141.0).abs() < 5.0 && (l.h - 37.0).abs() < 5.0, "{l:?}");
    }

    #[test]
    fn a_line_up_the_side_reads_upwards() {
        let l = line((0.0, 0.0), (0.0, 90.0), (10.0, 0.0));
        assert!(l.up && l.dir.1 < 0.0 && l.w == 90.0 && l.h == 10.0);
    }

    #[test]
    fn strips_become_words() {
        let letters = [(1, 'a'), (2, 'b')];
        let strip = |i: usize| (0..5).map(|k| if k == i { 0.8 } else { 0.05 }).collect::<Vec<f32>>();
        // Answer 3 is a letter from another script: the likeliest it may use is taken instead. 4 is the space.
        let all: Vec<f32> = [1, 1, 0, 1, 4, 2, 0].into_iter().flat_map(strip).collect();
        let (text, sure) = spell(&all, 5, &letters);
        assert_eq!(text, "aa b");
        assert!((sure - 0.8).abs() < 1e-5);
    }

    #[test]
    fn rows_of_a_page_seen_at_an_angle_come_out_level() {
        // Rows that lean more the further down they are, three pieces in each.
        let slope = |y0: f32| 0.01 + 0.0001 * y0;
        let lines: Vec<Line> = (1..9)
            .flat_map(|r| [100.0f32, 500.0, 900.0].map(|x| (r as f32 * 60.0, x)))
            .map(|(y0, x)| Line { mid: (x, y0 + slope(y0) * x), dir: (1.0, slope(y0)), w: 150.0, h: 20.0, up: false })
            .collect();
        let lean = Lean::of(&lines);
        for row in lines.chunks(3) {
            let y: Vec<f32> = row.iter().map(|l| lean.level(l.mid).1).collect();
            assert!((y[0] - y[2]).abs() < 6.0, "{y:?}");
        }
    }

    #[test]
    fn letters_fit_and_a_missing_model_is_said() {
        let l = letters();
        assert!(l.len() > 200 && "AZaz09:&é".chars().all(|c| l.iter().any(|x| x.1 == c)));
        let mut png = Vec::new();
        RgbImage::new(40, 40).write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        assert_eq!(words(Path::new("/nowhere"), &png).unwrap_err(), "The text reader isn't installed.");
        assert!(words(Path::new("/nowhere"), b"\x89PNG broken").unwrap_err().starts_with("The picture couldn't be opened"));
    }

    /// The real models on real files: `KAIRO_READ=/a.jpg:/b.png cargo test -- --ignored --nocapture reads_these`.
    #[test]
    #[ignore]
    fn reads_these() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles/reader");
        for f in std::env::var("KAIRO_READ").unwrap().split(':') {
            let t = std::time::Instant::now();
            let v = words(&dir, &std::fs::read(f).unwrap()).unwrap();
            println!("@@ {} {:.1}s {v}", f.rsplit('/').next().unwrap(), t.elapsed().as_secs_f32());
        }
    }
}
