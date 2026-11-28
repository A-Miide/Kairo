//! What's found must not depend on where the recogniser cut the speech into
//! segments (`detection-spec/08-word-buffer.md`): the same words, split many
//! ways, put the same verses on screen.

use std::path::PathBuf;
use std::sync::{Arc, LazyLock};

use kairo_bible::{Book, Corpus, VerseRef};
use kairo_detect::engine::{Config, Effect, Engine, Event, Segment, Target};
use kairo_detect::knowledge::Knowledge;
use kairo_detect::lexical::Wordings;

static K: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    Arc::new(Knowledge::build(Corpus::load(&dir).unwrap(), Wordings { own: None, also: vec![] }))
});

/// With the BSB wording the app also matches.
static K_WORDINGS: LazyLock<Arc<Knowledge>> = LazyLock::new(|| {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../databases/bibles");
    let corpus = Corpus::load(&dir).unwrap();
    let bsb = corpus.load_flat("BSB", &dir.join("translations/BSB.json")).unwrap();
    Arc::new(Knowledge::build(corpus, Wordings { own: None, also: vec![bsb] }))
});

const MS_PER_WORD: u64 = 380;

/// One segment: its words, whether it's a final, and whether the live text runs on past it (the
/// offline engine locking words while the sentence continues).
type Seg = (String, bool, bool);

/// The verses sent to the screen, and those offered in Possible Matches, as "Book c:v".
fn outcome(segments: &[Seg]) -> (Vec<String>, Vec<String>) {
    outcome_in(&K, segments)
}

fn outcome_in(k: &Arc<Knowledge>, segments: &[Seg]) -> (Vec<String>, Vec<String>) {
    // Words locked while the sentence runs on: the offline engine, whose newest live word may
    // still be growing.
    let offline = segments.iter().any(|s| s.2);
    let mut e = Engine::new(k.clone(), Config { offline, ..Config::default() });
    let mut t = 10_000;
    let (mut shown, mut offered) = (Vec::new(), Vec::new());
    for (text, fin, runs_on) in segments {
        t += MS_PER_WORD * text.split_whitespace().count().max(1) as u64;
        let o = e.handle(Event::Speech(Segment { text: text.clone(), is_final: *fin, speech_final: *fin && !runs_on, continues_live: *runs_on }), t);
        for eff in o.effects {
            if let Effect::Show { verses, target, .. } = eff {
                let list = if target == Target::Screen { &mut shown } else { &mut offered };
                for v in verses {
                    let r = k.verse_ref(v);
                    let l = format!("{} {}:{}", r.book.name(), r.chapter, r.verse);
                    if !list.contains(&l) {
                        list.push(l);
                    }
                }
            }
        }
    }
    (shown, offered)
}

/// Every screen send in order, a correction marked with what it corrects.
fn sends(segments: &[Seg]) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config::default());
    let (mut t, mut out) = (10_000, Vec::new());
    let label = |v| { let r = K.verse_ref(v); format!("{} {}:{}", r.book.name(), r.chapter, r.verse) };
    for (text, fin, _) in segments {
        t += MS_PER_WORD * text.split_whitespace().count().max(1) as u64;
        for eff in e.handle(Event::Speech(Segment { text: text.clone(), is_final: *fin, speech_final: *fin, continues_live: false }), t).effects {
            if let Effect::Show { verses, target: Target::Screen, corrected_from, .. } = eff {
                out.push(format!("{}{}", label(verses[0]), corrected_from.map_or(String::new(), |c| format!(" (corrects {})", label(c)))));
            }
        }
    }
    out
}

/// A `say --segments` script: a line starting "~ " is an interim, any other a final.
fn script(s: &str) -> Vec<Seg> {
    s.lines().map(str::trim).filter(|l| !l.is_empty()).map(|l| l.strip_prefix("~ ").map_or((l.to_string(), true, false), |i| (i.to_string(), false, false))).collect()
}

/// Interims growing every two words, then the final.
fn utterance(words: &[&str]) -> Vec<Seg> {
    let mut out: Vec<Seg> = (2..words.len()).step_by(2).map(|n| (words[..n].join(" "), false, false)).collect();
    out.push((words.join(" "), true, false));
    out
}

