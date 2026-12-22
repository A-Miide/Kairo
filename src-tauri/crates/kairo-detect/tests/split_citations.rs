//! A citation the recogniser cut anywhere is still that citation, and goes up from the live words. Engines that settle
//! words in pieces (Ultra; Nemotron on Windows) cut inside a citation as often as not (21 Dec 2026).

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::{Corpus, VerseId};
use kairo_detect::engine::{Config, Effect, Engine, Event, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

fn label(v: VerseId) -> String {
    let r = K.verse_ref(v);
    format!("{} {}:{}", r.book.name(), r.chapter, r.verse)
}

struct Heard {
    engine: Engine,
    now: u64,
    sent: Vec<String>,
}

impl Heard {
    fn new() -> Heard {
        let mut h = Heard { engine: Engine::new(K.clone(), Config::default()), now: 10_000, sent: vec![] };
        // Another passage in play first, as in a sermon.
        h.say("turn with me to Luke chapter 6 verse 38", true, 0);
        h.say("give and it shall be given unto you good measure pressed down", true, 3_000);
        h.sent.clear();
        h
    }

    fn say(&mut self, text: &str, locked: bool, after: u64) {
        self.now += after;
        let seg = Segment { text: text.to_string(), is_final: locked, speech_final: false, continues_live: locked };
        for eff in self.engine.handle(Event::Speech(seg), self.now).effects {
            if let Effect::Show { verses, target: Target::Screen, .. } = eff {
                self.sent.push(label(verses[0]));
            }
        }
    }
}

const SAID: [(&str, &str); 8] = [
    ("praise the Lord and in Mark chapter 9 and verse 23 it said and Jesus said", "Mark 9:23"),
    ("praise the Lord and in Luke chapter 21 verse 15 it says for I will", "Luke 21:15"),
    ("praise the Lord Acts of the Apostles chapter 20 and verse 32 said and now", "Acts 20:32"),
    ("in the mighty name of Jesus John chapter 11 verse 13 says howbeit Jesus", "John 11:13"),
    ("the bible says in Hebrews 6 verse 18 that by two things", "Hebrews 6:18"),
    ("amen and in Genesis chapter 15 and verse 14 it said and also", "Genesis 15:14"),
    ("I said in Isaiah chapter 58 and verse 8 he said then shall", "Isaiah 58:8"),
    ("the book of Romans chapter 10 verse 17 so then faith", "Romans 10:17"),
];

/// Cut at every word up to the verse number, the rest still live: the verse cited goes up at once, and nothing else does.
#[test]
fn a_citation_cut_anywhere_goes_up_from_the_live_words() {
    let mut wrong = Vec::new();
    for (said, verse) in SAID {
        let w: Vec<&str> = said.split(' ').collect();
        let number = w.iter().rposition(|x| x.parse::<u32>().is_ok()).unwrap();
        for cut in 3..=number {
            let mut h = Heard::new();
            h.say(&w[..cut].join(" "), true, 3_000);
            // The verse number, a word more, and then two: as a live line grows.
            for end in [number + 1, number + 2, number + 3] {
                h.say(&w[cut..end].join(" "), false, 400);
            }
            if h.sent != [verse] {
                wrong.push(format!("{} | {} -> {:?}, not {verse}", w[..cut].join(" "), w[cut..number + 3].join(" "), h.sent));
            }
        }
    }
    assert!(wrong.is_empty(), "{} cuts wrong:\n{}", wrong.len(), wrong.join("\n"));
}

/// The recogniser writing "chapter" on both sides of its cut doesn't lose the book.
#[test]
fn a_word_written_on_both_sides_of_a_cut_is_said_once() {
    let mut h = Heard::new();
    h.say("in Mark chapter", true, 3_000);
    h.say("9 and verse", false, 600);
    h.say("chapter 9 and verse 23 it said Jesus", false, 600);
    assert_eq!(h.sent, ["Mark 9:23"]);
}

/// A quote with no reference, settled a few words at a time, goes up while it is being said, not at the next pause.
#[test]
fn a_quote_in_short_pieces_goes_up_before_the_pause() {
    let mut h = Heard::new();
    for (locked, live) in [("for God so loved", "the world that he"), ("the world that he", "gave his only begotten"), ("gave his only begotten", "son that whosoever")] {
        h.say(locked, true, 800);
        h.say(live, false, 0);
    }
    assert!(h.sent.contains(&"John 3:16".to_string()), "{:?}", h.sent);
}
