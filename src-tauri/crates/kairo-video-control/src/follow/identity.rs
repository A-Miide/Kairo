//! Deciding which person in a new frame is the one being followed, from where everyone is and what they look like.
//! See `mod.rs` for where this comes from.

use super::person::Look;

/// One person in the frame: how far from where the followed person was (a share of the frame), and how different they
/// look from them (None when it can't be told).
#[derive(Clone, Copy, Debug)]
pub struct Candidate {
    pub position: f64,
    pub appearance: Option<f64>,
}

/// Learned while following: how much their own look varies, and how different the people near them look.
#[derive(Clone, Copy, Debug, Default)]
pub struct Model {
    pub own: Option<f64>,
    pub others: Option<f64>,
}

impl Model {
    /// The most different someone can look and still be taken for them with no one to compare: halfway between them and
    /// the others once both are known, generous before that.
    pub fn limit(&self) -> Option<f64> {
        let own = self.own?;
        Some(match self.others.filter(|o| *o > own) {
            Some(others) => (own + (others - own) * 0.5).max(0.45),
            None => (own * 3.0).max(0.6),
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Choice {
    /// Follow this one. `sure`: their look says so (safe to learn from).
    Take { index: usize, sure: bool },
    /// None of them is clearly the one: hold the shot and keep looking.
    Wait,
}

/// `reach`: how far they could be by now. `gone`: seconds since they were last seen for certain.
pub fn choose(people: &[Candidate], reach: f64, gone: f64, model: Model) -> Choice {
    let near: Vec<usize> = (0..people.len()).filter(|i| people[*i].position < reach).collect();
    let Some(&nearest) = near.iter().min_by(|a, b| people[**a].position.total_cmp(&people[**b].position)) else { return Choice::Wait };
    let mut known: Vec<(usize, f64)> = near.iter().filter_map(|i| Some((*i, people[*i].appearance?))).collect();
    known.sort_by(|a, b| a.1.total_cmp(&b.1));
    // Seen a moment ago: where they were still counts for a lot. After a gap it doesn't.
    let by_place = if gone < 0.7 { Choice::Take { index: nearest, sure: false } } else { Choice::Wait };
    match (known.as_slice(), model.limit()) {
        // Several it could be (they crossed, or stand together): the one who looks most like them, if that is clear.
        ([(best, a), (_, b), ..], limit) => {
            let clear = *a < b * 0.8 && limit.is_none_or(|l| *a < l * 1.3);
            if clear { Choice::Take { index: *best, sure: true } } else { by_place }
        }
        // One person there: after a while away they have to look right, or the camera takes whoever walked into the gap.
        ([(_, a)], Some(limit)) if near.len() == 1 => {
            if *a <= limit { Choice::Take { index: nearest, sure: true } } else { by_place }
        }
        // Nothing to tell them apart by.
        _ => Choice::Take { index: nearest, sure: false },
    }
}

/// Someone known by their look among everyone in the frame: the best fit, if clearly better than the next, or the only
/// one there. `looks`: how different each one is from them.
pub fn find(looks: &[Option<f64>]) -> Option<usize> {
    let mut known: Vec<(usize, f64)> = looks.iter().enumerate().filter_map(|(i, d)| Some((i, (*d)?))).collect();
    known.sort_by(|a, b| a.1.total_cmp(&b.1));
    match known.as_slice() {
        [] => (looks.len() == 1).then_some(0),
        [(best, d)] => (looks.len() == 1 || *d < 0.6).then_some(*best),
        [(best, a), (_, b), ..] => (*a < b * 0.85).then_some(*best),
    }
}

/// How different each person looks from a set of looks.
pub(crate) fn against<'a>(people: impl Iterator<Item = Option<&'a Look>>, looks: &[Look]) -> Vec<Option<f64>> {
    people.map(|l| l.and_then(|l| l.nearest(looks))).collect()
}
