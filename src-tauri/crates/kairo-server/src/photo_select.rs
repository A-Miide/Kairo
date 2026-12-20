//! Object selection on a stage photo (Screens → Photo setup): click a screen in the photo and get its outline.
//! MobileSAM (Apache 2.0; ONNX export by Acly, MIT): the image encoder reads the photo once, then the small mask
//! decoder answers each click at once. Loaded only while Photo setup is open and dropped when it closes, so it holds
//! no memory during a service. The models sit with the Bible data in `sam/` (bundle-data fetches them).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use axum::{extract::State, http::StatusCode, response::{IntoResponse, Response}, routing::post, Json, Router};
use base64::Engine;
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;
use serde_json::{json, Value};

use crate::Shared;

const ENCODER: &str = "sam/mobile_sam_image_encoder.onnx";
const DECODER: &str = "sam/sam_mask_decoder_multi.onnx";
/// The encoder's picture: the photo's longest side at this size (SAM's own).
const SIDE: u32 = 1024;
/// The outline sent back: its longest side at this size.
const MASK_SIDE: u32 = 512;

struct Loaded {
    photo: String,
    decoder: Session,
    embedding: Vec<f32>,
    /// The photo at the encoder's size (its longest side SIDE).
    w: u32,
    h: u32,
}

static LOADED: Mutex<Option<Loaded>> = Mutex::new(None);

pub fn router() -> Router<Shared> {
    Router::new()
        .route("/api/photo/select/start", post(start))
        .route("/api/photo/select/mask", post(mask))
        .route("/api/photo/select/done", post(done))
}

fn session(path: &Path) -> Result<Session, String> {
    Session::builder()
        .and_then(|b| Ok(b.with_optimization_level(GraphOptimizationLevel::Level3)?))
        .and_then(|b| Ok(b.with_intra_threads(2)?))
        .and_then(|b| Ok(b.with_intra_op_spinning(false)?))
        .and_then(|mut b| b.commit_from_file(path))
        .map_err(|e| format!("model {}: {e}", path.display()))
}

/// The photo as the encoder wants it: RGB 0 to 255, height by width by 3, longest side SIDE.
fn pixels(file: &Path) -> Result<(Vec<f32>, u32, u32), String> {
    let img = image::open(file).map_err(|e| format!("photo: {e}"))?.to_rgb8();
    let (w0, h0) = img.dimensions();
    let k = SIDE as f32 / w0.max(h0).max(1) as f32;
    let (w, h) = (((w0 as f32 * k).round() as u32).max(1), ((h0 as f32 * k).round() as u32).max(1));
    let small = image::imageops::resize(&img, w, h, image::imageops::FilterType::Triangle);
    Ok((small.into_raw().into_iter().map(f32::from).collect(), w, h))
}

fn load(db_dir: &Path, photo_file: &Path, photo: &str) -> Result<(u32, u32), String> {
    let (enc, dec) = (db_dir.join(ENCODER), db_dir.join(DECODER));
    if !enc.exists() || !dec.exists() {
        return Err("The object selection model isn't installed.".into());
    }
    let (data, w, h) = pixels(photo_file)?;
    let mut encoder = session(&enc)?;
    let input = Tensor::from_array(([h as usize, w as usize, 3usize], data)).map_err(|e| e.to_string())?;
    let out = encoder.run(ort::inputs!["input_image" => input]).map_err(|e| e.to_string())?;
    let (_, emb) = out["image_embeddings"].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
    let embedding = emb.to_vec();
    drop(out);
    drop(encoder); // the encoder is the big one: gone as soon as the photo is read
    let decoder = session(&dec)?;
    *crate::util::lock(&LOADED) = Some(Loaded { photo: photo.to_string(), decoder, embedding, w, h });
    Ok((w, h))
}

/// One step of a selection, as in an object selection tool: a click on a thing or a box round it, adding to the
/// selection or taking away from it. `size`: which of the sizes the model saw there (smallest first); None = its own.
struct Step {
    add: bool,
    point: Option<(f32, f32)>,
    rect: Option<(f32, f32, f32, f32)>,
    size: Option<usize>,
}

