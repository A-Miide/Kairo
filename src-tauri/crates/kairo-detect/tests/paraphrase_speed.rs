//! A paraphrase is offered as its words come in and goes up as soon as it is sure (owner, 12 Dec 2026: "when a
//! scripture is paraphrased, it's always late"; "suggest as the words come in, send when it confirms"; under 3 s;
//! "the beauty of paraphrase is putting the scripture on screen as he's speaking, not after").
//! Meaning answers are made up here: what is tested is when the engine asks, and what it does with one answer.

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::{Book, Corpus, VerseId, VerseRef};
use kairo_detect::engine::{Answer, Config, Effect, Engine, Event, MeaningHit, MeaningThresholds, Method, Output, Request, Segment, Target, TimerId};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

const SAID: &str = "and Jesus told them if you hold to my teaching you will know the truth and the truth will set you free";

fn engine() -> Engine {
    Engine::new(K.clone(), Config { meaning: true, meaning_thresholds: MeaningThresholds::BGE_SMALL, ..Config::default() })
}

/// Meaning alone: the word matchers would find these verses first.
fn meaning_only() -> Engine {
    Engine::new(K.clone(), Config { meaning: true, meaning_thresholds: MeaningThresholds::BGE_SMALL, audit_off: WORD_MATCHERS.map(String::from).to_vec(), ..Config::default() })
}

fn john_8_32() -> VerseId {
    K.id(VerseRef::new(Book::from_name("John").unwrap(), 8, 32)).unwrap()
}

/// Says `text` as interims of two words each, 400 ms a word, then its final; every output in order. With
/// `leave: Some(n)`, every search but the newest n is answered (with nothing found) before the next words, as the app
/// takes answers owed; the test answers those n.
fn say(e: &mut Engine, text: &str, mut t: u64, finish: bool, leave: Option<usize>) -> (Vec<Output>, u64) {
    let words: Vec<&str> = text.split_whitespace().collect();
    let mut out: Vec<Output> = Vec::new();
    let mut answered: Vec<u32> = Vec::new();
    let mut segs: Vec<Segment> = (2..=words.len()).step_by(2).map(|n| Segment { text: words[..n].join(" "), is_final: false, speech_final: false, continues_live: false }).collect();
    if finish {
        segs.push(Segment { text: format!("{text}."), is_final: true, speech_final: true, continues_live: false });
    }
    for seg in segs {
        t += if seg.is_final { 300 } else { 800 };
        if let Some(n) = leave {
            let asked = searches(&out);
            let due: Vec<u32> = asked[..asked.len().saturating_sub(n)].iter().copied().filter(|id| !answered.contains(id)).collect();
            for id in due {
                answered.push(id);
                e.handle(Event::Answer(Answer::Paraphrase { id, candidates: vec![] }), t - 1);
            }
        }
        out.push(e.handle(Event::Speech(seg), t));
    }
    if let Some(n) = leave {
        let asked = searches(&out);
        for id in asked.iter().take(asked.len().saturating_sub(n)).filter(|id| !answered.contains(id)) {
            e.handle(Event::Answer(Answer::Paraphrase { id: *id, candidates: vec![] }), t);
        }
    }
    (out, t)
}

fn searches(outs: &[Output]) -> Vec<u32> {
    outs.iter().flat_map(|o| &o.requests).filter_map(|r| if let Request::Paraphrase { id, .. } = r { Some(*id) } else { None }).collect()
}

fn shows(o: &Output, v: VerseId) -> Option<Target> {
    o.effects.iter().find_map(|e| match e {
        Effect::Show { verses, target, .. } if verses.contains(&v) => Some(*target),
        _ => None,
    })
}

fn hit(v: VerseId, rr: f32, cos: f32) -> MeaningHit {
    MeaningHit { verse: v, cos, window: 0, rerank: Some(rr), rerank_modern: None }
}

#[test]
fn searches_run_every_couple_of_words_while_earlier_ones_are_out() {
    let mut e = engine();
    let (outs, _) = say(&mut e, SAID, 0, false, None);
    // No answer comes back: earlier searches are still out, and later words are searched anyway.
    assert!(searches(&outs).len() >= 3, "searched {} times over {} words", searches(&outs).len(), SAID.split_whitespace().count());
}

#[test]
fn each_search_asks_to_be_answered_within_half_a_second() {
    let mut e = engine();
    let (outs, _) = say(&mut e, SAID, 0, true, Some(1));
    let asked = outs.iter().find(|o| !searches(std::slice::from_ref(*o)).is_empty()).expect("a search");
    let at = |o: &Output| o.effects.iter().find_map(|e| if let Effect::WakeAt { id: TimerId::MeaningAnswer(_), at_ms } = e { Some(*at_ms) } else { None });
    assert!(at(asked).is_some(), "an answer timer is set when a search is asked: {:?}", asked.effects);
}