/// As the offline engine hears it (`kairo-server` offline.rs `Transcriber::pump`): the live
/// words after the locked ones as interims, all but the newest two locked once `lock` words are
/// waiting, the rest a final at the pause.
fn offline(words: &[&str], lock: usize) -> Vec<Seg> {
    let (mut out, mut locked) = (Vec::new(), 0);
    for heard in 1..=words.len() {
        let up_to = heard.saturating_sub(2);
        if up_to >= locked + lock {
            out.push((words[locked..up_to].join(" "), true, true));
            locked = up_to;
        }
        out.push((words[locked..heard].join(" "), false, false));
    }
    out.push((words[locked..].join(" "), true, false));
    out
}

/// The same words cut every way a recogniser might: one utterance; two utterances split at
/// each word; and the lagging cut — the first part heard only in an interim, the final carrying
/// the rest.
fn splits(text: &str) -> Vec<(String, Vec<Seg>)> {
    let w: Vec<&str> = text.split_whitespace().collect();
    let mut out = vec![("whole".to_string(), utterance(&w))];
    out.extend((2..=6).map(|lock| (format!("offline, locking {lock} at a time"), offline(&w, lock))));
    for k in 1..w.len() {
        let mut two = utterance(&w[..k]);
        two.extend(utterance(&w[k..]));
        out.push((format!("final | final at {k}"), two));
        let mut lagged = vec![(w[..k].join(" "), false, false)];
        lagged.extend(utterance(&w[k..]));
        out.push((format!("interim | final at {k}"), lagged));
    }
    out
}

fn v(book: &str, c: u16, n: u16) -> String {
    let r = VerseRef::new(Book::from_name(book).unwrap(), c, n);
    format!("{} {}:{}", r.book.name(), r.chapter, r.verse)
}

/// Every split puts `up` on screen and nothing else, and offers at least `offered`.
/// `skip(k)`: a final boundary after word `k` changes what was said (a number cut in two).
fn same_however_split(text: &str, up: &[String], offered: &[String], skip: impl Fn(usize) -> bool) {
    let mut bad = Vec::new();
    for (name, segs) in splits(text) {
        if name.split(" at ").nth(1).and_then(|k| k.parse().ok()).is_some_and(&skip) {
            continue;
        }
        let (shown, offers) = outcome(&segs);
        if shown != up || !offered.iter().all(|o| offers.contains(o)) {
            bad.push(format!("{name}: up {shown:?}, offered {offers:?}"));
        }
    }
    assert!(bad.is_empty(), "want {up:?} up and {offered:?} offered however «{text}» is split; wrong for:\n{}", bad.join("\n"));
}

// Psalm 67:3 and 67:5 are worded alike, a refrain: read word for word in the chapter just named,
// the first goes up and the other is offered — whichever segment carried the reference.
const PSALM_67: &str = "Psalm sixty seven it says let the people praise thee O God let all the people praise thee";

#[test]
fn psalm_67_as_the_live_log_split_it() {
    // Live log 2026-10-26: the reference only ever in an interim.
    let segs = script(
        "~ Psalm sixty seven
         ~ Psalm sixty seven it
         says let the people praise thee O God let all the people praise thee",
    );
    let (up, offered) = outcome(&segs);
    assert!(up == [v("Psalms", 67, 3)] && offered.contains(&v("Psalms", 67, 5)), "up {up:?}, offered {offered:?}");
}

#[test]
fn psalm_67_however_it_is_split() {
    // A boundary inside "sixty | seven" is a different number heard: not asked of the engine.
    same_however_split(PSALM_67, &[v("Psalms", 67, 3)], &[v("Psalms", 67, 5)], |k| k == 2);
}

const PSALM_107_REFRAIN: &str = "Oh that men would praise the LORD for his goodness, and for his wonderful works to the children of men!";

#[test]
fn a_refrain_read_through_its_chapter_goes_up_where_the_reading_is() {
    // Psalm 107:8, 15, 21 and 31 are the same words: each time it's read, the next one.
    let mut segs = script("Psalm one hundred and seven");
    for _ in 0..3 {
        segs.extend(utterance(&PSALM_107_REFRAIN.split_whitespace().collect::<Vec<_>>()));
        segs.push(("and then he goes on to tell what the Lord did for them".to_string(), true, false));
    }
    let (up, offered) = outcome(&segs);
    assert_eq!(up, [v("Psalms", 107, 8), v("Psalms", 107, 15), v("Psalms", 107, 21)], "offered {offered:?}");
}