impl Step {
    fn from_json(v: &Value) -> Option<Step> {
        let f = |v: &Value| v.as_f64().map(|n| (n as f32).clamp(0.0, 1.0));
        let point = (|| Some((f(&v["x"])?, f(&v["y"])?)))();
        let r = &v["box"];
        let rect = (|| Some((f(&r["x"])?, f(&r["y"])?, f(&r["w"])?, f(&r["h"])?)))().filter(|b| b.2 > 0.0 && b.3 > 0.0);
        if point.is_none() && rect.is_none() {
            return None;
        }
        Some(Step { add: v["add"].as_bool() != Some(false), point, rect, size: v["size"].as_u64().map(|n| n as usize) })
    }
}

/// What the model sees for one step: every size it offers, smallest first, and the one it would pick.
fn decode(l: &mut Loaded, step: &Step, ow: usize, oh: usize) -> Result<(Vec<Vec<bool>>, usize), String> {
    let (w, h) = (l.w as f32, l.h as f32);
    let mut coords: Vec<f32> = Vec::new();
    let mut labels: Vec<f32> = Vec::new();
    if let Some((x, y)) = step.point {
        coords.extend([x * w, y * h]);
        labels.push(1.0);
    }
    match step.rect {
        // SAM's box: its two corners, labelled 2 and 3.
        Some((x, y, bw, bh)) => {
            coords.extend([x * w, y * h, (x + bw).min(1.0) * w, (y + bh).min(1.0) * h]);
            labels.extend([2.0, 3.0]);
        }
        // No box: a padding point.
        None => {
            coords.extend([0.0, 0.0]);
            labels.push(-1.0);
        }
    }
    let n = labels.len();
    let feed = ort::inputs![
        "image_embeddings" => Tensor::from_array(([1usize, 256, 64, 64], l.embedding.clone())).map_err(|e| e.to_string())?,
        "point_coords" => Tensor::from_array(([1usize, n, 2], coords)).map_err(|e| e.to_string())?,
        "point_labels" => Tensor::from_array(([1usize, n], labels)).map_err(|e| e.to_string())?,
        "mask_input" => Tensor::from_array(([1usize, 1, 256, 256], vec![0f32; 256 * 256])).map_err(|e| e.to_string())?,
        "has_mask_input" => Tensor::from_array(([1usize], vec![0f32])).map_err(|e| e.to_string())?,
        "orig_im_size" => Tensor::from_array(([2usize], vec![oh as f32, ow as f32])).map_err(|e| e.to_string())?,
    ];
    let out = l.decoder.run(feed).map_err(|e| e.to_string())?;
    let (_, scores) = out["iou_predictions"].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
    let (shape, masks) = out["masks"].try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
    let (count, mh, mw) = (shape[1] as usize, shape[2] as usize, shape[3] as usize);
    if (mh, mw) != (oh, ow) {
        return Err("The selection model gave an outline of the wrong size.".into());
    }
    let mut planes: Vec<(Vec<bool>, f32)> = (0..count)
        .map(|i| (masks[i * oh * ow..(i + 1) * oh * ow].iter().map(|v| *v > 0.0).collect::<Vec<bool>>(), scores[i]))
        .filter(|(m, _)| m.iter().any(|&b| b))
        .collect();
    planes.sort_by_key(|(m, _)| m.iter().filter(|&&b| b).count());
    // A click is ambiguous: a word on the screen, the screen, or the whole wall. A screen is a whole thing, so the
    // model's own pick is the largest it nearly trusts as much as its best. A box says what it means: its best.
    let top = planes.iter().map(|p| p.1).fold(f32::MIN, f32::max);
    let own = if step.rect.is_some() {
        planes.iter().position(|p| p.1 == top).unwrap_or(0)
    } else {
        planes.iter().rposition(|p| p.1 >= top - 0.12).unwrap_or(0)
    };
    Ok((planes.into_iter().map(|p| p.0).collect(), own))
}

