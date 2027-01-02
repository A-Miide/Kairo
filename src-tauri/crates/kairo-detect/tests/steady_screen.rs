//! The screen stays where the operator and the preacher put it: what was said before a press never undoes the press, a
//! call is one step, and a verse called is never lost (stress test over 37 h of services, 1 Jan 2027).

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::{Corpus, VerseId};
use kairo_detect::engine::{Answer, Config, Effect, Engine, Event, Output, Request, Segment, Target, TimerId};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

fn name(v: VerseId) -> String {
    let r = K.verse_ref(v);
    format!("{} {}:{}", r.book.name(), r.chapter, r.verse)
}

fn verse(s: &str) -> VerseId {
    (0..K.corpus.len() as u32).map(VerseId).find(|v| name(*v) == s).unwrap()
}

/// A service with its clock and timers; what goes up is kept.
struct Service {
    e: Engine,
    now: u64,
    wakes: Vec<(u64, TimerId)>,
    up: Vec<String>,
}

impl Service {
    fn new() -> Service {
        Service { e: Engine::new(K.clone(), Config::default()), now: 10_000, wakes: vec![], up: vec![] }
    }

    fn take(&mut self, o: Output) {
        for x in o.effects {
            match x {
                Effect::Show { verses, target: Target::Screen, .. } => self.up.push(name(verses[0])),
                Effect::WakeAt { id, at_ms } => self.wakes.push((at_ms, id)),
                _ => {}
            }
        }
    }

    fn wait(&mut self, ms: u64) {
        self.now += ms;
        self.wakes.sort_by_key(|w| w.0);
        while self.wakes.first().is_some_and(|w| w.0 <= self.now) {
            let (at, id) = self.wakes.remove(0);
            let o = self.e.handle(Event::Timer(id), at);
            self.take(o);
        }
    }

    fn press(&mut self, e: Event) {
        let o = self.e.handle(e, self.now);
        self.take(o);
    }

    fn hear(&mut self, text: &str, is_final: bool) {
        self.press(Event::Speech(Segment { text: text.into(), is_final, speech_final: is_final, continues_live: false }));
    }

    /// A word at a time, as the Mac engine sends them, without the pause that ends it.
    fn saying(&mut self, text: &str, ms_a_word: u64) {
        let w: Vec<&str> = text.split_whitespace().collect();
        for n in 1..=w.len() {
            self.wait(ms_a_word);
            self.hear(&w[..n].join(" "), false);
        }
    }

    fn say(&mut self, text: &str) {
        self.saying(text, 400);
        self.wait(1_200);
        self.hear(text, true);
    }

    fn went_up(&mut self) -> Vec<String> {
        std::mem::take(&mut self.up)
    }
}

#[test]
fn words_said_before_a_press_change_nothing_after_it() {
    for said in ["Zechariah chapter four in verse six", "Luke chapter one verse eighty", "for God so loved the world that he gave his only begotten Son"] {
        for act in ["send", "clear"] {
            let mut s = Service::new();
            s.say("Ephesians chapter two verse ten");
            s.wait(5_000);
            s.saying(said, 400);
            let before = s.up.len();
            s.press(if act == "send" { Event::OperatorSent(verse("Obadiah 1:7")) } else { Event::ScreenCleared });
            s.wait(1_200);
            s.hear(said, true);
            s.wait(12_000);
            assert_eq!(s.up[before..], [] as [String; 0], "«{said}», then {act}");
        }
    }
}

#[test]
fn what_is_said_after_a_press_still_goes_up() {
    for act in ["send", "clear"] {
        let mut s = Service::new();
        s.say("Ephesians chapter two verse ten");
        s.press(if act == "send" { Event::OperatorSent(verse("Obadiah 1:7")) } else { Event::ScreenCleared });
        s.went_up();
        s.say("Romans chapter eight verse one");
        assert_eq!(s.went_up(), ["Romans 8:1"], "cited after {act}");
        s.wait(2_000);
        s.press(if act == "send" { Event::OperatorSent(verse("Obadiah 1:8")) } else { Event::ScreenCleared });
        s.say("for God so loved the world that he gave his only begotten Son");
        assert_eq!(s.went_up(), ["John 3:16"], "quoted after {act}");
    }
}