#[test]
fn the_same_words_in_other_chapters_stay_a_choice() {
    // Psalm 107:1, 118:1 and 136:1: no chapter in play, so which passage it is isn't guessed.
    let (up, _) = outcome(&utterance(&"O give thanks unto the LORD; for he is good: for his mercy endureth for ever.".split_whitespace().collect::<Vec<_>>()));
    assert!(up.is_empty(), "up {up:?}");
}

#[test]
fn a_full_citation_however_it_is_split() {
    same_however_split("turn with me to John chapter three verse sixteen for God so loved the world", &[v("John", 3, 16)], &[], |_| false);
}

#[test]
fn a_chapter_then_its_verse_quoted_however_split() {
    same_however_split("open your Bibles to Romans chapter eight we know that all things work together for good to them that love God", &[v("Romans", 8, 28)], &[], |_| false);
}

fn read(segs: &mut Vec<Seg>, text: &str) {
    segs.extend(utterance(&text.split_whitespace().collect::<Vec<_>>()));
}

#[test]
fn the_verse_read_after_a_refrain_tells_which_it_was() {
    // 67:3 goes up on the refrain's words; "Then shall the earth yield her increase" is 67:6, so the
    // refrain was 67:5.
    let mut segs = script("Psalm sixty seven");
    read(&mut segs, "let the people praise thee O God let all the people praise thee.");
    read(&mut segs, "Then shall the earth yield her increase");
    let s = sends(&segs);
    assert_eq!(s.first().map(String::as_str), Some("Psalms 67:3"), "{s:?}");
    assert!(s.contains(&"Psalms 67:5 (corrects Psalms 67:3)".to_string()), "{s:?}");

    // …and "O let the nations be glad" is 67:4: it was 67:3.
    let mut segs = script("Psalm sixty seven");
    read(&mut segs, "let the people praise thee O God let all the people praise thee.");
    read(&mut segs, "O let the nations be glad and sing for joy");
    let s = sends(&segs);
    assert!(s.first().is_some_and(|f| f == "Psalms 67:3") && !s.iter().any(|x| x.contains("67:5")), "{s:?}");
}

