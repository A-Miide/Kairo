//! Wrong verses that stayed up in the church's own recordings (Ultra's transcripts, replayed 21 Dec 2026).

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

/// Every verse sent to the screen, in order. Each line is final speech, or an interim when it starts with "~".
fn sends(lines: &[&str]) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config::default());
    let mut out = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        let text = line.trim_start_matches('~');
        let fin = text == *line;
        let seg = Segment { text: text.to_string(), is_final: fin, speech_final: fin, continues_live: false };
        for eff in e.handle(Event::Speech(seg), 10_000 + 1_500 * i as u64).effects {
            if let Effect::Show { verses, target: Target::Screen, .. } = eff {
                out.push(label(verses[0]));
            }
        }
    }
    out
}

/// The engine writes the reference "1.45" once the sentence ends: still Luke 1:45, not verse 1.
#[test]
fn a_reference_written_with_a_point_is_not_verse_one() {
    let d = sends(&["in the first one in Luke", "~1 45 Now it was", "1.45 Now it was Jesus Christ speaking"]);
    assert_eq!(d, ["Luke 1:45"]);
}

/// "Praise the Lord" said after a verse is read isn't the opening of the next one, "The LORD hath sworn".
#[test]
fn praise_the_lord_does_not_open_the_next_verse() {
    let read = [
        "Psalm 110 verse 3",
        "Thy people shall be willing in the day of thy power",
        "in the beauties of holiness from the womb of the morning",
        "thou hast the dew of thy youth",
    ];
    let mut said = read.to_vec();
    said.push("Can I hear loud amen Praise the Lord");
    assert_eq!(sends(&said), ["Psalms 110:3"]);
    // Read on, the next verse still goes up.
    let mut on = vec!["Psalm 110 verse 3 to 4"];
    on.extend(&read[1..]);
    on.push("The Lord hath sworn and will not repent");
    assert_eq!(sends(&on).last().unwrap(), "Psalms 110:4");
}

/// "Fear not, Daniel: for from the first day" read from the verse on screen names no chapter 4.
#[test]
fn a_name_then_for_in_the_verse_read_is_not_a_chapter() {
    let d = sends(&[
        "Daniel chapter 10 verse 12",
        "Then said he unto me Fear",
        "not Daniel for",
        "from the first day that thou didst set thine heart to understand",
        "and to chasten thyself before thy God thy words were heard and I am come for thy words",
        "Praise the Lord",
        "Because the king had a dream and he didn't understand it",
        "He told the wise men he even asked to kill them",
        "because these wise men are not wise",
        "But Daniel said that they should give him time",
        "and the interpretation of the dream was made known to the wise men of my kingdom",
    ]);
    assert!(!d.iter().any(|x| x.starts_with("Daniel 4:")), "{d:?}");
}
