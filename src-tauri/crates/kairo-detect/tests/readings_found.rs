//! Doxology slides (src/doxology.js) are found by the slide finder when the room says them: a doxology, a prayer split over two slides, a creed, a call and response.

use kairo_detect::slides::{SlideEntry, SlideFinder};

const SLIDES: &[(&str, &str)] = &[
    ("doxology", "Praise God, from whom all blessings flow; Praise Him, all creatures here below; Praise Him above, ye heavenly host; Praise Father, Son, and Holy Ghost. Amen."),
    ("lords-prayer-1", "Our Father which art in heaven, Hallowed be thy name. Thy kingdom come, Thy will be done in earth, as it is in heaven."),
    ("lords-prayer-2", "Give us this day our daily bread. And forgive us our debts, as we forgive our debtors. And lead us not into temptation, but deliver us from evil: For thine is the kingdom, and the power, and the glory, for ever. Amen."),
    ("creed-1", "I believe in God the Father Almighty, Maker of heaven and earth: And in Jesus Christ his only Son our Lord: Who was conceived by the Holy Ghost, born of the Virgin Mary: Suffered under Pontius Pilate, was crucified, dead, and buried: He descended into hell; The third day he rose again from the dead:"),
    ("creed-2", "He ascended into heaven, and sitteth on the right hand of God the Father Almighty: From thence he shall come to judge the quick and the dead. I believe in the Holy Ghost: The holy catholic Church; the communion of saints: The forgiveness of sins: The resurrection of the body, and the life everlasting. Amen."),
    ("benediction", "The LORD bless thee, and keep thee: The LORD make his face shine upon thee, and be gracious unto thee: The LORD lift up his countenance upon thee, and give thee peace."),
    ("easter", "Christ is risen! He is risen indeed! Alleluia!"),
    ("sermon", "Generational groundbreakers"),
];

fn finder() -> SlideFinder {
    let mut f = SlideFinder::default();
    f.set_slides(&SLIDES.iter().map(|(k, t)| SlideEntry { key: (*k).into(), auto: false, song: false, item: "service".into(), text: (*t).into() }).collect::<Vec<_>>());
    f
}

/// The room says `line` two words at a time, then goes on talking: the keys of the slides found.
fn hear(line: &str) -> Vec<String> {
    let mut f = finder();
    let mut found = Vec::new();
    let words: Vec<&str> = line.split_whitespace().chain("and now let us sit down and open our bibles please".split_whitespace()).collect();
    for n in (2..=words.len()).step_by(2) {
        found.extend(f.ingest(&words[..n].join(" "), n as u64 * 400).into_iter().map(|o| o.key));
    }
    found
}

#[test]
fn a_spoken_doxology_is_found() {
    assert_eq!(hear("praise god from whom all blessings flow praise him all creatures here below"), vec!["doxology"]);
}

#[test]
fn each_half_of_the_prayer_is_found_as_it_is_said() {
    assert_eq!(hear("our father which art in heaven hallowed be thy name thy kingdom come thy will be done"), vec!["lords-prayer-1"]);
    assert_eq!(hear("give us this day our daily bread and forgive us our debts as we forgive our debtors"), vec!["lords-prayer-2"]);
}

#[test]
fn the_creed_and_the_benediction_are_found() {
    assert_eq!(hear("i believe in god the father almighty maker of heaven and earth and in jesus christ his only son our lord"), vec!["creed-1"]);
    assert_eq!(hear("the lord bless thee and keep thee the lord make his face shine upon thee and be gracious unto thee"), vec!["benediction"]);
}

#[test]
fn a_short_call_and_response_is_found() {
    assert_eq!(hear("christ is risen he is risen indeed alleluia"), vec!["easter"]);
}

#[test]
fn ordinary_preaching_finds_no_reading() {
    assert!(hear("church i want to tell you that god is good all the time and he is faithful to his word").is_empty());
}