/// The selection the steps make, in order: each adds its thing or takes it away. Loose specks go, and what stands in
/// front of a screen is filled in unless the operator took something away by hand.
/// -> { w, h, mask PNG, box 0 to 1 (null when empty), sizes: how many the last step offers, size: the one it shows }.
fn outline(steps: &[Step], quick: bool) -> Result<Value, String> {
    let mut guard = crate::util::lock(&LOADED);
    let l = guard.as_mut().ok_or("Photo setup isn't open.")?;
    let k = MASK_SIDE as f32 / (l.w.max(l.h) as f32);
    let (ow, oh) = (((l.w as f32 * k).round() as usize).max(1), ((l.h as f32 * k).round() as usize).max(1));
    let mut lit = vec![false; ow * oh];
    let (mut sizes, mut size) = (0usize, 0usize);
    for step in steps {
        let (planes, own) = decode(l, step, ow, oh)?;
        if planes.is_empty() {
            sizes = 0;
            continue;
        }
        let pick = step.size.map(|s| s.min(planes.len() - 1)).unwrap_or(own);
        (sizes, size) = (planes.len(), pick);
        for (o, &p) in lit.iter_mut().zip(&planes[pick]) {
            if p { *o = step.add; }
        }
    }
    drop_specks(&mut lit, ow, oh);
    if !quick && steps.iter().all(|s| s.add) {
        fill_in_front(l, &mut lit, ow, oh)?;
    }
    let mut v = mask_png(&lit, ow, oh)?;
    v["ok"] = json!(true);
    v["w"] = json!(ow);
    v["h"] = json!(oh);
    v["sizes"] = json!(sizes);
    v["size"] = json!(size);
    Ok(v)
}

/// A mask as a PNG, white where selected and see-through elsewhere (a CSS mask uses its alpha), with its lit box
/// (0 to 1).
fn mask_png(plane: &[bool], ow: usize, oh: usize) -> Result<Value, String> {
    let mut gray = image::GrayAlphaImage::new(ow as u32, oh as u32);
    let (mut x0, mut y0, mut x1, mut y1, mut lit) = (ow, oh, 0usize, 0usize, 0usize);
    for y in 0..oh {
        for x in 0..ow {
            if plane[y * ow + x] {
                gray.put_pixel(x as u32, y as u32, image::LumaA([255, 255]));
                lit += 1;
                x0 = x0.min(x); y0 = y0.min(y); x1 = x1.max(x); y1 = y1.max(y);
            }
        }
    }
    let mut png = Vec::new();
    gray.write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).map_err(|e| e.to_string())?;
    let bx = if lit > 0 {
        json!({ "x": x0 as f32 / ow as f32, "y": y0 as f32 / oh as f32, "w": (x1 - x0 + 1) as f32 / ow as f32, "h": (y1 - y0 + 1) as f32 / oh as f32 })
    } else { Value::Null };
    Ok(json!({ "mask": base64::engine::general_purpose::STANDARD.encode(png), "box": bx }))
}

/// A gap in a screen's outline is either something standing in front of it (a person: filled, it is part of the
/// screen) or the screen's own shape (the notch of an angled screen: the background shows through, kept). The model is
/// asked what is in each gap: a thing that sits within the screen is in front of it; the background runs on past it.
const IN_FRONT: f32 = 0.6;
fn fill_in_front(l: &mut Loaded, lit: &mut [bool], w: usize, h: usize) -> Result<(), String> {
    let mut filled = lit.to_vec();
    fill_gaps(&mut filled, w, h);
    let gap: Vec<bool> = filled.iter().zip(lit.iter()).map(|(f, l)| *f && !*l).collect();
    if !gap.iter().any(|&g| g) {
        return Ok(());
    }
    let (x0, y0, x1, y1) = bounds(lit, w, h);
    let (piece, sizes) = pieces(&gap, w, h);
    for id in 1..sizes.len() {
        if sizes[id] < 8 {
            continue;
        }
        let cells: Vec<usize> = (0..w * h).filter(|&i| piece[i] == id as u32).collect();
        let (cx, cy) = cells.iter().fold((0.0, 0.0), |a, &i| (a.0 + (i % w) as f32, a.1 + (i / w) as f32));
        let (cx, cy) = (cx / cells.len() as f32, cy / cells.len() as f32);
        let at = cells.iter().copied().min_by(|&a, &b| {
            let d = |i: usize| ((i % w) as f32 - cx).powi(2) + ((i / w) as f32 - cy).powi(2);
            d(a).total_cmp(&d(b))
        }).unwrap_or(cells[0]);
        let probe = Step { add: true, point: Some(((at % w) as f32 / w as f32, (at / w) as f32 / h as f32)), rect: None, size: None };
        let (planes, own) = decode(l, &probe, w, h)?;
        let Some(plane) = planes.get(own) else { continue };
        let (mut inside, mut all) = (0usize, 0usize);
        for (i, _) in plane.iter().enumerate().filter(|(_, &p)| p) {
            all += 1;
            let (x, y) = (i % w, i / w);
            if x >= x0 && x <= x1 && y >= y0 && y <= y1 { inside += 1; }
        }
        if all > 0 && inside as f32 >= all as f32 * IN_FRONT {
            for i in cells { lit[i] = true; }
        }
    }
    Ok(())
}

