//! Songs are found by the engine itself: the church's songs go in as an event, finals heard come out as `SongHeard`.

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::Corpus;
use kairo_detect::engine::{Config, Effect, Engine, Event, Segment};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;
use kairo_detect::songs::{Pack, PackHandle, SongEntry, SongHeard};

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

fn parity() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../parity")
}

/// A few public-domain hymns, the same ones the page's tests use.
fn hymns() -> Vec<SongEntry> {
    let raw: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(parity().join("songs_node.json")).expect("run parity/dump_songs.js first")).unwrap();
    raw["songs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| SongEntry {
            id: s["id"].as_str().unwrap().into(),
            title: s["title"].as_str().unwrap().into(),
            author: s["author"].as_str().unwrap().into(),
            lang: None,
            lines: s["lines"].as_array().unwrap().iter().map(|l| l.as_str().unwrap().to_string()).collect(),
        })
        .collect()
}

fn hear(e: &mut Engine, text: &str, now: u64) -> Option<SongHeard> {
    let seg = Segment { text: text.into(), is_final: true, speech_final: true, continues_live: false };
    e.handle(Event::Speech(seg), now).effects.into_iter().find_map(|f| if let Effect::SongHeard(h) = f { Some(h) } else { None })
}

fn lines_of(song: &SongEntry) -> Vec<String> {
    song.lines.iter().filter(|l| l.split_whitespace().count() >= 5).cloned().collect()
}

fn sing(e: &mut Engine, song: &SongEntry, from: u64) -> Vec<SongHeard> {
    lines_of(song).iter().take(6).enumerate().filter_map(|(i, l)| hear(e, l, from + i as u64 * 3500)).collect()
}

#[test]
fn a_song_sung_is_offered_once_while_the_room_is_singing() {
    let songs = hymns();
    let mut e = Engine::new(K.clone(), Config::default());
    e.handle(Event::SongsSet(songs.clone()), 0);
    e.handle(Event::Singing(true), 0);
    let song = &songs[3];
    let heard = sing(&mut e, song, 10_000);
    let offers: Vec<_> = heard.iter().flat_map(|h| h.offers.iter()).collect();
    assert_eq!(offers.len(), 1, "one offer for the song, however many lines: {offers:?}");
    assert_eq!(offers[0].id, song.id);
    assert!(heard.iter().skip(1).any(|h| h.matched), "later lines still say a song matched");
}

#[test]
fn without_the_singing_check_the_same_two_lines_are_not_enough() {
    let songs = hymns();
    let mut e = Engine::new(K.clone(), Config::default());
    e.handle(Event::SongsSet(songs.clone()), 0);
    let two: Vec<_> = lines_of(&songs[3]).into_iter().take(2).enumerate().filter_map(|(i, l)| hear(&mut e, &l, 10_000 + i as u64 * 3500)).collect();
    assert!(two.iter().all(|h| h.offers.is_empty()), "speech that merely resembles a song is not offered");
}

#[test]
fn a_new_service_keeps_the_songs_and_forgets_the_offers() {
    let songs = hymns();
    let mut e = Engine::new(K.clone(), Config::default());
    e.handle(Event::SongsSet(songs.clone()), 0);
    e.handle(Event::Singing(true), 0);
    assert_eq!(sing(&mut e, &songs[5], 10_000).iter().map(|h| h.offers.len()).sum::<usize>(), 1);
    e.handle(Event::Reset, 60_000);
    e.handle(Event::Singing(true), 60_000);
    assert_eq!(sing(&mut e, &songs[5], 70_000).iter().map(|h| h.offers.len()).sum::<usize>(), 1, "offered again in the new service");
}

#[test]
fn the_pack_finds_a_song_the_church_lacks_but_never_one_it_holds() {
    let songs = hymns();
    let pack = PackHandle(Arc::new(Pack::parse(&std::fs::read(parity().join("songs_pack.bin")).unwrap()).unwrap()));
    // the church holds all but the song sung
    let sung = songs[7].clone();
    let held: Vec<SongEntry> = songs.iter().filter(|s| s.id != sung.id).cloned().collect();
    let mut e = Engine::new(K.clone(), Config::default());
    e.handle(Event::SongsSet(held), 0);
    e.handle(Event::SongPack(pack.clone()), 0);
    e.handle(Event::Singing(true), 0);
    let offers: Vec<_> = sing(&mut e, &sung, 10_000).into_iter().flat_map(|h| h.offers).collect();
    assert!(offers.iter().any(|o| o.id == sung.id && format!("{:?}", o.source) == "Pack"), "the pack names it: {offers:?}");
    // the church holds it now: the pack stays quiet, the library offers it
    let mut e = Engine::new(K.clone(), Config::default());
    e.handle(Event::SongsSet(songs.clone()), 0);
    e.handle(Event::SongPack(pack), 0);
    e.handle(Event::Singing(true), 0);
    let offers: Vec<_> = sing(&mut e, &sung, 10_000).into_iter().flat_map(|h| h.offers).collect();
    assert!(offers.iter().all(|o| format!("{:?}", o.source) == "Library"), "{offers:?}");
}