#[test]
fn a_chapter_read_in_pieces_keeps_waiting_for_its_verse() {
    // The live miss (2026-10-26): 67:5–6 read in pieces after "Psalm sixty seven" heard only in an
    // interim. Each later final re-joined that interim must not count as naming the chapter afresh:
    // the chapter keeps waiting, and "then the earth shall yield" is 67:6.
    let segs = script(&std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../eval/segmentation/psalm-67-read-in-pieces.txt")).unwrap());
    let s = sends(&segs);
    assert!(s.last().is_some_and(|l| l.starts_with("Psalms 67:6")) && s.iter().all(|x| x.starts_with("Psalms 67:5") || x.starts_with("Psalms 67:6")), "{s:?}");
}

#[test]
fn ezekiel_12_read_aloud_goes_up_in_a_wording_kairo_ships() {
    // Live, 2026-10-26 (eval/segmentation/ezekiel-12-verse-before.txt), read in the NLT: 12:21, then
    // part of 12:22, which went up with the NLT's wording to match. The NLT stopped shipping 2026-10
    // (no licence): read in the BSB's words, which ship, 12:22 still goes up…
    let read = "~ believe it was for this\nservice one to go\n~ again the word of the LORD\ncame to me saying\n~ son of man what is this proverb\nthat you have in the land of Israel";
    let (up, offered) = outcome_in(&K_WORDINGS, &script(read));
    assert_eq!(up, [v("Ezekiel", 12, 22)], "offered {offered:?}");

    // …and the NLT's words, no longer matched, put up nothing rather than a wrong verse.
    let segs = script(&std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../eval/segmentation/ezekiel-12-verse-before.txt")).unwrap());
    let (up, _) = outcome_in(&K_WORDINGS, &segs);
    assert!(up.iter().all(|u| *u == v("Ezekiel", 12, 22)), "up {up:?}");
}

#[test]
fn a_book_that_is_an_everyday_word_named_with_its_chapter_alone_waits_for_its_verse() {
    // Live 2026-10-28: "Genesis twenty nine" on its own, a sentence of story, then the verse.
    let segs = script(
        "Genesis twenty nine
         this is the story of Jacob
         go to verse twenty three",
    );
    let s = sends(&segs);
    assert_eq!(s.first().map(String::as_str), Some("Genesis 29:23"), "{s:?}");
    // …but the word in a sentence isn't a book named.
    let (up, _) = outcome(&script("the genesis of it all is love and then go to verse twenty three"));
    assert!(up.is_empty(), "up {up:?}");
}

#[test]
fn the_first_number_after_a_named_chapter_is_its_verse_whatever_words_come_between() {
    // Live, 2026-10-30, one sentence: went up only when the reading itself was matched, 12 s later.
    let (up, _) = outcome(&script("Our final read for now, Psalm twenty two will read twenty seven and twenty eight. I'd like us to read together in concert."));
    assert_eq!(up, [v("Psalms", 22, 27), v("Psalms", 22, 28)]);
    let (up, _) = outcome(&script("Isaiah forty, look at thirty one, they that wait upon the Lord."));
    assert_eq!(up, [v("Isaiah", 40, 31)]);
    // …but a number counting something is not a verse.
    for said in [
        "Romans eight, I have three points for you this morning.",
        "Genesis one, for forty days it rained.",
        "Romans eight, the two things we learn.",
        "Romans eight, and in two thousand and five I went to London.",
    ] {
        let (up, _) = outcome(&script(said));
        assert!(up.is_empty(), "{said}: {up:?}");
    }
}

#[test]
fn a_chapter_number_heard_before_it_was_finished_is_not_left_waiting() {
    // Shiloh 2025 (offline engine): "Jeremiah thirty" in an interim, then "…thirty one and verse
    // thirty four". 31:34 goes up, and chapter 30 was never named: a "verse fifteen" read after
    // Isaiah 60:15 two minutes on isn't Jeremiah 30:15.
    let segs = script(
        "~ Jeremiah thirty
         ~ Jeremiah thirty one and verse thirty
         ~ Jeremiah thirty one and verse thirty four
         Jeremiah thirty one and verse thirty four
         they shall all know me
         he said and they shall teach no more every man his neighbour and every man his brother saying know the LORD
         arise shine for thy light is come
         the Gentiles shall come to thy light and kings to the brightness of thy rising
         whereas thou hast been forsaken and hated I will make thee an eternal excellency a joy of many generations verse fifteen",
    );
    let s = sends(&segs);
    assert_eq!(s.first().map(String::as_str), Some("Jeremiah 31:34"), "{s:?}");
    assert!(!s.iter().any(|x| x.starts_with("Jeremiah 30")), "{s:?}");
    // …while a chapter named, then another verse of the same book cited in passing, still waits.
    let s = sends(&script(
        "turn with me to Romans eight
         you know Romans five eight says God commendeth his love toward us
         now look at verse twenty eight",
    ));
    assert_eq!(s.last().map(String::as_str), Some("Romans 8:28"), "{s:?}");
}

#[test]
fn a_verse_heard_live_then_finished_as_a_range_follows_the_reading() {
    // "John 3:16" up from the live text, then the final "…to 17": the range is in play, and 3:17
    // goes up once 3:16 has been read, one verse at a time.
    let segs = script(
        "~ John three sixteen
         John three sixteen to seventeen
         for God so loved the world that he gave his only begotten Son that whosoever believeth in him should not perish but have everlasting life",
    );
    let s = sends(&segs);
    assert_eq!(s.first().map(String::as_str), Some("John 3:16"), "{s:?}");
    assert!(s.iter().any(|x| x.starts_with("John 3:17")), "{s:?}");
}

/// One long stretch from an engine that only ends it at a pause: the settled part is locked as it
/// grows, and a word the recogniser revises inside the locked part doesn't make those words be
/// handled (and settled) a second time.
#[test]
fn a_revised_word_in_the_locked_part_is_not_settled_twice() {
    let base: Vec<String> = (0u8..60).map(|i| format!("w{}{}", (b'a' + i / 26) as char, (b'a' + i % 26) as char)).collect();
    let mut e = Engine::new(K.clone(), Config { offline: true, ..Config::default() });
    let mut t = 10_000;
    let mut settled: Vec<String> = Vec::new();
    for n in (2..=60).step_by(2) {
        let mut words = base[..n].to_vec();
        // From 50 words on, the recogniser revises word 3 (already locked by then).
        if n >= 50 {
            words[3] = "revised".into();
        }
        t += MS_PER_WORD * 2;
        for eff in e.handle(Event::Speech(Segment { text: words.join(" "), is_final: false, speech_final: false, continues_live: false }), t).effects {
            if let Effect::Settled { text } = eff {
                settled.extend(text.split_whitespace().map(str::to_string));
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    let twice: Vec<&String> = settled.iter().filter(|w| !seen.insert(w.as_str())).collect();
    assert!(!settled.is_empty(), "a stretch past the lock threshold settles words");
    assert!(twice.is_empty(), "settled twice: {twice:?}");
}

/// What an offline engine's interims, one utterance, showed (screen or offered), in order.
fn shown_for(interims: &[&str]) -> Vec<String> {
    let mut e = Engine::new(K.clone(), Config { offline: true, explain: true, ..Config::default() });
    let mut notes = Vec::new();
    for (i, text) in interims.iter().enumerate() {
        let is_final = i + 1 == interims.len();
        let out = e.handle(Event::Speech(Segment { text: text.to_string(), is_final, speech_final: is_final, continues_live: false }), 10_000 + i as u64 * 1_500);
        notes.extend(out.notes.into_iter().filter(|n| n.starts_with("stream ")));
    }
    notes
}

/// A recogniser that rereads its newest audio can hand back a shorter guess, then the longer one again
/// (Whisper does every few passes). The words already followed through a verse aren't fed to the
/// follower a second time: doubled words broke its place in the verse.
#[test]
fn a_shorter_guess_does_not_feed_the_same_words_twice() {
    let grown = [
        "Trust in the Lord with all thine heart",
        "Trust in the Lord with all thine heart and lean not unto thine own",
        "Trust in the Lord with all thine heart and lean not unto thine own understanding",
    ];
    let shrunk = [grown[0], "Trust in the Lord", grown[1], "Trust in the Lord with", grown[2]];
    let (a, b) = (shown_for(&grown), shown_for(&shrunk));
    assert!(a.iter().any(|n| n.contains("Proverbs 3:5")), "{a:?}");
    assert_eq!(a, b);
}

/// Words that many verses hold are no "unique phrase", even when only one of those verses is short
/// enough for them to cover most of it: the prophets' formula went up as the one short verse that is
/// little else.
#[test]
fn a_formula_many_verses_hold_is_not_sent_as_one_of_them() {
    let mut e = Engine::new(K_WORDINGS.clone(), Config { offline: true, explain: true, ..Config::default() });
    let text = "I know you only got one jar, only got one jar, but this is what the Lord, the God of Israel, says.";
    let out = e.handle(Event::Speech(Segment { text: text.into(), is_final: true, speech_final: true, continues_live: false }), 10_000);
    let sent: Vec<_> = out.effects.iter().filter(|f| matches!(f, Effect::Show { target: Target::Screen, .. })).collect();
    assert!(sent.is_empty(), "{:#?}", out.notes);
}

/// A passage being read, one verse quoted from elsewhere on the way, then the reading's next number:
/// "verse 14" after 1 Kings 17:13 (found by its words, never named here) is 1 Kings 17:14, not verse 14
/// of the chapter quoted in passing.
#[test]
fn the_next_number_after_a_passing_quote_reads_on_in_the_passage() {
    let mut e = Engine::new(K_WORDINGS.clone(), Config { offline: true, ..Config::default() });
    let (mut t, mut shown) = (10_000, Vec::new());
    for line in [
        "Go home and do as you have said, but first make a small loaf of bread for me from what you have and bring it to me.",
        "And God is able to make all grace abound to you, so that in all things, at all times, in every way, you may have everything you need for every good work.",
        "For this, verse fourteen.",
    ] {
        // Live words four at a time, at speaking pace, then the final.
        let words: Vec<&str> = line.split_whitespace().collect();
        let ends: Vec<usize> = (4..words.len()).step_by(4).chain([words.len(), words.len()]).collect();
        for (i, end) in ends.iter().enumerate() {
            let is_final = i + 1 == ends.len();
            t += if is_final { 200 } else { MS_PER_WORD * 4 };
            let seg = Segment { text: words[..*end].join(" "), is_final, speech_final: is_final, continues_live: false };
            for eff in e.handle(Event::Speech(seg), t).effects {
                if let Effect::Show { verses, target, .. } = eff {
                    let r = K.verse_ref(verses[0]);
                    shown.push((format!("{} {}:{}", r.book.name(), r.chapter, r.verse), target));
                }
            }
        }
    }
    assert!(shown.iter().any(|(v, to)| v == "2 Corinthians 9:8" && *to == Target::Screen), "the quote goes up: {shown:?}");
    assert!(!shown.iter().any(|(v, _)| v == "2 Corinthians 9:14"), "{shown:?}");
    assert!(shown.iter().any(|(v, _)| v == "1 Kings 17:14"), "{shown:?}");
}
