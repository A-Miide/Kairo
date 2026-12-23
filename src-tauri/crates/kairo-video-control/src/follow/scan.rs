//! Turning a place in a camera's picture into where to point it, and matching people between cameras. See `mod.rs` for
//! where this comes from.

use std::ops::RangeInclusive;

use super::framing::Size;
use super::person::Look;

/// Where a camera points and how wide it sees, in degrees; right and up are positive.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct View {
    pub pan: f64,
    pub tilt: f64,
    pub fov: f64,
}

/// How far a camera can go, in degrees.
#[derive(Clone, Debug, PartialEq)]
pub struct Limits {
    pub fov: RangeInclusive<f64>,
    pub pan: RangeInclusive<f64>,
    pub tilt: RangeInclusive<f64>,
}

impl Default for Limits {
    fn default() -> Self {
        Limits { fov: 3.0..=75.0, pan: -170.0..=170.0, tilt: -30.0..=90.0 }
    }
}

const RAD: f64 = std::f64::consts::PI / 180.0;

/// How far right of and above the middle of a 16:9 picture a point is, in degrees.
pub fn angles((x, y): (f64, f64), fov: f64) -> (f64, f64) {
    let t = (fov / 2.0 * RAD).tan();
    (((x - 0.5) * 2.0 * t).atan() / RAD, ((0.5 - y) * 2.0 * t * 9.0 / 16.0).atan() / RAD)
}

/// The view that frames as `size` a person seen in `from`, whose eyes are at `eye` and whose eyes-to-shoulders drop is
/// `scale` of the picture there.
pub fn shot(eye: (f64, f64), scale: f64, from: View, size: Size, limits: &Limits) -> View {
    let within = |v: f64, r: &RangeInclusive<f64>| v.max(*r.start()).min(*r.end());
    let rule = size.rule();
    // Size in the picture goes with 1 / tan(half the angle of view).
    let fov = within(2.0 * ((from.fov / 2.0 * RAD).tan() * scale / rule.scale).atan() / RAD, &limits.fov);
    let (right, up) = angles(eye, from.fov);
    // In the new shot the eyes sit above the middle by this much.
    let lift = ((0.5 - rule.eye_line) * 2.0 * (fov / 2.0 * RAD).tan() * 9.0 / 16.0).atan() / RAD;
    // A camera tilted up or down turns a little farther to cover the same sideways distance.
    let pan = from.pan + right / (from.tilt * RAD).cos().max(0.5);
    View { pan: within(pan, &limits.pan), tilt: within(from.tilt + up - lift, &limits.tilt), fov }
}

/// Who is likely the same person seen by different cameras, by their looks: a group number for each. Each later camera's
/// people are matched to those already found, best fits first; anyone like no one so far is new.
/// `found`: the camera that saw each one, and their look.
pub fn grouped(found: &[(usize, Option<Look>)]) -> Vec<usize> {
    let mut out: Vec<Option<usize>> = vec![None; found.len()];
    let mut groups: Vec<Vec<Look>> = Vec::new();
    let mut cameras: Vec<usize> = Vec::new();
    for (camera, _) in found {
        if !cameras.contains(camera) {
            cameras.push(*camera);
        }
    }
    for camera in cameras {
        let mine: Vec<usize> = (0..found.len()).filter(|i| found[*i].0 == camera).collect();
        let mut pairs: Vec<(usize, usize, f64)> = Vec::new();
        for i in &mine {
            let Some(look) = &found[*i].1 else { continue };
            pairs.extend(groups.iter().enumerate().filter_map(|(g, looks)| Some((*i, g, look.nearest(looks)?))).filter(|p| p.2 < 0.7));
        }
        pairs.sort_by(|a, b| a.2.total_cmp(&b.2));
        let mut taken = Vec::new();
        for (i, g, _) in pairs {
            if out[i].is_none() && !taken.contains(&g) {
                out[i] = Some(g);
                taken.push(g);
            }
        }
        for i in mine {
            let g = *out[i].get_or_insert_with(|| {
                groups.push(Vec::new());
                groups.len() - 1
            });
            groups[g].extend(found[i].1.clone());
        }
    }
    out.into_iter().flatten().collect()
}