#[test]
fn an_engine_started_again_keeps_the_songs() {
    let songs = hymns();
    let mut e = Engine::new(K.clone(), Config::default());
    e.handle(Event::SongsSet(songs.clone()), 0);
    let mut e = e.restarted(K.clone(), Config::default());
    e.handle(Event::Singing(true), 0);
    assert_eq!(sing(&mut e, &songs[2], 10_000).iter().map(|h| h.offers.len()).sum::<usize>(), 1);
}

#[test]
fn scripture_heard_while_a_song_is_going_on_is_offered_not_put_up() {
    use kairo_detect::engine::Target;
    let verse = "for God so loved the world that he gave his only begotten Son that whosoever believeth in him should not perish but have everlasting life";
    let shows = |e: &mut Engine, now: u64| -> Vec<Target> {
        let seg = Segment { text: verse.into(), is_final: true, speech_final: true, continues_live: false };
        e.handle(Event::Speech(seg), now).effects.into_iter().filter_map(|f| if let Effect::Show { target, .. } = f { Some(target) } else { None }).collect()
    };
    let cfg = || Config { auto_send: true, ..Config::default() };
    // control: said in a sermon, the verse goes up
    let mut e = Engine::new(K.clone(), cfg());
    e.handle(Event::SongsSet(hymns()), 0);
    assert!(shows(&mut e, 5_000).iter().any(|t| *t == Target::Screen), "a verse said in a sermon goes up");
    // a song going on (the singing check was on a few seconds ago, and has just gone off): the same words are only offered
    let mut e = Engine::new(K.clone(), cfg());
    e.handle(Event::SongsSet(hymns()), 0);
    e.handle(Event::Singing(true), 1_000);
    e.handle(Event::Singing(false), 20_000);
    assert!(!shows(&mut e, 24_000).iter().any(|t| *t == Target::Screen), "the singing check flickering off does not let a verse through");
    // and a good while after, it does
    let mut e = Engine::new(K.clone(), cfg());
    e.handle(Event::SongsSet(hymns()), 0);
    e.handle(Event::Singing(true), 1_000);
    e.handle(Event::Singing(false), 20_000);
    assert!(shows(&mut e, 80_000).iter().any(|t| *t == Target::Screen), "a minute later the sermon's verse goes up again");
}

#[test]
fn one_song_by_two_artists_is_one_offer_with_both_versions() {
    // The same hymn twice, filed as "Waymaker" and "Way Maker" by two artists: one card, both recordings to choose from.
    let base = hymns().remove(3);
    let a = SongEntry { id: "a".into(), title: "Waymaker".into(), author: "Sinach".into(), ..base.clone() };
    let b = SongEntry { id: "b".into(), title: "Way Maker".into(), author: "Leeland".into(), ..base.clone() };
    let mut e = Engine::new(K.clone(), Config::default());
    e.handle(Event::SongsSet(vec![a, b]), 0);
    e.handle(Event::Singing(true), 0);
    let heard = sing(&mut e, &base, 10_000);
    let offers: Vec<_> = heard.iter().flat_map(|h| h.offers.iter()).collect();
    assert_eq!(offers.len(), 1, "one offer for the song: {offers:?}");
    let mut ids: Vec<&str> = offers[0].versions.iter().map(|v| v.id.as_str()).collect();
    ids.sort();
    assert_eq!(ids, ["a", "b"], "both recordings offered: {:?}", offers[0].versions);
}

fn suggested(h: &Option<SongHeard>) -> Vec<String> {
    h.iter().flat_map(|h| h.suggestions.iter().map(|s| s.id.clone())).collect()
}