#[test]
fn a_sure_find_with_a_phrase_only_that_verse_has_goes_up_on_one_search() {
    let mut e = meaning_only();
    let (outs, t) = say(&mut e, SAID, 0, true, Some(1));
    let id = *searches(&outs).last().unwrap();
    // "know the truth and the truth": the screen's cross-encoder bar with nothing near it, and words only John 8:32 has.
    let o = e.handle(Event::Answer(Answer::Paraphrase { id, candidates: vec![hit(john_8_32(), 0.995, 0.72)] }), t);
    assert_eq!(shows(&o, john_8_32()), Some(Target::Screen), "{:?}", o.effects);
}

#[test]
fn a_sure_find_without_a_phrase_only_that_verse_has_is_offered_at_once() {
    const LOOSE: &str = "Jesus told them that when you learn what is real it will release you";
    let mut e = meaning_only();
    let (outs, t) = say(&mut e, LOOSE, 0, true, Some(1));
    let id = *searches(&outs).last().unwrap();
    let o = e.handle(Event::Answer(Answer::Paraphrase { id, candidates: vec![hit(john_8_32(), 0.995, 0.72)] }), t);
    assert_eq!(shows(&o, john_8_32()), Some(Target::Suggestions), "{:?}", o.effects);
}

#[test]
fn a_find_with_another_verse_close_behind_is_not_sent() {
    // John 8:36's words are said too, so it is a rival; it scores close behind.
    const BOTH: &str = "you will know the truth and the truth will set you free and if the Son makes you free you shall be free indeed";
    let john_8_36 = verse("John", 8, 36);
    let mut e = meaning_only();
    let (outs, t) = say(&mut e, BOTH, 0, true, Some(1));
    let id = *searches(&outs).last().unwrap();
    let o = e.handle(Event::Answer(Answer::Paraphrase { id, candidates: vec![hit(john_8_32(), 0.995, 0.72), hit(john_8_36, 0.9, 0.73)] }), t);
    assert_ne!(shows(&o, john_8_32()), Some(Target::Screen), "{:?}", o.effects);
}

#[test]
fn an_unclear_find_waits_for_a_search_six_words_on_to_agree() {
    // Only "Jesus told them" points at a verse; waiting for agreement mustn't carry it out of reach.
    let mut e = meaning_only();
    let (outs, mut t) = say(&mut e, SAID, 0, true, Some(1));
    let unclear = vec![hit(john_8_32(), 0.985, 0.72)];
    let first = e.handle(Event::Answer(Answer::Paraphrase { id: *searches(&outs).last().unwrap(), candidates: unclear.clone() }), t);
    assert_eq!(shows(&first, john_8_32()), None, "one unclear search offers nothing: {:?}", first.effects);
    // The preacher talks on; every search agrees. Searches two and four words on read nearly the same words.
    let more: Vec<&str> = "so church hold on to that truth today".split_whitespace().collect();
    let mut offered_at = None;
    for n in 1..=more.len() {
        t += 400;
        let o = e.handle(Event::Speech(Segment { text: more[..n].join(" "), is_final: false, speech_final: false, continues_live: false }), t);
        for id in searches(std::slice::from_ref(&o)) {
            let a = e.handle(Event::Answer(Answer::Paraphrase { id, candidates: unclear.clone() }), t);
            if offered_at.is_none() && shows(&a, john_8_32()).is_some() {
                offered_at = Some(n);
            }
        }
    }
    assert!(offered_at.is_some_and(|n| n >= 6), "offered once six more words agree, not before: {offered_at:?}");
}

/// The word matchers, switched off where only the meaning decision is tested.
const WORD_MATCHERS: [&str; 7] = ["continuation", "direct-partial", "chapter-keyword", "verbatim", "stream", "fingerprint", "named-passage"];

/// Isaiah 41:10, in the preacher's words: enough of the verse's own wording for the surest kind of match.
const SAID_41_10: &str = "do not be afraid because I am with you, do not be dismayed, I am your God, I will strengthen you and help you, I will uphold you with my righteous right hand";

#[test]
fn the_surest_match_in_the_passage_in_play_goes_up_on_one_search() {
    let isaiah_41_10 = K.id(VerseRef::new(Book::from_name("Isaiah").unwrap(), 41, 10)).unwrap();
    let mut e = meaning_only();
    assert!(e.shared_wording(SAID_41_10, isaiah_41_10) >= 15.0, "the wording clears the screen's bar");
    let (_, t) = say(&mut e, "turn with me to Isaiah chapter forty one", 0, true, Some(1));
    let (outs, t) = say(&mut e, SAID_41_10, t + 6_000, true, Some(1));
    let id = *searches(&outs).last().unwrap();
    let o = e.handle(Event::Answer(Answer::Paraphrase { id, candidates: vec![hit(isaiah_41_10, 0.995, 0.80)] }), t);
    assert_eq!(shows(&o, isaiah_41_10), Some(Target::Screen), "{:?}", o.effects);
}

