//! The people in one frame. Places are shares of the picture, from its top left corner.

use serde::{Deserialize, Serialize};

use super::framing::{classify, Size};

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn right(&self) -> f64 {
        self.x + self.w
    }

    pub fn center(&self) -> (f64, f64) {
        (self.x + self.w / 2.0, self.y + self.h / 2.0)
    }

    pub fn contains(&self, (x, y): (f64, f64)) -> bool {
        x >= self.x && x < self.right() && y >= self.y && y < self.y + self.h
    }
}

/// What someone looks like in a picture (clothes, build, colouring), as numbers that sit close together for the same
/// person in the same clothes. Not face recognition, and nothing that names anyone. Kept in memory only.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Look(pub Vec<f64>);

impl Look {
    /// Near 0 is the same, about 1 is someone else. None when they can't be compared.
    pub fn distance(&self, other: &Look) -> Option<f64> {
        let same = !self.0.is_empty() && self.0.len() == other.0.len();
        same.then(|| self.0.iter().zip(&other.0).map(|(a, b)| (a - b) * (a - b)).sum::<f64>().sqrt())
    }

    /// The closest this comes to any of several looks of one person.
    pub fn nearest(&self, looks: &[Look]) -> Option<f64> {
        looks.iter().filter_map(|l| self.distance(l)).min_by(f64::total_cmp)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Person {
    /// Everything of them in view, arms and legs included.
    pub body: Rect,
    /// Head and torso only: where they are, however their arms move.
    pub core: Rect,
    /// Between the eyes.
    pub eye: (f64, f64),
    /// Eyes to shoulders as a share of the frame's height. None when the body isn't clear.
    pub scale: Option<f64>,
    pub hips: bool,
    pub ankles: bool,
    /// -1 facing left in the picture, 1 facing right, 0 toward the camera or unclear.
    pub facing: i32,
    /// Shoulder to shoulder against eyes to shoulders, both in frame heights.
    pub shoulder_span: Option<f64>,
    pub look: Option<Look>,
    /// Found by outline alone: the eyes are a guess.
    pub outline: bool,
}

impl Person {
    pub fn size(&self) -> Option<Size> {
        classify(self.scale, self.ankles, self.hips)
    }

    /// Whether every number is one a picture can give. What finds people is another program.
    pub fn sound(&self) -> bool {
        let r = |r: &Rect| [r.x, r.y, r.w, r.h];
        let places = r(&self.body).into_iter().chain(r(&self.core)).chain([self.eye.0, self.eye.1]);
        places.chain(self.scale).chain(self.shoulder_span).all(|v| v.is_finite() && v.abs() < 100.0)
            && self.scale.is_none_or(|s| s > 0.0)
            && self.look.as_ref().is_none_or(|l| l.0.len() <= 4096 && l.0.iter().all(|v| v.is_finite()))
            && (-1..=1).contains(&self.facing)
    }
}

/// Finds the people in a picture: the one part that differs between computers. docs/CAMERA_FOLLOW.md says what
/// another one has to answer.
pub trait FindPeople: Send {
    /// `jpeg`: one frame. An error means this finder can't go on.
    fn find(&mut self, jpeg: &[u8]) -> Result<Vec<Person>, String>;
}
