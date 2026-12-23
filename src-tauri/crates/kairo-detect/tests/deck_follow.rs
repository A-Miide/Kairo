//! A slide deck followed as the speaker goes through it (engine/deck.rs, engine/deck_follow.rs).

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::Corpus;
use kairo_detect::engine::{Config, Effect, Engine, Event, Segment};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

fn engine() -> Engine {
    Engine::new(K.clone(), Config::default())
}
fn say(e: &mut Engine, text: &str, is_final: bool, now: u64) -> Vec<usize> {
    let seg = Segment { text: text.into(), is_final, speech_final: is_final, continues_live: false };
    e.handle(Event::Speech(seg), now).effects.into_iter().filter_map(|f| if let Effect::DeckMoved { index, .. } = f { Some(index) } else { None }).collect()
}
/// A minute of the sermon on something that is no slide's: a slide has been up a while before the preacher leaves it.
fn talk(e: &mut Engine, now: u64) {
    for i in 0..7 {
        let moved = say(e, "my mother used to tell us children that when you get up in the morning you should greet everybody in the house before you eat", true, now + i * 100);
        assert!(moved.is_empty(), "talk is no slide");
    }
}
fn deck(e: &mut Engine) {
    let slides = ["Your faith won't build itself", "Faith comes by hearing the word", "Shiloh 2026 far above all", "Give thanks always"];
    e.handle(Event::DeckSet { deck: "d".into(), slides: slides.iter().map(|s| s.to_string()).collect(), current: 0 }, 0);
}

#[test]
fn the_next_slide_goes_up_on_its_first_words() {
    let mut e = engine();
    deck(&mut e);
    talk(&mut e, 1_000);
    // Partway through the sentence, before the pause: interims move it as a range's are.
    assert_eq!(say(&mut e, "your faith wont build itself church faith comes by hearing", false, 5_000), vec![1]);
}

#[test]
fn words_of_a_later_slide_dont_move_it_alone() {
    let mut e = engine();
    deck(&mut e);
    assert!(say(&mut e, "we give thanks", true, 5_000).is_empty());
}

#[test]
fn a_word_only_the_slide_has_moves_it() {
    let mut e = engine();
    deck(&mut e);
    e.handle(Event::DeckAt(1), 1_000);
    // "Shiloh" is no Bible word: one of the slide's most telling. Two of its own words move it.
    assert_eq!(say(&mut e, "faith comes by hearing and this year at shiloh we go far above", true, 5_000), vec![2]);
}

#[test]
fn one_telling_word_of_the_next_slide_is_not_enough() {
    let mut e = engine();
    deck(&mut e);
    e.handle(Event::DeckAt(1), 1_000);
    assert!(say(&mut e, "faith comes by hearing and they went to shiloh", true, 5_000).is_empty());
}

#[test]
fn the_operator_picking_a_slide_moves_the_deck_without_a_move_back() {
    let mut e = engine();
    deck(&mut e);
    e.handle(Event::DeckAt(2), 1_000);
    assert_eq!(say(&mut e, "far above all give thanks always church", false, 5_000), vec![3]);
    e.handle(Event::DeckClear, 6_000);
    assert!(say(&mut e, "your faith wont build itself faith comes by", false, 9_000).is_empty());
}

fn long_deck(e: &mut Engine, current: usize) {
    let slides = ["Welcome to the family", "Obedience is the master key to open doors", "Prayer moves the hand of heaven", "Giving opens the windows of heaven",
        "Your harvest is tied to your seed", "Fasting humbles the soul before the Lord", "Diligence makes a poor man rich in every season", "The altar is a place of exchange"];
    e.handle(Event::DeckSet { deck: "d".into(), slides: slides.iter().map(|s| s.to_string()).collect(), current }, 0);
}

#[test]
fn a_part_of_the_deck_skipped_or_returned_to_is_found() {
    let mut e = engine();
    long_deck(&mut e, 0);
    assert_eq!(say(&mut e, "let me tell you diligence makes a poor man rich in every season", true, 5_000), vec![6], "five slides skipped");
    assert_eq!(say(&mut e, "i said before that obedience is the master key to open doors", true, 60_000), vec![1], "and back");
}

#[test]
fn a_slide_just_left_said_again_leaves_the_screen_alone() {
    let mut e = engine();
    long_deck(&mut e, 7);
    assert!(say(&mut e, "as i said diligence makes a poor man rich in every season", true, 5_000).is_empty());
    // Some of a far slide's words, as the sermon's theme brings them, are not that slide.
    assert!(say(&mut e, "obedience opens every door and it is the key", true, 20_000).is_empty());
}