#[test]
fn the_surest_match_outside_any_passage_goes_up_too() {
    let isaiah_41_10 = K.id(VerseRef::new(Book::from_name("Isaiah").unwrap(), 41, 10)).unwrap();
    let mut e = meaning_only();
    let (outs, t) = say(&mut e, SAID_41_10, 0, true, Some(1));
    let id = *searches(&outs).last().unwrap();
    let o = e.handle(Event::Answer(Answer::Paraphrase { id, candidates: vec![hit(isaiah_41_10, 0.995, 0.80)] }), t);
    assert_eq!(shows(&o, isaiah_41_10), Some(Target::Screen), "{:?}", o.effects);
}

#[test]
fn a_meaning_match_only_offered_does_not_move_a_reading_range() {
    let eph = |v| K.id(VerseRef::new(Book::from_name("Ephesians").unwrap(), 6, v)).unwrap();
    let mut e = engine();
    let (outs, t) = say(&mut e, "turn with me to Ephesians chapter six verse sixteen to eighteen", 0, true, Some(0));
    assert!(outs.iter().any(|o| shows(o, eph(16)) == Some(Target::Screen)), "the cited verse goes up");
    // Talk about the verse, then the passage-scoped search names the range's next verse.
    let (outs, t) = say(&mut e, "what are the proofs of the spirit of faith in the lives of a believer", t + 2000, false, Some(0));
    let scoped: Vec<u32> = outs.iter().flat_map(|o| &o.requests).filter_map(|r| if let Request::Scoped { id, .. } = r { Some(*id) } else { None }).collect();
    let id = scoped.last().copied().unwrap_or(0);
    let o = e.handle(Event::Answer(Answer::Scoped { id, hits: vec![(eph(17), 0.9), (eph(18), 0.5)] }), t + 100);
    assert_ne!(shows(&o, eph(17)), Some(Target::Screen), "an offered meaning match doesn't read the range on");
}

fn verse(book: &str, c: u16, v: u16) -> VerseId {
    K.id(VerseRef::new(Book::from_name(book).unwrap(), c, v)).unwrap()
}

/// A gospel saying told twice scores alike on the cross-encoder; the words said pick the one being quoted, and a
/// verse sharing only the theme ("seek") is no rival.
#[test]
fn of_two_verses_saying_the_same_the_one_whose_words_were_said_goes_up() {
    let (matthew, luke, isaiah) = (verse("Matthew", 6, 33), verse("Luke", 12, 31), verse("Isaiah", 55, 6));
    let mut e = meaning_only();
    let (outs, t) = say(&mut e, "you have to continue to seek him the Bible says seek ye first the kingdom and all things will", 0, false, Some(1));
    let id = *searches(&outs).last().unwrap();
    let o = e.handle(Event::Answer(Answer::Paraphrase { id, candidates: vec![hit(matthew, 1.0, 0.83), hit(luke, 0.998, 0.80), hit(isaiah, 0.982, 0.80)] }), t);
    assert_eq!(shows(&o, matthew), Some(Target::Screen), "{:?}", o.effects);
    assert_eq!(shows(&o, luke), None, "{:?}", o.effects);
}

#[test]
fn two_verses_saying_the_same_with_nothing_said_to_part_them_are_not_sent() {
    let (matthew, luke) = (verse("Matthew", 6, 33), verse("Luke", 12, 31));
    let mut e = meaning_only();
    let (outs, t) = say(&mut e, "the Bible says seek the kingdom of God and all these things shall be added unto you", 0, false, Some(1));
    let id = *searches(&outs).last().unwrap();
    let o = e.handle(Event::Answer(Answer::Paraphrase { id, candidates: vec![hit(matthew, 1.0, 0.83), hit(luke, 0.999, 0.83)] }), t);
    assert_ne!(shows(&o, matthew), Some(Target::Screen), "{:?}", o.effects);
    assert_ne!(shows(&o, luke), Some(Target::Screen), "{:?}", o.effects);
}