#[test]
fn a_cleared_verse_called_again_comes_back() {
    for again in ["Ephesians chapter two verse ten", "for we are his workmanship created in Christ Jesus unto good works which God hath before ordained that we should walk in them"] {
        let mut s = Service::new();
        s.say("Ephesians chapter two verse ten");
        s.wait(2_000);
        s.press(Event::ScreenCleared);
        s.went_up();
        s.say(again);
        assert_eq!(s.went_up(), ["Ephesians 2:10"], "«{again}»");
    }
}

#[test]
fn a_verse_cleared_while_it_is_read_stays_down() {
    let mut s = Service::new();
    s.say("Ephesians chapter two verse ten");
    s.saying("for we are his workmanship created in Christ", 400);
    s.press(Event::ScreenCleared);
    s.went_up();
    s.say("Jesus unto good works which God hath before ordained");
    s.wait(12_000);
    assert_eq!(s.went_up(), [] as [String; 0]);
}

#[test]
fn one_call_of_the_next_verse_is_one_step() {
    let before = "so you can see what the lord was doing with these people all through that season now let us look at it together";
    let after = "okay yeah um we are going to take our time here because um honestly nobody is in a hurry this morning okay so just stay with me";
    let w: Vec<&str> = before.split_whitespace().collect();
    for ms in [350, 400, 460] {
        for lead in 8..=w.len() {
            let mut s = Service::new();
            s.say("Esther chapter eight verse nine");
            s.wait(10_000);
            s.went_up();
            s.saying(&format!("{} next verse {after}", w[..lead].join(" ")), ms);
            assert_eq!(s.went_up(), ["Esther 8:10"], "{ms} ms a word, {lead} words before the call");
        }
    }
}

#[test]
fn two_calls_of_the_next_verse_are_two_steps() {
    let mut s = Service::new();
    s.say("Esther chapter eight verse nine");
    s.wait(3_000);
    s.went_up();
    s.say("next verse");
    s.wait(5_000);
    s.say("next verse");
    assert_eq!(s.went_up(), ["Esther 8:10", "Esther 8:11"]);
}

#[test]
fn the_operator_and_the_preacher_going_on_together_is_one_step() {
    let mut s = Service::new();
    s.say("Esther chapter eight verse nine");
    s.wait(6_000);
    s.press(Event::OperatorStep(verse("Esther 8:10")));
    s.went_up();
    s.wait(300);
    s.say("next verse");
    assert_eq!(s.went_up(), [] as [String; 0]);
}

#[test]
fn looked_at_this_verse_before_is_no_step_back() {
    let mut s = Service::new();
    s.say("Ephesians four thirty two");
    s.wait(6_000);
    s.went_up();
    s.say("and we have looked at this verse before");
    assert_eq!(s.went_up(), [] as [String; 0]);
}

#[test]
fn verse_one_of_psalm_119_goes_up_after_the_pause() {
    let mut s = Service::new();
    s.say("Psalm 119 verse one");
    s.wait(2_000);
    assert_eq!(s.went_up(), ["Psalms 119:1"]);
    // The number grows after a pause: that verse, and never 119:1 first.
    let mut s = Service::new();
    s.say("Psalm one nineteen verse one");
    s.say("oh five");
    s.wait(3_000);
    assert!(!s.went_up().contains(&"Psalms 119:1".to_string()));
}

#[test]
fn answers_that_never_come_do_not_end_the_search_by_meaning() {
    let mut e = Engine::new(K.clone(), Config { meaning: true, ..Config::default() });
    let line = "and my friends the father never turns anyone away who comes home broken and sorry for wasting everything";
    let w: Vec<&str> = line.split_whitespace().collect();
    let (mut now, mut lost, mut asked_after) = (10_000, 0, 0);
    for _ in 0..20 {
        for n in 1..=w.len() + 1 {
            now += 400;
            let last = n > w.len();
            let o = e.handle(Event::Speech(Segment { text: w[..n.min(w.len())].join(" "), is_final: last, speech_final: last, continues_live: false }), now);
            for r in o.requests {
                let Request::Paraphrase { id, .. } = r else { continue };
                if lost < 3 {
                    lost += 1;
                    continue;
                }
                asked_after += 1;
                e.handle(Event::Answer(Answer::Paraphrase { id, candidates: vec![] }), now + 100);
            }
        }
    }
    assert!(asked_after > 20, "{asked_after} searches after three were lost");
}