/// The lit box: first and last column, first and last row.
fn bounds(lit: &[bool], w: usize, h: usize) -> (usize, usize, usize, usize) {
    let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0, 0);
    for (i, _) in lit.iter().enumerate().filter(|(_, &b)| b) {
        let (x, y) = (i % w, i / w);
        x0 = x0.min(x); y0 = y0.min(y); x1 = x1.max(x); y1 = y1.max(y);
    }
    (x0, y0, x1, y1)
}

/// The connected pieces of a mask: each pixel's piece (0 = unlit) and each piece's size.
fn pieces(lit: &[bool], w: usize, h: usize) -> (Vec<u32>, Vec<usize>) {
    let mut piece = vec![0u32; w * h];
    let mut sizes = vec![0usize];
    for start in 0..w * h {
        if !lit[start] || piece[start] != 0 {
            continue;
        }
        let id = sizes.len() as u32;
        let (mut stack, mut n) = (vec![start], 0usize);
        piece[start] = id;
        while let Some(i) = stack.pop() {
            n += 1;
            let (x, y) = (i % w, i / w);
            let mut near = |j: usize| if lit[j] && piece[j] == 0 { piece[j] = id; stack.push(j); };
            if x > 0 { near(i - 1); }
            if x + 1 < w { near(i + 1); }
            if y > 0 { near(i - w); }
            if y + 1 < h { near(i + w); }
        }
        sizes.push(n);
    }
    (piece, sizes)
}

/// Loose specks the model also lit (a light, a reflection) would stretch a screen's box: pieces under SPECK of the
/// biggest piece go.
const SPECK: f32 = 0.02;
fn drop_specks(lit: &mut [bool], w: usize, h: usize) {
    let (piece, sizes) = pieces(lit, w, h);
    let biggest = sizes.iter().copied().max().unwrap_or(0) as f32;
    for i in 0..w * h {
        if lit[i] && (sizes[piece[i] as usize] as f32) < biggest * SPECK {
            lit[i] = false;
        }
    }
}

/// What stands in front of a screen (a person, a mic stand) cuts a notch up into it from below or a hole in it. A gap
/// with the screen above it is filled when it has screen on both sides and is at most GAP of the screen's width, or
/// when it sits at the screen's edge and is at most EDGE_GAP wide. The open side of a bracket or an L is wide, so it
/// stays open.
const GAP: f32 = 0.35;
const EDGE_GAP: f32 = 0.25;
fn fill_gaps(lit: &mut [bool], w: usize, h: usize) {
    let (mut x0, mut x1) = (w, 0usize);
    for y in 0..h {
        for x in 0..w {
            if lit[y * w + x] { x0 = x0.min(x); x1 = x1.max(x); }
        }
    }
    if x1 <= x0 {
        return;
    }
    let width = (x1 - x0 + 1) as f32;
    let (inner, edge) = ((width * GAP) as usize, (width * EDGE_GAP) as usize);
    // The first lit row of each column: a gap pixel needs screen above it.
    let top: Vec<Option<usize>> = (0..w).map(|x| (0..h).find(|&y| lit[y * w + x])).collect();
    let mut add = Vec::new();
    for y in 0..h {
        let row = &lit[y * w..(y + 1) * w];
        if !row[x0..=x1].iter().any(|&b| b) {
            continue;
        }
        let mut x = x0;
        while x <= x1 {
            if row[x] { x += 1; continue; }
            let start = x;
            while x <= x1 && !row[x] { x += 1; }
            let (left, right) = (start > x0, x <= x1);
            let most = if left && right { inner } else { edge };
            if x - start <= most && (start..x).all(|c| top[c].is_some_and(|t| t < y)) {
                add.extend((start..x).map(|c| y * w + c));
            }
        }
    }
    for i in add {
        lit[i] = true;
    }
}