#[test]
fn a_few_sung_words_suggest_the_song_before_it_is_offered() {
    let songs = hymns();
    let mut e = Engine::new(K.clone(), Config::default());
    e.handle(Event::SongsSet(songs.clone()), 0);
    e.handle(Event::Singing(true), 0);
    let words: Vec<String> = lines_of(&songs[3])[0].split_whitespace().take(4).map(String::from).collect();
    let h = hear(&mut e, &words.join(" "), 10_000);
    assert!(suggested(&h).contains(&songs[3].id), "{h:?}");
    let h = h.unwrap();
    assert!(h.suggestions.len() <= 3, "a short list");
    assert!(h.offers.is_empty() && !h.matched, "four words suggest; they do not offer, nor say a song matched");
}

#[test]
fn songs_are_suggested_only_while_singing_and_the_list_is_taken_back() {
    let songs = hymns();
    let line = lines_of(&songs[3])[0].clone();
    let mut e = Engine::new(K.clone(), Config::default());
    e.handle(Event::SongsSet(songs.clone()), 0);
    assert!(suggested(&hear(&mut e, &line, 5_000)).is_empty(), "said, not sung");
    e.handle(Event::Singing(true), 6_000);
    assert!(!suggested(&hear(&mut e, &line, 10_000)).is_empty());
    e.handle(Event::Singing(false), 12_000);
    let h = hear(&mut e, "good morning church please be seated", 14_000);
    assert!(h.is_some_and(|h| h.suggestions.is_empty()), "the page is told there is nothing to list now");
}

#[test]
fn a_song_the_church_holds_is_suggested_as_its_own_copy() {
    let songs = hymns();
    let pack = PackHandle(Arc::new(Pack::parse(&std::fs::read(parity().join("songs_pack.bin")).unwrap()).unwrap()));
    let mut e = Engine::new(K.clone(), Config::default());
    e.handle(Event::SongsSet(songs.clone()), 0);
    e.handle(Event::SongPack(pack), 0);
    e.handle(Event::Singing(true), 0);
    let h = hear(&mut e, &lines_of(&songs[7])[0], 10_000).unwrap();
    let mine: Vec<_> = h.suggestions.iter().filter(|s| s.title == songs[7].title).collect();
    assert_eq!(mine.len(), 1, "{:?}", h.suggestions);
    assert_eq!(format!("{:?}", mine[0].source), "Library");
}

#[test]
fn talk_over_the_keys_is_not_singing() {
    // A worship leader praying over the keys, touching a few lines of a song: the singing check says singing, but the words
    // come at talking pace (about three a second), not drawn out as sung lines are. (Four different lines or more are offered
    // even without singing: QUIET_LIBRARY_LINES.)
    let songs = hymns();
    let mut e = Engine::new(K.clone(), Config::default());
    e.handle(Event::SongsSet(songs.clone()), 0);
    e.handle(Event::Singing(true), 0);
    let talk = ["father we thank you for this morning", "we have come to dwell in your presence today", "open our hearts to receive from you"];
    let lines: Vec<String> = talk.iter().map(|s| s.to_string()).chain(lines_of(&songs[3]).into_iter().take(3)).collect();
    let mut now = 10_000;
    let mut offers = 0;
    for l in &lines {
        now += (l.split_whitespace().count() as u64 * 1000) / 3;
        offers += hear(&mut e, l, now).map_or(0, |h| h.offers.len());
    }
    assert_eq!(offers, 0, "talk at three words a second is not offered as a song");
}

#[test]
fn a_song_after_talk_is_judged_on_what_is_sung() {
    // The talk before a song counted as words the song doesn't hold, so the right song never scored enough to be named.
    let songs = hymns();
    let pack = PackHandle(Arc::new(Pack::parse(&std::fs::read(parity().join("songs_pack.bin")).unwrap()).unwrap()));
    let line = &lines_of(&songs[7])[0];
    let best = |talk: bool| {
        let mut e = Engine::new(K.clone(), Config::default());
        e.handle(Event::SongPack(pack.clone()), 0);
        e.handle(Event::Singing(true), 0);
        if talk {
            for (i, l) in ["tell your neighbour it is good to be in church this morning are you ready", "we want to thank our pastor and everyone who came to help us set up the hall"].iter().enumerate() {
                hear(&mut e, l, 5_000 * (i as u64 + 1));
            }
        }
        hear(&mut e, line, 30_000).unwrap().suggestions.into_iter().max_by(|a, b| a.score.total_cmp(&b.score)).unwrap()
    };
    let (alone, after) = (best(false), best(true));
    assert_eq!(alone.id, after.id);
    assert!(after.score >= alone.score * 0.9, "{} after talk, {} alone", after.score, alone.score);
}