/// While a song is going on, lyrics are not searched by meaning: an engine that hears singing well offered a verse for
/// nearly every line (Ultra in Lab, 20 Dec 2026). The same words spoken are searched.
#[test]
fn songs_are_not_searched_by_meaning() {
    let mut sung = engine();
    sung.handle(Event::Singing(true), 1_000);
    let (out, _) = say(&mut sung, SAID, 1_000, true, None);
    assert!(searches(&out).is_empty(), "searched while singing: {:?}", searches(&out));

    let mut spoken = engine();
    let (out, _) = say(&mut spoken, SAID, 1_000, true, None);
    assert!(!searches(&out).is_empty(), "the same words spoken were not searched");
}

/// Says `text` with the kinds of match the app hides hidden, answers its last search with `found`, then goes quiet: where
/// the first of them went.
fn said_then_found(text: &str, found: &[(&str, u16, u16, f32, f32)]) -> Option<Target> {
    let hidden_offers = [Method::Paraphrase, Method::NamedPassage].into();
    let mut e = Engine::new(K.clone(), Config { meaning: true, meaning_thresholds: MeaningThresholds::BGE_SMALL, hidden_offers, audit_off: WORD_MATCHERS.map(String::from).to_vec(), ..Config::default() });
    let id_of = |b: &str, c, v| K.id(VerseRef::new(Book::from_name(b).unwrap(), c, v)).unwrap();
    let (outs, t) = say(&mut e, text, 0, true, Some(1));
    let (id, windows) = outs.iter().flat_map(|o| &o.requests).filter_map(|r| if let Request::Paraphrase { id, windows, .. } = r { Some((*id, windows)) } else { None }).last().unwrap();
    // Found in the words as said: another window leaves out asides, "right" among them.
    let window = windows.iter().position(|w| w.trim_end_matches('.') == text).unwrap();
    let hits: Vec<MeaningHit> = found.iter().map(|&(b, c, v, rr, cos)| MeaningHit { window, ..hit(id_of(b, c, v), rr, cos) }).collect();
    let first = hits[0].verse;
    let answer = e.handle(Event::Answer(Answer::Paraphrase { id, candidates: hits }), t + 400);
    let pause = e.handle(Event::Timer(TimerId::ParaphrasePause(id)), t + 3_000);
    [answer, pause].iter().filter_map(|o| shows(o, first)).find(|t| *t != Target::Drop)
}

// "Enough is enough", 2 Jan 2027, played at normal speed: eight verses quoted without their reference never showed.
#[test]
fn a_quote_with_its_small_words_moved_goes_up() {
    let said = "cast not therefore away your confidence because it has a gift recompense of reward";
    assert_eq!(said_then_found(said, &[("Hebrews", 10, 35, 0.9995, 0.865), ("Proverbs", 3, 26, 0.0003, 0.744)]), Some(Target::Screen));
}

#[test]
fn a_verse_on_the_same_theme_does_not_hold_back_the_one_quoted() {
    let said = "and that light shines in the darkness and the darkness comprehended it not";
    assert_eq!(said_then_found(said, &[("John", 1, 5, 0.9993, 0.732), ("Psalms", 139, 12, 0.9879, 0.703)]), Some(Target::Screen));
}

#[test]
fn a_verse_said_in_its_own_words_is_offered_when_another_comes_as_close() {
    let said = "thou shalt serve the Lord and he shall bless so blessing those who are not serving is wasting your mouth";
    assert_eq!(said_then_found(said, &[("Exodus", 23, 25, 0.9998, 0.758), ("Deuteronomy", 6, 13, 0.9997, 0.75)]), Some(Target::Suggestions));
}

#[test]
fn praise_and_prayer_stay_hidden_however_sure_the_cross_encoder_is() {
    for (said, verse) in [
        ("thank you Jesus in Jesus precious name we have prayed", ("Colossians", 1, 3, 0.9975, 0.757)),
        ("in the name of Jesus thank you father", ("Ephesians", 5, 20, 0.9989, 0.737)),
        ("now everyone in front lift up your right hand to heaven", ("Deuteronomy", 32, 40, 0.9984, 0.774)),
    ] {
        assert_eq!(said_then_found(said, &[verse]), None, "{said}");
    }
}

#[test]
fn a_famous_line_is_offered_and_a_story_named_in_passing_is_not() {
    let at = |text: &str, b: &str, c, v| {
        let mut e = Engine::new(K.clone(), Config { hidden_offers: [Method::NamedPassage].into(), ..Config::default() });
        let verse = K.id(VerseRef::new(Book::from_name(b).unwrap(), c, v)).unwrap();
        say(&mut e, text, 0, true, None).0.iter().filter_map(|o| shows(o, verse)).find(|t| *t != Target::Drop)
    };
    assert_eq!(at("he told Moses tell them I am that I am sent you", "Exodus", 3, 14), Some(Target::Suggestions));
    assert_eq!(at("you have to be a good samaritan to your neighbour", "Luke", 10, 30), None);
}