#[cfg(test)]
mod tests {
    use super::fill_gaps;

    fn grid(rows: &[&str]) -> (Vec<bool>, usize, usize) {
        (rows.iter().flat_map(|r| r.chars().map(|c| c == '#')).collect(), rows[0].len(), rows.len())
    }
    fn show(lit: &[bool], w: usize) -> Vec<String> {
        lit.chunks(w).map(|r| r.iter().map(|&b| if b { '#' } else { '.' }).collect()).collect()
    }

    #[test]
    fn a_person_in_front_is_filled() {
        let (mut g, w, h) = grid(&["####################", "####################", "########..##########", "########..##########", "#######....#########"]);
        fill_gaps(&mut g, w, h);
        assert!(g.iter().all(|&b| b), "{:?}", show(&g, w));
    }

    #[test]
    fn specks_go_and_two_screens_stay() {
        let rows = ["######....######.#", "######....######..", "######....######..", "######....######..", "######....######..", "######....######..", "######....######..", "######....######..", "######....######..", "######....######.."];
        let (mut g, w, h) = grid(&rows);
        super::drop_specks(&mut g, w, h);
        assert_eq!(show(&g, w)[0], "######....######..");
        assert_eq!(show(&g, w)[1], rows[1]);
    }

    #[test]
    fn a_person_at_the_edge_is_filled() {
        let (mut g, w, h) = grid(&["####################", "####################", "##################..", "##################..", "#################..."]);
        fill_gaps(&mut g, w, h);
        assert!(g.iter().all(|&b| b), "{:?}", show(&g, w));
    }

    #[test]
    fn a_bracket_stays_open() {
        let rows = ["##########", "##........", "##........", "##........", "##########"];
        let (mut g, w, h) = grid(&rows);
        fill_gaps(&mut g, w, h);
        assert_eq!(show(&g, w), rows);
    }

    #[test]
    fn a_wide_gap_between_two_screens_stays() {
        let rows = ["###....###", "###....###", "###....###"];
        let (mut g, w, h) = grid(&rows);
        fill_gaps(&mut g, w, h);
        assert_eq!(show(&g, w), rows);
    }
}

fn bad(code: &str, msg: impl std::fmt::Display) -> Response {
    crate::util::error(StatusCode::UNPROCESSABLE_ENTITY, code, msg)
}

/// { photo: the Media Bin file's name } — reads the photo (a few seconds); later calls for the same photo are free.
async fn start(State(app): State<Shared>, Json(b): Json<Value>) -> Response {
    let name = b["photo"].as_str().unwrap_or("").to_string();
    let Some(file) = app.media.bin_file(&name) else { return bad("not_found", "That photo isn't in the Media Bin.") };
    if let Some(l) = crate::util::lock(&LOADED).as_ref() {
        if l.photo == name {
            return Json(json!({ "ok": true })).into_response();
        }
    }
    let db: PathBuf = app.cfg.db_dir.clone();
    match tokio::task::spawn_blocking(move || load(&db, &file, &name)).await {
        Ok(Ok(_)) => Json(json!({ "ok": true })).into_response(),
        Ok(Err(e)) => bad("select_failed", e),
        Err(e) => bad("select_failed", e),
    }
}

/// { steps: [{ x, y } or { box: { x, y, w, h } }, add, size], quick } -> the selection they make. quick (pointing,
/// before a click): the model's outline only, no gaps checked.
async fn mask(Json(b): Json<Value>) -> Response {
    let steps: Vec<Step> = b["steps"].as_array().map(|a| a.iter().take(32).filter_map(Step::from_json).collect()).unwrap_or_default();
    if steps.is_empty() {
        return bad("no_steps", "Click the photo first.");
    }
    let quick = b["quick"].as_bool() == Some(true);
    match tokio::task::spawn_blocking(move || outline(&steps, quick)).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(e)) => bad("select_failed", e),
        Err(e) => bad("select_failed", e),
    }
}

/// Photo setup closed: the model and the photo's reading are let go.
async fn done() -> Json<Value> {
    *crate::util::lock(&LOADED) = None;
    Json(json!({ "ok": true }))
}