#[test]
fn a_slide_passed_over_is_taken_when_the_preacher_comes_to_it() {
    let mut e = engine();
    long_deck(&mut e, 0);
    assert_eq!(say(&mut e, "prayer moves the hand of heaven", true, 5_000), vec![2]);
    assert_eq!(say(&mut e, "and obedience is the master key to open doors", true, 30_000), vec![1], "never up yet, so not said again in passing");
}

#[test]
fn a_short_slide_further_on_moves_it_only_when_said_whole() {
    let mut e = engine();
    let slides = ["Welcome to church", "Meditation requires a quiet place", "Meditation is mental warfare", "Thank you for coming"];
    e.handle(Event::DeckSet { deck: "d".into(), slides: slides.iter().map(|s| s.to_string()).collect(), current: 0 }, 0);
    assert!(say(&mut e, "there is a warfare in your mental life", true, 5_000).is_empty());
    assert_eq!(say(&mut e, "meditation is mental warfare", true, 20_000), vec![2]);
}

/// A deck as a church made it: every slide repeats a line of the deck's, and may list where to read (church log, 15 Nov 2026).
fn labelled_deck(e: &mut Engine, current: usize) {
    let slides = ["Slide 1 of 5\nWelcome to the service", "Slide 2 of 5\n7 Keys to Sustaining Divine Presence;", "Slide 3 of 5\nThrough the fear of God as a lifestyle as we saw in Joseph\nRead: Genesis 39:3",
        "Slide 4 of 5\nThrough Joy and rejoicing\nRead: Psalm 16:11 · Psalm 22:3", "Slide 5 of 5\nThrough meekness of spirit\nRead: Numbers 12:3"];
    e.handle(Event::DeckSet { deck: "d".into(), slides: slides.iter().map(|s| s.to_string()).collect(), current }, 0);
}

#[test]
fn what_the_deck_repeats_on_every_slide_is_not_listened_for() {
    let mut e = engine();
    labelled_deck(&mut e, 1);
    assert_eq!(say(&mut e, "and now through the fear of god as a lifestyle as we saw in joseph", true, 5_000), vec![2]);
    assert_eq!(say(&mut e, "next is through joy and rejoicing", true, 20_000), vec![3]);
}

#[test]
fn talk_that_is_no_slide_leaves_a_labelled_deck_alone() {
    let mut e = engine();
    labelled_deck(&mut e, 1);
    assert!(say(&mut e, "praise the lord everybody we are going to continue and god is good all the time", true, 5_000).is_empty());
    assert!(say(&mut e, "and meekness of spirit", true, 20_000).is_empty(), "two words of a slide further on");
}

#[test]
fn a_verse_going_up_takes_the_deck_to_the_slide_numbered_for_it() {
    let mut e = engine();
    let slides = ["The bread of life", "48.\nI am that bread of life.\nJOHN 6:48-58", "49.\nYour fathers did eat manna in the wilderness, and are dead.\nJOHN 6:48-58", "50.\nThis is the bread which cometh down from heaven\nJOHN 6:48-58"];
    e.handle(Event::DeckSet { deck: "d".into(), slides: slides.iter().map(|s| s.to_string()).collect(), current: 0 }, 0);
    assert_eq!(say(&mut e, "turn with me to john chapter six verse forty nine", true, 5_000), vec![2]);
}

/// Sermon notes are rarely read out: the slide's words come in another order, among the preacher's own, and the deck's theme,
/// said in every sentence, moves nothing.
#[test]
fn a_note_put_another_way_goes_up() {
    let mut e = engine();
    let slides = ["What people worry about", "Worry steals your strength for tomorrow", "Consider the lilies and the birds", "Worry harms you"];
    e.handle(Event::DeckSet { deck: "d".into(), slides: slides.iter().map(|s| s.to_string()).collect(), current: 0 }, 0);
    talk(&mut e, 1_000);
    assert!(say(&mut e, "and people worry and worry and you see worry is a thing people do", true, 5_000).is_empty());
    assert_eq!(say(&mut e, "the strength you need for tomorrow is the very thing that worry comes and steals from you", true, 10_000), vec![1]);
}

#[test]
fn a_one_word_heading_goes_up_when_it_is_reached() {
    let mut e = engine();
    let slides = ["What people worry about", "Food", "Fashion", "The Future", "Worry harms you"];
    e.handle(Event::DeckSet { deck: "d".into(), slides: slides.iter().map(|s| s.to_string()).collect(), current: 0 }, 0);
    talk(&mut e, 1_000);
    assert_eq!(say(&mut e, "and what do people worry about first of all people worry about food how are they going to get enough", true, 5_000), vec![1]);
    talk(&mut e, 10_000);
    assert_eq!(say(&mut e, "and then they worry about fashion what are we going to put on", true, 20_000), vec![2]);
    assert!(say(&mut e, "so do not worry i say worry is no use to anybody", true, 30_000).is_empty(), "the theme is on every slide");
}

