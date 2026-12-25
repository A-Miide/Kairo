//! Wrong sends from the church PC's 18 Dec 2026 service (Windows, Nemotron English engine), replayed from the
//! log's own speech stream: each line of `church_18dec/service.txt` is "<ms> <I|F|C> <text>", an interim, a final,
//! or a final the sentence continues after (`continues_live`). The Bible reading (18:53) and the sermon (19:29–19:45).

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::{Corpus, VerseId};
use std::collections::{HashMap, HashSet};

use kairo_detect::engine::{Config, Effect, Engine, Event, Learned, Method, Segment, Target};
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

/// Every screen send ("John 3:16") and every verse called and kept waiting ("called John 3:16"), with the
/// fixture time in ms, in order.
fn replay() -> Vec<(u64, String)> {
    // The church PC's settings that night (its log's engine-config): offline recogniser, three familiar verses, and
    // the kinds of match only offered, never shown alone. Meaning answers aren't in the replay.
    let familiar: HashSet<VerseId> = [14241, 15412, 19748].into_iter().map(VerseId).collect();
    let hidden = [Method::Direct, Method::ContextCitation, Method::Continuation, Method::DirectPartial, Method::Fingerprint, Method::Semantic, Method::Paraphrase, Method::NamedPassage];
    let cfg = Config { offline: true, learned: Arc::new(Learned::new(HashMap::new(), familiar, HashSet::new())), hidden_offers: hidden.to_vec(), ..Config::default() };
    let mut e = Engine::new(K.clone(), cfg);
    let mut out = Vec::new();
    for line in include_str!("church_18dec/service.txt").lines().filter(|l| !l.is_empty()) {
        let mut parts = line.splitn(3, ' ');
        let (Some(ms), Some(kind), text) = (parts.next(), parts.next(), parts.next().unwrap_or("")) else { continue };
        let ms: u64 = ms.parse().unwrap();
        let seg = Segment { text: text.to_string(), is_final: kind != "I", speech_final: kind == "F", continues_live: kind == "C" };
        for eff in e.handle(Event::Speech(seg), 1_000_000 + ms).effects {
            match eff {
                Effect::Show { verses, target: Target::Screen, .. } => out.push((ms, label(verses[0]))),
                Effect::Called { verse } => out.push((ms, format!("called {}", label(verse)))),
                _ => {}
            }
        }
    }
    out
}

/// What happened between two fixture times (inclusive), as labels.
fn between(s: &[(u64, String)], from: u64, to: u64) -> Vec<&str> {
    s.iter().filter(|(t, _)| (from..=to).contains(t)).map(|(_, v)| v.as_str()).collect()
}

// Fixture times (ms): 2 Corinthians 9:15, Luke 2:10, 1 Peter 1:8 called at 503–511 s; Luke 2:3 "verse three of four" at 596 s;
// Matthew 2:11 then 2 Corinthians 9:15 at 835–839 s; 1 Timothy 6:11 and 6:17 at 886–915 s; Luke 2:10–14 and 2:13 at 789–795 s.

/// "…the second Corinthians chapter nine and verse fifteen and sorry um Luke chapter two and verse ten and first Peter one
/// and verse eight": the first goes up, the other two wait as called. "and sorry" is a stumble in a list, not a correction,
/// and "chapter N and verse M" said in parts is a citation like the full one.
#[test]
fn three_references_listed_in_one_breath_only_the_first_goes_up() {
    let s = replay();
    assert_eq!(between(&s, 500_000, 512_000), ["2 Corinthians 9:15", "called Luke 2:10", "called 1 Peter 1:8"], "{s:?}");
}

/// "in Matthew chapter two from verse eleven and also two Corinthians chapter nine and verse fifteen": the second waits.
#[test]
fn a_second_chapter_and_verse_called_with_the_first_waits() {
    let s = replay();
    let got = between(&s, 835_000, 840_000);
    assert!(got.contains(&"called 2 Corinthians 9:15") && !got.contains(&"2 Corinthians 9:15"), "{s:?}");
}

/// "In verse three of four he said Jesus Christ was invited" after the preacher moved from Luke 2 to the wedding at Cana:
/// the bare number is only offered (the live Luke 2:3 on the screen was put up by the operator, not by the detector).
#[test]
fn a_verse_number_after_the_preacher_moved_on_is_not_sent() {
    let s = replay();
    assert!(between(&s, 592_000, 610_000).is_empty(), "{s:?}");
}

/// Regression guards: 1 Timothy 6:11 cited then 6:17 read; Luke 2:10–14 then 2:13 as it is read.
#[test]
fn a_cited_verse_read_on_and_a_range_read_on_still_go_up() {
    let s = replay();
    assert!(between(&s, 886_000, 916_000).contains(&"1 Timothy 6:17"), "{s:?}");
    assert!(between(&s, 786_000, 796_000).contains(&"Luke 2:13"), "{s:?}");
}