#[test]
fn a_citation_already_taken_doesnt_take_the_screen_back_from_the_verse_being_read() {
    // "Verse three" called, verse 2 read (church service, 2026): up as its words came, and 4:3 straight back over it.
    let mut s = Service::new();
    s.say("Praise God. Hebrews four and verse three says, for unto us the gospel was preached as well as unto them but the word preached did not profit them not being mixed with faith");
    assert_eq!(s.went_up(), ["Hebrews 4:3", "Hebrews 4:2"]);
    // Called again, it comes back.
    s.wait(2_000);
    s.say("now Hebrews chapter four verse three");
    s.wait(3_000);
    assert_eq!(s.went_up(), ["Hebrews 4:3"]);
}

#[test]
fn an_earlier_verse_cited_in_full_again_comes_back() {
    let mut s = Service::new();
    s.say("Romans chapter eight verse twenty eight");
    s.wait(20_000);
    s.say("Romans chapter eight verse thirty one");
    s.wait(20_000);
    s.say("let us go back to Romans chapter eight verse twenty eight");
    s.wait(3_000);
    assert_eq!(s.went_up(), ["Romans 8:28", "Romans 8:31", "Romans 8:28"]);
}

#[test]
fn a_passage_called_with_a_word_in_between_opens_on_its_first_verse() {
    let mut s = Service::new();
    s.hear("turn with me to Genesis chapter twenty six", true);
    s.wait(3_000);
    s.saying("we begin from verse 12 now to 14", 400);
    s.wait(3_000);
    s.up.dedup();
    assert_eq!(s.up, ["Genesis 26:12"]);
}

#[test]
fn an_unusual_phrase_doesnt_take_the_screen_from_a_verse_quoted_word_for_word() {
    let mut s = Service::new();
    s.saying("this is a great mystery embedded within the pages of scripture as the heavens are higher than the earth so are my ways higher than your ways", 400);
    s.wait(3_000);
    assert_eq!(s.up.last().unwrap(), "Isaiah 55:9");
}

#[test]
fn a_passage_called_to_a_verse_opens_on_its_first_verse() {
    for (chapter, call, first) in [
        ("turn with me to First Samuel chapter one", "seventeen to verse nineteen", "1 Samuel 1:17"),
        ("turn with me to First Samuel chapter one", "verse seventeen to verse nineteen", "1 Samuel 1:17"),
        ("we are in Matthew chapter six", "we begin reading in verse twenty five and read right through verse thirty four", "Matthew 6:25"),
    ] {
        let mut s = Service::new();
        s.say(chapter);
        s.wait(2_000);
        s.say(call);
        s.wait(3_000);
        s.up.dedup();
        assert_eq!(s.up, [first], "«{call}»");
    }
}

#[test]
fn going_back_to_the_sermons_passage_is_not_an_aside() {
    let mut s = Service::new();
    s.say("Luke chapter ten verse nineteen");
    s.wait(15_000);
    s.say("let's read Revelation twenty verse one to two the Bible calls it the bottomless pit");
    s.say("a pit so low that it never had a problem you can't get lower than that");
    s.wait(15_000);
    s.say("and he turned him unto his disciples and said privately blessed are the eyes which see the things that ye see");
    assert!(s.up.last().is_some_and(|v| v.starts_with("Luke 10:")), "{:?}", s.up);
    s.went_up();
    for _ in 0..4 {
        s.say("now right after this he goes into a long debate with an attorney about the people who live next door");
        s.wait(5_000);
    }
    assert_eq!(s.went_up(), [] as [String; 0]);
}

#[test]
fn a_verse_said_with_its_own_chapter_is_not_the_open_chapters() {
    let mut s = Service::new();
    s.say("Luke chapter ten verse eighteen");
    s.wait(20_000);
    s.say("titles one and verse two it says in hope of eternal life which God that cannot lie promised before the world began");
    assert!(!s.up.contains(&"Luke 10:2".to_string()), "{:?}", s.up);
}