/// A verse from the end of the deck quoted in passing: the sermon goes on from where it was, not from there.
#[test]
fn a_slide_quoted_early_doesnt_lose_the_place() {
    let mut e = engine();
    long_deck(&mut e, 0);
    talk(&mut e, 1_000);
    assert_eq!(say(&mut e, "let me tell you diligence makes a poor man rich in every season", true, 5_000), vec![6]);
    talk(&mut e, 10_000);
    assert_eq!(say(&mut e, "now obedience is the master key to open doors", true, 20_000), vec![1]);
    talk(&mut e, 25_000);
    assert_eq!(say(&mut e, "and prayer moves the hand of heaven", true, 40_000), vec![2], "the next one, as if it never left");
}

/// A later point quoted early goes back to being a slide still to come.
#[test]
fn a_slide_quoted_early_goes_up_again_when_the_sermon_reaches_it() {
    let mut e = engine();
    long_deck(&mut e, 0);
    talk(&mut e, 1_000);
    assert_eq!(say(&mut e, "let me tell you diligence makes a poor man rich in every season", true, 5_000), vec![6]);
    let next = ["now obedience is the master key to open doors", "and prayer moves the hand of heaven", "giving opens the windows of heaven", "your harvest is tied to your seed", "fasting humbles the soul before the lord"];
    for (i, said) in next.iter().enumerate() {
        talk(&mut e, 20_000 * (i as u64 + 1));
        assert_eq!(say(&mut e, said, true, 20_000 * (i as u64 + 1) + 12_000), vec![i + 1]);
    }
    talk(&mut e, 120_000);
    assert_eq!(say(&mut e, "it is diligence that makes the poor man rich", true, 135_000), vec![6]);
}

/// The operator looks through the deck before the sermon and goes back to the start: every slide is still to come.
#[test]
fn a_deck_looked_through_first_is_followed_from_where_it_was_put_back() {
    let mut e = engine();
    long_deck(&mut e, 0);
    for i in (0..8).chain([0]) {
        e.handle(Event::DeckAt(i), 100 * i as u64);
    }
    talk(&mut e, 1_000);
    assert_eq!(say(&mut e, "now obedience is the master key to open doors", true, 10_000), vec![1]);
    talk(&mut e, 15_000);
    assert_eq!(say(&mut e, "and prayer moves the hand of heaven", true, 30_000), vec![2]);
}

/// One heading over two slides: reading the first again is not the second.
#[test]
fn a_heading_on_two_slides_tells_nothing() {
    let mut e = engine();
    let slides = ["Welcome to church", "The power of prayer\nIt changes situations", "The power of prayer\nIt brings angels down"];
    e.handle(Event::DeckSet { deck: "d".into(), slides: slides.iter().map(|s| s.to_string()).collect(), current: 1 }, 0);
    assert!(say(&mut e, "the power of prayer it changes situations", true, 1_000).is_empty());
    talk(&mut e, 5_000);
    assert!(say(&mut e, "the power of prayer it changes situations", true, 20_000).is_empty());
    assert_eq!(say(&mut e, "the power of prayer it brings angels down", true, 30_000), vec![2]);
}

#[test]
fn accents_on_a_slide_are_heard_without_them() {
    let mut e = engine();
    let slides = ["Bienvenidos", "Oración, corazón, bendición", "Ọlọ́run ti ṣe é"];
    e.handle(Event::DeckSet { deck: "d".into(), slides: slides.iter().map(|s| s.to_string()).collect(), current: 0 }, 0);
    assert_eq!(say(&mut e, "oración corazón bendición", true, 1_000), vec![1]);
}

/// The Bible or the language changed mid-service, or the engine failed: the deck goes on.
#[test]
fn an_engine_started_again_keeps_the_deck() {
    let mut e = engine();
    long_deck(&mut e, 0);
    let mut e = e.restarted(K.clone(), Config::default());
    talk(&mut e, 1_000);
    assert_eq!(say(&mut e, "now obedience is the master key to open doors", true, 10_000), vec![1]);
}

#[test]
fn a_written_year_is_not_waited_for() {
    let mut e = engine();
    deck(&mut e);
    talk(&mut e, 1_000);
    assert_eq!(say(&mut e, "this is shiloh twenty twenty six far above all", true, 5_000), vec![2]);
}
