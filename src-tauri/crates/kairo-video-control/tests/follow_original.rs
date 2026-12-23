//! Following a person, against the original: `original/follow.txt` and `original/follow_sums.txt` are what the original's
//! own code answered for these made-up cases, recorded on 2026-12-22 with its clock, camera and looks replaced by
//! pretend ones. A walk, a crossing, a hidden face, someone who leaves and comes back, sizes and a zoom by hand.

use kairo_video_control::follow::identity::{choose, find, Candidate, Choice, Model};
use kairo_video_control::follow::motion::*;
use kairo_video_control::follow::scan::{grouped, shot, Limits, View};
use kairo_video_control::follow::{classify, Look, Person, Rect, Session, Size, Start};
use serde_json::Value;

fn lines(text: &str) -> Vec<Value> {
    text.lines().map(|l| serde_json::from_str(l).unwrap()).collect()
}

fn n(v: &Value) -> f64 {
    v.as_f64().unwrap()
}

fn looks(v: &Value) -> Vec<Look> {
    serde_json::from_value(v.clone()).unwrap()
}

fn size(v: &Value) -> Option<Size> {
    serde_json::from_value(v.clone()).unwrap()
}

fn person(p: &Value) -> Person {
    let rect = |i: usize| Rect { x: n(&p[i]), y: n(&p[i + 1]), w: n(&p[i + 2]), h: n(&p[i + 3]) };
    Person {
        body: rect(0),
        core: rect(4),
        eye: (n(&p[8]), n(&p[9])),
        scale: p[10].as_f64(),
        hips: p[11] == true,
        ankles: p[12] == true,
        facing: p[13].as_i64().unwrap() as i32,
        shoulder_span: p[14].as_f64(),
        outline: p[15] == true,
        look: serde_json::from_value(p[16].clone()).unwrap(),
    }
}

fn close(a: Option<f64>, b: &Value, what: &str) {
    match (a, b.as_f64()) {
        (None, None) => {}
        (Some(a), Some(b)) if (a - b).abs() < 1e-7 => {}
        (a, b) => panic!("{what}: {a:?}, the original says {b:?}"),
    }
}

#[test]
fn a_camera_is_moved_as_the_original_moves_it() {
    let mut session: Option<Session> = None;
    let (mut name, mut compared, mut moved) = (String::new(), 0, 0);
    for (at, e) in lines(include_str!("original/follow.txt")).iter().enumerate() {
        if let Some(start) = e["start"].as_str() {
            name = start.to_string();
            let pick = e["pick"].as_array().map(|p| (n(&p[0]), n(&p[1])));
            let s = Start { pick, size: size(&e["size"]), looks: looks(&e["looks"]), measured: e["canon"] == true };
            session = Some(Session::new(s, 1000.0));
            continue;
        }
        let s = session.as_mut().unwrap();
        let t = n(&e["t"]);
        let what = format!("{name}, line {}", at + 1);
        if let Some(people) = e["people"].as_array() {
            let people: Vec<Person> = people.iter().map(person).collect();
            assert!(people.iter().all(Person::sound));
            moved += usize::from(s.update(t, &people).drive.is_some());
        } else if let Some(asks) = e["tick"].as_bool() {
            let ask = s.wants_reading(t);
            s.tick(t);
            assert_eq!(ask, asks, "{what}: asks where the camera points");
        } else if let Some(r) = e.get("read") {
            s.read(t, r.as_array().map(|r| (n(&r[0]) / 100.0, n(&r[1]) / 100.0, n(&r[2]) / 100.0)));
        } else if let Some(z) = size(&e["size"]) {
            s.set_size(z);
            continue;
        } else {
            s.zoomed_by_hand(t);
            continue;
        }
        let is = e["is"].as_array().unwrap();
        assert_eq!(serde_json::to_value(s.phase).unwrap(), is[3], "{what}");
        if s.target().is_some() {
            assert_eq!(serde_json::to_value(s.size).unwrap(), is[4], "{what}");
        }
        let theirs = is[..3].iter().chain(&is[5..]);
        for (i, (mine, theirs)) in s.numbers().into_iter().zip(theirs).enumerate() {
            close(mine, theirs, &format!("{what}, number {i}"));
            compared += 1;
        }
    }
    assert!(compared > 15_000 && moved > 300, "{compared} compared, {moved} moves");
}

#[test]
fn every_sum_is_the_original_s() {
    for (at, e) in lines(include_str!("original/follow_sums.txt")).iter().enumerate() {
        let (what, is) = (format!("line {}", at + 1), &e["is"]);
        let all = |mine: &[f64]| mine.iter().enumerate().for_each(|(i, m)| close(Some(*m), &is[i], &format!("{what}, number {i}")));
        if let Some(people) = e["choose"].as_array() {
            let people: Vec<Candidate> = people.iter().map(|p| Candidate { position: n(&p[0]), appearance: p[1].as_f64() }).collect();
            let model = Model { own: e["own"].as_f64(), others: e["others"].as_f64() };
            let mine = match choose(&people, n(&e["reach"]), n(&e["gone"]), model) {
                Choice::Take { index, sure } => serde_json::json!([index, sure]),
                Choice::Wait => Value::Null,
            };
            assert_eq!(&mine, is, "{what}");
            close(model.limit(), &e["limit"], &what);
            let looks: Vec<Option<f64>> = people.iter().map(|p| p.appearance).collect();
            assert_eq!(serde_json::to_value(find(&looks)).unwrap(), e["find"], "{what}");
        } else if let Some(s) = e["shot"].as_array() {
            let from = View { pan: n(&s[3]), tilt: n(&s[4]), fov: n(&s[5]) };
            let v = shot((n(&s[0]), n(&s[1])), n(&s[2]), from, size(&e["size"]).unwrap(), &Limits::default());
            all(&[v.pan, v.tilt, v.fov]);
        } else if let Some(c) = e["classify"].as_array() {
            assert_eq!(classify(c[0].as_f64(), c[1] == true, c[2] == true), size(is), "{what}");
        } else if let Some(s) = e["sums"].as_array() {
            let facing = s[0].as_i64().unwrap() as i32;
            let (dt, from, on) = (n(&s[4]), n(&s[6]), s[9] == true);
            let core = Rect { x: n(&s[10]), y: 0.2, w: n(&s[11]), h: 0.5 };
            all(&[
                body_turn(facing, s[1].as_f64(), s[2].as_f64()).into(),
                walk_weight(n(&s[3]), facing, dt, 0.5),
                ease_rate(from, n(&s[7]), dt, on, n(&s[5])),
                camera_speed(n(&s[8]), on),
                edge_urgency(&core, n(&s[12]), on),
                lead_target(from, facing, 0.11),
                lead_target(0.0, facing, 0.11),
            ]);
        } else if let Some(log) = e["sent"].as_array() {
            let log: Vec<Sent> = log.iter().map(|l| (n(&l[0]), n(&l[1]), n(&l[2]))).collect();
            let (pan, tilt) = sent_speed(&log, n(&e["from"]), n(&e["to"]));
            all(&[pan, tilt]);
        } else {
            let found: Vec<(usize, Option<Look>)> = serde_json::from_value(e["group"].clone()).unwrap();
            assert_eq!(serde_json::to_value(grouped(&found)).unwrap(), *is, "{what}");
        }
    }
}
